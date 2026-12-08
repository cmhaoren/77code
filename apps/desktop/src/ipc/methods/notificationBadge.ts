import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as DesktopAssets from "../../app/DesktopAssets.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { SET_NOTIFICATION_BADGE_CHANNEL, SET_TASKBAR_ICON_CHANNEL } from "../channels.ts";

const PngDataUrl = (maxLength: number) =>
  Schema.String.check(
    Schema.isMaxLength(maxLength),
    Schema.isPattern(/^data:image\/png;base64,[a-z0-9+/]+={0,2}$/i),
  );

const NotificationBadge = Schema.Struct({
  count: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 })),
  image: Schema.NullOr(PngDataUrl(16_384)),
});

const TaskbarIcon = Schema.Struct({
  state: Schema.Literals(["idle", "completed", "attention", "failed"]),
  image: Schema.NullOr(PngDataUrl(32_768)),
});

function logBadgeWarning(message: string, error: unknown): void {
  Effect.runSync(Effect.logWarning(message, error));
}

function loadDefaultWindowIcon(
  platform: NodeJS.Platform,
  iconPaths: DesktopAssets.DesktopIconPaths | undefined,
): Electron.NativeImage | null {
  if (!iconPaths || (platform !== "win32" && platform !== "linux")) return null;
  const candidate = platform === "win32" ? iconPaths.ico : iconPaths.png;
  if (Option.isNone(candidate)) return null;
  try {
    if (typeof Electron.nativeImage.createFromPath !== "function") return null;
    const image = Electron.nativeImage.createFromPath(candidate.value);
    return image.isEmpty() ? null : image;
  } catch (error) {
    logBadgeWarning("Could not load default taskbar icon", error);
    return null;
  }
}

export const installNotificationBadge = Effect.fn("desktop.ipc.installNotificationBadge")(
  function* () {
    const ipc = yield* DesktopIpc.DesktopIpc;
    const app = yield* ElectronApp.ElectronApp;
    const platform = yield* HostProcess.Platform;
    const assetsOption = yield* Effect.serviceOption(DesktopAssets.DesktopAssets);
    const iconPaths = Option.isSome(assetsOption) ? yield* assetsOption.value.iconPaths : undefined;
    const defaultWindowIcon = loadDefaultWindowIcon(platform, iconPaths);
    let hasCustomTaskbarIcon = false;

    const applyNotificationBadge = ({ count, image }: typeof NotificationBadge.Type): void => {
      try {
        if (Electron.BrowserWindow.getFocusedWindow()) count = 0;
        if (platform === "win32") {
          const overlay =
            !hasCustomTaskbarIcon && count > 0 && image
              ? Electron.nativeImage.createFromDataURL(image)
              : null;
          for (const window of Electron.BrowserWindow.getAllWindows()) {
            if (!window.isDestroyed()) {
              window.setOverlayIcon(
                overlay?.isEmpty() ? null : overlay,
                !hasCustomTaskbarIcon && count > 0 ? `${count} threads with new notifications` : "",
              );
            }
          }
        } else if (platform === "darwin" || platform === "linux") {
          Electron.app.setBadgeCount(count);
        }
      } catch (error) {
        logBadgeWarning("Could not update notification badge", error);
      }
    };

    const applyTaskbarIcon = ({ state, image }: typeof TaskbarIcon.Type): void => {
      if (platform !== "win32" && platform !== "linux") return;
      try {
        const focused = Electron.BrowserWindow.getFocusedWindow() !== null;
        if (focused || state === "idle" || !image) {
          if (!hasCustomTaskbarIcon) return;
          hasCustomTaskbarIcon = false;
          if (defaultWindowIcon) {
            for (const window of Electron.BrowserWindow.getAllWindows()) {
              if (!window.isDestroyed() && typeof window.setIcon === "function") {
                window.setIcon(defaultWindowIcon);
              }
            }
          }
          return;
        }
        const nextIcon = Electron.nativeImage.createFromDataURL(image);
        if (nextIcon.isEmpty()) return;
        let updated = false;
        for (const window of Electron.BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed() && typeof window.setIcon === "function") {
            window.setIcon(nextIcon);
            if (platform === "win32") {
              window.setOverlayIcon(null, "");
            }
            updated = true;
          }
        }
        if (updated) {
          hasCustomTaskbarIcon = true;
        }
      } catch (error) {
        logBadgeWarning("Could not update taskbar icon", error);
      }
    };

    const clear = () => {
      applyTaskbarIcon({ state: "idle", image: null });
      applyNotificationBadge({ count: 0, image: null });
      for (const window of Electron.BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send(SET_NOTIFICATION_BADGE_CHANNEL);
      }
    };
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: SET_NOTIFICATION_BADGE_CHANNEL,
        payload: NotificationBadge,
        result: Schema.Void,
        handler: (badge) =>
          Effect.sync(() => {
            if (badge.count > 0 && Electron.BrowserWindow.getFocusedWindow()) clear();
            else applyNotificationBadge(badge);
          }),
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: SET_TASKBAR_ICON_CHANNEL,
        payload: TaskbarIcon,
        result: Schema.Void,
        handler: (payload) =>
          Effect.sync(() => {
            if (payload.state !== "idle" && Electron.BrowserWindow.getFocusedWindow()) {
              clear();
            } else {
              applyTaskbarIcon(payload);
            }
          }),
      }),
    );
    yield* app.on("browser-window-focus", clear);
    yield* app.on("before-quit", clear);
    yield* Effect.addFinalizer(() => Effect.sync(clear));
  },
);
