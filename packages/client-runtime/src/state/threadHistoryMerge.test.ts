import type { OrchestrationV2ProjectedTurnItem, OrchestrationV2Subagent } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { v2Projection, v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import {
  INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
  resolveThreadHistoryPrefetchDistance,
  THREAD_HISTORY_LOAD_START_TIMEOUT_MS,
  THREAD_HISTORY_MAX_CONSECUTIVE_AUTO_LOADS,
  THREAD_HISTORY_SETTLE_TIMEOUT_MS,
  transitionThreadHistoryAutoLoad,
  type ThreadHistoryAutoLoadBoundary,
  type ThreadHistoryAutoLoadState,
  type ThreadHistoryAutoLoadViewport,
} from "./threadHistoryAutoLoad.ts";
import {
  EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
  MAX_AUTO_CONTINUE_HISTORY_BYTES,
  MAX_AUTO_CONTINUE_HISTORY_ITEMS,
  MAX_AUTO_CONTINUE_HISTORY_PAGES,
  mergeOlderHistoryIntoProjection,
  mergeOlderSubagentsIntoProjection,
  nextEarlierHistoryContinuationBudget,
} from "./threadHistoryMerge.ts";
import { applyOrchestrationV2ProjectionEvent } from "./orchestrationV2Projection.ts";
import { derivePendingThreadRequests } from "./threadRequests.ts";

const NOW = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");

function row(index: number): OrchestrationV2ProjectedTurnItem {
  const id = `item-${index}` as never;
  return {
    position: index,
    visibility: "local",
    sourceThreadId: v2ThreadId,
    sourceItemId: id,
    item: {
      id,
      type: "command_execution",
      threadId: v2ThreadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: index + 1,
      status: "completed",
      title: `Command ${index}`,
      input: `cmd-${index}`,
      output: `out-${index}`,
      exitCode: 0,
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    },
  };
}

describe("threadHistoryMerge", () => {
  it("fills activity around partial messages in canonical order and preserves live edits", () => {
    const initial = { ...v2Projection, turnItems: [row(4).item], visibleTurnItems: [row(4)] };
    const preview = [row(1), row(3)];
    const partial = mergeOlderHistoryIntoProjection(initial, preview);
    const updated = { ...row(1), item: { ...row(1).item, title: "newer live title" } };
    const live = {
      ...partial,
      visibleTurnItems: partial.visibleTurnItems.map((entry) =>
        entry.sourceItemId === updated.sourceItemId ? updated : entry,
      ),
      turnItems: partial.turnItems.map((item) =>
        item.id === updated.item.id ? updated.item : item,
      ),
    };
    const complete = mergeOlderHistoryIntoProjection(live, [row(0), row(1), row(2), row(3)]);
    expect(complete.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-0",
      "item-1",
      "item-2",
      "item-3",
      "item-4",
    ]);
    expect(complete.visibleTurnItems[1]?.item).toBe(updated.item);
    expect(complete.visibleTurnItems.map((entry) => entry.position)).toEqual([0, 1, 2, 3, 4]);
    expect(new Set(complete.turnItems.map((item) => item.id)).size).toBe(5);
    const anchorItem = {
      ...updated.item,
      deferredWork: { cursor: "work", itemCount: 4, lastOrdinal: 5 },
    };
    const deferred = {
      ...live,
      turnItems: live.turnItems.map((item) => (item.id === anchorItem.id ? anchorItem : item)),
      visibleTurnItems: live.visibleTurnItems.map((entry) =>
        entry.item.id === anchorItem.id ? { ...entry, item: anchorItem } : entry,
      ),
    };
    const loadedWork = mergeOlderHistoryIntoProjection(deferred, [row(1), row(2), row(3)], {
      anchorId: anchorItem.id,
      nextCursor: null,
    });
    expect(loadedWork.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-1",
      "item-2",
      "item-3",
      "item-4",
    ]);
    expect(loadedWork.visibleTurnItems[0]?.item.title).toBe("newer live title");
    expect(loadedWork.visibleTurnItems[0]?.item.deferredWork).toBeUndefined();
    const hidden = {
      ...partial,
      visibleTurnItems: partial.visibleTurnItems.filter(
        (entry) => entry.sourceItemId !== preview[0]!.sourceItemId,
      ),
    };
    const hiddenComplete = mergeOlderHistoryIntoProjection(hidden, [
      row(0),
      row(1),
      row(2),
      row(3),
    ]);
    expect(hiddenComplete.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-0",
      "item-2",
      "item-3",
      "item-4",
    ]);
  });

  it("prepends older rows and dedupes by source identity", () => {
    const recent = [row(2), row(3)];
    const projection = {
      ...v2Projection,
      turnItems: recent.map((entry) => entry.item),
      visibleTurnItems: recent.map((entry, position) => ({ ...entry, position })),
    };
    const older = [row(0), row(1), row(2)];
    const merged = mergeOlderHistoryIntoProjection(projection, older);
    expect(merged.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-0",
      "item-1",
      "item-2",
      "item-3",
    ]);
    expect(merged.visibleTurnItems.map((entry) => entry.position)).toEqual([0, 1, 2, 3]);
    expect(merged.turnItems.map((item) => item.id)).toEqual([
      "item-2",
      "item-3",
      "item-0",
      "item-1",
    ]);
  });

  it("adds older subagent records and keeps the newer record of one already held", () => {
    const subagent = (id: string, model: string) =>
      ({ id, model, status: "completed" }) as unknown as OrchestrationV2Subagent;
    const live = subagent("agent-live", "claude-sonnet-live");
    const projection = { ...v2Projection, subagents: [live] };
    const merged = mergeOlderSubagentsIntoProjection(projection, [
      subagent("agent-old", "claude-haiku-4-5-20251001"),
      subagent("agent-live", "claude-sonnet-stale"),
    ]);
    expect(merged.subagents.map((agent) => [agent.id, agent.model])).toEqual([
      ["agent-old", "claude-haiku-4-5-20251001"],
      ["agent-live", "claude-sonnet-live"],
    ]);
    expect(mergeOlderSubagentsIntoProjection(projection, undefined)).toBe(projection);
  });

  it("fills inherited activity without confusing identical item IDs from different source threads", () => {
    const inherited = (index: number) => ({
      ...row(index),
      visibility: "inherited" as const,
      sourceThreadId: "fork-source" as never,
    });
    const local = row(1);
    const preview = { ...inherited(1), item: { ...row(1).item, title: "newer inherited title" } };
    const projection = {
      ...v2Projection,
      turnItems: [local.item],
      visibleTurnItems: [preview, local],
    };
    const merged = mergeOlderHistoryIntoProjection(projection, [inherited(0), inherited(1)]);
    expect(
      merged.visibleTurnItems.map((entry) => [entry.sourceThreadId, entry.sourceItemId]),
    ).toEqual([
      ["fork-source", "item-0"],
      ["fork-source", "item-1"],
      [v2ThreadId, "item-1"],
    ]);
    expect(merged.visibleTurnItems[1]?.item).toBe(preview.item);
    expect(merged.turnItems).toEqual([local.item]);
    expect(mergeOlderHistoryIntoProjection(merged, [inherited(0), inherited(1)])).toBe(merged);
  });

  it("retains live rows that arrived after the older page was fetched", () => {
    const live = [row(5), row(6)];
    const projection = {
      ...v2Projection,
      turnItems: live.map((entry) => entry.item),
      visibleTurnItems: live.map((entry, position) => ({ ...entry, position })),
    };
    const older = [row(3), row(4)];
    const merged = mergeOlderHistoryIntoProjection(projection, older);
    expect(merged.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-3",
      "item-4",
      "item-5",
      "item-6",
    ]);
  });

  it("keeps an older answer before a full page that only covers the later part of a conversation page", () => {
    const [question, olderAnswer, reasoningA, reasoningB, reasoningC, newerAnswer] = [
      row(0),
      row(1),
      row(2),
      row(3),
      row(4),
      row(5),
    ];
    const window = [row(6), row(7)];
    const projection = {
      ...v2Projection,
      turnItems: window.map((entry) => entry.item),
      visibleTurnItems: window.map((entry, position) => ({ ...entry, position })),
    };
    const conversation = mergeOlderHistoryIntoProjection(projection, [
      question,
      olderAnswer,
      newerAnswer,
    ]);
    const full = mergeOlderHistoryIntoProjection(conversation, [
      reasoningA,
      reasoningB,
      reasoningC,
      newerAnswer,
    ]);
    expect(full.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-0",
      "item-1",
      "item-2",
      "item-3",
      "item-4",
      "item-5",
      "item-6",
      "item-7",
    ]);
  });

  it("does not resurrect a local item hidden while an older page was in flight", () => {
    const stalePageRow = row(1);
    const currentItem = {
      ...stalePageRow.item,
      output: "newer live output",
      updatedAt: DateTime.makeUnsafe("2026-06-20T00:00:01.000Z"),
    };
    const projection = {
      ...v2Projection,
      turnItems: [currentItem],
      visibleTurnItems: [],
    };

    const merged = mergeOlderHistoryIntoProjection(projection, [stalePageRow]);

    expect(merged).toBe(projection);
    expect(merged.turnItems).toEqual([currentItem]);
    expect(merged.visibleTurnItems).toEqual([]);
  });

  it("retains merged older rows when a live turn-item update arrives", () => {
    const recent = [row(2), row(3)];
    const projection = {
      ...v2Projection,
      turnItems: recent.map((entry) => entry.item),
      visibleTurnItems: recent.map((entry, position) => ({ ...entry, position })),
    };
    const merged = mergeOlderHistoryIntoProjection(projection, [row(0), row(1)]);
    const liveItem = {
      ...row(3).item,
      output: "streamed",
    };
    const next = applyOrchestrationV2ProjectionEvent(merged, {
      id: "event-live-item" as never,
      type: "turn-item.updated",
      threadId: v2ThreadId,
      occurredAt: NOW,
      payload: liveItem,
    } as never);
    expect(next?.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-0",
      "item-1",
      "item-2",
      "item-3",
    ]);
    expect(next?.visibleTurnItems[3]?.item).toEqual(liveItem);
  });

  // regression: #25806 a pending question card retained outside the window shows when paged in
  it.each(["completed", "rolled_back"] as const)(
    "keeps a pending question actionable when paging a %s run",
    (status) => {
      const recent = row(5);
      const runId = "question-run" as never;
      const nodeId = "question-node" as never;
      const card = {
        id: "item-question" as never,
        type: "user_input_request" as const,
        threadId: v2ThreadId,
        runId,
        nodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "running" as const,
        title: null,
        requestId: "request-question" as never,
        responseMode: "message" as const,
        questions: [{ id: "scope", header: "Scope", question: "Which scope?", options: [] }],
        startedAt: NOW,
        completedAt: null,
        updatedAt: NOW,
      };
      const coldOpen = {
        ...v2Projection,
        runs: [
          {
            id: runId,
            threadId: v2ThreadId,
            ordinal: 1,
            providerInstanceId: v2Projection.thread.providerInstanceId,
            modelSelection: v2Projection.thread.modelSelection,
            providerThreadId: null,
            userMessageId: "question-message" as never,
            rootNodeId: nodeId,
            activeAttemptId: null,
            status,
            requestedAt: NOW,
            startedAt: NOW,
            completedAt: NOW,
            checkpointId: null,
            contextHandoffId: null,
          },
        ],
        runtimeRequests: [
          {
            id: card.requestId,
            nodeId,
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "user_input" as const,
            status: "pending" as const,
            responseCapability: { type: "message" as const },
            createdAt: NOW,
            resolvedAt: null,
          },
        ],
        turnItems: [card, recent.item],
        visibleTurnItems: [{ ...recent, position: 0 }],
      };

      // A row of the run that was never in the window, such as one paged in after a rollback.
      const ran = { ...row(1), item: { ...row(1).item, runId } };
      const merged = mergeOlderHistoryIntoProjection(coldOpen, [
        { ...row(0), position: 0 },
        ran,
        {
          position: 1,
          visibility: "local",
          sourceThreadId: v2ThreadId,
          sourceItemId: card.id,
          item: card,
        },
      ]);

      expect(merged.visibleTurnItems.map((entry) => String(entry.sourceItemId))).toEqual(
        status === "rolled_back"
          ? ["item-0", "item-5"]
          : ["item-0", "item-1", "item-question", "item-5"],
      );
      expect(merged.turnItems).toContain(card);
      const pending = derivePendingThreadRequests(merged).userInputs;
      expect(pending).toEqual(derivePendingThreadRequests(coldOpen).userInputs);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({
        requestId: card.requestId,
        dismissible: true,
        questions: card.questions.map((question) => ({ ...question, multiSelect: false })),
      });
    },
  );

  it("keeps a history-page interrupt result visible when its request was retained at cold open", () => {
    const runId = "run-interrupt-cold" as never;
    const nodeId = "node-interrupt-cold" as never;
    const recent = row(5);
    const requestItem = {
      id: "item-interrupt-request" as never,
      type: "run_interrupt_request" as const,
      threadId: v2ThreadId,
      runId,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed" as const,
      title: null,
      message: "Stopping",
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    };
    const resultItem = {
      id: "item-interrupt-result" as never,
      type: "run_interrupt_result" as const,
      threadId: v2ThreadId,
      runId,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      status: "completed" as const,
      title: null,
      message: "Stopped",
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    };
    const resultRow = {
      position: 0,
      visibility: "local" as const,
      sourceThreadId: v2ThreadId,
      sourceItemId: resultItem.id,
      item: resultItem,
    };
    const coldOpen = {
      ...v2Projection,
      runs: [
        {
          id: runId,
          threadId: v2ThreadId,
          ordinal: 1,
          providerInstanceId: "codex" as never,
          modelSelection: { instanceId: "codex" as never, model: "gpt-5" },
          providerThreadId: null,
          userMessageId: "message-1" as never,
          rootNodeId: nodeId,
          activeAttemptId: null,
          status: "running" as const,
          requestedAt: NOW,
          startedAt: NOW,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      ],
      attempts: [
        {
          id: "attempt-1" as never,
          runId,
          attemptOrdinal: 1,
          rootNodeId: nodeId,
          providerInstanceId: "codex" as never,
          providerThreadId: "provider-thread-1" as never,
          providerTurnId: null,
          reason: "initial" as const,
          status: "running" as const,
          startedAt: NOW,
          completedAt: null,
        },
      ],
      turnItems: [requestItem, recent.item],
      visibleTurnItems: [{ ...recent, position: 0 }],
    };

    const requestMerged = mergeOlderHistoryIntoProjection(coldOpen, [
      {
        position: 0,
        visibility: "local",
        sourceThreadId: v2ThreadId,
        sourceItemId: requestItem.id,
        item: requestItem,
      },
    ]);
    expect(requestMerged.visibleTurnItems.map((entry) => String(entry.sourceItemId))).toEqual([
      "item-interrupt-request",
      "item-5",
    ]);

    const rolledBackRequestMerged = mergeOlderHistoryIntoProjection(
      {
        ...coldOpen,
        runs: coldOpen.runs.map((run) => ({
          ...run,
          status: "rolled_back" as const,
          completedAt: NOW,
        })),
      },
      [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: v2ThreadId,
          sourceItemId: requestItem.id,
          item: requestItem,
        },
      ],
    );
    expect(
      rolledBackRequestMerged.visibleTurnItems.map((entry) => String(entry.sourceItemId)),
    ).toEqual(["item-5"]);

    const merged = mergeOlderHistoryIntoProjection(coldOpen, [resultRow]);
    expect(merged.visibleTurnItems.map((entry) => String(entry.sourceItemId))).toEqual([
      "item-interrupt-result",
      "item-5",
    ]);
    expect(merged.turnItems.some((item) => item.type === "run_interrupt_request")).toBe(true);
    expect(merged.turnItems.some((item) => item.type === "run_interrupt_result")).toBe(true);

    const attemptSuperseded = applyOrchestrationV2ProjectionEvent(
      merged,
      {
        id: "event-attempt-superseded" as never,
        type: "run-attempt.updated",
        threadId: v2ThreadId,
        runId,
        occurredAt: NOW,
        payload: {
          id: "attempt-1" as never,
          runId,
          attemptOrdinal: 1,
          rootNodeId: nodeId,
          providerInstanceId: "codex" as never,
          providerThreadId: "provider-thread-1" as never,
          providerTurnId: null,
          reason: "initial",
          status: "superseded",
          startedAt: NOW,
          completedAt: NOW,
        },
      } as never,
      { partialTimeline: true },
    );

    expect(attemptSuperseded?.visibleTurnItems.map((entry) => String(entry.sourceItemId))).toEqual([
      "item-interrupt-result",
      "item-5",
    ]);

    const withoutRequest = {
      ...merged,
      turnItems: merged.turnItems.filter((item) => item.type !== "run_interrupt_request"),
    };
    const hidden = applyOrchestrationV2ProjectionEvent(
      withoutRequest,
      {
        id: "event-attempt-superseded-missing" as never,
        type: "run-attempt.updated",
        threadId: v2ThreadId,
        runId,
        occurredAt: NOW,
        payload: {
          id: "attempt-1" as never,
          runId,
          attemptOrdinal: 1,
          rootNodeId: nodeId,
          providerInstanceId: "codex" as never,
          providerThreadId: "provider-thread-1" as never,
          providerTurnId: null,
          reason: "initial",
          status: "superseded",
          startedAt: NOW,
          completedAt: NOW,
        },
      } as never,
      { partialTimeline: true },
    );
    expect(hidden?.visibleTurnItems.map((entry) => String(entry.sourceItemId))).toEqual(["item-5"]);
  });

  it("keeps paging across notifications and agent turns when hasEarlierUserMessage is set, within per-click bounds", () => {
    const notification = {
      ...row(1),
      item: {
        ...row(1).item,
        type: "notification" as const,
        source: { kind: "monitor" as const },
        outcome: "completed" as const,
        summary: "Checks finished",
      },
    } as OrchestrationV2ProjectedTurnItem;
    const next = nextEarlierHistoryContinuationBudget(
      {
        items: [notification],
        hasMoreHistory: true,
        hasEarlierUserMessage: true,
      },
      EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
    );
    expect(next).toEqual({
      pages: 1,
      items: 1,
      bytes: JSON.stringify([notification]).length,
    });
    expect(
      nextEarlierHistoryContinuationBudget(
        {
          items: [notification],
          hasMoreHistory: true,
          hasEarlierUserMessage: true,
        },
        { pages: MAX_AUTO_CONTINUE_HISTORY_PAGES - 2, items: 1, bytes: 1 },
      ),
    ).not.toBeNull();
    expect(
      nextEarlierHistoryContinuationBudget(
        {
          items: [notification],
          hasMoreHistory: true,
          hasEarlierUserMessage: true,
        },
        { pages: MAX_AUTO_CONTINUE_HISTORY_PAGES - 1, items: 1, bytes: 1 },
      ),
    ).toBeNull();
    expect(
      nextEarlierHistoryContinuationBudget(
        {
          items: [notification],
          hasMoreHistory: true,
          hasEarlierUserMessage: true,
        },
        { pages: 1, items: MAX_AUTO_CONTINUE_HISTORY_ITEMS - 2, bytes: 1 },
      ),
    ).not.toBeNull();
    expect(
      nextEarlierHistoryContinuationBudget(
        {
          items: [notification],
          hasMoreHistory: true,
          hasEarlierUserMessage: true,
        },
        { pages: 1, items: MAX_AUTO_CONTINUE_HISTORY_ITEMS - 1, bytes: 1 },
      ),
    ).toBeNull();
    expect(
      nextEarlierHistoryContinuationBudget(
        {
          items: [notification],
          hasMoreHistory: true,
          hasEarlierUserMessage: true,
        },
        { pages: 1, items: 1, bytes: MAX_AUTO_CONTINUE_HISTORY_BYTES - 1 },
      ),
    ).toBeNull();
    expect(
      nextEarlierHistoryContinuationBudget(
        {
          items: [notification],
          hasMoreHistory: true,
        },
        EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
      ),
    ).toBeNull();
    expect(
      nextEarlierHistoryContinuationBudget(
        {
          items: [row(1)],
          hasMoreHistory: true,
        },
        EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
      ),
    ).not.toBeNull();
    expect(
      nextEarlierHistoryContinuationBudget(
        {
          items: [row(1)],
          hasMoreHistory: true,
          detached: true,
          hasEarlierUserMessage: true,
        },
        EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
      ),
    ).toBeNull();
    expect(
      nextEarlierHistoryContinuationBudget(
        {
          items: [row(1)],
          hasMoreHistory: false,
          hasEarlierUserMessage: true,
        },
        EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
      ),
    ).toBeNull();
  });
});

describe("threadHistoryAutoLoad", () => {
  const viewport = (
    overrides: Partial<ThreadHistoryAutoLoadViewport> = {},
  ): ThreadHistoryAutoLoadViewport => ({
    scrollOffset: 2_400,
    viewportSize: 800,
    contentSize: 3_200,
    timestampMs: 1_000,
    suppressed: false,
    ...overrides,
  });

  const boundary = (
    overrides: Partial<ThreadHistoryAutoLoadBoundary> = {},
  ): ThreadHistoryAutoLoadBoundary => ({
    hasMoreHistory: true,
    loading: false,
    error: null,
    leadingItemId: "item-100",
    gaps: [],
    ...overrides,
  });

  it("never triggers on initial open, suppressed restore, or a small nudge near the bottom, then prefetches on deeper upward scroll", () => {
    let state: ThreadHistoryAutoLoadState = INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE;
    const settled = transitionThreadHistoryAutoLoad(state, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 1_928,
        viewportSize: 748,
        contentSize: 2_676,
        suppressed: true,
      }),
      boundary: boundary(),
    });
    expect(settled.effect).toBeNull();
    state = settled.state;

    const afterUnsuppress = transitionThreadHistoryAutoLoad(state, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 1_928,
        viewportSize: 748,
        contentSize: 2_676,
        timestampMs: 1_050,
      }),
      boundary: boundary(),
    });
    expect(afterUnsuppress.effect).toBeNull();
    state = afterUnsuppress.state;

    const scrollingDown = transitionThreadHistoryAutoLoad(state, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 1_928,
        viewportSize: 748,
        contentSize: 2_676,
        timestampMs: 1_100,
      }),
      boundary: boundary(),
    });
    expect(scrollingDown.effect).toBeNull();
    state = scrollingDown.state;

    // A small 60px upward nudge near the bottom of a 10-turn thread must not prefetch.
    const smallNudge = transitionThreadHistoryAutoLoad(state, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 1_868,
        viewportSize: 748,
        contentSize: 2_676,
        timestampMs: 1_200,
      }),
      boundary: boundary(),
    });
    expect(smallNudge.effect).toBeNull();
    expect(smallNudge.state.phase).toBe("idle");
    state = smallNudge.state;

    // Continuing upward into the prefetch threshold triggers a top load.
    const scrollingUp = transitionThreadHistoryAutoLoad(state, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 900,
        viewportSize: 748,
        contentSize: 2_676,
        timestampMs: 1_700,
      }),
      boundary: boundary(),
    });
    expect(scrollingUp.effect).toEqual({ type: "load", target: { kind: "top" } });
    expect(scrollingUp.state.phase).toBe("requesting");
  });

  it("scales base lookahead to short scroll ranges and expands during fast upward flings", () => {
    expect(resolveThreadHistoryPrefetchDistance(800, 0)).toBe(1_000);
    expect(resolveThreadHistoryPrefetchDistance(748, 0, 1_928)).toBe(935);
    expect(resolveThreadHistoryPrefetchDistance(748, 0, 600)).toBe(390);
    expect(resolveThreadHistoryPrefetchDistance(800, 3_000)).toBe(2_400);

    // Slow upward scroll at 1700px stays outside the 1000px base threshold.
    const slowBase = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_800, contentSize: 4_400, timestampMs: 1_000 }),
      boundary: boundary(),
    }).state;
    const slowUp = transitionThreadHistoryAutoLoad(slowBase, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_700, contentSize: 4_400, timestampMs: 1_350 }),
      boundary: boundary(),
    });
    expect(slowUp.effect).toBeNull();

    // Fast upward fling (~5000 px/s) expands lookahead and triggers earlier than the 1000px base.
    const fastBase = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 2_200, contentSize: 4_400, timestampMs: 1_000 }),
      boundary: boundary(),
    }).state;
    const fastUp = transitionThreadHistoryAutoLoad(fastBase, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_700, contentSize: 4_400, timestampMs: 1_100 }),
      boundary: boundary(),
    });
    expect(fastUp.effect).toEqual({ type: "load", target: { kind: "top" } });
    expect(fastUp.state.phase).toBe("requesting");
  });

  it("loads top history on explicit intent-up when already resting at offset 0", () => {
    const result = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 600 }),
      boundary: boundary(),
    });
    expect(result.effect).toEqual({ type: "load", target: { kind: "top" } });
    expect(result.state.phase).toBe("requesting");
  });

  it("ignores maintainVisibleContentPosition prepend shifts so they do not trigger downward gap loads", () => {
    const gaps = [{ seamItemId: "gap-below", offset: 8_300 }];
    let state = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_000, contentSize: 4_000, timestampMs: 1_000 }),
      boundary: boundary({ hasMoreHistory: false, gaps }),
    }).state;

    // Prepending 6000px shifts both contentSize and scrollOffset by +6000px; viewport ends at
    // 7800px so the gap at 8300px sits inside the 1000px lookahead if misread as downward scroll.
    const anchored = transitionThreadHistoryAutoLoad(state, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 7_000, contentSize: 10_000, timestampMs: 1_050 }),
      boundary: boundary({ hasMoreHistory: false, leadingItemId: "item-40", gaps }),
    });
    expect(anchored.effect).toBeNull();
    expect(anchored.state.phase).toBe("idle");
  });

  it("loads detached gaps in scroll direction and never lets a visible gap below viewportTop starve top", () => {
    const gaps = [{ seamItemId: "gap-middle", offset: 3_000 }];
    let downState = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 400, contentSize: 8_000, timestampMs: 1_000 }),
      boundary: boundary({ hasMoreHistory: false, gaps }),
    }).state;
    const approachFromAbove = transitionThreadHistoryAutoLoad(downState, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 800, contentSize: 8_000, timestampMs: 1_050 }),
      boundary: boundary({ hasMoreHistory: false, gaps }),
    });
    expect(approachFromAbove.effect).toEqual({
      type: "load",
      target: { kind: "gap", seamItemId: "gap-middle" },
    });

    let upState = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 5_200, contentSize: 8_000, timestampMs: 1_000 }),
      boundary: boundary({ hasMoreHistory: true, gaps }),
    }).state;
    const approachFromBelow = transitionThreadHistoryAutoLoad(upState, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 4_800, contentSize: 8_000, timestampMs: 1_050 }),
      boundary: boundary({ hasMoreHistory: true, gaps }),
    });
    expect(approachFromBelow.effect).toEqual({
      type: "load",
      target: { kind: "gap", seamItemId: "gap-middle" },
    });

    // Fast jump that crosses past a gap in a single scroll event still loads the crossed gap,
    // and unmeasured non-finite gap offsets are ignored safely.
    let crossedState = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 200, contentSize: 8_000, timestampMs: 1_000 }),
      boundary: boundary({
        hasMoreHistory: false,
        gaps: [
          { seamItemId: "gap-unmeasured", offset: Number.NaN },
          { seamItemId: "gap-middle", offset: 3_000 },
        ],
      }),
    }).state;
    const crossedDown = transitionThreadHistoryAutoLoad(crossedState, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 4_500, contentSize: 8_000, timestampMs: 1_050 }),
      boundary: boundary({
        hasMoreHistory: false,
        gaps: [
          { seamItemId: "gap-unmeasured", offset: Number.NaN },
          { seamItemId: "gap-middle", offset: 3_000 },
        ],
      }),
    });
    expect(crossedDown.effect).toEqual({
      type: "load",
      target: { kind: "gap", seamItemId: "gap-middle" },
    });

    // Scrolling up near the top with a visible gap below viewportTop must load top, not the lower gap.
    const nearTop = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 260, contentSize: 4_000, timestampMs: 1_000 }),
      boundary: boundary({
        hasMoreHistory: true,
        gaps: [{ seamItemId: "gap-visible-below-top", offset: 500 }],
      }),
    }).state;
    const upNearTop = transitionThreadHistoryAutoLoad(nearTop, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 180, contentSize: 4_000, timestampMs: 1_080 }),
      boundary: boundary({
        hasMoreHistory: true,
        gaps: [{ seamItemId: "gap-visible-below-top", offset: 500 }],
      }),
    });
    expect(upNearTop.effect).toEqual({ type: "load", target: { kind: "top" } });
  });

  it("waits for layout settle before continuing across pages and bounds consecutive auto-loads", () => {
    let state = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 0, contentSize: 6_000, timestampMs: 1_000 }),
      boundary: boundary({ leadingItemId: "item-100" }),
    }).state;
    expect(state.phase).toBe("idle");

    const started = transitionThreadHistoryAutoLoad(state, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 6_000, timestampMs: 1_050 }),
      boundary: boundary({ leadingItemId: "item-100" }),
    });
    expect(started.effect).toEqual({ type: "load", target: { kind: "top" } });
    expect(started.state.phase).toBe("requesting");
    state = started.state;

    for (let page = 2; page <= THREAD_HISTORY_MAX_CONSECUTIVE_AUTO_LOADS + 1; page += 1) {
      const loading = transitionThreadHistoryAutoLoad(state, {
        type: "sync",
        viewport: viewport({ scrollOffset: 0, contentSize: 6_000, timestampMs: 1_100 + page }),
        boundary: boundary({ loading: true, leadingItemId: "item-100" }),
      });
      expect(loading.state.phase).toBe("loading");
      const settled = transitionThreadHistoryAutoLoad(loading.state, {
        type: "sync",
        viewport: viewport({
          scrollOffset: 0,
          contentSize: 6_000 + page * 1_000,
          timestampMs: 1_200 + page,
        }),
        boundary: boundary({ loading: false, leadingItemId: `item-${100 - page * 10}` }),
      });
      expect(settled.state.phase).toBe("settling");
      const laidOut = transitionThreadHistoryAutoLoad(settled.state, {
        type: "layout-settled",
        viewport: viewport({
          scrollOffset: 0,
          contentSize: 6_000 + page * 1_000,
          timestampMs: 1_250 + page,
        }),
        boundary: boundary({ loading: false, leadingItemId: `item-${100 - page * 10}` }),
      });
      if (page <= THREAD_HISTORY_MAX_CONSECUTIVE_AUTO_LOADS) {
        expect(laidOut.effect).toEqual({ type: "load", target: { kind: "top" } });
        expect(laidOut.state.phase).toBe("requesting");
      } else {
        expect(laidOut.effect).toBeNull();
        expect(laidOut.state.phase).toBe("idle");
      }
      state = laidOut.state;
    }
  });

  it("cancels automatic continuation on user scroll reversal", () => {
    const requesting = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 1_000 }),
      boundary: boundary(),
    }).state;
    const reversed = transitionThreadHistoryAutoLoad(requesting, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 120, contentSize: 2_000, timestampMs: 1_050 }),
      boundary: boundary(),
    });
    const loading = transitionThreadHistoryAutoLoad(reversed.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 120, contentSize: 2_000, timestampMs: 1_080 }),
      boundary: boundary({ loading: true }),
    });
    expect(loading.state.phase).toBe("loading");
    const settling = transitionThreadHistoryAutoLoad(loading.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 120, contentSize: 2_000, timestampMs: 1_120 }),
      boundary: boundary({ loading: false, leadingItemId: "item-80" }),
    });
    expect(settling.state.phase).toBe("settling");
    const settled = transitionThreadHistoryAutoLoad(settling.state, {
      type: "layout-settled",
      viewport: viewport({ scrollOffset: 120, contentSize: 2_200, timestampMs: 1_160 }),
      boundary: boundary({ loading: false, leadingItemId: "item-80" }),
    });
    expect(settled.effect).toBeNull();
    expect(settled.state.phase).toBe("idle");
  });

  it("recovers from settling after the settle timeout and clears lastScroll when layout-settled arrives while suppressed", () => {
    const enterSettling = (timestampMs: number) => {
      const requesting = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
        type: "intent-up",
        viewport: viewport({ scrollOffset: 0, contentSize: 1_200, timestampMs }),
        boundary: boundary({ leadingItemId: "item-100" }),
      });
      const settling = transitionThreadHistoryAutoLoad(requesting.state, {
        type: "sync",
        viewport: viewport({ scrollOffset: 0, contentSize: 1_200, timestampMs: timestampMs + 50 }),
        boundary: boundary({ loading: false, leadingItemId: "item-80" }),
      });
      expect(settling.state.phase).toBe("settling");
      return settling.state;
    };

    const settlingState = enterSettling(1_000);
    const timedOutSync = transitionThreadHistoryAutoLoad(settlingState, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 0,
        contentSize: 1_200,
        timestampMs: 1_050 + THREAD_HISTORY_SETTLE_TIMEOUT_MS,
      }),
      boundary: boundary({ leadingItemId: "item-80" }),
    });
    expect(timedOutSync.effect).toBeNull();
    expect(timedOutSync.state.phase).toBe("idle");

    const timedOutIntent = transitionThreadHistoryAutoLoad(settlingState, {
      type: "intent-up",
      viewport: viewport({
        scrollOffset: 0,
        contentSize: 1_200,
        timestampMs: 1_050 + THREAD_HISTORY_SETTLE_TIMEOUT_MS,
      }),
      boundary: boundary({ leadingItemId: "item-80" }),
    });
    expect(timedOutIntent.effect).toEqual({ type: "load", target: { kind: "top" } });
    expect(timedOutIntent.state.phase).toBe("requesting");

    // layout-settled arriving while suppressed must drop lastScroll rather than keep a stale baseline.
    const suppressedSettled = transitionThreadHistoryAutoLoad(settlingState, {
      type: "layout-settled",
      viewport: viewport({
        scrollOffset: 2_400,
        contentSize: 3_200,
        timestampMs: 1_100,
        suppressed: true,
      }),
      boundary: boundary({ leadingItemId: "item-80" }),
    });
    expect(suppressedSettled.effect).toBeNull();
    expect(suppressedSettled.state).toEqual({ phase: "idle", lastScroll: null });
  });

  it("pauses on error, clears when error resolves, and recovers if a load never starts", () => {
    const started = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_000 }),
      boundary: boundary(),
    });
    expect(started.state.phase).toBe("requesting");

    const errored = transitionThreadHistoryAutoLoad(started.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_100 }),
      boundary: boundary({ error: "Network offline" }),
    });
    expect(errored.state.phase).toBe("paused-error");

    const blocked = transitionThreadHistoryAutoLoad(errored.state, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_200 }),
      boundary: boundary({ error: "Network offline" }),
    });
    expect(blocked.effect).toBeNull();
    expect(blocked.state.phase).toBe("paused-error");

    const cleared = transitionThreadHistoryAutoLoad(blocked.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_300 }),
      boundary: boundary({ error: null }),
    });
    expect(cleared.state.phase).toBe("idle");

    const stuck = transitionThreadHistoryAutoLoad(cleared.state, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_400 }),
      boundary: boundary(),
    });
    expect(stuck.state.phase).toBe("requesting");

    const timedOut = transitionThreadHistoryAutoLoad(stuck.state, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 0,
        contentSize: 600,
        timestampMs: 1_400 + THREAD_HISTORY_LOAD_START_TIMEOUT_MS,
      }),
      boundary: boundary(),
    });
    expect(timedOut.state.phase).toBe("idle");
    const recoveredOnIntent = transitionThreadHistoryAutoLoad(stuck.state, {
      type: "intent-up",
      viewport: viewport({
        scrollOffset: 0,
        contentSize: 600,
        timestampMs: 1_400 + THREAD_HISTORY_LOAD_START_TIMEOUT_MS,
      }),
      boundary: boundary(),
    });
    expect(recoveredOnIntent.effect).toEqual({ type: "load", target: { kind: "top" } });
    expect(transitionThreadHistoryAutoLoad(stuck.state, { type: "reset" }).state).toEqual(
      INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
    );
  });

  it("drops stale scroll baseline across suppressed restores and manual content resizes", () => {
    const preRestore = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 2_400, contentSize: 3_200, timestampMs: 1_000 }),
      boundary: boundary(),
    }).state;
    const suppressed = transitionThreadHistoryAutoLoad(preRestore, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 2_400,
        contentSize: 3_200,
        timestampMs: 1_050,
        suppressed: true,
      }),
      boundary: boundary(),
    }).state;
    expect(suppressed).toEqual({ phase: "idle", lastScroll: null });
    // After restore lands near top without emitting a scroll event, scrolling down must not
    // compare against the pre-restore 2400px offset and trigger a top load.
    const postRestore = transitionThreadHistoryAutoLoad(suppressed, {
      type: "sync",
      viewport: viewport({ scrollOffset: 100, contentSize: 3_200, timestampMs: 1_100 }),
      boundary: boundary(),
    }).state;
    const scrollDownAfterRestore = transitionThreadHistoryAutoLoad(postRestore, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 200, contentSize: 3_200, timestampMs: 1_150 }),
      boundary: boundary(),
    });
    expect(scrollDownAfterRestore.effect).toBeNull();

    // If a manual load grows contentSize during sync before scroll anchoring runs, the next
    // anchored scroll re-seeds lastScroll rather than reading a phantom downward jump into 8300px.
    const gaps = [{ seamItemId: "gap-below", offset: 8_300 }];
    const beforeManualSync = transitionThreadHistoryAutoLoad(
      INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
      {
        type: "scroll",
        viewport: viewport({ scrollOffset: 1_000, contentSize: 4_000, timestampMs: 2_000 }),
        boundary: boundary({ hasMoreHistory: false, gaps }),
      },
    ).state;
    const afterManualSync = transitionThreadHistoryAutoLoad(beforeManualSync, {
      type: "sync",
      viewport: viewport({ scrollOffset: 1_000, contentSize: 10_000, timestampMs: 2_050 }),
      boundary: boundary({ hasMoreHistory: false, leadingItemId: "item-40", gaps }),
    }).state;
    expect(afterManualSync).toEqual({ phase: "idle", lastScroll: null });
    const anchoredScroll = transitionThreadHistoryAutoLoad(afterManualSync, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 7_000, contentSize: 10_000, timestampMs: 2_100 }),
      boundary: boundary({ hasMoreHistory: false, leadingItemId: "item-40", gaps }),
    });
    expect(anchoredScroll.effect).toBeNull();
  });

  it("ignores iOS top and bottom rubber-band overscroll rebound", () => {
    // Bottom overscroll rebound (maxScroll + 60 -> maxScroll) must not trigger an upward top load.
    const bottomOverscrolled = transitionThreadHistoryAutoLoad(
      INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
      {
        type: "scroll",
        viewport: viewport({
          scrollOffset: 460,
          viewportSize: 800,
          contentSize: 1_200,
          timestampMs: 1_000,
        }),
        boundary: boundary({ hasMoreHistory: true }),
      },
    ).state;
    const bottomRebound = transitionThreadHistoryAutoLoad(bottomOverscrolled, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 400,
        viewportSize: 800,
        contentSize: 1_200,
        timestampMs: 1_080,
      }),
      boundary: boundary({ hasMoreHistory: true }),
    });
    expect(bottomRebound.effect).toBeNull();

    // Top overscroll rebound (-40 -> 0) during an active upward load must not cancel continuation.
    const topPull = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({
        scrollOffset: -40,
        viewportSize: 800,
        contentSize: 4_000,
        timestampMs: 2_000,
      }),
      boundary: boundary({ hasMoreHistory: true }),
    });
    expect(topPull.effect).toEqual({ type: "load", target: { kind: "top" } });
    const topRebound = transitionThreadHistoryAutoLoad(topPull.state, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 0,
        viewportSize: 800,
        contentSize: 4_000,
        timestampMs: 2_060,
      }),
      boundary: boundary({ hasMoreHistory: true, loading: true }),
    });
    expect(topRebound.state.phase).toBe("loading");
    if (topRebound.state.phase === "loading") {
      expect(topRebound.state.continueDirection).toBe("up");
    }
  });
});
