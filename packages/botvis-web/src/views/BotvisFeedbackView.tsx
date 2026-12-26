import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import type {
  AppDiagnosticReceiptRecord,
  BotvisFeedbackCategory,
  BotvisFeedbackItem,
} from "@botvis/contracts";
import { resolveReceiptDisplayStatus } from "@t3tools/client-runtime/developer-center";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  BugIcon,
  CheckCheckIcon,
  CheckCircle2Icon,
  ClockIcon,
  ExternalLinkIcon,
  HelpCircleIcon,
  InboxIcon,
  LightbulbIcon,
  Maximize2Icon,
  MessageSquareHeartIcon,
  MessageSquareTextIcon,
  QrCodeIcon,
  RefreshCwIcon,
  SendIcon,
  ShieldCheckIcon,
  SparklesIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";

import { APP_VERSION } from "~/branding";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";

import wecomSupportQrUrl from "../assets/wecom-support-qr.png";
import { BotvisShell } from "../components/BotvisShell.tsx";
import {
  setBotvisActiveFeedbackId,
  syncBotvisFeedbackSnapshot,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { formatRelativeTime } from "../sorting.ts";

const CATEGORY_OPTIONS: ReadonlyArray<{
  readonly value: BotvisFeedbackCategory;
  readonly en: string;
  readonly zh: string;
  readonly icon: typeof BugIcon;
}> = [
  { value: "bug", en: "Bug report", zh: "问题反馈", icon: BugIcon },
  { value: "feature", en: "Feature idea", zh: "功能建议", icon: LightbulbIcon },
  { value: "question", en: "Question", zh: "使用咨询", icon: HelpCircleIcon },
  { value: "general", en: "General", zh: "其他反馈", icon: MessageSquareTextIcon },
];

const OS_LABELS = { darwin: "macOS", linux: "Linux", windows: "Windows", unknown: null } as const;

declare module "@tanstack/react-router" {
  interface HistoryState {
    fromFeedbackList?: boolean;
  }
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return iso;
  }
}

function feedbackHeadline(item: BotvisFeedbackItem): string {
  if (item.title?.trim()) return item.title.trim();
  const firstLine = item.message.split(/\r?\n/u)[0]?.trim() ?? "";
  if (firstLine.length <= 68) return firstLine || item.id;
  return `${firstLine.slice(0, 68)}…`;
}

function categoryLabel(category: string, t: (en: string, zh: string) => string): string {
  switch (category) {
    case "bug":
      return t("Bug report", "问题反馈");
    case "feature":
      return t("Feature idea", "功能建议");
    case "question":
      return t("Question", "使用咨询");
    default:
      return t("General", "其他反馈");
  }
}

function statusMeta(
  item: BotvisFeedbackItem,
  t: (en: string, zh: string) => string,
): { readonly label: string; readonly className: string } {
  if (item.hasUnreadReply) {
    return {
      label: t(`${item.unreadReplyCount} new reply`, `${item.unreadReplyCount} 条新回复`),
      className:
        "border-emerald-500/35 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold",
    };
  }
  if (item.status === "resolved") {
    return {
      label: t("Resolved", "已解决"),
      className: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    };
  }
  if (item.replies.some((r) => r.authorRole === "admin") || item.status === "reviewed") {
    return {
      label: t("Replied", "官方已回复"),
      className: "border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300",
    };
  }
  if (item.status === "archived") {
    return {
      label: t("Archived", "已归档"),
      className: "border-border bg-muted text-muted-foreground",
    };
  }
  return {
    label: t("Awaiting reply", "等待回复"),
    className: "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  };
}

export default function BotvisFeedbackView() {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const environmentId = useBotvisEnvironmentId();
  const configs = useServerConfigs();
  const providersByEnvironment = useEnvironmentProviders();
  const { feedbackItems: storeItems, activeFeedbackId } = useBotvisStore();
  const t = useBotvisText();

  const [items, setItems] = useState<BotvisFeedbackItem[]>(() => [...storeItems]);
  const router = useRouter();
  const feedbackIdFromUrl = useLocation({
    select: (location) => new URLSearchParams(location.searchStr).get("id")?.trim(),
  });
  const tabFromUrl = useLocation({
    select: (location) => new URLSearchParams(location.searchStr).get("tab")?.trim(),
  });
  const [tabOverride, setTabOverride] = useState<"platform" | "app-reports" | null>(null);
  const activeTab: "platform" | "app-reports" =
    tabOverride ?? (tabFromUrl === "app-reports" ? "app-reports" : "platform");
  const setActiveTab = setTabOverride;
  const [receipts, setReceipts] = useState<AppDiagnosticReceiptRecord[]>([]);
  const [receiptsLoading, setReceiptsLoading] = useState(false);
  const [receiptBusyRef, setReceiptBusyRef] = useState<string | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [confirmWithdrawRef, setConfirmWithdrawRef] = useState<string | null>(null);
  const selectedId = feedbackIdFromUrl || activeFeedbackId;
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [qrZoomOpen, setQrZoomOpen] = useState(false);

  // Submission form state
  const [category, setCategory] = useState<BotvisFeedbackCategory>("bug");
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [contact, setContact] = useState("");
  const [includeSystemInfo, setIncludeSystemInfo] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitSuccessId, setSubmitSuccessId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Follow-up reply state
  const [replyText, setReplyText] = useState("");
  const [replySubmitting, setReplySubmitting] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const threadBottomRef = useRef<HTMLDivElement | null>(null);

  const systemInfo = useMemo(() => {
    const platform =
      environmentId === null ? null : configs.get(environmentId)?.environment.platform;
    const providers =
      environmentId === null ? [] : (providersByEnvironment.get(environmentId) ?? []);
    const connected = providers
      .filter(
        (provider) =>
          provider.enabled && provider.installed && provider.auth.status === "authenticated",
      )
      .map((provider) => PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.driver);
    const os = platform ? OS_LABELS[platform.os] : null;
    return {
      appVersion: APP_VERSION,
      systemLabel: os && platform ? `${os} (${platform.arch})` : (os ?? "Desktop"),
      providers: [...new Set(connected)],
    };
  }, [configs, environmentId, providersByEnvironment]);

  const loadFeedback = useCallback(
    async (sync = true) => {
      if (sync) setSyncing(true);
      setSyncError(null);
      try {
        const result = await api.listFeedback({ sync });
        setItems(result.items);
        syncBotvisFeedbackSnapshot(result);
        setSyncError(result.syncError);
      } catch (err) {
        setSyncError(
          err instanceof Error ? err.message : t("Failed to load feedback", "加载反馈记录失败"),
        );
      } finally {
        setLoading(false);
        setSyncing(false);
      }
    },
    [api, t],
  );

  useBotvisRefreshEffect(() => loadFeedback(true));

  const loadReceipts = useCallback(async () => {
    setReceiptsLoading(true);
    setReceiptError(null);
    try {
      const list = await api.listDiagnosticReceipts();
      setReceipts(list);
    } catch (err) {
      setReceiptError(
        err instanceof Error
          ? err.message
          : t("Failed to load diagnostic reports", "加载应用诊断回执失败"),
      );
    } finally {
      setReceiptsLoading(false);
    }
  }, [api, t]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads app diagnostic receipts when switching tab
  useEffect(() => {
    if (activeTab !== "app-reports") return;
    let cancelled = false;
    void api
      .listDiagnosticReceipts()
      .then((list) => {
        if (cancelled) return;
        setReceipts(list);
        setReceiptError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setReceiptError(
          err instanceof Error
            ? err.message
            : t("Failed to load diagnostic reports", "加载应用诊断回执失败"),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, api, t]);

  const handleRefreshReceipt = async (receiptRef: string) => {
    setReceiptBusyRef(receiptRef);
    setReceiptError(null);
    try {
      const updated = await api.refreshDiagnosticReceipt(receiptRef);
      setReceipts((prev) => prev.map((item) => (item.receiptRef === receiptRef ? updated : item)));
    } catch (err) {
      setReceiptError(
        err instanceof Error
          ? err.message
          : t("Failed to refresh report status", "同步回执状态失败"),
      );
    } finally {
      setReceiptBusyRef(null);
    }
  };

  const handleWithdrawReceipt = async (receiptRef: string) => {
    setReceiptBusyRef(receiptRef);
    setReceiptError(null);
    try {
      const updated = await api.withdrawDiagnosticReceipt(receiptRef);
      setReceipts((prev) => prev.map((item) => (item.receiptRef === receiptRef ? updated : item)));
      setConfirmWithdrawRef(null);
    } catch (err) {
      setReceiptError(
        err instanceof Error
          ? err.message
          : t("Failed to withdraw report sample", "撤回诊断样本失败"),
      );
    } finally {
      setReceiptBusyRef(null);
    }
  };

  // Pre-fill contact email from signed-in Botvis account if user hasn't typed anything yet
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads signed-in account email from control plane on mount
  useEffect(() => {
    let cancelled = false;
    void api
      .getAccountState()
      .then((account) => {
        if (cancelled) return;
        const email = account.user?.email?.trim();
        if (email) {
          setContact((prev) => (prev.trim() ? prev : email));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api]);

  // Clear store navigation target when leaving the page so revisiting opens the list view
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets external navigation target store on unmount
  useEffect(() => {
    return () => {
      setBotvisActiveFeedbackId(null);
    };
  }, []);

  const selectedItem = useMemo(
    () => (selectedId ? (items.find((item) => item.id === selectedId) ?? null) : null),
    [items, selectedId],
  );

  // Automatically mark unread admin replies read when user views the feedback detail
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists read receipt to server when viewing an unread feedback detail
  useEffect(() => {
    if (!selectedItem || !selectedItem.hasUnreadReply) return;
    let cancelled = false;
    void api
      .markFeedbackRead(selectedItem.id)
      .then((updated) => {
        if (cancelled) return;
        setItems(updated.items);
        syncBotvisFeedbackSnapshot(updated);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, selectedItem]);

  const openDetail = (feedbackId: string) => {
    setReplyText("");
    setReplyError(null);
    void navigate({
      to: "/$",
      params: { _splat: "feedback" },
      search: { id: feedbackId } as never,
      state: { fromFeedbackList: true },
    });
  };

  const closeDetail = () => {
    setBotvisActiveFeedbackId(null);
    setReplyText("");
    setReplyError(null);
    if (router.state.location.state.fromFeedbackList && router.history.canGoBack()) {
      router.history.back();
      return;
    }
    void navigate({ to: "/$", params: { _splat: "feedback" }, replace: true });
  };

  const handleSubmitFeedback = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = message.trim();
    if (trimmed.length < 5) {
      setSubmitError(
        t(
          "Please enter at least 5 characters describing the issue.",
          "请至少输入 5 个字描述问题或建议。",
        ),
      );
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    setSubmitSuccessId(null);
    try {
      const created = await api.submitFeedback({
        category,
        title: title.trim() || undefined,
        message: trimmed,
        contact: contact.trim() || undefined,
        includeSystemInfo,
        appVersion: systemInfo.appVersion,
        systemLabel: systemInfo.systemLabel,
        providers: systemInfo.providers,
      });
      setTitle("");
      setMessage("");
      setSubmitSuccessId(created.id);
      setItems((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      const refreshed = await api.listFeedback({ sync: false }).catch(() => null);
      if (refreshed) {
        setItems(refreshed.items);
        syncBotvisFeedbackSnapshot(refreshed);
      }
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : t("Failed to submit feedback. Please try again.", "提交反馈失败，请检查网络后重试。"),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendFollowUp = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedItem) return;
    const trimmed = replyText.trim();
    if (!trimmed) return;
    setReplySubmitting(true);
    setReplyError(null);
    try {
      const result = await api.replyToFeedback(selectedItem.id, trimmed);
      setReplyText("");
      setItems((prev) =>
        prev.map((item) => (item.id === result.feedback.id ? result.feedback : item)),
      );
      const refreshed = await api.listFeedback({ sync: false }).catch(() => null);
      if (refreshed) {
        setItems(refreshed.items);
        syncBotvisFeedbackSnapshot(refreshed);
      }
      requestAnimationFrame(() => {
        threadBottomRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    } catch (err) {
      setReplyError(
        err instanceof Error
          ? err.message
          : t("Failed to send follow-up reply", "发送补充回复失败"),
      );
    } finally {
      setReplySubmitting(false);
    }
  };

  const sortedItems = useMemo(
    () =>
      [...items].toSorted((a, b) => {
        if (a.hasUnreadReply !== b.hasUnreadReply) {
          return a.hasUnreadReply ? -1 : 1;
        }
        const aActivity = a.lastReplyAt ?? a.updatedAt;
        const bActivity = b.lastReplyAt ?? b.updatedAt;
        return bActivity.localeCompare(aActivity) || b.id.localeCompare(a.id);
      }),
    [items],
  );

  const unreadCount = useMemo(() => items.filter((item) => item.hasUnreadReply).length, [items]);

  return (
    <BotvisShell
      section="feedback"
      onBack={selectedItem && !router.history.canGoBack() ? closeDetail : undefined}
      title={t("Feedback & Support", "反馈与客服")}
      actions={
        <div className="flex items-center gap-1.5">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              void navigate({ to: "/$", params: { _splat: "inbox" } });
            }}
          >
            <InboxIcon className="size-3.5" />
            <span>{t("Inbox", "收件箱")}</span>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={syncing}
            onClick={() => void loadFeedback(true)}
          >
            <RefreshCwIcon className={`size-3.5 ${syncing ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">{t("Sync replies", "同步回复")}</span>
          </Button>
        </div>
      }
    >
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        {/* Left Main Column: Detail View OR Submit Form + My Feedback History */}
        <div className="flex min-w-0 flex-col gap-5">
          {!selectedItem ? (
            <div
              role="tablist"
              aria-label={t("Feedback sections", "反馈分类")}
              className="inline-flex w-fit items-center gap-1 rounded-xl border border-border bg-muted/40 p-1 text-xs"
            >
              <button
                type="button"
                role="tab"
                data-testid="feedback-tab-platform"
                aria-selected={activeTab === "platform"}
                onClick={() => setActiveTab("platform")}
                className={`cursor-pointer rounded-lg px-3 py-1.5 font-medium transition-colors ${
                  activeTab === "platform"
                    ? "bg-background text-foreground shadow-2xs ring-1 ring-border/70"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t("Platform Feedback", "平台反馈")}
              </button>
              <button
                type="button"
                role="tab"
                data-testid="feedback-tab-app-reports"
                aria-selected={activeTab === "app-reports"}
                onClick={() => setActiveTab("app-reports")}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition-colors ${
                  activeTab === "app-reports"
                    ? "bg-background text-foreground shadow-2xs ring-1 ring-border/70"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <span>{t("App Diagnostic Reports", "应用诊断回执")}</span>
                {receipts.length > 0 ? (
                  <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                    {receipts.length}
                  </span>
                ) : null}
              </button>
            </div>
          ) : null}

          {!selectedItem && activeTab === "app-reports" ? (
            <section
              data-testid="botvis-app-diagnostic-receipts"
              className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-foreground">
                    {t("My App Diagnostic Reports", "我的应用诊断回执")}
                  </h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t(
                      "Track sanitized diagnostic snapshots sent to app developers, check fixes, or withdraw samples before expiry.",
                      "跟踪你主动发送给应用开发者的脱敏诊断回执，查看修复进展，或在样本到期前一键撤回。",
                    )}
                  </p>
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={receiptsLoading}
                  onClick={() => void loadReceipts()}
                >
                  <RefreshCwIcon className={`size-3.5 ${receiptsLoading ? "animate-spin" : ""}`} />
                  <span>{t("Refresh", "刷新")}</span>
                </Button>
              </div>

              {receiptError ? (
                <div
                  role="alert"
                  className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                  {receiptError}
                </div>
              ) : null}

              {receiptsLoading && receipts.length === 0 ? (
                <div className="py-8 text-center text-xs text-muted-foreground">
                  {t("Loading diagnostic receipts...", "正在加载诊断回执...")}
                </div>
              ) : receipts.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-muted/20 px-4 py-8 text-center text-xs text-muted-foreground">
                  {t(
                    "No app diagnostic reports submitted yet. When a store AI app fails, use Report to Developer to preview and send a sanitized snapshot.",
                    "暂无应用诊断回执。当商店 AI 应用出现异常时，可点击「上报给开发者」预览并发送脱敏快照。",
                  )}
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {receipts.map((receipt) => {
                    const display = resolveReceiptDisplayStatus(receipt);
                    const isBusy = receiptBusyRef === receipt.receiptRef;
                    const canWithdraw =
                      !receipt.withdrawnAt &&
                      !receipt.detailExpired &&
                      display !== "receipt_expired";
                    const canRefresh = !receipt.withdrawnAt && display !== "receipt_expired";
                    const statusBadge = (() => {
                      switch (display) {
                        case "withdrawn":
                          return {
                            label: t("Withdrawn", "已撤回"),
                            className: "border-border bg-muted text-muted-foreground",
                          };
                        case "receipt_expired":
                          return {
                            label: t("Receipt expired", "回执已过期"),
                            className: "border-border bg-muted text-muted-foreground",
                          };
                        case "detail_expired":
                          return {
                            label: t("Sample expired", "样本已过期"),
                            className:
                              "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
                          };
                        case "sync_error":
                          return {
                            label: t("Sync unavailable", "暂无法同步"),
                            className:
                              "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
                          };
                        case "resolved_update_available":
                        case "resolved":
                          return {
                            label: receipt.resolvedVersion
                              ? t(
                                  `Fixed in v${receipt.resolvedVersion}`,
                                  `已在 v${receipt.resolvedVersion} 修复`,
                                )
                              : t("Resolved", "已解决"),
                            className:
                              "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
                          };
                        case "investigating":
                          return {
                            label: t("Investigating", "排查中"),
                            className:
                              "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
                          };
                        case "ignored":
                          return {
                            label: t("Ignored", "已忽略"),
                            className: "border-border bg-muted text-muted-foreground",
                          };
                        default:
                          return {
                            label: t("Submitted", "已提交"),
                            className: "border-primary/30 bg-primary/10 text-primary",
                          };
                      }
                    })();

                    return (
                      <div
                        key={receipt.receiptRef}
                        data-testid={`diagnostic-receipt-${receipt.receiptRef}`}
                        className="flex flex-col gap-2 rounded-xl border border-border bg-background/70 p-3.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-foreground">{receipt.appName}</span>
                            <Badge variant="outline" size="sm">
                              v{receipt.appVersion}
                            </Badge>
                            <span
                              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusBadge.className}`}
                            >
                              {statusBadge.label}
                            </span>
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {receipt.code}
                            </span>
                          </div>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {formatDateTime(receipt.createdAt)}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                          <span className="font-mono">{receipt.reportId}</span>
                          {receipt.resolutionCode ? <span>{receipt.resolutionCode}</span> : null}
                          {receipt.syncError ? (
                            <span className="text-amber-600 dark:text-amber-400">
                              {receipt.syncError}
                            </span>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {display === "resolved_update_available" && receipt.slug ? (
                            <Button
                              size="xs"
                              variant="default"
                              onClick={() => {
                                void navigate({
                                  to: "/$",
                                  params: { _splat: "bot-store" },
                                  search: { install: receipt.slug } as never,
                                });
                              }}
                            >
                              <ExternalLinkIcon className="size-3" />
                              <span>{t("Update in Store", "去商店更新")}</span>
                            </Button>
                          ) : null}
                          {canRefresh ? (
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={isBusy}
                              data-testid={`diagnostic-receipt-refresh-${receipt.receiptRef}`}
                              onClick={() => void handleRefreshReceipt(receipt.receiptRef)}
                            >
                              <RefreshCwIcon className={`size-3 ${isBusy ? "animate-spin" : ""}`} />
                              <span>{t("Refresh Status", "刷新状态")}</span>
                            </Button>
                          ) : null}
                          {canWithdraw ? (
                            confirmWithdrawRef === receipt.receiptRef ? (
                              <div className="flex items-center gap-1.5">
                                <Button
                                  size="xs"
                                  variant="destructive"
                                  disabled={isBusy}
                                  data-testid={`diagnostic-receipt-withdraw-confirm-${receipt.receiptRef}`}
                                  onClick={() => void handleWithdrawReceipt(receipt.receiptRef)}
                                >
                                  {t("Confirm Withdraw", "确认撤回")}
                                </Button>
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  disabled={isBusy}
                                  onClick={() => setConfirmWithdrawRef(null)}
                                >
                                  {t("Cancel", "取消")}
                                </Button>
                              </div>
                            ) : (
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={isBusy}
                                data-testid={`diagnostic-receipt-withdraw-${receipt.receiptRef}`}
                                onClick={() => setConfirmWithdrawRef(receipt.receiptRef)}
                              >
                                <Trash2Icon className="size-3 text-destructive" />
                                <span>{t("Withdraw Sample", "撤回样本")}</span>
                              </Button>
                            )
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          ) : selectedItem ? (
            /* Detailed Feedback Thread View */
            <section
              data-testid="botvis-feedback-detail"
              className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3.5">
                <button
                  type="button"
                  onClick={closeDetail}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <ArrowLeftIcon className="size-3.5" />
                  <span>{t("Back to all feedback", "返回反馈列表")}</span>
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" size="sm">
                    {categoryLabel(selectedItem.category, t)}
                  </Badge>
                  <span
                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] ${statusMeta(selectedItem, t).className}`}
                  >
                    {statusMeta(selectedItem, t).label}
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {selectedItem.id}
                  </span>
                </div>
              </div>

              {/* Original User Submission */}
              <div className="space-y-2">
                <h2 className="text-base font-semibold tracking-tight text-foreground">
                  {feedbackHeadline(selectedItem)}
                </h2>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  <span>
                    {t("Submitted", "提交于")} {formatDateTime(selectedItem.createdAt)}
                  </span>
                  {selectedItem.appVersion ? (
                    <span className="font-mono">v{selectedItem.appVersion}</span>
                  ) : null}
                  {selectedItem.contactEmail ? (
                    <span>
                      {t("Contact", "联系方式")}: {selectedItem.contactEmail}
                    </span>
                  ) : null}
                </div>
                <div className="rounded-xl border border-border/70 bg-muted/35 p-4 text-[13px] leading-relaxed whitespace-pre-wrap text-foreground">
                  {selectedItem.message}
                </div>
              </div>

              {/* Replies Timeline */}
              <div className="space-y-3 pt-1">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold tracking-wide text-foreground">
                    {t("Conversation & Official Replies", "官方回复与对话记录")}
                  </h3>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {selectedItem.replies.length} {t("replies", "条回复")}
                  </span>
                </div>

                {selectedItem.replies.length === 0 ? (
                  <div className="flex items-center gap-3 rounded-xl border border-dashed border-border bg-muted/20 px-4 py-5 text-xs text-muted-foreground">
                    <ClockIcon className="size-4 shrink-0 text-amber-500" />
                    <div>
                      <p className="font-medium text-foreground">
                        {t("Your feedback has been received", "已收到你的反馈，正在等待开发者处理")}
                      </p>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {t(
                          "Once we reply in the admin console, you will see a notification in your Inbox.",
                          "后台回复后会自动同步到你的 Botvis 收件箱；如需加急处理，也可直接扫描右侧企业微信联系。",
                        )}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {selectedItem.replies.map((reply) => {
                      const isAdmin = reply.authorRole === "admin";
                      return (
                        <div
                          key={reply.id}
                          data-testid={`feedback-reply-${reply.id}`}
                          className={
                            isAdmin
                              ? "rounded-xl border border-primary/30 bg-primary/[0.06] p-4"
                              : "rounded-xl border border-border bg-muted/30 p-4"
                          }
                        >
                          <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-1.5">
                              {isAdmin ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-semibold text-primary">
                                  <SparklesIcon className="size-3" />
                                  {t("Official Reply", "官方回复")}
                                </span>
                              ) : (
                                <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground">
                                  {t("You", "我的补充")}
                                </span>
                              )}
                              {isAdmin && reply.authorName ? (
                                <span className="text-[11px] font-medium text-muted-foreground">
                                  {reply.authorName}
                                </span>
                              ) : null}
                            </div>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {formatDateTime(reply.createdAt)}
                            </span>
                          </div>
                          <p className="text-[13px] leading-relaxed whitespace-pre-wrap text-foreground">
                            {reply.message}
                          </p>
                        </div>
                      );
                    })}
                    <div ref={threadBottomRef} />
                  </div>
                )}
              </div>

              {/* Follow-up Reply Form */}
              <form
                onSubmit={(event) => void handleSendFollowUp(event)}
                className="space-y-2.5 border-t border-border/70 pt-3.5"
              >
                <label className="block text-xs font-medium text-foreground">
                  {t("Add a follow-up message", "继续补充说明或回复")}
                </label>
                <textarea
                  rows={3}
                  value={replyText}
                  maxLength={10000}
                  onChange={(event) => setReplyText(event.target.value)}
                  placeholder={t(
                    "Share extra details, screenshots notes, or confirm whether the fix worked...",
                    "补充更多复现步骤、现象，或告诉我们问题是否已解决...",
                  )}
                  className="w-full rounded-xl border border-border bg-background px-3 py-2.5 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:ring-2 focus:ring-ring/30 focus:outline-none"
                />
                {replyError ? <p className="text-xs text-destructive">{replyError}</p> : null}
                <div className="flex items-center justify-end gap-2">
                  <Button type="submit" size="sm" disabled={replySubmitting || !replyText.trim()}>
                    <SendIcon className="size-3.5" />
                    <span>
                      {replySubmitting
                        ? t("Sending...", "发送中...")
                        : t("Send follow-up", "发送回复")}
                    </span>
                  </Button>
                </div>
              </form>
            </section>
          ) : (
            <>
              {/* Submit Feedback Form Card */}
              <section
                data-testid="botvis-feedback-form-card"
                className="rounded-2xl border border-border bg-card p-5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                      <MessageSquareHeartIcon className="size-4 text-primary" />
                      <span>{t("Submit Feedback", "提交问题反馈")}</span>
                    </h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t(
                        "Report bugs, suggest features, or ask for help. Official replies will notify you and appear in your history below.",
                        "遇到任何问题或有功能建议，可直接提交到官方后台；开发者回复后会自动提醒并同步到下方反馈记录。",
                      )}
                    </p>
                  </div>
                </div>

                <form
                  onSubmit={(event) => void handleSubmitFeedback(event)}
                  className="mt-4 space-y-4"
                >
                  {/* Category Pills */}
                  <div className="space-y-1.5">
                    <span className="text-xs font-medium text-foreground">
                      {t("Category", "反馈类型")}
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {CATEGORY_OPTIONS.map((opt) => {
                        const Icon = opt.icon;
                        const active = category === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setCategory(opt.value)}
                            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                              active
                                ? "border-primary/40 bg-primary/12 text-primary"
                                : "border-border bg-background/70 text-muted-foreground hover:border-foreground/20 hover:text-foreground"
                            }`}
                          >
                            <Icon className="size-3.5" />
                            <span>{t(opt.en, opt.zh)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Title + Contact */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="botvis-feedback-title"
                        className="text-xs font-medium text-foreground"
                      >
                        {t("Summary (optional)", "标题摘要（选填）")}
                      </label>
                      <Input
                        id="botvis-feedback-title"
                        value={title}
                        maxLength={200}
                        onChange={(event) => setTitle(event.target.value)}
                        placeholder={t(
                          "e.g. Sidebar badge didn't clear",
                          "例如：定时任务触发后未收到提醒",
                        )}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="botvis-feedback-contact"
                        className="text-xs font-medium text-foreground"
                      >
                        {t("Contact (optional)", "联系方式（选填）")}
                      </label>
                      <Input
                        id="botvis-feedback-contact"
                        value={contact}
                        maxLength={200}
                        onChange={(event) => setContact(event.target.value)}
                        placeholder={t("Email or WeChat ID", "邮箱或微信号，方便进一步联系")}
                      />
                    </div>
                  </div>

                  {/* Description */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="botvis-feedback-message"
                      className="text-xs font-medium text-foreground"
                    >
                      {t("Details", "详细描述")}
                    </label>
                    <textarea
                      id="botvis-feedback-message"
                      rows={4}
                      value={message}
                      maxLength={20000}
                      onChange={(event) => setMessage(event.target.value)}
                      placeholder={t(
                        "Describe what happened, steps to reproduce, or what you'd like improved...",
                        "请描述你遇到的问题、操作步骤或希望改进的地方...",
                      )}
                      className="w-full rounded-xl border border-border bg-background px-3 py-2.5 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:ring-2 focus:ring-ring/30 focus:outline-none"
                    />
                  </div>

                  {/* System Info Switch */}
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/30 px-3.5 py-2.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                        <ShieldCheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>
                          {t("Include app version & system info", "附带应用版本与系统环境信息")}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {t(
                          `v${systemInfo.appVersion} · ${systemInfo.systemLabel}. Never includes chats, files, paths, or secrets.`,
                          `v${systemInfo.appVersion} · ${systemInfo.systemLabel}。绝不包含聊天记录、本地文件或密钥。`,
                        )}
                      </p>
                    </div>
                    <Switch checked={includeSystemInfo} onCheckedChange={setIncludeSystemInfo} />
                  </div>

                  {submitError ? (
                    <div
                      role="alert"
                      className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                    >
                      {submitError}
                    </div>
                  ) : null}

                  {submitSuccessId ? (
                    <div
                      role="status"
                      className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
                    >
                      <span className="flex items-center gap-1.5">
                        <CheckCircle2Icon className="size-4 shrink-0" />
                        {t(
                          "Feedback submitted! You'll see an unread badge when we reply.",
                          "反馈已提交到官方后台！开发者回复后会通过未读角标提醒并同步到下方记录。",
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => openDetail(submitSuccessId)}
                        className="shrink-0 cursor-pointer font-semibold underline underline-offset-2"
                      >
                        {t("View", "查看详情")}
                      </button>
                    </div>
                  ) : null}

                  <div className="flex items-center justify-end">
                    <Button
                      type="submit"
                      size="sm"
                      disabled={submitting || message.trim().length < 5}
                      data-testid="botvis-feedback-submit"
                    >
                      <SendIcon className="size-3.5" />
                      <span>
                        {submitting
                          ? t("Submitting...", "正在提交...")
                          : t("Submit Feedback", "提交反馈")}
                      </span>
                    </Button>
                  </div>
                </form>
              </section>

              {/* My Feedback & Replies List */}
              <section
                data-testid="botvis-feedback-list"
                className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-foreground">
                      {t("My Feedback & Replies", "我的反馈记录")}
                    </h3>
                    <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                      {items.length}
                    </span>
                    {unreadCount > 0 ? (
                      <span
                        data-testid="feedback-list-unread-count"
                        className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300"
                      >
                        {t(`${unreadCount} unread`, `${unreadCount} 条未读`)}
                      </span>
                    ) : null}
                  </div>
                  {syncError ? (
                    <span className="text-[11px] text-amber-600 dark:text-amber-400">
                      {t("Showing cached list (offline)", "当前显示本地缓存（暂未连上官网）")}
                    </span>
                  ) : null}
                </div>

                {loading && items.length === 0 ? (
                  <div className="py-8 text-center text-xs text-muted-foreground">
                    {t("Loading feedback history...", "正在加载反馈记录...")}
                  </div>
                ) : items.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border bg-muted/20 px-4 py-8 text-center text-xs text-muted-foreground">
                    {t(
                      "You haven't submitted any feedback yet. Any feedback you send and our replies will appear here.",
                      "暂无反馈记录。提交反馈后，你可以在这里随时追踪处理进度与官方回复。",
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {sortedItems.map((item) => {
                      const status = statusMeta(item, t);
                      const latestAdminReply = [...item.replies]
                        .reverse()
                        .find((reply) => reply.authorRole === "admin");
                      const hasOfficialReply =
                        Boolean(latestAdminReply) ||
                        item.status === "reviewed" ||
                        item.status === "resolved";
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-testid={`feedback-list-item-${item.id}`}
                          data-read-state={
                            item.hasUnreadReply ? "unread" : hasOfficialReply ? "read" : "pending"
                          }
                          onClick={() => openDetail(item.id)}
                          className={`group flex w-full cursor-pointer flex-col gap-2 rounded-xl border p-3.5 text-left transition-colors ${
                            item.hasUnreadReply
                              ? "border-emerald-500/45 bg-emerald-500/[0.05] hover:border-emerald-500/65"
                              : "border-border bg-background/60 hover:border-foreground/20 hover:bg-muted/35"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {item.hasUnreadReply ? (
                                <>
                                  <span
                                    data-testid={`feedback-read-state-${item.id}`}
                                    data-read-state="unread"
                                    className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
                                  >
                                    <span
                                      className="size-1.5 rounded-full bg-emerald-500"
                                      aria-hidden="true"
                                    />
                                    {t(
                                      `Unread · ${item.unreadReplyCount} new`,
                                      `未读 · ${item.unreadReplyCount} 条新回复`,
                                    )}
                                  </span>
                                  {item.status === "resolved" ? (
                                    <span className="inline-flex items-center rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                                      {t("Resolved", "已解决")}
                                    </span>
                                  ) : null}
                                </>
                              ) : hasOfficialReply ? (
                                <>
                                  <span
                                    data-testid={`feedback-read-state-${item.id}`}
                                    data-read-state="read"
                                    className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/70 px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
                                  >
                                    <CheckCheckIcon className="size-3" />
                                    {t("Read", "已读")}
                                  </span>
                                  <span
                                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] ${status.className}`}
                                  >
                                    {status.label}
                                  </span>
                                </>
                              ) : (
                                <span
                                  className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] ${status.className}`}
                                >
                                  {status.label}
                                </span>
                              )}
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                {categoryLabel(item.category, t)}
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {formatRelativeTime(item.lastReplyAt ?? item.updatedAt)}
                            </span>
                          </div>

                          <div className="text-[13px] font-medium text-foreground">
                            {feedbackHeadline(item)}
                          </div>

                          {latestAdminReply ? (
                            <div className="rounded-lg border border-primary/20 bg-primary/[0.05] px-2.5 py-2 text-xs text-foreground">
                              <span className="font-semibold text-primary">
                                {t("Official Reply", "官方回复")}
                                {latestAdminReply.authorName
                                  ? ` · ${latestAdminReply.authorName}`
                                  : ""}
                                :{" "}
                              </span>
                              <span className="line-clamp-2 text-muted-foreground">
                                {latestAdminReply.message}
                              </span>
                            </div>
                          ) : (
                            <p className="line-clamp-2 text-xs text-muted-foreground">
                              {item.message}
                            </p>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )}
        </div>

        {/* Right Sidebar Column: Embedded WeCom Support QR Code Card */}
        <aside className="flex flex-col gap-4">
          <div
            data-testid="botvis-wecom-support-card"
            className="rounded-2xl border border-border bg-card p-5"
          >
            <div className="flex items-center gap-2">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                <QrCodeIcon className="size-4" />
              </span>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-foreground">
                  {t("WeCom Direct Support", "添加开发者企业微信")}
                </h3>
                <p className="text-[11px] text-muted-foreground">
                  {t("Scan to chat 1-on-1", "扫码一对一在线沟通")}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setQrZoomOpen(true)}
              aria-label={t("Enlarge WeCom support QR code", "点击放大企业微信二维码")}
              className="group relative mt-4 flex w-full cursor-pointer items-center justify-center rounded-2xl border border-border/70 bg-white p-4 shadow-2xs transition-transform hover:scale-[1.01]"
            >
              <img
                src={wecomSupportQrUrl}
                alt={t("WeCom Customer Support QR Code", "企业微信客服二维码")}
                className="aspect-square w-full max-w-[216px] rounded-lg object-contain"
              />
              <span className="pointer-events-none absolute right-2.5 bottom-2.5 inline-flex items-center gap-1 rounded-md bg-black/70 px-2 py-1 text-[10px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100">
                <Maximize2Icon className="size-3" />
                {t("Zoom", "放大")}
              </span>
            </button>

            <p className="mt-3.5 text-center text-xs leading-relaxed text-muted-foreground">
              {t(
                "Open WeChat or WeCom and scan the QR code to add our support contact directly.",
                "打开微信或企业微信「扫一扫」，即可直接添加开发者企业微信，快速解决使用问题。",
              )}
            </p>

            <div className="mt-3.5 flex items-center justify-center gap-1.5 rounded-xl border border-border/70 bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
              <ClockIcon className="size-3.5 shrink-0 text-primary" />
              <span>
                {t(
                  "Support hours: 09:00–12:00 · 14:00–18:00",
                  "在线时间：09:00–12:00 · 14:00–18:00",
                )}
              </span>
            </div>
          </div>
        </aside>
      </div>

      {/* Enlarged QR Modal */}
      {qrZoomOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("WeCom Customer Support QR Code", "企业微信客服二维码")}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          onClick={() => setQrZoomOpen(false)}
        >
          <div
            className="relative w-full max-w-xs rounded-2xl border border-border bg-card p-5 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 pb-3">
              <span className="text-sm font-semibold text-foreground">
                {t("Scan to add WeCom Support", "扫码添加企业微信客服")}
              </span>
              <button
                type="button"
                aria-label={t("Close", "关闭")}
                onClick={() => setQrZoomOpen(false)}
                className="flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <XIcon className="size-4" />
              </button>
            </div>
            <div className="flex items-center justify-center rounded-xl bg-white p-4">
              <img
                src={wecomSupportQrUrl}
                alt={t("WeCom Customer Support QR Code", "企业微信客服二维码")}
                className="aspect-square w-full max-w-[260px] object-contain"
              />
            </div>
            <p className="mt-3 text-center text-xs text-muted-foreground">
              {t("Scan with WeChat or WeCom", "使用微信 / 企业微信扫一扫")}
            </p>
          </div>
        </div>
      ) : null}
    </BotvisShell>
  );
}
