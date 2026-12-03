import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { parseYamlDocument, parseYamlSilent, stringifyYaml } from "@t3tools/shared/schemaYaml";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { AcpRegistrySettings } from "../settings.ts";
import { isApigotoRouteProvider } from "./deepseekAcp.ts";
import { isDeepSeekHarnessInstance } from "./deepseekIdentity.ts";

const DESKTOP_PROFILE_NAME = "desktop";
const LLM_PI_AI_ENTRY_ID = "llm-pi-ai";
const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/iu;
const SYNC_MARKER_PREFIX = "t3code-synced-desktop-providers:";
const FACTORY_PROVIDER_ID = /^factory(?:[-_].*)?$/iu;
const FACTORY_BASE_URL = /dsh-factory-provider|factory\.ai/iu;
const FACTORY_DISPLAY_NAME = /^factory/iu;
const APIGOTO_HOSTNAME = "api.apigoto.com";
const NEWLINE_PATTERN = /\r?\n/u;

export class DshProfileSyncError extends Schema.TaggedError<DshProfileSyncError>()(
  "DshProfileSyncError",
  { filePath: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not sync DSH desktop providers through '${this.filePath}'.`;
  }
}

export interface DshProfileSyncResult {
  readonly syncedProviders: ReadonlyArray<string>;
  readonly removedProviders: ReadonlyArray<string>;
  readonly changed: boolean;
}

const NO_CHANGES: DshProfileSyncResult = {
  syncedProviders: [],
  removedProviders: [],
  changed: false,
};

interface DesktopProvider {
  readonly id: string;
  readonly config: Readonly<Record<string, unknown>>;
}

interface CommentableNode {
  commentBefore?: string | null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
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

function readEntryIndex(document: unknown, id: string): number {
  if (!Array.isArray(document)) return -1;
  return document.findIndex((entry) => isRecord(entry) && entry["id"] === id);
}

function readEntryConfig(
  document: unknown,
  index: number,
): Readonly<Record<string, unknown>> | undefined {
  if (!Array.isArray(document)) return undefined;
  const entry = document[index];
  if (!isRecord(entry)) return undefined;
  const config = entry["config"];
  return isRecord(config) ? config : undefined;
}

function readProviders(
  config: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, unknown>> | undefined {
  const providers = config?.["providers"];
  return isRecord(providers) ? providers : undefined;
}

function readDesktopProviders(document: unknown): ReadonlyArray<DesktopProvider> {
  const entryIndex = readEntryIndex(document, LLM_PI_AI_ENTRY_ID);
  if (entryIndex < 0) return [];
  const providers = readProviders(readEntryConfig(document, entryIndex));
  if (providers === undefined) return [];
  return Object.entries(providers).flatMap(([id, config]) =>
    isRecord(config) ? [{ id, config }] : [],
  );
}

function hostnameOf(baseURL: string | undefined): string | undefined {
  if (baseURL === undefined) return undefined;
  try {
    return new URL(baseURL).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function isFactoryProvider(provider: DesktopProvider): boolean {
  if (FACTORY_PROVIDER_ID.test(provider.id)) return true;
  const baseURL = readString(provider.config, "baseURL");
  if (baseURL !== undefined && FACTORY_BASE_URL.test(baseURL)) return true;
  const displayName = readString(provider.config, "displayName");
  return displayName !== undefined && FACTORY_DISPLAY_NAME.test(displayName);
}

function isApigotoProvider(provider: DesktopProvider): boolean {
  return (
    isApigotoRouteProvider(provider.id) ||
    hostnameOf(readString(provider.config, "baseURL")) === APIGOTO_HOSTNAME
  );
}

function desktopProvidersToSync(document: unknown): ReadonlyArray<DesktopProvider> {
  return readDesktopProviders(document).filter(
    (provider) => !isFactoryProvider(provider) && !isApigotoProvider(provider),
  );
}

function commentLines(commentBefore: string | null | undefined): ReadonlyArray<string> {
  return commentBefore === null || commentBefore === undefined || commentBefore.length === 0
    ? []
    : commentBefore.split(NEWLINE_PATTERN);
}

function readSyncedProviderIds(commentBefore: string | null | undefined): ReadonlyArray<string> {
  for (const line of commentLines(commentBefore)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(SYNC_MARKER_PREFIX)) continue;
    return trimmed
      .slice(SYNC_MARKER_PREFIX.length)
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
  }
  return [];
}

function updateSyncedProviderComment(
  commentBefore: string | null | undefined,
  syncedIds: ReadonlyArray<string>,
): string | undefined {
  const preserved = commentLines(commentBefore).filter(
    (line) => !line.trim().startsWith(SYNC_MARKER_PREFIX),
  );
  const next =
    syncedIds.length === 0
      ? preserved
      : [...preserved, ` ${SYNC_MARKER_PREFIX} ${syncedIds.join(", ")}`];
  return next.length === 0 ? undefined : next.join("\n");
}

function readOptionalFile(fileSystem: FileSystem.FileSystem, filePath: string) {
  return fileSystem.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
}

/**
 * Copies the desktop profile's custom key providers into an isolated DSH profile
 * before T3 Code probes it. Only providers written by this sync are updated or
 * removed; manual entries and comments in the target profile stay untouched.
 */
export const syncDshProfileProviders = Effect.fn("DshProfileSync.sync")(function* (input: {
  readonly settings: AcpRegistrySettings;
  readonly environment: NodeJS.ProcessEnv;
}) {
  if (!input.settings.enabled || !isDeepSeekHarnessInstance(input.settings)) return NO_CHANGES;

  const profileName = readProfileName(input.settings.commandArgs);
  if (profileName === undefined || profileName.toLowerCase() === DESKTOP_PROFILE_NAME) {
    return NO_CHANGES;
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const configuredHome = input.environment["DSH_HOME"]?.trim();
  const dshHome = configuredHome
    ? expandHomePath(configuredHome, homeDirectory)
    : path.join(homeDirectory, ".dsh");
  const sourcePath = path.join(dshHome, "profiles", DESKTOP_PROFILE_NAME, "cordis.patch.yml");
  const targetPath = path.join(dshHome, "profiles", profileName, "cordis.patch.yml");

  const [sourceContent, targetContent] = yield* Effect.all(
    [readOptionalFile(fileSystem, sourcePath), readOptionalFile(fileSystem, targetPath)],
    { concurrency: "unbounded" },
  );
  if (sourceContent.length === 0 || targetContent.length === 0) return NO_CHANGES;

  const sourceDocument = yield* Effect.try({
    try: () => parseYamlSilent(sourceContent),
    catch: (cause) => new DshProfileSyncError({ filePath: sourcePath, cause }),
  });
  const targetDocument = yield* Effect.try({
    try: () => parseYamlSilent(targetContent),
    catch: (cause) => new DshProfileSyncError({ filePath: targetPath, cause }),
  });
  const targetEntryIndex = readEntryIndex(targetDocument, LLM_PI_AI_ENTRY_ID);
  if (targetEntryIndex < 0) return NO_CHANGES;
  const targetProviders = readProviders(readEntryConfig(targetDocument, targetEntryIndex));
  if (targetProviders === undefined) return NO_CHANGES;

  const yamlDocument = yield* Effect.try({
    try: () => parseYamlDocument(targetContent),
    catch: (cause) => new DshProfileSyncError({ filePath: targetPath, cause }),
  });
  const providersPath = [targetEntryIndex, "config", "providers"] as const;
  const providersNode = yamlDocument.getIn(providersPath) as CommentableNode | undefined;
  if (providersNode === undefined) return NO_CHANGES;

  const previousSyncedIds = readSyncedProviderIds(providersNode.commentBefore);
  const previouslySynced = new Set(previousSyncedIds);
  const desktopProviders = desktopProvidersToSync(sourceDocument);
  const desktopProviderIds = new Set(desktopProviders.map((provider) => provider.id));

  let changed = false;
  const syncedProviders: Array<string> = [];
  const removedProviders: Array<string> = [];

  for (const id of previousSyncedIds) {
    if (desktopProviderIds.has(id) || !Object.hasOwn(targetProviders, id)) continue;
    yamlDocument.deleteIn([...providersPath, id]);
    removedProviders.push(id);
    changed = true;
  }

  for (const provider of desktopProviders) {
    const targetHasProvider = Object.hasOwn(targetProviders, provider.id);
    if (targetHasProvider && !previouslySynced.has(provider.id)) continue;
    if (
      targetHasProvider &&
      stringifyYaml(targetProviders[provider.id]) === stringifyYaml(provider.config)
    ) {
      continue;
    }
    yamlDocument.setIn([...providersPath, provider.id], structuredClone(provider.config));
    syncedProviders.push(provider.id);
    changed = true;
  }

  // A target provider marked manual stays manual even when desktop names it too.
  const nextSyncedIds = desktopProviders
    .map((provider) => provider.id)
    .filter((id) => previouslySynced.has(id) || !Object.hasOwn(targetProviders, id))
    .sort();
  const previousComment = providersNode.commentBefore ?? undefined;
  const nextComment = updateSyncedProviderComment(previousComment, nextSyncedIds);
  if (nextComment !== previousComment) {
    providersNode.commentBefore = nextComment ?? null;
    changed = true;
  }
  if (!changed) return NO_CHANGES;

  const contents = yield* Effect.try({
    try: () => stringifyYaml(yamlDocument),
    catch: (cause) => new DshProfileSyncError({ filePath: targetPath, cause }),
  });
  if (contents === targetContent) return NO_CHANGES;

  yield* writeFileStringAtomically({ filePath: targetPath, contents }).pipe(
    Effect.mapError((cause) => new DshProfileSyncError({ filePath: targetPath, cause })),
  );
  return { syncedProviders, removedProviders, changed: true };
});
