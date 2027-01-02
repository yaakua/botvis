import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { StackActions, useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  buildTaskRunsReadBatch,
  buildUndoClearTaskRunsBatch,
  collectClearableUnreadTaskRuns,
  isTaskRunSilenced,
  isTaskRunUnread,
  type TaskRunLocalReadOverride,
} from "@t3tools/client-runtime/state/task-run-badges";
import { AuthOrchestrationOperateScope, ThreadId, type EnvironmentId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { Toast } from "../../components/ui/Toast";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import {
  startOpeningEnvironmentThread,
  steadyNavigationThreadShellsAtom,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceState } from "../../state/workspace";
import { useAtomValueWhileVisible, useHomeRouteVisible } from "../home/home-route-visibility";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import type { WorkspaceListHeaderProps } from "../layout/workspace/WorkspaceListHeader.types";
import {
  useWorkspaceTabScrollToTop,
  useWorkspaceTabs,
} from "../layout/workspace/WorkspaceTabsContext";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { openSettings } from "../settings/settings-navigation";
import { WorkspaceViewToggle } from "./WorkspaceViewToggle";
import { ActionPillButton } from "./ActionPillButton";
import { botvisMobileApi } from "./api";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import { DemoConversationModal } from "./DemoConversationModal";
import { DemoFirstUseHero } from "./DemoFirstUseHero";
import { DemoModeBanner } from "./DemoModeBanner";
import {
  disableBotvisDemoMode,
  enableBotvisDemoMode,
  isBotvisDemoEnvironmentId,
  resolveDemoScheduleRunTarget,
} from "./demoWorkspace";
import {
  formatRelativeTime,
  formatShortTime,
  useBotvisMobileLocale,
  useBotvisMobileText,
} from "./i18n";
import {
  buildMobileRunListRows,
  buildMobileScheduleRuns,
  filterMobileScheduleRuns,
  filterUnifiedSchedules,
  formatMobileRunDuration,
  formatMobileRunTime,
  formatScheduleRuleLabel,
  getUnifiedScheduleLastError,
  getUnifiedScheduleTitle,
  isScheduleSubscriptionLoading,
  resolveCachedBotRunThreadId,
  resolveMobileTaskRunRowPresentation,
  resolveUnifiedScheduleStatus,
  sortUnifiedSchedules,
  summarizeMobileScheduleRuns,
  summarizeUnifiedSchedules,
  toUnifiedBotScheduleItem,
  toUnifiedProjectScheduleItem,
  type MobileRunFilter,
  type MobileRunListRow,
  type MobileScheduleRunItem,
  type MobileSchedulesViewMode,
  type UnifiedMobileScheduleItem,
  type UnifiedScheduleFilter,
  type UnifiedScheduleStatus,
} from "./schedules.logic";
import {
  bumpBotvisMobileRefresh,
  clearMobileThreadVisited,
  getMobileScheduleRunReadState,
  markMobileScheduleRunRead,
  markMobileThreadVisited,
  restoreMobileScheduleRunReadOverrides,
  setMobileScheduleRunReadOverrides,
  useBotvisWorkspaceSnapshotView,
  useMobileScheduleRunReadState,
  usePrimaryBotvisEnvironment,
} from "./state";
import type { ScheduleOccurrence } from "./types";

async function ensureRunThread(run: MobileScheduleRunItem) {
  try {
    let conversationId = run.conversationId;
    if (!conversationId && run.occurrenceId) {
      const session = await botvisMobileApi.ensureScheduleOccurrenceSession(
        run.environmentId,
        run.occurrenceId,
      );
      const ensuredThreadId = session.threadId.trim();
      if (ensuredThreadId.length > 0) {
        return { ok: true, threadId: ensuredThreadId } as const;
      }
      conversationId = session.conversation.id;
    }
    if (!conversationId) throw new Error("Missing conversation ID");
    const { threadId } = await botvisMobileApi.ensureConversationThread(
      run.environmentId,
      conversationId,
    );
    return { ok: true, threadId } as const;
  } catch (error) {
    return { ok: false, error } as const;
  }
}

export type ScheduleDetailRouteParams = {
  readonly environmentId: string;
  readonly kind: "bot" | "project";
  readonly scheduleId: string;
};

type SchedulesStackRoutes = {
  ScheduleDetail: ScheduleDetailRouteParams;
};

type SchedulesTabListRow =
  | MobileRunListRow
  | {
      readonly kind: "schedule";
      readonly key: string;
      readonly item: UnifiedMobileScheduleItem;
    };

const INITIAL_NESTED_RUNS_PER_SCHEDULE = 3;
const CLEAR_ALERTS_UNDO_TOAST_MS = 5000;

function localDayStart(): number {
  return new Date(`${minuteTick.getSnapshot()}Z`).setHours(0, 0, 0, 0);
}

interface ClearAlertsUndoState {
  readonly key: number;
  readonly environmentId: EnvironmentId;
  readonly clearedRuns: ReadonlyArray<MobileScheduleRunItem>;
  readonly previousOverrides: Readonly<Record<string, TaskRunLocalReadOverride | undefined>>;
  readonly existingThreadIds: ReadonlySet<string>;
}

function scheduleStatusTone(
  status: UnifiedScheduleStatus,
  t: (en: string, zh: string) => string,
): StatusTone {
  switch (status) {
    case "running":
      return {
        label: t("Running", "运行中"),
        pillClassName: "bg-adaptive-sky-500-a12-a16",
        textClassName: "text-adaptive-sky-700-300",
        dotClassName: "bg-adaptive-sky-600-400",
        breathing: true,
      };
    case "succeeded":
      return {
        label: t("Succeeded", "成功"),
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
    case "failed":
      return {
        label: t("Failed", "失败"),
        pillClassName: "bg-danger",
        textClassName: "text-danger-foreground",
      };
    case "paused":
      return {
        label: t("Paused", "已暂停"),
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      };
    case "pending":
      return {
        label: t("Pending", "待运行"),
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
  }
}

export function SchedulesTabScreen(
  props: {
    readonly active?: boolean;
    readonly embeddedSearchQuery?: string;
    readonly embeddedScrollToTopRef?: { current: (() => void) | null } | undefined;
    readonly sidebar?: WorkspaceListHeaderProps["sidebar"];
    readonly disableRefreshControl?: boolean;
    readonly onScrollAtTopChange?: (atTop: boolean) => void;
  } = {},
) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const navigation = useNavigation<NativeStackNavigationProp<SchedulesStackRoutes>>();
  const selectDetail = useSelectWorkspaceDetail();
  const workspace = useWorkspaceTabs();
  const selectTab = useSelectWorkspaceTab();
  const insets = useSafeAreaInsets();
  const topInset = useContentTopInset();
  const embedded = props.embeddedSearchQuery !== undefined;
  const contentTopInset = embedded ? 0 : topInset;
  const listRef = useRef<LegendListRef>(null);
  const { embeddedScrollToTopRef } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes imperative scroll-to-top handle to parent SessionCenter pager
  useEffect(() => {
    if (!embeddedScrollToTopRef) return;
    embeddedScrollToTopRef.current = () => {
      void listRef.current?.scrollToOffset({
        offset: -contentTopInset,
        animated: true,
      });
    };
    return () => {
      embeddedScrollToTopRef.current = null;
    };
  }, [contentTopInset, embeddedScrollToTopRef]);
  useWorkspaceTabScrollToTop("schedules", () => {
    void listRef.current?.scrollToOffset({
      offset: -contentTopInset,
      animated: true,
    });
  });
  const columnSafeBottom = useNativeColumnLayoutMetrics()?.safeArea.bottom;
  const bottomSafeArea =
    Platform.OS === "ios" ? (columnSafeBottom ?? insets.bottom) : insets.bottom;

  const isActive = props.active !== false;
  const { state: _catalogState } = useWorkspaceState();
  const primaryEnv = usePrimaryBotvisEnvironment();
  const homeVisible = useHomeRouteVisible();
  const snapshot = useBotvisWorkspaceSnapshotView(primaryEnv.environmentId, {
    subscribe: !props.disableRefreshControl,
    deferInitialFetch: !isActive,
  });
  const workspaceProjects = useProjects();
  const allThreads = useAtomValueWhileVisible(
    steadyNavigationThreadShellsAtom,
    isActive && (embedded ? true : homeVisible),
  );
  const hostTasksQuery = useEnvironmentQuery(
    primaryEnv.environmentId
      ? serverEnvironment.scheduledTasksLive({ environmentId: primaryEnv.environmentId, input: {} })
      : null,
  );
  const runHostTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "botvis mobile schedule run now",
    reportFailure: false,
  });
  const visitThread = useAtomCommand(threadEnvironment.visit, {
    reportFailure: false,
  });
  const markThreadUnread = useAtomCommand(threadEnvironment.markUnread, {
    reportFailure: false,
  });
  const localRunReadState = useMobileScheduleRunReadState(primaryEnv.environmentId);
  const todayMs = useSyncExternalStore(minuteTick.subscribe, localDayStart, localDayStart);

  const [viewMode, setViewMode] = useState<MobileSchedulesViewMode>("runs");
  const [runFilter, setRunFilter] = useState<MobileRunFilter>("all");
  const [scheduleFilter, setScheduleFilter] = useState<UnifiedScheduleFilter>("all");
  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const [triggeringKey, setTriggeringKey] = useState<string | null>(null);
  const [openingRunKey, setOpeningRunKey] = useState<string | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [expandedScheduleKeys, setExpandedScheduleKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [dateExpandedOverrides, setDateExpandedOverrides] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [clearUndoToast, setClearUndoToast] = useState<ClearAlertsUndoState | null>(null);
  const [demoRunTarget, setDemoRunTarget] = useState<{
    readonly botId: string;
    readonly botAvatar?: string | null | undefined;
    readonly botName: string;
    readonly conversationId: string;
    readonly subtitle: string;
  } | null>(null);
  const isDemoMode = isBotvisDemoEnvironmentId(primaryEnv.environmentId);
  const clearUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearUndoNonceRef = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the pending undo-toast auto-dismiss timer when unmounting
  useEffect(
    () => () => {
      if (clearUndoTimerRef.current !== null) {
        clearTimeout(clearUndoTimerRef.current);
        clearUndoTimerRef.current = null;
      }
    },
    [],
  );
  const searchQuery =
    props.embeddedSearchQuery ??
    (Platform.OS === "android"
      ? localSearchQuery
      : (workspace?.state.tabs.schedules.query ?? localSearchQuery));
  const setSearchQuery = (query: string) => {
    if (Platform.OS !== "android" && workspace) {
      workspace.dispatch({ type: "query", query, tab: "schedules" });
    } else {
      setLocalSearchQuery(query);
    }
  };

  const allOccurrences = snapshot.occurrences;
  const latestOccurrencesById = new Map<string, ScheduleOccurrence>();
  for (const occ of allOccurrences) {
    const existing = latestOccurrencesById.get(occ.scheduleId);
    if (!existing || occ.scheduledAt > existing.scheduledAt) {
      latestOccurrencesById.set(occ.scheduleId, occ);
    }
  }

  const botNameById = new Map<string, string>();
  const botAvatarById = new Map<string, string | null>();
  for (const bot of snapshot.bots) {
    botNameById.set(bot.id, bot.name);
    botAvatarById.set(bot.id, bot.avatar ?? null);
  }

  const projectTitleById = new Map<string, string>();
  for (const proj of snapshot.projects) {
    projectTitleById.set(proj.id, proj.name);
  }
  for (const proj of workspaceProjects) {
    if (primaryEnv.environmentId === null || proj.environmentId === primaryEnv.environmentId) {
      projectTitleById.set(proj.id, proj.title);
    }
  }

  const unifiedItems: UnifiedMobileScheduleItem[] = [];
  if (primaryEnv.environmentId !== null) {
    for (const schedule of snapshot.schedules) {
      unifiedItems.push(
        toUnifiedBotScheduleItem({
          environmentId: primaryEnv.environmentId,
          schedule,
          botName: botNameById.get(schedule.botId) ?? schedule.botId,
          latestOccurrence: latestOccurrencesById.get(schedule.id) ?? null,
        }),
      );
    }
    for (const task of hostTasksQuery.data?.tasks ?? []) {
      unifiedItems.push(
        toUnifiedProjectScheduleItem({
          environmentId: primaryEnv.environmentId,
          task,
          projectName: projectTitleById.get(task.projectId) ?? task.projectId,
          timezone: hostTasksQuery.data?.timeZone ?? null,
        }),
      );
    }
  }

  const sortedItems = sortUnifiedSchedules(unifiedItems);
  const scheduleSummary = summarizeUnifiedSchedules(sortedItems);
  const filteredScheduleItems = filterUnifiedSchedules(sortedItems, scheduleFilter, searchQuery);

  const envThreads =
    primaryEnv.environmentId !== null
      ? allThreads.filter((thread) => thread.environmentId === primaryEnv.environmentId)
      : [];
  const envThreadIds = new Set(envThreads.map((thread) => String(thread.id)));
  const conversationIds = new Set(snapshot.conversations.map((conv) => conv.id));

  const nowDate = new Date(todayMs);
  const { allRuns, runsByScheduleKey } =
    primaryEnv.environmentId !== null
      ? buildMobileScheduleRuns({
          environmentId: primaryEnv.environmentId,
          schedules: sortedItems,
          occurrences: allOccurrences,
          botAvatarById,
          conversationIds,
          threads: envThreads,
          now: nowDate,
        })
      : { allRuns: [], runsByScheduleKey: new Map<string, ReadonlyArray<MobileScheduleRunItem>>() };

  const visibleRuns = allRuns.filter((run) => !isTaskRunSilenced(run));
  const clearableUnreadRuns = collectClearableUnreadTaskRuns(visibleRuns, {
    localRunReadState,
  });
  const clearableUnreadCount = clearableUnreadRuns.length;
  const hasUnreadFailedRun = clearableUnreadRuns.some((run) => run.status === "failed");

  const runSummary = summarizeMobileScheduleRuns(visibleRuns, nowDate);
  const filteredRuns = filterMobileScheduleRuns(visibleRuns, runFilter, searchQuery);
  const hasSearchQuery = searchQuery.trim().length > 0;
  const runRows = buildMobileRunListRows(filteredRuns, locale, nowDate, {
    dateExpandedOverrides,
    expandAllDates: hasSearchQuery,
  });
  const hasAnyEarlierLoadedRun = runSummary.total > runSummary.todayTotal;

  const listRows: ReadonlyArray<SchedulesTabListRow> =
    viewMode === "runs"
      ? runRows
      : filteredScheduleItems.map((item) => ({
          kind: "schedule" as const,
          key: item.key,
          item,
        }));

  const dismissClearUndoToast = () => {
    if (clearUndoTimerRef.current !== null) {
      clearTimeout(clearUndoTimerRef.current);
      clearUndoTimerRef.current = null;
    }
    setClearUndoToast(null);
  };

  const handleClearAllAlerts = () => {
    const environmentId = primaryEnv.environmentId;
    if (!environmentId || clearableUnreadRuns.length === 0) return;

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    const currentReads = getMobileScheduleRunReadState(environmentId);
    const previousOverrides: Record<string, TaskRunLocalReadOverride | undefined> = {};
    const rootTaskIds = new Set<string>();
    for (const run of clearableUnreadRuns) {
      previousOverrides[run.key] = currentReads[run.key];
      if (run.rootTaskId) {
        rootTaskIds.add(run.rootTaskId);
      }
    }

    const batch = buildTaskRunsReadBatch(clearableUnreadRuns);
    setMobileScheduleRunReadOverrides(environmentId, batch.readOverrides);

    const existingThreadIds = new Set(envThreads.map((thread) => String(thread.id)));
    for (const visit of batch.threadVisits) {
      markMobileThreadVisited(
        visit.environmentId as EnvironmentId,
        visit.threadId,
        visit.visitedAt,
      );
      if (existingThreadIds.has(visit.threadId)) {
        void visitThread({
          environmentId: visit.environmentId as EnvironmentId,
          input: {
            threadId: ThreadId.make(visit.threadId),
            visitedAt: visit.visitedAt,
          },
        });
      }
    }

    if (rootTaskIds.size > 0) {
      void botvisMobileApi.markTasksRead(environmentId, [...rootTaskIds]).catch(() => undefined);
    }

    if (clearUndoTimerRef.current !== null) {
      clearTimeout(clearUndoTimerRef.current);
    }
    const undoKey = ++clearUndoNonceRef.current;
    setClearUndoToast({
      key: undoKey,
      environmentId,
      clearedRuns: [...clearableUnreadRuns],
      previousOverrides,
      existingThreadIds,
    });
    clearUndoTimerRef.current = setTimeout(() => {
      clearUndoTimerRef.current = null;
      setClearUndoToast((current) => (current?.key === undoKey ? null : current));
    }, CLEAR_ALERTS_UNDO_TOAST_MS);
  };

  const handleUndoClearAlerts = () => {
    if (!clearUndoToast) return;
    const snapshotToRestore = clearUndoToast;
    dismissClearUndoToast();
    void Haptics.selectionAsync().catch(() => {});

    const undoBatch = buildUndoClearTaskRunsBatch(
      snapshotToRestore.clearedRuns,
      snapshotToRestore.previousOverrides,
    );
    restoreMobileScheduleRunReadOverrides(
      snapshotToRestore.environmentId,
      undoBatch.restoredOverrides,
    );
    for (const revert of undoBatch.threadUnreads) {
      clearMobileThreadVisited(revert.environmentId as EnvironmentId, revert.threadId);
      if (snapshotToRestore.existingThreadIds.has(revert.threadId)) {
        void markThreadUnread({
          environmentId: revert.environmentId as EnvironmentId,
          input: { threadId: ThreadId.make(revert.threadId) },
        });
      }
    }
  };

  const handleRefresh = async () => {
    setManualRefreshing(true);
    hostTasksQuery.refresh();
    await snapshot.refresh().catch(() => undefined);
    setManualRefreshing(false);
  };

  const openThreadById = (environmentId: EnvironmentId, threadId: ThreadId) => {
    startOpeningEnvironmentThread(environmentId, threadId);
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(environmentId),
        threadId: String(threadId),
      },
    });
  };

  const openScheduleDetailById = (input: {
    readonly environmentId: EnvironmentId;
    readonly kind: "bot" | "project";
    readonly scheduleId: string;
  }) => {
    void Haptics.selectionAsync().catch(() => {});
    navigation.navigate("ScheduleDetail", {
      environmentId: String(input.environmentId),
      kind: input.kind,
      scheduleId: input.scheduleId,
    });
  };

  const openScheduleDetail = (item: UnifiedMobileScheduleItem) => {
    openScheduleDetailById({
      environmentId: item.environmentId,
      kind: item.kind,
      scheduleId: item.id,
    });
  };

  const syncRunReadToServer = (run: MobileScheduleRunItem, threadId: ThreadId | null) => {
    const readAt = markMobileScheduleRunRead(run);
    if (threadId) {
      markMobileThreadVisited(run.environmentId, String(threadId), readAt);
      void visitThread({
        environmentId: run.environmentId,
        input: {
          threadId,
          visitedAt: readAt,
        },
      });
    }
    if (run.rootTaskId) {
      void botvisMobileApi
        .markTasksRead(run.environmentId, [run.rootTaskId])
        .catch(() => undefined);
    }
  };

  const handleOpenRunSession = async (run: MobileScheduleRunItem) => {
    if (openingRunKey !== null) return;
    void Haptics.selectionAsync().catch(() => {});

    if (isBotvisDemoEnvironmentId(run.environmentId)) {
      markMobileScheduleRunRead(run);
      const target = resolveDemoScheduleRunTarget({
        scheduleId: run.scheduleId,
        botId: run.botId,
      });
      setDemoRunTarget({
        botId: target.botId,
        botAvatar: botAvatarById.get(target.botId) ?? run.botAvatar ?? null,
        botName: botNameById.get(target.botId) ?? run.ownerName,
        conversationId: target.conversationId,
        subtitle: `${run.scheduleTitle} · ${t("Demo Run", "演示记录")}`,
      });
      return;
    }

    if (run.kind === "project") {
      syncRunReadToServer(run, run.threadId);
      if (run.threadId) {
        openThreadById(run.environmentId, run.threadId);
      } else {
        openScheduleDetailById({
          environmentId: run.environmentId,
          kind: "project",
          scheduleId: run.scheduleId,
        });
      }
      return;
    }

    const cachedBotThreadId = resolveCachedBotRunThreadId(run, envThreadIds);
    if (cachedBotThreadId !== null) {
      syncRunReadToServer(run, cachedBotThreadId);
      openThreadById(run.environmentId, cachedBotThreadId);
      return;
    }

    if (run.conversationId || run.occurrenceId) {
      setOpeningRunKey(run.key);
      const outcome = await ensureRunThread(run);
      setOpeningRunKey(null);
      if (outcome.ok) {
        const resolvedThreadId = ThreadId.make(outcome.threadId);
        syncRunReadToServer(run, resolvedThreadId);
        openThreadById(run.environmentId, resolvedThreadId);
        return;
      }
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      Dialog.alert(
        t("Could not open session", "无法打开执行会话"),
        outcome.error instanceof Error ? outcome.error.message : t("Unknown error", "发生未知错误"),
      );
      return;
    }

    // Fallback: open schedule detail page where full history & error context are shown
    openScheduleDetailById({
      environmentId: run.environmentId,
      kind: "bot",
      scheduleId: run.scheduleId,
    });
  };

  const handleTriggerNow = async (item: UnifiedMobileScheduleItem) => {
    if (triggeringKey !== null) return;
    if (item.kind === "project" && item.schedule.type === "webhook") {
      Dialog.alert(
        t("Webhook trigger", "Webhook 任务"),
        t(
          "Webhook tasks run automatically when their endpoint receives a request.",
          "Webhook 类型的定时任务仅在收到 HTTP 请求时触发。",
        ),
      );
      return;
    }

    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setTriggeringKey(item.key);
    if (item.kind === "bot") {
      let outcome:
        | {
            readonly ok: true;
            readonly res: {
              readonly ok: boolean;
              readonly occurrence?: ScheduleOccurrence | null;
            };
          }
        | { readonly ok: false; readonly error: unknown };
      try {
        const res = await botvisMobileApi.triggerSchedule(item.environmentId, item.id);
        outcome = { ok: true, res };
      } catch (error) {
        outcome = { ok: false, error };
      }
      if (!outcome.ok) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        Dialog.alert(
          t("Could not trigger schedule", "立即触发失败"),
          outcome.error instanceof Error
            ? outcome.error.message
            : t("Unknown error", "发生未知错误"),
        );
        setTriggeringKey(null);
        return;
      }
      const { res } = outcome;
      if (!res.ok) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
        Dialog.alert(
          t("Trigger skipped", "本次未执行"),
          res.occurrence?.error ??
            t(
              "Skipped because the previous run is still in progress.",
              "上一次任务仍在运行中，本次定时执行已自动跳过。",
            ),
        );
      } else {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      }
      bumpBotvisMobileRefresh();
      await snapshot.refresh();
      setTriggeringKey(null);
      return;
    }

    if (!readEnvironmentScope(item.environmentId, AuthOrchestrationOperateScope)) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      Dialog.alert(
        t("Permission required", "需要操作权限"),
        t(
          "This connection cannot trigger scheduled tasks in this environment.",
          "当前连接无权在此环境手动触发定时任务。",
        ),
      );
      setTriggeringKey(null);
      return;
    }

    let hostOutcome:
      | {
          readonly ok: true;
          readonly result: Awaited<ReturnType<typeof runHostTaskNow>>;
        }
      | { readonly ok: false; readonly error: unknown };
    try {
      const result = await runHostTaskNow({
        environmentId: item.environmentId,
        input: { id: item.id },
      });
      hostOutcome = { ok: true, result };
    } catch (error) {
      hostOutcome = { ok: false, error };
    }
    if (!hostOutcome.ok) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      Dialog.alert(
        t("Could not trigger schedule", "立即触发失败"),
        hostOutcome.error instanceof Error
          ? hostOutcome.error.message
          : t("Unknown error", "发生未知错误"),
      );
      setTriggeringKey(null);
      return;
    }
    if (hostOutcome.result._tag === "Failure") {
      if (!isAtomCommandInterrupted(hostOutcome.result)) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        Dialog.alert(
          t("Could not trigger schedule", "立即触发失败"),
          String(squashAtomCommandFailure(hostOutcome.result)),
        );
      }
      setTriggeringKey(null);
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    hostTasksQuery.refresh();
    bumpBotvisMobileRefresh();
    setTriggeringKey(null);
  };

  const toggleScheduleExpanded = (key: string) => {
    void Haptics.selectionAsync().catch(() => {});
    setExpandedScheduleKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleDateExpanded = (dateKey: string, currentlyExpanded: boolean) => {
    void Haptics.selectionAsync().catch(() => {});
    setDateExpandedOverrides((prev) => ({
      ...prev,
      [dateKey]: !currentlyExpanded,
    }));
  };

  const handleLoadEarlierOccurrences = async () => {
    if (snapshot.isLoadingEarlierOccurrences) return;
    void Haptics.selectionAsync().catch(() => {});
    await snapshot.loadEarlierOccurrences();
  };

  const isInitialLoading =
    (snapshot.isLoading || isScheduleSubscriptionLoading(hostTasksQuery)) &&
    sortedItems.length === 0 &&
    allRuns.length === 0;
  const combinedError = isDemoMode
    ? null
    : (snapshot.error ??
      (listRows.length === 0 ? snapshot.earlierOccurrencesError : null) ??
      hostTasksQuery.error);

  const isFilterCustomized = viewMode === "runs" ? runFilter !== "all" : scheduleFilter !== "all";
  const filterItems =
    viewMode === "runs"
      ? [
          {
            id: "all",
            title: t("All", "全部"),
            selected: runFilter === "all",
            onPress: () => setRunFilter("all"),
          },
          {
            id: "running",
            title: t("Running", "运行中"),
            selected: runFilter === "running",
            onPress: () => setRunFilter("running"),
          },
          {
            id: "failed",
            title: t("Failed", "失败"),
            selected: runFilter === "failed",
            onPress: () => setRunFilter("failed"),
          },
          {
            id: "completed",
            title: t("Done", "成功"),
            selected: runFilter === "completed",
            onPress: () => setRunFilter("completed"),
          },
        ]
      : [
          {
            id: "all",
            title: t("All", "全部"),
            selected: scheduleFilter === "all",
            onPress: () => setScheduleFilter("all"),
          },
          {
            id: "enabled",
            title: t("Enabled", "已启用"),
            selected: scheduleFilter === "enabled",
            onPress: () => setScheduleFilter("enabled"),
          },
          {
            id: "failed",
            title: t("Failed", "最近失败"),
            selected: scheduleFilter === "failed",
            onPress: () => setScheduleFilter("failed"),
          },
          {
            id: "paused",
            title: t("Paused", "已暂停"),
            selected: scheduleFilter === "paused",
            onPress: () => setScheduleFilter("paused"),
          },
        ];

  return (
    <View className="flex-1 bg-screen">
      {embedded ? null : (
        <WorkspaceListHeader
          accessibilityLabel={t("Botvis, Schedules", "Botvis, 定时任务")}
          tab="schedules"
          onOpenEnvironments={() => openSettings(navigation, "SettingsEnvironments")}
          onOpenSettings={workspace ? () => selectTab("settings") : undefined}
          sidebar={props.sidebar}
          search={{
            value: searchQuery,
            onChangeText: setSearchQuery,
            placeholder:
              viewMode === "runs"
                ? t("Search runs, Bots, errors", "搜索执行记录、Bot、错误")
                : t("Search schedules", "搜索定时任务"),
            accessibilityLabel: t("Search schedules", "搜索定时任务"),
          }}
          filter={{
            customized: isFilterCustomized,
            items: filterItems,
          }}
        />
      )}

      <LegendList
        ref={listRef}
        data={listRows as SchedulesTabListRow[]}
        extraData={{
          locale,
          viewMode,
          runFilter,
          scheduleFilter,
          triggeringKey,
          openingRunKey,
          expandedScheduleKeys,
          dateExpandedOverrides,
          localRunReadState,
          hasLoadedEarlierOccurrences: snapshot.hasLoadedEarlierOccurrences,
          isLoadingEarlierOccurrences: snapshot.isLoadingEarlierOccurrences,
          earlierOccurrencesError: snapshot.earlierOccurrencesError,
        }}
        keyExtractor={(row) => row.key}
        estimatedItemSize={128}
        recycleItems
        bounces={!props.disableRefreshControl}
        alwaysBounceVertical={!props.disableRefreshControl}
        overScrollMode={props.disableRefreshControl ? "never" : undefined}
        nestedScrollEnabled={embedded || undefined}
        renderScrollComponent={NativeScrollView}
        contentInsetAdjustmentBehavior="never"
        contentInset={Platform.OS === "ios" ? { top: contentTopInset } : undefined}
        onScroll={
          props.onScrollAtTopChange
            ? (event) => {
                props.onScrollAtTopChange?.(event.nativeEvent.contentOffset.y <= 2);
              }
            : undefined
        }
        scrollEventThrottle={props.onScrollAtTopChange ? 16 : undefined}
        refreshControl={
          props.disableRefreshControl ? undefined : (
            <RefreshControl
              refreshing={manualRefreshing}
              onRefresh={() => void handleRefresh()}
              progressViewOffset={Platform.OS === "ios" ? 60 : undefined}
            />
          )
        }
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: Math.max(bottomSafeArea, workspace?.bottomClearance ?? 0) + 20,
        }}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View className="gap-2.5 pb-3">
            {isDemoMode ? (
              <DemoModeBanner
                className="flex-row items-center justify-between gap-2 rounded-[16px] border border-border-subtle bg-card px-3 py-2"
                onConnectHost={() => openSettings(navigation, "SettingsEnvironmentNew")}
                onExitDemo={() => disableBotvisDemoMode()}
              />
            ) : null}
            {/* Sub-view mode switch + summary */}
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <WorkspaceViewToggle<MobileSchedulesViewMode>
                value={viewMode}
                onChange={setViewMode}
                options={[
                  {
                    value: "runs",
                    label: t("Runs", "执行记录"),
                    accessibilityLabel: t("Execution runs view", "按执行记录视图"),
                  },
                  {
                    value: "schedules",
                    label: t("Schedules", "定时计划"),
                    accessibilityLabel: t("Schedules view", "按定时器视图"),
                  },
                ]}
              />
              <Text textRole="caption" className="tabular-nums text-foreground-muted">
                {viewMode === "runs"
                  ? runSummary.todayFailed > 0
                    ? t(
                        `Today ${runSummary.todayTotal} · ${runSummary.todayFailed} failed`,
                        `今日 ${runSummary.todayTotal} 次 · ${runSummary.todayFailed} 失败`,
                      )
                    : snapshot.hasLoadedEarlierOccurrences || hasAnyEarlierLoadedRun
                      ? t(
                          `Today ${runSummary.todayTotal} · Total ${runSummary.total}`,
                          `今日 ${runSummary.todayTotal} 次 · 共 ${runSummary.total} 条`,
                        )
                      : t(`Today ${runSummary.todayTotal}`, `今日 ${runSummary.todayTotal} 次`)
                  : t(
                      `${scheduleSummary.enabled}/${scheduleSummary.total} active`,
                      `已启用 ${scheduleSummary.enabled}/${scheduleSummary.total}`,
                    )}
              </Text>
              {embedded ? (
                <Pressable
                  accessibilityRole="button"
                  style={{ minHeight: 48, minWidth: 48 }}
                  className="items-center justify-center rounded-xl bg-subtle"
                  accessibilityLabel={t("Create schedule", "创建定时任务")}
                  onPress={() => navigation.dispatch(StackActions.push("SettingsScheduledTaskNew"))}
                >
                  <SymbolView name="plus" size={18} tintColorClassName="accent-icon" />
                </Pressable>
              ) : null}
            </View>

            {/* Filter chips */}
            {viewMode === "runs" ? (
              <View className="flex-row flex-wrap items-center gap-2">
                <Chip
                  size="small"
                  label={t(`All (${runSummary.total})`, `全部 (${runSummary.total})`)}
                  selected={runFilter === "all"}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setRunFilter("all");
                  }}
                />
                <Chip
                  size="small"
                  label={t(`Failed (${runSummary.failed})`, `失败 (${runSummary.failed})`)}
                  selected={runFilter === "failed"}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setRunFilter("failed");
                  }}
                />
                <Chip
                  size="small"
                  label={t(`Running (${runSummary.running})`, `运行中 (${runSummary.running})`)}
                  selected={runFilter === "running"}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setRunFilter("running");
                  }}
                />
                <Chip
                  size="small"
                  label={t(`Done (${runSummary.completed})`, `成功 (${runSummary.completed})`)}
                  selected={runFilter === "completed"}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setRunFilter("completed");
                  }}
                />
              </View>
            ) : (
              <View className="flex-row flex-wrap items-center gap-2">
                <Chip
                  size="small"
                  label={t(`All (${scheduleSummary.total})`, `全部 (${scheduleSummary.total})`)}
                  selected={scheduleFilter === "all"}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setScheduleFilter("all");
                  }}
                />
                <Chip
                  size="small"
                  label={t(
                    `Enabled (${scheduleSummary.enabled})`,
                    `已启用 (${scheduleSummary.enabled})`,
                  )}
                  selected={scheduleFilter === "enabled"}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setScheduleFilter("enabled");
                  }}
                />
                <Chip
                  size="small"
                  label={t(
                    `Failed (${scheduleSummary.failed})`,
                    `最近失败 (${scheduleSummary.failed})`,
                  )}
                  selected={scheduleFilter === "failed"}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setScheduleFilter("failed");
                  }}
                />
                <Chip
                  size="small"
                  label={t(
                    `Paused (${scheduleSummary.paused})`,
                    `已暂停 (${scheduleSummary.paused})`,
                  )}
                  selected={scheduleFilter === "paused"}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setScheduleFilter("paused");
                  }}
                />
              </View>
            )}

            {clearableUnreadCount > 0 ? (
              <View className="flex-row items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
                <View className="min-w-0 flex-1 flex-row items-center gap-2">
                  <View
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      hasUnreadFailedRun ? "bg-danger-foreground" : "bg-emerald-500",
                    )}
                  />
                  <Text
                    textRole="caption"
                    className="min-w-0 flex-1 tabular-nums text-foreground-muted"
                    numberOfLines={1}
                  >
                    {t(
                      clearableUnreadCount === 1
                        ? "1 unread alert"
                        : `${clearableUnreadCount} unread alerts`,
                      `${clearableUnreadCount} 条未读提醒`,
                    )}
                  </Text>
                </View>
                <Pressable
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={t("Clear all alerts", "一键清空提醒")}
                  onPress={handleClearAllAlerts}
                  className="flex-row items-center gap-1 rounded-lg bg-subtle px-2.5 py-1 active:opacity-70"
                >
                  <SymbolView
                    name="checkmark.circle"
                    size={13}
                    tintColorClassName="accent-foreground"
                  />
                  <Text textRole="caption" className="font-t3-semibold text-foreground">
                    {t("Clear alerts", "一键清空提醒")}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {combinedError ? (
              <Text textRole="caption" className="text-danger-foreground">
                {combinedError}
              </Text>
            ) : null}
          </View>
        }
        renderItem={({ item: row }) => {
          if (row.kind === "date-header") {
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: row.isExpanded }}
                accessibilityLabel={
                  row.isExpanded
                    ? t(`Collapse ${row.label}`, `折叠 ${row.label}`)
                    : t(`Expand ${row.label}`, `展开 ${row.label}`)
                }
                onPress={() => toggleDateExpanded(row.dateKey, row.isExpanded)}
                className={cn(
                  "flex-row items-center justify-between active:opacity-70",
                  row.isExpanded
                    ? "mt-1 mb-2 rounded-lg px-1.5 py-1.5"
                    : "mb-2 rounded-xl border border-border-subtle bg-card/70 px-3.5 py-2.5",
                )}
              >
                <View className="flex-row items-center gap-1.5">
                  <SymbolView
                    name={row.isExpanded ? "chevron.down" : "chevron.right"}
                    size={12}
                    tintColorClassName="accent-icon-muted"
                    type="monochrome"
                  />
                  <Text textRole="footnote" className="font-t3-semibold text-foreground">
                    {row.label}
                  </Text>
                </View>
                <View className="flex-row items-center gap-2">
                  <Text textRole="caption" className="tabular-nums text-foreground-muted">
                    {t(`${row.totalCount}`, `${row.totalCount} 次`)}
                  </Text>
                  {row.failedCount > 0 ? (
                    <Text
                      textRole="caption"
                      className="font-t3-semibold tabular-nums text-danger-foreground"
                    >
                      {t(`${row.failedCount} failed`, `${row.failedCount} 失败`)}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            );
          }

          if (row.kind === "run") {
            const { run } = row;
            const duration = formatMobileRunDuration(run.startedAt, run.completedAt);
            const isOpening = openingRunKey === run.key;
            const isUnread = isTaskRunUnread(run, { localOverride: localRunReadState[run.key] });
            const presentation = resolveMobileTaskRunRowPresentation({
              status: run.status,
              needsApproval: run.needsApproval,
              needsInput: run.needsInput,
              isUnread,
              t,
            });
            const hasDirectSession = Boolean(
              run.conversationId || run.occurrenceId || (run.kind === "project" && run.threadId),
            );

            return (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${run.scheduleTitle}, ${presentation.statusTone.label}`}
                disabled={openingRunKey !== null}
                onPress={() => void handleOpenRunSession(run)}
                className={cn(
                  "mb-3 gap-2.5 rounded-[18px] border bg-card px-4 pt-4 pb-3 active:opacity-75",
                  presentation.cardBorderClassName,
                )}
              >
                <View className="flex-row items-center justify-between gap-2">
                  <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
                    <StatusPill {...presentation.statusTone} size="compact" />
                    <View className="min-w-0 shrink flex-row items-center gap-1.5">
                      {run.kind === "bot" && run.botId ? (
                        <BotvisMobileBotAvatar avatar={run.botAvatar} botId={run.botId} size={20} />
                      ) : (
                        <SymbolView
                          name={run.kind === "bot" ? "robot" : "folder"}
                          size={11}
                          tintColorClassName="accent-icon-muted"
                        />
                      )}
                      <Text
                        className="max-w-36 shrink text-2xs font-t3-medium text-foreground-muted"
                        numberOfLines={1}
                      >
                        {run.ownerName}
                      </Text>
                    </View>
                  </View>

                  <View className="flex-row items-center gap-1.5">
                    <Text className="font-mono text-2xs tabular-nums text-foreground-muted">
                      {formatMobileRunTime(run.scheduledAt)}
                      {duration ? ` · ${duration}` : ""}
                    </Text>
                    {isOpening ? (
                      <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
                    ) : (
                      <SymbolView
                        name="chevron.right"
                        size={13}
                        tintColorClassName="accent-chevron"
                        type="monochrome"
                      />
                    )}
                  </View>
                </View>

                <Text
                  textRole="body"
                  className={cn(
                    presentation.titleBold ? "font-t3-bold" : "font-t3-medium",
                    presentation.titleColorClassName,
                  )}
                  numberOfLines={1}
                >
                  {run.scheduleTitle}
                </Text>

                {run.error ? (
                  <View
                    className={cn(
                      "flex-row items-start gap-1.5 rounded-xl border px-2.5 py-1.5",
                      presentation.errorBoxClassName,
                    )}
                  >
                    <SymbolView
                      name="exclamationmark.triangle"
                      size={13}
                      tintColorClassName={presentation.errorIconColorClassName}
                    />
                    <Text
                      className={cn("min-w-0 flex-1 text-2xs", presentation.errorTextClassName)}
                      numberOfLines={2}
                    >
                      {run.error}
                    </Text>
                  </View>
                ) : run.summary ? (
                  <Text
                    textRole="label"
                    className={presentation.summaryColorClassName}
                    numberOfLines={2}
                  >
                    {run.summary}
                  </Text>
                ) : null}

                <View className="flex-row items-center justify-between gap-2 border-t border-border-subtle pt-2">
                  <Text className="shrink text-2xs text-foreground-tertiary">
                    {hasDirectSession
                      ? t("Tap to open session", "点击查看执行会话")
                      : t("Tap to inspect details", "点击查看执行详情")}
                  </Text>
                  <Pressable
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={t("View schedule settings", "查看所属定时器")}
                    onPress={(event) => {
                      event.stopPropagation();
                      openScheduleDetailById({
                        environmentId: run.environmentId,
                        kind: run.kind,
                        scheduleId: run.scheduleId,
                      });
                    }}
                    className="min-h-[28px] flex-row items-center gap-1 rounded-lg bg-primary/10 px-2.5 active:opacity-70"
                  >
                    <SymbolView
                      name="calendar.badge.clock"
                      size={13}
                      tintColorClassName="accent-primary-text"
                    />
                    <Text className="text-2xs font-t3-medium text-primary-text">
                      {t("Schedule", "定时器")}
                    </Text>
                  </Pressable>
                </View>
              </Pressable>
            );
          }

          // Schedule group card ("按定时" view)
          const { item } = row;
          const title = getUnifiedScheduleTitle(item);
          const ruleLabel = formatScheduleRuleLabel(item, locale);
          const status = resolveUnifiedScheduleStatus(item);
          const statusTone = scheduleStatusTone(status, t);
          const errorPreview = getUnifiedScheduleLastError(item);
          const isWebhook = item.kind === "project" && item.schedule.type === "webhook";
          const isTriggering = triggeringKey === item.key;
          const scheduleRuns = runsByScheduleKey.get(item.key) ?? [];
          const isExpanded = expandedScheduleKeys.has(item.key);
          const visibleNestedRuns = isExpanded
            ? scheduleRuns
            : scheduleRuns.slice(0, INITIAL_NESTED_RUNS_PER_SCHEDULE);
          const hiddenNestedCount = Math.max(0, scheduleRuns.length - visibleNestedRuns.length);
          const failedRunCount = scheduleRuns.filter((r) => r.status === "failed").length;

          return (
            <View className="mb-3 overflow-hidden rounded-xl border border-border-subtle bg-card">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={title}
                onPress={() => openScheduleDetail(item)}
                className="gap-2.5 p-4 pb-3 active:opacity-75"
              >
                <View className="flex-row items-start justify-between gap-2">
                  <View className="min-w-0 flex-1 gap-1.5">
                    <View className="flex-row flex-wrap items-center gap-1.5">
                      <View className="min-w-0 shrink flex-row items-center gap-1.5">
                        {item.kind === "bot" ? (
                          <BotvisMobileBotAvatar
                            avatar={botAvatarById.get(item.botId) ?? null}
                            botId={item.botId}
                            size={20}
                          />
                        ) : (
                          <SymbolView
                            name="folder"
                            size={12}
                            tintColorClassName="accent-icon-muted"
                          />
                        )}
                        <Text
                          className="max-w-44 shrink text-2xs font-t3-medium text-foreground-muted"
                          numberOfLines={1}
                        >
                          {item.kind === "bot" ? item.botName : item.projectName}
                        </Text>
                      </View>
                      <StatusPill {...statusTone} size="compact" />
                      {failedRunCount > 0 ? (
                        <View className="rounded-md bg-danger px-2 py-0.5">
                          <Text className="text-2xs font-t3-semibold tabular-nums text-danger-foreground">
                            {t(`${failedRunCount} failed`, `${failedRunCount} 次失败`)}
                          </Text>
                        </View>
                      ) : null}
                    </View>

                    <Text
                      textRole="headline"
                      className="font-t3-bold text-foreground"
                      numberOfLines={1}
                    >
                      {title}
                    </Text>
                  </View>

                  <SymbolView
                    name="chevron.right"
                    size={15}
                    tintColorClassName="accent-chevron"
                    type="monochrome"
                  />
                </View>

                <View className="flex-row items-center gap-1.5">
                  <SymbolView
                    name="calendar.badge.clock"
                    size={14}
                    tintColorClassName="accent-icon-muted"
                  />
                  <Text
                    textRole="footnote"
                    className="min-w-0 flex-1 font-mono text-foreground-secondary"
                    numberOfLines={1}
                  >
                    {ruleLabel}
                  </Text>
                </View>

                <View className="flex-row flex-wrap items-center gap-x-4 gap-y-1">
                  <Text className="text-2xs tabular-nums text-foreground-muted">
                    {t(
                      `Last: ${item.lastRunAt ? formatRelativeTime(item.lastRunAt, locale) : "Never"}`,
                      `上次执行: ${item.lastRunAt ? formatRelativeTime(item.lastRunAt, locale) : "尚未执行"}`,
                    )}
                  </Text>
                  <Text className="text-2xs tabular-nums text-foreground-muted">
                    {item.enabled
                      ? t(
                          `Next: ${item.nextRunAt ? formatShortTime(item.nextRunAt, locale) : "-"}`,
                          `下次执行: ${item.nextRunAt ? formatShortTime(item.nextRunAt, locale) : "-"}`,
                        )
                      : t("Next: Paused", "下次执行: 已暂停")}
                  </Text>
                </View>

                {errorPreview && visibleNestedRuns.length === 0 ? (
                  <View className="flex-row items-center gap-1.5 rounded-xl border border-danger-border bg-danger px-2.5 py-1.5">
                    <SymbolView
                      name="exclamationmark.triangle"
                      size={13}
                      tintColorClassName="accent-danger-foreground"
                    />
                    <Text
                      className="min-w-0 flex-1 text-2xs text-danger-foreground"
                      numberOfLines={1}
                    >
                      {errorPreview}
                    </Text>
                  </View>
                ) : null}
              </Pressable>

              {/* Nested execution records under this schedule */}
              {visibleNestedRuns.length > 0 ? (
                <View className="gap-1.5 border-t border-border-subtle px-3.5 py-2.5">
                  <View className="flex-row items-center justify-between px-0.5">
                    <Text className="text-2xs font-t3-medium text-foreground-muted">
                      {t("Recent runs", "最近执行记录")}
                    </Text>
                    <Text className="font-mono text-2xs tabular-nums text-foreground-tertiary">
                      {scheduleRuns.length}
                    </Text>
                  </View>
                  {visibleNestedRuns.map((run) => {
                    const duration = formatMobileRunDuration(run.startedAt, run.completedAt);
                    const isOpening = openingRunKey === run.key;
                    const isUnread = isTaskRunUnread(run, {
                      localOverride: localRunReadState[run.key],
                    });
                    const presentation = resolveMobileTaskRunRowPresentation({
                      status: run.status,
                      needsApproval: run.needsApproval,
                      needsInput: run.needsInput,
                      isUnread,
                      t,
                    });
                    return (
                      <Pressable
                        key={run.key}
                        accessibilityRole="button"
                        disabled={openingRunKey !== null}
                        onPress={() => void handleOpenRunSession(run)}
                        className="gap-1 rounded-xl bg-subtle/70 px-2.5 py-2 active:opacity-75"
                      >
                        <View className="flex-row items-center justify-between gap-2">
                          <View className="flex-row items-center gap-1.5">
                            <StatusPill {...presentation.statusTone} size="compact" />
                          </View>
                          <View className="flex-row items-center gap-1.5">
                            <Text className="font-mono text-2xs tabular-nums text-foreground-muted">
                              {formatShortTime(run.scheduledAt, locale)}
                              {duration ? ` · ${duration}` : ""}
                            </Text>
                            {isOpening ? (
                              <AppActivityIndicator
                                size="small"
                                colorClassName="accent-icon-muted"
                              />
                            ) : (
                              <SymbolView
                                name="chevron.right"
                                size={11}
                                tintColorClassName="accent-chevron"
                                type="monochrome"
                              />
                            )}
                          </View>
                        </View>
                        {run.error ? (
                          <Text
                            className={cn("text-2xs", presentation.errorTextClassName)}
                            numberOfLines={1}
                          >
                            {run.error}
                          </Text>
                        ) : run.summary ? (
                          <Text
                            className={cn("text-2xs", presentation.summaryColorClassName)}
                            numberOfLines={1}
                          >
                            {run.summary}
                          </Text>
                        ) : null}
                      </Pressable>
                    );
                  })}
                  {hiddenNestedCount > 0 || isExpanded ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => toggleScheduleExpanded(item.key)}
                      className="items-center py-1 active:opacity-70"
                    >
                      <Text className="text-2xs font-t3-medium text-foreground-muted">
                        {isExpanded
                          ? t("Show fewer", "收起记录")
                          : t(
                              `Show ${hiddenNestedCount} more runs`,
                              `展开其余 ${hiddenNestedCount} 条记录`,
                            )}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}

              <View className="flex-row items-center justify-between gap-2 border-t border-border-subtle px-4 pt-3 pb-3">
                <ActionPillButton
                  tone="secondary"
                  icon="clock"
                  label={t("Details", "定时器详情")}
                  accessibilityLabel={t(`Open details for ${title}`, `查看 ${title} 详情`)}
                  onPress={() => openScheduleDetail(item)}
                />

                <ActionPillButton
                  tone="primary"
                  icon="play"
                  label={isTriggering ? t("Running…", "触发中…") : t("Run Now", "立即触发")}
                  loading={isTriggering}
                  disabled={triggeringKey !== null || isWebhook}
                  onPress={() => void handleTriggerNow(item)}
                />
              </View>
            </View>
          );
        }}
        ListFooterComponent={
          viewMode === "runs" &&
          primaryEnv.hasConnections &&
          !isInitialLoading &&
          listRows.length > 0 ? (
            !snapshot.hasLoadedEarlierOccurrences ? (
              <View className="mt-1 gap-1.5">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    "Load earlier records from the last 7 days",
                    "加载近 7 天更早的执行记录",
                  )}
                  disabled={snapshot.isLoadingEarlierOccurrences}
                  onPress={() => void handleLoadEarlierOccurrences()}
                  className="flex-row items-center justify-between rounded-2xl border border-border-subtle bg-card/70 px-3.5 py-2.5 active:opacity-70"
                >
                  <View className="flex-row items-center gap-1.5">
                    {snapshot.isLoadingEarlierOccurrences ? (
                      <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
                    ) : (
                      <SymbolView
                        name="chevron.right"
                        size={12}
                        tintColorClassName="accent-icon-muted"
                        type="monochrome"
                      />
                    )}
                    <Text textRole="caption" className="font-t3-semibold text-foreground">
                      {t("Earlier records (last 7 days)", "更早记录（近 7 天）")}
                    </Text>
                  </View>
                  <Text textRole="caption" className="text-foreground-muted">
                    {snapshot.isLoadingEarlierOccurrences
                      ? t("Loading…", "加载中…")
                      : snapshot.earlierOccurrencesError
                        ? t("Retry", "重试")
                        : t("Tap to load", "点击加载")}
                  </Text>
                </Pressable>
                {snapshot.earlierOccurrencesError ? (
                  <Text textRole="caption" className="px-1 text-danger-foreground">
                    {snapshot.earlierOccurrencesError}
                  </Text>
                ) : null}
              </View>
            ) : !hasAnyEarlierLoadedRun && !isFilterCustomized && !hasSearchQuery ? (
              <Text textRole="caption" className="py-2 text-center text-foreground-tertiary">
                {t("No earlier records in the last 7 days", "近 7 天无更早执行记录")}
              </Text>
            ) : null
          ) : null
        }
        ListEmptyComponent={
          !primaryEnv.hasConnections ? (
            <DemoFirstUseHero
              tab="schedules"
              onAddEnvironment={() => openSettings(navigation, "SettingsEnvironmentNew")}
              onExploreDemo={() => enableBotvisDemoMode()}
            />
          ) : (
            <View className="pt-8">
              <EmptyState
                variant="plain"
                title={
                  isInitialLoading
                    ? t("Loading schedules…", "正在加载定时任务…")
                    : isFilterCustomized || hasSearchQuery
                      ? viewMode === "runs"
                        ? !snapshot.hasLoadedEarlierOccurrences
                          ? t("No matching records today", "今日暂无符合条件的记录")
                          : t("No matching execution records", "没有符合条件的执行记录")
                        : t("No matching schedules", "没有匹配的定时任务")
                      : viewMode === "runs"
                        ? !snapshot.hasLoadedEarlierOccurrences
                          ? t("No execution records today", "今日暂无定时执行记录")
                          : t(
                              "No execution records in the last 7 days",
                              "最近 7 天暂无定时执行记录",
                            )
                        : t("No scheduled tasks yet", "暂无定时任务")
                }
                detail={
                  isInitialLoading
                    ? t("Fetching scheduled runs and timers.", "正在获取定时任务与执行记录。")
                    : isFilterCustomized || hasSearchQuery
                      ? viewMode === "runs" && !snapshot.hasLoadedEarlierOccurrences
                        ? t(
                            "Only today's runs are loaded by default. Load the last 7 days to inspect earlier records.",
                            "默认仅加载今日任务记录，可按需加载近 7 天更早记录。",
                          )
                        : t(
                            "Try another filter or search keyword.",
                            "可尝试切换筛选条件或搜索关键词。",
                          )
                      : viewMode === "runs"
                        ? !snapshot.hasLoadedEarlierOccurrences
                          ? t(
                              "Only today's runs are loaded by default to save data. Load the last 7 days on demand.",
                              "默认仅加载今日任务记录以减少数据加载，需要时可动态加载近 7 天记录。",
                            )
                          : t(
                              "Switch to Schedules view to trigger a task or check your Bot timers.",
                              "可切换到「按定时」视图查看全部定时器并手动触发一次。",
                            )
                        : t(
                            "Bot schedules and project scheduled tasks will appear here.",
                            "创建的 Bot 定时任务与项目定时任务会显示在这里。",
                          )
                }
                action={
                  viewMode === "runs" &&
                  !isInitialLoading &&
                  !snapshot.hasLoadedEarlierOccurrences ? (
                    <View className="flex-row flex-wrap items-center justify-center gap-2.5">
                      <Button
                        tone="primary"
                        label={
                          snapshot.isLoadingEarlierOccurrences
                            ? t("Loading…", "加载中…")
                            : t("Load last 7 days", "加载近 7 天记录")
                        }
                        disabled={snapshot.isLoadingEarlierOccurrences}
                        onPress={() => void handleLoadEarlierOccurrences()}
                      />
                      {isFilterCustomized ? (
                        <Button
                          tone="secondary"
                          label={t("Show all", "查看全部")}
                          onPress={() => setRunFilter("all")}
                        />
                      ) : sortedItems.length > 0 ? (
                        <Button
                          tone="secondary"
                          label={t("View Schedules", "查看定时器")}
                          onPress={() => setViewMode("schedules")}
                        />
                      ) : null}
                    </View>
                  ) : undefined
                }
                actionLabel={
                  !(viewMode === "runs" && !snapshot.hasLoadedEarlierOccurrences) &&
                  isFilterCustomized
                    ? t("Show all", "查看全部")
                    : viewMode === "runs" &&
                        snapshot.hasLoadedEarlierOccurrences &&
                        sortedItems.length > 0
                      ? t("View Schedules", "查看定时器")
                      : undefined
                }
                onAction={
                  !(viewMode === "runs" && !snapshot.hasLoadedEarlierOccurrences) &&
                  isFilterCustomized
                    ? () => {
                        if (viewMode === "runs") setRunFilter("all");
                        else setScheduleFilter("all");
                      }
                    : viewMode === "runs" &&
                        snapshot.hasLoadedEarlierOccurrences &&
                        sortedItems.length > 0
                      ? () => setViewMode("schedules")
                      : undefined
                }
              />
            </View>
          )
        }
      />

      {clearUndoToast ? (
        <View
          key={clearUndoToast.key}
          collapsable={false}
          pointerEvents="box-none"
          className="absolute right-4 left-4 z-50"
          style={{
            bottom: Math.max(bottomSafeArea, workspace?.bottomClearance ?? 0) + 12,
          }}
        >
          <Toast
            tone="success"
            message={t(
              clearUndoToast.clearedRuns.length === 1
                ? "Cleared 1 task alert"
                : `Cleared ${clearUndoToast.clearedRuns.length} task alerts`,
              `已清空 ${clearUndoToast.clearedRuns.length} 条任务提醒`,
            )}
            action={{
              label: t("Undo", "撤销"),
              onPress: handleUndoClearAlerts,
            }}
            dismissMode="swipe"
            onDismiss={dismissClearUndoToast}
          />
        </View>
      ) : null}
      <DemoConversationModal
        visible={demoRunTarget !== null}
        botId={demoRunTarget?.botId ?? null}
        botAvatar={demoRunTarget?.botAvatar}
        conversationId={demoRunTarget?.conversationId ?? null}
        title={demoRunTarget?.botName ?? "Botvis"}
        subtitle={demoRunTarget?.subtitle}
        onClose={() => setDemoRunTarget(null)}
        onConnectHost={() => openSettings(navigation, "SettingsEnvironmentNew")}
      />
    </View>
  );
}
