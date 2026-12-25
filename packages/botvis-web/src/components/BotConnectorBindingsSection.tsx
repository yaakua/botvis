import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { PlugIcon, PlusIcon, RefreshCwIcon, SlidersHorizontalIcon, Trash2Icon } from "lucide-react";
import {
  isBotvisCapabilityCode,
  type BotCapabilityModelOverride,
  type BotCapabilityModelOverrides,
  type BotConnectorSlotBinding,
  type BotPackCapabilitySlotProbe,
  type BotPackCapabilitySlotSpec,
  type BotvisCapabilityCatalog,
  type BotvisCapabilityCode,
  type BotvisCapabilityConfigMap,
  type McpConnectorDomain,
  type McpConnectorItem,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

import { useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  getMcpDomainLabel,
  inferClientSlotExpectedDomain,
} from "../views/botvisConnectors.logic.ts";
import { BotCapabilityModelOverrideControls } from "./BotCapabilityModelOverrideControls.tsx";
import { ConnectorSlotBindingCard } from "./ConnectorSlotBindingSelect.tsx";

interface CommonCapabilitySlotPreset {
  readonly slotKey: string;
  readonly labelEn: string;
  readonly labelZh: string;
  readonly category: string;
  readonly expectedDomain: McpConnectorDomain;
}

const COMMON_SLOT_PRESETS: ReadonlyArray<CommonCapabilitySlotPreset> = [
  {
    slotKey: "audio.tts",
    labelEn: "Text to Speech (AI Voice)",
    labelZh: "文本转语音（AI 配音）",
    category: "audio",
    expectedDomain: "audio_speech",
  },
  {
    slotKey: "audio.voice_clone",
    labelEn: "Voice Cloning",
    labelZh: "声音克隆（音色复刻）",
    category: "audio",
    expectedDomain: "audio_speech",
  },
  {
    slotKey: "audio.asr",
    labelEn: "Speech to Text",
    labelZh: "语音转文字",
    category: "audio",
    expectedDomain: "audio_speech",
  },
  {
    slotKey: "audio.vocal_separate",
    labelEn: "Vocal Separation",
    labelZh: "音频人声分离",
    category: "audio",
    expectedDomain: "audio_speech",
  },
  {
    slotKey: "audio.sfx",
    labelEn: "Sound Effects & Ambience (Codex AudioGen)",
    labelZh: "立体声音效 / 配乐（Codex AudioGen）",
    category: "audio",
    expectedDomain: "audio_speech",
  },
  {
    slotKey: "image.generate",
    labelEn: "Image Generation",
    labelZh: "图片生成",
    category: "image",
    expectedDomain: "image_design",
  },
  {
    slotKey: "video.generate",
    labelEn: "Video Generation",
    labelZh: "视频生成",
    category: "video",
    expectedDomain: "video_media",
  },
  {
    slotKey: "video.parse",
    labelEn: "Video Parse",
    labelZh: "视频解析",
    category: "media_tool",
    expectedDomain: "video_media",
  },
  {
    slotKey: "ecommerce.white_background",
    labelEn: "E-Commerce White Background",
    labelZh: "电商白底图生成",
    category: "image",
    expectedDomain: "image_design",
  },
  {
    slotKey: "ecommerce.pose_change",
    labelEn: "E-Commerce Model Pose Change",
    labelZh: "电商模特换姿",
    category: "image",
    expectedDomain: "image_design",
  },
  {
    slotKey: "docs.feishu",
    labelEn: "Docs / Bitable Sync",
    labelZh: "飞书文档 / 多维表格同步",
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

const CORE_DEFAULT_OVERRIDE_CAPABILITIES: ReadonlyArray<BotvisCapabilityCode> = [
  "image.generate",
  "audio.tts",
  "video.generate",
];

const ALL_OVERRIDABLE_CAPABILITIES: ReadonlyArray<BotvisCapabilityCode> = [
  "image.generate",
  "audio.tts",
  "video.generate",
  "audio.asr",
  "audio.voice_clone",
  "audio.vocal_separate",
  "video.parse",
  "ecommerce.white_background",
  "ecommerce.pose_change",
];

export interface BotConnectorBindingsSectionProps {
  readonly enabledSlots: ReadonlyArray<string>;
  readonly bindings: Readonly<Record<string, BotConnectorSlotBinding>>;
  readonly capabilityModelOverrides?: BotCapabilityModelOverrides | undefined;
  readonly onCapabilityModelOverridesChange?:
    | ((next: BotCapabilityModelOverrides) => void)
    | undefined;
  readonly onChange: (next: {
    readonly enabledSlots: string[];
    readonly bindings: Record<string, BotConnectorSlotBinding>;
  }) => void;
  readonly inline?: boolean | undefined;
}

export function BotConnectorBindingsSection({
  enabledSlots,
  bindings,
  capabilityModelOverrides = {},
  onCapabilityModelOverridesChange,
  onChange,
  inline = false,
}: BotConnectorBindingsSectionProps) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const navigate = useNavigate();

  const [connectors, setConnectors] = useState<McpConnectorItem[]>([]);
  const [probes, setProbes] = useState<BotPackCapabilitySlotProbe[]>([]);
  const [capCatalog, setCapCatalog] = useState<BotvisCapabilityCatalog | null>(null);
  const [capConfig, setCapConfig] = useState<BotvisCapabilityConfigMap | null>(null);
  const [loading, setLoading] = useState(false);
  const [addSlotKey, setAddSlotKey] = useState<string>("");
  const [extraOverrideCaps, setExtraOverrideCaps] = useState<BotvisCapabilityCode[]>([]);
  const [addOverrideCap, setAddOverrideCap] = useState<string>("");

  const activeSlotKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const k of enabledSlots) {
      if (k.trim()) keys.add(k.trim());
    }
    for (const k of Object.keys(bindings)) {
      if (k.trim()) keys.add(k.trim());
    }
    return [...keys];
  }, [enabledSlots, bindings]);

  const slotSpecs = useMemo<BotPackCapabilitySlotSpec[]>(() => {
    return activeSlotKeys.map((slotKey) => {
      const preset = COMMON_SLOT_PRESETS.find((p) => p.slotKey === slotKey);
      const existing = bindings[slotKey];
      const expectedDomain =
        preset?.expectedDomain ?? existing?.targetDomain ?? inferClientSlotExpectedDomain(slotKey);
      return {
        slotKey,
        label: preset ? (locale === "zh" ? preset.labelZh : preset.labelEn) : slotKey,
        category: preset?.category ?? "mcp",
        expectedDomain,
        required: false,
        preferredCapabilityCode: preset ? slotKey : undefined,
      };
    });
  }, [activeSlotKeys, bindings, locale]);

  const refreshProbes = async () => {
    setLoading(true);
    try {
      const [invRes, probeRes, catRes] = await Promise.all([
        api.listMcpConnectors().catch(() => null),
        slotSpecs.length > 0
          ? api.probeConnectorSlots(slotSpecs).catch(() => [])
          : Promise.resolve([]),
        api.getCapabilitiesCatalog({ refresh: false }).catch(() => null),
      ]);
      if (invRes) setConnectors(invRes.connectors);
      setProbes(probeRes);
      if (catRes) {
        setCapCatalog(catRes.catalog);
        setCapConfig(catRes.config);
      }
    } catch {
      // Errors are handled per-request via .catch fallbacks.
    }
    setLoading(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads connector inventory and slot probes from the server on mount or when slot bindings change
  useEffect(() => {
    let active = true;
    const run = async () => {
      await Promise.resolve();
      if (!active) return;
      setLoading(true);
      try {
        const [invRes, probeRes, catRes] = await Promise.all([
          api.listMcpConnectors().catch(() => null),
          slotSpecs.length > 0
            ? api.probeConnectorSlots(slotSpecs).catch(() => [])
            : Promise.resolve([]),
          api.getCapabilitiesCatalog({ refresh: false }).catch(() => null),
        ]);
        if (!active) return;
        if (invRes) setConnectors(invRes.connectors);
        setProbes(probeRes);
        if (catRes) {
          setCapCatalog(catRes.catalog);
          setCapConfig(catRes.config);
        }
      } catch {
        // Errors are handled per-request via .catch fallbacks.
      }
      if (active) setLoading(false);
    };
    void run();
    return () => {
      active = false;
    };
  }, [api, slotSpecs]);

  const addablePresets = useMemo(() => {
    const activeSet = new Set(activeSlotKeys);
    const items: Array<{
      readonly key: string;
      readonly label: string;
      readonly domain: McpConnectorDomain;
    }> = [];
    for (const preset of COMMON_SLOT_PRESETS) {
      if (!activeSet.has(preset.slotKey)) {
        items.push({
          key: preset.slotKey,
          label: `${locale === "zh" ? preset.labelZh : preset.labelEn} (${getMcpDomainLabel(preset.expectedDomain, locale)})`,
          domain: preset.expectedDomain,
        });
      }
    }
    for (const conn of connectors) {
      if (conn.providerKind !== "user" || conn.status === "disabled") continue;
      const mcpSlotKey = `mcp.${conn.name}`;
      if (!activeSet.has(mcpSlotKey)) {
        items.push({
          key: mcpSlotKey,
          label: `MCP · ${conn.name} (${getMcpDomainLabel(conn.domain, locale)})`,
          domain: conn.domain,
        });
      }
    }
    return items;
  }, [activeSlotKeys, connectors, locale]);

  const handleAddSlot = () => {
    const key = addSlotKey.trim();
    if (!key) return;
    const nextSlots = [...new Set([...activeSlotKeys, key])];
    const nextBindings = { ...bindings };
    if (key.startsWith("mcp.")) {
      const mcpName = key.slice("mcp.".length);
      const matched = connectors.find((c) => c.name === mcpName);
      if (matched) {
        nextBindings[key] = {
          slotKey: key,
          mode: "reused_local",
          targetSource: "mcp",
          targetId: `mcp:${matched.id}`,
          targetLabel: matched.name,
          targetDomain: matched.domain,
          ...(matched.toolNames.length > 0 ? { targetToolNames: matched.toolNames } : {}),
        };
      }
    }
    onChange({ enabledSlots: nextSlots, bindings: nextBindings });
    setAddSlotKey("");
  };

  const handleRemoveSlot = (slotKey: string) => {
    const nextSlots = activeSlotKeys.filter((k) => k !== slotKey);
    const nextBindings = { ...bindings };
    delete nextBindings[slotKey];
    onChange({ enabledSlots: nextSlots, bindings: nextBindings });
  };

  const handleOverrideChange = (
    capability: BotvisCapabilityCode,
    nextOverride: BotCapabilityModelOverride | undefined,
  ) => {
    if (!onCapabilityModelOverridesChange) return;
    const next: BotCapabilityModelOverrides = { ...capabilityModelOverrides };
    if (!nextOverride) {
      delete next[capability];
    } else {
      next[capability] = nextOverride;
    }
    onCapabilityModelOverridesChange(next);
  };

  const replacedCount = Object.values(bindings).filter(
    (b) => b.targetSource === "mcp" || b.mode === "custom" || b.mode === "deferred_lazy",
  ).length;
  const overrideCount = Object.values(capabilityModelOverrides).filter((ov) =>
    Boolean(ov && (ov.model || ov.resolution || ov.duration)),
  ).length;

  const probeCapabilitySet = useMemo(
    () =>
      new Set<string>(
        probes
          .map((p) => p.slotKey)
          .filter((slotKey) => {
            if (!isBotvisCapabilityCode(slotKey)) return false;
            const b = bindings[slotKey];
            return b?.targetSource !== "mcp" && b?.mode !== "custom" && b?.mode !== "deferred_lazy";
          }),
      ),
    [probes, bindings],
  );

  const standaloneOverrideCaps = useMemo<BotvisCapabilityCode[]>(() => {
    if (!onCapabilityModelOverridesChange) return [];
    const list: BotvisCapabilityCode[] = [];
    const seen = new Set<string>(probeCapabilitySet);
    // When the Bot has no explicit official capability slots restricted, expose core media slots for quick per-Bot model selection.
    if (activeSlotKeys.length === 0) {
      for (const cap of CORE_DEFAULT_OVERRIDE_CAPABILITIES) {
        if (!seen.has(cap)) {
          seen.add(cap);
          list.push(cap);
        }
      }
    }
    for (const key of Object.keys(capabilityModelOverrides)) {
      if (isBotvisCapabilityCode(key) && !seen.has(key)) {
        seen.add(key);
        list.push(key);
      }
    }
    for (const cap of extraOverrideCaps) {
      if (!seen.has(cap)) {
        seen.add(cap);
        list.push(cap);
      }
    }
    return list;
  }, [
    activeSlotKeys.length,
    capabilityModelOverrides,
    extraOverrideCaps,
    onCapabilityModelOverridesChange,
    probeCapabilitySet,
  ]);

  const addableOverrideCaps = useMemo(() => {
    const shown = new Set<string>([...probeCapabilitySet, ...standaloneOverrideCaps]);
    return ALL_OVERRIDABLE_CAPABILITIES.filter((cap) => !shown.has(cap));
  }, [probeCapabilitySet, standaloneOverrideCaps]);

  const capabilityTitle = (cap: BotvisCapabilityCode): string => {
    const preset = COMMON_SLOT_PRESETS.find((p) => p.slotKey === cap);
    if (preset) return locale === "zh" ? preset.labelZh : preset.labelEn;
    return capCatalog?.capabilities.find((c) => c.code === cap)?.name ?? cap;
  };

  return (
    <div
      data-bot-connector-bindings=""
      className={
        inline
          ? "space-y-3 rounded-xl border border-border bg-background p-4"
          : "space-y-2.5 rounded-xl border border-border/80 bg-muted/20 p-3.5"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <PlugIcon className="size-3.5 text-primary" />
            <span>{t("Connector & MCP Bindings", "连接器与 MCP 能力绑定")}</span>
            {replacedCount > 0 ? (
              <Badge variant="info" size="sm">
                {t(`${replacedCount} customized`, `${replacedCount} 项已替换`)}
              </Badge>
            ) : null}
            {overrideCount > 0 ? (
              <Badge variant="secondary" size="sm">
                {t(`${overrideCount} model override(s)`, `${overrideCount} 项专属模型`)}
              </Badge>
            ) : null}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {t(
              "Replace any Bot capability slot with your own local MCP server of the same category. Local bindings are preserved across Bot Store updates.",
              "可将该 Bot 的任意能力槽位替换为本机同分类 MCP 服务；替换配置仅存于本机，商城升级 Bot 时自动保留不被覆盖。",
            )}
          </p>
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={loading}
          onClick={() => void refreshProbes()}
        >
          <RefreshCwIcon className={`size-3 ${loading ? "animate-spin" : ""}`} />
          <span>{t("Refresh", "刷新")}</span>
        </Button>
      </div>

      {probes.length > 0 ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {probes.map((slot) => {
            const slotBinding = bindings[slot.slotKey];
            const showModelOverride =
              Boolean(onCapabilityModelOverridesChange) &&
              isBotvisCapabilityCode(slot.slotKey) &&
              slotBinding?.targetSource !== "mcp" &&
              slotBinding?.mode !== "custom" &&
              slotBinding?.mode !== "deferred_lazy";
            const capCode = showModelOverride ? (slot.slotKey as BotvisCapabilityCode) : null;
            return (
              <div key={slot.slotKey} className="relative space-y-1.5">
                <ConnectorSlotBindingCard
                  slot={slot}
                  binding={slotBinding}
                  locale={locale}
                  onChange={(nextBinding) => {
                    onChange({
                      enabledSlots: [...new Set([...activeSlotKeys, slot.slotKey])],
                      bindings: {
                        ...bindings,
                        [slot.slotKey]: nextBinding,
                      },
                    });
                  }}
                  onOpenConnectors={() => {
                    void navigate({ to: "/$", params: { _splat: "connectors" } });
                  }}
                />
                {capCode ? (
                  <BotCapabilityModelOverrideControls
                    capability={capCode}
                    override={capabilityModelOverrides[capCode]}
                    slot={capConfig?.slots?.[capCode]}
                    catalogItem={capCatalog?.capabilities.find((c) => c.code === capCode)}
                    locale={locale}
                    onChange={(nextOv) => handleOverrideChange(capCode, nextOv)}
                  />
                ) : null}
                <button
                  type="button"
                  aria-label={t(`Remove ${slot.label} slot`, `移除 ${slot.label} 槽位绑定`)}
                  onClick={() => handleRemoveSlot(slot.slotKey)}
                  className="inline-flex cursor-pointer items-center gap-1 px-1 text-[10px] text-muted-foreground hover:text-destructive"
                >
                  <Trash2Icon className="size-2.5" />
                  <span>{t("Remove slot", "移除该槽位")}</span>
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-border/80 px-3 py-2.5 text-[11px] text-muted-foreground">
          {t(
            "No explicit capability slot bindings yet. Add a slot below to bind or replace a built-in connector with your own MCP server.",
            "当前尚未绑定特定能力槽位。可在下方添加槽位，将该 Bot 的官方能力或第三方 MCP 替换为本机已有连接器。",
          )}
        </div>
      )}

      {/* Standalone Per-Bot Official Capability Model Overrides (does not restrict enabledConnectorSlots) */}
      {onCapabilityModelOverridesChange && standaloneOverrideCaps.length > 0 ? (
        <div
          data-bot-capability-model-overrides-section=""
          className="space-y-2 border-t border-border/60 pt-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <SlidersHorizontalIcon className="size-3.5 text-primary" />
                <span>
                  {t(
                    "Official Capability Model Overrides (This Bot Only)",
                    "官方能力模型覆盖（仅对本 Bot 生效）",
                  )}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t(
                  "Bind dedicated image, TTS, or video models for this Bot. Unset items follow global connector defaults.",
                  "可为当前 Bot 单独指定生图、配音、视频等官方能力的默认模型与清晰度；未指定时自动跟随全局连接器默认。",
                )}
              </p>
            </div>
            {addableOverrideCaps.length > 0 ? (
              <div className="flex items-center gap-1.5">
                <select
                  aria-label={t("Add official capability override", "添加其他官方能力模型覆盖")}
                  value={addOverrideCap}
                  onChange={(e) => {
                    const picked = e.target.value;
                    if (picked && isBotvisCapabilityCode(picked)) {
                      setExtraOverrideCaps((prev) =>
                        prev.includes(picked) ? prev : [...prev, picked],
                      );
                      setAddOverrideCap("");
                    }
                  }}
                  className="rounded-md border border-border bg-background px-2 py-1 text-[11px] text-foreground"
                >
                  <option value="">{t("+ More capabilities...", "+ 添加其他官方能力...")}</option>
                  {addableOverrideCaps.map((cap) => (
                    <option key={cap} value={cap}>
                      {capabilityTitle(cap)} ({cap})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            {standaloneOverrideCaps.map((capCode) => (
              <div
                key={capCode}
                className="space-y-1.5 rounded-lg border border-border/75 bg-card p-2.5"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-xs font-medium text-foreground">
                    {capabilityTitle(capCode)}
                  </span>
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {capCode}
                  </code>
                </div>
                <BotCapabilityModelOverrideControls
                  capability={capCode}
                  override={capabilityModelOverrides[capCode]}
                  slot={capConfig?.slots?.[capCode]}
                  catalogItem={capCatalog?.capabilities.find((c) => c.code === capCode)}
                  locale={locale}
                  onChange={(nextOv) => handleOverrideChange(capCode, nextOv)}
                />
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Add slot row */}
      {addablePresets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <div className="min-w-[220px] flex-1">
            <Select
              value={addSlotKey || "__none__"}
              onValueChange={(val) => {
                setAddSlotKey(val && val !== "__none__" ? val : "");
              }}
            >
              <SelectTrigger size="sm">
                <SelectValue>
                  {addSlotKey
                    ? (addablePresets.find((p) => p.key === addSlotKey)?.label ?? addSlotKey)
                    : t(
                        "Add capability slot or MCP binding...",
                        "添加要绑定 / 替换的能力槽位或 MCP...",
                      )}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="start">
                <SelectItem value="__none__">
                  {t("Select a capability slot...", "请选择能力槽位...")}
                </SelectItem>
                {addablePresets.map((item) => (
                  <SelectItem key={item.key} value={item.key}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!addSlotKey}
            onClick={handleAddSlot}
          >
            <PlusIcon className="size-3" />
            <span>{t("Add Binding", "添加绑定")}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
