// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import type * as NodeSqlite from "node:sqlite";
import { sanitizeBotCapabilityModelOverrides } from "@botvis/contracts";
import { BotAssetStore } from "./asset-store.ts";
import { GovernanceStore } from "./governance-store.ts";
import { id, stableProjectKey } from "./id.ts";
import { InboxStore } from "./inbox-store.ts";
import { assertValidCredentialRef } from "./keychain.ts";
import { OntologyStore } from "./ontology-store.ts";
import { OsPlatformStore } from "./os-platform-store.ts";
import { ProactiveStore } from "./proactive-store.ts";
import { ToolGatewayStore } from "./tool-gateway-store.ts";
import {
  BotvisDatabase,
  EventLogStore,
  IdempotencyStore,
  openDatabase,
  parseJson,
  PROJECTION_SCHEMA_VERSION,
  type BotvisDatabaseOptions,
} from "./projection-db.ts";
import { QuickCommandStore } from "./quick-command-store.ts";
import { ScheduleStore } from "./schedule-store.ts";
import {
  SqliteExecutionPersistence,
  type AgentAccount,
  type ApprovalRequest,
  type ArtifactRecord,
  type BotConnectorSlotBinding,
  type BotMemoryEntry,
  type BotMemoryPolicy,
  type BotUiSurfaceConfig,
  type BotProfile,
  type BotProjectScope,
  type BotStarterPrompt,
  type DomainEvent,
  type HandoffRecord,
  type MemoryEntityLink,
  type MemoryLinkArchive,
  type MigrationAssetBundle,
  type MigrationImportReport,
  type PermissionMode,
  type ProjectCandidate,
  type ProjectHealthObservation,
  type ProjectInstance,
  type ProjectKind,
  type ProjectRootGroup,
  type ProjectStatus,
  type QuotaSnapshot,
  type Run,
  type SecretMetadata,
  type Task,
  type TaskProjectLink,
  type TaskStatus,
} from "./types.ts";

export * from "./projection-db.ts";
export * from "./inbox-store.ts";
export * from "./schedule-store.ts";
export * from "./governance-store.ts";
export * from "./ontology-store.ts";
export * from "./quick-command-store.ts";
export * from "./asset-store.ts";
export * from "./os-platform-store.ts";
export * from "./proactive-store.ts";
export * from "./tool-gateway-store.ts";

export interface BotvisProjectionsStoreOptions extends BotvisDatabaseOptions {
  dbPath?: string | undefined;
  database?: BotvisDatabase | undefined;
  now?: (() => Date) | undefined;
}

export interface RebuildProjectionsResult {
  replayedEvents: number;
  tasks: number;
  projects: number;
  runs: number;
  handoffs: number;
  approvals: number;
}

function rowToRootGroup(row: Record<string, unknown>): ProjectRootGroup {
  return {
    id: String(row.id),
    name: String(row.name),
    hostId: String(row.host_id),
    path: String(row.path),
    maxDepth: Number(row.max_depth),
    includePatterns: parseJson<string[]>(row.include_patterns, []),
    excludePatterns: parseJson<string[]>(row.exclude_patterns, []),
    scanMode: "manual_review_then_incremental",
    status: String(row.status) as ProjectRootGroup["status"],
    lastScanAt: row.last_scan_at ? String(row.last_scan_at) : null,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

function rowToProject(row: Record<string, unknown>): ProjectInstance {
  return {
    id: String(row.id),
    rootGroupId: String(row.root_group_id),
    hostId: String(row.host_id),
    stableKey: String(row.stable_key),
    name: String(row.name),
    realPath: String(row.real_path),
    workspaceRoot: String(row.workspace_root),
    gitCommonDir: row.git_common_dir ? String(row.git_common_dir) : null,
    remoteUrl: row.remote_url ? String(row.remote_url) : null,
    defaultBranch: row.default_branch ? String(row.default_branch) : null,
    scanFingerprint: String(row.scan_fingerprint),
    kind: String(row.kind) as ProjectKind,
    derivedTags: parseJson<string[]>(row.derived_tags, []),
    userTags: parseJson<string[]>(row.user_tags, []),
    aliases: parseJson<string[]>(row.aliases, []),
    logoRef: row.logo_ref ? String(row.logo_ref) : null,
    userLogoRef: row.user_logo_ref ? String(row.user_logo_ref) : null,
    logoArtifactId: row.logo_artifact_id ? String(row.logo_artifact_id) : null,
    status: String(row.status) as ProjectStatus,
    healthStatus: (row.health_status
      ? String(row.health_status)
      : "unknown") as ProjectInstance["healthStatus"],
    healthSource: (row.health_source
      ? String(row.health_source)
      : null) as ProjectInstance["healthSource"],
    healthSummary: row.health_summary ? String(row.health_summary) : null,
    healthObservedAt: row.health_observed_at ? String(row.health_observed_at) : null,
    lastSeenAt: row.last_seen_at ? String(row.last_seen_at) : null,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

const DEFAULT_BOT_MEMORY_POLICY: BotMemoryPolicy = {
  autoRecordRoutineFacts: true,
  confirmOnConflictUpdate: false,
  confirmOnForget: true,
  confirmOnCrossProjectPromote: true,
  inheritGlobalMemory: true,
  shareProjectMemory: true,
};

function normalizeBotMemoryPolicy(raw?: Partial<BotMemoryPolicy> | null): BotMemoryPolicy {
  return {
    autoRecordRoutineFacts:
      raw?.autoRecordRoutineFacts ?? DEFAULT_BOT_MEMORY_POLICY.autoRecordRoutineFacts,
    confirmOnConflictUpdate:
      raw?.confirmOnConflictUpdate ?? DEFAULT_BOT_MEMORY_POLICY.confirmOnConflictUpdate,
    confirmOnForget: raw?.confirmOnForget ?? DEFAULT_BOT_MEMORY_POLICY.confirmOnForget,
    confirmOnCrossProjectPromote:
      raw?.confirmOnCrossProjectPromote ?? DEFAULT_BOT_MEMORY_POLICY.confirmOnCrossProjectPromote,
    inheritGlobalMemory: raw?.inheritGlobalMemory ?? DEFAULT_BOT_MEMORY_POLICY.inheritGlobalMemory,
    shareProjectMemory: raw?.shareProjectMemory ?? DEFAULT_BOT_MEMORY_POLICY.shareProjectMemory,
  };
}

function normalizeBotProjectScope(
  raw?: Partial<BotProjectScope> | null,
  legacyAllowedRootGroupIds?: string[],
  legacyAllowedTags?: string[],
): BotProjectScope {
  if (raw?.mode === "all" || raw?.mode === "filter" || raw?.mode === "explicit") {
    return {
      mode: raw.mode,
      ...(raw.rootGroupIds ? { rootGroupIds: [...raw.rootGroupIds] } : {}),
      ...(raw.tags ? { tags: [...raw.tags] } : {}),
      ...(raw.projectIds ? { projectIds: [...raw.projectIds] } : {}),
      ...(raw.excludeProjectIds ? { excludeProjectIds: [...raw.excludeProjectIds] } : {}),
    };
  }
  if ((legacyAllowedRootGroupIds?.length ?? 0) > 0 || (legacyAllowedTags?.length ?? 0) > 0) {
    return {
      mode: "filter",
      ...(legacyAllowedRootGroupIds?.length
        ? { rootGroupIds: [...legacyAllowedRootGroupIds] }
        : {}),
      ...(legacyAllowedTags?.length ? { tags: [...legacyAllowedTags] } : {}),
    };
  }
  return { mode: "all" };
}

function normalizeBotStarterPrompts(raw: unknown): BotStarterPrompt[] {
  if (!Array.isArray(raw)) return [];
  const prompts: BotStarterPrompt[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === "string" ? rec.label.trim() : "";
    const prompt = typeof rec.prompt === "string" ? rec.prompt.trim() : "";
    if (!label || !prompt) continue;
    prompts.push({ label, prompt });
    if (prompts.length >= 4) break;
  }
  return prompts;
}

function normalizeBotModelOptions(
  raw: unknown,
): ReadonlyArray<{ readonly id: string; readonly value: string | boolean }> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const normalized: Array<{ readonly id: string; readonly value: string | boolean }> = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as { id?: unknown; value?: unknown };
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const value = record.value;
    if (!id || (typeof value !== "string" && typeof value !== "boolean")) continue;
    normalized.push({ id, value });
  }
  return normalized.length > 0 ? normalized : undefined;
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function rowToBot(row: Record<string, unknown>): BotProfile {
  const allowedRootGroupIds = parseJson<string[]>(row.allowed_root_group_ids, []);
  const allowedTags = parseJson<string[]>(row.allowed_tags, []);
  const parsedScope = parseJson<Partial<BotProjectScope> | null>(row.project_scope_json, null);
  const parsedMemoryPolicy = parseJson<Partial<BotMemoryPolicy> | null>(
    row.memory_policy_json,
    null,
  );
  const defaultInstanceId = normalizeOptionalString(row.default_instance_id) ?? null;
  const provider =
    normalizeOptionalString(row.default_provider) ?? normalizeOptionalString(row.provider);
  const model = normalizeOptionalString(row.default_model) ?? normalizeOptionalString(row.model);
  const defaultModelOptions = normalizeBotModelOptions(
    parseJson<unknown>(row.default_model_options_json, []),
  );
  const skillIds = parseJson<string[]>(row.skill_ids, parseJson<string[]>(row.skills, []));
  const starterPrompts = normalizeBotStarterPrompts(parseJson<unknown>(row.starter_prompts, []));
  const enabledConnectorSlots =
    typeof row.enabled_connector_slots_json === "string" &&
    row.enabled_connector_slots_json.trim().length > 0
      ? parseJson<string[]>(row.enabled_connector_slots_json, [])
      : undefined;
  const connectorBindings =
    typeof row.connector_bindings_json === "string" && row.connector_bindings_json.trim().length > 0
      ? parseJson<Record<string, BotConnectorSlotBinding>>(row.connector_bindings_json, {})
      : undefined;
  const capabilityModelOverrides =
    typeof row.capability_model_overrides_json === "string" &&
    row.capability_model_overrides_json.trim().length > 0
      ? sanitizeBotCapabilityModelOverrides(
          parseJson<unknown>(row.capability_model_overrides_json, undefined),
        )
      : undefined;
  const guardrails =
    typeof row.guardrails_json === "string" && row.guardrails_json.trim().length > 0
      ? parseJson<BotProfile["guardrails"]>(row.guardrails_json, undefined)
      : undefined;
  return {
    id: String(row.id),
    name: String(row.name),
    role: row.role ? (String(row.role) as BotProfile["role"]) : undefined,
    enabled: Boolean(row.enabled),
    avatar: row.avatar ? String(row.avatar) : null,
    description: row.description ? String(row.description) : undefined,
    instructions: row.instructions ? String(row.instructions) : undefined,
    localOverride: row.local_override ? String(row.local_override) : undefined,
    packInstanceId: row.pack_instance_id ? String(row.pack_instance_id) : null,
    packLogicalKey: row.pack_logical_key ? String(row.pack_logical_key) : null,
    packUpstreamRemoved: Boolean(row.pack_upstream_removed),
    protectionMode: row.protection_mode === "store_protected" ? "store_protected" : "local_share",
    publisherType:
      row.publisher_type === "official" || row.publisher_type === "developer"
        ? row.publisher_type
        : null,
    licenseType: row.license_type ? String(row.license_type) : null,
    ...(row.app_install_channel === "store_prod" || row.app_install_channel === "dev_local"
      ? { appInstallChannel: row.app_install_channel }
      : {}),
    ...(row.dev_source_slug ? { devSourceSlug: String(row.dev_source_slug) } : {}),
    ...(row.dev_build_version ? { devBuildVersion: String(row.dev_build_version) } : {}),
    ...(enabledConnectorSlots !== undefined ? { enabledConnectorSlots } : {}),
    ...(connectorBindings !== undefined ? { connectorBindings } : {}),
    ...(capabilityModelOverrides !== undefined ? { capabilityModelOverrides } : {}),
    ...(guardrails !== undefined ? { guardrails } : {}),
    chatIntro: row.chat_intro ? String(row.chat_intro) : null,
    starterPrompts,
    customRoleLabel: row.custom_role_label ? String(row.custom_role_label) : null,
    projectScope: normalizeBotProjectScope(parsedScope, allowedRootGroupIds, allowedTags),
    skillIds,
    memoryPolicy: normalizeBotMemoryPolicy(parsedMemoryPolicy),
    defaultInstanceId,
    defaultProvider: provider,
    defaultModel: model,
    ...(defaultModelOptions ? { defaultModelOptions } : {}),
    policyRef: row.policy_ref ? String(row.policy_ref) : null,
    tags: parseJson<string[]>(row.tags, []),
    capabilities: parseJson<string[]>(row.capabilities, []),
    provider,
    model,
    allowedRootGroupIds,
    allowedTags,
    toolWhitelist: parseJson<string[]>(row.tool_whitelist, []),
    skills: skillIds,
    permissionMode: row.permission_mode
      ? (String(row.permission_mode) as BotProfile["permissionMode"])
      : undefined,
    triggerStatuses: parseJson<TaskStatus[]>(row.trigger_statuses, []),
    fallbackBotId: row.fallback_bot_id ? String(row.fallback_bot_id) : null,
    tapFirstInteractive:
      row.tap_first_interactive === undefined || row.tap_first_interactive === null
        ? true
        : Boolean(row.tap_first_interactive),
    uiSurface: parseJson<BotUiSurfaceConfig | null>(row.ui_surface_json, null),
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

export class BotvisProjectionsStore {
  readonly database: BotvisDatabase;
  readonly sqliteHandle: NodeSqlite.DatabaseSync;
  readonly execution: SqliteExecutionPersistence;
  readonly events: EventLogStore;
  readonly idempotency: IdempotencyStore;
  readonly inbox: InboxStore;
  readonly schedules: ScheduleStore;
  readonly governance: GovernanceStore;
  readonly ontology: OntologyStore;
  readonly quickCommands: QuickCommandStore;
  readonly assets: BotAssetStore;
  readonly osPlatform: OsPlatformStore;
  readonly proactive: ProactiveStore;
  readonly toolGateway: ToolGatewayStore;
  private readonly now: () => Date;

  constructor(options: BotvisProjectionsStoreOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.database = options.database ?? openDatabase(options.dbPath ?? ":memory:", options);
    this.sqliteHandle = this.database.handle;
    this.execution = new SqliteExecutionPersistence(this.sqliteHandle);
    this.events = new EventLogStore(this.sqliteHandle);
    this.idempotency = new IdempotencyStore(this.sqliteHandle);
    this.inbox = new InboxStore(this.database, this.events, this.idempotency, this.now);
    this.schedules = new ScheduleStore(this.database, this.inbox, this.events, this.now);
    this.governance = new GovernanceStore(this.database, this.inbox, this.events, this.now);
    this.ontology = new OntologyStore(this.database, this.governance, this.events, this.now);
    this.quickCommands = new QuickCommandStore(this.database, this.now);
    this.assets = new BotAssetStore(this.database, this.now);
    this.osPlatform = new OsPlatformStore(this.database, this.now);
    this.proactive = new ProactiveStore(this.database, this.events, this.now);
    this.toolGateway = new ToolGatewayStore(this.database, this.now);
  }

  onMemoriesChanged(listener: (entries: readonly BotMemoryEntry[]) => void): () => void {
    return this.database.onMemoriesChanged(listener);
  }

  close(): void {
    this.database.close();
  }

  getMeta(key: string): string | null {
    const row = this.sqliteHandle
      .prepare("SELECT value FROM app_metadata WHERE key = ?")
      .get(key) as { value?: string } | undefined;
    return typeof row?.value === "string" ? row.value : null;
  }

  setMeta(key: string, value: string): void {
    const nowIso = this.now().toISOString();
    this.sqliteHandle
      .prepare(
        `INSERT INTO app_metadata (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, nowIso);
  }

  saveRootGroup(group: ProjectRootGroup): ProjectRootGroup {
    const nowIso = this.now().toISOString();
    const stored: ProjectRootGroup = {
      ...group,
      createdAt: group.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    this.sqliteHandle
      .prepare(
        `INSERT INTO project_root_groups
          (id, name, host_id, path, max_depth, include_patterns, exclude_patterns, scan_mode, status, last_scan_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          name = excluded.name, path = excluded.path, max_depth = excluded.max_depth,
          include_patterns = excluded.include_patterns, exclude_patterns = excluded.exclude_patterns,
          status = excluded.status, last_scan_at = excluded.last_scan_at, updated_at = excluded.updated_at`,
      )
      .run(
        stored.id,
        stored.name,
        stored.hostId,
        stored.path,
        stored.maxDepth,
        JSON.stringify(stored.includePatterns),
        JSON.stringify(stored.excludePatterns),
        stored.scanMode,
        stored.status,
        stored.lastScanAt,
        stored.createdAt ?? nowIso,
        nowIso,
      );
    return stored;
  }

  listRootGroups(): ProjectRootGroup[] {
    const rows = this.sqliteHandle
      .prepare("SELECT * FROM project_root_groups ORDER BY name ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map(rowToRootGroup);
  }

  saveCandidates(candidates: ProjectCandidate[]): void {
    this.database.transaction(() => {
      const stmt = this.sqliteHandle.prepare(
        `INSERT INTO project_candidates
          (id, root_group_id, name, real_path, workspace_root, kind, project_kind, confidence, evidence, derived_tags, review_state, fingerprint, git_common_dir, remote_url, default_branch, logo_ref, logo_candidates, discovered_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET review_state = excluded.review_state, confidence = excluded.confidence, fingerprint = excluded.fingerprint`,
      );
      for (const c of candidates) {
        stmt.run(
          c.id,
          c.rootGroupId,
          c.name ?? null,
          c.realPath,
          c.workspaceRoot,
          c.kind,
          c.projectKind,
          c.confidence,
          JSON.stringify(c.evidence),
          JSON.stringify(c.derivedTags),
          c.reviewState,
          c.fingerprint,
          c.gitCommonDir ?? null,
          c.remoteUrl,
          c.defaultBranch,
          c.logoRef ?? null,
          JSON.stringify(c.logoCandidates ?? []),
          c.discoveredAt,
        );
      }
    });
  }

  listCandidates(): ProjectCandidate[] {
    const rows = this.sqliteHandle
      .prepare("SELECT * FROM project_candidates ORDER BY discovered_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      rootGroupId: String(r.root_group_id),
      name: r.name ? String(r.name) : undefined,
      realPath: String(r.real_path),
      workspaceRoot: String(r.workspace_root),
      kind: String(r.kind) as ProjectCandidate["kind"],
      projectKind: String(r.project_kind) as ProjectKind,
      confidence: Number(r.confidence),
      evidence: parseJson(r.evidence, []),
      derivedTags: parseJson<string[]>(r.derived_tags, []),
      reviewState: String(r.review_state) as ProjectCandidate["reviewState"],
      fingerprint: String(r.fingerprint),
      gitCommonDir: r.git_common_dir ? String(r.git_common_dir) : null,
      remoteUrl: r.remote_url ? String(r.remote_url) : null,
      defaultBranch: r.default_branch ? String(r.default_branch) : null,
      logoRef: r.logo_ref ? String(r.logo_ref) : null,
      logoCandidates: parseJson(r.logo_candidates, []),
      discoveredAt: String(r.discovered_at),
    }));
  }

  private upsertProjectRow(project: ProjectInstance): ProjectInstance {
    const nowIso = this.now().toISOString();
    const stableKey =
      project.stableKey ?? stableProjectKey(project.hostId, project.realPath, project.gitCommonDir);
    this.sqliteHandle
      .prepare(
        `INSERT INTO projects
          (id, root_group_id, host_id, stable_key, name, real_path, workspace_root, git_common_dir, remote_url, default_branch, scan_fingerprint, kind, derived_tags, user_tags, aliases, logo_ref, user_logo_ref, logo_artifact_id, status, health_status, health_source, health_summary, health_observed_at, last_seen_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          name = excluded.name, real_path = excluded.real_path, remote_url = excluded.remote_url,
          status = excluded.status, health_status = excluded.health_status, health_source = excluded.health_source,
          health_summary = excluded.health_summary, health_observed_at = excluded.health_observed_at,
          derived_tags = excluded.derived_tags, user_tags = excluded.user_tags, updated_at = excluded.updated_at`,
      )
      .run(
        project.id,
        project.rootGroupId,
        project.hostId,
        stableKey,
        project.name,
        project.realPath,
        project.workspaceRoot,
        project.gitCommonDir,
        project.remoteUrl,
        project.defaultBranch,
        project.scanFingerprint,
        project.kind,
        JSON.stringify(project.derivedTags),
        JSON.stringify(project.userTags),
        JSON.stringify(project.aliases),
        project.logoRef,
        project.userLogoRef,
        project.logoArtifactId ?? null,
        project.status,
        project.healthStatus ?? "unknown",
        project.healthSource ?? null,
        project.healthSummary ?? null,
        project.healthObservedAt ?? null,
        project.lastSeenAt,
        project.createdAt ?? nowIso,
        project.updatedAt ?? nowIso,
      );
    this.sqliteHandle.prepare("DELETE FROM project_tags WHERE project_id = ?").run(project.id);
    const tagStmt = this.sqliteHandle.prepare(
      "INSERT OR IGNORE INTO project_tags (project_id, tag, source) VALUES (?, ?, ?)",
    );
    for (const tag of project.derivedTags) tagStmt.run(project.id, tag, "derived");
    for (const tag of project.userTags) tagStmt.run(project.id, tag, "user");
    return { ...project, stableKey };
  }

  saveProject(project: ProjectInstance): ProjectInstance {
    return this.database.transaction(() => {
      const saved = this.upsertProjectRow(project);
      this.events.append(
        "project",
        saved.id,
        "project.saved",
        { project: saved },
        this.now().toISOString(),
      );
      return saved;
    });
  }

  getProject(projectId: string): ProjectInstance | null {
    const row = this.sqliteHandle.prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToProject(row) : null;
  }

  listProjects(status?: ProjectStatus): ProjectInstance[] {
    const rows = (
      status
        ? this.sqliteHandle
            .prepare(
              "SELECT * FROM projects WHERE status = ? ORDER BY created_at DESC, rowid DESC, name ASC",
            )
            .all(status)
        : this.sqliteHandle
            .prepare("SELECT * FROM projects ORDER BY created_at DESC, rowid DESC, name ASC")
            .all()
    ) as Array<Record<string, unknown>>;
    return rows.map(rowToProject);
  }

  recordProjectHealth(obs: ProjectHealthObservation): ProjectHealthObservation {
    return this.database.transaction(() => {
      const stored: ProjectHealthObservation = { ...obs, id: obs.id ?? id("ph") };
      this.sqliteHandle
        .prepare(
          `INSERT INTO project_health (id, project_id, source, health_status, observed_at, last_error, details_ref, summary, metadata)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          stored.id ?? id("ph"),
          stored.projectId,
          stored.source,
          stored.healthStatus,
          stored.observedAt,
          stored.lastError,
          stored.detailsRef,
          stored.summary ?? null,
          JSON.stringify(stored.metadata ?? {}),
        );
      this.sqliteHandle
        .prepare(
          "UPDATE projects SET health_status = ?, health_source = ?, health_summary = ?, health_observed_at = ? WHERE id = ?",
        )
        .run(
          stored.healthStatus,
          stored.source,
          stored.summary ?? stored.lastError ?? stored.healthStatus,
          stored.observedAt,
          stored.projectId,
        );
      this.events.append(
        "project",
        stored.projectId,
        "project.health_observed",
        { observation: stored },
        stored.observedAt,
      );
      return stored;
    });
  }

  listProjectHealth(projectId?: string, limit = 1000): ProjectHealthObservation[] {
    const rows = (
      projectId
        ? this.sqliteHandle
            .prepare(
              "SELECT * FROM project_health WHERE project_id = ? ORDER BY observed_at DESC LIMIT ?",
            )
            .all(projectId, limit)
        : this.sqliteHandle
            .prepare("SELECT * FROM project_health ORDER BY observed_at DESC LIMIT ?")
            .all(limit)
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      source: String(r.source) as ProjectHealthObservation["source"],
      healthStatus: String(r.health_status) as ProjectHealthObservation["healthStatus"],
      observedAt: String(r.observed_at),
      lastError: r.last_error ? String(r.last_error) : null,
      detailsRef: r.details_ref ? String(r.details_ref) : null,
      summary: r.summary ? String(r.summary) : null,
      metadata: parseJson<Record<string, unknown>>(r.metadata, {}),
    }));
  }

  saveBot(bot: BotProfile): BotProfile {
    const existing = this.getBot(bot.id);
    const nowIso = this.now().toISOString();
    const defaultInstanceId = normalizeOptionalString(bot.defaultInstanceId) ?? null;
    const provider =
      normalizeOptionalString(bot.defaultProvider) ?? normalizeOptionalString(bot.provider);
    const model = normalizeOptionalString(bot.defaultModel) ?? normalizeOptionalString(bot.model);
    const defaultModelOptions = normalizeBotModelOptions(bot.defaultModelOptions);
    const projectScope = normalizeBotProjectScope(
      bot.projectScope,
      bot.allowedRootGroupIds,
      bot.allowedTags,
    );
    const memoryPolicy = normalizeBotMemoryPolicy(bot.memoryPolicy);
    const skillIds = [...(bot.skillIds ?? bot.skills ?? [])];
    const starterPrompts = normalizeBotStarterPrompts(bot.starterPrompts ?? []);
    const chatIntro =
      typeof bot.chatIntro === "string" && bot.chatIntro.trim() ? bot.chatIntro.trim() : null;
    const capabilityModelOverrides = sanitizeBotCapabilityModelOverrides(
      bot.capabilityModelOverrides,
    );
    const stored: BotProfile = {
      ...bot,
      ...(capabilityModelOverrides !== undefined
        ? { capabilityModelOverrides }
        : { capabilityModelOverrides: undefined }),
      protectionMode: bot.protectionMode === "store_protected" ? "store_protected" : "local_share",
      chatIntro,
      starterPrompts,
      defaultInstanceId,
      provider,
      model,
      defaultProvider: provider,
      defaultModel: model,
      defaultModelOptions,
      projectScope,
      memoryPolicy,
      skillIds,
      skills: skillIds,
      tapFirstInteractive:
        bot.tapFirstInteractive !== undefined
          ? bot.tapFirstInteractive
          : (existing?.tapFirstInteractive ?? true),
      uiSurface: bot.uiSurface !== undefined ? bot.uiSurface : (existing?.uiSurface ?? null),
      createdAt: existing?.createdAt ?? bot.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    this.sqliteHandle
      .prepare(
        `INSERT INTO bots
          (id, name, role, enabled, avatar, description, instructions, local_override, pack_instance_id, pack_logical_key, pack_upstream_removed, protection_mode, publisher_type, license_type, app_install_channel, dev_source_slug, dev_build_version, enabled_connector_slots_json, connector_bindings_json, capability_model_overrides_json, guardrails_json, chat_intro, starter_prompts, custom_role_label, project_scope_json, skill_ids, memory_policy_json, default_instance_id, default_provider, default_model, default_model_options_json, policy_ref, tags, capabilities, provider, model, allowed_root_group_ids, allowed_tags, tool_whitelist, skills, permission_mode, trigger_statuses, fallback_bot_id, tap_first_interactive, ui_surface_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          role = excluded.role,
          enabled = excluded.enabled,
          avatar = excluded.avatar,
          description = excluded.description,
          instructions = excluded.instructions,
          local_override = excluded.local_override,
          pack_instance_id = excluded.pack_instance_id,
          pack_logical_key = excluded.pack_logical_key,
          pack_upstream_removed = excluded.pack_upstream_removed,
          protection_mode = excluded.protection_mode,
          publisher_type = excluded.publisher_type,
          license_type = excluded.license_type,
          app_install_channel = excluded.app_install_channel,
          dev_source_slug = excluded.dev_source_slug,
          dev_build_version = excluded.dev_build_version,
          enabled_connector_slots_json = excluded.enabled_connector_slots_json,
          connector_bindings_json = excluded.connector_bindings_json,
          capability_model_overrides_json = excluded.capability_model_overrides_json,
          guardrails_json = excluded.guardrails_json,
          chat_intro = excluded.chat_intro,
          starter_prompts = excluded.starter_prompts,
          custom_role_label = excluded.custom_role_label,
          project_scope_json = excluded.project_scope_json,
          skill_ids = excluded.skill_ids,
          memory_policy_json = excluded.memory_policy_json,
          default_instance_id = excluded.default_instance_id,
          default_provider = excluded.default_provider,
          default_model = excluded.default_model,
          default_model_options_json = excluded.default_model_options_json,
          policy_ref = excluded.policy_ref,
          tags = excluded.tags,
          capabilities = excluded.capabilities,
          provider = excluded.provider,
          model = excluded.model,
          allowed_root_group_ids = excluded.allowed_root_group_ids,
          allowed_tags = excluded.allowed_tags,
          tool_whitelist = excluded.tool_whitelist,
          skills = excluded.skills,
          permission_mode = excluded.permission_mode,
          trigger_statuses = excluded.trigger_statuses,
          fallback_bot_id = excluded.fallback_bot_id,
          tap_first_interactive = excluded.tap_first_interactive,
          ui_surface_json = excluded.ui_surface_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        stored.id,
        stored.name,
        stored.role ?? "worker",
        stored.enabled ? 1 : 0,
        stored.avatar ?? null,
        stored.description ?? null,
        stored.instructions ?? null,
        stored.localOverride ?? null,
        stored.packInstanceId ?? null,
        stored.packLogicalKey ?? null,
        stored.packUpstreamRemoved ? 1 : 0,
        stored.protectionMode === "store_protected" ? "store_protected" : "local_share",
        stored.publisherType ?? null,
        stored.licenseType ?? null,
        stored.appInstallChannel ?? null,
        stored.devSourceSlug ?? null,
        stored.devBuildVersion ?? null,
        stored.enabledConnectorSlots !== undefined
          ? JSON.stringify(stored.enabledConnectorSlots)
          : null,
        stored.connectorBindings !== undefined ? JSON.stringify(stored.connectorBindings) : null,
        stored.capabilityModelOverrides !== undefined
          ? JSON.stringify(stored.capabilityModelOverrides)
          : null,
        stored.guardrails !== undefined ? JSON.stringify(stored.guardrails) : null,
        stored.chatIntro ?? null,
        JSON.stringify(starterPrompts),
        stored.customRoleLabel ?? null,
        JSON.stringify(projectScope),
        JSON.stringify(skillIds),
        JSON.stringify(memoryPolicy),
        defaultInstanceId,
        provider ?? null,
        model ?? null,
        JSON.stringify(defaultModelOptions ?? []),
        stored.policyRef ?? null,
        JSON.stringify(stored.tags ?? []),
        JSON.stringify(stored.capabilities ?? []),
        provider ?? null,
        model ?? null,
        JSON.stringify(stored.allowedRootGroupIds ?? projectScope.rootGroupIds ?? []),
        JSON.stringify(stored.allowedTags ?? projectScope.tags ?? []),
        JSON.stringify(stored.toolWhitelist ?? []),
        JSON.stringify(skillIds),
        stored.permissionMode ?? null,
        JSON.stringify(stored.triggerStatuses ?? []),
        stored.fallbackBotId ?? null,
        stored.tapFirstInteractive !== false ? 1 : 0,
        stored.uiSurface ? JSON.stringify(stored.uiSurface) : null,
        stored.createdAt ?? nowIso,
        nowIso,
      );
    return stored;
  }

  getBot(botId: string): BotProfile | null {
    const row = this.sqliteHandle.prepare("SELECT * FROM bots WHERE id = ?").get(botId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToBot(row) : null;
  }

  updateBot(
    botId: string,
    patch: Partial<
      Omit<
        BotProfile,
        | "id"
        | "createdAt"
        | "defaultProvider"
        | "defaultModel"
        | "provider"
        | "model"
        | "permissionMode"
      >
    > & {
      defaultProvider?: string | null | undefined;
      defaultModel?: string | null | undefined;
      provider?: string | null | undefined;
      model?: string | null | undefined;
      permissionMode?: PermissionMode | "" | null | undefined;
    },
  ): BotProfile {
    const current = this.getBot(botId);
    if (!current) throw new Error(`Bot "${botId}" not found`);
    const nextInstanceId =
      patch.defaultInstanceId !== undefined
        ? (normalizeOptionalString(patch.defaultInstanceId) ?? null)
        : (current.defaultInstanceId ?? null);
    const nextProvider =
      patch.defaultProvider !== undefined
        ? normalizeOptionalString(patch.defaultProvider)
        : patch.provider !== undefined
          ? normalizeOptionalString(patch.provider)
          : (current.defaultProvider ?? current.provider);
    const nextModel =
      patch.defaultModel !== undefined
        ? normalizeOptionalString(patch.defaultModel)
        : patch.model !== undefined
          ? normalizeOptionalString(patch.model)
          : (current.defaultModel ?? current.model);
    const nextModelOptions =
      patch.defaultModelOptions !== undefined
        ? normalizeBotModelOptions(patch.defaultModelOptions)
        : current.defaultModelOptions;
    const nextPermissionMode =
      patch.permissionMode !== undefined
        ? ((normalizeOptionalString(patch.permissionMode) as PermissionMode | undefined) ??
          undefined)
        : current.permissionMode;
    const nextCapabilityModelOverrides =
      patch.capabilityModelOverrides !== undefined
        ? sanitizeBotCapabilityModelOverrides(patch.capabilityModelOverrides)
        : current.capabilityModelOverrides;
    return this.saveBot({
      ...current,
      ...patch,
      id: current.id,
      capabilityModelOverrides: nextCapabilityModelOverrides,
      defaultInstanceId: nextInstanceId,
      provider: nextProvider,
      model: nextModel,
      defaultProvider: nextProvider,
      defaultModel: nextModel,
      defaultModelOptions: nextModelOptions,
      permissionMode: nextPermissionMode,
      projectScope: patch.projectScope ?? current.projectScope,
      memoryPolicy: patch.memoryPolicy
        ? normalizeBotMemoryPolicy({ ...current.memoryPolicy, ...patch.memoryPolicy })
        : current.memoryPolicy,
      skillIds: patch.skillIds ?? patch.skills ?? current.skillIds,
    });
  }

  deleteBot(botId: string): boolean {
    return this.database.transaction(() => {
      if (!this.getBot(botId)) return false;
      for (const memory of this.governance.listBotMemories({ botId, scope: "bot" })) {
        this.governance.deleteBotMemory(memory.id, { force: true });
      }
      const shared = this.governance.listBotMemories({
        botId,
        scope: "project",
        includeAll: true,
        sharedProject: false,
      });
      const detach = this.sqliteHandle.prepare(
        "UPDATE bot_memories SET bot_id = NULL, source_bot_id = COALESCE(source_bot_id, ?) WHERE id = ?",
      );
      for (const memory of shared) {
        detach.run(botId, memory.id);
        this.database.memoryChanged({
          ...memory,
          status: "forgotten",
          topics: [],
          linkedEntityIds: [],
        });
        this.database.memoryChanged({
          ...memory,
          botId: null,
          sourceBotId: memory.sourceBotId ?? botId,
        });
      }
      this.sqliteHandle.prepare("DELETE FROM bots WHERE id = ?").run(botId);
      return true;
    });
  }

  listBots(): BotProfile[] {
    const rows = this.sqliteHandle
      .prepare("SELECT * FROM bots ORDER BY created_at DESC, rowid DESC, name ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map(rowToBot);
  }

  private isInternalBotvisChatProjectRecord(project: ProjectInstance): boolean {
    if (project.id === "botvis-chat-project") return true;
    const rawPath = (project.workspaceRoot || project.realPath || "").trim().replace(/[\\/]+$/, "");
    if (!rawPath) return false;
    const segments = rawPath.split(/[\\/]+/).filter(Boolean);
    const basename = segments.at(-1)?.toLowerCase();
    if (basename !== "botvis-chat") return false;
    const parent = segments.at(-2)?.toLowerCase() ?? "";
    return project.name.trim().toLowerCase() === "botvis" || parent.includes("botvis");
  }

  resolveBotManagedProjects(botOrId: string | BotProfile): ProjectInstance[] {
    const bot = typeof botOrId === "string" ? this.getBot(botOrId) : botOrId;
    if (!bot) return [];
    const scope = normalizeBotProjectScope(
      bot.projectScope,
      bot.allowedRootGroupIds,
      bot.allowedTags,
    );
    const excluded = new Set(scope.excludeProjectIds ?? []);
    const active = this.listProjects("active").filter(
      (p) => !excluded.has(p.id) && !this.isInternalBotvisChatProjectRecord(p),
    );
    if (scope.mode === "explicit") {
      const explicitSet = new Set(scope.projectIds ?? []);
      return active.filter((p) => explicitSet.has(p.id));
    }
    if (scope.mode === "filter") {
      const groupSet = new Set(scope.rootGroupIds ?? []);
      const tagSet = new Set((scope.tags ?? []).map((t) => t.toLowerCase()));
      return active.filter((p) => {
        if (groupSet.size > 0 && !groupSet.has(p.rootGroupId)) return false;
        if (tagSet.size > 0) {
          const allTags = [...p.userTags, ...p.derivedTags, p.kind].map((t) => t.toLowerCase());
          if (!allTags.some((t) => tagSet.has(t))) return false;
        }
        return true;
      });
    }
    return active;
  }

  exportMemoryLinks(): MemoryLinkArchive {
    const memoryEntityLinks = this.ontology.listMemoryEntityLinks();
    const ids = new Set(memoryEntityLinks.map((link) => link.entityId));
    const memoryEntities = this.ontology.listEntities().filter((entity) => ids.has(entity.id));
    return {
      memoryEntities,
      memoryEntityLinks,
      memoryHistoryKeys: this.database.memoryHistory.exportKeys(),
    };
  }

  restoreMemoryEntries(
    memories: readonly BotMemoryEntry[],
    archive: MemoryLinkArchive,
    warnings: string[],
    migration = false,
  ): void {
    this.database.transaction(() => {
      this.database.memoryHistory.importKeys(archive.memoryHistoryKeys ?? []);
      const refs = new Map<string, string>();
      for (const entity of archive.memoryEntities ?? []) {
        const found =
          this.ontology.getEntity(entity.id) ??
          (entity.refType && entity.refId
            ? this.ontology.getEntityByRef(entity.refType, entity.refId)
            : null);
        refs.set(entity.id, (found ?? this.ontology.upsertEntity(entity)).id);
      }
      const links = new Map<string, Map<string, MemoryEntityLink>>();
      for (const link of archive.memoryEntityLinks ?? []) {
        const byEntity = links.get(link.memoryId) ?? new Map<string, MemoryEntityLink>();
        byEntity.set(refs.get(link.entityId) ?? link.entityId, link);
        links.set(link.memoryId, byEntity);
      }
      for (const memory of memories) {
        try {
          const linkedEntityIds = memory.linkedEntityIds?.flatMap((id) => {
            const mapped = refs.get(id) ?? id;
            if (this.ontology.getEntity(mapped)) return [mapped];
            // Legacy exports contained only ids. Keep the memory when the target has no matching entity.
            warnings.push(`Skipped missing ontology entity ${id} for memory ${memory.id}`);
            return [];
          });
          this.governance.saveBotMemory(
            { ...memory, createdBy: migration ? "user" : memory.createdBy, linkedEntityIds },
            links.get(memory.id),
          );
        } catch (error) {
          if (migration) throw error;
          warnings.push(`Skipped memory ${memory.id} during restore: ${(error as Error).message}`);
        }
      }
    });
  }

  exportMigrationBundle(dataDir: string, secrets: SecretMetadata[] = []): MigrationAssetBundle {
    return {
      format: "botvis-migration-v1",
      schemaVersion: PROJECTION_SCHEMA_VERSION,
      exportedAt: this.now().toISOString(),
      dataDir,
      bots: this.listBots(),
      skills: this.governance.listBotSkills(),
      memories: this.governance.listBotMemories({ includeAll: true }),
      ...this.exportMemoryLinks(),
      memoryProposals: this.governance.listMemoryProposals(),
      schedules: this.schedules.listSchedules(),
      rootGroups: this.listRootGroups(),
      projects: this.listProjects(),
      secretRefs: secrets.map((s) => ({
        key: s.key,
        secretRef: s.secretRef,
        scope: s.scope,
        label: s.label,
      })),
      excludedPlaintextSecrets: true,
    };
  }

  importMigrationBundle(
    bundle: MigrationAssetBundle,
    existingSecretKeys: Set<string>,
    options: { validatePaths?: boolean | undefined } = {},
  ): MigrationImportReport {
    const validatePaths = options.validatePaths ?? true;
    const warnings: string[] = [];
    const missingProjects: string[] = [];
    const missingSecretRefs: string[] = [];

    for (const group of bundle.rootGroups ?? []) {
      this.saveRootGroup(group);
    }
    for (const proj of bundle.projects ?? []) {
      const exists = !validatePaths || NodeFS.existsSync(proj.realPath);
      const nextProj: ProjectInstance = exists ? proj : { ...proj, status: "missing" };
      if (!exists) {
        missingProjects.push(proj.id);
        warnings.push(`Project "${proj.name}" path not found on disk: ${proj.realPath}`);
      }
      this.saveProject(nextProj);
    }
    for (const bot of bundle.bots ?? []) {
      this.saveBot(bot);
    }
    for (const skill of bundle.skills ?? []) {
      this.governance.saveBotSkill(skill);
    }
    this.restoreMemoryEntries(bundle.memories ?? [], bundle, warnings, true);
    if (!bundle.memoryHistoryKeys) {
      this.database.transaction(() => {
        for (const proposal of bundle.memoryProposals ?? [])
          this.database.memoryHistory.rememberProposal(proposal);
      });
    }
    for (const schedule of bundle.schedules ?? []) {
      this.schedules.upsertScheduleRow(schedule);
    }
    for (const ref of bundle.secretRefs ?? []) {
      if (!existingSecretKeys.has(ref.key)) {
        missingSecretRefs.push(ref.secretRef);
        warnings.push(
          `Referenced secret "${ref.secretRef}" is not present in the local Secret Vault; import .botvis-vault.enc or recreate it.`,
        );
      }
    }

    return {
      importedAt: this.now().toISOString(),
      botsImported: (bundle.bots ?? []).length,
      skillsImported: (bundle.skills ?? []).length,
      memoriesImported: (bundle.memories ?? []).length,
      schedulesImported: (bundle.schedules ?? []).length,
      rootGroupsImported: (bundle.rootGroups ?? []).length,
      projectsImported: (bundle.projects ?? []).length,
      missingProjects,
      missingSecretRefs,
      warnings,
    };
  }

  saveRun(run: Run): Run {
    this.execution.saveRun(run);
    this.events.append(
      "run",
      run.id,
      "run.saved",
      { run, taskId: run.taskId },
      this.now().toISOString(),
    );
    return { ...run };
  }

  saveHandoff(record: HandoffRecord): HandoffRecord {
    this.execution.saveHandoff(record);
    this.events.append(
      "handoff",
      record.id,
      "handoff.updated",
      { handoff: record, taskId: record.taskId },
      this.now().toISOString(),
    );
    return { ...record };
  }

  saveAccount(account: AgentAccount): AgentAccount {
    assertValidCredentialRef(account.credentialRef);
    this.execution.saveAccount(account);
    return { ...account };
  }

  recordQuotaSnapshot(snapshot: QuotaSnapshot): QuotaSnapshot {
    return this.execution.saveQuotaSnapshot(snapshot);
  }

  listArtifactRecords(): ArtifactRecord[] {
    const rows = this.sqliteHandle
      .prepare(
        "SELECT id, kind, mime_type, relative_path, byte_size, sha256, metadata, created_at FROM artifacts ORDER BY created_at DESC",
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind) as ArtifactRecord["kind"],
      mimeType: String(r.mime_type),
      relativePath: String(r.relative_path),
      byteSize: Number(r.byte_size),
      sha256: String(r.sha256),
      metadata: parseJson<Record<string, unknown>>(r.metadata, {}),
      createdAt: String(r.created_at),
    }));
  }

  /**
   * Rebuilds all projected tables cleanly from the append-only domain event log.
   */
  rebuildProjections(): RebuildProjectionsResult {
    return this.database.transaction(() => {
      const allEvents: DomainEvent[] = this.events.list();
      this.sqliteHandle.exec(`
        DELETE FROM read_receipts;
        DELETE FROM task_project_links;
        DELETE FROM tasks;
        DELETE FROM runs;
        DELETE FROM handoffs;
        DELETE FROM approvals;
        DELETE FROM project_tags;
        DELETE FROM projects;
      `);

      for (const ev of allEvents) {
        switch (ev.type) {
          case "project.confirmed":
          case "project.saved":
          case "project.updated":
          case "project.marked_missing": {
            const proj = ev.payload.project as ProjectInstance | undefined;
            if (proj?.id) this.upsertProjectRow(proj);
            break;
          }
          case "project.health_observed": {
            const obs = ev.payload.observation as ProjectHealthObservation | undefined;
            if (obs?.projectId) {
              this.sqliteHandle
                .prepare(
                  "UPDATE projects SET health_status = ?, health_source = ?, health_summary = ?, health_observed_at = ? WHERE id = ?",
                )
                .run(
                  obs.healthStatus,
                  obs.source,
                  obs.summary ?? obs.lastError ?? obs.healthStatus,
                  obs.observedAt,
                  obs.projectId,
                );
            }
            break;
          }
          case "task.created": {
            const task = ev.payload.task as Task | undefined;
            if (task?.id) {
              this.inbox.upsertTaskRow(task);
              if (task.primaryProjectId) {
                this.inbox.upsertTaskProjectLinkRow({
                  taskId: task.id,
                  projectId: task.primaryProjectId,
                  relation: "primary",
                  displayOrder: 0,
                });
              }
            }
            break;
          }
          case "task.status_changed": {
            const current = this.inbox.getTask(ev.aggregateId);
            if (current && typeof ev.payload.to === "string") {
              const status = ev.payload.to as TaskStatus;
              this.inbox.upsertTaskRow({
                ...current,
                status,
                needsAction:
                  typeof ev.payload.needsAction === "boolean"
                    ? ev.payload.needsAction
                    : ["needs_user", "approval", "blocked", "failed"].includes(status),
                updatedAt:
                  typeof ev.payload.updatedAt === "string" ? ev.payload.updatedAt : ev.occurredAt,
                completedAt:
                  ev.payload.completedAt !== undefined
                    ? (ev.payload.completedAt as string | null)
                    : status === "done" || status === "cancelled"
                      ? ev.occurredAt
                      : null,
              });
            }
            break;
          }
          case "task.archived": {
            const current = this.inbox.getTask(ev.aggregateId);
            if (current) {
              const archivedAt =
                typeof ev.payload.archivedAt === "string" ? ev.payload.archivedAt : ev.occurredAt;
              this.inbox.upsertTaskRow({ ...current, archivedAt, updatedAt: archivedAt });
            }
            break;
          }
          case "task.project_linked": {
            const projectId =
              typeof ev.payload.projectId === "string" ? ev.payload.projectId : null;
            if (projectId) {
              this.inbox.upsertTaskProjectLinkRow({
                taskId: typeof ev.payload.taskId === "string" ? ev.payload.taskId : ev.aggregateId,
                projectId,
                relation:
                  (ev.payload.relation as TaskProjectLink["relation"] | undefined) ?? "child",
                displayOrder:
                  typeof ev.payload.displayOrder === "number" ? ev.payload.displayOrder : 0,
              });
            }
            break;
          }
          case "task.read_receipt_recorded": {
            const taskId =
              typeof ev.payload.taskId === "string" ? ev.payload.taskId : ev.aggregateId;
            if (this.inbox.getTask(taskId)) {
              this.inbox.upsertReadReceiptRow({
                taskId,
                userId: typeof ev.payload.userId === "string" ? ev.payload.userId : "local-user",
                readAt: typeof ev.payload.readAt === "string" ? ev.payload.readAt : ev.occurredAt,
              });
            }
            break;
          }
          case "run.saved": {
            const run = ev.payload.run as Run | undefined;
            if (run?.id) this.execution.saveRun(run);
            break;
          }
          case "handoff.created":
          case "handoff.updated": {
            const handoff = ev.payload.handoff as HandoffRecord | undefined;
            if (handoff?.id) this.execution.saveHandoff(handoff);
            break;
          }
          case "approval.requested":
          case "approval.decided": {
            const approval = ev.payload.approval as ApprovalRequest | undefined;
            if (approval?.id) this.governance.upsertApprovalRow(approval);
            break;
          }
          default:
            break;
        }
      }

      const count = (table: string): number =>
        Number(
          (this.sqliteHandle.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number })
            .c,
        );

      return {
        replayedEvents: allEvents.length,
        tasks: count("tasks"),
        projects: count("projects"),
        runs: count("runs"),
        handoffs: count("handoffs"),
        approvals: count("approvals"),
      };
    });
  }
}
