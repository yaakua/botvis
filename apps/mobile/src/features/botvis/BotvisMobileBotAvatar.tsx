import { hasBotStoreUpdate, subscribeStoreUpdates } from "@t3tools/client-runtime/bot-store";
import { useGT } from "gt-react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { usePrimaryBotvisEnvironment } from "./state";
import { Image } from "expo-image";
import { useEffect, useId, useSyncExternalStore } from "react";
import { View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import Svg, {
  Circle,
  Defs,
  Ellipse,
  G,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";

import { useAppActive } from "../../lib/appState";

export type BotMobileShape =
  | "drop"
  | "triangle"
  | "cloud"
  | "circle"
  | "capsule"
  | "peanut"
  | "diamond"
  | "bean"
  | "dome"
  | "squircle"
  | "star"
  | "blob";

export type BotMobileColor =
  | "gray"
  | "blue"
  | "orange"
  | "black"
  | "green"
  | "brown"
  | "purple"
  | "red"
  | "teal"
  | "yellow"
  | "coral"
  | "navy";

export type BotMobileCharacterState =
  | "idle"
  | "working"
  | "waiting"
  | "attention"
  | "done"
  | "failed"
  | "limited";

export interface BotMobileAppearance {
  readonly shape: BotMobileShape;
  readonly color: BotMobileColor;
}

interface BotShapeSpec {
  readonly id: BotMobileShape;
  readonly centerY: number;
  readonly face: { readonly x: number; readonly y: number; readonly tilt: number };
  readonly path: string;
}

interface BotColorSpec {
  readonly id: BotMobileColor;
  readonly fill: string;
  readonly shade: string;
  readonly darkBody: boolean;
}

export const BOT_MOBILE_SHAPES: ReadonlyArray<BotShapeSpec> = [
  {
    id: "drop",
    centerY: 70,
    face: { x: 67, y: 71, tilt: -7 },
    path: "M55 20C67 16 83 31 96 47C111 66 114 86 102 101C89 116 44 117 28 100C14 84 19 60 32 42C41 30 46 23 55 20Z",
  },
  {
    id: "triangle",
    centerY: 72,
    face: { x: 64, y: 74, tilt: 4 },
    path: "M51 27C60 15 72 16 80 28L108 77C119 96 108 113 87 113H41C20 113 10 96 21 77Z",
  },
  {
    id: "cloud",
    centerY: 70,
    face: { x: 66, y: 70, tilt: -6 },
    path: "M35 45C40 21 75 18 89 37C112 37 122 68 107 88C101 97 92 102 82 102C72 115 47 115 39 102C14 104 7 73 21 55C25 50 30 47 35 45Z",
  },
  {
    id: "circle",
    centerY: 68,
    face: { x: 68, y: 66, tilt: 7 },
    path: "M64 20C93 20 113 40 113 68C113 96 92 115 64 115C36 115 15 96 15 68C15 40 35 20 64 20Z",
  },
  {
    id: "capsule",
    centerY: 72,
    face: { x: 66, y: 71, tilt: -5 },
    path: "M42 35C56 32 72 32 86 35C105 39 116 54 116 72C116 90 105 105 86 109C72 112 56 112 42 109C23 105 12 90 12 72C12 54 23 39 42 35Z",
  },
  {
    id: "peanut",
    centerY: 69,
    face: { x: 62, y: 67, tilt: -9 },
    path: "M58 21C86 16 110 37 104 61C100 75 89 79 90 91C91 112 62 119 42 111C21 102 18 81 28 67C35 57 31 27 58 21Z",
  },
  {
    id: "diamond",
    centerY: 69,
    face: { x: 65, y: 68, tilt: 6 },
    path: "M52 24C60 15 69 15 77 24L107 55C117 65 117 75 107 85L77 111C69 118 59 118 51 111L21 85C11 75 11 65 21 55Z",
  },
  {
    id: "bean",
    centerY: 70,
    face: { x: 68, y: 71, tilt: 8 },
    path: "M76 22C104 19 118 47 109 75C101 101 76 116 46 113C19 110 11 86 24 70C34 58 46 61 54 51C62 40 59 24 76 22Z",
  },
  {
    id: "dome",
    centerY: 72,
    face: { x: 65, y: 73, tilt: -4 },
    path: "M15 96C15 53 35 27 64 27C93 27 113 53 113 96C113 107 104 113 93 113H35C24 113 15 107 15 96Z",
  },
  {
    id: "squircle",
    centerY: 69,
    face: { x: 66, y: 68, tilt: 5 },
    path: "M64 22C101 22 112 33 112 69C112 105 101 115 64 115C27 115 16 105 16 69C16 33 27 22 64 22Z",
  },
  {
    id: "star",
    centerY: 70,
    face: { x: 64, y: 72, tilt: -6 },
    path: "M54 25C60 14 68 14 74 25L84 43C87 48 91 49 98 50C118 52 121 67 108 80L98 90C94 94 94 97 96 104C99 117 87 121 75 115L64 110L53 115C41 121 29 117 32 104C34 97 34 94 30 90L20 80C7 67 10 52 30 50C37 49 41 48 44 43Z",
  },
  {
    id: "blob",
    centerY: 69,
    face: { x: 66, y: 69, tilt: 8 },
    path: "M53 23C73 16 83 32 98 40C119 52 120 79 102 93C89 103 82 117 61 114C46 112 43 103 29 99C10 93 11 69 24 55C34 44 30 31 53 23Z",
  },
];

export const BOT_MOBILE_COLORS: ReadonlyArray<BotColorSpec> = [
  { id: "gray", fill: "#A1AAB8", shade: "#7E8898", darkBody: false },
  { id: "blue", fill: "#389BFF", shade: "#1878F0", darkBody: false },
  { id: "orange", fill: "#FF8424", shade: "#EB5E00", darkBody: false },
  { id: "black", fill: "#3A3E4A", shade: "#23262F", darkBody: true },
  { id: "green", fill: "#22DC7E", shade: "#0DB863", darkBody: false },
  { id: "brown", fill: "#C28654", shade: "#9E6536", darkBody: false },
  { id: "purple", fill: "#A37BF4", shade: "#7F54D9", darkBody: false },
  { id: "red", fill: "#FF526E", shade: "#E32C4E", darkBody: false },
  { id: "teal", fill: "#20D4C4", shade: "#0AAFA2", darkBody: false },
  { id: "yellow", fill: "#FFC226", shade: "#EA9F00", darkBody: false },
  { id: "coral", fill: "#FF6E9A", shade: "#EC4478", darkBody: false },
  { id: "navy", fill: "#4667B0", shade: "#2F4A8A", darkBody: true },
];

const SHAPE_IDS = new Set<string>(BOT_MOBILE_SHAPES.map((item) => item.id));
const COLOR_IDS = new Set<string>(BOT_MOBILE_COLORS.map((item) => item.id));
const SHAPE_BY_ID = new Map<BotMobileShape, BotShapeSpec>(
  BOT_MOBILE_SHAPES.map((item) => [item.id, item]),
);
const COLOR_BY_ID = new Map<BotMobileColor, BotColorSpec>(
  BOT_MOBILE_COLORS.map((item) => [item.id, item]),
);

const DEFAULT_SHAPE: BotMobileShape = "cloud";
const DEFAULT_COLOR: BotMobileColor = "red";
const BRAND_BODY_CENTER_Y = 74;

export const BOTVIS_BRAND_AVATAR = "brand:botvis" as const;

export function encodeBotMobileAvatar(shape: BotMobileShape, color: BotMobileColor): string {
  return `${shape}:${color}`;
}

export function getDefaultNewBotMobileAvatar(): BotMobileAppearance {
  return { shape: DEFAULT_SHAPE, color: DEFAULT_COLOR };
}

export function getRandomBotMobileAvatar(random: () => number = Math.random): BotMobileAppearance {
  const shapeIndex = Math.floor(random() * BOT_MOBILE_SHAPES.length) % BOT_MOBILE_SHAPES.length;
  const colorIndex = Math.floor(random() * BOT_MOBILE_COLORS.length) % BOT_MOBILE_COLORS.length;
  return {
    shape: BOT_MOBILE_SHAPES[shapeIndex]?.id ?? DEFAULT_SHAPE,
    color: BOT_MOBILE_COLORS[colorIndex]?.id ?? DEFAULT_COLOR,
  };
}

export function isBotvisBrandAvatar(avatar: string | null | undefined, seed: string): boolean {
  if (avatar === BOTVIS_BRAND_AVATAR) return true;
  if (avatar && avatar.includes(":")) return false;
  return seed === "bot-default";
}

function hashString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

export function resolveBotAppearance(
  avatar: string | null | undefined,
  seed: string,
): BotMobileAppearance {
  if (avatar && avatar.includes(":")) {
    const [rawShape, rawColor] = avatar.split(":");
    const shape =
      rawShape && SHAPE_IDS.has(rawShape) ? (rawShape as BotMobileShape) : DEFAULT_SHAPE;
    const color =
      rawColor && COLOR_IDS.has(rawColor) ? (rawColor as BotMobileColor) : DEFAULT_COLOR;
    return { shape, color };
  }

  if (seed === "bot-default") {
    return { shape: "circle", color: "gray" };
  }

  const h = hashString(seed || "bot");
  const shape = BOT_MOBILE_SHAPES[h % BOT_MOBILE_SHAPES.length]?.id ?? DEFAULT_SHAPE;
  const color = BOT_MOBILE_COLORS[(h >>> 3) % BOT_MOBILE_COLORS.length]?.id ?? DEFAULT_COLOR;
  return { shape, color };
}

export interface BotvisMobileBotAvatarProps {
  readonly avatar?: string | null | undefined;
  readonly botId: string;
  readonly size: number;
  readonly state?: BotMobileCharacterState | undefined;
  readonly active?: boolean | undefined;
  readonly accessibilityLabel?: string | undefined;
  /** Render a top-right update indicator for AI Apps installed from the Store. */
  readonly storeApp?: boolean | undefined;
  readonly storeBadgeBorderClassName?: string | undefined;
}

interface BotHandColors {
  readonly fill: string;
  readonly shade: string;
}

const BRAND_HAND: BotHandColors = { fill: "#F7F5EE", shade: "#DFDCD1" };

function useBotCharacterMotion(input: {
  readonly state: BotMobileCharacterState;
  readonly active: boolean;
  readonly seed: string;
  readonly pixels: number;
}) {
  const { state, active, seed, pixels } = input;
  const reducedMotion = useReducedMotion();
  const appActive = useAppActive();
  const isWorking = state === "working";
  const isWaiting = state === "waiting";
  const isAttention = state === "attention";
  const isLiveActive = !isWorking && active && state === "idle";
  const compact = pixels < 40;

  const scaleFactor = pixels / 128;
  const phaseDelayMs = (hashString(seed || "bot") % 12) * 140;

  const poseY = useSharedValue(0);
  const poseX = useSharedValue(0);
  const poseRotate = useSharedValue(0);
  const poseScaleX = useSharedValue(1);
  const poseScaleY = useSharedValue(1);
  const gazeX = useSharedValue(0);
  const gazeY = useSharedValue(0);
  const blinkScaleY = useSharedValue(1);
  const typingOpacity = useSharedValue(0.35);
  const propRotate = useSharedValue(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives UI-thread Reanimated character state & live conversing motion
  useEffect(() => {
    if (!appActive) {
      cancelAnimation(poseY);
      cancelAnimation(poseX);
      cancelAnimation(poseRotate);
      cancelAnimation(poseScaleX);
      cancelAnimation(poseScaleY);
      cancelAnimation(gazeX);
      cancelAnimation(gazeY);
      cancelAnimation(blinkScaleY);
      cancelAnimation(typingOpacity);
      cancelAnimation(propRotate);
      return;
    }

    const restX = isWaiting ? -6 * scaleFactor : isAttention ? -5 * scaleFactor : 0;
    const restY = isWorking ? -2 * scaleFactor : isAttention ? -1.5 * scaleFactor : 0;
    const restRot = isWorking ? -2 : 0;

    poseX.set(withTiming(restX, { duration: 260, easing: Easing.out(Easing.cubic) }));
    poseY.set(withTiming(restY, { duration: 260, easing: Easing.out(Easing.cubic) }));
    poseRotate.set(withTiming(restRot, { duration: 260, easing: Easing.out(Easing.cubic) }));
    poseScaleX.set(1);
    poseScaleY.set(1);
    gazeX.set(0);
    gazeY.set(0);
    blinkScaleY.set(1);
    typingOpacity.set(0.35);
    propRotate.set(0);

    if (reducedMotion) {
      return;
    }

    const easeInOut = Easing.inOut(Easing.sin);
    const gazeEase = Easing.inOut(Easing.cubic);

    if (isWorking) {
      // Brisk working breath + subtle tilt matching PC's cbc-breathe-working
      poseY.set(
        withDelay(
          phaseDelayMs % 600,
          withRepeat(
            withSequence(
              withTiming(-3.6 * scaleFactor, { duration: 1050, easing: easeInOut }),
              withTiming(-1.4 * scaleFactor, { duration: 1050, easing: easeInOut }),
            ),
            -1,
            false,
          ),
        ),
      );
      poseRotate.set(
        withDelay(
          phaseDelayMs % 600,
          withRepeat(
            withSequence(
              withTiming(-0.8, { duration: 1050, easing: easeInOut }),
              withTiming(-2.4, { duration: 1050, easing: easeInOut }),
            ),
            -1,
            false,
          ),
        ),
      );
      poseScaleX.set(
        withDelay(
          phaseDelayMs % 600,
          withRepeat(
            withSequence(
              withTiming(1.022, { duration: 1050, easing: easeInOut }),
              withTiming(0.992, { duration: 1050, easing: easeInOut }),
            ),
            -1,
            false,
          ),
        ),
      );
      poseScaleY.set(
        withDelay(
          phaseDelayMs % 600,
          withRepeat(
            withSequence(
              withTiming(0.982, { duration: 1050, easing: easeInOut }),
              withTiming(1.01, { duration: 1050, easing: easeInOut }),
            ),
            -1,
            false,
          ),
        ),
      );

      // Scanning eye gaze left-right while looking down at laptop (cbc-gaze-working)
      const dx = 4.6 * scaleFactor;
      const dy = 1.6 * scaleFactor;
      gazeX.set(
        withDelay(
          phaseDelayMs % 900,
          withRepeat(
            withSequence(
              withTiming(-dx, { duration: 480, easing: gazeEase }),
              withDelay(280, withTiming(dx, { duration: 540, easing: gazeEase })),
              withDelay(260, withTiming(-dx * 0.75, { duration: 460, easing: gazeEase })),
              withDelay(220, withTiming(dx * 0.85, { duration: 500, easing: gazeEase })),
              withDelay(320, withTiming(0, { duration: 420, easing: gazeEase })),
            ),
            -1,
            false,
          ),
        ),
      );
      gazeY.set(
        withDelay(
          phaseDelayMs % 900,
          withRepeat(
            withSequence(
              withTiming(dy * 0.4, { duration: 750, easing: gazeEase }),
              withTiming(-dy * 1.4, { duration: 580, easing: gazeEase }),
              withDelay(360, withTiming(dy * 0.5, { duration: 680, easing: gazeEase })),
              withTiming(0, { duration: 580, easing: gazeEase }),
            ),
            -1,
            false,
          ),
        ),
      );

      // Brisk working blinks (cbc-blink-working)
      blinkScaleY.set(
        withDelay(
          (phaseDelayMs + 500) % 1400,
          withRepeat(
            withSequence(
              withDelay(
                1550,
                withTiming(0.14, { duration: 85, easing: Easing.inOut(Easing.quad) }),
              ),
              withTiming(1, { duration: 110, easing: Easing.out(Easing.quad) }),
              withDelay(
                1850,
                withTiming(0.14, { duration: 85, easing: Easing.inOut(Easing.quad) }),
              ),
              withTiming(1, { duration: 110, easing: Easing.out(Easing.quad) }),
            ),
            -1,
            false,
          ),
        ),
      );

      // Pulsing typing cursor on laptop lid (cbc-typing)
      typingOpacity.set(
        withRepeat(
          withSequence(
            withTiming(1, { duration: 360, easing: Easing.inOut(Easing.quad) }),
            withTiming(0.28, { duration: 360, easing: Easing.inOut(Easing.quad) }),
            withTiming(0.85, { duration: 320, easing: Easing.inOut(Easing.quad) }),
            withTiming(0.28, { duration: 420, easing: Easing.inOut(Easing.quad) }),
          ),
          -1,
          false,
        ),
      );
    } else if (isWaiting) {
      // Gentle clock ring / waiting sway
      propRotate.set(
        withDelay(
          260,
          withRepeat(
            withSequence(
              withTiming(7, { duration: 140, easing: Easing.inOut(Easing.quad) }),
              withTiming(-6, { duration: 140, easing: Easing.inOut(Easing.quad) }),
              withTiming(4, { duration: 120, easing: Easing.inOut(Easing.quad) }),
              withTiming(0, { duration: 120, easing: Easing.out(Easing.quad) }),
              withDelay(3200, withTiming(0, { duration: 0 })),
            ),
            -1,
            false,
          ),
        ),
      );
    } else if (isAttention) {
      // Gentle sign wave
      propRotate.set(
        withDelay(
          220,
          withRepeat(
            withSequence(
              withTiming(-6, { duration: 220, easing: Easing.inOut(Easing.quad) }),
              withTiming(4, { duration: 220, easing: Easing.inOut(Easing.quad) }),
              withTiming(0, { duration: 200, easing: Easing.out(Easing.quad) }),
              withDelay(2800, withTiming(0, { duration: 0 })),
            ),
            -1,
            false,
          ),
        ),
      );
    } else if (isLiveActive || !compact) {
      // Subtle occasional blink (and very soft breath when active)
      if (isLiveActive) {
        poseY.set(
          withRepeat(
            withSequence(
              withTiming(-1.4 * scaleFactor, { duration: 2200, easing: easeInOut }),
              withTiming(0, { duration: 2200, easing: easeInOut }),
            ),
            -1,
            false,
          ),
        );
      }
      blinkScaleY.set(
        withDelay(
          (phaseDelayMs + 1200) % 4200,
          withRepeat(
            withSequence(
              withDelay(
                5200,
                withTiming(0.12, { duration: 85, easing: Easing.inOut(Easing.quad) }),
              ),
              withTiming(1, { duration: 115, easing: Easing.out(Easing.quad) }),
              withDelay(2800, withTiming(1, { duration: 0 })),
            ),
            -1,
            false,
          ),
        ),
      );
    }

    return () => {
      cancelAnimation(poseY);
      cancelAnimation(poseX);
      cancelAnimation(poseRotate);
      cancelAnimation(poseScaleX);
      cancelAnimation(poseScaleY);
      cancelAnimation(gazeX);
      cancelAnimation(gazeY);
      cancelAnimation(blinkScaleY);
      cancelAnimation(typingOpacity);
      cancelAnimation(propRotate);
    };
  }, [
    appActive,
    blinkScaleY,
    compact,
    gazeX,
    gazeY,
    isAttention,
    isLiveActive,
    isWaiting,
    isWorking,
    phaseDelayMs,
    poseRotate,
    poseScaleX,
    poseScaleY,
    poseX,
    poseY,
    propRotate,
    reducedMotion,
    scaleFactor,
    typingOpacity,
  ]);

  const poseStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: poseX.value },
      { translateY: poseY.value },
      { rotate: `${poseRotate.value}deg` },
      { scaleX: poseScaleX.value },
      { scaleY: poseScaleY.value },
    ],
  }));

  const eyesStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: gazeX.value },
      { translateY: gazeY.value },
      { scaleY: blinkScaleY.value },
    ],
  }));

  const typingStyle = useAnimatedStyle(() => ({
    opacity: typingOpacity.value,
  }));

  const propStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${propRotate.value}deg` }],
  }));

  return { poseStyle, eyesStyle, typingStyle, propStyle };
}

function BotStatusPropOverlay(props: {
  readonly state: BotMobileCharacterState;
  readonly pixels: number;
  readonly viewBoxY: number;
  readonly hand: BotHandColors;
  readonly typingStyle: ReturnType<typeof useBotCharacterMotion>["typingStyle"];
  readonly propStyle: ReturnType<typeof useBotCharacterMotion>["propStyle"];
}) {
  const { state, pixels, viewBoxY, hand, typingStyle, propStyle } = props;
  if (state === "idle" || state === "limited") {
    return null;
  }
  const viewBox = `0 ${viewBoxY} 128 128`;
  const scale = pixels / 128;

  if (state === "working") {
    const barLeft = 36 * scale;
    const barTop = (90.5 - viewBoxY) * scale;
    const barWidth = Math.max(4, 14 * scale);
    const barHeight = Math.max(1.5, 2.8 * scale);
    return (
      <View
        pointerEvents="none"
        style={{ position: "absolute", inset: 0, width: pixels, height: pixels }}
      >
        <Svg width={pixels} height={pixels} viewBox={viewBox}>
          <Path
            d="M29 91Q29 86 34 86H94Q99 86 99 91L96 115H32Z"
            fill="#90A4BE"
            stroke="#E1EBF9"
            strokeWidth={1.3}
          />
          <Path d="M24 115H104Q104 122 97 122H31Q24 122 24 115Z" fill="#6F86A5" />
          <Circle cx="64" cy="100" r="3.5" fill="#F4F8FF" />
        </Svg>
        {pixels >= 36 ? (
          <Animated.View
            style={[
              {
                position: "absolute",
                left: barLeft,
                top: barTop,
                width: barWidth,
                height: barHeight,
                borderRadius: barHeight / 2,
                backgroundColor: "#D6E8FA",
              },
              typingStyle,
            ]}
          />
        ) : null}
      </View>
    );
  }

  if (state === "waiting") {
    return (
      <Animated.View
        pointerEvents="none"
        style={[{ position: "absolute", inset: 0, width: pixels, height: pixels }, propStyle]}
      >
        <Svg width={pixels} height={pixels} viewBox={viewBox}>
          <G translateX={102} translateY={59} scale={1.15}>
            <G translateX={-102} translateY={-58}>
              <Circle
                cx="102"
                cy="58"
                r="18"
                fill="#8FA7C4"
                stroke="#FFFFFF"
                strokeOpacity={0.9}
                strokeWidth={3}
              />
              <Circle cx="102" cy="58" r="13.5" fill="#F8FAFC" />
              <Path
                d="M102 49V58L96 64"
                fill="none"
                stroke="#607B9B"
                strokeWidth={3.6}
                strokeLinecap="round"
              />
              <Circle cx="102" cy="58" r="2.2" fill="#607B9B" />
            </G>
          </G>
        </Svg>
      </Animated.View>
    );
  }

  if (state === "attention" || state === "done" || state === "failed") {
    const signColor = state === "attention" ? "#F59E0B" : state === "done" ? "#1FA463" : "#E5484D";
    return (
      <Animated.View
        pointerEvents="none"
        style={[{ position: "absolute", inset: 0, width: pixels, height: pixels }, propStyle]}
      >
        <Svg width={pixels} height={pixels} viewBox={viewBox}>
          <G originX={100} originY={70} rotation={8}>
            <Rect x="97.5" y="74" width="5.5" height="34" rx="2.75" fill="#9A6A3A" />
            <Rect
              x="80"
              y="45"
              width="41"
              height="33"
              rx="7.5"
              fill={signColor}
              stroke="#FFFFFF"
              strokeOpacity={0.9}
              strokeWidth={3}
            />
            {state === "attention" ? (
              <>
                <Path
                  d="M94.5 56.5Q95 51 100.5 51Q106.5 51 106.5 56.3Q106.5 59.8 102.2 61.6Q100.5 62.4 100.5 65"
                  fill="none"
                  stroke="#FFFFFF"
                  strokeWidth={5.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <Circle cx="100.5" cy="71.5" r="3.3" fill="#FFFFFF" />
              </>
            ) : state === "done" ? (
              <Path
                d="M90.5 62.5L97 69L109.5 55.5"
                fill="none"
                stroke="#FFFFFF"
                strokeWidth={6}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : (
              <Path
                d="M93 54.5L107 68.5M107 54.5L93 68.5"
                fill="none"
                stroke="#FFFFFF"
                strokeWidth={6}
                strokeLinecap="round"
              />
            )}
            <Circle
              cx="100.2"
              cy="93"
              r="6.6"
              fill={hand.fill}
              stroke={hand.shade}
              strokeWidth={1.2}
            />
          </G>
        </Svg>
      </Animated.View>
    );
  }

  return null;
}

function BotvisMobileBrandCharacter(props: {
  readonly botId: string;
  readonly size: number;
  readonly state: BotMobileCharacterState;
  readonly active: boolean;
  readonly accessibilityLabel?: string | undefined;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const id = `mb-brand-${uid}`;
  const pixels = Number.isFinite(props.size) ? Math.max(20, props.size) : 44;
  const framesBody = pixels < 40 && props.state !== "limited";
  const viewBoxY = framesBody ? BRAND_BODY_CENTER_Y - 64 : 0;
  const viewBox = `0 ${viewBoxY} 128 128`;
  const motion = useBotCharacterMotion({
    state: props.state,
    active: props.active,
    seed: props.botId,
    pixels,
  });

  const eyesOffsetY = props.state === "working" ? 5.5 : props.state === "waiting" ? -2 : 0;
  const eyesOffsetX = props.state === "waiting" ? 2.5 : 0;

  return (
    <View
      accessibilityLabel={props.accessibilityLabel}
      style={{ width: pixels, height: pixels, overflow: "visible" }}
    >
      <Animated.View style={[{ width: pixels, height: pixels }, motion.poseStyle]}>
        <Svg width={pixels} height={pixels} viewBox={viewBox}>
          <Defs>
            <LinearGradient
              id={`${id}-badge`}
              x1="92"
              y1="88"
              x2="114"
              y2="114"
              gradientUnits="userSpaceOnUse"
            >
              <Stop offset="0%" stopColor="#FFB830" />
              <Stop offset="100%" stopColor="#F5820D" />
            </LinearGradient>
          </Defs>
          {pixels >= 40 ? (
            <Ellipse cx="64" cy="119" rx="34" ry="3" fill="#000000" fillOpacity={0.08} />
          ) : null}
          <Rect x="39.77" y="81.7" width="12.36" height="27.08" rx="6.18" fill="#F8A52A" />
          <Rect x="58.52" y="80.87" width="12.36" height="35.13" rx="6.18" fill="#EF6548" />
          <Rect x="77.26" y="77.12" width="12.36" height="27.08" rx="6.18" fill="#D03B1C" />
          <G originX={64} originY={53.24} rotation={-8.2}>
            <Path
              d="M 24.43 59.63 C 24.43 37.13 41.78 22.00 64.00 22.00 C 86.22 22.00 103.57 37.13 103.57 59.63 C 103.57 68.79 86.63 75.46 64.00 75.46 C 41.37 75.46 24.43 68.79 24.43 59.63 Z"
              fill="#ED9821"
            />
            <Path
              d="M 24.43 56.02 C 24.43 35.19 41.78 22.00 64.00 22.00 C 86.22 22.00 103.57 35.19 103.57 56.02 C 103.57 63.24 86.63 68.24 64.00 68.24 C 41.37 68.24 24.43 63.24 24.43 56.02 Z"
              fill="#CE3A1C"
            />
          </G>
          {pixels >= 40 ? (
            <G>
              <Circle
                cx="102"
                cy="101"
                r="14.5"
                fill={`url(#${id}-badge)`}
                stroke="#1A1B20"
                strokeWidth="2.6"
              />
              <Path
                d="M102 93.4L104.2 98.1L109.4 98.7L105.5 102.2L106.6 107.3L102 104.7L97.4 107.3L98.5 102.2L94.6 98.7L99.8 98.1Z"
                fill="#FFFFFF"
              />
            </G>
          ) : null}
        </Svg>
        <Animated.View
          pointerEvents="none"
          style={[
            { position: "absolute", inset: 0, width: pixels, height: pixels },
            motion.eyesStyle,
          ]}
        >
          <Svg width={pixels} height={pixels} viewBox={viewBox}>
            <G translateX={eyesOffsetX} translateY={eyesOffsetY}>
              <G originX={64} originY={53.24} rotation={-8.2}>
                <Rect x="53.45" y="44.49" width="6.39" height="12.5" rx="3.19" fill="#171719" />
                <Rect x="67.89" y="44.22" width="6.39" height="12.5" rx="3.19" fill="#171719" />
              </G>
            </G>
          </Svg>
        </Animated.View>
      </Animated.View>
      <BotStatusPropOverlay
        state={props.state}
        pixels={pixels}
        viewBoxY={viewBoxY}
        hand={BRAND_HAND}
        typingStyle={motion.typingStyle}
        propStyle={motion.propStyle}
      />
    </View>
  );
}

function ConfigurableMobileBotCharacter(props: {
  readonly botId: string;
  readonly appearance: BotMobileAppearance;
  readonly size: number;
  readonly state: BotMobileCharacterState;
  readonly active: boolean;
  readonly accessibilityLabel?: string | undefined;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const id = `mb-cfg-${uid}`;
  const shape = SHAPE_BY_ID.get(props.appearance.shape) ?? BOT_MOBILE_SHAPES[4]!;
  const color = COLOR_BY_ID.get(props.appearance.color) ?? BOT_MOBILE_COLORS[4]!;
  const pixels = Number.isFinite(props.size) ? Math.max(20, props.size) : 44;
  const framesBody = pixels < 40 && props.state !== "limited";
  const viewBoxY = framesBody ? shape.centerY - 64 : 0;
  const viewBox = `0 ${viewBoxY} 128 128`;
  const motion = useBotCharacterMotion({
    state: props.state,
    active: props.active,
    seed: props.botId,
    pixels,
  });

  const eyeFill = color.darkBody ? "#FAF9F5" : "#17181D";
  const glintFill = color.darkBody ? "#17181D" : "#FFFFFF";
  const glintOpacity = color.darkBody ? 0.28 : 0.88;
  const stateEyeDx = props.state === "waiting" ? 3 : 0;
  const stateEyeDy = props.state === "working" ? 6.5 : props.state === "waiting" ? -2 : 0;
  const stateEyeTilt =
    props.state === "attention" || props.state === "done" || props.state === "failed" ? -10 : 0;
  const faceDx = shape.face.x - 64 + stateEyeDx;
  const faceDy = shape.face.y - 73 + stateEyeDy;

  return (
    <View
      accessibilityLabel={props.accessibilityLabel}
      style={{ width: pixels, height: pixels, overflow: "visible" }}
    >
      <Animated.View style={[{ width: pixels, height: pixels }, motion.poseStyle]}>
        <Svg width={pixels} height={pixels} viewBox={viewBox}>
          <Defs>
            <LinearGradient id={`${id}-body`} x1="15%" y1="0%" x2="88%" y2="100%">
              <Stop offset="0%" stopColor={color.fill} />
              <Stop offset="100%" stopColor={color.shade} />
            </LinearGradient>
            <RadialGradient id={`${id}-sheen`} cx="30%" cy="22%" r="62%">
              <Stop offset="0%" stopColor="#FFFFFF" stopOpacity={0.26} />
              <Stop offset="55%" stopColor="#FFFFFF" stopOpacity={0.06} />
              <Stop offset="100%" stopColor="#FFFFFF" stopOpacity={0} />
            </RadialGradient>
          </Defs>
          {pixels >= 40 ? (
            <Ellipse cx="64" cy="119" rx="39" ry="3" fill="#000000" fillOpacity={0.08} />
          ) : null}
          <Path d={shape.path} fill={`url(#${id}-body)`} />
          {pixels >= 40 ? <Path d={shape.path} fill={`url(#${id}-sheen)`} /> : null}
        </Svg>
        <Animated.View
          pointerEvents="none"
          style={[
            { position: "absolute", inset: 0, width: pixels, height: pixels },
            motion.eyesStyle,
          ]}
        >
          <Svg width={pixels} height={pixels} viewBox={viewBox}>
            <G translateX={faceDx} translateY={faceDy}>
              <G originX={64} originY={73} rotation={shape.face.tilt + stateEyeTilt}>
                <Rect x="47.5" y="62.5" width="10.5" height="21" rx="5.25" fill={eyeFill} />
                {pixels >= 40 ? (
                  <Circle cx="51.2" cy="67.8" r="2.1" fill={glintFill} fillOpacity={glintOpacity} />
                ) : null}
                <Rect x="70" y="62" width="10.5" height="22" rx="5.25" fill={eyeFill} />
                {pixels >= 40 ? (
                  <Circle cx="73.7" cy="67.4" r="2.1" fill={glintFill} fillOpacity={glintOpacity} />
                ) : null}
              </G>
            </G>
          </Svg>
        </Animated.View>
      </Animated.View>
      <BotStatusPropOverlay
        state={props.state}
        pixels={pixels}
        viewBoxY={viewBoxY}
        hand={{ fill: color.fill, shade: color.shade }}
        typingStyle={motion.typingStyle}
        propStyle={motion.propStyle}
      />
    </View>
  );
}

export function isCustomBotAvatar(avatar: string | null | undefined): avatar is string {
  return typeof avatar === "string" && /^data:image\/[a-z0-9.+-]+;base64,/i.test(avatar.trim());
}

export function StoreSourceLabel() {
  const gt = useGT();
  return (
    <View className="max-w-full shrink-0 rounded-md bg-subtle px-1.5">
      <Text textRole="micro" numberOfLines={1} className="font-t3-medium text-foreground-secondary">
        {gt("From Store")}
      </Text>
    </View>
  );
}

export function useBotStoreUpdate(botId: string) {
  const { environmentId } = usePrimaryBotvisEnvironment();
  return useSyncExternalStore(subscribeStoreUpdates, () => hasBotStoreUpdate(environmentId, botId));
}

function MobileStoreUpdateBadge(props: {
  readonly botId: string;
  readonly size: number;
  readonly borderClassName?: string | undefined;
}) {
  const gt = useGT();
  const available = useBotStoreUpdate(props.botId);
  if (!available) return null;
  const badgeSize = Math.round(Math.max(12, Math.min(20, props.size * 0.4)));
  const iconSize = badgeSize - 3;
  return (
    <View
      pointerEvents="none"
      accessible
      accessibilityLabel={gt("Update available")}
      className={`absolute -top-0.5 -right-0.5 items-center justify-center rounded-full border bg-primary ${props.borderClassName ?? "border-screen"}`}
      style={{ width: badgeSize + 2, height: badgeSize + 2 }}
    >
      <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none">
        <Path
          d="M12 19V5M5 12L12 5L19 12"
          stroke="white"
          strokeWidth={3}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Svg>
    </View>
  );
}

/**
 * PC-matching Botvis character avatar rendered natively via react-native-svg
 * with Reanimated UI-thread live motion and state props (laptop/clock/sign).
 */
export function BotvisMobileBotAvatar({
  avatar,
  botId,
  size,
  state = "idle",
  active = false,
  accessibilityLabel,
  storeApp = false,
  storeBadgeBorderClassName,
}: BotvisMobileBotAvatarProps) {
  const pixels = Number.isFinite(size) ? Math.max(18, size) : 44;
  const isBrand = isBotvisBrandAvatar(avatar, botId);

  const avatarNode = isCustomBotAvatar(avatar) ? (
    <View
      style={{
        width: pixels,
        height: pixels,
        alignItems: "center",
        justifyContent: "center",
      }}
      accessible={Boolean(accessibilityLabel)}
      accessibilityLabel={accessibilityLabel}
    >
      <Image
        source={{ uri: avatar }}
        style={{
          width: pixels,
          height: pixels,
          borderRadius: Math.round(pixels * 0.22),
        }}
        contentFit="contain"
      />
    </View>
  ) : isBrand ? (
    <BotvisMobileBrandCharacter
      botId={botId}
      size={size}
      state={state}
      active={active}
      accessibilityLabel={accessibilityLabel}
    />
  ) : (
    <ConfigurableMobileBotCharacter
      botId={botId}
      appearance={resolveBotAppearance(avatar, botId)}
      size={size}
      state={state}
      active={active}
      accessibilityLabel={accessibilityLabel}
    />
  );

  if (!storeApp || isBrand || pixels < 22) {
    return avatarNode;
  }

  return (
    <View style={{ width: pixels, height: pixels, position: "relative" }}>
      {avatarNode}
      <MobileStoreUpdateBadge
        botId={botId}
        size={pixels}
        borderClassName={storeBadgeBorderClassName}
      />
    </View>
  );
}
