import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { StatusPill } from "../../components/StatusPill";
import { ActionPillButton } from "../botvis/ActionPillButton";
import {
  BatchPendingSessionsSheet,
  type PendingBatchAction,
  type PendingBatchActionResult,
} from "../botvis/BatchPendingSessionsSheet";
import { botvisMobileApi } from "../botvis/api";
import { useBotvisMobileText } from "../botvis/i18n";
import {
  extractBotConversationIdFromThread,
  isInternalBotvisChatProject,
} from "../botvis/projectIdentity";
import {
  SESSION_TIME_RANGE_OPTIONS,
  applyLocalThreadVisits,
  buildMarkUnreadThreadsReadPlan,
  collectPendingBatchTargets,
  filterThreadsBySessionStatus,
  filterThreadsBySessionTimeRange,
  filterUnifiedSessionThreads,
  resolveSessionTimeRange,
  resolveThreadMarkReadTimestamp,
  summarizeSessionStatusCounts,
  toggleSessionStatusFilter,
  type PendingBatchTarget,
  type SessionStatusFilter,
  type SessionTimeRange,
} from "../botvis/projectSessions.logic";
import {
  markBotvisMobileBotReadOptimistic,
  markMobileThreadVisited,
  useAllMobileThreadLastVisitedAt,
  useBotvisThreadBotMap,
  useBotvisUnifiedSessionsSyncState,
} from "../botvis/state";
import { useSessionsTimeRange } from "../botvis/use-sessions-time-range";
import { useBarOverlap, useContentTopInset } from "../../components/ui/useBarInset";
import { usePaneRole } from "../../components/ui/Pane";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useActiveNewTask } from "../../state/active-new-task";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import type { ThreadMoveDestination } from "../threads/threadOrder";
import type { LegendListRef } from "@legendapp/list/react-native";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import { THREAD_LIST_ROW_LAYOUT } from "../threads/threadListAnimations";
import {
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
  type SidebarProjectGroupingMode,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
  type ScrollViewProps,
  type GestureResponderEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { NativeScrollViewMarker as ScrollViewMarker } from "../../native/NativeScrollViewMarker";
import { GestureDetector, useNativeGesture } from "react-native-gesture-handler";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { cn } from "../../lib/cn";
import {
  ANDROID_READING_MAX_WIDTH,
  deriveCenteredContentHorizontalPadding,
} from "../../lib/layout";
import { EmptyState } from "../../components/ui/EmptyState";
import { FloatingActionButton } from "../../components/ui/FloatingActionButton";
import type { WorkspaceEnvironment, WorkspaceState } from "../../state/workspaceModel";
import type { SavedRemoteConnection } from "../../lib/connection";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { nativeHeaderScrollEdgeEffects } from "../../native/scrollEdgeEffects";
import {
  useNativeColumnLayoutMetrics,
  useNativeLayoutMetrics,
} from "../../native/native-layout-metrics";
import { useWorkspaceListEmptyTopInset } from "../layout/workspace/workspace-list-insets";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { useServerConfigs } from "../../state/entities";
import { useThreadSearch } from "../../state/queries";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { clearComposerDraft } from "../../state/use-composer-drafts";
import { refreshArchivedThreadsForEnvironment } from "../archive/useArchivedThreadSnapshots";
import { requestThreadMessageJump } from "../threads/threadMessageJump";
import { useThreadListSearchMatches } from "../threads/useThreadListSearchMatches";
import { useThreadListV2 } from "../threads/useThreadListV2";
import { useSidebarRowThreadKey } from "../threads/useSidebarRowThreadKey";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { useSearchScrollRestoration } from "../layout/workspace/useSearchScrollRestoration";
import { useThreadJumpShortcuts } from "../keyboard/threadKeyboardShortcuts";
import { usePendingThreadOrder } from "../../state/thread-order";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import {
  ThreadListV2PendingRow,
  ThreadListV2Row,
  ThreadListV2SettledShelfHeader,
  ThreadListV2ShowMoreRow,
  ThreadListV2SnoozedShelfHeader,
  ThreadListV2WorkingShelfHeader,
} from "../threads/thread-list-v2-items";
import { useThreadRowProviderInstanceResolver } from "../threads/thread-provider-instance";
import { useOpenThreadPullRequests } from "../threads/use-open-thread-pull-requests";
import type { ThreadPrPresentation } from "../../state/thread-pr-presentation";
import {
  threadListV2ListItemsAreEqual,
  THREAD_LIST_V2_SETTLED_INITIAL_COUNT,
  THREAD_LIST_V2_SETTLED_PAGE_COUNT,
  type ThreadListV2ListItem,
} from "../threads/threadListV2";
import { useThreadListV2ShelfPreferences } from "../threads/use-thread-list-v2-shelf-preferences";
import type { HomeListFilterMenuEnvironment } from "./home-list-filter-menu";
import {
  buildHomeProjectScopes,
  findHomeProjectScope,
  type HomeProjectSortOrder,
  sortHomeProjectScopes,
} from "./homeThreadList";
import { createSwipeRowActivation } from "./swipe-row-activation";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "./thread-swipe-actions";
import { useFabScroll } from "./FabScrollContext";
import { holdLaunchSplashForHomeRows, settleLaunchSplashHomeRows } from "./home-launch-splash";
import {
  useWorkspaceTabScrollToTop,
  useWorkspaceTabs,
} from "../layout/workspace/WorkspaceTabsContext";
import { ThreadListFilters } from "./ThreadListFilters";
import { ProjectFilterSheet } from "./ProjectFilterSheet";
import { buildProjectFilterOptions } from "./projectFilterSheet.logic";
import { deriveHomeEmptyState } from "./home-empty-state";
import { useDynamicSessionQuery } from "./useDynamicSessionQuery";

interface HomeScreenProps {
  /** Whether this list is the one on screen; see `useHomeRouteVisible`. */
  readonly visible: boolean;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly catalogState: WorkspaceState;
  readonly savedConnectionsById: Readonly<Record<string, SavedRemoteConnection>>;
  readonly environments: ReadonlyArray<
    HomeListFilterMenuEnvironment & Pick<WorkspaceEnvironment, "connectionState">
  >;
  readonly searchQuery: string;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedProjectKey: string | null;
  readonly projectSortOrder: HomeProjectSortOrder;
  readonly projectGroupingMode: SidebarProjectGroupingMode;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
  readonly onProjectChange: (projectKey: string | null) => void;
  readonly onAddConnection: () => void;
  readonly onOpenSettings: () => void;
  readonly onStartNewTask: () => void;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onArchiveThread: (thread: EnvironmentThreadShell) => void;
  readonly onDeleteThread: (thread: EnvironmentThreadShell) => void;
  readonly onSettleThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSnoozeThread: (
    thread: EnvironmentThreadShell,
    snoozedUntil: string,
  ) => Promise<boolean>;
  readonly onUnsnoozeThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onUnsettleThread: (thread: EnvironmentThreadShell) => void;
  readonly onPinThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onUnpinThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSetThreadAutoSettle: (
    thread: EnvironmentThreadShell,
    enabled: boolean,
  ) => Promise<boolean>;
  readonly onMoveThread: (
    thread: EnvironmentThreadShell,
    direction: ThreadMoveDestination,
  ) => Promise<boolean>;
  readonly onRenameThread: (thread: EnvironmentThreadShell) => void;
  readonly onRegenerateThreadTitle: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSelectPendingTask: (pendingTask: PendingNewTask) => void;
  readonly onDeletePendingTask: (pendingTask: PendingNewTask) => void;
  readonly onNewThreadOnBranch: (thread: EnvironmentThreadShell) => void;
  readonly onNewThreadInProject: (project: EnvironmentProject) => void;
}

const ESTIMATED_THREAD_LIST_V2_ROW_HEIGHT = 72;
// Rows away from the viewport skip their swipe actions (see
// swipe-row-activation), so render further ahead: a fast fling then reaches
// rows that are already built instead of rows still being rebuilt.
const THREAD_LIST_V2_DRAW_DISTANCE = 1_000;

function timeRangeShortLabel(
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
      return t("All time", "全部");
  }
}

function timeRangeMenuTitle(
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

async function runWithConcurrency<T>(
  items: ReadonlyArray<T>,
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  const runWorker = async () => {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item !== undefined) {
        await worker(item);
      }
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
}

function HomeTopContentSpacer() {
  return <View className="h-1.5" />;
}

function HomeScrollView(props: ComponentProps<typeof ScrollView>) {
  const primaryColumn = use(NativePrimaryColumnContext);
  const sidebarSurface = usePaneRole() === "sidebar" && primaryColumn !== null;
  if (Platform.OS !== "ios") return <ScrollView {...props} />;

  // Register the scroll view explicitly; layout and header siblings hide it from UIKit.
  return (
    <ScrollViewMarker
      style={{ flex: 1 }}
      scrollEdgeEffects={{
        ...nativeHeaderScrollEdgeEffects(Platform.OS, Platform.Version),
        top: Number.parseInt(String(Platform.Version), 10) >= 27 ? "automatic" : "soft",
      }}
    >
      <ScrollView
        {...props}
        // UIKit's scroll-edge material needs the scroll view's own surface color.
        className={cn(props.className, sidebarSurface ? "bg-drawer" : "bg-screen")}
      />
    </ScrollViewMarker>
  );
}

function renderHomeScrollView(props: ScrollViewProps) {
  // The list passes its content and ref in these props; keep the marker inside the real ScrollView.
  return <HomeScrollView {...props} />;
}

export function HomeScreen(props: HomeScreenProps) {
  const gt = useGT();
  const m = useMessages();
  const t = useBotvisMobileText();
  const usesNativeWorkspaceColumns = useNativeWorkspaceColumnsSupported();
  const workspace = useWorkspaceTabs();
  const [initialScrollOffset] = useState(() => workspace?.getScrollOffset("threads") ?? 0);
  const primaryColumn = use(NativePrimaryColumnContext);
  const sidebarSurface = usePaneRole() === "sidebar" && primaryColumn !== null;
  const contentBackground = sidebarSurface ? "bg-drawer" : "bg-screen";
  const containerClassName = cn(
    "flex-1",
    Platform.OS === "android" ? "bg-header" : contentBackground,
  );
  const columnMetrics = useNativeColumnLayoutMetrics();
  const activeNewTask = useActiveNewTask();
  const sidebarRowThreadKey = useSidebarRowThreadKey(primaryColumn?.selectedThreadKey ?? null);
  const selectedThreadKey = activeNewTask ? null : sidebarRowThreadKey;
  const fullSwipeWidth = primaryColumn && columnMetrics ? columnMetrics.width - 20 : undefined;
  const queuedThreadKeys = useQueuedThreadKeys();
  const openSwipeableRef = useRef<SwipeableMethods | null>(null);
  const homeScrollGesture = useNativeGesture();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const contentTopInset = useContentTopInset();
  const hasFixedFilterBar = (Platform.OS === "ios" && workspace !== null) || !sidebarSurface;
  const listContentTopInset = hasFixedFilterBar ? 0 : contentTopInset;
  const emptyTopInset = useWorkspaceListEmptyTopInset();
  const { fabClearance } = useAndroidControlSizing();
  const screenMetrics = useNativeLayoutMetrics();
  const contentSideInsets = usesNativeWorkspaceColumns
    ? (columnMetrics ?? screenMetrics)?.safeArea
    : undefined;
  // Wide Android lists need reading-width gutters to clear edges and camera cutouts.
  const { width: windowWidth } = useWindowDimensions();
  const androidListGutter =
    Platform.OS === "android"
      ? deriveCenteredContentHorizontalPadding({
          viewportWidth: windowWidth,
          maxContentWidth: ANDROID_READING_MAX_WIDTH,
          minimumPadding: 0,
        })
      : 0;
  const iosBottomClearance = Math.max(
    columnMetrics?.safeArea.bottom ?? insets.bottom,
    24,
    workspace?.bottomClearance ?? 0,
  );
  const searchEnvironmentIds =
    props.selectedEnvironmentId === null
      ? props.environments
          .filter((environment) => environment.connectionState === "connected")
          .map((environment) => environment.environmentId)
      : props.environments.some(
            (environment) =>
              environment.environmentId === props.selectedEnvironmentId &&
              environment.connectionState === "connected",
          )
        ? [props.selectedEnvironmentId]
        : [];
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

  const handleScrollBeginDrag = () => {
    openSwipeableRef.current?.close();
  };
  const openThreadPullRequests = useOpenThreadPullRequests();
  const handleOpenThreadPullRequests = (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => {
    openSwipeableRef.current?.close();
    openThreadPullRequests(thread, pr);
  };
  const onFabScroll = useFabScroll();
  const listRef = useRef<LegendListRef>(null);
  const searchMode = workspace?.state.tabs.threads.searchMode;
  const restoredOffset = workspace?.state.tabs.threads.scrollOffset;
  useSearchScrollRestoration(searchMode, () => {
    if (restoredOffset === undefined) return;
    void listRef.current?.scrollToOffset({
      offset: restoredOffset - listContentTopInset,
      animated: false,
    });
  });
  useWorkspaceTabScrollToTop("threads", () => {
    void listRef.current?.scrollToOffset({
      offset: -listContentTopInset,
      animated: true,
    });
  });
  const swipeRowActivation = createSwipeRowActivation();
  const activateVisibleRows = (rows: ReadonlyArray<ThreadListV2ListItem>) => {
    const state = listRef.current?.getState();
    if (state === undefined || !(state.end >= 0)) return;
    swipeRowActivation.activate(
      rows.slice(Math.max(0, state.start - 2), state.end + 3).map((row) => row.key),
    );
  };
  // Status-bar, accessibility and programmatic scrolls bypass the gate; activate visible rows after settling.
  const activationTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the row activation timer on unmount
  useEffect(() => () => clearTimeout(activationTimerRef.current), []);
  const handleListScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    onFabScroll?.(event);
    if (workspace)
      workspace.recordScrollOffset(
        "threads",
        Math.max(0, event.nativeEvent.contentOffset.y + listContentTopInset),
      );
    clearTimeout(activationTimerRef.current);
    activationTimerRef.current = setTimeout(
      () => activateVisibleRows(listRef.current?.getState().data ?? []),
      200,
    );
  };
  const trackListTouches = (event: GestureResponderEvent, started: boolean) => {
    const { changedTouches, touches } = event.nativeEvent;
    swipeRowActivation.trackTouches(
      started ? changedTouches.map((touch) => String(touch.identifier)) : [],
      touches.map((touch) => String(touch.identifier)),
    );
  };
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate({
    onScroll: handleListScroll,
    onScrollBeginDrag: handleScrollBeginDrag,
  });

  const { projects, selectedEnvironmentId, projectGroupingMode } = props;
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects,
          environmentId: selectedEnvironmentId,
          projectGroupingMode,
        },
        m,
      ),
    [projects, selectedEnvironmentId, projectGroupingMode, m],
  );
  const hasSearchQuery = props.searchQuery.trim().length > 0;
  const serverConfigs = useServerConfigs();
  const projectByKey = useMemo(() => {
    const map = new Map<string, EnvironmentProject>();
    for (const project of props.projects) {
      map.set(scopedProjectKey(project.environmentId, project.id), project);
    }
    return map;
  }, [props.projects]);
  const unifiedSync = useBotvisUnifiedSessionsSyncState();

  const v2ProjectScopeKey = props.selectedProjectKey;
  // An archived project's filter reads as all projects, matching the filter menu.
  const v2ScopedProjectGroup = findHomeProjectScope(
    pickableProjectGroups(projectScopes),
    v2ProjectScopeKey,
  );
  const threadSearch = useThreadSearch(
    searchEnvironmentIds,
    props.searchQuery,
    v2ScopedProjectGroup === null
      ? {}
      : { projectIds: v2ScopedProjectGroup.projectRefs.map((ref) => ref.projectId) },
  );
  const threadSearchMatchByKey = useThreadListSearchMatches(props.threads, threadSearch);
  const v2ProjectTitleByProjectKey = new Map<string, string>([
    ...projectScopes.flatMap((scope) =>
      scope.projectRefs.map(
        (projectRef) =>
          [scopedProjectKey(projectRef.environmentId, projectRef.projectId), scope.title] as const,
      ),
    ),
    ...props.projects
      .filter((project) =>
        isInternalBotvisChatProject({
          id: project.id,
          title: project.title,
          workspaceRoot: project.workspaceRoot,
        }),
      )
      .map((project) => [scopedProjectKey(project.environmentId, project.id), "Bot"] as const),
  ]);
  const handleSettleThread = props.onSettleThread;
  const handleSnoozeThread = props.onSnoozeThread;
  const handleUnsnoozeThread = props.onUnsnoozeThread;
  const handlePinThread = props.onPinThread;
  const handleMoveThread = props.onMoveThread;
  const handleUnpinThread = props.onUnpinThread;
  const handleSetThreadAutoSettle = props.onSetThreadAutoSettle;
  const handleRegenerateThreadTitle = props.onRegenerateThreadTitle;
  const handleRenameThread = props.onRenameThread;
  const handleDeleteThread = props.onDeleteThread;
  const handleUnsettleThread = props.onUnsettleThread;
  const { timeRange, setTimeRange } = useSessionsTimeRange();
  const localVisitedAtByKey = useAllMobileThreadLastVisitedAt();
  const effectiveThreads = useMemo(
    () =>
      filterUnifiedSessionThreads(
        applyLocalThreadVisits(
          props.threads,
          localVisitedAtByKey,
          unifiedSync.botReadAtByConversationId,
        ),
        {
          silentConversationIds: unifiedSync.silentConversationIds,
          disabledConversationIds: unifiedSync.disabledConversationIds,
        },
      ),
    [
      props.threads,
      localVisitedAtByKey,
      unifiedSync.botReadAtByConversationId,
      unifiedSync.silentConversationIds,
      unifiedSync.disabledConversationIds,
    ],
  );
  const visitThreadCommand = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const resolvePendingRequestsCommand = useAtomCommand(threadEnvironment.resolvePendingRequests, {
    reportFailure: false,
  });
  const settleThreadCommand = useAtomCommand(threadEnvironment.settle, { reportFailure: false });
  const archiveThreadCommand = useAtomCommand(threadEnvironment.archive, { reportFailure: false });
  const deleteThreadCommand = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const [statusFilter, setStatusFilter] = useState<SessionStatusFilter>(null);
  const [projectFilterSheetOpen, setProjectFilterSheetOpen] = useState(false);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [batchPendingOpen, setBatchPendingOpen] = useState(false);
  const [serverPendingThreads, setServerPendingThreads] =
    useState<ReadonlyArray<EnvironmentThreadShell> | null>(null);
  const [loadingBatchPending, setLoadingBatchPending] = useState(false);
  const [optimisticUnreadCleared, setOptimisticUnreadCleared] = useState(false);
  const [settledVisibleCount, setSettledVisibleCount] = useState(
    THREAD_LIST_V2_SETTLED_INITIAL_COUNT,
  );
  const settledResetKey = `${props.selectedEnvironmentId ?? "all"}:${v2ProjectScopeKey ?? "all"}:${timeRange}:${statusFilter ?? "all"}:${props.searchQuery.trim()}`;
  const [lastSettledResetKey, setLastSettledResetKey] = useState(settledResetKey);
  if (lastSettledResetKey !== settledResetKey) {
    setLastSettledResetKey(settledResetKey);
    setSettledVisibleCount(THREAD_LIST_V2_SETTLED_INITIAL_COUNT);
    setOptimisticUnreadCleared(false);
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

  const supportedSessionQueryEnvironmentIds = useMemo(() => {
    const supported = new Set<EnvironmentId>();
    for (const [envId, config] of serverConfigs.entries()) {
      if (
        config.threadSessionQuery === true ||
        config.environment?.capabilities?.threadSessionQuery === true
      ) {
        supported.add(envId);
      }
    }
    return supported;
  }, [serverConfigs]);

  const projectIdsByEnv = useMemo(() => {
    const map = new Map<EnvironmentId, ReadonlyArray<ProjectId> | undefined>();
    if (v2ScopedProjectGroup === null) {
      for (const envId of searchEnvironmentIds) {
        map.set(envId, undefined);
      }
      return map;
    }
    const grouped = new Map<EnvironmentId, ProjectId[]>();
    for (const ref of v2ScopedProjectGroup.projectRefs) {
      const list = grouped.get(ref.environmentId);
      if (list) list.push(ref.projectId);
      else grouped.set(ref.environmentId, [ref.projectId]);
    }
    for (const envId of searchEnvironmentIds) {
      map.set(envId, grouped.get(envId) ?? []);
    }
    return map;
  }, [searchEnvironmentIds, v2ScopedProjectGroup]);

  const dynamicSessionQuery = useDynamicSessionQuery({
    enabled: props.visible && !hasSearchQuery,
    environmentIds: searchEnvironmentIds,
    supportedEnvironmentIds: supportedSessionQueryEnvironmentIds,
    projectIdsByEnv,
    timeRange,
    statusFilter,
    liveThreads: effectiveThreads,
    localVisitedAtByKey,
  });
  const useServerSessions = !hasSearchQuery && dynamicSessionQuery.serverBacked;
  const serverUnifiedThreads = useMemo(
    () =>
      filterUnifiedSessionThreads(
        applyLocalThreadVisits(
          dynamicSessionQuery.threads,
          localVisitedAtByKey,
          unifiedSync.botReadAtByConversationId,
        ),
        {
          silentConversationIds: unifiedSync.silentConversationIds,
          disabledConversationIds: unifiedSync.disabledConversationIds,
        },
      ),
    [
      dynamicSessionQuery.threads,
      localVisitedAtByKey,
      unifiedSync.botReadAtByConversationId,
      unifiedSync.silentConversationIds,
      unifiedSync.disabledConversationIds,
    ],
  );

  const liveThreadCountRef = useRef(props.threads.length);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-query server page when threads are added/archived/deleted
  useEffect(() => {
    if (liveThreadCountRef.current !== props.threads.length) {
      liveThreadCountRef.current = props.threads.length;
      if (useServerSessions) {
        dynamicSessionQuery.refresh();
      }
    }
  }, [dynamicSessionQuery, props.threads.length, useServerSessions]);

  const timeRangeFilteredAll = useMemo(
    () =>
      filterThreadsBySessionTimeRange(effectiveThreads, timeRange, {
        now,
        bypass: hasSearchQuery,
      }),
    [effectiveThreads, timeRange, now, hasSearchQuery],
  );
  const statusFilteredThreads = useMemo(
    () =>
      useServerSessions
        ? filterThreadsBySessionStatus(serverUnifiedThreads, statusFilter, {
            now,
            settlementEnvironmentIds,
          })
        : filterThreadsBySessionStatus(timeRangeFilteredAll.threads, statusFilter, {
            now,
            settlementEnvironmentIds,
          }),
    [
      useServerSessions,
      serverUnifiedThreads,
      timeRangeFilteredAll.threads,
      statusFilter,
      now,
      settlementEnvironmentIds,
    ],
  );
  const threadsForBotMap = useMemo(() => {
    if (!useServerSessions || serverUnifiedThreads.length === 0) {
      return effectiveThreads;
    }
    const seen = new Set<string>();
    const combined: EnvironmentThreadShell[] = [];
    for (const thread of effectiveThreads) {
      const key = scopedThreadKey(thread.environmentId, thread.id);
      if (seen.has(key)) continue;
      seen.add(key);
      combined.push(thread);
    }
    for (const thread of serverUnifiedThreads) {
      const key = scopedThreadKey(thread.environmentId, thread.id);
      if (seen.has(key)) continue;
      seen.add(key);
      combined.push(thread);
    }
    return combined;
  }, [effectiveThreads, serverUnifiedThreads, useServerSessions]);
  const threadBotByKey = useBotvisThreadBotMap(threadsForBotMap, projectByKey);
  const {
    layout: threadListV2Layout,
    items: threadListV2Items,
    contentOnlyThreadKeys,
    olderSettledShelf,
  } = useThreadListV2({
    threads: statusFilteredThreads,
    pendingTasks: props.pendingTasks,
    environmentId: props.selectedEnvironmentId,
    projectRefs: v2ScopedProjectGroup === null ? null : v2ScopedProjectGroup.projectRefs,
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
  });
  // Called as `props.onSelectThread(...)`, the compiler would cache this handler on the whole
  // props object, which is new on every render of Home's parent.
  const { onSelectThread } = props;
  // A row listed for a message match opens the thread at that message, by
  // tap or by shortcut.
  const selectThread = (thread: EnvironmentThreadShell) => {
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
  };
  useThreadJumpShortcuts(threadListV2Items, selectThread);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the list's visible range after commit to enable swipe gestures on those rows
  useEffect(() => {
    if (swipeEnabled) activateVisibleRows(threadListV2Items);
  }, [activateVisibleRows, swipeEnabled, threadListV2Items]);

  const renderV2Item = ({ item }: { readonly item: ThreadListV2ListItem }) => {
    if (item.type === "v2-pending") {
      const pendingScopeKey = scopedProjectKey(
        item.pendingTask.environmentId,
        item.pendingTask.projectId,
      );
      return (
        <ThreadListV2PendingRow
          pane={sidebarSurface ? "sidebar" : "screen"}
          pendingTask={item.pendingTask}
          selected={
            activeNewTask?.pendingKey === item.pendingTask.key ||
            (item.pendingTask.kind === "pending" &&
              scopedThreadKey(item.pendingTask.environmentId, item.pendingTask.message.threadId) ===
                selectedThreadKey)
          }
          project={projectByKey.get(pendingScopeKey) ?? null}
          environmentLabel={
            Object.keys(props.savedConnectionsById).length > 1
              ? (props.savedConnectionsById[item.pendingTask.environmentId]?.environmentLabel ??
                null)
              : null
          }
          environmentMachine={machineByEnvironmentId.get(item.pendingTask.environmentId)}
          showPendingDivider={item.showPendingDivider}
          showTrailingDivider={item.showTrailingDivider}
          onSelectPendingTask={props.onSelectPendingTask}
          onDeletePendingTask={props.onDeletePendingTask}
          fullSwipeWidth={fullSwipeWidth}
          onSwipeableClose={handleSwipeableClose}
          onSwipeableWillOpen={handleSwipeableWillOpen}
          simultaneousSwipeGesture={homeScrollGesture}
          activationKey={item.key}
        />
      );
    }
    if (item.type === "v2-working-shelf") {
      return (
        <ThreadListV2WorkingShelfHeader
          count={item.count}
          disabled={item.disabled}
          expanded={item.expanded}
          onToggle={toggleWorkingShelf}
        />
      );
    }
    if (item.type === "v2-snoozed-shelf") {
      return (
        <ThreadListV2SnoozedShelfHeader
          count={item.count}
          disabled={item.disabled}
          expanded={item.expanded}
          onToggle={toggleSnoozedShelf}
        />
      );
    }
    if (item.type === "v2-settled-shelf") {
      return (
        <ThreadListV2SettledShelfHeader
          count={item.count}
          disabled={item.disabled}
          expanded={item.expanded}
          onToggle={toggleSettledShelf}
        />
      );
    }
    const thread = item.item.thread;
    return (
      <ThreadListV2Row
        pane={sidebarSurface ? "sidebar" : "screen"}
        selected={scopedThreadKey(thread.environmentId, thread.id) === selectedThreadKey}
        fullSwipeWidth={fullSwipeWidth}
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
        project={projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null}
        bot={threadBotByKey.get(scopedThreadKey(thread.environmentId, thread.id)) ?? null}
        providerInstance={resolveProviderInstance(thread)}
        providers={providersByEnvironmentId.get(thread.environmentId)}
        environmentLabel={
          Object.keys(props.savedConnectionsById).length > 1
            ? (props.savedConnectionsById[thread.environmentId]?.environmentLabel ?? null)
            : null
        }
        environmentMachine={machineByEnvironmentId.get(thread.environmentId)}
        searchMatch={
          // Only rows listed for their messages show one and open at it.
          contentOnlyThreadKeys.has(
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
          )
            ? threadSearchMatchByKey.get(
                threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
              )
            : undefined
        }
        searchQuery={threadSearch.query}
        onSelectThread={selectThread}
        onOpenThreadPullRequests={handleOpenThreadPullRequests}
        onDeleteThread={handleDeleteThread}
        onArchiveThread={props.onArchiveThread}
        onRenameThread={handleRenameThread}
        onRegenerateThreadTitle={handleRegenerateThreadTitle}
        titleRegenerationSupported={titleRegenerationEnvironmentIds.has(thread.environmentId)}
        settlementSupported={settlementEnvironmentIds.has(thread.environmentId)}
        onSettleThread={handleSettleThread}
        snoozeSupported={snoozeEnvironmentIds.has(thread.environmentId)}
        snoozePresets={snoozePresetsByEnvironmentId.get(thread.environmentId)}
        pinningSupported={pinningEnvironmentIds.has(thread.environmentId)}
        autoSettleOptOutSupported={autoSettleOptOutEnvironmentIds.has(thread.environmentId)}
        reorderSupported={
          item.item.pinned
            ? pinReorderEnvironmentIds.has(thread.environmentId)
            : !workingShelfEnabled && activeReorderEnvironmentIds.has(thread.environmentId)
        }
        canMoveUp={item.canMoveUp}
        canMoveDown={item.canMoveDown}
        onSnoozeThread={handleSnoozeThread}
        onUnsnoozeThread={handleUnsnoozeThread}
        onUnsettleThread={handleUnsettleThread}
        onPinThread={handlePinThread}
        onUnpinThread={handleUnpinThread}
        onSetThreadAutoSettle={handleSetThreadAutoSettle}
        onMoveThread={handleMoveThread}
        onSwipeableClose={handleSwipeableClose}
        onSwipeableWillOpen={handleSwipeableWillOpen}
        simultaneousSwipeGesture={homeScrollGesture}
        activationKey={item.key}
      />
    );
  };
  const v2KeyExtractor = (item: ThreadListV2ListItem) => item.key;

  // extraData changes invalidate every visible row; put the minute clock on items to limit updates.
  const v2ExtraData = {
    activeNewTask,
    projectByKey,
    threadBotByKey,
    projectTitleByProjectKey: v2ProjectTitleByProjectKey,
    listEnvironments,
    savedConnectionsById: props.savedConnectionsById,
    searchQuery: props.searchQuery,
    selectedThreadKey,
    threadSearchMatchByKey,
    workingShelfEnabled,
  };

  const hasAnyThreads =
    props.threads.some((thread) => thread.archivedAt === null) ||
    props.pendingTasks.length > 0 ||
    threadListV2Layout.settledCount > 0;
  // A hidden list gets no layout, so it never reports its rows as laid out.
  const hasRowsToLayOut = props.visible && hasAnyThreads && threadListV2Items.length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the native launch splash, which is outside React, until the rows are gone or this list unmounts; a layout effect runs before the splash hides in this commit
  useLayoutEffect(() => {
    return hasRowsToLayOut ? holdLaunchSplashForHomeRows() : undefined;
  }, [hasRowsToLayOut]);
  const selectedEnvironmentLabel =
    props.selectedEnvironmentId === null
      ? null
      : (props.savedConnectionsById[props.selectedEnvironmentId]?.environmentLabel ??
        "this environment");
  const emptyState = deriveHomeEmptyState(props.catalogState, props.projects.length, m);
  const scopedThreadsBeforeTimeRange = useMemo(() => {
    const projectRefKeys =
      v2ScopedProjectGroup === null
        ? null
        : new Set(
            v2ScopedProjectGroup.projectRefs.map((ref) =>
              scopedProjectKey(ref.environmentId, ref.projectId),
            ),
          );
    return effectiveThreads.filter((thread) => {
      if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
      if (
        props.selectedEnvironmentId !== null &&
        thread.environmentId !== props.selectedEnvironmentId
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
  }, [effectiveThreads, props.selectedEnvironmentId, v2ScopedProjectGroup]);
  const scopedTimeRangeResult = useMemo(
    () =>
      filterThreadsBySessionTimeRange(scopedThreadsBeforeTimeRange, timeRange, {
        now,
        bypass: hasSearchQuery,
      }),
    [scopedThreadsBeforeTimeRange, timeRange, now, hasSearchQuery],
  );
  const scopedThreadsForSummary = scopedTimeRangeResult.threads;
  const hiddenOlderSessionCount =
    useServerSessions && dynamicSessionQuery.hasLoaded
      ? dynamicSessionQuery.hiddenOlderCount
      : scopedTimeRangeResult.hiddenOlderCount;
  const localSessionStatusSummary = useMemo(
    () =>
      summarizeSessionStatusCounts(scopedThreadsForSummary, {
        now,
        settlementEnvironmentIds,
      }),
    [scopedThreadsForSummary, now, settlementEnvironmentIds],
  );
  const sessionStatusSummary =
    useServerSessions && dynamicSessionQuery.hasLoaded
      ? {
          activeCount: localSessionStatusSummary.activeCount,
          abnormalCount: Math.max(
            localSessionStatusSummary.abnormalCount,
            dynamicSessionQuery.counts.abnormalCount,
          ),
          unreadCount: optimisticUnreadCleared
            ? 0
            : dynamicSessionQuery.hasMore
              ? dynamicSessionQuery.counts.unreadCount
              : localSessionStatusSummary.unreadCount,
        }
      : localSessionStatusSummary;
  const pendingBatchTargets = useMemo(() => {
    const sourceThreads =
      useServerSessions && serverPendingThreads !== null
        ? applyLocalThreadVisits(serverPendingThreads, localVisitedAtByKey)
        : scopedThreadsForSummary;
    return collectPendingBatchTargets(sourceThreads, {
      now,
      settlementEnvironmentIds,
    });
  }, [
    useServerSessions,
    serverPendingThreads,
    localVisitedAtByKey,
    scopedThreadsForSummary,
    now,
    settlementEnvironmentIds,
  ]);
  const loadServerPendingTargets = async () => {
    if (!useServerSessions) return;
    setLoadingBatchPending(true);
    const fetched = await dynamicSessionQuery.fetchAllByStatus("abnormal").catch(() => null);
    if (fetched !== null) {
      setServerPendingThreads(fetched);
    }
    setLoadingBatchPending(false);
  };
  const handleOpenBatchPending = () => {
    void Haptics.selectionAsync().catch(() => {});
    setBatchPendingOpen(true);
    if (useServerSessions) {
      void loadServerPendingTargets();
    }
  };
  const handleMarkAllUnreadRead = async () => {
    if (markingAllRead) return;
    const loadedSource = useServerSessions ? serverUnifiedThreads : scopedThreadsForSummary;
    const loadedPlan = buildMarkUnreadThreadsReadPlan(loadedSource, {
      now,
      settlementEnvironmentIds,
    });

    if (!useServerSessions && loadedPlan.length === 0) return;
    if (useServerSessions && sessionStatusSummary.unreadCount === 0 && loadedPlan.length === 0) {
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setOptimisticUnreadCleared(true);
    const botReadsByEnvAndId = new Map<
      string,
      { readonly environmentId: EnvironmentId; readonly botId: string; readonly readAt: string }
    >();
    const collectBotRead = (
      environmentId: EnvironmentId,
      threadId: EnvironmentThreadShell["id"],
      visitedAt: string,
    ) => {
      const convId = extractBotConversationIdFromThread({ id: threadId });
      if (!convId) return;
      const botId = unifiedSync.botIdByConversationId.get(convId);
      if (!botId) return;
      const key = `${environmentId}:${botId}`;
      const existing = botReadsByEnvAndId.get(key);
      if (!existing || Date.parse(visitedAt) > Date.parse(existing.readAt)) {
        botReadsByEnvAndId.set(key, { environmentId, botId, readAt: visitedAt });
      }
    };

    for (const target of loadedPlan) {
      markMobileThreadVisited(target.environmentId, String(target.threadId), target.visitedAt);
      collectBotRead(target.environmentId, target.threadId, target.visitedAt);
    }
    for (const botRead of botReadsByEnvAndId.values()) {
      markBotvisMobileBotReadOptimistic(botRead.environmentId, botRead.botId, botRead.readAt);
    }

    setMarkingAllRead(true);
    const serverUnread = useServerSessions
      ? await dynamicSessionQuery.fetchAllByStatus("unread").catch(() => null)
      : null;
    const fullPlan =
      serverUnread !== null
        ? buildMarkUnreadThreadsReadPlan(
            filterUnifiedSessionThreads(serverUnread, {
              silentConversationIds: unifiedSync.silentConversationIds,
              disabledConversationIds: unifiedSync.disabledConversationIds,
            }),
            {
              now,
              settlementEnvironmentIds,
            },
          )
        : loadedPlan;
    for (const target of fullPlan) {
      markMobileThreadVisited(target.environmentId, String(target.threadId), target.visitedAt);
      collectBotRead(target.environmentId, target.threadId, target.visitedAt);
    }
    for (const botRead of botReadsByEnvAndId.values()) {
      markBotvisMobileBotReadOptimistic(botRead.environmentId, botRead.botId, botRead.readAt);
      void botvisMobileApi
        .markBotRead(botRead.environmentId, botRead.botId, { readAt: botRead.readAt })
        .catch(() => undefined);
    }
    await runWithConcurrency(fullPlan, 6, async (target) => {
      if (!readEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope)) return;
      await visitThreadCommand({
        environmentId: target.environmentId,
        input: {
          threadId: target.threadId,
          visitedAt: target.visitedAt,
        },
      });
    }).catch(() => undefined);
    if (useServerSessions) {
      dynamicSessionQuery.refresh();
    }
    setMarkingAllRead(false);
  };
  const handleExecuteBatchPendingAction = async (
    action: PendingBatchAction,
    targets: ReadonlyArray<PendingBatchTarget>,
  ): Promise<PendingBatchActionResult> => {
    let succeeded = 0;
    let skipped = 0;
    let failed = 0;
    const archivedEnvs = new Set<EnvironmentId>();

    await runWithConcurrency(targets, 4, async (target) => {
      const { thread } = target;
      if (!readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)) {
        failed += 1;
        return;
      }

      if (action === "approve" || action === "decline") {
        const result = await resolvePendingRequestsCommand({
          environmentId: thread.environmentId,
          input: {
            threadId: thread.id,
            approvalDecision: action === "approve" ? "accept" : "decline",
          },
        });
        if (result._tag === "Failure") {
          failed += 1;
        } else if (result.value.resolvedCount > 0) {
          succeeded += 1;
        } else {
          skipped += 1;
        }
        return;
      }

      if (action === "dismiss_input") {
        const result = await resolvePendingRequestsCommand({
          environmentId: thread.environmentId,
          input: {
            threadId: thread.id,
            dismissUserInputs: true,
          },
        });
        if (result._tag === "Failure") {
          failed += 1;
        } else if (result.value.resolvedCount > 0) {
          succeeded += 1;
        } else {
          skipped += 1;
        }
        return;
      }

      if (action === "mark_seen") {
        const visitedAt = resolveThreadMarkReadTimestamp(thread, { now });
        markMobileThreadVisited(thread.environmentId, String(thread.id), visitedAt);
        const result = await visitThreadCommand({
          environmentId: thread.environmentId,
          input: { threadId: thread.id, visitedAt },
        });
        if (result._tag === "Success") succeeded += 1;
        else failed += 1;
        return;
      }

      if (action === "settle") {
        const visitedAt = resolveThreadMarkReadTimestamp(thread, { now });
        markMobileThreadVisited(thread.environmentId, String(thread.id), visitedAt);
        const result = await settleThreadCommand({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        });
        if (result._tag === "Success") {
          void visitThreadCommand({
            environmentId: thread.environmentId,
            input: { threadId: thread.id, visitedAt },
          });
          succeeded += 1;
        } else {
          failed += 1;
        }
        return;
      }

      if (action === "archive") {
        const result = await archiveThreadCommand({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        });
        if (result._tag === "Success") {
          archivedEnvs.add(thread.environmentId);
          succeeded += 1;
        } else {
          failed += 1;
        }
        return;
      }

      if (action === "delete") {
        const result = await deleteThreadCommand({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        });
        if (result._tag === "Success") {
          clearComposerDraft(scopedThreadKey(thread.environmentId, thread.id));
          archivedEnvs.add(thread.environmentId);
          succeeded += 1;
        } else {
          failed += 1;
        }
      }
    });

    for (const envId of archivedEnvs) {
      refreshArchivedThreadsForEnvironment(envId);
    }

    if (useServerSessions) {
      dynamicSessionQuery.refresh();
      void loadServerPendingTargets();
    }

    return { succeeded, skipped, failed };
  };
  const projectFilterOptions = useMemo(() => {
    const scratchRootsByEnv = new Map<string, string | undefined>();
    for (const [envId, config] of serverConfigs.entries()) {
      scratchRootsByEnv.set(String(envId), config.scratchWorkspaceRoot);
    }
    const sortedScopes = pickableProjectGroups(
      sortHomeProjectScopes({
        scopes: projectScopes,
        threads: timeRangeFilteredAll.threads,
        pendingTasks: [],
        projectSortOrder: "updated_at",
      }),
    );
    return buildProjectFilterOptions({
      scopes: sortedScopes,
      threads: timeRangeFilteredAll.threads,
      scratchRootsByEnv,
      now,
    });
  }, [now, projectScopes, timeRangeFilteredAll.threads, serverConfigs]);

  if (!hasAnyThreads) {
    return (
      <View className={containerClassName}>
        <ScreenContent surface={sidebarSurface ? "drawer" : "screen"}>
          <View
            className={cn(
              "flex-1 items-center justify-center px-8",
              Platform.OS !== "android" && contentBackground,
            )}
            style={{
              paddingBottom:
                Platform.OS === "ios" ? iosBottomClearance : Math.max(insets.bottom, 24),
              paddingTop: emptyTopInset,
              paddingLeft: 32 + (contentSideInsets?.left ?? 0),
              paddingRight: 32 + (contentSideInsets?.right ?? 0),
            }}
          >
            <View className="w-full max-w-[430px]">
              <EmptyState
                title={emptyState.title}
                detail={emptyState.detail}
                actionLabel={emptyState.showsAddEnvironment ? gt("Add environment") : undefined}
                onAction={emptyState.showsAddEnvironment ? props.onAddConnection : undefined}
                action={
                  Platform.OS === "android" && emptyState.showsAddEnvironment ? (
                    <FloatingActionButton
                      label={gt("Add environment")}
                      icon="plus"
                      variant="extended"
                      tone="primary"
                      onPress={props.onAddConnection}
                    />
                  ) : undefined
                }
                variant="plain"
              />
              {emptyState.loading ? (
                <View className="mt-4 items-center">
                  <AppActivityIndicator colorClassName="accent-icon-muted" />
                </View>
              ) : null}
            </View>
          </View>
        </ScreenContent>
      </View>
    );
  }

  const listHeader = Platform.OS === "ios" ? undefined : <HomeTopContentSpacer />;
  const selectedProjectOption =
    projectFilterOptions.find((project) => project.key === props.selectedProjectKey) ?? null;
  const handleNewSession = () => {
    if (v2ScopedProjectGroup) {
      props.onNewThreadInProject(v2ScopedProjectGroup.representative);
      return;
    }
    props.onStartNewTask();
  };
  const showInlineProjectPill = !(Platform.OS === "ios" && workspace);
  const handleToggleStatusFilter = (target: Exclude<SessionStatusFilter, null>) => {
    void Haptics.selectionAsync().catch(() => {});
    setStatusFilter((current) => toggleSessionStatusFilter(current, target));
  };
  const statusFilterPills = (
    <View className="mt-2 flex-row flex-wrap items-center gap-1.5 px-3.5">
      <Menu
        title={t("Session time range", "会话显示范围")}
        actions={SESSION_TIME_RANGE_OPTIONS.map((option) => ({
          id: option.value,
          title: timeRangeMenuTitle(option.value, t),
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
          <SymbolView name="clock" size={11} tintColorClassName="accent-icon-muted" />
          <Text className="font-t3-medium text-2xs text-foreground-secondary">
            {timeRangeShortLabel(timeRange, t)}
          </Text>
          <SymbolView name="chevron.down" size={9} tintColorClassName="accent-icon-muted" />
        </Pressable>
      </Menu>

      {showInlineProjectPill && projectFilterOptions.length > 0 ? (
        <View className="flex-row items-center gap-1">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Filter threads by project")}
            hitSlop={6}
            onPress={() => {
              void Haptics.selectionAsync().catch(() => {});
              setProjectFilterSheetOpen(true);
            }}
            className={cn(
              "max-w-[168px] flex-row items-center gap-1 rounded-full border px-2 py-0.5 active:opacity-75",
              selectedProjectOption
                ? "border-primary/40 bg-primary/10"
                : "border-border-subtle bg-card",
            )}
          >
            {selectedProjectOption?.representative && !selectedProjectOption.isScratch ? (
              <ProjectFavicon
                environmentId={selectedProjectOption.representative.environmentId}
                faviconPath={selectedProjectOption.representative.faviconPath}
                projectIcon={selectedProjectOption.representative.projectIcon}
                size={12}
                projectTitle={selectedProjectOption.label}
                workspaceRoot={selectedProjectOption.representative.workspaceRoot}
              />
            ) : (
              <SymbolView
                name="folder"
                size={11}
                tintColorClassName={selectedProjectOption ? "accent-primary" : "accent-icon-muted"}
              />
            )}
            <Text
              numberOfLines={1}
              className={cn(
                "shrink font-t3-medium text-2xs",
                selectedProjectOption ? "text-primary" : "text-foreground-secondary",
              )}
            >
              {selectedProjectOption?.label ?? gt("All projects")}
            </Text>
            <SymbolView
              name="chevron.down"
              size={9}
              tintColorClassName={selectedProjectOption ? "accent-primary" : "accent-icon-muted"}
            />
          </Pressable>
          {selectedProjectOption ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Reset thread filters")}
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                props.onProjectChange(null);
              }}
              className="size-5 items-center justify-center rounded-full bg-subtle active:opacity-70"
            >
              <SymbolView name="xmark" size={9} tintColorClassName="accent-icon-muted" />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {sessionStatusSummary.abnormalCount > 0 || statusFilter === "abnormal" ? (
        <StatusPill
          size="compact"
          dotClassName="bg-adaptive-amber-700-400"
          label={t(
            `Alert ${sessionStatusSummary.abnormalCount}`,
            `待处理 ${sessionStatusSummary.abnormalCount}`,
          )}
          pillClassName="bg-adaptive-amber-500-a12-a16"
          textClassName="text-adaptive-amber-700-300"
          selected={statusFilter === "abnormal"}
          selectedClassName="border border-adaptive-amber-700-400"
          accessibilityHint={t("Filter sessions needing attention", "切换仅看待处理会话")}
          onPress={() => handleToggleStatusFilter("abnormal")}
        />
      ) : null}
      {sessionStatusSummary.activeCount > 0 || statusFilter === "running" ? (
        <StatusPill
          size="compact"
          dotClassName="bg-adaptive-sky-600-400"
          label={t(
            `Running ${sessionStatusSummary.activeCount}`,
            `运行中 ${sessionStatusSummary.activeCount}`,
          )}
          pillClassName="bg-adaptive-sky-500-a12-a16"
          textClassName="text-adaptive-sky-700-300"
          selected={statusFilter === "running"}
          selectedClassName="border border-adaptive-sky-600-400"
          accessibilityHint={t("Filter running sessions", "切换仅看运行中会话")}
          onPress={() => handleToggleStatusFilter("running")}
        />
      ) : null}
      {sessionStatusSummary.unreadCount > 0 || statusFilter === "unread" ? (
        <StatusPill
          size="compact"
          dotClassName="bg-adaptive-emerald-600-400"
          label={t(
            `Unread ${sessionStatusSummary.unreadCount}`,
            `未读 ${sessionStatusSummary.unreadCount}`,
          )}
          pillClassName="bg-adaptive-emerald-500-a12-a16"
          textClassName="text-adaptive-emerald-700-300"
          selected={statusFilter === "unread"}
          selectedClassName="border border-adaptive-emerald-600-400"
          accessibilityHint={t("Filter unread sessions", "切换仅看未读会话")}
          onPress={() => handleToggleStatusFilter("unread")}
        />
      ) : null}

      {sessionStatusSummary.unreadCount > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(
            `Mark ${sessionStatusSummary.unreadCount} unread sessions as read`,
            `一键已读（${sessionStatusSummary.unreadCount} 条未读）`,
          )}
          accessibilityState={{ disabled: markingAllRead, busy: markingAllRead }}
          disabled={markingAllRead}
          hitSlop={6}
          onPress={() => void handleMarkAllUnreadRead()}
          className={cn(
            "flex-row items-center gap-1 rounded-full border border-emerald-500/35 bg-adaptive-emerald-500-a12-a16 px-2.5 py-0.5 active:opacity-75",
            markingAllRead && "opacity-60",
          )}
        >
          <SymbolView name="checkmark.circle" size={11} tintColorClassName="accent-icon" />
          <Text className="font-t3-semibold text-2xs text-adaptive-emerald-700-300">
            {t("Mark all read", "一键已读")}
          </Text>
        </Pressable>
      ) : null}

      {sessionStatusSummary.abnormalCount > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(
            `Batch handle ${sessionStatusSummary.abnormalCount} pending sessions`,
            `批量处理 ${sessionStatusSummary.abnormalCount} 条待处理会话`,
          )}
          hitSlop={6}
          onPress={handleOpenBatchPending}
          className="flex-row items-center gap-1 rounded-full border border-amber-500/35 bg-adaptive-amber-500-a12-a16 px-2.5 py-0.5 active:opacity-75"
        >
          <SymbolView name="slider.horizontal.3" size={11} tintColorClassName="accent-icon" />
          <Text className="font-t3-semibold text-2xs text-adaptive-amber-700-300">
            {t("Batch handle", "批量处理")}
          </Text>
        </Pressable>
      ) : null}

      {useServerSessions && dynamicSessionQuery.loading ? (
        <AppActivityIndicator colorClassName="accent-icon-muted" />
      ) : null}
    </View>
  );
  // Fixed filter & status toolbar pinned below the top header; only the session list below scrolls.
  const fixedFilterHeader = hasFixedFilterBar ? (
    <View
      className={cn("border-b border-border-subtle", contentBackground)}
      style={{
        zIndex: 1,
        paddingTop: barOverlap + 10,
        paddingLeft: contentSideInsets?.left ?? 0,
        paddingRight: contentSideInsets?.right ?? 0,
      }}
    >
      {Platform.OS === "ios" && workspace ? (
        <View className="gap-1.5 pb-1">
          {statusFilterPills}
          <View className="flex-row items-center gap-2">
            <View className="min-w-0 flex-1">
              <ThreadListFilters
                gutter={0}
                environments={props.environments}
                projects={projectFilterOptions}
                selectedEnvironmentId={props.selectedEnvironmentId}
                selectedProjectKey={props.selectedProjectKey}
                onEnvironmentChange={props.onEnvironmentChange}
                onProjectChange={props.onProjectChange}
                onNewThreadInProject={props.onNewThreadInProject}
              />
            </View>
            {props.catalogState.hasConnections ? (
              <View className="shrink-0 pr-3.5">
                <ActionPillButton
                  tone="primary"
                  size="sm"
                  icon="plus"
                  label={gt("New session", { $context: "button to start a new session" })}
                  onPress={handleNewSession}
                />
              </View>
            ) : null}
          </View>
        </View>
      ) : (
        <View className="pb-2.5">
          <View className="flex-row flex-wrap items-center justify-between gap-1.5 px-3.5">
            <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-2">
              <Text textRole="headline" className="font-t3-bold text-foreground" numberOfLines={1}>
                {selectedProjectOption?.label ?? t("All Sessions", "全部会话")}
              </Text>
              <Text textRole="caption" className="text-foreground-tertiary">
                {useServerSessions && dynamicSessionQuery.hasLoaded
                  ? dynamicSessionQuery.totalCount
                  : scopedThreadsForSummary.length}
              </Text>
            </View>
            {props.catalogState.hasConnections ? (
              <ActionPillButton
                tone="primary"
                size="sm"
                icon="plus"
                label={gt("New session", { $context: "button to start a new session" })}
                onPress={handleNewSession}
              />
            ) : null}
          </View>
          {statusFilterPills}
        </View>
      )}
    </View>
  ) : null;

  const v2ListEmpty =
    useServerSessions && dynamicSessionQuery.loading && !dynamicSessionQuery.hasLoaded ? (
      <View className="items-center gap-2 py-12">
        <AppActivityIndicator colorClassName="accent-icon-muted" />
        <Text textRole="caption" className="text-foreground-muted">
          {t("Loading sessions…", "正在加载会话…")}
        </Text>
      </View>
    ) : hasSearchQuery && threadSearch.isPending ? (
      <EmptyState
        title={gt("Searching thread messages…")}
        detail={gt('Looking for "{query}" in messages.', { query: props.searchQuery })}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : hasSearchQuery && threadSearch.failed ? (
      <EmptyState
        title={gt("Search failed")}
        detail={gt('Couldn\'t search messages for "{query}". Change the search to try again.', {
          query: props.searchQuery,
        })}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : hasSearchQuery ? (
      <EmptyState
        title={gt("No results")}
        detail={gt('No threads matching "{query}".', { query: props.searchQuery })}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : statusFilter !== null ? (
      <EmptyState
        title={
          statusFilter === "abnormal"
            ? t("No sessions needing attention", "暂无待处理会话")
            : statusFilter === "running"
              ? t("No running sessions", "暂无运行中会话")
              : t("No unread sessions", "暂无未读会话")
        }
        detail={t(
          "Tap the filter pill again to view all sessions.",
          "再次点击筛选标签即可查看全部会话。",
        )}
        actionLabel={t("Show all sessions", "查看全部会话")}
        onAction={() => setStatusFilter(null)}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : hiddenOlderSessionCount > 0 ? (
      <EmptyState
        title={t(
          `No sessions in ${timeRangeMenuTitle(timeRange, t).toLowerCase()}`,
          `${timeRangeMenuTitle(timeRange, t)}暂无会话`,
        )}
        detail={t(
          `${hiddenOlderSessionCount} older sessions are hidden by the time filter.`,
          `已隐藏 ${hiddenOlderSessionCount} 条更早的历史会话。`,
        )}
        actionLabel={t("Show all time", "查看全部时间")}
        onAction={() => {
          void Haptics.selectionAsync().catch(() => {});
          setTimeRange("all");
        }}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : v2ScopedProjectGroup !== null ? (
      <EmptyState
        title={gt("No threads in {name}", { name: v2ScopedProjectGroup.title })}
        detail={gt("Choose another project or create a new task.")}
        actionLabel={t("New session in {name}", "在 {name} 中新建会话").replace(
          "{name}",
          v2ScopedProjectGroup.title,
        )}
        onAction={() => props.onNewThreadInProject(v2ScopedProjectGroup.representative)}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : selectedEnvironmentLabel ? (
      <EmptyState
        title={gt("No threads in {name}", { name: selectedEnvironmentLabel })}
        detail={gt("Choose another environment or create a new task.")}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : (
      <EmptyState
        title={gt("No threads yet")}
        detail={gt("Create a task to start a new coding session.")}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    );

  const batchPendingSheet = (
    <>
      <BatchPendingSessionsSheet
        visible={batchPendingOpen}
        loading={loadingBatchPending}
        targets={pendingBatchTargets}
        projectByKey={projectByKey}
        threadBotByKey={threadBotByKey}
        onClose={() => {
          setBatchPendingOpen(false);
          setServerPendingThreads(null);
        }}
        onOpenThread={selectThread}
        onExecuteBatchAction={handleExecuteBatchPendingAction}
      />
      {showInlineProjectPill ? (
        <ProjectFilterSheet
          visible={projectFilterSheetOpen}
          projects={projectFilterOptions}
          selectedProjectKey={props.selectedProjectKey}
          onSelect={props.onProjectChange}
          onNewThreadInProject={props.onNewThreadInProject}
          onClose={() => setProjectFilterSheetOpen(false)}
        />
      ) : null}
    </>
  );

  const showServerLoadMore = useServerSessions && dynamicSessionQuery.hasMore;
  const listFooter =
    showServerLoadMore ||
    (settledShelfExpanded && threadListV2Layout.hiddenSettledCount > 0) ||
    (!hasSearchQuery && hiddenOlderSessionCount > 0) ? (
      <View>
        {showServerLoadMore ? (
          <View className="items-center px-4 pt-3 pb-1">
            <Pressable
              accessibilityRole="button"
              disabled={dynamicSessionQuery.loadingMore}
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                dynamicSessionQuery.loadMore();
              }}
              className={cn(
                "flex-row items-center gap-1.5 rounded-full border border-border bg-subtle px-3.5 py-1.5 active:opacity-75",
                dynamicSessionQuery.loadingMore && "opacity-60",
              )}
            >
              {dynamicSessionQuery.loadingMore ? (
                <AppActivityIndicator colorClassName="accent-icon-muted" />
              ) : null}
              <Text textRole="caption" className="font-t3-medium text-foreground">
                {dynamicSessionQuery.loadingMore
                  ? t("Loading more…", "加载更多中…")
                  : t(
                      `Load more (${dynamicSessionQuery.threads.length}/${dynamicSessionQuery.totalCount})`,
                      `加载更多（${dynamicSessionQuery.threads.length}/${dynamicSessionQuery.totalCount}）`,
                    )}
              </Text>
            </Pressable>
          </View>
        ) : null}
        {settledShelfExpanded && threadListV2Layout.hiddenSettledCount > 0 ? (
          <ThreadListV2ShowMoreRow
            hiddenCount={threadListV2Layout.hiddenSettledCount}
            {...(olderSettledShelf.loading
              ? { state: "loading" as const }
              : olderSettledShelf.failed
                ? { state: "failed" as const }
                : {})}
            onPress={() => {
              olderSettledShelf.retry();
              showMoreSettled();
            }}
          />
        ) : null}
        {!hasSearchQuery && hiddenOlderSessionCount > 0 ? (
          <View className="items-center px-4 pt-3 pb-2">
            <Pressable
              accessibilityRole="button"
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                setTimeRange("all");
              }}
              className="flex-row items-center gap-1.5 rounded-full border border-border-subtle bg-card px-3 py-1.5 active:opacity-75"
            >
              <SymbolView name="clock" size={11} tintColorClassName="accent-icon-muted" />
              <Text textRole="micro" className="text-foreground-muted">
                {t(
                  `${hiddenOlderSessionCount} older sessions hidden · Show all`,
                  `已隐藏 ${hiddenOlderSessionCount} 条较早会话 · 查看全部`,
                )}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    ) : null;

  if (Platform.OS === "android" && threadListV2Items.length === 0) {
    return (
      <ScreenContent surface="screen">
        {fixedFilterHeader}
        <View
          className="flex-1 items-center justify-center px-4"
          style={{ paddingBottom: insets.bottom }}
        >
          {v2ListEmpty}
        </View>
        {batchPendingSheet}
      </ScreenContent>
    );
  }

  return (
    <View className={containerClassName}>
      <ScreenContent surface="screen">
        <View className={cn("flex-1", Platform.OS !== "android" && contentBackground)}>
          {fixedFilterHeader}
          <SwipeableScrollGateProvider enabled={swipeEnabled} activation={swipeRowActivation}>
            <GestureDetector gesture={homeScrollGesture}>
              <AnimatedLegendList
                itemLayoutAnimation={THREAD_LIST_ROW_LAYOUT}
                ref={listRef}
                onLoad={() => {
                  settleLaunchSplashHomeRows();
                  activateVisibleRows(threadListV2Items);
                }}
                onTouchStart={(event) => trackListTouches(event, true)}
                onTouchEnd={(event) => trackListTouches(event, false)}
                onTouchCancel={(event) => trackListTouches(event, false)}
                renderScrollComponent={Platform.OS === "ios" ? renderHomeScrollView : undefined}
                data={threadListV2Items}
                renderItem={renderV2Item}
                keyExtractor={v2KeyExtractor}
                getItemType={(item) => item.type}
                itemsAreEqual={threadListV2ListItemsAreEqual}
                estimatedItemSize={ESTIMATED_THREAD_LIST_V2_ROW_HEIGHT}
                drawDistance={THREAD_LIST_V2_DRAW_DISTANCE}
                recycleItems
                extraData={v2ExtraData}
                ListHeaderComponent={listHeader}
                ListFooterComponent={listFooter}
                ListEmptyComponent={v2ListEmpty}
                onEndReached={() => {
                  if (
                    useServerSessions &&
                    dynamicSessionQuery.hasMore &&
                    !dynamicSessionQuery.loadingMore
                  ) {
                    dynamicSessionQuery.loadMore();
                  }
                }}
                onEndReachedThreshold={0.4}
                style={{ flex: 1 }}
                automaticallyAdjustsScrollIndicatorInsets={Platform.OS === "ios"}
                contentInsetAdjustmentBehavior="never"
                contentInset={
                  Platform.OS === "ios" && listContentTopInset > 0
                    ? { top: listContentTopInset }
                    : undefined
                }
                initialScrollOffset={
                  initialScrollOffset > 0 ? initialScrollOffset - listContentTopInset : undefined
                }
                showsVerticalScrollIndicator={false}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                {...scrollGateHandlers}
                scrollEventThrottle={16}
                contentContainerStyle={{
                  paddingLeft:
                    (contentSideInsets?.left ?? 0) + (sidebarSurface ? 8 : 0) + androidListGutter,
                  paddingRight:
                    (contentSideInsets?.right ?? 0) + (sidebarSurface ? 8 : 0) + androidListGutter,
                  paddingBottom:
                    Platform.OS === "ios"
                      ? iosBottomClearance
                      : (workspace?.bottomClearance ??
                        Math.max(insets.bottom, 16) +
                          (Platform.OS === "android" ? fabClearance : 88)),
                }}
              />
            </GestureDetector>
          </SwipeableScrollGateProvider>
        </View>
        {batchPendingSheet}
      </ScreenContent>
    </View>
  );
}
