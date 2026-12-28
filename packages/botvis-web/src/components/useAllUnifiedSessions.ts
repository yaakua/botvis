import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  DEFAULT_SESSION_PAGE_SIZE,
  DEFAULT_SESSION_TIME_RANGE,
  appendSessionQueryPage,
  overlayLiveSessionShells,
  presentQueriedThreadSessions,
  resolveSessionTimeRange,
  sessionTimeRangeDays,
  type SessionTimeRange,
} from "@t3tools/client-runtime/state/session-query";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { peekEnvironmentThreadProjection } from "@t3tools/client-runtime/state/threads";
import {
  ThreadId,
  type EnvironmentId,
  type OrchestrationV2ThreadSessionsCursor,
} from "@t3tools/contracts";

import { getClientSettings } from "~/hooks/useSettings";
import { useClaimedSidebarThreadKeys } from "~/product/sidebarThreadClaims";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { requestSidebarProjectLocate, setSidebarViewMode } from "~/sidebarViewMode/sidebarViewMode";
import { openSessionCenter } from "./sessionCenterStore.ts";
import { useProjects, useServerConfigs, useThreadShells } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { environmentThreads, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useUiStateStore } from "~/uiStateStore";

import {
  bumpBotvisEventVersion,
  closeBotvisAllSessionsDialog,
  markBotvisBotReadOptimistic,
  openBotvisHostScheduleDrawer,
  openBotvisScheduleDrawer,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
  setBotvisSettingsOpen,
  setBotvisWorkspaceMode,
  upsertBotvisConversation,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  buildAllBotSessionsModel,
  resolveAllSessionsPinnedStatus,
  type AllBotSessionItem,
  type HydratedSessionReply,
} from "./BotAllSessionsDialog.logic.ts";
import {
  formatSidebarPreviewText,
  isBotCompletionUnread,
  resolveMarkReadTimestamp,
} from "./BotvisSidebarSection.logic.ts";
import {
  buildMarkTaskRunsReadBatch,
  buildSidebarTasksModel,
  getTaskRunActivityAt,
  type SidebarTaskRunItem,
} from "./BotvisTasksSidebarSection.logic.ts";
import { resolveTrayThreadProjectRef } from "./BotvisTrayUnreadCoordinator.logic.ts";
import { buildMarkAllUnreadSessionsPlan } from "./RecentSessions.logic.ts";
import {
  setTaskRunReadOverride,
  setTaskRunReadOverrides,
  useBotvisSchedulesSnapshot,
  useTaskRunReadState,
} from "./taskRunReadStateStore.ts";
import { useLiveBotRoster } from "./useLiveBotRoster.ts";

function localDayStart(): number {
  return new Date(`${minuteTick.getSnapshot()}Z`).setHours(0, 0, 0, 0);
}

function parseActiveThreadKeyFromPathname(pathname: string): string | null {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length !== 2) return null;
  const [envSegment, threadSegment] = segments;
  if (!envSegment || !threadSegment) return null;
  if (envSegment === "botvis" || envSegment === "settings") return null;
  try {
    return `${decodeURIComponent(envSegment)}:${decodeURIComponent(threadSegment)}`;
  } catch {
    return `${envSegment}:${threadSegment}`;
  }
}

const ALL_SESSIONS_TIME_RANGE_STORAGE_KEY = "botvis.allSessions.timeRange";
const ALL_SESSIONS_HISTORY_TIME_RANGE_STORAGE_KEY = "botvis.allSessionsHistory.timeRange";

function readStoredAllSessionsTimeRange(source: "sidebar" | "dialog"): SessionTimeRange {
  const storageKey =
    source === "dialog"
      ? ALL_SESSIONS_HISTORY_TIME_RANGE_STORAGE_KEY
      : ALL_SESSIONS_TIME_RANGE_STORAGE_KEY;
  const fallback: SessionTimeRange = source === "dialog" ? "all" : DEFAULT_SESSION_TIME_RANGE;
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return fallback;
    return resolveSessionTimeRange(raw);
  } catch {
    return fallback;
  }
}

export function useAllUnifiedSessions(
  source: "sidebar" | "dialog",
  options?: { readonly dialogOpen?: boolean },
) {
  const selection = useRef(0);
  const api = useBotvisApi();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const activeEnvironmentId = useBotvisEnvironmentId();
  const serverConfigs = useServerConfigs();

  const { localBotReadState, selectedBotId, selectedConversationByBot, workspaceMode } =
    useBotvisStore();
  const {
    bots,
    conversations,
    threads: activeEnvThreads,
    livePreviewByThreadKey,
  } = useLiveBotRoster();
  const allThreads = useThreadShells(true);
  const liveThreads = allThreads.length > 0 ? allThreads : activeEnvThreads;
  const projects = useProjects();
  const claimedThreadKeys = useClaimedSidebarThreadKeys();
  const threadLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const localRunReadState = useTaskRunReadState();
  const { schedules, occurrences } = useBotvisSchedulesSnapshot();
  const visitThreadMutation = useAtomCommand(threadEnvironment.visit, {
    reportFailure: false,
  });
  const queryThreadSessionsCommand = useAtomCommand(orchestrationEnvironment.queryThreadSessions, {
    reportFailure: false,
  });

  const [timeRange, setTimeRangeState] = useState<SessionTimeRange>(() =>
    readStoredAllSessionsTimeRange(source),
  );
  const setTimeRange = useCallback(
    (nextRange: SessionTimeRange) => {
      setTimeRangeState(nextRange);
      if (typeof window !== "undefined") {
        const storageKey =
          source === "dialog"
            ? ALL_SESSIONS_HISTORY_TIME_RANGE_STORAGE_KEY
            : ALL_SESSIONS_TIME_RANGE_STORAGE_KEY;
        try {
          window.localStorage.setItem(storageKey, nextRange);
        } catch {
          // Ignore storage write failures in private contexts.
        }
      }
    },
    [source],
  );

  const dialogOpen = source === "dialog" && options?.dialogOpen !== false;
  const activeEnvServerConfig = activeEnvironmentId
    ? serverConfigs.get(activeEnvironmentId)
    : undefined;
  const serverQuerySupported =
    activeEnvironmentId !== null &&
    (activeEnvServerConfig?.threadSessionQuery === true ||
      activeEnvServerConfig?.environment?.capabilities?.threadSessionQuery === true);

  const [serverPageState, setServerPageState] = useState<{
    readonly key: string;
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    readonly nextCursor: OrchestrationV2ThreadSessionsCursor | null;
    readonly hasMore: boolean;
    readonly totalCount: number;
    readonly hiddenOlderCount: number;
  } | null>(null);
  const [settledRequestKey, setSettledRequestKey] = useState<string | null>(null);
  const [loadingMoreSessions, setLoadingMoreSessions] = useState(false);
  const [queryNonce, setQueryNonce] = useState(0);
  const querySeqRef = useRef(0);
  const queryKey = `${activeEnvironmentId ?? "none"}:${timeRange}`;
  const activeRequestKey = `${queryKey}#${queryNonce}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dynamically queries bounded session pages from the server when dialog opens or timeRange changes
  useEffect(() => {
    if (!dialogOpen || !serverQuerySupported || activeEnvironmentId === null) {
      return;
    }
    const seq = querySeqRef.current + 1;
    querySeqRef.current = seq;
    const targetRequestKey = activeRequestKey;

    void queryThreadSessionsCommand({
      environmentId: activeEnvironmentId,
      input: {
        timeRange,
        status: "all",
        limit: DEFAULT_SESSION_PAGE_SIZE,
      },
    }).then((result) => {
      if (querySeqRef.current !== seq) return;
      if (result._tag === "Success") {
        const presented = presentQueriedThreadSessions(activeEnvironmentId, result.value.threads);
        setServerPageState({
          key: queryKey,
          threads: presented,
          nextCursor: result.value.nextCursor,
          hasMore: result.value.hasMore,
          totalCount: result.value.totalCount,
          hiddenOlderCount: result.value.hiddenOlderCount,
        });
      }
      setSettledRequestKey(targetRequestKey);
      setLoadingMoreSessions(false);
    });
  }, [
    activeEnvironmentId,
    activeRequestKey,
    dialogOpen,
    queryKey,
    queryThreadSessionsCommand,
    serverQuerySupported,
    timeRange,
  ]);
  const loadingSessions =
    dialogOpen && serverQuerySupported && settledRequestKey !== activeRequestKey;

  const activeServerPage =
    dialogOpen && serverQuerySupported && serverPageState?.key === queryKey
      ? serverPageState
      : null;

  const loadMoreSessions = useCallback(() => {
    if (
      !dialogOpen ||
      !serverQuerySupported ||
      activeEnvironmentId === null ||
      activeServerPage === null ||
      !activeServerPage.hasMore ||
      activeServerPage.nextCursor === null ||
      loadingMoreSessions
    ) {
      return;
    }
    const seq = querySeqRef.current;
    const targetKey = activeServerPage.key;
    const cursor = activeServerPage.nextCursor;
    setLoadingMoreSessions(true);
    void queryThreadSessionsCommand({
      environmentId: activeEnvironmentId,
      input: {
        timeRange,
        status: "all",
        cursor,
        limit: DEFAULT_SESSION_PAGE_SIZE,
      },
    }).then((result) => {
      if (querySeqRef.current !== seq) return;
      if (result._tag === "Success") {
        const presented = presentQueriedThreadSessions(activeEnvironmentId, result.value.threads);
        setServerPageState((prev) => {
          if (prev === null || prev.key !== targetKey) return prev;
          return {
            ...prev,
            threads: appendSessionQueryPage(prev.threads, presented),
            nextCursor: result.value.nextCursor,
            hasMore: result.value.hasMore,
            totalCount: result.value.totalCount,
            hiddenOlderCount: result.value.hiddenOlderCount,
          };
        });
      }
      setLoadingMoreSessions(false);
    });
  }, [
    activeEnvironmentId,
    activeServerPage,
    dialogOpen,
    loadingMoreSessions,
    queryThreadSessionsCommand,
    serverQuerySupported,
    timeRange,
  ]);

  const liveByKey = useMemo(() => {
    const map = new Map<string, EnvironmentThreadShell>();
    for (const thread of liveThreads) {
      map.set(`${thread.environmentId}:${thread.id}`, thread);
    }
    return map;
  }, [liveThreads]);

  const threads = useMemo(() => {
    if (activeServerPage === null) return liveThreads;
    return overlayLiveSessionShells(activeServerPage.threads, liveByKey);
  }, [activeServerPage, liveByKey, liveThreads]);

  const hostTasksQuery = useEnvironmentQuery(
    activeEnvironmentId
      ? serverEnvironment.scheduledTasksLive({ environmentId: activeEnvironmentId, input: {} })
      : null,
  );

  const today = useSyncExternalStore(minuteTick.subscribe, localDayStart, localDayStart);

  const taskRunsModel = useMemo(
    () =>
      buildSidebarTasksModel({
        schedules,
        occurrences,
        bots,
        conversations,
        threads,
        hostTasks: hostTasksQuery.data?.tasks,
        environmentId: activeEnvironmentId,
        locale,
        now: new Date(today),
      }),
    [
      activeEnvironmentId,
      bots,
      conversations,
      hostTasksQuery.data?.tasks,
      locale,
      occurrences,
      schedules,
      threads,
      today,
    ],
  );

  // Peek latest message from any thread projection already hydrated in memory.
  const peekedReplyByThreadKey = useMemo(() => {
    const map: Record<string, HydratedSessionReply | null> = {};
    for (const thread of threads) {
      if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
      const projection = peekEnvironmentThreadProjection(
        appAtomRegistry,
        environmentThreads.stateAtom(thread.environmentId, thread.id),
      );
      if (!projection || projection.messages.length === 0) continue;
      for (let i = projection.messages.length - 1; i >= 0; i -= 1) {
        const msg = projection.messages[i];
        if (!msg) continue;
        const text = formatSidebarPreviewText(msg.text);
        if (!text) continue;
        const role: "assistant" | "user" | "system" =
          msg.role === "user" ? "user" : msg.role === "system" ? "system" : "assistant";
        const at =
          typeof msg.updatedAt === "string"
            ? msg.updatedAt
            : typeof msg.createdAt === "string"
              ? msg.createdAt
              : null;
        map[`${thread.environmentId}:${thread.id}`] = { text, role, at };
        break;
      }
    }
    return map;
  }, [threads]);

  const activeConversationId =
    pathname === "/botvis" && workspaceMode === "bot" && selectedBotId
      ? (selectedConversationByBot[selectedBotId] ?? null)
      : null;

  const activeThreadKey = useMemo(() => parseActiveThreadKeyFromPathname(pathname), [pathname]);

  const model = useMemo(
    () =>
      buildAllBotSessionsModel({
        bots,
        conversations,
        threads,
        projects,
        claimedThreadKeys,
        taskRuns: taskRunsModel.allRuns,
        localRunReadState,
        livePreviewByThreadKey,
        peekedReplyByThreadKey,
        threadLastVisitedAtById,
        localBotReadState,
        activeConversationId,
        activeThreadKey,
        ...(source === "dialog"
          ? {
              readLimit: Number.MAX_SAFE_INTEGER,
              recentWindowDays: sessionTimeRangeDays(timeRange),
            }
          : {}),
      }),
    [
      activeConversationId,
      activeThreadKey,
      bots,
      claimedThreadKeys,
      conversations,
      livePreviewByThreadKey,
      localBotReadState,
      localRunReadState,
      peekedReplyByThreadKey,
      projects,
      source,
      taskRunsModel.allRuns,
      threadLastVisitedAtById,
      threads,
      timeRange,
    ],
  );

  const pinnedStatus = useMemo(() => resolveAllSessionsPinnedStatus(model, t), [model, t]);

  const markRunRead = useCallback((run: SidebarTaskRunItem) => {
    const readAt = resolveMarkReadTimestamp(getTaskRunActivityAt(run));
    setTaskRunReadOverride(run.key, {
      mode: "read",
      readAt,
    });
  }, []);

  const markAllRead = useCallback((): number => {
    const plan = buildMarkAllUnreadSessionsPlan(model.unreadItems);
    if (plan.count === 0) return 0;

    const existingThreadKeys = new Set(
      threads.map((thread) => `${thread.environmentId}:${thread.id}`),
    );
    const uiState = useUiStateStore.getState();

    for (const botRead of plan.botReads) {
      markBotvisBotReadOptimistic(botRead.botId, botRead.readAt);
      void api.markBotRead(botRead.botId, { readAt: botRead.readAt }).catch(() => undefined);
    }

    const visitedThreadKeys = new Set<string>();
    for (const visit of plan.threadVisits) {
      const scopedKey = `${visit.environmentId}:${visit.threadId}`;
      visitedThreadKeys.add(scopedKey);
      uiState.markThreadVisited(scopedKey, visit.visitedAt);
      // Bot mirrored threads are synced by api.markBotRead above; visit non-Bot threads directly.
      if (!visit.threadId.startsWith("botvis:conv:") && existingThreadKeys.has(scopedKey)) {
        void visitThreadMutation({
          environmentId: visit.environmentId as EnvironmentId,
          input: {
            threadId: ThreadId.make(visit.threadId),
            visitedAt: visit.visitedAt,
          },
        });
      }
    }

    if (plan.taskRuns.length > 0) {
      const batch = buildMarkTaskRunsReadBatch(plan.taskRuns);
      if (Object.keys(batch.readOverrides).length > 0) {
        setTaskRunReadOverrides(batch.readOverrides);
      }
      for (const visit of batch.threadVisits) {
        const scopedKey = `${visit.environmentId}:${visit.threadId}`;
        if (visitedThreadKeys.has(scopedKey)) continue;
        visitedThreadKeys.add(scopedKey);
        uiState.markThreadVisited(scopedKey, visit.visitedAt);
        if (!visit.threadId.startsWith("botvis:conv:") && existingThreadKeys.has(scopedKey)) {
          void visitThreadMutation({
            environmentId: visit.environmentId as EnvironmentId,
            input: {
              threadId: ThreadId.make(visit.threadId),
              visitedAt: visit.visitedAt,
            },
          });
        }
      }
      if (batch.rootTaskIds.length > 0) {
        void api.markTasksRead(batch.rootTaskIds).catch(() => undefined);
      }
    }

    if (source === "dialog" && serverQuerySupported) {
      setQueryNonce((value) => value + 1);
    }

    return plan.count;
  }, [api, model.unreadItems, serverQuerySupported, source, threads, visitThreadMutation]);

  const selectSession = useCallback(
    async (item: AllBotSessionItem) => {
      const request = ++selection.current;
      if (source === "dialog") closeBotvisAllSessionsDialog();

      if (item.taskRun) {
        markRunRead(item.taskRun);
      }

      const isScheduleSession = item.sourceKind === "schedule" || item.isScheduled;

      if (item.conversationId && item.botId) {
        const bot = item.bot;
        if (bot) {
          const hasOtherUnreadForBot = model.unreadItems.some(
            (entry) => entry.botId === item.botId && entry.conversationId !== item.conversationId,
          );
          const unreadNow = isBotCompletionUnread(bot, localBotReadState[bot.id]);
          const hasUnreadOverride = localBotReadState[bot.id]?.mode === "unread";
          if (
            !hasOtherUnreadForBot &&
            (unreadNow || hasUnreadOverride || item.status === "unread")
          ) {
            const readAt = resolveMarkReadTimestamp(bot.lastCompletedAt ?? item.lastActivityAt);
            markBotvisBotReadOptimistic(bot.id, readAt);
            void api
              .markBotRead(bot.id, { readAt, conversationId: item.conversationId })
              .catch(() => {});
          }
        }
        if (source === "dialog") {
          setSidebarViewMode(
            isScheduleSession && getClientSettings().sidebarViewSwitcherEnabled ? "tasks" : "bots",
          );
        }
        setBotvisDraftConversation(item.botId, false);
        selectBotvisBot(item.botId);
        selectBotvisConversation(item.botId, item.conversationId);
        setBotvisSettingsOpen(false);
        setBotvisWorkspaceMode("bot");
        if (pathname !== "/botvis") {
          void navigate({ to: "/$", params: { _splat: "botvis" } });
        }
        return;
      }

      if (item.thread) {
        if (source === "dialog" && isScheduleSession) {
          if (getClientSettings().sidebarViewSwitcherEnabled) {
            setSidebarViewMode("tasks");
          }
        } else if (source === "dialog") {
          const projectRef = resolveTrayThreadProjectRef(
            {
              kind: "thread",
              environmentId: item.thread.environmentId,
              threadId: item.thread.id,
            },
            threads,
            projects,
          );
          if (projectRef) {
            requestSidebarProjectLocate(projectRef);
          } else if (getClientSettings().sidebarViewSwitcherEnabled) {
            setSidebarViewMode("projects");
          }
        }
        void navigate({
          to: "/$environmentId/$threadId",
          params: {
            environmentId: item.thread.environmentId,
            threadId: item.thread.id,
          },
        });
        return;
      }

      if (item.taskRun) {
        const run = item.taskRun;
        if (source === "dialog" && getClientSettings().sidebarViewSwitcherEnabled) {
          setSidebarViewMode("tasks");
        }
        if (run.source === "botvis" && run.occurrenceId) {
          try {
            const ensured = await api.ensureScheduleOccurrenceSession(run.occurrenceId);
            if (request !== selection.current) return;
            upsertBotvisConversation(ensured.conversation);
            bumpBotvisEventVersion();
            setBotvisSettingsOpen(false);
            setBotvisWorkspaceMode("bot");
            setBotvisDraftConversation(ensured.botId, false);
            selectBotvisBot(ensured.botId);
            selectBotvisConversation(ensured.botId, ensured.conversation.id);
            if (pathname !== "/botvis") {
              void navigate({ to: "/$", params: { _splat: "botvis" } });
            }
            return;
          } catch {
            if (request !== selection.current) return;
          }
        }
        if (run.threadId && run.environmentId) {
          void navigate({
            to: "/$environmentId/$threadId",
            params: {
              environmentId: run.environmentId as EnvironmentId,
              threadId: ThreadId.make(run.threadId),
            },
          });
          return;
        }
        if (run.source === "host" && run.environmentId) {
          openBotvisHostScheduleDrawer(run.scheduleId, run.environmentId);
          return;
        }
        openBotvisScheduleDrawer(run.scheduleId);
      }
    },
    [
      api,
      localBotReadState,
      markRunRead,
      model.unreadItems,
      navigate,
      pathname,
      projects,
      source,
      threads,
    ],
  );

  const viewMore = useCallback(() => {
    closeBotvisAllSessionsDialog();
    if (getClientSettings().sidebarViewSwitcherEnabled) {
      setSidebarViewMode("tasks");
    } else {
      openSessionCenter({ groupingMode: "tasks", statusFilter: "all" });
    }
    setBotvisWorkspaceMode("tasks");
    if (pathname !== "/botvis") {
      void navigate({ to: "/$", params: { _splat: "botvis" } });
    }
  }, [navigate, pathname]);

  return {
    model,
    pinnedStatus,
    markAllRead,
    selectSession,
    viewMore,
    timeRange,
    setTimeRange,
    loadingSessions: dialogOpen && serverQuerySupported && loadingSessions,
    loadingMoreSessions,
    hasMoreSessions: activeServerPage?.hasMore ?? false,
    loadedSessionCount: activeServerPage?.threads.length ?? threads.length,
    totalSessionCount: activeServerPage?.totalCount ?? model.items.length,
    hiddenOlderSessionCount: activeServerPage?.hiddenOlderCount ?? 0,
    loadMoreSessions,
    retryLoadSessions: useCallback(() => {
      setQueryNonce((value) => value + 1);
    }, []),
    serverQuerySupported,
    bots,
    projects,
    taskRuns: taskRunsModel.allRuns,
  };
}
