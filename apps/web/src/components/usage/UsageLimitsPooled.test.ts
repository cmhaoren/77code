import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { collectAntigravityLimitInstances, formatLimitCheckedAt } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";

function usageWindow(
  id: string,
  kind: ServerProviderUsageWindow["kind"],
  label: string,
  usedPercent: number,
): ServerProviderUsageWindow {
  return {
    id,
    kind,
    label,
    usedPercent,
    resetsAt: "2026-11-24T12:00:00.000Z",
    windowDurationMins: kind === "session" ? 300 : kind === "weekly" ? 10_080 : 43_200,
  };
}

function antigravityProvider(
  instanceId: string,
  input: {
    readonly displayName?: string;
    readonly enabled?: boolean;
    readonly auth?: ServerProvider["auth"];
    readonly usageLimits?: ServerProviderUsageLimits;
  } = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("antigravity"),
    displayName: input.displayName ?? `Antigravity ${instanceId}`,
    enabled: input.enabled ?? true,
    installed: true,
    version: null,
    status: "ready",
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    auth: input.auth ?? { status: "authenticated" },
    ...(input.usageLimits ? { usageLimits: input.usageLimits } : {}),
  };
}

function limits(windows: readonly ServerProviderUsageWindow[]): ServerProviderUsageLimits {
  return { checkedAt, group: { id: "antigravity", label: "Antigravity" }, windows };
}

function presentationsFor(providers: readonly ServerProvider[]) {
  return new Map([
    [
      EnvironmentId.make("desk"),
      {
        entry: { target: { label: "Desk" } },
        serverConfig: { providers },
      },
    ],
  ]);
}

function mixedInstall(): readonly ServerProvider[] {
  return [
    antigravityProvider("D", {
      displayName: "Antigravity D",
      usageLimits: limits([
        usageWindow("gemini-5h", "session", "Gemini · 5-hour", 30),
        usageWindow("gemini-weekly", "weekly", "Gemini · Weekly", 40),
      ]),
    }),
    antigravityProvider("CM", { displayName: "Antigravity CM" }),
    antigravityProvider("A7", {
      displayName: "Antigravity A7",
      enabled: false,
      usageLimits: limits([usageWindow("gemini-5h", "session", "Gemini · 5-hour", 10)]),
    }),
    antigravityProvider("apiKey", {
      displayName: "Antigravity API key",
      auth: { status: "authenticated", type: "gemini-api-key" },
      usageLimits: limits([usageWindow("gemini-5h", "session", "Gemini · 5-hour", 10)]),
    }),
    antigravityProvider("platform", {
      displayName: "Antigravity platform",
      auth: { status: "authenticated", type: "agent-platform" },
      usageLimits: limits([usageWindow("gemini-5h", "session", "Gemini · 5-hour", 10)]),
    }),
    antigravityProvider("signedOut", {
      displayName: "Antigravity signed out",
      auth: { status: "unauthenticated" },
    }),
  ];
}

describe("collectAntigravityLimitInstances", () => {
  it("keeps one card per enabled, installed and queryable instance", () => {
    const presentations = presentationsFor(mixedInstall());

    const instances = collectAntigravityLimitInstances(presentations);

    expect(instances.map((instance) => instance.instanceId)).toEqual([
      ProviderInstanceId.make("D"),
      ProviderInstanceId.make("CM"),
    ]);
    expect(instances.map((instance) => instance.key)).toEqual(["desk:D", "desk:CM"]);
    expect(instances.map((instance) => instance.refreshGroupId)).toEqual([
      "antigravity:desk:D",
      "antigravity:desk:CM",
    ]);
    expect(instances.map((instance) => instance.refreshTarget)).toEqual([
      { environmentId: EnvironmentId.make("desk"), instanceId: ProviderInstanceId.make("D") },
      { environmentId: EnvironmentId.make("desk"), instanceId: ProviderInstanceId.make("CM") },
    ]);
  });

  it("keeps one refresh per instance even when environments share an instance id", () => {
    const providers = [
      antigravityProvider("D", {
        displayName: "Antigravity D",
        usageLimits: limits([usageWindow("gemini-5h", "session", "Gemini · 5-hour", 30)]),
      }),
    ];
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        { entry: { target: { label: "Desk" } }, serverConfig: { providers } },
      ],
      [
        EnvironmentId.make("remote"),
        { entry: { target: { label: "Remote" } }, serverConfig: { providers } },
      ],
    ]);

    const instances = collectAntigravityLimitInstances(presentations);

    expect(instances.map((instance) => instance.refreshGroupId)).toEqual([
      "antigravity:desk:D",
      "antigravity:remote:D",
    ]);
    expect(instances.map((instance) => instance.refreshTarget)).toEqual([
      { environmentId: EnvironmentId.make("desk"), instanceId: ProviderInstanceId.make("D") },
      { environmentId: EnvironmentId.make("remote"), instanceId: ProviderInstanceId.make("D") },
    ]);
    expect(instances.map((instance) => instance.environmentLabel)).toEqual(["Desk", "Remote"]);
  });

  it("exposes cached windows and failed probes without inventing limits", () => {
    const presentations = presentationsFor([
      ...mixedInstall(),
      antigravityProvider("failed", {
        displayName: "Antigravity failed",
        usageLimits: {
          checkedAt,
          windows: [],
          unavailable: { reason: "probeFailed", message: "agy CLI timed out" },
        },
      }),
      antigravityProvider("unsupported", {
        displayName: "Antigravity unsupported",
        usageLimits: {
          checkedAt,
          windows: [],
          unavailable: { reason: "unsupported", message: "No subscription limits." },
        },
      }),
    ]);

    const instances = collectAntigravityLimitInstances(presentations);
    const byKey = new Map(instances.map((instance) => [instance.key, instance]));

    expect(byKey.get("desk:D")?.limits).toEqual(
      limits([
        usageWindow("gemini-5h", "session", "Gemini · 5-hour", 30),
        usageWindow("gemini-weekly", "weekly", "Gemini · Weekly", 40),
      ]),
    );
    expect(byKey.get("desk:D")?.account).toEqual({
      key: "desk:D",
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity D",
      iconUrl: undefined,
      email: undefined,
      plan: undefined,
      accentColor: undefined,
      environments: [{ environmentId: EnvironmentId.make("desk"), label: "Desk" }],
      sourceLabel: null,
      redeem: { environmentId: EnvironmentId.make("desk"), input: { instanceId: "D" } },
      limits: limits([
        usageWindow("gemini-5h", "session", "Gemini · 5-hour", 30),
        usageWindow("gemini-weekly", "weekly", "Gemini · Weekly", 40),
      ]),
    });

    expect(byKey.get("desk:CM")?.limits).toBeNull();
    expect(byKey.get("desk:CM")?.account).toBeNull();
    expect(byKey.get("desk:CM")?.failedMessage).toBeNull();

    expect(byKey.get("desk:failed")?.limits).toBeNull();
    expect(byKey.get("desk:failed")?.account).toBeNull();
    expect(byKey.get("desk:failed")?.failedMessage).toBe("agy CLI timed out");

    expect(byKey.has("desk:unsupported")).toBe(false);
  });
});

describe("formatLimitCheckedAt", () => {
  const now = Date.parse(checkedAt);
  const format: TimestampFormat = "12-hour";
  const timeIn = (isoDate: string) =>
    new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZone: "UTC",
    }).format(new Date(isoDate));
  const dateIn = (isoDate: string) =>
    new Intl.DateTimeFormat(undefined, {
      month: "numeric",
      day: "numeric",
      timeZone: "UTC",
    }).format(new Date(isoDate));

  it("shows only the clock time for a read from today", () => {
    const earlierToday = "2026-10-25T09:15:00.000Z";

    expect(formatLimitCheckedAt(earlierToday, format, now, "UTC")).toBe(timeIn(earlierToday));
  });

  it("adds the month and day for a read from an earlier day", () => {
    const earlier = "2026-10-23T09:15:00.000Z";

    expect(formatLimitCheckedAt(earlier, format, now, "UTC")).toBe(
      `${dateIn(earlier)} ${timeIn(earlier)}`,
    );
  });

  it("returns an empty label for a missing or invalid read time", () => {
    expect(formatLimitCheckedAt(undefined, format, now, "UTC")).toBe("");
    expect(formatLimitCheckedAt("not-a-timestamp", format, now, "UTC")).toBe("");
  });
});
