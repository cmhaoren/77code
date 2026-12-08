import type { DesktopTaskbarIconState, EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { msg } from "gt-react";

import completionUrl from "./assets/notification-completion.mp3";
import inputUrl from "./assets/notification-input.mp3";

type NotificationMode = ClientSettings["notificationMode"];
export const NOTIFICATION_MODE_LABELS = {
  off: msg("Off", { $context: "notification setting, no notifications or sound" }),
  notifications: msg("Notifications only"),
  sound: msg("Sound only"),
  "notifications-and-sound": msg("Notifications with sound"),
} satisfies Record<NotificationMode, string>;

export function hasNotificationSound(mode: NotificationMode) {
  return mode === "sound" || mode === "notifications-and-sound";
}

export function hasDesktopNotifications(mode: NotificationMode) {
  return mode === "notifications" || mode === "notifications-and-sound";
}

const TAG_HASH_OFFSET_BASIS = 0xcbf29ce484222325n;
const TAG_HASH_PRIME = 0x100000001b3n;
const TAG_HASH_MASK = 0xffffffffffffffffn;

/** Windows drops toast notifications with the 73-character environment/thread tag. */
export function threadNotificationTag(environmentId: EnvironmentId, threadId: ThreadId): string {
  const key = `${environmentId}:${threadId}`;
  let hash = TAG_HASH_OFFSET_BASIS;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= BigInt(key.charCodeAt(index));
    hash = (hash * TAG_HASH_PRIME) & TAG_HASH_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}

let originalFavicon: HTMLLinkElement | undefined;
let badgeFavicon: HTMLLinkElement | undefined;

export function setNotificationBadge(count: number) {
  const bridge = window.desktopBridge;
  let image: string | null = null;
  if (count > 0 && (!bridge || bridge.getClientPlatform() === "win32")) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = "#e5484d";
      context.beginPath();
      context.arc(32, 32, 28, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = "white";
      context.font = `600 ${count > 9 ? 30 : 40}px "Segoe UI", sans-serif`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(count > 9 ? "9+" : String(count), 32, 34);
      image = canvas.toDataURL("image/png");
    }
  }
  if (!bridge) {
    if (image) {
      if (!badgeFavicon) {
        originalFavicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? undefined;
        badgeFavicon = document.createElement("link");
        badgeFavicon.rel = "icon";
        badgeFavicon.type = "image/png";
        badgeFavicon.sizes.value = "64x64";
        originalFavicon?.remove();
        document.head.append(badgeFavicon);
      }
      badgeFavicon.href = image;
    } else if (badgeFavicon) {
      badgeFavicon.remove();
      badgeFavicon = undefined;
      if (originalFavicon) document.head.append(originalFavicon);
      originalFavicon = undefined;
    }
  }
  void bridge?.setNotificationBadge({ count, image }).catch(() => undefined);
}

/** Matches `assets/prod/logo.svg` (`77` glyph polygons on a 128×128 rounded square). */
const LOGO_77_GLYPH_POLYGONS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [
    [23.5, 34],
    [62.5, 34],
    [62.5, 45.5],
    [44, 94],
    [30.5, 94],
    [49, 46],
    [23.5, 46],
  ],
  [
    [70.5, 34],
    [109.5, 34],
    [109.5, 45.5],
    [91, 94],
    [77.5, 94],
    [96, 46],
    [70.5, 46],
  ],
];

const TASKBAR_ICON_PALETTE: Readonly<
  Record<
    Exclude<DesktopTaskbarIconState, "idle">,
    { readonly fill: string; readonly stroke: string }
  >
> = {
  attention: { fill: "#EA580C", stroke: "rgba(255, 255, 255, 0.28)" },
  failed: { fill: "#DC2626", stroke: "rgba(255, 255, 255, 0.28)" },
  completed: { fill: "#16A34A", stroke: "rgba(255, 255, 255, 0.28)" },
};

const taskbarIconCache = new Map<Exclude<DesktopTaskbarIconState, "idle">, string>();
let lastTaskbarIconState: DesktopTaskbarIconState = "idle";

function drawRoundedRectPath(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  context.beginPath();
  if (typeof context.roundRect === "function") {
    context.roundRect(x, y, width, height, radius);
    return;
  }
  context.moveTo(x + radius, y);
  context.lineTo(x + width - radius, y);
  context.quadraticCurveTo(x + width, y, x + width, y + radius);
  context.lineTo(x + width, y + height - radius);
  context.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  context.lineTo(x + radius, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - radius);
  context.lineTo(x, y + radius);
  context.quadraticCurveTo(x, y, x + radius, y);
  context.closePath();
}

export function renderTaskbarIconDataUrl(
  state: Exclude<DesktopTaskbarIconState, "idle">,
): string | null {
  const cached = taskbarIconCache.get(state);
  if (cached !== undefined) return cached;
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const colors = TASKBAR_ICON_PALETTE[state];
  drawRoundedRectPath(context, 0, 0, 128, 128, 28);
  context.fillStyle = colors.fill;
  context.fill();
  drawRoundedRectPath(context, 1.5, 1.5, 125, 125, 26.5);
  context.strokeStyle = colors.stroke;
  context.lineWidth = 2;
  context.stroke();
  context.fillStyle = "#FFFFFF";
  context.beginPath();
  for (const polygon of LOGO_77_GLYPH_POLYGONS) {
    const first = polygon[0];
    if (!first) continue;
    context.moveTo(first[0], first[1]);
    for (let index = 1; index < polygon.length; index += 1) {
      const point = polygon[index]!;
      context.lineTo(point[0], point[1]);
    }
    context.closePath();
  }
  context.fill();
  const dataUrl = canvas.toDataURL("image/png");
  if (!dataUrl.startsWith("data:image/png;base64,")) return null;
  taskbarIconCache.set(state, dataUrl);
  return dataUrl;
}

export function setDesktopTaskbarIcon(state: DesktopTaskbarIconState) {
  const bridge = window.desktopBridge;
  if (!bridge?.setTaskbarIcon) return;
  const platform = bridge.getClientPlatform();
  if (platform !== "win32" && platform !== "linux") return;
  if (state === lastTaskbarIconState) return;
  lastTaskbarIconState = state;
  const image = state === "idle" ? null : renderTaskbarIconDataUrl(state);
  void bridge.setTaskbarIcon({ state, image }).catch(() => undefined);
}

let audioContext: AudioContext | undefined;
const buffers = new Map<string, Promise<AudioBuffer>>();
/** When each sound's current playback ends, on the audio context's clock. */
const playingUntil = new Map<string, number>();

function loadNotificationBuffer(context: AudioContext, url: string): Promise<AudioBuffer> {
  let buffer = buffers.get(url);
  if (!buffer) {
    buffer = fetch(url)
      .then((response) => response.arrayBuffer())
      .then((data) => context.decodeAudioData(data))
      .catch((error: unknown) => {
        buffers.delete(url);
        throw error;
      });
    buffers.set(url, buffer);
  }
  return buffer;
}

/** Called from a gesture so browsers allow later background playback. */
export function unlockNotificationAudio() {
  const firstUnlock = audioContext === undefined;
  audioContext ??= new AudioContext();
  void audioContext.resume().catch(() => undefined);
  if (!firstUnlock) return;
  // Fetch and decode during interaction so the first alert is ready when the thread finishes.
  for (const url of [completionUrl, inputUrl]) {
    void loadNotificationBuffer(audioContext, url).catch(() => undefined);
  }
}

export async function playNotificationSound(
  kind: "completion" | "input",
  shouldPlay: () => boolean,
) {
  if (!audioContext || audioContext.state !== "running") return;
  const context = audioContext;
  const url = kind === "completion" ? completionUrl : inputUrl;
  try {
    const decoded = await loadNotificationBuffer(context, url);
    if (!shouldPlay() || context.state !== "running") return;
    // Coalesce same-sound bursts after decode to avoid clipping; input and completion alerts keep separate slots.
    if (context.currentTime < (playingUntil.get(url) ?? 0)) return;
    const source = context.createBufferSource();
    source.buffer = decoded;
    source.connect(context.destination);
    source.start();
    playingUntil.set(url, context.currentTime + decoded.duration);
  } catch {
    // A failed load is retried on the next alert.
  }
}
