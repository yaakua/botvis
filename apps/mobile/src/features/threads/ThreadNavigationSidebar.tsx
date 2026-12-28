import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useActiveNewTask } from "../../state/active-new-task";
import { ThreadUndoNotice } from "../home/ThreadUndoNotice";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import {
  useAppearancePreferences,
  useAndroidFloatingTabs,
} from "../settings/appearance/AppearancePreferencesProvider";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import { THREAD_LIST_ROW_LAYOUT } from "./threadListAnimations";
import { useAtomValue } from "@effect/atom-react";
import { useMemo, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { GestureDetector, useNativeGesture } from "react-native-gesture-handler";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { FLOATING_TABS } from "../layout/workspace/floating-workspace-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StatusPill } from "../../components/StatusPill";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useProjects, useServerConfigs } from "../../state/entities";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { useThreadSearch } from "../../state/queries";
import { useThreadListV2ShelfPreferences } from "./use-thread-list-v2-shelf-preferences";
import { useThreadListNow } from "./use-thread-list-now";
import { usePendingThreadOrder } from "../../state/thread-order";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import {
  useLaunchingThreads,
  usePendingNewTasks,
  type PendingNewTask,
} from "../../state/use-pending-new-tasks";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import { useWorkspaceState } from "../../state/workspace";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { useThreadListV2 } from "./useThreadListV2";
import { useSidebarRowThreadKey } from "./useSidebarRowThreadKey";
import { useThreadJumpShortcuts } from "../keyboard/threadKeyboardShortcuts";
import { requestThreadMessageJump } from "./threadMessageJump";
import { useThreadListSearchMatches } from "./useThreadListSearchMatches";
import { WorkspaceViewToggle } from "../botvis/WorkspaceViewToggle";
import { botvisMobileApi } from "../botvis/api";
import { DEFAULT_BOT_ID } from "../botvis/botsList.logic";
import { useBotvisMobileText } from "../botvis/i18n";
import { extractBotConversationIdFromThread } from "../botvis/projectIdentity";
import {
  SESSION_TIME_RANGE_OPTIONS,
  applyLocalThreadVisits,
  buildMarkUnreadThreadsReadPlan,
  filterThreadsBySessionStatus,
  filterThreadsBySessionTimeRange,
  filterUnifiedSessionThreads,
  resolveSessionTimeRange,
  resolveThreadMarkReadTimestamp,
  summarizeSessionStatusCounts,
  toggleSessionStatusFilter,
  type SessionStatusFilter,
  type SessionTimeRange,
  type SessionsViewMode,
} from "../botvis/projectSessions.logic";
import {
  markBotvisMobileBotReadOptimistic,
  markMobileThreadVisited,
  useAllMobileThreadLastVisitedAt,
  useBotvisThreadBotMap,
  useBotvisUnifiedSessionsSyncState,
  useBotvisWorkspaceSnapshotView,
  useOpenBotConversation,
  usePrimaryBotvisEnvironment,
} from "../botvis/state";
import { useSessionsTimeRange } from "../botvis/use-sessions-time-range";
import { useSessionsViewMode } from "../botvis/use-sessions-view-mode";
import {
  groupedSessionListItemsAreEqual,
  materializeGroupedSessionList,
  prepareGroupedSessionModel,
  type GroupedSessionListItem,
} from "../home/groupedSessionList.logic";
import { useHomeListOptions } from "../home/home-list-options";
import {
  buildHomeListFilterMenuItems,
  homeListFilterEnvironments,
} from "../home/home-list-filter-menu";
import {
  buildHomeProjectScopes,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
} from "../home/homeThreadList";
import {
  SessionEmptyProjectsToggleRow,
  SessionProjectGroupHeader,
  SessionProjectGroupShowMoreRow,
} from "../home/SessionProjectGroupHeader";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "../home/thread-swipe-actions";
import { usePendingTaskListActions } from "../home/usePendingTaskListActions";
import { useThreadListActions } from "../home/useThreadListActions";
import { useFabScroll } from "../home/FabScrollContext";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import { WorkspaceSidebarColumn } from "../layout/workspace/WorkspaceSidebarColumn";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import {
  ThreadListV2PendingRow,
  ThreadListV2Row,
  ThreadListV2SettledShelfHeader,
  ThreadListV2ShowMoreRow,
  ThreadListV2SnoozedShelfHeader,
  ThreadListV2WorkingShelfHeader,
} from "./thread-list-v2-items";
import { useThreadRowProviderInstanceResolver } from "./thread-provider-instance";
import type { ThreadPrPresentation } from "../../state/thread-pr-presentation";
import { ThreadPrDemandProvider } from "../../state/thread-pr-demand";
import {
  isThreadListV2ListItem,
  threadListV2ListItemsAreEqual,
  THREAD_LIST_V2_SETTLED_INITIAL_COUNT,
  THREAD_LIST_V2_SETTLED_PAGE_COUNT,
  type ThreadListV2ListItem,
} from "./threadListV2";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";

const EMPTY_SIDEBAR_THREADS: ReadonlyArray<EnvironmentThreadShell> = Object.freeze([]);
const EMPTY_SIDEBAR_PENDING_TASKS: ReadonlyArray<PendingNewTask> = Object.freeze([]);

type SidebarListItem =
  | ThreadListV2ListItem
  | GroupedSessionListItem
  | {
      readonly type: "v2-show-more";
      readonly key: string;
      readonly hiddenCount: number;
      readonly state?: "loading" | "failed";
    };

function sidebarTimeRangeShortLabel(
  range: SessionTimeRange,
  t: (en: string, zh: string) => string,
): string {
  switch (range) {
    case "1d":
      return t("1d", "近1天");
    case "3d":
      return t("3d", "近3天");
    case "7d":
      return t("7d", "近7天");
    case "all":
      return t("All time", "全部时间");
  }
}

function sidebarTimeRangeMenuTitle(
  range: SessionTimeRange,
  t: (en: string, zh: string) => string,
): string {
  switch (range) {
    case "1d":
      return t("Last 1 day", "最近 1 天");
    case "3d":
      return t("Last 3 days", "最近 3 天");
    case "7d":
      return t("Last 7 days", "最近 7 天");
    case "all":
      return t("All time", "全部时间");
  }
}

interface ThreadNavigationSidebarProps {
  readonly width: number;
  readonly visible: boolean;
  readonly selectedThreadKey: string | null;
  readonly onOpenSettings: () => void;
  readonly onOpenEnvironmentSettings: () => void;
  readonly onNewThreadOnBranch: (thread: EnvironmentThreadShell) => void;
  readonly onNewThreadInProject: (project: EnvironmentProject) => void;
  readonly onOpenPendingTask: (pendingTask: PendingNewTask) => void;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onOpenThreadPullRequests: (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => void;
  readonly onRequestVisibility: () => void;
  readonly searchQuery: string;
}

export function ThreadNavigationSidebar(props: ThreadNavigationSidebarProps) {
  return (
    <ThreadPrDemandProvider visible={props.visible}>
      <WorkspaceSidebarColumn width={props.width}>
        <ThreadNavigationSidebarPane {...props} />
      </WorkspaceSidebarColumn>
    </ThreadPrDemandProvider>
  );
}

function ThreadNavigationSidebarPane(props: ThreadNavigationSidebarProps) {
  const gt = useGT();
  const messages = useMessages();
  const t = useBotvisMobileText();
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const { themeVariables: materialTheme } = useAppearancePreferences();
  const drawerColor = materialTheme["--color-drawer"];

  const insets = useSafeAreaInsets();
  const { fabClearance, fabSize } = useAndroidControlSizing();
  const projects = useProjects();
  const serverConfigs = useServerConfigs();
  const threads = useAtomValue(steadyNavigationThreadShellsAtom);
  const selectedThreadKey = useSidebarRowThreadKey(props.selectedThreadKey);
  const { environments: workspaceEnvironments, state: catalogState } = useWorkspaceState();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const openSwipeableRef = useRef<SwipeableMethods | null>(null);
  const sidebarScrollGesture = useNativeGesture();
  const {
    archiveThread,
    confirmDeleteThread,
    settleThread,
    snoozeThread,
    unsnoozeThread,
    unsettleThread,
    pinThread,
    unpinThread,
    setThreadAutoSettle,
    moveThread,
    renameThread,
    regenerateThreadTitle,
  } = useThreadListActions();
  const pendingTasks = usePendingNewTasks();
  const launchingThreads = useLaunchingThreads(threads);
  const activeNewTask = useActiveNewTask();
  const queuedThreadKeys = useQueuedThreadKeys();
  const selectDetail = useSelectWorkspaceDetail();
  const selectTab = useSelectWorkspaceTab();
  const { confirmDeletePendingTask } = usePendingTaskListActions((params) =>
    selectDetail({ name: "Thread", params }),
  );
  const environments = homeListFilterEnvironments(workspaceEnvironments);
  const availableEnvironmentIds = new Set(
    environments.map((environment) => environment.environmentId),
  );
  const { options, setSelectedEnvironmentId, setSelectedProjectKey } =
    useHomeListOptions(availableEnvironmentIds);
  const { timeRange, setTimeRange } = useSessionsTimeRange();
  const { viewMode, setViewMode } = useSessionsViewMode();
  const isGroupedMode = viewMode === "projects";
  const [statusFilter, setStatusFilter] = useState<SessionStatusFilter>(null);
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const [expandedMoreGroupKeys, setExpandedMoreGroupKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [showEmptyProjects, setShowEmptyProjects] = useState(false);

  const primaryBotEnv = usePrimaryBotvisEnvironment();
  const botTargetEnvId = options.selectedEnvironmentId ?? primaryBotEnv.environmentId;
  const botSnapshot = useBotvisWorkspaceSnapshotView(botTargetEnvId, { deferInitialFetch: true });
  const botOpener = useOpenBotConversation(botTargetEnvId);
  const localVisitedAtByKey = useAllMobileThreadLastVisitedAt();
  const unifiedSync = useBotvisUnifiedSessionsSyncState();
  const effectiveThreads = useMemo(
    () =>
      filterUnifiedSessionThreads(
        applyLocalThreadVisits(
          launchingThreads,
          localVisitedAtByKey,
          unifiedSync.botReadAtByConversationId,
        ),
        {
          silentConversationIds: unifiedSync.silentConversationIds,
          disabledConversationIds: unifiedSync.disabledConversationIds,
          scheduledTaskThreadKeys: unifiedSync.scheduledTaskThreadKeys,
        },
      ),
    [
      launchingThreads,
      localVisitedAtByKey,
      unifiedSync.botReadAtByConversationId,
      unifiedSync.silentConversationIds,
      unifiedSync.disabledConversationIds,
      unifiedSync.scheduledTaskThreadKeys,
    ],
  );
  const handleChangeViewMode = (nextMode: SessionsViewMode) => {
    if (nextMode === "projects" && options.selectedProjectKey !== null) {
      setSelectedProjectKey(null);
    }
    setViewMode(nextMode);
  };
  const handleToggleGroupExpand = (groupKey: string, nextExpanded: boolean) => {
    setExpandedGroupKeys((prev) => {
      const next = new Map(prev);
      next.set(groupKey, nextExpanded);
      return next;
    });
  };
  const handleExpandGroupMore = (groupKey: string) => {
    setExpandedMoreGroupKeys((prev) => {
      if (prev.has(groupKey)) return prev;
      const next = new Set(prev);
      next.add(groupKey);
      return next;
    });
  };
  const handleStartNewBotSession = () => {
    if (botOpener.openingBotId !== null) return;
    const defaultBot =
      botSnapshot.bots.find((bot) => bot.id === DEFAULT_BOT_ID) ?? botSnapshot.bots[0] ?? null;
    if (defaultBot) {
      void botOpener.startNewBotConversation(defaultBot).then((opened) => {
        if (opened) {
          selectDetail({
            name: "Thread",
            params: {
              environmentId: String(opened.environmentId),
              threadId: String(opened.threadId),
            },
          });
        }
      });
      return;
    }
    selectTab("bots");
  };
  const scratchRootsByEnv = useMemo(() => {
    const map = new Map<string, string | undefined>();
    for (const [envId, config] of serverConfigs.entries()) {
      map.set(String(envId), config.scratchWorkspaceRoot);
    }
    return map;
  }, [serverConfigs]);
  const searchEnvironmentIds =
    options.selectedEnvironmentId === null
      ? workspaceEnvironments
          .filter((environment) => environment.connectionState === "connected")
          .map((environment) => environment.environmentId)
      : workspaceEnvironments.some(
            (environment) =>
              environment.environmentId === options.selectedEnvironmentId &&
              environment.connectionState === "connected",
          )
        ? [options.selectedEnvironmentId]
        : [];
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects,
          environmentId: options.selectedEnvironmentId,
          projectGroupingMode: options.projectGroupingMode,
        },
        messages,
      ),
    [projects, options.selectedEnvironmentId, options.projectGroupingMode, messages],
  );
  const projectFilterOptions = pickableProjectGroups(
    sortHomeProjectScopes({
      scopes: projectScopes,
      threads,
      pendingTasks: [],
      projectSortOrder: "updated_at",
    }),
  ).map((scope) => ({
    key: scope.key,
    label: scope.title,
  }));
  const projectTitleByProjectKey = useMemo(
    () =>
      new Map(
        projectScopes.flatMap((scope) =>
          scope.projectRefs.map(
            (projectRef) =>
              [
                scopedProjectKey(projectRef.environmentId, projectRef.projectId),
                scope.title,
              ] as const,
          ),
        ),
      ),
    [projectScopes],
  );
  const selectedProjectScope = useMemo(
    () => resolveHomeProjectFilterScope(projectScopes, projects, options),
    [projectScopes, projects, options],
  );
  const threadSearch = useThreadSearch(
    searchEnvironmentIds,
    props.searchQuery,
    selectedProjectScope === null
      ? {}
      : { projectIds: selectedProjectScope.projectRefs.map((ref) => ref.projectId) },
  );
  // This map reaches LegendList's extraData, which re-renders every row whenever it changes
  // identity; the hook keeps it stable.
  const threadSearchMatchByKey = useThreadListSearchMatches(threads, threadSearch);
  const selectedProjectKey = selectedProjectScope?.key ?? null;
  const projectByKey = useMemo(() => {
    const map = new Map<string, EnvironmentProject>();
    for (const project of projects) {
      map.set(scopedProjectKey(project.environmentId, project.id), project);
    }
    return map;
  }, [projects]);

  const [settledVisibleCount, setSettledVisibleCount] = useState(
    THREAD_LIST_V2_SETTLED_INITIAL_COUNT,
  );
  const settledResetKey = `${options.selectedEnvironmentId ?? "all"}:${selectedProjectKey ?? "all"}:${timeRange}:${statusFilter ?? "all"}:${props.searchQuery.trim()}`;
  const [lastSettledResetKey, setLastSettledResetKey] = useState(settledResetKey);
  if (lastSettledResetKey !== settledResetKey) {
    setLastSettledResetKey(settledResetKey);
    setSettledVisibleCount(THREAD_LIST_V2_SETTLED_INITIAL_COUNT);
  }
  const showMoreSettled = () =>
    setSettledVisibleCount((count) => count + THREAD_LIST_V2_SETTLED_PAGE_COUNT);
  const {
    loaded: shelfPreferencesLoaded,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled,
    workingShelfExpanded,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
  } = useThreadListV2ShelfPreferences();
  const now = useThreadListNow(effectiveThreads);
  const listEnvironments = useAtomValue(threadListEnvironmentsAtom);
  const {
    providersByEnvironmentId,
    machineByEnvironmentId,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    snoozePresetsByEnvironmentId,
    pinningEnvironmentIds,
    autoSettleOptOutEnvironmentIds,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    titleRegenerationEnvironmentIds,
  } = listEnvironments;
  const resolveProviderInstance = useThreadRowProviderInstanceResolver(providersByEnvironmentId);
  const pendingOrder = usePendingThreadOrder();
  const hasSearchQuery = props.searchQuery.trim().length > 0;
  const scopedThreads = useMemo(() => {
    const projectRefKeys =
      selectedProjectScope === null || isGroupedMode
        ? null
        : new Set(
            selectedProjectScope.projectRefs.map((ref) =>
              scopedProjectKey(ref.environmentId, ref.projectId),
            ),
          );
    return effectiveThreads.filter((thread) => {
      if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
      if (
        options.selectedEnvironmentId !== null &&
        thread.environmentId !== options.selectedEnvironmentId
      ) {
        return false;
      }
      if (
        projectRefKeys !== null &&
        !projectRefKeys.has(scopedProjectKey(thread.environmentId, thread.projectId))
      ) {
        return false;
      }
      return true;
    });
  }, [effectiveThreads, isGroupedMode, options.selectedEnvironmentId, selectedProjectScope]);
  const timeRangeResult = useMemo(
    () =>
      filterThreadsBySessionTimeRange(scopedThreads, timeRange, {
        now,
        bypass: hasSearchQuery,
      }),
    [scopedThreads, timeRange, now, hasSearchQuery],
  );
  const statusSummary = useMemo(
    () =>
      summarizeSessionStatusCounts(timeRangeResult.threads, {
        now,
        settlementEnvironmentIds,
      }),
    [timeRangeResult.threads, now, settlementEnvironmentIds],
  );
  const statusFilteredThreads = useMemo(
    () =>
      filterThreadsBySessionStatus(timeRangeResult.threads, statusFilter, {
        now,
        settlementEnvironmentIds,
      }),
    [timeRangeResult.threads, statusFilter, now, settlementEnvironmentIds],
  );
  const threadBotByKey = useBotvisThreadBotMap(effectiveThreads, projectByKey, {
    deferInitialFetch: !props.visible,
  });
  const {
    layout: threadListV2Layout,
    items: threadListV2Items,
    contentOnlyThreadKeys: v2ContentOnlyThreadKeys,
    olderSettledShelf,
  } = useThreadListV2({
    threads: isGroupedMode ? EMPTY_SIDEBAR_THREADS : statusFilteredThreads,
    pendingTasks: isGroupedMode ? EMPTY_SIDEBAR_PENDING_TASKS : pendingTasks,
    environmentId: options.selectedEnvironmentId,
    projectRefs:
      selectedProjectScope === null || isGroupedMode ? null : selectedProjectScope.projectRefs,
    searchQuery: props.searchQuery,
    searchMatches: threadSearchMatchByKey,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    queuedThreadKeys,
    settledLimit: settledVisibleCount,
    now,
    pendingOrder,
    shelfPreferencesLoaded,
    workingShelfEnabled,
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded,
    selectedThreadKey,
    suppressOlderSettledShelf: isGroupedMode || statusFilter !== null || timeRange !== "all",
  });
  const groupedModel = useMemo(
    () =>
      isGroupedMode
        ? prepareGroupedSessionModel({
            threads: statusFilteredThreads,
            pendingTasks,
            projectScopes: pickableProjectGroups(projectScopes),
            projectByKey,
            scratchRootsByEnv,
            environmentId: options.selectedEnvironmentId,
            searchQuery: props.searchQuery,
            matchedThreadKeys: new Set(threadSearchMatchByKey.keys()),
            statusFilterActive: statusFilter !== null,
            now,
            settlementEnvironmentIds,
            botGroupTitle: t("Bot Sessions", "Bot 会话"),
          })
        : null,
    [
      isGroupedMode,
      statusFilteredThreads,
      pendingTasks,
      projectScopes,
      projectByKey,
      scratchRootsByEnv,
      options.selectedEnvironmentId,
      props.searchQuery,
      threadSearchMatchByKey,
      statusFilter,
      now,
      settlementEnvironmentIds,
      t,
    ],
  );
  const groupedListResult = useMemo(
    () =>
      groupedModel !== null
        ? materializeGroupedSessionList(groupedModel, {
            settlementEnvironmentIds,
            snoozeEnvironmentIds,
            queuedThreadKeys,
            expandedGroupKeys,
            expandedMoreGroupKeys,
            showEmptyProjects,
            selectedThreadKey,
            resolve: messages,
          })
        : null,
    [
      groupedModel,
      settlementEnvironmentIds,
      snoozeEnvironmentIds,
      queuedThreadKeys,
      expandedGroupKeys,
      expandedMoreGroupKeys,
      showEmptyProjects,
      selectedThreadKey,
      messages,
    ],
  );
  const contentOnlyThreadKeys =
    isGroupedMode && groupedListResult !== null
      ? groupedListResult.contentOnlyThreadKeys
      : v2ContentOnlyThreadKeys;
  const listItems: readonly SidebarListItem[] =
    isGroupedMode && groupedListResult !== null
      ? groupedListResult.items
      : settledShelfExpanded && threadListV2Layout.hiddenSettledCount > 0
        ? [
            ...threadListV2Items,
            {
              type: "v2-show-more",
              key: "v2-show-more",
              hiddenCount: threadListV2Layout.hiddenSettledCount,
              ...(olderSettledShelf.loading
                ? { state: "loading" as const }
                : olderSettledShelf.failed
                  ? { state: "failed" as const }
                  : {}),
            },
          ]
        : threadListV2Items;

  const handleSwipeableWillOpen = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current !== methods) {
      openSwipeableRef.current?.close();
      openSwipeableRef.current = methods;
    }
  };
  const handleSwipeableClose = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current === methods) {
      openSwipeableRef.current = null;
    }
  };
  // Destructure callback props; capturing all props would invalidate these row-closing handlers on unrelated changes.
  const { onSelectThread, onOpenThreadPullRequests } = props;
  // A row listed for a message match opens the thread at that message, by
  // tap or by shortcut.
  const handleSelectThread = (thread: EnvironmentThreadShell) => {
    const key = threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id });
    const messageId = contentOnlyThreadKeys.has(key)
      ? threadSearchMatchByKey.get(key)?.messageId
      : undefined;
    if (messageId) {
      requestThreadMessageJump(scopedThreadKey(thread.environmentId, thread.id), messageId);
    }
    const convId = extractBotConversationIdFromThread(thread);
    if (convId) {
      const botId = unifiedSync.botIdByConversationId.get(convId);
      const readAt = resolveThreadMarkReadTimestamp(thread, { now });
      markMobileThreadVisited(thread.environmentId, String(thread.id), readAt);
      if (botId) {
        const hasOtherUnreadForBot = effectiveThreads.some((candidate) => {
          if (candidate.environmentId !== thread.environmentId || candidate.id === thread.id) {
            return false;
          }
          const otherConvId = extractBotConversationIdFromThread(candidate);
          if (!otherConvId || unifiedSync.botIdByConversationId.get(otherConvId) !== botId) {
            return false;
          }
          return (
            buildMarkUnreadThreadsReadPlan([candidate], {
              now,
              settlementEnvironmentIds,
            }).length > 0
          );
        });
        if (!hasOtherUnreadForBot) {
          markBotvisMobileBotReadOptimistic(thread.environmentId, botId, readAt);
          void botvisMobileApi
            .markBotRead(thread.environmentId, botId, { readAt, conversationId: convId })
            .catch(() => undefined);
        }
      }
    }
    onSelectThread(thread);
    openSwipeableRef.current?.close();
  };
  const handleOpenThreadPullRequests = (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => {
    onOpenThreadPullRequests(thread, pr);
    openSwipeableRef.current?.close();
  };
  const handleScrollBeginDrag = () => {
    openSwipeableRef.current?.close();
  };
  const onFabScroll = useFabScroll();
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate({
    onScroll: onFabScroll,
    onScrollBeginDrag: handleScrollBeginDrag,
  });
  // Recycle equality needs project/search data for titles and favicons; keep the minute clock on items to limit updates.
  const creatingBotSession = botOpener.openingBotId !== null;
  const listExtraData = {
    activeNewTask,
    selectedThreadKey: selectedThreadKey ?? "",
    projectByKey,
    threadBotByKey,
    projectTitleByProjectKey,
    savedConnectionsById,
    listEnvironments,
    threadSearchMatchByKey,
    workingShelfEnabled,
    viewMode,
    creatingBotSession,
  };
  useThreadJumpShortcuts(listItems, handleSelectThread);
  const sidebarItemsAreEqual = (previous: SidebarListItem, item: SidebarListItem): boolean => {
    if (isThreadListV2ListItem(previous) && isThreadListV2ListItem(item)) {
      return threadListV2ListItemsAreEqual(previous, item);
    }
    if (previous.type === "v2-show-more" && item.type === "v2-show-more") {
      return previous.hiddenCount === item.hiddenCount && previous.state === item.state;
    }
    if (
      previous.type !== "v2-show-more" &&
      item.type !== "v2-show-more" &&
      !isThreadListV2ListItem(previous) &&
      !isThreadListV2ListItem(item)
    ) {
      return groupedSessionListItemsAreEqual(previous, item);
    }
    return false;
  };
  const groupedSwipeWidth = Math.max(0, props.width - 30);
  const renderListItem = ({ item }: { readonly item: SidebarListItem }) => {
    switch (item.type) {
      case "group-header": {
        const group = item.group;
        const onCreateSession =
          group.kind === "bots"
            ? handleStartNewBotSession
            : group.representative && !group.isScratch
              ? () => props.onNewThreadInProject(group.representative!)
              : undefined;
        return (
          <SessionProjectGroupHeader
            group={group}
            first={item.first}
            pane="sidebar"
            onToggleExpand={handleToggleGroupExpand}
            onCreateSession={onCreateSession}
            creatingSession={group.kind === "bots" ? creatingBotSession : false}
          />
        );
      }
      case "group-show-more":
        return (
          <SessionProjectGroupShowMoreRow
            hiddenCount={item.hiddenCount}
            pane="sidebar"
            onPress={() => handleExpandGroupMore(item.groupKey)}
          />
        );
      case "empty-projects-toggle":
        return (
          <SessionEmptyProjectsToggleRow
            count={item.count}
            expanded={item.expanded}
            pane="sidebar"
            onToggle={() => setShowEmptyProjects((prev) => !prev)}
          />
        );
      case "v2-pending": {
        const pendingScopeKey = scopedProjectKey(
          item.pendingTask.environmentId,
          item.pendingTask.projectId,
        );
        const pendingRow = (
          <ThreadListV2PendingRow
            pendingTask={item.pendingTask}
            selected={
              activeNewTask?.pendingKey === item.pendingTask.key ||
              (item.pendingTask.kind === "pending" &&
                scopedThreadKey(
                  item.pendingTask.environmentId,
                  item.pendingTask.message.threadId,
                ) === selectedThreadKey)
            }
            project={isGroupedMode ? null : (projectByKey.get(pendingScopeKey) ?? null)}
            environmentLabel={
              Object.keys(savedConnectionsById).length > 1
                ? (savedConnectionsById[item.pendingTask.environmentId]?.environmentLabel ?? null)
                : null
            }
            environmentMachine={machineByEnvironmentId.get(item.pendingTask.environmentId)}
            pane="sidebar"
            showPendingDivider={item.showPendingDivider}
            showTrailingDivider={item.showTrailingDivider}
            groupedSurfacePosition={item.groupedSurfacePosition}
            onSelectPendingTask={props.onOpenPendingTask}
            onDeletePendingTask={confirmDeletePendingTask}
            fullSwipeWidth={isGroupedMode ? groupedSwipeWidth : props.width - 20}
            onSwipeableClose={handleSwipeableClose}
            onSwipeableWillOpen={handleSwipeableWillOpen}
            simultaneousSwipeGesture={sidebarScrollGesture}
          />
        );
        return pendingRow;
      }
      case "v2-thread": {
        const thread = item.item.thread;
        const scopeKey = scopedProjectKey(thread.environmentId, thread.projectId);
        const threadBot =
          threadBotByKey.get(scopedThreadKey(thread.environmentId, thread.id)) ?? null;
        const threadRow = (
          <ThreadListV2Row
            onNewThreadOnBranch={props.onNewThreadOnBranch}
            thread={thread}
            variant={item.item.variant}
            hasQueuedMessages={item.hasQueuedMessages}
            snoozed={item.item.snoozed}
            pinned={item.item.pinned}
            wokeAt={item.item.wokeAt}
            snoozePresetMinute={item.snoozePresetMinute ?? ""}
            snoozeWakeLabelText={item.snoozeWakeLabelText}
            timeLabel={item.timeLabel}
            showTrailingDivider={item.showTrailingDivider}
            groupedSurfacePosition={item.groupedSurfacePosition}
            project={isGroupedMode ? null : (projectByKey.get(scopeKey) ?? null)}
            bot={threadBot}
            providerInstance={resolveProviderInstance(thread)}
            providers={providersByEnvironmentId.get(thread.environmentId)}
            environmentLabel={
              Object.keys(savedConnectionsById).length > 1
                ? (savedConnectionsById[thread.environmentId]?.environmentLabel ?? null)
                : null
            }
            environmentMachine={machineByEnvironmentId.get(thread.environmentId)}
            searchMatch={
              // Only rows listed for their messages show one and open at it.
              contentOnlyThreadKeys.has(
                threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
              )
                ? threadSearchMatchByKey.get(
                    threadSearchMatchKey({
                      environmentId: thread.environmentId,
                      threadId: thread.id,
                    }),
                  )
                : undefined
            }
            searchQuery={threadSearch.query}
            pane="sidebar"
            selected={
              !activeNewTask &&
              scopedThreadKey(thread.environmentId, thread.id) === selectedThreadKey
            }
            fullSwipeWidth={isGroupedMode ? groupedSwipeWidth : props.width - 20}
            onSelectThread={handleSelectThread}
            onOpenThreadPullRequests={handleOpenThreadPullRequests}
            onDeleteThread={confirmDeleteThread}
            onArchiveThread={archiveThread}
            onRenameThread={renameThread}
            onRegenerateThreadTitle={regenerateThreadTitle}
            titleRegenerationSupported={titleRegenerationEnvironmentIds.has(thread.environmentId)}
            settlementSupported={settlementEnvironmentIds.has(thread.environmentId)}
            onSettleThread={settleThread}
            snoozeSupported={snoozeEnvironmentIds.has(thread.environmentId)}
            snoozePresets={snoozePresetsByEnvironmentId.get(thread.environmentId)}
            pinningSupported={pinningEnvironmentIds.has(thread.environmentId)}
            autoSettleOptOutSupported={autoSettleOptOutEnvironmentIds.has(thread.environmentId)}
            reorderSupported={
              !isGroupedMode &&
              (item.item.pinned
                ? pinReorderEnvironmentIds.has(thread.environmentId)
                : !workingShelfEnabled && activeReorderEnvironmentIds.has(thread.environmentId))
            }
            canMoveUp={item.canMoveUp}
            canMoveDown={item.canMoveDown}
            onSnoozeThread={snoozeThread}
            onUnsnoozeThread={unsnoozeThread}
            onUnsettleThread={unsettleThread}
            onPinThread={pinThread}
            onUnpinThread={unpinThread}
            onSetThreadAutoSettle={setThreadAutoSettle}
            onMoveThread={moveThread}
            onSwipeableClose={handleSwipeableClose}
            onSwipeableWillOpen={handleSwipeableWillOpen}
            simultaneousSwipeGesture={sidebarScrollGesture}
          />
        );
        return threadRow;
      }
      case "v2-working-shelf":
        return (
          <ThreadListV2WorkingShelfHeader
            count={item.count}
            disabled={item.disabled}
            expanded={item.expanded}
            onToggle={toggleWorkingShelf}
            pane="sidebar"
          />
        );
      case "v2-snoozed-shelf":
        return (
          <ThreadListV2SnoozedShelfHeader
            count={item.count}
            disabled={item.disabled}
            expanded={item.expanded}
            onToggle={toggleSnoozedShelf}
            pane="sidebar"
          />
        );
      case "v2-settled-shelf":
        return (
          <ThreadListV2SettledShelfHeader
            count={item.count}
            disabled={item.disabled}
            expanded={item.expanded}
            onToggle={toggleSettledShelf}
            pane="sidebar"
          />
        );
      case "v2-show-more":
        return (
          <ThreadListV2ShowMoreRow
            pane="sidebar"
            hiddenCount={item.hiddenCount}
            {...(item.state === undefined ? {} : { state: item.state })}
            onPress={() => {
              olderSettledShelf.retry();
              showMoreSettled();
            }}
          />
        );
    }
  };
  const header = (
    <WorkspaceListHeader
      accessibilityLabel={gt("{appName}, Sessions", { appName: "Botvis" })}
      onOpenEnvironments={props.onOpenEnvironmentSettings}
      onOpenSettings={props.onOpenSettings}
      search={{
        value: props.searchQuery,
        onChangeText: props.onSearchQueryChange,
        placeholder: gt("Search", { $context: "search field placeholder" }),
        accessibilityLabel: gt("Search threads"),
      }}
      filter={{
        customized: options.selectedEnvironmentId !== null || selectedProjectKey !== null,
        items: buildHomeListFilterMenuItems(
          {
            environments,
            projects: projectFilterOptions,
            selectedEnvironmentId: options.selectedEnvironmentId,
            selectedProjectKey,
            onEnvironmentChange: setSelectedEnvironmentId,
            onProjectChange: setSelectedProjectKey,
          },
          messages,
        ),
      }}
      sidebar={{
        width: props.width,
        visible: props.visible,
        onRequestVisibility: props.onRequestVisibility,
      }}
    />
  );
  const showAddEnvironment =
    !catalogState.isLoadingConnections &&
    !catalogState.hasReadyEnvironment &&
    !catalogState.hasConnectingEnvironment;
  const listEmpty = (
    <View>
      <Text
        className={
          Platform.OS === "android"
            ? "px-4 py-4 text-center text-sm text-drawer-foreground-muted"
            : "px-2 py-4 text-sm text-drawer-foreground-muted"
        }
      >
        {catalogState.isLoadingConnections
          ? gt("Loading threads…")
          : showAddEnvironment
            ? gt("No environments connected")
            : props.searchQuery.trim().length > 0
              ? threadSearch.isPending
                ? gt("Searching thread messages…")
                : threadSearch.failed
                  ? gt("Couldn't search thread messages")
                  : gt("No matching threads")
              : selectedProjectScope !== null
                ? gt("No threads in {project}", { project: selectedProjectScope.title })
                : gt("No threads yet")}
      </Text>
      {showAddEnvironment ? (
        <View className={Platform.OS === "android" ? "self-center" : "px-2"}>
          <Button
            tone="primary"
            size="compact"
            icon="plus"
            label={gt("Add environment")}
            onPress={props.onOpenEnvironmentSettings}
          />
        </View>
      ) : null}
    </View>
  );

  const handleToggleStatusFilter = (target: Exclude<SessionStatusFilter, null>) => {
    void Haptics.selectionAsync().catch(() => {});
    setStatusFilter((current) => toggleSessionStatusFilter(current, target));
  };
  const sidebarControlsBar = catalogState.hasConnections ? (
    <View className="gap-1.5 border-b border-border-subtle/70 px-2.5 pt-2 pb-2">
      <View className="flex-row items-center justify-between gap-2">
        <WorkspaceViewToggle<SessionsViewMode>
          value={viewMode}
          options={[
            {
              value: "sessions",
              label: t("All", "全部"),
              accessibilityLabel: t("View all sessions", "查看全部会话"),
            },
            {
              value: "projects",
              label: t("Projects", "按项目"),
              accessibilityLabel: t("Group sessions by project and Bot", "按项目与 Bot 分组查看"),
            },
          ]}
          onChange={handleChangeViewMode}
        />
        <Text textRole="micro" className="tabular-nums text-foreground-tertiary">
          {statusFilteredThreads.length}
        </Text>
      </View>
      <View className="flex-row flex-wrap items-center gap-1">
        <Menu
          title={t("Session time range", "会话显示范围")}
          actions={SESSION_TIME_RANGE_OPTIONS.map((option) => ({
            id: option.value,
            title: sidebarTimeRangeMenuTitle(option.value, t),
            state: timeRange === option.value ? "on" : "off",
          }))}
          onPressAction={({ nativeEvent }) => {
            void Haptics.selectionAsync().catch(() => {});
            setTimeRange(resolveSessionTimeRange(nativeEvent.event));
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Filter sessions by time range", "切换会话显示时间范围")}
            hitSlop={6}
            className={cn(
              "flex-row items-center gap-1 rounded-full border px-2 py-0.5 active:opacity-75",
              timeRange !== "all" ? "border-border bg-subtle" : "border-border-subtle bg-card",
            )}
          >
            <SymbolView name="clock" size={10} tintColorClassName="accent-icon-muted" />
            <Text className="font-t3-medium text-2xs text-foreground-secondary">
              {sidebarTimeRangeShortLabel(timeRange, t)}
            </Text>
            <SymbolView name="chevron.down" size={8} tintColorClassName="accent-icon-muted" />
          </Pressable>
        </Menu>
        {statusSummary.abnormalCount > 0 || statusFilter === "abnormal" ? (
          <StatusPill
            size="compact"
            dotClassName="bg-adaptive-amber-700-400"
            label={t(
              `Alert ${statusSummary.abnormalCount}`,
              `待处理 ${statusSummary.abnormalCount}`,
            )}
            pillClassName="bg-adaptive-amber-500-a12-a16"
            textClassName="text-adaptive-amber-700-300"
            selected={statusFilter === "abnormal"}
            selectedClassName="border border-adaptive-amber-700-400"
            onPress={() => handleToggleStatusFilter("abnormal")}
          />
        ) : null}
        {statusSummary.unreadCount > 0 || statusFilter === "unread" ? (
          <StatusPill
            size="compact"
            dotClassName="bg-adaptive-emerald-600-400"
            label={t(`Unread ${statusSummary.unreadCount}`, `未读 ${statusSummary.unreadCount}`)}
            pillClassName="bg-adaptive-emerald-500-a12-a16"
            textClassName="text-adaptive-emerald-700-300"
            selected={statusFilter === "unread"}
            selectedClassName="border border-adaptive-emerald-600-400"
            onPress={() => handleToggleStatusFilter("unread")}
          />
        ) : null}
        {statusSummary.activeCount > 0 || statusFilter === "running" ? (
          <StatusPill
            size="compact"
            dotClassName="bg-adaptive-sky-600-400"
            breathing={statusSummary.activeCount > 0}
            label={t(`Running ${statusSummary.activeCount}`, `运行中 ${statusSummary.activeCount}`)}
            pillClassName="bg-adaptive-sky-500-a12-a16"
            textClassName="text-adaptive-sky-700-300"
            selected={statusFilter === "running"}
            selectedClassName="border border-adaptive-sky-600-400"
            onPress={() => handleToggleStatusFilter("running")}
          />
        ) : null}
      </View>
    </View>
  ) : null;

  if (Platform.OS === "ios") {
    return (
      <>
        {header}
        <View className="flex-1">
          <SwipeableScrollGateProvider enabled={swipeEnabled}>
            <GestureDetector gesture={sidebarScrollGesture}>
              <AnimatedLegendList
                key={viewMode}
                renderScrollComponent={NativeScrollView}
                itemLayoutAnimation={isGroupedMode ? undefined : THREAD_LIST_ROW_LAYOUT}
                data={listItems}
                drawDistance={500}
                estimatedItemSize={64}
                extraData={listExtraData}
                getItemType={(item) => item.type}
                itemsAreEqual={sidebarItemsAreEqual}
                keyExtractor={(item) => item.key}
                renderItem={renderListItem}
                ListHeaderComponent={sidebarControlsBar}
                automaticallyAdjustsScrollIndicatorInsets
                // The column lays the list under its bar, glass or solid; UIKit insets it past both.
                contentInsetAdjustmentBehavior="automatic"
                contentContainerStyle={[
                  styles.threadListContent,
                  {
                    paddingBottom: Math.max(insets.bottom, 16) + 16,
                    paddingTop: 6,
                  },
                ]}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                {...scrollGateHandlers}
                recycleItems
                scrollEventThrottle={16}
                showsVerticalScrollIndicator={false}
                style={styles.threadList}
                ListEmptyComponent={listEmpty}
              />
            </GestureDetector>
          </SwipeableScrollGateProvider>
          <ThreadUndoNotice visible={props.visible} />
        </View>
      </>
    );
  }

  // Android: the bar floats below the list.
  return (
    <View testID="thread-navigation-sidebar" className="flex-1 bg-header">
      <View
        className="flex-1"
        style={{
          marginHorizontal: 4,
          paddingBottom: insets.bottom,
          backgroundColor: drawerColor,
          borderTopLeftRadius: 28,
          borderTopRightRadius: 28,
          overflow: "hidden",
        }}
      >
        {sidebarControlsBar}
        {listItems.length === 0 ? (
          <View className="flex-1 items-center justify-center">{listEmpty}</View>
        ) : (
          <SwipeableScrollGateProvider enabled={swipeEnabled}>
            <GestureDetector gesture={sidebarScrollGesture}>
              {/* oxlint-disable-next-line t3code/require-registered-list-scroll -- The Android sidebar has no native header to register with. */}
              <AnimatedLegendList
                key={viewMode}
                itemLayoutAnimation={isGroupedMode ? undefined : THREAD_LIST_ROW_LAYOUT}
                data={listItems}
                drawDistance={500}
                estimatedItemSize={64}
                extraData={listExtraData}
                getItemType={(item) => item.type}
                itemsAreEqual={sidebarItemsAreEqual}
                keyExtractor={(item) => item.key}
                renderItem={renderListItem}
                contentContainerStyle={{
                  paddingBottom: floatingTabsEnabled
                    ? FLOATING_TABS.bottom + FLOATING_TABS.edge + fabSize
                    : Math.max(insets.bottom, 16) + fabClearance - insets.bottom,
                  paddingTop: 6,
                }}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                {...scrollGateHandlers}
                recycleItems
                scrollEventThrottle={16}
                showsVerticalScrollIndicator={false}
                style={styles.threadList}
                ListEmptyComponent={listEmpty}
              />
            </GestureDetector>
          </SwipeableScrollGateProvider>
        )}
      </View>
      {header}
      <ThreadUndoNotice visible={props.visible} />
    </View>
  );
}

const styles = StyleSheet.create({
  threadList: {
    flex: 1,
  },
  threadListContent: {
    paddingHorizontal: 8,
  },
});
