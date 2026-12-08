import {
  NonNegativeInt,
  type SkillDiskLocation,
  type SkillInspectedFile,
  type SkillMatrixEntry,
  type SkillRiskLevel,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  SKILL_RISK_CHIPS,
  canInspectLocalSkill,
  formatSkillSize,
  formatTokenCount,
  selectDefaultInspectedFile,
  skillRiskTone,
} from "./skillInspector.logic";

function makeFile(
  input: Partial<SkillInspectedFile> & { readonly relativePath: string },
): SkillInspectedFile {
  return {
    relativePath: input.relativePath,
    sizeBytes: NonNegativeInt.make(input.sizeBytes ?? 0),
    estimatedTokens: NonNegativeInt.make(input.estimatedTokens ?? 0),
    isBinary: input.isBinary ?? false,
    truncated: input.truncated ?? false,
  };
}

function makeLocation(input: {
  readonly path: string;
  readonly isLink?: boolean;
}): SkillDiskLocation {
  return {
    path: input.path,
    sourceDir: "C:\\skills",
    layer: "universal",
    ownerLabel: "Universal pool",
    isLink: input.isLink ?? false,
  };
}

function makeEntry(input: {
  readonly scope: SkillMatrixEntry["scope"];
  readonly locations?: ReadonlyArray<SkillDiskLocation>;
  readonly canonicalPath?: string;
}): SkillMatrixEntry {
  return {
    name: "alpha",
    scope: input.scope,
    ownerGroupLabels: [],
    ...(input.canonicalPath === undefined ? {} : { canonicalPath: input.canonicalPath }),
    coveredEnabledCount: NonNegativeInt.make(1),
    expectedEnabledCount: NonNegativeInt.make(1),
    cells: {},
    locations: input.locations ?? [],
    hasDuplicateCopies: false,
    hasContentConflict: false,
  };
}

describe("skillRiskTone", () => {
  it("maps each risk level to its badge tone", () => {
    const expected: Record<SkillRiskLevel, string> = {
      low: "success",
      medium: "warning",
      high: "destructive",
    };
    expect(skillRiskTone("low")).toBe(expected.low);
    expect(skillRiskTone("medium")).toBe(expected.medium);
    expect(skillRiskTone("high")).toBe(expected.high);
  });
});

describe("SKILL_RISK_CHIPS", () => {
  it("lists the six permission chips in the specified order with their finding categories", () => {
    expect(SKILL_RISK_CHIPS.map((chip) => chip.key)).toEqual([
      "shellCommands",
      "scriptFiles",
      "hooks",
      "secretEnvRefs",
      "networkUrls",
      "fileWrites",
    ]);
    expect(SKILL_RISK_CHIPS.map((chip) => chip.category)).toEqual([
      "shell_command",
      "script_file",
      "hook",
      "secret_env",
      "network_url",
      "file_write",
    ]);
  });
});

describe("formatTokenCount", () => {
  it("groups whole token counts in threes", () => {
    expect(formatTokenCount(0)).toBe("0");
    expect(formatTokenCount(999)).toBe("999");
    expect(formatTokenCount(1_234)).toBe("1,234");
    expect(formatTokenCount(1_234_567)).toBe("1,234,567");
  });

  it("rounds fractions and never shows a negative estimate", () => {
    expect(formatTokenCount(12.4)).toBe("12");
    expect(formatTokenCount(12.6)).toBe("13");
    expect(formatTokenCount(-40)).toBe("0");
    expect(formatTokenCount(Number.NaN)).toBe("0");
  });
});

describe("formatSkillSize", () => {
  it("formats byte counts across units", () => {
    expect(formatSkillSize(0)).toBe("0 B");
    expect(formatSkillSize(512)).toBe("512 B");
    expect(formatSkillSize(2_048)).toBe("2.00 KB");
    expect(formatSkillSize(1_572_864)).toBe("1.50 MB");
  });
});

describe("canInspectLocalSkill", () => {
  it("allows non-builtin skills that resolve a local disk path", () => {
    expect(
      canInspectLocalSkill(
        makeEntry({ scope: "universal", locations: [makeLocation({ path: "C:\\skills\\alpha" })] }),
      ),
    ).toBe(true);
    expect(
      canInspectLocalSkill(
        makeEntry({ scope: "agent_global", canonicalPath: "C:\\skills\\alpha" }),
      ),
    ).toBe(true);
  });

  it("rejects builtin skills even when they carry a path", () => {
    expect(
      canInspectLocalSkill(
        makeEntry({
          scope: "builtin",
          locations: [makeLocation({ path: "C:\\builtin\\alpha" })],
          canonicalPath: "C:\\builtin\\alpha",
        }),
      ),
    ).toBe(false);
  });

  it("rejects non-builtin skills without any local path", () => {
    expect(canInspectLocalSkill(makeEntry({ scope: "universal" }))).toBe(false);
  });
});

describe("selectDefaultInspectedFile", () => {
  it("prefers the SKILL.md entry file wherever it sits", () => {
    const skill = makeFile({ relativePath: "SKILL.md" });
    const files = [makeFile({ relativePath: "scripts/run.sh" }), skill];
    expect(selectDefaultInspectedFile(files)).toBe(skill);
  });

  it("falls back to the first file in listing order", () => {
    const first = makeFile({ relativePath: "docs/README.md" });
    expect(selectDefaultInspectedFile([first, makeFile({ relativePath: "scripts/run.sh" })])).toBe(
      first,
    );
  });

  it("returns undefined for an empty directory", () => {
    expect(selectDefaultInspectedFile([])).toBeUndefined();
  });
});
