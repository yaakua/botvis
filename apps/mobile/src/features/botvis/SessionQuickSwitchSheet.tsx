import {
  normalizeReplyExcerptText,
  type SavedReplyBookmark,
} from "@t3tools/client-runtime/state/read-later";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Reanimated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import { useBotvisMobileText } from "./i18n";
import { prefetchMobileThreadReplyPreview, useMobileReadLaterSnapshot } from "./readLaterStore";
import type { MobileQuickSwitchItem, MobileQuickSwitchModel } from "./useMobileSessionQuickSwitch";

export type QuickSwitchSheetCategory = "unread" | "running" | "attention" | "saved";

export interface SessionQuickSwitchSheetProps {
  readonly visible: boolean;
  readonly dismissImmediately?: boolean | undefined;
  readonly initialCategory?: QuickSwitchSheetCategory | undefined;
  readonly quickSwitch: MobileQuickSwitchModel;
  readonly onClose: () => void;
  readonly onDismiss?: (() => void) | undefined;
  readonly onSelectSession: (item: MobileQuickSwitchItem) => void;
  readonly onSelectSavedBookmark: (bookmark: SavedReplyBookmark) => void;
}

const SHEET_CLOSE_MS = 180;

export function SessionQuickSwitchSheet(props: SessionQuickSwitchSheetProps) {
  const t = useBotvisMobileText();
  const insets = useSafeAreaInsets();
  const windowHeight = useWindowDimensions().height;
  const reduceMotion = useReducedMotion();
  const readLater = useMobileReadLaterSnapshot(props.visible);
  const [overrideCategory, setOverrideCategory] = useState<QuickSwitchSheetCategory | null>(null);
  const [mounted, setMounted] = useState(props.visible);
  const translateY = useSharedValue(360);
  const backdropOpacity = useSharedValue(0);
  const isClosingShared = useSharedValue(!props.visible);
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const didNotifyDismissRef = useRef(false);

  const clearCloseFallbackTimer = useCallback(() => {
    if (closeFallbackTimerRef.current !== null) {
      clearTimeout(closeFallbackTimerRef.current);
      closeFallbackTimerRef.current = null;
    }
  }, []);

  const defaultCategory: QuickSwitchSheetCategory = props.initialCategory
    ? props.initialCategory
    : props.quickSwitch.unreadItems.length > 0
      ? "unread"
      : props.quickSwitch.runningItems.length > 0
        ? "running"
        : props.quickSwitch.pendingApprovalItems.length > 0
          ? "attention"
          : readLater.bookmarks.length > 0
            ? "saved"
            : "unread";
  const category = overrideCategory ?? defaultCategory;

  const notifyDismissOnce = () => {
    if (didNotifyDismissRef.current) return;
    didNotifyDismissRef.current = true;
    clearCloseFallbackTimer();
    if (dismissTimerRef.current !== null) {
      clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    setOverrideCategory(null);
    props.onDismiss?.();
  };

  const notifyDismissEvent = useEffectEvent(notifyDismissOnce);
  const finalizeCloseEvent = useEffectEvent(() => {
    clearCloseFallbackTimer();
    setMounted(false);
    notifyDismissOnce();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- animates sheet entry/exit when visibility toggles
  useEffect(() => {
    if (props.visible) {
      didNotifyDismissRef.current = false;
      isClosingShared.set(false);
      clearCloseFallbackTimer();
      if (reduceMotion) {
        translateY.set(0);
        backdropOpacity.set(1);
      } else {
        translateY.set(360);
        backdropOpacity.set(0);
        translateY.set(withSpring(0, { damping: 24, stiffness: 280, mass: 0.85 }));
        backdropOpacity.set(withTiming(1, { duration: 160, easing: Easing.out(Easing.cubic) }));
      }
      return;
    }
    isClosingShared.set(true);
    clearCloseFallbackTimer();
    if (props.dismissImmediately) {
      if (Platform.OS === "ios") {
        dismissTimerRef.current = setTimeout(() => {
          notifyDismissEvent();
        }, 360);
      } else {
        notifyDismissEvent();
      }
      return;
    }
    if (!mounted) return;
    if (reduceMotion) {
      notifyDismissEvent();
      return;
    }
    // Guarantee the transparent Modal unmounts even if the close animation is cancelled.
    closeFallbackTimerRef.current = setTimeout(() => {
      finalizeCloseEvent();
    }, SHEET_CLOSE_MS + 100);
    backdropOpacity.set(withTiming(0, { duration: SHEET_CLOSE_MS }));
    translateY.set(
      withTiming(360, { duration: SHEET_CLOSE_MS, easing: Easing.in(Easing.cubic) }, (done) => {
        if (done && isClosingShared.get()) {
          runOnJS(finalizeCloseEvent)();
        }
      }),
    );
  }, [
    backdropOpacity,
    clearCloseFallbackTimer,
    isClosingShared,
    mounted,
    props.dismissImmediately,
    props.visible,
    reduceMotion,
    translateY,
  ]);

  if (props.visible && !mounted) {
    setMounted(true);
  } else if (!props.visible && mounted && (props.dismissImmediately || reduceMotion)) {
    setMounted(false);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears fallback modal dismiss timers on unmount
  useEffect(() => {
    return () => {
      clearCloseFallbackTimer();
      if (dismissTimerRef.current !== null) {
        clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
      }
    };
  }, [clearCloseFallbackTimer]);

  const visibleItems = useMemo(() => {
    if (category === "unread") return props.quickSwitch.unreadItems;
    if (category === "running") return props.quickSwitch.runningItems;
    if (category === "attention") return props.quickSwitch.pendingApprovalItems;
    return [];
  }, [
    category,
    props.quickSwitch.pendingApprovalItems,
    props.quickSwitch.runningItems,
    props.quickSwitch.unreadItems,
  ]);

  // Lazy read-only preview prefetch for visible project threads lacking excerpts.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prefetches read-only reply previews for visible quick-switch rows without marking read
  useEffect(() => {
    if (!props.visible || category === "saved") return;
    for (const item of visibleItems.slice(0, 8)) {
      const threadKey = item.entry.key;
      if (item.conversation?.lastMessagePreview?.trim()) continue;
      if (readLater.previewByThreadKey[threadKey]?.replyText) continue;
      prefetchMobileThreadReplyPreview(
        String(item.entry.environmentId),
        String(item.entry.threadId),
      );
    }
  }, [category, props.visible, readLater.previewByThreadKey, visibleItems]);

  const sheetDragGesture = usePanGesture({
    enabled: props.visible,
    activeOffsetY: 10,
    failOffsetY: -10,
    onUpdate: (event) => {
      "worklet";
      if (isClosingShared.get()) return;
      translateY.set(Math.max(0, event.translationY));
    },
    onDeactivate: (event) => {
      "worklet";
      if (isClosingShared.get()) return;
      if (!event.canceled && (event.translationY > 56 || event.velocityY > 420)) {
        isClosingShared.set(true);
        runOnJS(props.onClose)();
        return;
      }
      translateY.set(withSpring(0, { damping: 24, stiffness: 280, mass: 0.85 }));
    },
  });

  const sheetAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  const backdropAnimatedStyle = useAnimatedStyle(() => ({
    opacity: backdropOpacity.value,
  }));

  const tabs: ReadonlyArray<{
    readonly id: QuickSwitchSheetCategory;
    readonly label: string;
    readonly count: number;
  }> = [
    { id: "unread", label: t("Unread", "未读"), count: props.quickSwitch.unreadItems.length },
    { id: "running", label: t("Running", "运行中"), count: props.quickSwitch.runningItems.length },
    {
      id: "attention",
      label: t("Action", "待处理"),
      count: props.quickSwitch.pendingApprovalItems.length,
    },
    { id: "saved", label: t("Later", "稍后看"), count: readLater.bookmarks.length },
  ];

  const emptyMessage =
    category === "unread"
      ? t("No unread replies right now.", "暂时没有未读回复")
      : category === "running"
        ? t("No sessions running right now.", "当前没有运行中的会话")
        : category === "attention"
          ? t("Nothing waiting on your action.", "没有等待你处理的事项")
          : t(
              "No saved replies yet. Tap Read later below the chat composer.",
              "还没有标记的回复，点聊天框下的「稍后看」即可加入",
            );

  if (!mounted && !props.visible) {
    return null;
  }

  return (
    <Modal
      visible={mounted || props.visible}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={props.onClose}
      onDismiss={notifyDismissOnce}
    >
      <View className="flex-1 justify-end">
        <Reanimated.View style={[StyleSheet.absoluteFill, backdropAnimatedStyle]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Close quick switcher", "收起快速切换")}
            className="flex-1 bg-black/50"
            onPress={props.onClose}
          />
        </Reanimated.View>

        <Reanimated.View
          style={[
            sheetAnimatedStyle,
            {
              maxHeight: Math.min(windowHeight * 0.72, 460),
              paddingBottom: Math.max(insets.bottom, 8),
            },
          ]}
          className="w-full rounded-t-3xl border border-b-0 border-border bg-card px-3 pt-1.5 shadow-2xl"
        >
          <GestureDetector gesture={sheetDragGesture}>
            <View>
              <View className="mx-auto mt-1 h-1 w-9 rounded-full bg-foreground-muted/35" />
              <View className="h-12 flex-row items-center justify-between px-2">
                <View className="flex-row items-center gap-2">
                  <Text textRole="headline" className="font-t3-semibold text-foreground">
                    {t("Quick switch", "快速切换")}
                  </Text>
                  <Text textRole="caption" className="text-foreground-muted">
                    {t("All sessions", "全部会话")}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("Close quick switcher", "收起快速切换")}
                  onPress={props.onClose}
                  className="size-10 items-center justify-center rounded-full active:opacity-70"
                >
                  <SymbolView name="xmark" size={16} tintColorClassName="accent-icon" />
                </Pressable>
              </View>
            </View>
          </GestureDetector>

          <ScrollView
            style={{ maxHeight: 248 }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator
          >
            {category === "saved" ? (
              readLater.bookmarks.length === 0 ? (
                <Text className="px-3 py-8 text-center text-sm text-foreground-muted">
                  {emptyMessage}
                </Text>
              ) : (
                readLater.bookmarks.map((bookmark) => (
                  <Pressable
                    key={bookmark.id}
                    accessibilityRole="button"
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      props.onSelectSavedBookmark(bookmark);
                    }}
                    className="min-h-[64px] flex-row items-start gap-2.5 border-b border-border-subtle/50 px-2 py-2.5 active:opacity-70"
                  >
                    <View className="mt-0.5 size-7 items-center justify-center rounded-full bg-primary/12">
                      <SymbolView
                        name="bookmark.fill"
                        size={14}
                        tintColorClassName="accent-primary"
                      />
                    </View>
                    <View className="min-w-0 flex-1">
                      <View className="flex-row items-center justify-between gap-2">
                        <Text
                          numberOfLines={1}
                          className="min-w-0 flex-1 text-[14.5px] font-t3-semibold text-foreground"
                        >
                          {bookmark.title}
                        </Text>
                        <Text
                          numberOfLines={1}
                          textRole="caption"
                          className="shrink-0 text-foreground-muted"
                        >
                          {bookmark.botName || bookmark.projectName || ""}
                        </Text>
                      </View>
                      <Text
                        numberOfLines={1}
                        textRole="caption"
                        className="mt-1 text-[12.5px] text-foreground-muted"
                      >
                        {bookmark.replyText}
                      </Text>
                    </View>
                  </Pressable>
                ))
              )
            ) : visibleItems.length === 0 ? (
              <Text className="px-3 py-8 text-center text-sm text-foreground-muted">
                {emptyMessage}
              </Text>
            ) : (
              visibleItems.map((item) => {
                const threadKey = item.entry.key;
                const isSaved = Boolean(readLater.bookmarksByThreadKey[threadKey]);
                const excerpt = normalizeReplyExcerptText(
                  readLater.previewByThreadKey[threadKey]?.replyText ??
                    item.conversation?.lastMessagePreview ??
                    readLater.recentlyViewedByThreadKey[threadKey]?.replyText ??
                    "",
                  140,
                );
                return (
                  <Pressable
                    key={threadKey}
                    accessibilityRole="button"
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      props.onSelectSession(item);
                    }}
                    className="min-h-[64px] flex-row items-start gap-2.5 border-b border-border-subtle/50 px-2 py-2.5 active:opacity-70"
                  >
                    <View className="mt-0.5 size-7 items-center justify-center">
                      {item.bot ? (
                        <BotvisMobileBotAvatar
                          botId={item.bot.id}
                          avatar={item.bot.avatar}
                          size={28}
                          storeApp={isStoreInstalledAiApp(item.bot)}
                        />
                      ) : item.project ? (
                        <View className="size-7 items-center justify-center rounded-lg bg-subtle">
                          <ProjectFavicon
                            environmentId={item.project.environmentId}
                            projectTitle={item.project.title}
                            workspaceRoot={item.project.workspaceRoot}
                            faviconPath={item.project.faviconPath}
                            projectIcon={item.project.projectIcon}
                            size={16}
                          />
                        </View>
                      ) : (
                        <View className="size-7 items-center justify-center rounded-lg bg-subtle">
                          <SymbolView
                            name="folder.fill"
                            size={14}
                            tintColorClassName="accent-icon"
                          />
                        </View>
                      )}
                    </View>
                    <View className="min-w-0 flex-1">
                      <View className="flex-row items-center gap-1.5">
                        <Text
                          numberOfLines={1}
                          className="min-w-0 flex-1 text-[14.5px] font-t3-semibold text-foreground"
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
                        <Text
                          numberOfLines={1}
                          textRole="caption"
                          className="max-w-[32%] shrink-0 text-foreground-muted"
                        >
                          {item.ownerName}
                        </Text>
                      </View>
                      <Text
                        numberOfLines={1}
                        textRole="caption"
                        className="mt-1 text-[12.5px] text-foreground-muted"
                      >
                        {excerpt || item.ownerName}
                      </Text>
                    </View>
                  </Pressable>
                );
              })
            )}
          </ScrollView>

          <View className="mt-1 flex-row gap-1 border-t border-border-subtle pt-2">
            {tabs.map((tab) => {
              const active = category === tab.id;
              return (
                <Pressable
                  key={tab.id}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setOverrideCategory(tab.id);
                  }}
                  className={cn(
                    "min-h-[44px] flex-1 flex-row items-center justify-center gap-1 rounded-xl px-1 active:opacity-75",
                    active ? "bg-primary/16" : "bg-transparent",
                  )}
                >
                  <Text
                    allowFontScaling={false}
                    numberOfLines={1}
                    className={cn(
                      "text-[12.5px] tabular-nums",
                      active ? "font-t3-semibold text-primary" : "text-foreground-muted",
                    )}
                  >
                    {tab.label} {tab.count}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Reanimated.View>
      </View>
    </Modal>
  );
}
