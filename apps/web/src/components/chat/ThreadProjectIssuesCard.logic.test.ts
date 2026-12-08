import {
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  threadIssueKeyOf,
  type IssueListEntry,
  type IssueListResult,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  appendIssueLinkToPrompt,
  buildProjectIssuesHideProjects,
  buildThreadIssueListTargets,
  buildThreadProjectIssueView,
  filterThreadProjectIssueEntries,
  resolveEffectiveScopeSelection,
  resolveThreadIssueProjectIds,
} from "./ThreadProjectIssuesCard.logic";

const ENV_ID = EnvironmentId.make("env-1");
const PROJECT_PARENT = ProjectId.make("proj-workspace");
const PROJECT_CHILD = ProjectId.make("proj-demo-app");
const PROJECT_OTHER = ProjectId.make("proj-other");

function makeEntry(overrides: Partial<IssueListEntry> = {}): IssueListEntry {
  return {
    tracker: IssueTrackerKind.make("gitlab"),
    host: "gitlab.example.com",
    scope: "alice/demo-app",
    projectId: PROJECT_CHILD,
    projectTitle: "demo-app",
    key: "1",
    displayKey: "#1",
    title: "Update demo layout",
    url: "https://gitlab.example.com/alice/demo-app/-/issues/1",
    state: { category: "open", name: "Open" },
    author: { login: "alice", name: "Alice", avatarUrl: null },
    assignees: [],
    labels: [],
    commentCount: 0,
    createdAt: "2026-12-03T06:00:00.000Z",
    updatedAt: "2026-12-03T06:30:00.000Z",
    closedAt: null,
    ...overrides,
  };
}

describe("resolveThreadIssueProjectIds", () => {
  it("returns only the project itself when it has its own repositoryIdentity", () => {
    const project = {
      id: PROJECT_CHILD,
      environmentId: ENV_ID,
      workspaceRoot: "D:\\workspace\\demo-app",
      repositoryIdentity: {
        canonicalKey: "gitlab.example.com/alice/demo-app",
        locator: {
          source: "git-remote" as const,
          remoteName: "origin",
          remoteUrl: "https://gitlab.example.com/alice/demo-app.git",
        },
        rootPath: "D:/workspace/demo-app",
      },
      trackedFolders: [],
    };
    expect(resolveThreadIssueProjectIds(project, [project])).toEqual([PROJECT_CHILD]);
  });

  it("includes registered tracked-folder child projects for a plain parent workspace", () => {
    const parent = {
      id: PROJECT_PARENT,
      environmentId: ENV_ID,
      workspaceRoot: "D:\\workspace",
      repositoryIdentity: null,
      trackedFolders: [{ path: "D:\\workspace\\demo-app\\", name: "demo-app" }],
    };
    const child = {
      id: PROJECT_CHILD,
      environmentId: ENV_ID,
      workspaceRoot: "d:/workspace/demo-app",
      repositoryIdentity: {
        canonicalKey: "gitlab.example.com/alice/demo-app",
        locator: {
          source: "git-remote" as const,
          remoteName: "origin",
          remoteUrl: "https://gitlab.example.com/alice/demo-app.git",
        },
        rootPath: "D:/workspace/demo-app",
      },
    };
    const unrelated = {
      id: PROJECT_OTHER,
      environmentId: ENV_ID,
      workspaceRoot: "D:\\other",
      repositoryIdentity: {
        canonicalKey: "github.com/acme/other",
        locator: {
          source: "git-remote" as const,
          remoteName: "origin",
          remoteUrl: "https://github.com/acme/other.git",
        },
        rootPath: "D:/other",
      },
    };

    expect(resolveThreadIssueProjectIds(parent, [parent, child, unrelated])).toEqual([
      PROJECT_PARENT,
      PROJECT_CHILD,
    ]);
  });
});

describe("buildThreadProjectIssueView", () => {
  it("deduplicates entries by url, sorts newest updated first, detects multi-scope, and marks linked issues", () => {
    const older = makeEntry({
      key: "1",
      displayKey: "#1",
      scope: "cmhaoren/77code",
      url: "https://github.com/cmhaoren/77code/issues/1",
      updatedAt: "2026-12-03T05:00:00.000Z",
    });
    const newer = makeEntry({
      key: "2",
      displayKey: "#2",
      scope: "pingdotgg/t3code",
      url: "https://github.com/pingdotgg/t3code/issues/2",
      updatedAt: "2026-12-03T07:00:00.000Z",
    });

    const answer: IssueListResult = {
      viewers: {},
      trackers: [
        {
          tracker: IssueTrackerKind.make("github"),
          host: "github.com",
          projectCount: 1,
          capabilities: null,
          configured: true,
          detail: null,
        },
      ],
      entries: [older, newer, older],
      errors: [],
      nextCursors: {},
    };

    const view = buildThreadProjectIssueView({
      answers: [[ENV_ID, answer]],
      linkedIssues: [
        {
          tracker: newer.tracker,
          host: newer.host,
          scope: newer.scope,
          key: newer.key,
        },
      ],
    });

    expect(view.entries.map((entry) => entry.key)).toEqual(["2", "1"]);
    expect(view.hasConfiguredTracker).toBe(true);
    expect(view.showScope).toBe(true);
    expect(view.linkedIssueKeys.has(threadIssueKeyOf(newer))).toBe(true);
    expect(view.linkedIssueKeys.has(threadIssueKeyOf(older))).toBe(false);
    expect(view.defaultScope).toBe("all");
  });

  it("classifies origin vs upstream scopes on a fork, preserves zero-count scopes, and defaults to origin", () => {
    const upstreamIssue = makeEntry({
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      key: "42",
      displayKey: "#42",
      scope: "pingdotgg/t3code",
      url: "https://github.com/pingdotgg/t3code/issues/42",
    });
    const answer: IssueListResult = {
      viewers: {},
      trackers: [
        {
          tracker: IssueTrackerKind.make("github"),
          host: "github.com",
          projectCount: 1,
          capabilities: null,
          configured: true,
          detail: null,
        },
      ],
      scopes: [
        {
          projectId: PROJECT_CHILD,
          tracker: IssueTrackerKind.make("github"),
          host: "github.com",
          scope: "pingdotgg/t3code",
        },
        {
          projectId: PROJECT_CHILD,
          tracker: IssueTrackerKind.make("github"),
          host: "github.com",
          scope: "cmhaoren/77code",
        },
      ],
      entries: [upstreamIssue],
      errors: [],
      nextCursors: {},
    };

    const view = buildThreadProjectIssueView({
      answers: [[ENV_ID, answer]],
      linkedIssues: [],
      projects: [
        {
          repositoryIdentity: {
            canonicalKey: "github.com/pingdotgg/t3code",
            displayName: "pingdotgg/t3code",
            locator: {
              source: "git-remote",
              remoteName: "upstream",
              remoteUrl: "https://github.com/pingdotgg/t3code.git",
            },
            rootPath: "D:/workspace/77code",
            origin: {
              canonicalKey: "github.com/cmhaoren/77code",
              displayName: "cmhaoren/77code",
              remoteUrl: "https://github.com/cmhaoren/77code.git",
            },
          },
        },
      ],
    });

    expect(view.scopeOptions).toEqual([
      {
        id: "cmhaoren/77code",
        scope: "cmhaoren/77code",
        shortName: "77code",
        role: "origin",
        count: 0,
      },
      {
        id: "pingdotgg/t3code",
        scope: "pingdotgg/t3code",
        shortName: "t3code",
        role: "upstream",
        count: 1,
      },
    ]);
    expect(view.defaultScope).toBe("cmhaoren/77code");

    const effectiveDefault = resolveEffectiveScopeSelection(
      null,
      view.scopeOptions,
      view.defaultScope,
    );
    expect(effectiveDefault).toBe("cmhaoren/77code");
    expect(filterThreadProjectIssueEntries(view.entries, effectiveDefault)).toEqual([]);

    const effectiveUpstream = resolveEffectiveScopeSelection(
      "pingdotgg/t3code",
      view.scopeOptions,
      view.defaultScope,
    );
    expect(filterThreadProjectIssueEntries(view.entries, effectiveUpstream)).toEqual([
      upstreamIssue,
    ]);
  });
});

describe("buildThreadIssueListTargets & buildProjectIssuesHideProjects", () => {
  it("creates per-project targets and hides only non-matching projects", () => {
    const targets = buildThreadIssueListTargets({
      environmentId: ENV_ID,
      projectIds: [PROJECT_CHILD],
      state: "open",
    });
    expect(targets).toEqual([
      {
        environmentId: ENV_ID,
        input: { state: "open", projectId: PROJECT_CHILD, limit: 30, sort: "updated" },
      },
    ]);

    const hidden = buildProjectIssuesHideProjects({
      environmentId: ENV_ID,
      includedProjectIds: [PROJECT_CHILD],
      allProjects: [
        { id: PROJECT_CHILD, environmentId: ENV_ID },
        { id: PROJECT_OTHER, environmentId: ENV_ID },
      ],
    });
    expect(hidden).toEqual([[ENV_ID, PROJECT_OTHER]]);
  });
});

describe("appendIssueLinkToPrompt", () => {
  it("appends bare ID markdown links sequentially, deduplicates repeats, and preserves surrounding text", () => {
    const issue7 = {
      displayKey: "#7",
      url: "https://gitlab.example.com/alice/demo-app/-/issues/7",
    };
    const issue6 = {
      displayKey: "#6",
      url: "https://gitlab.example.com/alice/demo-app/-/issues/6",
    };

    const first = appendIssueLinkToPrompt("", issue7);
    expect(first).toBe("[#7](https://gitlab.example.com/alice/demo-app/-/issues/7) ");

    const second = appendIssueLinkToPrompt(first, issue6);
    expect(second).toBe(
      "[#7](https://gitlab.example.com/alice/demo-app/-/issues/7) [#6](https://gitlab.example.com/alice/demo-app/-/issues/6) ",
    );

    expect(appendIssueLinkToPrompt(second, issue7)).toBe(second);

    expect(appendIssueLinkToPrompt("请处理", issue7)).toBe(
      "请处理 [#7](https://gitlab.example.com/alice/demo-app/-/issues/7) ",
    );
  });
});
