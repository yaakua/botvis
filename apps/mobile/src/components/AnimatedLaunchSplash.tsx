import * as SplashScreen from "expo-splash-screen";
import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import Svg, { G, Path, Rect } from "react-native-svg";

import { shouldDismissLaunchSplash } from "../features/home/home-launch-splash";

/**
 * Matches `expo-splash-screen` imageWidth in `app.config.ts` so the native static
 * rounded logo hands off to the animated logo with zero jump.
 */
export const LAUNCH_SPLASH_LOGO_SIZE = 120;

/**
 * Short minimum display time so fast cold starts still show the signature float
 * and blink animation before fading out, mirroring desktop's animated boot logo.
 */
export const MIN_SPLASH_ANIMATION_MS = 850;

const EXIT_DURATION_MS = 260;

export function AnimatedBotvisSplashLogo(props: {
  readonly size?: number;
  readonly reducedMotion?: boolean;
}) {
  const size = props.size ?? LAUNCH_SPLASH_LOGO_SIZE;
  const reducedMotion = props.reducedMotion ?? false;

  const badgeScale = useSharedValue(1);
  const floatY = useSharedValue(0);
  const eyeOffsetX = useSharedValue(0);
  const eyeScaleY = useSharedValue(1);

  const cornerRadius = Math.round(size * 0.23);
  const glanceShiftX = size * 0.032;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the continuous UI-thread Reanimated float/glance/blink loop mirroring desktop boot-logo.gif
  useEffect(() => {
    if (reducedMotion) {
      badgeScale.set(1);
      floatY.set(0);
      eyeOffsetX.set(0);
      eyeScaleY.set(1);
      return;
    }

    const floatEase = Easing.inOut(Easing.sin);
    const blinkEase = Easing.inOut(Easing.quad);
    const glanceEase = Easing.inOut(Easing.cubic);

    badgeScale.set(
      withRepeat(
        withSequence(
          withTiming(1.018, { duration: 1200, easing: floatEase }),
          withTiming(1, { duration: 1200, easing: floatEase }),
        ),
        -1,
        false,
      ),
    );

    floatY.set(
      withRepeat(
        withSequence(
          withTiming(-size * 0.028, { duration: 1200, easing: floatEase }),
          withTiming(size * 0.02, { duration: 1200, easing: floatEase }),
        ),
        -1,
        false,
      ),
    );

    eyeOffsetX.set(
      withRepeat(
        withSequence(
          withDelay(460, withTiming(glanceShiftX, { duration: 240, easing: glanceEase })),
          withDelay(520, withTiming(0, { duration: 260, easing: glanceEase })),
          withDelay(920, withTiming(0, { duration: 0 })),
        ),
        -1,
        false,
      ),
    );

    eyeScaleY.set(
      withRepeat(
        withSequence(
          withDelay(820, withTiming(0.14, { duration: 85, easing: blinkEase })),
          withTiming(1, { duration: 115, easing: blinkEase }),
          withDelay(1380, withTiming(1, { duration: 0 })),
        ),
        -1,
        false,
      ),
    );

    return () => {
      cancelAnimation(badgeScale);
      cancelAnimation(floatY);
      cancelAnimation(eyeOffsetX);
      cancelAnimation(eyeScaleY);
    };
  }, [badgeScale, eyeOffsetX, eyeScaleY, floatY, glanceShiftX, reducedMotion, size]);

  const badgeAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: badgeScale.value }],
  }));

  const jellyfishAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: floatY.value }],
  }));

  const eyesAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: eyeOffsetX.value }, { scaleY: eyeScaleY.value }],
  }));

  return (
    <Animated.View
      accessibilityLabel="Botvis"
      accessibilityRole="image"
      style={[
        styles.badge,
        {
          width: size,
          height: size,
          borderRadius: cornerRadius,
        },
        badgeAnimatedStyle,
      ]}
    >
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
          style={[{ position: "absolute", inset: 0, width: size, height: size }, eyesAnimatedStyle]}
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
  );
}

export function AnimatedLaunchSplash(props: {
  readonly themeAppearance: "light" | "dark";
  readonly preferencesReady: boolean;
  readonly readyToHide: boolean;
  readonly skipMinWait?: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const skipMinWait = props.skipMinWait ?? false;

  const [laidOut, setLaidOut] = useState(false);
  const [minAnimationElapsed, setMinAnimationElapsed] = useState(skipMinWait);
  const [dismissed, setDismissed] = useState(false);

  const nativeHiddenRef = useRef(false);
  const exitStartedRef = useRef(false);

  const overlayOpacity = useSharedValue(1);
  const logoExitScale = useSharedValue(1);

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
    if (!reducedMotion) {
      logoExitScale.set(
        withTiming(1.06, {
          duration: EXIT_DURATION_MS,
          easing: exitEase,
        }),
      );
    }
    overlayOpacity.set(
      withTiming(
        0,
        {
          duration: reducedMotion ? 160 : EXIT_DURATION_MS,
          easing: exitEase,
        },
        (finished) => {
          if (finished) runOnJS(finishExit)();
        },
      ),
    );
  }, [canDismiss, finishExit, logoExitScale, overlayOpacity, reducedMotion, skipMinWait]);

  const overlayAnimatedStyle = useAnimatedStyle(() => ({
    opacity: overlayOpacity.value,
  }));

  const logoWrapperAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: logoExitScale.value }],
  }));

  if (dismissed || (skipMinWait && canDismiss)) return null;

  const backgroundColor = props.themeAppearance === "dark" ? "#0a0a0a" : "#ffffff";

  return (
    <Animated.View
      onLayout={handleLayout}
      pointerEvents={canDismiss ? "none" : "auto"}
      style={[StyleSheet.absoluteFill, styles.overlay, { backgroundColor }, overlayAnimatedStyle]}
    >
      <Animated.View style={logoWrapperAnimatedStyle}>
        <AnimatedBotvisSplashLogo size={LAUNCH_SPLASH_LOGO_SIZE} reducedMotion={reducedMotion} />
      </Animated.View>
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
