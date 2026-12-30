import { useIsFocused } from "@react-navigation/native";
import type { ThreadSyncCategory } from "@t3tools/client-runtime/state/threads";
import { useEffect, useState } from "react";
import { Animated, Easing, useAnimatedValue, View, type ColorValue } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { useAppActive, useReduceMotionEnabled } from "../../lib/appState";
import { cn } from "../../lib/cn";
import { useDeadlinePassed } from "../../lib/clock";
import {
  stepThreadFeedLoadingDelay,
  threadFeedLoadingDeadline,
  type ThreadLoadingDiagnosticDisplay,
} from "./threadContentPresentation";

const SKELETON_STATIC_OPACITY = 0.78;
const SKELETON_PULSE_MIN_OPACITY = 0.42;
const SKELETON_PULSE_MAX_OPACITY = 0.92;
const SKELETON_PULSE_HALF_CYCLE_MS = 850;
const STATUS_PILL_SLOW_THRESHOLD_SECONDS = 2;
const DIAGNOSTIC_CAUSE_THRESHOLD_SECONDS = 3;

function resolveCategoryDotClass(category: ThreadSyncCategory): string {
  switch (category) {
    case "network":
      return "bg-amber-500";
    case "data":
      return "bg-adaptive-sky-600-400";
    case "rendering":
      return "bg-emerald-500";
  }
}

export function useThreadFeedLoadingVisible(key: string, waiting: boolean): boolean {
  const [state, setState] = useState(() =>
    stepThreadFeedLoadingDelay(null, { key, waiting }, Date.now),
  );
  const next = stepThreadFeedLoadingDelay(state, { key, waiting }, Date.now);
  if (next !== state) setState(next);
  const deadlinePassed = useDeadlinePassed(threadFeedLoadingDeadline(next));
  return waiting && deadlinePassed;
}

export function ThreadFeedLoadingState(props: {
  readonly topInset: number;
  readonly bottomInset: number;
  readonly horizontalPadding: number;
  readonly indicatorColor: ColorValue;
  readonly label: string;
  readonly diagnostic?: ThreadLoadingDiagnosticDisplay | null | undefined;
}) {
  const appIsActive = useAppActive();
  const reducedMotion = useReduceMotionEnabled();
  const screenIsFocused = useIsFocused();
  const pulseOpacity = useAnimatedValue(SKELETON_STATIC_OPACITY, { useNativeDriver: true });
  const shouldAnimate = !reducedMotion && appIsActive && screenIsFocused;
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- counts elapsed seconds only while the loading overlay is visible so slow loads show live progress
  useEffect(() => {
    const startedAt = Date.now();
    const interval = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1_000));
    }, 1_000);
    return () => clearInterval(interval);
  }, []);

  // Uses a native Animated value instead of Reanimated so loading pulses do not
  // compete with React commits while the thread snapshot hydrates.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the native skeleton opacity loop while visible and active, and stops it on cleanup
  useEffect(() => {
    if (!shouldAnimate) {
      pulseOpacity.setValue(SKELETON_STATIC_OPACITY);
      return;
    }
    pulseOpacity.setValue(SKELETON_PULSE_MAX_OPACITY);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseOpacity, {
          toValue: SKELETON_PULSE_MIN_OPACITY,
          duration: SKELETON_PULSE_HALF_CYCLE_MS,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulseOpacity, {
          toValue: SKELETON_PULSE_MAX_OPACITY,
          duration: SKELETON_PULSE_HALF_CYCLE_MS,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulseOpacity, shouldAnimate]);

  const isNetworkIssue = props.diagnostic?.category === "network";
  const isLocalRendering = props.diagnostic?.reason === "rendering-messages";
  // Keep fast transitions calm: show only the subtle skeleton shimmer for the first ~2s and
  // never flash an engineering "Rendering messages..." box during local list settling.
  const showStatusPill =
    !isLocalRendering && (isNetworkIssue || elapsedSeconds >= STATUS_PILL_SLOW_THRESHOLD_SECONDS);
  const primaryLabel = isNetworkIssue ? (props.diagnostic?.label ?? props.label) : props.label;
  const showCauseLabel =
    props.diagnostic !== null &&
    props.diagnostic !== undefined &&
    (isNetworkIssue || elapsedSeconds >= DIAGNOSTIC_CAUSE_THRESHOLD_SECONDS);
  const causeLabel = showCauseLabel ? props.diagnostic.causeLabel : null;
  const elapsedSuffix =
    elapsedSeconds >= STATUS_PILL_SLOW_THRESHOLD_SECONDS ? ` · ${elapsedSeconds}s` : "";

  return (
    <View
      style={{
        flex: 1,
        justifyContent: "flex-end",
        overflow: "hidden",
        paddingTop: props.topInset + 16,
        paddingBottom: props.bottomInset + 20,
        paddingHorizontal: props.horizontalPadding,
      }}
    >
      <Animated.View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ opacity: pulseOpacity, gap: 20 }}
      >
        <View style={{ gap: 16 }}>
          <View
            className="self-end rounded-[20px] rounded-br-[7px] border border-border-subtle bg-row-hover"
            style={{ width: "58%", maxWidth: 240, height: 44 }}
          />
          <View className="px-1" style={{ gap: 9 }}>
            <View className="h-3 rounded-full bg-row-hover" style={{ width: "88%" }} />
            <View className="h-3 rounded-full bg-row-hover" style={{ width: "72%" }} />
            <View className="h-3 rounded-full bg-row-hover" style={{ width: "46%" }} />
          </View>
        </View>

        <View style={{ gap: 16 }}>
          <View
            className="self-end rounded-[20px] rounded-br-[7px] border border-border-subtle bg-row-hover"
            style={{ width: "42%", maxWidth: 180, height: 36 }}
          />
          <View className="px-1" style={{ gap: 9 }}>
            <View className="h-3 rounded-full bg-row-hover" style={{ width: "80%" }} />
            <View className="h-3 rounded-full bg-row-hover" style={{ width: "56%" }} />
          </View>
        </View>
      </Animated.View>

      {showStatusPill ? (
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={causeLabel ? `${primaryLabel} (${causeLabel})` : primaryLabel}
          accessibilityState={{ busy: true }}
          className="mt-6 self-center items-center gap-1 rounded-2xl border border-border-subtle bg-card px-4 py-2.5"
        >
          <View className="flex-row items-center gap-2">
            <AppActivityIndicator size="small" color={props.indicatorColor} />
            <Text className="font-t3-medium text-xs text-foreground">{primaryLabel}</Text>
          </View>
          {causeLabel ? (
            <View className="flex-row items-center gap-1.5">
              <View
                className={cn(
                  "size-1.5 rounded-full",
                  resolveCategoryDotClass(props.diagnostic!.category),
                )}
              />
              <Text className="font-t3-regular text-[11px] text-foreground-muted">
                {`${causeLabel}${elapsedSuffix}`}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
