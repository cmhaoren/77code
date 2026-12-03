import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { assert, describe, it } from "@effect/vitest";

import { mergeProviderSnapshot } from "./ProviderRegistry.ts";
import { hydrateCachedProvider, isCachedProviderCorrelated } from "./providerStatusCache.ts";

const emptyCapabilities = createModelCapabilities({ optionDescriptors: [] });
const CODEX_DRIVER = ProviderDriverKind.make("codex");

const makeProvider = (
  provider: ProviderDriverKind,
  overrides?: Partial<ServerProvider>,
): ServerProvider => ({
  instanceId: defaultInstanceIdForDriver(provider),
  driver: provider,
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-11T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  ...overrides,
});

const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");
// Factory Droid instances W1/W2/W3 all run through the ACP registry driver.
const ACP_REGISTRY_DRIVER = ProviderDriverKind.make("acpRegistry");

const usageWindow = (id: string, usedPercent: number): ServerProviderUsageWindow => ({
  id,
  kind: "session",
  label: id,
  usedPercent,
});

const usableUsageLimits: ServerProviderUsageLimits = {
  checkedAt: "2026-04-10T12:00:00.000Z",
  windows: [usageWindow("five-hour", 25), usageWindow("weekly", 10)],
};

const probeFailedUsageLimits: ServerProviderUsageLimits = {
  checkedAt: "2026-04-11T00:00:00.000Z",
  windows: [],
  unavailable: { reason: "probeFailed" },
};

const unsupportedUsageLimits: ServerProviderUsageLimits = {
  checkedAt: "2026-04-11T00:00:00.000Z",
  windows: [],
  unavailable: { reason: "unsupported" },
};

it.layer(NodeServices.layer)("providerStatusCache", (it) => {
  it("hydrates cached provider status while preserving current settings-derived models", () => {
    const cachedCodex = makeProvider(CODEX_DRIVER, {
      checkedAt: "2026-04-10T12:00:00.000Z",
      models: [
        {
          slug: "gpt-5-mini",
          name: "GPT-5 Mini",
          isCustom: false,
          capabilities: emptyCapabilities,
        },
      ],
      message: "Cached message",
      skills: [
        {
          name: "github:gh-fix-ci",
          path: "/tmp/skills/gh-fix-ci/SKILL.md",
          enabled: true,
          displayName: "CI Debug",
        },
      ],
    });
    const fallbackCodex = makeProvider(CODEX_DRIVER, {
      models: [
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          isCustom: false,
          capabilities: emptyCapabilities,
        },
      ],
      message: "Pending refresh",
    });

    assert.deepStrictEqual(
      hydrateCachedProvider({
        cachedProvider: cachedCodex,
        fallbackProvider: fallbackCodex,
      }),
      {
        ...fallbackCodex,
        models: [
          ...fallbackCodex.models,
          {
            slug: "gpt-5-mini",
            name: "GPT-5 Mini",
            isCustom: false,
            capabilities: emptyCapabilities,
          },
        ],
        installed: cachedCodex.installed,
        version: cachedCodex.version,
        status: cachedCodex.status,
        auth: cachedCodex.auth,
        checkedAt: cachedCodex.checkedAt,
        slashCommands: cachedCodex.slashCommands,
        skills: cachedCodex.skills,
        message: cachedCodex.message,
      },
    );
  });

  it("does not resurrect cached custom models that settings no longer declare", () => {
    const builtIn = {
      slug: "gpt-5.4",
      name: "GPT-5.4",
      isCustom: false,
      capabilities: emptyCapabilities,
    } as const;
    const cachedCodex = makeProvider(CODEX_DRIVER, {
      models: [
        builtIn,
        {
          slug: "removed-custom",
          name: "removed-custom",
          isCustom: true,
          capabilities: emptyCapabilities,
        },
      ],
    });
    const fallbackCodex = makeProvider(CODEX_DRIVER, { models: [builtIn] });

    assert.deepStrictEqual(
      hydrateCachedProvider({
        cachedProvider: cachedCodex,
        fallbackProvider: fallbackCodex,
      }).models,
      [builtIn],
    );
  });

  it("ignores stale cached enabled state when the provider is now disabled", () => {
    const cachedCodex = makeProvider(CODEX_DRIVER, {
      checkedAt: "2026-04-10T12:00:00.000Z",
      message: "Cached ready status",
    });
    const disabledFallback = makeProvider(CODEX_DRIVER, {
      enabled: false,
      installed: false,
      version: null,
      status: "disabled",
      auth: { status: "unknown" },
      message: "Codex is disabled in T3 Code settings.",
    });

    assert.deepStrictEqual(
      hydrateCachedProvider({
        cachedProvider: cachedCodex,
        fallbackProvider: disabledFallback,
      }),
      disabledFallback,
    );
  });

  it("rejects cached snapshots that are not correlated to the fallback instance", () => {
    const fallbackCodex = makeProvider(CODEX_DRIVER, {
      models: [
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          isCustom: false,
          capabilities: emptyCapabilities,
        },
      ],
    });
    const legacyCachedCodex = {
      provider: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-04-10T12:00:00.000Z",
      models: [
        {
          slug: "cached-legacy-model",
          name: "Cached Legacy Model",
          isCustom: false,
          capabilities: emptyCapabilities,
        },
      ],
      slashCommands: [],
      skills: [],
    } as unknown as ServerProvider;
    const mismatchedCachedCodex = makeProvider(CODEX_DRIVER, {
      instanceId: ProviderInstanceId.make("codex_personal"),
    });

    assert.strictEqual(
      isCachedProviderCorrelated({
        cachedProvider: legacyCachedCodex,
        fallbackProvider: fallbackCodex,
      }),
      false,
    );
    assert.deepStrictEqual(
      hydrateCachedProvider({
        cachedProvider: legacyCachedCodex,
        fallbackProvider: fallbackCodex,
      }),
      fallbackCodex,
    );
    assert.strictEqual(
      isCachedProviderCorrelated({
        cachedProvider: mismatchedCachedCodex,
        fallbackProvider: fallbackCodex,
      }),
      false,
    );
    assert.deepStrictEqual(
      hydrateCachedProvider({
        cachedProvider: mismatchedCachedCodex,
        fallbackProvider: fallbackCodex,
      }),
      fallbackCodex,
    );
  });

  it("hydrates cached usageLimits for authenticated providers and drops them when unauthenticated", () => {
    const usageLimits = {
      checkedAt: "2026-04-10T12:00:00.000Z",
      windows: [
        {
          id: "primary",
          kind: "session" as const,
          label: "5h",
          usedPercent: 25,
          resetsAt: "2026-04-10T17:00:00.000Z",
        },
        {
          id: "secondary",
          kind: "weekly" as const,
          label: "Weekly",
          usedPercent: 15,
          resetsAt: "2026-04-17T00:00:00.000Z",
        },
      ],
    };
    const fallbackCodex = makeProvider(CODEX_DRIVER);
    const hydrated = hydrateCachedProvider({
      cachedProvider: makeProvider(CODEX_DRIVER, { usageLimits }),
      fallbackProvider: fallbackCodex,
    });
    assert.deepStrictEqual(hydrated.usageLimits, usageLimits);

    const hydratedUnauth = hydrateCachedProvider({
      cachedProvider: makeProvider(CODEX_DRIVER, {
        auth: { status: "unauthenticated" },
        usageLimits,
      }),
      fallbackProvider: fallbackCodex,
    });
    assert.isUndefined(hydratedUnauth.usageLimits);
  });

  describe("last good usage limits", () => {
    it("keeps hydrated Antigravity limits through a usage-less health check", () => {
      const hydrated = hydrateCachedProvider({
        cachedProvider: makeProvider(ANTIGRAVITY_DRIVER, {
          auth: { status: "authenticated", type: "oauth-personal", email: "me@example.com" },
          usageLimits: usableUsageLimits,
        }),
        fallbackProvider: makeProvider(ANTIGRAVITY_DRIVER, {
          status: "warning",
          auth: { status: "unknown" },
        }),
      });
      assert.deepStrictEqual(hydrated.usageLimits, usableUsageLimits);

      const restartHealthCheck = makeProvider(ANTIGRAVITY_DRIVER, {
        status: "warning",
        auth: { status: "unknown" },
        checkedAt: "2026-04-11T00:00:00.000Z",
      });
      assert.equal("usageLimits" in restartHealthCheck, false);
      assert.deepStrictEqual(
        mergeProviderSnapshot(hydrated, restartHealthCheck).usageLimits,
        usableUsageLimits,
      );
    });

    it("drops Antigravity limits after sign-out or an account switch", () => {
      const previous = makeProvider(ANTIGRAVITY_DRIVER, {
        auth: { status: "authenticated", type: "oauth-personal", email: "me@example.com" },
        usageLimits: usableUsageLimits,
      });

      const signedOut = makeProvider(ANTIGRAVITY_DRIVER, {
        status: "warning",
        auth: { status: "unauthenticated" },
        usageLimits: undefined,
      });
      const afterSignOut = mergeProviderSnapshot(previous, signedOut);
      assert.isUndefined(afterSignOut.usageLimits);
      assert.equal("usageLimits" in afterSignOut, false);

      const switchedAccount = makeProvider(ANTIGRAVITY_DRIVER, {
        auth: { status: "authenticated", type: "oauth-personal", email: "other@example.com" },
      });
      assert.isUndefined(mergeProviderSnapshot(previous, switchedAccount).usageLimits);
    });

    it("keeps Factory Droid limits through a transient failure and adopts replacements", () => {
      const instanceId = ProviderInstanceId.make("W1");
      const previous = makeProvider(ACP_REGISTRY_DRIVER, {
        instanceId,
        displayName: "Factory Droid W1",
        auth: { status: "authenticated", email: "me@example.com" },
        usageLimits: usableUsageLimits,
      });
      const nextBase = makeProvider(ACP_REGISTRY_DRIVER, {
        instanceId,
        displayName: "Factory Droid W1",
        auth: { status: "authenticated", email: "me@example.com" },
      });

      assert.deepStrictEqual(
        mergeProviderSnapshot(previous, { ...nextBase, usageLimits: probeFailedUsageLimits })
          .usageLimits,
        usableUsageLimits,
      );
      assert.deepStrictEqual(
        mergeProviderSnapshot(previous, { ...nextBase, usageLimits: unsupportedUsageLimits })
          .usageLimits,
        unsupportedUsageLimits,
      );

      const freshUsageLimits: ServerProviderUsageLimits = {
        checkedAt: "2026-04-12T00:00:00.000Z",
        windows: [usageWindow("five-hour", 80)],
      };
      assert.deepStrictEqual(
        mergeProviderSnapshot(previous, { ...nextBase, usageLimits: freshUsageLimits }).usageLimits,
        freshUsageLimits,
      );
    });

    it("ignores cached empty probe failures while hydrating usable limits", () => {
      const instanceId = ProviderInstanceId.make("W2");
      const fallbackProvider = makeProvider(ACP_REGISTRY_DRIVER, { instanceId });

      assert.deepStrictEqual(
        hydrateCachedProvider({
          cachedProvider: makeProvider(ACP_REGISTRY_DRIVER, {
            instanceId,
            usageLimits: usableUsageLimits,
          }),
          fallbackProvider,
        }).usageLimits,
        usableUsageLimits,
      );

      const hydratedFailed = hydrateCachedProvider({
        cachedProvider: makeProvider(ACP_REGISTRY_DRIVER, {
          instanceId,
          usageLimits: probeFailedUsageLimits,
        }),
        fallbackProvider,
      });
      assert.isUndefined(hydratedFailed.usageLimits);
      assert.equal("usageLimits" in hydratedFailed, false);
    });
  });
});
