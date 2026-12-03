import type * as Electron from "electron";

export const LARK_A2_VENDOR_ID = 0x3547;
export const LARK_A2_PRODUCT_ID = 0x0411;

export function isLarkA2HidDevice(
  device:
    | {
        readonly vendorId?: number | string | undefined;
        readonly productId?: number | string | undefined;
      }
    | null
    | undefined,
): boolean {
  return (
    device !== null &&
    device !== undefined &&
    device.vendorId === LARK_A2_VENDOR_ID &&
    device.productId === LARK_A2_PRODUCT_ID
  );
}

const configuredHidSessions = new WeakSet<Electron.Session>();

/**
 * Allows the main Electron renderer session to access the Hollyland LARK A2
 * WebHID interface (`0x3547:0x0411`) for battery telemetry and noise-reduction
 * control without granting WebHID access to arbitrary devices or preview guests.
 */
export function installLarkA2HidHandlers(session: Electron.Session | null | undefined): boolean {
  if (!session || configuredHidSessions.has(session)) {
    return false;
  }
  if (
    typeof session.setDevicePermissionHandler !== "function" ||
    typeof session.on !== "function"
  ) {
    return false;
  }
  configuredHidSessions.add(session);

  session.setDevicePermissionHandler((details) => {
    if (details.deviceType !== "hid") {
      return false;
    }
    return isLarkA2HidDevice(details.device);
  });

  session.on("select-hid-device", (event, details, callback) => {
    event.preventDefault();
    const match = details.deviceList.find((device) => isLarkA2HidDevice(device));
    callback(match?.deviceId ?? "");
  });

  return true;
}
