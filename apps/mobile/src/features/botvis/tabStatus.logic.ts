import {
  resolveSessionCenterTabBadgeDisplay,
  type SessionCenterCounts,
} from "@t3tools/client-runtime/state/session-center";
import {
  formatSidebarUnreadCount,
  getSidebarCategoryBadgeTotal,
  isScheduleChildConversationId,
  normalizeCategoryCounts,
  resolveSidebarCategoryBadgeTone,
  type SidebarViewBadgeTone,
  type SidebarViewCategoryBadgeCounts,
} from "@t3tools/client-runtime/state/workspace-badges";

import { isBotCompletionUnread, type BotLocalReadOverride } from "./botsList.logic";
import type { BotRosterItem, Conversation } from "./types";

export type WorkspaceTabStatusTone = SidebarViewBadgeTone | "waiting";

export interface WorkspaceTabStatusBadgeCounts extends SidebarViewCategoryBadgeCounts {
  readonly waiting?: number | undefined;
}

export interface WorkspaceTabStatusBadge {
  readonly status: WorkspaceTabStatusTone | "idle";
  readonly count: number;
  readonly badgeText: string | null;
  readonly badgeColor: string | null;
  readonly counts: WorkspaceTabStatusBadgeCounts;
}

export const TAB_STATUS_BADGE_COLORS: Readonly<Record<WorkspaceTabStatusTone, string>> = {
  pending_approval: "#f59e0b",
  running: "#0ea5e9",
  unread: "#10b981",
  waiting: "#64748b",
};

export const EMPTY_WORKSPACE_TAB_STATUS_BADGE: WorkspaceTabStatusBadge = {
  status: "idle",
  count: 0,
  badgeText: null,
  badgeColor: null,
  counts: {
    pendingApproval: 0,
    running: 0,
    unread: 0,
    waiting: 0,
  },
};

export function resolveWorkspaceTabStatusBadge(
  input: SidebarViewCategoryBadgeCounts,
): WorkspaceTabStatusBadge {
  const counts = normalizeCategoryCounts(input);
  const tone = resolveSidebarCategoryBadgeTone(counts);
  const count = getSidebarCategoryBadgeTotal(counts);
  return {
    status: tone ?? "idle",
    count,
    badgeText: formatSidebarUnreadCount(count),
    badgeColor: tone ? TAB_STATUS_BADGE_COLORS[tone] : null,
    counts,
  };
}

/**
 * Derives a mobile bottom/sidebar tab badge directly from Session Center counts using the
 * exact same `resolveSessionCenterTabBadgeDisplay` rules as the "Recent" sub-tab badge,
 * guaranteeing that the "Sessions" tab badge count and tone stay strictly consistent with
 * the active/unread counts shown in Recent Sessions.
 */
export function resolveWorkspaceTabStatusBadgeFromSessionCenterCounts(
  counts: SessionCenterCounts,
): WorkspaceTabStatusBadge {
  const display = resolveSessionCenterTabBadgeDisplay(counts);
  if (!display) {
    return EMPTY_WORKSPACE_TAB_STATUS_BADGE;
  }
  const status: WorkspaceTabStatusTone =
    display.tone === "attention" ? "pending_approval" : display.tone;
  return {
    status,
    count: display.total,
    badgeText: display.text,
    badgeColor: TAB_STATUS_BADGE_COLORS[status],
    counts: {
      pendingApproval: display.counts.attentionCount,
      running: display.counts.runningCount,
      unread: display.counts.unreadCount,
      waiting: display.counts.waitingCount,
    },
  };
}

function pickLaterReadIso(
  a: string | null | undefined,
  b: string | null | undefined,
): string | null {
  const aMs = a ? Date.parse(a) : Number.NaN;
  const bMs = b ? Date.parse(b) : Number.NaN;
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) {
    return bMs > aMs ? (b ?? null) : (a ?? null);
  }
  if (Number.isFinite(bMs)) return b ?? null;
  if (Number.isFinite(aMs)) return a ?? null;
  return null;
}

export interface BotConversationSessionSyncMaps {
  readonly botReadAtByConversationId: ReadonlyMap<string, string>;
  readonly botUnreadByConversationId: ReadonlySet<string>;
  readonly disabledConversationIds: ReadonlySet<string>;
  readonly botIdByConversationId: ReadonlyMap<string, string>;
}

function conversationRecencyMs(
  conv: Pick<Conversation, "id"> & {
    readonly lastMessageAt?: string | null | undefined;
    readonly updatedAt?: string | null | undefined;
    readonly createdAt?: string | null | undefined;
  },
): number {
  for (const iso of [conv.lastMessageAt, conv.updatedAt, conv.createdAt]) {
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

export function buildBotConversationSessionSyncMaps(input: {
  readonly bots: ReadonlyArray<
    Pick<
      BotRosterItem,
      | "id"
      | "enabled"
      | "running"
      | "waiting"
      | "lastReadAt"
      | "lastCompletedAt"
      | "hasUnreadCompletion"
    >
  >;
  readonly conversations: ReadonlyArray<
    Pick<Conversation, "id" | "botId"> & {
      readonly archivedAt?: string | null | undefined;
      readonly silent?: boolean | undefined;
      readonly lastMessageAt?: string | null | undefined;
      readonly updatedAt?: string | null | undefined;
      readonly createdAt?: string | null | undefined;
    }
  >;
  readonly localReadState: Readonly<Record<string, BotLocalReadOverride>>;
  readonly silentConversationIds?: ReadonlySet<string> | undefined;
}): BotConversationSessionSyncMaps {
  const botById = new Map(input.bots.map((bot) => [bot.id, bot] as const));
  const botReadAtByConversationId = new Map<string, string>();
  const botUnreadByConversationId = new Set<string>();
  const disabledConversationIds = new Set<string>();
  const botIdByConversationId = new Map<string, string>();
  const latestConvIdByBotId = new Map<string, { readonly id: string; readonly ms: number }>();

  for (const conv of input.conversations) {
    if (!conv.botId) continue;
    botIdByConversationId.set(conv.id, conv.botId);
    if (conv.archivedAt) continue;
    if (
      isScheduleChildConversationId(conv.id) ||
      conv.silent === true ||
      input.silentConversationIds?.has(conv.id)
    )
      continue;
    const ms = conversationRecencyMs(conv);
    const prev = latestConvIdByBotId.get(conv.botId);
    if (!prev || ms > prev.ms) {
      latestConvIdByBotId.set(conv.botId, { id: conv.id, ms });
    }
  }

  for (const conv of input.conversations) {
    if (!conv.botId) continue;
    const bot = botById.get(conv.botId);
    if (!bot) continue;
    if (bot.enabled === false) {
      disabledConversationIds.add(conv.id);
      continue;
    }
    const localOverride = input.localReadState[bot.id];
    const isLatestBotConv = latestConvIdByBotId.get(bot.id)?.id === conv.id;
    if (localOverride?.mode === "unread") {
      if (
        isLatestBotConv &&
        bot.lastCompletedAt &&
        localOverride.targetCompletedAt === bot.lastCompletedAt
      ) {
        botUnreadByConversationId.add(conv.id);
      }
      continue;
    }
    const effectiveReadAt = pickLaterReadIso(
      bot.lastReadAt,
      localOverride?.mode === "read" ? localOverride.readAt : null,
    );
    if (effectiveReadAt) {
      botReadAtByConversationId.set(conv.id, effectiveReadAt);
    } else if (isLatestBotConv && isBotCompletionUnread(bot, localOverride)) {
      // Only mark the Bot's latest active conversation as unread when no prior read
      // watermark exists, so historical conversations do not inflate the unread count.
      botReadAtByConversationId.set(conv.id, "1970-01-01T00:00:00.000Z");
    }
  }

  return {
    botReadAtByConversationId,
    botUnreadByConversationId,
    disabledConversationIds,
    botIdByConversationId,
  };
}

export function formatTabBadgeAccessibilityLabel(
  baseLabel: string,
  badge: WorkspaceTabStatusBadge,
  t: (en: string, zh: string) => string,
): string {
  const { pendingApproval, running, unread, waiting = 0 } = badge.counts;
  const parts: string[] = [];
  if (pendingApproval > 0) {
    parts.push(
      t(`${pendingApproval} awaiting approval or input`, `${pendingApproval} 待审批或输入`),
    );
  }
  if (running > 0) {
    parts.push(t(`${running} running`, `${running} 处理中`));
  }
  if (unread > 0) {
    parts.push(t(`${unread} unread`, `${unread} 未读`));
  }
  if (waiting > 0) {
    parts.push(t(`${waiting} queued`, `${waiting} 排队中`));
  }
  return parts.length === 0 ? baseLabel : `${baseLabel}, ${parts.join(", ")}`;
}
