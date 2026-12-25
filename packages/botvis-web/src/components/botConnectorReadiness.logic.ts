import {
  isBotvisCapabilityCode,
  type BotCapabilityModelOverrides,
  type BotConnectorSlotBinding,
  type BotPackCapabilitySlotBinding,
  type BotPackCapabilitySlotProbe,
  type BotPackCapabilitySlotSpec,
  type BotvisAccountState,
  type BotvisCapabilityCatalog,
  type BotvisCapabilityCode,
  type BotvisCapabilityConfigMap,
  type McpConnectorDomain,
  type McpConnectorItem,
} from "@botvis/contracts";

import type { BotRosterItem, BotvisApiClient } from "../api.ts";
import {
  summarizeSlotReadiness,
  type BotStoreSlotReadinessItem,
  type BotStoreSlotReadinessSummary,
} from "../views/botStoreInstall.logic.ts";
import { inferClientSlotExpectedDomain } from "../views/botvisConnectors.logic.ts";

export interface BotConnectorSlotPresetMeta {
  readonly slotKey: string;
  readonly labelEn: string;
  readonly labelZh: string;
  readonly category: string;
  readonly expectedDomain: McpConnectorDomain;
  readonly capabilityCode?: BotvisCapabilityCode | undefined;
}

export const BOT_CONNECTOR_SLOT_PRESETS: ReadonlyArray<BotConnectorSlotPresetMeta> = [
  {
    slotKey: "image.generate",
    labelEn: "Image Generation",
    labelZh: "图片生成",
    category: "image",
    expectedDomain: "image_design",
    capabilityCode: "image.generate",
  },
  {
    slotKey: "video.generate",
    labelEn: "Video Generation",
    labelZh: "视频生成",
    category: "video",
    expectedDomain: "video_media",
    capabilityCode: "video.generate",
  },
  {
    slotKey: "audio.tts",
    labelEn: "Text to Speech (AI Voice)",
    labelZh: "文本转语音（AI 配音）",
    category: "audio",
    expectedDomain: "audio_speech",
    capabilityCode: "audio.tts",
  },
  {
    slotKey: "audio.voice_clone",
    labelEn: "Voice Cloning",
    labelZh: "声音克隆（音色复刻）",
    category: "audio",
    expectedDomain: "audio_speech",
    capabilityCode: "audio.voice_clone",
  },
  {
    slotKey: "audio.asr",
    labelEn: "Speech to Text",
    labelZh: "语音转文字",
    category: "audio",
    expectedDomain: "audio_speech",
    capabilityCode: "audio.asr",
  },
  {
    slotKey: "audio.vocal_separate",
    labelEn: "Vocal Separation",
    labelZh: "音频人声分离",
    category: "audio",
    expectedDomain: "audio_speech",
    capabilityCode: "audio.vocal_separate",
  },
  {
    slotKey: "audio.sfx",
    labelEn: "Sound Effects & Ambience (Codex AudioGen)",
    labelZh: "立体声音效 / 配乐（Codex AudioGen）",
    category: "audio",
    expectedDomain: "audio_speech",
    capabilityCode: "audio.sfx",
  },
  {
    slotKey: "video.parse",
    labelEn: "Video Parse",
    labelZh: "视频解析",
    category: "media_tool",
    expectedDomain: "video_media",
    capabilityCode: "video.parse",
  },
  {
    slotKey: "ecommerce.white_background",
    labelEn: "E-Commerce White Background",
    labelZh: "电商白底图生成",
    category: "image",
    expectedDomain: "image_design",
    capabilityCode: "ecommerce.white_background",
  },
  {
    slotKey: "ecommerce.pose_change",
    labelEn: "E-Commerce Model Pose Change",
    labelZh: "电商模特换姿",
    category: "image",
    expectedDomain: "image_design",
    capabilityCode: "ecommerce.pose_change",
  },
  {
    slotKey: "docs.feishu",
    labelEn: "Feishu Docs / Bitable",
    labelZh: "飞书文档 / 多维表格",
    category: "connector",
    expectedDomain: "docs_collab",
  },
  {
    slotKey: "local.asset_hub",
    labelEn: "Local Data Hub",
    labelZh: "本地数据中心",
    category: "connector",
    expectedDomain: "social_content",
  },
];

const LEGACY_SLOT_KEY_LABELS: Readonly<
  Record<string, { readonly en: string; readonly zh: string }>
> = {
  slot_image_gen: { en: "Image Gen", zh: "图像生成" },
  slot_video_gen: { en: "Video Gen", zh: "视频生成" },
  slot_video_parse: { en: "Video Parse", zh: "视频解析" },
  slot_vocal_separate: { en: "Vocal Separate", zh: "人声分离" },
  slot_tts: { en: "Voiceover TTS", zh: "旁白配音" },
  slot_voice_clone: { en: "Voice Clone", zh: "声音克隆" },
  slot_asr: { en: "Speech to Text", zh: "语音转文字" },
};

export const LEGACY_SLOT_KEY_TO_CAPABILITY: Readonly<Record<string, BotvisCapabilityCode>> = {
  slot_image_gen: "image.generate",
  slot_video_gen: "video.generate",
  slot_video_parse: "video.parse",
  slot_vocal_separate: "audio.vocal_separate",
  slot_tts: "audio.tts",
  slot_voice_clone: "audio.voice_clone",
  slot_asr: "audio.asr",
};

export function resolveSlotCapabilityCode(slotKey: string): BotvisCapabilityCode | undefined {
  const trimmed = slotKey.trim();
  if (isBotvisCapabilityCode(trimmed)) return trimmed;
  return LEGACY_SLOT_KEY_TO_CAPABILITY[trimmed];
}

export function getBotConnectorSlotLabel(slotKey: string, locale: "zh" | "en"): string {
  const trimmed = slotKey.trim();
  const preset = BOT_CONNECTOR_SLOT_PRESETS.find((p) => p.slotKey === trimmed);
  if (preset) return locale === "zh" ? preset.labelZh : preset.labelEn;
  const legacy = LEGACY_SLOT_KEY_LABELS[trimmed];
  if (legacy) return locale === "zh" ? legacy.zh : legacy.en;
  if (trimmed.startsWith("mcp.")) return `MCP · ${trimmed.slice("mcp.".length)}`;
  return trimmed;
}

export function countActiveCapabilityModelOverrides(
  overrides: BotCapabilityModelOverrides | undefined,
): number {
  if (!overrides) return 0;
  return Object.values(overrides).filter((ov) =>
    Boolean(ov && (ov.model?.trim() || ov.resolution?.trim() || (ov.duration ?? 0) > 0)),
  ).length;
}

export type BotConnectorProfileLike = Pick<
  BotRosterItem,
  | "id"
  | "packInstanceId"
  | "enabledConnectorSlots"
  | "connectorBindings"
  | "capabilityModelOverrides"
>;

export interface CollectedBotConnectorSlots {
  readonly slotKeys: ReadonlyArray<string>;
  readonly bindings: Record<string, BotPackCapabilitySlotBinding>;
  readonly hasDeclaredSlots: boolean;
  readonly overrideCount: number;
}

export function collectBotConnectorSlots(
  bot: BotConnectorProfileLike,
  matchingPack?:
    | { readonly slotBindings: Record<string, BotPackCapabilitySlotBinding> }
    | undefined,
): CollectedBotConnectorSlots {
  const bindings: Record<string, BotPackCapabilitySlotBinding> = {
    ...matchingPack?.slotBindings,
    ...bot.connectorBindings,
  };

  const slotKeySet = new Set<string>();
  for (const key of Object.keys(bindings)) {
    const trimmed = key.trim();
    if (trimmed) slotKeySet.add(trimmed);
  }
  for (const key of bot.enabledConnectorSlots ?? []) {
    const trimmed = key.trim();
    if (trimmed) slotKeySet.add(trimmed);
  }
  const overrides = bot.capabilityModelOverrides;
  if (overrides) {
    for (const [key, ov] of Object.entries(overrides)) {
      if (
        isBotvisCapabilityCode(key) &&
        ov &&
        (ov.model?.trim() || ov.resolution?.trim() || (ov.duration ?? 0) > 0)
      ) {
        slotKeySet.add(key);
      }
    }
  }

  const slotKeys = [...slotKeySet];
  const overrideCount = countActiveCapabilityModelOverrides(overrides);
  const hasDeclaredSlots = Boolean(bot.packInstanceId || slotKeys.length > 0);
  return { slotKeys, bindings, hasDeclaredSlots, overrideCount };
}

export function buildBotConnectorSlotSpecs(
  slotKeys: ReadonlyArray<string>,
  bindings: Readonly<Record<string, BotConnectorSlotBinding>>,
  locale: "zh" | "en",
): BotPackCapabilitySlotSpec[] {
  return slotKeys.map((slotKey) => {
    const preset = BOT_CONNECTOR_SLOT_PRESETS.find((p) => p.slotKey === slotKey);
    const mappedCap = resolveSlotCapabilityCode(slotKey);
    const existing = bindings[slotKey];
    const expectedDomain =
      preset?.expectedDomain ??
      existing?.targetDomain ??
      inferClientSlotExpectedDomain(mappedCap ?? slotKey);
    return {
      slotKey,
      label: getBotConnectorSlotLabel(slotKey, locale),
      category: preset?.category ?? (mappedCap ?? slotKey).split(".")[0] ?? "connector",
      expectedDomain,
      required: existing?.mode !== "deferred_lazy",
      preferredCapabilityCode: mappedCap,
    };
  });
}

export function resolveConfigurableConnectorForSlot(
  slotKey: string,
  connectors: ReadonlyArray<McpConnectorItem>,
): McpConnectorItem | null {
  const trimmed = slotKey.trim();
  if (trimmed === "docs.feishu") {
    return connectors.find((c) => c.id === "official:feishu-sync") ?? null;
  }
  const capCode = resolveSlotCapabilityCode(trimmed);
  if (capCode) {
    return connectors.find((c) => c.capabilityCode === capCode) ?? null;
  }
  return null;
}

export interface BotConnectorRailStatusSummary {
  readonly totalCount: number;
  readonly readyCount: number;
  readonly gapCount: number;
  readonly requiredGapCount: number;
  readonly optionalGapCount: number;
  readonly overrideCount: number;
  readonly badgeCount: number | null;
  readonly badgeTone: "warning" | "muted";
  readonly badgePosition: "top-right" | "bottom-right";
}

export const EMPTY_BOT_CONNECTOR_RAIL_STATUS: BotConnectorRailStatusSummary = {
  totalCount: 0,
  readyCount: 0,
  gapCount: 0,
  requiredGapCount: 0,
  optionalGapCount: 0,
  overrideCount: 0,
  badgeCount: null,
  badgeTone: "muted",
  badgePosition: "bottom-right",
};

export function summarizeBotConnectorRailStatus(
  readiness: Pick<
    BotStoreSlotReadinessSummary,
    "totalCount" | "readyCount" | "gapCount" | "requiredGapCount" | "optionalGapCount"
  >,
  overrideCount = 0,
): BotConnectorRailStatusSummary {
  const hasGaps = readiness.gapCount > 0;
  const badgeCount = hasGaps
    ? readiness.gapCount
    : readiness.totalCount > 0
      ? readiness.totalCount
      : null;
  return {
    totalCount: readiness.totalCount,
    readyCount: readiness.readyCount,
    gapCount: readiness.gapCount,
    requiredGapCount: readiness.requiredGapCount,
    optionalGapCount: readiness.optionalGapCount,
    overrideCount,
    badgeCount,
    badgeTone: hasGaps ? "warning" : "muted",
    badgePosition: hasGaps ? "top-right" : "bottom-right",
  };
}

export function evaluateBotConnectorReadiness(params: {
  readonly probes: ReadonlyArray<BotPackCapabilitySlotProbe>;
  readonly fallbackSlotKeys?: ReadonlyArray<string> | undefined;
  readonly slotBindings: Readonly<Record<string, BotPackCapabilitySlotBinding>>;
  readonly accountState: BotvisAccountState | null;
  readonly capabilityConfigs: BotvisCapabilityConfigMap | null;
  readonly locale: "zh" | "en";
}): BotStoreSlotReadinessSummary {
  const base = summarizeSlotReadiness({
    capabilitySlots: params.probes,
    fallbackSlotKeys: params.fallbackSlotKeys,
    slotBindings: params.slotBindings,
    accountState: params.accountState,
    capabilityConfigs: params.capabilityConfigs,
    locale: params.locale,
  });

  // Refine Feishu slot readiness: Feishu requires local Feishu app credentials (or a bound local MCP),
  // not merely being signed into Botvis Official Account.
  const isZh = params.locale === "zh";
  const probesByKey = new Map(params.probes.map((p) => [p.slotKey, p] as const));
  let changed = false;
  const refinedItems: BotStoreSlotReadinessItem[] = base.items.map((item) => {
    const binding = params.slotBindings[item.slotKey];
    const probe = probesByKey.get(item.slotKey);
    if (
      item.slotKey === "audio.sfx" &&
      probe &&
      (probe.status === "reusable" || probe.status === "ready") &&
      !item.ready
    ) {
      changed = true;
      return {
        ...item,
        ready: true,
        reasonCode: "ready_local",
        reasonText: isZh
          ? "已自动激活本机官方 Codex AudioGen 音效能力（0 积分）"
          : "Local official Codex AudioGen SFX is active (0 credits)",
      };
    }
    if (
      item.slotKey === "audio.sfx" &&
      item.ready &&
      binding?.mode === "official_gateway" &&
      probe &&
      probe.status !== "reusable" &&
      probe.status !== "ready"
    ) {
      changed = true;
      return {
        ...item,
        ready: false,
        reasonCode: "missing_local",
        reasonText: isZh
          ? "需本机至少 1 个官方非中转 ChatGPT Codex 账号（已启用 audiogen 插件）"
          : "Requires at least 1 official non-relay ChatGPT Codex account with audiogen plugin",
      };
    }
    if (
      item.slotKey === "docs.feishu" &&
      item.ready &&
      binding?.mode === "official_gateway" &&
      probe &&
      probe.status !== "reusable" &&
      probe.status !== "ready"
    ) {
      changed = true;
      return {
        ...item,
        ready: false,
        reasonCode: "missing_local",
        reasonText: isZh
          ? "飞书连接器尚未配置应用凭据（App ID / App Secret）"
          : "Feishu connector credentials (App ID / App Secret) are not configured yet",
      };
    }
    return item;
  });

  if (!changed) return base;

  const gaps = refinedItems.filter((item) => !item.ready);
  const requiredGapCount = gaps.filter((item) => item.required).length;
  const optionalGapCount = gaps.length - requiredGapCount;
  const bySlotKey: Record<string, BotStoreSlotReadinessItem> = {};
  for (const item of refinedItems) {
    bySlotKey[item.slotKey] = item;
  }
  return {
    totalCount: refinedItems.length,
    readyCount: refinedItems.length - gaps.length,
    gapCount: gaps.length,
    requiredGapCount,
    optionalGapCount,
    items: refinedItems,
    gaps,
    bySlotKey,
  };
}

export interface BotConnectorReadinessSnapshot {
  readonly slotKeys: ReadonlyArray<string>;
  readonly hasDeclaredSlots: boolean;
  readonly probes: ReadonlyArray<BotPackCapabilitySlotProbe>;
  readonly bindings: Record<string, BotPackCapabilitySlotBinding>;
  readonly account: BotvisAccountState | null;
  readonly caps: BotvisCapabilityConfigMap | null;
  readonly catalog: BotvisCapabilityCatalog | null;
  readonly connectors: ReadonlyArray<McpConnectorItem>;
  readonly readiness: BotStoreSlotReadinessSummary;
  readonly railStatus: BotConnectorRailStatusSummary;
}

export async function fetchBotConnectorReadiness(
  api: Pick<
    BotvisApiClient,
    | "listInstalledBotPacks"
    | "getAccountState"
    | "getCapabilitiesConfig"
    | "listMcpConnectors"
    | "getCapabilitiesCatalog"
    | "probeConnectorSlots"
  >,
  bot: BotConnectorProfileLike,
  locale: "zh" | "en",
): Promise<BotConnectorReadinessSnapshot> {
  const [packs, account, caps, invRes, catRes] = await Promise.all([
    bot.packInstanceId && typeof api.listInstalledBotPacks === "function"
      ? api.listInstalledBotPacks().catch(() => [])
      : Promise.resolve([]),
    typeof api.getAccountState === "function"
      ? api.getAccountState().catch(() => null)
      : Promise.resolve(null),
    typeof api.getCapabilitiesConfig === "function"
      ? api.getCapabilitiesConfig().catch(() => null)
      : Promise.resolve(null),
    typeof api.listMcpConnectors === "function"
      ? api.listMcpConnectors().catch(() => null)
      : Promise.resolve(null),
    typeof api.getCapabilitiesCatalog === "function"
      ? api.getCapabilitiesCatalog({ refresh: false }).catch(() => null)
      : Promise.resolve(null),
  ]);

  const matchingPack = bot.packInstanceId
    ? packs.find((p) => p.packInstanceId === bot.packInstanceId)
    : undefined;
  const collected = collectBotConnectorSlots(bot, matchingPack);
  const specs = buildBotConnectorSlotSpecs(collected.slotKeys, collected.bindings, locale);
  const probes =
    specs.length > 0 && typeof api.probeConnectorSlots === "function"
      ? await api.probeConnectorSlots(specs).catch(() => [])
      : [];

  const effectiveCaps = caps ?? catRes?.config ?? null;
  const readiness = evaluateBotConnectorReadiness({
    probes,
    fallbackSlotKeys: collected.slotKeys,
    slotBindings: collected.bindings,
    accountState: account,
    capabilityConfigs: effectiveCaps,
    locale,
  });

  return {
    slotKeys: collected.slotKeys,
    hasDeclaredSlots: collected.hasDeclaredSlots,
    probes,
    bindings: collected.bindings,
    account,
    caps: effectiveCaps,
    catalog: catRes?.catalog ?? null,
    connectors: invRes?.connectors ?? [],
    readiness,
    railStatus: summarizeBotConnectorRailStatus(readiness, collected.overrideCount),
  };
}
