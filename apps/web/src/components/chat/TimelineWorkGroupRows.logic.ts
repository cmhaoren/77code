import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId, RunId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg } from "gt-react";
import { m, type MessageResolver } from "~/i18n/messages";
import type { TimelineEntry, WorkLogEntry } from "../../session-logic";

export const LIVE_ACTIVITY_QUIET_THRESHOLD_SECONDS = 20;
const LIVE_MINI_TRAIL_MAX_COMPLETED = 2;

export function formatWorkingTimerNow(startIso: string, environmentId: EnvironmentId): string {
  const startedAtMs = Date.parse(startIso);
  if (!Number.isFinite(startedAtMs)) {
    return m(msg("{seconds}s", { seconds: 0 }));
  }

  const elapsedSeconds = Math.max(
    0,
    Math.floor((toServerClock(environmentId, Date.now()) - startedAtMs) / 1000),
  );
  if (elapsedSeconds < 60) {
    return m(msg("{seconds}s", { seconds: elapsedSeconds }));
  }

  return formatDuration(elapsedSeconds * 1_000, m);
}

function formatCompactElapsed(elapsedSeconds: number, resolve: MessageResolver): string {
  const clamped = Math.max(0, Math.floor(elapsedSeconds));
  if (clamped < 60) {
    return resolve(msg("{seconds}s", { seconds: clamped }));
  }
  return formatDuration(clamped * 1_000, resolve);
}

export interface LiveWorkProgressSummary {
  readonly completedToolCount: number;
  readonly totalToolCount: number;
  readonly recentCompletedEntries: ReadonlyArray<WorkLogEntry>;
  readonly stepStartedAt: string;
}

export function deriveLiveWorkProgress(input: {
  readonly groupedEntries: ReadonlyArray<WorkLogEntry>;
  readonly activeEntry: WorkLogEntry;
  readonly fallbackCreatedAt: string;
  readonly awaitingNextStep: boolean;
}): LiveWorkProgressSummary {
  const toolEntries = input.groupedEntries.filter((entry) => entry.itemType !== "reasoning");
  const completedTools = toolEntries.filter((entry) => {
    if (!input.awaitingNextStep && entry.id === input.activeEntry.id) return false;
    return entry.toolLifecycleStatus !== "inProgress";
  });

  const recentCompletedEntries = completedTools.slice(-LIVE_MINI_TRAIL_MAX_COMPLETED);
  const stepStartedAt = input.activeEntry.createdAt ?? input.fallbackCreatedAt;

  return {
    completedToolCount: completedTools.length,
    totalToolCount: toolEntries.length,
    recentCompletedEntries,
    stepStartedAt,
  };
}

export function formatLiveActivityMetaNow(input: {
  readonly startIso: string | null;
  readonly environmentId: EnvironmentId;
  readonly nowMs: number;
  readonly lastActivityAtMs: number | null;
  readonly totalToolCount: number;
  readonly completedToolCount: number;
  readonly awaitingNextStep: boolean;
  readonly resolve?: MessageResolver;
}): string {
  const resolve = input.resolve ?? m;
  const parts: string[] = [];

  if (input.totalToolCount > 0) {
    if (input.awaitingNextStep) {
      parts.push(resolve(msg("{count} done", { count: input.completedToolCount })));
    } else {
      parts.push(resolve(msg("Step {count}", { count: input.totalToolCount })));
    }
  }

  let elapsedSeconds: number | null = null;
  const startedAtMs = input.startIso ? Date.parse(input.startIso) : Number.NaN;
  if (Number.isFinite(startedAtMs)) {
    elapsedSeconds = Math.max(
      0,
      Math.floor((toServerClock(input.environmentId, input.nowMs) - startedAtMs) / 1000),
    );
    parts.push(formatCompactElapsed(elapsedSeconds, resolve));
  }

  if (input.lastActivityAtMs !== null && Number.isFinite(input.lastActivityAtMs)) {
    const rawQuietSeconds = Math.max(0, Math.floor((input.nowMs - input.lastActivityAtMs) / 1000));
    // Never display a quiet duration longer than the step's own elapsed timer (clock/mount skew).
    const quietSeconds =
      elapsedSeconds !== null ? Math.min(rawQuietSeconds, elapsedSeconds) : rawQuietSeconds;
    if (quietSeconds >= LIVE_ACTIVITY_QUIET_THRESHOLD_SECONDS) {
      parts.push(
        resolve(
          msg("quiet {duration}", {
            duration: formatCompactElapsed(quietSeconds, resolve),
          }),
        ),
      );
    }
  }

  return parts.join(" · ");
}

/**
 * O(1) signature of the latest streaming activity so the timeline can record
 * wall-clock progress timestamps in a ref without triggering extra renders.
 */
export function computeLiveActivitySignature(
  latestRunId: RunId | null,
  entries: ReadonlyArray<TimelineEntry>,
): string {
  const count = entries.length;
  const tail = entries.at(-1);
  if (!tail) return `${latestRunId ?? "none"}:0`;
  if (tail.kind === "work") {
    const detailLen = tail.entry.detail?.length ?? 0;
    const status = tail.entry.toolLifecycleStatus ?? "none";
    const label = tail.entry.label;
    return `${latestRunId ?? "none"}:${count}:w:${tail.id}:${status}:${detailLen}:${label}`;
  }
  if (tail.kind === "message") {
    return `${latestRunId ?? "none"}:${count}:m:${tail.id}:${tail.message.text.length}:${tail.message.streaming ? "1" : "0"}`;
  }
  if (tail.kind === "proposed-plan") {
    return `${latestRunId ?? "none"}:${count}:p:${tail.id}:${tail.proposedPlan.planMarkdown.length}`;
  }
  return `${latestRunId ?? "none"}:${count}:${tail.kind}:${tail.id}`;
}
