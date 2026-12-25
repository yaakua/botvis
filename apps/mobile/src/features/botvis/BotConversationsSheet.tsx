import { LegendList } from "@legendapp/list/react-native";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Modal, Platform, Pressable, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { StatusPill } from "../../components/StatusPill";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { useThreadShells } from "../../state/entities";
import { botvisMobileApi } from "./api";
import {
  buildBotConversationsSummary,
  resolveBotConversationMetaTag,
  resolveBotConversationPreview,
  resolveBotConversationStatusTone,
  resolveBotConversationTitlePresentation,
} from "./botConversations.logic";
import { collectSilentScheduleConversationIds } from "./botsList.logic";
import { formatRelativeTime, useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import { useBotvisWorkspaceSnapshotView } from "./state";
import type { Conversation } from "./types";

type SessionFilterMode = "all" | "priority" | "active";

export interface BotConversationsSheetProps {
  readonly visible: boolean;
  readonly botId: string | null;
  readonly botName: string;
  readonly currentConversationId: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly onClose: () => void;
  readonly onDismiss?: (() => void) | undefined;
  readonly onSelectConversation: (conversation: Conversation) => void | Promise<void>;
  readonly onNewConversation: () => void | Promise<void>;
}

export function BotConversationsSheet(props: BotConversationsSheetProps) {
  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
      onRequestClose={props.onClose}
      onDismiss={props.onDismiss}
    >
      {props.visible ? <BotConversationsSheetContent {...props} /> : null}
    </Modal>
  );
}

function BotConversationsSheetContent(props: BotConversationsSheetProps) {
  const locale = useBotvisMobileLocale();
  const t = useBotvisMobileText();
  const snapshot = useBotvisWorkspaceSnapshotView(props.environmentId);
  const threadShells = useThreadShells();

  const [filterMode, setFilterMode] = useState<SessionFilterMode>("all");
  const [fetchedState, setFetchedState] = useState<{
    readonly botId: string;
    readonly list: Conversation[];
    readonly silentIds: ReadonlyArray<string>;
  } | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);

  const loadConversations = useCallback(async () => {
    const botId = props.botId;
    if (!props.environmentId || !botId) {
      return;
    }
    setIsRefreshing(true);
    await botvisMobileApi
      .listConversationsWithMeta(props.environmentId, {
        botId,
        limit: 50,
        excludeSilent: true,
        summary: true,
      })
      .then((res) => {
        setFetchedState({
          botId,
          list: res.conversations,
          silentIds: res.silentConversationIds,
        });
      })
      .catch(() => {
        // Fall back to workspace snapshot conversations when direct fetch fails.
      });
    setIsRefreshing(false);
  }, [props.botId, props.environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the bot's latest conversation list whenever the sheet opens
  useEffect(() => {
    const botId = props.botId;
    if (!props.visible || !props.environmentId || !botId) {
      return;
    }
    let cancelled = false;
    void botvisMobileApi
      .listConversationsWithMeta(props.environmentId, {
        botId,
        limit: 50,
        excludeSilent: true,
        summary: true,
      })
      .then((res) => {
        if (!cancelled) {
          setFetchedState({
            botId,
            list: res.conversations,
            silentIds: res.silentConversationIds,
          });
        }
      })
      .catch(() => {
        // Fall back to workspace snapshot conversations when direct fetch fails.
      });
    return () => {
      cancelled = true;
    };
  }, [props.botId, props.environmentId, props.visible]);

  const fetchedConversations =
    fetchedState !== null && fetchedState.botId === props.botId ? fetchedState.list : null;
  const fetchedSilentIds =
    fetchedState !== null && fetchedState.botId === props.botId ? fetchedState.silentIds : null;

  const summary = useMemo(() => {
    if (!props.visible || !props.botId || !props.environmentId) {
      return {
        sortedItems: [],
        activeCount: 0,
        abnormalCount: 0,
        unreadCount: 0,
        priorityCount: 0,
      };
    }
    const byId = new Map<string, Conversation>();
    for (const conv of snapshot.conversations) {
      if (conv.botId === props.botId) byId.set(conv.id, conv);
    }
    for (const conv of fetchedConversations ?? []) {
      if (conv.botId === props.botId) byId.set(conv.id, conv);
    }
    const mergedConversations = [...byId.values()];
    const silentConversationIds = collectSilentScheduleConversationIds({
      conversations: mergedConversations,
      silentConversationIds:
        fetchedSilentIds && fetchedSilentIds.length > 0
          ? fetchedSilentIds
          : snapshot.silentConversationIds,
      occurrences: snapshot.occurrences,
    });
    return buildBotConversationsSummary({
      environmentId: props.environmentId,
      conversations: mergedConversations,
      threads: threadShells,
      silentConversationIds,
      currentConversationId: props.currentConversationId,
    });
  }, [
    fetchedConversations,
    fetchedSilentIds,
    props.botId,
    props.currentConversationId,
    props.environmentId,
    props.visible,
    snapshot.conversations,
    snapshot.occurrences,
    snapshot.silentConversationIds,
    threadShells,
  ]);

  const effectiveFilterMode: SessionFilterMode =
    filterMode === "priority" && summary.priorityCount <= summary.activeCount ? "all" : filterMode;

  const visibleItems =
    effectiveFilterMode === "active"
      ? summary.sortedItems.filter((item) => item.category === "running")
      : effectiveFilterMode === "priority"
        ? summary.sortedItems.filter((item) => item.category !== "idle")
        : summary.sortedItems;

  const handleSelectConversation = async (conversation: Conversation) => {
    if (busyId || creatingNew) return;
    void Haptics.selectionAsync().catch(() => {});
    setBusyId(conversation.id);
    await Promise.resolve(props.onSelectConversation(conversation)).catch(() => undefined);
    setBusyId(null);
  };

  const handleNewConversation = async () => {
    if (busyId || creatingNew || !props.botId) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setCreatingNew(true);
    await Promise.resolve(props.onNewConversation()).catch(() => undefined);
    setCreatingNew(false);
  };

  return (
    <SafeAreaProvider style={{ flex: 1 }}>
      <View className="flex-1 bg-sheet">
        <SafeAreaView style={{ flex: 1 }}>
          <SheetHeader
            presentation="inline"
            title={props.botName || t("Bot Sessions", "Bot 会话")}
            subtitle={t("{count} sessions", "{count} 个会话").replace(
              "{count}",
              String(summary.sortedItems.length),
            )}
            onClose={props.onClose}
            accessibilityLabel={t("Close Bot sessions", "关闭 Bot 会话")}
          />

          <View className="flex-row flex-wrap items-center gap-1.5 border-b border-border-subtle px-3.5 pb-2.5">
            <Chip
              variant="neutral"
              label={t(
                `All (${summary.sortedItems.length})`,
                `全部 (${summary.sortedItems.length})`,
              )}
              selected={effectiveFilterMode === "all"}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                setFilterMode("all");
              }}
            />
            {summary.priorityCount > summary.activeCount ? (
              <Chip
                variant="neutral"
                label={t(
                  `Active & Unread (${summary.priorityCount})`,
                  `运行/未读/异常 (${summary.priorityCount})`,
                )}
                selected={effectiveFilterMode === "priority"}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setFilterMode("priority");
                }}
              />
            ) : null}
            <Chip
              variant="neutral"
              label={t(`Running (${summary.activeCount})`, `运行中 (${summary.activeCount})`)}
              selected={effectiveFilterMode === "active"}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                setFilterMode("active");
              }}
            />
          </View>

          {/* oxlint-disable-next-line t3code/require-registered-list-scroll -- Modal sheet with inline SheetHeader; no navigation header to register with. */}
          <LegendList
            data={visibleItems}
            extraData={{
              effectiveFilterMode,
              locale,
              currentConversationId: props.currentConversationId,
              busyId,
              creatingNew,
            }}
            keyExtractor={(item) => item.conversation.id}
            estimatedItemSize={86}
            recycleItems
            className="flex-1"
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 24 }}
            refreshControl={
              <RefreshControl
                refreshing={isRefreshing}
                onRefresh={() => void loadConversations()}
              />
            }
            renderItem={({ item }) => {
              const isCurrent = item.conversation.id === props.currentConversationId;
              const isBusy = busyId === item.conversation.id || creatingNew;
              const tone = resolveBotConversationStatusTone(item.cachedThread, t);
              const titlePresentation = resolveBotConversationTitlePresentation(item.cachedThread, {
                selected: isCurrent,
              });
              const metaTag = resolveBotConversationMetaTag(item.conversation, t);
              const preview = resolveBotConversationPreview(item.conversation, item.cachedThread);

              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    item.conversation.title || t("Untitled session", "未命名会话")
                  }
                  accessibilityState={{ selected: isCurrent, disabled: isBusy }}
                  disabled={isBusy}
                  onPress={() => void handleSelectConversation(item.conversation)}
                  className={cn(
                    "mb-2.5 gap-2 rounded-[18px] border p-3.5 active:opacity-75",
                    isCurrent ? "border-primary bg-primary/10" : "border-border bg-card",
                  )}
                >
                  <View className="flex-row items-center justify-between gap-2">
                    <View className="flex-row items-center gap-1.5">
                      <StatusPill {...tone} size="compact" />
                      {isCurrent ? (
                        <StatusPill
                          size="compact"
                          label={t("Current", "当前")}
                          pillClassName="bg-primary"
                          textClassName="text-primary-foreground"
                        />
                      ) : null}
                    </View>
                    <View className="flex-row items-center gap-1.5">
                      {metaTag ? (
                        <View className="flex-row items-center gap-1 rounded-md bg-grouped-card px-2 py-0.5">
                          <SymbolView
                            name={metaTag.icon}
                            size={11}
                            tintColorClassName="accent-icon-muted"
                          />
                          <Text
                            className="max-w-32 text-2xs text-foreground-muted"
                            numberOfLines={1}
                          >
                            {metaTag.label}
                          </Text>
                        </View>
                      ) : null}
                      <Text className="text-2xs tabular-nums text-foreground-muted">
                        {formatRelativeTime(item.activityAt, locale)}
                      </Text>
                    </View>
                  </View>

                  <View className="flex-row items-center justify-between gap-2">
                    <Text
                      textRole="body"
                      className={cn(
                        "min-w-0 flex-1",
                        isCurrent
                          ? "font-t3-bold text-primary-text"
                          : cn(
                              titlePresentation.bold && "font-t3-medium",
                              titlePresentation.colorClassName,
                            ),
                      )}
                      numberOfLines={1}
                    >
                      {item.conversation.title || t("Untitled session", "未命名会话")}
                    </Text>
                    <SymbolView
                      name="chevron.right"
                      size={14}
                      tintColorClassName="accent-chevron"
                      type="monochrome"
                    />
                  </View>

                  {preview.length > 0 ? (
                    <Text textRole="caption" className="text-foreground-muted" numberOfLines={2}>
                      {preview}
                    </Text>
                  ) : null}
                </Pressable>
              );
            }}
            ListEmptyComponent={
              snapshot.isLoading && summary.sortedItems.length === 0 ? (
                <View className="items-center py-10">
                  <AppActivityIndicator colorClassName="accent-icon-muted" />
                </View>
              ) : (
                <View className="pt-8">
                  <EmptyState
                    variant="plain"
                    title={
                      effectiveFilterMode === "active"
                        ? t("No running sessions", "暂无运行中的会话")
                        : effectiveFilterMode === "priority"
                          ? t("No active, unread, or error sessions", "暂无运行中、未读或异常会话")
                          : t("No sessions with this Bot", "该 Bot 暂无会话")
                    }
                    detail={
                      effectiveFilterMode !== "all"
                        ? t(
                            "Switch to All or start a new session with this Bot.",
                            "可切换到「全部」查看历史会话，或直接发起新会话。",
                          )
                        : t(
                            "Start a new Bot session to chat across projects or run tasks.",
                            "发起一个新的 Bot 会话，即可开始跨项目协作或派发任务。",
                          )
                    }
                  />
                </View>
              )
            }
          />

          <View className="border-t border-border-subtle bg-sheet px-4 pt-3 pb-3">
            <Button
              tone="primary"
              icon="plus"
              fullWidth
              loading={creatingNew}
              disabled={!props.botId || busyId !== null}
              label={t("Start new session with this Bot", "在此 Bot 发起新会话")}
              onPress={() => void handleNewConversation()}
            />
          </View>
        </SafeAreaView>
      </View>
    </SafeAreaProvider>
  );
}
