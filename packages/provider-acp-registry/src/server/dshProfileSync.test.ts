import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { parseYamlSilent } from "@t3tools/shared/schemaYaml";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { AcpRegistrySettings } from "../settings.ts";
import { syncDshProfileProviders } from "./dshProfileSync.ts";

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);

const ACP_PATCH = `# DSH ACP profile configuration for T3 Code integration.
# Exposes ONLY DeepSeek Official (from dsh-base) and direct apigoto (dual keys for failover).
# No factory, magpie, or qwen providers are mounted here.

- id: agent-default-model
  config:
    provider: apigoto-1
    model: deepseek-flash

- id: acp
  name: '@deepseek-ai/dsh-acp'
  inject: [ acpAppStartup ]
  config:
    provider: apigoto-1
    model: deepseek-flash

- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      apigoto-1:
        displayName: apigoto (Key 1)
        apiKeyEnv: APIGOTO_API_KEY_1
        api: openai-completions
        baseURL: https://api.apigoto.com/v1
        streamIdleTimeoutMs: 600000
        models:
          - id: deepseek-flash
            name: deepseek-flash · Key 1
            contextWindow: 1000000
            maxTokens: 128000
            input:
              - text
              - image
            reasoningEfforts:
              high: high
              max: max
      apigoto-2:
        displayName: apigoto (Key 2)
        apiKeyEnv: APIGOTO_API_KEY_2
        api: openai-completions
        baseURL: https://api.apigoto.com/v1
        streamIdleTimeoutMs: 600000
        models:
          - id: deepseek-flash
            name: deepseek-flash · Key 2
            contextWindow: 1000000
            maxTokens: 128000
            input:
              - text
              - image
            reasoningEfforts:
              high: high
              max: max
- insert:
    # magpie
    - id: magpie-mcp-magpie-artifacts
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        serverName: "magpie-artifacts"
        transport: "stdio"
        command: "D:\\\\Program Files\\\\magpie\\\\magpie.exe"
        args: [ "mcp", "artifacts" ]
`;

const STEP_PROVIDER = `      step:
        displayName: step
        apiKeyEnv: STEP_API_KEY
        api: openai-completions
        baseURL: https://api.stepfun.com/step_plan/v1
        models:
          - id: step-5
            name: step-5
            contextWindow: 1024000
            maxTokens: 64000
            input:
              - text
              - image
            reasoningEfforts:
              high: high
              xhigh: xhigh
              max: max
`;

const STEP_EXTRA_MODEL = `          - id: step-5-mini
            name: step-5-mini
            contextWindow: 1024000
            maxTokens: 64000
`;

const DESKTOP_PROVIDERS_HEAD = `# Desktop patch layer with DSH's own providers.
- id: agent-default-model
  config:
    provider: step
    model: step-5
    reasoningEffort: !!js process.env.DSH_EFFORT || 'high'
- id: preset-standard
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    plugins:
      - id: tool-bash
        name: '@deepseek-ai/dsh-tool-bash'
        disabled: !!js process.platform === 'win32'
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      factory-g:
        api: openai-completions
        baseURL: http://127.0.0.1:59203/api/dsh-factory-provider/o/v1
        displayName: Factory (Droid) — Droid Core
        models:
          - id: gemini-4-carbon
            name: Gemini 4 Carbon · 0.8x
      factory-a:
        api: anthropic-messages
        baseURL: http://127.0.0.1:59203/api/dsh-factory-provider/a
        displayName: Factory (Droid) — Claude
      factory:
        api: openai-completions
        baseURL: https://prem.factory.ai/v1
      gateway:
        api: openai-completions
        baseURL: https://prem.factory.ai/v1
        displayName: Gateway
      apigoto:
        apiKeyEnv: APIGOTO_API_KEY
        api: openai-completions
        baseURL: https://api.apigoto.com/v1
        models:
          - id: deepseek-flash
            name: deepseek-flash
`;

const DESKTOP_PATCH = `${DESKTOP_PROVIDERS_HEAD}${STEP_PROVIDER}`;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function llmPiAiEntry(content: string): Readonly<Record<string, unknown>> {
  const entries = parseYamlSilent<ReadonlyArray<unknown>>(content);
  if (!Array.isArray(entries)) throw new Error("expected a YAML sequence");
  const entry = entries.find((candidate) => isRecord(candidate) && candidate["id"] === "llm-pi-ai");
  if (!isRecord(entry)) throw new Error("expected an llm-pi-ai entry");
  return entry;
}

function providersFrom(content: string): Readonly<Record<string, unknown>> {
  const config = llmPiAiEntry(content)["config"];
  if (!isRecord(config)) throw new Error("expected llm-pi-ai config");
  const providers = config["providers"];
  if (!isRecord(providers)) throw new Error("expected llm-pi-ai providers");
  return providers;
}

const setupProfiles = (input: {
  readonly profile: string;
  readonly desktop?: string;
  readonly target?: string;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dsh-profile-sync-" });
    const dshHome = path.join(home, ".dsh");
    const desktopPath = path.join(dshHome, "profiles", "desktop", "cordis.patch.yml");
    const targetPath = path.join(dshHome, "profiles", input.profile, "cordis.patch.yml");
    if (input.desktop !== undefined) {
      yield* fs.makeDirectory(path.dirname(desktopPath), { recursive: true });
      yield* fs.writeFileString(desktopPath, input.desktop);
    }
    if (input.target !== undefined) {
      yield* fs.makeDirectory(path.dirname(targetPath), { recursive: true });
      yield* fs.writeFileString(targetPath, input.target);
    }
    return { home, dshHome, desktopPath, targetPath };
  });

const syncProfile = (input: {
  readonly home: string;
  readonly dshHome: string;
  readonly commandPath?: string;
  readonly commandArgs?: ReadonlyArray<string>;
  readonly enabled?: boolean;
}) =>
  syncDshProfileProviders({
    settings: decodeSettings({
      source: "local",
      enabled: input.enabled ?? true,
      commandPath: input.commandPath ?? "C:\\\\tools\\\\dsh.cmd",
      commandArgs: input.commandArgs ?? ["--profile", "acp"],
    }),
    environment: { DSH_HOME: input.dshHome },
  }).pipe(Effect.provideService(HostProcess.HomeDirectory, input.home));

describe("syncDshProfileProviders", () => {
  it.effect(
    "copies custom desktop providers into the acp profile while preserving manual apigoto routes and comments",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fixture = yield* setupProfiles({
          profile: "acp",
          desktop: DESKTOP_PATCH,
          target: ACP_PATCH,
        });

        const result = yield* syncProfile(fixture);

        expect(result).toEqual({
          syncedProviders: ["step"],
          removedProviders: [],
          changed: true,
        });

        const target = yield* fs.readFileString(fixture.targetPath);
        const desktopProviders = providersFrom(DESKTOP_PATCH);
        const targetProviders = providersFrom(target);

        expect(targetProviders["step"]).toEqual(desktopProviders["step"]);
        expect(targetProviders["apigoto-1"]).toEqual(providersFrom(ACP_PATCH)["apigoto-1"]);
        expect(targetProviders["apigoto-2"]).toEqual(providersFrom(ACP_PATCH)["apigoto-2"]);
        expect(Object.keys(targetProviders).sort()).toEqual(["apigoto-1", "apigoto-2", "step"]);
        expect(target).not.toContain("factory-g:");
        expect(target).not.toContain("factory-a:");
        expect(target).not.toContain("gateway:");

        expect(target).toContain("# DSH ACP profile configuration for T3 Code integration.");
        expect(target).toContain(
          "# Exposes ONLY DeepSeek Official (from dsh-base) and direct apigoto (dual keys for failover).",
        );
        expect(target).toContain("# No factory, magpie, or qwen providers are mounted here.");
        expect(target).toContain("# magpie");
        expect(target).toContain("# t3code-synced-desktop-providers: step");

        const entries = parseYamlSilent<ReadonlyArray<Readonly<Record<string, unknown>>>>(target);
        expect(entries.map((entry) => entry["id"])).toEqual([
          "agent-default-model",
          "acp",
          "llm-pi-ai",
          undefined,
        ]);
        expect(entries[3]).toHaveProperty("insert");
        expect(entries[0]?.["config"]).toEqual({
          provider: "apigoto-1",
          model: "deepseek-flash",
        });
        expect(entries[1]?.["config"]).toEqual({
          provider: "apigoto-1",
          model: "deepseek-flash",
        });
        expect(yield* fs.readFileString(fixture.desktopPath)).toBe(DESKTOP_PATCH);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("is idempotent and leaves the target byte-identical on a second run", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fixture = yield* setupProfiles({
        profile: "acp",
        desktop: DESKTOP_PATCH,
        target: ACP_PATCH,
      });

      yield* syncProfile(fixture);
      const firstRun = yield* fs.readFileString(fixture.targetPath);

      const second = yield* syncProfile(fixture);

      expect(second).toEqual({ syncedProviders: [], removedProviders: [], changed: false });
      expect(yield* fs.readFileString(fixture.targetPath)).toBe(firstRun);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "updates a controlled provider when desktop changes and removes it when desktop drops it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fixture = yield* setupProfiles({
          profile: "acp",
          desktop: DESKTOP_PATCH,
          target: ACP_PATCH,
        });
        yield* syncProfile(fixture);

        yield* fs.writeFileString(
          fixture.desktopPath,
          `${DESKTOP_PROVIDERS_HEAD}${STEP_PROVIDER}${STEP_EXTRA_MODEL}`,
        );
        const updated = yield* syncProfile(fixture);
        expect(updated).toEqual({
          syncedProviders: ["step"],
          removedProviders: [],
          changed: true,
        });
        const afterUpdate = providersFrom(yield* fs.readFileString(fixture.targetPath));
        const models = afterUpdate["step"];
        if (!isRecord(models) || !Array.isArray(models["models"])) {
          throw new Error("expected step models");
        }
        expect(
          models["models"].map((model) => (isRecord(model) ? model["id"] : undefined)),
        ).toEqual(["step-5", "step-5-mini"]);

        yield* fs.writeFileString(fixture.desktopPath, DESKTOP_PROVIDERS_HEAD);
        const removed = yield* syncProfile(fixture);
        expect(removed).toEqual({
          syncedProviders: [],
          removedProviders: ["step"],
          changed: true,
        });
        const target = yield* fs.readFileString(fixture.targetPath);
        const targetProviders = providersFrom(target);
        expect(targetProviders["step"]).toBeUndefined();
        expect(targetProviders["apigoto-1"]).toEqual(providersFrom(ACP_PATCH)["apigoto-1"]);
        expect(targetProviders["apigoto-2"]).toEqual(providersFrom(ACP_PATCH)["apigoto-2"]);
        expect(target).not.toContain("t3code-synced-desktop-providers:");
        expect(target).toContain("# magpie");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("never overwrites a manual target provider that this sync does not control", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const manualProvider = `      my-custom:
        displayName: My custom gateway
        apiKeyEnv: MY_CUSTOM_KEY
        api: openai-completions
        baseURL: https://manual.example.test/v1
        models:
          - id: manual-model
            name: Manual model
`;
      const targetPatch = ACP_PATCH.replace(
        "      apigoto-1:\n",
        `${manualProvider}      apigoto-1:\n`,
      );
      const desktopPatch = `${DESKTOP_PROVIDERS_HEAD}      my-custom:
        displayName: Desktop custom
        apiKeyEnv: DESKTOP_CUSTOM_KEY
        api: openai-completions
        baseURL: https://desktop.example.test/v1
        models:
          - id: desktop-model
            name: Desktop model
${STEP_PROVIDER}`;
      const fixture = yield* setupProfiles({
        profile: "acp",
        desktop: desktopPatch,
        target: targetPatch,
      });

      const result = yield* syncProfile(fixture);

      expect(result).toEqual({
        syncedProviders: ["step"],
        removedProviders: [],
        changed: true,
      });
      const target = yield* fs.readFileString(fixture.targetPath);
      const targetProviders = providersFrom(target);
      expect(targetProviders["my-custom"]).toEqual(providersFrom(targetPatch)["my-custom"]);
      expect(targetProviders["step"]).toEqual(providersFrom(DESKTOP_PATCH)["step"]);
      expect(target).toContain("# t3code-synced-desktop-providers: step");
      expect(target).not.toContain("t3code-synced-desktop-providers: step, my-custom");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "skips the desktop profile, a missing profile, a disabled instance, non-DSH instances, and missing files",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const expectedNoop = {
          syncedProviders: [],
          removedProviders: [],
          changed: false,
        } as const;

        const desktopCase = yield* setupProfiles({
          profile: "desktop",
          desktop: DESKTOP_PATCH,
        });
        expect(
          yield* syncProfile({ ...desktopCase, commandArgs: ["--profile", "desktop"] }),
        ).toEqual(expectedNoop);
        expect(yield* fs.readFileString(desktopCase.targetPath)).toBe(DESKTOP_PATCH);

        const noProfileCase = yield* setupProfiles({
          profile: "acp",
          desktop: DESKTOP_PATCH,
          target: ACP_PATCH,
        });
        expect(yield* syncProfile({ ...noProfileCase, commandArgs: [] })).toEqual(expectedNoop);
        expect(yield* fs.readFileString(noProfileCase.targetPath)).toBe(ACP_PATCH);

        const disabledCase = yield* setupProfiles({
          profile: "acp",
          desktop: DESKTOP_PATCH,
          target: ACP_PATCH,
        });
        expect(yield* syncProfile({ ...disabledCase, enabled: false })).toEqual(expectedNoop);
        expect(yield* fs.readFileString(disabledCase.targetPath)).toBe(ACP_PATCH);

        const nonDshCase = yield* setupProfiles({
          profile: "acp",
          desktop: DESKTOP_PATCH,
          target: ACP_PATCH,
        });
        expect(
          yield* syncProfile({ ...nonDshCase, commandPath: "C:\\\\tools\\\\opencode.exe" }),
        ).toEqual(expectedNoop);
        expect(yield* fs.readFileString(nonDshCase.targetPath)).toBe(ACP_PATCH);

        const missingSourceCase = yield* setupProfiles({ profile: "acp", target: ACP_PATCH });
        expect(yield* syncProfile(missingSourceCase)).toEqual(expectedNoop);
        expect(yield* fs.readFileString(missingSourceCase.targetPath)).toBe(ACP_PATCH);

        const missingTargetCase = yield* setupProfiles({
          profile: "acp",
          desktop: DESKTOP_PATCH,
        });
        expect(yield* syncProfile(missingTargetCase)).toEqual(expectedNoop);
        expect(
          yield* fs
            .readFileString(missingTargetCase.targetPath)
            .pipe(Effect.orElseSucceed(() => "missing")),
        ).toBe("missing");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
