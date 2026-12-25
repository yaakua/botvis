// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ManagedMcpConnectorRecord } from "@botvis/execution";

export const MAX_CONCURRENT_INIT = 4;
export const DEFAULT_INIT_TIMEOUT_MS = 15_000;
export const DEFAULT_IDLE_TTL_MS = 120_000;
export const DEFAULT_CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_INDEX_PAGES = 20;

export interface RawUpstreamTool {
  readonly name: string;
  readonly description?: string | undefined;
  readonly inputSchema?: unknown;
  readonly annotations?: { readonly readOnlyHint?: boolean | undefined } | undefined;
}

export interface UpstreamListToolsPage {
  readonly tools: ReadonlyArray<RawUpstreamTool>;
  readonly nextCursor?: string | undefined;
}

export interface UpstreamMcpConnection {
  readonly listToolsPage: (cursor?: string) => Promise<UpstreamListToolsPage>;
  readonly callTool: (input: {
    readonly name: string;
    readonly arguments: Record<string, unknown>;
    readonly signal?: AbortSignal | undefined;
    readonly timeoutMs?: number | undefined;
  }) => Promise<{
    readonly isError?: boolean | undefined;
    readonly content?: ReadonlyArray<Record<string, unknown>> | undefined;
    readonly structuredContent?: unknown;
  }>;
  readonly close: () => Promise<void>;
  readonly onListChanged?: ((handler: () => void) => void) | undefined;
}

export type UpstreamConnectionFactory = (input: {
  readonly connector: ManagedMcpConnectorRecord;
  readonly resolvedEnv: Record<string, string>;
  readonly resolvedHeaders: Record<string, string>;
  readonly timeoutMs: number;
}) => Promise<UpstreamMcpConnection>;

const SAFE_INHERITED_ENV = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "SYSTEMROOT",
] as const;

export function buildMinimalStdioEnv(
  explicitEnv: Readonly<Record<string, string>>,
  resolvedSecrets: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of SAFE_INHERITED_ENV) {
    const val = process.env[key];
    if (typeof val === "string" && val.length > 0) {
      out[key] = val;
    }
  }
  return { ...out, ...explicitEnv, ...resolvedSecrets };
}

/** Rejects cross-origin 3xx redirects when credentials/headers are present. */
export function createSafeMcpFetch(baseUrl: string, baseFetch: typeof fetch = fetch): typeof fetch {
  const allowedOrigin = new URL(baseUrl).origin;
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const targetUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const response = await baseFetch(input, { ...init, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new Error(`Upstream HTTP redirect (${response.status}) missing Location header.`);
      }
      const resolved = new URL(location, targetUrl);
      if (resolved.origin !== allowedOrigin) {
        throw new Error(
          `Refused cross-origin redirect from ${allowedOrigin} to ${resolved.origin}.`,
        );
      }
      return baseFetch(resolved.toString(), { ...init, redirect: "manual" });
    }
    return response;
  }) as typeof fetch;
}

export const defaultUpstreamConnectionFactory: UpstreamConnectionFactory = async ({
  connector,
  resolvedEnv,
  resolvedHeaders,
  timeoutMs,
}) => {
  const client = new Client({
    name: "botvis-mcp-gateway",
    version: "1.0.0",
  });
  let transport: StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport;

  if (connector.transport === "stdio") {
    if (!connector.command) {
      throw new Error(`Connector "${connector.name}" is missing stdio command.`);
    }
    const env = buildMinimalStdioEnv(connector.env, resolvedEnv);
    transport = new StdioClientTransport({
      command: connector.command,
      args: [...connector.args],
      env,
    });
  } else {
    if (!connector.url) {
      throw new Error(`Connector "${connector.name}" is missing HTTP URL.`);
    }
    const parsedUrl = new URL(connector.url);
    const safeFetch = createSafeMcpFetch(parsedUrl.toString());
    const requestInit: RequestInit = {
      headers: { ...connector.headers, ...resolvedHeaders },
    };
    transport =
      connector.transport === "sse"
        ? new SSEClientTransport(parsedUrl, { fetch: safeFetch, requestInit })
        : new StreamableHTTPClientTransport(parsedUrl, { fetch: safeFetch, requestInit });
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      client.connect(transport),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`MCP initialization timed out after ${timeoutMs}ms.`)),
          timeoutMs,
        );
        timer.unref?.();
      }),
    ]);
  } catch (err) {
    if (timer) clearTimeout(timer);
    await Promise.resolve(transport.close()).catch(() => undefined);
    throw err;
  }
  if (timer) clearTimeout(timer);

  return {
    listToolsPage: async (cursor) => {
      const resp = await client.listTools(cursor ? { cursor } : undefined);
      const tools = Array.isArray(resp.tools) ? (resp.tools as ReadonlyArray<RawUpstreamTool>) : [];
      return {
        tools,
        ...(typeof resp.nextCursor === "string" && resp.nextCursor.length > 0
          ? { nextCursor: resp.nextCursor }
          : {}),
      };
    },
    callTool: async ({ name, arguments: args, signal, timeoutMs: callTimeout }) => {
      const resp = (await client.callTool({ name, arguments: args }, undefined, {
        ...(signal ? { signal } : {}),
        ...(callTimeout ? { timeout: callTimeout } : {}),
      })) as {
        isError?: boolean;
        content?: ReadonlyArray<Record<string, unknown>>;
        structuredContent?: unknown;
      };
      return resp;
    },
    close: async () => {
      await Promise.resolve(client.close()).catch(() => undefined);
      await Promise.resolve(transport.close()).catch(() => undefined);
    },
    onListChanged: undefined,
  };
};

interface PoolEntry {
  readonly key: string;
  readonly connectorId: string;
  connection: UpstreamMcpConnection | null;
  connectPromise: Promise<UpstreamMcpConnection> | null;
  activeCalls: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
}

export interface ExternalMcpConnectionPoolOptions {
  readonly environmentId: string;
  readonly factory?: UpstreamConnectionFactory | undefined;
  readonly maxConcurrentInit?: number | undefined;
  readonly initTimeoutMs?: number | undefined;
  readonly idleTtlMs?: number | undefined;
  readonly scheduleTimer?:
    | ((fn: () => void, ms: number) => ReturnType<typeof setTimeout>)
    | undefined;
  readonly clearTimer?: ((timer: ReturnType<typeof setTimeout>) => void) | undefined;
}

export class ExternalMcpConnectionPool {
  private readonly environmentId: string;
  private readonly factory: UpstreamConnectionFactory;
  private readonly maxConcurrentInit: number;
  private readonly initTimeoutMs: number;
  private readonly idleTtlMs: number;
  private readonly scheduleTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
  private readonly entries = new Map<string, PoolEntry>();
  private readonly initWaiters: Array<() => void> = [];
  private activeInits = 0;
  private disposed = false;

  constructor(options: ExternalMcpConnectionPoolOptions) {
    this.environmentId = options.environmentId;
    this.factory = options.factory ?? defaultUpstreamConnectionFactory;
    this.maxConcurrentInit = options.maxConcurrentInit ?? MAX_CONCURRENT_INIT;
    this.initTimeoutMs = options.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;
    this.idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
    this.scheduleTimer =
      options.scheduleTimer ??
      ((fn, ms) => {
        const t = setTimeout(fn, ms);
        t.unref?.();
        return t;
      });
    this.clearTimer = options.clearTimer ?? ((t) => clearTimeout(t));
  }

  poolKey(input: {
    readonly connector: ManagedMcpConnectorRecord;
    readonly scopeKey: string;
    readonly sessionKey?: string | undefined;
  }): string {
    return JSON.stringify([
      this.environmentId,
      input.connector.id,
      input.connector.accountBindingId ?? "",
      input.connector.configRevision,
      input.scopeKey,
      input.sessionKey ?? "",
    ]);
  }

  private async acquireInitSlot(): Promise<void> {
    if (this.activeInits < this.maxConcurrentInit) {
      this.activeInits += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.initWaiters.push(resolve);
    });
    this.activeInits += 1;
  }

  private releaseInitSlot(): void {
    this.activeInits = Math.max(0, this.activeInits - 1);
    const next = this.initWaiters.shift();
    if (next) next();
  }

  private cancelIdleTimer(entry: PoolEntry): void {
    if (entry.idleTimer !== null) {
      this.clearTimer(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  private scheduleIdleClose(entry: PoolEntry): void {
    this.cancelIdleTimer(entry);
    if (entry.closed || entry.activeCalls > 0) return;
    entry.idleTimer = this.scheduleTimer(() => {
      entry.idleTimer = null;
      if (entry.activeCalls === 0 && !entry.closed) {
        void this.closeEntry(entry.key);
      }
    }, this.idleTtlMs);
  }

  async withConnection<T>(
    input: {
      readonly connector: ManagedMcpConnectorRecord;
      readonly scopeKey: string;
      readonly sessionKey?: string | undefined;
      readonly resolvedEnv: Record<string, string>;
      readonly resolvedHeaders: Record<string, string>;
      readonly onListChanged?: (() => void) | undefined;
    },
    fn: (conn: UpstreamMcpConnection) => Promise<T>,
  ): Promise<T> {
    if (this.disposed) {
      throw new Error("CONNECTOR_OFFLINE: connection pool is shut down.");
    }
    const key = this.poolKey(input);
    let entry = this.entries.get(key);
    if (!entry || entry.closed) {
      entry = {
        key,
        connectorId: input.connector.id,
        connection: null,
        connectPromise: null,
        activeCalls: 0,
        idleTimer: null,
        closed: false,
      };
      this.entries.set(key, entry);
    }

    this.cancelIdleTimer(entry);
    entry.activeCalls += 1;
    try {
      let conn = entry.connection;
      if (!conn) {
        if (!entry.connectPromise) {
          const targetEntry = entry;
          targetEntry.connectPromise = (async () => {
            await this.acquireInitSlot();
            try {
              const created = await this.factory({
                connector: input.connector,
                resolvedEnv: input.resolvedEnv,
                resolvedHeaders: input.resolvedHeaders,
                timeoutMs: this.initTimeoutMs,
              });
              if (input.onListChanged && created.onListChanged) {
                created.onListChanged(input.onListChanged);
              }
              if (targetEntry.closed || this.disposed) {
                await created.close().catch(() => undefined);
                throw new Error("CONNECTOR_OFFLINE: connector was disabled during initialization.");
              }
              targetEntry.connection = created;
              return created;
            } finally {
              this.releaseInitSlot();
              targetEntry.connectPromise = null;
            }
          })();
        }
        conn = await entry.connectPromise;
      }
      if (!conn) {
        throw new Error("CONNECTOR_OFFLINE: upstream connection unavailable.");
      }
      return await fn(conn);
    } finally {
      entry.activeCalls = Math.max(0, entry.activeCalls - 1);
      if (entry.closed) {
        this.entries.delete(key);
      } else if (entry.activeCalls === 0) {
        this.scheduleIdleClose(entry);
      }
    }
  }

  private async closeEntry(key: string): Promise<void> {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.closed = true;
    this.cancelIdleTimer(entry);
    this.entries.delete(key);
    const conn = entry.connection;
    entry.connection = null;
    if (conn) {
      await conn.close().catch(() => undefined);
    }
  }

  async invalidateConnector(connectorId: string): Promise<void> {
    const keys = [...this.entries.values()]
      .filter((entry) => entry.connectorId === connectorId)
      .map((entry) => entry.key);
    await Promise.all(keys.map((key) => this.closeEntry(key)));
  }

  async closeAll(): Promise<void> {
    this.disposed = true;
    const keys = [...this.entries.keys()];
    await Promise.all(keys.map((key) => this.closeEntry(key)));
  }

  activeEntryCount(): number {
    return this.entries.size;
  }
}
