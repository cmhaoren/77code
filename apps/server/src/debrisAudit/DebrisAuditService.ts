// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import {
  DebrisAuditError,
  type DebrisAuditItem,
  type DebrisAuditReport,
  type DebrisAuditSettings,
  type DebrisMoveToAgentTmpInput,
  type DebrisMoveToAgentTmpResult,
  type DebrisPreviewInput,
  type DebrisPreviewResult,
  type DebrisPurgeQuarantineInput,
  type DebrisPurgeQuarantineResult,
  type DebrisQuarantineInput,
  type DebrisQuarantineResult,
  type DebrisRestoreQuarantineInput,
  type DebrisRestoreQuarantineResult,
  type DebrisScanInput,
  QuarantineEntry,
  type QuarantineListResult,
  type ServerSettingsError,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Settings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { isFilesystemRoot, managedWorktreesDirectories } from "../worktreesDirectory.ts";
import {
  classifyAgentTmpSubdir,
  classifyHotspotEntry,
  classifyProjectUntrackedEntry,
  inferAgentHintFromName,
  isPathIgnored,
  isPathInside,
  normalizePathKey,
  parseGitPorcelainUntracked,
  sanitizePathSegment,
  STANDARD_SKIPPED_DIRECTORY_NAMES,
} from "./rules.ts";

const DAY_MS = 86_400_000;
const MAX_REPORT_ITEMS = 500;
const MAX_PREVIEW_BYTES = 8 * 1024;
const MAX_PREVIEW_CHILDREN = 50;
const MAX_MEASURE_ENTRIES = 4_000;
const MAX_SINGLE_MEASURE_MS = 200;
const TOTAL_MEASURE_BUDGET_MS = 4_000;
const MEASURE_STAT_CONCURRENCY = 32;

const RESERVED_AGENTTMP_TOP_LEVEL_NAMES = new Set([
  "77code-hotpatch",
  "node-compile-cache",
  "readme.txt",
  "readme.md",
]);

const QuarantineManifestSchema = Schema.Struct({
  version: Schema.Literal(1),
  entries: Schema.Array(QuarantineEntry),
});
const decodeQuarantineManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(QuarantineManifestSchema),
);
const encodeQuarantineManifest = Schema.encodeSync(Schema.fromJsonString(QuarantineManifestSchema));

function formatIsoFromMs(ms: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(ms));
}

function formatDateTag(ms: number): string {
  const parts = DateTime.toPartsUtc(DateTime.makeUnsafe(ms));
  const year = parts.year;
  const month = String(parts.month).padStart(2, "0");
  const day = String(parts.day).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatTimeTag(ms: number): string {
  const parts = DateTime.toPartsUtc(DateTime.makeUnsafe(ms));
  const hours = String(parts.hour).padStart(2, "0");
  const minutes = String(parts.minute).padStart(2, "0");
  const seconds = String(parts.second).padStart(2, "0");
  return `${hours}${minutes}${seconds}`;
}

function formatFsError(error: unknown): string {
  if (error instanceof Error) {
    return error.message.split(/\r?\n/)[0] ?? error.message;
  }
  return String(error);
}

function isExdevError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    ((error as { code?: unknown }).code === "EXDEV" ||
      (error as { code?: unknown }).code === "EPERM")
  );
}

export class DebrisAuditService extends Context.Service<
  DebrisAuditService,
  {
    readonly scan: (
      input: DebrisScanInput,
    ) => Effect.Effect<DebrisAuditReport, DebrisAuditError | ServerSettingsError>;
    readonly preview: (
      input: DebrisPreviewInput,
    ) => Effect.Effect<DebrisPreviewResult, DebrisAuditError>;
    readonly listQuarantine: Effect.Effect<
      QuarantineListResult,
      DebrisAuditError | ServerSettingsError
    >;
    readonly quarantine: (
      input: DebrisQuarantineInput,
    ) => Effect.Effect<DebrisQuarantineResult, DebrisAuditError | ServerSettingsError>;
    readonly moveToAgentTmp: (
      input: DebrisMoveToAgentTmpInput,
    ) => Effect.Effect<DebrisMoveToAgentTmpResult, DebrisAuditError | ServerSettingsError>;
    readonly restoreQuarantine: (
      input: DebrisRestoreQuarantineInput,
    ) => Effect.Effect<DebrisRestoreQuarantineResult, DebrisAuditError | ServerSettingsError>;
    readonly purgeQuarantine: (
      input: DebrisPurgeQuarantineInput,
    ) => Effect.Effect<DebrisPurgeQuarantineResult, DebrisAuditError | ServerSettingsError>;
  }
>()("t3/debrisAudit/DebrisAuditService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* Settings.ServerSettingsService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const isWindows = yield* HostProcess.isWindows;
  const homeDir = yield* HostProcess.HomeDirectory;

  const pathKey = (target: string) => normalizePathKey(path.resolve(target), isWindows);
  const inside = (root: string, target: string) =>
    isPathInside(path.resolve(root), path.resolve(target), isWindows);

  const resolveConfiguredDir = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const expanded = expandHomePath(trimmed, homeDir);
    if (!path.isAbsolute(expanded)) return null;
    const resolved = path.resolve(expanded);
    return isFilesystemRoot(resolved, path) ? null : resolved;
  };

  const resolveRoots = (auditSettings: DebrisAuditSettings) => {
    const fromSetting = resolveConfiguredDir(auditSettings.agentTmpRoot);
    const fromEnv = resolveConfiguredDir(process.env.AGENT_TMP_ROOT ?? "");
    const agentTmpRoot = fromSetting ?? fromEnv;
    const quarantineRoot =
      agentTmpRoot !== null
        ? path.join(agentTmpRoot, "_quarantine")
        : path.join(config.stateDir, "quarantine");
    return { agentTmpRoot, quarantineRoot };
  };

  const manifestPathFor = (quarantineRoot: string) => path.join(quarantineRoot, "manifest.json");

  const readManifest = Effect.fn("DebrisAudit.readManifest")(function* (quarantineRoot: string) {
    const filePath = manifestPathFor(quarantineRoot);
    const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return [] as QuarantineEntry[];
    const raw = yield* fs.readFileString(filePath).pipe(
      Effect.mapError(
        (error) =>
          new DebrisAuditError({
            message: "Could not read quarantine manifest.",
            detail: formatFsError(error),
          }),
      ),
    );
    const parsed = yield* decodeQuarantineManifest(raw).pipe(
      Effect.orElseSucceed(() => ({ version: 1 as const, entries: [] as QuarantineEntry[] })),
    );
    return [...parsed.entries];
  });

  const writeManifest = (quarantineRoot: string, entries: ReadonlyArray<QuarantineEntry>) =>
    Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(quarantineRoot, { recursive: true });
        const target = manifestPathFor(quarantineRoot);
        const temp = `${target}.${NodeCrypto.randomUUID()}.tmp`;
        const body = encodeQuarantineManifest({ version: 1, entries });
        await NodeFSP.writeFile(temp, body, "utf8");
        await NodeFSP.rename(temp, target);
      },
      catch: (error) =>
        new DebrisAuditError({
          message: "Could not save quarantine manifest.",
          detail: formatFsError(error),
        }),
    });

  /** Safe recursive size + file count measurement with symlink, entry, and wall-clock caps. */
  const measurePath = (target: string, budgetDeadlineMs?: number) =>
    Effect.tryPromise({
      try: async (): Promise<{
        readonly entryKind: "file" | "directory";
        readonly bytes: number | null;
        readonly fileCount: number | null;
        readonly modifiedAtMs: number | null;
      } | null> => {
        const rootStat = await NodeFSP.lstat(target);
        if (rootStat.isSymbolicLink()) return null;
        if (rootStat.isFile()) {
          return {
            entryKind: "file",
            bytes: rootStat.size,
            fileCount: 1,
            modifiedAtMs: rootStat.mtimeMs,
          };
        }
        if (!rootStat.isDirectory()) return null;

        const startedAt = performance.now();
        if (budgetDeadlineMs !== undefined && startedAt >= budgetDeadlineMs) {
          return {
            entryKind: "directory",
            bytes: null,
            fileCount: null,
            modifiedAtMs: rootStat.mtimeMs,
          };
        }
        const deadline =
          budgetDeadlineMs !== undefined
            ? Math.min(startedAt + MAX_SINGLE_MEASURE_MS, budgetDeadlineMs)
            : startedAt + MAX_SINGLE_MEASURE_MS;

        let bytes = 0;
        let fileCount = 0;
        let visited = 0;
        let maxMtimeMs = rootStat.mtimeMs;
        const queue: string[] = [target];
        while (queue.length > 0) {
          if (performance.now() >= deadline) {
            return {
              entryKind: "directory",
              bytes: null,
              fileCount: null,
              modifiedAtMs: maxMtimeMs,
            };
          }
          const current = queue.pop()!;
          let dirents;
          try {
            dirents = await NodeFSP.readdir(current, { withFileTypes: true });
          } catch {
            continue;
          }
          const filesToStat: string[] = [];
          for (const dirent of dirents) {
            visited += 1;
            if (visited > MAX_MEASURE_ENTRIES) {
              return {
                entryKind: "directory",
                bytes: null,
                fileCount: null,
                modifiedAtMs: maxMtimeMs,
              };
            }
            if (dirent.isSymbolicLink()) continue;
            const child = path.join(current, dirent.name);
            if (dirent.isDirectory()) {
              queue.push(child);
            } else if (dirent.isFile()) {
              filesToStat.push(child);
            }
          }
          for (let i = 0; i < filesToStat.length; i += MEASURE_STAT_CONCURRENCY) {
            if (performance.now() >= deadline) {
              return {
                entryKind: "directory",
                bytes: null,
                fileCount: null,
                modifiedAtMs: maxMtimeMs,
              };
            }
            const batch = filesToStat.slice(i, i + MEASURE_STAT_CONCURRENCY);
            const stats = await Promise.all(
              batch.map((file) => NodeFSP.lstat(file).catch(() => null)),
            );
            for (const st of stats) {
              if (!st) continue;
              bytes += st.size;
              fileCount += 1;
              if (st.mtimeMs > maxMtimeMs) maxMtimeMs = st.mtimeMs;
            }
          }
        }
        return {
          entryKind: "directory",
          bytes,
          fileCount,
          modifiedAtMs: maxMtimeMs,
        };
      },
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));

  /** Moves a file or directory across volumes safely (rename, falling back to cp+rm on EXDEV). */
  const moveEntrySafely = (from: string, to: string) =>
    Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(path.dirname(to), { recursive: true });
        try {
          await NodeFSP.rename(from, to);
        } catch (error) {
          if (!isExdevError(error)) throw error;
          await NodeFSP.cp(from, to, { recursive: true, force: false, errorOnExist: true });
          await NodeFSP.rm(from, { recursive: true, force: true });
        }
      },
      catch: (error) =>
        new DebrisAuditError({
          message: `Could not move ${from}`,
          detail: formatFsError(error),
        }),
    });

  const buildProtectedAncestors = Effect.fn("DebrisAudit.buildProtectedAncestors")(function* (
    agentTmpRoot: string | null,
    quarantineRoot: string,
  ) {
    const serverSettings = yield* settingsService.getSettings;
    const projects = yield* projectStore.listShells().pipe(
      Effect.mapError(
        (error) =>
          new DebrisAuditError({
            message: "Could not read registered projects.",
            detail: formatFsError(error),
          }),
      ),
    );
    const protectedRoots = new Set<string>([
      pathKey(homeDir),
      pathKey(config.stateDir),
      pathKey(config.baseDir),
      pathKey(quarantineRoot),
      pathKey(path.join(homeDir, "Desktop")),
      pathKey(path.join(homeDir, "Downloads")),
      pathKey(NodeOS.tmpdir()),
    ]);
    if (agentTmpRoot !== null) {
      protectedRoots.add(pathKey(agentTmpRoot));
      protectedRoots.add(pathKey(path.join(agentTmpRoot, "_tools")));
      protectedRoots.add(pathKey(path.join(agentTmpRoot, "_quarantine")));
      protectedRoots.add(pathKey(path.join(agentTmpRoot, "77code-hotpatch")));
    }
    for (const dir of managedWorktreesDirectories(
      serverSettings,
      config.worktreesDir,
      path,
      homeDir,
    )) {
      protectedRoots.add(pathKey(dir));
    }
    for (const project of projects) {
      protectedRoots.add(pathKey(project.workspaceRoot));
    }
    return { protectedRoots, projects, serverSettings };
  });

  const isTargetMutationBlocked = (
    target: string,
    protectedRoots: ReadonlySet<string>,
    agentTmpRoot: string | null,
    quarantineRoot: string,
  ): string | null => {
    const resolved = path.resolve(target);
    if (!path.isAbsolute(resolved) || isFilesystemRoot(resolved, path)) {
      return "Filesystem root cannot be moved or quarantined.";
    }
    const key = pathKey(resolved);
    if (protectedRoots.has(key)) {
      return "Protected root directory cannot be quarantined or moved.";
    }
    if (key === pathKey(quarantineRoot) || inside(quarantineRoot, resolved)) {
      return "Path is already inside the quarantine folder.";
    }
    if (agentTmpRoot !== null) {
      const toolsDir = path.join(agentTmpRoot, "_tools");
      if (key === pathKey(toolsDir) || inside(toolsDir, resolved)) {
        return "Protected agenttmp _tools folder cannot be moved.";
      }
    }
    return null;
  };

  const collectActiveWorkspacePaths = Effect.fn("DebrisAudit.collectActiveWorkspacePaths")(
    function* () {
      const snapshot = yield* projections.getShellSnapshot().pipe(
        NodeSqliteClient.readOnly,
        Effect.orElseSucceed(() => null),
      );
      const activePaths = new Set<string>();
      const activeProjectIds = new Set<string>();
      if (snapshot === null) return { activePaths, activeProjectIds };
      for (const thread of snapshot.threads) {
        const busy =
          thread.activeRunId !== null ||
          thread.status === "running" ||
          thread.status === "starting" ||
          thread.status === "preparing" ||
          (thread.pendingBackgroundTasks?.length ?? 0) > 0;
        if (!busy) continue;
        if (thread.worktreePath) {
          activePaths.add(pathKey(thread.worktreePath));
        } else {
          activeProjectIds.add(thread.projectId);
        }
      }
      return { activePaths, activeProjectIds };
    },
  );

  const scan: DebrisAuditService["Service"]["scan"] = Effect.fn("DebrisAudit.scan")(
    function* (input) {
      const nowMs = yield* Clock.currentTimeMillis;
      const serverSettings = yield* settingsService.getSettings;
      const auditSettings = serverSettings.debrisAudit;
      const { agentTmpRoot, quarantineRoot } = resolveRoots(auditSettings);
      const { protectedRoots, projects } = yield* buildProtectedAncestors(
        agentTmpRoot,
        quarantineRoot,
      );
      const { activePaths, activeProjectIds } = yield* collectActiveWorkspacePaths();
      const ignoredPaths = auditSettings.ignoredPaths;

      const projectByPath = new Map(projects.map((p) => [pathKey(p.workspaceRoot), p]));
      const activeProjectPaths = new Set<string>(activePaths);
      for (const project of projects) {
        if (activeProjectIds.has(project.id)) {
          activeProjectPaths.add(pathKey(project.workspaceRoot));
        }
      }

      const isInsideActiveWorkspace = (target: string) => {
        const resolved = path.resolve(target);
        const key = pathKey(resolved);
        for (const active of activeProjectPaths) {
          if (key === active || isPathInside(active, resolved, isWindows)) return true;
        }
        return false;
      };

      const items: DebrisAuditItem[] = [];
      const seen = new Set<string>();
      let truncated = false;
      const scanMeasureDeadline = performance.now() + TOTAL_MEASURE_BUDGET_MS;

      const pushItem = (item: DebrisAuditItem) => {
        const key = pathKey(item.path);
        if (seen.has(key)) return;
        if (isPathIgnored(item.path, ignoredPaths, isWindows)) return;
        if (key === pathKey(quarantineRoot) || inside(quarantineRoot, item.path)) return;
        if (items.length >= MAX_REPORT_ITEMS) {
          truncated = true;
          return;
        }
        seen.add(key);
        items.push(item);
      };

      const restrictedProjects =
        input.projectPaths && input.projectPaths.length > 0
          ? new Set(input.projectPaths.map((p) => pathKey(p)))
          : null;

      // 1. Registered projects: Git-aware untracked debris scan (prioritized so stray leaks are never crowded out)
      const targetProjectPaths =
        restrictedProjects !== null
          ? [...new Set(input.projectPaths!.map((p) => path.resolve(p)))]
          : projects.map((p) => path.resolve(p.workspaceRoot));

      for (const workspaceRoot of targetProjectPaths) {
        if (truncated) break;
        const exists = yield* fs.exists(workspaceRoot).pipe(Effect.orElseSucceed(() => false));
        if (!exists) continue;
        const projectMeta = projectByPath.get(pathKey(workspaceRoot));
        const projectLabel = projectMeta?.title ?? path.basename(workspaceRoot);
        const isGitRepo = yield* fs
          .exists(path.join(workspaceRoot, ".git"))
          .pipe(Effect.orElseSucceed(() => false));

        if (isGitRepo) {
          const statusResult = yield* git
            .execute({
              operation: "DebrisAudit.gitStatus",
              cwd: workspaceRoot,
              args: ["status", "--porcelain=v1", "-z", "-unormal", "--no-renames"],
              env: { LC_ALL: "C" },
              allowNonZeroExit: true,
              maxOutputBytes: 2 * 1024 * 1024,
            })
            .pipe(Effect.orElseSucceed(() => null));

          if (statusResult && statusResult.exitCode === 0) {
            const untracked = parseGitPorcelainUntracked(statusResult.stdout);
            for (const entry of untracked) {
              const match = classifyProjectUntrackedEntry(entry.relativePath, entry.entryKind);
              if (!match) continue;
              const fullPath = path.join(workspaceRoot, entry.relativePath);
              if (isTargetMutationBlocked(fullPath, protectedRoots, agentTmpRoot, quarantineRoot)) {
                continue;
              }
              const measured = yield* measurePath(fullPath, scanMeasureDeadline);
              if (!measured) continue;
              const activeLocked = isInsideActiveWorkspace(fullPath);
              pushItem({
                id: pathKey(fullPath),
                path: fullPath,
                displayName: `${projectLabel}/${entry.relativePath}`,
                entryKind: measured.entryKind,
                source: "project-untracked",
                confidence: activeLocked ? "protected" : match.confidence,
                reason: activeLocked
                  ? "An active thread is currently using this workspace"
                  : match.reason,
                ruleId: activeLocked ? "protected.active-thread" : match.ruleId,
                agentHint: match.agentHint,
                projectPath: workspaceRoot,
                bytes: measured.bytes,
                fileCount: measured.fileCount,
                modifiedAt:
                  measured.modifiedAtMs !== null ? formatIsoFromMs(measured.modifiedAtMs) : null,
                canQuarantine: !activeLocked,
                canMoveToAgentTmp: !activeLocked && agentTmpRoot !== null,
              });
            }
          }
        } else {
          // Non-git project folder: only check top-level entries against high-signal rules.
          const dirents = yield* Effect.tryPromise({
            try: () => NodeFSP.readdir(workspaceRoot, { withFileTypes: true }),
            catch: () => [],
          }).pipe(Effect.orElseSucceed(() => []));
          for (const dirent of dirents) {
            if (dirent.isSymbolicLink() || STANDARD_SKIPPED_DIRECTORY_NAMES.has(dirent.name))
              continue;
            const entryKind = dirent.isDirectory() ? "directory" : "file";
            const match = classifyProjectUntrackedEntry(dirent.name, entryKind);
            if (!match || match.confidence !== "safe") continue;
            const fullPath = path.join(workspaceRoot, dirent.name);
            if (isTargetMutationBlocked(fullPath, protectedRoots, agentTmpRoot, quarantineRoot)) {
              continue;
            }
            const measured = yield* measurePath(fullPath, scanMeasureDeadline);
            if (!measured) continue;
            const activeLocked = isInsideActiveWorkspace(fullPath);
            pushItem({
              id: pathKey(fullPath),
              path: fullPath,
              displayName: `${projectLabel}/${dirent.name}`,
              entryKind: measured.entryKind,
              source: "project-untracked",
              confidence: activeLocked ? "protected" : "suspected",
              reason: activeLocked
                ? "An active thread is currently using this workspace"
                : `${match.reason} (non-Git project)`,
              ruleId: activeLocked ? "protected.active-thread" : match.ruleId,
              agentHint: match.agentHint,
              projectPath: workspaceRoot,
              bytes: measured.bytes,
              fileCount: measured.fileCount,
              modifiedAt:
                measured.modifiedAtMs !== null ? formatIsoFromMs(measured.modifiedAtMs) : null,
              canQuarantine: !activeLocked,
              canMoveToAgentTmp: !activeLocked && agentTmpRoot !== null,
            });
          }
        }
      }

      // 3. Standalone external agent scratch/temp directories
      if (restrictedProjects === null && auditSettings.scanExternalAgents && !truncated) {
        const externalCandidates: Array<{
          readonly dir: string;
          readonly agent: string;
          readonly label: string;
          readonly mode: "children" | "brain-scratch";
        }> = [
          {
            dir: path.join(homeDir, ".gemini", "antigravity", "brain"),
            agent: "agy",
            label: "Antigravity scratch",
            mode: "brain-scratch",
          },
          {
            dir: path.join(homeDir, ".claude", "debug"),
            agent: "cc",
            label: "Claude debug",
            mode: "children",
          },
          {
            dir: path.join(homeDir, ".codex", "tmp"),
            agent: "codex",
            label: "Codex tmp",
            mode: "children",
          },
          {
            dir: path.join(homeDir, ".hermes", "tmp"),
            agent: "hermes",
            label: "Hermes tmp",
            mode: "children",
          },
          {
            dir: path.join(homeDir, ".hermes", "logs"),
            agent: "hermes",
            label: "Hermes logs",
            mode: "children",
          },
          {
            dir: path.join(homeDir, ".grok", "tmp"),
            agent: "grok",
            label: "Grok tmp",
            mode: "children",
          },
          {
            dir: path.join(homeDir, ".opencode", "tmp"),
            agent: "opencode",
            label: "OpenCode tmp",
            mode: "children",
          },
        ];

        // Also scan T3-hosted Antigravity brain scratch folders under stateDir/providers/antigravity.
        const agyProvidersRoot = path.join(config.stateDir, "providers", "antigravity");
        const agyInstances = yield* Effect.tryPromise({
          try: () => NodeFSP.readdir(agyProvidersRoot, { withFileTypes: true }),
          catch: () => [],
        }).pipe(Effect.orElseSucceed(() => []));
        for (const instance of agyInstances) {
          if (!instance.isDirectory()) continue;
          externalCandidates.push({
            dir: path.join(agyProvidersRoot, instance.name, "antigravity-acp", "brain"),
            agent: "agy",
            label: "Antigravity ACP scratch",
            mode: "brain-scratch",
          });
        }

        for (const candidate of externalCandidates) {
          if (truncated) break;
          const exists = yield* fs.exists(candidate.dir).pipe(Effect.orElseSucceed(() => false));
          if (!exists) continue;
          const entries = yield* Effect.tryPromise({
            try: () => NodeFSP.readdir(candidate.dir, { withFileTypes: true }),
            catch: () => [],
          }).pipe(Effect.orElseSucceed(() => []));

          if (candidate.mode === "brain-scratch") {
            for (const convDir of entries) {
              if (!convDir.isDirectory() || convDir.isSymbolicLink()) continue;
              const scratchPath = path.join(candidate.dir, convDir.name, "scratch");
              const scratchExists = yield* fs
                .exists(scratchPath)
                .pipe(Effect.orElseSucceed(() => false));
              if (!scratchExists) continue;
              const measured = yield* measurePath(scratchPath, scanMeasureDeadline);
              if (!measured || measured.fileCount === 0) continue;
              const ageDays =
                measured.modifiedAtMs !== null ? (nowMs - measured.modifiedAtMs) / DAY_MS : 0;
              const safe = ageDays >= Math.max(1, auditSettings.agentTmpRetentionDays);
              pushItem({
                id: pathKey(scratchPath),
                path: scratchPath,
                displayName: `${candidate.label}/${convDir.name.slice(0, 8)}/scratch`,
                entryKind: "directory",
                source: "external-agent",
                confidence: safe ? "safe" : "suspected",
                reason: `${candidate.label} folder (${Math.max(0, Math.floor(ageDays))}d old)`,
                ruleId: "external.agy-scratch",
                agentHint: candidate.agent,
                projectPath: null,
                bytes: measured.bytes,
                fileCount: measured.fileCount,
                modifiedAt:
                  measured.modifiedAtMs !== null ? formatIsoFromMs(measured.modifiedAtMs) : null,
                canQuarantine: true,
                canMoveToAgentTmp: agentTmpRoot !== null,
              });
            }
          } else {
            for (const entry of entries) {
              if (entry.isSymbolicLink()) continue;
              const fullPath = path.join(candidate.dir, entry.name);
              const measured = yield* measurePath(fullPath, scanMeasureDeadline);
              if (!measured) continue;
              const ageDays =
                measured.modifiedAtMs !== null ? (nowMs - measured.modifiedAtMs) / DAY_MS : 0;
              const safe = ageDays >= Math.max(1, auditSettings.agentTmpRetentionDays);
              pushItem({
                id: pathKey(fullPath),
                path: fullPath,
                displayName: `${candidate.label}/${entry.name}`,
                entryKind: measured.entryKind,
                source: "external-agent",
                confidence: safe ? "safe" : "suspected",
                reason: `${candidate.label} artifact (${Math.max(0, Math.floor(ageDays))}d old)`,
                ruleId: `external.${candidate.agent}`,
                agentHint: candidate.agent,
                projectPath: null,
                bytes: measured.bytes,
                fileCount: measured.fileCount,
                modifiedAt:
                  measured.modifiedAtMs !== null ? formatIsoFromMs(measured.modifiedAtMs) : null,
                canQuarantine: true,
                canMoveToAgentTmp: agentTmpRoot !== null,
              });
            }
          }
        }
      }

      // 4. OS hotspots & user-configured extra scan directories (shallow, high-signal only)
      const shallowTargets: Array<{
        readonly dir: string;
        readonly label: string;
        readonly isOsTemp: boolean;
        readonly source: "hotspot" | "custom-folder";
      }> = [];

      if (restrictedProjects === null && auditSettings.scanHotspots) {
        shallowTargets.push(
          {
            dir: path.join(homeDir, "Desktop"),
            label: "Desktop",
            isOsTemp: false,
            source: "hotspot",
          },
          {
            dir: path.join(homeDir, "Downloads"),
            label: "Downloads",
            isOsTemp: false,
            source: "hotspot",
          },
          { dir: NodeOS.tmpdir(), label: "Temp", isOsTemp: true, source: "hotspot" },
        );
        if (isWindows) {
          shallowTargets.push({
            dir: "C:\\Temp",
            label: "C:\\Temp",
            isOsTemp: true,
            source: "hotspot",
          });
        }
      }

      if (restrictedProjects === null) {
        for (const extra of auditSettings.extraScanDirectories) {
          const resolved = resolveConfiguredDir(extra);
          if (resolved === null) continue;
          shallowTargets.push({
            dir: resolved,
            label: path.basename(resolved) || resolved,
            isOsTemp: false,
            source: "custom-folder",
          });
        }
      }

      const scannedShallowDirs = new Set<string>();
      for (const target of shallowTargets) {
        if (truncated) break;
        const dirKey = pathKey(target.dir);
        if (scannedShallowDirs.has(dirKey)) continue;
        scannedShallowDirs.add(dirKey);

        const exists = yield* fs.exists(target.dir).pipe(Effect.orElseSucceed(() => false));
        if (!exists) continue;
        const dirents = yield* Effect.tryPromise({
          try: () => NodeFSP.readdir(target.dir, { withFileTypes: true }),
          catch: () => [],
        }).pipe(Effect.orElseSucceed(() => []));

        for (const dirent of dirents) {
          if (truncated) break;
          if (dirent.isSymbolicLink()) continue;
          const entryKind = dirent.isDirectory() ? "directory" : "file";
          const fullPath = path.join(target.dir, dirent.name);
          if (isTargetMutationBlocked(fullPath, protectedRoots, agentTmpRoot, quarantineRoot)) {
            continue;
          }
          // Quick name check before stating/measuring whole directories
          const quickCheck = classifyHotspotEntry(dirent.name, entryKind, {
            isOsTemp: target.isOsTemp,
            ageDays: 0,
            retentionDays: auditSettings.agentTmpRetentionDays,
            source: target.source,
          });
          if (!quickCheck) continue;

          const measured = yield* measurePath(fullPath, scanMeasureDeadline);
          if (!measured) continue;
          const ageDays =
            measured.modifiedAtMs !== null ? (nowMs - measured.modifiedAtMs) / DAY_MS : 0;
          const match = classifyHotspotEntry(dirent.name, entryKind, {
            isOsTemp: target.isOsTemp,
            ageDays,
            retentionDays: auditSettings.agentTmpRetentionDays,
            source: target.source,
          });
          if (!match) continue;

          pushItem({
            id: pathKey(fullPath),
            path: fullPath,
            displayName: `${target.label}/${dirent.name}`,
            entryKind: measured.entryKind,
            source: target.source,
            confidence: match.confidence,
            reason: match.reason,
            ruleId: match.ruleId,
            agentHint: match.agentHint,
            projectPath: null,
            bytes: measured.bytes,
            fileCount: measured.fileCount,
            modifiedAt:
              measured.modifiedAtMs !== null ? formatIsoFromMs(measured.modifiedAtMs) : null,
            canQuarantine: true,
            canMoveToAgentTmp: agentTmpRoot !== null,
          });
        }
      }

      // 4. Managed AGENT_TMP_ROOT scan (aggregated by <agent>/<date>/<task>)
      if (restrictedProjects === null && agentTmpRoot !== null && !truncated) {
        const agentTmpExists = yield* fs
          .exists(agentTmpRoot)
          .pipe(Effect.orElseSucceed(() => false));
        if (agentTmpExists) {
          const agentEntries = yield* Effect.tryPromise({
            try: () => NodeFSP.readdir(agentTmpRoot, { withFileTypes: true }),
            catch: () => [],
          }).pipe(Effect.orElseSucceed(() => []));

          for (const agentEntry of agentEntries) {
            if (truncated) break;
            if (
              agentEntry.name.startsWith("_") ||
              agentEntry.isSymbolicLink() ||
              RESERVED_AGENTTMP_TOP_LEVEL_NAMES.has(agentEntry.name.toLowerCase())
            )
              continue;
            const agentDir = path.join(agentTmpRoot, agentEntry.name);
            if (!agentEntry.isDirectory()) {
              const measured = yield* measurePath(agentDir, scanMeasureDeadline);
              if (!measured) continue;
              const ageDays =
                measured.modifiedAtMs !== null ? (nowMs - measured.modifiedAtMs) / DAY_MS : 0;
              const safe = ageDays >= auditSettings.agentTmpRetentionDays;
              pushItem({
                id: pathKey(agentDir),
                path: agentDir,
                displayName: agentEntry.name,
                entryKind: measured.entryKind,
                source: "agenttmp",
                confidence: safe ? "safe" : "suspected",
                reason: safe
                  ? `Managed agenttmp file older than ${auditSettings.agentTmpRetentionDays} days`
                  : `Recent agenttmp file (${Math.max(0, Math.floor(ageDays))}d old)`,
                ruleId: "agenttmp.root-file",
                agentHint: inferAgentHintFromName(agentEntry.name),
                projectPath: null,
                bytes: measured.bytes,
                fileCount: measured.fileCount,
                modifiedAt:
                  measured.modifiedAtMs !== null ? formatIsoFromMs(measured.modifiedAtMs) : null,
                canQuarantine: true,
                canMoveToAgentTmp: false,
              });
              continue;
            }

            const dateEntries = yield* Effect.tryPromise({
              try: () => NodeFSP.readdir(agentDir, { withFileTypes: true }),
              catch: () => [],
            }).pipe(Effect.orElseSucceed(() => []));

            for (const dateEntry of dateEntries) {
              if (truncated) break;
              if (dateEntry.name.startsWith("_") || dateEntry.isSymbolicLink()) continue;
              const dateDir = path.join(agentDir, dateEntry.name);
              const looksLikeDate = /^\d{4}-\d{2}-\d{2}$/.test(dateEntry.name);
              if (dateEntry.isDirectory() && looksLikeDate) {
                const taskEntries = yield* Effect.tryPromise({
                  try: () => NodeFSP.readdir(dateDir, { withFileTypes: true }),
                  catch: () => [],
                }).pipe(Effect.orElseSucceed(() => []));
                for (const taskEntry of taskEntries) {
                  if (truncated) break;
                  if (taskEntry.isSymbolicLink()) continue;
                  const taskPath = path.join(dateDir, taskEntry.name);
                  const measured = yield* measurePath(taskPath, scanMeasureDeadline);
                  if (!measured) continue;
                  const ageDays =
                    measured.modifiedAtMs !== null ? (nowMs - measured.modifiedAtMs) / DAY_MS : 0;
                  const safe = ageDays >= auditSettings.agentTmpRetentionDays;
                  pushItem({
                    id: pathKey(taskPath),
                    path: taskPath,
                    displayName: `${agentEntry.name}/${dateEntry.name}/${taskEntry.name}`,
                    entryKind: measured.entryKind,
                    source: "agenttmp",
                    confidence: safe ? "safe" : "suspected",
                    reason: safe
                      ? `agenttmp task bundle (${Math.floor(ageDays)}d old, >= ${auditSettings.agentTmpRetentionDays}d threshold)`
                      : `Recent agenttmp task bundle (${Math.max(0, Math.floor(ageDays))}d old)`,
                    ruleId: "agenttmp.task-bundle",
                    agentHint: agentEntry.name,
                    projectPath: null,
                    bytes: measured.bytes,
                    fileCount: measured.fileCount,
                    modifiedAt:
                      measured.modifiedAtMs !== null
                        ? formatIsoFromMs(measured.modifiedAtMs)
                        : null,
                    canQuarantine: true,
                    canMoveToAgentTmp: false,
                  });
                }
              } else {
                const measured = yield* measurePath(dateDir, scanMeasureDeadline);
                if (!measured) continue;
                const ageDays =
                  measured.modifiedAtMs !== null ? (nowMs - measured.modifiedAtMs) / DAY_MS : 0;
                const safe = ageDays >= auditSettings.agentTmpRetentionDays;
                pushItem({
                  id: pathKey(dateDir),
                  path: dateDir,
                  displayName: `${agentEntry.name}/${dateEntry.name}`,
                  entryKind: measured.entryKind,
                  source: "agenttmp",
                  confidence: safe ? "safe" : "suspected",
                  reason: safe
                    ? `agenttmp entry (${Math.floor(ageDays)}d old, >= ${auditSettings.agentTmpRetentionDays}d threshold)`
                    : `Recent agenttmp entry (${Math.max(0, Math.floor(ageDays))}d old)`,
                  ruleId: "agenttmp.entry",
                  agentHint: agentEntry.name,
                  projectPath: null,
                  bytes: measured.bytes,
                  fileCount: measured.fileCount,
                  modifiedAt:
                    measured.modifiedAtMs !== null ? formatIsoFromMs(measured.modifiedAtMs) : null,
                  canQuarantine: true,
                  canMoveToAgentTmp: false,
                });
              }
            }
          }
        }
      }

      const confidenceOrder = { safe: 0, suspected: 1, protected: 2 } as const;
      items.sort((a, b) => {
        const rankDiff = confidenceOrder[a.confidence] - confidenceOrder[b.confidence];
        if (rankDiff !== 0) return rankDiff;
        return (b.bytes ?? -1) - (a.bytes ?? -1);
      });

      const counts = { safe: 0, suspected: 0, protected: 0 };
      const totalBytes = { safe: 0, suspected: 0 };
      for (const item of items) {
        counts[item.confidence] += 1;
        if (item.confidence === "safe") totalBytes.safe += item.bytes ?? 0;
        if (item.confidence === "suspected") totalBytes.suspected += item.bytes ?? 0;
      }

      return {
        scannedAt: formatIsoFromMs(nowMs),
        agentTmpRoot,
        quarantineRoot,
        items,
        counts,
        totalBytes,
        truncated,
      };
    },
  );

  const preview: DebrisAuditService["Service"]["preview"] = Effect.fn("DebrisAudit.preview")(
    function* (input) {
      const resolved = path.resolve(input.path);
      if (!path.isAbsolute(resolved)) {
        return yield* new DebrisAuditError({ message: "Path must be absolute." });
      }
      return yield* Effect.tryPromise({
        try: async (): Promise<DebrisPreviewResult> => {
          const stat = await NodeFSP.lstat(resolved);
          if (stat.isDirectory()) {
            const dirents = await NodeFSP.readdir(resolved, { withFileTypes: true });
            const children = dirents
              .slice(0, MAX_PREVIEW_CHILDREN)
              .map((d) => (d.isDirectory() ? `${d.name}/` : d.name));
            return {
              path: resolved,
              entryKind: "directory",
              bytes: null,
              textPreview: null,
              binary: false,
              children,
              truncated: dirents.length > MAX_PREVIEW_CHILDREN,
            };
          }
          const handle = await NodeFSP.open(resolved, "r");
          try {
            const buffer = Buffer.alloc(Math.min(stat.size, MAX_PREVIEW_BYTES));
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
            const slice = buffer.subarray(0, bytesRead);
            const binary = slice.includes(0);
            return {
              path: resolved,
              entryKind: "file",
              bytes: stat.size,
              textPreview: binary ? null : slice.toString("utf8"),
              binary,
              children: [],
              truncated: stat.size > MAX_PREVIEW_BYTES,
            };
          } finally {
            await handle.close();
          }
        },
        catch: (error) =>
          new DebrisAuditError({
            message: "Could not preview path.",
            detail: formatFsError(error),
          }),
      });
    },
  );

  const listQuarantine: DebrisAuditService["Service"]["listQuarantine"] = Effect.gen(function* () {
    const serverSettings = yield* settingsService.getSettings;
    const { quarantineRoot } = resolveRoots(serverSettings.debrisAudit);
    const entries = yield* readManifest(quarantineRoot);
    const existing: QuarantineEntry[] = [];
    for (const entry of entries) {
      const present = yield* fs
        .exists(entry.quarantinedPath)
        .pipe(Effect.orElseSucceed(() => false));
      if (present) existing.push(entry);
    }
    if (existing.length !== entries.length) {
      yield* writeManifest(quarantineRoot, existing).pipe(Effect.orElseSucceed(() => undefined));
    }
    existing.sort((a, b) => b.quarantinedAt.localeCompare(a.quarantinedAt));
    const totalBytes = existing.reduce((sum, entry) => sum + (entry.bytes ?? 0), 0);
    return {
      quarantineRoot,
      entries: existing,
      totalBytes,
    };
  });

  const quarantine: DebrisAuditService["Service"]["quarantine"] = Effect.fn(
    "DebrisAudit.quarantine",
  )(function* (input) {
    const nowMs = yield* Clock.currentTimeMillis;
    const serverSettings = yield* settingsService.getSettings;
    const auditSettings = serverSettings.debrisAudit;
    const { agentTmpRoot, quarantineRoot } = resolveRoots(auditSettings);
    const { protectedRoots } = yield* buildProtectedAncestors(agentTmpRoot, quarantineRoot);
    const existingManifest = yield* readManifest(quarantineRoot);

    const quarantined: QuarantineEntry[] = [];
    const failed: Array<{ path: string; reason: string }> = [];
    const datePrefix = formatDateTag(nowMs);
    const expiresAt = formatIsoFromMs(nowMs + auditSettings.quarantineRetentionDays * DAY_MS);

    for (const item of input.items) {
      const resolved = path.resolve(item.path);
      const blocked = isTargetMutationBlocked(
        resolved,
        protectedRoots,
        agentTmpRoot,
        quarantineRoot,
      );
      if (blocked !== null) {
        failed.push({ path: item.path, reason: blocked });
        continue;
      }
      const measured = yield* measurePath(resolved);
      if (measured === null) {
        failed.push({
          path: item.path,
          reason: "Path no longer exists, is a symlink, or cannot be read.",
        });
        continue;
      }

      const id = `${datePrefix}_${NodeCrypto.randomBytes(4).toString("hex")}`;
      const baseName = sanitizePathSegment(path.basename(resolved), "item");
      const targetPath = path.join(quarantineRoot, id, "payload", baseName);

      const moveResult = yield* Effect.result(moveEntrySafely(resolved, targetPath));
      if (Result.isFailure(moveResult)) {
        failed.push({
          path: item.path,
          reason: moveResult.failure.detail ?? moveResult.failure.message,
        });
        continue;
      }

      const entry: QuarantineEntry = {
        id,
        originalPath: resolved,
        quarantinedPath: targetPath,
        displayName: path.basename(resolved),
        entryKind: measured.entryKind,
        source: item.source ?? "custom-folder",
        reason: item.reason ?? "Moved to 77 quarantine",
        bytes: measured.bytes,
        quarantinedAt: formatIsoFromMs(nowMs),
        expiresAt,
      };
      quarantined.push(entry);
    }

    if (quarantined.length > 0) {
      yield* writeManifest(quarantineRoot, [...quarantined, ...existingManifest]);
    }

    return {
      quarantineRoot,
      quarantined,
      failed,
    };
  });

  const moveToAgentTmp: DebrisAuditService["Service"]["moveToAgentTmp"] = Effect.fn(
    "DebrisAudit.moveToAgentTmp",
  )(function* (input) {
    const nowMs = yield* Clock.currentTimeMillis;
    const serverSettings = yield* settingsService.getSettings;
    const auditSettings = serverSettings.debrisAudit;
    const { agentTmpRoot, quarantineRoot } = resolveRoots(auditSettings);
    if (agentTmpRoot === null) {
      return yield* new DebrisAuditError({
        message: "AGENT_TMP_ROOT is not configured.",
        detail:
          "Set AGENT_TMP_ROOT in Settings or your environment before collecting files into agenttmp.",
      });
    }
    const { protectedRoots } = yield* buildProtectedAncestors(agentTmpRoot, quarantineRoot);
    const dateFolder = formatDateTag(nowMs);
    const taskSlug = sanitizePathSegment(input.taskName ?? `tidy-${formatTimeTag(nowMs)}`, "tidy");

    const moved: Array<{ from: string; to: string }> = [];
    const failed: Array<{ path: string; reason: string }> = [];

    for (const rawPath of input.paths) {
      const resolved = path.resolve(rawPath);
      const blocked = isTargetMutationBlocked(
        resolved,
        protectedRoots,
        agentTmpRoot,
        quarantineRoot,
      );
      if (blocked !== null) {
        failed.push({ path: rawPath, reason: blocked });
        continue;
      }
      if (inside(agentTmpRoot, resolved)) {
        failed.push({ path: rawPath, reason: "Path is already inside agenttmp." });
        continue;
      }
      const measured = yield* measurePath(resolved);
      if (measured === null) {
        failed.push({ path: rawPath, reason: "Path no longer exists or cannot be read." });
        continue;
      }

      const agentSlug = sanitizePathSegment(
        input.agent ?? inferAgentHintFromName(resolved) ?? "collected",
        "collected",
      );
      const baseName = path.basename(resolved);
      const subdir = classifyAgentTmpSubdir(baseName, measured.entryKind);
      const destDir = path.join(agentTmpRoot, agentSlug, dateFolder, taskSlug, subdir);
      let destPath = path.join(destDir, baseName);
      if (yield* fs.exists(destPath).pipe(Effect.orElseSucceed(() => false))) {
        const ext = measured.entryKind === "file" ? path.extname(baseName) : "";
        const stem = ext ? baseName.slice(0, -ext.length) : baseName;
        destPath = path.join(destDir, `${stem}-${NodeCrypto.randomBytes(2).toString("hex")}${ext}`);
      }

      const moveResult = yield* Effect.result(moveEntrySafely(resolved, destPath));
      if (Result.isFailure(moveResult)) {
        failed.push({
          path: rawPath,
          reason: moveResult.failure.detail ?? moveResult.failure.message,
        });
        continue;
      }
      moved.push({ from: resolved, to: destPath });
    }

    return {
      agentTmpRoot,
      moved,
      failed,
    };
  });

  const restoreQuarantine: DebrisAuditService["Service"]["restoreQuarantine"] = Effect.fn(
    "DebrisAudit.restoreQuarantine",
  )(function* (input) {
    const serverSettings = yield* settingsService.getSettings;
    const { quarantineRoot } = resolveRoots(serverSettings.debrisAudit);
    const entries = yield* readManifest(quarantineRoot);
    const byId = new Map(entries.map((entry) => [entry.id, entry]));

    const restored: Array<{ id: string; restoredPath: string }> = [];
    const failed: Array<{ id: string; reason: string }> = [];
    const removedIds = new Set<string>();

    for (const id of input.ids) {
      const entry = byId.get(id);
      if (!entry) {
        failed.push({ id, reason: "Quarantine entry not found." });
        continue;
      }
      if (!inside(quarantineRoot, entry.quarantinedPath)) {
        failed.push({ id, reason: "Quarantine payload path is outside the quarantine root." });
        continue;
      }
      const payloadExists = yield* fs
        .exists(entry.quarantinedPath)
        .pipe(Effect.orElseSucceed(() => false));
      if (!payloadExists) {
        failed.push({ id, reason: "Quarantined files are missing on disk." });
        removedIds.add(id);
        continue;
      }
      const targetExists = yield* fs
        .exists(entry.originalPath)
        .pipe(Effect.orElseSucceed(() => false));
      if (targetExists) {
        if (input.overwrite !== true) {
          failed.push({
            id,
            reason: `Original location already exists: ${entry.originalPath}`,
          });
          continue;
        }
        yield* Effect.tryPromise({
          try: () => NodeFSP.rm(entry.originalPath, { recursive: true, force: true }),
          catch: (error) =>
            new DebrisAuditError({
              message: "Could not replace existing path before restore.",
              detail: formatFsError(error),
            }),
        });
      }

      const moveResult = yield* Effect.result(
        moveEntrySafely(entry.quarantinedPath, entry.originalPath),
      );
      if (Result.isFailure(moveResult)) {
        failed.push({
          id,
          reason: moveResult.failure.detail ?? moveResult.failure.message,
        });
        continue;
      }
      const entryContainer = path.join(quarantineRoot, entry.id);
      if (inside(quarantineRoot, entryContainer)) {
        yield* Effect.tryPromise({
          try: () => NodeFSP.rm(entryContainer, { recursive: true, force: true }),
          catch: () => undefined,
        }).pipe(Effect.orElseSucceed(() => undefined));
      }
      removedIds.add(id);
      restored.push({ id, restoredPath: entry.originalPath });
    }

    if (removedIds.size > 0) {
      yield* writeManifest(
        quarantineRoot,
        entries.filter((entry) => !removedIds.has(entry.id)),
      );
    }

    return { restored, failed };
  });

  const purgeQuarantine: DebrisAuditService["Service"]["purgeQuarantine"] = Effect.fn(
    "DebrisAudit.purgeQuarantine",
  )(function* (input) {
    const nowMs = yield* Clock.currentTimeMillis;
    const serverSettings = yield* settingsService.getSettings;
    const { quarantineRoot } = resolveRoots(serverSettings.debrisAudit);
    const entries = yield* readManifest(quarantineRoot);

    const requestedIds = input.ids ? new Set(input.ids) : null;
    const toPurge = entries.filter((entry) => {
      if (requestedIds !== null) return requestedIds.has(entry.id);
      if (input.expiredOnly === true) {
        const expMs = Date.parse(entry.expiresAt);
        return Number.isFinite(expMs) && expMs <= nowMs;
      }
      return true;
    });

    const purgedIds: string[] = [];
    const failed: Array<{ id: string; reason: string }> = [];
    let bytesFreed = 0;

    for (const entry of toPurge) {
      const container = path.join(quarantineRoot, entry.id);
      if (!inside(quarantineRoot, container) || !inside(quarantineRoot, entry.quarantinedPath)) {
        failed.push({ id: entry.id, reason: "Refused to delete path outside quarantine root." });
        continue;
      }
      const rmResult = yield* Effect.result(
        Effect.tryPromise({
          try: () => NodeFSP.rm(container, { recursive: true, force: true }),
          catch: (error) => formatFsError(error),
        }),
      );
      if (Result.isFailure(rmResult)) {
        failed.push({ id: entry.id, reason: rmResult.failure });
        continue;
      }
      purgedIds.push(entry.id);
      bytesFreed += entry.bytes ?? 0;
    }

    const purgedSet = new Set(purgedIds);
    if (purgedSet.size > 0) {
      yield* writeManifest(
        quarantineRoot,
        entries.filter((entry) => !purgedSet.has(entry.id)),
      );
    }

    return { purgedIds, bytesFreed, failed };
  });

  return {
    scan,
    preview,
    listQuarantine,
    quarantine,
    moveToAgentTmp,
    restoreQuarantine,
    purgeQuarantine,
  };
});

export const layer = Layer.effect(DebrisAuditService, make);
