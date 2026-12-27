import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
  type EnvironmentProject,
} from "./models.ts";
import { isThreadWorking } from "./threadInbox.ts";
import { effectiveSnoozed, hasQueuedTurnStart } from "./threadSettled.ts";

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

export interface MoreMenuBadgeDisplay {
  readonly tone: SidebarViewBadgeTone;
  readonly count: number;
  readonly text: string;
  readonly pendingApproval: number;
  readonly running: number;
  readonly unread: number;
}

/**
 * Aggregates badge counts across sidebar/workspace views currently hidden inside
 * the More menu (plus optional extra unread counts such as unread feedback) so
 * PC's More actions icon and Mobile's quick-settings drawer icon stay in sync.
 */
export function resolveHiddenViewsMoreMenuBadge(input: {
  readonly hiddenViewCounts: readonly SidebarViewCategoryBadgeCounts[];
  readonly extraUnreadCount?: number | undefined;
}): MoreMenuBadgeDisplay | null {
  let pendingApproval = 0;
  let running = 0;
  let unread = normalizeUnreadCount(input.extraUnreadCount ?? 0);
  for (const raw of input.hiddenViewCounts) {
    const counts = normalizeCategoryCounts(raw);
    pendingApproval += counts.pendingApproval;
    running += counts.running;
    unread += counts.unread;
  }
  const actionable = pendingApproval + unread;
  if (actionable > 0) {
    const text = formatSidebarUnreadCount(actionable);
    if (!text) return null;
    return {
      tone: pendingApproval > 0 ? "pending_approval" : "unread",
      count: actionable,
      text,
      pendingApproval,
      running,
      unread,
    };
  }
  if (running > 0) {
    const text = formatSidebarUnreadCount(running);
    if (!text) return null;
    return {
      tone: "running",
      count: running,
      text,
      pendingApproval: 0,
      running,
      unread: 0,
    };
  }
  return null;
}

const BOTVIS_CHAT_PROJECT_ID = "botvis-chat-project";
const BOTVIS_CONV_THREAD_PREFIX = "botvis:conv:";
const SCHEDULE_CHILD_CONVERSATION_PREFIX = "conv_sched_";
const LEGACY_BOT_FORK_UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;

export function isScheduleChildConversationId(conversationId: string): boolean {
  return conversationId.startsWith(SCHEDULE_CHILD_CONVERSATION_PREFIX);
}

/**
 * Returns true when a thread is a scheduled task execution record (either a Bot
 * scheduled child conversation `conv_sched_*` or a host scheduled task run).
 * Daily unread counts and quick-switch queues exclude these records so they live
 * exclusively under Tasks / Scheduled Runs.
 */
export function isScheduledTaskExecutionThread(
  thread: Pick<EnvironmentThreadShell, "id" | "environmentId"> & {
    readonly projectId?: string | null | undefined;
    readonly scheduledTaskId?: string | null | undefined;
    readonly lineage?:
      | {
          readonly relationshipToParent?: string | null | undefined;
          readonly sideChat?: boolean | null | undefined;
          readonly parentThreadId?: string | null | undefined;
          readonly rootThreadId?: string | null | undefined;
        }
      | null
      | undefined;
    readonly source?: unknown;
  },
  scheduledTaskThreadKeys?: ReadonlySet<string> | undefined,
): boolean {
  const convId = extractBotvisConversationId(thread);
  if (convId !== null && isScheduleChildConversationId(convId)) {
    return true;
  }
  if (typeof thread.scheduledTaskId === "string" && thread.scheduledTaskId.trim().length > 0) {
    return true;
  }
  const sourceScheduledTaskId =
    thread.source && typeof thread.source === "object" && "scheduledTaskId" in thread.source
      ? (thread.source as { readonly scheduledTaskId?: unknown }).scheduledTaskId
      : undefined;
  if (typeof sourceScheduledTaskId === "string" && sourceScheduledTaskId.trim().length > 0) {
    return true;
  }
  if (scheduledTaskThreadKeys && scheduledTaskThreadKeys.size > 0) {
    return scheduledTaskThreadKeys.has(`${thread.environmentId}:${thread.id}`);
  }
  return false;
}

function isLegacyBotForkThreadId(id: string): boolean {
  const raw = id.startsWith("mcp:") && id.endsWith(":fork") ? id.slice(4, -5) : id;
  return LEGACY_BOT_FORK_UUID_RE.test(raw);
}

export function extractBotvisConversationId(
  thread: Pick<EnvironmentThreadShell, "id"> & {
    readonly projectId?: string | null | undefined;
    readonly lineage?:
      | {
          readonly relationshipToParent?: string | null | undefined;
          readonly sideChat?: boolean | null | undefined;
          readonly parentThreadId?: string | null | undefined;
          readonly rootThreadId?: string | null | undefined;
        }
      | null
      | undefined;
  },
): string | null {
  if (thread.id.startsWith(BOTVIS_CONV_THREAD_PREFIX)) {
    const rest = thread.id.slice(BOTVIS_CONV_THREAD_PREFIX.length).trim();
    if (!rest) return null;
    const colonIdx = rest.indexOf(":");
    const convId = (colonIdx >= 0 ? rest.slice(0, colonIdx) : rest).trim();
    return convId.length > 0 ? convId : null;
  }
  if (!isLegacyBotForkThreadId(thread.id) || thread.lineage?.sideChat === true) {
    return null;
  }
  const isFork = thread.lineage?.relationshipToParent === "fork";
  const hasBotRoot =
    Boolean(thread.lineage?.rootThreadId?.startsWith(BOTVIS_CONV_THREAD_PREFIX)) ||
    Boolean(thread.lineage?.parentThreadId?.startsWith(BOTVIS_CONV_THREAD_PREFIX));
  if ((isFork && hasBotRoot) || thread.projectId === BOTVIS_CHAT_PROJECT_ID) {
    return thread.id;
  }
  return null;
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

function resolveLastVisitedAt(
  serverLastVisitedAt: string | null | undefined,
  localLastVisitedAt: string | undefined,
): string | undefined {
  if (serverLastVisitedAt === undefined) return localLastVisitedAt;
  return serverLastVisitedAt ?? undefined;
}

function isThreadActiveForBadge(thread: EnvironmentThreadShell, nowIso: string): boolean {
  if (threadRuntimeIsActive(thread.runtime)) return true;
  if (isThreadWorking(thread)) return true;
  const latestRunStatus = thread.latestRun?.status;
  if (
    latestRunStatus === "preparing" ||
    latestRunStatus === "queued" ||
    latestRunStatus === "starting" ||
    latestRunStatus === "running" ||
    latestRunStatus === "waiting"
  ) {
    return true;
  }
  return hasQueuedTurnStart(thread, { now: nowIso });
}

function hasScheduledLimitAutoResume(thread: EnvironmentThreadShell, nowMs: number): boolean {
  if (thread.runtime?.status !== "failed" || thread.runtime.lastErrorClass !== "usage_limit") {
    return false;
  }
  const recovery = thread.limitRecovery;
  const runId = thread.latestRun?.runId;
  const resetAt = thread.runtime.usageLimitResetAt;
  if (
    recovery?.autoResume !== true ||
    !runId ||
    recovery.runId !== runId ||
    !resetAt ||
    recovery.resetAt !== resetAt
  ) {
    return false;
  }
  const resetAtMs = Date.parse(resetAt);
  return Number.isFinite(resetAtMs) && resetAtMs > nowMs;
}

function threadHasUnseenFailure(
  thread: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
): boolean {
  if (thread.runtime?.status !== "failed") return false;
  if (!lastVisitedAt) return true;
  const visitedAtMs = Date.parse(lastVisitedAt);
  if (Number.isNaN(visitedAtMs)) return true;
  const failedAtIso =
    thread.latestRun?.status === "failed"
      ? (thread.latestRun.completedAt ??
        thread.latestRun.startedAt ??
        thread.latestRun.requestedAt ??
        thread.runtime.updatedAt)
      : thread.runtime.updatedAt;
  const failedAtMs = failedAtIso ? Date.parse(failedAtIso) : Number.NaN;
  if (Number.isNaN(failedAtMs)) return false;
  return failedAtMs > visitedAtMs;
}

function threadHasUnreadCompletion(
  thread: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
): boolean {
  if (!thread.latestRun?.completedAt) return false;
  if (thread.latestRun.status !== "completed") {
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

export function isThreadPendingApprovalOrInput(
  thread: Pick<
    EnvironmentThreadShell,
    "hasPendingApprovals" | "pendingSubagentRequest" | "hasPendingUserInput"
  >,
): boolean {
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
  // @effect-diagnostics-next-line globalDate:off - Fallback only when callers pass a non-finite timestamp.
  const nowIso = Number.isFinite(nowMs) ? new Date(nowMs).toISOString() : new Date().toISOString();
  const snoozed = effectiveSnoozed(thread, { now: nowIso });
  if (isThreadPendingApprovalOrInput(thread) && !snoozed) return "pending_approval";
  if ((thread.pendingGuestMessageCount ?? 0) > 0) return "pending_approval";

  const isActive = isThreadActiveForBadge(thread, nowIso);
  if (isActive) return "running";
  if (thread.settledOverride === "settled") return null;
  if (snoozed) return null;
  if (hasScheduledLimitAutoResume(thread, nowMs)) return null;

  const lastVisitedAt = resolveLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);
  if (threadHasUnseenFailure(thread, lastVisitedAt)) return "pending_approval";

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
  readonly scheduledTaskThreadKeys?: ReadonlySet<string> | undefined;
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
      isBotvisInternalThread(thread) ||
      isScheduledTaskExecutionThread(thread, input.scheduledTaskThreadKeys)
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

function resolveThreadBadgeRecencyMs(thread: EnvironmentThreadShell): number {
  const candidates = [
    thread.latestRun?.completedAt,
    thread.latestRun?.requestedAt,
    thread.latestRun?.startedAt,
    thread.snoozedUntil,
    thread.updatedAt,
  ];
  let best = 0;
  for (const iso of candidates) {
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > best) {
      best = ms;
    }
  }
  if (best > 0) return best;
  const createdMs = Date.parse(thread.createdAt);
  return Number.isFinite(createdMs) ? createdMs : 0;
}

/**
 * Counts active, pending-approval, and unread badges across the unified session feed
 * (both Bot conversations and project threads), excluding silent non-failed scheduled runs
 * and archived projects. When `cutoffMs` is provided, non-active/non-pinned older threads
 * outside the active time window are excluded so badge counts stay aligned with the list.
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
  readonly scheduledTaskThreadKeys?: ReadonlySet<string> | undefined;
  readonly cutoffMs?: number | null | undefined;
  readonly nowMs: number;
}): SidebarViewCategoryBadgeCounts {
  const projects = buildProjectLookup(input.projects);
  const cutoffMs =
    typeof input.cutoffMs === "number" && Number.isFinite(input.cutoffMs) ? input.cutoffMs : null;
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
      isScheduledTaskExecutionThread(thread, input.scheduledTaskThreadKeys)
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
      if (
        tone === "unread" &&
        cutoffMs !== null &&
        thread.pinnedAt == null &&
        resolveThreadBadgeRecencyMs(thread) < cutoffMs
      ) {
        continue;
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
    if (
      tone === "unread" &&
      cutoffMs !== null &&
      thread.pinnedAt == null &&
      resolveThreadBadgeRecencyMs(thread) < cutoffMs
    ) {
      continue;
    }
    if (tone === "pending_approval") pendingApproval++;
    else if (tone === "running") running++;
    else if (tone === "unread") unread++;
  }
  return { pendingApproval, running, unread };
}
