import type { McpConnectorItem } from "@botvis/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildMcpSnippetPreview,
  collectDetectedSourceClients,
  collectDomainCounts,
  filterMcpConnectors,
  normalizeUnavailableServerNames,
  parseKeyValueLines,
  sortConnectorsWithUnavailableFirst,
} from "./botvisConnectors.logic.ts";

const sampleConnectors: McpConnectorItem[] = [
  {
    id: "official:audio.tts",
    name: "botvis-tts",
    titleEn: "Text to Speech (AI Voice)",
    titleZh: "文本转语音（AI 配音）",
    descriptionEn: "Generate narration",
    descriptionZh: "生成口播配音",
    category: "capability",
    domain: "audio_speech",
    domains: ["audio_speech"],
    providerKind: "official",
    providerLabel: "Botvis Official",
    transport: "builtin",
    status: "ready",
    statusReason: null,
    endpointOrCommand: "builtin://botvis/capability/audio.tts",
    toolNames: ["botvis_text_to_speech"],
    envKeys: [],
    headerKeys: [],
    capabilityCode: "audio.tts",
    channelMode: "gateway",
    modelSummary: "minimax-speech-02",
    sources: [
      {
        client: "botvis_official",
        clientLabel: "Botvis Official",
        scope: "builtin",
        configPath: null,
        projectPath: null,
        enabled: true,
      },
    ],
    upstreamServices: [
      { brand: "minimax", name: "MiniMax", nameZh: "MiniMax" },
      { brand: "openai", name: "OpenAI Speech", nameZh: "OpenAI 协议" },
    ],
    customKeyPolicy: {
      allowCustomKey: true,
      protocol: "openai_compatible",
      protocolLabelEn: "OpenAI / MiniMax Speech Protocol",
      protocolLabelZh: "OpenAI / MiniMax 标准语音协议",
      defaultEndpointPath: "/v1/audio/speech",
      supportedAuthTypes: ["bearer", "header"],
    },
    referencedByBots: [],
    editable: false,
    detectedAt: "2026-12-24T00:00:00.000Z",
  },
  {
    id: "external:plausible",
    name: "plausible",
    titleEn: "plausible",
    titleZh: "plausible",
    descriptionEn: "Detected in Claude Code, Codex",
    descriptionZh: "已从 Claude Code、Codex 配置感知",
    category: "external_mcp",
    domain: "data_analytics",
    domains: ["data_analytics"],
    providerKind: "user",
    providerLabel: "User MCP",
    transport: "http",
    status: "ready",
    statusReason: null,
    endpointOrCommand: "https://plausible.local/mcp",
    toolNames: ["get_site_stats"],
    envKeys: [],
    headerKeys: ["Authorization"],
    capabilityCode: null,
    channelMode: null,
    modelSummary: null,
    sources: [
      {
        client: "claude",
        clientLabel: "Claude Code",
        scope: "user",
        configPath: "/Users/test/.claude.json",
        projectPath: null,
        enabled: true,
      },
      {
        client: "codex",
        clientLabel: "Codex",
        scope: "user",
        configPath: "/Users/test/.codex/config.toml",
        projectPath: null,
        enabled: true,
      },
    ],
    upstreamServices: [{ brand: "plausible", name: "Plausible", nameZh: "Plausible" }],
    customKeyPolicy: {
      allowCustomKey: true,
      protocol: "http_custom",
      protocolLabelEn: "User MCP Configuration",
      protocolLabelZh: "用户 MCP 自定义配置",
    },
    referencedByBots: [
      {
        botId: "bot-seo",
        botName: "SEO Ops",
        slotKey: "mcp.plausible",
        mode: "reused_local",
      },
    ],
    editable: false,
    detectedAt: "2026-12-24T00:00:00.000Z",
  },
];

describe("botvisConnectors.logic", () => {
  it("filters connectors by provider kind, source client, domain, and query text", () => {
    expect(
      filterMcpConnectors(sampleConnectors, {
        query: "",
        providerFilter: "official",
        sourceFilter: "all",
      }).map((c) => c.id),
    ).toEqual(["official:audio.tts"]);

    expect(
      filterMcpConnectors(sampleConnectors, {
        query: "",
        providerFilter: "all",
        sourceFilter: "codex",
      }).map((c) => c.id),
    ).toEqual(["external:plausible"]);

    expect(
      filterMcpConnectors(sampleConnectors, {
        query: "文本转语音",
        providerFilter: "all",
        sourceFilter: "all",
      }).map((c) => c.id),
    ).toEqual(["official:audio.tts"]);

    expect(
      filterMcpConnectors(sampleConnectors, {
        query: "get_site_stats",
        providerFilter: "all",
        sourceFilter: "all",
      }).map((c) => c.id),
    ).toEqual(["external:plausible"]);

    expect(
      filterMcpConnectors(sampleConnectors, {
        query: "minimax",
        providerFilter: "all",
        sourceFilter: "all",
      }).map((c) => c.id),
    ).toEqual(["official:audio.tts"]);

    expect(
      filterMcpConnectors(sampleConnectors, {
        query: "",
        providerFilter: "all",
        sourceFilter: "all",
        domainFilter: "audio_speech",
      }).map((c) => c.id),
    ).toEqual(["official:audio.tts"]);

    expect(collectDomainCounts(sampleConnectors)).toEqual([
      { domain: "audio_speech", count: 1 },
      { domain: "data_analytics", count: 1 },
    ]);
  });

  it("aggregates unique source clients with counts", () => {
    const clients = collectDetectedSourceClients(sampleConnectors);
    expect(clients.map((c) => c.client).toSorted()).toEqual(["botvis_official", "claude", "codex"]);
  });

  it("parses KEY=VALUE env/header lines and builds masked JSON snippets", () => {
    expect(parseKeyValueLines("# comment\nFOO=bar\nAuthorization=Bearer 123\ninvalid")).toEqual({
      FOO: "bar",
      Authorization: "Bearer 123",
    });

    const snippet = buildMcpSnippetPreview(sampleConnectors[1]!);
    expect(snippet).toContain('"plausible"');
    expect(snippet).toContain('"Authorization": "<Authorization>"');
  });

  it("sorts and filters session-unavailable MCP servers case-insensitively", () => {
    const unavailable = normalizeUnavailableServerNames(["Plausible", " missing "]);
    expect(
      sortConnectorsWithUnavailableFirst(sampleConnectors, unavailable).map((c) => c.id),
    ).toEqual(["external:plausible", "official:audio.tts"]);

    expect(
      filterMcpConnectors(sampleConnectors, {
        query: "",
        providerFilter: "all",
        sourceFilter: "all",
        onlyServerNames: ["Plausible"],
      }).map((c) => c.id),
    ).toEqual(["external:plausible"]);
  });
});
