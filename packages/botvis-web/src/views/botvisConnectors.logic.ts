import type {
  McpConnectorDomain,
  McpConnectorItem,
  McpConnectorProviderKind,
  McpConnectorSourceClient,
} from "@botvis/contracts";
import {
  MCP_DOMAIN_META,
  collectDomainCounts,
  filterMcpConnectors,
  getMcpDomainLabel,
  inferClientSlotExpectedDomain,
  isConnectorUnavailableInSession,
  normalizeUnavailableServerNames,
  parseKeyValueLines,
  sortConnectorsWithUnavailableFirst,
  type McpDomainMeta,
} from "@t3tools/client-runtime/mcp-connectors";

export type ConnectorProviderFilter = "all" | McpConnectorProviderKind;
export type ConnectorSourceFilter = "all" | McpConnectorSourceClient;
export type ConnectorDomainFilter = "all" | McpConnectorDomain;

export type { McpDomainMeta };
export {
  MCP_DOMAIN_META,
  collectDomainCounts,
  filterMcpConnectors,
  getMcpDomainLabel,
  inferClientSlotExpectedDomain,
  isConnectorUnavailableInSession,
  normalizeUnavailableServerNames,
  parseKeyValueLines,
  sortConnectorsWithUnavailableFirst,
};

export interface ConnectorFilterCriteria {
  readonly query: string;
  readonly providerFilter: ConnectorProviderFilter;
  readonly sourceFilter: ConnectorSourceFilter;
  readonly domainFilter?: ConnectorDomainFilter | undefined;
  readonly onlyServerNames?: ReadonlyArray<string> | undefined;
}

export function collectDetectedSourceClients(connectors: ReadonlyArray<McpConnectorItem>): Array<{
  readonly client: McpConnectorSourceClient;
  readonly label: string;
  readonly count: number;
}> {
  const counts = new Map<McpConnectorSourceClient, { label: string; count: number }>();
  for (const item of connectors) {
    const seen = new Set<McpConnectorSourceClient>();
    for (const src of item.sources) {
      if (seen.has(src.client)) continue;
      seen.add(src.client);
      const prev = counts.get(src.client);
      if (prev) {
        prev.count += 1;
      } else {
        counts.set(src.client, { label: src.clientLabel, count: 1 });
      }
    }
  }
  return [...counts.entries()]
    .map(([client, meta]) => ({ client, label: meta.label, count: meta.count }))
    .toSorted((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export function buildMcpSnippetPreview(connector: McpConnectorItem): string {
  if (connector.transport === "builtin") {
    return JSON.stringify(
      {
        connector: connector.name,
        provider: "Botvis Official",
        domain: connector.domain,
        capability: connector.capabilityCode ?? connector.category,
        tools: connector.toolNames,
      },
      null,
      2,
    );
  }
  if (connector.transport === "stdio") {
    const parts = (connector.endpointOrCommand ?? "").trim().split(/\s+/u).filter(Boolean);
    const command = parts[0] ?? "";
    const args = parts.slice(1);
    return JSON.stringify(
      {
        mcpServers: {
          [connector.name]: {
            command,
            ...(args.length > 0 ? { args } : {}),
            ...(connector.envKeys.length > 0
              ? {
                  env: Object.fromEntries(connector.envKeys.map((k) => [k, `<${k}>`])),
                }
              : {}),
          },
        },
      },
      null,
      2,
    );
  }
  return JSON.stringify(
    {
      mcpServers: {
        [connector.name]: {
          type: connector.transport,
          url: connector.endpointOrCommand ?? "",
          ...(connector.headerKeys.length > 0
            ? {
                headers: Object.fromEntries(connector.headerKeys.map((k) => [k, `<${k}>`])),
              }
            : {}),
        },
      },
    },
    null,
    2,
  );
}
