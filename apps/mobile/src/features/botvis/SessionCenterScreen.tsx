import { ProjectFavicon } from "../../components/ProjectFavicon";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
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
  filterSessionCenterItems,
  formatSessionCenterCountsSummary,
  groupActiveTasksWithParents,
  groupSessionCenterByBot,
  groupSessionCenterByProject,
  isSessionCenterNodeExpanded,
  queryAllSessionsPage,
  resolveSessionCenterBotDefaultExpanded,
  resolveSessionCenterProjectDefaultExpanded,
  resolveSessionCenterProjectExpandKey,
  resolveSessionCenterStatusFilterUpdate,
  resolveSessionCenterTabBadgeDisplay,
  SESSION_CENTER_RECENT_READ_MAX_LIMIT,
  SESSION_CENTER_RECENT_READ_PREVIEW_LIMIT,
  sessionCenterGroups,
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
  type SessionCenterTabBadgeTone,
} from "@t3tools/client-runtime/state/session-center";
import * as Haptics from "expo-haptics";
import {
  type ComponentType,
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Animated,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  type TextInputInstance,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { BreathingStatusDot, useBreathingStatusMotion } from "../../components/BreathingStatusDot";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SearchField } from "../../components/ui/SearchField";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useHardwareBack } from "../../lib/backHandler";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { setComposerDraftText } from "../../state/use-composer-drafts";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";

import { useThreadListActions } from "../home/useThreadListActions";
import {
  useWorkspaceTabScrollToTop,
  useWorkspaceTabs,
} from "../layout/workspace/WorkspaceTabsContext";
import { openSettings } from "../settings/settings-navigation";
import { BotsHeaderControls } from "./BotsHeaderControls";
import { DemoFirstUseHero } from "./DemoFirstUseHero";
import { enableBotvisDemoMode } from "./demoWorkspace";
import { SchedulesTabScreen } from "./SchedulesTabScreen";
import { botvisMobileApi } from "./api";
import { useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import {
  markBotvisMobileBotReadOptimistic,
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

function StatusPill({
  item,
  t,
}: {
  readonly item: SessionCenterItem;
  readonly t: (en: string, zh: string) => string;
}) {
  const isRunning =
    item.stickySettledLabel !== "completed" &&
    item.stickySettledLabel !== "read" &&
    item.status === "running";
  const { animated, pillOpacity } = useBreathingStatusMotion(isRunning);

  if (item.stickySettledLabel === "completed") {
    return (
      <View className="rounded-full bg-subtle px-2 py-0.5">
        <Text textRole="micro" className="text-foreground-muted">
          {t("Done", "已完成")}
        </Text>
      </View>
    );
  }
  if (item.stickySettledLabel === "read") {
    return (
      <View className="rounded-full bg-subtle px-2 py-0.5">
        <Text textRole="micro" className="text-foreground-muted">
          {t("Read", "已读")}
        </Text>
      </View>
    );
  }
  if (item.status === "attention") {
    return (
      <View className="flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-2 py-0.5">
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
        <View className="flex-row items-center gap-1 rounded-full bg-adaptive-sky-500-a12-a16 px-2 py-0.5">
          <BreathingStatusDot size={6} dotClassName="bg-adaptive-sky-600-400" />
          <Text textRole="micro" className="font-t3-medium text-adaptive-sky-700-300">
            {t("Running", "处理中")}
          </Text>
        </View>
      </Animated.View>
    );
  }
  if (item.status === "unread") {
    return (
      <View className="flex-row items-center gap-1 rounded-full bg-adaptive-emerald-500-a12-a16 px-2 py-0.5">
        <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
        <Text textRole="micro" className="font-t3-medium text-adaptive-emerald-700-300">
          {t("Unread", "未读")}
        </Text>
      </View>
    );
  }
  if (item.status === "waiting") {
    return (
      <View className="rounded-full bg-subtle px-2 py-0.5">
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
          <Text textRole="caption" className="font-t3-medium text-primary-text">
            {viewAllLabel}
          </Text>
          <SymbolView name="chevron.right" size={11} tintColorClassName="accent-primary-text" />
        </Pressable>
      ) : null}
    </View>
  );
}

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
  const identity = identityFor(item);
  const metaParts: string[] = [];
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
      className={
        compact
          ? "flex-row items-center gap-2 rounded-lg px-2 active:bg-subtle"
          : "flex-row items-center gap-2 rounded-lg bg-card px-2 py-1.5 active:bg-subtle"
      }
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
}

export function SessionCenterScreen(props: {
  readonly Toolbar?: ComponentType<{ sessionControls: SessionToolbarControls }>;
  readonly embedded?: boolean | undefined;
  readonly initialStatusFilter?: SessionCenterStatusFilter | undefined;
  readonly initialGroupingMode?: SessionCenterGroupingMode | undefined;
  readonly initialHistoryMode?: boolean | undefined;
}) {
  const embedded = props.embedded === true;
  const navigation = useNavigation<any>();
  const isFocused = useIsFocused();
  const workspace = useWorkspaceTabs();

  const barOverlap = useBarOverlap();
  const isTabActive = embedded ? (workspace ? workspace.isTabActive("threads") : true) : true;
  const isActiveScreen = isFocused && isTabActive;
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const searchInputRef = useRef<TextInputInstance>(null);
  const hasFocusedOnceRef = useRef(false);
  const { openExistingConversation, startNewBotConversation } = useOpenBotConversation();
  const threadListActions = useThreadListActions();
  const visitThreadCommand = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const model = useMobileSessionCenter({ active: isActiveScreen });
  const { refreshOnReturn } = model;

  useWorkspaceTabScrollToTop("threads", () => {
    if (embedded) {
      scrollRef.current?.scrollTo({ y: 0, animated: true });
    }
  });

  useFocusEffect(
    useCallback(() => {
      if (!isTabActive) return;
      if (hasFocusedOnceRef.current) {
        refreshOnReturn();
      } else {
        hasFocusedOnceRef.current = true;
      }
    }, [isTabActive, refreshOnReturn]),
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
          ? { groupingMode: props.initialGroupingMode }
          : {}),
        ...(props.initialHistoryMode !== undefined
          ? { historyMode: props.initialHistoryMode }
          : {}),
      };
    });
  const filterState = embedded ? externalFilterState : standaloneFilterState;
  const [searchOpen, setSearchOpen] = useState(false);
  const viewingTasks = !filterState.historyMode && filterState.groupingMode === "tasks";
  const searching = searchOpen || filterState.searchQuery.length > 0;
  const [retainedIds, setRetainedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [projectActionTarget, setProjectActionTarget] = useState<{
    readonly project: MobileSessionCenterProjectEntry;
    readonly ownerBotId?: string | null;
  } | null>(null);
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

  const handleLongPressItem = useCallback((item: SessionCenterItem) => {
    setSessionActionTarget(item);
  }, []);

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
      setPersistedMobileSessionCenterState(next);
      return next;
    });
  };

  const changeSearch = (searchQuery: string) => {
    setRetainedIds(new Set());
    updateFilter({ searchQuery, historyPage: 1 });
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  const closeSearch = () => {
    setSearchOpen(false);
    if (filterState.searchQuery) changeSearch("");
  };

  const exitAllSessions = () => {
    setRetainedIds(new Set());
    updateFilter({ historyMode: false, searchQuery: "" });
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  useHardwareBack(
    isActiveScreen && (searching || (filterState.historyMode && !props.initialHistoryMode)),
    () => {
      if (searching) closeSearch();
      else exitAllSessions();
      return true;
    },
  );

  const openAllSessionsTab = (preset?: {
    readonly projectKey?: string | undefined;
    readonly projectScope?: AllSessionsProjectScope | undefined;
    readonly botId?: string | undefined;
    readonly owner?: AllSessionsOwnerFilter | undefined;
  }) => {
    setSearchOpen(false);
    setRetainedIds(new Set());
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
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  const hasActiveFilter =
    filterState.statusFilter !== "all" ||
    filterState.sourceFilter !== "all" ||
    filterState.searchQuery.trim().length > 0;

  const [historyAnchorMs] = useState(() => Date.now());

  const filteredItems = useMemo(() => {
    if (filterState.historyMode || filterState.groupingMode === "tasks") {
      return [] as SessionCenterItem[];
    }
    const base = filterSessionCenterItems(model.items, {
      groupingMode: filterState.groupingMode,
      statusFilter: filterState.statusFilter,
      sourceFilter: filterState.sourceFilter,
      query: filterState.searchQuery,
      includeArchived: false,
    });
    return applyStickyReadRetention({
      filteredItems: base,
      allItemsById: model.itemsById,
      retainedIds,
      statusFilter: filterState.statusFilter,
    });
  }, [
    filterState.groupingMode,
    filterState.historyMode,
    filterState.searchQuery,
    filterState.sourceFilter,
    filterState.statusFilter,
    model.items,
    model.itemsById,
    retainedIds,
  ]);

  const recentSections = useMemo(
    () =>
      !filterState.historyMode && filterState.groupingMode === "recent"
        ? buildRecentSessionCenterSections(filteredItems, {
            readLimit: SESSION_CENTER_RECENT_READ_PREVIEW_LIMIT,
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
    [filteredItems, filterState.expandedRead, filterState.groupingMode, filterState.historyMode],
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
      !filterState.historyMode && filterState.groupingMode === "project"
        ? groupSessionCenterByProject({
            items: filteredItems,
            projects: model.projects,
            hasActiveFilter:
              filterState.statusFilter !== "all" || filterState.sourceFilter !== "all",
            query: filterState.searchQuery,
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
      filteredItems,
      filterState.groupingMode,
      filterState.historyMode,
      filterState.searchQuery,
      filterState.sourceFilter,
      filterState.statusFilter,
      model.projects,
    ],
  );

  const botGrouping = useMemo(
    () =>
      !filterState.historyMode && filterState.groupingMode === "bot"
        ? groupSessionCenterByBot({
            items: filteredItems,
            bots: model.bots,
            botLayout: model.botLayout,
            pinnedBotIds: model.pinnedBotIds,
            projects: model.projects,
            hasActiveFilter:
              filterState.statusFilter !== "all" || filterState.sourceFilter !== "all",
            query: filterState.searchQuery,
          })
        : {
            pinnedBots: [],
            groupNodes: [],
            ungroupedBots: [],
            directProjectGroups: [],
            duplicateTitleKeys: new Set<string>(),
          },
    [
      filteredItems,
      filterState.groupingMode,
      filterState.historyMode,
      filterState.searchQuery,
      filterState.sourceFilter,
      filterState.statusFilter,
      model.botLayout,
      model.bots,
      model.pinnedBotIds,
      model.projects,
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

  const openNewBotChat = async (botId: string, initialPrompt?: string) => {
    const bot = model.bots.find((b) => b.id === botId);
    if (!bot) return;
    try {
      const opened = await startNewBotConversation(bot);
      if (opened) {
        if (initialPrompt) {
          setComposerDraftText(`${opened.environmentId}:${opened.threadId}`, initialPrompt);
        }
        navigation.dispatch(
          StackActions.push("Thread", {
            environmentId: String(opened.environmentId),
            threadId: String(opened.threadId),
          }),
        );
      }
    } catch (error) {
      Dialog.alert(
        t("Could not start chat", "无法新建 Bot 对话"),
        error instanceof Error ? error.message : t("Request failed", "请求失败"),
      );
    }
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
          markBotvisMobileBotReadOptimistic(envId, botRead.botId, botRead.readAt);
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

  const openItemTarget = async (item: SessionCenterItem): Promise<void> => {
    const envId = model.primaryEnv.environmentId;
    const openReadPlan = buildSessionCenterOpenItemReadPlan(item);
    const retainIfTracked = () => {
      if (item.status === "unread" || item.status === "running") {
        setRetainedIds((prev) => new Set([...prev, item.id]));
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
        const opened = await openExistingConversation(targetConv);
        if (opened) {
          retainIfTracked();
          applySessionReadPlan(openReadPlan, {
            skipBotReads: Boolean(targetConv.botId),
            openedThread: {
              environmentId: String(opened.environmentId),
              threadId: String(opened.threadId),
            },
          });
          navigation.dispatch(
            StackActions.push("Thread", {
              environmentId: String(opened.environmentId),
              threadId: String(opened.threadId),
            }),
          );
          return;
        }
      }
    }
    if (item.conversationId) {
      const conv = model.snapshot.conversations.find((c) => c.id === item.conversationId);
      if (conv) {
        const opened = await openExistingConversation(conv);
        if (opened) {
          retainIfTracked();
          applySessionReadPlan(openReadPlan, {
            skipBotReads: Boolean(conv.botId),
            openedThread: {
              environmentId: String(opened.environmentId),
              threadId: String(opened.threadId),
            },
          });
          navigation.dispatch(
            StackActions.push("Thread", {
              environmentId: String(opened.environmentId),
              threadId: String(opened.threadId),
            }),
          );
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
          navigation.dispatch(
            StackActions.push("Thread", {
              environmentId: String(envId),
              threadId: String(ensured.threadId),
            }),
          );
          return;
        }
      }
    }
    if (item.threadId && item.environmentId) {
      retainIfTracked();
      applySessionReadPlan(openReadPlan);
      navigation.dispatch(
        StackActions.push("Thread", {
          environmentId: item.environmentId,
          threadId: item.threadId,
        }),
      );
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

  const handleMarkAllUnreadRead = () => {
    const envId = model.primaryEnv.environmentId;
    if (!envId) return;
    const plan = buildSessionCenterMarkReadPlan(model.items);
    if (plan.itemIds.length === 0) return;
    void Haptics.selectionAsync().catch(() => {});
    setRetainedIds((prev) => new Set([...prev, ...plan.itemIds]));
    applySessionReadPlan(plan);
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

  const toggleBotExpanded = (botId: string, defaultExpanded: boolean) => {
    const next = toggleSessionCenterNodeExpansion({
      key: botId,
      defaultExpanded,
      expandedKeys: filterState.expandedBotIds,
      collapsedKeys: filterState.collapsedBotIds,
    });
    updateFilter({
      expandedBotIds: next.expandedKeys,
      collapsedBotIds: next.collapsedKeys,
    });
  };

  const renderProjectRow = (
    project: MobileSessionCenterProjectEntry,
    projectItems: ReadonlyArray<SessionCenterItem>,
    options?: {
      readonly isDuplicateTitle?: boolean;
      readonly ownerBotId?: string | null;
      readonly totalProjectSessionCount?: number;
    },
  ) => {
    const bucketKey = `${options?.ownerBotId ?? "all"}:${project.projectKey}`;
    const projectExpandKey = resolveSessionCenterProjectExpandKey(
      project.projectKey,
      options?.ownerBotId,
    );
    const defaultExpanded = resolveSessionCenterProjectDefaultExpanded({
      items: projectItems,
      hasActiveFilter,
    });
    const expanded = isSessionCenterNodeExpanded({
      key: projectExpandKey,
      defaultExpanded,
      expandedKeys: filterState.expandedProjectKeys,
      collapsedKeys: filterState.collapsedProjectKeys,
    });
    const topItem = projectItems[0];
    const collapsedStatusDot =
      !expanded && topItem
        ? topItem.status === "attention"
          ? "attention"
          : topItem.status === "running"
            ? "running"
            : topItem.status === "unread" && !topItem.isSilent
              ? "unread"
              : null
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
      capped.cappedCount > 0 ||
      (!capped.canExpandMoreInPlace && capped.hiddenCount > 0) ||
      (options?.ownerBotId != null &&
        (options.totalProjectSessionCount ?? 0) > projectItems.length);
    const allCountForLink =
      options?.ownerBotId != null
        ? Math.max(projectItems.length, options.totalProjectSessionCount ?? 0)
        : projectItems.length;

    return (
      <View key={bucketKey}>
        <View style={{ minHeight: MIN_TOUCH }} className="flex-row items-center rounded-lg bg-card">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            onPress={() => toggleProjectExpanded(projectExpandKey, defaultExpanded)}
            className="min-w-0 flex-1 flex-row items-center gap-1.5 self-stretch py-1 pl-2 active:opacity-70"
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
            {collapsedStatusDot === "running" ? (
              <BreathingStatusDot size={6} dotClassName="bg-adaptive-sky-600-400" />
            ) : collapsedStatusDot === "attention" ? (
              <View className="size-1.5 rounded-full bg-adaptive-amber-700-400" />
            ) : collapsedStatusDot === "unread" ? (
              <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
            ) : null}
            {projectItems.length > 0 ? (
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

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(`More actions for ${project.name}`, `${project.name} 更多操作`)}
            onPress={() => setProjectActionTarget({ project, ownerBotId: options?.ownerBotId })}
            style={{ width: MIN_TOUCH, height: MIN_TOUCH }}
            className="items-center justify-center rounded-lg active:bg-subtle"
          >
            <SymbolView
              name="slider.horizontal.3"
              size={15}
              tintColorClassName="accent-icon-muted"
            />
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
                  ...(options?.ownerBotId &&
                  (options.totalProjectSessionCount ?? 0) <= projectItems.length
                    ? { botId: options.ownerBotId }
                    : { botId: "" }),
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
  const bottomClearance = embedded
    ? Math.max(workspace?.bottomClearance ?? 0, insets.bottom + 12)
    : Math.max(insets.bottom, 12);

  const labels = sessionCenterLabels(t);
  const recentBadge = resolveSessionCenterTabBadgeDisplay(model.counts);
  const showControls = !embedded || model.primaryEnv.hasConnections;
  const searchLabel = viewingTasks
    ? t("Search tasks", "搜索任务")
    : t("Search sessions, projects, or Bots", "搜索会话、项目或 Bot");
  const openSearch = () => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    setSearchOpen(true);
    searchInputRef.current?.focus();
  };
  const showMenu = showControls && !searching && !filterState.historyMode;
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
  const barControls = {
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
        }}
      />
    ) : null;

  const topTabsHeader = (
    <>
      {!embedded ? (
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
      {searching && Platform.OS === "android" ? null : (
        <View
          className="px-2 pt-1"
          style={
            embedded && Platform.OS !== "android" && barOverlap > 0
              ? { paddingTop: barOverlap + 4 }
              : undefined
          }
        >
          {searching ? (
            <View className="flex-row items-center">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Close search", "关闭搜索")}
                onPress={closeSearch}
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
          ) : filterState.historyMode ? (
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
          ) : (
            <View className="flex-row items-center">
              {sessionCenterGroups.map((id) => {
                const active = filterState.groupingMode === id;
                const badge = id === "recent" ? recentBadge : null;
                const summary = badge ? formatSessionCenterCountsSummary(badge.counts, t) : null;
                return (
                  <Pressable
                    key={id}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={summary ? `${labels[id]}, ${summary}` : labels[id]}
                    onPress={() => {
                      scrollRef.current?.scrollTo({ y: 0, animated: false });
                      updateFilter({
                        historyMode: false,
                        groupingMode: id,
                        sourceFilter: "all",
                        statusFilter: "all",
                        searchQuery: "",
                      });
                    }}
                    style={{ minHeight: MIN_TOUCH }}
                    className="flex-1 flex-row items-center justify-center gap-1"
                  >
                    {active ? (
                      <View className="absolute inset-x-0 inset-y-1 rounded-lg bg-card-alt" />
                    ) : null}
                    <Text
                      textRole="caption"
                      numberOfLines={1}
                      className={cn(
                        "shrink",
                        active
                          ? "font-t3-bold text-foreground"
                          : "font-t3-medium text-foreground-muted",
                      )}
                    >
                      {labels[id]}
                    </Text>
                    {badge ? (
                      <View
                        pointerEvents="none"
                        style={{
                          minWidth: 16,
                          height: 16,
                          borderRadius: 8,
                          paddingHorizontal: 4,
                          backgroundColor: SESSION_CENTER_TAB_BADGE_COLORS[badge.tone],
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Text
                          style={{
                            color: "#ffffff",
                            fontSize: 10,
                            lineHeight: 12,
                            fontWeight: "700",
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {badge.text}
                        </Text>
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>
      )}
    </>
  );

  if (embedded && !model.primaryEnv.hasConnections) {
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
        {workspaceHeader}
        {embedded ? <ScreenContent surface="screen">{emptyBody}</ScreenContent> : emptyBody}
      </View>
    );
  }

  if (viewingTasks) {
    const tasksBody = (
      <View className="flex-1 bg-screen">
        {topTabsHeader}
        <SchedulesTabScreen embeddedSearchQuery={filterState.searchQuery} />
      </View>
    );
    return (
      <View className="flex-1 bg-screen">
        {workspaceHeader}
        {embedded ? <ScreenContent surface="screen">{tasksBody}</ScreenContent> : tasksBody}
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

  const activeStatusPill =
    statusFilterPills.find((pill) => pill.id === filterState.statusFilter) ?? null;

  const markReadButton =
    model.counts.unreadCount > 0 ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(
          `Mark ${model.counts.unreadCount} unread as read`,
          `一键已读（${model.counts.unreadCount} 条未读）`,
        )}
        onPress={handleMarkAllUnreadRead}
        style={{ minHeight: 34 }}
        className="ml-1.5 flex-row items-center gap-1 rounded-full bg-adaptive-emerald-500-a12-a16 px-2.5 active:opacity-75"
      >
        <SymbolView
          name="checkmark.circle"
          size={14}
          tintColorClassName="accent-adaptive-emerald-600-400"
        />
        <Text textRole="micro" className="font-t3-medium text-adaptive-emerald-700-300">
          {t("Mark read", "一键已读")}
        </Text>
      </Pressable>
    ) : null;

  const renderFilters = () => {
    if (!filterState.historyMode && filterState.groupingMode === "recent") {
      if (!activeStatusPill && !markReadButton) return null;
      return (
        <View className="flex-row items-center justify-between gap-2">
          {activeStatusPill ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: true }}
              onPress={() => {
                setRetainedIds(new Set());
                updateFilter({ statusFilter: "all" });
              }}
              style={{ minHeight: 34 }}
              className="flex-row items-center gap-1.5 rounded-full bg-foreground px-3"
            >
              <Text textRole="caption" className="font-t3-medium tabular-nums text-background">
                {activeStatusPill.label}
              </Text>
              <SymbolView name="xmark" size={10} tintColorClassName="accent-background" />
            </Pressable>
          ) : (
            <View />
          )}
          {markReadButton}
        </View>
      );
    }
    const showStatus =
      filterState.statusFilter !== "all" ||
      model.counts.attentionCount + model.counts.runningCount + model.counts.unreadCount > 0;
    const showSource = filterState.groupingMode !== "project" || filterState.historyMode;
    if (!showStatus && !showSource) return null;
    return (
      <View className="gap-1.5">
        {!filterState.historyMode ? (
          showStatus ? (
            <View className="flex-row items-center">
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                className="flex-1"
                contentContainerClassName="gap-1.5"
              >
                {statusFilterPills.map((pill) => {
                  const active = filterState.statusFilter === pill.id;
                  return (
                    <Pressable
                      key={pill.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => {
                        setRetainedIds(new Set());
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
              {markReadButton}
            </View>
          ) : null
        ) : (
          <View className="gap-2">
            <View className="flex-row items-center">
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                className="flex-1"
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
              {markReadButton}
            </View>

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
              const active = filterState.sourceFilter === src.id;
              return (
                <Pressable
                  key={src.id}
                  accessibilityRole="button"
                  onPress={() => {
                    setRetainedIds(new Set());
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

  const mainBody = (
    <View collapsable={false} style={{ flex: 1 }} className="flex-1 bg-screen">
      {topTabsHeader}
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        className="flex-1"
        contentContainerStyle={{
          gap: 6,
          paddingHorizontal: 8,
          paddingTop: 4,
          paddingBottom: bottomClearance,
          flexGrow: 1,
        }}
        onScroll={(event) => {
          setPersistedMobileSessionCenterScrollOffset(event.nativeEvent.contentOffset.y);
        }}
        scrollEventThrottle={120}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        {renderFilters()}
        {!model.primaryEnv.isConnected ? (
          <View className="flex-row items-center gap-2 rounded-xl border border-adaptive-amber-500-a12-a16 bg-adaptive-amber-500-a12-a16 px-3 py-2">
            <SymbolView
              name="wifi.slash"
              size={14}
              tintColorClassName="accent-adaptive-amber-700-400"
            />
            <Text textRole="caption" className="text-adaptive-amber-700-300">
              {t("Offline · Showing last known sessions", "已离线 · 显示上次会话列表")}
            </Text>
          </View>
        ) : null}

        {filterState.historyMode ? (
          allSessionsPage.items.length === 0 ? (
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
                    scrollRef.current?.scrollTo({ y: 0, animated: true });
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
                    scrollRef.current?.scrollTo({ y: 0, animated: true });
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
          )
        ) : filterState.groupingMode === "recent" ? (
          <>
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
                section.filterId !== null && filterState.statusFilter === section.filterId;
              const countLabel =
                section.key === "read" &&
                recentSections.totalReadCount > recentSections.recentRead.length
                  ? `${recentSections.recentRead.length} / ${recentSections.totalReadCount}`
                  : String(section.items.length);
              return (
                <View key={section.key} className="gap-1">
                  <Pressable
                    accessibilityRole={isFilterable ? "button" : undefined}
                    disabled={!isFilterable}
                    onPress={() => {
                      if (!section.filterId) return;
                      void Haptics.selectionAsync();
                      setRetainedIds(new Set());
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
                      <View
                        key={entry.parentTaskId}
                        className="gap-1 rounded-lg bg-subtle/40 p-1.5"
                      >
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
            {filteredItems.length === 0 ? (
              <View className="items-center py-12">
                <Text textRole="footnote" className="text-foreground-muted">
                  {filterState.statusFilter !== "all"
                    ? t("No matching sessions.", "没有符合当前筛选条件的会话。")
                    : t("No active sessions right now.", "当前暂无活跃会话。")}
                </Text>
              </View>
            ) : null}
          </>
        ) : filterState.groupingMode === "project" ? (
          <View className="gap-1">
            {projectGrouping.projectBuckets.map((bucket) =>
              renderProjectRow(bucket.project, bucket.items, {
                isDuplicateTitle: bucket.isDuplicateTitle,
              }),
            )}
            {projectGrouping.crossProjectItems.length > 0
              ? (() => {
                  const capped = capSessionCenterBucketItems(projectGrouping.crossProjectItems, {
                    expanded: expandedBucketKeys.has("proj-cross"),
                  });
                  return (
                    <View className="gap-1 pt-1">
                      <Text
                        textRole="caption"
                        className="px-1 font-t3-semibold text-foreground-muted"
                      >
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
                      <Text
                        textRole="caption"
                        className="px-1 font-t3-semibold text-foreground-muted"
                      >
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
                  onPress={() =>
                    updateFilter({ showEmptyProjects: !filterState.showEmptyProjects })
                  }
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
                      }),
                    )
                  : null}
              </View>
            ) : null}
            {projectGrouping.unlinkedBotItems.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  updateFilter({ groupingMode: "bot" });
                  scrollRef.current?.scrollTo({ y: 0, animated: false });
                }}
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
                    {t("Organized by Bot in the By Bot tab", "已按 Bot 归类，前往「按 Bot」查看")}
                  </Text>
                </View>
                <View className="flex-row items-center gap-0.5">
                  <Text textRole="caption" className="font-t3-medium text-primary-text">
                    {t("By Bot", "按 Bot")}
                  </Text>
                  <SymbolView
                    name="chevron.right"
                    size={12}
                    tintColorClassName="accent-primary-text"
                  />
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
                  {hasActiveFilter
                    ? t("No matching project sessions.", "没有符合当前筛选条件的项目会话。")
                    : t("No project sessions yet.", "当前暂无项目会话。")}
                </Text>
              </View>
            ) : null}
          </View>
        ) : (
          <View className="gap-1">
            {(() => {
              const renderBotBucket = (bucket: (typeof botGrouping.pinnedBots)[number]) => {
                const defaultExpanded = resolveSessionCenterBotDefaultExpanded({
                  directItems: bucket.directItems,
                  crossProjectItems: bucket.crossProjectItems,
                  scopedProjects: bucket.scopedProjects,
                  hasActiveFilter,
                });
                const expanded = isSessionCenterNodeExpanded({
                  key: bucket.botId,
                  defaultExpanded,
                  expandedKeys: filterState.expandedBotIds,
                  collapsedKeys: filterState.collapsedBotIds,
                });
                const showSubSectionLabels =
                  Number(bucket.directItems.length > 0) +
                    Number(bucket.crossProjectItems.length > 0) +
                    Number(bucket.scopedProjects.length > 0) >
                  1;
                return (
                  <View key={bucket.botId}>
                    <View
                      style={{ minHeight: MIN_TOUCH }}
                      className="flex-row items-center rounded-lg bg-card"
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded }}
                        onPress={() => toggleBotExpanded(bucket.botId, defaultExpanded)}
                        className="min-w-0 flex-1 flex-row items-center gap-1.5 self-stretch py-1 pl-2 active:opacity-70"
                      >
                        <SymbolView
                          name={expanded ? "chevron.down" : "chevron.right"}
                          size={12}
                          tintColorClassName="accent-icon-muted"
                        />
                        <BotvisMobileBotAvatar
                          botId={bucket.botId}
                          avatar={bucket.bot.avatar}
                          size={26}
                          storeApp={isStoreInstalledAiApp(bucket.bot)}
                        />
                        <Text
                          textRole="footnote"
                          numberOfLines={1}
                          className="min-w-0 flex-1 font-t3-bold text-foreground"
                        >
                          {bucket.bot.name}
                        </Text>
                        {bucket.totalMatchedCount > 0 ? (
                          <Text textRole="micro" className="tabular-nums text-foreground-muted">
                            {bucket.totalMatchedCount}
                          </Text>
                        ) : null}
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t(
                          `New Bot chat with ${bucket.bot.name}`,
                          `在 ${bucket.bot.name} 新建 Bot 会话`,
                        )}
                        onPress={() => void openNewBotChat(bucket.botId)}
                        style={{ width: MIN_TOUCH, height: MIN_TOUCH }}
                        className="items-center justify-center rounded-lg active:bg-subtle"
                      >
                        <SymbolView name="plus" size={16} tintColorClassName="accent-icon" />
                      </Pressable>
                    </View>
                    {expanded ? (
                      <View className="ml-3 gap-1 border-l border-border-subtle pt-1 pl-1">
                        {bucket.directItems.length > 0
                          ? (() => {
                              const directKey = `bot-direct:${bucket.botId}`;
                              const capped = capSessionCenterBucketItems(bucket.directItems, {
                                expanded: expandedBucketKeys.has(directKey),
                              });
                              return (
                                <View>
                                  {showSubSectionLabels ? (
                                    <Text
                                      textRole="micro"
                                      className="px-2 pb-0.5 font-t3-medium text-foreground-tertiary"
                                    >
                                      {t("Direct sessions", "直接会话")}
                                    </Text>
                                  ) : null}
                                  {capped.visibleItems.map((item) => (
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
                                    onExpandMore={() => toggleBucketExpanded(directKey)}
                                    onViewAll={() => openAllSessionsTab({ botId: bucket.botId })}
                                    t={t}
                                  />
                                </View>
                              );
                            })()
                          : null}
                        {bucket.crossProjectItems.length > 0
                          ? (() => {
                              const crossKey = `bot-cross:${bucket.botId}`;
                              const capped = capSessionCenterBucketItems(bucket.crossProjectItems, {
                                expanded: expandedBucketKeys.has(crossKey),
                              });
                              return (
                                <View>
                                  {showSubSectionLabels ? (
                                    <Text
                                      textRole="micro"
                                      className="px-2 pt-0.5 pb-0.5 font-t3-medium text-foreground-tertiary"
                                    >
                                      {t("Cross-project", "跨项目")}
                                    </Text>
                                  ) : null}
                                  {capped.visibleItems.map((item) => (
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
                                    onExpandMore={() => toggleBucketExpanded(crossKey)}
                                    onViewAll={() =>
                                      openAllSessionsTab({
                                        botId: bucket.botId,
                                        projectScope: "cross",
                                      })
                                    }
                                    t={t}
                                  />
                                </View>
                              );
                            })()
                          : null}
                        {bucket.scopedProjects.map((scoped) =>
                          renderProjectRow(scoped.project, scoped.items, {
                            isDuplicateTitle: scoped.isDuplicateTitle,
                            ownerBotId: bucket.botId,
                            totalProjectSessionCount: scoped.totalProjectSessionCount,
                          }),
                        )}
                      </View>
                    ) : null}
                  </View>
                );
              };

              const renderBotGroupNode = (node: (typeof botGrouping.groupNodes)[number]) => (
                <View key={node.group.id} className="gap-1 pt-1">
                  <View className="flex-row items-center justify-between px-1.5 py-0.5">
                    <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
                      <SymbolView name="folder" size={12} tintColorClassName="accent-icon-muted" />
                      <Text
                        textRole="caption"
                        numberOfLines={1}
                        className="font-t3-semibold text-foreground-secondary"
                      >
                        {node.group.name}
                      </Text>
                    </View>
                    {node.totalMatchedCount > 0 ? (
                      <Text textRole="micro" className="tabular-nums text-foreground-tertiary">
                        {node.totalMatchedCount}
                      </Text>
                    ) : null}
                  </View>
                  <View className={cn("gap-1", node.depth === 1 && "pl-1")}>
                    {node.bots.map(renderBotBucket)}
                    {node.children.map(renderBotGroupNode)}
                  </View>
                </View>
              );

              return (
                <>
                  {botGrouping.pinnedBots.map(renderBotBucket)}
                  {botGrouping.groupNodes.map(renderBotGroupNode)}
                  {botGrouping.ungroupedBots.map(renderBotBucket)}
                </>
              );
            })()}
            {botGrouping.directProjectGroups.length > 0 ? (
              <View className="gap-1 pt-2">
                <Text textRole="caption" className="px-1 font-t3-semibold text-foreground-muted">
                  {t("Direct project sessions", "直接项目会话")}
                </Text>
                {botGrouping.directProjectGroups.map((group) =>
                  group.project
                    ? renderProjectRow(group.project, group.items, {
                        isDuplicateTitle: group.isDuplicateTitle,
                      })
                    : (() => {
                        const capped = capSessionCenterBucketItems(group.items, {
                          expanded: expandedBucketKeys.has("bot-direct-no-proj"),
                        });
                        return (
                          <View key="direct:no-project" className="gap-1">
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
                              onExpandMore={() => toggleBucketExpanded("bot-direct-no-proj")}
                              onViewAll={() =>
                                openAllSessionsTab({ owner: "project", projectScope: "none" })
                              }
                              t={t}
                            />
                          </View>
                        );
                      })(),
                )}
              </View>
            ) : null}
          </View>
        )}
      </ScrollView>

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

      {/* Project Action Sheet */}
      <Modal
        visible={projectActionTarget !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setProjectActionTarget(null)}
      >
        <View className="flex-1 justify-end bg-backdrop">
          <Pressable className="flex-1" onPress={() => setProjectActionTarget(null)} />
          <View className="rounded-t-[24px] border-t border-border bg-sheet px-4 pt-4 pb-6">
            <SafeAreaView edges={["bottom"]}>
              {projectActionTarget ? (
                <View className="gap-2">
                  <Text
                    textRole="headline"
                    numberOfLines={1}
                    className="px-1 font-t3-bold text-foreground"
                  >
                    {projectActionTarget.project.name}
                  </Text>
                  {projectActionTarget.ownerBotId ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        const botId = projectActionTarget.ownerBotId!;
                        const projectName = projectActionTarget.project.name;
                        setProjectActionTarget(null);
                        void openNewBotChat(botId, `@${projectName} `);
                      }}
                      style={{ minHeight: MIN_TOUCH }}
                      className="justify-center rounded-xl border border-border-subtle bg-card px-4"
                    >
                      <Text textRole="body" className="font-t3-medium text-foreground">
                        {t("Let this Bot handle project", "让这个 Bot 处理该项目")}
                      </Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      const project = projectActionTarget.project;
                      setProjectActionTarget(null);
                      openProjectDraft(project);
                    }}
                    style={{ minHeight: MIN_TOUCH }}
                    className="justify-center rounded-xl border border-border-subtle bg-card px-4"
                  >
                    <Text textRole="body" className="font-t3-medium text-foreground">
                      {t("New project session", "新建项目会话")}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      const project = projectActionTarget.project;
                      setProjectActionTarget(null);
                      openAllSessionsTab({ projectKey: project.projectKey, botId: "" });
                    }}
                    style={{ minHeight: MIN_TOUCH }}
                    className="justify-center rounded-xl border border-border-subtle bg-card px-4"
                  >
                    <Text textRole="body" className="font-t3-medium text-foreground">
                      {t("View all sessions in project", "查看项目全部会话")}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setProjectActionTarget(null)}
                    style={{ minHeight: MIN_TOUCH }}
                    className="items-center justify-center rounded-xl border border-border-subtle bg-card"
                  >
                    <Text textRole="body" className="text-foreground-muted">
                      {t("Cancel", "取消")}
                    </Text>
                  </Pressable>
                </View>
              ) : null}
            </SafeAreaView>
          </View>
        </View>
      </Modal>
    </View>
  );

  if (!embedded) {
    return mainBody;
  }

  return (
    <View className="flex-1 bg-screen">
      {workspaceHeader}
      <ScreenContent surface="screen">{mainBody}</ScreenContent>
    </View>
  );
}
