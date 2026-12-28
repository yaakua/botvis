import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  KeyRoundIcon,
  Loader2Icon,
  LogInIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from "lucide-react";
import {
  isBotvisCapabilityCode,
  type BotCapabilityModelOverride,
  type BotCapabilityModelOverrides,
  type BotConnectorSlotBinding,
  type BotvisCapabilityCode,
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

import type { BotRosterItem } from "../api.ts";
import {
  bumpBotvisEventVersion,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { getMcpDomainLabel } from "../views/botvisConnectors.logic.ts";
import { BotCapabilityModelOverrideControls } from "./BotCapabilityModelOverrideControls.tsx";
import {
  BOT_CONNECTOR_SLOT_PRESETS,
  fetchBotConnectorReadiness,
  getBotConnectorSlotLabel,
  resolveConfigurableConnectorForSlot,
  resolveSlotCapabilityCode,
  type BotConnectorReadinessSnapshot,
} from "./botConnectorReadiness.logic.ts";
import { ConnectorSlotBindingCard } from "./ConnectorSlotBindingSelect.tsx";
import { McpRepairButton } from "./McpRepairButton.tsx";
import { McpConnectorCredentialDialog } from "./McpConnectorCredentialDialog.tsx";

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

export interface BotConnectorsPanelProps {
  readonly bot: BotRosterItem;
  readonly onBotConnectorsChanged?: (() => void | Promise<void>) | undefined;
}

export function BotConnectorsPanel({ bot, onBotConnectorsChanged }: BotConnectorsPanelProps) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const uiLocale: "zh" | "en" = locale === "zh" ? "zh" : "en";

  const [enabledSlots, setEnabledSlots] = useState<string[]>(() => [
    ...(bot.enabledConnectorSlots ?? []),
  ]);
  const [bindings, setBindings] = useState<Record<string, BotConnectorSlotBinding>>(() => ({
    ...bot.connectorBindings,
  }));
  const [overrides, setOverrides] = useState<BotCapabilityModelOverrides>(() => ({
    ...bot.capabilityModelOverrides,
  }));
  const [snapshot, setSnapshot] = useState<BotConnectorReadinessSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [addSlotKey, setAddSlotKey] = useState("");
  const [extraOverrideCaps, setExtraOverrideCaps] = useState<BotvisCapabilityCode[]>([]);
  const [addOverrideCap, setAddOverrideCap] = useState("");
  const [credentialConnector, setCredentialConnector] = useState<McpConnectorItem | null>(null);

  const botSyncSignature = useMemo(
    () =>
      JSON.stringify({
        id: bot.id,
        packInstanceId: bot.packInstanceId ?? null,
        enabledConnectorSlots: bot.enabledConnectorSlots ?? [],
        connectorBindings: bot.connectorBindings ?? {},
        capabilityModelOverrides: bot.capabilityModelOverrides ?? {},
      }),
    [
      bot.capabilityModelOverrides,
      bot.connectorBindings,
      bot.enabledConnectorSlots,
      bot.id,
      bot.packInstanceId,
    ],
  );
  const lastBotSyncRef = useRef(botSyncSignature);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs local editor state when switching Bots or receiving updated Bot profile from server
  useEffect(() => {
    if (lastBotSyncRef.current === botSyncSignature) return;
    lastBotSyncRef.current = botSyncSignature;
    setEnabledSlots([...(bot.enabledConnectorSlots ?? [])]);
    setBindings({ ...bot.connectorBindings });
    setOverrides({ ...bot.capabilityModelOverrides });
  }, [
    bot.capabilityModelOverrides,
    bot.connectorBindings,
    bot.enabledConnectorSlots,
    botSyncSignature,
  ]);

  const effectiveBotForProbe = useMemo(
    () => ({
      id: bot.id,
      packInstanceId: bot.packInstanceId,
      enabledConnectorSlots: enabledSlots,
      connectorBindings: bindings,
      capabilityModelOverrides: overrides,
    }),
    [bindings, bot.id, bot.packInstanceId, enabledSlots, overrides],
  );

  const loadReadiness = useCallback(async () => {
    setLoading(true);
    try {
      const result = await fetchBotConnectorReadiness(api, effectiveBotForProbe, uiLocale);
      setSnapshot(result);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [api, effectiveBotForProbe, uiLocale]);

  useBotvisRefreshEffect(loadReadiness);

  const flashSaved = useCallback((message: string) => {
    setSaveMessage(message);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-clears transient save confirmation toast banner
  useEffect(() => {
    if (!saveMessage) return;
    const timer = window.setTimeout(() => setSaveMessage(null), 2600);
    return () => window.clearTimeout(timer);
  }, [saveMessage]);

  const persistBotUpdate = useCallback(
    async (
      patch: {
        readonly enabledConnectorSlots?: string[] | undefined;
        readonly connectorBindings?: Record<string, BotConnectorSlotBinding> | undefined;
        readonly capabilityModelOverrides?: BotCapabilityModelOverrides | undefined;
      },
      successLabel: string,
    ) => {
      setSaving(true);
      setErrorMsg(null);
      try {
        await api.updateBot(bot.id, patch);
        bumpBotvisEventVersion();
        flashSaved(successLabel);
        await onBotConnectorsChanged?.();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
    },
    [api, bot.id, flashSaved, onBotConnectorsChanged],
  );

  const activeSlotKeys = useMemo(() => {
    if (snapshot) return [...snapshot.slotKeys];
    const keys = new Set<string>();
    for (const k of enabledSlots) {
      if (k.trim()) keys.add(k.trim());
    }
    for (const k of Object.keys(bindings)) {
      if (k.trim()) keys.add(k.trim());
    }
    return [...keys];
  }, [bindings, enabledSlots, snapshot]);

  const mergedBindings = snapshot?.bindings ?? bindings;
  const connectors = snapshot?.connectors ?? [];
  const probes = snapshot?.probes ?? [];
  const readiness = snapshot?.readiness ?? null;
  const capCatalog = snapshot?.catalog ?? null;
  const capConfig = snapshot?.caps ?? null;
  const accountState = snapshot?.account ?? null;

  const handleUpdateSlotBinding = (slotKey: string, nextBinding: BotConnectorSlotBinding) => {
    const nextSlots = [...new Set([...enabledSlots, slotKey])];
    const nextBindings = { ...bindings, [slotKey]: nextBinding };
    setEnabledSlots(nextSlots);
    setBindings(nextBindings);
    void persistBotUpdate(
      { enabledConnectorSlots: nextSlots, connectorBindings: nextBindings },
      t("Connector binding saved", "连接器绑定已保存"),
    );
  };

  const handleRemoveSlot = (slotKey: string) => {
    const nextSlots = enabledSlots.filter((k) => k !== slotKey);
    const nextBindings = { ...bindings };
    delete nextBindings[slotKey];
    const nextOverrides: BotCapabilityModelOverrides = { ...overrides };
    const capCode = resolveSlotCapabilityCode(slotKey);
    if (capCode && nextOverrides[capCode]) {
      delete nextOverrides[capCode];
    }
    setEnabledSlots(nextSlots);
    setBindings(nextBindings);
    setOverrides(nextOverrides);
    void persistBotUpdate(
      {
        enabledConnectorSlots: nextSlots,
        connectorBindings: nextBindings,
        capabilityModelOverrides: nextOverrides,
      },
      t("Connector slot removed", "已移除连接器槽位"),
    );
  };

  const handleOverrideChange = (
    capability: BotvisCapabilityCode,
    nextOverride: BotCapabilityModelOverride | undefined,
  ) => {
    const nextOverrides: BotCapabilityModelOverrides = { ...overrides };
    if (!nextOverride) {
      delete nextOverrides[capability];
    } else {
      nextOverrides[capability] = nextOverride;
    }
    setOverrides(nextOverrides);
    void persistBotUpdate(
      { capabilityModelOverrides: nextOverrides },
      t("Bot model override saved", "当前 Bot 专属模型已保存"),
    );
  };

  const addablePresets = useMemo(() => {
    const activeSet = new Set(activeSlotKeys);
    const items: Array<{
      readonly key: string;
      readonly label: string;
      readonly domain: McpConnectorDomain;
    }> = [];
    for (const preset of BOT_CONNECTOR_SLOT_PRESETS) {
      if (!activeSet.has(preset.slotKey)) {
        items.push({
          key: preset.slotKey,
          label: `${uiLocale === "zh" ? preset.labelZh : preset.labelEn} (${getMcpDomainLabel(preset.expectedDomain, uiLocale)})`,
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
          label: `MCP · ${conn.name} (${getMcpDomainLabel(conn.domain, uiLocale)})`,
          domain: conn.domain,
        });
      }
    }
    return items;
  }, [activeSlotKeys, connectors, uiLocale]);

  const handleAddSlot = () => {
    const key = addSlotKey.trim();
    if (!key) return;
    const nextSlots = [...new Set([...enabledSlots, key])];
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
    setEnabledSlots(nextSlots);
    setBindings(nextBindings);
    setAddSlotKey("");
    void persistBotUpdate(
      { enabledConnectorSlots: nextSlots, connectorBindings: nextBindings },
      t("Connector added to this Bot", "已为当前 Bot 关联连接器"),
    );
  };

  const probeCapabilitySet = useMemo(
    () =>
      new Set<string>(
        probes
          .map((p) => resolveSlotCapabilityCode(p.slotKey))
          .filter((capCode): capCode is BotvisCapabilityCode => {
            if (!capCode) return false;
            const b = mergedBindings[capCode];
            return b?.targetSource !== "mcp" && b?.mode !== "custom" && b?.mode !== "deferred_lazy";
          }),
      ),
    [mergedBindings, probes],
  );

  const standaloneOverrideCaps = useMemo<BotvisCapabilityCode[]>(() => {
    const list: BotvisCapabilityCode[] = [];
    const seen = new Set<string>(probeCapabilitySet);
    if (activeSlotKeys.length === 0) {
      for (const cap of CORE_DEFAULT_OVERRIDE_CAPABILITIES) {
        if (!seen.has(cap)) {
          seen.add(cap);
          list.push(cap);
        }
      }
    }
    for (const key of Object.keys(overrides)) {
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
  }, [activeSlotKeys.length, extraOverrideCaps, overrides, probeCapabilitySet]);

  const addableOverrideCaps = useMemo(() => {
    const shown = new Set<string>([...probeCapabilitySet, ...standaloneOverrideCaps]);
    return ALL_OVERRIDABLE_CAPABILITIES.filter((cap) => !shown.has(cap));
  }, [probeCapabilitySet, standaloneOverrideCaps]);

  const openGlobalConnectors = () => {
    void navigate({ to: "/$", params: { _splat: "connectors" } });
  };

  const openOfficialAccount = () => {
    void navigate({ to: "/settings/botvis-account" as never });
  };

  const gapCount = readiness?.gapCount ?? 0;
  const totalCount = readiness?.totalCount ?? 0;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background text-xs"
      data-botvis-bot-connectors-pane=""
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-semibold text-foreground">
          <PlugIcon className="size-3.5 shrink-0 text-primary" />
          <span className="truncate">{t("Connectors", "连接器")}</span>
          {gapCount > 0 ? (
            <Badge variant="warning" size="sm" data-botvis-connectors-gap-badge={gapCount}>
              {t(`${gapCount} unconfigured`, `${gapCount} 项待配置`)}
            </Badge>
          ) : totalCount > 0 ? (
            <Badge variant="success" size="sm">
              {t(`${totalCount} ready`, `${totalCount} 项已就绪`)}
            </Badge>
          ) : null}
          {saving ? (
            <Loader2Icon className="size-3 shrink-0 animate-spin text-muted-foreground" />
          ) : saveMessage ? (
            <span className="truncate text-[10px] font-normal text-emerald-600 dark:text-emerald-400">
              {saveMessage}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t("Refresh connectors", "刷新连接器状态")}
            disabled={loading}
            onClick={() => void loadReadiness()}
          >
            <RefreshCwIcon className={`size-3 ${loading ? "animate-spin" : ""}`} />
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={openGlobalConnectors}
            aria-label={t("Open all connectors", "打开全局连接器管理")}
          >
            <span>{t("All", "全部")}</span>
            <ExternalLinkIcon className="size-3" />
          </Button>
        </div>
      </div>

      {/* Scrollable body */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {errorMsg ? (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-[11px] text-destructive">
            {errorMsg}
          </div>
        ) : null}

        {/* Warning banner for missing / unconfigured connectors */}
        {gapCount > 0 && readiness ? (
          <div
            data-botvis-connectors-warning-box=""
            className="space-y-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5"
          >
            <div className="flex items-start gap-1.5 font-medium text-amber-900 dark:text-amber-200">
              <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>
                {t(
                  `${gapCount} of ${totalCount} connector(s) for this Bot are not configured or missing`,
                  `当前 Bot 有 ${gapCount}/${totalCount} 项连接器尚未配置或不存在`,
                )}
              </span>
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {t(
                "Configure credentials, switch to an existing local MCP, or sign in to Botvis Official Account directly below without leaving this chat.",
                "你可以直接在下方配置密钥、切换本机已有 MCP 替代，或登录官方账号，无需跳回全局设置。",
              )}
            </p>
            <McpRepairButton
              issues={readiness.gaps.map((gap) => ({
                botId: bot.id,
                serverName: gap.slotKey,
                code: gap.reasonCode,
              }))}
              disabled={saving || loading}
            />
            {!accountState?.connected &&
            readiness.gaps.some((g) => g.reasonCode === "not_logged_in") ? (
              <div className="pt-0.5">
                <Button type="button" size="xs" variant="outline" onClick={openOfficialAccount}>
                  <LogInIcon className="size-3" />
                  <span>{t("Sign in Official Account", "登录官方连接器账号")}</span>
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Linked Connector Slots */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("Linked Connectors & MCP Slots", "当前 Bot 关联的连接器")}
            </span>
            {probes.length > 0 ? (
              <span className="font-mono text-[10px] text-muted-foreground">
                {readiness?.readyCount ?? 0}/{probes.length}
              </span>
            ) : null}
          </div>

          {probes.length > 0 ? (
            <div className="space-y-2.5">
              {probes.map((slot) => {
                const slotBinding = mergedBindings[slot.slotKey];
                const slotReadiness = readiness?.bySlotKey[slot.slotKey];
                const capCode = resolveSlotCapabilityCode(slot.slotKey);
                const configurableConnector = resolveConfigurableConnectorForSlot(
                  slot.slotKey,
                  connectors,
                );
                const showModelOverride =
                  Boolean(capCode) &&
                  slotBinding?.targetSource !== "mcp" &&
                  slotBinding?.mode !== "custom" &&
                  slotBinding?.mode !== "deferred_lazy";
                const isGap = slotReadiness ? !slotReadiness.ready : false;

                return (
                  <div
                    key={slot.slotKey}
                    data-bot-connector-panel-slot={slot.slotKey}
                    data-slot-ready={isGap ? "false" : "true"}
                    className={`space-y-2 rounded-lg border p-2 ${
                      isGap ? "border-amber-500/45 bg-amber-500/5" : "border-border/75 bg-card/60"
                    }`}
                  >
                    {/* Live readiness line */}
                    {slotReadiness ? (
                      <div className="flex items-start justify-between gap-2 px-1">
                        <div className="flex min-w-0 items-start gap-1.5 text-[11px]">
                          {isGap ? (
                            <AlertTriangleIcon className="mt-0.5 size-3 shrink-0 text-amber-600 dark:text-amber-400" />
                          ) : (
                            <CheckCircle2Icon className="mt-0.5 size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          )}
                          <span
                            className={
                              isGap ? "text-amber-900 dark:text-amber-200" : "text-muted-foreground"
                            }
                          >
                            {slotReadiness.reasonText}
                          </span>
                        </div>
                      </div>
                    ) : null}

                    <ConnectorSlotBindingCard
                      slot={slot}
                      binding={slotBinding}
                      locale={uiLocale}
                      isUnavailable={isGap}
                      onChange={(nextBinding) => handleUpdateSlotBinding(slot.slotKey, nextBinding)}
                      onOpenConnectors={openGlobalConnectors}
                    />

                    {/* Per-Bot Official Capability Model Override */}
                    {showModelOverride && capCode ? (
                      <BotCapabilityModelOverrideControls
                        capability={capCode}
                        override={overrides[capCode]}
                        slot={capConfig?.slots?.[capCode]}
                        catalogItem={capCatalog?.capabilities.find((c) => c.code === capCode)}
                        locale={uiLocale}
                        onChange={(nextOv) => handleOverrideChange(capCode, nextOv)}
                      />
                    ) : null}

                    {/* Quick inline actions: Configure credential / global default / remove */}
                    <div className="flex flex-wrap items-center justify-between gap-1.5 px-0.5 pt-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {configurableConnector ? (
                          <Button
                            type="button"
                            size="xs"
                            variant={isGap ? "default" : "outline"}
                            data-configure-connector-slot={slot.slotKey}
                            onClick={() => setCredentialConnector(configurableConnector)}
                          >
                            <KeyRoundIcon className="size-3" />
                            <span>
                              {isGap
                                ? t("Configure Now", "立即配置密钥 / 通道")
                                : t("Channel & Key", "通道与密钥")}
                            </span>
                          </Button>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        aria-label={t(`Remove ${slot.label} slot`, `移除 ${slot.label} 槽位绑定`)}
                        onClick={() => handleRemoveSlot(slot.slotKey)}
                        className="inline-flex cursor-pointer items-center gap-1 px-1 text-[10px] text-muted-foreground hover:text-destructive"
                      >
                        <Trash2Icon className="size-2.5" />
                        <span>{t("Remove", "移除")}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-border/80 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
              {t(
                "No explicit connector slots bound to this Bot yet. Add one below, or customize per-Bot official capability models directly.",
                "当前 Bot 尚未显式绑定特定连接器槽位。你可以在下方添加关联连接器，或直接调整本 Bot 专属的生图 / 语音 / 视频模型。",
              )}
            </div>
          )}

          {/* Add connector slot row */}
          {addablePresets.length > 0 ? (
            <div className="flex items-center gap-1.5 pt-1">
              <div className="min-w-0 flex-1">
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
                        : t("Add connector or MCP...", "添加关联连接器或 MCP...")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start">
                    <SelectItem value="__none__">
                      {t("Select a connector...", "请选择连接器...")}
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
                disabled={!addSlotKey || saving}
                onClick={handleAddSlot}
              >
                <PlusIcon className="size-3" />
                <span>{t("Add", "添加")}</span>
              </Button>
            </div>
          ) : null}
        </div>

        {/* Standalone Per-Bot Official Capability Model Overrides */}
        {standaloneOverrideCaps.length > 0 ? (
          <div
            data-bot-connectors-panel-overrides=""
            className="space-y-2 border-t border-border/70 pt-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-foreground">
                <SlidersHorizontalIcon className="size-3 text-primary" />
                <span>
                  {t("Bot Capability Model Overrides", "当前 Bot 专属模型（图片 / 语音 / 视频）")}
                </span>
              </div>
              {addableOverrideCaps.length > 0 ? (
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
                  className="rounded-md border border-border bg-background px-1.5 py-0.5 text-[10px] text-foreground"
                >
                  <option value="">{t("+ More...", "+ 更多能力...")}</option>
                  {addableOverrideCaps.map((cap) => (
                    <option key={cap} value={cap}>
                      {getBotConnectorSlotLabel(cap, uiLocale)}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>

            <div className="space-y-2">
              {standaloneOverrideCaps.map((capCode) => {
                const configurableConnector = resolveConfigurableConnectorForSlot(
                  capCode,
                  connectors,
                );
                return (
                  <div
                    key={capCode}
                    className="space-y-1.5 rounded-lg border border-border/75 bg-card p-2.5"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-xs font-medium text-foreground">
                        {getBotConnectorSlotLabel(capCode, uiLocale)}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        {configurableConnector ? (
                          <button
                            type="button"
                            onClick={() => setCredentialConnector(configurableConnector)}
                            className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 text-[10px] text-primary hover:bg-primary/10"
                          >
                            <KeyRoundIcon className="size-2.5" />
                            <span>{t("Config", "配置")}</span>
                          </button>
                        ) : null}
                        <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                          {capCode}
                        </code>
                      </div>
                    </div>
                    <BotCapabilityModelOverrideControls
                      capability={capCode}
                      override={overrides[capCode]}
                      slot={capConfig?.slots?.[capCode]}
                      catalogItem={capCatalog?.capabilities.find((c) => c.code === capCode)}
                      locale={uiLocale}
                      onChange={(nextOv) => handleOverrideChange(capCode, nextOv)}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      {/* Inline Credential / Global Default Model Dialog */}
      <McpConnectorCredentialDialog
        connector={credentialConnector}
        onClose={() => setCredentialConnector(null)}
        onSaved={(message) => {
          setCredentialConnector(null);
          bumpBotvisEventVersion();
          flashSaved(message);
          void loadReadiness();
          void onBotConnectorsChanged?.();
        }}
      />
    </div>
  );
}
