import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUpRightIcon,
  CheckCheckIcon,
  CheckIcon,
  InboxIcon,
  LightbulbIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from "lucide-react";
import type { ApprovalRequest, InboxTask, RiskLevel } from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";

import { isPendingInboxProposal, readInboxProposal } from "../contracts.ts";

import {
  bumpBotvisEventVersion,
  closeBotvisAttentionDrawer,
  openBotvisTaskDrawer,
  setBotvisWorkspaceMode,
  useBotvisApi,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { formatRelativeTime, sortInboxTasks } from "../sorting.ts";
import { abandonTask, canAbandonTask, dismissTasksAttention } from "../taskActions.ts";
import { TaskStatusBadge } from "./StatusBadges.tsx";

type AttentionTab = "approvals" | "tasks";

const RISK_LABELS: Readonly<Record<RiskLevel, readonly [string, string]>> = {
  critical: ["Critical", "严重风险"],
  high: ["High risk", "高风险"],
  medium: ["Medium risk", "中风险"],
  low: ["Low risk", "低风险"],
};

export function BotvisAttentionDrawer() {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const t = useBotvisText();
  const { attentionDrawerOpen } = useBotvisStore();

  const [tab, setTab] = useState<AttentionTab>("approvals");
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [tasks, setTasks] = useState<InboxTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAttention = useCallback(async () => {
    if (!attentionDrawerOpen) return;
    setLoading(true);
    setError(null);
    try {
      const [approvalList, inboxList] = await Promise.all([
        api.listApprovals("pending").catch(() => [] as ApprovalRequest[]),
        api.listInboxTasks({ filter: "all" }).catch(() => [] as InboxTask[]),
      ]);
      setApprovals(approvalList);
      setTasks(sortInboxTasks(inboxList));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to load action center", "加载待处理中心失败"),
      );
    } finally {
      setLoading(false);
    }
  }, [api, attentionDrawerOpen, t]);

  useBotvisRefreshEffect(loadAttention);

  const actionTasks = useMemo(
    () => tasks.filter((task) => task.needsAction || !task.isRead),
    [tasks],
  );

  const dismissibleTaskIds = useMemo(
    () =>
      actionTasks
        .filter(
          (task) => task.needsAction && task.status !== "approval" && task.status !== "blocked",
        )
        .map((task) => task.id),
    [actionTasks],
  );

  const handleDecision = async (approvalId: string, decision: "approved" | "rejected") => {
    setBusyId(approvalId);
    setError(null);
    try {
      await api.decideApproval(approvalId, { decision });
      bumpBotvisEventVersion();
      await loadAttention();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to update approval", "审批处理失败"));
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAllRead = async () => {
    const unreadIds = actionTasks.filter((task) => !task.isRead).map((task) => task.id);
    if (unreadIds.length === 0) return;
    setBusyId("mark-read");
    setError(null);
    try {
      await api.markTasksRead(unreadIds);
      bumpBotvisEventVersion();
      await loadAttention();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to mark read", "标记已读失败"));
    } finally {
      setBusyId(null);
    }
  };

  const handleDismissAllAttention = async () => {
    if (dismissibleTaskIds.length === 0) return;
    setBusyId("dismiss-all");
    setError(null);
    try {
      await dismissTasksAttention(api, dismissibleTaskIds, "attention_drawer_batch_clear");
      bumpBotvisEventVersion();
      await loadAttention();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to clear alerts", "批量消除提醒失败"),
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkTaskRead = async (taskId: string) => {
    setBusyId(taskId);
    setError(null);
    try {
      await api.markTasksRead([taskId]);
      bumpBotvisEventVersion();
      await loadAttention();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to mark read", "标记已读失败"));
    } finally {
      setBusyId(null);
    }
  };

  const handleAbandonTask = async (task: InboxTask) => {
    setBusyId(task.id);
    setError(null);
    try {
      await abandonTask(api, task.id);
      bumpBotvisEventVersion();
      await loadAttention();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to abandon task", "放弃任务失败"));
    } finally {
      setBusyId(null);
    }
  };

  const handleAcknowledgeFinding = async (task: InboxTask) => {
    setBusyId(task.id);
    setError(null);
    try {
      await api.resolveInboxProposal(task.id, { decision: "acknowledge" });
      bumpBotvisEventVersion();
      await loadAttention();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to resolve finding", "处理洞察失败"));
    } finally {
      setBusyId(null);
    }
  };

  const openGlobalTasks = () => {
    closeBotvisAttentionDrawer();
    setBotvisWorkspaceMode("tasks");
    void navigate({ to: "/$", params: { _splat: "botvis" } });
  };

  const openOpsSettings = () => {
    closeBotvisAttentionDrawer();
    void navigate({ to: "/settings/$section", params: { section: "botvis" } });
  };

  return (
    <Sheet
      open={attentionDrawerOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeBotvisAttentionDrawer();
      }}
    >
      <SheetPopup side="right" className="w-full max-w-lg">
        <SheetHeader className="border-b border-border pb-3">
          <div className="flex items-center justify-between gap-2 pr-6">
            <div>
              <SheetTitle>{t("Action Center", "待处理中心")}</SheetTitle>
              <SheetDescription>
                {t(
                  "Pending approvals and tasks waiting for your review.",
                  "统一查看待审批操作与需要你确认的任务。",
                )}
              </SheetDescription>
            </div>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t("Refresh", "刷新")}
              disabled={loading}
              onClick={() => void loadAttention()}
            >
              <RefreshCwIcon className="size-3.5" />
            </Button>
          </div>

          <div className="mt-2 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTab("approvals")}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors ${
                tab === "approvals"
                  ? "bg-accent font-medium text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              }`}
            >
              <ShieldCheckIcon className="size-3.5" />
              <span>{t("Pending Approvals", "待审批")}</span>
              <Badge size="sm" variant={approvals.length > 0 ? "warning" : "secondary"}>
                {approvals.length}
              </Badge>
            </button>
            <button
              type="button"
              onClick={() => setTab("tasks")}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors ${
                tab === "tasks"
                  ? "bg-accent font-medium text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              }`}
            >
              <InboxIcon className="size-3.5" />
              <span>{t("Needs Attention", "待处理任务")}</span>
              <Badge size="sm" variant={actionTasks.length > 0 ? "info" : "secondary"}>
                {actionTasks.length}
              </Badge>
            </button>
          </div>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col justify-between overflow-hidden">
          <div className="min-h-0 flex-1 overflow-y-auto p-4 text-xs">
            {error ? (
              <div className="mb-3 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-destructive-foreground">
                {error}
              </div>
            ) : null}

            {tab === "approvals" ? (
              approvals.length === 0 ? (
                <div className="py-12 text-center text-muted-foreground">
                  {t("No pending approvals right now.", "当前没有待审批的操作。")}
                </div>
              ) : (
                <div className="divide-y divide-border rounded-xl border border-border bg-background">
                  {approvals.map((approval) => {
                    const riskPair = RISK_LABELS[approval.riskLevel];
                    const riskLabel = riskPair ? t(riskPair[0], riskPair[1]) : approval.riskLevel;
                    return (
                      <div key={approval.id} className="space-y-2 p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13px] font-medium text-foreground">
                            {approval.action}
                          </span>
                          <Badge size="sm" variant="warning">
                            {riskLabel}
                          </Badge>
                        </div>
                        {approval.summary ? (
                          <p className="text-[11px] leading-relaxed text-muted-foreground">
                            {approval.summary}
                          </p>
                        ) : null}
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {approval.id}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="xs"
                              disabled={busyId === approval.id}
                              onClick={() => void handleDecision(approval.id, "approved")}
                            >
                              {t("Approve", "批准")}
                            </Button>
                            <Button
                              size="xs"
                              variant="destructive-outline"
                              disabled={busyId === approval.id}
                              onClick={() => void handleDecision(approval.id, "rejected")}
                            >
                              {t("Reject", "拒绝")}
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ) : actionTasks.length === 0 ? (
              <div className="py-12 text-center text-muted-foreground">
                {t("All caught up. No tasks need your attention.", "全部已处理，暂无待确认任务。")}
              </div>
            ) : (
              <div className="space-y-2.5">
                {actionTasks.some((task) => !task.isRead) || dismissibleTaskIds.length >= 2 ? (
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {dismissibleTaskIds.length >= 2 ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busyId !== null}
                        onClick={() => void handleDismissAllAttention()}
                      >
                        <CheckIcon className="size-3.5" />
                        {busyId === "dismiss-all"
                          ? t("Clearing...", "处理中...")
                          : t("Clear all", "全部已处理")}
                      </Button>
                    ) : null}
                    {actionTasks.some((task) => !task.isRead) ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busyId !== null}
                        onClick={() => void handleMarkAllRead()}
                      >
                        <CheckCheckIcon className="size-3.5" />
                        {t("Mark all read", "全部标为已读")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                <div className="divide-y divide-border rounded-xl border border-border bg-background">
                  {actionTasks.map((task) => {
                    const proposal = readInboxProposal(task);
                    const pendingProposal = isPendingInboxProposal(task);
                    const abandonable = !pendingProposal && canAbandonTask(task);
                    const isBusy = busyId === task.id;
                    return (
                      <div
                        key={task.id}
                        className="space-y-2 p-3.5 transition-colors hover:bg-accent/30"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            closeBotvisAttentionDrawer();
                            openBotvisTaskDrawer(task.id);
                          }}
                          className="flex w-full items-center justify-between gap-2 text-left"
                        >
                          <span className="truncate text-[13px] font-medium text-foreground">
                            {task.title}
                          </span>
                          {proposal ? (
                            <span
                              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                proposal.kind === "finding"
                                  ? "bg-sky-500/14 text-sky-700 dark:text-sky-300"
                                  : "bg-amber-500/14 text-amber-700 dark:text-amber-300"
                              }`}
                            >
                              {proposal.kind === "finding" ? (
                                <LightbulbIcon className="size-3" />
                              ) : (
                                <SparklesIcon className="size-3" />
                              )}
                              {proposal.kind === "finding"
                                ? t("Finding", "洞察")
                                : t("Proposed Task", "任务提案")}
                            </span>
                          ) : (
                            <TaskStatusBadge status={task.status} />
                          )}
                        </button>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2 font-mono text-[11px] text-muted-foreground">
                            <span className="truncate">{task.id}</span>
                            <span className="shrink-0">· {formatRelativeTime(task.updatedAt)}</span>
                            {!task.isRead && !pendingProposal ? (
                              <span className="shrink-0 font-sans text-primary">
                                {t("Unread", "未读")}
                              </span>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {pendingProposal && proposal?.kind === "finding" ? (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={isBusy}
                                onClick={() => void handleAcknowledgeFinding(task)}
                              >
                                <CheckIcon className="size-3" />
                                {t("Got it", "知道了")}
                              </Button>
                            ) : pendingProposal ? (
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => {
                                  closeBotvisAttentionDrawer();
                                  openBotvisTaskDrawer(task.id);
                                }}
                              >
                                {t("Review", "去确认")}
                              </Button>
                            ) : abandonable ? (
                              <Button
                                size="xs"
                                variant="destructive-outline"
                                disabled={isBusy}
                                onClick={() => void handleAbandonTask(task)}
                              >
                                {t("Abandon", "放弃")}
                              </Button>
                            ) : !task.isRead ? (
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={isBusy}
                                onClick={() => void handleMarkTaskRead(task.id)}
                              >
                                {t("Mark Read", "标为已读")}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-3">
            <Button size="xs" variant="ghost" onClick={openOpsSettings}>
              <SlidersHorizontalIcon className="size-3.5" />
              {t("Ops & Audit Settings", "审批与运维设置")}
            </Button>
            <Button size="xs" variant="outline" onClick={openGlobalTasks}>
              {t("View All Tasks", "查看全部任务")}
              <ArrowUpRightIcon className="size-3.5" />
            </Button>
          </div>
        </div>
      </SheetPopup>
    </Sheet>
  );
}
