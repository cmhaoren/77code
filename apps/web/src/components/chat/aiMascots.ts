import claudeMascotUrl from "~/assets/ai-mascots/claude.webp";
import deepseekMascotUrl from "~/assets/ai-mascots/deepseek.webp";
import geminiMascotUrl from "~/assets/ai-mascots/gemini.webp";
import glmMascotUrl from "~/assets/ai-mascots/glm.webp";
import gptMascotUrl from "~/assets/ai-mascots/gpt.webp";
import grokMascotUrl from "~/assets/ai-mascots/grok.webp";
import hunyuanMascotUrl from "~/assets/ai-mascots/hunyuan.webp";
import kimiMascotUrl from "~/assets/ai-mascots/kimi.webp";
import minimaxMascotUrl from "~/assets/ai-mascots/minimax.webp";
import qwenMascotUrl from "~/assets/ai-mascots/qwen.webp";
import seedMascotUrl from "~/assets/ai-mascots/seed.webp";
import stepfunMascotUrl from "~/assets/ai-mascots/stepfun.webp";

export type AiMascotId =
  | "gpt"
  | "claude"
  | "gemini"
  | "grok"
  | "deepseek"
  | "glm"
  | "qwen"
  | "kimi"
  | "minimax"
  | "stepfun"
  | "hunyuan"
  | "seed";

export interface AiMascotEntry {
  readonly id: AiMascotId;
  readonly name: string;
  readonly src: string;
  /** Primary aura tint for the model-switch summon ring, border, and sparkles. */
  readonly accent: string;
  /** Secondary highlight tint for the summon glow and nameplate. */
  readonly accentSoft: string;
}

export const AI_MASCOTS: readonly AiMascotEntry[] = [
  {
    id: "gpt",
    name: "GPT",
    src: gptMascotUrl,
    accent: "#a78bfa",
    accentSoft: "#ede9fe",
  },
  {
    id: "claude",
    name: "Claude",
    src: claudeMascotUrl,
    accent: "#f97316",
    accentSoft: "#ffedd5",
  },
  {
    id: "gemini",
    name: "Gemini",
    src: geminiMascotUrl,
    accent: "#a855f7",
    accentSoft: "#f3e8ff",
  },
  {
    id: "grok",
    name: "Grok",
    src: grokMascotUrl,
    accent: "#f59e0b",
    accentSoft: "#fef3c7",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    src: deepseekMascotUrl,
    accent: "#38bdf8",
    accentSoft: "#e0f2fe",
  },
  {
    id: "glm",
    name: "GLM",
    src: glmMascotUrl,
    accent: "#6366f1",
    accentSoft: "#e0e7ff",
  },
  {
    id: "qwen",
    name: "Qwen",
    src: qwenMascotUrl,
    accent: "#818cf8",
    accentSoft: "#eef2ff",
  },
  {
    id: "kimi",
    name: "Kimi",
    src: kimiMascotUrl,
    accent: "#c084fc",
    accentSoft: "#f5d0fe",
  },
  {
    id: "minimax",
    name: "MiniMax",
    src: minimaxMascotUrl,
    accent: "#fb7185",
    accentSoft: "#ffe4e6",
  },
  {
    id: "stepfun",
    name: "StepFun",
    src: stepfunMascotUrl,
    accent: "#0ea5e9",
    accentSoft: "#e0f2fe",
  },
  {
    id: "hunyuan",
    name: "HY",
    src: hunyuanMascotUrl,
    accent: "#ef4444",
    accentSoft: "#fee2e2",
  },
  {
    id: "seed",
    name: "Seed",
    src: seedMascotUrl,
    accent: "#7c3aed",
    accentSoft: "#ede9fe",
  },
];

const MASCOT_BY_ID: Readonly<Record<AiMascotId, AiMascotEntry>> = Object.fromEntries(
  AI_MASCOTS.map((entry) => [entry.id, entry]),
) as Record<AiMascotId, AiMascotEntry>;

const MODEL_VENDOR_PATTERNS: ReadonlyArray<readonly [AiMascotId, RegExp]> = [
  ["claude", /\b(?:claude|anthropic|opus\d*|sonnet\d*|haiku\d*)\b/i],
  ["deepseek", /\b(?:deepseek|deep-seek)\b/i],
  ["gemini", /\b(?:gemini|gemma|neon)\b|(?:^|\/)google\//i],
  ["grok", /\b(?:grok|xai|x-ai)\b/i],
  ["minimax", /\b(?:minimax|mini-max|abab\d*)\b/i],
  [
    "stepfun",
    /\b(?:stepfun|step-fun)\b|(?:^|[\s/_.-])step[\s._-]?(?:\d|r\d)[a-z0-9.]*(?:$|[\s/_.-])/i,
  ],
  [
    "hunyuan",
    /\b(?:hunyuan|tencent-hunyuan)\b|(?:^|[\s/_.-])hy[\s._-]?(?:\d|mt\d|t\d|a\d)[a-z0-9.]*(?:$|[\s/_.-])/i,
  ],
  [
    "seed",
    /\b(?:doubao|bytedance-seed)\b|^seed$|(?:^|[\s/_.-])seed(?:[\s._-]+(?:\d[a-z0-9.]*|code|oss|thinking|pro|flash|lite|vision)|\d[a-z0-9.]*)(?:$|[\s/_.-])/i,
  ],
  ["glm", /\b(?:glm\d*|chatglm\d*|zhipu|bigmodel|z-ai)\b/i],
  ["qwen", /\b(?:qwen\d*|qwq\d*|tongyi|dashscope)\b/i],
  ["kimi", /\b(?:kimi|moonshot)\b/i],
  ["gpt", /\b(?:gpt|openai|chatgpt|codex)\b|(?:^|[\s/_.-])o[134](?:$|[\s/_.-])/i],
];

function matchMascotFromText(value: string | null | undefined): AiMascotId | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  for (const [id, pattern] of MODEL_VENDOR_PATTERNS) {
    if (pattern.test(trimmed)) return id;
  }
  return null;
}

function fallbackMascotFromDriver(driverKind: string | null | undefined): AiMascotId | null {
  switch (driverKind) {
    case "claudeAgent":
      return "claude";
    case "codex":
      return "gpt";
    case "grok":
      return "grok";
    case "antigravity":
      return "gemini";
    default:
      return null;
  }
}

/**
 * Resolves the origin model vendor mascot from a selected model.
 * Inspects the model slug and display name first so multi-vendor harnesses
 * (Droid, OpenCode, Cursor, Antigravity, ACP) map to the model's true maker.
 */
export function resolveAiMascot(input: {
  readonly model?: string | null | undefined;
  readonly modelName?: string | null | undefined;
  readonly driverKind?: string | null | undefined;
}): AiMascotEntry | null {
  const id =
    matchMascotFromText(input.model) ??
    matchMascotFromText(input.modelName) ??
    fallbackMascotFromDriver(input.driverKind);
  return id ? MASCOT_BY_ID[id] : null;
}
