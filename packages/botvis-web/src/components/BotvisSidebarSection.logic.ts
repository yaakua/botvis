import type { BotCharacterState } from "~/components/bot-character-configurable/catalog";

import type { BotRosterItem } from "../api.ts";
import type { BotLocalReadOverride } from "../context/BotvisContext.tsx";

export type BotSidebarStatusKind = "running" | "waiting" | "attention" | "unread" | "idle";

export interface BotSidebarStatusSummary {
  readonly kind: BotSidebarStatusKind;
  readonly count: number;
  readonly compactLabel: string | null;
  readonly fullLabel: string | null;
}

export type BotvisTextTranslator = (en: string, zh: string) => string;

export function resolveMarkReadTimestamp(lastCompletedAt?: string | null): string {
  const nowIso = new Date().toISOString();
  if (!lastCompletedAt) return nowIso;
  const completedMs = Date.parse(lastCompletedAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isNaN(completedMs) && completedMs > nowMs) {
    return lastCompletedAt;
  }
  return nowIso;
}

export function isBotCompletionUnread(
  bot: Pick<
    BotRosterItem,
    "running" | "waiting" | "lastCompletedAt" | "lastReadAt" | "hasUnreadCompletion"
  >,
  localOverride?: BotLocalReadOverride | null,
): boolean {
  if (bot.running > 0 || bot.waiting > 0 || !bot.lastCompletedAt) {
    return false;
  }
  const completedMs = Date.parse(bot.lastCompletedAt);
  if (Number.isNaN(completedMs)) {
    return false;
  }
  if (localOverride) {
    if (localOverride.mode === "unread") {
      return localOverride.targetCompletedAt === bot.lastCompletedAt;
    }
    const overrideMs = Date.parse(localOverride.readAt);
    const serverReadMs = bot.lastReadAt ? Date.parse(bot.lastReadAt) : Number.NaN;
    const effectiveMs = Math.max(
      Number.isNaN(overrideMs) ? -Infinity : overrideMs,
      Number.isNaN(serverReadMs) ? -Infinity : serverReadMs,
    );
    if (effectiveMs === -Infinity) return true;
    return completedMs > effectiveMs;
  }
  if (typeof bot.hasUnreadCompletion === "boolean") {
    return bot.hasUnreadCompletion;
  }
  if (!bot.lastReadAt) {
    return true;
  }
  const readMs = Date.parse(bot.lastReadAt);
  return Number.isNaN(readMs) ? true : completedMs > readMs;
}

export function resolveBotCharacterState(
  bot: Pick<BotRosterItem, "running" | "waiting" | "approvals" | "needsAction">,
): BotCharacterState {
  if (bot.running > 0) return "working";
  if (bot.waiting > 0) return "waiting";
  if (bot.approvals + bot.needsAction > 0) return "attention";
  return "idle";
}

export function resolveBotSidebarStatus(
  bot: Pick<
    BotRosterItem,
    "running" | "waiting" | "approvals" | "needsAction" | "hasUnreadCompletion"
  >,
  t: BotvisTextTranslator,
  options?: { readonly isUnread?: boolean },
): BotSidebarStatusSummary {
  if (bot.running > 0) {
    const compactLabel =
      bot.running > 1
        ? t(`${bot.running} running`, `${bot.running} 处理中`)
        : t("Running", "处理中");
    const fullLabel =
      bot.waiting > 0
        ? t(
            `${bot.running} running · ${bot.waiting} waiting`,
            `${bot.running} 处理中 · ${bot.waiting} 等待中`,
          )
        : bot.running > 1
          ? t(`${bot.running} sessions running`, `${bot.running} 个会话处理中`)
          : t("Session running", "会话处理中");
    return {
      kind: "running",
      count: bot.running,
      compactLabel,
      fullLabel,
    };
  }

  if (bot.waiting > 0) {
    const compactLabel =
      bot.waiting > 1
        ? t(`${bot.waiting} waiting`, `${bot.waiting} 等待中`)
        : t("Waiting", "等待中");
    const fullLabel =
      bot.waiting > 1
        ? t(`${bot.waiting} sessions waiting`, `${bot.waiting} 个会话等待中`)
        : t("Session waiting", "会话等待中");
    return {
      kind: "waiting",
      count: bot.waiting,
      compactLabel,
      fullLabel,
    };
  }

  const attention = bot.approvals + bot.needsAction;
  if (attention > 0) {
    return {
      kind: "attention",
      count: attention,
      compactLabel: t(`${attention} action`, `${attention} 待处理`),
      fullLabel: t(`${attention} needs attention`, `${attention} 项待确认`),
    };
  }

  const isUnread = options?.isUnread ?? bot.hasUnreadCompletion === true;
  if (isUnread) {
    return {
      kind: "unread",
      count: 1,
      compactLabel: t("Unread", "未读"),
      fullLabel: t("New completed reply", "有新的已完成结果"),
    };
  }

  return {
    kind: "idle",
    count: 0,
    compactLabel: null,
    fullLabel: null,
  };
}

export function formatSidebarPreviewText(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*•]\s+|\d+\.\s+)/gm, "")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

export function resolveBotSidebarPreview(
  bot: Pick<BotRosterItem, "lastMessagePreview" | "description" | "customRoleLabel">,
  fallbackReadyText: string,
): string {
  return (
    formatSidebarPreviewText(bot.lastMessagePreview) ??
    formatSidebarPreviewText(bot.description) ??
    formatSidebarPreviewText(bot.customRoleLabel) ??
    fallbackReadyText
  );
}

export function sortBotsByRecentActivity(
  bots: ReadonlyArray<BotRosterItem>,
  isUnreadFn?: (bot: BotRosterItem) => boolean,
): BotRosterItem[] {
  const rankOf = (bot: BotRosterItem) => {
    if (bot.running > 0) return 3;
    if (bot.waiting > 0) return 2;
    const unread = isUnreadFn ? isUnreadFn(bot) : isBotCompletionUnread(bot);
    return unread ? 1 : 0;
  };
  return [...bots].sort((a, b) => {
    const aActiveRank = rankOf(a);
    const bActiveRank = rankOf(b);
    if (aActiveRank !== bActiveRank) return bActiveRank - aActiveRank;
    const aTime = a.lastMessageAt ?? a.updatedAt ?? a.createdAt ?? "";
    const bTime = b.lastMessageAt ?? b.updatedAt ?? b.createdAt ?? "";
    if (aTime !== bTime) return bTime.localeCompare(aTime);
    return a.name.localeCompare(b.name);
  });
}
