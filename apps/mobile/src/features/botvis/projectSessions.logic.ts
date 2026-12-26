import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import {
  DEFAULT_SESSION_TIME_RANGE,
  SESSION_TIME_RANGE_OPTIONS,
  partitionProjectPreviewThreads,
  resolveSessionTimeRange,
  sessionTimeRangeDays,
  type SessionTimeRange,
} from "@t3tools/client-runtime/state/session-query";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { isListedThreadLineage, type EnvironmentId } from "@t3tools/contracts";

import type { StatusTone } from "../../components/StatusPill";
import {
  resolveThreadListV2RowStatus,
  resolveThreadListV2Status,
  resolveThreadListV2WokeAt,
  threadHasUnseenCompletion,
} from "../threads/threadListV2";
import {
  resolveThreadRowTitlePresentation,
  type ThreadRowTitlePresentation,
} from "../threads/thread-row-emphasis";
import {
  extractBotConversationIdFromThread,
  isBotConversationThread,
  isInternalBotvisChatProject,
} from "./projectIdentity";
import type { BotRosterItem, Conversation } from "./types";

const ACTIVE_RUNTIME_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export type ProjectSessionCategory = "running" | "abnormal" | "unread" | "idle";

export function isProjectThreadActive(thread: EnvironmentThreadShell): boolean {
  if (isThreadWorking(thread)) {
    return true;
  }
  if (thread.runtime !== null && ACTIVE_RUNTIME_STATUSES.has(thread.runtime.status)) {
    return true;
  }
  const latestRunStatus = thread.latestRun?.status;
  return (
    latestRunStatus === "preparing" ||
    latestRunStatus === "queued" ||
    latestRunStatus === "starting" ||
    latestRunStatus === "running" ||
    latestRunStatus === "waiting"
  );
}

export function isProjectThreadAbnormal(thread: EnvironmentThreadShell): boolean {
  const rowStatus = resolveThreadListV2RowStatus(thread);
  if (
    rowStatus === "approval" ||
    rowStatus === "input" ||
    rowStatus === "request" ||
    rowStatus === "failed" ||
    rowStatus === "limited"
  ) {
    return true;
  }
  // Keep explicit runtime failures surfaced even if the latest run wasn't dated.
  const rawStatus = resolveThreadListV2Status(thread);
  return rawStatus === "limited";
}

export function isProjectThreadUnread(
  thread: EnvironmentThreadShell,
  options?: { readonly now?: string },
): boolean {
  if (threadHasUnseenCompletion(thread)) {
    return true;
  }
  const now = options?.now ?? new Date().toISOString();
  return resolveThreadListV2WokeAt(thread, { now }) !== null;
}

export function classifyProjectSession(
  thread: EnvironmentThreadShell,
  options?: { readonly now?: string },
): ProjectSessionCategory {
  if (isProjectThreadAbnormal(thread)) {
    return "abnormal";
  }
  if (isProjectThreadActive(thread)) {
    return "running";
  }
  if (isProjectThreadUnread(thread, options)) {
    return "unread";
  }
  return "idle";
}

export function isProjectSessionPriority(
  thread: EnvironmentThreadShell,
  options?: { readonly now?: string },
): boolean {
  return classifyProjectSession(thread, options) !== "idle";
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

export function sortProjectSessions(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options?: { readonly now?: string },
): EnvironmentThreadShell[] {
  return [...threads].sort((left, right) => {
    const leftRank = categoryRank(classifyProjectSession(left, options));
    const rightRank = categoryRank(classifyProjectSession(right, options));
    if (leftRank !== rightRank) {
      return leftRank - rightRank;
    }
    const timeDelta = parseMs(right.updatedAt) - parseMs(left.updatedAt);
    if (timeDelta !== 0) {
      return timeDelta;
    }
    return left.id.localeCompare(right.id);
  });
}

export interface ProjectInlineSessionsSummary {
  readonly sortedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly inlineThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly activeCount: number;
  readonly abnormalCount: number;
  readonly unreadCount: number;
  readonly priorityCount: number;
  readonly hasMoreSessions: boolean;
}

export function buildProjectInlineSessionsSummary(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options?: {
    readonly now?: string;
  },
): ProjectInlineSessionsSummary {
  const sortedThreads = sortProjectSessions(threads, options);

  let activeCount = 0;
  let abnormalCount = 0;
  let unreadCount = 0;
  const priorityThreadKeys = new Set<string>();

  for (const thread of sortedThreads) {
    const category = classifyProjectSession(thread, options);
    if (category === "running") {
      activeCount += 1;
      priorityThreadKeys.add(`${thread.environmentId}:${thread.id}`);
    } else if (category === "abnormal") {
      abnormalCount += 1;
      priorityThreadKeys.add(`${thread.environmentId}:${thread.id}`);
    } else if (category === "unread") {
      unreadCount += 1;
      priorityThreadKeys.add(`${thread.environmentId}:${thread.id}`);
    }
  }

  // Always show every running, awaiting-action/abnormal, and unread session
  // inline so users never miss active or unread work, while keeping idle
  // sessions collapsed behind "View all".
  const { visibleThreads: inlineThreads, hiddenCount } = partitionProjectPreviewThreads({
    threads: sortedThreads,
    previewLimit: 0,
    alwaysVisible: (thread) => priorityThreadKeys.has(`${thread.environmentId}:${thread.id}`),
  });

  return {
    sortedThreads,
    inlineThreads,
    activeCount,
    abnormalCount,
    unreadCount,
    priorityCount: priorityThreadKeys.size,
    hasMoreSessions: hiddenCount > 0,
  };
}

export function resolveProjectSessionDotClassName(
  thread: EnvironmentThreadShell,
  options?: { readonly now?: string },
): string {
  const status = resolveThreadListV2RowStatus(thread);
  if (status === "approval" || status === "limited") {
    return "bg-adaptive-amber-700-400";
  }
  if (status === "input") {
    return "bg-adaptive-indigo-600-300";
  }
  if (status === "request") {
    return "bg-adaptive-fuchsia-600-300";
  }
  if (status === "failed") {
    return "bg-adaptive-red-700-300";
  }
  if (status === "waiting") {
    return "bg-foreground-tertiary";
  }
  if (status === "working" || isProjectThreadActive(thread)) {
    return "bg-adaptive-sky-600-400";
  }
  if (isProjectThreadUnread(thread, options)) {
    return "bg-adaptive-emerald-600-400";
  }
  return "bg-foreground-tertiary";
}

export function resolveProjectSessionTitlePresentation(
  thread: EnvironmentThreadShell,
  options?: { readonly now?: string; readonly selected?: boolean },
): ThreadRowTitlePresentation {
  const status = resolveThreadListV2RowStatus(thread);
  const isActive = status === "working" || status === "waiting" || isProjectThreadActive(thread);
  const isUnread = status === "ready" && isProjectThreadUnread(thread, options);
  return resolveThreadRowTitlePresentation({
    status,
    isActive,
    isUnread,
    selected: options?.selected,
    foregroundClassName: "text-foreground",
    mutedForegroundClassName: "text-foreground-muted",
    selectedForegroundClassName: "text-primary-text",
  });
}

export function resolveProjectSessionStatusTone(
  thread: EnvironmentThreadShell,
  t: (en: string, zh: string) => string,
  options?: { readonly now?: string },
): StatusTone {
  const status = resolveThreadListV2RowStatus(thread);
  if (status === "approval") {
    return {
      label: t("Approval", "待审批"),
      pillClassName: "bg-adaptive-amber-500-a12-a16",
      textClassName: "text-adaptive-amber-700-300",
      dotClassName: "bg-adaptive-amber-700-400",
    };
  }
  if (status === "input") {
    return {
      label: t("Input", "待输入"),
      pillClassName: "bg-adaptive-indigo-500-a12-a16",
      textClassName: "text-adaptive-indigo-600-300",
      dotClassName: "bg-adaptive-indigo-600-300",
    };
  }
  if (status === "request") {
    return {
      label: t("Request", "待处理"),
      pillClassName: "bg-fuchsia-500/15",
      textClassName: "text-adaptive-fuchsia-600-300",
      dotClassName: "bg-adaptive-fuchsia-600-300",
    };
  }
  if (status === "waiting") {
    return {
      label: t("Waiting", "等待中"),
      pillClassName: "bg-subtle",
      textClassName: "text-foreground-muted",
      dotClassName: "bg-foreground-tertiary",
    };
  }
  if (status === "working" || isProjectThreadActive(thread)) {
    const label =
      status === "working" && thread.goal?.status === "active"
        ? t("Goal", "目标")
        : t("Running", "运行中");
    return {
      label,
      pillClassName: "bg-adaptive-sky-500-a12-a16",
      textClassName: "text-adaptive-sky-700-300",
      dotClassName: "bg-adaptive-sky-600-400",
    };
  }
  if (status === "limited") {
    return {
      label: t("Limited", "受限"),
      pillClassName: "bg-adaptive-amber-500-a12-a16",
      textClassName: "text-adaptive-amber-700-300",
      dotClassName: "bg-adaptive-amber-700-400",
    };
  }
  if (status === "failed") {
    return {
      label: t("Failed", "失败"),
      pillClassName: "bg-red-500/15",
      textClassName: "text-adaptive-red-700-300",
      dotClassName: "bg-adaptive-red-700-300",
    };
  }
  if (isProjectThreadUnread(thread, options)) {
    return {
      label: t("Unread", "未读"),
      pillClassName: "bg-adaptive-emerald-500-a12-a16",
      textClassName: "text-adaptive-emerald-700-300",
      dotClassName: "bg-adaptive-emerald-600-400",
    };
  }
  return {
    label: t("Idle", "空闲"),
    pillClassName: "bg-subtle",
    textClassName: "text-foreground-muted",
    dotClassName: "bg-foreground-tertiary",
  };
}

export type SessionsViewMode = "sessions" | "projects";

export function resolveSessionsViewMode(saved: unknown): SessionsViewMode {
  return saved === "projects" ? "projects" : "sessions";
}

export {
  DEFAULT_SESSION_TIME_RANGE,
  SESSION_TIME_RANGE_OPTIONS,
  resolveSessionTimeRange,
  sessionTimeRangeDays,
  type SessionTimeRange,
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function applyLocalThreadVisits(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  localVisitedAtByKey: Readonly<Record<string, string>>,
): ReadonlyArray<EnvironmentThreadShell> {
  if (Object.keys(localVisitedAtByKey).length === 0) {
    return threads;
  }
  let changed = false;
  const next = threads.map((thread) => {
    const localVisitedAt = localVisitedAtByKey[`${thread.environmentId}:${thread.id}`];
    if (!localVisitedAt) return thread;
    const localMs = parseMs(localVisitedAt);
    if (localMs <= 0) return thread;
    const serverMs = parseMs(thread.lastVisitedAt);
    if (serverMs >= localMs) return thread;
    changed = true;
    return {
      ...thread,
      lastVisitedAt: localVisitedAt,
    };
  });
  return changed ? next : threads;
}

export function resolveSessionRecencyTimestampMs(
  thread: EnvironmentThreadShell,
  options?: { readonly now?: string },
): number {
  const activityMs = parseMs(resolveThreadActivityTimestamp(thread));
  const wokeAt = options?.now ? resolveThreadListV2WokeAt(thread, { now: options.now }) : null;
  const wokeMs = parseMs(wokeAt);
  const best = Math.max(activityMs, wokeMs);
  return best > 0 ? best : parseMs(thread.createdAt);
}

export interface SessionTimeRangeFilterResult {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly hiddenOlderCount: number;
}

function isListedSessionThread(thread: EnvironmentThreadShell): boolean {
  return (
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    (!thread.lineage || isListedThreadLineage(thread.lineage))
  );
}

export function filterThreadsBySessionTimeRange(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  timeRange: SessionTimeRange,
  options?: {
    readonly now?: string;
    readonly bypass?: boolean;
  },
): SessionTimeRangeFilterResult {
  const days = sessionTimeRangeDays(timeRange);
  if (days === null || options?.bypass) {
    return { threads, hiddenOlderCount: 0 };
  }
  const nowIso = options?.now ?? new Date().toISOString();
  const nowMs = parseMs(nowIso);
  if (nowMs <= 0) {
    return { threads, hiddenOlderCount: 0 };
  }
  const cutoffMs = nowMs - days * DAY_MS;
  const kept: EnvironmentThreadShell[] = [];
  let hiddenOlderCount = 0;

  for (const thread of threads) {
    if (isProjectThreadActive(thread) || thread.pinnedAt !== null) {
      kept.push(thread);
      continue;
    }
    const recencyMs = resolveSessionRecencyTimestampMs(thread, { now: nowIso });
    if (recencyMs >= cutoffMs) {
      kept.push(thread);
    } else if (isListedSessionThread(thread)) {
      hiddenOlderCount += 1;
    }
  }

  return { threads: kept, hiddenOlderCount };
}

function isThreadSettledInScope(
  thread: EnvironmentThreadShell,
  settlementEnvironmentIds?: ReadonlySet<EnvironmentId>,
): boolean {
  if (thread.settledOverride !== "settled") return false;
  if (settlementEnvironmentIds && !settlementEnvironmentIds.has(thread.environmentId)) {
    return false;
  }
  return true;
}

function classifyScopedSession(
  thread: EnvironmentThreadShell,
  options?: {
    readonly now?: string;
    readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  },
): ProjectSessionCategory {
  if (
    isThreadSettledInScope(thread, options?.settlementEnvironmentIds) &&
    !isProjectThreadActive(thread)
  ) {
    return "idle";
  }
  return classifyProjectSession(thread, options);
}

export interface SessionStatusSummaryCounts {
  readonly activeCount: number;
  readonly abnormalCount: number;
  readonly unreadCount: number;
}

export type SessionStatusFilter = Exclude<ProjectSessionCategory, "idle"> | null;

export function toggleSessionStatusFilter(
  current: SessionStatusFilter,
  target: Exclude<SessionStatusFilter, null>,
): SessionStatusFilter {
  return current === target ? null : target;
}

export function filterThreadsBySessionStatus(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  statusFilter: SessionStatusFilter,
  options?: {
    readonly now?: string;
    readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  },
): ReadonlyArray<EnvironmentThreadShell> {
  if (statusFilter === null) {
    return threads;
  }
  return threads.filter((thread) => classifyScopedSession(thread, options) === statusFilter);
}

export function summarizeSessionStatusCounts(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options?: {
    readonly now?: string;
    readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  },
): SessionStatusSummaryCounts {
  let activeCount = 0;
  let abnormalCount = 0;
  let unreadCount = 0;

  for (const thread of threads) {
    if (!isListedSessionThread(thread)) continue;
    const category = classifyScopedSession(thread, options);
    if (category === "running") {
      activeCount += 1;
    } else if (category === "abnormal") {
      abnormalCount += 1;
    } else if (category === "unread") {
      unreadCount += 1;
    }
  }

  return { activeCount, abnormalCount, unreadCount };
}

export interface ThreadReadVisitTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: EnvironmentThreadShell["id"];
  readonly visitedAt: string;
}

export function resolveThreadMarkReadTimestamp(
  thread: EnvironmentThreadShell,
  options?: { readonly now?: string; readonly nowMs?: number },
): string {
  const baseNowMs = options?.nowMs ?? (options?.now ? parseMs(options.now) : Date.now());
  const nowIso = options?.now ?? new Date(baseNowMs).toISOString();
  const wokeAt = resolveThreadListV2WokeAt(thread, { now: nowIso });
  const maxMs = Math.max(
    baseNowMs,
    parseMs(thread.latestRun?.completedAt),
    parseMs(thread.updatedAt),
    parseMs(wokeAt),
  );
  return new Date(maxMs).toISOString();
}

export function buildMarkUnreadThreadsReadPlan(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options?: {
    readonly now?: string;
    readonly nowMs?: number;
    readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  },
): ReadonlyArray<ThreadReadVisitTarget> {
  const targets: ThreadReadVisitTarget[] = [];
  const seen = new Set<string>();
  for (const thread of threads) {
    if (!isListedSessionThread(thread)) continue;
    if (classifyScopedSession(thread, options) !== "unread") continue;
    const key = `${thread.environmentId}:${thread.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({
      environmentId: thread.environmentId,
      threadId: thread.id,
      visitedAt: resolveThreadMarkReadTimestamp(thread, options),
    });
  }
  return targets;
}

export type PendingSessionKind = "approval" | "input" | "request" | "failed" | "limited";

export function resolvePendingSessionKind(
  thread: EnvironmentThreadShell,
): PendingSessionKind | null {
  const rowStatus = resolveThreadListV2RowStatus(thread);
  if (
    rowStatus === "approval" ||
    rowStatus === "input" ||
    rowStatus === "request" ||
    rowStatus === "failed" ||
    rowStatus === "limited"
  ) {
    return rowStatus;
  }
  const rawStatus = resolveThreadListV2Status(thread);
  return rawStatus === "limited" ? "limited" : null;
}

export interface PendingBatchTarget {
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  readonly kind: PendingSessionKind;
  readonly canResolveApproval: boolean;
  readonly canDismissInput: boolean;
  readonly canMarkSeen: boolean;
  readonly canSettle: boolean;
  readonly canArchive: boolean;
}

export function collectPendingBatchTargets(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options?: {
    readonly now?: string;
    readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  },
): ReadonlyArray<PendingBatchTarget> {
  const targets: PendingBatchTarget[] = [];
  const seen = new Set<string>();
  for (const thread of threads) {
    if (!isListedSessionThread(thread)) {
      continue;
    }
    if (classifyScopedSession(thread, options) !== "abnormal") continue;
    const kind = resolvePendingSessionKind(thread);
    if (kind === null) continue;
    const key = `${thread.environmentId}:${thread.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const hasPendingRequest =
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      thread.pendingSubagentRequest != null;
    targets.push({
      key,
      thread,
      kind,
      canResolveApproval: thread.hasPendingApprovals,
      canDismissInput: thread.hasPendingUserInput,
      canMarkSeen: kind === "failed",
      canSettle:
        (options?.settlementEnvironmentIds?.has(thread.environmentId) ?? true) &&
        !hasPendingRequest &&
        !isProjectThreadActive(thread),
      canArchive: threadRuntimeCanArchive(thread.runtime),
    });
  }
  return targets.sort(
    (left, right) =>
      resolveSessionRecencyTimestampMs(right.thread, options) -
        resolveSessionRecencyTimestampMs(left.thread, options) || left.key.localeCompare(right.key),
  );
}

export interface PendingBatchSelectionSummary {
  readonly selectedTargets: ReadonlyArray<PendingBatchTarget>;
  readonly approvalCount: number;
  readonly dismissInputCount: number;
  readonly markSeenCount: number;
  readonly settleCount: number;
  readonly archiveCount: number;
  readonly deleteCount: number;
  readonly kindCounts: Readonly<Record<PendingSessionKind, number>>;
}

export function summarizePendingBatchSelection(
  targets: ReadonlyArray<PendingBatchTarget>,
  selectedKeys: ReadonlySet<string>,
): PendingBatchSelectionSummary {
  const selectedTargets: PendingBatchTarget[] = [];
  let approvalCount = 0;
  let dismissInputCount = 0;
  let markSeenCount = 0;
  let settleCount = 0;
  let archiveCount = 0;
  const kindCounts: Record<PendingSessionKind, number> = {
    approval: 0,
    input: 0,
    request: 0,
    failed: 0,
    limited: 0,
  };

  for (const target of targets) {
    kindCounts[target.kind] += 1;
    if (!selectedKeys.has(target.key)) continue;
    selectedTargets.push(target);
    if (target.canResolveApproval) approvalCount += 1;
    if (target.canDismissInput) dismissInputCount += 1;
    if (target.canMarkSeen) markSeenCount += 1;
    if (target.canSettle) settleCount += 1;
    if (target.canArchive) archiveCount += 1;
  }

  return {
    selectedTargets,
    approvalCount,
    dismissInputCount,
    markSeenCount,
    settleCount,
    archiveCount,
    deleteCount: selectedTargets.length,
    kindCounts,
  };
}

export interface ThreadBotBadgeInfo {
  readonly id: string;
  readonly name: string;
  readonly avatar?: string | null | undefined;
}

export function resolveThreadBotBadge(input: {
  readonly thread: EnvironmentThreadShell;
  readonly project: EnvironmentProject | null;
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly conversations: ReadonlyArray<Pick<Conversation, "id" | "botId">>;
}): ThreadBotBadgeInfo | null {
  const isBotThread =
    isBotConversationThread(input.thread, input.project) ||
    isInternalBotvisChatProject({
      id: input.project?.id ?? input.thread.projectId,
      title: input.project?.title,
      workspaceRoot: input.project?.workspaceRoot,
    });
  if (!isBotThread) {
    return null;
  }
  const convId = extractBotConversationIdFromThread(input.thread, input.project);
  if (convId) {
    const conv = input.conversations.find((item) => item.id === convId);
    if (conv?.botId) {
      const bot = input.bots.find((item) => item.id === conv.botId);
      if (bot) {
        return {
          id: bot.id,
          name: bot.name,
          avatar: bot.avatar ?? null,
        };
      }
    }
  }
  return {
    id: "bot",
    name: "Bot",
    avatar: null,
  };
}
