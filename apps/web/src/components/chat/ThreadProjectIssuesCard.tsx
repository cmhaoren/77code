import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { issueEntryKey } from "@t3tools/client-runtime/state/issues";
import {
  threadIssueKeyOf,
  type EnvironmentId,
  type IssueListEntry,
  type IssueListState,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  Link2Icon,
  MessageSquareIcon,
  PlusIcon,
} from "lucide-react";
import { useState, type MouseEventHandler } from "react";

import { useComposerDraftStore, type ComposerThreadTarget } from "~/composerDraftStore";
import { useProjects, useQuietThreadShell, useServerConfigs } from "~/state/entities";
import { useIssueList } from "~/state/issues";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { cn } from "~/lib/utils";
import { IssueStateGlyph } from "../issue/issuePresentation";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { RefreshIcon } from "../ui/refresh-icon";
import { ScrollArea } from "../ui/scroll-area";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  appendIssueLinkToPrompt,
  buildProjectIssuesHideProjects,
  buildThreadIssueListTargets,
  buildThreadProjectIssueView,
  filterThreadProjectIssueEntries,
  resolveEffectiveScopeSelection,
  resolveThreadIssueProjectIds,
  type ThreadIssueScopeOption,
} from "./ThreadProjectIssuesCard.logic";

const THREAD_PROJECT_ISSUES_LIMIT = 30;
const SCOPE_PREFERENCE_STORAGE_KEY = "t3code:thread-project-issues-scope:v1";

function readSavedScopeSelections(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(SCOPE_PREFERENCE_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function writeSavedScopeSelections(next: Record<string, string>): void {
  try {
    window.localStorage.setItem(SCOPE_PREFERENCE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

function stateLabel(state: IssueListState, gt: ReturnType<typeof useGT>): string {
  switch (state) {
    case "open":
      return gt("Open", { $context: "issue state" });
    case "closed":
      return gt("Closed", { $context: "issue state" });
    case "all":
      return gt("All", { $context: "issue filter" });
  }
}

function scopeOptionLabel(option: ThreadIssueScopeOption, gt: ReturnType<typeof useGT>): string {
  switch (option.role) {
    case "origin":
      return gt("Own repo", { $context: "project issues repository filter" });
    case "upstream":
      return gt("Upstream", { $context: "project issues repository filter" });
    case "other":
      return option.shortName;
  }
}

export function ThreadProjectIssuesCard({
  environmentId,
  projectId,
  threadRef,
  composerDraftTarget,
  onComposerFocusRequest,
  layout,
  onContextMenu,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly onComposerFocusRequest?: (() => void) | undefined;
  readonly layout: "card" | "section";
  readonly onContextMenu?: MouseEventHandler<HTMLDivElement> | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const [stateFilter, setStateFilter] = useState<IssueListState>("open");
  const [scopeOverrides, setScopeOverrides] =
    useState<Record<string, string>>(readSavedScopeSelections);

  const allProjects = useProjects();
  const serverConfig = useServerConfigs().get(environmentId);
  const thread = useQuietThreadShell(threadRef);
  const activeSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, threadRef),
  );

  const issuesSupported = serverConfig?.environment.capabilities.issues === true;
  const project =
    allProjects.find(
      (candidate) => candidate.environmentId === environmentId && candidate.id === projectId,
    ) ?? null;
  const isScratch =
    project !== null &&
    serverConfig !== undefined &&
    isScratchProject(project, serverConfig.scratchWorkspaceRoot);

  const projectIds =
    issuesSupported && project !== null && !isScratch
      ? resolveThreadIssueProjectIds(project, allProjects)
      : [];
  const includedProjectIdSet = new Set(projectIds);
  const includedProjects = allProjects.filter(
    (candidate) =>
      candidate.environmentId === environmentId && includedProjectIdSet.has(candidate.id),
  );
  const targets = buildThreadIssueListTargets({
    environmentId,
    projectIds,
    state: stateFilter,
    limit: THREAD_PROJECT_ISSUES_LIMIT,
  });
  const issues = useIssueList(targets);

  if (!issuesSupported || project === null || isScratch || projectIds.length === 0) {
    return null;
  }

  const view = buildThreadProjectIssueView({
    answers: issues.answers,
    linkedIssues: thread?.issues ?? [],
    projects: includedProjects,
  });

  // Hide the card completely for projects with no connected issue tracker (e.g. local-only folders).
  if (
    !issues.isPending &&
    issues.error === null &&
    view.trackers.length === 0 &&
    view.errors.length === 0 &&
    view.entries.length === 0
  ) {
    return null;
  }

  // Avoid flashing an empty skeleton while first checking whether a plain folder has a tracker.
  if (
    issues.isPending &&
    issues.answers.length === 0 &&
    project.repositoryIdentity == null &&
    projectIds.length === 1
  ) {
    return null;
  }

  const projectStorageKey = `${environmentId}:${projectId}`;
  const effectiveScope = resolveEffectiveScopeSelection(
    scopeOverrides[projectStorageKey] ?? null,
    view.scopeOptions,
    view.defaultScope,
  );
  const filteredEntries = filterThreadProjectIssueEntries(view.entries, effectiveScope);
  const showRowScope = effectiveScope === "all" && view.showScope;

  const handleSelectScope = (nextScope: string) => {
    setScopeOverrides((previous) => {
      if (previous[projectStorageKey] === nextScope) return previous;
      const updated = { ...previous, [projectStorageKey]: nextScope };
      writeSavedScopeSelections(updated);
      return updated;
    });
  };

  const handleAddIssueToComposer = (entry: IssueListEntry) => {
    const store = useComposerDraftStore.getState();
    const currentPrompt = store.getComposerDraft(composerDraftTarget)?.prompt ?? "";
    const nextPrompt = appendIssueLinkToPrompt(currentPrompt, entry);
    if (nextPrompt !== currentPrompt) {
      store.setPrompt(composerDraftTarget, nextPrompt);
    }
    if (layout === "card") {
      onComposerFocusRequest?.();
    }
  };

  const handleOpenIssue = (entry: IssueListEntry, openExternal: boolean) => {
    if (openExternal) {
      window.open(entry.url, "_blank", "noopener,noreferrer");
      return;
    }
    useRightPanelStore.getState().openIssue(threadRef, {
      projectId: entry.projectId,
      tracker: entry.tracker,
      host: entry.host,
      scope: entry.scope,
      key: entry.key,
      url: entry.url,
    });
  };

  const handleOpenIssuesPage = () => {
    const hideProjects = buildProjectIssuesHideProjects({
      environmentId,
      includedProjectIds: projectIds,
      allProjects,
    });
    void navigate({
      to: "/issues",
      search: {
        ...readIssueListPreferences(),
        status: stateFilter,
        hideProjects,
        host: undefined,
        q: undefined,
        label: undefined,
        assignee: undefined,
      },
    });
  };

  const selectedScopeOption =
    effectiveScope === "all"
      ? null
      : (view.scopeOptions.find((option) => option.id === effectiveScope) ?? null);

  const scopeSwitcher =
    view.scopeOptions.length > 1 ? (
      <div className="shrink-0 px-2.5 pb-1.5">
        {view.scopeOptions.length <= 2 ? (
          <div
            role="tablist"
            aria-label={gt("Filter project issues by repository")}
            className="grid grid-cols-3 gap-0.5 rounded-lg bg-foreground/[0.045] p-0.5 dark:bg-white/[0.06]"
          >
            {view.scopeOptions.map((option) => {
              const selected = effectiveScope === option.id;
              return (
                <Tooltip key={option.id}>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        onClick={() => handleSelectScope(option.id)}
                        className={cn(
                          "flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-2xs font-medium transition-colors",
                          selected
                            ? "bg-background text-foreground shadow-xs dark:bg-white/[0.12]"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      />
                    }
                  >
                    <span className="truncate">{scopeOptionLabel(option, gt)}</span>
                    <span className="shrink-0 text-3xs opacity-70 tabular-nums">
                      {option.count}
                    </span>
                  </TooltipTrigger>
                  <TooltipPopup>{option.scope}</TooltipPopup>
                </Tooltip>
              );
            })}
            <button
              type="button"
              role="tab"
              aria-selected={effectiveScope === "all"}
              onClick={() => handleSelectScope("all")}
              className={cn(
                "flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-2xs font-medium transition-colors",
                effectiveScope === "all"
                  ? "bg-background text-foreground shadow-xs dark:bg-white/[0.12]"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="truncate">{gt("All", { $context: "issue filter" })}</span>
              <span className="shrink-0 text-3xs opacity-70 tabular-nums">
                {view.entries.length}
              </span>
            </button>
          </div>
        ) : (
          <Menu>
            <MenuTrigger
              render={
                <ThreadDetailsControl
                  size="xs"
                  variant="ghost"
                  part="meta"
                  panel
                  className="w-full justify-between"
                  aria-label={gt("Filter project issues by repository")}
                />
              }
            >
              <span className="truncate">
                {selectedScopeOption
                  ? `${scopeOptionLabel(selectedScopeOption, gt)} · ${selectedScopeOption.scope}`
                  : gt("All repositories")}
              </span>
              <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
            </MenuTrigger>
            <MenuPopup align="start" side="bottom">
              <MenuRadioGroup value={effectiveScope} onValueChange={handleSelectScope}>
                <MenuRadioItem value="all">
                  {gt("All repositories")} ({view.entries.length})
                </MenuRadioItem>
                {view.scopeOptions.map((option) => (
                  <MenuRadioItem key={option.id} value={option.id}>
                    {option.role === "other"
                      ? `${option.scope} (${option.count})`
                      : `${scopeOptionLabel(option, gt)} · ${option.scope} (${option.count})`}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuPopup>
          </Menu>
        )}
      </div>
    ) : null;

  const header = (
    <div className="flex min-h-9 shrink-0 items-center justify-between gap-1.5 px-3 pt-1.5 pb-1">
      <div className="flex min-w-0 items-center gap-1.5">
        <h3 className="truncate text-2xs font-medium text-muted-foreground select-none">
          <T>Project issues</T>
        </h3>
        {filteredEntries.length > 0 ? (
          <span className="rounded-full bg-foreground/[0.06] px-1.5 py-0.5 text-3xs leading-none font-medium text-muted-foreground tabular-nums dark:bg-white/[0.08]">
            {filteredEntries.length}
          </span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Menu>
          <MenuTrigger
            render={
              <ThreadDetailsControl
                size="xs"
                variant="ghost"
                part="meta"
                panel
                aria-label={gt("Filter project issues by state")}
              />
            }
          >
            <span>{stateLabel(stateFilter, gt)}</span>
          </MenuTrigger>
          <MenuPopup align="end" side="bottom">
            <MenuRadioGroup
              value={stateFilter}
              onValueChange={(value) => {
                if (value === "open" || value === "closed" || value === "all") {
                  setStateFilter(value);
                }
              }}
            >
              <MenuRadioItem value="open">{stateLabel("open", gt)}</MenuRadioItem>
              <MenuRadioItem value="closed">{stateLabel("closed", gt)}</MenuRadioItem>
              <MenuRadioItem value="all">{stateLabel("all", gt)}</MenuRadioItem>
            </MenuRadioGroup>
          </MenuPopup>
        </Menu>
        <Tooltip>
          <TooltipTrigger
            render={
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                panel
                aria-label={gt("Refresh project issues")}
                disabled={issues.isPending}
                onClick={() => issues.refresh()}
              />
            }
          >
            <RefreshIcon refreshing={issues.isPending} className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup>{gt("Refresh")}</TooltipPopup>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                panel
                aria-label={gt("Open project issues page")}
                onClick={handleOpenIssuesPage}
              />
            }
          >
            <ArrowUpRightIcon aria-hidden className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup>{gt("Open in Issues")}</TooltipPopup>
        </Tooltip>
      </div>
    </div>
  );

  const listContent = (
    <div className="flex flex-col gap-0.5 px-2 pb-2">
      {issues.isPending && view.entries.length === 0 ? (
        <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
          <Spinner className="size-3.5" />
          <span>
            <T>Loading issues…</T>
          </span>
        </div>
      ) : null}

      {!issues.isPending && issues.error !== null && view.entries.length === 0 ? (
        <div className="flex flex-col gap-1.5 px-2 py-2 text-xs text-muted-foreground">
          <span className="line-clamp-2 text-destructive/90">{issues.error}</span>
          <button
            type="button"
            onClick={() => issues.retry()}
            className="w-fit text-2xs font-medium text-foreground/80 underline underline-offset-2 hover:text-foreground"
          >
            <T>Retry</T>
          </button>
        </div>
      ) : null}

      {!issues.isPending &&
      issues.error === null &&
      view.entries.length === 0 &&
      view.unconfiguredTracker !== null &&
      !view.hasConfiguredTracker ? (
        <div className="flex flex-col gap-1 px-2 py-2 text-xs text-muted-foreground">
          <span>
            {view.unconfiguredTracker.detail ?? (
              <T>
                Connect <Var>{view.unconfiguredTracker.host}</Var> to view project issues.
              </T>
            )}
          </span>
        </div>
      ) : null}

      {!issues.isPending &&
      issues.error === null &&
      filteredEntries.length === 0 &&
      (view.hasConfiguredTracker || view.errors.length > 0) ? (
        <div className="px-2 py-2.5 text-xs text-muted-foreground">
          {view.entries.length === 0 && view.errors[0]?.message ? (
            view.errors[0].message
          ) : stateFilter === "open" ? (
            <T>No open issues</T>
          ) : stateFilter === "closed" ? (
            <T>No closed issues</T>
          ) : (
            <T>No issues</T>
          )}
        </div>
      ) : null}

      {filteredEntries.map((entry) => {
        const isActive =
          activeSurface?.kind === "issue" &&
          activeSurface.projectId === entry.projectId &&
          activeSurface.scope.toLowerCase() === entry.scope.toLowerCase() &&
          activeSurface.key === entry.key;
        const isLinked = view.linkedIssueKeys.has(threadIssueKeyOf(entry));
        const relativeUpdated = formatRelativeTimeLabel(entry.updatedAt, undefined, m);

        return (
          <div
            key={issueEntryKey(entry)}
            className={cn(
              "group/issue-item flex w-full min-w-0 items-start rounded-lg transition-colors",
              isActive
                ? "bg-black/[0.06] text-foreground dark:bg-white/[0.11]"
                : "text-foreground/85 hover:bg-black/[0.035] dark:hover:bg-white/[0.08]",
            )}
          >
            <button
              type="button"
              aria-current={isActive ? "true" : undefined}
              onClick={(event) => handleOpenIssue(entry, event.metaKey || event.ctrlKey)}
              className="flex min-w-0 flex-1 items-start gap-2 py-1.5 pr-1 pl-2 text-left"
            >
              <IssueStateGlyph state={entry.state} className="mt-0.5 size-3.5" />
              <div className="min-w-0 flex-1">
                <div className="line-clamp-2 text-xs leading-snug font-medium text-foreground/90">
                  {entry.title}
                </div>
                <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
                  <span className="shrink-0 font-mono text-3xs">{entry.displayKey}</span>
                  {showRowScope ? (
                    <>
                      <span aria-hidden>·</span>
                      <span className="truncate">{entry.scope}</span>
                    </>
                  ) : null}
                  <span aria-hidden>·</span>
                  <span className="shrink-0 tabular-nums">{relativeUpdated}</span>
                  {entry.commentCount > 0 ? (
                    <span className="inline-flex shrink-0 items-center gap-0.5 tabular-nums">
                      <MessageSquareIcon aria-hidden className="size-2.5" />
                      {entry.commentCount}
                    </span>
                  ) : null}
                  {isLinked ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={<span className="inline-flex shrink-0 text-primary" />}
                      >
                        <Link2Icon aria-hidden className="size-3" />
                      </TooltipTrigger>
                      <TooltipPopup>{gt("Linked to this thread")}</TooltipPopup>
                    </Tooltip>
                  ) : null}
                </div>
              </div>
            </button>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt("Add {key} to chat", { key: entry.displayKey })}
                    onClick={() => handleAddIssueToComposer(entry)}
                    className="mt-1 mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-black/[0.06] hover:text-foreground dark:hover:bg-white/[0.12]"
                  />
                }
              >
                <PlusIcon aria-hidden className="size-3.5" />
              </TooltipTrigger>
              <TooltipPopup>{gt("Add to chat")}</TooltipPopup>
            </Tooltip>
          </div>
        );
      })}
    </div>
  );

  if (layout === "section") {
    return (
      <section
        aria-label={gt("Project issues")}
        data-thread-project-issues-panel
        className="border-t border-border/65 pt-1"
      >
        {header}
        {scopeSwitcher}
        <div className="max-h-64 overflow-y-auto">{listContent}</div>
      </section>
    );
  }

  return (
    <div
      data-thread-project-issues-card
      onContextMenu={onContextMenu}
      className="dropdown-glass isolate contain-paint flex min-h-0 flex-col overflow-hidden rounded-2xl"
    >
      {header}
      {scopeSwitcher}
      <ScrollArea scrollFade className="min-h-0">
        {listContent}
      </ScrollArea>
    </div>
  );
}
