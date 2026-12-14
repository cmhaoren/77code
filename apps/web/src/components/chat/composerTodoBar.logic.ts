import type {
  OrchestrationV2PlanArtifact,
  OrchestrationV2PlanStep,
  OrchestrationV2Run,
  PlanId,
  RunId,
} from "@t3tools/contracts";

export interface ComposerTodoBarSelection {
  readonly planId: PlanId;
  readonly runId: RunId | null;
  readonly steps: ReadonlyArray<OrchestrationV2PlanStep>;
  readonly completedCount: number;
  readonly totalCount: number;
  readonly currentStep: OrchestrationV2PlanStep | null;
  readonly allCompleted: boolean;
  readonly signature: string;
}

const ACTIVE_RUN_STATUSES = new Set(["preparing", "starting", "running", "waiting"]);
const TERMINAL_ABORTED_RUN_STATUSES = new Set(["failed", "cancelled", "interrupted"]);

type TodoBarRunSummary = Pick<OrchestrationV2Run, "id" | "ordinal" | "status"> & {
  readonly startedAt?: OrchestrationV2Run["startedAt"] | undefined;
};

function effectiveRunFrom(
  runs: ReadonlyArray<TodoBarRunSummary>,
  activeRunId: RunId | null | undefined,
): TodoBarRunSummary | null {
  if (activeRunId != null) {
    const active = runs.find((run) => run.id === activeRunId);
    if (active !== undefined) return active;
  }

  let latestActive: TodoBarRunSummary | null = null;
  let latestStarted: TodoBarRunSummary | null = null;
  let latestAny: TodoBarRunSummary | null = null;

  for (const run of runs) {
    if (latestAny === null || run.ordinal >= latestAny.ordinal) {
      latestAny = run;
    }
    if (ACTIVE_RUN_STATUSES.has(run.status)) {
      if (latestActive === null || run.ordinal >= latestActive.ordinal) {
        latestActive = run;
      }
      continue;
    }
    // Skip queued runs and cancelled queued runs that never actually started;
    // they must not hide the active or last-executed turn's checklist.
    if (run.status === "queued" || (run.status === "cancelled" && run.startedAt === null)) {
      continue;
    }
    if (latestStarted === null || run.ordinal >= latestStarted.ordinal) {
      latestStarted = run;
    }
  }

  return latestActive ?? latestStarted ?? latestAny;
}

/**
 * Selects the todo list to dock above the composer for the thread's active or latest executed turn.
 * Shows while the turn is running/waiting or while incomplete steps remain after a normal stop,
 * and hides automatically once the turn ends with every step completed.
 */
export function selectActiveComposerTodoBar(input: {
  readonly plans: ReadonlyArray<OrchestrationV2PlanArtifact>;
  readonly runs: ReadonlyArray<TodoBarRunSummary>;
  readonly activeRunId?: RunId | null | undefined;
  readonly isWorking: boolean;
  readonly hasPendingInteraction: boolean;
}): ComposerTodoBarSelection | null {
  const todoPlans = input.plans.filter(
    (plan): plan is Extract<OrchestrationV2PlanArtifact, { readonly kind: "todo_list" }> =>
      plan.kind === "todo_list" && plan.status !== "superseded" && plan.steps.length > 0,
  );
  if (todoPlans.length === 0) return null;

  const effectiveRun = effectiveRunFrom(input.runs, input.activeRunId);
  let candidate: Extract<OrchestrationV2PlanArtifact, { readonly kind: "todo_list" }> | undefined;
  if (effectiveRun !== null) {
    candidate = todoPlans.findLast((plan) => plan.runId === effectiveRun.id);
  }
  if (candidate === undefined && (input.isWorking || input.hasPendingInteraction)) {
    candidate = todoPlans.findLast((plan) => plan.runId === null && plan.status === "active");
  }
  if (candidate === undefined) return null;

  const completedCount = candidate.steps.filter((step) => step.status === "completed").length;
  const totalCount = candidate.steps.length;
  const allCompleted = completedCount === totalCount;
  const turnActive = input.isWorking || input.hasPendingInteraction;

  if (!turnActive) {
    if (allCompleted) return null;
    if (effectiveRun !== null && TERMINAL_ABORTED_RUN_STATUSES.has(effectiveRun.status)) {
      return null;
    }
  }

  const currentStep =
    candidate.steps.find((step) => step.status === "running") ??
    candidate.steps.find((step) => step.status === "pending") ??
    null;

  return {
    planId: candidate.id,
    runId: candidate.runId,
    steps: candidate.steps,
    completedCount,
    totalCount,
    currentStep,
    allCompleted,
    signature: `${candidate.id}:${candidate.steps.map((step) => `${step.status}:${step.text}`).join("|")}`,
  };
}
