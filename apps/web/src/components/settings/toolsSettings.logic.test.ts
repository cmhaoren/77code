import type { AgentMcpServer, AgentMcpServerSource, McpServerConfig } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  classifyMcpServerGroup,
  configOf,
  formatAgentSourcesCompact,
  formatAgentSourcesDetail,
  gatewayOffImpact,
  groupMcpServers,
  isAgentMcpServerInT3,
  mcpServerNote,
  sortAgentMcpServers,
} from "./toolsSettings.logic";

const server = (
  name: string,
  signIn: "signed-in" | "signed-out" | "no-sign-in" | "unreachable",
  unavailable?: "turned-off" | "labs-off" | "runs-locally" | "insecure-address",
) => ({ name, summary: name, signIn, ...(unavailable === undefined ? {} : { unavailable }) });

const httpConfig = (url: string): McpServerConfig => ({
  enabled: true,
  transport: { type: "http", url, headers: [] },
});

describe("tools settings", () => {
  it("reads only a server's own config entry", () => {
    expect(configOf({}, "constructor")).toBeUndefined();
    expect(
      configOf({ tracker: httpConfig("https://tracker.example/mcp") }, "tracker"),
    ).toMatchObject({ transport: { url: "https://tracker.example/mcp" } });
  });

  it("groups servers by whether T3 signs them in, treating the gateway being off as groupable", () => {
    expect(classifyMcpServerGroup(server("a", "signed-in"))).toBe("signed-in");
    expect(classifyMcpServerGroup(server("a", "signed-in", "labs-off"))).toBe("signed-in");
    expect(classifyMcpServerGroup(server("a", "signed-out"))).toBe("needs-sign-in");
    expect(classifyMcpServerGroup(server("a", "signed-out", "labs-off"))).toBe("needs-sign-in");
    expect(classifyMcpServerGroup(server("a", "signed-out", "turned-off"))).toBe("other");
    expect(classifyMcpServerGroup(server("a", "unreachable"))).toBe("other");
    expect(classifyMcpServerGroup(server("a", "no-sign-in"))).toBe("other");
  });

  it("explains a row only when its group heading doesn't", () => {
    expect(mcpServerNote(server("a", "signed-in"), undefined)).toBeNull();
    expect(mcpServerNote(server("a", "signed-in", "turned-off"), undefined)).toMatchObject({
      kind: "signed-in-turned-off",
      tone: "warning",
    });
    expect(mcpServerNote(server("a", "signed-in", "labs-off"), undefined)).toBeNull();
    expect(mcpServerNote(server("a", "signed-out"), undefined)).toBeNull();
    expect(mcpServerNote(server("a", "unreachable"), undefined)).toMatchObject({
      kind: "unreachable",
      tone: "error",
    });
    expect(
      mcpServerNote(server("a", "no-sign-in"), {
        enabled: true,
        transport: {
          type: "http",
          url: "https://a.example/mcp",
          headers: [{ name: "Authorization", value: "x", sensitive: false }],
        },
      }),
    ).toMatchObject({ kind: "headers" });
    expect(
      mcpServerNote(server("a", "no-sign-in"), httpConfig("https://a.example/mcp")),
    ).toMatchObject({ kind: "no-sign-in" });
    expect(mcpServerNote(server("a", "signed-out", "runs-locally"), undefined)).toMatchObject({
      kind: "local",
    });
  });

  it("orders groups signed-in, needs-sign-in, other, with headers only for the first two", () => {
    const grouped = groupMcpServers([
      server("zed", "signed-out"),
      server("beta", "signed-in"),
      server("alpha", "signed-in"),
      server("local", "no-sign-in", "runs-locally"),
    ]);
    expect(grouped.showGroupHeaders).toBe(true);
    expect(grouped.groups.map((group) => group.group)).toEqual([
      "signed-in",
      "needs-sign-in",
      "other",
    ]);
    expect(grouped.groups[0]!.servers.map(({ name }) => name)).toEqual(["alpha", "beta"]);

    const othersOnly = groupMcpServers([server("only", "no-sign-in")]);
    expect(othersOnly.showGroupHeaders).toBe(false);
    expect(othersOnly.groups.map((group) => group.group)).toEqual(["other"]);
  });

  it("says what turning the Labs gateway off costs", () => {
    expect(gatewayOffImpact(true, [server("a", "signed-in", "labs-off")])).toBeNull();
    expect(gatewayOffImpact(false, [])).toBeNull();
    expect(gatewayOffImpact(false, [server("a", "signed-out", "labs-off")])).toBe("sign-in");
    expect(gatewayOffImpact(false, [server("a", "signed-in", "labs-off")])).toBe("use");
    expect(
      gatewayOffImpact(false, [
        server("a", "signed-in", "labs-off"),
        server("b", "signed-out", "labs-off"),
      ]),
    ).toBe("sign-in-and-use");
    // A server the gateway isn't the reason for doesn't count.
    expect(gatewayOffImpact(false, [server("a", "signed-out", "turned-off")])).toBeNull();
  });

  it("recognizes an agent server T3 already has at the same address and variables", () => {
    const agent: AgentMcpServer = {
      name: "Tracker",
      transport: {
        type: "http",
        url: "https://tracker.example/mcp",
        headers: [{ name: "Authorization", value: "written-in-agent", sensitive: true }],
      },
      valuesToEnter: ["Authorization"],
      dropped: [],
      sources: [
        {
          agent: "Claude",
          driver: "claude" as AgentMcpServerSource["driver"],
          file: "~/.claude.json",
        },
      ],
    };
    const configs = {
      tracker: {
        enabled: true,
        transport: {
          type: "http" as const,
          url: "https://tracker.example/mcp",
          headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
        },
      },
    };
    expect(isAgentMcpServerInT3(agent, configs)).toBe(true);
    expect(isAgentMcpServerInT3(agent, { tracker: httpConfig("https://other.example/mcp") })).toBe(
      false,
    );
    // An import that picked a free name is still the same server.
    expect(
      isAgentMcpServerInT3(agent, {
        "tracker-2": configs.tracker,
      }),
    ).toBe(true);
    expect(sortAgentMcpServers([agent], {})).toHaveLength(1);
  });

  it("labels an agent's sources compactly and in full, once each", () => {
    const sources: ReadonlyArray<AgentMcpServerSource> = [
      {
        agent: "Claude",
        driver: "claude" as AgentMcpServerSource["driver"],
        file: "~/.claude.json",
      },
      {
        agent: "Codex",
        driver: "codex" as AgentMcpServerSource["driver"],
        file: "~/.codex/config.toml",
        project: "/home/me/work/tracker",
      },
      {
        agent: "Claude",
        driver: "claude" as AgentMcpServerSource["driver"],
        file: "~/.claude.json",
      },
    ];
    expect(formatAgentSourcesCompact(sources)).toBe("Claude, Codex · tracker");
    expect(formatAgentSourcesDetail(sources)).toBe(
      "Claude (~/.claude.json)\nCodex · /home/me/work/tracker (~/.codex/config.toml)",
    );
  });
});
