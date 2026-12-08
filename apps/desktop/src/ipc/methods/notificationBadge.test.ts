import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { beforeEach, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";

const native = vi.hoisted(() => ({
  setBadgeCount: vi.fn(),
  setOverlayIcon: vi.fn(),
  setIcon: vi.fn(),
  isDestroyed: vi.fn(() => false),
  getFocusedWindow: vi.fn(() => null as object | null),
  image: { isEmpty: vi.fn(() => false) },
  defaultImage: { isEmpty: vi.fn(() => false) },
  createFromDataURL: vi.fn(),
  createFromPath: vi.fn(),
  webContents: { send: vi.fn() },
  listeners: new Map<string, () => void>(),
}));
vi.mock("electron", () => ({
  app: {
    setBadgeCount: native.setBadgeCount,
    on: (event: string, listener: () => void) => native.listeners.set(event, listener),
    removeListener: (event: string) => native.listeners.delete(event),
  },
  BrowserWindow: {
    getFocusedWindow: native.getFocusedWindow,
    getAllWindows: () => [native],
  },
  nativeImage: {
    createFromDataURL: native.createFromDataURL,
    createFromPath: native.createFromPath,
  },
}));

import * as DesktopAssets from "../../app/DesktopAssets.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { installNotificationBadge } from "./notificationBadge.ts";

const badge = { count: 2, image: "data:image/png;base64,aGVsbG8=" };

beforeEach(() => {
  vi.clearAllMocks();
  native.getFocusedWindow.mockReturnValue(null);
  native.isDestroyed.mockReturnValue(false);
  native.image.isEmpty.mockReturnValue(false);
  native.defaultImage.isEmpty.mockReturnValue(false);
  native.createFromDataURL.mockReturnValue(native.image);
  native.createFromPath.mockReturnValue(native.defaultImage);
  native.setBadgeCount.mockImplementation(() => true);
  native.listeners.clear();
});

it.effect("validates IPC and clears on native focus, quit, and disposal", () =>
  Effect.gen(function* () {
    const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* installNotificationBadge();
        const handler = handlers.get("desktop:set-notification-badge")!;
        const event = { sender: { id: 1 } };
        for (const invalid of [
          { ...badge, count: -1 },
          { ...badge, count: 0.5 },
          { ...badge, count: Infinity },
          { ...badge, image: "https://example.com/icon.png" },
          { ...badge, image: `data:image/png;base64,${"a".repeat(16_384)}` },
        ]) {
          yield* Effect.promise(() => expect(handler(event, invalid)).rejects.toBeDefined());
        }
        expect(native.setBadgeCount).not.toHaveBeenCalled();
        yield* Effect.promise(() => Promise.resolve(handler(event, badge)));
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(2);
        native.listeners.get("browser-window-focus")!();
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);
        expect(native.webContents.send).toHaveBeenCalledWith("desktop:set-notification-badge");
        native.getFocusedWindow.mockReturnValue({});
        yield* Effect.promise(() => Promise.resolve(handler(event, badge)));
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);
        expect(native.webContents.send).toHaveBeenCalledTimes(2);
        yield* Effect.promise(() => Promise.resolve(handler(event, { count: 0, image: null })));
        expect(native.webContents.send).toHaveBeenCalledTimes(2);
        native.getFocusedWindow.mockReturnValue(null);
        yield* Effect.promise(() => Promise.resolve(handler(event, badge)));
        native.listeners.get("before-quit")!();
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);
      }),
    ).pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provide([
        ElectronApp.layer,
        DesktopIpc.layerTest({
          handle: (channel, handler) => {
            handlers.set(channel, handler);
          },
          removeHandler: (channel) => {
            handlers.delete(channel);
          },
          on: vi.fn(),
          removeAllListeners: vi.fn(),
        }),
      ]),
    );
    expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);
    expect(native.listeners.size).toBe(0);
    expect(handlers.size).toBe(0);
  }),
);

it.effect(
  "swaps Windows taskbar window icon on status updates and restores default icon on focus",
  () =>
    Effect.gen(function* () {
      const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
      const assetsLayer = Layer.succeed(
        DesktopAssets.DesktopAssets,
        DesktopAssets.DesktopAssets.of({
          iconPaths: Effect.succeed({
            ico: Option.some("C:\\app\\icon.ico"),
            icns: Option.none(),
            png: Option.some("C:\\app\\icon.png"),
          }),
          resolveResourcePath: () => Effect.succeedNone,
        }),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* installNotificationBadge();
          const handler = handlers.get("desktop:set-taskbar-icon")!;
          const event = { sender: { id: 1 } };

          yield* Effect.promise(() =>
            expect(
              handler(event, { state: "unknown", image: "data:image/png;base64,aGVsbG8=" }),
            ).rejects.toBeDefined(),
          );
          yield* Effect.promise(() =>
            expect(
              handler(event, { state: "completed", image: "https://example.com/icon.png" }),
            ).rejects.toBeDefined(),
          );
          expect(native.setIcon).not.toHaveBeenCalled();

          yield* Effect.promise(() =>
            Promise.resolve(
              handler(event, { state: "completed", image: "data:image/png;base64,aGVsbG8=" }),
            ),
          );
          expect(native.setIcon).toHaveBeenLastCalledWith(native.image);
          expect(native.setOverlayIcon).toHaveBeenLastCalledWith(null, "");

          // Focusing restores the original default .ico icon.
          native.listeners.get("browser-window-focus")!();
          expect(native.setIcon).toHaveBeenLastCalledWith(native.defaultImage);

          // Updates while focused do not override the default icon.
          native.getFocusedWindow.mockReturnValue({});
          native.setIcon.mockClear();
          yield* Effect.promise(() =>
            Promise.resolve(
              handler(event, { state: "attention", image: "data:image/png;base64,aGVsbG8=" }),
            ),
          );
          expect(native.setIcon).not.toHaveBeenCalled();
        }),
      ).pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provide([
          assetsLayer,
          ElectronApp.layer,
          DesktopIpc.layerTest({
            handle: (channel, handler) => {
              handlers.set(channel, handler);
            },
            removeHandler: (channel) => {
              handlers.delete(channel);
            },
            on: vi.fn(),
            removeAllListeners: vi.fn(),
          }),
        ]),
      );
    }),
);
