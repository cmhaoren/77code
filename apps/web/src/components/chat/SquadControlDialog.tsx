import {
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
  type ProviderOptionSelection,
  type ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { createModelSelection } from "@t3tools/shared/model";
import { msg, useGT } from "gt-react";
import { ArrowRightLeftIcon, PauseIcon, PlayIcon, RotateCcwIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

import { m } from "~/i18n/messages";
import { newMessageId } from "~/lib/utils";
import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  getSquadPausedRecord,
  useSquadControlBusy,
  useSquadControlStore,
  useSquadPausedRecord,
  type SquadControlBusyAction,
  type SquadPausedRecord,
} from "../../squadControlStore";
import {
  readThreadShell,
  useQuietThreadProjection,
  useQuietThreadShells,
} from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { getDisplayModelName } from "./providerIconUtils";
import {
  buildCommanderResumePrompt,
  buildMemberResumePrompt,
  buildSquadMembers,
  selectPauseTargets,
  selectResumableMembers,
  type SquadDisplayState,
  type SquadMemberView,
} from "./squadControl.logic";
import { TraitsPicker } from "./TraitsPicker";

interface SquadResumeFailedMember {
  readonly title: string;
  readonly reason: string;
}

interface SquadResumeOutcome {
  readonly attempted: number;
  readonly succeededTitles: ReadonlyArray<string>;
  readonly failedMembers: ReadonlyArray<SquadResumeFailedMember>;
}

interface SquadControlActionsInput {
  readonly environmentId: EnvironmentId;
  readonly parentThreadId: ThreadId | null;
  readonly activeThread: EnvironmentThreadShell | null;
  readonly threadKey: string | null;
  readonly pausedRecord: SquadPausedRecord | null;
  /** False until the thread projection loads; a reload must not clear a persisted pause early. */
  readonly ready: boolean;
}

function failureReason(result: AtomCommandResult<unknown, unknown>): string {
  if (result._tag === "Success") return "";
  if (isAtomCommandInterrupted(result)) return m(msg("操作被中断"));
  const error = squashAtomCommandFailure(result);
  return errorDisplayMessage(error, m) ?? thrownErrorMessage(error, m) ?? m(msg("未知错误"));
}

function pauseFailureSummary(
  parentError: string | null,
  failedByChildId: Readonly<Record<string, string>>,
): string | null {
  const messages = [
    ...(parentError === null ? [] : [m(msg("主会话：{reason}", { reason: parentError }))]),
    ...Object.values(failedByChildId).map((reason) => m(msg("成员：{reason}", { reason }))),
  ];
  return messages.length > 0 ? messages.join("；") : null;
}

function memberProviderLabel(
  selection: ModelSelection | null,
  entries: ReadonlyArray<ProviderInstanceEntry>,
): string | null {
  if (selection === null) return null;
  return (
    entries.find((entry) => entry.instanceId === selection.instanceId)?.displayName ??
    selection.instanceId
  );
}

function memberModelLabel(
  selection: ModelSelection | null,
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>,
): string | null {
  if (selection === null) return null;
  const option = modelOptionsByInstance
    .get(selection.instanceId)
    ?.find((candidate) => candidate.slug === selection.model);
  return option === undefined ? selection.model : getDisplayModelName(option);
}

/** Pause, resume and model-swap commands shared by the composer bar and the control dialog. */
export function useSquadControlActions(input: SquadControlActionsInput) {
  const { environmentId, parentThreadId, activeThread, threadKey, ready } = input;
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    label: "squad pause",
    reportFailure: false,
  });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    label: "squad resume",
    reportFailure: false,
  });
  const updateMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    label: "squad model swap",
    reportFailure: false,
  });
  const busy: SquadControlBusyAction = useSquadControlBusy(threadKey);
  const [parentPauseError, setParentPauseError] = useState<string | null>(null);

  const parentIsActive = threadRuntimeIsActive(activeThread?.runtime);

  const pause = async (members: ReadonlyArray<SquadMemberView>): Promise<void> => {
    if (parentThreadId === null || threadKey === null || !ready) return;
    const targets = selectPauseTargets({ parentThreadId, parentIsActive, members });
    if (targets.parentThreadId === null && targets.childThreadIds.length === 0) {
      toastManager.add({
        type: "info",
        title: m(msg("团队当前没有需要暂停的运行中任务。")),
      });
      return;
    }
    const memberByChildId = new Map<ThreadId, SquadMemberView>();
    for (const member of members) {
      if (member.childThreadId !== null) memberByChildId.set(member.childThreadId, member);
    }
    const childMembers = targets.childThreadIds.flatMap((threadId) => {
      const member = memberByChildId.get(threadId);
      return member === undefined ? [] : [member];
    });

    if (!useSquadControlStore.getState().tryAcquireBusy(threadKey, "pause")) return;
    setParentPauseError(null);
    try {
      const results = await Promise.all([
        ...(targets.parentThreadId === null
          ? []
          : [
              interruptTurn({
                environmentId,
                input: { threadId: targets.parentThreadId },
              }).then((result) => ({ kind: "parent" as const, result })),
            ]),
        ...childMembers.map((member) =>
          interruptTurn({
            environmentId,
            input: { threadId: parentThreadId, subagentId: member.id },
          }).then((result) => ({ kind: "child" as const, member, result })),
        ),
      ]);

      let nextParentError: string | null = null;
      let parentSucceeded = false;
      const succeededIds: Array<string> = [];
      const failedByChildId: Record<string, string> = {};
      for (const entry of results) {
        if (entry.result._tag === "Success") {
          if (entry.kind === "parent") {
            parentSucceeded = true;
          } else if (entry.member.childThreadId !== null) {
            succeededIds.push(entry.member.childThreadId);
          }
          continue;
        }
        const reason = failureReason(entry.result);
        if (entry.kind === "parent") {
          nextParentError = reason;
        } else if (entry.member.childThreadId !== null) {
          failedByChildId[entry.member.childThreadId] = reason;
        }
      }
      setParentPauseError(nextParentError);

      if (threadKey !== null) {
        const store = useSquadControlStore.getState();
        const current = getSquadPausedRecord(store, threadKey);
        store.markSquadPaused(threadKey, {
          pausedAt: current?.pausedAt ?? new Date().toISOString(),
          pausedChildIds: [...new Set([...(current?.pausedChildIds ?? []), ...succeededIds])],
          failedPauseByChildId: current?.failedPauseByChildId ?? {},
          failedResumeByChildId: {},
        });
        store.recordPauseFailures(threadKey, failedByChildId);
      }

      const failureCount = Object.keys(failedByChildId).length;
      const detail = pauseFailureSummary(nextParentError, failedByChildId);
      if (failureCount === 0 && nextParentError === null) {
        toastManager.add({
          type: "success",
          title: m(msg("团队与主任务已暂停，可批量或单独换模型。")),
        });
      } else if (succeededIds.length > 0 || parentSucceeded) {
        toastManager.add({
          type: "warning",
          title: m(msg("团队已暂停，但有部分任务未能停止。")),
          ...(detail === null ? {} : { description: detail }),
        });
      } else {
        toastManager.add({
          type: "error",
          title: m(msg("团队暂停失败。")),
          ...(detail === null ? {} : { description: detail }),
        });
      }
    } finally {
      useSquadControlStore.getState().releaseBusy(threadKey);
    }
  };

  const resume = async (
    members: ReadonlyArray<SquadMemberView>,
    options: { readonly onlyFailed?: boolean } = {},
  ): Promise<SquadResumeOutcome> => {
    const empty: SquadResumeOutcome = {
      attempted: 0,
      succeededTitles: [],
      failedMembers: [],
    };
    if (parentThreadId === null || threadKey === null || !ready) return empty;

    const candidates = selectResumableMembers(members, options);
    const store = useSquadControlStore.getState();
    const current = getSquadPausedRecord(store, threadKey);
    if (candidates.length === 0) {
      if (current !== null && current.pausedChildIds.length > 0) {
        store.recordResumeOutcome(threadKey, {
          succeededIds: current.pausedChildIds,
          failedById: {},
          clearIfAllResumed: true,
        });
        toastManager.add({
          type: "info",
          title: m(msg("团队成员均已就绪，已退出暂停态。")),
        });
      }
      return empty;
    }

    if (!store.tryAcquireBusy(threadKey, "resume")) return empty;
    try {
      const succeededIds: Array<string> = [];
      const succeededTitles: Array<string> = [];
      const failedById: Record<string, string> = {};
      const failedMembers: Array<SquadResumeFailedMember> = [];

      for (const member of candidates) {
        const childThreadId = member.childThreadId;
        if (childThreadId === null) continue;
        const childShell = readThreadShell({ environmentId, threadId: childThreadId });
        // Re-check live child runtime right before submitting so an already-running child is never re-dispatched.
        if (childShell !== null && threadRuntimeIsActive(childShell.runtime)) {
          succeededIds.push(childThreadId);
          continue;
        }
        const runtimeMode = childShell?.runtimeMode ?? activeThread?.runtimeMode;
        if (runtimeMode === undefined) {
          const reason = m(msg("找不到子会话的运行配置。"));
          failedById[childThreadId] = reason;
          failedMembers.push({ title: member.title, reason });
          continue;
        }
        const modelSelection = childShell?.modelSelection ?? member.modelSelection;
        const result = await startTurn({
          environmentId,
          input: {
            threadId: childThreadId,
            ...(modelSelection === null ? {} : { modelSelection }),
            message: {
              messageId: newMessageId(),
              role: "user",
              text: buildMemberResumePrompt(member.title),
              attachments: [],
            },
            runtimeMode,
            interactionMode:
              childShell?.interactionMode ??
              activeThread?.interactionMode ??
              DEFAULT_INTERACTION_MODE,
            dispatchMode: "start",
          },
        });
        if (result._tag === "Success") {
          succeededIds.push(childThreadId);
          succeededTitles.push(member.title);
          continue;
        }
        const reason = failureReason(result);
        failedById[childThreadId] = reason;
        failedMembers.push({ title: member.title, reason });
      }

      if (threadKey !== null) {
        store.recordResumeOutcome(threadKey, {
          succeededIds,
          failedById,
          clearIfAllResumed: true,
        });
      }

      if (failedMembers.length === 0) {
        toastManager.add({
          type: "success",
          title: m(msg("已恢复 {count} 个成员的断点续跑。", { count: succeededIds.length })),
        });
      } else {
        toastManager.add({
          type: "error",
          title: m(
            msg("{count} 个成员恢复失败，可单独重试。", {
              count: failedMembers.length,
            }),
          ),
          description: failedMembers
            .slice(0, 3)
            .map((member) => `${member.title}：${member.reason}`)
            .join("；"),
        });
      }

      return {
        attempted: candidates.length,
        succeededTitles,
        failedMembers,
      };
    } finally {
      useSquadControlStore.getState().releaseBusy(threadKey);
    }
  };

  const resumeCommander = async (summary?: {
    readonly resumedTitles?: ReadonlyArray<string>;
    readonly failedMembers?: ReadonlyArray<SquadResumeFailedMember>;
    readonly clearPaused?: boolean;
  }): Promise<boolean> => {
    if (parentThreadId === null || threadKey === null || activeThread === null || !ready) {
      return false;
    }
    if (!useSquadControlStore.getState().tryAcquireBusy(threadKey, "commander")) return false;
    try {
      const result = await startTurn({
        environmentId,
        input: {
          threadId: parentThreadId,
          modelSelection: activeThread.modelSelection,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: buildCommanderResumePrompt({
              resumedTitles: summary?.resumedTitles ?? [],
              failedMembers: summary?.failedMembers ?? [],
            }),
            attachments: [],
          },
          runtimeMode: activeThread.runtimeMode,
          interactionMode: activeThread.interactionMode,
          dispatchMode: "start",
        },
      });
      if (result._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: m(msg("无法唤醒指挥官协调。")),
          description: failureReason(result),
        });
        return false;
      }
      if (summary?.clearPaused === true && threadKey !== null) {
        const store = useSquadControlStore.getState();
        const current = getSquadPausedRecord(store, threadKey);
        if (current !== null) {
          store.recordResumeOutcome(threadKey, {
            succeededIds: current.pausedChildIds,
            failedById: {},
            clearIfAllResumed: true,
          });
        }
      }
      toastManager.add({
        type: "success",
        title: m(msg("已唤醒指挥官协调，主会话会汇总并推进后续工作。")),
      });
      return true;
    } finally {
      useSquadControlStore.getState().releaseBusy(threadKey);
    }
  };

  const swapModels = async (
    members: ReadonlyArray<SquadMemberView>,
    modelSelection: ModelSelection,
  ): Promise<SquadResumeOutcome> => {
    const targets = members.filter(
      (member) => member.canHotSwapModel && member.childThreadId !== null,
    );
    if (targets.length === 0 || threadKey === null) {
      return { attempted: 0, succeededTitles: [], failedMembers: [] };
    }
    if (!useSquadControlStore.getState().tryAcquireBusy(threadKey, "swap")) {
      return { attempted: 0, succeededTitles: [], failedMembers: [] };
    }
    try {
      const succeededTitles: Array<string> = [];
      const failedMembers: Array<SquadResumeFailedMember> = [];
      for (const member of targets) {
        const childThreadId = member.childThreadId;
        if (childThreadId === null) continue;
        const result = await updateMetadata({
          environmentId,
          input: { threadId: childThreadId, modelSelection },
        });
        if (result._tag === "Success") {
          succeededTitles.push(member.title);
        } else {
          failedMembers.push({ title: member.title, reason: failureReason(result) });
        }
      }

      if (failedMembers.length === 0) {
        toastManager.add({
          type: "success",
          title: m(msg("已将 {count} 个成员热换为新模型。", { count: succeededTitles.length })),
        });
      } else {
        toastManager.add({
          type: "error",
          title: m(msg("{count} 个成员热换模型失败。", { count: failedMembers.length })),
          description: failedMembers
            .map((member) => `${member.title}：${member.reason}`)
            .join("；"),
        });
      }
      return {
        attempted: targets.length,
        succeededTitles,
        failedMembers,
      };
    } finally {
      useSquadControlStore.getState().releaseBusy(threadKey);
    }
  };

  return { busy, parentPauseError, parentIsActive, pause, resume, resumeCommander, swapModels };
}

export interface SquadControlDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly parentThreadId: ThreadId | null;
  readonly activeThread: EnvironmentThreadShell | null;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly getModelDisabledReason?:
    | ((instanceId: ProviderInstanceId, model: string) => string | null)
    | undefined;
}

export function SquadControlDialog(props: SquadControlDialogProps) {
  const { open, onOpenChange, parentThreadId } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && parentThreadId !== null ? (
        <SquadControlDialogContent {...props} parentThreadId={parentThreadId} />
      ) : null}
    </Dialog>
  );
}

function SquadControlDialogContent(
  props: SquadControlDialogProps & { readonly parentThreadId: ThreadId },
) {
  const gt = useGT();
  const {
    environmentId,
    parentThreadId,
    activeThread,
    providerInstanceEntries,
    modelOptionsByInstance,
    getModelDisabledReason,
  } = props;
  const threadRef = scopeThreadRef(environmentId, parentThreadId);
  const threadKey = scopedThreadKey(threadRef);
  const projection = useQuietThreadProjection(threadRef);
  const ready = projection !== null;
  const subagents = projection?.projection.subagents ?? [];
  const shells = useQuietThreadShells().filter((shell) => shell.environmentId === environmentId);
  const pausedRecord = useSquadPausedRecord(threadKey);
  const members = buildSquadMembers({
    subagents,
    childThreadShells: shells,
    pausedRecord,
  });
  const actions = useSquadControlActions({
    environmentId,
    parentThreadId,
    activeThread,
    threadKey,
    pausedRecord,
    ready,
  });

  const resumable = selectResumableMembers(members);
  const retryable = selectResumableMembers(members, { onlyFailed: true });
  const pauseTargets = selectPauseTargets({
    parentThreadId,
    parentIsActive: actions.parentIsActive,
    members,
  });
  const pauseDisabled =
    actions.busy !== null ||
    !ready ||
    (pauseTargets.parentThreadId === null && pauseTargets.childThreadIds.length === 0);
  const failedPauseCount = Object.keys(pausedRecord?.failedPauseByChildId ?? {}).length;
  const hasPauseFailure = failedPauseCount > 0 || actions.parentPauseError !== null;
  const workingCount = members.filter((member) => member.displayState === "working").length;
  const pausedCount = members.filter((member) => member.displayState === "paused").length;
  const completedCount = members.filter((member) => member.displayState === "completed").length;
  const failedCount = members.filter((member) => member.displayState === "failed").length;
  const teamState = pausedRecord !== null ? "paused" : workingCount > 0 ? "running" : "ready";

  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const selectableMembers = members.filter((member) => member.canHotSwapModel);
  const selectedMembers = selectableMembers.filter((member) => selectedIds.has(member.id));
  const allSelectableSelected =
    selectableMembers.length > 0 && selectableMembers.every((member) => selectedIds.has(member.id));
  const toggleMember = (memberId: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(memberId)) next.delete(memberId);
      else next.add(memberId);
      return next;
    });
  };
  const toggleAll = () => {
    setSelectedIds(
      allSelectableSelected ? new Set() : new Set(selectableMembers.map((member) => member.id)),
    );
  };

  const enabledEntries = providerInstanceEntries.filter(
    (entry) => entry.enabled && (modelOptionsByInstance.get(entry.instanceId)?.length ?? 0) > 0,
  );
  const pickerEntries = enabledEntries.length > 0 ? enabledEntries : providerInstanceEntries;
  const [pickedInstanceId, setPickedInstanceId] = useState<ProviderInstanceId | null>(null);
  const [pickedModel, setPickedModel] = useState<string | null>(null);
  const [targetOptions, setTargetOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  const targetEntry =
    pickerEntries.find((entry) => entry.instanceId === pickedInstanceId) ??
    pickerEntries[0] ??
    null;
  const targetInstanceId = targetEntry?.instanceId ?? null;
  const targetModels =
    targetInstanceId === null ? [] : (modelOptionsByInstance.get(targetInstanceId) ?? []);
  const targetModel =
    pickedModel !== null && targetModels.some((option) => option.slug === pickedModel)
      ? pickedModel
      : (targetModels[0]?.slug ?? "");
  const targetSelection: ModelSelection | null =
    targetInstanceId === null || targetModel.length === 0
      ? null
      : createModelSelection(targetInstanceId, targetModel, targetOptions);
  const targetDisabledReason =
    targetInstanceId === null || targetModel.length === 0
      ? null
      : (getModelDisabledReason?.(targetInstanceId, targetModel) ?? null);

  const [lastOutcome, setLastOutcome] = useState<SquadResumeOutcome | null>(null);

  const handlePause = () => {
    void actions.pause(members);
  };
  const handleResumeAll = async () => {
    const outcome = await actions.resume(members);
    if (outcome.attempted > 0) setLastOutcome(outcome);
  };
  const handleRetryFailed = async () => {
    const outcome = await actions.resume(members, { onlyFailed: true });
    if (outcome.attempted > 0) setLastOutcome(outcome);
  };
  const handleResumeMember = async (member: SquadMemberView) => {
    const outcome = await actions.resume([member]);
    if (outcome.attempted > 0) setLastOutcome(outcome);
  };
  const handleCommander = () => {
    void actions.resumeCommander({
      resumedTitles: lastOutcome?.succeededTitles ?? [],
      failedMembers: lastOutcome?.failedMembers ?? [],
      clearPaused: resumable.length === 0,
    });
  };
  const handleApplyModel = () => {
    if (targetSelection === null || targetDisabledReason !== null) return;
    void actions.swapModels(selectedMembers, targetSelection).then((outcome) => {
      if (outcome.attempted > 0 && outcome.failedMembers.length === 0) {
        setSelectedIds(new Set());
      }
    });
  };

  return (
    <DialogPopup className="max-w-3xl">
      <DialogHeader>
        <div className="flex flex-wrap items-start justify-between gap-3 pr-8">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <UsersIcon className="size-4" />
            </div>
            <div>
              <DialogTitle>{gt("团队操控")}</DialogTitle>
              <DialogDescription>
                {gt("暂停整个团队，批量或单独热换成员模型，再从断点续跑未完成的工作。")}
              </DialogDescription>
            </div>
          </div>
          <Badge
            variant={
              teamState === "paused" ? "warning" : teamState === "running" ? "info" : "success"
            }
          >
            {teamState === "paused"
              ? gt("已暂停")
              : teamState === "running"
                ? gt("运行中")
                : gt("就绪")}
          </Badge>
        </div>
      </DialogHeader>

      <DialogPanel className="max-h-[70vh]">
        <div className="grid gap-2 rounded-lg border border-border/80 bg-muted/25 px-3 py-2.5 text-xs sm:grid-cols-3">
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">{gt("主会话")}</span>
            <span className="font-medium">
              {actions.parentIsActive ? gt("运行中") : gt("空闲")}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">{gt("成员")}</span>
            <span className="font-medium">
              {gt("{total} 人 · {working} 运行 · {paused} 暂停", {
                total: members.length,
                working: workingCount,
                paused: pausedCount,
              })}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">{gt("完成 / 失败")}</span>
            <span className="font-medium">
              {completedCount} / {failedCount}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/80 px-3 py-2.5">
          <Button
            size="sm"
            variant="warning-outline"
            disabled={pauseDisabled}
            onClick={handlePause}
          >
            {actions.busy === "pause" ? <Spinner size="xs" /> : <PauseIcon className="size-3.5" />}
            {hasPauseFailure ? gt("重试暂停") : gt("暂停团队与主任务")}
          </Button>
          <span className="text-2xs text-muted-foreground">
            {gt("并行中断主会话与全部运行中成员；失败项会保留并提示。")}
          </span>
        </div>

        {actions.parentPauseError !== null ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive-foreground">
            {gt("主会话暂停失败：{reason}", { reason: actions.parentPauseError })}
          </div>
        ) : null}

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium">{gt("成员")}</span>
              <span className="text-2xs text-muted-foreground">
                {gt("可换模 {count} 人", { count: selectableMembers.length })}
              </span>
            </div>
            {selectableMembers.length > 0 ? (
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Checkbox
                  checked={allSelectableSelected}
                  onCheckedChange={toggleAll}
                  aria-label={gt("全选可换模成员")}
                />
                <span>{gt("全选")}</span>
              </label>
            ) : null}
          </div>

          {members.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
              {gt("本次会话还没有子代理成员。")}
            </div>
          ) : (
            <ul className="space-y-1.5">
              {members.map((member) => (
                <SquadMemberRow
                  key={member.id}
                  member={member}
                  selected={selectedIds.has(member.id)}
                  busy={actions.busy !== null || !ready}
                  onToggle={() => toggleMember(member.id)}
                  onResume={() => void handleResumeMember(member)}
                  providerLabel={memberProviderLabel(
                    member.modelSelection,
                    providerInstanceEntries,
                  )}
                  modelLabel={memberModelLabel(member.modelSelection, modelOptionsByInstance)}
                />
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-2 rounded-lg border border-border/80 bg-muted/20 px-3 py-2.5">
          <div className="flex items-center gap-2 text-sm font-medium">
            <ArrowRightLeftIcon className="size-3.5" />
            {gt("批量热换模型")}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label={gt("目标 Provider 实例")}
              value={targetInstanceId ?? ""}
              disabled={actions.busy !== null || pickerEntries.length === 0}
              onChange={(event) => {
                setPickedInstanceId(event.target.value as ProviderInstanceId);
                setPickedModel(null);
                setTargetOptions([]);
              }}
              className="h-7 max-w-52 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
            >
              {pickerEntries.map((entry) => (
                <option key={entry.instanceId} value={entry.instanceId}>
                  {entry.displayName}
                </option>
              ))}
            </select>
            <select
              aria-label={gt("目标模型")}
              value={targetModel}
              disabled={actions.busy !== null || targetModels.length === 0}
              onChange={(event) => {
                setPickedModel(event.target.value);
                setTargetOptions([]);
              }}
              className="h-7 max-w-56 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
            >
              {targetModels.map((option) => (
                <option key={option.slug} value={option.slug}>
                  {getDisplayModelName(option)}
                </option>
              ))}
            </select>
            {targetEntry !== null && targetModel.length > 0 ? (
              <TraitsPicker
                provider={targetEntry.driverKind}
                instanceId={targetEntry.instanceId}
                models={targetEntry.models}
                model={targetModel}
                modelOptions={targetOptions}
                allowPromptInjectedEffort={false}
                onModelOptionsChange={(options) => setTargetOptions(options ?? [])}
              />
            ) : null}
            <Button
              size="sm"
              disabled={
                actions.busy !== null ||
                selectedMembers.length === 0 ||
                targetSelection === null ||
                targetDisabledReason !== null
              }
              onClick={handleApplyModel}
            >
              {actions.busy === "swap" ? (
                <Spinner size="xs" />
              ) : (
                <ArrowRightLeftIcon className="size-3.5" />
              )}
              {gt("应用到所选成员 ({count})", { count: selectedMembers.length })}
            </Button>
          </div>
          {targetDisabledReason !== null ? (
            <p className="text-xs text-warning-foreground">{targetDisabledReason}</p>
          ) : null}
          <p className="text-2xs text-muted-foreground">
            {gt("主会话模型不受影响；仅更新所选成员，下一次续跑使用新模型。")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/80 px-3 py-2.5">
          <Button
            size="sm"
            disabled={actions.busy !== null || !ready || resumable.length === 0}
            onClick={() => void handleResumeAll()}
          >
            {actions.busy === "resume" ? <Spinner size="xs" /> : <PlayIcon className="size-3.5" />}
            {gt("恢复团队 ({count})", { count: resumable.length })}
          </Button>
          {retryable.length > 0 ? (
            <Button
              size="sm"
              variant="outline"
              disabled={actions.busy !== null || !ready}
              onClick={() => void handleRetryFailed()}
            >
              <RotateCcwIcon className="size-3.5" />
              {gt("重试失败成员 ({count})", { count: retryable.length })}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={actions.busy !== null || !ready || activeThread === null}
            onClick={handleCommander}
          >
            <UsersIcon className="size-3.5" />
            {gt("仅恢复指挥官协调")}
          </Button>
        </div>
      </DialogPanel>

      <DialogFooter className="justify-between">
        <span className="text-2xs text-muted-foreground">
          {gt("已完成成员不会重跑；失败项会保留原因，可单独续跑。")}
        </span>
        <Button size="sm" variant="outline" onClick={() => props.onOpenChange(false)}>
          {gt("关闭")}
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}

function memberStatusVariant(
  displayState: SquadDisplayState,
): "info" | "warning" | "success" | "error" | "outline" {
  switch (displayState) {
    case "working":
      return "info";
    case "paused":
      return "warning";
    case "completed":
      return "success";
    case "failed":
      return "error";
    case "idle":
      return "outline";
  }
}

function SquadMemberRow(props: {
  readonly member: SquadMemberView;
  readonly selected: boolean;
  readonly busy: boolean;
  readonly onToggle: () => void;
  readonly onResume: () => void;
  readonly providerLabel: string | null;
  readonly modelLabel: string | null;
}) {
  const gt = useGT();
  const { member } = props;
  const selection = member.modelSelection;
  const providerNative = member.origin === "provider_native";
  return (
    <li
      className={
        providerNative
          ? "flex items-start gap-2 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-2 opacity-70"
          : "flex items-start gap-2 rounded-lg border border-border/70 px-2.5 py-2"
      }
    >
      <div className="pt-0.5">
        <Checkbox
          checked={props.selected}
          disabled={!member.canHotSwapModel}
          onCheckedChange={props.onToggle}
          aria-label={gt("选择成员 {title}", { title: member.title })}
        />
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {member.title}
          </span>
          <Badge variant={memberStatusVariant(member.displayState)}>
            {member.displayState === "working"
              ? gt("运行中")
              : member.displayState === "paused"
                ? gt("已暂停")
                : member.displayState === "completed"
                  ? gt("已完成")
                  : member.displayState === "failed"
                    ? gt("失败")
                    : gt("空闲")}
          </Badge>
          {providerNative ? <Badge variant="outline">{gt("原生子代理")}</Badge> : null}
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {providerNative
            ? gt("原生子代理（随父会话运行，不支持单独换模）")
            : selection === null
              ? gt("继承主会话模型")
              : `${props.providerLabel ?? ""} / ${props.modelLabel ?? selection.model}`}
        </p>
        {member.pauseError !== null ? (
          <p className="text-xs text-destructive-foreground">
            {gt("暂停失败：{reason}", { reason: member.pauseError })}
          </p>
        ) : null}
        {member.resumeError !== null ? (
          <p className="text-xs text-destructive-foreground">
            {gt("续跑失败：{reason}", { reason: member.resumeError })}
          </p>
        ) : null}
      </div>
      {providerNative ? null : (
        <Button
          size="micro"
          variant="outline"
          disabled={!member.canResume || props.busy || member.childThreadId === null}
          onClick={props.onResume}
        >
          <PlayIcon className="size-3" />
          {gt("续跑")}
        </Button>
      )}
    </li>
  );
}
