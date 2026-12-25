import { useMemo, useState } from "react";
import {
  Clock3Icon,
  FileTextIcon,
  ImageIcon,
  MicIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  VideoIcon,
} from "lucide-react";
import type { BotvisCapabilityCatalog, BotvisModelPricingTable } from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { formatCatalogSyncedAt } from "./CreditTopupPanel.logic.ts";
import {
  buildCreditPricingGuide,
  CREDIT_PRICING_CATEGORIES,
  formatContextTierLabel,
  formatCreditsValue,
  formatMultiplierValue,
  type CreditPricingCategory,
  type PeakPricingBadge,
  type TextModelPricingRow,
} from "./CreditPricingGuideCard.logic.ts";

export interface CreditPricingGuideCardProps {
  readonly catalog: BotvisCapabilityCatalog | null;
  readonly modelPricing?: BotvisModelPricingTable | null | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly refreshing?: boolean | undefined;
}

function speedTierClassName(speed: number | null | undefined): string {
  if (speed === null || speed === undefined || !Number.isFinite(speed)) {
    return "border-border/70 bg-muted/60 text-muted-foreground";
  }
  if (speed <= 0.5) {
    return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400";
  }
  if (speed <= 1.0) {
    return "border-border/70 bg-muted/70 text-muted-foreground";
  }
  if (speed <= 2.0) {
    return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400";
  }
  return "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-400";
}

function peakBadgeClassName(kind: PeakPricingBadge["kind"]): string {
  switch (kind) {
    case "peak":
      return "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-400";
    case "offpeak":
      return "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400";
    default:
      return "border-border/70 bg-muted/60 text-muted-foreground";
  }
}

function CategoryIcon({ category }: { readonly category: CreditPricingCategory }) {
  switch (category) {
    case "text":
      return <FileTextIcon className="size-3.5 text-sky-500" />;
    case "image":
      return <ImageIcon className="size-3.5 text-violet-500" />;
    case "video":
      return <VideoIcon className="size-3.5 text-amber-500" />;
    case "audio":
      return <MicIcon className="size-3.5 text-emerald-500" />;
  }
}

function CachePricingCell({
  read,
  write,
  write1h,
  write12h,
  t,
}: {
  readonly read: number | null | undefined;
  readonly write: number | null | undefined;
  readonly write1h?: number | null | undefined;
  readonly write12h?: number | null | undefined;
  readonly t: ReturnType<typeof useBotvisText>;
}) {
  const hasAny =
    read !== null && read !== undefined
      ? true
      : write !== null && write !== undefined
        ? true
        : (write1h !== null && write1h !== undefined) ||
          (write12h !== null && write12h !== undefined);

  if (!hasAny) {
    return <span className="text-muted-foreground">-</span>;
  }

  return (
    <div className="space-y-0.5 font-mono text-[11px] leading-4 tabular-nums">
      {read !== null && read !== undefined ? (
        <div className="whitespace-nowrap">
          <span className="mr-1 font-sans text-muted-foreground">{t("Read", "读")}</span>
          <span className="font-medium text-foreground">{formatCreditsValue(read)}</span>
        </div>
      ) : null}
      {write !== null && write !== undefined ? (
        <div className="whitespace-nowrap">
          <span className="mr-1 font-sans text-muted-foreground">{t("Write", "写")}</span>
          <span className="font-medium text-foreground">{formatCreditsValue(write)}</span>
          {write1h !== null && write1h !== undefined ? (
            <span className="ml-1 text-[10px] text-muted-foreground">
              (1h {formatCreditsValue(write1h)})
            </span>
          ) : null}
          {write12h !== null && write12h !== undefined ? (
            <span className="ml-1 text-[10px] text-muted-foreground">
              (12h {formatCreditsValue(write12h)})
            </span>
          ) : null}
        </div>
      ) : write1h !== null && write1h !== undefined ? (
        <div className="whitespace-nowrap">
          <span className="mr-1 font-sans text-muted-foreground">{t("Write 1h", "写 1h")}</span>
          <span className="font-medium text-foreground">{formatCreditsValue(write1h)}</span>
        </div>
      ) : write12h !== null && write12h !== undefined ? (
        <div className="whitespace-nowrap">
          <span className="mr-1 font-sans text-muted-foreground">{t("Write 12h", "写 12h")}</span>
          <span className="font-medium text-foreground">{formatCreditsValue(write12h)}</span>
        </div>
      ) : null}
    </div>
  );
}

function PeakPricingCell({
  row,
  t,
}: {
  readonly row: TextModelPricingRow;
  readonly t: ReturnType<typeof useBotvisText>;
}) {
  if (row.peakBadges.length === 0) {
    return (
      <span className="inline-flex items-center rounded border border-border/60 bg-muted/35 px-1.5 py-0.5 text-[11px] text-muted-foreground">
        {t("Flat 1×", "全天 1×")}
      </span>
    );
  }

  return (
    <div className="flex flex-col items-start gap-1">
      {row.peakBadges.map((badge) => {
        const tooltipParts = [
          `${t(badge.labelEn, badge.labelZh)} ${badge.windowText} (${formatMultiplierValue(badge.multiplier)})`,
          badge.weekdaysOnly ? t("Weekdays only", "仅工作日生效") : null,
          badge.timezone ? `${t("Timezone", "时区")}: ${badge.timezone}` : null,
          row.inputCreditsPer1M !== null && row.outputCreditsPer1M !== null
            ? t(
                `Est. Input ${formatCreditsValue(row.inputCreditsPer1M * badge.multiplier)} / Output ${formatCreditsValue(row.outputCreditsPer1M * badge.multiplier)} pts/1M`,
                `时段折算：输入 ${formatCreditsValue(row.inputCreditsPer1M * badge.multiplier)} / 输出 ${formatCreditsValue(row.outputCreditsPer1M * badge.multiplier)} 积分/1M`,
              )
            : null,
        ].filter(Boolean);

        return (
          <Tooltip key={badge.id}>
            <TooltipTrigger
              render={
                <span
                  className={`inline-flex cursor-default items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium ${peakBadgeClassName(badge.kind)}`}
                />
              }
            >
              <span>{t(badge.labelEn, badge.labelZh)}</span>
              {badge.weekdaysOnly ? (
                <span className="text-[10px] opacity-80">{t("Wkday", "工作日")}</span>
              ) : null}
              <span className="font-mono text-[10px] tabular-nums">{badge.windowText}</span>
              <span className="font-mono font-semibold tabular-nums">
                {formatMultiplierValue(badge.multiplier)}
              </span>
            </TooltipTrigger>
            <TooltipPopup side="top" className="max-w-72 whitespace-normal">
              {tooltipParts.join(" · ")}
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </div>
  );
}

export function CreditPricingGuideCard({
  catalog,
  modelPricing,
  onRefresh,
  refreshing = false,
}: CreditPricingGuideCardProps) {
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const [activeTab, setActiveTab] = useState<CreditPricingCategory>("text");

  const guide = useMemo(
    () => buildCreditPricingGuide(catalog, modelPricing),
    [catalog, modelPricing],
  );
  const syncedAt = formatCatalogSyncedAt(modelPricing?.generatedAt ?? catalog?.fetchedAt, locale);
  const syncError = modelPricing?.error ?? catalog?.error ?? null;
  const activeMediaRows = activeTab === "text" ? [] : guide.mediaRowsByCategory[activeTab];

  return (
    <section
      data-testid="credit-pricing-guide"
      className="rounded-xl border border-border bg-card p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <ReceiptTextIcon className="size-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">
                {t("Credit Usage & Pricing Table", "积分消耗说明")}
              </h2>
              <Badge variant={guide.hasLiveCatalog ? "success" : "secondary"} size="sm">
                {guide.hasLiveCatalog
                  ? t("Synced with Gateway", "已同步网关价格表")
                  : t("Standard Reference Rates", "内置参考标准")}
              </Badge>
              {onRefresh ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-testid="refresh-pricing-guide-btn"
                  disabled={refreshing}
                  onClick={onRefresh}
                >
                  <RefreshCwIcon className={`size-3 ${refreshing ? "animate-spin" : ""}`} />
                  <span>{t("Refresh", "刷新")}</span>
                </Button>
              ) : null}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t(
                `1 CNY = ${guide.baseCreditsPerCny} credits. Rates are synced from the official gateway and cached locally by capability type.`,
                `参考换算：1 元 = ${guide.baseCreditsPerCny} 积分。按类型查看官方网关实时价格表（本地缓存，可随时点击刷新）。`,
              )}
            </p>
            {syncedAt ? (
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {t(`Last synced ${syncedAt}`, `上次同步：${syncedAt}`)}
              </p>
            ) : null}
            {syncError ? (
              <p className="mt-0.5 text-[11px] text-destructive-foreground">
                {t(`Sync failed: ${syncError}`, `同步失败：${syncError}`)}
              </p>
            ) : null}
          </div>
        </div>

        {/* Category Filter Tabs (no "All" tab) */}
        <div
          role="tablist"
          aria-label={t("Filter by capability type", "按类型切换价格表")}
          className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/40 p-1"
        >
          {CREDIT_PRICING_CATEGORIES.map((cat) => (
            <button
              key={cat.key}
              type="button"
              role="tab"
              data-testid={`pricing-tab-${cat.key}`}
              aria-selected={activeTab === cat.key}
              onClick={() => setActiveTab(cat.key)}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                activeTab === cat.key
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <CategoryIcon category={cat.key} />
              <span>{t(cat.labelEn, cat.labelZh)}</span>
              <span className="font-mono text-[10px] opacity-70">
                ({guide.countsByCategory[cat.key]})
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Text / LLM Gateway Model Pricing Table */}
      {activeTab === "text" ? (
        <div
          data-testid="model-credit-pricing-table"
          className="mt-4 overflow-hidden rounded-lg border border-border/80 bg-background/80"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-foreground">
                {t("LLM Model Credit Pricing Table", "对话模型积分价格表")}
              </span>
              <Badge variant="outline" size="sm">
                {t("Unit: pts / 1M tokens", "单位：积分 / 1M Tokens")}
              </Badge>
              {modelPricing?.baselineModelCode ? (
                <Badge variant="secondary" size="sm">
                  {t(
                    `Baseline: ${modelPricing.baselineModelCode} (1×)`,
                    `基准模型：${modelPricing.baselineModelCode} (1×)`,
                  )}
                </Badge>
              ) : null}
            </div>
            <span className="text-[11px] text-muted-foreground">
              {guide.textSource === "model_pricing" && modelPricing
                ? t(
                    `Blended ${Math.round(modelPricing.inputWeight * 100)}% input / ${Math.round(modelPricing.outputWeight * 100)}% output`,
                    `综合口径：输入 ${Math.round(modelPricing.inputWeight * 100)}% / 输出 ${Math.round(modelPricing.outputWeight * 100)}%`,
                  )
                : guide.textSource === "capability_catalog"
                  ? t("Source: Gateway capability catalog", "来源：网关能力价格目录")
                  : t("Reference rates", "内置参考价")}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead className="border-b border-border/50 bg-muted/15 text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-3.5 py-2 font-medium">{t("Model", "模型")}</th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t("Input (pts/1M)", "输入 (积分/1M)")}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t("Output (pts/1M)", "输出 (积分/1M)")}
                  </th>
                  <th className="px-3 py-2 font-medium">{t("Cache (pts/1M)", "缓存 (积分/1M)")}</th>
                  <th className="px-3 py-2 font-medium">
                    {t("Peak / Time Rate", "早晚高峰 / 分时倍率")}
                  </th>
                  {guide.hasConsumptionSpeed ? (
                    <th className="px-3.5 py-2 text-center font-medium">
                      {t("Burn Speed", "消耗速度")}
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {guide.textModels.map((item) => {
                  const hasTiers = item.longContextTiers.length > 1;
                  return (
                    <tr key={item.id} className="hover:bg-muted/20">
                      <td className="px-3.5 py-2.5 align-middle">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-foreground">{item.displayName}</span>
                          {item.isDefault ? (
                            <Badge variant="secondary" size="sm">
                              {t("Default", "默认")}
                            </Badge>
                          ) : null}
                          {item.isBaseline ? (
                            <Badge variant="secondary" size="sm">
                              {t("1× Baseline", "1× 基准")}
                            </Badge>
                          ) : null}
                          {item.longContextBasis === "marginal" ? (
                            <Badge variant="outline" size="sm">
                              {t("Marginal", "分段计费")}
                            </Badge>
                          ) : null}
                        </div>
                        {item.displayName !== item.modelCode ? (
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            <span className="font-mono">{item.modelCode}</span>
                          </div>
                        ) : null}
                      </td>

                      {/* Input */}
                      <td className="px-3 py-2.5 text-right align-middle font-mono tabular-nums text-foreground">
                        {item.billingMode === "per_call" ? (
                          <span className="text-muted-foreground">-</span>
                        ) : hasTiers ? (
                          <div className="space-y-0.5 text-[11px] leading-4">
                            {item.longContextTiers.map((tier) => (
                              <div
                                key={`${item.id}:in:${formatContextTierLabel(tier)}:${tier.minTokens ?? 0}:${tier.maxTokens ?? "inf"}`}
                                className="whitespace-nowrap"
                              >
                                <span className="mr-1.5 font-sans text-[10px] text-muted-foreground">
                                  {formatContextTierLabel(tier)}
                                </span>
                                <span className="font-medium">
                                  {formatCreditsValue(tier.inputCreditsPer1M)}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="font-medium">
                            {formatCreditsValue(item.inputCreditsPer1M)}
                          </span>
                        )}
                      </td>

                      {/* Output */}
                      <td className="px-3 py-2.5 text-right align-middle font-mono tabular-nums text-foreground">
                        {item.billingMode === "per_call" ? (
                          <span className="font-medium">
                            {formatCreditsValue(item.perCallCredits)} {t("pts/call", "积分/次")}
                          </span>
                        ) : hasTiers ? (
                          <div className="space-y-0.5 text-[11px] leading-4">
                            {item.longContextTiers.map((tier) => (
                              <div
                                key={`${item.id}:out:${formatContextTierLabel(tier)}:${tier.minTokens ?? 0}:${tier.maxTokens ?? "inf"}`}
                                className="whitespace-nowrap"
                              >
                                <span className="font-medium">
                                  {formatCreditsValue(tier.outputCreditsPer1M)}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="font-medium">
                            {formatCreditsValue(item.outputCreditsPer1M)}
                          </span>
                        )}
                      </td>

                      {/* Cache (Read / Write) */}
                      <td className="px-3 py-2.5 align-middle">
                        {item.billingMode === "per_call" ? (
                          <span className="text-muted-foreground">-</span>
                        ) : hasTiers ? (
                          <div className="space-y-1">
                            {item.longContextTiers.map((tier) => (
                              <CachePricingCell
                                key={`${item.id}:cache:${formatContextTierLabel(tier)}:${tier.minTokens ?? 0}:${tier.maxTokens ?? "inf"}`}
                                read={tier.cacheReadCreditsPer1M}
                                write={tier.cacheWriteCreditsPer1M}
                                write1h={tier.cacheWrite1hCreditsPer1M}
                                write12h={tier.cacheWrite12hCreditsPer1M}
                                t={t}
                              />
                            ))}
                          </div>
                        ) : (
                          <CachePricingCell
                            read={item.cacheReadCreditsPer1M}
                            write={item.cacheWriteCreditsPer1M}
                            write1h={item.cacheWrite1hCreditsPer1M}
                            write12h={item.cacheWrite12hCreditsPer1M}
                            t={t}
                          />
                        )}
                      </td>

                      {/* Peak / Off-Peak Time Pricing */}
                      <td className="px-3 py-2.5 align-middle">
                        <PeakPricingCell row={item} t={t} />
                      </td>

                      {/* Optional Burn Speed */}
                      {guide.hasConsumptionSpeed ? (
                        <td className="px-3.5 py-2.5 text-center align-middle">
                          <span
                            className={`inline-flex min-w-12 items-center justify-center rounded border px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${speedTierClassName(item.consumptionSpeed)}`}
                          >
                            {item.rateDescription ||
                              (item.consumptionSpeed !== null
                                ? formatMultiplierValue(item.consumptionSpeed)
                                : "-")}
                          </span>
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {guide.hasPeakPricing ? (
            <div className="flex items-center gap-1.5 border-t border-border/50 bg-muted/20 px-3.5 py-2 text-[11px] text-muted-foreground">
              <Clock3Icon className="size-3.5 shrink-0 text-amber-500" />
              <span>
                {t(
                  "Peak and off-peak multipliers follow the gateway server timezone and apply to input, output, and cache credits during each time window.",
                  "早晚高峰及分时倍率按网关服务器时区生效，时段内请求将按对应倍率折算输入、输出与缓存积分。",
                )}
              </span>
            </div>
          ) : null}
        </div>
      ) : (
        /* Image / Video / Audio Pricing Table */
        <div
          data-testid={`media-pricing-table-${activeTab}`}
          className="mt-4 overflow-hidden rounded-lg border border-border/80 bg-background/80"
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-left text-xs">
              <thead className="border-b border-border/50 bg-muted/15 text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-3.5 py-2 font-medium">
                    {t("Capability / Model", "能力 / 模型")}
                  </th>
                  <th className="px-3 py-2 font-medium">{t("Billing Unit", "计费方式")}</th>
                  <th className="px-3 py-2 font-medium">
                    {t("Specs & Credits", "规格与积分明细")}
                  </th>
                  <th className="px-3.5 py-2 text-right font-medium">
                    {t("Reference Price", "参考价格")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {activeMediaRows.map((row) => (
                  <tr
                    key={row.id}
                    data-pricing-category={row.category}
                    className="hover:bg-muted/20"
                  >
                    <td className="px-3.5 py-2.5 align-middle">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-foreground">{row.modelName}</span>
                        {row.isDefault ? (
                          <Badge variant="secondary" size="sm">
                            {t("Default", "默认")}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {t(row.capabilityLabelEn, row.capabilityLabelZh)}
                        {row.modelCode && row.modelCode !== row.modelName ? (
                          <span className="ml-1.5 font-mono opacity-80">{row.modelCode}</span>
                        ) : null}
                      </div>
                    </td>

                    <td className="px-3 py-2.5 align-middle">
                      <Badge variant="outline" size="sm">
                        {t(row.billingUnitLabelEn, row.billingUnitLabelZh)}
                      </Badge>
                    </td>

                    <td className="px-3 py-2.5 align-middle">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {row.specChips.map((chip) => (
                          <span
                            key={`${row.id}:${chip.labelZh}`}
                            className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-muted/35 px-2 py-0.5 text-[11px] text-muted-foreground"
                          >
                            <span>{t(chip.labelEn, chip.labelZh)}</span>
                            <span className="font-mono font-semibold tabular-nums text-foreground">
                              {chip.credits.toLocaleString()} {t("pts", "积分")}
                            </span>
                          </span>
                        ))}
                      </div>
                    </td>

                    <td className="px-3.5 py-2.5 text-right align-middle font-mono font-semibold whitespace-nowrap tabular-nums text-foreground">
                      {t(row.priceHeadlineEn, row.priceHeadlineZh)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Transparent billing guarantee footer */}
      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/25 px-3 py-2 text-[11px] text-muted-foreground">
        <div className="flex items-center gap-1.5">
          <ShieldCheckIcon className="size-3.5 shrink-0 text-emerald-500" />
          <span>
            {t(
              "Failed tasks are refunded automatically. Actual deduction follows real-time gateway pricing.",
              "任务失败自动全额退还积分；实际扣费以网关实时计费标准为准。",
            )}
          </span>
        </div>
      </div>
    </section>
  );
}
