import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import type { AntigravityExecutable } from "./AntigravityInstallation.ts";
import {
  antigravityAccountFingerprint,
  antigravityCliUsageWindows,
  antigravityOutputShowsModelTurn,
  antigravitySummaryWindows,
  makeAntigravityUsageProbe,
} from "./antigravityUsageLimits.ts";

const textStream = (text: string) => Stream.make(new TextEncoder().encode(text));

interface SpawnRecord {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Record<string, string | undefined>;
  readonly cwd: string | undefined;
  readonly stagedTokenExists: boolean;
}

function makeStubSpawner(
  handler: (record: SpawnRecord) => {
    readonly stdout?: string;
    readonly stderr?: string;
    readonly exitCode?: number;
  },
) {
  const calls: Array<SpawnRecord> = [];
  const layer = Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      return ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (command._tag !== "StandardCommand") {
            return yield* Effect.die("Unexpected piped command");
          }
          const env = (command.options.env ?? {}) as Record<string, string | undefined>;
          const stagedHome = env.HOME;
          const stagedTokenExists = stagedHome
            ? yield* fs
                .exists(
                  path.join(stagedHome, ".gemini", "antigravity-cli", "antigravity-oauth-token"),
                )
                .pipe(Effect.orElseSucceed(() => false))
            : false;
          const record: SpawnRecord = {
            command: command.command,
            args: command.args.map((arg) => String(arg)),
            env,
            cwd: command.options.cwd,
            stagedTokenExists,
          };
          calls.push(record);
          const reply = handler(record);
          const handle = {
            pid: ChildProcessSpawner.ProcessId(12345),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(reply.exitCode ?? 0)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            stdin: {} as never,
            stdout: textStream(reply.stdout ?? ""),
            stderr: textStream(reply.stderr ?? ""),
            all: textStream(`${reply.stdout ?? ""}${reply.stderr ?? ""}`),
            getInputFd: () => ({}) as never,
            getOutputFd: () => Stream.empty,
          } as unknown as ChildProcessSpawner.ChildProcessHandle;
          return handle;
        }),
      );
    }),
  );
  return { calls, layer };
}

const SAMPLE_USAGE_JSON = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  duration_seconds: 0,
  num_turns: 0,
  usage: { total_tokens: 0 },
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              description: "You have used some of your weekly limit.",
              window: "weekly",
              remaining_fraction: 0.875,
              reset_time: "2026-12-08T06:04:57Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              description: "You have used some of your 5-hour limit.",
              window: "5h",
              remaining_fraction: 0.75,
              reset_time: "2026-12-02T05:00:32Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "2026-12-02T05:00:00Z",
            },
            {
              id: "disabled-bucket",
              name: "Disabled",
              window: "weekly",
              remaining_fraction: 0,
              disabled: true,
            },
          ],
        },
      ],
    },
  },
});

const executableOf = (
  version: string | null,
  executablePath = "/bin/agy",
): AntigravityExecutable => ({
  executablePath,
  version,
  source: "managed",
  managedVersionDirectory: null,
});

const testBaseLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layerDigest,
  Layer.succeed(HostProcess.Platform, "linux"),
);

describe("antigravityUsageLimits", () => {
  it("parses official agy /usage JSON and omits epoch-zero and rolling full-window resets", () => {
    const requestedAt = Date.parse("2026-12-02T00:00:00.000Z");
    const windows = antigravityCliUsageWindows(SAMPLE_USAGE_JSON, requestedAt);
    assert.deepStrictEqual(windows, [
      {
        id: "gemini-weekly",
        label: "Gemini · Weekly",
        kind: "weekly",
        usedPercent: 12.5,
        resetsAt: "2026-12-08T06:04:57.000Z",
        windowDurationMins: 7 * 24 * 60,
      },
      {
        id: "gemini-5h",
        label: "Gemini · 5-hour",
        kind: "session",
        usedPercent: 25,
        resetsAt: "2026-12-02T05:00:32.000Z",
        windowDurationMins: 5 * 60,
      },
      {
        id: "3p-weekly",
        label: "Claude & GPT (shared) · Weekly",
        kind: "weekly",
        usedPercent: 0,
        windowDurationMins: 7 * 24 * 60,
      },
      {
        id: "3p-5h",
        label: "Claude & GPT (shared) · 5-hour",
        kind: "session",
        usedPercent: 0,
        windowDurationMins: 5 * 60,
      },
    ]);
  });

  it("detects accidental model turns in stdout", () => {
    assert.equal(antigravityOutputShowsModelTurn(SAMPLE_USAGE_JSON), false);
    assert.equal(antigravityOutputShowsModelTurn(JSON.stringify({ num_turns: 1 })), true);
    assert.equal(
      antigravityOutputShowsModelTurn(JSON.stringify({ conversation_id: "conv-123" })),
      true,
    );
  });

  it.effect("preserves cliproxy summary windows and account fingerprint helpers", () =>
    Effect.gen(function* () {
      const requestedAt = Date.parse("2026-12-02T00:00:00.000Z");
      const windows = yield* antigravitySummaryWindows(
        {
          groups: [
            {
              displayName: "Gemini",
              buckets: [
                {
                  bucketId: "gemini-5h",
                  window: "5h",
                  remainingFraction: 0.75,
                  resetTime: "2026-12-02T04:00:00Z",
                },
              ],
            },
          ],
        },
        requestedAt,
      );
      assert.equal(windows.length, 1);
      assert.equal(windows[0]?.usedPercent, 25);

      const fp = yield* antigravityAccountFingerprint({ id: "google-user-42" });
      assert.equal(fp.length, 64);
    }).pipe(Effect.provide(testBaseLayer)),
  );

  it.effect(
    "stages profile token into an ephemeral home, strips SSH_AUTH_SOCK, and parses usage",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-02T00:00:00.000Z"));
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profileDir = yield* fs.makeTempDirectoryScoped({ prefix: "ag-profile-" });
        const acpDir = path.join(profileDir, "antigravity-acp");
        yield* fs.makeDirectory(acpDir, { recursive: true });
        yield* fs.writeFileString(path.join(acpDir, "antigravity-oauth-token"), '{"token":{}}');

        const stub = makeStubSpawner(() => ({ stdout: SAMPLE_USAGE_JSON }));
        const probe = yield* makeAntigravityUsageProbe({
          authMethod: "oauth-personal",
          baseEnv: {
            PATH: "/usr/bin",
            SSH_AUTH_SOCK: "/tmp/ssh-agent.sock",
            GEMINI_API_KEY: "should-be-stripped",
            HOME: "/real/home",
            USERPROFILE: "C:\\RealHome",
          },
          profileDirectory: profileDir,
          resolveExecutable: Effect.succeed(executableOf("1.5.20")),
        }).pipe(Effect.provide(stub.layer));

        const limits = yield* probe.probe;
        assert.equal(limits.unavailable, undefined);
        assert.equal(limits.windows.length, 4);
        assert.equal(stub.calls.length, 1);
        const call = stub.calls[0]!;
        assert.deepStrictEqual(call.args.slice(0, 6), [
          "-p",
          "/usage",
          "--output-format",
          "json",
          "--print-timeout",
          "20s",
        ]);
        assert.equal(call.stagedTokenExists, true);
        assert.equal(call.env.SSH_AUTH_SOCK, undefined);
        assert.equal(call.env.GEMINI_API_KEY, undefined);
        assert.equal(call.env.SSH_CONNECTION, "127.0.0.1 0 127.0.0.1 0");
        assert.equal(call.env.AGY_CLI_DISABLE_AUTO_UPDATE, "true");
        assert.equal(call.env.HOME, call.cwd);
        assert.equal(call.env.USERPROFILE, call.cwd);
        // Scoped ephemeral home must be cleaned up after the probe completes.
        assert.equal(yield* fs.exists(call.cwd!), false);
      }).pipe(Effect.scoped, Effect.provide(testBaseLayer)),
  );

  it.effect("falls back to OS keyring env when no profile token file exists", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const profileDir = yield* fs.makeTempDirectoryScoped({ prefix: "ag-profile-empty-" });
      const stub = makeStubSpawner(() => ({ stdout: SAMPLE_USAGE_JSON }));
      const probe = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        baseEnv: {
          PATH: "/usr/bin",
          HOME: "/real/home",
          SSH_CONNECTION: "10.0.0.1 1 10.0.0.2 2",
          SSH_AUTH_SOCK: "/tmp/agent.sock",
        },
        profileDirectory: profileDir,
        resolveExecutable: Effect.succeed(executableOf("1.5.20")),
      }).pipe(Effect.provide(stub.layer));

      const limits = yield* probe.probe;
      assert.equal(limits.unavailable, undefined);
      assert.equal(limits.windows.length, 4);
      assert.equal(stub.calls.length, 1);
      const call = stub.calls[0]!;
      assert.equal(call.stagedTokenExists, false);
      assert.equal(call.env.HOME, "/real/home");
      assert.equal(call.env.GEMINI_HOME, profileDir);
      assert.equal(call.env.SSH_CONNECTION, undefined);
      assert.equal(call.env.SSH_AUTH_SOCK, undefined);
    }).pipe(Effect.scoped, Effect.provide(testBaseLayer)),
  );

  it.effect("blocks agy < 1.1.11 without ever invoking /usage", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const profileDir = yield* fs.makeTempDirectoryScoped({ prefix: "ag-old-" });
      const stub = makeStubSpawner(() => ({ stdout: SAMPLE_USAGE_JSON }));
      const probe = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        baseEnv: {},
        profileDirectory: profileDir,
        resolveExecutable: Effect.succeed(executableOf("1.1.10")),
      }).pipe(Effect.provide(stub.layer));

      const limits = yield* probe.probe;
      assert.equal(limits.unavailable?.reason, "unsupported");
      assert.equal(stub.calls.length, 0);
    }).pipe(Effect.scoped, Effect.provide(testBaseLayer)),
  );

  it.effect("keeps transient --version failures retryable and latches off billed model turns", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const profileDir = yield* fs.makeTempDirectoryScoped({ prefix: "ag-retry-" });
      let versionAttempts = 0;
      let usageAttempts = 0;
      const stub = makeStubSpawner((call) => {
        if (call.args[0] === "--version") {
          versionAttempts++;
          if (versionAttempts === 1) return { exitCode: 1, stderr: "transient error" };
          return { exitCode: 0, stdout: "1.5.20\n" };
        }
        usageAttempts++;
        return { stdout: JSON.stringify({ num_turns: 1, conversation_id: "billed-turn" }) };
      });
      const probe = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        baseEnv: {},
        profileDirectory: profileDir,
        resolveExecutable: Effect.succeed(executableOf(null, "/bin/agy-custom")),
      }).pipe(Effect.provide(stub.layer));

      // First probe: transient --version failure -> retryable probeFailed, NOT cached as unsupported
      const first = yield* probe.probe;
      assert.equal(first.unavailable?.reason, "probeFailed");
      assert.equal(usageAttempts, 0);

      // Second probe: --version succeeds -> /usage returns num_turns > 0 -> latches off permanently
      const second = yield* probe.probe;
      assert.equal(second.unavailable?.reason, "unsupported");
      assert.equal(usageAttempts, 1);

      // Third probe: latched off -> does NOT spawn /usage again
      const third = yield* probe.probe;
      assert.equal(third.unavailable?.reason, "unsupported");
      assert.equal(usageAttempts, 1);
    }).pipe(Effect.scoped, Effect.provide(testBaseLayer)),
  );

  it.effect("skips spawning entirely for API key auth and handles interactive sign-in stderr", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const profileDir = yield* fs.makeTempDirectoryScoped({ prefix: "ag-auth-" });
      const apiStub = makeStubSpawner(() => ({ stdout: SAMPLE_USAGE_JSON }));
      const apiProbe = yield* makeAntigravityUsageProbe({
        authMethod: "gemini-api-key",
        baseEnv: {},
        profileDirectory: profileDir,
        resolveExecutable: Effect.succeed(executableOf("1.5.20")),
      }).pipe(Effect.provide(apiStub.layer));
      const apiLimits = yield* apiProbe.probe;
      assert.equal(apiLimits.unavailable?.reason, "unsupported");
      assert.equal(apiStub.calls.length, 0);

      const signedOutStub = makeStubSpawner(() => ({
        stderr: "Authentication required. Please visit the URL to log in:\nhttps://example.com\n",
      }));
      const signedOutProbe = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        baseEnv: {},
        profileDirectory: profileDir,
        resolveExecutable: Effect.succeed(executableOf("1.5.20")),
      }).pipe(Effect.provide(signedOutStub.layer));
      const signedOutLimits = yield* signedOutProbe.probe;
      assert.equal(signedOutLimits.unavailable?.reason, "probeFailed");
    }).pipe(Effect.scoped, Effect.provide(testBaseLayer)),
  );
});
