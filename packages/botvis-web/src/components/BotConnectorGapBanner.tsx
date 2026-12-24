import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangleIcon, PlugIcon, RefreshCwIcon, XIcon } from "lucide-react";
import type {
  BotPackCapabilitySlotBinding,
  BotPackCapabilitySlotProbe,
  BotPackCapabilitySlotSpec,
  BotvisAccountState,
  BotvisCapabilityConfigMap,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import type { BotRosterItem } from "../api.ts";
import { useBotvisApi, useBotvisRefreshEffect } from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { summarizeSlotReadiness } from "../views/botStoreInstall.logic.ts";
import { inferClientSlotExpectedDomain } from "../views/botvisConnectors.logic.ts";

const SLOT_LABELS: Readonly<Record<string, { readonly en: string; readonly zh: string }>> = {
  "image.generate": { en: "Image Gen", zh: "图像生成" },
  slot_image_gen: { en: "Image Gen", zh: "图像生成" },
  "video.generate": { en: "Video Gen", zh: "视频生成" },
  slot_video_gen: { en: "Video Gen", zh: "视频生成" },
  "video.parse": { en: "Video Parse", zh: "视频解析" },
  slot_video_parse: { en: "Video Parse", zh: "视频解析" },
  "audio.vocal_separate": { en: "Vocal Separate", zh: "人声分离" },
  slot_vocal_separate: { en: "Vocal Separate", zh: "人声分离" },
  "audio.tts": { en: "Voiceover TTS", zh: "旁白配音" },
  slot_tts: { en: "Voiceover TTS", zh: "旁白配音" },
  "audio.voice_clone": { en: "Voice Clone", zh: "声音克隆" },
  slot_voice_clone: { en: "Voice Clone", zh: "声音克隆" },
  "audio.asr": { en: "Speech to Text", zh: "语音转文字" },
  slot_asr: { en: "Speech to Text", zh: "语音转文字" },
  "docs.feishu": { en: "Feishu Docs", zh: "飞书文档" },
  "local.asset_hub": { en: "Local Data Hub", zh: "本地数据中心" },
};

const SLOT_KEY_TO_CAPABILITY: Readonly<Record<string, string>> = {
  slot_image_gen: "image.generate",
  slot_video_gen: "video.generate",
  slot_video_parse: "video.parse",
  slot_vocal_separate: "audio.vocal_separate",
  slot_tts: "audio.tts",
  slot_voice_clone: "audio.voice_clone",
  slot_asr: "audio.asr",
};

export interface BotConnectorGapBannerProps {
  readonly bot: BotRosterItem;
}

interface BotReadinessFetchResult {
  readonly probes: BotPackCapabilitySlotProbe[];
  readonly bindings: Record<string, BotPackCapabilitySlotBinding>;
  readonly account: BotvisAccountState | null;
  readonly caps: BotvisCapabilityConfigMap | null;
}

async function fetchBotReadiness(
  api: ReturnType<typeof useBotvisApi>,
  bot: BotRosterItem,
  uiLocale: "zh" | "en",
): Promise<BotReadinessFetchResult> {
  const [packs, account, caps] = await Promise.all([
    bot.packInstanceId && typeof api.listInstalledBotPacks === "function"
      ? api.listInstalledBotPacks().catch(() => [])
      : Promise.resolve([]),
    api.getAccountState?.().catch(() => null) ?? Promise.resolve(null),
    api.getCapabilitiesConfig?.().catch(() => null) ?? Promise.resolve(null),
  ]);

  const matchingPack = bot.packInstanceId
    ? packs.find((p) => p.packInstanceId === bot.packInstanceId)
    : undefined;

  const combinedBindings: Record<string, BotPackCapabilitySlotBinding> = {
    ...matchingPack?.slotBindings,
    ...bot.connectorBindings,
  };

  const slotKeySet = new Set<string>();
  const hasPackBindings = Boolean(
    matchingPack && Object.keys(matchingPack.slotBindings).length > 0,
  );
  for (const k of Object.keys(combinedBindings)) {
    if (k.trim()) slotKeySet.add(k.trim());
  }
  if (!hasPackBindings) {
    for (const k of bot.enabledConnectorSlots ?? []) {
      if (k.trim()) slotKeySet.add(k.trim());
    }
  }

  const slotKeys = [...slotKeySet];
  if (slotKeys.length === 0) {
    return { probes: [], bindings: {}, account, caps };
  }

  const specs: BotPackCapabilitySlotSpec[] = slotKeys.map((slotKey) => {
    const labelMeta = SLOT_LABELS[slotKey];
    const mappedCap = SLOT_KEY_TO_CAPABILITY[slotKey] ?? (labelMeta ? slotKey : undefined);
    return {
      slotKey,
      label: labelMeta ? (uiLocale === "zh" ? labelMeta.zh : labelMeta.en) : slotKey,
      category: (mappedCap ?? slotKey).split(".")[0] ?? "connector",
      expectedDomain:
        combinedBindings[slotKey]?.targetDomain ??
        inferClientSlotExpectedDomain(mappedCap ?? slotKey),
      required: combinedBindings[slotKey]?.mode !== "deferred_lazy",
      preferredCapabilityCode: mappedCap,
    };
  });

  const probes =
    typeof api.probeConnectorSlots === "function"
      ? await api.probeConnectorSlots(specs).catch(() => [])
      : [];

  return { probes, bindings: combinedBindings, account, caps };
}

export function BotConnectorGapBanner({ bot }: BotConnectorGapBannerProps) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const uiLocale: "zh" | "en" = locale === "zh" ? "zh" : "en";

  const [probes, setProbes] = useState<BotPackCapabilitySlotProbe[]>([]);
  const [mergedBindings, setMergedBindings] = useState<
    Record<string, BotPackCapabilitySlotBinding>
  >({});
  const [accountState, setAccountState] = useState<BotvisAccountState | null>(null);
  const [capabilityConfigs, setCapabilityConfigs] = useState<BotvisCapabilityConfigMap | null>(
    null,
  );
  const [checking, setChecking] = useState(false);
  const [loadedBotId, setLoadedBotId] = useState<string | null>(null);
  const [dismissedBotIds, setDismissedBotIds] = useState<ReadonlySet<string>>(() => new Set());

  const hasDeclaredSlots = Boolean(
    bot.packInstanceId ||
    (bot.enabledConnectorSlots && bot.enabledConnectorSlots.length > 0) ||
    (bot.connectorBindings && Object.keys(bot.connectorBindings).length > 0),
  );

  const checkReadiness = useCallback(async () => {
    if (!hasDeclaredSlots) return;
    setChecking(true);
    const result = await fetchBotReadiness(api, bot, uiLocale).catch(() => null);
    if (result) {
      setProbes(result.probes);
      setMergedBindings(result.bindings);
      setAccountState(result.account);
      setCapabilityConfigs(result.caps);
      setLoadedBotId(bot.id);
    }
    setChecking(false);
  }, [api, bot, hasDeclaredSlots, uiLocale]);

  useBotvisRefreshEffect(checkReadiness);

  const readiness = useMemo(
    () =>
      summarizeSlotReadiness({
        capabilitySlots: probes,
        fallbackSlotKeys: bot.enabledConnectorSlots,
        slotBindings: mergedBindings,
        accountState,
        capabilityConfigs,
        locale: uiLocale,
      }),
    [accountState, bot.enabledConnectorSlots, capabilityConfigs, mergedBindings, probes, uiLocale],
  );

  if (!hasDeclaredSlots || loadedBotId !== bot.id || dismissedBotIds.has(bot.id)) {
    return null;
  }
  if (readiness.gapCount === 0) {
    return null;
  }

  return (
    <div
      data-bot-connector-gap-banner=""
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/8 px-3 py-2 text-xs"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5 font-medium text-amber-900 dark:text-amber-200">
          <AlertTriangleIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            {t(
              `Connector Readiness Notice: ${readiness.gapCount} of ${readiness.totalCount} capability slot(s) not configured yet`,
              `连接器缺口提醒：当前 Bot 仍有 ${readiness.gapCount}/${readiness.totalCount} 项能力或连接器未就绪`,
            )}
          </span>
          <Badge variant="warning" size="sm">
            {t(
              `Required ${readiness.requiredGapCount} · Optional ${readiness.optionalGapCount}`,
              `必选缺口 ${readiness.requiredGapCount} · 可选缺口 ${readiness.optionalGapCount}`,
            )}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          {readiness.gaps.map((gap) => (
            <span
              key={gap.slotKey}
              className="rounded border border-amber-500/35 bg-background/80 px-1.5 py-0.5 text-foreground"
            >
              {gap.label === gap.slotKey ? gap.slotKey : `${gap.label} (${gap.slotKey})`}
            </span>
          ))}
          <span>
            {t(
              "You can chat normally; if a run invokes an unmet capability, Botvis will intercept the error and prompt setup.",
              "你仍可正常对话；运行中若触发未配置能力，框架会自动拦截报错并引导补齐。",
            )}
          </span>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => void navigate({ to: "/connectors" as never })}
        >
          <PlugIcon className="size-3" />
          <span>{t("Configure Connectors", "前往连接器设置")}</span>
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={checking}
          onClick={() => void checkReadiness()}
        >
          <RefreshCwIcon className={`size-3 ${checking ? "animate-spin" : ""}`} />
          <span>{t("Re-check", "重检")}</span>
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={t("Dismiss notice", "暂时收起提醒")}
          onClick={() =>
            setDismissedBotIds((prev) => {
              const next = new Set(prev);
              next.add(bot.id);
              return next;
            })
          }
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
