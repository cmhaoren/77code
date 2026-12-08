import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createMemoryStorage } from "./lib/storage";

const THREAD_KEY = "environment-a:parent-thread";
const CHILD_A = "child-a";
const CHILD_B = "child-b";
const BASE_RECORD = {
  pausedAt: "2026-01-02T03:04:05.000Z",
  pausedChildIds: [] as ReadonlyArray<string>,
  failedPauseByChildId: {},
  failedResumeByChildId: {},
};

type StoreModule = typeof import("./squadControlStore");

let storage = createMemoryStorage();

async function importStore(): Promise<StoreModule> {
  vi.resetModules();
  vi.stubGlobal("window", { localStorage: storage });
  return import("./squadControlStore");
}

describe("squadControlStore", () => {
  beforeEach(() => {
    storage = createMemoryStorage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists a paused record across a reload", async () => {
    const { getSquadPausedRecord, useSquadControlStore } = await importStore();
    const record = {
      ...BASE_RECORD,
      pausedChildIds: [CHILD_A, CHILD_B],
    };
    useSquadControlStore.getState().markSquadPaused(THREAD_KEY, record);

    expect(getSquadPausedRecord(useSquadControlStore.getState(), THREAD_KEY)).toEqual(record);

    const reloaded = await importStore();
    expect(getSquadPausedRecord(reloaded.useSquadControlStore.getState(), THREAD_KEY)).toEqual(
      record,
    );
  });

  it("keeps child pause failures until the next pause attempt replaces them", async () => {
    const { getSquadPausedRecord, useSquadControlStore } = await importStore();
    const store = useSquadControlStore.getState();
    store.markSquadPaused(THREAD_KEY, { ...BASE_RECORD, pausedChildIds: [CHILD_A] });

    store.recordPauseFailures(THREAD_KEY, { [CHILD_A]: "interrupt rejected" });
    expect(
      getSquadPausedRecord(useSquadControlStore.getState(), THREAD_KEY)?.failedPauseByChildId,
    ).toEqual({ [CHILD_A]: "interrupt rejected" });

    store.markSquadPaused(THREAD_KEY, {
      ...BASE_RECORD,
      pausedChildIds: [CHILD_A, CHILD_B],
    });
    store.recordPauseFailures(THREAD_KEY, { [CHILD_B]: "still running" });
    expect(
      getSquadPausedRecord(useSquadControlStore.getState(), THREAD_KEY)?.failedPauseByChildId,
    ).toEqual({ [CHILD_B]: "still running" });
  });

  it("keeps the paused state when only some members resume", async () => {
    const { getSquadPausedRecord, useSquadControlStore } = await importStore();
    const store = useSquadControlStore.getState();
    store.markSquadPaused(THREAD_KEY, {
      ...BASE_RECORD,
      pausedChildIds: [CHILD_A, CHILD_B],
    });

    store.recordResumeOutcome(THREAD_KEY, {
      succeededIds: [CHILD_A],
      failedById: { [CHILD_B]: "resume rejected" },
      clearIfAllResumed: true,
    });

    const record = getSquadPausedRecord(useSquadControlStore.getState(), THREAD_KEY);
    expect(record).not.toBeNull();
    expect(record?.pausedAt).toBe(BASE_RECORD.pausedAt);
    expect(record?.pausedChildIds).toEqual([CHILD_B]);
    expect(record?.failedResumeByChildId).toEqual({ [CHILD_B]: "resume rejected" });
  });

  it("clears the paused state once every member resumed without failures", async () => {
    const { getSquadPausedRecord, useSquadControlStore } = await importStore();
    const store = useSquadControlStore.getState();
    store.markSquadPaused(THREAD_KEY, {
      ...BASE_RECORD,
      pausedChildIds: [CHILD_A, CHILD_B],
    });
    store.recordResumeOutcome(THREAD_KEY, {
      succeededIds: [CHILD_A],
      failedById: { [CHILD_B]: "resume rejected" },
      clearIfAllResumed: true,
    });

    store.recordResumeOutcome(THREAD_KEY, {
      succeededIds: [CHILD_B],
      failedById: {},
      clearIfAllResumed: true,
    });

    expect(getSquadPausedRecord(useSquadControlStore.getState(), THREAD_KEY)).toBeNull();
  });

  it("keeps the paused state when the caller does not ask to clear it", async () => {
    const { getSquadPausedRecord, useSquadControlStore } = await importStore();
    const store = useSquadControlStore.getState();
    store.markSquadPaused(THREAD_KEY, { ...BASE_RECORD, pausedChildIds: [CHILD_A] });

    store.recordResumeOutcome(THREAD_KEY, {
      succeededIds: [CHILD_A],
      failedById: {},
      clearIfAllResumed: false,
    });

    expect(getSquadPausedRecord(useSquadControlStore.getState(), THREAD_KEY)).toEqual({
      ...BASE_RECORD,
      pausedChildIds: [],
    });
  });

  it("clears a paused record explicitly", async () => {
    const { getSquadPausedRecord, useSquadControlStore } = await importStore();
    const store = useSquadControlStore.getState();
    store.markSquadPaused(THREAD_KEY, { ...BASE_RECORD, pausedChildIds: [CHILD_A] });

    store.clearSquadPaused(THREAD_KEY);

    expect(getSquadPausedRecord(useSquadControlStore.getState(), THREAD_KEY)).toBeNull();
  });

  it("shares an atomic in-memory busy lock per threadKey across controllers without persisting it", async () => {
    const { useSquadControlStore } = await importStore();
    const store = useSquadControlStore.getState();

    expect(store.tryAcquireBusy(THREAD_KEY, "resume")).toBe(true);
    expect(store.tryAcquireBusy(THREAD_KEY, "resume")).toBe(false);
    expect(store.tryAcquireBusy(THREAD_KEY, "pause")).toBe(false);
    expect(useSquadControlStore.getState().busyByThreadKey[THREAD_KEY]).toBe("resume");

    store.releaseBusy(THREAD_KEY);
    expect(useSquadControlStore.getState().busyByThreadKey[THREAD_KEY]).toBeUndefined();
    expect(store.tryAcquireBusy(THREAD_KEY, "commander")).toBe(true);
    store.releaseBusy(THREAD_KEY);
  });
});
