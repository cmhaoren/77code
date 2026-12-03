import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { HTML_RENDER_COLUMN_WIDTH } from "@t3tools/shared/htmlRender";
import { useGT } from "gt-react";
import { CheckIcon, ImageIcon, Loader2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";

import {
  ANCHORED_COPY_TOAST_TIMEOUT_MS,
  showAnchoredCopyErrorToast,
} from "../ui/anchoredCopyToast";
import { Button } from "../ui/button";
import { anchoredToastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

type CaptureStatus = "idle" | "capturing" | "copied";

const COPIED_IMAGE_RESET_MS = 1_500;

function sanitizeDownloadTitle(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
  return cleaned || "visual";
}

export function HtmlRenderCopyImageButton(props: {
  readonly htmlRender: HtmlRenderReference;
  readonly resolveUrl: () => Promise<string | null>;
  readonly width?: number | undefined;
  readonly size?: "icon-xs" | "icon-sm" | "xs";
  readonly variant?: "glass" | "overlay" | "ghost-muted";
  readonly tooltipSide?: "top" | "bottom" | "left" | "right";
}) {
  const gt = useGT();
  const theme = useHtmlRenderTheme();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const resetTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const [status, setStatus] = useState<CaptureStatus>("idle");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifetime and clears the transient copied-state timer on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const label = status === "copied" ? gt("Copied as image") : gt("Copy as image");

  const handleClick = async () => {
    if (status !== "idle") return;
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    setStatus("capturing");
    try {
      const url = await props.resolveUrl();
      if (!url) {
        throw new Error("Reconnect to the environment and try again.");
      }
      const [{ captureHtmlRenderUrlToPngBlob }, { copyPngBlobToClipboardOrDownload }] =
        await Promise.all([import("./htmlRenderImageCapture"), import("./messageImageCapture")]);
      const captureWidth = Math.min(
        1_144,
        Math.max(HTML_RENDER_COLUMN_WIDTH, Math.round(props.width ?? HTML_RENDER_COLUMN_WIDTH)),
      );
      const blob = await captureHtmlRenderUrlToPngBlob({
        url,
        theme,
        width: captureWidth,
      });
      if (!mountedRef.current) return;
      const result = await copyPngBlobToClipboardOrDownload(blob, {
        filename: `${sanitizeDownloadTitle(props.htmlRender.title)}.png`,
      });
      if (!mountedRef.current) return;
      setStatus("copied");
      if (result === "downloaded" && buttonRef.current) {
        anchoredToastManager.add({
          type: "info",
          positionerProps: { anchor: buttonRef.current },
          title: gt("Saved as image"),
          timeout: ANCHORED_COPY_TOAST_TIMEOUT_MS * 2,
        });
      }
      resetTimerRef.current = window.setTimeout(() => {
        resetTimerRef.current = null;
        if (mountedRef.current) setStatus("idle");
      }, COPIED_IMAGE_RESET_MS);
    } catch (cause) {
      if (!mountedRef.current) return;
      setStatus("idle");
      showAnchoredCopyErrorToast(
        buttonRef,
        cause instanceof Error ? cause : new Error("Failed to copy visual as image."),
      );
    }
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            ref={buttonRef}
            aria-label={label}
            aria-busy={status === "capturing" || undefined}
            disabled={status !== "idle"}
            size={props.size ?? "icon-xs"}
            variant={props.variant ?? "glass"}
            type="button"
            onClick={() => void handleClick()}
          />
        }
      >
        {status === "capturing" ? (
          <Loader2Icon className="size-3.5 animate-spin" />
        ) : status === "copied" ? (
          <CheckIcon className="size-3.5 text-primary" />
        ) : (
          <ImageIcon className="size-3.5" />
        )}
      </TooltipTrigger>
      <TooltipPopup side={props.tooltipSide ?? "left"}>
        <p>{label}</p>
      </TooltipPopup>
    </Tooltip>
  );
}
