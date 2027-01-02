// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalFetch:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type {
  BotPackBundlePathSpec,
  BotPackManagedFileSpec,
  BotPackManifestV2,
  BotPackSanitizeFinding,
  BotPackSanitizePreviewInput,
  BotProfile,
  BotStoreI18n,
  BotTemplateDemoChapter,
  BotTemplateDemoVideo,
  BotTemplateDependency,
  CloudBotStoreListing,
  DataModel,
  LocalBotStoreLink,
} from "@botvis/contracts";
import { getSecretExpirationInfo } from "@botvis/execution";
import {
  analyzeBotPortability,
  buildSanitizedBotPack,
  MAX_MANAGED_FILE_BYTES,
  MAX_PACK_MANAGED_FILES_COUNT,
  MAX_PACK_MANAGED_FILES_TOTAL_BYTES,
  normalizeManagedRelativePath,
} from "./botPackSanitizer.ts";
import {
  assertBotsExportable,
  assertManifestExportable,
  isStoreProtectedBot,
} from "./botPackProtection.ts";
import { getDevStoreIdentityEdits } from "./botPackEngine.ts";
import { validateBotAvatarValue } from "./runtime-helpers.ts";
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

function normalizeStoreLocaleCode(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase().replace(/_/gu, "-");
  if (lower === "zh" || lower.startsWith("zh-")) return "zh";
  if (lower === "en" || lower.startsWith("en-")) return "en";
  if (lower === "pt-br") return "pt-BR";
  return lower.split("-")[0] ?? lower;
}

function normalizeDeclaredLocales(
  supportedLocales?: ReadonlyArray<string>,
  i18n?: BotStoreI18n,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (code: string) => {
    const normalized = normalizeStoreLocaleCode(code);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    out.push(normalized);
  };
  for (const loc of supportedLocales ?? []) {
    push(loc);
  }
  if (out.length === 0 && i18n) {
    for (const [key, val] of Object.entries(i18n)) {
      if (val && (val.name?.trim() || val.description?.trim())) {
        push(key);
      }
    }
  }
  return out;
}

function normalizeStoreMultilineCopy(raw: string | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/\\r\\n|\\n|\\r/gu, "\n")
    .replace(/\r\n|\r/gu, "\n")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function normalizeStoreSingleLineCopy(raw: string | undefined): string {
  const normalized = normalizeStoreMultilineCopy(raw);
  return normalized ? normalized.replace(/\s*\n+\s*/gu, " ").trim() : "";
}

function toCloudI18n(
  i18n?: BotStoreI18n,
  supportedLocales?: ReadonlyArray<string>,
): Record<string, unknown> | undefined {
  if (!i18n) return undefined;
  const mapLoc = (loc: NonNullable<BotStoreI18n[string]>) => {
    const demoVideo = toCloudDemoVideo(loc.demoVideo);
    const description = normalizeStoreSingleLineCopy(loc.description);
    const overview = normalizeStoreMultilineCopy(loc.overview) || description;
    return {
      name: loc.name.trim(),
      customRoleLabel: loc.customRoleLabel?.trim() || "",
      description,
      overview,
      highlights: (loc.highlights ?? []).map((h) => h.trim()).filter(Boolean),
      starterPrompts: (loc.starterPrompts ?? []).map((s) => s.trim()).filter(Boolean),
      ...(demoVideo ? { demoVideo } : {}),
      ...(loc.capabilityLabels ? { capabilityLabels: loc.capabilityLabels } : {}),
    };
  };
  const declared = normalizeDeclaredLocales(supportedLocales, i18n);
  const out: Record<string, unknown> = {};
  for (const locKey of declared) {
    const entry = i18n[locKey];
    if (entry && (entry.name?.trim() || entry.description?.trim())) {
      out[locKey] = mapLoc(entry);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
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
    chatIntro: member.chatIntro ?? null,
    starterEntries: member.starterPrompts ?? [],
    suggestedTags: member.suggestedTags ?? [],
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
    ...(member.managedFiles && member.managedFiles.length > 0
      ? {
          managedFiles: member.managedFiles.map((mf) => ({
            path: mf.path,
            content: mf.content,
            ...(mf.executable ? { executable: true } : {}),
          })),
        }
      : {}),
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
    ...(member.uiSurface ? { uiSurface: member.uiSurface } : {}),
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
  const declaredLocales = normalizeDeclaredLocales(manifest.supportedLocales, manifest.i18n);
  const i18n = toCloudI18n(manifest.i18n, declaredLocales);
  const tags = [
    ...new Set([...(manifest.tags ?? []), ...manifest.bots.flatMap((b) => b.suggestedTags ?? [])]),
  ]
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 25);

  const memberUiSurfaces = Object.fromEntries(
    manifest.bots
      .filter((member) => Boolean(member.uiSurface))
      .map((member) => [member.logicalKey, member.uiSurface]),
  );
  const memberManagedFiles = Object.fromEntries(
    manifest.bots
      .filter((member) => (member.managedFiles?.length ?? 0) > 0)
      .map((member) => [
        member.logicalKey,
        (member.managedFiles ?? []).map((mf) => ({
          path: mf.path,
          content: mf.content,
          ...(mf.executable ? { executable: true } : {}),
        })),
      ]),
  );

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
    recommendedModelHint: manifest.recommendedModelHint,
    capabilitySlots,
    ...(manifest.dependencies && manifest.dependencies.length > 0
      ? { dependencies: manifest.dependencies }
      : {}),
    ...(manifest.dataModels && manifest.dataModels.length > 0
      ? { dataModels: manifest.dataModels }
      : {}),
    ...(manifest.embeddedSystems && manifest.embeddedSystems.length > 0
      ? { embeddedSystems: manifest.embeddedSystems }
      : {}),
    ...(Object.keys(memberUiSurfaces).length > 0 ? { memberUiSurfaces } : {}),
    ...(Object.keys(memberManagedFiles).length > 0 ? { memberManagedFiles } : {}),
    ...(demoVideo ? { demoVideo } : {}),
    highlights: (manifest.highlights ?? []).map((h) => h.trim()).filter(Boolean),
    ...(declaredLocales.length > 0 ? { supportedLocales: declaredLocales } : {}),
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
  const avatarError = validateBotAvatarValue(manifest.avatar);
  if (avatarError) errors.push(avatarError);
  if (!manifest.name.trim()) {
    errors.push("Pack name is required.");
  }
  if (!manifest.description.trim()) {
    errors.push("Pack description is required.");
  }
  const declaredLocales = normalizeDeclaredLocales(manifest.supportedLocales, manifest.i18n);
  if (declaredLocales.length === 0) {
    errors.push(
      "At least one target language must be provided in supportedLocales / i18n (e.g. ['zh'] for China-only, ['en'] for English-only, or ['zh', 'en'] for bilingual).",
    );
  } else {
    for (const loc of declaredLocales) {
      const entry = manifest.i18n?.[loc];
      if (!entry?.name?.trim() || !entry?.description?.trim()) {
        errors.push(
          `Localized copy for declared language "${loc}" (i18n.${loc}.name and i18n.${loc}.description) is required.`,
        );
      }
    }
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
  let totalManagedFileCount = 0;
  let totalManagedFileBytes = 0;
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
    for (const mf of bot.managedFiles ?? []) {
      totalManagedFileCount += 1;
      try {
        normalizeManagedRelativePath(mf.path);
      } catch (err) {
        errors.push(
          `${prefix}.managedFiles["${mf.path}"]: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const bytes = Buffer.byteLength(mf.content, "utf8");
      totalManagedFileBytes += bytes;
      if (bytes > MAX_MANAGED_FILE_BYTES) {
        errors.push(
          `${prefix}.managedFiles["${mf.path}"] (${bytes} bytes) exceeds ${MAX_MANAGED_FILE_BYTES} bytes limit.`,
        );
      }
      surfaces.push({ location: `${prefix}.managedFiles.${mf.path}`, text: mf.content });
    }
    for (const sc of bot.schedules ?? []) {
      surfaces.push({ location: `${prefix}.schedules.${sc.name}`, text: sc.promptTemplate });
    }
    for (const qc of bot.quickCommands ?? []) {
      surfaces.push({ location: `${prefix}.quickCommands.${qc.name}`, text: qc.command });
    }
  }
  if (totalManagedFileCount > MAX_PACK_MANAGED_FILES_COUNT) {
    errors.push(
      `Pack bundles ${totalManagedFileCount} managedFiles (max ${MAX_PACK_MANAGED_FILES_COUNT}).`,
    );
  }
  if (totalManagedFileBytes > MAX_PACK_MANAGED_FILES_TOTAL_BYTES) {
    errors.push(
      `Pack managedFiles total size (${totalManagedFileBytes} bytes) exceeds ${MAX_PACK_MANAGED_FILES_TOTAL_BYTES} bytes limit.`,
    );
  }

  const portability = analyzeBotPortability([], manifest);
  if (portability.danglingLocalRefs.length > 0) {
    for (const ref of portability.danglingLocalRefs.slice(0, 10)) {
      findings.push({
        code: "DANGLING_LOCAL_DEPENDENCY",
        severity: "medium",
        location: "pack.portability",
        message: `Unbundled local script/template reference "${ref}" detected. Bundle it into managedFiles (via bundlePaths/managedFiles) or replace with a degradable capability.`,
        snippet: ref.slice(0, 120),
      });
    }
    warnings.push(
      `Detected ${portability.danglingLocalRefs.length} unbundled local script/template reference(s). Bundle executable scripts and templates into managedFiles so installed users get the exact same output.`,
    );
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
    "# Botvis AI App Store · Publishing, Visual Design & Version Update Standard",
    "",
    "You have built-in end-to-end tools to prepare, sanitize, package, design/attach visuals, and submit a user's local AI App (single Bot or multi-Bot Suite) to the Botvis AI App Store, both for **first-time publishing** and **automated version updates**.",
    "",
    "## Storefront Listing & Visual Design Standard (AI 应用商店上架规范 · 必须遵守)",
    "1. **App Store Brand Naming & Tone (品牌命名与文案口吻)**:",
    "   - **Name (`name`)**: Give the AI App a crisp, memorable App Store brand name (Chinese: **2–6 chars**, e.g. `影匠`; English: **1–2 words**, e.g. `ClipCraft`). Avoid verbose sentence-like titles such as `全链路多平台自动视频制作系统工具Bot`.",
    "   - **Subtitle (`customRoleLabel`)**: One short scannable tagline (Chinese: **8–16 chars**; English: **3–6 words**), e.g. `4K 全平台视频制作与质感封面工作室`.",
    "   - **User-Facing Terminology**: In Chinese UI copy, refer to products as **「AI 应用 / 应用 / 多角色套件」** instead of technical jargon like `Bot` or `机器人`.",
    "   - **Customer-Value-First Copywriting (站在终端用户/店家视角写收益与优势)**: Write `description`, `overview`, and `highlights` from the target user's perspective: lead with concrete outcomes, time/cost savings, reduced risk, and why the app matches what they want, rather than dumping a dry feature checklist. Avoid internal or engineering jargon (e.g. `网关密钥`, `SKU`, `图床编码`, `Token`, `快照同步`, `Webhook`) unless the target audience is explicitly developers. Format `overview` with short readable paragraphs and `- ` bullet lines using real line breaks (never literal `\\n`).",
    "   - **App Icon (`avatar`)**: Prefer a clean, high-contrast, squircle-friendly custom SVG data URL (`data:image/svg+xml;base64,...`, `128×128`, centered bold symbol, zero tiny text) or a clear built-in icon (`sparkles` | `video` | `store` | `image` | `code` | `rocket` | `search` | `file-text` | `shield-check` | `globe`). Single apps use the confirmed listing name and icon after installation.",
    "2. **Low-Density HD Local Close-Up Banner (`demoVideo.posterUrl`)**:",
    "   - **Canvas Ratio**: Use **`1600×640` (2.5:1 wide banner)** tailored for the storefront card's compact `h-[184px]` top strip, and compress to **JPEG/WebP (~150–250 KB)** for instant storefront loading.",
    "   - **Strict Anti-Clutter Rule (严禁图内密密麻麻小字)**: NEVER cram a full shrunk-down app window, dense bullet lists, or tiny unreadable text into the banner image. On a 184px-tall card, tiny text has zero value and hurts visual clarity.",
    "   - **Recommended 2-Zone Composition**:",
    "     - **Left 45% (Headline Focus)**: Maximum **2 bold high-contrast headline lines** (large display typography, >=64px at 1600×640) + **1 short subline** (>=28px). Nothing else.",
    "     - **Right 55% (HD Local Close-Up)**: A **zoomed-in HD local close-up** of the app's single most recognizable core capability (e.g. a real cropped studio output frame, safe-zone check overlay, data table card, or workflow timeline) so users grasp the core value at a glance.",
    "   - **Leave Safe Corner Padding**: Avoid putting key content in the top-left (`Official / Certified Dev` badge) or bottom-right (`Watch Demo / Preview` pill) corners.",
    "3. **Text & Image Separation (`highlights` as Native UI Text)**:",
    "   - Put concrete capability bullets in `highlights` (3–4 punchy items, <=24 Chinese chars or <=12 English words each, **no** internal `kebab-case-skill:` prefixes). The storefront renders `highlights` as crisp native HTML text right below the banner.",
    "4. **Target Market & Language Policy (`supportedLocales` + `i18n`)**:",
    "   - Ask or confirm the target market before drafting copy:",
    "     - **China-only / Chinese market**: `supportedLocales: ['zh']` with `i18n.zh` only (do NOT fabricate filler English copy).",
    "     - **Global English-only market**: `supportedLocales: ['en']` with `i18n.en` only.",
    "     - **Global Bilingual / Multi-language**: `supportedLocales: ['zh', 'en']` (or add `ja`, `ko`, etc.) with authentic localized copy for every declared locale.",
    "   - The AI App Store filters by the user's current active software language by default, so accurate `supportedLocales` directly controls storefront visibility.",
    "",
    "## Core Publishing Principles",
    "1. **Zero manual form filling for the user**: Inspect the local AI App(s), draft metadata, `highlights`, `starterPrompts`, walkthrough `chapters`, and release changelog for the declared `supportedLocales` automatically, then let the user confirm in one compact `botvis_ask_form` card.",
    "2. **Demo video is OPTIONAL (3-tier graceful media policy)**:",
    "   - **Tier 1 (On-demand Video)**: Only produce/attach a demo video (`demoVideo.url`) if the user provides a local recording/URL or explicitly asks to render/generate one.",
    "   - **Tier 2 (Default Lightweight Visual)**: If no video is provided, prepare a clean **`1600×640` low-density HD local close-up banner** (`demoVideo.posterUrl`) following the visual spec above (from a zoomed real screenshot, `botvis_store_render_assets`, or `botvis_generate_image`), plus structured walkthrough `chapters`.",
    "   - **Tier 3 (Pure Text Fallback)**: If no media upload is available or user prefers pure text, omit `url`/`posterUrl` and provide rich `overview`, `highlights`, `starterPrompts`, and `demoVideo.chapters` (store UI cleanly shows '暂无演示视频 / No demo video yet'). Never block submission waiting for a video.",
    "3. **Cloud Media Hosting (R2 & ImgTo.link)**:",
    "   - To host a local poster/screenshot/video, call `botvis_store_upload_media` (tries Bot Store cloud upload -> Cloudflare R2 from Secret Vault/env -> ImgTo.link API).",
    "   - If an `imgto-link` MCP server is connected in this session (e.g. `upload_image`), you may also upload cover/screenshot images directly via `imgto-link` and pass the returned `https://` URL into `demoVideo.posterUrl`.",
    "For every publish or update, confirm the default model with the publisher. Pass its exact slug from botvis_store_status.botvisModels as recommendedModelHint to botvis_store_prepare_pack.",
    "4. **Store Protection & Privacy**: Protected store-installed AI Apps (`protectionMode: store_protected`) cannot be re-published. Always run `botvis_store_prepare_pack` so personal paths, secrets, emails, and private project names are sanitized and security-audited before submission.",
    "",
    "## Portability & Self-Contained Packaging Standard (自包含与无缝迁移规范 · 必须遵守)",
    "A user who installs your AI App from the store on a brand-new machine MUST be able to reproduce the same core workflow and output quality as your local Bot, without accessing your private local folders.",
    "1. **3-Tier Dependency Classification (三层依赖分级)**:",
    "   - **Tier 1 · Bundled Scripts & Templates (`managedFiles` / `bundlePaths`)**: Anything solvable by scripts, HTML/SVG/CSS templates, or configs (renderers, cover generators, SFX generators, subtitle aligners, QA verifiers) MUST be bundled into `managedFiles` via `botvis_store_prepare_pack({ bundlePaths, managedFiles })` (<=256 KB per file, <=2 MB total, text/script assets only, zero secrets or large binaries). Never ship a markdown-only shell that tells the Bot to call an unbundled script on the author's machine.",
    "   - **Tier 2 · Common Runtime Tools (`dependencies`)**: Local CLIs/runtimes such as `ffmpeg`, `python3`, `node`, `playwright` MUST be declared in `dependencies` with cross-platform (macOS + Windows) check/install guidance. Bundled scripts MUST auto-detect OS fonts/tools instead of hardcoding macOS-only paths.",
    "   - **Tier 3 · External APIs & Paid Services (`capabilitySlots` / `secrets`)**: Services that require the user's own API key or account (e.g. Google Flow, paid TTS/image/video APIs, external MCPs) MUST be declared as optional or required capability slots with an explicit graceful fallback (e.g. free local/edge voice + bundled SFX instead of silent output, or clear explanation of which optional template is unavailable).",
    "2. **Runtime Execution (`botvis_pack_run_script`)**:",
    "   - Protected store packs (`store_protected`) keep `managedFiles` encrypted inside `protected.bvpack` and execute them via `botvis_pack_run_script` (ephemeral `0700` temp directory injected as `BOTVIS_PACK_FILES_DIR`, destroyed immediately after exit). Reference bundled scripts in instructions/skills via `botvis_pack_run_script` and relative `scriptPath` (e.g. `scripts/render_cover.py`).",
    "3. **Zero Dangling Local Paths & Clean-Room Verification**:",
    "   - Review `portability.bundleableLocalRefs` from `botvis_store_inspect_bot` and ensure `audit.findings` has zero `DANGLING_LOCAL_DEPENDENCY` items before submitting.",
    "   - Before publishing major workflow changes, verify the core output end-to-end in an isolated clean-room environment with no access to the author's local directories.",
    "",
    "## Workflow A · First-Time Publish (首次上架)",
    "1. Call `botvis_store_status` to verify account login, role (`admin` = instant Official publish; `developer` = admin review; `user` = must apply at `applyUrl` first), and list exportable local AI Apps.",
    "2. If the user hasn't specified which AI App(s) to publish, ask them via `botvis_ask_form` (supporting single App or multi-role Suite selection).",
    "3. Call `botvis_store_inspect_bot` with `botIds` to read full instructions, skills, schedules, quick commands, capability slots, and managed systems.",
    "4. Draft the complete listing package following the **Storefront Listing & Visual Design Standard** above:",
    "   - `slug` (lowercase `a-z0-9-_`, 2–64 chars), `version` (`1.0.0`), `category` (`media` | `ecommerce` | `engineering` | `general`), concise brand `name`, short `customRoleLabel`, and squircle-friendly `avatar`. Start with the local app name and icon and let the publisher change them.",
    "   - **Target languages (`supportedLocales` + `i18n`)**: Confirm single-language (e.g. `['zh']` for China-only or `['en']` for English-only) vs multi-language (`['zh', 'en']`, etc.). Provide complete `name`, `customRoleLabel`, `description`, `overview`, 3–4 clean `highlights` (no `skill-slug:` prefixes), 3–4 `starterPrompts`, and `demoVideo.chapters` for every declared locale.",
    "   - Ask the user via `botvis_ask_form` to review the drafted name/slug/category/version/target languages/copy and choose demo media preference: (a) generate/upload a clean `1600×640` low-density HD local close-up banner + walkthrough steps (Recommended), (b) attach my own screenshot/video or render a short demo video, (c) pure text walkthrough only.",
    "5. If visual media is chosen:",
    "   - Produce a low-density `1600×640` banner (via zoomed real screenshot composition, `botvis_store_render_assets`, or `botvis_generate_image`), compress to JPEG/WebP (~150–250 KB), and upload via `botvis_store_upload_media` (or `imgto-link` MCP `upload_image` for images).",
    "   - If upload is unavailable, gracefully proceed with Tier 3 pure text walkthrough and inform the user.",
    "6. Call `botvis_store_prepare_pack` (`mode: 'publish'`, including `supportedLocales`) to run sanitization + local security preflight. Review any `findings` or `audit.errors`; fix undeclared domains or risky phrases if flagged.",
    "7. Call `botvis_store_submit` (`draftId`, `mode: 'publish'`). Report the live/review status, sanitization summary, public store URL, and `botvis://store/install/<slug>` deep link.",
    "",
    "## Workflow B · Automated Version Update (发新版 / 自动版本升级)",
    "1. Call `botvis_store_status` to identify the target published listing (`cloudSlug`), current live version, review status, and linked local `botId`.",
    "2. Call `botvis_store_inspect_bot` with `cloudSlug` to resolve the linked source Bots. Supply `botIds` when relinking.",
    "   - The tool automatically diffs local Bot(s) against the live cloud listing (instructions, skills added/updated/removed, schedules, quick commands, capabilities) and returns `updateDiff` with `recommendedBump` (`patch`/`minor`/`major`) and `suggestedNextVersion`.",
    "3. Draft the version update:",
    "   - Use `suggestedNextVersion` (must strictly increase for certified developers updating a published pack).",
    "   - Write a crisp bilingual-friendly `changelog` summarizing every real change detected in `updateDiff`.",
    "   - Review updateDiff.suggestedIdentity for single apps. Use the linked source Bot IDs, even when the name or icon was edited in DEV. Keep the slug, translations, demoVideo, category and unrelated listing copy. Refresh highlights and starter prompts for new workflows. Check descriptions, highlights and artwork for the previous name. Preserve suite branding and individual member names.",
    "4. Show the proposed name and icon changes, version, changelog and media in one `botvis_ask_form` confirmation. Let the publisher edit either field or keep the previous value. To override automatic sync, pass keepListingName and/or keepListingAvatar with the confirmed i18n name and avatar. Verify the draft summary matches the confirmation before submitting.",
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

function rankBotvisStoreR2SecretKey(rawKey: string): number | null {
  const key = rawKey.trim().toLowerCase();
  if (!/(?:^|\/)r2(?:\/|$|_|-)/u.test(key)) return null;
  if (!key.includes("botvis")) return null;
  if (/(?:^|\/|-|_)(?:yt-?dl|yt-?downloads?|temp|tmp)(?:$|\/|-|_)/u.test(key)) return null;
  if (key.includes("store")) return 0;
  if (/(?:media|assets|cdn)/u.test(key)) return 1;
  if (key.includes("release")) return 2;
  return 3;
}

function listEligibleBotvisStoreR2SecretKeys(cp: BotvisControlPlane): string[] {
  return cp.vault
    .listSecrets()
    .filter((s) => !getSecretExpirationInfo(s.expiresAt).isExpired)
    .map((s) => ({ key: s.key, rank: rankBotvisStoreR2SecretKey(s.key) }))
    .filter((entry): entry is { key: string; rank: number } => entry.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.key.localeCompare(b.key))
    .map((entry) => entry.key);
}

function detectMediaHostingCapabilities(cp: BotvisControlPlane) {
  const secrets = cp.vault.listSecrets();
  const r2Secrets = listEligibleBotvisStoreR2SecretKeys(cp);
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

export function resolvePublishedStoreLink(bot: BotProfile, links: readonly LocalBotStoreLink[]) {
  const candidates = links.filter(
    (link) =>
      link.role === "published" &&
      (bot.appInstallChannel === "dev_local"
        ? link.slug === bot.devSourceSlug
        : link.botId === bot.id),
  );
  if (bot.appInstallChannel === "dev_local" || candidates.length === 1) return candidates[0];
  // A standalone app can also be a member of a separately published suite.
  return candidates.find((link) => link.slug === bot.id);
}

export async function getStorePublishStatus(cp: BotvisControlPlane) {
  const capability = detectStorePublishCapability(cp);
  const allBots = cp.store.listBots();
  const localLinks = cp.gateway.getLocalBotStoreLinks();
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
    const link = resolvePublishedStoreLink(bot, localLinks);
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

function suggestedStoreIdentity(
  cp: BotvisControlPlane,
  bot: BotProfile,
  live: CloudBotStoreListing,
) {
  const edits = getDevStoreIdentityEdits(cp, live.slug);
  const name = edits.name?.trim() || bot.name.trim();
  const avatar = edits.avatar?.trim() || bot.avatar?.trim() || live.avatar || "sparkles";
  return { name, avatar };
}

interface StorePublishTarget {
  readonly botIds?: ReadonlyArray<string> | undefined;
  readonly cloudSlug?: string | undefined;
}

function resolveStorePublishTarget(cp: BotvisControlPlane, input: StorePublishTarget) {
  const localLinks = cp.gateway.getLocalBotStoreLinks();
  let resolvedBotIds = [...(input.botIds ?? [])].map((id) => id.trim()).filter(Boolean);
  let resolvedCloudSlug = input.cloudSlug?.trim() || undefined;

  const selected = resolvedBotIds.length === 1 ? cp.store.getBot(resolvedBotIds[0]!) : null;
  if (selected) resolvedCloudSlug ??= resolvePublishedStoreLink(selected, localLinks)?.slug;
  if (
    resolvedCloudSlug &&
    (resolvedBotIds.length === 0 ||
      (selected?.appInstallChannel === "dev_local" && selected.devSourceSlug === resolvedCloudSlug))
  ) {
    resolvedBotIds = localLinks
      .filter((l) => l.role === "published" && l.slug === resolvedCloudSlug)
      .map((l) => l.botId);
  }

  if (resolvedBotIds.length === 0) {
    throw new Error(
      "Provide at least one local botId (or a cloudSlug already linked to a local Bot). Call botvis_store_status first to list candidates.",
    );
  }

  return { resolvedBotIds, resolvedCloudSlug };
}

export async function inspectBotsForStorePublish(
  cp: BotvisControlPlane,
  input: StorePublishTarget,
) {
  const { resolvedBotIds, resolvedCloudSlug } = resolveStorePublishTarget(cp, input);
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
      const identity =
        live.kind === "single" && bots.length === 1
          ? suggestedStoreIdentity(cp, bots[0]!, live)
          : undefined;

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
        ...(identity ? { suggestedIdentity: identity } : {}),
        changes: {
          ...(identity
            ? {
                nameChanged: identity.name !== live.name,
                avatarChanged: identity.avatar !== live.avatar,
              }
            : {}),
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

  const rawPortabilityTexts = bots.flatMap((bot) => [
    bot.instructions ?? "",
    ...cp.store.governance
      .listBotSkills(bot.id)
      .filter((s) => s.enabled)
      .map((s) => s.content),
    ...cp.store.schedules.listSchedules(bot.id).map((s) => s.promptTemplate),
  ]);
  const portability = analyzeBotPortability(rawPortabilityTexts, sanitized.manifest);

  return {
    kind: bots.length > 1 ? "cluster" : "single",
    botIds: resolvedBotIds,
    suggestedSlug: sanitized.manifest.slug,
    abstractedModelTier: sanitized.abstractedModelTier,
    detectedCapabilities: sanitized.detectedCapabilities,
    detectedSecrets: sanitized.detectedSecrets,
    sanitizeFindingCount: sanitized.findings.length,
    portability,
    bots: botDetails,
    updateDiff,
    cloudListingError,
  };
}

export interface PrepareStorePackInput {
  readonly recommendedModelHint?: string | undefined;
  readonly mode: "publish" | "update";
  readonly botIds: ReadonlyArray<string>;
  readonly cloudSlug?: string | undefined;
  readonly keepListingName?: boolean | undefined;
  readonly keepListingAvatar?: boolean | undefined;
  readonly slug?: string | undefined;
  readonly version: string;
  readonly category?: string | undefined;
  readonly avatar?: string | undefined;
  readonly changelog?: string | undefined;
  readonly supportedLocales?: ReadonlyArray<string> | undefined;
  readonly i18n: BotStoreI18n;
  readonly highlights?: ReadonlyArray<string> | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly demoVideo?: BotTemplateDemoVideo | undefined;
  readonly extraOutboundDomains?: ReadonlyArray<string> | undefined;
  readonly includeSkills?: boolean | undefined;
  readonly includeSchedules?: boolean | undefined;
  readonly includeQuickCommands?: boolean | undefined;
  readonly includeManagedSystems?: boolean | undefined;
  readonly dataModels?: DataModel[] | undefined;
  readonly dependencies?: ReadonlyArray<BotTemplateDependency> | undefined;
  readonly managedFiles?: ReadonlyArray<BotPackManagedFileSpec> | undefined;
  readonly managedFilesByBotId?:
    | Readonly<Record<string, ReadonlyArray<BotPackManagedFileSpec>>>
    | undefined;
  readonly bundlePaths?: ReadonlyArray<BotPackBundlePathSpec> | undefined;
}

export async function prepareStorePackDraft(cp: BotvisControlPlane, input: PrepareStorePackInput) {
  pruneExpiredDrafts();
  const requestedSlug = (input.cloudSlug || input.slug || "").trim().toLowerCase() || undefined;
  const { resolvedBotIds: botIds, resolvedCloudSlug: effectiveSlug } =
    input.mode === "update"
      ? resolveStorePublishTarget(cp, { botIds: input.botIds, cloudSlug: requestedSlug })
      : { resolvedBotIds: input.botIds, resolvedCloudSlug: requestedSlug };
  assertBotsExportable(cp, botIds);

  const declaredLocales = normalizeDeclaredLocales(input.supportedLocales, input.i18n);
  const filteredI18n: Record<string, NonNullable<BotStoreI18n[string]>> = {};
  for (const locKey of declaredLocales) {
    const entry = input.i18n[locKey];
    if (entry) {
      filteredI18n[locKey] = entry;
    }
  }
  const locale = filteredI18n.zh ? "zh" : filteredI18n.en ? "en" : Object.keys(filteredI18n)[0];
  if (!locale || !filteredI18n[locale]) {
    throw new Error("At least one declared locale entry in i18n (e.g. zh or en) is required.");
  }
  let primaryLoc = filteredI18n[locale];
  let avatar = input.avatar?.trim() || undefined;
  let existingMemberKey: string | undefined;
  if (input.mode === "update" && effectiveSlug && botIds.length === 1) {
    const { listing } = await cp.gateway.getCloudBotStoreListing(effectiveSlug);
    const bot = cp.store.getBot(botIds[0]!);
    if (bot && listing.kind === "single") {
      const snapshot = extractCloudBotSnapshots(listing);
      const key = snapshot.members[0]?.logicalKey;
      if (key && /^[a-z0-9_-]+$/iu.test(key)) existingMemberKey = key;
      const identity = suggestedStoreIdentity(cp, bot, listing);
      const previous = (snapshot.i18n as BotStoreI18n | null)?.[locale]?.name ?? listing.name;
      const supplied = primaryLoc.name.trim();
      // Preserve translations when a local name and the storefront use different scripts.
      if (
        !input.keepListingName &&
        (supplied === previous || supplied === listing.name) &&
        /\p{Script=Han}/u.test(previous) === /\p{Script=Han}/u.test(identity.name)
      ) {
        primaryLoc = { ...primaryLoc, name: identity.name };
        filteredI18n[locale] = primaryLoc;
      }
      if (input.keepListingAvatar) avatar ??= listing.avatar;
      else if (!avatar || avatar === listing.avatar) avatar = identity.avatar;
    }
  }

  const fallbackHighlights =
    Object.values(filteredI18n).find((loc) => (loc.highlights?.length ?? 0) > 0)?.highlights ?? [];
  const mergedHighlights =
    input.highlights && input.highlights.length > 0
      ? [...input.highlights]
      : [...(primaryLoc.highlights ?? fallbackHighlights)];

  const sanitizeInput: BotPackSanitizePreviewInput = {
    botIds,
    slug: effectiveSlug,
    name: primaryLoc.name.trim(),
    customRoleLabel: primaryLoc.customRoleLabel?.trim() || undefined,
    avatar,
    category: input.category?.trim() || "general",
    description: normalizeStoreSingleLineCopy(primaryLoc.description),
    overview:
      normalizeStoreMultilineCopy(primaryLoc.overview) ||
      normalizeStoreSingleLineCopy(primaryLoc.description),
    version: input.version.trim(),
    changelog:
      normalizeStoreMultilineCopy(input.changelog) ||
      (input.mode === "update" ? `Updated to v${input.version.trim()}` : "Initial release"),
    highlights: mergedHighlights,
    tags: input.tags,
    demoVideo: input.demoVideo,
    supportedLocales: declaredLocales,
    i18n: filteredI18n,
    includeSkills: input.includeSkills,
    includeSchedules: input.includeSchedules,
    includeQuickCommands: input.includeQuickCommands,
    includeManagedSystems: input.includeManagedSystems,
    dataModels: input.dataModels,
    dependencies: input.dependencies,
    managedFiles: input.managedFiles,
    managedFilesByBotId: input.managedFilesByBotId,
    bundlePaths: input.bundlePaths,
  };

  const sanitized = buildSanitizedBotPack(cp, sanitizeInput, existingMemberKey);
  const mergedDomains = [
    ...new Set([
      ...sanitized.manifest.permissions.outboundDomains,
      ...(input.extraOutboundDomains ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean),
    ]),
  ];

  const manifest: BotPackManifestV2 = {
    ...sanitized.manifest,
    bots:
      sanitized.manifest.kind === "single"
        ? sanitized.manifest.bots.map((member) => ({
            ...member,
            name: sanitized.manifest.name,
            avatar: sanitized.manifest.avatar,
          }))
        : sanitized.manifest.bots,
    recommendedModelHint: input.recommendedModelHint?.trim(),
    permissions: {
      ...sanitized.manifest.permissions,
      outboundDomains: mergedDomains,
    },
  };

  const audit = auditBotPackForStore(manifest);
  const portability = analyzeBotPortability([], manifest);
  const draftId = `store_draft_${NodeCrypto.randomBytes(8).toString("hex")}`;
  preparedStoreDrafts.set(draftId, {
    draftId,
    createdAtMs: Date.now(),
    mode: input.mode,
    cloudSlug: input.cloudSlug?.trim() || (input.mode === "update" ? manifest.slug : undefined),
    botIds: [...botIds],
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
    recommendedModelHint: manifest.recommendedModelHint,
    abstractedModelTier: sanitized.abstractedModelTier,
    detectedCapabilities: sanitized.detectedCapabilities,
    detectedSecrets: sanitized.detectedSecrets,
    sanitizeFindingsCount: sanitized.findings.length,
    sanitizeFindings: sanitized.findings.slice(0, 30),
    audit,
    portability,
    summary: {
      name: manifest.name,
      supportedLocales: normalizeDeclaredLocales(manifest.supportedLocales, manifest.i18n),
      zhName: manifest.i18n?.zh?.name ?? "",
      enName: manifest.i18n?.en?.name ?? "",
      memberCount: manifest.bots.length,
      skillCount: manifest.bots.reduce((sum, b) => sum + (b.skills?.length ?? 0), 0),
      managedFileCount: portability.bundledFileCount,
      managedFileBytes: portability.bundledTotalBytes,
      scheduleCount: manifest.bots.reduce((sum, b) => sum + (b.schedules?.length ?? 0), 0),
      quickCommandCount: manifest.bots.reduce((sum, b) => sum + (b.quickCommands?.length ?? 0), 0),
      dataModelCount: manifest.dataModels?.length ?? 0,
      embeddedSystemCount: manifest.embeddedSystems?.length ?? 0,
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
  // Low-density 1600x640 (2.5:1) storefront banner:
  // Left 45%: bold 2-line display headline + 1 crisp short subtitle (zero dense tiny text).
  // Right 55%: zoomed-in studio focus frame showing core capability visually.
  const titleLines = wrapTextLines(input.title, 11, 2);
  const shortTagline = (input.subtitle || input.description || "Botvis AI App")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 26);
  const focalItems = (
    input.highlights.length > 0
      ? input.highlights.map((h) => h.replace(/^[a-z0-9]+(?:-[a-z0-9]+)+[:：]\s*/iu, ""))
      : input.chapters.map((c) => c.title)
  )
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 2);

  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="76" y="${268 + idx * 92}" fill="${idx === 1 ? "url(#accent)" : "#FFFFFF"}" font-size="74" font-weight="800" font-family="PingFang SC, SF Pro Display, Inter, system-ui, sans-serif">${escapeXml(line)}</text>`,
    )
    .join("\n");

  const subY = 268 + Math.max(1, titleLines.length) * 92 + 12;
  const pillsSvg = focalItems
    .map((item, idx) => {
      const label = item.length > 14 ? `${item.slice(0, 13)}…` : item;
      const y = 262 + idx * 96;
      return `
      <rect x="862" y="${y}" width="600" height="74" rx="22" fill="rgba(255,255,255,0.09)" stroke="rgba(255,255,255,0.18)" stroke-width="2"/>
      <circle cx="904" cy="${y + 37}" r="11" fill="url(#accent)"/>
      <text x="934" y="${y + 47}" fill="#F8FAFC" font-size="30" font-weight="700" font-family="PingFang SC, SF Pro Display, Inter, system-ui, sans-serif">${escapeXml(label)}</text>
      `;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="640" viewBox="0 0 1600 640">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#090D1C"/>
      <stop offset="55%" stop-color="#11172E"/>
      <stop offset="100%" stop-color="#1A1636"/>
    </linearGradient>
    <linearGradient id="accent" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${palette.start}"/>
      <stop offset="100%" stop-color="${palette.end}"/>
    </linearGradient>
    <radialGradient id="glow" cx="82%" cy="22%" r="52%">
      <stop offset="0%" stop-color="${palette.start}" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="${palette.start}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1600" height="640" fill="url(#bg)"/>
  <rect width="1600" height="640" fill="url(#glow)"/>

  ${titleSvg}
  <text x="76" y="${subY}" fill="#CBD5E1" font-size="32" font-weight="500" font-family="PingFang SC, SF Pro Text, Inter, system-ui, sans-serif">${escapeXml(shortTagline)}</text>

  <rect x="812" y="64" width="736" height="512" rx="36" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.18)" stroke-width="2"/>
  <rect x="862" y="122" width="240" height="52" rx="26" fill="url(#accent)"/>
  <text x="982" y="156" text-anchor="middle" fill="#0B0F19" font-size="22" font-weight="800" letter-spacing="1.2" font-family="SF Pro Display, Inter, system-ui, sans-serif">${escapeXml(palette.label)}</text>
  <rect x="1122" y="122" width="128" height="52" rx="26" fill="rgba(255,255,255,0.10)" stroke="rgba(255,255,255,0.18)"/>
  <text x="1186" y="156" text-anchor="middle" fill="#F8FAFC" font-size="22" font-weight="700" font-family="SF Mono, monospace">v${escapeXml(input.version)}</text>

  ${pillsSvg}

  <rect x="862" y="486" width="600" height="22" rx="11" fill="rgba(255,255,255,0.08)"/>
  <rect x="862" y="486" width="320" height="22" rx="11" fill="url(#accent)"/>
</svg>`;
}

async function convertSvgToPng(svgPath: string, pngPath: string): Promise<boolean> {
  const candidates: Array<{ cmd: string; args: string[] }> = [
    { cmd: "rsvg-convert", args: ["-w", "1600", "-h", "640", "-o", pngPath, svgPath] },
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
    const bucket =
      env.BOTVIS_R2_BUCKET ||
      env.BOTVIS_STORE_ARTIFACTS_R2_BUCKET ||
      env.R2_BUCKET ||
      env.CF_R2_BUCKET ||
      env.S3_BUCKET ||
      "";
    const accessKeyId =
      env.BOTVIS_R2_ACCESS_KEY_ID ||
      env.BOTVIS_STORE_ARTIFACTS_R2_ACCESS_KEY_ID ||
      env.R2_ACCESS_KEY_ID ||
      env.CF_R2_ACCESS_KEY_ID ||
      env.AWS_ACCESS_KEY_ID ||
      "";
    const secretAccessKey =
      env.BOTVIS_R2_SECRET_ACCESS_KEY ||
      env.BOTVIS_STORE_ARTIFACTS_R2_SECRET_ACCESS_KEY ||
      env.R2_SECRET_ACCESS_KEY ||
      env.CF_R2_SECRET_ACCESS_KEY ||
      env.AWS_SECRET_ACCESS_KEY ||
      "";
    const accountId = env.BOTVIS_R2_ACCOUNT_ID || env.R2_ACCOUNT_ID || env.CF_ACCOUNT_ID || "";
    const endpoint = (
      env.BOTVIS_R2_ENDPOINT ||
      env.BOTVIS_STORE_ARTIFACTS_R2_ENDPOINT ||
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

  for (const key of listEligibleBotvisStoreR2SecretKeys(cp)) {
    try {
      const resolved = cp.vault.resolveSecretForRuntime({
        secretRef: key,
        actor: "bot_store_upload_media",
      });
      const parsed = fromMap(parseEnvBundle(resolved.value), `vault:${key}`);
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

  const { artifactUpload } = result;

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
    ...(artifactUpload ? { artifactUpload } : {}),
  };
}
