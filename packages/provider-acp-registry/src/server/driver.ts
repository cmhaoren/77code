import {
  officialAcpRegistryIconUrlForAgentId,
  ProviderDriverKind,
  resolveOfficialAcpRegistryIconUrl,
  TextGenerationError,
  type AcpRegistryOperationError,
  type AcpRegistryProbeModel,
  type CustomModelSetting,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { AcpRegistrySettings } from "../settings.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { AcpRegistryAdapterV2Driver, type AcpRegistryAdapterV2DriverEnv } from "./adapter.ts";
import {
  applyLearnedModelOptionsToModels,
  extractLearnedModelOptions,
  mergeFamilyModelOptions,
  mergeLearnedModelOptionsMaps,
  readFamilyModelOptions,
  resolveAcpRegistryFamilyKey,
  type LearnedModelOptionsBySlug,
} from "./modelOptionsStore.ts";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import type {
  ManagedServerProvider,
  ProviderUsageLimitsReport,
} from "@t3tools/provider-core/server/snapshot";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import {
  providerModelsFromSettings,
  providerProbeEnvironment,
} from "@t3tools/provider-core/server/snapshotProbe";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import { resolveUsageLimitsAfterProbe } from "@t3tools/provider-core/server/usageLimits";
import {
  type AcpRegistryAvailableCommands,
  type AcpRegistryConfigurationProbe,
  type AcpRegistryConfigurationProbeResult,
  type AcpRegistryLiveConfiguration,
  deleteAcpRegistrySession,
  disableAcpRegistryProvider,
  listAcpRegistrySessions,
  listAcpRegistryProviders,
  logoutAcpRegistry,
  probeAcpRegistryConfiguration,
  probeAcpRegistryModelOptions,
  setAcpRegistryProvider,
} from "./probe.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import * as AcpRegistryRuntimeCoordinator from "./AcpRegistryRuntimeCoordinator.ts";
import * as AcpRegistryAuth from "./auth.ts";
import * as AcpRegistryAuthenticationState from "./authenticationState.ts";
import {
  type FactoryUsageLimitsResult,
  isFactoryDroidInstance,
  readFactoryUsageLimits,
} from "./factoryUsageLimits.ts";
import { isDeepSeekHarnessInstance } from "./deepseekIdentity.ts";
import { syncDshProfileProviders } from "./dshProfileSync.ts";
import { type DshUsageLimitsResult, readDshUsageLimits } from "./dshUsageLimits.ts";
import { droidUsageReader } from "./droidUsage.ts";
import { dshUsageReader } from "./dshUsage.ts";
import { minimaxUsageReader } from "./minimaxUsage.ts";

const DRIVER_KIND = ProviderDriverKind.make("acpRegistry");
const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
// Cache only successful authenticated probes so sign-in changes remain visible.
const PROBE_SUCCESS_TTL_MS = 15 * 60 * 1_000;
const PROBE_PROVISIONAL_TTL_MS = 30 * 1_000;

function acpRegistryProbeTtlMs(provider: ServerProvider): number {
  const discoveredModels = provider.models.filter((model) => !model.isCustom);
  return discoveredModels.length <= 1 ? PROBE_PROVISIONAL_TTL_MS : PROBE_SUCCESS_TTL_MS;
}

interface AcpRegistryEnrichmentCache {
  readonly generation: number;
  readonly entry: {
    readonly provider: ServerProvider;
    readonly expiresAt: number;
  } | null;
}

export function isAcpRegistryCacheValid(
  entry: NonNullable<AcpRegistryEnrichmentCache["entry"]>,
  inspectedVersion: string | null,
  local: boolean,
  now: number,
): boolean {
  return (
    entry.expiresAt > now &&
    ((local && inspectedVersion === null) || entry.provider.version === inspectedVersion)
  );
}

export function updateAcpRegistryEnrichmentCache(input: {
  readonly cache: AcpRegistryEnrichmentCache;
  readonly configuration: AcpRegistryLiveConfiguration;
  readonly customModels: ReadonlyArray<CustomModelSetting>;
  readonly now: number;
}): AcpRegistryEnrichmentCache {
  const { cache, configuration, customModels, now } = input;
  if (cache.entry === null) {
    // No probe has landed yet, but the live session published its
    // configuration to the snapshot. Advance the cache epoch so a probe that
    // was still in flight cannot overwrite that newer state when it lands.
    return { ...cache, generation: cache.generation + 1 };
  }
  const provider = applyAcpRegistryLiveConfiguration(
    cache.entry.provider,
    configuration,
    customModels,
  );
  if (Equal.equals(provider, cache.entry.provider)) return cache;
  return {
    ...cache,
    // The live session advanced the provider past what an in-flight probe
    // started from; bump the epoch so the probe discards its stale result
    // instead of overwriting this entry and publishing it.
    generation: cache.generation + 1,
    entry: {
      ...cache.entry,
      provider,
      expiresAt: now + acpRegistryProbeTtlMs(provider),
    },
  };
}
const EMPTY_CAPABILITIES = createModelCapabilities({ optionDescriptors: [] });
const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER_KIND,
  packageName: null,
});

const makeUnsupportedTextGeneration = (): ProviderTextGeneration => {
  const unsupported = (operation: string) =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail: "ACP Registry instances do not provide application text generation.",
      }),
    );
  return {
    generateCommitMessage: () => unsupported("generateCommitMessage"),
    generatePrContent: () => unsupported("generatePrContent"),
    generateBranchName: () => unsupported("generateBranchName"),
    generateThreadTitle: () => unsupported("generateThreadTitle"),
    generateReviewGuide: () => unsupported("generateReviewGuide"),
    generateTranscriptionPostProcessing: () => unsupported("generateTranscriptionPostProcessing"),
  };
};

function modelsFromDiscovery(
  discovery:
    | Pick<
        AcpRegistryLiveConfiguration,
        "models" | "currentModelId" | "configOptions" | "modelOptionIds"
      >
    | undefined,
  customModels: ReadonlyArray<CustomModelSetting>,
  previousModels: ReadonlyArray<ServerProviderModel> = [],
): ReadonlyArray<ServerProviderModel> {
  const discovered = discovery?.models ?? [];
  const capabilities =
    discovery === undefined || discovery.configOptions.length === 0
      ? EMPTY_CAPABILITIES
      : createModelCapabilities({ optionDescriptors: discovery.configOptions });
  // Model-specific options describe only the session's current model; other
  // models keep the shared ones plus what an earlier session reported for them.
  const modelOptionIds = new Set(discovery?.modelOptionIds ?? []);
  const shared = (discovery?.configOptions ?? []).filter(
    (descriptor) => !modelOptionIds.has(descriptor.id),
  );
  const sharedIds = new Set(shared.map((descriptor) => descriptor.id));
  const capabilitiesFor = ({ id: slug, reasoningEffort }: AcpRegistryProbeModel) => {
    if (slug === discovery?.currentModelId) return capabilities;
    // The levels a model advertises replace the ones an earlier session reported.
    const own = (
      previousModels.find((model) => model.slug === slug)?.capabilities?.optionDescriptors ?? []
    ).filter(
      (descriptor) =>
        !sharedIds.has(descriptor.id) &&
        (reasoningEffort === undefined ||
          descriptor.type !== "select" ||
          descriptor.role !== "reasoning"),
    );
    const optionDescriptors = [...shared, ...own, ...(reasoningEffort ? [reasoningEffort] : [])];
    return optionDescriptors.length === 0
      ? EMPTY_CAPABILITIES
      : createModelCapabilities({ optionDescriptors });
  };
  const builtInModels: ReadonlyArray<ServerProviderModel> =
    discovered.length === 0
      ? [
          {
            slug: "default",
            name: "Default",
            isCustom: false,
            isDefault: true,
            capabilities,
          },
        ]
      : discovered.map((model) => ({
          slug: model.id,
          name: model.name,
          isCustom: false,
          ...(model.id === discovery?.currentModelId ? { isDefault: true } : {}),
          capabilities: capabilitiesFor(model),
        }));
  return providerModelsFromSettings(builtInModels, customModels, capabilities);
}

function acpRegistrySnapshotReadiness(
  inspection:
    | AcpRegistrySupport.AcpRegistryInspection
    | { readonly status: "failed"; readonly message: string },
): Pick<ServerProvider, "installed" | "version" | "status" | "message"> {
  switch (inspection.status) {
    case "ready":
      return { installed: true, version: inspection.version, status: "ready" };
    case "unconfigured":
      return {
        installed: false,
        version: null,
        status: "warning",
        message:
          "Select an ACP Registry agent or configure a local ACP executable before starting a thread.",
      };
    case "not_found":
      return {
        installed: false,
        version: null,
        status: "error",
        message: `ACP Registry does not contain agent '${inspection.agentId}'.`,
      };
    case "unsupported":
      return {
        installed: false,
        version: inspection.version,
        status: "error",
        message: `ACP Registry agent '${inspection.agentId}' has no compatible distribution for this environment.`,
      };
    case "missing_runner":
      return {
        installed: false,
        version: inspection.version,
        status: "error",
        message:
          inspection.distribution === "local"
            ? "Local ACP executable is not available on this environment's PATH."
            : `ACP executable '${inspection.runner}' is not available on this environment's PATH.`,
      };
    case "unprepared":
      return {
        installed: false,
        version: inspection.version,
        status: "warning",
        message: `ACP Registry agent '${inspection.agentId}' has not been prepared on this environment.`,
      };
    case "failed":
      return {
        installed: false,
        version: null,
        status: "error",
        message: inspection.message,
      };
  }
}

interface SnapshotIdentity {
  readonly instanceId: ProviderInstance["instanceId"];
  readonly displayName: string | undefined;
  readonly accentColor: string | undefined;
  readonly continuationKey: string;
}

function baseSnapshot(
  input: SnapshotIdentity & {
    readonly settings: AcpRegistrySettings;
    readonly checkedAt: string;
    readonly installed: boolean;
    readonly version: string | null;
    readonly status: ServerProvider["status"];
    readonly auth: ServerProvider["auth"];
    readonly documentationUrl?: string;
    readonly message?: string;
    readonly probe?: AcpRegistryConfigurationProbeResult;
    readonly probeError?: AcpRegistryOperationError;
  },
): ServerProvider {
  const iconUrl =
    input.settings.source === "local"
      ? null
      : (resolveOfficialAcpRegistryIconUrl(input.probe?.probe.icon) ??
        officialAcpRegistryIconUrlForAgentId(input.settings.agentId));
  return {
    instanceId: input.instanceId,
    driver: DRIVER_KIND,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    continuation: { groupKey: input.continuationKey },
    supportsTextGeneration: false,
    enabled: input.settings.enabled,
    installed: input.installed,
    version: input.version,
    status: input.settings.enabled ? input.status : "disabled",
    auth: { ...input.auth, canLogout: input.auth.canLogout ?? false },
    checkedAt: input.checkedAt,
    setup: {
      canInstall: false,
      ...(input.documentationUrl ? { documentationUrl: input.documentationUrl } : {}),
      canAuthenticate:
        input.installed &&
        (input.probe
          ? input.probe.probe.authMethods.length > 0
          : input.settings.source === "local"
            ? (input.probeError?.authMethods?.length ?? 0) > 0
            : input.settings.agentId.length > 0),
    },
    ...(input.message ? { message: input.message } : {}),
    models: modelsFromDiscovery(input.probe?.probe, input.settings.customModels),
    ...(input.probe === undefined
      ? {}
      : {
          nativeSessions: {
            canList: input.probe.probe.sessionManagement.canList,
            canLoad: input.probe.probe.sessionManagement.canLoad,
            canResume: input.probe.probe.sessionManagement.canResume,
            canDelete: input.probe.probe.sessionManagement.canDelete,
          },
          configurableProviders: input.probe.probe.sessionManagement.canConfigureProviders,
        }),
    slashCommands: input.probe?.slashCommands ?? [],
    skills: input.probe?.skills ?? [],
  };
}

export function applyAcpRegistryAvailableCommands(
  provider: ServerProvider,
  commands: Option.Option<AcpRegistryAvailableCommands>,
): ServerProvider {
  return Option.match(commands, {
    onNone: () => provider,
    onSome: ({ slashCommands, skills }) => ({ ...provider, slashCommands, skills }),
  });
}

export function applyAcpRegistryLiveConfiguration(
  provider: ServerProvider,
  configuration: AcpRegistryLiveConfiguration,
  customModels: ReadonlyArray<CustomModelSetting>,
  previousModels: ReadonlyArray<ServerProviderModel> = provider.models,
): ServerProvider {
  const { message: _staleProbeMessage, ...snapshot } = provider;
  // session/load may omit models (Kimi returns `{}`); keep the probed list
  // and apply any live option descriptors to it.
  const probedModels = provider.models.filter((model) => !model.isCustom);
  // A cold-start session can report one placeholder model before its catalog
  // settles, while the probe may already have observed the full catalog. A
  // single model enumerated by an explicit select is not that fallback but
  // the agent's deliberate statement, so it wins over the probe catalog.
  const liveCatalogIsProvisional =
    configuration.models.length === 1 &&
    !configuration.modelsFromModelSelect &&
    probedModels.length > 1;
  const useLiveCatalog =
    configuration.models.length > 1 ||
    (configuration.models.length === 1 && !liveCatalogIsProvisional);
  const selectedProbedModelId =
    configuration.currentModelId !== null &&
    probedModels.some((model) => model.slug === configuration.currentModelId)
      ? configuration.currentModelId
      : (probedModels.find((model) => model.isDefault)?.slug ?? null);
  const discovery = useLiveCatalog
    ? configuration
    : {
        ...configuration,
        models: probedModels.map((model) => ({
          id: model.slug,
          name: model.name,
          description: null,
        })),
        currentModelId: selectedProbedModelId,
      };
  return {
    ...snapshot,
    status: provider.enabled ? "ready" : provider.status,
    models:
      !useLiveCatalog && configuration.configOptions.length === 0
        ? withAcpRegistryDefaultModel(provider.models, selectedProbedModelId)
        : modelsFromDiscovery(
            discovery,
            customModels,
            previousModels.filter((model) => !model.isCustom),
          ),
  };
}

function withAcpRegistryDefaultModel(
  models: ReadonlyArray<ServerProviderModel>,
  currentModelId: string | null,
): ReadonlyArray<ServerProviderModel> {
  if (currentModelId === null) return models;
  let changed = false;
  const next = models.map((model) => {
    if (model.isCustom) return model;
    const isDefault = model.slug === currentModelId;
    if ((model.isDefault ?? false) === isDefault) return model;
    changed = true;
    const { isDefault: _previous, ...rest } = model;
    return isDefault ? { ...rest, isDefault: true } : rest;
  });
  return changed ? next : models;
}

function applyAcpRegistryUrlAuthAction(
  provider: ServerProvider,
  action: Option.Option<NonNullable<ServerProvider["auth"]["action"]>>,
): ServerProvider {
  const { action: _previousAction, ...auth } = provider.auth;
  return {
    ...provider,
    auth: Option.match(action, {
      onNone: () => auth,
      onSome: (nextAction) => ({ ...auth, action: nextAction }),
    }),
  };
}

type AcpRegistryUsageLimitsResult = FactoryUsageLimitsResult | DshUsageLimitsResult;

function applyUsageLimitsState(
  provider: ServerProvider,
  result: AcpRegistryUsageLimitsResult,
): ServerProvider {
  const usageLimits = resolveUsageLimitsAfterProbe({
    published: provider.usageLimits,
    probed: result.usageLimits,
  });
  const nextAuth = {
    ...provider.auth,
    ...(provider.auth.status === "unknown" &&
    !result.usageLimits.unavailable &&
    provider.enabled &&
    provider.installed
      ? { status: "authenticated" as const }
      : {}),
    ...(result.auth?.email && !provider.auth.email ? { email: result.auth.email } : {}),
    ...(result.auth?.label && !provider.auth.label ? { label: result.auth.label } : {}),
    ...(result.auth?.workspaceId && !provider.auth.workspaceId
      ? { workspaceId: result.auth.workspaceId }
      : {}),
  };
  return {
    ...provider,
    auth: nextAuth,
    ...(usageLimits ? { usageLimits } : {}),
  };
}

function toUsageLimitsReport(result: AcpRegistryUsageLimitsResult): ProviderUsageLimitsReport {
  const { usageLimits, auth } = result;
  return {
    checkedAt: usageLimits.checkedAt,
    windows: usageLimits.windows,
    preserveWindowOrder: true,
    complete: true,
    ...(usageLimits.group !== undefined ? { group: usageLimits.group } : {}),
    ...(usageLimits.externalUsage !== undefined
      ? { externalUsage: usageLimits.externalUsage }
      : {}),
    ...(usageLimits.unavailable !== undefined ? { unavailable: usageLimits.unavailable } : {}),
    ...(usageLimits.credentialFingerprint !== undefined
      ? { credentialFingerprint: usageLimits.credentialFingerprint }
      : {}),
    ...(auth?.label !== undefined ? { authLabel: auth.label } : {}),
    ...(auth?.email !== undefined ? { authEmail: auth.email } : {}),
    ...(auth?.workspaceId !== undefined ? { authWorkspaceId: auth.workspaceId } : {}),
    ...(usageLimits.unavailable === undefined ? { authStatus: "authenticated" as const } : {}),
  };
}

const buildInitialAcpRegistrySnapshot = Effect.fn("AcpRegistryDriver.buildInitialSnapshot")(
  function* (input: SnapshotIdentity & { readonly settings: AcpRegistrySettings }) {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    return baseSnapshot({
      ...input,
      checkedAt,
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: input.settings.enabled
        ? "Checking ACP Registry agent readiness..."
        : "ACP Registry is disabled in T3 Code settings.",
    });
  },
);

export function buildCheckedAcpRegistrySnapshot(
  input: SnapshotIdentity & {
    readonly settings: AcpRegistrySettings;
    readonly checkedAt: string;
    readonly inspection:
      | AcpRegistrySupport.AcpRegistryInspection
      | { readonly status: "failed"; readonly message: string };
    readonly probe?: AcpRegistryConfigurationProbeResult;
    readonly probeError?: AcpRegistryOperationError;
  },
): ServerProvider {
  const readiness = acpRegistrySnapshotReadiness(input.inspection);
  const probeFailed = input.probeError !== undefined;
  const advertisedAuthMethod =
    input.probeError?.reason === "authentication_failed"
      ? (input.probeError.authMethods?.find(
          (method) => method.id === input.settings.authMethodId,
        ) ?? input.probeError.authMethods?.[0])
      : undefined;
  const authenticationMessage = advertisedAuthMethod
    ? advertisedAuthMethod.type === "terminal" && advertisedAuthMethod.command
      ? `Sign in in provider settings using "${advertisedAuthMethod.name}". The login terminal runs on this environment.`
      : advertisedAuthMethod.type === "env_var" &&
          (advertisedAuthMethod.envVarNames?.length ?? 0) > 0
        ? `Set ${advertisedAuthMethod.envVarNames!.join(", ")} under this instance's environment variables in provider settings. T3 Code will detect it on the next provider refresh.`
        : `Sign in in provider settings using "${advertisedAuthMethod.name}".`
    : undefined;
  return baseSnapshot({
    ...input,
    ...(input.inspection.status === "ready" && input.inspection.documentationUrl
      ? { documentationUrl: input.inspection.documentationUrl }
      : {}),
    installed: readiness.installed,
    version:
      input.settings.source === "local"
        ? (input.probe?.probe.agentVersion ?? readiness.version)
        : readiness.version,
    // Failed discovery is a warning: an installed agent may still run real turns.
    status: probeFailed ? "warning" : readiness.status,
    auth: input.probe
      ? {
          // Discovery sessions and an empty auth-method list do not prove sign-in.
          status: "unknown",
          canLogout: input.probe.probe.sessionManagement.canLogout,
        }
      : input.probeError?.reason === "authentication_failed"
        ? {
            status: "unauthenticated",
            ...(advertisedAuthMethod
              ? { type: advertisedAuthMethod.type, label: advertisedAuthMethod.name }
              : {}),
            ...(input.probeError.authAction === undefined
              ? {}
              : { action: input.probeError.authAction }),
          }
        : { status: "unknown" },
    ...(input.probeError
      ? { message: authenticationMessage ?? input.probeError.message }
      : readiness.message
        ? { message: readiness.message }
        : {}),
  });
}

export const checkAcpRegistryProviderStatus = Effect.fn("AcpRegistryDriver.checkProviderStatus")(
  function* <Requirements>(
    input: SnapshotIdentity & {
      readonly settings: AcpRegistrySettings;
      readonly cwd: string;
      readonly environment: NodeJS.ProcessEnv;
    },
    probeConfiguration: AcpRegistryConfigurationProbe<Requirements>,
  ): Effect.fn.Return<ServerProvider, never, AcpRegistrySupport.AcpRegistryCatalog | Requirements> {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    if (!input.settings.enabled) {
      return yield* buildInitialAcpRegistrySnapshot(input);
    }
    const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
    const inspected = yield* Effect.result(catalog.inspect(input.settings, input.environment));
    if (Result.isFailure(inspected)) {
      return buildCheckedAcpRegistrySnapshot({
        ...input,
        checkedAt,
        inspection: {
          status: "failed",
          message: `Could not inspect ACP Registry agent: ${inspected.failure.message}`,
        },
      });
    }
    if (inspected.success.status !== "ready") {
      return buildCheckedAcpRegistrySnapshot({
        ...input,
        checkedAt,
        inspection: inspected.success,
      });
    }
    const probed = yield* Effect.result(
      probeConfiguration({
        instanceId: input.instanceId,
        settings: input.settings,
        cwd: input.cwd,
        environment: providerProbeEnvironment(input.environment),
      }),
    );
    return Result.isFailure(probed)
      ? buildCheckedAcpRegistrySnapshot({
          ...input,
          checkedAt,
          inspection: inspected.success,
          probeError: probed.failure,
        })
      : buildCheckedAcpRegistrySnapshot({
          ...input,
          checkedAt,
          inspection: inspected.success,
          probe: probed.success,
        });
  },
);

export const checkAcpRegistryProviderReadiness = Effect.fn(
  "AcpRegistryDriver.checkProviderReadiness",
)(function* (
  input: SnapshotIdentity & {
    readonly settings: AcpRegistrySettings;
    readonly environment: NodeJS.ProcessEnv;
  },
): Effect.fn.Return<ServerProvider, never, AcpRegistrySupport.AcpRegistryCatalog> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (!input.settings.enabled) {
    return yield* buildInitialAcpRegistrySnapshot(input);
  }
  const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
  const inspected = yield* Effect.result(catalog.inspect(input.settings, input.environment));
  const snapshot = buildCheckedAcpRegistrySnapshot({
    ...input,
    checkedAt,
    inspection: Result.isFailure(inspected)
      ? {
          status: "failed",
          message: `Could not inspect ACP Registry agent: ${inspected.failure.message}`,
        }
      : inspected.success,
  });
  return inspected._tag === "Success" && inspected.success.status === "ready"
    ? {
        ...snapshot,
        message: "Checking ACP authentication, models, and commands in the background...",
      }
    : snapshot;
});

const FACTORY_USAGE_CACHE_TTL_MS = 5 * 60 * 1_000;
const DSH_PARTIAL_USAGE_CACHE_TTL_MS = 45 * 1_000;

export type AcpRegistryDriverEnv =
  | AcpRegistryAdapterV2DriverEnv
  | Digest.Digest
  | HttpClient.HttpClient
  | ProviderHost.ProviderHost;

export const AcpRegistryDriver: ProviderDriver<
  AcpRegistrySettings,
  AcpRegistryDriverEnv,
  FileSystem.FileSystem | Path.Path
> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "ACP Registry",
    supportsMultipleInstances: true,
    hasDefaultInstance: false,
  },
  configSchema: AcpRegistrySettings,
  defaultConfig: () => decodeSettings({}),
  usage: [dshUsageReader, droidUsageReader, minimaxUsageReader],
  create: Effect.fn("AcpRegistryDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
    const runtimeCoordinator = yield* Effect.serviceOption(
      AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
    );
    if (Option.isSome(runtimeCoordinator)) {
      yield* runtimeCoordinator.value.clearAvailableCommands(instanceId);
      yield* runtimeCoordinator.value.clearLiveConfiguration(instanceId);
      yield* Effect.addFinalizer(() =>
        runtimeCoordinator.value
          .clearAvailableCommands(instanceId)
          .pipe(Effect.andThen(runtimeCoordinator.value.clearLiveConfiguration(instanceId))),
      );
    }
    const random = yield* SecureRandom.SecureRandom;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const httpClient = yield* HttpClient.HttpClient;
    const hostPlatform = yield* HostProcess.Platform;
    const hostHomeDirectory = yield* HostProcess.HomeDirectory;
    const hostEnvironment = yield* HostProcess.Environment;
    const host = yield* ProviderHost.ProviderHost;
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const identity = {
      instanceId,
      displayName,
      accentColor,
      continuationKey: continuationIdentity.continuationKey,
    };
    const effectiveConfig = { ...config, enabled } satisfies AcpRegistrySettings;
    const processEnvironment = yield* mergeProviderInstanceEnvironment(
      environment,
      hostEnvironment,
    );
    const orchestrationAdapter = yield* AcpRegistryAdapterV2Driver.create({
      instanceId,
      displayName,
      accentColor,
      environment,
      enabled,
      config,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build ACP Registry orchestration adapter.",
            cause,
          }),
      ),
    );
    const readinessInput = {
      ...identity,
      settings: effectiveConfig,
      environment: processEnvironment,
    };
    const confirmedAuthentication =
      yield* AcpRegistryAuthenticationState.makeAcpRegistryAuthenticationState({
        cacheDir: host.paths.providerStatusCacheDir,
        instanceId,
        settings: effectiveConfig,
        environment,
        processEnvironment,
      });
    const isFactoryDroid = isFactoryDroidInstance(effectiveConfig);
    const isDeepSeekHarness = effectiveConfig.enabled && isDeepSeekHarnessInstance(effectiveConfig);
    interface UsageLimitsCacheState {
      readonly generation: number;
      readonly entry: {
        readonly result: AcpRegistryUsageLimitsResult;
        readonly expiresAt: number;
      } | null;
    }
    const usageLimitsCache =
      isFactoryDroid || isDeepSeekHarness
        ? yield* Ref.make<UsageLimitsCacheState>({ generation: 0, entry: null })
        : null;
    const invalidateUsageLimitsCache =
      usageLimitsCache === null
        ? Effect.void
        : Ref.update(usageLimitsCache, (current) => ({
            generation: current.generation + 1,
            entry: current.entry === null ? null : { ...current.entry, expiresAt: 0 },
          }));
    const clearUsageLimitsCache =
      usageLimitsCache === null
        ? Effect.void
        : Ref.update(usageLimitsCache, (current) => ({
            generation: current.generation + 1,
            entry: null,
          }));
    const readUsageLimitsCached =
      usageLimitsCache === null
        ? undefined
        : Effect.fn("AcpRegistryDriver.readUsageLimitsCached")(function* () {
            const now = yield* Clock.currentTimeMillis;
            const cacheState = yield* Ref.get(usageLimitsCache);
            if (cacheState.entry !== null && cacheState.entry.expiresAt > now) {
              return { result: cacheState.entry.result, generation: cacheState.generation };
            }
            const startedGeneration = cacheState.generation;
            const previousUsageLimits = cacheState.entry?.result.usageLimits;
            const result = yield* (
              isFactoryDroid
                ? readFactoryUsageLimits(processEnvironment)
                : readDshUsageLimits({
                    settings: effectiveConfig,
                    environment: processEnvironment,
                    previousUsageLimits,
                  })
            ).pipe(
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
              Effect.provideService(HttpClient.HttpClient, httpClient),
              Effect.provideService(HostProcess.Platform, hostPlatform),
              Effect.provideService(HostProcess.HomeDirectory, hostHomeDirectory),
            );
            const completedAt = yield* Clock.currentTimeMillis;
            const isPartialOrFailed =
              ("partialFailure" in result && result.partialFailure === true) ||
              result.usageLimits.unavailable?.reason === "probeFailed";
            const cacheTtlMs = isPartialOrFailed
              ? DSH_PARTIAL_USAGE_CACHE_TTL_MS
              : FACTORY_USAGE_CACHE_TTL_MS;
            return yield* Ref.modify(usageLimitsCache, (current) => {
              if (current.generation !== startedGeneration) {
                return [null, current] as const;
              }
              const retainPreviousOnTotalFailure =
                result.usageLimits.unavailable?.reason === "probeFailed" &&
                current.entry !== null &&
                !current.entry.result.usageLimits.unavailable;
              const cachedResult = retainPreviousOnTotalFailure ? current.entry.result : result;
              return [
                { result, generation: startedGeneration },
                {
                  generation: startedGeneration,
                  entry: {
                    result: cachedResult,
                    expiresAt: completedAt + cacheTtlMs,
                  },
                },
              ] as const;
            });
          });
    // Refreshes rebuild the snapshot from the probe, so per-model options
    // learned from earlier sessions are kept here, persisted to disk, and synced
    // across sibling instances of the same ACP agent family.
    const familyKey = resolveAcpRegistryFamilyKey(effectiveConfig);
    const initialPersistedLearned = yield* readFamilyModelOptions({
      cacheDir: host.paths.providerStatusCacheDir,
      familyKey,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.orElseSucceed(() => ({}) as LearnedModelOptionsBySlug),
    );
    const initialSharedLearned =
      Option.isSome(runtimeCoordinator) && familyKey
        ? yield* runtimeCoordinator.value.getLearnedModelOptions(familyKey)
        : ({} as LearnedModelOptionsBySlug);
    const learnedModelOptions = yield* Ref.make<LearnedModelOptionsBySlug>(
      mergeLearnedModelOptionsMaps(initialPersistedLearned, initialSharedLearned, {
        preferIncoming: true,
      }),
    );
    const learnedModels = yield* Ref.make<ReadonlyArray<ServerProviderModel>>([]);
    const recordLearnedOptions = Effect.fn("AcpRegistryDriver.recordLearnedOptions")(function* (
      updates: LearnedModelOptionsBySlug,
      options?: { readonly preferIncoming?: boolean; readonly broadcast?: boolean },
    ) {
      if (Object.keys(updates).length === 0) return;
      const merged = yield* Ref.modify(learnedModelOptions, (current) => {
        const next = mergeLearnedModelOptionsMaps(
          current,
          updates,
          options?.preferIncoming === undefined
            ? undefined
            : { preferIncoming: options.preferIncoming },
        );
        const changed = JSON.stringify(next) !== JSON.stringify(current);
        return [changed ? next : null, changed ? next : current] as const;
      });
      if (merged === null) return;
      if (familyKey) {
        yield* mergeFamilyModelOptions({
          cacheDir: host.paths.providerStatusCacheDir,
          familyKey,
          updates,
          ...(options?.preferIncoming === undefined
            ? {}
            : { preferIncoming: options.preferIncoming }),
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.ignore,
        );
        if (options?.broadcast !== false && Option.isSome(runtimeCoordinator)) {
          yield* runtimeCoordinator.value.publishLearnedModelOptions(familyKey, merged);
        }
      }
    });
    const applyPersistedLearnedModels = Effect.fn("AcpRegistryDriver.applyPersistedLearnedModels")(
      function* (provider: ServerProvider) {
        const learned = yield* Ref.get(learnedModelOptions);
        const models = applyLearnedModelOptionsToModels(provider.models, learned);
        return models === provider.models ? provider : { ...provider, models };
      },
    );
    const applyLiveConfiguration = (
      provider: ServerProvider,
      configuration: AcpRegistryLiveConfiguration,
    ) =>
      Ref.modify(learnedModels, (learned) => {
        const next = applyAcpRegistryLiveConfiguration(
          provider,
          configuration,
          effectiveConfig.customModels,
          learned.length > 0 ? learned : provider.models,
        );
        return [next, next.models === provider.models ? learned : next.models];
      }).pipe(
        Effect.flatMap((next) =>
          recordLearnedOptions(extractLearnedModelOptions(next.models), {
            preferIncoming: true,
          }).pipe(Effect.andThen(applyPersistedLearnedModels(next))),
        ),
      );
    const clearLearnedModels = Ref.set(learnedModels, []);
    const withLiveRuntimeState = Effect.fn("AcpRegistryDriver.withLiveRuntimeState")(function* (
      input: ServerProvider,
    ) {
      if (input.auth.status === "unauthenticated") yield* confirmedAuthentication.set(false);
      const provider =
        input.enabled &&
        input.installed &&
        input.auth.status === "unknown" &&
        (yield* confirmedAuthentication.get)
          ? { ...input, auth: { ...input.auth, status: "authenticated" as const } }
          : input;
      const runtimeApplied = yield* Option.isNone(runtimeCoordinator)
        ? Effect.succeed(provider)
        : Effect.all({
            commands: runtimeCoordinator.value.getAvailableCommands(instanceId),
            configuration: runtimeCoordinator.value.getLiveConfiguration(instanceId),
            authAction: runtimeCoordinator.value.getUrlAuthAction(instanceId),
          }).pipe(
            Effect.flatMap(({ commands, configuration, authAction }) => {
              const withCommands = applyAcpRegistryAvailableCommands(provider, commands);
              return Option.match(configuration, {
                onNone: () => Effect.succeed(withCommands),
                onSome: (liveConfiguration) =>
                  applyLiveConfiguration(withCommands, liveConfiguration),
              }).pipe(
                Effect.map((withConfiguration) =>
                  applyAcpRegistryUrlAuthAction(withConfiguration, authAction),
                ),
              );
            }),
          );
      const withPersistedModels = yield* applyPersistedLearnedModels(runtimeApplied);
      if (usageLimitsCache === null) return withPersistedModels;
      const cachedLimits = yield* Ref.get(usageLimitsCache);
      return cachedLimits.entry === null
        ? withPersistedModels
        : applyUsageLimitsState(withPersistedModels, cachedLimits.entry.result);
    });
    // A local executable's version comes only from probing it, so readiness checks reuse the last report.
    const reportedLocalVersion = yield* Ref.make<string | null>(null);
    const checkProvider = checkAcpRegistryProviderReadiness(readinessInput).pipe(
      Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
      Effect.flatMap((provider) =>
        Ref.get(reportedLocalVersion).pipe(
          Effect.map((version) =>
            provider.installed && provider.version === null && version !== null
              ? { ...provider, version }
              : provider,
          ),
        ),
      ),
      Effect.flatMap(withLiveRuntimeState),
    );
    const syncProfileProviders = isDeepSeekHarness
      ? syncDshProfileProviders({
          settings: effectiveConfig,
          environment: processEnvironment,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.provideService(HostProcess.HomeDirectory, hostHomeDirectory),
          Effect.tapError((error) =>
            Effect.logWarning(
              "Could not sync DeepSeek Harness desktop providers into the active profile.",
              error,
            ),
          ),
          Effect.ignore,
        )
      : Effect.void;
    const enrichProvider = syncProfileProviders.pipe(
      Effect.andThen(
        checkAcpRegistryProviderStatus(
          {
            ...readinessInput,
            cwd: host.paths.cwd,
          },
          probeAcpRegistryConfiguration,
        ).pipe(
          Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.provideService(SecureRandom.SecureRandom, random),
        ),
      ),
    );
    const enrichmentCache = yield* Ref.make<AcpRegistryEnrichmentCache>({
      generation: 0,
      entry: null,
    });
    const liveSnapshotSemaphore = yield* Semaphore.make(1);
    const invalidateEnrichmentCache = Ref.update(enrichmentCache, (current) => ({
      generation: current.generation + 1,
      entry: null,
    }));
    const invalidateAccountCaches = liveSnapshotSemaphore
      .withPermit(invalidateEnrichmentCache)
      .pipe(Effect.andThen(clearUsageLimitsCache));
    const enrichProviderCached = Effect.fn("AcpRegistryDriver.enrichProviderCached")(function* (
      baseSnapshot: ServerProvider,
    ) {
      const now = yield* Clock.currentTimeMillis;
      const cacheState = yield* Ref.get(enrichmentCache);
      const cached = cacheState.entry;
      if (
        cached !== null &&
        isAcpRegistryCacheValid(
          cached,
          baseSnapshot.version,
          effectiveConfig.source === "local",
          now,
        )
      ) {
        return {
          provider: { ...cached.provider, checkedAt: baseSnapshot.checkedAt },
          generation: cacheState.generation,
          refreshed: false,
        };
      }
      const enriched = yield* enrichProvider;
      if (effectiveConfig.source === "local" && enriched.status === "ready") {
        yield* Ref.set(reportedLocalVersion, enriched.version);
      }
      if (enriched.status === "ready") {
        yield* recordLearnedOptions(extractLearnedModelOptions(enriched.models), {
          preferIncoming: false,
        });
        const mergedEnriched = yield* applyPersistedLearnedModels(enriched);
        const completedAt = yield* Clock.currentTimeMillis;
        yield* Ref.update(enrichmentCache, (current) =>
          current.generation === cacheState.generation
            ? {
                ...current,
                entry: {
                  provider: mergedEnriched,
                  expiresAt: completedAt + acpRegistryProbeTtlMs(mergedEnriched),
                },
              }
            : current,
        );
        return { provider: mergedEnriched, generation: cacheState.generation, refreshed: true };
      }
      return { provider: enriched, generation: cacheState.generation, refreshed: true };
    });
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot: ManagedServerProvider = yield* makeManagedServerProvider<
      ProviderSnapshotSettings<AcpRegistrySettings>
    >({
      resolveMaintenance: () => Effect.succeed(MAINTENANCE),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      ...(isFactoryDroid
        ? {
            refreshOnInterval: (currentSnapshot: ServerProvider) =>
              currentSnapshot.status !== "ready",
          }
        : {}),
      // Inspection may fetch the registry when its disk cache is missing; creation must not wait on that.
      initialSnapshot: () => buildInitialAcpRegistrySnapshot(readinessInput),
      checkProvider,
      ...(readUsageLimitsCached === undefined
        ? {}
        : {
            checkUsageLimits: invalidateUsageLimitsCache.pipe(
              Effect.andThen(readUsageLimitsCached()),
              Effect.map((fetched) => fetched?.result.usageLimits),
            ),
            invalidateUsageCache: invalidateUsageLimitsCache,
          }),
      enrichSnapshot: Effect.fn("enrichSnapshot")(function* ({
        snapshot: baseSnapshot,
        getSnapshot,
        publishSnapshot,
      }) {
        if (!baseSnapshot.installed) return;
        const enrichmentOutcome =
          readUsageLimitsCached === undefined ? null : yield* Deferred.make<boolean>();
        const publishEnrichment = (
          Option.isSome(runtimeCoordinator)
            ? runtimeCoordinator.value.runBackgroundProbe(
                effectiveConfig.source === "local"
                  ? `local:${instanceId}`
                  : effectiveConfig.agentId,
                enrichProviderCached(baseSnapshot),
              )
            : enrichProviderCached(baseSnapshot).pipe(Effect.asSome)
        ).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () =>
                enrichmentOutcome === null
                  ? Effect.void
                  : Deferred.succeed(enrichmentOutcome, false).pipe(Effect.asVoid),
              onSome: ({ provider, generation, refreshed }) =>
                liveSnapshotSemaphore
                  .withPermit(
                    Ref.get(enrichmentCache).pipe(
                      Effect.flatMap((current) =>
                        current.generation === generation
                          ? withLiveRuntimeState(provider).pipe(Effect.flatMap(publishSnapshot))
                          : Effect.void,
                      ),
                    ),
                  )
                  .pipe(
                    Effect.tap(() =>
                      enrichmentOutcome === null
                        ? Effect.void
                        : Deferred.succeed(
                            enrichmentOutcome,
                            refreshed && provider.status === "ready",
                          ).pipe(Effect.asVoid),
                    ),
                  ),
            }),
          ),
          Effect.onExit(() =>
            enrichmentOutcome === null
              ? Effect.void
              : Deferred.succeed(enrichmentOutcome, false).pipe(Effect.ignore),
          ),
        );
        const publishUsageLimits =
          readUsageLimitsCached === undefined || usageLimitsCache === null
            ? null
            : Effect.gen(function* () {
                const publishLatest = (
                  fetched: {
                    readonly result: AcpRegistryUsageLimitsResult;
                    readonly generation: number;
                  } | null,
                ) =>
                  fetched === null
                    ? Effect.void
                    : liveSnapshotSemaphore.withPermit(
                        Ref.get(usageLimitsCache).pipe(
                          Effect.flatMap((current) =>
                            current.generation === fetched.generation
                              ? snapshot.applyUsageLimits(toUsageLimitsReport(fetched.result))
                              : Effect.void,
                          ),
                        ),
                      );
                const initial = yield* readUsageLimitsCached();
                yield* publishLatest(initial);
                // An ACP probe starts Droid, which refreshes an expired auth.v2.keyring token.
                if (initial?.result.authRejected === true && enrichmentOutcome !== null) {
                  const probeRefreshed = yield* Deferred.await(enrichmentOutcome);
                  if (probeRefreshed) {
                    yield* invalidateUsageLimitsCache;
                    const retried = yield* readUsageLimitsCached();
                    yield* publishLatest(retried);
                  }
                }
              });
        const foregroundTasks = [
          publishEnrichment,
          ...(publishUsageLimits === null ? [] : [publishUsageLimits]),
        ];
        if (Option.isNone(runtimeCoordinator)) {
          return yield* Effect.all(foregroundTasks, { concurrency: "unbounded", discard: true });
        }

        const publishLiveCommands = runtimeCoordinator.value.watchAvailableCommands(
          instanceId,
          ({ slashCommands, skills }) =>
            liveSnapshotSemaphore.withPermit(
              getSnapshot.pipe(
                Effect.flatMap((current) =>
                  publishSnapshot({
                    ...current,
                    slashCommands,
                    skills,
                  }),
                ),
              ),
            ),
        );
        const publishLiveConfiguration = runtimeCoordinator.value.watchLiveConfiguration(
          instanceId,
          (configuration) =>
            liveSnapshotSemaphore.withPermit(
              getSnapshot.pipe(
                Effect.flatMap((current) => applyLiveConfiguration(current, configuration)),
                Effect.tap(() =>
                  Clock.currentTimeMillis.pipe(
                    Effect.flatMap((now) =>
                      Ref.update(enrichmentCache, (cache) =>
                        updateAcpRegistryEnrichmentCache({
                          cache,
                          configuration,
                          customModels: effectiveConfig.customModels,
                          now,
                        }),
                      ),
                    ),
                  ),
                ),
                Effect.flatMap(publishSnapshot),
              ),
            ),
        );
        const publishUrlAuthAction = runtimeCoordinator.value.watchUrlAuthAction(
          instanceId,
          (action) =>
            liveSnapshotSemaphore.withPermit(
              getSnapshot.pipe(
                Effect.flatMap((current) =>
                  publishSnapshot(
                    applyAcpRegistryUrlAuthAction(current, Option.fromNullishOr(action)),
                  ),
                ),
              ),
            ),
        );
        const publishSiblingLearnedOptions =
          familyKey === null
            ? null
            : runtimeCoordinator.value.watchLearnedModelOptions(familyKey, (learnedBySlug) =>
                liveSnapshotSemaphore.withPermit(
                  recordLearnedOptions(learnedBySlug, {
                    preferIncoming: true,
                    broadcast: false,
                  }).pipe(
                    Effect.andThen(
                      Ref.update(enrichmentCache, (cache) => {
                        if (cache.entry === null) return cache;
                        const mergedModels = applyLearnedModelOptionsToModels(
                          cache.entry.provider.models,
                          learnedBySlug,
                          { preferLearned: true },
                        );
                        if (mergedModels === cache.entry.provider.models) return cache;
                        return {
                          ...cache,
                          entry: {
                            ...cache.entry,
                            provider: { ...cache.entry.provider, models: mergedModels },
                          },
                        };
                      }),
                    ),
                    Effect.andThen(getSnapshot),
                    Effect.flatMap((current) => {
                      const mergedModels = applyLearnedModelOptionsToModels(
                        current.models,
                        learnedBySlug,
                        { preferLearned: true },
                      );
                      return mergedModels === current.models
                        ? Effect.void
                        : publishSnapshot({ ...current, models: mergedModels });
                    }),
                  ),
                ),
              );
        return yield* Effect.all(
          [
            ...foregroundTasks,
            publishLiveCommands,
            publishLiveConfiguration,
            publishUrlAuthAction,
            ...(publishSiblingLearnedOptions === null ? [] : [publishSiblingLearnedOptions]),
          ],
          {
            concurrency: "unbounded",
            discard: true,
          },
        );
      }),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build the ACP Registry provider snapshot.",
            cause,
          }),
      ),
    );

    const provideAcpManagementServices = <A, E>(
      effect: Effect.Effect<
        A,
        E,
        | AcpRegistrySupport.AcpRegistryCatalog
        | ChildProcessSpawner.ChildProcessSpawner
        | SecureRandom.SecureRandom
      >,
    ): Effect.Effect<A, E> => {
      const provided = effect.pipe(
        Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(SecureRandom.SecureRandom, random),
      );
      return Option.isSome(runtimeCoordinator)
        ? provided.pipe(
            Effect.provideService(
              AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
              runtimeCoordinator.value,
            ),
          )
        : provided;
    };

    const clearLiveState = (
      Option.isSome(runtimeCoordinator)
        ? runtimeCoordinator.value
            .clearLiveConfiguration(instanceId)
            .pipe(Effect.andThen(runtimeCoordinator.value.clearAvailableCommands(instanceId)))
        : Effect.void
    ).pipe(Effect.andThen(clearLearnedModels));
    const controller = yield* AcpRegistryAuth.makeAcpRegistryAuth({
      instanceId,
      settings: effectiveConfig,
      cwd: host.paths.cwd,
      environment: processEnvironment,
      onChanged: (authenticated) =>
        confirmedAuthentication
          .set(authenticated)
          .pipe(
            Effect.andThen(authenticated ? Effect.void : clearLiveState),
            Effect.andThen(invalidateAccountCaches),
            Effect.andThen(snapshot.refresh),
            Effect.asVoid,
          ),
    }).pipe(
      Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(SecureRandom.SecureRandom, random),
    );
    const auth = {
      ...controller,
      invalidate: (controller.invalidate ?? Effect.void).pipe(
        Effect.andThen(confirmedAuthentication.set(false)),
        Effect.andThen(clearLiveState),
        Effect.andThen(invalidateAccountCaches),
        Effect.andThen(snapshot.refresh),
        Effect.asVoid,
      ),
    };

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      auth,
      snapshot: {
        ...snapshot,
        refresh: invalidateUsageLimitsCache.pipe(
          Effect.andThen(snapshot.refresh),
          Effect.tap(() => controller.refreshMethods ?? Effect.void),
        ),
      },
      invalidateCaches: (Option.isSome(runtimeCoordinator)
        ? runtimeCoordinator.value.clearLiveConfiguration(instanceId)
        : Effect.void
      ).pipe(Effect.andThen(clearLearnedModels), Effect.andThen(invalidateAccountCaches)),
      orchestrationAdapter,
      textGeneration: makeUnsupportedTextGeneration(),
      acpSessionManagement: {
        listSessions: ({ cwd, cursor }) =>
          provideAcpManagementServices(
            listAcpRegistrySessions({
              instanceId,
              settings: effectiveConfig,
              cwd,
              environment: processEnvironment,
              ...(cursor === undefined ? {} : { cursor }),
            }),
          ),
        deleteSession: ({ cwd, sessionId }) =>
          provideAcpManagementServices(
            deleteAcpRegistrySession({
              instanceId,
              settings: effectiveConfig,
              cwd,
              environment: processEnvironment,
              sessionId,
            }),
          ),
        listProviders: (cwd) =>
          provideAcpManagementServices(
            listAcpRegistryProviders({
              instanceId,
              settings: effectiveConfig,
              cwd,
              environment: processEnvironment,
            }),
          ),
        setProvider: ({ cwd, providerId, apiType, baseUrl, headers }) =>
          provideAcpManagementServices(
            setAcpRegistryProvider({
              instanceId,
              settings: effectiveConfig,
              cwd,
              environment: processEnvironment,
              providerId,
              apiType,
              baseUrl,
              ...(headers === undefined ? {} : { headers }),
            }),
          ).pipe(Effect.tap(() => invalidateAccountCaches)),
        disableProvider: ({ cwd, providerId }) =>
          provideAcpManagementServices(
            disableAcpRegistryProvider({
              instanceId,
              settings: effectiveConfig,
              cwd,
              environment: processEnvironment,
              providerId,
            }),
          ).pipe(Effect.tap(() => invalidateAccountCaches)),
        probeModelOptions: ({ cwd, modelIds }) =>
          probeAcpRegistryModelOptions({
            instanceId,
            settings: effectiveConfig,
            cwd: cwd ?? host.paths.cwd,
            environment: processEnvironment,
            modelIds,
          }).pipe(
            Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
            Effect.provideService(SecureRandom.SecureRandom, random),
            Effect.tap((result) =>
              Object.keys(result.learnedBySlug).length === 0
                ? Effect.void
                : liveSnapshotSemaphore.withPermit(
                    recordLearnedOptions(result.learnedBySlug, {
                      preferIncoming: true,
                      broadcast: true,
                    }).pipe(
                      Effect.andThen(
                        Ref.update(enrichmentCache, (cache) => {
                          if (cache.entry === null) return cache;
                          const mergedModels = applyLearnedModelOptionsToModels(
                            cache.entry.provider.models,
                            result.learnedBySlug,
                            { preferLearned: true },
                          );
                          if (mergedModels === cache.entry.provider.models) return cache;
                          return {
                            ...cache,
                            entry: {
                              ...cache.entry,
                              provider: { ...cache.entry.provider, models: mergedModels },
                            },
                          };
                        }),
                      ),
                      Effect.andThen(snapshot.refresh),
                      Effect.asVoid,
                    ),
                  ),
            ),
            Effect.map((result) => ({
              probedCount: result.probedCount,
              updatedCount: result.updatedCount,
            })),
          ),
        logout: (cwd) => {
          const logout = logoutAcpRegistry({
            instanceId,
            settings: effectiveConfig,
            cwd,
            environment: processEnvironment,
          }).pipe(
            Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.provideService(SecureRandom.SecureRandom, random),
            Effect.tap(() => confirmedAuthentication.set(false)),
            Effect.tap(() =>
              invalidateAccountCaches.pipe(
                Effect.andThen(
                  Option.isSome(runtimeCoordinator)
                    ? Effect.all(
                        [
                          runtimeCoordinator.value.clearAvailableCommands(instanceId),
                          runtimeCoordinator.value.clearLiveConfiguration(instanceId),
                        ],
                        { concurrency: "unbounded", discard: true },
                      )
                    : Effect.void,
                ),
              ),
            ),
          );
          return Option.isSome(runtimeCoordinator)
            ? logout.pipe(
                Effect.provideService(
                  AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
                  runtimeCoordinator.value,
                ),
              )
            : logout;
        },
      },
    } satisfies ProviderInstance;
  }),
};
