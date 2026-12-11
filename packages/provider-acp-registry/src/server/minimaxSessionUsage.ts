import type { OrchestrationV2ProviderTurn, TurnTokenUsage } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveMiniMaxDataDir, resolveMiniMaxRuntimeStateDbPath } from "./minimaxIdentity.ts";

/** MiniMax Code's `input_tokens` excludes cache traffic; `TurnTokenUsage.inputTokens` sums all three. */
const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const MiniMaxSessionUsageSnapshot = Schema.Struct({
  uncachedInputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  cacheReadTokens: NonNegativeInt,
  cacheCreationTokens: NonNegativeInt,
  thinkingTokens: NonNegativeInt,
  assistantActiveTimeMs: NonNegativeInt,
});
export type MiniMaxSessionUsageSnapshot = typeof MiniMaxSessionUsageSnapshot.Type;

const MINIMAX_SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

const decodeSnapshot = Schema.decodeUnknownOption(MiniMaxSessionUsageSnapshot);

const clampCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;

/**
 * Reads one MiniMax Code session's cumulative counters.
 *
 * A missing, unreadable, or schema-incompatible database reads as `null`;
 * callers treat that as "no usage", never as an error.
 */
export const readMiniMaxSessionUsage = Effect.fn("readMiniMaxSessionUsage")(function* (input: {
  readonly sessionId: string;
  readonly environment?: NodeJS.ProcessEnv | undefined;
}): Effect.fn.Return<MiniMaxSessionUsageSnapshot | null, never, FileSystem.FileSystem | Path.Path> {
  const sessionId = input.sessionId.trim();
  if (
    !MINIMAX_SESSION_ID_PATTERN.test(sessionId) ||
    sessionId === "." ||
    sessionId === ".." ||
    sessionId.includes("..")
  ) {
    return null;
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const dataDir = resolveMiniMaxDataDir(input.environment ?? process.env, homeDirectory, path);
  const dbPath = resolveMiniMaxRuntimeStateDbPath(dataDir, path);

  const info = yield* fileSystem.stat(dbPath).pipe(Effect.orElseSucceed(() => null));
  if (info === null || info.type !== "File") return null;

  return yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe("PRAGMA busy_timeout = 100");
    const tables = yield* sql.unsafe<{ readonly name: unknown }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'local_runtime_token_usage'",
    );
    if (tables.length === 0) return null;

    const rows = yield* sql.unsafe<{
      readonly calls: unknown;
      readonly input_tokens: unknown;
      readonly output_tokens: unknown;
      readonly cache_read_tokens: unknown;
      readonly cache_write_tokens: unknown;
      readonly reasoning_tokens: unknown;
    }>(
      `SELECT
         COUNT(*) AS calls,
         COALESCE(SUM(input_tokens), 0) AS input_tokens,
         COALESCE(SUM(output_tokens), 0) AS output_tokens,
         COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
         COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
         COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens
       FROM local_runtime_token_usage
       WHERE session_id = ?`,
      [sessionId],
    );

    const row = rows[0];
    if (row === undefined || clampCount(row.calls) === 0) return null;

    const outputTokens = clampCount(row.output_tokens);
    const snapshot = decodeSnapshot({
      uncachedInputTokens: clampCount(row.input_tokens),
      outputTokens,
      cacheReadTokens: clampCount(row.cache_read_tokens),
      cacheCreationTokens: clampCount(row.cache_write_tokens),
      thinkingTokens: Math.min(outputTokens, clampCount(row.reasoning_tokens)),
      assistantActiveTimeMs: 0,
    });
    return Option.isSome(snapshot) ? snapshot.value : null;
  }).pipe(
    (read) => Effect.flatMap(SqlClient.SqlClient, (sql) => sql.withTransaction(read)),
    NodeSqliteClient.readOnly,
    Effect.provide(
      NodeSqliteClient.layer({ filename: dbPath, readonly: true, readerWorker: true }),
    ),
    Effect.catchCause(() => Effect.succeed(null)),
  );
});

/** Diffs before/after cumulative MiniMax counters into one turn; clamps negative deltas to zero. */
export function diffMiniMaxSessionUsageToTurnTokenUsage(
  before: MiniMaxSessionUsageSnapshot | null | undefined,
  after: MiniMaxSessionUsageSnapshot | null | undefined,
  input: {
    readonly hasSubagents: boolean;
    readonly terminalStatus: OrchestrationV2ProviderTurn["status"];
  },
): TurnTokenUsage | undefined {
  if (after == null) return undefined;
  const delta = (pick: (snapshot: MiniMaxSessionUsageSnapshot) => number): number =>
    Math.max(0, pick(after) - (before == null ? 0 : pick(before)));

  const uncachedInputTokens = delta((snapshot) => snapshot.uncachedInputTokens);
  const cacheReadTokens = delta((snapshot) => snapshot.cacheReadTokens);
  const cacheCreationTokens = delta((snapshot) => snapshot.cacheCreationTokens);
  const outputTokens = delta((snapshot) => snapshot.outputTokens);
  const thinkingTokens = delta((snapshot) => snapshot.thinkingTokens);
  if (
    uncachedInputTokens === 0 &&
    cacheReadTokens === 0 &&
    cacheCreationTokens === 0 &&
    outputTokens === 0 &&
    thinkingTokens === 0
  ) {
    return undefined;
  }

  return {
    usageScope: "main_agent",
    usageStatus: input.terminalStatus === "completed" ? "complete" : "partial",
    hasSubagents: input.hasSubagents,
    inputTokens: uncachedInputTokens + cacheReadTokens + cacheCreationTokens,
    cachedInputTokens: cacheReadTokens,
    cacheCreationTokens,
    outputTokens,
    ...(thinkingTokens > 0 ? { reasoningTokens: Math.min(outputTokens, thinkingTokens) } : {}),
  };
}
