// @effect-diagnostics nodeBuiltinImport:off globalDate:off extendsNativeError:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type * as NodeSqlite from "node:sqlite";
import { id } from "./id.ts";
import { parseJson, type BotvisDatabase } from "./projection-db.ts";
import type {
  SecretAccessAction,
  SecretAccessLog,
  SecretKind,
  SecretMetadata,
  SecretScope,
  VaultExportEnvelope,
  VaultImportFormat,
  VaultImportPreview,
  VaultImportPreviewItem,
  VaultImportResult,
  VaultImportStrategy,
} from "./types.ts";

interface EncryptedVaultRecord {
  readonly ivBase64: string;
  readonly authTagBase64: string;
  readonly ciphertextBase64: string;
  readonly updatedAt: string;
}

interface EncryptedVaultFile {
  readonly format: "botvis-local-vault-v1";
  readonly records: Record<string, EncryptedVaultRecord>;
}

interface ExportedSecretEntry {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly kind: SecretKind;
  readonly scope: SecretScope;
  readonly botId: string | null;
  readonly projectId: string | null;
  readonly allowedBotIds: string[];
  readonly allowedSkillIds: string[];
  readonly requireApproval: boolean;
}

export class SecretAccessDeniedError extends Error {
  readonly code: "SECRET_ACCESS_DENIED" | "SECRET_APPROVAL_REQUIRED";
  readonly secretKey: string;

  constructor(
    message: string,
    secretKey: string,
    code: "SECRET_ACCESS_DENIED" | "SECRET_APPROVAL_REQUIRED" = "SECRET_ACCESS_DENIED",
  ) {
    super(message);
    this.name = "SecretAccessDeniedError";
    this.secretKey = secretKey;
    this.code = code;
  }
}

export interface SecretVaultServiceOptions {
  readonly database: BotvisDatabase;
  readonly vaultFilePath: string;
  readonly masterKey?: Buffer | string | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface CreateSecretInput {
  readonly key: string;
  readonly label?: string | undefined;
  readonly value: string;
  readonly kind?: SecretKind | undefined;
  readonly scope?: SecretScope | undefined;
  readonly botId?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly allowedBotIds?: string[] | undefined;
  readonly allowedSkillIds?: string[] | undefined;
  readonly requireApproval?: boolean | undefined;
  readonly actor?: string | undefined;
}

export interface UpdateSecretInput {
  readonly label?: string | undefined;
  readonly value?: string | undefined;
  readonly kind?: SecretKind | undefined;
  readonly scope?: SecretScope | undefined;
  readonly botId?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly allowedBotIds?: string[] | undefined;
  readonly allowedSkillIds?: string[] | undefined;
  readonly requireApproval?: boolean | undefined;
  readonly actor?: string | undefined;
}

export interface ResolveSecretRuntimeInput {
  readonly secretRef: string;
  readonly botId?: string | null | undefined;
  readonly skillId?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly taskId?: string | null | undefined;
  readonly runId?: string | null | undefined;
  readonly actor?: string | undefined;
  readonly approved?: boolean | undefined;
}

export interface EphemeralSecretResolution {
  readonly secretId: string;
  readonly secretKey: string;
  readonly secretRef: string;
  readonly value: string;
  readonly redact: (text: string) => string;
}

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keyLen: 32 } as const;

function normalizeSecretKey(raw: string): string {
  return raw
    .trim()
    .replace(/^secret:\/\//i, "")
    .replace(/^\/+|\/+$/g, "");
}

function toSecretRef(key: string): string {
  return `secret://${normalizeSecretKey(key)}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function rowToSecretMetadata(row: Record<string, unknown>): SecretMetadata {
  const key = String(row.key);
  return {
    id: String(row.id),
    key,
    secretRef: toSecretRef(key),
    label: String(row.label),
    kind: String(row.kind) as SecretKind,
    scope: String(row.scope) as SecretScope,
    botId: row.bot_id ? String(row.bot_id) : null,
    projectId: row.project_id ? String(row.project_id) : null,
    allowedBotIds: parseJson<string[]>(row.allowed_bot_ids, []),
    allowedSkillIds: parseJson<string[]>(row.allowed_skill_ids, []),
    requireApproval: Boolean(row.require_approval),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
  };
}

function rowToAccessLog(row: Record<string, unknown>): SecretAccessLog {
  return {
    id: String(row.id),
    secretId: String(row.secret_id),
    secretKey: String(row.secret_key),
    action: String(row.action) as SecretAccessAction,
    botId: row.bot_id ? String(row.bot_id) : null,
    skillId: row.skill_id ? String(row.skill_id) : null,
    projectId: row.project_id ? String(row.project_id) : null,
    taskId: row.task_id ? String(row.task_id) : null,
    runId: row.run_id ? String(row.run_id) : null,
    actor: String(row.actor),
    allowed: Boolean(row.allowed),
    reason: row.reason ? String(row.reason) : null,
    createdAt: String(row.created_at),
  };
}

function encryptAesGcm(key: Buffer, plaintext: string): EncryptedVaultRecord {
  const iv = NodeCrypto.randomBytes(12);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ivBase64: iv.toString("base64"),
    authTagBase64: authTag.toString("base64"),
    ciphertextBase64: encrypted.toString("base64"),
    updatedAt: new Date().toISOString(),
  };
}

function decryptAesGcm(key: Buffer, record: EncryptedVaultRecord): string {
  const iv = Buffer.from(record.ivBase64, "base64");
  const authTag = Buffer.from(record.authTagBase64, "base64");
  const ciphertext = Buffer.from(record.ciphertextBase64, "base64");
  const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}

function deriveKeyFromPassphrase(
  passphrase: string,
  salt: Buffer,
  params: { N: number; r: number; p: number; keyLen: number } = SCRYPT_PARAMS,
): Buffer {
  return NodeCrypto.scryptSync(passphrase, salt, params.keyLen, {
    N: params.N,
    r: params.r,
    p: params.p,
  });
}

function parseDotenvPayload(payload: string): ExportedSecretEntry[] {
  const entries: ExportedSecretEntry[] = [];
  for (const rawLine of payload.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const withoutExport = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const eqIdx = withoutExport.indexOf("=");
    if (eqIdx <= 0) continue;
    const rawKey = withoutExport.slice(0, eqIdx).trim();
    let val = withoutExport.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (!rawKey) continue;
    const key = rawKey.toLowerCase().replace(/[^a-z0-9/_-]+/g, "_");
    const kind: SecretKind = /pass|pwd/i.test(rawKey)
      ? "password"
      : /token/i.test(rawKey)
        ? "token"
        : /ssh|private_key/i.test(rawKey)
          ? "ssh_key"
          : /key/i.test(rawKey)
            ? "api_key"
            : "other";
    entries.push({
      key,
      label: rawKey,
      value: val,
      kind,
      scope: "global",
      botId: null,
      projectId: null,
      allowedBotIds: [],
      allowedSkillIds: [],
      requireApproval: false,
    });
  }
  return entries;
}

/**
 * Independent AES-256-GCM Secret Vault.
 * Metadata & access audit logs live in SQLite; encrypted ciphertexts live in vault/secrets.vault.enc (0600).
 */
export class SecretVaultService {
  readonly vaultFilePath: string;
  private readonly db: NodeSqlite.DatabaseSync;
  private readonly now: () => Date;
  private readonly masterKey: Buffer;

  constructor(options: SecretVaultServiceOptions) {
    this.db = options.database.handle;
    this.vaultFilePath = options.vaultFilePath;
    this.now = options.now ?? (() => new Date());
    this.masterKey = this.resolveMasterKey(options.masterKey);
  }

  private resolveMasterKey(explicit?: Buffer | string): Buffer {
    if (Buffer.isBuffer(explicit)) {
      return explicit.length === 32
        ? explicit
        : NodeCrypto.createHash("sha256").update(explicit).digest();
    }
    const envRaw = explicit ?? process.env.BOTVIS_VAULT_MASTER_KEY;
    if (typeof envRaw === "string" && envRaw.trim()) {
      const trimmed = envRaw.trim();
      if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
        return Buffer.from(trimmed, "hex");
      }
      return NodeCrypto.createHash("sha256").update(trimmed, "utf8").digest();
    }

    const vaultDir = NodePath.dirname(this.vaultFilePath);
    NodeFS.mkdirSync(vaultDir, { recursive: true, mode: 0o700 });
    try {
      NodeFS.chmodSync(vaultDir, 0o700);
    } catch {
      // Ignore on filesystems that do not support POSIX chmod.
    }
    const keyFilePath = NodePath.join(vaultDir, ".master.key");
    if (NodeFS.existsSync(keyFilePath)) {
      const hex = NodeFS.readFileSync(keyFilePath, "utf8").trim();
      if (/^[0-9a-fA-F]{64}$/.test(hex)) {
        return Buffer.from(hex, "hex");
      }
    }
    const generated = NodeCrypto.randomBytes(32);
    NodeFS.writeFileSync(keyFilePath, generated.toString("hex") + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    try {
      NodeFS.chmodSync(keyFilePath, 0o600);
    } catch {
      // Ignore on non-POSIX FS.
    }
    return generated;
  }

  private readVaultFile(): EncryptedVaultFile {
    if (!NodeFS.existsSync(this.vaultFilePath)) {
      return { format: "botvis-local-vault-v1", records: {} };
    }
    const raw = NodeFS.readFileSync(this.vaultFilePath, "utf8");
    const parsed = JSON.parse(raw) as EncryptedVaultFile;
    return {
      format: "botvis-local-vault-v1",
      records: parsed?.records ?? {},
    };
  }

  private writeVaultFile(vault: EncryptedVaultFile): void {
    const dir = NodePath.dirname(this.vaultFilePath);
    NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmpPath = `${this.vaultFilePath}.tmp-${process.pid}-${Date.now()}`;
    NodeFS.writeFileSync(tmpPath, JSON.stringify(vault, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    NodeFS.renameSync(tmpPath, this.vaultFilePath);
    try {
      NodeFS.chmodSync(this.vaultFilePath, 0o600);
    } catch {
      // Ignore on non-POSIX FS.
    }
  }

  private recordAccessLog(input: {
    secretId: string;
    secretKey: string;
    action: SecretAccessAction;
    botId?: string | null | undefined;
    skillId?: string | null | undefined;
    projectId?: string | null | undefined;
    taskId?: string | null | undefined;
    runId?: string | null | undefined;
    actor?: string | undefined;
    allowed: boolean;
    reason?: string | null | undefined;
  }): SecretAccessLog {
    const entry: SecretAccessLog = {
      id: id("slog"),
      secretId: input.secretId,
      secretKey: input.secretKey,
      action: input.action,
      botId: input.botId ?? null,
      skillId: input.skillId ?? null,
      projectId: input.projectId ?? null,
      taskId: input.taskId ?? null,
      runId: input.runId ?? null,
      actor: input.actor ?? "local-user",
      allowed: input.allowed,
      reason: input.reason ?? null,
      createdAt: this.now().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO secret_access_logs
          (id, secret_id, secret_key, action, bot_id, skill_id, project_id, task_id, run_id, actor, allowed, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.secretId,
        entry.secretKey,
        entry.action,
        entry.botId,
        entry.skillId,
        entry.projectId,
        entry.taskId,
        entry.runId,
        entry.actor,
        entry.allowed ? 1 : 0,
        entry.reason,
        entry.createdAt,
      );
    return entry;
  }

  listSecrets(
    filter: {
      scope?: SecretScope | undefined;
      botId?: string | undefined;
      projectId?: string | undefined;
    } = {},
  ): SecretMetadata[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.scope) {
      clauses.push("scope = ?");
      params.push(filter.scope);
    }
    if (filter.botId) {
      clauses.push("bot_id = ?");
      params.push(filter.botId);
    }
    if (filter.projectId) {
      clauses.push("project_id = ?");
      params.push(filter.projectId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM secret_metadata ${where} ORDER BY key ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToSecretMetadata);
  }

  getSecretMetadata(idOrKey: string): SecretMetadata | null {
    const normalized = normalizeSecretKey(idOrKey);
    const row = this.db
      .prepare("SELECT * FROM secret_metadata WHERE id = ? OR key = ?")
      .get(idOrKey, normalized) as Record<string, unknown> | undefined;
    return row ? rowToSecretMetadata(row) : null;
  }

  createSecret(input: CreateSecretInput): SecretMetadata {
    const key = normalizeSecretKey(input.key);
    if (!key) throw new Error("Secret key is required");
    if (typeof input.value !== "string" || input.value.length === 0) {
      throw new Error("Secret value is required");
    }
    const existing = this.getSecretMetadata(key);
    if (existing) {
      throw new Error(`Secret "${key}" already exists`);
    }

    const nowIso = this.now().toISOString();
    const meta: SecretMetadata = {
      id: id("sec"),
      key,
      secretRef: toSecretRef(key),
      label: input.label?.trim() || key,
      kind: input.kind ?? "other",
      scope: input.scope ?? "global",
      botId: input.scope === "bot" ? (input.botId ?? null) : (input.botId ?? null),
      projectId: input.scope === "project" ? (input.projectId ?? null) : (input.projectId ?? null),
      allowedBotIds: [...(input.allowedBotIds ?? [])],
      allowedSkillIds: [...(input.allowedSkillIds ?? [])],
      requireApproval: Boolean(input.requireApproval),
      createdAt: nowIso,
      updatedAt: nowIso,
      lastUsedAt: null,
    };

    const vault = this.readVaultFile();
    vault.records[meta.id] = encryptAesGcm(this.masterKey, input.value);
    this.writeVaultFile(vault);

    this.db
      .prepare(
        `INSERT INTO secret_metadata
          (id, key, label, kind, scope, bot_id, project_id, allowed_bot_ids, allowed_skill_ids, require_approval, created_at, updated_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        meta.id,
        meta.key,
        meta.label,
        meta.kind,
        meta.scope,
        meta.botId,
        meta.projectId,
        JSON.stringify(meta.allowedBotIds),
        JSON.stringify(meta.allowedSkillIds),
        meta.requireApproval ? 1 : 0,
        meta.createdAt,
        meta.updatedAt,
        meta.lastUsedAt,
      );

    this.recordAccessLog({
      secretId: meta.id,
      secretKey: meta.key,
      action: "create",
      botId: meta.botId,
      projectId: meta.projectId,
      actor: input.actor ?? "local-user",
      allowed: true,
    });
    return meta;
  }

  updateSecret(secretId: string, patch: UpdateSecretInput): SecretMetadata {
    const current = this.getSecretMetadata(secretId);
    if (!current) throw new Error(`Secret "${secretId}" not found`);
    const nowIso = this.now().toISOString();
    const updated: SecretMetadata = {
      ...current,
      label: patch.label !== undefined ? patch.label.trim() || current.key : current.label,
      kind: patch.kind ?? current.kind,
      scope: patch.scope ?? current.scope,
      botId: patch.botId !== undefined ? patch.botId : current.botId,
      projectId: patch.projectId !== undefined ? patch.projectId : current.projectId,
      allowedBotIds: patch.allowedBotIds ?? current.allowedBotIds,
      allowedSkillIds: patch.allowedSkillIds ?? current.allowedSkillIds,
      requireApproval:
        patch.requireApproval !== undefined ? patch.requireApproval : current.requireApproval,
      updatedAt: nowIso,
    };

    if (typeof patch.value === "string" && patch.value.length > 0) {
      const vault = this.readVaultFile();
      vault.records[current.id] = encryptAesGcm(this.masterKey, patch.value);
      this.writeVaultFile(vault);
    }

    this.db
      .prepare(
        `UPDATE secret_metadata
         SET label = ?, kind = ?, scope = ?, bot_id = ?, project_id = ?,
             allowed_bot_ids = ?, allowed_skill_ids = ?, require_approval = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        updated.label,
        updated.kind,
        updated.scope,
        updated.botId,
        updated.projectId,
        JSON.stringify(updated.allowedBotIds),
        JSON.stringify(updated.allowedSkillIds),
        updated.requireApproval ? 1 : 0,
        updated.updatedAt,
        updated.id,
      );

    this.recordAccessLog({
      secretId: updated.id,
      secretKey: updated.key,
      action: "update",
      botId: updated.botId,
      projectId: updated.projectId,
      actor: patch.actor ?? "local-user",
      allowed: true,
    });
    return updated;
  }

  deleteSecret(secretId: string, actor = "local-user"): boolean {
    const current = this.getSecretMetadata(secretId);
    if (!current) return false;

    const vault = this.readVaultFile();
    delete vault.records[current.id];
    this.writeVaultFile(vault);

    this.db.prepare("DELETE FROM secret_metadata WHERE id = ?").run(current.id);
    this.recordAccessLog({
      secretId: current.id,
      secretKey: current.key,
      action: "delete",
      botId: current.botId,
      projectId: current.projectId,
      actor,
      allowed: true,
    });
    return true;
  }

  /**
   * Just-In-Time Ephemeral Resolution: validates Bot/Skill/Project scope and approval gate,
   * decrypts in memory only, logs non-plaintext audit entry, and returns an output redactor.
   */
  resolveSecretForRuntime(input: ResolveSecretRuntimeInput): EphemeralSecretResolution {
    const key = normalizeSecretKey(input.secretRef);
    const meta = this.getSecretMetadata(key);
    if (!meta) {
      throw new SecretAccessDeniedError(`Secret "${key}" not found in vault`, key);
    }

    const deny = (
      reason: string,
      code: "SECRET_ACCESS_DENIED" | "SECRET_APPROVAL_REQUIRED" = "SECRET_ACCESS_DENIED",
    ): never => {
      this.recordAccessLog({
        secretId: meta.id,
        secretKey: meta.key,
        action: "deny",
        botId: input.botId,
        skillId: input.skillId,
        projectId: input.projectId,
        taskId: input.taskId,
        runId: input.runId,
        actor: input.actor ?? "runtime",
        allowed: false,
        reason,
      });
      throw new SecretAccessDeniedError(reason, meta.key, code);
    };

    if (meta.scope === "bot" && meta.botId && input.botId !== meta.botId) {
      deny(`Secret "${meta.key}" is restricted to bot "${meta.botId}"`);
    }
    if (meta.scope === "project" && meta.projectId && input.projectId !== meta.projectId) {
      deny(`Secret "${meta.key}" is restricted to project "${meta.projectId}"`);
    }
    if (
      meta.allowedBotIds.length > 0 &&
      (!input.botId || !meta.allowedBotIds.includes(input.botId))
    ) {
      deny(`Bot "${input.botId ?? "unknown"}" is not in allowedBotIds for "${meta.key}"`);
    }
    if (
      meta.allowedSkillIds.length > 0 &&
      (!input.skillId || !meta.allowedSkillIds.includes(input.skillId))
    ) {
      deny(`Skill "${input.skillId ?? "unknown"}" is not in allowedSkillIds for "${meta.key}"`);
    }
    if (meta.requireApproval && !input.approved) {
      deny(
        `Secret "${meta.key}" requires explicit user approval before runtime resolution`,
        "SECRET_APPROVAL_REQUIRED",
      );
    }

    const vault = this.readVaultFile();
    const record = vault.records[meta.id];
    if (!record) {
      deny(`Encrypted payload for secret "${meta.key}" is missing from vault file`);
    }
    const value = decryptAesGcm(this.masterKey, record!);
    const nowIso = this.now().toISOString();
    this.db
      .prepare("UPDATE secret_metadata SET last_used_at = ? WHERE id = ?")
      .run(nowIso, meta.id);

    this.recordAccessLog({
      secretId: meta.id,
      secretKey: meta.key,
      action: "resolve",
      botId: input.botId,
      skillId: input.skillId,
      projectId: input.projectId,
      taskId: input.taskId,
      runId: input.runId,
      actor: input.actor ?? "runtime",
      allowed: true,
    });

    const tokenPattern = value ? new RegExp(escapeRegExp(value), "g") : null;
    const replacement = `[REDACTED:${meta.key}]`;
    return {
      secretId: meta.id,
      secretKey: meta.key,
      secretRef: meta.secretRef,
      value,
      redact: (text: string) => (tokenPattern ? text.replace(tokenPattern, replacement) : text),
    };
  }

  listAccessLogs(secretId?: string, limit = 100): SecretAccessLog[] {
    const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)));
    const rows = (
      secretId
        ? this.db
            .prepare(
              "SELECT * FROM secret_access_logs WHERE secret_id = ? ORDER BY created_at DESC LIMIT ?",
            )
            .all(secretId, safeLimit)
        : this.db
            .prepare("SELECT * FROM secret_access_logs ORDER BY created_at DESC LIMIT ?")
            .all(safeLimit)
    ) as Array<Record<string, unknown>>;
    return rows.map(rowToAccessLog);
  }

  exportEncrypted(passphrase: string, actor = "local-user"): VaultExportEnvelope {
    if (!passphrase || passphrase.length < 4) {
      throw new Error(
        "A migration passphrase of at least 4 characters is required for vault export",
      );
    }
    const allMeta = this.listSecrets();
    const vault = this.readVaultFile();
    const exported: ExportedSecretEntry[] = [];
    for (const meta of allMeta) {
      const rec = vault.records[meta.id];
      if (!rec) continue;
      exported.push({
        key: meta.key,
        label: meta.label,
        value: decryptAesGcm(this.masterKey, rec),
        kind: meta.kind,
        scope: meta.scope,
        botId: meta.botId,
        projectId: meta.projectId,
        allowedBotIds: meta.allowedBotIds,
        allowedSkillIds: meta.allowedSkillIds,
        requireApproval: meta.requireApproval,
      });
    }

    const salt = NodeCrypto.randomBytes(16);
    const derivedKey = deriveKeyFromPassphrase(passphrase, salt, SCRYPT_PARAMS);
    const enc = encryptAesGcm(derivedKey, JSON.stringify({ secrets: exported }));
    const exportedAt = this.now().toISOString();

    this.recordAccessLog({
      secretId: "vault-export",
      secretKey: "*",
      action: "export",
      actor,
      allowed: true,
      reason: `Exported ${exported.length} secret(s) to encrypted archive`,
    });

    return {
      format: "botvis-vault-enc-v1",
      kdf: "scrypt",
      kdfParams: { ...SCRYPT_PARAMS },
      saltBase64: salt.toString("base64"),
      ivBase64: enc.ivBase64,
      authTagBase64: enc.authTagBase64,
      ciphertextBase64: enc.ciphertextBase64,
      exportedAt,
      secretCount: exported.length,
    };
  }

  private decodeImportEntries(
    format: VaultImportFormat,
    payload: string,
    passphrase?: string,
  ): { entries: ExportedSecretEntry[]; warnings: string[] } {
    if (format === "dotenv") {
      const entries = parseDotenvPayload(payload);
      return {
        entries,
        warnings: [
          "Plaintext .env data will be encrypted into the local vault; remove the source file after import.",
        ],
      };
    }
    if (!passphrase) {
      throw new Error("Passphrase is required to decrypt a .botvis-vault.enc archive");
    }
    let envelope: VaultExportEnvelope;
    try {
      envelope = JSON.parse(payload) as VaultExportEnvelope;
    } catch {
      throw new Error("Invalid .botvis-vault.enc JSON envelope");
    }
    if (envelope.format !== "botvis-vault-enc-v1") {
      throw new Error(`Unsupported vault export format "${String(envelope.format)}"`);
    }
    const salt = Buffer.from(envelope.saltBase64, "base64");
    const derivedKey = deriveKeyFromPassphrase(passphrase, salt, {
      N: envelope.kdfParams?.N ?? SCRYPT_PARAMS.N,
      r: envelope.kdfParams?.r ?? SCRYPT_PARAMS.r,
      p: envelope.kdfParams?.p ?? SCRYPT_PARAMS.p,
      keyLen: envelope.kdfParams?.keyLen ?? SCRYPT_PARAMS.keyLen,
    });
    let plaintext: string;
    try {
      plaintext = decryptAesGcm(derivedKey, {
        ivBase64: envelope.ivBase64,
        authTagBase64: envelope.authTagBase64,
        ciphertextBase64: envelope.ciphertextBase64,
        updatedAt: envelope.exportedAt,
      });
    } catch {
      throw new Error("Failed to decrypt vault archive: wrong passphrase or corrupted file");
    }
    const parsed = JSON.parse(plaintext) as { secrets?: ExportedSecretEntry[] };
    return { entries: Array.isArray(parsed.secrets) ? parsed.secrets : [], warnings: [] };
  }

  private resolveRenamedKey(baseKey: string, occupied: Set<string>): string {
    let idx = 2;
    while (occupied.has(`${baseKey}-imported-${idx}`)) {
      idx += 1;
    }
    const candidate = `${baseKey}-imported-${idx}`;
    occupied.add(candidate);
    return candidate;
  }

  previewImport(input: {
    format: VaultImportFormat;
    payload: string;
    passphrase?: string | undefined;
    strategy?: VaultImportStrategy | undefined;
  }): VaultImportPreview {
    const strategy = input.strategy ?? "skip";
    const { entries, warnings } = this.decodeImportEntries(
      input.format,
      input.payload,
      input.passphrase,
    );
    const existingByKey = new Map(this.listSecrets().map((s) => [s.key, s]));
    const occupied = new Set(existingByKey.keys());

    const items: VaultImportPreviewItem[] = entries.map((entry) => {
      const normalizedKey = normalizeSecretKey(entry.key);
      const existing = existingByKey.get(normalizedKey) ?? null;
      if (!existing) {
        occupied.add(normalizedKey);
        return {
          key: normalizedKey,
          label: entry.label || normalizedKey,
          kind: entry.kind,
          scope: entry.scope,
          conflict: false,
          existingSecretId: null,
          resolvedKey: normalizedKey,
          action: "create",
        };
      }
      const resolvedKey =
        strategy === "rename" ? this.resolveRenamedKey(normalizedKey, occupied) : normalizedKey;
      return {
        key: normalizedKey,
        label: entry.label || normalizedKey,
        kind: entry.kind,
        scope: entry.scope,
        conflict: true,
        existingSecretId: existing.id,
        resolvedKey,
        action: strategy,
      };
    });

    const conflictCount = items.filter((i) => i.conflict).length;
    return {
      format: input.format,
      total: items.length,
      newCount: items.length - conflictCount,
      conflictCount,
      items,
      warnings,
    };
  }

  applyImport(input: {
    format: VaultImportFormat;
    payload: string;
    passphrase?: string | undefined;
    strategy: VaultImportStrategy;
    actor?: string | undefined;
  }): VaultImportResult {
    const actor = input.actor ?? "local-user";
    const { entries, warnings } = this.decodeImportEntries(
      input.format,
      input.payload,
      input.passphrase,
    );
    const existingByKey = new Map(this.listSecrets().map((s) => [s.key, s]));
    const occupied = new Set(existingByKey.keys());

    let imported = 0;
    let overwritten = 0;
    let renamed = 0;
    let skipped = 0;
    const items: VaultImportPreviewItem[] = [];

    for (const entry of entries) {
      const normalizedKey = normalizeSecretKey(entry.key);
      const existing = existingByKey.get(normalizedKey) ?? null;

      if (!existing) {
        const created = this.createSecret({
          key: normalizedKey,
          label: entry.label || normalizedKey,
          value: entry.value,
          kind: entry.kind,
          scope: entry.scope,
          botId: entry.botId,
          projectId: entry.projectId,
          allowedBotIds: entry.allowedBotIds,
          allowedSkillIds: entry.allowedSkillIds,
          requireApproval: entry.requireApproval,
          actor,
        });
        existingByKey.set(created.key, created);
        occupied.add(created.key);
        imported += 1;
        items.push({
          key: normalizedKey,
          label: created.label,
          kind: created.kind,
          scope: created.scope,
          conflict: false,
          existingSecretId: null,
          resolvedKey: created.key,
          action: "create",
        });
        continue;
      }

      if (input.strategy === "skip") {
        skipped += 1;
        items.push({
          key: normalizedKey,
          label: entry.label || normalizedKey,
          kind: entry.kind,
          scope: entry.scope,
          conflict: true,
          existingSecretId: existing.id,
          resolvedKey: normalizedKey,
          action: "skip",
        });
      } else if (input.strategy === "overwrite") {
        this.updateSecret(existing.id, {
          label: entry.label || existing.label,
          value: entry.value,
          kind: entry.kind,
          scope: entry.scope,
          botId: entry.botId,
          projectId: entry.projectId,
          allowedBotIds: entry.allowedBotIds,
          allowedSkillIds: entry.allowedSkillIds,
          requireApproval: entry.requireApproval,
          actor,
        });
        overwritten += 1;
        items.push({
          key: normalizedKey,
          label: entry.label || normalizedKey,
          kind: entry.kind,
          scope: entry.scope,
          conflict: true,
          existingSecretId: existing.id,
          resolvedKey: normalizedKey,
          action: "overwrite",
        });
      } else {
        const newKey = this.resolveRenamedKey(normalizedKey, occupied);
        const created = this.createSecret({
          key: newKey,
          label: `${entry.label || normalizedKey} (imported)`,
          value: entry.value,
          kind: entry.kind,
          scope: entry.scope,
          botId: entry.botId,
          projectId: entry.projectId,
          allowedBotIds: entry.allowedBotIds,
          allowedSkillIds: entry.allowedSkillIds,
          requireApproval: entry.requireApproval,
          actor,
        });
        existingByKey.set(created.key, created);
        renamed += 1;
        items.push({
          key: normalizedKey,
          label: created.label,
          kind: created.kind,
          scope: created.scope,
          conflict: true,
          existingSecretId: existing.id,
          resolvedKey: created.key,
          action: "rename",
        });
      }
    }

    this.recordAccessLog({
      secretId: "vault-import",
      secretKey: "*",
      action: "import",
      actor,
      allowed: true,
      reason: `Imported=${imported}, overwritten=${overwritten}, renamed=${renamed}, skipped=${skipped}`,
    });

    return {
      format: input.format,
      strategy: input.strategy,
      imported,
      overwritten,
      renamed,
      skipped,
      items,
      warnings,
    };
  }
}
