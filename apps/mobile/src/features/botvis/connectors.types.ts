import type { McpConnectorDomain } from "@t3tools/client-runtime/mcp-connectors";

export type MobileMcpConnectorStatus = "ready" | "requires_auth" | "needs_config" | "disabled";
export type MobileMcpConnectorTransport = "builtin" | "stdio" | "http" | "sse" | "streamable_http";
export type MobileMcpConnectorProviderKind = "official" | "user" | "managed_app";
export type MobileManagedConnectorLifecycleState =
  | "index_ready"
  | "managed_enabled"
  | "offline_or_stale"
  | "requires_auth"
  | "disabled"
  | "discovered";

export interface MobileMcpConnectorSourceRef {
  readonly client: string;
  readonly clientLabel: string;
  readonly scope: "user" | "project" | "system";
  readonly configPath: string | null;
  readonly projectPath: string | null;
  readonly serverName: string;
  readonly enabled: boolean;
  readonly toggleable?: boolean | undefined;
}

export interface MobileMcpConnectorItem {
  readonly id: string;
  readonly name: string;
  readonly titleEn: string | null;
  readonly titleZh: string | null;
  readonly descriptionEn: string | null;
  readonly descriptionZh: string | null;
  readonly category: string;
  readonly domain: McpConnectorDomain;
  readonly domains: ReadonlyArray<McpConnectorDomain>;
  readonly providerKind: MobileMcpConnectorProviderKind;
  readonly providerLabel: string;
  readonly transport: MobileMcpConnectorTransport;
  readonly status: MobileMcpConnectorStatus;
  readonly statusReason: string | null;
  readonly endpointOrCommand: string | null;
  readonly toolNames: ReadonlyArray<string>;
  readonly envKeys: ReadonlyArray<string>;
  readonly headerKeys: ReadonlyArray<string>;
  readonly capabilityCode: string | null;
  readonly sources: ReadonlyArray<MobileMcpConnectorSourceRef>;
  readonly referencedByBots: ReadonlyArray<{
    readonly botId: string;
    readonly botName: string;
    readonly slotKey: string;
  }>;
  readonly editable: boolean;
  readonly detectedAt: string;
  readonly managedLifecycleState?: MobileManagedConnectorLifecycleState | undefined;
  readonly managedConnectorId?: string | undefined;
  readonly managedConnector?: { readonly sourceRef: string | null } | undefined;
  readonly indexedToolCount?: number | undefined;
  readonly lastRefreshedAt?: string | null | undefined;
  readonly lastError?: string | null | undefined;
}

export interface MobileMcpConnectorsSummary {
  readonly total: number;
  readonly officialCount: number;
  readonly userCount: number;
  readonly managedAppCount: number;
  readonly readyCount: number;
  readonly disabledCount: number;
  readonly scannedSources: number;
  readonly duplicateGroupCount?: number | undefined;
  readonly repairIssueCount?: number | undefined;
  readonly autoFixableIssueCount?: number | undefined;
}

export interface MobileMcpConfigRepairIssue {
  readonly id: string;
  readonly kind: string;
  readonly serverName: string;
  readonly client: string;
  readonly clientLabel: string;
  readonly configPath: string;
  readonly currentCommand: string;
  readonly autoFixable?: boolean | undefined;
}

export interface MobileMcpConnectorsInventoryResponse {
  readonly connectors: ReadonlyArray<MobileMcpConnectorItem>;
  readonly summary: MobileMcpConnectorsSummary;
  readonly scannedAt: string;
  readonly repairIssues?: ReadonlyArray<MobileMcpConfigRepairIssue> | undefined;
}

export interface MobileCreateCustomMcpConnectorInput {
  readonly name: string;
  readonly description?: string | undefined;
  readonly domain?: McpConnectorDomain | undefined;
  readonly transport: "stdio" | "http" | "sse";
  readonly command?: string | undefined;
  readonly args?: ReadonlyArray<string> | undefined;
  readonly url?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly enabled?: boolean | undefined;
}
