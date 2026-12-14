import {
  NodeId,
  PlanId,
  RunId,
  ThreadId,
  type OrchestrationV2PlanArtifact,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { selectActiveComposerTodoBar } from "./composerTodoBar.logic";

const threadId = ThreadId.make("thread-1");
const nodeId = NodeId.make("node-1");

function todoPlan(overrides: {
  id: string;
  runId: string | null;
  status?: "draft" | "active" | "completed" | "superseded";
  steps: ReadonlyArray<{ id: string; text: string; status: "pending" | "running" | "completed" }>;
}): OrchestrationV2PlanArtifact {
  return {
    id: PlanId.make(overrides.id),
    threadId,
    runId: overrides.runId === null ? null : RunId.make(overrides.runId),
    nodeId,
    kind: "todo_list",
    status: overrides.status ?? "active",
    steps: [...overrides.steps],
  };
}

describe("selectActiveComposerTodoBar", () => {
  it("shows the latest run's todo list while the turn is working, even after all steps finish", () => {
    const selected = selectActiveComposerTodoBar({
      plans: [
        todoPlan({
          id: "plan-1",
          runId: "run-1",
          steps: [{ id: "1", text: "Old step", status: "pending" }],
        }),
        todoPlan({
          id: "plan-2",
          runId: "run-2",
          status: "completed",
          steps: [
            { id: "1", text: "Build", status: "completed" },
            { id: "2", text: "Test", status: "completed" },
          ],
        }),
      ],
      runs: [
        { id: RunId.make("run-1"), ordinal: 1, status: "completed" },
        { id: RunId.make("run-2"), ordinal: 2, status: "running" },
      ],
      isWorking: true,
      hasPendingInteraction: false,
    });

    expect(selected).not.toBeNull();
    expect(selected?.planId).toBe(PlanId.make("plan-2"));
    expect(selected?.completedCount).toBe(2);
    expect(selected?.totalCount).toBe(2);
    expect(selected?.allCompleted).toBe(true);
    expect(selected?.currentStep).toBeNull();
  });

  it("hides automatically once the latest turn ends with every step completed", () => {
    const selected = selectActiveComposerTodoBar({
      plans: [
        todoPlan({
          id: "plan-1",
          runId: "run-1",
          status: "completed",
          steps: [
            { id: "1", text: "Step one", status: "completed" },
            { id: "2", text: "Step two", status: "completed" },
          ],
        }),
      ],
      runs: [{ id: RunId.make("run-1"), ordinal: 1, status: "completed" }],
      isWorking: false,
      hasPendingInteraction: false,
    });

    expect(selected).toBeNull();
  });

  it("keeps showing incomplete steps after a completed turn or while waiting on user input", () => {
    const plans = [
      todoPlan({
        id: "plan-1",
        runId: "run-1",
        steps: [
          { id: "1", text: "Inspect", status: "completed" },
          { id: "2", text: "Implement", status: "running" },
          { id: "3", text: "Verify", status: "pending" },
        ],
      }),
    ];

    const afterStop = selectActiveComposerTodoBar({
      plans,
      runs: [{ id: RunId.make("run-1"), ordinal: 1, status: "completed" }],
      isWorking: false,
      hasPendingInteraction: false,
    });
    expect(afterStop?.completedCount).toBe(1);
    expect(afterStop?.currentStep?.text).toBe("Implement");

    const waiting = selectActiveComposerTodoBar({
      plans,
      runs: [{ id: RunId.make("run-1"), ordinal: 1, status: "waiting" }],
      isWorking: false,
      hasPendingInteraction: true,
    });
    expect(waiting?.planId).toBe(PlanId.make("plan-1"));
  });

  it("keeps showing the active run's todo list when a later queued run is pending or cancelled without starting", () => {
    const run10Plan = todoPlan({
      id: "plan-10",
      runId: "run-10",
      steps: [
        { id: "1", text: "Sync assets", status: "completed" },
        { id: "2", text: "Build preview", status: "running" },
      ],
    });

    const withCancelledQueued = selectActiveComposerTodoBar({
      plans: [run10Plan],
      runs: [
        { id: RunId.make("run-10"), ordinal: 10, status: "running", startedAt: null },
        { id: RunId.make("run-11"), ordinal: 11, status: "cancelled", startedAt: null },
      ],
      activeRunId: RunId.make("run-10"),
      isWorking: true,
      hasPendingInteraction: false,
    });
    expect(withCancelledQueued?.planId).toBe(PlanId.make("plan-10"));
    expect(withCancelledQueued?.currentStep?.text).toBe("Build preview");

    const withQueuedFollowUp = selectActiveComposerTodoBar({
      plans: [run10Plan],
      runs: [
        { id: RunId.make("run-10"), ordinal: 10, status: "running", startedAt: null },
        { id: RunId.make("run-11"), ordinal: 11, status: "queued", startedAt: null },
      ],
      isWorking: true,
      hasPendingInteraction: false,
    });
    expect(withQueuedFollowUp?.planId).toBe(PlanId.make("plan-10"));

    const afterRun10StoppedWithCancelledQueue = selectActiveComposerTodoBar({
      plans: [run10Plan],
      runs: [
        {
          id: RunId.make("run-10"),
          ordinal: 10,
          status: "completed",
          startedAt: undefined,
        },
        { id: RunId.make("run-11"), ordinal: 11, status: "cancelled", startedAt: null },
      ],
      isWorking: false,
      hasPendingInteraction: false,
    });
    expect(afterRun10StoppedWithCancelledQueue?.planId).toBe(PlanId.make("plan-10"));
  });

  it("hides stale todo lists from earlier runs, aborted runs, superseded plans, or proposed plans", () => {
    const olderRunPlan = todoPlan({
      id: "plan-old",
      runId: "run-1",
      steps: [{ id: "1", text: "Unfinished old work", status: "running" }],
    });
    expect(
      selectActiveComposerTodoBar({
        plans: [olderRunPlan],
        runs: [
          { id: RunId.make("run-1"), ordinal: 1, status: "completed" },
          { id: RunId.make("run-2"), ordinal: 2, status: "completed" },
        ],
        isWorking: false,
        hasPendingInteraction: false,
      }),
    ).toBeNull();

    // A new running turn that has not emitted its own todo_list must never resurrect an earlier run's active plan.
    expect(
      selectActiveComposerTodoBar({
        plans: [olderRunPlan],
        runs: [
          { id: RunId.make("run-1"), ordinal: 1, status: "completed" },
          { id: RunId.make("run-2"), ordinal: 2, status: "running" },
        ],
        isWorking: true,
        hasPendingInteraction: false,
      }),
    ).toBeNull();

    expect(
      selectActiveComposerTodoBar({
        plans: [olderRunPlan],
        runs: [{ id: RunId.make("run-1"), ordinal: 1, status: "interrupted" }],
        isWorking: false,
        hasPendingInteraction: false,
      }),
    ).toBeNull();

    expect(
      selectActiveComposerTodoBar({
        plans: [
          todoPlan({
            id: "plan-superseded",
            runId: "run-1",
            status: "superseded",
            steps: [{ id: "1", text: "Replaced", status: "pending" }],
          }),
          {
            id: PlanId.make("proposed-1"),
            threadId,
            runId: RunId.make("run-1"),
            nodeId,
            kind: "proposed_plan",
            status: "active",
            markdown: "# Plan",
          },
        ],
        runs: [{ id: RunId.make("run-1"), ordinal: 1, status: "running" }],
        isWorking: true,
        hasPendingInteraction: false,
      }),
    ).toBeNull();
  });
});
