import { useCallback, useEffect } from "react";
import { View, type ColorValue, type GestureResponderEvent } from "react-native";
import Animated, {
  cancelAnimation,
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  type WithSpringConfig,
} from "react-native-reanimated";

import { MOBILE_MOTION, MOBILE_PRESS_SCALE, MOBILE_SPRING_PHYSICS } from "../../lib/designTokens";
import { SymbolView, type AppSymbolName } from "./AppSymbol";

export const MOBILE_SPRING: Readonly<{
  snappy: WithSpringConfig;
  smooth: WithSpringConfig;
  bouncy: WithSpringConfig;
}> = {
  snappy: { ...MOBILE_SPRING_PHYSICS.snappy, reduceMotion: ReduceMotion.System },
  smooth: { ...MOBILE_SPRING_PHYSICS.smooth, reduceMotion: ReduceMotion.System },
  bouncy: { ...MOBILE_SPRING_PHYSICS.bouncy, reduceMotion: ReduceMotion.System },
};

/**
 * UI-thread tactile spring press scale for Pressable controls.
 * Fast press-down (75ms) + snappy damped spring rebound on release;
 * automatically disables motion when the OS prefers reduced motion.
 */
export function useSpringPressScale(
  pressedScale: number = MOBILE_PRESS_SCALE.button,
  disabled: boolean = false,
) {
  const reducedMotion = useReducedMotion();
  const scale = useSharedValue(1);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels active Reanimated press spring on unmount
  useEffect(() => () => cancelAnimation(scale), [scale]);

  const onPressIn = useCallback(
    (_event?: GestureResponderEvent) => {
      if (disabled || reducedMotion) return;
      scale.set(withTiming(pressedScale, { duration: MOBILE_MOTION.pressDown }));
    },
    [disabled, pressedScale, reducedMotion, scale],
  );

  const onPressOut = useCallback(
    (_event?: GestureResponderEvent) => {
      if (reducedMotion) {
        scale.set(1);
        return;
      }
      scale.set(withSpring(1, MOBILE_SPRING.snappy));
    },
    [reducedMotion, scale],
  );

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return { animatedStyle, onPressIn, onPressOut };
}

/**
 * Zero-layout-shift stacked icon morph between idle and active SF/Material symbols
 * (e.g., Copy <-> Checkmark) driven by Reanimated springs on the UI thread.
 */
export function MorphingSymbol(props: {
  readonly active: boolean;
  readonly idleName: AppSymbolName;
  readonly activeName: AppSymbolName;
  readonly size: number;
  readonly idleTintColor?: ColorValue;
  readonly activeTintColor?: ColorValue;
  readonly idleTintColorClassName?: string;
  readonly activeTintColorClassName?: string;
  readonly weight?: "regular" | "medium" | "semibold" | "bold";
  readonly type?: "monochrome" | "hierarchical" | "palette" | "multicolor";
}) {
  const reducedMotion = useReducedMotion();
  const progress = useDerivedValue(() => {
    const target = props.active ? 1 : 0;
    if (reducedMotion) return target;
    return withSpring(target, props.active ? MOBILE_SPRING.bouncy : MOBILE_SPRING.snappy);
  }, [props.active, reducedMotion]);

  const idleStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - progress.value),
    transform: [{ scale: 1 - progress.value * 0.35 }],
  }));

  const activeStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, progress.value),
    transform: [{ scale: 0.65 + progress.value * 0.35 }],
  }));

  return (
    <View
      pointerEvents="none"
      style={{
        width: props.size,
        height: props.size,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Animated.View
        style={[
          { position: "absolute", alignItems: "center", justifyContent: "center" },
          idleStyle,
        ]}
      >
        <SymbolView
          name={props.idleName}
          size={props.size}
          tintColor={props.idleTintColor}
          tintColorClassName={props.idleTintColor ? undefined : props.idleTintColorClassName}
          weight={props.weight}
          type={props.type}
        />
      </Animated.View>
      <Animated.View
        style={[
          { position: "absolute", alignItems: "center", justifyContent: "center" },
          activeStyle,
        ]}
      >
        <SymbolView
          name={props.activeName}
          size={props.size}
          tintColor={props.activeTintColor}
          tintColorClassName={props.activeTintColor ? undefined : props.activeTintColorClassName}
          weight={props.weight}
          type={props.type}
        />
      </Animated.View>
    </View>
  );
}
