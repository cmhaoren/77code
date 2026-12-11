import { describe, expect, it } from "@effect/vitest";

import {
  classifyAgentTmpSubdir,
  classifyHotspotEntry,
  classifyProjectUntrackedEntry,
  inferAgentHintFromName,
  isPathIgnored,
  parseGitPorcelainUntracked,
} from "./rules.ts";

describe("debrisAudit rules", () => {
  it("classifies obvious temporary project untracked files and directories as safe", () => {
    expect(classifyProjectUntrackedEntry("debug-probe.mjs", "file")).toMatchObject({
      confidence: "safe",
      ruleId: "name.debug-prefix",
    });
    expect(classifyProjectUntrackedEntry("server.log", "file")).toMatchObject({
      confidence: "safe",
      ruleId: "ext.log",
    });
    expect(classifyProjectUntrackedEntry("screenshot-2026-12-11.png", "file")).toMatchObject({
      confidence: "safe",
      ruleId: "name.capture-media",
    });
    expect(classifyProjectUntrackedEntry("playwright-report", "directory")).toMatchObject({
      confidence: "safe",
      ruleId: "project.safe-dir",
    });
  });

  it("classifies stray top-level scripts/captures as suspected while protecting project files", () => {
    expect(classifyProjectUntrackedEntry("analyze.py", "file")).toMatchObject({
      confidence: "suspected",
      ruleId: "project.stray-top-level",
    });
    expect(classifyProjectUntrackedEntry("old-copy", "directory")).toMatchObject({
      confidence: "suspected",
      ruleId: "project.copy-dir",
    });
    expect(classifyProjectUntrackedEntry("package.json", "file")).toBeNull();
    expect(classifyProjectUntrackedEntry("tsconfig.base.json", "file")).toBeNull();
    expect(classifyProjectUntrackedEntry(".env.local", "file")).toBeNull();
    expect(classifyProjectUntrackedEntry("src/components/Button.tsx", "file")).toBeNull();
    expect(classifyProjectUntrackedEntry("node_modules/foo.log", "file")).toBeNull();
  });

  it("keeps hotspot scanning high-signal so personal documents are ignored", () => {
    expect(
      classifyHotspotEntry("invoice-2026.pdf", "file", {
        isOsTemp: false,
        ageDays: 30,
        retentionDays: 7,
        source: "hotspot",
      }),
    ).toBeNull();

    expect(
      classifyHotspotEntry("hermes-run-output", "directory", {
        isOsTemp: false,
        ageDays: 30,
        retentionDays: 7,
        source: "hotspot",
      }),
    ).toMatchObject({
      confidence: "suspected",
      agentHint: "hermes",
    });

    expect(
      classifyHotspotEntry("playwright-trace-123", "directory", {
        isOsTemp: true,
        ageDays: 10,
        retentionDays: 7,
        source: "hotspot",
      }),
    ).toMatchObject({
      confidence: "safe",
    });
  });

  it("parses git status --porcelain=v1 -z -unormal untracked entries including renames", () => {
    const stdout = [
      " M src/index.ts",
      "R  new-name.ts",
      "old-name.ts",
      "?? debug-check.ps1",
      "?? scratch/",
      "",
    ].join("\0");
    expect(parseGitPorcelainUntracked(stdout)).toEqual([
      { relativePath: "debug-check.ps1", entryKind: "file" },
      { relativePath: "scratch", entryKind: "directory" },
    ]);
  });

  it("maps files to AGENTTMP_RULE standard subdirectories and detects agent hints", () => {
    expect(classifyAgentTmpSubdir("shot.png", "file")).toBe("screenshots");
    expect(classifyAgentTmpSubdir("demo.webm", "file")).toBe("recordings");
    expect(classifyAgentTmpSubdir("trace-01.zip", "file")).toBe("traces");
    expect(classifyAgentTmpSubdir("worker.log", "file")).toBe("logs");
    expect(classifyAgentTmpSubdir("probe.ps1", "file")).toBe("scripts");
    expect(classifyAgentTmpSubdir("notes.md", "file")).toBe("misc");
    expect(classifyAgentTmpSubdir("folder", "directory")).toBe("misc");

    expect(inferAgentHintFromName("D:\\tmp\\agy-debug.log")).toBe("agy");
    expect(inferAgentHintFromName("hermes_export.json")).toBe("hermes");
    expect(inferAgentHintFromName("grok-bot-run")).toBe("grok");
  });

  it("matches ignored paths and their descendants case-insensitively on Windows", () => {
    expect(isPathIgnored("D:\\Repo\\Scratch\\a.log", ["d:\\repo\\scratch"], true)).toBe(true);
    expect(isPathIgnored("D:\\Repo\\ScratchOther\\a.log", ["d:\\repo\\scratch"], true)).toBe(false);
  });
});
