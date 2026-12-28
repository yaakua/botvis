// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeZlib from "node:zlib";
import type {
  BusinessDatabaseBackupRecord,
  BusinessDatabaseDriver,
  BusinessDatabaseSchemaRecord,
  BusinessDatabaseStatus,
  DdlSafetyAuditBlockedItem,
  DdlSafetyAuditResult,
} from "@botvis/contracts";
import type { BotvisProjectionsStore, SecretVaultService } from "@botvis/execution";
import { NotFoundError, ValidationError } from "./errors.ts";

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;

export interface BusinessDatabaseServiceOptions {
  readonly store: BotvisProjectionsStore;
  readonly vault: SecretVaultService;
  readonly dataDir: string;
  readonly backupsDir: string;
  readonly postgresAdminUrl?: string | undefined;
  readonly retentionCount?: number | undefined;
  readonly autoBackupEnabled?: boolean | undefined;
  readonly autoBackupIntervalHours?: number | undefined;
  readonly now?: (() => Date) | undefined;
  readonly execFileSync?: typeof NodeChildProcess.execFileSync | undefined;
}

export interface ProvisionSchemaInput {
  readonly slug: string;
  readonly appId?: string | null | undefined;
  readonly botId?: string | null | undefined;
}

export interface ProvisionSchemaResult {
  readonly record: BusinessDatabaseSchemaRecord;
  readonly ddlStatements: ReadonlyArray<string>;
  readonly secretKey: string;
  readonly databaseUrl: string;
  readonly localSchemaDbPath: string | null;
}

export interface RestoreBackupResult {
  readonly backup: BusinessDatabaseBackupRecord;
  readonly restoredSchema: string | null;
  readonly restoredRows: number;
  readonly driver: BusinessDatabaseDriver;
}

export function normalizeAppSlug(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (!normalized || normalized.length < 2 || !SLUG_RE.test(normalized)) {
    throw new ValidationError(
      `Invalid system slug "${raw}". Use 2-40 lowercase alphanumeric characters or hyphens.`,
    );
  }
  return normalized;
}

export function toSqlIdentifierSlug(slug: string): string {
  const clean = normalizeAppSlug(slug).replace(/-/g, "_");
  if (!/^[a-z0-9_]{2,40}$/.test(clean)) {
    throw new ValidationError(`Invalid SQL identifier derived from slug "${slug}"`);
  }
  return clean;
}

export function sandboxSchemaPrefix(): string {
  if (process.env.BOTVIS_SANDBOX_MODE !== "1") return "";
  const profile = process.env.BOTVIS_SANDBOX_PROFILE_ID?.trim() || "default";
  const rawProfile =
    process.env.BOTVIS_SANDBOX_SCHEMA_ID?.trim() ||
    (process.env.BOTVIS_SANDBOX_ENV_MODE === "fresh" ? profile.split("-").at(-1)! : profile);
  const sanitized = rawProfile
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 16)
    .replace(/_+$/g, "");
  return `sbx_${sanitized || "default"}_`;
}

export function assertSandboxSafeSchemaName(schemaName: string): void {
  if (process.env.BOTVIS_SANDBOX_MODE === "1" && !schemaName.startsWith("sbx_")) {
    throw new ValidationError(
      `Sandbox safety violation: refusing to execute PostgreSQL DDL on non-sandbox schema "${schemaName}" (must start with "sbx_")`,
    );
  }
}

function fitSandboxSlugIdentifier(prefix: string, slugId: string): string {
  if (!prefix) return slugId;
  // PostgreSQL identifiers are capped at 63 bytes; role name adds "role_" (5) + prefix + "app_" (4).
  const maxSlugLen = Math.max(8, 63 - 5 - prefix.length - 4);
  if (slugId.length <= maxSlugLen) return slugId;
  const hash = NodeCrypto.createHash("sha256").update(slugId).digest("hex").slice(0, 6);
  return `${slugId.slice(0, maxSlugLen - 7)}_${hash}`;
}

export function schemaNameForSlug(slug: string): string {
  const prefix = sandboxSchemaPrefix();
  return `${prefix}app_${fitSandboxSlugIdentifier(prefix, toSqlIdentifierSlug(slug))}`;
}

export function roleNameForSlug(slug: string): string {
  const prefix = sandboxSchemaPrefix();
  return `role_${prefix}app_${fitSandboxSlugIdentifier(prefix, toSqlIdentifierSlug(slug))}`;
}

export function secretKeyForAppDatabase(slug: string): string {
  return `botvis/apps/${normalizeAppSlug(slug)}/database-url`;
}

function escapeSqlLiteral(value: string): string {
  return value.replaceAll("'", "''");
}

function stripSqlCommentsAndStrings(sql: string): string {
  return sql
    .replace(/--[^\r\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:''|[^'])*'/g, "''");
}

/**
 * DDL safety audit for migrations (Phase 3 Data Iron Rule).
 * Automatically intercepts undeclared destructive DDL (DROP TABLE, DROP SCHEMA, TRUNCATE,
 * ALTER TABLE ... DROP COLUMN) unless explicitly permitted via `-- botvis:allow-destructive-ddl`
 * or `allowDestructiveDdl: true`.
 */
export function auditMigrationSqlSafety(
  migrations: ReadonlyArray<{ readonly fileName: string; readonly sql: string }>,
  options?: { readonly allowDestructiveDdl?: boolean | undefined },
): DdlSafetyAuditResult {
  if (options?.allowDestructiveDdl) {
    return { safe: true, blockedStatements: [] };
  }
  const blockedStatements: DdlSafetyAuditBlockedItem[] = [];
  const destructiveRules: ReadonlyArray<{ readonly regex: RegExp; readonly reason: string }> = [
    {
      regex: /\bDROP\s+TABLE\b/i,
      reason: "Destructive DROP TABLE detected without explicit destructive DDL approval",
    },
    {
      regex: /\bDROP\s+SCHEMA\b/i,
      reason: "Destructive DROP SCHEMA detected without explicit destructive DDL approval",
    },
    {
      regex: /\bTRUNCATE\s+(?:TABLE\s+)?[a-zA-Z0-9_."`]+/i,
      reason: "Destructive TRUNCATE detected without explicit destructive DDL approval",
    },
    {
      regex: /\bALTER\s+TABLE\b[\s\S]*?\bDROP\s+COLUMN\b/i,
      reason: "Destructive ALTER TABLE ... DROP COLUMN detected without explicit approval",
    },
  ];

  for (const mig of migrations) {
    if (/--\s*botvis:allow-destructive-ddl\b/i.test(mig.sql)) {
      continue;
    }
    const sanitized = stripSqlCommentsAndStrings(mig.sql);
    const statements = sanitized
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    for (const stmt of statements) {
      for (const rule of destructiveRules) {
        if (rule.regex.test(stmt)) {
          blockedStatements.push({
            file: mig.fileName,
            statement: stmt.slice(0, 240),
            reason: rule.reason,
          });
          break;
        }
      }
    }
  }

  return {
    safe: blockedStatements.length === 0,
    blockedStatements,
  };
}

/** Generates PostgreSQL Multi-Schema isolation DDL with least-privilege role and search_path. */
export function buildProvisionSchemaSql(input: {
  readonly schemaName: string;
  readonly roleName: string;
  readonly password: string;
  readonly databaseName: string;
}): ReadonlyArray<string> {
  const schema = input.schemaName;
  const role = input.roleName;
  const dbName = input.databaseName.replace(/[^a-zA-Z0-9_]/g, "");
  if (!/^(?:sbx_[a-z0-9_]{1,16}_)?app_[a-z0-9_]{2,40}$/.test(schema)) {
    throw new ValidationError(`Unsafe schema identifier "${schema}"`);
  }
  assertSandboxSafeSchemaName(schema);
  if (!/^role_(?:sbx_[a-z0-9_]{1,16}_)?app_[a-z0-9_]{2,40}$/.test(role)) {
    throw new ValidationError(`Unsafe role identifier "${role}"`);
  }
  if (!dbName) {
    throw new ValidationError("Database name is required for Multi-Schema DDL");
  }
  const safePass = escapeSqlLiteral(input.password);
  return [
    `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN CREATE ROLE ${role} LOGIN PASSWORD '${safePass}'; ELSE ALTER ROLE ${role} WITH LOGIN PASSWORD '${safePass}'; END IF; END $$;`,
    `CREATE SCHEMA IF NOT EXISTS ${schema} AUTHORIZATION ${role};`,
    `REVOKE ALL ON SCHEMA public FROM ${role};`,
    `REVOKE ALL ON DATABASE ${dbName} FROM ${role};`,
    `GRANT CONNECT ON DATABASE ${dbName} TO ${role};`,
    `GRANT USAGE, CREATE ON SCHEMA ${schema} TO ${role};`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role};`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT USAGE, SELECT ON SEQUENCES TO ${role};`,
    `ALTER ROLE ${role} SET search_path TO ${schema};`,
  ];
}

function whichBinary(name: string, execSync: typeof NodeChildProcess.execFileSync): string | null {
  try {
    const out = execSync("which", [name], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const resolved = out.trim().split(/\r?\n/)[0]?.trim() ?? "";
    return resolved || null;
  } catch {
    return null;
  }
}

function buildPostgresUrls(input: {
  readonly adminUrl: string;
  readonly roleName: string;
  readonly password: string;
  readonly schemaName: string;
}): { readonly databaseUrl: string; readonly previewUrl: string; readonly databaseName: string } {
  const parsed = new URL(input.adminUrl);
  const databaseName = parsed.pathname.replace(/^\/+/, "") || "botvis_business";
  const host = parsed.hostname || "127.0.0.1";
  const port = parsed.port || "5432";
  const optionsParam = encodeURIComponent(`-c search_path=${input.schemaName}`);
  const databaseUrl = `postgres://${encodeURIComponent(input.roleName)}:${encodeURIComponent(input.password)}@${host}:${port}/${databaseName}?options=${optionsParam}`;
  const previewUrl = `postgres://${input.roleName}:***@${host}:${port}/${databaseName}?options=${optionsParam}`;
  return { databaseUrl, previewUrl, databaseName };
}

export class BusinessDatabaseService {
  private readonly store: BotvisProjectionsStore;
  private readonly vault: SecretVaultService;
  readonly localSchemasDir: string;
  readonly backupsDir: string;
  private readonly now: () => Date;
  private readonly execSync: typeof NodeChildProcess.execFileSync;
  private readonly postgresAdminUrl: string | null;
  private retentionCount: number;
  private autoBackupEnabled: boolean;
  private autoBackupIntervalHours: number;
  private lastBackupAt: string | null = null;
  private backupTimer: ReturnType<typeof setInterval> | null = null;
  private postgresBinary: string | null;
  private pgDumpBinary: string | null;
  private postgresAvailable: boolean;

  constructor(options: BusinessDatabaseServiceOptions) {
    this.store = options.store;
    this.vault = options.vault;
    this.localSchemasDir = NodePath.join(options.dataDir, "state", "business-db");
    this.backupsDir = NodePath.resolve(options.backupsDir);
    this.now = options.now ?? (() => new Date());
    this.execSync = options.execFileSync ?? NodeChildProcess.execFileSync;
    this.postgresAdminUrl =
      options.postgresAdminUrl?.trim() || process.env.BOTVIS_BUSINESS_DB_URL?.trim() || null;
    this.retentionCount = Math.max(1, options.retentionCount ?? 14);
    this.autoBackupEnabled = options.autoBackupEnabled ?? true;
    this.autoBackupIntervalHours = Math.max(1, options.autoBackupIntervalHours ?? 24);

    NodeFS.mkdirSync(this.localSchemasDir, { recursive: true });
    NodeFS.mkdirSync(this.backupsDir, { recursive: true });

    this.postgresBinary = whichBinary("psql", this.execSync);
    this.pgDumpBinary = whichBinary("pg_dump", this.execSync);
    this.postgresAvailable = Boolean(this.postgresAdminUrl && this.postgresBinary);
    if (this.postgresAvailable && this.postgresAdminUrl && this.postgresBinary) {
      try {
        this.execSync(this.postgresBinary, [this.postgresAdminUrl, "-c", "SELECT 1;"], {
          encoding: "utf8",
          timeout: 3000,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch {
        this.postgresAvailable = false;
      }
    }

    const recent = this.store.osPlatform.listBusinessDbBackups({ limit: 1 });
    this.lastBackupAt = recent[0]?.createdAt ?? null;
  }

  getDriver(): BusinessDatabaseDriver {
    return this.postgresAvailable ? "postgresql" : "local_isolated";
  }

  getLocalSchemaDbPath(slug: string): string {
    return NodePath.join(this.localSchemasDir, `${schemaNameForSlug(slug)}.sqlite`);
  }

  private ensureLocalSchemaDb(
    slug: string,
    schemaName: string,
    ddlStatements: ReadonlyArray<string>,
  ): string {
    const dbPath = this.getLocalSchemaDbPath(slug);
    NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
    const db = new NodeSqlite.DatabaseSync(dbPath);
    try {
      db.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS _botvis_schema_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS records (
          id TEXT PRIMARY KEY,
          collection TEXT NOT NULL DEFAULT 'default',
          title TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          amount REAL,
          payload_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_records_collection_updated ON records(collection, updated_at DESC);
      `);
      db.prepare(
        "INSERT OR REPLACE INTO _botvis_schema_meta (key, value) VALUES ('schema_name', ?)",
      ).run(schemaName);
      db.prepare(
        "INSERT OR REPLACE INTO _botvis_schema_meta (key, value) VALUES ('driver', 'local_isolated')",
      ).run();
    } finally {
      db.close();
    }
    const ddlPath = NodePath.join(this.localSchemasDir, `${schemaName}.ddl.sql`);
    NodeFS.writeFileSync(ddlPath, `${ddlStatements.join("\n")}\n`, "utf8");
    return dbPath;
  }

  provisionSchema(input: ProvisionSchemaInput): ProvisionSchemaResult {
    const slug = normalizeAppSlug(input.slug);
    const schemaName = schemaNameForSlug(slug);
    const roleName = roleNameForSlug(slug);
    const secretKey = secretKeyForAppDatabase(slug);
    const password = NodeCrypto.randomBytes(18).toString("base64url");
    const driver = this.getDriver();

    let databaseUrl: string;
    let previewUrl: string;
    let ddlStatements: ReadonlyArray<string>;
    let localSchemaDbPath: string | null = null;

    if (driver === "postgresql" && this.postgresAdminUrl && this.postgresBinary) {
      assertSandboxSafeSchemaName(schemaName);
      const urls = buildPostgresUrls({
        adminUrl: this.postgresAdminUrl,
        roleName,
        password,
        schemaName,
      });
      ddlStatements = buildProvisionSchemaSql({
        schemaName,
        roleName,
        password,
        databaseName: urls.databaseName,
      });
      assertSandboxSafeSchemaName(schemaName);
      this.execSync(
        this.postgresBinary,
        [this.postgresAdminUrl, "-v", "ON_ERROR_STOP=1", "-c", ddlStatements.join(" ")],
        {
          encoding: "utf8",
          timeout: 15_000,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      databaseUrl = urls.databaseUrl;
      previewUrl = urls.previewUrl;
    } else {
      ddlStatements = buildProvisionSchemaSql({
        schemaName,
        roleName,
        password,
        databaseName: "botvis_business",
      });
      localSchemaDbPath = this.ensureLocalSchemaDb(slug, schemaName, ddlStatements);
      const encodedPath = encodeURIComponent(localSchemaDbPath);
      databaseUrl = `botvis-local-pg://${roleName}:${password}@localhost/${schemaName}?search_path=${schemaName}&sqlite_path=${encodedPath}`;
      previewUrl = `botvis-local-pg://${roleName}:***@localhost/${schemaName}?search_path=${schemaName}`;
    }

    this.vault.upsertSecret({
      key: secretKey,
      label: `Managed System DB (${schemaName})`,
      value: databaseUrl,
      kind: "other",
      scope: "global",
      botId: input.botId ?? null,
      actor: "business-db-service",
      overwrite: true,
    });

    const record = this.store.osPlatform.saveBusinessDbSchema({
      slug,
      schemaName,
      roleName,
      appId: input.appId ?? null,
      botId: input.botId ?? null,
      driver,
      secretKey,
      databaseUrlPreview: previewUrl,
      searchPath: schemaName,
    });

    return {
      record,
      ddlStatements,
      secretKey,
      databaseUrl,
      localSchemaDbPath,
    };
  }

  resolveSchemaDatabaseUrl(slug: string, botId?: string | null): string | null {
    const record = this.store.osPlatform.getBusinessDbSchema(normalizeAppSlug(slug));
    if (!record) return null;
    try {
      const resolved = this.vault.resolveSecretForRuntime({
        secretRef: record.secretKey,
        botId: botId ?? record.botId ?? undefined,
        actor: "managed-system-runtime",
      });
      return resolved.value;
    } catch {
      return null;
    }
  }

  /**
   * Executes numbered incremental SQL migrations (`001_*.sql`, `002_*.sql`, ...) in sorted order
   * with idempotent `_botvis_migrations` tracking and mandatory DDL safety audit.
   */
  applyMigrations(
    rawSlug: string,
    migrations: ReadonlyArray<{ readonly fileName: string; readonly sql: string }>,
    options?: { readonly allowDestructiveDdl?: boolean | undefined },
  ): {
    readonly applied: string[];
    readonly skipped: string[];
    readonly audit: DdlSafetyAuditResult;
  } {
    const slug = normalizeAppSlug(rawSlug);
    const schema = this.store.osPlatform.getBusinessDbSchema(slug);
    if (!schema) {
      throw new NotFoundError(`Business database schema for "${slug}" not found`);
    }

    const sorted = [...migrations].sort((a, b) => a.fileName.localeCompare(b.fileName));
    const audit = auditMigrationSqlSafety(sorted, options);
    if (!audit.safe) {
      const summary = audit.blockedStatements
        .map((item) => `[${item.file}] ${item.reason}: ${item.statement}`)
        .join("; ");
      throw new ValidationError(`Migration blocked by DDL safety audit: ${summary}`);
    }

    const applied: string[] = [];
    const skipped: string[] = [];
    const nowIso = this.now().toISOString();

    if (this.getDriver() === "postgresql" && this.postgresAdminUrl && this.postgresBinary) {
      assertSandboxSafeSchemaName(schema.schemaName);
      this.execSync(
        this.postgresBinary,
        [
          this.postgresAdminUrl,
          "-v",
          "ON_ERROR_STOP=1",
          "-c",
          `SET search_path TO ${schema.schemaName}; CREATE TABLE IF NOT EXISTS _botvis_migrations (file_name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());`,
        ],
        { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      const existingOut = this.execSync(
        this.postgresBinary,
        [
          this.postgresAdminUrl,
          "-t",
          "-A",
          "-c",
          `SET search_path TO ${schema.schemaName}; SELECT file_name FROM _botvis_migrations;`,
        ],
        { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      const alreadyApplied = new Set(
        existingOut
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      );
      for (const mig of sorted) {
        if (alreadyApplied.has(mig.fileName)) {
          skipped.push(mig.fileName);
          continue;
        }
        const safeName = escapeSqlLiteral(mig.fileName);
        const batchSql = `BEGIN;\nSET search_path TO ${schema.schemaName};\n${mig.sql}\nINSERT INTO _botvis_migrations (file_name) VALUES ('${safeName}');\nCOMMIT;\n`;
        this.execSync(this.postgresBinary, [this.postgresAdminUrl, "-v", "ON_ERROR_STOP=1"], {
          input: batchSql,
          encoding: "utf8",
          timeout: 30_000,
        });
        applied.push(mig.fileName);
      }
      return { applied, skipped, audit };
    }

    const dbPath = this.getLocalSchemaDbPath(slug);
    if (!NodeFS.existsSync(dbPath)) {
      this.ensureLocalSchemaDb(slug, schema.schemaName, []);
    }
    const db = new NodeSqlite.DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS _botvis_migrations (
          file_name TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
      `);
      const existingRows = db.prepare("SELECT file_name FROM _botvis_migrations").all() as Array<{
        file_name: string;
      }>;
      const alreadyApplied = new Set(existingRows.map((r) => String(r.file_name)));

      for (const mig of sorted) {
        if (alreadyApplied.has(mig.fileName)) {
          skipped.push(mig.fileName);
          continue;
        }
        // Normalize minor PostgreSQL syntax constructs for local isolated SQLite execution
        const sqliteFriendlySql = mig.sql
          .replace(/\bTIMESTAMPTZ\b/gi, "TEXT")
          .replace(/\bJSONB\b/gi, "TEXT")
          .replace(/\bDOUBLE\s+PRECISION\b/gi, "REAL")
          .replace(/::jsonb\b/gi, "")
          .replace(/\bNOW\(\)/gi, "CURRENT_TIMESTAMP");
        db.exec("BEGIN IMMEDIATE");
        try {
          if (sqliteFriendlySql.trim()) {
            db.exec(sqliteFriendlySql);
          }
          db.prepare("INSERT INTO _botvis_migrations (file_name, applied_at) VALUES (?, ?)").run(
            mig.fileName,
            nowIso,
          );
          db.exec("COMMIT");
          applied.push(mig.fileName);
        } catch (err) {
          db.exec("ROLLBACK");
          throw new ValidationError(
            `Migration "${mig.fileName}" failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } finally {
      db.close();
    }

    return { applied, skipped, audit };
  }

  /**
   * Produces a portable PostgreSQL-compatible SQL dump of a single system's schema + data
   * for zero-lock-in standalone deployment (P3-4).
   */
  exportSchemaSqlDump(rawSlug: string): string {
    const slug = normalizeAppSlug(rawSlug);
    const schema = this.store.osPlatform.getBusinessDbSchema(slug);
    if (!schema) {
      throw new NotFoundError(`Business database schema for "${slug}" not found`);
    }

    if (this.getDriver() === "postgresql" && this.postgresAdminUrl && this.pgDumpBinary) {
      assertSandboxSafeSchemaName(schema.schemaName);
      return this.execSync(
        this.pgDumpBinary,
        [this.postgresAdminUrl, "-n", schema.schemaName, "--no-owner", "--no-privileges"],
        { encoding: "utf8", timeout: 60_000, maxBuffer: 64 * 1024 * 1024 },
      );
    }

    const payload = this.exportLocalSchemaPayload(slug, schema.schemaName);
    const tables =
      payload.tables && typeof payload.tables === "object" && !Array.isArray(payload.tables)
        ? (payload.tables as Record<string, Array<Record<string, unknown>>>)
        : {};
    const lines: string[] = [
      `-- Botvis Standalone Schema SQL Dump`,
      `-- System slug: ${slug}`,
      `-- Schema: ${schema.schemaName}`,
      `-- Exported at: ${this.now().toISOString()}`,
      ``,
      `CREATE SCHEMA IF NOT EXISTS ${schema.schemaName};`,
      `SET search_path TO ${schema.schemaName}, public;`,
      ``,
      `CREATE TABLE IF NOT EXISTS records (`,
      `  id TEXT PRIMARY KEY,`,
      `  collection TEXT NOT NULL DEFAULT 'default',`,
      `  title TEXT NOT NULL,`,
      `  status TEXT NOT NULL DEFAULT 'active',`,
      `  amount DOUBLE PRECISION,`,
      `  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,`,
      `  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),`,
      `  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
      `);`,
      `CREATE INDEX IF NOT EXISTS idx_records_collection_updated ON records(collection, updated_at DESC);`,
      ``,
    ];

    const sqlVal = (v: unknown): string => {
      if (v === null || v === undefined) return "NULL";
      if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
      if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
      return `'${escapeSqlLiteral(String(v))}'`;
    };

    const records = Array.isArray(tables.records) ? tables.records : [];
    for (const rec of records) {
      lines.push(
        `INSERT INTO records (id, collection, title, status, amount, payload_json, created_at, updated_at) VALUES (${sqlVal(rec.id)}, ${sqlVal(rec.collection ?? "default")}, ${sqlVal(rec.title ?? "")}, ${sqlVal(rec.status ?? "active")}, ${sqlVal(rec.amount)}, ${sqlVal(typeof rec.payload_json === "string" ? rec.payload_json : JSON.stringify(rec.payload_json ?? {}))}::jsonb, ${sqlVal(rec.created_at ?? this.now().toISOString())}, ${sqlVal(rec.updated_at ?? this.now().toISOString())}) ON CONFLICT (id) DO NOTHING;`,
      );
    }

    // Export any extra custom tables created by migrations
    const dbPath = this.getLocalSchemaDbPath(slug);
    if (NodeFS.existsSync(dbPath)) {
      const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
      try {
        const extraTables = db
          .prepare(
            "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('_botvis_schema_meta', '_botvis_migrations', 'records') ORDER BY name ASC",
          )
          .all() as Array<{ name: string; sql: string | null }>;
        for (const tbl of extraTables) {
          if (!/^[a-zA-Z0-9_]+$/.test(tbl.name)) continue;
          if (tbl.sql) {
            lines.push(
              "",
              `${tbl.sql.replace(/^CREATE TABLE\s+/i, "CREATE TABLE IF NOT EXISTS ")};`,
            );
          }
          const rows = tables[tbl.name] ?? [];
          for (const row of rows) {
            const cols = Object.keys(row).filter((c) => /^[a-zA-Z0-9_]+$/.test(c));
            if (cols.length === 0) continue;
            const vals = cols.map((c) => sqlVal(row[c]));
            lines.push(
              `INSERT INTO ${tbl.name} (${cols.join(", ")}) VALUES (${vals.join(", ")}) ON CONFLICT DO NOTHING;`,
            );
          }
        }
      } finally {
        db.close();
      }
    }

    lines.push("");
    return lines.join("\n");
  }

  private exportLocalSchemaPayload(slug: string, schemaName: string): Record<string, unknown> {
    const dbPath = this.getLocalSchemaDbPath(slug);
    if (!NodeFS.existsSync(dbPath)) {
      return { schemaName, slug, tables: { records: [] } };
    }
    const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    try {
      const tableRows = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC",
        )
        .all() as Array<{ name: string }>;
      const tables: Record<string, unknown[]> = {};
      for (const tbl of tableRows) {
        if (!/^[a-zA-Z0-9_]+$/.test(tbl.name)) continue;
        tables[tbl.name] = db.prepare(`SELECT * FROM "${tbl.name}"`).all() as unknown[];
      }
      return {
        schemaName,
        slug,
        exportedAt: this.now().toISOString(),
        tables,
      };
    } finally {
      db.close();
    }
  }

  private restoreLocalSchemaPayload(slug: string, payload: Record<string, unknown>): number {
    const schemaName = schemaNameForSlug(slug);
    const dbPath = this.getLocalSchemaDbPath(slug);
    if (!NodeFS.existsSync(dbPath)) {
      this.ensureLocalSchemaDb(slug, schemaName, []);
    }
    const tables =
      payload.tables && typeof payload.tables === "object" && !Array.isArray(payload.tables)
        ? (payload.tables as Record<string, unknown[]>)
        : {};
    const rows = Array.isArray(tables.records) ? tables.records : [];
    const db = new NodeSqlite.DatabaseSync(dbPath);
    try {
      db.exec("BEGIN IMMEDIATE");
      db.exec("DELETE FROM records");
      const stmt = db.prepare(
        `INSERT INTO records (id, collection, title, status, amount, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      let restored = 0;
      for (const item of rows) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        stmt.run(
          String(rec.id ?? NodeCrypto.randomUUID()),
          String(rec.collection ?? "default"),
          String(rec.title ?? ""),
          String(rec.status ?? "active"),
          rec.amount !== null && rec.amount !== undefined ? Number(rec.amount) : null,
          typeof rec.payload_json === "string"
            ? rec.payload_json
            : JSON.stringify(rec.payload_json ?? {}),
          String(rec.created_at ?? this.now().toISOString()),
          String(rec.updated_at ?? this.now().toISOString()),
        );
        restored += 1;
      }
      db.exec("COMMIT");
      return restored;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    } finally {
      db.close();
    }
  }

  private pruneOldBackups(scope: "schema" | "full", slug?: string | null): void {
    const all = this.store.osPlatform.listBusinessDbBackups({
      scope,
      slug: slug ?? undefined,
      limit: 500,
    });
    if (all.length <= this.retentionCount) return;
    const toRemove = all.slice(this.retentionCount);
    for (const old of toRemove) {
      try {
        NodeFS.rmSync(old.filePath, { force: true });
      } catch {
        // Ignore already-deleted backup file.
      }
      this.store.osPlatform.deleteBusinessDbBackup(old.id);
    }
  }

  backupSchema(rawSlug: string): BusinessDatabaseBackupRecord {
    const slug = normalizeAppSlug(rawSlug);
    const schema = this.store.osPlatform.getBusinessDbSchema(slug);
    if (!schema) {
      throw new NotFoundError(`Business database schema for "${slug}" not found`);
    }
    const stamp = this.now().toISOString().replace(/[:.]/g, "-");
    const driver = this.getDriver();
    NodeFS.mkdirSync(this.backupsDir, { recursive: true });

    let fileName: string;
    let filePath: string;
    let compressedBuf: Buffer;

    if (driver === "postgresql" && this.postgresAdminUrl && this.pgDumpBinary) {
      assertSandboxSafeSchemaName(schema.schemaName);
      fileName = `${schema.schemaName}-${stamp}.sql.gz`;
      filePath = NodePath.join(this.backupsDir, fileName);
      const sqlOut = this.execSync(
        this.pgDumpBinary,
        [this.postgresAdminUrl, "-n", schema.schemaName, "--clean", "--if-exists"],
        { encoding: "utf8", timeout: 60_000, maxBuffer: 64 * 1024 * 1024 },
      );
      compressedBuf = NodeZlib.gzipSync(Buffer.from(sqlOut, "utf8"));
    } else {
      fileName = `${schema.schemaName}-${stamp}.json.gz`;
      filePath = NodePath.join(this.backupsDir, fileName);
      const snapshot = this.exportLocalSchemaPayload(slug, schema.schemaName);
      compressedBuf = NodeZlib.gzipSync(Buffer.from(JSON.stringify(snapshot, null, 2), "utf8"));
    }

    NodeFS.writeFileSync(filePath, compressedBuf);
    const record = this.store.osPlatform.saveBusinessDbBackup({
      scope: "schema",
      schemaName: schema.schemaName,
      slug,
      driver,
      filePath,
      fileName,
      byteSize: compressedBuf.byteLength,
      compressed: true,
      metadata: { retentionCount: this.retentionCount },
    });
    this.lastBackupAt = record.createdAt;
    this.pruneOldBackups("schema", slug);
    return record;
  }

  backupFull(): BusinessDatabaseBackupRecord {
    const stamp = this.now().toISOString().replace(/[:.]/g, "-");
    const driver = this.getDriver();
    NodeFS.mkdirSync(this.backupsDir, { recursive: true });

    let fileName: string;
    let filePath: string;
    let compressedBuf: Buffer;

    if (driver === "postgresql" && this.postgresAdminUrl && this.pgDumpBinary) {
      const prefix = sandboxSchemaPrefix();
      fileName = `full-business-db-${stamp}.sql.gz`;
      filePath = NodePath.join(this.backupsDir, fileName);
      const dumpArgs = prefix
        ? [this.postgresAdminUrl, "-n", `${prefix}*`, "--clean", "--if-exists"]
        : [this.postgresAdminUrl, "--clean", "--if-exists"];
      const sqlOut = this.execSync(this.pgDumpBinary, dumpArgs, {
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 128 * 1024 * 1024,
      });
      compressedBuf = NodeZlib.gzipSync(Buffer.from(sqlOut, "utf8"));
    } else {
      fileName = `full-business-db-${stamp}.json.gz`;
      filePath = NodePath.join(this.backupsDir, fileName);
      const schemas = this.store.osPlatform.listBusinessDbSchemas();
      const dump: Record<string, unknown> = {
        scope: "full",
        exportedAt: this.now().toISOString(),
        schemas: Object.fromEntries(
          schemas.map((s) => [s.slug, this.exportLocalSchemaPayload(s.slug, s.schemaName)]),
        ),
      };
      compressedBuf = NodeZlib.gzipSync(Buffer.from(JSON.stringify(dump, null, 2), "utf8"));
    }

    NodeFS.writeFileSync(filePath, compressedBuf);
    const record = this.store.osPlatform.saveBusinessDbBackup({
      scope: "full",
      schemaName: null,
      slug: null,
      driver,
      filePath,
      fileName,
      byteSize: compressedBuf.byteLength,
      compressed: true,
      metadata: {
        schemaCount: this.store.osPlatform.listBusinessDbSchemas().length,
        retentionCount: this.retentionCount,
      },
    });
    this.lastBackupAt = record.createdAt;
    this.pruneOldBackups("full", null);
    return record;
  }

  restoreBackup(backupId: string, targetSlug?: string): RestoreBackupResult {
    const backup = this.store.osPlatform.getBusinessDbBackup(backupId);
    if (!backup) {
      throw new NotFoundError(`Business DB backup "${backupId}" not found`);
    }
    if (!NodeFS.existsSync(backup.filePath)) {
      throw new NotFoundError(`Backup archive file missing on disk: "${backup.filePath}"`);
    }
    const rawCompressed = NodeFS.readFileSync(backup.filePath);
    const rawContent = backup.compressed
      ? NodeZlib.gunzipSync(rawCompressed).toString("utf8")
      : rawCompressed.toString("utf8");

    if (
      backup.driver === "postgresql" &&
      this.postgresAvailable &&
      this.postgresAdminUrl &&
      this.postgresBinary
    ) {
      this.execSync(this.postgresBinary, [this.postgresAdminUrl, "-v", "ON_ERROR_STOP=1"], {
        input: rawContent,
        encoding: "utf8",
        timeout: 120_000,
      });
      return {
        backup,
        restoredSchema: backup.schemaName,
        restoredRows: 0,
        driver: "postgresql",
      };
    }

    const parsed = JSON.parse(rawContent) as Record<string, unknown>;
    if (backup.scope === "schema") {
      const slug = targetSlug ? normalizeAppSlug(targetSlug) : backup.slug;
      if (!slug) {
        throw new ValidationError("Schema backup is missing target slug");
      }
      const restoredRows = this.restoreLocalSchemaPayload(slug, parsed);
      return {
        backup,
        restoredSchema: schemaNameForSlug(slug),
        restoredRows,
        driver: "local_isolated",
      };
    }

    const schemasObj =
      parsed.schemas && typeof parsed.schemas === "object" && !Array.isArray(parsed.schemas)
        ? (parsed.schemas as Record<string, Record<string, unknown>>)
        : {};
    if (targetSlug) {
      const normalized = normalizeAppSlug(targetSlug);
      const entry = schemasObj[normalized];
      if (!entry) {
        throw new NotFoundError(
          `Schema "${normalized}" not found inside full backup "${backupId}"`,
        );
      }
      const restoredRows = this.restoreLocalSchemaPayload(normalized, entry);
      return {
        backup,
        restoredSchema: schemaNameForSlug(normalized),
        restoredRows,
        driver: "local_isolated",
      };
    }

    let totalRows = 0;
    for (const [slug, entry] of Object.entries(schemasObj)) {
      totalRows += this.restoreLocalSchemaPayload(slug, entry);
    }
    return {
      backup,
      restoredSchema: null,
      restoredRows: totalRows,
      driver: "local_isolated",
    };
  }

  runScheduledBackupCycle(): {
    readonly schemaBackups: BusinessDatabaseBackupRecord[];
    readonly fullBackup: BusinessDatabaseBackupRecord;
  } {
    const schemas = this.store.osPlatform.listBusinessDbSchemas();
    const schemaBackups = schemas.map((s) => this.backupSchema(s.slug));
    const fullBackup = this.backupFull();
    return { schemaBackups, fullBackup };
  }

  startAutoBackupScheduler(): void {
    if (!this.autoBackupEnabled || this.backupTimer) return;
    const intervalMs = this.autoBackupIntervalHours * 60 * 60 * 1000;
    this.backupTimer = setInterval(() => {
      try {
        if (this.store.osPlatform.listBusinessDbSchemas().length > 0) {
          this.runScheduledBackupCycle();
        }
      } catch {
        // Best-effort background backup cycle.
      }
    }, intervalMs);
    this.backupTimer.unref?.();
  }

  stopAutoBackupScheduler(): void {
    if (this.backupTimer) {
      clearInterval(this.backupTimer);
      this.backupTimer = null;
    }
  }

  getStatus(): BusinessDatabaseStatus {
    return {
      driver: this.getDriver(),
      postgresAvailable: this.postgresAvailable,
      postgresBinary: this.postgresBinary,
      pgDumpBinary: this.pgDumpBinary,
      backupsDir: this.backupsDir,
      retentionCount: this.retentionCount,
      autoBackupEnabled: this.autoBackupEnabled,
      autoBackupIntervalHours: this.autoBackupIntervalHours,
      lastBackupAt: this.lastBackupAt,
      schemas: this.store.osPlatform.listBusinessDbSchemas(),
      recentBackups: this.store.osPlatform.listBusinessDbBackups({ limit: 30 }),
    };
  }
}
