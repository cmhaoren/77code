import type { ModelSelection, NodeId, OrchestrationV2Subagent, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";
import type { SquadPausedRecord } from "../../squadControlStore";

export type SquadMemberOrigin = OrchestrationV2Subagent["origin"];
export type SquadDisplayState = "working" | "paused" | "completed" | "failed" | "idle";

export interface SquadChildThreadShell {
  readonly id: ThreadId;
  readonly title: string;
  readonly modelSelection: ModelSelection;
}

export interface SquadMemberView {
  readonly id: NodeId;
  readonly title: string;
  readonly origin: SquadMemberOrigin;
  readonly childThreadId: ThreadId | null;
  readonly rawStatus: OrchestrationV2Subagent["status"];
  readonly displayState: SquadDisplayState;
  readonly modelSelection: ModelSelection | null;
  readonly canHotSwapModel: boolean;
  readonly canResume: boolean;
  readonly pauseError: string | null;
  readonly resumeError: string | null;
}

export interface SquadMemberSources {
  readonly subagents: ReadonlyArray<OrchestrationV2Subagent>;
  readonly childThreadShells?: ReadonlyArray<SquadChildThreadShell> | undefined;
  readonly pausedRecord?: SquadPausedRecord | null | undefined;
}

function displayStateFor(
  status: OrchestrationV2Subagent["status"],
  pausedChildIds: ReadonlySet<string>,
  childThreadId: ThreadId | null,
): SquadDisplayState {
  if (status === "pending" || status === "running" || status === "waiting") {
    return "working";
  }
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  // An interrupted child is only "paused" when this device recorded the pause; otherwise it is idle.
  if (childThreadId !== null && pausedChildIds.has(childThreadId)) return "paused";
  return "idle";
}

function isActiveSubagentStatus(status: OrchestrationV2Subagent["status"]): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

function shouldReplaceSubagentRow(
  existing: OrchestrationV2Subagent,
  candidate: OrchestrationV2Subagent,
): boolean {
  const existingMs = DateTime.toEpochMillis(existing.updatedAt);
  const candidateMs = DateTime.toEpochMillis(candidate.updatedAt);
  if (candidateMs !== existingMs) return candidateMs > existingMs;
  const existingActive = isActiveSubagentStatus(existing.status);
  const candidateActive = isActiveSubagentStatus(candidate.status);
  if (candidateActive !== existingActive) return candidateActive;
  return true;
}

/**
 * Orchestration appends a new subagent row for follow-up tasks sent to the same child thread while
 * keeping historical rows. Collapse rows by `childThreadId` so the child thread's latest task row
 * is the single source of truth for pause/resume/model-swap eligibility.
 */
function deduplicateSubagentsByChildThread(
  subagents: ReadonlyArray<OrchestrationV2Subagent>,
): ReadonlyArray<OrchestrationV2Subagent> {
  const result: Array<OrchestrationV2Subagent> = [];
  const indexByChildId = new Map<ThreadId, number>();
  for (const subagent of subagents) {
    const childThreadId = subagent.childThreadId;
    if (childThreadId === null) {
      result.push(subagent);
      continue;
    }
    const existingIndex = indexByChildId.get(childThreadId);
    if (existingIndex === undefined) {
      indexByChildId.set(childThreadId, result.length);
      result.push(subagent);
      continue;
    }
    if (shouldReplaceSubagentRow(result[existingIndex]!, subagent)) {
      result[existingIndex] = subagent;
    }
  }
  return result;
}

export function buildSquadMembers(input: SquadMemberSources): ReadonlyArray<SquadMemberView> {
  const shellById = new Map<ThreadId, SquadChildThreadShell>();
  for (const shell of input.childThreadShells ?? []) {
    shellById.set(shell.id, shell);
  }
  const pausedRecord = input.pausedRecord ?? null;
  const pausedChildIds = new Set(pausedRecord?.pausedChildIds ?? []);
  const latestSubagents = deduplicateSubagentsByChildThread(input.subagents);

  return latestSubagents.map((subagent) => {
    const childThreadId = subagent.childThreadId;
    const shell = childThreadId === null ? undefined : shellById.get(childThreadId);
    const displayState = displayStateFor(subagent.status, pausedChildIds, childThreadId);
    const appOwned = subagent.origin === "app_owned";
    const pauseError =
      childThreadId === null ? null : (pausedRecord?.failedPauseByChildId[childThreadId] ?? null);
    const resumeError =
      childThreadId === null ? null : (pausedRecord?.failedResumeByChildId[childThreadId] ?? null);
    return {
      id: subagent.id,
      title: shell?.title.trim() || subagent.title?.trim() || subagent.id,
      origin: subagent.origin,
      childThreadId,
      rawStatus: subagent.status,
      displayState,
      modelSelection: shell?.modelSelection ?? subagent.modelSelection ?? null,
      canHotSwapModel: appOwned && childThreadId !== null && displayState !== "working",
      canResume:
        appOwned &&
        childThreadId !== null &&
        (displayState === "paused" || displayState === "failed" || displayState === "idle"),
      pauseError,
      resumeError,
    };
  });
}

export interface SquadPauseTargetsInput {
  readonly parentThreadId: ThreadId;
  readonly parentIsActive: boolean;
  readonly members: ReadonlyArray<SquadMemberView>;
}

export interface SquadPauseTargets {
  readonly parentThreadId: ThreadId | null;
  readonly childThreadIds: ReadonlyArray<ThreadId>;
}

export function selectPauseTargets(input: SquadPauseTargetsInput): SquadPauseTargets {
  const childThreadIds: Array<ThreadId> = [];
  const seen = new Set<string>();
  for (const member of input.members) {
    if (member.origin !== "app_owned" || member.childThreadId === null) continue;
    if (member.displayState !== "working") continue;
    if (seen.has(member.childThreadId)) continue;
    seen.add(member.childThreadId);
    childThreadIds.push(member.childThreadId);
  }
  return {
    parentThreadId: input.parentIsActive ? input.parentThreadId : null,
    childThreadIds,
  };
}

export interface SelectResumableMembersOptions {
  readonly onlyFailed?: boolean;
}

export function selectResumableMembers(
  members: ReadonlyArray<SquadMemberView>,
  options: SelectResumableMembersOptions = {},
): ReadonlyArray<SquadMemberView> {
  const onlyFailed = options.onlyFailed === true;
  return members.filter((member) => {
    if (!member.canResume) return false;
    if (member.origin !== "app_owned" || member.childThreadId === null) return false;
    // Belt and braces: a completed or still-running member must never be started again.
    if (member.displayState === "completed" || member.displayState === "working") return false;
    if (!onlyFailed) return true;
    return member.resumeError !== null || member.displayState === "failed";
  });
}

export function buildMemberResumePrompt(memberTitle: string, resolve: MessageResolver = m): string {
  return resolve(
    msg(
      "从已保存的上下文继续推进「{title}」中尚未完成的部分：不要重做已经完成的工作，补齐遗漏后汇报结果。",
      { title: memberTitle },
    ),
  );
}

export interface CommanderResumeFailedMember {
  readonly title: string;
  readonly reason: string;
}

export interface CommanderResumePromptInput {
  readonly resumedTitles: ReadonlyArray<string>;
  readonly failedMembers: ReadonlyArray<CommanderResumeFailedMember>;
}

export function buildCommanderResumePrompt(
  input: CommanderResumePromptInput,
  resolve: MessageResolver = m,
): string {
  const resumedTitles = input.resumedTitles
    .map((title) => title.trim())
    .filter((title) => title.length > 0);
  const failedMembers = input.failedMembers.filter((member) => member.title.trim().length > 0);
  const parts: Array<string> = [];
  if (resumedTitles.length > 0) {
    parts.push(
      resolve(
        msg("已从断点恢复的成员：{titles}。", {
          titles: resumedTitles.join("、"),
        }),
      ),
    );
  }
  if (failedMembers.length > 0) {
    parts.push(
      resolve(
        msg("恢复失败的成员：{failures}。", {
          failures: failedMembers
            .map((member) => `${member.title.trim()}（${member.reason.trim()}）`)
            .join("；"),
        }),
      ),
    );
  }
  parts.push(
    resolve(
      failedMembers.length > 0
        ? msg(
            "请继续协调团队：汇总已恢复成员的进展，给出失败成员的补救安排，并推进尚未完成的工作。不要重做已完成的工作。",
          )
        : msg("请继续协调团队，汇总当前进展并推进尚未完成的工作。不要重做已完成的工作。"),
    ),
  );
  return parts.join(" ");
}
