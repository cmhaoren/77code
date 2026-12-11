import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";

export const DebrisSourceKind = Schema.Literals([
  "agenttmp",
  "project-untracked",
  "external-agent",
  "hotspot",
  "custom-folder",
]);
export type DebrisSourceKind = typeof DebrisSourceKind.Type;

export const DebrisConfidence = Schema.Literals(["safe", "suspected", "protected"]);
export type DebrisConfidence = typeof DebrisConfidence.Type;

export const DebrisEntryKind = Schema.Literals(["file", "directory"]);
export type DebrisEntryKind = typeof DebrisEntryKind.Type;

const DebrisRetentionDays = NonNegativeInt.check(Schema.isLessThanOrEqualTo(3650));
const QuarantineRetentionDays = PositiveInt.check(Schema.isLessThanOrEqualTo(3650));

export const DebrisAuditSettings = Schema.Struct({
  /** Empty falls back to the environment's AGENT_TMP_ROOT. */
  agentTmpRoot: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** agenttmp task folders older than this many days are classified as safe to quarantine. */
  agentTmpRetentionDays: DebrisRetentionDays.pipe(Schema.withDecodingDefault(Effect.succeed(7))),
  /** Days before a quarantined entry is marked expired and eligible for expired-only purge. */
  quarantineRetentionDays: QuarantineRetentionDays.pipe(
    Schema.withDecodingDefault(Effect.succeed(7)),
  ),
  /** Shallow scan of Desktop, Downloads, and OS temp folders for high-signal agent artifacts. */
  scanHotspots: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Scan known scratch/temp directories of standalone agents (Antigravity, Hermes, Grok, Claude, Codex, OpenCode). */
  scanExternalAgents: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Additional user-configured directories to scan at shallow depth. */
  extraScanDirectories: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** Absolute paths permanently excluded from scan results. */
  ignoredPaths: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type DebrisAuditSettings = typeof DebrisAuditSettings.Type;

export const DebrisAuditSettingsPatch = Schema.Struct({
  agentTmpRoot: Schema.optionalKey(TrimmedString),
  agentTmpRetentionDays: Schema.optionalKey(DebrisRetentionDays),
  quarantineRetentionDays: Schema.optionalKey(QuarantineRetentionDays),
  scanHotspots: Schema.optionalKey(Schema.Boolean),
  scanExternalAgents: Schema.optionalKey(Schema.Boolean),
  extraScanDirectories: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  ignoredPaths: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type DebrisAuditSettingsPatch = typeof DebrisAuditSettingsPatch.Type;

export const DebrisAuditItem = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  displayName: Schema.String,
  entryKind: DebrisEntryKind,
  source: DebrisSourceKind,
  confidence: DebrisConfidence,
  reason: Schema.String,
  ruleId: Schema.String,
  agentHint: Schema.NullOr(Schema.String),
  projectPath: Schema.NullOr(Schema.String),
  bytes: Schema.NullOr(Schema.Number),
  fileCount: Schema.NullOr(Schema.Number),
  modifiedAt: Schema.NullOr(Schema.String),
  canQuarantine: Schema.Boolean,
  canMoveToAgentTmp: Schema.Boolean,
});
export type DebrisAuditItem = typeof DebrisAuditItem.Type;

export const DebrisAuditReport = Schema.Struct({
  scannedAt: Schema.String,
  agentTmpRoot: Schema.NullOr(Schema.String),
  quarantineRoot: Schema.String,
  items: Schema.Array(DebrisAuditItem),
  counts: Schema.Struct({
    safe: Schema.Number,
    suspected: Schema.Number,
    protected: Schema.Number,
  }),
  totalBytes: Schema.Struct({
    safe: Schema.Number,
    suspected: Schema.Number,
  }),
  truncated: Schema.Boolean,
});
export type DebrisAuditReport = typeof DebrisAuditReport.Type;

export const QuarantineEntry = Schema.Struct({
  id: Schema.String,
  originalPath: Schema.String,
  quarantinedPath: Schema.String,
  displayName: Schema.String,
  entryKind: DebrisEntryKind,
  source: DebrisSourceKind,
  reason: Schema.String,
  bytes: Schema.NullOr(Schema.Number),
  quarantinedAt: Schema.String,
  expiresAt: Schema.String,
});
export type QuarantineEntry = typeof QuarantineEntry.Type;

export const QuarantineListResult = Schema.Struct({
  quarantineRoot: Schema.String,
  entries: Schema.Array(QuarantineEntry),
  totalBytes: Schema.Number,
});
export type QuarantineListResult = typeof QuarantineListResult.Type;

export class DebrisAuditError extends Schema.TaggedError<DebrisAuditError>()("DebrisAuditError", {
  message: Schema.String,
  detail: Schema.optionalKey(Schema.String),
}) {}

export const DebrisScanInput = Schema.Struct({
  projectPaths: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type DebrisScanInput = typeof DebrisScanInput.Type;

export const DebrisPreviewInput = Schema.Struct({
  path: TrimmedNonEmptyString,
});
export type DebrisPreviewInput = typeof DebrisPreviewInput.Type;

export const DebrisPreviewResult = Schema.Struct({
  path: Schema.String,
  entryKind: DebrisEntryKind,
  bytes: Schema.NullOr(Schema.Number),
  textPreview: Schema.NullOr(Schema.String),
  binary: Schema.Boolean,
  children: Schema.Array(Schema.String),
  truncated: Schema.Boolean,
});
export type DebrisPreviewResult = typeof DebrisPreviewResult.Type;

export const DebrisPathFailure = Schema.Struct({
  path: Schema.String,
  reason: Schema.String,
});
export type DebrisPathFailure = typeof DebrisPathFailure.Type;

export const DebrisIdFailure = Schema.Struct({
  id: Schema.String,
  reason: Schema.String,
});
export type DebrisIdFailure = typeof DebrisIdFailure.Type;

export const DebrisQuarantineItemInput = Schema.Struct({
  path: TrimmedNonEmptyString,
  source: Schema.optionalKey(DebrisSourceKind),
  reason: Schema.optionalKey(Schema.String),
});
export type DebrisQuarantineItemInput = typeof DebrisQuarantineItemInput.Type;

export const DebrisQuarantineInput = Schema.Struct({
  items: Schema.Array(DebrisQuarantineItemInput),
});
export type DebrisQuarantineInput = typeof DebrisQuarantineInput.Type;

export const DebrisQuarantineResult = Schema.Struct({
  quarantineRoot: Schema.String,
  quarantined: Schema.Array(QuarantineEntry),
  failed: Schema.Array(DebrisPathFailure),
});
export type DebrisQuarantineResult = typeof DebrisQuarantineResult.Type;

export const DebrisMoveToAgentTmpInput = Schema.Struct({
  paths: Schema.Array(TrimmedNonEmptyString),
  agent: Schema.optionalKey(TrimmedNonEmptyString),
  taskName: Schema.optionalKey(TrimmedNonEmptyString),
});
export type DebrisMoveToAgentTmpInput = typeof DebrisMoveToAgentTmpInput.Type;

export const DebrisMoveToAgentTmpResult = Schema.Struct({
  agentTmpRoot: Schema.String,
  moved: Schema.Array(
    Schema.Struct({
      from: Schema.String,
      to: Schema.String,
    }),
  ),
  failed: Schema.Array(DebrisPathFailure),
});
export type DebrisMoveToAgentTmpResult = typeof DebrisMoveToAgentTmpResult.Type;

export const DebrisRestoreQuarantineInput = Schema.Struct({
  ids: Schema.Array(TrimmedNonEmptyString),
  overwrite: Schema.optionalKey(Schema.Boolean),
});
export type DebrisRestoreQuarantineInput = typeof DebrisRestoreQuarantineInput.Type;

export const DebrisRestoreQuarantineResult = Schema.Struct({
  restored: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      restoredPath: Schema.String,
    }),
  ),
  failed: Schema.Array(DebrisIdFailure),
});
export type DebrisRestoreQuarantineResult = typeof DebrisRestoreQuarantineResult.Type;

export const DebrisPurgeQuarantineInput = Schema.Struct({
  ids: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  expiredOnly: Schema.optionalKey(Schema.Boolean),
});
export type DebrisPurgeQuarantineInput = typeof DebrisPurgeQuarantineInput.Type;

export const DebrisPurgeQuarantineResult = Schema.Struct({
  purgedIds: Schema.Array(Schema.String),
  bytesFreed: Schema.Number,
  failed: Schema.Array(DebrisIdFailure),
});
export type DebrisPurgeQuarantineResult = typeof DebrisPurgeQuarantineResult.Type;
