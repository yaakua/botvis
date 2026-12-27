import { ProjectFavicon } from "../../components/ProjectFavicon";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import { isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  applyStickyReadRetention,
  buildRecentSessionCenterSections,
  compressBreadcrumbPath,
  filterSessionCenterItems,
  foldScheduleRunsForHistory,
  groupActiveTasksWithParents,
  groupSessionCenterByBot,
  groupSessionCenterByProject,
  sessionCenterGroups,
  sessionCenterLabels,
  type SessionCenterGroupingMode,
  type SessionCenterItem,
  type SessionCenterStatusFilter,
} from "@t3tools/client-runtime/state/session-center";
import * as Haptics from "expo-haptics";
import { useMemo, useRef, useState } from "react";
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
import { setComposerDraftText } from "../../state/use-composer-drafts";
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

function SessionRow({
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
}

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
  const [expandedScheduleGroupKeys, setExpandedScheduleGroupKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const updateFilter = (patch: Partial<MobileSessionCenterFilterState>) => {
    setFilterState((prev) => {
      const next = { ...prev, ...patch };
      setPersistedMobileSessionCenterState(next);
      return next;
    });
  };

  const hasActiveFilter =
    filterState.statusFilter !== "all" ||
    filterState.sourceFilter !== "all" ||
    filterState.searchQuery.trim().length > 0;

  const [historyAnchorMs] = useState(() => Date.now());
  const historyWindowCutoffMs = useMemo(() => {
    if (!filterState.historyMode || filterState.historyTimeRange === "all") return null;
    const days =
      filterState.historyTimeRange === "1d" ? 1 : filterState.historyTimeRange === "3d" ? 3 : 7;
    return historyAnchorMs - days * 24 * 60 * 60 * 1000;
  }, [filterState.historyMode, filterState.historyTimeRange, historyAnchorMs]);

  const filteredItems = useMemo(() => {
    let base = filterSessionCenterItems(model.items, {
      statusFilter: filterState.historyMode ? "all" : filterState.statusFilter,
      sourceFilter: filterState.sourceFilter,
      query: filterState.searchQuery,
      includeArchived: filterState.historyMode ? filterState.includeArchived : false,
    });
    if (historyWindowCutoffMs !== null) {
      base = base.filter((item) => {
        const ms = Date.parse(item.lastActivityAt);
        return !Number.isFinite(ms) || ms >= historyWindowCutoffMs;
      });
    }
    return applyStickyReadRetention({
      filteredItems: base,
      allItemsById: model.itemsById,
      retainedIds,
      statusFilter: filterState.historyMode ? "all" : filterState.statusFilter,
    });
  }, [
    filterState.historyMode,
    filterState.includeArchived,
    filterState.searchQuery,
    filterState.sourceFilter,
    filterState.statusFilter,
    historyWindowCutoffMs,
    model.items,
    model.itemsById,
    retainedIds,
  ]);

  const recentSections = useMemo(
    () =>
      buildRecentSessionCenterSections(filteredItems, {
        readLimit: filterState.historyMode ? Number.MAX_SAFE_INTEGER : 7,
        expandedRead: filterState.expandedRead || filterState.historyMode,
      }),
    [filteredItems, filterState.expandedRead, filterState.historyMode],
  );

  const foldedHistoryEntries = useMemo(
    () => (filterState.historyMode ? foldScheduleRunsForHistory(filteredItems) : []),
    [filteredItems, filterState.historyMode],
  );

  const projectGrouping = useMemo(
    () =>
      groupSessionCenterByProject({
        items: filteredItems,
        projects: model.projects,
        hasActiveFilter: filterState.statusFilter !== "all" || filterState.sourceFilter !== "all",
        query: filterState.searchQuery,
      }),
    [
      filteredItems,
      filterState.searchQuery,
      filterState.sourceFilter,
      filterState.statusFilter,
      model.projects,
    ],
  );

  const botGrouping = useMemo(
    () =>
      groupSessionCenterByBot({
        items: filteredItems,
        bots: model.bots,
        botLayout: model.botLayout,
        pinnedBotIds: model.pinnedBotIds,
        projects: model.projects,
        hasActiveFilter: filterState.statusFilter !== "all" || filterState.sourceFilter !== "all",
        query: filterState.searchQuery,
      }),
    [
      filteredItems,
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
    for (const item of unread) {
      if (item.botId) {
        markBotvisMobileBotReadOptimistic(envId, item.botId, item.lastActivityAt);
      }
      if (item.threadId && item.environmentId) {
        markMobileThreadVisited(item.environmentId as any, item.threadId, item.lastActivityAt);
      }
      if (item.occurrenceId) {
        markMobileScheduleRunRead({
          environmentId: envId,
          key: `occ:${item.occurrenceId}`,
          completedAt: item.lastActivityAt,
          startedAt: item.startedAt,
          scheduledAt: item.scheduledAt ?? item.startedAt ?? item.lastActivityAt,
        });
      }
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

  const [limits, setLimits] = useState<Record<string, number>>({});
  const renderProjectRow = (
    project: MobileSessionCenterProjectEntry,
    projectItems: ReadonlyArray<SessionCenterItem>,
    options?: {
      readonly isDuplicateTitle?: boolean;
      readonly ownerBotId?: string | null;
      readonly totalProjectSessionCount?: number;
    },
  ) => {
    const expanded =
      hasActiveFilter || filterState.expandedProjectKeys.includes(project.projectKey);
    const limit = limits[project.projectKey] ?? 5;
    const sublabel = options?.isDuplicateTitle
      ? [project.environmentLabel, compressBreadcrumbPath(project.path, 3)]
          .filter(Boolean)
          .join(" · ")
      : "";
    const showAllLink =
      options?.ownerBotId != null && (options.totalProjectSessionCount ?? 0) > projectItems.length;

    return (
      <View key={`${options?.ownerBotId ?? "all"}:${project.projectKey}`} className="gap-1.5">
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
              projectItems
                .slice(0, limit)
                .map((item) => (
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
            {projectItems.length > 5 ? (
              <Pressable
                accessibilityRole="button"
                style={{ minHeight: MIN_TOUCH }}
                className="justify-center px-2"
                onPress={() =>
                  setLimits((prev) => ({
                    ...prev,
                    [project.projectKey]: limit < projectItems.length ? limit + 20 : 5,
                  }))
                }
              >
                <Text textRole="caption" className="text-foreground-muted">
                  {limit < projectItems.length
                    ? t("Show more", "查看更多会话")
                    : t("Collapse", "收起历史会话")}
                </Text>
              </Pressable>
            ) : null}
            {showAllLink ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  updateFilter({
                    groupingMode: "project",
                    expandedProjectKeys: Array.from(
                      new Set([...filterState.expandedProjectKeys, project.projectKey]),
                    ),
                  });
                }}
                style={{ minHeight: MIN_TOUCH }}
                className="justify-center px-2"
              >
                <Text textRole="caption" className="font-t3-medium text-primary-text">
                  {t(
                    `View all ${options?.totalProjectSessionCount} sessions in this project`,
                    `查看该项目全部 ${options?.totalProjectSessionCount} 条`,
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
      {!filterState.historyMode ? (
        <View className="px-3.5 pt-2">
          <View className="flex-row rounded-xl bg-subtle p-1">
            {sessionCenterGroups.map((id) => {
              const active = filterState.groupingMode === id;
              return (
                <Pressable
                  key={id}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() =>
                    updateFilter({
                      groupingMode: id,
                      sourceFilter: "all",
                      statusFilter: "all",
                      searchQuery: "",
                    })
                  }
                  style={{ minHeight: MIN_TOUCH }}
                  className={cn(
                    "flex-1 items-center justify-center rounded-lg",
                    active && "bg-card",
                  )}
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
          </View>
        </View>
      ) : null}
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
                updateFilter({ searchQuery: text });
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
          <View className="flex-row flex-wrap items-center gap-1.5">
            {(["1d", "3d", "7d", "all"] as const).map((range) => {
              const active = filterState.historyTimeRange === range;
              return (
                <Pressable
                  key={range}
                  accessibilityRole="button"
                  onPress={() => updateFilter({ historyTimeRange: range })}
                  style={{ minHeight: 36 }}
                  className={cn(
                    "justify-center rounded-full px-3",
                    active ? "bg-foreground" : "bg-subtle",
                  )}
                >
                  <Text
                    textRole="caption"
                    className={active ? "font-t3-bold text-background" : "text-foreground-muted"}
                  >
                    {range === "all"
                      ? t("All", "全部")
                      : range === "1d"
                        ? t("1d", "近 1 天")
                        : range === "3d"
                          ? t("3d", "近 3 天")
                          : t("7d", "近 7 天")}
                  </Text>
                </Pressable>
              );
            })}
            <Pressable
              accessibilityRole="switch"
              accessibilityState={{ checked: filterState.includeArchived }}
              onPress={() => updateFilter({ includeArchived: !filterState.includeArchived })}
              style={{ minHeight: 36 }}
              className={cn(
                "justify-center rounded-full border px-3",
                filterState.includeArchived
                  ? "border-primary/50 bg-primary/10"
                  : "border-border-subtle bg-card",
              )}
            >
              <Text textRole="caption" className="text-foreground">
                {t("Include archived", "包含归档")}
              </Text>
            </Pressable>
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
          updateFilter({ scrollOffset: event.nativeEvent.contentOffset.y });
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
          foldedHistoryEntries.length === 0 ? (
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
                    historyTimeRange: "all",
                    includeArchived: false,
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
            foldedHistoryEntries.map((entry) => {
              if (entry.kind === "item") {
                return (
                  <SessionRow
                    identityFor={model.identityFor}
                    key={entry.item.id}
                    item={entry.item}
                    locale={locale}
                    t={t}
                    onPress={(target) => void handleSelectItem(target)}
                  />
                );
              }
              const expanded = expandedScheduleGroupKeys.has(entry.key);
              return (
                <View
                  key={entry.key}
                  className="overflow-hidden rounded-xl border border-border-subtle bg-card"
                >
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      setExpandedScheduleGroupKeys((prev) => {
                        const next = new Set(prev);
                        if (next.has(entry.key)) next.delete(entry.key);
                        else next.add(entry.key);
                        return next;
                      })
                    }
                    style={{ minHeight: MIN_TOUCH }}
                    className="flex-row items-center gap-2 px-3"
                  >
                    <SymbolView
                      name={expanded ? "chevron.down" : "chevron.right"}
                      size={12}
                      tintColorClassName="accent-icon-muted"
                    />
                    <Text
                      textRole="footnote"
                      numberOfLines={1}
                      className="min-w-0 flex-1 font-t3-semibold text-foreground"
                    >
                      {entry.scheduleName}
                    </Text>
                    <Text textRole="micro" className="tabular-nums text-foreground-muted">
                      {t(`${entry.runCount} runs`, `${entry.runCount} 次执行`)}
                    </Text>
                  </Pressable>
                  {expanded ? (
                    <View className="gap-1.5 border-t border-border-subtle p-2">
                      {entry.runs.map((run) => (
                        <SessionRow
                          identityFor={model.identityFor}
                          key={run.id}
                          item={run}
                          locale={locale}
                          t={t}
                          compact
                          onPress={(target) => void handleSelectItem(target)}
                        />
                      ))}
                    </View>
                  ) : null}
                </View>
              );
            })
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
                    {section.title} · {section.items.length}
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
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => updateFilter({ expandedRead: true })}
                      style={{ minHeight: MIN_TOUCH }}
                      className="items-center justify-center rounded-xl border border-border-subtle bg-card"
                    >
                      <Text textRole="caption" className="font-t3-medium text-primary-text">
                        {t(
                          `Show ${recentSections.hiddenReadCount} more`,
                          `展开其余 ${recentSections.hiddenReadCount} 条`,
                        )}
                      </Text>
                    </Pressable>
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
            {projectGrouping.crossProjectItems.length > 0 ? (
              <View className="gap-1.5">
                <Text textRole="caption" className="px-1 font-t3-semibold text-foreground-muted">
                  {t("Cross-project", "跨项目")} · {projectGrouping.crossProjectItems.length}
                </Text>
                {projectGrouping.crossProjectItems.map((item) => (
                  <SessionRow
                    identityFor={model.identityFor}
                    key={item.id}
                    item={item}
                    locale={locale}
                    t={t}
                    onPress={(target) => void handleSelectItem(target)}
                  />
                ))}
              </View>
            ) : null}
            {projectGrouping.noProjectItems.length > 0 ? (
              <View className="gap-1.5">
                <Text textRole="caption" className="px-1 font-t3-semibold text-foreground-muted">
                  {t("No project", "无项目")} · {projectGrouping.noProjectItems.length}
                </Text>
                {projectGrouping.noProjectItems.map((item) => (
                  <SessionRow
                    identityFor={model.identityFor}
                    key={item.id}
                    item={item}
                    locale={locale}
                    t={t}
                    onPress={(target) => void handleSelectItem(target)}
                  />
                ))}
              </View>
            ) : null}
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
                      {bucket.directItems.map((item) => (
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
                      {bucket.crossProjectItems.map((item) => (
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
                  group.project ? (
                    renderProjectRow(group.project, group.items, {
                      isDuplicateTitle: group.isDuplicateTitle,
                    })
                  ) : (
                    <View key="direct:no-project" className="gap-1.5">
                      {group.items.map((item) => (
                        <SessionRow
                          identityFor={model.identityFor}
                          key={item.id}
                          item={item}
                          locale={locale}
                          t={t}
                          onPress={(target) => void handleSelectItem(target)}
                        />
                      ))}
                    </View>
                  ),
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
                      updateFilter({
                        groupingMode: "project",
                        historyMode: false,
                        expandedProjectKeys: Array.from(
                          new Set([...filterState.expandedProjectKeys, project.projectKey]),
                        ),
                      });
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
