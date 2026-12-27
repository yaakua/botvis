import { useEffect, useMemo, useState } from "react";
import { isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import {
  SESSION_TIME_RANGE_OPTIONS,
  type SessionTimeRange,
} from "@t3tools/client-runtime/state/session-query";
import {
  ArrowUpRightIcon,
  CalendarClockIcon,
  CheckCheckIcon,
  ClockIcon,
  FolderGit2Icon,
  MessagesSquareIcon,
} from "lucide-react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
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

import {
  closeBotvisAllSessionsDialog,
  openBotvisAllSessionsDialog,
  useBotvisApi,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { formatLocalizedRelativeTime } from "../sorting.ts";
import {
  ALL_SESSIONS_READ_LIMIT,
  type AllBotSessionItem,
  type AllBotSessionsModel,
  type AllSessionSourceKind,
  type HydratedSessionReply,
} from "./BotAllSessionsDialog.logic.ts";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import {
  BreathingStatusDot,
  SIDEBAR_STATUS_DOT_CLASS,
  SidebarStatusPill,
} from "./StatusBadges.tsx";
import {
  type BotSidebarStatusKind,
  formatSidebarPreviewText,
  resolveBotCharacterState,
} from "./BotvisSidebarSection.logic.ts";
import { useAllUnifiedSessions } from "./useAllUnifiedSessions.ts";

export interface BotAllSessionsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly model: AllBotSessionsModel;
  readonly onSelectSession: (item: AllBotSessionItem) => void;
  readonly onMarkAllRead?: (() => void) | undefined;
  readonly onViewMore: () => void;
  readonly timeRange?: SessionTimeRange | undefined;
  readonly onTimeRangeChange?: ((range: SessionTimeRange) => void) | undefined;
  readonly loadingSessions?: boolean | undefined;
  readonly loadingMoreSessions?: boolean | undefined;
  readonly hasMoreSessions?: boolean | undefined;
  readonly loadedSessionCount?: number | undefined;
  readonly totalSessionCount?: number | undefined;
  readonly hiddenOlderSessionCount?: number | undefined;
  readonly onLoadMoreSessions?: (() => void) | undefined;
}

function pcTimeRangeLabel(range: SessionTimeRange, t: (en: string, zh: string) => string): string {
  switch (range) {
    case "1d":
      return t("1d", "近 1 天");
    case "3d":
      return t("3d", "近 3 天");
    case "7d":
      return t("7d", "近 7 天");
    case "all":
      return t("All", "全部");
  }
}

type SourceFilter = "all" | AllSessionSourceKind;

function formatCreatedTimestamp(iso: string | null | undefined, locale: "en" | "zh"): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const date = new Date(ms);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const localeTag = locale === "zh" ? "zh-CN" : "en-US";
  if (sameDay) {
    return date.toLocaleTimeString(localeTag, { hour: "2-digit", minute: "2-digit" });
  }
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleString(localeTag, {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const sessionStatusColors = {
  attention: "text-amber-700 dark:text-amber-300",
  unread: "text-emerald-700 dark:text-emerald-400",
  running: "text-sky-700 dark:text-sky-300",
  waiting: "text-muted-foreground",
  idle: "text-muted-foreground",
} satisfies Record<BotSidebarStatusKind, string>;

export function SessionStatusLabel({ item }: { readonly item: AllBotSessionItem }) {
  const t = useBotvisText();
  const labels = {
    attention: t("Needs action", "待处理"),
    unread: t("Unread", "未读"),
    running: t("Running", "处理中"),
    waiting: t("Waiting", "等待中"),
    idle: t("Read", "已读"),
  };
  const effectiveKind: BotSidebarStatusKind = item.needsConfirmation ? "attention" : item.status;
  const label = item.needsConfirmation ? t("To confirm", "待确认") : labels[item.status];
  return <SidebarStatusPill kind={effectiveKind} label={label} />;
}

export function SessionOwnerAvatar({
  item,
  showStatusDot = false,
}: {
  readonly item: AllBotSessionItem;
  readonly showStatusDot?: boolean | undefined;
}) {
  const effectiveStatus: BotSidebarStatusKind = item.needsConfirmation ? "attention" : item.status;
  return (
    <div className="relative mt-0.5 shrink-0">
      {item.bot ? (
        <BotvisBotAvatar
          avatar={item.bot.avatar}
          botId={item.bot.id}
          state={resolveBotCharacterState(item.bot)}
          size={30}
          storeApp={isStoreInstalledAiApp(item.bot)}
          decorative
        />
      ) : item.project ? (
        <div className="flex size-[30px] items-center justify-center rounded-lg border border-border/70 bg-muted/55">
          <ProjectFavicon project={item.project} className="size-4.5 shrink-0" />
        </div>
      ) : item.sourceKind === "schedule" ? (
        <div className="flex size-[30px] items-center justify-center rounded-lg border border-border/70 bg-muted/55 text-muted-foreground">
          <CalendarClockIcon className="size-4" />
        </div>
      ) : (
        <div className="flex size-[30px] items-center justify-center rounded-lg border border-border/70 bg-muted/55 text-muted-foreground">
          <FolderGit2Icon className="size-4" />
        </div>
      )}
      {showStatusDot && effectiveStatus === "running" ? (
        <BreathingStatusDot
          className="absolute -top-0.5 -right-0.5 size-2"
          dotClassName="bg-sky-500 ring-2 ring-sidebar"
          haloClassName="bg-sky-500/45"
        />
      ) : showStatusDot && effectiveStatus !== "idle" ? (
        <span
          aria-hidden="true"
          className={`absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2 ring-sidebar ${SIDEBAR_STATUS_DOT_CLASS[effectiveStatus]}`}
        />
      ) : null}
    </div>
  );
}

function SessionRow({
  item,
  fetchedReply,
  locale,
  t,
  onSelect,
}: {
  readonly item: AllBotSessionItem;
  readonly fetchedReply?: HydratedSessionReply | null | undefined;
  readonly locale: "en" | "zh";
  readonly t: (en: string, zh: string) => string;
  readonly onSelect: (item: AllBotSessionItem) => void;
}) {
  const showSeparateTitle =
    item.title.trim().length > 0 && item.title.trim() !== item.ownerName.trim();
  const effectiveReplyText = item.latestReplyText ?? fetchedReply?.text ?? null;
  const effectiveReplyRole = item.latestReplyText
    ? item.latestReplyRole
    : (fetchedReply?.role ?? null);
  const replyPreview = effectiveReplyText
    ? effectiveReplyRole === "user"
      ? `${t("You", "你")}: ${effectiveReplyText}`
      : effectiveReplyText
    : item.status === "running"
      ? t("Processing response...", "正在处理回复...")
      : item.status === "waiting"
        ? t("Waiting in queue...", "排队等待中...")
        : item.sourceKind === "project"
          ? item.thread?.branch
            ? t(`Project thread · ${item.thread.branch}`, `项目会话 · ${item.thread.branch}`)
            : t("Project thread · Click to open", "项目会话 · 点击查看详情")
          : item.sourceKind === "schedule"
            ? t("Scheduled task run · Click to inspect", "定时任务执行记录 · 点击查看详情")
            : t("No recent reply yet", "暂无最近回复");

  const createdLabel = formatCreatedTimestamp(item.createdAt, locale);
  const replyTimeIso = item.latestReplyAt ?? fetchedReply?.at ?? item.lastActivityAt;
  const relativeReplyTime = formatLocalizedRelativeTime(replyTimeIso, locale);

  return (
    <button
      type="button"
      data-botvis-all-session-row={item.id}
      data-session-source={item.sourceKind}
      data-session-bucket={item.bucket}
      data-session-status={item.status}
      onClick={() => onSelect(item)}
      className={`group flex w-full cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors ${
        item.status === "unread"
          ? "border-emerald-500/25 bg-emerald-500/[0.04] hover:border-emerald-500/45 hover:bg-emerald-500/[0.08]"
          : item.status === "attention"
            ? "border-amber-500/30 bg-amber-500/[0.05] hover:border-amber-500/50 hover:bg-amber-500/[0.09]"
            : item.status === "running"
              ? "border-sky-500/25 bg-sky-500/[0.03] hover:border-sky-500/45 hover:bg-sky-500/[0.07]"
              : "border-border/60 bg-card/40 hover:border-border hover:bg-accent/40"
      }`}
    >
      <SessionOwnerAvatar item={item} showStatusDot />

      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="max-w-[55%] truncate text-sm font-semibold text-foreground">
              {item.ownerName}
            </span>
            {showSeparateTitle ? (
              <>
                <span aria-hidden="true" className="shrink-0 text-muted-foreground/50">
                  ·
                </span>
                <span className="truncate text-xs text-foreground/85">{item.title}</span>
              </>
            ) : null}
            {item.sourceKind === "project" ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                <FolderGit2Icon className="size-2.5" />
                <span>{t("Project", "项目")}</span>
              </span>
            ) : item.isScheduled || item.sourceKind === "schedule" ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                <CalendarClockIcon className="size-2.5" />
                <span>{t("Scheduled", "定时")}</span>
              </span>
            ) : null}
            {item.isCurrent ? (
              <span className="shrink-0 rounded bg-accent px-1.5 py-0.5 text-[10px] font-medium text-foreground/80">
                {t("Current", "当前")}
              </span>
            ) : null}
          </div>
          <SessionStatusLabel item={item} />
        </div>

        <p
          className={`line-clamp-2 wrap-anywhere text-[13px] leading-5 ${
            item.status === "running"
              ? "text-sky-700/90 dark:text-sky-300/90"
              : item.status === "unread" || item.status === "attention"
                ? "text-foreground/85"
                : "text-muted-foreground"
          }`}
        >
          {replyPreview}
        </p>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          {createdLabel ? (
            <span className="inline-flex items-center gap-1">
              <ClockIcon className="size-2.5 shrink-0 opacity-75" />
              <span>
                {t("Created", "创建于")} {createdLabel}
              </span>
            </span>
          ) : null}
          {relativeReplyTime ? (
            <span>
              {t("Latest activity", "最近动态")} {relativeReplyTime}
            </span>
          ) : null}
        </div>
      </div>
    </button>
  );
}

function SectionGroup({
  title,
  count,
  hint,
  dotClassName,
  items,
  fetchedRepliesByConvId,
  locale,
  t,
  onSelectSession,
}: {
  readonly title: string;
  readonly count: number;
  readonly hint?: string | undefined;
  readonly dotClassName: string;
  readonly items: ReadonlyArray<AllBotSessionItem>;
  readonly fetchedRepliesByConvId: Readonly<Record<string, HydratedSessionReply | null>>;
  readonly locale: "en" | "zh";
  readonly t: (en: string, zh: string) => string;
  readonly onSelectSession: (item: AllBotSessionItem) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <span aria-hidden="true" className={`size-1.5 rounded-full ${dotClassName}`} />
          <span>{title}</span>
          <span className="font-mono text-[10.5px] tabular-nums opacity-75">{count}</span>
        </div>
        {hint ? <span className="text-[10.5px] text-muted-foreground/75">{hint}</span> : null}
      </div>
      <div className="space-y-1.5">
        {items.map((item) => (
          <SessionRow
            key={item.id}
            item={item}
            fetchedReply={
              item.conversationId ? fetchedRepliesByConvId[item.conversationId] : undefined
            }
            locale={locale}
            t={t}
            onSelect={onSelectSession}
          />
        ))}
      </div>
    </section>
  );
}

export function BotAllSessionsDialog({
  open,
  onOpenChange,
  model,
  onSelectSession,
  onMarkAllRead,
  onViewMore,
  timeRange,
  onTimeRangeChange,
  loadingSessions,
  loadingMoreSessions,
  hasMoreSessions,
  loadedSessionCount,
  totalSessionCount,
  hiddenOlderSessionCount,
  onLoadMoreSessions,
}: BotAllSessionsDialogProps) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [fetchedRepliesByConvId, setFetchedRepliesByConvId] = useState<
    Readonly<Record<string, HydratedSessionReply | null>>
  >({});

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && sourceFilter !== "all") {
      setSourceFilter("all");
    }
    onOpenChange(nextOpen);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lazily loads latest reply previews for visible Bot conversations when connected to an older server without conversation preview fields
  useEffect(() => {
    if (!open) return;
    const missingIds = model.items
      .filter(
        (item): item is AllBotSessionItem & { readonly conversationId: string } =>
          item.conversationId !== null &&
          item.latestReplyText === null &&
          !(item.conversationId in fetchedRepliesByConvId),
      )
      .map((item) => item.conversationId);
    if (missingIds.length === 0) return;

    let cancelled = false;
    void Promise.all(
      missingIds.map(async (conversationId) => {
        try {
          const timeline = await api.getConversationTimeline(conversationId);
          for (let i = timeline.length - 1; i >= 0; i -= 1) {
            const msg = timeline[i];
            if (!msg || msg.kind === "status" || msg.kind === "handoff_event") continue;
            const text = formatSidebarPreviewText(msg.content);
            if (!text) continue;
            const role: "assistant" | "user" | "system" =
              msg.senderType === "user"
                ? "user"
                : msg.senderType === "system"
                  ? "system"
                  : "assistant";
            return [conversationId, { text, role, at: msg.createdAt }] as const;
          }
          return [conversationId, null] as const;
        } catch {
          return [conversationId, null] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setFetchedRepliesByConvId((prev) => {
        const next = { ...prev };
        for (const [id, reply] of entries) {
          next[id] = reply;
        }
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [api, fetchedRepliesByConvId, model.items, open]);

  const visibleUnread = useMemo(
    () =>
      sourceFilter === "all"
        ? model.unreadItems
        : model.unreadItems.filter((item) => item.sourceKind === sourceFilter),
    [model.unreadItems, sourceFilter],
  );
  const visibleProcessing = useMemo(
    () =>
      sourceFilter === "all"
        ? model.processingItems
        : model.processingItems.filter((item) => item.sourceKind === sourceFilter),
    [model.processingItems, sourceFilter],
  );
  const visibleRead = useMemo(
    () =>
      sourceFilter === "all"
        ? model.readItems
        : model.recentReadItems
            .filter((item) => item.sourceKind === sourceFilter)
            .slice(0, ALL_SESSIONS_READ_LIMIT),
    [model.readItems, model.recentReadItems, sourceFilter],
  );

  const activeSourceTypesCount =
    (model.sourceCounts.bot > 0 ? 1 : 0) +
    (model.sourceCounts.project > 0 ? 1 : 0) +
    (model.sourceCounts.schedule > 0 ? 1 : 0);

  const hasAttention = visibleUnread.some((item) => item.status === "attention");
  const totalVisible = visibleUnread.length + visibleProcessing.length + visibleRead.length;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-4xl xl:max-w-5xl" data-botvis-all-sessions-dialog="">
        <DialogHeader>
          <div className="flex items-center gap-2 pr-6">
            <MessagesSquareIcon className="size-4 text-muted-foreground" />
            <DialogTitle>{t("Recent Sessions", "最近会话")}</DialogTitle>
          </div>
          <DialogDescription>
            {t(
              "Unified recent sessions across Bots, projects, and scheduled tasks: unread first, processing next, then up to 7 recently read.",
              "汇总 Bot、项目与定时任务的待处理、未读和进行中会话，以及最近 7 条已读会话。",
            )}
          </DialogDescription>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            {activeSourceTypesCount > 1 ? (
              <div
                className="flex flex-wrap items-center gap-1.5"
                data-botvis-all-sessions-filters=""
              >
                {(
                  [
                    { id: "all", label: t("All", "全部"), count: model.items.length },
                    { id: "bot", label: t("Bots", "Bot"), count: model.sourceCounts.bot },
                    {
                      id: "project",
                      label: t("Projects", "项目"),
                      count: model.sourceCounts.project,
                    },
                    {
                      id: "schedule",
                      label: t("Scheduled", "定时任务"),
                      count: model.sourceCounts.schedule,
                    },
                  ] as const
                )
                  .filter((tab) => tab.id === "all" || tab.count > 0)
                  .map((tab) => {
                    const selected = sourceFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setSourceFilter(tab.id)}
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          selected
                            ? "bg-foreground text-background"
                            : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground"
                        }`}
                      >
                        <span>{tab.label}</span>
                        <span className="font-mono text-[10px] tabular-nums opacity-75">
                          {tab.count}
                        </span>
                      </button>
                    );
                  })}
              </div>
            ) : (
              <div />
            )}

            {timeRange && onTimeRangeChange ? (
              <div
                className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/40 p-0.5"
                data-botvis-all-sessions-time-range=""
              >
                <ClockIcon className="ml-1.5 size-3 text-muted-foreground" />
                {SESSION_TIME_RANGE_OPTIONS.map((option) => {
                  const selected = timeRange === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => onTimeRangeChange(option.value)}
                      className={`cursor-pointer rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                        selected
                          ? "bg-foreground text-background"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {pcTimeRangeLabel(option.value, t)}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </DialogHeader>

        <DialogPanel className="max-h-[60vh] space-y-4 overflow-y-auto pt-2">
          {loadingSessions && totalVisible === 0 ? (
            <div className="py-12 text-center text-xs text-muted-foreground">
              {t("Loading sessions…", "正在加载会话…")}
            </div>
          ) : totalVisible === 0 ? (
            <div className="py-12 text-center text-xs text-muted-foreground">
              {t("No recent sessions right now.", "当前暂无正在对话或执行中的会话。")}
            </div>
          ) : (
            <>
              <SectionGroup
                title={
                  hasAttention
                    ? t("Unread & Needs Action", "待处理与未读")
                    : t("Completed · Unread", "已处理未读")
                }
                count={visibleUnread.length}
                dotClassName={hasAttention ? "bg-amber-500" : "bg-emerald-500"}
                items={visibleUnread}
                fetchedRepliesByConvId={fetchedRepliesByConvId}
                locale={locale}
                t={t}
                onSelectSession={onSelectSession}
              />

              <SectionGroup
                title={t("Processing", "处理中")}
                count={visibleProcessing.length}
                dotClassName="bg-sky-500"
                items={visibleProcessing}
                fetchedRepliesByConvId={fetchedRepliesByConvId}
                locale={locale}
                t={t}
                onSelectSession={onSelectSession}
              />

              <SectionGroup
                title={t("Recently Read", "最近已读")}
                count={visibleRead.length}
                hint={
                  sourceFilter === "all" && model.hiddenReadCount > 0
                    ? t(
                        `Showing up to ${ALL_SESSIONS_READ_LIMIT} · ${model.hiddenReadCount} older hidden`,
                        `最多显示 ${ALL_SESSIONS_READ_LIMIT} 条，已隐藏其余 ${model.hiddenReadCount} 条`,
                      )
                    : undefined
                }
                dotClassName="bg-muted-foreground/50"
                items={visibleRead}
                fetchedRepliesByConvId={fetchedRepliesByConvId}
                locale={locale}
                t={t}
                onSelectSession={onSelectSession}
              />

              {hasMoreSessions && onLoadMoreSessions ? (
                <div className="flex justify-center pt-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={loadingMoreSessions}
                    onClick={onLoadMoreSessions}
                  >
                    {loadingMoreSessions
                      ? t("Loading more…", "加载更多中…")
                      : loadedSessionCount !== undefined && totalSessionCount !== undefined
                        ? t(
                            `Load more (${loadedSessionCount}/${totalSessionCount})`,
                            `加载更多（${loadedSessionCount}/${totalSessionCount}）`,
                          )
                        : t("Load more", "加载更多")}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </DialogPanel>

        <DialogFooter className="items-center justify-between sm:justify-between">
          <div className="text-[11px] text-muted-foreground">
            {(hiddenOlderSessionCount ?? 0) > 0
              ? t(
                  `${hiddenOlderSessionCount} older sessions outside time range`,
                  `已隐藏时间范围外 ${hiddenOlderSessionCount} 条较早会话`,
                )
              : model.hiddenReadCount > 0
                ? t(
                    `${model.hiddenReadCount} older read sessions hidden by default`,
                    `其余 ${model.hiddenReadCount} 条较早的已读会话已默认隐藏`,
                  )
                : t(
                    "Click any session to jump directly into its conversation.",
                    "点击任意会话即可直接跳转查看。",
                  )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {model.unreadOnlyCount > 0 && onMarkAllRead ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                data-botvis-all-sessions-mark-all-read=""
                onClick={onMarkAllRead}
              >
                <CheckCheckIcon className="size-3.5" />
                <span>{t("Mark all read", "一键已读")}</span>
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-botvis-all-sessions-view-more=""
              onClick={onViewMore}
            >
              <span>{t("View More", "查看更多")}</span>
              <ArrowUpRightIcon className="size-3.5" />
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function BotAllSessionsDialogHost() {
  const { allSessionsDialogOpen } = useBotvisStore();
  const {
    model,
    markAllRead,
    selectSession,
    viewMore,
    timeRange,
    setTimeRange,
    loadingSessions,
    loadingMoreSessions,
    hasMoreSessions,
    loadedSessionCount,
    totalSessionCount,
    hiddenOlderSessionCount,
    loadMoreSessions,
  } = useAllUnifiedSessions("dialog", { dialogOpen: allSessionsDialogOpen });

  return (
    <BotAllSessionsDialog
      open={allSessionsDialogOpen}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          openBotvisAllSessionsDialog();
        } else {
          closeBotvisAllSessionsDialog();
        }
      }}
      model={model}
      onSelectSession={(item) => {
        void selectSession(item);
      }}
      onMarkAllRead={() => void markAllRead()}
      onViewMore={viewMore}
      timeRange={timeRange}
      onTimeRangeChange={setTimeRange}
      loadingSessions={loadingSessions}
      loadingMoreSessions={loadingMoreSessions}
      hasMoreSessions={hasMoreSessions}
      loadedSessionCount={loadedSessionCount}
      totalSessionCount={totalSessionCount}
      hiddenOlderSessionCount={hiddenOlderSessionCount}
      onLoadMoreSessions={loadMoreSessions}
    />
  );
}
