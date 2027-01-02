import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  getSilentScheduleOccurrenceIds,
  getSilentScheduleTaskIds,
  subscribeSilentScheduleTargets,
} from "@t3tools/client-runtime/state/task-run-badges";
import {
  ArchiveIcon,
  ArrowUpRightIcon,
  BotIcon,
  BrainIcon,
  CheckCheckIcon,
  CheckCircle2Icon,
  CheckIcon,
  ExternalLinkIcon,
  FolderGit2Icon,
  InboxIcon,
  LightbulbIcon,
  ListTodoIcon,
  MessageSquareHeartIcon,
  MessageSquarePlusIcon,
  MessageSquareReplyIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  SparklesIcon,
  Trash2Icon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import type {
  ApprovalRequest,
  BatchTaskAction,
  BatchTaskResult,
  BotvisFeedbackItem,
  InboxProposalDecision,
  InboxTask,
  InboxTaskPriority,
  MemoryProposal,
  ProjectInstance,
  TaskStatus,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { SlidingTabIndicator } from "~/components/ui/motion";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

import { ThreadId } from "@t3tools/contracts";
import { readInboxProposal } from "../contracts.ts";
import {
  extractTaskSessionTarget,
  filterVisibleBotTasks,
} from "../components/BotTaskStatusBar.logic.ts";
import { resolveTaskTargetBotId } from "../components/BotvisThreadIntegration.logic.ts";
import { BreathingStatusDot } from "../components/StatusBadges.tsx";
import type { ResolveMemoryProposalRequest } from "../api.ts";
import { MemoryProposalDialog } from "../components/MemoryProposalDialog.tsx";
import {
  isAnomalyMemoryProposal,
  shouldUseGlobalProposalResolve,
} from "../components/MemoryProposalDialog.logic.ts";
import { BotvisProjectPicker } from "../components/BotvisProjectPicker.tsx";
import { useWorkspaceTab } from "./useWorkspaceTab.ts";
import { BotvisShell } from "../components/BotvisShell.tsx";
import { TaskStatusBadge } from "../components/StatusBadges.tsx";
import {
  bumpBotvisEventVersion,
  openBotvisTaskDrawer,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisActiveFeedbackId,
  setBotvisDraftConversation,
  setBotvisWorkspaceMode,
  syncBotvisFeedbackSnapshot,
  syncBotvisInboxSnapshot,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { formatRelativeTime, INBOX_STATUS_ORDER, sortInboxTasks } from "../sorting.ts";
import { canRetryTask, retryTask } from "../taskActions.ts";
import { getInboxTaskSummary, partitionDecisionInbox } from "./botvisInbox.logic.ts";

const ALL_SENTINEL = "__all__";
const MAX_DEFAULT_UPDATES = 25;

const STATUS_LABELS: Readonly<Record<TaskStatus, readonly [string, string]>> = {
  needs_user: ["Needs User", "待处理"],
  approval: ["Approval", "待审批"],
  blocked: ["Blocked", "已阻塞"],
  failed: ["Failed", "失败"],
  in_progress: ["In Progress", "进行中"],
  to_verify: ["To Verify", "待验证"],
  queued: ["Queued", "排队中"],
  idea: ["Idea", "提案"],
  done: ["Done", "已完成"],
  cancelled: ["Cancelled", "已取消"],
};

const PRIORITY_LABELS: Readonly<Record<InboxTaskPriority, readonly [string, string]>> = {
  urgent: ["Urgent", "紧急"],
  high: ["High", "高"],
  normal: ["Normal", "普通"],
  low: ["Low", "低"],
};

interface DispatchedBanner {
  readonly title: string;
  readonly botId: string | null;
  readonly conversationId: string | null;
  readonly threadId: string | null;
  readonly taskId: string | null;
}

export function BotvisInboxContent({ embedded = true }: { readonly embedded?: boolean }) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const activeEnvironmentId = useBotvisEnvironmentId();
  const { bots, conversations, feedbackItems: storeFeedbackItems } = useBotvisStore();
  const t = useBotvisText();

  const [viewTab, setViewTab] = useWorkspaceTab("inbox", "decision", embedded);
  const [tasks, setTasks] = useState<InboxTask[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [anomalyMemoryProposals, setAnomalyMemoryProposals] = useState<MemoryProposal[]>([]);
  const [activeMemoryProposal, setActiveMemoryProposal] = useState<MemoryProposal | null>(null);
  const [busyMemoryProposalId, setBusyMemoryProposalId] = useState<string | null>(null);
  const [memoryDialogError, setMemoryDialogError] = useState<string | null>(null);
  const [feedbackItems, setFeedbackItems] = useState<BotvisFeedbackItem[]>(() => [
    ...storeFeedbackItems,
  ]);
  const [projects, setProjects] = useState<ProjectInstance[]>([]);
  const [readFilter, setReadFilter] = useState<"all" | "unread" | "needs_action">("all");
  const [statusFilter, setStatusFilter] = useState<TaskStatus | "">("");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchResult, setBatchResult] = useState<BatchTaskResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyBatch, setBusyBatch] = useState<BatchTaskAction | null>(null);
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);
  const [noteOpenTaskId, setNoteOpenTaskId] = useState<string | null>(null);
  const [noteByTaskId, setNoteByTaskId] = useState<Record<string, string>>({});
  const [dispatchedBanner, setDispatchedBanner] = useState<DispatchedBanner | null>(null);
  const [showAllUpdates, setShowAllUpdates] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newProjectId, setNewProjectId] = useState("");
  const [newPriority, setNewPriority] = useState<InboxTaskPriority>("normal");
  const [creating, setCreating] = useState(false);

  const loadInboxSeqRef = useRef(0);

  const loadInbox = useCallback(async () => {
    const seq = ++loadInboxSeqRef.current;
    const targetEnvId = activeEnvironmentId;
    setLoading(true);
    setError(null);
    try {
      const [inboxList, approvalList, projectList, feedbackResult, allProposals] =
        await Promise.all([
          api.listInboxTasks({
            filter: "all",
            status: viewTab === "all" ? statusFilter : undefined,
            q: viewTab === "all" ? searchQuery.trim() || undefined : undefined,
          }),
          api.listApprovals("pending").catch(() => [] as ApprovalRequest[]),
          api.searchProjects().catch(() => [] as ProjectInstance[]),
          api.listFeedback({ sync: true }).catch(() => null),
          api.listAllMemoryProposals({ status: "pending" }).catch(() => [] as MemoryProposal[]),
        ]);
      if (seq !== loadInboxSeqRef.current) return;
      const sorted = sortInboxTasks(inboxList);
      setTasks(sorted);
      setApprovals(approvalList);
      setProjects(projectList);
      setAnomalyMemoryProposals(allProposals.filter(isAnomalyMemoryProposal));
      if (feedbackResult) {
        setFeedbackItems(feedbackResult.items);
      }
      if (viewTab === "decision") {
        syncBotvisInboxSnapshot(
          {
            inboxTasks: sorted,
            pendingApprovals: approvalList,
            ...(feedbackResult
              ? {
                  feedbackItems: feedbackResult.items,
                  unreadFeedbackReplies: feedbackResult.items.filter((item) => item.hasUnreadReply)
                    .length,
                }
              : {}),
          },
          targetEnvId,
        );
      }
    } catch (err) {
      if (seq !== loadInboxSeqRef.current) return;
      setError(
        err instanceof Error ? err.message : t("Failed to load Inbox", "加载决策收件箱失败"),
      );
    } finally {
      if (seq === loadInboxSeqRef.current) {
        setLoading(false);
      }
    }
  }, [activeEnvironmentId, api, searchQuery, statusFilter, t, viewTab]);

  useBotvisRefreshEffect(loadInbox);

  const projectMap = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );
  const botMap = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);
  const conversationMap = useMemo(
    () => new Map(conversations.map((conv) => [conv.id, conv])),
    [conversations],
  );

  const silentTaskIds = useSyncExternalStore(
    subscribeSilentScheduleTargets,
    getSilentScheduleTaskIds,
    getSilentScheduleTaskIds,
  );
  const silentOccurrenceIds = useSyncExternalStore(
    subscribeSilentScheduleTargets,
    getSilentScheduleOccurrenceIds,
    getSilentScheduleOccurrenceIds,
  );

  const decision = useMemo(
    () =>
      partitionDecisionInbox(tasks, approvals, {
        silentTaskIds,
        silentOccurrenceIds,
      }),
    [approvals, silentOccurrenceIds, silentTaskIds, tasks],
  );

  const unreadFeedbackReplies = useMemo(
    () => feedbackItems.filter((item) => item.hasUnreadReply),
    [feedbackItems],
  );

  const readFeedbackReplies = useMemo(
    () =>
      feedbackItems.filter(
        (item) =>
          !item.hasUnreadReply && item.replies.some((reply) => reply.authorRole === "admin"),
      ),
    [feedbackItems],
  );

  const totalPendingInboxCount =
    decision.totalPendingDecisions + unreadFeedbackReplies.length + anomalyMemoryProposals.length;

  const handleResolveAnomalyProposal = async (
    proposal: MemoryProposal,
    input: ResolveMemoryProposalRequest,
  ) => {
    setBusyMemoryProposalId(proposal.id);
    setMemoryDialogError(null);
    try {
      if (shouldUseGlobalProposalResolve(proposal)) {
        await api.resolveGlobalMemoryProposal(proposal.id, input);
      } else {
        await api.resolveBotMemoryProposal(proposal.botId, proposal.id, input);
      }
      setActiveMemoryProposal((curr) => (curr?.id === proposal.id ? null : curr));
      bumpBotvisEventVersion();
      await loadInbox();
    } catch (err) {
      setMemoryDialogError(
        err instanceof Error
          ? err.message
          : t("Failed to resolve memory proposal", "应用优化建议失败"),
      );
    } finally {
      setBusyMemoryProposalId(null);
    }
  };

  const openFeedbackReplyDetail = useCallback(
    async (item: BotvisFeedbackItem) => {
      setBotvisActiveFeedbackId(item.id);
      if (item.hasUnreadReply) {
        void api
          .markFeedbackRead(item.id)
          .then((updated) => {
            setFeedbackItems(updated.items);
            syncBotvisFeedbackSnapshot(updated);
          })
          .catch(() => {});
      }
      await navigate({
        to: "/$",
        params: { _splat: "feedback" },
        search: { id: item.id } as never,
      });
    },
    [api, navigate],
  );

  const visibleTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortInboxTasks(
      filterVisibleBotTasks(tasks, { silentTaskIds, silentOccurrenceIds }).filter((task) => {
        if (readFilter === "unread" && task.isRead) return false;
        if (readFilter === "needs_action" && !task.needsAction) return false;
        if (statusFilter && task.status !== statusFilter) return false;
        if (
          q &&
          !task.title.toLowerCase().includes(q) &&
          !task.description.toLowerCase().includes(q) &&
          !task.id.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      }),
    );
  }, [readFilter, searchQuery, silentOccurrenceIds, silentTaskIds, statusFilter, tasks]);

  const statusSelectItems = useMemo(
    () => [
      { value: ALL_SENTINEL, label: t("All statuses", "全部状态") },
      ...INBOX_STATUS_ORDER.map((status) => ({
        value: status,
        label: t(STATUS_LABELS[status][0], STATUS_LABELS[status][1]),
      })),
    ],
    [t],
  );

  const prioritySelectItems = useMemo(
    () =>
      (["urgent", "high", "normal", "low"] as const).map((priority) => ({
        value: priority,
        label: t(PRIORITY_LABELS[priority][0], PRIORITY_LABELS[priority][1]),
      })),
    [t],
  );

  const openConversationOrTask = useCallback(
    (input: {
      readonly conversationId?: string | null | undefined;
      readonly threadId?: string | null | undefined;
      readonly botId?: string | null | undefined;
      readonly taskId?: string | null | undefined;
    }) => {
      if (input.conversationId) {
        const conv = conversationMap.get(input.conversationId);
        const resolvedBotId = input.botId ?? conv?.botId ?? null;
        if (resolvedBotId) {
          selectBotvisBot(resolvedBotId);
          setBotvisDraftConversation(resolvedBotId, false);
          selectBotvisConversation(resolvedBotId, input.conversationId);
          setBotvisWorkspaceMode("bot");
          void navigate({ to: "/$", params: { _splat: "botvis" } });
          return;
        }
      }
      if (input.threadId && activeEnvironmentId) {
        void navigate({
          to: "/$environmentId/$threadId",
          params: {
            environmentId: activeEnvironmentId,
            threadId: ThreadId.make(input.threadId),
          },
        });
        return;
      }
      if (input.taskId) {
        openBotvisTaskDrawer(input.taskId);
      }
    },
    [activeEnvironmentId, conversationMap, navigate],
  );

  const handleResolveProposal = async (task: InboxTask, decisionChoice: InboxProposalDecision) => {
    setBusyProposalId(task.id);
    setError(null);
    try {
      const note = noteByTaskId[task.id]?.trim() || undefined;
      const result = await api.resolveInboxProposal(task.id, {
        decision: decisionChoice,
        ...(note ? { note } : {}),
      });
      if (decisionChoice === "accept") {
        const proposal = readInboxProposal(result.task);
        setDispatchedBanner({
          title: task.title,
          botId: proposal?.targetBotId ?? resolveTaskTargetBotId(task),
          conversationId: result.dispatchedConversationId ?? null,
          threadId: result.dispatchedThreadId ?? null,
          taskId: result.dispatchedTaskId ?? result.task.id,
        });
      }
      setNoteOpenTaskId((current) => (current === task.id ? null : current));
      setNoteByTaskId((prev) => {
        if (!(task.id in prev)) return prev;
        const next = { ...prev };
        delete next[task.id];
        return next;
      });
      bumpBotvisEventVersion();
      await loadInbox();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to resolve proposal", "处理提案失败"),
      );
    } finally {
      setBusyProposalId((current) => (current === task.id ? null : current));
    }
  };

  const handleDecideApproval = async (
    approval: ApprovalRequest,
    decisionChoice: "approved" | "rejected",
  ) => {
    setBusyApprovalId(approval.id);
    setError(null);
    try {
      await api.decideApproval(approval.id, { decision: decisionChoice });
      bumpBotvisEventVersion();
      await loadInbox();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to process approval", "处理审批失败"),
      );
    } finally {
      setBusyApprovalId((current) => (current === approval.id ? null : current));
    }
  };

  const handleDismissAttention = async (taskId: string) => {
    setBusyProposalId(taskId);
    setError(null);
    try {
      await api.batchTaskAction("dismiss_attention", [taskId]);
      bumpBotvisEventVersion();
      await loadInbox();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to dismiss attention", "忽略提醒失败"),
      );
    } finally {
      setBusyProposalId((current) => (current === taskId ? null : current));
    }
  };

  const toggleSelect = (taskId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  };

  const selectedVisibleCount = visibleTasks.filter((task) => selectedIds.has(task.id)).length;
  const allVisibleSelected =
    visibleTasks.length > 0 && selectedVisibleCount === visibleTasks.length;
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected;

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visibleTasks.map((task) => task.id)));
    }
  };

  const [retryingTaskId, setRetryingTaskId] = useState<string | null>(null);

  const handleRetryTask = async (taskId: string) => {
    setRetryingTaskId(taskId);
    setError(null);
    try {
      await retryTask(api, taskId);
      bumpBotvisEventVersion();
      await loadInbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to retry task", "重试任务失败"));
    } finally {
      setRetryingTaskId((current) => (current === taskId ? null : current));
    }
  };

  const runBatchAction = async (action: BatchTaskAction) => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    if (
      action === "delete" &&
      typeof window !== "undefined" &&
      !window.confirm(
        t(
          `Permanently delete ${ids.length} selected task(s)? Tasks with active runs must be cancelled first.`,
          `确定永久删除已选的 ${ids.length} 个任务吗？正在运行的任务需先取消。`,
        ),
      )
    ) {
      return;
    }
    setBusyBatch(action);
    setError(null);
    setBatchResult(null);
    try {
      const result = await api.batchTaskAction(action, ids);
      setBatchResult(result);
      setSelectedIds(new Set());
      bumpBotvisEventVersion();
      await loadInbox();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t(`Batch ${action} failed`, `批量操作 ${action} 失败`),
      );
    } finally {
      setBusyBatch(null);
    }
  };

  const handleCreateTask = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newTitle.trim()) return;
    setCreating(true);
    setError(null);
    try {
      await api.createTask({
        title: newTitle.trim(),
        description: newDescription.trim() || undefined,
        scope: newProjectId ? "project" : "global",
        primaryProjectId: newProjectId || null,
        priority: newPriority,
      });
      setNewTitle("");
      setNewDescription("");
      setShowCreate(false);
      bumpBotvisEventVersion();
      await loadInbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to create task", "创建任务失败"));
    } finally {
      setCreating(false);
    }
  };

  const unreadCount = tasks.filter((task) => !task.isRead).length;
  const needsActionCount = tasks.filter((task) => task.needsAction).length;
  const displayedUpdates = showAllUpdates
    ? decision.updates
    : decision.updates.slice(0, MAX_DEFAULT_UPDATES);

  const headerActions = (
    <div className="flex items-center gap-1.5">
      <div
        role="tablist"
        aria-label={t("Inbox view mode", "切换收件箱视图")}
        className="relative isolate inline-flex h-7 items-center gap-0.5 rounded-md border border-border bg-card p-0.5 text-xs"
      >
        <SlidingTabIndicator variant="compact" />
        <button
          type="button"
          role="tab"
          aria-selected={viewTab === "decision"}
          data-testid="botvis-inbox-tab-decision"
          onClick={() => setViewTab("decision")}
          className={`relative z-1 inline-flex h-full cursor-pointer items-center gap-1 rounded-sm px-2 text-xs transition-colors ${
            viewTab === "decision"
              ? "bg-background font-medium text-foreground shadow-2xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <InboxIcon className="size-3.5" />
          <span>{t("Inbox", "决策收件箱")}</span>
          {totalPendingInboxCount > 0 ? (
            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500/18 px-1 font-mono text-[10px] font-semibold tabular-nums text-amber-700 dark:text-amber-300">
              {totalPendingInboxCount}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={viewTab === "all"}
          data-testid="botvis-inbox-tab-all"
          onClick={() => setViewTab("all")}
          className={`relative z-1 inline-flex h-full cursor-pointer items-center gap-1 rounded-sm px-2 text-xs transition-colors ${
            viewTab === "all"
              ? "bg-background font-medium text-foreground shadow-2xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <ListTodoIcon className="size-3.5" />
          <span>{t("All Tasks", "全部任务")}</span>
        </button>
      </div>
      <Button
        size="xs"
        variant="ghost"
        onClick={() => {
          setBotvisActiveFeedbackId(null);
          void navigate({ to: "/$", params: { _splat: "feedback" } });
        }}
      >
        <MessageSquareHeartIcon className="size-3.5" />
        <span className="hidden sm:inline">{t("Feedback", "反馈客服")}</span>
      </Button>
      <Button size="xs" variant="outline" onClick={() => setShowCreate((prev) => !prev)}>
        <PlusIcon className="size-3.5" />
        {t("New Task", "新建任务")}
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={t("Refresh", "刷新")}
        disabled={loading}
        onClick={() => void loadInbox()}
      >
        <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
      </Button>
    </div>
  );

  const body = (
    <div className="mx-auto flex w-full max-w-[1080px] flex-col gap-4">
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              {viewTab === "decision"
                ? t("Decision Inbox", "决策收件箱")
                : t("All Tasks", "全部任务")}
            </h2>
            <p className="text-xs text-muted-foreground">
              {viewTab === "decision"
                ? t(
                    "Review Bot proposals, cross-project findings, and approvals. Quiet when nothing needs you.",
                    "集中拍板 Bot 提案、跨项目洞察与待审批事项；无大事时保持静默。",
                  )
                : t(
                    "View, filter, and batch-manage tasks across all Bots and projects.",
                    "统一查看、筛选与批量管理所有 Bot 及项目下的任务。",
                  )}
            </p>
          </div>
          {headerActions}
        </div>
      ) : null}

      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
          {error}
        </div>
      ) : null}

      {dispatchedBanner ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2 text-emerald-700 dark:text-emerald-300">
            <CheckCircle2Icon className="size-3.5 shrink-0" />
            <span className="truncate font-medium">
              {t(
                `Accepted and dispatched: ${dispatchedBanner.title}`,
                `已接受并派发执行：${dispatchedBanner.title}`,
              )}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {dispatchedBanner.conversationId ||
            dispatchedBanner.threadId ||
            dispatchedBanner.taskId ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => openConversationOrTask(dispatchedBanner)}
              >
                <ArrowUpRightIcon className="size-3" />
                {dispatchedBanner.conversationId || dispatchedBanner.threadId
                  ? t("Open Session", "打开执行会话")
                  : t("Inspect Task", "查看任务")}
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t("Close notice", "关闭提示")}
              onClick={() => setDispatchedBanner(null)}
            >
              <XIcon className="size-3" />
            </Button>
          </div>
        </div>
      ) : null}

      {/* Quick Create Task Form */}
      {showCreate ? (
        <form
          onSubmit={(e) => void handleCreateTask(e)}
          className="grid gap-3 workspace-card p-4 sm:grid-cols-2"
        >
          <div className="flex items-center justify-between border-b border-border pb-2.5 sm:col-span-2">
            <span className="text-xs font-semibold text-foreground">
              {t("Create Task", "新建任务")}
            </span>
            <span className="font-mono text-[11px] text-muted-foreground">
              {t("Added directly to priority queue", "直接加入优先级队列")}
            </span>
          </div>

          <label className="space-y-1 text-xs sm:col-span-2">
            <span className="font-medium text-foreground">{t("Task Title", "任务标题")}</span>
            <Input
              size="sm"
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder={t(
                "e.g. Run regression tests across web and server",
                "例如：运行 web 与 server 的回归测试",
              )}
            />
          </label>

          <label className="space-y-1 text-xs sm:col-span-2">
            <span className="font-medium text-foreground">{t("Description", "描述")}</span>
            <Input
              size="sm"
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              placeholder={t("Optional goal or acceptance criteria", "可选目标或验收标准")}
            />
          </label>

          <div className="space-y-1 text-xs">
            <span className="block font-medium text-foreground">
              {t("Primary Project", "主项目")}
            </span>
            <BotvisProjectPicker
              projects={projects}
              mode="single"
              selectedIds={newProjectId ? [newProjectId] : []}
              onChange={(ids) => setNewProjectId(ids[0] ?? "")}
              placeholder={t(
                "Global (unassigned) or search project...",
                "全局（未指定）或搜索项目...",
              )}
              compact
            />
          </div>

          <label className="space-y-1 text-xs">
            <span className="font-medium text-foreground">{t("Priority", "优先级")}</span>
            <Select
              items={prioritySelectItems}
              value={newPriority}
              onValueChange={(value) => {
                if (value) setNewPriority(value as InboxTaskPriority);
              }}
            >
              <SelectTrigger size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {prioritySelectItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </label>

          <div className="flex items-center justify-end gap-1.5 border-t border-border pt-2.5 sm:col-span-2">
            <Button type="button" size="xs" variant="ghost" onClick={() => setShowCreate(false)}>
              {t("Cancel", "取消")}
            </Button>
            <Button type="submit" size="xs" disabled={creating || !newTitle.trim()}>
              {creating ? t("Creating...", "创建中...") : t("Create Task", "创建任务")}
            </Button>
          </div>
        </form>
      ) : null}

      {viewTab === "decision" ? (
        <div className="flex flex-col gap-6" data-testid="botvis-decision-inbox">
          {/* Section 1: To do's (Pending Decisions) */}
          <section className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-semibold tracking-wide text-foreground">
                  {t("To do's", "待你拍板")}
                </h3>
                {totalPendingInboxCount > 0 ? (
                  <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-md bg-amber-500/15 px-1.5 font-mono text-[10px] font-semibold tabular-nums text-amber-700 dark:text-amber-300">
                    {totalPendingInboxCount}
                  </span>
                ) : null}
              </div>
              {totalPendingInboxCount > 0 ? (
                <span className="text-[11px] text-muted-foreground">
                  {t("Decide once, Bots handle the rest", "拍板即可，执行交给 Bot")}
                </span>
              ) : null}
            </div>

            {loading &&
            tasks.length === 0 &&
            approvals.length === 0 &&
            anomalyMemoryProposals.length === 0 &&
            unreadFeedbackReplies.length === 0 ? (
              <div className="workspace-card px-4 py-8 text-center text-xs text-muted-foreground">
                {t("Loading inbox...", "正在加载收件箱...")}
              </div>
            ) : totalPendingInboxCount === 0 ? (
              <div
                data-testid="botvis-inbox-quiet-empty"
                className="flex items-start gap-3 rounded-xl border border-border/80 bg-card px-4 py-3.5"
              >
                <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <div className="space-y-0.5">
                  <p className="text-xs font-medium text-foreground">
                    {t(
                      "All clear. Nothing needs your decision right now.",
                      "一切安好，暂无需要你拍板的事项。",
                    )}
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {t(
                      "When Bots submit findings, proposals, approvals, or when Botvis support replies to your feedback, they will surface here.",
                      "当 Bot 提交洞察、任务提案、待审批操作，或官方回复了你的问题反馈时，会集中出现在这里。",
                    )}
                  </p>
                </div>
              </div>
            ) : (
              <div className="grid gap-2.5">
                {/* Pending Anomaly Memory Optimization Suggestions */}
                {anomalyMemoryProposals.map((proposal) => {
                  const busy = busyMemoryProposalId === proposal.id;
                  const diag = proposal.diagnostic;
                  const targetProject = proposal.targetProjectId
                    ? projectMap.get(proposal.targetProjectId)
                    : null;
                  const minutesLabel = diag
                    ? (() => {
                        const sec = Math.max(1, Math.round(diag.durationMs / 1000));
                        if (sec < 60) return t(`${sec}s`, `${sec} 秒`);
                        const min = Math.floor(sec / 60);
                        return t(`${min}m`, `${min} 分钟`);
                      })()
                    : null;
                  return (
                    <div
                      key={proposal.id}
                      data-testid={`inbox-anomaly-memory-card-${proposal.id}`}
                      className="rounded-xl border border-amber-500/35 bg-amber-500/[0.05] p-3.5 transition-colors hover:border-amber-500/55"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                              <BrainIcon className="size-3" />
                              {t("Memory optimization", "记忆优化建议")}
                            </span>
                            {diag && minutesLabel ? (
                              <Badge variant="outline" size="sm">
                                {t(
                                  `${minutesLabel} · ${diag.toolCallCount} steps`,
                                  `${minutesLabel} · ${diag.toolCallCount} 步`,
                                )}
                              </Badge>
                            ) : null}
                            {proposal.proposedRecallMode === "on_demand" ? (
                              <Badge variant="secondary" size="sm">
                                {t("Always → On demand", "常驻 → 按需")}
                              </Badge>
                            ) : null}
                            {targetProject ? (
                              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                <FolderGit2Icon className="size-3" />
                                {targetProject.name}
                              </span>
                            ) : null}
                          </div>
                          <p className="text-[13px] font-medium text-foreground">
                            {proposal.proposedSummary ?? proposal.proposedContent}
                          </p>
                          <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                            {proposal.reason}
                          </p>
                          {diag?.originalContent ? (
                            <div className="rounded-lg border border-border/60 bg-background/70 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                              <span className="font-medium text-foreground/80">
                                {t("Original: ", "原记忆：")}
                              </span>
                              <span className="line-clamp-1">{diag.originalContent}</span>
                            </div>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            size="xs"
                            disabled={busy}
                            onClick={() => {
                              setMemoryDialogError(null);
                              setActiveMemoryProposal(proposal);
                            }}
                          >
                            <CheckIcon className="size-3.5" />
                            {t("Review diff", "查看优化建议")}
                          </Button>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                              void handleResolveAnomalyProposal(proposal, { decision: "accept" })
                            }
                          >
                            {t("Apply", "一键应用")}
                          </Button>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                              void handleResolveAnomalyProposal(proposal, { decision: "reject" })
                            }
                          >
                            <XIcon className="size-3.5" />
                            {t("Keep as is", "保持原样")}
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {/* Unread Official Feedback Replies */}
                {unreadFeedbackReplies.map((item) => {
                  const latestAdminReply = [...item.replies]
                    .reverse()
                    .find((reply) => reply.authorRole === "admin");
                  const headline =
                    item.title?.trim() ||
                    (item.message.split(/\r?\n/u)[0]?.trim() ?? "").slice(0, 72) ||
                    item.id;
                  return (
                    <div
                      key={`feedback-reply-${item.id}`}
                      data-testid={`inbox-feedback-reply-card-${item.id}`}
                      className="rounded-xl border border-emerald-500/40 bg-emerald-500/[0.04] p-3.5 transition-colors hover:border-emerald-500/65"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <button
                          type="button"
                          onClick={() => void openFeedbackReplyDetail(item)}
                          className="min-w-0 flex-1 cursor-pointer space-y-1.5 text-left"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                              <MessageSquareReplyIcon className="size-3" />
                              {t("Support Reply", "官方反馈回复")}
                            </span>
                            <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold text-primary">
                              {t(
                                `${item.unreadReplyCount} new`,
                                `${item.unreadReplyCount} 条新回复`,
                              )}
                            </span>
                            {latestAdminReply?.authorName ? (
                              <span className="text-[11px] text-muted-foreground">
                                {latestAdminReply.authorName}
                              </span>
                            ) : null}
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {formatRelativeTime(
                                latestAdminReply?.createdAt ?? item.lastReplyAt ?? item.updatedAt,
                              )}
                            </span>
                          </div>
                          <p className="text-[13px] font-medium text-foreground">{headline}</p>
                          {latestAdminReply ? (
                            <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                              {latestAdminReply.message}
                            </p>
                          ) : null}
                        </button>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button size="xs" onClick={() => void openFeedbackReplyDetail(item)}>
                            <ArrowUpRightIcon className="size-3.5" />
                            {t("View reply", "查看详细回复")}
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {/* Pending Approvals */}
                {decision.todoApprovals.map((approval) => {
                  const busy = busyApprovalId === approval.id;
                  const project = approval.projectId ? projectMap.get(approval.projectId) : null;
                  const bot = approval.botId ? botMap.get(approval.botId) : null;
                  return (
                    <div
                      key={approval.id}
                      data-testid={`inbox-approval-card-${approval.id}`}
                      className="rounded-xl border border-amber-500/35 bg-card p-3.5 transition-colors hover:border-amber-500/55"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                              <ShieldAlertIcon className="size-3" />
                              {t("Approval", "待审批")}
                            </span>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {approval.action}
                            </span>
                            {bot ? (
                              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                <BotIcon className="size-3" />
                                {bot.name}
                              </span>
                            ) : null}
                            {project ? (
                              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                <FolderGit2Icon className="size-3" />
                                {project.name}
                              </span>
                            ) : null}
                          </div>
                          <p className="text-[13px] font-medium text-foreground">
                            {approval.summary}
                          </p>
                          <p className="font-mono text-[11px] text-muted-foreground">
                            {t("Waiting", "等待")} {formatRelativeTime(approval.createdAt)} ·{" "}
                            {approval.riskLevel}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            size="xs"
                            disabled={busy}
                            onClick={() => void handleDecideApproval(approval, "approved")}
                          >
                            <CheckIcon className="size-3.5" />
                            {t("Approve", "批准")}
                          </Button>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void handleDecideApproval(approval, "rejected")}
                          >
                            <XIcon className="size-3.5" />
                            {t("Reject", "拒绝")}
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {/* Pending Bot Proposals & Findings */}
                {decision.todoProposals.map(({ task, proposal }) => {
                  const isFinding = proposal.kind === "finding";
                  const busy = busyProposalId === task.id;
                  const noteOpen = noteOpenTaskId === task.id;
                  const noteValue = noteByTaskId[task.id] ?? "";
                  const targetProjectIds =
                    proposal.targetProjectIds && proposal.targetProjectIds.length > 0
                      ? proposal.targetProjectIds
                      : task.primaryProjectId
                        ? [task.primaryProjectId]
                        : [];
                  const targetBot =
                    (proposal.targetBotId ? botMap.get(proposal.targetBotId) : null) ??
                    (task.assignedBotId ? botMap.get(task.assignedBotId) : null);

                  return (
                    <div
                      key={task.id}
                      data-testid={`inbox-proposal-card-${task.id}`}
                      className="workspace-card p-3.5 transition-colors hover:border-foreground/20"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                isFinding
                                  ? "bg-sky-500/14 text-sky-700 dark:text-sky-300"
                                  : "bg-amber-500/14 text-amber-700 dark:text-amber-300"
                              }`}
                            >
                              {isFinding ? (
                                <LightbulbIcon className="size-3" />
                              ) : (
                                <SparklesIcon className="size-3" />
                              )}
                              {isFinding ? t("Finding", "洞察") : t("Proposed Task", "任务提案")}
                            </span>
                            {task.priority === "urgent" || task.priority === "high" ? (
                              <Badge
                                variant={task.priority === "urgent" ? "error" : "warning"}
                                size="sm"
                              >
                                {t(
                                  PRIORITY_LABELS[task.priority][0],
                                  PRIORITY_LABELS[task.priority][1],
                                )}
                              </Badge>
                            ) : null}
                            {proposal.sourceLabel ? (
                              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                {proposal.sourceLabel}
                              </span>
                            ) : null}
                            {targetBot ? (
                              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                <BotIcon className="size-3" />
                                {targetBot.name}
                              </span>
                            ) : null}
                            {targetProjectIds.map((pid) => {
                              const project = projectMap.get(pid);
                              return (
                                <span
                                  key={pid}
                                  className="inline-flex items-center gap-1 text-[11px] text-muted-foreground"
                                >
                                  <FolderGit2Icon className="size-3" />
                                  {project?.name ?? pid}
                                </span>
                              );
                            })}
                          </div>

                          <div className="space-y-1">
                            <button
                              type="button"
                              onClick={() => openBotvisTaskDrawer(task.id)}
                              className="cursor-pointer text-left text-[13px] font-semibold text-foreground hover:underline"
                            >
                              {task.title}
                            </button>
                            {task.description ? (
                              <p className="text-xs leading-relaxed text-muted-foreground">
                                {task.description}
                              </p>
                            ) : null}
                          </div>

                          {proposal.evidence && proposal.evidence.length > 0 ? (
                            <ul className="space-y-0.5 border-l-2 border-border pl-2.5 text-[11px] text-muted-foreground">
                              {proposal.evidence.slice(0, 4).map((line) => (
                                <li key={`${task.id}-ev-${line}`} className="leading-snug">
                                  {line}
                                </li>
                              ))}
                            </ul>
                          ) : null}

                          {proposal.recommendation ? (
                            <div className="rounded-lg bg-muted/55 px-2.5 py-1.5 text-[11px] text-foreground/90">
                              <span className="font-medium text-foreground">
                                {t("Recommendation: ", "建议：")}
                              </span>
                              {proposal.recommendation}
                            </div>
                          ) : null}

                          {noteOpen ? (
                            <div className="flex items-center gap-1.5 pt-1">
                              <Input
                                size="sm"
                                value={noteValue}
                                onChange={(e) =>
                                  setNoteByTaskId((prev) => ({
                                    ...prev,
                                    [task.id]: e.target.value,
                                  }))
                                }
                                placeholder={t(
                                  "Add direction or constraint before running (e.g. make it opt-in)...",
                                  "补充决策或约束条件再执行（例如：默认做成 opt-in）...",
                                )}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && !e.shiftKey) {
                                    e.preventDefault();
                                    void handleResolveProposal(task, "accept");
                                  }
                                }}
                              />
                              <Button
                                size="xs"
                                disabled={busy}
                                onClick={() => void handleResolveProposal(task, "accept")}
                              >
                                {t("Run", "执行")}
                              </Button>
                            </div>
                          ) : null}

                          <div className="flex items-center gap-2 font-mono text-[10px] text-muted-foreground">
                            <span>
                              {t("Waiting", "等待")} {formatRelativeTime(task.createdAt)}
                            </span>
                            {task.sourceConversationId ? (
                              <button
                                type="button"
                                onClick={() =>
                                  openConversationOrTask({
                                    conversationId: task.sourceConversationId,
                                    botId: task.assignedBotId,
                                    taskId: task.id,
                                  })
                                }
                                className="cursor-pointer underline-offset-2 hover:text-foreground hover:underline"
                              >
                                {t("Source chat", "来源对话")}
                              </button>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          {isFinding ? (
                            <>
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={busy}
                                data-testid={`inbox-finding-ack-${task.id}`}
                                onClick={() => void handleResolveProposal(task, "acknowledge")}
                              >
                                <CheckIcon className="size-3.5" />
                                {t("Got it", "知道了")}
                              </Button>
                              <Button
                                size="xs"
                                disabled={busy}
                                data-testid={`inbox-proposal-accept-${task.id}`}
                                onClick={() => void handleResolveProposal(task, "accept")}
                              >
                                <ArrowUpRightIcon className="size-3.5" />
                                {t("Run as Task", "转为任务")}
                              </Button>
                            </>
                          ) : (
                            <Button
                              size="xs"
                              disabled={busy}
                              data-testid={`inbox-proposal-accept-${task.id}`}
                              onClick={() => void handleResolveProposal(task, "accept")}
                            >
                              <CheckIcon className="size-3.5" />
                              {busy ? t("Accepting...", "派发中...") : t("Accept", "接受并执行")}
                            </Button>
                          )}
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={busy}
                            title={t("Accept with direction note", "附带指令接受")}
                            aria-label={t("Accept with direction note", "附带指令接受")}
                            onClick={() =>
                              setNoteOpenTaskId((current) => (current === task.id ? null : task.id))
                            }
                          >
                            <MessageSquarePlusIcon className="size-3.5" />
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={busy}
                            data-testid={`inbox-proposal-dismiss-${task.id}`}
                            onClick={() => void handleResolveProposal(task, "dismiss")}
                          >
                            {t("Dismiss", "忽略")}
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {/* Needs-user / Blocked / Failed Attention Tasks */}
                {decision.todoAttention.map((task) => {
                  const busy = busyProposalId === task.id;
                  const project = task.primaryProjectId
                    ? projectMap.get(task.primaryProjectId)
                    : null;
                  const bot = task.assignedBotId ? botMap.get(task.assignedBotId) : null;
                  const summary = getInboxTaskSummary(task);
                  const sessionTarget = extractTaskSessionTarget(task);
                  const openTarget = {
                    conversationId:
                      sessionTarget?.kind === "conversation"
                        ? sessionTarget.conversationId
                        : sessionTarget?.kind === "thread"
                          ? null
                          : task.sourceConversationId,
                    threadId: sessionTarget?.kind === "thread" ? sessionTarget.threadId : null,
                    botId: resolveTaskTargetBotId(task),
                    taskId: task.id,
                  };
                  return (
                    <div
                      key={task.id}
                      data-testid={`inbox-attention-card-${task.id}`}
                      className="workspace-card p-3.5 transition-colors hover:border-foreground/20"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <TaskStatusBadge status={task.status} task={task} />
                            {bot ? (
                              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                <BotIcon className="size-3" />
                                {bot.name}
                              </span>
                            ) : null}
                            {project ? (
                              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                <FolderGit2Icon className="size-3" />
                                {project.name}
                              </span>
                            ) : null}
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {formatRelativeTime(task.updatedAt)}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => openConversationOrTask(openTarget)}
                            className="cursor-pointer text-left text-[13px] font-medium text-foreground hover:underline"
                          >
                            {task.title}
                          </button>
                          {summary ? (
                            <p className="line-clamp-2 text-xs text-muted-foreground">{summary}</p>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => openConversationOrTask(openTarget)}
                          >
                            <ExternalLinkIcon className="size-3" />
                            {openTarget.conversationId || openTarget.threadId
                              ? t("Open Chat", "去处理")
                              : t("Inspect", "详情")}
                          </Button>
                          {canRetryTask(task) ? (
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={retryingTaskId === task.id}
                              onClick={() => void handleRetryTask(task.id)}
                            >
                              <RotateCcwIcon className="size-3" />
                              {t("Retry", "重试")}
                            </Button>
                          ) : null}
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => void handleDismissAttention(task.id)}
                          >
                            {t("Dismiss", "忽略")}
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 2: Recent Support Replies (Already read) */}
          {readFeedbackReplies.length > 0 ? (
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-xs font-semibold tracking-wide text-foreground">
                    {t("Support Replies", "历史反馈回复")}
                  </h3>
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {readFeedbackReplies.length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setBotvisActiveFeedbackId(null);
                    void navigate({ to: "/$", params: { _splat: "feedback" } });
                  }}
                  className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
                >
                  {t("Open Feedback Center", "进入反馈中心")}
                </button>
              </div>
              <div className="divide-y divide-border overflow-hidden workspace-card">
                {readFeedbackReplies.slice(0, 5).map((item) => {
                  const latestAdminReply = [...item.replies]
                    .reverse()
                    .find((reply) => reply.authorRole === "admin");
                  const headline =
                    item.title?.trim() ||
                    (item.message.split(/\r?\n/u)[0]?.trim() ?? "").slice(0, 72) ||
                    item.id;
                  return (
                    <button
                      key={`read-feedback-${item.id}`}
                      type="button"
                      onClick={() => void openFeedbackReplyDetail(item)}
                      className="flex w-full cursor-pointer items-start justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/35"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/12 px-2 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">
                            <MessageSquareReplyIcon className="size-3" />
                            {t("Replied", "已回复")}
                          </span>
                          <span className="truncate text-xs font-medium text-foreground">
                            {headline}
                          </span>
                        </div>
                        {latestAdminReply ? (
                          <p className="line-clamp-1 text-[11px] text-muted-foreground">
                            {latestAdminReply.message}
                          </p>
                        ) : null}
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                        {formatRelativeTime(
                          latestAdminReply?.createdAt ?? item.lastReplyAt ?? item.updatedAt,
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* Section 3: Updates (Background progress & recent outcomes) */}
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-semibold tracking-wide text-foreground">
                  {t("Updates", "后台进展")}
                </h3>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {decision.updates.length}
                </span>
              </div>
              {decision.updates.length > MAX_DEFAULT_UPDATES ? (
                <button
                  type="button"
                  onClick={() => setShowAllUpdates((prev) => !prev)}
                  className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
                >
                  {showAllUpdates
                    ? t("Show recent", "仅看最近")
                    : t(
                        `Show all (${decision.updates.length})`,
                        `展开全部 (${decision.updates.length})`,
                      )}
                </button>
              ) : null}
            </div>

            {displayedUpdates.length === 0 ? (
              <div className="rounded-xl border border-border bg-card/40 px-4 py-6 text-center text-xs text-muted-foreground">
                {t("No background updates yet.", "暂无后台执行进展。")}
              </div>
            ) : (
              <div className="divide-y divide-border overflow-hidden workspace-card">
                {displayedUpdates.map((task) => {
                  const project = task.primaryProjectId
                    ? projectMap.get(task.primaryProjectId)
                    : null;
                  const bot = task.assignedBotId ? botMap.get(task.assignedBotId) : null;
                  const proposal = readInboxProposal(task);
                  const summary = getInboxTaskSummary(task);
                  const isActive =
                    task.status === "in_progress" ||
                    task.status === "queued" ||
                    task.activeRunCount > 0;
                  const sessionTarget = extractTaskSessionTarget(task);
                  const targetConversationId =
                    sessionTarget?.kind === "conversation"
                      ? sessionTarget.conversationId
                      : sessionTarget?.kind === "thread"
                        ? null
                        : (proposal?.dispatchedConversationId ?? task.sourceConversationId);
                  const targetThreadId =
                    sessionTarget?.kind === "thread"
                      ? sessionTarget.threadId
                      : (proposal?.dispatchedThreadId ?? null);

                  return (
                    <div
                      key={task.id}
                      className="flex items-start justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-muted/35"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          openConversationOrTask({
                            conversationId: targetConversationId,
                            threadId: targetThreadId,
                            botId: proposal?.targetBotId ?? resolveTaskTargetBotId(task),
                            taskId: proposal?.dispatchedTaskId ?? task.id,
                          })
                        }
                        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left"
                      >
                        {isActive ? (
                          <BreathingStatusDot
                            className="mt-1.5 size-2"
                            dotClassName="bg-sky-500"
                            haloClassName="bg-sky-500/45"
                          />
                        ) : (
                          <span
                            aria-hidden="true"
                            className={`mt-1.5 size-2 shrink-0 rounded-full ${
                              task.status === "done"
                                ? "bg-emerald-500/80"
                                : task.status === "failed"
                                  ? "bg-destructive"
                                  : "bg-muted-foreground/45"
                            }`}
                          />
                        )}
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-foreground">
                              {task.title}
                            </span>
                            {proposal?.resolution ? (
                              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                {proposal.resolution === "accepted"
                                  ? t("Accepted", "已接受")
                                  : proposal.resolution === "acknowledged"
                                    ? t("Acknowledged", "已知悉")
                                    : t("Dismissed", "已忽略")}
                              </span>
                            ) : null}
                            {project ? (
                              <span className="text-[11px] text-muted-foreground">
                                {project.name}
                              </span>
                            ) : bot ? (
                              <span className="text-[11px] text-muted-foreground">{bot.name}</span>
                            ) : null}
                          </div>
                          {summary ? (
                            <p className="line-clamp-1 text-[11px] text-muted-foreground">
                              {summary}
                            </p>
                          ) : null}
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-2 pt-0.5">
                        {proposal?.resolution === "dismissed" ||
                        proposal?.resolution === "acknowledged" ? (
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={busyProposalId === task.id}
                            onClick={() => void handleResolveProposal(task, "reopen")}
                          >
                            <RotateCcwIcon className="size-3" />
                            {t("Reopen", "重开")}
                          </Button>
                        ) : null}
                        <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                          {formatRelativeTime(task.updatedAt)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      ) : (
        /* Full Filter & Batch Management View */
        <div className="flex flex-col gap-3.5" data-testid="botvis-all-tasks-view">
          <div className="flex flex-wrap items-center gap-2 workspace-card p-2.5">
            <div className="inline-flex items-center rounded-md border border-border bg-background p-0.5 text-xs">
              {(
                [
                  ["all", t("All", "全部"), tasks.length],
                  ["unread", t("Unread", "未读"), unreadCount],
                  ["needs_action", t("Needs Action", "待处理"), needsActionCount],
                ] as const
              ).map(([value, label, count]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setReadFilter(value)}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs transition-colors ${
                    readFilter === value
                      ? "bg-muted font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <span>{label}</span>
                  <span className="font-mono text-[10px] tabular-nums opacity-75">{count}</span>
                </button>
              ))}
            </div>

            <div className="w-36">
              <Select
                items={statusSelectItems}
                value={statusFilter || ALL_SENTINEL}
                onValueChange={(value) =>
                  setStatusFilter(!value || value === ALL_SENTINEL ? "" : (value as TaskStatus))
                }
              >
                <SelectTrigger size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {statusSelectItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>

            <div className="min-w-44 flex-1 sm:max-w-64">
              <Input
                size="sm"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("Search tasks...", "搜索任务...")}
              />
            </div>

            {selectedIds.size > 0 ? (
              <div className="ml-auto flex flex-wrap items-center gap-1">
                <span className="px-1 font-mono text-[11px] tabular-nums text-muted-foreground">
                  {selectedIds.size} {t("selected", "已选")}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busyBatch !== null}
                  onClick={() => void runBatchAction("mark_read")}
                >
                  <CheckCheckIcon className="size-3" />
                  {t("Mark Read", "标为已读")}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busyBatch !== null}
                  onClick={() => void runBatchAction("archive")}
                >
                  <ArchiveIcon className="size-3" />
                  {t("Archive", "归档")}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busyBatch !== null}
                  onClick={() => void runBatchAction("cancel")}
                >
                  <XCircleIcon className="size-3" />
                  {t("Cancel", "取消")}
                </Button>
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={busyBatch !== null}
                  onClick={() => void runBatchAction("delete")}
                >
                  <Trash2Icon className="size-3" />
                  {t("Delete", "删除")}
                </Button>
              </div>
            ) : null}
          </div>

          {batchResult ? (
            <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              {t(
                `Batch ${batchResult.action}: ${batchResult.succeeded} succeeded, ${batchResult.skipped} skipped, ${batchResult.failed} failed.`,
                `批量 ${batchResult.action}：成功 ${batchResult.succeeded}，跳过 ${batchResult.skipped}，失败 ${batchResult.failed}。`,
              )}
            </div>
          ) : null}

          <div className="overflow-hidden workspace-card">
            <div className="flex items-center justify-between border-b border-border px-3.5 py-2 text-xs text-muted-foreground">
              <label className="inline-flex cursor-pointer items-center gap-2">
                <Checkbox
                  checked={allVisibleSelected}
                  indeterminate={someVisibleSelected}
                  onCheckedChange={toggleSelectAll}
                />
                <span>
                  {visibleTasks.length} {t("task(s)", "条任务")}
                </span>
              </label>
            </div>

            {visibleTasks.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-muted-foreground">
                {t("No matching tasks.", "没有匹配的任务。")}
              </div>
            ) : (
              <div className="divide-y divide-border">
                {visibleTasks.map((task) => {
                  const project = task.primaryProjectId
                    ? projectMap.get(task.primaryProjectId)
                    : null;
                  return (
                    <div
                      key={task.id}
                      className="flex items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-muted/35"
                    >
                      <Checkbox
                        checked={selectedIds.has(task.id)}
                        onCheckedChange={() => toggleSelect(task.id)}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <TaskStatusBadge status={task.status} task={task} />
                          <button
                            type="button"
                            onClick={() => openBotvisTaskDrawer(task.id)}
                            className={`cursor-pointer truncate text-left text-xs hover:underline ${
                              task.isRead
                                ? "font-medium text-foreground"
                                : "font-semibold text-foreground"
                            }`}
                          >
                            {task.title}
                          </button>
                          {project ? (
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {project.name}
                            </span>
                          ) : null}
                        </div>
                        {task.description ? (
                          <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                            {task.description}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                          {formatRelativeTime(task.updatedAt)}
                        </span>
                        {canRetryTask(task) ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={retryingTaskId === task.id}
                            onClick={() => void handleRetryTask(task.id)}
                          >
                            <RotateCcwIcon className="size-3" />
                            <span className="hidden sm:inline">
                              {retryingTaskId === task.id
                                ? t("Retrying...", "重试中...")
                                : t("Retry", "重试")}
                            </span>
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
      {activeMemoryProposal ? (
        <MemoryProposalDialog
          key={activeMemoryProposal.id}
          open
          proposal={activeMemoryProposal}
          pendingCount={anomalyMemoryProposals.length}
          botName={
            activeMemoryProposal.botId && activeMemoryProposal.botId !== "global"
              ? (botMap.get(activeMemoryProposal.botId)?.name ?? null)
              : null
          }
          projects={projects}
          defaultProjectId={activeMemoryProposal.targetProjectId}
          submitting={busyMemoryProposalId === activeMemoryProposal.id}
          error={memoryDialogError}
          onDismiss={() => {
            setMemoryDialogError(null);
            setActiveMemoryProposal(null);
          }}
          onSave={(input) => void handleResolveAnomalyProposal(activeMemoryProposal, input)}
          onReject={() =>
            void handleResolveAnomalyProposal(activeMemoryProposal, { decision: "reject" })
          }
        />
      ) : null}
    </div>
  );

  if (embedded) return body;

  return (
    <BotvisShell section="inbox" title={t("Decision Inbox", "决策收件箱")} actions={headerActions}>
      {body}
    </BotvisShell>
  );
}

export default function BotvisInboxView() {
  return <BotvisInboxContent embedded={false} />;
}
