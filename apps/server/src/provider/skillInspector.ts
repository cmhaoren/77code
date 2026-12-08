// @effect-diagnostics-next-line nodeBuiltinImport:off -- Skill inspection reads local skill directories from disk.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Pure path normalization and extension parsing.
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  type ServerInspectSkillInput,
  type ServerInspectSkillResult,
  type ServerProvider,
  type ServerSettings,
  SkillsOverviewError,
  type SkillInspectedFile,
  type SkillRiskCategory,
  type SkillRiskFinding,
  type SkillRiskLevel,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expandHome, resolveInstanceSkillSpec } from "./skillsOverview.ts";

const MAX_FILES = 64;
const MAX_PREVIEW_BYTES = 128 * 1024;
const MAX_FINDINGS = 40;

const IGNORED_DIR_NAMES = new Set(["node_modules", ".git"]);

const SCRIPT_EXTENSIONS = new Set([
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".ps1",
  ".bat",
  ".cmd",
  ".py",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".rb",
  ".pl",
  ".php",
  ".lua",
]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".pdf",
  ".zip",
  ".gz",
  ".tgz",
  ".tar",
  ".7z",
  ".rar",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".mp3",
  ".wav",
  ".ogg",
  ".mp4",
  ".mov",
  ".webm",
  ".wasm",
  ".bin",
  ".class",
  ".pyc",
  ".sqlite",
  ".db",
]);

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".txt": "text",
  ".json": "json",
  ".jsonc": "jsonc",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "toml",
  ".sh": "shell",
  ".bash": "shell",
  ".zsh": "shell",
  ".fish": "shell",
  ".ps1": "powershell",
  ".bat": "batch",
  ".cmd": "batch",
  ".py": "python",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascript",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".rb": "ruby",
  ".pl": "perl",
  ".php": "php",
  ".lua": "lua",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".cs": "csharp",
  ".html": "html",
  ".css": "css",
  ".xml": "xml",
  ".sql": "sql",
};

// CJK ideographs, kana, hangul, CJK compatibility ideographs and CJK punctuation.
const CJK_CHAR_PATTERN =
  /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff66-\uff9f]/u;

/**
 * Estimate model tokens for skill text: CJK characters cost ~1.5 tokens each while
 * the remaining text costs ~1 token per 4 characters. The combined value is rounded up.
 */
export function estimateSkillTokens(text: string): number {
  if (text.length === 0) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (const character of text) {
    if (CJK_CHAR_PATTERN.test(character)) cjkCount += 1;
    else otherCount += 1;
  }
  return Math.ceil(cjkCount * 1.5 + otherCount / 4);
}

interface SkillRiskSummary {
  readonly shellCommands: number;
  readonly scriptFiles: number;
  readonly hooks: number;
  readonly secretEnvRefs: number;
  readonly networkUrls: number;
  readonly fileWrites: number;
}

interface SkillRiskAnalysis {
  readonly riskLevel: SkillRiskLevel;
  readonly riskSummary: SkillRiskSummary;
  readonly findings: ReadonlyArray<SkillRiskFinding>;
}

interface ShellPattern {
  readonly id: string;
  readonly regex: RegExp;
  readonly severity: SkillRiskLevel;
  readonly summary: string;
}

const DANGEROUS_SCRIPT_CONTENT: ReadonlyArray<RegExp> = [
  /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/i,
  /\bInvoke-Expression\b|\biex\b/i,
  /\brm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)\b/i,
  /\bsudo\s+/i,
  /\bchmod\s+\+x\b/i,
  /\beval\s*\(/i,
  /\b(?:child_process|execSync|execFileSync|spawnSync)\b|\bspawn\s*\(/i,
];

const SHELL_PATTERNS: ReadonlyArray<ShellPattern> = [
  {
    id: "pipe_to_shell",
    regex: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/i,
    severity: "high",
    summary: "远程脚本直接管道执行",
  },
  {
    id: "invoke_expression",
    regex: /\bInvoke-Expression\b|\biex\b/i,
    severity: "high",
    summary: "PowerShell 动态表达式执行",
  },
  {
    id: "rm_recursive_force",
    regex: /\brm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)\b/i,
    severity: "high",
    summary: "递归强制删除文件",
  },
  {
    id: "remove_item_force",
    regex: /\bRemove-Item\b[^\n]*-Recurse\b[^\n]*-Force\b/i,
    severity: "high",
    summary: "PowerShell 递归强制删除",
  },
  {
    id: "sudo",
    regex: /\bsudo\s+/i,
    severity: "high",
    summary: "提权执行命令",
  },
  {
    id: "chmod_exec",
    regex: /\bchmod\s+\+x\b/i,
    severity: "high",
    summary: "赋予文件可执行权限",
  },
  {
    id: "eval",
    regex: /\beval\s*\(/i,
    severity: "high",
    summary: "动态代码求值",
  },
  {
    id: "child_process",
    regex: /\bchild_process\b|\bexecSync\b|\bexecFileSync\b|\bspawnSync\b|\bspawn\s*\(/i,
    severity: "high",
    summary: "Node 子进程执行",
  },
  {
    id: "script_invocation",
    regex: /\b(?:bash|sh|zsh|pwsh|powershell)\s+(?:-\S+\s+)*[^\s]+\.(?:sh|bash|ps1|cmd|bat)\b/i,
    severity: "medium",
    summary: "调用本地脚本文件",
  },
  {
    id: "package_manager",
    regex: /\b(?:npm|npx|pnpm|yarn|pip|pipx|uv|brew|apt-get|winget|choco)\s+[a-z][\w-]*/i,
    severity: "medium",
    summary: "执行包管理器/安装命令",
  },
];

const HOOK_PATTERN =
  /\b(?:PreToolUse|PostToolUse|UserPromptSubmit|SessionStart|SessionEnd|SubagentStop)\b|\bhooks\.json\b|\.git[\\/]hooks\b|\bhooks\s*["']?\s*:/i;

const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /\b[A-Z][A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY)[A-Z0-9_]*\b/,
  /\b(?:API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY)\b/,
  /\.env\b/i,
  /(?:^|[\s"'`=:(])(?:~[\\/]|[\\/])?\.ssh\b/i,
  /(?:^|[\s"'`=:(])(?:~[\\/]|[\\/])?\.aws\b/i,
  /\bcredentials\b/i,
];

interface FileWritePattern {
  readonly id: string;
  readonly regex: RegExp;
  readonly summary: string;
}

const FILE_WRITE_PATTERNS: ReadonlyArray<FileWritePattern> = [
  {
    id: "fs_write",
    regex: /\bfs\.(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream)\b/,
    summary: "JavaScript 文件写入调用",
  },
  {
    id: "python_write",
    regex: /\bopen\s*\([^)\n]*,\s*["'][wa]b?["']/,
    summary: "Python 文件写入调用",
  },
  {
    id: "registry_write",
    regex: /\breg(?:\.exe)?\s+add\b|\bSet-ItemProperty\b|\bNew-ItemProperty\b/i,
    summary: "修改注册表/系统配置",
  },
  {
    id: "shell_redirect",
    regex: /(?:^|[^<>|])(?:>>?)\s*["']?(?:\/|~\/|[A-Za-z]:[\\/]|[.\w-]+\/)[^\s"'|;&]+/u,
    summary: "Shell 重定向写盘",
  },
  {
    id: "echo_redirect",
    regex: /\b(?:echo|printf|cat|tee)\b[^\n]*>>?\s*[^\s|&;]+/i,
    summary: "命令输出重定向写盘",
  },
];

const SENSITIVE_PATH_PATTERN =
  /(?:\/etc\/|\/usr\/|\/bin\/|\/sbin\/|\/var\/|\/boot\/|\/dev\/|[A-Za-z]:\\(?:Windows|Program Files)|\/(?:home|Users)\/|~[\\/]\.(?:ssh|aws|config|gnupg))/i;

const NETWORK_FETCH_PATTERN = /\b(?:curl|wget|fetch|axios|got|requests?\.|http\.get|https\.get)\b/i;

const URL_PATTERN = /https?:\/\/[^\s)"'`<>]+/gi;

const NETWORK_NOISE_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1", "schema.org"]);

const SEVERITY_ORDER: Readonly<Record<SkillRiskLevel, number>> = {
  high: 0,
  medium: 1,
  low: 2,
};

const CATEGORY_ORDER: Readonly<Record<SkillRiskCategory, number>> = {
  shell_command: 0,
  script_file: 1,
  hook: 2,
  secret_env: 3,
  network_url: 4,
  file_write: 5,
};

function snippet(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > 200 ? `${trimmed.slice(0, 197)}...` : trimmed;
}

function externalDomain(rawUrl: string): string | undefined {
  const cleaned = rawUrl.replace(/[.,;:!?]+$/u, "");
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return undefined;
  }
  const host = parsed.hostname.toLowerCase();
  if (host.length === 0) return undefined;
  if (NETWORK_NOISE_HOSTS.has(host) || host.endsWith(".localhost")) return undefined;
  if (host === "example.com" || host.endsWith(".example.com")) return undefined;
  if (host === "w3.org" || host.endsWith(".w3.org")) return undefined;
  if (host.startsWith("schemas.") || host.includes(".schemas.")) return undefined;
  return host;
}

function compareFindings(left: SkillRiskFinding, right: SkillRiskFinding): number {
  const bySeverity = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity];
  if (bySeverity !== 0) return bySeverity;
  const byCategory = CATEGORY_ORDER[left.category] - CATEGORY_ORDER[right.category];
  if (byCategory !== 0) return byCategory;
  if (left.filePath !== right.filePath) return left.filePath < right.filePath ? -1 : 1;
  return (left.line ?? 0) - (right.line ?? 0);
}

export function analyzeSkillRisks(files: ReadonlyArray<SkillInspectedFile>): SkillRiskAnalysis {
  const findings: Array<SkillRiskFinding> = [];
  const seen = new Set<string>();
  let riskLevel: SkillRiskLevel = "low";
  const riskSummary: {
    shellCommands: number;
    scriptFiles: number;
    hooks: number;
    secretEnvRefs: number;
    networkUrls: number;
    fileWrites: number;
  } = {
    shellCommands: 0,
    scriptFiles: 0,
    hooks: 0,
    secretEnvRefs: 0,
    networkUrls: 0,
    fileWrites: 0,
  };

  const bumpRiskLevel = (severity: SkillRiskLevel) => {
    if (severity === "high") riskLevel = "high";
    else if (severity === "medium" && riskLevel === "low") riskLevel = "medium";
  };

  const pushFinding = (
    finding: SkillRiskFinding,
    countKey: keyof typeof riskSummary,
    dedupeKey: string,
  ) => {
    bumpRiskLevel(finding.severity);
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    riskSummary[countKey] += 1;
    findings.push(finding);
  };

  for (const file of files) {
    const extension = NodePath.extname(file.relativePath).toLowerCase();
    if (SCRIPT_EXTENSIONS.has(extension)) {
      const isDangerous =
        file.content !== undefined &&
        DANGEROUS_SCRIPT_CONTENT.some((pattern) => pattern.test(file.content!));
      pushFinding(
        {
          category: "script_file",
          severity: isDangerous ? "high" : "medium",
          summary: isDangerous
            ? `可执行脚本 ${file.relativePath} 含有高危命令`
            : `可执行脚本 ${file.relativePath}`,
          detail: `检测到脚本文件扩展名 ${extension}${
            isDangerous ? "，且内容命中高危命令模式" : ""
          }`,
          filePath: file.relativePath,
          line: 1,
        },
        "scriptFiles",
        `script_file|${file.relativePath}`,
      );
    }

    if (file.isBinary || file.content === undefined) continue;

    const lines = file.content.split(/\r?\n/u);
    const fileMentionsNetworkFetch = NETWORK_FETCH_PATTERN.test(file.content);
    const isHooksFile = NodePath.basename(file.relativePath).toLowerCase() === "hooks.json";

    if (isHooksFile) {
      pushFinding(
        {
          category: "hook",
          severity: "medium",
          summary: `Hook 配置文件 ${file.relativePath}`,
          detail: "检测到 hooks.json Hook 注册文件",
          filePath: file.relativePath,
          line: 1,
        },
        "hooks",
        `hook|${file.relativePath}|hooks-file`,
      );
    }

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      const lineNumber = index + 1;

      for (const pattern of SHELL_PATTERNS) {
        if (!pattern.regex.test(line)) continue;
        pushFinding(
          {
            category: "shell_command",
            severity: pattern.severity,
            summary: pattern.summary,
            detail: snippet(line),
            filePath: file.relativePath,
            line: lineNumber,
          },
          "shellCommands",
          `shell_command|${file.relativePath}|${lineNumber}|${pattern.id}`,
        );
      }

      if (HOOK_PATTERN.test(line)) {
        pushFinding(
          {
            category: "hook",
            severity: "medium",
            summary: "Hook 注册/挂钩引用",
            detail: snippet(line),
            filePath: file.relativePath,
            line: lineNumber,
          },
          "hooks",
          `hook|${file.relativePath}|${lineNumber}`,
        );
      }

      if (SECRET_PATTERNS.some((pattern) => pattern.test(line))) {
        pushFinding(
          {
            category: "secret_env",
            severity: "high",
            summary: "密钥/环境变量引用",
            detail: snippet(line),
            filePath: file.relativePath,
            line: lineNumber,
          },
          "secretEnvRefs",
          `secret_env|${file.relativePath}|${lineNumber}`,
        );
      }

      for (const pattern of FILE_WRITE_PATTERNS) {
        if (!pattern.regex.test(line)) continue;
        const isHigh = pattern.id === "registry_write" || SENSITIVE_PATH_PATTERN.test(line);
        pushFinding(
          {
            category: "file_write",
            severity: isHigh ? "high" : "medium",
            summary: pattern.summary,
            detail: snippet(line),
            filePath: file.relativePath,
            line: lineNumber,
          },
          "fileWrites",
          `file_write|${file.relativePath}|${lineNumber}|${pattern.id}`,
        );
      }

      const urlMatches = line.match(URL_PATTERN);
      if (urlMatches === null) continue;
      for (const rawUrl of urlMatches) {
        const domain = externalDomain(rawUrl);
        if (domain === undefined) continue;
        pushFinding(
          {
            category: "network_url",
            severity: fileMentionsNetworkFetch ? "medium" : "low",
            summary: `外链域名 ${domain}`,
            detail: `引用外部网络地址：${rawUrl}`,
            filePath: file.relativePath,
            line: lineNumber,
          },
          "networkUrls",
          `network_url|${domain}`,
        );
      }
    }
  }

  return {
    riskLevel,
    riskSummary,
    findings: findings.toSorted(compareFindings).slice(0, MAX_FINDINGS),
  };
}

interface InspectSkillOptions {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: ServerSettings;
  readonly stateDir: string;
  readonly userHome?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

interface CandidateFile {
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly sizeBytes: number;
}

const isSkillsOverviewError = Schema.is(SkillsOverviewError);

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function skillsError(message: string): SkillsOverviewError {
  return new SkillsOverviewError({ message });
}

function normalizeKey(platform: NodeJS.Platform, targetPath: string): string {
  const resolved = NodePath.resolve(targetPath);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function pathIsWithin(platform: NodeJS.Platform, rootPath: string, candidatePath: string): boolean {
  const relative = NodePath.relative(
    normalizeKey(platform, rootPath),
    normalizeKey(platform, candidatePath),
  );
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${NodePath.sep}`) &&
      !NodePath.isAbsolute(relative))
  );
}

async function realpathOrResolved(targetPath: string): Promise<string> {
  try {
    return await NodeFSP.realpath(targetPath);
  } catch {
    return NodePath.resolve(targetPath);
  }
}

async function resolveAllowedSkillRoots(
  options: InspectSkillOptions,
  userHome: string,
  platform: NodeJS.Platform,
): Promise<ReadonlyArray<string>> {
  const roots = new Set<string>();
  roots.add(NodePath.resolve(NodePath.join(userHome, ".agents", "skills")));
  const specs = await Promise.all(
    options.providers.map((provider) =>
      resolveInstanceSkillSpec({
        provider,
        settings: options.settings,
        stateDir: options.stateDir,
        userHome,
        platform,
      }),
    ),
  );
  for (const spec of specs) {
    for (const dir of spec.dirs) roots.add(NodePath.resolve(dir));
    roots.add(NodePath.resolve(spec.writableGlobalSkillDir));
    for (const entry of spec.manifestEntries) roots.add(NodePath.resolve(entry.resolvedDir));
    if (spec.profileDir !== undefined) {
      roots.add(NodePath.resolve(NodePath.join(spec.profileDir, "config", "skills")));
    }
  }
  return [...roots];
}

async function resolveCandidateFile(
  absolutePath: string,
  allowedRealRoots: ReadonlyArray<string>,
  platform: NodeJS.Platform,
): Promise<CandidateFile | undefined> {
  const realPath = await realpathOrResolved(absolutePath);
  if (!allowedRealRoots.some((root) => pathIsWithin(platform, root, realPath))) return undefined;
  try {
    const stat = await NodeFSP.stat(realPath);
    if (!stat.isFile()) return undefined;
    return { relativePath: "", absolutePath: realPath, sizeBytes: stat.size };
  } catch {
    return undefined;
  }
}

async function collectSkillFiles(input: {
  readonly realSkillDir: string;
  readonly allowedRealRoots: ReadonlyArray<string>;
  readonly platform: NodeJS.Platform;
}): Promise<{
  readonly candidates: ReadonlyArray<CandidateFile>;
  readonly fileLimitReached: boolean;
}> {
  const candidates: Array<CandidateFile> = [];
  const visitedDirs = new Set<string>();
  let fileLimitReached = false;

  const entryCandidate = await resolveCandidateFile(
    NodePath.join(input.realSkillDir, "SKILL.md"),
    input.allowedRealRoots,
    input.platform,
  );
  if (entryCandidate !== undefined) {
    candidates.push({ ...entryCandidate, relativePath: "SKILL.md" });
  }

  const walk = async (absoluteDir: string, relativePrefix: string): Promise<void> => {
    if (candidates.length >= MAX_FILES) {
      fileLimitReached = true;
      return;
    }
    const realDir = await realpathOrResolved(absoluteDir);
    if (!input.allowedRealRoots.some((root) => pathIsWithin(input.platform, root, realDir))) {
      return;
    }
    const dirKey = normalizeKey(input.platform, realDir);
    if (visitedDirs.has(dirKey)) return;
    visitedDirs.add(dirKey);

    let entries: ReadonlyArray<{ readonly name: string }>;
    try {
      entries = await NodeFSP.readdir(realDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries = [...entries].toSorted((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );

    for (const entry of entries) {
      if (candidates.length >= MAX_FILES) {
        fileLimitReached = true;
        return;
      }
      const name = entry.name;
      const lowerName = name.toLowerCase();
      const relativePath = relativePrefix.length === 0 ? name : `${relativePrefix}/${name}`;
      if (relativePath === "SKILL.md") continue;
      if (IGNORED_DIR_NAMES.has(lowerName)) continue;

      const absolutePath = NodePath.join(realDir, name);
      let linkStat: Awaited<ReturnType<typeof NodeFSP.lstat>>;
      try {
        linkStat = await NodeFSP.lstat(absolutePath);
      } catch {
        continue;
      }

      if (linkStat.isSymbolicLink()) {
        const realTarget = await realpathOrResolved(absolutePath);
        if (
          !input.allowedRealRoots.some((root) => pathIsWithin(input.platform, root, realTarget))
        ) {
          continue;
        }
        let targetStat: Awaited<ReturnType<typeof NodeFSP.stat>>;
        try {
          targetStat = await NodeFSP.stat(realTarget);
        } catch {
          continue;
        }
        if (targetStat.isDirectory()) {
          await walk(realTarget, relativePath);
        } else if (targetStat.isFile()) {
          candidates.push({ relativePath, absolutePath: realTarget, sizeBytes: targetStat.size });
        }
        continue;
      }

      if (linkStat.isDirectory()) {
        await walk(absolutePath, relativePath);
      } else if (linkStat.isFile()) {
        candidates.push({ relativePath, absolutePath, sizeBytes: linkStat.size });
      }
    }
  };

  await walk(input.realSkillDir, "");

  const entry = candidates.find((candidate) => candidate.relativePath === "SKILL.md");
  const rest = candidates.filter((candidate) => candidate.relativePath !== "SKILL.md");
  rest.sort((left, right) =>
    left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0,
  );
  const sliced =
    entry === undefined ? rest.slice(0, MAX_FILES) : [entry, ...rest.slice(0, MAX_FILES - 1)];
  return {
    candidates: sliced,
    fileLimitReached: fileLimitReached || candidates.length > MAX_FILES,
  };
}

async function inspectCandidateFile(
  candidate: CandidateFile,
  allowedRealRoots: ReadonlyArray<string>,
  platform: NodeJS.Platform,
): Promise<SkillInspectedFile> {
  const realPath = await NodeFSP.realpath(candidate.absolutePath);
  if (!allowedRealRoots.some((root) => pathIsWithin(platform, root, realPath))) {
    throw skillsError(`拒绝读取白名单之外的文件：${candidate.relativePath}`);
  }
  const stat = await NodeFSP.stat(realPath);
  const sizeBytes = stat.size;
  const extension = NodePath.extname(candidate.relativePath).toLowerCase();
  const truncated = sizeBytes > MAX_PREVIEW_BYTES;
  const bytesToRead = Math.min(sizeBytes, MAX_PREVIEW_BYTES);
  let buffer = Buffer.alloc(0);
  if (bytesToRead > 0) {
    const handle = await NodeFSP.open(realPath, "r");
    try {
      const chunk = Buffer.alloc(bytesToRead);
      const { bytesRead } = await handle.read(chunk, 0, bytesToRead, 0);
      buffer = chunk.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }
  const language = LANGUAGE_BY_EXTENSION[extension];
  const base = {
    relativePath: candidate.relativePath,
    sizeBytes,
    truncated,
    ...(language === undefined ? {} : { language }),
  };
  if (BINARY_EXTENSIONS.has(extension) || buffer.includes(0)) {
    return { ...base, estimatedTokens: 0, isBinary: true };
  }
  const content = buffer.toString("utf8");
  return {
    ...base,
    estimatedTokens: estimateSkillTokens(content),
    isBinary: false,
    content,
  };
}

async function inspectSkillDirectory(
  input: ServerInspectSkillInput,
  options: InspectSkillOptions,
  userHome: string,
  platform: NodeJS.Platform,
): Promise<ServerInspectSkillResult> {
  const allowedRoots = await resolveAllowedSkillRoots(options, userHome, platform);
  const allowedRealRoots = await Promise.all(allowedRoots.map((root) => realpathOrResolved(root)));

  const requestedPath = NodePath.resolve(expandHome(input.skillPath, userHome));
  let requestedStat: Awaited<ReturnType<typeof NodeFSP.stat>>;
  try {
    requestedStat = await NodeFSP.stat(requestedPath);
  } catch {
    throw skillsError(`技能路径不存在：${requestedPath}`);
  }
  if (!requestedStat.isDirectory()) {
    throw skillsError(`技能路径不是目录：${requestedPath}`);
  }

  const realSkillDir = await NodeFSP.realpath(requestedPath);
  if (!allowedRealRoots.some((root) => pathIsWithin(platform, root, realSkillDir))) {
    throw skillsError(`拒绝读取白名单之外的技能路径：${requestedPath}（真实路径 ${realSkillDir}）`);
  }

  const { candidates, fileLimitReached } = await collectSkillFiles({
    realSkillDir,
    allowedRealRoots,
    platform,
  });
  const files: Array<SkillInspectedFile> = [];
  let skippedFileCount = 0;
  for (const candidate of candidates) {
    try {
      files.push(await inspectCandidateFile(candidate, allowedRealRoots, platform));
    } catch {
      skippedFileCount += 1;
    }
  }

  const entryFile = files.find((file) => file.relativePath === "SKILL.md");
  const analysis = analyzeSkillRisks(files);
  const scanTruncated =
    fileLimitReached || skippedFileCount > 0 || files.some((file) => file.truncated);

  return {
    skillName: input.skillName.trim(),
    resolvedDir: realSkillDir,
    entryFile: "SKILL.md",
    entryMarkdown: entryFile?.content ?? "",
    entryEstimatedTokens: entryFile?.estimatedTokens ?? 0,
    totalEstimatedTokens: files.reduce((total, file) => total + file.estimatedTokens, 0),
    totalBytes: files.reduce((total, file) => total + file.sizeBytes, 0),
    fileCount: files.length,
    ...(scanTruncated ? { scanTruncated: true } : {}),
    ...(skippedFileCount > 0 ? { skippedFileCount } : {}),
    riskLevel: analysis.riskLevel,
    riskSummary: analysis.riskSummary,
    findings: [...analysis.findings],
    files,
  };
}

export const inspectSkill = Effect.fn("SkillInspector.inspect")(function* (
  input: ServerInspectSkillInput,
  options: InspectSkillOptions,
) {
  const userHome = options.userHome ?? NodeOS.homedir();
  const platform = options.platform ?? (yield* HostProcess.Platform);
  return yield* Effect.tryPromise({
    try: () => inspectSkillDirectory(input, options, userHome, platform),
    catch: (cause) =>
      isSkillsOverviewError(cause)
        ? cause
        : new SkillsOverviewError({ message: errorMessage(cause) }),
  });
});
