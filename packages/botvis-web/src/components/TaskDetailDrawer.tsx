import { useCallback, useState } from "react";
import { ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftRightIcon,
  ArrowUpRightIcon,
  CheckCheckIcon,
  CheckCircle2Icon,
  CheckIcon,
  ExternalLinkIcon,
  FolderGit2Icon,
  GitBranchIcon,
  LightbulbIcon,
  MessageSquarePlusIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  SparklesIcon,
  SquareIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import type { HandoffRecord, InboxProposalDecision } from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { SessionErrorBoundary } from "~/components/SessionErrorBoundary";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";

import type { TaskDetailResponse } from "../api.ts";
import { isPendingInboxProposal, readInboxProposal } from "../contracts.ts";
import {
  bumpBotvisEventVersion,
  closeBotvisTaskDrawer,
  openBotvisHandoffModal,
  openBotvisTaskDrawer,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
  setBotvisWorkspaceMode,
  startBotvisNewChatWithPromptDraft,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { formatRelativeTime, formatShortTimestamp } from "../sorting.ts";
import {
  abandonTask,
  canAbandonTask,
  canDismissTaskAttention,
  canRetryTask,
  dismissTasksAttention,
  retryTask,
} from "../taskActions.ts";
import { extractTaskSessionTarget } from "./BotTaskStatusBar.tsx";
import { resolveTaskTargetBotId } from "./BotvisThreadIntegration.logic.ts";
import {
  ApprovalStatusBadge,
  RiskLevelBadge,
  RunStatusBadge,
  TaskStatusBadge,
} from "./StatusBadges.tsx";

export function TaskDetailDrawer() {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const environmentId = useBotvisEnvironmentId();
  const t = useBotvisText();
  const { activeTaskId } = useBotvisStore();
  const [detail, setDetail] = useState<TaskDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [selectedHandoffId, setSelectedHandoffId] = useState<string | null>(null);
  const [proposalNoteOpen, setProposalNoteOpen] = useState(false);
  const [proposalNote, setProposalNote] = useState("");
  const [dispatchedNotice, setDispatchedNotice] = useState<{
    readonly sourceTaskId: string;
    readonly botId: string | null;
    readonly conversationId: string | null;
    readonly threadId: string | null;
    readonly taskId: string | null;
  } | null>(null);

  const loadDetail = useCallback(async () => {
    if (!activeTaskId) {
      setDetail(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await api.getTaskDetail(activeTaskId);
      setDetail(next);
      setSelectedHandoffId((prev) =>
        prev && next.handoffs.some((h) => h.id === prev) ? prev : (next.handoffs[0]?.id ?? null),
      );
      if (next.task.status === "failed" && canDismissTaskAttention(next.task)) {
        void dismissTasksAttention(api, [activeTaskId], "viewed_failed_task")
          .then(() => {
            setDetail((current) =>
              current && current.task.id === activeTaskId
                ? {
                    ...current,
                    task: { ...current.task, needsAction: false, isRead: true },
                  }
                : current,
            );
            bumpBotvisEventVersion();
          })
          .catch(() => undefined);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to load task details", "加载任务详情失败"),
      );
    } finally {
      setLoading(false);
    }
  }, [activeTaskId, api, t]);

  useBotvisRefreshEffect(loadDetail);

  const handleMarkRead = async () => {
    if (!activeTaskId) return;
    setBusyAction("mark-read");
    setError(null);
    try {
      await api.markTasksRead([activeTaskId]);
      bumpBotvisEventVersion();
      await loadDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to mark task read", "标记已读失败"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleAbandonTask = async () => {
    if (!activeTaskId) return;
    setBusyAction("abandon");
    setError(null);
    try {
      await abandonTask(api, activeTaskId);
      bumpBotvisEventVersion();
      await loadDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to abandon task", "放弃任务失败"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunAction = async (runId: string, action: "pause" | "resume" | "cancel") => {
    setBusyAction(`${action}:${runId}`);
    try {
      if (action === "pause") await api.pauseRun(runId);
      else if (action === "resume") await api.resumeRun(runId);
      else await api.cancelRun(runId);
      bumpBotvisEventVersion();
      await loadDetail();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t(`Failed to ${action} run`, `执行操作 ${action} 失败`),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproval = async (approvalId: string, decision: "approved" | "rejected") => {
    setBusyAction(`${decision}:${approvalId}`);
    try {
      await api.decideApproval(approvalId, { decision });
      bumpBotvisEventVersion();
      await loadDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to decide approval", "处理审批失败"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleResolveProposal = async (decision: InboxProposalDecision) => {
    if (!detail) return;
    setBusyAction(`proposal:${decision}`);
    setError(null);
    try {
      const note = proposalNote.trim() || undefined;
      const result = await api.resolveInboxProposal(detail.task.id, {
        decision,
        ...(note ? { note } : {}),
      });
      if (decision === "accept") {
        const resolvedProposal = readInboxProposal(result.task);
        setDispatchedNotice({
          sourceTaskId: detail.task.id,
          botId: resolvedProposal?.targetBotId ?? detail.task.assignedBotId ?? null,
          conversationId: result.dispatchedConversationId ?? null,
          threadId: result.dispatchedThreadId ?? null,
          taskId: result.dispatchedTaskId ?? null,
        });
      } else {
        setDispatchedNotice((prev) => (prev?.sourceTaskId === detail.task.id ? null : prev));
      }
      setProposalNote("");
      setProposalNoteOpen(false);
      bumpBotvisEventVersion();
      await loadDetail();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to resolve proposal", "处理提案失败"),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const inspectedHandoff: HandoffRecord | null =
    detail?.handoffs.find((h) => h.id === selectedHandoffId) ?? detail?.handoffs[0] ?? null;

  const inboxProposal = detail ? readInboxProposal(detail.task) : null;
  const pendingProposal = detail ? isPendingInboxProposal(detail.task) : false;
  const taskSessionTarget = detail ? extractTaskSessionTarget(detail.task) : null;
  const activeDispatchedNotice =
    dispatchedNotice && detail && dispatchedNotice.sourceTaskId === detail.task.id
      ? dispatchedNotice
      : null;

  const openTargetSession = (target: {
    readonly botId?: string | null | undefined;
    readonly conversationId?: string | null | undefined;
    readonly threadId?: string | null | undefined;
    readonly taskId?: string | null | undefined;
  }) => {
    if (target.conversationId) {
      const targetBotId = target.botId ?? detail?.task.assignedBotId ?? null;
      if (targetBotId) {
        selectBotvisBot(targetBotId);
        setBotvisDraftConversation(targetBotId, false);
        selectBotvisConversation(targetBotId, target.conversationId);
        setBotvisWorkspaceMode("bot");
        closeBotvisTaskDrawer();
        void navigate({ to: "/$", params: { _splat: "botvis" } });
        return;
      }
    }
    if (target.threadId && environmentId) {
      closeBotvisTaskDrawer();
      void navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId,
          threadId: ThreadId.make(target.threadId),
        },
      });
      return;
    }
    if (target.taskId) {
      openBotvisTaskDrawer(target.taskId);
    }
  };

  const handleRetryTask = async () => {
    if (!detail) return;
    setBusyAction("retry");
    setError(null);
    try {
      await retryTask(api, detail.task.id);
      bumpBotvisEventVersion();
      await loadDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to retry task", "重试任务失败"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenTaskSession = () => {
    if (!detail || !taskSessionTarget) return;
    if (taskSessionTarget.kind === "conversation") {
      const targetBotId = taskSessionTarget.botId ?? resolveTaskTargetBotId(detail.task);
      if (targetBotId) {
        selectBotvisBot(targetBotId);
        setBotvisDraftConversation(targetBotId, false);
        selectBotvisConversation(targetBotId, taskSessionTarget.conversationId);
        setBotvisWorkspaceMode("bot");
        closeBotvisTaskDrawer();
        void navigate({ to: "/$", params: { _splat: "botvis" } });
      }
      return;
    }
    if (taskSessionTarget.kind === "thread" && environmentId) {
      closeBotvisTaskDrawer();
      void navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId,
          threadId: ThreadId.make(taskSessionTarget.threadId),
        },
      });
    }
  };

  return (
    <Sheet
      open={activeTaskId !== null}
      onOpenChange={(open) => {
        if (!open) closeBotvisTaskDrawer();
      }}
    >
      <SheetPopup side="right" data-botvis-detail="" className="w-full max-w-2xl">
        <SheetHeader className="border-b border-border pb-4">
          <div className="flex flex-wrap items-center gap-2 pr-8">
            <SheetTitle>
              {detail?.task.title ??
                (activeTaskId
                  ? t(`Task ${activeTaskId}`, `任务 ${activeTaskId}`)
                  : t("Task Details", "任务详情"))}
            </SheetTitle>
            {detail ? (
              inboxProposal ? (
                <>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      inboxProposal.kind === "finding"
                        ? "bg-sky-500/14 text-sky-700 dark:text-sky-300"
                        : "bg-amber-500/14 text-amber-700 dark:text-amber-300"
                    }`}
                  >
                    {inboxProposal.kind === "finding" ? (
                      <LightbulbIcon className="size-3" />
                    ) : (
                      <SparklesIcon className="size-3" />
                    )}
                    {inboxProposal.kind === "finding"
                      ? t("Finding", "洞察")
                      : t("Proposed Task", "任务提案")}
                  </span>
                  {pendingProposal ? (
                    <Badge
                      size="sm"
                      variant={inboxProposal.kind === "finding" ? "info" : "warning"}
                    >
                      {inboxProposal.kind === "finding"
                        ? t("Needs Review", "待查看")
                        : t("Action Needed", "待确认")}
                    </Badge>
                  ) : inboxProposal.resolution ? (
                    <Badge size="sm" variant="secondary">
                      {inboxProposal.resolution === "acknowledged"
                        ? t("Acknowledged", "已知悉")
                        : inboxProposal.resolution === "accepted"
                          ? t("Accepted", "已接受")
                          : t("Dismissed", "已忽略")}
                    </Badge>
                  ) : (
                    <TaskStatusBadge status={detail.task.status} />
                  )}
                </>
              ) : (
                <>
                  <TaskStatusBadge status={detail.task.status} />
                  {detail.task.needsAction ? (
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-primary">
                      <span className="inline-block size-1.5 rounded-full bg-primary" />
                      {t("Needs Action", "待处理")}
                    </span>
                  ) : null}
                </>
              )
            ) : null}
            {detail && !detail.task.isRead && !pendingProposal ? (
              <span className="font-mono text-[11px] text-muted-foreground">
                {t("Unread", "未读")}
              </span>
            ) : null}
          </div>

          <SheetDescription>
            <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 tabular-nums">
              <span className="select-all rounded-md bg-muted px-1.5 font-mono text-[11px]">
                {activeTaskId}
              </span>
              {detail?.task.scope ? (
                <span>
                  · {t("scope", "范围")}: {detail.task.scope}
                </span>
              ) : null}
              {detail?.task.priority ? (
                <span>
                  · {t("priority", "优先级")}: {detail.task.priority}
                </span>
              ) : null}
              {detail?.task.updatedAt ? (
                <span>
                  · {t("updated", "更新于")} {formatRelativeTime(detail.task.updatedAt)}
                </span>
              ) : null}
            </span>
          </SheetDescription>

          {detail ? (
            <div className="flex flex-wrap items-center gap-2 pt-2">
              {(taskSessionTarget?.kind === "conversation" &&
                resolveTaskTargetBotId(detail.task)) ||
              (taskSessionTarget?.kind === "thread" && environmentId) ? (
                <Button
                  size="xs"
                  variant={pendingProposal ? "outline" : "default"}
                  onClick={handleOpenTaskSession}
                >
                  <ExternalLinkIcon className="size-3.5" />
                  {pendingProposal ? t("Source Chat", "来源对话") : t("Open Session", "进入会话")}
                </Button>
              ) : null}
              {!detail.task.isRead && !pendingProposal ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busyAction !== null}
                  onClick={() => void handleMarkRead()}
                >
                  <CheckCheckIcon className="size-3.5" />
                  {t("Mark Read", "标记已读")}
                </Button>
              ) : null}
              {canRetryTask(detail.task) ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busyAction !== null}
                  onClick={() => void handleRetryTask()}
                >
                  <RotateCcwIcon className="size-3.5" />
                  {busyAction === "retry" ? t("Retrying...", "重试中...") : t("Retry", "重试")}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  const targetBotId =
                    detail.task.assignedBotId ??
                    resolveTaskTargetBotId(detail.task) ??
                    "bot-default";
                  const lines = [
                    t(
                      `Follow up on task "${detail.task.title}" (status: ${detail.task.status}).`,
                      `围绕任务「${detail.task.title}」（状态：${detail.task.status}）的执行结果继续讨论：`,
                    ),
                    ...(detail.task.description ? [detail.task.description] : []),
                  ];
                  startBotvisNewChatWithPromptDraft(targetBotId, `${lines.join("\n")}\n\n`);
                  closeBotvisTaskDrawer();
                  void navigate({ to: "/$", params: { _splat: "botvis" } });
                }}
              >
                <MessageSquarePlusIcon className="size-3.5" />
                {t("New chat from result", "围绕本次结果新建会话")}
              </Button>
              {canAbandonTask(detail.task) && !pendingProposal ? (
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={busyAction !== null}
                  onClick={() => void handleAbandonTask()}
                >
                  <XCircleIcon className="size-3.5" />
                  {t("Abandon Task", "放弃任务")}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="ghost"
                disabled={loading}
                onClick={() => void loadDetail()}
              >
                <RefreshCwIcon className="size-3.5" />
                {t("Refresh", "刷新")}
              </Button>
            </div>
          ) : null}
        </SheetHeader>

        <SessionErrorBoundary resetKeys={[activeTaskId]} compact>
          <div className="flex-1 overflow-y-auto px-6 py-4 text-sm">
            {error ? (
              <div className="mb-4 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
                {error}
              </div>
            ) : null}

            {loading && !detail ? (
              <div className="py-10 text-center text-xs text-muted-foreground">
                {t(
                  "Loading task context, runs, and handoffs...",
                  "正在加载任务上下文、运行记录与交接信息...",
                )}
              </div>
            ) : null}

            {detail ? (
              <div className="botvis-detail-sections divide-y divide-border">
                {activeDispatchedNotice ? (
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2 text-emerald-700 dark:text-emerald-300">
                      <CheckCircle2Icon className="size-3.5 shrink-0" />
                      <span className="truncate font-medium">
                        {t("Accepted and dispatched", "已接受并派发执行")}
                      </span>
                    </div>
                    {activeDispatchedNotice.conversationId ||
                    activeDispatchedNotice.threadId ||
                    activeDispatchedNotice.taskId ? (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => openTargetSession(activeDispatchedNotice)}
                      >
                        <ArrowUpRightIcon className="size-3" />
                        {activeDispatchedNotice.conversationId || activeDispatchedNotice.threadId
                          ? t("Open Session", "打开执行会话")
                          : t("Inspect Task", "查看派发任务")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                {inboxProposal ? (
                  <section className="space-y-2.5 py-4 first:pt-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        {inboxProposal.kind === "finding" ? (
                          <LightbulbIcon className="size-3.5 text-sky-600 dark:text-sky-400" />
                        ) : (
                          <SparklesIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
                        )}
                        {inboxProposal.kind === "finding"
                          ? t("Inbox Finding", "收件箱洞察")
                          : t("Inbox Proposal", "任务提案")}
                      </h3>
                      {inboxProposal.sourceLabel ? (
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                          {inboxProposal.sourceLabel}
                        </span>
                      ) : null}
                    </div>

                    <div className="space-y-2.5 workspace-card p-3.5 text-xs">
                      {inboxProposal.recommendation ? (
                        <div className="rounded-md bg-muted/55 px-2.5 py-2 text-xs leading-relaxed text-foreground/90">
                          <span className="font-medium text-foreground">
                            {t("Recommendation: ", "建议：")}
                          </span>
                          {inboxProposal.recommendation}
                        </div>
                      ) : null}

                      {inboxProposal.evidence && inboxProposal.evidence.length > 0 ? (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium text-muted-foreground">
                            {t("Evidence", "依据")}
                          </div>
                          <ul className="space-y-0.5 border-l-2 border-border pl-2.5 font-mono text-[11px] text-muted-foreground">
                            {inboxProposal.evidence.map((line) => (
                              <li key={line} className="break-all leading-snug">
                                {line}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}

                      {pendingProposal ? (
                        <div className="space-y-2 border-t border-border pt-2.5">
                          {proposalNoteOpen ? (
                            <div className="flex items-center gap-1.5">
                              <Input
                                size="sm"
                                value={proposalNote}
                                onChange={(e) => setProposalNote(e.target.value)}
                                placeholder={t(
                                  "Add direction or constraint before running...",
                                  "补充决策或约束条件再执行...",
                                )}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && !e.shiftKey) {
                                    e.preventDefault();
                                    void handleResolveProposal("accept");
                                  }
                                }}
                              />
                              <Button
                                size="xs"
                                disabled={busyAction !== null}
                                onClick={() => void handleResolveProposal("accept")}
                              >
                                {t("Run", "执行")}
                              </Button>
                            </div>
                          ) : null}

                          <div className="flex flex-wrap items-center gap-1.5">
                            {inboxProposal.kind === "finding" ? (
                              <>
                                <Button
                                  size="xs"
                                  variant="default"
                                  disabled={busyAction !== null}
                                  data-testid="task-drawer-proposal-ack"
                                  onClick={() => void handleResolveProposal("acknowledge")}
                                >
                                  <CheckIcon className="size-3.5" />
                                  {busyAction === "proposal:acknowledge"
                                    ? t("Saving...", "处理中...")
                                    : t("Got it", "知道了")}
                                </Button>
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={busyAction !== null}
                                  data-testid="task-drawer-proposal-accept"
                                  onClick={() => void handleResolveProposal("accept")}
                                >
                                  <ArrowUpRightIcon className="size-3.5" />
                                  {busyAction === "proposal:accept"
                                    ? t("Dispatching...", "派发中...")
                                    : t("Run as Task", "转为任务")}
                                </Button>
                              </>
                            ) : (
                              <Button
                                size="xs"
                                variant="default"
                                disabled={busyAction !== null}
                                data-testid="task-drawer-proposal-accept"
                                onClick={() => void handleResolveProposal("accept")}
                              >
                                <CheckIcon className="size-3.5" />
                                {busyAction === "proposal:accept"
                                  ? t("Accepting...", "派发中...")
                                  : t("Accept", "接受并执行")}
                              </Button>
                            )}
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={busyAction !== null}
                              onClick={() => setProposalNoteOpen((prev) => !prev)}
                            >
                              <MessageSquarePlusIcon className="size-3.5" />
                              {t("Add Note", "补充说明")}
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={busyAction !== null}
                              data-testid="task-drawer-proposal-dismiss"
                              onClick={() => void handleResolveProposal("dismiss")}
                            >
                              <XIcon className="size-3.5" />
                              {t("Dismiss", "忽略")}
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
                          <div className="space-y-0.5 text-[11px] text-muted-foreground">
                            <div>
                              {inboxProposal.resolution === "acknowledged"
                                ? t("Marked as acknowledged", "已标记为「知道了」")
                                : inboxProposal.resolution === "accepted"
                                  ? t("Accepted and dispatched", "已接受并派发执行")
                                  : t("Dismissed", "已忽略")}
                              {inboxProposal.resolvedAt
                                ? ` · ${formatRelativeTime(inboxProposal.resolvedAt)}`
                                : ""}
                            </div>
                            {inboxProposal.resolvedNote ? (
                              <div className="text-foreground/90">{inboxProposal.resolvedNote}</div>
                            ) : null}
                          </div>
                          <div className="flex items-center gap-1.5">
                            {inboxProposal.dispatchedConversationId ||
                            inboxProposal.dispatchedThreadId ||
                            inboxProposal.dispatchedTaskId ? (
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() =>
                                  openTargetSession({
                                    botId: inboxProposal.targetBotId ?? detail.task.assignedBotId,
                                    conversationId: inboxProposal.dispatchedConversationId,
                                    threadId: inboxProposal.dispatchedThreadId,
                                    taskId: inboxProposal.dispatchedTaskId,
                                  })
                                }
                              >
                                <ArrowUpRightIcon className="size-3" />
                                {inboxProposal.dispatchedConversationId ||
                                inboxProposal.dispatchedThreadId
                                  ? t("Open Session", "打开执行会话")
                                  : t("Inspect Task", "查看派发任务")}
                              </Button>
                            ) : null}
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={busyAction !== null}
                              data-testid="task-drawer-proposal-reopen"
                              onClick={() => void handleResolveProposal("reopen")}
                            >
                              <RotateCcwIcon className="size-3" />
                              {t("Reopen", "重新打开")}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  </section>
                ) : null}

                {detail.task.description ? (
                  <section className="space-y-2 py-4 first:pt-1">
                    <h3 className="text-xs font-semibold text-foreground">
                      {t("Description", "任务描述")}
                    </h3>
                    <p className="whitespace-pre-wrap workspace-card px-3.5 py-2.5 text-xs leading-relaxed text-foreground">
                      {detail.task.description}
                    </p>
                  </section>
                ) : null}

                {/* Parent / Child Tree */}
                <section className="space-y-2.5 py-4 first:pt-1">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <GitBranchIcon className="size-3.5 text-muted-foreground" />
                      {t("Parent / Child Task Tree", "父子任务树")}
                    </h3>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {detail.childTasks.length}
                    </span>
                  </div>

                  <div className="divide-y divide-border workspace-card">
                    <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                      <span className="text-muted-foreground">{t("Parent Task", "父任务")}</span>
                      {detail.parentTask ? (
                        <button
                          type="button"
                          className="inline-flex items-center gap-2 font-medium text-foreground underline-offset-2 hover:underline"
                          onClick={() => openBotvisTaskDrawer(detail.parentTask!.id)}
                        >
                          <span className="truncate">{detail.parentTask.title}</span>
                          <TaskStatusBadge
                            status={detail.parentTask.status}
                            task={detail.parentTask}
                          />
                        </button>
                      ) : (
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {t("Root task", "根任务")}
                        </span>
                      )}
                    </div>

                    {detail.childTasks.length === 0 ? (
                      <div className="px-3 py-2.5 text-xs text-muted-foreground">
                        {t("No child tasks linked.", "暂无关联子任务。")}
                      </div>
                    ) : (
                      detail.childTasks.map((child) => (
                        <button
                          key={child.id}
                          type="button"
                          onClick={() => openBotvisTaskDrawer(child.id)}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-accent/40"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                              {child.id}
                            </span>
                            <span className="truncate font-medium text-foreground">
                              {child.title}
                            </span>
                          </div>
                          <TaskStatusBadge status={child.status} task={child} />
                        </button>
                      ))
                    )}
                  </div>
                </section>

                {/* Linked Projects */}
                <section className="space-y-2.5 py-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <FolderGit2Icon className="size-3.5 text-muted-foreground" />
                      {t("Linked Projects", "关联项目")}
                    </h3>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {detail.linkedProjects.length}
                    </span>
                  </div>

                  {detail.linkedProjects.length === 0 ? (
                    <div className="text-xs text-muted-foreground">
                      {detail.task.primaryProjectId ? (
                        <span className="font-mono">
                          {t("Primary project:", "主项目:")} {detail.task.primaryProjectId}
                        </span>
                      ) : (
                        t(
                          "Global portfolio task with no specific linked projects yet.",
                          "全局组合任务，暂未绑定特定项目。",
                        )
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {detail.linkedProjects.map((link) => (
                        <div
                          key={`${link.taskId}:${link.projectId}:${link.relation}`}
                          className="inline-flex items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1 text-xs"
                        >
                          <span className="font-mono font-medium text-foreground">
                            {link.project?.name ?? link.projectId}
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {link.relation}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Pending Approvals for Task */}
                {detail.approvals.length > 0 ? (
                  <section className="space-y-2.5 py-4">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <ShieldAlertIcon className="size-3.5 text-primary" />
                        {t("Approvals", "审批记录")}
                      </h3>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {detail.approvals.length}
                      </span>
                    </div>

                    <div className="space-y-2">
                      {detail.approvals.map((approval) => {
                        const highRisk =
                          approval.riskLevel === "critical" || approval.riskLevel === "high";
                        return (
                          <div
                            key={approval.id}
                            className={`space-y-2 workspace-card p-3 text-xs ${
                              approval.status === "pending" && highRisk
                                ? "border-l-2 border-l-primary"
                                : ""
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="font-semibold text-foreground">
                                  {approval.action}
                                </span>
                                <RiskLevelBadge level={approval.riskLevel} />
                              </div>
                              <ApprovalStatusBadge status={approval.status} />
                            </div>
                            <p className="text-muted-foreground">{approval.summary}</p>
                            <div className="font-mono text-[11px] text-muted-foreground">
                              {approval.id}
                            </div>
                            {approval.status === "pending" ? (
                              <div className="flex items-center gap-2 pt-0.5">
                                <Button
                                  size="xs"
                                  disabled={busyAction !== null}
                                  onClick={() => void handleApproval(approval.id, "approved")}
                                >
                                  {t("Approve", "批准")}
                                </Button>
                                <Button
                                  size="xs"
                                  variant="destructive-outline"
                                  disabled={busyAction !== null}
                                  onClick={() => void handleApproval(approval.id, "rejected")}
                                >
                                  {t("Reject", "拒绝")}
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ) : null}

                {/* Execution Runs */}
                <section className="space-y-2.5 py-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-foreground">
                      {t("Execution Runs", "执行记录")}
                    </h3>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {detail.runs.length}
                    </span>
                  </div>

                  {detail.runs.length === 0 ? (
                    <div className="text-xs text-muted-foreground">
                      {t("No provider runs recorded yet.", "暂无 Provider 执行记录。")}
                    </div>
                  ) : (
                    <div className="divide-y divide-border workspace-card">
                      {detail.runs.map((run) => (
                        <div
                          key={run.id}
                          className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 text-xs"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-medium text-foreground">
                                {run.provider} · {run.model}
                              </span>
                              <RunStatusBadge status={run.status} />
                            </div>
                            <div className="truncate font-mono text-[11px] text-muted-foreground">
                              run={run.id} · acct={run.accountId}
                              {run.worktreeId ? ` · worktree=${run.worktreeId}` : ""}
                              {run.continuesRunId ? ` · continues=${run.continuesRunId}` : ""}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {run.status === "running" ? (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={busyAction !== null}
                                onClick={() => void handleRunAction(run.id, "pause")}
                              >
                                <PauseIcon className="size-3" />
                                {t("Pause", "暂停")}
                              </Button>
                            ) : null}
                            {run.status === "paused" ? (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={busyAction !== null}
                                onClick={() => void handleRunAction(run.id, "resume")}
                              >
                                <PlayIcon className="size-3" />
                                {t("Resume", "继续")}
                              </Button>
                            ) : null}
                            {run.status === "running" ||
                            run.status === "paused" ||
                            run.status === "queued" ? (
                              <Button
                                size="xs"
                                variant="destructive-outline"
                                disabled={busyAction !== null}
                                onClick={() => void handleRunAction(run.id, "cancel")}
                              >
                                <SquareIcon className="size-3" />
                                {t("Cancel", "取消")}
                              </Button>
                            ) : null}
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() =>
                                openBotvisHandoffModal({
                                  taskId: detail.task.id,
                                  sourceRunId: run.id,
                                  conversationId: run.conversationId,
                                  defaultGoal: detail.task.title,
                                })
                              }
                            >
                              <ArrowLeftRightIcon className="size-3" />
                              {t("Hand off", "交接")}
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* HandoffContext Inspector */}
                <section className="space-y-2.5 py-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <ArrowLeftRightIcon className="size-3.5 text-muted-foreground" />
                      {t("HandoffContext Inspector", "交接上下文检查器")}
                    </h3>
                    {detail.handoffs.length > 1 ? (
                      <div className="flex flex-wrap gap-1">
                        {detail.handoffs.map((h, idx) => (
                          <Button
                            key={h.id}
                            size="xs"
                            variant={inspectedHandoff?.id === h.id ? "secondary" : "ghost"}
                            onClick={() => setSelectedHandoffId(h.id)}
                          >
                            #{idx + 1} ({h.status})
                          </Button>
                        ))}
                      </div>
                    ) : (
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {detail.handoffs.length}
                      </span>
                    )}
                  </div>

                  {inspectedHandoff ? (
                    <div className="space-y-3 workspace-card p-3.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
                        <div className="space-y-0.5">
                          <div className="font-mono font-medium text-foreground">
                            {inspectedHandoff.id}
                          </div>
                          <div className="font-mono text-[11px] text-muted-foreground">
                            v{inspectedHandoff.context.schemaVersion} ·{" "}
                            {inspectedHandoff.sourceRunId}
                            {inspectedHandoff.targetRunId
                              ? ` -> ${inspectedHandoff.targetRunId}`
                              : ""}
                          </div>
                        </div>
                        <Badge size="sm" variant="secondary">
                          {inspectedHandoff.status}
                        </Badge>
                      </div>

                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <div className="space-y-0.5">
                          <div className="text-[11px] text-muted-foreground">
                            {t("Goal", "目标")}
                          </div>
                          <div className="text-foreground">{inspectedHandoff.context.goal}</div>
                        </div>
                        <div className="space-y-0.5">
                          <div className="text-[11px] text-muted-foreground">
                            {t("Permission Mode", "权限模式")}
                          </div>
                          <div className="font-mono text-foreground">
                            {inspectedHandoff.context.permissionMode}
                          </div>
                        </div>
                        <div className="space-y-0.5">
                          <div className="text-[11px] text-muted-foreground">
                            {t("Base Commit", "基线提交")}
                          </div>
                          <div className="font-mono text-foreground">
                            {inspectedHandoff.context.baseCommit ?? "-"}
                          </div>
                        </div>
                        <div className="space-y-0.5">
                          <div className="text-[11px] text-muted-foreground">
                            {t("Artifacts", "关联产物")}
                          </div>
                          <div className="font-mono text-foreground">
                            diff={inspectedHandoff.context.diffArtifactId ?? "none"} · test=
                            {inspectedHandoff.context.testArtifactId ?? "none"}
                          </div>
                        </div>
                      </div>

                      {inspectedHandoff.context.recentSummary ? (
                        <div className="space-y-0.5 border-t border-border pt-2.5">
                          <div className="text-[11px] text-muted-foreground">
                            {t("Recent Summary", "最近摘要")}
                          </div>
                          <p className="text-foreground">
                            {inspectedHandoff.context.recentSummary}
                          </p>
                        </div>
                      ) : null}

                      {inspectedHandoff.context.nextActions.length > 0 ? (
                        <div className="space-y-1 border-t border-border pt-2.5">
                          <div className="text-[11px] text-muted-foreground">
                            {t("Next Actions", "下一步动作")}
                          </div>
                          <ul className="list-disc space-y-0.5 pl-4 text-foreground">
                            {inspectedHandoff.context.nextActions.map((item) => (
                              <li key={item}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}

                      {inspectedHandoff.context.decisions.length > 0 ? (
                        <div className="space-y-1 border-t border-border pt-2.5">
                          <div className="text-[11px] text-muted-foreground">
                            {t("Decisions", "已定决策")}
                          </div>
                          <ul className="list-disc space-y-0.5 pl-4 text-foreground">
                            {inspectedHandoff.context.decisions.map((item) => (
                              <li key={item}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}

                      {inspectedHandoff.context.riskFlags.length > 0 ||
                      inspectedHandoff.context.excludedSecrets.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5">
                          {inspectedHandoff.context.riskFlags.map((flag) => (
                            <Badge key={flag} size="sm" variant="warning">
                              {t(`risk: ${flag}`, `风险: ${flag}`)}
                            </Badge>
                          ))}
                          {inspectedHandoff.context.excludedSecrets.length > 0 ? (
                            <Badge size="sm" variant="outline">
                              {t(
                                `Redacted secrets: ${inspectedHandoff.context.excludedSecrets.length}`,
                                `已脱敏密钥: ${inspectedHandoff.context.excludedSecrets.length}`,
                              )}
                            </Badge>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="text-xs text-muted-foreground">
                      {t(
                        "No cross-provider handoffs on this task yet.",
                        "该任务暂无跨 Provider 交接记录。",
                      )}
                    </div>
                  )}
                </section>

                {/* Unified Task Timeline */}
                <section className="space-y-2.5 py-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-foreground">
                      {t("Timeline", "时间线")}
                    </h3>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {detail.timeline.length}
                    </span>
                  </div>

                  {detail.timeline.length === 0 ? (
                    <div className="text-xs text-muted-foreground">
                      {t("No timeline events recorded yet.", "暂无时间线事件。")}
                    </div>
                  ) : (
                    <div className="divide-y divide-border workspace-card">
                      {detail.timeline.map((entry) => (
                        <div
                          key={entry.id}
                          className="flex items-start justify-between gap-3 px-3.5 py-2 text-xs"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-baseline gap-2">
                              <span className="font-mono text-[11px] text-muted-foreground">
                                {entry.kind}
                              </span>
                              <span className="font-medium text-foreground">{entry.summary}</span>
                            </div>
                            {entry.runId ? (
                              <div className="font-mono text-[11px] text-muted-foreground">
                                run={entry.runId}
                              </div>
                            ) : null}
                          </div>
                          <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                            {formatShortTimestamp(entry.occurredAt)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : null}
          </div>
        </SessionErrorBoundary>
      </SheetPopup>
    </Sheet>
  );
}
