import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

const SQUAD_CONTROL_STORAGE_KEY = "t3code:squad-control:v1";

export type SquadControlBusyAction = "pause" | "resume" | "swap" | "commander" | null;

export interface SquadPausedRecord {
  readonly pausedAt: string;
  readonly pausedChildIds: ReadonlyArray<string>;
  readonly failedPauseByChildId: Readonly<Record<string, string>>;
  readonly failedResumeByChildId: Readonly<Record<string, string>>;
}

interface SquadResumeOutcomeInput {
  readonly succeededIds: ReadonlyArray<string>;
  readonly failedById: Readonly<Record<string, string>>;
  readonly clearIfAllResumed: boolean;
}

interface SquadControlStoreState {
  readonly byThreadKey: Readonly<Record<string, SquadPausedRecord>>;
  readonly busyByThreadKey: Readonly<Record<string, Exclude<SquadControlBusyAction, null>>>;
  readonly markSquadPaused: (threadKey: string, record: SquadPausedRecord) => void;
  readonly recordPauseFailures: (
    threadKey: string,
    failures: Readonly<Record<string, string>>,
  ) => void;
  readonly recordResumeOutcome: (threadKey: string, input: SquadResumeOutcomeInput) => void;
  readonly clearSquadPaused: (threadKey: string) => void;
  readonly tryAcquireBusy: (
    threadKey: string,
    action: Exclude<SquadControlBusyAction, null>,
  ) => boolean;
  readonly releaseBusy: (threadKey: string) => void;
}

export function getSquadPausedRecord(
  state: Pick<SquadControlStoreState, "byThreadKey">,
  threadKey: string,
): SquadPausedRecord | null {
  return state.byThreadKey[threadKey] ?? null;
}

function withoutKey(
  byThreadKey: Readonly<Record<string, SquadPausedRecord>>,
  threadKey: string,
): Readonly<Record<string, SquadPausedRecord>> {
  const { [threadKey]: _removed, ...rest } = byThreadKey;
  return rest;
}

export const useSquadControlStore = create<SquadControlStoreState>()(
  persist(
    (set, get) => ({
      byThreadKey: {},
      busyByThreadKey: {},
      markSquadPaused: (threadKey, record) =>
        set((state) => {
          if (threadKey.length === 0) return state;
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: record,
            },
          };
        }),
      recordPauseFailures: (threadKey, failures) =>
        set((state) => {
          const current = getSquadPausedRecord(state, threadKey);
          if (current === null) return state;
          const failedPauseByChildId: Record<string, string> = { ...failures };
          if (
            Object.keys(current.failedPauseByChildId).length === 0 &&
            Object.keys(failedPauseByChildId).length === 0
          ) {
            return state;
          }
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: {
                ...current,
                failedPauseByChildId,
              },
            },
          };
        }),
      recordResumeOutcome: (threadKey, input) =>
        set((state) => {
          const current = getSquadPausedRecord(state, threadKey);
          if (current === null) return state;
          const succeeded = new Set(input.succeededIds);
          const pausedChildIds = current.pausedChildIds.filter((id) => !succeeded.has(id));
          const failedPauseByChildId = Object.fromEntries(
            Object.entries(current.failedPauseByChildId).filter(([id]) => !succeeded.has(id)),
          );
          const failedResumeByChildId: Record<string, string> = Object.fromEntries(
            Object.entries(current.failedResumeByChildId).filter(([id]) => !succeeded.has(id)),
          );
          for (const [id, reason] of Object.entries(input.failedById)) {
            if (!succeeded.has(id)) {
              failedResumeByChildId[id] = reason;
            }
          }
          const hasResumeFailures = Object.keys(failedResumeByChildId).length > 0;
          if (input.clearIfAllResumed && pausedChildIds.length === 0 && !hasResumeFailures) {
            return { byThreadKey: withoutKey(state.byThreadKey, threadKey) };
          }
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: {
                pausedAt: current.pausedAt,
                pausedChildIds,
                failedPauseByChildId,
                failedResumeByChildId,
              },
            },
          };
        }),
      clearSquadPaused: (threadKey) =>
        set((state) => {
          if (getSquadPausedRecord(state, threadKey) === null) return state;
          return { byThreadKey: withoutKey(state.byThreadKey, threadKey) };
        }),
      tryAcquireBusy: (threadKey, action) => {
        if (threadKey.length === 0) return false;
        if (get().busyByThreadKey[threadKey] !== undefined) return false;
        set((state) => ({
          busyByThreadKey: {
            ...state.busyByThreadKey,
            [threadKey]: action,
          },
        }));
        return true;
      },
      releaseBusy: (threadKey) =>
        set((state) => {
          if (state.busyByThreadKey[threadKey] === undefined) return state;
          const { [threadKey]: _removed, ...rest } = state.busyByThreadKey;
          return { busyByThreadKey: rest };
        }),
    }),
    {
      name: SQUAD_CONTROL_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ byThreadKey: state.byThreadKey }),
    },
  ),
);

export function useSquadPausedRecord(threadKey: string | null): SquadPausedRecord | null {
  return useSquadControlStore((state) =>
    threadKey === null ? null : getSquadPausedRecord(state, threadKey),
  );
}

export function useSquadControlBusy(threadKey: string | null): SquadControlBusyAction {
  return useSquadControlStore((state) =>
    threadKey === null ? null : (state.busyByThreadKey[threadKey] ?? null),
  );
}
