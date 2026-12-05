import { useMemo, useState } from "react";
import {
  ExternalLinkIcon,
  ListTodoIcon,
  Loader2Icon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
} from "lucide-react";
import type { InboxTask, ProjectInstance } from "@botvis/contracts";

import { Button } from "~/components/ui/button";
import { useBotvisText } from "../i18n.ts";
import { formatRelativeTime } from "../sorting.ts";
import { TaskStatusBadge } from "./StatusBadges.tsx";

export const RECENT_FINISHED_TASKS_LIMIT = 5;

export type TaskSessionTarget =
  | { readonly kind: "conversation"; readonly conversationId: string }
  | { readonly kind: "thread"; readonly threadId: string };

export function extractTaskThreadId(task: InboxTask | undefined | null): string | null {
  const raw = task?.metadata?.threadId;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

export function extractTaskConversationId(task: InboxTask | undefined | null): string | null {
  const raw = task?.metadata?.targetConversationId;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

export function extractTaskSessionTarget(
  task: InboxTask | undefined | null,
): TaskSessionTarget | null {
  const conversationId = extractTaskConversationId(task);
  if (conversationId) {
    return { kind: "conversation", conversationId };
  }
  const threadId = extractTaskThreadId(task);
  if (threadId) {
    return { kind: "thread", threadId };
  }
  return null;
}

export interface BotTaskStatusSummary {
  readonly runningCount: number;
  readonly needsConfirmCount: number;
  readonly completedCount: number;
  readonly inProgressTasks: ReadonlyArray<InboxTask>;
  readonly recentFinishedTasks: ReadonlyArray<InboxTask>;
  readonly hiddenFinishedCount: number;
}

export function partitionBotTasksForStatusBar(
  tasks: ReadonlyArray<InboxTask>,
  pendingProposalCount = 0,
  recentFinishedLimit = RECENT_FINISHED_TASKS_LIMIT,
): BotTaskStatusSummary {
  const sorted = [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const needsConfirmTasks: InboxTask[] = [];
  const runningTasks: InboxTask[] = [];
  const finishedTasks: InboxTask[] = [];
  let completedCount = 0;

  for (const task of sorted) {
    if (task.status === "needs_user" || task.status === "approval") {
      needsConfirmTasks.push(task);
    } else if (
      task.status === "in_progress" ||
      task.status === "queued" ||
      task.status === "to_verify" ||
      task.status === "blocked"
    ) {
      runningTasks.push(task);
    } else {
      if (task.status === "done") completedCount += 1;
      finishedTasks.push(task);
    }
  }

  const inProgressTasks = [...needsConfirmTasks, ...runningTasks];
  const recentFinishedTasks = finishedTasks.slice(0, recentFinishedLimit);

  return {
    runningCount: runningTasks.length,
    needsConfirmCount: needsConfirmTasks.length + pendingProposalCount,
    completedCount,
    inProgressTasks,
    recentFinishedTasks,
    hiddenFinishedCount: Math.max(0, finishedTasks.length - recentFinishedTasks.length),
  };
}

interface BotTaskStatusBarProps {
  readonly botTasks: ReadonlyArray<InboxTask>;
  readonly projectsById: ReadonlyMap<string, ProjectInstance>;
  readonly pendingProposalCount: number;
  readonly currentConversationId?: string | null | undefined;
  readonly onOpenSession: (target: TaskSessionTarget) => void;
  readonly onOpenTaskDetail: (taskId: string) => void;
  readonly onOpenAllTasks?: () => void;
}

export function BotTaskStatusBar({
  botTasks,
  projectsById,
  pendingProposalCount,
  currentConversationId,
  onOpenSession,
  onOpenTaskDetail,
  onOpenAllTasks,
}: BotTaskStatusBarProps) {
  const t = useBotvisText();
  const [collapsed, setCollapsed] = useState(false);

  const summary = useMemo(
    () => partitionBotTasksForStatusBar(botTasks, pendingProposalCount),
    [botTasks, pendingProposalCount],
  );

  if (collapsed) {
    return (
      <aside
        className="flex w-11 shrink-0 flex-col items-center gap-2.5 border-l border-border/70 bg-card/30 py-3"
        data-botvis-task-status-bar=""
        data-collapsed="true"
      >
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={t("Expand bot tasks panel", "展开关联任务面板")}
          onClick={() => setCollapsed(false)}
        >
          <PanelRightOpenIcon className="size-3.5" />
        </Button>

        {summary.runningCount > 0 ? (
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            aria-label={t(`${summary.runningCount} running`, `运行中 ${summary.runningCount}`)}
            className="flex size-7 items-center justify-center rounded-md border border-primary/30 bg-primary/10 font-mono text-[11px] font-semibold tabular-nums text-primary"
          >
            {summary.runningCount}
          </button>
        ) : null}

        {summary.needsConfirmCount > 0 ? (
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            aria-label={t(
              `${summary.needsConfirmCount} pending`,
              `待确认 ${summary.needsConfirmCount}`,
            )}
            className="flex size-7 items-center justify-center rounded-md border border-warning/40 bg-warning/15 font-mono text-[11px] font-semibold tabular-nums text-warning-foreground"
          >
            {summary.needsConfirmCount}
          </button>
        ) : null}

        {summary.completedCount > 0 ? (
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            aria-label={t(
              `${summary.completedCount} completed`,
              `已完成 ${summary.completedCount}`,
            )}
            className="flex size-7 items-center justify-center rounded-md border border-border/70 bg-muted/40 font-mono text-[11px] tabular-nums text-muted-foreground"
          >
            {summary.completedCount}
          </button>
        ) : null}
      </aside>
    );
  }

  const renderTaskCard = (task: InboxTask) => {
    const sessionTarget = extractTaskSessionTarget(task);
    const isCurrentConversation =
      sessionTarget?.kind === "conversation" &&
      Boolean(currentConversationId) &&
      sessionTarget.conversationId === currentConversationId;
    const projectName = task.primaryProjectId
      ? projectsById.get(task.primaryProjectId)?.name
      : null;
    const rawTargetCount = task.metadata?.targetCount;
    const scopeLabel =
      projectName ??
      (typeof rawTargetCount === "number" && rawTargetCount > 1
        ? t(`${rawTargetCount} projects`, `${rawTargetCount} 个项目`)
        : task.scope);

    return (
      <div
        key={task.id}
        className="space-y-1.5 rounded-lg border border-border/70 bg-background/80 p-2.5 text-xs"
      >
        <div className="flex items-start justify-between gap-1.5">
          <span className="line-clamp-2 min-w-0 flex-1 font-medium leading-snug text-foreground">
            {task.title}
          </span>
          <TaskStatusBadge status={task.status} />
        </div>

        <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-muted-foreground">
          <span className="truncate">{scopeLabel}</span>
          <span className="shrink-0 tabular-nums">{formatRelativeTime(task.updatedAt)}</span>
        </div>

        <div className="flex items-center gap-1.5 pt-0.5">
          {sessionTarget && !isCurrentConversation ? (
            <Button
              type="button"
              size="xs"
              variant="default"
              onClick={() => onOpenSession(sessionTarget)}
            >
              <ExternalLinkIcon className="size-3" />
              {t("Open Session", "进入会话")}
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => onOpenTaskDetail(task.id)}
          >
            {t("Details", "详情")}
          </Button>
        </div>
      </div>
    );
  };

  return (
    <aside
      className="hidden w-72 shrink-0 flex-col border-l border-border/70 bg-card/30 lg:flex xl:w-80"
      data-botvis-task-status-bar=""
    >
      {/* Fixed Header + Live Counters */}
      <div className="shrink-0 space-y-2.5 border-b border-border/70 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <ListTodoIcon className="size-3.5 text-muted-foreground" />
            <span>{t("Bot Tasks", "关联任务")}</span>
          </div>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t("Collapse bot tasks panel", "收起关联任务面板")}
            onClick={() => setCollapsed(true)}
          >
            <PanelRightCloseIcon className="size-3.5" />
          </Button>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <div
            className={`rounded-lg border px-2 py-1.5 ${
              summary.runningCount > 0
                ? "border-primary/35 bg-primary/8"
                : "border-border/70 bg-background/60"
            }`}
          >
            <div className="flex items-center gap-1 text-[10.5px] text-muted-foreground">
              {summary.runningCount > 0 ? (
                <Loader2Icon className="size-2.5 animate-spin text-primary" />
              ) : null}
              <span>{t("Running", "运行中")}</span>
            </div>
            <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
              {summary.runningCount}
            </div>
          </div>

          <div
            className={`rounded-lg border px-2 py-1.5 ${
              summary.needsConfirmCount > 0
                ? "border-warning/40 bg-warning/10"
                : "border-border/70 bg-background/60"
            }`}
          >
            <div className="text-[10.5px] text-muted-foreground">{t("Pending", "待确认")}</div>
            <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
              {summary.needsConfirmCount}
            </div>
          </div>

          <div className="rounded-lg border border-border/70 bg-background/60 px-2 py-1.5">
            <div className="text-[10.5px] text-muted-foreground">{t("Done", "已完成")}</div>
            <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
              {summary.completedCount}
            </div>
          </div>
        </div>
      </div>

      {/* Scrollable Task Lists */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {summary.inProgressTasks.length > 0 ? (
          <div className="space-y-2">
            <div className="text-[11px] font-medium text-muted-foreground">
              {t(
                `In Progress & Pending (${summary.inProgressTasks.length})`,
                `处理中与待确认（全部 ${summary.inProgressTasks.length}）`,
              )}
            </div>
            <div className="space-y-1.5">{summary.inProgressTasks.map(renderTaskCard)}</div>
          </div>
        ) : null}

        {summary.recentFinishedTasks.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground">
              <span>
                {t(
                  `Recent Finished (${summary.recentFinishedTasks.length})`,
                  `最近已完成（${summary.recentFinishedTasks.length}）`,
                )}
              </span>
              {summary.hiddenFinishedCount > 0 && onOpenAllTasks ? (
                <button
                  type="button"
                  onClick={onOpenAllTasks}
                  className="text-[11px] text-primary hover:underline"
                >
                  {t(`All (+${summary.hiddenFinishedCount})`, `全部 (+${summary.hiddenFinishedCount})`)}
                </button>
              ) : null}
            </div>
            <div className="space-y-1.5">{summary.recentFinishedTasks.map(renderTaskCard)}</div>
          </div>
        ) : null}

        {summary.inProgressTasks.length === 0 && summary.recentFinishedTasks.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border/80 px-3 py-5 text-center text-xs leading-relaxed text-muted-foreground">
            {pendingProposalCount > 0
              ? t(
                  "Waiting for your project confirmation in the chat.",
                  "有待确认的项目操作，确认后会在此实时显示进度。",
                )
              : t(
                  "No linked project tasks yet. Tasks dispatched by this Bot will appear here in real time.",
                  "暂无关联项目任务。由该 Bot 派发的项目会话任务会在此实时更新。",
                )}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
