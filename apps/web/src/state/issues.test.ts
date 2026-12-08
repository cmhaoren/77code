import {
  IssueTrackerKind,
  ProjectId,
  type IssueState,
  type ThreadIssueLink,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { summarizeSidebarLinkedIssues } from "./issues";

function makeLink(key: string): ThreadIssueLink {
  return {
    tracker: IssueTrackerKind.make("gitlab"),
    host: "gitlab.example.com",
    scope: "alice/demo-app",
    projectId: ProjectId.make("proj-1"),
    key,
    displayKey: `#${key}`,
    title: `Issue ${key}`,
    url: `https://gitlab.example.com/alice/demo-app/-/issues/${key}`,
    source: "manual",
    linkedAt: "2026-12-03T06:00:00.000Z",
  };
}

describe("summarizeSidebarLinkedIssues", () => {
  it("counts only open issues and excludes resolved closed issues", () => {
    const links = [makeLink("1"), makeLink("2"), makeLink("3")];
    const openState: IssueState = { category: "open", name: "Open" };
    const closedState: IssueState = {
      category: "closed",
      name: "Closed",
      closeReason: "completed",
    };

    const summary = summarizeSidebarLinkedIssues(links, [closedState, openState, closedState]);
    expect(summary.visibleLinks.map((link) => link.key)).toEqual(["2"]);
    expect(summary.state).toEqual(openState);
  });

  it("hides all links once every linked issue is closed", () => {
    const links = [makeLink("1"), makeLink("2")];
    const closedState: IssueState = {
      category: "closed",
      name: "Closed",
      closeReason: "completed",
    };

    const summary = summarizeSidebarLinkedIssues(links, [closedState, closedState]);
    expect(summary.visibleLinks).toEqual([]);
    expect(summary.state).toBeNull();
  });

  it("retains unresolved links while details are still loading", () => {
    const links = [makeLink("1"), makeLink("2")];
    const closedState: IssueState = {
      category: "closed",
      name: "Closed",
      closeReason: "completed",
    };

    const summary = summarizeSidebarLinkedIssues(links, [closedState, undefined]);
    expect(summary.visibleLinks.map((link) => link.key)).toEqual(["2"]);
    expect(summary.state).toBeNull();
  });
});
