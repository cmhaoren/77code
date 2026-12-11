import type { DebrisConfidence, DebrisEntryKind, DebrisSourceKind } from "@t3tools/contracts";

export interface DebrisRuleMatch {
  readonly confidence: Exclude<DebrisConfidence, "protected">;
  readonly ruleId: string;
  readonly reason: string;
  readonly agentHint: string | null;
}

export interface AgentTmpSubdir {
  readonly dir: "screenshots" | "recordings" | "traces" | "logs" | "scripts" | "misc";
}

/** Standard build / dependency / VCS directories that are never treated as stray agent debris. */
export const STANDARD_SKIPPED_DIRECTORY_NAMES = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".pnpm-store",
  ".venv",
  "venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  "target",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".turbo",
  ".vite",
  ".vite-plus",
  ".cache",
  ".gradle",
  "Pods",
  "DerivedData",
  ".t3",
]);

/** Project root/config files that must never be flagged as suspected untracked debris. */
const PROTECTED_PROJECT_FILE_NAMES = new Set([
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "tsconfig.json",
  "jsconfig.json",
  "readme.md",
  "license",
  "license.md",
  "changelog.md",
  "contributing.md",
  "agents.md",
  "claude.md",
  "cargo.toml",
  "cargo.lock",
  "pyproject.toml",
  "requirements.txt",
  "go.mod",
  "go.sum",
  "makefile",
  "dockerfile",
  "docker-compose.yml",
  "docker-compose.yaml",
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
  ".npmrc",
  ".nvmrc",
  ".env",
  ".env.local",
  ".env.example",
  "t3.json",
]);

const SAFE_PROJECT_DIR_NAMES = new Set([
  "playwright-report",
  "test-results",
  ".playwright-mcp",
  ".agent-tmp",
  ".agenttmp",
  ".tmp",
  "tmp",
  ".scratch",
  "scratch",
  ".plans",
  "__debug__",
]);

const SAFE_EXTENSION_PATTERNS: ReadonlyArray<{
  readonly suffix: string;
  readonly ruleId: string;
  readonly reason: string;
}> = [
  { suffix: ".log", ruleId: "ext.log", reason: "Log file" },
  { suffix: ".trace", ruleId: "ext.trace", reason: "Execution trace file" },
  { suffix: ".har", ruleId: "ext.har", reason: "HTTP archive capture" },
  { suffix: ".cpuprofile", ruleId: "ext.cpuprofile", reason: "CPU profiler dump" },
  { suffix: ".heapsnapshot", ruleId: "ext.heapsnapshot", reason: "Memory heap snapshot" },
  { suffix: ".dmp", ruleId: "ext.dmp", reason: "Crash dump file" },
  { suffix: ".stackdump", ruleId: "ext.stackdump", reason: "Crash stack dump" },
  { suffix: ".tmp", ruleId: "ext.tmp", reason: "Temporary file" },
  { suffix: ".temp", ruleId: "ext.temp", reason: "Temporary file" },
  { suffix: ".bak", ruleId: "ext.bak", reason: "Backup copy" },
  { suffix: ".orig", ruleId: "ext.orig", reason: "Merge/patch backup file" },
  { suffix: ".rej", ruleId: "ext.rej", reason: "Rejected patch file" },
  { suffix: ".swp", ruleId: "ext.swp", reason: "Editor swap file" },
];

const SAFE_PREFIX_PATTERNS: ReadonlyArray<{
  readonly regex: RegExp;
  readonly ruleId: string;
  readonly reason: string;
}> = [
  {
    regex: /^(?:_?tmp|temp)[-_ .]/i,
    ruleId: "name.tmp-prefix",
    reason: "Temporary prefix naming",
  },
  {
    regex: /^(?:_?debug|scratch|repro|probe|verify)[-_ .]/i,
    ruleId: "name.debug-prefix",
    reason: "Debug/verification scratch naming",
  },
  {
    regex: /^(?:npm-debug|pnpm-debug|yarn-error)\.log/i,
    ruleId: "name.pkg-debug-log",
    reason: "Package manager debug log",
  },
  {
    regex: /^(?:screenshot|capture|page|recording)[-_ .].+\.(?:png|jpe?g|webp|webm|mp4|gif)$/i,
    ruleId: "name.capture-media",
    reason: "Captured screenshot or recording",
  },
  {
    regex: /^trace[-_ .]?.*\.(?:zip|json)$/i,
    ruleId: "name.trace-archive",
    reason: "Trace archive",
  },
];

const SUSPECTED_COPY_DIR_PATTERN = /(?:[-_](?:bak|backup|old|copy|tmp|temp|debug))$/i;

const SUSPECTED_PROJECT_EXTENSIONS = new Set([
  ".mjs",
  ".cjs",
  ".ps1",
  ".bat",
  ".cmd",
  ".sh",
  ".py",
  ".txt",
  ".csv",
  ".html",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".webm",
  ".mp4",
  ".zip",
  ".sqlite",
  ".db",
]);

const HOTSPOT_AGENT_NAME_PATTERN =
  /(?:^|[-_ .])(?:agent|agenttmp|t3code|t3-code|77code|agy|antigravity|hermes|grok|codex|claude|opencode|playwright|trace|debug|repro|probe|verify|scratch|tmp|temp|screenshot|recording)(?:$|[-_ .0-9])/i;

export function normalizePathKey(target: string, isWindows: boolean): string {
  const cleaned = target.replace(/[\\/]+$/, "") || target;
  return isWindows ? cleaned.toLowerCase() : cleaned;
}

export function isPathInside(root: string, target: string, isWindows: boolean): boolean {
  const normRoot = normalizePathKey(root, isWindows);
  const normTarget = normalizePathKey(target, isWindows);
  if (normRoot === normTarget) return false;
  const sep = isWindows ? "\\" : "/";
  const rootWithSep = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`;
  return normTarget.startsWith(rootWithSep);
}

export function isPathIgnored(
  target: string,
  ignoredPaths: ReadonlyArray<string>,
  isWindows: boolean,
): boolean {
  const key = normalizePathKey(target, isWindows);
  return ignoredPaths.some((ignored) => {
    const ignoredKey = normalizePathKey(ignored, isWindows);
    return key === ignoredKey || isPathInside(ignored, target, isWindows);
  });
}

export function inferAgentHintFromName(text: string): string | null {
  const lower = text.toLowerCase();
  if (/(?:^|[\\/_ .-])(agy|antigravity)(?:$|[\\/_ .-])/.test(lower)) return "agy";
  if (/(?:^|[\\/_ .-])hermes(?:$|[\\/_ .-])/.test(lower)) return "hermes";
  if (/(?:^|[\\/_ .-])(grok|grok-bot)(?:$|[\\/_ .-])/.test(lower)) return "grok";
  if (/(?:^|[\\/_ .-])codex(?:$|[\\/_ .-])/.test(lower)) return "codex";
  if (/(?:^|[\\/_ .-])(claude|claude-code)(?:$|[\\/_ .-])/.test(lower)) return "cc";
  if (/(?:^|[\\/_ .-])(dsh|deepseek)(?:$|[\\/_ .-])/.test(lower)) return "dsh";
  if (/(?:^|[\\/_ .-])opencode(?:$|[\\/_ .-])/.test(lower)) return "opencode";
  if (
    /(?:^|[\\/_ .-])(kimi|mavis|droid|copilot|devin|qoder|gemini|kode)(?:$|[\\/_ .-])/.test(lower)
  ) {
    const matched = lower.match(
      /(?:^|[\\/_ .-])(kimi|mavis|droid|copilot|devin|qoder|gemini|kode)(?:$|[\\/_ .-])/,
    );
    return matched?.[1] ?? null;
  }
  return null;
}

/** Classifies a filename into the AGENTTMP_RULE.md standard subdirectory bucket. */
export function classifyAgentTmpSubdir(
  fileName: string,
  entryKind: DebrisEntryKind,
): AgentTmpSubdir["dir"] {
  if (entryKind === "directory") return "misc";
  const lower = fileName.toLowerCase();
  if (/\.(?:png|jpe?g|webp|gif|bmp|svg)$/.test(lower)) return "screenshots";
  if (/\.(?:mp4|webm|mov|mkv|avi)$/.test(lower)) return "recordings";
  if (
    /\.(?:trace|har|cpuprofile|heapsnapshot)$/.test(lower) ||
    /^trace.*\.(?:zip|json)$/.test(lower)
  )
    return "traces";
  if (/\.(?:log|out|err|dmp|stackdump)$/.test(lower)) return "logs";
  if (/\.(?:ps1|sh|bash|zsh|bat|cmd|mjs|cjs|py|rb|pl)$/.test(lower)) return "scripts";
  return "misc";
}

/** Classifies an untracked project file or directory. Returns null if it looks like normal code/deliverable. */
export function classifyProjectUntrackedEntry(
  relativePath: string,
  entryKind: DebrisEntryKind,
): DebrisRuleMatch | null {
  const normalized = relativePath.replace(/\\/g, "/").replace(/\/+$/, "");
  const segments = normalized.split("/").filter(Boolean);
  const name = segments[segments.length - 1];
  if (!name) return null;
  const lower = name.toLowerCase();

  if (segments.some((seg) => STANDARD_SKIPPED_DIRECTORY_NAMES.has(seg))) {
    return null;
  }
  if (entryKind === "file" && PROTECTED_PROJECT_FILE_NAMES.has(lower)) {
    return null;
  }
  if (entryKind === "file" && (lower.startsWith("tsconfig.") || lower.startsWith(".env."))) {
    return null;
  }

  const agentHint = inferAgentHintFromName(normalized);

  if (entryKind === "directory") {
    if (SAFE_PROJECT_DIR_NAMES.has(lower)) {
      return {
        confidence: "safe",
        ruleId: "project.safe-dir",
        reason: `Untracked temporary directory (${name})`,
        agentHint,
      };
    }
    for (const pattern of SAFE_PREFIX_PATTERNS) {
      if (pattern.regex.test(name)) {
        return {
          confidence: "safe",
          ruleId: pattern.ruleId,
          reason: `Untracked directory: ${pattern.reason}`,
          agentHint,
        };
      }
    }
    if (SUSPECTED_COPY_DIR_PATTERN.test(name)) {
      return {
        confidence: "suspected",
        ruleId: "project.copy-dir",
        reason: "Untracked backup/copy folder name",
        agentHint,
      };
    }
    return null;
  }

  // File rules
  for (const ext of SAFE_EXTENSION_PATTERNS) {
    if (lower.endsWith(ext.suffix)) {
      return {
        confidence: "safe",
        ruleId: ext.ruleId,
        reason: `Untracked ${ext.reason.toLowerCase()}`,
        agentHint,
      };
    }
  }
  for (const pattern of SAFE_PREFIX_PATTERNS) {
    if (pattern.regex.test(name)) {
      return {
        confidence: "safe",
        ruleId: pattern.ruleId,
        reason: `Untracked file: ${pattern.reason}`,
        agentHint,
      };
    }
  }

  // Top-level or shallow untracked scripts / dumps / captures are suspected stray artifacts.
  if (segments.length <= 2) {
    const dotIndex = lower.lastIndexOf(".");
    const ext = dotIndex >= 0 ? lower.slice(dotIndex) : "";
    if (SUSPECTED_PROJECT_EXTENSIONS.has(ext)) {
      return {
        confidence: "suspected",
        ruleId: "project.stray-top-level",
        reason: "Untracked top-level script, capture, or export outside version control",
        agentHint,
      };
    }
  }

  return null;
}

/** High-precision classifier for OS hotspots (Desktop, Downloads, Temp) and custom scan folders. */
export function classifyHotspotEntry(
  name: string,
  entryKind: DebrisEntryKind,
  options: {
    readonly isOsTemp: boolean;
    readonly ageDays: number;
    readonly retentionDays: number;
    readonly source: Extract<DebrisSourceKind, "hotspot" | "custom-folder">;
  },
): DebrisRuleMatch | null {
  const lower = name.toLowerCase();
  if (STANDARD_SKIPPED_DIRECTORY_NAMES.has(name) || lower.startsWith("_")) {
    return null;
  }

  const agentHint = inferAgentHintFromName(name);

  for (const ext of SAFE_EXTENSION_PATTERNS) {
    if (entryKind === "file" && lower.endsWith(ext.suffix)) {
      const confidence =
        options.isOsTemp && options.ageDays >= options.retentionDays ? "safe" : "suspected";
      return {
        confidence,
        ruleId: `hotspot.${ext.ruleId}`,
        reason: `${ext.reason} in ${options.isOsTemp ? "system temp folder" : "monitored folder"}`,
        agentHint,
      };
    }
  }

  for (const pattern of SAFE_PREFIX_PATTERNS) {
    if (pattern.regex.test(name)) {
      const confidence =
        options.isOsTemp && options.ageDays >= options.retentionDays ? "safe" : "suspected";
      return {
        confidence,
        ruleId: `hotspot.${pattern.ruleId}`,
        reason: `${pattern.reason} in ${options.isOsTemp ? "system temp folder" : "monitored folder"}`,
        agentHint,
      };
    }
  }

  if (HOTSPOT_AGENT_NAME_PATTERN.test(name)) {
    const confidence =
      options.isOsTemp && options.ageDays >= options.retentionDays ? "safe" : "suspected";
    return {
      confidence,
      ruleId: "hotspot.agent-signature",
      reason: `Matches agent/debug naming pattern${agentHint ? ` (${agentHint})` : ""}`,
      agentHint,
    };
  }

  if (
    options.source === "custom-folder" &&
    entryKind === "directory" &&
    SUSPECTED_COPY_DIR_PATTERN.test(name)
  ) {
    return {
      confidence: "suspected",
      ruleId: "custom.copy-dir",
      reason: "Backup/temporary folder in custom scan directory",
      agentHint,
    };
  }

  return null;
}

export interface GitUntrackedEntry {
  readonly relativePath: string;
  readonly entryKind: DebrisEntryKind;
}

/**
 * Parses `git status --porcelain=v1 -z -unormal` output and returns only untracked (`??`) entries.
 * With `-unormal`, untracked directories appear as `?? dir/` instead of exploding into thousands of files.
 */
export function parseGitPorcelainUntracked(stdout: string): ReadonlyArray<GitUntrackedEntry> {
  const entries: GitUntrackedEntry[] = [];
  const tokens = stdout.split("\0");
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || token.length < 4) continue;
    const status = token.slice(0, 2);
    // Renamed entries in -z mode consume an extra NUL-terminated path token.
    if (status.includes("R") || status.includes("C")) {
      index += 1;
      continue;
    }
    if (status !== "??") continue;
    const rawPath = token.slice(3);
    if (!rawPath) continue;
    const isDir = rawPath.endsWith("/");
    entries.push({
      relativePath: isDir ? rawPath.slice(0, -1) : rawPath,
      entryKind: isDir ? "directory" : "file",
    });
  }
  return entries;
}

/** Sanitizes a path segment for quarantine / agenttmp target names. */
export function sanitizePathSegment(value: string, fallback: string): string {
  const cleaned = value
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-")
    .replace(/\.+$/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 80) : fallback;
}
