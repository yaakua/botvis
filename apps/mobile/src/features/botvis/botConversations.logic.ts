import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";

import type { StatusTone } from "../../components/StatusPill";
import type { AppSymbolName } from "../../components/ui/AppSymbol";
import type { ThreadRowTitlePresentation } from "../threads/thread-row-emphasis";
import { botConversationsByActivity } from "./botsList.logic";
import {
  classifyProjectSession,
  resolveProjectSessionStatusTone,
  resolveProjectSessionTitlePresentation,
  type ProjectSessionCategory,
} from "./projectSessions.logic";
import type { BotProfile, BotRosterItem, Conversation } from "./types";

export interface BotConversationListItem {
  readonly conversation: Conversation;
  readonly cachedThread: EnvironmentThreadShell | null;
  readonly activityAt: string;
  readonly category: ProjectSessionCategory;
}

export interface BotConversationsSummary {
  readonly sortedItems: ReadonlyArray<BotConversationListItem>;
  readonly activeCount: number;
  readonly abnormalCount: number;
  readonly unreadCount: number;
  readonly priorityCount: number;
}

export interface BotConversationMetaTag {
  readonly icon: AppSymbolName;
  readonly label: string;
}

function categoryRank(category: ProjectSessionCategory): number {
  switch (category) {
    case "running":
      return 0;
    case "abnormal":
      return 1;
    case "unread":
      return 2;
    case "idle":
      return 3;
  }
}

function parseMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function isScheduleChildConversationId(conversationId: string): boolean {
  return (
    conversationId.startsWith("conv_sched_") ||
    conversationId.startsWith("schedrun:") ||
    conversationId.startsWith("sched-")
  );
}

export function classifyBotConversation(
  thread: EnvironmentThreadShell | null,
  options?: { readonly now?: string },
): ProjectSessionCategory {
  if (!thread) {
    return "idle";
  }
  return classifyProjectSession(thread, options);
}

export function isBotConversationPriority(
  thread: EnvironmentThreadShell | null,
  options?: { readonly now?: string },
): boolean {
  return classifyBotConversation(thread, options) !== "idle";
}

export function resolveBotConversationStatusTone(
  thread: EnvironmentThreadShell | null,
  t: (en: string, zh: string) => string,
  options?: { readonly now?: string },
): StatusTone {
  if (thread) {
    return resolveProjectSessionStatusTone(thread, t, options);
  }
  return {
    label: t("Idle", "空闲"),
    pillClassName: "bg-subtle",
    textClassName: "text-foreground-muted",
    dotClassName: "bg-foreground-tertiary",
  };
}

export function resolveBotConversationTitlePresentation(
  thread: EnvironmentThreadShell | null,
  options?: { readonly now?: string; readonly selected?: boolean },
): ThreadRowTitlePresentation {
  if (thread) {
    return resolveProjectSessionTitlePresentation(thread, options);
  }
  if (options?.selected) {
    return {
      bold: true,
      colorClassName: "text-primary-text",
    };
  }
  return {
    bold: false,
    colorClassName: "text-foreground-muted",
  };
}

export function buildBotConversationsSummary(input: {
  readonly environmentId: EnvironmentId;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly silentConversationIds?: ReadonlySet<string> | undefined;
  readonly currentConversationId?: string | null | undefined;
  readonly now?: string;
}): BotConversationsSummary {
  const byActivity = botConversationsByActivity({
    environmentId: input.environmentId,
    conversations: input.conversations,
    threads: input.threads,
  });

  const options = input.now ? { now: input.now } : undefined;
  let activeCount = 0;
  let abnormalCount = 0;
  let unreadCount = 0;

  const items: BotConversationListItem[] = [];
  for (const entry of byActivity) {
    const category = classifyBotConversation(entry.cachedThread, options);
    const isSilent =
      entry.conversation.silent === true ||
      input.silentConversationIds?.has(entry.conversation.id) === true;
    const isCurrent =
      input.currentConversationId != null && entry.conversation.id === input.currentConversationId;
    if (isSilent && category !== "abnormal" && !isCurrent) {
      continue;
    }
    const effectiveCategory: ProjectSessionCategory =
      isSilent && category !== "abnormal" ? "idle" : category;
    if (effectiveCategory === "running") {
      activeCount += 1;
    } else if (effectiveCategory === "abnormal") {
      abnormalCount += 1;
    } else if (effectiveCategory === "unread") {
      unreadCount += 1;
    }
    items.push({
      conversation: entry.conversation,
      cachedThread: entry.cachedThread,
      activityAt: entry.activityAt,
      category: effectiveCategory,
    });
  }

  items.sort((left, right) => {
    const rankDiff = categoryRank(left.category) - categoryRank(right.category);
    if (rankDiff !== 0) {
      return rankDiff;
    }
    const timeDiff = parseMs(right.activityAt) - parseMs(left.activityAt);
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return left.conversation.id.localeCompare(right.conversation.id);
  });

  return {
    sortedItems: items,
    activeCount,
    abnormalCount,
    unreadCount,
    priorityCount: activeCount + abnormalCount + unreadCount,
  };
}

export function resolveBotConversationMetaTag(
  conversation: Pick<Conversation, "id" | "scope">,
  t: (en: string, zh: string) => string,
): BotConversationMetaTag | null {
  if (isScheduleChildConversationId(conversation.id)) {
    return {
      icon: "clock",
      label: t("Scheduled", "定时"),
    };
  }
  if (conversation.scope === "portfolio") {
    return {
      icon: "square.grid.2x2",
      label: t("Multi-project", "多项目"),
    };
  }
  if (conversation.scope === "project") {
    return {
      icon: "folder",
      label: t("Project", "项目"),
    };
  }
  return null;
}

export function resolveBotConversationPreview(
  conversation: Pick<Conversation, "title">,
  thread: EnvironmentThreadShell | null,
): string {
  const latestMessage = thread?.source.latestVisibleMessage?.text?.trim() ?? "";
  if (latestMessage.length > 0) {
    return latestMessage;
  }
  const threadTitle = thread?.title?.trim() ?? "";
  if (threadTitle.length > 0 && threadTitle !== conversation.title.trim()) {
    return threadTitle;
  }
  return "";
}

/**
 * Merges two conversation lists deduplicated by ID, letting `primary` win on matching IDs,
 * and sorts the result newest-first by `updatedAt || createdAt`.
 */
export function mergeBotvisConversations(
  primary: ReadonlyArray<Conversation>,
  secondary: ReadonlyArray<Conversation>,
): Conversation[] {
  const byId = new Map<string, Conversation>();
  for (const conv of secondary) {
    byId.set(conv.id, conv);
  }
  for (const conv of primary) {
    byId.set(conv.id, conv);
  }
  return [...byId.values()].sort((a, b) => {
    const aMs = parseMs(a.updatedAt || a.createdAt);
    const bMs = parseMs(b.updatedAt || b.createdAt);
    if (aMs !== bMs) {
      return bMs - aMs;
    }
    return a.id.localeCompare(b.id);
  });
}

function toFallbackBotRosterItem(profile: BotProfile): BotRosterItem {
  return {
    ...profile,
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 0,
    lastRunStatus: null,
  };
}

/**
 * Resolves the owning Bot for a Bot thread without ever falling back to `bots[0]`.
 * Prefers the matched conversation's `botId` in the live roster, then the authoritative
 * server thread-context `bot`, returning `null` while unresolved.
 */
export function resolveActiveBotForThread(input: {
  readonly isBotThread: boolean;
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly activeBotConversation: Pick<Conversation, "botId"> | null;
  readonly contextBot?: BotProfile | null | undefined;
}): BotRosterItem | null {
  if (!input.isBotThread) {
    return null;
  }
  const convBotId = input.activeBotConversation?.botId ?? null;
  if (convBotId) {
    const fromRoster = input.bots.find((item) => item.id === convBotId);
    if (fromRoster) {
      return fromRoster;
    }
  }
  const contextBot = input.contextBot ?? null;
  if (contextBot) {
    return (
      input.bots.find((item) => item.id === contextBot.id) ?? toFallbackBotRosterItem(contextBot)
    );
  }
  return null;
}
