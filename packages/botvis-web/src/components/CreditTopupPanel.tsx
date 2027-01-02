import { useCallback, useEffect, useReducer, useState } from "react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClockIcon,
  CoinsIcon,
  ExternalLinkIcon,
  Loader2Icon,
  RefreshCwIcon,
  RotateCcwIcon,
  SparklesIcon,
} from "lucide-react";
import type {
  BotvisAccountState,
  BotvisBillingCatalog,
  BotvisBillingPackage,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import {
  bumpBotvisEventVersion,
  openBotvisWelcomeOnboarding,
  useBotvisApi,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { closeReservedPopup, openExternalUrl, reserveBrowserPopup } from "../openExternalUrl.ts";
import {
  computeDaysUntilExpiry,
  defaultBillingCurrencyForLocale,
  formatAmountMinor,
  formatCatalogSyncedAt,
  formatLotSourceLabel,
  formatPackagePrice,
  isExpiringSoon,
  reduceCheckoutFlowState,
  sortCreditLotsFefo,
  type BillingCurrency,
} from "./CreditTopupPanel.logic.ts";

export interface CreditTopupPanelProps {
  readonly account: BotvisAccountState | null;
  readonly onAccountUpdated: (next: BotvisAccountState) => void;
  readonly compact?: boolean | undefined;
  /** Set false on the Account page where the top account card already renders balance stats. */
  readonly showWalletSummary?: boolean | undefined;
  /** Increment to force a fresh remote billing catalog sync (0 / undefined uses cached data). */
  readonly refreshTrigger?: number | undefined;
  /** Optional callback triggered from the paid banner to immediately retry an interrupted chat turn. */
  readonly onRetryAfterTopup?: (() => void) | undefined;
}

export function CreditTopupPanel({
  account,
  onAccountUpdated,
  compact = false,
  showWalletSummary = true,
  refreshTrigger = 0,
  onRetryAfterTopup,
}: CreditTopupPanelProps) {
  const api = useBotvisApi();
  const locale = useBotvisLocale();
  const t = useBotvisText();

  const [catalog, setCatalog] = useState<BotvisBillingCatalog | null>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [refreshingCatalog, setRefreshingCatalog] = useState(false);
  const [settledRefreshTrigger, setSettledRefreshTrigger] = useState(0);
  const [currency, setCurrency] = useState<BillingCurrency>(() =>
    defaultBillingCurrencyForLocale(locale),
  );
  const [flow, dispatchFlow] = useReducer(reduceCheckoutFlowState, { phase: "idle" });
  const [checkingNow, setCheckingNow] = useState(false);

  const isRefreshingCatalog =
    refreshingCatalog || (refreshTrigger > 0 && settledRefreshTrigger < refreshTrigger);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the cached billing catalog on mount and force-refreshes when refreshTrigger increments
  useEffect(() => {
    let cancelled = false;
    const forceRefresh = refreshTrigger > 0;
    void api
      .getBillingCatalog(forceRefresh ? { refresh: true } : undefined)
      .then((data) => {
        if (!cancelled) setCatalog(data);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setLoadingCatalog(false);
          if (forceRefresh) {
            setSettledRefreshTrigger(refreshTrigger);
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, refreshTrigger]);

  const handleRefreshCatalog = async () => {
    setRefreshingCatalog(true);
    try {
      setCatalog(await api.getBillingCatalog({ refresh: true }));
    } catch {
      // Keep showing the cached catalog when the official gateway is unreachable.
    } finally {
      setRefreshingCatalog(false);
    }
  };

  const pollOrderOnce = useCallback(
    async (orderId: string) => {
      try {
        const res = await api.getBillingOrderStatus(orderId);
        dispatchFlow({ type: "poll_tick", orderStatus: res.order });
        if (res.order.status === "paid") {
          onAccountUpdated(res.account);
          bumpBotvisEventVersion();
        }
      } catch {
        // Keep polling on transient network blips until paid/expired.
      }
    },
    [api, onAccountUpdated],
  );

  const awaitingOrderId = flow.phase === "awaiting_payment" ? flow.order.orderId : null;

  // Automatic 2s order status polling while awaiting payment
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls /billing/orders/:orderId while an in-app checkout order is awaiting payment
  useEffect(() => {
    if (!awaitingOrderId) return;
    const timer = window.setInterval(() => {
      void pollOrderOnce(awaitingOrderId);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [awaitingOrderId, pollOrderOnce]);

  const handleBuyPackage = async (pkg: BotvisBillingPackage) => {
    if (!account?.connected) {
      openBotvisWelcomeOnboarding();
      return;
    }
    dispatchFlow({ type: "start_create", productCode: pkg.productCode });
    const pendingWindow = reserveBrowserPopup();
    try {
      const order = await api.createBillingCheckout({
        productCode: pkg.productCode,
        currency,
        locale: locale === "zh" ? "zh-CN" : "en-US",
      });
      dispatchFlow({ type: "checkout_created", productCode: pkg.productCode, order });
      await openExternalUrl(order.checkoutUrl, { pendingWindow });
    } catch (err) {
      closeReservedPopup(pendingWindow);
      dispatchFlow({
        type: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleManualCheckOrder = async () => {
    if (flow.phase !== "awaiting_payment") return;
    setCheckingNow(true);
    try {
      await pollOrderOnce(flow.order.orderId);
    } finally {
      setCheckingNow(false);
    }
  };

  const wallet = account?.wallet ?? null;
  const sortedLots = sortCreditLotsFefo(wallet?.lots);
  const nextExpiring = wallet?.nextExpiring ?? null;
  const nextExpiringDays = nextExpiring ? computeDaysUntilExpiry(nextExpiring.expiresAt) : null;
  const urgentExpiry = nextExpiring ? isExpiringSoon(nextExpiring.expiresAt) : false;

  const formatExpiryDate = (iso: string) => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return iso;
    return new Date(ms).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  };
  const syncedAt = formatCatalogSyncedAt(catalog?.fetchedAt, locale);

  return (
    <div className="space-y-5" data-testid="botvis-credit-topup-panel">
      {/* Optional compact balance header (shown in standalone modal, hidden on Account page to avoid duplication) */}
      {showWalletSummary && account?.connected && wallet ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-border/60 bg-background/80 p-3">
            <div className="text-[11px] text-muted-foreground">
              {t("Available Credits", "当前可用积分")}
            </div>
            <div
              data-testid="credit-wallet-balance"
              className="mt-1 font-mono text-xl font-bold tabular-nums text-foreground"
            >
              {wallet.balanceCredits.toLocaleString()}
            </div>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/80 p-3">
            <div className="text-[11px] text-muted-foreground">
              {t("Frozen Credits", "冻结中积分")}
            </div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-foreground">
              {wallet.frozenCredits.toLocaleString()}
            </div>
          </div>
          <div className="col-span-2 rounded-lg border border-border/60 bg-background/80 p-3 sm:col-span-1">
            <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <ClockIcon className="size-3" />
              <span>
                {nextExpiring
                  ? t("Next Expiring", "最近即将到期")
                  : t("Balance Validity", "余额有效期")}
              </span>
            </div>
            <div className="mt-1 text-xs font-semibold text-foreground">
              {nextExpiring ? (
                <span
                  className={
                    urgentExpiry ? "text-amber-600 dark:text-amber-400" : "text-foreground"
                  }
                >
                  {nextExpiring.credits.toLocaleString()} {t("pts", "积分")} ·{" "}
                  {nextExpiringDays !== null && nextExpiringDays > 0
                    ? t(`in ${nextExpiringDays}d`, `${nextExpiringDays} 天后到期`)
                    : formatExpiryDate(nextExpiring.expiresAt)}
                </span>
              ) : (
                <span className="text-emerald-600 dark:text-emerald-400">
                  {t("Unified · Never expires", "统一余额 · 长期有效")}
                </span>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* 1. Recharge Packages Section (Primary — placed ON TOP) */}
      <div className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <CoinsIcon className="size-4 text-amber-500" />
              <h3 className="text-sm font-semibold text-foreground">
                {t("Top Up Credits", "积分充值套餐")}
              </h3>
              <Badge variant="outline" size="sm" className="font-mono text-[10.5px]">
                1 {t("CNY", "元")} = {catalog?.fixedCreditsPerCny ?? 100} {t("credits", "积分")}
              </Badge>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t(
                "Shared real-time balance across desktop and web. Purchased credits stay valid for 365 days.",
                "电脑客户端与官网同一账号实时通用，充值积分 365 天有效，支付后秒级到账。",
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {syncedAt ? (
              <span className="text-[11px] text-muted-foreground">
                {t(`Synced ${syncedAt}`, `同步于 ${syncedAt}`)}
              </span>
            ) : null}
            <div className="inline-flex rounded-lg border border-border bg-background p-0.5 text-xs">
              <button
                type="button"
                data-testid="billing-currency-cny"
                onClick={() => setCurrency("CNY")}
                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                  currency === "CNY"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                CNY (¥)
              </button>
              <button
                type="button"
                data-testid="billing-currency-usd"
                onClick={() => setCurrency("USD")}
                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                  currency === "USD"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                USD ($)
              </button>
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="refresh-billing-catalog-btn"
              disabled={isRefreshingCatalog}
              onClick={() => void handleRefreshCatalog()}
            >
              <RefreshCwIcon className={`size-3 ${isRefreshingCatalog ? "animate-spin" : ""}`} />
              <span>{t("Refresh", "刷新")}</span>
            </Button>
          </div>
        </div>

        {catalog?.error ? (
          <p className="text-[11px] text-destructive-foreground">
            {t(`Sync failed: ${catalog.error}`, `同步失败：${catalog.error}`)}
          </p>
        ) : null}

        {/* Active Checkout Polling / Success / Error Banner */}
        {flow.phase === "awaiting_payment" ? (
          <div
            data-testid="credit-checkout-polling-banner"
            className="space-y-2.5 rounded-xl border border-primary/35 bg-primary/5 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Loader2Icon className="size-4 animate-spin text-primary" />
                <span className="text-xs font-semibold text-foreground">
                  {t(
                    `Awaiting payment · +${flow.order.creditsGranted.toLocaleString()} credits (${formatAmountMinor(flow.order.amountMinor, flow.order.currency)})`,
                    `等待支付完成 · 到账 +${flow.order.creditsGranted.toLocaleString()} 积分（${formatAmountMinor(flow.order.amountMinor, flow.order.currency)}）`,
                  )}
                </span>
              </div>
              <span className="font-mono text-[10.5px] text-muted-foreground">
                {t("Order", "订单号")}: {flow.order.orderId}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {t(
                "Complete payment in the secure checkout window. Botvis automatically checks every 2 seconds and updates your balance immediately.",
                "请在打开的安全收银台中完成支付，客户端每 2 秒自动检测支付结果，付款成功后秒级刷新积分余额。",
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={flow.order.checkoutUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => {
                  event.preventDefault();
                  void openExternalUrl(flow.order.checkoutUrl);
                }}
                className="inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90"
              >
                <span>{t("Open Checkout", "重新打开收银台")}</span>
                <ExternalLinkIcon className="size-3" />
              </a>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={checkingNow}
                onClick={() => void handleManualCheckOrder()}
              >
                <RefreshCwIcon className={`size-3 ${checkingNow ? "animate-spin" : ""}`} />
                <span>{t("I've Paid, Check Now", "我已完成支付，立即查询")}</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => dispatchFlow({ type: "reset" })}
              >
                {t("Cancel", "取消")}
              </Button>
            </div>
          </div>
        ) : null}

        {flow.phase === "paid" ? (
          <div
            data-testid="credit-checkout-paid-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-4"
          >
            <div className="flex items-center gap-2.5">
              <CheckCircle2Icon className="size-5 shrink-0 text-emerald-500" />
              <div>
                <div className="text-xs font-semibold text-foreground">
                  {t(
                    `Payment confirmed! +${flow.creditsGranted.toLocaleString()} credits added.`,
                    `充值成功！已到账 +${flow.creditsGranted.toLocaleString()} 积分（365 天有效）`,
                  )}
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  {flow.balanceCredits !== null
                    ? t(
                        `Updated wallet balance: ${flow.balanceCredits.toLocaleString()} credits.`,
                        `当前最新可用余额：${flow.balanceCredits.toLocaleString()} 积分，已与官网实时同步。`,
                      )
                    : t("Wallet balance refreshed.", "积分余额已实时刷新。")}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onRetryAfterTopup ? (
                <Button
                  type="button"
                  size="xs"
                  data-testid="credit-checkout-retry-turn-btn"
                  onClick={onRetryAfterTopup}
                >
                  <RotateCcwIcon className="size-3" />
                  <span>{t("Retry conversation now", "立即继续对话")}</span>
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => dispatchFlow({ type: "reset" })}
              >
                {t("Dismiss", "知道了")}
              </Button>
            </div>
          </div>
        ) : null}

        {flow.phase === "failed" ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/35 bg-destructive/10 px-4 py-3 text-xs text-destructive-foreground">
            <span>{flow.message}</span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => dispatchFlow({ type: "reset" })}
            >
              {t("Close", "关闭")}
            </Button>
          </div>
        ) : null}

        {/* 5-Tier Credit Packages Grid */}
        <div
          className={`grid gap-3 ${
            compact
              ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
              : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-5"
          }`}
        >
          {(catalog?.packages ?? []).map((pkg) => {
            const isCreating = flow.phase === "creating" && flow.productCode === pkg.productCode;
            const isPopular = Boolean(pkg.popular);
            return (
              <div
                key={pkg.productCode}
                data-testid={`billing-package-${pkg.productCode}`}
                className={`relative flex flex-col justify-between rounded-xl border p-4 transition-all ${
                  isPopular
                    ? "border-primary bg-primary/[0.04] shadow-sm ring-1 ring-primary/25"
                    : "border-border bg-card hover:border-primary/40"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      {pkg.label ?? pkg.productCode}
                    </span>
                    {pkg.bonusPercent > 0 ? (
                      <Badge
                        variant={isPopular ? "default" : "success"}
                        size="sm"
                        className="font-mono text-[10px]"
                      >
                        +{pkg.bonusPercent}%
                      </Badge>
                    ) : null}
                  </div>

                  {isPopular ? (
                    <div className="mt-1 inline-flex items-center gap-1 text-[10.5px] font-semibold text-primary">
                      <SparklesIcon className="size-3" />
                      <span>{t("Most Popular", "高性价比推荐")}</span>
                    </div>
                  ) : null}

                  <div className="mt-2 font-mono text-2xl font-bold tracking-tight tabular-nums text-foreground">
                    {formatPackagePrice(pkg, currency)}
                  </div>

                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-foreground">
                    {pkg.credits.toLocaleString()}{" "}
                    <span className="text-xs font-normal text-muted-foreground">
                      {t("credits", "积分")}
                    </span>
                  </div>

                  <div className="mt-1.5 text-[11px] text-muted-foreground">
                    {pkg.validityDays > 0 && (nextExpiring || sortedLots.length > 0)
                      ? t(`Valid for ${pkg.validityDays} days`, `有效期 ${pkg.validityDays} 天`)
                      : t("Unified balance · Never expires", "统一余额 · 长期有效")}
                  </div>
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant={isPopular ? "default" : "outline"}
                  disabled={flow.phase === "creating" || loadingCatalog}
                  onClick={() => void handleBuyPackage(pkg)}
                  className="mt-4 w-full"
                >
                  {isCreating ? (
                    <>
                      <Loader2Icon className="size-3.5 animate-spin" />
                      <span>{t("Creating...", "下单中...")}</span>
                    </>
                  ) : account?.connected ? (
                    <span>{t("Buy Now", "立即充值")}</span>
                  ) : (
                    <span>{t("Sign in to Buy", "登录后购买")}</span>
                  )}
                </Button>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. Credit Expiry Details & Active Batches (Placed BELOW the packages) */}
      {account?.connected && wallet && (nextExpiring || sortedLots.length > 0) ? (
        <div
          data-testid="credit-lots-details-section"
          className="space-y-2.5 border-t border-border/70 pt-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <ClockIcon className="size-3.5 text-muted-foreground" />
              <span>{t("Valid Credit Batches & Expiry", "有效积分批次与到期明细")}</span>
            </div>
            <span className="text-[11px] text-muted-foreground">
              {t(
                "Earliest-expiring credits are always used first",
                `共 ${sortedLots.length} 个有效批次 · 快过期的优先扣减`,
              )}
            </span>
          </div>

          {nextExpiring ? (
            <div
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-[11.5px] ${
                urgentExpiry
                  ? "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200"
                  : "border-border/70 bg-muted/35 text-muted-foreground"
              }`}
            >
              {urgentExpiry ? (
                <AlertTriangleIcon className="size-3.5 shrink-0 text-amber-500" />
              ) : (
                <ClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span>
                {t(
                  `Expiry reminder: ${nextExpiring.credits.toLocaleString()} credits expire on ${formatExpiryDate(nextExpiring.expiresAt)}. Earliest-expiring credits are always used first automatically.`,
                  `到期提醒：${nextExpiring.credits.toLocaleString()} 积分将于 ${formatExpiryDate(nextExpiring.expiresAt)} 到期（剩余 ${nextExpiringDays ?? 0} 天），消费时会自动优先扣减快过期的积分，放心使用不浪费。`,
                )}
              </span>
            </div>
          ) : null}

          {sortedLots.length > 0 ? (
            <div className="divide-y divide-border/60 rounded-lg border border-border/60 bg-background/70">
              {sortedLots.map((lot, idx) => {
                const days = computeDaysUntilExpiry(lot.expiresAt);
                const soon = isExpiringSoon(lot.expiresAt);
                return (
                  <div
                    key={lot.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <Badge
                        variant={lot.sourceType === "free_trial" ? "outline" : "secondary"}
                        size="sm"
                      >
                        {formatLotSourceLabel(lot.sourceType, locale)}
                      </Badge>
                      {idx === 0 ? (
                        <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                          {t("Used 1st", "优先消耗")}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-3 font-mono text-[11.5px] tabular-nums">
                      <span className="font-semibold text-foreground">
                        {lot.remainingCredits.toLocaleString()} {t("pts", "积分")}
                      </span>
                      <span
                        className={
                          soon ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"
                        }
                      >
                        {t("Exp", "到期")} {formatExpiryDate(lot.expiresAt)} ({days}
                        {t("d", "天")})
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
