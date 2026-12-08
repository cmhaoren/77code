import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { IssueListTarget } from "@t3tools/client-runtime/state/issues";
import {
  ISSUE_LIST_MAX_EXCLUDED_PROJECTS,
  threadIssueKeyOf,
  type EnvironmentId,
  type IssueListEntry,
  type IssueListProjectError,
  type IssueListResult,
  type IssueListState,
  type IssueTrackerSummary,
  type ProjectId,
  type ThreadIssueKey,
} from "@t3tools/contracts";

function normalizeWorkspacePath(value: string): string {
  const slashed = value.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  return /^[A-Za-z]:\//u.test(slashed) ? slashed.toLowerCase() : slashed;
}

/**
 * Resolves the project IDs whose issues belong to this thread's project.
 * A plain parent workspace (no repository identity of its own) inherits registered
 * sub-projects matching its tracked folders so parent-folder threads still surface
 * issues from tracked child repos (e.g. `workspace` -> `demo-app`).
 */
export function resolveThreadIssueProjectIds(
  project: Pick<
    EnvironmentProject,
    "id" | "environmentId" | "workspaceRoot" | "repositoryIdentity" | "trackedFolders"
  > | null,
  environmentProjects: ReadonlyArray<
    Pick<EnvironmentProject, "id" | "environmentId" | "workspaceRoot" | "repositoryIdentity">
  >,
): ReadonlyArray<ProjectId> {
  if (project === null) return [];
  const ids: ProjectId[] = [project.id];
  if (project.repositoryIdentity != null || (project.trackedFolders?.length ?? 0) === 0) {
    return ids;
  }

  const trackedPaths = new Set(
    (project.trackedFolders ?? []).map((folder) => normalizeWorkspacePath(folder.path)),
  );
  const seen = new Set<ProjectId>(ids);
  for (const candidate of environmentProjects) {
    if (candidate.environmentId !== project.environmentId) continue;
    if (seen.has(candidate.id) || candidate.repositoryIdentity == null) continue;
    if (!trackedPaths.has(normalizeWorkspacePath(candidate.workspaceRoot))) continue;
    seen.add(candidate.id);
    ids.push(candidate.id);
  }
  return ids;
}

export function buildThreadIssueListTargets(input: {
  readonly environmentId: EnvironmentId;
  readonly projectIds: ReadonlyArray<ProjectId>;
  readonly state: IssueListState;
  readonly limit?: number;
}): ReadonlyArray<IssueListTarget> {
  const limit = input.limit ?? 30;
  return input.projectIds.map((projectId) => ({
    environmentId: input.environmentId,
    input: {
      state: input.state,
      projectId,
      limit,
      sort: "updated",
    },
  }));
}

export type ThreadIssueScopeRole = "origin" | "upstream" | "other";

export interface ThreadIssueScopeOption {
  /** Normalized lowercase scope key used for filtering and persistence. */
  readonly id: string;
  /** Display scope as reported by the tracker (e.g. `cmhaoren/77code`). */
  readonly scope: string;
  /** Compact repo/team suffix when shown in narrow UI (e.g. `77code`). */
  readonly shortName: string;
  readonly role: ThreadIssueScopeRole;
  readonly count: number;
}

export interface ThreadProjectIssueView {
  readonly entries: ReadonlyArray<IssueListEntry>;
  readonly trackers: ReadonlyArray<IssueTrackerSummary>;
  readonly errors: ReadonlyArray<IssueListProjectError>;
  readonly hasConfiguredTracker: boolean;
  readonly unconfiguredTracker: IssueTrackerSummary | null;
  readonly showScope: boolean;
  readonly linkedIssueKeys: ReadonlySet<string>;
  readonly scopeOptions: ReadonlyArray<ThreadIssueScopeOption>;
  readonly defaultScope: string;
}

function scopeFromCanonicalKey(canonicalKey: string): string {
  const parts = canonicalKey.split("/");
  return parts.length > 1 ? parts.slice(1).join("/") : canonicalKey;
}

function shortScopeName(scope: string): string {
  const trimmed = scope.trim();
  const slashIndex = trimmed.lastIndexOf("/");
  return slashIndex >= 0 && slashIndex < trimmed.length - 1
    ? trimmed.slice(slashIndex + 1)
    : trimmed;
}

const SCOPE_ROLE_ORDER: Record<ThreadIssueScopeRole, number> = {
  origin: 0,
  upstream: 1,
  other: 2,
};

export function buildThreadProjectIssueView(input: {
  readonly answers: ReadonlyArray<readonly [EnvironmentId, IssueListResult]>;
  readonly linkedIssues: ReadonlyArray<ThreadIssueKey>;
  readonly projects?: ReadonlyArray<Pick<EnvironmentProject, "repositoryIdentity">>;
}): ThreadProjectIssueView {
  const trackersByKey = new Map<string, IssueTrackerSummary>();
  const entriesByUrl = new Map<string, IssueListEntry>();
  const errors: IssueListProjectError[] = [];
  const scopeDisplayById = new Map<string, string>();

  for (const [, answer] of input.answers) {
    for (const tracker of answer.trackers) {
      const key = `${tracker.tracker}\u0000${tracker.host.toLowerCase()}`;
      const existing = trackersByKey.get(key);
      if (!existing || (!existing.configured && tracker.configured)) {
        trackersByKey.set(key, tracker);
      }
    }
    for (const covered of answer.scopes ?? []) {
      const id = covered.scope.trim().toLowerCase();
      if (id && !scopeDisplayById.has(id)) {
        scopeDisplayById.set(id, covered.scope.trim());
      }
    }
    for (const entry of answer.entries) {
      const id = entry.scope.trim().toLowerCase();
      if (id && !scopeDisplayById.has(id)) {
        scopeDisplayById.set(id, entry.scope.trim());
      }
      if (!entriesByUrl.has(entry.url)) {
        entriesByUrl.set(entry.url, entry);
      }
    }
    errors.push(...answer.errors);
  }

  const entries = [...entriesByUrl.values()].toSorted(
    (left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt),
  );
  const trackers = [...trackersByKey.values()];
  const linkedIssueKeys = new Set(input.linkedIssues.map((link) => threadIssueKeyOf(link)));

  const roleByScopeId = new Map<string, ThreadIssueScopeRole>();
  for (const project of input.projects ?? []) {
    const identity = project.repositoryIdentity;
    if (!identity?.origin) continue;
    const originScope = (
      identity.origin.displayName ?? scopeFromCanonicalKey(identity.origin.canonicalKey)
    )
      .trim()
      .toLowerCase();
    const primaryScope = (identity.displayName ?? scopeFromCanonicalKey(identity.canonicalKey))
      .trim()
      .toLowerCase();
    if (originScope && primaryScope && originScope !== primaryScope) {
      roleByScopeId.set(originScope, "origin");
      roleByScopeId.set(primaryScope, "upstream");
    }
  }

  const countByScopeId = new Map<string, number>();
  for (const entry of entries) {
    const id = entry.scope.trim().toLowerCase();
    countByScopeId.set(id, (countByScopeId.get(id) ?? 0) + 1);
  }

  const scopeOptions: ThreadIssueScopeOption[] = [...scopeDisplayById.entries()]
    .map(([id, scope]) => ({
      id,
      scope,
      shortName: shortScopeName(scope),
      role: roleByScopeId.get(id) ?? "other",
      count: countByScopeId.get(id) ?? 0,
    }))
    .toSorted((left, right) => {
      const roleDiff = SCOPE_ROLE_ORDER[left.role] - SCOPE_ROLE_ORDER[right.role];
      return roleDiff !== 0 ? roleDiff : left.scope.localeCompare(right.scope);
    });

  const originOption = scopeOptions.find((option) => option.role === "origin");
  const hasUpstreamOption = scopeOptions.some((option) => option.role === "upstream");
  const defaultScope = originOption && hasUpstreamOption ? originOption.id : "all";

  return {
    entries,
    trackers,
    errors,
    hasConfiguredTracker: trackers.some((tracker) => tracker.configured),
    unconfiguredTracker: trackers.find((tracker) => !tracker.configured) ?? null,
    showScope: scopeOptions.length > 1,
    linkedIssueKeys,
    scopeOptions,
    defaultScope,
  };
}

export function resolveEffectiveScopeSelection(
  selectedScope: string | null,
  scopeOptions: ReadonlyArray<ThreadIssueScopeOption>,
  defaultScope: string,
): string {
  if (scopeOptions.length <= 1) return "all";
  if (selectedScope === "all") return "all";
  if (selectedScope !== null && scopeOptions.some((option) => option.id === selectedScope)) {
    return selectedScope;
  }
  return defaultScope;
}

export function filterThreadProjectIssueEntries(
  entries: ReadonlyArray<IssueListEntry>,
  effectiveScope: string,
): ReadonlyArray<IssueListEntry> {
  if (effectiveScope === "all") return entries;
  return entries.filter((entry) => entry.scope.trim().toLowerCase() === effectiveScope);
}

/**
 * Appends a bare markdown ID link (`[#7](url) `) to the composer prompt without extra prose,
 * skipping duplicates when the same issue URL is already in the draft.
 */
export function appendIssueLinkToPrompt(
  prompt: string,
  entry: Pick<IssueListEntry, "displayKey" | "url">,
): string {
  const url = entry.url.trim();
  const displayKey = entry.displayKey.trim();
  if (!url || !displayKey) return prompt;
  if (prompt.includes(url)) return prompt;
  const token = `[${displayKey}](${url})`;
  if (prompt.length === 0) return `${token} `;
  return /\s$/u.test(prompt) ? `${prompt}${token} ` : `${prompt} ${token} `;
}

/**
 * Builds the `hideProjects` search parameter for `/issues` so clicking "Open in Issues page"
 * lands directly on a view filtered to the current thread's project(s).
 */
export function buildProjectIssuesHideProjects(input: {
  readonly environmentId: EnvironmentId;
  readonly includedProjectIds: ReadonlyArray<ProjectId>;
  readonly allProjects: ReadonlyArray<Pick<EnvironmentProject, "id" | "environmentId">>;
}): ReadonlyArray<readonly [EnvironmentId, ProjectId]> | undefined {
  const included = new Set(input.includedProjectIds);
  const hidden: Array<readonly [EnvironmentId, ProjectId]> = [];
  for (const project of input.allProjects) {
    if (project.environmentId === input.environmentId && included.has(project.id)) continue;
    hidden.push([project.environmentId, project.id] as const);
    if (hidden.length >= ISSUE_LIST_MAX_EXCLUDED_PROJECTS) break;
  }
  return hidden.length > 0 ? hidden : undefined;
}
