import { describe, expect, it } from "vite-plus/test";
import {
  collectDomainCounts,
  filterMcpConnectors,
  getMcpDomainLabel,
  inferClientSlotExpectedDomain,
  parseKeyValueLines,
  type McpConnectorLike,
} from "./mcpConnectors.ts";

function makeConnector(overrides: Partial<McpConnectorLike> = {}): McpConnectorLike {
  return {
    name: "plausible",
    titleEn: "Plausible Analytics",
    titleZh: "Plausible 站点统计",
    descriptionEn: "Website analytics MCP",
    descriptionZh: "网站流量统计 MCP",
    domain: "data_analytics",
    domains: ["data_analytics"],
    providerKind: "user",
    providerLabel: "User MCP",
    transport: "http",
    endpointOrCommand: "https://analytics.example.com/mcp",
    toolNames: ["get_site_stats", "list_sites"],
    sources: [{ client: "claude", clientLabel: "Claude Code" }],
    ...overrides,
  };
}

describe("mcpConnectors shared logic", () => {
  it("filters connectors by provider, domain, source, and search query", () => {
    const list = [
      makeConnector(),
      makeConnector({
        name: "official-image",
        titleEn: "Image Gen",
        titleZh: "官方生图",
        domain: "image_design",
        domains: ["image_design"],
        providerKind: "official",
        transport: "builtin",
        toolNames: ["botvis_generate_image"],
        sources: [{ client: "botvis", clientLabel: "Botvis" }],
      }),
    ];

    expect(
      filterMcpConnectors(list, {
        query: "stats",
        providerFilter: "user",
        sourceFilter: "claude",
        domainFilter: "data_analytics",
      }).map((c) => c.name),
    ).toEqual(["plausible"]);

    expect(collectDomainCounts(list)).toEqual([
      { domain: "image_design", count: 1 },
      { domain: "data_analytics", count: 1 },
    ]);
    expect(getMcpDomainLabel("audio_speech", "zh")).toBe("音频与语音");
    expect(inferClientSlotExpectedDomain("image.generate")).toBe("image_design");
  });

  it("parses KEY=VALUE lines while ignoring blanks and comments", () => {
    expect(parseKeyValueLines("# comment\nAPI_KEY=abc123\n\nREGION=us-east\n")).toEqual({
      API_KEY: "abc123",
      REGION: "us-east",
    });
  });
});
