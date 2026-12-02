import {
  ANTIGRAVITY_DEFAULT_MODEL,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProviderModel,
  type TeamOrchestrationModelSelection,
} from "@t3tools/contracts";
import {
  formatTeamOrchestrationProviderGroupLabel,
  isTeamOrchestrationProviderModelSelection,
  resolveAcpRegistryProviderGroup,
  toTeamOrchestrationModelSelection,
  usesProviderPoolRoutingForDriver,
} from "@t3tools/shared/teamOrchestration";
import { parseApigotoCompositeModel } from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  GaugeIcon,
  LockIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { cn } from "~/lib/utils";
import type { AppModelOption } from "../../modelSelection";
import {
  isProviderInstancePickerReady,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { TraitsPicker } from "./TraitsPicker";
import { getDisplayModelName } from "./providerIconUtils";

export interface TeamOrchestrationModelSlotProps {
  readonly value: TeamOrchestrationModelSelection | null;
  readonly fallbackSelection: TeamOrchestrationModelSelection | null;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly getModelDisabledReason?: (
    instanceId: ProviderInstanceId,
    model: string,
  ) => string | null;
  readonly onChange: (next: TeamOrchestrationModelSelection | null) => void;
  readonly emptyLabel?: string;
  readonly allowClear?: boolean;
  readonly className?: string;
}

interface ProviderPoolGroup {
  readonly kind: "provider";
  readonly key: string;
  readonly driverKind: ProviderDriverKind;
  readonly providerGroup?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly label: string;
  readonly instances: ReadonlyArray<ProviderInstanceEntry>;
  readonly readyCount: number;
  readonly models: ReadonlyArray<AppModelOption>;
  readonly serverModels: ReadonlyArray<ServerProviderModel>;
  /** Number of sibling `apigoto-*` keys merged per underlying model name (e.g. `deepseek-flash` -> 2). */
  readonly apigotoKeyCountByModel: ReadonlyMap<string, number>;
  readonly maxApigotoKeyCount: number;
}

interface ConcreteInstanceGroup {
  readonly kind: "instance";
  readonly key: string;
  readonly entry: ProviderInstanceEntry;
  readonly label: string;
  readonly models: ReadonlyArray<AppModelOption>;
  readonly serverModels: ReadonlyArray<ServerProviderModel>;
}

type OrchestrationPickerGroup = ProviderPoolGroup | ConcreteInstanceGroup;

function dedupeAppModels(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>,
): ReadonlyArray<AppModelOption> {
  const bySlug = new Map<string, AppModelOption>();
  for (const entry of entries) {
    const options = modelOptionsByInstance.get(entry.instanceId) ?? [];
    for (const option of options) {
      if (entry.driverKind === "antigravity" && option.slug === ANTIGRAVITY_DEFAULT_MODEL) {
        continue;
      }
      const existing = bySlug.get(option.slug);
      if (!existing || (existing.isUnavailable && !option.isUnavailable)) {
        bySlug.set(option.slug, option);
      }
    }
  }
  return [...bySlug.values()].toSorted(
    (left, right) =>
      Number(left.isLegacy ?? false) - Number(right.isLegacy ?? false) ||
      Number(right.isDefault ?? false) - Number(left.isDefault ?? false),
  );
}

function mergeApigotoPoolModels(models: ReadonlyArray<AppModelOption>): {
  readonly models: ReadonlyArray<AppModelOption>;
  readonly keyCountByModel: ReadonlyMap<string, number>;
  readonly maxKeyCount: number;
} {
  const keyCountByModel = new Map<string, number>();
  for (const option of models) {
    const parsed = parseApigotoCompositeModel(option.slug);
    if (parsed !== null) {
      keyCountByModel.set(parsed.modelName, (keyCountByModel.get(parsed.modelName) ?? 0) + 1);
    }
  }
  let maxKeyCount = 0;
  for (const count of keyCountByModel.values()) {
    if (count > maxKeyCount) maxKeyCount = count;
  }
  if (maxKeyCount <= 1) {
    return { models, keyCountByModel, maxKeyCount };
  }
  const seenModels = new Set<string>();
  const merged: Array<AppModelOption> = [];
  for (const option of models) {
    const parsed = parseApigotoCompositeModel(option.slug);
    if (parsed !== null && (keyCountByModel.get(parsed.modelName) ?? 0) > 1) {
      if (seenModels.has(parsed.modelName)) continue;
      seenModels.add(parsed.modelName);
      merged.push({
        ...option,
        name: parsed.modelName,
      });
      continue;
    }
    merged.push(option);
  }
  return { models: merged, keyCountByModel, maxKeyCount };
}

function modelsMatchInProviderPool(groupModelSlug: string, selectedSlug: string): boolean {
  if (groupModelSlug === selectedSlug) return true;
  const parsedGroup = parseApigotoCompositeModel(groupModelSlug);
  const parsedSelected = parseApigotoCompositeModel(selectedSlug);
  return (
    parsedGroup !== null &&
    parsedSelected !== null &&
    parsedGroup.modelName === parsedSelected.modelName
  );
}

function dedupeServerModels(
  entries: ReadonlyArray<ProviderInstanceEntry>,
): ReadonlyArray<ServerProviderModel> {
  const bySlug = new Map<string, ServerProviderModel>();
  for (const entry of entries) {
    for (const model of entry.models) {
      const existing = bySlug.get(model.slug);
      const existingOpts = existing?.capabilities?.optionDescriptors?.length ?? 0;
      const nextOpts = model.capabilities?.optionDescriptors?.length ?? 0;
      if (!existing || nextOpts > existingOpts) {
        bySlug.set(model.slug, model);
      }
    }
  }
  return [...bySlug.values()];
}

function resolveEntryPoolKey(entry: ProviderInstanceEntry): {
  readonly key: string;
  readonly driverKind: ProviderDriverKind;
  readonly providerGroup?: string;
} | null {
  if (usesProviderPoolRoutingForDriver(entry.driverKind)) {
    return { key: `provider:${entry.driverKind}`, driverKind: entry.driverKind };
  }
  if (entry.driverKind === "acpRegistry") {
    const group = resolveAcpRegistryProviderGroup({
      acpRegistryAgentId: entry.acpRegistryAgentId,
      usageLimitsGroupId: entry.snapshot.usageLimits?.group?.id,
      displayName: entry.displayName,
    });
    if (group !== null) {
      return {
        key: `provider:${entry.driverKind}:${group}`,
        driverKind: entry.driverKind,
        providerGroup: group,
      };
    }
  }
  return null;
}

function buildOrchestrationGroups(
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>,
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>,
): ReadonlyArray<OrchestrationPickerGroup> {
  const enabledEntries = instanceEntries.filter((entry) => entry.enabled);
  const sourceEntries = enabledEntries.length > 0 ? enabledEntries : instanceEntries;

  const groups: Array<OrchestrationPickerGroup> = [];
  const poolEntriesByKey = new Map<string, Array<ProviderInstanceEntry>>();
  const orderedOrder: Array<
    | {
        readonly kind: "provider";
        readonly key: string;
        readonly driverKind: ProviderDriverKind;
        readonly providerGroup?: string;
      }
    | { readonly kind: "instance"; readonly entry: ProviderInstanceEntry }
  > = [];

  for (const entry of sourceEntries) {
    const poolSpec = resolveEntryPoolKey(entry);
    if (poolSpec !== null) {
      const existing = poolEntriesByKey.get(poolSpec.key);
      if (existing) {
        existing.push(entry);
      } else {
        poolEntriesByKey.set(poolSpec.key, [entry]);
        orderedOrder.push({ kind: "provider", ...poolSpec });
      }
    } else {
      orderedOrder.push({ kind: "instance", entry });
    }
  }

  for (const item of orderedOrder) {
    if (item.kind === "provider") {
      const instances = poolEntriesByKey.get(item.key) ?? [];
      const first = instances[0];
      if (!first) continue;
      const mergedModels = mergeApigotoPoolModels(
        dedupeAppModels(instances, modelOptionsByInstance),
      );
      groups.push({
        kind: "provider",
        key: item.key,
        driverKind: item.driverKind,
        ...(item.providerGroup ? { providerGroup: item.providerGroup } : {}),
        acpRegistryAgentId: instances.find((entry) => entry.acpRegistryAgentId)?.acpRegistryAgentId,
        acpRegistryIconUrl: instances.find((entry) => entry.acpRegistryIconUrl)?.acpRegistryIconUrl,
        label: formatTeamOrchestrationProviderGroupLabel(item.driverKind, item.providerGroup),
        instances,
        readyCount: instances.filter((entry) => isProviderInstancePickerReady(entry)).length,
        models: mergedModels.models,
        serverModels: dedupeServerModels(instances),
        apigotoKeyCountByModel: mergedModels.keyCountByModel,
        maxApigotoKeyCount: mergedModels.maxKeyCount,
      });
    } else {
      const { entry } = item;
      const models = (modelOptionsByInstance.get(entry.instanceId) ?? []).filter(
        (option) =>
          !(entry.driverKind === "antigravity" && option.slug === ANTIGRAVITY_DEFAULT_MODEL),
      );
      groups.push({
        kind: "instance",
        key: `instance:${entry.instanceId}`,
        entry,
        label: entry.displayName,
        models,
        serverModels: entry.models,
      });
    }
  }

  return groups;
}

function selectionGroupKey(value: TeamOrchestrationModelSelection | null): string | null {
  if (!value) return null;
  if (isTeamOrchestrationProviderModelSelection(value)) {
    return value.providerGroup
      ? `provider:${value.driverKind}:${value.providerGroup}`
      : `provider:${value.driverKind}`;
  }
  return `instance:${value.instanceId}`;
}

export function TeamOrchestrationModelSlot(props: TeamOrchestrationModelSlotProps) {
  const gt = useGT();
  const {
    value,
    fallbackSelection,
    instanceEntries,
    modelOptionsByInstance,
    getModelDisabledReason,
    onChange,
    emptyLabel,
    allowClear = true,
    className,
  } = props;

  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [focusedGroupKey, setFocusedGroupKey] = useState<string | null>(null);

  const driverByInstanceId = new Map<string, string>(
    instanceEntries.map((entry) => [entry.instanceId, entry.driverKind]),
  );
  const providerGroupByInstanceId = new Map<string, string>();
  for (const entry of instanceEntries) {
    const pool = resolveEntryPoolKey(entry);
    if (pool?.providerGroup) {
      providerGroupByInstanceId.set(entry.instanceId, pool.providerGroup);
    }
  }
  const groups = buildOrchestrationGroups(instanceEntries, modelOptionsByInstance);

  const getGroupModelDisabledReason = (
    group: OrchestrationPickerGroup,
    modelSlug: string,
  ): string | null => {
    if (!getModelDisabledReason) return null;
    if (group.kind === "instance") {
      return getModelDisabledReason(group.entry.instanceId, modelSlug);
    }
    const reasons = group.instances.map((entry) =>
      getModelDisabledReason(entry.instanceId, modelSlug),
    );
    return reasons.length > 0 && reasons.every((reason) => reason !== null)
      ? (reasons[0] ?? null)
      : null;
  };

  if (value === null) {
    return (
      <div className={cn("flex items-center gap-1.5", className)}>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={fallbackSelection === null && groups.length === 0}
          onClick={() => {
            if (!fallbackSelection) return;
            const converted = toTeamOrchestrationModelSelection(
              fallbackSelection,
              driverByInstanceId,
              providerGroupByInstanceId,
            );
            if (!isTeamOrchestrationProviderModelSelection(converted)) {
              const blockedReason = getModelDisabledReason?.(converted.instanceId, converted.model);
              if (blockedReason) {
                toastManager.add({ type: "warning", title: blockedReason });
                return;
              }
            }
            onChange({
              ...converted,
              options: [...(converted.options ?? [])],
            });
          }}
        >
          <PlusIcon className="size-3" />
          <span>{emptyLabel ?? gt("继承主会话")}</span>
        </Button>
      </div>
    );
  }

  const isProviderPool = isTeamOrchestrationProviderModelSelection(value);
  const activeGroupKey = selectionGroupKey(value);
  const activeGroup = groups.find((group) => group.key === activeGroupKey) ?? null;
  const effectiveFocusedKey =
    (focusedGroupKey && groups.some((group) => group.key === focusedGroupKey)
      ? focusedGroupKey
      : activeGroup?.key) ??
    groups[0]?.key ??
    null;
  const focusedGroup = groups.find((group) => group.key === effectiveFocusedKey) ?? null;

  const activeDriverKind: ProviderDriverKind = isProviderPool
    ? value.driverKind
    : ((activeGroup?.kind === "instance" ? activeGroup.entry.driverKind : undefined) ??
      instanceEntries.find((entry) => entry.instanceId === value.instanceId)?.driverKind ??
      ("codex" as ProviderDriverKind));

  const activeProviderLabel = isProviderPool
    ? formatTeamOrchestrationProviderGroupLabel(value.driverKind, value.providerGroup)
    : (activeGroup?.label ??
      instanceEntries.find((entry) => entry.instanceId === value.instanceId)?.displayName ??
      value.instanceId);

  const activeModelOption = activeGroup?.models.find((option) =>
    isProviderPool
      ? modelsMatchInProviderPool(option.slug, value.model)
      : option.slug === value.model,
  );
  const activeParsedApigoto = isProviderPool ? parseApigotoCompositeModel(value.model) : null;
  const activeApigotoKeyCount =
    activeGroup?.kind === "provider" && activeParsedApigoto !== null
      ? (activeGroup.apigotoKeyCountByModel.get(activeParsedApigoto.modelName) ?? 0)
      : 0;
  const activeModelLabel =
    activeApigotoKeyCount > 1 && activeParsedApigoto !== null
      ? activeParsedApigoto.modelName
      : activeModelOption
        ? getDisplayModelName(activeModelOption)
        : value.model;

  const activeServerModels: ReadonlyArray<ServerProviderModel> = activeGroup?.serverModels ?? [];
  const activeConcreteEntry =
    activeGroup?.kind === "instance"
      ? activeGroup.entry
      : !isProviderPool
        ? (instanceEntries.find((entry) => entry.instanceId === value.instanceId) ?? null)
        : null;

  const trimmedQuery = search.trim().toLowerCase();
  const visibleModelRows: ReadonlyArray<{
    readonly group: OrchestrationPickerGroup;
    readonly option: AppModelOption;
  }> =
    trimmedQuery.length > 0
      ? groups.flatMap((group) =>
          group.models
            .filter((option) => {
              const haystack = `${group.label} ${option.name} ${option.slug}`.toLowerCase();
              return trimmedQuery.split(/\s+/).every((term) => haystack.includes(term));
            })
            .map((option) => ({ group, option })),
        )
      : (focusedGroup?.models ?? []).map((option) => ({ group: focusedGroup!, option }));

  const handleSelectModel = (group: OrchestrationPickerGroup, modelSlug: string) => {
    const blockedReason = getGroupModelDisabledReason(group, modelSlug);
    if (blockedReason) {
      toastManager.add({ type: "warning", title: blockedReason });
      return;
    }
    const isSameSelection =
      group.kind === "provider"
        ? isProviderPool &&
          value.driverKind === group.driverKind &&
          value.providerGroup === group.providerGroup &&
          modelsMatchInProviderPool(modelSlug, value.model)
        : !isProviderPool &&
          value.instanceId === group.entry.instanceId &&
          value.model === modelSlug;
    const nextOptions = isSameSelection ? [...(value.options ?? [])] : [];
    if (group.kind === "provider") {
      onChange({
        scope: "provider",
        driverKind: group.driverKind,
        ...(group.providerGroup ? { providerGroup: group.providerGroup } : {}),
        model: modelSlug,
        options: nextOptions,
      });
    } else {
      onChange({
        instanceId: group.entry.instanceId,
        model: modelSlug,
        options: nextOptions,
      });
    }
    setOpen(false);
    setSearch("");
  };

  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <Popover
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (nextOpen) {
            setFocusedGroupKey(activeGroup?.key ?? groups[0]?.key ?? null);
          } else {
            setSearch("");
          }
        }}
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              className="inline-flex h-7 max-w-64 items-center gap-1.5 rounded-md border border-border bg-background/80 px-2 text-xs text-foreground transition-colors hover:bg-accent/60 focus-visible:border-ring focus-visible:outline-none"
            />
          }
        >
          <ProviderInstanceIcon
            driverKind={activeDriverKind}
            displayName={activeProviderLabel}
            accentColor={activeConcreteEntry?.accentColor}
            acpRegistryAgentId={
              activeGroup?.kind === "provider"
                ? activeGroup.acpRegistryAgentId
                : activeConcreteEntry?.acpRegistryAgentId
            }
            acpRegistryIconUrl={
              activeGroup?.kind === "provider"
                ? activeGroup.acpRegistryIconUrl
                : activeConcreteEntry?.acpRegistryIconUrl
            }
            showBadge={
              !isProviderPool &&
              activeConcreteEntry !== null &&
              shouldShowInstanceBadge(activeConcreteEntry, instanceEntries)
            }
            size="compact"
            iconClassName="size-3.5"
          />
          <span className="truncate font-medium">{activeProviderLabel}</span>
          <span className="text-muted-foreground">/</span>
          <span className="truncate text-muted-foreground">{activeModelLabel}</span>
          {isProviderPool ? (
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-primary/10 px-1 py-0.5 text-3xs font-medium text-primary">
              <GaugeIcon className="size-2.5" />
              <span>
                {activeGroup?.kind === "provider" && activeGroup.instances.length > 1
                  ? gt("{count}实例", { count: activeGroup.instances.length })
                  : activeApigotoKeyCount > 1
                    ? gt("{count} Keys", { count: activeApigotoKeyCount })
                    : gt("择优")}
              </span>
            </span>
          ) : null}
          <ChevronDownIcon className="ml-auto size-3 shrink-0 text-muted-foreground" />
        </PopoverTrigger>

        <PopoverPopup align="start" padding="none" className="w-lg max-w-full overflow-hidden">
          {/* Search input */}
          <div className="flex items-center gap-2 border-b border-border/80 px-2.5 py-2">
            <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={gt("搜索提供商或模型...")}
              className="w-full bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
            />
            {search.length > 0 ? (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="text-muted-foreground hover:text-foreground"
                aria-label={gt("清空搜索")}
              >
                <XIcon className="size-3" />
              </button>
            ) : null}
          </div>

          {/* Two-column body */}
          <div className="flex divide-x divide-border/70">
            {/* Left rail: Provider pools + concrete Antigravity/ACP instances */}
            <div className="max-h-72 w-44 shrink-0 space-y-0.5 overflow-y-auto p-1.5">
              {groups.map((group) => {
                const isSelectedGroup = group.key === effectiveFocusedKey && trimmedQuery === "";
                const sampleModel = group.models[0]?.slug ?? "";
                const groupBlockedReason =
                  group.kind === "instance" && sampleModel
                    ? getGroupModelDisabledReason(group, sampleModel)
                    : null;
                return (
                  <button
                    key={group.key}
                    type="button"
                    onClick={() => {
                      setFocusedGroupKey(group.key);
                      setSearch("");
                    }}
                    className={cn(
                      "flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                      isSelectedGroup
                        ? "bg-accent text-accent-foreground font-medium"
                        : "text-foreground/85 hover:bg-accent/50",
                      groupBlockedReason !== null && "opacity-55",
                    )}
                  >
                    <ProviderInstanceIcon
                      driverKind={
                        group.kind === "provider" ? group.driverKind : group.entry.driverKind
                      }
                      displayName={group.label}
                      accentColor={group.kind === "instance" ? group.entry.accentColor : undefined}
                      acpRegistryAgentId={
                        group.kind === "provider"
                          ? group.acpRegistryAgentId
                          : group.entry.acpRegistryAgentId
                      }
                      acpRegistryIconUrl={
                        group.kind === "provider"
                          ? group.acpRegistryIconUrl
                          : group.entry.acpRegistryIconUrl
                      }
                      showBadge={
                        group.kind === "instance" &&
                        shouldShowInstanceBadge(group.entry, instanceEntries)
                      }
                      size="compact"
                      iconClassName="size-3.5"
                    />
                    <span className="min-w-0 flex-1 truncate">{group.label}</span>
                    {groupBlockedReason !== null ? (
                      <LockIcon className="size-3 shrink-0 text-muted-foreground" />
                    ) : group.kind === "provider" ? (
                      <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-3xs text-muted-foreground">
                        {group.instances.length > 1
                          ? gt("{count}实例", { count: group.instances.length })
                          : group.maxApigotoKeyCount > 1
                            ? gt("{count} Keys", { count: group.maxApigotoKeyCount })
                            : gt("自动")}
                      </span>
                    ) : (
                      <span className="shrink-0 rounded bg-muted/70 px-1 py-0.5 text-3xs text-muted-foreground">
                        {gt("实例")}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Right panel: Models */}
            <div className="flex max-h-72 min-w-0 flex-1 flex-col overflow-hidden">
              {trimmedQuery === "" && focusedGroup ? (
                <div className="border-b border-border/60 bg-muted/25 px-2.5 py-1.5 text-2xs text-muted-foreground">
                  {focusedGroup.kind === "provider"
                    ? focusedGroup.instances.length === 1 && focusedGroup.maxApigotoKeyCount > 1
                      ? gt("提供商池 · 派遣前按最新缓存用量在 {count} 个可用 Key 中择优", {
                          count: focusedGroup.maxApigotoKeyCount,
                        })
                      : gt(
                          "提供商池 · 派遣前按最新缓存用量（5h/周/月）在 {count} 个可用实例中择优",
                          {
                            count:
                              focusedGroup.readyCount > 0
                                ? focusedGroup.readyCount
                                : focusedGroup.instances.length,
                          },
                        )
                    : gt("指定实例 · 严格绑定「{name}」，不跨实例调度", {
                        name: focusedGroup.label,
                      })}
                </div>
              ) : null}

              <div className="flex-1 space-y-0.5 overflow-y-auto p-1.5">
                {visibleModelRows.length === 0 ? (
                  <div className="px-2 py-6 text-center text-xs text-muted-foreground">
                    {gt("暂无可选模型")}
                  </div>
                ) : (
                  visibleModelRows.map(({ group, option }) => {
                    const disabledReason = getGroupModelDisabledReason(group, option.slug);
                    const isChecked =
                      group.kind === "provider"
                        ? isProviderPool &&
                          value.driverKind === group.driverKind &&
                          value.providerGroup === group.providerGroup &&
                          modelsMatchInProviderPool(option.slug, value.model)
                        : !isProviderPool &&
                          value.instanceId === group.entry.instanceId &&
                          value.model === option.slug;
                    const displayName = getDisplayModelName(option);
                    const parsedRowApigoto =
                      group.kind === "provider" ? parseApigotoCompositeModel(option.slug) : null;
                    const rowApigotoKeyCount =
                      group.kind === "provider" && parsedRowApigoto !== null
                        ? (group.apigotoKeyCountByModel.get(parsedRowApigoto.modelName) ?? 0)
                        : 0;
                    return (
                      <button
                        key={`${group.key}:${option.slug}`}
                        type="button"
                        onClick={() => handleSelectModel(group, option.slug)}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                          isChecked
                            ? "bg-primary/15 text-foreground font-medium"
                            : "text-foreground/90 hover:bg-accent/60",
                          disabledReason !== null && "cursor-not-allowed opacity-50",
                        )}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate">{displayName}</span>
                            {rowApigotoKeyCount > 1 ? (
                              <span className="shrink-0 rounded bg-primary/10 px-1 py-0.5 text-3xs font-medium text-primary">
                                {gt("{count} Keys · 自动择优", { count: rowApigotoKeyCount })}
                              </span>
                            ) : null}
                          </span>
                          {trimmedQuery.length > 0 ? (
                            <span className="block truncate text-3xs text-muted-foreground">
                              {group.label} ·{" "}
                              {rowApigotoKeyCount > 1 && parsedRowApigoto !== null
                                ? parsedRowApigoto.modelName
                                : option.slug}
                            </span>
                          ) : rowApigotoKeyCount <= 1 &&
                            displayName.toLowerCase() !== option.slug.toLowerCase() ? (
                            <span className="block truncate text-3xs text-muted-foreground">
                              {option.slug}
                            </span>
                          ) : null}
                        </span>
                        {disabledReason !== null ? (
                          <LockIcon className="size-3 shrink-0 text-muted-foreground" />
                        ) : isChecked ? (
                          <CheckIcon className="size-3.5 shrink-0 text-primary" />
                        ) : null}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </PopoverPopup>
      </Popover>

      {activeServerModels.length > 0 ? (
        <TraitsPicker
          provider={activeDriverKind}
          models={activeServerModels}
          model={
            activeServerModels.some((entry) => entry.slug === value.model)
              ? value.model
              : (activeModelOption?.slug ?? value.model)
          }
          modelOptions={value.options ?? []}
          allowPromptInjectedEffort={false}
          triggerClassName="h-7 rounded-md border border-border bg-background/80 px-2 text-xs"
          onModelOptionsChange={(options) =>
            onChange({
              ...value,
              options: options ?? [],
            })
          }
        />
      ) : null}

      {allowClear ? (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt("清除模型绑定")}
          onClick={() => onChange(null)}
        >
          <XIcon className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}
