import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AnchoredToastProvider } from "../ui/toast";
import { HostImageUrlContext } from "./hostImageUrl";
import { MessageCopyImageButton } from "./MessageCopyImageButton";

const SAMPLE_MARKDOWN = [
  "## Summary",
  "",
  "Here is a **formatted** assistant reply with a list:",
  "",
  "- First item",
  "- Second item with `inlineCode()`",
  "",
  "| Column A | Column B |",
  "| --- | --- |",
  "| Alpha | 42 |",
  "",
  "```ts",
  "export const answer = 42;",
  "```",
].join("\n");

it("renders offscreen markdown to a real PNG blob, writes it to the clipboard, and unmounts the capture host", async () => {
  await using screen = await render(
    <AnchoredToastProvider timeout={0}>
      <MessageCopyImageButton text={SAMPLE_MARKDOWN} />
    </AnchoredToastProvider>,
  );

  let capturedItems: ReadonlyArray<ClipboardItem> | null = null;
  using _write = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
    capturedItems = items;
  });

  const button = screen.getByRole("button", { name: "Copy as image" });
  await button.click();

  await expect.element(screen.getByRole("button", { name: "Copied as image" })).toBeDisabled();

  expect(capturedItems).not.toBeNull();
  expect(capturedItems).toHaveLength(1);
  const pngBlob = await capturedItems![0]!.getType("image/png");
  expect(pngBlob.type).toBe("image/png");
  expect(pngBlob.size).toBeGreaterThan(200);

  // Verify the PNG magic signature (89 50 4E 47 0D 0A 1A 0A).
  const header = new Uint8Array(await pngBlob.slice(0, 8).arrayBuffer());
  expect([...header]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // Offscreen portal must be cleaned up once capture finishes.
  expect(document.querySelector("[data-message-image-capture]")).toBeNull();
});

it("shows an error toast when clipboard image write is denied and lets the user retry", async () => {
  await using screen = await render(
    <AnchoredToastProvider timeout={0}>
      <MessageCopyImageButton text="Short **reply**" />
    </AnchoredToastProvider>,
  );

  using _write = vi
    .spyOn(navigator.clipboard, "write")
    .mockRejectedValueOnce(new DOMException("Clipboard write denied", "NotAllowedError"))
    .mockResolvedValue(undefined);

  const button = screen.getByRole("button", { name: "Copy as image" });
  await button.click();

  await expect.element(page.getByText("Clipboard write denied")).toBeVisible();
  await expect.element(button).toBeEnabled();
  expect(document.querySelector("[data-message-image-capture]")).toBeNull();

  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await button.click();

  await expect.element(screen.getByRole("button", { name: "Copied as image" })).toBeDisabled();
});

it("stitches preceding html_render visuals above the markdown reply into one combined PNG", async () => {
  const html = `<!doctype html><html><body style="margin:0;padding:12px"><div style="height:140px;background:#2563eb;color:#fff;padding:12px">Chart Card</div></body></html>`;
  const htmlUrl = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  try {
    await using screen = await render(
      <AnchoredToastProvider timeout={0}>
        <MessageCopyImageButton
          text={"## Methodology\n\nExplanation below the visual."}
          resolveHtmlRenderUrls={async () => [htmlUrl]}
        />
      </AnchoredToastProvider>,
    );

    let capturedItems: ReadonlyArray<ClipboardItem> | null = null;
    using _write = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      capturedItems = items;
    });

    await screen.getByRole("button", { name: "Copy as image" }).click();
    await expect.element(screen.getByRole("button", { name: "Copied as image" })).toBeDisabled();

    const pngBlob = await capturedItems![0]!.getType("image/png");
    const bitmap = await createImageBitmap(pngBlob);
    // Combined width = 728*2 + 48*2 outer padding; combined height includes both the 140px+ chart and the markdown prose.
    expect(bitmap.width).toBeGreaterThanOrEqual(1456);
    expect(bitmap.height).toBeGreaterThan(450);
    bitmap.close();
  } finally {
    URL.revokeObjectURL(htmlUrl);
  }
});

it("waits for lazy markdown images to load and includes their actual pixels in the copied PNG", async () => {
  // Generate a distinct vivid-red PNG data URL to embed via Markdown image syntax.
  const imgCanvas = document.createElement("canvas");
  imgCanvas.width = 160;
  imgCanvas.height = 100;
  const imgCtx = imgCanvas.getContext("2d")!;
  imgCtx.fillStyle = "#e11d48";
  imgCtx.fillRect(0, 0, 160, 100);
  const redPngDataUrl = imgCanvas.toDataURL("image/png");

  await using screen = await render(
    <AnchoredToastProvider timeout={0}>
      <HostImageUrlContext value={() => redPngDataUrl}>
        <MessageCopyImageButton
          text={"Here is the generated preview:\n\n![Red preview](/tmp/red-preview.png)"}
        />
      </HostImageUrlContext>
    </AnchoredToastProvider>,
  );

  let capturedItems: ReadonlyArray<ClipboardItem> | null = null;
  using _write = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
    capturedItems = items;
  });

  await screen.getByRole("button", { name: "Copy as image" }).click();
  await expect.element(screen.getByRole("button", { name: "Copied as image" })).toBeDisabled();

  const pngBlob = await capturedItems![0]!.getType("image/png");
  const bitmap = await createImageBitmap(pngBlob);
  const inspectCanvas = document.createElement("canvas");
  inspectCanvas.width = bitmap.width;
  inspectCanvas.height = bitmap.height;
  const inspectCtx = inspectCanvas.getContext("2d")!;
  inspectCtx.drawImage(bitmap, 0, 0);
  const { data } = inspectCtx.getImageData(0, 0, bitmap.width, bitmap.height);
  bitmap.close();

  // Verify a substantial region of vivid red (#e11d48 -> ~225, 29, 72) pixels actually painted.
  let redPixels = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i]! > 200 && data[i + 1]! < 60 && data[i + 2]! > 50 && data[i + 2]! < 100) {
      redPixels += 1;
    }
  }
  expect(redPixels).toBeGreaterThan(5_000);
});
