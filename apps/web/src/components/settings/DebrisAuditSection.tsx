import type {
  DebrisAuditItem,
  DebrisAuditReport,
  DebrisAuditSettings,
  DebrisAuditSettingsPatch,
  DebrisPreviewResult,
  EnvironmentId,
  QuarantineListResult,
} from "@t3tools/contracts";
import { resolvePastedPath } from "@t3tools/shared/path";
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  ArchiveIcon,
  EyeIcon,
  EyeOffIcon,
  FolderInputIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  ShieldAlertIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { useGT, useMessages } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { formatBytes } from "../../lib/formatBytes";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

type FilterKey =
  | "all"
  | "safe"
  | "suspected"
  | "agenttmp"
  | "project-untracked"
  | "external-agent"
  | "hotspot";

function formatCommandFailure(result: { readonly _tag: "Failure" }): string {
  return String(squashAtomCommandFailure(result as never));
}

export function DebrisAuditSection() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const { connectedEnvironments } = useSettingsScope();
  const scopedSettings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  const supported = connectedEnvironments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.debrisAudit === true,
  );
  if (supported.length === 0) return null;

  if (supported.length > 1) {
    return (
      <SettingsSection
        id="storage-debris-audit"
        title={gt("Workspace debris & quarantine")}
        variant="plain"
      >
        <SettingsScopeNotice
          inline
          target="environment"
          eligibleEnvironmentIds={supported.map((env) => env.environmentId)}
        >
          {gt("Select one machine at a time to scan for stray files and manage 77 quarantine.")}
        </SettingsScopeNotice>
      </SettingsSection>
    );
  }

  const targetEnv = supported[0]!;
  return (
    <SingleEnvironmentDebrisAudit
      key={targetEnv.environmentId}
      environmentId={targetEnv.environmentId}
      environmentLabel={targetEnv.label}
      auditSettings={scopedSettings.debrisAudit}
      nowMs={nowMs}
      onUpdateAudit={(patch) => updateSettings({ debrisAudit: patch })}
      setting={setting}
    />
  );
}

function SingleEnvironmentDebrisAudit({
  environmentId,
  environmentLabel,
  auditSettings,
  nowMs,
  onUpdateAudit,
  setting,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly auditSettings: DebrisAuditSettings;
  readonly nowMs: number;
  readonly onUpdateAudit: (patch: DebrisAuditSettingsPatch) => void;
  readonly setting: ReturnType<typeof useSearchableSetting>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canMutate = useAtomValue(serverEnvironment.debrisQuarantine.permissionAtom(environmentId));
  const quarantineQuery = useAtomValue(
    serverEnvironment.debrisQuarantineQuery({ environmentId, input: {} }),
  );
  const runScan = useAtomCommand(serverEnvironment.debrisScan);
  const runPreview = useAtomCommand(serverEnvironment.debrisPreview);
  const runListQuarantine = useAtomCommand(serverEnvironment.debrisListQuarantine);
  const runQuarantine = useAtomCommand(serverEnvironment.debrisQuarantine);
  const runMoveToAgentTmp = useAtomCommand(serverEnvironment.debrisMoveToAgentTmp);
  const runRestoreQuarantine = useAtomCommand(serverEnvironment.debrisRestoreQuarantine);
  const runPurgeQuarantine = useAtomCommand(serverEnvironment.debrisPurgeQuarantine);

  const [report, setReport] = useState<DebrisAuditReport | null>(null);
  const [quarantineOverride, setQuarantineOverride] = useState<QuarantineListResult | null>(null);
  const quarantine =
    quarantineOverride ?? (quarantineQuery._tag === "Success" ? quarantineQuery.value : null);
  const [scanning, setScanning] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [previewTargetPath, setPreviewTargetPath] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<DebrisPreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [extraDirInput, setExtraDirInput] = useState("");
  const [purgeDialog, setPurgeDialog] = useState<
    | null
    | { readonly mode: "all" }
    | { readonly mode: "expired" }
    | { readonly mode: "single"; readonly id: string; readonly name: string }
  >(null);

  const agentTmpRootDraft = useRef(auditSettings.agentTmpRoot);
  const agentTmpRootEdited = useRef(false);

  const loadQuarantine = async () => {
    const result = await runListQuarantine({ environmentId, input: {} });
    if (result._tag === "Success") {
      setQuarantineOverride(result.value);
    }
  };

  const handleScan = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      const [scanResult, quarantineResult] = await Promise.all([
        runScan({ environmentId, input: {} }),
        runListQuarantine({ environmentId, input: {} }),
      ]);
      if (quarantineResult._tag === "Success") {
        setQuarantineOverride(quarantineResult.value);
      }
      if (scanResult._tag === "Success") {
        setReport(scanResult.value);
        setSelectedIds(new Set());
        setPreviewTargetPath(null);
        setPreviewData(null);
      } else if (!isAtomCommandInterrupted(scanResult)) {
        toastManager.add({
          type: "error",
          title: gt("Scan failed on {label}", { label: environmentLabel }),
          description: formatCommandFailure(scanResult),
        });
      }
    } finally {
      setScanning(false);
    }
  };

  const filteredItems = !report
    ? []
    : report.items.filter((item) => {
        switch (filter) {
          case "all":
            return true;
          case "safe":
            return item.confidence === "safe";
          case "suspected":
            return item.confidence === "suspected";
          case "agenttmp":
            return item.source === "agenttmp";
          case "project-untracked":
            return item.source === "project-untracked";
          case "external-agent":
            return item.source === "external-agent";
          case "hotspot":
            return item.source === "hotspot" || item.source === "custom-folder";
        }
      });

  const selectedItems = !report
    ? []
    : report.items.filter((item) => selectedIds.has(item.id) && item.canQuarantine);

  const selectedBytes = selectedItems.reduce((sum, item) => sum + (item.bytes ?? 0), 0);

  const selectedCollectible = selectedItems.filter((item) => item.canMoveToAgentTmp);

  const toggleItem = (item: DebrisAuditItem) => {
    if (!item.canQuarantine) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  };

  const selectAllSafe = () => {
    if (!report) return;
    setSelectedIds(
      new Set(
        report.items
          .filter((item) => item.confidence === "safe" && item.canQuarantine)
          .map((item) => item.id),
      ),
    );
  };

  const handlePreview = async (item: DebrisAuditItem) => {
    if (previewTargetPath === item.path) {
      setPreviewTargetPath(null);
      setPreviewData(null);
      return;
    }
    setPreviewTargetPath(item.path);
    setPreviewData(null);
    setPreviewLoading(true);
    try {
      const result = await runPreview({ environmentId, input: { path: item.path } });
      if (result._tag === "Success") {
        setPreviewData(result.value);
      } else if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not preview item"),
          description: formatCommandFailure(result),
        });
        setPreviewTargetPath(null);
      }
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleIgnoreItem = (item: DebrisAuditItem) => {
    const nextIgnored = [...new Set([...auditSettings.ignoredPaths, item.path])];
    onUpdateAudit({ ignoredPaths: nextIgnored });
    setSelectedIds((prev) => {
      if (!prev.has(item.id)) return prev;
      const next = new Set(prev);
      next.delete(item.id);
      return next;
    });
    setReport((prev) => {
      if (!prev) return prev;
      const remaining = prev.items.filter((entry) => entry.id !== item.id);
      return recalculateReportSummary(prev, remaining);
    });
  };

  const handleQuarantineSelected = async () => {
    if (mutating || selectedItems.length === 0) return;
    setMutating(true);
    try {
      const result = await runQuarantine({
        environmentId,
        input: {
          items: selectedItems.map((item) => ({
            path: item.path,
            source: item.source,
            reason: item.reason,
          })),
        },
      });
      if (result._tag === "Success") {
        const movedPaths = new Set(result.value.quarantined.map((entry) => entry.originalPath));
        setReport((prev) =>
          prev
            ? recalculateReportSummary(
                prev,
                prev.items.filter((item) => !movedPaths.has(item.path)),
              )
            : prev,
        );
        setSelectedIds(new Set());
        await loadQuarantine();
        if (result.value.quarantined.length > 0) {
          toastManager.add({
            type: "success",
            title: gt("Moved {count} items to 77 quarantine", {
              count: result.value.quarantined.length,
            }),
            description: gt("You can restore them from the quarantine list below."),
          });
        }
        if (result.value.failed.length > 0) {
          toastManager.add({
            type: "error",
            title: gt("Failed to quarantine {count} items", {
              count: result.value.failed.length,
            }),
            description: result.value.failed[0]!.reason,
          });
        }
      } else if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Quarantine failed"),
          description: formatCommandFailure(result),
        });
      }
    } finally {
      setMutating(false);
    }
  };

  const handleMoveToAgentTmp = async () => {
    if (mutating || selectedCollectible.length === 0) return;
    setMutating(true);
    try {
      const result = await runMoveToAgentTmp({
        environmentId,
        input: { paths: selectedCollectible.map((item) => item.path) },
      });
      if (result._tag === "Success") {
        const movedPaths = new Set(result.value.moved.map((entry) => entry.from));
        setReport((prev) =>
          prev
            ? recalculateReportSummary(
                prev,
                prev.items.filter((item) => !movedPaths.has(item.path)),
              )
            : prev,
        );
        setSelectedIds(new Set());
        if (result.value.moved.length > 0) {
          toastManager.add({
            type: "success",
            title: gt("Collected {count} items into agenttmp", {
              count: result.value.moved.length,
            }),
            description: result.value.agentTmpRoot,
          });
        }
        if (result.value.failed.length > 0) {
          toastManager.add({
            type: "error",
            title: gt("Failed to collect {count} items", {
              count: result.value.failed.length,
            }),
            description: result.value.failed[0]!.reason,
          });
        }
      } else if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not collect items to agenttmp"),
          description: formatCommandFailure(result),
        });
      }
    } finally {
      setMutating(false);
    }
  };

  const handleRestore = async (id: string) => {
    if (mutating) return;
    setMutating(true);
    try {
      const result = await runRestoreQuarantine({ environmentId, input: { ids: [id] } });
      if (result._tag === "Success") {
        await loadQuarantine();
        if (result.value.restored.length > 0) {
          toastManager.add({
            type: "success",
            title: gt("Restored item"),
            description: result.value.restored[0]!.restoredPath,
          });
        } else if (result.value.failed.length > 0) {
          toastManager.add({
            type: "error",
            title: gt("Could not restore item"),
            description: result.value.failed[0]!.reason,
          });
        }
      } else if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Restore failed"),
          description: formatCommandFailure(result),
        });
      }
    } finally {
      setMutating(false);
    }
  };

  const handleConfirmPurge = async () => {
    if (mutating || !purgeDialog) return;
    const action = purgeDialog;
    setPurgeDialog(null);
    setMutating(true);
    try {
      const input =
        action.mode === "single"
          ? { ids: [action.id] }
          : action.mode === "expired"
            ? { expiredOnly: true }
            : {};
      const result = await runPurgeQuarantine({ environmentId, input });
      if (result._tag === "Success") {
        await loadQuarantine();
        toastManager.add({
          type: "success",
          title: gt("Permanently deleted {count} quarantined items", {
            count: result.value.purgedIds.length,
          }),
          description: gt("{bytes} freed.", { bytes: formatBytes(result.value.bytesFreed) }),
        });
      } else if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Purge failed"),
          description: formatCommandFailure(result),
        });
      }
    } finally {
      setMutating(false);
    }
  };

  const handleAddExtraDir = () => {
    const trimmed = extraDirInput.trim();
    if (!trimmed) return;
    const next = [...new Set([...auditSettings.extraScanDirectories, trimmed])];
    onUpdateAudit({ extraScanDirectories: next });
    setExtraDirInput("");
  };

  const sourceLabel = (source: DebrisAuditItem["source"]) => {
    switch (source) {
      case "agenttmp":
        return gt("agenttmp");
      case "project-untracked":
        return gt("Project untracked");
      case "external-agent":
        return gt("External agent");
      case "hotspot":
        return gt("System hotspot");
      case "custom-folder":
        return gt("Custom folder");
    }
  };

  const expiredCount = !quarantine
    ? 0
    : quarantine.entries.filter((entry) => Date.parse(entry.expiresAt) <= nowMs).length;

  const quarantineSummary = quarantine
    ? quarantine.entries.length === 0
      ? gt("Empty")
      : gt("{count} items · {bytes}", {
          count: quarantine.entries.length,
          bytes: formatBytes(quarantine.totalBytes),
        })
    : null;

  return (
    <SettingsSection
      id="storage-debris-audit"
      title={gt("Workspace debris & quarantine")}
      variant="plain"
    >
      <SettingsGroup>
        <SettingsRow
          {...setting("storage-debris-audit")}
          title={gt("Scan for non-deliverable agent files")}
          description={
            report
              ? gt(
                  "Last scan {when}: {safe} safe ({safeBytes}), {suspected} suspected ({suspectedBytes}).",
                  {
                    when: formatRelativeTimeLabel(report.scannedAt, nowMs, messages),
                    safe: report.counts.safe,
                    safeBytes: formatBytes(report.totalBytes.safe),
                    suspected: report.counts.suspected,
                    suspectedBytes: formatBytes(report.totalBytes.suspected),
                  },
                )
              : gt(
                  "Find stray scratch files, logs, captures, and expired agenttmp bundles across projects, standalone agents, and system folders.",
                )
          }
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={scanning || mutating}
              onClick={() => void handleScan()}
            >
              <SearchIcon className="size-3.5" />
              {scanning ? gt("Scanning…") : gt("Scan now")}
            </Button>
          }
        />

        {report && (
          <div className="space-y-3 px-3 py-3 sm:px-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ["all", gt("All ({count})", { count: report.items.length })],
                    ["safe", gt("Safe ({count})", { count: report.counts.safe })],
                    ["suspected", gt("Suspected ({count})", { count: report.counts.suspected })],
                    ["agenttmp", gt("agenttmp")],
                    ["project-untracked", gt("Projects")],
                    ["external-agent", gt("External agents")],
                    ["hotspot", gt("Hotspots")],
                  ] as const
                ).map(([key, label]) => (
                  <Button
                    key={key}
                    size="xs"
                    variant={filter === key ? "secondary" : "ghost"}
                    onClick={() => setFilter(key)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={report.counts.safe === 0 || mutating}
                  onClick={selectAllSafe}
                >
                  {gt("Select safe ({count})", { count: report.counts.safe })}
                </Button>
                {selectedIds.size > 0 && (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={mutating}
                    onClick={() => setSelectedIds(new Set())}
                  >
                    {gt("Clear")}
                  </Button>
                )}
              </div>
            </div>

            {selectedItems.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-muted/40 px-3 py-2">
                <span className="text-xs text-foreground">
                  {gt("{count} selected ({bytes})", {
                    count: selectedItems.length,
                    bytes: formatBytes(selectedBytes),
                  })}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {selectedCollectible.length > 0 && report.agentTmpRoot !== null && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={mutating || !canMutate}
                      onClick={() => void handleMoveToAgentTmp()}
                    >
                      <FolderInputIcon className="size-3.5" />
                      {gt("Collect to agenttmp ({count})", { count: selectedCollectible.length })}
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="default"
                    disabled={mutating || !canMutate}
                    onClick={() => void handleQuarantineSelected()}
                  >
                    <ArchiveIcon className="size-3.5" />
                    {gt("Move to 77 quarantine ({count})", { count: selectedItems.length })}
                  </Button>
                </div>
              </div>
            )}

            {filteredItems.length === 0 ? (
              <p className="py-2 text-xs text-muted-foreground">
                {report.items.length === 0
                  ? gt("No stray or removable agent files were found.")
                  : gt("No items match this filter.")}
              </p>
            ) : (
              <div className="max-h-96 space-y-1.5 overflow-y-auto pr-1">
                {filteredItems.map((item) => {
                  const checked = selectedIds.has(item.id);
                  const isPreviewing = previewTargetPath === item.path;
                  return (
                    <div
                      key={item.id}
                      className="rounded-md border border-border/60 bg-background/60 px-3 py-2"
                    >
                      <div className="flex items-start gap-2.5">
                        <div className="pt-0.5">
                          <Checkbox
                            aria-label={item.displayName}
                            checked={checked}
                            disabled={!item.canQuarantine || mutating}
                            onCheckedChange={() => toggleItem(item)}
                          />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-medium text-foreground wrap-anywhere select-text">
                              {item.displayName}
                            </span>
                            <Badge
                              size="sm"
                              variant={
                                item.confidence === "safe"
                                  ? "success"
                                  : item.confidence === "suspected"
                                    ? "warning"
                                    : "error"
                              }
                            >
                              {item.confidence === "safe"
                                ? gt("Safe")
                                : item.confidence === "suspected"
                                  ? gt("Suspected")
                                  : gt("Protected")}
                            </Badge>
                            <Badge size="sm" variant="outline">
                              {sourceLabel(item.source)}
                            </Badge>
                            {item.agentHint && (
                              <Badge size="sm" variant="secondary">
                                {item.agentHint}
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">{item.reason}</p>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs text-muted-foreground">
                            <code className="wrap-anywhere select-text text-foreground/75">
                              {item.path}
                            </code>
                            {item.bytes !== null && <span>{formatBytes(item.bytes)}</span>}
                            {item.fileCount !== null && item.entryKind === "directory" && (
                              <span>{gt("{count} files", { count: item.fileCount })}</span>
                            )}
                            {item.modifiedAt && (
                              <span>
                                {formatRelativeTimeLabel(item.modifiedAt, nowMs, messages)}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            size="xs"
                            variant="ghost"
                            aria-label={gt("Preview")}
                            onClick={() => void handlePreview(item)}
                          >
                            <EyeIcon className="size-3.5" />
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            aria-label={gt("Ignore permanently")}
                            disabled={mutating}
                            onClick={() => handleIgnoreItem(item)}
                          >
                            <EyeOffIcon className="size-3.5" />
                          </Button>
                        </div>
                      </div>
                      {isPreviewing && (
                        <div className="mt-2 rounded border border-border/60 bg-muted/40 p-2 text-xs">
                          {previewLoading ? (
                            <span className="text-muted-foreground">{gt("Loading preview…")}</span>
                          ) : previewData ? (
                            previewData.entryKind === "directory" ? (
                              <div className="space-y-1">
                                <div className="font-medium text-foreground/80">
                                  {gt("Directory contents")}
                                </div>
                                {previewData.children.length === 0 ? (
                                  <span className="text-muted-foreground">
                                    {gt("Empty directory")}
                                  </span>
                                ) : (
                                  <ul className="max-h-40 space-y-0.5 overflow-y-auto font-mono text-2xs text-muted-foreground">
                                    {previewData.children.map((child) => (
                                      <li key={child}>{child}</li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            ) : previewData.binary ? (
                              <span className="text-muted-foreground">
                                {gt("Binary file ({bytes})", {
                                  bytes: formatBytes(previewData.bytes ?? 0),
                                })}
                              </span>
                            ) : (
                              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-2xs text-foreground/85">
                                {previewData.textPreview ?? ""}
                              </pre>
                            )
                          ) : null}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {report.truncated && (
              <p className="text-xs text-muted-foreground">
                {gt("Results capped at 500 items. Clean or ignore items and scan again.")}
              </p>
            )}
          </div>
        )}
      </SettingsGroup>

      <FoldedSettingsSection
        id="storage-debris-quarantine"
        title={gt("77 quarantine")}
        headerPlacement="inside"
        summary={quarantineSummary}
        control={
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="ghost"
              disabled={mutating}
              onClick={() => void loadQuarantine()}
            >
              <RefreshCwIcon className="size-3.5" />
            </Button>
            {expiredCount > 0 && (
              <Button
                size="xs"
                variant="outline"
                disabled={mutating || !canMutate}
                onClick={() => setPurgeDialog({ mode: "expired" })}
              >
                {gt("Purge expired ({count})", { count: expiredCount })}
              </Button>
            )}
            {quarantine && quarantine.entries.length > 0 && (
              <Button
                size="xs"
                variant="outline"
                disabled={mutating || !canMutate}
                onClick={() => setPurgeDialog({ mode: "all" })}
              >
                <Trash2Icon className="size-3.5" />
                {gt("Empty")}
              </Button>
            )}
          </div>
        }
      >
        {quarantine && (
          <div className="px-3 py-2 text-xs text-muted-foreground sm:px-4">
            {gt("Quarantine folder:")}{" "}
            <code className="wrap-anywhere select-text text-foreground/80">
              {quarantine.quarantineRoot}
            </code>
          </div>
        )}
        {!quarantine || quarantine.entries.length === 0 ? (
          <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
            {gt("Quarantine is empty. Items moved here can be restored to their original paths.")}
          </p>
        ) : (
          quarantine.entries.map((entry) => {
            const isExpired = Date.parse(entry.expiresAt) <= nowMs;
            return (
              <SettingsRow
                key={entry.id}
                title={
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="wrap-anywhere select-text">{entry.displayName}</span>
                    {isExpired && (
                      <Badge size="sm" variant="warning">
                        {gt("Expired")}
                      </Badge>
                    )}
                  </span>
                }
                description={
                  <span className="block space-y-1 text-xs">
                    <span className="block text-muted-foreground">{entry.reason}</span>
                    <code className="block wrap-anywhere select-text text-foreground/75">
                      {entry.originalPath}
                    </code>
                    <span className="block text-2xs text-muted-foreground">
                      {[
                        entry.bytes !== null ? formatBytes(entry.bytes) : null,
                        gt("Quarantined {when}", {
                          when: formatRelativeTimeLabel(entry.quarantinedAt, nowMs, messages),
                        }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                }
                control={
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={mutating || !canMutate}
                      onClick={() => void handleRestore(entry.id)}
                    >
                      <RotateCcwIcon className="size-3.5" />
                      {gt("Restore")}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={mutating || !canMutate}
                      aria-label={gt("Delete permanently")}
                      onClick={() =>
                        setPurgeDialog({
                          mode: "single",
                          id: entry.id,
                          name: entry.displayName,
                        })
                      }
                    >
                      <Trash2Icon className="size-3.5" />
                    </Button>
                  </div>
                }
              />
            );
          })
        )}
      </FoldedSettingsSection>

      <FoldedSettingsSection
        id="storage-debris-rules"
        title={gt("Scan scope & rules")}
        headerPlacement="inside"
        summary={
          auditSettings.agentTmpRoot
            ? auditSettings.agentTmpRoot
            : gt("Using AGENT_TMP_ROOT environment variable")
        }
      >
        <SettingsRow
          title={gt("agenttmp root folder")}
          description={gt(
            "Override AGENT_TMP_ROOT for this machine. Leave empty to use the AGENT_TMP_ROOT environment variable.",
          )}
          serverScoped
          control={
            <Input
              key={`${environmentId}:${auditSettings.agentTmpRoot}`}
              aria-label={gt("agenttmp root folder")}
              autoCapitalize="none"
              spellCheck={false}
              placeholder={gt("AGENT_TMP_ROOT env")}
              defaultValue={auditSettings.agentTmpRoot}
              onFocus={(event) => {
                agentTmpRootDraft.current = event.target.value;
              }}
              onChange={(event) => {
                agentTmpRootEdited.current = true;
                agentTmpRootDraft.current = resolvePastedPath(
                  agentTmpRootDraft.current,
                  event.target.value,
                );
                event.target.value = agentTmpRootDraft.current;
              }}
              onBlur={(event) => {
                const value = event.target.value.trim();
                if (agentTmpRootEdited.current && value !== auditSettings.agentTmpRoot) {
                  onUpdateAudit({ agentTmpRoot: value });
                }
                agentTmpRootEdited.current = false;
              }}
            />
          }
        />
        <SettingsRow
          title={gt("agenttmp safe age")}
          description={gt(
            "Task bundles inside agenttmp older than this many days are marked safe to quarantine.",
          )}
          serverScoped
          control={
            <NumberField
              value={auditSettings.agentTmpRetentionDays}
              min={0}
              max={3650}
              step={1}
              size="sm"
              className="w-auto"
              onValueCommitted={(next) => {
                if (next !== null) {
                  onUpdateAudit({
                    agentTmpRetentionDays: Math.max(0, Math.min(3650, Math.round(next))),
                  });
                }
              }}
            >
              <NumberFieldGroup>
                <NumberFieldDecrement aria-label={gt("Decrease agenttmp safe age")} />
                <NumberFieldInput
                  aria-label={gt("agenttmp safe age in days")}
                  size={4}
                  className="w-auto grow-0 text-right"
                />
                <span aria-hidden="true" className="self-center pr-2 text-xs">
                  {gt("days")}
                </span>
                <NumberFieldIncrement aria-label={gt("Increase agenttmp safe age")} />
              </NumberFieldGroup>
            </NumberField>
          }
        />
        <SettingsRow
          title={gt("Quarantine retention")}
          description={gt("Days before quarantined items are marked expired.")}
          serverScoped
          control={
            <NumberField
              value={auditSettings.quarantineRetentionDays}
              min={1}
              max={3650}
              step={1}
              size="sm"
              className="w-auto"
              onValueCommitted={(next) => {
                if (next !== null) {
                  onUpdateAudit({
                    quarantineRetentionDays: Math.max(1, Math.min(3650, Math.round(next))),
                  });
                }
              }}
            >
              <NumberFieldGroup>
                <NumberFieldDecrement aria-label={gt("Decrease quarantine retention")} />
                <NumberFieldInput
                  aria-label={gt("Quarantine retention in days")}
                  size={4}
                  className="w-auto grow-0 text-right"
                />
                <span aria-hidden="true" className="self-center pr-2 text-xs">
                  {gt("days")}
                </span>
                <NumberFieldIncrement aria-label={gt("Increase quarantine retention")} />
              </NumberFieldGroup>
            </NumberField>
          }
        />
        <SettingsRow
          title={gt("Scan external agent folders")}
          description={gt(
            "Check scratch and temp directories of standalone agents such as Antigravity, Hermes, Grok, Claude, Codex, and OpenCode.",
          )}
          serverScoped
          control={
            <Switch
              aria-label={gt("Scan external agent folders")}
              checked={auditSettings.scanExternalAgents}
              onCheckedChange={(scanExternalAgents) => onUpdateAudit({ scanExternalAgents })}
            />
          }
        />
        <SettingsRow
          title={gt("Scan system hotspots")}
          description={gt(
            "Shallow scan of Desktop, Downloads, and Temp for high-signal agent logs, captures, and debug scripts.",
          )}
          serverScoped
          control={
            <Switch
              aria-label={gt("Scan system hotspots")}
              checked={auditSettings.scanHotspots}
              onCheckedChange={(scanHotspots) => onUpdateAudit({ scanHotspots })}
            />
          }
        />
        <SettingsRow
          title={gt("Extra scan folders")}
          description={gt("Additional directories to check for stray temporary artifacts.")}
          serverScoped
          control={
            <div className="flex items-center gap-1.5">
              <Input
                aria-label={gt("Add scan folder")}
                autoCapitalize="none"
                spellCheck={false}
                placeholder={gt("D:\\scratch or ~/tmp")}
                value={extraDirInput}
                onChange={(event) =>
                  setExtraDirInput(resolvePastedPath(extraDirInput, event.target.value))
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    handleAddExtraDir();
                  }
                }}
              />
              <Button size="sm" variant="outline" onClick={handleAddExtraDir}>
                <PlusIcon className="size-3.5" />
              </Button>
            </div>
          }
        />
        {auditSettings.extraScanDirectories.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3 py-2 sm:px-4">
            {auditSettings.extraScanDirectories.map((dir) => (
              <Badge key={dir} variant="secondary">
                <code className="text-2xs">{dir}</code>
                <button
                  type="button"
                  aria-label={gt("Remove {dir}", { dir })}
                  onClick={() =>
                    onUpdateAudit({
                      extraScanDirectories: auditSettings.extraScanDirectories.filter(
                        (entry) => entry !== dir,
                      ),
                    })
                  }
                >
                  <XIcon className="size-3" />
                </button>
              </Badge>
            ))}
          </div>
        )}
        {auditSettings.ignoredPaths.length > 0 && (
          <div className="space-y-1.5 px-3 py-2.5 sm:px-4">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground/80">
              <ShieldAlertIcon className="size-3.5 text-muted-foreground" />
              {gt("Ignored paths ({count})", { count: auditSettings.ignoredPaths.length })}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {auditSettings.ignoredPaths.map((ignored) => (
                <Badge key={ignored} variant="outline">
                  <code className="max-w-xs truncate text-2xs">{ignored}</code>
                  <button
                    type="button"
                    aria-label={gt("Unignore {path}", { path: ignored })}
                    onClick={() =>
                      onUpdateAudit({
                        ignoredPaths: auditSettings.ignoredPaths.filter(
                          (entry) => entry !== ignored,
                        ),
                      })
                    }
                  >
                    <XIcon className="size-3" />
                  </button>
                </Badge>
              ))}
            </div>
          </div>
        )}
      </FoldedSettingsSection>

      <AlertDialog
        open={purgeDialog !== null}
        onOpenChange={(open) => {
          if (!open) setPurgeDialog(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {purgeDialog?.mode === "single"
                ? gt("Delete quarantined item permanently?")
                : purgeDialog?.mode === "expired"
                  ? gt("Purge expired quarantine items?")
                  : gt("Empty 77 quarantine permanently?")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {purgeDialog?.mode === "single"
                ? gt(
                    '"{name}" will be permanently deleted from disk and can no longer be restored.',
                    { name: purgeDialog.name },
                  )
                : purgeDialog?.mode === "expired"
                  ? gt(
                      "{count} expired items in quarantine will be permanently deleted from disk.",
                      { count: expiredCount },
                    )
                  : gt(
                      "All {count} items ({bytes}) in quarantine will be permanently deleted from disk.",
                      {
                        count: quarantine?.entries.length ?? 0,
                        bytes: formatBytes(quarantine?.totalBytes ?? 0),
                      },
                    )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline">{gt("Cancel")}</Button>} />
            <Button variant="destructive" onClick={() => void handleConfirmPurge()}>
              {gt("Delete permanently")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}

function recalculateReportSummary(
  report: DebrisAuditReport,
  items: ReadonlyArray<DebrisAuditItem>,
): DebrisAuditReport {
  const counts = { safe: 0, suspected: 0, protected: 0 };
  const totalBytes = { safe: 0, suspected: 0 };
  for (const item of items) {
    counts[item.confidence] += 1;
    if (item.confidence === "safe") totalBytes.safe += item.bytes ?? 0;
    if (item.confidence === "suspected") totalBytes.suspected += item.bytes ?? 0;
  }
  return { ...report, items, counts, totalBytes };
}
