import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { Conversation } from "@botvis/contracts";
import { isDevLocalAiApp, isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import {
  ALL_SESSIONS_DEFAULT_PAGE_SIZE,
  ALL_SESSIONS_PAGE_SIZE_OPTIONS,
  buildPaginationRange,
  queryAllSessionsPage,
  type AllSessionsArchiveMode,
  type AllSessionsOwnerFilter,
  type AllSessionsSortBy,
  type AllSessionsSourceFilter,
  type AllSessionsStatusFilter,
  type AllSessionsTimeRange,
  type SessionCenterItem,
} from "@t3tools/client-runtime/state/session-center";
import {
  appendSessionQueryPage,
  presentQueriedThreadSessions,
} from "@t3tools/client-runtime/state/session-query";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isBotvisInternalThread,
  isListedThread,
} from "@t3tools/client-runtime/state/workspace-badges";
import type { OrchestrationV2ThreadSessionsCursor } from "@t3tools/contracts";
import {
  ArchiveIcon,
  ArrowUpRightIcon,
  BotIcon,
  CalendarClockIcon,
  CheckCheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  FolderGit2Icon,
  FolderIcon,
  HistoryIcon,
  ImageIcon,
  ListTodoIcon,
  MessagesSquareIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  WifiOffIcon,
  XIcon,
} from "lucide-react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { Button } from "~/components/ui/button";
import { SlidingTabIndicator } from "~/components/ui/motion";
import { cn } from "~/lib/utils";
import { useServerConfigs } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useAtomCommand } from "~/state/use-atom-command";

import { BotvisBotAvatar } from "../components/BotvisBotAvatar.tsx";
import { BotvisShell } from "../components/BotvisShell.tsx";
import { SidebarStatusPill } from "../components/StatusBadges.tsx";
import { isInternalBotvisChatProject } from "../components/projectIdentity.logic.ts";
import { useSessionCenterModel } from "../components/useSessionCenterModel.ts";
import {
  setBotvisSettingsOpen,
  setBotvisWorkspaceMode,
  useBotvisApi,
  useBotvisEnvironmentId,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { conversationIdForHostThread } from "../scheduledTasksAdapter.ts";
import { formatLocalizedRelativeTime } from "../sorting.ts";
import {
  buildAllSessionsRouteSearch,
  parseAllSessionsRouteSearch,
  type ParsedAllSessionsRouteState,
} from "./allSessionsRoute.ts";

const SERVER_THREAD_PAGE_LIMIT = 100;

function formatExactTimestamp(iso: string | null | undefined, locale: "en" | "zh"): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const date = new Date(ms);
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleString(locale === "zh" ? "zh-CN" : "en-US", {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function AllSessionStatusBadge({
  item,
  t,
}: {
  readonly item: SessionCenterItem;
  readonly t: (en: string, zh: string) => string;
}) {
  if (item.status === "attention") {
    const label =
      item.pendingActionCount > 1
        ? t(`${item.pendingActionCount} actions`, `${item.pendingActionCount} 项待处理`)
        : t("Needs action", "待处理");
    return <SidebarStatusPill kind="attention" label={label} />;
  }
  if (item.status === "running") {
    return <SidebarStatusPill kind="running" label={t("Running", "处理中")} />;
  }
  if (item.status === "unread" && !item.isSilent) {
    return <SidebarStatusPill kind="unread" label={t("Unread", "未读")} />;
  }
  if (item.status === "waiting") {
    return <SidebarStatusPill kind="waiting" label={t("Queued", "排队中")} />;
  }
  return (
    <span className="inline-flex shrink-0 items-center rounded-md bg-muted/70 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
      {t("Read", "已读")}
    </span>
  );
}

function AllSessionListRow({
  item,
  identityFor,
  locale,
  t,
  onSelect,
}: {
  readonly item: SessionCenterItem;
  readonly identityFor: ReturnType<typeof useSessionCenterModel>["identityFor"];
  readonly locale: "en" | "zh";
  readonly t: (en: string, zh: string) => string;
  readonly onSelect: (item: SessionCenterItem) => void;
}) {
  const identity = identityFor(item);
  const relativeTime = formatLocalizedRelativeTime(item.lastActivityAt, locale);
  const exactTime = formatExactTimestamp(item.lastActivityAt, locale);

  const sourceLabel =
    item.sourceKind === "schedule"
      ? t("Schedule", "定时")
      : item.sourceKind === "task"
        ? t("Task", "任务")
        : t("Chat", "对话");
  const ownerLabel =
    item.ownerKind === "bot"
      ? t("Bot", "Bot")
      : item.ownerKind === "project"
        ? t("Project", "项目")
        : item.ownerKind === "task"
          ? t("Task", "任务")
          : t("Schedule", "定时");

  const metaParts: string[] = [];
  if (item.botName) metaParts.push(item.botName);
  if (item.isCrossProject) {
    metaParts.push(
      item.linkedProjectNames && item.linkedProjectNames.length > 0
        ? `${t("Cross-project", "跨项目")} (${item.linkedProjectNames.join(", ")})`
        : t("Cross-project", "跨项目"),
    );
  } else if (item.projectName) {
    metaParts.push(item.projectName);
  }
  if (item.environmentLabel) {
    metaParts.push(item.environmentLabel);
  }

  return (
    <button
      type="button"
      data-all-session-row={item.id}
      data-session-source={item.sourceKind}
      data-session-owner={item.ownerKind}
      data-session-status={item.status}
      onClick={() => onSelect(item)}
      className={cn(
        "group flex w-full cursor-pointer items-start gap-3 px-4 py-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        item.status === "attention"
          ? "bg-amber-500/[0.04] hover:bg-amber-500/[0.08]"
          : item.status === "running"
            ? "bg-sky-500/[0.03] hover:bg-sky-500/[0.07]"
            : item.status === "unread" && !item.isSilent
              ? "bg-emerald-500/[0.04] hover:bg-emerald-500/[0.08]"
              : "bg-card hover:bg-accent/45",
      )}
    >
      <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/45 text-muted-foreground">
        {identity?.bot ? (
          <BotvisBotAvatar
            botId={identity.bot.id}
            avatar={identity.bot.avatar}
            state="idle"
            size={28}
            decorative
            devApp={isDevLocalAiApp(identity.bot)}
            storeApp={isStoreInstalledAiApp(identity.bot)}
          />
        ) : identity?.project?.rawEnvironmentProject ? (
          <ProjectFavicon project={identity.project.rawEnvironmentProject} className="size-4.5" />
        ) : item.sourceKind === "schedule" ? (
          <CalendarClockIcon className="size-4" />
        ) : item.sourceKind === "task" ? (
          <ListTodoIcon className="size-4" />
        ) : item.projectName && !item.botId ? (
          <FolderIcon className="size-4" />
        ) : (
          <MessagesSquareIcon className="size-4" />
        )}
      </div>

      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate text-[13.5px] font-semibold text-foreground">
              {item.title}
            </span>
            <span className="inline-flex shrink-0 items-center rounded bg-muted/80 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              {sourceLabel}
            </span>
            {ownerLabel !== sourceLabel ? (
              <span className="inline-flex shrink-0 items-center rounded border border-border/70 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {ownerLabel}
              </span>
            ) : null}
            {item.isArchived ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                <ArchiveIcon className="size-2.5" />
                <span>{t("Archived", "已归档")}</span>
              </span>
            ) : null}
            {item.isCurrent ? (
              <span className="inline-flex shrink-0 items-center rounded bg-primary/12 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                {t("Current", "当前")}
              </span>
            ) : null}
          </div>
          <AllSessionStatusBadge item={item} t={t} />
        </div>

        {item.previewText || item.errorText ? (
          <p
            className={cn(
              "line-clamp-2 wrap-anywhere text-[12.5px] leading-5",
              item.errorText
                ? "text-amber-700 dark:text-amber-300"
                : item.status === "running"
                  ? "text-sky-700/90 dark:text-sky-300/90"
                  : "text-muted-foreground",
            )}
          >
            {item.errorText || item.previewText}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-0.5 text-[11px] text-muted-foreground">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            {metaParts.length > 0 ? (
              <span className="truncate">{metaParts.join(" · ")}</span>
            ) : (
              <span>{t("General session", "通用会话")}</span>
            )}
            {item.projectPath ? (
              <span className="hidden truncate font-mono text-[10.5px] opacity-70 lg:inline">
                {item.projectPath}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2 tabular-nums">
            {exactTime ? (
              <span className="inline-flex items-center gap-1">
                <ClockIcon className="size-3 opacity-70" />
                <span>{exactTime}</span>
              </span>
            ) : null}
            {relativeTime ? <span className="opacity-75">({relativeTime})</span> : null}
          </div>
        </div>
      </div>
    </button>
  );
}

export function BotvisAllSessionsContent({ embedded = false }: { readonly embedded?: boolean }) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const locationSearchStr = useLocation({ select: (location) => location.searchStr });
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const activeEnvironmentId = useBotvisEnvironmentId();
  const serverConfigs = useServerConfigs();
  const model = useSessionCenterModel();
  const queryThreadSessionsCommand = useAtomCommand(orchestrationEnvironment.queryThreadSessions, {
    reportFailure: false,
  });

  const routeState = useMemo(
    () =>
      embedded ? parseAllSessionsRouteSearch("") : parseAllSessionsRouteSearch(locationSearchStr),
    [embedded, locationSearchStr],
  );
  const [embeddedFilterState, setEmbeddedFilterState] =
    useState<ParsedAllSessionsRouteState>(routeState);
  const filterState = embedded ? embeddedFilterState : routeState;
  const [jumpInput, setJumpInput] = useState("");

  const updateRouteAndFilter = useCallback(
    (patch: Partial<ParsedAllSessionsRouteState>, options?: { readonly resetPage?: boolean }) => {
      if (embedded) {
        setEmbeddedFilterState((prev) => ({
          ...prev,
          ...patch,
          page: options?.resetPage ? 1 : (patch.page ?? prev.page),
        }));
        return;
      }
      const next: ParsedAllSessionsRouteState = {
        ...routeState,
        ...patch,
        page: options?.resetPage ? 1 : (patch.page ?? routeState.page),
      };
      const searchRecord = buildAllSessionsRouteSearch({
        query: next.query,
        status: next.status,
        source: next.source,
        owner: next.owner,
        projectScope: next.projectScope,
        environmentId: next.environmentId || undefined,
        projectKey: next.projectKey || undefined,
        projectId: next.projectId || undefined,
        botId: next.botId || undefined,
        timeRange: next.timeRange,
        archiveMode: next.archiveMode,
        sortBy: next.sortBy,
        page: next.page,
        pageSize: next.pageSize,
      });
      void navigate({
        to: "/$",
        params: { _splat: "sessions" },
        search: searchRecord as never,
        replace: true,
      });
    },
    [embedded, navigate, routeState],
  );

  // Lazily load archived Bot conversations when the user asks to include or inspect archived sessions.
  const [archivedConversationsState, setArchivedConversationsState] = useState<{
    readonly envId: string | null;
    readonly conversations: ReadonlyArray<Conversation>;
  } | null>(null);
  const [settledArchiveKey, setSettledArchiveKey] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const archiveRequestKey =
    filterState.archiveMode === "active"
      ? null
      : `${activeEnvironmentId ?? "none"}:${filterState.archiveMode}#${refreshNonce}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches archived Bot conversations on demand when archive filter includes archived sessions
  useEffect(() => {
    if (archiveRequestKey === null) return;
    let cancelled = false;
    const targetEnvId = activeEnvironmentId ?? null;
    void api
      .listConversations({ includeArchived: true })
      .then((list) => {
        if (!cancelled) {
          setArchivedConversationsState({
            envId: targetEnvId,
            conversations: list.filter((conv) => Boolean(conv.archivedAt)),
          });
        }
      })
      .catch(() => {
        // Keep existing archived list if offline.
      })
      .finally(() => {
        if (!cancelled) setSettledArchiveKey(archiveRequestKey);
      });
    return () => {
      cancelled = true;
    };
  }, [activeEnvironmentId, api, archiveRequestKey]);
  const archivedConversations = useMemo(
    () =>
      archivedConversationsState?.envId === (activeEnvironmentId ?? null)
        ? archivedConversationsState.conversations
        : [],
    [activeEnvironmentId, archivedConversationsState],
  );
  const loadingArchived = archiveRequestKey !== null && settledArchiveKey !== archiveRequestKey;

  // Fetch older server-persisted project thread shells via `orchestration.queryThreadSessions`.
  const activeEnvServerConfig = activeEnvironmentId
    ? serverConfigs.get(activeEnvironmentId)
    : undefined;
  const serverQuerySupported =
    activeEnvironmentId !== null &&
    (activeEnvServerConfig?.threadSessionQuery === true ||
      activeEnvServerConfig?.environment?.capabilities?.threadSessionQuery === true);

  const [serverThreadsState, setServerThreadsState] = useState<{
    readonly envId: string;
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    readonly nextCursor: OrchestrationV2ThreadSessionsCursor | null;
    readonly hasMore: boolean;
    readonly totalCount: number;
  } | null>(null);
  const [settledServerKey, setSettledServerKey] = useState<string | null>(null);
  const [loadingMoreServerThreads, setLoadingMoreServerThreads] = useState(false);
  const serverQuerySeqRef = useRef(0);
  const serverRequestKey =
    serverQuerySupported && activeEnvironmentId !== null
      ? `${activeEnvironmentId}#${refreshNonce}`
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads initial page of historical thread sessions from server SQLite projection
  useEffect(() => {
    if (serverRequestKey === null || activeEnvironmentId === null) {
      return;
    }
    const seq = serverQuerySeqRef.current + 1;
    serverQuerySeqRef.current = seq;
    void queryThreadSessionsCommand({
      environmentId: activeEnvironmentId,
      input: {
        timeRange: "all",
        status: "all",
        limit: SERVER_THREAD_PAGE_LIMIT,
      },
    }).then((result) => {
      if (serverQuerySeqRef.current !== seq) return;
      if (result._tag === "Success") {
        setServerThreadsState({
          envId: activeEnvironmentId,
          threads: presentQueriedThreadSessions(activeEnvironmentId, result.value.threads),
          nextCursor: result.value.nextCursor,
          hasMore: result.value.hasMore,
          totalCount: result.value.totalCount,
        });
      }
      setSettledServerKey(serverRequestKey);
      setLoadingMoreServerThreads(false);
    });
  }, [activeEnvironmentId, queryThreadSessionsCommand, serverRequestKey]);

  const activeServerThreadsState =
    serverQuerySupported &&
    activeEnvironmentId !== null &&
    serverThreadsState?.envId === activeEnvironmentId
      ? serverThreadsState
      : null;
  const loadingServerThreads =
    (serverRequestKey !== null && settledServerKey !== serverRequestKey) ||
    loadingMoreServerThreads;

  const loadMoreServerThreads = useCallback(() => {
    if (
      !serverQuerySupported ||
      activeEnvironmentId === null ||
      !activeServerThreadsState ||
      !activeServerThreadsState.hasMore ||
      !activeServerThreadsState.nextCursor ||
      loadingServerThreads
    ) {
      return;
    }
    const seq = serverQuerySeqRef.current;
    const cursor = activeServerThreadsState.nextCursor;
    setLoadingMoreServerThreads(true);
    void queryThreadSessionsCommand({
      environmentId: activeEnvironmentId,
      input: {
        timeRange: "all",
        status: "all",
        cursor,
        limit: SERVER_THREAD_PAGE_LIMIT,
      },
    }).then((result) => {
      if (serverQuerySeqRef.current !== seq) return;
      if (result._tag === "Success") {
        const incoming = presentQueriedThreadSessions(activeEnvironmentId, result.value.threads);
        setServerThreadsState((prev) => {
          if (!prev || prev.envId !== activeEnvironmentId) return prev;
          return {
            ...prev,
            threads: appendSessionQueryPage(prev.threads, incoming),
            nextCursor: result.value.nextCursor,
            hasMore: result.value.hasMore,
            totalCount: result.value.totalCount,
          };
        });
      }
      setLoadingMoreServerThreads(false);
    });
  }, [
    activeEnvironmentId,
    activeServerThreadsState,
    loadingServerThreads,
    queryThreadSessionsCommand,
    serverQuerySupported,
  ]);

  // Merge live unified items + archived Bot conversations + older server-queried project threads.
  const unifiedAllItems = useMemo<ReadonlyArray<SessionCenterItem>>(() => {
    const merged: SessionCenterItem[] = [...model.items];
    const seenIds = new Set(merged.map((item) => item.id));
    const seenThreadKeys = new Set<string>();
    for (const item of merged) {
      if (item.environmentId && item.threadId) {
        seenThreadKeys.add(`${item.environmentId}:${item.threadId}`);
      }
    }

    const botById = new Map(model.bots.map((bot) => [bot.id, bot] as const));
    const projectById = new Map(model.projects.map((p) => [p.id, p] as const));
    const envLabelById = new Map(
      model.environments.map((env) => [String(env.environmentId), env.label?.trim() || null]),
    );

    // Append archived Bot conversations not already in live items.
    if (filterState.archiveMode !== "active" && archivedConversations.length > 0) {
      for (const conv of archivedConversations) {
        const id = `conv:${conv.id}`;
        if (seenIds.has(id)) continue;
        const bot = conv.botId ? botById.get(conv.botId) : undefined;
        const proj = conv.projectId ? projectById.get(conv.projectId) : undefined;
        const envId = activeEnvironmentId ? String(activeEnvironmentId) : null;
        seenIds.add(id);
        merged.push({
          id,
          sourceKind: "chat",
          ownerKind: "bot",
          title: conv.title.trim() || bot?.name || conv.id,
          subtitle: bot?.name ?? null,
          status: "idle",
          pendingActionCount: 0,
          hasChatSession: true,
          environmentId: envId,
          environmentLabel: envId ? (envLabelById.get(envId) ?? null) : null,
          projectId: proj?.id ?? conv.projectId ?? null,
          projectKey: proj?.projectKey ?? null,
          projectName: proj?.name ?? null,
          projectPath: proj?.path ?? null,
          linkedProjectKeys: proj ? [proj.projectKey] : [],
          linkedProjectNames: proj ? [proj.name] : [],
          isCrossProject: false,
          botId: bot?.id ?? conv.botId ?? null,
          botName: bot?.name ?? null,
          conversationId: conv.id,
          threadId: null,
          taskId: null,
          parentTaskId: null,
          scheduleId: null,
          scheduleName: null,
          occurrenceId: null,
          startedAt: null,
          scheduledAt: null,
          lastActivityAt: conv.lastMessageAt ?? conv.updatedAt ?? conv.createdAt,
          lastVisitedAt: conv.updatedAt ?? conv.createdAt,
          isCurrent: false,
          isSilent: conv.silent === true,
          isArchived: true,
          isOffline: model.isOffline,
          previewText: conv.lastMessagePreview ?? null,
        });
      }
    }

    // Append older project threads queried from server SQLite not present in the live shell stream.
    if (activeServerThreadsState && activeServerThreadsState.threads.length > 0) {
      for (const thread of activeServerThreadsState.threads) {
        if (thread.deletedAt !== null || thread.sidebarHidden === true || !isListedThread(thread)) {
          continue;
        }
        const threadKey = `${thread.environmentId}:${thread.id}`;
        const id = `thread:${threadKey}`;
        if (seenIds.has(id) || seenThreadKeys.has(threadKey)) continue;
        if (conversationIdForHostThread(thread) !== null) continue;
        if (String(thread.id).startsWith("bot-chat:") || isBotvisInternalThread(thread)) continue;

        const projectKey = `${thread.environmentId}:${thread.projectId}`;
        const proj = model.projectEntryByKey.get(projectKey) ?? null;
        if (
          proj &&
          isInternalBotvisChatProject({
            id: proj.id,
            name: proj.name,
            workspaceRoot: proj.path ?? "",
          })
        ) {
          continue;
        }
        const envId = String(thread.environmentId);
        const linkedKeys = Array.from(
          new Set([projectKey, ...(thread.linkedProjectIds ?? []).map((pid) => `${envId}:${pid}`)]),
        );
        const linkedNames = linkedKeys
          .map((k) => model.projectEntryByKey.get(k)?.name)
          .filter((name): name is string => Boolean(name));
        const isCrossProject = linkedKeys.length > 1;
        seenIds.add(id);
        seenThreadKeys.add(threadKey);
        merged.push({
          id,
          sourceKind: "chat",
          ownerKind: "project",
          title: thread.title.trim() || proj?.name || String(thread.id),
          subtitle: proj?.name ?? null,
          status: "idle",
          pendingActionCount: 0,
          hasChatSession: true,
          environmentId: envId,
          environmentLabel: envLabelById.get(envId) ?? null,
          projectId: isCrossProject ? null : (proj?.id ?? String(thread.projectId)),
          projectKey: isCrossProject ? null : projectKey,
          projectName: isCrossProject ? null : (proj?.name ?? null),
          projectPath: isCrossProject ? null : (proj?.path ?? null),
          linkedProjectKeys: linkedKeys,
          linkedProjectNames: linkedNames,
          isCrossProject,
          botId: null,
          botName: null,
          conversationId: null,
          threadId: String(thread.id),
          taskId: null,
          parentTaskId: null,
          scheduleId: null,
          scheduleName: null,
          occurrenceId: null,
          startedAt: thread.latestRun?.startedAt ?? null,
          scheduledAt: null,
          lastActivityAt:
            thread.latestRun?.completedAt ??
            thread.runtime?.updatedAt ??
            thread.latestUserMessageAt ??
            thread.updatedAt ??
            thread.createdAt,
          lastVisitedAt: thread.lastVisitedAt ?? null,
          isCurrent: false,
          isSilent: false,
          isArchived: thread.archivedAt !== null,
          isOffline: false,
          previewText: thread.source.latestVisibleMessage?.text ?? null,
          errorText: thread.runtime?.lastError ?? thread.source.lastError ?? null,
        });
      }
    }

    return merged;
  }, [
    activeEnvironmentId,
    archivedConversations,
    filterState.archiveMode,
    model.bots,
    model.environments,
    model.isOffline,
    model.items,
    model.projectEntryByKey,
    model.projects,
    activeServerThreadsState,
  ]);

  const projectOptions = useMemo(() => {
    const map = new Map<string, { readonly key: string; readonly label: string }>();
    for (const proj of model.projects) {
      map.set(proj.projectKey, {
        key: proj.projectKey,
        label: proj.environmentLabel ? `${proj.name} (${proj.environmentLabel})` : proj.name,
      });
    }
    for (const item of unifiedAllItems) {
      if (item.projectKey && item.projectName && !map.has(item.projectKey)) {
        map.set(item.projectKey, { key: item.projectKey, label: item.projectName });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [model.projects, unifiedAllItems]);

  const botOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const bot of model.bots) {
      map.set(bot.id, bot.name);
    }
    for (const item of unifiedAllItems) {
      if (item.botId && item.botName && !map.has(item.botId)) {
        map.set(item.botId, item.botName);
      }
    }
    return Array.from(map, ([id, name]) => ({ id, name })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }, [model.bots, unifiedAllItems]);

  // Resolve a `projectId`-only URL param onto a matching `projectKey` selector value if available.
  const selectedProjectValue = useMemo(() => {
    if (filterState.projectScope === "cross") return "__cross__";
    if (filterState.projectScope === "none") return "__none__";
    if (filterState.projectKey) return filterState.projectKey;
    if (filterState.projectId) {
      const matched = model.projects.find(
        (p) => p.id === filterState.projectId || p.projectKey.endsWith(`:${filterState.projectId}`),
      );
      if (matched) return matched.projectKey;
    }
    return "";
  }, [filterState.projectId, filterState.projectKey, filterState.projectScope, model.projects]);

  const pageResult = useMemo(
    () =>
      queryAllSessionsPage(
        unifiedAllItems,
        {
          query: filterState.query,
          status: filterState.status,
          source: filterState.source,
          owner: filterState.owner,
          projectScope: filterState.projectScope,
          environmentId: filterState.environmentId || null,
          projectKey: filterState.projectKey || null,
          projectId: filterState.projectKey ? null : filterState.projectId || null,
          botId: filterState.botId || null,
          timeRange: filterState.timeRange,
          archiveMode: filterState.archiveMode,
          sortBy: filterState.sortBy,
        },
        {
          page: filterState.page,
          pageSize: filterState.pageSize,
        },
      ),
    [filterState, unifiedAllItems],
  );

  const paginationTokens = useMemo(
    () => buildPaginationRange(pageResult.page, pageResult.totalPages),
    [pageResult.page, pageResult.totalPages],
  );

  const hasActiveFilters =
    filterState.query.trim().length > 0 ||
    filterState.status !== "all" ||
    filterState.source !== "all" ||
    filterState.owner !== "all" ||
    filterState.projectScope !== "all" ||
    filterState.environmentId.length > 0 ||
    filterState.projectKey.length > 0 ||
    filterState.projectId.length > 0 ||
    filterState.botId.length > 0 ||
    filterState.timeRange !== "all" ||
    filterState.archiveMode !== "active";

  const clearAllFilters = () => {
    updateRouteAndFilter(
      {
        query: "",
        status: "all",
        source: "all",
        owner: "all",
        projectScope: "all",
        environmentId: "",
        projectKey: "",
        projectId: "",
        botId: "",
        timeRange: "all",
        archiveMode: "active",
      },
      { resetPage: true },
    );
  };

  const handleJumpPageSubmit = () => {
    const parsed = Number(jumpInput.trim());
    if (!Number.isFinite(parsed) || parsed < 1) {
      setJumpInput("");
      return;
    }
    const target = Math.max(1, Math.min(pageResult.totalPages, Math.floor(parsed)));
    updateRouteAndFilter({ page: target });
    setJumpInput("");
  };

  const statusTabs: ReadonlyArray<{
    readonly id: AllSessionsStatusFilter;
    readonly label: string;
    readonly count: number;
    readonly dotClass?: string;
  }> = [
    { id: "all", label: t("All", "全部"), count: pageResult.counts.all },
    {
      id: "attention",
      label: t("Needs action", "待处理"),
      count: pageResult.counts.attention,
      dotClass: "bg-amber-500",
    },
    {
      id: "running",
      label: t("Running", "运行中"),
      count: pageResult.counts.running,
      dotClass: "bg-sky-500",
    },
    {
      id: "unread",
      label: t("Unread", "未读"),
      count: pageResult.counts.unread,
      dotClass: "bg-emerald-500",
    },
    {
      id: "waiting",
      label: t("Queued", "排队中"),
      count: pageResult.counts.waiting,
      dotClass: "bg-muted-foreground",
    },
    { id: "idle", label: t("Read", "已读"), count: pageResult.counts.idle },
  ];

  const hasMoreServerHistory = Boolean(activeServerThreadsState?.hasMore);

  return (
    <div
      data-botvis-all-sessions-page=""
      className="mx-auto flex w-full max-w-[1280px] flex-col gap-4"
    >
      {/* Top Status Tabs + Summary */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label={t("Filter sessions by status", "按状态筛选会话")}
          className="flex flex-wrap items-center gap-1 rounded-xl border border-border/75 bg-muted/35 p-1"
        >
          {statusTabs.map((tab) => {
            const selected = filterState.status === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`all-sessions-status-${tab.id}`}
                onClick={() => updateRouteAndFilter({ status: tab.id }, { resetPage: true })}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors",
                  selected
                    ? "bg-background font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
                )}
              >
                {tab.dotClass ? (
                  <span aria-hidden="true" className={cn("size-1.5 rounded-full", tab.dotClass)} />
                ) : null}
                <span>{tab.label}</span>
                <span
                  className={cn(
                    "font-mono text-[11px] tabular-nums",
                    selected ? "text-foreground/75" : "text-muted-foreground/75",
                  )}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {model.isOffline ? (
            <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-500/12 px-2 py-1 text-xs font-medium text-amber-800 dark:text-amber-200">
              <WifiOffIcon className="size-3.5" />
              <span>{t("Offline · Cached sessions", "已离线 · 显示缓存")}</span>
            </span>
          ) : null}
          {model.counts.unreadCount > 0 ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="all-sessions-mark-all-read"
              onClick={() => {
                model.markAllUnreadRead();
              }}
            >
              <CheckCheckIcon className="size-3.5" />
              <span>
                {t(
                  `Mark ${model.counts.unreadCount} unread read`,
                  `一键已读（${model.counts.unreadCount}）`,
                )}
              </span>
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => {
              void navigate({ to: "/$", params: { _splat: "schedules" } });
            }}
          >
            <span>{t("Execution Records", "定时执行记录")}</span>
            <ArrowUpRightIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* Multi-Dimensional Filter Bar */}
      <div className="space-y-3 rounded-xl bg-muted/35 p-3">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          {/* Keyword Search */}
          <div className="relative min-w-0 flex-1">
            <SearchIcon
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <input
              type="text"
              value={filterState.query}
              onChange={(event) =>
                updateRouteAndFilter({ query: event.target.value }, { resetPage: true })
              }
              placeholder={t(
                "Search title, project, path, Bot, schedule, or latest message...",
                "搜索会话标题、项目名、路径、Bot、定时计划或消息摘要…",
              )}
              aria-label={t("Search all sessions", "搜索全部会话")}
              data-testid="all-sessions-search"
              className="h-9 w-full rounded-lg border border-border bg-background pr-8 pl-9 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
            />
            {filterState.query.length > 0 ? (
              <button
                type="button"
                aria-label={t("Clear search", "清空搜索")}
                onClick={() => updateRouteAndFilter({ query: "" }, { resetPage: true })}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <XIcon className="size-3.5" />
              </button>
            ) : null}
          </div>

          {/* Time Range Switch */}
          <div
            className="inline-flex shrink-0 items-center gap-0.5 self-start rounded-lg border border-border/75 bg-background p-0.5 lg:self-auto"
            data-testid="all-sessions-time-range"
          >
            <ClockIcon className="mx-1.5 size-3.5 text-muted-foreground" />
            {(
              [
                { id: "all", label: t("All time", "全部时间") },
                { id: "1d", label: t("1d", "近 1 天") },
                { id: "3d", label: t("3d", "近 3 天") },
                { id: "7d", label: t("7d", "近 7 天") },
                { id: "30d", label: t("30d", "近 30 天") },
              ] as ReadonlyArray<{ readonly id: AllSessionsTimeRange; readonly label: string }>
            ).map((option) => {
              const selected = filterState.timeRange === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() =>
                    updateRouteAndFilter({ timeRange: option.id }, { resetPage: true })
                  }
                  className={cn(
                    "cursor-pointer rounded-md px-2 py-1 text-xs transition-colors",
                    selected
                      ? "bg-primary font-medium text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Dimension Dropdowns + Source/Owner/Archive/Sort */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Source filter */}
          <select
            aria-label={t("Filter by source", "按来源筛选")}
            data-testid="all-sessions-filter-source"
            value={filterState.source}
            onChange={(event) =>
              updateRouteAndFilter(
                { source: event.target.value as AllSessionsSourceFilter },
                { resetPage: true },
              )
            }
            className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground"
          >
            <option value="all">{t("All sources", "全部来源")}</option>
            <option value="chat">{t("Chats", "对话会话")}</option>
            <option value="task">{t("Tasks", "任务会话")}</option>
            <option value="schedule">{t("Schedules", "定时执行")}</option>
          </select>

          {/* Owner filter */}
          <select
            aria-label={t("Filter by owner type", "按归属类型筛选")}
            data-testid="all-sessions-filter-owner"
            value={filterState.owner}
            onChange={(event) =>
              updateRouteAndFilter(
                { owner: event.target.value as AllSessionsOwnerFilter },
                { resetPage: true },
              )
            }
            className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground"
          >
            <option value="all">{t("All types", "全部归属")}</option>
            <option value="bot">{t("Bot sessions", "Bot 会话")}</option>
            <option value="project">{t("Project threads", "项目会话")}</option>
            <option value="task">{t("Tasks", "独立任务")}</option>
            <option value="schedule">{t("Scheduled runs", "定时运行")}</option>
          </select>

          {/* Environment filter */}
          {model.environments.length > 1 ? (
            <select
              aria-label={t("Filter by environment", "按环境筛选")}
              data-testid="all-sessions-filter-env"
              value={filterState.environmentId}
              onChange={(event) =>
                updateRouteAndFilter({ environmentId: event.target.value }, { resetPage: true })
              }
              className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground"
            >
              <option value="">{t("All environments", "全部环境")}</option>
              {model.environments.map((env) => (
                <option key={env.environmentId} value={String(env.environmentId)}>
                  {env.label || env.environmentId}
                </option>
              ))}
            </select>
          ) : null}

          {/* Project filter */}
          {projectOptions.length > 0 || filterState.projectScope !== "all" ? (
            <select
              aria-label={t("Filter by project", "按项目筛选")}
              data-testid="all-sessions-filter-project"
              value={selectedProjectValue}
              onChange={(event) => {
                const val = event.target.value;
                if (val === "__cross__") {
                  updateRouteAndFilter(
                    { projectScope: "cross", projectKey: "", projectId: "" },
                    { resetPage: true },
                  );
                } else if (val === "__none__") {
                  updateRouteAndFilter(
                    { projectScope: "none", projectKey: "", projectId: "" },
                    { resetPage: true },
                  );
                } else {
                  updateRouteAndFilter(
                    { projectScope: "all", projectKey: val, projectId: "" },
                    { resetPage: true },
                  );
                }
              }}
              className="h-8 max-w-[14rem] rounded-lg border border-border bg-background px-2.5 text-xs text-foreground"
            >
              <option value="">{t("All projects", "全部项目")}</option>
              <option value="__cross__">{t("Cross-project", "跨项目")}</option>
              <option value="__none__">{t("No project", "无项目")}</option>
              {projectOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
          ) : null}

          {/* Bot filter */}
          {botOptions.length > 0 ? (
            <select
              aria-label={t("Filter by Bot", "按 Bot 筛选")}
              data-testid="all-sessions-filter-bot"
              value={filterState.botId}
              onChange={(event) =>
                updateRouteAndFilter({ botId: event.target.value }, { resetPage: true })
              }
              className="h-8 max-w-[13rem] rounded-lg border border-border bg-background px-2.5 text-xs text-foreground"
            >
              <option value="">{t("All Bots", "全部 Bot")}</option>
              {botOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.name}
                </option>
              ))}
            </select>
          ) : null}

          {/* Archive mode */}
          <select
            aria-label={t("Filter archive status", "按归档状态筛选")}
            data-testid="all-sessions-filter-archive"
            value={filterState.archiveMode}
            onChange={(event) =>
              updateRouteAndFilter(
                { archiveMode: event.target.value as AllSessionsArchiveMode },
                { resetPage: true },
              )
            }
            className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground"
          >
            <option value="active">{t("Active only", "仅活跃会话")}</option>
            <option value="all">{t("Include archived", "全部（含归档）")}</option>
            <option value="archived">{t("Archived only", "仅已归档")}</option>
          </select>

          {/* Sort order */}
          <select
            aria-label={t("Sort sessions", "排序方式")}
            data-testid="all-sessions-sort"
            value={filterState.sortBy}
            onChange={(event) =>
              updateRouteAndFilter(
                { sortBy: event.target.value as AllSessionsSortBy },
                { resetPage: true },
              )
            }
            className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground"
          >
            <option value="activity_desc">{t("Latest activity", "最近动态优先")}</option>
            <option value="activity_asc">{t("Oldest activity", "最早动态优先")}</option>
            <option value="visited_desc">{t("Recently viewed", "最近看过优先")}</option>
            <option value="title_asc">{t("Title A–Z", "标题 A–Z")}</option>
          </select>

          {hasActiveFilters ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-testid="all-sessions-reset-filters"
              onClick={clearAllFilters}
              className="ml-auto text-muted-foreground hover:text-foreground"
            >
              <RotateCcwIcon className="size-3.5" />
              <span>{t("Reset filters", "重置筛选")}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {/* Results Count & Loading Indicator */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-xs text-muted-foreground">
        <div className="flex items-center gap-2 tabular-nums">
          <span>
            {pageResult.totalItems === 0
              ? t("0 matching sessions", "共 0 条匹配会话")
              : t(
                  `Showing ${pageResult.startIndex}–${pageResult.endIndex} of ${pageResult.totalItems} sessions`,
                  `显示第 ${pageResult.startIndex}–${pageResult.endIndex} 条，共 ${pageResult.totalItems} 条会话`,
                )}
          </span>
          {loadingArchived || loadingServerThreads ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-primary">
              <RefreshCwIcon className="size-3 animate-spin" />
              <span>{t("Syncing history...", "正在加载历史…")}</span>
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {hasMoreServerHistory ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={loadingServerThreads}
              onClick={loadMoreServerThreads}
            >
              {t("Load older server history", "加载更早历史")}
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => setRefreshNonce((n) => n + 1)}
            aria-label={t("Refresh sessions", "刷新会话列表")}
          >
            <RefreshCwIcon
              className={cn(
                "size-3.5",
                (loadingArchived || loadingServerThreads) && "animate-spin",
              )}
            />
            <span>{t("Refresh", "刷新")}</span>
          </Button>
        </div>
      </div>

      {/* Paginated Session List */}
      {pageResult.items.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border/80 bg-card/30 px-6 py-16 text-center">
          <HistoryIcon className="size-8 text-muted-foreground/50" />
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">
              {hasActiveFilters
                ? t("No sessions match the current filters", "没有找到符合当前筛选条件的会话")
                : t("No sessions yet", "暂无历史会话")}
            </p>
            <p className="text-xs text-muted-foreground">
              {hasActiveFilters
                ? t(
                    "Try adjusting your keyword, project, Bot, time range, or archive filter.",
                    "可以调整关键词、项目、Bot、时间范围或归档状态后重试。",
                  )
                : t(
                    "Conversations across Bots, projects, tasks, and schedules will appear here.",
                    "来自 Bot、项目、任务与定时执行的会话记录都会汇总在这里。",
                  )}
            </p>
          </div>
          {hasActiveFilters ? (
            <Button type="button" size="xs" variant="outline" onClick={clearAllFilters}>
              {t("Clear all filters", "清除全部筛选")}
            </Button>
          ) : null}
        </div>
      ) : (
        <div
          className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/80 bg-card"
          data-testid="all-sessions-list"
        >
          {pageResult.items.map((item) => (
            <AllSessionListRow
              key={item.id}
              item={item}
              identityFor={model.identityFor}
              locale={locale}
              t={t}
              onSelect={(target) => {
                void model.selectItem(target);
              }}
            />
          ))}
        </div>
      )}

      {/* Pagination Bar */}
      <div
        data-testid="all-sessions-pagination"
        className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t border-border/70 bg-background/95 py-3 text-xs backdrop-blur-sm"
      >
        <div className="flex items-center gap-2 text-muted-foreground">
          <span className="tabular-nums">
            {t(
              `Page ${pageResult.page} of ${pageResult.totalPages}`,
              `第 ${pageResult.page} / ${pageResult.totalPages} 页`,
            )}
          </span>
          <select
            aria-label={t("Items per page", "每页条数")}
            data-testid="all-sessions-page-size"
            value={filterState.pageSize}
            onChange={(event) => {
              const nextSize = Number(event.target.value) || ALL_SESSIONS_DEFAULT_PAGE_SIZE;
              updateRouteAndFilter({ pageSize: nextSize }, { resetPage: true });
            }}
            className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground"
          >
            {ALL_SESSIONS_PAGE_SIZE_OPTIONS.map((size) => (
              <option key={size} value={size}>
                {t(`${size} / page`, `${size} 条/页`)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!pageResult.hasPrevPage}
            data-testid="all-sessions-prev-page"
            onClick={() => updateRouteAndFilter({ page: Math.max(1, pageResult.page - 1) })}
          >
            <ChevronLeftIcon className="size-3.5" />
            <span>{t("Prev", "上一页")}</span>
          </Button>

          {paginationTokens.map((token) =>
            typeof token === "number" ? (
              <button
                key={token}
                type="button"
                aria-current={token === pageResult.page ? "page" : undefined}
                onClick={() => updateRouteAndFilter({ page: token })}
                className={cn(
                  "inline-flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-md px-2 text-xs font-medium tabular-nums transition-colors",
                  token === pageResult.page
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {token}
              </button>
            ) : (
              <span key={token} className="px-1 text-muted-foreground">
                …
              </span>
            ),
          )}

          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!pageResult.hasNextPage}
            data-testid="all-sessions-next-page"
            onClick={() => {
              const nextPage = Math.min(pageResult.totalPages, pageResult.page + 1);
              updateRouteAndFilter({ page: nextPage });
              if (nextPage >= pageResult.totalPages && hasMoreServerHistory) {
                loadMoreServerThreads();
              }
            }}
          >
            <span>{t("Next", "下一页")}</span>
            <ChevronRightIcon className="size-3.5" />
          </Button>

          {pageResult.totalPages > 5 ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                handleJumpPageSubmit();
              }}
              className="ml-1.5 flex items-center gap-1"
            >
              <input
                type="number"
                min={1}
                max={pageResult.totalPages}
                value={jumpInput}
                onChange={(event) => setJumpInput(event.target.value)}
                placeholder={t("Page", "页码")}
                aria-label={t("Jump to page", "跳转到指定页")}
                className="h-7 w-14 rounded-md border border-border bg-background px-2 text-xs tabular-nums text-foreground placeholder:text-muted-foreground"
              />
              <Button type="submit" size="xs" variant="ghost">
                {t("Go", "跳转")}
              </Button>
            </form>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default function BotvisAllSessionsView() {
  const navigate = useNavigate();
  const t = useBotvisText();

  const workspaceTabBar = (
    <div
      role="tablist"
      aria-label={t("Workspace view", "工作台视图")}
      className="relative isolate inline-flex items-center rounded-lg border border-border bg-card p-0.5 text-xs"
    >
      <SlidingTabIndicator variant="default" />
      <button
        type="button"
        role="tab"
        aria-selected={false}
        onClick={() => {
          setBotvisSettingsOpen(false);
          setBotvisWorkspaceMode("bot");
          void navigate({ to: "/$", params: { _splat: "botvis" } });
        }}
        className="relative z-1 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-muted-foreground transition-colors hover:text-foreground"
      >
        <BotIcon className="size-3.5" />
        <span>{t("Bot", "Bot")}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={true}
        data-testid="workspace-tab-sessions"
        onClick={() => {
          void navigate({ to: "/$", params: { _splat: "sessions" } });
        }}
        className="relative z-1 inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-background px-2.5 py-1 font-medium text-foreground shadow-xs transition-colors in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
      >
        <HistoryIcon className="size-3.5" />
        <span>{t("All Sessions", "全部会话")}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={false}
        onClick={() => {
          void navigate({ to: "/$", params: { _splat: "assets" } });
        }}
        className="relative z-1 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-muted-foreground transition-colors hover:text-foreground"
      >
        <ImageIcon className="size-3.5" />
        <span>{t("Data Hub", "数据中心")}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={false}
        onClick={() => {
          setBotvisWorkspaceMode("tasks");
          void navigate({ to: "/$", params: { _splat: "botvis" } });
        }}
        className="relative z-1 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-muted-foreground transition-colors hover:text-foreground"
      >
        <ListTodoIcon className="size-3.5" />
        <span>{t("Inbox", "收件箱")}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={false}
        onClick={() => {
          setBotvisWorkspaceMode("projects");
          void navigate({ to: "/$", params: { _splat: "botvis" } });
        }}
        className="relative z-1 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-muted-foreground transition-colors hover:text-foreground"
      >
        <FolderGit2Icon className="size-3.5" />
        <span>{t("All Projects", "全部项目")}</span>
      </button>
    </div>
  );

  return (
    <BotvisShell section="sessions" title={t("All Sessions", "全部会话")} center={workspaceTabBar}>
      <BotvisAllSessionsContent />
    </BotvisShell>
  );
}
