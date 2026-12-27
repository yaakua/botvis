import { ProjectFavicon } from "../../components/ProjectFavicon";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import { isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  ALL_SESSIONS_PAGE_SIZE_OPTIONS,
  applyStickyReadRetention,
  buildRecentSessionCenterSections,
  capSessionCenterBucketItems,
  compressBreadcrumbPath,
  filterSessionCenterItems,
  groupActiveTasksWithParents,
  groupSessionCenterByBot,
  groupSessionCenterByProject,
  queryAllSessionsPage,
  SESSION_CENTER_GROUP_MAX_LIMIT,
  SESSION_CENTER_RECENT_READ_MAX_LIMIT,
  SESSION_CENTER_RECENT_READ_PREVIEW_LIMIT,
  sessionCenterGroups,
  sessionCenterLabels,
  type AllSessionsArchiveMode,
  type AllSessionsOwnerFilter,
  type AllSessionsSortBy,
  type AllSessionsStatusFilter,
  type AllSessionsTimeRange,
  type SessionCenterGroupingMode,
  type SessionCenterItem,
  type SessionCenterStatusFilter,
} from "@t3tools/client-runtime/state/session-center";
import * as Haptics from "expo-haptics";
import { memo, useMemo, useRef, useState } from "react";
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
import { SearchField } from "../../components/ui/SearchField";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { setComposerDraftText } from "../../state/use-composer-drafts";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import { SchedulesTabScreen } from "./SchedulesTabScreen";
import { botvisMobileApi } from "./api";
import { resolveMarkReadTimestamp } from "./botsList.logic";
import { useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import {
  markBotvisMobileBotReadOptimistic,
  markMobileScheduleRunRead,
  markMobileThreadVisited,
  useOpenBotConversation,
} from "./state";
import {
  getPersistedMobileSessionCenterState,
  setPersistedMobileSessionCenterScrollOffset,
  setPersistedMobileSessionCenterState,
  useMobileSessionCenter,
  type MobileSessionCenterFilterState,
  type MobileSessionCenterProjectEntry,
} from "./useMobileSessionCenter";

export type SessionCenterRouteParams = {
  readonly initialStatusFilter?: SessionCenterStatusFilter | undefined;
  readonly initialGroupingMode?: SessionCenterGroupingMode | undefined;
  readonly initialHistoryMode?: boolean | undefined;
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

const SessionRow = memo(function SessionRow({
  item,
  identityFor,
  locale,
  t,
  compact = false,
  onPress,
}: {
  readonly item: SessionCenterItem;
  readonly identityFor: ReturnType<typeof useMobileSessionCenter>["identityFor"];
  readonly locale: "zh" | "en";
  readonly t: (en: string, zh: string) => string;
  readonly compact?: boolean | undefined;
  readonly onPress: (item: SessionCenterItem) => void;
}) {
  const identity = compact ? null : identityFor(item);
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

  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onPress(item)}
      style={{ minHeight: MIN_TOUCH }}
      className={
        compact
          ? "flex-row items-center rounded-lg px-2 active:bg-subtle"
          : "flex-row items-center gap-2.5 rounded-xl border border-border-subtle bg-card px-3 py-2.5 active:opacity-75"
      }
    >
      {!compact ? (
        <View className="size-8 items-center justify-center rounded-lg bg-subtle">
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
        </View>
      ) : null}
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

export function SessionCenterScreen(props: {
  readonly initialStatusFilter?: SessionCenterStatusFilter | undefined;
  readonly initialGroupingMode?: SessionCenterGroupingMode | undefined;
  readonly initialHistoryMode?: boolean | undefined;
}) {
  const navigation = useNavigation<any>();
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const searchInputRef = useRef<TextInputInstance>(null);
  const { openExistingConversation, startNewBotConversation } = useOpenBotConversation();
  const visitThreadCommand = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const model = useMobileSessionCenter();

  const [filterState, setFilterState] = useState<MobileSessionCenterFilterState>(() => {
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
      ...(props.initialHistoryMode !== undefined ? { historyMode: props.initialHistoryMode } : {}),
    };
  });
  const [retainedIds, setRetainedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [projectActionTarget, setProjectActionTarget] = useState<{
    readonly project: MobileSessionCenterProjectEntry;
    readonly ownerBotId?: string | null;
  } | null>(null);
  const [expandedBucketKeys, setExpandedBucketKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const toggleBucketExpanded = (bucketKey: string) => {
    setExpandedBucketKeys((prev) => {
      const next = new Set(prev);
      if (next.has(bucketKey)) next.delete(bucketKey);
      else next.add(bucketKey);
      return next;
    });
  };

  const updateFilter = (patch: Partial<MobileSessionCenterFilterState>) => {
    setFilterState((prev) => {
      const next = { ...prev, ...patch };
      setPersistedMobileSessionCenterState(next);
      return next;
    });
  };

  const openAllSessionsTab = (preset?: {
    readonly projectKey?: string | undefined;
    readonly botId?: string | undefined;
    readonly owner?: AllSessionsOwnerFilter | undefined;
  }) => {
    setRetainedIds(new Set());
    updateFilter({
      historyMode: true,
      historyPage: 1,
      ...(preset?.projectKey !== undefined ? { historyProjectKey: preset.projectKey } : {}),
      ...(preset?.botId !== undefined ? { historyBotId: preset.botId } : {}),
      ...(preset?.owner !== undefined ? { historyOwnerFilter: preset.owner } : {}),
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

  const openItemTarget = async (item: SessionCenterItem): Promise<void> => {
    const envId = model.primaryEnv.environmentId;
    if (item.sourceKind === "schedule" && item.occurrenceId && envId) {
      const ensured = await botvisMobileApi.ensureScheduleOccurrenceSession(
        envId,
        item.occurrenceId,
      );
      if (ensured.conversation) {
        const opened = await openExistingConversation(ensured.conversation);
        if (item.status === "unread") {
          markMobileScheduleRunRead({
            environmentId: envId,
            key: `occ:${item.occurrenceId}`,
            completedAt: item.lastActivityAt,
            startedAt: item.startedAt,
            scheduledAt: item.scheduledAt ?? item.startedAt ?? item.lastActivityAt,
          });
        }
        if (opened) {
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
        if (item.status === "unread" && item.botId && envId) {
          markBotvisMobileBotReadOptimistic(envId, item.botId, item.lastActivityAt);
        }
        if (opened) {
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
    if (item.threadId && item.environmentId) {
      if (item.status === "unread") {
        markMobileThreadVisited(item.environmentId as any, item.threadId, item.lastActivityAt);
      }
      navigation.dispatch(
        StackActions.push("Thread", {
          environmentId: item.environmentId,
          threadId: item.threadId,
        }),
      );
      return;
    }
    if (item.scheduleId && item.environmentId) {
      navigation.navigate("ScheduleDetail", {
        environmentId: item.environmentId,
        kind: item.botId ? "bot" : "project",
        scheduleId: item.scheduleId,
      });
    }
  };

  const handleSelectItem = async (item: SessionCenterItem) => {
    void Haptics.selectionAsync().catch(() => {});
    if (item.status === "unread" || item.status === "running") {
      setRetainedIds((prev) => new Set([...prev, item.id]));
    }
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
    const unread = model.items.filter((item) => item.status === "unread" && !item.isSilent);
    if (unread.length === 0) return;
    void Haptics.selectionAsync().catch(() => {});
    setRetainedIds((prev) => new Set([...prev, ...unread.map((u) => u.id)]));
    const botReads = new Map<string, string>();
    const visitedThreads = new Map<
      string,
      {
        readonly environmentId: EnvironmentId;
        readonly threadId: ThreadId;
        readonly visitedAt: string;
      }
    >();
    for (const item of unread) {
      const readAt = resolveMarkReadTimestamp(item.lastActivityAt);
      if (item.botId) {
        markBotvisMobileBotReadOptimistic(envId, item.botId, readAt);
        const prev = botReads.get(item.botId);
        if (!prev || readAt > prev) botReads.set(item.botId, readAt);
      }
      if (item.threadId && item.environmentId) {
        markMobileThreadVisited(item.environmentId as EnvironmentId, item.threadId, readAt);
        if (!item.threadId.startsWith("botvis:conv:") || item.occurrenceId !== null) {
          const scopedKey = `${item.environmentId}:${item.threadId}`;
          const existing = visitedThreads.get(scopedKey);
          if (!existing || readAt > existing.visitedAt) {
            visitedThreads.set(scopedKey, {
              environmentId: item.environmentId as EnvironmentId,
              threadId: ThreadId.make(item.threadId),
              visitedAt: readAt,
            });
          }
        }
      }
      if (item.occurrenceId) {
        markMobileScheduleRunRead({
          environmentId: envId,
          key: `occ:${item.occurrenceId}`,
          completedAt: readAt,
          startedAt: item.startedAt,
          scheduledAt: item.scheduledAt ?? item.startedAt ?? readAt,
        });
      }
    }
    for (const [botId, readAt] of botReads) {
      void botvisMobileApi.markBotRead(envId, botId, { readAt }).catch(() => undefined);
    }
    for (const target of visitedThreads.values()) {
      void visitThreadCommand({
        environmentId: target.environmentId,
        input: {
          threadId: target.threadId,
          visitedAt: target.visitedAt,
        },
      });
    }
  };

  const toggleProjectExpanded = (projectKey: string) => {
    const exists = filterState.expandedProjectKeys.includes(projectKey);
    updateFilter({
      expandedProjectKeys: exists
        ? filterState.expandedProjectKeys.filter((k) => k !== projectKey)
        : [...filterState.expandedProjectKeys, projectKey],
    });
  };

  const toggleBotExpanded = (botId: string) => {
    const exists = filterState.expandedBotIds.includes(botId);
    updateFilter({
      expandedBotIds: exists
        ? filterState.expandedBotIds.filter((k) => k !== botId)
        : [...filterState.expandedBotIds, botId],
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
    const expanded =
      hasActiveFilter || filterState.expandedProjectKeys.includes(project.projectKey);
    const capped = capSessionCenterBucketItems(projectItems, {
      expanded: expandedBucketKeys.has(bucketKey),
    });
    const sublabel = options?.isDuplicateTitle
      ? [project.environmentLabel, compressBreadcrumbPath(project.path, 3)]
          .filter(Boolean)
          .join(" · ")
      : "";
    const showAllLink =
      capped.hiddenCount > 0 ||
      (options?.ownerBotId != null &&
        (options.totalProjectSessionCount ?? 0) > projectItems.length);
    const allCountForLink =
      options?.ownerBotId != null
        ? Math.max(projectItems.length, options.totalProjectSessionCount ?? 0)
        : projectItems.length;

    return (
      <View key={bucketKey} className="gap-1.5">
        <View
          style={{ minHeight: MIN_TOUCH }}
          className="flex-row items-center rounded-xl border border-border-subtle bg-card px-2.5"
        >
          <Pressable
            accessibilityRole="button"
            onPress={() => toggleProjectExpanded(project.projectKey)}
            className="min-w-0 flex-1 flex-row items-center gap-2 py-2.5 active:opacity-70"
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
          <View className="ml-3 gap-1.5 border-l border-border-subtle pl-2.5">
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
                />
              ))
            )}
            {capped.canExpandMoreInPlace ? (
              <Pressable
                accessibilityRole="button"
                style={{ minHeight: MIN_TOUCH }}
                className="justify-center px-2"
                onPress={() => toggleBucketExpanded(bucketKey)}
              >
                <Text textRole="caption" className="text-foreground-muted">
                  {t(
                    `Show more (up to ${SESSION_CENTER_GROUP_MAX_LIMIT})`,
                    `展开更多（最多 ${SESSION_CENTER_GROUP_MAX_LIMIT} 条）`,
                  )}
                </Text>
              </Pressable>
            ) : null}
            {showAllLink ? (
              <Pressable
                accessibilityRole="button"
                onPress={() =>
                  openAllSessionsTab({
                    projectKey: project.projectKey,
                    ...(options?.ownerBotId &&
                    (options.totalProjectSessionCount ?? 0) <= projectItems.length
                      ? { botId: options.ownerBotId }
                      : { botId: "" }),
                  })
                }
                style={{ minHeight: MIN_TOUCH }}
                className="justify-center px-2"
              >
                <Text textRole="caption" className="font-t3-medium text-primary-text">
                  {t(
                    `View all ${allCountForLink} sessions in this project`,
                    `查看该项目全部 ${allCountForLink} 条会话`,
                  )}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  };

  const labels = sessionCenterLabels(t);
  const header = (
    <>
      <AppBar
        title={t("Session Center", "会话中心")}
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
          else navigation.dispatch(StackActions.replace("Home"));
        }}
        hideBottomBorder
      />
      <View className="px-3.5 pt-2">
        <View className="flex-row rounded-xl bg-subtle p-1">
          {sessionCenterGroups.map((id) => {
            const active = !filterState.historyMode && filterState.groupingMode === id;
            return (
              <Pressable
                key={id}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() =>
                  updateFilter({
                    historyMode: false,
                    groupingMode: id,
                    sourceFilter: "all",
                    statusFilter: "all",
                    searchQuery: "",
                  })
                }
                style={{ minHeight: MIN_TOUCH }}
                className={cn("flex-1 items-center justify-center rounded-lg", active && "bg-card")}
              >
                <Text
                  textRole="caption"
                  className={cn(
                    active
                      ? "font-t3-bold text-foreground"
                      : "font-t3-medium text-foreground-muted",
                  )}
                >
                  {labels[id]}
                </Text>
              </Pressable>
            );
          })}
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: filterState.historyMode }}
            onPress={() => openAllSessionsTab()}
            style={{ minHeight: MIN_TOUCH }}
            className={cn(
              "flex-1 items-center justify-center rounded-lg",
              filterState.historyMode && "bg-card",
            )}
          >
            <Text
              textRole="caption"
              className={cn(
                filterState.historyMode
                  ? "font-t3-bold text-foreground"
                  : "font-t3-medium text-foreground-muted",
              )}
            >
              {t("All", "全部")}
            </Text>
          </Pressable>
        </View>
      </View>
    </>
  );
  if (!filterState.historyMode && filterState.groupingMode === "tasks")
    return (
      <View className="flex-1 bg-screen">
        {header}
        <SchedulesTabScreen embedded />
      </View>
    );
  return (
    <View collapsable={false} style={{ flex: 1 }} className="flex-1 bg-screen">
      {header}
      {/* Search + Mode Toggle + Filters */}
      <View className="gap-2.5 border-b border-border-subtle px-3.5 pt-2 pb-3">
        <View className="flex-row items-center gap-2">
          <View className="flex-1">
            <SearchField
              inputRef={searchInputRef}
              autoFocus={false}
              value={filterState.searchQuery}
              onChangeText={(text) => {
                setRetainedIds(new Set());
                updateFilter({ searchQuery: text, historyPage: 1 });
              }}
              placeholder={t("Search sessions, projects, or Bots", "搜索会话、项目或 Bot")}
              accessibilityLabel={t("Search sessions, projects, or Bots", "搜索会话、项目或 Bot")}
              clearAccessibilityLabel={t("Clear search", "清空搜索")}
            />
          </View>
          {model.counts.unreadCount > 0 && !filterState.historyMode ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Mark unread as read", "一键已读")}
              onPress={handleMarkAllUnreadRead}
              style={{ minHeight: MIN_TOUCH, paddingHorizontal: 10 }}
              className="items-center justify-center rounded-xl border border-border-subtle bg-card active:opacity-75"
            >
              <Text textRole="caption" className="font-t3-medium text-foreground">
                {t("Mark read", "已读")}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {!filterState.historyMode ? (
          <>
            {filterState.statusFilter !== "all" ||
            model.counts.attentionCount + model.counts.runningCount + model.counts.unreadCount >
              0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={{ flexGrow: 0 }}
                contentContainerClassName="gap-1.5"
              >
                {(
                  [
                    {
                      id: "attention",
                      label: t(
                        `Action ${model.counts.attentionCount}`,
                        `待我处理 ${model.counts.attentionCount}`,
                      ),
                    },
                    {
                      id: "running",
                      label: t(
                        `Running ${model.counts.runningCount}`,
                        `运行中 ${model.counts.runningCount}`,
                      ),
                    },
                    {
                      id: "unread",
                      label: t(
                        `Unread ${model.counts.unreadCount}`,
                        `未读 ${model.counts.unreadCount}`,
                      ),
                    },
                  ] as const
                ).map((pill) => {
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
                {filterState.statusFilter !== "all" ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setRetainedIds(new Set());
                      updateFilter({ statusFilter: "all" });
                    }}
                    style={{ minHeight: 36 }}
                    className="justify-center rounded-full px-3"
                  >
                    <Text textRole="caption" className="text-foreground-muted">
                      {t("Clear", "取消筛选")}
                    </Text>
                  </Pressable>
                ) : null}
              </ScrollView>
            ) : null}
          </>
        ) : (
          <View className="gap-2">
            {/* Status tabs */}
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
                ] as ReadonlyArray<{ readonly id: AllSessionsStatusFilter; readonly label: string }>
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
                model.projects.slice(0, 6).map((proj) => (
                  <Pressable
                    key={proj.projectKey}
                    accessibilityRole="button"
                    onPress={() =>
                      updateFilter({ historyProjectKey: proj.projectKey, historyPage: 1 })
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

        {filterState.groupingMode !== "project" || filterState.historyMode ? (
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

      {/* Content */}
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        className="flex-1"
        contentContainerStyle={{ gap: 12, paddingHorizontal: 14, paddingVertical: 12, flexGrow: 1 }}
        onScroll={(event) => {
          setPersistedMobileSessionCenterScrollOffset(event.nativeEvent.contentOffset.y);
        }}
        scrollEventThrottle={120}
      >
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
            <View className="gap-2">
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
                  items: recentSections.attention,
                },
                { key: "running", title: t("Running", "运行中"), items: recentSections.running },
                { key: "unread", title: t("Unread", "未读"), items: recentSections.unread },
                { key: "waiting", title: t("Queued", "排队中"), items: recentSections.waiting },
                {
                  key: "read",
                  title: t("Recently viewed", "最近看过"),
                  items: recentSections.recentRead,
                },
              ] as const
            ).map((section) => {
              if (section.items.length === 0) return null;
              const grouped = groupActiveTasksWithParents(section.items, model.parentTaskMetaById);
              return (
                <View key={section.key} className="gap-1.5">
                  <Text textRole="caption" className="px-1 font-t3-semibold text-foreground-muted">
                    {section.key === "read" &&
                    recentSections.totalReadCount > recentSections.recentRead.length
                      ? `${section.title} · ${recentSections.recentRead.length} / ${recentSections.totalReadCount}`
                      : `${section.title} · ${section.items.length}`}
                  </Text>
                  {grouped.map((entry) =>
                    entry.kind === "item" ? (
                      <SessionRow
                        identityFor={model.identityFor}
                        key={entry.item.id}
                        item={entry.item}
                        locale={locale}
                        t={t}
                        onPress={(target) => void handleSelectItem(target)}
                      />
                    ) : (
                      <View
                        key={entry.parentTaskId}
                        className="gap-1.5 rounded-xl border border-border-subtle bg-subtle/40 p-2"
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
                          />
                        ))}
                      </View>
                    ),
                  )}
                  {section.key === "read" && recentSections.hiddenReadCount > 0 ? (
                    <View className="gap-1.5">
                      {recentSections.canExpandMoreInPlace ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => updateFilter({ expandedRead: true })}
                          style={{ minHeight: MIN_TOUCH }}
                          className="items-center justify-center rounded-xl border border-border-subtle bg-card"
                        >
                          <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                            {t(
                              `Show more (up to ${SESSION_CENTER_RECENT_READ_MAX_LIMIT})`,
                              `展开更多（最多 ${SESSION_CENTER_RECENT_READ_MAX_LIMIT} 条）`,
                            )}
                          </Text>
                        </Pressable>
                      ) : null}
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => openAllSessionsTab()}
                        style={{ minHeight: MIN_TOUCH }}
                        className="items-center justify-center rounded-xl border border-primary/30 bg-primary/10"
                      >
                        <Text textRole="caption" className="font-t3-medium text-primary-text">
                          {t(
                            `View all ${recentSections.totalReadCount} historical sessions`,
                            `查看全部 ${recentSections.totalReadCount} 条历史会话`,
                          )}
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}
                </View>
              );
            })}
            {filteredItems.length === 0 ? (
              <View className="items-center py-12">
                <Text textRole="footnote" className="text-foreground-muted">
                  {hasActiveFilter
                    ? t("No matching sessions.", "没有符合当前筛选条件的会话。")
                    : t("No active sessions right now.", "当前暂无活跃会话。")}
                </Text>
              </View>
            ) : null}
          </>
        ) : filterState.groupingMode === "project" ? (
          <View className="gap-2">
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
                    <View className="gap-1.5">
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
                        />
                      ))}
                      {capped.canExpandMoreInPlace ? (
                        <Pressable
                          accessibilityRole="button"
                          style={{ minHeight: MIN_TOUCH }}
                          className="justify-center px-2"
                          onPress={() => toggleBucketExpanded("proj-cross")}
                        >
                          <Text textRole="caption" className="text-foreground-muted">
                            {t(
                              `Show more (up to ${SESSION_CENTER_GROUP_MAX_LIMIT})`,
                              `展开更多（最多 ${SESSION_CENTER_GROUP_MAX_LIMIT} 条）`,
                            )}
                          </Text>
                        </Pressable>
                      ) : null}
                      {capped.hiddenCount > 0 ? (
                        <Pressable
                          accessibilityRole="button"
                          style={{ minHeight: MIN_TOUCH }}
                          className="justify-center px-2"
                          onPress={() => openAllSessionsTab()}
                        >
                          <Text textRole="caption" className="font-t3-medium text-primary-text">
                            {t(
                              `View all ${capped.totalCount} sessions`,
                              `查看全部 ${capped.totalCount} 条会话`,
                            )}
                          </Text>
                        </Pressable>
                      ) : null}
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
                    <View className="gap-1.5">
                      <Text
                        textRole="caption"
                        className="px-1 font-t3-semibold text-foreground-muted"
                      >
                        {t("No project", "无项目")} · {projectGrouping.noProjectItems.length}
                      </Text>
                      {capped.visibleItems.map((item) => (
                        <SessionRow
                          identityFor={model.identityFor}
                          key={item.id}
                          item={item}
                          locale={locale}
                          t={t}
                          onPress={(target) => void handleSelectItem(target)}
                        />
                      ))}
                      {capped.canExpandMoreInPlace ? (
                        <Pressable
                          accessibilityRole="button"
                          style={{ minHeight: MIN_TOUCH }}
                          className="justify-center px-2"
                          onPress={() => toggleBucketExpanded("proj-none")}
                        >
                          <Text textRole="caption" className="text-foreground-muted">
                            {t(
                              `Show more (up to ${SESSION_CENTER_GROUP_MAX_LIMIT})`,
                              `展开更多（最多 ${SESSION_CENTER_GROUP_MAX_LIMIT} 条）`,
                            )}
                          </Text>
                        </Pressable>
                      ) : null}
                      {capped.hiddenCount > 0 ? (
                        <Pressable
                          accessibilityRole="button"
                          style={{ minHeight: MIN_TOUCH }}
                          className="justify-center px-2"
                          onPress={() => openAllSessionsTab()}
                        >
                          <Text textRole="caption" className="font-t3-medium text-primary-text">
                            {t(
                              `View all ${capped.totalCount} sessions`,
                              `查看全部 ${capped.totalCount} 条会话`,
                            )}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  );
                })()
              : null}
            {projectGrouping.emptyProjects.length > 0 ? (
              <View className="gap-2">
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
            <View className="flex-row gap-2 pt-2">
              <Pressable
                accessibilityRole="button"
                onPress={() => navigation.navigate("AddProject")}
                style={{ minHeight: MIN_TOUCH }}
                className="flex-1 flex-row items-center justify-center gap-1.5 rounded-xl border border-border-subtle bg-card"
              >
                <SymbolView name="folder.badge.plus" size={15} tintColorClassName="accent-icon" />
                <Text textRole="caption" className="font-t3-medium text-foreground">
                  {t("Add project", "添加项目")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  const firstBot = model.bots[0];
                  if (firstBot) void openNewBotChat(firstBot.id);
                }}
                style={{ minHeight: MIN_TOUCH }}
                className="flex-1 flex-row items-center justify-center gap-1.5 rounded-xl border border-border-subtle bg-card"
              >
                <SymbolView name="plus" size={15} tintColorClassName="accent-icon" />
                <Text textRole="caption" className="font-t3-medium text-foreground">
                  {t("New without project", "不关联项目新建")}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <View className="gap-2">
            {[
              ...botGrouping.pinnedBots,
              ...botGrouping.groupNodes.flatMap((n) => [
                ...n.bots,
                ...n.children.flatMap((c) => c.bots),
              ]),
              ...botGrouping.ungroupedBots,
            ].map((bucket) => {
              const expanded = hasActiveFilter || filterState.expandedBotIds.includes(bucket.botId);
              return (
                <View key={bucket.botId} className="gap-1.5">
                  <View
                    style={{ minHeight: MIN_TOUCH }}
                    className="flex-row items-center rounded-xl border border-border-subtle bg-card px-2.5"
                  >
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => toggleBotExpanded(bucket.botId)}
                      className="min-w-0 flex-1 flex-row items-center gap-2 py-2.5"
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
                    <View className="ml-3 gap-1.5 border-l border-border-subtle pl-2.5">
                      {bucket.directItems.length > 0
                        ? (() => {
                            const directKey = `bot-direct:${bucket.botId}`;
                            const capped = capSessionCenterBucketItems(bucket.directItems, {
                              expanded: expandedBucketKeys.has(directKey),
                            });
                            return (
                              <View className="gap-1.5">
                                {capped.visibleItems.map((item) => (
                                  <SessionRow
                                    identityFor={model.identityFor}
                                    key={item.id}
                                    item={item}
                                    locale={locale}
                                    t={t}
                                    compact
                                    onPress={(target) => void handleSelectItem(target)}
                                  />
                                ))}
                                {capped.canExpandMoreInPlace ? (
                                  <Pressable
                                    accessibilityRole="button"
                                    style={{ minHeight: MIN_TOUCH }}
                                    className="justify-center px-2"
                                    onPress={() => toggleBucketExpanded(directKey)}
                                  >
                                    <Text textRole="caption" className="text-foreground-muted">
                                      {t(
                                        `Show more (up to ${SESSION_CENTER_GROUP_MAX_LIMIT})`,
                                        `展开更多（最多 ${SESSION_CENTER_GROUP_MAX_LIMIT} 条）`,
                                      )}
                                    </Text>
                                  </Pressable>
                                ) : null}
                                {capped.hiddenCount > 0 ? (
                                  <Pressable
                                    accessibilityRole="button"
                                    style={{ minHeight: MIN_TOUCH }}
                                    className="justify-center px-2"
                                    onPress={() => openAllSessionsTab({ botId: bucket.botId })}
                                  >
                                    <Text
                                      textRole="caption"
                                      className="font-t3-medium text-primary-text"
                                    >
                                      {t(
                                        `View all ${capped.totalCount} sessions`,
                                        `查看全部 ${capped.totalCount} 条会话`,
                                      )}
                                    </Text>
                                  </Pressable>
                                ) : null}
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
                              <View className="gap-1.5">
                                {capped.visibleItems.map((item) => (
                                  <SessionRow
                                    identityFor={model.identityFor}
                                    key={item.id}
                                    item={item}
                                    locale={locale}
                                    t={t}
                                    compact
                                    onPress={(target) => void handleSelectItem(target)}
                                  />
                                ))}
                                {capped.hiddenCount > 0 ? (
                                  <Pressable
                                    accessibilityRole="button"
                                    style={{ minHeight: MIN_TOUCH }}
                                    className="justify-center px-2"
                                    onPress={() => openAllSessionsTab({ botId: bucket.botId })}
                                  >
                                    <Text
                                      textRole="caption"
                                      className="font-t3-medium text-primary-text"
                                    >
                                      {t(
                                        `View all ${capped.totalCount} sessions`,
                                        `查看全部 ${capped.totalCount} 条会话`,
                                      )}
                                    </Text>
                                  </Pressable>
                                ) : null}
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
            })}
            {botGrouping.directProjectGroups.length > 0 ? (
              <View className="gap-2 pt-2">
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
                          <View key="direct:no-project" className="gap-1.5">
                            {capped.visibleItems.map((item) => (
                              <SessionRow
                                identityFor={model.identityFor}
                                key={item.id}
                                item={item}
                                locale={locale}
                                t={t}
                                onPress={(target) => void handleSelectItem(target)}
                              />
                            ))}
                            {capped.hiddenCount > 0 ? (
                              <Pressable
                                accessibilityRole="button"
                                style={{ minHeight: MIN_TOUCH }}
                                className="justify-center px-2"
                                onPress={() => openAllSessionsTab({ owner: "project" })}
                              >
                                <Text
                                  textRole="caption"
                                  className="font-t3-medium text-primary-text"
                                >
                                  {t(
                                    `View all ${capped.totalCount} sessions`,
                                    `查看全部 ${capped.totalCount} 条会话`,
                                  )}
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                        );
                      })(),
                )}
              </View>
            ) : null}
          </View>
        )}
      </ScrollView>

      {/* Fixed Bottom Actions */}
      <View
        style={{ paddingBottom: Math.max(insets.bottom, 10) }}
        className="flex-row gap-2 border-t border-border-subtle bg-screen px-3.5 pt-2.5"
      >
        <Pressable
          accessibilityRole="button"
          onPress={() => updateFilter({ historyMode: !filterState.historyMode })}
          style={{ minHeight: MIN_TOUCH }}
          className={cn(
            "flex-1 items-center justify-center rounded-xl border",
            filterState.historyMode
              ? "border-primary bg-primary/10"
              : "border-border-subtle bg-card",
          )}
        >
          <Text textRole="footnote" className="font-t3-medium text-foreground">
            {filterState.historyMode
              ? t("Back to Session Center", "返回会话中心")
              : t("All Sessions", "所有会话")}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => navigation.navigate("SettingsProjectOverview")}
          style={{ minHeight: MIN_TOUCH }}
          className="flex-1 items-center justify-center rounded-xl border border-border-subtle bg-card"
        >
          <Text textRole="footnote" className="font-t3-medium text-foreground">
            {t("Manage Projects", "管理项目")}
          </Text>
        </Pressable>
      </View>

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
}
