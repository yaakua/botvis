import type { BotCharacterState } from "~/components/bot-character-configurable/catalog";

import type { BotRosterItem } from "../api.ts";

export type BotSidebarStatusKind = "running" | "waiting" | "attention" | "idle";

export interface BotSidebarStatusSummary {
  readonly kind: BotSidebarStatusKind;
  readonly count: number;
  readonly compactLabel: string | null;
  readonly fullLabel: string | null;
}

export type BotvisTextTranslator = (en: string, zh: string) => string;

export function resolveBotCharacterState(
  bot: Pick<BotRosterItem, "running" | "waiting" | "approvals" | "needsAction">,
): BotCharacterState {
  if (bot.running > 0) return "working";
  if (bot.waiting > 0) return "waiting";
  if (bot.approvals + bot.needsAction > 0) return "attention";
  return "idle";
}

export function resolveBotSidebarStatus(
  bot: Pick<BotRosterItem, "running" | "waiting" | "approvals" | "needsAction">,
  t: BotvisTextTranslator,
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

export function sortBotsByRecentActivity(bots: ReadonlyArray<BotRosterItem>): BotRosterItem[] {
  return [...bots].sort((a, b) => {
    const aActiveRank = a.running > 0 ? 2 : a.waiting > 0 ? 1 : 0;
    const bActiveRank = b.running > 0 ? 2 : b.waiting > 0 ? 1 : 0;
    if (aActiveRank !== bActiveRank) return bActiveRank - aActiveRank;
    const aTime = a.lastMessageAt ?? a.updatedAt ?? a.createdAt ?? "";
    const bTime = b.lastMessageAt ?? b.updatedAt ?? b.createdAt ?? "";
    if (aTime !== bTime) return bTime.localeCompare(aTime);
    return a.name.localeCompare(b.name);
  });
}
