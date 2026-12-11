import {
  tokenCount,
  totalTokens,
  type ProviderUsageReader,
  type ProviderUsageScan,
  type UsageRecord,
} from "@t3tools/provider-core/server/usage";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import type { AcpRegistrySettings } from "../settings.ts";
import {
  isMiniMaxCodeInstance,
  resolveMiniMaxDataDir,
  resolveMiniMaxRuntimeStateDbPath,
} from "./minimaxIdentity.ts";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * MiniMax Code records model IDs with a provider prefix such as
 * `minimax/MiniMax-M4`. Stripping the prefix allows pricing against bare
 * LiteLLM rate keys while still falling back to the prefixed model ID.
 */
export function minimaxRateModel(model: string): string {
  const trimmed = model.trim();
  const slash = trimmed.indexOf("/");
  return slash === -1 ? trimmed : trimmed.slice(slash + 1);
}

const scanMiniMaxDataDir = Effect.fn("minimaxUsage.scanMiniMaxDataDir")(function* (
  dataDir: string,
  windowStartMs: number,
): Effect.fn.Return<ProviderUsageScan, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dbPath = resolveMiniMaxRuntimeStateDbPath(dataDir, path);
  const sqliteDir = path.dirname(dbPath);

  const info = yield* fileSystem.stat(dbPath).pipe(Effect.orElseSucceed(() => null));
  if (info === null || info.type !== "File") {
    return { dir: sqliteDir, files: null };
  }

  let error = false;
  const records: UsageRecord[] = [];

  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe("PRAGMA busy_timeout = 100");
    const tables = yield* sql.unsafe<{ readonly name: unknown }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'local_runtime_token_usage'",
    );
    if (tables.length === 0) return;

    const rows = yield* sql.unsafe<{
      readonly id: unknown;
      readonly session_id: unknown;
      readonly model: unknown;
      readonly ts: unknown;
      readonly input_tokens: unknown;
      readonly output_tokens: unknown;
      readonly reasoning_tokens: unknown;
      readonly cache_read_tokens: unknown;
      readonly cache_write_tokens: unknown;
      readonly cost_usd: unknown;
    }>(
      `SELECT id, session_id, model, ts, input_tokens, output_tokens,
              reasoning_tokens, cache_read_tokens, cache_write_tokens, cost_usd
       FROM local_runtime_token_usage
       WHERE ts >= ?
       ORDER BY id`,
      [windowStartMs],
    );

    for (const row of rows) {
      const timestampMs =
        typeof row.ts === "number" && Number.isFinite(row.ts) ? Math.trunc(row.ts) : null;
      if (timestampMs === null || timestampMs < windowStartMs) continue;

      const outputTokens = tokenCount(row.output_tokens);
      const totals = {
        uncachedInputTokens: tokenCount(row.input_tokens),
        cachedInputTokens: tokenCount(row.cache_read_tokens),
        cacheCreationTokens: tokenCount(row.cache_write_tokens),
        outputTokens,
        reasoningTokens: Math.min(outputTokens, tokenCount(row.reasoning_tokens)),
      };

      const cost = row.cost_usd;
      // MiniMax Code stores 0 when no local price table is configured; let shared pricing estimate it.
      const reportedCostUsd =
        typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? cost : null;
      if (totalTokens(totals) === 0 && reportedCostUsd === null) continue;

      const sessionId = text(row.session_id);
      const model = text(row.model) || "unknown";
      const rateModel = minimaxRateModel(model);
      const rowId =
        typeof row.id === "number" && Number.isFinite(row.id) ? Math.trunc(row.id) : null;

      records.push({
        provider: "minimax",
        timestampMs,
        model,
        ...(rateModel.length > 0 && rateModel !== model ? { rateModel } : {}),
        sessionId,
        totals,
        reportedCostUsd,
        speed: "standard",
        dedupeKey: rowId === null ? null : `minimax:${sessionId}:${rowId}`,
      });
    }
  }).pipe(
    (read) => Effect.flatMap(SqlClient.SqlClient, (sql) => sql.withTransaction(read)),
    NodeSqliteClient.readOnly,
    Effect.provide(
      NodeSqliteClient.layer({ filename: dbPath, readonly: true, readerWorker: true }),
    ),
    Effect.catchTags({
      SqlError: () => {
        error = true;
        return Effect.void;
      },
    }),
  );

  return {
    dir: sqliteDir,
    files: [{ path: dbPath, records }],
    ...(error
      ? {
          status: "partial" as const,
          message: "Some MiniMax Code history could not be read.",
        }
      : {}),
  };
});

export const minimaxUsageReader: ProviderUsageReader<
  AcpRegistrySettings,
  FileSystem.FileSystem | Path.Path
> = {
  kind: "scan",
  provider: "minimax",
  rateModel: minimaxRateModel,
  scan: Effect.fn("minimaxUsageReader.scan")(function* ({ instances, windowStartMs }) {
    if (instances.length === 0) return [];

    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDirectory = yield* HostProcess.HomeDirectory;

    const dataDirs = new Set<string>();
    for (const instance of instances) {
      // Only MiniMax Code ACP instances (or the unconfigured fallback) own `~/.minimax`.
      if (
        instance.configured &&
        (instance.config === undefined || !isMiniMaxCodeInstance(instance.config))
      ) {
        continue;
      }
      const rawDataDir = resolveMiniMaxDataDir(instance.environment, homeDirectory, path);
      const canonical = yield* fileSystem
        .realPath(rawDataDir)
        .pipe(Effect.orElseSucceed(() => rawDataDir));
      dataDirs.add(canonical);
    }

    if (dataDirs.size === 0) return [];

    return yield* Effect.forEach(
      dataDirs,
      (dataDir) => scanMiniMaxDataDir(dataDir, windowStartMs),
      { concurrency: "unbounded" },
    );
  }),
};
