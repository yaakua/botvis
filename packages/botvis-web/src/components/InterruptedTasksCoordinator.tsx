import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { BotIcon, ExternalLinkIcon, FolderGit2Icon, RotateCcwIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { toastManager } from "~/components/ui/toast";
import { usePrimarySettings } from "~/hooks/useSettings";
import { newMessageId } from "~/lib/utils";
import { useProjects, useVisibleThreadShells } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "~/types";

import {
  selectBotvisBot,
  selectBotvisConversation,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { extractConversationIdFromHostThreadId } from "../scheduledTasksAdapter.ts";
import {
  buildInterruptedTaskRestartPayload,
  buildRunningTasksState,
  reconcileInterruptedTasks,
  type RecoverableInterruptedTask,
} from "./InterruptedTasksCoordinator.logic.ts";

export function InterruptedTasksCoordinator() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const t = useBotvisText();
  const threads = useVisibleThreadShells(true);
  const projects = useProjects();
  const { conversations } = useBotvisStore();
  const primarySettings = usePrimarySettings();
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });

  const promptEnabled = primarySettings.promptInterruptedTasksOnRestart;

  const runningTasksState = useMemo(
    () =>
      buildRunningTasksState({
        threads,
        projects,
        conversations,
        confirmQuitWithRunningTasks: promptEnabled,
        t,
      }),
    [threads, projects, conversations, promptEnabled, t],
  );

  const lastSentRef = useRef<string | null>(null);

  // Sync live running tasks and quit-confirmation preference to the native Wails desktop shell.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes active running tasks summary to the native desktop shell for quit confirmation and restart recovery
  useEffect(() => {
    const setRunningTasksState = window.desktopBridge?.setRunningTasksState;
    if (!setRunningTasksState) return;
    const serialized = JSON.stringify(runningTasksState);
    if (lastSentRef.current === serialized) return;
    lastSentRef.current = serialized;
    void setRunningTasksState(runningTasksState).catch(() => undefined);
  }, [runningTasksState]);

  // In non-desktop browser tabs, warn before closing when tasks are running and confirmation is enabled.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers browser beforeunload confirmation when running outside the native desktop shell
  useEffect(() => {
    if (typeof window === "undefined" || window.desktopBridge?.setRunningTasksState) {
      return;
    }
    if (!promptEnabled || runningTasksState.tasks.length === 0) {
      return;
    }
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [promptEnabled, runningTasksState.tasks.length]);

  const [recoverableTasks, setRecoverableTasks] = useState<
    ReadonlyArray<RecoverableInterruptedTask>
  >([]);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [modalOpen, setModalOpen] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const checkedOnLaunchRef = useRef(false);

  // Check for interrupted tasks saved before the previous force-quit once threads are hydrated.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted interrupted tasks once on launch after thread shells hydrate
  useEffect(() => {
    if (checkedOnLaunchRef.current) return;
    if (threads.length === 0) return;
    const getInterruptedTasks = window.desktopBridge?.getInterruptedTasks;
    if (!getInterruptedTasks) {
      checkedOnLaunchRef.current = true;
      return;
    }

    checkedOnLaunchRef.current = true;
    let cancelled = false;
    void (async () => {
      const snapshot = await getInterruptedTasks().catch(() => null);
      if (cancelled || !snapshot || snapshot.tasks.length === 0) {
        return;
      }
      if (!promptEnabled) {
        await window.desktopBridge?.clearInterruptedTasks?.().catch(() => undefined);
        return;
      }
      const nextRecoverable = reconcileInterruptedTasks({
        savedTasks: snapshot.tasks,
        interruptedAt: snapshot.interruptedAt,
        threads,
        projects,
        conversations,
        botSubtitle: t("Bot conversation", "Bot 对话"),
      });
      if (cancelled) return;
      if (nextRecoverable.length === 0) {
        await window.desktopBridge?.clearInterruptedTasks?.().catch(() => undefined);
        return;
      }
      setRecoverableTasks(nextRecoverable);
      setSelectedKeys(new Set(nextRecoverable.map((task) => task.key)));
      setModalOpen(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [conversations, projects, promptEnabled, t, threads]);

  const clearPersistedAndClose = () => {
    setModalOpen(false);
    setRecoverableTasks([]);
    setSelectedKeys(new Set());
    void window.desktopBridge?.clearInterruptedTasks?.().catch(() => undefined);
  };

  const toggleTask = (key: string, checked: boolean) => {
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  };

  const allSelected =
    recoverableTasks.length > 0 && selectedKeys.size === recoverableTasks.length;

  const toggleAll = () => {
    if (allSelected) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(recoverableTasks.map((task) => task.key)));
    }
  };

  const openTask = (task: RecoverableInterruptedTask) => {
    const conversationId =
      task.conversationId ?? extractConversationIdFromHostThreadId(task.threadId) ?? undefined;
    const resolvedBotId =
      task.botId ??
      (conversationId
        ? conversations.find((conv) => conv.id === conversationId)?.botId ?? undefined
        : undefined);
    if (task.kind === "bot" && resolvedBotId) {
      selectBotvisBot(resolvedBotId);
      if (conversationId) {
        selectBotvisConversation(resolvedBotId, conversationId);
      }
      if (pathname !== "/botvis") {
        void navigate({ to: "/$", params: { _splat: "botvis" } });
      }
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: {
        environmentId: task.environmentId as EnvironmentId,
        threadId: task.threadId as ThreadId,
      },
    });
  };

  const handleRestartSelected = async () => {
    const selected = recoverableTasks.filter((task) => selectedKeys.has(task.key));
    if (selected.length === 0 || restarting) return;

    const continuePrompt = t("Continue where you left off.", "继续之前未完成的任务。");
    setRestarting(true);
    let succeeded = 0;
    let failed = 0;
    const succeededKeys = new Set<string>();
    try {
      for (const task of selected) {
        const dispatchRestart = async (manualContinuationRunId: string | null) => {
          const payload = buildInterruptedTaskRestartPayload(
            {
              threadId: task.threadId,
              manualContinuationRunId,
              runtimeMode: task.runtimeMode,
            },
            continuePrompt,
          );
          return startThreadTurn({
            environmentId: task.environmentId as EnvironmentId,
            input: {
              threadId: payload.threadId as ThreadId,
              ...(payload.manualContinuationOfRunId
                ? { manualContinuationOfRunId: payload.manualContinuationOfRunId as RunId }
                : {}),
              message: {
                messageId: newMessageId(),
                role: "user",
                text: payload.text,
                attachments: [],
              },
              runtimeMode: payload.runtimeMode,
              interactionMode: DEFAULT_INTERACTION_MODE,
              dispatchMode: "start",
            },
          });
        };

        let result = await dispatchRestart(task.manualContinuationRunId);
        if (result._tag === "Failure" && task.manualContinuationRunId !== null) {
          result = await dispatchRestart(null);
        }
        if (result._tag === "Success") {
          succeeded += 1;
          succeededKeys.add(task.key);
        } else {
          failed += 1;
        }
      }
      if (failed === 0) {
        clearPersistedAndClose();
      } else {
        setRecoverableTasks((current) => current.filter((task) => !succeededKeys.has(task.key)));
        setSelectedKeys((current) => {
          const next = new Set(current);
          for (const key of succeededKeys) {
            next.delete(key);
          }
          return next;
        });
      }
      if (succeeded > 0 && failed === 0) {
        toastManager.add({
          type: "success",
          title: t(
            `Restarted ${succeeded} interrupted ${succeeded === 1 ? "task" : "tasks"}`,
            `已重新启动 ${succeeded} 个中断任务`,
          ),
        });
      } else if (succeeded > 0 && failed > 0) {
        toastManager.add({
          type: "warning",
          title: t(
            `Restarted ${succeeded} tasks; ${failed} failed to restart`,
            `已重启 ${succeeded} 个任务，另有 ${failed} 个重启失败`,
          ),
        });
      } else if (failed > 0) {
        toastManager.add({
          type: "error",
          title: t("Failed to restart selected tasks", "重新启动所选任务失败"),
        });
      }
    } finally {
      setRestarting(false);
    }
  };

  if (!modalOpen || recoverableTasks.length === 0) {
    return null;
  }

  const selectedCount = selectedKeys.size;

  return (
    <Dialog
      open={modalOpen}
      onOpenChange={(open) => {
        if (!open && !restarting) {
          clearPersistedAndClose();
        }
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RotateCcwIcon className="size-4 text-primary" />
            <span>{t("Restore interrupted tasks", "恢复上次中断的任务")}</span>
          </DialogTitle>
          <DialogDescription>
            {t(
              "These tasks were still running when Botvis quit. Select the ones you want to restart.",
              "上次退出时以下任务仍在运行，请勾选需要重新启动的任务。",
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="space-y-3">
          {recoverableTasks.length > 1 ? (
            <div className="flex items-center justify-between border-b border-border/60 pb-2 text-xs text-muted-foreground">
              <span>
                {t(
                  `${selectedCount} of ${recoverableTasks.length} selected`,
                  `已选择 ${selectedCount} / ${recoverableTasks.length} 个任务`,
                )}
              </span>
              <button
                type="button"
                className="font-medium text-foreground hover:underline"
                disabled={restarting}
                onClick={toggleAll}
              >
                {allSelected ? t("Deselect all", "取消全选") : t("Select all", "全选")}
              </button>
            </div>
          ) : null}

          <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
            {recoverableTasks.map((task) => {
              const checked = selectedKeys.has(task.key);
              return (
                <div
                  key={task.key}
                  className="flex items-center gap-3 rounded-lg border border-border/70 bg-muted/25 px-3 py-2.5 transition-colors hover:bg-muted/45"
                >
                  <Checkbox
                    checked={checked}
                    disabled={restarting}
                    aria-label={task.title}
                    onCheckedChange={(nextChecked) => toggleTask(task.key, Boolean(nextChecked))}
                  />
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    {task.kind === "bot" ? (
                      <BotIcon className="size-4 shrink-0 text-muted-foreground" />
                    ) : (
                      <FolderGit2Icon className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-foreground">
                        {task.title}
                      </div>
                      {task.subtitle ? (
                        <div className="mt-0.5 flex items-center gap-1.5">
                          <Badge variant="outline" size="sm" className="max-w-full truncate">
                            {task.subtitle}
                          </Badge>
                        </div>
                      ) : null}
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={restarting}
                    onClick={() => openTask(task)}
                    title={t("Open conversation", "打开查看")}
                  >
                    <ExternalLinkIcon className="size-3.5" />
                  </Button>
                </div>
              );
            })}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={restarting}
            onClick={clearPersistedAndClose}
          >
            {t("Dismiss", "暂不重启")}
          </Button>
          <Button
            type="button"
            disabled={selectedCount === 0 || restarting}
            onClick={() => void handleRestartSelected()}
          >
            {restarting
              ? t("Restarting...", "正在重启...")
              : t(
                  `Restart selected (${selectedCount})`,
                  `重启所选任务 (${selectedCount})`,
                )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
