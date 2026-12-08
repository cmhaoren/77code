import {
  ChatAttachmentId,
  MessageId,
  PlanId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type ChatAttachment,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const toastState = vi.hoisted(() => ({
  added: [] as Array<{ readonly type?: string; readonly title?: string }>,
}));
const clipboardState = vi.hoisted(() => ({
  writeText: vi.fn<(text: string) => Promise<boolean>>(async () => true),
}));

vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (options: unknown) => options,
  toastManager: {
    add: (options: { readonly type?: string; readonly title?: string }) => {
      toastState.added.push(options);
    },
  },
}));
vi.mock("../hooks/useCopyToClipboard", () => ({
  writeTextToClipboard: clipboardState.writeText,
}));

import {
  buildThreadMarkdownFilename,
  exportOrCopyThreadMarkdown,
  formatThreadProjectionAsMarkdown,
} from "./threadMarkdownExport";

const at = (iso: string) => DateTime.makeUnsafe(iso);
const threadId = ThreadId.make("thread-abcdef123456");
const projectId = ProjectId.make("project-1");
const providerInstanceId = ProviderInstanceId.make("codex");
const exportedAt = "2026-09-01T12:00:00.000Z";

function baseFields(id: string, ordinal: number, startedAt: DateTime.Utc) {
  return {
    id: TurnItemId.make(id),
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt,
    completedAt: startedAt,
    updatedAt: startedAt,
  };
}

function userMessage(
  id: string,
  ordinal: number,
  text: string,
  options: {
    readonly attachments?: ReadonlyArray<ChatAttachment>;
    readonly textOmitted?: true;
  } = {},
): OrchestrationV2TurnItem {
  return {
    ...baseFields(id, ordinal, at("2026-09-01T10:00:00.000Z")),
    type: "user_message",
    createdBy: "user",
    creationSource: "web",
    messageId: MessageId.make(`message-${id}`),
    inputIntent: "turn_start",
    text,
    attachments: options.attachments ?? [],
    ...(options.textOmitted === true ? { textOmitted: true as const } : {}),
  };
}

function assistantMessage(id: string, ordinal: number, text: string): OrchestrationV2TurnItem {
  return {
    ...baseFields(id, ordinal, at("2026-09-01T10:01:00.000Z")),
    runId: RunId.make("run-1"),
    type: "assistant_message",
    messageId: MessageId.make(`message-${id}`),
    text,
    streaming: false,
  };
}

function projection(
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  overrides: Partial<OrchestrationV2ThreadProjection> = {},
): OrchestrationV2ThreadProjection {
  return {
    thread: {
      id: threadId,
      projectId,
      title: "Export me",
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "feature/export",
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: at("2026-09-01T09:00:00.000Z"),
      updatedAt: at("2026-09-01T10:02:00.000Z"),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: [
      {
        id: RunId.make("run-1"),
        threadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        providerThreadId: null,
        userMessageId: MessageId.make("message-user-1"),
        rootNodeId: null,
        activeAttemptId: null,
        status: "completed",
        requestedAt: at("2026-09-01T10:00:00.000Z"),
        startedAt: at("2026-09-01T10:00:00.000Z"),
        completedAt: at("2026-09-01T10:01:00.000Z"),
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems,
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: at("2026-09-01T10:02:00.000Z"),
    ...overrides,
  };
}

describe("formatThreadProjectionAsMarkdown", () => {
  it("renders messages in order with header metadata, attachments, plans, and nested fences", () => {
    const plan: OrchestrationV2TurnItem = {
      ...baseFields("plan-1", 3, at("2026-09-01T10:00:30.000Z")),
      type: "proposed_plan",
      planId: PlanId.make("plan-1"),
      markdown: "1. Add the export\n2. Ship it",
      streaming: false,
    };
    const messages = projection([
      userMessage("user-1", 1, "First question", {
        attachments: [
          {
            type: "image",
            id: ChatAttachmentId.make("attachment-image"),
            name: "shot.png",
            mimeType: "image/png",
            sizeBytes: 1024,
          },
          {
            type: "file",
            id: ChatAttachmentId.make("attachment-file"),
            name: "notes.txt",
            mimeType: "text/plain",
            sizeBytes: 2048,
          },
        ],
      }),
      plan,
      assistantMessage("assistant-1", 4, "Here you go:\n\n```ts\nconst x = 1;\n```"),
      userMessage("user-2", 5, "Second question"),
      assistantMessage("assistant-2", 6, "Second answer"),
    ]);

    const result = formatThreadProjectionAsMarkdown(messages, {
      projectName: "T3 Code",
      exportedAt,
    });

    expect(result.messageCount).toBe(4);
    expect(result.hasIncompleteHistory).toBe(false);
    expect(result.markdown).toContain("# Export me");
    expect(result.markdown).toContain(`- **Thread ID:** \`${threadId}\``);
    expect(result.markdown).toContain("- **Project:** T3 Code");
    expect(result.markdown).toContain("- **Branch:** `feature/export`");
    expect(result.markdown).toContain(`- **Exported At:** ${exportedAt}`);
    expect(result.markdown.match(/^## (?:User|Assistant)$/gm)).toEqual([
      "## User",
      "## Assistant",
      "## User",
      "## Assistant",
    ]);
    expect(result.markdown).toContain("First question");
    expect(result.markdown).toContain("> [Image: shot.png (image/png)]");
    expect(result.markdown).toContain("> [Attachment: notes.txt (text/plain)]");
    expect(result.markdown).toContain("### Plan\n\n1. Add the export\n2. Ship it");
    expect(result.markdown).toContain("```ts\nconst x = 1;\n```");
    expect(result.markdown).toContain("_gpt-5.4 · 2026-09-01T10:01:00.000Z_");
    expect(result.markdown.indexOf("First question")).toBeLessThan(
      result.markdown.indexOf("Second question"),
    );
  });

  it("counts no messages for an empty projection", () => {
    const result = formatThreadProjectionAsMarkdown(projection([]), { exportedAt });

    expect(result.messageCount).toBe(0);
    expect(result.hasIncompleteHistory).toBe(false);
    expect(result.markdown).toContain("# Export me");
    expect(result.markdown).not.toContain("## User");
    expect(result.markdown).not.toContain("## Assistant");
  });

  it("skips whitespace-only messages and counts only meaningful ones", () => {
    const result = formatThreadProjectionAsMarkdown(
      projection([
        userMessage("empty-user", 1, "   \n  "),
        assistantMessage("empty-assistant", 2, ""),
        userMessage("real", 3, "Real question"),
      ]),
      { exportedAt },
    );

    expect(result.messageCount).toBe(1);
    expect(result.markdown.match(/^## (?:User|Assistant)$/gm)).toEqual(["## User"]);
  });

  it("restores a deduped message body from the projection message record", () => {
    const omitted = userMessage("user-1", 1, "", { textOmitted: true });
    const result = formatThreadProjectionAsMarkdown(
      projection([omitted], {
        messages: [
          {
            id: MessageId.make("message-user-1"),
            threadId,
            runId: null,
            nodeId: null,
            role: "user",
            text: "Restored question",
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "web",
            createdAt: at("2026-09-01T10:00:00.000Z"),
            updatedAt: at("2026-09-01T10:00:00.000Z"),
          },
        ],
      }),
      { exportedAt },
    );

    expect(result.markdown).toContain("Restored question");
    expect(result.messageCount).toBe(1);
    expect(result.hasIncompleteHistory).toBe(false);
  });

  it("reports collapsed work left out of the turn items as incomplete history", () => {
    const collapsed: OrchestrationV2TurnItem = {
      ...userMessage("user-1", 1, "Question"),
      deferredWork: { cursor: "cursor-1", itemCount: 3, lastOrdinal: 9 },
    };
    const result = formatThreadProjectionAsMarkdown(projection([collapsed]), { exportedAt });

    expect(result.hasIncompleteHistory).toBe(true);
  });
});

describe("buildThreadMarkdownFilename", () => {
  it("removes Windows and macOS illegal characters and collapses whitespace", () => {
    expect(buildThreadMarkdownFilename('Fix: "auth" / login? on \\ win*', "thread-1")).toBe(
      "Fix auth login on win.md",
    );
  });

  it("strips control characters", () => {
    expect(buildThreadMarkdownFilename("line\u0000one\u001f two\u007f", "thread-1")).toBe(
      "lineone two.md",
    );
  });

  it("falls back to the thread id prefix for a blank title", () => {
    expect(buildThreadMarkdownFilename("   ", "1234567890abcdef")).toBe("thread-12345678.md");
    expect(buildThreadMarkdownFilename("///", "abcdef123")).toBe("thread-abcdef12.md");
  });

  it("truncates long titles to 80 characters and keeps the suffix", () => {
    const filename = buildThreadMarkdownFilename("x".repeat(120), "thread-1");

    expect(filename).toBe(`${"x".repeat(80)}.md`);
  });

  it("drops trailing dots and spaces that Windows rejects", () => {
    expect(buildThreadMarkdownFilename("Release notes... ", "thread-1")).toBe("Release notes.md");
  });
});

describe("exportOrCopyThreadMarkdown", () => {
  beforeEach(() => {
    toastState.added = [];
    clipboardState.writeText.mockClear();
  });

  it("copies the formatted Markdown and reports success", async () => {
    const result = await exportOrCopyThreadMarkdown({
      mode: "copy",
      threadId,
      threadTitle: "Export me",
      projectName: "T3 Code",
      now: () => new Date(exportedAt),
      getThreadProjection: async () => projection([userMessage("user-1", 1, "First question")]),
    });

    expect(result?.messageCount).toBe(1);
    expect(clipboardState.writeText).toHaveBeenCalledOnce();
    expect(clipboardState.writeText.mock.calls[0]![0]).toContain("First question");
    expect(toastState.added.at(-1)).toMatchObject({ type: "success", title: "Copied Markdown" });
  });

  it("does not create a file or copy for an empty conversation", async () => {
    const result = await exportOrCopyThreadMarkdown({
      mode: "copy",
      threadId,
      threadTitle: "Export me",
      getThreadProjection: async () => projection([]),
    });

    expect(result?.messageCount).toBe(0);
    expect(clipboardState.writeText).not.toHaveBeenCalled();
    expect(toastState.added.at(-1)).toMatchObject({ type: "info", title: "Nothing to export" });
  });

  it("reports a failed projection read", async () => {
    using consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await exportOrCopyThreadMarkdown({
      mode: "copy",
      threadId,
      threadTitle: "Export me",
      getThreadProjection: async () => {
        throw new Error("offline");
      },
    });

    expect(result).toBeNull();
    expect(clipboardState.writeText).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledOnce();
    expect(toastState.added.at(-1)).toMatchObject({
      type: "error",
      title: "Failed to read thread",
    });
  });
});
