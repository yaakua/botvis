import { useId } from "react";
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

const BOT_SHAPES: ReadonlyArray<BotShapeSpec> = [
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

const BOT_COLORS: ReadonlyArray<BotColorSpec> = [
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

const SHAPE_IDS = new Set<string>(BOT_SHAPES.map((item) => item.id));
const COLOR_IDS = new Set<string>(BOT_COLORS.map((item) => item.id));
const SHAPE_BY_ID = new Map<BotMobileShape, BotShapeSpec>(
  BOT_SHAPES.map((item) => [item.id, item]),
);
const COLOR_BY_ID = new Map<BotMobileColor, BotColorSpec>(
  BOT_COLORS.map((item) => [item.id, item]),
);

const DEFAULT_SHAPE: BotMobileShape = "cloud";
const DEFAULT_COLOR: BotMobileColor = "red";
const BRAND_BODY_CENTER_Y = 74;

export const BOTVIS_BRAND_AVATAR = "brand:botvis" as const;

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
  const shape = BOT_SHAPES[h % BOT_SHAPES.length]?.id ?? DEFAULT_SHAPE;
  const color = BOT_COLORS[(h >>> 3) % BOT_COLORS.length]?.id ?? DEFAULT_COLOR;
  return { shape, color };
}

export interface BotvisMobileBotAvatarProps {
  readonly avatar?: string | null | undefined;
  readonly botId: string;
  readonly size: number;
  readonly state?: BotMobileCharacterState | undefined;
  readonly accessibilityLabel?: string | undefined;
}

function BotvisMobileBrandCharacter(props: {
  readonly size: number;
  readonly state: BotMobileCharacterState;
  readonly accessibilityLabel?: string | undefined;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const id = `mb-brand-${uid}`;
  const pixels = Number.isFinite(props.size) ? Math.max(20, props.size) : 44;
  const framesBody = pixels < 40 && props.state !== "limited";

  return (
    <Svg
      accessibilityLabel={props.accessibilityLabel}
      width={pixels}
      height={pixels}
      viewBox={framesBody ? `0 ${BRAND_BODY_CENTER_Y - 64} 128 128` : "0 0 128 128"}
    >
      <Defs>
        <LinearGradient
          id={`${id}-body`}
          x1="28"
          y1="20"
          x2="104"
          y2="116"
          gradientUnits="userSpaceOnUse"
        >
          <Stop offset="0%" stopColor="#FFFFFF" />
          <Stop offset="65%" stopColor="#F5F3EC" />
          <Stop offset="100%" stopColor="#E4E0D4" />
        </LinearGradient>
        <LinearGradient
          id={`${id}-visor`}
          x1="64"
          y1="54"
          x2="64"
          y2="88"
          gradientUnits="userSpaceOnUse"
        >
          <Stop offset="0%" stopColor="#262830" />
          <Stop offset="100%" stopColor="#14151A" />
        </LinearGradient>
        <LinearGradient
          id={`${id}-signal`}
          x1="76"
          y1="61"
          x2="76"
          y2="83"
          gradientUnits="userSpaceOnUse"
        >
          <Stop offset="0%" stopColor="#FF643D" />
          <Stop offset="100%" stopColor="#F04318" />
        </LinearGradient>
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
      <Ellipse cx="64" cy="119" rx="39" ry="3" fill="#000000" fillOpacity={0.08} />
      <Rect
        x="16"
        y="24"
        width="96"
        height="94"
        rx="38"
        fill={`url(#${id}-body)`}
        stroke="#D6D2C7"
        strokeWidth="1.5"
      />
      <G originX={64} originY={71} rotation={-4}>
        <Rect
          x="32"
          y="54"
          width="64"
          height="34"
          rx="17"
          fill={`url(#${id}-visor)`}
          stroke="#111216"
          strokeWidth="1.2"
        />
        <Circle cx="52" cy="71" r="6.2" fill="#FAF9F5" />
        <Rect x="70.5" y="60.5" width="11" height="21" rx="5.5" fill={`url(#${id}-signal)`} />
      </G>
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
    </Svg>
  );
}

function ConfigurableMobileBotCharacter(props: {
  readonly appearance: BotMobileAppearance;
  readonly size: number;
  readonly state: BotMobileCharacterState;
  readonly accessibilityLabel?: string | undefined;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const id = `mb-cfg-${uid}`;
  const shape = SHAPE_BY_ID.get(props.appearance.shape) ?? BOT_SHAPES[4]!;
  const color = COLOR_BY_ID.get(props.appearance.color) ?? BOT_COLORS[4]!;
  const pixels = Number.isFinite(props.size) ? Math.max(20, props.size) : 44;
  const framesBody = pixels < 40 && props.state !== "limited";

  const eyeFill = color.darkBody ? "#FAF9F5" : "#17181D";
  const glintFill = color.darkBody ? "#17181D" : "#FFFFFF";
  const glintOpacity = color.darkBody ? 0.28 : 0.88;
  const faceDx = shape.face.x - 64;
  const faceDy = shape.face.y - 73;

  return (
    <Svg
      accessibilityLabel={props.accessibilityLabel}
      width={pixels}
      height={pixels}
      viewBox={framesBody ? `0 ${shape.centerY - 64} 128 128` : "0 0 128 128"}
    >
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
      <Ellipse cx="64" cy="119" rx="39" ry="3" fill="#000000" fillOpacity={0.08} />
      <Path d={shape.path} fill={`url(#${id}-body)`} />
      <Path d={shape.path} fill={`url(#${id}-sheen)`} />
      <G translateX={faceDx} translateY={faceDy}>
        <G originX={64} originY={73} rotation={shape.face.tilt}>
          <Rect x="47.5" y="62.5" width="10.5" height="21" rx="5.25" fill={eyeFill} />
          <Circle cx="51.2" cy="67.8" r="2.1" fill={glintFill} fillOpacity={glintOpacity} />
          <Rect x="70" y="62" width="10.5" height="22" rx="5.25" fill={eyeFill} />
          <Circle cx="73.7" cy="67.4" r="2.1" fill={glintFill} fillOpacity={glintOpacity} />
        </G>
      </G>
    </Svg>
  );
}

/**
 * PC-matching Botvis character avatar rendered natively via react-native-svg.
 */
export function BotvisMobileBotAvatar({
  avatar,
  botId,
  size,
  state = "idle",
  accessibilityLabel,
}: BotvisMobileBotAvatarProps) {
  if (isBotvisBrandAvatar(avatar, botId)) {
    return (
      <BotvisMobileBrandCharacter
        size={size}
        state={state}
        accessibilityLabel={accessibilityLabel}
      />
    );
  }

  return (
    <ConfigurableMobileBotCharacter
      appearance={resolveBotAppearance(avatar, botId)}
      size={size}
      state={state}
      accessibilityLabel={accessibilityLabel}
    />
  );
}
