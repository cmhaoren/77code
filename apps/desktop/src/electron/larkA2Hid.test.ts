import type * as Electron from "electron";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  installLarkA2HidHandlers,
  isLarkA2HidDevice,
  LARK_A2_PRODUCT_ID,
  LARK_A2_VENDOR_ID,
} from "./larkA2Hid.ts";

describe("larkA2Hid", () => {
  it("matches only the Hollyland LARK A2 USB HID device", () => {
    expect(isLarkA2HidDevice({ vendorId: LARK_A2_VENDOR_ID, productId: LARK_A2_PRODUCT_ID })).toBe(
      true,
    );
    expect(isLarkA2HidDevice({ vendorId: LARK_A2_VENDOR_ID, productId: 0x0412 })).toBe(false);
    expect(isLarkA2HidDevice({ vendorId: 0x1234, productId: LARK_A2_PRODUCT_ID })).toBe(false);
    expect(isLarkA2HidDevice(null)).toBe(false);
  });

  it("permits and auto-selects only LARK A2 HID devices once per session", () => {
    const setDevicePermissionHandler = vi.fn();
    const on = vi.fn();
    const fakeSession = {
      setDevicePermissionHandler,
      on,
    } as unknown as Electron.Session;

    expect(installLarkA2HidHandlers(fakeSession)).toBe(true);
    // Idempotent on the same session.
    expect(installLarkA2HidHandlers(fakeSession)).toBe(false);
    expect(setDevicePermissionHandler).toHaveBeenCalledTimes(1);

    const permissionHandler = setDevicePermissionHandler.mock.calls[0]?.[0] as (details: {
      deviceType: string;
      device?: { vendorId?: number; productId?: number };
    }) => boolean;
    const selectCall = on.mock.calls.find((call) => call[0] === "select-hid-device");
    const selectListener = selectCall?.[1] as (
      event: { preventDefault: () => void },
      details: { deviceList: Array<{ deviceId: string; vendorId: number; productId: number }> },
      callback: (deviceId?: string) => void,
    ) => void;

    expect(
      permissionHandler({
        deviceType: "hid",
        device: { vendorId: LARK_A2_VENDOR_ID, productId: LARK_A2_PRODUCT_ID },
      }),
    ).toBe(true);
    expect(
      permissionHandler({
        deviceType: "hid",
        device: { vendorId: 0x046d, productId: 0xc52b },
      }),
    ).toBe(false);
    expect(
      permissionHandler({
        deviceType: "usb",
        device: { vendorId: LARK_A2_VENDOR_ID, productId: LARK_A2_PRODUCT_ID },
      }),
    ).toBe(false);

    const preventDefault = vi.fn();
    const callback = vi.fn();
    selectListener(
      { preventDefault },
      {
        deviceList: [
          { deviceId: "other-1", vendorId: 0x046d, productId: 0xc52b },
          { deviceId: "lark-1", vendorId: LARK_A2_VENDOR_ID, productId: LARK_A2_PRODUCT_ID },
        ],
      },
      callback,
    );
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith("lark-1");

    const emptyCallback = vi.fn();
    selectListener(
      { preventDefault: vi.fn() },
      { deviceList: [{ deviceId: "other-1", vendorId: 0x046d, productId: 0xc52b }] },
      emptyCallback,
    );
    expect(emptyCallback).toHaveBeenCalledWith("");
  });
});
