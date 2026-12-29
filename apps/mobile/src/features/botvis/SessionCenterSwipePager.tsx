import * as Haptics from "expo-haptics";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { I18nManager, Platform, Pressable, useWindowDimensions, View } from "react-native";
import Reanimated, {
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
} from "react-native-reanimated";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { MobileSessionCenterGroupingMode } from "./sessionCenter.logic";
import {
  SESSION_CENTER_PAGER_GROUPS,
  getSessionCenterGroupIndex,
  isSessionCenterPagerSettledAtBoundary,
  resolveSettledSessionCenterPagerGroup,
  shouldMountSessionCenterPagerPage,
} from "./sessionCenterPager.logic";

const MIN_TOUCH = Platform.OS === "android" ? 48 : 44;

export interface SessionCenterSwipeTabItem {
  readonly id: MobileSessionCenterGroupingMode;
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly badge?: {
    readonly text: string;
    readonly color: string;
  } | null;
}

interface PagerProps {
  readonly compact?: boolean;
  readonly tabs: ReadonlyArray<SessionCenterSwipeTabItem>;
  readonly activeGroup: MobileSessionCenterGroupingMode;
  readonly showTabBar: boolean;
  readonly scrollEnabled: boolean;
  readonly tabBarTopPadding?: number | undefined;
  readonly onSelectGroup: (group: MobileSessionCenterGroupingMode) => void;
  readonly onReselectActiveGroup: () => void;
  readonly renderPage: (group: MobileSessionCenterGroupingMode) => ReactNode;
}
export function SessionCenterSwipePager(props: PagerProps) {
  if (props.compact) return props.renderPage(props.activeGroup);
  return <SwipePages {...props} />;
}
function SwipePages(props: PagerProps) {
  const {
    activeGroup,
    onReselectActiveGroup,
    onSelectGroup,
    renderPage,
    scrollEnabled,
    showTabBar,
    tabBarTopPadding,
    tabs,
  } = props;
  const { width: windowWidth } = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const activeGroupIndex = getSessionCenterGroupIndex(activeGroup);
  const [pagerWidth, setPagerWidth] = useState(0);
  const [tabBarWidth, setTabBarWidth] = useState(0);
  const [visitedPageIndices, setVisitedPageIndices] = useState<ReadonlySet<number>>(
    () => new Set([activeGroupIndex]),
  );
  const pagerRef = useRef<Reanimated.ScrollView>(null);
  const programmaticTargetIndexRef = useRef<number | null>(null);
  const lastSwipedGroupRef = useRef<MobileSessionCenterGroupingMode | null>(null);
  const lastSyncedWidthRef = useRef(0);
  const effectivePagerWidth = pagerWidth > 0 ? pagerWidth : windowWidth;
  const pagerWidthShared = useSharedValue(effectivePagerWidth);
  const pagerProgress = useSharedValue(activeGroupIndex);

  const pagerScrollHandler = useAnimatedScrollHandler((event) => {
    const width = pagerWidthShared.value;
    if (width <= 0) return;
    const maxIndex = SESSION_CENTER_PAGER_GROUPS.length - 1;
    const raw = event.contentOffset.x / width;
    const clamped = raw < 0 ? 0 : raw > maxIndex ? maxIndex : raw;
    pagerProgress.set(clamped);
  });

  const tabItemWidth = tabBarWidth > 0 ? tabBarWidth / SESSION_CENTER_PAGER_GROUPS.length : 0;
  const rtlDirection = I18nManager.isRTL ? -1 : 1;
  const tabIndicatorStyle = useAnimatedStyle(
    () => ({
      transform: [{ translateX: pagerProgress.value * tabItemWidth * rtlDirection }],
    }),
    [rtlDirection, tabItemWidth],
  );

  const handleSelectTab = (id: MobileSessionCenterGroupingMode) => {
    const targetIndex = getSessionCenterGroupIndex(id);
    if (activeGroup === id) {
      onReselectActiveGroup();
      return;
    }
    void Haptics.selectionAsync().catch(() => {});
    setVisitedPageIndices((prev) =>
      prev.has(targetIndex) ? prev : new Set([...prev, targetIndex]),
    );
    lastSwipedGroupRef.current = null;
    programmaticTargetIndexRef.current = targetIndex;
    onSelectGroup(id);
    if (effectivePagerWidth > 0) {
      const animated = !reduceMotion;
      pagerRef.current?.scrollTo({ x: targetIndex * effectivePagerWidth, animated });
      if (!animated) {
        pagerProgress.set(targetIndex);
        programmaticTargetIndexRef.current = null;
      }
    } else {
      pagerProgress.set(targetIndex);
      programmaticTargetIndexRef.current = null;
    }
  };

  const handlePagerSettle = (offsetX: number) => {
    const settled = resolveSettledSessionCenterPagerGroup({
      offsetX,
      pageWidth: effectivePagerWidth,
      currentGroup: activeGroup,
      programmaticTargetIndex: programmaticTargetIndexRef.current,
    });
    if (settled.clearProgrammaticTarget) {
      programmaticTargetIndexRef.current = null;
      pagerProgress.set(settled.settledIndex);
      return;
    }
    if (settled.nextGroup !== null) {
      void Haptics.selectionAsync().catch(() => {});
      setVisitedPageIndices((prev) =>
        prev.has(settled.settledIndex) ? prev : new Set([...prev, settled.settledIndex]),
      );
      lastSwipedGroupRef.current = settled.nextGroup;
      pagerProgress.set(settled.settledIndex);
      onSelectGroup(settled.nextGroup);
    }
  };

  const syncPagerOffsetForWidth = (width: number, contentWidth?: number) => {
    if (width <= 0) return;
    if (
      contentWidth !== undefined &&
      contentWidth < width * SESSION_CENTER_PAGER_GROUPS.length - 1
    ) {
      return;
    }
    if (lastSyncedWidthRef.current === width) return;
    lastSyncedWidthRef.current = width;
    programmaticTargetIndexRef.current = null;
    pagerProgress.set(activeGroupIndex);
    pagerRef.current?.scrollTo({ x: activeGroupIndex * width, animated: false });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aligns imperative horizontal pager scroll position when activeGroup changes externally or width resizes
  useEffect(() => {
    if (effectivePagerWidth > 0) {
      pagerWidthShared.set(effectivePagerWidth);
    }
    if (lastSwipedGroupRef.current === activeGroup) {
      lastSwipedGroupRef.current = null;
      return;
    }
    if (programmaticTargetIndexRef.current === activeGroupIndex) {
      return;
    }
    if (effectivePagerWidth <= 0) {
      pagerProgress.set(activeGroupIndex);
      return;
    }
    const animated = !reduceMotion && lastSyncedWidthRef.current === effectivePagerWidth;
    programmaticTargetIndexRef.current = animated ? activeGroupIndex : null;
    pagerRef.current?.scrollTo({ x: activeGroupIndex * effectivePagerWidth, animated });
    if (!animated) {
      pagerProgress.set(activeGroupIndex);
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refs are stable across renders; only activeGroup, width, and motion preference should resync the pager
  }, [
    activeGroup,
    activeGroupIndex,
    effectivePagerWidth,
    pagerProgress,
    pagerWidthShared,
    reduceMotion,
  ]);

  return (
    <View collapsable={false} style={{ flex: 1 }} className="flex-1 bg-screen">
      {showTabBar ? (
        <View
          className="px-2 pt-1"
          style={tabBarTopPadding !== undefined ? { paddingTop: tabBarTopPadding } : undefined}
        >
          <View
            onLayout={(event) => {
              const nextWidth = event.nativeEvent.layout.width;
              if (nextWidth > 0 && nextWidth !== tabBarWidth) {
                setTabBarWidth(nextWidth);
              }
            }}
            className="flex-row items-center"
          >
            {tabItemWidth > 0 ? (
              <Reanimated.View
                pointerEvents="none"
                style={[
                  {
                    position: "absolute",
                    top: 4,
                    bottom: 4,
                    left: 0,
                    width: tabItemWidth,
                  },
                  tabIndicatorStyle,
                ]}
              >
                <View className="h-full w-full rounded-lg bg-subtle" />
              </Reanimated.View>
            ) : null}
            {tabs.map((tab) => {
              const active = activeGroup === tab.id;
              return (
                <Pressable
                  key={tab.id}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={tab.accessibilityLabel}
                  onPress={() => handleSelectTab(tab.id)}
                  style={{ minHeight: MIN_TOUCH }}
                  className="flex-1 flex-row items-center justify-center gap-1"
                >
                  {active && tabItemWidth === 0 ? (
                    <View className="absolute inset-x-0 inset-y-1 rounded-lg bg-subtle" />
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
                    {tab.label}
                  </Text>
                  {tab.badge ? (
                    <View
                      pointerEvents="none"
                      style={{
                        minWidth: 16,
                        height: 16,
                        borderRadius: 8,
                        paddingHorizontal: 4,
                        backgroundColor: tab.badge.color,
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
                        {tab.badge.text}
                      </Text>
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      <View
        collapsable={false}
        style={{ flex: 1 }}
        onLayout={(event) => {
          const nextWidth = Math.round(event.nativeEvent.layout.width);
          if (nextWidth <= 0) return;
          pagerWidthShared.set(nextWidth);
          if (nextWidth !== pagerWidth) {
            setPagerWidth(nextWidth);
          }
          syncPagerOffsetForWidth(nextWidth);
        }}
      >
        <Reanimated.ScrollView
          ref={pagerRef}
          horizontal
          pagingEnabled
          bounces={false}
          overScrollMode="never"
          directionalLockEnabled
          showsHorizontalScrollIndicator={false}
          scrollEnabled={scrollEnabled}
          scrollEventThrottle={16}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentOffset={
            Platform.OS === "ios" ? { x: activeGroupIndex * effectivePagerWidth, y: 0 } : undefined
          }
          onScroll={pagerScrollHandler}
          onScrollBeginDrag={() => {
            programmaticTargetIndexRef.current = null;
          }}
          onScrollEndDrag={(event) => {
            const offsetX = event.nativeEvent.contentOffset.x;
            const velocityX = event.nativeEvent.velocity?.x;
            if (
              isSessionCenterPagerSettledAtBoundary({
                offsetX,
                pageWidth: effectivePagerWidth,
                velocityX,
              })
            ) {
              handlePagerSettle(offsetX);
            }
          }}
          onMomentumScrollEnd={(event) => {
            handlePagerSettle(event.nativeEvent.contentOffset.x);
          }}
          onContentSizeChange={(contentWidth) => {
            syncPagerOffsetForWidth(effectivePagerWidth, contentWidth);
          }}
          style={{ flex: 1 }}
        >
          {SESSION_CENTER_PAGER_GROUPS.map((group, index) => (
            <View key={group} style={{ width: effectivePagerWidth, flex: 1 }}>
              {shouldMountSessionCenterPagerPage({
                pageIndex: index,
                activeIndex: activeGroupIndex,
                visitedIndices: visitedPageIndices,
              })
                ? renderPage(group)
                : null}
            </View>
          ))}
        </Reanimated.ScrollView>
      </View>
    </View>
  );
}
