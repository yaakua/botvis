// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import type * as NodeSqlite from "node:sqlite";
import type { ManagedConnectorLifecycleState } from "@botvis/contracts";
import { parseJson, type BotvisDatabase } from "./projection-db.ts";

export const AFFINITY_HALF_LIFE_MS = 14 * 86_400_000;
export const THREAD_FIRST_SUCCESS_WEIGHT = 1.0;
export const THREAD_REPEAT_SUCCESS_WEIGHT = 0.25;
export const THREAD_MAX_CONTRIBUTION = 2.0;
export const MAX_THREAD_RECOVERY_IDS = 8;
export const MAX_BOT_AFFINITY_ITEMS = 128;

export interface ManagedMcpConnectorRecord {
  readonly id: string;
  readonly name: string;
  readonly displayName: string | null;
  readonly transport: "stdio" | "http" | "sse" | "streamable_http";
  readonly command: string | null;
  readonly args: ReadonlyArray<string>;
  readonly url: string | null;
  readonly env: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
  readonly secretBindings: Readonly<Record<string, string>>;
  readonly accountBindingId: string | null;
  readonly ownerBotId: string | null;
  readonly accessPolicy: "workspace" | "allowlist" | "owner_only";
  readonly allowedBotIds: ReadonlyArray<string>;
  readonly enabled: boolean;
  readonly trusted: boolean;
  readonly lifecycleState: ManagedConnectorLifecycleState;
  readonly configRevision: number;
  readonly scopeRevision: number;
  readonly activeGeneration: number;
  readonly indexedToolCount: number;
  readonly lastRefreshedAt: string | null;
  readonly expiresAt: string | null;
  readonly lastError: string | null;
  readonly sourceRef: string | null;
  readonly sourceClient: string | null;
  readonly sourceConfigPath: string | null;
  readonly sourceProjectPath: string | null;
  readonly sourceRevision: string | null;
  readonly stashedDirect: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertManagedConnectorInput {
  readonly id?: string | undefined;
  readonly name: string;
  readonly displayName?: string | null | undefined;
  readonly transport: "stdio" | "http" | "sse" | "streamable_http";
  readonly command?: string | null | undefined;
  readonly args?: ReadonlyArray<string> | undefined;
  readonly url?: string | null | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly secretBindings?: Readonly<Record<string, string>> | undefined;
  readonly accountBindingId?: string | null | undefined;
  readonly ownerBotId?: string | null | undefined;
  readonly accessPolicy?: "workspace" | "allowlist" | "owner_only" | undefined;
  readonly allowedBotIds?: ReadonlyArray<string> | undefined;
  readonly enabled?: boolean | undefined;
  readonly trusted?: boolean | undefined;
  readonly lifecycleState?: ManagedConnectorLifecycleState | undefined;
  readonly sourceRef?: string | null | undefined;
  readonly sourceClient?: string | null | undefined;
  readonly sourceConfigPath?: string | null | undefined;
  readonly sourceProjectPath?: string | null | undefined;
  readonly sourceRevision?: string | null | undefined;
  readonly stashedDirect?: boolean | undefined;
}

export interface IndexedToolDescriptor {
  readonly toolId: string;
  readonly name: string;
  readonly description: string;
  readonly source: string;
  readonly domain: string;
  readonly signature: string;
  readonly readOnlyHint?: boolean | undefined;
  readonly schemaVersion: string;
  readonly unsupportedSchemaConstraint?: string | undefined;
}

export interface IndexedToolRecord {
  readonly scopeKey: string;
  readonly connectorId: string;
  readonly generation: number;
  readonly upstreamName: string;
  readonly toolId: string;
  readonly configRevision: number;
  readonly scopeRevision: number;
  readonly schemaVersion: string;
  readonly descriptor: IndexedToolDescriptor;
  readonly inputSchema: Record<string, unknown>;
  readonly refreshedAt: string;
  readonly expiresAt: string;
}

export interface ThreadToolUseRecord {
  readonly scopeKey: string;
  readonly threadId: string;
  readonly toolId: string;
  readonly schemaVersion: string;
  readonly lastSelectedAt: string;
  readonly lastSuccessAt: string | null;
  readonly boundedSuccessCount: number;
}

export interface BotToolAffinityRecord {
  readonly scopeKey: string;
  readonly botId: string;
  readonly toolId: string;
  readonly decayedScore: number;
  readonly lastSuccessAt: string;
  readonly successCount: number;
  readonly distinctThreadCount: number;
}

export function decayAffinityScore(score: number, lastSuccessIso: string, nowMs: number): number {
  const lastMs = Date.parse(lastSuccessIso);
  if (!Number.isFinite(lastMs) || nowMs <= lastMs) return score;
  const elapsed = nowMs - lastMs;
  return score * Math.pow(0.5, elapsed / AFFINITY_HALF_LIFE_MS);
}

export function makeExternalToolId(
  scopeKey: string,
  connectorId: string,
  upstreamName: string,
): string {
  const digest = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([scopeKey, connectorId, upstreamName]))
    .digest("hex")
    .slice(0, 16);
  return `ext_${digest}`;
}

function rowToConnector(row: Record<string, unknown>): ManagedMcpConnectorRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    displayName: row.display_name ? String(row.display_name) : null,
    transport: String(row.transport) as ManagedMcpConnectorRecord["transport"],
    command: row.command ? String(row.command) : null,
    args: parseJson<string[]>(row.args_json, []),
    url: row.url ? String(row.url) : null,
    env: parseJson<Record<string, string>>(row.env_json, {}),
    headers: parseJson<Record<string, string>>(row.headers_json, {}),
    secretBindings: parseJson<Record<string, string>>(row.secret_bindings_json, {}),
    accountBindingId: row.account_binding_id ? String(row.account_binding_id) : null,
    ownerBotId: row.owner_bot_id ? String(row.owner_bot_id) : null,
    accessPolicy: String(row.access_policy) as ManagedMcpConnectorRecord["accessPolicy"],
    allowedBotIds: parseJson<string[]>(row.allowed_bot_ids_json, []),
    enabled: Boolean(row.enabled),
    trusted: Boolean(row.trusted),
    lifecycleState: String(row.lifecycle_state) as ManagedConnectorLifecycleState,
    configRevision: Number(row.config_revision),
    scopeRevision: Number(row.scope_revision),
    activeGeneration: Number(row.active_generation),
    indexedToolCount: Number(row.indexed_tool_count),
    lastRefreshedAt: row.last_refreshed_at ? String(row.last_refreshed_at) : null,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    lastError: row.last_error ? String(row.last_error) : null,
    sourceRef: row.source_ref ? String(row.source_ref) : null,
    sourceClient: row.source_client ? String(row.source_client) : null,
    sourceConfigPath: row.source_config_path ? String(row.source_config_path) : null,
    sourceProjectPath: row.source_project_path ? String(row.source_project_path) : null,
    sourceRevision: row.source_revision ? String(row.source_revision) : null,
    stashedDirect: Boolean(row.stashed_direct),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToIndexedTool(row: Record<string, unknown>): IndexedToolRecord {
  return {
    scopeKey: String(row.scope_key),
    connectorId: String(row.connector_id),
    generation: Number(row.generation),
    upstreamName: String(row.upstream_name),
    toolId: String(row.tool_id),
    configRevision: Number(row.config_revision),
    scopeRevision: Number(row.scope_revision),
    schemaVersion: String(row.schema_version),
    descriptor: parseJson<IndexedToolDescriptor>(row.sanitized_descriptor_json, {
      toolId: String(row.tool_id),
      name: String(row.upstream_name),
      description: "",
      source: String(row.connector_id),
      domain: "other",
      signature: "()",
      schemaVersion: String(row.schema_version),
    }),
    inputSchema: parseJson<Record<string, unknown>>(row.schema_json, {
      type: "object",
      properties: {},
    }),
    refreshedAt: String(row.refreshed_at),
    expiresAt: String(row.expires_at),
  };
}

export class ToolGatewayStore {
  private readonly database: BotvisDatabase;
  private readonly db: NodeSqlite.DatabaseSync;
  private readonly now: () => Date;

  constructor(database: BotvisDatabase, now: () => Date = () => new Date()) {
    this.database = database;
    this.db = database.handle;
    this.now = now;
  }

  getManagedConnector(idOrName: string): ManagedMcpConnectorRecord | null {
    const row = this.db
      .prepare("SELECT * FROM managed_mcp_connectors WHERE id = ? OR name = ? LIMIT 1")
      .get(idOrName, idOrName) as Record<string, unknown> | undefined;
    return row ? rowToConnector(row) : null;
  }

  listManagedConnectors(): ManagedMcpConnectorRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM managed_mcp_connectors ORDER BY name ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map(rowToConnector);
  }

  upsertManagedConnector(input: UpsertManagedConnectorInput): ManagedMcpConnectorRecord {
    const nowIso = this.now().toISOString();
    const existing = input.id
      ? this.getManagedConnector(input.id)
      : this.getManagedConnector(input.name);
    const id = existing?.id ?? input.id ?? `mc_${NodeCrypto.randomUUID().slice(0, 12)}`;
    const configChanged =
      existing !== null &&
      ((input.transport !== undefined && input.transport !== existing.transport) ||
        (input.command !== undefined && (input.command ?? null) !== existing.command) ||
        (input.args !== undefined &&
          JSON.stringify(input.args) !== JSON.stringify(existing.args)) ||
        (input.url !== undefined && (input.url ?? null) !== existing.url) ||
        (input.env !== undefined && JSON.stringify(input.env) !== JSON.stringify(existing.env)) ||
        (input.headers !== undefined &&
          JSON.stringify(input.headers) !== JSON.stringify(existing.headers)) ||
        (input.secretBindings !== undefined &&
          JSON.stringify(input.secretBindings) !== JSON.stringify(existing.secretBindings)));
    const scopeChanged =
      existing !== null &&
      ((input.accountBindingId !== undefined &&
        (input.accountBindingId ?? null) !== existing.accountBindingId) ||
        (input.accessPolicy !== undefined && input.accessPolicy !== existing.accessPolicy) ||
        (input.allowedBotIds !== undefined &&
          JSON.stringify(input.allowedBotIds) !== JSON.stringify(existing.allowedBotIds)) ||
        (input.ownerBotId !== undefined && (input.ownerBotId ?? null) !== existing.ownerBotId));

    const nextConfigRev = existing ? existing.configRevision + (configChanged ? 1 : 0) : 1;
    const nextScopeRev = existing ? existing.scopeRevision + (scopeChanged ? 1 : 0) : 1;
    const nextEnabled = input.enabled ?? existing?.enabled ?? true;
    const nextLifecycle: ManagedConnectorLifecycleState =
      input.lifecycleState ??
      (!nextEnabled
        ? "disabled"
        : existing && (configChanged || scopeChanged)
          ? "managed_enabled"
          : (existing?.lifecycleState ?? "managed_enabled"));

    this.db
      .prepare(
        `INSERT INTO managed_mcp_connectors (
          id, name, display_name, transport, command, args_json, url, env_json, headers_json,
          secret_bindings_json, account_binding_id, owner_bot_id, access_policy, allowed_bot_ids_json,
          enabled, trusted, lifecycle_state, config_revision, scope_revision, active_generation,
          indexed_tool_count, last_refreshed_at, expires_at, last_error, source_ref, source_client,
          source_config_path, source_project_path, source_revision, stashed_direct, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          display_name = excluded.display_name,
          transport = excluded.transport,
          command = excluded.command,
          args_json = excluded.args_json,
          url = excluded.url,
          env_json = excluded.env_json,
          headers_json = excluded.headers_json,
          secret_bindings_json = excluded.secret_bindings_json,
          account_binding_id = excluded.account_binding_id,
          owner_bot_id = excluded.owner_bot_id,
          access_policy = excluded.access_policy,
          allowed_bot_ids_json = excluded.allowed_bot_ids_json,
          enabled = excluded.enabled,
          trusted = excluded.trusted,
          lifecycle_state = excluded.lifecycle_state,
          config_revision = excluded.config_revision,
          scope_revision = excluded.scope_revision,
          source_ref = excluded.source_ref,
          source_client = excluded.source_client,
          source_config_path = excluded.source_config_path,
          source_project_path = excluded.source_project_path,
          source_revision = excluded.source_revision,
          stashed_direct = excluded.stashed_direct,
          updated_at = excluded.updated_at`,
      )
      .run(
        id,
        input.name,
        input.displayName ?? existing?.displayName ?? null,
        input.transport,
        input.command ?? existing?.command ?? null,
        JSON.stringify(input.args ?? existing?.args ?? []),
        input.url ?? existing?.url ?? null,
        JSON.stringify(input.env ?? existing?.env ?? {}),
        JSON.stringify(input.headers ?? existing?.headers ?? {}),
        JSON.stringify(input.secretBindings ?? existing?.secretBindings ?? {}),
        input.accountBindingId !== undefined
          ? (input.accountBindingId ?? null)
          : (existing?.accountBindingId ?? null),
        input.ownerBotId !== undefined
          ? (input.ownerBotId ?? null)
          : (existing?.ownerBotId ?? null),
        input.accessPolicy ?? existing?.accessPolicy ?? "workspace",
        JSON.stringify(input.allowedBotIds ?? existing?.allowedBotIds ?? []),
        nextEnabled ? 1 : 0,
        (input.trusted ?? existing?.trusted ?? true) ? 1 : 0,
        nextLifecycle,
        nextConfigRev,
        nextScopeRev,
        existing?.activeGeneration ?? 0,
        existing?.indexedToolCount ?? 0,
        existing?.lastRefreshedAt ?? null,
        existing?.expiresAt ?? null,
        existing?.lastError ?? null,
        input.sourceRef !== undefined ? (input.sourceRef ?? null) : (existing?.sourceRef ?? null),
        input.sourceClient !== undefined
          ? (input.sourceClient ?? null)
          : (existing?.sourceClient ?? null),
        input.sourceConfigPath !== undefined
          ? (input.sourceConfigPath ?? null)
          : (existing?.sourceConfigPath ?? null),
        input.sourceProjectPath !== undefined
          ? (input.sourceProjectPath ?? null)
          : (existing?.sourceProjectPath ?? null),
        input.sourceRevision !== undefined
          ? (input.sourceRevision ?? null)
          : (existing?.sourceRevision ?? null),
        (input.stashedDirect ?? existing?.stashedDirect ?? false) ? 1 : 0,
        existing?.createdAt ?? nowIso,
        nowIso,
      );
    return this.getManagedConnector(id)!;
  }

  setConnectorStatus(
    connectorId: string,
    patch: {
      readonly lifecycleState?: ManagedConnectorLifecycleState | undefined;
      readonly enabled?: boolean | undefined;
      readonly lastError?: string | null | undefined;
      readonly stashedDirect?: boolean | undefined;
      readonly sourceRevision?: string | null | undefined;
    },
  ): ManagedMcpConnectorRecord | null {
    const existing = this.getManagedConnector(connectorId);
    if (!existing) return null;
    this.db
      .prepare(
        `UPDATE managed_mcp_connectors
         SET lifecycle_state = ?, enabled = ?, last_error = ?, stashed_direct = ?, source_revision = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.lifecycleState ?? existing.lifecycleState,
        (patch.enabled ?? existing.enabled) ? 1 : 0,
        patch.lastError !== undefined ? patch.lastError : existing.lastError,
        (patch.stashedDirect ?? existing.stashedDirect) ? 1 : 0,
        patch.sourceRevision !== undefined ? patch.sourceRevision : existing.sourceRevision,
        this.now().toISOString(),
        existing.id,
      );
    return this.getManagedConnector(existing.id);
  }

  deleteManagedConnector(connectorId: string): boolean {
    const existing = this.getManagedConnector(connectorId);
    if (!existing) return false;
    const toolIds = (
      this.db
        .prepare("SELECT tool_id FROM mcp_tool_index WHERE connector_id = ?")
        .all(existing.id) as Array<{ tool_id: string }>
    ).map((r) => r.tool_id);
    this.database.transaction(() => {
      this.db.prepare("DELETE FROM mcp_tool_index WHERE connector_id = ?").run(existing.id);
      for (const tid of toolIds) {
        this.db.prepare("DELETE FROM thread_tool_use WHERE tool_id = ?").run(tid);
        this.db.prepare("DELETE FROM bot_tool_affinity WHERE tool_id = ?").run(tid);
      }
      this.db.prepare("DELETE FROM managed_mcp_connectors WHERE id = ?").run(existing.id);
    });
    return true;
  }

  clearConnectorIndexCache(connectorId: string): number {
    const existing = this.getManagedConnector(connectorId);
    if (!existing) return 0;
    const res = this.db
      .prepare("DELETE FROM mcp_tool_index WHERE connector_id = ?")
      .run(existing.id);
    this.db
      .prepare(
        `UPDATE managed_mcp_connectors
         SET indexed_tool_count = 0, last_refreshed_at = NULL, expires_at = NULL,
             lifecycle_state = CASE WHEN enabled = 1 THEN 'managed_enabled' ELSE 'disabled' END,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(this.now().toISOString(), existing.id);
    return Number(res.changes);
  }

  /**
   * Atomically commits a full index generation only if the connector still exists, is enabled,
   * and matches the configRevision/scopeRevision captured when indexing began.
   */
  commitConnectorIndexGeneration(input: {
    readonly scopeKey: string;
    readonly connectorId: string;
    readonly expectedConfigRevision: number;
    readonly expectedScopeRevision: number;
    readonly refreshedAt: string;
    readonly expiresAt: string;
    readonly tools: ReadonlyArray<{
      readonly upstreamName: string;
      readonly schemaVersion: string;
      readonly descriptor: IndexedToolDescriptor;
      readonly inputSchema: Record<string, unknown>;
    }>;
  }): { readonly committed: boolean; readonly generation: number; readonly reason?: string } {
    return this.database.transaction(() => {
      const current = this.getManagedConnector(input.connectorId);
      if (!current) return { committed: false, generation: 0, reason: "connector_deleted" };
      if (!current.enabled) {
        return {
          committed: false,
          generation: current.activeGeneration,
          reason: "connector_disabled",
        };
      }
      if (
        current.configRevision !== input.expectedConfigRevision ||
        current.scopeRevision !== input.expectedScopeRevision
      ) {
        return { committed: false, generation: current.activeGeneration, reason: "stale_revision" };
      }

      const nextGeneration = current.activeGeneration + 1;
      const insertStmt = this.db.prepare(
        `INSERT INTO mcp_tool_index (
          scope_key, connector_id, generation, upstream_name, tool_id,
          config_revision, scope_revision, schema_version,
          sanitized_descriptor_json, schema_json, refreshed_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tool_id) DO UPDATE SET
          generation = excluded.generation,
          config_revision = excluded.config_revision,
          scope_revision = excluded.scope_revision,
          schema_version = excluded.schema_version,
          sanitized_descriptor_json = excluded.sanitized_descriptor_json,
          schema_json = excluded.schema_json,
          refreshed_at = excluded.refreshed_at,
          expires_at = excluded.expires_at`,
      );
      for (const tool of input.tools) {
        const toolId = makeExternalToolId(input.scopeKey, current.id, tool.upstreamName);
        const descriptor: IndexedToolDescriptor = {
          ...tool.descriptor,
          toolId,
          schemaVersion: tool.schemaVersion,
        };
        insertStmt.run(
          input.scopeKey,
          current.id,
          nextGeneration,
          tool.upstreamName,
          toolId,
          current.configRevision,
          current.scopeRevision,
          tool.schemaVersion,
          JSON.stringify(descriptor),
          JSON.stringify(tool.inputSchema),
          input.refreshedAt,
          input.expiresAt,
        );
      }

      this.db
        .prepare(
          "DELETE FROM mcp_tool_index WHERE scope_key = ? AND connector_id = ? AND generation < ?",
        )
        .run(input.scopeKey, current.id, nextGeneration);

      this.db
        .prepare(
          `UPDATE managed_mcp_connectors
           SET active_generation = ?, indexed_tool_count = ?, last_refreshed_at = ?, expires_at = ?,
               lifecycle_state = 'index_ready', last_error = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextGeneration,
          input.tools.length,
          input.refreshedAt,
          input.expiresAt,
          this.now().toISOString(),
          current.id,
        );

      return { committed: true, generation: nextGeneration };
    });
  }

  listActiveIndexedTools(scopeKey: string, connectorId?: string): IndexedToolRecord[] {
    const rows = (
      connectorId
        ? this.db
            .prepare(
              `SELECT idx.* FROM mcp_tool_index idx
               INNER JOIN managed_mcp_connectors c ON c.id = idx.connector_id
               WHERE idx.scope_key = ? AND idx.connector_id = ? AND idx.generation = c.active_generation`,
            )
            .all(scopeKey, connectorId)
        : this.db
            .prepare(
              `SELECT idx.* FROM mcp_tool_index idx
               INNER JOIN managed_mcp_connectors c ON c.id = idx.connector_id
               WHERE idx.scope_key = ? AND idx.generation = c.active_generation`,
            )
            .all(scopeKey)
    ) as Array<Record<string, unknown>>;
    return rows.map(rowToIndexedTool);
  }

  getIndexedToolById(scopeKey: string, toolId: string): IndexedToolRecord | null {
    const row = this.db
      .prepare(
        `SELECT idx.* FROM mcp_tool_index idx
         INNER JOIN managed_mcp_connectors c ON c.id = idx.connector_id
         WHERE idx.scope_key = ? AND idx.tool_id = ? AND idx.generation = c.active_generation
         LIMIT 1`,
      )
      .get(scopeKey, toolId) as Record<string, unknown> | undefined;
    return row ? rowToIndexedTool(row) : null;
  }

  recordToolSelection(input: {
    readonly scopeKey: string;
    readonly threadId: string;
    readonly toolId: string;
    readonly schemaVersion: string;
  }): void {
    const nowIso = this.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO thread_tool_use (scope_key, thread_id, tool_id, schema_version, last_selected_at, bounded_success_count)
         VALUES (?, ?, ?, ?, ?, 0)
         ON CONFLICT(scope_key, thread_id, tool_id) DO UPDATE SET
           schema_version = excluded.schema_version,
           last_selected_at = excluded.last_selected_at`,
      )
      .run(input.scopeKey, input.threadId, input.toolId, input.schemaVersion, nowIso);
  }

  /**
   * Records a successful tool call atomically with deduplication by callId.
   * Bot affinity updates only for interactive non-batch Bot threads.
   */
  recordToolSuccess(input: {
    readonly scopeKey: string;
    readonly threadId: string;
    readonly botId: string | null;
    readonly toolId: string;
    readonly schemaVersion: string;
    readonly callId?: string | undefined;
    readonly isBatchOrScheduled?: boolean | undefined;
  }): { readonly recorded: boolean; readonly deduplicated: boolean } {
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const nowMs = nowDate.getTime();
    return this.database.transaction(() => {
      if (input.callId) {
        const dup = this.db
          .prepare(
            "SELECT 1 FROM tool_usage_dedup WHERE scope_key = ? AND thread_id = ? AND tool_id = ? AND call_id = ?",
          )
          .get(input.scopeKey, input.threadId, input.toolId, input.callId);
        if (dup) return { recorded: false, deduplicated: true };
        this.db
          .prepare(
            "INSERT INTO tool_usage_dedup (scope_key, thread_id, tool_id, call_id, recorded_at) VALUES (?, ?, ?, ?, ?)",
          )
          .run(input.scopeKey, input.threadId, input.toolId, input.callId, nowIso);
      }

      const prevThreadRow = this.db
        .prepare(
          "SELECT bounded_success_count FROM thread_tool_use WHERE scope_key = ? AND thread_id = ? AND tool_id = ?",
        )
        .get(input.scopeKey, input.threadId, input.toolId) as
        | { bounded_success_count: number }
        | undefined;
      const prevCount = Number(prevThreadRow?.bounded_success_count ?? 0);
      const isFirstThreadSuccess = prevCount === 0;
      const prevContribution = isFirstThreadSuccess
        ? 0
        : Math.min(
            THREAD_MAX_CONTRIBUTION,
            THREAD_FIRST_SUCCESS_WEIGHT + (prevCount - 1) * THREAD_REPEAT_SUCCESS_WEIGHT,
          );
      const nextCount = prevCount + 1;
      const nextContribution = Math.min(
        THREAD_MAX_CONTRIBUTION,
        THREAD_FIRST_SUCCESS_WEIGHT + (nextCount - 1) * THREAD_REPEAT_SUCCESS_WEIGHT,
      );
      const deltaWeight = Math.max(0, nextContribution - prevContribution);

      this.db
        .prepare(
          `INSERT INTO thread_tool_use (scope_key, thread_id, tool_id, schema_version, last_selected_at, last_success_at, bounded_success_count)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope_key, thread_id, tool_id) DO UPDATE SET
             schema_version = excluded.schema_version,
             last_selected_at = excluded.last_selected_at,
             last_success_at = excluded.last_success_at,
             bounded_success_count = excluded.bounded_success_count`,
        )
        .run(
          input.scopeKey,
          input.threadId,
          input.toolId,
          input.schemaVersion,
          nowIso,
          nowIso,
          nextCount,
        );

      if (input.botId && !input.isBatchOrScheduled) {
        const existingAff = this.db
          .prepare(
            "SELECT decayed_score, last_success_at, success_count, distinct_thread_count FROM bot_tool_affinity WHERE scope_key = ? AND bot_id = ? AND tool_id = ?",
          )
          .get(input.scopeKey, input.botId, input.toolId) as
          | {
              decayed_score: number;
              last_success_at: string;
              success_count: number;
              distinct_thread_count: number;
            }
          | undefined;
        const decayedPrev = existingAff
          ? decayAffinityScore(
              Number(existingAff.decayed_score),
              existingAff.last_success_at,
              nowMs,
            )
          : 0;
        const nextScore = decayedPrev + deltaWeight;
        const nextSuccessCount = Number(existingAff?.success_count ?? 0) + 1;
        const nextDistinctThreads =
          Number(existingAff?.distinct_thread_count ?? 0) + (isFirstThreadSuccess ? 1 : 0);

        this.db
          .prepare(
            `INSERT INTO bot_tool_affinity (scope_key, bot_id, tool_id, decayed_score, last_success_at, success_count, distinct_thread_count)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(scope_key, bot_id, tool_id) DO UPDATE SET
               decayed_score = excluded.decayed_score,
               last_success_at = excluded.last_success_at,
               success_count = excluded.success_count,
               distinct_thread_count = excluded.distinct_thread_count`,
          )
          .run(
            input.scopeKey,
            input.botId,
            input.toolId,
            nextScore,
            nowIso,
            nextSuccessCount,
            nextDistinctThreads,
          );

        const countRow = this.db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM bot_tool_affinity WHERE scope_key = ? AND bot_id = ?",
          )
          .get(input.scopeKey, input.botId) as { cnt: number };
        if (Number(countRow.cnt) > MAX_BOT_AFFINITY_ITEMS) {
          this.db
            .prepare(
              `DELETE FROM bot_tool_affinity
               WHERE scope_key = ? AND bot_id = ? AND tool_id NOT IN (
                 SELECT tool_id FROM bot_tool_affinity
                 WHERE scope_key = ? AND bot_id = ?
                 ORDER BY decayed_score DESC, last_success_at DESC
                 LIMIT ?
               )`,
            )
            .run(input.scopeKey, input.botId, input.scopeKey, input.botId, MAX_BOT_AFFINITY_ITEMS);
        }
      }

      return { recorded: true, deduplicated: false };
    });
  }

  getThreadWorkingSet(
    scopeKey: string,
    threadId: string,
    limit = MAX_THREAD_RECOVERY_IDS,
  ): ThreadToolUseRecord[] {
    const capped = Math.min(MAX_THREAD_RECOVERY_IDS, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT * FROM thread_tool_use
         WHERE scope_key = ? AND thread_id = ?
         ORDER BY COALESCE(last_success_at, last_selected_at) DESC
         LIMIT ?`,
      )
      .all(scopeKey, threadId, capped) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      scopeKey: String(row.scope_key),
      threadId: String(row.thread_id),
      toolId: String(row.tool_id),
      schemaVersion: String(row.schema_version),
      lastSelectedAt: String(row.last_selected_at),
      lastSuccessAt: row.last_success_at ? String(row.last_success_at) : null,
      boundedSuccessCount: Number(row.bounded_success_count),
    }));
  }

  getBotAffinities(
    scopeKey: string,
    botId: string,
    nowMs = this.now().getTime(),
    limit = MAX_BOT_AFFINITY_ITEMS,
  ): BotToolAffinityRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM bot_tool_affinity
         WHERE scope_key = ? AND bot_id = ?
         LIMIT ?`,
      )
      .all(scopeKey, botId, limit) as Array<Record<string, unknown>>;
    return rows
      .map((row) => ({
        scopeKey: String(row.scope_key),
        botId: String(row.bot_id),
        toolId: String(row.tool_id),
        decayedScore: decayAffinityScore(
          Number(row.decayed_score),
          String(row.last_success_at),
          nowMs,
        ),
        lastSuccessAt: String(row.last_success_at),
        successCount: Number(row.success_count),
        distinctThreadCount: Number(row.distinct_thread_count),
      }))
      .sort((a, b) => b.decayedScore - a.decayedScore || a.toolId.localeCompare(b.toolId));
  }

  clearBotAffinity(botId: string): number {
    const res = this.db.prepare("DELETE FROM bot_tool_affinity WHERE bot_id = ?").run(botId);
    return Number(res.changes);
  }

  purgeToolWorkingSets(toolId: string): void {
    this.db.prepare("DELETE FROM thread_tool_use WHERE tool_id = ?").run(toolId);
    this.db.prepare("DELETE FROM bot_tool_affinity WHERE tool_id = ?").run(toolId);
  }
}
