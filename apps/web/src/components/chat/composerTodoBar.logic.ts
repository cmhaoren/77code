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

const TERMINAL_ABORTED_RUN_STATUSES = new Set(["failed", "cancelled", "interrupted"]);

function latestRunFrom(
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">>,
): Pick<OrchestrationV2Run, "id" | "ordinal" | "status"> | null {
  let latest: Pick<OrchestrationV2Run, "id" | "ordinal" | "status"> | null = null;
  for (const run of runs) {
    if (latest === null || run.ordinal >= latest.ordinal) {
      latest = run;
    }
  }
  return latest;
}

/**
 * Selects the todo list to dock above the composer for the thread's latest turn.
 * Shows while the turn is running/waiting or while incomplete steps remain after a normal stop,
 * and hides automatically once the turn ends with every step completed.
 */
export function selectActiveComposerTodoBar(input: {
  readonly plans: ReadonlyArray<OrchestrationV2PlanArtifact>;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">>;
  readonly isWorking: boolean;
  readonly hasPendingInteraction: boolean;
}): ComposerTodoBarSelection | null {
  const todoPlans = input.plans.filter(
    (plan): plan is Extract<OrchestrationV2PlanArtifact, { readonly kind: "todo_list" }> =>
      plan.kind === "todo_list" && plan.status !== "superseded" && plan.steps.length > 0,
  );
  if (todoPlans.length === 0) return null;

  const latestRun = latestRunFrom(input.runs);
  let candidate: Extract<OrchestrationV2PlanArtifact, { readonly kind: "todo_list" }> | undefined;
  if (latestRun !== null) {
    candidate = todoPlans.findLast((plan) => plan.runId === latestRun.id);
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
    if (latestRun !== null && TERMINAL_ABORTED_RUN_STATUSES.has(latestRun.status)) {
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
