// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { ArtifactKind, ArtifactRecord, HandoffContext } from "@botvis/contracts";
import { id, sha256Hex } from "./id.ts";

const fs = NodeFS.promises;
const { dirname, extname, join, relative, resolve, sep } = NodePath;
const { homedir } = NodeOS;

export interface ArtifactDatabaseStatement {
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}

export interface ArtifactDatabaseAdapter {
  isOpen(): boolean;
  readonly handle: {
    prepare(sql: string): ArtifactDatabaseStatement;
  };
}

export interface ArtifactStoreOptions {
  baseDir?: string | undefined;
  maxArtifactBytes?: number | undefined;
  maxTotalBytes?: number | undefined;
  db?: ArtifactDatabaseAdapter | null | undefined;
}

export interface PutArtifactInput {
  id?: string | undefined;
  kind: ArtifactKind;
  content: string | Buffer;
  mimeType?: string | undefined;
  extension?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
}

const DEFAULT_MAX_ARTIFACT_BYTES = 10 * 1024 * 1024; // 10 MiB
const DEFAULT_MAX_TOTAL_BYTES = 500 * 1024 * 1024; // 500 MiB
const MAX_LOGO_THUMBNAIL_BYTES = 2 * 1024 * 1024; // 2 MiB
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const SECRET_PATTERN =
  /(?:bearer\s+[a-z0-9._-]{8,}|sk-[a-z0-9_-]{10,}|gh[pousr]_[a-z0-9_]{10,}|akia[0-9a-z]{12,}|-----begin [a-z ]*private key-----|token|secret|password|api[_-]?key|credential|private[_-]?key)/i;

const EXT_BY_KIND: Record<ArtifactKind, string> = {
  diff: ".patch",
  test_output: ".log",
  handoff_context: ".json",
  logo_thumbnail: ".png",
  log: ".log",
  health_details: ".json",
  memory: ".txt",
  other: ".bin",
};

const MIME_BY_EXT: Record<string, string> = {
  ".patch": "text/x-diff",
  ".diff": "text/x-diff",
  ".log": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".icns": "image/icns",
};

export function getDefaultArtifactsDir(): string {
  const explicitDir = process.env.BOTVIS_ARTIFACT_DIR?.trim();
  if (explicitDir) return resolve(explicitDir);
  const homeOverride = process.env.BOTVIS_HOME_DIR?.trim();
  if (homeOverride) return resolve(homeOverride, "artifacts");
  return resolve(homedir(), ".botvis", "artifacts");
}

function isInsideDir(baseDir: string, candidatePath: string): boolean {
  const normalizedBase = resolve(baseDir);
  const normalizedCandidate = resolve(candidatePath);
  const prefix = normalizedBase.endsWith(sep) ? normalizedBase : `${normalizedBase}${sep}`;
  return normalizedCandidate === normalizedBase || normalizedCandidate.startsWith(prefix);
}

function validateArtifactId(artifactId: string): void {
  if (!SAFE_ID_PATTERN.test(artifactId) || artifactId.includes("..")) {
    throw new Error(`Invalid artifactId: ${artifactId}`);
  }
}

function sanitizeExtension(ext: string | undefined, fallback: string): string {
  if (!ext) return fallback;
  const cleaned = ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
  return /^\.[a-z0-9]{1,10}$/.test(cleaned) ? cleaned : fallback;
}

function redactContext(context: HandoffContext): HandoffContext {
  const scrub = (value: string) => (SECRET_PATTERN.test(value) ? "[redacted]" : value);
  return {
    ...context,
    goal: scrub(context.goal),
    acceptanceCriteria: context.acceptanceCriteria.map(scrub),
    userConstraints: context.userConstraints.map(scrub),
    decisions: context.decisions.map(scrub),
    recentSummary: scrub(context.recentSummary),
    openQuestions: context.openQuestions.map(scrub),
    nextActions: context.nextActions.map(scrub),
    excludedSecrets: [
      ...new Set([...context.excludedSecrets, "credentials", "provider tokens", "private keys"]),
    ],
  };
}

export class ArtifactStore {
  readonly baseDir: string;
  readonly maxArtifactBytes: number;
  readonly maxTotalBytes: number;
  private readonly db: ArtifactDatabaseAdapter | null;
  private readonly indexPath: string;
  private indexCache: Map<string, ArtifactRecord> | null = null;

  constructor(options: ArtifactStoreOptions = {}) {
    this.baseDir = resolve(options.baseDir ?? getDefaultArtifactsDir());
    this.maxArtifactBytes = options.maxArtifactBytes ?? DEFAULT_MAX_ARTIFACT_BYTES;
    this.maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
    this.db = options.db ?? null;
    this.indexPath = join(this.baseDir, "index.json");
  }

  private async ensureIndex(): Promise<Map<string, ArtifactRecord>> {
    if (this.indexCache) return this.indexCache;
    const map = new Map<string, ArtifactRecord>();

    if (this.db && this.db.isOpen()) {
      const rows = this.db.handle
        .prepare(
          "SELECT id, kind, mime_type, relative_path, byte_size, sha256, metadata, created_at FROM artifacts",
        )
        .all() as {
        id: string;
        kind: ArtifactKind;
        mime_type: string;
        relative_path: string;
        byte_size: number;
        sha256: string;
        metadata: string;
        created_at: string;
      }[];
      for (const row of rows) {
        map.set(row.id, {
          id: row.id,
          kind: row.kind,
          mimeType: row.mime_type,
          relativePath: row.relative_path,
          byteSize: row.byte_size,
          sha256: row.sha256,
          metadata: JSON.parse(row.metadata || "{}") as Record<string, unknown>,
          createdAt: row.created_at,
        });
      }
    }

    try {
      const raw = await fs.readFile(this.indexPath, "utf8");
      const records = JSON.parse(raw) as ArtifactRecord[];
      if (Array.isArray(records)) {
        for (const rec of records) {
          if (!map.has(rec.id)) map.set(rec.id, rec);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    this.indexCache = map;
    return map;
  }

  private async saveIndexRecord(record: ArtifactRecord): Promise<void> {
    const index = await this.ensureIndex();
    index.set(record.id, record);

    if (this.db && this.db.isOpen()) {
      this.db.handle
        .prepare(
          `INSERT INTO artifacts (id, kind, mime_type, relative_path, byte_size, sha256, metadata, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             kind = excluded.kind,
             mime_type = excluded.mime_type,
             relative_path = excluded.relative_path,
             byte_size = excluded.byte_size,
             sha256 = excluded.sha256,
             metadata = excluded.metadata`,
        )
        .run(
          record.id,
          record.kind,
          record.mimeType,
          record.relativePath,
          record.byteSize,
          record.sha256,
          JSON.stringify(record.metadata ?? {}),
          record.createdAt,
        );
      return;
    }

    await this.persistIndexFile(index);
  }

  private async persistIndexFile(index: Map<string, ArtifactRecord>): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true });
    const temp = `${this.indexPath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temp, JSON.stringify([...index.values()], null, 2), "utf8");
    await fs.rename(temp, this.indexPath);
  }

  private resolveSafePath(relativePath: string): string {
    const full = resolve(this.baseDir, relativePath);
    if (!isInsideDir(this.baseDir, full) || full === this.baseDir) {
      throw new Error(`Artifact path escapes base directory: ${relativePath}`);
    }
    return full;
  }

  async put(input: PutArtifactInput): Promise<ArtifactRecord> {
    const artifactId = input.id ?? id("art");
    validateArtifactId(artifactId);

    const buffer = Buffer.isBuffer(input.content)
      ? input.content
      : Buffer.from(input.content, "utf8");
    if (buffer.byteLength > this.maxArtifactBytes) {
      throw new Error(
        `Artifact ${artifactId} exceeds maxArtifactBytes (${buffer.byteLength} > ${this.maxArtifactBytes})`,
      );
    }

    const index = await this.ensureIndex();
    let totalBytes = 0;
    for (const existing of index.values()) {
      if (existing.id !== artifactId) totalBytes += existing.byteSize;
    }
    if (totalBytes + buffer.byteLength > this.maxTotalBytes) {
      await this.prune({
        maxAgeDays: Number.POSITIVE_INFINITY,
        maxTotalBytes: Math.max(0, this.maxTotalBytes - buffer.byteLength),
      });
      totalBytes = 0;
      for (const existing of index.values()) {
        if (existing.id !== artifactId) totalBytes += existing.byteSize;
      }
    }
    if (totalBytes + buffer.byteLength > this.maxTotalBytes) {
      throw new Error(
        `Artifact store exceeds maxTotalBytes (${totalBytes + buffer.byteLength} > ${this.maxTotalBytes})`,
      );
    }

    const ext = sanitizeExtension(input.extension, EXT_BY_KIND[input.kind] ?? ".bin");
    const relativePath = join(input.kind, `${artifactId}${ext}`);
    const fullPath = this.resolveSafePath(relativePath);
    await fs.mkdir(dirname(fullPath), { recursive: true });

    const tempPath = `${fullPath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tempPath, buffer);
    await fs.rename(tempPath, fullPath);

    const record: ArtifactRecord = {
      id: artifactId,
      kind: input.kind,
      mimeType: input.mimeType ?? MIME_BY_EXT[ext] ?? "application/octet-stream",
      relativePath: relative(this.baseDir, fullPath),
      byteSize: buffer.byteLength,
      sha256: sha256Hex(buffer),
      metadata: input.metadata,
      createdAt: new Date().toISOString(),
    };

    await this.saveIndexRecord(record);
    return { ...record };
  }

  async putDiff(diffText: string, metadata?: Record<string, unknown>): Promise<ArtifactRecord> {
    return this.put({
      kind: "diff",
      content: diffText,
      mimeType: "text/x-diff",
      extension: ".patch",
      metadata,
    });
  }

  async putTestOutput(
    outputText: string,
    metadata?: Record<string, unknown>,
  ): Promise<ArtifactRecord> {
    return this.put({
      kind: "test_output",
      content: outputText,
      mimeType: "text/plain; charset=utf-8",
      extension: ".log",
      metadata,
    });
  }

  async putHandoffContext(
    context: HandoffContext,
    metadata?: Record<string, unknown>,
  ): Promise<ArtifactRecord> {
    const safe = redactContext(context);
    return this.put({
      kind: "handoff_context",
      content: JSON.stringify(safe, null, 2),
      mimeType: "application/json; charset=utf-8",
      extension: ".json",
      metadata: {
        ...metadata,
        taskId: safe.taskId,
        conversationId: safe.conversationId,
        sourceRunId: safe.sourceRunId,
      },
    });
  }

  async cacheLogoThumbnail(sourcePath: string, projectId: string): Promise<ArtifactRecord | null> {
    try {
      const stat = await fs.stat(sourcePath);
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_LOGO_THUMBNAIL_BYTES) {
        return null;
      }
      const ext = sanitizeExtension(extname(sourcePath), ".png");
      const content = await fs.readFile(sourcePath);
      const artifactId = `logo_${sha256Hex(`${projectId}:${sourcePath}`).slice(0, 20)}`;
      return await this.put({
        id: artifactId,
        kind: "logo_thumbnail",
        content,
        mimeType: MIME_BY_EXT[ext] ?? "application/octet-stream",
        extension: ext,
        metadata: { projectId, sourcePath },
      });
    } catch {
      return null;
    }
  }

  async getRecord(artifactId: string): Promise<ArtifactRecord | null> {
    validateArtifactId(artifactId);
    const index = await this.ensureIndex();
    const rec = index.get(artifactId);
    return rec ? { ...rec } : null;
  }

  async resolvePath(artifactId: string): Promise<string | null> {
    const rec = await this.getRecord(artifactId);
    if (!rec) return null;
    return this.resolveSafePath(rec.relativePath);
  }

  async readBuffer(artifactId: string): Promise<Buffer | null> {
    const fullPath = await this.resolvePath(artifactId);
    if (!fullPath) return null;
    try {
      return await fs.readFile(fullPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async readText(artifactId: string): Promise<string | null> {
    const buf = await this.readBuffer(artifactId);
    return buf ? buf.toString("utf8") : null;
  }

  async prune(options?: {
    readonly maxAgeDays?: number | undefined;
    readonly maxTotalBytes?: number | undefined;
    readonly nowMs?: number | undefined;
    readonly preserveKinds?: ReadonlyArray<ArtifactKind> | undefined;
  }): Promise<{ readonly deletedCount: number; readonly reclaimedBytes: number }> {
    const maxAgeDays = options?.maxAgeDays ?? 30;
    const maxTotalBytes = options?.maxTotalBytes ?? Math.floor(this.maxTotalBytes * 0.8);
    const nowMs = options?.nowMs ?? Date.now();
    const preserveSet = new Set<ArtifactKind>(options?.preserveKinds ?? ["logo_thumbnail"]);
    const cutoffMs =
      Number.isFinite(maxAgeDays) && maxAgeDays > 0 ? nowMs - maxAgeDays * 86_400_000 : null;

    const index = await this.ensureIndex();
    const ordered = [...index.values()].sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
    let totalBytes = 0;
    for (const rec of ordered) totalBytes += rec.byteSize;

    let deletedCount = 0;
    let reclaimedBytes = 0;
    const dbOpen = Boolean(this.db && this.db.isOpen());

    for (const rec of ordered) {
      if (preserveSet.has(rec.kind)) continue;
      const createdMs = Date.parse(rec.createdAt);
      const expired = cutoffMs !== null && Number.isFinite(createdMs) && createdMs < cutoffMs;
      const overBudget = totalBytes > maxTotalBytes;
      if (!expired && !overBudget) continue;

      const fullPath = this.resolveSafePath(rec.relativePath);
      try {
        await fs.unlink(fullPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") continue;
      }
      index.delete(rec.id);
      if (dbOpen && this.db) {
        this.db.handle.prepare("DELETE FROM artifacts WHERE id = ?").run(rec.id);
      }
      totalBytes = Math.max(0, totalBytes - rec.byteSize);
      deletedCount += 1;
      reclaimedBytes += rec.byteSize;
    }

    if (deletedCount > 0 && !dbOpen) {
      await this.persistIndexFile(index);
    }
    return { deletedCount, reclaimedBytes };
  }

  async delete(artifactId: string): Promise<boolean> {
    validateArtifactId(artifactId);
    const index = await this.ensureIndex();
    const rec = index.get(artifactId);
    if (!rec) return false;
    const fullPath = this.resolveSafePath(rec.relativePath);
    try {
      await fs.unlink(fullPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    index.delete(artifactId);
    if (this.db && this.db.isOpen()) {
      this.db.handle.prepare("DELETE FROM artifacts WHERE id = ?").run(artifactId);
      return true;
    }
    await this.persistIndexFile(index);
    return true;
  }

  async list(kind?: ArtifactKind): Promise<ArtifactRecord[]> {
    const index = await this.ensureIndex();
    return [...index.values()]
      .filter((rec) => !kind || rec.kind === kind)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((rec) => ({ ...rec }));
  }
}
