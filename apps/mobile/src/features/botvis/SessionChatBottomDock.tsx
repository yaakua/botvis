import * as Haptics from "expo-haptics";
import { useContext, useState } from "react";
import { Pressable, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Reanimated, { runOnJS, useSharedValue } from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useBotvisMobileText } from "./i18n";
import { PhoneSessionDrawerControl } from "./phoneSessionDrawer.context";
import { shouldCommitSwipeUpSearch, SWIPE_UP_SEARCH_THRESHOLD } from "./phoneSessionDrawer.logic";
import type { QuickSwitchSheetCategory } from "./SessionQuickSwitchSheet";

export interface SessionChatBottomDockProps {
  readonly unreadCount: number;
  readonly runningCount: number;
  readonly pendingApprovalCount: number;
  readonly isSaved: boolean;
  readonly hasOlderBookmarkWithNewerReply: boolean;
  readonly isViewingOlderBookmark: boolean;
  readonly canSaveReply: boolean;
  readonly onOpenSwitcher: (category: QuickSwitchSheetCategory) => void;
  readonly onToggleSave: () => void;
  readonly onJumpToBookmark: () => void;
}

/**
 * Compact one-hand dock below the mobile chat composer.
 * Left pill opens the Quick Switcher sheet on tap, and opens focused Search on swipe-up.
 * Right button toggles Read Later / Done / View Saved Bookmark.
 */
export function SessionChatBottomDock(props: SessionChatBottomDockProps) {
  const t = useBotvisMobileText();
  const drawerControl = useContext(PhoneSessionDrawerControl);
  const [swipeHint, setSwipeHint] = useState<"idle" | "pull" | "release">("idle");
  const armed = useSharedValue(false);
  const showingHint = useSharedValue(false);

  const triggerArmHaptic = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  };

  const commitOpenSearch = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    setSwipeHint("idle");
    drawerControl?.openToSearch();
  };

  const swipeUpSearchGesture = usePanGesture({
    enabled: drawerControl !== undefined,
    activeOffsetY: -10,
    failOffsetY: 8,
    failOffsetX: [-14, 14],
    cancelsTouchesInView: true,
    cancelsJSResponder: true,
    onActivate: () => {
      "worklet";
      armed.set(false);
      showingHint.set(true);
      runOnJS(setSwipeHint)("pull");
    },
    onUpdate: (event) => {
      "worklet";
      const up = -event.translationY;
      if (up >= SWIPE_UP_SEARCH_THRESHOLD && !armed.get()) {
        armed.set(true);
        runOnJS(triggerArmHaptic)();
        runOnJS(setSwipeHint)("release");
      } else if (up < SWIPE_UP_SEARCH_THRESHOLD - 10 && armed.get()) {
        armed.set(false);
        runOnJS(setSwipeHint)("pull");
      }
    },
    onDeactivate: (event) => {
      "worklet";
      const shouldOpen = shouldCommitSwipeUpSearch({
        dy: event.translationY,
        velocityY: event.velocityY,
        canceled: event.canceled,
      });
      armed.set(false);
      showingHint.set(false);
      if (shouldOpen) {
        runOnJS(commitOpenSearch)();
      } else {
        runOnJS(setSwipeHint)("idle");
      }
    },
  });

  const rightLabel =
    props.isSaved && props.hasOlderBookmarkWithNewerReply && !props.isViewingOlderBookmark
      ? t("Saved", "查看标记")
      : props.isSaved
        ? t("Done", "看完了")
        : t("Read later", "稍后看");

  const handleRightPress = () => {
    void Haptics.selectionAsync().catch(() => {});
    if (props.isSaved && props.hasOlderBookmarkWithNewerReply && !props.isViewingOlderBookmark) {
      props.onJumpToBookmark();
      return;
    }
    props.onToggleSave();
  };

  return (
    <View className="relative flex-row items-center justify-between px-3 pt-0.5 pb-1">
      {swipeHint !== "idle" ? (
        <View
          pointerEvents="none"
          className="absolute -top-9 left-1/2 -translate-x-1/2 rounded-xl border border-border bg-card px-3 py-1.5 shadow-md"
        >
          <Text textRole="caption" className="font-t3-medium text-foreground">
            {swipeHint === "release"
              ? t("Release to search", "松开搜索")
              : t("Swipe up to search", "上滑搜索")}
          </Text>
        </View>
      ) : null}

      <GestureDetector gesture={swipeUpSearchGesture}>
        <Reanimated.View className="flex-row items-center rounded-xl border border-border-subtle bg-card">
          {props.pendingApprovalCount > 0 ? (
            <>
              <Pressable
                testID="chat-dock-attention-btn"
                accessibilityRole="button"
                accessibilityLabel={t("Open items needing action", "查看待处理事项")}
                accessibilityHint={t("Swipe up to open search", "上滑打开搜索")}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  props.onOpenSwitcher("attention");
                }}
                className="min-h-[40px] flex-row items-center gap-1 px-2 active:opacity-70"
              >
                <View className="size-2 rounded-full bg-adaptive-amber-700-400" />
                <Text allowFontScaling={false} className="text-[12px] text-foreground tabular-nums">
                  {t("Action", "待处理")}{" "}
                  <Text className="font-t3-semibold">{props.pendingApprovalCount}</Text>
                </Text>
              </Pressable>
              <View className="h-3.5 w-px bg-border-subtle" />
            </>
          ) : null}
          <Pressable
            testID="chat-dock-unread-btn"
            accessibilityRole="button"
            accessibilityLabel={t("Open unread sessions", "查看未读会话")}
            accessibilityHint={t("Swipe up to open search", "上滑打开搜索")}
            onPress={() => {
              void Haptics.selectionAsync().catch(() => {});
              props.onOpenSwitcher("unread");
            }}
            className="min-h-[40px] flex-row items-center gap-1.5 px-2 active:opacity-70"
          >
            <View className="size-2 rounded-full bg-adaptive-emerald-600-400" />
            <Text allowFontScaling={false} className="text-[12px] text-foreground tabular-nums">
              {t("Unread", "未读")} <Text className="font-t3-semibold">{props.unreadCount}</Text>
            </Text>
          </Pressable>
          <View className="h-3.5 w-px bg-border-subtle" />
          <Pressable
            testID="chat-dock-running-btn"
            accessibilityRole="button"
            accessibilityLabel={t("Open running sessions", "查看运行中会话")}
            onPress={() => {
              void Haptics.selectionAsync().catch(() => {});
              props.onOpenSwitcher("running");
            }}
            className="min-h-[40px] flex-row items-center gap-1 px-2 active:opacity-70"
          >
            <View className="size-2 rounded-full bg-sky-500" />
            <Text allowFontScaling={false} className="text-[12px] text-foreground tabular-nums">
              {t("Running", "运行中")}{" "}
              <Text className="font-t3-semibold">{props.runningCount}</Text>
            </Text>
            <SymbolView name="chevron.up" size={11} tintColorClassName="accent-icon-muted" />
          </Pressable>
        </Reanimated.View>
      </GestureDetector>

      <Pressable
        testID="chat-dock-read-later-btn"
        accessibilityRole="button"
        accessibilityLabel={rightLabel}
        disabled={!props.isSaved && !props.canSaveReply}
        onPress={handleRightPress}
        className={cn(
          "min-h-[40px] flex-row items-center gap-1.5 rounded-xl px-2.5 active:opacity-70",
          props.isSaved ? "bg-primary/12" : "bg-transparent",
          !props.isSaved && !props.canSaveReply && "opacity-40",
        )}
      >
        <SymbolView
          name={
            props.isSaved &&
            !(props.hasOlderBookmarkWithNewerReply && !props.isViewingOlderBookmark)
              ? "checkmark"
              : props.isSaved
                ? "bookmark.fill"
                : "bookmark"
          }
          size={15}
          tintColorClassName={props.isSaved ? "accent-primary" : "accent-icon"}
        />
        <Text
          allowFontScaling={false}
          className={cn(
            "text-[12.5px] font-t3-medium",
            props.isSaved ? "text-primary" : "text-foreground",
          )}
        >
          {rightLabel}
        </Text>
      </Pressable>
    </View>
  );
}
