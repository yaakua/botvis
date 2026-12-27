import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import {
  buildProjectLookup,
  extractBotvisConversationId,
  isBotvisInternalThread,
  isListedThread,
  isThreadClaimed,
  isThreadPendingApprovalOrInput,
  resolveProjectThreadBadge,
} from "./workspaceBadges.ts";

export type QuickSwitchSessionTone = "pending_approval" | "unread" | "running" | "read";

export type QuickSwitchSourceKind = "bot" | "project";

export interface QuickSwitchSessionEntry {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly thread: EnvironmentThreadShell;
  readonly conversationId: string | null;
  readonly sourceKind: QuickSwitchSourceKind;
  readonly tone: QuickSwitchSessionTone;
  readonly activityAtMs: number;
}

export interface QuickSwitchQueueModel {
  readonly allItems: ReadonlyArray<QuickSwitchSessionEntry>;
  readonly attentionItems: ReadonlyArray<QuickSwitchSessionEntry>;
  readonly pendingApprovalItems: ReadonlyArray<QuickSwitchSessionEntry>;
  readonly unreadItems: ReadonlyArray<QuickSwitchSessionEntry>;
  readonly runningItems: ReadonlyArray<QuickSwitchSessionEntry>;
  readonly recentReadItems: ReadonlyArray<QuickSwitchSessionEntry>;
  readonly nextAttention: QuickSwitchSessionEntry | null;
  readonly remainingAttentionCount: number;
  readonly activeOtherCount: number;
}

export interface BuildSessionQuickSwitchQueueInput {
  readonly environmentId?: string | null | undefined;
  readonly currentThreadKey?: string | null | undefined;
  readonly projects: readonly EnvironmentProject[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly claimedThreadKeys?: ReadonlySet<string> | undefined;
  readonly threadLastVisitedAtById?: Readonly<Record<string, string>> | undefined;
  readonly botReadAtByConversationId?: ReadonlyMap<string, string> | undefined;
  readonly botUnreadByConversationId?: ReadonlySet<string> | undefined;
  readonly silentConversationIds?: ReadonlySet<string> | undefined;
  readonly disabledConversationIds?: ReadonlySet<string> | undefined;
  readonly skippedThreadKeys?: ReadonlySet<string> | undefined;
  readonly recentReadLimit?: number | undefined;
  readonly nowMs: number;
}

const DEFAULT_QUICK_SWITCH_RECENT_READ_LIMIT = 10;

function pickLaterIso(
  a: string | null | undefined,
  b: string | null | undefined,
): string | undefined {
  const aMs = a ? Date.parse(a) : Number.NaN;
  const bMs = b ? Date.parse(b) : Number.NaN;
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) {
    return bMs > aMs ? (b ?? undefined) : (a ?? undefined);
  }
  if (Number.isFinite(bMs)) return b ?? undefined;
  if (Number.isFinite(aMs)) return a ?? undefined;
  return undefined;
}

function resolveThreadActivityAtMs(thread: EnvironmentThreadShell): number {
  const candidates = [
    thread.latestRun?.completedAt,
    thread.latestRun?.startedAt,
    thread.updatedAt,
    thread.createdAt,
  ];
  let best = 0;
  for (const iso of candidates) {
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > best) {
      best = ms;
    }
  }
  return best;
}

function sortByActivityDesc(a: QuickSwitchSessionEntry, b: QuickSwitchSessionEntry): number {
  if (b.activityAtMs !== a.activityAtMs) {
    return b.activityAtMs - a.activityAtMs;
  }
  return a.key.localeCompare(b.key);
}

/**
 * Builds the unified in-chat session switcher queue across Bot conversations and project threads.
 * Shares the exact same visibility, read-sync, and badge rules as `countAllSessionBadges` so the
 * Sessions tab counts and in-chat quick-switch queue never drift between PC and mobile.
 */
export function buildSessionQuickSwitchQueue(
  input: BuildSessionQuickSwitchQueueInput,
): QuickSwitchQueueModel {
  const projects = buildProjectLookup(input.projects);
  const recentReadLimit = input.recentReadLimit ?? DEFAULT_QUICK_SWITCH_RECENT_READ_LIMIT;

  const pendingApprovalItems: QuickSwitchSessionEntry[] = [];
  const unreadItems: QuickSwitchSessionEntry[] = [];
  const runningItems: QuickSwitchSessionEntry[] = [];
  const allReadItems: QuickSwitchSessionEntry[] = [];

  for (const thread of input.threads) {
    if (input.environmentId != null && thread.environmentId !== input.environmentId) continue;
    if (
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.sidebarHidden ||
      !isListedThread(thread)
    ) {
      continue;
    }

    const key = `${thread.environmentId}:${thread.id}`;
    if (
      input.claimedThreadKeys &&
      isThreadClaimed(input.claimedThreadKeys, thread.environmentId, key)
    ) {
      continue;
    }

    const convId = extractBotvisConversationId(thread);
    const localVisitedAt = input.threadLastVisitedAtById?.[key];

    let tone: QuickSwitchSessionTone = "read";
    let sourceKind: QuickSwitchSourceKind = "project";

    if (convId !== null) {
      sourceKind = "bot";
      if (input.disabledConversationIds?.has(convId)) continue;
      if (input.silentConversationIds?.has(convId)) {
        const attention = isThreadPendingApprovalOrInput(thread);
        const failed = thread.runtime?.status === "failed" || thread.latestRun?.status === "failed";
        if (!attention && !failed) continue;
      }

      const effectiveLastVisitedAt = pickLaterIso(
        pickLaterIso(thread.lastVisitedAt, localVisitedAt),
        input.botReadAtByConversationId?.get(convId),
      );
      const effectiveThread =
        effectiveLastVisitedAt && effectiveLastVisitedAt !== thread.lastVisitedAt
          ? { ...thread, lastVisitedAt: effectiveLastVisitedAt }
          : thread;
      const badgeTone = resolveProjectThreadBadge(
        effectiveThread,
        input.nowMs,
        effectiveLastVisitedAt,
      );
      if (badgeTone !== null) {
        tone = badgeTone;
      } else if (input.botUnreadByConversationId?.has(convId)) {
        tone = "unread";
      }
    } else {
      if (isBotvisInternalThread(thread)) continue;
      if (projects.get(`${thread.environmentId}:${thread.projectId}`)?.archivedAt != null) {
        continue;
      }
      const effectiveLastVisitedAt = pickLaterIso(thread.lastVisitedAt, localVisitedAt);
      const effectiveThread =
        effectiveLastVisitedAt && effectiveLastVisitedAt !== thread.lastVisitedAt
          ? { ...thread, lastVisitedAt: effectiveLastVisitedAt }
          : thread;
      const badgeTone = resolveProjectThreadBadge(effectiveThread, input.nowMs, localVisitedAt);
      if (badgeTone !== null) {
        tone = badgeTone;
      }
    }

    const entry: QuickSwitchSessionEntry = {
      key,
      environmentId: thread.environmentId,
      threadId: thread.id,
      thread,
      conversationId: convId,
      sourceKind,
      tone,
      activityAtMs: resolveThreadActivityAtMs(thread),
    };

    if (tone === "pending_approval") {
      pendingApprovalItems.push(entry);
    } else if (tone === "unread") {
      unreadItems.push(entry);
    } else if (tone === "running") {
      runningItems.push(entry);
    } else {
      allReadItems.push(entry);
    }
  }

  pendingApprovalItems.sort(sortByActivityDesc);
  unreadItems.sort(sortByActivityDesc);
  runningItems.sort(sortByActivityDesc);
  allReadItems.sort(sortByActivityDesc);

  const recentReadItems = allReadItems.slice(0, Math.max(0, recentReadLimit));
  const attentionItems = [...pendingApprovalItems, ...unreadItems];
  const otherAttention = attentionItems.filter((item) => item.key !== input.currentThreadKey);
  const nextUnvisited =
    input.skippedThreadKeys && input.skippedThreadKeys.size > 0
      ? otherAttention.find((item) => !input.skippedThreadKeys?.has(item.key))
      : undefined;
  const nextAttention = nextUnvisited ?? otherAttention[0] ?? null;

  const activeOtherCount =
    otherAttention.length +
    runningItems.filter((item) => item.key !== input.currentThreadKey).length;

  return {
    allItems: [...pendingApprovalItems, ...unreadItems, ...runningItems, ...recentReadItems],
    attentionItems,
    pendingApprovalItems,
    unreadItems,
    runningItems,
    recentReadItems,
    nextAttention,
    remainingAttentionCount: otherAttention.length,
    activeOtherCount,
  };
}
