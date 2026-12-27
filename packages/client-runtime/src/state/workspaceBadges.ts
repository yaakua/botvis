import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
  type EnvironmentProject,
} from "./models.ts";

export type SidebarViewBadgeTone = "pending_approval" | "running" | "unread";

export interface SidebarViewCategoryBadgeCounts {
  readonly pendingApproval: number;
  readonly running: number;
  readonly unread: number;
}

function normalizeUnreadCount(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

export function normalizeCategoryCounts(
  input: SidebarViewCategoryBadgeCounts,
): SidebarViewCategoryBadgeCounts {
  return {
    pendingApproval: normalizeUnreadCount(input.pendingApproval),
    running: normalizeUnreadCount(input.running),
    unread: normalizeUnreadCount(input.unread),
  };
}

export function getSidebarCategoryBadgeTotal(counts: SidebarViewCategoryBadgeCounts): number {
  return counts.pendingApproval + counts.running + counts.unread;
}

export function resolveSidebarCategoryBadgeTone(
  counts: SidebarViewCategoryBadgeCounts,
): SidebarViewBadgeTone | null {
  if (counts.pendingApproval > 0) return "pending_approval";
  if (counts.running > 0) return "running";
  if (counts.unread > 0) return "unread";
  return null;
}

export function formatSidebarUnreadCount(count: number): string | null {
  const normalized = normalizeUnreadCount(count);
  if (normalized <= 0) return null;
  return normalized > 99 ? "99+" : String(normalized);
}

export interface SidebarCategoryBadgeDisplay {
  readonly tone: SidebarViewBadgeTone;
  readonly total: number;
  readonly completed: number;
  readonly running: number;
  readonly pendingApproval: number;
  /** Ready/completed numerator when work is still running, null otherwise. */
  readonly readyText: string | null;
  readonly totalText: string;
  /** Plain formatted label, e.g. "2/3" while work is running or "3" when nothing is running. */
  readonly text: string;
  readonly isProgress: boolean;
}

export function resolveSidebarCategoryBadgeDisplay(
  input: SidebarViewCategoryBadgeCounts,
): SidebarCategoryBadgeDisplay | null {
  const counts = normalizeCategoryCounts(input);
  const total = getSidebarCategoryBadgeTotal(counts);
  const tone = resolveSidebarCategoryBadgeTone(counts);
  const totalText = formatSidebarUnreadCount(total);
  if (!tone || !totalText) return null;

  const ready = counts.pendingApproval + counts.unread;
  if (counts.running > 0) {
    const readyText = ready > 99 ? "99+" : String(ready);
    return {
      tone,
      total,
      completed: counts.unread,
      running: counts.running,
      pendingApproval: counts.pendingApproval,
      readyText,
      totalText,
      text: `${readyText}/${totalText}`,
      isProgress: true,
    };
  }

  return {
    tone,
    total,
    completed: counts.unread,
    running: 0,
    pendingApproval: counts.pendingApproval,
    readyText: null,
    totalText,
    text: totalText,
    isProgress: false,
  };
}

const BOTVIS_CHAT_PROJECT_ID = "botvis-chat-project";
const BOTVIS_CONV_THREAD_PREFIX = "botvis:conv:";

export function extractBotvisConversationId(
  thread: Pick<EnvironmentThreadShell, "id">,
): string | null {
  if (!thread.id.startsWith(BOTVIS_CONV_THREAD_PREFIX)) return null;
  const convId = thread.id.slice(BOTVIS_CONV_THREAD_PREFIX.length).trim();
  return convId.length > 0 ? convId : null;
}

export function isBotvisInternalThread(
  thread: Pick<EnvironmentThreadShell, "id" | "projectId">,
): boolean {
  if (thread.id.startsWith("botvis:task:")) {
    return thread.projectId === BOTVIS_CHAT_PROJECT_ID;
  }
  return thread.id.startsWith("botvis:") || thread.projectId === BOTVIS_CHAT_PROJECT_ID;
}

export function isListedThread(thread: EnvironmentThreadShell): boolean {
  return thread.lineage.relationshipToParent !== "subagent" && thread.lineage.sideChat !== true;
}

export function isThreadClaimed(
  claimed: ReadonlySet<string>,
  environmentId: string,
  threadKey: string,
): boolean {
  return claimed.has(threadKey) || claimed.has(`${environmentId}\u0000*`);
}

function isThreadSnoozed(thread: EnvironmentThreadShell, nowMs: number): boolean {
  if (!thread.snoozedUntil) return false;
  const untilMs = Date.parse(thread.snoozedUntil);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

function resolveLastVisitedAt(
  serverLastVisitedAt: string | null | undefined,
  localLastVisitedAt: string | undefined,
): string | undefined {
  if (serverLastVisitedAt === undefined) return localLastVisitedAt;
  return serverLastVisitedAt ?? undefined;
}

function threadNeedsUserAttention(
  thread: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
): boolean {
  if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    return true;
  }
  if (thread.runtime?.status === "failed") {
    if (thread.runtime.lastErrorClass === "usage_limit") {
      return true;
    }
    if (thread.latestRun?.status !== "failed") {
      return true;
    }
    if (!lastVisitedAt) return true;
    const failedAtMs = Date.parse(
      thread.latestRun.completedAt ??
        thread.latestRun.startedAt ??
        thread.latestRun.requestedAt ??
        "",
    );
    const visitedAtMs = Date.parse(lastVisitedAt);
    if (Number.isNaN(failedAtMs) || Number.isNaN(visitedAtMs)) return true;
    return failedAtMs > visitedAtMs;
  }
  return false;
}

function threadHasUnreadCompletion(
  thread: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
): boolean {
  if (!thread.latestRun?.completedAt) return false;
  if (thread.latestRun.status === "interrupted" || thread.latestRun.status === "cancelled") {
    return false;
  }
  const completedAt = Date.parse(thread.latestRun.completedAt);
  if (Number.isNaN(completedAt)) return false;
  if (!lastVisitedAt) return false;

  const visitedAt = Date.parse(lastVisitedAt);
  if (Number.isNaN(visitedAt)) return true;
  return completedAt > visitedAt;
}

function threadHasUnreadWake(
  thread: EnvironmentThreadShell,
  options: { readonly nowMs: number; readonly lastVisitedAt: string | undefined },
): boolean {
  if (thread.lastVisitedAt === undefined || thread.settledOverride === "settled") return false;
  if (!thread.snoozedUntil) return false;
  const wokeAtMs = Date.parse(thread.snoozedUntil);
  if (!Number.isFinite(wokeAtMs) || wokeAtMs > options.nowMs) return false;
  const seenAt = [options.lastVisitedAt, thread.latestRun?.completedAt]
    .map((value) => (value ? Date.parse(value) : NaN))
    .filter((ms) => !Number.isNaN(ms));
  return seenAt.every((ms) => ms < wokeAtMs);
}

export function buildProjectLookup(
  projects: ReadonlyArray<EnvironmentProject>,
): ReadonlyMap<string, EnvironmentProject> {
  const map = new Map<string, EnvironmentProject>();
  for (const project of projects) {
    map.set(`${project.environmentId}:${project.id}`, project);
  }
  return map;
}

export function isThreadPendingApprovalOrInput(thread: EnvironmentThreadShell): boolean {
  return Boolean(
    thread.hasPendingApprovals ||
    thread.pendingSubagentRequest === "approval" ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest === "user_input",
  );
}

export function resolveProjectThreadBadge(
  thread: EnvironmentThreadShell,
  nowMs: number,
  localLastVisitedAt?: string,
): SidebarViewBadgeTone | null {
  if (isThreadPendingApprovalOrInput(thread)) return "pending_approval";
  const lastVisitedAt = resolveLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);
  if (threadNeedsUserAttention(thread, lastVisitedAt)) return "unread";
  if (threadRuntimeIsActive(thread.runtime)) return "running";
  if (thread.settledOverride === "settled" || isThreadSnoozed(thread, nowMs)) return null;
  return threadHasUnreadCompletion(thread, lastVisitedAt) ||
    threadHasUnreadWake(thread, { nowMs, lastVisitedAt })
    ? "unread"
    : null;
}

export function countBotBadges<
  T extends {
    readonly enabled?: boolean;
    readonly approvals: number;
    readonly needsAction: number;
    readonly pendingConfirmations?: number | undefined;
    readonly running: number;
    readonly waiting: number;
  },
>(bots: readonly T[], isUnread: (bot: T) => boolean): SidebarViewCategoryBadgeCounts {
  let pendingApproval = 0;
  let running = 0;
  let unread = 0;
  for (const bot of bots) {
    if (bot.enabled === false) continue;
    const botPending =
      normalizeUnreadCount(bot.approvals) +
      normalizeUnreadCount(bot.needsAction) +
      normalizeUnreadCount(bot.pendingConfirmations ?? 0);
    const botRunning = normalizeUnreadCount(bot.running) + normalizeUnreadCount(bot.waiting);
    if (botPending > 0) {
      pendingApproval += botPending;
    } else if (botRunning > 0) {
      running += botRunning;
    } else if (isUnread(bot)) {
      unread += 1;
    }
  }
  return { pendingApproval, running, unread };
}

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

export function countProjectBadges(input: {
  readonly environmentId?: string | null | undefined;
  readonly projects: readonly EnvironmentProject[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly claimedThreadKeys?: ReadonlySet<string> | undefined;
  readonly threadLastVisitedAtById?: Readonly<Record<string, string>> | undefined;
  readonly nowMs: number;
}): SidebarViewCategoryBadgeCounts {
  const projects = buildProjectLookup(input.projects);
  let pendingApproval = 0;
  let running = 0;
  let unread = 0;
  for (const thread of input.threads) {
    if (input.environmentId != null && thread.environmentId !== input.environmentId) continue;
    if (
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.sidebarHidden ||
      !isListedThread(thread) ||
      isBotvisInternalThread(thread)
    )
      continue;
    const key = `${thread.environmentId}:${thread.id}`;
    if (
      input.claimedThreadKeys &&
      isThreadClaimed(input.claimedThreadKeys, thread.environmentId, key)
    )
      continue;
    if (projects.get(`${thread.environmentId}:${thread.projectId}`)?.archivedAt != null) continue;
    const tone = resolveProjectThreadBadge(
      thread,
      input.nowMs,
      input.threadLastVisitedAtById?.[key],
    );
    if (tone === "pending_approval") pendingApproval++;
    else if (tone === "running") running++;
    else if (tone === "unread") unread++;
  }
  return { pendingApproval, running, unread };
}

/**
 * Counts active, pending-approval, and unread badges across the unified session feed
 * (both Bot conversations and project threads), excluding silent non-failed scheduled runs
 * and archived projects.
 */
export function countAllSessionBadges(input: {
  readonly environmentId?: string | null | undefined;
  readonly projects: readonly EnvironmentProject[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly claimedThreadKeys?: ReadonlySet<string> | undefined;
  readonly threadLastVisitedAtById?: Readonly<Record<string, string>> | undefined;
  readonly botReadAtByConversationId?: ReadonlyMap<string, string> | undefined;
  readonly botUnreadByConversationId?: ReadonlySet<string> | undefined;
  readonly silentConversationIds?: ReadonlySet<string> | undefined;
  readonly disabledConversationIds?: ReadonlySet<string> | undefined;
  readonly nowMs: number;
}): SidebarViewCategoryBadgeCounts {
  const projects = buildProjectLookup(input.projects);
  let pendingApproval = 0;
  let running = 0;
  let unread = 0;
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
    if (convId !== null) {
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
      let tone = resolveProjectThreadBadge(effectiveThread, input.nowMs, effectiveLastVisitedAt);
      if (tone === null && input.botUnreadByConversationId?.has(convId)) {
        tone = "unread";
      }
      if (tone === "pending_approval") pendingApproval++;
      else if (tone === "running") running++;
      else if (tone === "unread") unread++;
      continue;
    }

    if (isBotvisInternalThread(thread)) continue;
    if (projects.get(`${thread.environmentId}:${thread.projectId}`)?.archivedAt != null) continue;

    const effectiveLastVisitedAt = pickLaterIso(thread.lastVisitedAt, localVisitedAt);
    const effectiveThread =
      effectiveLastVisitedAt && effectiveLastVisitedAt !== thread.lastVisitedAt
        ? { ...thread, lastVisitedAt: effectiveLastVisitedAt }
        : thread;
    const tone = resolveProjectThreadBadge(effectiveThread, input.nowMs, localVisitedAt);
    if (tone === "pending_approval") pendingApproval++;
    else if (tone === "running") running++;
    else if (tone === "unread") unread++;
  }
  return { pendingApproval, running, unread };
}
