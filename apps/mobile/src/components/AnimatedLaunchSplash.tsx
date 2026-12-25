import * as SplashScreen from "expo-splash-screen";
import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, { G, Path, Rect } from "react-native-svg";

import { AppText } from "./ui/AppText";
import { shouldDismissLaunchSplash } from "../features/home/home-launch-splash";

export const LAUNCH_SPLASH_LOGO_SIZE = 120;
export const MIN_SPLASH_ANIMATION_MS = 650;

const EXIT_DURATION_MS = 160;
const EXIT_FALLBACK_MS = EXIT_DURATION_MS + 180;

function AnimatedBotvisSplashLogo({ play }: { readonly play: boolean }) {
  const size = LAUNCH_SPLASH_LOGO_SIZE;
  const progress = useSharedValue(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- begin the one-shot reveal at the native splash handoff
  useEffect(() => {
    if (!play) return;
    progress.set(withTiming(1, { duration: MIN_SPLASH_ANIMATION_MS, easing: Easing.linear }));
    return () => cancelAnimation(progress);
  }, [play, progress]);

  const badgeAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: interpolate(progress.value, [0, 0.28, 0.62, 1], [1, 0.97, 1.025, 1]) }],
  }));
  const jellyfishAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: interpolate(progress.value, [0, 0.25, 0.6, 1], [0, 3, -5, 0]) }],
  }));
  const eyesAnimatedStyle = useAnimatedStyle(() => ({
    transform: [
      { scaleY: interpolate(progress.value, [0, 0.2, 0.31, 0.46, 1], [1, 1, 0.12, 1, 1]) },
    ],
  }));
  const rippleStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.32, 0.55, 1], [0, 0, 0.32, 0]),
    transform: [{ scale: interpolate(progress.value, [0, 0.32, 1], [0.64, 0.64, 1.16]) }],
  }));
  const nameStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.16, 0.62, 1], [0, 0, 1, 1]),
    transform: [{ translateY: interpolate(progress.value, [0, 0.16, 0.62, 1], [7, 7, 0, 0]) }],
  }));

  return (
    <Animated.View className="items-center justify-center">
      <Animated.View
        className="absolute size-[196px] rounded-full border border-primary bg-primary/10"
        style={rippleStyle}
      />
      <Animated.View className="absolute top-[146px]" style={nameStyle}>
        <AppText
          allowFontScaling={false}
          className="font-t3-bold text-[24px] tracking-[-0.6px] text-foreground"
        >
          Botvis
        </AppText>
      </Animated.View>
      <Animated.View style={[styles.badge, badgeAnimatedStyle]}>
        <Animated.View style={[{ width: size, height: size }, jellyfishAnimatedStyle]}>
          <Svg width={size} height={size} viewBox="0 0 1024 1024">
            <G transform="translate(8, 12)">
              <Rect x="330.5" y="585" width="89" height="195" rx="44.5" fill="#F8A52A" />
              <Rect x="465.5" y="579" width="89" height="253" rx="44.5" fill="#EF6548" />
              <Rect x="600.5" y="552" width="89" height="195" rx="44.5" fill="#D03B1C" />
              <G transform="rotate(-8.2, 505, 380)">
                <Path
                  d="M 220 426 C 220 264 345 155 505 155 C 665 155 790 264 790 426 C 790 492 668 540 505 540 C 342 540 220 492 220 426 Z"
                  fill="#ED9821"
                />
                <Path
                  d="M 220 400 C 220 250 345 155 505 155 C 665 155 790 250 790 400 C 790 452 668 488 505 488 C 342 488 220 452 220 400 Z"
                  fill="#CE3A1C"
                />
              </G>
            </G>
          </Svg>
          <Animated.View
            pointerEvents="none"
            style={[
              { position: "absolute", inset: 0, transformOrigin: "50% 36.5%" },
              eyesAnimatedStyle,
            ]}
          >
            <Svg width={size} height={size} viewBox="0 0 1024 1024">
              <G transform="translate(8, 12) rotate(-8.2, 505, 380)">
                <Rect x="429" y="317" width="46" height="90" rx="23" fill="#171719" />
                <Rect x="533" y="315" width="46" height="90" rx="23" fill="#171719" />
              </G>
            </Svg>
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

export function AnimatedLaunchSplash(props: {
  readonly themeAppearance: "light" | "dark";
  readonly preferencesReady: boolean;
  readonly readyToHide: boolean;
  readonly skipMinWait?: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const skipMinWait = reducedMotion || Boolean(props.skipMinWait);

  const [laidOut, setLaidOut] = useState(false);
  const [minAnimationElapsed, setMinAnimationElapsed] = useState(skipMinWait);
  const [dismissed, setDismissed] = useState(false);

  const nativeHiddenRef = useRef(false);
  const exitStartedRef = useRef(false);

  const overlayOpacity = useSharedValue(1);

  const canDismiss = shouldDismissLaunchSplash({
    readyToHide: props.readyToHide,
    minAnimationElapsed,
    skipMinWait,
  });

  const handleLayout = useCallback(() => {
    setLaidOut(true);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands off from the native static splash to this animated overlay once theme and first layout are ready
  useEffect(() => {
    if (!props.preferencesReady || !laidOut || nativeHiddenRef.current) return;
    nativeHiddenRef.current = true;
    void SplashScreen.hide();
  }, [props.preferencesReady, laidOut]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ensures fast launches display at least one blink cycle before fading out
  useEffect(() => {
    if (skipMinWait) return;
    const timer = setTimeout(() => setMinAnimationElapsed(true), MIN_SPLASH_ANIMATION_MS);
    return () => clearTimeout(timer);
  }, [skipMinWait]);

  const finishExit = useCallback(() => {
    setDismissed(true);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fades out and unmounts the animated splash overlay once launch readiness and minimum animation time are met
  useEffect(() => {
    if (!canDismiss || exitStartedRef.current) return;
    exitStartedRef.current = true;

    // Guarantee native splash is hidden even if layout callback raced.
    if (!nativeHiddenRef.current) {
      nativeHiddenRef.current = true;
      void SplashScreen.hide();
    }

    if (skipMinWait) return;

    const exitEase = Easing.out(Easing.cubic);
    overlayOpacity.set(
      withTiming(
        0,
        {
          duration: EXIT_DURATION_MS,
          easing: exitEase,
        },
        () => {
          runOnJS(finishExit)();
        },
      ),
    );
  }, [canDismiss, finishExit, overlayOpacity, skipMinWait]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- guarantees the splash overlay unmounts even if Android interrupts or drops the Reanimated completion callback
  useEffect(() => {
    if (!canDismiss || dismissed || skipMinWait) return;
    const timer = setTimeout(finishExit, EXIT_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [canDismiss, dismissed, finishExit, skipMinWait]);

  const overlayAnimatedStyle = useAnimatedStyle(() => ({
    opacity: overlayOpacity.value,
  }));

  if (dismissed || (skipMinWait && canDismiss)) return null;

  const backgroundColor = props.themeAppearance === "dark" ? "#0a0a0a" : "#ffffff";

  return (
    <Animated.View
      accessible={!canDismiss}
      accessibilityElementsHidden={canDismiss}
      accessibilityLabel={canDismiss ? undefined : "Botvis"}
      accessibilityRole={canDismiss ? undefined : "image"}
      importantForAccessibility={canDismiss ? "no-hide-descendants" : "yes"}
      onLayout={handleLayout}
      pointerEvents={canDismiss ? "none" : "auto"}
      style={[StyleSheet.absoluteFill, styles.overlay, { backgroundColor }, overlayAnimatedStyle]}
    >
      <AnimatedBotvisSplashLogo play={laidOut && props.preferencesReady && !skipMinWait} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    zIndex: 9999,
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    width: LAUNCH_SPLASH_LOGO_SIZE,
    height: LAUNCH_SPLASH_LOGO_SIZE,
    borderRadius: 28,
    backgroundColor: "#F5F1E9",
    borderColor: "#E2DACB",
    borderWidth: 1,
    borderCurve: "continuous",
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.14,
    shadowRadius: 20,
    elevation: 6,
  },
});
