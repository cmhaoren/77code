import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ServerProviderUsageLimits } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { AcpRegistrySettings } from "../settings.ts";
import { DSH_USAGE_GROUP, readDshUsageLimits } from "./dshUsageLimits.ts";

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
const decodeServerLimits = Schema.decodeUnknownSync(ServerProviderUsageLimits);

const ACP_PATCH_FIXTURE = `
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      apigoto-1:
        displayName: apigoto (Key 1)
        apiKeyEnv: APIGOTO_API_KEY_1
        baseURL: https://api.apigoto.com/v1
      apigoto-2:
        displayName: apigoto (Key 2)
        apiKeyEnv: APIGOTO_API_KEY_2
        baseURL: https://api.apigoto.com/v1
      deepseek-official:
        apiKeyEnv: DEEPSEEK_API_KEY
        baseURL: https://api.deepseek.com/v1
`;

describe("readDshUsageLimits", () => {
  it.effect(
    "reads profile apigoto routes using .credentials.yaml precedence, accounts.json labels, and rolling window percentages",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dsh-limits-" });
        const dshHome = path.join(home, ".dsh");
        const profileDir = path.join(dshHome, "profiles", "acp");
        const accountsDir = path.join(home, ".dsh-apigoto-keys");
        yield* fs.makeDirectory(profileDir, { recursive: true });
        yield* fs.makeDirectory(accountsDir, { recursive: true });

        const secret1 = "sk-apigoto-secret-one-0001";
        const secret2 = "sk-apigoto-secret-two-0002";

        yield* fs.writeFileString(path.join(profileDir, "cordis.patch.yml"), ACP_PATCH_FIXTURE);
        yield* fs.writeFileString(
          path.join(dshHome, ".credentials.yaml"),
          `version: 1\nrefs:\n  APIGOTO_API_KEY_1: "${secret1}"\n`,
        );
        yield* fs.writeFileString(path.join(dshHome, ".env"), `APIGOTO_API_KEY_2="${secret2}"\n`);
        yield* fs.writeFileString(
          path.join(accountsDir, "accounts.json"),
          JSON.stringify({
            version: 1,
            accounts: [
              { id: "a1", label: "cmhaoren 77", key: secret1 },
              { id: "a2", label: "cmhaoren88", key: secret2 },
            ],
          }),
        );

        const seenAuthHeaders: Array<string | undefined> = [];
        const httpClient = HttpClient.make((request) =>
          Effect.sync(() => {
            expect(request.url).toBe("https://api.apigoto.com/v1/usage");
            const auth = request.headers.authorization;
            seenAuthHeaders.push(auth);
            if (auth === `Bearer ${secret1}`) {
              return HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    isValid: true,
                    remaining: 14.91,
                    subscription: {
                      plan_name: "RouterCode PLUS",
                      policy_name: "APIGOTO PLUS",
                      expires_at: "2027-10-27T06:30:45Z",
                      used: 417437.98,
                      limit: 100000000,
                      window_sec: 604800,
                    },
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                ),
              );
            }
            return HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  isValid: true,
                  remaining: 12.7,
                  subscription: {
                    plan_name: "RouterCode PLUS",
                    policy_name: "APIGOTO PLUS",
                    expires_at: "2027-10-27T06:38:09Z",
                    used: 15174146.04,
                    limit: 100000000,
                    window_sec: 604800,
                  },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
            );
          }),
        );

        const settings = decodeSettings({
          source: "local",
          commandPath: "C:\\tools\\dsh.cmd",
          commandArgs: ["--profile", "acp"],
        });

        const result = yield* readDshUsageLimits({
          settings,
          environment: { APIGOTO_API_KEY_1: "sk-env-shadowed-should-lose" },
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.HomeDirectory, home),
              Layer.succeed(HttpClient.HttpClient, httpClient),
            ),
          ),
        );

        expect(seenAuthHeaders).toEqual([`Bearer ${secret1}`, `Bearer ${secret2}`]);
        expect(decodeServerLimits(result.usageLimits)).toEqual(result.usageLimits);
        expect(result.auth).toEqual({ label: "RouterCode PLUS" });
        expect(result.usageLimits.group).toEqual(DSH_USAGE_GROUP);
        expect(result.usageLimits.credentialFingerprint).toMatch(/^[a-f0-9]{64}$/u);
        expect(result.usageLimits.windows).toEqual([
          {
            id: "apigoto-rolling-apigoto-1",
            kind: "weekly",
            label: "Key 1 · cmhaoren 77 · 7d",
            usedPercent: 0.42,
            windowDurationMins: 10080,
            blocksModel: false,
          },
          {
            id: "apigoto-rolling-apigoto-2",
            kind: "weekly",
            label: "Key 2 · cmhaoren88 · 7d",
            usedPercent: 15.17,
            windowDurationMins: 10080,
            blocksModel: false,
          },
        ]);
        const serialized = JSON.stringify(result);
        expect(serialized).not.toContain(secret1);
        expect(serialized).not.toContain(secret2);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "falls back to candidate routes on unparseable YAML, deduplicates identical keys, and survives partial HTTP failure",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dsh-limits-fallback-" });
        const profileDir = path.join(home, ".dsh", "profiles", "desktop");
        yield* fs.makeDirectory(profileDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(profileDir, "cordis.patch.yml"),
          "- id: plugin\n  disabled: !!js '!ctx.get()'\n",
        );

        const httpClient = HttpClient.make((request) =>
          Effect.succeed(
            request.headers.authorization === "Bearer sk-fail"
              ? HttpClientResponse.fromWeb(request, new Response("unauthorized", { status: 401 }))
              : HttpClientResponse.fromWeb(
                  request,
                  new Response(
                    JSON.stringify({
                      subscription: { usedPercent: 42.345, windowSec: 3600 },
                    }),
                    { status: 200, headers: { "content-type": "application/json" } },
                  ),
                ),
          ),
        );

        const result = yield* readDshUsageLimits({
          settings: decodeSettings({
            source: "local",
            commandPath: "C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe",
            commandArgs: [
              "--expose-internals",
              "C:\\Program Files\\DeepSeek Harness\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js",
              "--profile=desktop",
            ],
          }),
          environment: {
            APIGOTO_API_KEY_1: "sk-fail",
            APIGOTO_API_KEY_2: "sk-ok",
            APIGOTO_API_KEY: "sk-ok",
          },
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.HomeDirectory, home),
              Layer.succeed(HttpClient.HttpClient, httpClient),
            ),
          ),
        );

        expect(result.usageLimits.unavailable).toBeUndefined();
        expect(result.usageLimits.windows).toEqual([
          {
            id: "apigoto-rolling-apigoto-2",
            kind: "session",
            label: "apigoto · Key 2 · 1h",
            usedPercent: 42.35,
            windowDurationMins: 60,
            blocksModel: false,
          },
        ]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "returns unsupported when no apigoto keys exist and probeFailed when every route fails",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dsh-limits-empty-" });
        const settings = decodeSettings({
          source: "local",
          commandPath: "dsh.cmd",
          commandArgs: ["--profile", "acp"],
        });

        const noKeys = yield* readDshUsageLimits({ settings, environment: {} }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.HomeDirectory, home),
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make(() => Effect.die("unexpected HTTP call")),
              ),
            ),
          ),
        );
        expect(noKeys.usageLimits).toMatchObject({
          windows: [],
          group: DSH_USAGE_GROUP,
          unavailable: { reason: "unsupported" },
        });

        const allFailed = yield* readDshUsageLimits({
          settings,
          environment: { APIGOTO_API_KEY_1: "sk-bad-secret-value" },
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.HomeDirectory, home),
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make((request) =>
                  Effect.succeed(
                    HttpClientResponse.fromWeb(request, new Response("forbidden", { status: 403 })),
                  ),
                ),
              ),
            ),
          ),
        );
        expect(allFailed.usageLimits).toMatchObject({
          windows: [],
          group: DSH_USAGE_GROUP,
          unavailable: { reason: "probeFailed" },
        });
        expect(JSON.stringify(allFailed)).not.toContain("sk-bad-secret-value");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "reads MiniMax subscription weekly quota alongside apigoto routes and emits only the weekly window",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dsh-limits-minimax-" });
        const dshHome = path.join(home, ".dsh");
        const profileDir = path.join(dshHome, "profiles", "acp");
        yield* fs.makeDirectory(profileDir, { recursive: true });

        const apigotoSecret = "sk-apigoto-secret-0001";
        const minimaxSecret = "sk-cp-minimax-secret-0001";
        const weeklyStart = 1_796_349_479_540;
        const weeklyEnd = 1_796_954_279_540;

        yield* fs.writeFileString(
          path.join(profileDir, "cordis.patch.yml"),
          `
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      apigoto-1:
        displayName: apigoto (Key 1)
        apiKeyEnv: APIGOTO_API_KEY_1
        baseURL: https://api.apigoto.com/v1
      xiaoda:
        displayName: minimax
        apiKeyEnv: XIAODA_API_KEY
        baseURL: https://api.minimax.cn/v1
`,
        );
        yield* fs.writeFileString(
          path.join(dshHome, ".credentials.yaml"),
          `version: 1\nrefs:\n  APIGOTO_API_KEY_1: "${apigotoSecret}"\n  XIAODA_API_KEY: "${minimaxSecret}"\n`,
        );

        const seenUrls: Array<string> = [];
        const httpClient = HttpClient.make((request) =>
          Effect.sync(() => {
            seenUrls.push(request.url);
            if (request.url === "https://api.apigoto.com/v1/usage") {
              expect(request.headers.authorization).toBe(`Bearer ${apigotoSecret}`);
              return HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    subscription: { used: 10, limit: 100, window_sec: 604800 },
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                ),
              );
            }
            expect([
              "https://api.minimax.cn/v1/token_plan/remains",
              "https://api.minimax.cn/v1/api/openplatform/coding_plan/remains",
            ]).toContain(request.url);
            expect(request.headers.authorization).toBe(`Bearer ${minimaxSecret}`);
            return HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  model_remains: [
                    {
                      start_time: 1_796_352_207_904,
                      end_time: 1_796_370_207_904,
                      remains_time: 17_999_995,
                      current_interval_total_count: 0,
                      current_interval_usage_count: 0,
                      model_name: "general",
                      current_weekly_total_count: 0,
                      current_weekly_usage_count: 0,
                      weekly_start_time: weeklyStart,
                      weekly_end_time: weeklyEnd,
                      weekly_remains_time: 602_071_631,
                      current_interval_status: 1,
                      current_interval_remaining_percent: 42,
                      current_weekly_status: 1,
                      current_weekly_remaining_percent: 99,
                    },
                  ],
                  base_resp: { status_code: 0, status_msg: "success" },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
            );
          }),
        );

        const result = yield* readDshUsageLimits({
          settings: decodeSettings({
            source: "local",
            commandPath: "C:\\tools\\dsh.cmd",
            commandArgs: ["--profile", "acp"],
          }),
          environment: {},
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.HomeDirectory, home),
              Layer.succeed(HttpClient.HttpClient, httpClient),
            ),
          ),
        );

        expect(seenUrls).toContain("https://api.apigoto.com/v1/usage");
        expect(seenUrls).toContain("https://api.minimax.cn/v1/token_plan/remains");
        expect(decodeServerLimits(result.usageLimits)).toEqual(result.usageLimits);
        expect(result.usageLimits.windows).toEqual([
          {
            id: "apigoto-rolling-apigoto-1",
            kind: "weekly",
            label: "apigoto · Key 1 · 7d",
            usedPercent: 10,
            windowDurationMins: 10080,
            blocksModel: false,
          },
          {
            id: "minimax-weekly-xiaoda",
            kind: "weekly",
            label: "MiniMax · 7d",
            usedPercent: 1,
            windowDurationMins: 10080,
            resetsAt: DateTime.formatIso(DateTime.makeUnsafe(weeklyEnd)),
            blocksModel: false,
          },
        ]);
        const serialized = JSON.stringify(result);
        expect(serialized).not.toContain(apigotoSecret);
        expect(serialized).not.toContain(minimaxSecret);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "falls back to coding_plan/remains and legacy count-based MiniMax weekly fields, rejecting non-zero base_resp",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dsh-limits-minimax-fb-" });
        const dshHome = path.join(home, ".dsh");
        const profileDir = path.join(dshHome, "profiles", "acp");
        yield* fs.makeDirectory(profileDir, { recursive: true });

        yield* fs.writeFileString(
          path.join(profileDir, "cordis.patch.yml"),
          `
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      minimax-cn:
        displayName: MiniMax CN
        apiKeyEnv: MINIMAX_KEY_OK
        baseURL: https://api.minimaxi.com/v1
      minimax-bad:
        displayName: MiniMax Bad
        apiKeyEnv: MINIMAX_KEY_BAD
        baseURL: https://api.minimax.io/v1
`,
        );

        const httpClient = HttpClient.make((request) =>
          Effect.sync(() => {
            if (request.url === "https://api.minimaxi.com/v1/token_plan/remains") {
              return HttpClientResponse.fromWeb(
                request,
                new Response("not found", { status: 404 }),
              );
            }
            if (
              request.url === "https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains"
            ) {
              return HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    model_remains: [
                      {
                        model_name: "MiniMax-M2.7",
                        current_weekly_total_count: 1000,
                        current_weekly_usage_count: 750,
                        weekly_end_time: 1_800_000_000_000,
                      },
                    ],
                    base_resp: { status_code: 0, status_msg: "success" },
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                ),
              );
            }
            return HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  model_remains: [],
                  base_resp: { status_code: 1004, status_msg: "invalid api key" },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
            );
          }),
        );

        const result = yield* readDshUsageLimits({
          settings: decodeSettings({
            source: "local",
            commandPath: "dsh.cmd",
            commandArgs: ["--profile", "acp"],
          }),
          environment: {
            MINIMAX_KEY_OK: "sk-cp-ok",
            MINIMAX_KEY_BAD: "sk-cp-bad",
          },
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.HomeDirectory, home),
              Layer.succeed(HttpClient.HttpClient, httpClient),
            ),
          ),
        );

        expect(result.usageLimits.unavailable).toBeUndefined();
        expect(result.usageLimits.windows).toEqual([
          {
            id: "minimax-weekly-minimax-cn",
            kind: "weekly",
            label: "MiniMax CN · 7d",
            usedPercent: 25,
            windowDurationMins: 10080,
            resetsAt: DateTime.formatIso(DateTime.makeUnsafe(1_800_000_000_000)),
            blocksModel: false,
          },
        ]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "preserves previous windows per route on partial failure when credentialFingerprint matches, drops them when keys change, and still returns probeFailed if all routes fail",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dsh-limits-partial-" });
        const dshHome = path.join(home, ".dsh");
        const profileDir = path.join(dshHome, "profiles", "acp");
        yield* fs.makeDirectory(profileDir, { recursive: true });

        const secret1 = "sk-apigoto-partial-1";
        const secret2 = "sk-apigoto-partial-2";
        const minimaxSecret = "sk-cp-minimax-partial";

        yield* fs.writeFileString(
          path.join(profileDir, "cordis.patch.yml"),
          `
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      apigoto-1:
        apiKeyEnv: APIGOTO_API_KEY_1
        baseURL: https://api.apigoto.com/v1
      apigoto-2:
        apiKeyEnv: APIGOTO_API_KEY_2
        baseURL: https://api.apigoto.com/v1
      xiaoda:
        displayName: minimax
        apiKeyEnv: XIAODA_API_KEY
        baseURL: https://api.minimax.cn/v1
`,
        );

        const settings = decodeSettings({
          source: "local",
          commandPath: "dsh.cmd",
          commandArgs: ["--profile", "acp"],
        });
        const env = {
          APIGOTO_API_KEY_1: secret1,
          APIGOTO_API_KEY_2: secret2,
          XIAODA_API_KEY: minimaxSecret,
        };

        const fullClient = HttpClient.make((request) =>
          Effect.sync(() => {
            if (request.url === "https://api.apigoto.com/v1/usage") {
              const used = request.headers.authorization === `Bearer ${secret1}` ? 12 : 34;
              return HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({ subscription: { used, limit: 100, window_sec: 604800 } }),
                  { status: 200, headers: { "content-type": "application/json" } },
                ),
              );
            }
            return HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  model_remains: [{ model_name: "general", current_weekly_remaining_percent: 95 }],
                  base_resp: { status_code: 0 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
            );
          }),
        );

        const baseline = yield* readDshUsageLimits({ settings, environment: env }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.HomeDirectory, home),
              Layer.succeed(HttpClient.HttpClient, fullClient),
            ),
          ),
        );
        expect(baseline.partialFailure).not.toBe(true);
        expect(baseline.usageLimits.windows.map((w) => w.id)).toEqual([
          "apigoto-rolling-apigoto-1",
          "apigoto-rolling-apigoto-2",
          "minimax-weekly-xiaoda",
        ]);

        // Second probe: apigoto-1 fails (401), apigoto-2 succeeds with new value, minimax succeeds.
        const partialClient = HttpClient.make((request) =>
          Effect.sync(() => {
            if (request.url === "https://api.apigoto.com/v1/usage") {
              if (request.headers.authorization === `Bearer ${secret1}`) {
                return HttpClientResponse.fromWeb(request, new Response("denied", { status: 401 }));
              }
              return HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({ subscription: { used: 55, limit: 100, window_sec: 604800 } }),
                  { status: 200, headers: { "content-type": "application/json" } },
                ),
              );
            }
            return HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  model_remains: [{ model_name: "general", current_weekly_remaining_percent: 90 }],
                  base_resp: { status_code: 0 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
            );
          }),
        );

        const merged = yield* readDshUsageLimits({
          settings,
          environment: env,
          previousUsageLimits: baseline.usageLimits,
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.HomeDirectory, home),
              Layer.succeed(HttpClient.HttpClient, partialClient),
            ),
          ),
        );

        expect(merged.partialFailure).toBe(true);
        expect(merged.usageLimits.windows.map((w) => [w.id, w.usedPercent])).toEqual([
          ["apigoto-rolling-apigoto-1", 12],
          ["apigoto-rolling-apigoto-2", 55],
          ["minimax-weekly-xiaoda", 10],
        ]);

        // If credentials changed, stale windows from a different fingerprint must NOT be reused.
        const changedCreds = yield* readDshUsageLimits({
          settings,
          environment: { ...env, APIGOTO_API_KEY_1: "sk-different-key" },
          previousUsageLimits: baseline.usageLimits,
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.HomeDirectory, home),
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make((request) =>
                  Effect.sync(() => {
                    if (request.url === "https://api.apigoto.com/v1/usage") {
                      if (request.headers.authorization === "Bearer sk-different-key") {
                        return HttpClientResponse.fromWeb(
                          request,
                          new Response("denied", { status: 401 }),
                        );
                      }
                      return HttpClientResponse.fromWeb(
                        request,
                        new Response(
                          JSON.stringify({
                            subscription: { used: 60, limit: 100, window_sec: 604800 },
                          }),
                          { status: 200, headers: { "content-type": "application/json" } },
                        ),
                      );
                    }
                    return HttpClientResponse.fromWeb(
                      request,
                      new Response(
                        JSON.stringify({
                          model_remains: [
                            { model_name: "general", current_weekly_remaining_percent: 88 },
                          ],
                          base_resp: { status_code: 0 },
                        }),
                        { status: 200, headers: { "content-type": "application/json" } },
                      ),
                    );
                  }),
                ),
              ),
            ),
          ),
        );
        expect(changedCreds.partialFailure).toBe(true);
        expect(changedCreds.usageLimits.windows.map((w) => w.id)).toEqual([
          "apigoto-rolling-apigoto-2",
          "minimax-weekly-xiaoda",
        ]);

        // When every route fails, return probeFailed instead of faking a fresh snapshot from cache.
        const totalFailure = yield* readDshUsageLimits({
          settings,
          environment: env,
          previousUsageLimits: baseline.usageLimits,
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.HomeDirectory, home),
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make((request) =>
                  Effect.succeed(
                    HttpClientResponse.fromWeb(request, new Response("denied", { status: 401 })),
                  ),
                ),
              ),
            ),
          ),
        );
        expect(totalFailure.usageLimits.unavailable?.reason).toBe("probeFailed");
        expect(totalFailure.usageLimits.windows).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "retries transient 5xx once per route, does not retry 401, and races MiniMax endpoints concurrently",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dsh-limits-retry-" });
        const dshHome = path.join(home, ".dsh");
        const profileDir = path.join(dshHome, "profiles", "acp");
        yield* fs.makeDirectory(profileDir, { recursive: true });

        yield* fs.writeFileString(
          path.join(profileDir, "cordis.patch.yml"),
          `
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      apigoto-1:
        apiKeyEnv: APIGOTO_API_KEY_1
        baseURL: https://api.apigoto.com/v1
      apigoto-2:
        apiKeyEnv: APIGOTO_API_KEY_2
        baseURL: https://api.apigoto.com/v1
      xiaoda:
        displayName: minimax
        apiKeyEnv: XIAODA_API_KEY
        baseURL: https://api.minimax.cn/v1
`,
        );

        let key1Attempts = 0;
        let key2Attempts = 0;
        const httpClient = HttpClient.make((request) => {
          if (request.url === "https://api.apigoto.com/v1/usage") {
            if (request.headers.authorization === "Bearer sk-retry-ok") {
              key1Attempts += 1;
              if (key1Attempts === 1) {
                return Effect.succeed(
                  HttpClientResponse.fromWeb(request, new Response("bad gateway", { status: 502 })),
                );
              }
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(
                    JSON.stringify({ subscription: { used: 20, limit: 100, window_sec: 604800 } }),
                    { status: 200, headers: { "content-type": "application/json" } },
                  ),
                ),
              );
            }
            key2Attempts += 1;
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response("unauthorized", { status: 401 })),
            );
          }
          // First MiniMax endpoint hangs forever; second responds immediately.
          if (request.url === "https://api.minimax.cn/v1/token_plan/remains") {
            return Effect.never;
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  model_remains: [{ model_name: "general", current_weekly_remaining_percent: 80 }],
                  base_resp: { status_code: 0 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
            ),
          );
        });

        const result = yield* readDshUsageLimits({
          settings: decodeSettings({
            source: "local",
            commandPath: "dsh.cmd",
            commandArgs: ["--profile", "acp"],
          }),
          environment: {
            APIGOTO_API_KEY_1: "sk-retry-ok",
            APIGOTO_API_KEY_2: "sk-unauth",
            XIAODA_API_KEY: "sk-minimax",
          },
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.HomeDirectory, home),
              Layer.succeed(HttpClient.HttpClient, httpClient),
            ),
          ),
        );

        expect(key1Attempts).toBe(2);
        expect(key2Attempts).toBe(1);
        expect(result.partialFailure).toBe(true);
        expect(result.usageLimits.windows.map((w) => [w.id, w.usedPercent])).toEqual([
          ["apigoto-rolling-apigoto-1", 20],
          ["minimax-weekly-xiaoda", 20],
        ]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
