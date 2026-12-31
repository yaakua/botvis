// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
import {
  DISTRIBUTION_PROTOCOL_VERSION,
  DISTRIBUTION_VIDEO_PLATFORMS,
  type AssetHubContentPackage,
  type AssetHubPublishRecord,
  type DistributionAccountBinding,
  type DistributionAnalyticsGrant,
  type DistributionAttempt,
  type DistributionAuthorization,
  type DistributionAuthScope,
  type DistributionDashboardSummary,
  type DistributionEvent,
  type DistributionExecutorPairing,
  type DistributionFieldCapabilityMatrix,
  type DistributionFlagsMap,
  type DistributionMetricSnapshot,
  type DistributionMode,
  type DistributionOperationsDigest,
  type DistributionPlan,
  type DistributionPlanStatus,
  type DistributionPlatform,
  type DistributionPlatformFlags,
  type DistributionPreflightResult,
  type DistributionPreflightTargetReport,
  type DistributionReadbackField,
  type DistributionTarget,
  type DistributionTargetStatus,
} from "@botvis/contracts";

const DIST_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS ah_executor_pairings (
  executor_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  browser_instance TEXT NOT NULL,
  browser_name TEXT,
  browser_version TEXT,
  extension_version TEXT,
  protocol_version TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  supported_platforms TEXT NOT NULL DEFAULT '[]',
  capabilities_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  last_seen_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ah_distribution_plans (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES ah_projects(id) ON DELETE CASCADE,
  caller_app TEXT NOT NULL DEFAULT 'clipcraft',
  caller_user TEXT NOT NULL DEFAULT 'local-user',
  source_hub TEXT NOT NULL DEFAULT 'local_botvis' CHECK (source_hub = 'local_botvis'),
  execution_owner TEXT NOT NULL DEFAULT 'botvis_local' CHECK (execution_owner = 'botvis_local'),
  request_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'saved',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ah_dist_plans_project ON ah_distribution_plans(project_id);

CREATE TABLE IF NOT EXISTS ah_distribution_targets (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES ah_distribution_plans(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES ah_projects(id) ON DELETE CASCADE,
  package_id TEXT NOT NULL REFERENCES ah_content_packages(id) ON DELETE CASCADE,
  request_key TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL,
  account_id TEXT,
  account_handle TEXT,
  asset_id TEXT,
  asset_digest TEXT,
  cover_asset_id TEXT,
  copy_version INTEGER NOT NULL DEFAULT 1,
  visibility TEXT NOT NULL DEFAULT 'public',
  ai_disclosure INTEGER NOT NULL DEFAULT 1,
  mode TEXT NOT NULL DEFAULT 'draft_fill' CHECK (mode IN ('draft_fill', 'auto_submit')),
  scheduled_at_utc TEXT,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  user_intent_schedule TEXT,
  page_displayed_schedule TEXT,
  platform_actual_schedule TEXT,
  selected INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'saved',
  state_version INTEGER NOT NULL DEFAULT 1,
  content_snapshot_digest TEXT NOT NULL,
  claimed_by TEXT,
  lease_token TEXT,
  lease_expires_at TEXT,
  external_action_started_at TEXT,
  unknown_result_flag INTEGER NOT NULL DEFAULT 0,
  retry_count INTEGER NOT NULL DEFAULT 0,
  readback_json TEXT,
  error_code TEXT,
  error_message TEXT,
  receipt_post_id TEXT,
  receipt_post_url TEXT,
  receipt_evidence_source TEXT,
  publish_record_id TEXT,
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ah_dist_targets_plan ON ah_distribution_targets(plan_id);
CREATE INDEX IF NOT EXISTS idx_ah_dist_targets_status ON ah_distribution_targets(status);
CREATE INDEX IF NOT EXISTS idx_ah_dist_targets_dedupe ON ah_distribution_targets(project_id, platform, account_id, asset_digest);

CREATE TABLE IF NOT EXISTS ah_distribution_authorizations (
  id TEXT PRIMARY KEY,
  plan_id TEXT REFERENCES ah_distribution_plans(id) ON DELETE CASCADE,
  target_ids_json TEXT NOT NULL,
  snapshot_digests_json TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('upload', 'submit', 'analytics_read')),
  granted_by TEXT NOT NULL,
  interaction_proof TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoke_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_ah_dist_auth_plan ON ah_distribution_authorizations(plan_id);

CREATE TABLE IF NOT EXISTS ah_distribution_attempts (
  id TEXT PRIMARY KEY,
  target_id TEXT NOT NULL REFERENCES ah_distribution_targets(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL,
  executor_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  outcome TEXT,
  error_code TEXT,
  evidence_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_ah_dist_attempts_target ON ah_distribution_attempts(target_id);

CREATE TABLE IF NOT EXISTS ah_distribution_events (
  id TEXT PRIMARY KEY,
  plan_id TEXT,
  target_id TEXT,
  actor TEXT NOT NULL,
  event_type TEXT NOT NULL,
  state_from TEXT,
  state_to TEXT,
  message TEXT,
  meta_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ah_dist_events_plan ON ah_distribution_events(plan_id);
CREATE INDEX IF NOT EXISTS idx_ah_dist_events_target ON ah_distribution_events(target_id);

CREATE TABLE IF NOT EXISTS ah_account_bindings (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES ah_projects(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL,
  account_handle TEXT,
  account_display_name TEXT,
  browser_profile TEXT,
  account_type TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, platform, account_id)
);
CREATE INDEX IF NOT EXISTS idx_ah_accounts_project ON ah_account_bindings(project_id);

CREATE TABLE IF NOT EXISTS ah_analytics_grants (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES ah_projects(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  account_id TEXT,
  scope TEXT NOT NULL DEFAULT 'analytics_read',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  granted_by TEXT NOT NULL,
  granted_at TEXT NOT NULL,
  revoked_at TEXT,
  retention_days INTEGER NOT NULL DEFAULT 180
);
CREATE INDEX IF NOT EXISTS idx_ah_grants_project ON ah_analytics_grants(project_id, platform);

CREATE TABLE IF NOT EXISTS ah_metric_snapshots (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES ah_projects(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  account_id TEXT,
  external_post_id TEXT NOT NULL,
  post_url TEXT,
  title TEXT,
  metric_scope TEXT NOT NULL DEFAULT 'work' CHECK (metric_scope IN ('work', 'account')),
  metric_date TEXT NOT NULL,
  window_type TEXT NOT NULL DEFAULT 'cumulative' CHECK (window_type IN ('daily_delta', 'cumulative')),
  views REAL,
  likes REAL,
  comments REAL,
  shares REAL,
  followers REAL,
  source TEXT NOT NULL DEFAULT 'manual',
  collected_at TEXT NOT NULL,
  is_stale INTEGER NOT NULL DEFAULT 0,
  error_message TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ah_metrics_idempotent
  ON ah_metric_snapshots(project_id, platform, COALESCE(account_id, ''), external_post_id, metric_date, window_type, metric_scope);
`;

const DEFAULT_DISTRIBUTION_FLAGS: DistributionFlagsMap = {
  douyin: { fill: true, autoSubmit: false, analytics: true },
  youtube: { fill: true, autoSubmit: false, analytics: true },
  xiaohongshu: { fill: true, autoSubmit: false, analytics: true },
  wechat_channels: { fill: true, autoSubmit: false, analytics: true },
  bilibili: { fill: true, autoSubmit: false, analytics: true },
};

const DOMESTIC_PLATFORMS = new Set(["douyin", "xiaohongshu", "wechat_channels", "bilibili"]);

export const PLATFORM_CAPABILITY_MATRIX: Record<
  DistributionPlatform,
  DistributionFieldCapabilityMatrix
> = {
  douyin: {
    video: "readback",
    cover: "readback",
    title: "readback",
    body: "readback",
    hashtags: "manual_check",
    visibility: "manual_check",
    ai_disclosure: "manual_check",
    schedule: "manual_check",
  },
  youtube: {
    video: "readback",
    cover: "readback",
    title: "readback",
    body: "readback",
    hashtags: "manual_check",
    visibility: "manual_check",
    ai_disclosure: "manual_check",
    schedule: "readback",
  },
  xiaohongshu: {
    video: "readback",
    cover: "readback",
    title: "readback",
    body: "readback",
    hashtags: "manual_check",
    visibility: "manual_check",
    ai_disclosure: "manual_check",
    schedule: "manual_check",
  },
  wechat_channels: {
    video: "readback",
    cover: "readback",
    title: "readback",
    body: "readback",
    hashtags: "manual_check",
    visibility: "manual_check",
    ai_disclosure: "manual_check",
    schedule: "manual_check",
  },
  bilibili: {
    video: "readback",
    cover: "readback",
    title: "readback",
    body: "readback",
    hashtags: "readback",
    visibility: "manual_check",
    ai_disclosure: "readback",
    schedule: "manual_check",
  },
};

const PLATFORM_LIMITS: Record<string, { title: number; body: number; maxBytes: number }> = {
  xiaohongshu: { title: 20, body: 1000, maxBytes: 2 * 1024 * 1024 * 1024 },
  wechat_channels: { title: 16, body: 1000, maxBytes: 2 * 1024 * 1024 * 1024 },
  douyin: { title: 30, body: 1000, maxBytes: 4 * 1024 * 1024 * 1024 },
  bilibili: { title: 80, body: 2000, maxBytes: 8 * 1024 * 1024 * 1024 },
  youtube: { title: 100, body: 5000, maxBytes: 256 * 1024 * 1024 * 1024 },
};

const SENSITIVE_KEY_RE =
  /cookie|authorization|bearer|token|secret|password|raw_?html|raw_?form|page_?dump/i;

const ACTIVE_LEASE_TTL_MS = 3 * 60_000;
const EXECUTOR_ONLINE_WINDOW_MS = 90_000;
const MISSED_SCHEDULE_GRACE_MS = 10 * 60_000;
const PAIRING_CODE_TTL_MS = 10 * 60_000;

function makeId(prefix: string): string {
  return `${prefix}_${NodeCrypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function sha256Hex(input: string | Buffer): string {
  return NodeCrypto.createHash("sha256").update(input).digest("hex");
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function sanitizeEvidence(value: unknown, depth = 0): Record<string, unknown> {
  if (depth > 4 || !value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(key)) continue;
    if (typeof val === "string") {
      // Redact inline Bearer tokens or cookie strings
      const cleaned = val
        .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
        .replace(/cookie\s*[:=]\s*[^;\n]+/gi, "cookie=[REDACTED]")
        .slice(0, 600);
      out[key] = cleaned;
    } else if (typeof val === "number" || typeof val === "boolean" || val === null) {
      out[key] = val;
    } else if (Array.isArray(val)) {
      out[key] = val.slice(0, 20).map((item) => {
        if (typeof item === "string") return item.slice(0, 200);
        if (typeof item === "number" || typeof item === "boolean" || item === null) return item;
        return sanitizeEvidence(item, depth + 1);
      });
    } else if (typeof val === "object") {
      out[key] = sanitizeEvidence(val, depth + 1);
    }
  }
  return out;
}

export function validateIanaTimezone(tz: string): boolean {
  if (!tz || typeof tz !== "string") return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export interface DistributionStoreHost {
  readonly db: NodeSqlite.DatabaseSync;
  getPackage(packageId: string): AssetHubContentPackage | null;
  getProject(idOrSlug: string): { id: string; name: string } | null;
  resolveMediaFilePath(key: string): string | null;
  signMediaUrl(key: string, ttlSeconds?: number): string;
  createPublishRecord(input: {
    package_id: string;
    platform?: string | undefined;
    account_id?: string | null | undefined;
    account_handle?: string | null | undefined;
    account_display_name?: string | null | undefined;
    external_post_id?: string | null | undefined;
    post_url?: string | null | undefined;
    status?: "published" | "failed" | "captcha_blocked" | undefined;
    error_message?: string | null | undefined;
    published_at?: string | undefined;
    idempotency_key?: string | null | undefined;
  }): AssetHubPublishRecord;
}

export interface DistributionSaveTargetInput {
  readonly target_id?: string | undefined;
  readonly request_key?: string | undefined;
  readonly package_id: string;
  readonly platform: string;
  readonly account_id?: string | null | undefined;
  readonly account_handle?: string | null | undefined;
  readonly cover_asset_id?: string | null | undefined;
  readonly visibility?: string | undefined;
  readonly ai_disclosure?: boolean | undefined;
  readonly mode?: DistributionMode | undefined;
  readonly scheduled_at_utc?: string | null | undefined;
  readonly timezone?: string | undefined;
  readonly user_intent_schedule?: string | null | undefined;
  readonly selected?: boolean | undefined;
}

export interface DistributionSavePlanInput {
  readonly plan_id?: string | undefined;
  readonly project_id: string;
  readonly request_key?: string | undefined;
  readonly title?: string | undefined;
  readonly caller_app?: string | undefined;
  readonly caller_user?: string | undefined;
  readonly source_hub?: string | undefined;
  readonly execution_owner?: string | undefined;
  readonly targets: ReadonlyArray<DistributionSaveTargetInput>;
}

export interface DistributionPreflightInput {
  readonly project_id: string;
  readonly source_hub?: string | undefined;
  readonly server_listening?: boolean | undefined;
  readonly targets: ReadonlyArray<{
    readonly package_id: string;
    readonly platform: string;
    readonly account_id?: string | null | undefined;
    readonly mode?: DistributionMode | undefined;
    readonly scheduled_at_utc?: string | null | undefined;
    readonly timezone?: string | undefined;
  }>;
}

export interface DistributionAuthorizeInput {
  readonly plan_id?: string | null | undefined;
  readonly target_ids: ReadonlyArray<string>;
  readonly scope: DistributionAuthScope;
  readonly granted_by: string;
  readonly interaction_proof: string;
  readonly expires_in_sec?: number | undefined;
}

export class DistributionStore {
  private readonly host: DistributionStoreHost;
  private readonly pairingCodes = new Map<string, { expiresAtMs: number; used: boolean }>();

  constructor(host: DistributionStoreHost) {
    this.host = host;
    this.migrate();
  }

  private get db(): NodeSqlite.DatabaseSync {
    return this.host.db;
  }

  private migrate(): void {
    this.db.exec(DIST_SCHEMA_SQL);
    // Idempotent column migration on ah_publish_records for legacy DB compatibility
    const cols = this.db.prepare("PRAGMA table_info(ah_publish_records);").all() as Array<{
      name?: string;
    }>;
    const hasIdempotency = cols.some((c) => c.name === "idempotency_key");
    if (!hasIdempotency) {
      this.db.exec("ALTER TABLE ah_publish_records ADD COLUMN idempotency_key TEXT;");
    }
    this.db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_ah_publish_idempotency ON ah_publish_records(idempotency_key) WHERE idempotency_key IS NOT NULL;",
    );
  }

  getFlags(): DistributionFlagsMap {
    const row = this.db
      .prepare("SELECT value FROM ah_meta WHERE key = 'distribution_flags'")
      .get() as { value?: string } | undefined;
    const saved = parseJsonObject(row?.value);
    const out = {} as DistributionFlagsMap;
    for (const platform of DISTRIBUTION_VIDEO_PLATFORMS) {
      const def = DEFAULT_DISTRIBUTION_FLAGS[platform];
      const raw = saved[platform];
      const patch =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as Partial<DistributionPlatformFlags>)
          : {};
      out[platform] = {
        fill: typeof patch.fill === "boolean" ? patch.fill : def.fill,
        autoSubmit: DOMESTIC_PLATFORMS.has(platform)
          ? false
          : typeof patch.autoSubmit === "boolean"
            ? patch.autoSubmit
            : def.autoSubmit,
        analytics: typeof patch.analytics === "boolean" ? patch.analytics : def.analytics,
      };
    }
    return out;
  }

  updateFlags(
    patch: Partial<Record<DistributionPlatform, Partial<DistributionPlatformFlags>>>,
  ): DistributionFlagsMap {
    const current = this.getFlags();
    const next = { ...current };
    for (const platform of DISTRIBUTION_VIDEO_PLATFORMS) {
      const p = patch[platform];
      if (!p) continue;
      if (DOMESTIC_PLATFORMS.has(platform) && p.autoSubmit === true) {
        throw new Error(
          `autoSubmit is locked off for domestic platform "${platform}" in this release.`,
        );
      }
      next[platform] = {
        fill: typeof p.fill === "boolean" ? p.fill : current[platform].fill,
        autoSubmit: DOMESTIC_PLATFORMS.has(platform)
          ? false
          : typeof p.autoSubmit === "boolean"
            ? p.autoSubmit
            : current[platform].autoSubmit,
        analytics: typeof p.analytics === "boolean" ? p.analytics : current[platform].analytics,
      };
    }
    this.db
      .prepare("INSERT OR REPLACE INTO ah_meta (key, value) VALUES ('distribution_flags', ?)")
      .run(JSON.stringify(next));
    return next;
  }

  createPairingCode(): { pairing_code: string; expires_at: string } {
    const now = Date.now();
    for (const [hash, meta] of this.pairingCodes) {
      if (meta.expiresAtMs < now || meta.used) this.pairingCodes.delete(hash);
    }
    const code = `BVD-${NodeCrypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const expiresAtMs = now + PAIRING_CODE_TTL_MS;
    this.pairingCodes.set(sha256Hex(code), { expiresAtMs, used: false });
    return { pairing_code: code, expires_at: new Date(expiresAtMs).toISOString() };
  }

  consumePairingCode(code: string): boolean {
    const trimmed = code.trim().toUpperCase();
    if (!trimmed) return false;
    const hash = sha256Hex(trimmed);
    const entry = this.pairingCodes.get(hash);
    if (!entry || entry.used || entry.expiresAtMs < Date.now()) {
      return false;
    }
    entry.used = true;
    this.pairingCodes.delete(hash);
    return true;
  }

  registerExecutorHandshake(input: {
    protocol_version: string;
    name?: string | undefined;
    browser_instance: string;
    browser_name?: string | null | undefined;
    browser_version?: string | null | undefined;
    extension_version?: string | null | undefined;
    supported_platforms?: ReadonlyArray<string> | undefined;
    capabilities?: Record<string, Record<string, string>> | undefined;
  }): { executor_id: string; executor_token: string; pairing: DistributionExecutorPairing } {
    if (input.protocol_version !== DISTRIBUTION_PROTOCOL_VERSION) {
      const err = new Error(
        `Protocol version mismatch: expected "${DISTRIBUTION_PROTOCOL_VERSION}", received "${input.protocol_version}".`,
      ) as Error & { status?: number; code?: string };
      err.status = 409;
      err.code = "PROTOCOL_MISMATCH";
      throw err;
    }
    const now = new Date().toISOString();
    const executorId = makeId("exec");
    const executorToken = `bvex_${NodeCrypto.randomBytes(24).toString("hex")}`;
    const tokenHash = sha256Hex(executorToken);
    const supported = (input.supported_platforms ?? []).map((p) => String(p).trim().toLowerCase());
    const caps = sanitizeEvidence(input.capabilities ?? {});
    this.db
      .prepare(
        `INSERT INTO ah_executor_pairings (
          executor_id, name, browser_instance, browser_name, browser_version, extension_version,
          protocol_version, token_hash, supported_platforms, capabilities_json, status, last_seen_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(
        executorId,
        (input.name?.trim() || "PAH Browser Extension").slice(0, 120),
        input.browser_instance.trim().slice(0, 160),
        input.browser_name ?? null,
        input.browser_version ?? null,
        input.extension_version ?? null,
        input.protocol_version,
        tokenHash,
        JSON.stringify(supported),
        JSON.stringify(caps),
        now,
        now,
      );
    this.recordEvent({
      actor: executorId,
      event_type: "executor.paired",
      message: `Executor paired (${input.extension_version ?? "unknown"})`,
      meta_json: { browser_instance: input.browser_instance, supported_platforms: supported },
    });
    return {
      executor_id: executorId,
      executor_token: executorToken,
      pairing: this.getExecutor(executorId)!,
    };
  }

  private mapExecutorRow(row: Record<string, unknown>): DistributionExecutorPairing {
    return {
      executor_id: String(row.executor_id),
      name: String(row.name),
      browser_instance: String(row.browser_instance),
      browser_name: row.browser_name ? String(row.browser_name) : null,
      browser_version: row.browser_version ? String(row.browser_version) : null,
      extension_version: row.extension_version ? String(row.extension_version) : null,
      protocol_version: String(row.protocol_version),
      supported_platforms: parseStringArray(row.supported_platforms),
      capabilities: parseJsonObject(row.capabilities_json) as Record<
        string,
        Record<string, string>
      >,
      status: row.status === "revoked" ? "revoked" : "active",
      last_seen_at: String(row.last_seen_at),
      created_at: String(row.created_at),
    };
  }

  getExecutor(executorId: string): DistributionExecutorPairing | null {
    const row = this.db
      .prepare("SELECT * FROM ah_executor_pairings WHERE executor_id = ? LIMIT 1")
      .get(executorId) as Record<string, unknown> | undefined;
    return row ? this.mapExecutorRow(row) : null;
  }

  listExecutors(options?: { onlyActive?: boolean }): DistributionExecutorPairing[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM ah_executor_pairings ${options?.onlyActive ? "WHERE status = 'active'" : ""} ORDER BY last_seen_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapExecutorRow(r));
  }

  authenticateExecutorToken(token: string): DistributionExecutorPairing | null {
    const clean = token.trim();
    if (!clean || !clean.startsWith("bvex_")) return null;
    const hash = sha256Hex(clean);
    const rows = this.db
      .prepare("SELECT * FROM ah_executor_pairings WHERE status = 'active'")
      .all() as Array<Record<string, unknown>>;
    for (const row of rows) {
      const storedHash = String(row.token_hash || "");
      if (
        storedHash.length === hash.length &&
        NodeCrypto.timingSafeEqual(Buffer.from(storedHash, "utf8"), Buffer.from(hash, "utf8"))
      ) {
        return this.mapExecutorRow(row);
      }
    }
    return null;
  }

  revokeExecutor(executorId: string): boolean {
    const res = this.db
      .prepare("UPDATE ah_executor_pairings SET status = 'revoked' WHERE executor_id = ?")
      .run(executorId);
    if (Number(res.changes) > 0) {
      this.sweepExpiredLeases(Date.now());
      this.recordEvent({
        actor: "user",
        event_type: "executor.revoked",
        message: `Executor ${executorId} revoked`,
      });
      return true;
    }
    return false;
  }

  heartbeatExecutor(executorId: string): {
    ok: true;
    server_time: string;
    protocol_version: string;
  } {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    this.db
      .prepare(
        "UPDATE ah_executor_pairings SET last_seen_at = ? WHERE executor_id = ? AND status = 'active'",
      )
      .run(now, executorId);
    this.sweepExpiredLeases(nowMs);
    this.sweepMissedSchedules(nowMs);
    return {
      ok: true,
      server_time: now,
      protocol_version: DISTRIBUTION_PROTOCOL_VERSION,
    };
  }

  sweepExpiredLeases(nowMs = Date.now()): number {
    const now = new Date(nowMs).toISOString();
    const rows = this.db
      .prepare(
        `SELECT id, plan_id, status, external_action_started_at, state_version
         FROM ah_distribution_targets
         WHERE claimed_by IS NOT NULL
           AND lease_expires_at IS NOT NULL
           AND lease_expires_at < ?
           AND status IN ('uploading', 'filling_check', 'auto_submitting')`,
      )
      .all(now) as Array<Record<string, unknown>>;

    for (const row of rows) {
      const targetId = String(row.id);
      const planId = String(row.plan_id);
      const prevStatus = String(row.status);
      const started = Boolean(row.external_action_started_at);
      const nextStatus: DistributionTargetStatus = started ? "unknown_result" : "queued";
      const unknownFlag = started ? 1 : 0;
      const errCode = started ? "LEASE_EXPIRED_AFTER_EXTERNAL_ACTION" : "LEASE_EXPIRED_PRE_UPLOAD";
      const errMsg = started
        ? "Lease expired after external upload/submit began; inspect platform before retrying."
        : "Lease expired before external upload began; target returned to queue.";

      this.db
        .prepare(
          `UPDATE ah_distribution_targets
           SET status = ?, claimed_by = NULL, lease_token = NULL, lease_expires_at = NULL,
               unknown_result_flag = ?, error_code = ?, error_message = ?,
               state_version = state_version + 1, updated_at = ?
           WHERE id = ? AND state_version = ?`,
        )
        .run(nextStatus, unknownFlag, errCode, errMsg, now, targetId, Number(row.state_version));

      this.recordEvent({
        plan_id: planId,
        target_id: targetId,
        actor: "system",
        event_type: started ? "target.unknown_result" : "target.lease_recovered",
        state_from: prevStatus,
        state_to: nextStatus,
        message: errMsg,
      });
      this.recomputePlanStatus(planId);
    }
    return rows.length;
  }

  sweepMissedSchedules(nowMs = Date.now()): number {
    const cutoff = new Date(nowMs - MISSED_SCHEDULE_GRACE_MS).toISOString();
    const now = new Date(nowMs).toISOString();
    const rows = this.db
      .prepare(
        `SELECT id, plan_id, status, scheduled_at_utc, state_version
         FROM ah_distribution_targets
         WHERE scheduled_at_utc IS NOT NULL
           AND scheduled_at_utc < ?
           AND external_action_started_at IS NULL
           AND claimed_by IS NULL
           AND status IN ('queued', 'pending_auth', 'preflight_passed', 'saved')`,
      )
      .all(cutoff) as Array<Record<string, unknown>>;

    for (const row of rows) {
      const targetId = String(row.id);
      const planId = String(row.plan_id);
      const prevStatus = String(row.status);
      this.db
        .prepare(
          `UPDATE ah_distribution_targets
           SET status = 'expired_missed_schedule', error_code = 'MISSED_SCHEDULE',
               error_message = 'Scheduled time passed while device/executor was offline. Reschedule or explicitly confirm immediate run.',
               state_version = state_version + 1, updated_at = ?
           WHERE id = ? AND state_version = ?`,
        )
        .run(now, targetId, Number(row.state_version));
      this.recordEvent({
        plan_id: planId,
        target_id: targetId,
        actor: "system",
        event_type: "target.missed_schedule",
        state_from: prevStatus,
        state_to: "expired_missed_schedule",
        message: `Missed schedule ${String(row.scheduled_at_utc)}`,
      });
      this.recomputePlanStatus(planId);
    }
    return rows.length;
  }

  computeAssetFileDigest(pkg: AssetHubContentPackage): {
    asset_id: string | null;
    digest: string | null;
    size_bytes: number | null;
    cover_asset_id: string | null;
    readable: boolean;
  } {
    const primary =
      pkg.attached_assets.find((a) => a.role_in_package === "primary_media") ??
      pkg.attached_assets.find((a) => a.media_type === "video") ??
      pkg.attached_assets[0];
    const cover = pkg.attached_assets.find((a) => a.role_in_package === "cover") ?? null;
    if (!primary) {
      return {
        asset_id: null,
        digest: null,
        size_bytes: null,
        cover_asset_id: cover?.asset_id ?? null,
        readable: false,
      };
    }
    const filePath = this.host.resolveMediaFilePath(primary.r2_key);
    if (!filePath || !NodeFS.existsSync(filePath)) {
      return {
        asset_id: primary.asset_id,
        digest: null,
        size_bytes: primary.file_size_bytes ?? null,
        cover_asset_id: cover?.asset_id ?? null,
        readable: false,
      };
    }
    const stat = NodeFS.statSync(filePath);
    const hash = NodeCrypto.createHash("sha256");
    const fd = NodeFS.openSync(filePath, "r");
    try {
      const buf = Buffer.allocUnsafe(64 * 1024);
      let bytesRead = 0;
      while ((bytesRead = NodeFS.readSync(fd, buf, 0, buf.length, null)) > 0) {
        hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
      }
    } finally {
      NodeFS.closeSync(fd);
    }
    return {
      asset_id: primary.asset_id,
      digest: hash.digest("hex"),
      size_bytes: stat.size,
      cover_asset_id: cover?.asset_id ?? null,
      readable: true,
    };
  }

  computeTargetSnapshotDigest(
    input: {
      project_id: string;
      package_id: string;
      platform: string;
      account_id: string | null;
      asset_digest: string | null;
      cover_asset_id: string | null;
      visibility: string;
      ai_disclosure: boolean;
      scheduled_at_utc: string | null;
      timezone: string;
      mode: DistributionMode;
    },
    pkg: AssetHubContentPackage,
  ): string {
    const canonical = JSON.stringify({
      project_id: input.project_id,
      package_id: input.package_id,
      platform: input.platform.toLowerCase(),
      account_id: input.account_id ?? null,
      asset_digest: input.asset_digest ?? null,
      title: pkg.title ?? null,
      body_text: pkg.body_text ?? "",
      hashtags: [...(pkg.hashtags ?? [])].sort(),
      cover_asset_id: input.cover_asset_id ?? null,
      visibility: input.visibility,
      ai_disclosure: Boolean(input.ai_disclosure),
      scheduled_at_utc: input.scheduled_at_utc ?? null,
      timezone: input.timezone,
      mode: input.mode,
    });
    return sha256Hex(canonical);
  }

  preflight(input: DistributionPreflightInput): DistributionPreflightResult {
    const flags = this.getFlags();
    const blockingIssues: string[] = [];
    const sourceHub = input.source_hub ?? "local_botvis";
    if (sourceHub !== "local_botvis") {
      blockingIssues.push(
        `Cross-hub execution rejected: source_hub "${sourceHub}" is not "local_botvis".`,
      );
    }
    const serverListening = input.server_listening ?? true;
    if (!serverListening) {
      blockingIssues.push("Local Data Hub HTTP server is not listening.");
    }
    const nowMs = Date.now();
    const activeExecutors = this.listExecutors({ onlyActive: true }).filter(
      (e) => nowMs - Date.parse(e.last_seen_at) <= EXECUTOR_ONLINE_WINDOW_MS,
    );

    const targets: DistributionPreflightTargetReport[] = [];
    for (const item of input.targets) {
      const platform = item.platform.trim().toLowerCase();
      const issues: Array<{ code: string; field?: string; message: string }> = [];
      const mode: DistributionMode = item.mode ?? "draft_fill";
      const capabilities: DistributionFieldCapabilityMatrix = PLATFORM_CAPABILITY_MATRIX[
        platform as DistributionPlatform
      ] ?? {
        video: "manual_check",
        cover: "manual_check",
        title: "manual_check",
        body: "manual_check",
        hashtags: "manual_check",
        visibility: "manual_check",
        ai_disclosure: "manual_check",
        schedule: "unsupported",
      };
      const platFlags = flags[platform as DistributionPlatform];
      if (!platFlags) {
        issues.push({
          code: "UNSUPPORTED_PLATFORM",
          message: `Platform "${platform}" is not supported by multi-platform distribution.`,
        });
      } else if (mode === "draft_fill" && !platFlags.fill) {
        issues.push({
          code: "PLATFORM_FILL_DISABLED",
          message: `Draft fill feature flag is disabled for "${platform}".`,
        });
      } else if (mode === "auto_submit" && !platFlags.autoSubmit) {
        issues.push({
          code: "AUTO_SUBMIT_DISABLED",
          message: `Auto-submit feature flag is disabled for "${platform}". Keep manual review flow.`,
        });
      }

      if (item.timezone && !validateIanaTimezone(item.timezone)) {
        issues.push({
          code: "INVALID_TIMEZONE",
          field: "timezone",
          message: `Invalid IANA timezone "${item.timezone}".`,
        });
      }

      const pkg = this.host.getPackage(item.package_id);
      if (!pkg) {
        issues.push({
          code: "PACKAGE_NOT_FOUND",
          message: `Content package "${item.package_id}" not found in local Data Hub.`,
        });
        targets.push({
          platform,
          package_id: item.package_id,
          account_id: item.account_id ?? null,
          ready: false,
          mode,
          login_status: "unknown_unverified",
          external_queue_conflict: false,
          duplicate_matches: [],
          asset_digest: null,
          asset_size_bytes: null,
          capabilities,
          issues,
          allowed_actions: ["fix_package"],
        });
        continue;
      }

      if (pkg.project_id !== input.project_id) {
        issues.push({
          code: "CROSS_PROJECT_DENIED",
          message: `Package "${pkg.id}" belongs to a different project.`,
        });
      }

      const extQueueOwner =
        typeof pkg.platform_meta?.external_queue_owner === "string"
          ? pkg.platform_meta.external_queue_owner.trim()
          : "";
      const externalQueueConflict = Boolean(extQueueOwner && extQueueOwner !== "botvis_local");
      if (externalQueueConflict) {
        issues.push({
          code: "EXTERNAL_QUEUE_CONFLICT",
          message: `Package is managed by external queue "${extQueueOwner}". Refusing dual execution.`,
        });
      }

      const assetInfo = this.computeAssetFileDigest(pkg);
      if (!assetInfo.readable || !assetInfo.digest) {
        issues.push({
          code: "ASSET_UNREADABLE",
          field: "video",
          message: "Primary media file is missing or unreadable on disk.",
        });
      }
      const limits = PLATFORM_LIMITS[platform];
      if (limits) {
        const titleLen = Array.from(pkg.title ?? "").length;
        if (titleLen > limits.title) {
          issues.push({
            code: "TITLE_TOO_LONG",
            field: "title",
            message: `Title length ${titleLen} exceeds ${platform} limit ${limits.title}.`,
          });
        }
        const bodyLen = Array.from(pkg.body_text ?? "").length;
        if (bodyLen > limits.body) {
          issues.push({
            code: "BODY_TOO_LONG",
            field: "body",
            message: `Body length ${bodyLen} exceeds ${platform} limit ${limits.body}.`,
          });
        }
        if (assetInfo.size_bytes != null && assetInfo.size_bytes > limits.maxBytes) {
          issues.push({
            code: "FILE_TOO_LARGE",
            field: "video",
            message: `Video size ${assetInfo.size_bytes} bytes exceeds ${platform} limit.`,
          });
        }
      }
      if (platform === "youtube") {
        if (/[<>]/.test(pkg.title ?? "") || /[<>]/.test(pkg.body_text ?? "")) {
          issues.push({
            code: "INVALID_CHARACTERS",
            field: "title",
            message: "YouTube title/description cannot contain '<' or '>' characters.",
          });
        }
      }

      // Cross-plan duplicate detection
      const duplicateMatches: Array<{
        target_id?: string;
        publish_record_id?: string;
        post_url?: string | null;
        status: string;
      }> = [];
      if (assetInfo.digest) {
        const dupRows = this.db
          .prepare(
            `SELECT id, status, receipt_post_url
             FROM ah_distribution_targets
             WHERE project_id = ? AND platform = ? AND asset_digest = ?
               AND COALESCE(account_id, '') = COALESCE(?, '')
               AND status NOT IN ('cancelled', 'failed', 'rejected')`,
          )
          .all(input.project_id, platform, assetInfo.digest, item.account_id ?? "") as Array<
          Record<string, unknown>
        >;
        for (const r of dupRows) {
          duplicateMatches.push({
            target_id: String(r.id),
            post_url: r.receipt_post_url ? String(r.receipt_post_url) : null,
            status: String(r.status),
          });
        }
      }
      for (const rec of pkg.publish_records) {
        if (rec.platform.toLowerCase() === platform && rec.status === "published") {
          duplicateMatches.push({
            publish_record_id: rec.id,
            post_url: rec.post_url,
            status: rec.status,
          });
        }
      }

      const matchedExecutor = activeExecutors.find((e) => e.supported_platforms.includes(platform));
      const loginStatus = matchedExecutor ? "connected_extension" : "disconnected";
      const ready = blockingIssues.length === 0 && issues.length === 0;
      const allowedActions: string[] = ["save_plan"];
      if (ready && mode === "draft_fill") allowedActions.push("request_upload_auth");
      if (ready && mode === "auto_submit") allowedActions.push("request_submit_auth");
      if (duplicateMatches.length > 0) allowedActions.push("confirm_repost");
      if (!matchedExecutor && mode === "draft_fill") allowedActions.push("pair_extension");

      targets.push({
        platform,
        package_id: pkg.id,
        account_id: item.account_id ?? null,
        ready,
        mode,
        login_status: loginStatus,
        external_queue_conflict: externalQueueConflict,
        duplicate_matches: duplicateMatches,
        asset_digest: assetInfo.digest,
        asset_size_bytes: assetInfo.size_bytes,
        capabilities,
        issues,
        allowed_actions: allowedActions,
      });
    }

    return {
      ok: blockingIssues.length === 0 && targets.every((t) => t.ready),
      protocol_version: DISTRIBUTION_PROTOCOL_VERSION,
      server_listening: serverListening,
      source_hub: "local_botvis",
      active_executors: activeExecutors,
      flags,
      targets,
      blocking_issues: blockingIssues,
    };
  }

  savePlan(input: DistributionSavePlanInput): DistributionPlan {
    if ((input.source_hub ?? "local_botvis") !== "local_botvis") {
      throw new Error("Cross-hub distribution is rejected. source_hub must be 'local_botvis'.");
    }
    if ((input.execution_owner ?? "botvis_local") !== "botvis_local") {
      throw new Error("execution_owner must be 'botvis_local' for local distribution plans.");
    }
    const project = this.host.getProject(input.project_id);
    if (!project) throw new Error(`Project "${input.project_id}" not found`);
    if (!Array.isArray(input.targets) || input.targets.length === 0) {
      throw new Error("Distribution plan requires at least one target.");
    }

    const planRequestKey = input.request_key?.trim() || makeId("req");
    if (!input.plan_id) {
      const existingByKey = this.db
        .prepare("SELECT id FROM ah_distribution_plans WHERE request_key = ? LIMIT 1")
        .get(planRequestKey) as { id?: string } | undefined;
      if (existingByKey?.id) {
        return this.getPlan(existingByKey.id)!;
      }
    }

    const now = new Date().toISOString();
    let planId = input.plan_id?.trim() || makeId("dplan");
    const existingPlan = input.plan_id
      ? (this.db.prepare("SELECT * FROM ah_distribution_plans WHERE id = ? LIMIT 1").get(planId) as
          | Record<string, unknown>
          | undefined)
      : undefined;

    if (existingPlan) {
      if (String(existingPlan.project_id) !== project.id) {
        throw new Error("Cross-project plan modification denied.");
      }
      this.db
        .prepare(
          "UPDATE ah_distribution_plans SET title = ?, version = version + 1, updated_at = ? WHERE id = ?",
        )
        .run(input.title?.trim() || String(existingPlan.title), now, planId);
    } else {
      const title = input.title?.trim() || `Multi-platform draft (${input.targets.length} targets)`;
      this.db
        .prepare(
          `INSERT INTO ah_distribution_plans (
            id, project_id, caller_app, caller_user, source_hub, execution_owner,
            request_key, title, status, version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'local_botvis', 'botvis_local', ?, ?, 'saved', 1, ?, ?)`,
        )
        .run(
          planId,
          project.id,
          (input.caller_app?.trim() || "clipcraft").slice(0, 64),
          (input.caller_user?.trim() || "local-user").slice(0, 64),
          planRequestKey,
          title,
          now,
          now,
        );
    }

    const invalidatedTargetIds: string[] = [];

    for (const item of input.targets) {
      const platform = item.platform.trim().toLowerCase();
      const tz = item.timezone?.trim() || "UTC";
      if (!validateIanaTimezone(tz)) {
        throw new Error(`Invalid IANA timezone "${tz}".`);
      }
      const mode: DistributionMode = item.mode ?? "draft_fill";
      if (mode === "auto_submit" && DOMESTIC_PLATFORMS.has(platform)) {
        throw new Error(`Domestic platform "${platform}" does not allow auto_submit mode.`);
      }
      const pkg = this.host.getPackage(item.package_id);
      if (!pkg) throw new Error(`Content package "${item.package_id}" not found`);
      if (pkg.project_id !== project.id) {
        throw new Error(`Cross-project package "${pkg.id}" rejected.`);
      }
      const extQueueOwner =
        typeof pkg.platform_meta?.external_queue_owner === "string"
          ? pkg.platform_meta.external_queue_owner.trim()
          : "";
      if (extQueueOwner && extQueueOwner !== "botvis_local") {
        throw new Error(
          `Package "${pkg.id}" is locked by external queue "${extQueueOwner}". Refusing dual execution.`,
        );
      }

      const assetInfo = this.computeAssetFileDigest(pkg);
      const visibility = item.visibility?.trim() || "public";
      const aiDisclosure = item.ai_disclosure !== false;
      const scheduledUtc = item.scheduled_at_utc
        ? new Date(item.scheduled_at_utc).toISOString()
        : null;
      const coverAssetId = item.cover_asset_id ?? assetInfo.cover_asset_id ?? null;
      const accountId = item.account_id?.trim() || null;
      const accountHandle = item.account_handle?.trim() || null;
      const selected = item.selected !== false;
      const snapshotDigest = this.computeTargetSnapshotDigest(
        {
          project_id: project.id,
          package_id: pkg.id,
          platform,
          account_id: accountId,
          asset_digest: assetInfo.digest,
          cover_asset_id: coverAssetId,
          visibility,
          ai_disclosure: aiDisclosure,
          scheduled_at_utc: scheduledUtc,
          timezone: tz,
          mode,
        },
        pkg,
      );

      const targetRequestKey =
        item.request_key?.trim() ||
        `${planRequestKey}:${platform}:${pkg.id}:${accountId ?? "default"}`;
      const existingTarget = item.target_id
        ? (this.db
            .prepare("SELECT * FROM ah_distribution_targets WHERE id = ? LIMIT 1")
            .get(item.target_id) as Record<string, unknown> | undefined)
        : (this.db
            .prepare("SELECT * FROM ah_distribution_targets WHERE request_key = ? LIMIT 1")
            .get(targetRequestKey) as Record<string, unknown> | undefined);

      if (existingTarget) {
        const prevDigest = String(existingTarget.content_snapshot_digest);
        const changed = prevDigest !== snapshotDigest;
        if (changed) {
          invalidatedTargetIds.push(String(existingTarget.id));
        }
        this.db
          .prepare(
            `UPDATE ah_distribution_targets
             SET account_id = ?, account_handle = ?, asset_id = ?, asset_digest = ?,
                 cover_asset_id = ?, copy_version = copy_version + ?, visibility = ?,
                 ai_disclosure = ?, mode = ?, scheduled_at_utc = ?, timezone = ?,
                 user_intent_schedule = ?, selected = ?, content_snapshot_digest = ?,
                 status = ?, state_version = state_version + 1, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            accountId,
            accountHandle,
            assetInfo.asset_id,
            assetInfo.digest,
            coverAssetId,
            changed ? 1 : 0,
            visibility,
            aiDisclosure ? 1 : 0,
            mode,
            scheduledUtc,
            tz,
            item.user_intent_schedule ?? null,
            selected ? 1 : 0,
            snapshotDigest,
            changed ? "saved" : String(existingTarget.status),
            now,
            String(existingTarget.id),
          );
      } else {
        const targetId = makeId("dtgt");
        this.db
          .prepare(
            `INSERT INTO ah_distribution_targets (
              id, plan_id, project_id, package_id, request_key, platform, account_id, account_handle,
              asset_id, asset_digest, cover_asset_id, copy_version, visibility, ai_disclosure, mode,
              scheduled_at_utc, timezone, user_intent_schedule, selected, status, state_version,
              content_snapshot_digest, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 'saved', 1, ?, ?, ?)`,
          )
          .run(
            targetId,
            planId,
            project.id,
            pkg.id,
            targetRequestKey,
            platform,
            accountId,
            accountHandle,
            assetInfo.asset_id,
            assetInfo.digest,
            coverAssetId,
            visibility,
            aiDisclosure ? 1 : 0,
            mode,
            scheduledUtc,
            tz,
            item.user_intent_schedule ?? null,
            selected ? 1 : 0,
            snapshotDigest,
            now,
            now,
          );
      }
    }

    if (invalidatedTargetIds.length > 0) {
      this.invalidateAuthorizationsForTargets(
        invalidatedTargetIds,
        "Target content or settings changed; re-authorization required.",
      );
    }

    this.recomputePlanStatus(planId);
    this.recordEvent({
      plan_id: planId,
      actor: input.caller_app ?? "clipcraft",
      event_type: existingPlan ? "plan.updated" : "plan.saved",
      message: `Plan saved with ${input.targets.length} targets`,
    });
    return this.getPlan(planId)!;
  }

  private invalidateAuthorizationsForTargets(
    targetIds: ReadonlyArray<string>,
    reason: string,
  ): void {
    const idSet = new Set(targetIds);
    const now = new Date().toISOString();
    const rows = this.db
      .prepare(
        "SELECT id, target_ids_json FROM ah_distribution_authorizations WHERE revoked_at IS NULL",
      )
      .all() as Array<{ id: string; target_ids_json: string }>;
    for (const row of rows) {
      const covered = parseStringArray(row.target_ids_json);
      if (covered.some((id) => idSet.has(id))) {
        this.db
          .prepare(
            "UPDATE ah_distribution_authorizations SET revoked_at = ?, revoke_reason = ? WHERE id = ?",
          )
          .run(now, reason, row.id);
      }
    }
  }

  private mapTargetRow(row: Record<string, unknown>): DistributionTarget {
    const status = String(row.status) as DistributionTargetStatus;
    const unknownFlag = Boolean(row.unknown_result_flag);
    const allowedActions: string[] = [];
    const reasons: string[] = [];
    if (unknownFlag || status === "unknown_result") {
      allowedActions.push("reconcile_unknown", "open_page");
      reasons.push("结果未知，禁止自动重传；请先检查平台或对账。");
    } else if (status === "paused_account_mismatch") {
      allowedActions.push("verify_account", "reauthorize", "open_page");
      reasons.push("检测到账号与绑定不一致，需核对账号并重新授权。");
    } else if (status === "paused_login_expired" || status === "paused_captcha") {
      allowedActions.push("open_page", "retry_target");
      reasons.push(
        status === "paused_captcha" ? "需人工完成平台验证码验证。" : "需在官方页面重新登录。",
      );
    } else if (status === "expired_missed_schedule") {
      allowedActions.push("reschedule", "confirm_immediate", "cancel");
      reasons.push("错过计划时间，已停止自动补发。");
    } else if (status === "awaiting_manual_submit") {
      allowedActions.push("open_page", "backfill_receipt");
      reasons.push("页面已填充，请人工核对并点击最终发布。");
    } else if (status === "saved" || status === "preflight_passed" || status === "pending_auth") {
      allowedActions.push("authorize", "edit");
    } else if (status === "queued" || status === "uploading" || status === "filling_check") {
      allowedActions.push("pause_target", "revoke_authorization");
    } else if (
      status === "paused_user" ||
      status === "paused_field_mismatch" ||
      status === "failed"
    ) {
      allowedActions.push("open_page", "retry_target");
    } else if (status === "published") {
      allowedActions.push("open_post", "view_analytics");
    }
    const pkg = this.host.getPackage(String(row.package_id));
    const readbackRaw = row.readback_json ? parseJsonObject(row.readback_json) : null;
    return {
      id: String(row.id),
      plan_id: String(row.plan_id),
      project_id: String(row.project_id),
      package_id: String(row.package_id),
      request_key: String(row.request_key),
      platform: String(row.platform),
      account_id: row.account_id ? String(row.account_id) : null,
      account_handle: row.account_handle ? String(row.account_handle) : null,
      asset_id: row.asset_id ? String(row.asset_id) : null,
      asset_digest: row.asset_digest ? String(row.asset_digest) : null,
      cover_asset_id: row.cover_asset_id ? String(row.cover_asset_id) : null,
      copy_version: Number(row.copy_version ?? 1),
      visibility: String(row.visibility || "public"),
      ai_disclosure: Boolean(row.ai_disclosure),
      mode: row.mode === "auto_submit" ? "auto_submit" : "draft_fill",
      scheduled_at_utc: row.scheduled_at_utc ? String(row.scheduled_at_utc) : null,
      timezone: String(row.timezone || "UTC"),
      user_intent_schedule: row.user_intent_schedule ? String(row.user_intent_schedule) : null,
      page_displayed_schedule: row.page_displayed_schedule
        ? String(row.page_displayed_schedule)
        : null,
      platform_actual_schedule: row.platform_actual_schedule
        ? String(row.platform_actual_schedule)
        : null,
      selected: Boolean(row.selected),
      status,
      state_version: Number(row.state_version ?? 1),
      content_snapshot_digest: String(row.content_snapshot_digest),
      claimed_by: row.claimed_by ? String(row.claimed_by) : null,
      lease_expires_at: row.lease_expires_at ? String(row.lease_expires_at) : null,
      external_action_started_at: row.external_action_started_at
        ? String(row.external_action_started_at)
        : null,
      unknown_result_flag: unknownFlag,
      retry_count: Number(row.retry_count ?? 0),
      readback_json: readbackRaw as Record<string, DistributionReadbackField> | null,
      error_code: row.error_code ? String(row.error_code) : null,
      error_message: row.error_message ? String(row.error_message) : null,
      receipt_post_id: row.receipt_post_id ? String(row.receipt_post_id) : null,
      receipt_post_url: row.receipt_post_url ? String(row.receipt_post_url) : null,
      receipt_evidence_source: row.receipt_evidence_source
        ? String(row.receipt_evidence_source)
        : null,
      publish_record_id: row.publish_record_id ? String(row.publish_record_id) : null,
      verified_at: row.verified_at ? String(row.verified_at) : null,
      title: pkg?.title ?? null,
      allowed_actions: allowedActions,
      reasons,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  private mapAuthRow(row: Record<string, unknown>): DistributionAuthorization {
    return {
      id: String(row.id),
      plan_id: row.plan_id ? String(row.plan_id) : null,
      target_ids: parseStringArray(row.target_ids_json),
      snapshot_digests: parseJsonObject(row.snapshot_digests_json) as Record<string, string>,
      scope: String(row.scope) as DistributionAuthScope,
      granted_by: String(row.granted_by),
      interaction_proof: String(row.interaction_proof),
      issued_at: String(row.issued_at),
      expires_at: String(row.expires_at),
      revoked_at: row.revoked_at ? String(row.revoked_at) : null,
      revoke_reason: row.revoke_reason ? String(row.revoke_reason) : null,
    };
  }

  getTarget(targetId: string): DistributionTarget | null {
    const row = this.db
      .prepare("SELECT * FROM ah_distribution_targets WHERE id = ? LIMIT 1")
      .get(targetId) as Record<string, unknown> | undefined;
    return row ? this.mapTargetRow(row) : null;
  }

  getPlan(planId: string): DistributionPlan | null {
    const row = this.db
      .prepare("SELECT * FROM ah_distribution_plans WHERE id = ? LIMIT 1")
      .get(planId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const targetRows = this.db
      .prepare(
        "SELECT * FROM ah_distribution_targets WHERE plan_id = ? ORDER BY created_at ASC, id ASC",
      )
      .all(planId) as Array<Record<string, unknown>>;
    const authRows = this.db
      .prepare(
        "SELECT * FROM ah_distribution_authorizations WHERE plan_id = ? ORDER BY issued_at DESC",
      )
      .all(planId) as Array<Record<string, unknown>>;
    return {
      id: String(row.id),
      project_id: String(row.project_id),
      caller_app: String(row.caller_app),
      caller_user: String(row.caller_user),
      source_hub: "local_botvis",
      execution_owner: "botvis_local",
      request_key: String(row.request_key),
      title: String(row.title),
      status: String(row.status) as DistributionPlanStatus,
      version: Number(row.version ?? 1),
      targets: targetRows.map((t) => this.mapTargetRow(t)),
      authorizations: authRows.map((a) => this.mapAuthRow(a)),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  listPlans(filter?: {
    project_id?: string | undefined;
    limit?: number | undefined;
  }): DistributionPlan[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter?.project_id) {
      clauses.push("project_id = ?");
      params.push(filter.project_id);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filter?.limit ?? 50, 1), 200);
    const rows = this.db
      .prepare(`SELECT id FROM ah_distribution_plans ${where} ORDER BY updated_at DESC LIMIT ?`)
      .all(...params, limit) as Array<{ id: string }>;
    return rows.map((r) => this.getPlan(r.id)!).filter(Boolean);
  }

  listTargetsForExecutor(statuses?: ReadonlyArray<string>): DistributionTarget[] {
    this.sweepExpiredLeases(Date.now());
    this.sweepMissedSchedules(Date.now());
    const allowed =
      statuses && statuses.length > 0
        ? statuses
        : [
            "queued",
            "uploading",
            "filling_check",
            "awaiting_manual_submit",
            "paused_login_expired",
            "paused_captcha",
            "paused_account_mismatch",
            "paused_field_mismatch",
            "paused_user",
            "unknown_result",
            "expired_missed_schedule",
          ];
    const placeholders = allowed.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT * FROM ah_distribution_targets WHERE status IN (${placeholders}) AND mode = 'draft_fill' ORDER BY updated_at DESC LIMIT 100`,
      )
      .all(...allowed) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapTargetRow(r));
  }

  recomputePlanStatus(planId: string): DistributionPlanStatus {
    const rows = this.db
      .prepare("SELECT status, selected FROM ah_distribution_targets WHERE plan_id = ?")
      .all(planId) as Array<{ status: string; selected: number }>;
    const active = rows.filter((r) => Boolean(r.selected));
    const list = active.length > 0 ? active : rows;
    const statuses = list.map((r) => r.status);
    let derived: DistributionPlanStatus = "saved";
    if (statuses.every((s) => s === "cancelled")) {
      derived = "cancelled";
    } else if (statuses.every((s) => s === "published" || s === "cancelled")) {
      derived = "completed";
    } else if (
      statuses.some(
        (s) =>
          s === "uploading" || s === "filling_check" || s === "auto_submitting" || s === "queued",
      )
    ) {
      derived = "running";
    } else if (
      statuses.some(
        (s) =>
          s === "published" ||
          s === "awaiting_manual_submit" ||
          s === "scheduled" ||
          s === "under_review",
      ) &&
      statuses.some(
        (s) =>
          s.startsWith("paused_") ||
          s === "unknown_result" ||
          s === "failed" ||
          s === "rejected" ||
          s === "expired_missed_schedule",
      )
    ) {
      derived = "partial_completed";
    } else if (
      statuses.some(
        (s) => s.startsWith("paused_") || s === "unknown_result" || s === "expired_missed_schedule",
      )
    ) {
      derived = "paused";
    } else if (statuses.every((s) => s === "failed" || s === "rejected")) {
      derived = "failed";
    } else if (
      statuses.some(
        (s) => s === "awaiting_manual_submit" || s === "scheduled" || s === "under_review",
      )
    ) {
      derived = "partial_completed";
    } else if (statuses.some((s) => s === "pending_auth")) {
      derived = "pending_auth";
    }
    this.db
      .prepare("UPDATE ah_distribution_plans SET status = ?, updated_at = ? WHERE id = ?")
      .run(derived, new Date().toISOString(), planId);
    return derived;
  }

  issueAuthorization(input: DistributionAuthorizeInput): DistributionAuthorization {
    if (!input.target_ids || input.target_ids.length === 0) {
      throw new Error("At least one target_id is required to issue authorization.");
    }
    if (!input.interaction_proof || input.interaction_proof.trim().length < 6) {
      throw new Error("A valid user interaction_proof is required to issue authorization.");
    }
    const flags = this.getFlags();
    const digests: Record<string, string> = {};
    let resolvedPlanId = input.plan_id ?? null;

    const validTargets: DistributionTarget[] = [];
    for (const targetId of input.target_ids) {
      const target = this.getTarget(targetId);
      if (!target) throw new Error(`Distribution target "${targetId}" not found.`);
      if (!target.selected) {
        throw new Error(
          `Target "${targetId}" is not selected; unselected targets cannot be authorized.`,
        );
      }
      if (resolvedPlanId && target.plan_id !== resolvedPlanId) {
        throw new Error("All authorized targets must belong to the specified plan.");
      }
      resolvedPlanId = target.plan_id;
      const pkg = this.host.getPackage(target.package_id);
      if (!pkg) throw new Error(`Package "${target.package_id}" missing.`);
      const currentDigest = this.computeTargetSnapshotDigest(
        {
          project_id: target.project_id,
          package_id: target.package_id,
          platform: target.platform,
          account_id: target.account_id,
          asset_digest: target.asset_digest,
          cover_asset_id: target.cover_asset_id,
          visibility: target.visibility,
          ai_disclosure: target.ai_disclosure,
          scheduled_at_utc: target.scheduled_at_utc,
          timezone: target.timezone,
          mode: target.mode,
        },
        pkg,
      );
      if (currentDigest !== target.content_snapshot_digest) {
        throw new Error(
          `Target "${target.id}" content has changed since plan save. Re-save plan and confirm again.`,
        );
      }
      const pFlags = flags[target.platform as DistributionPlatform];
      if (input.scope === "upload" && target.mode !== "draft_fill") {
        throw new Error(`Target "${target.id}" is in auto_submit mode; use submit scope.`);
      }
      if (input.scope === "upload" && pFlags && !pFlags.fill) {
        throw new Error(`Draft fill flag is disabled for "${target.platform}".`);
      }
      if (input.scope === "submit") {
        if (target.mode !== "auto_submit") {
          throw new Error(`Target "${target.id}" is not configured for auto_submit mode.`);
        }
        if (DOMESTIC_PLATFORMS.has(target.platform) || !pFlags?.autoSubmit) {
          throw new Error(`Auto-submit is not enabled for platform "${target.platform}".`);
        }
      }
      digests[target.id] = target.content_snapshot_digest;
      validTargets.push(target);
    }

    const ttlSec = Math.min(Math.max(input.expires_in_sec ?? 3600, 60), 7 * 24 * 3600);
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString();
    const authId = makeId("dauth");

    this.db
      .prepare(
        `INSERT INTO ah_distribution_authorizations (
          id, plan_id, target_ids_json, snapshot_digests_json, scope,
          granted_by, interaction_proof, issued_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        authId,
        resolvedPlanId,
        JSON.stringify(input.target_ids),
        JSON.stringify(digests),
        input.scope,
        input.granted_by.trim() || "local-user",
        input.interaction_proof.trim(),
        now,
        expiresAt,
      );

    if (input.scope === "upload" || input.scope === "submit") {
      for (const target of validTargets) {
        if (target.unknown_result_flag) continue;
        if (
          [
            "saved",
            "preflight_passed",
            "pending_auth",
            "paused_user",
            "paused_account_mismatch",
          ].includes(target.status)
        ) {
          this.db
            .prepare(
              `UPDATE ah_distribution_targets
               SET status = 'queued', error_code = NULL, error_message = NULL,
                   state_version = state_version + 1, updated_at = ?
               WHERE id = ?`,
            )
            .run(now, target.id);
        }
      }
    }

    if (resolvedPlanId) this.recomputePlanStatus(resolvedPlanId);
    this.recordEvent({
      plan_id: resolvedPlanId,
      actor: input.granted_by,
      event_type: "authorization.issued",
      message: `Issued ${input.scope} authorization for ${input.target_ids.length} target(s)`,
      meta_json: { auth_id: authId, scope: input.scope, target_count: input.target_ids.length },
    });
    const row = this.db
      .prepare("SELECT * FROM ah_distribution_authorizations WHERE id = ?")
      .get(authId) as Record<string, unknown>;
    return this.mapAuthRow(row);
  }

  hasValidAuthorization(
    target: DistributionTarget,
    scope: DistributionAuthScope,
    nowMs = Date.now(),
  ): boolean {
    const now = new Date(nowMs).toISOString();
    const rows = this.db
      .prepare(
        `SELECT * FROM ah_distribution_authorizations
         WHERE scope = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY issued_at DESC`,
      )
      .all(scope, now) as Array<Record<string, unknown>>;
    for (const row of rows) {
      const targetIds = parseStringArray(row.target_ids_json);
      if (!targetIds.includes(target.id)) continue;
      const digests = parseJsonObject(row.snapshot_digests_json);
      if (digests[target.id] === target.content_snapshot_digest) {
        return true;
      }
    }
    return false;
  }

  revokeAuthorization(authId: string, reason = "Revoked by user"): boolean {
    const row = this.db
      .prepare("SELECT * FROM ah_distribution_authorizations WHERE id = ?")
      .get(authId) as Record<string, unknown> | undefined;
    if (!row || row.revoked_at) return false;
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE ah_distribution_authorizations SET revoked_at = ?, revoke_reason = ? WHERE id = ?",
      )
      .run(now, reason, authId);
    const targetIds = parseStringArray(row.target_ids_json);
    for (const targetId of targetIds) {
      const t = this.getTarget(targetId);
      if (!t) continue;
      if (t.status === "queued") {
        this.db
          .prepare(
            "UPDATE ah_distribution_targets SET status = 'paused_user', error_code = 'AUTH_REVOKED', error_message = ?, state_version = state_version + 1, updated_at = ? WHERE id = ?",
          )
          .run(reason, now, targetId);
      }
    }
    if (row.plan_id) this.recomputePlanStatus(String(row.plan_id));
    this.recordEvent({
      plan_id: row.plan_id ? String(row.plan_id) : null,
      actor: "user",
      event_type: "authorization.revoked",
      message: reason,
      meta_json: { auth_id: authId },
    });
    return true;
  }

  claimNextTarget(
    executorId: string,
    filter?: { platforms?: ReadonlyArray<string> | undefined; plan_id?: string | undefined },
  ): {
    target: DistributionTarget;
    lease_token: string;
    state_version: number;
    package: AssetHubContentPackage;
    attempt_id: string;
  } | null {
    const nowMs = Date.now();
    this.sweepExpiredLeases(nowMs);
    this.sweepMissedSchedules(nowMs);
    const flags = this.getFlags();
    const now = new Date(nowMs).toISOString();
    const leaseExpires = new Date(nowMs + ACTIVE_LEASE_TTL_MS).toISOString();
    const allowedPlatforms = filter?.platforms?.map((p) => p.toLowerCase());

    const candidates = this.db
      .prepare(
        `SELECT * FROM ah_distribution_targets
         WHERE status = 'queued'
           AND mode = 'draft_fill'
           AND selected = 1
           AND unknown_result_flag = 0
           AND claimed_by IS NULL
           ${filter?.plan_id ? "AND plan_id = ?" : ""}
         ORDER BY created_at ASC, id ASC`,
      )
      .all(...(filter?.plan_id ? [filter.plan_id] : [])) as Array<Record<string, unknown>>;

    for (const row of candidates) {
      const target = this.mapTargetRow(row);
      if (
        allowedPlatforms &&
        allowedPlatforms.length > 0 &&
        !allowedPlatforms.includes(target.platform)
      ) {
        continue;
      }
      const pFlags = flags[target.platform as DistributionPlatform];
      if (!pFlags?.fill) continue;
      if (!this.hasValidAuthorization(target, "upload", nowMs)) continue;
      if (target.scheduled_at_utc && Date.parse(target.scheduled_at_utc) > nowMs + 60_000) {
        continue;
      }

      const leaseToken = `bvl_${NodeCrypto.randomBytes(16).toString("hex")}`;
      const res = this.db
        .prepare(
          `UPDATE ah_distribution_targets
           SET status = 'uploading', claimed_by = ?, lease_token = ?, lease_expires_at = ?,
               state_version = state_version + 1, updated_at = ?
           WHERE id = ? AND status = 'queued' AND claimed_by IS NULL AND state_version = ?`,
        )
        .run(executorId, leaseToken, leaseExpires, now, target.id, target.state_version);

      if (Number(res.changes) !== 1) continue;

      const pkg = this.host.getPackage(target.package_id);
      if (!pkg) {
        this.db
          .prepare(
            "UPDATE ah_distribution_targets SET status = 'failed', claimed_by = NULL, lease_token = NULL, error_code = 'PACKAGE_MISSING', state_version = state_version + 1, updated_at = ? WHERE id = ?",
          )
          .run(now, target.id);
        continue;
      }

      const attemptNoRow = this.db
        .prepare(
          "SELECT COALESCE(MAX(attempt_no), 0) AS m FROM ah_distribution_attempts WHERE target_id = ?",
        )
        .get(target.id) as { m?: number };
      const attemptId = makeId("datt");
      this.db
        .prepare(
          `INSERT INTO ah_distribution_attempts (id, target_id, attempt_no, executor_id, started_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(attemptId, target.id, Number(attemptNoRow?.m ?? 0) + 1, executorId, now);

      this.recomputePlanStatus(target.plan_id);
      this.recordEvent({
        plan_id: target.plan_id,
        target_id: target.id,
        actor: executorId,
        event_type: "target.claimed",
        state_from: "queued",
        state_to: "uploading",
        message: `Claimed by ${executorId}`,
      });

      const updatedTarget = this.getTarget(target.id)!;
      return {
        target: updatedTarget,
        lease_token: leaseToken,
        state_version: updatedTarget.state_version,
        package: pkg,
        attempt_id: attemptId,
      };
    }
    return null;
  }

  getTargetAssetsForExecutor(
    executorId: string,
    targetId: string,
    leaseToken: string,
  ): {
    target_id: string;
    package_id: string;
    assets: ReadonlyArray<{
      asset_id: string;
      role_in_package: string;
      media_type: string;
      mime_type: string | null;
      file_size_bytes: number;
      sha256: string | null;
      download_url: string;
    }>;
  } {
    const row = this.db
      .prepare("SELECT * FROM ah_distribution_targets WHERE id = ? LIMIT 1")
      .get(targetId) as Record<string, unknown> | undefined;
    if (!row) {
      const err = new Error("Target not found") as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    if (String(row.claimed_by) !== executorId || String(row.lease_token) !== leaseToken) {
      const err = new Error(
        "Forbidden: executor does not hold active lease for this target",
      ) as Error & {
        status?: number;
      };
      err.status = 403;
      throw err;
    }
    const pkg = this.host.getPackage(String(row.package_id));
    if (!pkg) throw new Error("Content package not found");
    const assets = pkg.attached_assets.map((a) => {
      const filePath = this.host.resolveMediaFilePath(a.r2_key);
      let sha256: string | null = null;
      if (filePath && NodeFS.existsSync(filePath)) {
        const hash = NodeCrypto.createHash("sha256");
        hash.update(NodeFS.readFileSync(filePath));
        sha256 = hash.digest("hex");
      }
      return {
        asset_id: a.asset_id,
        role_in_package: a.role_in_package,
        media_type: a.media_type,
        mime_type: a.mime_type,
        file_size_bytes: a.file_size_bytes,
        sha256,
        download_url: this.host.signMediaUrl(a.r2_key, 900),
      };
    });
    return { target_id: targetId, package_id: pkg.id, assets };
  }

  private assertLease(
    executorId: string,
    targetId: string,
    leaseToken: string,
    expectedStateVersion?: number,
  ): Record<string, unknown> {
    const row = this.db
      .prepare("SELECT * FROM ah_distribution_targets WHERE id = ? LIMIT 1")
      .get(targetId) as Record<string, unknown> | undefined;
    if (!row) {
      const err = new Error(`Target "${targetId}" not found`) as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    if (String(row.claimed_by) !== executorId || String(row.lease_token) !== leaseToken) {
      const err = new Error("Stale or unauthorized lease token") as Error & { status?: number };
      err.status = 409;
      throw err;
    }
    if (expectedStateVersion !== undefined && Number(row.state_version) !== expectedStateVersion) {
      const err = new Error(
        `State version conflict: expected ${expectedStateVersion}, current ${Number(row.state_version)}`,
      ) as Error & { status?: number };
      err.status = 409;
      throw err;
    }
    return row;
  }

  reportProgress(
    executorId: string,
    input: {
      target_id: string;
      lease_token: string;
      expected_state_version?: number | undefined;
      stage?: DistributionTargetStatus | undefined;
      external_action_starting?: boolean | undefined;
      message?: string | undefined;
      evidence?: Record<string, unknown> | undefined;
    },
  ): DistributionTarget {
    const row = this.assertLease(
      executorId,
      input.target_id,
      input.lease_token,
      input.expected_state_version,
    );
    const target = this.mapTargetRow(row);
    const scope: DistributionAuthScope = target.mode === "auto_submit" ? "submit" : "upload";
    if (!this.hasValidAuthorization(target, scope)) {
      const err = new Error("Authorization expired or revoked") as Error & { status?: number };
      err.status = 403;
      throw err;
    }
    const now = new Date().toISOString();
    const leaseExpires = new Date(Date.now() + ACTIVE_LEASE_TTL_MS).toISOString();
    const nextStatus = input.stage ?? target.status;
    const startedAt =
      input.external_action_starting && !target.external_action_started_at
        ? now
        : target.external_action_started_at;

    this.db
      .prepare(
        `UPDATE ah_distribution_targets
         SET status = ?, external_action_started_at = ?, lease_expires_at = ?,
             state_version = state_version + 1, updated_at = ?
         WHERE id = ? AND state_version = ?`,
      )
      .run(nextStatus, startedAt, leaseExpires, now, target.id, target.state_version);

    this.recordEvent({
      plan_id: target.plan_id,
      target_id: target.id,
      actor: executorId,
      event_type: input.external_action_starting ? "target.external_action_wal" : "target.progress",
      state_from: target.status,
      state_to: nextStatus,
      message: input.message ?? null,
      meta_json: input.evidence ? sanitizeEvidence(input.evidence) : null,
    });
    return this.getTarget(target.id)!;
  }

  markExternalActionStartedInternal(targetId: string): DistributionTarget {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE ah_distribution_targets
         SET external_action_started_at = COALESCE(external_action_started_at, ?),
             status = 'auto_submitting', state_version = state_version + 1, updated_at = ?
         WHERE id = ?`,
      )
      .run(now, now, targetId);
    return this.getTarget(targetId)!;
  }

  reportReceipt(
    executorId: string,
    input: {
      target_id: string;
      lease_token: string;
      expected_state_version?: number | undefined;
      outcome:
        | "awaiting_manual_submit"
        | "awaiting_verification"
        | "under_review"
        | "scheduled"
        | "published"
        | "paused_login_expired"
        | "paused_captcha"
        | "paused_account_mismatch"
        | "paused_field_mismatch"
        | "unknown_result"
        | "rejected"
        | "failed";
      readback?: Record<string, DistributionReadbackField> | undefined;
      account_detected?: { account_id?: string; account_handle?: string } | undefined;
      page_displayed_schedule?: string | null | undefined;
      platform_actual_schedule?: string | null | undefined;
      post_id?: string | null | undefined;
      post_url?: string | null | undefined;
      evidence_source?: string | null | undefined;
      error_code?: string | null | undefined;
      error_message?: string | null | undefined;
      evidence?: Record<string, unknown> | undefined;
    },
  ): DistributionTarget {
    const row = this.assertLease(
      executorId,
      input.target_id,
      input.lease_token,
      input.expected_state_version,
    );
    const target = this.mapTargetRow(row);
    const now = new Date().toISOString();
    let outcome = input.outcome;
    let errCode = input.error_code ?? null;
    let errMsg = input.error_message ?? null;

    // Server-side account mismatch guard
    if (
      target.account_id &&
      input.account_detected?.account_id &&
      input.account_detected.account_id !== target.account_id
    ) {
      outcome = "paused_account_mismatch";
      errCode = "ACCOUNT_MISMATCH";
      errMsg = `Detected account "${input.account_detected.account_id}" does not match bound "${target.account_id}".`;
    }

    const unknownFlag = outcome === "unknown_result" ? 1 : 0;
    let publishRecordId = target.publish_record_id;
    let verifiedAt = target.verified_at;

    // Only write ah_publish_records when confirmed published!
    if (outcome === "published") {
      const rec = this.host.createPublishRecord({
        package_id: target.package_id,
        platform: target.platform,
        account_id: target.account_id,
        account_handle: target.account_handle,
        external_post_id: input.post_id ?? null,
        post_url: input.post_url ?? null,
        status: "published",
        published_at: now,
        idempotency_key: `dist:${target.id}`,
      });
      publishRecordId = rec.id;
      verifiedAt = now;
    }

    const sanitizedReadback = input.readback ? sanitizeEvidence(input.readback) : null;
    this.db
      .prepare(
        `UPDATE ah_distribution_targets
         SET status = ?, claimed_by = NULL, lease_token = NULL, lease_expires_at = NULL,
             unknown_result_flag = ?, readback_json = COALESCE(?, readback_json),
             page_displayed_schedule = COALESCE(?, page_displayed_schedule),
             platform_actual_schedule = COALESCE(?, platform_actual_schedule),
             receipt_post_id = COALESCE(?, receipt_post_id),
             receipt_post_url = COALESCE(?, receipt_post_url),
             receipt_evidence_source = COALESCE(?, receipt_evidence_source),
             publish_record_id = ?, verified_at = ?,
             error_code = ?, error_message = ?,
             state_version = state_version + 1, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        outcome,
        unknownFlag,
        sanitizedReadback ? JSON.stringify(sanitizedReadback) : null,
        input.page_displayed_schedule ?? null,
        input.platform_actual_schedule ?? null,
        input.post_id ?? null,
        input.post_url ?? null,
        input.evidence_source ?? null,
        publishRecordId,
        verifiedAt,
        errCode,
        errMsg,
        now,
        target.id,
      );

    this.db
      .prepare(
        `UPDATE ah_distribution_attempts
         SET finished_at = ?, outcome = ?, error_code = ?, evidence_json = ?
         WHERE target_id = ? AND executor_id = ? AND finished_at IS NULL`,
      )
      .run(
        now,
        outcome,
        errCode,
        JSON.stringify(sanitizeEvidence(input.evidence ?? {})),
        target.id,
        executorId,
      );

    this.recomputePlanStatus(target.plan_id);
    this.recordEvent({
      plan_id: target.plan_id,
      target_id: target.id,
      actor: executorId,
      event_type: `target.receipt.${outcome}`,
      state_from: target.status,
      state_to: outcome,
      message: errMsg ?? `Receipt: ${outcome}`,
      meta_json: sanitizeEvidence({
        post_id: input.post_id,
        post_url: input.post_url,
        readback: sanitizedReadback,
      }),
    });
    return this.getTarget(target.id)!;
  }

  releaseTarget(
    executorId: string,
    targetId: string,
    leaseToken: string,
    reason = "Executor released lease",
  ): DistributionTarget {
    const row = this.assertLease(executorId, targetId, leaseToken);
    const target = this.mapTargetRow(row);
    const now = new Date().toISOString();
    const started = Boolean(target.external_action_started_at);
    const nextStatus: DistributionTargetStatus = started ? "unknown_result" : "queued";
    this.db
      .prepare(
        `UPDATE ah_distribution_targets
         SET status = ?, claimed_by = NULL, lease_token = NULL, lease_expires_at = NULL,
             unknown_result_flag = ?, error_code = ?, error_message = ?,
             state_version = state_version + 1, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextStatus,
        started ? 1 : 0,
        started ? "RELEASED_AFTER_EXTERNAL_ACTION" : null,
        started ? reason : null,
        now,
        target.id,
      );
    this.recomputePlanStatus(target.plan_id);
    this.recordEvent({
      plan_id: target.plan_id,
      target_id: target.id,
      actor: executorId,
      event_type: "target.released",
      state_from: target.status,
      state_to: nextStatus,
      message: reason,
    });
    return this.getTarget(target.id)!;
  }

  control(input: {
    action:
      | "pause_target"
      | "pause_plan"
      | "resume_target"
      | "retry_target"
      | "revoke_authorization"
      | "cancel_plan"
      | "reconcile_unknown"
      | "backfill_receipt"
      | "reschedule"
      | "confirm_immediate";
    plan_id?: string | undefined;
    target_id?: string | undefined;
    auth_id?: string | undefined;
    outcome?: "confirmed_not_uploaded" | "confirmed_exists" | undefined;
    post_url?: string | null | undefined;
    post_id?: string | null | undefined;
    evidence_source?: string | undefined;
    scheduled_at_utc?: string | undefined;
    timezone?: string | undefined;
    reason?: string | undefined;
  }): Record<string, unknown> {
    const now = new Date().toISOString();
    switch (input.action) {
      case "revoke_authorization": {
        if (!input.auth_id) throw new Error("auth_id is required");
        const ok = this.revokeAuthorization(input.auth_id, input.reason || "Revoked by user");
        return { ok, auth_id: input.auth_id };
      }

      case "pause_target": {
        const t = input.target_id ? this.getTarget(input.target_id) : null;
        if (!t) throw new Error("Target not found");
        this.db
          .prepare(
            "UPDATE ah_distribution_targets SET status = 'paused_user', claimed_by = NULL, lease_token = NULL, lease_expires_at = NULL, state_version = state_version + 1, updated_at = ? WHERE id = ?",
          )
          .run(now, t.id);
        this.recomputePlanStatus(t.plan_id);
        return { target: this.getTarget(t.id) };
      }

      case "pause_plan": {
        if (!input.plan_id) throw new Error("plan_id is required");
        this.db
          .prepare(
            "UPDATE ah_distribution_targets SET status = 'paused_user', claimed_by = NULL, lease_token = NULL, lease_expires_at = NULL, state_version = state_version + 1, updated_at = ? WHERE plan_id = ? AND status IN ('queued', 'uploading', 'filling_check')",
          )
          .run(now, input.plan_id);
        this.recomputePlanStatus(input.plan_id);
        return { plan: this.getPlan(input.plan_id) };
      }

      case "cancel_plan": {
        if (!input.plan_id) throw new Error("plan_id is required");
        const plan = this.getPlan(input.plan_id);
        if (!plan) throw new Error("Plan not found");
        this.invalidateAuthorizationsForTargets(
          plan.targets.map((t) => t.id),
          "Plan cancelled by user",
        );
        this.db
          .prepare(
            "UPDATE ah_distribution_targets SET status = 'cancelled', claimed_by = NULL, lease_token = NULL, lease_expires_at = NULL, state_version = state_version + 1, updated_at = ? WHERE plan_id = ? AND status NOT IN ('published', 'scheduled', 'under_review')",
          )
          .run(now, input.plan_id);
        this.recomputePlanStatus(input.plan_id);
        return {
          plan: this.getPlan(input.plan_id),
          external_already_accepted: plan.targets
            .filter((t) => ["published", "scheduled", "under_review"].includes(t.status))
            .map((t) => ({
              id: t.id,
              platform: t.platform,
              status: t.status,
              post_url: t.receipt_post_url,
            })),
        };
      }

      case "resume_target":
      case "retry_target": {
        const t = input.target_id ? this.getTarget(input.target_id) : null;
        if (!t) throw new Error("Target not found");
        if (t.unknown_result_flag || t.status === "unknown_result") {
          throw new Error(
            "Cannot retry target with unknown_result. Call reconcile_unknown first after inspecting the platform.",
          );
        }
        if (t.status === "paused_account_mismatch") {
          throw new Error("Account mismatch must be verified and re-authorized before retrying.");
        }
        if (t.status === "expired_missed_schedule") {
          throw new Error("Missed schedule requires explicit reschedule or confirm_immediate.");
        }
        const scope: DistributionAuthScope = t.mode === "auto_submit" ? "submit" : "upload";
        if (!this.hasValidAuthorization(t, scope)) {
          throw new Error(
            "Authorization expired or missing. Re-authorize this target before retrying.",
          );
        }
        this.db
          .prepare(
            "UPDATE ah_distribution_targets SET status = 'queued', error_code = NULL, error_message = NULL, retry_count = retry_count + 1, external_action_started_at = NULL, state_version = state_version + 1, updated_at = ? WHERE id = ?",
          )
          .run(now, t.id);
        this.recomputePlanStatus(t.plan_id);
        return { target: this.getTarget(t.id) };
      }

      case "reconcile_unknown": {
        const t = input.target_id ? this.getTarget(input.target_id) : null;
        if (!t) throw new Error("Target not found");
        if (input.outcome === "confirmed_not_uploaded") {
          this.db
            .prepare(
              "UPDATE ah_distribution_targets SET status = 'paused_user', unknown_result_flag = 0, external_action_started_at = NULL, error_code = NULL, error_message = 'Confirmed not uploaded; ready to retry if authorized.', state_version = state_version + 1, updated_at = ? WHERE id = ?",
            )
            .run(now, t.id);
        } else if (input.outcome === "confirmed_exists") {
          const rec = this.host.createPublishRecord({
            package_id: t.package_id,
            platform: t.platform,
            account_id: t.account_id,
            external_post_id: input.post_id ?? null,
            post_url: input.post_url ?? null,
            status: "published",
            published_at: now,
            idempotency_key: `dist:${t.id}`,
          });
          this.db
            .prepare(
              "UPDATE ah_distribution_targets SET status = 'published', unknown_result_flag = 0, receipt_post_id = ?, receipt_post_url = ?, receipt_evidence_source = ?, publish_record_id = ?, verified_at = ?, state_version = state_version + 1, updated_at = ? WHERE id = ?",
            )
            .run(
              input.post_id ?? null,
              input.post_url ?? null,
              input.evidence_source ?? "reconciled",
              rec.id,
              now,
              now,
              t.id,
            );
        } else {
          throw new Error(
            "reconcile_unknown requires outcome: confirmed_not_uploaded | confirmed_exists",
          );
        }
        this.recomputePlanStatus(t.plan_id);
        return { target: this.getTarget(t.id) };
      }

      case "backfill_receipt": {
        const t = input.target_id ? this.getTarget(input.target_id) : null;
        if (!t) throw new Error("Target not found");
        const rec = this.host.createPublishRecord({
          package_id: t.package_id,
          platform: t.platform,
          account_id: t.account_id,
          external_post_id: input.post_id ?? null,
          post_url: input.post_url ?? null,
          status: "published",
          published_at: now,
          idempotency_key: `dist:${t.id}`,
        });
        this.db
          .prepare(
            "UPDATE ah_distribution_targets SET status = 'published', unknown_result_flag = 0, receipt_post_id = COALESCE(?, receipt_post_id), receipt_post_url = COALESCE(?, receipt_post_url), receipt_evidence_source = ?, publish_record_id = ?, verified_at = ?, state_version = state_version + 1, updated_at = ? WHERE id = ?",
          )
          .run(
            input.post_id ?? null,
            input.post_url ?? null,
            input.evidence_source ?? "user_provided",
            rec.id,
            now,
            now,
            t.id,
          );
        this.recomputePlanStatus(t.plan_id);
        return { target: this.getTarget(t.id), publish_record: rec };
      }

      case "reschedule": {
        const t = input.target_id ? this.getTarget(input.target_id) : null;
        if (!t) throw new Error("Target not found");
        if (!input.scheduled_at_utc) throw new Error("scheduled_at_utc is required");
        const tz = input.timezone || t.timezone;
        if (!validateIanaTimezone(tz)) throw new Error(`Invalid timezone "${tz}"`);
        const isoUtc = new Date(input.scheduled_at_utc).toISOString();
        const pkg = this.host.getPackage(t.package_id)!;
        const newDigest = this.computeTargetSnapshotDigest(
          {
            project_id: t.project_id,
            package_id: t.package_id,
            platform: t.platform,
            account_id: t.account_id,
            asset_digest: t.asset_digest,
            cover_asset_id: t.cover_asset_id,
            visibility: t.visibility,
            ai_disclosure: t.ai_disclosure,
            scheduled_at_utc: isoUtc,
            timezone: tz,
            mode: t.mode,
          },
          pkg,
        );
        this.invalidateAuthorizationsForTargets(
          [t.id],
          "Schedule changed; re-authorization required.",
        );
        this.db
          .prepare(
            "UPDATE ah_distribution_targets SET scheduled_at_utc = ?, timezone = ?, content_snapshot_digest = ?, status = 'pending_auth', error_code = NULL, error_message = NULL, state_version = state_version + 1, updated_at = ? WHERE id = ?",
          )
          .run(isoUtc, tz, newDigest, now, t.id);
        this.recomputePlanStatus(t.plan_id);
        return { target: this.getTarget(t.id) };
      }

      case "confirm_immediate": {
        const t = input.target_id ? this.getTarget(input.target_id) : null;
        if (!t) throw new Error("Target not found");
        if (t.unknown_result_flag)
          throw new Error("Cannot run immediately while result is unknown.");
        const pkg = this.host.getPackage(t.package_id)!;
        const newDigest = this.computeTargetSnapshotDigest(
          {
            project_id: t.project_id,
            package_id: t.package_id,
            platform: t.platform,
            account_id: t.account_id,
            asset_digest: t.asset_digest,
            cover_asset_id: t.cover_asset_id,
            visibility: t.visibility,
            ai_disclosure: t.ai_disclosure,
            scheduled_at_utc: null,
            timezone: t.timezone,
            mode: t.mode,
          },
          pkg,
        );
        this.db
          .prepare(
            "UPDATE ah_distribution_targets SET scheduled_at_utc = NULL, content_snapshot_digest = ?, status = 'pending_auth', error_code = NULL, error_message = 'Cleared missed schedule; authorize to run now.', state_version = state_version + 1, updated_at = ? WHERE id = ?",
          )
          .run(newDigest, now, t.id);
        this.recomputePlanStatus(t.plan_id);
        return { target: this.getTarget(t.id) };
      }
    }
  }

  private mapAccountRow(row: Record<string, unknown>): DistributionAccountBinding {
    return {
      id: String(row.id),
      project_id: String(row.project_id),
      platform: String(row.platform),
      account_id: String(row.account_id),
      account_handle: row.account_handle ? String(row.account_handle) : null,
      account_display_name: row.account_display_name ? String(row.account_display_name) : null,
      browser_profile: row.browser_profile ? String(row.browser_profile) : null,
      account_type: row.account_type ? String(row.account_type) : null,
      is_default: Boolean(row.is_default),
      verified_at: row.verified_at ? String(row.verified_at) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  listAccounts(filter?: {
    project_id?: string | undefined;
    platform?: string | undefined;
  }): DistributionAccountBinding[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter?.project_id) {
      clauses.push("project_id = ?");
      params.push(filter.project_id);
    }
    if (filter?.platform) {
      clauses.push("platform = ?");
      params.push(filter.platform.toLowerCase());
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM ah_account_bindings ${where} ORDER BY is_default DESC, updated_at DESC`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAccountRow(r));
  }

  upsertAccount(input: {
    project_id: string;
    platform: string;
    account_id: string;
    account_handle?: string | null | undefined;
    account_display_name?: string | null | undefined;
    browser_profile?: string | null | undefined;
    account_type?: string | null | undefined;
    is_default?: boolean | undefined;
    verified_at?: string | null | undefined;
  }): DistributionAccountBinding {
    const platform = input.platform.trim().toLowerCase();
    const accountId = input.account_id.trim();
    if (!accountId) throw new Error("account_id is required");
    const now = new Date().toISOString();
    const existing = this.db
      .prepare(
        "SELECT id FROM ah_account_bindings WHERE project_id = ? AND platform = ? AND account_id = ? LIMIT 1",
      )
      .get(input.project_id, platform, accountId) as { id?: string } | undefined;
    if (input.is_default) {
      this.db
        .prepare(
          "UPDATE ah_account_bindings SET is_default = 0 WHERE project_id = ? AND platform = ?",
        )
        .run(input.project_id, platform);
    }
    if (existing?.id) {
      this.db
        .prepare(
          `UPDATE ah_account_bindings
           SET account_handle = COALESCE(?, account_handle),
               account_display_name = COALESCE(?, account_display_name),
               browser_profile = COALESCE(?, browser_profile),
               account_type = COALESCE(?, account_type),
               is_default = COALESCE(?, is_default),
               verified_at = COALESCE(?, verified_at),
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.account_handle ?? null,
          input.account_display_name ?? null,
          input.browser_profile ?? null,
          input.account_type ?? null,
          input.is_default !== undefined ? (input.is_default ? 1 : 0) : null,
          input.verified_at ?? null,
          now,
          existing.id,
        );
      return this.mapAccountRow(
        this.db
          .prepare("SELECT * FROM ah_account_bindings WHERE id = ?")
          .get(existing.id) as Record<string, unknown>,
      );
    }
    const id = makeId("dacc");
    this.db
      .prepare(
        `INSERT INTO ah_account_bindings (
          id, project_id, platform, account_id, account_handle, account_display_name,
          browser_profile, account_type, is_default, verified_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.project_id,
        platform,
        accountId,
        input.account_handle ?? null,
        input.account_display_name ?? null,
        input.browser_profile ?? null,
        input.account_type ?? null,
        input.is_default ? 1 : 0,
        input.verified_at ?? null,
        now,
        now,
      );
    return this.mapAccountRow(
      this.db.prepare("SELECT * FROM ah_account_bindings WHERE id = ?").get(id) as Record<
        string,
        unknown
      >,
    );
  }

  unbindAccount(id: string): boolean {
    const res = this.db.prepare("DELETE FROM ah_account_bindings WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  private mapGrantRow(row: Record<string, unknown>): DistributionAnalyticsGrant {
    return {
      id: String(row.id),
      project_id: String(row.project_id),
      platform: String(row.platform),
      account_id: row.account_id ? String(row.account_id) : null,
      scope: "analytics_read",
      status: row.status === "revoked" ? "revoked" : "active",
      granted_by: String(row.granted_by),
      granted_at: String(row.granted_at),
      revoked_at: row.revoked_at ? String(row.revoked_at) : null,
      retention_days: Number(row.retention_days ?? 180),
    };
  }

  grantAnalytics(input: {
    project_id: string;
    platform: string;
    account_id?: string | null | undefined;
    granted_by?: string | undefined;
    retention_days?: number | undefined;
  }): DistributionAnalyticsGrant {
    const platform = input.platform.trim().toLowerCase();
    const now = new Date().toISOString();
    const id = makeId("dgrant");
    this.db
      .prepare(
        `INSERT INTO ah_analytics_grants (
          id, project_id, platform, account_id, scope, status, granted_by, granted_at, retention_days
        ) VALUES (?, ?, ?, ?, 'analytics_read', 'active', ?, ?, ?)`,
      )
      .run(
        id,
        input.project_id,
        platform,
        input.account_id ?? null,
        input.granted_by?.trim() || "local-user",
        now,
        Math.min(Math.max(input.retention_days ?? 180, 7), 730),
      );
    return this.mapGrantRow(
      this.db.prepare("SELECT * FROM ah_analytics_grants WHERE id = ?").get(id) as Record<
        string,
        unknown
      >,
    );
  }

  revokeAnalyticsGrant(grantId: string): boolean {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        "UPDATE ah_analytics_grants SET status = 'revoked', revoked_at = ? WHERE id = ? AND status = 'active'",
      )
      .run(now, grantId);
    return Number(res.changes) > 0;
  }

  listAnalyticsGrants(projectId?: string): DistributionAnalyticsGrant[] {
    const rows = (
      projectId
        ? this.db
            .prepare(
              "SELECT * FROM ah_analytics_grants WHERE project_id = ? ORDER BY granted_at DESC",
            )
            .all(projectId)
        : this.db.prepare("SELECT * FROM ah_analytics_grants ORDER BY granted_at DESC").all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapGrantRow(r));
  }

  hasActiveAnalyticsGrant(projectId: string, platform: string): boolean {
    const row = this.db
      .prepare(
        "SELECT id FROM ah_analytics_grants WHERE project_id = ? AND platform = ? AND status = 'active' LIMIT 1",
      )
      .get(projectId, platform.toLowerCase()) as { id?: string } | undefined;
    return Boolean(row?.id);
  }

  private mapMetricRow(row: Record<string, unknown>): DistributionMetricSnapshot {
    return {
      id: String(row.id),
      project_id: String(row.project_id),
      platform: String(row.platform),
      account_id: row.account_id ? String(row.account_id) : null,
      external_post_id: String(row.external_post_id),
      post_url: row.post_url ? String(row.post_url) : null,
      title: row.title ? String(row.title) : null,
      metric_scope: row.metric_scope === "account" ? "account" : "work",
      metric_date: String(row.metric_date),
      window_type: row.window_type === "daily_delta" ? "daily_delta" : "cumulative",
      // STRICT null vs 0 preservation!
      views: row.views === null || row.views === undefined ? null : Number(row.views),
      likes: row.likes === null || row.likes === undefined ? null : Number(row.likes),
      comments: row.comments === null || row.comments === undefined ? null : Number(row.comments),
      shares: row.shares === null || row.shares === undefined ? null : Number(row.shares),
      followers:
        row.followers === null || row.followers === undefined ? null : Number(row.followers),
      source: String(row.source || "manual"),
      collected_at: String(row.collected_at),
      is_stale: Boolean(row.is_stale),
      error_message: row.error_message ? String(row.error_message) : null,
    };
  }

  recordMetricSnapshot(input: {
    project_id: string;
    platform: string;
    account_id?: string | null | undefined;
    external_post_id: string;
    post_url?: string | null | undefined;
    title?: string | null | undefined;
    metric_scope?: "work" | "account" | undefined;
    metric_date: string;
    window_type?: "daily_delta" | "cumulative" | undefined;
    views?: number | null | undefined;
    likes?: number | null | undefined;
    comments?: number | null | undefined;
    shares?: number | null | undefined;
    followers?: number | null | undefined;
    source?: string | undefined;
    collection_failed?: boolean | undefined;
    error_message?: string | null | undefined;
  }): DistributionMetricSnapshot {
    const platform = input.platform.trim().toLowerCase();
    const flags = this.getFlags();
    if (!flags[platform as DistributionPlatform]?.analytics) {
      throw new Error(`Analytics flag is disabled for "${platform}".`);
    }
    if (!this.hasActiveAnalyticsGrant(input.project_id, platform)) {
      throw new Error(
        `No active analytics_read grant for project "${input.project_id}" on platform "${platform}".`,
      );
    }
    const metricScope = input.metric_scope ?? "work";
    const windowType = input.window_type ?? "cumulative";
    const accountId = input.account_id ?? null;
    const now = new Date().toISOString();

    const existing = this.db
      .prepare(
        `SELECT * FROM ah_metric_snapshots
         WHERE project_id = ? AND platform = ? AND COALESCE(account_id, '') = COALESCE(?, '')
           AND external_post_id = ? AND metric_date = ? AND window_type = ? AND metric_scope = ?
         LIMIT 1`,
      )
      .get(
        input.project_id,
        platform,
        accountId ?? "",
        input.external_post_id,
        input.metric_date,
        windowType,
        metricScope,
      ) as Record<string, unknown> | undefined;

    if (input.collection_failed) {
      if (existing) {
        // Keep last successful values and mark stale!
        this.db
          .prepare("UPDATE ah_metric_snapshots SET is_stale = 1, error_message = ? WHERE id = ?")
          .run(
            input.error_message ?? "Collection failed; showing last known values.",
            String(existing.id),
          );
        return this.mapMetricRow(
          this.db
            .prepare("SELECT * FROM ah_metric_snapshots WHERE id = ?")
            .get(String(existing.id)) as Record<string, unknown>,
        );
      }
      const id = makeId("dmet");
      this.db
        .prepare(
          `INSERT INTO ah_metric_snapshots (
            id, project_id, platform, account_id, external_post_id, post_url, title,
            metric_scope, metric_date, window_type, views, likes, comments, shares, followers,
            source, collected_at, is_stale, error_message
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, 1, ?)`,
        )
        .run(
          id,
          input.project_id,
          platform,
          accountId,
          input.external_post_id,
          input.post_url ?? null,
          input.title ?? null,
          metricScope,
          input.metric_date,
          windowType,
          input.source ?? "collector",
          now,
          input.error_message ?? "Collection failed",
        );
      return this.mapMetricRow(
        this.db.prepare("SELECT * FROM ah_metric_snapshots WHERE id = ?").get(id) as Record<
          string,
          unknown
        >,
      );
    }

    const toNullableNum = (v: number | null | undefined) =>
      v === undefined || v === null || !Number.isFinite(v) ? null : v;

    if (existing) {
      this.db
        .prepare(
          `UPDATE ah_metric_snapshots
           SET post_url = COALESCE(?, post_url), title = COALESCE(?, title),
               views = ?, likes = ?, comments = ?, shares = ?, followers = ?,
               source = ?, collected_at = ?, is_stale = 0, error_message = NULL
           WHERE id = ?`,
        )
        .run(
          input.post_url ?? null,
          input.title ?? null,
          toNullableNum(input.views),
          toNullableNum(input.likes),
          toNullableNum(input.comments),
          toNullableNum(input.shares),
          toNullableNum(input.followers),
          input.source ?? "collector",
          now,
          String(existing.id),
        );
      return this.mapMetricRow(
        this.db
          .prepare("SELECT * FROM ah_metric_snapshots WHERE id = ?")
          .get(String(existing.id)) as Record<string, unknown>,
      );
    }

    const id = makeId("dmet");
    this.db
      .prepare(
        `INSERT INTO ah_metric_snapshots (
          id, project_id, platform, account_id, external_post_id, post_url, title,
          metric_scope, metric_date, window_type, views, likes, comments, shares, followers,
          source, collected_at, is_stale, error_message
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
      )
      .run(
        id,
        input.project_id,
        platform,
        accountId,
        input.external_post_id,
        input.post_url ?? null,
        input.title ?? null,
        metricScope,
        input.metric_date,
        windowType,
        toNullableNum(input.views),
        toNullableNum(input.likes),
        toNullableNum(input.comments),
        toNullableNum(input.shares),
        toNullableNum(input.followers),
        input.source ?? "collector",
        now,
      );
    return this.mapMetricRow(
      this.db.prepare("SELECT * FROM ah_metric_snapshots WHERE id = ?").get(id) as Record<
        string,
        unknown
      >,
    );
  }

  queryMetrics(filter: {
    project_id: string;
    platform?: string | undefined;
    account_id?: string | undefined;
    window_type?: "daily_delta" | "cumulative" | undefined;
    metric_scope?: "work" | "account" | undefined;
    since_date?: string | undefined;
    limit?: number | undefined;
  }): DistributionMetricSnapshot[] {
    const clauses = ["project_id = ?"];
    const params: Array<string | number> = [filter.project_id];
    if (filter.platform) {
      clauses.push("platform = ?");
      params.push(filter.platform.toLowerCase());
    }
    if (filter.account_id) {
      clauses.push("account_id = ?");
      params.push(filter.account_id);
    }
    if (filter.window_type) {
      clauses.push("window_type = ?");
      params.push(filter.window_type);
    }
    if (filter.metric_scope) {
      clauses.push("metric_scope = ?");
      params.push(filter.metric_scope);
    }
    if (filter.since_date) {
      clauses.push("metric_date >= ?");
      params.push(filter.since_date);
    }
    const limit = Math.min(Math.max(filter.limit ?? 200, 1), 1000);
    const rows = this.db
      .prepare(
        `SELECT * FROM ah_metric_snapshots WHERE ${clauses.join(" AND ")} ORDER BY metric_date DESC, COALESCE(views, -1) DESC LIMIT ?`,
      )
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapMetricRow(r));
  }

  generateOperationsDigest(projectId: string, periodDays = 7): DistributionOperationsDigest {
    const days = Math.min(Math.max(Math.floor(periodDays), 1), 90);
    const sinceDate = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const rows = this.queryMetrics({ project_id: projectId, since_date: sinceDate, limit: 1000 });

    const groups = new Map<string, DistributionMetricSnapshot[]>();
    for (const r of rows) {
      const key = `${r.platform}|${r.metric_scope}|${r.window_type}`;
      const arr = groups.get(key) ?? [];
      arr.push(r);
      groups.set(key, arr);
    }

    const sumNullable = (vals: Array<number | null>): number | null => {
      const nums = vals.filter((v): v is number => v !== null);
      return nums.length === 0 ? null : nums.reduce((a, b) => a + b, 0);
    };

    const byPlatform = [...groups.entries()].map(([key, items]) => {
      const [platform, metricScope, windowType] = key.split("|") as [
        string,
        "work" | "account",
        "daily_delta" | "cumulative",
      ];
      const sortedDates = items.map((i) => i.collected_at).sort();
      return {
        platform,
        metric_scope: metricScope,
        window_type: windowType,
        sample_count: items.length,
        views_total: sumNullable(items.map((i) => i.views)),
        likes_total: sumNullable(items.map((i) => i.likes)),
        comments_total: sumNullable(items.map((i) => i.comments)),
        shares_total: sumNullable(items.map((i) => i.shares)),
        stale_count: items.filter((i) => i.is_stale).length,
        last_collected_at: sortedDates.at(-1) ?? null,
        low_sample_caveat:
          items.length < 3
            ? `样本量偏少（仅 ${items.length} 条），暂不宜得出强结论，建议继续积累至至少 3 条同类样本。`
            : null,
      };
    });

    const topWorks = rows
      .filter((r) => r.metric_scope === "work")
      .sort((a, b) => (b.views ?? -1) - (a.views ?? -1))
      .slice(0, 10);

    const recommendations = topWorks.slice(0, 3).map((w) => ({
      basis_platform: w.platform,
      basis_post_id: w.external_post_id,
      basis_post_url: w.post_url,
      basis_metrics: `播放 ${w.views ?? "-"} / 点赞 ${w.likes ?? "-"} / 评论 ${w.comments ?? "-"}`,
      suggestion: `围绕表现较好的作品「${w.title ?? w.external_post_id}」拆解同类痛点选题，仅微调开头钩子或画幅做对照测试。`,
      caveat:
        rows.filter((r) => r.platform === w.platform && r.metric_scope === "work").length < 3
          ? "当前平台样本不足 3 条，此建议仅供参考，不会自动创建发布任务。"
          : null,
    }));

    return {
      project_id: projectId,
      period_days: days,
      generated_at: new Date().toISOString(),
      by_platform: byPlatform,
      top_works: topWorks,
      recommendations,
      auto_creates_publish_tasks: false,
    };
  }

  getDashboardSummary(projectId: string): DistributionDashboardSummary {
    const plans = this.listPlans({ project_id: projectId, limit: 50 });
    const allTargets = plans.flatMap((p) => p.targets);
    return {
      project_id: projectId,
      generated_at: new Date().toISOString(),
      flags: this.getFlags(),
      executors: this.listExecutors(),
      plans_summary: {
        total: plans.length,
        active: plans.filter((p) => p.status === "running" || p.status === "pending_auth").length,
        partial_completed: plans.filter((p) => p.status === "partial_completed").length,
        completed: plans.filter((p) => p.status === "completed").length,
        unknown_targets: allTargets.filter(
          (t) => t.unknown_result_flag || t.status === "unknown_result",
        ).length,
        missed_schedule_targets: allTargets.filter((t) => t.status === "expired_missed_schedule")
          .length,
      },
      recent_plans: plans.slice(0, 20),
      accounts: this.listAccounts({ project_id: projectId }),
      grants: this.listAnalyticsGrants(projectId),
    };
  }

  recordEvent(input: {
    plan_id?: string | null | undefined;
    target_id?: string | null | undefined;
    actor: string;
    event_type: string;
    state_from?: string | null | undefined;
    state_to?: string | null | undefined;
    message?: string | null | undefined;
    meta_json?: Record<string, unknown> | null | undefined;
  }): void {
    this.db
      .prepare(
        `INSERT INTO ah_distribution_events (
          id, plan_id, target_id, actor, event_type, state_from, state_to, message, meta_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        makeId("devt"),
        input.plan_id ?? null,
        input.target_id ?? null,
        input.actor,
        input.event_type,
        input.state_from ?? null,
        input.state_to ?? null,
        input.message ? input.message.slice(0, 500) : null,
        input.meta_json ? JSON.stringify(sanitizeEvidence(input.meta_json)) : null,
        new Date().toISOString(),
      );
  }

  listEvents(filter: {
    plan_id?: string;
    target_id?: string;
    limit?: number;
  }): DistributionEvent[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.plan_id) {
      clauses.push("plan_id = ?");
      params.push(filter.plan_id);
    }
    if (filter.target_id) {
      clauses.push("target_id = ?");
      params.push(filter.target_id);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
    const rows = this.db
      .prepare(`SELECT * FROM ah_distribution_events ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      plan_id: r.plan_id ? String(r.plan_id) : null,
      target_id: r.target_id ? String(r.target_id) : null,
      actor: String(r.actor),
      event_type: String(r.event_type),
      state_from: r.state_from ? String(r.state_from) : null,
      state_to: r.state_to ? String(r.state_to) : null,
      message: r.message ? String(r.message) : null,
      meta_json: r.meta_json ? parseJsonObject(r.meta_json) : null,
      created_at: String(r.created_at),
    }));
  }

  listAttempts(targetId: string): DistributionAttempt[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM ah_distribution_attempts WHERE target_id = ? ORDER BY attempt_no DESC",
      )
      .all(targetId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      target_id: String(r.target_id),
      attempt_no: Number(r.attempt_no),
      executor_id: String(r.executor_id),
      started_at: String(r.started_at),
      finished_at: r.finished_at ? String(r.finished_at) : null,
      outcome: r.outcome ? String(r.outcome) : null,
      error_code: r.error_code ? String(r.error_code) : null,
      evidence_json: r.evidence_json ? parseJsonObject(r.evidence_json) : null,
    }));
  }
}
