import {
  countAllSessionBadges,
  countBotBadges,
  formatSidebarUnreadCount,
  getSidebarCategoryBadgeTotal,
  normalizeCategoryCounts,
  resolveSidebarCategoryBadgeTone,
  type SidebarViewBadgeTone,
  type SidebarViewCategoryBadgeCounts,
} from "@t3tools/client-runtime/state/workspace-badges";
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
  const count = getSidebarCategoryBadgeTotal(counts);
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
  readonly conversations: ReadonlyArray<Pick<Conversation, "id" | "botId">>;
  readonly localReadState: Readonly<Record<string, BotLocalReadOverride>>;
}): BotConversationSessionSyncMaps {
  const botById = new Map(input.bots.map((bot) => [bot.id, bot] as const));
  const botReadAtByConversationId = new Map<string, string>();
  const botUnreadByConversationId = new Set<string>();
  const disabledConversationIds = new Set<string>();
  const botIdByConversationId = new Map<string, string>();

  for (const conv of input.conversations) {
    if (!conv.botId) continue;
    botIdByConversationId.set(conv.id, conv.botId);
    const bot = botById.get(conv.botId);
    if (!bot) continue;
    if (bot.enabled === false) {
      disabledConversationIds.add(conv.id);
      continue;
    }
    const localOverride = input.localReadState[bot.id];
    if (localOverride?.mode === "unread") {
      if (bot.lastCompletedAt && localOverride.targetCompletedAt === bot.lastCompletedAt) {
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
    } else if (isBotCompletionUnread(bot, localOverride)) {
      // A Bot with an unread completion but no prior read watermark still needs its
      // never-visited completed conversations to surface as unread in the unified Sessions tab.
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
  readonly conversations: ReadonlyArray<Pick<Conversation, "id" | "botId">>;
  readonly localReadState: Readonly<Record<string, BotLocalReadOverride>>;
  readonly threadLastVisitedAtById?: Readonly<Record<string, string>> | undefined;
  readonly silentConversationIds?: ReadonlySet<string> | undefined;
  readonly nowMs: number;
}): SidebarViewCategoryBadgeCounts {
  const syncMaps = buildBotConversationSessionSyncMaps({
    bots: input.bots,
    conversations: input.conversations,
    localReadState: input.localReadState,
  });
  return countAllSessionBadges({
    environmentId: input.environmentId,
    projects: input.projects,
    threads: input.threads,
    threadLastVisitedAtById: input.threadLastVisitedAtById,
    botReadAtByConversationId: syncMaps.botReadAtByConversationId,
    botUnreadByConversationId: syncMaps.botUnreadByConversationId,
    silentConversationIds: input.silentConversationIds,
    disabledConversationIds: syncMaps.disabledConversationIds,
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
