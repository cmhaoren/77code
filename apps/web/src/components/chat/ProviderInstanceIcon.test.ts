import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isMiniMaxCodeProviderIcon,
  resolveProviderInstanceAcpRegistryIconUrl,
} from "./ProviderInstanceIcon";

describe("resolveProviderInstanceAcpRegistryIconUrl", () => {
  it("uses allowlisted catalog metadata and rejects untrusted overrides", () => {
    expect(
      resolveProviderInstanceAcpRegistryIconUrl({
        driverKind: ProviderDriverKind.make("acpRegistry"),
        agentId: "kilo",
        iconUrl: "https://cdn.agentclientprotocol.com/registry/icons/kilo.svg",
      }),
    ).toBe("https://cdn.agentclientprotocol.com/registry/icons/kilo.svg");
    expect(
      resolveProviderInstanceAcpRegistryIconUrl({
        driverKind: ProviderDriverKind.make("acpRegistry"),
        agentId: "generic-agent",
        iconUrl: "https://example.com/not-official.svg",
      }),
    ).toBe("https://cdn.agentclientprotocol.com/registry/v1/latest/generic-agent.svg");
  });

  it("skips synthesized registry CDN URLs for DeepSeek Harness so the local DeepSeek icon renders", () => {
    for (const agentId of ["deepseek-harness", "dsh"]) {
      expect(
        resolveProviderInstanceAcpRegistryIconUrl({
          driverKind: ProviderDriverKind.make("acpRegistry"),
          agentId,
        }),
      ).toBeNull();
      expect(
        resolveProviderInstanceAcpRegistryIconUrl({
          driverKind: ProviderDriverKind.make("acpRegistry"),
          agentId,
          iconUrl: "https://cdn.agentclientprotocol.com/registry/icons/deepseek-harness.svg",
        }),
      ).toBe("https://cdn.agentclientprotocol.com/registry/icons/deepseek-harness.svg");
    }
  });

  it("uses the bundled official MiniMax brand icon instead of the registry letter M icon", () => {
    const driverKind = ProviderDriverKind.make("acpRegistry");
    const registryUrl = "https://cdn.agentclientprotocol.com/registry/v1/latest/minimax-code.svg";
    expect(
      isMiniMaxCodeProviderIcon({
        driverKind,
        agentId: "minimax-code",
        iconUrl: registryUrl,
      }),
    ).toBe(true);
    expect(
      resolveProviderInstanceAcpRegistryIconUrl({
        driverKind,
        agentId: "minimax-code",
        iconUrl: registryUrl,
      }),
    ).toBeNull();
    expect(
      isMiniMaxCodeProviderIcon({
        driverKind,
        iconUrl: registryUrl,
      }),
    ).toBe(true);
    expect(
      isMiniMaxCodeProviderIcon({
        driverKind,
        displayName: "MiniMax Code",
      }),
    ).toBe(true);
    expect(
      isMiniMaxCodeProviderIcon({
        driverKind,
        agentId: "factory-droid",
        displayName: "MiniMax Code",
      }),
    ).toBe(false);
  });
});
