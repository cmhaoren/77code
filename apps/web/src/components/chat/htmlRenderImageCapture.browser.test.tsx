import {
  HTML_RENDER_DEFAULT_FONTS,
  htmlRenderTheme,
  injectHtmlRenderBootstrap,
} from "@t3tools/shared/htmlRender";
import { T3_CODE_LIGHT_THEME_COLORS } from "@t3tools/shared/themePalettes";
import { expect, it } from "vite-plus/test";

import {
  captureHtmlRenderMarkupToPngBlob,
  stitchPngBlobsVertically,
} from "./htmlRenderImageCapture";

const LIGHT_THEME = htmlRenderTheme(T3_CODE_LIGHT_THEME_COLORS, "light", HTML_RENDER_DEFAULT_FONTS);

it("captures a sandboxed html_render page with JS-drawn SVG and table into a real PNG blob", async () => {
  const html = injectHtmlRenderBootstrap(`<!doctype html>
<html>
<head>
  <style>
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 16px; }
    table { width: 100%; border-collapse: collapse; }
    td { padding: 6px 8px; border-bottom: 1px solid var(--border); }
  </style>
</head>
<body>
  <div class="card">
    <h3>Model Efficiency Ranking</h3>
    <table>
      <tr><td>#1</td><td>claude-sonnet</td><td>92.4</td></tr>
      <tr><td>#2</td><td>deepseek-flash</td><td>78.1</td></tr>
    </table>
    <div id="chart"></div>
  </div>
  <script>
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="80"><rect x="10" y="10" width="220" height="24" rx="6" fill="#3b82f6"/><circle cx="260" cy="40" r="14" fill="#ef4444"/></svg>';
    document.getElementById("chart").innerHTML = svg;
  </script>
</body>
</html>`);

  const pngBlob = await captureHtmlRenderMarkupToPngBlob({
    html,
    theme: LIGHT_THEME,
    width: 728,
  });

  expect(pngBlob.type).toBe("image/png");
  expect(pngBlob.size).toBeGreaterThan(500);
  const header = new Uint8Array(await pngBlob.slice(0, 8).arrayBuffer());
  expect([...header]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // Verify short pages are tightly cropped rather than inflated to a tall viewport height.
  const bitmap = await createImageBitmap(pngBlob);
  expect(bitmap.width).toBe(728 * 2);
  expect(bitmap.height).toBeGreaterThan(180);
  expect(bitmap.height).toBeLessThan(900);
  bitmap.close();
  // Verify the temporary sandboxed iframe was cleaned up.
  expect(document.querySelectorAll('iframe[sandbox="allow-scripts"]').length).toBe(0);
});

it("stitches multiple PNG blobs vertically onto a single combined PNG", async () => {
  const makeSolidPng = async (width: number, height: number, color: string): Promise<Blob> => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, width, height);
    return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"));
  };

  const first = await makeSolidPng(400, 120, "#2563eb");
  const second = await makeSolidPng(400, 180, "#10b981");

  const stitched = await stitchPngBlobsVertically([first, second], {
    backgroundColor: "#ffffff",
    paddingX: 20,
    paddingY: 16,
    gap: 12,
  });

  const bitmap = await createImageBitmap(stitched);
  expect(bitmap.width).toBe(440);
  expect(bitmap.height).toBe(120 + 180 + 12 + 32);
  bitmap.close();
});
