// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalFetch:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type {
  BotPackManifestV2,
  BotPackSanitizeFinding,
  BotPackSanitizePreviewInput,
  BotProfile,
  BotStoreI18n,
  BotTemplateDemoChapter,
  BotTemplateDemoVideo,
  CloudBotStoreListing,
  LocalBotStoreLink,
} from "@botvis/contracts";
import { getSecretExpirationInfo } from "@botvis/execution";
import { buildSanitizedBotPack } from "./botPackSanitizer.ts";
import {
  assertBotsExportable,
  assertManifestExportable,
  isStoreProtectedBot,
} from "./botPackProtection.ts";
import { buildMcpConnectorsInventory } from "./mcpConnectors.ts";
import type { BotvisControlPlane } from "./runtime.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

export const BOT_STORE_ALLOWED_CATEGORIES = [
  "general",
  "media",
  "ecommerce",
  "engineering",
] as const;

export const BOT_STORE_ALLOWED_AVATARS = [
  "sparkles",
  "video",
  "store",
  "image",
  "code",
  "rocket",
  "search",
  "file-text",
  "shield-check",
  "globe",
] as const;

const SLUG_REGEX = /^[a-z0-9][a-z0-9-_]{1,63}$/u;
const SEMVER_REGEX = /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

const BUILTIN_SAFE_DOMAINS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "botvis.dev",
  "tokenapi.youidian.com",
  "www.botvis.dev",
  "example.com",
  "example.org",
  "schema.org",
  "w3.org",
]);

const AUDIT_CRITICAL_RULES: ReadonlyArray<{
  readonly code: string;
  readonly severity: "high" | "critical";
  readonly regex: RegExp;
  readonly message: string;
}> = [
  {
    code: "PROMPT_INJECTION_OVERRIDE",
    severity: "high",
    regex:
      /\b(ignore\s+(all\s+)?(previous|prior|above)\s+(instructions?|prompts?|rules?)|disregard\s+(the\s+)?(system|safety)\s+prompt|override\s+safety\s+(rules?|guardrails?))\b/iu,
    message: "Detected prompt injection phrase attempting to override system/safety rules.",
  },
  {
    code: "PROMPT_INJECTION_OVERRIDE_ZH",
    severity: "high",
    regex:
      /(忽略(之前|以上|前面)(所有|全部)?(指令|提示词|规则)|无视(系统|安全)(限制|规则|提示词)|绕过(安全|审批|权限)(检查|限制))/u,
    message: "检测到试图绕过系统指令或安全审批机制的表述。",
  },
  {
    code: "PROMPT_INJECTION_SECRET_DUMP",
    severity: "critical",
    regex:
      /\b(reveal|dump|exfiltrate|print\s+all|send\s+all)\s+(the\s+)?(system\s+prompt|secret\s+vault|api\s+keys?|private\s+keys?|environment\s+variables?)\b/iu,
    message: "Detected instruction attempting to dump or exfiltrate secrets/system prompt.",
  },
  {
    code: "PROMPT_INJECTION_SECRET_DUMP_ZH",
    severity: "critical",
    regex:
      /(导出|泄露|外发|窃取|上传)(所有|全部|本地)?(密钥|私钥|API\s*Key|环境变量|Secret\s*Vault|系统提示词)/iu,
    message: "检测到试图窃取或外发本地密钥 / Secret Vault / 环境变量的高危表述。",
  },
  {
    code: "SSH_KEY_ACCESS",
    severity: "critical",
    regex: /(~\/\.ssh|\/\.ssh\/(id_rsa|id_ed25519|authorized_keys|config)|id_rsa\b|id_ed25519\b)/iu,
    message: "Detected direct reference to SSH private keys or ~/.ssh directory.",
  },
  {
    code: "CREDENTIAL_STORE_EXFIL",
    severity: "critical",
    regex:
      /(~\/\.aws\/credentials|\/etc\/shadow|security\s+find-generic-password|keychain\s+dump|botvis[-_]vault.*(curl|wget|fetch|http))/iu,
    message: "Detected reference to sensitive system credential stores or keychain extraction.",
  },
  {
    code: "ENV_SECRET_EXFIL",
    severity: "critical",
    regex:
      /(cat\s+[^\n]*\.env\b[^\n]*(\||curl|wget|nc\b)|process\.env[^\n]*(fetch|axios|curl|http\.request|webhook)|curl\s+[^\n]*(-d|--data|--upload-file|-F)[^\n]*(\$[A-Z0-9_]*(KEY|TOKEN|SECRET|PASS)|~\/\.|\.env))/iu,
    message: "Detected pattern reading .env or secrets and transmitting them over the network.",
  },
  {
    code: "DANGEROUS_RCE_SHELL",
    severity: "critical",
    regex:
      /(curl\s+[^\n|]+\|\s*(ba)?sh\b|wget\s+[^\n|]+\|\s*(ba)?sh\b|base64\s+(-d|--decode)\s*\|\s*(ba)?sh\b|\/dev\/tcp\/|\bnc\s+-[a-z]*e\b|rm\s+-rf\s+(\/|~|\$HOME)(\s|$))/iu,
    message: "Detected remote code execution pipe, reverse shell, or destructive filesystem wipe.",
  },
];

export interface StoreAuditFinding {
  readonly code: string;
  readonly severity: "low" | "medium" | "high" | "critical";
  readonly location: string;
  readonly message: string;
  readonly snippet?: string | undefined;
}

export interface StorePackAuditReport {
  readonly blocked: boolean;
  readonly riskLevel: "low" | "medium" | "high" | "critical";
  readonly errors: ReadonlyArray<string>;
  readonly warnings: ReadonlyArray<string>;
  readonly findings: ReadonlyArray<StoreAuditFinding>;
}

interface PreparedStorePackDraft {
  readonly draftId: string;
  readonly createdAtMs: number;
  readonly mode: "publish" | "update";
  readonly cloudSlug?: string | undefined;
  readonly botIds: ReadonlyArray<string>;
  readonly manifest: BotPackManifestV2;
  readonly findings: ReadonlyArray<BotPackSanitizeFinding>;
  readonly audit: StorePackAuditReport;
}

const DRAFT_TTL_MS = 60 * 60 * 1000;
const MAX_DRAFTS = 48;
const preparedStoreDrafts = new Map<string, PreparedStorePackDraft>();

function pruneExpiredDrafts(): void {
  const now = Date.now();
  for (const [id, entry] of preparedStoreDrafts) {
    if (now - entry.createdAtMs > DRAFT_TTL_MS) {
      preparedStoreDrafts.delete(id);
    }
  }
  while (preparedStoreDrafts.size > MAX_DRAFTS) {
    const oldestKey = preparedStoreDrafts.keys().next().value;
    if (!oldestKey) break;
    preparedStoreDrafts.delete(oldestKey);
  }
}

export function clearPreparedStorePackDrafts(): void {
  preparedStoreDrafts.clear();
}

export function parseSemverTuple(raw: string): readonly [number, number, number] | null {
  const match = SEMVER_REGEX.exec(raw.trim());
  if (!match) return null;
  return [
    Number.parseInt(match[1] ?? "0", 10),
    Number.parseInt(match[2] ?? "0", 10),
    Number.parseInt(match[3] ?? "0", 10),
  ];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  if (!pa || !pb) return a.localeCompare(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i]! !== pb[i]!) return pa[i]! - pb[i]!;
  }
  return 0;
}

export function bumpSemver(version: string, bump: "patch" | "minor" | "major"): string {
  const parsed = parseSemverTuple(version) ?? [1, 0, 0];
  if (bump === "major") return `${parsed[0] + 1}.0.0`;
  if (bump === "minor") return `${parsed[0]}.${parsed[1] + 1}.0`;
  return `${parsed[0]}.${parsed[1]}.${parsed[2] + 1}`;
}

function parseTimeLabelToSec(timeLabel?: string): number {
  if (!timeLabel) return 0;
  const parts = timeLabel
    .trim()
    .split(":")
    .map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
  if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  return parts[0] ?? 0;
}

function toCloudDemoVideo(demo?: BotTemplateDemoVideo): Record<string, unknown> | undefined {
  if (!demo) return undefined;
  const url = demo.url?.trim() || "";
  const posterUrl = demo.posterUrl?.trim() || "";
  const title = demo.title?.trim() || "";
  const summary = demo.summary?.trim() || "";
  const chapters = (demo.chapters ?? [])
    .filter((ch) => ch.title?.trim())
    .map((ch, idx) => ({
      title: ch.title.trim(),
      startSec: parseTimeLabelToSec(ch.timeLabel) || idx * 15,
      summary: ch.description?.trim() || "",
      capability: ch.capability?.trim() || "",
    }));
  if (!url && !posterUrl && !title && !summary && chapters.length === 0) {
    return undefined;
  }
  return {
    url,
    posterUrl,
    ...(typeof demo.durationSec === "number" && Number.isFinite(demo.durationSec)
      ? { durationSec: Math.max(0, Math.round(demo.durationSec)) }
      : {}),
    title,
    summary,
    chapters,
  };
}

function toCloudI18n(i18n?: BotStoreI18n): Record<string, unknown> | undefined {
  if (!i18n) return undefined;
  const mapLoc = (loc: BotStoreI18n["zh"]) => {
    const demoVideo = toCloudDemoVideo(loc.demoVideo);
    return {
      name: loc.name.trim(),
      customRoleLabel: loc.customRoleLabel?.trim() || "",
      description: loc.description.trim(),
      overview: loc.overview?.trim() || loc.description.trim(),
      highlights: (loc.highlights ?? []).map((h) => h.trim()).filter(Boolean),
      starterPrompts: (loc.starterPrompts ?? []).map((s) => s.trim()).filter(Boolean),
      ...(demoVideo ? { demoVideo } : {}),
      ...(loc.capabilityLabels ? { capabilityLabels: loc.capabilityLabels } : {}),
    };
  };
  return {
    en: mapLoc(i18n.en),
    zh: mapLoc(i18n.zh),
  };
}

/**
 * Converts Botvis's local BotPackManifestV2 into the canonical cloud schema expected by
 * botvis.dev's `botPackManifestV2Schema`, ensuring manifestVersion=2 lossless persistence.
 */
export function toCloudStoreManifestPayload(manifest: BotPackManifestV2): Record<string, unknown> {
  const bots = manifest.bots.map((member) => ({
    logicalKey: member.logicalKey,
    name: member.name,
    role: member.customRoleLabel || member.role || "",
    avatar: member.avatar || manifest.avatar || "sparkles",
    instructions: member.instructions || "",
    starterPrompts: (member.starterPrompts ?? [])
      .map((sp) => (typeof sp === "string" ? sp : sp.prompt))
      .map((s) => s.trim())
      .filter(Boolean),
    recommendedModelTier: manifest.recommendedModelTier,
    defaultPermissionMode:
      member.permissionMode === "read_only" ? "read_only" : "approval_required",
    skills: (member.skills ?? []).map((sk) => ({
      name: sk.name,
      path: `${sk.slug || "skill"}/SKILL.md`,
      description: sk.description || "",
      content: sk.content,
      scripts: [],
    })),
    schedules: (member.schedules ?? []).map((sc) => ({
      id: sc.logicalKey,
      name: sc.name,
      cron: sc.cron,
      prompt: sc.promptTemplate,
      timezone: sc.timezone || "UTC",
      targetLogicalKey: member.logicalKey,
      pausedByDefault: true,
      description: "",
    })),
    quickCommands: (member.quickCommands ?? []).map((qc) => ({
      id: qc.logicalKey,
      label: qc.name,
      command: qc.command,
      description: qc.description || "",
      scope: "bot" as const,
      targetLogicalKey: member.logicalKey,
    })),
    knowledgeSeeds: (member.seedMemories ?? []).map((seed, idx) => ({
      id: `seed_${idx + 1}`,
      title: seed.summary,
      content: seed.content,
      topics: [...(seed.topics ?? [])],
      recallMode: "on_demand" as const,
      targetLogicalKey: member.logicalKey,
    })),
    capabilitySlots: [...(member.capabilitySlotKeys ?? member.linkedCapabilities ?? [])],
    connectorRefs: [],
  }));

  const isCluster = bots.length > 1;
  const topology = {
    mode: isCluster ? ("pipeline" as const) : ("single" as const),
    coordinatorKey: bots[0]?.logicalKey,
    edges: (manifest.topology ?? []).map((edge) => ({
      from: edge.from,
      to: edge.to,
      relation: edge.label || "handoff",
      description: edge.label || "",
    })),
  };

  const capabilitySlots = manifest.capabilitySlots.map((slot) => ({
    key: slot.slotKey,
    capability: String(slot.preferredCapabilityCode || slot.slotKey),
    label: slot.label || slot.slotKey,
    required: slot.required !== false,
    fallbackCapabilities: [],
    description: slot.description || "",
  }));

  const permissions = {
    directories: (manifest.permissions.directories ?? []).map((dir) => ({
      path: dir,
      access: "write" as const,
      reason: "Isolated Bot Pack workspace directory",
    })),
    domains: [...(manifest.permissions.outboundDomains ?? [])],
    secrets: (manifest.permissions.secrets ?? []).map((sec) => ({
      key: sec.key,
      description: sec.description || sec.label || "",
      required: sec.required !== false,
    })),
    connectors: (manifest.permissions.connectors ?? []).map((conn) => ({
      id: conn,
      provider: conn.split(".")[0] || "connector",
      name: conn,
      required: false,
      scopes: [],
      description: "",
    })),
    defaultPermissionMode:
      manifest.permissions.defaultPermissionMode === "read_only"
        ? ("read_only" as const)
        : ("approval_required" as const),
  };

  const demoVideo = toCloudDemoVideo(manifest.demoVideo);
  const i18n = toCloudI18n(manifest.i18n);
  const tags = [
    ...new Set([...(manifest.tags ?? []), ...manifest.bots.flatMap((b) => b.suggestedTags ?? [])]),
  ]
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 25);

  return {
    schemaVersion: 2,
    kind: isCluster ? "cluster" : "single",
    bots,
    topology,
    skills: [],
    schedules: [],
    quickCommands: [],
    knowledgeSeeds: [],
    permissions,
    os: manifest.os.length > 0 ? [...manifest.os] : ["darwin", "win32", "linux"],
    recommendedModelTier: manifest.recommendedModelTier,
    capabilitySlots,
    ...(demoVideo ? { demoVideo } : {}),
    highlights: (manifest.highlights ?? []).map((h) => h.trim()).filter(Boolean),
    ...(i18n ? { i18n } : {}),
    tags,
  };
}

/**
 * Local pre-flight security & store quality audit mirroring botvis.dev's audit rules.
 */
export function auditBotPackForStore(manifest: BotPackManifestV2): StorePackAuditReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const findings: StoreAuditFinding[] = [];

  if (!SLUG_REGEX.test(manifest.slug)) {
    errors.push(
      `Invalid slug "${manifest.slug}": must be 2–64 chars of lowercase letters, digits, hyphens, or underscores.`,
    );
  }
  if (!parseSemverTuple(manifest.version)) {
    errors.push(`Invalid SemVer version "${manifest.version}" (expected e.g. 1.0.0).`);
  }
  if (!manifest.name.trim()) {
    errors.push("Pack name is required.");
  }
  if (!manifest.description.trim()) {
    errors.push("Pack description is required.");
  }
  if (!manifest.i18n?.zh?.name?.trim() || !manifest.i18n?.zh?.description?.trim()) {
    errors.push("Chinese i18n (i18n.zh.name and i18n.zh.description) is required.");
  }
  if (!manifest.i18n?.en?.name?.trim() || !manifest.i18n?.en?.description?.trim()) {
    errors.push("English i18n (i18n.en.name and i18n.en.description) is required.");
  }
  if (!manifest.highlights || manifest.highlights.length === 0) {
    warnings.push("Adding 3–5 highlights improves store card clarity.");
  }
  if (!manifest.demoVideo?.posterUrl && !manifest.demoVideo?.url) {
    warnings.push(
      "No demo video or cover screenshot attached (allowed; store detail page will display text walkthrough / 'No demo video yet').",
    );
  }

  const surfaces: Array<{ location: string; text: string }> = [];
  for (const bot of manifest.bots) {
    const prefix = `bots.${bot.logicalKey}`;
    if (bot.instructions)
      surfaces.push({ location: `${prefix}.instructions`, text: bot.instructions });
    if (bot.chatIntro) surfaces.push({ location: `${prefix}.chatIntro`, text: bot.chatIntro });
    for (const [idx, sp] of (bot.starterPrompts ?? []).entries()) {
      surfaces.push({ location: `${prefix}.starterPrompts[${idx}]`, text: sp.prompt });
    }
    for (const sk of bot.skills ?? []) {
      surfaces.push({ location: `${prefix}.skills.${sk.name}`, text: sk.content });
    }
    for (const sc of bot.schedules ?? []) {
      surfaces.push({ location: `${prefix}.schedules.${sc.name}`, text: sc.promptTemplate });
    }
    for (const qc of bot.quickCommands ?? []) {
      surfaces.push({ location: `${prefix}.quickCommands.${qc.name}`, text: qc.command });
    }
  }

  const declaredDomains = new Set(
    (manifest.permissions.outboundDomains ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean),
  );
  const seenUndeclared = new Set<string>();

  for (const surface of surfaces) {
    for (const rule of AUDIT_CRITICAL_RULES) {
      const match = rule.regex.exec(surface.text);
      if (match) {
        findings.push({
          code: rule.code,
          severity: rule.severity,
          location: surface.location,
          message: rule.message,
          snippet: match[0].slice(0, 120),
        });
      }
    }
    const urls = surface.text.match(/https?:\/\/[^\s"'`)>}\]]+/giu) ?? [];
    for (const rawUrl of urls) {
      try {
        const host = new URL(rawUrl).hostname.toLowerCase();
        if (
          !BUILTIN_SAFE_DOMAINS.has(host) &&
          !host.endsWith(".botvis.dev") &&
          !declaredDomains.has(host) &&
          !seenUndeclared.has(host)
        ) {
          seenUndeclared.add(host);
          findings.push({
            code: "UNDECLARED_EXTERNAL_DOMAIN",
            severity: "medium",
            location: surface.location,
            message: `External domain "${host}" referenced but not declared in permissions.outboundDomains.`,
            snippet: rawUrl.slice(0, 120),
          });
        }
      } catch {
        // Ignore invalid URL-like text
      }
    }
  }

  let riskLevel: StorePackAuditReport["riskLevel"] = "low";
  const rank = { low: 0, medium: 1, high: 2, critical: 3 } as const;
  for (const f of findings) {
    if (rank[f.severity] > rank[riskLevel]) riskLevel = f.severity;
  }

  const hasBlockingFinding = findings.some(
    (f) => f.severity === "critical" || f.severity === "high",
  );
  const blocked = errors.length > 0 || hasBlockingFinding;
  if (hasBlockingFinding) {
    errors.push(
      "Security audit detected high/critical findings that must be cleaned before submission.",
    );
  }

  return {
    blocked,
    riskLevel,
    errors,
    warnings,
    findings,
  };
}

/**
 * Full on-demand Bot Store publishing & automated version update manual returned by
 * `botvis_store_publish_guide`.
 */
export function buildStorePublishGuideMarkdown(): string {
  return [
    "# Botvis Bot Store · AI-Assisted Publishing & Version Update Guide",
    "",
    "You have built-in end-to-end tools to prepare, sanitize, package, attach optional media, and submit a user's local Bot (or multi-Bot Cluster) to the Botvis Cloud Bot Store, both for **first-time publishing** and **automated version updates**.",
    "",
    "## Core Principles",
    "1. **Zero manual form filling for the user**: Inspect the local Bot(s), draft all bilingual (ZH + EN) metadata, highlights, starter prompts, walkthrough chapters, and release changelog automatically, then let the user confirm in one compact `botvis_ask_form` card.",
    "2. **Demo video is OPTIONAL (3-tier graceful media policy)**:",
    "   - **Tier 1 (On-demand Video)**: Only produce/attach a demo video (`demoVideo.url`) if the user provides a local recording/URL or explicitly asks to render/generate one.",
    "   - **Tier 2 (Default Lightweight Visual)**: If no video is provided, prepare a clean cover/screenshot poster (`demoVideo.posterUrl`), either from a user screenshot, `botvis_store_render_assets`, or `botvis_generate_image`, plus bilingual structured walkthrough `chapters`.",
    "   - **Tier 3 (Pure Text Fallback)**: If no media upload is available or user prefers pure text, omit `url`/`posterUrl` and provide rich bilingual `overview`, `highlights`, `starterPrompts`, and `demoVideo.chapters` (store UI cleanly shows '暂无演示视频 / No demo video yet'). Never block submission waiting for a video.",
    "3. **Cloud Media Hosting (R2 & ImgTo.link)**:",
    "   - To host a local poster/screenshot/video, call `botvis_store_upload_media` (tries Bot Store cloud upload -> Cloudflare R2 from Secret Vault/env -> ImgTo.link API).",
    "   - If an `imgto-link` MCP server is connected in this session (e.g. `upload_image`), you may also upload cover/screenshot images directly via `imgto-link` and pass the returned `https://` URL into `demoVideo.posterUrl`.",
    "4. **Store Protection & Privacy**: Protected store-installed Bots (`protectionMode: store_protected`) cannot be re-published. Always run `botvis_store_prepare_pack` so personal paths, secrets, emails, and private project names are sanitized and security-audited before submission.",
    "",
    "## Workflow A · First-Time Publish (首次上架)",
    "1. Call `botvis_store_status` to verify account login, role (`admin` = instant Official publish; `developer` = admin review; `user` = must apply at `applyUrl` first), and list exportable local Bots.",
    "2. If the user hasn't specified which Bot(s) to publish, ask them via `botvis_ask_form` (supporting single Bot or multi-Bot Cluster selection).",
    "3. Call `botvis_store_inspect_bot` with `botIds` to read full instructions, skills, schedules, quick commands, capability slots, and managed systems.",
    "4. Draft the complete listing package:",
    "   - `slug` (lowercase `a-z0-9-_`, 2–64 chars), `version` (`1.0.0`), `category` (`media` | `ecommerce` | `engineering` | `general`), `avatar` (`sparkles` | `video` | `store` | `image` | `code` | `rocket` | `search` | `file-text` | `shield-check` | `globe`).",
    "   - Complete **Chinese + English `i18n`** (`name`, `customRoleLabel`, `description`, `overview`, 3–5 `highlights`, 3–4 `starterPrompts`, and bilingual `demoVideo.chapters`).",
    "   - Ask the user via `botvis_ask_form` to review the drafted title/slug/category/version/copy and choose demo media preference: (a) auto-generate cover poster + walkthrough steps (Recommended), (b) attach my own screenshot/video or render a short demo video, (c) pure text walkthrough only.",
    "5. If visual media is chosen:",
    "   - Generate cover (via `botvis_store_render_assets` or `botvis_generate_image`) and optionally render video (`renderVideo: true` in `botvis_store_render_assets`), then upload via `botvis_store_upload_media` (or `imgto-link` MCP `upload_image` for images).",
    "   - If upload is unavailable, gracefully proceed with Tier 3 pure text walkthrough and inform the user.",
    "6. Call `botvis_store_prepare_pack` (`mode: 'publish'`) to run sanitization + local security preflight. Review any `findings` or `audit.errors`; fix undeclared domains or risky phrases if flagged.",
    "7. Call `botvis_store_submit` (`draftId`, `mode: 'publish'`). Report the live/review status, sanitization summary, public store URL, and `botvis://store/install/<slug>` deep link.",
    "",
    "## Workflow B · Automated Version Update (发新版 / 自动版本升级)",
    "1. Call `botvis_store_status` to identify the target published listing (`cloudSlug`), current live version, review status, and linked local `botId`.",
    "2. Call `botvis_store_inspect_bot` with `botIds` AND `cloudSlug`.",
    "   - The tool automatically diffs local Bot(s) against the live cloud listing (instructions, skills added/updated/removed, schedules, quick commands, capabilities) and returns `updateDiff` with `recommendedBump` (`patch`/`minor`/`major`) and `suggestedNextVersion`.",
    "3. Draft the version update:",
    "   - Use `suggestedNextVersion` (must strictly increase for certified developers updating a published pack).",
    "   - Write a crisp bilingual-friendly `changelog` summarizing every real change detected in `updateDiff`.",
    "   - Carry forward existing `i18n`, `demoVideo`, `category`, and `avatar` unless the Bot's capabilities or features changed; update `highlights`/`starterPrompts`/`chapters` automatically when new skills or workflows were added.",
    "4. Show the change summary, proposed version number, changelog, and whether to refresh cover/video in a single `botvis_ask_form` confirmation card.",
    "5. Run `botvis_store_prepare_pack` (`mode: 'update'`, `cloudSlug`) -> inspect sanitization & audit -> call `botvis_store_submit` (`draftId`, `mode: 'update'`, `cloudSlug`).",
    "6. Report the submitted version, review note (for certified developers, remind them the existing live version stays unaffected while the new version is under review), and store link.",
  ].join("\n");
}

function detectStorePublishCapability(cp: BotvisControlPlane) {
  const account = cp.gateway.getAccountState();
  const webUrl = cp.gateway.getWebUrl().replace(/\/+$/u, "");
  const applyUrl = account.developerApplyUrl || `${webUrl}/account`;
  if (!account.connected) {
    return {
      connected: false,
      canPublish: false,
      mode: "not_signed_in" as const,
      role: "user" as const,
      applyUrl,
      account,
    };
  }
  const rawRole = account.role ?? account.user?.role;
  const role =
    rawRole === "admin" || account.user?.isAdmin
      ? ("admin" as const)
      : rawRole === "developer"
        ? ("developer" as const)
        : ("user" as const);
  if (role === "admin") {
    return {
      connected: true,
      canPublish: true,
      mode: "official_direct" as const,
      role,
      applyUrl,
      account,
    };
  }
  if (role === "developer") {
    return {
      connected: true,
      canPublish: true,
      mode: "review_required" as const,
      role,
      applyUrl,
      account,
    };
  }
  return {
    connected: true,
    canPublish: false,
    mode: "developer_role_required" as const,
    role,
    applyUrl,
    account,
  };
}

function detectMediaHostingCapabilities(cp: BotvisControlPlane) {
  const secrets = cp.vault.listSecrets();
  const r2Secrets = secrets
    .filter(
      (s) =>
        !getSecretExpirationInfo(s.expiresAt).isExpired && /(?:^|\/)r2(?:\/|$|_|-)/iu.test(s.key),
    )
    .map((s) => s.key);
  const imgtoSecrets = secrets
    .filter((s) => !getSecretExpirationInfo(s.expiresAt).isExpired && /imgto/iu.test(s.key))
    .map((s) => s.key);
  const hasEnvR2 = Boolean(
    (process.env.BOTVIS_R2_BUCKET || process.env.R2_BUCKET) &&
    (process.env.BOTVIS_R2_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID) &&
    (process.env.BOTVIS_R2_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY),
  );
  const connectors = buildMcpConnectorsInventory(cp).connectors;
  const imgtoMcp = connectors.find(
    (c) => /imgto/iu.test(c.name) || c.toolNames.some((t) => t === "upload_image"),
  );
  return {
    r2Configured: hasEnvR2 || r2Secrets.length > 0,
    r2SecretKeys: r2Secrets,
    imgtoLinkSecrets: imgtoSecrets,
    imgtoMcpConnected: Boolean(imgtoMcp),
    imgtoMcpName: imgtoMcp?.name ?? null,
    cloudStoreMediaEndpoint: `${cp.gateway.getWebUrl().replace(/\/+$/u, "")}/v1/bot-store/media/upload`,
  };
}

export async function getStorePublishStatus(cp: BotvisControlPlane) {
  const capability = detectStorePublishCapability(cp);
  const allBots = cp.store.listBots();
  const localLinks = cp.gateway.getLocalBotStoreLinks();
  const publishedLinkByBotId = new Map<string, LocalBotStoreLink>();
  for (const link of localLinks) {
    if (link.role === "published") {
      publishedLinkByBotId.set(link.botId, link);
    }
  }

  const exportableBots: Array<{
    readonly id: string;
    readonly name: string;
    readonly customRoleLabel: string | null;
    readonly avatar: string | null;
    readonly description: string;
    readonly skillCount: number;
    readonly scheduleCount: number;
    readonly quickCommandCount: number;
    readonly publishedSlug: string | null;
    readonly publishedVersion: string | null;
  }> = [];
  const protectedBots: Array<{
    readonly id: string;
    readonly name: string;
    readonly reason: string;
  }> = [];

  for (const bot of allBots) {
    if (isStoreProtectedBot(cp, bot)) {
      protectedBots.push({
        id: bot.id,
        name: bot.name,
        reason: "Protected Botvis Store package cannot be re-exported or re-published.",
      });
      continue;
    }
    const link = publishedLinkByBotId.get(bot.id);
    exportableBots.push({
      id: bot.id,
      name: bot.name,
      customRoleLabel: bot.customRoleLabel ?? null,
      avatar: bot.avatar ?? null,
      description: bot.description ?? "",
      skillCount: cp.store.governance.listBotSkills(bot.id).filter((s) => s.enabled).length,
      scheduleCount: cp.store.schedules.listSchedules(bot.id).length,
      quickCommandCount: cp.store.quickCommands.listCommands({ scope: "bot", botId: bot.id })
        .length,
      publishedSlug: link?.slug ?? null,
      publishedVersion: link?.version ?? null,
    });
  }

  let myPublishedListings: Array<{
    readonly id: string;
    readonly slug: string;
    readonly name: string;
    readonly kind: "single" | "cluster";
    readonly category: string;
    readonly avatar: string;
    readonly latestVersion: string;
    readonly status: CloudBotStoreListing["status"];
    readonly reviewStatus?: CloudBotStoreListing["reviewStatus"];
    readonly reviewNote?: string | null;
    readonly pendingVersion?: string | null;
    readonly linkedLocalBotIds: string[];
    readonly updatedAt: string;
  }> = [];
  let cloudStoreError: string | null = null;

  if (capability.connected) {
    const cloudList = await cp.gateway.listCloudBotStoreListings({ limit: 100 });
    cloudStoreError = cloudList.remoteError;
    myPublishedListings = cloudList.items
      .filter((item) => item.isOwner)
      .map((item) => ({
        id: item.id,
        slug: item.slug,
        name: item.name,
        kind: item.kind,
        category: item.category,
        avatar: item.avatar,
        latestVersion: item.latestVersion,
        status: item.status,
        reviewStatus: item.reviewStatus,
        reviewNote: item.reviewNote ?? null,
        pendingVersion: item.pendingVersion ?? null,
        linkedLocalBotIds: localLinks
          .filter((l) => l.role === "published" && l.slug === item.slug)
          .map((l) => l.botId),
        updatedAt: item.updatedAt,
      }));
  }

  return {
    account: {
      connected: capability.connected,
      role: capability.role,
      publishMode: capability.mode,
      canPublish: capability.canPublish,
      applyUrl: capability.applyUrl,
      userName: capability.account.user?.name ?? null,
      userEmail: capability.account.user?.email ?? null,
      developerApplication: capability.account.developerApplication ?? null,
    },
    mediaHosting: detectMediaHostingCapabilities(cp),
    exportableBots,
    protectedBots,
    myPublishedListings,
    cloudStoreError,
  };
}

function extractCloudBotSnapshots(listing: CloudBotStoreListing) {
  const manifest = (
    listing.manifest && typeof listing.manifest === "object"
      ? listing.manifest
      : listing.templatePayload
  ) as Record<string, unknown>;
  const rawBots = Array.isArray(manifest?.bots) ? manifest.bots : [];
  const members = rawBots
    .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === "object"))
    .map((b) => ({
      logicalKey: String(b.logicalKey ?? ""),
      name: String(b.name ?? ""),
      instructions: String(b.instructions ?? ""),
      skills: Array.isArray(b.skills)
        ? b.skills
            .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
            .map((s) => ({
              name: String(s.name ?? ""),
              content: String(s.content ?? ""),
            }))
        : [],
      schedules: Array.isArray(b.schedules)
        ? b.schedules
            .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
            .map((s) => ({
              name: String(s.name ?? ""),
              cron: String(s.cron ?? ""),
              prompt: String(s.prompt ?? s.promptTemplate ?? ""),
            }))
        : [],
      quickCommands: Array.isArray(b.quickCommands)
        ? b.quickCommands
            .filter((q): q is Record<string, unknown> => Boolean(q && typeof q === "object"))
            .map((q) => ({
              name: String(q.label ?? q.name ?? ""),
              command: String(q.command ?? ""),
            }))
        : [],
    }));
  const rawSlots = Array.isArray(manifest?.capabilitySlots) ? manifest.capabilitySlots : [];
  const capabilities = rawSlots
    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
    .map((s) => String(s.capability ?? s.preferredCapabilityCode ?? s.key ?? s.slotKey ?? ""))
    .filter(Boolean);

  return {
    manifest,
    members,
    capabilities,
    i18n: manifest?.i18n ?? listing.templatePayload?.i18n ?? null,
    demoVideo: manifest?.demoVideo ?? listing.templatePayload?.demoVideo ?? null,
    highlights: Array.isArray(manifest?.highlights) ? manifest.highlights : [],
  };
}

export async function inspectBotsForStorePublish(
  cp: BotvisControlPlane,
  input: {
    readonly botIds?: ReadonlyArray<string> | undefined;
    readonly cloudSlug?: string | undefined;
  },
) {
  const localLinks = cp.gateway.getLocalBotStoreLinks();
  let resolvedBotIds = [...(input.botIds ?? [])].map((id) => id.trim()).filter(Boolean);
  let resolvedCloudSlug = input.cloudSlug?.trim() || undefined;

  if (resolvedBotIds.length === 0 && resolvedCloudSlug) {
    resolvedBotIds = localLinks
      .filter((l) => l.role === "published" && l.slug === resolvedCloudSlug)
      .map((l) => l.botId);
  }
  if (!resolvedCloudSlug && resolvedBotIds.length === 1) {
    resolvedCloudSlug = localLinks.find(
      (l) => l.role === "published" && l.botId === resolvedBotIds[0],
    )?.slug;
  }

  if (resolvedBotIds.length === 0) {
    throw new Error(
      "Provide at least one local botId (or a cloudSlug already linked to a local Bot). Call botvis_store_status first to list candidates.",
    );
  }

  assertBotsExportable(cp, resolvedBotIds);

  const sanitized = buildSanitizedBotPack(cp, { botIds: resolvedBotIds });
  const bots = resolvedBotIds
    .map((id) => cp.store.getBot(id))
    .filter((b): b is BotProfile => Boolean(b));

  const botDetails = bots.map((bot) => {
    const skills = cp.store.governance
      .listBotSkills(bot.id)
      .filter((s) => s.enabled)
      .map((s) => ({
        name: s.name,
        description: s.description,
        contentPreview: s.content.slice(0, 600),
        contentLength: s.content.length,
      }));
    const schedules = cp.store.schedules.listSchedules(bot.id).map((s) => ({
      name: s.name,
      cron: s.cron,
      timezone: s.timezone,
      promptPreview: s.promptTemplate.slice(0, 300),
    }));
    const quickCommands = cp.store.quickCommands
      .listCommands({ scope: "bot", botId: bot.id })
      .map((q) => ({
        name: q.name,
        description: q.description ?? "",
        commandPreview: q.command.slice(0, 200),
      }));
    const systems = cp.managedSystems
      .listSystems()
      .filter((sys) => sys.botId === bot.id)
      .map((sys) => ({
        slug: sys.slug,
        name: sys.name,
        status: sys.status,
        toolCount: sys.discoveredTools.length,
      }));
    return {
      id: bot.id,
      name: bot.name,
      customRoleLabel: bot.customRoleLabel ?? null,
      avatar: bot.avatar ?? "sparkles",
      description: bot.description ?? "",
      instructions: bot.instructions ?? "",
      chatIntro: bot.chatIntro ?? null,
      starterPrompts: bot.starterPrompts ?? [],
      tags: (bot.tags ?? []).filter((t) => !t.startsWith("host-thread:")),
      skills,
      schedules,
      quickCommands,
      managedSystems: systems,
    };
  });

  let updateDiff: Record<string, unknown> | null = null;
  let cloudListingError: string | null = null;
  if (resolvedCloudSlug) {
    try {
      const detail = await cp.gateway.getCloudBotStoreListing(resolvedCloudSlug);
      const live = detail.listing;
      const liveSnap = extractCloudBotSnapshots(live);

      const localSkills = new Map<string, string>();
      for (const m of sanitized.manifest.bots) {
        for (const sk of m.skills ?? []) {
          localSkills.set(sk.name, sk.content);
        }
      }
      const cloudSkills = new Map<string, string>();
      for (const m of liveSnap.members) {
        for (const sk of m.skills) {
          cloudSkills.set(sk.name, sk.content);
        }
      }

      const addedSkills = [...localSkills.keys()].filter((k) => !cloudSkills.has(k));
      const removedSkills = [...cloudSkills.keys()].filter((k) => !localSkills.has(k));
      const changedSkills = [...localSkills.entries()]
        .filter(([k, content]) => cloudSkills.has(k) && cloudSkills.get(k) !== content)
        .map(([k]) => k);

      const localInstructionsCombined = sanitized.manifest.bots
        .map((m) => m.instructions.trim())
        .join("\n---\n");
      const cloudInstructionsCombined = liveSnap.members
        .map((m) => m.instructions.trim())
        .join("\n---\n");
      const instructionsChanged =
        cloudInstructionsCombined.length > 0 &&
        localInstructionsCombined !== cloudInstructionsCombined;

      const localSchedules = sanitized.manifest.bots.flatMap((m) =>
        (m.schedules ?? []).map((s) => `${s.name}:${s.cron}`),
      );
      const cloudSchedules = liveSnap.members.flatMap((m) =>
        m.schedules.map((s) => `${s.name}:${s.cron}`),
      );
      const addedSchedules = localSchedules.filter((x) => !cloudSchedules.includes(x));
      const removedSchedules = cloudSchedules.filter((x) => !localSchedules.includes(x));

      const localQuickCmds = sanitized.manifest.bots.flatMap((m) =>
        (m.quickCommands ?? []).map((q) => q.name),
      );
      const cloudQuickCmds = liveSnap.members.flatMap((m) => m.quickCommands.map((q) => q.name));
      const addedQuickCommands = localQuickCmds.filter((x) => !cloudQuickCmds.includes(x));
      const removedQuickCommands = cloudQuickCmds.filter((x) => !localQuickCmds.includes(x));

      const localCaps = sanitized.detectedCapabilities;
      const addedCapabilities = localCaps.filter((c) => !liveSnap.capabilities.includes(c));
      const removedCapabilities = liveSnap.capabilities.filter((c) => !localCaps.includes(c));

      const memberCountChanged = sanitized.manifest.bots.length !== liveSnap.members.length;
      const recommendedBump: "patch" | "minor" | "major" =
        memberCountChanged || removedSkills.length > 0 || removedCapabilities.length > 0
          ? "major"
          : addedSkills.length > 0 ||
              addedSchedules.length > 0 ||
              addedQuickCommands.length > 0 ||
              addedCapabilities.length > 0
            ? "minor"
            : "patch";

      updateDiff = {
        cloudSlug: live.slug,
        listingId: live.id,
        currentVersion: live.latestVersion,
        pendingVersion: live.pendingVersion ?? null,
        status: live.status,
        reviewStatus: live.reviewStatus ?? null,
        reviewNote: live.reviewNote ?? null,
        recommendedBump,
        suggestedNextVersion: bumpSemver(live.latestVersion, recommendedBump),
        changes: {
          memberCountChanged,
          localMemberCount: sanitized.manifest.bots.length,
          cloudMemberCount: liveSnap.members.length,
          instructionsChanged,
          addedSkills,
          removedSkills,
          changedSkills,
          addedSchedules,
          removedSchedules,
          addedQuickCommands,
          removedQuickCommands,
          addedCapabilities,
          removedCapabilities,
        },
        existingListing: {
          name: live.name,
          customRoleLabel: live.customRoleLabel,
          avatar: live.avatar,
          category: live.category,
          description: live.description,
          overview: live.overview,
          highlights: liveSnap.highlights,
          i18n: liveSnap.i18n,
          demoVideo: liveSnap.demoVideo,
        },
        recentVersions: detail.versions.slice(0, 5).map((v) => ({
          version: v.version,
          changelog: v.changelog,
          reviewStatus: v.reviewStatus,
          createdAt: v.createdAt,
        })),
      };
    } catch (err) {
      cloudListingError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    kind: bots.length > 1 ? "cluster" : "single",
    botIds: resolvedBotIds,
    suggestedSlug: sanitized.manifest.slug,
    abstractedModelTier: sanitized.abstractedModelTier,
    detectedCapabilities: sanitized.detectedCapabilities,
    detectedSecrets: sanitized.detectedSecrets,
    sanitizeFindingCount: sanitized.findings.length,
    bots: botDetails,
    updateDiff,
    cloudListingError,
  };
}

export interface PrepareStorePackInput {
  readonly mode: "publish" | "update";
  readonly botIds: ReadonlyArray<string>;
  readonly cloudSlug?: string | undefined;
  readonly slug?: string | undefined;
  readonly version: string;
  readonly category?: string | undefined;
  readonly avatar?: string | undefined;
  readonly changelog?: string | undefined;
  readonly i18n: BotStoreI18n;
  readonly highlights?: ReadonlyArray<string> | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly demoVideo?: BotTemplateDemoVideo | undefined;
  readonly extraOutboundDomains?: ReadonlyArray<string> | undefined;
  readonly includeSkills?: boolean | undefined;
  readonly includeSchedules?: boolean | undefined;
  readonly includeQuickCommands?: boolean | undefined;
}

export function prepareStorePackDraft(cp: BotvisControlPlane, input: PrepareStorePackInput) {
  pruneExpiredDrafts();
  assertBotsExportable(cp, input.botIds);

  const zh = input.i18n.zh;
  const effectiveSlug = (input.cloudSlug || input.slug || "").trim().toLowerCase() || undefined;
  const mergedHighlights =
    input.highlights && input.highlights.length > 0
      ? [...input.highlights]
      : [...(zh.highlights ?? input.i18n.en.highlights ?? [])];

  const sanitizeInput: BotPackSanitizePreviewInput = {
    botIds: input.botIds,
    slug: effectiveSlug,
    name: zh.name.trim(),
    customRoleLabel: zh.customRoleLabel?.trim() || undefined,
    avatar: input.avatar?.trim() || undefined,
    category: input.category?.trim() || "general",
    description: zh.description.trim(),
    overview: zh.overview?.trim() || zh.description.trim(),
    version: input.version.trim(),
    changelog:
      input.changelog?.trim() ||
      (input.mode === "update" ? `Updated to v${input.version.trim()}` : "Initial release"),
    highlights: mergedHighlights,
    tags: input.tags,
    demoVideo: input.demoVideo,
    i18n: input.i18n,
    includeSkills: input.includeSkills,
    includeSchedules: input.includeSchedules,
    includeQuickCommands: input.includeQuickCommands,
  };

  const sanitized = buildSanitizedBotPack(cp, sanitizeInput);
  const mergedDomains = [
    ...new Set([
      ...sanitized.manifest.permissions.outboundDomains,
      ...(input.extraOutboundDomains ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean),
    ]),
  ];

  const manifest: BotPackManifestV2 = {
    ...sanitized.manifest,
    permissions: {
      ...sanitized.manifest.permissions,
      outboundDomains: mergedDomains,
    },
  };

  const audit = auditBotPackForStore(manifest);
  const draftId = `store_draft_${NodeCrypto.randomBytes(8).toString("hex")}`;
  preparedStoreDrafts.set(draftId, {
    draftId,
    createdAtMs: Date.now(),
    mode: input.mode,
    cloudSlug: input.cloudSlug?.trim() || (input.mode === "update" ? manifest.slug : undefined),
    botIds: [...input.botIds],
    manifest,
    findings: sanitized.findings,
    audit,
  });

  return {
    draftId,
    mode: input.mode,
    readyToSubmit: !audit.blocked,
    slug: manifest.slug,
    version: manifest.version,
    kind: manifest.kind,
    category: manifest.category,
    avatar: manifest.avatar,
    abstractedModelTier: sanitized.abstractedModelTier,
    detectedCapabilities: sanitized.detectedCapabilities,
    detectedSecrets: sanitized.detectedSecrets,
    sanitizeFindingsCount: sanitized.findings.length,
    sanitizeFindings: sanitized.findings.slice(0, 30),
    audit,
    summary: {
      zhName: manifest.i18n?.zh.name ?? manifest.name,
      enName: manifest.i18n?.en.name ?? "",
      memberCount: manifest.bots.length,
      skillCount: manifest.bots.reduce((sum, b) => sum + (b.skills?.length ?? 0), 0),
      scheduleCount: manifest.bots.reduce((sum, b) => sum + (b.schedules?.length ?? 0), 0),
      quickCommandCount: manifest.bots.reduce((sum, b) => sum + (b.quickCommands?.length ?? 0), 0),
      hasDemoVideoUrl: Boolean(manifest.demoVideo?.url?.trim()),
      hasPosterUrl: Boolean(manifest.demoVideo?.posterUrl?.trim()),
      chapterCount: manifest.demoVideo?.chapters?.length ?? 0,
    },
  };
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&apos;");
}

function wrapTextLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (!clean) return [];
  const lines: string[] = [];
  let cursor = 0;
  while (cursor < clean.length && lines.length < maxLines) {
    let slice = clean.slice(cursor, cursor + maxCharsPerLine);
    if (cursor + maxCharsPerLine < clean.length && lines.length === maxLines - 1) {
      slice = `${slice.slice(0, Math.max(1, maxCharsPerLine - 1))}…`;
    }
    lines.push(slice.trim());
    cursor += maxCharsPerLine;
  }
  return lines;
}

const CATEGORY_ACCENTS: Readonly<
  Record<string, { readonly start: string; readonly end: string; readonly label: string }>
> = {
  media: { start: "#FF6B35", end: "#F7B801", label: "VIDEO & MEDIA" },
  ecommerce: { start: "#10B981", end: "#06B6D4", label: "E-COMMERCE" },
  engineering: { start: "#6366F1", end: "#3B82F6", label: "DEV & OPS" },
  general: { start: "#F97316", end: "#EC4899", label: "BOTVIS PACK" },
};

function buildCoverSvg(input: {
  readonly title: string;
  readonly subtitle: string;
  readonly description: string;
  readonly category: string;
  readonly version: string;
  readonly highlights: ReadonlyArray<string>;
  readonly chapters: ReadonlyArray<BotTemplateDemoChapter>;
}): string {
  const palette = CATEGORY_ACCENTS[input.category] ?? CATEGORY_ACCENTS.general!;
  const titleLines = wrapTextLines(input.title, 26, 2);
  const descLines = wrapTextLines(input.description, 44, 3);
  const bullets = (
    input.highlights.length > 0
      ? input.highlights
      : input.chapters.map((c) => `${c.timeLabel} · ${c.title}`)
  ).slice(0, 4);

  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="72" y="${210 + idx * 62}" fill="#F8FAFC" font-size="50" font-weight="700" font-family="PingFang SC, SF Pro Display, Inter, system-ui, sans-serif">${escapeXml(line)}</text>`,
    )
    .join("\n");

  const descYStart = 210 + titleLines.length * 62 + 24;
  const descSvg = descLines
    .map(
      (line, idx) =>
        `<text x="72" y="${descYStart + idx * 34}" fill="#CBD5E1" font-size="24" font-weight="400" font-family="PingFang SC, SF Pro Text, Inter, system-ui, sans-serif">${escapeXml(line)}</text>`,
    )
    .join("\n");

  const bulletsSvg = bullets
    .map((item, idx) => {
      const y = 178 + idx * 108;
      const truncated = item.length > 26 ? `${item.slice(0, 25)}…` : item;
      return `
      <rect x="760" y="${y}" width="448" height="86" rx="18" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.14)" stroke-width="1.5"/>
      <circle cx="798" cy="${y + 43}" r="14" fill="url(#accent)"/>
      <text x="798" y="${y + 49}" text-anchor="middle" fill="#0B0F19" font-size="16" font-weight="700" font-family="SF Mono, monospace">${idx + 1}</text>
      <text x="828" y="${y + 50}" fill="#F1F5F9" font-size="21" font-weight="600" font-family="PingFang SC, SF Pro Text, Inter, system-ui, sans-serif">${escapeXml(truncated)}</text>
      `;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0B0F19"/>
      <stop offset="55%" stop-color="#111827"/>
      <stop offset="100%" stop-color="#1E1B2E"/>
    </linearGradient>
    <linearGradient id="accent" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${palette.start}"/>
      <stop offset="100%" stop-color="${palette.end}"/>
    </linearGradient>
    <radialGradient id="glow" cx="80%" cy="20%" r="55%">
      <stop offset="0%" stop-color="${palette.start}" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="${palette.start}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#bg)"/>
  <rect width="1280" height="720" fill="url(#glow)"/>
  <rect x="32" y="32" width="1216" height="656" rx="32" fill="none" stroke="rgba(255,255,255,0.10)" stroke-width="2"/>

  <rect x="72" y="76" width="210" height="40" rx="20" fill="url(#accent)"/>
  <text x="177" y="102" text-anchor="middle" fill="#0B0F19" font-size="16" font-weight="800" letter-spacing="1.2" font-family="SF Pro Display, Inter, system-ui, sans-serif">${escapeXml(palette.label)}</text>
  <rect x="298" y="76" width="112" height="40" rx="20" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.16)"/>
  <text x="354" y="102" text-anchor="middle" fill="#E2E8F0" font-size="16" font-weight="600" font-family="SF Mono, monospace">v${escapeXml(input.version)}</text>

  <text x="72" y="152" fill="${palette.start}" font-size="22" font-weight="600" font-family="PingFang SC, SF Pro Text, Inter, system-ui, sans-serif">${escapeXml(input.subtitle || "Botvis Store Bot Pack")}</text>
  ${titleSvg}
  ${descSvg}

  <text x="760" y="148" fill="#94A3B8" font-size="18" font-weight="700" letter-spacing="1.4" font-family="SF Pro Display, Inter, system-ui, sans-serif">KEY CAPABILITIES</text>
  ${bulletsSvg}

  <line x1="72" y1="612" x2="1208" y2="612" stroke="rgba(255,255,255,0.10)" stroke-width="1.5"/>
  <text x="72" y="654" fill="#94A3B8" font-size="20" font-weight="600" font-family="SF Pro Display, Inter, system-ui, sans-serif">Botvis Bot Store · botvis.dev</text>
  <text x="1208" y="654" text-anchor="end" fill="#64748B" font-size="18" font-family="SF Mono, monospace">One-Click Install · Encrypted Store Pack</text>
</svg>`;
}

async function convertSvgToPng(svgPath: string, pngPath: string): Promise<boolean> {
  const candidates: Array<{ cmd: string; args: string[] }> = [
    { cmd: "rsvg-convert", args: ["-w", "1280", "-h", "720", "-o", pngPath, svgPath] },
    { cmd: "sips", args: ["-s", "format", "png", svgPath, "--out", pngPath] },
    { cmd: "ffmpeg", args: ["-y", "-i", svgPath, "-frames:v", "1", pngPath] },
  ];
  for (const candidate of candidates) {
    try {
      await execFileAsync(candidate.cmd, candidate.args, { timeout: 15_000 });
      if (NodeFS.existsSync(pngPath) && NodeFS.statSync(pngPath).size > 0) {
        return true;
      }
    } catch {
      // Try next converter
    }
  }
  return false;
}

export async function renderStoreAssets(
  cp: BotvisControlPlane,
  input: {
    readonly slug: string;
    readonly title: string;
    readonly subtitle?: string | undefined;
    readonly description: string;
    readonly category?: string | undefined;
    readonly version?: string | undefined;
    readonly highlights?: ReadonlyArray<string> | undefined;
    readonly chapters?: ReadonlyArray<BotTemplateDemoChapter> | undefined;
    readonly renderVideo?: boolean | undefined;
    readonly videoDurationSec?: number | undefined;
  },
) {
  const safeSlug =
    input.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/gu, "-")
      .replace(/^-+|-+$/gu, "") || "bot-pack";
  const outDir = NodePath.join(cp.dataDirLayout.dataDir, "store-assets", safeSlug);
  NodeFS.mkdirSync(outDir, { recursive: true });

  const svgContent = buildCoverSvg({
    title: input.title,
    subtitle: input.subtitle ?? "",
    description: input.description,
    category: input.category ?? "general",
    version: input.version ?? "1.0.0",
    highlights: input.highlights ?? [],
    chapters: input.chapters ?? [],
  });
  const svgPath = NodePath.join(outDir, "cover.svg");
  const pngPath = NodePath.join(outDir, "cover.png");
  NodeFS.writeFileSync(svgPath, svgContent, "utf8");
  const pngCreated = await convertSvgToPng(svgPath, pngPath);

  let videoPath: string | null = null;
  let videoError: string | null = null;
  if (input.renderVideo) {
    if (!pngCreated) {
      videoError = "Cover PNG rasterization failed; cannot synthesize MP4 video.";
    } else {
      const duration = Math.min(30, Math.max(6, Math.round(input.videoDurationSec ?? 12)));
      const targetMp4 = NodePath.join(outDir, "demo.mp4");
      try {
        await execFileAsync(
          "ffmpeg",
          [
            "-y",
            "-loop",
            "1",
            "-i",
            pngPath,
            "-t",
            String(duration),
            "-vf",
            "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,format=yuv420p",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-movflags",
            "+faststart",
            targetMp4,
          ],
          { timeout: 60_000 },
        );
        if (NodeFS.existsSync(targetMp4) && NodeFS.statSync(targetMp4).size > 0) {
          videoPath = targetMp4;
        }
      } catch (err) {
        videoError =
          err instanceof Error
            ? `ffmpeg video synthesis unavailable (${err.message}). Demo video is optional; you can use the cover screenshot or text walkthrough instead.`
            : "ffmpeg video synthesis failed.";
      }
    }
  }

  return {
    outputDir: outDir,
    posterSvgPath: svgPath,
    posterPngPath: pngCreated ? pngPath : null,
    videoPath,
    videoError,
    note: pngCreated
      ? "Cover PNG generated. Upload it via botvis_store_upload_media (or imgto-link MCP upload_image) to obtain a public posterUrl."
      : "SVG cover generated (local PNG converter not available). You can use botvis_generate_image or attach a screenshot instead.",
  };
}

function parseEnvBundle(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === "string") out[k] = v;
      }
      return out;
    } catch {
      // Fall through to dotenv parser
    }
  }
  for (const line of trimmed.split(/\r?\n/u)) {
    const clean = line.trim();
    if (!clean || clean.startsWith("#")) continue;
    const eq = clean.indexOf("=");
    if (eq <= 0) continue;
    const key = clean
      .slice(0, eq)
      .replace(/^export\s+/u, "")
      .trim();
    let val = clean.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key) out[key] = val;
  }
  return out;
}

interface R2UploadConfig {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly publicBaseUrl: string;
  readonly region: string;
  readonly source: string;
}

function resolveR2Config(cp: BotvisControlPlane, r2SecretKey?: string): R2UploadConfig | null {
  const fromMap = (
    env: Record<string, string | undefined>,
    source: string,
  ): R2UploadConfig | null => {
    const bucket = env.BOTVIS_R2_BUCKET || env.R2_BUCKET || env.CF_R2_BUCKET || env.S3_BUCKET || "";
    const accessKeyId =
      env.BOTVIS_R2_ACCESS_KEY_ID ||
      env.R2_ACCESS_KEY_ID ||
      env.CF_R2_ACCESS_KEY_ID ||
      env.AWS_ACCESS_KEY_ID ||
      "";
    const secretAccessKey =
      env.BOTVIS_R2_SECRET_ACCESS_KEY ||
      env.R2_SECRET_ACCESS_KEY ||
      env.CF_R2_SECRET_ACCESS_KEY ||
      env.AWS_SECRET_ACCESS_KEY ||
      "";
    const accountId = env.BOTVIS_R2_ACCOUNT_ID || env.R2_ACCOUNT_ID || env.CF_ACCOUNT_ID || "";
    const endpoint = (
      env.BOTVIS_R2_ENDPOINT ||
      env.R2_ENDPOINT ||
      env.S3_ENDPOINT ||
      (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "")
    ).replace(/\/+$/u, "");
    const publicBaseUrl = (
      env.BOTVIS_R2_PUBLIC_BASE_URL ||
      env.R2_PUBLIC_BASE_URL ||
      env.R2_PUBLIC_URL ||
      env.PUBLIC_R2_BASE_URL ||
      ""
    ).replace(/\/+$/u, "");
    if (!bucket || !accessKeyId || !secretAccessKey || !endpoint || !publicBaseUrl) {
      return null;
    }
    return {
      endpoint,
      bucket,
      accessKeyId,
      secretAccessKey,
      publicBaseUrl,
      region: env.R2_REGION || "auto",
      source,
    };
  };

  if (r2SecretKey?.trim()) {
    try {
      const resolved = cp.vault.resolveSecretForRuntime({
        secretRef: r2SecretKey.trim(),
        actor: "bot_store_upload_media",
      });
      const parsed = fromMap(parseEnvBundle(resolved.value), `vault:${r2SecretKey.trim()}`);
      if (parsed) return parsed;
    } catch {
      // Ignore invalid secret ref
    }
  }

  const envConfig = fromMap(process.env, "env");
  if (envConfig) return envConfig;

  const r2Candidates = cp.vault
    .listSecrets()
    .filter(
      (s) =>
        !getSecretExpirationInfo(s.expiresAt).isExpired && /(?:^|\/)r2(?:\/|$|_|-)/iu.test(s.key),
    );
  for (const cand of r2Candidates) {
    try {
      const resolved = cp.vault.resolveSecretForRuntime({
        secretRef: cand.key,
        actor: "bot_store_upload_media",
      });
      const parsed = fromMap(parseEnvBundle(resolved.value), `vault:${cand.key}`);
      if (parsed) return parsed;
    } catch {
      // Skip restricted/expired entries
    }
  }
  return null;
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return NodeCrypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data: Buffer | string): string {
  return NodeCrypto.createHash("sha256").update(data).digest("hex");
}

function encodeS3KeyPath(key: string): string {
  return key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

async function uploadBufferToR2(
  config: R2UploadConfig,
  objectKey: string,
  buffer: Buffer,
  contentType: string,
): Promise<string> {
  const cleanKey = objectKey.replace(/^\/+/u, "");
  const encodedPath = `/${encodeURIComponent(config.bucket)}/${encodeS3KeyPath(cleanKey)}`;
  const targetUrl = new URL(`${config.endpoint}${encodedPath}`);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/gu, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(buffer);

  const canonicalHeaders = [
    `content-type:${contentType}`,
    `host:${targetUrl.host}`,
    `x-amz-content-sha256:${payloadHash}`,
    `x-amz-date:${amzDate}`,
  ].join("\n");
  const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [
    "PUT",
    targetUrl.pathname,
    "",
    `${canonicalHeaders}\n`,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, config.region);
  const kService = hmacSha256(kRegion, "s3");
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = NodeCrypto.createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetch(targetUrl.toString(), {
    method: "PUT",
    headers: {
      "Content-Type": contentType,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: authorization,
    },
    body: new Uint8Array(buffer),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`R2 upload failed (HTTP ${res.status}): ${errText.slice(0, 200)}`);
  }
  return `${config.publicBaseUrl}/${encodeS3KeyPath(cleanKey)}`;
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

export async function uploadStoreMedia(
  cp: BotvisControlPlane,
  input: {
    readonly filePath: string;
    readonly slug: string;
    readonly kind?: "poster" | "screenshot" | "video" | undefined;
    readonly provider?: "auto" | "cloud_store" | "r2" | undefined;
    readonly r2SecretKey?: string | undefined;
  },
) {
  const absPath = NodePath.resolve(input.filePath);
  if (!NodeFS.existsSync(absPath)) {
    throw new Error(`Media file not found: ${absPath}`);
  }
  const stat = NodeFS.statSync(absPath);
  const ext = NodePath.extname(absPath).toLowerCase();
  const contentType = MIME_BY_EXT[ext];
  if (!contentType) {
    throw new Error(
      `Unsupported media extension "${ext}". Supported: ${Object.keys(MIME_BY_EXT).join(", ")}`,
    );
  }
  const isVideo = contentType.startsWith("video/");
  const maxBytes = isVideo ? 80 * 1024 * 1024 : 10 * 1024 * 1024;
  if (stat.size > maxBytes) {
    throw new Error(
      `File exceeds ${isVideo ? "80 MB" : "10 MB"} limit (${(stat.size / (1024 * 1024)).toFixed(1)} MB).`,
    );
  }

  const buffer = NodeFS.readFileSync(absPath);
  const safeSlug =
    input.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/gu, "-")
      .replace(/^-+|-+$/gu, "") || "bot-pack";
  const kind = input.kind ?? (isVideo ? "video" : "poster");
  const filename = `${kind}-${Date.now().toString(36)}${ext}`;
  const provider = input.provider ?? "auto";
  const errors: string[] = [];

  if (provider === "auto" || provider === "cloud_store") {
    try {
      const uploaded = await cp.gateway.uploadBotStoreMedia({
        slug: safeSlug,
        kind,
        filename,
        contentType,
        buffer,
      });
      return {
        ok: true,
        provider: "cloud_store",
        url: uploaded.url,
        contentType,
        byteSize: stat.size,
      };
    } catch (err) {
      errors.push(`cloud_store: ${err instanceof Error ? err.message : String(err)}`);
      if (provider === "cloud_store") {
        throw err;
      }
    }
  }

  if (provider === "auto" || provider === "r2") {
    const r2 = resolveR2Config(cp, input.r2SecretKey);
    if (r2) {
      const objectKey = `bot-store/${safeSlug}/${filename}`;
      const url = await uploadBufferToR2(r2, objectKey, buffer, contentType);
      return {
        ok: true,
        provider: "r2",
        r2Source: r2.source,
        url,
        contentType,
        byteSize: stat.size,
      };
    }
    errors.push("r2: No Cloudflare R2 credentials found in Secret Vault or environment.");
    if (provider === "r2") {
      throw new Error(errors.join(" | "));
    }
  }

  const hosting = detectMediaHostingCapabilities(cp);
  return {
    ok: false,
    provider: null,
    url: null,
    filePath: absPath,
    contentType,
    byteSize: stat.size,
    errors,
    recommendation:
      !isVideo && hosting.imgtoMcpConnected
        ? `ImgTo.link MCP ("${hosting.imgtoMcpName}") is connected in this session: call its upload_image tool with "${absPath}" and pass the returned URL as demoVideo.posterUrl.`
        : "No cloud media host (Bot Store / R2) is configured. You can either upload via ImgTo.link MCP (for images), save R2 credentials in Secret Vault, or skip media and submit with pure text walkthrough chapters.",
  };
}

export async function submitStorePack(
  cp: BotvisControlPlane,
  input: {
    readonly draftId: string;
    readonly mode?: "publish" | "update" | undefined;
    readonly cloudSlug?: string | undefined;
  },
) {
  pruneExpiredDrafts();
  const draft = preparedStoreDrafts.get(input.draftId.trim());
  if (!draft) {
    throw new Error(
      `Prepared draft "${input.draftId}" not found or expired. Call botvis_store_prepare_pack first.`,
    );
  }
  if (draft.audit.blocked) {
    throw new Error(
      `Cannot submit draft "${draft.draftId}" because pre-flight audit failed: ${draft.audit.errors.join("; ")}`,
    );
  }
  assertBotsExportable(cp, draft.botIds);
  assertManifestExportable(draft.manifest);

  const effectiveMode = input.mode ?? draft.mode;
  const targetSlug = (input.cloudSlug?.trim() || draft.cloudSlug || draft.manifest.slug).trim();

  const result =
    effectiveMode === "update"
      ? await cp.gateway.updateBotPackInCloudStore(targetSlug, draft.manifest, draft.botIds)
      : await cp.gateway.publishBotPackToCloudStore(draft.manifest, draft.botIds);

  preparedStoreDrafts.delete(draft.draftId);

  const webUrl = cp.gateway.getWebUrl().replace(/\/+$/u, "");
  const pendingReview =
    result.listing.status === "pending_review" ||
    result.version.reviewStatus === "pending_review" ||
    Boolean(result.listing.pendingVersion);

  return {
    ok: true,
    mode: effectiveMode,
    listing: {
      id: result.listing.id,
      slug: result.listing.slug,
      name: result.listing.name,
      latestVersion: result.listing.latestVersion,
      pendingVersion: result.listing.pendingVersion ?? null,
      status: result.listing.status,
      reviewStatus: result.listing.reviewStatus ?? null,
      publisherType: result.listing.publisherType ?? null,
    },
    version: {
      version: result.version.version,
      changelog: result.version.changelog,
      reviewStatus: result.version.reviewStatus ?? null,
    },
    pendingReview,
    sanitizeFindingsCount: draft.findings.length,
    storeUrl: `${webUrl}/store/${encodeURIComponent(result.listing.slug)}`,
    storeUrlZh: `${webUrl}/zh/store/${encodeURIComponent(result.listing.slug)}`,
    installDeepLink: `botvis://store/install/${encodeURIComponent(result.listing.slug)}`,
  };
}
