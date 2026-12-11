// @effect-diagnostics nodeBuiltinImport:off - node:sqlite seeds real runtime-state.sqlite fixtures for reader tests.
import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import type { ProviderUsageInstance } from "@t3tools/provider-core/server/usage";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { AcpRegistrySettings } from "../settings.ts";
import { isMiniMaxCodeInstance } from "./minimaxIdentity.ts";
import { minimaxRateModel, minimaxUsageReader } from "./minimaxUsage.ts";

const settings = (overrides: Partial<AcpRegistrySettings> = {}): AcpRegistrySettings => ({
  source: "registry",
  enabled: true,
  agentId: "minimax-code",
  commandPath: "",
  commandArgs: [],
  authMethodId: "",
  distribution: "auto",
  customModels: [],
  ...overrides,
});

const makeInstance = (
  id: string,
  config: AcpRegistrySettings | undefined,
  environment: NodeJS.ProcessEnv = {},
  configured = true,
): ProviderUsageInstance<AcpRegistrySettings> => ({
  instanceId: ProviderInstanceId.make(id),
  configured,
  config,
  environment,
});

const scanReader = (() => {
  if (minimaxUsageReader.kind !== "scan") {
    throw new Error("minimaxUsageReader must be a scan reader");
  }
  return minimaxUsageReader;
})();

const WINDOW_START_MS = Date.parse("2026-08-01T00:00:00.000Z");

function seedMiniMaxDb(
  dbPath: string,
  rows: ReadonlyArray<{
    readonly sessionId: string;
    readonly model: string | null;
    readonly ts: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly reasoningTokens?: number;
    readonly cacheReadTokens?: number;
    readonly cacheWriteTokens?: number;
    readonly costUsd?: number | null;
  }>,
): void {
  const db = new NodeSqlite.DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE local_runtime_token_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        agent_name TEXT NOT NULL,
        framework_type TEXT NOT NULL,
        turn_id TEXT,
        model TEXT,
        ts INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        reasoning_tokens INTEGER NOT NULL,
        cache_read_tokens INTEGER NOT NULL,
        cache_write_tokens INTEGER NOT NULL,
        cost_usd REAL,
        raw TEXT
      )
    `);
    const insert = db.prepare(`
      INSERT INTO local_runtime_token_usage (
        session_id, agent_name, framework_type, turn_id, model, ts,
        input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_write_tokens, cost_usd, raw
      ) VALUES (?, 'mavis', 'pi-agent', 'turn-1', ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `);
    for (const row of rows) {
      insert.run(
        row.sessionId,
        row.model,
        row.ts,
        row.inputTokens,
        row.outputTokens,
        row.reasoningTokens ?? 0,
        row.cacheReadTokens ?? 0,
        row.cacheWriteTokens ?? 0,
        row.costUsd ?? 0,
      );
    }
  } finally {
    db.close();
  }
}

describe("isMiniMaxCodeInstance", () => {
  it("matches registry and local MiniMax Code configurations", () => {
    expect(isMiniMaxCodeInstance(settings({ agentId: "minimax-code" }))).toBe(true);
    expect(isMiniMaxCodeInstance(settings({ agentId: "mcode" }))).toBe(true);
    expect(
      isMiniMaxCodeInstance(settings({ source: "local", commandPath: "/usr/local/bin/mcode" })),
    ).toBe(true);
    expect(
      isMiniMaxCodeInstance(
        settings({
          source: "local",
          commandPath: "node",
          commandArgs: ["C:\\repo\\node_modules\\@minimax-ai\\code\\bin\\mcode.js"],
        }),
      ),
    ).toBe(true);
    expect(isMiniMaxCodeInstance(settings({ agentId: "factory-droid" }))).toBe(false);
    expect(
      isMiniMaxCodeInstance(settings({ source: "local", commandPath: "/usr/local/bin/dsh" })),
    ).toBe(false);
  });
});

describe("minimaxRateModel", () => {
  it("strips the provider prefix when present", () => {
    expect(minimaxRateModel("minimax/MiniMax-M4")).toBe("MiniMax-M4");
    expect(minimaxRateModel("MiniMax-M4")).toBe("MiniMax-M4");
  });
});

describe("minimaxUsageReader", () => {
  it("declares scan kind for the minimax provider", () => {
    expect(scanReader.provider).toBe("minimax");
  });

  it.effect("returns [] when given no instances or only non-MiniMax instances", () =>
    Effect.gen(function* () {
      const empty = yield* scanReader.scan({
        instances: [],
        settings: {} as never,
        windowStartMs: WINDOW_START_MS,
        retentionCutoffMs: 0,
        awaitRefresh: false,
      });
      expect(empty).toEqual([]);

      const other = yield* scanReader.scan({
        instances: [makeInstance("droid-1", settings({ agentId: "factory-droid" }))],
        settings: {} as never,
        windowStartMs: WINDOW_START_MS,
        retentionCutoffMs: 0,
        awaitRefresh: false,
      });
      expect(other).toEqual([]);
    }).pipe(
      Effect.provide(NodeServices.layer),
      Effect.provideService(HostProcess.HomeDirectory, "/tmp/unused-home"),
    ),
  );

  it.effect("returns files: null when runtime-state.sqlite does not exist", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "minimax-usage-missing-" });

      const scans = yield* scanReader
        .scan({
          instances: [makeInstance("minimax-1", settings())],
          settings: {} as never,
          windowStartMs: WINDOW_START_MS,
          retentionCutoffMs: 0,
          awaitRefresh: false,
        })
        .pipe(Effect.provideService(HostProcess.HomeDirectory, home));

      expect(scans).toEqual([
        {
          dir: path.join(home, ".minimax", "v2", "sqlite"),
          files: null,
        },
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "reads local_runtime_token_usage rows, filters by window, clamps reasoning, and ignores zero reported cost",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "minimax-usage-reader-" });
        const dataDir = path.join(home, "custom-minimax");
        const sqliteDir = path.join(dataDir, "v2", "sqlite");
        yield* fileSystem.makeDirectory(sqliteDir, { recursive: true });
        const dbPath = path.join(sqliteDir, "runtime-state.sqlite");

        const beforeWindowTs = Date.parse("2026-07-31T23:59:59.000Z");
        const firstInWindowTs = Date.parse("2026-08-10T10:00:00.000Z");
        const secondInWindowTs = Date.parse("2026-08-10T11:00:00.000Z");

        seedMiniMaxDb(dbPath, [
          {
            sessionId: "mvs_old",
            model: "minimax/MiniMax-M4",
            ts: beforeWindowTs,
            inputTokens: 999,
            outputTokens: 111,
          },
          {
            sessionId: "mvs_a6dd9afe",
            model: "minimax/MiniMax-M4",
            ts: firstInWindowTs,
            inputTokens: 1_608,
            outputTokens: 201,
            reasoningTokens: 500,
            cacheReadTokens: 23_552,
            cacheWriteTokens: 128,
            costUsd: 0,
          },
          {
            sessionId: "mvs_a6dd9afe",
            model: "MiniMax-M4",
            ts: secondInWindowTs,
            inputTokens: 500,
            outputTokens: 100,
            reasoningTokens: 40,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: 0.042,
          },
          {
            sessionId: "mvs_empty",
            model: "minimax/MiniMax-M4",
            ts: secondInWindowTs,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
          },
        ]);

        const scans = yield* scanReader
          .scan({
            instances: [
              makeInstance("minimax-1", settings(), { MINIMAX_DATA_DIR: dataDir }),
              // Second instance pointing at the same dataDir via MAVIS_DATA_DIR must dedupe.
              makeInstance("minimax-2", settings({ source: "local", commandPath: "mcode" }), {
                MAVIS_DATA_DIR: dataDir,
              }),
            ],
            settings: {} as never,
            windowStartMs: WINDOW_START_MS,
            retentionCutoffMs: 0,
            awaitRefresh: false,
          })
          .pipe(Effect.provideService(HostProcess.HomeDirectory, home));

        expect(scans).toHaveLength(1);
        expect(scans[0]!.dir).toBe(sqliteDir);
        expect(scans[0]!.files).toEqual([
          {
            path: dbPath,
            records: [
              {
                provider: "minimax",
                timestampMs: firstInWindowTs,
                model: "minimax/MiniMax-M4",
                rateModel: "MiniMax-M4",
                sessionId: "mvs_a6dd9afe",
                totals: {
                  uncachedInputTokens: 1_608,
                  cachedInputTokens: 23_552,
                  cacheCreationTokens: 128,
                  outputTokens: 201,
                  reasoningTokens: 201,
                },
                reportedCostUsd: null,
                speed: "standard",
                dedupeKey: "minimax:mvs_a6dd9afe:2",
              },
              {
                provider: "minimax",
                timestampMs: secondInWindowTs,
                model: "MiniMax-M4",
                sessionId: "mvs_a6dd9afe",
                totals: {
                  uncachedInputTokens: 500,
                  cachedInputTokens: 0,
                  cacheCreationTokens: 0,
                  outputTokens: 100,
                  reasoningTokens: 40,
                },
                reportedCostUsd: 0.042,
                speed: "standard",
                dedupeKey: "minimax:mvs_a6dd9afe:3",
              },
            ],
          },
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
