import {
  createIssueEnvironmentAtoms,
  createMergedIssueCandidatesAtoms,
  createMergedIssueListAtoms,
  type IssueCandidatesTarget,
  type IssueListTarget,
  type MergedIssueList,
} from "@t3tools/client-runtime/state/issues";
import { useAtomValue } from "@effect/atom-react";
import { selectEnvironmentQueryData } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, IssueState, ThreadIssueLink } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useServerConfigs } from "./entities";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "./query";

export type { IssueListTarget };

export const issueEnvironment = createIssueEnvironmentAtoms(connectionAtomRuntime);

const linkedIssueRef = ({ projectId, tracker, host, scope, key }: ThreadIssueLink) => ({
  projectId,
  tracker,
  host,
  scope,
  key,
});

export function useLinkedIssueDetail(
  environmentId: EnvironmentId,
  link: ThreadIssueLink | undefined,
  mountScope?: "sidebar" | "thread-details" | "linked-items" | "sidebar-tooltip",
) {
  const configs = useServerConfigs();
  return useEnvironmentQuery(
    link && configs.get(environmentId)?.environment.capabilities.issues === true
      ? issueEnvironment.detail({ environmentId, input: linkedIssueRef(link) }, mountScope)
      : null,
  ).data;
}

export interface SidebarLinkedIssueSummary {
  readonly state: IssueState | null;
  readonly visibleLinks: ReadonlyArray<ThreadIssueLink>;
}

/**
 * Keeps only open (or not-yet-resolved) linked issues for sidebar badges so closed issues
 * do not inflate the count or leave a stale badge once every linked issue is closed.
 */
export function summarizeSidebarLinkedIssues(
  links: ReadonlyArray<ThreadIssueLink>,
  states: ReadonlyArray<IssueState | undefined>,
): SidebarLinkedIssueSummary {
  const visibleLinks: ThreadIssueLink[] = [];
  let openState: IssueState | null = null;
  for (let index = 0; index < links.length; index += 1) {
    const link = links[index]!;
    const state = states[index];
    if (state === undefined) {
      visibleLinks.push(link);
    } else if (state.category === "open") {
      visibleLinks.push(link);
      openState ??= state;
    }
  }
  return { state: openState, visibleLinks };
}

const emptySidebarIssueSummary = Atom.make<SidebarLinkedIssueSummary>({
  state: null,
  visibleLinks: [],
});

export function useSidebarLinkedIssueSummary(
  environmentId: EnvironmentId,
  links: ReadonlyArray<ThreadIssueLink> | undefined,
  enabled: boolean,
): SidebarLinkedIssueSummary {
  const configs = useServerConfigs();
  const issuesSupported = configs.get(environmentId)?.environment.capabilities.issues === true;
  const aggregate =
    enabled && links?.length && issuesSupported
      ? Atom.make((get): SidebarLinkedIssueSummary => {
          const states = links.map(
            (link) =>
              selectEnvironmentQueryData(
                get(
                  issueEnvironment.detail(
                    { environmentId, input: linkedIssueRef(link) },
                    "sidebar",
                  ),
                ),
              )?.state,
          );
          return summarizeSidebarLinkedIssues(links, states);
        })
      : emptySidebarIssueSummary;
  const live = useAtomValue(aggregate);
  if (!enabled || !issuesSupported) {
    return { state: null, visibleLinks: links ?? [] };
  }
  return live;
}

const mergedIssueLists = createMergedIssueListAtoms(issueEnvironment, formatEnvironmentQueryError);

/** The same listing read across every connected environment, as the pull-request page does. */
export function useIssueList(targets: ReadonlyArray<IssueListTarget>): MergedIssueList & {
  readonly refresh: () => void;
  readonly reload: () => void;
  readonly retry: () => void;
} {
  const view = useAtomValue(mergedIssueLists.atom(targets));
  return {
    ...view,
    refresh: () => mergedIssueLists.refresh(appAtomRegistry, targets, "manual"),
    reload: () => mergedIssueLists.refresh(appAtomRegistry, targets, "background"),
    retry: () => mergedIssueLists.retry(appAtomRegistry, targets),
  };
}

/** After a write made beside the list, such as a state change in the detail panel. */
export function refreshIssueLists(environmentId: EnvironmentId) {
  mergedIssueLists.refreshEnvironment(appAtomRegistry, environmentId);
}

const mergedIssueCandidates = createMergedIssueCandidatesAtoms(
  issueEnvironment.candidates,
  formatEnvironmentQueryError,
);

/** The labels and people of every scope a list filter covers; no targets reads nothing. */
export function useIssueFilterCandidates(targets: ReadonlyArray<IssueCandidatesTarget>) {
  return useAtomValue(mergedIssueCandidates.atom(targets));
}
