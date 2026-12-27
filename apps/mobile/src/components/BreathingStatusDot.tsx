import { useEffect } from "react";
import { Animated, Easing, View } from "react-native";

import { useAppActive, useReduceMotionEnabled } from "../lib/appState";
import { cn } from "../lib/cn";

/** Matches Web's `--animate-status-breathe: 2.4s ease-in-out infinite` (1.2s per half-cycle). */
const BREATHE_HALF_CYCLE_MS = 1_200;

const sharedPhase = new Animated.Value(0);

const sharedPillOpacity = sharedPhase.interpolate({
  inputRange: [0, 1],
  outputRange: [1, 0.68],
});

const sharedDotOpacity = sharedPhase.interpolate({
  inputRange: [0, 1],
  outputRange: [1, 0.8],
});

const sharedDotScale = sharedPhase.interpolate({
  inputRange: [0, 1],
  outputRange: [1, 0.9],
});

const sharedHaloOpacity = sharedPhase.interpolate({
  inputRange: [0, 1],
  outputRange: [0.26, 0.04],
});

const sharedHaloScale = sharedPhase.interpolate({
  inputRange: [0, 1],
  outputRange: [2.05, 1],
});

let activeSubscribers = 0;
let activeLoop: Animated.CompositeAnimation | null = null;

function startSharedClock() {
  if (activeLoop !== null) return;
  sharedPhase.setValue(0);
  const loop = Animated.loop(
    Animated.sequence([
      Animated.timing(sharedPhase, {
        toValue: 1,
        duration: BREATHE_HALF_CYCLE_MS,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }),
      Animated.timing(sharedPhase, {
        toValue: 0,
        duration: BREATHE_HALF_CYCLE_MS,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }),
    ]),
  );
  activeLoop = loop;
  loop.start();
}

function stopSharedClock() {
  if (activeLoop === null) return;
  activeLoop.stop();
  activeLoop = null;
  sharedPhase.setValue(0);
}

/**
 * Subscribes to the single shared native-driver breathing clock so every
 * running status dot and pill across the mobile app breathes in exact lockstep.
 */
export function useBreathingStatusMotion(enabled = true) {
  const appIsActive = useAppActive();
  const reducedMotion = useReduceMotionEnabled();
  const animated = enabled && appIsActive && !reducedMotion;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reference-counts the single shared native animation loop while any breathing indicator is mounted and active
  useEffect(() => {
    if (!animated) return;
    activeSubscribers += 1;
    if (activeSubscribers === 1) {
      startSharedClock();
    }
    return () => {
      activeSubscribers = Math.max(0, activeSubscribers - 1);
      if (activeSubscribers === 0) {
        stopSharedClock();
      }
    };
  }, [animated]);

  return {
    animated,
    pillOpacity: sharedPillOpacity,
    dotOpacity: sharedDotOpacity,
    dotScale: sharedDotScale,
    haloOpacity: sharedHaloOpacity,
    haloScale: sharedHaloScale,
  };
}

export function BreathingStatusDot({
  size = 6,
  dotClassName = "bg-adaptive-sky-600-400",
  haloClassName,
  enabled = true,
}: {
  readonly size?: number | undefined;
  readonly dotClassName?: string | undefined;
  readonly haloClassName?: string | undefined;
  readonly enabled?: boolean | undefined;
}) {
  const { animated, dotOpacity, dotScale, haloOpacity, haloScale } =
    useBreathingStatusMotion(enabled);
  const resolvedHaloClassName = haloClassName ?? dotClassName;

  return (
    <View
      pointerEvents="none"
      style={{
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      {animated ? (
        <Animated.View
          pointerEvents="none"
          style={{
            position: "absolute",
            width: size,
            height: size,
            opacity: haloOpacity,
            transform: [{ scale: haloScale }],
          }}
        >
          <View className={cn("h-full w-full rounded-full", resolvedHaloClassName)} />
        </Animated.View>
      ) : null}
      <Animated.View
        pointerEvents="none"
        style={
          animated
            ? {
                width: size,
                height: size,
                opacity: dotOpacity,
                transform: [{ scale: dotScale }],
              }
            : {
                width: size,
                height: size,
              }
        }
      >
        <View className={cn("h-full w-full rounded-full", dotClassName)} />
      </Animated.View>
    </View>
  );
}
