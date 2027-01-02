import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import { I18nManager, View } from "react-native";
import Reanimated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { MOBILE_SPRING } from "../../components/ui/MotionPrimitives";
import {
  PHONE_SIDEBAR_TABS,
  getPhoneSidebarTabIndex,
  markPhoneSidebarTabVisited,
  resolvePhoneSidebarIndicatorGeometry,
  resolvePhoneSidebarTabDirection,
  type PhoneSidebarTabId,
} from "./phoneSidebarTabs.logic";

const PANE_SLIDE_SPRING = {
  stiffness: 420,
  damping: 34,
  mass: 0.85,
  overshootClamping: true,
} as const;

const PANE_ENTER_OFFSET = 18;
const PANE_EXIT_OFFSET = 14;
const PANE_ENTER_OPACITY_MS = 165;
const PANE_EXIT_DURATION_MS = 120;

const FrozenTabPane = memo(
  function FrozenTabPane(props: {
    readonly tab: PhoneSidebarTabId;
    readonly active: boolean;
    readonly renderPage: (tab: PhoneSidebarTabId, active: boolean) => ReactNode;
  }) {
    return <>{props.renderPage(props.tab, props.active)}</>;
  },
  (prev, next) => !prev.active && !next.active && prev.tab === next.tab,
);

export function PhoneSidebarTabDeck(props: {
  readonly activeTab: PhoneSidebarTabId;
  readonly reduceMotion: boolean;
  readonly renderPage: (tab: PhoneSidebarTabId, active: boolean) => ReactNode;
}) {
  const { activeTab, reduceMotion, renderPage } = props;
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<PhoneSidebarTabId>>(
    () => new Set([activeTab]),
  );
  if (!visitedTabs.has(activeTab)) {
    setVisitedTabs((prev) => markPhoneSidebarTabVisited(prev, activeTab));
  }

  const prevTabRef = useRef<PhoneSidebarTabId>(activeTab);

  const recentOpacity = useSharedValue(activeTab === "recent" ? 1 : 0);
  const botsOpacity = useSharedValue(activeTab === "bots" ? 1 : 0);
  const projectOpacity = useSharedValue(activeTab === "project" ? 1 : 0);

  const recentTranslateX = useSharedValue(0);
  const botsTranslateX = useSharedValue(0);
  const projectTranslateX = useSharedValue(0);

  const rtlFactor = I18nManager.isRTL ? -1 : 1;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives Reanimated UI-thread crossfade + directional micro-slide when switching phone sidebar tabs
  useEffect(() => {
    const prevTab = prevTabRef.current;
    prevTabRef.current = activeTab;
    if (prevTab === activeTab) {
      return;
    }
    const opacities = {
      recent: recentOpacity,
      bots: botsOpacity,
      project: projectOpacity,
    } as const;
    const translates = {
      recent: recentTranslateX,
      bots: botsTranslateX,
      project: projectTranslateX,
    } as const;

    if (reduceMotion) {
      for (const tab of PHONE_SIDEBAR_TABS) {
        opacities[tab].set(tab === activeTab ? 1 : 0);
        translates[tab].set(0);
      }
      return;
    }

    const dir = resolvePhoneSidebarTabDirection(prevTab, activeTab) * rtlFactor;
    for (const tab of PHONE_SIDEBAR_TABS) {
      if (tab === activeTab) {
        translates[tab].set(dir * PANE_ENTER_OFFSET);
        translates[tab].set(withSpring(0, PANE_SLIDE_SPRING));
        opacities[tab].set(
          withTiming(1, {
            duration: PANE_ENTER_OPACITY_MS,
            easing: Easing.out(Easing.cubic),
          }),
        );
      } else if (tab === prevTab) {
        translates[tab].set(
          withTiming(-dir * PANE_EXIT_OFFSET, {
            duration: PANE_EXIT_DURATION_MS,
            easing: Easing.out(Easing.cubic),
          }),
        );
        opacities[tab].set(
          withTiming(0, {
            duration: PANE_EXIT_DURATION_MS,
            easing: Easing.out(Easing.cubic),
          }),
        );
      } else {
        opacities[tab].set(0);
        translates[tab].set(0);
      }
    }
  }, [
    activeTab,
    botsOpacity,
    botsTranslateX,
    projectOpacity,
    projectTranslateX,
    recentOpacity,
    recentTranslateX,
    reduceMotion,
    rtlFactor,
  ]);

  const recentStyle = useAnimatedStyle(() => ({
    opacity: recentOpacity.value,
    transform: [{ translateX: recentTranslateX.value }],
  }));
  const botsStyle = useAnimatedStyle(() => ({
    opacity: botsOpacity.value,
    transform: [{ translateX: botsTranslateX.value }],
  }));
  const projectStyle = useAnimatedStyle(() => ({
    opacity: projectOpacity.value,
    transform: [{ translateX: projectTranslateX.value }],
  }));

  const stylesByTab = {
    recent: recentStyle,
    bots: botsStyle,
    project: projectStyle,
  } as const;

  return (
    <View style={{ flex: 1, position: "relative", overflow: "hidden" }}>
      {PHONE_SIDEBAR_TABS.map((tab) => {
        const isActive = tab === activeTab;
        if (!isActive && !visitedTabs.has(tab)) {
          return null;
        }
        return (
          <Reanimated.View
            key={tab}
            collapsable={false}
            pointerEvents={isActive ? "auto" : "none"}
            accessibilityElementsHidden={!isActive}
            importantForAccessibility={isActive ? "yes" : "no-hide-descendants"}
            style={[
              {
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                zIndex: isActive ? 1 : 0,
              },
              stylesByTab[tab],
            ]}
          >
            <FrozenTabPane tab={tab} active={isActive} renderPage={renderPage} />
          </Reanimated.View>
        );
      })}
    </View>
  );
}

export function PhoneSidebarSlidingIndicator(props: {
  readonly activeTab: PhoneSidebarTabId;
  readonly tabBarWidth: number;
  readonly reduceMotion: boolean;
}) {
  const { activeTab, reduceMotion, tabBarWidth } = props;
  const activeIndex = getPhoneSidebarTabIndex(activeTab);
  const progress = useSharedValue(activeIndex);
  const widthShared = useSharedValue(tabBarWidth);
  const isRTL = I18nManager.isRTL;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks measured tab bar width for UI-thread sliding indicator worklet
  useEffect(() => {
    widthShared.set(tabBarWidth);
  }, [tabBarWidth, widthShared]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- springs the phone sidebar bottom tab indicator on the UI thread when activeTab changes
  useEffect(() => {
    if (reduceMotion) {
      progress.set(activeIndex);
      return;
    }
    progress.set(withSpring(activeIndex, MOBILE_SPRING.smooth));
  }, [activeIndex, progress, reduceMotion]);

  const topBarStyle = useAnimatedStyle(() => {
    const geom = resolvePhoneSidebarIndicatorGeometry({
      progress: progress.value,
      tabBarWidth: widthShared.value,
      tabCount: PHONE_SIDEBAR_TABS.length,
      insetX: 16,
      isRTL,
    });
    return {
      width: geom.width,
      transform: [{ translateX: geom.translateX }],
    };
  });

  const pillStyle = useAnimatedStyle(() => {
    const geom = resolvePhoneSidebarIndicatorGeometry({
      progress: progress.value,
      tabBarWidth: widthShared.value,
      tabCount: PHONE_SIDEBAR_TABS.length,
      insetX: 6,
      isRTL,
    });
    return {
      width: geom.width,
      transform: [{ translateX: geom.translateX }],
    };
  });

  if (tabBarWidth <= 0) {
    return null;
  }

  return (
    <>
      <Reanimated.View
        pointerEvents="none"
        style={[
          {
            position: "absolute",
            top: 6,
            bottom: 6,
            left: 0,
          },
          pillStyle,
        ]}
      >
        <View className="h-full w-full rounded-xl bg-subtle/85" />
      </Reanimated.View>
      <Reanimated.View
        pointerEvents="none"
        style={[
          {
            position: "absolute",
            top: 0,
            left: 0,
            height: 2.5,
          },
          topBarStyle,
        ]}
      >
        <View className="h-full w-full rounded-full bg-primary" />
      </Reanimated.View>
    </>
  );
}
