import { useCallback, useEffect, useState } from "react";
import {
  CheckIcon,
  CoinsIcon,
  CopyIcon,
  ExternalLinkIcon,
  GiftIcon,
  HistoryIcon,
  KeyRoundIcon,
  LogInIcon,
  LogOutIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "lucide-react";
import type {
  BotvisAccountState,
  BotvisCapabilityCatalog,
  BotvisModelPricingTable,
} from "@botvis/contracts";

import { getBotvisAccountBalanceSnapshot } from "~/state/botvisAccountBalance";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import {
  bumpBotvisEventVersion,
  openBotvisCreditTopupModal,
  openBotvisWelcomeOnboarding,
  syncBotvisAccountSummary,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { CreditPricingGuideCard } from "../components/CreditPricingGuideCard.tsx";
import { CreditTopupPanel } from "../components/CreditTopupPanel.tsx";
import { computeDaysUntilExpiry, isExpiringSoon } from "../components/CreditTopupPanel.logic.ts";
import { CreditUsageHistoryPanel } from "../components/CreditUsageHistoryPanel.tsx";
import { useBotvisText } from "../i18n.ts";
import { closeReservedPopup, openExternalUrl, reserveBrowserPopup } from "../openExternalUrl.ts";
import { resolveEffectiveUserRole } from "./botStoreRoles.logic.ts";

type AccountCenterTab = "overview" | "usage" | "pricing";

function resolveInitialAccountTab(): AccountCenterTab {
  if (typeof window === "undefined") return "overview";
  const param = new URLSearchParams(window.location.search).get("tab")?.trim().toLowerCase();
  if (param === "usage" || param === "pricing") {
    return param;
  }
  return "overview";
}

export function BotvisAccountGatewaySettingsPage() {
  const environmentId = useBotvisEnvironmentId();
  const api = useBotvisApi(environmentId);
  const t = useBotvisText();

  const [activeTab, setActiveTab] = useState<AccountCenterTab>(resolveInitialAccountTab);
  const [account, setAccount] = useState<BotvisAccountState | null>(null);
  const [catalog, setCatalog] = useState<BotvisCapabilityCatalog | null>(null);
  const [modelPricing, setModelPricing] = useState<BotvisModelPricingTable | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshingCatalog, setRefreshingCatalog] = useState(false);
  const [billingRefreshTrigger, setBillingRefreshTrigger] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [pendingOAuthState, setPendingOAuthState] = useState<string | null>(null);
  const [pendingAuthorizeUrl, setPendingAuthorizeUrl] = useState<string | null>(null);
  const [copiedAuthorizeUrl, setCopiedAuthorizeUrl] = useState(false);
  const [manualCallbackUrl, setManualCallbackUrl] = useState("");
  const [personalApiKey, setPersonalApiKey] = useState("");
  const [showApiKeyBox, setShowApiKeyBox] = useState(false);
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);

  const loadAll = useCallback(
    async (options?: { readonly refreshCatalog?: boolean | undefined }) => {
      const refreshCatalog = options?.refreshCatalog === true;
      setLoading(true);
      try {
        const previous = getBotvisAccountBalanceSnapshot(environmentId).account;
        const [, catRes, pricingRes] = await Promise.all([
          api.getAccountState().then((acct) => {
            const latest = getBotvisAccountBalanceSnapshot(environmentId).account;
            if (latest === previous) {
              syncBotvisAccountSummary(acct, environmentId);
            } else if (latest?.connected !== acct.connected || latest.user?.id !== acct.user?.id) {
              return;
            }
            setAccount(acct);
          }),
          api.getCapabilitiesCatalog({ refresh: refreshCatalog }),
          api.getModelPricingTable?.({ refresh: refreshCatalog }).catch(() => null) ??
            Promise.resolve(null),
        ]);
        if (pricingRes) {
          setModelPricing(pricingRes);
        }
        setCatalog(catRes.catalog);
      } catch (err) {
        setNotice({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setLoading(false);
      }
    },
    [api, environmentId],
  );

  const loadCached = useCallback(() => loadAll(), [loadAll]);
  useBotvisRefreshEffect(loadCached);

  const handleRefreshCatalog = async () => {
    setRefreshingCatalog(true);
    try {
      const [catRes, pricingRes] = await Promise.all([
        api.getCapabilitiesCatalog({ refresh: true }),
        api.getModelPricingTable?.({ refresh: true }).catch(() => null) ?? Promise.resolve(null),
      ]);
      setCatalog(catRes.catalog);
      if (pricingRes) {
        setModelPricing(pricingRes);
      }
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRefreshingCatalog(false);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls local loopback OAuth completion until browser callback finishes
  useEffect(() => {
    if (!pendingOAuthState) return;
    const timer = window.setInterval(() => {
      void api
        .getAccountState()
        .then((fresh) => {
          if (fresh.connected) {
            setAccount(fresh);
            syncBotvisAccountSummary(fresh, environmentId);
            setPendingOAuthState(null);
            setPendingAuthorizeUrl(null);
            setCopiedAuthorizeUrl(false);
            setNotice({
              kind: "ok",
              text: t(
                "Signed in. Setting up the official engine.",
                "登录成功，正在配置官方智能引擎。",
              ),
            });
            void api.setupOfficialCodex({ autoInstall: true }).catch(() => {});
          }
        })
        .catch(() => {});
    }, 2000);
    return () => window.clearInterval(timer);
  }, [api, environmentId, pendingOAuthState, t]);

  const handleStartOAuth = async () => {
    setBusyAction("oauth");
    setNotice(null);
    const pendingWindow = reserveBrowserPopup();
    try {
      const res = await api.startDesktopOAuth();
      setPendingOAuthState(res.state);
      setPendingAuthorizeUrl(res.authorizeUrl);
      setCopiedAuthorizeUrl(false);
      const opened = await openExternalUrl(res.authorizeUrl, { pendingWindow });
      setNotice(
        opened
          ? {
              kind: "ok",
              text: t(
                "Opened Botvis sign-in in your browser. Complete authorization there, and this page will update automatically.",
                "已在浏览器打开 Botvis 官网授权页，完成登录后此页面将自动刷新。",
              ),
            }
          : {
              kind: "error",
              text: t(
                'Could not open your browser automatically. Click "Open in browser" below or copy the login link.',
                "未能自动拉起浏览器，请点击下方「重新打开浏览器」或复制登录链接到浏览器中打开。",
              ),
            },
      );
    } catch (err) {
      closeReservedPopup(pendingWindow);
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleReopenAuthorizeUrl = async () => {
    if (!pendingAuthorizeUrl) return;
    const opened = await openExternalUrl(pendingAuthorizeUrl);
    if (!opened) {
      setNotice({
        kind: "error",
        text: t(
          "Unable to open your browser automatically. Copy the login link below and open it in your browser.",
          "仍未能自动打开浏览器，请复制下方登录链接手动粘贴到浏览器打开。",
        ),
      });
    }
  };

  const handleCopyAuthorizeUrl = async () => {
    if (!pendingAuthorizeUrl) return;
    try {
      await navigator.clipboard.writeText(pendingAuthorizeUrl);
      setCopiedAuthorizeUrl(true);
      window.setTimeout(() => setCopiedAuthorizeUrl(false), 2000);
    } catch {
      setNotice({
        kind: "error",
        text: t("Could not copy to clipboard automatically.", "未能自动复制到剪贴板。"),
      });
    }
  };

  const handleCompleteManualCallback = async () => {
    if (!manualCallbackUrl.trim()) return;
    setBusyAction("oauth-complete");
    setNotice(null);
    try {
      const next = await api.completeDesktopOAuth({ callbackUrl: manualCallbackUrl.trim() });
      setAccount(next);
      syncBotvisAccountSummary(next, environmentId);
      setPendingOAuthState(null);
      setPendingAuthorizeUrl(null);
      setCopiedAuthorizeUrl(false);
      setManualCallbackUrl("");
      setNotice({
        kind: "ok",
        text: t("Signed in. Setting up the official engine.", "登录成功，正在配置官方智能引擎。"),
      });
      void api.setupOfficialCodex({ autoInstall: true }).catch(() => {});
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleConnectApiKey = async () => {
    if (!personalApiKey.trim()) return;
    setBusyAction("api-key");
    setNotice(null);
    try {
      const next = await api.connectAccountApiKey(personalApiKey.trim());
      setAccount(next);
      syncBotvisAccountSummary(next, environmentId);
      setPersonalApiKey("");
      setShowApiKeyBox(false);
      setNotice({
        kind: "ok",
        text: t("Connected with personal API key.", "已使用个人 API Key 成功连接官方账号。"),
      });
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshWallet = async () => {
    setBusyAction("refresh-wallet");
    setNotice(null);
    try {
      const next = await api.refreshAccountWallet();
      setAccount(next);
      syncBotvisAccountSummary(next, environmentId);
      setNotice({
        kind: "ok",
        text: t("Wallet balance synced.", "积分余额已同步。"),
      });
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleLogout = async () => {
    setBusyAction("logout");
    setNotice(null);
    try {
      const next = await api.logoutAccount();
      setAccount(next);
      syncBotvisAccountSummary(next, environmentId);
      bumpBotvisEventVersion();
      setNotice({
        kind: "ok",
        text: t("Signed out and purged local account tokens.", "已安全退出并清除本地登录令牌。"),
      });
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  if (!account) {
    return (
      <div className="flex items-center gap-3 p-6 text-sm">
        <span role="status">
          {loading
            ? t("Syncing your account...", "正在同步账号…")
            : (notice?.text ?? t("Account unavailable", "暂时无法获取账号信息"))}
        </span>
        {!loading ? (
          <Button size="sm" variant="outline" onClick={() => void loadAll()}>
            {t("Retry", "重试")}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold tracking-tight text-foreground">
            {t("Account", "账号")}
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              "Manage your Botvis account, credit balance, top-up packages, and recent usage history.",
              "管理您的 Botvis 账号、可用积分、充值套餐与近 7 天消费明细。",
            )}
          </p>
        </div>
        <Button
          size="xs"
          variant="outline"
          disabled={loading}
          onClick={() => {
            setBillingRefreshTrigger((n) => n + 1);
            void loadAll({ refreshCatalog: true });
          }}
        >
          <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>{t("Refresh", "刷新数据")}</span>
        </Button>
      </div>

      {notice ? (
        <div
          className={`rounded-lg border px-3.5 py-2.5 text-xs ${
            notice.kind === "error"
              ? "border-destructive/35 bg-destructive/10 text-destructive-foreground"
              : "border-emerald-500/30 bg-emerald-500/10 text-foreground"
          }`}
        >
          {notice.text}
        </div>
      ) : null}

      {/* 1. Botvis Unified Account Card */}
      <section className="workspace-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            {account?.connected &&
            account.user?.avatarUrl?.trim() &&
            failedAvatarUrl !== account.user.avatarUrl.trim() ? (
              <img
                src={account.user.avatarUrl.trim()}
                alt={account.user.name}
                referrerPolicy="no-referrer"
                onError={() => setFailedAvatarUrl(account.user?.avatarUrl?.trim() ?? null)}
                className="size-10 rounded-full border border-border object-cover"
              />
            ) : (
              <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                <SparklesIcon className="size-5" />
              </div>
            )}
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-foreground">
                  {account?.connected
                    ? (account.user?.name ?? t("Botvis Account", "Botvis 账号"))
                    : t("Sign in to Botvis", "登录 Botvis 官方账号")}
                </h2>
                <Badge variant={account?.connected ? "success" : "secondary"} size="sm">
                  {account?.connected
                    ? account.authType === "personal_api_key"
                      ? t("API Key Connected", "API Key 已连接")
                      : t("OAuth Connected", "已登录")
                    : t("Not signed in", "未登录")}
                </Badge>
                {account?.connected ? (
                  <Badge
                    data-account-role-badge=""
                    variant={
                      resolveEffectiveUserRole(account) === "admin"
                        ? "default"
                        : resolveEffectiveUserRole(account) === "developer"
                          ? "info"
                          : "outline"
                    }
                    size="sm"
                  >
                    {resolveEffectiveUserRole(account) === "admin"
                      ? t("👑 Official Admin", "👑 官方管理员")
                      : resolveEffectiveUserRole(account) === "developer"
                        ? t("🟦 Certified Developer", "🟦 认证开发者")
                        : t("Standard User", "普通用户")}
                  </Badge>
                ) : null}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {account?.connected
                  ? (account.user?.email ??
                    t("Botvis official cloud connected", "已连接 Botvis 官方云端服务"))
                  : t(
                      "Sign in safely via your browser to claim 500 free trial credits and sync across devices.",
                      "通过官网安全快捷登录，即享 500 体验积分并实时同步您的账户余额。",
                    )}
              </p>
              {account?.connected && resolveEffectiveUserRole(account) === "user" ? (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  {account.developerApplication?.status === "pending" ? (
                    <Badge variant="warning" size="sm">
                      {t("Developer Application: Pending Review", "认证开发者申请：审核中")}
                    </Badge>
                  ) : account.developerApplication?.status === "rejected" ? (
                    <Badge variant="error" size="sm">
                      {t(
                        `Developer Application Rejected${account.developerApplication.reviewNote ? `: ${account.developerApplication.reviewNote}` : ""}`,
                        `认证开发者申请已驳回${account.developerApplication.reviewNote ? `：${account.developerApplication.reviewNote}` : ""}`,
                      )}
                    </Badge>
                  ) : null}
                  <a
                    href={account.developerApplyUrl || `${account.webUrl}/account`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                  >
                    <span>
                      {t(
                        "Apply to become a Certified Developer on /account",
                        "前往官网 /account 申请认证开发者（解锁商城上架权限）",
                      )}
                    </span>
                    <ExternalLinkIcon className="size-3" />
                  </a>
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {account?.connected ? (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busyAction !== null}
                  onClick={() => void handleRefreshWallet()}
                >
                  <RefreshCwIcon
                    className={`size-3.5 ${busyAction === "refresh-wallet" ? "animate-spin" : ""}`}
                  />
                  <span>{t("Refresh Balance", "刷新余额")}</span>
                </Button>
                <Button
                  size="xs"
                  variant={activeTab === "usage" ? "secondary" : "outline"}
                  data-testid="account-open-usage-tab-btn"
                  onClick={() => setActiveTab("usage")}
                >
                  <HistoryIcon className="size-3.5" />
                  <span>{t("Usage History", "消费明细")}</span>
                </Button>
                <Button size="xs" onClick={() => openBotvisCreditTopupModal()}>
                  <CoinsIcon className="size-3.5" />
                  <span>{t("Top up Credits", "立即充值积分")}</span>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busyAction !== null}
                  onClick={() => void handleLogout()}
                >
                  <LogOutIcon className="size-3.5" />
                  <span>{t("Sign Out", "退出登录")}</span>
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" onClick={() => openBotvisWelcomeOnboarding()} className="gap-1.5">
                  <GiftIcon className="size-4" />
                  <span>{t("Sign in · Get 500 Credits (¥5)", "登录领 500 积分（¥5）")}</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busyAction !== null}
                  onClick={() => void handleStartOAuth()}
                >
                  <LogInIcon className="size-4" />
                  <span>{t("Browser OAuth", "官网授权登录")}</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setShowApiKeyBox((prev) => !prev)}
                >
                  <KeyRoundIcon className="size-3.5" />
                  <span>{t("Use Personal API Key", "使用个人 API Key")}</span>
                </Button>
              </>
            )}
          </div>
        </div>

        {/* Wallet stats */}
        {account?.connected && account.wallet ? (
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-border/70 pt-4 sm:grid-cols-4">
            <div className="rounded-lg border border-border/60 bg-background/70 p-3">
              <div className="text-[11px] text-muted-foreground">
                {t("Available Credits", "当前可用积分")}
              </div>
              <div
                data-testid="account-wallet-balance"
                className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground"
              >
                {account.wallet.balanceCredits.toLocaleString()}
              </div>
            </div>
            <div className="rounded-lg border border-border/60 bg-background/70 p-3">
              <div className="text-[11px] text-muted-foreground">
                {t("Frozen (In Flight)", "冻结中积分")}
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
                {account.wallet.frozenCredits.toLocaleString()}
              </div>
            </div>
            <div className="rounded-lg border border-border/60 bg-background/70 p-3">
              <div className="text-[11px] text-muted-foreground">
                {t("Spent Today", "今日已消耗")}
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
                {account.wallet.spentTodayCredits.toLocaleString()}
              </div>
            </div>
            <div className="rounded-lg border border-border/60 bg-background/70 p-3">
              <div className="text-[11px] text-muted-foreground">
                {account.wallet.nextExpiring
                  ? t("Next Expiring", "最近即将到期")
                  : t("Balance Validity", "余额有效期")}
              </div>
              <div className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                {account.wallet.nextExpiring ? (
                  <span
                    className={
                      isExpiringSoon(account.wallet.nextExpiring.expiresAt)
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-foreground"
                    }
                  >
                    {account.wallet.nextExpiring.credits.toLocaleString()} {t("pts", "积分")} ·{" "}
                    {computeDaysUntilExpiry(account.wallet.nextExpiring.expiresAt)}
                    {t("d", "天")}
                  </span>
                ) : (
                  <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                    {t("Unified · Never expires", "统一余额 · 长期有效")}
                  </span>
                )}
              </div>
            </div>
          </div>
        ) : null}

        {/* Manual OAuth callback paste fallback */}
        {pendingOAuthState ? (
          <div className="mt-4 space-y-2 rounded-lg border border-primary/25 bg-primary/5 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-medium text-foreground">
                {t(
                  "Waiting for browser callback... If your browser returned a botvis:// URL, paste it below:",
                  "正在等待浏览器自动回调... 若浏览器未自动回跳，可粘贴 botvis:// 回调链接手动完成：",
                )}
              </div>
              {pendingAuthorizeUrl ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void handleReopenAuthorizeUrl()}
                  >
                    <ExternalLinkIcon className="size-3" />
                    <span>{t("Open in browser", "重新打开浏览器")}</span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => void handleCopyAuthorizeUrl()}
                  >
                    {copiedAuthorizeUrl ? (
                      <CheckIcon className="size-3 text-emerald-500" />
                    ) : (
                      <CopyIcon className="size-3" />
                    )}
                    <span>
                      {copiedAuthorizeUrl
                        ? t("Link copied", "已复制链接")
                        : t("Copy login link", "复制登录链接")}
                    </span>
                  </Button>
                </div>
              ) : null}
            </div>
            <div className="flex gap-2">
              <Input
                size="sm"
                font="mono"
                value={manualCallbackUrl}
                onChange={(e) => setManualCallbackUrl(e.target.value)}
                placeholder="botvis://auth/callback?code=...&state=..."
              />
              <Button
                size="sm"
                disabled={!manualCallbackUrl.trim() || busyAction !== null}
                onClick={() => void handleCompleteManualCallback()}
              >
                {t("Complete", "完成授权")}
              </Button>
            </div>
          </div>
        ) : null}

        {/* Personal API Key quick connect */}
        {!account?.connected && showApiKeyBox ? (
          <div className="mt-4 space-y-2 rounded-lg border border-border bg-muted/30 p-3">
            <div className="text-xs font-medium text-foreground">
              {t(
                "Connect with Botvis Personal API Key (sk-... or bvk_live_...)",
                "使用 Botvis 个人 API Key（sk-... 或 bvk_live_...）连接",
              )}
            </div>
            <div className="flex gap-2">
              <Input
                size="sm"
                type="password"
                font="mono"
                value={personalApiKey}
                onChange={(e) => setPersonalApiKey(e.target.value)}
                placeholder="sk-... / bvk_live_..."
              />
              <Button
                size="sm"
                disabled={!personalApiKey.trim() || busyAction !== null}
                onClick={() => void handleConnectApiKey()}
              >
                {t("Connect", "连接")}
              </Button>
            </div>
          </div>
        ) : null}

        {/* Security isolation statement */}
        <div className="mt-4 flex items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-[11px] text-muted-foreground">
          <ShieldCheckIcon className="size-4 shrink-0 text-emerald-500" />
          <span>
            {t(
              "Privacy & Security: Your account credentials are encrypted on your device and never shared with chat history or third-party tools.",
              "隐私安全保护：您的账号凭证仅加密保存在您的本机，绝不会泄露给聊天内容或第三方工具，安心使用。",
            )}
          </span>
        </div>
      </section>

      {/* Account Center Section Tabs (pure Account & Credits, no BYOK) */}
      <nav
        aria-label={t("Account sections", "账号中心分栏")}
        data-testid="account-center-tabs"
        className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border/80 bg-muted/35 p-1"
      >
        {(
          [
            {
              id: "overview" as const,
              icon: CoinsIcon,
              label: t("Credits & Top-up", "积分与充值"),
            },
            {
              id: "usage" as const,
              icon: HistoryIcon,
              label: t("Usage History (7d)", "消费明细"),
            },
            {
              id: "pricing" as const,
              icon: SparklesIcon,
              label: t("Pricing Guide", "计费标准"),
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`account-tab-${tab.id}`}
              aria-current={isActive ? "page" : undefined}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                isActive
                  ? "bg-background text-foreground shadow-xs ring-1 ring-border/70"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon className="size-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Tab 1: Credits & Top-Up */}
      {activeTab === "overview" ? (
        <section className="rounded-xl border border-border bg-card p-5">
          <CreditTopupPanel
            account={account}
            showWalletSummary={false}
            refreshTrigger={billingRefreshTrigger}
            onAccountUpdated={(next) => {
              setAccount(next);
              syncBotvisAccountSummary(next, environmentId);
            }}
          />
        </section>
      ) : null}

      {/* Tab 2: Recent 7d/30d Credit Usage History & Recharge Orders */}
      {activeTab === "usage" ? (
        <CreditUsageHistoryPanel account={account} refreshTrigger={billingRefreshTrigger} />
      ) : null}

      {/* Tab 3: Built-in 4-Category Credit Usage & Pricing Guide */}
      {activeTab === "pricing" ? (
        <CreditPricingGuideCard
          catalog={catalog}
          modelPricing={modelPricing}
          onRefresh={() => void handleRefreshCatalog()}
          refreshing={refreshingCatalog}
        />
      ) : null}
    </div>
  );
}
