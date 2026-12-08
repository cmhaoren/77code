import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

export const SkillMatrixScope = Schema.Literals(["universal", "agent_global", "builtin"]);
export type SkillMatrixScope = typeof SkillMatrixScope.Type;

export const SkillMatrixCellStatus = Schema.Literals([
  "declared_runtime",
  "declared_disk",
  "disk_warning",
  "missing",
  "not_applicable",
]);
export type SkillMatrixCellStatus = typeof SkillMatrixCellStatus.Type;

export const SkillMatrixInstance = Schema.Struct({
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  driverGroupKey: Schema.String,
  driverGroupLabel: Schema.String,
  displayName: Schema.String,
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  status: Schema.String,
  readsUniversalPool: Schema.Boolean,
  globalSkillDirs: Schema.Array(Schema.String),
  writableGlobalSkillDir: Schema.optional(Schema.String),
});
export type SkillMatrixInstance = typeof SkillMatrixInstance.Type;

export const SkillDiskLocation = Schema.Struct({
  path: Schema.String,
  sourceDir: Schema.String,
  layer: Schema.Literals(["universal", "provider_global", "instance_manifest"]),
  ownerLabel: Schema.String,
  isLink: Schema.Boolean,
  linkTarget: Schema.optional(Schema.String),
  contentHash: Schema.optional(Schema.String),
});
export type SkillDiskLocation = typeof SkillDiskLocation.Type;

export const SkillMatrixCell = Schema.Struct({
  status: SkillMatrixCellStatus,
  path: Schema.optional(Schema.String),
  linkTarget: Schema.optional(Schema.String),
  sourceDir: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  isLink: Schema.optional(Schema.Boolean),
  fromSkillsJson: Schema.optional(Schema.Boolean),
  removable: Schema.optional(Schema.Boolean),
  autoFixable: Schema.optional(Schema.Boolean),
});
export type SkillMatrixCell = typeof SkillMatrixCell.Type;

export const SkillMatrixEntry = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  scope: SkillMatrixScope,
  ownerGroupLabels: Schema.Array(Schema.String),
  canonicalPath: Schema.optional(Schema.String),
  coveredEnabledCount: NonNegativeInt,
  expectedEnabledCount: NonNegativeInt,
  cells: Schema.Record(Schema.String, SkillMatrixCell),
  locations: Schema.Array(SkillDiskLocation).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  hasDuplicateCopies: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  hasContentConflict: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type SkillMatrixEntry = typeof SkillMatrixEntry.Type;

export const SkillMatrixDiagnostic = Schema.Struct({
  severity: Schema.Literals(["warning", "info"]),
  code: Schema.String,
  message: Schema.String,
  detail: Schema.optional(Schema.String),
});
export type SkillMatrixDiagnostic = typeof SkillMatrixDiagnostic.Type;

export const ServerGetSkillsOverviewInput = Schema.Struct({
  cwd: Schema.optional(TrimmedNonEmptyString),
});
export type ServerGetSkillsOverviewInput = typeof ServerGetSkillsOverviewInput.Type;

export const ServerGetSkillsOverviewResult = Schema.Struct({
  checkedAt: IsoDateTime,
  universalPoolDir: Schema.String,
  instances: Schema.Array(SkillMatrixInstance),
  skills: Schema.Array(SkillMatrixEntry),
  diagnostics: Schema.Array(SkillMatrixDiagnostic),
});
export type ServerGetSkillsOverviewResult = typeof ServerGetSkillsOverviewResult.Type;

const SkillManageMode = Schema.Literals(["link", "copy"]);

export const ServerManageSkillsInput = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("mount_to_instance"),
    skillName: TrimmedNonEmptyString,
    sourcePath: Schema.optional(TrimmedNonEmptyString),
    targetInstanceId: ProviderInstanceId,
    mode: Schema.optional(SkillManageMode),
  }),
  Schema.Struct({
    action: Schema.Literal("unmount_from_instance"),
    skillName: TrimmedNonEmptyString,
    targetInstanceId: ProviderInstanceId,
  }),
  Schema.Struct({
    action: Schema.Literal("fix_instance_warning"),
    skillName: TrimmedNonEmptyString,
    targetInstanceId: ProviderInstanceId,
  }),
  Schema.Struct({
    action: Schema.Literal("link_universal_pool"),
    targetInstanceId: ProviderInstanceId,
  }),
  Schema.Struct({
    action: Schema.Literal("sync_instances"),
    sourceInstanceId: Schema.optional(ProviderInstanceId),
    targetInstanceIds: Schema.Array(ProviderInstanceId),
    skillNames: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    mode: Schema.optional(SkillManageMode),
  }),
  Schema.Struct({
    action: Schema.Literal("promote_to_universal"),
    skillName: TrimmedNonEmptyString,
    sourcePath: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal("demote_to_provider"),
    skillName: TrimmedNonEmptyString,
    targetInstanceId: ProviderInstanceId,
  }),
  Schema.Struct({
    action: Schema.Literal("import_skill"),
    sourceDirPath: TrimmedNonEmptyString,
    targetScope: Schema.Literals(["universal", "provider_global", "instance"]),
    targetInstanceIds: Schema.optional(Schema.Array(ProviderInstanceId)),
    mode: SkillManageMode,
    mountToNonUniversalEnabled: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    action: Schema.Literal("dedupe_skill"),
    skillName: TrimmedNonEmptyString,
    preferSourcePath: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    action: Schema.Literal("dedupe_all"),
  }),
  Schema.Struct({
    action: Schema.Literal("backup_skill"),
    skillName: TrimmedNonEmptyString,
    targetPath: Schema.optional(TrimmedNonEmptyString),
  }),
]);
export type ServerManageSkillsInput = typeof ServerManageSkillsInput.Type;

export const ServerManageSkillsResult = Schema.Struct({
  ok: Schema.Boolean,
  summary: Schema.String,
  affectedPaths: Schema.Array(Schema.String),
  skippedConflicts: Schema.Array(Schema.String),
  overview: ServerGetSkillsOverviewResult,
});
export type ServerManageSkillsResult = typeof ServerManageSkillsResult.Type;

export const SkillRiskLevel = Schema.Literals(["low", "medium", "high"]);
export type SkillRiskLevel = typeof SkillRiskLevel.Type;

export const SkillRiskCategory = Schema.Literals([
  "shell_command",
  "script_file",
  "hook",
  "secret_env",
  "network_url",
  "file_write",
]);
export type SkillRiskCategory = typeof SkillRiskCategory.Type;

export const SkillRiskFinding = Schema.Struct({
  category: SkillRiskCategory,
  severity: SkillRiskLevel,
  summary: Schema.String,
  detail: Schema.String,
  filePath: Schema.String,
  line: Schema.optional(NonNegativeInt),
});
export type SkillRiskFinding = typeof SkillRiskFinding.Type;

export const SkillInspectedFile = Schema.Struct({
  relativePath: Schema.String,
  sizeBytes: NonNegativeInt,
  estimatedTokens: NonNegativeInt,
  isBinary: Schema.Boolean,
  truncated: Schema.Boolean,
  language: Schema.optional(Schema.String),
  content: Schema.optional(Schema.String),
});
export type SkillInspectedFile = typeof SkillInspectedFile.Type;

export const ServerInspectSkillInput = Schema.Struct({
  skillName: TrimmedNonEmptyString,
  skillPath: TrimmedNonEmptyString,
});
export type ServerInspectSkillInput = typeof ServerInspectSkillInput.Type;

export const ServerInspectSkillResult = Schema.Struct({
  skillName: Schema.String,
  resolvedDir: Schema.String,
  entryFile: Schema.String,
  entryMarkdown: Schema.String,
  entryEstimatedTokens: NonNegativeInt,
  totalEstimatedTokens: NonNegativeInt,
  totalBytes: NonNegativeInt,
  fileCount: NonNegativeInt,
  scanTruncated: Schema.optional(Schema.Boolean),
  skippedFileCount: Schema.optional(NonNegativeInt),
  riskLevel: SkillRiskLevel,
  riskSummary: Schema.Struct({
    shellCommands: NonNegativeInt,
    scriptFiles: NonNegativeInt,
    hooks: NonNegativeInt,
    secretEnvRefs: NonNegativeInt,
    networkUrls: NonNegativeInt,
    fileWrites: NonNegativeInt,
  }),
  findings: Schema.Array(SkillRiskFinding),
  files: Schema.Array(SkillInspectedFile),
});
export type ServerInspectSkillResult = typeof ServerInspectSkillResult.Type;

export class SkillsOverviewError extends Schema.TaggedError<SkillsOverviewError>()(
  "SkillsOverviewError",
  {
    message: Schema.String,
  },
) {}
