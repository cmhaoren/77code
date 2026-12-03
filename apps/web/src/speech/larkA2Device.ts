import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { m } from "~/i18n/messages";

import {
  buildLarkA2Packet,
  canControlLarkA2Noise,
  clampLarkA2NoiseLevel,
  LARK_A2_COMMAND,
  LARK_A2_PRODUCT_ID,
  LARK_A2_REPORT_ID,
  LARK_A2_VENDOR_ID,
  parseLarkA2Heart,
  parseLarkA2Packet,
  planLarkA2NoiseTransition,
  type LarkA2NoiseLevel,
} from "./larkA2Protocol";

interface HidCollectionLike {
  readonly outputReports?: ReadonlyArray<{ readonly reportId?: number | undefined }> | undefined;
}

interface HidInputReportEventLike extends Event {
  readonly reportId: number;
  readonly data: DataView;
}

interface HidConnectionEventLike extends Event {
  readonly device: HidDeviceLike;
}

interface HidDeviceLike extends EventTarget {
  readonly opened: boolean;
  readonly vendorId: number;
  readonly productId: number;
  readonly productName?: string | undefined;
  readonly collections?: ReadonlyArray<HidCollectionLike> | undefined;
  open(): Promise<void>;
  close(): Promise<void>;
  sendReport(reportId: number, data: BufferSource): Promise<void>;
}

interface HidApiLike extends EventTarget {
  getDevices(): Promise<ReadonlyArray<HidDeviceLike>>;
  requestDevice(options: {
    readonly filters: ReadonlyArray<{ readonly vendorId: number; readonly productId: number }>;
  }): Promise<ReadonlyArray<HidDeviceLike>>;
}

export interface LarkA2Snapshot {
  readonly supported: boolean;
  readonly status: "disconnected" | "connecting" | "connected";
  readonly productName: string | null;
  readonly tx1Online: boolean;
  readonly tx2Online: boolean;
  readonly tx1Battery: number;
  readonly tx2Battery: number;
  readonly tx1Charging: boolean;
  readonly tx2Charging: boolean;
  readonly tx1Muted: boolean;
  readonly tx2Muted: boolean;
  readonly noiseLevel: LarkA2NoiseLevel;
  readonly pendingNoiseLevel: LarkA2NoiseLevel | null;
  readonly error: string | null;
  readonly userDisconnected: boolean;
}

const HEARTBEAT_INTERVAL_MS = 3_000;
const HEARTBEAT_TIMEOUT_MS = 1_400;
const HEARTBEAT_MISS_LIMIT = 2;
const SEND_TIMEOUT_MS = 2_000;
const OPEN_TIMEOUT_MS = 5_000;
const HANDSHAKE_ATTEMPTS = 2;

const HID_FILTERS = [{ vendorId: LARK_A2_VENDOR_ID, productId: LARK_A2_PRODUCT_ID }] as const;

function getHidApi(): HidApiLike | null {
  if (typeof navigator === "undefined") return null;
  const candidate = (navigator as Navigator & { readonly hid?: unknown }).hid as
    | Partial<HidApiLike>
    | undefined;
  if (
    candidate &&
    typeof candidate.getDevices === "function" &&
    typeof candidate.requestDevice === "function"
  ) {
    return candidate as HidApiLike;
  }
  return null;
}

function isMatchingDevice(device: HidDeviceLike | null | undefined): device is HidDeviceLike {
  return (
    device !== null &&
    device !== undefined &&
    device.vendorId === LARK_A2_VENDOR_ID &&
    device.productId === LARK_A2_PRODUCT_ID
  );
}

function hasExpectedOutputReport(device: HidDeviceLike): boolean {
  return (device.collections ?? []).some((collection) =>
    (collection.outputReports ?? []).some((report) => report.reportId === LARK_A2_REPORT_ID),
  );
}

function pickLarkA2Device(devices: ReadonlyArray<HidDeviceLike>): HidDeviceLike | null {
  const matches = devices.filter(isMatchingDevice);
  if (matches.length === 0) return null;
  return matches.find(hasExpectedOutputReport) ?? matches[0] ?? null;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function createInitialSnapshot(): LarkA2Snapshot {
  return {
    supported: getHidApi() !== null,
    status: "disconnected",
    productName: null,
    tx1Online: false,
    tx2Online: false,
    tx1Battery: 0,
    tx2Battery: 0,
    tx1Charging: false,
    tx2Charging: false,
    tx1Muted: false,
    tx2Muted: false,
    noiseLevel: 0,
    pendingNoiseLevel: null,
    error: null,
    userDisconnected: false,
  };
}

class LarkA2DeviceController {
  private snapshot: LarkA2Snapshot = createInitialSnapshot();
  private readonly listeners = new Set<() => void>();
  private initialized = false;
  private device: HidDeviceLike | null = null;
  private removeInputListener: (() => void) | null = null;
  private connectionEpoch = 0;
  private heartbeatTimer: number | null = null;
  private heartbeatInFlight = false;
  private heartbeatMissCount = 0;
  private confirmedNoiseLevel: LarkA2NoiseLevel = 0;
  private noiseSetInFlight = false;
  private queuedNoiseLevel: LarkA2NoiseLevel | null = null;
  private lastHeartRxAt = 0;
  private heartWaiters = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.ensureInitialized();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): LarkA2Snapshot => this.snapshot;

  private update(patch: Partial<LarkA2Snapshot>): void {
    const next: LarkA2Snapshot = { ...this.snapshot, ...patch };
    let changed = false;
    for (const key of Object.keys(next) as Array<keyof LarkA2Snapshot>) {
      if (next[key] !== this.snapshot[key]) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.snapshot = next;
    for (const listener of this.listeners) {
      listener();
    }
  }

  private ensureInitialized(): void {
    if (this.initialized) return;
    this.initialized = true;
    const hid = getHidApi();
    this.update({ supported: hid !== null });
    if (!hid) return;

    hid.addEventListener("connect", (rawEvent) => {
      const event = rawEvent as HidConnectionEventLike;
      if (!isMatchingDevice(event.device)) return;
      if (this.snapshot.userDisconnected || this.device !== null) return;
      void this.tryAutoConnect();
    });

    hid.addEventListener("disconnect", (rawEvent) => {
      const event = rawEvent as HidConnectionEventLike;
      if (event.device && event.device === this.device) {
        this.teardownConnection({ userDisconnected: false, error: null });
      }
    });

    void this.tryAutoConnect();
  }

  private isActiveConnection(device: HidDeviceLike, epoch: number): boolean {
    return this.device === device && this.connectionEpoch === epoch;
  }

  private resolveHeartWaiters(): void {
    const waiters = [...this.heartWaiters];
    this.heartWaiters.clear();
    for (const wake of waiters) {
      wake();
    }
  }

  private waitForHeartAfter(
    since: number,
    timeoutMs: number,
    device: HidDeviceLike,
    epoch: number,
  ): Promise<boolean> {
    if (this.lastHeartRxAt > since && this.isActiveConnection(device, epoch)) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        this.heartWaiters.delete(onHeart);
        window.clearTimeout(timer);
        resolve(ok);
      };
      const onHeart = () => {
        if (!this.isActiveConnection(device, epoch)) {
          finish(false);
          return;
        }
        if (this.lastHeartRxAt > since) {
          finish(true);
        }
      };
      this.heartWaiters.add(onHeart);
      const timer = window.setTimeout(() => {
        finish(this.isActiveConnection(device, epoch) && this.lastHeartRxAt > since);
      }, timeoutMs);
    });
  }

  private async sendRawCommand(
    cmd: number,
    payload: Uint8Array | undefined,
    device: HidDeviceLike,
    epoch: number,
  ): Promise<number> {
    if (!this.isActiveConnection(device, epoch)) {
      throw new Error("LARK A2 device disconnected.");
    }
    const packet = buildLarkA2Packet(cmd, payload);
    const sentAt = Date.now();
    await withTimeout(
      device.sendReport(LARK_A2_REPORT_ID, packet),
      SEND_TIMEOUT_MS,
      "LARK A2 command timed out.",
    );
    return sentAt;
  }

  private handleInputReport = (rawEvent: Event): void => {
    const event = rawEvent as HidInputReportEventLike;
    if (event.reportId !== LARK_A2_REPORT_ID) return;
    const bytes = new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength);
    const packet = parseLarkA2Packet(bytes);
    if (!packet || packet.cmd !== LARK_A2_COMMAND.HEART_GET) {
      return;
    }
    const heart = parseLarkA2Heart(packet.payload);
    this.lastHeartRxAt = Date.now();
    this.heartbeatMissCount = 0;
    this.confirmedNoiseLevel = heart.noiseLevel;

    this.update({
      tx1Online: heart.tx1Online,
      tx2Online: heart.tx2Online,
      tx1Battery: heart.tx1Battery,
      tx2Battery: heart.tx2Battery,
      tx1Charging: heart.tx1Charging,
      tx2Charging: heart.tx2Charging,
      tx1Muted: heart.tx1Muted,
      tx2Muted: heart.tx2Muted,
      ...(this.noiseSetInFlight || this.snapshot.pendingNoiseLevel !== null
        ? {}
        : { noiseLevel: heart.noiseLevel }),
    });
    this.resolveHeartWaiters();
  };

  private stopHeartbeatPolling(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.heartbeatInFlight = false;
  }

  private startHeartbeatPolling(device: HidDeviceLike, epoch: number): void {
    this.stopHeartbeatPolling();
    this.heartbeatTimer = window.setInterval(() => {
      if (
        !this.isActiveConnection(device, epoch) ||
        this.heartbeatInFlight ||
        this.noiseSetInFlight
      ) {
        return;
      }
      this.heartbeatInFlight = true;
      void (async () => {
        try {
          const sentAt = await this.sendRawCommand(
            LARK_A2_COMMAND.HEART_GET,
            undefined,
            device,
            epoch,
          );
          const ok = await this.waitForHeartAfter(sentAt, HEARTBEAT_TIMEOUT_MS, device, epoch);
          if (!this.isActiveConnection(device, epoch)) return;
          if (ok) {
            this.heartbeatMissCount = 0;
            return;
          }
          this.heartbeatMissCount += 1;
          if (this.heartbeatMissCount >= HEARTBEAT_MISS_LIMIT) {
            this.teardownConnection({ userDisconnected: false, error: null });
          }
        } catch {
          if (!this.isActiveConnection(device, epoch)) return;
          this.heartbeatMissCount += 1;
          if (this.heartbeatMissCount >= HEARTBEAT_MISS_LIMIT) {
            this.teardownConnection({ userDisconnected: false, error: null });
          }
        } finally {
          if (this.isActiveConnection(device, epoch)) {
            this.heartbeatInFlight = false;
          }
        }
      })();
    }, HEARTBEAT_INTERVAL_MS);
  }

  private teardownConnection(options: {
    readonly userDisconnected: boolean;
    readonly error: string | null;
    readonly closeDevice?: boolean;
  }): void {
    this.connectionEpoch += 1;
    this.stopHeartbeatPolling();
    this.noiseSetInFlight = false;
    this.queuedNoiseLevel = null;
    this.heartbeatMissCount = 0;
    this.confirmedNoiseLevel = 0;
    this.resolveHeartWaiters();

    if (this.removeInputListener) {
      this.removeInputListener();
      this.removeInputListener = null;
    }

    const previous = this.device;
    this.device = null;
    if (options.closeDevice && previous?.opened) {
      void previous.close().catch(() => undefined);
    }

    this.update({
      status: "disconnected",
      productName: null,
      tx1Online: false,
      tx2Online: false,
      tx1Battery: 0,
      tx2Battery: 0,
      tx1Charging: false,
      tx2Charging: false,
      tx1Muted: false,
      tx2Muted: false,
      noiseLevel: 0,
      pendingNoiseLevel: null,
      error: options.error,
      userDisconnected: options.userDisconnected,
    });
  }

  private async openDevice(device: HidDeviceLike): Promise<void> {
    this.teardownConnection({ userDisconnected: false, error: null, closeDevice: false });
    this.update({ status: "connecting", error: null, userDisconnected: false });

    const epoch = ++this.connectionEpoch;
    try {
      if (!device.opened) {
        await withTimeout(device.open(), OPEN_TIMEOUT_MS, "Opening LARK A2 timed out.");
      }
      if (this.connectionEpoch !== epoch) {
        return;
      }

      this.device = device;
      device.addEventListener("inputreport", this.handleInputReport);
      this.removeInputListener = () =>
        device.removeEventListener("inputreport", this.handleInputReport);

      let handshakeOk = false;
      for (let attempt = 0; attempt < HANDSHAKE_ATTEMPTS; attempt += 1) {
        const sentAt = await this.sendRawCommand(
          LARK_A2_COMMAND.HEART_GET,
          undefined,
          device,
          epoch,
        );
        if (await this.waitForHeartAfter(sentAt, HEARTBEAT_TIMEOUT_MS, device, epoch)) {
          handshakeOk = true;
          break;
        }
      }
      if (!handshakeOk) {
        throw new Error("未收到 LARK A2 状态回包，请确认官方网页未同时占用设备后重试。");
      }
      if (!this.isActiveConnection(device, epoch)) return;

      this.update({
        status: "connected",
        productName: device.productName?.trim() || "Hollyland LARK A2",
        error: null,
      });
      this.startHeartbeatPolling(device, epoch);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      this.teardownConnection({ userDisconnected: false, error: message, closeDevice: true });
      throw cause;
    }
  }

  async tryAutoConnect(): Promise<boolean> {
    const hid = getHidApi();
    if (
      !hid ||
      this.device !== null ||
      this.snapshot.status === "connecting" ||
      this.snapshot.userDisconnected
    ) {
      return false;
    }
    try {
      const devices = await hid.getDevices();
      const target = pickLarkA2Device(devices);
      if (!target) return false;
      await this.openDevice(target);
      return true;
    } catch {
      // Quietly stay disconnected on startup auto-probe failure; clear noisy startup errors.
      this.update({ error: null });
      return false;
    }
  }

  async connect(): Promise<boolean> {
    const hid = getHidApi();
    if (!hid) {
      this.update({ supported: false, error: m(msg("WebHID is unavailable in this browser.")) });
      return false;
    }
    this.update({ userDisconnected: false, error: null });

    try {
      const authorized = await hid.getDevices();
      let target = pickLarkA2Device(authorized);
      if (!target) {
        const chosen = await hid.requestDevice({ filters: HID_FILTERS });
        target = pickLarkA2Device(chosen);
      }
      if (!target) {
        this.update({
          status: "disconnected",
          error: m(msg("No connected LARK A2 receiver found.")),
        });
        return false;
      }
      await this.openDevice(target);
      return true;
    } catch (cause) {
      const name = cause instanceof Error ? cause.name : "";
      if (name === "AbortError" || name === "NotFoundError") {
        this.update({ status: "disconnected", error: null });
        return false;
      }
      const message =
        cause instanceof Error
          ? cause.message
          : "连接 LARK A2 失败，请检查设备或关闭官方网页后重试。";
      this.update({ status: "disconnected", error: message });
      return false;
    }
  }

  async disconnect(): Promise<void> {
    this.teardownConnection({ userDisconnected: true, error: null, closeDevice: true });
  }

  async refreshNow(): Promise<void> {
    const device = this.device;
    const epoch = this.connectionEpoch;
    if (!device || this.snapshot.status !== "connected") return;
    const sentAt = await this.sendRawCommand(LARK_A2_COMMAND.HEART_GET, undefined, device, epoch);
    await this.waitForHeartAfter(sentAt, HEARTBEAT_TIMEOUT_MS, device, epoch);
  }

  async setNoiseLevel(targetLevel: LarkA2NoiseLevel): Promise<void> {
    const device = this.device;
    const epoch = this.connectionEpoch;
    if (!device || this.snapshot.status !== "connected") {
      throw new Error("LARK A2 未连接。");
    }

    const guard = canControlLarkA2Noise(this.snapshot);
    if (guard === "no-tx") {
      throw new Error("发射器（TX）未连接，无法调节降噪。");
    }
    if (guard === "muted") {
      throw new Error("麦克风处于静音状态，暂不可调节降噪。");
    }

    const nextLevel = clampLarkA2NoiseLevel(targetLevel);
    const effective = this.snapshot.pendingNoiseLevel ?? this.snapshot.noiseLevel;
    if (nextLevel === effective && this.queuedNoiseLevel === null) {
      return;
    }

    this.queuedNoiseLevel = nextLevel;
    this.update({
      noiseLevel: nextLevel,
      pendingNoiseLevel: nextLevel,
      error: null,
    });

    if (this.noiseSetInFlight) {
      return;
    }

    this.noiseSetInFlight = true;
    try {
      while (this.queuedNoiseLevel !== null) {
        const requested = this.queuedNoiseLevel;
        this.queuedNoiseLevel = null;
        const steps = planLarkA2NoiseTransition(this.confirmedNoiseLevel, requested);
        if (steps.length === 0) continue;

        for (const step of steps) {
          await this.sendRawCommand(step.cmd, step.payload, device, epoch);
        }
        const sentAt = await this.sendRawCommand(
          LARK_A2_COMMAND.HEART_GET,
          undefined,
          device,
          epoch,
        );
        const confirmed = await this.waitForHeartAfter(sentAt, HEARTBEAT_TIMEOUT_MS, device, epoch);
        if (!confirmed) {
          throw new Error("未收到降噪状态确认回包。");
        }
      }
      if (!this.isActiveConnection(device, epoch)) return;
      this.update({
        noiseLevel: this.confirmedNoiseLevel,
        pendingNoiseLevel: null,
      });
    } catch (cause) {
      if (this.isActiveConnection(device, epoch)) {
        this.queuedNoiseLevel = null;
        this.update({
          noiseLevel: this.confirmedNoiseLevel,
          pendingNoiseLevel: null,
        });
      }
      throw cause;
    } finally {
      if (this.isActiveConnection(device, epoch)) {
        this.noiseSetInFlight = false;
      }
    }
  }
}

export const larkA2Device = new LarkA2DeviceController();

export function useLarkA2Device(): LarkA2Snapshot {
  return useSyncExternalStore(
    larkA2Device.subscribe,
    larkA2Device.getSnapshot,
    larkA2Device.getSnapshot,
  );
}

const getLarkA2ConnectedSnapshot = (): boolean => larkA2Device.getSnapshot().status === "connected";

export function useLarkA2Connected(): boolean {
  return useSyncExternalStore(
    larkA2Device.subscribe,
    getLarkA2ConnectedSnapshot,
    getLarkA2ConnectedSnapshot,
  );
}
