// @effect-diagnostics nodeBuiltinImport:off - node:sqlite seeds real runtime-state.sqlite fixtures for session usage tests.
import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import {
  diffMiniMaxSessionUsageToTurnTokenUsage,
  readMiniMaxSessionUsage,
} from "./minimaxSessionUsage.ts";

const SESSION_ID = "mvs_a6dd9afe85bb425eaaddd9f64abbd94d";

function seedSessionDb(dbPath: string): void {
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
      ) VALUES (?, 'mavis', 'pi-agent', 'turn-1', 'minimax/MiniMax-M4', ?, ?, ?, ?, ?, ?, 0, NULL)
    `);
    insert.run(SESSION_ID, 1_000, 1_000, 300, 50, 20_000, 100);
    insert.run(SESSION_ID, 2_000, 500, 200, 30, 10_000, 0);
    insert.run("mvs_other_session", 3_000, 9_999, 9_999, 0, 9_999, 0);
  } finally {
    db.close();
  }
}

it.layer(Layer.mergeAll(NodeServices.layer))("readMiniMaxSessionUsage", (it) => {
  it.effect("aggregates cumulative counters for the requested session only", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dataDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "minimax-sess-usage-" });
      const sqliteDir = path.join(dataDir, "v2", "sqlite");
      yield* fileSystem.makeDirectory(sqliteDir, { recursive: true });
      seedSessionDb(path.join(sqliteDir, "runtime-state.sqlite"));

      const usage = yield* readMiniMaxSessionUsage({
        sessionId: SESSION_ID,
        environment: { MINIMAX_DATA_DIR: dataDir },
      });

      expect(usage).toEqual({
        uncachedInputTokens: 1_500,
        outputTokens: 500,
        cacheReadTokens: 30_000,
        cacheCreationTokens: 100,
        thinkingTokens: 80,
        assistantActiveTimeMs: 0,
      });

      const missingSession = yield* readMiniMaxSessionUsage({
        sessionId: "mvs_nonexistent",
        environment: { MINIMAX_DATA_DIR: dataDir },
      });
      expect(missingSession).toBeNull();
    }),
  );

  it.effect("returns null when the database is missing or sessionId is invalid", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const dataDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "minimax-sess-empty-" });

      const missing = yield* readMiniMaxSessionUsage({
        sessionId: SESSION_ID,
        environment: { MINIMAX_DATA_DIR: dataDir },
      });
      expect(missing).toBeNull();

      const invalid = yield* readMiniMaxSessionUsage({
        sessionId: "../escape",
        environment: { MINIMAX_DATA_DIR: dataDir },
      });
      expect(invalid).toBeNull();
    }),
  );
});

describe("diffMiniMaxSessionUsageToTurnTokenUsage", () => {
  it("computes per-turn deltas including cache traffic in inputTokens", () => {
    const turnUsage = diffMiniMaxSessionUsageToTurnTokenUsage(
      {
        uncachedInputTokens: 1_000,
        outputTokens: 300,
        cacheReadTokens: 20_000,
        cacheCreationTokens: 100,
        thinkingTokens: 50,
        assistantActiveTimeMs: 0,
      },
      {
        uncachedInputTokens: 1_500,
        outputTokens: 500,
        cacheReadTokens: 30_000,
        cacheCreationTokens: 150,
        thinkingTokens: 80,
        assistantActiveTimeMs: 0,
      },
      { hasSubagents: false, terminalStatus: "completed" },
    );

    expect(turnUsage).toEqual({
      usageScope: "main_agent",
      usageStatus: "complete",
      hasSubagents: false,
      inputTokens: 10_550,
      cachedInputTokens: 10_000,
      cacheCreationTokens: 50,
      outputTokens: 200,
      reasoningTokens: 30,
    });
  });

  it("returns undefined when after is missing or no tokens increased", () => {
    const snap = {
      uncachedInputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
      assistantActiveTimeMs: 0,
    };
    expect(
      diffMiniMaxSessionUsageToTurnTokenUsage(snap, null, {
        hasSubagents: false,
        terminalStatus: "completed",
      }),
    ).toBeUndefined();
    expect(
      diffMiniMaxSessionUsageToTurnTokenUsage(snap, snap, {
        hasSubagents: false,
        terminalStatus: "interrupted",
      }),
    ).toBeUndefined();
  });
});
