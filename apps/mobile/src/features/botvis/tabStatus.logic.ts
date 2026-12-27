import {
  countAllSessionBadges,
  countBotBadges,
  formatSidebarUnreadCount,
  isScheduleChildConversationId,
  normalizeCategoryCounts,
  resolveSidebarCategoryBadgeTone,
  type SidebarViewBadgeTone,
  type SidebarViewCategoryBadgeCounts,
} from "@t3tools/client-runtime/state/workspace-badges";
import {
  sessionTimeRangeDays,
  type SessionTimeRange,
} from "@t3tools/client-runtime/state/session-query";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";

import {
  isBotCompletionUnread,
  mergeBotsWithLiveThreads,
  type BotLocalReadOverride,
  type MergeBotsWithLiveThreadsInput,
} from "./botsList.logic";
import type { BotRosterItem, Conversation } from "./types";

export interface WorkspaceTabStatusBadge {
  readonly status: SidebarViewBadgeTone | "idle";
  readonly count: number;
  readonly badgeText: string | null;
  readonly badgeColor: string | null;
  readonly counts: SidebarViewCategoryBadgeCounts;
}

export const TAB_STATUS_BADGE_COLORS: Readonly<Record<SidebarViewBadgeTone, string>> = {
  pending_approval: "#f59e0b",
  running: "#0ea5e9",
  unread: "#10b981",
};

export function resolveWorkspaceTabStatusBadge(
  input: SidebarViewCategoryBadgeCounts,
): WorkspaceTabStatusBadge {
  const counts = normalizeCategoryCounts(input);
  const tone = resolveSidebarCategoryBadgeTone(counts);
  // Mobile bottom tabs render a single tone-colored badge number (amber=pending, blue=running,
  // green=unread). Showing the count of the displayed tone keeps the badge aligned with the
  // same-colored status counter inside the tab (e.g. blue "3" matches "Running 3" rather than
  // summing running + unread into a misleading blue "7").
  const count =
    tone === "pending_approval"
      ? counts.pendingApproval
      : tone === "running"
        ? counts.running
        : tone === "unread"
          ? counts.unread
          : 0;
  return {
    status: tone ?? "idle",
    count,
    badgeText: formatSidebarUnreadCount(count),
    badgeColor: tone ? TAB_STATUS_BADGE_COLORS[tone] : null,
    counts,
  };
}

export function computeBotsTabStatusCounts(
  input: MergeBotsWithLiveThreadsInput & {
    readonly localReadState: Readonly<Record<string, BotLocalReadOverride>>;
  },
): SidebarViewCategoryBadgeCounts {
  return countBotBadges(mergeBotsWithLiveThreads(input), (bot) =>
    isBotCompletionUnread(bot, input.localReadState[bot.id]),
  );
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

const DAY_MS = 24 * 60 * 60 * 1000;

export function computeUnifiedSessionsTabStatusCounts(input: {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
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
  readonly threadLastVisitedAtById?: Readonly<Record<string, string>> | undefined;
  readonly silentConversationIds?: ReadonlySet<string> | undefined;
  readonly scheduledTaskThreadKeys?: ReadonlySet<string> | undefined;
  readonly timeRange?: SessionTimeRange | undefined;
  readonly nowMs: number;
}): SidebarViewCategoryBadgeCounts {
  const syncMaps = buildBotConversationSessionSyncMaps({
    bots: input.bots,
    conversations: input.conversations,
    localReadState: input.localReadState,
    silentConversationIds: input.silentConversationIds,
  });
  const days = input.timeRange ? sessionTimeRangeDays(input.timeRange) : null;
  const cutoffMs =
    days !== null && Number.isFinite(input.nowMs) ? input.nowMs - days * DAY_MS : null;
  return countAllSessionBadges({
    environmentId: input.environmentId,
    projects: input.projects,
    threads: input.threads,
    threadLastVisitedAtById: input.threadLastVisitedAtById,
    botReadAtByConversationId: syncMaps.botReadAtByConversationId,
    botUnreadByConversationId: syncMaps.botUnreadByConversationId,
    silentConversationIds: input.silentConversationIds,
    disabledConversationIds: syncMaps.disabledConversationIds,
    scheduledTaskThreadKeys: input.scheduledTaskThreadKeys,
    cutoffMs,
    nowMs: input.nowMs,
  });
}

export function formatTabBadgeAccessibilityLabel(
  baseLabel: string,
  badge: WorkspaceTabStatusBadge,
  t: (en: string, zh: string) => string,
): string {
  const { pendingApproval, running, unread } = badge.counts;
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
  return parts.length === 0 ? baseLabel : `${baseLabel}, ${parts.join(", ")}`;
}
