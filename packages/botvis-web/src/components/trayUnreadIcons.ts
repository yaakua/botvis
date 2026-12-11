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
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="${TRAY_ICON_PIXEL_SIZE}" height="${TRAY_ICON_PIXEL_SIZE}">`,
      `<rect x="32" y="32" width="960" height="960" rx="224" fill="#F5F1E9" stroke="#E2DACB" stroke-width="24"/>`,
      `<g transform="translate(8 12)">`,
      `<rect x="330.5" y="585" width="89" height="195" rx="44.5" fill="#F8A52A"/>`,
      `<rect x="465.5" y="579" width="89" height="253" rx="44.5" fill="#EF6548"/>`,
      `<rect x="600.5" y="552" width="89" height="195" rx="44.5" fill="#D03B1C"/>`,
      `<g transform="rotate(-8.2 505 380)">`,
      `<path d="M 220 426 C 220 264 345 155 505 155 C 665 155 790 264 790 426 C 790 492 668 540 505 540 C 342 540 220 492 220 426 Z" fill="#ED9821"/>`,
      `<path d="M 220 400 C 220 250 345 155 505 155 C 665 155 790 250 790 400 C 790 452 668 488 505 488 C 342 488 220 452 220 400 Z" fill="#CE3A1C"/>`,
      `<rect x="429" y="317" width="46" height="90" rx="23" fill="#171719"/>`,
      `<rect x="533" y="315" width="46" height="90" rx="23" fill="#171719"/>`,
      `</g></g></svg>`,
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
