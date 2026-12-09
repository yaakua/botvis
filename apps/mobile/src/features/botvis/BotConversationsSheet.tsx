import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { StatusPill } from "../../components/StatusPill";
import { cn } from "../../lib/cn";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { botvisMobileApi } from "./api";
import { formatRelativeTime, useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import { extractBotConversationIdFromThreadId } from "./projectIdentity";
import { useBotvisWorkspaceSnapshot } from "./state";
import type { Conversation } from "./types";

export interface BotConversationsSheetProps {
  readonly visible: boolean;
  readonly botId: string | null;
  readonly botName: string;
  readonly currentConversationId: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly onClose: () => void;
  readonly onSelectConversation: (conversation: Conversation) => void | Promise<void>;
  readonly onNewConversation: () => void | Promise<void>;
}

function conversationSortMs(conversation: Conversation): number {
  const parsed = Date.parse(conversation.updatedAt || conversation.createdAt || "0");
  return Number.isFinite(parsed) ? parsed : 0;
}

function isThreadRunning(thread: EnvironmentThreadShell | undefined): boolean {
  const status = thread?.runtime?.status;
  return status === "running" || status === "starting" || status === "preparing";
}

function ConversationRowCard(props: {
  readonly conversation: Conversation;
  readonly thread: EnvironmentThreadShell | undefined;
  readonly isActive: boolean;
  readonly isBusy: boolean;
  readonly locale: "zh" | "en";
  readonly onPress: () => void;
}) {
  const t = useBotvisMobileText();
  const { conversation, thread, isActive, isBusy } = props;
  const running = isThreadRunning(thread);
  const previewText =
    thread?.source.latestVisibleMessage?.text?.trim() ||
    (thread?.title && thread.title !== conversation.title ? thread.title : "") ||
    (conversation.scope === "portfolio"
      ? t("Multi-project Bot session", "多项目协作对话")
      : conversation.scope === "project"
        ? t("Project-scoped Bot session", "单项目关联对话")
        : t("Bot conversation", "Bot 独立对话"));
  const timestamp = formatRelativeTime(
    thread?.updatedAt ?? conversation.updatedAt ?? conversation.createdAt,
    props.locale,
  );

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={conversation.title}
      accessibilityState={{ selected: isActive, disabled: isBusy }}
      disabled={isBusy}
      onPress={props.onPress}
      className={cn(
        "rounded-2xl border p-3.5 active:opacity-80",
        isActive ? "border-primary bg-primary/10" : "border-border-subtle bg-grouped-card",
      )}
    >
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <SymbolView
            name={isActive ? "checkmark.circle.fill" : "bubble.left.and.bubble.right"}
            size={16}
            tintColorClassName={isActive ? "accent-primary-text" : "accent-icon-muted"}
          />
          <Text
            textRole="footnote"
            numberOfLines={1}
            className={cn(
              "min-w-0 flex-1 font-t3-bold",
              isActive ? "text-primary-text" : "text-foreground",
            )}
          >
            {conversation.title || t("Untitled conversation", "未命名对话")}
          </Text>
        </View>

        <View className="flex-row items-center gap-1.5">
          {running ? (
            <StatusPill
              size="compact"
              label={t("Running", "运行中")}
              pillClassName="bg-primary/15"
              textClassName="text-primary-text"
            />
          ) : null}
          {isActive ? (
            <StatusPill
              size="compact"
              label={t("Active", "当前")}
              pillClassName="bg-primary"
              textClassName="text-primary-foreground"
            />
          ) : null}
          <Text textRole="caption" className="text-foreground-tertiary">
            {timestamp}
          </Text>
        </View>
      </View>

      <Text
        textRole="caption"
        numberOfLines={2}
        className="mt-1.5 leading-relaxed text-foreground-muted"
      >
        {previewText}
      </Text>
    </Pressable>
  );
}

export function BotConversationsSheet(props: BotConversationsSheetProps) {
  const locale = useBotvisMobileLocale();
  const t = useBotvisMobileText();
  const snapshot = useBotvisWorkspaceSnapshot(props.visible ? props.environmentId : null);
  const threadShells = useAtomValue(steadyNavigationThreadShellsAtom);

  const [fetchedConversations, setFetchedConversations] = useState<Conversation[] | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);

  const loadConversations = useCallback(async () => {
    if (!props.environmentId || !props.botId) {
      return;
    }
    setIsRefreshing(true);
    await botvisMobileApi
      .listConversations(props.environmentId, {
        botId: props.botId,
        limit: 50,
      })
      .then((list) => {
        setFetchedConversations(list);
      })
      .catch(() => {
        // Fall back to workspace snapshot conversations when direct fetch fails.
      });
    setIsRefreshing(false);
  }, [props.botId, props.environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the bot's latest conversation list whenever the sheet opens
  useEffect(() => {
    if (!props.visible || !props.environmentId || !props.botId) {
      return;
    }
    let cancelled = false;
    void botvisMobileApi
      .listConversations(props.environmentId, {
        botId: props.botId,
        limit: 50,
      })
      .then((list) => {
        if (!cancelled) {
          setFetchedConversations(list);
        }
      })
      .catch(() => {
        // Fall back to workspace snapshot conversations when direct fetch fails.
      });
    return () => {
      cancelled = true;
    };
  }, [props.botId, props.environmentId, props.visible]);

  const threadByConversationId = useMemo(() => {
    const map = new Map<string, EnvironmentThreadShell>();
    for (const thread of threadShells) {
      if (props.environmentId && thread.environmentId !== props.environmentId) continue;
      if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
      const convId = extractBotConversationIdFromThreadId(thread.id);
      if (!convId) continue;
      const existing = map.get(convId);
      if (!existing || thread.updatedAt.localeCompare(existing.updatedAt) > 0) {
        map.set(convId, thread);
      }
    }
    return map;
  }, [props.environmentId, threadShells]);

  const conversations = useMemo(() => {
    if (!props.botId) return [];
    const byId = new Map<string, Conversation>();
    for (const conv of snapshot.conversations) {
      if (conv.botId === props.botId) byId.set(conv.id, conv);
    }
    for (const conv of fetchedConversations ?? []) {
      if (conv.botId === props.botId) byId.set(conv.id, conv);
    }
    return [...byId.values()].sort((a, b) => {
      const diff = conversationSortMs(b) - conversationSortMs(a);
      if (diff !== 0) return diff;
      return a.id.localeCompare(b.id);
    });
  }, [fetchedConversations, props.botId, snapshot.conversations]);

  const handleSelectConversation = async (conversation: Conversation) => {
    if (busyId || creatingNew) return;
    void Haptics.selectionAsync();
    setBusyId(conversation.id);
    await Promise.resolve(props.onSelectConversation(conversation)).catch(() => undefined);
    setBusyId(null);
  };

  const handleNewConversation = async () => {
    if (busyId || creatingNew) return;
    void Haptics.selectionAsync();
    setCreatingNew(true);
    await Promise.resolve(props.onNewConversation()).catch(() => undefined);
    setCreatingNew(false);
  };

  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={props.onClose}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 bg-sheet">
          <SafeAreaView style={{ flex: 1 }} edges={["top", "bottom", "left", "right"]}>
            <SheetHeader
              presentation="inline"
              title={
                props.botName
                  ? t("{name} Conversations", "{name} 的对话").replace("{name}", props.botName)
                  : t("Bot Conversations", "Bot 对话列表")
              }
              subtitle={t("{count} conversations", "{count} 个历史对话").replace(
                "{count}",
                String(conversations.length),
              )}
              onClose={props.onClose}
            />

            <ScrollView
              className="flex-1"
              contentContainerClassName="gap-2.5 px-4 pb-6 pt-2"
              refreshControl={
                <RefreshControl
                  refreshing={isRefreshing}
                  onRefresh={() => void loadConversations()}
                />
              }
            >
              {snapshot.isLoading && conversations.length === 0 ? (
                <View className="items-center py-10">
                  <AppActivityIndicator colorClassName="accent-icon-muted" />
                </View>
              ) : conversations.length === 0 ? (
                <EmptyState
                  title={t("No conversations yet", "暂无历史对话")}
                  detail={t(
                    "Start a new Bot conversation to chat across projects or run tasks.",
                    "新建一个 Bot 对话，即可开始跨项目协作或派发任务。",
                  )}
                />
              ) : (
                conversations.map((conversation) => (
                  <ConversationRowCard
                    key={conversation.id}
                    conversation={conversation}
                    thread={threadByConversationId.get(conversation.id)}
                    isActive={conversation.id === props.currentConversationId}
                    isBusy={busyId === conversation.id || creatingNew}
                    locale={locale}
                    onPress={() => void handleSelectConversation(conversation)}
                  />
                ))
              )}
            </ScrollView>

            <View className="border-t border-border-subtle bg-sheet px-4 pb-3 pt-3">
              <Button
                tone="primary"
                icon="plus"
                fullWidth
                loading={creatingNew}
                label={t("New Bot Conversation", "新建 Bot 对话")}
                onPress={() => void handleNewConversation()}
              />
            </View>
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
