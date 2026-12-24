import { useCallback, useMemo, useState } from "react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CoinsIcon,
  ImageIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  SparklesIcon,
  StarIcon,
  UploadIcon,
  VideoIcon,
} from "lucide-react";
import type {
  BotAssetRecord,
  BotDeclarativeWorkbenchSchema,
  BotFormUploadedFileValue,
  BotvisCapabilityInvokeResponse,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  bumpBotvisEventVersion,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { AuthenticatedImage } from "./AuthenticatedMedia.tsx";
import { formatCapabilityModelSourceLabel } from "./capabilityModelDisplay.logic.ts";
import {
  buildInitialTabValues,
  buildWorkbenchExecutionPrompt,
  estimateWorkbenchTabCredits,
} from "./BotDeclarativeWorkbench.logic.ts";

export interface BotDeclarativeWorkbenchProps {
  readonly botId: string;
  readonly botName: string;
  readonly conversationId: string | null;
  readonly schema: BotDeclarativeWorkbenchSchema;
  readonly onSendToAi?: ((prompt: string, autoSend: boolean) => void) | undefined;
  readonly onOpenChatDrawer?: (() => void) | undefined;
}

export function BotDeclarativeWorkbench({
  botId,
  botName,
  conversationId,
  schema,
  onSendToAi,
  onOpenChatDrawer,
}: BotDeclarativeWorkbenchProps) {
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const api = useBotvisApi();

  const [activeTabId, setActiveTabId] = useState<string>(() => schema.tabs[0]?.id ?? "");
  const activeTab = useMemo(
    () => schema.tabs.find((tab) => tab.id === activeTabId) ?? schema.tabs[0] ?? null,
    [activeTabId, schema.tabs],
  );

  const [valuesByTab, setValuesByTab] = useState<Record<string, Record<string, unknown>>>(() => {
    const init: Record<string, Record<string, unknown>> = {};
    for (const tab of schema.tabs) {
      init[tab.id] = buildInitialTabValues(tab);
    }
    return init;
  });
  const [selectedStyleByTab, setSelectedStyleByTab] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const tab of schema.tabs) {
      if (tab.styleCards && tab.styleCards.length > 0) {
        init[tab.id] = tab.styleCards[0]!.id;
      }
    }
    return init;
  });

  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastInvokeResult, setLastInvokeResult] = useState<BotvisCapabilityInvokeResponse | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [assets, setAssets] = useState<BotAssetRecord[]>([]);
  const [loadingAssets, setLoadingAssets] = useState(false);

  const loadAssets = useCallback(async () => {
    if (schema.showAssetGallery === false) return;
    setLoadingAssets(true);
    try {
      const list = await api.listAssets({ botId, limit: 36 });
      setAssets(list);
    } catch {
      // Keep previous gallery snapshot.
    } finally {
      setLoadingAssets(false);
    }
  }, [api, botId, schema.showAssetGallery]);

  useBotvisRefreshEffect(loadAssets);

  if (!activeTab) return null;

  const currentValues = valuesByTab[activeTab.id] ?? buildInitialTabValues(activeTab);
  const selectedStyleId = selectedStyleByTab[activeTab.id] ?? activeTab.styleCards?.[0]?.id ?? null;
  const selectedStyle = activeTab.styleCards?.find((card) => card.id === selectedStyleId) ?? null;
  const estimatedCredits = estimateWorkbenchTabCredits(activeTab, currentValues);

  const updateField = (name: string, val: unknown) => {
    setValuesByTab((prev) => ({
      ...prev,
      [activeTab.id]: {
        ...(prev[activeTab.id] ?? buildInitialTabValues(activeTab)),
        [name]: val,
      },
    }));
  };

  const handleFileChange = async (fieldName: string, files: FileList | null) => {
    if (!files || files.length === 0) return;
    const uploaded: BotFormUploadedFileValue[] = [];
    for (const file of Array.from(files)) {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf.slice(0, 512 * 1024));
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      uploaded.push({
        name: file.name,
        size: file.size,
        mimeType: file.type || "application/octet-stream",
        dataBase64: btoa(binary),
      });
    }
    updateField(fieldName, uploaded);
  };

  const handleRunTab = async () => {
    setError(null);
    setNotice(null);
    for (const field of activeTab.fields) {
      if (field.required) {
        const val = currentValues[field.name];
        const empty =
          val === undefined ||
          val === null ||
          (typeof val === "string" && val.trim().length === 0) ||
          (Array.isArray(val) && val.length === 0);
        if (empty) {
          setError(t(`Please fill "${field.label}" first.`, `请先填写「${field.label}」`));
          return;
        }
      }
    }

    setSubmitting(true);
    setLastInvokeResult(null);
    try {
      const finalPrompt = buildWorkbenchExecutionPrompt(activeTab, currentValues, selectedStyle);
      if (activeTab.mcpTarget) {
        const systems = await api.listManagedSystems(botId);
        const targetSystem = systems.find((s) => s.slug === activeTab.mcpTarget?.appSlug);
        if (!targetSystem) {
          throw new Error(
            t(
              `Managed system "${activeTab.mcpTarget.appSlug}" not found`,
              `未找到关联系统「${activeTab.mcpTarget.appSlug}」`,
            ),
          );
        }
        await api.invokeManagedSystemTool(targetSystem.id, activeTab.mcpTarget.toolName, {
          ...currentValues,
          prompt: finalPrompt,
        });
        setNotice(
          t(
            `Executed ${activeTab.mcpTarget.appSlug}/${activeTab.mcpTarget.toolName}`,
            `已执行工具 ${activeTab.mcpTarget.appSlug}/${activeTab.mcpTarget.toolName}`,
          ),
        );
      } else if (activeTab.capabilityCode) {
        const model =
          typeof currentValues.model === "string" && currentValues.model.trim()
            ? currentValues.model.trim()
            : undefined;
        const resolution =
          typeof currentValues.resolution === "string" && currentValues.resolution.trim()
            ? currentValues.resolution.trim()
            : undefined;
        const duration =
          typeof currentValues.duration === "string" || typeof currentValues.duration === "number"
            ? Number(currentValues.duration)
            : undefined;
        const invoked = await api.invokeCapability({
          capability: activeTab.capabilityCode,
          model,
          resolution,
          ...(Number.isFinite(duration) ? { duration } : {}),
          params: {
            ...currentValues,
            prompt: finalPrompt,
            ...(selectedStyle ? { style: selectedStyle.label } : {}),
          },
          botId,
          conversationId,
          autoRegisterAsset: true,
        });
        setLastInvokeResult(invoked);
        const modelLabel = invoked.modelDisplayName || invoked.model;
        setNotice(
          t(
            `Generated via ${modelLabel} (${invoked.mode === "byok" ? "BYOK · 0 credits" : `${invoked.chargedCredits} credits`}) and archived to Data Hub below.`,
            `已通过「${modelLabel}」生成并自动归集至下方资产瀑布流（${invoked.mode === "byok" ? "自定义 BYOK · 0 积分" : `消耗 ${invoked.chargedCredits} 积分`}）。`,
          ),
        );
      } else if (onSendToAi) {
        onSendToAi(finalPrompt, true);
        setNotice(t("Dispatched task to AI chat.", "已将工作台参数发送至 AI 对话执行。"));
      }
      bumpBotvisEventVersion();
      await loadAssets();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const visibleAssets = useMemo(() => {
    const kinds = activeTab.assetFilterKinds;
    if (!kinds || kinds.length === 0) return assets;
    const set = new Set(kinds);
    return assets.filter((asset) => set.has(asset.kind));
  }, [activeTab.assetFilterKinds, assets]);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-gutter-both bg-background"
      data-botvis-declarative-workbench={botId}
    >
      <div className="border-b border-border/70 bg-card/40 px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <SparklesIcon className="size-4 text-primary" />
              <h2 className="truncate text-sm font-semibold text-foreground">{schema.title}</h2>
              <Badge variant="secondary" size="sm">
                Hybrid AI App
              </Badge>
            </div>
            {schema.subtitle ? (
              <p className="mt-1 text-xs text-muted-foreground">{schema.subtitle}</p>
            ) : null}
          </div>
          {onOpenChatDrawer ? (
            <Button type="button" size="xs" variant="outline" onClick={onOpenChatDrawer}>
              <MessageSquareIcon className="size-3.5" />
              {schema.chatDrawerTitle ?? t("Summon AI Chat", "呼出 AI 对话")}
            </Button>
          ) : null}
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5" role="tablist">
          {schema.tabs.map((tab) => {
            const active = tab.id === activeTab.id;
            return (
              <Button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                size="xs"
                variant={active ? "default" : "outline"}
                onClick={() => {
                  setActiveTabId(tab.id);
                  setError(null);
                  setNotice(null);
                  setLastInvokeResult(null);
                }}
              >
                {tab.label}
              </Button>
            );
          })}
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4 p-4">
        <div className="rounded-xl border border-border/70 bg-card/60 p-4 shadow-xs">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-foreground">{activeTab.label}</h3>
              {activeTab.description ? (
                <p className="text-[11px] text-muted-foreground">{activeTab.description}</p>
              ) : null}
            </div>
            <Badge
              variant="outline"
              size="sm"
              className="gap-1 border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
              data-botvis-workbench-credits=""
            >
              <CoinsIcon className="size-3" />
              {t(`Est. ~${estimatedCredits} credits`, `预估消耗约 ${estimatedCredits} 积分`)}
            </Badge>
          </div>

          {activeTab.styleCards && activeTab.styleCards.length > 0 ? (
            <div className="mb-4 space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">
                {t("Style Presets", "风格卡片预设")}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {activeTab.styleCards.map((card) => {
                  const picked = card.id === selectedStyle?.id;
                  return (
                    <button
                      key={card.id}
                      type="button"
                      onClick={() => {
                        setSelectedStyleByTab((prev) => ({ ...prev, [activeTab.id]: card.id }));
                        if (card.values) {
                          setValuesByTab((prev) => ({
                            ...prev,
                            [activeTab.id]: {
                              ...(prev[activeTab.id] ?? buildInitialTabValues(activeTab)),
                              ...card.values,
                            },
                          }));
                        }
                      }}
                      className={`rounded-lg border p-2.5 text-left transition ${
                        picked
                          ? "border-primary bg-primary/8 ring-1 ring-primary/30"
                          : "border-border/70 bg-background/70 hover:border-border"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                          <span
                            className="inline-block size-2.5 rounded-full"
                            style={{ backgroundColor: card.previewColor ?? "#6366f1" }}
                          />
                          {card.label}
                        </span>
                        {card.badge ? (
                          <Badge variant="secondary" size="sm">
                            {card.badge}
                          </Badge>
                        ) : null}
                      </div>
                      {card.description ? (
                        <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                          {card.description}
                        </p>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {activeTab.fields.map((field) => {
              const val = currentValues[field.name];
              const isWide = field.type === "textarea" || field.type === "file_upload";
              return (
                <div key={field.name} className={isWide ? "sm:col-span-2 space-y-1" : "space-y-1"}>
                  <label className="block text-[11px] font-medium text-foreground">
                    {field.label}
                    {field.required ? <span className="ml-0.5 text-destructive">*</span> : null}
                  </label>
                  {field.type === "textarea" ? (
                    <textarea
                      rows={3}
                      value={typeof val === "string" ? val : ""}
                      placeholder={field.placeholder}
                      onChange={(e) => updateField(field.name, e.target.value)}
                      className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                    />
                  ) : field.type === "select" ? (
                    <select
                      value={typeof val === "string" ? val : ""}
                      onChange={(e) => updateField(field.name, e.target.value)}
                      className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    >
                      {(field.options ?? []).map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  ) : field.type === "file_upload" ? (
                    <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-dashed border-border bg-muted/20 px-3 py-2 text-xs hover:bg-muted/40">
                      <span className="flex items-center gap-1.5 text-muted-foreground">
                        <UploadIcon className="size-3.5" />
                        {Array.isArray(val) && val.length > 0
                          ? (val as BotFormUploadedFileValue[]).map((f) => f.name).join(", ")
                          : (field.description ?? t("Upload reference image", "点击上传参考图"))}
                      </span>
                      <input
                        type="file"
                        accept={field.accept ?? "image/*"}
                        multiple={Boolean(field.multiple)}
                        className="hidden"
                        onChange={(e) => void handleFileChange(field.name, e.target.files)}
                      />
                    </label>
                  ) : (
                    <Input
                      type={field.type === "number" ? "number" : "text"}
                      value={val !== undefined && val !== null ? String(val) : ""}
                      placeholder={field.placeholder}
                      onChange={(e) => updateField(field.name, e.target.value)}
                      className="h-8 text-xs"
                    />
                  )}
                </div>
              );
            })}
          </div>

          {error ? (
            <div className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          ) : null}
          {notice ? (
            <div
              data-botvis-workbench-result-banner=""
              className="mt-3 space-y-1.5 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
            >
              <div className="flex items-center gap-1.5">
                <CheckCircle2Icon className="size-3.5 shrink-0" />
                <span>{notice}</span>
              </div>
              {lastInvokeResult ? (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
                  <Badge variant="outline" size="sm" className="font-mono">
                    {lastInvokeResult.modelDisplayName || lastInvokeResult.model}
                  </Badge>
                  {lastInvokeResult.modelSource ? (
                    <Badge variant="secondary" size="sm">
                      {formatCapabilityModelSourceLabel(lastInvokeResult.modelSource, locale)}
                    </Badge>
                  ) : null}
                  <Badge variant="outline" size="sm" className="gap-1 font-mono">
                    <CoinsIcon className="size-2.5" />
                    {lastInvokeResult.mode === "byok"
                      ? t("BYOK · 0 cr", "BYOK · 0 积分")
                      : t(
                          `${lastInvokeResult.chargedCredits} credits`,
                          `消耗 ${lastInvokeResult.chargedCredits} 积分`,
                        )}
                  </Badge>
                  {lastInvokeResult.remainingCredits !== null ? (
                    <span className="text-[10px] opacity-80">
                      {t(
                        `Balance: ${lastInvokeResult.remainingCredits} cr`,
                        `剩余 ${lastInvokeResult.remainingCredits} 积分`,
                      )}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {lastInvokeResult?.pricingNotice ? (
                <div
                  data-botvis-workbench-pricing-notice=""
                  className="flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-800 dark:text-amber-300"
                >
                  <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" />
                  <span>{lastInvokeResult.pricingNotice}</span>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                const prompt = buildWorkbenchExecutionPrompt(
                  activeTab,
                  currentValues,
                  selectedStyle,
                );
                onSendToAi?.(`[来自 ${botName} 工作台 · ${activeTab.label}] ${prompt}`, false);
                onOpenChatDrawer?.();
              }}
            >
              <MessageSquareIcon className="size-3.5" />
              {t("Refine in AI Chat", "带入 AI 对话继续精修")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={submitting}
              onClick={() => void handleRunTab()}
            >
              <SparklesIcon className="size-3.5" />
              {submitting
                ? t("Generating...", "生成中...")
                : (activeTab.submitLabel ?? t("Generate", "立即生成"))}
            </Button>
          </div>
        </div>

        {schema.showAssetGallery !== false ? (
          <div className="space-y-2.5" data-botvis-workbench-asset-waterfall="">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <ImageIcon className="size-3.5 text-primary" />
                <span>{t("Data Hub Waterfall", "数据中心产出瀑布流")}</span>
                <Badge variant="outline" size="sm">
                  {visibleAssets.length}
                </Badge>
              </div>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={loadingAssets}
                onClick={() => void loadAssets()}
              >
                <RefreshCwIcon className={`size-3 ${loadingAssets ? "animate-spin" : ""}`} />
                {t("Refresh", "刷新")}
              </Button>
            </div>

            {visibleAssets.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border/70 p-6 text-center text-xs text-muted-foreground">
                {t(
                  "Generated images and videos from this workbench automatically appear here.",
                  "当前工作台生成的商品主图、换姿大片与带货视频会自动沉淀在这里，支持标星与带入 AI 对话精修。",
                )}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {visibleAssets.map((asset) => {
                  const contentUrl = api.assetContentUrl(asset.id);
                  const metaModelDisplay =
                    typeof asset.metadata?.modelDisplayName === "string" &&
                    asset.metadata.modelDisplayName.trim()
                      ? asset.metadata.modelDisplayName.trim()
                      : asset.modelCode;
                  const metaCredits =
                    typeof asset.metadata?.chargedCredits === "number"
                      ? asset.metadata.chargedCredits
                      : null;
                  const metaPricingNotice =
                    typeof asset.metadata?.pricingNotice === "string" &&
                    asset.metadata.pricingNotice.trim()
                      ? asset.metadata.pricingNotice.trim()
                      : null;
                  return (
                    <div
                      key={asset.id}
                      className="group overflow-hidden rounded-xl border border-border/70 bg-card/70"
                    >
                      <div className="relative aspect-square bg-muted/40">
                        {asset.kind === "image" ? (
                          <AuthenticatedImage
                            src={contentUrl}
                            alt={asset.title}
                            className="size-full object-cover"
                            loading="lazy"
                            fallback={
                              <div className="flex size-full items-center justify-center text-muted-foreground">
                                <ImageIcon className="size-6 opacity-60" />
                              </div>
                            }
                          />
                        ) : asset.kind === "video" ? (
                          <div className="flex size-full flex-col items-center justify-center gap-1 text-muted-foreground">
                            <VideoIcon className="size-6" />
                            <span className="text-[11px]">{asset.title}</span>
                          </div>
                        ) : (
                          <div className="p-2 text-[11px] text-muted-foreground line-clamp-6">
                            {asset.previewText ?? asset.contentText ?? asset.title}
                          </div>
                        )}
                        {metaCredits !== null && metaCredits > 0 ? (
                          <span className="absolute right-1.5 bottom-1.5 rounded bg-background/85 px-1.5 py-0.5 font-mono text-[10px] font-medium text-foreground shadow-xs backdrop-blur-xs">
                            {metaCredits} {t("cr", "积分")}
                          </span>
                        ) : null}
                      </div>
                      <div className="space-y-0.5 px-2.5 py-1.5">
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate text-[11px] font-medium text-foreground">
                            {asset.title}
                          </span>
                          <div className="flex shrink-0 items-center gap-0.5">
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              title={t("Star asset", "标星定稿")}
                              onClick={() => {
                                const nextStatus = asset.status === "starred" ? "draft" : "starred";
                                void api
                                  .updateAsset(asset.id, { status: nextStatus })
                                  .then(() => loadAssets());
                              }}
                            >
                              <StarIcon
                                className={`size-3 ${asset.status === "starred" ? "fill-amber-400 text-amber-500" : ""}`}
                              />
                            </Button>
                            {onSendToAi ? (
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                title={t("Send to AI chat", "发给 AI 对话精修")}
                                onClick={() => {
                                  onSendToAi(
                                    `请基于资产「${asset.title}」(Asset #${asset.id}) 继续局部精修或延伸生成。`,
                                    false,
                                  );
                                  onOpenChatDrawer?.();
                                }}
                              >
                                <MessageSquareIcon className="size-3" />
                              </Button>
                            ) : null}
                          </div>
                        </div>
                        {metaModelDisplay || metaPricingNotice ? (
                          <div className="flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
                            {metaModelDisplay ? (
                              <span className="truncate">{metaModelDisplay}</span>
                            ) : null}
                            {metaPricingNotice ? (
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1 text-amber-700 dark:text-amber-300">
                                      <AlertTriangleIcon className="size-2.5" />
                                      {t("Official Fallback", "官方兜底")}
                                    </span>
                                  }
                                />
                                <TooltipPopup>{metaPricingNotice}</TooltipPopup>
                              </Tooltip>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
