import { HTML_RENDER_COLUMN_WIDTH, type HtmlRenderTheme } from "@t3tools/shared/htmlRender";

import { computeCaptureScale } from "./messageImageCapture";

const HTML_RENDER_CAPTURE_MESSAGE_TYPE = "t3/html-render-image-capture";
const HTML_RENDER_CAPTURE_TIMEOUT_MS = 15_000;
const MAX_STITCHED_CANVAS_SIDE = 14_000;
const MAX_STITCHED_CANVAS_AREA = 64_000_000;

let modernScreenshotSourcePromise: Promise<string> | null = null;

function loadModernScreenshotSource(): Promise<string> {
  modernScreenshotSourcePromise ??= import("modern-screenshot/dist/index.js?raw").then(
    (module) => module.default,
  );
  return modernScreenshotSourcePromise;
}

function escapeInlineScript(source: string): string {
  return source.replaceAll("</script", "<\\/script");
}

function buildCaptureThemeStyle(theme: HtmlRenderTheme): string {
  const declarations = Object.entries(theme.variables)
    .filter(([key]) => /^--[a-z0-9-]+$/i.test(key))
    .map(([key, value]) => `${key}:${String(value).replace(/[;{}<>]/g, "")};`)
    .join("");
  return [
    `<style id="t3-capture-theme">`,
    `:root{color-scheme:${theme.appearance === "light" ? "light" : "dark"};${declarations}}`,
    `html{overflow:visible!important;background:var(--background);color:var(--foreground);}`,
    `*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition-duration:0s!important;transition-delay:0s!important;}`,
    `</style>`,
  ].join("");
}

function buildCaptureRunnerScript(captureId: string, width: number): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- inline capture script injected into the sandboxed html_render iframe
  return `(function(){
    var ID=${JSON.stringify(captureId)};
    var TARGET_WIDTH=${Math.max(1, Math.round(width))};
    var MSG_TYPE=${JSON.stringify(HTML_RENDER_CAPTURE_MESSAGE_TYPE)};
    var sent=false;
    function post(payload,transfer){
      if(sent)return;
      sent=true;
      try{window.parent.postMessage(payload,"*",transfer||[]);}catch(_e){}
    }
    function raf(){
      return new Promise(function(r){
        var done=false;
        var finish=function(){if(done)return;done=true;r();};
        requestAnimationFrame(finish);
        setTimeout(finish,50);
      });
    }
    window.addEventListener("error",function(ev){
      post({type:MSG_TYPE,captureId:ID,ok:false,error:ev&&ev.message?String(ev.message):"Iframe script error"});
    });
    function withTimeout(p,ms){
      return new Promise(function(r){
        var t=setTimeout(function(){r(undefined);},ms);
        Promise.resolve(p).then(function(v){clearTimeout(t);r(v);},function(){clearTimeout(t);r(undefined);});
      });
    }
    function waitImages(ms){
      var imgs=Array.prototype.slice.call(document.images||[]);
      if(!imgs.length)return Promise.resolve();
      return withTimeout(Promise.all(imgs.map(function(img){
        var loaded=img.complete?Promise.resolve():new Promise(function(r){
          var done=function(){img.removeEventListener("load",done);img.removeEventListener("error",done);r();};
          img.addEventListener("load",done,{once:true});
          img.addEventListener("error",done,{once:true});
        });
        return loaded.then(function(){return typeof img.decode==="function"?img.decode().catch(function(){}):undefined;});
      })),ms);
    }
    function computeScale(w,h){
      var maxSide=Math.max(w,h);
      var s=Math.min(2,14000/maxSide,Math.sqrt(64000000/(w*h)));
      return Math.floor(Math.max(0.5,s)*100)/100;
    }
    function resolveBg(){
      var els=[document.documentElement,document.body];
      for(var i=0;i<els.length;i++){
        if(!els[i])continue;
        var bg=getComputedStyle(els[i]).backgroundColor;
        if(bg&&bg!=="transparent"&&bg!=="rgba(0, 0, 0, 0)")return bg;
      }
      return "#ffffff";
    }
    function run(){
      var ready=Promise.resolve();
      if(document.fonts&&document.fonts.ready)ready=ready.then(function(){return withTimeout(document.fonts.ready,2500);});
      ready=ready.then(function(){return waitImages(2500);}).then(raf).then(raf);
      ready.then(function(){
        var root=document.documentElement;
        var body=document.body;
        var measuredHeight=Math.ceil(Math.max(
          root?root.scrollHeight:0,
          body?body.scrollHeight:0,
          body?body.getBoundingClientRect().height+16:0
        ));
        var h=Math.max(1,Math.min(20000,measuredHeight||1));
        var w=Math.max(1,TARGET_WIDTH);
        var scale=computeScale(w,h);
        var ms=globalThis.modernScreenshot;
        if(!ms||typeof ms.domToBlob!=="function"){
          throw new Error("Screenshot renderer failed to initialize.");
        }
        return ms.createContext(root,{
          type:"image/png",
          width:w,
          height:h,
          scale:scale,
          backgroundColor:resolveBg(),
          maximumCanvasSize:14000,
          timeout:10000
        }).then(function(context){
          // Opaque-origin sandboxed iframes cannot access nested iframe documents; bypass modern-screenshot's default-style helper iframe.
          context.sandbox={contentWindow:null,parentNode:null,remove:function(){}};
          return ms.domToBlob(context);
        }).then(function(blob){
          if(!blob||blob.size===0)throw new Error("Rendered HTML image was empty.");
          return blob.arrayBuffer().then(function(buffer){
            post({type:MSG_TYPE,captureId:ID,ok:true,buffer:buffer,width:w,height:h,scale:scale},[buffer]);
          });
        });
      }).catch(function(err){
        post({type:MSG_TYPE,captureId:ID,ok:false,error:err&&err.message?String(err.message):String(err)});
      });
    }
    if(document.readyState==="complete"){setTimeout(run,0);}
    else{window.addEventListener("load",function(){setTimeout(run,0);},{once:true});}
  })();`;
}

function injectHtmlRenderCaptureHarness(
  html: string,
  options: {
    readonly captureId: string;
    readonly width: number;
    readonly theme: HtmlRenderTheme;
    readonly modernScreenshotSource: string;
  },
): string {
  const themeStyle = buildCaptureThemeStyle(options.theme);
  const scripts = [
    `<script>${escapeInlineScript(options.modernScreenshotSource)}</script>`,
    `<script>${escapeInlineScript(buildCaptureRunnerScript(options.captureId, options.width))}</script>`,
  ].join("");

  let result = html;
  const headClose = /<\/head>/i.exec(result);
  if (headClose) {
    result = result.slice(0, headClose.index) + themeStyle + result.slice(headClose.index);
  } else {
    result = themeStyle + result;
  }

  const bodyClose = /<\/body>/i.exec(result);
  if (bodyClose) {
    result = result.slice(0, bodyClose.index) + scripts + result.slice(bodyClose.index);
  } else {
    result = result + scripts;
  }
  return result;
}

export async function captureHtmlRenderMarkupToPngBlob(options: {
  readonly html: string;
  readonly theme: HtmlRenderTheme;
  readonly width?: number | undefined;
  readonly timeoutMs?: number | undefined;
}): Promise<Blob> {
  const width = Math.max(1, Math.round(options.width ?? HTML_RENDER_COLUMN_WIDTH));
  const timeoutMs = options.timeoutMs ?? HTML_RENDER_CAPTURE_TIMEOUT_MS;
  const modernScreenshotSource = await loadModernScreenshotSource();
  const captureId = `capture-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const srcdoc = injectHtmlRenderCaptureHarness(options.html, {
    captureId,
    width,
    theme: options.theme,
    modernScreenshotSource,
  });

  const iframe = document.createElement("iframe");
  // Strictly sandboxed without allow-same-origin: untrusted HTML stays isolated on an opaque origin.
  // Keep a 1px viewport intersection with opacity:0 so Chromium neither throttles rendering
  // nor inflates documentElement.scrollHeight for short pages.
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.top = "0";
  iframe.style.left = "0";
  iframe.style.width = `${width}px`;
  iframe.style.height = "1px";
  iframe.style.border = "0";
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";
  iframe.style.zIndex = "-1";

  return new Promise<Blob>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      window.removeEventListener("message", onMessage);
      window.clearTimeout(timer);
      iframe.remove();
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return;
      const data = event.data as
        | {
            readonly type?: unknown;
            readonly captureId?: unknown;
            readonly ok?: unknown;
            readonly buffer?: unknown;
            readonly error?: unknown;
          }
        | null
        | undefined;
      if (!data || data.type !== HTML_RENDER_CAPTURE_MESSAGE_TYPE || data.captureId !== captureId) {
        return;
      }
      if (data.ok === true && data.buffer instanceof ArrayBuffer && data.buffer.byteLength > 0) {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(new Blob([data.buffer], { type: "image/png" }));
        return;
      }
      fail(
        new Error(
          typeof data.error === "string" && data.error.trim().length > 0
            ? data.error
            : "Failed to capture HTML visual as image.",
        ),
      );
    };

    const timer = window.setTimeout(() => {
      fail(new Error("Timed out capturing HTML visual as image."));
    }, timeoutMs);

    window.addEventListener("message", onMessage);
    iframe.srcdoc = srcdoc;
    document.body.append(iframe);
  });
}

export async function captureHtmlRenderUrlToPngBlob(options: {
  readonly url: string;
  readonly theme: HtmlRenderTheme;
  readonly width?: number | undefined;
}): Promise<Blob> {
  const response = await fetch(options.url, { credentials: "same-origin" });
  if (!response.ok) {
    throw new Error(`Failed to load HTML visual (${response.status}).`);
  }
  const html = await response.text();
  return captureHtmlRenderMarkupToPngBlob({
    html,
    theme: options.theme,
    width: options.width,
  });
}

async function decodePngBlob(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.addEventListener("load", () => resolve(), { once: true });
      img.addEventListener("error", () => reject(new Error("Failed to decode captured image.")), {
        once: true,
      });
      img.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function stitchPngBlobsVertically(
  blobs: ReadonlyArray<Blob>,
  options: {
    readonly backgroundColor: string;
    readonly paddingX?: number | undefined;
    readonly paddingY?: number | undefined;
    readonly gap?: number | undefined;
  },
): Promise<Blob> {
  if (blobs.length === 0) {
    throw new Error("No images to stitch.");
  }
  if (blobs.length === 1 && !options.paddingX && !options.paddingY) {
    return blobs[0]!;
  }

  const images = await Promise.all(blobs.map(decodePngBlob));
  const paddingX = Math.max(0, Math.round(options.paddingX ?? 0));
  const paddingY = Math.max(0, Math.round(options.paddingY ?? 0));
  const gap = Math.max(0, Math.round(options.gap ?? 0));

  const contentWidth = Math.max(...images.map((img) => img.naturalWidth || img.width));
  const contentHeight =
    images.reduce((sum, img) => sum + (img.naturalHeight || img.height), 0) +
    gap * Math.max(0, images.length - 1);

  const rawWidth = Math.max(1, contentWidth + paddingX * 2);
  const rawHeight = Math.max(1, contentHeight + paddingY * 2);
  const downscale = Math.min(
    1,
    MAX_STITCHED_CANVAS_SIDE / Math.max(rawWidth, rawHeight),
    Math.sqrt(MAX_STITCHED_CANVAS_AREA / (rawWidth * rawHeight)),
  );
  const scale = downscale < 1 ? downscale : computeCaptureScale(rawWidth, rawHeight) / 2;
  const finalScale = Math.min(1, scale);

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(rawWidth * finalScale));
  canvas.height = Math.max(1, Math.round(rawHeight * finalScale));
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Unable to allocate canvas for combined image.");
  }

  ctx.fillStyle = options.backgroundColor;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  let y = paddingY * finalScale;
  for (const img of images) {
    const drawWidth = (img.naturalWidth || img.width) * finalScale;
    const drawHeight = (img.naturalHeight || img.height) * finalScale;
    const x = Math.round((canvas.width - drawWidth) / 2);
    ctx.drawImage(img, x, Math.round(y), Math.round(drawWidth), Math.round(drawHeight));
    y += drawHeight + gap * finalScale;
  }

  const combined = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((blob) => resolve(blob), "image/png"),
  );
  if (!combined || combined.size === 0) {
    throw new Error("Failed to encode combined PNG image.");
  }
  return combined;
}
