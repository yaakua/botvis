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
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FolderGit2Icon,
  HistoryIcon,
  SearchIcon,
  WifiOffIcon,
  XIcon,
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
import { useEnvironments } from "~/state/environments";

import {
  closeBotvisAllSessionsDialog,
  openBotvisAllSessionsDialog,
  useBotvisApi,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { formatLocalizedRelativeTime } from "../sorting.ts";
import {
  type AllBotSessionItem,
  type AllBotSessionsModel,
  type AllSessionSourceKind,
  type HydratedSessionReply,
} from "./BotAllSessionsDialog.logic.ts";
import type { SidebarTaskRunItem } from "./BotvisTasksSidebarSection.logic.ts";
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
  readonly onRetryLoadSessions?: (() => void) | undefined;
  readonly serverQuerySupported?: boolean | undefined;
  readonly taskRuns?: ReadonlyArray<SidebarTaskRunItem> | undefined;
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
          className="absolute -top-0.5 -right-0.5 z-10 size-2"
          dotClassName="bg-sky-500 ring-2 ring-sidebar"
          haloClassName="bg-sky-500/45"
        />
      ) : showStatusDot && effectiveStatus !== "idle" ? (
        <span
          aria-hidden="true"
          className={`absolute -top-0.5 -right-0.5 z-10 size-2 rounded-full ring-2 ring-sidebar ${SIDEBAR_STATUS_DOT_CLASS[effectiveStatus]}`}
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
  onRetryLoadSessions,
  serverQuerySupported,
  taskRuns = [],
}: BotAllSessionsDialogProps) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const { sseStatus } = useBotvisStore();
  const { environments } = useEnvironments();
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedEnvId, setSelectedEnvId] = useState<string>("all");
  const [selectedProjectId, setSelectedProjectId] = useState<string>("all");
  const [selectedBotId, setSelectedBotId] = useState<string>("all");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [expandedScheduleKeys, setExpandedScheduleKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [fetchedRepliesByConvId, setFetchedRepliesByConvId] = useState<
    Readonly<Record<string, HydratedSessionReply | null>>
  >({});

  const handleOpenChange = (nextOpen: boolean) => {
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

  const projectOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of model.items) {
      if (item.project) {
        map.set(item.project.id, item.project.title || item.project.id);
      } else if (item.thread?.projectId) {
        map.set(item.thread.projectId, item.ownerName);
      }
    }
    return Array.from(map, ([id, name]) => ({ id, name })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }, [model.items]);

  const botOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of model.items) {
      if (item.botId && item.bot) {
        map.set(item.botId, item.bot.name);
      }
    }
    for (const run of taskRuns) {
      if (run.botId && run.botName) {
        map.set(run.botId, run.botName);
      }
    }
    return Array.from(map, ([id, name]) => ({ id, name })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }, [model.items, taskRuns]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const matchesFilters = useMemo(() => {
    return (item: AllBotSessionItem): boolean => {
      if (!includeArchived && (item.conversation?.archivedAt || item.thread?.archivedAt)) {
        return false;
      }
      if (sourceFilter !== "all" && item.sourceKind !== sourceFilter) return false;
      if (selectedEnvId !== "all") {
        const envId = item.thread?.environmentId ?? item.taskRun?.environmentId ?? null;
        if (envId !== selectedEnvId) return false;
      }
      if (selectedProjectId !== "all") {
        const projId = item.project?.id ?? item.thread?.projectId ?? item.conversation?.projectId;
        if (projId !== selectedProjectId) return false;
      }
      if (selectedBotId !== "all") {
        if (item.botId !== selectedBotId) return false;
      }
      if (normalizedQuery) {
        const hay = [
          item.title,
          item.ownerName,
          item.latestReplyText,
          item.project?.title,
          item.bot?.name,
          item.taskRun?.scheduleName,
        ]
          .filter((v): v is string => Boolean(v))
          .join(" ")
          .toLowerCase();
        if (!hay.includes(normalizedQuery)) return false;
      }
      return true;
    };
  }, [
    includeArchived,
    normalizedQuery,
    selectedBotId,
    selectedEnvId,
    selectedProjectId,
    sourceFilter,
  ]);

  const visibleUnread = useMemo(
    () => model.unreadItems.filter(matchesFilters),
    [matchesFilters, model.unreadItems],
  );
  const visibleProcessing = useMemo(
    () => model.processingItems.filter(matchesFilters),
    [matchesFilters, model.processingItems],
  );
  const visibleRead = useMemo(
    () => model.readItems.filter(matchesFilters),
    [matchesFilters, model.readItems],
  );

  // Fold recurring completed scheduled execution records by schedule (while leaving active/failed uncollapsed).
  const foldedHistoryRuns = useMemo(() => {
    if (sourceFilter !== "all" && sourceFilter !== "schedule") return [];
    const bySchedule = new Map<string, SidebarTaskRunItem[]>();
    for (const run of taskRuns) {
      if (selectedEnvId !== "all" && run.environmentId !== selectedEnvId) continue;
      if (selectedBotId !== "all" && run.botId !== selectedBotId) continue;
      if (normalizedQuery) {
        const hay = [run.scheduleName, run.botName, run.summary, run.error]
          .filter((v): v is string => Boolean(v))
          .join(" ")
          .toLowerCase();
        if (!hay.includes(normalizedQuery)) continue;
      }
      const key = `${run.environmentId ?? ""}:${run.scheduleId}`;
      const list = bySchedule.get(key);
      if (list) list.push(run);
      else bySchedule.set(key, [run]);
    }
    return Array.from(bySchedule.entries()).map(([key, runs]) => {
      const sorted = [...runs].sort(
        (a, b) => Date.parse(b.scheduledAt) - Date.parse(a.scheduledAt),
      );
      return {
        key,
        scheduleId: sorted[0]!.scheduleId,
        scheduleName: sorted[0]!.scheduleName,
        botName: sorted[0]!.botName,
        latest: sorted[0]!,
        runs: sorted,
      };
    });
  }, [normalizedQuery, selectedBotId, selectedEnvId, sourceFilter, taskRuns]);

  const hasAttention = visibleUnread.some((item) => item.status === "attention");
  const totalVisible =
    visibleUnread.length + visibleProcessing.length + visibleRead.length + foldedHistoryRuns.length;

  const hasActiveHistoryFilters =
    sourceFilter !== "all" ||
    searchQuery.trim().length > 0 ||
    selectedEnvId !== "all" ||
    selectedProjectId !== "all" ||
    selectedBotId !== "all" ||
    includeArchived;

  const clearHistoryFilters = () => {
    setSourceFilter("all");
    setSearchQuery("");
    setSelectedEnvId("all");
    setSelectedProjectId("all");
    setSelectedBotId("all");
    setIncludeArchived(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-4xl xl:max-w-5xl" data-botvis-all-sessions-dialog="">
        <DialogHeader>
          <div className="flex items-center gap-2 pr-6">
            <HistoryIcon className="size-4 text-muted-foreground" />
            <DialogTitle>{t("All Sessions", "所有会话")}</DialogTitle>
            {sseStatus === "offline" ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-200">
                <WifiOffIcon className="size-2.5" />
                <span>{t("Offline · Showing cached list", "已离线 · 显示上次列表")}</span>
              </span>
            ) : null}
          </div>
          <DialogDescription>
            {t(
              "Search and filter conversations, tasks, and scheduled execution records across Bots and projects.",
              "按关键词、时间、项目、Bot 与来源检索所有历史会话与定时执行记录（仅匹配标题、名称与已加载摘要）。",
            )}
          </DialogDescription>

          {/* Search input */}
          <div className="relative pt-2">
            <SearchIcon
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={t(
                "Search title, project, Bot, or schedule name",
                "搜索会话标题、项目、Bot 或定时计划名",
              )}
              aria-label={t("Search all sessions", "搜索所有会话")}
              className="h-8 w-full rounded-lg border border-border bg-background pr-7 pl-8 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
            />
            {searchQuery.length > 0 ? (
              <button
                type="button"
                aria-label={t("Clear search", "清空搜索")}
                onClick={() => setSearchQuery("")}
                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <XIcon className="size-3" />
              </button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div
              className="flex flex-wrap items-center gap-1.5"
              data-botvis-all-sessions-filters=""
            >
              {(
                [
                  { id: "all", label: t("All", "全部") },
                  { id: "bot", label: t("Chats", "对话") },
                  { id: "project", label: t("Projects", "项目") },
                  { id: "schedule", label: t("Schedules", "定时任务") },
                ] as const
              ).map((tab) => {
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
                  </button>
                );
              })}

              {environments.length > 1 ? (
                <select
                  aria-label={t("Filter by environment", "按环境筛选")}
                  value={selectedEnvId}
                  onChange={(e) => setSelectedEnvId(e.target.value)}
                  className="h-7 rounded-md border border-border bg-background px-2 text-[11px] text-foreground"
                >
                  <option value="all">{t("All environments", "全部环境")}</option>
                  {environments.map((env) => (
                    <option key={env.environmentId} value={String(env.environmentId)}>
                      {env.label || env.environmentId}
                    </option>
                  ))}
                </select>
              ) : null}

              {projectOptions.length > 0 ? (
                <select
                  aria-label={t("Filter by project", "按项目筛选")}
                  value={selectedProjectId}
                  onChange={(e) => setSelectedProjectId(e.target.value)}
                  className="h-7 rounded-md border border-border bg-background px-2 text-[11px] text-foreground"
                >
                  <option value="all">{t("All projects", "全部项目")}</option>
                  {projectOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.name}
                    </option>
                  ))}
                </select>
              ) : null}

              {botOptions.length > 0 ? (
                <select
                  aria-label={t("Filter by Bot", "按 Bot 筛选")}
                  value={selectedBotId}
                  onChange={(e) => setSelectedBotId(e.target.value)}
                  className="h-7 rounded-md border border-border bg-background px-2 text-[11px] text-foreground"
                >
                  <option value="all">{t("All Bots", "全部 Bot")}</option>
                  {botOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.name}
                    </option>
                  ))}
                </select>
              ) : null}

              <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border/70 px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground">
                <input
                  type="checkbox"
                  checked={includeArchived}
                  onChange={(e) => setIncludeArchived(e.target.checked)}
                  className="size-3"
                />
                <span>{t("Include archived", "包含归档")}</span>
              </label>
            </div>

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
            <div className="space-y-2.5 py-12 text-center text-xs text-muted-foreground">
              <p>
                {t(
                  "No sessions match your current filters.",
                  "没有找到符合当前条件的会话或执行记录。",
                )}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {hasActiveHistoryFilters ? (
                  <Button type="button" size="xs" variant="outline" onClick={clearHistoryFilters}>
                    {t("Clear filters", "清除筛选")}
                  </Button>
                ) : null}
                {timeRange && timeRange !== "all" && onTimeRangeChange ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => onTimeRangeChange("all")}
                  >
                    {t("Expand to all time", "扩大到全部时间")}
                  </Button>
                ) : null}
                {sseStatus === "offline" && onRetryLoadSessions ? (
                  <Button type="button" size="xs" variant="outline" onClick={onRetryLoadSessions}>
                    {t("Retry", "重试")}
                  </Button>
                ) : null}
              </div>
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
                title={t("History", "历史会话")}
                count={visibleRead.length}
                dotClassName="bg-muted-foreground/50"
                items={visibleRead}
                fetchedRepliesByConvId={fetchedRepliesByConvId}
                locale={locale}
                t={t}
                onSelectSession={onSelectSession}
              />

              {foldedHistoryRuns.length > 0 ? (
                <section className="space-y-1.5">
                  <div className="flex items-center gap-1.5 px-0.5 text-xs font-semibold text-muted-foreground">
                    <CalendarClockIcon className="size-3.5" />
                    <span>{t("Scheduled Execution Records", "定时执行记录（按计划折叠）")}</span>
                    <span className="font-mono text-[10.5px] tabular-nums opacity-75">
                      {foldedHistoryRuns.length}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {foldedHistoryRuns.map((group) => {
                      const isExpanded = expandedScheduleKeys.has(group.key);
                      const toggle = () =>
                        setExpandedScheduleKeys((prev) => {
                          const next = new Set(prev);
                          if (next.has(group.key)) next.delete(group.key);
                          else next.add(group.key);
                          return next;
                        });
                      return (
                        <div
                          key={group.key}
                          className="overflow-hidden rounded-xl border border-border/60 bg-card/40"
                        >
                          <button
                            type="button"
                            onClick={toggle}
                            className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-xs hover:bg-accent/40"
                          >
                            {isExpanded ? (
                              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                            ) : (
                              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                            )}
                            <span className="truncate font-semibold text-foreground">
                              {group.scheduleName}
                            </span>
                            {group.botName ? (
                              <span className="truncate text-[11px] text-muted-foreground">
                                {group.botName}
                              </span>
                            ) : null}
                            <span className="ml-auto shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground tabular-nums">
                              {t(`${group.runs.length} runs`, `${group.runs.length} 次执行`)}
                            </span>
                          </button>
                          {isExpanded ? (
                            <div className="divide-y divide-border/50 border-t border-border/50">
                              {group.runs.map((run) => (
                                <div
                                  key={run.key}
                                  className="flex items-center justify-between gap-2 px-4 py-2 text-xs"
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2">
                                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                        {t("Run record", "执行记录")}
                                      </span>
                                      <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                                        {formatCreatedTimestamp(run.scheduledAt, locale)}
                                      </span>
                                      <span className="text-[11px] text-foreground/80">
                                        {run.status}
                                      </span>
                                    </div>
                                    {run.summary || run.error ? (
                                      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                                        {run.error || run.summary}
                                      </p>
                                    ) : null}
                                  </div>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost"
                                    onClick={() =>
                                      onSelectSession({
                                        id: `sched:${run.key}`,
                                        sourceKind: "schedule",
                                        conversationId: run.conversationId,
                                        conversation: null,
                                        botId: run.botId,
                                        bot: null,
                                        project: null,
                                        thread: null,
                                        taskRun: run,
                                        ownerName: run.botName ?? run.scheduleName,
                                        title: run.scheduleName,
                                        status: run.status === "failed" ? "attention" : "idle",
                                        bucket: run.status === "failed" ? "unread" : "read",
                                        isCurrent: false,
                                        isScheduled: true,
                                        createdAt: run.scheduledAt,
                                        lastActivityAt:
                                          run.completedAt ?? run.startedAt ?? run.scheduledAt,
                                        latestReplyText: run.error ?? run.summary ?? null,
                                        latestReplyRole: "assistant",
                                        latestReplyAt:
                                          run.completedAt ?? run.startedAt ?? run.scheduledAt,
                                      })
                                    }
                                  >
                                    {t("Open", "查看")}
                                  </Button>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              {hasMoreSessions && onLoadMoreSessions ? (
                <div className="flex flex-col items-center gap-1 pt-1">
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
                  {normalizedQuery ? (
                    <span className="text-[10.5px] text-muted-foreground">
                      {t("Searching loaded items only", "仅搜索已加载内容")}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </DialogPanel>

        <DialogFooter className="items-center justify-between sm:justify-between">
          <div className="text-[11px] text-muted-foreground">
            {loadedSessionCount !== undefined && totalSessionCount !== undefined
              ? t(
                  `Loaded ${loadedSessionCount} of ${totalSessionCount}${serverQuerySupported === false ? " (local snapshot)" : ""}`,
                  `已加载 ${loadedSessionCount} / 共 ${totalSessionCount} 条${serverQuerySupported === false ? "（仅搜索已加载内容）" : ""}`,
                )
              : (hiddenOlderSessionCount ?? 0) > 0
                ? t(
                    `${hiddenOlderSessionCount} older sessions outside time range`,
                    `已隐藏时间范围外 ${hiddenOlderSessionCount} 条较早会话`,
                  )
                : t(
                    "Click any session or record to open it directly.",
                    "点击任意会话或执行记录即可直接打开。",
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
              <span>{t("Execution Records", "查看执行记录")}</span>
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
    retryLoadSessions,
    serverQuerySupported,
    taskRuns,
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
      onRetryLoadSessions={retryLoadSessions}
      serverQuerySupported={serverQuerySupported}
      taskRuns={taskRuns}
    />
  );
}
