import {
  type EnvironmentId,
  type ModelSelection,
  type ProviderQuotaCycleRatio,
  type ServerSettings,
  type ProjectId,
  resolveProjectProviderInstanceEnabled,
  type UsageLimitsReport,
  type ProviderInstanceId,
  type ProviderConsumeResetCreditInput,
  type ServerProviderSlashCommand,
  isProviderAvailable,
  PROVIDER_DISPLAY_NAMES,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceAccount,
  type UsageLimitSourceSnapshot,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";

import * as DateTime from "effect/DateTime";

import { isLocalLoopbackHost, isWildcardHost } from "./hostClassification.ts";

const MINUTE = 60_000;

export function exhaustedUsageWindow(
  provider: ServerProvider | undefined,
  now: number,
  model?: string,
) {
  const windows = provider?.usageLimits?.windows ?? [];
  const exhausted = windows.filter(
    (window) =>
      (window.usedPercent ?? 0) >= 100 &&
      window.blocksModel !== false &&
      (model === undefined || window.modelIds === undefined || window.modelIds.includes(model)) &&
      (model === undefined ||
        window.providerIds === undefined ||
        window.providerIds.includes(model.split("/")[0] ?? "")) &&
      (!window.resetsAt ||
        !Number.isFinite(Date.parse(window.resetsAt)) ||
        Date.parse(window.resetsAt) > now),
  );
  if (model === undefined) return exhausted[0];
  switch (provider?.driver) {
    case "cursor": {
      const api = exhausted.find((window) => window.id === "apiPercentUsed");
      const auto = exhausted.find((window) => window.id === "autoPercentUsed");
      return /^(auto|default|grok|composer)/.test(model) ? auto && api : api;
    }
    case "antigravity": {
      const family = model.match(/^(gemini|claude|gpt)-/)?.[1];
      return exhausted.find((window) => {
        const pool = window.id.match(/^(gemini|claude|gpt|3p)-/)?.[1];
        return (
          pool === undefined ||
          family === undefined ||
          pool === family ||
          (pool === "3p" && (family === "claude" || family === "gpt"))
        );
      });
    }
    case "codex": {
      // Seat-based plans spend credits only past their plan windows, so the credit cap blocks only plans without them.
      const hasPlanWindows = windows.some(
        (window) => window.id === "primary" || window.id === "secondary",
      );
      return exhausted.find((window) => window.id !== "individual" || !hasPlanWindows);
    }
    case "opencode":
      return exhausted.find(
        (window) => !window.id.startsWith("go_") || model.startsWith("opencode-go/"),
      );
    default:
      return exhausted[0];
  }
}

export function resolveNewThreadModelSelection(input: {
  readonly defaultSelection: ModelSelection | null;
  readonly explicitSelection?: ModelSelection | null;
  readonly fallbackSelection: ModelSelection | null;
  readonly providers: readonly ServerProvider[];
  readonly now: number;
  readonly settings?: ServerSettings;
  readonly projectId?: ProjectId | null;
}) {
  const selection = input.explicitSelection ?? input.defaultSelection;
  const unchanged = { selection, fallback: null };
  if (input.explicitSelection || !selection || !input.fallbackSelection) return unchanged;
  const provider = input.providers.find((entry) => entry.instanceId === selection.instanceId);
  const window = exhaustedUsageWindow(provider, input.now, selection.model);
  const fallback = input.providers.find(
    (entry) => entry.instanceId === input.fallbackSelection?.instanceId,
  );
  if (
    !provider ||
    !window ||
    !fallback?.enabled ||
    !fallback.installed ||
    fallback.auth.status === "unauthenticated" ||
    !isProviderAvailable(fallback) ||
    exhaustedUsageWindow(fallback, input.now, input.fallbackSelection.model) ||
    (input.settings &&
      !resolveProjectProviderInstanceEnabled(
        input.settings,
        input.projectId ?? null,
        fallback.instanceId,
      ))
  )
    return unchanged;
  return {
    selection: input.fallbackSelection,
    fallback: { provider, resetsAt: window.resetsAt ?? null },
  };
}

export const CHATGPT_USAGE_URL = "https://chatgpt.com/#settings/Usage";
export const CHATGPT_USAGE_LIMIT_CODE = "subscription_sharing_usage_limit_exceeded";
/** A ChatGPT Business admin caps plan use in other apps; only the admin can raise it. */
export const CHATGPT_WORKSPACE_USAGE_LIMIT_CODE =
  "subscription_sharing_workplace_individual_usage_limit_exceeded";
/** OpenAI's partner guidelines fix this wording; the user sends it to their admin themselves. */
export const CHATGPT_WORKSPACE_ADMIN_REQUEST =
  "I've reached the limit for using my ChatGPT plan in T3 Code. Could you increase our workspace's usage limits so I can continue?\n\nGo to admin.openai.com → Workspace → Usage limits. Thank you!";

export function usesChatGptSharing(provider: ServerProvider | null | undefined): boolean {
  return provider?.auth.status === "authenticated" && provider.auth.subscriptionSharing === true;
}

export const CURSOR_USAGE_WINDOWS = [
  {
    id: "totalPercentUsed",
    label: "Overall",
    description: "All usage on your plan this billing cycle.",
  },
  {
    id: "autoPercentUsed",
    label: "Cursor Models",
    description: "Grok, Composer, and Auto use this allowance.",
  },
  {
    id: "apiPercentUsed",
    label: "Other Models",
    description: "Usage allowance for third-party models such as Claude, GPT, and Gemini.",
  },
] as const;

export function cursorUsageWindowDetails(id: string, pool: LimitPool) {
  const details = CURSOR_USAGE_WINDOWS.find((window) => window.id === id);
  return details &&
    ((pool.windows.length === 1 && id === "totalPercentUsed") || hasDuplicateCursorTotal(pool))
    ? { ...details, label: null, description: undefined }
    : details;
}

function cursorUsageWindowRank(id: string): number {
  const rank = CURSOR_USAGE_WINDOWS.findIndex((window) => window.id === id);
  return rank < 0 ? CURSOR_USAGE_WINDOWS.length : rank;
}

export function providersWithLimits(
  providers: readonly ServerProvider[],
): readonly ServerProvider[] {
  return providers.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      isProviderAvailable(provider) &&
      provider.usageLimits !== undefined,
  );
}

// Drivers pool limits per driver; a group overrides that with the adapter's own scope.
function limitsGroupKey(provider: Pick<ServerProvider, "driver" | "usageLimits">): string {
  return provider.usageLimits?.group?.id ?? provider.driver;
}

function sharesLimitsScope(
  selected: Pick<ServerProvider, "driver" | "usageLimits">,
  candidate: Pick<ServerProvider, "driver" | "usageLimits">,
): boolean {
  return limitsGroupKey(candidate) === limitsGroupKey(selected);
}

export type LimitPresentations = ReadonlyMap<
  EnvironmentId,
  {
    readonly entry: { readonly target: { readonly label: string } };
    readonly serverConfig: {
      readonly providers: readonly ServerProvider[];
      readonly usageLimitSources?: UsageLimitSourceSnapshots | undefined;
    } | null;
  }
>;

export function collectExternalUsageLinks(
  presentations: LimitPresentations,
  accountLabel = (provider: string, environment: string) => `${provider} on ${environment}`,
) {
  const links = new Map<
    string,
    {
      readonly label: string;
      readonly url: string;
      readonly message: string | undefined;
      readonly accounts: readonly string[];
    }
  >();
  for (const presentation of presentations.values()) {
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      const limits = provider.usageLimits;
      const external = limits?.externalUsage;
      // Factory Droid already renders native quota windows when authenticated, so repeating a billing
      // link card duplicates it. OpenCode Console deliberately keeps its workspace link alongside windows.
      const hasRedundantNativeWindows =
        (limits?.windows.length ?? 0) > 0 && provider.driver !== "opencode";
      if (external && !hasRedundantNativeWindows && provider.auth.status !== "unauthenticated") {
        const account = accountLabel(
          provider.displayName ?? provider.instanceId,
          presentation.entry.target.label,
        );
        links.set(external.url, {
          ...external,
          message: provider.usageLimits?.unavailable?.message,
          accounts: [...new Set([...(links.get(external.url)?.accounts ?? []), account])],
        });
      }
    }
  }
  return [...links.values()];
}

function accountKey(
  driver: ServerProvider["driver"],
  email: string | undefined,
  limits?: ServerProviderUsageLimits,
): string | null {
  const scope = limits?.group?.id ?? driver;
  const normalizedEmail = email?.trim().toLowerCase();
  if (normalizedEmail) return `${scope}:${normalizedEmail}`;
  return limits?.credentialFingerprint
    ? `${scope}:credential:${limits.credentialFingerprint}`
    : null;
}

interface AccountReport {
  readonly driver: ServerProvider["driver"];
  readonly email?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly usageLimits?: ServerProviderUsageLimits | undefined;
}

const nativeReport = (provider: ServerProvider): AccountReport => ({
  driver: provider.driver,
  email: provider.auth.email,
  workspaceId: provider.auth.workspaceId,
  usageLimits: provider.usageLimits,
});

// Include every enabled login, even unreadable workspaces.
function accountKeyResolver(reports: Iterable<AccountReport>) {
  const workspaces = new Map<string, Set<string>>();
  for (const report of reports) {
    const key = accountKey(report.driver, report.email, report.usageLimits);
    if (key && report.workspaceId) {
      workspaces.set(key, (workspaces.get(key) ?? new Set()).add(report.workspaceId));
    }
  }
  return (report: AccountReport): string | null => {
    const key = accountKey(report.driver, report.email, report.usageLimits);
    if (!key) return null;
    if (report.workspaceId) return `${key}:${report.workspaceId}`;
    const known = workspaces.get(key);
    if (!known) return key;
    return known.size === 1 ? `${key}:${[...known][0]}` : null;
  };
}

const hubAccountName = (account: { readonly id: string }) => account.id.replace(/\.json$/i, "");

function limitAccountKeyResolver(presentations: LimitPresentations) {
  return accountKeyResolver(
    [...presentations.values()].flatMap((presentation) => [
      ...(presentation.serverConfig?.providers ?? [])
        .filter((provider) => provider.enabled)
        .map(nativeReport),
      ...(presentation.serverConfig?.usageLimitSources ?? []).flatMap((source) => source.accounts),
    ]),
  );
}

const nativeRowKey = (
  resolveKey: ReturnType<typeof accountKeyResolver>,
  environmentId: EnvironmentId,
  provider: ServerProvider,
) => resolveKey(nativeReport(provider)) ?? `${environmentId}:${provider.instanceId}`;

const hubRowKey = (
  resolveKey: ReturnType<typeof accountKeyResolver>,
  environmentId: EnvironmentId,
  source: UsageLimitSourceSnapshot,
  account: UsageLimitSourceAccount,
) =>
  resolveKey(account) ??
  `${hubIdentity(environmentId, source)}:${account.id}${account.workspaceId ? `:${account.workspaceId}` : ""}`;

// Source ids are environment-local, so only a remote endpoint names the same hub across environments.
function hubIdentity(environmentId: EnvironmentId, source: UsageLimitSourceSnapshot): string {
  // The server supplies canonical endpoints; native URL polyfills can misparse IPv6 hosts.
  const endpoint = source.endpoint;
  const host = endpoint?.match(/^https?:\/\/(\[[\da-f:.]+\]|[^:/?#@]+)(?::\d+)?(?:\/|$)/)?.[1];
  const local =
    !host ||
    isLocalLoopbackHost(host) ||
    isWildcardHost(host) ||
    // Each machine resolves these to itself too; shared host classification leaves them out.
    /\.localhost\.*$|^\[::ffff:(?:127\.|7f[\da-f]{2}:)/i.test(host);
  return endpoint && !local ? endpoint : `${environmentId}:${source.id}`;
}

export interface LimitAccount {
  readonly key: string;
  readonly driver: ServerProvider["driver"];
  readonly displayName: string | null;
  readonly iconUrl?: string | undefined;
  readonly email: string | undefined;
  readonly plan: string | undefined;
  readonly accentColor: string | undefined;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly sourceLabel: string | null;
  readonly redeem: {
    readonly environmentId: EnvironmentId;
    readonly input: ProviderConsumeResetCreditInput;
  } | null;
  readonly limits: ServerProviderUsageLimits;
}

export function collectLimitAccounts(presentations: LimitPresentations): readonly LimitAccount[] {
  const accounts = new Map<string, LimitAccount>();
  const creditSources = new Map<string, LimitAccount>();
  const hubRedeems = new Map<string, LimitAccount>();
  const planSources = new Map<string, LimitAccount>();
  const merge = (key: string, next: LimitAccount) => {
    // Prefer hub redemption to clear its routing cooldown too; displayed balance still follows the freshest read.
    const previousHub = hubRedeems.get(key);
    if (
      next.redeem &&
      "sourceId" in next.redeem.input &&
      (!previousHub || Date.parse(next.limits.checkedAt) > Date.parse(previousHub.limits.checkedAt))
    ) {
      hubRedeems.set(key, next);
    }
    const previousCredit = creditSources.get(key);
    if (
      next.limits.resetCredits &&
      (!previousCredit ||
        Date.parse(next.limits.checkedAt) > Date.parse(previousCredit.limits.checkedAt))
    ) {
      creditSources.set(key, next);
    }
    const previousPlan = planSources.get(key);
    if (
      next.plan &&
      (!previousPlan ||
        Date.parse(next.limits.checkedAt) > Date.parse(previousPlan.limits.checkedAt))
    ) {
      planSources.set(key, next);
    }
    const previous = accounts.get(key);
    if (!previous) {
      accounts.set(key, next);
      return;
    }
    const fresher = Date.parse(next.limits.checkedAt) > Date.parse(previous.limits.checkedAt);
    const environments = [
      ...previous.environments,
      ...next.environments.filter(
        (candidate) =>
          !previous.environments.some((seen) => seen.environmentId === candidate.environmentId),
      ),
    ];
    const winner = fresher ? next : previous;
    const creditSource = creditSources.get(key);
    // A hub e-mail names the account better than the driver's default instance name.
    const hubEmail = [previous, next].some(
      (account) => account.environments.length === 0 && account.email,
    );
    const displayName = previous.displayName ?? next.displayName;
    accounts.set(key, {
      ...previous,
      displayName:
        hubEmail &&
        displayName?.toLowerCase() === PROVIDER_DISPLAY_NAMES[previous.driver]?.toLowerCase()
          ? null
          : displayName,
      iconUrl: previous.iconUrl ?? next.iconUrl,
      plan: planSources.get(key)?.plan ?? previous.plan ?? next.plan,
      accentColor: previous.accentColor ?? next.accentColor,
      environments,
      sourceLabel: environments.length > 0 ? null : (previous.sourceLabel ?? next.sourceLabel),
      redeem:
        hubRedeems.get(key)?.redeem ??
        (creditSource ? creditSource.redeem : (winner.redeem ?? previous.redeem ?? next.redeem)),
      limits: {
        ...winner.limits,
        ...(creditSource?.limits.resetCredits
          ? { resetCredits: creditSource.limits.resetCredits }
          : { resetCredits: undefined }),
      },
    });
  };
  const resolveKey = limitAccountKeyResolver(presentations);
  for (const [environmentId, presentation] of presentations) {
    const label = presentation.entry.target.label;
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      if (!provider.usageLimits || limitsNotice(provider.usageLimits) !== null) continue;
      merge(nativeRowKey(resolveKey, environmentId, provider), {
        key: `${environmentId}:${provider.instanceId}`,
        driver: provider.driver,
        displayName: provider.displayName?.trim() || null,
        iconUrl: provider.iconUrl,
        email: provider.auth.email,
        plan: provider.auth.label,
        accentColor: provider.accentColor,
        environments: [{ environmentId, label }],
        sourceLabel: null,
        redeem: { environmentId, input: { instanceId: provider.instanceId } },
        limits: provider.usageLimits,
      });
    }
  }
  const labelEnvironment = presentations.size > 1;
  for (const [environmentId, presentation] of presentations) {
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      const sourceLabel = labelEnvironment
        ? `${presentation.entry.target.label} · ${source.label}`
        : source.label;
      for (const account of source.accounts) {
        if (limitsNotice(account.usageLimits) !== null) continue;
        const resolved = resolveKey(account);
        // A resolved account already has an identity; its public key must stay distinct from others'.
        const hub = resolved ? `${environmentId}:${source.id}` : hubIdentity(environmentId, source);
        const key = `${hub}:${account.id}${account.workspaceId ? `:${account.workspaceId}` : ""}`;
        merge(hubRowKey(resolveKey, environmentId, source, account), {
          key,
          driver: account.driver,
          displayName: account.email ? null : hubAccountName(account),
          iconUrl: undefined,
          email: account.email,
          plan: account.plan,
          accentColor: undefined,
          environments: [],
          sourceLabel,
          redeem: account.usageLimits.resetCredits?.nextCreditId
            ? {
                environmentId,
                input: {
                  sourceId: source.id,
                  accountId: account.id,
                  creditId: account.usageLimits.resetCredits.nextCreditId,
                },
              }
            : null,
          limits: account.usageLimits,
        });
      }
    }
  }
  return [...accounts.values()];
}

/** Hub accounts whose read failed and that no other report shows as a row, with their names. */
export function unshownFailedHubAccounts(
  presentations: LimitPresentations,
): ReadonlyMap<UsageLimitSourceAccount, string> {
  const resolveKey = limitAccountKeyResolver(presentations);
  const shownRows = new Set<string>();
  for (const [environmentId, presentation] of presentations) {
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      if (provider.usageLimits && limitsNotice(provider.usageLimits) === null) {
        shownRows.add(nativeRowKey(resolveKey, environmentId, provider));
      }
    }
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      for (const account of source.accounts) {
        if (limitsNotice(account.usageLimits) === null) {
          shownRows.add(hubRowKey(resolveKey, environmentId, source, account));
        }
      }
    }
  }
  const failed = new Map<UsageLimitSourceAccount, string>();
  for (const [environmentId, presentation] of presentations) {
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      for (const account of source.accounts) {
        if (account.usageLimits.unavailable?.reason !== "probeFailed") continue;
        if (shownRows.has(hubRowKey(resolveKey, environmentId, source, account))) continue;
        failed.set(account, account.email ?? hubAccountName(account));
      }
    }
  }
  return failed;
}

export interface LimitPoolMember {
  readonly account: LimitAccount;
  readonly window: ServerProviderUsageWindow;
  readonly refillPercent: number;
}

export interface LimitPoolWindow {
  readonly id: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly label: string;
  readonly members: readonly LimitPoolMember[];
  readonly columns: ReadonlyArray<
    LimitPoolMember | { readonly account: LimitAccount; readonly window: null }
  >;
  readonly remainingPercent: number;
  readonly usedPercent: number;
  readonly pace: LimitPace | null;
  readonly resets: ReadonlyArray<{
    readonly member: LimitPoolMember;
    readonly at: number;
    readonly restoresPercent: number;
  }>;
}

export interface LimitPool {
  readonly driver: ServerProvider["driver"];
  readonly id: string;
  readonly title: string;
  readonly iconUrl: string | undefined;
  readonly accounts: readonly LimitAccount[];
  readonly windows: readonly LimitPoolWindow[];
}

function hasDuplicateCursorTotal(pool: LimitPool): boolean {
  if (pool.windows.length !== 2) return false;
  const total = pool.windows.find((window) => window.id === "totalPercentUsed");
  const auto = pool.windows.find((window) => window.id === "autoPercentUsed");
  return (
    total !== undefined &&
    auto !== undefined &&
    total.members.length === auto.members.length &&
    total.members.every(({ account, window }) =>
      account.limits.windows.some(
        (candidate) =>
          candidate.id === auto.id &&
          candidate.kind === auto.kind &&
          candidate.usedPercent === window.usedPercent &&
          candidate.resetsAt === window.resetsAt,
      ),
    )
  );
}

export function displayLimitWindows(pool: LimitPool) {
  if (pool.id === "acpRegistry:factory-droid") {
    const tierOrder = (id: string) =>
      id.startsWith("standard-") ? 0 : id.startsWith("core-") ? 1 : 2;
    return [...pool.windows].sort(
      (left, right) =>
        tierOrder(left.id) - tierOrder(right.id) ||
        WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind] ||
        left.id.localeCompare(right.id),
    );
  }
  if (pool.driver === "antigravity") {
    return [...pool.windows].sort(
      (left, right) =>
        Number(!left.id.startsWith("gemini-")) - Number(!right.id.startsWith("gemini-")) ||
        left.id
          .replace(/-(5h|weekly|quota)$/, "")
          .localeCompare(right.id.replace(/-(5h|weekly|quota)$/, "")) ||
        WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind],
    );
  }
  if (pool.driver !== "cursor") return pool.windows;
  const hasAuto = pool.windows.some((window) => window.id === "autoPercentUsed");
  const hasApi = pool.windows.some((window) => window.id === "apiPercentUsed");
  const hideTotal = (hasAuto && hasApi) || hasDuplicateCursorTotal(pool);
  return pool.windows
    .filter((window) => !hideTotal || window.id !== "totalPercentUsed")
    .sort((left, right) => cursorUsageWindowRank(left.id) - cursorUsageWindowRank(right.id));
}

const WINDOW_KIND_ORDER: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

export function collectLimitPools(
  accounts: readonly LimitAccount[],
  now: number,
): readonly LimitPool[] {
  const byGroup = new Map<string, LimitAccount[]>();
  for (const account of accounts) {
    const groupId = account.limits.group?.id ?? account.driver;
    const list = byGroup.get(groupId);
    if (list) list.push(account);
    else byGroup.set(groupId, [account]);
  }
  return [...byGroup].map(([id, members]) => {
    const driver = members[0]!.driver;
    const orderWindow = members
      .flatMap((account) => account.limits.windows)
      .sort((left, right) => WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind])[0];
    const orderReset = (account: LimitAccount) => {
      const window = account.limits.windows.find(
        (window) => orderWindow && poolKey(driver, window) === poolKey(driver, orderWindow),
      );
      return (
        (window ? resetMillis(poolMember(account, window, now).window) : null) ??
        Number.POSITIVE_INFINITY
      );
    };
    const sorted = [...members].sort(
      (left, right) =>
        orderReset(left) - orderReset(right) ||
        accountSortName(left).localeCompare(accountSortName(right)) ||
        left.key.localeCompare(right.key),
    );
    const title =
      members[0]?.limits.group?.label ?? PROVIDER_DISPLAY_NAMES[driver] ?? String(driver);
    return {
      driver,
      id,
      title,
      iconUrl: sorted.find((member) => member.iconUrl)?.iconUrl,
      accounts: sorted,
      windows: poolWindows(sorted, now),
    };
  });
}

function accountSortName(account: LimitAccount): string {
  return (account.displayName ?? account.email ?? account.key).toLowerCase();
}

const CODEX_PLAN_CAPACITY: Record<string, number> = {
  "ChatGPT Plus Subscription": 1,
  "ChatGPT Pro 100 Subscription": 5,
  "ChatGPT Pro 200 Subscription": 20,
};
// Claude's published plan multipliers describe the session allowance only.
const CLAUDE_SESSION_CAPACITY: Record<string, number> = { Pro: 1, Max: 5, Ultra: 20 };

function planCapacity(account: LimitAccount, kind: ServerProviderUsageWindow["kind"]) {
  if (!account.plan) return undefined;
  if (account.driver === "codex" && (kind === "session" || kind === "weekly")) {
    return CODEX_PLAN_CAPACITY[account.plan];
  }
  if (account.driver === "claudeAgent" && kind === "session") {
    return CLAUDE_SESSION_CAPACITY[account.plan];
  }
  return undefined;
}

// Codex ids name slots, so pool by kind; other drivers' ids identify distinct allowances.
function poolKey(driver: ServerProvider["driver"], window: ServerProviderUsageWindow): string {
  return driver === "codex" ? window.kind : `${window.kind}:${window.id}`;
}

function poolMember(account: LimitAccount, reported: ServerProviderUsageWindow, now: number) {
  const spentWeekly =
    reported.kind === "session"
      ? account.limits.windows.find(
          (window) =>
            window.usedPercent >= 100 &&
            (account.driver === "claudeAgent"
              ? window.id === "seven_day"
              : account.driver === "codex" && window.kind === "weekly"),
        )
      : undefined;
  if (!spentWeekly) return { account, window: reported, refillPercent: reported.usedPercent };

  const weeklyReset = resetMillis(spentWeekly);
  const sessionReset = resetMillis(reported);
  const cutoff = Math.max(now, Date.parse(account.limits.checkedAt));
  let resetsAt: string | undefined;
  let refillPercent = 0;
  // A stale or missing clock cannot tell us when blocked quota becomes usable.
  if (
    weeklyReset !== null &&
    sessionReset !== null &&
    weeklyReset > cutoff &&
    sessionReset > cutoff
  ) {
    if (sessionReset <= weeklyReset) {
      resetsAt = spentWeekly.resetsAt;
      refillPercent = 100;
    } else if (reported.usedPercent >= 100) {
      resetsAt = reported.resetsAt;
      refillPercent = 100;
    } else {
      resetsAt = spentWeekly.resetsAt;
      refillPercent = 100 - Math.max(0, Math.min(100, reported.usedPercent));
    }
  }
  return {
    account,
    // Suppression is not session spending, so it has no session pace clock.
    window: { ...reported, usedPercent: 100, resetsAt, windowDurationMins: undefined },
    refillPercent,
  };
}

function poolWindows(accounts: readonly LimitAccount[], now: number): readonly LimitPoolWindow[] {
  const byKey = new Map<string, LimitPoolMember[]>();
  for (const account of accounts) {
    for (const reported of account.limits.windows) {
      const member = poolMember(account, reported, now);
      const { window } = member;
      const pooled = poolKey(account.driver, window);
      const key = byKey.get(pooled)?.some((member) => member.account === account)
        ? `${window.kind}:${window.id}`
        : pooled;
      const list = byKey.get(key);
      if (list) list.push(member);
      else byKey.set(key, [member]);
    }
  }
  const pools = [...byKey].map(([key, members]): LimitPoolWindow => {
    const memberByAccount = new Map(members.map((member) => [member.account.key, member]));
    const first = members[0]!.window;
    const id = members[0]!.account.driver === "codex" ? key : first.id;
    // One unknown plan makes the pool incomparable by plan, so every member then counts once.
    const capacities = members.map((m) => planCapacity(m.account, first.kind));
    const weights = capacities.every((capacity) => capacity !== undefined)
      ? capacities
      : members.map(() => 1);
    const weightOf = new Map(members.map((m, index) => [m, weights[index]!]));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const usedPercent =
      members.reduce((sum, m) => sum + m.window.usedPercent * weightOf.get(m)!, 0) / totalWeight;
    // Judge pace only for windows with reset clocks; others add spend without elapsed time.
    const timed = members.flatMap((m) => {
      const share = elapsedShare(m.window, now);
      return share === null
        ? []
        : [{ used: m.window.usedPercent, elapsed: share, weight: weightOf.get(m)! }];
    });
    const timedWeight = timed.reduce((sum, t) => sum + t.weight, 0);
    const timedUsed = timed.reduce((sum, t) => sum + t.used * t.weight, 0) / timedWeight;
    const meanElapsed =
      timed.length > 0
        ? timed.reduce((sum, t) => sum + t.elapsed * t.weight, 0) / timedWeight
        : null;
    const resets = members
      .flatMap((member) => {
        const at = resetMillis(member.window);
        return at === null
          ? []
          : [
              {
                member,
                at,
                restoresPercent: Math.round(
                  (member.refillPercent * weightOf.get(member)!) / totalWeight,
                ),
              },
            ];
      })
      .sort((left, right) => left.at - right.at);
    return {
      id,
      kind: first.kind,
      label: first.label,
      members,
      columns: accounts.map(
        (account) => memberByAccount.get(account.key) ?? { account, window: null },
      ),
      usedPercent: Math.round(usedPercent),
      remainingPercent: Math.round(100 - usedPercent),
      pace: meanElapsed === null ? null : paceOfShares(timedUsed, meanElapsed),
      resets,
    };
  });
  return pools.sort((left, right) => WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind]);
}

function limitsNotice(limits: ServerProviderUsageLimits): string | null {
  if (limits.unavailable?.reason === "unsupported") {
    return limits.unavailable.message ?? "This account has no subscription limits.";
  }
  if (limits.unavailable?.reason === "probeFailed") {
    return limits.unavailable.message ?? "Could not read limits.";
  }
  return limits.windows.length === 0 ? "No limits reported." : null;
}

export function remainingPercent(window: ServerProviderUsageWindow): number {
  return Math.round(100 - Math.max(0, Math.min(100, window.usedPercent)));
}

function resetMillis(window: ServerProviderUsageWindow): number | null {
  if (window.resetsAt === undefined) return null;
  const at = Date.parse(window.resetsAt);
  return Number.isFinite(at) ? at : null;
}

export function elapsedShare(window: ServerProviderUsageWindow, now: number): number | null {
  const resetsAt = resetMillis(window);
  if (resetsAt === null || window.windowDurationMins === undefined) return null;
  const length = window.windowDurationMins * MINUTE;
  if (length <= 0) return null;
  return Math.max(0, Math.min(1, (length - (resetsAt - now)) / length));
}

// Bars show quota remaining, so even pace tracks time remaining.
export function paceRemainingPercent(
  window: ServerProviderUsageWindow,
  now: number,
): number | null {
  const elapsed = elapsedShare(window, now);
  return elapsed === null ? null : Math.round((1 - elapsed) * 100);
}

export type LimitPace = "ahead" | "on" | "under";

export function paceOf(window: ServerProviderUsageWindow, now: number): LimitPace | null {
  const elapsed = elapsedShare(window, now);
  return elapsed === null ? null : paceOfShares(window.usedPercent, elapsed);
}

function paceOfShares(usedPercent: number, elapsed: number): LimitPace {
  const gap = usedPercent - elapsed * 100;
  if (gap > 5) return "ahead";
  if (gap < -5) return "under";
  return "on";
}

/** One redeemable reset as clients offer it; `input` already names the chosen credit. */
export interface ResetCreditChoice {
  readonly key: string;
  readonly summary: string;
  readonly actionLabel: string;
  readonly confirmDescription: string;
  readonly availableCount: number;
  readonly input: ProviderConsumeResetCreditInput;
}

export type ResetCountdown =
  | { readonly kind: "now" }
  | { readonly kind: "momentarily" }
  | { readonly kind: "in"; readonly ms: number };

export function resetCountdown(
  window: ServerProviderUsageWindow,
  now: number,
): ResetCountdown | null {
  const resetsAt = resetMillis(window);
  if (resetsAt === null) return null;
  if (resetsAt <= now) return { kind: "now" };
  if (resetsAt - now < MINUTE) return { kind: "momentarily" };
  return { kind: "in", ms: resetsAt - now };
}

export const USAGE_LIMITS_COMMAND = {
  name: "usage-limits",
  description: "Show this provider's usage limits",
} satisfies ServerProviderSlashCommand;

export function isUsageLimitsCommand(prompt: string): boolean {
  return prompt.trim().toLowerCase() === "/usage-limits";
}

export function hasProviderUsageLimits(
  provider: Pick<ServerProvider, "driver" | "usageLimits">,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
): boolean {
  return (
    providersWithLimits(providers).some((candidate) => sharesLimitsScope(provider, candidate)) ||
    (provider.usageLimits?.group === undefined &&
      sources.some(
        (source) =>
          source.accounts.some((account) => account.driver === provider.driver) ||
          (source.error !== undefined && source.accounts.length === 0),
      ))
  );
}

export function sameUsageLimitCommandCoverage(
  previous: UsageLimitSourceSnapshots,
  next: UsageLimitSourceSnapshots,
): boolean {
  const coverage = (sources: UsageLimitSourceSnapshots) =>
    new Set(
      sources.flatMap((source) =>
        source.error !== undefined && source.accounts.length === 0
          ? ["*"]
          : source.accounts.map((account) => String(account.driver)),
      ),
    );
  const before = coverage(previous);
  const after = coverage(next);
  return before.size === after.size && [...before].every((driver) => after.has(driver));
}

/** Advertise on workspace catalogs too, which replace the global command list. */
export function withUsageLimitsCommands(
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
): ServerProvider[] {
  const supportedScopes = new Set(providersWithLimits(providers).map(limitsGroupKey));
  const sourceDrivers = new Set<string>(
    sources.flatMap((source) => source.accounts.map((account) => account.driver)),
  );
  const unreadableSource = sources.some(
    (source) => source.error !== undefined && source.accounts.length === 0,
  );
  return providers.map((provider) => {
    const supported =
      supportedScopes.has(limitsGroupKey(provider)) ||
      (provider.usageLimits?.group === undefined &&
        (unreadableSource || sourceDrivers.has(provider.driver)));
    if (!supported) return provider;
    const commands = (items: readonly ServerProviderSlashCommand[]) => [
      ...items.filter((command) => command.name !== USAGE_LIMITS_COMMAND.name),
      USAGE_LIMITS_COMMAND,
    ];
    return {
      ...provider,
      slashCommands: commands(provider.slashCommands),
      ...(provider.workspaceSnapshots
        ? {
            workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
              ...snapshot,
              slashCommands: commands(snapshot.slashCommands),
            })),
          }
        : {}),
    };
  });
}

/** The hubs an instance sends its requests through: those whose address is its endpoint. */
export function instanceHubs(
  provider: ServerProvider,
  sources: UsageLimitSourceSnapshots,
): UsageLimitSourceSnapshots {
  const endpoint = provider.auth.endpoint;
  return endpoint === undefined ? [] : sources.filter((source) => source.origin === endpoint);
}

// Antigravity meters Gemini Argon, Gemini Carbon, other Gemini, and Claude/GPT models apart.
function antigravityQuotaFamily(id: string) {
  if (!id.startsWith("gemini")) return "shared";
  return id.includes("argon") ? "argon" : id.includes("carbon") ? "carbon" : "gemini";
}

/** Each Antigravity quota blocks only the models it meters. */
export function antigravityWindowLimitsModel(
  window: Pick<ServerProviderUsageWindow, "id">,
  model: string | null,
): boolean {
  // A hub can prefix model ids, such as "ag/gemini-3.1-pro".
  const base = model?.slice(model.lastIndexOf("/") + 1);
  // An alias such as "fast" may route to either quota, so both hold it back.
  if (base === undefined || !/^(gemini|claude|gpt)/.test(base)) return true;
  return antigravityQuotaFamily(window.id) === antigravityQuotaFamily(base);
}

/** The hub accounts that serve a model: those that list it, else every account of the driver. */
export function hubRoutes(
  sources: UsageLimitSourceSnapshots,
  driver: ServerProvider["driver"],
  model: string | null,
): (account: UsageLimitSourceAccount) => boolean {
  // Claude Code's 1M-context suffix is not part of the model id a hub routes.
  const full = model?.replace(/\[1m\]$/i, "");
  // The hub routes a thinking suffix such as "gpt-5.2(high)" by its base model when one lists it.
  const base = full?.replace(/\([^)]*\)$/, "");
  const lists = (id: string | undefined) =>
    sources.some((source) => source.accounts.some((account) => account.models?.includes(id ?? "")));
  const slug = lists(base) ? base : full;
  const listed = (account: UsageLimitSourceAccount) =>
    slug !== undefined && account.models?.includes(slug) === true;
  const serving = new Set(
    sources.flatMap((source) => source.accounts.filter(listed).map((account) => account.driver)),
  );
  // Model ids such as "opus" are aliases no hub lists, so no listing falls back to the driver.
  if (serving.size === 0)
    return (account) => account.driver === driver && account.models?.length !== 0;
  // An account whose model list was unreadable may serve the model too.
  return (account) =>
    account.models ? listed(account) : serving.has(account.driver) || account.driver === driver;
}

export function collectProviderUsageLimits(
  instanceId: ProviderInstanceId,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
  model: string | null = null,
): UsageLimitsReport | null {
  const selected = providers.find((provider) => provider.instanceId === instanceId);
  if (!selected) return null;
  // Hub accounts carry no group, so they never belong to a grouped provider's report.
  const scopedSources = selected.usageLimits?.group === undefined ? sources : [];
  // Only an instance sent to a hub is known to reach the accounts that hub routes its model to.
  const hubs = instanceHubs(selected, scopedSources);
  const routes =
    hubs.length > 0
      ? hubRoutes(hubs, selected.driver, model)
      : (account: UsageLimitSourceAccount) => account.driver === selected.driver;
  const shownHubs = hubs.length > 0 ? hubs : scopedSources;
  const drivers = new Set(
    shownHubs.flatMap((source) => source.accounts.filter(routes).map((account) => account.driver)),
  );
  if (drivers.size === 0) drivers.add(selected.driver);
  const scopes = [...drivers].map((driver) => ({ driver, usageLimits: selected.usageLimits }));
  if (!scopes.some((scope) => hasProviderUsageLimits(scope, providers, scopedSources))) return null;
  const resolveKey = accountKeyResolver([
    ...providers.filter((provider) => provider.enabled).map(nativeReport),
    ...scopedSources.flatMap((source) => source.accounts),
  ]);
  // Behind a hub, a local login counts only when it is one of the accounts the hub routes to.
  const routedKeys =
    hubs.length > 0
      ? new Set(hubs.flatMap((source) => source.accounts.filter(routes).map(resolveKey)))
      : null;
  type NativeSnapshot = { provider: ServerProvider; limits: ServerProviderUsageLimits };
  const nativeByAccount = new Map<
    string,
    { usage: NativeSnapshot; credits: NativeSnapshot | null }
  >();
  for (const provider of providersWithLimits(providers)) {
    if (!provider.usageLimits || !scopes.some((scope) => sharesLimitsScope(scope, provider))) {
      continue;
    }
    const accountKey = resolveKey(nativeReport(provider));
    if (routedKeys && (accountKey === null || !routedKeys.has(accountKey))) continue;
    const snapshot = { provider, limits: provider.usageLimits };
    const key = accountKey ?? `instance:${provider.instanceId}`;
    const previous = nativeByAccount.get(key);
    const previousUsable = previous ? limitsNotice(previous.usage.limits) === null : false;
    const usable = limitsNotice(snapshot.limits) === null;
    const providerWins =
      !previous ||
      (usable && !previousUsable) ||
      (usable === previousUsable &&
        Date.parse(snapshot.limits.checkedAt) > Date.parse(previous.usage.limits.checkedAt));
    const previousCredit = previous?.credits;
    const credits =
      snapshot.limits.resetCredits &&
      (!previousCredit ||
        Date.parse(snapshot.limits.checkedAt) > Date.parse(previousCredit.limits.checkedAt))
        ? snapshot
        : (previousCredit ?? null);
    nativeByAccount.set(key, {
      usage: providerWins ? snapshot : previous.usage,
      credits,
    });
  }
  const native = [...nativeByAccount.values()];
  const nativeAccountKeys = new Set(
    native.flatMap(({ usage: { provider, limits } }) => {
      const key = resolveKey(nativeReport(provider));
      return key && limits.windows.length && !limits.unavailable ? [key] : [];
    }),
  );
  const accounts: Array<UsageLimitsReport["accounts"][number]> = [];
  const notices: string[] = [];
  for (const {
    usage: { provider, limits },
    credits,
  } of native) {
    const key = resolveKey(nativeReport(provider));
    // Only a hub this instance reaches may redeem a credit for its thread.
    const hubCredits = shownHubs
      .flatMap((source) => source.accounts.map((account) => ({ source, account })))
      .filter(
        ({ account }) =>
          key !== null &&
          resolveKey(account) === key &&
          account.usageLimits.resetCredits &&
          !limitsNotice(account.usageLimits),
      )
      .sort(
        (a, b) =>
          Date.parse(b.account.usageLimits.checkedAt) - Date.parse(a.account.usageLimits.checkedAt),
      )[0];
    const hubCreditId = hubCredits?.account.usageLimits.resetCredits?.nextCreditId;
    const showHubCredits =
      hubCredits &&
      (!credits ||
        Date.parse(hubCredits.account.usageLimits.checkedAt) >
          Date.parse(credits.limits.checkedAt));
    const shownCredits = showHubCredits
      ? hubCredits.account.usageLimits.resetCredits
      : credits?.limits.resetCredits;
    accounts.push({
      id: provider.instanceId,
      driver: provider.driver,
      label: `${provider.displayName?.trim() || String(provider.driver)} [${provider.instanceId}]`,
      ...(provider.auth.label ? { plan: provider.auth.label } : {}),
      instanceId: provider.instanceId,
      resetCreditInput:
        hubCreditId && hubCredits
          ? {
              sourceId: hubCredits.source.id,
              accountId: hubCredits.account.id,
              creditId: hubCreditId,
            }
          : { instanceId: credits?.provider.instanceId ?? provider.instanceId },
      ...(provider.displayName ? { displayName: provider.displayName } : {}),
      ...(provider.accentColor ? { accentColor: provider.accentColor } : {}),
      ...(provider.auth.email ? { email: provider.auth.email } : {}),
      limits: shownCredits ? { ...limits, resetCredits: shownCredits } : limits,
    });
  }
  for (const source of shownHubs) {
    const matching = source.accounts.filter(routes);
    for (const account of matching) {
      const key = resolveKey(account);
      if (key && nativeAccountKeys.has(key)) continue;
      accounts.push({
        id: `${source.id}:${account.id}`,
        driver: account.driver,
        label: `${source.label} · ${hubAccountName(account)}`,
        sourceLabel: "CLI Proxy",
        ...(account.usageLimits.resetCredits?.nextCreditId
          ? {
              resetCreditInput: {
                sourceId: source.id,
                accountId: account.id,
                creditId: account.usageLimits.resetCredits.nextCreditId,
              },
            }
          : {}),
        ...(account.plan ? { plan: account.plan } : {}),
        ...(account.email ? { email: account.email } : {}),
        limits: account.usageLimits,
      });
    }
    if (source.error && (matching.length > 0 || source.accounts.length === 0)) {
      notices.push(`${source.label}: ${source.error}`);
    }
  }
  return { createdAt: DateTime.formatIso(DateTime.makeUnsafe(now)), accounts, notices };
}

const QUOTA_HEALTHY_RUNWAY_MIN_PERCENT = 10;
/**
 * Default empirical cycle equivalence:
 * 100% 5h ≈ 25% weekly (4x) ≈ 12.5% monthly (8x); when no 5h window exists, 100% weekly ≈ 50% monthly (2x).
 */
export const DEFAULT_QUOTA_WEEKLY_PERCENT_PER_SHORT = 25;
export const DEFAULT_QUOTA_MONTHLY_PERCENT_PER_SHORT = 12.5;
export const DEFAULT_QUOTA_MONTHLY_PERCENT_PER_WEEK = 50;
const QUOTA_RUNWAY_WEIGHT = 0.9;
const QUOTA_LONG_HEALTH_WEIGHT = 0.1;
const DAY_MINS = 24 * 60;

interface ResolvedCycleMultipliers {
  readonly weekToShort: number;
  readonly monthToShort: number;
  readonly monthToWeek: number;
}

function resolveQuotaCycleMultipliers(
  ratio: ProviderQuotaCycleRatio | undefined,
  hasShortWindow: boolean,
): ResolvedCycleMultipliers {
  const weeklyPerShort =
    ratio?.weeklyPercentPerShort !== undefined && ratio.weeklyPercentPerShort > 0
      ? ratio.weeklyPercentPerShort
      : DEFAULT_QUOTA_WEEKLY_PERCENT_PER_SHORT;
  const monthlyPerShort =
    ratio?.monthlyPercentPerShort !== undefined && ratio.monthlyPercentPerShort > 0
      ? ratio.monthlyPercentPerShort
      : hasShortWindow
        ? DEFAULT_QUOTA_MONTHLY_PERCENT_PER_SHORT
        : DEFAULT_QUOTA_MONTHLY_PERCENT_PER_WEEK;

  return {
    weekToShort: 100 / weeklyPerShort,
    monthToShort: 100 / monthlyPerShort,
    monthToWeek: hasShortWindow ? weeklyPerShort / monthlyPerShort : 100 / monthlyPerShort,
  };
}

const APIGOTO_ROUTE_PROVIDER_PATTERN = /^apigoto(?:[-_][a-z0-9]+|\d+)?$/iu;
const APIGOTO_ROLLING_WINDOW_PREFIX = "apigoto-rolling-";
const MINIMAX_WEEKLY_WINDOW_PREFIX = "minimax-weekly-";

export interface ParsedApigotoCompositeModel {
  readonly routeProvider: string;
  readonly modelName: string;
  readonly format: "json" | "slash";
}

/**
 * Parses DeepSeek Harness composite model slugs (`["apigoto-1","deepseek-flash"]` or
 * `apigoto-1/deepseek-flash`) when the route provider is an `apigoto*` key route.
 */
export function parseApigotoCompositeModel(slug: string): ParsedApigotoCompositeModel | null {
  const trimmed = slug.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.length >= 2) {
        const provider = typeof parsed[0] === "string" ? parsed[0].trim() : "";
        const model = typeof parsed[1] === "string" ? parsed[1].trim() : "";
        if (provider && model && APIGOTO_ROUTE_PROVIDER_PATTERN.test(provider)) {
          return { routeProvider: provider, modelName: model, format: "json" };
        }
      }
      return null;
    } catch {
      // Fall through to slash format.
    }
  }
  const slash = trimmed.indexOf("/");
  if (slash > 0 && slash < trimmed.length - 1) {
    const provider = trimmed.slice(0, slash).trim();
    const model = trimmed.slice(slash + 1).trim();
    if (provider && model && APIGOTO_ROUTE_PROVIDER_PATTERN.test(provider)) {
      return { routeProvider: provider, modelName: model, format: "slash" };
    }
  }
  return null;
}

/**
 * Lists all sibling `apigoto*` model slugs advertised by `provider` for the same underlying model
 * as `requestedModel`. Non-apigoto models return an empty list.
 */
export function findApigotoSiblingModelSlugs(
  provider: Pick<ServerProvider, "models">,
  requestedModel: string,
): ReadonlyArray<string> {
  const parsedRequested = parseApigotoCompositeModel(requestedModel);
  if (parsedRequested === null) return [];
  const seen = new Set<string>();
  const siblings: Array<string> = [];
  for (const candidate of provider.models) {
    const parsedCandidate = parseApigotoCompositeModel(candidate.slug);
    if (
      parsedCandidate !== null &&
      parsedCandidate.modelName === parsedRequested.modelName &&
      !seen.has(candidate.slug)
    ) {
      seen.add(candidate.slug);
      siblings.push(candidate.slug);
    }
  }
  return siblings;
}

function apigotoRouteIdFromWindow(window: ServerProviderUsageWindow): string | null {
  const id = window.id.trim().toLowerCase();
  if (!id.startsWith(APIGOTO_ROLLING_WINDOW_PREFIX)) return null;
  const routeId = id.slice(APIGOTO_ROLLING_WINDOW_PREFIX.length).trim();
  return routeId.length > 0 ? routeId : null;
}

function minimaxRouteIdFromWindow(window: ServerProviderUsageWindow): string | null {
  const id = window.id.trim().toLowerCase();
  if (!id.startsWith(MINIMAX_WEEKLY_WINDOW_PREFIX)) return null;
  const routeId = id.slice(MINIMAX_WEEKLY_WINDOW_PREFIX.length).trim();
  return routeId.length > 0 ? routeId : null;
}

function parseDshRouteProvider(slug: string): string | null {
  const trimmed = slug.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.length >= 2 && typeof parsed[0] === "string") {
        const provider = parsed[0].trim();
        return provider.length > 0 ? provider : null;
      }
      return null;
    } catch {
      // Fall through to slash format.
    }
  }
  const slash = trimmed.indexOf("/");
  if (slash > 0 && slash < trimmed.length - 1) {
    const provider = trimmed.slice(0, slash).trim();
    return provider.length > 0 ? provider : null;
  }
  return null;
}

export interface ProviderQuotaRouteEvaluation {
  readonly provider: ServerProvider;
  /** 3 = healthy effective runway (> 10%), 2 = no cached usage data, 1 = critical low runway (<= 10%) or Factory Core fallback, 0 = exhausted */
  readonly tier: 0 | 1 | 2 | 3;
  /** Ranking score (0..100): 90% unified shortest-cycle runway + 10% normalized long-term health. */
  readonly score: number;
  /** Effective remaining runway (0..100) in shortest-cycle percentage units. */
  readonly effectiveRunwayPercent: number;
  readonly shortRemainingPercent: number | null;
  readonly weeklyRemainingPercent: number | null;
  readonly monthlyRemainingPercent: number | null;
  /** Unit-normalized long-term remaining health (0..100). */
  readonly longHealthPercent: number | null;
  readonly earliestExhaustedResetMs: number | null;
  readonly checkedAtMs: number | null;
}

export interface ProviderModelRouteEvaluation extends ProviderQuotaRouteEvaluation {
  readonly model: string | undefined;
}

interface ApplicableQuotaWindowResult {
  readonly windows: ReadonlyArray<EffectiveQuotaWindow>;
  /** True when Factory Droid Standard is exhausted and only Core overage remains (capped to Tier 1). */
  readonly isSecondaryOveragePool?: boolean;
}

interface EffectiveQuotaWindow {
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly windowDurationMins: number | undefined;
  readonly remainingPercent: number;
  readonly activeResetMs: number | null;
}

function effectiveWindowAt(window: ServerProviderUsageWindow, nowMs: number): EffectiveQuotaWindow {
  const resetsAtMs = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  if (Number.isFinite(resetsAtMs) && resetsAtMs <= nowMs) {
    return {
      kind: window.kind,
      windowDurationMins: window.windowDurationMins,
      remainingPercent: 100,
      activeResetMs: null,
    };
  }
  return {
    kind: window.kind,
    windowDurationMins: window.windowDurationMins,
    remainingPercent: Math.max(0, Math.min(100, 100 - window.usedPercent)),
    activeResetMs: Number.isFinite(resetsAtMs) ? resetsAtMs : null,
  };
}

function applicableQuotaWindowsForRouting(
  provider: ServerProvider,
  nowMs: number,
  model?: string,
): ApplicableQuotaWindowResult {
  const limits = provider.usageLimits;
  if (!limits || limits.unavailable?.reason === "unsupported" || limits.windows.length === 0) {
    return { windows: [] };
  }
  const modelMatchingWindows = limits.windows.filter(
    (window) =>
      (model === undefined || window.modelIds === undefined || window.modelIds.includes(model)) &&
      (model === undefined ||
        window.providerIds === undefined ||
        window.providerIds.includes(model.split("/")[0] ?? "")),
  );
  if (modelMatchingWindows.length === 0) {
    return { windows: [] };
  }

  // DeepSeek Harness emits one rolling window per apigoto key (`apigoto-rolling-<routeId>`) and
  // one weekly window per MiniMax subscription route (`minimax-weekly-<routeId>`) on a single
  // provider instance. Isolate the window belonging to the requested route so routes never mix.
  if (model !== undefined) {
    const parsedApigoto = parseApigotoCompositeModel(model);
    if (parsedApigoto !== null) {
      const hasApigotoWindows = modelMatchingWindows.some(
        (window) => apigotoRouteIdFromWindow(window) !== null,
      );
      if (hasApigotoWindows) {
        const targetRoute = parsedApigoto.routeProvider.toLowerCase();
        const routeWindows = modelMatchingWindows.filter(
          (window) => apigotoRouteIdFromWindow(window) === targetRoute,
        );
        return { windows: routeWindows.map((window) => effectiveWindowAt(window, nowMs)) };
      }
    } else if (limits.group?.id === "acpRegistry:deepseek-harness") {
      const targetRoute = parseDshRouteProvider(model)?.toLowerCase();
      if (targetRoute) {
        const routeWindows = modelMatchingWindows.filter(
          (window) => minimaxRouteIdFromWindow(window) === targetRoute,
        );
        if (routeWindows.length > 0) {
          return { windows: routeWindows.map((window) => effectiveWindowAt(window, nowMs)) };
        }
      }
    }
  }

  // Factory Droid's Standard pool is primary; Core is overage fallback.
  // An instance with exhausted Standard but available Core stays usable, but ranks below Standard-available instances.
  if (limits.group?.id === "acpRegistry:factory-droid") {
    const standardWindows = modelMatchingWindows.filter((window) =>
      window.id.startsWith("standard-"),
    );
    const coreWindows = modelMatchingWindows.filter((window) => window.id.startsWith("core-"));
    if (standardWindows.length > 0) {
      const effStandard = standardWindows.map((window) => effectiveWindowAt(window, nowMs));
      const standardExhausted = effStandard.some((window) => window.remainingPercent <= 0);
      if (standardExhausted && coreWindows.length > 0) {
        const effCore = coreWindows.map((window) => effectiveWindowAt(window, nowMs));
        if (effCore.every((window) => window.remainingPercent > 0)) {
          return { windows: effCore, isSecondaryOveragePool: true };
        }
      }
      return { windows: effStandard };
    }
  }

  const blockingWindows = modelMatchingWindows.filter((window) => window.blocksModel !== false);
  const baseWindows = blockingWindows.length > 0 ? blockingWindows : modelMatchingWindows;

  let filtered: ReadonlyArray<ServerProviderUsageWindow> = baseWindows;
  switch (provider.driver) {
    case "codex": {
      const hasPlanWindows = baseWindows.some(
        (window) => window.id === "primary" || window.id === "secondary",
      );
      filtered = baseWindows.filter((window) => window.id !== "individual" || !hasPlanWindows);
      break;
    }
    case "opencode": {
      filtered = baseWindows.filter(
        (window) =>
          !window.id.startsWith("go_") || (model !== undefined && model.startsWith("opencode-go/")),
      );
      break;
    }
    case "cursor": {
      const auto = baseWindows.find((window) => window.id === "autoPercentUsed");
      const api = baseWindows.find((window) => window.id === "apiPercentUsed");
      if (auto && api) {
        if (model !== undefined && /^(auto|default|grok|composer)/.test(model)) {
          const effAuto = effectiveWindowAt(auto, nowMs);
          const effApi = effectiveWindowAt(api, nowMs);
          const remaining = Math.max(effAuto.remainingPercent, effApi.remainingPercent);
          const resetCandidates = [effAuto.activeResetMs, effApi.activeResetMs].filter(
            (ms): ms is number => ms !== null,
          );
          return {
            windows: [
              {
                kind: effAuto.kind,
                windowDurationMins: effAuto.windowDurationMins ?? effApi.windowDurationMins,
                remainingPercent: remaining,
                activeResetMs:
                  remaining <= 0 && resetCandidates.length > 0
                    ? Math.min(...resetCandidates)
                    : null,
              },
            ],
          };
        }
        if (model !== undefined) {
          filtered = [api];
          break;
        }
        filtered = baseWindows.filter((window) => window.id !== "totalPercentUsed");
      }
      break;
    }
    default:
      break;
  }

  return { windows: filtered.map((window) => effectiveWindowAt(window, nowMs)) };
}

function minOrNull(values: ReadonlyArray<number>): number | null {
  return values.length > 0 ? Math.min(...values) : null;
}

function computeEffectiveRunway(input: {
  readonly shortRemainingPercent: number | null;
  readonly weeklyRemainingPercent: number | null;
  readonly monthlyRemainingPercent: number | null;
  readonly multipliers: ResolvedCycleMultipliers;
}): number {
  const { shortRemainingPercent, weeklyRemainingPercent, monthlyRemainingPercent, multipliers } =
    input;
  if (shortRemainingPercent !== null) {
    const weekInShort =
      weeklyRemainingPercent !== null
        ? weeklyRemainingPercent * multipliers.weekToShort
        : Number.POSITIVE_INFINITY;
    const monthInShort =
      monthlyRemainingPercent !== null
        ? monthlyRemainingPercent * multipliers.monthToShort
        : Number.POSITIVE_INFINITY;
    return Math.min(shortRemainingPercent, weekInShort, monthInShort);
  }
  if (weeklyRemainingPercent !== null) {
    const monthInWeek =
      monthlyRemainingPercent !== null
        ? monthlyRemainingPercent * multipliers.monthToWeek
        : Number.POSITIVE_INFINITY;
    return Math.min(weeklyRemainingPercent, monthInWeek);
  }
  return monthlyRemainingPercent ?? 100;
}

function computeNormalizedLongHealth(input: {
  readonly weeklyRemainingPercent: number | null;
  readonly monthlyRemainingPercent: number | null;
  readonly monthToWeek: number;
}): number | null {
  const { weeklyRemainingPercent, monthlyRemainingPercent, monthToWeek } = input;
  if (weeklyRemainingPercent !== null && monthlyRemainingPercent !== null) {
    return Math.min(100, weeklyRemainingPercent, monthlyRemainingPercent * monthToWeek);
  }
  if (weeklyRemainingPercent !== null) {
    return weeklyRemainingPercent;
  }
  if (monthlyRemainingPercent !== null) {
    return monthlyRemainingPercent;
  }
  return null;
}

export function evaluateProviderQuotaForRouting(
  provider: ServerProvider,
  nowMs: number,
  model?: string,
  ratiosByPoolId?: Readonly<Record<string, ProviderQuotaCycleRatio>>,
): ProviderQuotaRouteEvaluation {
  const checkedAtRaw = provider.usageLimits?.checkedAt
    ? Date.parse(provider.usageLimits.checkedAt)
    : Number.NaN;
  const checkedAtMs = Number.isFinite(checkedAtRaw) ? checkedAtRaw : null;
  const { windows, isSecondaryOveragePool } = applicableQuotaWindowsForRouting(
    provider,
    nowMs,
    model,
  );
  if (windows.length === 0) {
    return {
      provider,
      tier: 2,
      score: 0,
      effectiveRunwayPercent: 0,
      shortRemainingPercent: null,
      weeklyRemainingPercent: null,
      monthlyRemainingPercent: null,
      longHealthPercent: null,
      earliestExhaustedResetMs: null,
      checkedAtMs,
    };
  }

  const shortValues: Array<number> = [];
  const weeklyValues: Array<number> = [];
  const monthlyValues: Array<number> = [];
  const exhaustedResetCandidates: Array<number> = [];
  let exhausted = false;

  for (const window of windows) {
    if (window.remainingPercent <= 0) {
      exhausted = true;
      if (window.activeResetMs !== null) {
        exhaustedResetCandidates.push(window.activeResetMs);
      }
    }
    const isShortOther =
      window.kind === "other" &&
      window.windowDurationMins !== undefined &&
      window.windowDurationMins < DAY_MINS;
    if (window.kind === "session" || isShortOther) {
      shortValues.push(window.remainingPercent);
    } else if (window.kind === "weekly") {
      weeklyValues.push(window.remainingPercent);
    } else {
      monthlyValues.push(window.remainingPercent);
    }
  }

  const shortRemainingPercent = minOrNull(shortValues);
  const weeklyRemainingPercent = minOrNull(weeklyValues);
  const monthlyRemainingPercent = minOrNull(monthlyValues);
  const poolId = limitsGroupKey(provider);
  const multipliers = resolveQuotaCycleMultipliers(
    ratiosByPoolId?.[poolId],
    shortRemainingPercent !== null,
  );
  const longHealthPercent = computeNormalizedLongHealth({
    weeklyRemainingPercent,
    monthlyRemainingPercent,
    monthToWeek: multipliers.monthToWeek,
  });

  if (exhausted) {
    return {
      provider,
      tier: 0,
      score: 0,
      effectiveRunwayPercent: 0,
      shortRemainingPercent,
      weeklyRemainingPercent,
      monthlyRemainingPercent,
      longHealthPercent,
      earliestExhaustedResetMs: minOrNull(exhaustedResetCandidates),
      checkedAtMs,
    };
  }

  const effectiveRunwayPercent = computeEffectiveRunway({
    shortRemainingPercent,
    weeklyRemainingPercent,
    monthlyRemainingPercent,
    multipliers,
  });
  const baseScore =
    QUOTA_RUNWAY_WEIGHT * effectiveRunwayPercent +
    QUOTA_LONG_HEALTH_WEIGHT * (longHealthPercent ?? effectiveRunwayPercent);

  if (isSecondaryOveragePool) {
    // Primary Standard pool is exhausted; Core overage keeps the instance usable at Tier 1 (below Standard-available Tier 3).
    return {
      provider,
      tier: 1,
      score: Math.max(0.1, baseScore * 0.1),
      effectiveRunwayPercent,
      shortRemainingPercent,
      weeklyRemainingPercent,
      monthlyRemainingPercent,
      longHealthPercent,
      earliestExhaustedResetMs: null,
      checkedAtMs,
    };
  }

  const tier: 1 | 3 = effectiveRunwayPercent <= QUOTA_HEALTHY_RUNWAY_MIN_PERCENT ? 1 : 3;

  return {
    provider,
    tier,
    score: baseScore,
    effectiveRunwayPercent,
    shortRemainingPercent,
    weeklyRemainingPercent,
    monthlyRemainingPercent,
    longHealthPercent,
    earliestExhaustedResetMs: null,
    checkedAtMs,
  };
}

function compareQuotaRouteEvaluations(
  left: {
    readonly index: number;
    readonly isRequestedModel?: boolean;
    readonly evaluation: ProviderQuotaRouteEvaluation;
  },
  right: {
    readonly index: number;
    readonly isRequestedModel?: boolean;
    readonly evaluation: ProviderQuotaRouteEvaluation;
  },
): number {
  const a = left.evaluation;
  const b = right.evaluation;
  if (a.tier !== b.tier) {
    return b.tier - a.tier;
  }
  if (a.tier === 0) {
    const aReset = a.earliestExhaustedResetMs ?? Number.POSITIVE_INFINITY;
    const bReset = b.earliestExhaustedResetMs ?? Number.POSITIVE_INFINITY;
    if (aReset !== bReset) return aReset - bReset;
    const prefDiff =
      Number(right.isRequestedModel ?? false) - Number(left.isRequestedModel ?? false);
    if (prefDiff !== 0) return prefDiff;
    return left.index - right.index;
  }
  if (a.tier === 2) {
    const prefDiff =
      Number(right.isRequestedModel ?? false) - Number(left.isRequestedModel ?? false);
    if (prefDiff !== 0) return prefDiff;
    return left.index - right.index;
  }
  if (b.score !== a.score) {
    return b.score - a.score;
  }
  if (b.effectiveRunwayPercent !== a.effectiveRunwayPercent) {
    return b.effectiveRunwayPercent - a.effectiveRunwayPercent;
  }
  const aLong = a.longHealthPercent ?? 100;
  const bLong = b.longHealthPercent ?? 100;
  if (bLong !== aLong) {
    return bLong - aLong;
  }
  const aChecked = a.checkedAtMs ?? Number.NEGATIVE_INFINITY;
  const bChecked = b.checkedAtMs ?? Number.NEGATIVE_INFINITY;
  if (bChecked !== aChecked) {
    return bChecked - aChecked;
  }
  const prefDiff = Number(right.isRequestedModel ?? false) - Number(left.isRequestedModel ?? false);
  if (prefDiff !== 0) return prefDiff;
  return left.index - right.index;
}

export function rankProvidersByCachedQuota(input: {
  readonly candidates: ReadonlyArray<ServerProvider>;
  readonly nowMs: number;
  readonly model?: string | undefined;
  readonly ratiosByPoolId?: Readonly<Record<string, ProviderQuotaCycleRatio>> | undefined;
}): ReadonlyArray<ProviderQuotaRouteEvaluation> {
  return input.candidates
    .map((provider, index) => ({
      index,
      evaluation: evaluateProviderQuotaForRouting(
        provider,
        input.nowMs,
        input.model,
        input.ratiosByPoolId,
      ),
    }))
    .sort(compareQuotaRouteEvaluations)
    .map((item) => item.evaluation);
}

/**
 * Ranks `(provider, model)` routes by cached quota, expanding sibling `apigoto*` key routes
 * (e.g. DeepSeek Harness `["apigoto-1","deepseek-flash"]` and `["apigoto-2","deepseek-flash"]`)
 * even within a single provider instance.
 */
export function rankProviderModelRoutesByCachedQuota(input: {
  readonly candidates: ReadonlyArray<ServerProvider>;
  readonly nowMs: number;
  readonly model?: string | undefined;
  readonly ratiosByPoolId?: Readonly<Record<string, ProviderQuotaCycleRatio>> | undefined;
}): ReadonlyArray<ProviderModelRouteEvaluation> {
  const expanded: Array<{
    readonly index: number;
    readonly isRequestedModel: boolean;
    readonly evaluation: ProviderModelRouteEvaluation;
  }> = [];
  let index = 0;
  for (const provider of input.candidates) {
    const siblings =
      input.model !== undefined ? findApigotoSiblingModelSlugs(provider, input.model) : [];
    const candidateModels: ReadonlyArray<string | undefined> =
      siblings.length > 0 ? siblings : [input.model];
    for (const candidateModel of candidateModels) {
      const base = evaluateProviderQuotaForRouting(
        provider,
        input.nowMs,
        candidateModel,
        input.ratiosByPoolId,
      );
      expanded.push({
        index,
        isRequestedModel: input.model !== undefined && candidateModel === input.model,
        evaluation: {
          ...base,
          model: candidateModel,
        },
      });
      index += 1;
    }
  }
  return expanded.sort(compareQuotaRouteEvaluations).map((item) => item.evaluation);
}
