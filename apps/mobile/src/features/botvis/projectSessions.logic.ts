import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";

import type { StatusTone } from "../../components/StatusPill";
import {
  resolveThreadListV2RowStatus,
  resolveThreadListV2Status,
  resolveThreadListV2WokeAt,
  threadHasUnseenCompletion,
} from "../threads/threadListV2";

export const MAX_INLINE_PROJECT_SESSIONS = 5;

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
  if (isProjectThreadActive(thread)) {
    return "running";
  }
  if (isProjectThreadAbnormal(thread)) {
    return "abnormal";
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
  readonly hiddenPriorityCount: number;
  readonly hasMoreSessions: boolean;
}

export function buildProjectInlineSessionsSummary(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options?: {
    readonly maxInline?: number;
    readonly now?: string;
  },
): ProjectInlineSessionsSummary {
  const maxInline = options?.maxInline ?? MAX_INLINE_PROJECT_SESSIONS;
  const sortedThreads = sortProjectSessions(threads, options);

  let activeCount = 0;
  let abnormalCount = 0;
  let unreadCount = 0;
  const priorityThreads: EnvironmentThreadShell[] = [];

  for (const thread of sortedThreads) {
    const category = classifyProjectSession(thread, options);
    if (category === "running") {
      activeCount += 1;
      priorityThreads.push(thread);
    } else if (category === "abnormal") {
      abnormalCount += 1;
      priorityThreads.push(thread);
    } else if (category === "unread") {
      unreadCount += 1;
      priorityThreads.push(thread);
    }
  }

  const inlineThreads = priorityThreads.slice(0, maxInline);
  const hiddenPriorityCount = Math.max(0, priorityThreads.length - inlineThreads.length);
  const hasMoreSessions = sortedThreads.length > inlineThreads.length;

  return {
    sortedThreads,
    inlineThreads,
    activeCount,
    abnormalCount,
    unreadCount,
    priorityCount: priorityThreads.length,
    hiddenPriorityCount,
    hasMoreSessions,
  };
}

export function resolveProjectSessionDotClassName(
  thread: EnvironmentThreadShell,
  options?: { readonly now?: string },
): string {
  const category = classifyProjectSession(thread, options);
  if (category === "running") {
    return "bg-emerald-500";
  }
  if (category === "abnormal") {
    return "bg-[#e54826]";
  }
  if (category === "unread") {
    return "bg-sky-500";
  }
  return "bg-foreground-tertiary";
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
      pillClassName: "bg-[#e54826]/15",
      textClassName: "text-[#e54826]",
      dotClassName: "bg-[#e54826]",
    };
  }
  if (status === "input") {
    return {
      label: t("Input", "待输入"),
      pillClassName: "bg-[#e54826]/15",
      textClassName: "text-[#e54826]",
      dotClassName: "bg-[#e54826]",
    };
  }
  if (status === "request") {
    return {
      label: t("Request", "待处理"),
      pillClassName: "bg-[#e54826]/15",
      textClassName: "text-[#e54826]",
      dotClassName: "bg-[#e54826]",
    };
  }
  if (status === "working" || status === "waiting" || isProjectThreadActive(thread)) {
    const label =
      status === "working" && thread.goal?.status === "active"
        ? t("Goal", "目标")
        : status === "waiting"
          ? t("Waiting", "等待中")
          : t("Running", "运行中");
    return {
      label,
      pillClassName: "bg-emerald-500/15",
      textClassName: "text-emerald-500",
      dotClassName: "bg-emerald-500",
    };
  }
  if (status === "failed" || status === "limited") {
    return {
      label: status === "limited" ? t("Limited", "受限") : t("Failed", "失败"),
      pillClassName: "bg-[#e54826]/15",
      textClassName: "text-[#e54826]",
      dotClassName: "bg-[#e54826]",
    };
  }
  if (isProjectThreadUnread(thread, options)) {
    return {
      label: t("Unread", "未读"),
      pillClassName: "bg-sky-500/15",
      textClassName: "text-sky-500",
      dotClassName: "bg-sky-500",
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

export interface SessionStatusSummaryCounts {
  readonly activeCount: number;
  readonly abnormalCount: number;
  readonly unreadCount: number;
}

export function summarizeSessionStatusCounts(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options?: { readonly now?: string },
): SessionStatusSummaryCounts {
  let activeCount = 0;
  let abnormalCount = 0;
  let unreadCount = 0;

  for (const thread of threads) {
    const category = classifyProjectSession(thread, options);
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
