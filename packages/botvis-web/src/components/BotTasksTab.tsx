import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRightIcon, ExternalLinkIcon, ListTodoIcon, RefreshCwIcon } from "lucide-react";
import type { Conversation, InboxTask, ProjectInstance } from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  makeBotSessionNavKey,
  makeThreadSessionNavKey,
  pushSessionNavOrigin,
} from "~/state/sessionNavStack";

import type { BotRosterItem } from "../api.ts";
import {
  openBotvisTaskDrawer,
  setBotvisWorkspaceMode,
  useBotvisApi,
  useBotvisEnvironment,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { formatRelativeTime, sortInboxTasks } from "../sorting.ts";
import { extractTaskSessionTarget } from "./BotTaskStatusBar.tsx";
import { BotvisProjectIdentity } from "./BotvisProjectIdentity.tsx";
import { TaskStatusBadge } from "./StatusBadges.tsx";

type TaskFilter = "all" | "active" | "needs_action" | "done";

export interface BotTasksTabProps {
  readonly bot: BotRosterItem;
  readonly tasks: ReadonlyArray<InboxTask>;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly onOpenConversation?: (conversationId: string) => void;
}

export function BotTasksTab({
  bot,
  tasks,
  conversations,
  projects,
  onOpenConversation,
}: BotTasksTabProps) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const navigate = useNavigate();
  const primaryEnvironment = useBotvisEnvironment();

  const [activityTaskIds, setActivityTaskIds] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<TaskFilter>(() =>
    bot.needsAction > 0 ? "needs_action" : "all",
  );
  const [loading, setLoading] = useState(true);

  const loadActivity = useCallback(async () => {
    setLoading(true);
    try {
      const activity = await api.getBotActivity(bot.id);
      setActivityTaskIds(new Set(activity.tasks.map((task) => task.id)));
    } catch {
      // Fall back to direct task/conversation association.
    } finally {
      setLoading(false);
    }
  }, [api, bot.id]);

  useBotvisRefreshEffect(loadActivity);

  const botConversationIds = useMemo(
    () => new Set(conversations.filter((conv) => conv.botId === bot.id).map((conv) => conv.id)),
    [bot.id, conversations],
  );

  const projectMap = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );

  const botTasks = useMemo(() => {
    const matched = tasks.filter(
      (task) =>
        task.assignedBotId === bot.id ||
        (task.sourceConversationId !== null &&
          task.sourceConversationId !== undefined &&
          botConversationIds.has(task.sourceConversationId)) ||
        activityTaskIds.has(task.id),
    );
    return sortInboxTasks(matched);
  }, [activityTaskIds, bot.id, botConversationIds, tasks]);

  const filteredTasks = useMemo(() => {
    switch (filter) {
      case "active":
        return botTasks.filter((task) => task.status !== "done" && task.status !== "cancelled");
      case "needs_action":
        return botTasks.filter((task) => task.needsAction);
      case "done":
        return botTasks.filter((task) => task.status === "done" || task.status === "cancelled");
      default:
        return botTasks;
    }
  }, [botTasks, filter]);

  const activeCount = useMemo(
    () => botTasks.filter((task) => task.status !== "done" && task.status !== "cancelled").length,
    [botTasks],
  );
  const needsActionCount = useMemo(
    () => botTasks.filter((task) => task.needsAction).length,
    [botTasks],
  );

  return (
    <div className="space-y-4 p-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-background p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "all", label: t(`All (${botTasks.length})`, `全部 (${botTasks.length})`) },
              { id: "active", label: t(`Active (${activeCount})`, `进行中 (${activeCount})`) },
              {
                id: "needs_action",
                label: t(`Needs Action (${needsActionCount})`, `待处理 (${needsActionCount})`),
              },
              { id: "done", label: t("Completed", "已完成") },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className={`rounded-md px-2.5 py-1 text-xs transition-colors ${
                filter === item.id
                  ? "bg-accent font-medium text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <Button size="xs" variant="outline" onClick={() => setBotvisWorkspaceMode("tasks")}>
            {t("All Tasks", "查看全部任务")}
            <ArrowUpRightIcon className="size-3.5" />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t("Refresh", "刷新")}
            disabled={loading}
            onClick={() => void loadActivity()}
          >
            <RefreshCwIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      {filteredTasks.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border py-12 text-center text-muted-foreground">
          <ListTodoIcon className="size-6 opacity-60" />
          <p className="text-xs">
            {botTasks.length === 0
              ? t(
                  `No tasks assigned to ${bot.name} yet. Chat with ${bot.name} or dispatch across projects to create tasks.`,
                  `${bot.name} 暂无关联任务。在对话中发送指令或批量派发项目后，任务会显示在这里。`,
                )
              : t("No tasks match the current filter.", "当前筛选条件下没有任务。")}
          </p>
        </div>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-background">
          {filteredTasks.map((task) => {
            const linkedProjects = task.linkedProjectIds
              .map((projectId) => projectMap.get(projectId))
              .filter((project): project is ProjectInstance => Boolean(project));
            const sessionTarget = extractTaskSessionTarget(task);
            const canOpenSession =
              sessionTarget !== null &&
              (sessionTarget.kind === "conversation"
                ? Boolean(onOpenConversation)
                : Boolean(primaryEnvironment?.environmentId));
            return (
              <div
                key={task.id}
                className="flex w-full items-start justify-between gap-3 px-4 py-3 transition-colors hover:bg-accent/40"
              >
                <button
                  type="button"
                  onClick={() => openBotvisTaskDrawer(task.id)}
                  className="min-w-0 flex-1 space-y-1 text-left"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-[13px] font-medium text-foreground">
                      {task.title}
                    </span>
                    <TaskStatusBadge status={task.status} />
                    {task.needsAction ? (
                      <Badge size="sm" variant="warning">
                        {t("Action Needed", "待确认")}
                      </Badge>
                    ) : null}
                  </div>
                  {task.description ? (
                    <p className="line-clamp-1 text-[11px] text-muted-foreground">
                      {task.description}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                    <span>{task.id}</span>
                    {linkedProjects.map((proj) => (
                      <BotvisProjectIdentity
                        key={proj.id}
                        project={proj}
                        maxTags={2}
                        iconClassName="size-3 shrink-0"
                        nameClassName="text-[11px] text-muted-foreground"
                      />
                    ))}
                    <span>· {formatRelativeTime(task.updatedAt)}</span>
                  </div>
                </button>
                {canOpenSession && sessionTarget ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const origin = {
                        kind: "bot" as const,
                        botId: bot.id,
                        conversationId: conversations[0]?.id ?? null,
                        title: bot.name,
                        ownerKind: "bot" as const,
                        ownerLabel: bot.name,
                      };
                      if (sessionTarget.kind === "conversation") {
                        pushSessionNavOrigin(
                          origin,
                          makeBotSessionNavKey(bot.id, sessionTarget.conversationId),
                        );
                        onOpenConversation?.(sessionTarget.conversationId);
                        return;
                      }
                      if (!primaryEnvironment?.environmentId) return;
                      pushSessionNavOrigin(
                        origin,
                        makeThreadSessionNavKey(
                          primaryEnvironment.environmentId,
                          sessionTarget.threadId,
                        ),
                      );
                      void navigate({
                        to: "/$environmentId/$threadId",
                        params: {
                          environmentId: primaryEnvironment.environmentId,
                          threadId: sessionTarget.threadId,
                        },
                      });
                    }}
                  >
                    <ExternalLinkIcon className="size-3" />
                    {t("Open Session", "进入会话")}
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
