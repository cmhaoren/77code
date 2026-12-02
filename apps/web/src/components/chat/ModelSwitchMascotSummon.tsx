import type { CSSProperties } from "react";
import { useEffect } from "react";
import { createPortal } from "react-dom";

import type { AiMascotEntry } from "./aiMascots";

export interface MascotSummonState {
  readonly id: number;
  readonly mascot: AiMascotEntry;
  readonly x: number;
  readonly y: number;
}

const SUMMON_SPARKLES: ReadonlyArray<{
  readonly id: string;
  readonly sx: string;
  readonly sy: string;
  readonly delay: string;
  readonly size: number;
}> = [
  { id: "tl", sx: "-58px", sy: "-56px", delay: "40ms", size: 12 },
  { id: "tr", sx: "60px", sy: "-50px", delay: "70ms", size: 11 },
  { id: "ml", sx: "-66px", sy: "8px", delay: "100ms", size: 9 },
  { id: "mr", sx: "66px", sy: "12px", delay: "120ms", size: 10 },
  { id: "ul", sx: "-34px", sy: "-78px", delay: "150ms", size: 8 },
  { id: "ur", sx: "36px", sy: "-74px", delay: "170ms", size: 9 },
];

const SUMMON_FALLBACK_CLEANUP_MS = 2000;

export function ModelSwitchMascotSummon({
  summon,
  onComplete,
}: {
  readonly summon: MascotSummonState;
  readonly onComplete: (id: number) => void;
}) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fallback timer unmounts the transient portal if reduced-motion or tab backgrounding suppresses animationend
  useEffect(() => {
    const timer = window.setTimeout(() => {
      onComplete(summon.id);
    }, SUMMON_FALLBACK_CLEANUP_MS);
    return () => window.clearTimeout(timer);
  }, [summon.id, onComplete]);

  if (typeof document === "undefined") return null;

  const viewportWidth = window.innerWidth;
  const clampedX = Math.min(Math.max(summon.x, 68), Math.max(68, viewportWidth - 68));
  const clampedY = Math.max(summon.y, 148);

  const stageStyle = {
    left: `${clampedX}px`,
    top: `${clampedY}px`,
    "--mascot-accent": summon.mascot.accent,
    "--mascot-accent-soft": summon.mascot.accentSoft,
  } as CSSProperties;

  return createPortal(
    <div
      key={summon.id}
      aria-hidden="true"
      data-model-switch-mascot-summon={summon.mascot.id}
      style={stageStyle}
      className="mascot-summon-stage pointer-events-none fixed -translate-x-1/2 -translate-y-full select-none pb-2.5"
    >
      <div className="relative flex flex-col items-center">
        <div className="mascot-summon-ring" />

        {SUMMON_SPARKLES.map((sparkle) => (
          <svg
            key={sparkle.id}
            viewBox="0 0 16 16"
            width={sparkle.size}
            height={sparkle.size}
            className="mascot-summon-sparkle"
            style={
              {
                "--sx": sparkle.sx,
                "--sy": sparkle.sy,
                "--sdelay": sparkle.delay,
              } as CSSProperties
            }
          >
            <path fill="currentColor" d="M8 0L9.9 6.1L16 8L9.9 9.9L8 16L6.1 9.9L0 8L6.1 6.1Z" />
          </svg>
        ))}

        <div
          className="mascot-summon-card relative"
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) {
              onComplete(summon.id);
            }
          }}
        >
          <div className="mascot-summon-frame relative overflow-hidden rounded-2xl bg-background">
            <img
              src={summon.mascot.src}
              alt=""
              width={360}
              height={480}
              decoding="async"
              draggable={false}
              className="block aspect-[3/4] w-full object-cover object-top"
            />
            <div className="mascot-summon-shine" />
          </div>
          <span className="mascot-summon-badge inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 font-semibold text-3xs tracking-wider whitespace-nowrap uppercase">
            <span>✦</span>
            <span>{summon.mascot.name}</span>
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
