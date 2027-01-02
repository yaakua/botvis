import { LegendList } from "@legendapp/list/react-native";
import { isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Animated,
  Easing,
  Modal,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { StatusPill } from "../../components/StatusPill";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { cn } from "../../lib/cn";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { botvisMobileApi } from "./api";
import {
  buildBotConversationsSummary,
  resolveBotConversationMetaTag,
  resolveBotConversationPreview,
  resolveBotConversationStatusTone,
  resolveBotConversationTitlePresentation,
} from "./botConversations.logic";
import {
  DEFAULT_BOT_ID,
  collectSilentScheduleConversationIds,
  resolveBotRowStatus,
} from "./botsList.logic";
import { BotvisMobileBotAvatar, StoreSourceLabel } from "./BotvisMobileBotAvatar";
import { GlobalActiveSessionsList } from "./GlobalActiveSessionsList";
import { formatRelativeTime, useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import { useBotvisWorkspaceSnapshotView } from "./state";
import type { BotRosterItem, Conversation } from "./types";
import {
  useMobileSessionQuickSwitch,
  type MobileQuickSwitchItem,
} from "./useMobileSessionQuickSwitch";

type DrawerFilterMode = "all" | "priority";
type DrawerScopeTab = "global" | "current";

export interface BotConversationsDrawerProps {
  readonly visible: boolean;
  readonly dismissImmediately?: boolean | undefined;
  readonly bot: BotRosterItem | null;
  readonly botId: string | null;
  readonly botName: string;
  readonly currentConversationId: string | null;
  readonly currentThreadId?: ThreadId | null | undefined;
  readonly initialScope?: DrawerScopeTab | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly onClose: () => void;
  readonly onDismiss?: (() => void) | undefined;
  readonly onSelectConversation: (conversation: Conversation) => void | Promise<void>;
  readonly onSelectGlobalSession?: ((item: MobileQuickSwitchItem) => void) | undefined;
  readonly onNewConversation: () => void | Promise<void>;
}

const DRAWER_CLOSE_DURATION_MS = 180;
const DRAWER_CLOSE_FALLBACK_MS = DRAWER_CLOSE_DURATION_MS + 100;

export function BotConversationsDrawer(props: BotConversationsDrawerProps) {
  const [mounted, setMounted] = useState(props.visible);
  const [progress] = useState(() => new Animated.Value(props.visible ? 1 : 0));

  if (props.visible && !mounted) {
    setMounted(true);
  } else if (!props.visible && props.dismissImmediately && mounted) {
    setMounted(false);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives drawer slide animation and guarantees Modal unmount on close
  useEffect(() => {
    let cancelled = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    if (props.visible) {
      const animation = Animated.timing(progress, {
        toValue: 1,
        duration: 220,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      });
      animation.start();
      return () => {
        cancelled = true;
        animation.stop();
      };
    }

    if (!mounted) {
      progress.setValue(0);
      return undefined;
    }

    const finishClose = () => {
      if (cancelled) return;
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      setMounted(false);
    };

    const animation = Animated.timing(progress, {
      toValue: 0,
      duration: DRAWER_CLOSE_DURATION_MS,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start(finishClose);
    fallbackTimer = setTimeout(finishClose, DRAWER_CLOSE_FALLBACK_MS);

    return () => {
      cancelled = true;
      animation.stop();
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
      }
    };
  }, [mounted, progress, props.visible]);

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={props.onClose}
      onDismiss={props.onDismiss}
    >
      {mounted ? <BotConversationsDrawerContent {...props} progress={progress} /> : null}
    </Modal>
  );
}

function BotConversationsDrawerContent(
  props: BotConversationsDrawerProps & { readonly progress: Animated.Value },
) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const { width: windowWidth } = useWindowDimensions();
  const drawerWidth = Math.min(Math.round(windowWidth * 0.84), 340);

  const [scopeTab, setScopeTab] = useState<DrawerScopeTab>(props.initialScope ?? "current");
  const [filterMode, setFilterMode] = useState<DrawerFilterMode>("all");
  const hasGlobalSwitcher = Boolean(props.onSelectGlobalSession);
  const globalQuickSwitch = useMobileSessionQuickSwitch({
    environmentId: hasGlobalSwitcher ? props.environmentId : null,
    currentThreadId: props.currentThreadId ?? null,
    enabled: props.visible && hasGlobalSwitcher,
  });
  const currentThreadKey =
    props.environmentId !== null && props.currentThreadId != null
      ? `${props.environmentId}:${props.currentThreadId}`
      : null;
  const [fetchedState, setFetchedState] = useState<{
    readonly botId: string;
    readonly list: Conversation[];
    readonly silentIds: ReadonlyArray<string>;
  } | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const isDefaultBot = props.botId === DEFAULT_BOT_ID;
  const [proactiveEnabled, setProactiveEnabled] = useState<boolean | null>(
    isDefaultBot ? true : null,
  );
  const [proactiveSaving, setProactiveSaving] = useState(false);

  const snapshot = useBotvisWorkspaceSnapshotView(props.environmentId);
  const threadShells = useAtomValueWhileVisible(steadyNavigationThreadShellsAtom, props.visible);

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the bot's latest conversation list whenever the drawer opens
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads proactive assistant toggle state for the default Bot when drawer opens
  useEffect(() => {
    if (!props.visible || !props.environmentId || !isDefaultBot) {
      return;
    }
    let cancelled = false;
    void botvisMobileApi
      .getProactiveAssistantConfig(props.environmentId, DEFAULT_BOT_ID)
      .then((res) => {
        if (!cancelled && res) {
          setProactiveEnabled(res.enabled);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isDefaultBot, props.environmentId, props.visible]);

  const handleToggleProactive = (checked: boolean) => {
    if (!props.environmentId || !isDefaultBot || proactiveSaving) return;
    const prev = proactiveEnabled;
    void Haptics.selectionAsync().catch(() => {});
    setProactiveEnabled(checked);
    setProactiveSaving(true);
    void botvisMobileApi
      .updateProactiveAssistantConfig(props.environmentId, {
        botId: DEFAULT_BOT_ID,
        enabled: checked,
      })
      .then((res) => {
        setProactiveEnabled(res.enabled);
      })
      .catch(() => {
        setProactiveEnabled(prev);
      })
      .finally(() => {
        setProactiveSaving(false);
      });
  };

  const fetchedConversations =
    fetchedState !== null && fetchedState.botId === props.botId ? fetchedState.list : null;
  const fetchedSilentIds =
    fetchedState !== null && fetchedState.botId === props.botId ? fetchedState.silentIds : null;

  const summary = useMemo(() => {
    if (!props.botId || !props.environmentId) {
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
    snapshot.conversations,
    snapshot.occurrences,
    snapshot.silentConversationIds,
    threadShells,
  ]);

  const effectiveFilterMode: DrawerFilterMode =
    filterMode === "priority" && summary.priorityCount > 0 ? "priority" : "all";
  const visibleItems =
    effectiveFilterMode === "priority"
      ? summary.sortedItems.filter((item) => item.category !== "idle")
      : summary.sortedItems;

  const botCharacterState = props.bot ? resolveBotRowStatus(props.bot).characterState : "idle";
  const headerSubtitle =
    props.bot?.customRoleLabel?.trim() ||
    t("{count} sessions", "{count} 个会话").replace("{count}", String(summary.sortedItems.length));

  const backdropOpacity = props.progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 1],
  });
  const translateX = props.progress.interpolate({
    inputRange: [0, 1],
    outputRange: [drawerWidth, 0],
  });

  const handleSelectConversation = async (conversation: Conversation) => {
    if (busyId || creatingNew) return;
    setBusyId(conversation.id);
    await Promise.resolve(props.onSelectConversation(conversation)).catch(() => undefined);
    setBusyId(null);
  };

  const handleNewConversation = async () => {
    if (busyId || creatingNew || !props.botId) return;
    setCreatingNew(true);
    await Promise.resolve(props.onNewConversation()).catch(() => undefined);
    setCreatingNew(false);
  };

  return (
    <SafeAreaProvider style={{ flex: 1 }}>
      <View pointerEvents={props.visible ? "auto" : "none"} className="flex-1 flex-row justify-end">
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: "rgba(0, 0, 0, 0.42)", opacity: backdropOpacity },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Close Bot sessions drawer", "关闭 Bot 会话抽屉")}
            onPress={props.onClose}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>

        <Animated.View
          style={{
            width: drawerWidth,
            transform: [{ translateX }],
          }}
          className="h-full border-l border-border bg-sheet shadow-2xl"
        >
          <SafeAreaView style={{ flex: 1 }} edges={["top", "bottom", "right"]}>
            <View className="flex-row items-center gap-2.5 border-b border-border-subtle px-4 py-3">
              <BotvisMobileBotAvatar
                avatar={props.bot?.avatar ?? null}
                botId={props.botId ?? "bot"}
                size={34}
                state={botCharacterState}
                storeApp={isStoreInstalledAiApp(props.bot)}
                storeBadgeBorderClassName="border-sheet"
              />
              <View className="min-w-0 flex-1">
                <Text
                  textRole="headline"
                  className="font-t3-bold text-foreground"
                  numberOfLines={1}
                >
                  {props.botName || t("Bot", "Bot")}
                </Text>
                <View className="flex-row items-center gap-1">
                  {isStoreInstalledAiApp(props.bot) ? <StoreSourceLabel /> : null}
                  {headerSubtitle.length > 0 ? (
                    <Text className="shrink text-2xs text-foreground-muted" numberOfLines={1}>
                      {headerSubtitle}
                    </Text>
                  ) : null}
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Close", "关闭")}
                onPress={props.onClose}
                className="size-8 items-center justify-center rounded-full bg-grouped-card active:opacity-70"
              >
                <SymbolView
                  name="xmark"
                  size={14}
                  tintColorClassName="accent-foreground"
                  type="monochrome"
                />
              </Pressable>
            </View>

            {hasGlobalSwitcher ? (
              <View className="border-b border-border-subtle px-4 py-2">
                <View className="flex-row rounded-xl bg-grouped-card p-1">
                  <Pressable
                    accessibilityRole="tab"
                    accessibilityState={{ selected: scopeTab === "global" }}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      setScopeTab("global");
                    }}
                    className={cn(
                      "flex-1 flex-row items-center justify-center gap-1.5 rounded-lg py-1.5",
                      scopeTab === "global" ? "bg-card shadow-sm" : "bg-transparent",
                    )}
                  >
                    {globalQuickSwitch.remainingAttentionCount > 0 ? (
                      <View
                        className={cn(
                          "size-1.5 rounded-full",
                          globalQuickSwitch.pendingApprovalItems.length > 0
                            ? "bg-amber-500"
                            : "bg-emerald-500",
                        )}
                      />
                    ) : null}
                    <Text
                      textRole="caption"
                      className={cn(
                        scopeTab === "global"
                          ? "font-t3-semibold text-foreground"
                          : "font-t3-medium text-foreground-muted",
                      )}
                    >
                      {t("All Sessions", "全部会话")} ({globalQuickSwitch.allItems.length})
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="tab"
                    accessibilityState={{ selected: scopeTab === "current" }}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      setScopeTab("current");
                    }}
                    className={cn(
                      "flex-1 items-center justify-center rounded-lg py-1.5",
                      scopeTab === "current" ? "bg-card shadow-sm" : "bg-transparent",
                    )}
                  >
                    <Text
                      textRole="caption"
                      className={cn(
                        scopeTab === "current"
                          ? "font-t3-semibold text-foreground"
                          : "font-t3-medium text-foreground-muted",
                      )}
                    >
                      {t("This Bot", "当前 Bot")} ({summary.sortedItems.length})
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {hasGlobalSwitcher && scopeTab === "global" && props.onSelectGlobalSession ? (
              <GlobalActiveSessionsList
                model={globalQuickSwitch}
                currentThreadKey={currentThreadKey}
                onSelectItem={(item) => {
                  if (item.entry.key === currentThreadKey) {
                    props.onClose();
                    return;
                  }
                  props.onSelectGlobalSession?.(item);
                }}
              />
            ) : (
              <>
                {isDefaultBot && props.environmentId ? (
                  <View className="flex-row items-center gap-3 border-b border-border-subtle px-4 py-2.5">
                    <SymbolView name="bell.badge" size={16} tintColorClassName="accent-icon" />
                    <View className="min-w-0 flex-1">
                      <Text textRole="footnote" className="font-t3-medium text-foreground">
                        {t("Proactive Assistant", "主动助手")}
                      </Text>
                      <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
                        {proactiveEnabled === false
                          ? t("Paused for this Bot", "已关闭，可随时重新开启")
                          : t("On by default · toggle off anytime", "默认已开启，可在此关闭")}
                      </Text>
                    </View>
                    <ThemedSwitch
                      accessibilityLabel={t("Proactive Assistant", "主动助手")}
                      value={proactiveEnabled !== false}
                      disabled={proactiveEnabled === null || proactiveSaving}
                      onValueChange={(value) => void handleToggleProactive(value)}
                    />
                  </View>
                ) : null}

                <View className="flex-row flex-wrap items-center gap-2 border-b border-border-subtle px-4 py-2.5">
                  <Chip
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
                  {summary.priorityCount > 0 ? (
                    <Chip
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
                </View>

                {/* oxlint-disable-next-line t3code/require-registered-list-scroll -- drawer modal renders its own scroll surface */}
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
                  estimatedItemSize={88}
                  recycleItems
                  className="flex-1"
                  contentContainerStyle={{
                    paddingHorizontal: 12,
                    paddingTop: 10,
                    paddingBottom: 16,
                  }}
                  refreshControl={
                    <RefreshControl
                      refreshing={isRefreshing}
                      onRefresh={() => void loadConversations()}
                    />
                  }
                  renderItem={({ item }) => {
                    const isCurrent = props.currentConversationId === item.conversation.id;
                    const isBusy = busyId === item.conversation.id || creatingNew;
                    const tone = resolveBotConversationStatusTone(item.cachedThread, t);
                    const titlePresentation = resolveBotConversationTitlePresentation(
                      item.cachedThread,
                      { selected: isCurrent },
                    );
                    const metaTag = resolveBotConversationMetaTag(item.conversation, t);
                    const preview = resolveBotConversationPreview(
                      item.conversation,
                      item.cachedThread,
                    );

                    return (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={
                          item.conversation.title || t("Untitled session", "未命名会话")
                        }
                        accessibilityState={{ selected: isCurrent, disabled: isBusy }}
                        disabled={isBusy}
                        onPress={() => {
                          void Haptics.selectionAsync().catch(() => {});
                          if (isCurrent) {
                            props.onClose();
                          } else {
                            void handleSelectConversation(item.conversation);
                          }
                        }}
                        className={cn(
                          "mb-2 gap-1.5 rounded-[16px] border p-3 active:opacity-75",
                          isCurrent
                            ? "border-primary bg-primary/10"
                            : "border-border-subtle bg-card",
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
                          <Text className="text-2xs tabular-nums text-foreground-muted">
                            {formatRelativeTime(item.activityAt, locale)}
                          </Text>
                        </View>

                        <Text
                          textRole="footnote"
                          className={cn(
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

                        {metaTag || preview.length > 0 ? (
                          <View className="flex-row items-center gap-1.5">
                            {metaTag ? (
                              <View className="flex-row items-center gap-1 rounded bg-grouped-card px-1.5 py-0.5">
                                <SymbolView
                                  name={metaTag.icon}
                                  size={10}
                                  tintColorClassName="accent-icon-muted"
                                />
                                <Text
                                  className="max-w-24 text-2xs text-foreground-muted"
                                  numberOfLines={1}
                                >
                                  {metaTag.label}
                                </Text>
                              </View>
                            ) : null}
                            {preview.length > 0 ? (
                              <Text
                                textRole="caption"
                                className="min-w-0 flex-1 text-foreground-muted"
                                numberOfLines={1}
                              >
                                {preview}
                              </Text>
                            ) : null}
                          </View>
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
                            effectiveFilterMode === "priority"
                              ? t(
                                  "No active, unread, or error sessions",
                                  "暂无运行中、未读或异常会话",
                                )
                              : t("No sessions with this Bot", "该 Bot 暂无会话")
                          }
                          detail={
                            effectiveFilterMode === "priority"
                              ? t(
                                  "Switch to All to see other sessions.",
                                  "切换到「全部」查看其他会话。",
                                )
                              : t("Start a new session below.", "点击下方按钮发起新会话。")
                          }
                        />
                      </View>
                    )
                  }
                />

                <View className="border-t border-border-subtle px-4 pt-3 pb-3">
                  <Button
                    tone="primary"
                    fullWidth
                    icon="plus"
                    loading={creatingNew}
                    disabled={!props.botId || busyId !== null}
                    label={t("New session", "在此 Bot 发起新会话")}
                    onPress={() => {
                      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                      void handleNewConversation();
                    }}
                  />
                </View>
              </>
            )}
          </SafeAreaView>
        </Animated.View>
      </View>
    </SafeAreaProvider>
  );
}
