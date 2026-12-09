import * as SplashScreen from "expo-splash-screen";
import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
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

import { shouldDismissLaunchSplash } from "../features/home/home-launch-splash";

/**
 * Matches `expo-splash-screen` imageWidth in `app.config.ts` so the native static
 * rounded logo hands off to the animated logo with zero jump.
 */
export const LAUNCH_SPLASH_LOGO_SIZE = 120;

/**
 * Short minimum display time so fast cold starts still show the signature blink
 * animation before fading out, mirroring desktop's animated boot logo.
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
  const eyeOffsetX = useSharedValue(0);
  const leftEyeScaleY = useSharedValue(1);
  const rightEyeScaleY = useSharedValue(1);

  const cornerRadius = Math.round(size * 0.23);
  const capsuleWidth = Math.round(size * 0.7);
  const capsuleHeight = Math.round(size * 0.44);
  const leftEyeSize = Math.round(size * 0.145 * 2) / 2;
  const rightEyeWidth = Math.round(size * 0.12 * 2) / 2;
  const rightEyeHeight = Math.round(size * 0.258 * 2) / 2;
  const eyeGap = Math.round(size * 0.1);
  const lookShiftX = size * 0.055;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the continuous UI-thread Reanimated blink/glance loop mirroring desktop boot-logo.gif
  useEffect(() => {
    if (reducedMotion) {
      badgeScale.set(1);
      eyeOffsetX.set(0);
      leftEyeScaleY.set(1);
      rightEyeScaleY.set(1);
      return;
    }

    const blinkEase = Easing.inOut(Easing.quad);
    const glanceEase = Easing.inOut(Easing.cubic);

    // 2200ms loop mirroring apps/web/public/boot-logo.gif:
    // 0-160ms rest -> 160-360ms double blink -> 480-1120ms glance right -> 1280-1760ms right-eye dot wink -> rest
    badgeScale.set(
      withRepeat(
        withSequence(
          withDelay(160, withTiming(0.982, { duration: 90, easing: blinkEase })),
          withTiming(1, { duration: 130, easing: Easing.out(Easing.quad) }),
          withDelay(1820, withTiming(1, { duration: 0 })),
        ),
        -1,
        false,
      ),
    );

    leftEyeScaleY.set(
      withRepeat(
        withSequence(
          withDelay(160, withTiming(0.14, { duration: 85, easing: blinkEase })),
          withTiming(1, { duration: 115, easing: blinkEase }),
          withDelay(1840, withTiming(1, { duration: 0 })),
        ),
        -1,
        false,
      ),
    );

    rightEyeScaleY.set(
      withRepeat(
        withSequence(
          // Synchronized blink
          withDelay(160, withTiming(0.12, { duration: 85, easing: blinkEase })),
          withTiming(1, { duration: 115, easing: blinkEase }),
          // Signature vermilion-bar wink into a dot and back
          withDelay(920, withTiming(0.46, { duration: 180, easing: glanceEase })),
          withDelay(120, withTiming(1, { duration: 180, easing: glanceEase })),
          withDelay(440, withTiming(1, { duration: 0 })),
        ),
        -1,
        false,
      ),
    );

    eyeOffsetX.set(
      withRepeat(
        withSequence(
          withDelay(480, withTiming(lookShiftX, { duration: 220, easing: glanceEase })),
          withDelay(200, withTiming(0, { duration: 220, easing: glanceEase })),
          withDelay(1080, withTiming(0, { duration: 0 })),
        ),
        -1,
        false,
      ),
    );

    return () => {
      cancelAnimation(badgeScale);
      cancelAnimation(eyeOffsetX);
      cancelAnimation(leftEyeScaleY);
      cancelAnimation(rightEyeScaleY);
    };
  }, [badgeScale, eyeOffsetX, leftEyeScaleY, lookShiftX, reducedMotion, rightEyeScaleY]);

  const badgeAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: badgeScale.value }],
  }));

  const eyesRowAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: eyeOffsetX.value }],
  }));

  const leftEyeAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scaleY: leftEyeScaleY.value }],
  }));

  const rightEyeAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scaleY: rightEyeScaleY.value }],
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
      <View
        style={[
          styles.capsule,
          {
            width: capsuleWidth,
            height: capsuleHeight,
            borderRadius: capsuleHeight / 2,
          },
        ]}
      >
        <Animated.View style={[styles.eyesRow, { gap: eyeGap }, eyesRowAnimatedStyle]}>
          <Animated.View
            style={[
              styles.leftEye,
              {
                width: leftEyeSize,
                height: leftEyeSize,
                borderRadius: leftEyeSize / 2,
              },
              leftEyeAnimatedStyle,
            ]}
          />
          <Animated.View
            style={[
              styles.rightEye,
              {
                width: rightEyeWidth,
                height: rightEyeHeight,
                borderRadius: rightEyeWidth / 2,
              },
              rightEyeAnimatedStyle,
            ]}
          />
        </Animated.View>
      </View>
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
    backgroundColor: "#17171A",
    borderCurve: "continuous",
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.16,
    shadowRadius: 20,
    elevation: 6,
  },
  capsule: {
    backgroundColor: "#F6F5F0",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.28,
    shadowRadius: 6,
    elevation: 4,
  },
  eyesRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  leftEye: {
    backgroundColor: "#171719",
  },
  rightEye: {
    backgroundColor: "#FF4F24",
  },
});
