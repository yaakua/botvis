import { Menu } from "../../components/ui/Menu";
import {
  findAppBarMenuItem,
  menuActionsFromAppBarItems,
} from "../../components/ui/menuActionItems";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { takePhoneResumeRequest } from "../layout/workspace/workspace-selection-store";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { BotsTabScreen } from "./BotsTabScreen";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { BotvisMobileBotAvatar, StoreSourceLabel } from "./BotvisMobileBotAvatar";
import { isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import {
  StackActions,
  useFocusEffect,
  useIsFocused,
  useNavigation,
} from "@react-navigation/native";
import {
  ALL_SESSIONS_PAGE_SIZE_OPTIONS,
  applyStickyReadRetention,
  buildRecentSessionCenterSections,
  buildSessionCenterMarkReadPlan,
  buildSessionCenterOpenItemReadPlan,
  capSessionCenterBucketItems,
  compressBreadcrumbPath,
  computeSessionCenterCounts,
  filterSessionCenterEntitiesForEnvironment,
  filterSessionCenterItems,
  formatSessionCenterCountsSummary,
  groupActiveTasksWithParents,
  groupSessionCenterByProject,
  isSessionCenterNodeExpanded,
  queryAllSessionsPage,
  resolveSessionCenterProjectDefaultExpanded,
  resolveSessionCenterProjectExpandKey,
  resolveSessionCenterStatusBreakdownDisplay,
  resolveSessionCenterStatusFilterUpdate,
  resolveSessionCenterTabBadgeDisplay,
  SESSION_CENTER_RECENT_READ_MAX_LIMIT,
  SESSION_CENTER_RECENT_READ_PREVIEW_LIMIT,
  sessionCenterLabels,
  toggleSessionCenterNodeExpansion,
  type AllSessionsArchiveMode,
  type AllSessionsOwnerFilter,
  type AllSessionsProjectScope,
  type AllSessionsSortBy,
  type AllSessionsStatusFilter,
  type AllSessionsTimeRange,
  type SessionCenterGroupingMode,
  type SessionCenterItem,
  type SessionCenterMarkReadPlan,
  type SessionCenterStatusFilter,
  type SessionCenterStickyLabel,
  type SessionCenterTabBadgeTone,
} from "@t3tools/client-runtime/state/session-center";
import * as Haptics from "expo-haptics";
import {
  type ComponentType,
  createContext,
  use,
  useEffect,
  useEffectEvent,
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Animated,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  type TextInputInstance,
  View,
} from "react-native";
import { GestureDetector, usePanGesture, type PanGesture } from "react-native-gesture-handler";
import Reanimated, {
  Easing,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { BotvisLogoMark } from "../../components/BotvisLogoMark";
import { BreathingStatusDot, useBreathingStatusMotion } from "../../components/BreathingStatusDot";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import type { AppBarMenu, AppBarPillAction } from "../../components/ui/AppBar.types";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SearchField } from "../../components/ui/SearchField";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useHardwareBack } from "../../lib/backHandler";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { MessageId, ThreadId, type EnvironmentId } from "@t3tools/contracts";

import { useThreadListActions } from "../home/useThreadListActions";
import {
  useWorkspaceTabScrollToTop,
  useWorkspaceTabs,
} from "../layout/workspace/WorkspaceTabsContext";
import { openSettings } from "../settings/settings-navigation";
import { BotsHeaderControls } from "./BotsHeaderControls";
import { DemoFirstUseHero } from "./DemoFirstUseHero";
import { enableBotvisDemoMode } from "./demoWorkspace";
import {
  clipSearchMatchSnippet,
  hasNewerReplyThanBookmark,
  normalizeReplyExcerptText,
  type SavedReplyBookmark,
} from "@t3tools/client-runtime/state/read-later";
import {
  BADGE_DRAG_CLEAR_THRESHOLD,
  BADGE_DRAG_HYSTERESIS_THRESHOLD,
  PHONE_DRAWER_SWR_REFRESH_DELAY_MS,
  PHONE_DRAWER_SWR_STALE_MS,
  SWIPE_UP_SEARCH_THRESHOLD,
  canDragClearPhoneRecentBadge,
  computeBadgeDragOffset,
  shouldClearUnreadOnBadgeRelease,
  shouldCommitSwipeUpSearch,
  shouldTriggerDrawerSwrRefresh,
} from "./phoneSessionDrawer.logic";
import { PendingInboxTriageSheet } from "./PendingInboxTriageSheet";
import { countTotalPendingTriageForBots } from "./pendingInboxTriage.logic";
import { SchedulesTabScreen } from "./SchedulesTabScreen";
import {
  resolveResumeChat,
  MOBILE_SESSION_CENTER_GROUPS,
  normalizeMobileSessionCenterGroupingMode,
  shouldShowSessionCenterHeaderMarkRead,
  type MobileSessionCenterGroupingMode,
} from "./sessionCenter.logic";
import { SessionCenterSwipePager, type SessionCenterSwipeTabItem } from "./SessionCenterSwipePager";
import { PhoneSidebarSlidingIndicator, PhoneSidebarTabDeck } from "./PhoneSidebarTabDeck";
import { PHONE_SIDEBAR_TABS, resolvePhoneSidebarActiveTab } from "./phoneSidebarTabs.logic";
import { botvisMobileApi } from "./api";
import { useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import { useThreadSearch } from "../../state/queries";
import { requestThreadMessageJump } from "../threads/threadMessageJump";
import { showMobileActionToast } from "./MobileActionToast";
import {
  mobileReadLaterStore,
  prefetchMobileThreadReplyPreview,
  useMobileReadLaterSnapshot,
} from "./readLaterStore";
import { SessionQuickSwitchSheet, type QuickSwitchSheetCategory } from "./SessionQuickSwitchSheet";
import { useMobileSessionQuickSwitch } from "./useMobileSessionQuickSwitch";
import {
  clearMobileThreadVisited,
  openQuickSettingsDrawer,
  markBotvisMobileBotReadOptimistic,
  markBotvisMobileBotUnreadOptimistic,
  markMobileScheduleRunRead,
  markMobileThreadVisited,
  useOpenBotConversation,
} from "./state";
import {
  getPersistedMobileSessionCenterState,
  markMobileInboxTasksReadOptimistic,
  setPersistedMobileSessionCenterScrollOffset,
  setPersistedMobileSessionCenterState,
  subscribeMobileSessionCenterState,
  useMobileSessionCenter,
  type MobileSessionCenterFilterState,
  type MobileSessionCenterProjectEntry,
} from "./useMobileSessionCenter";

export type SessionCenterRouteParams = {
  readonly initialStatusFilter?: SessionCenterStatusFilter | undefined;
  readonly initialGroupingMode?: SessionCenterGroupingMode | undefined;
  readonly initialHistoryMode?: boolean | undefined;
};

const SESSION_CENTER_TAB_BADGE_COLORS: Readonly<Record<SessionCenterTabBadgeTone, string>> = {
  attention: "#f59e0b",
  running: "#0ea5e9",
  unread: "#10b981",
  waiting: "#64748b",
};

const EMPTY_SEARCH_ENV_IDS: ReadonlyArray<EnvironmentId> = [];
const EMPTY_RETAINED_LABELS: ReadonlyMap<string, SessionCenterStickyLabel> = new Map();

const MIN_TOUCH = Platform.OS === "android" ? 48 : 44;

function formatClock(iso: string | null | undefined, locale: "zh" | "en"): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function formatCompactRelativeTime(iso: string | null | undefined, locale: "zh" | "en"): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return locale === "zh" ? "刚刚" : "now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return locale === "zh" ? `${diffMin}分钟前` : `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return locale === "zh" ? `${diffHour}小时前` : `${diffHour}h`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return locale === "zh" ? `${diffDay}天前` : `${diffDay}d`;
  const date = new Date(ms);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

const SessionCenterMotionActiveContext = createContext(true);

function StatusPill({
  item,
  t,
}: {
  readonly item: SessionCenterItem;
  readonly t: (en: string, zh: string) => string;
}) {
  const motionActive = use(SessionCenterMotionActiveContext);
  const isRunning =
    item.stickySettledLabel !== "completed" &&
    item.stickySettledLabel !== "read" &&
    item.status === "running";
  const { animated, pillOpacity } = useBreathingStatusMotion(motionActive && isRunning);

  if (item.stickySettledLabel === "completed") {
    return (
      <View className="rounded-md bg-subtle px-2 py-0.5">
        <Text textRole="micro" className="text-foreground-muted">
          {t("Done", "已完成")}
        </Text>
      </View>
    );
  }
  if (item.stickySettledLabel === "read") {
    return (
      <View className="rounded-md bg-subtle px-2 py-0.5">
        <Text textRole="micro" className="text-foreground-muted">
          {t("Read", "已读")}
        </Text>
      </View>
    );
  }
  if (item.status === "attention") {
    return (
      <View className="flex-row items-center gap-1 rounded-md bg-adaptive-amber-500-a12-a16 px-2 py-0.5">
        <View className="size-1.5 rounded-full bg-adaptive-amber-700-400" />
        <Text textRole="micro" className="font-t3-medium text-adaptive-amber-700-300">
          {item.pendingActionCount > 1
            ? t(`${item.pendingActionCount} actions`, `${item.pendingActionCount} 项确认`)
            : t("Needs action", "待处理")}
        </Text>
      </View>
    );
  }
  if (item.status === "running") {
    return (
      <Animated.View style={animated ? { opacity: pillOpacity } : undefined}>
        <View className="flex-row items-center gap-1 rounded-md bg-adaptive-sky-500-a12-a16 px-2 py-0.5">
          <BreathingStatusDot
            size={6}
            dotClassName="bg-adaptive-sky-600-400"
            enabled={motionActive}
          />
          <Text textRole="micro" className="font-t3-medium text-adaptive-sky-700-300">
            {t("Running", "处理中")}
          </Text>
        </View>
      </Animated.View>
    );
  }
  if (item.status === "unread") {
    return (
      <View className="flex-row items-center gap-1 rounded-md bg-adaptive-emerald-500-a12-a16 px-2 py-0.5">
        <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
        <Text textRole="micro" className="font-t3-medium text-adaptive-emerald-700-300">
          {t("Unread", "未读")}
        </Text>
      </View>
    );
  }
  if (item.status === "waiting") {
    return (
      <View className="rounded-md bg-subtle px-2 py-0.5">
        <Text textRole="micro" className="text-foreground-muted">
          {t("Queued", "排队中")}
        </Text>
      </View>
    );
  }
  return null;
}

function SessionProjectIcon({
  project,
  size,
}: {
  readonly project: MobileSessionCenterProjectEntry;
  readonly size: number;
}) {
  const raw = project.rawProject;
  if (!raw) return <SymbolView name="folder" size={size} tintColorClassName="accent-icon" />;
  return (
    <ProjectFavicon
      environmentId={raw.environmentId}
      projectTitle={raw.title}
      workspaceRoot={raw.workspaceRoot}
      faviconPath={raw.faviconPath}
      projectIcon={raw.projectIcon}
      size={size}
    />
  );
}

function BucketFooterActions({
  canExpandMoreInPlace,
  hiddenCount,
  showViewAll,
  viewAllLabel,
  onExpandMore,
  onViewAll,
  t,
}: {
  readonly canExpandMoreInPlace: boolean;
  readonly hiddenCount: number;
  readonly showViewAll: boolean;
  readonly viewAllLabel: string;
  readonly onExpandMore: () => void;
  readonly onViewAll: () => void;
  readonly t: (en: string, zh: string) => string;
}) {
  if (!canExpandMoreInPlace && !showViewAll) return null;
  return (
    <View className="flex-row items-center justify-between gap-2 px-1 pt-0.5">
      {canExpandMoreInPlace ? (
        <Pressable
          accessibilityRole="button"
          onPress={onExpandMore}
          style={{ minHeight: 36 }}
          className="flex-row items-center justify-center rounded-lg px-2 active:bg-subtle"
        >
          <Text textRole="caption" className="font-t3-medium text-foreground-muted">
            {showViewAll
              ? t("Show more", "展开更多")
              : t(`Show more (${hiddenCount} left)`, `展开更多（还有 ${hiddenCount} 条）`)}
          </Text>
        </Pressable>
      ) : (
        <View />
      )}
      {showViewAll ? (
        <Pressable
          accessibilityRole="button"
          onPress={onViewAll}
          style={{ minHeight: 36 }}
          className="flex-row items-center justify-center gap-0.5 rounded-lg px-2 active:bg-subtle"
        >
          <Text textRole="caption" className="font-t3-medium text-foreground-muted">
            {viewAllLabel}
          </Text>
          <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-muted" />
        </Pressable>
      ) : null}
    </View>
  );
}

export const CurrentDrawerThread = createContext<{
  readonly environmentId: string | null;
  readonly threadId: string | null;
} | null>(null);
const SavedThreadKeysContext = createContext<ReadonlySet<string>>(new Set());
const SessionRow = memo(function SessionRow({
  item,
  identityFor,
  locale,
  t,
  compact = false,
  onPress,
  onLongPress,
}: {
  readonly item: SessionCenterItem;
  readonly identityFor: ReturnType<typeof useMobileSessionCenter>["identityFor"];
  readonly locale: "zh" | "en";
  readonly t: (en: string, zh: string) => string;
  readonly compact?: boolean | undefined;
  readonly onPress: (item: SessionCenterItem) => void;
  readonly onLongPress?: ((item: SessionCenterItem) => void) | undefined;
}) {
  const current = use(CurrentDrawerThread);
  const savedThreadKeys = use(SavedThreadKeysContext);
  const isSaved = Boolean(
    item.environmentId &&
    item.threadId &&
    savedThreadKeys.has(`${item.environmentId}:${item.threadId}`),
  );
  const selected =
    !!current?.threadId &&
    current.threadId === item.threadId &&
    current.environmentId === item.environmentId;
  const identity = identityFor(item);
  const metaParts: string[] = selected ? [t("Current", "当前")] : [];
  if (item.sourceKind === "task") metaParts.push(t("Task", "任务"));
  else if (item.sourceKind === "schedule") {
    const clock = formatClock(item.startedAt, locale);
    metaParts.push(clock ? t(`Schedule ${clock}`, `定时 ${clock}`) : t("Schedule", "定时"));
  }
  if (!compact) {
    if (item.isCrossProject) metaParts.push(t("Cross-project", "跨项目"));
    else if (item.projectName) metaParts.push(item.projectName);
  }
  if (item.botName) metaParts.push(item.botName);
  else if (item.sourceKind === "chat" && item.projectName) metaParts.push(t("Direct", "直接创建"));
  if (!item.hasChatSession && item.sourceKind !== "chat") {
    metaParts.push(t("Run record", "执行记录"));
  }
  const hasStatusPill =
    item.stickySettledLabel === "completed" ||
    item.stickySettledLabel === "read" ||
    item.status === "attention" ||
    item.status === "running" ||
    item.status === "unread" ||
    item.status === "waiting";
  const timeLabel = !hasStatusPill ? formatCompactRelativeTime(item.lastActivityAt, locale) : "";
  const showCompactProjectIcon = Boolean(compact && identity?.project);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={() => onPress(item)}
      onLongPress={
        onLongPress
          ? () => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              onLongPress(item);
            }
          : undefined
      }
      delayLongPress={320}
      style={{ minHeight: MIN_TOUCH }}
      className={cn(
        "flex-row items-center gap-2 rounded-lg px-2 active:bg-subtle",
        !compact && "bg-card py-1.5",
        selected && "bg-subtle",
      )}
    >
      {compact ? (
        <View className="size-6 shrink-0 items-center justify-center rounded-md bg-subtle/80">
          {showCompactProjectIcon && identity?.project ? (
            <SessionProjectIcon project={identity.project} size={18} />
          ) : identity?.bot ? (
            <BotvisMobileBotAvatar
              botId={identity.bot.id}
              avatar={identity.bot.avatar}
              size={18}
              storeApp={isStoreInstalledAiApp(identity.bot)}
            />
          ) : (
            <SymbolView
              name={
                item.sourceKind === "schedule"
                  ? "calendar.badge.clock"
                  : item.projectName && !item.botId
                    ? "folder"
                    : "bubble.left.and.bubble.right"
              }
              size={13}
              tintColorClassName="accent-icon-muted"
            />
          )}
        </View>
      ) : (
        <View className="relative size-8 shrink-0 items-center justify-center rounded-lg bg-subtle">
          {identity?.bot ? (
            <BotvisMobileBotAvatar
              botId={identity.bot.id}
              avatar={identity.bot.avatar}
              size={26}
              storeApp={isStoreInstalledAiApp(identity.bot)}
            />
          ) : identity?.project ? (
            <SessionProjectIcon project={identity.project} size={22} />
          ) : (
            <SymbolView
              name={
                item.sourceKind === "schedule"
                  ? "calendar.badge.clock"
                  : item.projectName && !item.botId
                    ? "folder"
                    : "bubble.left.and.bubble.right"
              }
              size={15}
              tintColorClassName="accent-icon"
            />
          )}
          {identity?.bot && identity.project ? (
            <View className="absolute -right-1 -bottom-1 items-center justify-center rounded-md border border-card bg-screen p-[1px]">
              <SessionProjectIcon project={identity.project} size={13} />
            </View>
          ) : null}
        </View>
      )}
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center justify-between gap-2">
          <Text
            textRole="footnote"
            numberOfLines={1}
            className={cn(
              "min-w-0 flex-1",
              item.status === "unread" || item.status === "attention"
                ? "font-t3-bold text-foreground"
                : "font-t3-medium text-foreground",
            )}
          >
            {item.title}
          </Text>
          {isSaved ? (
            <SymbolView name="bookmark.fill" size={12} tintColorClassName="accent-primary" />
          ) : null}
          <StatusPill item={item} t={t} />
          {!hasStatusPill && timeLabel ? (
            <Text textRole="micro" className="shrink-0 tabular-nums text-foreground-tertiary">
              {timeLabel}
            </Text>
          ) : null}
        </View>
        {!compact && metaParts.length > 0 ? (
          <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
            {metaParts.join(" · ")}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
});

export interface SessionToolbarControls {
  readonly menu: AppBarMenu | undefined;
  readonly search: { readonly label: string; readonly onPress: () => void } | undefined;
  readonly markRead: AppBarPillAction | undefined;
}

export function SessionCenterScreen(props: {
  readonly Toolbar?: ComponentType<{ sessionControls: SessionToolbarControls }>;
  readonly embedded?: boolean | undefined;
  readonly phone?: "home" | "drawer";
  readonly drawerOpen?: boolean | undefined;
  readonly drawerVisible?: boolean | undefined;
  readonly onRegisterBackHandler?: ((fn: (() => boolean) | null) => void) | undefined;
  readonly onRegisterResetTransient?: ((fn: (() => void) | null) => void) | undefined;
  readonly onRegisterOpenSearch?: ((fn: (() => void) | null) => void) | undefined;
  readonly onDismiss?: () => void;
  readonly initialStatusFilter?: SessionCenterStatusFilter | undefined;
  readonly initialGroupingMode?: SessionCenterGroupingMode | undefined;
  readonly initialHistoryMode?: boolean | undefined;
}) {
  const embedded = props.embedded === true;
  const phone = props.phone !== undefined;
  const drawerOpen = props.phone !== "drawer" || props.drawerOpen !== false;
  const [bots, setBots] = useState(phone && props.initialGroupingMode === "bot");
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const selectDetail = useSelectWorkspaceDetail();
  const resume = useRef<ReturnType<typeof takePhoneResumeRequest> | undefined>(undefined);
  const navigation = useNavigation<any>();
  const isFocused = useIsFocused();
  const workspace = useWorkspaceTabs();

  const barOverlap = useBarOverlap();
  const isTabActive = embedded ? (workspace ? workspace.isTabActive("threads") : true) : true;
  // Gate drawer subscriptions on drawerOpen (settled open) instead of frame-1 drag visibility
  // so horizontal drawer swipes stay 100% on the UI thread with zero JS wake-up stutter.
  const isActiveScreen = isFocused && isTabActive && drawerOpen;
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const insets = useSafeAreaInsets();
  const historyScrollRef = useRef<ScrollViewInstance>(null);
  const recentScrollRef = useRef<ScrollViewInstance>(null);
  const projectScrollRef = useRef<ScrollViewInstance>(null);
  const tasksScrollToTopRef = useRef<(() => void) | null>(null);
  const searchInputRef = useRef<TextInputInstance>(null);
  const hasFocusedOnceRef = useRef(false);
  const prevDrawerOpenRef = useRef(false);
  const lastDrawerSwrRefreshAtRef = useRef(0);
  const pendingDrawerSwrCleanupRef = useRef<(() => void) | null>(null);
  const { openExistingConversation, openLatestOrCreateBotConversation } = useOpenBotConversation();
  const threadListActions = useThreadListActions();
  const visitThreadCommand = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const markThreadUnreadCommand = useAtomCommand(threadEnvironment.markUnread, {
    reportFailure: false,
  });
  const model = useMobileSessionCenter({
    active: isActiveScreen,
    subscribeSnapshot: props.phone === "home",
  });
  const readLater = useMobileReadLaterSnapshot(isActiveScreen);
  const scopedBookmarks = useMemo(
    () =>
      filterSessionCenterEntitiesForEnvironment(
        readLater.bookmarks,
        model.primaryEnv.environmentId,
      ),
    [model.primaryEnv.environmentId, readLater.bookmarks],
  );
  const scopedRecentlyViewed = useMemo(
    () =>
      filterSessionCenterEntitiesForEnvironment(
        readLater.recentlyViewed,
        model.primaryEnv.environmentId,
      ),
    [model.primaryEnv.environmentId, readLater.recentlyViewed],
  );
  const savedThreadKeys = useMemo(
    () => new Set(scopedBookmarks.map((bookmark) => bookmark.threadKey)),
    [scopedBookmarks],
  );
  const [viewingSavedLater, setViewingSavedLater] = useState(false);
  const [quickSheetVisible, setQuickSheetVisible] = useState(false);
  const [quickSheetCategory, setQuickSheetCategory] = useState<QuickSwitchSheetCategory>("unread");
  const [bottomSwipeHint, setBottomSwipeHint] = useState<
    "idle" | "search-pull" | "search-release" | "clear-pull" | "clear-release"
  >("idle");
  const bottomSwipeArmed = useSharedValue(false);
  const current = use(CurrentDrawerThread);
  const quickSwitch = useMobileSessionQuickSwitch({
    environmentId: model.primaryEnv.environmentId,
    allEnvironments: false,
    currentThreadId: current?.threadId ? ThreadId.make(current.threadId) : null,
    enabled: isActiveScreen && quickSheetVisible,
  });
  const connectedEnvIds = useMemo(
    () =>
      model.primaryEnv.environments
        .filter(
          (env) =>
            env.isEnabled &&
            env.connectionState === "connected" &&
            (!model.primaryEnv.environmentId ||
              env.environmentId === model.primaryEnv.environmentId),
        )
        .map((env) => env.environmentId),
    [model.primaryEnv.environmentId, model.primaryEnv.environments],
  );
  const { refreshOnReturn, refreshOnDrawerOpen } = model;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resume only the initial unlinked launch once the workspace index has loaded
  useEffect(() => {
    if (props.phone !== "home") return;
    if (resume.current === undefined) resume.current = takePhoneResumeRequest();
    if (!resume.current) return;
    if (!isFocused) return;
    if (!model.primaryEnv.isConnected || model.snapshot.isLoading) return;
    const connected = new Set<string>(
      model.primaryEnv.environments
        .filter((env) => env.isEnabled && env.connectionState === "connected")
        .map((env) => env.environmentId),
    );
    const target = resolveResumeChat(
      model.items.filter((item) => item.environmentId && connected.has(item.environmentId)),
      resume.current.remembered,
    );
    if (!target?.threadId || !target.environmentId) return;
    resume.current = null;
    selectDetail({
      name: "Thread",
      params: { environmentId: target.environmentId, threadId: target.threadId },
    });
  }, [
    props.phone,
    isFocused,
    model.primaryEnv.isConnected,
    model.primaryEnv.environments,
    model.snapshot.isLoading,
    model.items,
    selectDetail,
  ]);

  useFocusEffect(
    useCallback(() => {
      if (!isTabActive || props.phone === "drawer") return;
      if (hasFocusedOnceRef.current) {
        refreshOnReturn();
      } else {
        hasFocusedOnceRef.current = true;
      }
    }, [isTabActive, props.phone, refreshOnReturn]),
  );

  const externalFilterState = useSyncExternalStore(
    subscribeMobileSessionCenterState,
    getPersistedMobileSessionCenterState,
    getPersistedMobileSessionCenterState,
  );
  const [standaloneFilterState, setStandaloneFilterState] =
    useState<MobileSessionCenterFilterState>(() => {
      const base = getPersistedMobileSessionCenterState();
      return {
        ...base,
        ...(props.initialGroupingMode
          ? { sourceFilter: "all" as const, searchQuery: "", historyMode: false }
          : {}),
        ...(props.initialStatusFilter !== undefined
          ? { statusFilter: props.initialStatusFilter }
          : {}),
        ...(props.initialGroupingMode !== undefined
          ? { groupingMode: normalizeMobileSessionCenterGroupingMode(props.initialGroupingMode) }
          : { groupingMode: normalizeMobileSessionCenterGroupingMode(base.groupingMode) }),
        ...(props.initialHistoryMode !== undefined
          ? { historyMode: props.initialHistoryMode }
          : {}),
      };
    });
  const filterState = embedded ? externalFilterState : standaloneFilterState;
  const activeGroupingMode = normalizeMobileSessionCenterGroupingMode(filterState.groupingMode);
  const activePhoneTab = resolvePhoneSidebarActiveTab({
    bots,
    groupingMode: activeGroupingMode,
  });
  const reduceMotion = useReducedMotion();
  const [phoneTabBarWidth, setPhoneTabBarWidth] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchMounted, setSearchMounted] = useState(false);
  const searchQueryForFts =
    searchOpen && filterState.searchQuery.trim().length > 0 ? filterState.searchQuery : "";
  const threadSearch = useThreadSearch(
    searchOpen ? connectedEnvIds : EMPTY_SEARCH_ENV_IDS,
    searchQueryForFts,
    {},
  );
  const [triageOpen, setTriageOpen] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const searchOpenRef = useRef(false);
  const searchCloseFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchProgress = useSharedValue(0);
  const viewingTasks = !filterState.historyMode && activeGroupingMode === "tasks";
  const searching = searchOpen || filterState.searchQuery.length > 0;
  const phoneOverlaySearch = phone && !filterState.historyMode;
  const [retainedLabelsState, setRetainedLabelsState] = useState<{
    readonly envId: EnvironmentId | null;
    readonly labels: ReadonlyMap<string, SessionCenterStickyLabel>;
  }>(() => ({
    envId: model.primaryEnv.environmentId,
    labels: EMPTY_RETAINED_LABELS,
  }));
  const retainedLabels =
    retainedLabelsState.envId === model.primaryEnv.environmentId
      ? retainedLabelsState.labels
      : EMPTY_RETAINED_LABELS;
  const updateRetainedLabels = useCallback(
    (
      updater: (
        prev: ReadonlyMap<string, SessionCenterStickyLabel>,
      ) => ReadonlyMap<string, SessionCenterStickyLabel>,
    ) => {
      const targetEnvId = model.primaryEnv.environmentId;
      setRetainedLabelsState((prev) => {
        const base = prev.envId === targetEnvId ? prev.labels : EMPTY_RETAINED_LABELS;
        const next = updater(base);
        if (prev.envId === targetEnvId && next === prev.labels) return prev;
        return { envId: targetEnvId, labels: next };
      });
    },
    [model.primaryEnv.environmentId],
  );
  const clearRetainedLabels = useCallback(() => {
    const targetEnvId = model.primaryEnv.environmentId;
    setRetainedLabelsState((prev) =>
      prev.envId === targetEnvId && prev.labels.size === 0
        ? prev
        : { envId: targetEnvId, labels: EMPTY_RETAINED_LABELS },
    );
  }, [model.primaryEnv.environmentId]);
  const handleManualRefresh = useCallback(() => {
    setManualRefreshing(true);
    clearRetainedLabels();
    void Haptics.selectionAsync().catch(() => {});
    refreshOnReturn();
    setTimeout(() => {
      setManualRefreshing(false);
    }, 450);
  }, [clearRetainedLabels, refreshOnReturn]);
  const [sessionActionTarget, setSessionActionTarget] = useState<SessionCenterItem | null>(null);
  const [expandedBucketKeys, setExpandedBucketKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const resolveThreadShellForItem = (item: SessionCenterItem | null) => {
    if (!item?.environmentId || !item.threadId) return null;
    return appAtomRegistry.get(
      environmentThreadShells.threadShellAtom({
        environmentId: item.environmentId as EnvironmentId,
        threadId: ThreadId.make(item.threadId),
      }),
    );
  };

  const handleLongPressItem = useCallback(
    (item: SessionCenterItem) => {
      setSessionActionTarget(item);
    },
    [setSessionActionTarget],
  );

  const toggleBucketExpanded = (bucketKey: string) => {
    setExpandedBucketKeys((prev) => {
      const next = new Set(prev);
      if (next.has(bucketKey)) next.delete(bucketKey);
      else next.add(bucketKey);
      return next;
    });
  };

  const applyFilterPatch = (
    prev: MobileSessionCenterFilterState,
    patch: Partial<MobileSessionCenterFilterState>,
  ): MobileSessionCenterFilterState => {
    const resolvedStatusPatch =
      "statusFilter" in patch && patch.statusFilter !== undefined && !("sourceFilter" in patch)
        ? resolveSessionCenterStatusFilterUpdate(prev, patch.statusFilter)
        : null;
    const nextStatusFilter =
      resolvedStatusPatch?.statusFilter ?? patch.statusFilter ?? prev.statusFilter;
    const nextSourceFilter =
      resolvedStatusPatch?.sourceFilter ?? patch.sourceFilter ?? prev.sourceFilter;
    const filterChanged =
      nextStatusFilter !== prev.statusFilter ||
      nextSourceFilter !== prev.sourceFilter ||
      ("searchQuery" in patch && patch.searchQuery !== prev.searchQuery);
    return {
      ...prev,
      ...(filterChanged ? { collapsedProjectKeys: [], collapsedBotIds: [] } : {}),
      ...patch,
      ...resolvedStatusPatch,
      groupingMode: normalizeMobileSessionCenterGroupingMode(
        patch.groupingMode ?? prev.groupingMode,
      ),
    };
  };

  const updateFilter = (patch: Partial<MobileSessionCenterFilterState>) => {
    if (embedded) {
      setPersistedMobileSessionCenterState(
        applyFilterPatch(getPersistedMobileSessionCenterState(), patch),
      );
      return;
    }
    setStandaloneFilterState((prev) => {
      const next = applyFilterPatch(prev, patch);
      if (!phone) setPersistedMobileSessionCenterState(next);
      return next;
    });
  };

  const scrollActiveTabToTop = (animated: boolean) => {
    if (filterState.historyMode) {
      historyScrollRef.current?.scrollTo({ y: 0, animated });
      return;
    }
    switch (activeGroupingMode) {
      case "recent":
        recentScrollRef.current?.scrollTo({ y: 0, animated });
        return;
      case "project":
        projectScrollRef.current?.scrollTo({ y: 0, animated });
        return;
      case "tasks":
        tasksScrollToTopRef.current?.();
        return;
    }
  };

  useWorkspaceTabScrollToTop("threads", () => {
    if (embedded) {
      scrollActiveTabToTop(true);
    }
  });

  const handleSelectGroupingMode = (id: MobileSessionCenterGroupingMode) => {
    setBots(false);
    clearRetainedLabels();
    updateFilter({
      historyMode: false,
      groupingMode: id,
      sourceFilter: "all",
      statusFilter: "all",
      searchQuery: "",
    });
  };

  const handleReselectActiveGroup = () => {
    scrollActiveTabToTop(true);
    clearRetainedLabels();
    if (
      filterState.sourceFilter !== "all" ||
      filterState.statusFilter !== "all" ||
      filterState.searchQuery !== ""
    ) {
      updateFilter({
        historyMode: false,
        groupingMode: activeGroupingMode,
        sourceFilter: "all",
        statusFilter: "all",
        searchQuery: "",
      });
    }
  };

  const changeSearch = (searchQuery: string) => {
    clearRetainedLabels();
    updateFilter({ searchQuery, historyPage: 1 });
    scrollActiveTabToTop(false);
  };

  const clearSearchCloseFallbackTimer = useCallback(() => {
    if (searchCloseFallbackTimerRef.current !== null) {
      clearTimeout(searchCloseFallbackTimerRef.current);
      searchCloseFallbackTimerRef.current = null;
    }
  }, []);

  const finishCloseSearchOverlay = () => {
    clearSearchCloseFallbackTimer();
    if (searchOpenRef.current) return;
    searchProgress.set(0);
    setSearchMounted(false);
    clearRetainedLabels();
    updateFilter({ searchQuery: "", historyPage: 1 });
  };

  const closeSearch = (immediate = false) => {
    clearSearchCloseFallbackTimer();
    Keyboard.dismiss();
    searchOpenRef.current = false;
    setSearchOpen(false);
    if (phoneOverlaySearch && !immediate && !reduceMotion) {
      searchCloseFallbackTimerRef.current = setTimeout(() => {
        searchCloseFallbackTimerRef.current = null;
        if (!searchOpenRef.current) {
          finishCloseSearchOverlay();
        }
      }, 260);
      searchProgress.set(
        withTiming(0, { duration: 170, easing: Easing.out(Easing.cubic) }, (done) => {
          if (done) runOnJS(finishCloseSearchOverlay)();
        }),
      );
      return;
    }
    setSearchMounted(false);
    searchProgress.set(0);
    if (filterState.searchQuery) changeSearch("");
  };

  const enterThread = (environmentId: string, threadId: string) => {
    if (!navigation.isFocused()) return;
    if (phoneOverlaySearch) {
      closeSearch(true);
    } else {
      searchOpenRef.current = false;
      setSearchOpen(false);
    }
    props.onDismiss?.();
    if (current?.environmentId === environmentId && current.threadId === threadId) return;
    selectDetail({ name: "Thread", params: { environmentId, threadId } });
  };

  const exitAllSessions = () => {
    clearRetainedLabels();
    updateFilter({ historyMode: false, searchQuery: "" });
    scrollActiveTabToTop(false);
  };

  const onDrawerOpenChanged = useEffectEvent((isOpen: boolean) => {
    const wasOpen = prevDrawerOpenRef.current;
    prevDrawerOpenRef.current = isOpen;
    if (isOpen && !wasOpen) {
      clearRetainedLabels();
      pendingDrawerSwrCleanupRef.current?.();
      pendingDrawerSwrCleanupRef.current = null;
      const nowMs = Date.now();
      if (
        !shouldTriggerDrawerSwrRefresh({
          lastRefreshAtMs: lastDrawerSwrRefreshAtRef.current,
          nowMs,
          staleMs: PHONE_DRAWER_SWR_STALE_MS,
        })
      ) {
        return;
      }
      let cancelled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const raf = requestAnimationFrame(() => {
        if (cancelled) return;
        timer = setTimeout(() => {
          if (cancelled) return;
          pendingDrawerSwrCleanupRef.current = null;
          lastDrawerSwrRefreshAtRef.current = Date.now();
          refreshOnDrawerOpen();
        }, PHONE_DRAWER_SWR_REFRESH_DELAY_MS);
      });
      pendingDrawerSwrCleanupRef.current = () => {
        cancelled = true;
        cancelAnimationFrame(raf);
        if (timer !== null) clearTimeout(timer);
      };
    } else if (!isOpen && wasOpen) {
      pendingDrawerSwrCleanupRef.current?.();
      pendingDrawerSwrCleanupRef.current = null;
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedule a deferred SWR silent refresh when the pre-warmed phone drawer opens
  useEffect(() => {
    if (props.phone !== "drawer") return;
    onDrawerOpenChanged(drawerOpen);
    return () => {
      pendingDrawerSwrCleanupRef.current?.();
      pendingDrawerSwrCleanupRef.current = null;
    };
  }, [drawerOpen, props.phone]);

  const resetDrawerTransientState = useEffectEvent(() => {
    clearSearchCloseFallbackTimer();
    searchOpenRef.current = false;
    setSearchOpen(false);
    setSearchMounted(false);
    setViewingSavedLater(false);
    clearRetainedLabels();
    searchProgress.set(0);
    if (filterState.searchQuery) {
      updateFilter({ searchQuery: "", historyPage: 1 });
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending search overlay close fallback timer on unmount
  useEffect(() => clearSearchCloseFallbackTimer, [clearSearchCloseFallbackTimer]);

  const { onRegisterResetTransient, onRegisterBackHandler, onRegisterOpenSearch } = props;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- allow PhoneSessionDrawer to reset transient search state after close animation finishes
  useEffect(() => {
    if (!onRegisterResetTransient) return;
    onRegisterResetTransient(() => resetDrawerTransientState());
    return () => {
      onRegisterResetTransient(null);
    };
  }, [onRegisterResetTransient]);

  const viewingPhoneTasks = phone && !bots && viewingTasks;
  const exitPhoneTasks = () => {
    handleSelectGroupingMode("recent");
  };

  const handleDrawerBackPress = useEffectEvent(() => {
    if (searchOpen || searchMounted || filterState.searchQuery.length > 0) {
      closeSearch();
      return true;
    }
    if (viewingSavedLater) {
      setViewingSavedLater(false);
      clearRetainedLabels();
      return true;
    }
    if (filterState.historyMode && !props.initialHistoryMode) {
      exitAllSessions();
      return true;
    }
    if (viewingPhoneTasks) {
      exitPhoneTasks();
      return true;
    }
    return false;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register deterministic drawer back handler (Search -> All Sessions / Tasks -> Drawer) so Android Back never skips closing Search
  useEffect(() => {
    if (!onRegisterBackHandler) return;
    onRegisterBackHandler(() => handleDrawerBackPress());
    return () => {
      onRegisterBackHandler(null);
    };
  }, [onRegisterBackHandler]);

  useHardwareBack(
    !onRegisterBackHandler &&
      isActiveScreen &&
      (searching ||
        searchMounted ||
        (filterState.historyMode && !props.initialHistoryMode) ||
        viewingPhoneTasks),
    () => {
      if (searching || searchMounted) closeSearch();
      else if (filterState.historyMode && !props.initialHistoryMode) exitAllSessions();
      else exitPhoneTasks();
      return true;
    },
  );

  const openAllSessionsTab = (preset?: {
    readonly projectKey?: string | undefined;
    readonly projectScope?: AllSessionsProjectScope | undefined;
    readonly botId?: string | undefined;
    readonly owner?: AllSessionsOwnerFilter | undefined;
  }) => {
    Keyboard.dismiss();
    searchOpenRef.current = false;
    setSearchOpen(false);
    setSearchMounted(false);
    searchProgress.set(0);
    clearRetainedLabels();
    updateFilter({
      historyMode: true,
      historyPage: 1,
      searchQuery: "",
      sourceFilter: "all",
      historyStatusFilter: "all",
      historyProjectKey: preset?.projectKey ?? "",
      historyProjectScope: preset?.projectScope ?? "all",
      historyBotId: preset?.botId ?? "",
      historyOwnerFilter: preset?.owner ?? "all",
    });
    historyScrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  const hasActiveFilter =
    filterState.statusFilter !== "all" ||
    filterState.sourceFilter !== "all" ||
    filterState.searchQuery.trim().length > 0;

  const [historyAnchorMs] = useState(() => Date.now());

  const recentFilteredItems = useMemo(() => {
    if (filterState.historyMode) {
      return [] as SessionCenterItem[];
    }
    const isActive = activeGroupingMode === "recent";
    const statusFilter = isActive ? filterState.statusFilter : "all";
    const base = filterSessionCenterItems(model.items, {
      groupingMode: "recent",
      statusFilter,
      sourceFilter: "all",
      query: "",
      includeArchived: false,
    });
    return isActive
      ? applyStickyReadRetention({
          filteredItems: base,
          allItemsById: model.itemsById,
          retainedIds: retainedLabels,
          statusFilter,
        })
      : base;
  }, [
    activeGroupingMode,
    filterState.historyMode,
    filterState.statusFilter,
    model.items,
    model.itemsById,
    retainedLabels,
  ]);

  const projectFilteredItems = useMemo(() => {
    if (filterState.historyMode) {
      return [] as SessionCenterItem[];
    }
    const isActive = activeGroupingMode === "project";
    const statusFilter = isActive ? filterState.statusFilter : "all";
    const sourceFilter = isActive ? filterState.sourceFilter : "all";
    const query = isActive ? filterState.searchQuery : "";
    const base = filterSessionCenterItems(model.items, {
      groupingMode: "project",
      statusFilter,
      sourceFilter,
      query,
      includeArchived: false,
    });
    return isActive
      ? applyStickyReadRetention({
          filteredItems: base,
          allItemsById: model.itemsById,
          retainedIds: retainedLabels,
          statusFilter,
        })
      : base;
  }, [
    activeGroupingMode,
    filterState.historyMode,
    filterState.searchQuery,
    filterState.sourceFilter,
    filterState.statusFilter,
    model.items,
    model.itemsById,
    retainedLabels,
  ]);

  const recentSections = useMemo(
    () =>
      !filterState.historyMode
        ? buildRecentSessionCenterSections(recentFilteredItems, {
            readLimit: phone
              ? SESSION_CENTER_RECENT_READ_MAX_LIMIT
              : SESSION_CENTER_RECENT_READ_PREVIEW_LIMIT,
            maxReadLimit: SESSION_CENTER_RECENT_READ_MAX_LIMIT,
            expandedRead: filterState.expandedRead,
          })
        : {
            attention: [],
            running: [],
            unread: [],
            waiting: [],
            recentRead: [],
            totalReadCount: 0,
            hiddenReadCount: 0,
            canExpandMoreInPlace: false,
          },
    [filterState.expandedRead, filterState.historyMode, phone, recentFilteredItems],
  );

  const allSessionsPage = useMemo(
    () =>
      filterState.historyMode
        ? queryAllSessionsPage(
            model.items,
            {
              query: filterState.searchQuery,
              status: filterState.historyStatusFilter,
              source: filterState.sourceFilter,
              owner: filterState.historyOwnerFilter,
              projectScope: filterState.historyProjectScope,
              projectKey: filterState.historyProjectKey || null,
              botId: filterState.historyBotId || null,
              timeRange: filterState.historyTimeRange,
              archiveMode: filterState.historyArchiveMode,
              sortBy: filterState.historySortBy,
              nowMs: historyAnchorMs,
            },
            {
              page: filterState.historyPage,
              pageSize: filterState.historyPageSize,
            },
          )
        : {
            items: [],
            totalItems: 0,
            totalPages: 1,
            page: 1,
            pageSize: filterState.historyPageSize,
            startIndex: 0,
            endIndex: 0,
            hasPrevPage: false,
            hasNextPage: false,
            counts: { all: 0, attention: 0, running: 0, unread: 0, waiting: 0, idle: 0 },
          },
    [
      filterState.historyArchiveMode,
      filterState.historyBotId,
      filterState.historyMode,
      filterState.historyOwnerFilter,
      filterState.historyPage,
      filterState.historyPageSize,
      filterState.historyProjectKey,
      filterState.historyProjectScope,
      filterState.historySortBy,
      filterState.historyStatusFilter,
      filterState.historyTimeRange,
      filterState.searchQuery,
      filterState.sourceFilter,
      historyAnchorMs,
      model.items,
    ],
  );

  const projectGrouping = useMemo(
    () =>
      !filterState.historyMode
        ? groupSessionCenterByProject({
            items: projectFilteredItems,
            projects: model.projects,
            hasActiveFilter:
              activeGroupingMode === "project" &&
              (filterState.statusFilter !== "all" || filterState.sourceFilter !== "all"),
            query: activeGroupingMode === "project" ? filterState.searchQuery : "",
          })
        : {
            projectBuckets: [],
            crossProjectItems: [],
            noProjectItems: [],
            unlinkedBotItems: [],
            emptyProjects: [],
            duplicateTitleKeys: new Set<string>(),
          },
    [
      activeGroupingMode,
      filterState.historyMode,
      filterState.searchQuery,
      filterState.sourceFilter,
      filterState.statusFilter,
      model.projects,
      projectFilteredItems,
    ],
  );

  const openProjectDraft = (project: MobileSessionCenterProjectEntry) => {
    if (project.offline || !project.rawProject) {
      Dialog.alert(
        t("Environment offline", "目标环境已离线"),
        t(
          "Reconnect before creating a session in this project.",
          "目标环境当前离线，请重连后再新建项目会话（不会改投其他设备）。",
        ),
      );
      return;
    }
    if (phoneOverlaySearch) {
      closeSearch(true);
    }
    props.onDismiss?.();
    navigation.dispatch(
      StackActions.push("Thread", {
        draft: {
          requestId: uuidv4(),
          environmentId: String(project.rawProject.environmentId),
          projectId: String(project.rawProject.id),
        },
      }),
    );
  };

  const applySessionReadPlan = useCallback(
    (
      plan: SessionCenterMarkReadPlan,
      options?: {
        readonly skipBotReads?: boolean | undefined;
        readonly openedThread?: {
          readonly environmentId: string;
          readonly threadId: string;
        } | null;
      },
    ) => {
      const envId = model.primaryEnv.environmentId;
      if (!options?.skipBotReads) {
        for (const botRead of plan.botReads) {
          if (!envId) continue;
          if (!botRead.conversationId) {
            markBotvisMobileBotReadOptimistic(envId, botRead.botId, botRead.readAt);
          }
          void botvisMobileApi
            .markBotRead(envId, botRead.botId, {
              readAt: botRead.readAt,
              ...(botRead.conversationId ? { conversationId: botRead.conversationId } : {}),
            })
            .catch(() => undefined);
        }
      }

      const visitedKeys = new Set<string>();
      for (const visit of plan.threadVisits) {
        visitedKeys.add(`${visit.environmentId}:${visit.threadId}`);
        markMobileThreadVisited(
          visit.environmentId as EnvironmentId,
          visit.threadId,
          visit.visitedAt,
        );
        if (visit.syncServer) {
          void visitThreadCommand({
            environmentId: visit.environmentId as EnvironmentId,
            input: {
              threadId: ThreadId.make(visit.threadId),
              visitedAt: visit.visitedAt,
            },
          });
        }
      }

      if (options?.openedThread && plan.itemIds.length > 0) {
        const openedKey = `${options.openedThread.environmentId}:${options.openedThread.threadId}`;
        if (!visitedKeys.has(openedKey)) {
          markMobileThreadVisited(
            options.openedThread.environmentId as EnvironmentId,
            options.openedThread.threadId,
            plan.readAt,
          );
          void visitThreadCommand({
            environmentId: options.openedThread.environmentId as EnvironmentId,
            input: {
              threadId: ThreadId.make(options.openedThread.threadId),
              visitedAt: plan.readAt,
            },
          });
        }
      }

      for (const runRead of plan.scheduleRunReads) {
        if (!envId) continue;
        markMobileScheduleRunRead({
          environmentId: envId,
          key: runRead.key,
          completedAt: runRead.readAt,
          startedAt: runRead.startedAt,
          scheduledAt: runRead.scheduledAt ?? runRead.startedAt ?? runRead.readAt,
        });
      }

      if (plan.taskIds.length > 0 && envId) {
        markMobileInboxTasksReadOptimistic(envId, plan.taskIds, plan.readAt);
        void botvisMobileApi.markTasksRead(envId, plan.taskIds).catch(() => undefined);
      }
    },
    [model.primaryEnv.environmentId, visitThreadCommand],
  );

  const navigateToChat = (environmentId: string, threadId: string) => {
    if (phone) enterThread(environmentId, threadId);
    else navigation.dispatch(StackActions.push("Thread", { environmentId, threadId }));
  };
  const openItemTarget = async (item: SessionCenterItem): Promise<void> => {
    const envId = model.primaryEnv.environmentId;
    const openReadPlan = buildSessionCenterOpenItemReadPlan(item);
    const retainIfTracked = () => {
      if (item.status === "unread") {
        updateRetainedLabels((prev) => {
          if (prev.get(item.id) === "read") return prev;
          const next = new Map(prev);
          next.set(item.id, "read");
          return next;
        });
      } else if (item.status === "running") {
        updateRetainedLabels((prev) => {
          if (prev.get(item.id) === "completed") return prev;
          const next = new Map(prev);
          next.set(item.id, "completed");
          return next;
        });
      }
    };

    if (item.sourceKind === "schedule" && item.occurrenceId && envId) {
      const existingConv = item.conversationId
        ? model.snapshot.conversations.find((c) => c.id === item.conversationId)
        : undefined;
      const targetConv =
        existingConv ??
        (await botvisMobileApi.ensureScheduleOccurrenceSession(envId, item.occurrenceId))
          .conversation;
      if (targetConv) {
        const opened = await openExistingConversation(targetConv, { skipBotWideRead: true });
        if (opened) {
          retainIfTracked();
          applySessionReadPlan(openReadPlan, {
            skipBotReads: Boolean(targetConv.botId),
            openedThread: {
              environmentId: String(opened.environmentId),
              threadId: String(opened.threadId),
            },
          });
          navigateToChat(String(opened.environmentId), String(opened.threadId));
          return;
        }
      }
    }
    if (item.conversationId) {
      const conv = model.snapshot.conversations.find((c) => c.id === item.conversationId);
      if (conv) {
        const opened = await openExistingConversation(conv, { skipBotWideRead: true });
        if (opened) {
          retainIfTracked();
          applySessionReadPlan(openReadPlan, {
            skipBotReads: Boolean(conv.botId),
            openedThread: {
              environmentId: String(opened.environmentId),
              threadId: String(opened.threadId),
            },
          });
          navigateToChat(String(opened.environmentId), String(opened.threadId));
          return;
        }
      } else if (envId) {
        const ensured = await botvisMobileApi.ensureConversationThread(envId, item.conversationId);
        if (ensured.threadId) {
          retainIfTracked();
          applySessionReadPlan(openReadPlan, {
            openedThread: {
              environmentId: String(envId),
              threadId: String(ensured.threadId),
            },
          });
          navigateToChat(String(envId), String(ensured.threadId));
          return;
        }
      }
    }
    if (item.threadId && item.environmentId) {
      retainIfTracked();
      applySessionReadPlan(openReadPlan);
      navigateToChat(item.environmentId, item.threadId);
      return;
    }
    if (item.scheduleId && item.environmentId) {
      retainIfTracked();
      applySessionReadPlan(openReadPlan);
      navigation.navigate("ScheduleDetail", {
        environmentId: item.environmentId,
        kind: item.botId ? "bot" : "project",
        scheduleId: item.scheduleId,
      });
      return;
    }
    if (openReadPlan.itemIds.length > 0) {
      retainIfTracked();
      applySessionReadPlan(openReadPlan);
    }
  };

  const handleSelectItem = async (item: SessionCenterItem) => {
    void Haptics.selectionAsync().catch(() => {});
    try {
      await openItemTarget(item);
    } catch {
      Dialog.alert(
        t("Could not open session", "无法打开会话"),
        t(
          "Check connection and try again. Unread status was kept.",
          "请检查连接后重试，原未读状态已保留。",
        ),
      );
    }
  };

  const openSavedBookmark = (bookmark: SavedReplyBookmark) => {
    Keyboard.dismiss();
    searchOpenRef.current = false;
    setSearchOpen(false);
    setSearchMounted(false);
    setViewingSavedLater(false);
    searchProgress.set(0);
    const matchedItem = model.items.find(
      (item) =>
        item.environmentId === bookmark.environmentId &&
        (item.threadId === bookmark.threadId ||
          (bookmark.conversationId !== null && item.conversationId === bookmark.conversationId)),
    );
    const hasNewer = hasNewerReplyThanBookmark(bookmark, {
      lastCompletedAt: matchedItem?.lastActivityAt ?? null,
    });
    if (hasNewer) {
      mobileReadLaterStore.enterAnchoredSavedView(bookmark, true);
    } else {
      mobileReadLaterStore.exitAnchoredSavedView(bookmark.threadKey);
      if (matchedItem) {
        applySessionReadPlan(buildSessionCenterOpenItemReadPlan(matchedItem));
      }
    }
    if (bookmark.messageId) {
      requestThreadMessageJump(bookmark.threadKey, MessageId.make(bookmark.messageId));
    }
    navigateToChat(bookmark.environmentId, bookmark.threadId);
  };

  const handleMarkAllUnreadRead = () => {
    const envId = model.primaryEnv.environmentId;
    if (!envId) return;
    const plan = buildSessionCenterMarkReadPlan(model.items);
    if (plan.itemIds.length === 0) return;
    const prevBotUnreads = plan.botReads
      .filter((botRead) => !botRead.conversationId)
      .map((botRead) => {
        const bot = model.bots.find((b) => b.id === botRead.botId);
        return {
          botId: botRead.botId,
          completedAt: bot?.lastCompletedAt ?? botRead.readAt,
        };
      });
    const prevThreads = plan.threadVisits.map((visit) => ({
      environmentId: visit.environmentId,
      threadId: visit.threadId,
      syncServer: visit.syncServer,
    }));
    const count = plan.itemIds.length;
    void Haptics.selectionAsync().catch(() => {});
    updateRetainedLabels((prev) => {
      const next = new Map(prev);
      for (const id of plan.itemIds) {
        next.set(id, "read");
      }
      return next;
    });
    applySessionReadPlan(plan);
    showMobileActionToast({
      message: t(`Marked ${count} unread as read`, `已将 ${count} 条未读标为已读（稍后看不变）`),
      tone: "success",
      actionLabel: t("Undo", "撤销"),
      onAction: () => {
        updateRetainedLabels((prev) => {
          const next = new Map(prev);
          for (const id of plan.itemIds) next.delete(id);
          return next;
        });
        for (const thread of prevThreads) {
          clearMobileThreadVisited(thread.environmentId as EnvironmentId, thread.threadId);
          if (thread.syncServer) {
            void markThreadUnreadCommand({
              environmentId: thread.environmentId as EnvironmentId,
              input: { threadId: ThreadId.make(thread.threadId) },
            });
          }
        }
        for (const botUnread of prevBotUnreads) {
          markBotvisMobileBotUnreadOptimistic(envId, botUnread.botId, botUnread.completedAt);
        }
      },
    });
  };

  const toggleProjectExpanded = (projectExpandKey: string, defaultExpanded: boolean) => {
    const next = toggleSessionCenterNodeExpansion({
      key: projectExpandKey,
      defaultExpanded,
      expandedKeys: filterState.expandedProjectKeys,
      collapsedKeys: filterState.collapsedProjectKeys,
    });
    updateFilter({
      expandedProjectKeys: next.expandedKeys,
      collapsedProjectKeys: next.collapsedKeys,
    });
  };

  const renderProjectRow = (
    project: MobileSessionCenterProjectEntry,
    projectItems: ReadonlyArray<SessionCenterItem>,
    options?: {
      readonly isDuplicateTitle?: boolean;
      readonly hasActiveFilter?: boolean;
    },
  ) => {
    const bucketKey = `all:${project.projectKey}`;
    const projectExpandKey = resolveSessionCenterProjectExpandKey(project.projectKey);
    const defaultExpanded = resolveSessionCenterProjectDefaultExpanded({
      items: projectItems,
      hasActiveFilter: options?.hasActiveFilter ?? hasActiveFilter,
    });
    const expanded = isSessionCenterNodeExpanded({
      key: projectExpandKey,
      defaultExpanded,
      expandedKeys: filterState.expandedProjectKeys,
      collapsedKeys: filterState.collapsedProjectKeys,
    });
    const projectCounts = computeSessionCenterCounts(projectItems);
    const statusBreakdown = resolveSessionCenterStatusBreakdownDisplay(projectCounts);
    const statusSummary = statusBreakdown
      ? formatSessionCenterCountsSummary(statusBreakdown.counts, t)
      : null;
    const capped = capSessionCenterBucketItems(projectItems, {
      expanded: expandedBucketKeys.has(bucketKey),
    });
    const sublabel = options?.isDuplicateTitle
      ? [project.environmentLabel, compressBreadcrumbPath(project.path, 3)]
          .filter(Boolean)
          .join(" · ")
      : "";
    const showAllLink =
      capped.cappedCount > 0 || (!capped.canExpandMoreInPlace && capped.hiddenCount > 0);
    const allCountForLink = projectItems.length;

    return (
      <View key={bucketKey}>
        <View style={{ minHeight: MIN_TOUCH }} className="flex-row items-center rounded-lg bg-card">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={statusSummary ? `${project.name}, ${statusSummary}` : project.name}
            accessibilityState={{ expanded }}
            onPress={() => toggleProjectExpanded(projectExpandKey, defaultExpanded)}
            className="min-w-0 flex-1 flex-row items-center gap-1.5 self-stretch py-1 pl-2 pr-1 active:opacity-70"
          >
            <SymbolView
              name={expanded ? "chevron.down" : "chevron.right"}
              size={12}
              tintColorClassName="accent-icon-muted"
            />
            <SessionProjectIcon project={project} size={22} />
            <View className="min-w-0 flex-1">
              <Text
                textRole="footnote"
                numberOfLines={1}
                className="font-t3-semibold text-foreground"
              >
                {project.name}
              </Text>
              {sublabel ? (
                <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
                  {sublabel}
                </Text>
              ) : null}
            </View>
            {project.offline ? (
              <SymbolView
                name="wifi.slash"
                size={13}
                tintColorClassName="accent-warning-foreground"
              />
            ) : null}
            {statusBreakdown ? (
              <View className="shrink-0 flex-row items-center gap-1">
                {statusBreakdown.segments.map((segment) =>
                  segment.tone === "running" ? (
                    <View
                      key={segment.tone}
                      className="flex-row items-center gap-1 rounded-md bg-adaptive-sky-500-a12-a16 px-1.5 py-0.5"
                    >
                      <BreathingStatusDot size={6} dotClassName="bg-adaptive-sky-600-400" />
                      <Text
                        textRole="micro"
                        className="font-t3-semibold tabular-nums text-adaptive-sky-700-300"
                      >
                        {segment.text}
                      </Text>
                    </View>
                  ) : segment.tone === "attention" ? (
                    <View
                      key={segment.tone}
                      className="flex-row items-center gap-1 rounded-md bg-adaptive-amber-500-a12-a16 px-1.5 py-0.5"
                    >
                      <View className="size-1.5 rounded-full bg-adaptive-amber-700-400" />
                      <Text
                        textRole="micro"
                        className="font-t3-semibold tabular-nums text-adaptive-amber-700-300"
                      >
                        {segment.text}
                      </Text>
                    </View>
                  ) : (
                    <View
                      key={segment.tone}
                      className="flex-row items-center gap-1 rounded-md bg-adaptive-emerald-500-a12-a16 px-1.5 py-0.5"
                    >
                      <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
                      <Text
                        textRole="micro"
                        className="font-t3-semibold tabular-nums text-adaptive-emerald-700-300"
                      >
                        {segment.text}
                      </Text>
                    </View>
                  ),
                )}
              </View>
            ) : projectItems.length > 0 ? (
              <Text textRole="micro" className="font-t3-medium tabular-nums text-foreground-muted">
                {projectItems.length}
              </Text>
            ) : null}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(
              `New project session in ${project.name}`,
              `在 ${project.name} 新建项目会话`,
            )}
            onPress={() => openProjectDraft(project)}
            style={{ width: MIN_TOUCH, height: MIN_TOUCH }}
            className="items-center justify-center rounded-lg active:bg-subtle"
          >
            <SymbolView name="plus" size={16} tintColorClassName="accent-icon" />
          </Pressable>
        </View>

        {expanded ? (
          <View className="ml-3 border-l border-border-subtle pl-1">
            {projectItems.length === 0 ? (
              <Text textRole="caption" className="px-2 py-1 text-foreground-muted">
                {t("No matching sessions yet", "暂无匹配会话")}
              </Text>
            ) : (
              capped.visibleItems.map((item) => (
                <SessionRow
                  identityFor={model.identityFor}
                  key={item.id}
                  item={item}
                  locale={locale}
                  t={t}
                  compact
                  onPress={(target) => void handleSelectItem(target)}
                  onLongPress={handleLongPressItem}
                />
              ))
            )}
            <BucketFooterActions
              canExpandMoreInPlace={capped.canExpandMoreInPlace}
              hiddenCount={capped.hiddenCount}
              showViewAll={showAllLink}
              viewAllLabel={t(`View all ${allCountForLink}`, `查看全部 ${allCountForLink} 条`)}
              onExpandMore={() => toggleBucketExpanded(bucketKey)}
              onViewAll={() =>
                openAllSessionsTab({
                  projectKey: project.projectKey,
                  botId: "",
                })
              }
              t={t}
            />
          </View>
        ) : null}
      </View>
    );
  };

  const openEnvironments = () => openSettings(navigation, "SettingsEnvironments");
  const bottomClearance = phone
    ? 12
    : embedded
      ? Math.max(workspace?.bottomClearance ?? 0, insets.bottom + 12)
      : Math.max(insets.bottom, 12);

  const labels = sessionCenterLabels(t);
  const recentBadge = resolveSessionCenterTabBadgeDisplay(model.counts);
  const showControls = !embedded || model.primaryEnv.hasConnections;
  const searchLabel = phone
    ? t("Search chats, Bots, projects, tasks", "搜索会话、Bot、项目和任务")
    : viewingTasks
      ? t("Search tasks", "搜索任务")
      : t("Search sessions, projects, or Bots", "搜索会话、项目或 Bot");
  const openSearch = () => {
    clearSearchCloseFallbackTimer();
    scrollActiveTabToTop(false);
    searchOpenRef.current = true;
    if (phoneOverlaySearch) {
      setSearchMounted(true);
      setSearchOpen(true);
      searchProgress.set(
        reduceMotion ? 1 : withTiming(1, { duration: 210, easing: Easing.out(Easing.cubic) }),
      );
      requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
      return;
    }
    setSearchOpen(true);
    searchInputRef.current?.focus();
  };

  const openSearchFromDrawer = useEffectEvent(() => {
    openSearch();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- allow PhoneSessionDrawer to open directly into focused Search when swiped up from the chat dock
  useEffect(() => {
    if (!onRegisterOpenSearch) return;
    onRegisterOpenSearch(() => openSearchFromDrawer());
    return () => {
      onRegisterOpenSearch(null);
    };
  }, [onRegisterOpenSearch]);

  const bottomSwipeSearchGesture = usePanGesture({
    enabled: phone && !searchOpen && !viewingSavedLater && !filterState.historyMode,
    activeOffsetY: -10,
    failOffsetY: 8,
    failOffsetX: [-14, 14],
    cancelsTouchesInView: true,
    cancelsJSResponder: true,
    onActivate: () => {
      "worklet";
      bottomSwipeArmed.set(false);
      runOnJS(setBottomSwipeHint)("search-pull");
    },
    onUpdate: (event) => {
      "worklet";
      const up = -event.translationY;
      if (up >= SWIPE_UP_SEARCH_THRESHOLD && !bottomSwipeArmed.get()) {
        bottomSwipeArmed.set(true);
        runOnJS(setBottomSwipeHint)("search-release");
      } else if (up < SWIPE_UP_SEARCH_THRESHOLD - 10 && bottomSwipeArmed.get()) {
        bottomSwipeArmed.set(false);
        runOnJS(setBottomSwipeHint)("search-pull");
      }
    },
    onDeactivate: (event) => {
      "worklet";
      const shouldOpen = shouldCommitSwipeUpSearch({
        dy: event.translationY,
        velocityY: event.velocityY,
        canceled: event.canceled,
      });
      bottomSwipeArmed.set(false);
      runOnJS(setBottomSwipeHint)("idle");
      if (shouldOpen) {
        runOnJS(openSearch)();
      }
    },
  });

  const totalPendingTriageCount = useMemo(
    () => countTotalPendingTriageForBots(model.bots),
    [model.bots],
  );
  const firstRunningSession = recentSections.running[0] ?? null;

  const phoneBodyAnimatedStyle = useAnimatedStyle(() => {
    const p = searchProgress.value;
    return {
      opacity: interpolate(p, [0, 0.72, 1], [1, 0.14, 0]),
      transform: reduceMotion
        ? []
        : [
            { translateY: interpolate(p, [0, 1], [0, 20]) },
            { scale: interpolate(p, [0, 1], [1, 0.985]) },
          ],
    };
  }, [reduceMotion]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ensure software keyboard opens reliably after pull-down touch release on both iOS and Android
  useEffect(() => {
    if (!phoneOverlaySearch || !searchOpen || !searchMounted) return;
    const timer = setTimeout(() => {
      searchInputRef.current?.focus();
    }, 60);
    return () => clearTimeout(timer);
  }, [phoneOverlaySearch, searchOpen, searchMounted]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prefetches up to 6 missing reply excerpts in an effect when Search opens with an empty query
  useEffect(() => {
    if (!isActiveScreen || !searchOpen || filterState.searchQuery.trim().length > 0) return;
    let prefetched = 0;
    for (const item of recentSections.recentRead) {
      if (prefetched >= 6) break;
      if (!item.environmentId || !item.threadId || item.previewText) continue;
      const key = `${item.environmentId}:${item.threadId}`;
      if (readLater.previewByThreadKey[key]?.replyText) continue;
      prefetchMobileThreadReplyPreview(item.environmentId, item.threadId);
      prefetched += 1;
    }
  }, [
    filterState.searchQuery,
    isActiveScreen,
    readLater.previewByThreadKey,
    recentSections.recentRead,
    searchOpen,
  ]);

  const searchBackSwipeGesture = usePanGesture({
    enabled: phoneOverlaySearch && searchOpen,
    activeOffsetX: 20,
    failOffsetX: -12,
    failOffsetY: [-18, 18],
    onDeactivate: (event) => {
      if (!event.canceled && (event.translationX >= 48 || event.velocityX > 360)) {
        runOnJS(closeSearch)(false);
      }
    },
  });

  const searchFieldWrapAnimatedStyle = useAnimatedStyle(() => {
    const p = searchProgress.value;
    return {
      opacity: interpolate(p, [0.05, 0.48, 1], [0, 0.9, 1]),
      transform: reduceMotion
        ? []
        : [
            { translateY: interpolate(p, [0, 1], [-2, 0]) },
            { scaleX: interpolate(p, [0, 1], [0.96, 1]) },
          ],
    };
  }, [reduceMotion]);

  const searchCloseAnimatedStyle = useAnimatedStyle(() => {
    const p = searchProgress.value;
    return {
      opacity: interpolate(p, [0.25, 0.85, 1], [0, 0.95, 1]),
      transform: reduceMotion ? [] : [{ scale: interpolate(p, [0.25, 1], [0.78, 1]) }],
    };
  }, [reduceMotion]);

  const searchResultsAnimatedStyle = useAnimatedStyle(() => {
    const p = searchProgress.value;
    return {
      opacity: interpolate(p, [0.14, 0.82, 1], [0, 0.92, 1]),
      transform: reduceMotion ? [] : [{ translateY: interpolate(p, [0, 1], [-12, 0]) }],
    };
  }, [reduceMotion]);
  const showMenu = showControls && !searching && !filterState.historyMode;
  const showHeaderMarkRead =
    (!bots || filterState.historyMode) &&
    shouldShowSessionCenterHeaderMarkRead({
      showControls,
      searching,
      historyMode: filterState.historyMode,
      groupingMode: activeGroupingMode,
      unreadCount: model.counts.unreadCount,
    });
  const headerMarkReadAction: AppBarPillAction | undefined = showHeaderMarkRead
    ? {
        label: t("Mark read", "一键已读"),
        accessibilityLabel: t(
          `Mark ${model.counts.unreadCount} unread as read`,
          `一键已读（${model.counts.unreadCount} 条未读）`,
        ),
        icon: "checkmark.circle",
        onPress: handleMarkAllUnreadRead,
      }
    : undefined;
  const menu: AppBarMenu = {
    title: t("More actions", "更多操作"),
    icon: "ellipsis",
    items: [
      {
        id: "history",
        title: t("All Sessions", "所有会话"),
        icon: "clock",
        onPress: () => openAllSessionsTab(),
      },
      {
        id: "manage",
        title: t("Manage Projects", "管理项目"),
        icon: "slider.horizontal.3",
        onPress: () => navigation.navigate("SettingsProjectOverview"),
      },
      {
        id: "add",
        title: t("Add Project", "添加项目"),
        icon: "folder.badge.plus",
        onPress: () => navigation.navigate("AddProject"),
      },
    ],
  };
  const phoneMenu: AppBarMenu = {
    title: t("More actions", "更多操作"),
    icon: "ellipsis",
    items: [
      {
        id: "new-session",
        title: t("New session", "新建会话"),
        icon: "plus",
        onPress: () => {
          props.onDismiss?.();
          startNewTask();
        },
      },
      ...(viewingPhoneTasks
        ? []
        : [
            {
              id: "tasks",
              title: labels.tasks,
              icon: "calendar.badge.clock" as const,
              onPress: () => handleSelectGroupingMode("tasks"),
            },
          ]),
      ...menu.items,
      {
        id: "environments",
        title: t("Environments", "运行环境"),
        icon: "desktopcomputer",
        onPress: openEnvironments,
      },
      {
        id: "settings",
        title: t("Settings", "设置"),
        icon: "gearshape",
        onPress: openQuickSettingsDrawer,
      },
    ],
  };
  const barControls = {
    headerPillAction: headerMarkReadAction,
    menus: showMenu ? [menu] : undefined,
    search:
      Platform.OS === "android" && showControls
        ? {
            active: searching,
            value: filterState.searchQuery,
            onChangeText: changeSearch,
            placeholder: searchLabel,
            onOpen: openSearch,
            onClose: closeSearch,
          }
        : undefined,
    actions:
      Platform.OS !== "android" && !searching
        ? [
            {
              accessibilityLabel: searchLabel,
              icon: "magnifyingglass" as const,
              onPress: openSearch,
            },
          ]
        : undefined,
  };
  const workspaceHeader =
    embedded && Platform.OS === "android" ? (
      <AppBar
        title={t("Botvis, Sessions", "Botvis, 会话")}
        titleContent={<BotsHeaderControls mode="sessions" onOpenEnvironments={openEnvironments} />}
        {...barControls}
      />
    ) : props.Toolbar ? (
      <props.Toolbar
        sessionControls={{
          menu: showMenu ? menu : undefined,
          search:
            showControls && !searching ? { label: searchLabel, onPress: openSearch } : undefined,
          markRead: headerMarkReadAction,
        }}
      />
    ) : null;

  const tabBarTopPadding =
    embedded && Platform.OS !== "android" && barOverlap > 0 ? barOverlap + 4 : undefined;

  const swipeTabs: ReadonlyArray<SessionCenterSwipeTabItem> = MOBILE_SESSION_CENTER_GROUPS.map(
    (id) => {
      const badge = id === "recent" ? recentBadge : null;
      const summary = badge ? formatSessionCenterCountsSummary(badge.counts, t) : null;
      return {
        id,
        label: labels[id],
        accessibilityLabel: summary ? `${labels[id]}, ${summary}` : labels[id],
        badge: badge
          ? {
              text: badge.text,
              color: SESSION_CENTER_TAB_BADGE_COLORS[badge.tone],
            }
          : null,
      };
    },
  );

  const topTabsHeader = (
    <>
      {!embedded && !phone ? (
        <AppBar
          {...barControls}
          title={
            filterState.historyMode
              ? t("All Sessions", "所有会话")
              : t("Session Center", "会话中心")
          }
          onBack={() => {
            if (searching) {
              closeSearch();
              return;
            }
            if (filterState.historyMode && !props.initialHistoryMode) {
              exitAllSessions();
              return;
            }
            if (navigation.canGoBack()) navigation.goBack();
            else navigation.dispatch(StackActions.replace("Home"));
          }}
          hideBottomBorder
        />
      ) : null}
      {(searching && Platform.OS === "android" && !phone) ||
      (phoneOverlaySearch && searching) ||
      (!searching && !filterState.historyMode && !viewingPhoneTasks) ? null : (
        <View
          className="px-2 pt-1"
          style={tabBarTopPadding !== undefined ? { paddingTop: tabBarTopPadding } : undefined}
        >
          {searching ? (
            <View className="flex-row items-center">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Close search", "关闭搜索")}
                onPress={() => closeSearch()}
                style={{ width: MIN_TOUCH, height: MIN_TOUCH }}
                className="items-center justify-center rounded-lg active:bg-subtle"
              >
                <SymbolView name="chevron.left" size={18} tintColorClassName="accent-icon" />
              </Pressable>
              <SearchField
                inputRef={searchInputRef}
                autoFocus={searchOpen}
                value={filterState.searchQuery}
                onChangeText={changeSearch}
                placeholder={searchLabel}
                accessibilityLabel={searchLabel}
                clearAccessibilityLabel={t("Clear search", "清空搜索")}
              />
            </View>
          ) : viewingPhoneTasks ? (
            <View className="flex-row items-center justify-between gap-2">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Back", "返回")}
                onPress={exitPhoneTasks}
                style={{ minHeight: MIN_TOUCH }}
                className="flex-row items-center gap-1 rounded-lg px-2 active:bg-subtle"
              >
                <SymbolView name="chevron.left" size={14} tintColorClassName="accent-icon" />
                <Text textRole="caption" className="font-t3-semibold text-foreground">
                  {t("Back", "返回")}
                </Text>
              </Pressable>
              <View className="flex-row items-center gap-1.5">
                <Text textRole="footnote" className="font-t3-bold text-foreground">
                  {labels.tasks}
                </Text>
                {model.schedules.length > 0 ? (
                  <View className="rounded-full bg-subtle px-2 py-0.5">
                    <Text textRole="micro" className="tabular-nums text-foreground-muted">
                      {model.schedules.length}
                    </Text>
                  </View>
                ) : null}
              </View>
              <View style={{ width: 64 }} />
            </View>
          ) : (
            <View className="flex-row items-center justify-between gap-2">
              {embedded || !props.initialHistoryMode ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("Back", "返回")}
                  onPress={exitAllSessions}
                  style={{ minHeight: MIN_TOUCH }}
                  className="flex-row items-center gap-1 rounded-lg px-2 active:bg-subtle"
                >
                  <SymbolView name="chevron.left" size={14} tintColorClassName="accent-icon" />
                  <Text textRole="caption" className="font-t3-semibold text-foreground">
                    {t("Back", "返回")}
                  </Text>
                </Pressable>
              ) : (
                <View style={{ width: 64 }} />
              )}
              <View className="flex-row items-center gap-1.5">
                <Text textRole="footnote" className="font-t3-bold text-foreground">
                  {t("All Sessions", "所有会话")}
                </Text>
                <View className="rounded-full bg-subtle px-2 py-0.5">
                  <Text textRole="micro" className="tabular-nums text-foreground-muted">
                    {allSessionsPage.totalItems}
                  </Text>
                </View>
              </View>
              <View style={{ width: 64 }} />
            </View>
          )}
        </View>
      )}
    </>
  );

  if ((embedded || phone) && !model.primaryEnv.hasConnections) {
    const emptyBody = (
      <ScrollView
        className="flex-1 bg-screen"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          paddingBottom: bottomClearance + 12,
        }}
      >
        <DemoFirstUseHero
          tab="sessions"
          onAddEnvironment={() => openSettings(navigation, "SettingsEnvironmentNew")}
          onExploreDemo={() => enableBotvisDemoMode()}
        />
      </ScrollView>
    );
    return (
      <View className="flex-1 bg-screen">
        {phone ? (
          <View className="p-4">
            <BotsHeaderControls onOpenEnvironments={openEnvironments} />
          </View>
        ) : (
          workspaceHeader
        )}
        {embedded ? <ScreenContent surface="screen">{emptyBody}</ScreenContent> : emptyBody}
      </View>
    );
  }

  const statusFilterPills = [
    {
      id: "attention",
      label: t(`Action ${model.counts.attentionCount}`, `待我处理 ${model.counts.attentionCount}`),
    },
    {
      id: "running",
      label: t(`Running ${model.counts.runningCount}`, `运行中 ${model.counts.runningCount}`),
    },
    {
      id: "unread",
      label: t(`Unread ${model.counts.unreadCount}`, `未读 ${model.counts.unreadCount}`),
    },
  ] as const;

  const renderFilters = (mode: "history" | "recent" | "project") => {
    const isHistory = mode === "history";
    const isActiveTab = !isHistory && activeGroupingMode === mode;
    const effectiveStatusFilter = isActiveTab ? filterState.statusFilter : "all";
    const effectiveSourceFilter = isActiveTab || isHistory ? filterState.sourceFilter : "all";
    const effectiveActiveStatusPill =
      statusFilterPills.find((pill) => pill.id === effectiveStatusFilter) ?? null;

    if (mode === "recent") {
      if (!effectiveActiveStatusPill) return null;
      return (
        <View className="flex-row items-center gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: true }}
            onPress={() => {
              clearRetainedLabels();
              updateFilter({ statusFilter: "all" });
            }}
            style={{ minHeight: 34 }}
            className="flex-row items-center gap-1.5 rounded-full bg-foreground px-3"
          >
            <Text textRole="caption" className="font-t3-medium tabular-nums text-background">
              {effectiveActiveStatusPill.label}
            </Text>
            <SymbolView name="xmark" size={10} tintColorClassName="accent-background" />
          </Pressable>
        </View>
      );
    }
    const showStatus =
      effectiveStatusFilter !== "all" ||
      model.counts.attentionCount + model.counts.runningCount + model.counts.unreadCount > 0;
    const showSource = mode !== "project" || isHistory;
    if (!showStatus && !showSource) return null;
    return (
      <View className="gap-1.5">
        {!isHistory ? (
          showStatus ? (
            <ScrollView
              horizontal
              nestedScrollEnabled
              showsHorizontalScrollIndicator={false}
              style={{ flexGrow: 0 }}
              contentContainerClassName="gap-1.5"
            >
              {statusFilterPills.map((pill) => {
                const active = effectiveStatusFilter === pill.id;
                return (
                  <Pressable
                    key={pill.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      clearRetainedLabels();
                      updateFilter({ statusFilter: active ? "all" : pill.id });
                    }}
                    style={{ minHeight: 36 }}
                    className={cn(
                      "justify-center rounded-full px-3",
                      active ? "bg-foreground" : "bg-subtle",
                    )}
                  >
                    <Text
                      textRole="caption"
                      className={cn(
                        "font-t3-medium tabular-nums",
                        active ? "text-background" : "text-foreground-muted",
                      )}
                    >
                      {pill.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null
        ) : (
          <View className="gap-2">
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ flexGrow: 0 }}
              contentContainerClassName="gap-1.5"
            >
              {(
                [
                  {
                    id: "all",
                    label: t(
                      `All ${allSessionsPage.counts.all}`,
                      `全部 ${allSessionsPage.counts.all}`,
                    ),
                  },
                  {
                    id: "attention",
                    label: t(
                      `Action ${allSessionsPage.counts.attention}`,
                      `待处理 ${allSessionsPage.counts.attention}`,
                    ),
                  },
                  {
                    id: "running",
                    label: t(
                      `Running ${allSessionsPage.counts.running}`,
                      `运行中 ${allSessionsPage.counts.running}`,
                    ),
                  },
                  {
                    id: "unread",
                    label: t(
                      `Unread ${allSessionsPage.counts.unread}`,
                      `未读 ${allSessionsPage.counts.unread}`,
                    ),
                  },
                  {
                    id: "waiting",
                    label: t(
                      `Queued ${allSessionsPage.counts.waiting}`,
                      `排队中 ${allSessionsPage.counts.waiting}`,
                    ),
                  },
                  {
                    id: "idle",
                    label: t(
                      `Read ${allSessionsPage.counts.idle}`,
                      `已读 ${allSessionsPage.counts.idle}`,
                    ),
                  },
                ] as ReadonlyArray<{
                  readonly id: AllSessionsStatusFilter;
                  readonly label: string;
                }>
              ).map((pill) => {
                const active = filterState.historyStatusFilter === pill.id;
                return (
                  <Pressable
                    key={pill.id}
                    accessibilityRole="button"
                    onPress={() => updateFilter({ historyStatusFilter: pill.id, historyPage: 1 })}
                    style={{ minHeight: 34 }}
                    className={cn(
                      "justify-center rounded-full px-3",
                      active ? "bg-foreground" : "bg-subtle",
                    )}
                  >
                    <Text
                      textRole="caption"
                      className={cn(
                        "tabular-nums",
                        active ? "font-t3-bold text-background" : "text-foreground-muted",
                      )}
                    >
                      {pill.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            {/* Time range + Owner + Archive + Sort */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ flexGrow: 0 }}
              contentContainerClassName="gap-1.5"
            >
              {(["all", "1d", "3d", "7d", "30d"] as ReadonlyArray<AllSessionsTimeRange>).map(
                (range) => {
                  const active = filterState.historyTimeRange === range;
                  return (
                    <Pressable
                      key={range}
                      accessibilityRole="button"
                      onPress={() => updateFilter({ historyTimeRange: range, historyPage: 1 })}
                      style={{ minHeight: 34 }}
                      className={cn(
                        "justify-center rounded-full px-2.5",
                        active ? "bg-foreground" : "bg-subtle",
                      )}
                    >
                      <Text
                        textRole="micro"
                        className={
                          active ? "font-t3-bold text-background" : "text-foreground-muted"
                        }
                      >
                        {range === "all"
                          ? t("All time", "全部时间")
                          : range === "1d"
                            ? t("1d", "近 1 天")
                            : range === "3d"
                              ? t("3d", "近 3 天")
                              : range === "7d"
                                ? t("7d", "近 7 天")
                                : t("30d", "近 30 天")}
                      </Text>
                    </Pressable>
                  );
                },
              )}
              {(
                [
                  { id: "active", label: t("Active", "仅活跃") },
                  { id: "all", label: t("With archived", "含归档") },
                  { id: "archived", label: t("Archived", "仅归档") },
                ] as ReadonlyArray<{ readonly id: AllSessionsArchiveMode; readonly label: string }>
              ).map((opt) => {
                const active = filterState.historyArchiveMode === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    accessibilityRole="button"
                    onPress={() =>
                      updateFilter({
                        historyArchiveMode: opt.id,
                        includeArchived: opt.id !== "active",
                        historyPage: 1,
                      })
                    }
                    style={{ minHeight: 34 }}
                    className={cn(
                      "justify-center rounded-full border px-2.5",
                      active ? "border-primary/50 bg-primary/10" : "border-border-subtle bg-card",
                    )}
                  >
                    <Text textRole="micro" className="text-foreground">
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  const order: ReadonlyArray<AllSessionsSortBy> = [
                    "activity_desc",
                    "activity_asc",
                    "visited_desc",
                    "title_asc",
                  ];
                  const nextSort =
                    order[(order.indexOf(filterState.historySortBy) + 1) % order.length] ??
                    "activity_desc";
                  updateFilter({ historySortBy: nextSort, historyPage: 1 });
                }}
                style={{ minHeight: 34 }}
                className="justify-center rounded-full border border-border-subtle bg-card px-2.5"
              >
                <Text textRole="micro" className="text-foreground">
                  {filterState.historySortBy === "activity_desc"
                    ? t("Sort: Latest", "排序：最近动态")
                    : filterState.historySortBy === "activity_asc"
                      ? t("Sort: Oldest", "排序：最早动态")
                      : filterState.historySortBy === "visited_desc"
                        ? t("Sort: Viewed", "排序：最近看过")
                        : t("Sort: Title", "排序：标题")}
                </Text>
              </Pressable>
            </ScrollView>

            {/* Owner + Project + Bot filter chips */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ flexGrow: 0 }}
              contentContainerClassName="gap-1.5"
            >
              {(
                [
                  { id: "all", label: t("All owners", "全部归属") },
                  { id: "bot", label: t("Bot", "Bot 会话") },
                  { id: "project", label: t("Project", "项目会话") },
                  { id: "task", label: t("Task", "任务") },
                  { id: "schedule", label: t("Schedule", "定时") },
                ] as ReadonlyArray<{ readonly id: AllSessionsOwnerFilter; readonly label: string }>
              ).map((owner) => {
                const active = filterState.historyOwnerFilter === owner.id;
                return (
                  <Pressable
                    key={owner.id}
                    accessibilityRole="button"
                    onPress={() => updateFilter({ historyOwnerFilter: owner.id, historyPage: 1 })}
                    style={{ minHeight: 30 }}
                    className={cn(
                      "justify-center rounded-lg px-2.5",
                      active ? "bg-primary/15" : "bg-subtle/70",
                    )}
                  >
                    <Text
                      textRole="micro"
                      className={
                        active ? "font-t3-bold text-primary-text" : "text-foreground-muted"
                      }
                    >
                      {owner.label}
                    </Text>
                  </Pressable>
                );
              })}

              {filterState.historyProjectScope !== "all" ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => updateFilter({ historyProjectScope: "all", historyPage: 1 })}
                  style={{ minHeight: 30 }}
                  className="justify-center rounded-lg border border-primary/40 bg-primary/10 px-2.5"
                >
                  <Text textRole="micro" className="font-t3-medium text-primary-text">
                    {filterState.historyProjectScope === "cross"
                      ? t("Cross-project ×", "跨项目 ×")
                      : t("No project ×", "无项目 ×")}
                  </Text>
                </Pressable>
              ) : null}

              {filterState.historyProjectKey ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => updateFilter({ historyProjectKey: "", historyPage: 1 })}
                  style={{ minHeight: 30 }}
                  className="justify-center rounded-lg border border-primary/40 bg-primary/10 px-2.5"
                >
                  <Text textRole="micro" className="font-t3-medium text-primary-text">
                    {`${t("Project", "项目")}: ${model.projects.find((p) => p.projectKey === filterState.historyProjectKey)?.name ?? filterState.historyProjectKey} ×`}
                  </Text>
                </Pressable>
              ) : model.projects.length > 0 ? (
                model.projects.map((proj) => (
                  <Pressable
                    key={proj.projectKey}
                    accessibilityRole="button"
                    onPress={() =>
                      updateFilter({
                        historyProjectKey: proj.projectKey,
                        historyProjectScope: "all",
                        historyPage: 1,
                      })
                    }
                    style={{ minHeight: 30 }}
                    className="justify-center rounded-lg border border-border-subtle bg-card px-2.5"
                  >
                    <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
                      {proj.name}
                    </Text>
                  </Pressable>
                ))
              ) : null}

              {filterState.historyBotId ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => updateFilter({ historyBotId: "", historyPage: 1 })}
                  style={{ minHeight: 30 }}
                  className="justify-center rounded-lg border border-primary/40 bg-primary/10 px-2.5"
                >
                  <Text textRole="micro" className="font-t3-medium text-primary-text">
                    {t(
                      `Bot: ${model.bots.find((b) => b.id === filterState.historyBotId)?.name ?? filterState.historyBotId} ×`,
                      `Bot：${model.bots.find((b) => b.id === filterState.historyBotId)?.name ?? filterState.historyBotId} ×`,
                    )}
                  </Text>
                </Pressable>
              ) : null}
            </ScrollView>
          </View>
        )}

        {showSource ? (
          <ScrollView
            horizontal
            nestedScrollEnabled
            showsHorizontalScrollIndicator={false}
            style={{ flexGrow: 0 }}
            contentContainerClassName="gap-1.5"
          >
            {(
              [
                { id: "all", label: t("All", "全部") },
                { id: "chat", label: t("Chats", "对话") },
                { id: "task", label: t("Tasks", "任务") },
                { id: "schedule", label: t("Schedules", "定时") },
              ] as const
            ).map((src) => {
              const active = effectiveSourceFilter === src.id;
              return (
                <Pressable
                  key={src.id}
                  accessibilityRole="button"
                  onPress={() => {
                    clearRetainedLabels();
                    updateFilter({ sourceFilter: src.id });
                  }}
                  style={{ minHeight: 32 }}
                  className={cn(
                    "justify-center rounded-lg px-2.5",
                    active ? "bg-primary/15" : "bg-transparent",
                  )}
                >
                  <Text
                    textRole="micro"
                    className={active ? "font-t3-bold text-primary-text" : "text-foreground-muted"}
                  >
                    {src.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}
      </View>
    );
  };

  const pageScrollContentStyle = {
    gap: 6,
    paddingHorizontal: 8,
    paddingTop: 4,
    paddingBottom: bottomClearance,
    flexGrow: 1,
  } as const;

  const offlineBanner = !model.primaryEnv.isConnected ? (
    <View className="flex-row items-center gap-2 rounded-xl border border-adaptive-amber-500-a12-a16 bg-adaptive-amber-500-a12-a16 px-3 py-2">
      <SymbolView name="wifi.slash" size={14} tintColorClassName="accent-adaptive-amber-700-400" />
      <Text textRole="caption" className="text-adaptive-amber-700-300">
        {t("Offline · Showing last known sessions", "已离线 · 显示上次会话列表")}
      </Text>
    </View>
  ) : null;

  const recentHasStatusFilter =
    activeGroupingMode === "recent" && filterState.statusFilter !== "all";
  const projectHasActiveFilter = activeGroupingMode === "project" && hasActiveFilter;

  const renderSearchResults = () => {
    const query = filterState.searchQuery.trim().toLowerCase();
    const matches = (value: string) => value.toLowerCase().includes(query);
    const botsFound = query
      ? model.bots.filter(
          (bot) =>
            bot.enabled !== false &&
            (matches(bot.name) ||
              matches(bot.description ?? "") ||
              matches(bot.customRoleLabel ?? "")),
        )
      : [];
    const projectsFound = query
      ? model.projects.filter(
          (project) => !project.archived && (matches(project.name) || matches(project.path ?? "")),
        )
      : [];
    const tasksFound = query
      ? model.schedules.filter((task) => matches(task.kind === "bot" ? task.name : task.title))
      : [];
    const results = query
      ? (() => {
          const seen = new Set<string>();
          const merged: Array<{
            readonly item: SessionCenterItem;
            readonly snippet: string;
            readonly messageId: string | null;
          }> = [];
          for (const hit of threadSearch.matches) {
            const key = `${hit.environmentId}:${hit.threadId}`;
            if (seen.has(key)) continue;
            const matched = model.items.find(
              (item) => item.environmentId === hit.environmentId && item.threadId === hit.threadId,
            );
            if (!matched) continue;
            seen.add(key);
            merged.push({
              item: matched,
              snippet: normalizeReplyExcerptText(hit.snippet, 260),
              messageId: hit.messageId ?? null,
            });
          }
          for (const item of model.items) {
            const key =
              item.environmentId && item.threadId
                ? `${item.environmentId}:${item.threadId}`
                : item.id;
            if (seen.has(key)) continue;
            const viewed = readLater.recentlyViewedByThreadKey[key];
            const bookmark = readLater.bookmarksByThreadKey[key];
            const preview = readLater.previewByThreadKey[key];
            const replyCandidate =
              preview?.replyText ||
              viewed?.replyText ||
              bookmark?.replyText ||
              item.previewText ||
              "";
            if (
              matches(item.title) ||
              matches(item.botName ?? "") ||
              matches(item.projectName ?? "") ||
              matches(replyCandidate) ||
              matches(bookmark?.replyText ?? "") ||
              matches(viewed?.replyText ?? "")
            ) {
              seen.add(key);
              merged.push({
                item,
                snippet:
                  matches(bookmark?.replyText ?? "") && bookmark
                    ? bookmark.replyText
                    : replyCandidate,
                messageId:
                  matches(bookmark?.replyText ?? "") && bookmark?.messageId
                    ? bookmark.messageId
                    : (viewed?.messageId ?? preview?.messageId ?? null),
              });
            }
          }
          return merged;
        })()
      : (() => {
          const seen = new Set<string>();
          const merged: Array<{
            readonly item: SessionCenterItem;
            readonly snippet: string;
            readonly messageId: string | null;
          }> = [];
          const itemByThreadKey = new Map<string, SessionCenterItem>();
          const itemByConvKey = new Map<string, SessionCenterItem>();
          for (const item of model.items) {
            if (!item.environmentId) continue;
            if (item.threadId) {
              itemByThreadKey.set(`${item.environmentId}:${item.threadId}`, item);
            }
            if (item.conversationId) {
              itemByConvKey.set(`${item.environmentId}:${item.conversationId}`, item);
            }
          }
          for (const entry of scopedRecentlyViewed) {
            const matched =
              itemByThreadKey.get(`${entry.environmentId}:${entry.threadId}`) ??
              (entry.conversationId !== null
                ? itemByConvKey.get(`${entry.environmentId}:${entry.conversationId}`)
                : undefined);
            const synthetic: SessionCenterItem = matched ?? {
              id: `past:${entry.threadKey}`,
              sourceKind: "chat",
              ownerKind: entry.botId ? "bot" : "project",
              title: entry.title,
              subtitle: entry.replyText,
              status: "idle",
              pendingActionCount: 0,
              hasChatSession: true,
              environmentId: entry.environmentId,
              environmentLabel: null,
              projectId: entry.projectId,
              projectKey:
                entry.projectId && entry.environmentId
                  ? `${entry.environmentId}:${entry.projectId}`
                  : null,
              projectName: entry.projectName,
              projectPath: null,
              linkedProjectKeys: [],
              isCrossProject: false,
              botId: entry.botId,
              botName: entry.botName,
              conversationId: entry.conversationId,
              threadId: entry.threadId,
              taskId: null,
              parentTaskId: null,
              scheduleId: null,
              scheduleName: null,
              occurrenceId: null,
              startedAt: null,
              scheduledAt: null,
              lastActivityAt: entry.viewedAt,
              lastVisitedAt: entry.viewedAt,
              isCurrent: false,
              isSilent: false,
              isArchived: false,
              isOffline: false,
              previewText: entry.replyText,
            };
            const key = `${entry.environmentId}:${entry.threadId}`;
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push({
              item: synthetic,
              snippet: entry.replyText || matched?.previewText || "",
              messageId: entry.messageId,
            });
          }
          for (const item of recentSections.recentRead) {
            const key =
              item.environmentId && item.threadId
                ? `${item.environmentId}:${item.threadId}`
                : item.id;
            if (seen.has(key)) continue;
            seen.add(key);
            const preview = readLater.previewByThreadKey[key];
            merged.push({
              item,
              snippet: preview?.replyText || item.previewText || "",
              messageId: preview?.messageId ?? null,
            });
          }
          return merged;
        })();
    return (
      <ScrollView
        className="flex-1 px-3"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={pageScrollContentStyle}
      >
        {botsFound.map((bot) => (
          <Pressable
            key={bot.id}
            className="min-h-12 flex-row items-center gap-2"
            accessibilityRole="button"
            onPress={async () => {
              try {
                const target = await openLatestOrCreateBotConversation(bot);
                if (target) enterThread(target.environmentId, target.threadId);
              } catch {
                Dialog.alert(
                  t("Could not open conversation", "无法打开对话"),
                  t("Check connection and try again.", "请检查连接后重试。"),
                );
              }
            }}
          >
            <BotvisMobileBotAvatar
              botId={bot.id}
              avatar={bot.avatar}
              size={26}
              storeApp={isStoreInstalledAiApp(bot)}
            />
            <Text numberOfLines={1} className="shrink text-foreground">
              {bot.name}
            </Text>
            {isStoreInstalledAiApp(bot) ? <StoreSourceLabel /> : null}
            <Text textRole="caption" className="text-foreground-muted">
              {t("Bot", "Bot")}
            </Text>
          </Pressable>
        ))}
        {projectsFound.map((project) => (
          <View key={project.projectKey} className="min-h-12 flex-row items-center">
            <Pressable
              accessibilityRole="button"
              className="min-h-12 min-w-0 flex-1 flex-row items-center gap-2 active:opacity-70"
              onPress={() => openAllSessionsTab({ projectKey: project.projectKey })}
            >
              <SessionProjectIcon project={project} size={22} />
              <View className="min-w-0 flex-1">
                <Text className="text-foreground" numberOfLines={1}>
                  {project.name}
                </Text>
                <Text numberOfLines={1} textRole="caption" className="text-foreground-muted">
                  {compressBreadcrumbPath(project.path, 3)}
                </Text>
              </View>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("New project session", "新建项目会话")}
              className="size-12 items-center justify-center active:opacity-70"
              onPress={() => openProjectDraft(project)}
            >
              <SymbolView name="plus" size={18} tintColorClassName="accent-icon" />
            </Pressable>
          </View>
        ))}
        {tasksFound.map((task) => (
          <Pressable
            accessibilityRole="button"
            key={task.key}
            className="min-h-12 flex-row items-center gap-2"
            onPress={() => {
              Keyboard.dismiss();
              navigation.navigate("ScheduleDetail", {
                kind: task.kind,
                scheduleId: task.id,
                environmentId: task.environmentId,
              });
            }}
          >
            <SymbolView name="calendar.badge.clock" size={20} tintColorClassName="accent-icon" />
            <Text className="flex-1 text-foreground">
              {task.kind === "bot" ? task.name : task.title}
            </Text>
            <Text textRole="caption" className="text-foreground-muted">
              {t("Schedule", "定时")}
            </Text>
          </Pressable>
        ))}
        {results.length ? (
          <Text textRole="caption" className="py-2 text-foreground-muted">
            {query
              ? threadSearch.isPending
                ? t("Searching replies...", "正在搜索回复...")
                : t("Sessions & replies", "会话与回复")
              : t("Recently viewed", "最近看过")}
          </Text>
        ) : null}
        {results.slice(0, query || searchOpen ? 50 : 14).map(({ item, snippet, messageId }) => {
          const threadKey =
            item.environmentId && item.threadId
              ? `${item.environmentId}:${item.threadId}`
              : item.id;
          const isSaved = savedThreadKeys.has(threadKey);
          const identity = model.identityFor(item);
          const metaParts = [
            item.botName,
            item.projectName,
            item.status === "unread"
              ? t("Unread", "未读")
              : item.status === "running"
                ? t("Running", "运行中")
                : item.status === "attention"
                  ? t("Action", "待处理")
                  : null,
          ].filter(Boolean);
          const matchClip = query && snippet ? clipSearchMatchSnippet(snippet, query, 120) : null;
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              onPress={() => {
                Keyboard.dismiss();
                if (messageId && item.environmentId && item.threadId) {
                  requestThreadMessageJump(threadKey, MessageId.make(messageId));
                }
                void handleSelectItem(item);
              }}
              onLongPress={() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                handleLongPressItem(item);
              }}
              delayLongPress={320}
              className="mb-1.5 flex-row items-start gap-2.5 rounded-xl bg-card px-2.5 py-2.5 active:opacity-75"
            >
              <View className="mt-0.5 size-7 shrink-0 items-center justify-center rounded-lg bg-subtle">
                {identity?.bot ? (
                  <BotvisMobileBotAvatar
                    botId={identity.bot.id}
                    avatar={identity.bot.avatar}
                    size={24}
                    storeApp={isStoreInstalledAiApp(identity.bot)}
                  />
                ) : identity?.project ? (
                  <SessionProjectIcon project={identity.project} size={20} />
                ) : (
                  <SymbolView
                    name="bubble.left.and.bubble.right"
                    size={14}
                    tintColorClassName="accent-icon"
                  />
                )}
              </View>
              <View className="min-w-0 flex-1">
                <View className="flex-row items-center gap-1.5">
                  <Text
                    numberOfLines={1}
                    className="min-w-0 flex-1 text-[14px] font-t3-semibold text-foreground"
                  >
                    {item.title}
                  </Text>
                  {isSaved ? (
                    <SymbolView
                      name="bookmark.fill"
                      size={12}
                      tintColorClassName="accent-primary"
                    />
                  ) : null}
                  <Text textRole="micro" className="shrink-0 tabular-nums text-foreground-tertiary">
                    {formatCompactRelativeTime(item.lastActivityAt, locale)}
                  </Text>
                </View>
                {metaParts.length > 0 ? (
                  <Text numberOfLines={1} textRole="micro" className="mt-0.5 text-foreground-muted">
                    {metaParts.join(" · ")}
                  </Text>
                ) : null}
                <Text
                  numberOfLines={2}
                  className="mt-1 text-[12.5px] leading-[18px] text-foreground/85"
                >
                  {snippet ? (
                    matchClip ? (
                      <>
                        <Text className="text-[11px] font-t3-semibold text-foreground-muted">
                          AI{" "}
                        </Text>
                        {matchClip.prefixEllipsis ? "…" : ""}
                        {matchClip.before}
                        <Text className="bg-adaptive-amber-500-a12-a16 font-t3-semibold text-adaptive-amber-700-300">
                          {matchClip.match}
                        </Text>
                        {matchClip.after}
                      </>
                    ) : (
                      <>
                        <Text className="text-[11px] font-t3-semibold text-foreground-muted">
                          AI{" "}
                        </Text>
                        {snippet}
                      </>
                    )
                  ) : (
                    t("No AI reply yet", "暂无 AI 回复")
                  )}
                </Text>
              </View>
            </Pressable>
          );
        })}
        {results.length > 50 && (query || searchOpen) ? (
          <Pressable
            className="min-h-12 justify-center"
            onPress={() => {
              Keyboard.dismiss();
              searchOpenRef.current = false;
              setSearchOpen(false);
              setSearchMounted(false);
              searchProgress.set(0);
              updateFilter({ historyMode: true, historyPage: 1 });
            }}
          >
            <Text className="text-primary">{t("All Sessions", "所有会话")}</Text>
          </Pressable>
        ) : null}
        {!results.length && !tasksFound.length && !botsFound.length && !projectsFound.length ? (
          <Text className="py-8 text-center text-foreground-muted">
            {t("No matching sessions.", "没有符合当前筛选条件的会话。")}
          </Text>
        ) : null}
      </ScrollView>
    );
  };
  const renderRecentPage = () => (
    <ScrollView
      ref={recentScrollRef}
      nestedScrollEnabled={!phone}
      style={{ flex: 1 }}
      className="flex-1"
      contentContainerStyle={pageScrollContentStyle}
      refreshControl={
        <RefreshControl refreshing={manualRefreshing} onRefresh={handleManualRefresh} />
      }
      onScroll={(event) => {
        const y = event.nativeEvent.contentOffset.y;
        if (phone ? activePhoneTab === "recent" : activeGroupingMode === "recent") {
          setPersistedMobileSessionCenterScrollOffset(y);
        }
      }}
      scrollEventThrottle={120}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
    >
      {renderFilters("recent")}
      {offlineBanner}
      {(
        [
          {
            key: "attention",
            title: t("Needs action", "待我处理"),
            dotClassName: "bg-adaptive-amber-700-400",
            filterId: "attention" as const,
            items: recentSections.attention,
          },
          {
            key: "running",
            title: t("Running", "运行中"),
            dotClassName: "bg-adaptive-sky-600-400",
            filterId: "running" as const,
            items: recentSections.running,
          },
          {
            key: "unread",
            title: t("Unread", "未读"),
            dotClassName: "bg-adaptive-emerald-600-400",
            filterId: "unread" as const,
            items: recentSections.unread,
          },
          {
            key: "waiting",
            title: t("Queued", "排队中"),
            dotClassName: "bg-foreground-tertiary",
            filterId: null,
            items: recentSections.waiting,
          },
          {
            key: "read",
            title: t("Recently viewed", "最近看过"),
            dotClassName: "bg-foreground-tertiary",
            filterId: null,
            items: recentSections.recentRead,
          },
        ] as const
      ).map((section) => {
        if (section.items.length === 0) return null;
        const grouped = groupActiveTasksWithParents(section.items, model.parentTaskMetaById);
        const isFilterable = section.filterId !== null;
        const isSelectedFilter =
          activeGroupingMode === "recent" &&
          section.filterId !== null &&
          filterState.statusFilter === section.filterId;
        const countLabel =
          section.key === "read" && recentSections.totalReadCount > recentSections.recentRead.length
            ? `${recentSections.recentRead.length} / ${recentSections.totalReadCount}`
            : section.key === "unread"
              ? String(section.items.filter((item) => item.stickySettledLabel !== "read").length)
              : section.key === "running"
                ? String(
                    section.items.filter((item) => item.stickySettledLabel !== "completed").length,
                  )
                : String(section.items.length);
        return (
          <View key={section.key} className="gap-1">
            <Pressable
              accessibilityRole={isFilterable ? "button" : undefined}
              disabled={!isFilterable}
              onPress={() => {
                if (!section.filterId) return;
                void Haptics.selectionAsync();
                clearRetainedLabels();
                updateFilter({
                  statusFilter: isSelectedFilter ? "all" : section.filterId,
                });
              }}
              className="flex-row items-center gap-1.5 px-1 py-0.5 active:opacity-70"
            >
              <View className={cn("size-1.5 rounded-full", section.dotClassName)} />
              <Text
                textRole="caption"
                className={cn(
                  "font-t3-semibold",
                  isSelectedFilter ? "text-foreground" : "text-foreground-secondary",
                )}
              >
                {section.title}
              </Text>
              <Text textRole="micro" className="tabular-nums text-foreground-tertiary">
                {countLabel}
              </Text>
            </Pressable>
            {grouped.map((entry) =>
              entry.kind === "item" ? (
                <SessionRow
                  identityFor={model.identityFor}
                  key={entry.item.id}
                  item={entry.item}
                  locale={locale}
                  t={t}
                  onPress={(target) => void handleSelectItem(target)}
                  onLongPress={handleLongPressItem}
                />
              ) : (
                <View key={entry.parentTaskId} className="gap-1 rounded-lg bg-subtle/40 p-1.5">
                  <Text textRole="micro" className="font-t3-semibold text-foreground-muted">
                    {entry.title}
                  </Text>
                  {entry.independentParentItem ? (
                    <SessionRow
                      identityFor={model.identityFor}
                      item={entry.independentParentItem}
                      locale={locale}
                      t={t}
                      onPress={(target) => void handleSelectItem(target)}
                      onLongPress={handleLongPressItem}
                    />
                  ) : null}
                  {entry.children.map((child) => (
                    <SessionRow
                      identityFor={model.identityFor}
                      key={child.id}
                      item={child}
                      locale={locale}
                      t={t}
                      onPress={(target) => void handleSelectItem(target)}
                      onLongPress={handleLongPressItem}
                    />
                  ))}
                </View>
              ),
            )}
            {section.key === "read" && recentSections.hiddenReadCount > 0 ? (
              <BucketFooterActions
                canExpandMoreInPlace={recentSections.canExpandMoreInPlace}
                hiddenCount={recentSections.hiddenReadCount}
                showViewAll={
                  !recentSections.canExpandMoreInPlace ||
                  recentSections.totalReadCount > SESSION_CENTER_RECENT_READ_MAX_LIMIT
                }
                viewAllLabel={t(
                  `View all ${recentSections.totalReadCount}`,
                  `查看全部 ${recentSections.totalReadCount} 条`,
                )}
                onExpandMore={() => updateFilter({ expandedRead: true })}
                onViewAll={() => openAllSessionsTab()}
                t={t}
              />
            ) : null}
          </View>
        );
      })}
      {recentFilteredItems.length === 0 ? (
        <View className="items-center py-12">
          <Text textRole="footnote" className="text-foreground-muted">
            {recentHasStatusFilter
              ? t("No matching sessions.", "没有符合当前筛选条件的会话。")
              : t("No active sessions right now.", "当前暂无活跃会话。")}
          </Text>
        </View>
      ) : null}
    </ScrollView>
  );
  const renderProjectPage = () => (
    <ScrollView
      ref={projectScrollRef}
      nestedScrollEnabled={!phone}
      style={{ flex: 1 }}
      className="flex-1"
      contentContainerStyle={pageScrollContentStyle}
      refreshControl={
        <RefreshControl refreshing={manualRefreshing} onRefresh={handleManualRefresh} />
      }
      onScroll={(event) => {
        const y = event.nativeEvent.contentOffset.y;
        if (phone ? activePhoneTab === "project" : activeGroupingMode === "project") {
          setPersistedMobileSessionCenterScrollOffset(y);
        }
      }}
      scrollEventThrottle={120}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
    >
      {renderFilters("project")}
      {offlineBanner}
      <View className="gap-1">
        {projectGrouping.projectBuckets.map((bucket) =>
          renderProjectRow(bucket.project, bucket.items, {
            isDuplicateTitle: bucket.isDuplicateTitle,
            hasActiveFilter: projectHasActiveFilter,
          }),
        )}
        {projectGrouping.crossProjectItems.length > 0
          ? (() => {
              const capped = capSessionCenterBucketItems(projectGrouping.crossProjectItems, {
                expanded: expandedBucketKeys.has("proj-cross"),
              });
              return (
                <View className="gap-1 pt-1">
                  <Text textRole="caption" className="px-1 font-t3-semibold text-foreground-muted">
                    {t("Cross-project", "跨项目")} · {projectGrouping.crossProjectItems.length}
                  </Text>
                  {capped.visibleItems.map((item) => (
                    <SessionRow
                      identityFor={model.identityFor}
                      key={item.id}
                      item={item}
                      locale={locale}
                      t={t}
                      onPress={(target) => void handleSelectItem(target)}
                      onLongPress={handleLongPressItem}
                    />
                  ))}
                  <BucketFooterActions
                    canExpandMoreInPlace={capped.canExpandMoreInPlace}
                    hiddenCount={capped.hiddenCount}
                    showViewAll={
                      capped.cappedCount > 0 ||
                      (!capped.canExpandMoreInPlace && capped.hiddenCount > 0)
                    }
                    viewAllLabel={t(
                      `View all ${capped.totalCount}`,
                      `查看全部 ${capped.totalCount} 条`,
                    )}
                    onExpandMore={() => toggleBucketExpanded("proj-cross")}
                    onViewAll={() => openAllSessionsTab({ projectScope: "cross" })}
                    t={t}
                  />
                </View>
              );
            })()
          : null}
        {projectGrouping.noProjectItems.length > 0
          ? (() => {
              const capped = capSessionCenterBucketItems(projectGrouping.noProjectItems, {
                expanded: expandedBucketKeys.has("proj-none"),
              });
              return (
                <View className="gap-1 pt-1">
                  <Text textRole="caption" className="px-1 font-t3-semibold text-foreground-muted">
                    {t("Sessions without project", "无项目会话")} ·{" "}
                    {projectGrouping.noProjectItems.length}
                  </Text>
                  {capped.visibleItems.map((item) => (
                    <SessionRow
                      identityFor={model.identityFor}
                      key={item.id}
                      item={item}
                      locale={locale}
                      t={t}
                      onPress={(target) => void handleSelectItem(target)}
                      onLongPress={handleLongPressItem}
                    />
                  ))}
                  <BucketFooterActions
                    canExpandMoreInPlace={capped.canExpandMoreInPlace}
                    hiddenCount={capped.hiddenCount}
                    showViewAll={
                      capped.cappedCount > 0 ||
                      (!capped.canExpandMoreInPlace && capped.hiddenCount > 0)
                    }
                    viewAllLabel={t(
                      `View all ${capped.totalCount}`,
                      `查看全部 ${capped.totalCount} 条`,
                    )}
                    onExpandMore={() => toggleBucketExpanded("proj-none")}
                    onViewAll={() => openAllSessionsTab({ projectScope: "none" })}
                    t={t}
                  />
                </View>
              );
            })()
          : null}
        {projectGrouping.emptyProjects.length > 0 ? (
          <View className="gap-1 pt-1">
            <Pressable
              accessibilityRole="button"
              onPress={() => updateFilter({ showEmptyProjects: !filterState.showEmptyProjects })}
              style={{ minHeight: MIN_TOUCH }}
              className="flex-row items-center gap-2 rounded-xl border border-dashed border-border-subtle px-3"
            >
              <SymbolView
                name={filterState.showEmptyProjects ? "chevron.down" : "chevron.right"}
                size={12}
                tintColorClassName="accent-icon-muted"
              />
              <Text textRole="caption" className="text-foreground-muted">
                {t(
                  `Projects without sessions (${projectGrouping.emptyProjects.length})`,
                  `暂无会话的项目（${projectGrouping.emptyProjects.length}）`,
                )}
              </Text>
            </Pressable>
            {filterState.showEmptyProjects
              ? projectGrouping.emptyProjects.map((proj) =>
                  renderProjectRow(proj, [], {
                    isDuplicateTitle: projectGrouping.duplicateTitleKeys.has(proj.projectKey),
                    hasActiveFilter: projectHasActiveFilter,
                  }),
                )
              : null}
          </View>
        ) : null}
        {projectGrouping.unlinkedBotItems.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => openAllSessionsTab({ owner: "bot", projectScope: "none" })}
            style={{ minHeight: MIN_TOUCH }}
            className="mt-1 flex-row items-center gap-2 rounded-lg bg-card px-2 py-1.5 active:bg-subtle"
          >
            <View className="size-8 items-center justify-center rounded-lg bg-subtle">
              <SymbolView name="robot" size={15} tintColorClassName="accent-icon" />
            </View>
            <View className="min-w-0 flex-1 gap-0.5">
              <Text
                textRole="footnote"
                numberOfLines={1}
                className="font-t3-semibold text-foreground"
              >
                {t(
                  `Bot sessions without project (${projectGrouping.unlinkedBotItems.length})`,
                  `未关联项目的 Bot 会话（${projectGrouping.unlinkedBotItems.length}）`,
                )}
              </Text>
              <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
                {t("View in All Sessions", "前往「所有会话」查看")}
              </Text>
            </View>
            <View className="flex-row items-center gap-0.5">
              <Text textRole="caption" className="font-t3-medium text-primary-text">
                {t("View all", "查看全部")}
              </Text>
              <SymbolView name="chevron.right" size={12} tintColorClassName="accent-primary-text" />
            </View>
          </Pressable>
        ) : null}
        {projectGrouping.projectBuckets.length === 0 &&
        projectGrouping.crossProjectItems.length === 0 &&
        projectGrouping.noProjectItems.length === 0 &&
        projectGrouping.emptyProjects.length === 0 &&
        projectGrouping.unlinkedBotItems.length === 0 ? (
          <View className="items-center py-12">
            <Text textRole="footnote" className="text-foreground-muted">
              {projectHasActiveFilter
                ? t("No matching project sessions.", "没有符合当前筛选条件的项目会话。")
                : t("No project sessions yet.", "当前暂无项目会话。")}
            </Text>
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
  const mainBody = (
    <View
      onTouchStart={() => {
        resume.current = null;
      }}
      collapsable={false}
      style={{ flex: 1 }}
      className="flex-1 bg-screen"
    >
      <Reanimated.View
        collapsable={false}
        pointerEvents={searchOpen ? "none" : "auto"}
        style={[{ flex: 1 }, phone ? phoneBodyAnimatedStyle : undefined]}
      >
        {phone && !(filterState.historyMode && searching) ? (
          <View className="border-b border-border-subtle px-3 py-1.5">
            <View className="flex-row items-center gap-2">
              <Pressable
                testID="botvis-quick-settings-trigger"
                accessibilityRole="button"
                accessibilityLabel={t("Open Botvis quick settings", "打开 Botvis 快捷设置侧边栏")}
                accessibilityHint={t("Opens the quick settings sidebar", "展开常用设置快捷侧边栏")}
                hitSlop={{ top: 6, bottom: 6, left: 6, right: 4 }}
                onPress={() => {
                  void Haptics.selectionAsync();
                  openQuickSettingsDrawer();
                }}
                className="relative size-9 shrink-0 items-center justify-center rounded-xl active:opacity-70"
              >
                <BotvisLogoMark size={24} />
                <View
                  pointerEvents="none"
                  className={cn(
                    "absolute right-0.5 bottom-0.5 size-2.5 rounded-full border-2 border-screen",
                    model.primaryEnv.isConnected
                      ? "bg-emerald-500"
                      : model.primaryEnv.isConnecting
                        ? "bg-amber-500"
                        : "bg-foreground-tertiary",
                  )}
                />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={searchLabel}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                onPress={openSearch}
                className="h-10 min-w-0 flex-1 flex-row items-center justify-between gap-2 rounded-full border border-border-subtle/70 bg-subtle/85 px-3.5 active:opacity-75"
              >
                <Text
                  textRole="footnote"
                  numberOfLines={1}
                  className="min-w-0 shrink text-foreground-muted"
                >
                  {t("Search chats, Bots...", "搜索会话、Bot、项目")}
                </Text>
                <SymbolView
                  name="magnifyingglass"
                  size={15}
                  tintColorClassName="accent-icon-muted"
                />
              </Pressable>
              <View className="flex-row items-center">
                {headerMarkReadAction ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={headerMarkReadAction.accessibilityLabel}
                    hitSlop={4}
                    onPress={headerMarkReadAction.onPress}
                    className="size-9 shrink-0 items-center justify-center rounded-full active:bg-subtle"
                  >
                    <SymbolView
                      name="checkmark.circle"
                      size={18}
                      tintColorClassName="accent-icon"
                    />
                  </Pressable>
                ) : null}
                {showMenu ? <SessionMenu menu={phoneMenu} compact /> : null}
              </View>
            </View>
            {!searching &&
            (firstRunningSession !== null ||
              (totalPendingTriageCount > 0 && model.primaryEnv.environmentId !== null)) ? (
              <View className="mt-2 gap-1.5">
                {totalPendingTriageCount > 0 && model.primaryEnv.environmentId !== null ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t(
                      `Quick triage ${totalPendingTriageCount} pending items`,
                      `快速清理 ${totalPendingTriageCount} 项待处理`,
                    )}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setTriageOpen(true);
                    }}
                    className="min-h-9 flex-row items-center gap-2 rounded-xl border border-amber-500/35 bg-adaptive-amber-500-a12-a16 px-3 py-1.5 active:opacity-80"
                  >
                    <View className="size-2 shrink-0 rounded-full bg-adaptive-amber-700-400" />
                    <Text
                      textRole="caption"
                      numberOfLines={1}
                      className="min-w-0 flex-1 font-t3-semibold text-adaptive-amber-700-300"
                    >
                      {t(
                        `${totalPendingTriageCount} pending · Quick triage`,
                        `待处理 ${totalPendingTriageCount} 项 · 快速连清`,
                      )}
                    </Text>
                    <SymbolView
                      name="chevron.right"
                      size={11}
                      tintColorClassName="accent-adaptive-amber-700-400"
                    />
                  </Pressable>
                ) : null}
                {firstRunningSession !== null ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t(
                      `Jump to running session ${firstRunningSession.title}`,
                      `直达运行中会话 ${firstRunningSession.title}`,
                    )}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      void handleSelectItem(firstRunningSession);
                    }}
                    className="min-h-9 flex-row items-center gap-2 rounded-xl border border-sky-500/30 bg-adaptive-sky-500-a12-a16 px-3 py-1.5 active:opacity-80"
                  >
                    <BreathingStatusDot size={6} dotClassName="bg-adaptive-sky-600-400" />
                    <Text
                      textRole="caption"
                      numberOfLines={1}
                      className="min-w-0 flex-1 font-t3-medium text-adaptive-sky-700-300"
                    >
                      {recentSections.running.length > 1
                        ? t(
                            `Running (${recentSections.running.length}) · ${firstRunningSession.title}`,
                            `运行中 (${recentSections.running.length}) · ${firstRunningSession.title}`,
                          )
                        : t(
                            `Running · ${firstRunningSession.title}`,
                            `运行中 · ${firstRunningSession.title}`,
                          )}
                    </Text>
                    <SymbolView
                      name="arrow.up.right"
                      size={11}
                      tintColorClassName="accent-adaptive-sky-600-400"
                    />
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}
        {topTabsHeader}
        {filterState.historyMode ? (
          <ScrollView
            ref={historyScrollRef}
            style={{ flex: 1 }}
            className="flex-1"
            contentContainerStyle={pageScrollContentStyle}
            onScroll={(event) => {
              setPersistedMobileSessionCenterScrollOffset(event.nativeEvent.contentOffset.y);
            }}
            scrollEventThrottle={120}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
          >
            {renderFilters("history")}
            {offlineBanner}
            {allSessionsPage.items.length === 0 ? (
              <View className="items-center gap-3 py-12">
                <Text textRole="footnote" className="text-foreground-muted">
                  {t("No matching sessions or records.", "未找到匹配的会话或执行记录。")}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() =>
                    updateFilter({
                      searchQuery: "",
                      sourceFilter: "all",
                      historyStatusFilter: "all",
                      historyOwnerFilter: "all",
                      historyProjectScope: "all",
                      historyProjectKey: "",
                      historyBotId: "",
                      historyTimeRange: "all",
                      historyArchiveMode: "active",
                      includeArchived: false,
                      historyPage: 1,
                    })
                  }
                  style={{ minHeight: MIN_TOUCH }}
                  className="justify-center rounded-xl border border-border-subtle bg-card px-4"
                >
                  <Text textRole="footnote" className="font-t3-medium text-foreground">
                    {t("Clear filters", "清除筛选")}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <View className="gap-1">
                <View className="flex-row items-center justify-between px-1">
                  <Text textRole="micro" className="tabular-nums text-foreground-muted">
                    {t(
                      `${allSessionsPage.startIndex}–${allSessionsPage.endIndex} of ${allSessionsPage.totalItems}`,
                      `第 ${allSessionsPage.startIndex}–${allSessionsPage.endIndex} 条，共 ${allSessionsPage.totalItems} 条`,
                    )}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      const idx = ALL_SESSIONS_PAGE_SIZE_OPTIONS.indexOf(
                        filterState.historyPageSize as (typeof ALL_SESSIONS_PAGE_SIZE_OPTIONS)[number],
                      );
                      const nextSize =
                        ALL_SESSIONS_PAGE_SIZE_OPTIONS[
                          (idx + 1) % ALL_SESSIONS_PAGE_SIZE_OPTIONS.length
                        ] ?? 20;
                      updateFilter({ historyPageSize: nextSize, historyPage: 1 });
                    }}
                    className="rounded-md bg-subtle px-2 py-1"
                  >
                    <Text textRole="micro" className="tabular-nums text-foreground-muted">
                      {t(
                        `${filterState.historyPageSize}/page`,
                        `${filterState.historyPageSize} 条/页`,
                      )}
                    </Text>
                  </Pressable>
                </View>

                {allSessionsPage.items.map((item) => (
                  <SessionRow
                    identityFor={model.identityFor}
                    key={item.id}
                    item={item}
                    locale={locale}
                    t={t}
                    onPress={(target) => void handleSelectItem(target)}
                    onLongPress={handleLongPressItem}
                  />
                ))}

                {/* Pagination Controls */}
                <View className="flex-row items-center justify-between gap-2 pt-2">
                  <Pressable
                    accessibilityRole="button"
                    disabled={!allSessionsPage.hasPrevPage}
                    onPress={() => {
                      updateFilter({ historyPage: Math.max(1, allSessionsPage.page - 1) });
                      historyScrollRef.current?.scrollTo({ y: 0, animated: true });
                    }}
                    style={{ minHeight: MIN_TOUCH }}
                    className={cn(
                      "flex-1 items-center justify-center rounded-xl border border-border-subtle bg-card px-3",
                      !allSessionsPage.hasPrevPage && "opacity-40",
                    )}
                  >
                    <Text textRole="caption" className="font-t3-medium text-foreground">
                      {t("Previous", "上一页")}
                    </Text>
                  </Pressable>
                  <Text textRole="caption" className="px-2 tabular-nums text-foreground-muted">
                    {`${allSessionsPage.page} / ${allSessionsPage.totalPages}`}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    disabled={!allSessionsPage.hasNextPage}
                    onPress={() => {
                      updateFilter({
                        historyPage: Math.min(allSessionsPage.totalPages, allSessionsPage.page + 1),
                      });
                      historyScrollRef.current?.scrollTo({ y: 0, animated: true });
                    }}
                    style={{ minHeight: MIN_TOUCH }}
                    className={cn(
                      "flex-1 items-center justify-center rounded-xl border border-border-subtle bg-card px-3",
                      !allSessionsPage.hasNextPage && "opacity-40",
                    )}
                  >
                    <Text textRole="caption" className="font-t3-medium text-foreground">
                      {t("Next", "下一页")}
                    </Text>
                  </Pressable>
                </View>
              </View>
            )}
          </ScrollView>
        ) : phone && viewingSavedLater ? (
          <View className="flex-1">
            <View className="flex-row items-center gap-2 border-b border-border-subtle px-2 py-1.5">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Back to Recent", "返回最近")}
                onPress={() => {
                  setViewingSavedLater(false);
                  clearRetainedLabels();
                }}
                className="size-10 items-center justify-center rounded-full active:opacity-70"
              >
                <SymbolView name="chevron.left" size={18} tintColorClassName="accent-icon" />
              </Pressable>
              <Text textRole="headline" className="flex-1 font-t3-semibold text-foreground">
                {t("Read later", "稍后看")} {scopedBookmarks.length}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Search sessions", "全局搜索")}
                onPress={openSearch}
                className="size-10 items-center justify-center rounded-full active:opacity-70"
              >
                <SymbolView name="magnifyingglass" size={17} tintColorClassName="accent-icon" />
              </Pressable>
            </View>
            <ScrollView
              className="flex-1 px-3 pt-2"
              contentContainerStyle={pageScrollContentStyle}
              keyboardShouldPersistTaps="handled"
            >
              {scopedBookmarks.length === 0 ? (
                <View className="items-center gap-2 px-4 py-12">
                  <SymbolView name="bookmark" size={24} tintColorClassName="accent-icon-muted" />
                  <Text className="text-center text-sm font-t3-medium text-foreground">
                    {t("No replies saved for later", "还没有留待稍后看的回复")}
                  </Text>
                  <Text textRole="caption" className="text-center text-foreground-muted">
                    {t(
                      "Tap Read later below the chat composer so you can handle urgent tasks first.",
                      "在聊天框下方点「稍后看」，就可以先去忙别的事了。",
                    )}
                  </Text>
                </View>
              ) : (
                scopedBookmarks.map((bookmark) => {
                  const matched = model.items.find(
                    (item) =>
                      item.environmentId === bookmark.environmentId &&
                      (item.threadId === bookmark.threadId ||
                        (bookmark.conversationId !== null &&
                          item.conversationId === bookmark.conversationId)),
                  );
                  const hasNewer = hasNewerReplyThanBookmark(bookmark, {
                    lastCompletedAt: matched?.lastActivityAt ?? null,
                  });
                  return (
                    <Pressable
                      key={bookmark.id}
                      accessibilityRole="button"
                      onPress={() => openSavedBookmark(bookmark)}
                      className="mb-1.5 flex-row items-start gap-2.5 rounded-xl bg-card px-2.5 py-2.5 active:opacity-75"
                    >
                      <View className="mt-0.5 size-7 shrink-0 items-center justify-center rounded-lg bg-primary/12">
                        <SymbolView
                          name="bookmark.fill"
                          size={14}
                          tintColorClassName="accent-primary"
                        />
                      </View>
                      <View className="min-w-0 flex-1">
                        <View className="flex-row items-center gap-1.5">
                          <Text
                            numberOfLines={1}
                            className="min-w-0 flex-1 text-[14px] font-t3-semibold text-foreground"
                          >
                            {bookmark.title}
                          </Text>
                          <Text
                            textRole="micro"
                            className="shrink-0 tabular-nums text-foreground-tertiary"
                          >
                            {formatCompactRelativeTime(bookmark.savedAt, locale)}
                          </Text>
                        </View>
                        <Text
                          numberOfLines={1}
                          textRole="micro"
                          className="mt-0.5 text-foreground-muted"
                        >
                          {hasNewer ? (
                            <Text className="font-t3-semibold text-primary">
                              {matched?.status === "unread"
                                ? t("New reply · ", "另有新回复 · ")
                                : t("Earlier reply · ", "之前的回复 · ")}
                            </Text>
                          ) : null}
                          {[bookmark.botName, bookmark.projectName].filter(Boolean).join(" · ")}
                        </Text>
                        <Text
                          numberOfLines={2}
                          className="mt-1 text-[12.5px] leading-[18px] text-foreground/85"
                        >
                          <Text className="text-[11px] font-t3-semibold text-foreground-muted">
                            AI{" "}
                          </Text>
                          {bookmark.replyText}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })
              )}
            </ScrollView>
          </View>
        ) : phone && viewingPhoneTasks ? (
          <SchedulesTabScreen
            active={isActiveScreen}
            embeddedSearchQuery={activeGroupingMode === "tasks" ? filterState.searchQuery : ""}
            embeddedScrollToTopRef={tasksScrollToTopRef}
          />
        ) : phone ? (
          <PhoneSidebarTabDeck
            activeTab={activePhoneTab}
            reduceMotion={reduceMotion}
            renderPage={(tab, tabActive) => {
              if (tab === "bots") {
                return (
                  <BotsTabScreen
                    compact
                    active={isActiveScreen && tabActive}
                    currentThread={current}
                    onSelectThread={enterThread}
                  />
                );
              }
              if (tab === "recent") {
                return renderRecentPage();
              }
              return renderProjectPage();
            }}
          />
        ) : (
          <SessionCenterSwipePager
            compact={false}
            tabs={swipeTabs}
            activeGroup={activeGroupingMode}
            showTabBar={!searching}
            scrollEnabled={!searching}
            tabBarTopPadding={tabBarTopPadding}
            onSelectGroup={handleSelectGroupingMode}
            onReselectActiveGroup={handleReselectActiveGroup}
            renderPage={(group) => {
              if (group === "recent") {
                return renderRecentPage();
              }
              if (group === "project") {
                return renderProjectPage();
              }
              return (
                <SchedulesTabScreen
                  active={isActiveScreen}
                  embeddedSearchQuery={
                    activeGroupingMode === "tasks" ? filterState.searchQuery : ""
                  }
                  embeddedScrollToTopRef={tasksScrollToTopRef}
                />
              );
            }}
          />
        )}

        {phone ? (
          <View className="relative">
            {bottomSwipeHint !== "idle" ? (
              <View
                pointerEvents="none"
                style={{ zIndex: 30, elevation: 6 }}
                className="absolute -top-9 left-1/2 -translate-x-1/2 rounded-xl border border-border bg-card px-3 py-1.5 shadow-md"
              >
                <Text textRole="caption" className="font-t3-medium text-foreground">
                  {bottomSwipeHint === "clear-release"
                    ? t("Release to mark all read", "松开消除未读")
                    : bottomSwipeHint === "clear-pull"
                      ? t("Drag up to mark all read", "上滑消除未读")
                      : bottomSwipeHint === "search-release"
                        ? t("Release to search", "松开搜索")
                        : t("Swipe up to search", "上滑搜索")}
                </Text>
              </View>
            ) : null}
            <GestureDetector gesture={bottomSwipeSearchGesture}>
              <Reanimated.View>
                {!filterState.historyMode &&
                !viewingPhoneTasks &&
                !viewingSavedLater &&
                activePhoneTab === "recent" ? (
                  <View className="flex-row items-center justify-between border-t border-border-subtle px-2">
                    <Pressable
                      testID="drawer-laterbar-quick-switch"
                      accessibilityRole="button"
                      onPress={() => {
                        void Haptics.selectionAsync().catch(() => {});
                        setQuickSheetCategory("unread");
                        setQuickSheetVisible(true);
                      }}
                      className="min-h-[44px] flex-1 flex-row items-center gap-1.5 px-2 active:opacity-70"
                    >
                      <SymbolView name="list.bullet" size={16} tintColorClassName="accent-icon" />
                      <Text textRole="footnote" className="text-foreground">
                        {t("Quick switch", "快速切换")}
                      </Text>
                    </Pressable>
                    <Pressable
                      testID="drawer-laterbar-read-later"
                      accessibilityRole="button"
                      onPress={() => {
                        void Haptics.selectionAsync().catch(() => {});
                        clearRetainedLabels();
                        setViewingSavedLater(true);
                      }}
                      className="min-h-[44px] flex-1 flex-row items-center justify-end gap-1.5 px-2 active:opacity-70"
                    >
                      <SymbolView
                        name={scopedBookmarks.length > 0 ? "bookmark.fill" : "bookmark"}
                        size={15}
                        tintColorClassName={
                          scopedBookmarks.length > 0 ? "accent-primary" : "accent-icon"
                        }
                      />
                      <Text
                        textRole="footnote"
                        className={cn(
                          scopedBookmarks.length > 0
                            ? "font-t3-semibold text-primary"
                            : "text-foreground",
                        )}
                      >
                        {t("Read later", "稍后看")}
                        {scopedBookmarks.length > 0 ? ` ${scopedBookmarks.length}` : ""}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
                <View
                  className="flex-row items-center border-t border-border-subtle px-2"
                  style={{ paddingBottom: insets.bottom }}
                >
                  {filterState.historyMode || viewingPhoneTasks || viewingSavedLater ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        if (viewingSavedLater) {
                          setViewingSavedLater(false);
                          clearRetainedLabels();
                        } else if (filterState.historyMode) exitAllSessions();
                        else exitPhoneTasks();
                      }}
                      className="min-h-12 flex-1 flex-row items-center gap-1.5 px-2 active:opacity-70"
                    >
                      <SymbolView name="chevron.left" size={15} tintColorClassName="accent-icon" />
                      <Text textRole="footnote" className="font-t3-medium text-foreground">
                        {t("Back to Recent", "返回最近")}
                      </Text>
                    </Pressable>
                  ) : (
                    <View
                      className="relative flex-1 flex-row"
                      onLayout={(event) => {
                        const nextWidth = Math.round(event.nativeEvent.layout.width);
                        if (nextWidth > 0 && nextWidth !== phoneTabBarWidth) {
                          setPhoneTabBarWidth(nextWidth);
                        }
                      }}
                    >
                      <PhoneSidebarSlidingIndicator
                        activeTab={activePhoneTab}
                        tabBarWidth={phoneTabBarWidth}
                        reduceMotion={reduceMotion}
                      />
                      {PHONE_SIDEBAR_TABS.map((id) => {
                        const selected = activePhoneTab === id;
                        const handlePress = () => {
                          if (id === "bots") {
                            if (!selected) {
                              void Haptics.selectionAsync().catch(() => {});
                              clearRetainedLabels();
                              setBots(true);
                            }
                          } else if (selected) {
                            handleReselectActiveGroup();
                          } else {
                            void Haptics.selectionAsync().catch(() => {});
                            handleSelectGroupingMode(id);
                          }
                        };
                        if (id === "recent") {
                          const canClearUnread = canDragClearPhoneRecentBadge({
                            hasBadge: recentBadge !== null,
                            unreadCount: model.counts.unreadCount,
                          });
                          return (
                            <PhoneRecentTabButton
                              key={id}
                              selected={selected}
                              showFallbackIndicator={phoneTabBarWidth === 0}
                              label={labels.recent}
                              badge={
                                recentBadge
                                  ? {
                                      text: recentBadge.text,
                                      color: SESSION_CENTER_TAB_BADGE_COLORS[recentBadge.tone],
                                    }
                                  : null
                              }
                              canClearUnread={canClearUnread}
                              clearHint={t(
                                "Drag upward to mark all unread as read",
                                "按住向上滑动可全部标为已读",
                              )}
                              blockGesture={bottomSwipeSearchGesture}
                              onPress={handlePress}
                              onClearUnread={handleMarkAllUnreadRead}
                              onDragHintChange={setBottomSwipeHint}
                            />
                          );
                        }
                        return (
                          <Pressable
                            key={id}
                            accessibilityRole="tab"
                            accessibilityState={{ selected }}
                            onPress={handlePress}
                            className={cn(
                              "min-h-12 flex-1 flex-row items-center justify-center gap-1 border-t-2 active:opacity-70",
                              selected && phoneTabBarWidth === 0
                                ? "border-primary"
                                : "border-transparent",
                            )}
                          >
                            <Text
                              textRole="footnote"
                              numberOfLines={1}
                              className={
                                selected
                                  ? "font-t3-semibold text-foreground"
                                  : "text-foreground-muted"
                              }
                            >
                              {id === "bots" ? t("Bot", "Bot") : labels[id]}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  )}
                </View>
              </Reanimated.View>
            </GestureDetector>
          </View>
        ) : null}
      </Reanimated.View>
      {phoneOverlaySearch && searchMounted ? (
        <GestureDetector gesture={searchBackSwipeGesture}>
          <Reanimated.View
            pointerEvents={searchOpen ? "auto" : "none"}
            style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          >
            <View className="flex-row items-center gap-2 px-3 pt-1.5 pb-1.5">
              <Reanimated.View
                className="min-w-0 flex-1 flex-row"
                style={searchFieldWrapAnimatedStyle}
              >
                <SearchField
                  inputRef={searchInputRef}
                  autoFocus={false}
                  value={filterState.searchQuery}
                  onChangeText={changeSearch}
                  placeholder={searchLabel}
                  accessibilityLabel={searchLabel}
                  clearAccessibilityLabel={t("Clear search", "清空搜索")}
                />
              </Reanimated.View>
              <Reanimated.View style={searchCloseAnimatedStyle}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("Close search", "关闭搜索")}
                  onPress={() => closeSearch(false)}
                  className="size-11 shrink-0 items-center justify-center rounded-full bg-subtle active:opacity-70"
                >
                  <SymbolView name="xmark" size={16} tintColorClassName="accent-icon" />
                </Pressable>
              </Reanimated.View>
            </View>
            <Reanimated.View className="flex-1" style={searchResultsAnimatedStyle}>
              {renderSearchResults()}
            </Reanimated.View>
          </Reanimated.View>
        </GestureDetector>
      ) : null}
      {/* Unified Pending Inbox Quick Triage Sheet */}
      {model.primaryEnv.environmentId !== null ? (
        <PendingInboxTriageSheet
          visible={triageOpen}
          environmentId={model.primaryEnv.environmentId}
          canOperate={model.primaryEnv.isConnected}
          onClose={() => setTriageOpen(false)}
          onOpenSession={(target, botId) => {
            const envId = model.primaryEnv.environmentId;
            if (!envId) return;
            if (target.kind === "thread") {
              enterThread(String(envId), target.threadId);
              return;
            }
            const conv = model.snapshot.conversations.find((c) => c.id === target.conversationId);
            if (conv) {
              void openExistingConversation(conv).then((opened) => {
                if (opened) enterThread(String(opened.environmentId), String(opened.threadId));
              });
              return;
            }
            const bot = botId ? model.bots.find((b) => b.id === botId) : null;
            if (bot) {
              void openLatestOrCreateBotConversation(bot).then((opened) => {
                if (opened) enterThread(String(opened.environmentId), String(opened.threadId));
              });
            }
          }}
          onMutated={() => {
            refreshOnReturn();
          }}
        />
      ) : null}
      {/* Session Row Long-Press Action Sheet */}
      <Modal
        visible={sessionActionTarget !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setSessionActionTarget(null)}
      >
        <View className="flex-1 justify-end bg-backdrop">
          <Pressable className="flex-1" onPress={() => setSessionActionTarget(null)} />
          <View className="rounded-t-[24px] border-t border-border bg-sheet px-4 pt-4 pb-6">
            <SafeAreaView edges={["bottom"]}>
              {(() => {
                if (!sessionActionTarget) return null;
                const target = sessionActionTarget;
                const threadShell = resolveThreadShellForItem(target);
                return (
                  <View className="gap-2">
                    <View className="px-1 pb-1">
                      <Text
                        textRole="headline"
                        numberOfLines={1}
                        className="font-t3-bold text-foreground"
                      >
                        {target.title}
                      </Text>
                      <Text textRole="micro" className="text-foreground-tertiary">
                        {formatCompactRelativeTime(target.lastActivityAt, locale)}
                      </Text>
                    </View>
                    <View className="overflow-hidden rounded-2xl border border-border-subtle bg-card">
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          setSessionActionTarget(null);
                          void handleSelectItem(target);
                        }}
                        style={{ minHeight: MIN_TOUCH }}
                        className="flex-row items-center gap-3 px-4 active:bg-subtle"
                      >
                        <SymbolView
                          name="arrow.up.right"
                          size={17}
                          tintColorClassName="accent-icon"
                        />
                        <Text textRole="body" className="font-t3-medium text-foreground">
                          {t("Open session", "打开会话")}
                        </Text>
                      </Pressable>
                      {target.status === "unread" ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            const plan = buildSessionCenterOpenItemReadPlan(target);
                            setSessionActionTarget(null);
                            applySessionReadPlan(plan);
                          }}
                          style={{ minHeight: MIN_TOUCH }}
                          className="flex-row items-center gap-3 border-t border-border-subtle px-4 active:bg-subtle"
                        >
                          <SymbolView
                            name="checkmark.circle"
                            size={17}
                            tintColorClassName="accent-icon"
                          />
                          <Text textRole="body" className="font-t3-medium text-foreground">
                            {t("Mark as read", "标为已读")}
                          </Text>
                        </Pressable>
                      ) : null}
                      {threadShell ? (
                        <>
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              setSessionActionTarget(null);
                              void (threadShell.pinnedAt
                                ? threadListActions.unpinThread(threadShell)
                                : threadListActions.pinThread(threadShell));
                            }}
                            style={{ minHeight: MIN_TOUCH }}
                            className="flex-row items-center gap-3 border-t border-border-subtle px-4 active:bg-subtle"
                          >
                            <SymbolView
                              name={threadShell.pinnedAt ? "pin.slash" : "pin"}
                              size={17}
                              tintColorClassName="accent-icon"
                            />
                            <Text textRole="body" className="font-t3-medium text-foreground">
                              {threadShell.pinnedAt
                                ? t("Unpin session", "取消置顶")
                                : t("Pin session", "置顶会话")}
                            </Text>
                          </Pressable>
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              setSessionActionTarget(null);
                              threadListActions.renameThread(threadShell);
                            }}
                            style={{ minHeight: MIN_TOUCH }}
                            className="flex-row items-center gap-3 border-t border-border-subtle px-4 active:bg-subtle"
                          >
                            <SymbolView name="pencil" size={17} tintColorClassName="accent-icon" />
                            <Text textRole="body" className="font-t3-medium text-foreground">
                              {t("Rename", "重命名")}
                            </Text>
                          </Pressable>
                          {!target.isArchived ? (
                            <Pressable
                              accessibilityRole="button"
                              onPress={() => {
                                setSessionActionTarget(null);
                                void threadListActions.archiveThread(threadShell);
                              }}
                              style={{ minHeight: MIN_TOUCH }}
                              className="flex-row items-center gap-3 border-t border-border-subtle px-4 active:bg-subtle"
                            >
                              <SymbolView
                                name="archivebox"
                                size={17}
                                tintColorClassName="accent-icon"
                              />
                              <Text textRole="body" className="font-t3-medium text-foreground">
                                {t("Archive", "归档会话")}
                              </Text>
                            </Pressable>
                          ) : null}
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              setSessionActionTarget(null);
                              threadListActions.confirmDeleteThread(threadShell);
                            }}
                            style={{ minHeight: MIN_TOUCH }}
                            className="flex-row items-center gap-3 border-t border-border-subtle px-4 active:bg-subtle"
                          >
                            <SymbolView
                              name="trash"
                              size={17}
                              tintColorClassName="accent-danger-foreground"
                            />
                            <Text textRole="body" className="font-t3-medium text-danger-foreground">
                              {t("Delete", "删除会话")}
                            </Text>
                          </Pressable>
                        </>
                      ) : null}
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setSessionActionTarget(null)}
                      style={{ minHeight: MIN_TOUCH }}
                      className="items-center justify-center rounded-2xl border border-border-subtle bg-card"
                    >
                      <Text textRole="body" className="text-foreground-muted">
                        {t("Cancel", "取消")}
                      </Text>
                    </Pressable>
                  </View>
                );
              })()}
            </SafeAreaView>
          </View>
        </View>
      </Modal>
      <SessionQuickSwitchSheet
        visible={quickSheetVisible}
        initialCategory={quickSheetCategory}
        quickSwitch={quickSwitch}
        onClose={() => setQuickSheetVisible(false)}
        onSelectSession={(item) => {
          setQuickSheetVisible(false);
          enterThread(String(item.entry.environmentId), String(item.entry.threadId));
        }}
        onSelectSavedBookmark={(bookmark) => {
          setQuickSheetVisible(false);
          openSavedBookmark(bookmark);
        }}
      />
    </View>
  );

  if (!embedded) {
    return (
      <SessionCenterMotionActiveContext value={isActiveScreen}>
        <SavedThreadKeysContext value={savedThreadKeys}>{mainBody}</SavedThreadKeysContext>
      </SessionCenterMotionActiveContext>
    );
  }

  return (
    <SessionCenterMotionActiveContext value={isActiveScreen}>
      <SavedThreadKeysContext value={savedThreadKeys}>
        <View className="flex-1 bg-screen">
          {workspaceHeader}
          <ScreenContent surface="screen">{mainBody}</ScreenContent>
        </View>
      </SavedThreadKeysContext>
    </SessionCenterMotionActiveContext>
  );
}

function PhoneRecentTabButton({
  selected,
  showFallbackIndicator,
  label,
  badge,
  canClearUnread,
  clearHint,
  blockGesture,
  onPress,
  onClearUnread,
  onDragHintChange,
}: {
  readonly selected: boolean;
  readonly showFallbackIndicator: boolean;
  readonly label: string;
  readonly badge: { readonly text: string; readonly color: string } | null;
  readonly canClearUnread: boolean;
  readonly clearHint: string;
  readonly blockGesture: PanGesture;
  readonly onPress: () => void;
  readonly onClearUnread: () => void;
  readonly onDragHintChange: (hint: "idle" | "clear-pull" | "clear-release") => void;
}) {
  const reduceMotion = useReducedMotion();
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const dragProgress = useSharedValue(0);
  const badgeScale = useSharedValue(1);
  const badgeOpacity = useSharedValue(1);
  const armed = useSharedValue(false);

  const triggerArmHaptic = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  };

  const commitClearUnread = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    onClearUnread();
  };

  const dragClearGesture = usePanGesture({
    enabled: canClearUnread,
    // Block the parent bottom-bar swipe-up-to-search gesture while dragging an unread badge upward.
    block: canClearUnread ? blockGesture : undefined,
    activeOffsetY: -10,
    failOffsetY: 8,
    failOffsetX: [-14, 14],
    cancelsTouchesInView: true,
    cancelsJSResponder: true,
    onActivate: () => {
      "worklet";
      armed.set(false);
      badgeOpacity.set(1);
      badgeScale.set(1);
      runOnJS(onDragHintChange)("clear-pull");
    },
    onUpdate: (event) => {
      "worklet";
      const next = computeBadgeDragOffset(event.translationX, event.translationY);
      dragX.set(reduceMotion ? 0 : next.x);
      dragY.set(reduceMotion ? 0 : next.y);
      dragProgress.set(next.progress);
      badgeScale.set(reduceMotion ? 1 : interpolate(next.progress, [0, 1], [1, 1.18]));
      if (-event.translationY >= BADGE_DRAG_CLEAR_THRESHOLD && !armed.get()) {
        armed.set(true);
        runOnJS(triggerArmHaptic)();
        runOnJS(onDragHintChange)("clear-release");
      } else if (-event.translationY < BADGE_DRAG_HYSTERESIS_THRESHOLD && armed.get()) {
        armed.set(false);
        runOnJS(onDragHintChange)("clear-pull");
      }
    },
    onDeactivate: (event) => {
      "worklet";
      const shouldClear = shouldClearUnreadOnBadgeRelease({
        dy: event.translationY,
        velocityY: event.velocityY,
        canceled: event.canceled,
      });
      armed.set(false);
      runOnJS(onDragHintChange)("idle");
      if (shouldClear) {
        runOnJS(commitClearUnread)();
        if (reduceMotion) {
          dragX.set(0);
          dragY.set(0);
          dragProgress.set(0);
          badgeScale.set(1);
          badgeOpacity.set(1);
        } else {
          badgeScale.set(withTiming(1.45, { duration: 130, easing: Easing.out(Easing.cubic) }));
          badgeOpacity.set(
            withTiming(0, { duration: 130, easing: Easing.out(Easing.cubic) }, (done) => {
              if (done) {
                dragX.set(0);
                dragY.set(0);
                dragProgress.set(0);
                badgeScale.set(1);
                badgeOpacity.set(1);
              }
            }),
          );
        }
        return;
      }
      const spring = { damping: 18, stiffness: 320, mass: 0.7 };
      dragX.set(reduceMotion ? 0 : withSpring(0, spring));
      dragY.set(reduceMotion ? 0 : withSpring(0, spring));
      dragProgress.set(reduceMotion ? 0 : withTiming(0, { duration: 150 }));
      badgeScale.set(reduceMotion ? 1 : withSpring(1, spring));
    },
  });

  const floatingBadgeStyle = useAnimatedStyle(() => ({
    opacity: badgeOpacity.value,
    transform: [
      { translateX: dragX.value },
      { translateY: dragY.value },
      { scale: badgeScale.value },
    ],
  }));

  const anchorDotStyle = useAnimatedStyle(() => ({
    opacity: reduceMotion
      ? 0
      : interpolate(dragProgress.value, [0, 0.12, 0.85, 1], [0, 0.42, 0.18, 0]),
    transform: [
      { scale: reduceMotion ? 0.5 : interpolate(dragProgress.value, [0, 1], [0.9, 0.35]) },
    ],
  }));

  return (
    <GestureDetector gesture={dragClearGesture}>
      <Pressable
        testID="phone-sidebar-tab-recent"
        accessibilityRole="tab"
        accessibilityState={{ selected }}
        accessibilityHint={canClearUnread ? clearHint : undefined}
        onPress={onPress}
        className={cn(
          "min-h-12 flex-1 flex-row items-center justify-center gap-1 border-t-2 active:opacity-70",
          selected && showFallbackIndicator ? "border-primary" : "border-transparent",
        )}
      >
        <Text
          textRole="footnote"
          numberOfLines={1}
          className={selected ? "font-t3-semibold text-foreground" : "text-foreground-muted"}
        >
          {label}
        </Text>
        {badge ? (
          <View
            testID="phone-sidebar-recent-badge"
            style={{ zIndex: 20 }}
            className="relative items-center justify-center"
          >
            <Reanimated.View
              pointerEvents="none"
              style={[
                {
                  position: "absolute",
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: badge.color,
                },
                anchorDotStyle,
              ]}
            />
            <Reanimated.View
              style={[{ backgroundColor: badge.color }, floatingBadgeStyle]}
              className="rounded-md px-1"
            >
              <Text textRole="micro" className="font-t3-semibold text-white">
                {badge.text}
              </Text>
            </Reanimated.View>
          </View>
        ) : null}
      </Pressable>
    </GestureDetector>
  );
}

function SessionMenu({
  menu,
  compact = false,
}: {
  readonly menu: AppBarMenu;
  readonly compact?: boolean | undefined;
}) {
  return (
    <Menu
      accessibilityLabel={menu.title}
      actions={menuActionsFromAppBarItems(menu.items)}
      onPressAction={({ nativeEvent }) =>
        findAppBarMenuItem(menu.items, nativeEvent.event)?.onPress()
      }
    >
      <View className={cn("items-center justify-center", compact ? "size-9" : "size-10")}>
        <SymbolView name="ellipsis" size={compact ? 18 : 19} tintColorClassName="accent-icon" />
      </View>
    </Menu>
  );
}
