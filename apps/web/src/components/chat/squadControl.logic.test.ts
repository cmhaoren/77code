import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { SquadPausedRecord } from "../../squadControlStore";
import {
  buildCommanderResumePrompt,
  buildMemberResumePrompt,
  buildSquadMembers,
  selectPauseTargets,
  selectResumableMembers,
  type SquadChildThreadShell,
  type SquadDisplayState,
  type SquadMemberOrigin,
  type SquadMemberView,
} from "./squadControl.logic";

const PARENT_ID = ThreadId.make("parent-thread");
const UPDATED_AT = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const MODEL_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5",
  options: [],
};

const EMPTY_PAUSED_RECORD: SquadPausedRecord = {
  pausedAt: "2026-01-02T03:04:05.000Z",
  pausedChildIds: [],
  failedPauseByChildId: {},
  failedResumeByChildId: {},
};

function makeSubagent(input: {
  readonly id: string;
  readonly origin: OrchestrationV2Subagent["origin"];
  readonly status: OrchestrationV2Subagent["status"];
  readonly childThreadId?: string | null;
  readonly title?: string | null;
  readonly modelSelection?: ModelSelection;
  readonly updatedAt?: DateTime.Utc;
}): OrchestrationV2Subagent {
  return {
    id: NodeId.make(input.id),
    threadId: PARENT_ID,
    runId: null,
    parentNodeId: NodeId.make("parent-node"),
    origin: input.origin,
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: null,
    childThreadId:
      input.childThreadId === undefined || input.childThreadId === null
        ? null
        : ThreadId.make(input.childThreadId),
    nativeTaskRef: null,
    prompt: "",
    title: input.title ?? input.id,
    model: "gpt-5",
    status: input.status,
    result: null,
    startedAt: null,
    completedAt: null,
    updatedAt: input.updatedAt ?? UPDATED_AT,
    ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
  };
}

function makeMember(input: {
  readonly id: string;
  readonly title: string;
  readonly origin: SquadMemberOrigin;
  readonly childThreadId?: string | null;
  readonly displayState: SquadDisplayState;
  readonly canHotSwapModel?: boolean;
  readonly canResume?: boolean;
  readonly resumeError?: string | null;
}): SquadMemberView {
  const childThreadId =
    input.childThreadId === undefined || input.childThreadId === null
      ? null
      : ThreadId.make(input.childThreadId);
  const appOwned = input.origin === "app_owned" && childThreadId !== null;
  return {
    id: NodeId.make(input.id),
    title: input.title,
    origin: input.origin,
    childThreadId,
    rawStatus:
      input.displayState === "working"
        ? "running"
        : input.displayState === "completed"
          ? "completed"
          : input.displayState === "failed"
            ? "failed"
            : "interrupted",
    displayState: input.displayState,
    modelSelection: null,
    canHotSwapModel: input.canHotSwapModel ?? (appOwned && input.displayState !== "working"),
    canResume:
      input.canResume ??
      (appOwned &&
        (input.displayState === "paused" ||
          input.displayState === "failed" ||
          input.displayState === "idle")),
    pauseError: null,
    resumeError: input.resumeError ?? null,
  };
}

function makeShell(input: {
  readonly id: string;
  readonly title: string;
  readonly modelSelection?: ModelSelection;
}): SquadChildThreadShell {
  return {
    id: ThreadId.make(input.id),
    title: input.title,
    modelSelection: input.modelSelection ?? MODEL_SELECTION,
  };
}

describe("buildSquadMembers", () => {
  it("merges the child shell into the member and marks a recorded interruption as paused", () => {
    const childThreadId = "child-alpha";
    const members = buildSquadMembers({
      subagents: [
        makeSubagent({
          id: "agent-alpha",
          origin: "app_owned",
          status: "interrupted",
          childThreadId,
          title: "Delegated title",
        }),
      ],
      childThreadShells: [makeShell({ id: childThreadId, title: "Shell title" })],
      pausedRecord: { ...EMPTY_PAUSED_RECORD, pausedChildIds: [childThreadId] },
    });

    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({
      title: "Shell title",
      childThreadId: ThreadId.make(childThreadId),
      displayState: "paused",
      canHotSwapModel: true,
      canResume: true,
    });
  });

  it("never resumes a completed member", () => {
    const members = buildSquadMembers({
      subagents: [
        makeSubagent({
          id: "agent-done",
          origin: "app_owned",
          status: "completed",
          childThreadId: "child-done",
          title: "Finished",
        }),
      ],
      childThreadShells: [makeShell({ id: "child-done", title: "Finished" })],
      pausedRecord: { ...EMPTY_PAUSED_RECORD, pausedChildIds: ["child-done"] },
    });

    expect(members[0]?.displayState).toBe("completed");
    expect(members[0]?.canResume).toBe(false);
    expect(selectResumableMembers(members)).toEqual([]);
  });

  it("deduplicates historical task rows per childThreadId so completed or running members are never re-resumed", () => {
    const older = DateTime.makeUnsafe("2026-12-07T09:00:00.000Z");
    const newer = DateTime.makeUnsafe("2026-12-07T10:00:00.000Z");
    const members = buildSquadMembers({
      subagents: [
        makeSubagent({
          id: "task-1-old-cancelled",
          origin: "app_owned",
          status: "cancelled",
          childThreadId: "child-done",
          updatedAt: older,
        }),
        makeSubagent({
          id: "task-2-completed",
          origin: "app_owned",
          status: "completed",
          childThreadId: "child-done",
          updatedAt: newer,
        }),
        makeSubagent({
          id: "task-3-old-cancelled",
          origin: "app_owned",
          status: "cancelled",
          childThreadId: "child-running",
          updatedAt: older,
        }),
        makeSubagent({
          id: "task-4-running",
          origin: "app_owned",
          status: "running",
          childThreadId: "child-running",
          updatedAt: newer,
        }),
        makeSubagent({
          id: "task-5-cancelled-a",
          origin: "app_owned",
          status: "cancelled",
          childThreadId: "child-paused",
          updatedAt: older,
        }),
        makeSubagent({
          id: "task-6-cancelled-b",
          origin: "app_owned",
          status: "cancelled",
          childThreadId: "child-paused",
          updatedAt: newer,
        }),
      ],
      pausedRecord: {
        ...EMPTY_PAUSED_RECORD,
        pausedChildIds: ["child-done", "child-running", "child-paused"],
      },
    });

    expect(members).toHaveLength(3);
    expect(members.map((m) => [m.childThreadId, m.displayState])).toEqual([
      [ThreadId.make("child-done"), "completed"],
      [ThreadId.make("child-running"), "working"],
      [ThreadId.make("child-paused"), "paused"],
    ]);
    const resumable = selectResumableMembers(members);
    expect(resumable.map((m) => m.childThreadId)).toEqual([ThreadId.make("child-paused")]);
  });

  it("keeps provider native subagents read only even when they expose a child thread", () => {
    const members = buildSquadMembers({
      subagents: [
        makeSubagent({
          id: "agent-native",
          origin: "provider_native",
          status: "idle",
          childThreadId: "native-child",
          title: "Native",
        }),
      ],
      childThreadShells: [makeShell({ id: "native-child", title: "Native" })],
      pausedRecord: null,
    });

    expect(members[0]?.canHotSwapModel).toBe(false);
    expect(members[0]?.canResume).toBe(false);
    expect(selectResumableMembers(members)).toEqual([]);
  });

  it("prefers the child shell model over the subagent's recorded model", () => {
    const shellSelection: ModelSelection = {
      instanceId: ProviderInstanceId.make("claude"),
      model: "sonnet",
      options: [],
    };
    const members = buildSquadMembers({
      subagents: [
        makeSubagent({
          id: "agent-alpha",
          origin: "app_owned",
          status: "completed",
          childThreadId: "child-alpha",
          modelSelection: MODEL_SELECTION,
        }),
      ],
      childThreadShells: [
        makeShell({ id: "child-alpha", title: "Alpha", modelSelection: shellSelection }),
      ],
      pausedRecord: null,
    });

    expect(members[0]?.modelSelection).toEqual(shellSelection);
  });
});

describe("selectResumableMembers", () => {
  const members = [
    makeMember({
      id: "paused",
      title: "Paused",
      origin: "app_owned",
      childThreadId: "child-paused",
      displayState: "paused",
    }),
    makeMember({
      id: "failed",
      title: "Failed",
      origin: "app_owned",
      childThreadId: "child-failed",
      displayState: "failed",
    }),
    makeMember({
      id: "idle",
      title: "Idle",
      origin: "app_owned",
      childThreadId: "child-idle",
      displayState: "idle",
    }),
    makeMember({
      id: "working",
      title: "Working",
      origin: "app_owned",
      childThreadId: "child-working",
      displayState: "working",
    }),
    makeMember({
      id: "done",
      title: "Done",
      origin: "app_owned",
      childThreadId: "child-done",
      displayState: "completed",
    }),
    makeMember({
      id: "native",
      title: "Native",
      origin: "provider_native",
      childThreadId: "child-native",
      displayState: "idle",
    }),
  ];

  it("returns every resumable member but never completed, working or native ones", () => {
    expect(selectResumableMembers(members).map((member) => member.title)).toEqual([
      "Paused",
      "Failed",
      "Idle",
    ]);
  });

  it("only retries failed members and never re-runs a recovered or running one", () => {
    const retryable = [
      makeMember({
        id: "failed",
        title: "Failed",
        origin: "app_owned",
        childThreadId: "child-failed",
        displayState: "failed",
      }),
      makeMember({
        id: "stale-error",
        title: "Stale error",
        origin: "app_owned",
        childThreadId: "child-stale",
        displayState: "idle",
        resumeError: "network refused",
      }),
      makeMember({
        id: "recovered",
        title: "Recovered",
        origin: "app_owned",
        childThreadId: "child-recovered",
        displayState: "working",
        resumeError: "stale failure",
      }),
      makeMember({
        id: "completed",
        title: "Completed",
        origin: "app_owned",
        childThreadId: "child-completed",
        displayState: "completed",
        resumeError: "stale failure",
      }),
      makeMember({
        id: "paused",
        title: "Paused",
        origin: "app_owned",
        childThreadId: "child-paused",
        displayState: "paused",
      }),
    ];

    expect(
      selectResumableMembers(retryable, { onlyFailed: true }).map((member) => member.title),
    ).toEqual(["Failed", "Stale error"]);
  });
});

describe("selectPauseTargets", () => {
  it("includes the active parent and only active app-owned children, deduplicated", () => {
    const members = [
      makeMember({
        id: "running",
        title: "Running",
        origin: "app_owned",
        childThreadId: "child-running",
        displayState: "working",
      }),
      makeMember({
        id: "queued",
        title: "Queued",
        origin: "app_owned",
        childThreadId: "child-queued",
        displayState: "working",
      }),
      makeMember({
        id: "running-duplicate",
        title: "Running again",
        origin: "app_owned",
        childThreadId: "child-running",
        displayState: "working",
      }),
      makeMember({
        id: "paused",
        title: "Paused",
        origin: "app_owned",
        childThreadId: "child-paused",
        displayState: "paused",
      }),
      makeMember({
        id: "completed",
        title: "Completed",
        origin: "app_owned",
        childThreadId: "child-completed",
        displayState: "completed",
      }),
      makeMember({
        id: "native-running",
        title: "Native",
        origin: "provider_native",
        childThreadId: "child-native",
        displayState: "working",
      }),
    ];

    expect(
      selectPauseTargets({ parentThreadId: PARENT_ID, parentIsActive: true, members }),
    ).toEqual({
      parentThreadId: PARENT_ID,
      childThreadIds: [ThreadId.make("child-running"), ThreadId.make("child-queued")],
    });
  });

  it("leaves the parent out when it is not running", () => {
    expect(
      selectPauseTargets({
        parentThreadId: PARENT_ID,
        parentIsActive: false,
        members: [
          makeMember({
            id: "running",
            title: "Running",
            origin: "app_owned",
            childThreadId: "child-running",
            displayState: "working",
          }),
        ],
      }),
    ).toEqual({
      parentThreadId: null,
      childThreadIds: [ThreadId.make("child-running")],
    });
  });
});

describe("resume prompts", () => {
  it("asks a member to continue from saved context without redoing finished work", () => {
    const prompt = buildMemberResumePrompt("Alpha");

    expect(prompt).toContain("Alpha");
    expect(prompt).toContain("不要重做已经完成的工作");
  });

  it("summarizes resumed and failed members for the commander", () => {
    const prompt = buildCommanderResumePrompt({
      resumedTitles: ["Alpha", "Beta"],
      failedMembers: [{ title: "Gamma", reason: "quota exceeded" }],
    });

    expect(prompt).toContain("Alpha");
    expect(prompt).toContain("Beta");
    expect(prompt).toContain("Gamma");
    expect(prompt).toContain("quota exceeded");
    expect(prompt).toContain("补救安排");
  });

  it("asks the commander to keep coordinating when no member failed", () => {
    const prompt = buildCommanderResumePrompt({
      resumedTitles: ["Alpha"],
      failedMembers: [],
    });

    expect(prompt).toContain("Alpha");
    expect(prompt).toContain("继续协调团队");
    expect(prompt).not.toContain("恢复失败的成员");
  });

  it("handles a commander wake with no resumed members", () => {
    const prompt = buildCommanderResumePrompt({ resumedTitles: [], failedMembers: [] });

    expect(prompt).toContain("继续协调团队");
    expect(prompt).not.toContain("已从断点恢复的成员");
  });
});
