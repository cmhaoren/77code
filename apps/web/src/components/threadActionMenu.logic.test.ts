import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  projectFilter: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
  });

  it("disables only rename where no inline title editor exists", () => {
    const items = buildThreadActionMenuItems({ ...baseState, canRename: false });
    expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(["rename"]);
  });

  it("hides archive and delete while locked and restores them when unlocked", () => {
    const unlockedIds = buildThreadActionMenuItems({ ...baseState, isLocked: false }).map(
      (item) => item.id,
    );
    expect(unlockedIds.slice(-3)).toEqual(["lock", "archive", "delete"]);

    const lockedItems = buildThreadActionMenuItems({ ...baseState, isLocked: true });
    const lockedIds = lockedItems.map((item) => item.id);
    expect(lockedIds).not.toContain("archive");
    expect(lockedIds).not.toContain("delete");
    expect(lockedIds).not.toContain("lock");
    expect(lockedIds.at(-1)).toBe("unlock");
    expect(lockedItems.at(-1)?.separatorBefore).toBe(true);
  });

  it("offers Markdown copy and export as read-only actions for every client", () => {
    expect(threadActionRequiresOperate("copy-markdown")).toBe(false);
    expect(threadActionRequiresOperate("export-markdown")).toBe(false);

    const items = buildThreadActionMenuItems({ ...baseState, canOperate: false });
    const copyItem = items.find((item) => item.id === "copy");
    const copyMarkdown = copyItem?.children?.find((child) => child.id === "copy-markdown");
    expect(copyMarkdown).toMatchObject({ label: "Copy Markdown", icon: "file-text" });
    expect(copyMarkdown?.disabled).not.toBe(true);

    const copyIndex = items.findIndex((item) => item.id === "copy");
    expect(items[copyIndex + 1]).toMatchObject({
      id: "export-markdown",
      label: "Export Markdown",
      icon: "download",
    });
    expect(items[copyIndex + 1]?.disabled).not.toBe(true);
  });
});
