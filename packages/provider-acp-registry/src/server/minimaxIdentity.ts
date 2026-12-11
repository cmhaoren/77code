import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import type * as Path from "effect/Path";

import type { AcpRegistrySettings } from "../settings.ts";

const MINIMAX_BINARY_NAME = /^(?:minimax(?:-code)?|mcode)(?:\.cmd|\.exe|\.bat)?$/iu;
const MINIMAX_ENTRYPOINT_ARG = /(?:^|[\\/])@minimax-ai[\\/]code[\\/]/iu;
const MINIMAX_REGISTRY_AGENT_ID = /^(?:minimax-code|minimax|mcode)$/iu;

function executableBasename(command: string): string {
  return command.trim().split(/[\\/]/u).pop() ?? "";
}

/**
 * Identify MiniMax Code (`minimax-code` / `mcode` CLI or unwrapped
 * `@minimax-ai/code` entrypoint).
 */
function isMiniMaxCodeCommand(
  commandPath: string,
  resolvedCommand?: string,
  args?: ReadonlyArray<string>,
): boolean {
  for (const candidate of [commandPath, resolvedCommand]) {
    if (!candidate) continue;
    const base = executableBasename(candidate);
    if (MINIMAX_BINARY_NAME.test(base)) return true;
  }
  return args?.some((arg) => MINIMAX_ENTRYPOINT_ARG.test(arg)) ?? false;
}

/** Identify an ACP Registry configuration targeting MiniMax Code. */
export function isMiniMaxCodeInstance(
  settings: Pick<AcpRegistrySettings, "source" | "agentId" | "commandPath" | "commandArgs">,
): boolean {
  if (settings.source === "local") {
    return isMiniMaxCodeCommand(settings.commandPath, undefined, settings.commandArgs);
  }
  return MINIMAX_REGISTRY_AGENT_ID.test(settings.agentId.trim());
}

/**
 * Resolve MiniMax Code's local runtime data directory.
 *
 * Matches `@minimax-ai/code`: `MINIMAX_DATA_DIR`, then `MAVIS_DATA_DIR`,
 * falling back to `~/.minimax`.
 */
export function resolveMiniMaxDataDir(
  environment: NodeJS.ProcessEnv,
  homeDirectory: string,
  path: Path.Path,
): string {
  const configured =
    environment["MINIMAX_DATA_DIR"]?.trim() || environment["MAVIS_DATA_DIR"]?.trim();
  if (configured) {
    return path.resolve(expandHomePath(configured, homeDirectory));
  }
  return path.join(homeDirectory, ".minimax");
}

export function resolveMiniMaxRuntimeStateDbPath(dataDir: string, path: Path.Path): string {
  return path.join(dataDir, "v2", "sqlite", "runtime-state.sqlite");
}
