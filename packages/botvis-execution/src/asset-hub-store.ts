// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import type {
  AssetHubAsset,
  AssetHubAssetCategory,
  AssetHubAssetStatus,
  AssetHubContentPackage,
  AssetHubMediaType,
  AssetHubPackageAssetRole,
  AssetHubPackageAttachedAsset,
  AssetHubPackageStatus,
  AssetHubPlatform,
  AssetHubProject,
  AssetHubProjectType,
  AssetHubPublishRecord,
  AssetHubReviewDecision,
  AssetHubScope,
  LocalAssetHubStorageStats,
} from "@botvis/contracts";
import { statDiskSpaceForPath } from "./asset-hub-storage.ts";
import { DistributionStore } from "./distribution-store.ts";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS ah_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ah_projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  project_type TEXT NOT NULL DEFAULT 'other',
  category TEXT,
  description TEXT,
  logo_url TEXT,
  botvis_project_id TEXT,
  brand_spec TEXT NOT NULL DEFAULT '{}',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ah_projects_active ON ah_projects(is_active);
CREATE INDEX IF NOT EXISTS idx_ah_projects_botvis_id ON ah_projects(botvis_project_id);

CREATE TABLE IF NOT EXISTS ah_platforms (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  english_name TEXT,
  region TEXT NOT NULL DEFAULT 'global',
  category TEXT NOT NULL DEFAULT 'other',
  website_url TEXT,
  max_title_length INTEGER,
  max_body_length INTEGER,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 100
);

CREATE TABLE IF NOT EXISTS ah_assets (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES ah_projects(id) ON DELETE SET NULL,
  scope TEXT NOT NULL DEFAULT 'project' CHECK (scope IN ('project', 'public')),
  title TEXT NOT NULL,
  description TEXT,
  asset_category TEXT NOT NULL DEFAULT 'general',
  production_role TEXT NOT NULL DEFAULT 'general',
  media_type TEXT NOT NULL DEFAULT 'document' CHECK (media_type IN ('image', 'video', 'audio', 'document', 'archive')),
  mime_type TEXT,
  r2_key TEXT NOT NULL UNIQUE,
  thumbnail_r2_key TEXT,
  original_filename TEXT,
  file_size_bytes INTEGER NOT NULL DEFAULT 0,
  width INTEGER,
  height INTEGER,
  duration_sec REAL,
  aspect_ratio TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('draft', 'approved', 'rejected', 'archived')),
  is_reusable INTEGER NOT NULL DEFAULT 1,
  is_public_shared INTEGER NOT NULL DEFAULT 0,
  origin_type TEXT NOT NULL DEFAULT 'human_upload',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ah_assets_project ON ah_assets(project_id);
CREATE INDEX IF NOT EXISTS idx_ah_assets_scope ON ah_assets(scope);
CREATE INDEX IF NOT EXISTS idx_ah_assets_media_type ON ah_assets(media_type);
CREATE INDEX IF NOT EXISTS idx_ah_assets_created ON ah_assets(created_at DESC);

CREATE TABLE IF NOT EXISTS ah_content_packages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES ah_projects(id) ON DELETE CASCADE,
  proposal_id TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  platform TEXT NOT NULL,
  target_platforms TEXT NOT NULL DEFAULT '[]',
  title TEXT,
  body_text TEXT NOT NULL DEFAULT '',
  first_comment TEXT,
  hashtags TEXT NOT NULL DEFAULT '[]',
  platform_meta TEXT NOT NULL DEFAULT '{}',
  generation_cost_usd REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review', 'revision_requested', 'approved', 'scheduled', 'published', 'archived')),
  review_feedback TEXT,
  reviewed_at TEXT,
  created_by_agent_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ah_packages_project ON ah_content_packages(project_id);
CREATE INDEX IF NOT EXISTS idx_ah_packages_platform ON ah_content_packages(platform);
CREATE INDEX IF NOT EXISTS idx_ah_packages_status ON ah_content_packages(status);
CREATE INDEX IF NOT EXISTS idx_ah_packages_created ON ah_content_packages(created_at DESC);

CREATE TABLE IF NOT EXISTS ah_package_assets (
  package_id TEXT NOT NULL REFERENCES ah_content_packages(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES ah_assets(id) ON DELETE CASCADE,
  role_in_package TEXT NOT NULL DEFAULT 'primary_media' CHECK (role_in_package IN ('primary_media', 'cover', 'carousel_slide', 'attachment')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (package_id, asset_id)
);

CREATE TABLE IF NOT EXISTS ah_publish_records (
  id TEXT PRIMARY KEY,
  package_id TEXT NOT NULL REFERENCES ah_content_packages(id) ON DELETE CASCADE,
  account_id TEXT,
  account_handle TEXT,
  account_display_name TEXT,
  platform TEXT NOT NULL,
  external_post_id TEXT,
  post_url TEXT,
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'failed', 'captcha_blocked')),
  error_message TEXT,
  published_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ah_publish_package ON ah_publish_records(package_id);
CREATE INDEX IF NOT EXISTS idx_ah_publish_platform ON ah_publish_records(platform);
`;

const BUILTIN_PLATFORMS: ReadonlyArray<Omit<AssetHubPlatform, "id">> = [
  {
    slug: "xiaohongshu",
    name: "小红书",
    english_name: "Xiaohongshu",
    region: "cn",
    category: "image_carousel",
    website_url: "https://creator.xiaohongshu.com/publish/publish",
    max_title_length: 20,
    max_body_length: 1000,
    is_active: true,
    sort_order: 10,
  },
  {
    slug: "wechat_channels",
    name: "微信视频号",
    english_name: "WeChat Channels",
    region: "cn",
    category: "short_video",
    website_url: "https://channels.weixin.qq.com/platform/post/create",
    max_title_length: 16,
    max_body_length: 1000,
    is_active: true,
    sort_order: 20,
  },
  {
    slug: "douyin",
    name: "抖音",
    english_name: "Douyin",
    region: "cn",
    category: "short_video",
    website_url: "https://creator.douyin.com/creator-micro/content/upload",
    max_title_length: 30,
    max_body_length: 1000,
    is_active: true,
    sort_order: 30,
  },
  {
    slug: "bilibili",
    name: "B 站",
    english_name: "Bilibili",
    region: "cn",
    category: "long_video",
    website_url: "https://member.bilibili.com/platform/upload/video/frame",
    max_title_length: 80,
    max_body_length: 2000,
    is_active: true,
    sort_order: 40,
  },
  {
    slug: "wechat_oa",
    name: "微信公众号",
    english_name: "WeChat Official Account",
    region: "cn",
    category: "article_blog",
    website_url: "https://mp.weixin.qq.com",
    max_title_length: 64,
    max_body_length: 20000,
    is_active: true,
    sort_order: 50,
  },
  {
    slug: "kuaishou",
    name: "快手",
    english_name: "Kuaishou",
    region: "cn",
    category: "short_video",
    website_url: "https://cp.kuaishou.com/article/publish/video",
    max_title_length: 30,
    max_body_length: 500,
    is_active: true,
    sort_order: 60,
  },
  {
    slug: "weibo",
    name: "微博",
    english_name: "Weibo",
    region: "cn",
    category: "social_feed",
    website_url: "https://weibo.com",
    max_title_length: 40,
    max_body_length: 2000,
    is_active: true,
    sort_order: 70,
  },
  {
    slug: "zhihu",
    name: "知乎",
    english_name: "Zhihu",
    region: "cn",
    category: "article_blog",
    website_url: "https://zhuanlan.zhihu.com/write",
    max_title_length: 100,
    max_body_length: 50000,
    is_active: true,
    sort_order: 80,
  },
  {
    slug: "youtube",
    name: "YouTube",
    english_name: "YouTube",
    region: "global",
    category: "long_video",
    website_url: "https://www.youtube.com/upload",
    max_title_length: 100,
    max_body_length: 5000,
    is_active: true,
    sort_order: 90,
  },
  {
    slug: "x",
    name: "X (Twitter)",
    english_name: "X",
    region: "global",
    category: "social_feed",
    website_url: "https://x.com/compose/post",
    max_title_length: null,
    max_body_length: 280,
    is_active: true,
    sort_order: 100,
  },
  {
    slug: "tiktok",
    name: "TikTok",
    english_name: "TikTok",
    region: "global",
    category: "short_video",
    website_url: "https://www.tiktok.com/creator-center/upload",
    max_title_length: 100,
    max_body_length: 2200,
    is_active: true,
    sort_order: 110,
  },
  {
    slug: "instagram",
    name: "Instagram",
    english_name: "Instagram",
    region: "global",
    category: "image_carousel",
    website_url: "https://www.instagram.com",
    max_title_length: null,
    max_body_length: 2200,
    is_active: true,
    sort_order: 120,
  },
  {
    slug: "linkedin",
    name: "LinkedIn",
    english_name: "LinkedIn",
    region: "global",
    category: "social_feed",
    website_url: "https://www.linkedin.com",
    max_title_length: 100,
    max_body_length: 3000,
    is_active: true,
    sort_order: 130,
  },
  {
    slug: "reddit",
    name: "Reddit",
    english_name: "Reddit",
    region: "global",
    category: "community",
    website_url: "https://www.reddit.com/submit",
    max_title_length: 300,
    max_body_length: 40000,
    is_active: true,
    sort_order: 140,
  },
  {
    slug: "product_hunt",
    name: "Product Hunt",
    english_name: "Product Hunt",
    region: "global",
    category: "community",
    website_url: "https://www.producthunt.com/posts/new",
    max_title_length: 60,
    max_body_length: 260,
    is_active: true,
    sort_order: 150,
  },
  {
    slug: "blog",
    name: "博客 / 官网",
    english_name: "Blog",
    region: "global",
    category: "article_blog",
    website_url: null,
    max_title_length: 120,
    max_body_length: 50000,
    is_active: true,
    sort_order: 160,
  },
];

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".m4v": "video/x-m4v",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
  ".pdf": "application/pdf",
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".html": "text/html",
  ".zip": "application/zip",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
};

const EXT_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/avif": ".avif",
  "image/svg+xml": ".svg",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "audio/mp4": ".m4a",
  "application/pdf": ".pdf",
  "text/markdown": ".md",
  "text/plain": ".txt",
  "application/json": ".json",
  "application/zip": ".zip",
};

export function inferMimeType(filename?: string | null, explicitMime?: string | null): string {
  const clean = explicitMime?.split(";")[0]?.trim().toLowerCase();
  if (clean && clean.includes("/")) return clean;
  if (filename) {
    const ext = NodePath.extname(filename).toLowerCase();
    if (ext && MIME_BY_EXT[ext]) return MIME_BY_EXT[ext]!;
  }
  return "application/octet-stream";
}

export function inferMediaType(
  mimeType?: string | null,
  filename?: string | null,
): AssetHubMediaType {
  const mime = inferMimeType(filename, mimeType);
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (
    mime === "application/zip" ||
    mime === "application/x-tar" ||
    mime === "application/gzip" ||
    mime === "application/x-7z-compressed"
  ) {
    return "archive";
  }
  return "document";
}

function makeSlug(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || `proj-${NodeCrypto.randomBytes(4).toString("hex")}`;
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
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function makeId(prefix: string): string {
  return `${prefix}_${NodeCrypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export interface CreateProjectInput {
  readonly name: string;
  readonly slug?: string | undefined;
  readonly project_type?: AssetHubProjectType | undefined;
  readonly category?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly logo_url?: string | null | undefined;
  readonly botvis_project_id?: string | null | undefined;
  readonly brand_spec?: Record<string, unknown> | undefined;
}

export interface UpdateProjectInput {
  readonly name?: string | undefined;
  readonly slug?: string | undefined;
  readonly project_type?: AssetHubProjectType | undefined;
  readonly category?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly logo_url?: string | null | undefined;
  readonly brand_spec?: Record<string, unknown> | undefined;
  readonly is_active?: boolean | undefined;
}

export interface SaveAssetInput {
  readonly project_id?: string | null | undefined;
  readonly scope?: AssetHubScope | undefined;
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly asset_category?: AssetHubAssetCategory | undefined;
  readonly production_role?: string | undefined;
  readonly media_type?: AssetHubMediaType | undefined;
  readonly mime_type?: string | null | undefined;
  readonly original_filename?: string | null | undefined;
  readonly source_file_path?: string | undefined;
  readonly content_buffer?: Buffer | Uint8Array | undefined;
  readonly content_base64?: string | undefined;
  readonly content_text?: string | undefined;
  readonly thumbnail_file_path?: string | undefined;
  readonly thumbnail_buffer?: Buffer | Uint8Array | undefined;
  readonly width?: number | null | undefined;
  readonly height?: number | null | undefined;
  readonly duration_sec?: number | null | undefined;
  readonly aspect_ratio?: string | null | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly status?: AssetHubAssetStatus | undefined;
  readonly is_reusable?: boolean | undefined;
  readonly is_public_shared?: boolean | undefined;
  readonly origin_type?: string | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
}

export interface UpdateAssetInput {
  readonly project_id?: string | null | undefined;
  readonly scope?: AssetHubScope | undefined;
  readonly title?: string | undefined;
  readonly description?: string | null | undefined;
  readonly asset_category?: AssetHubAssetCategory | undefined;
  readonly production_role?: string | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly status?: AssetHubAssetStatus | undefined;
  readonly is_reusable?: boolean | undefined;
  readonly is_public_shared?: boolean | undefined;
  readonly width?: number | null | undefined;
  readonly height?: number | null | undefined;
  readonly duration_sec?: number | null | undefined;
  readonly aspect_ratio?: string | null | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
}

export interface SavePackageInput {
  readonly project_id: string;
  readonly proposal_id?: string | undefined;
  readonly platform: string;
  readonly target_platforms?: ReadonlyArray<string> | undefined;
  readonly title?: string | null | undefined;
  readonly body_text?: string | undefined;
  readonly first_comment?: string | null | undefined;
  readonly hashtags?: ReadonlyArray<string> | undefined;
  readonly platform_meta?: Record<string, unknown> | undefined;
  readonly status?: AssetHubPackageStatus | undefined;
  readonly created_by_agent_id?: string | null | undefined;
  readonly attached_assets?:
    | ReadonlyArray<{
        readonly asset_id: string;
        readonly role_in_package?: AssetHubPackageAssetRole | undefined;
        readonly sort_order?: number | undefined;
      }>
    | undefined;
}

export interface UpdatePackageInput {
  readonly project_id?: string | undefined;
  readonly platform?: string | undefined;
  readonly target_platforms?: ReadonlyArray<string> | undefined;
  readonly title?: string | null | undefined;
  readonly body_text?: string | undefined;
  readonly first_comment?: string | null | undefined;
  readonly hashtags?: ReadonlyArray<string> | undefined;
  readonly platform_meta?: Record<string, unknown> | undefined;
  readonly status?: AssetHubPackageStatus | undefined;
  readonly review_feedback?: string | null | undefined;
  readonly attached_assets?:
    | ReadonlyArray<{
        readonly asset_id: string;
        readonly role_in_package?: AssetHubPackageAssetRole | undefined;
        readonly sort_order?: number | undefined;
      }>
    | undefined;
}

export interface CreatePublishRecordInput {
  readonly package_id: string;
  readonly platform?: string | undefined;
  readonly account_id?: string | null | undefined;
  readonly account_handle?: string | null | undefined;
  readonly account_display_name?: string | null | undefined;
  readonly external_post_id?: string | null | undefined;
  readonly post_url?: string | null | undefined;
  readonly status?: "published" | "failed" | "captcha_blocked" | undefined;
  readonly error_message?: string | null | undefined;
  readonly published_at?: string | undefined;
  readonly idempotency_key?: string | null | undefined;
}

export interface ListAssetsFilter {
  readonly project_id?: string | undefined;
  readonly scope?: AssetHubScope | "all" | undefined;
  readonly media_type?: AssetHubMediaType | undefined;
  readonly asset_category?: AssetHubAssetCategory | undefined;
  readonly status?: AssetHubAssetStatus | undefined;
  readonly query?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface ListPackagesFilter {
  package_id?: string | undefined;
  readonly project_id?: string | undefined;
  readonly platform?: string | undefined;
  readonly status?: string | undefined;
  readonly query?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export class LocalAssetHubStore {
  readonly storageDir: string;
  readonly dbPath: string;
  readonly mediaDir: string;
  readonly db: NodeSqlite.DatabaseSync;
  readonly distribution: DistributionStore;
  private readonly signingSecret: string;

  constructor(storageDir: string) {
    this.storageDir = NodePath.resolve(storageDir);
    this.dbPath = NodePath.join(this.storageDir, "asset-hub.db");
    this.mediaDir = NodePath.join(this.storageDir, "media");

    NodeFS.mkdirSync(this.storageDir, { recursive: true });
    NodeFS.mkdirSync(this.mediaDir, { recursive: true });

    this.db = new NodeSqlite.DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA busy_timeout = 5000;");
    const pageCountRow = this.db.prepare("PRAGMA page_count;").get() as
      | { page_count?: number }
      | undefined;
    if ((pageCountRow?.page_count ?? 0) === 0) {
      this.db.exec("PRAGMA auto_vacuum = INCREMENTAL;");
    }
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA temp_store = MEMORY;");
    this.db.exec("PRAGMA cache_size = -8192;");
    this.db.exec("PRAGMA journal_size_limit = 33554432;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA_SQL);

    this.signingSecret = this.ensureSigningSecret();
    this.seedPlatforms();
    this.distribution = new DistributionStore(this);
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // Ignore double-close.
    }
  }

  private ensureSigningSecret(): string {
    const row = this.db
      .prepare("SELECT value FROM ah_meta WHERE key = 'media_signing_secret'")
      .get() as { value?: string } | undefined;
    if (row?.value && row.value.length >= 32) {
      return row.value;
    }
    const secret = NodeCrypto.randomBytes(32).toString("hex");
    this.db
      .prepare("INSERT OR REPLACE INTO ah_meta (key, value) VALUES ('media_signing_secret', ?)")
      .run(secret);
    return secret;
  }

  private seedPlatforms(): void {
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO ah_platforms
        (id, slug, name, english_name, region, category, website_url, max_title_length, max_body_length, is_active, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const p of BUILTIN_PLATFORMS) {
      insert.run(
        `plat_${p.slug}`,
        p.slug,
        p.name,
        p.english_name,
        p.region,
        p.category,
        p.website_url,
        p.max_title_length,
        p.max_body_length,
        p.is_active ? 1 : 0,
        p.sort_order,
      );
    }
  }

  signMediaUrl(key: string, ttlSeconds = 3600): string {
    const cleanKey = key.replace(/^\/+/, "");
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = NodeCrypto.createHmac("sha256", this.signingSecret)
      .update(`${cleanKey}:${exp}`)
      .digest("hex");
    const encodedKey = cleanKey
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return `/api/media/${encodedKey}?exp=${exp}&sig=${sig}`;
  }

  verifyMediaSignature(key: string, expRaw: string | null, sigRaw: string | null): boolean {
    if (!expRaw || !sigRaw) return false;
    const exp = Number(expRaw);
    if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
    const cleanKey = key.replace(/^\/+/, "");
    const expected = NodeCrypto.createHmac("sha256", this.signingSecret)
      .update(`${cleanKey}:${exp}`)
      .digest("hex");
    if (sigRaw.length !== expected.length) return false;
    return NodeCrypto.timingSafeEqual(Buffer.from(sigRaw, "utf8"), Buffer.from(expected, "utf8"));
  }

  resolveMediaFilePath(key: string): string | null {
    const cleanKey = key.replace(/^\/+/, "");
    if (!cleanKey || cleanKey.includes("..")) return null;
    const resolved = NodePath.resolve(this.mediaDir, cleanKey);
    const relative = NodePath.relative(this.mediaDir, resolved);
    if (relative.startsWith("..") || NodePath.isAbsolute(relative)) return null;
    return resolved;
  }

  listPlatforms(options?: { onlyActive?: boolean; limit?: number }): AssetHubPlatform[] {
    const onlyActive = options?.onlyActive ?? false;
    const limit = Math.min(Math.max(options?.limit ?? 200, 1), 500);
    const rows = this.db
      .prepare(
        `SELECT * FROM ah_platforms ${onlyActive ? "WHERE is_active = 1" : ""} ORDER BY sort_order ASC, name ASC LIMIT ?`,
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      slug: String(row.slug),
      name: String(row.name),
      english_name: row.english_name ? String(row.english_name) : null,
      region: (row.region as AssetHubPlatform["region"]) || "global",
      category: String(row.category || "other"),
      website_url: row.website_url ? String(row.website_url) : null,
      max_title_length: row.max_title_length != null ? Number(row.max_title_length) : null,
      max_body_length: row.max_body_length != null ? Number(row.max_body_length) : null,
      is_active: Boolean(row.is_active),
      sort_order: Number(row.sort_order ?? 100),
    }));
  }

  private mapProjectRow(row: Record<string, unknown>): AssetHubProject {
    return {
      id: String(row.id),
      name: String(row.name),
      slug: String(row.slug),
      project_type: (row.project_type as AssetHubProjectType) || "other",
      category: row.category ? String(row.category) : null,
      description: row.description ? String(row.description) : null,
      logo_url: row.logo_url ? String(row.logo_url) : null,
      botvis_project_id: row.botvis_project_id ? String(row.botvis_project_id) : null,
      brand_spec: parseJsonObject(row.brand_spec),
      is_active: Boolean(row.is_active),
      ...(row.asset_count != null ? { asset_count: Number(row.asset_count) } : {}),
      ...(row.package_count != null ? { package_count: Number(row.package_count) } : {}),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  listProjects(options?: {
    includeInactive?: boolean | undefined;
    query?: string | undefined;
  }): AssetHubProject[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (!options?.includeInactive) {
      clauses.push("p.is_active = 1");
    }
    if (options?.query?.trim()) {
      const like = `%${options.query.trim().toLowerCase()}%`;
      clauses.push(
        "(LOWER(p.name) LIKE ? OR LOWER(p.slug) LIKE ? OR LOWER(COALESCE(p.category, '')) LIKE ?)",
      );
      params.push(like, like, like);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT p.*,
          (SELECT COUNT(*) FROM ah_assets a WHERE a.project_id = p.id) AS asset_count,
          (SELECT COUNT(*) FROM ah_content_packages cp WHERE cp.project_id = p.id) AS package_count
         FROM ah_projects p
         ${where}
         ORDER BY p.updated_at DESC, p.name ASC`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapProjectRow(r));
  }

  getProject(idOrSlug: string): AssetHubProject | null {
    const key = idOrSlug.trim();
    if (!key) return null;
    const row = this.db
      .prepare(
        `SELECT p.*,
          (SELECT COUNT(*) FROM ah_assets a WHERE a.project_id = p.id) AS asset_count,
          (SELECT COUNT(*) FROM ah_content_packages cp WHERE cp.project_id = p.id) AS package_count
         FROM ah_projects p
         WHERE p.id = ? OR p.slug = ? OR p.botvis_project_id = ?
         LIMIT 1`,
      )
      .get(key, key, key) as Record<string, unknown> | undefined;
    return row ? this.mapProjectRow(row) : null;
  }

  createProject(input: CreateProjectInput): AssetHubProject {
    const name = input.name.trim();
    if (!name) throw new Error("Project name is required");
    const baseSlug = input.slug?.trim() ? makeSlug(input.slug) : makeSlug(name);
    let slug = baseSlug;
    let suffix = 2;
    while (this.db.prepare("SELECT 1 FROM ah_projects WHERE slug = ?").get(slug)) {
      slug = `${baseSlug}-${suffix}`;
      suffix += 1;
    }
    const now = new Date().toISOString();
    const projectId = makeId("proj");
    this.db
      .prepare(
        `INSERT INTO ah_projects
          (id, name, slug, project_type, category, description, logo_url, botvis_project_id, brand_spec, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        projectId,
        name,
        slug,
        input.project_type ?? "other",
        input.category ?? null,
        input.description ?? null,
        input.logo_url ?? null,
        input.botvis_project_id ?? null,
        JSON.stringify(input.brand_spec ?? {}),
        now,
        now,
      );
    return this.getProject(projectId)!;
  }

  updateProject(projectId: string, patch: UpdateProjectInput): AssetHubProject | null {
    const existing = this.getProject(projectId);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE ah_projects
         SET name = ?, slug = ?, project_type = ?, category = ?, description = ?, logo_url = ?, brand_spec = ?, is_active = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name?.trim() || existing.name,
        patch.slug?.trim() ? makeSlug(patch.slug) : existing.slug,
        patch.project_type ?? existing.project_type,
        patch.category !== undefined ? patch.category : existing.category,
        patch.description !== undefined ? patch.description : existing.description,
        patch.logo_url !== undefined ? patch.logo_url : existing.logo_url,
        JSON.stringify(patch.brand_spec ?? existing.brand_spec),
        patch.is_active !== undefined ? (patch.is_active ? 1 : 0) : existing.is_active ? 1 : 0,
        now,
        existing.id,
      );
    return this.getProject(existing.id);
  }

  deleteProject(projectId: string): boolean {
    const existing = this.getProject(projectId);
    if (!existing) return false;
    const result = this.db.prepare("DELETE FROM ah_projects WHERE id = ?").run(existing.id);
    return Number(result.changes) > 0;
  }

  ensureDefaultProject(): AssetHubProject {
    const existing = this.listProjects({ includeInactive: true });
    if (existing[0]) return existing[0];
    return this.createProject({
      name: "默认项目",
      slug: "default",
      project_type: "other",
      description: "Botvis 本地数据中心默认项目",
    });
  }

  private mapAssetRow(row: Record<string, unknown>): AssetHubAsset {
    const r2Key = String(row.r2_key);
    const thumbKey = row.thumbnail_r2_key ? String(row.thumbnail_r2_key) : null;
    const localFilePath = this.resolveMediaFilePath(r2Key) ?? undefined;
    return {
      id: String(row.id),
      project_id: row.project_id ? String(row.project_id) : null,
      project_name: row.project_name ? String(row.project_name) : null,
      scope: (row.scope as AssetHubScope) || "project",
      title: String(row.title),
      description: row.description ? String(row.description) : null,
      asset_category: (row.asset_category as AssetHubAssetCategory) || "general",
      production_role: String(row.production_role || "general"),
      media_type: (row.media_type as AssetHubMediaType) || "document",
      mime_type: row.mime_type ? String(row.mime_type) : null,
      r2_key: r2Key,
      thumbnail_r2_key: thumbKey,
      original_filename: row.original_filename ? String(row.original_filename) : null,
      ...(localFilePath ? { local_file_path: localFilePath } : {}),
      file_size_bytes: Number(row.file_size_bytes ?? 0),
      width: row.width != null ? Number(row.width) : null,
      height: row.height != null ? Number(row.height) : null,
      duration_sec: row.duration_sec != null ? Number(row.duration_sec) : null,
      aspect_ratio: row.aspect_ratio ? String(row.aspect_ratio) : null,
      tags: parseStringArray(row.tags),
      status: (row.status as AssetHubAssetStatus) || "approved",
      is_reusable: Boolean(row.is_reusable),
      is_public_shared: Boolean(row.is_public_shared),
      origin_type: String(row.origin_type || "human_upload"),
      metadata: parseJsonObject(row.metadata),
      media_url: this.signMediaUrl(r2Key),
      thumbnail_url: thumbKey ? this.signMediaUrl(thumbKey) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  saveAsset(input: SaveAssetInput): AssetHubAsset {
    const title = input.title.trim();
    if (!title) throw new Error("Asset title is required");

    const scope: AssetHubScope = input.scope ?? (input.project_id ? "project" : "public");
    let projectId: string | null = input.project_id?.trim() || null;
    if (projectId) {
      const resolvedProj = this.getProject(projectId);
      if (!resolvedProj) {
        throw new Error(`Project "${projectId}" not found`);
      }
      projectId = resolvedProj.id;
    }

    const assetId = makeId("asset");
    const now = new Date();
    const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const bucketFolder = scope === "public" || !projectId ? "public" : projectId;

    let originalFilename = input.original_filename?.trim() || null;
    let fileBytes: Buffer;
    if (input.source_file_path?.trim()) {
      const srcPath = NodePath.resolve(input.source_file_path.trim());
      if (!NodeFS.existsSync(srcPath) || !NodeFS.statSync(srcPath).isFile()) {
        throw new Error(`Source file does not exist: ${srcPath}`);
      }
      if (!originalFilename) {
        originalFilename = NodePath.basename(srcPath);
      }
      fileBytes = NodeFS.readFileSync(srcPath);
    } else if (input.content_buffer) {
      fileBytes = Buffer.from(input.content_buffer);
    } else if (typeof input.content_base64 === "string" && input.content_base64.trim()) {
      const cleaned = input.content_base64.replace(/^data:[^;]+;base64,/, "");
      fileBytes = Buffer.from(cleaned, "base64");
    } else if (typeof input.content_text === "string") {
      fileBytes = Buffer.from(input.content_text, "utf8");
      if (!originalFilename) originalFilename = `${assetId}.md`;
    } else {
      throw new Error(
        "Asset content is required (provide source_file_path, content_buffer, content_base64, or content_text)",
      );
    }

    const mimeType = inferMimeType(originalFilename, input.mime_type);
    const mediaType = input.media_type ?? inferMediaType(mimeType, originalFilename);
    const ext =
      (originalFilename ? NodePath.extname(originalFilename).toLowerCase() : "") ||
      EXT_BY_MIME[mimeType] ||
      ".bin";
    const safeExt = /^\.[a-z0-9]{1,8}$/i.test(ext) ? ext : ".bin";
    const r2Key = `${bucketFolder}/${ym}/${assetId}${safeExt}`;
    const destPath = this.resolveMediaFilePath(r2Key);
    if (!destPath) throw new Error("Failed to resolve media file path");

    NodeFS.mkdirSync(NodePath.dirname(destPath), { recursive: true });
    NodeFS.writeFileSync(destPath, fileBytes);

    let thumbKey: string | null = null;
    if (input.thumbnail_file_path?.trim() || input.thumbnail_buffer) {
      const thumbBytes = input.thumbnail_buffer
        ? Buffer.from(input.thumbnail_buffer)
        : NodeFS.readFileSync(NodePath.resolve(input.thumbnail_file_path!.trim()));
      const thumbExt = input.thumbnail_file_path
        ? NodePath.extname(input.thumbnail_file_path).toLowerCase() || ".jpg"
        : ".jpg";
      const safeThumbExt = /^\.[a-z0-9]{1,8}$/i.test(thumbExt) ? thumbExt : ".jpg";
      thumbKey = `thumbnails/${ym}/${assetId}${safeThumbExt}`;
      const thumbDest = this.resolveMediaFilePath(thumbKey);
      if (thumbDest) {
        NodeFS.mkdirSync(NodePath.dirname(thumbDest), { recursive: true });
        NodeFS.writeFileSync(thumbDest, thumbBytes);
      }
    }

    const nowIso = now.toISOString();
    this.db
      .prepare(
        `INSERT INTO ah_assets (
          id, project_id, scope, title, description, asset_category, production_role,
          media_type, mime_type, r2_key, thumbnail_r2_key, original_filename,
          file_size_bytes, width, height, duration_sec, aspect_ratio, tags,
          status, is_reusable, is_public_shared, origin_type, metadata, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        assetId,
        projectId,
        scope,
        title,
        input.description ?? null,
        input.asset_category ?? "general",
        input.production_role ?? "general",
        mediaType,
        mimeType,
        r2Key,
        thumbKey,
        originalFilename,
        fileBytes.byteLength,
        input.width ?? null,
        input.height ?? null,
        input.duration_sec ?? null,
        input.aspect_ratio ?? null,
        JSON.stringify([...new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))]),
        input.status ?? "approved",
        input.is_reusable !== false ? 1 : 0,
        input.is_public_shared ? 1 : 0,
        input.origin_type ?? "human_upload",
        JSON.stringify(input.metadata ?? {}),
        nowIso,
        nowIso,
      );

    return this.getAsset(assetId)!;
  }

  getAsset(assetId: string): AssetHubAsset | null {
    const row = this.db
      .prepare(
        `SELECT a.*, p.name AS project_name
         FROM ah_assets a
         LEFT JOIN ah_projects p ON p.id = a.project_id
         WHERE a.id = ? LIMIT 1`,
      )
      .get(assetId) as Record<string, unknown> | undefined;
    return row ? this.mapAssetRow(row) : null;
  }

  listAssets(filter: ListAssetsFilter = {}): AssetHubAsset[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filter.project_id) {
      const proj = this.getProject(filter.project_id);
      const pid = proj ? proj.id : filter.project_id;
      clauses.push("a.project_id = ?");
      params.push(pid);
    }
    if (filter.scope && filter.scope !== "all") {
      if (filter.scope === "public") {
        clauses.push("(a.scope = 'public' OR a.is_public_shared = 1)");
      } else {
        clauses.push("a.scope = 'project'");
      }
    }
    if (filter.media_type) {
      clauses.push("a.media_type = ?");
      params.push(filter.media_type);
    }
    if (filter.asset_category) {
      clauses.push("a.asset_category = ?");
      params.push(filter.asset_category);
    }
    if (filter.status) {
      clauses.push("a.status = ?");
      params.push(filter.status);
    }
    if (filter.query?.trim()) {
      const like = `%${filter.query.trim().toLowerCase()}%`;
      clauses.push(
        "(LOWER(a.title) LIKE ? OR LOWER(COALESCE(a.description, '')) LIKE ? OR LOWER(a.tags) LIKE ? OR LOWER(COALESCE(a.original_filename, '')) LIKE ?)",
      );
      params.push(like, like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
    const offset = Math.max(filter.offset ?? 0, 0);

    const rows = this.db
      .prepare(
        `SELECT a.*, p.name AS project_name
         FROM ah_assets a
         LEFT JOIN ah_projects p ON p.id = a.project_id
         ${where}
         ORDER BY a.created_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAssetRow(r));
  }

  updateAsset(assetId: string, patch: UpdateAssetInput): AssetHubAsset | null {
    const existing = this.getAsset(assetId);
    if (!existing) return null;
    const now = new Date().toISOString();
    let projectId = existing.project_id;
    if (patch.project_id !== undefined) {
      if (patch.project_id === null || patch.project_id === "") {
        projectId = null;
      } else {
        const proj = this.getProject(patch.project_id);
        if (!proj) throw new Error(`Project "${patch.project_id}" not found`);
        projectId = proj.id;
      }
    }
    this.db
      .prepare(
        `UPDATE ah_assets
         SET project_id = ?, scope = ?, title = ?, description = ?, asset_category = ?, production_role = ?,
             tags = ?, status = ?, is_reusable = ?, is_public_shared = ?,
             width = ?, height = ?, duration_sec = ?, aspect_ratio = ?, metadata = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        projectId,
        patch.scope ?? existing.scope,
        patch.title?.trim() || existing.title,
        patch.description !== undefined ? patch.description : existing.description,
        patch.asset_category ?? existing.asset_category,
        patch.production_role ?? existing.production_role,
        JSON.stringify(
          patch.tags !== undefined
            ? [...new Set(patch.tags.map((t) => t.trim()).filter(Boolean))]
            : existing.tags,
        ),
        patch.status ?? existing.status,
        patch.is_reusable !== undefined
          ? patch.is_reusable
            ? 1
            : 0
          : existing.is_reusable
            ? 1
            : 0,
        patch.is_public_shared !== undefined
          ? patch.is_public_shared
            ? 1
            : 0
          : existing.is_public_shared
            ? 1
            : 0,
        patch.width !== undefined ? patch.width : existing.width,
        patch.height !== undefined ? patch.height : existing.height,
        patch.duration_sec !== undefined ? patch.duration_sec : existing.duration_sec,
        patch.aspect_ratio !== undefined ? patch.aspect_ratio : existing.aspect_ratio,
        JSON.stringify(patch.metadata !== undefined ? patch.metadata : existing.metadata),
        now,
        existing.id,
      );
    return this.getAsset(existing.id);
  }

  deleteAsset(assetId: string): boolean {
    const existing = this.getAsset(assetId);
    if (!existing) return false;
    const res = this.db.prepare("DELETE FROM ah_assets WHERE id = ?").run(existing.id);
    if (Number(res.changes) > 0) {
      const filePath = this.resolveMediaFilePath(existing.r2_key);
      if (filePath && NodeFS.existsSync(filePath)) {
        try {
          NodeFS.unlinkSync(filePath);
        } catch {
          // Best-effort cleanup.
        }
      }
      if (existing.thumbnail_r2_key) {
        const thumbPath = this.resolveMediaFilePath(existing.thumbnail_r2_key);
        if (thumbPath && NodeFS.existsSync(thumbPath)) {
          try {
            NodeFS.unlinkSync(thumbPath);
          } catch {
            // Best-effort cleanup.
          }
        }
      }
      return true;
    }
    return false;
  }

  getAssetDownloadUrls(assetIds: ReadonlyArray<string>): Array<{
    asset_id: string;
    r2_key: string;
    download_url: string;
    thumbnail_url: string | null;
    media_type: AssetHubMediaType;
    mime_type: string | null;
    local_file_path?: string;
  }> {
    const result: Array<{
      asset_id: string;
      r2_key: string;
      download_url: string;
      thumbnail_url: string | null;
      media_type: AssetHubMediaType;
      mime_type: string | null;
      local_file_path?: string;
    }> = [];
    for (const rawId of assetIds) {
      const asset = this.getAsset(rawId);
      if (!asset) continue;
      result.push({
        asset_id: asset.id,
        r2_key: asset.r2_key,
        download_url: asset.media_url,
        thumbnail_url: asset.thumbnail_url,
        media_type: asset.media_type,
        mime_type: asset.mime_type,
        ...(asset.local_file_path ? { local_file_path: asset.local_file_path } : {}),
      });
    }
    return result;
  }

  private loadPackageAttachedAssets(packageId: string): AssetHubPackageAttachedAsset[] {
    const rows = this.db
      .prepare(
        `SELECT pa.asset_id, pa.role_in_package, pa.sort_order,
                a.title, a.asset_category, a.production_role, a.media_type, a.mime_type,
                a.r2_key, a.thumbnail_r2_key, a.file_size_bytes, a.width, a.height,
                a.duration_sec, a.aspect_ratio, a.status, a.is_reusable
         FROM ah_package_assets pa
         JOIN ah_assets a ON a.id = pa.asset_id
         WHERE pa.package_id = ?
         ORDER BY pa.sort_order ASC, pa.asset_id ASC`,
      )
      .all(packageId) as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const r2Key = String(row.r2_key);
      const thumbKey = row.thumbnail_r2_key ? String(row.thumbnail_r2_key) : null;
      return {
        asset_id: String(row.asset_id),
        sort_order: Number(row.sort_order ?? 0),
        role_in_package: (row.role_in_package as AssetHubPackageAssetRole) || "primary_media",
        title: String(row.title),
        asset_category: (row.asset_category as AssetHubAssetCategory) || "general",
        production_role: String(row.production_role || "general"),
        media_type: (row.media_type as AssetHubMediaType) || "document",
        mime_type: row.mime_type ? String(row.mime_type) : null,
        r2_key: r2Key,
        thumbnail_r2_key: thumbKey,
        file_size_bytes: Number(row.file_size_bytes ?? 0),
        width: row.width != null ? Number(row.width) : null,
        height: row.height != null ? Number(row.height) : null,
        duration_sec: row.duration_sec != null ? Number(row.duration_sec) : null,
        aspect_ratio: row.aspect_ratio ? String(row.aspect_ratio) : null,
        status: (row.status as AssetHubAssetStatus) || "approved",
        is_reusable: Boolean(row.is_reusable),
        media_url: this.signMediaUrl(r2Key),
        thumbnail_url: thumbKey ? this.signMediaUrl(thumbKey) : null,
      };
    });
  }

  private loadPackagePublishRecords(packageId: string): AssetHubPublishRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM ah_publish_records WHERE package_id = ? ORDER BY published_at DESC, created_at DESC`,
      )
      .all(packageId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      package_id: String(row.package_id),
      account_id: row.account_id ? String(row.account_id) : null,
      account_handle: row.account_handle ? String(row.account_handle) : null,
      account_display_name: row.account_display_name ? String(row.account_display_name) : null,
      platform: String(row.platform),
      external_post_id: row.external_post_id ? String(row.external_post_id) : null,
      post_url: row.post_url ? String(row.post_url) : null,
      status: (row.status as AssetHubPublishRecord["status"]) || "published",
      error_message: row.error_message ? String(row.error_message) : null,
      published_at: String(row.published_at),
    }));
  }

  private mapPackageRow(row: Record<string, unknown>): AssetHubContentPackage {
    const pkgId = String(row.id);
    return {
      id: pkgId,
      project_id: String(row.project_id),
      ...(row.project_name ? { project_name: String(row.project_name) } : {}),
      ...(row.project_slug ? { project_slug: String(row.project_slug) } : {}),
      proposal_id: String(row.proposal_id || ""),
      version: Number(row.version ?? 1),
      platform: String(row.platform),
      target_platforms: parseStringArray(row.target_platforms),
      title: row.title != null ? String(row.title) : null,
      body_text: String(row.body_text ?? ""),
      first_comment: row.first_comment != null ? String(row.first_comment) : null,
      hashtags: parseStringArray(row.hashtags),
      platform_meta: parseJsonObject(row.platform_meta),
      generation_cost_usd: Number(row.generation_cost_usd ?? 0),
      status: (row.status as AssetHubPackageStatus) || "pending_review",
      review_feedback: row.review_feedback != null ? String(row.review_feedback) : null,
      reviewed_at: row.reviewed_at != null ? String(row.reviewed_at) : null,
      created_by_agent_id: row.created_by_agent_id != null ? String(row.created_by_agent_id) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      attached_assets: this.loadPackageAttachedAssets(pkgId),
      publish_records: this.loadPackagePublishRecords(pkgId),
    };
  }

  private replacePackageAssets(
    packageId: string,
    assets: ReadonlyArray<{
      readonly asset_id: string;
      readonly role_in_package?: AssetHubPackageAssetRole | undefined;
      readonly sort_order?: number | undefined;
    }>,
  ): void {
    this.db.prepare("DELETE FROM ah_package_assets WHERE package_id = ?").run(packageId);
    const insert = this.db.prepare(
      `INSERT OR REPLACE INTO ah_package_assets (package_id, asset_id, role_in_package, sort_order)
       VALUES (?, ?, ?, ?)`,
    );
    assets.forEach((item, index) => {
      if (!this.getAsset(item.asset_id)) {
        throw new Error(`Attached asset "${item.asset_id}" not found`);
      }
      insert.run(
        packageId,
        item.asset_id,
        item.role_in_package ?? "primary_media",
        item.sort_order ?? index,
      );
    });
  }

  createPackage(input: SavePackageInput): AssetHubContentPackage {
    const project = this.getProject(input.project_id);
    if (!project) throw new Error(`Project "${input.project_id}" not found`);
    const platform = input.platform.trim().toLowerCase();
    if (!platform) throw new Error("Platform is required");

    const pkgId = makeId("pkg");
    const now = new Date().toISOString();
    const targetPlatforms = input.target_platforms?.length
      ? [...new Set(input.target_platforms.map((p) => p.trim().toLowerCase()).filter(Boolean))]
      : [platform];

    this.db
      .prepare(
        `INSERT INTO ah_content_packages (
          id, project_id, proposal_id, version, platform, target_platforms,
          title, body_text, first_comment, hashtags, platform_meta,
          generation_cost_usd, status, review_feedback, reviewed_at,
          created_by_agent_id, created_at, updated_at
        ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?, ?)`,
      )
      .run(
        pkgId,
        project.id,
        input.proposal_id ?? "",
        platform,
        JSON.stringify(targetPlatforms),
        input.title ?? null,
        input.body_text ?? "",
        input.first_comment ?? null,
        JSON.stringify((input.hashtags ?? []).map((h) => h.trim()).filter(Boolean)),
        JSON.stringify(input.platform_meta ?? {}),
        input.status ?? "approved",
        input.created_by_agent_id ?? null,
        now,
        now,
      );

    if (input.attached_assets?.length) {
      this.replacePackageAssets(pkgId, input.attached_assets);
    }

    return this.getPackage(pkgId)!;
  }

  getPackage(packageId: string): AssetHubContentPackage | null {
    const row = this.db
      .prepare(
        `SELECT cp.*, p.name AS project_name, p.slug AS project_slug
         FROM ah_content_packages cp
         LEFT JOIN ah_projects p ON p.id = cp.project_id
         WHERE cp.id = ? LIMIT 1`,
      )
      .get(packageId) as Record<string, unknown> | undefined;
    return row ? this.mapPackageRow(row) : null;
  }

  listPackages(filter: ListPackagesFilter = {}): AssetHubContentPackage[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filter.package_id !== undefined) {
      clauses.push("cp.id = ?");
      params.push(filter.package_id);
    }
    if (filter.project_id) {
      const proj = this.getProject(filter.project_id);
      clauses.push("cp.project_id = ?");
      params.push(proj ? proj.id : filter.project_id);
    }
    if (filter.platform?.trim()) {
      const plat = filter.platform.trim().toLowerCase();
      clauses.push(
        "(LOWER(cp.platform) = ? OR LOWER(cp.target_platforms) LIKE ? OR EXISTS (SELECT 1 FROM ah_publish_records pr WHERE pr.package_id = cp.id AND LOWER(pr.platform) = ?))",
      );
      params.push(plat, `%"${plat}"%`, plat);
    }
    if (filter.status?.trim()) {
      clauses.push("cp.status = ?");
      params.push(filter.status.trim());
    }
    if (filter.query?.trim()) {
      const like = `%${filter.query.trim().toLowerCase()}%`;
      clauses.push(
        "(LOWER(COALESCE(cp.title, '')) LIKE ? OR LOWER(cp.body_text) LIKE ? OR LOWER(cp.hashtags) LIKE ?)",
      );
      params.push(like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    const offset = Math.max(filter.offset ?? 0, 0);

    const rows = this.db
      .prepare(
        `SELECT cp.*, p.name AS project_name, p.slug AS project_slug
         FROM ah_content_packages cp
         LEFT JOIN ah_projects p ON p.id = cp.project_id
         ${where}
         ORDER BY cp.created_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapPackageRow(r));
  }

  updatePackage(packageId: string, patch: UpdatePackageInput): AssetHubContentPackage | null {
    const existing = this.getPackage(packageId);
    if (!existing) return null;
    let projectId = existing.project_id;
    if (patch.project_id) {
      const proj = this.getProject(patch.project_id);
      if (!proj) throw new Error(`Project "${patch.project_id}" not found`);
      projectId = proj.id;
    }
    const now = new Date().toISOString();
    const nextPlatform = patch.platform?.trim().toLowerCase() || existing.platform;
    this.db
      .prepare(
        `UPDATE ah_content_packages
         SET project_id = ?, version = version + 1, platform = ?, target_platforms = ?,
             title = ?, body_text = ?, first_comment = ?, hashtags = ?, platform_meta = ?,
             status = ?, review_feedback = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        projectId,
        nextPlatform,
        JSON.stringify(
          patch.target_platforms !== undefined ? patch.target_platforms : existing.target_platforms,
        ),
        patch.title !== undefined ? patch.title : existing.title,
        patch.body_text !== undefined ? patch.body_text : existing.body_text,
        patch.first_comment !== undefined ? patch.first_comment : existing.first_comment,
        JSON.stringify(patch.hashtags !== undefined ? patch.hashtags : existing.hashtags),
        JSON.stringify(
          patch.platform_meta !== undefined ? patch.platform_meta : existing.platform_meta,
        ),
        patch.status ?? existing.status,
        patch.review_feedback !== undefined ? patch.review_feedback : existing.review_feedback,
        now,
        existing.id,
      );

    if (patch.attached_assets !== undefined) {
      this.replacePackageAssets(existing.id, patch.attached_assets);
    }

    return this.getPackage(existing.id);
  }

  reviewPackage(
    packageId: string,
    decision: AssetHubReviewDecision,
    feedback?: string | null,
  ): { package: AssetHubContentPackage; queued_task_id?: string } {
    const existing = this.getPackage(packageId);
    if (!existing) throw new Error(`Content package "${packageId}" not found`);
    const nextStatus: AssetHubPackageStatus =
      decision === "approve"
        ? "approved"
        : decision === "revision_requested"
          ? "revision_requested"
          : "archived";
    const now = new Date().toISOString();
    const cleanFeedback = feedback?.trim() || null;

    this.db
      .prepare(
        `UPDATE ah_content_packages
         SET status = ?, review_feedback = ?, reviewed_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(nextStatus, cleanFeedback, now, now, existing.id);

    if (decision === "approve") {
      // Also approve attached draft assets, mirroring PAH semantics.
      this.db
        .prepare(
          `UPDATE ah_assets
           SET status = 'approved', updated_at = ?
           WHERE status = 'draft' AND id IN (SELECT asset_id FROM ah_package_assets WHERE package_id = ?)`,
        )
        .run(now, existing.id);
    }

    const updated = this.getPackage(existing.id)!;
    return decision === "approve"
      ? { package: updated, queued_task_id: `local_queue_${existing.id}` }
      : { package: updated };
  }

  deletePackage(packageId: string): boolean {
    const res = this.db.prepare("DELETE FROM ah_content_packages WHERE id = ?").run(packageId);
    return Number(res.changes) > 0;
  }

  createPublishRecord(input: CreatePublishRecordInput): AssetHubPublishRecord {
    const pkg = this.getPackage(input.package_id);
    if (!pkg) throw new Error(`Content package "${input.package_id}" not found`);
    const platform = (input.platform?.trim() || pkg.platform).toLowerCase();
    const idempotencyKey = input.idempotency_key?.trim() || null;
    if (idempotencyKey) {
      const existingByKey = this.db
        .prepare("SELECT id FROM ah_publish_records WHERE idempotency_key = ? LIMIT 1")
        .get(idempotencyKey) as { id?: string } | undefined;
      if (existingByKey?.id) {
        const found = this.loadPackagePublishRecords(pkg.id).find((r) => r.id === existingByKey.id);
        if (found) return found;
      }
    }
    const extPostId = input.external_post_id?.trim() || null;
    const status = input.status ?? "published";
    if (extPostId && status === "published") {
      const existingByPost = this.db
        .prepare(
          "SELECT id FROM ah_publish_records WHERE package_id = ? AND LOWER(platform) = ? AND external_post_id = ? AND status = 'published' LIMIT 1",
        )
        .get(pkg.id, platform, extPostId) as { id?: string } | undefined;
      if (existingByPost?.id) {
        const found = this.loadPackagePublishRecords(pkg.id).find(
          (r) => r.id === existingByPost.id,
        );
        if (found) return found;
      }
    }
    const recordId = makeId("pub");
    const now = new Date().toISOString();
    const publishedAt = input.published_at?.trim() || now;

    this.db
      .prepare(
        `INSERT INTO ah_publish_records (
          id, package_id, account_id, account_handle, account_display_name,
          platform, external_post_id, post_url, status, error_message, published_at, created_at, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        recordId,
        pkg.id,
        input.account_id ?? null,
        input.account_handle ?? null,
        input.account_display_name ?? null,
        platform,
        extPostId,
        input.post_url ?? null,
        status,
        input.error_message ?? null,
        publishedAt,
        now,
        idempotencyKey,
      );

    const mergedTargets = Array.from(
      new Set([pkg.platform, ...pkg.target_platforms, platform].map((p) => p.toLowerCase())),
    );
    if (status === "published") {
      this.db
        .prepare(
          `UPDATE ah_content_packages
           SET status = 'published', target_platforms = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(JSON.stringify(mergedTargets), now, pkg.id);
    } else {
      this.db
        .prepare(
          `UPDATE ah_content_packages
           SET target_platforms = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(JSON.stringify(mergedTargets), now, pkg.id);
    }

    return this.loadPackagePublishRecords(pkg.id).find((r) => r.id === recordId)!;
  }

  deletePublishRecord(recordId: string): boolean {
    const row = this.db
      .prepare("SELECT package_id FROM ah_publish_records WHERE id = ? LIMIT 1")
      .get(recordId) as { package_id?: string } | undefined;
    if (!row?.package_id) return false;
    const res = this.db.prepare("DELETE FROM ah_publish_records WHERE id = ?").run(recordId);
    if (Number(res.changes) <= 0) return false;

    const remaining = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM ah_publish_records WHERE package_id = ? AND status = 'published'",
      )
      .get(row.package_id) as { cnt?: number };
    if (!remaining?.cnt) {
      this.db
        .prepare(
          `UPDATE ah_content_packages SET status = 'approved', updated_at = ? WHERE id = ? AND status = 'published'`,
        )
        .run(new Date().toISOString(), row.package_id);
    }
    return true;
  }

  getStorageStats(): LocalAssetHubStorageStats {
    const counts = this.db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM ah_assets) AS totalAssets,
          (SELECT COUNT(*) FROM ah_content_packages) AS totalPackages,
          (SELECT COUNT(*) FROM ah_projects WHERE is_active = 1) AS totalProjects,
          (SELECT COUNT(*) FROM ah_publish_records) AS totalPublishRecords,
          (SELECT COALESCE(SUM(file_size_bytes), 0) FROM ah_assets) AS totalMediaBytes`,
      )
      .get() as Record<string, number>;

    const typeRows = this.db
      .prepare(
        `SELECT media_type, COUNT(*) AS cnt, COALESCE(SUM(file_size_bytes), 0) AS bytes
         FROM ah_assets GROUP BY media_type`,
      )
      .all() as Array<{ media_type: string; cnt: number; bytes: number }>;

    const byMediaType: Record<string, { count: number; bytes: number }> = {};
    for (const r of typeRows) {
      byMediaType[r.media_type] = { count: Number(r.cnt), bytes: Number(r.bytes) };
    }

    const disk = statDiskSpaceForPath(this.storageDir);
    return {
      totalAssets: Number(counts.totalAssets ?? 0),
      totalPackages: Number(counts.totalPackages ?? 0),
      totalProjects: Number(counts.totalProjects ?? 0),
      totalPublishRecords: Number(counts.totalPublishRecords ?? 0),
      totalMediaBytes: Number(counts.totalMediaBytes ?? 0),
      diskFreeBytes: disk.freeBytes,
      diskTotalBytes: disk.totalBytes,
      byMediaType,
    };
  }
}
