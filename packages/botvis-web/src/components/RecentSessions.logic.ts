import type { AllBotSessionItem } from "./BotAllSessionsDialog.logic.ts";
import type { SidebarTaskRunItem } from "./BotvisTasksSidebarSection.logic.ts";

export interface MarkAllUnreadSessionsPlan {
  readonly count: number;
  readonly botReads: ReadonlyArray<{
    readonly botId: string;
    readonly readAt: string;
  }>;
  readonly threadVisits: ReadonlyArray<{
    readonly environmentId: string;
    readonly threadId: string;
    readonly visitedAt: string;
  }>;
  readonly taskRuns: ReadonlyArray<SidebarTaskRunItem>;
}

function resolveLaterIso(
  nowMs: number,
  ...candidates: ReadonlyArray<string | null | undefined>
): string {
  let maxMs = nowMs;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const parsed = Date.parse(candidate);
    if (Number.isFinite(parsed) && parsed > maxMs) {
      maxMs = parsed;
    }
  }
  return new Date(maxMs).toISOString();
}

/**
 * Builds an idempotent read plan for all unread-only (`status === "unread"`) recent sessions.
 * Actionable `attention` items (pending approvals, input, or confirmations) and active
 * `running` / `waiting` items are deliberately preserved.
 */
export function buildMarkAllUnreadSessionsPlan(
  unreadItems: ReadonlyArray<AllBotSessionItem>,
  nowMs: number = Date.now(),
): MarkAllUnreadSessionsPlan {
  const botReadAtById = new Map<string, string>();
  const threadVisitByKey = new Map<
    string,
    { readonly environmentId: string; readonly threadId: string; readonly visitedAt: string }
  >();
  const taskRunByKey = new Map<string, SidebarTaskRunItem>();
  let count = 0;

  for (const item of unreadItems) {
    if (item.status !== "unread") continue;
    count += 1;

    const readAt = resolveLaterIso(
      nowMs,
      item.lastActivityAt,
      item.bot?.lastCompletedAt,
      item.thread?.latestRun?.completedAt,
      item.thread?.updatedAt,
    );

    if (item.botId) {
      const prev = botReadAtById.get(item.botId);
      botReadAtById.set(item.botId, resolveLaterIso(nowMs, prev, readAt));
    }

    if (item.thread) {
      const key = `${item.thread.environmentId}:${item.thread.id}`;
      const prev = threadVisitByKey.get(key);
      threadVisitByKey.set(key, {
        environmentId: item.thread.environmentId,
        threadId: item.thread.id,
        visitedAt: resolveLaterIso(nowMs, prev?.visitedAt, readAt),
      });
    }

    if (item.taskRun && !taskRunByKey.has(item.taskRun.key)) {
      taskRunByKey.set(item.taskRun.key, item.taskRun);
    }
  }

  return {
    count,
    botReads: Array.from(botReadAtById, ([botId, readAt]) => ({ botId, readAt })),
    threadVisits: Array.from(threadVisitByKey.values()),
    taskRuns: Array.from(taskRunByKey.values()),
  };
}
