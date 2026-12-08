import { EnvironmentId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { TimelineEntry, WorkLogEntry } from "../../session-logic";
import {
  computeLiveActivitySignature,
  deriveLiveWorkProgress,
  formatLiveActivityMetaNow,
  LIVE_ACTIVITY_QUIET_THRESHOLD_SECONDS,
} from "./TimelineWorkGroupRows.logic";

const ENV_ID = EnvironmentId.make("env-1");
const RUN_ID = RunId.make("run-1");

function makeWorkEntry(overrides: Partial<WorkLogEntry> & { id: string }): WorkLogEntry {
  return {
    createdAt: "2026-12-03T06:00:00.000Z",
    label: `Tool ${overrides.id}`,
    tone: "tool",
    itemType: "command_execution",
    toolLifecycleStatus: "completed",
    ...overrides,
  };
}

describe("deriveLiveWorkProgress", () => {
  it("returns up to 2 most recent completed tools while a newer tool is running", () => {
    const t1 = makeWorkEntry({ id: "t1", createdAt: "2026-12-03T06:00:01.000Z" });
    const t2 = makeWorkEntry({ id: "t2", createdAt: "2026-12-03T06:00:02.000Z" });
    const t3 = makeWorkEntry({ id: "t3", createdAt: "2026-12-03T06:00:03.000Z" });
    const running = makeWorkEntry({
      id: "t4",
      createdAt: "2026-12-03T06:00:04.000Z",
      toolLifecycleStatus: "inProgress",
    });
    const thought = makeWorkEntry({
      id: "r1",
      itemType: "reasoning",
      tone: "thinking",
      detail: "Thinking through next step.",
    });

    const progress = deriveLiveWorkProgress({
      groupedEntries: [t1, thought, t2, t3, running],
      activeEntry: running,
      fallbackCreatedAt: "2026-12-03T06:00:00.000Z",
      awaitingNextStep: false,
    });

    expect(progress.totalToolCount).toBe(4);
    expect(progress.completedToolCount).toBe(3);
    expect(progress.recentCompletedEntries.map((entry) => entry.id)).toEqual(["t2", "t3"]);
    expect(progress.stepStartedAt).toBe("2026-12-03T06:00:04.000Z");
  });

  it("includes the latest completed tool in the mini-trail when awaiting the model's next step", () => {
    const t1 = makeWorkEntry({ id: "t1", createdAt: "2026-12-03T06:00:01.000Z" });
    const t2 = makeWorkEntry({ id: "t2", createdAt: "2026-12-03T06:00:02.000Z" });

    const progress = deriveLiveWorkProgress({
      groupedEntries: [t1, t2],
      activeEntry: t2,
      fallbackCreatedAt: "2026-12-03T06:00:00.000Z",
      awaitingNextStep: true,
    });

    expect(progress.completedToolCount).toBe(2);
    expect(progress.recentCompletedEntries.map((entry) => entry.id)).toEqual(["t1", "t2"]);
  });
});

describe("formatLiveActivityMetaNow", () => {
  it("formats step count and elapsed time, adding quiet indicator only past threshold", () => {
    const startMs = Date.parse("2026-12-03T06:00:00.000Z");

    const activeText = formatLiveActivityMetaNow({
      startIso: "2026-12-03T06:00:00.000Z",
      environmentId: ENV_ID,
      nowMs: startMs + 14_000,
      lastActivityAtMs: startMs + 10_000,
      totalToolCount: 3,
      completedToolCount: 2,
      awaitingNextStep: false,
    });
    expect(activeText).toBe("Step 3 · 14s");

    const quietText = formatLiveActivityMetaNow({
      startIso: "2026-12-03T06:00:00.000Z",
      environmentId: ENV_ID,
      nowMs: startMs + (LIVE_ACTIVITY_QUIET_THRESHOLD_SECONDS + 5) * 1_000,
      lastActivityAtMs: startMs,
      totalToolCount: 2,
      completedToolCount: 2,
      awaitingNextStep: true,
    });
    expect(quietText).toBe("2 done · 25s · quiet 25s");

    // Quiet duration must never exceed elapsed step duration even if lastActivityAtMs predates startIso.
    const skewedText = formatLiveActivityMetaNow({
      startIso: "2026-12-03T06:00:00.000Z",
      environmentId: ENV_ID,
      nowMs: startMs + (LIVE_ACTIVITY_QUIET_THRESHOLD_SECONDS - 3) * 1_000,
      lastActivityAtMs: startMs - 5_000,
      totalToolCount: 0,
      completedToolCount: 0,
      awaitingNextStep: false,
    });
    expect(skewedText).toBe("17s");
  });
});

describe("computeLiveActivitySignature", () => {
  it("changes when streamed thought text length or tool status updates", () => {
    const entry1: TimelineEntry = {
      id: "r1",
      kind: "work",
      createdAt: "2026-12-03T06:00:00.000Z",
      entry: makeWorkEntry({
        id: "r1",
        itemType: "reasoning",
        tone: "thinking",
        toolLifecycleStatus: "inProgress",
        detail: "Checking",
      }),
    };
    const entry2: TimelineEntry = {
      ...entry1,
      entry: { ...entry1.entry, detail: "Checking the timeline logic" },
    };

    expect(computeLiveActivitySignature(RUN_ID, [entry1])).not.toBe(
      computeLiveActivitySignature(RUN_ID, [entry2]),
    );
  });
});
