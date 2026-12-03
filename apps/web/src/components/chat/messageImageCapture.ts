import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";

const DEFAULT_CAPTURE_SCALE = 2;
const MIN_CAPTURE_SCALE = 0.5;
const MAX_CAPTURE_CANVAS_SIDE = 14_000;
const MAX_CAPTURE_CANVAS_AREA = 64_000_000;
const DEFAULT_READY_TIMEOUT_MS = 5_000;
const MAX_EXPANDED_CAPTURE_WIDTH_PX = 1_200;
const CAPTURE_HORIZONTAL_BUFFER_PX = 32;

export type CopyImageResult = "copied" | "downloaded";

export function computeCaptureScale(width: number, height: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return DEFAULT_CAPTURE_SCALE;
  }

  const maxSide = Math.max(width, height);
  const scaleBySide = MAX_CAPTURE_CANVAS_SIDE / maxSide;
  const scaleByArea = Math.sqrt(MAX_CAPTURE_CANVAS_AREA / (width * height));
  const rawScale = Math.min(DEFAULT_CAPTURE_SCALE, scaleBySide, scaleByArea);
  const clamped = Math.max(MIN_CAPTURE_SCALE, rawScale);
  return Math.floor(clamped * 100) / 100;
}

function forceImagesEager(container: HTMLElement): void {
  for (const img of container.querySelectorAll("img")) {
    if (img.loading === "lazy") {
      img.loading = "eager";
    }
  }
}

function isCaptureSurfaceSettled(container: HTMLElement): boolean {
  forceImagesEager(container);

  if (container.querySelector("pre.invisible[aria-hidden]") !== null) {
    return false;
  }

  // Wait for ChatMarkdownImage asset URL minting and hidden preload img decode to settle.
  if (
    container.querySelector('span[role="status"][data-markdown-copy]') !== null ||
    container.querySelector("img.invisible") !== null
  ) {
    return false;
  }

  const mermaidBlocks = container.querySelectorAll<HTMLElement>("[data-markdown-mermaid]");
  for (const block of mermaidBlocks) {
    const hasSvg = block.querySelector("svg") !== null;
    const hasError = block.querySelector("button[hidden]") !== null;
    if (!hasSvg && !hasError) {
      return false;
    }
  }

  return true;
}

function waitForAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

function waitWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  if (timeoutMs <= 0) {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(undefined), timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      () => {
        window.clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

function waitForImagesReady(container: HTMLElement, timeoutMs: number): Promise<void> {
  const images = [...container.querySelectorAll("img")];
  if (images.length === 0) {
    return Promise.resolve();
  }

  const imagePromises = images.map(async (img) => {
    if (!img.complete) {
      await new Promise<void>((resolve) => {
        const done = () => {
          img.removeEventListener("load", done);
          img.removeEventListener("error", done);
          resolve();
        };
        img.addEventListener("load", done, { once: true });
        img.addEventListener("error", done, { once: true });
      });
    }
    if (typeof img.decode === "function") {
      await img.decode().catch(() => undefined);
    }
  });

  return waitWithTimeout(Promise.all(imagePromises), timeoutMs).then(() => undefined);
}

async function waitForCaptureSurfaceReady(
  container: HTMLElement,
  timeoutMs = DEFAULT_READY_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  if (!isCaptureSurfaceSettled(container)) {
    await new Promise<void>((resolve) => {
      const remaining = Math.max(0, deadline - Date.now());
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        observer.disconnect();
        window.clearTimeout(timer);
        resolve();
      };
      const observer = new MutationObserver(() => {
        if (isCaptureSurfaceSettled(container)) {
          finish();
        }
      });
      observer.observe(container, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "hidden", "aria-hidden", "role", "src"],
      });
      const timer = window.setTimeout(finish, remaining);
      if (isCaptureSurfaceSettled(container)) {
        finish();
      }
    });
  }

  const fontsReady = document.fonts?.ready;
  if (fontsReady) {
    await waitWithTimeout(fontsReady, Math.max(0, deadline - Date.now()));
  }

  await waitForImagesReady(container, Math.max(0, deadline - Date.now()));
  await waitForAnimationFrame();
  await waitForAnimationFrame();
}

export function resolveOpaqueBackgroundColor(element: HTMLElement): string {
  const candidates = [
    getComputedStyle(element).backgroundColor,
    getComputedStyle(document.body).backgroundColor,
    getComputedStyle(document.documentElement).backgroundColor,
  ];
  for (const candidate of candidates) {
    if (candidate && candidate !== "transparent" && candidate !== "rgba(0, 0, 0, 0)") {
      return candidate;
    }
  }
  return "#ffffff";
}

export async function captureElementToPngBlob(element: HTMLElement): Promise<Blob> {
  await waitForCaptureSurfaceReady(element);

  const previousInlineWidth = element.style.width;
  try {
    // Expand the card smoothly if a wide table overflows the default 720px lane.
    if (element.scrollWidth > element.clientWidth + 1) {
      const expandedWidth = Math.min(
        element.scrollWidth + CAPTURE_HORIZONTAL_BUFFER_PX,
        MAX_EXPANDED_CAPTURE_WIDTH_PX,
      );
      element.style.width = `${expandedWidth}px`;
      await waitForAnimationFrame();
    }

    const rect = element.getBoundingClientRect();
    const width = Math.max(1, Math.ceil(rect.width));
    const height = Math.max(1, Math.ceil(rect.height));
    const scale = computeCaptureScale(width, height);
    const backgroundColor = resolveOpaqueBackgroundColor(element);

    const { domToBlob } = await import("modern-screenshot");
    const blob = await domToBlob(element, {
      type: "image/png",
      width,
      height,
      scale,
      backgroundColor,
      maximumCanvasSize: MAX_CAPTURE_CANVAS_SIDE,
      timeout: 10_000,
    });

    if (!blob || blob.size === 0) {
      throw new Error("Failed to render message image.");
    }

    return blob.type === "image/png" ? blob : new Blob([blob], { type: "image/png" });
  } finally {
    element.style.width = previousInlineWidth;
  }
}

function downloadPngBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function copyPngBlobToClipboardOrDownload(
  blob: Blob,
  options?: { readonly filename?: string },
): Promise<CopyImageResult> {
  const filename = options?.filename ?? "message.png";
  const canWriteClipboardImage =
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof ClipboardItem !== "undefined";

  if (!canWriteClipboardImage) {
    downloadPngBlob(blob, filename);
    return "downloaded";
  }

  const item = new ClipboardItem({ "image/png": blob });
  await navigator.clipboard.write([item]);
  return "copied";
}

interface TurnItemLike {
  readonly sourceItemId: string;
  readonly item: {
    readonly runId: string | null;
    readonly type: string;
    readonly status: string;
    readonly toolName?: string | null | undefined;
    readonly output?: unknown;
  };
}

/**
 * Collects completed `html_render` visuals in the same run that sit immediately
 * before `targetItem` (stopping at any earlier assistant message or earlier run),
 * preserving top-to-bottom timeline order.
 */
export function collectPrecedingTurnHtmlRenders(
  items: ReadonlyArray<TurnItemLike>,
  targetItem: TurnItemLike | undefined,
): ReadonlyArray<HtmlRenderReference> {
  if (!targetItem || targetItem.item.runId === null) {
    return [];
  }
  const targetRunId = targetItem.item.runId;
  const targetIndex = items.findIndex((entry) => entry.sourceItemId === targetItem.sourceItemId);
  if (targetIndex <= 0) {
    return [];
  }

  const collected: Array<HtmlRenderReference> = [];
  for (let index = targetIndex - 1; index >= 0; index -= 1) {
    const entry = items[index]!;
    if (entry.item.runId !== targetRunId) {
      break;
    }
    if (entry.item.type === "assistant_message") {
      break;
    }
    if (entry.item.type === "dynamic_tool" && entry.item.status === "completed") {
      const reference = htmlRenderFromToolItem({
        toolName: entry.item.toolName,
        output: entry.item.output,
      });
      if (reference !== undefined) {
        collected.unshift(reference);
      }
    }
  }
  return collected;
}
