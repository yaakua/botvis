// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import { dataToolNames } from "./dataHubTools.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  MCP_CONNECTOR_DOMAINS,
  type BotPackCapabilitySlotSpec,
  type BotvisCapabilityCode,
  type CreateCustomMcpConnectorInput,
  type McpConnectorBotReference,
  type McpConnectorCompatibility,
  type McpConnectorCustomKeyPolicy,
  type McpConnectorDomain,
  type McpConnectorItem,
  type McpConnectorSourceClient,
  type McpConnectorSourceRef,
  type McpConnectorStatus,
  type McpConnectorTransport,
  type McpConnectorUpstreamService,
  type McpConnectorsInventoryResponse,
  type UpdateCustomMcpConnectorInput,
} from "@botvis/contracts";

import { ValidationError } from "./errors.ts";
import { getFeishuConnectorConfig } from "./feishuSync.ts";
import { computeConnectorScopeKey } from "./mcpGateway/gatewayService.ts";
import { toManagedConnectorSummary } from "./mcpGateway/migration.ts";
import type { BotvisControlPlane } from "./runtime.ts";

const CUSTOM_MCP_CONNECTORS_FILE = "mcp-connectors.json";
export const SANDBOX_MCP_OVERLAY_FILE = "mcp-sandbox-overlay.json";

export interface SandboxMcpEnv {
  readonly isSandbox: boolean;
  readonly inheritHostMcp: boolean;
  readonly hostDataDir: string | null;
}

export function getSandboxMcpEnv(): SandboxMcpEnv {
  const isSandbox = process.env.BOTVIS_SANDBOX_MODE === "1";
  const inheritHostMcp = process.env.BOTVIS_SANDBOX_INHERIT_HOST_MCP !== "0";
  const rawHost = process.env.BOTVIS_SANDBOX_HOST_DATA_DIR?.trim() || "";
  return {
    isSandbox,
    inheritHostMcp,
    hostDataDir: rawHost ? NodePath.resolve(rawHost) : null,
  };
}

export function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const resolvedTarget = NodePath.resolve(targetPath);
  const resolvedRoot = NodePath.resolve(rootDir);
  if (resolvedTarget === resolvedRoot) return true;
  const withSep = resolvedRoot.endsWith(NodePath.sep)
    ? resolvedRoot
    : `${resolvedRoot}${NodePath.sep}`;
  return resolvedTarget.startsWith(withSep);
}

export interface SandboxMcpOverlay {
  version: 1;
  disabledKeys: Record<string, boolean>;
  overrides: Record<string, Record<string, unknown>>;
}

export function sandboxMcpOverlayPath(sandboxDataDir: string): string {
  return NodePath.join(sandboxDataDir, SANDBOX_MCP_OVERLAY_FILE);
}

export function sandboxMcpOverlayKey(target: {
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly configPath: string;
  readonly projectPath: string | null;
}): string {
  return `${target.client}::${NodePath.resolve(target.configPath)}::${target.projectPath ?? ""}::${target.serverName}`;
}

export function readSandboxMcpOverlay(sandboxDataDir: string): SandboxMcpOverlay {
  const filePath = sandboxMcpOverlayPath(sandboxDataDir);
  try {
    if (!NodeFS.existsSync(filePath)) {
      return { version: 1, disabledKeys: {}, overrides: {} };
    }
    const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as Partial<SandboxMcpOverlay>;
    return {
      version: 1,
      disabledKeys:
        parsed.disabledKeys &&
        typeof parsed.disabledKeys === "object" &&
        !Array.isArray(parsed.disabledKeys)
          ? { ...(parsed.disabledKeys as Record<string, boolean>) }
          : {},
      overrides:
        parsed.overrides && typeof parsed.overrides === "object" && !Array.isArray(parsed.overrides)
          ? { ...(parsed.overrides as Record<string, Record<string, unknown>>) }
          : {},
    };
  } catch {
    return { version: 1, disabledKeys: {}, overrides: {} };
  }
}

export function writeSandboxMcpOverlay(sandboxDataDir: string, overlay: SandboxMcpOverlay): void {
  const filePath = sandboxMcpOverlayPath(sandboxDataDir);
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  const payload: SandboxMcpOverlay = {
    version: 1,
    disabledKeys: overlay.disabledKeys,
    overrides: overlay.overrides,
  };
  const tmpPath = `${filePath}.${NodeCrypto.randomUUID()}.tmp`;
  NodeFS.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  NodeFS.renameSync(tmpPath, filePath);
}

export type SandboxAwareMcpSourceRef = McpConnectorSourceRef & {
  sourceOrigin?: "inherited_host_readonly" | undefined;
  readOnlyHost?: boolean | undefined;
};

export type SandboxAwareMcpConnectorItem = McpConnectorItem & {
  sourceOrigin?: "inherited_host_readonly" | undefined;
  readOnlyHost?: boolean | undefined;
};

interface CustomMcpConnectorRecord {
  id: string;
  name: string;
  description: string | null;
  domain?: McpConnectorDomain | null | undefined;
  allowCustomKey?: boolean | undefined;
  upstreamServices?: McpConnectorUpstreamService[] | undefined;
  transport: "stdio" | "http" | "sse";
  command: string | null;
  args: string[];
  url: string | null;
  env: Record<string, string>;
  headers: Record<string, string>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface CustomMcpConnectorsFile {
  version: 1;
  connectors: CustomMcpConnectorRecord[];
}

interface OfficialCapabilityDescriptor {
  readonly code: BotvisCapabilityCode;
  readonly name: string;
  readonly domain: McpConnectorDomain;
  readonly domains: ReadonlyArray<McpConnectorDomain>;
  readonly upstreamServices: ReadonlyArray<McpConnectorUpstreamService>;
  readonly customKeyPolicy: McpConnectorCustomKeyPolicy;
  readonly titleEn: string;
  readonly titleZh: string;
  readonly descriptionEn: string;
  readonly descriptionZh: string;
  readonly toolNames: ReadonlyArray<string>;
}

const OFFICIAL_CAPABILITY_DESCRIPTORS: ReadonlyArray<OfficialCapabilityDescriptor> = [
  {
    code: "audio.tts",
    name: "botvis-tts",
    domain: "audio_speech",
    domains: ["audio_speech"],
    upstreamServices: [
      { brand: "minimax", name: "MiniMax", nameZh: "MiniMax" },
      { brand: "openai", name: "OpenAI Speech", nameZh: "OpenAI 协议" },
    ],
    customKeyPolicy: {
      allowCustomKey: true,
      protocol: "openai_compatible",
      protocolLabelEn: "OpenAI / MiniMax Speech Protocol",
      protocolLabelZh: "OpenAI / MiniMax 标准语音协议",
      defaultEndpointPath: "/v1/audio/speech",
      supportedAuthTypes: ["bearer", "header"],
    },
    titleEn: "Text to Speech (AI Voice)",
    titleZh: "文本转语音（AI 配音）",
    descriptionEn:
      "Generate natural narration and voiceovers via official MiniMax / AI audio channels.",
    descriptionZh: "通过官方语音通道一键生成自然流畅的口播与旁白配音。",
    toolNames: ["botvis_text_to_speech"],
  },
  {
    code: "audio.voice_clone",
    name: "botvis-voice-clone",
    domain: "audio_speech",
    domains: ["audio_speech"],
    upstreamServices: [{ brand: "minimax", name: "MiniMax", nameZh: "MiniMax" }],
    customKeyPolicy: {
      allowCustomKey: false,
      protocol: "proprietary",
      protocolLabelEn: "MiniMax Managed Voice Vault",
      protocolLabelZh: "MiniMax 官方托管接口",
      reasonEn:
        "Voice cloning uses Botvis-managed MiniMax voice IDs; custom API keys are not supported.",
      reasonZh: "声音克隆依赖官方托管音色库与专属流程，暂不支持自定义 API Key。",
    },
    titleEn: "Voice Cloning",
    titleZh: "声音克隆（音色复刻）",
    descriptionEn: "Clone a custom voice from a clean vocal sample for reusable narration.",
    descriptionZh: "上传人声样本复刻专属主播音色，供配音任务持续复用。",
    toolNames: ["botvis_voice_clone"],
  },
  {
    code: "audio.asr",
    name: "botvis-asr",
    domain: "audio_speech",
    domains: ["audio_speech"],
    upstreamServices: [{ brand: "openai", name: "OpenAI Whisper", nameZh: "OpenAI 协议" }],
    customKeyPolicy: {
      allowCustomKey: true,
      protocol: "openai_compatible",
      protocolLabelEn: "OpenAI Audio Transcriptions API",
      protocolLabelZh: "OpenAI Whisper 标准协议",
      defaultEndpointPath: "/v1/audio/transcriptions",
      supportedAuthTypes: ["bearer", "header"],
    },
    titleEn: "Speech to Text",
    titleZh: "语音转文字",
    descriptionEn: "Transcribe audio recordings or video voice tracks into clean editable text.",
    descriptionZh: "将口播录音、会议或短视频音轨一键转为可编辑文字稿。",
    toolNames: ["botvis_speech_to_text"],
  },
  {
    code: "audio.vocal_separate",
    name: "botvis-vocal-separate",
    domain: "audio_speech",
    domains: ["audio_speech"],
    upstreamServices: [{ brand: "yinziai", name: "Yinziai", nameZh: "音子 AI" }],
    customKeyPolicy: {
      allowCustomKey: false,
      protocol: "proprietary",
      protocolLabelEn: "Yinziai Exclusive API",
      protocolLabelZh: "音子 AI 专属服务",
      reasonEn:
        "Powered exclusively by Yinziai audio separation pipeline; custom API keys are not supported.",
      reasonZh: "属于音子 AI 专属音频分离能力，非通用标准协议，不支持用户自定义密钥。",
    },
    titleEn: "Vocal Separation",
    titleZh: "音频人声分离",
    descriptionEn: "Separate clean spoken vocals and background accompaniment tracks.",
    descriptionZh: "分离纯净口播人声与背景音乐伴奏音轨。",
    toolNames: ["botvis_vocal_separate"],
  },
  {
    code: "image.generate",
    name: "botvis-image-gen",
    domain: "image_design",
    domains: ["image_design"],
    upstreamServices: [
      { brand: "openai", name: "OpenAI Compatible", nameZh: "OpenAI 协议" },
      { brand: "botvis", name: "Botvis Official", nameZh: "Botvis 官方" },
    ],
    customKeyPolicy: {
      allowCustomKey: true,
      protocol: "openai_compatible",
      protocolLabelEn: "OpenAI Images Standard API",
      protocolLabelZh: "OpenAI 生图标准协议",
      defaultEndpointPath: "/v1/images/generations",
      supportedAuthTypes: ["bearer", "header"],
    },
    titleEn: "Image Generation",
    titleZh: "图片生成",
    descriptionEn: "Create product hero shots, marketing posters, and editorial visuals.",
    descriptionZh: "生成商品主图、场景图、营销海报与多风格视觉素材。",
    toolNames: ["botvis_generate_image"],
  },
  {
    code: "video.generate",
    name: "botvis-video-gen",
    domain: "video_media",
    domains: ["video_media"],
    upstreamServices: [
      { brand: "openai", name: "OpenAI Compatible", nameZh: "OpenAI 协议" },
      { brand: "botvis", name: "Botvis Official", nameZh: "Botvis 官方" },
    ],
    customKeyPolicy: {
      allowCustomKey: true,
      protocol: "openai_compatible",
      protocolLabelEn: "OpenAI Videos Standard API",
      protocolLabelZh: "OpenAI 视频标准协议",
      defaultEndpointPath: "/v1/videos/generations",
      supportedAuthTypes: ["bearer", "header"],
    },
    titleEn: "Video Generation",
    titleZh: "视频生成",
    descriptionEn: "Generate text-to-video and image-to-video short promotional clips.",
    descriptionZh: "文生视频与图生短视频素材生成。",
    toolNames: ["botvis_generate_video"],
  },
  {
    code: "video.parse",
    name: "botvis-video-parse",
    domain: "video_media",
    domains: ["video_media", "social_content"],
    upstreamServices: [
      { brand: "douyin", name: "Douyin", nameZh: "抖音" },
      { brand: "youtube", name: "YouTube", nameZh: "YouTube" },
    ],
    customKeyPolicy: {
      allowCustomKey: false,
      protocol: "proprietary",
      protocolLabelEn: "Botvis Managed Video Parser",
      protocolLabelZh: "官方专属视频解析",
      reasonEn: "Managed multi-platform video parser; custom API keys are not supported.",
      reasonZh: "由官方专属多平台视频解析服务提供，不支持用户自定义密钥。",
    },
    titleEn: "Video Parse (Douyin / YouTube)",
    titleZh: "抖音 / YouTube 视频解析",
    descriptionEn: "Extract video metadata, watermark-free media URLs, and spoken transcripts.",
    descriptionZh: "解析爆款视频元数据、无水印地址与口播文案。",
    toolNames: ["botvis_parse_video"],
  },
  {
    code: "ecommerce.white_background",
    name: "botvis-ecommerce-whitebg",
    domain: "image_design",
    domains: ["image_design"],
    upstreamServices: [{ brand: "yinziai", name: "Yinziai", nameZh: "音子 AI" }],
    customKeyPolicy: {
      allowCustomKey: false,
      protocol: "proprietary",
      protocolLabelEn: "Yinziai Exclusive Vision",
      protocolLabelZh: "音子 AI 专属服务",
      reasonEn: "Powered by Yinziai e-commerce cutout pipeline; custom API keys are not supported.",
      reasonZh: "属于音子 AI 专属电商白底图能力，非通用标准协议，不支持自定义密钥。",
    },
    titleEn: "E-Commerce White Background",
    titleZh: "电商白底图生成",
    descriptionEn: "Clean studio white-background cutouts for product listings.",
    descriptionZh: "商品一键抠图与棚拍白底主图生成。",
    toolNames: ["ecommerce.white_background"],
  },
  {
    code: "ecommerce.pose_change",
    name: "botvis-ecommerce-pose",
    domain: "image_design",
    domains: ["image_design"],
    upstreamServices: [{ brand: "yinziai", name: "Yinziai", nameZh: "音子 AI" }],
    customKeyPolicy: {
      allowCustomKey: false,
      protocol: "proprietary",
      protocolLabelEn: "Yinziai Exclusive Vision",
      protocolLabelZh: "音子 AI 专属服务",
      reasonEn:
        "Powered by Yinziai apparel pose-change pipeline; custom API keys are not supported.",
      reasonZh: "属于音子 AI 专属模特换姿能力，非通用标准协议，不支持自定义密钥。",
    },
    titleEn: "E-Commerce Model Pose Change",
    titleZh: "电商模特换姿",
    descriptionEn: "Swap apparel model poses while preserving garment details.",
    descriptionZh: "保持服装与商品细节一致的模特多姿势生成。",
    toolNames: ["ecommerce.pose_change"],
  },
];

export function getOfficialCapabilityCustomKeyPolicy(
  capability: BotvisCapabilityCode,
): McpConnectorCustomKeyPolicy {
  if (capability === "audio.sfx") {
    return {
      allowCustomKey: false,
      protocol: "proprietary",
      protocolLabelEn: "Local Official ChatGPT Codex CLI (Zero-Config)",
      protocolLabelZh: "本机官方 ChatGPT Codex 账号（零配置 · 0 积分）",
      reasonEn:
        "Runs via your local official non-relay ChatGPT Codex accounts with zero API key or credit cost.",
      reasonZh:
        "自动复用本机已登录的官方非中转 ChatGPT Codex 账号，无需配置 API Key 且不消耗官方积分。",
    };
  }
  const desc = OFFICIAL_CAPABILITY_DESCRIPTORS.find((d) => d.code === capability);
  if (desc) return desc.customKeyPolicy;
  return {
    allowCustomKey: true,
    protocol: "openai_compatible",
    protocolLabelEn: "OpenAI Standard API",
    protocolLabelZh: "OpenAI 标准协议",
    defaultEndpointPath: "/v1/chat/completions",
    supportedAuthTypes: ["bearer", "header"],
  };
}

const UPSTREAM_BRAND_DETECTORS: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly service: McpConnectorUpstreamService;
}> = [
  {
    pattern: /(?:^|[\W_])yinziai(?:$|[\W_])|音子/i,
    service: { brand: "yinziai", name: "Yinziai", nameZh: "音子 AI" },
  },
  {
    pattern: /(?:^|[\W_])minimax(?:$|[\W_])/i,
    service: { brand: "minimax", name: "MiniMax", nameZh: "MiniMax" },
  },
  {
    pattern: /(?:^|[\W_])openai(?:$|[\W_])|gpt-image|whisper/i,
    service: { brand: "openai", name: "OpenAI", nameZh: "OpenAI" },
  },
  {
    pattern: /(?:^|[\W_])(?:claude|anthropic)(?:$|[\W_])/i,
    service: { brand: "anthropic", name: "Anthropic", nameZh: "Anthropic" },
  },
  {
    pattern: /(?:^|[\W_])gemini(?:$|[\W_])|googleapis/i,
    service: { brand: "google", name: "Google Gemini", nameZh: "Google Gemini" },
  },
  {
    pattern: /(?:^|[\W_])(?:feishu|lark)(?:$|[\W_])|飞书/i,
    service: { brand: "feishu", name: "Feishu", nameZh: "飞书" },
  },
  {
    pattern: /(?:^|[\W_])tikhub(?:$|[\W_])/i,
    service: { brand: "tikhub", name: "TikHub", nameZh: "TikHub" },
  },
  {
    pattern: /(?:^|[\W_])tiktok(?:$|[\W_])/i,
    service: { brand: "tiktok", name: "TikTok", nameZh: "TikTok" },
  },
  {
    pattern: /(?:^|[\W_])douyin(?:$|[\W_])|抖音/i,
    service: { brand: "douyin", name: "Douyin", nameZh: "抖音" },
  },
  {
    pattern: /(?:^|[\W_])(?:xiaohongshu|xhs)(?:$|[\W_])|小红书/i,
    service: { brand: "xiaohongshu", name: "Xiaohongshu", nameZh: "小红书" },
  },
  {
    pattern: /(?:^|[\W_])youtube(?:$|[\W_])/i,
    service: { brand: "youtube", name: "YouTube", nameZh: "YouTube" },
  },
  {
    pattern: /(?:^|[\W_])instagram(?:$|[\W_])/i,
    service: { brand: "instagram", name: "Instagram", nameZh: "Instagram" },
  },
  {
    pattern: /(?:^|[\W_])plausible(?:$|[\W_])/i,
    service: { brand: "plausible", name: "Plausible", nameZh: "Plausible" },
  },
  {
    pattern: /(?:^|[\W_])cloudflare(?:$|[\W_])|(?:^|[-_.])cf[-_]/i,
    service: { brand: "cloudflare", name: "Cloudflare", nameZh: "Cloudflare" },
  },
  {
    pattern: /(?:^|[\W_])github(?:$|[\W_])/i,
    service: { brand: "github", name: "GitHub", nameZh: "GitHub" },
  },
  {
    pattern: /(?:^|[\W_])cnb(?:$|[\W_])|cnb\.cool/i,
    service: { brand: "cnb", name: "CNB", nameZh: "CNB 云原生" },
  },
  {
    pattern: /(?:^|[\W_])jianying(?:$|[\W_])|剪映/i,
    service: { brand: "jianying", name: "Jianying", nameZh: "剪映" },
  },
  {
    pattern: /(?:^|[\W_])imgto(?:$|[\W_])|imgto\.link/i,
    service: { brand: "imgto", name: "ImgTo.link", nameZh: "ImgTo.link" },
  },
  {
    pattern: /(?:^|[\W_])(?:playwright|playwriter)(?:$|[\W_])|chrome-mcp/i,
    service: { brand: "playwright", name: "Playwright", nameZh: "Playwright" },
  },
  {
    pattern: /(?:^|[\W_])notion(?:$|[\W_])/i,
    service: { brand: "notion", name: "Notion", nameZh: "Notion" },
  },
];

export function detectUpstreamServices(input: {
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly endpointOrCommand?: string | null | undefined;
  readonly toolNames?: ReadonlyArray<string> | undefined;
  readonly explicitServices?: ReadonlyArray<McpConnectorUpstreamService> | undefined;
}): McpConnectorUpstreamService[] {
  if (input.explicitServices && input.explicitServices.length > 0) {
    return [...input.explicitServices];
  }
  const haystack = [
    input.name,
    input.description ?? "",
    input.endpointOrCommand ?? "",
    ...(input.toolNames ?? []).slice(0, 12),
  ].join(" ");
  const detected: McpConnectorUpstreamService[] = [];
  const seen = new Set<string>();
  for (const rule of UPSTREAM_BRAND_DETECTORS) {
    if (rule.pattern.test(haystack) && !seen.has(rule.service.brand)) {
      seen.add(rule.service.brand);
      detected.push(rule.service);
    }
  }
  return detected;
}

const VALID_DOMAIN_SET = new Set<string>(MCP_CONNECTOR_DOMAINS);

const DOMAIN_CLASSIFICATION_RULES: ReadonlyArray<{
  readonly domain: McpConnectorDomain;
  readonly namePattern: RegExp;
  readonly contentPattern: RegExp;
}> = [
  {
    domain: "audio_speech",
    namePattern:
      /(?:^|[-_.])(tts|asr|stt|sfx|sound|audiogen|ambience|soundtrack|voice|speech|audio|vocal|whisper|elevenlabs|kokoro|fish[-_]?audio|minimax)(?:$|[-_.])|声音|语音|配音|人声|音效|环境音|配乐/i,
    contentPattern:
      /\b(text_to_speech|speech_to_text|voice_clone|vocal_separate|generate_sound|audiogen|sfx|tts|whisper|elevenlabs|transcribe|audio_generation)\b/i,
  },
  {
    domain: "image_design",
    namePattern:
      /(?:^|[-_.])(img|image|imgto|photo|design|figma|pencil|forma|flux|midjourney|dalle|canvas|poster|whitebg|pose)(?:$|[-_.])|图片|生图|设计|白底|换姿|图床/i,
    contentPattern:
      /\b(generate_image|upload_image|download_image|image_generation|white_background|pose_change|figma|svg|canvas|screenshot_design)\b/i,
  },
  {
    domain: "video_media",
    namePattern:
      /(?:^|[-_.])(video|jianying|capcut|ffmpeg|sora|kling|seedance|movie|clip|reel|youtube)(?:$|[-_.])|视频|剪映|剪辑/i,
    contentPattern:
      /\b(generate_video|parse_video|edit_flow_video|extend_flow_video|video_streams|video_captions|jianying|ffmpeg)\b/i,
  },
  {
    domain: "social_content",
    namePattern:
      /(?:^|[-_.])(tikhub|tiktok|xiaohongshu|xhs|douyin|instagram|twitter|wechat|pah|asset[-_]?hub|social|blogger|wecom)(?:$|[-_.])|小红书|抖音|社媒|资产库|数据中心|内容包/i,
    contentPattern:
      /\b(xiaohongshu|tiktok|instagram|douyin|hashtag|content_package|publish_platform|social_account|botvis_asset_hub)\b/i,
  },
  {
    domain: "docs_collab",
    namePattern:
      /(?:^|[-_.])(feishu|lark|notion|bitable|docx|gdoc|gdrive|confluence|obsidian|sheet|wiki|mail|email|calendar|slack|linear|jira)(?:$|[-_.])|飞书|文档|表格|邮件|知识库/i,
    contentPattern:
      /\b(feishu|bitable|cloud_doc|notion|google_drive|spreadsheet|send_email|create_document|lark)\b/i,
  },
  {
    domain: "data_analytics",
    namePattern:
      /(?:^|[-_.])(plausible|analytics|seo|gsc|search|tavily|exa|brave|crawl|firecrawl|dataforseo|keyword|metric|stats|traffic|webcafe|gefei)(?:$|[-_.])|数据|统计|关键词|搜索/i,
    contentPattern:
      /\b(get_site_stats|get_search_performance|audit_onpage_seo|get_gsc_stats|web_search|keyword_stat|funnel|revenue)\b/i,
  },
  {
    domain: "dev_infra",
    namePattern:
      /(?:^|[-_.])(cnb|github|gitlab|git|cf|cloudflare|ssh|sql|postgres|mysql|redis|docker|k8s|deploy|htmlurl|playwright|playwriter|chrome|browser|computer|node_repl|repl|fs|filesystem|shell|terminal|code|youidian|goanyapi|rube|openbot)(?:$|[-_.])|代码|部署|浏览器|运维|数据库|电脑操作/i,
    contentPattern:
      /\b(pull_request|ssh_exec|browser_|computer_click|publish_page|cloudflare|execute_sql|repository|filesystem|orders_list|apps_list)\b/i,
  },
  {
    domain: "ai_platform",
    namePattern:
      /(?:^|[-_.])(botvis[-_]?core|t3[-_]?code|gemini|openai|anthropic|claude|codex|llm|model|memory|vault|mcp[-_]?docs|zai)(?:$|[-_.])|编排|记忆|密钥|模型/i,
    contentPattern:
      /\b(botvis_swarm|botvis_read_memory|botvis_save_secret|gemini_search_docs|delegate_task|orchestrator)\b/i,
  },
];

/**
 * Classifies an MCP server into its primary capability domain and secondary matching domains
 * so UI filters and Bot replacement pickers can prevent cross-domain mis-selection.
 */
export function classifyMcpConnectorDomain(input: {
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly endpointOrCommand?: string | null | undefined;
  readonly toolNames?: ReadonlyArray<string> | undefined;
  readonly capabilityCode?: string | null | undefined;
  readonly explicitDomain?: McpConnectorDomain | null | undefined;
}): { readonly domain: McpConnectorDomain; readonly domains: McpConnectorDomain[] } {
  if (input.explicitDomain && VALID_DOMAIN_SET.has(input.explicitDomain)) {
    return { domain: input.explicitDomain, domains: [input.explicitDomain] };
  }

  if (input.capabilityCode) {
    if (input.capabilityCode === "audio.sfx") {
      return { domain: "audio_speech", domains: ["audio_speech"] };
    }
    const official = OFFICIAL_CAPABILITY_DESCRIPTORS.find((d) => d.code === input.capabilityCode);
    if (official) {
      return { domain: official.domain, domains: [...official.domains] };
    }
    if (input.capabilityCode === "model.standard") {
      return { domain: "ai_platform", domains: ["ai_platform"] };
    }
  }

  const nameText = input.name.trim();
  const contentText = [
    input.name,
    input.description ?? "",
    input.endpointOrCommand ?? "",
    ...(input.toolNames ?? []).slice(0, 40),
  ].join(" ");

  const scored: Array<{ domain: McpConnectorDomain; score: number }> = [];
  for (const rule of DOMAIN_CLASSIFICATION_RULES) {
    let score = 0;
    if (rule.namePattern.test(nameText)) score += 3;
    if (rule.contentPattern.test(contentText)) score += 2;
    if (score > 0) {
      scored.push({ domain: rule.domain, score });
    }
  }

  if (scored.length === 0) {
    return { domain: "other", domains: ["other"] };
  }

  scored.sort((a, b) => b.score - a.score);
  const domains = scored.map((entry) => entry.domain);
  return { domain: domains[0]!, domains };
}

/**
 * Infers the expected capability domain for a Bot Pack capability slot so compatible MCPs
 * can be recommended first and mismatched MCPs flagged before binding.
 */
export function inferSlotExpectedDomain(
  slot: Pick<
    BotPackCapabilitySlotSpec,
    | "slotKey"
    | "category"
    | "label"
    | "description"
    | "preferredCapabilityCode"
    | "expectedDomain"
    | "toolNames"
  >,
): McpConnectorDomain {
  if (slot.expectedDomain && VALID_DOMAIN_SET.has(slot.expectedDomain)) {
    return slot.expectedDomain;
  }
  const key =
    `${slot.preferredCapabilityCode ?? ""} ${slot.slotKey} ${slot.category}`.toLowerCase();
  if (/\b(audio|tts|asr|stt|sfx|sound|audiogen|voice|vocal|speech)\b/.test(key)) {
    return "audio_speech";
  }
  if (/\b(image|img|white_background|pose_change|design|poster|photo)\b/.test(key)) {
    return "image_design";
  }
  if (/\b(video|media_tool|clip|jianying|subtitle)\b/.test(key)) return "video_media";
  if (/\b(social|asset_hub|asset|tikhub|douyin|xiaohongshu|xhs|tiktok|instagram|pah)\b/.test(key)) {
    return "social_content";
  }
  if (/\b(docs|doc|feishu|lark|notion|bitable|sheet|mail|email)\b/.test(key)) {
    return "docs_collab";
  }
  if (/\b(analytics|seo|search|plausible|gsc|keyword|data)\b/.test(key)) {
    return "data_analytics";
  }
  if (/\b(ssh|ops|git|code|browser|dev|infra|deploy|db|database)\b/.test(key)) {
    return "dev_infra";
  }
  if (/\b(model|llm|memory|vault|orchestr|platform)\b/.test(key)) {
    return "ai_platform";
  }

  return classifyMcpConnectorDomain({
    name: slot.slotKey,
    description: `${slot.label} ${slot.description ?? ""}`,
    toolNames: slot.toolNames,
    capabilityCode:
      typeof slot.preferredCapabilityCode === "string" ? slot.preferredCapabilityCode : null,
  }).domain;
}

export function evaluateConnectorCompatibility(
  slot: Pick<
    BotPackCapabilitySlotSpec,
    | "slotKey"
    | "category"
    | "label"
    | "description"
    | "preferredCapabilityCode"
    | "expectedDomain"
    | "recommendedMcpName"
    | "toolNames"
  >,
  connector: Pick<
    McpConnectorItem,
    "id" | "name" | "capabilityCode" | "domain" | "domains" | "toolNames"
  >,
): McpConnectorCompatibility {
  const prefCap = (slot.preferredCapabilityCode ?? slot.slotKey).trim().toLowerCase();
  const recName = slot.recommendedMcpName?.trim().toLowerCase();
  const connName = connector.name.trim().toLowerCase();
  const slotLeaf = slot.slotKey.split(/[.:/]/u).pop()?.trim().toLowerCase() ?? "";
  const isMcpSlot = slot.slotKey.toLowerCase().startsWith("mcp.");

  if (
    (connector.capabilityCode && connector.capabilityCode.toLowerCase() === prefCap) ||
    (recName && connName === recName) ||
    connName === slot.slotKey.toLowerCase() ||
    (isMcpSlot && slotLeaf.length >= 3 && connName === slotLeaf)
  ) {
    return "exact";
  }

  if (slot.toolNames && slot.toolNames.length > 0) {
    const connTools = new Set(connector.toolNames.map((t) => t.toLowerCase()));
    if (slot.toolNames.some((t) => connTools.has(t.toLowerCase()))) {
      return "exact";
    }
  }

  const expectedDomain = inferSlotExpectedDomain(slot);
  if (
    expectedDomain === "other" ||
    connector.domain === expectedDomain ||
    connector.domains.includes(expectedDomain)
  ) {
    return "same_domain";
  }

  return "cross_domain";
}

const CLIENT_LABELS: Readonly<Record<McpConnectorSourceClient, string>> = {
  botvis_official: "Botvis Official",
  botvis_managed_system: "Botvis App",
  botvis_custom: "Botvis Custom",
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  gemini: "Gemini CLI",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  kiro: "Kiro",
};

const SENSITIVE_PARAM_RE = /(token|key|secret|auth|pass|pwd|sig|signature|credential|bearer)/i;
const SENSITIVE_FLAG_RE = /^--?(token|api[-_]?key|secret|password|pass|auth|bearer|key)$/i;

export function sanitizeEndpointUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username) parsed.username = "***";
    if (parsed.password) parsed.password = "***";
    for (const [k] of parsed.searchParams.entries()) {
      if (SENSITIVE_PARAM_RE.test(k)) {
        parsed.searchParams.set(k, "***");
      }
    }
    return parsed.toString();
  } catch {
    return trimmed.replace(/([?&][^=&]*(?:token|key|secret|auth|pass)[^=&]*=)[^&]*/gi, "$1***");
  }
}

export function sanitizeCommandLine(
  command: string | null | undefined,
  args?: ReadonlyArray<string> | null,
): string | null {
  const cmd = command?.trim();
  if (!cmd) return null;
  if (!args || args.length === 0) return cmd;
  const safeArgs: string[] = [];
  let maskNext = false;
  for (const arg of args) {
    if (maskNext) {
      safeArgs.push("***");
      maskNext = false;
      continue;
    }
    if (SENSITIVE_FLAG_RE.test(arg)) {
      safeArgs.push(arg);
      maskNext = true;
      continue;
    }
    const eqIdx = arg.indexOf("=");
    if (eqIdx > 0 && SENSITIVE_PARAM_RE.test(arg.slice(0, eqIdx))) {
      safeArgs.push(`${arg.slice(0, eqIdx)}=***`);
      continue;
    }
    if (/^https?:\/\//i.test(arg)) {
      safeArgs.push(sanitizeEndpointUrl(arg) ?? arg);
      continue;
    }
    safeArgs.push(arg);
  }
  return `${cmd} ${safeArgs.join(" ")}`.trim();
}

/**
 * Strips // and /* *\/ comments plus trailing commas outside JSON string literals
 * so JSONC files (Cursor, OpenCode, VS Code style) parse reliably with JSON.parse.
 */
export function stripJsonCommentsAndTrailingCommas(raw: string): string {
  let out = "";
  let i = 0;
  let inString = false;
  let escaped = false;
  while (i < raw.length) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }

  // Remove trailing commas before } or ] outside strings
  let cleaned = "";
  inString = false;
  escaped = false;
  for (let idx = 0; idx < out.length; idx += 1) {
    const ch = out[idx]!;
    if (inString) {
      cleaned += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let look = idx + 1;
      while (look < out.length && /\s/.test(out[look]!)) look += 1;
      if (out[look] === "}" || out[look] === "]") {
        continue;
      }
    }
    cleaned += ch;
  }
  return cleaned;
}

function readJsoncObject(filePath: string): Record<string, unknown> | null {
  try {
    if (!NodeFS.existsSync(filePath)) return null;
    const raw = NodeFS.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(stripJsonCommentsAndTrailingCommas(raw)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export interface ParsedExternalMcpServer {
  name: string;
  transport: McpConnectorTransport;
  endpointOrCommand: string | null;
  enabled: boolean;
  envKeys: string[];
  headerKeys: string[];
  toolNames: string[];
}

function parseTomlKeySegments(header: string): string[] {
  const segments: string[] = [];
  let i = 0;
  while (i < header.length) {
    while (i < header.length && (header[i] === " " || header[i] === "\t" || header[i] === ".")) {
      i += 1;
    }
    if (i >= header.length) break;
    const ch = header[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let buf = "";
      while (i < header.length && header[i] !== quote) {
        if (quote === '"' && header[i] === "\\" && i + 1 < header.length) {
          buf += header[i + 1]!;
          i += 2;
        } else {
          buf += header[i]!;
          i += 1;
        }
      }
      i += 1;
      segments.push(buf);
    } else {
      let buf = "";
      while (i < header.length && header[i] !== "." && header[i] !== " " && header[i] !== "\t") {
        buf += header[i]!;
        i += 1;
      }
      if (buf) segments.push(buf);
    }
  }
  return segments;
}

function stripTomlInlineComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlStringValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return null;
}

function parseTomlStringArray(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return [];
  const inner = trimmed.slice(1, -1);
  const items: string[] = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /[\s,]/.test(inner[i]!)) i += 1;
    if (i >= inner.length) break;
    const ch = inner[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let end = i + 1;
      while (end < inner.length && inner[end] !== quote) {
        if (quote === '"' && inner[end] === "\\") end += 2;
        else end += 1;
      }
      const parsed = parseTomlStringValue(inner.slice(i, end + 1));
      if (parsed !== null) items.push(parsed);
      i = end + 1;
    } else {
      let end = i;
      while (end < inner.length && inner[end] !== ",") end += 1;
      const token = inner.slice(i, end).trim();
      if (token) items.push(token);
      i = end + 1;
    }
  }
  return items;
}

function parseTomlInlineTableKeys(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return [];
  const inner = trimmed.slice(1, -1);
  const keys: string[] = [];
  const matches = inner.matchAll(/(?:^|,)\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*=/g);
  for (const m of matches) {
    const key = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (key) keys.push(key);
  }
  return keys;
}

/**
 * Lightweight zero-dependency TOML extractor specifically for Codex `[mcp_servers.*]` tables.
 * Extracts server definitions, transport, command/args/url, enabled flag, env/header key names
 * (never values), and explicitly referenced tool names.
 */
export function parseCodexMcpServersFromToml(raw: string): ParsedExternalMcpServer[] {
  interface MutableCodexServer {
    name: string;
    command: string | null;
    args: string[];
    url: string | null;
    transportHint: string | null;
    enabled: boolean;
    envKeys: Set<string>;
    headerKeys: Set<string>;
    toolNames: Set<string>;
  }

  const map = new Map<string, MutableCodexServer>();
  const ensureServer = (name: string): MutableCodexServer => {
    let entry = map.get(name);
    if (!entry) {
      entry = {
        name,
        command: null,
        args: [],
        url: null,
        transportHint: null,
        enabled: true,
        envKeys: new Set(),
        headerKeys: new Set(),
        toolNames: new Set(),
      };
      map.set(name, entry);
    }
    return entry;
  };

  let currentSection: string[] = [];
  const lines = raw.split(/\r?\n/u);
  let i = 0;
  while (i < lines.length) {
    const stripped = stripTomlInlineComment(lines[i]!).trim();
    i += 1;
    if (!stripped) continue;

    if (stripped.startsWith("[") && stripped.endsWith("]") && !stripped.startsWith("[[")) {
      const inner = stripped.slice(1, -1).trim();
      currentSection = parseTomlKeySegments(inner);
      if (currentSection[0] === "mcp_servers" && currentSection[1]) {
        const srv = ensureServer(currentSection[1]);
        if (currentSection[2] === "tools" && currentSection[3]) {
          srv.toolNames.add(currentSection[3]);
        }
      }
      continue;
    }

    if (currentSection[0] !== "mcp_servers" || !currentSection[1]) {
      continue;
    }

    const eqIdx = stripped.indexOf("=");
    if (eqIdx <= 0) continue;
    const rawKey = stripped.slice(0, eqIdx).trim();
    let rawVal = stripped.slice(eqIdx + 1).trim();

    // Handle multi-line array values (e.g. args = [\n  "foo",\n])
    if (rawVal.startsWith("[") && !rawVal.endsWith("]")) {
      while (i < lines.length && !rawVal.trimEnd().endsWith("]")) {
        rawVal += ` ${stripTomlInlineComment(lines[i]!).trim()}`;
        i += 1;
      }
    }

    const keyParts = parseTomlKeySegments(rawKey);
    const key = keyParts[0] ?? rawKey;
    const srv = ensureServer(currentSection[1]);
    const subSection = currentSection[2];

    if (!subSection) {
      if (key === "command") {
        srv.command = parseTomlStringValue(rawVal);
      } else if (key === "args") {
        srv.args = parseTomlStringArray(rawVal);
      } else if (key === "url" || key === "http_url") {
        srv.url = parseTomlStringValue(rawVal);
      } else if (key === "type" || key === "transport") {
        srv.transportHint = parseTomlStringValue(rawVal);
      } else if (key === "enabled") {
        srv.enabled = rawVal.toLowerCase() !== "false";
      } else if (key === "disabled") {
        srv.enabled = rawVal.toLowerCase() !== "true";
      } else if (key === "bearer_token_env_var") {
        const envVar = parseTomlStringValue(rawVal);
        if (envVar) srv.envKeys.add(envVar);
      } else if (key === "env") {
        for (const k of parseTomlInlineTableKeys(rawVal)) srv.envKeys.add(k);
      } else if (key === "http_headers" || key === "env_http_headers" || key === "headers") {
        for (const k of parseTomlInlineTableKeys(rawVal)) srv.headerKeys.add(k);
      } else if (key === "enabled_tools") {
        for (const t of parseTomlStringArray(rawVal)) srv.toolNames.add(t);
      }
    } else if (subSection === "env") {
      if (key) srv.envKeys.add(key);
    } else if (
      subSection === "http_headers" ||
      subSection === "env_http_headers" ||
      subSection === "headers"
    ) {
      if (key) srv.headerKeys.add(key);
    }
  }

  return [...map.values()].map((srv) => {
    const transport: McpConnectorTransport = srv.url
      ? srv.transportHint?.toLowerCase() === "sse"
        ? "sse"
        : srv.transportHint?.toLowerCase() === "streamable_http" ||
            srv.transportHint?.toLowerCase() === "streamable-http"
          ? "streamable_http"
          : "http"
      : "stdio";
    const endpointOrCommand = srv.url
      ? sanitizeEndpointUrl(srv.url)
      : sanitizeCommandLine(srv.command, srv.args);
    return {
      name: srv.name,
      transport,
      endpointOrCommand,
      enabled: srv.enabled,
      envKeys: [...srv.envKeys].toSorted(),
      headerKeys: [...srv.headerKeys].toSorted(),
      toolNames: [...srv.toolNames].toSorted(),
    };
  });
}

function parseGenericMcpServerEntry(
  name: string,
  rawEntry: unknown,
): ParsedExternalMcpServer | null {
  if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) return null;
  const rec = rawEntry as Record<string, unknown>;

  const rawUrl =
    typeof rec.url === "string"
      ? rec.url
      : typeof rec.httpUrl === "string"
        ? rec.httpUrl
        : typeof rec.serverUrl === "string"
          ? rec.serverUrl
          : null;

  let command: string | null = null;
  let args: string[] = [];
  if (typeof rec.command === "string") {
    command = rec.command;
    if (Array.isArray(rec.args)) {
      args = rec.args.filter((item): item is string => typeof item === "string");
    }
  } else if (Array.isArray(rec.command) && rec.command.length > 0) {
    // OpenCode format: command: ["npx", "-y", "..."]
    const strCmd = rec.command.filter((item): item is string => typeof item === "string");
    command = strCmd[0] ?? null;
    args = strCmd.slice(1);
  }

  const typeHint = typeof rec.type === "string" ? rec.type.trim().toLowerCase() : "";
  const transport: McpConnectorTransport = rawUrl
    ? typeHint === "sse"
      ? "sse"
      : typeHint === "streamable-http" || typeHint === "streamable_http"
        ? "streamable_http"
        : "http"
    : command
      ? "stdio"
      : typeHint === "sse"
        ? "sse"
        : typeHint === "remote" || typeHint === "http"
          ? "http"
          : "stdio";

  const enabled =
    typeof rec.disabled === "boolean"
      ? !rec.disabled
      : typeof rec.enabled === "boolean"
        ? rec.enabled
        : true;

  const envObj =
    rec.env && typeof rec.env === "object" && !Array.isArray(rec.env)
      ? (rec.env as Record<string, unknown>)
      : rec.environment && typeof rec.environment === "object" && !Array.isArray(rec.environment)
        ? (rec.environment as Record<string, unknown>)
        : null;
  const headersObj =
    rec.headers && typeof rec.headers === "object" && !Array.isArray(rec.headers)
      ? (rec.headers as Record<string, unknown>)
      : null;

  const toolNames = Array.isArray(rec.enabledTools)
    ? rec.enabledTools.filter((item): item is string => typeof item === "string")
    : [];

  const endpointOrCommand = rawUrl
    ? sanitizeEndpointUrl(rawUrl)
    : sanitizeCommandLine(command, args);

  return {
    name,
    transport,
    endpointOrCommand,
    enabled,
    envKeys: envObj ? Object.keys(envObj).toSorted() : [],
    headerKeys: headersObj ? Object.keys(headersObj).toSorted() : [],
    toolNames: [...new Set(toolNames)].toSorted(),
  };
}

function readCachedAntigravityTools(homeDir: string): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const dirs = [
    NodePath.join(homeDir, ".gemini", "antigravity", "mcp"),
    NodePath.join(homeDir, ".gemini", "antigravity-acp", "mcp"),
  ];
  for (const baseDir of dirs) {
    try {
      if (!NodeFS.existsSync(baseDir)) continue;
      for (const entry of NodeFS.readdirSync(baseDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const serverDir = NodePath.join(baseDir, entry.name);
        const tools = NodeFS.readdirSync(serverDir)
          .filter((file) => file.endsWith(".json"))
          .map((file) => file.slice(0, -".json".length))
          .toSorted();
        if (tools.length > 0) {
          const existing = result.get(entry.name) ?? [];
          result.set(entry.name, [...new Set([...existing, ...tools])].toSorted());
        }
      }
    } catch {
      // Ignore unreadable directories
    }
  }
  return result;
}

export function discoverCodexPluginMcpFiles(codexHome: string): string[] {
  const cacheRoot = NodePath.join(codexHome, "plugins", "cache");
  if (!NodeFS.existsSync(cacheRoot)) return [];
  const results: string[] = [];
  const listDirs = (dir: string): string[] => {
    try {
      return NodeFS.readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map((entry) => NodePath.join(dir, entry.name));
    } catch {
      return [];
    }
  };
  for (const marketplaceDir of listDirs(cacheRoot)) {
    for (const pluginDir of listDirs(marketplaceDir)) {
      for (const versionDir of listDirs(pluginDir)) {
        const mcpPath = NodePath.join(versionDir, ".mcp.json");
        if (NodeFS.existsSync(mcpPath)) {
          results.push(NodePath.resolve(mcpPath));
        }
      }
    }
  }
  return results.toSorted();
}

export interface StashedLocalMcpEntry {
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly configPath: string;
  readonly projectPath: string | null;
  readonly transport: McpConnectorTransport;
  readonly endpointOrCommand: string | null;
  readonly envKeys: string[];
  readonly headerKeys: string[];
  readonly toolNames: string[];
}

export interface DiscoverLocalMcpOptions {
  readonly homeDir?: string | undefined;
  readonly projectRoots?: ReadonlyArray<string> | undefined;
  readonly extraClaudeConfigDirs?: ReadonlyArray<string> | undefined;
  readonly extraCodexHomes?: ReadonlyArray<string> | undefined;
  readonly stashedEntries?: ReadonlyArray<StashedLocalMcpEntry> | undefined;
  readonly sandboxDataDir?: string | undefined;
  readonly isSandbox?: boolean | undefined;
  readonly inheritHostMcp?: boolean | undefined;
  readonly hostDataDir?: string | null | undefined;
}

export interface DiscoveredExternalMcpResult {
  readonly items: McpConnectorItem[];
  readonly scannedSources: number;
}

export function discoverLocalMcpServers(
  options: DiscoverLocalMcpOptions = {},
): DiscoveredExternalMcpResult {
  const sandboxEnv = getSandboxMcpEnv();
  const isSandbox = options.isSandbox ?? sandboxEnv.isSandbox;
  const inheritHostMcp = options.inheritHostMcp ?? sandboxEnv.inheritHostMcp;
  const hostDataDir =
    options.hostDataDir !== undefined ? options.hostDataDir : sandboxEnv.hostDataDir;
  const sandboxDataDir = options.sandboxDataDir ? NodePath.resolve(options.sandboxDataDir) : null;
  const overlay = isSandbox && sandboxDataDir ? readSandboxMcpOverlay(sandboxDataDir) : null;
  const skipHostConfigs = isSandbox && !inheritHostMcp;

  const homeDir = options.homeDir ?? NodeOS.homedir();
  const detectedAt = new Date().toISOString();
  const cachedToolsByServer = skipHostConfigs
    ? new Map<string, string[]>()
    : readCachedAntigravityTools(homeDir);

  interface AggregatedExternal {
    name: string;
    transport: McpConnectorTransport;
    endpointOrCommand: string | null;
    envKeys: Set<string>;
    headerKeys: Set<string>;
    toolNames: Set<string>;
    sources: SandboxAwareMcpSourceRef[];
  }

  const aggregated = new Map<string, AggregatedExternal>();
  const seenFiles = new Set<string>();
  let scannedSources = 0;

  const applySandboxSourceMetadata = (
    source: SandboxAwareMcpSourceRef,
  ): SandboxAwareMcpSourceRef => {
    if (!isSandbox || !source.configPath || !sandboxDataDir) return source;
    if (isPathInsideDir(source.configPath, sandboxDataDir)) return source;
    return {
      ...source,
      sourceOrigin: "inherited_host_readonly",
      readOnlyHost: true,
    };
  };

  const recordServer = (
    parsed: ParsedExternalMcpServer,
    rawSource: McpConnectorSourceRef,
  ): void => {
    const key = parsed.name.trim();
    if (!key) return;
    let source: SandboxAwareMcpSourceRef = applySandboxSourceMetadata(rawSource);
    if (
      overlay &&
      source.configPath &&
      sandboxDataDir &&
      !isPathInsideDir(source.configPath, sandboxDataDir)
    ) {
      const ovKey = sandboxMcpOverlayKey({
        serverName: key,
        client: source.client,
        configPath: source.configPath,
        projectPath: source.projectPath,
      });
      if (Object.hasOwn(overlay.disabledKeys, ovKey)) {
        source = {
          ...source,
          enabled: !overlay.disabledKeys[ovKey],
        };
      }
    }
    let agg = aggregated.get(key);
    if (!agg) {
      agg = {
        name: key,
        transport: parsed.transport,
        endpointOrCommand: parsed.endpointOrCommand,
        envKeys: new Set(),
        headerKeys: new Set(),
        toolNames: new Set(),
        sources: [],
      };
      aggregated.set(key, agg);
    } else if (!agg.endpointOrCommand && parsed.endpointOrCommand) {
      agg.endpointOrCommand = parsed.endpointOrCommand;
      agg.transport = parsed.transport;
    }

    for (const k of parsed.envKeys) agg.envKeys.add(k);
    for (const k of parsed.headerKeys) agg.headerKeys.add(k);
    for (const t of parsed.toolNames) agg.toolNames.add(t);
    const cachedTools = cachedToolsByServer.get(key);
    if (cachedTools) {
      for (const t of cachedTools) agg.toolNames.add(t);
    }

    const dup = agg.sources.some(
      (s) =>
        s.client === source.client &&
        s.configPath === source.configPath &&
        s.projectPath === source.projectPath,
    );
    if (!dup) {
      agg.sources.push(source);
    }
  };

  const scanJsonFile = (
    filePath: string,
    client: McpConnectorSourceClient,
    scope: "user" | "project",
    rootKey: "mcpServers" | "mcp",
    projectPath: string | null = null,
    alsoScanClaudeProjects = false,
  ) => {
    const resolved = NodePath.resolve(filePath);
    if (seenFiles.has(`${client}:${resolved}`)) return;
    seenFiles.add(`${client}:${resolved}`);
    const doc = readJsoncObject(resolved);
    if (!doc) return;
    scannedSources += 1;

    const mapVal = doc[rootKey];
    if (mapVal && typeof mapVal === "object" && !Array.isArray(mapVal)) {
      for (const [name, entry] of Object.entries(mapVal as Record<string, unknown>)) {
        const parsed = parseGenericMcpServerEntry(name, entry);
        if (!parsed) continue;
        recordServer(parsed, {
          client,
          clientLabel: CLIENT_LABELS[client],
          scope,
          configPath: resolved,
          projectPath,
          enabled: parsed.enabled,
          transport: parsed.transport,
          endpointOrCommand: parsed.endpointOrCommand,
          manageable: true,
        });
      }
    }

    if (
      alsoScanClaudeProjects &&
      doc.projects &&
      typeof doc.projects === "object" &&
      !Array.isArray(doc.projects)
    ) {
      for (const [projPath, projCfg] of Object.entries(doc.projects as Record<string, unknown>)) {
        if (!projCfg || typeof projCfg !== "object" || Array.isArray(projCfg)) continue;
        const projMcp = (projCfg as Record<string, unknown>).mcpServers;
        if (!projMcp || typeof projMcp !== "object" || Array.isArray(projMcp)) continue;
        for (const [name, entry] of Object.entries(projMcp as Record<string, unknown>)) {
          const parsed = parseGenericMcpServerEntry(name, entry);
          if (!parsed) continue;
          recordServer(parsed, {
            client,
            clientLabel: CLIENT_LABELS[client],
            scope: "project",
            configPath: resolved,
            projectPath: projPath,
            enabled: parsed.enabled,
            transport: parsed.transport,
            endpointOrCommand: parsed.endpointOrCommand,
            manageable: true,
          });
        }
      }
    }
  };

  const scanCodexToml = (filePath: string) => {
    const resolved = NodePath.resolve(filePath);
    if (seenFiles.has(`codex:${resolved}`)) return;
    seenFiles.add(`codex:${resolved}`);
    try {
      if (!NodeFS.existsSync(resolved)) return;
      const raw = NodeFS.readFileSync(resolved, "utf8");
      scannedSources += 1;
      for (const parsed of parseCodexMcpServersFromToml(raw)) {
        recordServer(parsed, {
          client: "codex",
          clientLabel: CLIENT_LABELS.codex,
          scope: "user",
          configPath: resolved,
          projectPath: null,
          enabled: parsed.enabled,
          transport: parsed.transport,
          endpointOrCommand: parsed.endpointOrCommand,
          manageable: true,
        });
      }
    } catch {
      // Ignore unreadable config.toml
    }
  };

  // 1. User-level provider configs (skipped when sandbox disables host MCP inheritance)
  if (!skipHostConfigs) {
    scanJsonFile(
      NodePath.join(homeDir, ".claude.json"),
      "claude",
      "user",
      "mcpServers",
      null,
      true,
    );
    for (const dir of options.extraClaudeConfigDirs ?? []) {
      if (dir.trim()) {
        scanJsonFile(
          NodePath.join(dir.trim(), ".claude.json"),
          "claude",
          "user",
          "mcpServers",
          null,
          true,
        );
      }
    }

    const scanCodexHome = (codexHome: string) => {
      scanCodexToml(NodePath.join(codexHome, "config.toml"));
      for (const pluginMcpPath of discoverCodexPluginMcpFiles(codexHome)) {
        scanJsonFile(pluginMcpPath, "codex", "user", "mcpServers");
      }
    };

    scanCodexHome(NodePath.join(homeDir, ".codex"));
    for (const dir of options.extraCodexHomes ?? []) {
      if (dir.trim()) {
        scanCodexHome(dir.trim());
      }
    }

    scanJsonFile(NodePath.join(homeDir, ".cursor", "mcp.json"), "cursor", "user", "mcpServers");
    scanJsonFile(
      NodePath.join(homeDir, ".gemini", "config", "mcp_config.json"),
      "antigravity",
      "user",
      "mcpServers",
    );
    scanJsonFile(
      NodePath.join(homeDir, ".gemini", "antigravity", "mcp_config.json"),
      "antigravity",
      "user",
      "mcpServers",
    );
    scanJsonFile(
      NodePath.join(homeDir, ".gemini", "settings.json"),
      "gemini",
      "user",
      "mcpServers",
    );
    scanJsonFile(
      NodePath.join(homeDir, ".config", "opencode", "opencode.json"),
      "opencode",
      "user",
      "mcp",
    );
    scanJsonFile(
      NodePath.join(homeDir, ".config", "opencode", "opencode.jsonc"),
      "opencode",
      "user",
      "mcp",
    );
    scanJsonFile(
      NodePath.join(homeDir, ".kiro", "settings", "mcp.json"),
      "kiro",
      "user",
      "mcpServers",
    );
  }

  // 2. Project-level MCP configs for registered workspaces
  const uniqueProjectRoots = [
    ...new Set((options.projectRoots ?? []).map((p) => p.trim()).filter(Boolean)),
  ].filter(
    (root) =>
      !skipHostConfigs || (sandboxDataDir !== null && isPathInsideDir(root, sandboxDataDir)),
  );
  for (const root of uniqueProjectRoots) {
    scanJsonFile(NodePath.join(root, ".mcp.json"), "claude", "project", "mcpServers", root);
    scanJsonFile(
      NodePath.join(root, ".cursor", "mcp.json"),
      "cursor",
      "project",
      "mcpServers",
      root,
    );
    scanJsonFile(NodePath.join(root, "opencode.json"), "opencode", "project", "mcp", root);
    scanJsonFile(NodePath.join(root, "opencode.jsonc"), "opencode", "project", "mcp", root);
    scanJsonFile(
      NodePath.join(root, ".kiro", "settings", "mcp.json"),
      "kiro",
      "project",
      "mcpServers",
      root,
    );
  }

  // 3. Merge temporarily stashed entries (e.g. Claude Code servers disabled via Botvis)
  for (const st of options.stashedEntries ?? []) {
    if (skipHostConfigs && (!sandboxDataDir || !isPathInsideDir(st.configPath, sandboxDataDir))) {
      continue;
    }
    recordServer(
      {
        name: st.serverName,
        transport: st.transport,
        endpointOrCommand: st.endpointOrCommand,
        enabled: false,
        envKeys: st.envKeys,
        headerKeys: st.headerKeys,
        toolNames: st.toolNames,
      },
      {
        client: st.client,
        clientLabel: CLIENT_LABELS[st.client],
        scope: st.projectPath ? "project" : "user",
        configPath: NodePath.resolve(st.configPath),
        projectPath: st.projectPath,
        enabled: false,
        stashed: true,
        transport: st.transport,
        endpointOrCommand: st.endpointOrCommand,
        manageable: true,
      },
    );
  }
  void hostDataDir;

  const items: McpConnectorItem[] = [...aggregated.values()]
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((agg) => {
      const anyEnabled = agg.sources.some((s) => s.enabled);
      const clientNames = [...new Set(agg.sources.map((s) => s.clientLabel))];
      const toolList = [...agg.toolNames].toSorted();
      const classified = classifyMcpConnectorDomain({
        name: agg.name,
        endpointOrCommand: agg.endpointOrCommand,
        toolNames: toolList,
      });
      const upstreamServices = detectUpstreamServices({
        name: agg.name,
        endpointOrCommand: agg.endpointOrCommand,
        toolNames: toolList,
      });
      const anyInheritedHost = agg.sources.some(
        (s) => s.sourceOrigin === "inherited_host_readonly",
      );
      const allInheritedHost =
        agg.sources.length > 0 &&
        agg.sources.every((s) => s.sourceOrigin === "inherited_host_readonly");
      const item: SandboxAwareMcpConnectorItem = {
        id: `external:${agg.name}`,
        name: agg.name,
        titleEn: agg.name,
        titleZh: agg.name,
        descriptionEn: `Detected in ${clientNames.join(", ")}`,
        descriptionZh: `已从 ${clientNames.join("、")} 配置感知`,
        category: "external_mcp",
        domain: classified.domain,
        domains: classified.domains,
        providerKind: "user",
        providerLabel: "User MCP",
        transport: agg.transport,
        status: anyEnabled ? "ready" : "disabled",
        statusReason: anyEnabled ? null : "Disabled in all detected client configs",
        endpointOrCommand: agg.endpointOrCommand,
        toolNames: toolList,
        envKeys: [...agg.envKeys].toSorted(),
        headerKeys: [...agg.headerKeys].toSorted(),
        capabilityCode: null,
        channelMode: null,
        modelSummary: null,
        sources: agg.sources,
        upstreamServices,
        customKeyPolicy: {
          allowCustomKey: false,
          protocol: "http_custom",
          protocolLabelEn: "Managed in Client Config",
          protocolLabelZh: "由外部客户端配置管理",
          reasonEn: "Credentials are configured directly in the detected MCP client config file.",
          reasonZh: "凭据由本机客户端配置文件管理（查看详情可定位配置文件路径）。",
        },
        referencedByBots: [],
        editable: false,
        detectedAt,
        ...(anyInheritedHost ? { sourceOrigin: "inherited_host_readonly" as const } : {}),
        ...(allInheritedHost ? { readOnlyHost: true } : {}),
      };
      return item;
    });

  return { items, scannedSources };
}

// Custom user MCP connector persistence (<dataDir>/mcp-connectors.json).

function customConnectorsPath(dataDir: string): string {
  return NodePath.join(dataDir, CUSTOM_MCP_CONNECTORS_FILE);
}

function readCustomConnectorsFile(dataDir: string): CustomMcpConnectorRecord[] {
  const filePath = customConnectorsPath(dataDir);
  try {
    if (!NodeFS.existsSync(filePath)) return [];
    const raw = NodeFS.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<CustomMcpConnectorsFile>;
    if (!Array.isArray(parsed.connectors)) return [];
    return parsed.connectors.filter(
      (item): item is CustomMcpConnectorRecord =>
        Boolean(item) && typeof item.id === "string" && typeof item.name === "string",
    );
  } catch {
    return [];
  }
}

function writeCustomConnectorsFile(dataDir: string, connectors: CustomMcpConnectorRecord[]): void {
  const filePath = customConnectorsPath(dataDir);
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  const payload: CustomMcpConnectorsFile = { version: 1, connectors };
  NodeFS.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
}

function toCustomConnectorItem(
  record: CustomMcpConnectorRecord,
  configPath: string,
): McpConnectorItem {
  const endpointOrCommand =
    record.transport === "stdio"
      ? sanitizeCommandLine(record.command, record.args)
      : sanitizeEndpointUrl(record.url);
  const classified = classifyMcpConnectorDomain({
    name: record.name,
    description: record.description,
    endpointOrCommand,
    explicitDomain: record.domain,
  });
  const upstreamServices = detectUpstreamServices({
    name: record.name,
    description: record.description,
    endpointOrCommand,
    explicitServices: record.upstreamServices,
  });
  const allowCustomKey = record.allowCustomKey === true;
  return {
    id: record.id,
    name: record.name,
    titleEn: record.name,
    titleZh: record.name,
    descriptionEn: record.description ?? "Custom MCP server registered in Botvis",
    descriptionZh: record.description ?? "在 Botvis 中注册的自定义 MCP 服务",
    category: "external_mcp",
    domain: classified.domain,
    domains: classified.domains,
    providerKind: "user",
    providerLabel: "User MCP",
    transport: record.transport,
    status: record.enabled ? "ready" : "disabled",
    statusReason: record.enabled ? null : "Disabled by user",
    endpointOrCommand,
    toolNames: [],
    envKeys: Object.keys(record.env ?? {}).toSorted(),
    headerKeys: Object.keys(record.headers ?? {}).toSorted(),
    capabilityCode: null,
    channelMode: null,
    modelSummary: null,
    sources: [
      {
        client: "botvis_custom",
        clientLabel: CLIENT_LABELS.botvis_custom,
        scope: "user",
        configPath,
        projectPath: null,
        enabled: record.enabled,
      },
    ],
    upstreamServices,
    customKeyPolicy: allowCustomKey
      ? {
          allowCustomKey: true,
          protocol: "http_custom",
          protocolLabelEn: "Custom MCP Credentials",
          protocolLabelZh: "自定义 MCP 凭据",
        }
      : {
          allowCustomKey: false,
          protocol: "http_custom",
          protocolLabelEn: "Configured on Registration",
          protocolLabelZh: "注册时已内嵌配置",
        },
    referencedByBots: [],
    editable: true,
    detectedAt: record.updatedAt,
  };
}

export function createCustomMcpConnector(
  dataDir: string,
  input: CreateCustomMcpConnectorInput,
): McpConnectorItem {
  const name = input.name?.trim();
  if (!name) {
    throw new ValidationError("MCP connector name is required");
  }
  if (!/^[a-zA-Z0-9._@/-]{1,80}$/.test(name)) {
    throw new ValidationError(
      "MCP connector name may only contain letters, numbers, '.', '_', '-', '/', or '@'",
    );
  }
  const transport = input.transport;
  if (transport !== "stdio" && transport !== "http" && transport !== "sse") {
    throw new ValidationError("Field 'transport' must be 'stdio', 'http', or 'sse'");
  }
  const command = input.command?.trim() || null;
  const url = input.url?.trim() || null;
  if (transport === "stdio" && !command) {
    throw new ValidationError("Field 'command' is required for stdio MCP connectors");
  }
  if ((transport === "http" || transport === "sse") && (!url || !/^https?:\/\//i.test(url))) {
    throw new ValidationError("A valid http:// or https:// 'url' is required");
  }

  const existing = readCustomConnectorsFile(dataDir);
  if (existing.some((item) => item.name.toLowerCase() === name.toLowerCase())) {
    throw new ValidationError(`Custom MCP connector "${name}" already exists`);
  }

  const now = new Date().toISOString();
  const record: CustomMcpConnectorRecord = {
    id: `custom:${NodeCrypto.randomUUID()}`,
    name,
    description: input.description?.trim() || null,
    domain: input.domain && VALID_DOMAIN_SET.has(input.domain) ? input.domain : null,
    allowCustomKey: input.allowCustomKey,
    upstreamServices: input.upstreamServices,
    transport,
    command: transport === "stdio" ? command : null,
    args:
      transport === "stdio" && Array.isArray(input.args)
        ? input.args.map((a) => String(a).trim()).filter(Boolean)
        : [],
    url: transport !== "stdio" ? url : null,
    env: input.env ?? {},
    headers: input.headers ?? {},
    enabled: input.enabled !== false,
    createdAt: now,
    updatedAt: now,
  };

  writeCustomConnectorsFile(dataDir, [...existing, record]);
  return toCustomConnectorItem(record, customConnectorsPath(dataDir));
}

export function updateCustomMcpConnector(
  dataDir: string,
  connectorId: string,
  patch: UpdateCustomMcpConnectorInput,
): McpConnectorItem | null {
  const existing = readCustomConnectorsFile(dataDir);
  const idx = existing.findIndex((item) => item.id === connectorId);
  if (idx < 0) return null;

  const current = existing[idx]!;
  const nextTransport = patch.transport ?? current.transport;
  const nextCommand = patch.command !== undefined ? patch.command.trim() || null : current.command;
  const nextUrl = patch.url !== undefined ? patch.url.trim() || null : current.url;

  if (nextTransport === "stdio" && !nextCommand) {
    throw new ValidationError("Field 'command' is required for stdio MCP connectors");
  }
  if (
    (nextTransport === "http" || nextTransport === "sse") &&
    (!nextUrl || !/^https?:\/\//i.test(nextUrl))
  ) {
    throw new ValidationError("A valid http:// or https:// 'url' is required");
  }

  const updated: CustomMcpConnectorRecord = {
    ...current,
    name: patch.name?.trim() || current.name,
    description:
      patch.description !== undefined ? patch.description.trim() || null : current.description,
    domain:
      patch.domain !== undefined
        ? patch.domain && VALID_DOMAIN_SET.has(patch.domain)
          ? patch.domain
          : null
        : current.domain,
    allowCustomKey:
      patch.allowCustomKey !== undefined ? patch.allowCustomKey : current.allowCustomKey,
    upstreamServices:
      patch.upstreamServices !== undefined ? patch.upstreamServices : current.upstreamServices,
    transport: nextTransport,
    command: nextTransport === "stdio" ? nextCommand : null,
    args:
      nextTransport === "stdio"
        ? patch.args !== undefined
          ? patch.args.map((a) => String(a).trim()).filter(Boolean)
          : current.args
        : [],
    url: nextTransport !== "stdio" ? nextUrl : null,
    env: patch.env !== undefined ? patch.env : current.env,
    headers: patch.headers !== undefined ? patch.headers : current.headers,
    enabled: patch.enabled !== undefined ? patch.enabled : current.enabled,
    updatedAt: new Date().toISOString(),
  };

  const nextList = [...existing];
  nextList[idx] = updated;
  writeCustomConnectorsFile(dataDir, nextList);
  return toCustomConnectorItem(updated, customConnectorsPath(dataDir));
}

export function deleteCustomMcpConnector(dataDir: string, connectorId: string): boolean {
  const existing = readCustomConnectorsFile(dataDir);
  const next = existing.filter((item) => item.id !== connectorId);
  if (next.length === existing.length) return false;
  writeCustomConnectorsFile(dataDir, next);
  return true;
}

// Full inventory assembly (official, managed systems, locally perceived, and custom).

export function buildMcpConnectorsInventory(
  cp: BotvisControlPlane,
  options?: {
    readonly homeDir?: string | undefined;
    readonly extraClaudeConfigDirs?: ReadonlyArray<string> | undefined;
    readonly extraCodexHomes?: ReadonlyArray<string> | undefined;
    readonly providerInstances?: Record<string, unknown> | null | undefined;
  },
): McpConnectorsInventoryResponse {
  const scannedAt = new Date().toISOString();
  const account = cp.gateway.getAccountState();
  const capConfig = cp.gateway.getCapabilitiesConfig();
  const feishuCfg = getFeishuConnectorConfig(cp);
  const assetHubEnabled = cp.assetHub.isEnabled();
  const assetHubStatus = cp.assetHub.getStatus();

  const officialConnectors: McpConnectorItem[] = [];

  // 1. Official Botvis Platform Core MCP
  officialConnectors.push({
    id: "official:botvis-core",
    name: "botvis-core",
    titleEn: "Botvis Core Orchestration MCP",
    titleZh: "Botvis 核心编排与记忆 MCP",
    descriptionEn:
      "Built-in orchestration, 5-layer memory, Secret Vault, Bot dispatch, schedules, SSH hosts, and Fleet tools.",
    descriptionZh: "内置多智能体编排、五层记忆、加密密钥库、定时任务、SSH 与 Fleet 协同工具集。",
    category: "platform",
    domain: "ai_platform",
    domains: ["ai_platform"],
    providerKind: "official",
    providerLabel: "Botvis Official",
    transport: "builtin",
    status: "ready",
    statusReason: null,
    endpointOrCommand: "builtin://botvis/mcp",
    toolNames: [
      "botvis_swarm",
      "botvis_dispatch_bot_task",
      "botvis_dispatch_project_task",
      "botvis_recall_memory",
      "botvis_read_memory",
      "botvis_save_memory",
      "botvis_list_secrets",
      "botvis_resolve_secret",
      "botvis_list_schedules",
      "botvis_create_schedule",
      "botvis_ssh_exec",
    ],
    envKeys: [],
    headerKeys: [],
    capabilityCode: null,
    channelMode: null,
    modelSummary: null,
    sources: [
      {
        client: "botvis_official",
        clientLabel: CLIENT_LABELS.botvis_official,
        scope: "builtin",
        configPath: null,
        projectPath: null,
        enabled: true,
      },
    ],
    upstreamServices: [{ brand: "botvis", name: "Botvis", nameZh: "Botvis 本地内置" }],
    customKeyPolicy: {
      allowCustomKey: false,
      protocol: "proprietary",
      protocolLabelEn: "Built-in Local",
      protocolLabelZh: "本地内置免密钥",
      reasonEn: "Runs locally inside Botvis without external API keys.",
      reasonZh: "纯本地内置服务，无需外部密钥。",
    },
    referencedByBots: [],
    editable: false,
    detectedAt: scannedAt,
  });

  // 2. Official Built-in Capability Connectors (Audio, TTS, Image, Video, E-Commerce)
  const cachedCatalog = cp.gateway.getCachedCapabilitiesCatalog();
  const formatBillingUnitSuffix = (billingUnit: string | null | undefined): string => {
    switch (billingUnit) {
      case "per_image":
        return "/张";
      case "per_minute":
        return "/分钟";
      case "per_second":
        return "/秒";
      default:
        return "/次";
    }
  };
  for (const desc of OFFICIAL_CAPABILITY_DESCRIPTORS) {
    const slot = capConfig.slots[desc.code];
    const mode = desc.customKeyPolicy.allowCustomKey ? (slot?.mode ?? "gateway") : "gateway";
    const effective = cp.gateway.resolveEffectiveDefaultModel(desc.code, {
      catalog: cachedCatalog,
    });
    let status: McpConnectorStatus;
    let statusReason: string | null = null;
    let modelSummary: string | null = null;

    if (mode === "byok") {
      const configured = Boolean(slot?.byok.hasApiKey && slot.byok.baseUrl.trim());
      status = configured ? "ready" : "needs_config";
      statusReason = configured ? null : "Custom BYOK endpoint or API key not configured";
      modelSummary = slot?.byok.model?.trim() || slot?.byok.baseUrl?.trim() || null;
    } else {
      status = account.connected ? "ready" : "requires_auth";
      statusReason = account.connected
        ? null
        : "Sign in to Botvis account to enable this official connector";
      const label = effective.displayName || effective.modelCode;
      if (label && effective.estimatedCredits !== null && effective.estimatedCredits > 0) {
        modelSummary = `${label} · 约 ${effective.estimatedCredits} 积分${formatBillingUnitSuffix(effective.billingUnit)}`;
      } else {
        modelSummary = label || slot?.gatewayModel?.trim() || null;
      }
    }

    officialConnectors.push({
      id: `official:${desc.code}`,
      name: desc.name,
      titleEn: desc.titleEn,
      titleZh: desc.titleZh,
      descriptionEn: desc.descriptionEn,
      descriptionZh: desc.descriptionZh,
      category: "capability",
      domain: desc.domain,
      domains: [...desc.domains],
      providerKind: "official",
      providerLabel: "Botvis Official",
      transport: "builtin",
      status,
      statusReason,
      endpointOrCommand:
        mode === "byok"
          ? (sanitizeEndpointUrl(slot?.byok.baseUrl) ?? "byok://unconfigured")
          : `builtin://botvis/capability/${desc.code}`,
      toolNames: [...desc.toolNames],
      envKeys: [],
      headerKeys: [],
      capabilityCode: desc.code,
      channelMode: mode,
      modelSummary,
      modelDisplayName: effective.displayName ?? effective.modelCode,
      estimatedCredits: mode === "byok" ? 0 : effective.estimatedCredits,
      billingUnit: effective.billingUnit,
      pricingNotice: mode === "byok" ? null : effective.pricingNotice,
      defaultResolution: effective.resolution,
      defaultDuration: effective.duration,
      sources: [
        {
          client: "botvis_official",
          clientLabel: CLIENT_LABELS.botvis_official,
          scope: "builtin",
          configPath: null,
          projectPath: null,
          enabled: status === "ready",
        },
      ],
      upstreamServices: [...desc.upstreamServices],
      customKeyPolicy: desc.customKeyPolicy,
      referencedByBots: [],
      editable: false,
      detectedAt: scannedAt,
    });
  }

  // 2b. Official Built-in Zero-Config Codex AudioGen SFX Connector (Stereo SFX / Ambience / Instrumental Soundtrack)
  const codexAudioGenStatus = cp.codexAudioGen.getStatus(options?.providerInstances);
  const codexAudioGenConnectorStatus: McpConnectorStatus = !codexAudioGenStatus.enabled
    ? "disabled"
    : codexAudioGenStatus.active
      ? "ready"
      : "needs_config";
  const codexAudioGenModelSummary = !codexAudioGenStatus.enabled
    ? `已手动关闭（本机检测到 ${codexAudioGenStatus.readyAccountCount} 个官方 Codex 账号）`
    : codexAudioGenStatus.active
      ? `Codex AudioGen · 48kHz 立体声（${codexAudioGenStatus.readyAccountCount} 个官方账号可用 · 0 积分）`
      : "需 ≥1 个官方非中转 ChatGPT Codex 账号（已启用 audiogen 插件）";

  officialConnectors.push({
    id: "official:audio.sfx",
    name: "botvis-codex-audiogen",
    titleEn: "Sound Effects & Soundtrack (Codex AudioGen)",
    titleZh: "立体声音效 / 环境音 / 配乐（Codex AudioGen）",
    descriptionEn:
      "Generate 48kHz stereo sound effects, ambience, and pure instrumental soundtracks (plus .dat continuation and optional MP3 export) using your local official non-relay ChatGPT Codex accounts at zero extra credit cost. Does not replace TTS voiceovers.",
    descriptionZh:
      "基于本机官方非中转 ChatGPT Codex 账号零配置生成 48kHz 立体声音效、环境音与纯器乐配乐（支持 .dat 续写与可选 MP3 导出，0 积分消耗，不影响现有 AI 配音与声音克隆）。",
    category: "capability",
    domain: "audio_speech",
    domains: ["audio_speech"],
    providerKind: "official",
    providerLabel: "Botvis Official",
    transport: "builtin",
    status: codexAudioGenConnectorStatus,
    statusReason: codexAudioGenStatus.reason,
    endpointOrCommand: "builtin://botvis/capability/audio.sfx",
    toolNames: ["botvis_generate_sound"],
    envKeys: [],
    headerKeys: [],
    capabilityCode: "audio.sfx",
    channelMode: null,
    modelSummary: codexAudioGenModelSummary,
    modelDisplayName: "Codex AudioGen (48kHz Stereo SFX)",
    estimatedCredits: 0,
    billingUnit: "per_call",
    pricingNotice: null,
    defaultResolution: null,
    defaultDuration: 3,
    codexAudioGen: codexAudioGenStatus,
    sources: [
      {
        client: "botvis_official",
        clientLabel: CLIENT_LABELS.botvis_official,
        scope: "builtin",
        configPath: null,
        projectPath: null,
        enabled: codexAudioGenStatus.active,
      },
    ],
    upstreamServices: [
      { brand: "openai", name: "Codex AudioGen", nameZh: "OpenAI Codex AudioGen" },
    ],
    customKeyPolicy: getOfficialCapabilityCustomKeyPolicy("audio.sfx"),
    referencedByBots: [],
    editable: false,
    detectedAt: scannedAt,
  });

  // 3. Official Built-in Local Data Hub MCP
  officialConnectors.push({
    id: "official:local-asset-hub",
    name: "botvis-asset-hub",
    titleEn: "Local Data Hub MCP",
    titleZh: "本地数据中心 MCP",
    descriptionEn:
      "Manage files, content packages and business tables, including cross-space queries and migration.",
    descriptionZh: "本地音视频素材与内容包管理，支持业务表、跨库查询和迁移。",
    category: "platform",
    domain: "social_content",
    domains: ["social_content"],
    providerKind: "official",
    providerLabel: "Botvis Official",
    transport: "builtin",
    status: assetHubEnabled ? "ready" : "disabled",
    statusReason: assetHubEnabled ? null : "Local Data Hub is currently disabled",
    endpointOrCommand: assetHubEnabled
      ? assetHubStatus.localApiUrl || `http://127.0.0.1:${assetHubStatus.apiPort}`
      : "builtin://botvis/asset-hub",
    toolNames: [
      ...dataToolNames,
      "botvis_asset_hub_list_projects",
      "botvis_asset_hub_upsert_project",
      "botvis_asset_hub_save_asset",
      "botvis_asset_hub_search_assets",
      "botvis_asset_hub_save_package",
      "botvis_asset_hub_list_packages",
      "botvis_asset_hub_record_publish",
      "botvis_dist_preflight",
      "botvis_dist_save_plan",
      "botvis_dist_authorize",
      "botvis_dist_control",
      "botvis_dist_accounts",
      "botvis_dist_analytics",
    ],
    envKeys: [],
    headerKeys: [],
    capabilityCode: null,
    channelMode: null,
    modelSummary: null,
    sources: [
      {
        client: "botvis_official",
        clientLabel: CLIENT_LABELS.botvis_official,
        scope: "builtin",
        configPath: assetHubStatus.effectiveStorageDir,
        projectPath: null,
        enabled: assetHubEnabled,
      },
    ],
    upstreamServices: [{ brand: "botvis", name: "Botvis Local", nameZh: "Botvis 本地存储" }],
    customKeyPolicy: {
      allowCustomKey: false,
      protocol: "proprietary",
      protocolLabelEn: "Built-in Local",
      protocolLabelZh: "本地内置免密钥",
      reasonEn: "Runs locally on your machine; no external API key needed.",
      reasonZh: "本地存储服务，无需配置外部密钥。",
    },
    referencedByBots: [],
    editable: false,
    detectedAt: scannedAt,
  });

  // 4. Official Built-in Feishu Open API Connector
  officialConnectors.push({
    id: "official:feishu-sync",
    name: "botvis-feishu-sync",
    titleEn: "Feishu Bitable / Doc Sync",
    titleZh: "飞书多维表格 / 云文档同步",
    descriptionEn:
      "Sync Data Hub images, videos, and copy directly to Feishu Bitable or Cloud Docs.",
    descriptionZh: "通过飞书 Open API 将数据中心的图片、视频与文案同步写入飞书多维表格或云文档。",
    category: "platform",
    domain: "docs_collab",
    domains: ["docs_collab"],
    providerKind: "official",
    providerLabel: "Botvis Official",
    transport: "builtin",
    status: feishuCfg.configured ? "ready" : "needs_config",
    statusReason: feishuCfg.configured ? null : "Configure Feishu App credentials or OAuth token",
    endpointOrCommand: "https://open.feishu.cn/open-apis",
    toolNames: ["feishu_asset_sync"],
    envKeys: [],
    headerKeys: [],
    capabilityCode: null,
    channelMode: null,
    modelSummary: feishuCfg.targetType === "bitable" ? "Bitable" : "Cloud Doc",
    sources: [
      {
        client: "botvis_official",
        clientLabel: CLIENT_LABELS.botvis_official,
        scope: "builtin",
        configPath: null,
        projectPath: null,
        enabled: feishuCfg.configured,
      },
    ],
    upstreamServices: [{ brand: "feishu", name: "Feishu", nameZh: "飞书开放平台" }],
    customKeyPolicy: {
      allowCustomKey: true,
      protocol: "feishu_open_api",
      protocolLabelEn: "Feishu Open API",
      protocolLabelZh: "飞书开放平台凭据",
    },
    referencedByBots: [],
    editable: false,
    detectedAt: scannedAt,
  });

  // 5. Botvis Managed Business System MCPs
  const managedSystems = cp.managedSystems.listSystems();
  const managedAppConnectors: McpConnectorItem[] = managedSystems.map((sys) => {
    const running = sys.status === "running";
    const sysTools = sys.discoveredTools.map((t) => t.qualifiedName || t.name);
    const classified = classifyMcpConnectorDomain({
      name: sys.slug,
      description: `${sys.name} ${sys.description ?? ""}`,
      toolNames: sysTools,
    });
    const upstreamServices = detectUpstreamServices({
      name: sys.slug,
      description: `${sys.name} ${sys.description ?? ""}`,
      toolNames: sysTools,
    });
    return {
      id: `app:${sys.id}`,
      name: sys.slug,
      titleEn: sys.name,
      titleZh: sys.name,
      descriptionEn: sys.description?.trim() || `Managed Botvis application (${sys.stack})`,
      descriptionZh: sys.description?.trim() || `Botvis 托管业务应用（${sys.stack}）`,
      category: "managed_app",
      domain: classified.domain,
      domains: classified.domains,
      providerKind: "botvis_app",
      providerLabel: "Botvis App",
      transport: "http",
      status: running ? "ready" : "disabled",
      statusReason: running ? null : `App status: ${sys.status}`,
      endpointOrCommand:
        sys.port !== null ? `http://127.0.0.1:${sys.port}${sys.mcpPath}` : sys.mcpPath,
      toolNames: sysTools,
      envKeys: [],
      headerKeys: [],
      capabilityCode: null,
      channelMode: null,
      modelSummary: sys.stack,
      sources: [
        {
          client: "botvis_managed_system",
          clientLabel: CLIENT_LABELS.botvis_managed_system,
          scope: "user",
          configPath: sys.rootDir,
          projectPath: sys.rootDir,
          enabled: running,
        },
      ],
      upstreamServices:
        upstreamServices.length > 0
          ? upstreamServices
          : [{ brand: "botvis", name: "Botvis App", nameZh: "Botvis 托管应用" }],
      customKeyPolicy: {
        allowCustomKey: false,
        protocol: "proprietary",
        protocolLabelEn: "Managed App Token",
        protocolLabelZh: "托管应用内置令牌",
      },
      referencedByBots: [],
      editable: false,
      detectedAt: scannedAt,
    };
  });

  // 6. Locally Perceived External MCP Servers (Claude, Codex, Cursor, Antigravity, Gemini, OpenCode, Kiro, project configs)
  const projectRoots = cp.store.listProjects().map((p) => p.workspaceRoot || p.realPath);
  let stashedEntries: StashedLocalMcpEntry[] = [];
  try {
    const stashPath = NodePath.join(cp.dataDirLayout.dataDir, "mcp-stashed-servers.json");
    if (NodeFS.existsSync(stashPath)) {
      const parsed = JSON.parse(NodeFS.readFileSync(stashPath, "utf8")) as {
        entries?: StashedLocalMcpEntry[];
      };
      if (Array.isArray(parsed.entries)) {
        stashedEntries = parsed.entries.filter(
          (e): e is StashedLocalMcpEntry =>
            Boolean(e) && typeof e.serverName === "string" && typeof e.configPath === "string",
        );
      }
    }
  } catch {
    stashedEntries = [];
  }
  const sandboxEnv = getSandboxMcpEnv();
  const discovered = discoverLocalMcpServers({
    homeDir: options?.homeDir,
    projectRoots,
    extraClaudeConfigDirs: options?.extraClaudeConfigDirs,
    extraCodexHomes: options?.extraCodexHomes,
    stashedEntries,
    sandboxDataDir: cp.dataDirLayout.dataDir,
    isSandbox: sandboxEnv.isSandbox,
    inheritHostMcp: sandboxEnv.inheritHostMcp,
    hostDataDir: sandboxEnv.hostDataDir,
  });

  // 7. Custom User MCP Connectors persisted in Botvis (plus read-only host inheritance in sandbox)
  const customFile = customConnectorsPath(cp.dataDirLayout.dataDir);
  const customRecords = readCustomConnectorsFile(cp.dataDirLayout.dataDir);
  const customItems: McpConnectorItem[] = customRecords.map((rec) =>
    toCustomConnectorItem(rec, customFile),
  );
  if (
    sandboxEnv.isSandbox &&
    sandboxEnv.inheritHostMcp &&
    sandboxEnv.hostDataDir &&
    !isPathInsideDir(sandboxEnv.hostDataDir, cp.dataDirLayout.dataDir)
  ) {
    const hostCustomFile = customConnectorsPath(sandboxEnv.hostDataDir);
    const hostCustomRecords = readCustomConnectorsFile(sandboxEnv.hostDataDir);
    const localNames = new Set(customRecords.map((rec) => rec.name.toLowerCase()));
    const overlay = readSandboxMcpOverlay(cp.dataDirLayout.dataDir);
    for (const rec of hostCustomRecords) {
      if (localNames.has(rec.name.toLowerCase())) continue;
      const ovKey = sandboxMcpOverlayKey({
        serverName: rec.name,
        client: "botvis_custom",
        configPath: hostCustomFile,
        projectPath: null,
      });
      const effectiveEnabled = Object.hasOwn(overlay.disabledKeys, ovKey)
        ? !overlay.disabledKeys[ovKey]
        : rec.enabled;
      const baseItem = toCustomConnectorItem(
        { ...rec, enabled: effectiveEnabled },
        hostCustomFile,
      ) as SandboxAwareMcpConnectorItem;
      const inheritedSource: SandboxAwareMcpSourceRef = {
        ...baseItem.sources[0]!,
        sourceOrigin: "inherited_host_readonly",
        readOnlyHost: true,
      };
      const hostItem: SandboxAwareMcpConnectorItem = {
        ...baseItem,
        editable: false,
        sourceOrigin: "inherited_host_readonly",
        readOnlyHost: true,
        sources: [inheritedSource],
      };
      customItems.push(hostItem);
    }
  }

  const rawConnectors: McpConnectorItem[] = [
    ...officialConnectors,
    ...managedAppConnectors,
    ...customItems,
    ...discovered.items,
  ];

  // 8. Reverse-lookup which Bots currently reference each connector
  // Also join Managed MCP Gateway lifecycle state & indexed tools onto matching items.
  const managedConnectors = cp.store.toolGateway.listManagedConnectors();
  const managedByName = new Map(managedConnectors.map((m) => [m.name.toLowerCase(), m] as const));
  const matchedManagedIds = new Set<string>();
  const envId = cp.mcpGateway.getEnvironmentId();

  const enrichWithManaged = (item: McpConnectorItem): McpConnectorItem => {
    const managed =
      managedByName.get(item.name.toLowerCase()) ??
      managedConnectors.find(
        (m) => m.id === item.id || m.sourceRef === `${item.sources[0]?.client}:${item.name}`,
      );
    if (!managed) return item;
    matchedManagedIds.add(managed.id);
    const scopeKey = computeConnectorScopeKey({ environmentId: envId, connector: managed });
    const indexedTools = cp.store.toolGateway
      .listActiveIndexedTools(scopeKey, managed.id)
      .map((t) => t.upstreamName);
    return {
      ...item,
      managedLifecycleState: managed.lifecycleState,
      managedConnector: toManagedConnectorSummary(managed),
      managedConnectorId: managed.id,
      indexedToolCount: managed.indexedToolCount,
      lastRefreshedAt: managed.lastRefreshedAt,
      lastError: managed.lastError,
      canRestoreDirect: Boolean(
        managed.stashedDirect && managed.sourceClient && managed.sourceConfigPath,
      ),
      ...(indexedTools.length > 0 && item.toolNames.length === 0
        ? { toolNames: indexedTools }
        : {}),
    };
  };

  const enrichedRaw: McpConnectorItem[] = rawConnectors.map(enrichWithManaged);
  for (const managed of managedConnectors) {
    if (matchedManagedIds.has(managed.id)) continue;
    const scopeKey = computeConnectorScopeKey({ environmentId: envId, connector: managed });
    const indexedTools = cp.store.toolGateway
      .listActiveIndexedTools(scopeKey, managed.id)
      .map((t) => t.upstreamName);
    const classified = classifyMcpConnectorDomain({
      name: managed.name,
      endpointOrCommand: managed.url ?? managed.command ?? "",
      toolNames: indexedTools,
    });
    enrichedRaw.push({
      id: managed.id,
      name: managed.name,
      titleEn: managed.displayName || managed.name,
      titleZh: managed.displayName || managed.name,
      descriptionEn: "Managed MCP connector served on demand via the Botvis gateway.",
      descriptionZh: "通过 Botvis 统一网关按需懒加载的托管 MCP 连接器。",
      category: "external_mcp",
      domain: classified.domain,
      domains: classified.domains,
      providerKind: "user",
      providerLabel: "Botvis Gateway",
      transport: managed.transport,
      status:
        managed.lifecycleState === "disabled"
          ? "disabled"
          : managed.lifecycleState === "requires_auth"
            ? "requires_auth"
            : managed.lifecycleState === "index_ready"
              ? "ready"
              : "needs_config",
      statusReason: managed.lastError,
      endpointOrCommand: managed.url ?? managed.command,
      toolNames: indexedTools,
      envKeys: Object.keys(managed.env),
      headerKeys: Object.keys(managed.headers),
      capabilityCode: null,
      channelMode: null,
      modelSummary: null,
      sources: [
        {
          client: "botvis_custom",
          clientLabel: CLIENT_LABELS.botvis_custom,
          scope: "user",
          configPath: managed.sourceConfigPath,
          projectPath: managed.sourceProjectPath,
          enabled: managed.enabled,
        },
      ],
      upstreamServices: [],
      customKeyPolicy: {
        allowCustomKey: false,
        protocol: "proprietary",
        protocolLabelEn: "Managed by Gateway & Vault",
        protocolLabelZh: "由网关与密钥库托管",
      },
      referencedByBots: [],
      editable: false,
      detectedAt: scannedAt,
      managedLifecycleState: managed.lifecycleState,
      managedConnector: toManagedConnectorSummary(managed),
      managedConnectorId: managed.id,
      indexedToolCount: managed.indexedToolCount,
      lastRefreshedAt: managed.lastRefreshedAt,
      lastError: managed.lastError,
      canRestoreDirect: Boolean(
        managed.stashedDirect && managed.sourceClient && managed.sourceConfigPath,
      ),
    });
  }

  const refsByConnectorId = computeConnectorBotReferences(cp, enrichedRaw);
  const connectors: McpConnectorItem[] = enrichedRaw.map((item) => ({
    ...item,
    referencedByBots: refsByConnectorId.get(item.id) ?? [],
  }));

  const officialCount = connectors.filter((c) => c.providerKind === "official").length;
  const userCount = connectors.filter((c) => c.providerKind === "user").length;
  const managedAppCount = connectors.filter((c) => c.providerKind === "botvis_app").length;
  const readyCount = connectors.filter((c) => c.status === "ready").length;
  const disabledCount = connectors.filter((c) => c.status === "disabled").length;
  const byDomain = Object.fromEntries(MCP_CONNECTOR_DOMAINS.map((d) => [d, 0])) as Record<
    McpConnectorDomain,
    number
  >;
  for (const c of connectors) {
    byDomain[c.domain] = (byDomain[c.domain] ?? 0) + 1;
  }

  return {
    connectors,
    summary: {
      total: connectors.length,
      officialCount,
      userCount,
      managedAppCount,
      readyCount,
      disabledCount,
      scannedSources: discovered.scannedSources + (customItems.length > 0 ? 1 : 0),
      byDomain,
    },
    scannedAt,
  };
}

function computeConnectorBotReferences(
  cp: BotvisControlPlane,
  connectors: ReadonlyArray<McpConnectorItem>,
): Map<string, McpConnectorBotReference[]> {
  const byId = new Map<string, McpConnectorBotReference[]>();
  const connectorById = new Map(connectors.map((c) => [c.id, c] as const));
  const connectorByName = new Map(connectors.map((c) => [c.name.toLowerCase(), c] as const));
  const connectorByCapability = new Map<string, McpConnectorItem>();
  for (const c of connectors) {
    if (c.capabilityCode) connectorByCapability.set(c.capabilityCode.toLowerCase(), c);
  }

  const addRef = (connectorId: string, ref: McpConnectorBotReference) => {
    const list = byId.get(connectorId) ?? [];
    if (list.some((existing) => existing.botId === ref.botId && existing.slotKey === ref.slotKey)) {
      return;
    }
    list.push(ref);
    byId.set(connectorId, list);
  };

  const resolveBindingConnector = (
    slotKey: string,
    binding: {
      readonly mode: McpConnectorBotReference["mode"];
      readonly targetSource?: string | undefined;
      readonly targetId?: string | undefined;
    },
  ): McpConnectorItem | null => {
    if (binding.mode === "deferred_lazy") return null;
    const tid = binding.targetId?.trim() ?? "";
    if (tid) {
      if (connectorById.has(tid)) return connectorById.get(tid)!;
      if (tid.startsWith("mcp:")) {
        const inner = tid.slice("mcp:".length);
        if (connectorById.has(inner)) return connectorById.get(inner)!;
        const byName = connectorByName.get(inner.toLowerCase());
        if (byName) return byName;
      }
      if (tid === "connector:feishu") return connectorById.get("official:feishu-sync") ?? null;
      if (tid === "local_asset_hub") return connectorById.get("official:local-asset-hub") ?? null;
      if (tid.startsWith("gateway:") || tid.startsWith("byok:")) {
        const cap = tid.slice(tid.indexOf(":") + 1).toLowerCase();
        if (connectorByCapability.has(cap)) return connectorByCapability.get(cap)!;
      }
    }
    const lowerSlot = slotKey.toLowerCase();
    if (connectorByCapability.has(lowerSlot)) return connectorByCapability.get(lowerSlot)!;
    if (lowerSlot.includes("feishu")) return connectorById.get("official:feishu-sync") ?? null;
    if (lowerSlot.includes("asset_hub"))
      return connectorById.get("official:local-asset-hub") ?? null;
    if (connectorByName.has(lowerSlot)) return connectorByName.get(lowerSlot)!;
    return null;
  };

  for (const bot of cp.store.listBots()) {
    const bindings = bot.connectorBindings ?? {};
    const boundSlotKeys = new Set<string>();
    for (const [slotKey, binding] of Object.entries(bindings)) {
      boundSlotKeys.add(slotKey);
      const matched = resolveBindingConnector(slotKey, binding);
      if (matched) {
        addRef(matched.id, {
          botId: bot.id,
          botName: bot.name,
          slotKey,
          mode: binding.mode,
        });
      }
    }
    for (const slotKey of bot.enabledConnectorSlots ?? []) {
      if (boundSlotKeys.has(slotKey)) continue;
      const matched = resolveBindingConnector(slotKey, { mode: "official_gateway" });
      if (matched) {
        addRef(matched.id, {
          botId: bot.id,
          botName: bot.name,
          slotKey,
          mode: "official_gateway",
        });
      }
    }
  }

  return byId;
}
