import type { EnvironmentId } from "@t3tools/contracts";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal, Platform, Pressable, type TextInputInstance, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SearchField } from "../../components/ui/SearchField";
import { cn } from "../../lib/cn";
import { appAtomRegistry } from "../../state/atom-registry";
import { useThreadShells } from "../../state/entities";
import { environmentThreadDetails } from "../../state/threads";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import type { WorkspaceListHeaderProps } from "../layout/workspace/WorkspaceListHeader.types";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import type { WorkspaceSearchTab } from "../layout/workspace/workspace-tabs-state";
import { openSettings } from "../settings/settings-navigation";
import { botvisMobileApi } from "./api";
import { BotConversationsSheet } from "./BotConversationsSheet";
import { BotsHeaderControls } from "./BotsHeaderControls";
import {
  extractLatestThreadMessagePreview,
  extractLiveTurnProgressPreview,
  isBotCompletionUnread,
  isThreadStatusRunning,
  mergeBotsWithLiveThreads,
  resolveBotRowPreview,
  resolveBotRowStatus,
  type BotRowStatus,
} from "./botsList.logic";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import { CreateBotSheet } from "./CreateBotSheet";
import { DemoConversationModal } from "./DemoConversationModal";
import {
  disableBotvisDemoMode,
  enableBotvisDemoMode,
  isBotvisDemoEnvironmentId,
} from "./demoWorkspace";
import {
  formatRelativeTime,
  localizeBuiltInBotDescription,
  useBotvisMobileLocale,
  useBotvisMobileText,
} from "./i18n";
import { isBotConversationThreadId } from "./projectIdentity";
import {
  bumpBotvisMobileRefresh,
  markBotvisMobileBotReadOptimistic,
  markBotvisMobileBotUnreadOptimistic,
  setBotvisHeaderSummary,
  setBotvisUnreadFilterOnly,
  useBotvisMobileLocalReadState,
  useBotvisUnreadFilterOnly,
  useBotvisWorkspaceSnapshot,
  useCreateBotSheetRequestVersion,
  useOpenBotConversation,
  usePrimaryBotvisEnvironment,
} from "./state";
import type { BotRosterItem, Conversation } from "./types";

interface EnrichedBotEntry {
  readonly bot: BotRosterItem;
  readonly runningCount: number;
  readonly waitingCount: number;
  readonly needsActionCount: number;
  readonly isUnread: boolean;
  readonly rowStatus: BotRowStatus;
  readonly previewText: string;
  readonly lastActivityIso: string | null;
  readonly conversations: ReadonlyArray<Conversation>;
}

function resolveErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function BotCornerDot(props: { readonly status: BotRowStatus }) {
  const { kind } = props.status;
  if (kind === "idle") {
    return null;
  }
  const colorClass =
    kind === "running"
      ? "bg-emerald-500"
      : kind === "waiting"
        ? "bg-amber-500"
        : kind === "attention"
          ? "bg-[#e54826]"
          : "bg-sky-500";
  return (
    <View
      className={cn(
        "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-screen",
        colorClass,
      )}
    />
  );
}

function BotStatusPill(props: { readonly status: BotRowStatus }) {
  const t = useBotvisMobileText();
  const { kind, count } = props.status;

  if (kind === "idle") {
    return null;
  }

  if (kind === "running") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-emerald-500/12 px-1.5 py-0.5">
        <View className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
        <Text textRole="micro" className="font-t3-medium text-emerald-500">
          {count > 1
            ? t("{count} Running", "{count} 运行中").replace("{count}", String(count))
            : t("Running", "运行中")}
        </Text>
      </View>
    );
  }

  if (kind === "waiting") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-amber-500/12 px-1.5 py-0.5">
        <View className="size-1.5 shrink-0 rounded-full bg-amber-500" />
        <Text textRole="micro" className="font-t3-medium text-amber-500">
          {count > 1
            ? t("{count} Waiting", "{count} 等待中").replace("{count}", String(count))
            : t("Waiting", "等待中")}
        </Text>
      </View>
    );
  }

  if (kind === "attention") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-[#e54826]/12 px-1.5 py-0.5">
        <View className="size-1.5 shrink-0 rounded-full bg-[#e54826]" />
        <Text textRole="micro" className="font-t3-medium text-[#e54826]">
          {count > 0
            ? t("{count} Action", "{count} 待确认").replace("{count}", String(count))
            : t("Action", "待确认")}
        </Text>
      </View>
    );
  }

  return (
    <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-sky-500/12 px-1.5 py-0.5">
      <View className="size-1.5 shrink-0 rounded-full bg-sky-500" />
      <Text textRole="micro" className="font-t3-medium text-sky-500">
        {t("Unread", "未读")}
      </Text>
    </View>
  );
}

function BotListRow(props: {
  readonly entry: EnrichedBotEntry;
  readonly locale: "zh" | "en";
  readonly busy: boolean;
  readonly isLast: boolean;
  readonly onPress: () => void;
  readonly onLongPress: () => void;
}) {
  const { entry, locale, busy, isLast } = props;
  const { bot, rowStatus } = entry;
  const timeLabel =
    rowStatus.kind !== "running" && entry.lastActivityIso
      ? formatRelativeTime(entry.lastActivityIso, locale)
      : null;

  const isHighlighted =
    rowStatus.kind === "unread" || rowStatus.kind === "running" || rowStatus.kind === "attention";
  const isAttention = rowStatus.kind === "attention";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={bot.name}
      accessibilityState={{ disabled: busy }}
      disabled={busy}
      onPress={props.onPress}
      onLongPress={props.onLongPress}
      delayLongPress={320}
      className={cn(
        "flex-row items-center gap-2.5 border-b border-border-subtle px-3.5 py-2.5 active:bg-subtle/75",
        isLast && "border-b-0",
        isAttention && "border-l-[3px] border-l-[#e54826] bg-[#e54826]/[0.06] pl-3",
        busy && "opacity-60",
      )}
    >
      <View className="relative shrink-0">
        <BotvisMobileBotAvatar
          avatar={bot.avatar}
          botId={bot.id}
          size={38}
          state={rowStatus.characterState}
        />
        <BotCornerDot status={rowStatus} />
      </View>

      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center justify-between gap-2">
          <Text
            textRole="body"
            numberOfLines={1}
            className={cn(
              "min-w-0 flex-1 text-[14.5px] leading-snug text-foreground",
              isHighlighted ? "font-t3-bold" : "font-t3-medium",
            )}
          >
            {bot.name}
          </Text>

          <View className="shrink-0 flex-row items-center gap-1.5">
            <BotStatusPill status={rowStatus} />
            {timeLabel ? (
              <Text textRole="micro" className="text-foreground-tertiary">
                {timeLabel}
              </Text>
            ) : null}
          </View>
        </View>

        <Text
          textRole="footnote"
          numberOfLines={1}
          className={cn(
            "text-[12.5px] leading-snug",
            rowStatus.kind === "running"
              ? "text-emerald-500"
              : rowStatus.kind === "attention"
                ? "text-[#e54826]"
                : rowStatus.kind === "unread"
                  ? "text-sky-500"
                  : "text-foreground-muted",
          )}
        >
          {entry.previewText}
        </Text>
      </View>
    </Pressable>
  );
}

function BotActionSheetModal(props: {
  readonly entry: EnrichedBotEntry | null;
  readonly onClose: () => void;
  readonly onNewConversation: (bot: BotRosterItem) => void;
  readonly onOpenHistory: (bot: BotRosterItem) => void;
  readonly onMarkRead: (bot: BotRosterItem) => void;
  readonly onMarkUnread: (bot: BotRosterItem) => void;
}) {
  const t = useBotvisMobileText();
  const entry = props.entry;
  const bot = entry?.bot ?? null;
  const canMarkRead = Boolean(entry?.isUnread);
  const canMarkUnread = Boolean(
    entry &&
    !entry.isUnread &&
    entry.rowStatus.kind !== "running" &&
    entry.rowStatus.kind !== "waiting" &&
    entry.bot.lastCompletedAt,
  );

  return (
    <Modal visible={entry !== null} transparent animationType="fade" onRequestClose={props.onClose}>
      <View className="flex-1 justify-end bg-backdrop">
        <Pressable className="flex-1" onPress={props.onClose} />
        <SafeAreaView
          edges={["bottom", "left", "right"]}
          className="rounded-t-[26px] border-t border-border bg-sheet px-4 pt-3 pb-4"
        >
          {bot && entry ? (
            <View className="gap-2">
              <View className="flex-row items-center gap-2.5 px-2 pb-1.5">
                <BotvisMobileBotAvatar
                  avatar={bot.avatar}
                  botId={bot.id}
                  size={32}
                  state={entry.rowStatus.characterState}
                />
                <View className="min-w-0 flex-1">
                  <Text textRole="body" numberOfLines={1} className="font-t3-bold text-foreground">
                    {bot.name}
                  </Text>
                </View>
              </View>

              <View className="overflow-hidden rounded-2xl border border-border-subtle bg-card">
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    props.onClose();
                    props.onNewConversation(bot);
                  }}
                  className="flex-row items-center gap-3 px-4 py-3.5 active:bg-subtle"
                >
                  <SymbolView name="plus.bubble" size={18} tintColorClassName="accent-icon" />
                  <Text textRole="body" className="font-t3-medium text-foreground">
                    {t("New Chat", "新建对话")}
                  </Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    props.onClose();
                    props.onOpenHistory(bot);
                  }}
                  className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                >
                  <SymbolView
                    name="bubble.left.and.bubble.right"
                    size={18}
                    tintColorClassName="accent-icon"
                  />
                  <Text textRole="body" className="font-t3-medium text-foreground">
                    {t("History ({count})", "历史会话 ({count})").replace(
                      "{count}",
                      String(entry.conversations.length),
                    )}
                  </Text>
                </Pressable>

                {canMarkRead ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      props.onClose();
                      props.onMarkRead(bot);
                    }}
                    className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                  >
                    <SymbolView
                      name="checkmark.circle"
                      size={18}
                      tintColorClassName="accent-icon"
                    />
                    <Text textRole="body" className="font-t3-medium text-foreground">
                      {t("Mark as Read", "标为已读")}
                    </Text>
                  </Pressable>
                ) : canMarkUnread ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      props.onClose();
                      props.onMarkUnread(bot);
                    }}
                    className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                  >
                    <SymbolView name="circle.fill" size={14} tintColorClassName="accent-sky-500" />
                    <Text textRole="body" className="font-t3-medium text-foreground">
                      {t("Mark as Unread", "标为未读")}
                    </Text>
                  </Pressable>
                ) : null}
              </View>

              <Pressable
                accessibilityRole="button"
                onPress={props.onClose}
                className="items-center rounded-2xl border border-border-subtle bg-card py-3.5 active:bg-subtle"
              >
                <Text textRole="body" className="font-t3-medium text-foreground-muted">
                  {t("Cancel", "取消")}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </SafeAreaView>
      </View>
    </Modal>
  );
}

export function BotsTabScreen(
  props: {
    readonly sidebar?: WorkspaceListHeaderProps["sidebar"];
  } = {},
) {
  const navigation = useNavigation();
  const locale = useBotvisMobileLocale();
  const t = useBotvisMobileText();
  const insets = useSafeAreaInsets();
  const workspace = useWorkspaceTabs();
  const selectDetail = useSelectWorkspaceDetail();
  const primaryEnv = usePrimaryBotvisEnvironment();
  const snapshot = useBotvisWorkspaceSnapshot(primaryEnv.environmentId);
  const localReadState = useBotvisMobileLocalReadState(primaryEnv.environmentId);
  const unreadFilterOnly = useBotvisUnreadFilterOnly();
  const threadShells = useThreadShells();
  const {
    openingBotId,
    openLatestOrCreateBotConversation,
    startNewBotConversation,
    openExistingConversation,
  } = useOpenBotConversation();

  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const [conversationsSheetBot, setConversationsSheetBot] = useState<BotRosterItem | null>(null);
  const [actionSheetEntry, setActionSheetEntry] = useState<EnrichedBotEntry | null>(null);
  const [demoModalBot, setDemoModalBot] = useState<BotRosterItem | null>(null);
  const [createBotSheetOpen, setCreateBotSheetOpen] = useState(false);
  const createBotRequestVersion = useCreateBotSheetRequestVersion();
  const lastCreateBotRequestRef = useRef(createBotRequestVersion);
  const isDemoMode = isBotvisDemoEnvironmentId(primaryEnv.environmentId);
  const inlineSearchRef = useRef<TextInputInstance>(null);

  useEffect(() => {
    if (createBotRequestVersion === lastCreateBotRequestRef.current) return;
    lastCreateBotRequestRef.current = createBotRequestVersion;
    if (primaryEnv.isConnected && primaryEnv.environmentId) {
      setCreateBotSheetOpen(true);
    }
  }, [createBotRequestVersion, primaryEnv.environmentId, primaryEnv.isConnected]);

  const tabsRecord = workspace?.state.tabs as
    | Partial<Record<string, { readonly query?: string }>>
    | undefined;
  const hasWorkspaceBotsTab = tabsRecord?.bots !== undefined;
  const searchQuery = hasWorkspaceBotsTab ? (tabsRecord?.bots?.query ?? "") : localSearchQuery;
  const setSearchQuery = (query: string) => {
    if (workspace && hasWorkspaceBotsTab) {
      workspace.dispatch({
        type: "query",
        query,
        tab: "bots" as WorkspaceSearchTab,
      });
    } else {
      setLocalSearchQuery(query);
    }
  };

  const { silentRefresh } = snapshot;

  useFocusEffect(
    useCallback(() => {
      void silentRefresh();
    }, [silentRefresh]),
  );

  const botEntries = useMemo<EnrichedBotEntry[]>(() => {
    const convsByBot = new Map<string, Conversation[]>();
    for (const conv of snapshot.conversations) {
      if (!conv.botId) continue;
      const bucket = convsByBot.get(conv.botId);
      if (bucket) bucket.push(conv);
      else convsByBot.set(conv.botId, [conv]);
    }

    const livePreviewByThreadKey: Record<string, string | null> = {};
    const cachedMessagePreviewByThreadKey: Record<string, string | null> = {};
    for (const thread of threadShells) {
      if (primaryEnv.environmentId && thread.environmentId !== primaryEnv.environmentId) continue;
      if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
      if (!isBotConversationThreadId(thread.id)) continue;

      const projection =
        appAtomRegistry.get(
          environmentThreadDetails.quietThreadAtom({
            environmentId: thread.environmentId,
            threadId: thread.id,
          }),
        )?.projection ?? null;
      if (!projection) continue;

      const threadKey = `${thread.environmentId}:${thread.id}`;
      if (isThreadStatusRunning(thread.runtime?.status)) {
        const preview = extractLiveTurnProgressPreview({
          turnItems: projection.turnItems,
          messages: projection.messages,
          activeRunId: thread.runtime?.activeRunId ?? thread.latestRun?.runId ?? null,
        });
        if (preview) {
          livePreviewByThreadKey[threadKey] = preview;
        }
      }

      const cachedMessage = extractLatestThreadMessagePreview(projection.messages);
      if (cachedMessage) {
        cachedMessagePreviewByThreadKey[threadKey] = cachedMessage;
      }
    }

    const mergedBots = mergeBotsWithLiveThreads({
      bots: snapshot.bots,
      conversations: snapshot.conversations,
      threads: threadShells,
      environmentId: primaryEnv.environmentId,
      livePreviewByThreadKey,
      cachedMessagePreviewByThreadKey,
    });

    const enabledBots = mergedBots.filter((bot) => bot.enabled !== false);
    const enriched = enabledBots.map((bot): EnrichedBotEntry => {
      const conversations = convsByBot.get(bot.id) ?? [];
      const latestConversation = conversations[0] ?? null;
      const runningCount = bot.running;
      const waitingCount = bot.waiting;
      const needsActionCount = bot.needsAction + bot.approvals;
      const completionUnread = isBotCompletionUnread(bot, localReadState[bot.id]);
      const rowStatus = resolveBotRowStatus(bot, undefined, completionUnread);
      const isUnread = rowStatus.kind === "unread";
      const latestConvUpdatedAt = latestConversation ? latestConversation.updatedAt : null;
      const activityCandidates = [bot.lastMessageAt, latestConvUpdatedAt, bot.updatedAt]
        .filter((iso): iso is string => Boolean(iso))
        .sort((a, b) => b.localeCompare(a));
      const lastActivityIso = activityCandidates[0] ?? null;
      const previewText = resolveBotRowPreview({
        bot,
        rowStatus,
        runningCount,
        waitingCount,
        latestConversationTitle: latestConversation?.title,
        localizeDescription: (raw) => localizeBuiltInBotDescription(raw ?? "", t),
        t,
      });

      return {
        bot,
        runningCount,
        waitingCount,
        needsActionCount,
        isUnread,
        rowStatus,
        previewText,
        lastActivityIso,
        conversations,
      };
    });

    const priorityRank = (entry: EnrichedBotEntry): number => {
      switch (entry.rowStatus.kind) {
        case "running":
          return 4;
        case "attention":
          return 3;
        case "unread":
          return 2;
        case "waiting":
          return 1;
        case "idle":
          return 0;
      }
    };

    return [...enriched].sort((a, b) => {
      const rankDiff = priorityRank(b) - priorityRank(a);
      if (rankDiff !== 0) return rankDiff;
      const timeA = a.lastActivityIso ?? "";
      const timeB = b.lastActivityIso ?? "";
      if (timeA !== timeB) return timeB.localeCompare(timeA);
      return a.bot.name.localeCompare(b.bot.name);
    });
  }, [
    localReadState,
    primaryEnv.environmentId,
    snapshot.bots,
    snapshot.conversations,
    t,
    threadShells,
  ]);

  const totalRunningCount = useMemo(
    () => botEntries.filter((entry) => entry.rowStatus.kind === "running").length,
    [botEntries],
  );
  const totalUnreadCount = useMemo(
    () => botEntries.filter((entry) => entry.isUnread).length,
    [botEntries],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish live Bots summary to shared header store for BotsHeaderControls
  useEffect(() => {
    setBotvisHeaderSummary({
      unreadCount: totalUnreadCount,
      runningCount: totalRunningCount,
      totalCount: botEntries.length,
    });
    if (totalUnreadCount === 0 && unreadFilterOnly) {
      setBotvisUnreadFilterOnly(false);
    }
  }, [botEntries.length, totalRunningCount, totalUnreadCount, unreadFilterOnly]);

  const filteredEntries = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return botEntries.filter((entry) => {
      if (unreadFilterOnly && !entry.isUnread) {
        return false;
      }
      if (!query) return true;
      const fields = [
        entry.bot.name,
        entry.bot.role,
        entry.bot.customRoleLabel,
        entry.bot.description,
        entry.previewText,
      ];
      return fields.some(
        (field) => typeof field === "string" && field.toLowerCase().includes(query),
      );
    });
  }, [botEntries, searchQuery, unreadFilterOnly]);

  const handleRefresh = async () => {
    void Haptics.selectionAsync();
    bumpBotvisMobileRefresh();
    await snapshot.refresh();
  };

  const navigateToThread = (environmentId: EnvironmentId, threadId: string) => {
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(environmentId),
        threadId,
      },
    });
  };

  const handleOpenLatest = async (bot: BotRosterItem) => {
    if (isDemoMode) {
      void Haptics.selectionAsync();
      setDemoModalBot(bot);
      return;
    }
    const fallbackMessage = t("Request failed", "请求失败");
    try {
      void Haptics.selectionAsync();
      if (primaryEnv.environmentId) {
        markBotvisMobileBotReadOptimistic(primaryEnv.environmentId, bot.id, bot.lastCompletedAt);
      }
      const res = await openLatestOrCreateBotConversation(bot);
      if (res) {
        navigateToThread(res.environmentId, String(res.threadId));
      }
    } catch (error) {
      Dialog.alert(
        t("Could not open conversation", "无法打开对话"),
        resolveErrorMessage(error, fallbackMessage),
      );
    }
  };

  const handleNewConversation = async (bot: BotRosterItem) => {
    const fallbackMessage = t("Request failed", "请求失败");
    try {
      void Haptics.selectionAsync();
      const res = await startNewBotConversation(bot);
      if (res) {
        navigateToThread(res.environmentId, String(res.threadId));
      }
    } catch (error) {
      Dialog.alert(
        t("Could not start conversation", "无法新建对话"),
        resolveErrorMessage(error, fallbackMessage),
      );
    }
  };

  const handleMarkRead = (bot: BotRosterItem) => {
    if (!primaryEnv.environmentId) return;
    void Haptics.selectionAsync();
    const readAt = markBotvisMobileBotReadOptimistic(
      primaryEnv.environmentId,
      bot.id,
      bot.lastCompletedAt,
    );
    void botvisMobileApi
      .markBotRead(primaryEnv.environmentId, bot.id, { readAt })
      .catch(() => undefined);
  };

  const handleMarkUnread = (bot: BotRosterItem) => {
    if (!primaryEnv.environmentId || !bot.lastCompletedAt) return;
    void Haptics.selectionAsync();
    markBotvisMobileBotUnreadOptimistic(primaryEnv.environmentId, bot.id, bot.lastCompletedAt);
    void botvisMobileApi
      .markBotRead(primaryEnv.environmentId, bot.id, { unread: true })
      .catch(() => undefined);
  };

  const bottomClearance = Math.max(workspace?.bottomClearance ?? 0, insets.bottom + 16);
  const openEnvironments = () => openSettings(navigation, "SettingsEnvironments");
  const canCreateBot = primaryEnv.isConnected && primaryEnv.environmentId !== null;
  const handleOpenCreateBot = () => {
    if (!canCreateBot) return;
    void Haptics.selectionAsync();
    setCreateBotSheetOpen(true);
  };
  const isFiltered = searchQuery.trim().length > 0 || unreadFilterOnly;

  return (
    <View className="flex-1 bg-screen">
      {Platform.OS === "android" ? (
        <AppBar
          title={t("Botvis, Bots", "Botvis, Bots")}
          titleContent={<BotsHeaderControls onOpenEnvironments={openEnvironments} />}
          actions={
            canCreateBot
              ? [
                  {
                    accessibilityLabel: t("Create Bot", "创建 Bot"),
                    icon: "plus",
                    onPress: handleOpenCreateBot,
                  },
                ]
              : undefined
          }
          search={{
            value: searchQuery,
            onChangeText: setSearchQuery,
            placeholder: t("Search Bots...", "搜索 Bot..."),
            accessibilityLabel: t("Search Bots", "搜索 Bot"),
          }}
        />
      ) : (
        <WorkspaceListHeader
          accessibilityLabel={t("Botvis, Bots", "Botvis, Bots")}
          tab="bots"
          sidebar={props.sidebar}
          onOpenEnvironments={openEnvironments}
          search={{
            value: searchQuery,
            onChangeText: setSearchQuery,
            placeholder: t("Search Bots...", "搜索 Bot..."),
            accessibilityLabel: t("Search Bots", "搜索 Bot"),
          }}
          filter={{
            customized: unreadFilterOnly,
            items: [
              {
                id: "bots-filter:all",
                title: t("All Bots", "全部 Bot"),
                selected: !unreadFilterOnly,
                onPress: () => setBotvisUnreadFilterOnly(false),
              },
              {
                id: "bots-filter:unread",
                title: t("Unread only", "仅看未读"),
                selected: unreadFilterOnly,
                onPress: () => setBotvisUnreadFilterOnly(true),
              },
              {
                id: "bots-action:refresh",
                title: t("Refresh", "刷新"),
                icon: "arrow.clockwise",
                onPress: () => void handleRefresh(),
              },
            ],
          }}
        />
      )}

      <ScreenContent surface="screen">
        <ScreenScrollView
          alwaysBounceVertical
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="px-0 pt-0"
          contentContainerStyle={{
            paddingBottom: bottomClearance + 12,
          }}
          refreshControl={
            <RefreshControl
              refreshing={snapshot.isRefreshing}
              onRefresh={() => void handleRefresh()}
            />
          }
        >
          {!primaryEnv.hasConnections || primaryEnv.environmentId === null ? (
            <EmptyState
              title={t("No environment connected", "未连接运行环境")}
              detail={t(
                "Add a Botvis host or desktop server to start collaborating with your Bots, or explore the built-in offline Demo Workspace.",
                "请先添加并连接一个 Botvis 主机或桌面端服务，或先体验内置离线演示空间。",
              )}
              action={
                <View className="flex-row flex-wrap items-center gap-2.5">
                  <Button
                    tone="primary"
                    label={t("Add environment", "添加环境")}
                    onPress={() => openSettings(navigation, "SettingsEnvironmentNew")}
                  />
                  <Button
                    tone="secondary"
                    label={t("Explore Demo Workspace", "体验演示空间")}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      enableBotvisDemoMode();
                    }}
                  />
                </View>
              }
            />
          ) : !primaryEnv.isConnected ? (
            <View className="gap-3">
              <EmptyState
                title={
                  primaryEnv.isConnecting
                    ? t("Connecting to host...", "正在连接主机...")
                    : t("Host disconnected", "主机未连接")
                }
                detail={
                  primaryEnv.isConnecting
                    ? t(
                        "Waiting for {host} to finish connecting.",
                        "正在等待 {host} 建立连接。",
                      ).replace("{host}", primaryEnv.label ?? t("environment", "运行环境"))
                    : t(
                        "Reconnect or switch your active Botvis host in Environments settings.",
                        "请在环境设置中重新连接或切换当前主机。",
                      )
                }
                actionLabel={t("Manage Environments", "管理环境")}
                onAction={openEnvironments}
              />
              {primaryEnv.isConnecting ? (
                <View className="items-center py-2">
                  <AppActivityIndicator colorClassName="accent-icon-muted" />
                </View>
              ) : null}
            </View>
          ) : (
            <>
              {isDemoMode ? (
                <View className="mx-3.5 my-2 flex-row items-center justify-between rounded-[14px] border border-border-subtle bg-card px-3 py-2">
                  <View className="min-w-0 flex-1 pr-2">
                    <Text textRole="footnote" className="font-t3-medium text-foreground">
                      {t("Demo Workspace (Offline)", "演示空间（离线预览）")}
                    </Text>
                    <Text textRole="caption" className="text-foreground-muted">
                      {t("Sample Bots, Projects & Schedules", "内置示例 Bot、项目与定时任务")}
                    </Text>
                  </View>
                  <View className="flex-row items-center gap-2">
                    <Pressable
                      onPress={() => openSettings(navigation, "SettingsEnvironmentNew")}
                      className="rounded-full bg-[#e54826] px-2.5 py-1"
                    >
                      <Text textRole="micro" className="font-t3-medium text-white">
                        {t("Connect", "连接主机")}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => disableBotvisDemoMode()}
                      className="rounded-full bg-surface-subtle px-2.5 py-1"
                    >
                      <Text textRole="micro" className="font-t3-medium text-foreground-muted">
                        {t("Exit", "退出")}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}
              {!hasWorkspaceBotsTab && Platform.OS === "ios" ? (
                <View className="flex-row items-center px-3.5 py-2">
                  <SearchField
                    autoFocus={false}
                    inputRef={inlineSearchRef}
                    value={searchQuery}
                    onChangeText={setSearchQuery}
                    placeholder={t("Search Bots...", "搜索 Bot...")}
                    accessibilityLabel={t("Search Bots", "搜索 Bot")}
                    clearAccessibilityLabel={t("Clear search", "清空搜索")}
                  />
                </View>
              ) : null}

              {snapshot.isLoading && botEntries.length === 0 ? (
                <View className="items-center gap-2.5 py-12">
                  <AppActivityIndicator colorClassName="accent-icon-muted" />
                  <Text textRole="footnote" className="text-foreground-muted">
                    {t("Loading Bots...", "正在加载 Bot...")}
                  </Text>
                </View>
              ) : snapshot.error && botEntries.length === 0 ? (
                <EmptyState
                  title={t("Failed to load Bots", "加载 Bot 失败")}
                  detail={snapshot.error}
                  actionLabel={t("Retry", "重试")}
                  onAction={() => void handleRefresh()}
                />
              ) : filteredEntries.length === 0 ? (
                <EmptyState
                  title={
                    isFiltered
                      ? t("No matching Bots", "未找到匹配的 Bot")
                      : t("No Bots yet", "暂无可用 Bot")
                  }
                  detail={
                    isFiltered
                      ? t(
                          "Clear search or filter to see all Bots.",
                          "清空搜索或筛选条件后可查看全部 Bot。",
                        )
                      : t(
                          "Create your first Bot to start collaborating across projects.",
                          "创建一个专属 Bot，即可在移动端随时发起对话与跨项目协作。",
                        )
                  }
                  actionLabel={
                    isFiltered ? t("Reset filters", "重置筛选") : t("Create Bot", "创建 Bot")
                  }
                  onAction={
                    isFiltered
                      ? () => {
                          setSearchQuery("");
                          setBotvisUnreadFilterOnly(false);
                        }
                      : handleOpenCreateBot
                  }
                />
              ) : (
                <>
                  <View className="flex-row items-center justify-between border-b border-border-subtle px-3.5 py-2">
                    <View className="flex-row items-center gap-2">
                      <Text textRole="caption" className="font-t3-semibold text-foreground-secondary">
                        {t("Bots · {count}", "机器人 · {count}").replace(
                          "{count}",
                          String(filteredEntries.length),
                        )}
                      </Text>
                      <Text textRole="caption" className="text-foreground-tertiary">
                        {totalRunningCount > 0
                          ? t("Running {count}", "运行中 {count}").replace(
                              "{count}",
                              String(totalRunningCount),
                            )
                          : totalUnreadCount === 0
                            ? t("All read", "全部已读")
                            : unreadFilterOnly
                              ? t("Unread only", "仅看未读")
                              : t("{count} unread", "未读 {count}").replace(
                                  "{count}",
                                  String(totalUnreadCount),
                                )}
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("Create Bot", "创建 Bot")}
                      hitSlop={6}
                      onPress={handleOpenCreateBot}
                      className="flex-row items-center gap-1 rounded-[8px] border border-border bg-subtle px-2.5 py-1 active:opacity-75"
                    >
                      <SymbolView name="plus" size={11} tintColorClassName="accent-icon" />
                      <Text textRole="micro" className="font-t3-medium text-foreground">
                        {t("New Bot", "新建 Bot")}
                      </Text>
                    </Pressable>
                  </View>

                  <View className="bg-screen">
                    {filteredEntries.map((entry, index) => (
                      <BotListRow
                        key={entry.bot.id}
                        entry={entry}
                        locale={locale}
                        busy={openingBotId === entry.bot.id}
                        isLast={index === filteredEntries.length - 1}
                        onPress={() => void handleOpenLatest(entry.bot)}
                        onLongPress={() => {
                          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                          setActionSheetEntry(entry);
                        }}
                      />
                    ))}
                  </View>
                </>
              )}
            </>
          )}
        </ScreenScrollView>
      </ScreenContent>

      <BotConversationsSheet
        visible={conversationsSheetBot !== null}
        botId={conversationsSheetBot?.id ?? null}
        botName={conversationsSheetBot?.name ?? ""}
        currentConversationId={null}
        environmentId={primaryEnv.environmentId}
        onClose={() => setConversationsSheetBot(null)}
        onSelectConversation={async (conversation) => {
          setConversationsSheetBot(null);
          const opened = await openExistingConversation(conversation);
          if (opened) {
            navigateToThread(opened.environmentId, String(opened.threadId));
          }
        }}
        onNewConversation={async () => {
          const target = conversationsSheetBot;
          setConversationsSheetBot(null);
          if (target) {
            await handleNewConversation(target);
          }
        }}
      />

      <DemoConversationModal
        visible={demoModalBot !== null}
        botId={demoModalBot?.id ?? null}
        title={demoModalBot?.name ?? "Botvis"}
        subtitle={
          demoModalBot?.customRoleLabel
            ? `${demoModalBot.customRoleLabel} · ${t("Demo Workspace", "演示空间")}`
            : undefined
        }
        onClose={() => setDemoModalBot(null)}
        onConnectHost={() => openSettings(navigation, "SettingsEnvironmentNew")}
      />

      <CreateBotSheet
        visible={createBotSheetOpen}
        environmentId={primaryEnv.environmentId}
        projects={snapshot.projects}
        onClose={() => setCreateBotSheetOpen(false)}
        onCreated={async (createdBot) => {
          setCreateBotSheetOpen(false);
          bumpBotvisMobileRefresh();
          await snapshot.refresh();
          await handleOpenLatest(createdBot);
        }}
      />

      <BotActionSheetModal
        entry={actionSheetEntry}
        onClose={() => setActionSheetEntry(null)}
        onNewConversation={(bot) => void handleNewConversation(bot)}
        onOpenHistory={(bot) => {
          void Haptics.selectionAsync();
          setConversationsSheetBot(bot);
        }}
        onMarkRead={handleMarkRead}
        onMarkUnread={handleMarkUnread}
      />
    </View>
  );
}
