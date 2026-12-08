import type {
  ChatAttachment,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ThreadId,
} from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { m } from "../i18n/messages";

export interface ThreadMarkdownExportOptions {
  readonly projectName?: string | null;
  readonly exportedAt?: string;
}

export interface ThreadMarkdownExportResult {
  readonly markdown: string;
  readonly messageCount: number;
  readonly hasIncompleteHistory: boolean;
}

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;
const ILLEGAL_FILENAME_CHARACTERS = /[<>:"/\\|?*]/g;
const MAX_FILENAME_BASE_LENGTH = 80;
const MARKDOWN_FILE_EXTENSION = ".md";

type MessageItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "user_message" | "assistant_message" }
>;

function normalizeBody(text: string): string {
  return text.replace(/^\n+/, "").trimEnd();
}

function messageBody(
  item: MessageItem,
  messagesById: ReadonlyMap<string, OrchestrationV2ThreadProjection["messages"][number]>,
): string {
  if (item.textOmitted === true) {
    return messagesById.get(item.messageId)?.text ?? "";
  }
  return item.text;
}

function itemTimestamp(item: OrchestrationV2TurnItem): string | null {
  const at = item.startedAt ?? item.completedAt ?? item.updatedAt;
  return at === null || at === undefined ? null : DateTime.formatIso(at);
}

function attachmentPlaceholder(attachment: ChatAttachment): string {
  const label = attachment.type === "image" ? "Image" : "Attachment";
  return `> [${label}: ${attachment.name} (${attachment.mimeType})]`;
}

function messageBlock(
  heading: "User" | "Assistant",
  metadata: string | null,
  body: string,
  attachments: ReadonlyArray<ChatAttachment>,
): string {
  const lines = [`## ${heading}`];
  if (metadata !== null && metadata.length > 0) {
    lines.push("", `_${metadata}_`);
  }
  const normalized = normalizeBody(body);
  if (normalized.trim().length > 0) {
    lines.push("", normalized);
  }
  if (attachments.length > 0) {
    lines.push("", ...attachments.map(attachmentPlaceholder));
  }
  return lines.join("\n");
}

function hasTruncationFlag(projection: OrchestrationV2ThreadProjection): boolean {
  // Newer servers may attach the bounded-snapshot flags that the current `getThreadProjection`
  // response type omits.
  const candidate = projection as OrchestrationV2ThreadProjection & {
    readonly hasMoreHistory?: boolean;
    readonly hasEarlierHistory?: boolean;
    readonly windowTruncated?: boolean;
  };
  return (
    candidate.hasMoreHistory === true ||
    candidate.hasEarlierHistory === true ||
    candidate.windowTruncated === true
  );
}

function hasIncompleteHistory(
  projection: OrchestrationV2ThreadProjection,
  messagesById: ReadonlyMap<string, OrchestrationV2ThreadProjection["messages"][number]>,
): boolean {
  if (hasTruncationFlag(projection)) return true;
  for (const item of projection.turnItems) {
    if (item.deferredWork !== undefined) return true;
    if (
      (item.type === "user_message" || item.type === "assistant_message") &&
      item.textOmitted === true &&
      !messagesById.has(item.messageId)
    ) {
      return true;
    }
  }
  return false;
}

export function formatThreadProjectionAsMarkdown(
  projection: OrchestrationV2ThreadProjection,
  options: ThreadMarkdownExportOptions = {},
): ThreadMarkdownExportResult {
  const exportedAt = options.exportedAt ?? new Date().toISOString();
  const messagesById = new Map(projection.messages.map((message) => [message.id, message]));
  const runsById = new Map(projection.runs.map((run) => [run.id, run]));
  const blocks: string[] = [];
  let messageCount = 0;

  const metadata = [`- **Thread ID:** \`${projection.thread.id}\``];
  if (options.projectName != null && options.projectName.trim().length > 0) {
    metadata.push(`- **Project:** ${options.projectName}`);
  }
  if (projection.thread.branch !== null) {
    metadata.push(`- **Branch:** \`${projection.thread.branch}\``);
  }
  metadata.push(`- **Exported At:** ${exportedAt}`);
  blocks.push([`# ${projection.thread.title}`, "", ...metadata].join("\n"));

  for (const item of projection.turnItems) {
    switch (item.type) {
      case "user_message": {
        const body = messageBody(item, messagesById);
        if (normalizeBody(body).trim().length === 0 && item.attachments.length === 0) break;
        blocks.push(messageBlock("User", itemTimestamp(item), body, item.attachments));
        messageCount += 1;
        break;
      }
      case "assistant_message": {
        const body = messageBody(item, messagesById);
        const attachments = item.attachments ?? [];
        if (normalizeBody(body).trim().length === 0 && attachments.length === 0) break;
        const model =
          item.runId === null ? undefined : runsById.get(item.runId)?.modelSelection.model;
        const metadataParts = [model, itemTimestamp(item)].filter(
          (part): part is string => part !== null && part !== undefined && part.length > 0,
        );
        blocks.push(messageBlock("Assistant", metadataParts.join(" · "), body, attachments));
        messageCount += 1;
        break;
      }
      case "proposed_plan": {
        const plan = normalizeBody(item.markdown);
        if (plan.trim().length === 0) break;
        blocks.push(["### Plan", "", plan].join("\n"));
        break;
      }
      default:
        break;
    }
  }

  return {
    markdown: `${blocks.join("\n\n")}\n`,
    messageCount,
    hasIncompleteHistory: hasIncompleteHistory(projection, messagesById),
  };
}

export function buildThreadMarkdownFilename(title: string, threadId: string): string {
  const fallback = `thread-${threadId.slice(0, 8)}`;
  const base = title
    .replace(CONTROL_CHARACTERS, "")
    .replace(ILLEGAL_FILENAME_CHARACTERS, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/g, "");
  const truncated = Array.from(base)
    .slice(0, MAX_FILENAME_BASE_LENGTH)
    .join("")
    .trimEnd()
    .replace(/[.\s]+$/g, "");
  return `${truncated.length > 0 ? truncated : fallback}${MARKDOWN_FILE_EXTENSION}`;
}

function downloadMarkdownFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export interface ExportOrCopyThreadMarkdownOptions {
  readonly mode: "copy" | "export";
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly projectName?: string | null;
  readonly getThreadProjection: (input: {
    readonly threadId: ThreadId;
  }) => Promise<OrchestrationV2ThreadProjection>;
  readonly now?: () => Date;
}

function errorToast(title: string, error: unknown): void {
  console.error(error);
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
    }),
  );
}

export async function exportOrCopyThreadMarkdown(
  options: ExportOrCopyThreadMarkdownOptions,
): Promise<ThreadMarkdownExportResult | null> {
  let result: ThreadMarkdownExportResult;
  try {
    const projection = await options.getThreadProjection({ threadId: options.threadId });
    result = formatThreadProjectionAsMarkdown(projection, {
      projectName: options.projectName ?? null,
      exportedAt: (options.now?.() ?? new Date()).toISOString(),
    });
  } catch (error) {
    errorToast(m(msg("Failed to read thread")), error);
    return null;
  }

  if (result.messageCount === 0) {
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: m(msg("Nothing to export")),
        description: m(msg("This thread has no messages to export.")),
      }),
    );
    return result;
  }

  if (result.hasIncompleteHistory) {
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: m(msg("History may be incomplete")),
        description: m(
          msg("This thread's full history is unavailable, so older messages may be missing."),
        ),
      }),
    );
  }

  if (options.mode === "export") {
    const filename = buildThreadMarkdownFilename(options.threadTitle, options.threadId);
    try {
      downloadMarkdownFile(filename, result.markdown);
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: m(msg("Exported Markdown")),
          description: filename,
        }),
      );
    } catch (error) {
      errorToast(m(msg("Failed to export thread Markdown")), error);
    }
    return result;
  }

  try {
    await writeTextToClipboard(result.markdown, {
      target: "thread Markdown",
      unavailableMessage: m(msg("Clipboard API is unavailable while copying thread Markdown.")),
      failureMessage: m(msg("Failed to copy thread Markdown to the clipboard.")),
    });
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: m(msg("Copied Markdown")),
        description: options.threadTitle,
      }),
    );
  } catch (error) {
    errorToast(m(msg("Failed to copy thread Markdown")), error);
  }
  return result;
}
