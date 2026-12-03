import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import type { ScopedThreadRef, ServerProviderSkill } from "@t3tools/contracts";
import { HTML_RENDER_COLUMN_WIDTH } from "@t3tools/shared/htmlRender";
import { useGT } from "gt-react";
import { CheckIcon, ImageIcon, Loader2Icon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";

import ChatMarkdown from "../ChatMarkdown";
import {
  ANCHORED_COPY_TOAST_TIMEOUT_MS,
  showAnchoredCopyErrorToast,
} from "../ui/anchoredCopyToast";
import { Button } from "../ui/button";
import { anchoredToastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { CopyImageResult } from "./messageImageCapture";
import { MESSAGE_HEADING_LEVEL } from "./TimelineRowParts";

type CaptureStatus = "idle" | "capturing" | "copied";

const COPIED_IMAGE_RESET_MS = 1_500;
const COMBINED_IMAGE_OUTER_PADDING_PX = 48;
const COMBINED_IMAGE_SECTION_GAP_PX = 24;

interface MessageCopyImageButtonProps {
  readonly text: string;
  readonly cwd?: string | undefined;
  readonly agentDirectories?: (() => ReadonlyArray<string>) | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly skills?: ReadonlyArray<ServerProviderSkill> | undefined;
  readonly headingLevelOffset?: number | undefined;
  readonly resolveHtmlRenderUrls?: (() => Promise<ReadonlyArray<string>>) | undefined;
  readonly size?: "xs" | "icon-xs";
  readonly variant?: "outline" | "ghost";
  readonly className?: string;
}

function OffscreenMessageImageCapture({
  text,
  cwd,
  agentDirectories,
  threadRef,
  skills,
  headingLevelOffset,
  resolveHtmlRenderUrls,
  onSuccess,
  onError,
}: {
  readonly text: string;
  readonly cwd?: string | undefined;
  readonly agentDirectories?: (() => ReadonlyArray<string>) | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly skills?: ReadonlyArray<ServerProviderSkill> | undefined;
  readonly headingLevelOffset: number;
  readonly resolveHtmlRenderUrls?: (() => Promise<ReadonlyArray<string>>) | undefined;
  readonly onSuccess: (result: CopyImageResult) => void;
  readonly onError: (error: Error) => void;
}) {
  const theme = useHtmlRenderTheme();
  const cardRef = useRef<HTMLDivElement>(null);
  const notifySuccess = useEffectEvent(onSuccess);
  const notifyError = useEffectEvent(onError);
  const resolveUrls = useEffectEvent(async (): Promise<ReadonlyArray<string>> =>
    resolveHtmlRenderUrls ? await resolveHtmlRenderUrls() : [],
  );
  const readTheme = useEffectEvent(() => theme);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- captures the mounted offscreen markdown card (and any preceding turn HTML visuals) once and reports completion to parent
  useEffect(() => {
    const node = cardRef.current;
    if (!node) return;
    let cancelled = false;

    void (async () => {
      try {
        const [
          {
            captureElementToPngBlob,
            copyPngBlobToClipboardOrDownload,
            resolveOpaqueBackgroundColor,
          },
          htmlRenderUrls,
        ] = await Promise.all([import("./messageImageCapture"), resolveUrls()]);
        if (cancelled) return;

        let finalBlob: Blob;
        if (htmlRenderUrls.length > 0) {
          node.dataset.captureCombined = "true";
          const [{ captureHtmlRenderUrlToPngBlob, stitchPngBlobsVertically }, markdownBlob] =
            await Promise.all([import("./htmlRenderImageCapture"), captureElementToPngBlob(node)]);
          if (cancelled) return;

          const currentTheme = readTheme();
          const htmlBlobs: Array<Blob> = [];
          for (const url of htmlRenderUrls) {
            const blob = await captureHtmlRenderUrlToPngBlob({
              url,
              theme: currentTheme,
              width: HTML_RENDER_COLUMN_WIDTH,
            });
            if (cancelled) return;
            htmlBlobs.push(blob);
          }

          finalBlob = await stitchPngBlobsVertically([...htmlBlobs, markdownBlob], {
            backgroundColor: resolveOpaqueBackgroundColor(node),
            paddingX: COMBINED_IMAGE_OUTER_PADDING_PX,
            paddingY: COMBINED_IMAGE_OUTER_PADDING_PX,
            gap: COMBINED_IMAGE_SECTION_GAP_PX,
          });
        } else {
          finalBlob = await captureElementToPngBlob(node);
        }

        if (cancelled) return;
        const result = await copyPngBlobToClipboardOrDownload(finalBlob, {
          filename: `77code-message-${Date.now()}.png`,
        });
        if (cancelled) return;
        notifySuccess(result);
      } catch (cause) {
        if (cancelled) return;
        notifyError(cause instanceof Error ? cause : new Error("Failed to copy message as image."));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  if (typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div className="message-image-capture-host" aria-hidden="true">
      <div ref={cardRef} data-message-image-capture="true" className="message-image-capture-card">
        <ChatMarkdown
          text={text}
          renderInsights
          cwd={cwd}
          {...(agentDirectories !== undefined ? { agentDirectories } : {})}
          {...(threadRef !== undefined ? { threadRef } : {})}
          isStreaming={false}
          lineBreaks={shouldPreserveAssistantLineBreaks(text)}
          {...(skills !== undefined ? { skills } : {})}
          headingLevelOffset={headingLevelOffset}
        />
      </div>
    </div>,
    document.body,
  );
}

export function MessageCopyImageButton({
  text,
  cwd,
  agentDirectories,
  threadRef,
  skills,
  headingLevelOffset = MESSAGE_HEADING_LEVEL,
  resolveHtmlRenderUrls,
  size = "xs",
  variant = "ghost",
  className,
}: MessageCopyImageButtonProps) {
  const gt = useGT();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const resetTimerRef = useRef<number | null>(null);
  const [status, setStatus] = useState<CaptureStatus>("idle");
  const [captureRunId, setCaptureRunId] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the transient copied-state timer on unmount
  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const label = status === "copied" ? gt("Copied as image") : gt("Copy as image");

  const startCapture = () => {
    if (status !== "idle" || !text.trim()) return;
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    setCaptureRunId((id) => id + 1);
    setStatus("capturing");
  };

  const handleCaptureSuccess = (result: CopyImageResult) => {
    setStatus("copied");
    if (result === "downloaded" && buttonRef.current) {
      anchoredToastManager.add({
        type: "info",
        positionerProps: {
          anchor: buttonRef.current,
        },
        title: gt("Saved as image"),
        timeout: ANCHORED_COPY_TOAST_TIMEOUT_MS * 2,
      });
    }
    resetTimerRef.current = window.setTimeout(() => {
      resetTimerRef.current = null;
      setStatus("idle");
    }, COPIED_IMAGE_RESET_MS);
  };

  const handleCaptureError = (error: Error) => {
    setStatus("idle");
    showAnchoredCopyErrorToast(buttonRef, error);
  };

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              aria-label={label}
              aria-busy={status === "capturing" || undefined}
              disabled={status !== "idle"}
              onClick={startCapture}
              ref={buttonRef}
              type="button"
              size={size}
              variant={variant === "ghost" ? "ghost-muted" : variant}
              className={className}
            />
          }
        >
          {status === "capturing" ? (
            <Loader2Icon className="size-3 animate-spin" />
          ) : status === "copied" ? (
            <CheckIcon className="size-3 text-primary" />
          ) : (
            <ImageIcon className="size-3" />
          )}
        </TooltipTrigger>
        <TooltipPopup>
          <p>{label}</p>
        </TooltipPopup>
      </Tooltip>
      {status === "capturing" ? (
        <OffscreenMessageImageCapture
          key={captureRunId}
          text={text}
          cwd={cwd}
          agentDirectories={agentDirectories}
          threadRef={threadRef}
          skills={skills}
          headingLevelOffset={headingLevelOffset}
          resolveHtmlRenderUrls={resolveHtmlRenderUrls}
          onSuccess={handleCaptureSuccess}
          onError={handleCaptureError}
        />
      ) : null}
    </>
  );
}
