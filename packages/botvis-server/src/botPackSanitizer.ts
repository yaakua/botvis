// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  DEFAULT_BOT_PACK_GUARDRAILS,
  sanitizeBotCapabilityModelOverrides,
  type BotPackBundlePathSpec,
  type BotPackCapabilitySlotSpec,
  type BotPackCloudEmbeddedSystemSpec,
  type BotPackFileBundle,
  type BotPackManagedFileSpec,
  type BotPackManifestV2,
  type BotPackMemberSpec,
  type BotPackModelTier,
  type BotPackOsTarget,
  type BotPackPortabilityReport,
  type BotPackSanitizeFinding,
  type BotPackSanitizePreviewInput,
  type BotPackSanitizePreviewResult,
  type BotPackSecretRequirement,
  type BotProfile,
  type DataModel,
} from "@botvis/contracts";
import type { BotvisControlPlane } from "./runtime.ts";
import { assertBotsExportable } from "./botPackProtection.ts";
import { packSingleSystemForCloudStore } from "./botvisOsPackEngine.ts";
import { buildMcpConnectorsInventory, inferSlotExpectedDomain } from "./mcpConnectors.ts";

function slugify(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return clean.length >= 2 ? clean.slice(0, 60) : `bot-pack-${Date.now().toString(36).slice(-4)}`;
}

export function inferModelTier(provider?: string | null, model?: string | null): BotPackModelTier {
  const hay = `${provider ?? ""} ${model ?? ""}`.toLowerCase();
  if (/(?:opus|o1|o3|o4|pro|reasoning|r1|gpt-5\.4|gpt-5-pro)/u.test(hay)) {
    return "reasoning";
  }
  if (/(?:haiku|mini|flash|lite|nano|fast)/u.test(hay)) {
    return "fast";
  }
  return "coding";
}

export function modelTierRank(tier: BotPackModelTier): number {
  switch (tier) {
    case "fast":
      return 1;
    case "coding":
      return 2;
    case "reasoning":
      return 3;
  }
}

interface SanitizeRuleContext {
  readonly memberLogicalKey: string;
  readonly field: string;
  readonly privateProjects: ReadonlyArray<{ readonly name: string; readonly realPath: string }>;
  readonly findings: BotPackSanitizeFinding[];
  readonly secrets: Map<string, BotPackSecretRequirement>;
  readonly outboundDomains: Set<string>;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function recordFinding(
  ctx: SanitizeRuleContext,
  category: BotPackSanitizeFinding["category"],
  original: string,
  replacement: string,
  reason: string,
): void {
  const id = `san_${ctx.findings.length + 1}_${NodeCrypto.createHash("sha256")
    .update(`${ctx.memberLogicalKey}:${ctx.field}:${original}`)
    .digest("hex")
    .slice(0, 8)}`;
  ctx.findings.push({
    id,
    category,
    memberLogicalKey: ctx.memberLogicalKey,
    field: ctx.field,
    original,
    replacement,
    reason,
  });
}

export function sanitizeTextForPack(text: string, ctx: SanitizeRuleContext): string {
  if (!text) return text;
  let out = text;

  // 1. Replace managed local project absolute paths first (most specific)
  for (const proj of ctx.privateProjects) {
    if (proj.realPath && proj.realPath.length >= 6 && out.includes(proj.realPath)) {
      const replacement = "{{WORKSPACE_DIR}}";
      out = out.split(proj.realPath).join(replacement);
      recordFinding(
        ctx,
        "personal_path",
        proj.realPath,
        replacement,
        `脱敏本地项目绝对路径（${proj.name}）为通用占位变量`,
      );
    }
  }

  // 2. Replace macOS / Linux / Windows home directory paths
  const personalPathPatterns: ReadonlyArray<{ readonly re: RegExp; readonly replacement: string }> =
    [
      { re: /\/Users\/[A-Za-z0-9._-]+\/[^\s"'`),;]+/gu, replacement: "{{HOME_DIR}}/..." },
      { re: /\/home\/[A-Za-z0-9._-]+\/[^\s"'`),;]+/gu, replacement: "{{HOME_DIR}}/..." },
      { re: /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\[^\s"'`),;]+/gu, replacement: "{{HOME_DIR}}\\..." },
    ];
  for (const rule of personalPathPatterns) {
    out = out.replace(rule.re, (match) => {
      // Preserve tail folder/file hint when safe
      const parts = match.split(/[\\/]/u);
      const tail = parts.length > 3 ? parts.slice(-1)[0] : "";
      const replacement =
        tail && tail.length <= 32 ? `{{WORKSPACE_DIR}}/${tail}` : rule.replacement;
      recordFinding(ctx, "personal_path", match, replacement, "脱敏本机个人绝对路径");
      return replacement;
    });
  }

  // 3. Replace secret:// references and raw API keys/tokens
  out = out.replace(/secret:\/\/([A-Za-z0-9._/-]+)/gu, (match, keyName: string) => {
    const slotKey = keyName.replace(/[^A-Za-z0-9_]+/gu, "_").toUpperCase();
    const replacement = `secret://{{SECRET_${slotKey}}}`;
    ctx.secrets.set(keyName, {
      key: keyName,
      label: `Secret: ${keyName}`,
      required: true,
    });
    recordFinding(ctx, "secret_token", match, replacement, "将个人密钥引用抽象为可配置密钥槽位");
    return replacement;
  });

  const tokenPatterns: ReadonlyArray<{ readonly re: RegExp; readonly slotKey: string }> = [
    { re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/gu, slotKey: "openai_api_key" },
    { re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/gu, slotKey: "github_token" },
    { re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/gu, slotKey: "slack_token" },
    { re: /\bcli_[a-f0-9]{12,}\b/gu, slotKey: "feishu_app_id" },
    { re: /Bearer\s+[A-Za-z0-9._-]{24,}/gu, slotKey: "api_bearer_token" },
  ];
  for (const rule of tokenPatterns) {
    out = out.replace(rule.re, (match) => {
      const replacement = `secret://{{${rule.slotKey.toUpperCase()}}}`;
      ctx.secrets.set(rule.slotKey, {
        key: rule.slotKey,
        label: `Required credential (${rule.slotKey})`,
        required: true,
      });
      recordFinding(
        ctx,
        "secret_token",
        `${match.slice(0, 8)}***`,
        replacement,
        "检出疑似明文 Token/API Key 并自动脱敏为密钥槽位",
      );
      return replacement;
    });
  }

  // 4. Replace private/internal URLs & collect public outbound domains
  out = out.replace(/https?:\/\/[^\s"'`),<>]+/gu, (rawUrl) => {
    try {
      const parsed = new URL(rawUrl);
      const host = parsed.hostname.toLowerCase();
      const isPrivate =
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "0.0.0.0" ||
        host.startsWith("192.168.") ||
        host.startsWith("10.") ||
        /^172\.(?:1[6-9]|2\d|3[01])\./u.test(host) ||
        host.endsWith(".local") ||
        host.endsWith(".internal") ||
        host.endsWith(".lan");
      if (isPrivate) {
        const replacement = "{{INTERNAL_API_URL}}";
        recordFinding(ctx, "internal_url", rawUrl, replacement, "脱敏局域网/本机内部服务地址");
        return replacement;
      }
      ctx.outboundDomains.add(host);
    } catch {
      // Ignore malformed URL-like text
    }
    return rawUrl;
  });

  // 5. Replace email addresses
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu, (match) => {
    const replacement = "{{USER_EMAIL}}";
    recordFinding(ctx, "email", match, replacement, "脱敏个人邮箱地址");
    return replacement;
  });

  // 6. Replace private local project names when referenced with @project
  for (const proj of ctx.privateProjects) {
    if (!proj.name || proj.name.length < 3) continue;
    const mentionRe = new RegExp(`@${escapeRegExp(proj.name)}(?![A-Za-z0-9_-])`, "gu");
    if (mentionRe.test(out)) {
      const replacement = "@{{TARGET_PROJECT}}";
      out = out.replace(mentionRe, replacement);
      recordFinding(
        ctx,
        "private_project",
        `@${proj.name}`,
        replacement,
        `脱敏私有项目引用 @${proj.name}`,
      );
    }
  }

  return out;
}

const CAPABILITY_TOOL_TO_SLOT: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly slot: BotPackCapabilitySlotSpec;
}> = [
  {
    pattern: /\bbotvis_generate_image\b|image\.generate/iu,
    slot: {
      slotKey: "image.generate",
      label: "Image Generation",
      category: "image",
      expectedDomain: "image_design",
      recommendedMcpName: "botvis-image-gen",
      required: true,
      description: "商品主图、场景图或海报生成能力",
      preferredCapabilityCode: "image.generate",
      toolNames: ["botvis_generate_image"],
    },
  },
  {
    pattern: /\bbotvis_generate_video\b|video\.generate/iu,
    slot: {
      slotKey: "video.generate",
      label: "Video Generation",
      category: "video",
      expectedDomain: "video_media",
      recommendedMcpName: "botvis-video-gen",
      required: true,
      description: "短视频/商品视频生成能力",
      preferredCapabilityCode: "video.generate",
      toolNames: ["botvis_generate_video"],
    },
  },
  {
    pattern: /\bbotvis_parse_video\b|video\.parse/iu,
    slot: {
      slotKey: "video.parse",
      label: "Video Parse",
      category: "media_tool",
      expectedDomain: "video_media",
      recommendedMcpName: "botvis-video-parse",
      required: false,
      description: "抖音/YouTube 视频解析与字幕提取",
      preferredCapabilityCode: "video.parse",
      toolNames: ["botvis_parse_video"],
    },
  },
  {
    pattern: /\bbotvis_text_to_speech\b|audio\.tts/iu,
    slot: {
      slotKey: "audio.tts",
      label: "Text to Speech",
      category: "audio",
      expectedDomain: "audio_speech",
      recommendedMcpName: "botvis-tts",
      required: false,
      description: "文本转语音（AI 口播配音）",
      preferredCapabilityCode: "audio.tts",
      toolNames: ["botvis_text_to_speech"],
    },
  },
  {
    pattern: /\bbotvis_voice_clone\b|audio\.voice_clone/iu,
    slot: {
      slotKey: "audio.voice_clone",
      label: "Voice Cloning",
      category: "audio",
      expectedDomain: "audio_speech",
      recommendedMcpName: "botvis-voice-clone",
      required: false,
      description: "声音克隆与专属音色复刻",
      preferredCapabilityCode: "audio.voice_clone",
      toolNames: ["botvis_voice_clone"],
    },
  },
  {
    pattern: /\bbotvis_speech_to_text\b|audio\.asr/iu,
    slot: {
      slotKey: "audio.asr",
      label: "Speech to Text",
      category: "audio",
      expectedDomain: "audio_speech",
      recommendedMcpName: "botvis-asr",
      required: false,
      description: "语音转文字与音频听写",
      preferredCapabilityCode: "audio.asr",
      toolNames: ["botvis_speech_to_text"],
    },
  },
  {
    pattern: /\bbotvis_vocal_separate\b|audio\.vocal_separate/iu,
    slot: {
      slotKey: "audio.vocal_separate",
      label: "Vocal Separate",
      category: "audio",
      expectedDomain: "audio_speech",
      recommendedMcpName: "botvis-vocal-separate",
      required: false,
      description: "口播干声与伴奏分离",
      preferredCapabilityCode: "audio.vocal_separate",
      toolNames: ["botvis_vocal_separate"],
    },
  },
  {
    pattern: /\bbotvis_generate_sound\b|audio\.sfx/iu,
    slot: {
      slotKey: "audio.sfx",
      label: "Sound Effects & Ambience (Codex AudioGen)",
      category: "audio",
      expectedDomain: "audio_speech",
      recommendedMcpName: "botvis-codex-audiogen",
      required: false,
      description: "立体声音效、环境音与纯器乐配乐生成/续写（基于本机官方 Codex 账号，0 积分）",
      preferredCapabilityCode: "audio.sfx",
      toolNames: ["botvis_generate_sound"],
    },
  },
  {
    pattern: /飞书|feishu|bitable/iu,
    slot: {
      slotKey: "docs.feishu",
      label: "Feishu Docs / Bitable",
      category: "connector",
      expectedDomain: "docs_collab",
      recommendedMcpName: "botvis-feishu-sync",
      required: false,
      description: "飞书多维表格或云文档同步能力",
    },
  },
];

export const MAX_MANAGED_FILE_BYTES = 256 * 1024;
export const MAX_PACK_MANAGED_FILES_TOTAL_BYTES = 2 * 1024 * 1024;
export const MAX_PACK_MANAGED_FILES_COUNT = 80;

const SKIPPED_BUNDLE_DIR_NAMES = new Set([
  ".git",
  ".svn",
  ".hg",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".cache",
]);

const ALLOWED_BUNDLE_TEXT_EXTENSIONS = new Set([
  ".py",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".cmd",
  ".bat",
  ".html",
  ".htm",
  ".css",
  ".svg",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".txt",
  ".md",
  ".sql",
  ".jinja",
  ".j2",
  ".xml",
]);

const SCRIPT_AND_TEMPLATE_EXT_RE =
  /\.(?:py|mjs|cjs|js|ts|sh|ps1|html|htm|css|svg|json|ya?ml|toml|sql)$/iu;

const RUNTIME_DEPENDENCY_PATTERNS: ReadonlyArray<{
  readonly name: string;
  readonly re: RegExp;
}> = [
  { name: "ffmpeg", re: /\bffmpeg\b/iu },
  { name: "ffprobe", re: /\bffprobe\b/iu },
  { name: "python3", re: /\bpython3?\b/iu },
  { name: "node", re: /\b(?:node|npx|tsx)\b/iu },
  { name: "playwright", re: /\bplaywright\b/iu },
  { name: "whisper", re: /\b(?:mlx-whisper|whisper|faster-whisper)\b/iu },
  { name: "edge-tts", re: /\bedge[-_]tts\b/iu },
  { name: "imagemagick", re: /\b(?:magick|imagemagick)\b/iu },
];

export function normalizeManagedRelativePath(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/\\/gu, "/").replace(/^\/+/u, "");
  if (!cleaned || cleaned.includes("\0")) {
    throw new Error(`Invalid managed file path: "${rawPath}"`);
  }
  const segments = cleaned.split("/").filter((s) => s.length > 0 && s !== ".");
  if (segments.length === 0 || segments.some((s) => s === "..")) {
    throw new Error(`Unsafe relative managed file path: "${rawPath}"`);
  }
  return segments.join("/");
}

function isLikelyTextBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return false;
  }
  return true;
}

function isExecutableExtension(relPath: string): boolean {
  return /\.(?:sh|bash|zsh|py|mjs|js|ps1)$/iu.test(relPath);
}

function collectBundlePathsForMember(
  specs: ReadonlyArray<BotPackBundlePathSpec>,
  out: Map<string, BotPackManagedFileSpec>,
  rewrites: Map<string, string>,
  totalBytesRef: { value: number },
): void {
  const pushFile = (absPath: string, relPath: string, executable?: boolean) => {
    const normalizedRel = normalizeManagedRelativePath(relPath);
    const stat = NodeFS.statSync(absPath);
    if (!stat.isFile()) return;
    if (stat.size > MAX_MANAGED_FILE_BYTES) {
      throw new Error(
        `Bundled file "${normalizedRel}" (${stat.size} bytes) exceeds ${MAX_MANAGED_FILE_BYTES} bytes limit. Large binary/media files must not be embedded in managedFiles.`,
      );
    }
    const ext = NodePath.extname(absPath).toLowerCase();
    if (ext && !ALLOWED_BUNDLE_TEXT_EXTENSIONS.has(ext)) {
      return;
    }
    const rawBuf = NodeFS.readFileSync(absPath);
    if (!isLikelyTextBuffer(rawBuf)) {
      return;
    }
    const content = rawBuf.toString("utf8");
    const nextBytes = totalBytesRef.value + Buffer.byteLength(content, "utf8");
    if (nextBytes > MAX_PACK_MANAGED_FILES_TOTAL_BYTES) {
      throw new Error(
        `Total bundled managedFiles size exceeds ${MAX_PACK_MANAGED_FILES_TOTAL_BYTES} bytes limit.`,
      );
    }
    if (!out.has(normalizedRel) && out.size >= MAX_PACK_MANAGED_FILES_COUNT) {
      throw new Error(`Too many bundled managedFiles (max ${MAX_PACK_MANAGED_FILES_COUNT}).`);
    }
    totalBytesRef.value = nextBytes;
    const execFlag =
      executable !== undefined
        ? executable
        : isExecutableExtension(normalizedRel) || (stat.mode & 0o111) !== 0;
    out.set(normalizedRel, {
      path: normalizedRel,
      content,
      ...(execFlag ? { executable: true } : {}),
    });
    rewrites.set(absPath, `{{PACK_FILES_DIR}}/${normalizedRel}`);
  };

  for (const spec of specs) {
    const absSource = NodePath.resolve(spec.sourcePath.trim());
    if (!NodeFS.existsSync(absSource)) {
      throw new Error(`bundlePaths source does not exist: "${spec.sourcePath}"`);
    }
    const stat = NodeFS.statSync(absSource);
    if (stat.isFile()) {
      const targetRel = spec.targetPath?.trim()
        ? normalizeManagedRelativePath(spec.targetPath)
        : normalizeManagedRelativePath(NodePath.basename(absSource));
      pushFile(absSource, targetRel, spec.executable);
      continue;
    }
    if (stat.isDirectory()) {
      const baseTarget = spec.targetPath?.trim()
        ? normalizeManagedRelativePath(spec.targetPath)
        : normalizeManagedRelativePath(NodePath.basename(absSource));
      rewrites.set(absSource, `{{PACK_FILES_DIR}}/${baseTarget}`);
      const walk = (dirAbs: string, relPrefix: string) => {
        for (const entry of NodeFS.readdirSync(dirAbs, { withFileTypes: true })) {
          if (entry.name.startsWith(".") || SKIPPED_BUNDLE_DIR_NAMES.has(entry.name)) {
            continue;
          }
          const childAbs = NodePath.join(dirAbs, entry.name);
          const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            walk(childAbs, childRel);
          } else if (entry.isFile()) {
            pushFile(childAbs, childRel, spec.executable);
          }
        }
      };
      walk(absSource, baseTarget);
    }
  }
}

export function analyzeBotPortability(
  rawSourceTexts: ReadonlyArray<string>,
  manifest: BotPackManifestV2,
): BotPackPortabilityReport {
  const bundleableSet = new Set<string>();
  const runtimeDeps = new Set<string>();
  const danglingSet = new Set<string>();

  const localAbsPathRe =
    /(?:\/Users\/[A-Za-z0-9._-]+\/[^\s"'`),;]+|\/home\/[A-Za-z0-9._-]+\/[^\s"'`),;]+|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\[^\s"'`),;]+)/gu;

  for (const raw of rawSourceTexts) {
    if (!raw) continue;
    for (const match of raw.matchAll(localAbsPathRe)) {
      const candidate = match[0].replace(/[.,:;!?]+$/u, "");
      if (
        SCRIPT_AND_TEMPLATE_EXT_RE.test(candidate) ||
        /(?:\/(?:scripts?|templates?|tools?|kit|sfx|theme|scenes?))(?:\/|$)/iu.test(candidate)
      ) {
        bundleableSet.add(candidate);
      }
    }
    for (const dep of RUNTIME_DEPENDENCY_PATTERNS) {
      if (dep.re.test(raw)) {
        runtimeDeps.add(dep.name);
      }
    }
  }

  let bundledFileCount = 0;
  let bundledTotalBytes = 0;
  const bundledPaths = new Set<string>();
  for (const bot of manifest.bots) {
    for (const mf of bot.managedFiles ?? []) {
      bundledFileCount += 1;
      bundledTotalBytes += Buffer.byteLength(mf.content, "utf8");
      bundledPaths.add(mf.path);
    }
    const postTexts = [
      bot.instructions,
      ...(bot.skills ?? []).map((s) => s.content),
      ...(bot.schedules ?? []).map((s) => s.promptTemplate),
    ];
    for (const text of postTexts) {
      if (!text) continue;
      for (const dep of RUNTIME_DEPENDENCY_PATTERNS) {
        if (dep.re.test(text)) {
          runtimeDeps.add(dep.name);
        }
      }
      const placeholderRe =
        /\{\{(?:WORKSPACE_DIR|HOME_DIR)\}\}[\\/][^\s"'`),;]*\.(?:py|mjs|cjs|js|ts|sh|ps1|html|htm|css|svg)/giu;
      for (const m of text.matchAll(placeholderRe)) {
        const ref = m[0];
        const basename = ref.split(/[\\/]/u).pop() ?? "";
        const covered =
          basename.length > 0 &&
          [...bundledPaths].some((bp) => bp === basename || bp.endsWith(`/${basename}`));
        if (!covered) {
          danglingSet.add(ref);
        }
      }
      for (const m of text.matchAll(localAbsPathRe)) {
        const candidate = m[0].replace(/[.,:;!?]+$/u, "");
        if (SCRIPT_AND_TEMPLATE_EXT_RE.test(candidate)) {
          danglingSet.add(candidate);
        }
      }
    }
  }

  return {
    bundleableLocalRefs: [...bundleableSet].slice(0, 40),
    detectedRuntimeDependencies: [...runtimeDeps].sort(),
    bundledFileCount,
    bundledTotalBytes,
    danglingLocalRefs: [...danglingSet].slice(0, 40),
  };
}

function rewriteBundledLocalPaths(text: string, rewrites: ReadonlyMap<string, string>): string {
  if (!text || rewrites.size === 0) return text;
  let next = text;
  const entries = [...rewrites.entries()].sort((a, b) => b[0].length - a[0].length);
  for (const [absPath, token] of entries) {
    if (next.includes(absPath)) {
      next = next.split(absPath).join(token);
    }
  }
  return next;
}

export function buildSanitizedBotPack(
  cp: BotvisControlPlane,
  input: BotPackSanitizePreviewInput,
  existingSingleMemberKey?: string,
): BotPackSanitizePreviewResult {
  // C2: Hard-block any store_protected Bot (including detached store packs) from sanitization/export.
  assertBotsExportable(cp, input.botIds);
  const bots = input.botIds
    .map((id) => cp.store.getBot(id))
    .filter((b): b is BotProfile => Boolean(b));
  if (bots.length === 0) {
    throw new Error("At least one valid local Bot is required to build a Bot Pack");
  }

  const privateProjects = cp.store.listProjects().map((p) => ({
    name: p.name,
    realPath: p.realPath,
  }));

  const findings: BotPackSanitizeFinding[] = [];
  const secretsMap = new Map<string, BotPackSecretRequirement>();
  const outboundDomains = new Set<string>();
  const slotsMap = new Map<string, BotPackCapabilitySlotSpec>();

  // Assign logical keys for intra-pack references
  const logicalKeyByBotId = new Map<string, string>();
  const usedKeys = new Set<string>();
  for (const [idx, bot] of bots.entries()) {
    // Renaming a published app must not turn an upgrade into a member removal and addition.
    let key =
      bots.length === 1 && existingSingleMemberKey
        ? existingSingleMemberKey
        : slugify(bot.packLogicalKey || bot.name || `member-${idx + 1}`).replace(/-/gu, "_");
    if (usedKeys.has(key)) key = `${key}_${idx + 1}`;
    usedKeys.add(key);
    logicalKeyByBotId.set(bot.id, key);
  }

  const rewritePeerBotRefs = (text: string): string => {
    let next = text;
    for (const peer of bots) {
      const peerKey = logicalKeyByBotId.get(peer.id);
      if (!peerKey) continue;
      if (next.includes(peer.id)) {
        next = next.split(peer.id).join(`pack:${peerKey}`);
      }
    }
    return next;
  };

  let highestTier: BotPackModelTier = "fast";
  const members: BotPackMemberSpec[] = [];

  for (const [idx, bot] of bots.entries()) {
    const logicalKey = logicalKeyByBotId.get(bot.id)!;
    const tier = inferModelTier(bot.defaultProvider ?? bot.provider, bot.defaultModel ?? bot.model);
    if (modelTierRank(tier) > modelTierRank(highestTier)) {
      highestTier = tier;
    }

    if (bot.defaultProvider || bot.defaultModel) {
      findings.push({
        id: `san_model_${idx + 1}`,
        category: "model_abstraction",
        memberLogicalKey: logicalKey,
        field: "defaultModel",
        original: `${bot.defaultProvider ?? "default"}/${bot.defaultModel ?? "auto"}`,
        replacement: `recommendedModelTier: "${tier}"`,
        reason: "将作者本机特定 Provider/模型抽象为跨环境通用模型档位",
      });
    }

    const mkCtx = (field: string): SanitizeRuleContext => ({
      memberLogicalKey: logicalKey,
      field,
      privateProjects,
      findings,
      secrets: secretsMap,
      outboundDomains,
    });

    // Collect bundled managedFiles (explicit + local bundlePaths) for this member BEFORE sanitizing text
    // so references to bundled local scripts/templates rewrite cleanly to {{PACK_FILES_DIR}}/...
    const rawManagedFilesMap = new Map<string, BotPackManagedFileSpec>();
    const bundledPathRewrites = new Map<string, string>();
    const totalManagedBytes = { value: 0 };

    const memberBundleSpecs = (input.bundlePaths ?? []).filter((spec) =>
      spec.botId ? spec.botId === bot.id : idx === 0,
    );
    if (memberBundleSpecs.length > 0) {
      collectBundlePathsForMember(
        memberBundleSpecs,
        rawManagedFilesMap,
        bundledPathRewrites,
        totalManagedBytes,
      );
    }

    const explicitMemberFiles: ReadonlyArray<BotPackManagedFileSpec> = [
      ...(idx === 0 ? (input.managedFiles ?? []) : []),
      ...(input.managedFilesByBotId?.[bot.id] ?? []),
    ];
    for (const mf of explicitMemberFiles) {
      const normalizedRel = normalizeManagedRelativePath(mf.path);
      const byteLen = Buffer.byteLength(mf.content, "utf8");
      if (byteLen > MAX_MANAGED_FILE_BYTES) {
        throw new Error(
          `Bundled file "${normalizedRel}" (${byteLen} bytes) exceeds ${MAX_MANAGED_FILE_BYTES} bytes limit.`,
        );
      }
      if (!rawManagedFilesMap.has(normalizedRel)) {
        if (rawManagedFilesMap.size >= MAX_PACK_MANAGED_FILES_COUNT) {
          throw new Error(`Too many bundled managedFiles (max ${MAX_PACK_MANAGED_FILES_COUNT}).`);
        }
        totalManagedBytes.value += byteLen;
      }
      if (totalManagedBytes.value > MAX_PACK_MANAGED_FILES_TOTAL_BYTES) {
        throw new Error(
          `Total bundled managedFiles size exceeds ${MAX_PACK_MANAGED_FILES_TOTAL_BYTES} bytes limit.`,
        );
      }
      rawManagedFilesMap.set(normalizedRel, {
        path: normalizedRel,
        content: mf.content,
        ...(mf.executable ? { executable: true } : {}),
      });
    }

    const managedFiles: BotPackManagedFileSpec[] = [...rawManagedFilesMap.values()]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((mf) => ({
        path: mf.path,
        content: rewritePeerBotRefs(
          sanitizeTextForPack(
            rewriteBundledLocalPaths(mf.content, bundledPathRewrites),
            mkCtx(`managedFile:${mf.path}`),
          ),
        ),
        ...(mf.executable ? { executable: true } : {}),
      }));

    const sanitizedInstructions = rewritePeerBotRefs(
      sanitizeTextForPack(
        rewriteBundledLocalPaths(bot.instructions ?? "", bundledPathRewrites),
        mkCtx("instructions"),
      ),
    );
    const sanitizedChatIntro = bot.chatIntro
      ? rewritePeerBotRefs(
          sanitizeTextForPack(
            rewriteBundledLocalPaths(bot.chatIntro, bundledPathRewrites),
            mkCtx("chatIntro"),
          ),
        )
      : null;
    const sanitizedStarterPrompts = (bot.starterPrompts ?? []).map((sp, spIdx) => ({
      label: sp.label,
      prompt: rewritePeerBotRefs(
        sanitizeTextForPack(
          rewriteBundledLocalPaths(sp.prompt, bundledPathRewrites),
          mkCtx(`starterPrompts[${spIdx}]`),
        ),
      ),
    }));

    const skills =
      input.includeSkills === false
        ? []
        : cp.store.governance
            .listBotSkills(bot.id)
            .filter((s) => s.enabled)
            .map((s) => {
              const skillSlug = slugify(s.name);
              return {
                slug: skillSlug,
                name: s.name,
                description: s.description,
                content: rewritePeerBotRefs(
                  sanitizeTextForPack(
                    rewriteBundledLocalPaths(s.content, bundledPathRewrites),
                    mkCtx(`skill:${skillSlug}`),
                  ),
                ),
              };
            });

    const schedules =
      input.includeSchedules === false
        ? []
        : cp.store.schedules.listSchedules(bot.id).map((sched, sIdx) => ({
            logicalKey: slugify(sched.name || `schedule-${sIdx + 1}`),
            name: sched.name,
            cron: sched.cron,
            timezone: sched.timezone,
            promptTemplate: rewritePeerBotRefs(
              sanitizeTextForPack(sched.promptTemplate, mkCtx(`schedule:${sched.name}`)),
            ),
            notifyPolicy: sched.notifyPolicy,
          }));

    const quickCommands =
      input.includeQuickCommands === false
        ? []
        : cp.store.quickCommands.listCommands({ scope: "bot", botId: bot.id }).map((qc, qIdx) => ({
            logicalKey: slugify(qc.name || `cmd-${qIdx + 1}`),
            name: qc.name,
            description: qc.description ?? undefined,
            command: sanitizeTextForPack(qc.command, mkCtx(`quickCommand:${qc.name}`)),
            category: qc.category,
            confirmBeforeRun: qc.confirmBeforeRun,
          }));

    // Detect capability slots referenced by instructions / skills / enabledConnectorSlots / connectorBindings / capabilityModelOverrides
    const sanitizedCapabilityOverrides = sanitizeBotCapabilityModelOverrides(
      bot.capabilityModelOverrides,
    );
    const combinedText = [
      sanitizedInstructions,
      ...skills.map((s) => s.content),
      ...(bot.enabledConnectorSlots ?? []),
      ...Object.keys(bot.connectorBindings ?? {}),
      ...Object.keys(sanitizedCapabilityOverrides ?? {}),
    ].join("\n");
    const memberSlotKeys = new Set<string>([
      ...(bot.enabledConnectorSlots ?? []),
      ...Object.keys(bot.connectorBindings ?? {}),
      ...Object.keys(sanitizedCapabilityOverrides ?? {}),
    ]);
    for (const detector of CAPABILITY_TOOL_TO_SLOT) {
      if (detector.pattern.test(combinedText)) {
        slotsMap.set(detector.slot.slotKey, detector.slot);
        memberSlotKeys.add(detector.slot.slotKey);
      }
    }

    // Phase 2: Auto-detect locally installed user MCP servers referenced by this Bot's bindings, instructions, or skills
    const localConnectors = buildMcpConnectorsInventory(cp).connectors.filter(
      (c) => c.providerKind === "user",
    );
    const localConnectorById = new Map(localConnectors.map((c) => [c.id, c] as const));
    for (const [slotKey, binding] of Object.entries(bot.connectorBindings ?? {})) {
      if (slotsMap.has(slotKey)) continue;
      const tid = binding.targetId?.startsWith("mcp:")
        ? binding.targetId.slice("mcp:".length)
        : binding.targetId;
      const matchedConn = tid ? localConnectorById.get(tid) : undefined;
      const expectedDomain =
        binding.targetDomain ??
        matchedConn?.domain ??
        inferSlotExpectedDomain({
          slotKey,
          label: binding.targetLabel ?? slotKey,
          category: "mcp",
        });
      slotsMap.set(slotKey, {
        slotKey,
        label: matchedConn?.name ?? binding.targetLabel ?? slotKey,
        category: "mcp",
        expectedDomain,
        recommendedMcpName: matchedConn?.name ?? undefined,
        installHint: matchedConn?.endpointOrCommand ?? undefined,
        required: binding.mode !== "deferred_lazy",
        description:
          matchedConn?.descriptionZh ??
          matchedConn?.descriptionEn ??
          `MCP 连接器槽位（${slotKey}），可复用同名 MCP 或用同分类 MCP 替代`,
        ...(matchedConn && matchedConn.toolNames.length > 0
          ? { toolNames: matchedConn.toolNames.slice(0, 12) }
          : {}),
      });
      memberSlotKeys.add(slotKey);
    }

    for (const conn of localConnectors) {
      if (conn.name.length < 3) continue;
      const nameMention = new RegExp(
        `(?:^|[^A-Za-z0-9_-])${escapeRegExp(conn.name)}(?:$|[^A-Za-z0-9_-])`,
        "iu",
      );
      const toolMention = conn.toolNames.some(
        (toolName) => toolName.length >= 6 && combinedText.includes(toolName),
      );
      if (!nameMention.test(combinedText) && !toolMention) continue;
      const slotKey = `mcp.${slugify(conn.name)}`;
      if (!slotsMap.has(slotKey)) {
        slotsMap.set(slotKey, {
          slotKey,
          label: conn.name,
          category: "mcp",
          expectedDomain: conn.domain,
          recommendedMcpName: conn.name,
          installHint: conn.endpointOrCommand ?? undefined,
          required: false,
          description: `外部 MCP 连接器「${conn.name}」，可安装同名 MCP 或用同分类本机 MCP 替代`,
          ...(conn.toolNames.length > 0 ? { toolNames: conn.toolNames.slice(0, 12) } : {}),
        });
      }
      memberSlotKeys.add(slotKey);
    }

    members.push({
      logicalKey,
      name: bot.name,
      customRoleLabel: bot.customRoleLabel ?? undefined,
      avatar: bot.avatar ?? "sparkles",
      description: sanitizeTextForPack(bot.description ?? "", mkCtx("description")),
      role: bot.role,
      order: idx + 1,
      instructions: sanitizedInstructions,
      chatIntro: sanitizedChatIntro,
      starterPrompts: sanitizedStarterPrompts,
      skills,
      ...(managedFiles.length > 0 ? { managedFiles } : {}),
      schedules,
      quickCommands,
      capabilitySlotKeys: [...memberSlotKeys],
      linkedCapabilities: [...memberSlotKeys],
      ...(sanitizedCapabilityOverrides
        ? { capabilityModelOverrides: sanitizedCapabilityOverrides }
        : {}),
      toolWhitelist: bot.toolWhitelist ?? [],
      suggestedTags: (bot.tags ?? []).filter((tag) => !tag.startsWith("host-thread:")),
      permissionMode: "approval_required",
      ...(bot.uiSurface ? { uiSurface: bot.uiSurface } : {}),
      guardrails: {
        maxTurnsPerRun:
          bot.guardrails?.maxTurnsPerRun ?? DEFAULT_BOT_PACK_GUARDRAILS.maxTurnsPerRun,
        maxSubtasksPerRun:
          bot.guardrails?.maxSubtasksPerRun ?? DEFAULT_BOT_PACK_GUARDRAILS.maxSubtasksPerRun,
        scheduleConsecutiveFailureLimit:
          bot.guardrails?.scheduleConsecutiveFailureLimit ??
          DEFAULT_BOT_PACK_GUARDRAILS.scheduleConsecutiveFailureLimit,
      },
    });
  }

  const primary = bots[0]!;
  const kind: "single" | "cluster" = members.length > 1 ? "cluster" : "single";
  const packName =
    input.name?.trim() || (kind === "cluster" ? `${primary.name} Cluster` : primary.name);
  const slug = slugify(input.slug?.trim() || packName);
  const os: BotPackOsTarget[] =
    input.os && input.os.length > 0 ? [...input.os] : ["darwin", "win32", "linux"];

  const capabilitySlots = [...slotsMap.values()];
  const detectedSecrets = [...secretsMap.values()];
  const connectors = capabilitySlots.map((s) => s.slotKey);

  const topology =
    members.length > 1
      ? members.slice(0, -1).map((m, idx) => ({
          from: m.logicalKey,
          to: members[idx + 1]!.logicalKey,
          label: "handoff",
        }))
      : undefined;

  const embeddedSystems: BotPackCloudEmbeddedSystemSpec[] = [];
  if (input.includeManagedSystems !== false) {
    for (const bot of bots) {
      const ownerLogicalKey = logicalKeyByBotId.get(bot.id)!;
      const owned = cp.managedSystems.listSystems({ botId: bot.id });
      for (const sys of owned) {
        embeddedSystems.push(
          packSingleSystemForCloudStore(sys, {
            ownerLogicalKey,
            version: input.version?.trim() || "1.0.0",
          }),
        );
      }
    }
  }

  let dataModels: DataModel[] | undefined =
    input.dataModels && input.dataModels.length > 0 ? [...input.dataModels] : undefined;
  if (!dataModels) {
    try {
      const primaryBotId = primary.id;
      const catalog = cp.assetHub.executeData("list_spaces", {}, primaryBotId) as {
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
      if (collected.length > 0) {
        dataModels = collected;
      }
    } catch {
      // Ignore Data Hub discovery errors for bots without custom tables.
    }
  }

  const manifest: BotPackManifestV2 = {
    schemaVersion: 2,
    ...(dataModels ? { dataModels } : {}),
    ...(embeddedSystems.length > 0 ? { embeddedSystems } : {}),
    slug,
    name: packName,
    version: input.version?.trim() || "1.0.0",
    description:
      input.description?.trim() ||
      primary.description?.trim() ||
      `${packName} Bot Pack exported from Botvis`,
    overview: input.overview?.trim() || undefined,
    category: input.category?.trim() || "general",
    kind,
    avatar: input.avatar?.trim() || primary.avatar || "sparkles",
    customRoleLabel:
      input.customRoleLabel?.trim() ||
      primary.customRoleLabel ||
      (kind === "cluster" ? "Bot Cluster" : "Bot"),
    changelog: input.changelog?.trim() || "Initial release",
    ...(input.highlights && input.highlights.length > 0
      ? { highlights: [...input.highlights] }
      : {}),
    ...(input.tags && input.tags.length > 0 ? { tags: [...input.tags] } : {}),
    ...(input.demoVideo ? { demoVideo: input.demoVideo } : {}),
    ...(input.supportedLocales && input.supportedLocales.length > 0
      ? { supportedLocales: [...input.supportedLocales] }
      : {}),
    ...(input.i18n ? { i18n: input.i18n } : {}),
    os,
    recommendedModelTier: highestTier,
    permissions: {
      directories: ["~/.botvis/packs/<packInstanceId>/data"],
      outboundDomains: [...outboundDomains],
      secrets: detectedSecrets,
      connectors,
      defaultPermissionMode: "approval_required",
    },
    capabilitySlots,
    dependencies: input.dependencies ? [...input.dependencies] : [],
    bots: members,
    topology,
  };

  return {
    manifest,
    findings,
    abstractedModelTier: highestTier,
    detectedCapabilities: connectors,
    detectedSecrets,
  };
}

export function serializeBotPackBundle(manifest: BotPackManifestV2): BotPackFileBundle {
  const canonicalJson = JSON.stringify(manifest);
  const checksumSha256 = NodeCrypto.createHash("sha256")
    .update(canonicalJson, "utf8")
    .digest("hex");
  return {
    format: "botvis-botpack-v2",
    exportedAt: new Date().toISOString(),
    checksumSha256,
    manifest,
  };
}

export function parseBotPackBundle(raw: unknown): BotPackManifestV2 {
  const obj = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error("Invalid .botpack file: expected JSON object");
  }
  const rec = obj as Record<string, unknown>;
  if (rec.format === "botvis-botpack-v2" && rec.manifest && typeof rec.manifest === "object") {
    const manifest = rec.manifest as BotPackManifestV2;
    if (typeof rec.checksumSha256 === "string" && rec.checksumSha256.trim()) {
      const actual = NodeCrypto.createHash("sha256")
        .update(JSON.stringify(manifest), "utf8")
        .digest("hex");
      if (actual !== rec.checksumSha256.trim()) {
        throw new Error("Invalid .botpack file: SHA-256 checksum mismatch");
      }
    }
    return manifest;
  }
  if (rec.schemaVersion === 2 && Array.isArray(rec.bots)) {
    return rec as unknown as BotPackManifestV2;
  }
  throw new Error("Unsupported .botpack format: expected botvis-botpack-v2 bundle or manifest");
}
