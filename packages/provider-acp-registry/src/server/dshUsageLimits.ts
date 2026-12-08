import { sha256 } from "@noble/hashes/sha2";
import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import {
  clampPercent,
  makeUnavailableUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { fromYaml } from "@t3tools/shared/schemaYaml";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import type { AcpRegistrySettings } from "../settings.ts";
import { isApigotoRouteProvider } from "./deepseekAcp.ts";
import { isDeepSeekHarnessInstance } from "./deepseekIdentity.ts";

export const DSH_USAGE_GROUP = {
  id: "acpRegistry:deepseek-harness",
  label: "DeepSeek Harness",
} as const;

const DEFAULT_APIGOTO_BASE_URL = "https://api.apigoto.com/v1";
const APIGOTO_USAGE_PATH = "/v1/usage";
const DEFAULT_MINIMAX_BASE_URL = "https://api.minimax.cn/v1";
const MINIMAX_TOKEN_PLAN_REMAINS_PATH = "/v1/token_plan/remains";
const MINIMAX_CODING_PLAN_REMAINS_PATH = "/v1/api/openplatform/coding_plan/remains";
const MINIMAX_ROUTE_PROVIDER_PATTERN = /^minimax(?:[-_][a-z0-9]+|\d+)?$/iu;
const REQUEST_TIMEOUT = "10 seconds";
const MAX_TRANSIENT_ATTEMPTS = 2;
const DAY_SECONDS = 24 * 60 * 60;
const HOUR_SECONDS = 60 * 60;
const WEEK_SECONDS = 7 * DAY_SECONDS;
const MINUTE_SECONDS = 60;
const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/iu;

const decodeYaml = Schema.decodeUnknownOption(fromYaml(Schema.Unknown));
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const textEncoder = new TextEncoder();

export interface DshUsageLimitsResult {
  readonly usageLimits: ServerProviderUsageLimits;
  readonly auth?: {
    readonly email?: string;
    readonly label?: string;
    readonly workspaceId?: string;
  };
  readonly authRejected?: boolean;
  readonly partialFailure?: boolean;
}

interface ApigotoRouteConfig {
  readonly id: string;
  readonly apiKeyEnv: string;
  readonly baseUrl: string;
  readonly displayName?: string;
}

interface ResolvedApigotoRoute extends ApigotoRouteConfig {
  readonly apiKey: string;
  readonly accountLabel?: string;
}

interface MinimaxRouteConfig {
  readonly id: string;
  readonly apiKeyEnv: string;
  readonly baseUrl: string;
  readonly displayName?: string;
}

interface ResolvedMinimaxRoute extends MinimaxRouteConfig {
  readonly apiKey: string;
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function sanitizeBaseUrl(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (!trimmed || !URL.canParse(trimmed)) return undefined;
  const url = new URL(trimmed);
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && isLocalLoopbackHost(url.hostname)) return url.origin;
  return undefined;
}

function isApigotoBaseUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl || !URL.canParse(rawUrl)) return false;
  return new URL(rawUrl).hostname.toLowerCase() === "api.apigoto.com";
}

function isMinimaxBaseUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl || !URL.canParse(rawUrl)) return false;
  const host = new URL(rawUrl).hostname.toLowerCase();
  return (
    host === "minimax.cn" ||
    host.endsWith(".minimax.cn") ||
    host === "minimaxi.com" ||
    host.endsWith(".minimaxi.com") ||
    host === "minimax.io" ||
    host.endsWith(".minimax.io")
  );
}

function isMinimaxRouteProvider(providerId: string): boolean {
  return MINIMAX_ROUTE_PROVIDER_PATTERN.test(providerId.trim());
}

function readProfileName(commandArgs: ReadonlyArray<string>): string | undefined {
  for (let index = 0; index < commandArgs.length; index += 1) {
    const arg = commandArgs[index];
    if (arg === "--profile") {
      const next = commandArgs[index + 1]?.trim();
      if (next && PROFILE_NAME_PATTERN.test(next)) return next;
    } else if (arg?.startsWith("--profile=")) {
      const inline = arg.slice("--profile=".length).trim();
      if (inline && PROFILE_NAME_PATTERN.test(inline)) return inline;
    }
  }
  return undefined;
}

function extractApigotoRoutes(document: unknown): ReadonlyArray<ApigotoRouteConfig> {
  if (!Array.isArray(document)) return [];
  const routes: ApigotoRouteConfig[] = [];
  const seenIds = new Set<string>();
  for (const entry of document) {
    if (!isObject(entry)) continue;
    const config = entry["config"];
    if (!isObject(config)) continue;
    const providers = config["providers"];
    if (!isObject(providers)) continue;
    for (const [providerId, rawRoute] of Object.entries(providers)) {
      if (!isObject(rawRoute)) continue;
      const baseUrl = readString(rawRoute, "baseURL") ?? DEFAULT_APIGOTO_BASE_URL;
      if (!isApigotoRouteProvider(providerId) && !isApigotoBaseUrl(baseUrl)) continue;
      const apiKeyEnv = readString(rawRoute, "apiKeyEnv");
      if (!apiKeyEnv || seenIds.has(providerId)) continue;
      seenIds.add(providerId);
      const displayName = readString(rawRoute, "displayName");
      routes.push({
        id: providerId,
        apiKeyEnv,
        baseUrl,
        ...(displayName !== undefined ? { displayName } : {}),
      });
    }
  }
  return routes;
}

function extractMinimaxRoutes(document: unknown): ReadonlyArray<MinimaxRouteConfig> {
  if (!Array.isArray(document)) return [];
  const routes: MinimaxRouteConfig[] = [];
  const seenIds = new Set<string>();
  for (const entry of document) {
    if (!isObject(entry)) continue;
    const config = entry["config"];
    if (!isObject(config)) continue;
    const providers = config["providers"];
    if (!isObject(providers)) continue;
    for (const [providerId, rawRoute] of Object.entries(providers)) {
      if (!isObject(rawRoute)) continue;
      const rawBaseUrl = readString(rawRoute, "baseURL");
      const matchesMinimax =
        rawBaseUrl !== undefined
          ? isMinimaxBaseUrl(rawBaseUrl)
          : isMinimaxRouteProvider(providerId);
      if (!matchesMinimax) continue;
      const apiKeyEnv = readString(rawRoute, "apiKeyEnv");
      if (!apiKeyEnv || seenIds.has(providerId)) continue;
      seenIds.add(providerId);
      const displayName = readString(rawRoute, "displayName");
      routes.push({
        id: providerId,
        apiKeyEnv,
        baseUrl: rawBaseUrl ?? DEFAULT_MINIMAX_BASE_URL,
        ...(displayName !== undefined ? { displayName } : {}),
      });
    }
  }
  return routes;
}

const DEFAULT_FALLBACK_ROUTES: ReadonlyArray<ApigotoRouteConfig> = [
  { id: "apigoto-1", apiKeyEnv: "APIGOTO_API_KEY_1", baseUrl: DEFAULT_APIGOTO_BASE_URL },
  { id: "apigoto-2", apiKeyEnv: "APIGOTO_API_KEY_2", baseUrl: DEFAULT_APIGOTO_BASE_URL },
  { id: "apigoto", apiKeyEnv: "APIGOTO_API_KEY", baseUrl: DEFAULT_APIGOTO_BASE_URL },
];

function parseDotEnv(content: string): ReadonlyMap<string, string> {
  const entries = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const withoutExport = trimmed.startsWith("export ") ? trimmed.slice("export ".length) : trimmed;
    const equalsIndex = withoutExport.indexOf("=");
    if (equalsIndex <= 0) continue;
    const key = withoutExport.slice(0, equalsIndex).trim();
    let value = withoutExport.slice(equalsIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key.length > 0 && value.length > 0) entries.set(key, value);
  }
  return entries;
}

function readCredentialsYamlRefs(content: string): ReadonlyMap<string, string> {
  const parsed = decodeYaml(content);
  if (Option.isNone(parsed) || !isObject(parsed.value)) return new Map();
  const refs = parsed.value["refs"];
  if (!isObject(refs)) return new Map();
  const resolved = new Map<string, string>();
  for (const [key, value] of Object.entries(refs)) {
    if (typeof value === "string" && value.length > 0) {
      resolved.set(key, value);
    }
  }
  return resolved;
}

function readApigotoAccountLabels(content: string): ReadonlyMap<string, string> {
  const parsed = decodeJson(content);
  if (Option.isNone(parsed) || !isObject(parsed.value)) return new Map();
  const accounts = parsed.value["accounts"];
  if (!Array.isArray(accounts)) return new Map();
  const labels = new Map<string, string>();
  for (const account of accounts) {
    if (!isObject(account)) continue;
    const key = readString(account, "key");
    const label = readString(account, "label") ?? readString(account, "name");
    if (key && label && !labels.has(key)) {
      labels.set(key, label);
    }
  }
  return labels;
}

function formatDurationTag(windowSec: number): string {
  if (windowSec >= DAY_SECONDS && windowSec % DAY_SECONDS === 0) {
    return `${windowSec / DAY_SECONDS}d`;
  }
  if (windowSec >= HOUR_SECONDS && windowSec % HOUR_SECONDS === 0) {
    return `${windowSec / HOUR_SECONDS}h`;
  }
  return `${Math.max(1, Math.round(windowSec / MINUTE_SECONDS))}m`;
}

function usageWindowKind(windowSec: number): ServerProviderUsageWindow["kind"] {
  if (windowSec <= DAY_SECONDS) return "session";
  if (windowSec <= 14 * DAY_SECONDS) return "weekly";
  if (windowSec >= 28 * DAY_SECONDS) return "monthly";
  return "other";
}

function routeSlotLabel(routeId: string): string | undefined {
  const match = /[-_](\d+)$/u.exec(routeId.trim());
  return match !== null ? `Key ${match[1]!}` : undefined;
}

function formatWindowLabel(route: ResolvedApigotoRoute, windowSec: number): string {
  const durationTag = formatDurationTag(windowSec);
  const slot = routeSlotLabel(route.id);
  const account = route.accountLabel?.trim();
  if (slot && account) return `${slot} · ${account} · ${durationTag}`;
  if (slot) return `apigoto · ${slot} · ${durationTag}`;
  if (account) return `apigoto · ${account} · ${durationTag}`;
  return `apigoto · ${durationTag}`;
}

function formatMinimaxWeeklyLabel(
  route: ResolvedMinimaxRoute,
  windowSec: number,
  totalMinimaxRoutes: number,
): string {
  const durationTag = formatDurationTag(windowSec);
  const slot = routeSlotLabel(route.id);
  const rawDisplay = route.displayName?.trim();
  const customDisplay =
    rawDisplay && rawDisplay.toLowerCase() !== "minimax" ? rawDisplay : undefined;
  if (customDisplay) {
    return /^minimax\b/iu.test(customDisplay)
      ? `${customDisplay} · ${durationTag}`
      : `MiniMax · ${customDisplay} · ${durationTag}`;
  }
  if (slot) return `MiniMax · ${slot} · ${durationTag}`;
  if (totalMinimaxRoutes > 1) return `MiniMax · ${route.id} · ${durationTag}`;
  return `MiniMax · ${durationTag}`;
}

function extractMinimaxWeeklyWindowFromPayload(
  body: unknown,
  nowMs: number,
): {
  readonly usedPercent: number;
  readonly windowSec: number;
  readonly resetsAt?: string;
} | null {
  if (!isObject(body)) return null;
  const baseResp = body["base_resp"];
  if (isObject(baseResp)) {
    const statusCode = readNumber(baseResp["status_code"]);
    if (statusCode !== undefined && statusCode !== 0) return null;
  }
  const rawRemains = body["model_remains"];
  if (!Array.isArray(rawRemains) || rawRemains.length === 0) return null;

  const entries = rawRemains.filter(isObject);
  if (entries.length === 0) return null;
  const ordered = [
    ...entries.filter((entry) => readString(entry, "model_name")?.toLowerCase() === "general"),
    ...entries.filter((entry) => readString(entry, "model_name")?.toLowerCase() !== "general"),
  ];

  for (const entry of ordered) {
    const remainingPercent = readNumber(entry["current_weekly_remaining_percent"]);
    const explicitUsedPercent = readNumber(entry["current_weekly_used_percent"]);
    const weeklyTotal = readNumber(entry["current_weekly_total_count"]);
    // Note: in MiniMax's Coding Plan API, `current_weekly_usage_count` reports remaining count.
    const weeklyRemainingCount = readNumber(entry["current_weekly_usage_count"]);

    let rawUsedPercent: number | undefined;
    if (remainingPercent !== undefined) {
      rawUsedPercent = 100 - remainingPercent;
    } else if (explicitUsedPercent !== undefined) {
      rawUsedPercent = explicitUsedPercent;
    } else if (weeklyTotal !== undefined && weeklyTotal > 0 && weeklyRemainingCount !== undefined) {
      rawUsedPercent = ((weeklyTotal - weeklyRemainingCount) / weeklyTotal) * 100;
    }
    if (rawUsedPercent === undefined) continue;

    const weeklyStartMs = readNumber(entry["weekly_start_time"]);
    const weeklyEndMs = readNumber(entry["weekly_end_time"]);
    const weeklyRemainsMs = readNumber(entry["weekly_remains_time"]);
    const derivedWindowSec =
      weeklyStartMs !== undefined && weeklyEndMs !== undefined && weeklyEndMs > weeklyStartMs
        ? Math.round((weeklyEndMs - weeklyStartMs) / 1000)
        : WEEK_SECONDS;
    const windowSec = derivedWindowSec > 0 ? derivedWindowSec : WEEK_SECONDS;
    const resetMs =
      weeklyEndMs !== undefined && weeklyEndMs > 0
        ? Math.trunc(weeklyEndMs)
        : weeklyRemainsMs !== undefined && weeklyRemainsMs >= 0
          ? Math.trunc(nowMs + weeklyRemainsMs)
          : undefined;
    const resetsAt =
      resetMs !== undefined ? DateTime.formatIso(DateTime.makeUnsafe(resetMs)) : undefined;

    return {
      usedPercent: Math.round(clampPercent(rawUsedPercent) * 100) / 100,
      windowSec,
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    };
  }
  return null;
}

function extractRollingWindowFromPayload(body: unknown): {
  readonly usedPercent: number;
  readonly windowSec: number;
  readonly plan?: string;
} | null {
  if (!isObject(body)) return null;
  const sub = isObject(body["subscription"]) ? body["subscription"] : undefined;
  const plan =
    (sub ? (readString(sub, "plan_name") ?? readString(sub, "policy_name")) : undefined) ??
    readString(body, "plan_name");

  const candidates: Array<Readonly<Record<string, unknown>>> = [];
  if (sub) candidates.push(sub);
  if (Array.isArray(body["windows"])) {
    for (const item of body["windows"]) {
      if (isObject(item)) candidates.push(item);
    }
  }
  candidates.push(body);

  for (const candidate of candidates) {
    const explicitPercent =
      readNumber(candidate["used_percent"]) ??
      readNumber(candidate["usedPercent"]) ??
      readNumber(candidate["usage_percent"]) ??
      readNumber(candidate["usagePercent"]) ??
      readNumber(candidate["utilization"]);
    const used =
      readNumber(candidate["used"]) ??
      readNumber(candidate["usage"]) ??
      readNumber(candidate["used_credits"]) ??
      readNumber(candidate["usedCredits"]);
    const limit =
      readNumber(candidate["limit"]) ??
      readNumber(candidate["quota"]) ??
      readNumber(candidate["max"]) ??
      readNumber(candidate["total"]);

    let rawPercent: number | undefined;
    if (explicitPercent !== undefined) {
      rawPercent = explicitPercent;
    } else if (used !== undefined && limit !== undefined && limit > 0) {
      rawPercent = (used / limit) * 100;
    }
    if (rawPercent === undefined) continue;

    const windowSec =
      readNumber(candidate["window_sec"]) ??
      readNumber(candidate["windowSec"]) ??
      readNumber(candidate["window_seconds"]) ??
      WEEK_SECONDS;
    const normalizedWindowSec = windowSec > 0 ? Math.trunc(windowSec) : WEEK_SECONDS;
    const usedPercent = Math.round(clampPercent(rawPercent) * 100) / 100;

    return {
      usedPercent,
      windowSec: normalizedWindowSec,
      ...(plan !== undefined ? { plan } : {}),
    };
  }
  return null;
}

function unavailableResult(
  checkedAt: string,
  reason: "unsupported" | "probeFailed",
  message: string,
  credentialFingerprint?: string,
): DshUsageLimitsResult {
  return {
    usageLimits: {
      ...makeUnavailableUsageLimits({ checkedAt, reason, message }),
      group: DSH_USAGE_GROUP,
      ...(credentialFingerprint !== undefined ? { credentialFingerprint } : {}),
    },
  };
}

function computeCredentialFingerprint(
  apigotoRoutes: ReadonlyArray<ResolvedApigotoRoute>,
  minimaxRoutes: ReadonlyArray<ResolvedMinimaxRoute>,
): string {
  const uniqueApigoto = [...new Set(apigotoRoutes.map((route) => route.apiKey))].sort();
  const uniqueMinimax = [...new Set(minimaxRoutes.map((route) => route.apiKey))].sort();
  const payload =
    uniqueMinimax.length === 0
      ? `dsh-apigoto:${uniqueApigoto.join("\n")}`
      : `dsh-apigoto:${uniqueApigoto.join("\n")}\ndsh-minimax:${uniqueMinimax.join("\n")}`;
  return Hex.encode(
    textEncoder.encode(payload).length > 0 ? sha256(textEncoder.encode(payload)) : new Uint8Array(),
  );
}

/**
 * Query rolling apigoto usage limits for an enabled DeepSeek Harness ACP instance.
 * Reads DSH's profile routes and resolves keys in DSH's precedence order without
 * exposing or persisting raw API keys.
 */
function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export const readDshUsageLimits = Effect.fn("DshUsageLimits.read")(function* (input: {
  readonly settings: AcpRegistrySettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly previousUsageLimits?: ServerProviderUsageLimits | undefined;
}) {
  const now = yield* DateTime.now;
  const nowMs = DateTime.toEpochMillis(now);
  const checkedAt = DateTime.formatIso(now);
  if (!input.settings.enabled || !isDeepSeekHarnessInstance(input.settings)) {
    return unavailableResult(checkedAt, "unsupported", "Not a DeepSeek Harness instance.");
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const httpClient = yield* HttpClient.HttpClient;
  const homeDirectory = yield* HostProcess.HomeDirectory;

  const configuredHome = input.environment["DSH_HOME"]?.trim();
  const dshHome = configuredHome
    ? expandHomePath(configuredHome, homeDirectory)
    : path.join(homeDirectory, ".dsh");

  const profileName = readProfileName(input.settings.commandArgs);
  const patchPath = profileName
    ? path.join(dshHome, "profiles", profileName, "cordis.patch.yml")
    : path.join(dshHome, "cordis.patch.yml");

  const patchContent = yield* fileSystem
    .readFileString(patchPath)
    .pipe(Effect.orElseSucceed(() => ""));
  const parsedPatch = patchContent ? decodeYaml(patchContent) : Option.none();
  const discoveredApigotoRoutes = Option.isSome(parsedPatch)
    ? extractApigotoRoutes(parsedPatch.value)
    : [];
  const discoveredMinimaxRoutes = Option.isSome(parsedPatch)
    ? extractMinimaxRoutes(parsedPatch.value)
    : [];
  const candidateApigotoRoutes =
    discoveredApigotoRoutes.length > 0 ? discoveredApigotoRoutes : DEFAULT_FALLBACK_ROUTES;

  const [credentialsContent, dotEnvContent, accountsContent] = yield* Effect.all(
    [
      fileSystem
        .readFileString(path.join(dshHome, ".credentials.yaml"))
        .pipe(Effect.orElseSucceed(() => "")),
      fileSystem.readFileString(path.join(dshHome, ".env")).pipe(Effect.orElseSucceed(() => "")),
      fileSystem
        .readFileString(path.join(homeDirectory, ".dsh-apigoto-keys", "accounts.json"))
        .pipe(Effect.orElseSucceed(() => "")),
    ],
    { concurrency: "unbounded" },
  );

  const credentialRefs = credentialsContent
    ? readCredentialsYamlRefs(credentialsContent)
    : new Map<string, string>();
  const dotEnv = dotEnvContent ? parseDotEnv(dotEnvContent) : new Map<string, string>();
  const accountLabels = accountsContent
    ? readApigotoAccountLabels(accountsContent)
    : new Map<string, string>();

  const resolveKey = (apiKeyEnv: string): string | undefined =>
    credentialRefs.get(apiKeyEnv) ??
    (input.environment[apiKeyEnv]?.trim() || undefined) ??
    dotEnv.get(apiKeyEnv);

  const resolvedApigotoRoutes: ResolvedApigotoRoute[] = [];
  const seenApigotoKeys = new Set<string>();
  for (const route of candidateApigotoRoutes) {
    const key = resolveKey(route.apiKeyEnv);
    if (!key || seenApigotoKeys.has(key)) continue;
    seenApigotoKeys.add(key);
    const accountLabel = accountLabels.get(key);
    resolvedApigotoRoutes.push({
      ...route,
      apiKey: key,
      ...(accountLabel !== undefined ? { accountLabel } : {}),
    });
  }

  const resolvedMinimaxRoutes: ResolvedMinimaxRoute[] = [];
  const seenMinimaxKeys = new Set<string>();
  for (const route of discoveredMinimaxRoutes) {
    const key = resolveKey(route.apiKeyEnv);
    if (!key || seenMinimaxKeys.has(key)) continue;
    seenMinimaxKeys.add(key);
    resolvedMinimaxRoutes.push({
      ...route,
      apiKey: key,
    });
  }

  if (resolvedApigotoRoutes.length === 0 && resolvedMinimaxRoutes.length === 0) {
    return unavailableResult(
      checkedAt,
      "unsupported",
      "No apigoto or MiniMax API keys configured.",
    );
  }

  const credentialFingerprint = computeCredentialFingerprint(
    resolvedApigotoRoutes,
    resolvedMinimaxRoutes,
  );

  const executeJsonWithRetry = Effect.fn("DshUsageLimits.executeJsonWithRetry")(function* (
    request: HttpClientRequest.HttpClientRequest,
  ) {
    for (let attempt = 1; attempt <= MAX_TRANSIENT_ATTEMPTS; attempt += 1) {
      const outcome = yield* httpClient
        .execute(request)
        .pipe(Effect.timeoutOption(REQUEST_TIMEOUT), Effect.result);
      if (outcome._tag === "Failure" || Option.isNone(outcome.success)) {
        if (attempt < MAX_TRANSIENT_ATTEMPTS) continue;
        return null;
      }
      const response = outcome.success.value;
      if (isRetryableHttpStatus(response.status)) {
        if (attempt < MAX_TRANSIENT_ATTEMPTS) continue;
        return null;
      }
      return yield* HttpClientResponse.filterStatusOk(response).pipe(
        Effect.flatMap((okResponse) => okResponse.json),
        Effect.orElseSucceed(() => null),
      );
    }
    return null;
  });

  const probeApigotoRoute = Effect.fn("DshUsageLimits.probeApigotoRoute")(function* (
    route: ResolvedApigotoRoute,
  ) {
    const origin = sanitizeBaseUrl(route.baseUrl);
    if (!origin) return null;
    const request = HttpClientRequest.get(`${origin}${APIGOTO_USAGE_PATH}`).pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${route.apiKey}`),
      HttpClientRequest.setHeader("accept", "application/json"),
    );
    const body = yield* executeJsonWithRetry(request);
    const parsed = extractRollingWindowFromPayload(body);
    if (!parsed) return null;

    const window: ServerProviderUsageWindow = {
      id: `apigoto-rolling-${route.id}`,
      kind: usageWindowKind(parsed.windowSec),
      label: formatWindowLabel(route, parsed.windowSec),
      usedPercent: parsed.usedPercent,
      windowDurationMins: Math.max(1, Math.round(parsed.windowSec / MINUTE_SECONDS)),
      blocksModel: false,
    };
    return { window, plan: parsed.plan };
  });

  const probeMinimaxRoute = Effect.fn("DshUsageLimits.probeMinimaxRoute")(function* (
    route: ResolvedMinimaxRoute,
  ) {
    const origin = sanitizeBaseUrl(route.baseUrl);
    if (!origin) return null;
    const candidatePaths = [MINIMAX_TOKEN_PLAN_REMAINS_PATH, MINIMAX_CODING_PLAN_REMAINS_PATH];
    const probeEndpoint = Effect.fn("DshUsageLimits.probeMinimaxEndpoint")(function* (
      endpointPath: string,
    ) {
      const request = HttpClientRequest.get(`${origin}${endpointPath}`).pipe(
        HttpClientRequest.setHeader("authorization", `Bearer ${route.apiKey}`),
        HttpClientRequest.setHeader("accept", "application/json"),
      );
      const body = yield* executeJsonWithRetry(request);
      const parsed = extractMinimaxWeeklyWindowFromPayload(body, nowMs);
      if (!parsed) {
        return yield* Effect.fail("no-minimax-window" as const);
      }
      const window: ServerProviderUsageWindow = {
        id: `minimax-weekly-${route.id}`,
        kind: "weekly",
        label: formatMinimaxWeeklyLabel(route, parsed.windowSec, resolvedMinimaxRoutes.length),
        usedPercent: parsed.usedPercent,
        windowDurationMins: Math.max(1, Math.round(parsed.windowSec / MINUTE_SECONDS)),
        ...(parsed.resetsAt !== undefined ? { resetsAt: parsed.resetsAt } : {}),
        blocksModel: false,
      };
      return { window };
    });
    return yield* Effect.raceAll(candidatePaths.map(probeEndpoint)).pipe(
      Effect.orElseSucceed(() => null),
    );
  });

  const [apigotoResults, minimaxResults] = yield* Effect.all(
    [
      Effect.forEach(
        resolvedApigotoRoutes,
        (route) => probeApigotoRoute(route).pipe(Effect.orElseSucceed(() => null)),
        { concurrency: "unbounded" },
      ),
      Effect.forEach(
        resolvedMinimaxRoutes,
        (route) => probeMinimaxRoute(route).pipe(Effect.orElseSucceed(() => null)),
        { concurrency: "unbounded" },
      ),
    ],
    { concurrency: "unbounded" },
  );

  const previousWindowById =
    input.previousUsageLimits !== undefined &&
    !input.previousUsageLimits.unavailable &&
    input.previousUsageLimits.credentialFingerprint === credentialFingerprint
      ? new Map(input.previousUsageLimits.windows.map((window) => [window.id, window] as const))
      : null;

  const windows: ServerProviderUsageWindow[] = [];
  let plan: string | undefined;
  let succeededCount = 0;
  let failedCount = 0;
  for (let index = 0; index < resolvedApigotoRoutes.length; index += 1) {
    const route = resolvedApigotoRoutes[index]!;
    const item = apigotoResults[index];
    if (item) {
      succeededCount += 1;
      windows.push(item.window);
      if (!plan && item.plan) plan = item.plan;
    } else {
      failedCount += 1;
      const previous = previousWindowById?.get(`apigoto-rolling-${route.id}`);
      if (previous) windows.push(previous);
    }
  }
  for (let index = 0; index < resolvedMinimaxRoutes.length; index += 1) {
    const route = resolvedMinimaxRoutes[index]!;
    const item = minimaxResults[index];
    if (item) {
      succeededCount += 1;
      windows.push(item.window);
    } else {
      failedCount += 1;
      const previous = previousWindowById?.get(`minimax-weekly-${route.id}`);
      if (previous) windows.push(previous);
    }
  }

  if (succeededCount === 0) {
    return unavailableResult(
      checkedAt,
      "probeFailed",
      "Could not read DeepSeek Harness usage limits.",
      credentialFingerprint,
    );
  }

  return {
    usageLimits: {
      checkedAt,
      windows,
      group: DSH_USAGE_GROUP,
      credentialFingerprint,
    },
    ...(plan !== undefined ? { auth: { label: plan } } : {}),
    ...(failedCount > 0 ? { partialFailure: true } : {}),
  } satisfies DshUsageLimitsResult;
});
