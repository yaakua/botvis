import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

export type RemoteRelayMode = "auto" | "manual";

export type RemoteRelayNodeStatus =
  | "online"
  | "healthy"
  | "degraded"
  | "offline"
  | "unknown"
  | (string & {});

export interface RemoteRelayNode {
  readonly id: string;
  readonly region: string;
  readonly label: string;
  readonly url: string;
  readonly latencyMs: number | null;
  readonly status: RemoteRelayNodeStatus;
}

export interface RemoteRelayStatus {
  readonly enabled: boolean;
  readonly mode: RemoteRelayMode;
  readonly selectedRegion: string | null;
  readonly activeNode: RemoteRelayNode | null;
  readonly nodes: ReadonlyArray<RemoteRelayNode>;
  readonly publicUrl: string | null;
  readonly machineId: string | null;
  readonly connected: boolean;
  readonly error: string | null;
}

export interface RemotePairingResult {
  readonly code: string;
  readonly pairingUrl: string;
  readonly qrPayload: string;
  readonly expiresAt: string | null;
  readonly publicUrl: string | null;
}

export type RelayLatencyTone = "good" | "fair" | "slow" | "offline";

export interface RelayConnectionBadge {
  readonly tone: "connected" | "connecting" | "error" | "idle";
  readonly label: string;
}

const REGION_PRIORITY: Readonly<Record<string, number>> = {
  cn: 0,
  hk: 1,
  global: 2,
};

const DEFAULT_REGION_LABELS: Readonly<Record<string, string>> = {
  cn: msg("Mainland China (CN)"),
  hk: msg("Hong Kong (HK)"),
  global: msg("Global"),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readOptionalLatency(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.round(value);
}

function parseRelayNode(raw: unknown): RemoteRelayNode | null {
  if (!isRecord(raw)) return null;
  const region = readOptionalString(raw.region)?.toLowerCase() ?? "custom";
  const url = readOptionalString(raw.url) ?? "";
  const id = readOptionalString(raw.id) ?? (url ? `${region}:${url}` : region);
  const label = readOptionalString(raw.label) ?? resolveRelayRegionLabel(region);
  const status = readOptionalString(raw.status)?.toLowerCase() ?? "unknown";
  const latencyMs = readOptionalLatency(raw.latencyMs);

  return {
    id,
    region,
    label,
    url,
    latencyMs,
    status,
  };
}

export function resolveRelayRegionLabel(
  region: string,
  fallbackLabel?: string | null,
  resolve: MessageResolver = m,
): string {
  const trimmedFallback = fallbackLabel?.trim();
  if (trimmedFallback) return trimmedFallback;
  const normalized = region.trim().toLowerCase();
  const defaultLabel = DEFAULT_REGION_LABELS[normalized];
  if (defaultLabel) return resolve(defaultLabel);
  return region.trim() || resolve(msg("Custom"));
}

export function parseRemoteRelayStatus(raw: unknown): RemoteRelayStatus | null {
  if (!isRecord(raw)) return null;

  // Unwrap `{ status: { ... } }` envelope if present.
  const source = isRecord(raw.status) ? raw.status : raw;

  const rawNodes = Array.isArray(source.nodes) ? source.nodes : [];
  const nodes = rawNodes
    .map((entry) => parseRelayNode(entry))
    .filter((entry): entry is RemoteRelayNode => entry !== null);

  const activeNode = parseRelayNode(source.activeNode);
  const rawMode = readOptionalString(source.mode)?.toLowerCase();
  const mode: RemoteRelayMode = rawMode === "manual" ? "manual" : "auto";
  const selectedRegion =
    readOptionalString(source.selectedRegion)?.toLowerCase() ?? activeNode?.region ?? null;
  const publicUrl = readOptionalString(source.publicUrl);
  const machineId = readOptionalString(source.machineId);
  const error = readOptionalString(source.error) ?? readOptionalString(source.lastError);

  const legacyStatus = readOptionalString(source.status)?.toLowerCase();
  const connected =
    typeof source.connected === "boolean"
      ? source.connected
      : legacyStatus === "connected" || legacyStatus === "online";
  const enabled =
    typeof source.enabled === "boolean"
      ? source.enabled
      : connected || nodes.length > 0 || publicUrl !== null || legacyStatus !== "disabled";

  return {
    enabled,
    mode,
    selectedRegion,
    activeNode,
    nodes,
    publicUrl,
    machineId,
    connected,
    error,
  };
}

export function parseRemotePairingResult(raw: unknown): RemotePairingResult | null {
  if (!isRecord(raw)) return null;
  const code = readOptionalString(raw.code);
  const pairingUrl = readOptionalString(raw.pairingUrl);
  const qrPayload = readOptionalString(raw.qrPayload) ?? pairingUrl;
  if (!code && !pairingUrl) return null;

  return {
    code: code ?? "",
    pairingUrl: pairingUrl ?? "",
    qrPayload: qrPayload ?? "",
    expiresAt: readOptionalString(raw.expiresAt),
    publicUrl: readOptionalString(raw.publicUrl),
  };
}

export function isRelayNodeAvailable(node: Pick<RemoteRelayNode, "status" | "latencyMs">): boolean {
  const normalized = node.status.toLowerCase();
  if (normalized === "offline" || normalized === "error" || normalized === "unreachable") {
    return false;
  }
  return normalized === "online" || normalized === "healthy" || node.latencyMs !== null;
}

export function sortRelayNodes(
  nodes: ReadonlyArray<RemoteRelayNode>,
  activeNodeId?: string | null,
): ReadonlyArray<RemoteRelayNode> {
  return [...nodes].toSorted((left, right) => {
    const leftAvailable = isRelayNodeAvailable(left);
    const rightAvailable = isRelayNodeAvailable(right);
    if (leftAvailable !== rightAvailable) {
      return leftAvailable ? -1 : 1;
    }

    const leftLatency = left.latencyMs ?? Number.POSITIVE_INFINITY;
    const rightLatency = right.latencyMs ?? Number.POSITIVE_INFINITY;
    if (leftLatency !== rightLatency) {
      return leftLatency - rightLatency;
    }

    if (activeNodeId) {
      const leftActive = left.id === activeNodeId;
      const rightActive = right.id === activeNodeId;
      if (leftActive !== rightActive) {
        return leftActive ? -1 : 1;
      }
    }

    const leftPriority = REGION_PRIORITY[left.region.toLowerCase()] ?? 99;
    const rightPriority = REGION_PRIORITY[right.region.toLowerCase()] ?? 99;
    if (leftPriority !== rightPriority) {
      return leftPriority - rightPriority;
    }

    return left.label.localeCompare(right.label);
  });
}

export function classifyRelayLatency(latencyMs: number | null, status: string): RelayLatencyTone {
  const normalized = status.toLowerCase();
  if (
    normalized === "offline" ||
    normalized === "error" ||
    normalized === "unreachable" ||
    latencyMs === null ||
    latencyMs < 0
  ) {
    return "offline";
  }
  if (latencyMs <= 80) return "good";
  if (latencyMs <= 200) return "fair";
  return "slow";
}

export function formatRelayLatency(
  latencyMs: number | null,
  status: string,
  resolve: MessageResolver = m,
): string {
  const normalized = status.toLowerCase();
  if (normalized === "offline" || normalized === "error" || normalized === "unreachable") {
    return resolve(msg("Offline"));
  }
  if (latencyMs === null || latencyMs < 0) {
    return "--";
  }
  return `${Math.round(latencyMs)} ms`;
}

export function resolveRelayConnectionBadge(
  status: RemoteRelayStatus | null,
  resolve: MessageResolver = m,
): RelayConnectionBadge {
  if (!status || !status.enabled) {
    return { tone: "idle", label: resolve(msg("Disabled")) };
  }
  if (status.error && !status.connected) {
    return { tone: "error", label: resolve(msg("Connection error")) };
  }
  if (status.connected) {
    return { tone: "connected", label: resolve(msg("Connected")) };
  }
  return { tone: "connecting", label: resolve(msg("Connecting")) };
}

export function formatPairingCodeDisplay(code: string): string {
  const compact = code.replace(/[\s-]+/gu, "").toUpperCase();
  if (compact.length < 8) return code.trim();
  const groups: string[] = [];
  for (let index = 0; index < compact.length; index += 4) {
    groups.push(compact.slice(index, index + 4));
  }
  return groups.join("-");
}

export function resolveRelayApiUrl(httpBaseUrl: string | null | undefined, path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const trimmedBase = httpBaseUrl?.trim();
  if (!trimmedBase) {
    return normalizedPath;
  }
  return `${trimmedBase.replace(/\/+$/u, "")}${normalizedPath}`;
}
