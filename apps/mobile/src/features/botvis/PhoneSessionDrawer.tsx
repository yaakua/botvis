import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Keyboard, Pressable, View, useWindowDimensions } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import { useHardwareBack } from "../../lib/backHandler";
import { cn } from "../../lib/cn";
import {
  OpenPhoneSessions,
  PhoneSessionDrawerControl,
  PhoneSessionDrawerMounted,
  phoneDrawerWidth,
} from "./phoneSessionDrawer.context";
import { CurrentDrawerThread, SessionCenterScreen } from "./SessionCenterScreen";
import { useBotvisMobileText } from "./i18n";

export function PhoneSessionDrawer({
  children,
  environmentId,
  threadId,
}: {
  readonly children: ReactNode;
  readonly environmentId: string | null;
  readonly threadId: string | null;
}) {
  const t = useBotvisMobileText();
  const width = phoneDrawerWidth(useWindowDimensions().width);
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const progress = useSharedValue(0);
  const start = useSharedValue(0);
  const mount = useCallback(() => {
    Keyboard.dismiss();
    setMounted(true);
  }, []);
  const finish = useCallback((next: boolean) => {
    openRef.current = next;
    setOpen(next);
    setMounted(next);
  }, []);
  const reveal = useCallback(() => {
    openRef.current = true;
    mount();
    setOpen(true);
    progress.set(withTiming(1, { duration: 220 }));
  }, [mount, progress]);
  const close = useCallback(() => {
    openRef.current = false;
    Keyboard.dismiss();
    setOpen(false);
    progress.set(
      withTiming(0, { duration: 190 }, (done) => {
        if (done) runOnJS(finish)(false);
      }),
    );
  }, [progress, finish]);
  const handle = useMemo(
    () => ({
      open: reveal,
      close,
      isOpen: () => openRef.current,
    }),
    [reveal, close],
  );
  useHardwareBack(open, () => {
    close();
    return true;
  });
  const gesture = usePanGesture({
    activeOffsetX: open ? -10 : 10,
    failOffsetY: [-18, 18],
    cancelsTouchesInView: true,
    shouldCancelWhenOutside: false,
    onActivate: () => {
      start.set(progress.value);
      runOnJS(mount)();
    },
    onUpdate: (event) => {
      progress.set(Math.max(0, Math.min(1, start.value + event.translationX / width)));
    },
    onDeactivate: (event) => {
      const next = event.canceled
        ? open
        : Math.abs(event.velocityX) > 350
          ? event.velocityX > 0
          : progress.value > (open ? 0.72 : 0.28);
      progress.set(
        withTiming(next ? 1 : 0, { duration: 190 }, (done) => {
          if (done) runOnJS(finish)(next);
        }),
      );
    },
  });
  const contentStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: progress.value * width }],
    borderRadius: progress.value * 20,
  }));
  const dimStyle = useAnimatedStyle(() => ({ opacity: progress.value * 0.22 }));
  const panelStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (progress.value - 1) * width * 0.16 }],
  }));
  return (
    <OpenPhoneSessions value={reveal}>
      <PhoneSessionDrawerControl value={handle}>
        <PhoneSessionDrawerMounted value={mounted}>
          <GestureDetector gesture={gesture}>
            <View className="flex-1 overflow-hidden bg-screen" collapsable={false}>
              {mounted ? (
                <Animated.View
                  style={[{ position: "absolute", left: 0, top: 0, bottom: 0, width }, panelStyle]}
                  accessibilityViewIsModal={open}
                  onAccessibilityEscape={close}
                >
                  <SafeAreaView edges={["top", "left"]} style={{ flex: 1 }}>
                    <CurrentDrawerThread value={{ environmentId, threadId }}>
                      <SessionCenterScreen
                        phone="drawer"
                        initialGroupingMode="recent"
                        initialStatusFilter="all"
                        onDismiss={close}
                      />
                    </CurrentDrawerThread>
                  </SafeAreaView>
                </Animated.View>
              ) : null}
              <Animated.View
                className={cn(
                  "flex-1 overflow-hidden bg-screen",
                  mounted && "border-l border-border-subtle",
                )}
                style={contentStyle}
              >
                <View
                  className="flex-1"
                  pointerEvents={mounted ? "none" : "auto"}
                  importantForAccessibility={mounted ? "no-hide-descendants" : "auto"}
                  accessibilityElementsHidden={mounted}
                  collapsable={false}
                >
                  {children}
                </View>
                {mounted ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("Close sidebar", "收起侧栏")}
                    onPress={close}
                    style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
                  >
                    <Animated.View
                      pointerEvents="none"
                      className="flex-1 bg-black"
                      style={dimStyle}
                    />
                  </Pressable>
                ) : null}
              </Animated.View>
            </View>
          </GestureDetector>
        </PhoneSessionDrawerMounted>
      </PhoneSessionDrawerControl>
    </OpenPhoneSessions>
  );
}
