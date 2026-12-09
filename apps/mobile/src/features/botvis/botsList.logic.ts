import type { BotMobileCharacterState } from "./BotvisMobileBotAvatar";
import type { BotRosterItem } from "./types";

export type BotLocalReadOverride =
  | { readonly mode: "read"; readonly readAt: string }
  | { readonly mode: "unread"; readonly targetCompletedAt: string };

export type BotRowStatusKind = "running" | "waiting" | "attention" | "unread" | "idle";

export interface BotRowStatusCounts {
  readonly running?: number | undefined;
  readonly waiting?: number | undefined;
  readonly approvals?: number | undefined;
  readonly needsAction?: number | undefined;
}

export interface BotRowStatus {
  readonly kind: BotRowStatusKind;
  readonly count: number;
  readonly characterState: BotMobileCharacterState;
}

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

/**
 * Mirrors PC's `isBotCompletionUnread` in `packages/botvis-web/src/components/BotvisSidebarSection.logic.ts`.
 * Uses `hasUnreadCompletion` / `lastReadAt` vs `lastCompletedAt` (never `bot.unread` inbox task count).
 */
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
      if (localOverride.targetCompletedAt === bot.lastCompletedAt) {
        return true;
      }
    } else {
      const overrideMs = Date.parse(localOverride.readAt);
      const serverReadMs = bot.lastReadAt ? Date.parse(bot.lastReadAt) : Number.NaN;
      const effectiveMs = Math.max(
        Number.isNaN(overrideMs) ? -Infinity : overrideMs,
        Number.isNaN(serverReadMs) ? -Infinity : serverReadMs,
      );
      if (effectiveMs === -Infinity) return true;
      return completedMs > effectiveMs;
    }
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

/**
 * Resolves the highest-priority status for a bot row matching PC's precedence:
 * `running` > `waiting` > `attention` > `unread` > `idle`.
 */
export function resolveBotRowStatus(
  bot: Pick<
    BotRosterItem,
    | "running"
    | "waiting"
    | "approvals"
    | "needsAction"
    | "lastCompletedAt"
    | "lastReadAt"
    | "hasUnreadCompletion"
  >,
  counts?: BotRowStatusCounts | null,
  isUnread?: boolean,
): BotRowStatus {
  const running = Math.max(bot.running, counts?.running ?? 0);
  if (running > 0) {
    return {
      kind: "running",
      count: running,
      characterState: "working",
    };
  }

  const waiting = Math.max(bot.waiting, counts?.waiting ?? 0);
  if (waiting > 0) {
    return {
      kind: "waiting",
      count: waiting,
      characterState: "waiting",
    };
  }

  const approvals = Math.max(bot.approvals, counts?.approvals ?? 0);
  const needsAction = Math.max(bot.needsAction, counts?.needsAction ?? 0);
  const attention = approvals + needsAction;
  if (attention > 0) {
    return {
      kind: "attention",
      count: attention,
      characterState: "attention",
    };
  }

  const unread = isUnread ?? isBotCompletionUnread(bot);
  if (unread) {
    return {
      kind: "unread",
      count: 1,
      characterState: "idle",
    };
  }

  return {
    kind: "idle",
    count: 0,
    characterState: "idle",
  };
}
