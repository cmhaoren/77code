// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ThreadId,
  type OrchestrationV2ShellSnapshot,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as DebrisAudit from "./DebrisAuditService.ts";

function makeTempDir(prefix: string) {
  return Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix))),
    (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
}

function initGitRepo(cwd: string) {
  NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd });
  NodeChildProcess.execFileSync("git", ["config", "user.email", "test@example.com"], { cwd });
  NodeChildProcess.execFileSync("git", ["config", "user.name", "Test User"], { cwd });
}

function makeTestLayer(options: {
  readonly stateDir: string;
  readonly agentTmpRoot: string;
  readonly projectRoot: string;
  readonly activeThread?: boolean;
}) {
  const projectId = ProjectId.make("proj_test");
  const now = DateTime.nowUnsafe();
  const projectShell = {
    id: projectId,
    title: "demo-app",
    workspaceRoot: options.projectRoot,
    defaultModelSelection: null,
    scripts: [],
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    pinnedAt: null,
    sortOrder: 0,
    repositoryIdentity: null,
    scratch: false,
  };

  const threads: OrchestrationV2ShellSnapshot["threads"] = options.activeThread
    ? [
        {
          id: ThreadId.make("thread_busy"),
          projectId,
          title: "Busy run",
          modelSelection: { instanceId: "codex" as never, model: "gpt-5" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          pinnedAt: null,
          settledAt: null,
          settledOverride: null,
          status: "running",
          activeRunId: "run_1" as never,
          latestRunId: "run_1" as never,
          latestRunRequestedAt: now,
          latestRunStartedAt: now,
          latestRunCompletedAt: null,
          latestUserMessageAt: now,
          lastErrorClass: null,
          usageLimitResetAt: null,
          limitRecovery: null,
          pendingRuntimeRequest: null,
          pendingBackgroundTasks: [],
          lineage: {
            rootThreadId: ThreadId.make("thread_busy"),
            parentThreadId: null,
            relationshipToParent: null,
            sideChat: false,
          },
        } as unknown as OrchestrationV2ShellSnapshot["threads"][number],
      ]
    : [];

  const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
    ...DEFAULT_SERVER_SETTINGS,
    debrisAudit: {
      ...DEFAULT_SERVER_SETTINGS.debrisAudit,
      agentTmpRoot: options.agentTmpRoot,
      agentTmpRetentionDays: 7,
      quarantineRetentionDays: 7,
      scanHotspots: false,
      scanExternalAgents: false,
      extraScanDirectories: [],
      ignoredPaths: [],
    },
  });

  const projectStoreLayer = Layer.mock(ProjectStore.ProjectStoreV2)({
    listShells: () => Effect.succeed([projectShell] as never),
  });

  const projectionStoreLayer = Layer.mock(ProjectionStore.ProjectionStoreV2)({
    getShellSnapshot: () =>
      Effect.succeed({
        snapshotSequence: 0,
        projects: [],
        threads,
        archivedThreads: [],
        hasMoreArchivedThreads: false,
        olderSettledCountByProject: {},
      } as unknown as OrchestrationV2ShellSnapshot),
  });

  const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const configLayer = ServerConfig.ServerConfig.layerTest(
    options.projectRoot,
    options.stateDir,
  ).pipe(Layer.provideMerge(platformLayer));

  const baseDeps = Layer.mergeAll(
    settingsLayer,
    projectStoreLayer,
    projectionStoreLayer,
    GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer)),
  ).pipe(Layer.provideMerge(configLayer));

  return DebrisAudit.layer.pipe(Layer.provide(baseDeps));
}

describe("DebrisAuditService", () => {
  it.live(
    "scans agenttmp bundles and project untracked debris, protecting _tools and active threads",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* makeTempDir("t3-debris-scan-");
          const stateDir = NodePath.join(root, "state");
          const agentTmpRoot = NodePath.join(root, "agenttmp");
          const projectRoot = NodePath.join(root, "repo");

          yield* Effect.promise(async () => {
            await NodeFSP.mkdir(NodePath.join(agentTmpRoot, "_tools"), { recursive: true });
            await NodeFSP.writeFile(
              NodePath.join(agentTmpRoot, "_tools", "AGENTTMP_RULE.md"),
              "protected rule",
            );

            const oldTask = NodePath.join(agentTmpRoot, "agy", "2026-01-01", "old-task", "logs");
            await NodeFSP.mkdir(oldTask, { recursive: true });
            const oldLog = NodePath.join(oldTask, "run.log");
            await NodeFSP.writeFile(oldLog, "old log content");
            const oldEpochSec =
              DateTime.toEpochMillis(DateTime.makeUnsafe("2020-01-01T00:00:00.000Z")) / 1000;
            await NodeFSP.utimes(oldLog, oldEpochSec, oldEpochSec);
            await NodeFSP.utimes(
              NodePath.join(agentTmpRoot, "agy", "2026-01-01", "old-task"),
              oldEpochSec,
              oldEpochSec,
            );

            await NodeFSP.mkdir(projectRoot, { recursive: true });
            initGitRepo(projectRoot);
            await NodeFSP.writeFile(NodePath.join(projectRoot, "README.md"), "# Demo\n");
            NodeChildProcess.execFileSync("git", ["add", "README.md"], { cwd: projectRoot });
            NodeChildProcess.execFileSync("git", ["commit", "-q", "-m", "init"], {
              cwd: projectRoot,
            });

            await NodeFSP.writeFile(
              NodePath.join(projectRoot, "debug-probe.mjs"),
              "console.log(1);",
            );
            await NodeFSP.writeFile(NodePath.join(projectRoot, "notes.txt"), "scratch note");
          });

          const idleReport = yield* Effect.gen(function* () {
            const svc = yield* DebrisAudit.DebrisAuditService;
            return yield* svc.scan({});
          }).pipe(
            Effect.provide(
              makeTestLayer({ stateDir, agentTmpRoot, projectRoot, activeThread: false }),
            ),
          );

          expect(idleReport.items.some((i) => i.path.includes("_tools"))).toBe(false);
          expect(idleReport.items).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                source: "agenttmp",
                confidence: "safe",
                displayName: "agy/2026-01-01/old-task",
                canQuarantine: true,
                canMoveToAgentTmp: false,
              }),
              expect.objectContaining({
                source: "project-untracked",
                confidence: "safe",
                displayName: "demo-app/debug-probe.mjs",
                canQuarantine: true,
                canMoveToAgentTmp: true,
              }),
              expect.objectContaining({
                source: "project-untracked",
                confidence: "suspected",
                displayName: "demo-app/notes.txt",
                canQuarantine: true,
                canMoveToAgentTmp: true,
              }),
            ]),
          );

          const busyReport = yield* Effect.gen(function* () {
            const svc = yield* DebrisAudit.DebrisAuditService;
            return yield* svc.scan({});
          }).pipe(
            Effect.provide(
              makeTestLayer({ stateDir, agentTmpRoot, projectRoot, activeThread: true }),
            ),
          );

          const protectedProbe = busyReport.items.find(
            (item) => item.displayName === "demo-app/debug-probe.mjs",
          );
          expect(protectedProbe).toMatchObject({
            confidence: "protected",
            canQuarantine: false,
            canMoveToAgentTmp: false,
          });
        }),
      ),
  );

  it.live(
    "quarantines, previews, restores, purges, collects to agenttmp, and blocks protected roots",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* makeTempDir("t3-debris-actions-");
          const stateDir = NodePath.join(root, "state");
          const agentTmpRoot = NodePath.join(root, "agenttmp");
          const projectRoot = NodePath.join(root, "repo");
          const probeFile = NodePath.join(projectRoot, "debug-check.ps1");
          const shotFile = NodePath.join(projectRoot, "screenshot-login.png");

          yield* Effect.promise(async () => {
            await NodeFSP.mkdir(NodePath.join(agentTmpRoot, "_tools"), { recursive: true });
            await NodeFSP.mkdir(projectRoot, { recursive: true });
            await NodeFSP.writeFile(probeFile, "Write-Host 'hello'\n");
            await NodeFSP.writeFile(shotFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
          });

          yield* Effect.gen(function* () {
            const svc = yield* DebrisAudit.DebrisAuditService;

            // Preview text and binary
            const textPreview = yield* svc.preview({ path: probeFile });
            expect(textPreview.binary).toBe(false);
            expect(textPreview.textPreview).toContain("Write-Host");

            const binPreview = yield* svc.preview({ path: shotFile });
            expect(binPreview.binary).toBe(true);
            expect(binPreview.textPreview).toBeNull();

            // Safety guardrail blocks protected _tools and project root
            const blocked = yield* svc.quarantine({
              items: [
                { path: projectRoot, source: "project-untracked" },
                { path: NodePath.join(agentTmpRoot, "_tools"), source: "agenttmp" },
              ],
            });
            expect(blocked.quarantined).toHaveLength(0);
            expect(blocked.failed).toHaveLength(2);

            // Move file to 77 quarantine
            const quarantined = yield* svc.quarantine({
              items: [{ path: probeFile, source: "project-untracked", reason: "Debug script" }],
            });
            expect(quarantined.quarantined).toHaveLength(1);
            expect(quarantined.failed).toHaveLength(0);
            const entry = quarantined.quarantined[0]!;

            const listed = yield* svc.listQuarantine;
            expect(listed.entries.map((e) => e.id)).toEqual([entry.id]);

            // Restore back to original path
            const restored = yield* svc.restoreQuarantine({ ids: [entry.id] });
            expect(restored.restored).toEqual([{ id: entry.id, restoredPath: probeFile }]);
            const contentAfterRestore = yield* Effect.promise(() =>
              NodeFSP.readFile(probeFile, "utf8"),
            );
            expect(contentAfterRestore).toContain("Write-Host");

            // Quarantine again and permanently purge
            const reQuarantined = yield* svc.quarantine({
              items: [{ path: probeFile, source: "project-untracked" }],
            });
            const purged = yield* svc.purgeQuarantine({
              ids: [reQuarantined.quarantined[0]!.id],
            });
            expect(purged.purgedIds).toHaveLength(1);
            expect((yield* svc.listQuarantine).entries).toHaveLength(0);

            // Collect screenshot into agenttmp/collected/<date>/<task>/screenshots/
            const collected = yield* svc.moveToAgentTmp({
              paths: [shotFile],
              agent: "agy",
              taskName: "login-check",
            });
            expect(collected.moved).toHaveLength(1);
            expect(collected.moved[0]!.to).toContain(NodePath.join("agy"));
            expect(collected.moved[0]!.to).toContain(
              NodePath.join("login-check", "screenshots", "screenshot-login.png"),
            );
          }).pipe(
            Effect.provide(
              makeTestLayer({ stateDir, agentTmpRoot, projectRoot, activeThread: false }),
            ),
          );
        }),
      ),
  );
});
