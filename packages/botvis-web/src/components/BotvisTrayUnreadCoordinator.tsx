import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { minuteTick } from "@t3tools/client-runtime/clock";
import type { DesktopTrayUnreadItem, EnvironmentId, ThreadId } from "@t3tools/contracts";

import { useClaimedSidebarThreadKeys } from "~/product/sidebarThreadClaims";
import {
  requestSidebarProjectLocate,
  setSidebarFeedbackUnreadCount,
  setSidebarInboxPendingCount,
  setSidebarViewMode,
  setSidebarViewUnreadCounts,
} from "~/sidebarViewMode/sidebarViewMode";
import { useProjects } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useUiStateStore } from "~/uiStateStore";
import { getClientSettings } from "~/hooks/useSettings";
import { hasDesktopNotifications, showDesktopNotification } from "~/threadNotifications";
import { toastManager } from "~/components/ui/toast";

import {
  markBotvisBotReadOptimistic,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
  setBotvisWorkspaceMode,
  subscribeProactiveNotifications,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { resolveActiveConversationForBot } from "./botLiveStatus.logic.ts";
import { isBotCompletionUnread, resolveMarkReadTimestamp } from "./BotvisSidebarSection.logic.ts";
import {
  buildSidebarTasksModel,
  countTaskRunBadgeCounts,
  isTaskRunSilenced,
} from "./BotvisTasksSidebarSection.logic.ts";
import { setSilentScheduleTargets } from "@t3tools/client-runtime/state/task-run-badges";
import {
  buildSidebarCategoryBadgeCounts,
  buildTrayStructuralSignature,
  buildTrayUnreadState,
  resolveTrayThreadProjectRef,
  TRAY_PREVIEW_THROTTLE_MS,
  TRAY_STRUCTURAL_DEBOUNCE_MS,
} from "./BotvisTrayUnreadCoordinator.logic.ts";
import {
  registerClearTaskRunAlertsHandler,
  useBotvisSchedulesSnapshot,
  useTaskRunReadState,
} from "./taskRunReadStateStore.ts";
import { resolveBotTrayIconDataUrl, resolveProjectTrayIconDataUrl } from "./trayUnreadIcons.ts";
import { useClearTaskRunAlerts } from "./useClearTaskRunAlerts.ts";
import { useBotvisScheduleRefresh } from "./refreshBotvisSchedules.ts";
import { useLiveBotRoster } from "./useLiveBotRoster.ts";

function localDayStart(): number {
  return new Date(`${minuteTick.getSnapshot()}Z`).setHours(0, 0, 0, 0);
}

function BotvisTrayUnreadCoordinatorActive() {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const activeEnvironmentId = useBotvisEnvironmentId();

  const { badges, localBotReadState, selectedConversationByBot } = useBotvisStore();
  const { bots, conversations, threads, livePreviewByThreadKey } = useLiveBotRoster();
  const projects = useProjects();
  const claimedThreadKeys = useClaimedSidebarThreadKeys();
  const threadLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const localRunReadState = useTaskRunReadState();
  const { schedules, occurrences } = useBotvisSchedulesSnapshot(activeEnvironmentId);

  const hostTasksQuery = useEnvironmentQuery(
    activeEnvironmentId
      ? serverEnvironment.scheduledTasksLive({ environmentId: activeEnvironmentId, input: {} })
      : null,
  );

  useBotvisScheduleRefresh(api, activeEnvironmentId);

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

  const silentScheduleTargets = useMemo(() => {
    const conversationIds = new Set<string>();
    const threadKeys = new Set<string>();
    const taskIds = new Set<string>();
    const occurrenceIds = new Set<string>();
    const scheduledTaskThreadKeys = new Set<string>();
    for (const conv of conversations) {
      if (conv.id.startsWith("conv_sched_") && activeEnvironmentId) {
        scheduledTaskThreadKeys.add(`${activeEnvironmentId}:botvis:conv:${conv.id}`);
      }
      if (conv.silent !== true) continue;
      conversationIds.add(conv.id);
      if (activeEnvironmentId) {
        threadKeys.add(`${activeEnvironmentId}:botvis:conv:${conv.id}`);
      }
    }
    for (const run of taskRunsModel.allRuns) {
      if (run.threadId && run.environmentId) {
        scheduledTaskThreadKeys.add(`${run.environmentId}:${run.threadId}`);
      }
      if (!isTaskRunSilenced(run)) {
        if (run.conversationId) conversationIds.delete(run.conversationId);
        if (run.rootTaskId) conversationIds.delete(`conv_sched_${run.rootTaskId}`);
        if (run.occurrenceId) conversationIds.delete(`conv_sched_occ_${run.occurrenceId}`);
        if (run.threadId && run.environmentId) {
          threadKeys.delete(`${run.environmentId}:${run.threadId}`);
        }
        continue;
      }
      if (run.conversationId) {
        conversationIds.add(run.conversationId);
      }
      if (run.rootTaskId) {
        taskIds.add(run.rootTaskId);
        conversationIds.add(`conv_sched_${run.rootTaskId}`);
      }
      if (run.occurrenceId) {
        occurrenceIds.add(run.occurrenceId);
        conversationIds.add(`conv_sched_occ_${run.occurrenceId}`);
      }
      if (run.threadId && run.environmentId) {
        threadKeys.add(`${run.environmentId}:${run.threadId}`);
      }
    }
    return { conversationIds, threadKeys, taskIds, occurrenceIds, scheduledTaskThreadKeys };
  }, [activeEnvironmentId, conversations, taskRunsModel.allRuns]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shares silent schedule targets with Bot roster and desktop notification suppression
  useEffect(() => {
    setSilentScheduleTargets(silentScheduleTargets);
  }, [silentScheduleTargets]);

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
        silentConversationIds: silentScheduleTargets.conversationIds,
        scheduledTaskThreadKeys: silentScheduleTargets.scheduledTaskThreadKeys,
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
      silentScheduleTargets.conversationIds,
      silentScheduleTargets.scheduledTaskThreadKeys,
      t,
    ],
  );

  const taskBadgeCounts = useMemo(
    () =>
      countTaskRunBadgeCounts(taskRunsModel.allRuns, {
        localRunReadState,
        threadLastVisitedAtById,
      }),
    [localRunReadState, taskRunsModel.allRuns, threadLastVisitedAtById],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes live decision inbox and unread feedback counts to the sidebar badges
  useEffect(() => {
    setSidebarInboxPendingCount(badges.pendingInboxDecisions);
    setSidebarFeedbackUnreadCount(badges.unreadFeedbackReplies);
  }, [badges.pendingInboxDecisions, badges.unreadFeedbackReplies]);

  const { clearAllAlerts: clearAllTaskAlerts } = useClearTaskRunAlerts({
    allRuns: taskRunsModel.allRuns,
    threads,
    hostTasks: hostTasksQuery.data?.tasks,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes the active task-alert clear handler to command palette actions
  useEffect(() => {
    return registerClearTaskRunAlertsHandler(clearAllTaskAlerts);
  }, [clearAllTaskAlerts]);

  const sidebarUnreadCounts = useMemo(
    () =>
      buildSidebarCategoryBadgeCounts({
        bots,
        conversations,
        localBotReadState,
        threads,
        projects,
        claimedThreadKeys,
        threadLastVisitedAtById,
        livePreviewByThreadKey,
        silentConversationIds: silentScheduleTargets.conversationIds,
        scheduledTaskThreadKeys: silentScheduleTargets.scheduledTaskThreadKeys,
        taskCounts: taskBadgeCounts,
      }),
    [
      bots,
      claimedThreadKeys,
      conversations,
      livePreviewByThreadKey,
      localBotReadState,
      projects,
      silentScheduleTargets.conversationIds,
      silentScheduleTargets.scheduledTaskThreadKeys,
      taskBadgeCounts,
      threadLastVisitedAtById,
      threads,
    ],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes categorized unread counts to the sidebar bottom mode tabs
  useEffect(() => {
    setSidebarViewUnreadCounts(sidebarUnreadCounts);
  }, [sidebarUnreadCounts]);

  const lastSentRef = useRef<string | null>(null);
  const lastSentStructuralRef = useRef<string | null>(null);
  const lastSentAtRef = useRef<number>(0);
  const flushTimerRef = useRef<number | null>(null);
  const flushScheduledAtRef = useRef<number>(Number.POSITIVE_INFINITY);
  const flushGenRef = useRef<number>(0);
  const unmountedRef = useRef<boolean>(false);
  const latestTrayInputsRef = useRef({ bots, projects, threads, trayState });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes running, unread, and recent session summaries (with rasterized icons) to the native desktop tray icon and menu, throttling streaming preview churn
  useEffect(() => {
    latestTrayInputsRef.current = { bots, projects, threads, trayState };
    const setTrayUnreadState = window.desktopBridge?.setTrayUnreadState;
    if (!setTrayUnreadState) return;

    const structuralSig = buildTrayStructuralSignature(trayState);
    const isFirstSync = lastSentRef.current === null;
    const isStructuralChange = isFirstSync || structuralSig !== lastSentStructuralRef.current;

    const now = Date.now();
    const minInterval = isFirstSync
      ? 0
      : isStructuralChange
        ? TRAY_STRUCTURAL_DEBOUNCE_MS
        : TRAY_PREVIEW_THROTTLE_MS;
    const elapsed = now - lastSentAtRef.current;
    const delayMs = Math.max(0, minInterval - elapsed);
    const desiredRunAt = now + delayMs;

    const flushTrayState = () => {
      flushTimerRef.current = null;
      flushScheduledAtRef.current = Number.POSITIVE_INFINITY;
      const gen = (flushGenRef.current += 1);
      const current = latestTrayInputsRef.current;
      const botsById = new Map(current.bots.map((bot) => [bot.id, bot] as const));
      const threadsByKey = new Map<string, (typeof current.threads)[number]>(
        current.threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread] as const),
      );
      const projectsByKey = new Map<string, (typeof current.projects)[number]>(
        current.projects.map(
          (project) => [`${project.environmentId}:${project.id}`, project] as const,
        ),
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

      const snapshotState = current.trayState;
      const snapshotStructuralSig = buildTrayStructuralSignature(snapshotState);

      void (async () => {
        const [itemsWithIcons, runningItemsWithIcons, recentItemsWithIcons] = await Promise.all([
          attachIcons(snapshotState.items),
          attachIcons(snapshotState.runningItems ?? []),
          attachIcons(snapshotState.recentItems ?? []),
        ]);
        if (unmountedRef.current || gen !== flushGenRef.current) return;
        const nextState = {
          ...snapshotState,
          items: itemsWithIcons,
          runningItems: runningItemsWithIcons,
          recentItems: recentItemsWithIcons,
        };
        const serialized = JSON.stringify(nextState);
        if (lastSentRef.current === serialized) return;
        lastSentRef.current = serialized;
        lastSentStructuralRef.current = snapshotStructuralSig;
        lastSentAtRef.current = Date.now();
        await setTrayUnreadState(nextState);
      })().catch(() => undefined);
    };

    if (flushTimerRef.current !== null && flushScheduledAtRef.current <= desiredRunAt) {
      return;
    }
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
      flushScheduledAtRef.current = Number.POSITIVE_INFINITY;
    }
    if (delayMs === 0) {
      flushTrayState();
    } else {
      flushScheduledAtRef.current = desiredRunAt;
      flushTimerRef.current = window.setTimeout(flushTrayState, delayMs);
    }
  }, [bots, projects, threads, trayState]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending tray sync timer on unmount
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
        flushScheduledAtRef.current = Number.POSITIVE_INFINITY;
      }
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- surfaces high-priority proactive assistant alerts via desktop notification or toast
  useEffect(
    () =>
      subscribeProactiveNotifications((lastEvent) => {
        const payload = lastEvent.payload as {
          eventId?: string;
          botId?: string;
          conversationId?: string;
          title?: string;
          body?: string;
        };
        const eventKey = payload.eventId || lastEvent.id;
        const botId = payload.botId || "bot-default";
        const convId = payload.conversationId || null;
        const title = payload.title?.trim() || t("Proactive reminder", "主动助手提醒");
        const body = payload.body?.trim() || "";
        const openTarget = () => {
          setSidebarViewMode("bots");
          selectBotvisBot(botId);
          setBotvisWorkspaceMode("bot");
          if (convId) {
            setBotvisDraftConversation(botId, false);
            selectBotvisConversation(botId, convId);
          }
          if (pathname !== "/botvis") {
            void navigate({ to: "/$", params: { _splat: "botvis" } });
          }
        };
        const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
        const isVisibleFocused = document.visibilityState === "visible" && document.hasFocus();
        if (isVisibleFocused && inAppNotificationsEnabled) {
          toastManager.add({
            type: "info",
            title,
            description: body,
            actionProps: {
              children: t("Open", "查看"),
              onClick: openTarget,
            },
          });
          return;
        }
        if (hasDesktopNotifications(notificationMode)) {
          showDesktopNotification({
            tag: `proactive:${eventKey}`,
            title,
            body,
            silent: true,
            onClick: openTarget,
          });
        }
      }),
    [navigate, pathname, t],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to native desktop tray item clicks and navigates to the selected bot conversation or project thread
  useEffect(() => {
    const onTrayUnreadItemClick = window.desktopBridge?.onTrayUnreadItemClick;
    if (!onTrayUnreadItemClick) return;
    return onTrayUnreadItemClick((item: DesktopTrayUnreadItem) => {
      if (item.kind === "bot" && item.botId) {
        const targetBot = bots.find((entry) => entry.id === item.botId);
        const currentConversationId = selectedConversationByBot[item.botId] ?? null;
        const targetConversationId =
          item.conversationId ??
          resolveActiveConversationForBot({
            botId: item.botId,
            conversations,
            threads,
            currentConversationId,
            threadLastVisitedAtById,
            silentConversationIds: silentScheduleTargets.conversationIds,
            pendingConfirmationConversationIds: targetBot?.pendingConfirmationConversationIds
              ?.length
              ? new Set(targetBot.pendingConfirmationConversationIds)
              : undefined,
          });
        if (targetBot) {
          const isUnread = isBotCompletionUnread(targetBot, localBotReadState[targetBot.id]);
          const hasUnreadOverride = localBotReadState[targetBot.id]?.mode === "unread";
          if (isUnread || hasUnreadOverride) {
            const readAt = resolveMarkReadTimestamp(targetBot.lastCompletedAt);
            const scopedReadConvId = targetConversationId ?? currentConversationId;
            markBotvisBotReadOptimistic(targetBot.id, readAt);
            void api
              .markBotRead(
                targetBot.id,
                scopedReadConvId
                  ? { readAt, conversationId: scopedReadConvId }
                  : { readAt, syncThreads: false },
              )
              .catch(() => undefined);
          }
        }
        setSidebarViewMode("bots");
        selectBotvisBot(item.botId);
        if (targetConversationId) {
          setBotvisDraftConversation(item.botId, false);
          selectBotvisConversation(item.botId, targetConversationId);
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
  }, [
    api,
    bots,
    conversations,
    localBotReadState,
    navigate,
    pathname,
    projects,
    selectedConversationByBot,
    silentScheduleTargets.conversationIds,
    threadLastVisitedAtById,
    threads,
  ]);

  return null;
}

export function BotvisTrayUnreadCoordinator() {
  if (typeof window === "undefined") {
    return null;
  }
  return <BotvisTrayUnreadCoordinatorActive />;
}
