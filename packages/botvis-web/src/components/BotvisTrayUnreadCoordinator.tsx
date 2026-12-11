import { useEffect, useMemo, useRef } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { Schedule, ScheduleOccurrence } from "@botvis/contracts";
import type { DesktopTrayUnreadItem, EnvironmentId, ThreadId } from "@t3tools/contracts";

import { useClaimedSidebarThreadKeys } from "~/product/sidebarThreadClaims";
import {
  requestSidebarProjectLocate,
  setSidebarViewMode,
  setSidebarViewUnreadCounts,
} from "~/sidebarViewMode/sidebarViewMode";
import { useProjects } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useUiStateStore } from "~/uiStateStore";

import {
  markBotvisBotReadOptimistic,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { isBotCompletionUnread, resolveMarkReadTimestamp } from "./BotvisSidebarSection.logic.ts";
import { buildSidebarTasksModel, countUnreadTaskRuns } from "./BotvisTasksSidebarSection.logic.ts";
import {
  buildTrayUnreadState,
  countTrayUnreadByCategory,
  resolveTrayThreadProjectRef,
} from "./BotvisTrayUnreadCoordinator.logic.ts";
import {
  setBotvisSchedulesSnapshot,
  useBotvisSchedulesSnapshot,
  useTaskRunReadState,
} from "./taskRunReadStateStore.ts";
import { resolveBotTrayIconDataUrl, resolveProjectTrayIconDataUrl } from "./trayUnreadIcons.ts";
import { useLiveBotRoster } from "./useLiveBotRoster.ts";

function BotvisTrayUnreadCoordinatorActive() {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const activeEnvironmentId = useBotvisEnvironmentId();

  const { localBotReadState } = useBotvisStore();
  const { bots, conversations, threads, livePreviewByThreadKey } = useLiveBotRoster();
  const projects = useProjects();
  const claimedThreadKeys = useClaimedSidebarThreadKeys();
  const threadLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const localRunReadState = useTaskRunReadState();
  const { schedules, occurrences } = useBotvisSchedulesSnapshot();

  const hostTasksQuery = useEnvironmentQuery(
    activeEnvironmentId
      ? serverEnvironment.scheduledTasksLive({ environmentId: activeEnvironmentId, input: {} })
      : null,
  );

  useBotvisRefreshEffect(async () => {
    const scheduleList = await api.listSchedules().catch(() => [] as Schedule[]);
    const occList = await api
      .listAllScheduleOccurrences({
        limit: 400,
        fallbackSchedules: scheduleList,
      })
      .catch(() => [] as ScheduleOccurrence[]);
    setBotvisSchedulesSnapshot({
      schedules: scheduleList,
      occurrences: occList,
    });
  });

  const trayState = useMemo(
    () =>
      buildTrayUnreadState({
        bots,
        conversations,
        localBotReadState,
        threads,
        projects,
        claimedThreadKeys,
        threadLastVisitedAtById,
        livePreviewByThreadKey,
        t,
      }),
    [
      bots,
      conversations,
      localBotReadState,
      threads,
      projects,
      claimedThreadKeys,
      threadLastVisitedAtById,
      livePreviewByThreadKey,
      t,
    ],
  );

  const taskUnreadCount = useMemo(() => {
    const { allRuns } = buildSidebarTasksModel({
      schedules,
      occurrences,
      bots,
      conversations,
      threads,
      hostTasks: hostTasksQuery.data?.tasks,
      environmentId: activeEnvironmentId,
      locale,
    });
    return countUnreadTaskRuns(allRuns, {
      localRunReadState,
      threadLastVisitedAtById,
    });
  }, [
    activeEnvironmentId,
    bots,
    conversations,
    hostTasksQuery.data?.tasks,
    localRunReadState,
    locale,
    occurrences,
    schedules,
    threadLastVisitedAtById,
    threads,
  ]);

  const sidebarUnreadCounts = useMemo(
    () => countTrayUnreadByCategory(trayState, taskUnreadCount),
    [taskUnreadCount, trayState],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes categorized unread counts to the sidebar bottom mode tabs
  useEffect(() => {
    setSidebarViewUnreadCounts(sidebarUnreadCounts);
  }, [sidebarUnreadCounts]);

  const lastSentRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes running, unread, and recent session summaries (with rasterized icons) to the native desktop tray icon and menu
  useEffect(() => {
    const setTrayUnreadState = window.desktopBridge?.setTrayUnreadState;
    if (!setTrayUnreadState) return;
    let cancelled = false;

    const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));
    const threadsByKey = new Map<string, (typeof threads)[number]>(
      threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread] as const),
    );
    const projectsByKey = new Map<string, (typeof projects)[number]>(
      projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
    );

    const attachIcons = (items: ReadonlyArray<DesktopTrayUnreadItem>) =>
      Promise.all(
        items.map(async (item): Promise<DesktopTrayUnreadItem> => {
          let iconDataUrl: string | undefined;
          if (item.kind === "bot" && item.botId) {
            const bot = botsById.get(item.botId);
            if (bot) {
              iconDataUrl = await resolveBotTrayIconDataUrl(bot);
            }
          } else if (item.kind === "thread" && item.environmentId && item.threadId) {
            const thread = threadsByKey.get(`${item.environmentId}:${item.threadId}`);
            const project = thread
              ? projectsByKey.get(`${thread.environmentId}:${thread.projectId}`)
              : undefined;
            iconDataUrl = await resolveProjectTrayIconDataUrl(project, item.title);
          }
          return iconDataUrl ? { ...item, iconDataUrl } : item;
        }),
      );

    void (async () => {
      const [itemsWithIcons, runningItemsWithIcons, recentItemsWithIcons] = await Promise.all([
        attachIcons(trayState.items),
        attachIcons(trayState.runningItems ?? []),
        attachIcons(trayState.recentItems ?? []),
      ]);
      if (cancelled) return;
      const nextState = {
        ...trayState,
        items: itemsWithIcons,
        runningItems: runningItemsWithIcons,
        recentItems: recentItemsWithIcons,
      };
      const serialized = JSON.stringify(nextState);
      if (lastSentRef.current === serialized) return;
      lastSentRef.current = serialized;
      await setTrayUnreadState(nextState);
    })().catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [bots, projects, threads, trayState]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to native desktop tray item clicks and navigates to the selected bot conversation or project thread
  useEffect(() => {
    const onTrayUnreadItemClick = window.desktopBridge?.onTrayUnreadItemClick;
    if (!onTrayUnreadItemClick) return;
    return onTrayUnreadItemClick((item: DesktopTrayUnreadItem) => {
      if (item.kind === "bot" && item.botId) {
        const targetBot = bots.find((entry) => entry.id === item.botId);
        if (targetBot) {
          const isUnread = isBotCompletionUnread(targetBot, localBotReadState[targetBot.id]);
          const hasUnreadOverride = localBotReadState[targetBot.id]?.mode === "unread";
          if (isUnread || hasUnreadOverride) {
            const readAt = resolveMarkReadTimestamp(targetBot.lastCompletedAt);
            markBotvisBotReadOptimistic(targetBot.id, readAt);
            void api.markBotRead(targetBot.id, { readAt }).catch(() => undefined);
          }
        }
        setSidebarViewMode("bots");
        selectBotvisBot(item.botId);
        if (item.conversationId) {
          setBotvisDraftConversation(item.botId, false);
          selectBotvisConversation(item.botId, item.conversationId);
        }
        if (pathname !== "/botvis") {
          void navigate({ to: "/$", params: { _splat: "botvis" } });
        }
        return;
      }

      if (item.kind === "thread" && item.environmentId && item.threadId) {
        const projectRef = resolveTrayThreadProjectRef(item, threads, projects);
        if (projectRef) {
          requestSidebarProjectLocate(projectRef);
        }
        void navigate({
          to: "/$environmentId/$threadId",
          params: {
            environmentId: item.environmentId as EnvironmentId,
            threadId: item.threadId as ThreadId,
          },
        });
      }
    });
  }, [api, bots, localBotReadState, navigate, pathname, projects, threads]);

  return null;
}

export function BotvisTrayUnreadCoordinator() {
  if (typeof window === "undefined") {
    return null;
  }
  return <BotvisTrayUnreadCoordinatorActive />;
}
