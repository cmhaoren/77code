import type {
  ServerInspectSkillResult,
  SkillInspectedFile,
  SkillMatrixEntry,
  SkillRiskCategory,
  SkillRiskLevel,
} from "@t3tools/contracts";

import { formatBytes } from "../../lib/formatBytes";
import { resolveSkillSourcePath } from "./skillsMatrix.logic";

export type SkillRiskTone = "success" | "warning" | "destructive";

export type SkillRiskChipKey = keyof ServerInspectSkillResult["riskSummary"];

export interface SkillRiskChipDefinition {
  readonly key: SkillRiskChipKey;
  readonly category: SkillRiskCategory;
}

const RISK_TONES: Record<SkillRiskLevel, SkillRiskTone> = {
  low: "success",
  medium: "warning",
  high: "destructive",
};

/** The six permission counters, in the order the inspector shows them. */
export const SKILL_RISK_CHIPS: ReadonlyArray<SkillRiskChipDefinition> = [
  { key: "shellCommands", category: "shell_command" },
  { key: "scriptFiles", category: "script_file" },
  { key: "hooks", category: "hook" },
  { key: "secretEnvRefs", category: "secret_env" },
  { key: "networkUrls", category: "network_url" },
  { key: "fileWrites", category: "file_write" },
];

export function skillRiskTone(level: SkillRiskLevel): SkillRiskTone {
  return RISK_TONES[level];
}

export function formatTokenCount(value: number): string {
  const rounded = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
}

export function formatSkillSize(bytes: number): string {
  return formatBytes(bytes);
}

export function canInspectLocalSkill(entry: SkillMatrixEntry): boolean {
  return entry.scope !== "builtin" && resolveSkillSourcePath(entry) !== undefined;
}

export function selectDefaultInspectedFile(
  files: ReadonlyArray<SkillInspectedFile>,
): SkillInspectedFile | undefined {
  return files.find((file) => file.relativePath === "SKILL.md") ?? files[0];
}
