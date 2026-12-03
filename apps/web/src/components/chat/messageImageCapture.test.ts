import { describe, expect, it, vi } from "vite-plus/test";

import {
  collectPrecedingTurnHtmlRenders,
  computeCaptureScale,
  copyPngBlobToClipboardOrDownload,
} from "./messageImageCapture";

describe("computeCaptureScale", () => {
  it("uses 2x retina scale for normal message cards", () => {
    expect(computeCaptureScale(720, 480)).toBe(2);
    expect(computeCaptureScale(720, 4_000)).toBe(2);
  });

  it("steps down scale smoothly for very tall messages to stay within canvas limits", () => {
    const scale = computeCaptureScale(720, 10_000);
    expect(scale).toBeLessThan(2);
    expect(scale).toBeGreaterThanOrEqual(1);
    expect(10_000 * scale).toBeLessThanOrEqual(14_000);
  });

  it("keeps extreme heights within the minimum safe floor", () => {
    expect(computeCaptureScale(720, 40_000)).toBe(0.5);
  });

  it("falls back to 2x on non-positive or non-finite bounds", () => {
    expect(computeCaptureScale(0, 100)).toBe(2);
    expect(computeCaptureScale(720, Number.NaN)).toBe(2);
  });
});

describe("copyPngBlobToClipboardOrDownload", () => {
  it("writes an image/png ClipboardItem when navigator.clipboard.write is available", async () => {
    const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    const write = vi.fn().mockResolvedValue(undefined);

    class FakeClipboardItem {
      readonly items: Record<string, Blob>;
      constructor(items: Record<string, Blob>) {
        this.items = items;
      }
    }

    vi.stubGlobal("navigator", { clipboard: { write } });
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    try {
      const result = await copyPngBlobToClipboardOrDownload(blob);
      expect(result).toBe("copied");
      expect(write).toHaveBeenCalledTimes(1);
      const [items] = write.mock.calls[0] as [Array<FakeClipboardItem>];
      expect(items).toHaveLength(1);
      expect(items[0]?.items["image/png"]).toBe(blob);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("falls back to downloading a PNG file when ClipboardItem is unavailable", async () => {
    const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    const click = vi.fn();
    const remove = vi.fn();
    const append = vi.fn();
    const link = {
      href: "",
      download: "",
      rel: "",
      click,
      remove,
    };

    vi.stubGlobal("navigator", {});
    vi.stubGlobal("ClipboardItem", undefined);
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => "blob:mock-png"),
      revokeObjectURL: vi.fn(),
    });
    vi.stubGlobal("document", {
      createElement: vi.fn(() => link),
      body: { append },
    });
    vi.stubGlobal("window", {
      setTimeout: vi.fn(() => 1),
    });
    try {
      const result = await copyPngBlobToClipboardOrDownload(blob, {
        filename: "test-message.png",
      });
      expect(result).toBe("downloaded");
      expect(link.href).toBe("blob:mock-png");
      expect(link.download).toBe("test-message.png");
      expect(append).toHaveBeenCalledWith(link);
      expect(click).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rethrows clipboard permission errors instead of silently swallowing them", async () => {
    const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    const denied = new Error("Clipboard access denied");
    const write = vi.fn().mockRejectedValue(denied);

    class FakeClipboardItem {
      constructor(public readonly items: Record<string, Blob>) {}
    }

    vi.stubGlobal("navigator", { clipboard: { write } });
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    try {
      await expect(copyPngBlobToClipboardOrDownload(blob)).rejects.toThrow(
        "Clipboard access denied",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("collectPrecedingTurnHtmlRenders", () => {
  const htmlRenderItem = (id: string, runId: string, attachmentId: string, title: string) => ({
    sourceItemId: id,
    item: {
      runId,
      type: "dynamic_tool",
      status: "completed",
      toolName: "mcp__t3-code__html_render",
      output: { htmlRender: { attachmentId, title, height: 420 } },
    },
  });

  it("collects preceding html_render visuals in order for the same run and stops at earlier replies", () => {
    const items = [
      htmlRenderItem("old-visual", "run-1", "att-old", "Old"),
      {
        sourceItemId: "msg-1",
        item: { runId: "run-2", type: "assistant_message", status: "completed" },
      },
      htmlRenderItem("v1", "run-2", "att-1", "Ranking Table"),
      {
        sourceItemId: "tool-other",
        item: { runId: "run-2", type: "dynamic_tool", status: "completed", toolName: "read_file" },
      },
      htmlRenderItem("v2", "run-2", "att-2", "Scatter Plot"),
      {
        sourceItemId: "msg-2",
        item: { runId: "run-2", type: "assistant_message", status: "completed" },
      },
    ];

    const collected = collectPrecedingTurnHtmlRenders(items, items[5]);
    expect(collected.map((ref) => ref.attachmentId)).toEqual(["att-1", "att-2"]);
    expect(collectPrecedingTurnHtmlRenders(items, items[1])).toEqual([]);
  });

  it("ignores incomplete tool items and runless messages", () => {
    const items = [
      {
        sourceItemId: "pending",
        item: {
          runId: "run-3",
          type: "dynamic_tool",
          status: "in_progress",
          toolName: "mcp__t3-code__html_render",
          output: { htmlRender: { attachmentId: "att-pending", title: "Pending", height: 300 } },
        },
      },
      {
        sourceItemId: "msg",
        item: { runId: "run-3", type: "assistant_message", status: "completed" },
      },
    ];
    expect(collectPrecedingTurnHtmlRenders(items, items[1])).toEqual([]);
    expect(
      collectPrecedingTurnHtmlRenders(items, {
        sourceItemId: "runless",
        item: { runId: null, type: "assistant_message", status: "completed" },
      }),
    ).toEqual([]);
  });
});
