import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { ProjectIconColor } from "@t3tools/contracts";

import { deriveProjectIdentity } from "~/projectIdentity";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectFaviconUrlAtom } from "~/state/assets";

import type { BotRosterItem } from "../api.ts";
import {
  botColors,
  botShapes,
  isBotvisBrandAvatar,
  isCustomBotAvatar,
  resolveBotAppearance,
} from "../botAvatar.ts";
import { hashAvatarKey } from "../customBotAvatar.ts";

const TRAY_ICON_PIXEL_SIZE = 32;
const iconDataUrlCache = new Map<string, string>();

const PROJECT_COLOR_HEX: Record<ProjectIconColor, string> = {
  gray: "#6b7280",
  red: "#dc2626",
  orange: "#ea580c",
  amber: "#d97706",
  yellow: "#ca8a04",
  lime: "#65a30d",
  green: "#16a34a",
  emerald: "#059669",
  teal: "#0d9488",
  cyan: "#0891b2",
  sky: "#0284c7",
  blue: "#2563eb",
  indigo: "#4f46e5",
  violet: "#7c3aed",
  purple: "#9333ea",
  fuchsia: "#c026d3",
  pink: "#db2777",
  rose: "#e11d48",
};

function createIconCanvas(): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = TRAY_ICON_PIXEL_SIZE;
  canvas.height = TRAY_ICON_PIXEL_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  return { canvas, ctx };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  if (typeof Image === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function rasterizeSvgToPngDataUrl(svg: string): Promise<string | null> {
  const surface = createIconCanvas();
  if (!surface) return null;
  const encoded = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const img = await loadImage(encoded);
  if (!img) return null;
  surface.ctx.clearRect(0, 0, TRAY_ICON_PIXEL_SIZE, TRAY_ICON_PIXEL_SIZE);
  surface.ctx.drawImage(img, 0, 0, TRAY_ICON_PIXEL_SIZE, TRAY_ICON_PIXEL_SIZE);
  try {
    return surface.canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

function buildBotAvatarSvg(bot: Pick<BotRosterItem, "id" | "avatar">): string {
  if (isBotvisBrandAvatar(bot.avatar, bot.id)) {
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="16 26 96 96" width="${TRAY_ICON_PIXEL_SIZE}" height="${TRAY_ICON_PIXEL_SIZE}">`,
      `<defs>`,
      `<linearGradient id="b" x1="64" y1="34" x2="64" y2="114" gradientUnits="userSpaceOnUse">`,
      `<stop offset="0%" stop-color="#2A2A2E"/>`,
      `<stop offset="100%" stop-color="#161618"/>`,
      `</linearGradient>`,
      `<linearGradient id="v" x1="64" y1="60" x2="64" y2="88" gradientUnits="userSpaceOnUse">`,
      `<stop offset="0%" stop-color="#F7F6F1"/>`,
      `<stop offset="100%" stop-color="#ECEAE2"/>`,
      `</linearGradient>`,
      `<linearGradient id="s" x1="74.3" y1="64.4" x2="74.3" y2="83.6" gradientUnits="userSpaceOnUse">`,
      `<stop offset="0%" stop-color="#FF5A36"/>`,
      `<stop offset="100%" stop-color="#F3451B"/>`,
      `</linearGradient>`,
      `</defs>`,
      `<rect x="24" y="34" width="80" height="80" rx="20" fill="url(#b)" stroke="#3A3A40" stroke-width="2.4"/>`,
      `<rect x="36" y="60" width="56" height="28" rx="14" fill="url(#v)" stroke="#E4E2DA" stroke-width="1.2"/>`,
      `<circle cx="53.6" cy="74" r="5.8" fill="#171719"/>`,
      `<rect x="69.4" y="64.4" width="9.8" height="19.2" rx="4.9" fill="url(#s)"/>`,
      `</svg>`,
    ].join("");
  }

  const appearance = resolveBotAppearance(bot.avatar, bot.id);
  const shape = botShapes.find((entry) => entry.id === appearance.shape) ?? botShapes[4];
  const color = botColors.find((entry) => entry.id === appearance.color) ?? botColors[4];
  const viewTop = shape.centerY - 56;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 ${viewTop} 112 112" width="${TRAY_ICON_PIXEL_SIZE}" height="${TRAY_ICON_PIXEL_SIZE}">`,
    `<defs>`,
    `<linearGradient id="g" x1="0" y1="0" x2=".85" y2="1">`,
    `<stop stop-color="${color.fill}"/>`,
    `<stop offset="1" stop-color="${color.shade}"/>`,
    `</linearGradient>`,
    `</defs>`,
    `<path d="${shape.path}" fill="url(#g)"/>`,
    `<circle cx="52" cy="83" r="5.2" fill="#18181b"/>`,
    `<circle cx="76" cy="83" r="5.2" fill="#18181b"/>`,
    `<circle cx="50.4" cy="81.2" r="1.7" fill="#ffffff"/>`,
    `<circle cx="74.4" cy="81.2" r="1.7" fill="#ffffff"/>`,
    `</svg>`,
  ].join("");
}

function drawProjectMonogramDataUrl(text: string, color: ProjectIconColor): string | null {
  const surface = createIconCanvas();
  if (!surface) return null;
  const { canvas, ctx } = surface;
  const hex = PROJECT_COLOR_HEX[color] ?? PROJECT_COLOR_HEX.blue;

  ctx.clearRect(0, 0, TRAY_ICON_PIXEL_SIZE, TRAY_ICON_PIXEL_SIZE);
  drawRoundedRectPath(ctx, 2, 2, TRAY_ICON_PIXEL_SIZE - 4, TRAY_ICON_PIXEL_SIZE - 4, 7);
  ctx.fillStyle = hex;
  ctx.fill();

  ctx.fillStyle = "#ffffff";
  const label = Array.from(text.trim()).slice(0, 2).join("").toUpperCase() || "PR";
  const fontSize = label.length === 1 ? 16 : 13;
  ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Mono", Menlo, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, TRAY_ICON_PIXEL_SIZE / 2, TRAY_ICON_PIXEL_SIZE / 2 + 0.5);

  try {
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

function drawProjectEmojiDataUrl(emoji: string): string | null {
  const surface = createIconCanvas();
  if (!surface) return null;
  const { canvas, ctx } = surface;

  ctx.clearRect(0, 0, TRAY_ICON_PIXEL_SIZE, TRAY_ICON_PIXEL_SIZE);
  ctx.font = `24px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(emoji, TRAY_ICON_PIXEL_SIZE / 2, TRAY_ICON_PIXEL_SIZE / 2 + 1);

  try {
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

async function rasterizeImageUrlToRoundedPng(src: string): Promise<string | null> {
  const surface = createIconCanvas();
  if (!surface) return null;
  const img = await loadImage(src);
  if (!img) return null;
  const { canvas, ctx } = surface;

  ctx.clearRect(0, 0, TRAY_ICON_PIXEL_SIZE, TRAY_ICON_PIXEL_SIZE);
  ctx.save();
  drawRoundedRectPath(ctx, 2, 2, TRAY_ICON_PIXEL_SIZE - 4, TRAY_ICON_PIXEL_SIZE - 4, 6);
  ctx.clip();
  ctx.drawImage(img, 2, 2, TRAY_ICON_PIXEL_SIZE - 4, TRAY_ICON_PIXEL_SIZE - 4);
  ctx.restore();

  try {
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

export async function resolveBotTrayIconDataUrl(
  bot: Pick<BotRosterItem, "id" | "avatar">,
): Promise<string | undefined> {
  const cacheKey = `bot:${bot.id}:${hashAvatarKey(bot.avatar)}`;
  const cached = iconDataUrlCache.get(cacheKey);
  if (cached) return cached;

  const dataUrl = isCustomBotAvatar(bot.avatar)
    ? await rasterizeImageUrlToRoundedPng(bot.avatar)
    : await rasterizeSvgToPngDataUrl(buildBotAvatarSvg(bot));
  if (dataUrl) {
    iconDataUrlCache.set(cacheKey, dataUrl);
    return dataUrl;
  }
  return undefined;
}

export async function resolveProjectTrayIconDataUrl(
  project: EnvironmentProject | undefined,
  fallbackTitle: string,
): Promise<string | undefined> {
  if (!project) {
    const identity = deriveProjectIdentity(fallbackTitle || "Project");
    const key = `proj-fallback:${identity.monogram}:${identity.color}`;
    const cached = iconDataUrlCache.get(key);
    if (cached) return cached;
    const dataUrl = drawProjectMonogramDataUrl(identity.monogram, identity.color);
    if (dataUrl) iconDataUrlCache.set(key, dataUrl);
    return dataUrl ?? undefined;
  }

  if (project.projectIcon?.kind === "emoji") {
    const key = `proj-emoji:${project.projectIcon.emoji}`;
    const cached = iconDataUrlCache.get(key);
    if (cached) return cached;
    const dataUrl = drawProjectEmojiDataUrl(project.projectIcon.emoji);
    if (dataUrl) iconDataUrlCache.set(key, dataUrl);
    return dataUrl ?? undefined;
  }

  if (project.projectIcon?.kind === "monogram") {
    const key = `proj-mono:${project.projectIcon.text}:${project.projectIcon.color}`;
    const cached = iconDataUrlCache.get(key);
    if (cached) return cached;
    const dataUrl = drawProjectMonogramDataUrl(project.projectIcon.text, project.projectIcon.color);
    if (dataUrl) iconDataUrlCache.set(key, dataUrl);
    return dataUrl ?? undefined;
  }

  const faviconUrl = appAtomRegistry.get(
    projectFaviconUrlAtom({
      environmentId: project.environmentId,
      cwd: project.workspaceRoot,
      faviconPath: project.faviconPath,
    }),
  );

  if (
    faviconUrl &&
    !faviconUrl.includes("fallback=1") &&
    !faviconUrl.startsWith("data:image/svg+xml")
  ) {
    const key = `proj-img:${faviconUrl}`;
    const cached = iconDataUrlCache.get(key);
    if (cached) return cached;
    const dataUrl = await rasterizeImageUrlToRoundedPng(faviconUrl);
    if (dataUrl) {
      iconDataUrlCache.set(key, dataUrl);
      return dataUrl;
    }
  }

  const identity = deriveProjectIdentity(project.title);
  const key = `proj-derived:${project.environmentId}:${project.id}:${identity.monogram}:${identity.color}`;
  const cached = iconDataUrlCache.get(key);
  if (cached) return cached;
  const dataUrl = drawProjectMonogramDataUrl(identity.monogram, identity.color);
  if (dataUrl) iconDataUrlCache.set(key, dataUrl);
  return dataUrl ?? undefined;
}
