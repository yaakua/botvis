// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import type {
  BotPackManifestV2,
  BotProfile,
  BotStarterPrompt,
  DataModel,
  DeveloperAppVersionsResponse,
  DeveloperAppWorkspaceStatus,
  DeveloperBundleSecretFinding,
  DeveloperWorkspaceBundlePreview,
  DeveloperWorkspaceCheckoutInput,
  DeveloperWorkspaceCheckoutResult,
  DeveloperWorkspaceGitStatus,
  DeveloperWorkspaceRelinkInput,
  DeveloperWorkspaceRelinkResult,
  DeveloperWorkspaceSyncInput,
  DeveloperWorkspaceSyncResult,
} from "@botvis/contracts";
import { getSecretExpirationInfo } from "@botvis/execution";
import { assertBotsExportable, isStoreProtectedBot } from "./botPackProtection.ts";
import { applyDataModels } from "./dataHubModels.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import { resolveRepoDir, resolveRuntimeDir } from "./goldenAppScaffold.ts";
import { createZipBuffer, parseZipBuffer, type ZipArchiveEntry } from "./zipArchive.ts";
import type { BotvisControlPlane } from "./runtime.ts";

export const APP_WORKSPACES_DIRNAME = "app-workspaces";
export const WORKSPACE_METADATA_FILE = "botvis-app-workspace.json";
export const STORE_LISTING_FILE = "store-listing.json";
export const SNAPSHOTS_DIRNAME = ".botvis-snapshots";

export const DEFAULT_MAX_SOURCE_ZIP_BYTES = 50 * 1024 * 1024;
export const DEFAULT_MAX_RELEASE_ZIP_BYTES = 100 * 1024 * 1024;
export const DEFAULT_MAX_FILES_PER_ZIP = 5_000;
const DEFAULT_MAX_SNAPSHOTS = 20;
const MAX_SECRET_SCAN_FILE_BYTES = 2 * 1024 * 1024;

const WORKSPACE_SLUG_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/u;

export const STANDARD_GITIGNORE_CONTENT = [
  "node_modules/",
  ".env",
  ".env.*",
  ".data/",
  "dist/",
  "build/",
  "out/",
  "releases/",
  "*.sqlite*",
  "*.db*",
  "*.log",
  ".DS_Store",
  ".botvis-snapshots/",
  "",
].join("\n");

export const BLACKLISTED_DIR_NAMES = new Set([
  ".git",
  ".svn",
  ".hg",
  "node_modules",
  ".pnpm-store",
  ".yarn",
  ".next",
  ".nuxt",
  ".astro",
  ".vite",
  ".turbo",
  ".parcel-cache",
  ".cache",
  "coverage",
  ".data",
  ".shadow-staging",
  ".botvis-snapshots",
  "tmp",
  "temp",
  "logs",
  "uploads",
  "__pycache__",
  ".venv",
  "venv",
]);

const SOURCE_EXTRA_EXCLUDED_DIRS = new Set(["dist", "build", "out", "releases"]);
const RELEASE_EXTRA_EXCLUDED_DIRS = new Set(["src", "tests", "__tests__"]);

const BLACKLISTED_FILE_RE =
  /^(?:\.env(?:\..+)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx|.*\.jks|.*\.keystore|.*\.sqlite.*|.*\.db|.*\.db-wal|.*\.db-shm|.*\.db-journal|.*\.log|\.DS_Store|Thumbs\.db|.*\.swp|.*\.bak|\.botvis-release\.json|npm-debug\.log.*)$/iu;

const ENV_DIR_RE = /^\.env(?:\..+)?$/iu;

const RELEASE_EXCLUDED_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/iu;

const SECRET_BLOCKING_RULES: ReadonlyArray<{
  readonly rule: string;
  readonly regex: RegExp;
  readonly message: string;
}> = [
  {
    rule: "API_KEY_SK",
    regex: /\bsk-[A-Za-z0-9_-]{16,}/g,
    message: "Hardcoded API key (sk-...) detected. Remove it and use Vault secrets instead.",
  },
  {
    rule: "GITHUB_PAT",
    regex: /\bghp_[A-Za-z0-9]{20,}/g,
    message: "Hardcoded GitHub personal access token (ghp_...) detected.",
  },
  {
    rule: "AWS_ACCESS_KEY",
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    message: "Hardcoded AWS access key ID (AKIA...) detected.",
  },
  {
    rule: "PRIVATE_KEY_BLOCK",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g,
    message: "Private key PEM block detected inside bundle.",
  },
];

const LOCAL_ABS_PATH_RE = /(?:\/Users\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\)/g;

const NON_TEXT_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".ico",
  ".bmp",
  ".mp4",
  ".webm",
  ".mov",
  ".mp3",
  ".wav",
  ".ogg",
  ".zip",
  ".gz",
  ".tar",
  ".7z",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".pdf",
  ".wasm",
  ".exe",
  ".bin",
  ".dylib",
  ".so",
  ".dll",
]);

export interface AppSourceWorkspaceOptions {
  readonly gitAvailableOverride?: boolean | undefined;
  readonly maxSourceBytes?: number | undefined;
  readonly maxReleaseBytes?: number | undefined;
  readonly maxFilesPerZip?: number | undefined;
  readonly maxSnapshots?: number | undefined;
}

export interface WorkspaceMetadataFile {
  readonly slug: string;
  readonly listingId: string | null;
  readonly linkedBotIds: string[];
  readonly baseVersion: string | null;
  readonly pendingArtifactVersion: string | null;
  readonly lastArtifactError: string | null;
  readonly updatedAt: string;
  readonly lastSnapshotAt?: string | null | undefined;
}

export interface BuiltDualBundles {
  readonly slug: string;
  readonly version: string;
  readonly sourceZip: Buffer;
  readonly sourceSha256: string;
  readonly sourceSizeBytes: number;
  readonly sourceFiles: ReadonlyArray<string>;
  readonly releaseZip: Buffer;
  readonly releaseSha256: string;
  readonly releaseSizeBytes: number;
  readonly releaseFiles: ReadonlyArray<string>;
  readonly includedSystems: ReadonlyArray<string>;
  readonly excludedCount: number;
  readonly secretScanPassed: boolean;
  readonly secretFindings: ReadonlyArray<DeveloperBundleSecretFinding>;
  readonly warnings: ReadonlyArray<DeveloperBundleSecretFinding>;
  readonly manifestSummary: Record<string, unknown>;
}

export interface PublishReleaseArtifactsResult {
  readonly ok: boolean;
  readonly skipped?: boolean | undefined;
  readonly reason?: string | undefined;
  readonly pendingRetry?: boolean | undefined;
  readonly secretScanBlocked?: boolean | undefined;
  readonly secretFindings?: ReadonlyArray<DeveloperBundleSecretFinding> | undefined;
  readonly error?: string | undefined;
  readonly sourceSha256?: string | undefined;
  readonly releaseSha256?: string | undefined;
  readonly sourceSizeBytes?: number | undefined;
  readonly releaseSizeBytes?: number | undefined;
  readonly commitHash?: string | null | undefined;
  readonly snapshotId?: string | null | undefined;
}

export interface RetryPendingArtifactsResult {
  readonly ok: boolean;
  readonly skipped?: boolean | undefined;
  readonly reason?: string | undefined;
  readonly workspace: DeveloperAppWorkspaceStatus;
  readonly sourceSha256?: string | undefined;
  readonly releaseSha256?: string | undefined;
  readonly sourceSizeBytes?: number | undefined;
  readonly releaseSizeBytes?: number | undefined;
  readonly secretScanBlocked?: boolean | undefined;
  readonly secretFindings?: ReadonlyArray<DeveloperBundleSecretFinding> | undefined;
  readonly error?: string | undefined;
}

interface StoredSkillEntry {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly content: string;
}

function sha256Hex(buf: Buffer | string): string {
  return NodeCrypto.createHash("sha256").update(buf).digest("hex");
}

function slugifySegment(raw: string, fallback = "item"): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64);
  return cleaned || fallback;
}

export function sanitizeWorkspaceSlug(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) {
    throw new ValidationError(`Invalid workspace slug "${raw}"`);
  }
  if (!WORKSPACE_SLUG_RE.test(trimmed)) {
    throw new ValidationError(
      `Invalid workspace slug "${raw}": must match ${WORKSPACE_SLUG_RE.source}`,
    );
  }
  return trimmed;
}

/**
 * Source hosting applies ONLY when connected to a Botvis account with
 * `developer` or `admin` role. Regular local Bots never trigger cloud hosting.
 */
export function shouldManageSourceHosting(cp: BotvisControlPlane): boolean {
  const account = cp.gateway.getAccountState();
  if (!account.connected) return false;
  const role = account.role ?? account.user?.role;
  return role === "developer" || role === "admin" || Boolean(account.user?.isAdmin);
}

function isBlacklistedRelativePath(
  relPath: string,
  mode: "common" | "source" | "release",
): boolean {
  const normalized = relPath.replace(/\\/gu, "/").replace(/^\/+/u, "");
  if (!normalized) return false;
  const segments = normalized.split("/").filter(Boolean);
  for (let i = 0; i < segments.length; i += 1) {
    const segLower = segments[i]!.toLowerCase();
    const nextLower = segments[i + 1]?.toLowerCase();
    if (BLACKLISTED_DIR_NAMES.has(segLower)) return true;
    if (i < segments.length - 1 && ENV_DIR_RE.test(segLower)) return true;
    if (segLower === "target" && nextLower === "debug") return true;
    if (i < segments.length - 1) {
      if (mode === "source" && SOURCE_EXTRA_EXCLUDED_DIRS.has(segLower)) return true;
      if (mode === "release" && RELEASE_EXTRA_EXCLUDED_DIRS.has(segLower)) return true;
    }
  }
  const base = segments[segments.length - 1]!;
  const baseLower = base.toLowerCase();
  if (BLACKLISTED_FILE_RE.test(base)) return true;
  if (mode === "source" && SOURCE_EXTRA_EXCLUDED_DIRS.has(baseLower)) return true;
  if (
    mode === "release" &&
    (RELEASE_EXTRA_EXCLUDED_DIRS.has(baseLower) || RELEASE_EXCLUDED_FILE_RE.test(base))
  ) {
    return true;
  }
  return false;
}

function assertSafeZipArchiveEntries(buffer: Buffer): void {
  if (buffer.length < 22) {
    throw new ValidationError("Invalid ZIP archive: file too small");
  }
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new ValidationError("Invalid ZIP archive: missing EOCD record");
  }
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);
  let ptr = centralDirOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > buffer.length || buffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new ValidationError("Invalid ZIP archive: corrupt central directory header");
    }
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const rawName = buffer.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8");
    ptr += 46 + nameLen + extraLen + commentLen;

    if (
      rawName.includes("\0") ||
      rawName.startsWith("/") ||
      rawName.startsWith("\\") ||
      /^[A-Za-z]:/u.test(rawName)
    ) {
      throw new ValidationError(`Unsafe ZIP entry path rejected: "${rawName}"`);
    }
    const normalized = rawName.replace(/\\/gu, "/");
    const parts = normalized.split("/");
    if (parts.some((part) => part === "..")) {
      throw new ValidationError(`Path traversal ZIP entry rejected: "${rawName}"`);
    }
  }
}

function isLikelyTextEntry(entryName: string, data: Buffer): boolean {
  if (data.length > MAX_SECRET_SCAN_FILE_BYTES) return false;
  const ext = NodePath.extname(entryName).toLowerCase();
  if (NON_TEXT_EXTENSIONS.has(ext)) return false;
  const probeLen = Math.min(data.length, 8192);
  for (let i = 0; i < probeLen; i += 1) {
    if (data[i] === 0) return false;
  }
  return true;
}

function formatSkillMarkdown(skill: {
  readonly name: string;
  readonly description: string;
  readonly content: string;
}): string {
  const header = [
    "---",
    `name: ${JSON.stringify(skill.name)}`,
    `description: ${JSON.stringify(skill.description ?? "")}`,
    "---",
    "",
  ].join("\n");
  return `${header}${skill.content.trimEnd()}\n`;
}

function parseSkillMarkdown(slug: string, raw: string): StoredSkillEntry {
  const normalized = raw.replace(/\r\n/gu, "\n");
  if (!normalized.startsWith("---\n")) {
    return { slug, name: slug, description: "", content: normalized.trim() };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx === -1) {
    return { slug, name: slug, description: "", content: normalized.trim() };
  }
  const frontmatter = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 5).replace(/^\n/u, "");
  let name = slug;
  let description = "";
  for (const line of frontmatter.split("\n")) {
    const match = /^([a-zA-Z0-9_-]+):\s*(.*)$/u.exec(line.trim());
    if (!match) continue;
    const key = match[1]!;
    let value = match[2]!.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      try {
        value =
          key === "name" || key === "description" ? String(JSON.parse(value)) : value.slice(1, -1);
      } catch {
        value = value.slice(1, -1);
      }
    }
    if (key === "name" && value) name = value;
    if (key === "description") description = value;
  }
  return { slug, name, description, content: body.trimEnd() };
}

function formatBytesMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function topLargestFilesSummary(entries: ReadonlyArray<ZipArchiveEntry>): string {
  return [...entries]
    .sort((a, b) => b.data.length - a.data.length)
    .slice(0, 5)
    .map((e) => `${e.name} (${formatBytesMb(e.data.length)})`)
    .join(", ");
}

function sortZipEntries(entries: ZipArchiveEntry[]): ZipArchiveEntry[] {
  const byName = new Map<string, ZipArchiveEntry>();
  for (const entry of entries) {
    byName.set(entry.name, entry);
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function copyFilteredDir(
  srcDir: string,
  dstDir: string,
  mode: "common" | "source" | "release",
  excludedCounter?: { count: number },
): number {
  if (!NodeFS.existsSync(srcDir)) return 0;
  let copied = 0;
  const walk = (currSrc: string, currDst: string, relBase: string) => {
    NodeFS.mkdirSync(currDst, { recursive: true });
    for (const item of NodeFS.readdirSync(currSrc, { withFileTypes: true })) {
      const rel = relBase ? `${relBase}/${item.name}` : item.name;
      if (isBlacklistedRelativePath(rel, mode)) {
        if (excludedCounter) excludedCounter.count += 1;
        continue;
      }
      const absSrc = NodePath.join(currSrc, item.name);
      const absDst = NodePath.join(currDst, item.name);
      if (item.isDirectory()) {
        if (
          mode === "common" &&
          item.name === "target" &&
          NodeFS.existsSync(NodePath.join(absSrc, "debug"))
        ) {
          // Copy non-debug children while skipping target/debug
          walk(absSrc, absDst, rel);
          continue;
        }
        walk(absSrc, absDst, rel);
      } else if (item.isFile()) {
        NodeFS.mkdirSync(NodePath.dirname(absDst), { recursive: true });
        NodeFS.copyFileSync(absSrc, absDst);
        copied += 1;
      }
    }
  };
  walk(srcDir, dstDir, "");
  return copied;
}

function collectFilteredDirEntries(
  srcDir: string,
  archivePrefix: string,
  mode: "source" | "release",
  out: ZipArchiveEntry[],
  excludedCounter: { count: number; bytes: number },
): number {
  if (!NodeFS.existsSync(srcDir)) return 0;
  let collected = 0;
  const walk = (currDir: string, relBase: string) => {
    const items = NodeFS.readdirSync(currDir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const item of items) {
      const rel = relBase ? `${relBase}/${item.name}` : item.name;
      if (item.isDirectory()) {
        const lowerName = item.name.toLowerCase();
        const lowerRel = rel.toLowerCase();
        if (
          BLACKLISTED_DIR_NAMES.has(lowerName) ||
          ENV_DIR_RE.test(lowerName) ||
          (mode === "source" && SOURCE_EXTRA_EXCLUDED_DIRS.has(lowerName)) ||
          (mode === "release" && RELEASE_EXTRA_EXCLUDED_DIRS.has(lowerName)) ||
          lowerRel === "target/debug" ||
          lowerRel.endsWith("/target/debug")
        ) {
          excludedCounter.count += 1;
          continue;
        }
        walk(NodePath.join(currDir, item.name), rel);
      } else if (item.isFile()) {
        if (isBlacklistedRelativePath(rel, mode)) {
          excludedCounter.count += 1;
          continue;
        }
        excludedCounter.bytes += NodeFS.statSync(NodePath.join(currDir, item.name)).size;
        if (excludedCounter.bytes > 256 * 1024 * 1024)
          throw new ValidationError("Expanded bundle exceeds 256 MiB");
        const fullArchivePath = archivePrefix ? `${archivePrefix}/${rel}` : rel;
        out.push({
          name: fullArchivePath,
          data: NodeFS.readFileSync(NodePath.join(currDir, item.name)),
        });
        collected += 1;
      }
    }
  };
  walk(srcDir, "");
  return collected;
}

function sanitizeLocalPathsInObject<T>(value: T): T {
  if (typeof value === "string") {
    return value.replace(LOCAL_ABS_PATH_RE, "<HOME>/") as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLocalPathsInObject(item)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "rootDir" || k === "databaseSecretKey" || k === "mcpTokenSecretKey") {
        continue;
      }
      out[k] = sanitizeLocalPathsInObject(v);
    }
    return out as T;
  }
  return value;
}

function readJsonIfExists<T>(filePath: string): T | null {
  if (!NodeFS.existsSync(filePath)) return null;
  try {
    return JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJsonFile(filePath: string, data: unknown): void {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function formatSnapshotTimestamp(date: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}-${pad(date.getUTCMilliseconds(), 3)}`;
}

export class AppSourceWorkspaceService {
  private readonly cp: BotvisControlPlane;
  private readonly options: AppSourceWorkspaceOptions;
  private cachedGitAvailable: boolean | null = null;

  constructor(cp: BotvisControlPlane, options?: AppSourceWorkspaceOptions) {
    this.cp = cp;
    this.options = options ?? {};
  }

  getWorkspacesRoot(): string {
    return NodePath.join(this.cp.dataDirLayout.dataDir, APP_WORKSPACES_DIRNAME);
  }

  getWorkspaceDir(slug: string): string {
    const safeSlug = sanitizeWorkspaceSlug(slug);
    const root = NodePath.resolve(this.getWorkspacesRoot());
    const resolved = NodePath.resolve(root, safeSlug);
    if (!resolved.startsWith(`${root}${NodePath.sep}`)) {
      throw new ValidationError(`Workspace path escapes managed root for slug "${slug}"`);
    }
    return resolved;
  }

  detectGitAvailable(): boolean {
    if (typeof this.options.gitAvailableOverride === "boolean") {
      return this.options.gitAvailableOverride;
    }
    if (this.cachedGitAvailable !== null) {
      return this.cachedGitAvailable;
    }
    try {
      NodeChildProcess.execFileSync("git", ["--version"], {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 5_000,
      });
      this.cachedGitAvailable = true;
    } catch {
      this.cachedGitAvailable = false;
    }
    return this.cachedGitAvailable;
  }

  private runGit(cwd: string, args: ReadonlyArray<string>): string {
    return NodeChildProcess.execFileSync("git", [...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
    }).trim();
  }

  private ensureGitRepo(workspaceDir: string): void {
    NodeFS.mkdirSync(workspaceDir, { recursive: true });
    if (!NodeFS.existsSync(NodePath.join(workspaceDir, ".git"))) {
      try {
        this.runGit(workspaceDir, ["init", "-b", "main"]);
      } catch {
        this.runGit(workspaceDir, ["init"]);
      }
    }
    const ensureConfig = (key: string, fallback: string) => {
      try {
        const val = this.runGit(workspaceDir, ["config", "--local", "--get", key]);
        if (val) return;
      } catch {
        // Not configured yet
      }
      this.runGit(workspaceDir, ["config", "--local", key, fallback]);
    };
    ensureConfig("user.name", "Botvis Developer");
    ensureConfig("user.email", "developer@local.botvis.dev");
  }

  private ensureGitignore(workspaceDir: string): void {
    const gitignorePath = NodePath.join(workspaceDir, ".gitignore");
    if (!NodeFS.existsSync(gitignorePath)) {
      NodeFS.writeFileSync(gitignorePath, STANDARD_GITIGNORE_CONTENT, "utf8");
    }
  }

  private readMetadata(workspaceDir: string, fallbackSlug: string): WorkspaceMetadataFile {
    const parsed = readJsonIfExists<Partial<WorkspaceMetadataFile>>(
      NodePath.join(workspaceDir, WORKSPACE_METADATA_FILE),
    );
    return {
      slug: sanitizeWorkspaceSlug(typeof parsed?.slug === "string" ? parsed.slug : fallbackSlug),
      listingId:
        typeof parsed?.listingId === "string" && parsed.listingId.trim()
          ? parsed.listingId.trim()
          : null,
      linkedBotIds: Array.isArray(parsed?.linkedBotIds)
        ? [...new Set(parsed.linkedBotIds.map((id) => String(id).trim()).filter(Boolean))]
        : [],
      baseVersion:
        typeof parsed?.baseVersion === "string" && parsed.baseVersion.trim()
          ? parsed.baseVersion.trim()
          : null,
      pendingArtifactVersion:
        typeof parsed?.pendingArtifactVersion === "string" && parsed.pendingArtifactVersion.trim()
          ? parsed.pendingArtifactVersion.trim()
          : null,
      lastArtifactError:
        typeof parsed?.lastArtifactError === "string" && parsed.lastArtifactError.trim()
          ? parsed.lastArtifactError.trim()
          : null,
      updatedAt:
        typeof parsed?.updatedAt === "string" && parsed.updatedAt.trim()
          ? parsed.updatedAt.trim()
          : this.cp.nowDate().toISOString(),
      lastSnapshotAt:
        typeof parsed?.lastSnapshotAt === "string" && parsed.lastSnapshotAt.trim()
          ? parsed.lastSnapshotAt.trim()
          : null,
    };
  }

  private writeMetadata(workspaceDir: string, meta: WorkspaceMetadataFile): void {
    writeJsonFile(NodePath.join(workspaceDir, WORKSPACE_METADATA_FILE), {
      slug: meta.slug,
      listingId: meta.listingId,
      linkedBotIds: [...meta.linkedBotIds],
      baseVersion: meta.baseVersion,
      pendingArtifactVersion: meta.pendingArtifactVersion,
      lastArtifactError: meta.lastArtifactError,
      updatedAt: meta.updatedAt,
      ...(meta.lastSnapshotAt ? { lastSnapshotAt: meta.lastSnapshotAt } : {}),
    });
  }

  private resolveLatestSnapshotAt(
    workspaceDir: string,
    meta: WorkspaceMetadataFile,
  ): string | null {
    const snapshotsDir = NodePath.join(workspaceDir, SNAPSHOTS_DIRNAME);
    if (NodeFS.existsSync(snapshotsDir)) {
      const dirs = NodeFS.readdirSync(snapshotsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort((a, b) => b.localeCompare(a));
      if (dirs.length > 0) {
        const snapMeta = readJsonIfExists<{ timestamp?: string }>(
          NodePath.join(snapshotsDir, dirs[0]!, "snapshot.json"),
        );
        if (snapMeta?.timestamp) return snapMeta.timestamp;
        return dirs[0]!;
      }
    }
    return meta.lastSnapshotAt ?? null;
  }

  private saveSnapshot(
    workspaceDir: string,
    message: string,
    tagVersion?: string | undefined,
  ): { readonly snapshotId: string; readonly timestamp: string } {
    const now = this.cp.nowDate();
    const snapshotId = formatSnapshotTimestamp(now);
    const timestamp = now.toISOString();
    const snapshotsRoot = NodePath.join(workspaceDir, SNAPSHOTS_DIRNAME);
    const snapDir = NodePath.join(snapshotsRoot, snapshotId);
    NodeFS.mkdirSync(snapDir, { recursive: true });
    copyFilteredDir(workspaceDir, NodePath.join(snapDir, "files"), "common");
    writeJsonFile(NodePath.join(snapDir, "snapshot.json"), {
      snapshotId,
      timestamp,
      message,
      ...(tagVersion ? { tagVersion } : {}),
    });
    const maxSnapshots = this.options.maxSnapshots ?? DEFAULT_MAX_SNAPSHOTS;
    const allDirs = NodeFS.readdirSync(snapshotsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a));
    for (const stale of allDirs.slice(maxSnapshots)) {
      NodeFS.rmSync(NodePath.join(snapshotsRoot, stale), { recursive: true, force: true });
    }
    return { snapshotId, timestamp };
  }

  private async commitOrSnapshot(
    workspaceDir: string,
    opts: { readonly commitMessage?: string | undefined; readonly tagVersion?: string | undefined },
  ): Promise<{
    readonly committed: boolean;
    readonly commitHash: string | null;
    readonly snapshotId: string | null;
    readonly gitAvailable: boolean;
  }> {
    this.ensureGitignore(workspaceDir);
    const message =
      opts.commitMessage?.trim() || `chore(${NodePath.basename(workspaceDir)}): sync workspace`;
    const cleanTag = opts.tagVersion?.trim().replace(/^v/iu, "") || undefined;

    if (!this.detectGitAvailable()) {
      try {
        return await (
          await import("./workspaceGit.ts")
        ).record(workspaceDir, message, cleanTag ? "v" + cleanTag : undefined);
      } catch (error) {
        this.saveSnapshot(workspaceDir, message, cleanTag);
        throw error;
      }
    }
    this.ensureGitRepo(workspaceDir);
    this.runGit(workspaceDir, ["add", "-A"]);
    const statusOutput = this.runGit(workspaceDir, ["status", "--porcelain"]);
    let committed = false;
    if (statusOutput.length > 0) {
      this.runGit(workspaceDir, ["commit", "-m", message]);
      committed = true;
    }
    let commitHash: string | null = null;
    try {
      commitHash = this.runGit(workspaceDir, ["rev-parse", "--short", "HEAD"]) || null;
    } catch {
      commitHash = null;
    }
    if (cleanTag && commitHash) {
      if (!this.runGit(workspaceDir, ["tag", "--list", `v${cleanTag}`]))
        this.runGit(workspaceDir, ["tag", `v${cleanTag}`]);
    }
    return {
      committed,
      commitHash,
      snapshotId: null,
      gitAvailable: true,
    };
  }

  async getGitStatus(slug: string): Promise<DeveloperWorkspaceGitStatus> {
    const safeSlug = sanitizeWorkspaceSlug(slug);
    const workspaceDir = this.getWorkspaceDir(safeSlug);
    const engine = this.detectGitAvailable() ? "system" : "builtin";
    const meta = NodeFS.existsSync(workspaceDir) ? this.readMetadata(workspaceDir, safeSlug) : null;
    const lastSnapshotAt =
      meta && NodeFS.existsSync(workspaceDir)
        ? this.resolveLatestSnapshotAt(workspaceDir, meta)
        : null;

    if (!NodeFS.existsSync(NodePath.join(workspaceDir, ".git"))) {
      return {
        gitAvailable: true,
        engine,
        initialized: false,
        branch: null,
        headCommit: null,
        headTag: null,
        dirtyFileCount: 0,
        changedFiles: [],
        lastSnapshotAt,
      };
    }

    if (engine === "builtin")
      return {
        gitAvailable: true,
        engine,
        initialized: true,
        lastSnapshotAt,
        ...(await (await import("./workspaceGit.ts")).status(workspaceDir)),
      };
    let branch: string | null = null;
    try {
      branch = this.runGit(workspaceDir, ["branch", "--show-current"]) || null;
      if (!branch) {
        const ref = this.runGit(workspaceDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
        branch = ref && ref !== "HEAD" ? ref : null;
      }
    } catch {
      branch = null;
    }

    let headCommit: string | null = null;
    try {
      headCommit = this.runGit(workspaceDir, ["rev-parse", "--short", "HEAD"]) || null;
    } catch {
      headCommit = null;
    }

    let headTag: string | null = null;
    if (headCommit) {
      try {
        headTag =
          this.runGit(workspaceDir, ["describe", "--tags", "--exact-match", "HEAD"]) || null;
      } catch {
        headTag = null;
      }
    }

    let changedFiles: string[] = [];
    try {
      const porcelain = this.runGit(workspaceDir, ["status", "--porcelain"]);
      if (porcelain) {
        changedFiles = porcelain
          .split(/\r?\n/u)
          .map((line) => line.slice(3).trim())
          .filter(Boolean);
      }
    } catch {
      changedFiles = [];
    }

    return {
      gitAvailable: true,
      initialized: true,
      engine,
      branch,
      headCommit,
      headTag,
      dirtyFileCount: changedFiles.length,
      changedFiles,
      lastSnapshotAt,
    };
  }

  workspaceInfo(safeSlug: string): Omit<DeveloperAppWorkspaceStatus, "git"> {
    const workspaceDir = this.getWorkspaceDir(safeSlug);
    const meta = this.readMetadata(workspaceDir, safeSlug);
    const storeLinks = this.cp.gateway.getLocalBotStoreLinks();
    const publishedLinkedIds = storeLinks
      .filter((link) => link.role === "published" && link.slug === safeSlug)
      .map((link) => link.botId);

    const candidateBotIds = [...new Set([...meta.linkedBotIds, ...publishedLinkedIds])];
    const existingBots = candidateBotIds
      .map((botId) => this.cp.store.getBot(botId))
      .filter((bot): bot is BotProfile => Boolean(bot));

    return {
      slug: safeSlug,
      listingId: meta.listingId,
      workspaceDir,
      linkedBotIds: existingBots.map((bot) => bot.id),
      linkedBotNames: existingBots.map((bot) => bot.name),
      linked: existingBots.length > 0,
      latestVersion: meta.baseVersion,
      pendingArtifactVersion: meta.pendingArtifactVersion,
      lastArtifactError: meta.lastArtifactError,

      updatedAt: meta.updatedAt,
    };
  }

  private async buildWorkspaceStatus(slug: string): Promise<DeveloperAppWorkspaceStatus> {
    return { ...this.workspaceInfo(slug), git: await this.getGitStatus(slug) };
  }

  async listWorkspaces(): Promise<DeveloperAppWorkspaceStatus[]> {
    const root = this.getWorkspacesRoot();
    if (!NodeFS.existsSync(root)) return [];
    const out: DeveloperAppWorkspaceStatus[] = [];
    for (const entry of NodeFS.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (!WORKSPACE_SLUG_RE.test(entry.name)) continue;
      const dir = NodePath.join(root, entry.name);
      if (!NodeFS.existsSync(NodePath.join(dir, WORKSPACE_METADATA_FILE))) continue;
      out.push(await this.buildWorkspaceStatus(entry.name));
    }
    return out.sort((a, b) => a.slug.localeCompare(b.slug));
  }

  async getWorkspace(slug: string): Promise<DeveloperAppWorkspaceStatus> {
    const safeSlug = sanitizeWorkspaceSlug(slug);
    const workspaceDir = this.getWorkspaceDir(safeSlug);
    if (!NodeFS.existsSync(workspaceDir)) {
      throw new NotFoundError(`Developer workspace "${safeSlug}" not found`);
    }
    return this.buildWorkspaceStatus(safeSlug);
  }

  private collectBotDataModels(botId: string, manifest?: BotPackManifestV2): DataModel[] {
    if (manifest?.dataModels && manifest.dataModels.length > 0) {
      return [...manifest.dataModels];
    }
    try {
      const catalog = this.cp.assetHub.executeData("list_spaces", {}, botId) as {
        spaces?: Array<{
          id: string;
          tables?: Array<{
            id: string;
            name: string;
            system?: boolean;
            fields?: DataModel["fields"];
          }>;
        }>;
      };
      const collected: DataModel[] = [];
      for (const space of catalog.spaces ?? []) {
        for (const table of space.tables ?? []) {
          if (table.system || !table.fields?.length) continue;
          if (collected.some((m) => m.id === table.id)) continue;
          collected.push({
            id: table.id,
            name: table.name,
            access: "write",
            version: 1,
            fields: table.fields,
          });
        }
      }
      return collected;
    } catch {
      return [];
    }
  }

  private exportBotsIntoWorkspace(
    workspaceDir: string,
    slug: string,
    bots: ReadonlyArray<BotProfile>,
    opts: {
      readonly listingId?: string | null | undefined;
      readonly version?: string | null | undefined;
      readonly manifest?: BotPackManifestV2 | undefined;
    },
  ): WorkspaceMetadataFile {
    NodeFS.mkdirSync(workspaceDir, { recursive: true });
    this.ensureGitignore(workspaceDir);

    const existingMeta = this.readMetadata(workspaceDir, slug);
    const existingListing = readJsonIfExists<Record<string, unknown>>(
      NodePath.join(workspaceDir, STORE_LISTING_FILE),
    );
    const primary = bots[0];
    const manifest = opts.manifest;

    const listingData: Record<string, unknown> = {
      ...existingListing,
      slug,
      name: manifest?.name ?? existingListing?.name ?? primary?.name ?? slug,
      customRoleLabel:
        manifest?.customRoleLabel ??
        existingListing?.customRoleLabel ??
        primary?.customRoleLabel ??
        (bots.length > 1 ? "Suite" : "Bot"),
      avatar: manifest?.avatar ?? existingListing?.avatar ?? primary?.avatar ?? "sparkles",
      category: manifest?.category ?? existingListing?.category ?? "general",
      description:
        manifest?.description ?? existingListing?.description ?? primary?.description ?? "",
      overview:
        manifest?.overview ??
        existingListing?.overview ??
        manifest?.description ??
        primary?.description ??
        "",
      version:
        opts.version ??
        manifest?.version ??
        existingListing?.version ??
        existingMeta.baseVersion ??
        "1.0.0",
      highlights: manifest?.highlights ?? existingListing?.highlights ?? [],
      starterPrompts:
        manifest?.bots?.[0]?.starterPrompts ??
        existingListing?.starterPrompts ??
        primary?.starterPrompts ??
        [],
      ...(manifest?.i18n ? { i18n: manifest.i18n } : {}),
      ...(manifest?.supportedLocales ? { supportedLocales: manifest.supportedLocales } : {}),
      ...(manifest?.tags ? { tags: manifest.tags } : {}),
      ...(manifest?.demoVideo ? { demoVideo: manifest.demoVideo } : {}),
      ...(manifest?.recommendedModelHint
        ? { recommendedModelHint: manifest.recommendedModelHint }
        : {}),
    };
    writeJsonFile(
      NodePath.join(workspaceDir, STORE_LISTING_FILE),
      sanitizeLocalPathsInObject(listingData),
    );

    const membersRoot = NodePath.join(workspaceDir, "members");
    const preservedManagedFiles = new Map<string, string>();
    if (NodeFS.existsSync(membersRoot)) {
      for (const existingMember of NodeFS.readdirSync(membersRoot, { withFileTypes: true })) {
        if (!existingMember.isDirectory()) continue;
        const mfDir = NodePath.join(membersRoot, existingMember.name, "managed-files");
        if (NodeFS.existsSync(mfDir)) {
          const tempBackup = NodePath.join(
            workspaceDir,
            ".botvis-managed-backup-" + existingMember.name,
          );
          NodeFS.rmSync(tempBackup, { recursive: true, force: true });
          copyFilteredDir(mfDir, tempBackup, "common");
          preservedManagedFiles.set(existingMember.name, tempBackup);
        }
      }
    }
    NodeFS.rmSync(membersRoot, { recursive: true, force: true });
    NodeFS.mkdirSync(membersRoot, { recursive: true });

    const usedKeys = new Set<string>();
    const exportedSystemSlugs = new Set<string>();
    const systemsRoot = NodePath.join(workspaceDir, "systems");

    for (const [idx, bot] of bots.entries()) {
      let logicalKey = slugifySegment(
        bot.packLogicalKey || (bots.length === 1 ? "main" : bot.name),
        `member-${idx + 1}`,
      );
      if (usedKeys.has(logicalKey)) {
        logicalKey = `${logicalKey}-${idx + 1}`;
      }
      usedKeys.add(logicalKey);

      const memberDir = NodePath.join(membersRoot, logicalKey);
      NodeFS.mkdirSync(memberDir, { recursive: true });

      const profilePayload = sanitizeLocalPathsInObject({
        logicalKey,
        name: bot.name,
        customRoleLabel: bot.customRoleLabel ?? null,
        avatar: bot.avatar ?? null,
        description: bot.description ?? "",
        chatIntro: bot.chatIntro ?? null,
        starterPrompts: bot.starterPrompts ?? [],
        role: bot.role ?? null,
        permissionMode: bot.permissionMode ?? "approval_required",
        toolWhitelist: bot.toolWhitelist ?? [],
        tags: (bot.tags ?? []).filter((t) => !t.startsWith("pack-instance:")),
        enabledConnectorSlots: bot.enabledConnectorSlots ?? [],
        ...(bot.capabilityModelOverrides
          ? { capabilityModelOverrides: bot.capabilityModelOverrides }
          : {}),
        ...(bot.guardrails ? { guardrails: bot.guardrails } : {}),
        ...(bot.uiSurface ? { uiSurface: bot.uiSurface } : {}),
        defaultProvider: bot.defaultProvider ?? null,
        defaultModel: bot.defaultModel ?? null,
        tapFirstInteractive: bot.tapFirstInteractive ?? false,
      });
      writeJsonFile(NodePath.join(memberDir, "profile.json"), profilePayload);

      const instructionsText = (bot.instructions ?? "").trimEnd();
      NodeFS.writeFileSync(
        NodePath.join(memberDir, "instructions.md"),
        instructionsText ? `${instructionsText}\n` : "",
        "utf8",
      );

      const skillsDir = NodePath.join(memberDir, "skills");
      NodeFS.mkdirSync(skillsDir, { recursive: true });
      const skills = this.cp.store.governance.listBotSkills(bot.id).filter((s) => s.enabled);
      const usedSkillSlugs = new Set<string>();
      for (const sk of skills) {
        let skSlug = slugifySegment(sk.name, "skill");
        if (usedSkillSlugs.has(skSlug)) {
          skSlug = `${skSlug}-${usedSkillSlugs.size + 1}`;
        }
        usedSkillSlugs.add(skSlug);
        const skDir = NodePath.join(skillsDir, skSlug);
        NodeFS.mkdirSync(skDir, { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(skDir, "SKILL.md"),
          formatSkillMarkdown({
            name: sk.name,
            description: sk.description ?? "",
            content: sk.content,
          }),
          "utf8",
        );
      }

      const managedFilesDir = NodePath.join(memberDir, "managed-files");
      NodeFS.mkdirSync(managedFilesDir, { recursive: true });
      let copiedManagedFromPack = false;
      if (bot.packInstanceId && bot.packLogicalKey) {
        const srcManaged = NodePath.join(
          this.cp.dataDirLayout.packsDir,
          bot.packInstanceId,
          "managed",
          bot.packLogicalKey,
        );
        if (NodeFS.existsSync(srcManaged)) {
          copyFilteredDir(srcManaged, managedFilesDir, "common");
          copiedManagedFromPack = true;
        }
      }
      const backupManaged = preservedManagedFiles.get(logicalKey);
      if (backupManaged) {
        if (!copiedManagedFromPack) {
          copyFilteredDir(backupManaged, managedFilesDir, "common");
        }
        NodeFS.rmSync(backupManaged, { recursive: true, force: true });
        preservedManagedFiles.delete(logicalKey);
      }

      const schedules = this.cp.store.schedules.listSchedules(bot.id).map((sc) => ({
        name: sc.name,
        cron: sc.cron,
        timezone: sc.timezone,
        promptTemplate: sc.promptTemplate,
        notifyPolicy: sc.notifyPolicy,
      }));
      writeJsonFile(NodePath.join(memberDir, "schedules.json"), schedules);

      let webhooks: Array<Record<string, unknown>> = [];
      if (bot.packInstanceId) {
        const whFile = NodePath.join(
          this.cp.dataDirLayout.packsDir,
          bot.packInstanceId,
          "webhooks.json",
        );
        const parsedWh = readJsonIfExists<Array<Record<string, unknown>>>(whFile);
        if (Array.isArray(parsedWh)) {
          webhooks = parsedWh
            .filter((wh) => !wh.botId || wh.botId === bot.id)
            .map(({ id: _id, botId: _botId, ...rest }) => rest);
        }
      }
      writeJsonFile(NodePath.join(memberDir, "webhooks.json"), webhooks);

      const quickCommands = this.cp.store.quickCommands
        .listCommands({ scope: "bot", botId: bot.id })
        .map((qc) => ({
          name: qc.name,
          description: qc.description ?? null,
          command: qc.command,
          category: qc.category,
          confirmBeforeRun: qc.confirmBeforeRun,
        }));
      writeJsonFile(NodePath.join(memberDir, "quick-commands.json"), quickCommands);

      const dataModels = this.collectBotDataModels(bot.id, idx === 0 ? manifest : undefined);
      writeJsonFile(NodePath.join(memberDir, "data-models.json"), dataModels);

      // Managed systems
      const ownedSystems = this.cp.managedSystems.listSystems({ botId: bot.id });
      for (const sys of ownedSystems) {
        exportedSystemSlugs.add(sys.slug);
        const sysDst = NodePath.join(systemsRoot, sys.slug);
        NodeFS.mkdirSync(sysDst, { recursive: true });
        const repoSrc = resolveRepoDir(sys.rootDir);
        const runtimeSrc = resolveRuntimeDir(sys.rootDir);
        const manifestSrc = NodePath.join(repoSrc, "botvis-app.json");
        const runtimeManifestSrc = NodePath.join(runtimeSrc, "botvis-app.json");
        if (NodeFS.existsSync(manifestSrc)) {
          NodeFS.copyFileSync(manifestSrc, NodePath.join(sysDst, "botvis-app.json"));
        } else if (NodeFS.existsSync(runtimeManifestSrc)) {
          NodeFS.copyFileSync(runtimeManifestSrc, NodePath.join(sysDst, "botvis-app.json"));
        } else {
          writeJsonFile(NodePath.join(sysDst, "botvis-app.json"), {
            slug: sys.slug,
            name: sys.name,
            description: sys.description ?? "",
            stack: sys.stack,
            schema: sys.schemaName,
            buildCommand: sys.buildCommand,
            startCommand: sys.startCommand,
            healthPath: sys.healthPath,
            mcpPath: sys.mcpPath,
            lanExposed: false,
            embeddable: sys.embeddable,
            autoStart: sys.autoStart,
          });
        }
        const migSrc = NodeFS.existsSync(NodePath.join(repoSrc, "migrations"))
          ? NodePath.join(repoSrc, "migrations")
          : NodePath.join(runtimeSrc, "migrations");
        if (NodeFS.existsSync(migSrc)) {
          const migDst = NodePath.join(sysDst, "migrations");
          NodeFS.rmSync(migDst, { recursive: true, force: true });
          copyFilteredDir(migSrc, migDst, "source");
        }
        if (NodeFS.existsSync(repoSrc)) {
          const repoDst = NodePath.join(sysDst, "repo");
          NodeFS.rmSync(repoDst, { recursive: true, force: true });
          copyFilteredDir(repoSrc, repoDst, "source");
        }
      }
    }

    for (const staleBackup of preservedManagedFiles.values()) {
      NodeFS.rmSync(staleBackup, { recursive: true, force: true });
    }

    if (exportedSystemSlugs.size === 0 && NodeFS.existsSync(systemsRoot)) {
      // Keep any systems already checked out inside the workspace if none live in managedSystems.
    }

    const updatedMeta: WorkspaceMetadataFile = {
      ...existingMeta,
      slug,
      listingId: opts.listingId !== undefined ? opts.listingId : existingMeta.listingId,
      linkedBotIds: bots.map((b) => b.id),
      baseVersion: opts.version ?? existingMeta.baseVersion,
      updatedAt: this.cp.nowDate().toISOString(),
    };
    this.writeMetadata(workspaceDir, updatedMeta);
    return updatedMeta;
  }

  async syncWorkspace(
    slug: string,
    input?: DeveloperWorkspaceSyncInput,
  ): Promise<DeveloperWorkspaceSyncResult> {
    const safeSlug = sanitizeWorkspaceSlug(slug);
    return this.withWorkspaceWrite(safeSlug, async () => {
      const workspaceDir = this.getWorkspaceDir(safeSlug);
      NodeFS.mkdirSync(workspaceDir, { recursive: true });
      this.ensureGitignore(workspaceDir);

      await this.assertCleanWorkspace(workspaceDir);
      const existingMeta = this.readMetadata(workspaceDir, safeSlug);
      const storeLinkedIds = this.cp.gateway
        .getLocalBotStoreLinks()
        .filter((l) => l.role === "published" && l.slug === safeSlug)
        .map((l) => l.botId);
      const requestedBotIds = [
        ...new Set(
          input?.botIds && input.botIds.length > 0
            ? input.botIds
            : existingMeta.linkedBotIds.length > 0
              ? existingMeta.linkedBotIds
              : storeLinkedIds,
        ),
      ].filter(Boolean);

      const resolvedBots = requestedBotIds
        .map((id) => this.cp.store.getBot(id))
        .filter((b): b is BotProfile => Boolean(b));

      if (resolvedBots.length !== requestedBotIds.length)
        throw new ValidationError("Linked Bot missing. Restore or relink before syncing.");
      if (resolvedBots.length > 0) {
        assertBotsExportable(
          this.cp,
          resolvedBots.map((b) => b.id),
        );
        this.exportBotsIntoWorkspace(workspaceDir, safeSlug, resolvedBots, {
          listingId: input?.listingId !== undefined ? input.listingId : existingMeta.listingId,
          version: input?.tagVersion ?? existingMeta.baseVersion,
        });
      } else {
        this.writeMetadata(workspaceDir, {
          ...existingMeta,
          slug: safeSlug,
          listingId: input?.listingId !== undefined ? input.listingId : existingMeta.listingId,
          baseVersion: input?.tagVersion ?? existingMeta.baseVersion,
          updatedAt: this.cp.nowDate().toISOString(),
        });
      }

      const vcs = await this.commitOrSnapshot(workspaceDir, {
        commitMessage: input?.commitMessage,
        tagVersion: input?.tagVersion,
      });

      return {
        ok: true,
        workspace: await this.buildWorkspaceStatus(safeSlug),
        committed: vcs.committed,
        commitHash: vcs.commitHash,
        snapshotId: vcs.snapshotId,
        gitAvailable: vcs.gitAvailable,
      };
    });
  }

  async relinkLocalBots(
    input: DeveloperWorkspaceRelinkInput,
  ): Promise<DeveloperWorkspaceRelinkResult> {
    const safeSlug = sanitizeWorkspaceSlug(input.slug);
    return this.withWorkspaceWrite(safeSlug, async () => {
      const listingId = input.listingId.trim();
      if (!listingId) {
        throw new ValidationError("listingId is required");
      }
      const botIds = [...new Set(input.botIds.map((id) => id.trim()).filter(Boolean))];
      if (botIds.length === 0) {
        throw new ValidationError("At least one local botId is required");
      }
      assertBotsExportable(this.cp, botIds);
      const bots = botIds.map((id) => {
        const bot = this.cp.store.getBot(id);
        if (!bot) throw new NotFoundError(`Local Bot "${id}" not found`);
        return bot;
      });

      const workspaceDir = this.getWorkspaceDir(safeSlug);
      if (NodeFS.existsSync(this.frozenDir(safeSlug)))
        throw new ValidationError("Finish pending uploads before relinking");
      await this.assertCleanWorkspace(workspaceDir);
      const existingMeta = NodeFS.existsSync(workspaceDir)
        ? this.readMetadata(workspaceDir, safeSlug)
        : null;
      const version = existingMeta?.baseVersion ?? "1.0.0";
      const syncedAt = this.cp.nowDate().toISOString();

      for (const bot of bots) {
        this.cp.gateway.upsertLocalBotStoreLink({
          botId: bot.id,
          role: "published",
          listingId,
          slug: safeSlug,
          version,
          syncedAt,
        });
      }

      this.exportBotsIntoWorkspace(workspaceDir, safeSlug, bots, {
        listingId,
        version,
      });
      await this.commitOrSnapshot(workspaceDir, {
        commitMessage: `chore(${safeSlug}): relink local bot(s)`,
      });

      return {
        ok: true,
        workspace: await this.buildWorkspaceStatus(safeSlug),
      };
    });
  }

  private collectVaultSecretValues(): ReadonlyArray<{
    readonly key: string;
    readonly value: string;
  }> {
    const out: Array<{ key: string; value: string }> = [];
    let secrets: ReturnType<BotvisControlPlane["vault"]["listSecrets"]> = [];
    try {
      secrets = this.cp.vault.listSecrets();
    } catch {
      return out;
    }
    for (const secret of secrets) {
      if (getSecretExpirationInfo(secret.expiresAt).isExpired) continue;
      if (secret.key === "botvis/packs/device_session_seed") continue;
      try {
        const resolved = this.cp.vault.resolveSecretForRuntime({
          secretRef: secret.key,
          actor: "app_source_secret_scan",
        });
        const val = resolved.value.trim();
        if (val.length < 12) continue;
        if (/^https?:\/\/[a-z0-9.-]+\/?$/iu.test(val)) continue;
        out.push({ key: secret.key, value: val });
      } catch {
        // Ignore restricted/unreadable vault keys
      }
    }
    return out;
  }

  private scanEntriesForSecrets(entries: ReadonlyArray<ZipArchiveEntry>): {
    readonly blocking: DeveloperBundleSecretFinding[];
    readonly warnings: DeveloperBundleSecretFinding[];
  } {
    const blocking: DeveloperBundleSecretFinding[] = [];
    const warnings: DeveloperBundleSecretFinding[] = [];
    const vaultValues = this.collectVaultSecretValues();

    for (const entry of entries) {
      if (!isLikelyTextEntry(entry.name, entry.data)) continue;
      const text = entry.data.toString("utf8");
      const lines = text.split(/\r?\n/u);
      for (let i = 0; i < lines.length; i += 1) {
        const lineText = lines[i]!;
        const lineNum = i + 1;
        for (const rule of SECRET_BLOCKING_RULES) {
          rule.regex.lastIndex = 0;
          if (rule.regex.test(lineText)) {
            blocking.push({
              file: entry.name,
              line: lineNum,
              rule: rule.rule,
              message: rule.message,
            });
          }
        }
        for (const secret of vaultValues) {
          if (lineText.includes(secret.value)) {
            blocking.push({
              file: entry.name,
              line: lineNum,
              rule: "VAULT_PLAINTEXT_SECRET",
              message: `Matched plaintext value stored in Vault secret "${secret.key}".`,
            });
          }
        }
        LOCAL_ABS_PATH_RE.lastIndex = 0;
        if (LOCAL_ABS_PATH_RE.test(lineText)) {
          warnings.push({
            file: entry.name,
            line: lineNum,
            rule: "LOCAL_ABS_PATH",
            message:
              "Local user home path detected; consider replacing with a relative or template path.",
          });
        }
      }
    }
    return { blocking, warnings };
  }

  buildDualBundles(slug: string, versionOverride?: string): BuiltDualBundles {
    return this.buildBundlesFromDirectory(
      sanitizeWorkspaceSlug(slug),
      this.getWorkspaceDir(slug),
      versionOverride,
    );
  }

  private buildBundlesFromDirectory(
    safeSlug: string,
    workspaceDir: string,
    versionOverride?: string,
  ): BuiltDualBundles {
    if (!NodeFS.existsSync(workspaceDir)) {
      throw new NotFoundError(`Developer workspace "${safeSlug}" not found`);
    }

    const meta = this.readMetadata(workspaceDir, safeSlug);
    const version = versionOverride?.trim() || meta.baseVersion || "1.0.0";
    const excludedCounter = { count: 0, bytes: 0 };

    // Count top-level skipped dirs/files for transparency
    const rootItems = NodeFS.readdirSync(workspaceDir, { withFileTypes: true });
    for (const item of rootItems) {
      if (
        item.name !== WORKSPACE_METADATA_FILE &&
        item.name !== STORE_LISTING_FILE &&
        item.name !== "members" &&
        item.name !== "systems"
      ) {
        excludedCounter.count += 1;
      }
    }

    // 1. Build source.zip strictly from whitelisted workspace files
    const sourceEntries: ZipArchiveEntry[] = [];
    const metaPath = NodePath.join(workspaceDir, WORKSPACE_METADATA_FILE);
    if (NodeFS.existsSync(metaPath)) {
      sourceEntries.push({
        name: WORKSPACE_METADATA_FILE,
        data: NodeFS.readFileSync(metaPath),
      });
    }
    const listingPath = NodePath.join(workspaceDir, STORE_LISTING_FILE);
    if (NodeFS.existsSync(listingPath)) {
      sourceEntries.push({
        name: STORE_LISTING_FILE,
        data: NodeFS.readFileSync(listingPath),
      });
    }
    collectFilteredDirEntries(
      NodePath.join(workspaceDir, "members"),
      "members",
      "source",
      sourceEntries,
      excludedCounter,
    );

    const systemsDir = NodePath.join(workspaceDir, "systems");
    const includedSystems: string[] = [];
    const releaseEntries: ZipArchiveEntry[] = [];

    if (NodeFS.existsSync(systemsDir)) {
      const sysDirs = NodeFS.readdirSync(systemsDir, { withFileTypes: true })
        .filter(
          (d) =>
            d.isDirectory() &&
            !BLACKLISTED_DIR_NAMES.has(d.name.toLowerCase()) &&
            !ENV_DIR_RE.test(d.name),
        )
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

      for (const sysEntry of sysDirs) {
        const sysSlug = sysEntry.name;
        includedSystems.push(sysSlug);
        const sysPath = NodePath.join(systemsDir, sysSlug);

        // Count extra unexpected dirs in systems/<sys>/ (like dist/ for source.zip)
        for (const child of NodeFS.readdirSync(sysPath, { withFileTypes: true })) {
          if (child.name === "botvis-app.json" && child.isFile()) {
            const appManifestBuf = NodeFS.readFileSync(NodePath.join(sysPath, child.name));
            sourceEntries.push({
              name: `systems/${sysSlug}/botvis-app.json`,
              data: appManifestBuf,
            });
            releaseEntries.push({
              name: `systems/${sysSlug}/botvis-app.json`,
              data: appManifestBuf,
            });
          } else if (child.name === "migrations" && child.isDirectory()) {
            collectFilteredDirEntries(
              NodePath.join(sysPath, "migrations"),
              `systems/${sysSlug}/migrations`,
              "source",
              sourceEntries,
              excludedCounter,
            );
            collectFilteredDirEntries(
              NodePath.join(sysPath, "migrations"),
              `systems/${sysSlug}/migrations`,
              "release",
              releaseEntries,
              excludedCounter,
            );
          } else if (child.name === "repo" && child.isDirectory()) {
            collectFilteredDirEntries(
              NodePath.join(sysPath, "repo"),
              `systems/${sysSlug}/repo`,
              "source",
              sourceEntries,
              excludedCounter,
            );
          } else if (child.name === "dist" && child.isDirectory()) {
            excludedCounter.count += 1; // excluded from source.zip
          } else {
            excludedCounter.count += 1;
          }
        }

        // Release dist/: prefer workspace systems/<sys>/dist/, else managedSystem releases/current/, else repo/dist/
        const wsDist = NodePath.join(sysPath, "dist");
        const repoDist = NodePath.join(sysPath, "repo", "dist");
        const liveSys = this.cp.store.osPlatform.getManagedSystemBySlug(sysSlug);
        const runtimeDist = liveSys ? resolveRuntimeDir(liveSys.rootDir) : null;
        const chosenDist = NodeFS.existsSync(wsDist)
          ? wsDist
          : runtimeDist && NodeFS.existsSync(runtimeDist)
            ? runtimeDist
            : NodeFS.existsSync(repoDist)
              ? repoDist
              : null;
        if (chosenDist) {
          collectFilteredDirEntries(
            chosenDist,
            `systems/${sysSlug}/dist`,
            "release",
            releaseEntries,
            excludedCounter,
          );
        }
      }
    }

    // 2. Build sanitized manifest.json + build-manifest.json for release.zip
    const listingRaw = readJsonIfExists<Record<string, unknown>>(listingPath) ?? {};
    const sanitizedManifest = sanitizeLocalPathsInObject({
      schemaVersion: 2,
      slug: safeSlug,
      version,
      name: listingRaw.name ?? safeSlug,
      customRoleLabel: listingRaw.customRoleLabel ?? "Bot",
      avatar: listingRaw.avatar ?? "sparkles",
      category: listingRaw.category ?? "general",
      description: listingRaw.description ?? "",
      overview: listingRaw.overview ?? "",
      highlights: listingRaw.highlights ?? [],
      starterPrompts: listingRaw.starterPrompts ?? [],
      ...(listingRaw.i18n ? { i18n: listingRaw.i18n } : {}),
      ...(listingRaw.supportedLocales ? { supportedLocales: listingRaw.supportedLocales } : {}),
      ...(listingRaw.tags ? { tags: listingRaw.tags } : {}),
      systems: includedSystems,
    });
    releaseEntries.push({
      name: "manifest.json",
      data: Buffer.from(`${JSON.stringify(sanitizedManifest, null, 2)}\n`, "utf8"),
    });

    const sortedReleaseContent = sortZipEntries(releaseEntries);
    const buildManifest = {
      schemaVersion: 1,
      slug: safeSlug,
      version,
      systems: includedSystems,
      fileCount: sortedReleaseContent.length + 1,
      files: sortedReleaseContent.map((entry) => ({
        path: entry.name,
        sha256: sha256Hex(entry.data),
        sizeBytes: entry.data.length,
      })),
    };
    const finalReleaseEntries = sortZipEntries([
      ...sortedReleaseContent,
      {
        name: "build-manifest.json",
        data: Buffer.from(`${JSON.stringify(buildManifest, null, 2)}\n`, "utf8"),
      },
    ]);
    const finalSourceEntries = sortZipEntries(sourceEntries);

    // 3. Enforce file count limits
    const maxFiles = this.options.maxFilesPerZip ?? DEFAULT_MAX_FILES_PER_ZIP;
    if (finalSourceEntries.length > maxFiles) {
      throw new ValidationError(
        `source.zip exceeds max ${maxFiles} files (${finalSourceEntries.length}). Largest files: ${topLargestFilesSummary(finalSourceEntries)}`,
      );
    }
    if (finalReleaseEntries.length > maxFiles) {
      throw new ValidationError(
        `release.zip exceeds max ${maxFiles} files (${finalReleaseEntries.length}). Largest files: ${topLargestFilesSummary(finalReleaseEntries)}`,
      );
    }

    // 4. Encode deterministic ZIP archives
    const sourceZip = createZipBuffer(finalSourceEntries);
    const releaseZip = createZipBuffer(finalReleaseEntries);

    const maxSourceBytes = this.options.maxSourceBytes ?? DEFAULT_MAX_SOURCE_ZIP_BYTES;
    const maxReleaseBytes = this.options.maxReleaseBytes ?? DEFAULT_MAX_RELEASE_ZIP_BYTES;
    if (sourceZip.length > maxSourceBytes) {
      throw new ValidationError(
        `source.zip (${formatBytesMb(sourceZip.length)}) exceeds ${formatBytesMb(maxSourceBytes)} limit. Top-5 largest files: ${topLargestFilesSummary(finalSourceEntries)}`,
      );
    }
    if (releaseZip.length > maxReleaseBytes) {
      throw new ValidationError(
        `release.zip (${formatBytesMb(releaseZip.length)}) exceeds ${formatBytesMb(maxReleaseBytes)} limit. Top-5 largest files: ${topLargestFilesSummary(finalReleaseEntries)}`,
      );
    }

    // 5. Secret scan both bundles
    const sourceScan = this.scanEntriesForSecrets(finalSourceEntries);
    const releaseScan = this.scanEntriesForSecrets(finalReleaseEntries);
    const blocking = [...sourceScan.blocking, ...releaseScan.blocking];
    const warnings = [...sourceScan.warnings, ...releaseScan.warnings];
    const secretScanPassed = blocking.length === 0;

    return {
      slug: safeSlug,
      version,
      sourceZip,
      sourceSha256: sha256Hex(sourceZip),
      sourceSizeBytes: sourceZip.length,
      sourceFiles: finalSourceEntries.map((e) => e.name),
      releaseZip,
      releaseSha256: sha256Hex(releaseZip),
      releaseSizeBytes: releaseZip.length,
      releaseFiles: finalReleaseEntries.map((e) => e.name),
      includedSystems,
      excludedCount: excludedCounter.count,
      secretScanPassed,
      secretFindings: [...blocking, ...warnings],
      warnings,
      manifestSummary: {
        slug: safeSlug,
        version,
        systems: includedSystems,
        sourceFiles: finalSourceEntries.length,
        releaseFiles: finalReleaseEntries.length,
      },
    };
  }

  previewBundles(slug: string, version?: string): DeveloperWorkspaceBundlePreview {
    const built = this.buildDualBundles(slug, version);
    return {
      slug: built.slug,
      version: built.version,
      sourceSha256: built.sourceSha256,
      sourceSizeBytes: built.sourceSizeBytes,
      sourceFiles: built.sourceFiles,
      releaseSha256: built.releaseSha256,
      releaseSizeBytes: built.releaseSizeBytes,
      releaseFiles: built.releaseFiles,
      excludedCount: built.excludedCount,
      secretScanPassed: built.secretScanPassed,
      secretFindings: built.secretFindings,
    };
  }

  private readonly activeWrites = new Set<string>();

  private async withWorkspaceWrite<T>(slug: string, write: () => Promise<T>): Promise<T> {
    if (this.activeWrites.has(slug))
      throw new ValidationError("Workspace operation already in progress");
    this.activeWrites.add(slug);
    try {
      return await write();
    } finally {
      this.activeWrites.delete(slug);
    }
  }
  private readonly syncTimers = new Map<string, AbortController>();

  dispose(): void {
    for (const timer of this.syncTimers.values()) timer.abort();
    this.syncTimers.clear();
  }

  scheduleSnapshot(botId: string, reason: string): void {
    if (!botId || !NodeFS.existsSync(this.getWorkspacesRoot())) return;
    for (const link of this.cp.gateway.getLocalBotStoreLinks()) {
      if (link.botId !== botId || link.role !== "published" || !WORKSPACE_SLUG_RE.test(link.slug))
        continue;
      const slug = link.slug;
      if (this.activeWrites.has(slug) || !NodeFS.existsSync(this.getWorkspaceDir(slug))) continue;
      this.syncTimers.get(slug)?.abort();
      const timer = new AbortController();
      this.syncTimers.set(slug, timer);
      void NodeTimersPromises.setTimeout(1200, undefined, { signal: timer.signal, ref: false })
        .then(async () => {
          if (this.syncTimers.get(slug) !== timer) return;
          this.syncTimers.delete(slug);
          if (this.activeWrites.has(slug) || !shouldManageSourceHosting(this.cp)) return;
          const meta = this.readMetadata(this.getWorkspaceDir(slug), slug);
          if (meta.listingId !== link.listingId || !meta.linkedBotIds.includes(botId)) return;
          await this.syncWorkspace(slug, { commitMessage: "sync(" + slug + "): " + reason });
        })
        .catch(() => {
          if (!timer.signal.aborted)
            this.cp.emitter.emit("workspaceSnapshotSkipped", { slug, reason });
        });
    }
  }

  private frozenDir(slug: string): string {
    return NodePath.join(this.cp.dataDirLayout.dataDir, "pending-app-artifacts", slug);
  }

  async submitWithArtifacts<
    T extends { listing: { id: string; slug: string }; version: { version: string } },
  >(
    slug: string,
    manifest: BotPackManifestV2,
    botIds: readonly string[],
    submit: () => Promise<T>,
  ): Promise<T & { artifactUpload?: PublishReleaseArtifactsResult }> {
    if (!shouldManageSourceHosting(this.cp)) return submit();
    const safeSlug = sanitizeWorkspaceSlug(slug);
    if (this.activeWrites.has(safeSlug)) throw new ValidationError("Publish already in progress");
    this.activeWrites.add(safeSlug);
    try {
      const version = manifest.version || "1.0.0";
      const dir = this.getWorkspaceDir(safeSlug);
      const frozen = this.frozenDir(safeSlug);
      const existingMeta = this.readMetadata(dir, safeSlug);
      const staleUnsupportedArtifactLock =
        Boolean(existingMeta.pendingArtifactVersion) &&
        typeof existingMeta.lastArtifactError === "string" &&
        /\(HTTP (?:404|405|501)\)/u.test(existingMeta.lastArtifactError);
      if (staleUnsupportedArtifactLock) {
        this.writeMetadata(dir, {
          ...existingMeta,
          pendingArtifactVersion: null,
          updatedAt: this.cp.nowDate().toISOString(),
        });
        NodeFS.rmSync(frozen, { recursive: true, force: true });
      } else if (NodeFS.existsSync(frozen) || existingMeta.pendingArtifactVersion) {
        throw new ValidationError(
          "Finish the pending artifact upload before publishing another version",
        );
      }
      const bots = botIds.map((id) => this.cp.store.getBot(id));
      if (
        !bots.length ||
        !bots.every((b): b is BotProfile => !!b && !isStoreProtectedBot(this.cp, b))
      ) {
        throw new ValidationError("Missing or protected source Bot");
      }
      await this.assertCleanWorkspace(dir);
      const before = this.readMetadata(dir, safeSlug);
      NodeFS.mkdirSync(this.getWorkspacesRoot(), { recursive: true });
      const scratch = NodeFS.mkdtempSync(NodePath.join(this.getWorkspacesRoot(), ".preflight-"));
      const candidate = NodePath.join(scratch, "candidate");
      const previous = NodePath.join(scratch, "previous");
      let built: BuiltDualBundles;
      try {
        if (NodeFS.existsSync(dir))
          NodeFS.cpSync(dir, candidate, {
            recursive: true,
            mode: NodeFS.constants.COPYFILE_FICLONE,
          });
        this.exportBotsIntoWorkspace(candidate, safeSlug, bots, { manifest, version });
        built = this.buildBundlesFromDirectory(safeSlug, candidate, version);
        if (!built.secretScanPassed) {
          const issue = built.secretFindings.find((f) => f.rule !== "LOCAL_ABS_PATH");
          throw new ValidationError(
            `Secret scan blocked publish at ${issue?.file}:${issue?.line} (${issue?.rule})`,
          );
        }
        if (NodeFS.existsSync(dir)) NodeFS.renameSync(dir, previous);
        NodeFS.renameSync(candidate, dir);
      } catch (err) {
        if (NodeFS.existsSync(previous)) NodeFS.renameSync(previous, dir);
        throw err;
      } finally {
        if (!NodeFS.existsSync(previous) || NodeFS.existsSync(dir))
          NodeFS.rmSync(scratch, { recursive: true, force: true });
      }
      const vcs = await this.commitOrSnapshot(dir, {
        commitMessage: "prepare release v" + version,
      });
      const { sourceZip, releaseZip, ...info } = built;
      NodeFS.mkdirSync(NodePath.dirname(frozen), { recursive: true, mode: 0o700 });
      NodeFS.mkdirSync(frozen, { mode: 0o700 });
      let result: T;
      try {
        await NodeFS.promises.writeFile(NodePath.join(frozen, "source.zip"), sourceZip, {
          mode: 0o600,
        });
        await NodeFS.promises.writeFile(NodePath.join(frozen, "release.zip"), releaseZip, {
          mode: 0o600,
        });
        writeJsonFile(NodePath.join(frozen, "bundle.json"), info);
        result = await submit();
      } catch (err) {
        NodeFS.rmSync(frozen, { recursive: true, force: true });
        this.writeMetadata(dir, before);
        throw err;
      }
      if (result.listing.slug !== safeSlug || result.version.version !== version) {
        return {
          ...result,
          artifactUpload: {
            ok: false,
            error: "Cloud version mismatch. Frozen files retained at " + frozen,
          },
        };
      }
      try {
        writeJsonFile(NodePath.join(frozen, "bundle.json"), {
          ...info,
          listingId: result.listing.id,
        });
        this.writeMetadata(dir, {
          ...this.readMetadata(dir, safeSlug),
          listingId: result.listing.id,
          pendingArtifactVersion: version,
        });
        if (vcs.commitHash && !this.detectGitAvailable()) {
          await (await import("./workspaceGit.ts")).tag(dir, "v" + version, vcs.commitHash);
        } else if (vcs.commitHash && !this.runGit(dir, ["tag", "--list", "v" + version])) {
          this.runGit(dir, ["tag", "v" + version, vcs.commitHash]);
        }
        const uploaded = await this.uploadFrozen(safeSlug, built);
        return {
          ...result,
          artifactUpload: {
            ok: uploaded.ok,
            ...(uploaded.skipped ? { skipped: true } : {}),
            ...(uploaded.reason ? { reason: uploaded.reason } : {}),
            pendingRetry: !uploaded.ok && !uploaded.skipped,
            error: uploaded.error,
            sourceSha256: info.sourceSha256,
            releaseSha256: info.releaseSha256,
            sourceSizeBytes: info.sourceSizeBytes,
            releaseSizeBytes: info.releaseSizeBytes,
          },
        };
      } catch (err) {
        return {
          ...result,
          artifactUpload: {
            ok: false,
            pendingRetry: NodeFS.existsSync(frozen),
            error: String(err),
          },
        };
      }
    } finally {
      this.activeWrites.delete(safeSlug);
    }
  }

  private async assertCleanWorkspace(dir: string): Promise<void> {
    if (
      NodeFS.existsSync(NodePath.join(dir, ".git")) &&
      (this.detectGitAvailable()
        ? this.runGit(dir, [
            "status",
            "--porcelain",
            "--",
            ".",
            ":(exclude)" + WORKSPACE_METADATA_FILE,
          ])
        : (await (await import("./workspaceGit.ts")).changes(dir)).some(
            ([file]) => file !== WORKSPACE_METADATA_FILE,
          ))
    ) {
      throw new ValidationError(
        "Uncommitted workspace changes. Commit or back up your edits before replacing the workspace.",
      );
    }
  }

  async retryPendingArtifacts(slug: string): Promise<RetryPendingArtifactsResult> {
    const safeSlug = sanitizeWorkspaceSlug(slug);
    if (this.activeWrites.has(safeSlug)) throw new ValidationError("Upload already in progress");
    this.activeWrites.add(safeSlug);
    try {
      return await this.uploadFrozen(safeSlug);
    } finally {
      this.activeWrites.delete(safeSlug);
    }
  }

  private async uploadFrozen(
    safeSlug: string,
    prepared?: BuiltDualBundles,
  ): Promise<RetryPendingArtifactsResult> {
    const workspaceDir = this.getWorkspaceDir(safeSlug);
    if (!NodeFS.existsSync(workspaceDir)) {
      throw new NotFoundError(`Developer workspace "${safeSlug}" not found`);
    }
    const meta = this.readMetadata(workspaceDir, safeSlug);
    if (!meta.listingId) {
      throw new ValidationError(`Workspace "${safeSlug}" has no linked cloud listingId`);
    }
    const version = meta.pendingArtifactVersion;
    if (!version) {
      throw new ValidationError(`Workspace "${safeSlug}" has no pending artifact version to retry`);
    }
    if (!shouldManageSourceHosting(this.cp)) {
      throw new ValidationError(
        "Uploading source/release artifacts requires a signed-in developer or admin account.",
      );
    }

    const frozen = this.frozenDir(safeSlug);
    const info = readJsonIfExists<
      Omit<BuiltDualBundles, "sourceZip" | "releaseZip"> & { listingId: string }
    >(NodePath.join(frozen, "bundle.json"));
    if (
      !info ||
      info.slug !== safeSlug ||
      info.listingId !== meta.listingId ||
      info.version !== version ||
      !info.secretScanPassed
    ) {
      throw new ValidationError(
        "Missing or mismatched frozen release. Refusing to rebuild from current files.",
      );
    }
    const built = prepared ?? {
      ...info,
      sourceZip: await NodeFS.promises.readFile(NodePath.join(frozen, "source.zip")),
      releaseZip: await NodeFS.promises.readFile(NodePath.join(frozen, "release.zip")),
    };
    if (
      !prepared &&
      (sha256Hex(built.sourceZip) !== info.sourceSha256 ||
        sha256Hex(built.releaseZip) !== info.releaseSha256)
    ) {
      throw new ValidationError("Frozen release SHA-256 mismatch");
    }
    try {
      await this.cp.gateway.uploadDeveloperVersionArtifact({
        listingId: meta.listingId,
        version,
        kind: "source",
        zipBuffer: built.sourceZip,
        sha256: built.sourceSha256,
        fileCount: built.sourceFiles.length,
        includedSystems: built.includedSystems,
        manifestSummary: built.manifestSummary,
      });
      await this.cp.gateway.uploadDeveloperVersionArtifact({
        listingId: meta.listingId,
        version,
        kind: "release",
        zipBuffer: built.releaseZip,
        sha256: built.releaseSha256,
        fileCount: built.releaseFiles.length,
        includedSystems: built.includedSystems,
        manifestSummary: built.manifestSummary,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status =
        typeof (err as { readonly status?: unknown } | null)?.status === "number"
          ? ((err as { readonly status: number }).status as number)
          : null;
      const endpointUnsupported =
        status === 404 ||
        status === 405 ||
        status === 501 ||
        /\(HTTP (?:404|405|501)\)/u.test(message);
      if (endpointUnsupported) {
        this.writeMetadata(workspaceDir, {
          ...meta,
          baseVersion: version,
          pendingArtifactVersion: null,
          lastArtifactError: message,
          updatedAt: this.cp.nowDate().toISOString(),
        });
        NodeFS.rmSync(frozen, { recursive: true, force: true });
        return {
          ok: false,
          skipped: true,
          reason: "artifact_endpoint_unavailable",
          workspace: await this.buildWorkspaceStatus(safeSlug),
          error: message,
        };
      }
      this.writeMetadata(workspaceDir, {
        ...meta,
        pendingArtifactVersion: version,
        lastArtifactError: message,
        updatedAt: this.cp.nowDate().toISOString(),
      });
      return {
        ok: false,
        workspace: await this.buildWorkspaceStatus(safeSlug),
        error: message,
      };
    }

    this.writeMetadata(workspaceDir, {
      ...meta,
      baseVersion: version,
      pendingArtifactVersion: null,
      lastArtifactError: null,
      updatedAt: this.cp.nowDate().toISOString(),
    });
    NodeFS.rmSync(frozen, { recursive: true, force: true });

    return {
      ok: true,
      workspace: await this.buildWorkspaceStatus(safeSlug),
      sourceSha256: built.sourceSha256,
      releaseSha256: built.releaseSha256,
      sourceSizeBytes: built.sourceSizeBytes,
      releaseSizeBytes: built.releaseSizeBytes,
    };
  }

  async listDeveloperAppVersions(listingId: string): Promise<DeveloperAppVersionsResponse> {
    return await this.cp.gateway.listDeveloperAppVersionsWithArtifacts(listingId);
  }

  async checkoutFromCloud(
    input: DeveloperWorkspaceCheckoutInput,
  ): Promise<DeveloperWorkspaceCheckoutResult> {
    const safeSlug = sanitizeWorkspaceSlug(input.slug);
    const listingId = input.listingId.trim();
    if (!listingId) {
      throw new ValidationError("listingId is required");
    }

    if (input.gitRef !== undefined) {
      const ref = input.gitRef.trim();
      if (!/^(?:[0-9a-f]{7,40}|v[0-9][a-zA-Z0-9._-]{0,79})$/u.test(ref))
        throw new ValidationError("Expected a Git commit ID or version tag");
      const dir = this.getWorkspaceDir(safeSlug);
      if (
        !NodeFS.existsSync(NodePath.join(dir, ".git")) ||
        this.readMetadata(dir, safeSlug).listingId !== listingId
      )
        throw new ValidationError("Workspace listing mismatch");
      if (!this.detectGitAvailable()) {
        const archive = await (
          await import("./workspaceGit.ts")
        ).archive(dir, ref, DEFAULT_MAX_SOURCE_ZIP_BYTES);
        return this.restoreSource(safeSlug, listingId, ref, archive, false);
      }
      const commit = this.runGit(dir, ["rev-parse", "--verify", ref + "^{commit}"]);
      const buffer = await new Promise<Buffer>((resolve, reject) => {
        NodeChildProcess.execFile(
          "git",
          [
            "archive",
            "--format=zip",
            commit,
            "--",
            "members",
            "systems",
            STORE_LISTING_FILE,
            WORKSPACE_METADATA_FILE,
          ].filter(
            (name) => name !== "systems" || !!this.runGit(dir, ["ls-tree", commit, "systems"]),
          ),
          { cwd: dir, encoding: "buffer", maxBuffer: DEFAULT_MAX_SOURCE_ZIP_BYTES },
          (err, data) => (err ? reject(err) : resolve(data)),
        );
      });
      return this.restoreSource(safeSlug, listingId, ref, buffer, false);
    }
    const versionsRes = await this.cp.gateway.listDeveloperAppVersionsWithArtifacts(listingId);
    const targetVersionEntry = input.version?.trim()
      ? versionsRes.versions.find((v) => v.version === input.version!.trim())
      : (versionsRes.versions.find((v) => v.artifacts.source.available) ?? versionsRes.versions[0]);
    const targetVersion = targetVersionEntry?.artifacts.source.available
      ? targetVersionEntry.version
      : undefined;
    if (!targetVersion) {
      throw new NotFoundError(`No versions available to check out for listing "${listingId}"`);
    }

    const downloaded = await this.cp.gateway.downloadDeveloperVersionArtifact({
      listingId,
      version: targetVersion,
      kind: "source",
    });
    const actualSha = sha256Hex(downloaded.buffer).toLowerCase();
    if (downloaded.sha256 && downloaded.sha256.toLowerCase() !== actualSha) {
      throw new ValidationError(
        `Source artifact SHA-256 verification failed (expected ${downloaded.sha256}, got ${actualSha})`,
      );
    }
    const expectedMetaSha = targetVersionEntry?.artifacts.source.sha256?.toLowerCase() ?? null;
    if (!expectedMetaSha && !downloaded.sha256) throw new ValidationError("Missing source SHA-256");
    if (expectedMetaSha && expectedMetaSha !== actualSha) {
      throw new ValidationError(
        `Source artifact SHA-256 does not match version metadata (expected ${expectedMetaSha}, got ${actualSha})`,
      );
    }

    if (versionsRes.slug && versionsRes.slug !== safeSlug)
      throw new ValidationError("Listing slug mismatch");
    return this.restoreSource(safeSlug, listingId, targetVersion, downloaded.buffer, true);
  }

  private async restoreSource(
    safeSlug: string,
    listingId: string,
    targetVersion: string,
    buffer: Buffer,
    cloud: boolean,
  ): Promise<DeveloperWorkspaceCheckoutResult> {
    return this.withWorkspaceWrite(safeSlug, async () => {
      assertSafeZipArchiveEntries(buffer);
      const entries = parseZipBuffer(buffer, {
        maxFiles: DEFAULT_MAX_FILES_PER_ZIP * 2,
        maxBytes: 256 * 1024 * 1024,
      });
      const workspaceDir = this.getWorkspaceDir(safeSlug);
      const prior = this.readMetadata(workspaceDir, safeSlug);
      if (prior.listingId && prior.listingId !== listingId)
        throw new ValidationError("Local workspace belongs to another listing");
      const actualSha = sha256Hex(buffer);
      if (
        NodeFS.existsSync(this.frozenDir(safeSlug)) ||
        this.readMetadata(workspaceDir, safeSlug).pendingArtifactVersion
      ) {
        throw new ValidationError("Finish the pending upload before checkout");
      }
      await this.assertCleanWorkspace(workspaceDir);
      const warnings: string[] = [];
      NodeFS.mkdirSync(this.getWorkspacesRoot(), { recursive: true });
      this.syncTimers.get(safeSlug)?.abort();
      this.syncTimers.delete(safeSlug);
      const recovery = NodeFS.mkdtempSync(
        NodePath.join(this.getWorkspacesRoot(), ".restore-" + safeSlug + "-"),
      );
      const stage = NodePath.join(recovery, "incoming");
      const previous = NodePath.join(recovery, "previous");
      const existed = NodeFS.existsSync(workspaceDir);
      try {
        for (const [entryPath, data] of entries) {
          const dest = NodePath.resolve(stage, entryPath);
          if (
            !dest.startsWith(stage + NodePath.sep) ||
            !/^(?:members\/|systems\/|store-listing\.json$|botvis-app-workspace\.json$)/u.test(
              entryPath,
            ) ||
            isBlacklistedRelativePath(entryPath, "source")
          ) {
            throw new ValidationError("Invalid source archive entry: " + entryPath);
          }
          NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
          NodeFS.writeFileSync(dest, data, { flag: "wx" });
        }
        if (![...entries.keys()].some((k) => /^members\/[^/]+\/profile\.json$/u.test(k))) {
          throw new ValidationError("Missing source Bot profile");
        }
        for (const [key, bytes] of entries) {
          if (
            /^members\/[^/]+\/[^/]+\.json$/u.test(key) ||
            key === STORE_LISTING_FILE ||
            key === WORKSPACE_METADATA_FILE
          )
            JSON.parse(bytes.toString("utf8"));
        }
        const linkedBots = this.cp.gateway
          .getLocalBotStoreLinks()
          .filter(
            (link) =>
              link.slug === safeSlug && link.role === "published" && link.listingId === listingId,
          )
          .map((link) => this.cp.store.getBot(link.botId))
          .filter((bot): bot is BotProfile => !!bot && !isStoreProtectedBot(this.cp, bot));
        const systems = this.cp.managedSystems.listSystems();
        for (const key of entries.keys()) {
          if (!key.startsWith("systems/")) continue;
          const slug = key.split("/")[1]!;
          const owner = systems.find((sys) => sys.slug === slug);
          if (owner && !linkedBots.some((bot) => bot.id === owner.botId))
            throw new ValidationError("System belongs to a different Bot: " + slug);
        }
        if (linkedBots.length) {
          const liveBackup = NodePath.join(recovery, "live");
          this.exportBotsIntoWorkspace(liveBackup, safeSlug, linkedBots, {
            listingId,
            version: prior.baseVersion,
          });
          warnings.push("Local Bot backup: " + liveBackup);
        }
        this.ensureGitignore(stage);
        if (existed) {
          for (const name of [".git", SNAPSHOTS_DIRNAME]) {
            const src = NodePath.join(workspaceDir, name);
            if (NodeFS.existsSync(src))
              NodeFS.cpSync(src, NodePath.join(stage, name), {
                recursive: true,
                mode: NodeFS.constants.COPYFILE_FICLONE,
              });
          }
          NodeFS.renameSync(workspaceDir, previous);
          warnings.push("Previous workspace backed up at " + previous);
        }
        NodeFS.renameSync(stage, workspaceDir);
      } catch (err) {
        if (NodeFS.existsSync(previous) && !NodeFS.existsSync(workspaceDir))
          NodeFS.renameSync(previous, workspaceDir);
        if (!NodeFS.existsSync(previous)) NodeFS.rmSync(recovery, { recursive: true, force: true });
        throw err;
      }
      if (!existed && !NodeFS.existsSync(NodePath.join(recovery, "live")))
        NodeFS.rmdirSync(recovery);

      const restoredSystemSlugs: string[] = [];

      // Restore Managed System repos from systems/<sysSlug>/ into appsBaseDir/<sysSlug>/
      const systemsRoot = NodePath.join(workspaceDir, "systems");
      if (NodeFS.existsSync(systemsRoot)) {
        for (const sysEntry of NodeFS.readdirSync(systemsRoot, { withFileTypes: true })) {
          if (!sysEntry.isDirectory()) continue;
          const sysSlug = sysEntry.name;
          const wsSysDir = NodePath.join(systemsRoot, sysSlug);
          const targetSysRoot = NodePath.join(this.cp.managedSystems.appsBaseDir, sysSlug);
          const wsRepo = NodePath.join(wsSysDir, "repo");
          const wsMig = NodePath.join(wsSysDir, "migrations");
          const wsAppManifest = NodePath.join(wsSysDir, "botvis-app.json");
          if (NodeFS.existsSync(wsRepo)) {
            const dstRepo = NodePath.join(targetSysRoot, "repo");
            const swap = NodeFS.mkdtempSync(
              NodePath.join(this.getWorkspacesRoot(), ".system-" + safeSlug + "-"),
            );
            const incoming = NodePath.join(swap, "incoming");
            const backup = NodePath.join(swap, "previous");
            NodeFS.mkdirSync(incoming);
            copyFilteredDir(wsRepo, incoming, "source");
            NodeFS.mkdirSync(targetSysRoot, { recursive: true });
            if (NodeFS.existsSync(dstRepo)) {
              NodeFS.renameSync(dstRepo, backup);
              warnings.push("Previous system repo backed up at " + backup);
            }
            try {
              NodeFS.renameSync(incoming, dstRepo);
            } catch (err) {
              if (NodeFS.existsSync(backup)) NodeFS.renameSync(backup, dstRepo);
              throw err;
            }
            if (!NodeFS.existsSync(backup)) NodeFS.rmdirSync(swap);
          }
          if (NodeFS.existsSync(wsMig)) {
            const dstMig = NodePath.join(targetSysRoot, "repo", "migrations");
            NodeFS.mkdirSync(dstMig, { recursive: true });
            copyFilteredDir(wsMig, dstMig, "source");
          }
          if (NodeFS.existsSync(wsAppManifest)) {
            NodeFS.mkdirSync(NodePath.join(targetSysRoot, "repo"), { recursive: true });
            NodeFS.copyFileSync(
              wsAppManifest,
              NodePath.join(targetSysRoot, "repo", "botvis-app.json"),
            );
          }
          restoredSystemSlugs.push(sysSlug);
        }
      }

      // Restore editable local_share Bot(s) from members/<logicalKey>/
      const membersRoot = NodePath.join(workspaceDir, "members");
      const existingLinks = this.cp.gateway
        .getLocalBotStoreLinks()
        .filter((l) => l.role === "published" && l.slug === safeSlug);
      const restoredBotIds: string[] = [];
      const listingMeta = readJsonIfExists<Record<string, unknown>>(
        NodePath.join(workspaceDir, STORE_LISTING_FILE),
      );
      const syncedAt = this.cp.nowDate().toISOString();

      if (NodeFS.existsSync(membersRoot)) {
        const memberDirs = NodeFS.readdirSync(membersRoot, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .sort((a, b) => a.name.localeCompare(b.name));

        for (const memberDirEntry of memberDirs) {
          const logicalKey = memberDirEntry.name;
          const memberDir = NodePath.join(membersRoot, logicalKey);
          const profile =
            readJsonIfExists<Record<string, unknown>>(NodePath.join(memberDir, "profile.json")) ??
            {};
          const instructionsPath = NodePath.join(memberDir, "instructions.md");
          const instructions = NodeFS.existsSync(instructionsPath)
            ? NodeFS.readFileSync(instructionsPath, "utf8").trimEnd()
            : "";

          const starterPrompts = Array.isArray(profile.starterPrompts)
            ? (profile.starterPrompts as BotStarterPrompt[])
            : [];
          const botName =
            typeof profile.name === "string" && profile.name.trim()
              ? profile.name.trim()
              : typeof listingMeta?.name === "string" && listingMeta.name.trim()
                ? listingMeta.name.trim()
                : safeSlug;

          // Match existing non-protected local Bot linked to this slug & logicalKey if present
          const existingBot = existingLinks
            .map((link) => this.cp.store.getBot(link.botId))
            .find(
              (bot): bot is BotProfile =>
                Boolean(bot) &&
                !isStoreProtectedBot(this.cp, bot!) &&
                (bot!.packLogicalKey === logicalKey ||
                  (memberDirs.length === 1 && existingLinks.length === 1)),
            );

          const commonFields = {
            name: botName,
            customRoleLabel:
              typeof profile.customRoleLabel === "string" ? profile.customRoleLabel : null,
            avatar:
              typeof profile.avatar === "string" && profile.avatar.trim()
                ? profile.avatar.trim()
                : typeof listingMeta?.avatar === "string" && listingMeta.avatar.trim()
                  ? listingMeta.avatar.trim()
                  : "sparkles",
            description:
              typeof profile.description === "string"
                ? profile.description
                : typeof listingMeta?.description === "string"
                  ? listingMeta.description
                  : "",
            instructions,
            chatIntro: typeof profile.chatIntro === "string" ? profile.chatIntro : null,
            starterPrompts,
            packLogicalKey: logicalKey,
            protectionMode: "local_share" as const,
            tags: Array.isArray(profile.tags)
              ? [
                  ...new Set(
                    profile.tags.map((t) => String(t)).filter((t) => t !== "pack:store-protected"),
                  ),
                ]
              : [],
            enabledConnectorSlots: Array.isArray(profile.enabledConnectorSlots)
              ? profile.enabledConnectorSlots.map((s) => String(s))
              : [],
            ...(typeof profile.defaultProvider === "string"
              ? { defaultProvider: profile.defaultProvider }
              : {}),
            ...(typeof profile.defaultModel === "string"
              ? { defaultModel: profile.defaultModel }
              : {}),
            ...(profile.uiSurface && typeof profile.uiSurface === "object"
              ? { uiSurface: profile.uiSurface as BotProfile["uiSurface"] }
              : {}),
          };

          const bot = existingBot
            ? this.cp.updateBot(existingBot.id, commonFields)
            : this.cp.createBot({
                ...commonFields,
                avatar: commonFields.avatar ?? "sparkles",
                autoOnboard: false,
              });
          restoredBotIds.push(bot.id);

          // Restore skills (replace existing with matching names cleanly)
          const skillsRoot = NodePath.join(memberDir, "skills");
          if (NodeFS.existsSync(skillsRoot)) {
            const existingSkills = this.cp.store.governance.listBotSkills(bot.id);
            const skillEntries = NodeFS.readdirSync(skillsRoot, { withFileTypes: true })
              .filter((d) => d.isDirectory())
              .sort((a, b) => a.name.localeCompare(b.name));
            for (const skDir of skillEntries) {
              const skFile = NodePath.join(skillsRoot, skDir.name, "SKILL.md");
              if (!NodeFS.existsSync(skFile)) continue;
              const parsed = parseSkillMarkdown(skDir.name, NodeFS.readFileSync(skFile, "utf8"));
              const existingSkill = existingSkills.find((s) => s.name === parsed.name);
              if (existingSkill) {
                this.cp.store.governance.updateBotSkill(existingSkill.id, {
                  description: parsed.description,
                  content: parsed.content,
                  enabled: true,
                });
              } else {
                this.cp.store.governance.saveBotSkill({
                  botId: bot.id,
                  name: parsed.name,
                  description: parsed.description,
                  content: parsed.content,
                  enabled: true,
                });
              }
            }
          }

          // Restore schedules (paused by default for safety)
          const schedules =
            readJsonIfExists<Array<Record<string, unknown>>>(
              NodePath.join(memberDir, "schedules.json"),
            ) ?? [];
          if (schedules.length > 0) {
            const existingScheds = this.cp.store.schedules.listSchedules(bot.id);
            for (const sc of schedules) {
              const name = typeof sc.name === "string" ? sc.name.trim() : "";
              const cron = typeof sc.cron === "string" ? sc.cron.trim() : "";
              const promptTemplate = typeof sc.promptTemplate === "string" ? sc.promptTemplate : "";
              if (!name || !cron || !promptTemplate) continue;
              if (existingScheds.some((s) => s.name === name)) continue;
              this.cp.store.schedules.createSchedule({
                name,
                promptTemplate,
                cron,
                timezone: typeof sc.timezone === "string" ? sc.timezone : "Asia/Shanghai",
                enabled: false,
                targetScope: "bot",
                projectScopeMode: "inherit_bot",
                targetProjectIds: [],
                botId: bot.id,
                concurrencyPolicy: "skip",
                misfirePolicy: "skip",
                notifyPolicy:
                  sc.notifyPolicy === "always" || sc.notifyPolicy === "on_report"
                    ? sc.notifyPolicy
                    : "on_failure",
                maxActiveOccurrences: 1,
              });
            }
          }

          // Restore quick commands
          const quickCommands =
            readJsonIfExists<Array<Record<string, unknown>>>(
              NodePath.join(memberDir, "quick-commands.json"),
            ) ?? [];
          if (quickCommands.length > 0) {
            const existingQcs = this.cp.store.quickCommands.listCommands({
              scope: "bot",
              botId: bot.id,
            });
            for (const qc of quickCommands) {
              const name = typeof qc.name === "string" ? qc.name.trim() : "";
              const command = typeof qc.command === "string" ? qc.command : "";
              if (!name || !command) continue;
              if (existingQcs.some((q) => q.name === name)) continue;
              this.cp.store.quickCommands.createCommand({
                scope: "bot",
                botId: bot.id,
                name,
                description: typeof qc.description === "string" ? qc.description : null,
                command,
                category:
                  qc.category === "dev" ||
                  qc.category === "test" ||
                  qc.category === "build" ||
                  qc.category === "lint" ||
                  qc.category === "deploy" ||
                  qc.category === "ops" ||
                  qc.category === "custom"
                    ? qc.category
                    : "ops",
                confirmBeforeRun: qc.confirmBeforeRun !== false,
                source: "manual",
              });
            }
          }

          // Restore data models best-effort
          const dataModels =
            readJsonIfExists<DataModel[]>(NodePath.join(memberDir, "data-models.json")) ?? [];
          if (dataModels.length > 0) {
            try {
              applyDataModels(
                {
                  botId: bot.id,
                  models: dataModels,
                  confirm: true,
                },
                (action, payload) => this.cp.assetHub.executeData(action, payload, bot.id),
              );
            } catch (err) {
              warnings.push(
                `Data model restoration skipped for "${bot.name}": ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }

          this.cp.gateway.upsertLocalBotStoreLink({
            botId: bot.id,
            role: "published",
            listingId,
            slug: safeSlug,
            version: cloud ? targetVersion : (prior.baseVersion ?? "1.0.0"),
            syncedAt,
          });
        }
      }

      this.syncTimers.get(safeSlug)?.abort();
      this.syncTimers.delete(safeSlug);
      const updatedMeta: WorkspaceMetadataFile = {
        slug: safeSlug,
        listingId,
        linkedBotIds: restoredBotIds,
        baseVersion: cloud ? targetVersion : prior.baseVersion,
        pendingArtifactVersion: null,
        lastArtifactError: null,
        updatedAt: syncedAt,
      };
      this.writeMetadata(workspaceDir, updatedMeta);

      await this.commitOrSnapshot(workspaceDir, {
        commitMessage: `chore(checkout): restored ${safeSlug} ${targetVersion} from ${cloud ? "cloud" : "Git"}`,
        tagVersion: cloud ? targetVersion : undefined,
      });

      return {
        ok: true,
        workspace: await this.buildWorkspaceStatus(safeSlug),
        version: targetVersion,
        sha256: actualSha,
        restoredBotIds,
        restoredSystemSlugs,
        warnings,
      };
    });
  }
}
