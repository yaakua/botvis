// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import type { BotProfile, ManagedConnectorLifecycleState } from "@botvis/contracts";
import {
  SecretAccessDeniedError,
  getSecretExpirationInfo,
  makeExternalToolId,
  type IndexedToolRecord,
  type ManagedMcpConnectorRecord,
} from "@botvis/execution";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { McpSchema } from "effect/ai";
import {
  McpInvocationContext,
  ProjectStoreV2,
  ThreadManagementService,
  makeToolResultStore,
  tokenizeSearchQuery,
  type ExternalSearchCandidate,
  type ExternalToolDescribeResult,
  type ExternalToolGateway,
  type ToolResultStore,
} from "../../../../apps/server/src/extensionApi.ts";
import type {
  ToolPreflight,
  PreflightBlock,
} from "../../../../apps/server/src/mcp/ToolPreflight.ts";
import { makeToolMemoryDiscovery } from "./toolMemory.ts";
import { classifyMcpConnectorDomain } from "../mcpConnectors.ts";
import type { BotvisControlPlane } from "../runtime.ts";
import {
  DEFAULT_CATALOG_TTL_MS,
  ExternalMcpConnectionPool,
  MAX_INDEX_PAGES,
  type RawUpstreamTool,
  type UpstreamConnectionFactory,
} from "./connectionPool.ts";
import {
  MAX_CONNECTOR_INDEX_BYTES,
  sanitizeExternalDescription,
  sanitizeExternalToolSchema,
  validateToolArguments,
} from "./schemaValidator.ts";

export const SELF_MCP_SERVER_NAMES = new Set([
  "t3-code",
  "t3-code-direct",
  "t3_code_direct",
  "botvis-mcp",
  "botvis-core",
  "acp-mcp-stdio-bridge",
]);

export function isLoopbackBotvisMcpTarget(input: {
  readonly name?: string | null | undefined;
  readonly url?: string | null | undefined;
  readonly command?: string | null | undefined;
  readonly args?: ReadonlyArray<string> | undefined;
}): boolean {
  const lowerName = (input.name ?? "").trim().toLowerCase();
  if (SELF_MCP_SERVER_NAMES.has(lowerName)) return true;
  const url = (input.url ?? "").trim();
  if (url) {
    try {
      const parsed = new URL(url);
      const isLocal =
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "::1" ||
        parsed.hostname === "[::1]";
      if (isLocal && (parsed.pathname === "/mcp" || parsed.pathname === "/api/mcp")) {
        return true;
      }
    } catch {
      // Ignore malformed URLs here; validated separately.
    }
  }
  const cmdLine = [input.command ?? "", ...(input.args ?? [])].join(" ").toLowerCase();
  if (cmdLine.includes("acp-mcp-stdio-bridge") || cmdLine.includes("acp-mcp-call")) {
    return true;
  }
  return false;
}

export function makeManagedAppToolId(appSlug: string, upstreamToolName: string): string {
  const digest = NodeCrypto.createHash("sha256")
    .update(JSON.stringify(["managed_app", appSlug, upstreamToolName]))
    .digest("hex")
    .slice(0, 16);
  return `app_${digest}`;
}

export function computeConnectorScopeKey(input: {
  readonly environmentId: string;
  readonly connector: Pick<
    ManagedMcpConnectorRecord,
    "accountBindingId" | "accessPolicy" | "ownerBotId" | "allowedBotIds"
  >;
}): string {
  const account = input.connector.accountBindingId ?? "default";
  const accessScope =
    input.connector.accessPolicy === "owner_only"
      ? `owner:${input.connector.ownerBotId ?? "none"}`
      : input.connector.accessPolicy === "allowlist"
        ? `allow:${[...input.connector.allowedBotIds].sort().join(",")}`
        : "workspace";
  return `${input.environmentId}::${account}::${accessScope}`;
}

export interface GatewayCallerInfo {
  readonly environmentId: string;
  readonly threadId: string;
  readonly botId: string | null;
  readonly bot: BotProfile | null;
  readonly projectId: string | null;
  readonly sessionId?: string | undefined;
  readonly taskId?: string | undefined;
  readonly isProjectThread: boolean;
  readonly isBatchOrScheduled: boolean;
  readonly isLinkedCaller: boolean;
  readonly requiresApproval: boolean;
}

export interface IndexRefreshResult {
  readonly ok: boolean;
  readonly connectorId: string;
  readonly lifecycleState: ManagedConnectorLifecycleState;
  readonly indexedToolCount: number;
  readonly generation?: number | undefined;
  readonly code?: string | undefined;
  readonly error?: string | undefined;
}

export interface ApprovalCheckInput {
  readonly caller: GatewayCallerInfo;
  readonly toolId: string;
  readonly toolName: string;
  readonly schemaVersion: string;
  readonly canonicalArgsHash: string;
  readonly requiresSecretApproval: boolean;
  readonly isMutating: boolean;
}

export type ApprovalGrantChecker = (input: ApprovalCheckInput) => boolean;

export interface BotvisExternalMcpGatewayOptions {
  readonly environmentId?: string | undefined;
  readonly factory?: UpstreamConnectionFactory | undefined;
  readonly maxConcurrentInit?: number | undefined;
  readonly initTimeoutMs?: number | undefined;
  readonly idleTtlMs?: number | undefined;
  readonly catalogTtlMs?: number | undefined;
  readonly scheduleTimer?:
    | ((fn: () => void, ms: number) => ReturnType<typeof setTimeout>)
    | undefined;
  readonly clearTimer?: ((timer: ReturnType<typeof setTimeout>) => void) | undefined;
  readonly preflight?: ToolPreflight | undefined;
  readonly toolHints?: boolean | undefined;
  readonly approvalGrantChecker?: ApprovalGrantChecker | undefined;
  readonly now?: (() => Date) | undefined;
  readonly callTimeoutMs?: number | undefined;
}

interface SecretResolutionBundle {
  readonly ok: true;
  readonly env: Record<string, string>;
  readonly headers: Record<string, string>;
  readonly requiresApproval: boolean;
  readonly redact: (text: string) => string;
}

interface SecretResolutionFailure {
  readonly ok: false;
  readonly code: "AUTH_EXPIRED" | "TOOL_UNAVAILABLE";
  readonly message: string;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const rec = value as Record<string, unknown>;
  return `{${Object.keys(rec)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`)
    .join(",")}}`;
}

function projectSchemaFieldPath(
  schema: Record<string, unknown>,
  fieldPath: string | undefined,
): { readonly schema: Record<string, unknown>; readonly truncated: boolean } {
  if (!fieldPath || !fieldPath.trim()) {
    return { schema, truncated: false };
  }
  const segments = fieldPath
    .split(".")
    .map((s) => s.trim())
    .filter(Boolean);
  let cur: unknown = schema;
  for (const seg of segments) {
    if (cur === null || typeof cur !== "object" || Array.isArray(cur)) {
      return {
        schema: { type: "object", properties: {}, required: schema.required ?? [] },
        truncated: false,
      };
    }
    const obj = cur as Record<string, unknown>;
    const props =
      obj.properties && typeof obj.properties === "object" && !Array.isArray(obj.properties)
        ? (obj.properties as Record<string, unknown>)
        : undefined;
    cur = props && seg in props ? props[seg] : obj[seg];
  }
  const resolved =
    cur && typeof cur === "object" && !Array.isArray(cur)
      ? (cur as Record<string, unknown>)
      : { type: "unknown" };
  return {
    schema: {
      ...resolved,
      ...(Array.isArray(schema.required) ? { rootRequired: schema.required } : {}),
    },
    truncated: false,
  };
}

function buildCompactError(code: string, message: string): McpSchema.CallToolResult {
  return new McpSchema.CallToolResult({
    isError: true,
    structuredContent: { error: { code, message } },
    content: [{ type: "text", text: `${code}: ${message}` }],
  });
}

function preflightError(block: PreflightBlock) {
  return new McpSchema.CallToolResult({
    isError: true,
    structuredContent: block,
    content: [{ type: "text", text: JSON.stringify(block) }],
  });
}

function extractSecretRef(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith("secret://")) return trimmed;
  return null;
}

export class BotvisExternalMcpGateway {
  private readonly cp: BotvisControlPlane;
  private readonly now: () => Date;
  private readonly catalogTtlMs: number;
  private readonly callTimeoutMs: number;
  private readonly preflight: ToolPreflight | undefined;
  private readonly discoverMemoryHints: ExternalToolGateway["discoverMemoryHints"];
  private readonly approvalGrantChecker: ApprovalGrantChecker | undefined;
  private readonly pool: ExternalMcpConnectionPool;
  private readonly inflightRefreshes = new Map<string, Promise<IndexRefreshResult>>();
  private environmentId: string;
  private resultStore: ToolResultStore["Service"];

  constructor(cp: BotvisControlPlane, options: BotvisExternalMcpGatewayOptions = {}) {
    this.cp = cp;
    this.now = options.now ?? (() => cp.nowDate());
    this.environmentId = options.environmentId ?? "local";
    this.catalogTtlMs = options.catalogTtlMs ?? DEFAULT_CATALOG_TTL_MS;
    this.callTimeoutMs = options.callTimeoutMs ?? 30_000;
    this.preflight = options.preflight;
    this.discoverMemoryHints =
      options.toolHints === false ? undefined : makeToolMemoryDiscovery(cp);
    this.approvalGrantChecker = options.approvalGrantChecker;
    this.pool = new ExternalMcpConnectionPool({
      environmentId: this.environmentId,
      factory: options.factory,
      maxConcurrentInit: options.maxConcurrentInit,
      initTimeoutMs: options.initTimeoutMs,
      idleTtlMs: options.idleTtlMs,
      scheduleTimer: options.scheduleTimer,
      clearTimer: options.clearTimer,
    });
    this.resultStore = Effect.runSync(makeToolResultStore);
  }

  bindRuntime(input: {
    readonly environmentId?: string | undefined;
    readonly resultStore?: ToolResultStore["Service"] | undefined;
  }): void {
    if (input.environmentId) {
      this.environmentId = input.environmentId;
    }
    if (input.resultStore) {
      this.resultStore = input.resultStore;
    }
  }

  getResultStore(): ToolResultStore["Service"] {
    return this.resultStore;
  }

  getEnvironmentId(): string {
    return this.environmentId;
  }

  private resolveCallerFromThreadId(
    threadId: string | undefined,
    opts?: {
      readonly envId?: string | undefined;
      readonly isLinkedCaller?: boolean | undefined;
      readonly requiresApproval?: boolean | undefined;
    },
  ): GatewayCallerInfo | null {
    const raw = (threadId ?? "").trim();
    if (!raw) return null;
    const envId = opts?.envId ?? this.environmentId;
    const isBatchOrScheduled =
      raw.includes("conv_sched_") ||
      raw.startsWith("botvis:task:") ||
      raw.startsWith("botvis:batch:");

    let botId: string | null = null;
    let projectId: string | null = null;
    let isProjectThread = false;

    if (raw.startsWith("botvis:conv:")) {
      const convId = raw.slice("botvis:conv:".length).split(":")[0] ?? "";
      const conv = this.cp.store.inbox.getConversation(convId);
      if (conv?.botId) {
        botId = conv.botId;
        projectId = conv.projectId ?? null;
      }
    } else if (raw.startsWith("botvis:task:")) {
      const taskId = raw.slice("botvis:task:".length);
      const task = this.cp.store.inbox.getTask(taskId);
      if (task?.assignedBotId) {
        botId = task.assignedBotId;
        projectId = task.primaryProjectId ?? null;
      }
    } else {
      const conv = this.cp.store.inbox.getConversation(raw);
      if (conv?.botId) {
        botId = conv.botId;
        projectId = conv.projectId ?? null;
      } else {
        const matchedBot = this.cp.store
          .listBots()
          .find((b) => (b.tags ?? []).includes(`host-thread:${raw}`));
        if (matchedBot) {
          botId = matchedBot.id;
        }
      }
    }

    const bot = botId ? this.cp.store.getBot(botId) : null;
    if (!botId && !raw.startsWith("botvis:")) {
      const allProjects = this.cp.store.listProjects();
      const matched = allProjects.find((p) => raw === p.id || raw.includes(p.id));
      projectId = matched?.id ?? null;
      isProjectThread = matched !== undefined;
    }

    return {
      environmentId: envId,
      threadId: raw,
      botId: bot ? bot.id : botId,
      bot,
      projectId,
      isProjectThread,
      isBatchOrScheduled,
      isLinkedCaller: opts?.isLinkedCaller === true,
      requiresApproval: opts?.requiresApproval === true,
    };
  }

  private resolveCallerEffect = Effect.fnUntraced(function* (
    this: BotvisExternalMcpGateway,
    threadId: string,
  ) {
    const invOpt = yield* Effect.serviceOption(McpInvocationContext);
    const inv = Option.getOrUndefined(invOpt);
    const envId = inv?.environmentId ? String(inv.environmentId) : this.environmentId;
    const isLinkedCaller = inv?.client?.linked === true;
    const runtimeMode = inv?.client?.narrowedTo?.runtimeMode;
    const requiresApproval = runtimeMode === "approval-required";

    const base = this.resolveCallerFromThreadId(threadId, {
      envId,
      isLinkedCaller,
      requiresApproval,
    });
    if (!base) return null;

    if (!base.botId && !threadId.startsWith("botvis:")) {
      const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
      const projectStoreOpt = yield* Effect.serviceOption(ProjectStoreV2);
      if (Option.isSome(threadsOpt)) {
        const shell = yield* threadsOpt.value
          .getThreadShell(threadId as never)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell && String(shell.projectId) !== "botvis-chat-project") {
          let workspaceRoot: string | null = null;
          if (Option.isSome(projectStoreOpt)) {
            const projOpt = yield* projectStoreOpt.value
              .get(shell.projectId)
              .pipe(Effect.orElseSucceed(() => Option.none()));
            if (Option.isSome(projOpt)) workspaceRoot = projOpt.value.workspaceRoot;
          }
          const matchedProject =
            this.cp.store.listProjects().find((p) => p.id === String(shell.projectId)) ??
            (workspaceRoot
              ? this.cp.store
                  .listProjects()
                  .find((p) => p.workspaceRoot === workspaceRoot || p.realPath === workspaceRoot)
              : undefined);
          return {
            ...base,
            projectId: matchedProject?.id ?? String(shell.projectId),
            isProjectThread: true,
          };
        }
      }
      if (!base.isProjectThread) {
        return null;
      }
    }
    return base;
  });

  canCallerAccessConnector(
    connector: ManagedMcpConnectorRecord,
    caller: GatewayCallerInfo | null,
  ): boolean {
    if (!caller) return false;
    if (!connector.enabled || !connector.trusted) return false;
    if (connector.accessPolicy === "owner_only") {
      return Boolean(caller.botId && connector.ownerBotId === caller.botId);
    }
    if (connector.accessPolicy === "allowlist") {
      return Boolean(caller.botId && connector.allowedBotIds.includes(caller.botId));
    }
    return true;
  }

  private isConnectorBoundToBot(
    connector: ManagedMcpConnectorRecord,
    bot: BotProfile | null,
  ): boolean {
    if (!bot?.connectorBindings) return false;
    for (const binding of Object.values(bot.connectorBindings)) {
      if (binding.mode === "deferred_lazy") continue;
      const tid = binding.targetId?.trim() ?? "";
      const raw = tid.startsWith("mcp:") ? tid.slice("mcp:".length) : tid;
      if (
        raw === connector.id ||
        raw.toLowerCase() === connector.name.toLowerCase() ||
        binding.targetLabel?.toLowerCase() === connector.name.toLowerCase()
      ) {
        return true;
      }
    }
    return false;
  }

  private resolveSecretsForConnector(
    connector: ManagedMcpConnectorRecord,
    caller: { readonly botId: string | null; readonly projectId: string | null },
    mode: "index" | "call",
  ): SecretResolutionBundle | SecretResolutionFailure {
    const env: Record<string, string> = {};
    const headers: Record<string, string> = {};
    const secretValues: string[] = [];
    let requiresApproval = false;

    const entries: Array<{
      readonly targetKind: "env" | "header";
      readonly key: string;
      readonly secretRef: string;
    }> = [];

    for (const [bindKey, ref] of Object.entries(connector.secretBindings)) {
      if (!ref) continue;
      if (bindKey.startsWith("header:")) {
        entries.push({
          targetKind: "header",
          key: bindKey.slice("header:".length),
          secretRef: ref,
        });
      } else {
        entries.push({ targetKind: "env", key: bindKey, secretRef: ref });
      }
    }
    for (const [envKey, val] of Object.entries(connector.env)) {
      const ref = extractSecretRef(val);
      if (ref) entries.push({ targetKind: "env", key: envKey, secretRef: ref });
    }
    for (const [hdrKey, val] of Object.entries(connector.headers)) {
      const ref = extractSecretRef(val);
      if (ref) entries.push({ targetKind: "header", key: hdrKey, secretRef: ref });
    }

    for (const item of entries) {
      try {
        const meta = this.cp.vault.getSecretMetadata(item.secretRef);
        if (!meta) {
          return {
            ok: false,
            code: "AUTH_EXPIRED",
            message: `Required Vault secret "${item.secretRef}" is missing.`,
          };
        }
        if (getSecretExpirationInfo(meta.expiresAt, this.now()).isExpired) {
          this.cp.store.toolGateway.setConnectorStatus(connector.id, {
            lifecycleState: "requires_auth",
            lastError: "AUTH_EXPIRED: bound Vault secret has expired and needs renewal.",
          });
          return {
            ok: false,
            code: "AUTH_EXPIRED",
            message: `Bound Vault secret "${meta.key}" has expired and needs renewal in Secret Vault.`,
          };
        }
        if (meta.requireApproval) {
          requiresApproval = true;
        }
        const resolved = this.cp.vault.resolveSecretForRuntime({
          secretRef: item.secretRef,
          botId: caller.botId,
          projectId: caller.projectId,
          actor: `mcp-gateway:${mode}:${connector.name}`,
          approved: mode === "index" ? meta.requireApproval : true,
        });
        secretValues.push(resolved.value);
        if (item.targetKind === "header") {
          headers[item.key] = resolved.value;
        } else {
          env[item.key] = resolved.value;
        }
      } catch (err) {
        if (err instanceof SecretAccessDeniedError) {
          if (err.code === "SECRET_EXPIRED") {
            this.cp.store.toolGateway.setConnectorStatus(connector.id, {
              lifecycleState: "requires_auth",
              lastError: "AUTH_EXPIRED: bound Vault secret has expired.",
            });
            return {
              ok: false,
              code: "AUTH_EXPIRED",
              message: "Bound Vault secret has expired and must be renewed.",
            };
          }
          return {
            ok: false,
            code: "TOOL_UNAVAILABLE",
            message: "Required Vault credential is not authorized for this caller.",
          };
        }
        return {
          ok: false,
          code: "AUTH_EXPIRED",
          message: "Failed to resolve bound Vault credential.",
        };
      }
    }

    const redact = (text: string): string => {
      let out = text;
      for (const secret of secretValues) {
        if (secret && secret.length >= 4) {
          out = out.split(secret).join("[REDACTED]");
        }
      }
      return out;
    };
    return { ok: true, env, headers, requiresApproval, redact };
  }

  private scrubDirectEnvOrHeaders(input: Readonly<Record<string, string>>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(input)) {
      if (typeof v === "string" && !v.trim().startsWith("secret://")) {
        out[k] = v;
      }
    }
    return out;
  }

  async indexManagedConnector(
    connectorId: string,
    options?: {
      readonly callerBotId?: string | null | undefined;
      readonly callerProjectId?: string | null | undefined;
    },
  ): Promise<IndexRefreshResult> {
    const connector = this.cp.store.toolGateway.getManagedConnector(connectorId);
    if (!connector) {
      return {
        ok: false,
        connectorId,
        lifecycleState: "disabled",
        indexedToolCount: 0,
        code: "TOOL_UNAVAILABLE",
        error: "Managed connector not found.",
      };
    }
    if (
      isLoopbackBotvisMcpTarget({
        name: connector.name,
        url: connector.url,
        command: connector.command,
        args: connector.args,
      })
    ) {
      this.cp.store.toolGateway.setConnectorStatus(connector.id, {
        lifecycleState: "disabled",
        enabled: false,
        lastError: "Refused loopback Botvis MCP target to avoid recursion.",
      });
      return {
        ok: false,
        connectorId: connector.id,
        lifecycleState: "disabled",
        indexedToolCount: 0,
        code: "INVALID_ARGUMENT",
        error: "Refused to index loopback Botvis MCP endpoint.",
      };
    }
    if (!connector.enabled || !connector.trusted) {
      return {
        ok: false,
        connectorId: connector.id,
        lifecycleState: connector.lifecycleState,
        indexedToolCount: connector.indexedToolCount,
        code: "TOOL_UNAVAILABLE",
        error: "Connector is disabled or untrusted.",
      };
    }

    const dedupKey = `${connector.id}:${connector.configRevision}:${connector.scopeRevision}`;
    const existingRefresh = this.inflightRefreshes.get(dedupKey);
    if (existingRefresh) return existingRefresh;

    const run = this.executeIndexRefresh(connector, options).finally(() => {
      this.inflightRefreshes.delete(dedupKey);
    });
    this.inflightRefreshes.set(dedupKey, run);
    return run;
  }

  private async executeIndexRefresh(
    connector: ManagedMcpConnectorRecord,
    options?: {
      readonly callerBotId?: string | null | undefined;
      readonly callerProjectId?: string | null | undefined;
    },
  ): Promise<IndexRefreshResult> {
    const scopeKey = computeConnectorScopeKey({
      environmentId: this.environmentId,
      connector,
    });
    const secrets = this.resolveSecretsForConnector(
      connector,
      {
        botId: options?.callerBotId ?? connector.ownerBotId ?? null,
        projectId: options?.callerProjectId ?? null,
      },
      "index",
    );
    if (!secrets.ok) {
      return {
        ok: false,
        connectorId: connector.id,
        lifecycleState: secrets.code === "AUTH_EXPIRED" ? "requires_auth" : "offline_or_stale",
        indexedToolCount: connector.indexedToolCount,
        code: secrets.code,
        error: secrets.message,
      };
    }

    const scrubbedEnv = this.scrubDirectEnvOrHeaders(connector.env);
    const scrubbedHeaders = this.scrubDirectEnvOrHeaders(connector.headers);
    const resolvedEnv = { ...scrubbedEnv, ...secrets.env };
    const resolvedHeaders = { ...scrubbedHeaders, ...secrets.headers };

    try {
      const collected = await this.pool.withConnection(
        {
          connector,
          scopeKey,
          resolvedEnv,
          resolvedHeaders,
          onListChanged: () => {
            void this.indexManagedConnector(connector.id).catch(() => undefined);
          },
        },
        async (conn) => {
          const seenCursors = new Set<string>();
          const seenNames = new Set<string>();
          const tools: Array<{
            upstreamName: string;
            schemaVersion: string;
            descriptor: IndexedToolRecord["descriptor"];
            inputSchema: Record<string, unknown>;
          }> = [];
          let totalBytes = 0;
          let cursor: string | undefined;
          for (let page = 0; page < MAX_INDEX_PAGES; page += 1) {
            const resp = await conn.listToolsPage(cursor);
            if (!Array.isArray(resp.tools)) {
              throw new Error("Upstream tools/list returned invalid tools array.");
            }
            for (const rawTool of resp.tools as ReadonlyArray<RawUpstreamTool>) {
              if (!rawTool || typeof rawTool.name !== "string" || !rawTool.name.trim()) {
                continue;
              }
              const upstreamName = rawTool.name.trim();
              if (seenNames.has(upstreamName)) continue;
              seenNames.add(upstreamName);
              const validatedSchema = sanitizeExternalToolSchema(
                rawTool.inputSchema ?? { type: "object", properties: {} },
              );
              if (!validatedSchema.ok) {
                throw new Error(
                  `Invalid tool schema for "${upstreamName}": ${validatedSchema.error ?? "rejected"}`,
                );
              }
              totalBytes += validatedSchema.byteSize;
              if (totalBytes > MAX_CONNECTOR_INDEX_BYTES) {
                throw new Error(
                  `Connector index exceeded ${MAX_CONNECTOR_INDEX_BYTES} byte limit.`,
                );
              }
              const description = sanitizeExternalDescription(rawTool.description);
              const classified = classifyMcpConnectorDomain({
                name: connector.name,
                description,
                toolNames: [upstreamName],
              });
              tools.push({
                upstreamName,
                schemaVersion: validatedSchema.schemaVersion,
                descriptor: {
                  toolId: makeExternalToolId(scopeKey, connector.id, upstreamName),
                  name: upstreamName,
                  description,
                  source: `${connector.displayName || connector.name}`,
                  domain: classified.domain,
                  signature: validatedSchema.signature,
                  ...(rawTool.annotations?.readOnlyHint === true ? { readOnlyHint: true } : {}),
                  schemaVersion: validatedSchema.schemaVersion,
                  ...(validatedSchema.unsupportedConstraint
                    ? { unsupportedSchemaConstraint: validatedSchema.unsupportedConstraint }
                    : {}),
                },
                inputSchema: validatedSchema.schema,
              });
            }
            if (!resp.nextCursor) break;
            if (seenCursors.has(resp.nextCursor)) {
              throw new Error("Upstream tools/list returned a duplicate pagination cursor loop.");
            }
            seenCursors.add(resp.nextCursor);
            cursor = resp.nextCursor;
            if (page === MAX_INDEX_PAGES - 1) {
              throw new Error("Upstream tools/list exceeded maximum pagination depth.");
            }
          }
          return tools;
        },
      );

      const nowDate = this.now();
      const refreshedAt = nowDate.toISOString();
      const expiresAt = new Date(nowDate.getTime() + this.catalogTtlMs).toISOString();
      const commit = this.cp.store.toolGateway.commitConnectorIndexGeneration({
        scopeKey,
        connectorId: connector.id,
        expectedConfigRevision: connector.configRevision,
        expectedScopeRevision: connector.scopeRevision,
        refreshedAt,
        expiresAt,
        tools: collected,
      });

      if (!commit.committed) {
        return {
          ok: false,
          connectorId: connector.id,
          lifecycleState: connector.lifecycleState,
          indexedToolCount: connector.indexedToolCount,
          code: "STALE_REFRESH",
          error: `Skipped stale index generation (${commit.reason ?? "unknown"}).`,
        };
      }

      const activeToolIds = new Set(
        collected.map((t) => makeExternalToolId(scopeKey, connector.id, t.upstreamName)),
      );
      await Effect.runPromise(
        this.resultStore.invalidateWhere(
          (scope) =>
            scope.environmentId === this.environmentId &&
            scope.toolId.startsWith("ext_") &&
            !activeToolIds.has(scope.toolId) &&
            this.cp.store.toolGateway.getIndexedToolById(scopeKey, scope.toolId) === null,
        ),
      );

      return {
        ok: true,
        connectorId: connector.id,
        lifecycleState: "index_ready",
        indexedToolCount: collected.length,
        generation: commit.generation,
      };
    } catch (err) {
      const safeError = secrets
        .redact(err instanceof Error ? err.message : String(err))
        .slice(0, 240);
      const nextState: ManagedConnectorLifecycleState =
        connector.activeGeneration > 0 ? "offline_or_stale" : "managed_enabled";
      this.cp.store.toolGateway.setConnectorStatus(connector.id, {
        lifecycleState: nextState,
        lastError: safeError,
      });
      return {
        ok: false,
        connectorId: connector.id,
        lifecycleState: nextState,
        indexedToolCount: connector.indexedToolCount,
        code: "CONNECTOR_OFFLINE",
        error: safeError,
      };
    }
  }

  async invalidateConnector(connectorId: string): Promise<void> {
    const connector = this.cp.store.toolGateway.getManagedConnector(connectorId);
    const scopeKey = connector
      ? computeConnectorScopeKey({ environmentId: this.environmentId, connector })
      : null;
    const toolIds = scopeKey
      ? new Set(
          this.cp.store.toolGateway
            .listActiveIndexedTools(scopeKey, connectorId)
            .map((t) => t.toolId),
        )
      : new Set<string>();
    await this.pool.invalidateConnector(connectorId);
    if (toolIds.size > 0) {
      await Effect.runPromise(this.resultStore.invalidateWhere((s) => toolIds.has(s.toolId)));
    }
  }

  async dispose(): Promise<void> {
    await this.pool.closeAll();
  }

  private resolveManagedToolById(
    toolId: string,
    caller: GatewayCallerInfo,
  ):
    | {
        readonly kind: "external";
        readonly connector: ManagedMcpConnectorRecord;
        readonly record: IndexedToolRecord;
        readonly scopeKey: string;
      }
    | {
        readonly kind: "managed_app";
        readonly systemSlug: string;
        readonly systemName: string;
        readonly toolName: string;
        readonly description: string;
        readonly inputSchema: Record<string, unknown>;
        readonly mutatesData: boolean;
        readonly schemaVersion: string;
      }
    | null {
    if (toolId.startsWith("ext_")) {
      for (const connector of this.cp.store.toolGateway.listManagedConnectors()) {
        if (!this.canCallerAccessConnector(connector, caller)) continue;
        const scopeKey = computeConnectorScopeKey({
          environmentId: this.environmentId,
          connector,
        });
        const record = this.cp.store.toolGateway.getIndexedToolById(scopeKey, toolId);
        if (record && record.connectorId === connector.id) {
          return { kind: "external", connector, record, scopeKey };
        }
      }
      return null;
    }

    if (toolId.startsWith("app_")) {
      const tools = this.cp.managedSystems.listAccessibleMcpTools(caller.botId);
      for (const tool of tools) {
        if (makeManagedAppToolId(tool.appSlug, tool.name) === toolId) {
          const schemaRes = sanitizeExternalToolSchema(tool.inputSchema);
          return {
            kind: "managed_app",
            systemSlug: tool.appSlug,
            systemName: tool.appSlug,
            toolName: tool.name,
            description: sanitizeExternalDescription(tool.description),
            inputSchema: schemaRes.ok ? schemaRes.schema : tool.inputSchema,
            mutatesData: tool.mutatesData !== false,
            schemaVersion: schemaRes.schemaVersion,
          };
        }
      }
      return null;
    }
    return null;
  }

  private scoreCandidateText(
    tokens: ReturnType<typeof tokenizeSearchQuery>,
    input: {
      readonly toolId: string;
      readonly name: string;
      readonly description: string;
      readonly source: string;
      readonly domain: string;
    },
  ): { readonly relevance: number; readonly exact: boolean } {
    const idLower = input.toolId.toLowerCase();
    const nameLower = input.name.toLowerCase();
    const descLower = input.description.toLowerCase();
    const srcLower = input.source.toLowerCase();
    const domainLower = input.domain.toLowerCase();

    if (tokens.rawLower === idLower || tokens.rawLower === nameLower) {
      return { relevance: 220, exact: true };
    }

    let score = 0;
    let exact = false;
    for (const term of tokens.asciiTerms) {
      if (term === idLower || term === nameLower) {
        score += 120;
        exact = true;
      } else if (nameLower.startsWith(term)) {
        score += 18;
      } else if (nameLower.includes(term)) {
        score += 8;
      } else if (srcLower.includes(term) || domainLower.includes(term)) {
        score += 6;
      } else if (descLower.includes(term)) {
        score += 2;
      }
    }
    for (const cjk of tokens.cjkTerms) {
      if (nameLower.includes(cjk)) score += 12;
      else if (srcLower.includes(cjk)) score += 8;
      else if (descLower.includes(cjk)) score += 4;
    }
    if (tokens.aliasTargets.size > 0) {
      for (const target of tokens.aliasTargets) {
        if (nameLower === target) score += 40;
        else if (nameLower.includes(target) || srcLower.includes(target)) score += 10;
      }
    }
    return { relevance: score, exact };
  }

  searchExternalForCaller(input: {
    readonly caller: GatewayCallerInfo | null;
    readonly query: string;
    readonly scope?: "all" | "external" | "apps" | undefined;
    readonly connector?: string | undefined;
    readonly limit: number;
    readonly offset: number;
  }): {
    readonly items: ReadonlyArray<ExternalSearchCandidate>;
    readonly hasMore: boolean;
    readonly hint?: string | undefined;
  } {
    const { caller } = input;
    if (!caller) return { items: [], hasMore: false };
    const tokens = tokenizeSearchQuery(input.query);
    if (
      tokens.asciiTerms.length === 0 &&
      tokens.cjkTerms.length === 0 &&
      tokens.aliasTargets.size === 0
    ) {
      return {
        items: [],
        hasMore: false,
        hint: "Provide a tool name, connector name, or English/Chinese keyword.",
      };
    }

    const wantExternal = input.scope !== "apps";
    const wantApps = input.scope !== "external";
    const connectorFilter = input.connector?.trim().toLowerCase() ?? "";
    const nowMs = this.now().getTime();

    const ranked: Array<{ readonly candidate: ExternalSearchCandidate; readonly rank: number }> =
      [];
    let pendingHintConnector: string | null = null;

    if (wantExternal) {
      const connectors = this.cp.store.toolGateway.listManagedConnectors();
      for (const connector of connectors) {
        if (!this.canCallerAccessConnector(connector, caller)) continue;
        if (
          connectorFilter &&
          connector.id.toLowerCase() !== connectorFilter &&
          connector.name.toLowerCase() !== connectorFilter &&
          (connector.displayName ?? "").toLowerCase() !== connectorFilter
        ) {
          continue;
        }
        if (connector.activeGeneration === 0 && connector.lifecycleState === "managed_enabled") {
          pendingHintConnector ??= connector.displayName || connector.name;
          continue;
        }
        const scopeKey = computeConnectorScopeKey({
          environmentId: this.environmentId,
          connector,
        });
        const isStale =
          connector.lifecycleState === "offline_or_stale" ||
          (connector.expiresAt !== null && Date.parse(connector.expiresAt) <= nowMs);
        const threadRecentIds = new Set(
          this.cp.store.toolGateway
            .getThreadWorkingSet(scopeKey, caller.threadId)
            .map((r) => r.toolId),
        );
        const affinityMap = caller.botId
          ? new Map(
              this.cp.store.toolGateway
                .getBotAffinities(scopeKey, caller.botId, nowMs)
                .map((r) => [r.toolId, r.decayedScore] as const),
            )
          : new Map<string, number>();
        const isBound = this.isConnectorBoundToBot(connector, caller.bot);

        const indexedTools = this.cp.store.toolGateway.listActiveIndexedTools(
          scopeKey,
          connector.id,
        );
        for (const rec of indexedTools) {
          const match = this.scoreCandidateText(tokens, {
            toolId: rec.toolId,
            name: rec.upstreamName,
            description: rec.descriptor.description,
            source: rec.descriptor.source,
            domain: rec.descriptor.domain,
          });
          // Affinity must never pull unrelated tools into search results.
          if (match.relevance <= 0) continue;
          const bindingBoost = isBound ? 35 : 0;
          const threadBoost = threadRecentIds.has(rec.toolId) ? 20 : 0;
          const affScore = affinityMap.get(rec.toolId) ?? 0;
          const affinityBoost = Math.min(15, affScore * 3);
          const totalScore = match.relevance + bindingBoost + threadBoost + affinityBoost;
          ranked.push({
            candidate: {
              toolId: rec.toolId,
              name: rec.upstreamName,
              description: rec.descriptor.description,
              source: isStale ? `${rec.descriptor.source} [stale]` : rec.descriptor.source,
              domain: rec.descriptor.domain,
              signature: rec.descriptor.signature,
              schemaVersion: rec.schemaVersion,
              invokeVia: "tool_call",
              score: totalScore,
            },
            rank: totalScore,
          });
        }
      }
    }

    if (wantApps) {
      const appScopeKey = `${this.environmentId}::managed_app::workspace`;
      const threadRecentAppIds = new Set(
        this.cp.store.toolGateway
          .getThreadWorkingSet(appScopeKey, caller.threadId)
          .map((r) => r.toolId),
      );
      const appAffinityMap = caller.botId
        ? new Map(
            this.cp.store.toolGateway
              .getBotAffinities(appScopeKey, caller.botId, nowMs)
              .map((r) => [r.toolId, r.decayedScore] as const),
          )
        : new Map<string, number>();

      const appTools = this.cp.managedSystems.listAccessibleMcpTools(caller.botId);
      for (const tool of appTools) {
        if (
          connectorFilter &&
          tool.appSlug.toLowerCase() !== connectorFilter &&
          tool.qualifiedName.toLowerCase() !== connectorFilter
        ) {
          continue;
        }
        const toolId = makeManagedAppToolId(tool.appSlug, tool.name);
        const desc = sanitizeExternalDescription(tool.description);
        const match = this.scoreCandidateText(tokens, {
          toolId,
          name: tool.name,
          description: desc,
          source: `Managed App · ${tool.appSlug}`,
          domain: "managed_app",
        });
        if (match.relevance <= 0) continue;
        const threadBoost = threadRecentAppIds.has(toolId) ? 20 : 0;
        const affBoost = Math.min(15, (appAffinityMap.get(toolId) ?? 0) * 3);
        const schemaRes = sanitizeExternalToolSchema(tool.inputSchema);
        const totalScore = match.relevance + threadBoost + affBoost;
        ranked.push({
          candidate: {
            toolId,
            name: tool.name,
            description: desc,
            source: `Managed App · ${tool.appSlug}`,
            domain: "managed_app",
            signature: schemaRes.signature,
            schemaVersion: schemaRes.schemaVersion,
            invokeVia: "tool_call",
            score: totalScore,
          },
          rank: totalScore,
        });
      }
    }

    ranked.sort((a, b) => b.rank - a.rank || a.candidate.toolId.localeCompare(b.candidate.toolId));
    const sliced = ranked.slice(input.offset, input.offset + input.limit).map((r) => r.candidate);
    const hasMore = ranked.length > input.offset + input.limit;

    let hint: string | undefined;
    if (sliced.length === 0) {
      hint = pendingHintConnector
        ? `INDEX_PENDING: authorized connector "${pendingHintConnector}" has not been indexed yet. Refresh it in /connectors.`
        : "No matching authorized tools found. Try an exact tool name, connector name, or simpler English/Chinese keywords.";
    }
    return { items: sliced, hasMore, ...(hint ? { hint } : {}) };
  }

  describeToolForCaller(input: {
    readonly caller: GatewayCallerInfo | null;
    readonly toolId: string;
    readonly expectedVersion?: string | undefined;
    readonly fieldPath?: string | undefined;
  }):
    | { readonly ok: true; readonly result: ExternalToolDescribeResult }
    | { readonly ok: false; readonly code: string; readonly message: string } {
    if (!input.caller) {
      return {
        ok: false,
        code: "TOOL_UNAVAILABLE",
        message: "Caller thread could not be resolved.",
      };
    }
    const resolved = this.resolveManagedToolById(input.toolId, input.caller);
    if (!resolved) {
      this.cp.store.toolGateway.purgeToolWorkingSets(input.toolId);
      return {
        ok: false,
        code: "TOOL_UNAVAILABLE",
        message: "Tool is unavailable, disabled, or not authorized for this caller.",
      };
    }

    const schemaVersion =
      resolved.kind === "external" ? resolved.record.schemaVersion : resolved.schemaVersion;
    if (input.expectedVersion && input.expectedVersion !== schemaVersion) {
      return {
        ok: false,
        code: "SCHEMA_CHANGED",
        message: `Tool schema changed; latest version is "${schemaVersion}". Call tool_describe again.`,
      };
    }

    const scopeKey =
      resolved.kind === "external"
        ? resolved.scopeKey
        : `${this.environmentId}::managed_app::workspace`;
    this.cp.store.toolGateway.recordToolSelection({
      scopeKey,
      threadId: input.caller.threadId,
      toolId: input.toolId,
      schemaVersion,
    });

    const fullSchema =
      resolved.kind === "external" ? resolved.record.inputSchema : resolved.inputSchema;
    const projected = projectSchemaFieldPath(fullSchema, input.fieldPath);
    const isMutating =
      resolved.kind === "external"
        ? resolved.record.descriptor.readOnlyHint !== true
        : resolved.mutatesData;

    return {
      ok: true,
      result: {
        toolId: input.toolId,
        name: resolved.kind === "external" ? resolved.record.upstreamName : resolved.toolName,
        source:
          resolved.kind === "external"
            ? resolved.record.descriptor.source
            : `Managed App · ${resolved.systemSlug}`,
        description:
          resolved.kind === "external"
            ? resolved.record.descriptor.description
            : resolved.description,
        schemaVersion,
        inputSchema: projected.schema,
        ...(projected.truncated ? { truncated: true } : {}),
        ...(isMutating
          ? {
              approvalHint:
                "Mutating or unverified read/write tool; confirm intent before calling.",
            }
          : {}),
      },
    };
  }

  async callToolForCaller(input: {
    readonly caller: GatewayCallerInfo | null;
    readonly toolId: string;
    readonly arguments: Record<string, unknown>;
    readonly expectedVersion?: string | undefined;
    readonly callId?: string | undefined;
    readonly receipt?: string | undefined;
  }): Promise<McpSchema.CallToolResult> {
    // 1. Authenticated caller check
    const { caller } = input;
    if (!caller) {
      return buildCompactError("TOOL_UNAVAILABLE", "Caller thread could not be resolved.");
    }
    if (caller.isLinkedCaller) {
      return buildCompactError(
        "TOOL_UNAVAILABLE",
        "Linked remote callers must execute managed connectors on their target environment.",
      );
    }

    // 2. Resolve & re-authorize tool target
    const resolved = this.resolveManagedToolById(input.toolId, caller);
    if (!resolved) {
      this.cp.store.toolGateway.purgeToolWorkingSets(input.toolId);
      return buildCompactError(
        "TOOL_UNAVAILABLE",
        "Tool is unavailable, disabled, or not authorized for this caller.",
      );
    }

    // 3. Version & schema validation
    const schemaVersion =
      resolved.kind === "external" ? resolved.record.schemaVersion : resolved.schemaVersion;
    if (input.expectedVersion && input.expectedVersion !== schemaVersion) {
      return buildCompactError(
        "SCHEMA_CHANGED",
        `Tool schema updated; latest schemaVersion is "${schemaVersion}". Call tool_describe first.`,
      );
    }

    const schema =
      resolved.kind === "external" ? resolved.record.inputSchema : resolved.inputSchema;
    const unsupportedConstraint =
      resolved.kind === "external"
        ? resolved.record.descriptor.unsupportedSchemaConstraint
        : undefined;
    const validation = validateToolArguments(schema, input.arguments, unsupportedConstraint);
    if (!validation.ok) {
      return buildCompactError(
        "INVALID_ARGUMENT",
        validation.message.replace(/^INVALID_ARGUMENT:\s*/u, ""),
      );
    }

    // 4. Risk & approval gate
    const isMutating =
      resolved.kind === "external"
        ? resolved.record.descriptor.readOnlyHint !== true
        : resolved.mutatesData;

    const canonicalArgsHash = NodeCrypto.createHash("sha256")
      .update(canonicalJson(input.arguments))
      .digest("hex");

    if (resolved.kind === "external") {
      const { connector, record, scopeKey } = resolved;
      const args = input.arguments;
      const check = this.preflight?.has(record.toolId)
        ? this.preflight.check({
            toolId: record.toolId,
            schemaVersion,
            args,
            callId: input.callId,
            receipt: input.receipt,
            caller: {
              environmentId: caller.environmentId,
              threadId: caller.threadId,
              botId: caller.botId,
              projectId: caller.projectId,
              sessionId: caller.sessionId ?? "",
              taskId: caller.taskId ?? "",
            },
          })
        : undefined;
      if (check && check.status !== "allow") return preflightError(check);
      const secrets = this.resolveSecretsForConnector(
        connector,
        { botId: caller.botId, projectId: caller.projectId },
        "call",
      );
      if (!secrets.ok) {
        return buildCompactError(secrets.code, secrets.message);
      }

      const approvalNeeded =
        (isMutating && caller.requiresApproval) ||
        secrets.requiresApproval ||
        (isMutating &&
          caller.isBatchOrScheduled &&
          !this.isConnectorBoundToBot(connector, caller.bot));
      if (approvalNeeded) {
        const granted = this.approvalGrantChecker
          ? this.approvalGrantChecker({
              caller,
              toolId: input.toolId,
              toolName: record.upstreamName,
              schemaVersion,
              canonicalArgsHash,
              requiresSecretApproval: secrets.requiresApproval,
              isMutating,
            })
          : false;
        if (!granted) {
          return buildCompactError(
            "APPROVAL_REQUIRED",
            `Approval is required before invoking "${record.upstreamName}" on "${connector.name}".`,
          );
        }
      }

      // 5. Execute once via lazy pooled connection (never auto-retry writes).
      const resolvedEnv = { ...this.scrubDirectEnvOrHeaders(connector.env), ...secrets.env };
      const resolvedHeaders = {
        ...this.scrubDirectEnvOrHeaders(connector.headers),
        ...secrets.headers,
      };
      let rawResult: {
        readonly isError?: boolean | undefined;
        readonly content?: ReadonlyArray<Record<string, unknown>> | undefined;
        readonly structuredContent?: unknown;
      };
      try {
        const outcome = await this.pool.withConnection(
          {
            connector,
            scopeKey,
            sessionKey: caller.threadId,
            resolvedEnv,
            resolvedHeaders,
            onListChanged: () => {
              void this.indexManagedConnector(connector.id).catch(() => undefined);
            },
          },
          async (conn) => {
            if (!check && this.preflight?.has(record.toolId)) {
              return { block: preflightError({ status: "unavailable", executed: false }) };
            }
            if (check) {
              const live = this.resolveManagedToolById(record.toolId, caller);
              if (
                live?.kind !== "external" ||
                live.record.schemaVersion !== schemaVersion ||
                live.connector.configRevision !== connector.configRevision ||
                live.scopeKey !== scopeKey
              ) {
                return { block: preflightError({ status: "unavailable", executed: false }) };
              }
              const block = check.commit();
              if (block) return { block: preflightError(block) };
            }
            return {
              result: await conn.callTool({
                name: record.upstreamName,
                arguments: args,
                timeoutMs: this.callTimeoutMs,
              }),
            };
          },
        );
        if (outcome.block) return outcome.block;
        rawResult = outcome.result;
      } catch (err) {
        const safeMsg = secrets.redact(err instanceof Error ? err.message : String(err));
        const isUnknownOutcome =
          isMutating &&
          /timeout|timed out|abort|econnreset|socket|disconnect|closed|broken pipe/iu.test(safeMsg);
        if (isUnknownOutcome) {
          return buildCompactError(
            "OUTCOME_UNKNOWN",
            `Request may have reached upstream "${connector.name}" before disconnection. Check upstream state before retrying.`,
          );
        }
        return buildCompactError("CONNECTOR_OFFLINE", safeMsg.slice(0, 240));
      }

      const contentParts =
        Array.isArray(rawResult.content) && rawResult.content.length > 0
          ? (rawResult.content as McpSchema.CallToolResult["content"])
          : [{ type: "text" as const, text: "" }];
      const callResult = new McpSchema.CallToolResult({
        isError: rawResult.isError === true,
        content: contentParts,
        ...(rawResult.structuredContent !== undefined
          ? { structuredContent: rawResult.structuredContent }
          : {}),
      });

      const budgeted = await Effect.runPromise(
        this.resultStore.budgetResult({
          result: callResult,
          scope: {
            environmentId: caller.environmentId,
            threadId: caller.threadId,
            botId: caller.botId,
            projectId: caller.projectId,
            accountBindingId: connector.accountBindingId,
            toolId: input.toolId,
          },
          redact: secrets.redact,
          authorize: () =>
            Effect.sync(() => {
              const live = this.cp.store.toolGateway.getManagedConnector(connector.id);
              return live !== null && this.canCallerAccessConnector(live, caller);
            }),
        }),
      );

      if (budgeted.isError !== true) {
        try {
          this.cp.store.toolGateway.recordToolSuccess({
            scopeKey,
            threadId: caller.threadId,
            botId: caller.botId,
            toolId: input.toolId,
            schemaVersion,
            callId: input.callId,
            isBatchOrScheduled: caller.isBatchOrScheduled,
          });
        } catch {
          // Stats failure must not alter completed tool outcome.
        }
      }
      return budgeted;
    }

    // Managed Systems path (reuses exact access policy & invokeMcpTool)
    const { systemSlug, toolName } = resolved;
    const appScopeKey = `${this.environmentId}::managed_app::workspace`;
    if (isMutating && caller.requiresApproval) {
      const granted = this.approvalGrantChecker
        ? this.approvalGrantChecker({
            caller,
            toolId: input.toolId,
            toolName,
            schemaVersion,
            canonicalArgsHash,
            requiresSecretApproval: false,
            isMutating: true,
          })
        : false;
      if (!granted) {
        return buildCompactError(
          "APPROVAL_REQUIRED",
          `Approval is required before invoking "${toolName}" on managed app "${systemSlug}".`,
        );
      }
    }

    let appResp;
    try {
      appResp = await this.cp.managedSystems.invokeMcpTool({
        appSlug: systemSlug,
        toolName,
        arguments: input.arguments,
        callerBotId: caller.botId,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMutating && /timeout|timed out|abort|econnreset|disconnect/iu.test(msg)) {
        return buildCompactError(
          "OUTCOME_UNKNOWN",
          `Request may have reached managed app "${systemSlug}". Check app state before retrying.`,
        );
      }
      return buildCompactError("TOOL_UNAVAILABLE", msg.slice(0, 240));
    }

    const callResult = new McpSchema.CallToolResult({
      isError: appResp.isError,
      content: [
        {
          type: "text",
          text: JSON.stringify(
            appResp.content.length === 1 &&
              appResp.content[0]?.type === "text" &&
              typeof appResp.content[0].text === "string"
              ? tryParseJsonOrKeep(appResp.content[0].text)
              : appResp.content,
          ),
        },
      ],
    });

    const budgeted = await Effect.runPromise(
      this.resultStore.budgetResult({
        result: callResult,
        scope: {
          environmentId: caller.environmentId,
          threadId: caller.threadId,
          botId: caller.botId,
          projectId: caller.projectId,
          toolId: input.toolId,
        },
        authorize: () =>
          Effect.sync(() => {
            const sys = this.cp.managedSystems.getSystem(systemSlug);
            return sys !== null && this.cp.managedSystems.canBotAccessSystem(sys, caller.botId);
          }),
      }),
    );

    if (budgeted.isError !== true) {
      try {
        this.cp.store.toolGateway.recordToolSuccess({
          scopeKey: appScopeKey,
          threadId: caller.threadId,
          botId: caller.botId,
          toolId: input.toolId,
          schemaVersion,
          callId: input.callId,
          isBatchOrScheduled: caller.isBatchOrScheduled,
        });
      } catch {
        // Stats failure must not alter completed tool outcome.
      }
    }
    return budgeted;
  }

  asExposureGateway(): ExternalToolGateway {
    const self = this;
    return {
      ...(this.discoverMemoryHints ? { discoverMemoryHints: this.discoverMemoryHints } : {}),
      searchExternal: Effect.fn("BotvisExternalMcpGateway.searchExternal")(function* (input) {
        const caller = yield* self.resolveCallerEffect(input.threadId);
        return self.searchExternalForCaller({
          caller,
          query: input.query,
          scope: input.scope,
          connector: input.connector,
          limit: input.limit,
          offset: input.offset,
        });
      }),
      describeTool: Effect.fn("BotvisExternalMcpGateway.describeTool")(function* (input) {
        const caller = yield* self.resolveCallerEffect(input.threadId);
        const res = self.describeToolForCaller({
          caller,
          toolId: input.toolId,
          expectedVersion: input.expectedVersion,
          fieldPath: input.fieldPath,
        });
        if (!res.ok) {
          return yield* Effect.fail({ code: res.code, message: res.message });
        }
        return res.result;
      }),
      callTool: Effect.fn("BotvisExternalMcpGateway.callTool")(function* (input) {
        const caller = yield* self.resolveCallerEffect(input.threadId);
        let bound = caller;
        if (caller && self.preflight?.has(input.toolId)) {
          const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
          const threads = Option.getOrUndefined(
            yield* Effect.serviceOption(ThreadManagementService),
          );
          if (scope?.thread && scope.thread.threadId === input.threadId && threads) {
            const shell = yield* threads
              .getThreadShell(scope.thread.threadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (
              shell?.activeRunId &&
              shell.providerInstanceId === scope.thread.providerInstanceId &&
              !shell.archivedAt &&
              !shell.deletedAt
            ) {
              bound = {
                ...caller,
                sessionId: scope.thread.providerSessionId,
                taskId: shell.activeRunId,
              };
            }
          }
        }
        return yield* Effect.promise(() =>
          self.callToolForCaller({
            caller: bound,
            toolId: input.toolId,
            arguments: input.arguments,
            receipt: input.receipt,
            expectedVersion: input.expectedVersion,
            callId: input.callId,
          }),
        );
      }),
      recordNativeToolSuccess: (input) =>
        Effect.sync(() => {
          const caller = self.resolveCallerFromThreadId(input.threadId);
          if (!caller) return;
          try {
            self.cp.store.toolGateway.recordToolSuccess({
              scopeKey: `${self.environmentId}::builtin`,
              threadId: caller.threadId,
              botId: caller.botId,
              toolId: `builtin:${input.toolName}`,
              schemaVersion: "builtin",
              callId: input.callId,
              isBatchOrScheduled: caller.isBatchOrScheduled,
            });
          } catch {
            // Best effort.
          }
        }),
      recordToolSelection: (input) =>
        Effect.sync(() => {
          try {
            self.cp.store.toolGateway.recordToolSelection({
              scopeKey: `${self.environmentId}::builtin`,
              threadId: input.threadId,
              toolId: input.toolId,
              schemaVersion: input.schemaVersion,
            });
          } catch {
            // Best effort.
          }
        }),
      getThreadRecentToolIds: (input) =>
        Effect.sync(() =>
          self.cp.store.toolGateway
            .getThreadWorkingSet(`${self.environmentId}::builtin`, input.threadId, input.limit)
            .map((r) => r.toolId),
        ),
      resolveCallerResultScope: Effect.fn("BotvisExternalMcpGateway.resolveCallerResultScope")(
        function* (input) {
          const caller = yield* self.resolveCallerEffect(input.threadId);
          return {
            botId: caller?.botId ?? null,
            projectId: caller?.projectId ?? null,
          };
        },
      ),
      restoreThreadLoadedTools: (input) => {
        const names: string[] = [];
        const builtinRecent = self.cp.store.toolGateway.getThreadWorkingSet(
          `${self.environmentId}::builtin`,
          input.threadId,
        );
        for (const rec of builtinRecent) {
          if (rec.toolId.startsWith("builtin:")) {
            names.push(rec.toolId.slice("builtin:".length));
          }
        }
        const caller = self.resolveCallerFromThreadId(input.threadId);
        if (caller) {
          let hasExternal = false;
          for (const connector of self.cp.store.toolGateway.listManagedConnectors()) {
            if (!self.canCallerAccessConnector(connector, caller)) continue;
            const scopeKey = computeConnectorScopeKey({
              environmentId: self.environmentId,
              connector,
            });
            if (
              self.cp.store.toolGateway.getThreadWorkingSet(scopeKey, input.threadId, 1).length > 0
            ) {
              hasExternal = true;
              break;
            }
          }
          if (
            !hasExternal &&
            self.cp.store.toolGateway.getThreadWorkingSet(
              `${self.environmentId}::managed_app::workspace`,
              input.threadId,
              1,
            ).length > 0
          ) {
            hasExternal = true;
          }
          if (hasExternal) {
            names.push("tool_describe", "tool_call", "tool_result_read");
          }
        }
        return names;
      },
    };
  }
}

function tryParseJsonOrKeep(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
