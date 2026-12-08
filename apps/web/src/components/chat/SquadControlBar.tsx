import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { useGT } from "gt-react";
import { PauseIcon, PlayIcon, UsersIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useSquadPausedRecord } from "../../squadControlStore";
import { useQuietThreadProjection } from "../../state/entities";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerBanner } from "./ComposerBanner";
import { useSquadControlActions } from "./SquadControlDialog";
import {
  buildSquadMembers,
  selectPauseTargets,
  selectResumableMembers,
} from "./squadControl.logic";

export interface SquadControlBarProps {
  readonly environmentId: EnvironmentId;
  readonly parentThreadId: ThreadId;
  readonly activeThread: EnvironmentThreadShell | null;
  readonly onOpenDialog: () => void;
}

/** A tiny top-right shoulder tab on the composer for pausing, resuming and opening the squad panel. */
export function SquadControlBar(props: SquadControlBarProps) {
  const gt = useGT();
  const threadRef = scopeThreadRef(props.environmentId, props.parentThreadId);
  const threadKey = scopedThreadKey(threadRef);
  const projection = useQuietThreadProjection(threadRef);
  const ready = projection !== null;
  const subagents = projection?.projection.subagents ?? [];
  const pausedRecord = useSquadPausedRecord(threadKey);
  const members = buildSquadMembers({ subagents, pausedRecord });
  const actions = useSquadControlActions({
    environmentId: props.environmentId,
    parentThreadId: props.parentThreadId,
    activeThread: props.activeThread,
    threadKey,
    pausedRecord,
    ready,
  });

  if (subagents.length === 0 && pausedRecord === null) return null;

  const workingCount = members.filter((member) => member.displayState === "working").length;
  const pauseTargets = selectPauseTargets({
    parentThreadId: props.parentThreadId,
    parentIsActive: threadRuntimeIsActive(props.activeThread?.runtime),
    members,
  });
  const canPause = pauseTargets.parentThreadId !== null || pauseTargets.childThreadIds.length > 0;
  const resumableMembers = selectResumableMembers(members);
  const paused = pausedRecord !== null;
  const failedCount =
    Object.keys(pausedRecord?.failedPauseByChildId ?? {}).length +
    Object.keys(pausedRecord?.failedResumeByChildId ?? {}).length;

  const handleResumeClick = () => {
    if (resumableMembers.length > 0) {
      void actions.resume(members);
      return;
    }
    if (!threadRuntimeIsActive(props.activeThread?.runtime)) {
      void actions.resumeCommander({ clearPaused: true });
      return;
    }
    void actions.resume(members);
  };

  const compactLabel = paused
    ? gt("团队已暂停")
    : workingCount > 0
      ? gt("团队 {working}/{total}", { working: workingCount, total: members.length })
      : gt("团队 {total}", { total: members.length });

  const tooltip = paused
    ? gt("团队已暂停 · 点击打开操控面板热换模型或续跑")
    : workingCount > 0
      ? gt("团队运行中 {working}/{total} · 点击打开操控面板", {
          working: workingCount,
          total: members.length,
        })
      : gt("团队就绪 · 点击打开操控面板热换模型");

  return (
    <ComposerBanner.Root
      density="comfortable"
      width="content"
      variant={failedCount > 0 ? "error" : paused ? "warning" : "default"}
      data-composer-shoulder-tab
      data-squad-control-bar="true"
    >
      <ComposerBanner.Row className="gap-x-0.5">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={tooltip}
                onClick={props.onOpenDialog}
                className={cn(
                  "col-span-2 flex h-(--composer-banner-icon-column) items-center gap-1.5 rounded-xl px-2 text-2xs font-medium transition-colors",
                  "cursor-pointer hover:bg-foreground/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                  paused
                    ? "text-warning-foreground"
                    : failedCount > 0
                      ? "text-destructive-foreground"
                      : "text-muted-foreground hover:text-foreground",
                )}
              />
            }
          >
            <UsersIcon aria-hidden className="size-3 shrink-0" />
            <span className="whitespace-nowrap tabular-nums">{compactLabel}</span>
            {failedCount > 0 ? (
              <span className="rounded bg-destructive/15 px-1 text-3xs font-semibold tabular-nums text-destructive-foreground">
                {failedCount}
              </span>
            ) : null}
          </TooltipTrigger>
          <TooltipPopup side="top">{tooltip}</TooltipPopup>
        </Tooltip>
        {paused || canPause ? (
          <ComposerBanner.Actions className="pe-0.5">
            {paused ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt("恢复团队")}
                      disabled={actions.busy !== null || !ready}
                      onClick={handleResumeClick}
                      className="size-5.5"
                    />
                  }
                >
                  <PlayIcon className="size-3 text-warning-foreground" />
                </TooltipTrigger>
                <TooltipPopup side="top">{gt("恢复团队")}</TooltipPopup>
              </Tooltip>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt("暂停团队")}
                      disabled={actions.busy !== null || !ready}
                      onClick={() => void actions.pause(members)}
                      className="size-5.5"
                    />
                  }
                >
                  <PauseIcon className="size-3" />
                </TooltipTrigger>
                <TooltipPopup side="top">{gt("暂停团队")}</TooltipPopup>
              </Tooltip>
            )}
          </ComposerBanner.Actions>
        ) : null}
      </ComposerBanner.Row>
    </ComposerBanner.Root>
  );
}
