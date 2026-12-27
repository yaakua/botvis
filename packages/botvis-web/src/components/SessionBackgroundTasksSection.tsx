import {
  BookmarkPlusIcon,
  FolderGit2Icon,
  GlobeIcon,
  Loader2Icon,
  RotateCcwIcon,
  ScrollTextIcon,
  SparklesIcon,
  SquareIcon,
  TerminalIcon,
} from "lucide-react";
import type { ProjectInstance } from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { tickTextContent } from "~/lib/tickTextContent";

import { useBotvisText } from "../i18n.ts";
import { BreathingStatusDot } from "./StatusBadges.tsx";
import {
  formatSessionBackgroundElapsed,
  type SessionBackgroundTaskItem,
} from "./sessionBackgroundTasks.logic.ts";

export interface SessionBackgroundTasksSectionProps {
  readonly tasks: ReadonlyArray<SessionBackgroundTaskItem>;
  readonly projectsById?: ReadonlyMap<string, ProjectInstance> | undefined;
  readonly showProjectBadge?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly busyTaskId?: string | null | undefined;
  readonly focusedTaskId?: string | null | undefined;
  readonly onOpenLogs: (task: SessionBackgroundTaskItem) => void;
  readonly onStopTask: (task: SessionBackgroundTaskItem) => void | Promise<void>;
  readonly onRestartTask: (task: SessionBackgroundTaskItem) => void | Promise<void>;
  readonly onSaveAsQuickCommand?: ((task: SessionBackgroundTaskItem) => void) | undefined;
}

export function SessionBackgroundTasksSection({
  tasks,
  projectsById,
  showProjectBadge = false,
  compact = false,
  busyTaskId = null,
  focusedTaskId = null,
  onOpenLogs,
  onStopTask,
  onRestartTask,
  onSaveAsQuickCommand,
}: SessionBackgroundTasksSectionProps) {
  const t = useBotvisText();

  if (tasks.length === 0) {
    return null;
  }

  return (
    <section
      data-session-background-tasks=""
      aria-label={t("Session Background Tasks", "会话临时后台任务")}
      className="space-y-1.5 rounded-lg border border-dashed border-primary/40 bg-primary/[0.04] p-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <BreathingStatusDot
            className="size-1.5"
            dotClassName="bg-sky-500"
            haloClassName="bg-sky-500/45"
          />
          <span className="truncate text-[11px] font-semibold text-foreground">
            {t("Session Background Tasks", "会话临时后台任务")}
          </span>
          <Badge variant="info" size="sm" data-session-background-count={tasks.length}>
            {tasks.length}
          </Badge>
        </div>

        <span className="text-[10px] text-muted-foreground">
          {t("Auto-removed when stopped", "停止后自动消失")}
        </span>
      </div>

      <div className="space-y-1.5">
        {tasks.map((task) => {
          const isBusy = busyTaskId === task.id;
          const isFocused = focusedTaskId === task.id;
          const project =
            task.projectId && projectsById ? (projectsById.get(task.projectId) ?? null) : null;
          const projectLabel =
            project?.name ?? (task.kind === "provider" ? task.projectName : null);
          const isBotGlobal = task.kind === "managed" && task.scope === "bot";

          return (
            <div
              key={task.id}
              data-session-bg-task-id={task.id}
              data-session-bg-kind={task.kind}
              className={`rounded-md border px-2 py-1.5 transition-colors ${
                isFocused
                  ? "border-primary/60 bg-background shadow-2xs"
                  : "border-border/75 bg-background/90 hover:border-border"
              }`}
            >
              <div className="flex items-start justify-between gap-1.5">
                <button
                  type="button"
                  onClick={() => onOpenLogs(task)}
                  className="min-w-0 flex-1 text-left focus-visible:outline-none"
                >
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="truncate text-xs font-medium text-foreground">
                      {task.label}
                    </span>
                    <Badge variant="outline" size="sm">
                      {task.kind === "provider" ? (
                        <>
                          <SparklesIcon className="size-2.5 text-primary" />
                          {task.taskKind === "monitor"
                            ? t("Monitor", "监听")
                            : t("Session Temp", "会话临时")}
                        </>
                      ) : (
                        <>
                          <TerminalIcon className="size-2.5 text-primary" />
                          {t("Temp", "临时")}
                        </>
                      )}
                    </Badge>
                    {showProjectBadge && (isBotGlobal || projectLabel) ? (
                      <Badge variant="secondary" size="sm">
                        {isBotGlobal ? (
                          <>
                            <GlobeIcon className="size-2.5" />
                            {t("Bot", "Bot 全局")}
                          </>
                        ) : (
                          <>
                            <FolderGit2Icon className="size-2.5" />
                            {projectLabel}
                          </>
                        )}
                      </Badge>
                    ) : null}
                  </div>
                </button>

                <div className="flex shrink-0 items-center gap-1">
                  {task.startedAt ? (
                    <span
                      ref={tickTextContent(
                        (nowMs) => formatSessionBackgroundElapsed(task.startedAt, nowMs),
                        true,
                      )}
                      className="font-mono text-[10px] tabular-nums text-muted-foreground"
                    />
                  ) : null}

                  <div className="flex items-center gap-0.5">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label={t(`View logs for ${task.label}`, `查看 ${task.label} 日志`)}
                            onClick={() => onOpenLogs(task)}
                          />
                        }
                      >
                        <ScrollTextIcon className="size-3" />
                      </TooltipTrigger>
                      <TooltipPopup side="top">{t("View logs", "查看日志")}</TooltipPopup>
                    </Tooltip>

                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label={t(`Restart ${task.label}`, `重启 ${task.label}`)}
                            disabled={isBusy}
                            onClick={() => void onRestartTask(task)}
                          />
                        }
                      >
                        {isBusy ? (
                          <Loader2Icon className="size-3 animate-spin" />
                        ) : (
                          <RotateCcwIcon className="size-3" />
                        )}
                      </TooltipTrigger>
                      <TooltipPopup side="top">{t("Restart", "重启")}</TooltipPopup>
                    </Tooltip>

                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            type="button"
                            size="micro"
                            variant="destructive-outline"
                            aria-label={t(`Stop ${task.label}`, `停止 ${task.label}`)}
                            disabled={isBusy}
                            onClick={() => void onStopTask(task)}
                          />
                        }
                      >
                        <SquareIcon className="size-2.5 fill-current" />
                        {!compact ? <span>{t("Stop", "停止")}</span> : null}
                      </TooltipTrigger>
                      <TooltipPopup side="top">
                        {t("Stop background task", "停止后台任务")}
                      </TooltipPopup>
                    </Tooltip>

                    {onSaveAsQuickCommand && task.command ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label={t(
                                `Save ${task.label} as quick command`,
                                `保存 ${task.label} 为快捷命令`,
                              )}
                              onClick={() => onSaveAsQuickCommand(task)}
                            />
                          }
                        >
                          <BookmarkPlusIcon className="size-3" />
                        </TooltipTrigger>
                        <TooltipPopup side="top">
                          {t("Save as Quick Command", "保存为快捷命令")}
                        </TooltipPopup>
                      </Tooltip>
                    ) : null}
                  </div>
                </div>
              </div>

              {task.command ? (
                <div className="mt-1 truncate rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                  $ {task.command}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
