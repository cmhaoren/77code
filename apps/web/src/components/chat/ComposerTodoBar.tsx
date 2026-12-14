import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { useGT } from "gt-react";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleDotIcon,
  CircleIcon,
  ListTodoIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useQuietThreadProjection } from "../../state/entities";
import { ComposerBanner } from "./ComposerBanner";
import { selectActiveComposerTodoBar } from "./composerTodoBar.logic";

export interface ComposerTodoBarProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly activeThread: EnvironmentThreadShell | null;
  readonly isWorking: boolean;
  readonly hasPendingInteraction: boolean;
  readonly fillWidth?: boolean;
}

/**
 * Compact todo progress dock pinned just outside the top-left of the composer surface.
 * Keeps the active turn's task checklist visible even when long tool/thinking streams scroll past.
 */
export function ComposerTodoBar(props: ComposerTodoBarProps) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [dismissedSignature, setDismissedSignature] = useState<string | null>(null);

  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const projection = useQuietThreadProjection(threadRef);
  const isWorking = props.isWorking || threadRuntimeIsActive(props.activeThread?.runtime);

  const selection = projection
    ? selectActiveComposerTodoBar({
        plans: projection.projection.plans,
        runs: projection.projection.runs,
        activeRunId: props.activeThread?.runtime?.activeRunId ?? null,
        isWorking,
        hasPendingInteraction: props.hasPendingInteraction,
      })
    : null;

  if (selection === null || dismissedSignature === selection.signature) {
    return null;
  }

  const canDismiss = !isWorking && !props.hasPendingInteraction;
  const summaryLabel = selection.currentStep
    ? gt("Tasks {done}/{total} · {current}", {
        done: selection.completedCount,
        total: selection.totalCount,
        current: selection.currentStep.text,
      })
    : gt("Tasks {done}/{total}", {
        done: selection.completedCount,
        total: selection.totalCount,
      });
  const toggleLabel = expanded ? gt("Collapse plan") : gt("Expand plan");
  const hasRunningStep = selection.steps.some((step) => step.status === "running");

  return (
    <ComposerBanner.Attachment
      data-composer-todo-bar="true"
      className="transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none"
    >
      <ComposerBanner.Root
        density="comfortable"
        width={expanded || props.fillWidth ? "fill" : "content"}
        variant="default"
        data-chat-composer-collapsed-controls="true"
      >
        <ComposerBanner.Row className="gap-x-0.5">
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={`${summaryLabel} (${toggleLabel})`}
            onClick={() => setExpanded((current) => !current)}
            className={cn(
              canDismiss ? "col-span-2" : "col-span-3",
              "flex h-(--composer-banner-icon-column) min-w-0 items-center gap-1.5 rounded-xl px-2 text-start text-xs/4",
              "cursor-pointer text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground",
              "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
            )}
          >
            <ListTodoIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0",
                isWorking && hasRunningStep ? "text-primary" : "text-muted-foreground",
              )}
            />
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium text-foreground tabular-nums">
                {gt("Tasks {done}/{total}", {
                  done: selection.completedCount,
                  total: selection.totalCount,
                })}
              </span>
              {selection.currentStep ? (
                <>
                  <ComposerBanner.Separator />
                  <span className="text-muted-foreground">{selection.currentStep.text}</span>
                </>
              ) : null}
            </span>
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground/80 transition-transform duration-150",
                !expanded && "rotate-180",
              )}
            />
          </button>
          {canDismiss ? (
            <ComposerBanner.Actions className="pe-0.5">
              <ComposerBanner.Dismiss
                aria-label={gt("Dismiss")}
                onClick={() => {
                  setExpanded(false);
                  setDismissedSignature(selection.signature);
                }}
              />
            </ComposerBanner.Actions>
          ) : null}
        </ComposerBanner.Row>

        {expanded ? (
          <ComposerBanner.Children className="mt-1 border-t border-border/50 pt-1">
            <ComposerBanner.Scroll className="max-h-52">
              <ul className="grid gap-1 px-2 pb-1">
                {selection.steps.map((step) => (
                  <li key={step.id} className="flex min-w-0 items-start gap-2 py-0.5 text-xs/4.5">
                    {step.status === "completed" ? (
                      <CheckCircle2Icon
                        aria-hidden
                        className="mt-0.5 size-3.5 shrink-0 text-success"
                      />
                    ) : step.status === "running" ? (
                      <CircleDotIcon
                        aria-hidden
                        className="mt-0.5 size-3.5 shrink-0 text-primary"
                      />
                    ) : (
                      <CircleIcon
                        aria-hidden
                        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/50"
                      />
                    )}
                    <span
                      className={cn(
                        "min-w-0 wrap-break-word",
                        step.status === "completed"
                          ? "text-muted-foreground/75 line-through"
                          : step.status === "running"
                            ? "font-medium text-foreground"
                            : "text-muted-foreground",
                      )}
                    >
                      {step.text}
                    </span>
                  </li>
                ))}
              </ul>
            </ComposerBanner.Scroll>
          </ComposerBanner.Children>
        ) : null}
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
