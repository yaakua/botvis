import { useEffect, useState } from "react";
import { AlertTriangleIcon, CheckCircle2Icon, KeyRoundIcon, LockIcon } from "lucide-react";
import type {
  BotvisByokAuthType,
  BotvisCapabilityCatalogItem,
  BotvisCapabilityChannelMode,
  BotvisCapabilityCode,
  BotvisCapabilitySlotConfig,
  FeishuConnectorConfig,
  McpConnectorItem,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  estimateCapabilityModelCredits,
  formatBillingUnitLabel,
  formatCapabilityModelOptionLabel,
  getCapabilityModelPricingNotice,
} from "./capabilityModelDisplay.logic.ts";
import { McpRepairButton } from "./McpRepairButton.tsx";
import { McpUpstreamServiceBadge } from "./McpUpstreamBrandIcon.tsx";

const DEFAULT_BYOK_AUTH_TYPES: ReadonlyArray<BotvisByokAuthType> = [
  "bearer",
  "header",
  "query",
  "none",
];

export interface McpConnectorCredentialDialogProps {
  readonly connector: McpConnectorItem | null;
  readonly onClose: () => void;
  readonly onSaved: (message: string) => void;
}

export function McpConnectorCredentialDialog({
  connector,
  onClose,
  onSaved,
}: McpConnectorCredentialDialogProps) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const locale = useBotvisLocale();

  const isFeishu = connector?.id === "official:feishu-sync";
  const capabilityCode: BotvisCapabilityCode | null = connector?.capabilityCode ?? null;
  const policy = connector?.customKeyPolicy ?? null;
  const allowCustomKey = policy ? policy.allowCustomKey : true;
  const policyProtocolLabel = policy
    ? locale === "zh"
      ? policy.protocolLabelZh
      : policy.protocolLabelEn
    : null;
  const policyReason = policy
    ? locale === "zh"
      ? policy.reasonZh || policy.reasonEn || null
      : policy.reasonEn || policy.reasonZh || null
    : null;
  const supportedAuthTypes: ReadonlyArray<BotvisByokAuthType> =
    policy?.supportedAuthTypes && policy.supportedAuthTypes.length > 0
      ? policy.supportedAuthTypes
      : DEFAULT_BYOK_AUTH_TYPES;

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Capability BYOK / Credential / Default Model state
  const [slotConfig, setSlotConfig] = useState<BotvisCapabilitySlotConfig | null>(null);
  const [catalogItem, setCatalogItem] = useState<BotvisCapabilityCatalogItem | null>(null);
  const [mode, setMode] = useState<BotvisCapabilityChannelMode>("gateway");
  const [gatewayModel, setGatewayModel] = useState("");
  const [gatewayResolution, setGatewayResolution] = useState("");
  const [gatewayDuration, setGatewayDuration] = useState("");
  const [byokBaseUrl, setByokBaseUrl] = useState("");
  const [byokModel, setByokModel] = useState("");
  const [byokEndpointPath, setByokEndpointPath] = useState("");
  const [byokAuthType, setByokAuthType] = useState<BotvisByokAuthType>("bearer");
  const [byokAuthHeaderName, setByokAuthHeaderName] = useState("");
  const [byokApiKeyInput, setByokApiKeyInput] = useState("");

  // Feishu credential state
  const [feishuCfg, setFeishuCfg] = useState<FeishuConnectorConfig | null>(null);
  const [feishuAppId, setFeishuAppId] = useState("");
  const [feishuAppSecret, setFeishuAppSecret] = useState("");
  const [feishuTargetType, setFeishuTargetType] = useState<"bitable" | "docx">("bitable");
  const [feishuAppToken, setFeishuAppToken] = useState("");
  const [feishuTableId, setFeishuTableId] = useState("");
  const [feishuDocToken, setFeishuDocToken] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads connector credential and capability config from the server when opening or switching connectors
  useEffect(() => {
    if (!connector) return;
    let active = true;

    const run = async () => {
      await Promise.resolve();
      if (!active) return;
      setLoading(true);
      setError(null);
      setByokApiKeyInput("");
      setFeishuAppSecret("");
      try {
        if (isFeishu) {
          const cfg = await api.getFeishuConnectorConfig?.();
          if (!active || !cfg) return;
          setFeishuCfg(cfg);
          setFeishuAppId(cfg.appId);
          setFeishuTargetType(cfg.targetType);
          setFeishuAppToken(cfg.appToken);
          setFeishuTableId(cfg.tableId);
          setFeishuDocToken(cfg.docToken);
        } else if (capabilityCode) {
          const [cfg, catRes] = await Promise.all([
            api.getCapabilitiesConfig(),
            api.getCapabilitiesCatalog({ refresh: false }).catch(() => null),
          ]);
          if (!active) return;
          const slot = cfg.slots[capabilityCode];
          setSlotConfig(slot);
          setCatalogItem(
            catRes?.catalog.capabilities.find((c) => c.code === capabilityCode) ?? null,
          );
          setMode(allowCustomKey ? slot.mode : "gateway");
          setGatewayModel(slot.gatewayModel ?? "");
          setGatewayResolution(slot.gatewayResolution ?? "");
          setGatewayDuration(
            slot.gatewayDuration !== null && slot.gatewayDuration !== undefined
              ? String(slot.gatewayDuration)
              : "",
          );
          setByokBaseUrl(slot.byok.baseUrl);
          setByokModel(slot.byok.model);
          setByokEndpointPath(slot.byok.endpointPath ?? "");
          setByokAuthType(
            supportedAuthTypes.includes(slot.byok.authType)
              ? slot.byok.authType
              : (supportedAuthTypes[0] ?? "bearer"),
          );
          setByokAuthHeaderName(slot.byok.authHeaderName ?? "");
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (active) setLoading(false);
      }
    };

    void run();
    return () => {
      active = false;
    };
  }, [allowCustomKey, api, capabilityCode, connector, isFeishu, supportedAuthTypes]);

  const title = connector
    ? locale === "zh"
      ? connector.titleZh || connector.titleEn || connector.name
      : connector.titleEn || connector.titleZh || connector.name
    : "";

  const handleSaveCapability = async (clearKey = false) => {
    if (!capabilityCode) return;
    const effectiveMode: BotvisCapabilityChannelMode = allowCustomKey ? mode : "gateway";
    setSaving(true);
    setError(null);
    try {
      const parsedDuration =
        gatewayDuration.trim() && Number.isFinite(Number(gatewayDuration.trim()))
          ? Number(gatewayDuration.trim())
          : null;
      await api.updateCapabilitySlotConfig({
        capability: capabilityCode,
        mode: effectiveMode,
        ...(effectiveMode === "gateway"
          ? {
              gatewayModel: gatewayModel.trim() || null,
              gatewayResolution: gatewayResolution.trim() || null,
              gatewayDuration: parsedDuration,
            }
          : {}),
        byok:
          effectiveMode === "byok"
            ? {
                baseUrl: byokBaseUrl.trim(),
                model: byokModel.trim(),
                endpointPath: byokEndpointPath.trim() || null,
                authType: byokAuthType,
                authHeaderName: byokAuthHeaderName.trim() || null,
                ...(byokApiKeyInput.trim() ? { apiKey: byokApiKeyInput.trim() } : {}),
                ...(clearKey ? { clearApiKey: true } : {}),
              }
            : undefined,
      });
      onSaved(
        effectiveMode === "byok"
          ? t(`Saved custom key config for "${title}".`, `已保存「${title}」的自定义密钥配置。`)
          : t(
              `Saved global default model settings for "${title}".`,
              `已保存「${title}」的全局默认模型与通道配置。`,
            ),
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveFeishu = async () => {
    if (!api.updateFeishuConnectorConfig) return;
    setSaving(true);
    setError(null);
    try {
      await api.updateFeishuConnectorConfig({
        authMode: "app_credentials",
        appId: feishuAppId.trim(),
        ...(feishuAppSecret.trim() ? { appSecret: feishuAppSecret.trim() } : {}),
        targetType: feishuTargetType,
        appToken: feishuAppToken.trim(),
        tableId: feishuTableId.trim(),
        docToken: feishuDocToken.trim(),
      });
      onSaved(t("Saved Feishu connector credentials.", "已保存飞书连接器凭据配置。"));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={connector !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        {connector ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                {allowCustomKey ? (
                  <KeyRoundIcon className="size-4 text-primary" />
                ) : (
                  <LockIcon className="size-4 text-muted-foreground" />
                )}
                <span>
                  {isFeishu
                    ? t(`Configure ${title}`, `配置 ${title}`)
                    : allowCustomKey
                      ? t(`Default Model & Key · ${title}`, `默认模型与密钥 · ${title}`)
                      : t(`Default Model · ${title}`, `默认模型 · ${title}`)}
                </span>
              </DialogTitle>
              <DialogDescription>
                {isFeishu
                  ? t(
                      "Credentials are encrypted in Botvis Secret Vault and never exposed to prompts.",
                      "飞书应用凭据加密存储在 Botvis 密钥库中，不会暴露给对话内容。",
                    )
                  : allowCustomKey
                    ? t(
                        "Configure the global default model, resolution/duration, or custom API key (BYOK) for this connector. Individual Bots can still override these in Bot Settings.",
                        "配置该官方连接器的全局默认模型、分辨率/时长或自定义 BYOK 密钥；单个 Bot 仍可在「Bot 设置」中绑定专属覆盖模型。",
                      )
                    : t(
                        "This MCP is backed by a managed exclusive upstream service. You can adjust its official default model here, while custom external API keys are disabled by policy.",
                        "该 MCP 依赖官方托管的专属上游服务，可在此调整默认模型；按 MCP 配置策略，暂不支持填写外部自定义密钥。",
                      )}
              </DialogDescription>
            </DialogHeader>

            <DialogPanel className="space-y-4">
              {/* Upstream third-party services & policy summary */}
              {(connector.upstreamServices?.length ?? 0) > 0 || policy ? (
                <div
                  data-connector-credential-policy=""
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/75 bg-muted/25 px-3 py-2"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(connector.upstreamServices ?? []).map((svc) => (
                      <McpUpstreamServiceBadge
                        key={`${svc.brand}:${svc.name}`}
                        service={svc}
                        locale={locale}
                        size="sm"
                      />
                    ))}
                    {policyProtocolLabel ? (
                      <Badge variant="outline" size="sm" className="text-[11px]">
                        {policyProtocolLabel}
                      </Badge>
                    ) : null}
                  </div>
                  {allowCustomKey ? (
                    <Badge variant="success" size="sm" className="gap-1">
                      <KeyRoundIcon className="size-3" />
                      <span>{t("Custom Key Allowed", "允许自定义密钥")}</span>
                    </Badge>
                  ) : (
                    <Badge variant="secondary" size="sm" className="gap-1">
                      <LockIcon className="size-3" />
                      <span>{t("Official Exclusive", "官方专属 · 不可自定义")}</span>
                    </Badge>
                  )}
                </div>
              ) : null}

              {error ? (
                <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive">
                  {error}
                  <McpRepairButton
                    issues={[{ serverName: connector.name, error }]}
                    disabled={saving}
                  />
                </div>
              ) : null}

              {loading ? (
                <div className="py-6 text-center text-xs text-muted-foreground">
                  {t("Loading configuration...", "正在读取当前配置...")}
                </div>
              ) : isFeishu ? (
                <div className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="grid gap-1">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        {t("Feishu App ID", "飞书 App ID")}
                      </label>
                      <Input
                        size="sm"
                        font="mono"
                        value={feishuAppId}
                        onChange={(e) => setFeishuAppId(e.target.value)}
                        placeholder="cli_a1b2c3d4e5f6..."
                      />
                    </div>
                    <div className="grid gap-1">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        {t("Feishu App Secret", "飞书 App Secret")}
                        {feishuCfg?.hasAppSecret ? (
                          <span className="ml-1.5 text-emerald-600 dark:text-emerald-400">
                            {t("Saved", "已保存")}
                          </span>
                        ) : null}
                      </label>
                      <Input
                        size="sm"
                        type="password"
                        font="mono"
                        value={feishuAppSecret}
                        onChange={(e) => setFeishuAppSecret(e.target.value)}
                        placeholder={
                          feishuCfg?.hasAppSecret
                            ? t("Leave blank to keep saved secret", "留空保持已保存密钥")
                            : t("Enter App Secret", "输入飞书 App Secret")
                        }
                      />
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="grid gap-1">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        {t("Sync Target", "同步目标")}
                      </label>
                      <Select
                        value={feishuTargetType}
                        onValueChange={(v) => {
                          if (v === "bitable" || v === "docx") setFeishuTargetType(v);
                        }}
                      >
                        <SelectTrigger size="sm">
                          <SelectValue>
                            {feishuTargetType === "bitable"
                              ? t("Bitable", "多维表格")
                              : t("Cloud Doc", "云文档")}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup align="start">
                          <SelectItem value="bitable">{t("Bitable", "多维表格")}</SelectItem>
                          <SelectItem value="docx">{t("Cloud Doc", "云文档")}</SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>
                    {feishuTargetType === "bitable" ? (
                      <>
                        <div className="grid gap-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            appToken
                          </label>
                          <Input
                            size="sm"
                            font="mono"
                            value={feishuAppToken}
                            onChange={(e) => setFeishuAppToken(e.target.value)}
                            placeholder="bascn..."
                          />
                        </div>
                        <div className="grid gap-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            tableId
                          </label>
                          <Input
                            size="sm"
                            font="mono"
                            value={feishuTableId}
                            onChange={(e) => setFeishuTableId(e.target.value)}
                            placeholder="tbl..."
                          />
                        </div>
                      </>
                    ) : (
                      <div className="grid gap-1 sm:col-span-2">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          docToken
                        </label>
                        <Input
                          size="sm"
                          font="mono"
                          value={feishuDocToken}
                          onChange={(e) => setFeishuDocToken(e.target.value)}
                          placeholder="doxcn..."
                        />
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-3.5">
                  <div className="inline-flex rounded-lg border border-border bg-muted/35 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setMode("gateway")}
                      className={`cursor-pointer rounded-md px-3 py-1.5 font-medium transition-colors ${
                        mode === "gateway"
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {t("Official Default", "官方默认凭证")}
                    </button>
                    {!allowCustomKey ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <button
                              type="button"
                              disabled
                              className="inline-flex cursor-not-allowed items-center gap-1 rounded-md px-3 py-1.5 font-medium text-muted-foreground/55 transition-colors"
                            >
                              <LockIcon className="size-3" />
                              <span>{t("Custom API Key (BYOK)", "自定义密钥 (BYOK)")}</span>
                            </button>
                          }
                        />
                        <TooltipPopup>
                          {policyReason ??
                            t(
                              "Custom API keys are not enabled for this MCP connector.",
                              "该 MCP 连接器策略未开放自定义密钥。",
                            )}
                        </TooltipPopup>
                      </Tooltip>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setMode("byok")}
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-3 py-1.5 font-medium transition-colors ${
                          mode === "byok"
                            ? "bg-background text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <span>{t("Custom API Key (BYOK)", "自定义密钥 (BYOK)")}</span>
                      </button>
                    )}
                  </div>

                  {!allowCustomKey && policyReason ? (
                    <div
                      data-connector-byok-locked-reason=""
                      className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/8 px-3 py-2 text-xs text-amber-800 dark:text-amber-300"
                    >
                      <LockIcon className="mt-0.5 size-3.5 shrink-0" />
                      <span>{policyReason}</span>
                    </div>
                  ) : null}

                  {mode === "gateway" ? (
                    (() => {
                      const models = catalogItem?.models ?? [];
                      const effectiveModelCode =
                        gatewayModel.trim() ||
                        catalogItem?.defaultModelCode ||
                        models.find((m) => m.isDefault)?.code ||
                        models[0]?.code ||
                        "";
                      const selectedModel =
                        models.find((m) => m.code === effectiveModelCode) ?? models[0] ?? null;
                      const parsedDur =
                        gatewayDuration.trim() && Number.isFinite(Number(gatewayDuration.trim()))
                          ? Number(gatewayDuration.trim())
                          : (selectedModel?.defaultDuration ?? null);
                      const estCredits = estimateCapabilityModelCredits(
                        selectedModel,
                        gatewayResolution.trim() || selectedModel?.defaultResolution || null,
                        parsedDur,
                      );
                      const unitSuffix = formatBillingUnitLabel(selectedModel?.billingUnit, locale);
                      const pricingNotice = getCapabilityModelPricingNotice(selectedModel);

                      return (
                        <div className="space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3">
                          <div className="grid gap-1">
                            <label className="text-[11px] font-medium text-muted-foreground">
                              {t("Global Default Model", "全局默认模型")}
                            </label>
                            {models.length > 0 ? (
                              <select
                                aria-label={t("Global default model", "全局默认模型")}
                                data-connector-dialog-model-select={capabilityCode ?? ""}
                                value={gatewayModel || "__default__"}
                                onChange={(e) => {
                                  const nextModel =
                                    e.target.value === "__default__" ? "" : e.target.value;
                                  setGatewayModel(nextModel);
                                  const nextMeta = models.find(
                                    (m) =>
                                      m.code === (nextModel || catalogItem?.defaultModelCode || ""),
                                  );
                                  if (
                                    gatewayResolution &&
                                    nextMeta &&
                                    nextMeta.supportedResolutions.length > 0 &&
                                    !nextMeta.supportedResolutions.includes(gatewayResolution)
                                  ) {
                                    setGatewayResolution("");
                                  }
                                  if (
                                    gatewayDuration &&
                                    nextMeta &&
                                    nextMeta.supportedDurations.length > 0 &&
                                    !nextMeta.supportedDurations.includes(Number(gatewayDuration))
                                  ) {
                                    setGatewayDuration("");
                                  }
                                }}
                                className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                              >
                                <option value="__default__">
                                  {t(
                                    `Gateway default (${catalogItem?.defaultModelCode ?? "auto"})`,
                                    `跟随网关默认（${catalogItem?.defaultModelCode ?? "自动"}）`,
                                  )}
                                </option>
                                {models.map((m) => (
                                  <option key={m.code} value={m.code}>
                                    {formatCapabilityModelOptionLabel(m, locale)}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <Input
                                size="sm"
                                value={gatewayModel}
                                onChange={(e) => setGatewayModel(e.target.value)}
                                placeholder={t(
                                  "Leave blank for gateway default",
                                  "留空跟随网关默认",
                                )}
                              />
                            )}
                          </div>

                          {selectedModel &&
                          (selectedModel.supportedResolutions.length > 0 ||
                            selectedModel.supportedDurations.length > 0) ? (
                            <div className="grid gap-3 sm:grid-cols-2">
                              {selectedModel.supportedResolutions.length > 0 ? (
                                <div className="grid gap-1">
                                  <label className="text-[11px] font-medium text-muted-foreground">
                                    {t("Default Resolution", "默认分辨率")}
                                  </label>
                                  <select
                                    value={gatewayResolution || "__default__"}
                                    onChange={(e) =>
                                      setGatewayResolution(
                                        e.target.value === "__default__" ? "" : e.target.value,
                                      )
                                    }
                                    className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                                  >
                                    <option value="__default__">
                                      {t(
                                        `Model default (${selectedModel.defaultResolution ?? "auto"})`,
                                        `跟随模型默认（${selectedModel.defaultResolution ?? "自动"}）`,
                                      )}
                                    </option>
                                    {selectedModel.supportedResolutions.map((res) => {
                                      const tierCr = estimateCapabilityModelCredits(
                                        selectedModel,
                                        res,
                                        parsedDur,
                                      );
                                      return (
                                        <option key={res} value={res}>
                                          {tierCr
                                            ? `${res} (${tierCr} ${t("credits", "积分")})`
                                            : res}
                                        </option>
                                      );
                                    })}
                                  </select>
                                </div>
                              ) : null}

                              {selectedModel.supportedDurations.length > 0 ? (
                                <div className="grid gap-1">
                                  <label className="text-[11px] font-medium text-muted-foreground">
                                    {t("Default Duration", "默认时长")}
                                  </label>
                                  <select
                                    value={gatewayDuration || "__default__"}
                                    onChange={(e) =>
                                      setGatewayDuration(
                                        e.target.value === "__default__" ? "" : e.target.value,
                                      )
                                    }
                                    className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                                  >
                                    <option value="__default__">
                                      {t(
                                        `Model default (${selectedModel.defaultDuration ?? "auto"}s)`,
                                        `跟随模型默认（${selectedModel.defaultDuration ?? "自动"}秒）`,
                                      )}
                                    </option>
                                    {selectedModel.supportedDurations.map((dur) => {
                                      const tierCr = estimateCapabilityModelCredits(
                                        selectedModel,
                                        gatewayResolution.trim() ||
                                          selectedModel.defaultResolution ||
                                          null,
                                        dur,
                                      );
                                      return (
                                        <option key={dur} value={String(dur)}>
                                          {tierCr
                                            ? `${dur}s (${tierCr} ${t("credits", "积分")})`
                                            : `${dur}s`}
                                        </option>
                                      );
                                    })}
                                  </select>
                                </div>
                              ) : null}
                            </div>
                          ) : null}

                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                            <span>
                              {t(
                                "Uses your signed-in Botvis account credits automatically.",
                                "使用已登录的 Botvis 官方账号自动鉴权与计费。",
                              )}
                            </span>
                            {estCredits ? (
                              <span className="font-mono font-semibold text-foreground">
                                {t(
                                  `~${estCredits} credits${unitSuffix}`,
                                  `约 ${estCredits} 积分${unitSuffix}`,
                                )}
                              </span>
                            ) : null}
                          </div>

                          {pricingNotice ? (
                            <div className="flex items-start gap-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
                              <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
                              <span>{pricingNotice}</span>
                            </div>
                          ) : null}
                        </div>
                      );
                    })()
                  ) : (
                    <div className="space-y-3">
                      {policyProtocolLabel || policyReason ? (
                        <div className="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-[11px] text-foreground/85">
                          <div className="font-medium text-foreground">
                            {t("Protocol Contract", "协议约定")}
                            {policyProtocolLabel ? ` · ${policyProtocolLabel}` : ""}
                            {policy?.defaultEndpointPath ? (
                              <code className="ml-1.5 rounded bg-background/80 px-1 py-0.5 font-mono text-[10px]">
                                {policy.defaultEndpointPath}
                              </code>
                            ) : null}
                          </div>
                          {policyReason ? (
                            <p className="mt-0.5 text-muted-foreground">{policyReason}</p>
                          ) : null}
                        </div>
                      ) : null}

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="grid gap-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            {t("Base URL", "自定义接口地址 (Base URL)")}
                          </label>
                          <Input
                            size="sm"
                            font="mono"
                            value={byokBaseUrl}
                            onChange={(e) => setByokBaseUrl(e.target.value)}
                            placeholder="https://api.example.com"
                          />
                        </div>
                        <div className="grid gap-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            {t("Model Name", "默认模型名称")}
                          </label>
                          <Input
                            size="sm"
                            font="mono"
                            value={byokModel}
                            onChange={(e) => setByokModel(e.target.value)}
                            placeholder="gpt-image-1 / flux-pro"
                          />
                        </div>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-3">
                        <div className="grid gap-1 sm:col-span-2">
                          <div className="flex items-center justify-between">
                            <label className="text-[11px] font-medium text-muted-foreground">
                              {t(
                                "API Key (stored encrypted in Vault)",
                                "API Key（加密存入密钥库）",
                              )}
                            </label>
                            {slotConfig?.byok.hasApiKey ? (
                              <Badge variant="success" size="sm" className="gap-1">
                                <CheckCircle2Icon className="size-3" />
                                <span>{t("Saved", "已保存")}</span>
                              </Badge>
                            ) : null}
                          </div>
                          <Input
                            size="sm"
                            type="password"
                            font="mono"
                            value={byokApiKeyInput}
                            onChange={(e) => setByokApiKeyInput(e.target.value)}
                            placeholder={
                              slotConfig?.byok.hasApiKey
                                ? t("Leave blank to keep existing key", "留空保持已保存的密钥")
                                : "sk-..."
                            }
                          />
                        </div>

                        <div className="grid gap-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            {t("Auth Mode", "鉴权方式")}
                          </label>
                          <Select
                            value={byokAuthType}
                            onValueChange={(val) => {
                              if (
                                val === "bearer" ||
                                val === "header" ||
                                val === "query" ||
                                val === "none"
                              ) {
                                setByokAuthType(val);
                              }
                            }}
                          >
                            <SelectTrigger size="sm">
                              <SelectValue>{byokAuthType}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup align="start">
                              {supportedAuthTypes.includes("bearer") ? (
                                <SelectItem value="bearer">Bearer Token</SelectItem>
                              ) : null}
                              {supportedAuthTypes.includes("header") ? (
                                <SelectItem value="header">Custom Header</SelectItem>
                              ) : null}
                              {supportedAuthTypes.includes("query") ? (
                                <SelectItem value="query">Query Param</SelectItem>
                              ) : null}
                              {supportedAuthTypes.includes("none") ? (
                                <SelectItem value="none">None</SelectItem>
                              ) : null}
                            </SelectPopup>
                          </Select>
                        </div>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="grid gap-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            {t("Endpoint Path (optional)", "接口路径（可选）")}
                          </label>
                          <Input
                            size="sm"
                            font="mono"
                            value={byokEndpointPath}
                            onChange={(e) => setByokEndpointPath(e.target.value)}
                            placeholder={policy?.defaultEndpointPath ?? "/v1/audio/speech"}
                          />
                        </div>
                        {byokAuthType === "header" || byokAuthType === "query" ? (
                          <div className="grid gap-1">
                            <label className="text-[11px] font-medium text-muted-foreground">
                              {byokAuthType === "header"
                                ? t("Header Name", "请求头名称")
                                : t("Query Param Name", "查询参数名")}
                            </label>
                            <Input
                              size="sm"
                              font="mono"
                              value={byokAuthHeaderName}
                              onChange={(e) => setByokAuthHeaderName(e.target.value)}
                              placeholder={byokAuthType === "header" ? "X-API-Key" : "api_key"}
                            />
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </DialogPanel>

            <DialogFooter>
              {!isFeishu && mode === "byok" && slotConfig?.byok.hasApiKey ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={saving || loading}
                  onClick={() => void handleSaveCapability(true)}
                >
                  {t("Clear Key", "清除密钥")}
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" onClick={onClose}>
                {t("Cancel", "取消")}
              </Button>
              <Button
                size="sm"
                disabled={saving || loading}
                onClick={() => void (isFeishu ? handleSaveFeishu() : handleSaveCapability(false))}
              >
                {saving ? t("Saving...", "保存中...") : t("Save", "保存")}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
