import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";

export type StoreCategoryFilter =
  | "all"
  | "media"
  | "clusters"
  | "ecommerce"
  | "engineering"
  | "general";

export type StorePublisherFilter = "all" | "official" | "developer";
export type StorePublisherType = "official" | "developer";
export type StoreProtectionMode = "local_share" | "store_protected";
export type StoreLocaleScope = "current" | "all";

export interface StoreCapabilityMeta {
  readonly en: string;
  readonly zh: string;
  readonly descZh: string;
}

export const BOT_STORE_CAPABILITY_META: Readonly<Record<string, StoreCapabilityMeta>> = {
  "image.generate": {
    en: "Image Gen",
    zh: "官方生图",
    descZh: "商品主图、场景图、详情首屏视觉生成（支持官方积分或 BYOK）",
  },
  "video.generate": {
    en: "Video Gen",
    zh: "官方生视频",
    descZh: "商品图转带货短视频、质感展示镜头生成（支持官方积分或 BYOK）",
  },
  "video.parse": {
    en: "Video Parse",
    zh: "抖音/YT解析",
    descZh: "爆款视频链接解析、逐字稿与镜头节奏拆解",
  },
  "audio.vocal_separate": {
    en: "Vocal Separate",
    zh: "人声分离",
    descZh: "口播干声与背景音乐一键分离提取",
  },
  "model.standard": {
    en: "Copy & LLM",
    zh: "文案推理",
    descZh: "高转化卖点提炼、结构化方案与代码/任务推理",
  },
  "ecommerce.white_background": {
    en: "White BG",
    zh: "电商白底图",
    descZh: "商品一键去背景换纯白底图，适配主图规范",
  },
  "ecommerce.pose_change": {
    en: "Pose Change",
    zh: "模特换姿",
    descZh: "商品穿戴与模特姿势多角度生成",
  },
  "audio.tts": {
    en: "Voiceover TTS",
    zh: "旁白配音",
    descZh: "中英文旁白配音合成与人声节奏校准",
  },
};

export interface StoreStarterPromptLike {
  readonly label: string;
  readonly prompt: string;
}

export interface StoreDemoVideoChapterLike {
  readonly timeLabel: string;
  readonly title: string;
  readonly description: string;
  readonly capability?: string | undefined;
}

export interface StoreDemoVideoLike {
  readonly url: string | null;
  readonly posterUrl: string | null;
  readonly durationSec?: number | undefined;
  readonly title?: string | undefined;
  readonly summary?: string | undefined;
  readonly chapters?: ReadonlyArray<StoreDemoVideoChapterLike> | undefined;
}

export interface StoreCapabilityDetailLike {
  readonly code: string;
  readonly slotKey: string;
  readonly label: string;
  readonly description: string;
  readonly required: boolean;
}

export interface StoreClusterMemberLike {
  readonly templateId: string;
  readonly name: string;
  readonly roleLabel: string;
  readonly avatar: string;
  readonly order: number;
  readonly responsibility: string;
  readonly handoffTo?: string | undefined;
  readonly linkedCapabilities?: ReadonlyArray<string> | undefined;
}

export interface CloudStoreListingLike {
  readonly id: string;
  readonly slug: string;
  readonly authorUserId?: string | undefined;
  readonly authorName: string;
  readonly name: string;
  readonly customRoleLabel: string;
  readonly avatar: string;
  readonly category: string;
  readonly kind: "single" | "cluster";
  readonly description: string;
  readonly overview?: string | undefined;
  readonly latestVersion: string;
  readonly status: string;
  readonly publisherType?: StorePublisherType | undefined;
  readonly distributionMode?: string | undefined;
  readonly licenseType?: string | undefined;
  readonly protectionMode?: StoreProtectionMode | undefined;
  readonly reviewStatus?: string | undefined;
  readonly reviewNote?: string | null | undefined;
  readonly pendingVersion?: string | null | undefined;
  readonly latestVersionReviewStatus?: string | undefined;
  readonly manifest?: Readonly<Record<string, unknown>> | undefined;
  readonly os?: ReadonlyArray<string> | undefined;
  readonly recommendedModelTier?: string | undefined;
  readonly securityBadge?: string | undefined;
  readonly securityAudit?: Readonly<Record<string, unknown>> | undefined;
  readonly telemetryStats?: Readonly<Record<string, unknown>> | undefined;
  readonly templatePayload?: Readonly<Record<string, unknown>> | undefined;
  readonly installCount: number;
  readonly isOwner: boolean;
  readonly createdAt?: string | undefined;
  readonly updatedAt: string;
}

export interface StoreCatalogItem {
  readonly id: string;
  readonly kind: "bot" | "cluster";
  readonly name: string;
  readonly customRoleLabel: string;
  readonly avatar: string;
  readonly description: string;
  readonly overview: string;
  readonly highlights: ReadonlyArray<string>;
  readonly instructions: string;
  readonly chatIntro?: string | undefined;
  readonly starterPrompts?: ReadonlyArray<StoreStarterPromptLike> | undefined;
  readonly category: "media" | "ecommerce" | "engineering" | "general";
  readonly linkedCapabilities?: ReadonlyArray<string> | undefined;
  readonly capabilityDetails?: ReadonlyArray<StoreCapabilityDetailLike> | undefined;
  readonly availableLocales?: ReadonlyArray<string> | undefined;
  readonly searchKeywords?: ReadonlyArray<string> | undefined;
  readonly clusterMembers?: ReadonlyArray<StoreClusterMemberLike> | undefined;
  readonly demoVideo?: StoreDemoVideoLike | undefined;
  readonly defaultProvider: string;
  readonly defaultModel: string;
  readonly toolWhitelist: ReadonlyArray<string>;
  readonly suggestedTags: ReadonlyArray<string>;
  readonly source: "cloud" | "builtin";
  readonly storeListingId: string;
  readonly storeSlug: string;
  readonly version: string;
  readonly authorName: string;
  readonly isOwner: boolean;
  readonly installCount: number;
  readonly updatedAt: string;
  readonly publisherType?: StorePublisherType | undefined;
  readonly protectionMode: StoreProtectionMode;
  readonly licenseType?: string | undefined;
  readonly listingStatus?: string | undefined;
  readonly reviewStatus?: string | undefined;
  readonly reviewNote?: string | null | undefined;
  readonly pendingVersion?: string | null | undefined;
}

export interface StoreInstalledPackLike {
  readonly memberMap?:
    | Readonly<
        Record<string, { readonly botId: string; readonly upstreamRemoved?: boolean | undefined }>
      >
    | undefined;
  readonly packInstanceId: string;
  readonly slug: string;
  readonly listingId: string | null;
  readonly version: string;
  readonly detached: boolean;
  readonly installChannel?: string | undefined;
}

export interface StoreInstalledLinkLike {
  readonly botId: string;
  readonly role: string;
  readonly slug: string;
  readonly version: string;
}

export interface StoreUpdatePlanCheckLike {
  readonly detached?: boolean | undefined;
  readonly conflicts: ReadonlyArray<unknown>;
  readonly structuralChanges: {
    readonly requiresExplicitConfirm: boolean;
  };
  readonly targetManifest?:
    | {
        readonly dataModels?: ReadonlyArray<unknown> | undefined;
      }
    | undefined;
}

export type StoreUpdateTarget<TPack extends StoreInstalledPackLike = StoreInstalledPackLike> =
  | { readonly kind: "pack"; readonly pack: TPack }
  | { readonly kind: "legacy_link"; readonly slug: string; readonly botId: string };

export interface StoreItemInstallState<
  TPack extends StoreInstalledPackLike = StoreInstalledPackLike,
  TLink extends StoreInstalledLinkLike = StoreInstalledLinkLike,
> {
  readonly matchingPack: TPack | null;
  readonly installedCloudLink: TLink | null;
  readonly installedVersion: string | null;
  readonly isDetached: boolean;
  readonly hasUpdate: boolean;
  readonly updateTarget: StoreUpdateTarget<TPack> | null;
}

export interface CloudListingSkillSummary {
  readonly name: string;
  readonly path: string;
  readonly description: string;
  readonly owner: string;
}

export interface CloudListingScheduleSummary {
  readonly name: string;
  readonly cron: string;
  readonly timezone: string;
  readonly description: string;
  readonly pausedByDefault: boolean;
  readonly owner: string;
}

export interface CloudListingQuickCommandSummary {
  readonly label: string;
  readonly command: string;
  readonly description: string;
  readonly owner: string;
}

export interface CloudListingKnowledgeSeedSummary {
  readonly title: string;
  readonly topics: string[];
  readonly recallMode: string;
  readonly owner: string;
}

export interface CloudListingConnectorSummary {
  readonly id: string;
  readonly provider: string;
  readonly name: string;
  readonly required: boolean;
  readonly description: string;
  readonly scopes: string[];
  readonly transport: string;
}

export interface CloudListingEmbeddedSystemSummary {
  readonly slug: string;
  readonly name: string;
  readonly stack: string;
  readonly schemaName: string;
  readonly healthPath: string;
  readonly mcpPath: string;
  readonly lanExposed: boolean;
  readonly distributionMode: string;
  readonly description: string;
}

export interface CloudListingWebhookSummary {
  readonly logicalKey: string;
  readonly name: string;
  readonly concurrency: string;
  readonly description: string;
  readonly pausedByDefault: boolean;
  readonly owner: string;
}

export interface CloudListingExposedApiSummary {
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly protocol: string;
  readonly auth: string;
  readonly description: string;
}

export interface CloudListingMemberSummary {
  readonly logicalKey: string;
  readonly name: string;
  readonly role: string;
  readonly avatar: string;
  readonly recommendedModelTier: string;
  readonly defaultPermissionMode: string;
  readonly isCoordinator: boolean;
}

export interface CloudListingTopologyEdgeSummary {
  readonly from: string;
  readonly to: string;
  readonly relation: string;
  readonly description: string;
}

export interface CloudListingSecurityAuditSummary {
  readonly riskLevel: string;
  readonly badge: string;
  readonly summary: string;
  readonly scannedAt: string | null;
  readonly findingsCount: number;
}

export interface CloudListingTelemetrySummary {
  readonly totalEvents: number;
  readonly successRate: number;
}

export interface CloudListingDataModelSummary {
  readonly name: string;
  readonly displayName: string;
  readonly description: string;
}

export interface CloudListingDetailMeta {
  readonly os: string[];
  readonly recommendedModelTier: string;
  readonly securityAudit: CloudListingSecurityAuditSummary;
  readonly telemetry: CloudListingTelemetrySummary;
  readonly topologyMode: string;
  readonly members: CloudListingMemberSummary[];
  readonly edges: CloudListingTopologyEdgeSummary[];
  readonly skills: CloudListingSkillSummary[];
  readonly schedules: CloudListingScheduleSummary[];
  readonly quickCommands: CloudListingQuickCommandSummary[];
  readonly knowledgeSeeds: CloudListingKnowledgeSeedSummary[];
  readonly connectors: CloudListingConnectorSummary[];
  readonly embeddedSystems: CloudListingEmbeddedSystemSummary[];
  readonly dataModels: CloudListingDataModelSummary[];
  readonly webhooks: CloudListingWebhookSummary[];
  readonly exposedApis: CloudListingExposedApiSummary[];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function uniqueStrings(values: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeStarterPrompts(raw: unknown): StoreStarterPromptLike[] {
  if (!Array.isArray(raw)) return [];
  const out: StoreStarterPromptLike[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      const prompt = item.trim();
      out.push({
        label: prompt.length > 28 ? `${prompt.slice(0, 28)}…` : prompt,
        prompt,
      });
    } else if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      const prompt = typeof rec.prompt === "string" ? rec.prompt.trim() : "";
      if (!prompt) continue;
      const label =
        typeof rec.label === "string" && rec.label.trim()
          ? rec.label.trim()
          : prompt.length > 28
            ? `${prompt.slice(0, 28)}…`
            : prompt;
      out.push({ label, prompt });
    }
  }
  return out;
}

function normalizeDemoVideo(raw: unknown): StoreDemoVideoLike | undefined {
  const rec = asRecord(raw);
  const url = typeof rec.url === "string" && rec.url.trim() ? rec.url.trim() : null;
  const posterUrl =
    typeof rec.posterUrl === "string" && rec.posterUrl.trim() ? rec.posterUrl.trim() : null;
  const chapters = Array.isArray(rec.chapters)
    ? rec.chapters
        .map((entry) => {
          const ch = asRecord(entry);
          const title = typeof ch.title === "string" ? ch.title.trim() : "";
          const description =
            typeof ch.description === "string"
              ? ch.description.trim()
              : typeof ch.summary === "string"
                ? ch.summary.trim()
                : "";
          if (!title) return null;
          const startSec =
            typeof ch.startSec === "number" && Number.isFinite(ch.startSec) ? ch.startSec : 0;
          const timeLabel =
            typeof ch.timeLabel === "string" && ch.timeLabel.trim()
              ? ch.timeLabel.trim()
              : `${String(Math.floor(startSec / 60)).padStart(2, "0")}:${String(startSec % 60).padStart(2, "0")}`;
          return {
            timeLabel,
            title,
            description,
            ...(typeof ch.capability === "string" && ch.capability.trim()
              ? { capability: ch.capability.trim() }
              : {}),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
    : [];

  if (!url && !posterUrl && chapters.length === 0) return undefined;
  return {
    url,
    posterUrl,
    ...(typeof rec.durationSec === "number" ? { durationSec: rec.durationSec } : {}),
    ...(typeof rec.title === "string" && rec.title.trim() ? { title: rec.title.trim() } : {}),
    ...(typeof rec.summary === "string" && rec.summary.trim()
      ? { summary: rec.summary.trim() }
      : {}),
    ...(chapters.length > 0 ? { chapters } : {}),
  };
}

function mergeDemoVideos(
  baseDemo: StoreDemoVideoLike | undefined,
  locDemo: StoreDemoVideoLike | undefined,
): StoreDemoVideoLike | undefined {
  if (!baseDemo && !locDemo) return undefined;
  return {
    url: locDemo?.url || baseDemo?.url || null,
    posterUrl: locDemo?.posterUrl || baseDemo?.posterUrl || null,
    durationSec: locDemo?.durationSec ?? baseDemo?.durationSec,
    title: locDemo?.title || baseDemo?.title,
    summary: locDemo?.summary || baseDemo?.summary,
    chapters:
      locDemo?.chapters && locDemo.chapters.length > 0
        ? locDemo.chapters
        : (baseDemo?.chapters ?? []),
  };
}

const CJK_CHAR_RE = /[\u4e00-\u9fff]/u;

export function normalizeStoreLocale(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase().replace(/_/gu, "-");
  if (lower === "zh" || lower.startsWith("zh-")) return "zh";
  if (lower === "en" || lower.startsWith("en-")) return "en";
  if (lower === "pt-br") return "pt-BR";
  return lower.split("-")[0] ?? lower;
}

export function matchesStoreLocale(
  availableLocales: ReadonlyArray<string> | undefined,
  activeLocale: string,
): boolean {
  if (!availableLocales || availableLocales.length === 0) return true;
  const target = normalizeStoreLocale(activeLocale);
  if (!target) return true;
  return availableLocales.some((loc) => normalizeStoreLocale(loc) === target);
}

const LOCALE_NAME_MAP: Readonly<Record<string, { readonly en: string; readonly zh: string }>> = {
  zh: { en: "Chinese", zh: "中文" },
  en: { en: "English", zh: "英文" },
  ja: { en: "Japanese", zh: "日文" },
  ko: { en: "Korean", zh: "韩文" },
  es: { en: "Spanish", zh: "西班牙语" },
  fr: { en: "French", zh: "法语" },
  de: { en: "German", zh: "德语" },
  ru: { en: "Russian", zh: "俄语" },
  "pt-BR": { en: "Portuguese", zh: "葡萄牙语" },
  sv: { en: "Swedish", zh: "瑞典语" },
};

export function formatStoreLocalesLabel(
  availableLocales: ReadonlyArray<string> | undefined,
  uiLocale: "en" | "zh",
): string {
  const normalized = uniqueStrings((availableLocales ?? []).map(normalizeStoreLocale));
  if (normalized.length === 0) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- bilingual zh/en store locale formatter
    return uiLocale === "zh" ? "多语言" : "Multilingual";
  }
  if (normalized.length === 1) {
    const code = normalized[0]!;
    const meta = LOCALE_NAME_MAP[code];
    if (uiLocale === "zh") {
      return meta ? `仅${meta.zh}` : `仅 ${code.toUpperCase()}`;
    }
    // oxlint-disable-next-line t3code/no-untranslated-copy -- bilingual zh/en store locale formatter
    return meta ? `${meta.en} Only` : `${code.toUpperCase()} Only`;
  }
  if (normalized.length === 2 && normalized.includes("zh") && normalized.includes("en")) {
    return uiLocale === "zh" ? "中 / 英" : "EN / ZH";
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- bilingual zh/en store locale formatter
  return uiLocale === "zh" ? `${normalized.length} 种语言` : `${normalized.length} Languages`;
}

export interface StoreCatalogFilterableItem {
  readonly id: string;
  readonly kind?: "bot" | "cluster" | undefined;
  readonly name: string;
  readonly customRoleLabel: string;
  readonly description: string;
  readonly overview?: string | undefined;
  readonly category?: string | undefined;
  readonly availableLocales?: ReadonlyArray<string> | undefined;
  readonly searchKeywords?: ReadonlyArray<string> | undefined;
  readonly suggestedTags?: ReadonlyArray<string> | undefined;
  readonly source?: "cloud" | "builtin" | undefined;
  readonly storeSlug?: string | undefined;
  readonly authorName?: string | undefined;
  readonly publisherType?: StorePublisherType | undefined;
}

export function resolveStorePublisherType(
  item: Pick<StoreCatalogFilterableItem, "source" | "publisherType" | "authorName">,
): StorePublisherType {
  if (item.publisherType === "official") return "official";
  if (item.publisherType === "developer") return "developer";
  if (item.source !== "cloud") return "official";
  if (item.authorName === "Botvis Official") return "official";
  return "developer";
}

export function resolveStoreProtectionMode(
  item: Pick<StoreCatalogItem, "source" | "protectionMode">,
): StoreProtectionMode {
  if (item.protectionMode === "store_protected") return "store_protected";
  if (item.protectionMode === "local_share") return "local_share";
  return item.source === "cloud" ? "store_protected" : "local_share";
}

function matchesStorePublisherFilter(
  item: Pick<StoreCatalogFilterableItem, "source" | "publisherType" | "authorName">,
  filter: StorePublisherFilter,
): boolean {
  if (filter === "all") return true;
  return resolveStorePublisherType(item) === filter;
}

export function resolveStoreTemplateCategory(tpl: {
  readonly id: string;
  readonly category?: string | undefined;
}): Exclude<StoreCategoryFilter, "all" | "clusters"> {
  if (tpl.category === "media") return "media";
  if (tpl.category === "ecommerce" || tpl.id.startsWith("tpl-ecom-") || tpl.id.includes("ecom")) {
    return "ecommerce";
  }
  if (tpl.category === "engineering") return "engineering";
  return "general";
}

export function normalizeCloudListingToStoreItem(
  listing: CloudStoreListingLike,
  locale: string = "zh",
): StoreCatalogItem {
  const payload = asRecord(listing.templatePayload);
  const manifest = asRecord(
    listing.manifest ?? (payload.schemaVersion === 2 ? payload : payload.manifest),
  );

  const rawI18n = asRecord(manifest.i18n ?? payload.i18n);
  const localizedByCode = new Map<string, Record<string, unknown>>();
  for (const [key, val] of Object.entries(rawI18n)) {
    const rec = asRecord(val);
    if (
      (typeof rec.name === "string" && rec.name.trim()) ||
      (typeof rec.description === "string" && rec.description.trim())
    ) {
      const code = normalizeStoreLocale(key);
      if (code && !localizedByCode.has(code)) {
        localizedByCode.set(code, rec);
      }
    }
  }

  const explicitLocales = Array.isArray(manifest.supportedLocales)
    ? manifest.supportedLocales
    : Array.isArray(payload.supportedLocales)
      ? payload.supportedLocales
      : [];
  const availableLocales = uniqueStrings([
    ...explicitLocales
      .filter((item): item is string => typeof item === "string")
      .map(normalizeStoreLocale),
    ...localizedByCode.keys(),
  ]);
  if (availableLocales.length === 0) {
    availableLocales.push(CJK_CHAR_RE.test(`${listing.name} ${listing.description}`) ? "zh" : "en");
  }

  const normalizedActiveLocale = normalizeStoreLocale(locale) || "zh";
  const locEn = localizedByCode.get("en") ?? asRecord(rawI18n.en);
  const locZh = localizedByCode.get("zh") ?? asRecord(rawI18n.zh);
  const firstLocalized = localizedByCode.values().next().value ?? {};
  const activeLoc =
    localizedByCode.get(normalizedActiveLocale) ??
    (normalizedActiveLocale === "zh"
      ? (localizedByCode.get("en") ?? firstLocalized)
      : (localizedByCode.get("zh") ?? firstLocalized));
  const activeCapLabels = asRecord(activeLoc.capabilityLabels);

  const rawCapabilitySlots = Array.isArray(manifest.capabilitySlots)
    ? manifest.capabilitySlots
    : Array.isArray(payload.capabilitySlots)
      ? payload.capabilitySlots
      : [];
  const slotKeyToCapability = new Map<string, string>();
  const capabilityCodesFromSlots: string[] = [];
  const capabilityDetails: StoreCapabilityDetailLike[] = [];

  for (const item of rawCapabilitySlots) {
    const rec = asRecord(item);
    const code =
      typeof rec.preferredCapabilityCode === "string" && rec.preferredCapabilityCode.trim()
        ? rec.preferredCapabilityCode.trim()
        : typeof rec.capability === "string" && rec.capability.trim()
          ? rec.capability.trim()
          : "";
    const key =
      typeof rec.slotKey === "string" && rec.slotKey.trim()
        ? rec.slotKey.trim()
        : typeof rec.key === "string" && rec.key.trim()
          ? rec.key.trim()
          : code;
    if (key && code) {
      slotKeyToCapability.set(key, code);
    }
    if (code) {
      capabilityCodesFromSlots.push(code);
      const locCap = asRecord(activeCapLabels[key] ?? activeCapLabels[code]);
      const label =
        (typeof locCap.label === "string" && locCap.label.trim()) ||
        (typeof rec.label === "string" && rec.label.trim()) ||
        code;
      const description =
        (typeof locCap.description === "string" && locCap.description.trim()) ||
        (typeof rec.description === "string" && rec.description.trim()) ||
        "";
      capabilityDetails.push({
        code,
        slotKey: key || code,
        label,
        description,
        required: rec.required !== false,
      });
    }
  }

  const rawLinkedFromPayload = Array.isArray(payload.linkedCapabilities)
    ? payload.linkedCapabilities.filter((item): item is string => typeof item === "string")
    : [];
  const linkedCapabilities = uniqueStrings([...capabilityCodesFromSlots, ...rawLinkedFromPayload]);

  const rawBots = Array.isArray(manifest.bots)
    ? manifest.bots
    : Array.isArray(payload.bots)
      ? payload.bots
      : [];
  const isCluster = listing.kind === "cluster" || rawBots.length > 1;

  const rawEdges = Array.isArray(asRecord(manifest.topology).edges)
    ? (asRecord(manifest.topology).edges as unknown[])
    : Array.isArray(manifest.topology)
      ? (manifest.topology as unknown[])
      : [];
  const handoffByFromKey = new Map<string, string>();
  for (const item of rawEdges) {
    const rec = asRecord(item);
    const from = typeof rec.from === "string" ? rec.from.trim() : "";
    const label =
      typeof rec.description === "string" && rec.description.trim()
        ? rec.description.trim()
        : typeof rec.label === "string" && rec.label.trim()
          ? rec.label.trim()
          : typeof rec.relation === "string" && rec.relation.trim()
            ? rec.relation.trim()
            : "";
    if (from && label && !handoffByFromKey.has(from)) {
      handoffByFromKey.set(from, label);
    }
  }

  const clusterMembers: StoreClusterMemberLike[] | undefined =
    isCluster && rawBots.length > 0
      ? rawBots.map((entry, idx) => {
          const rec = asRecord(entry);
          const logicalKey =
            typeof rec.logicalKey === "string" && rec.logicalKey.trim()
              ? rec.logicalKey.trim()
              : `member_${idx + 1}`;
          const memberCaps = uniqueStrings(
            (Array.isArray(rec.capabilitySlots)
              ? rec.capabilitySlots
              : Array.isArray(rec.capabilitySlotKeys)
                ? rec.capabilitySlotKeys
                : Array.isArray(rec.linkedCapabilities)
                  ? rec.linkedCapabilities
                  : []
            )
              .filter((x): x is string => typeof x === "string")
              .map((k) => slotKeyToCapability.get(k) ?? k),
          );
          return {
            templateId: `${listing.slug}:${logicalKey}`,
            name:
              typeof rec.name === "string" && rec.name.trim()
                ? rec.name.trim()
                : `${listing.name} #${idx + 1}`,
            roleLabel:
              typeof rec.customRoleLabel === "string" && rec.customRoleLabel.trim()
                ? rec.customRoleLabel.trim()
                : typeof rec.role === "string" && rec.role.trim()
                  ? rec.role.trim()
                  : // oxlint-disable-next-line t3code/no-untranslated-copy -- fallback role name for untitled catalog member
                    listing.customRoleLabel || "Bot",
            avatar:
              typeof rec.avatar === "string" && rec.avatar.trim()
                ? rec.avatar.trim()
                : listing.avatar || "sparkles",
            order: typeof rec.order === "number" ? rec.order : idx + 1,
            responsibility:
              typeof rec.responsibility === "string" && rec.responsibility.trim()
                ? rec.responsibility.trim()
                : typeof rec.description === "string" && rec.description.trim()
                  ? rec.description.trim()
                  : typeof rec.role === "string" && rec.role.trim()
                    ? rec.role.trim()
                    : listing.description,
            handoffTo:
              typeof rec.handoffTo === "string" && rec.handoffTo.trim()
                ? rec.handoffTo.trim()
                : handoffByFromKey.get(logicalKey),
            ...(memberCaps.length > 0 ? { linkedCapabilities: memberCaps } : {}),
          };
        })
      : undefined;

  const firstBot = rawBots.length > 0 ? asRecord(rawBots[0]) : {};
  const locHighlights = Array.isArray(activeLoc.highlights)
    ? activeLoc.highlights.filter((item): item is string => typeof item === "string")
    : [];
  const highlights = uniqueStrings(
    locHighlights.length > 0
      ? locHighlights
      : [
          ...(Array.isArray(payload.highlights)
            ? payload.highlights.filter((item): item is string => typeof item === "string")
            : []),
          ...(Array.isArray(manifest.highlights)
            ? manifest.highlights.filter((item): item is string => typeof item === "string")
            : []),
          ...(Array.isArray(firstBot.skills)
            ? firstBot.skills
                .map((sk) => {
                  const s = asRecord(sk);
                  const name = typeof s.name === "string" ? s.name.trim() : "";
                  const desc = typeof s.description === "string" ? s.description.trim() : "";
                  return name && desc ? `${name}：${desc}` : name;
                })
                .filter(Boolean)
            : []),
        ],
  );

  const suggestedTags = uniqueStrings([
    ...(Array.isArray(manifest.tags)
      ? manifest.tags.filter((item): item is string => typeof item === "string")
      : []),
    ...(Array.isArray(payload.suggestedTags)
      ? payload.suggestedTags.filter((item): item is string => typeof item === "string")
      : []),
  ]);

  const starterPrompts = normalizeStarterPrompts(
    Array.isArray(activeLoc.starterPrompts) && activeLoc.starterPrompts.length > 0
      ? activeLoc.starterPrompts
      : (firstBot.starterPrompts ?? payload.starterPrompts),
  );
  const demoVideo = mergeDemoVideos(
    normalizeDemoVideo(manifest.demoVideo ?? payload.demoVideo),
    normalizeDemoVideo(activeLoc.demoVideo),
  );

  const localizedName =
    (typeof activeLoc.name === "string" && activeLoc.name.trim()) || listing.name;
  const localizedRole =
    (typeof activeLoc.customRoleLabel === "string" && activeLoc.customRoleLabel.trim()) ||
    listing.customRoleLabel ||
    "Cloud Bot";
  const localizedDescription = normalizeStoreSingleLineText(
    (typeof activeLoc.description === "string" && activeLoc.description.trim()) ||
      listing.description,
  );
  const localizedOverview = normalizeStoreTextNewlines(
    (typeof activeLoc.overview === "string" && activeLoc.overview.trim()) ||
      listing.overview ||
      localizedDescription,
  );

  const searchKeywords = uniqueStrings([
    listing.name,
    listing.customRoleLabel,
    listing.description,
    typeof locEn.name === "string" ? locEn.name : "",
    typeof locEn.customRoleLabel === "string" ? locEn.customRoleLabel : "",
    typeof locEn.description === "string" ? locEn.description : "",
    typeof locZh.name === "string" ? locZh.name : "",
    typeof locZh.customRoleLabel === "string" ? locZh.customRoleLabel : "",
    typeof locZh.description === "string" ? locZh.description : "",
    ...capabilityDetails.flatMap((c) => [c.code, c.label, c.description]),
  ]);

  return {
    id: `cloud:${listing.slug}`,
    kind: isCluster ? "cluster" : "bot",
    name: localizedName,
    customRoleLabel: localizedRole,
    avatar: listing.avatar || "sparkles",
    description: localizedDescription,
    overview: localizedOverview,
    highlights,
    instructions:
      typeof payload.instructions === "string" && payload.instructions.trim()
        ? payload.instructions
        : localizedDescription,
    chatIntro:
      typeof payload.chatIntro === "string"
        ? payload.chatIntro
        : typeof firstBot.chatIntro === "string"
          ? firstBot.chatIntro
          : undefined,
    ...(starterPrompts.length > 0 ? { starterPrompts } : {}),
    category:
      listing.category === "ecommerce" ||
      listing.category === "engineering" ||
      listing.category === "media"
        ? listing.category
        : "general",
    ...(linkedCapabilities.length > 0 ? { linkedCapabilities } : {}),
    ...(capabilityDetails.length > 0 ? { capabilityDetails } : {}),
    ...(availableLocales.length > 0 ? { availableLocales } : {}),
    ...(searchKeywords.length > 0 ? { searchKeywords } : {}),
    ...(clusterMembers ? { clusterMembers } : {}),
    ...(demoVideo ? { demoVideo } : {}),
    defaultProvider:
      typeof payload.defaultProvider === "string" ? payload.defaultProvider : "codex",
    defaultModel: typeof payload.defaultModel === "string" ? payload.defaultModel : "",
    toolWhitelist: Array.isArray(payload.toolWhitelist)
      ? payload.toolWhitelist.filter((item): item is string => typeof item === "string")
      : [],
    suggestedTags,
    source: "cloud",
    storeListingId: listing.id,
    storeSlug: listing.slug,
    version: listing.latestVersion,
    authorName: listing.authorName,
    isOwner: listing.isOwner,
    installCount: listing.installCount,
    updatedAt: listing.updatedAt,
    publisherType: listing.publisherType,
    protectionMode: listing.protectionMode ?? "store_protected",
    licenseType: listing.licenseType,
    listingStatus: listing.status,
    reviewStatus: listing.reviewStatus,
    reviewNote: listing.reviewNote,
    pendingVersion: listing.pendingVersion,
  };
}

export function getPendingStoreUpdates<T extends { readonly id: string }>(
  items: readonly T[],
  states: ReadonlyMap<string, Pick<StoreItemInstallState, "hasUpdate" | "installedVersion">>,
) {
  return items.flatMap((item) => {
    const state = states.get(item.id);
    return state?.hasUpdate ? [{ item, installedVersion: state.installedVersion }] : [];
  });
}

export function filterStoreCatalogItems<T extends StoreCatalogFilterableItem>(
  items: ReadonlyArray<T>,
  params: {
    readonly category: StoreCategoryFilter;
    readonly publisherFilter: StorePublisherFilter;
    readonly localeScope: StoreLocaleScope;
    readonly activeLocale: "en" | "zh";
    readonly query: string;
    readonly updatesOnly?: boolean | undefined;
    readonly hasUpdate?: ((item: T) => boolean) | undefined;
  },
): T[] {
  const q = params.query.trim().toLowerCase();
  const updatesOnly = Boolean(params.updatesOnly);
  return items.filter((tpl) => {
    if (updatesOnly && !params.hasUpdate?.(tpl)) {
      return false;
    }
    if (
      !updatesOnly &&
      params.localeScope === "current" &&
      !matchesStoreLocale(tpl.availableLocales, params.activeLocale)
    ) {
      return false;
    }
    if (!matchesStorePublisherFilter(tpl, params.publisherFilter)) return false;
    if (params.category === "clusters") {
      if (tpl.kind !== "cluster") return false;
    } else if (params.category !== "all") {
      const cat = resolveStoreTemplateCategory(tpl);
      if (cat !== params.category) return false;
    }
    if (!q) return true;
    const hay = [
      tpl.name,
      tpl.customRoleLabel,
      tpl.description,
      tpl.overview ?? "",
      tpl.authorName ?? "",
      tpl.storeSlug ?? "",
      ...(tpl.suggestedTags ?? []),
      ...(tpl.searchKeywords ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

export interface PickRecommendedStoreAppsOptions {
  readonly locale?: string | undefined;
  readonly limit?: number | undefined;
  readonly excludeSlugs?: ReadonlySet<string> | ReadonlyArray<string> | undefined;
}

const EXCLUDED_RECOMMENDATION_STATUSES = new Set([
  "unpublished",
  "deleted",
  "archived",
  "rejected",
  "suspended",
  "draft",
]);

/**
 * Selects up to `limit` published cloud Store apps for new-user onboarding.
 * Prioritizes apps matching the active locale, official apps, and higher
 * install counts. Never fabricates placeholder items when the catalog is empty.
 */
export function pickRecommendedStoreApps(
  listings: ReadonlyArray<CloudStoreListingLike>,
  options: PickRecommendedStoreAppsOptions = {},
): ReadonlyArray<StoreCatalogItem> {
  const limit = Math.max(0, options.limit ?? 3);
  if (limit === 0 || listings.length === 0) return [];

  const locale = options.locale ?? "en";
  const excluded = new Set<string>();
  if (options.excludeSlugs) {
    for (const slug of options.excludeSlugs) {
      const normalized = slug.trim().toLowerCase();
      if (normalized) excluded.add(normalized);
    }
  }

  const seenSlugs = new Set<string>();
  const candidates: StoreCatalogItem[] = [];
  for (const listing of listings) {
    const status = (listing.status ?? "").trim().toLowerCase();
    if (status && EXCLUDED_RECOMMENDATION_STATUSES.has(status)) continue;
    const reviewStatus = (listing.reviewStatus ?? "").trim().toLowerCase();
    if (reviewStatus === "rejected" || reviewStatus === "suspended") continue;

    const item = normalizeCloudListingToStoreItem(listing, locale);
    const slugKey = item.storeSlug.trim().toLowerCase();
    if (!slugKey || excluded.has(slugKey) || seenSlugs.has(slugKey)) continue;
    seenSlugs.add(slugKey);
    candidates.push(item);
  }

  return [...candidates]
    .sort((a, b) => {
      const aLocaleMatch = matchesStoreLocale(a.availableLocales, locale) ? 1 : 0;
      const bLocaleMatch = matchesStoreLocale(b.availableLocales, locale) ? 1 : 0;
      if (aLocaleMatch !== bLocaleMatch) return bLocaleMatch - aLocaleMatch;

      const aOfficial = resolveStorePublisherType(a) === "official" ? 1 : 0;
      const bOfficial = resolveStorePublisherType(b) === "official" ? 1 : 0;
      if (aOfficial !== bOfficial) return bOfficial - aOfficial;

      if (a.installCount !== b.installCount) return b.installCount - a.installCount;

      const timeDiff = (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
      if (timeDiff !== 0) return timeDiff;

      return a.name.localeCompare(b.name);
    })
    .slice(0, limit);
}

function isDevLocalStorePack(
  pack: Pick<StoreInstalledPackLike, "packInstanceId" | "installChannel">,
): boolean {
  return pack.installChannel === "dev_local" || pack.packInstanceId.trim().startsWith("dev:");
}

function matchesStorePackIdentity(
  item: Pick<StoreCatalogItem, "source" | "storeSlug" | "storeListingId">,
  pack: Pick<StoreInstalledPackLike, "slug" | "listingId">,
): boolean {
  const slug = item.storeSlug?.trim();
  const listingId = item.storeListingId?.trim();
  if (!slug && !listingId) return false;
  return (
    (Boolean(slug) && pack.slug === slug) || (Boolean(listingId) && pack.listingId === listingId)
  );
}

export function findMatchingInstalledStorePack<T extends StoreInstalledPackLike>(
  item: Pick<StoreCatalogItem, "source" | "storeSlug" | "storeListingId">,
  installedPacks: ReadonlyArray<T>,
): T | null {
  if (item.source !== "cloud") return null;
  return (
    installedPacks.find(
      (pack) =>
        !pack.detached && !isDevLocalStorePack(pack) && matchesStorePackIdentity(item, pack),
    ) ?? null
  );
}

function hasDetachedInstalledStorePack<T extends StoreInstalledPackLike>(
  item: Pick<StoreCatalogItem, "source" | "storeSlug" | "storeListingId">,
  installedPacks: ReadonlyArray<T>,
): boolean {
  if (item.source !== "cloud") return false;
  return installedPacks.some(
    (pack) => pack.detached && !isDevLocalStorePack(pack) && matchesStorePackIdentity(item, pack),
  );
}

/**
 * Resolves unified installation and update state for a store item across PC and mobile.
 * - Ignores `dev_local` sideloaded packs so production store state stays isolated.
 * - Suppresses update prompts when a matching pack is explicitly detached from upstream.
 * - Supports both Pack v2 (`pack`) and legacy installed bots (`legacy_link`) as direct update targets.
 */
export function resolveStoreItemInstallState<
  TPack extends StoreInstalledPackLike,
  TLink extends StoreInstalledLinkLike,
>(params: {
  readonly item: Pick<StoreCatalogItem, "source" | "storeSlug" | "storeListingId" | "version">;
  readonly installedPacks: ReadonlyArray<TPack>;
  readonly installedCloudLink?: TLink | null | undefined;
}): StoreItemInstallState<TPack, TLink> {
  const { item, installedPacks } = params;
  const matchingPack = findMatchingInstalledStorePack(item, installedPacks);
  const isDetached = !matchingPack && hasDetachedInstalledStorePack(item, installedPacks);
  const installedCloudLink =
    item.source === "cloud" && params.installedCloudLink?.role === "installed"
      ? params.installedCloudLink
      : null;

  const installedVersion =
    matchingPack?.version ?? (isDetached ? null : (installedCloudLink?.version ?? null));
  const hasUpdate =
    item.source === "cloud" && !isDetached && storeUpdateAvailable(installedVersion, item.version);

  let updateTarget: StoreUpdateTarget<TPack> | null = null;
  if (hasUpdate) {
    if (matchingPack) {
      updateTarget = { kind: "pack", pack: matchingPack };
    } else if (installedCloudLink && item.storeSlug?.trim()) {
      updateTarget = {
        kind: "legacy_link",
        slug: item.storeSlug.trim(),
        botId: installedCloudLink.botId,
      };
    }
  }

  return {
    matchingPack,
    installedCloudLink,
    installedVersion,
    isDetached,
    hasUpdate,
    updateTarget,
  };
}

/**
 * Returns true when a planned Bot Pack update has no merge conflicts, no structural/permission
 * changes requiring explicit user approval, and no Data Hub model changes — meaning it can be
 * applied directly on a single Update click (with automatic rollback snapshot).
 */
export function canDirectApplyBotPackUpdate(
  plan: StoreUpdatePlanCheckLike,
  currentDataModels?: ReadonlyArray<unknown> | undefined,
): boolean {
  if (plan.detached) return false;
  if (plan.conflicts.length > 0) return false;
  if (plan.structuralChanges.requiresExplicitConfirm) return false;
  if (
    currentDataModels !== undefined &&
    plan.targetManifest?.dataModels !== undefined &&
    JSON.stringify(currentDataModels) !== JSON.stringify(plan.targetManifest.dataModels)
  ) {
    return false;
  }
  return true;
}

export function formatCardHighlightText(highlight: string): string {
  return highlight.replace(/^[a-z0-9]+(?:-[a-z0-9]+)+[:：]\s*/i, "");
}

export type StoreOverviewBlock =
  | { readonly key: string; readonly kind: "paragraph"; readonly text: string }
  | { readonly key: string; readonly kind: "bullet"; readonly text: string };

const ESCAPED_NEWLINE_RE = /\\r\\n|\\n|\\r/gu;
const RAW_NEWLINE_RE = /\r\n|\r/gu;
const OVERVIEW_BULLET_PREFIX_RE = /^(?:[-*•·▪]|\u2022)\s+/u;

/**
 * Normalizes line breaks in Store copy, decoding accidentally double-escaped
 * literal `\n` sequences into real newlines while preserving paragraph structure.
 */
export function normalizeStoreTextNewlines(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(ESCAPED_NEWLINE_RE, "\n")
    .replace(RAW_NEWLINE_RE, "\n")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/**
 * Collapses Store summary copy into a clean single-line string for cards and
 * compact headers, ensuring literal `\n` sequences never leak into UI text.
 */
export function normalizeStoreSingleLineText(raw: string | null | undefined): string {
  const normalized = normalizeStoreTextNewlines(raw);
  if (!normalized) return "";
  return normalized.replace(/\s*\n+\s*/gu, " ").trim();
}

/**
 * Parses Store app overview copy into structured paragraph and bullet blocks so
 * PC web, desktop, and mobile clients render consistent, readable formatting.
 */
export function parseStoreOverviewBlocks(
  raw: string | null | undefined,
): ReadonlyArray<StoreOverviewBlock> {
  const normalized = normalizeStoreTextNewlines(raw);
  if (!normalized) return [];
  const blocks: StoreOverviewBlock[] = [];
  const seenCounts = new Map<string, number>();
  const makeKey = (kind: "paragraph" | "bullet", text: string): string => {
    const base = `${kind}:${text}`;
    const count = (seenCounts.get(base) ?? 0) + 1;
    seenCounts.set(base, count);
    return count === 1 ? base : `${base}#${count}`;
  };
  for (const rawLine of normalized.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (OVERVIEW_BULLET_PREFIX_RE.test(line)) {
      const text = line.replace(OVERVIEW_BULLET_PREFIX_RE, "").trim();
      if (text) {
        blocks.push({ key: makeKey("bullet", text), kind: "bullet", text });
      }
      continue;
    }
    blocks.push({ key: makeKey("paragraph", line), kind: "paragraph", text: line });
  }
  return blocks;
}

export function extractCloudListingDetailMeta(
  listing: CloudStoreListingLike | null | undefined,
): CloudListingDetailMeta | null {
  if (!listing) return null;
  const payload = asRecord(listing.templatePayload);
  const manifest = asRecord(
    listing.manifest ?? (payload.schemaVersion === 2 ? payload : payload.manifest),
  );

  const rawOs = Array.isArray(listing.os)
    ? listing.os
    : Array.isArray(manifest.os)
      ? manifest.os
      : ["darwin", "win32", "linux"];
  const os = rawOs.filter((x): x is string => typeof x === "string" && Boolean(x.trim()));

  const recommendedModelTier =
    (typeof listing.recommendedModelTier === "string" && listing.recommendedModelTier.trim()) ||
    (typeof manifest.recommendedModelTier === "string" && manifest.recommendedModelTier.trim()) ||
    "reasoning";

  const auditRec = asRecord(listing.securityAudit ?? manifest.securityAudit);
  const findings = Array.isArray(auditRec.findings) ? auditRec.findings : [];
  const securityAudit: CloudListingSecurityAuditSummary = {
    riskLevel:
      typeof auditRec.riskLevel === "string" && auditRec.riskLevel.trim()
        ? auditRec.riskLevel.trim()
        : "low",
    badge:
      (typeof listing.securityBadge === "string" && listing.securityBadge.trim()) ||
      (typeof auditRec.badge === "string" && auditRec.badge.trim()) ||
      (listing.publisherType === "official" ? "official" : "verified"),
    summary: typeof auditRec.summary === "string" ? auditRec.summary.trim() : "",
    scannedAt:
      typeof auditRec.scannedAt === "string" && auditRec.scannedAt.trim()
        ? auditRec.scannedAt.trim()
        : null,
    findingsCount: findings.length,
  };

  const telRec = asRecord(listing.telemetryStats);
  const installOk = typeof telRec.installSuccessCount === "number" ? telRec.installSuccessCount : 0;
  const installFail =
    typeof telRec.installFailureCount === "number" ? telRec.installFailureCount : 0;
  const runOk = typeof telRec.firstRunSuccessCount === "number" ? telRec.firstRunSuccessCount : 0;
  const runFail = typeof telRec.firstRunFailureCount === "number" ? telRec.firstRunFailureCount : 0;
  const totalEvents = installOk + installFail + runOk + runFail;
  const successRate = typeof telRec.successRate === "number" ? telRec.successRate : 1;

  const rawBots = Array.isArray(manifest.bots) ? manifest.bots : [];
  const topoRec = asRecord(manifest.topology);
  const topologyMode =
    typeof topoRec.mode === "string" && topoRec.mode.trim()
      ? topoRec.mode.trim()
      : rawBots.length > 1
        ? "pipeline"
        : "single";
  const coordinatorKey =
    typeof topoRec.coordinatorKey === "string" ? topoRec.coordinatorKey.trim() : "";

  const members: CloudListingMemberSummary[] = rawBots.map((entry, idx) => {
    const b = asRecord(entry);
    const logicalKey =
      typeof b.logicalKey === "string" && b.logicalKey.trim()
        ? b.logicalKey.trim()
        : `member_${idx + 1}`;
    return {
      logicalKey,
      name: typeof b.name === "string" && b.name.trim() ? b.name.trim() : listing.name,
      role:
        (typeof b.customRoleLabel === "string" && b.customRoleLabel.trim()) ||
        (typeof b.role === "string" && b.role.trim()) ||
        listing.customRoleLabel,
      avatar:
        typeof b.avatar === "string" && b.avatar.trim()
          ? b.avatar.trim()
          : listing.avatar || "sparkles",
      recommendedModelTier:
        typeof b.recommendedModelTier === "string" && b.recommendedModelTier.trim()
          ? b.recommendedModelTier.trim()
          : recommendedModelTier,
      defaultPermissionMode:
        (typeof b.defaultPermissionMode === "string" && b.defaultPermissionMode.trim()) ||
        (typeof b.permissionMode === "string" && b.permissionMode.trim()) ||
        "approval_required",
      isCoordinator: Boolean(coordinatorKey && coordinatorKey === logicalKey),
    };
  });

  const rawEdges = Array.isArray(topoRec.edges)
    ? topoRec.edges
    : Array.isArray(manifest.topology)
      ? (manifest.topology as unknown[])
      : [];
  const edges: CloudListingTopologyEdgeSummary[] = rawEdges
    .map((entry) => {
      const e = asRecord(entry);
      const from = typeof e.from === "string" ? e.from.trim() : "";
      const to = typeof e.to === "string" ? e.to.trim() : "";
      if (!from || !to) return null;
      return {
        from,
        to,
        relation:
          (typeof e.relation === "string" && e.relation.trim()) ||
          (typeof e.label === "string" && e.label.trim()) ||
          "handoff",
        description: typeof e.description === "string" ? e.description.trim() : "",
      };
    })
    .filter((x): x is CloudListingTopologyEdgeSummary => x !== null);

  const skills: CloudListingSkillSummary[] = [];
  const collectSkills = (arr: unknown, owner: string) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      const s = asRecord(item);
      const name = typeof s.name === "string" ? s.name.trim() : "";
      if (!name) continue;
      skills.push({
        name,
        path: typeof s.path === "string" && s.path.trim() ? s.path.trim() : "SKILL.md",
        description: typeof s.description === "string" ? s.description.trim() : "",
        owner,
      });
    }
  };
  collectSkills(manifest.skills, "pack");
  for (const entry of rawBots) {
    const b = asRecord(entry);
    const owner = typeof b.logicalKey === "string" ? b.logicalKey : "bot";
    collectSkills(b.skills, owner);
  }

  const schedules: CloudListingScheduleSummary[] = [];
  const collectSchedules = (arr: unknown, fallbackOwner: string) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      const sc = asRecord(item);
      const name = typeof sc.name === "string" ? sc.name.trim() : "";
      const cron = typeof sc.cron === "string" ? sc.cron.trim() : "";
      if (!name || !cron) continue;
      schedules.push({
        name,
        cron,
        timezone:
          typeof sc.timezone === "string" && sc.timezone.trim() ? sc.timezone.trim() : "UTC",
        description: typeof sc.description === "string" ? sc.description.trim() : "",
        pausedByDefault: sc.pausedByDefault !== false,
        owner:
          typeof sc.targetLogicalKey === "string" && sc.targetLogicalKey.trim()
            ? sc.targetLogicalKey.trim()
            : fallbackOwner,
      });
    }
  };
  collectSchedules(manifest.schedules, "pack");
  for (const entry of rawBots) {
    const b = asRecord(entry);
    const owner = typeof b.logicalKey === "string" ? b.logicalKey : "bot";
    collectSchedules(b.schedules, owner);
  }

  const quickCommands: CloudListingQuickCommandSummary[] = [];
  const collectCommands = (arr: unknown, fallbackOwner: string) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      const qc = asRecord(item);
      const label =
        (typeof qc.label === "string" && qc.label.trim()) ||
        (typeof qc.name === "string" && qc.name.trim()) ||
        "";
      const command = typeof qc.command === "string" ? qc.command.trim() : "";
      if (!label || !command) continue;
      quickCommands.push({
        label,
        command,
        description: typeof qc.description === "string" ? qc.description.trim() : "",
        owner:
          typeof qc.targetLogicalKey === "string" && qc.targetLogicalKey.trim()
            ? qc.targetLogicalKey.trim()
            : fallbackOwner,
      });
    }
  };
  collectCommands(manifest.quickCommands, "pack");
  for (const entry of rawBots) {
    const b = asRecord(entry);
    const owner = typeof b.logicalKey === "string" ? b.logicalKey : "bot";
    collectCommands(b.quickCommands, owner);
  }

  const knowledgeSeeds: CloudListingKnowledgeSeedSummary[] = [];
  const collectSeeds = (arr: unknown, fallbackOwner: string) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      const k = asRecord(item);
      const title =
        (typeof k.title === "string" && k.title.trim()) ||
        (typeof k.summary === "string" && k.summary.trim()) ||
        "";
      if (!title) continue;
      knowledgeSeeds.push({
        title,
        topics: Array.isArray(k.topics)
          ? k.topics.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
          : [],
        recallMode:
          typeof k.recallMode === "string" && k.recallMode.trim()
            ? k.recallMode.trim()
            : "on_demand",
        owner:
          typeof k.targetLogicalKey === "string" && k.targetLogicalKey.trim()
            ? k.targetLogicalKey.trim()
            : fallbackOwner,
      });
    }
  };
  collectSeeds(manifest.knowledgeSeeds ?? manifest.seedMemories, "pack");
  for (const entry of rawBots) {
    const b = asRecord(entry);
    const owner = typeof b.logicalKey === "string" ? b.logicalKey : "bot";
    collectSeeds(b.knowledgeSeeds ?? b.seedMemories, owner);
  }

  const permsRec = asRecord(manifest.permissions);
  const connectorsByKey = new Map<string, CloudListingConnectorSummary>();
  const addConnector = (entry: unknown, defaultTransport = "mcp") => {
    if (typeof entry === "string" && entry.trim()) {
      const id = entry.trim();
      if (!connectorsByKey.has(id)) {
        connectorsByKey.set(id, {
          id,
          provider: id,
          name: id,
          required: false,
          description: "",
          scopes: [],
          transport: defaultTransport,
        });
      }
      return;
    }
    const c = asRecord(entry);
    const id =
      (typeof c.id === "string" && c.id.trim()) ||
      (typeof c.key === "string" && c.key.trim()) ||
      (typeof c.name === "string" && c.name.trim()) ||
      "";
    const provider = (typeof c.provider === "string" && c.provider.trim()) || id;
    if (!id && !provider) return;
    const mapKey = id || provider;
    connectorsByKey.set(mapKey, {
      id: mapKey,
      provider: provider || mapKey,
      name: (typeof c.name === "string" && c.name.trim()) || provider || mapKey,
      required: Boolean(c.required),
      description: typeof c.description === "string" ? c.description.trim() : "",
      scopes: Array.isArray(c.scopes)
        ? c.scopes.filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
        : [],
      transport:
        (typeof c.transport === "string" && c.transport.trim()) ||
        (typeof c.protocol === "string" && c.protocol.trim()) ||
        defaultTransport,
    });
  };
  if (Array.isArray(permsRec.connectors)) {
    for (const entry of permsRec.connectors) addConnector(entry, "connector");
  }
  if (Array.isArray(manifest.mcpServers)) {
    for (const entry of manifest.mcpServers) addConnector(entry, "mcp");
  }
  if (Array.isArray(manifest.connectors)) {
    for (const entry of manifest.connectors) addConnector(entry, "mcp");
  }
  for (const entry of rawBots) {
    const b = asRecord(entry);
    if (Array.isArray(b.connectorRefs)) {
      for (const ref of b.connectorRefs) addConnector(ref, "mcp");
    }
  }
  const connectors = Array.from(connectorsByKey.values());

  const rawSystems = Array.isArray(manifest.embeddedSystems)
    ? manifest.embeddedSystems
    : Array.isArray(manifest.systems)
      ? manifest.systems
      : [];
  const embeddedSystems: CloudListingEmbeddedSystemSummary[] = rawSystems
    .map((entry) => {
      const s = asRecord(entry);
      const slug = typeof s.slug === "string" ? s.slug.trim() : "";
      const name = (typeof s.name === "string" && s.name.trim()) || slug;
      if (!slug && !name) return null;
      const sysPerms = asRecord(s.permissions);
      const sysManifest = asRecord(s.manifest);
      return {
        slug: slug || name,
        name,
        stack: (typeof s.stack === "string" && s.stack.trim()) || "golden",
        schemaName:
          (typeof sysPerms.schemaName === "string" && sysPerms.schemaName.trim()) ||
          (typeof sysManifest.schema === "string" && sysManifest.schema.trim()) ||
          (typeof s.schemaName === "string" && s.schemaName.trim()) ||
          `app_${(slug || name).replace(/[^a-z0-9]+/gi, "_")}`,
        healthPath:
          (typeof sysPerms.healthPath === "string" && sysPerms.healthPath.trim()) ||
          (typeof sysManifest.healthPath === "string" && sysManifest.healthPath.trim()) ||
          "/health",
        mcpPath:
          (typeof sysPerms.mcpPath === "string" && sysPerms.mcpPath.trim()) ||
          (typeof sysManifest.mcpPath === "string" && sysManifest.mcpPath.trim()) ||
          "/mcp",
        lanExposed: Boolean(sysPerms.lanExposed ?? sysManifest.lanExposed ?? false),
        distributionMode:
          (typeof s.distributionMode === "string" && s.distributionMode.trim()) ||
          "managed_prebuilt",
        description: typeof s.description === "string" ? s.description.trim() : "",
      };
    })
    .filter((x): x is CloudListingEmbeddedSystemSummary => x !== null);

  const webhooks: CloudListingWebhookSummary[] = [];
  const collectWebhooks = (arr: unknown, fallbackOwner: string) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      const wh = asRecord(item);
      const name = typeof wh.name === "string" ? wh.name.trim() : "";
      const logicalKey =
        (typeof wh.logicalKey === "string" && wh.logicalKey.trim()) ||
        (typeof wh.id === "string" && wh.id.trim()) ||
        name;
      if (!name && !logicalKey) continue;
      webhooks.push({
        logicalKey: logicalKey || name,
        name: name || logicalKey,
        concurrency: (typeof wh.concurrency === "string" && wh.concurrency.trim()) || "queue",
        description:
          (typeof wh.description === "string" && wh.description.trim()) ||
          (typeof wh.promptTemplate === "string" && wh.promptTemplate.trim()
            ? wh.promptTemplate.trim().slice(0, 120)
            : ""),
        pausedByDefault: wh.pausedByDefault !== false,
        owner:
          typeof wh.targetLogicalKey === "string" && wh.targetLogicalKey.trim()
            ? wh.targetLogicalKey.trim()
            : fallbackOwner,
      });
    }
  };
  collectWebhooks(manifest.webhooks, "pack");
  for (const entry of rawBots) {
    const b = asRecord(entry);
    const owner = typeof b.logicalKey === "string" ? b.logicalKey : "bot";
    collectWebhooks(b.webhooks, owner);
  }

  const exposedApis: CloudListingExposedApiSummary[] = [];
  const collectApis = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      const a = asRecord(item);
      const path = typeof a.path === "string" ? a.path.trim() : "";
      const name = (typeof a.name === "string" && a.name.trim()) || path;
      if (!name && !path) continue;
      exposedApis.push({
        name,
        method: (typeof a.method === "string" && a.method.trim().toUpperCase()) || "POST",
        path: path || "/",
        protocol: (typeof a.protocol === "string" && a.protocol.trim()) || "HTTP",
        auth: (typeof a.auth === "string" && a.auth.trim()) || "Bearer Token",
        description: typeof a.description === "string" ? a.description.trim() : "",
      });
    }
  };
  collectApis(manifest.exposedApis ?? manifest.apis);
  for (const entry of rawBots) {
    const b = asRecord(entry);
    collectApis(b.exposedApis ?? b.apis);
  }
  for (const sys of embeddedSystems) {
    exposedApis.push(
      {
        name: `${sys.name} · Health`,
        method: "GET",
        path: `/api/extensions/botvis.core/apps/${sys.slug}${sys.healthPath}`,
        protocol: "HTTP",
        auth: sys.lanExposed ? "Passcode / Local" : "Localhost Only",
        // oxlint-disable-next-line t3code/no-untranslated-copy -- technical endpoint metadata description
        description: `Embedded system health probe (${sys.slug})`,
      },
      {
        name: `${sys.name} · MCP Bus`,
        method: "POST",
        path: `/api/extensions/botvis.core/apps/${sys.slug}${sys.mcpPath}`,
        protocol: "MCP / JSON-RPC",
        auth: "Vault MCP Token",
        // oxlint-disable-next-line t3code/no-untranslated-copy -- technical endpoint metadata description
        description: `Embedded system MCP tool endpoint (${sys.slug})`,
      },
    );
  }

  const rawDataModels = Array.isArray(manifest.dataModels)
    ? manifest.dataModels
    : Array.isArray(payload.dataModels)
      ? payload.dataModels
      : [];
  const dataModels: CloudListingDataModelSummary[] = rawDataModels
    .map((entry) => {
      const m = asRecord(entry);
      const name = typeof m.name === "string" ? m.name.trim() : "";
      if (!name) return null;
      return {
        name,
        displayName: (typeof m.displayName === "string" && m.displayName.trim()) || name,
        description: typeof m.description === "string" ? m.description.trim() : "",
      };
    })
    .filter((x): x is CloudListingDataModelSummary => x !== null);

  return {
    os: os.length > 0 ? os : ["darwin", "win32", "linux"],
    recommendedModelTier,
    securityAudit,
    telemetry: { totalEvents, successRate },
    topologyMode,
    members,
    edges,
    skills,
    schedules,
    quickCommands,
    knowledgeSeeds,
    connectors,
    embeddedSystems,
    dataModels,
    webhooks,
    exposedApis,
  };
}

/**
 * Returns true when installing or updating an AI App Store listing requires the user
 * to sign in to their Botvis account first. Local offline `.botpack` imports (`source === "file"`)
 * remain allowed without signing in.
 */
export function requiresBotvisAccountLoginForStoreInstall(params: {
  readonly source?: "cloud" | "builtin" | "file" | undefined;
  readonly storeSlug?: string | null | undefined;
  readonly accountConnected: boolean;
}): boolean {
  if (params.accountConnected) return false;
  return params.source === "cloud" || Boolean(params.storeSlug?.trim());
}

/**
 * Detects whether an install/update error indicates that Botvis account authentication is required.
 */
export function isBotStoreAuthRequiredError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "object") {
    const rec = error as Record<string, unknown>;
    if (rec.status === 401) return true;
    const code = typeof rec.code === "string" ? rec.code.toUpperCase() : "";
    if (
      code === "NOT_AUTHENTICATED" ||
      code === "AUTH_REQUIRED" ||
      code === "AUTH_EXPIRED" ||
      code === "UNAUTHORIZED"
    ) {
      return true;
    }
  }
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /NOT_AUTHENTICATED|AUTH_REQUIRED|AUTH_EXPIRED|尚未登录\s*Botvis|先登录\s*Botvis|sign in.*botvis|please sign in first|login required|\bHTTP\s*401\b/i.test(
    message,
  );
}

export interface StoreSlotCandidateLike {
  readonly source: string;
  readonly id: string;
  readonly label: string;
  readonly domain?: string | undefined;
  readonly compatibility?: "exact" | "same_domain" | "cross_domain" | undefined;
  readonly toolNames?: ReadonlyArray<string> | undefined;
}

export interface StoreSlotProbeLike<
  TCandidate extends StoreSlotCandidateLike = StoreSlotCandidateLike,
> {
  readonly slotKey: string;
  readonly preferredCapabilityCode?: string | undefined;
  readonly required: boolean;
  readonly candidates: ReadonlyArray<TCandidate>;
  readonly recommendedCandidateId?: string | null | undefined;
}

export interface StoreSlotBindingLike {
  readonly slotKey: string;
  readonly mode: "reused_local" | "official_gateway" | "deferred_lazy" | "custom";
  readonly targetSource?: string | undefined;
  readonly targetId?: string | undefined;
  readonly targetLabel?: string | undefined;
  readonly targetDomain?: string | undefined;
  readonly targetToolNames?: ReadonlyArray<string> | undefined;
  readonly isCrossDomainOverride?: boolean | undefined;
}

export interface StoreSlotBindingDisplaySummary {
  readonly sourceTag: string;
  readonly primaryLabel: string;
  readonly isDeferred: boolean;
  readonly isSameDomainFallback: boolean;
  readonly isCrossDomain: boolean;
}

const LEGACY_STORE_SLOT_KEY_TO_CAPABILITY: Readonly<Record<string, string>> = {
  slot_image_gen: "image.generate",
  slot_video_gen: "video.generate",
  slot_video_parse: "video.parse",
  slot_vocal_separate: "audio.vocal_separate",
  slot_tts: "audio.tts",
  slot_voice_clone: "audio.voice_clone",
  slot_asr: "audio.asr",
};

const OFFICIAL_GATEWAY_SLOT_KEYS = new Set<string>([
  "image.generate",
  "video.generate",
  "video.parse",
  "audio.vocal_separate",
  "audio.tts",
  "audio.voice_clone",
  "audio.asr",
  "model.standard",
  "ecommerce.white_background",
  "ecommerce.pose_change",
]);

function normalizeStoreSlotCapabilityCode(slotKey: string): string {
  const trimmed = slotKey.trim();
  return LEGACY_STORE_SLOT_KEY_TO_CAPABILITY[trimmed] ?? trimmed;
}

export function isStoreOfficialGatewaySlotKey(
  slotKey: string,
  preferredCapabilityCode?: string | undefined,
): boolean {
  if (
    preferredCapabilityCode &&
    OFFICIAL_GATEWAY_SLOT_KEYS.has(normalizeStoreSlotCapabilityCode(preferredCapabilityCode))
  ) {
    return true;
  }
  return OFFICIAL_GATEWAY_SLOT_KEYS.has(normalizeStoreSlotCapabilityCode(slotKey));
}

/**
 * Picks the default exact candidate for a Bot Store slot: exact local -> exact official gateway.
 * Fuzzy same-domain and cross-domain MCP replacements are never auto-selected by default.
 */
export function pickDefaultStoreSlotCandidate<TCandidate extends StoreSlotCandidateLike>(
  slot: StoreSlotProbeLike<TCandidate>,
): TCandidate | null {
  const exactCandidates = slot.candidates.filter(
    (c) => c.compatibility !== "cross_domain" && c.compatibility !== "same_domain",
  );
  if (exactCandidates.length === 0) return null;

  const isLocal = (c: TCandidate): boolean => c.source !== "gateway";

  const recommended = slot.recommendedCandidateId
    ? exactCandidates.find((c) => c.id === slot.recommendedCandidateId)
    : undefined;

  if (recommended && isLocal(recommended)) {
    return recommended;
  }
  const exactLocal = exactCandidates.find((c) => isLocal(c));
  if (exactLocal) return exactLocal;

  if (recommended) {
    return recommended;
  }
  return exactCandidates.find((c) => c.source === "gateway") ?? exactCandidates[0] ?? null;
}

const SLOT_BINDING_COPY = {
  deferredRequired: {
    zh: "先跳过（安装后在连接器页补绑）",
    en: "Skip for now (bind later in Connectors)",
  },
  deferredOptional: {
    zh: "延迟绑定 (Lazy Binding)",
    en: "Deferred (Lazy Binding)",
  },
  deferredTag: { zh: "延迟绑定", en: "Deferred" },
  deferredSummary: {
    zh: "安装后在连接器页配置",
    en: "Configure in Connectors after install",
  },
  defaultTag: { zh: "默认", en: "Default" },
  defaultModel: { zh: "本机默认智能体模型", en: "Local Default Agent Model" },
  officialTag: { zh: "官方默认", en: "Official" },
  officialConnector: { zh: "Botvis 官方连接器", en: "Botvis Official Connector" },
  byokTag: { zh: "本机 BYOK", en: "Local BYOK" },
  crossDomainMcpTag: { zh: "跨分类 MCP", en: "Cross-Domain MCP" },
  sameDomainMcpTag: { zh: "同类 MCP 替代", en: "Compatible MCP" },
  localMcpTag: { zh: "本机 MCP", en: "Local MCP" },
  vaultTag: { zh: "本机密钥", en: "Local Vault" },
  vaultFallback: { zh: "本机密钥库", en: "Secret Vault" },
  localConnectorTag: { zh: "本机连接器", en: "Local" },
  localConnectorFallback: { zh: "本机已有能力", en: "Local Connector" },
  customTag: { zh: "自定义", en: "Custom" },
  customFallback: { zh: "自定义连接器", en: "Custom Connector" },
} as const;

/**
 * Builds default capability slot bindings from preflight slot probes.
 * Never auto-selects fuzzy same-domain MCPs; standard capabilities fall back to official_gateway.
 */
export function buildDefaultStoreSlotBindings(
  slots: ReadonlyArray<StoreSlotProbeLike>,
  locale: "zh" | "en",
): Record<string, StoreSlotBindingLike> {
  const result: Record<string, StoreSlotBindingLike> = {};
  for (const slot of slots) {
    const chosen = pickDefaultStoreSlotCandidate(slot);
    if (chosen) {
      result[slot.slotKey] = {
        slotKey: slot.slotKey,
        mode: chosen.source === "gateway" ? "official_gateway" : "reused_local",
        targetSource: chosen.source,
        targetId: chosen.id,
        targetLabel: chosen.label,
        ...(chosen.domain ? { targetDomain: chosen.domain } : {}),
        ...(chosen.toolNames && chosen.toolNames.length > 0
          ? { targetToolNames: [...chosen.toolNames] }
          : {}),
      };
    } else if (isStoreOfficialGatewaySlotKey(slot.slotKey, slot.preferredCapabilityCode)) {
      const capCode = normalizeStoreSlotCapabilityCode(
        slot.preferredCapabilityCode ?? slot.slotKey,
      );
      result[slot.slotKey] = {
        slotKey: slot.slotKey,
        mode: "official_gateway",
        targetSource: "gateway",
        targetId: `gateway:${capCode}`,
        targetLabel:
          capCode === "model.standard"
            ? SLOT_BINDING_COPY.defaultModel[locale]
            : SLOT_BINDING_COPY.officialConnector[locale],
      };
    } else {
      result[slot.slotKey] = {
        slotKey: slot.slotKey,
        mode: "deferred_lazy",
        targetLabel: slot.required
          ? SLOT_BINDING_COPY.deferredRequired[locale]
          : SLOT_BINDING_COPY.deferredOptional[locale],
      };
    }
  }
  return result;
}

/**
 * Formats a concise, human-readable summary of a slot's active binding for collapsed display.
 */
export function describeStoreSlotBindingSummary(
  slot: StoreSlotProbeLike | null,
  binding: StoreSlotBindingLike | undefined,
  locale: "zh" | "en",
): StoreSlotBindingDisplaySummary {
  if (!binding || binding.mode === "deferred_lazy") {
    return {
      sourceTag: SLOT_BINDING_COPY.deferredTag[locale],
      primaryLabel: SLOT_BINDING_COPY.deferredSummary[locale],
      isDeferred: true,
      isSameDomainFallback: false,
      isCrossDomain: false,
    };
  }

  const matchedCandidate =
    slot && binding.targetId ? slot.candidates.find((c) => c.id === binding.targetId) : undefined;
  const rawLabel = (
    matchedCandidate?.label ??
    binding.targetLabel ??
    binding.targetId ??
    ""
  ).trim();

  if (binding.mode === "official_gateway") {
    if (slot?.slotKey === "model.standard") {
      return {
        sourceTag: SLOT_BINDING_COPY.defaultTag[locale],
        primaryLabel: rawLabel || SLOT_BINDING_COPY.defaultModel[locale],
        isDeferred: false,
        isSameDomainFallback: false,
        isCrossDomain: false,
      };
    }
    return {
      sourceTag: SLOT_BINDING_COPY.officialTag[locale],
      primaryLabel: rawLabel || SLOT_BINDING_COPY.officialConnector[locale],
      isDeferred: false,
      isSameDomainFallback: false,
      isCrossDomain: false,
    };
  }

  if (binding.mode === "reused_local") {
    const isCrossDomain =
      Boolean(binding.isCrossDomainOverride) || matchedCandidate?.compatibility === "cross_domain";
    const isSameDomain = matchedCandidate?.compatibility === "same_domain";

    if (binding.targetSource === "byok") {
      const stripped = rawLabel.replace(/^本机\s*BYOK\s*/u, "").trim();
      const unwrapped =
        stripped.startsWith("(") && stripped.endsWith(")")
          ? stripped.slice(1, -1).trim()
          : stripped;
      return {
        sourceTag: SLOT_BINDING_COPY.byokTag[locale],
        primaryLabel: unwrapped || rawLabel || "BYOK",
        isDeferred: false,
        isSameDomainFallback: false,
        isCrossDomain: false,
      };
    }

    if (binding.targetSource === "mcp") {
      return {
        sourceTag: isCrossDomain
          ? SLOT_BINDING_COPY.crossDomainMcpTag[locale]
          : isSameDomain
            ? SLOT_BINDING_COPY.sameDomainMcpTag[locale]
            : SLOT_BINDING_COPY.localMcpTag[locale],
        primaryLabel: rawLabel || binding.targetId || slot?.slotKey || "MCP",
        isDeferred: false,
        isSameDomainFallback: isSameDomain,
        isCrossDomain,
      };
    }

    if (binding.targetSource === "vault") {
      return {
        sourceTag: SLOT_BINDING_COPY.vaultTag[locale],
        primaryLabel: rawLabel || binding.targetId || SLOT_BINDING_COPY.vaultFallback[locale],
        isDeferred: false,
        isSameDomainFallback: isSameDomain,
        isCrossDomain: false,
      };
    }

    return {
      sourceTag: SLOT_BINDING_COPY.localConnectorTag[locale],
      primaryLabel:
        rawLabel || binding.targetId || SLOT_BINDING_COPY.localConnectorFallback[locale],
      isDeferred: false,
      isSameDomainFallback: isSameDomain,
      isCrossDomain,
    };
  }

  return {
    sourceTag: SLOT_BINDING_COPY.customTag[locale],
    primaryLabel: rawLabel || slot?.slotKey || SLOT_BINDING_COPY.customFallback[locale],
    isDeferred: false,
    isSameDomainFallback: false,
    isCrossDomain: Boolean(binding.isCrossDomainOverride),
  };
}

export interface StoreAppRef {
  readonly role: "published" | "installed";
  readonly listingId: string;
  readonly slug: string;
  readonly version: string;
  readonly title?: string | undefined;
  readonly memberKey?: string | undefined;
  readonly detached?: boolean | undefined;
}

export function normalizeStoreAppRef(raw: unknown): StoreAppRef | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const listingId = typeof value.listingId === "string" ? value.listingId.trim() : "";
  const slug = typeof value.slug === "string" ? value.slug.trim() : "";
  const version = typeof value.version === "string" ? value.version.trim() : "";
  if ((value.role !== "installed" && value.role !== "published") || !(listingId || slug))
    return undefined;
  return {
    role: value.role,
    listingId,
    slug,
    version,
    title: typeof value.title === "string" ? value.title : undefined,
    memberKey: typeof value.memberKey === "string" ? value.memberKey : undefined,
    detached: value.detached === true,
  };
}

export function filterStoreAppVersions<
  T extends {
    readonly name: string;
    readonly storeApp?: StoreAppRef | undefined;
    readonly enabled?: boolean;
    readonly running?: number;
    readonly waiting?: number;
    readonly needsAction?: number;
    readonly approvals?: number;
  },
>(bots: readonly T[]): T[] {
  const latest = new Map<string, string>();
  const keys = bots.map((bot) => {
    const app = bot.storeApp;
    if (!app?.listingId || app.detached || bot.enabled === false || !parseSemver(app.version))
      return null;
    // Legacy publisher links have no logical member key. Never group unrelated same-name Bots.
    const key = JSON.stringify([app.role, app.listingId, app.memberKey ?? null, bot.name]);
    const previous = latest.get(key);
    if (!previous || compareSemverVersions(app.version, previous) > 0) latest.set(key, app.version);
    return key;
  });
  return bots.filter((bot, i) => {
    const key = keys[i];
    return (
      !key ||
      bot.running ||
      bot.waiting ||
      bot.needsAction ||
      bot.approvals ||
      compareSemverVersions(bot.storeApp!.version, latest.get(key)!) === 0
    );
  });
}

export function isStoreAppListing(
  app: StoreAppRef,
  listing: Pick<CloudStoreListingLike, "id" | "slug" | "status">,
) {
  return (
    listing.status === "published" &&
    (app.listingId ? listing.id === app.listingId : Boolean(app.slug) && listing.slug === app.slug)
  );
}

export function resolveStoreAppUpdate(
  app: StoreAppRef,
  listing: Pick<CloudStoreListingLike, "id" | "slug" | "latestVersion" | "status"> | null,
) {
  if (app.detached) return "detached";
  if (!listing || !isStoreAppListing(app, listing) || !app.version || !listing.latestVersion)
    return "unknown";
  return storeUpdateAvailable(app.version, listing.latestVersion) ? "available" : "current";
}

type StoreUpdateCatalog = {
  readonly items: ReadonlyArray<
    Pick<CloudStoreListingLike, "id" | "slug" | "latestVersion" | "status"> & {
      readonly name?: string | undefined;
      readonly publisherType?: StorePublisherType | undefined;
    }
  >;
  readonly localLinks: ReadonlyArray<{
    botId?: string;
    role: string;
    slug: string;
    version: string;
  }>;
  readonly remoteError: string | null;
};

export interface BotStoreUpdateInfo {
  readonly botId: string;
  readonly listingId: string;
  readonly slug: string;
  readonly appName: string | null;
  readonly installedVersion: string | null;
  readonly latestVersion: string | null;
  readonly hasUpdate: boolean;
  readonly detached: boolean;
  readonly packInstanceId: string | null;
  readonly publisherType: StorePublisherType | null;
}

function storeUpdateAvailable(installed: string | null | undefined, latest: string | undefined) {
  if (!installed || !latest || installed === latest) return false;
  if (parseSemver(installed) && parseSemver(latest))
    return compareSemverVersions(latest, installed) > 0;
  return true;
}

function collectStoreUpdates(
  catalog: StoreUpdateCatalog,
  packs: readonly StoreInstalledPackLike[],
) {
  const installed = new Map(
    catalog.localLinks.filter((link) => link.role === "installed").map((link) => [link.slug, link]),
  );
  const botIds = new Set<string>();
  const updates = new Set<string>();
  const byBotId = new Map<string, BotStoreUpdateInfo>();

  const recordInfo = (targetBotIds: readonly string[], info: Omit<BotStoreUpdateInfo, "botId">) => {
    for (const botId of targetBotIds) {
      if (!botId) continue;
      byBotId.set(botId, { botId, ...info });
    }
  };

  for (const item of catalog.items) {
    if (item.status !== "published") continue;
    const identity = { source: "cloud" as const, storeSlug: item.slug, storeListingId: item.id };
    const pack = findMatchingInstalledStorePack(identity, packs);
    if (!pack && hasDetachedInstalledStorePack(identity, packs)) {
      const detachedPack = packs.find(
        (candidate) =>
          candidate.detached &&
          candidate.installChannel !== "dev_local" &&
          ((candidate.listingId && candidate.listingId === item.id) ||
            candidate.slug === item.slug),
      );
      if (detachedPack?.memberMap) {
        const detachedBotIds = Object.values(detachedPack.memberMap)
          .filter((member) => !member.upstreamRemoved)
          .map((member) => member.botId);
        recordInfo(detachedBotIds, {
          listingId: item.id,
          slug: item.slug,
          appName: item.name?.trim() || null,
          installedVersion: detachedPack.version || null,
          latestVersion: item.latestVersion || null,
          hasUpdate: false,
          detached: true,
          packInstanceId: detachedPack.packInstanceId,
          publisherType: item.publisherType ?? null,
        });
      }
      continue;
    }
    const link = installed.get(item.slug);
    if (!pack && !link) continue;
    const installedVersion = pack?.version ?? link?.version ?? null;
    const hasUpdate = storeUpdateAvailable(installedVersion, item.latestVersion);
    const targetBotIds = pack?.memberMap
      ? Object.values(pack.memberMap)
          .filter((member) => !member.upstreamRemoved)
          .map((member) => member.botId)
      : link?.botId
        ? [link.botId]
        : [];
    recordInfo(targetBotIds, {
      listingId: item.id,
      slug: item.slug,
      appName: item.name?.trim() || null,
      installedVersion,
      latestVersion: item.latestVersion || null,
      hasUpdate,
      detached: false,
      packInstanceId: pack?.packInstanceId ?? null,
      publisherType: item.publisherType ?? null,
    });
    if (!hasUpdate) continue;
    updates.add(item.id);
    for (const botId of targetBotIds) {
      botIds.add(botId);
    }
  }

  for (const pack of packs) {
    if (pack.installChannel === "dev_local" || !pack.memberMap) continue;
    for (const member of Object.values(pack.memberMap)) {
      if (member.upstreamRemoved || byBotId.has(member.botId)) continue;
      byBotId.set(member.botId, {
        botId: member.botId,
        listingId: pack.listingId ?? "",
        slug: pack.slug,
        appName: null,
        installedVersion: pack.version || null,
        latestVersion: null,
        hasUpdate: false,
        detached: pack.detached,
        packInstanceId: pack.packInstanceId,
        publisherType: null,
      });
    }
  }

  return { count: updates.size, botIds, byBotId };
}

export function countStoreUpdates(
  catalog: StoreUpdateCatalog,
  packs: readonly StoreInstalledPackLike[],
) {
  return collectStoreUpdates(catalog, packs).count;
}

// @effect-diagnostics-next-line globalDate:off - Shared browser and native foreground cache, outside an Effect runtime.
const badgeTime = () => Date.now();
const EMPTY_BOT_UPDATE_MAP: ReadonlyMap<string, BotStoreUpdateInfo> = new Map();
const storeBadges = new Map<
  string,
  {
    count: number;
    botIds: ReadonlySet<string>;
    byBotId: ReadonlyMap<string, BotStoreUpdateInfo>;
    checkedAt: number;
  }
>();
const badgeListeners = new Set<() => void>();

export function subscribeStoreUpdates(listener: () => void) {
  badgeListeners.add(listener);
  return () => {
    badgeListeners.delete(listener);
  };
}

export function getStoreUpdateCount(id: string | null) {
  return id ? (storeBadges.get(id)?.count ?? 0) : 0;
}

export function hasBotStoreUpdate(id: string | null, botId: string) {
  return id ? (storeBadges.get(id)?.botIds.has(botId) ?? false) : false;
}

export function getBotStoreUpdateInfo(id: string | null, botId: string): BotStoreUpdateInfo | null {
  return id ? (storeBadges.get(id)?.byBotId.get(botId) ?? null) : null;
}

export function syncStoreUpdates(
  id: string,
  catalog: StoreUpdateCatalog,
  packs: readonly StoreInstalledPackLike[],
) {
  if (catalog.remoteError) return;
  const updates = collectStoreUpdates(catalog, packs);
  storeBadges.set(id, { ...updates, checkedAt: badgeTime() });
  for (const listener of badgeListeners) listener();
}

export async function refreshStoreUpdates(
  id: string,
  load: () => Promise<readonly [StoreUpdateCatalog, readonly StoreInstalledPackLike[]]>,
  options?: { readonly force?: boolean | undefined },
): Promise<boolean> {
  const previous = storeBadges.get(id);
  if (!options?.force && previous && badgeTime() - previous.checkedAt < 15 * 60_000) return true;
  const pending = {
    count: previous?.count ?? 0,
    botIds: previous?.botIds ?? new Set<string>(),
    byBotId: previous?.byBotId ?? EMPTY_BOT_UPDATE_MAP,
    checkedAt: badgeTime(),
  };
  storeBadges.set(id, pending);
  try {
    const [catalog, packs] = await load();
    // A store refresh after an install or update takes precedence over an older background request.
    if (storeBadges.get(id) !== pending) return !catalog.remoteError;
    if (catalog.remoteError) {
      pending.checkedAt = 0;
      return false;
    }
    syncStoreUpdates(id, catalog, packs);
    return true;
  } catch {
    if (storeBadges.get(id) === pending) pending.checkedAt = 0;
    return false;
  }
}

export type StoreAppListing = Pick<
  CloudStoreListingLike,
  "id" | "name" | "slug" | "latestVersion" | "status"
>;

export function formatStoreVersion(value: string) {
  return value.startsWith("v") ? value : `v${value}`;
}

function extractStoreSlugFromTags(tags: ReadonlyArray<string> | null | undefined): string | null {
  if (!Array.isArray(tags)) return null;
  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (trimmed.toLowerCase().startsWith("store:") && trimmed.length > 6) {
      const slug = trimmed.slice(6).trim();
      if (slug) return slug;
    }
  }
  return null;
}

export type StoreAppBarUpdateState = "available" | "current" | "detached" | "unknown";

export interface StoreAppBarModel {
  readonly appTitle: string;
  readonly showAppTitle: boolean;
  readonly slug: string | null;
  readonly listingId: string | null;
  readonly installedVersion: string | null;
  readonly installedVersionRaw: string | null;
  readonly latestVersion: string | null;
  readonly latestVersionRaw: string | null;
  readonly updateState: StoreAppBarUpdateState;
  readonly packInstanceId: string | null;
  readonly publisherType: StorePublisherType | null;
  readonly isProtected: boolean;
  readonly storeAppRef: StoreAppRef | null;
  readonly canUpdate: boolean;
}

export function resolveStoreAppBarModel(input: {
  readonly bot: {
    readonly id: string;
    readonly name: string;
    readonly storeApp?: StoreAppRef | undefined;
    readonly packInstanceId?: string | null | undefined;
    readonly protectionMode?: string | null | undefined;
    readonly publisherType?: StorePublisherType | null | undefined;
    readonly tags?: ReadonlyArray<string> | null | undefined;
  };
  readonly cachedUpdate?: BotStoreUpdateInfo | null | undefined;
  readonly liveListing?: StoreAppListing | null | undefined;
}): StoreAppBarModel {
  const { bot, cachedUpdate, liveListing } = input;
  const app = bot.storeApp;
  const slug =
    app?.slug?.trim() || cachedUpdate?.slug?.trim() || extractStoreSlugFromTags(bot.tags) || null;
  const listingId = app?.listingId?.trim() || cachedUpdate?.listingId?.trim() || null;
  const installedVersionRaw =
    app?.version?.trim() || cachedUpdate?.installedVersion?.trim() || null;
  const liveMatches =
    liveListing &&
    liveListing.status === "published" &&
    (listingId ? liveListing.id === listingId : Boolean(slug) && liveListing.slug === slug)
      ? liveListing
      : null;
  const latestVersionRaw =
    liveMatches?.latestVersion?.trim() || cachedUpdate?.latestVersion?.trim() || null;
  const detached = Boolean(app?.detached || cachedUpdate?.detached);
  const updateState: StoreAppBarUpdateState = detached
    ? "detached"
    : installedVersionRaw && latestVersionRaw
      ? storeUpdateAvailable(installedVersionRaw, latestVersionRaw)
        ? "available"
        : "current"
      : cachedUpdate?.hasUpdate
        ? "available"
        : "unknown";
  const appTitle =
    liveMatches?.name?.trim() || cachedUpdate?.appName?.trim() || app?.title?.trim() || bot.name;
  const normalizedBotName = bot.name.trim().toLowerCase();
  const normalizedAppTitle = appTitle.trim().toLowerCase();
  const showAppTitle = Boolean(normalizedAppTitle && normalizedAppTitle !== normalizedBotName);
  const storeAppRef: StoreAppRef | null = app
    ? app
    : listingId || slug
      ? {
          role: "installed",
          listingId: listingId ?? "",
          slug: slug ?? "",
          version: installedVersionRaw ?? "",
          title: appTitle,
          detached,
        }
      : null;
  const packInstanceId =
    cachedUpdate?.packInstanceId ??
    (bot.packInstanceId && !bot.packInstanceId.startsWith("dev:") ? bot.packInstanceId : null);

  return {
    appTitle,
    showAppTitle,
    slug,
    listingId,
    installedVersion: installedVersionRaw ? formatStoreVersion(installedVersionRaw) : null,
    installedVersionRaw,
    latestVersion: latestVersionRaw ? formatStoreVersion(latestVersionRaw) : null,
    latestVersionRaw,
    updateState,
    packInstanceId,
    publisherType: bot.publisherType ?? cachedUpdate?.publisherType ?? null,
    isProtected: bot.protectionMode === "store_protected",
    storeAppRef,
    canUpdate: updateState === "available" && Boolean(packInstanceId || slug),
  };
}

export function storeAppSummary(
  app: StoreAppRef,
  name: string,
  listing: StoreAppListing | null | undefined,
  gt: (text: string) => string,
) {
  const state = resolveStoreAppUpdate(app, listing ?? null);

  return {
    title: (listing && isStoreAppListing(app, listing) && listing.name.trim()) || app.title || name,
    versionLabel: app.role === "published" ? gt("Published version") : gt("Installed version"),
    version: app.version ? formatStoreVersion(app.version) : gt("Unavailable"),
    status:
      state === "detached"
        ? gt("Updates disabled")
        : listing === undefined
          ? gt("Checking for updates…")
          : state === "available" && listing
            ? `${gt("Update available")} · ${formatStoreVersion(listing.latestVersion)}`
            : state === "current"
              ? gt("Up to date")
              : gt("Could not check for updates"),
  };
}
