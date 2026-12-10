import {
  botColors,
  botShapes,
  type BotAppearance,
  type BotColor,
  type BotShape,
} from "../../../apps/web/src/components/bot-character-configurable/catalog.ts";

export { botColors, botShapes, type BotAppearance, type BotColor, type BotShape };

const SHAPE_IDS = new Set<string>(botShapes.map((item) => item.id));
const COLOR_IDS = new Set<string>(botColors.map((item) => item.id));

const DEFAULT_SHAPE: BotShape = "cloud";
const DEFAULT_COLOR: BotColor = "red";

export const BOTVIS_BRAND_AVATAR = "brand:botvis" as const;

export const MAX_CUSTOM_BOT_AVATAR_URL_LENGTH = 2_400_000;

const CUSTOM_BOT_AVATAR_DATA_URL_RE =
  /^data:image\/(?:png|webp|gif|jpeg|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;

export type CustomBotAvatarDataUrl = `data:image/${string}`;

export function isCustomBotAvatar(
  avatar: string | null | undefined,
): avatar is CustomBotAvatarDataUrl {
  if (typeof avatar !== "string") return false;
  if (avatar.length === 0 || avatar.length > MAX_CUSTOM_BOT_AVATAR_URL_LENGTH) return false;
  return CUSTOM_BOT_AVATAR_DATA_URL_RE.test(avatar);
}

export function getCustomBotAvatarMimeType(avatar: string | null | undefined): string | null {
  if (!isCustomBotAvatar(avatar)) return null;
  const semiIdx = avatar.indexOf(";");
  return semiIdx > 5 ? avatar.slice(5, semiIdx) : null;
}

export function isBotvisBrandAvatar(avatar: string | null | undefined, seed: string): boolean {
  if (avatar === BOTVIS_BRAND_AVATAR) return true;
  if (isCustomBotAvatar(avatar)) return false;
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

export function encodeBotAvatar(shape: BotShape, color: BotColor): string {
  return `${shape}:${color}`;
}

export function resolveBotAppearance(
  avatar: string | null | undefined,
  seed: string,
): BotAppearance {
  if (avatar && !isCustomBotAvatar(avatar) && avatar.includes(":")) {
    const [rawShape, rawColor] = avatar.split(":");
    const shape = rawShape && SHAPE_IDS.has(rawShape) ? (rawShape as BotShape) : DEFAULT_SHAPE;
    const color = rawColor && COLOR_IDS.has(rawColor) ? (rawColor as BotColor) : DEFAULT_COLOR;
    return { shape, color, accessory: "none" };
  }

  if (seed === "bot-default") {
    return { shape: "circle", color: "gray", accessory: "none" };
  }

  const h = hashString(seed || "bot");
  const shape = botShapes[h % botShapes.length]?.id ?? DEFAULT_SHAPE;
  const color = botColors[(h >>> 3) % botColors.length]?.id ?? DEFAULT_COLOR;
  return { shape, color, accessory: "none" };
}

export function getDefaultNewBotAvatar(): { readonly shape: BotShape; readonly color: BotColor } {
  return { shape: DEFAULT_SHAPE, color: DEFAULT_COLOR };
}
