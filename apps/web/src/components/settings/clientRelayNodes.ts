import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

export type ClientRelayRegion = "cn" | "hk" | "global";

export interface ClientRelayNode {
  readonly id: ClientRelayRegion;
  readonly region: ClientRelayRegion;
  readonly label: string;
  readonly url: string;
}

export interface ClientRelayNodeProbeResult extends ClientRelayNode {
  readonly status: "probing" | "online" | "offline";
  readonly latencyMs: number | null;
}

export const DEFAULT_CLIENT_RELAY_NODES: ReadonlyArray<ClientRelayNode> = [
  {
    id: "cn",
    region: "cn",
    label: msg("Mainland China"),
    url: "https://botvis.youidian.com",
  },
  {
    id: "hk",
    region: "hk",
    label: msg("Hong Kong"),
    url: "https://hk-relay.botvis.dev",
  },
  {
    id: "global",
    region: "global",
    label: msg("Global"),
    url: "https://global-relay.botvis.dev",
  },
];

const DEFAULT_PROBE_TIMEOUT_MS = 3500;

export function buildRelayPingUrl(nodeUrl: string): string {
  const normalized = nodeUrl.trim().replace(/\/+$/, "");
  return `${normalized}/v1/ping`;
}

export function detectSelectedRelayRegion(
  hostInput: string,
  nodes: ReadonlyArray<ClientRelayNode> = DEFAULT_CLIENT_RELAY_NODES,
): ClientRelayRegion | null {
  const trimmed = hostInput.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
    const origin = parsed.origin.toLowerCase();
    for (const node of nodes) {
      if (new URL(node.url).origin.toLowerCase() === origin) {
        return node.region;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function applyRelayNodeToHost(currentHost: string, nodeUrl: string): string {
  const targetOrigin = nodeUrl.trim().replace(/\/+$/, "");
  const trimmed = currentHost.trim();
  if (!trimmed) {
    return targetOrigin;
  }

  try {
    const parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
    const normalizedPath = parsed.pathname.replace(/\/+$/, "");
    if (normalizedPath.startsWith("/m/") && normalizedPath.length > 3) {
      return `${targetOrigin}${normalizedPath}`;
    }
  } catch {
    // Fall through to returning targetOrigin for bare or incomplete inputs.
  }

  return targetOrigin;
}

export function pickFastestRelayNode(
  results: ReadonlyArray<ClientRelayNodeProbeResult>,
): ClientRelayNodeProbeResult | null {
  let best: ClientRelayNodeProbeResult | null = null;
  for (const item of results) {
    if (item.status !== "online" || item.latencyMs === null) {
      continue;
    }
    if (best === null || best.latencyMs === null || item.latencyMs < best.latencyMs) {
      best = item;
    }
  }
  return best;
}

export function formatClientRelayLatency(
  item: Pick<ClientRelayNodeProbeResult, "status" | "latencyMs">,
  resolve: MessageResolver = m,
): string {
  if (item.status === "probing") return resolve(msg("Testing…"));
  if (item.status === "offline" || item.latencyMs === null) return resolve(msg("Unreachable"));
  return `${Math.max(1, Math.round(item.latencyMs))} ms`;
}

export async function probeClientRelayNodes(
  nodes: ReadonlyArray<ClientRelayNode> = DEFAULT_CLIENT_RELAY_NODES,
  options?: {
    readonly fetchImpl?: typeof fetch;
    readonly timeoutMs?: number;
    readonly now?: () => number;
  },
): Promise<ReadonlyArray<ClientRelayNodeProbeResult>> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const now = options?.now ?? (() => Date.now());

  return Promise.all(
    nodes.map(async (node): Promise<ClientRelayNodeProbeResult> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const start = now();
      try {
        const response = await fetchImpl(buildRelayPingUrl(node.url), {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
        });
        const elapsed = Math.max(1, Math.round(now() - start));
        if (!response.ok) {
          return { ...node, status: "offline", latencyMs: null };
        }
        const payload = (await response.json().catch(() => null)) as { ok?: boolean } | null;
        if (payload && payload.ok === false) {
          return { ...node, status: "offline", latencyMs: null };
        }
        return { ...node, status: "online", latencyMs: elapsed };
      } catch {
        return { ...node, status: "offline", latencyMs: null };
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}
