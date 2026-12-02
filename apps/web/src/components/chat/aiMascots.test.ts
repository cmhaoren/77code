import { describe, expect, it } from "vite-plus/test";

import { resolveAiMascot } from "./aiMascots";

describe("resolveAiMascot", () => {
  it.each([
    [
      "droid / Opus 5.5 -> claude",
      { model: "opus-5.5", modelName: "Opus 5.5", driverKind: "acp" },
      "claude",
    ],
    [
      "anthropic bedrock -> claude",
      { model: "us.anthropic.claude-sonnet-4-6", driverKind: "claudeAgent" },
      "claude",
    ],
    [
      "antigravity + claude -> claude",
      { model: "claude-opus-4-6", driverKind: "antigravity" },
      "claude",
    ],
    [
      "antigravity + 4 Neon High -> gemini",
      { model: "gemini-4-neon", modelName: "4 Neon High", driverKind: "antigravity" },
      "gemini",
    ],
    [
      "display name Neon -> gemini",
      { model: "custom-model", modelName: "4 Neon", driverKind: "acp" },
      "gemini",
    ],
    ["codex + gpt-6.1-sol -> gpt", { model: "gpt-6.1-sol", driverKind: "codex" }, "gpt"],
    ["openai o3-mini -> gpt", { model: "openai/o3-mini", driverKind: "opencode" }, "gpt"],
    ["grok -> grok", { model: "x-ai/grok-4", driverKind: "opencode" }, "grok"],
    [
      "deepseek flash -> deepseek",
      { model: "deepseek-v4.1-flash", modelName: "DeepSeek V4.1 Flash 1017", driverKind: "acp" },
      "deepseek",
    ],
    ["opencode glm -> glm", { model: "opencode-go/glm-5.3", driverKind: "opencode" }, "glm"],
    ["qwen coder -> qwen", { model: "qwen3-coder-plus", driverKind: "opencode" }, "qwen"],
    ["kimi moonshot -> kimi", { model: "moonshot/kimi-k2.5", driverKind: "opencode" }, "kimi"],
    ["single-vendor fallback codex -> gpt", { model: "default", driverKind: "codex" }, "gpt"],
    [
      "single-vendor fallback claudeAgent -> claude",
      { model: "default", driverKind: "claudeAgent" },
      "claude",
    ],
    [
      "single-vendor fallback antigravity -> gemini",
      { model: "default", driverKind: "antigravity" },
      "gemini",
    ],
    [
      "unknown multi-vendor model -> null",
      { model: "composer-1", modelName: "Composer 1", driverKind: "cursor" },
      null,
    ],
    [
      "no false o3 match inside word -> null",
      { model: "zero3-custom", driverKind: "cursor" },
      null,
    ],
  ])("%s", (_label, input, expectedId) => {
    expect(resolveAiMascot(input)?.id ?? null).toBe(expectedId);
  });
});
