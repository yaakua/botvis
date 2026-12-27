export const MCP_CONNECTOR_DOMAINS = [
  "audio_speech",
  "image_design",
  "video_media",
  "social_content",
  "docs_collab",
  "data_analytics",
  "dev_infra",
  "ai_platform",
  "other",
] as const;

export type McpConnectorDomain = (typeof MCP_CONNECTOR_DOMAINS)[number];

export interface McpDomainMeta {
  readonly domain: McpConnectorDomain;
  readonly labelEn: string;
  readonly labelZh: string;
  readonly hintEn: string;
  readonly hintZh: string;
}

export const MCP_DOMAIN_META: Readonly<Record<McpConnectorDomain, McpDomainMeta>> = {
  audio_speech: {
    domain: "audio_speech",
    labelEn: "Audio & Speech",
    labelZh: "音频与语音",
    hintEn: "SFX, ambience, soundtracks, TTS, voice cloning, ASR, vocal separation",
    hintZh: "立体声音效与配乐、文本转语音、声音克隆、语音转文字、人声分离",
  },
  image_design: {
    domain: "image_design",
    labelEn: "Image & Design",
    labelZh: "图片与设计",
    hintEn: "Image generation, product cutouts, UI design, image hosting",
    hintZh: "AI 生图、电商白底图/换姿、设计工具、图床",
  },
  video_media: {
    domain: "video_media",
    labelEn: "Video & Media",
    labelZh: "视频与剪辑",
    hintEn: "Video generation, video parsing, editing, subtitles",
    hintZh: "视频生成、视频解析、剪映/音视频剪辑",
  },
  social_content: {
    domain: "social_content",
    labelEn: "Social & Content",
    labelZh: "社媒与内容",
    hintEn: "TikTok, Douyin, Xiaohongshu, Instagram, Data Hub",
    hintZh: "抖音/小红书/TikTok/IG 数据抓取、内容数据中心",
  },
  docs_collab: {
    domain: "docs_collab",
    labelEn: "Docs & Collab",
    labelZh: "文档与协同",
    hintEn: "Feishu, Notion, spreadsheets, cloud docs, mail",
    hintZh: "飞书多维表格/云文档、Notion、表格、邮件协同",
  },
  data_analytics: {
    domain: "data_analytics",
    labelEn: "Data & SEO",
    labelZh: "数据与搜索",
    hintEn: "Plausible, GSC, keywords, web search, analytics",
    hintZh: "站点统计、SEO、关键词、网页搜索与数据抓取",
  },
  dev_infra: {
    domain: "dev_infra",
    labelEn: "Dev & Infra",
    labelZh: "开发与运维",
    hintEn: "Git/CNB, Cloudflare, SSH, browser, databases, deploy",
    hintZh: "代码托管、云服务、浏览器自动化、数据库与部署",
  },
  ai_platform: {
    domain: "ai_platform",
    labelEn: "Platform & AI",
    labelZh: "编排与平台",
    hintEn: "Botvis core orchestration, memory, vault, LLM docs",
    hintZh: "Botvis 核心编排、记忆、密钥库与模型平台",
  },
  other: {
    domain: "other",
    labelEn: "Other",
    labelZh: "其他工具",
    hintEn: "General-purpose or uncategorized MCP tools",
    hintZh: "通用或未归类 MCP 工具",
  },
};

export interface McpConnectorSourceLike {
  readonly client: string;
  readonly clientLabel: string;
  readonly configPath?: string | null | undefined;
}

export interface McpConnectorLike {
  readonly name: string;
  readonly titleEn?: string | null | undefined;
  readonly titleZh?: string | null | undefined;
  readonly descriptionEn?: string | null | undefined;
  readonly descriptionZh?: string | null | undefined;
  readonly domain: McpConnectorDomain;
  readonly domains?: ReadonlyArray<McpConnectorDomain> | undefined;
  readonly providerKind: string;
  readonly providerLabel: string;
  readonly transport: string;
  readonly endpointOrCommand?: string | null | undefined;
  readonly capabilityCode?: string | null | undefined;
  readonly toolNames: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<McpConnectorSourceLike>;
  readonly upstreamServices?:
    | ReadonlyArray<{
        readonly brand: string;
        readonly name: string;
        readonly nameZh?: string | null | undefined;
      }>
    | undefined;
  readonly customKeyPolicy?:
    | {
        readonly protocol?: string | null | undefined;
        readonly protocolLabelEn?: string | null | undefined;
        readonly protocolLabelZh?: string | null | undefined;
      }
    | null
    | undefined;
  readonly referencedByBots?:
    | ReadonlyArray<{ readonly botName: string; readonly slotKey: string }>
    | undefined;
}

export interface McpConnectorFilterCriteria {
  readonly query: string;
  readonly providerFilter: string;
  readonly sourceFilter: string;
  readonly domainFilter?: "all" | McpConnectorDomain | undefined;
  readonly onlyServerNames?: ReadonlyArray<string> | undefined;
}

export function getMcpDomainLabel(
  domain: McpConnectorDomain | null | undefined,
  locale: "en" | "zh",
): string {
  const key = domain && domain in MCP_DOMAIN_META ? domain : "other";
  const meta = MCP_DOMAIN_META[key];
  return locale === "zh" ? meta.labelZh : meta.labelEn;
}

export function inferClientSlotExpectedDomain(slotKey: string): McpConnectorDomain {
  const lower = slotKey.trim().toLowerCase();
  if (/(audio|tts|asr|stt|sfx|sound|audiogen|voice|vocal|speech)/u.test(lower)) {
    return "audio_speech";
  }
  if (/(image|img|white_background|pose_change|design|poster|photo)/u.test(lower)) {
    return "image_design";
  }
  if (/(video|media_tool|clip|jianying|subtitle)/u.test(lower)) return "video_media";
  if (/(social|asset_hub|asset|tikhub|douyin|xiaohongshu|xhs|tiktok|instagram|pah)/u.test(lower)) {
    return "social_content";
  }
  if (/(docs|doc|feishu|lark|notion|bitable|sheet|mail|email)/u.test(lower)) return "docs_collab";
  if (/(analytics|seo|search|plausible|gsc|keyword|data)/u.test(lower)) return "data_analytics";
  if (/(ssh|ops|git|code|browser|dev|infra|deploy|db|database)/u.test(lower)) return "dev_infra";
  if (/(model|llm|memory|vault|orchestr|platform)/u.test(lower)) return "ai_platform";
  return "other";
}

export function normalizeUnavailableServerNames(
  names: ReadonlyArray<string> | undefined,
): ReadonlySet<string> {
  const set = new Set<string>();
  if (!names) return set;
  for (const name of names) {
    const trimmed = name.trim().toLowerCase();
    if (trimmed) set.add(trimmed);
  }
  return set;
}

export function isConnectorUnavailableInSession(
  connector: Pick<McpConnectorLike, "name">,
  unavailableNames: ReadonlySet<string>,
): boolean {
  if (unavailableNames.size === 0) return false;
  return unavailableNames.has(connector.name.trim().toLowerCase());
}

export function sortConnectorsWithUnavailableFirst<T extends Pick<McpConnectorLike, "name">>(
  connectors: ReadonlyArray<T>,
  unavailableNames: ReadonlySet<string>,
): T[] {
  if (unavailableNames.size === 0) return [...connectors];
  const unavailable: T[] = [];
  const rest: T[] = [];
  for (const item of connectors) {
    if (isConnectorUnavailableInSession(item, unavailableNames)) {
      unavailable.push(item);
    } else {
      rest.push(item);
    }
  }
  return [...unavailable, ...rest];
}

export function filterMcpConnectors<T extends McpConnectorLike>(
  connectors: ReadonlyArray<T>,
  criteria: McpConnectorFilterCriteria,
): T[] {
  const q = criteria.query.trim().toLowerCase();
  const domainFilter = criteria.domainFilter ?? "all";
  const onlySet = normalizeUnavailableServerNames(criteria.onlyServerNames);
  return connectors.filter((item) => {
    if (onlySet.size > 0 && !isConnectorUnavailableInSession(item, onlySet)) {
      return false;
    }
    if (criteria.providerFilter !== "all" && item.providerKind !== criteria.providerFilter) {
      return false;
    }
    if (
      criteria.sourceFilter !== "all" &&
      !item.sources.some((src) => src.client === criteria.sourceFilter)
    ) {
      return false;
    }
    if (
      domainFilter !== "all" &&
      item.domain !== domainFilter &&
      !(item.domains ?? []).includes(domainFilter)
    ) {
      return false;
    }
    if (!q) return true;
    const domainMeta = MCP_DOMAIN_META[item.domain ?? "other"];
    const haystack = [
      item.name,
      item.titleEn ?? "",
      item.titleZh ?? "",
      item.descriptionEn ?? "",
      item.descriptionZh ?? "",
      item.providerLabel,
      item.domain,
      domainMeta.labelEn,
      domainMeta.labelZh,
      item.transport,
      item.endpointOrCommand ?? "",
      item.capabilityCode ?? "",
      ...item.toolNames,
      ...(item.upstreamServices ?? []).map((s) => `${s.brand} ${s.name} ${s.nameZh ?? ""}`),
      item.customKeyPolicy?.protocol ?? "",
      item.customKeyPolicy?.protocolLabelEn ?? "",
      item.customKeyPolicy?.protocolLabelZh ?? "",
      ...(item.referencedByBots ?? []).map((r) => `${r.botName} ${r.slotKey}`),
      ...item.sources.map((s) => `${s.client} ${s.clientLabel} ${s.configPath ?? ""}`),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function collectDomainCounts(
  connectors: ReadonlyArray<Pick<McpConnectorLike, "domain">>,
): Array<{ readonly domain: McpConnectorDomain; readonly count: number }> {
  const counts = new Map<McpConnectorDomain, number>();
  for (const d of MCP_CONNECTOR_DOMAINS) {
    counts.set(d, 0);
  }
  for (const item of connectors) {
    const d = item.domain ?? "other";
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  return MCP_CONNECTOR_DOMAINS.map((domain) => ({
    domain,
    count: counts.get(domain) ?? 0,
  })).filter((entry) => entry.count > 0);
}

export function parseKeyValueLines(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key) result[key] = val;
  }
  return result;
}
