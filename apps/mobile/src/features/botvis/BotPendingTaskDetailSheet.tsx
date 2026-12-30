import type { EnvironmentId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import {
  SafeAreaProvider,
  SafeAreaView,
  initialWindowMetrics,
} from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { botvisMobileApi } from "./api";
import {
  canDismissBotTaskAttention,
  canRetryBotTask,
  extractBotTaskSessionTarget,
  extractProposalDispatchedSessionTarget,
  formatApprovalPayloadPreview,
  isPendingBotInboxProposal,
  readBotInboxProposal,
  type BotPendingTaskSessionTarget,
} from "./botPendingActions.logic";
import {
  formatRelativeTime,
  formatShortTime,
  useBotvisMobileLocale,
  useBotvisMobileText,
} from "./i18n";
import type {
  BotApprovalRequest,
  BotInboxProposalDecision,
  BotInboxTask,
  BotTaskDetail,
  TaskStatus,
} from "./types";

export type BotPendingDetailTarget =
  | { readonly kind: "task"; readonly task: BotInboxTask }
  | { readonly kind: "approval"; readonly approval: BotApprovalRequest };

export interface BotPendingTaskDetailSheetProps {
  readonly visible: boolean;
  readonly environmentId: EnvironmentId;
  readonly currentConversationId: string | null;
  readonly target: BotPendingDetailTarget | null;
  readonly canOperateThread: boolean;
  readonly onClose: () => void;
  readonly onOpenSession: (target: BotPendingTaskSessionTarget) => void;
  readonly onMutated: () => void;
}

function taskStatusLabel(status: TaskStatus, t: (en: string, zh: string) => string): string {
  switch (status) {
    case "idea":
      return t("Inbox Item", "收件箱");
    case "queued":
      return t("Queued", "排队中");
    case "in_progress":
      return t("In Progress", "进行中");
    case "needs_user":
      return t("Needs confirmation", "待确认");
    case "approval":
      return t("Awaiting approval", "待审批");
    case "blocked":
      return t("Blocked", "已阻塞");
    case "failed":
      return t("Failed", "执行失败");
    case "to_verify":
      return t("To Verify", "待验收");
    case "done":
      return t("Done", "已完成");
    case "cancelled":
      return t("Cancelled", "已取消");
    default:
      return t("Needs action", "待处理");
  }
}

function approvalStatusLabel(
  status: BotApprovalRequest["status"],
  t: (en: string, zh: string) => string,
): string {
  switch (status) {
    case "approved":
      return t("Approved", "已批准");
    case "rejected":
      return t("Rejected", "已拒绝");
    default:
      return t("Pending", "待审批");
  }
}

function riskLevelLabel(
  riskLevel: string | undefined,
  t: (en: string, zh: string) => string,
): string | null {
  switch (riskLevel) {
    case "critical":
      return t("Critical risk", "极高风险");
    case "high":
      return t("High risk", "高风险");
    case "medium":
      return t("Medium risk", "中风险");
    case "low":
      return t("Low risk", "低风险");
    default:
      return riskLevel ?? null;
  }
}

function runStatusLabel(status: string, t: (en: string, zh: string) => string): string {
  switch (status) {
    case "running":
      return t("Running", "运行中");
    case "completed":
    case "succeeded":
      return t("Completed", "已完成");
    case "failed":
    case "error":
      return t("Failed", "失败");
    case "cancelled":
      return t("Cancelled", "已取消");
    case "paused":
      return t("Paused", "已暂停");
    default:
      return status;
  }
}

function resolveErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function resolveDispatchedSessionTarget(res: {
  readonly dispatchedConversationId: string | null;
  readonly dispatchedThreadId: string | null;
}): BotPendingTaskSessionTarget | null {
  if (res.dispatchedConversationId) {
    return { kind: "conversation", conversationId: res.dispatchedConversationId };
  }
  if (res.dispatchedThreadId) {
    return { kind: "thread", threadId: res.dispatchedThreadId };
  }
  return null;
}

const MAX_CACHED_TASK_DETAILS = 32;
const INITIAL_VISIBLE_CHILD_TASKS = 12;

interface CachedTaskDetailEntry {
  readonly detail: BotTaskDetail;
  readonly serialized: string;
}

const taskDetailCache = new Map<string, CachedTaskDetailEntry>();
const taskDetailCacheListeners = new Set<() => void>();

function makeTaskDetailCacheKey(environmentId: EnvironmentId, taskId: string): string {
  return `${String(environmentId)}::${taskId}`;
}

function subscribeTaskDetailCache(listener: () => void): () => void {
  taskDetailCacheListeners.add(listener);
  return () => {
    taskDetailCacheListeners.delete(listener);
  };
}

function writeCachedTaskDetail(
  environmentId: EnvironmentId,
  taskId: string,
  detail: BotTaskDetail,
): void {
  const key = makeTaskDetailCacheKey(environmentId, taskId);
  const serialized = JSON.stringify(detail);
  const existing = taskDetailCache.get(key);
  if (existing && existing.serialized === serialized) {
    return;
  }
  taskDetailCache.delete(key);
  taskDetailCache.set(key, { detail, serialized });
  if (taskDetailCache.size > MAX_CACHED_TASK_DETAILS) {
    const oldestKey = taskDetailCache.keys().next().value;
    if (oldestKey !== undefined) {
      taskDetailCache.delete(oldestKey);
    }
  }
  for (const listener of taskDetailCacheListeners) {
    listener();
  }
}

export function BotPendingTaskDetailSheet(props: BotPendingTaskDetailSheetProps) {
  const { visible, target, onClose } = props;
  const resetKey = target
    ? target.kind === "task"
      ? `task:${target.task.id}`
      : `approval:${target.approval.id}`
    : "empty";

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
      onRequestClose={onClose}
    >
      {visible && target ? (
        <BotPendingTaskDetailSheetBody key={resetKey} {...props} target={target} />
      ) : null}
    </Modal>
  );
}

interface BotPendingTaskDetailSheetBodyProps extends Omit<
  BotPendingTaskDetailSheetProps,
  "target"
> {
  readonly target: BotPendingDetailTarget;
}

function BotPendingTaskDetailSheetBody(props: BotPendingTaskDetailSheetBodyProps) {
  const {
    environmentId,
    currentConversationId,
    target,
    canOperateThread,
    onClose,
    onOpenSession,
    onMutated,
  } = props;
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();

  const rootTaskId = target.kind === "task" ? target.task.id : target.approval.taskId;
  const [navStack, setNavStack] = useState<ReadonlyArray<string>>([]);
  const activeTaskId = navStack[navStack.length - 1] ?? rootTaskId;

  const getCachedDetail = useCallback(
    () =>
      activeTaskId
        ? (taskDetailCache.get(makeTaskDetailCacheKey(environmentId, activeTaskId))?.detail ?? null)
        : null,
    [activeTaskId, environmentId],
  );
  const cachedDetail = useSyncExternalStore(
    subscribeTaskDetailCache,
    getCachedDetail,
    getCachedDetail,
  );

  const [fetchStatus, setFetchStatus] = useState<{
    readonly settledTaskId: string | null;
    readonly errorTaskId: string | null;
    readonly error: string | null;
  }>({ settledTaskId: null, errorTaskId: null, error: null });
  const [refreshing, setRefreshing] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState(false);
  const [proposalNoteOpen, setProposalNoteOpen] = useState(false);
  const [proposalNote, setProposalNote] = useState("");
  const [expandedChildTasksForId, setExpandedChildTasksForId] = useState<string | null>(null);
  const [dispatchedSession, setDispatchedSession] = useState<{
    readonly taskId: string;
    readonly target: BotPendingTaskSessionTarget | null;
  } | null>(null);

  const fetchDetail = useCallback(
    async (taskId: string, opts?: { readonly isRefresh?: boolean }) => {
      if (opts?.isRefresh) {
        setRefreshing(true);
      }
      try {
        const next = await botvisMobileApi.getTaskDetail(environmentId, taskId);
        writeCachedTaskDetail(environmentId, taskId, next);
        setFetchStatus((prev) =>
          prev.settledTaskId === taskId && prev.errorTaskId !== taskId
            ? prev
            : { settledTaskId: taskId, errorTaskId: null, error: null },
        );
      } catch (err) {
        const message = resolveErrorMessage(
          err,
          t("Failed to load task details", "加载任务详情失败"),
        );
        setFetchStatus({
          settledTaskId: taskId,
          errorTaskId: taskId,
          error: message,
        });
      }
      setRefreshing(false);
    },
    [environmentId, t],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load full task detail whenever the sheet opens or navigates to another task
  useEffect(() => {
    if (!activeTaskId) {
      return;
    }
    let cancelled = false;
    let frameId: number | null = null;
    const runFetch = () => {
      void botvisMobileApi
        .getTaskDetail(environmentId, activeTaskId)
        .then((next) => {
          if (cancelled) return;
          writeCachedTaskDetail(environmentId, activeTaskId, next);
          setFetchStatus((prev) =>
            prev.settledTaskId === activeTaskId && prev.errorTaskId !== activeTaskId
              ? prev
              : { settledTaskId: activeTaskId, errorTaskId: null, error: null },
          );
        })
        .catch((err) => {
          if (cancelled) return;
          const message = resolveErrorMessage(
            err,
            t("Failed to load task details", "加载任务详情失败"),
          );
          setFetchStatus({
            settledTaskId: activeTaskId,
            errorTaskId: activeTaskId,
            error: message,
          });
        });
    };

    if (typeof requestAnimationFrame === "function") {
      frameId = requestAnimationFrame(() => {
        frameId = null;
        if (!cancelled) {
          runFetch();
        }
      });
    } else {
      runFetch();
    }

    return () => {
      cancelled = true;
      if (frameId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(frameId);
      }
    };
  }, [activeTaskId, environmentId, t]);

  const detail = cachedDetail;
  const loading =
    Boolean(activeTaskId) && detail === null && fetchStatus.settledTaskId !== activeTaskId;
  const loadError = fetchStatus.errorTaskId === activeTaskId ? fetchStatus.error : null;
  const showAllChildTasks = expandedChildTasksForId === activeTaskId;
  const visibleChildTasks =
    detail && !showAllChildTasks && detail.childTasks.length > INITIAL_VISIBLE_CHILD_TASKS
      ? detail.childTasks.slice(0, INITIAL_VISIBLE_CHILD_TASKS)
      : (detail?.childTasks ?? []);
  const hiddenChildTasksCount = detail ? detail.childTasks.length - visibleChildTasks.length : 0;

  const initialTask =
    target.kind === "task" && activeTaskId === target.task.id ? target.task : null;
  const initialApproval =
    target.kind === "approval" && activeTaskId === target.approval.taskId ? target.approval : null;

  const effectiveTask = detail?.task ?? initialTask;
  const approvals: ReadonlyArray<BotApprovalRequest> =
    detail && detail.approvals.length > 0
      ? detail.approvals
      : initialApproval
        ? [initialApproval]
        : [];
  const inboxProposal = readBotInboxProposal(effectiveTask);
  const pendingProposal = isPendingBotInboxProposal(effectiveTask);

  const sessionTarget = effectiveTask ? extractBotTaskSessionTarget(effectiveTask) : null;
  const isCurrentConv =
    sessionTarget?.kind === "conversation" &&
    currentConversationId !== null &&
    sessionTarget.conversationId === currentConversationId;
  const showOpenSession = sessionTarget !== null && !isCurrentConv;
  const showRetry = effectiveTask ? canRetryBotTask(effectiveTask) : false;
  const showDismiss =
    effectiveTask !== null && canDismissBotTaskAttention(effectiveTask) && !pendingProposal;

  const resolvedDispatchedTarget =
    (dispatchedSession && dispatchedSession.taskId === activeTaskId
      ? dispatchedSession.target
      : null) ?? extractProposalDispatchedSessionTarget(inboxProposal);

  const handleCopyTaskId = () => {
    if (!activeTaskId) return;
    copyTextWithHaptic(activeTaskId, { target: "task-id", feedback: "selection" });
    setCopiedId(true);
  };

  const handleDecideApproval = async (
    approval: BotApprovalRequest,
    decision: "approved" | "rejected",
  ) => {
    if (!canOperateThread || busyKey !== null) return;
    setBusyKey(`apr:${approval.id}`);
    void Haptics.selectionAsync();
    try {
      await botvisMobileApi.decideApproval(environmentId, approval.id, decision);
      onMutated();
      if (activeTaskId) {
        await fetchDetail(activeTaskId);
      }
    } catch (error) {
      Dialog.alert(
        t("Action failed", "操作失败"),
        resolveErrorMessage(error, t("Request failed", "请求失败")),
      );
    }
    setBusyKey(null);
  };

  const handleResolveProposal = async (decision: BotInboxProposalDecision) => {
    if (!activeTaskId || !canOperateThread || busyKey !== null) return;
    setBusyKey(`proposal:${decision}`);
    void Haptics.selectionAsync();
    const trimmedNote = proposalNote.trim();
    const note = trimmedNote.length > 0 ? trimmedNote : undefined;
    const closesAfterResolve = decision === "acknowledge" || decision === "dismiss";
    let resolvedOk = false;
    try {
      const res = await botvisMobileApi.resolveInboxProposal(environmentId, activeTaskId, {
        decision,
        note,
      });
      if (decision === "accept") {
        setDispatchedSession({
          taskId: activeTaskId,
          target: resolveDispatchedSessionTarget(res),
        });
      } else {
        setDispatchedSession((prev) => (prev?.taskId === activeTaskId ? null : prev));
      }
      setProposalNote("");
      setProposalNoteOpen(false);
      onMutated();
      resolvedOk = true;
      if (!closesAfterResolve) {
        await fetchDetail(activeTaskId);
      }
    } catch (error) {
      Dialog.alert(
        t("Action failed", "处理提案失败"),
        resolveErrorMessage(error, t("Request failed", "请求失败")),
      );
    }
    setBusyKey(null);
    if (resolvedOk && closesAfterResolve) {
      onClose();
    }
  };

  const handleRetryTask = async () => {
    if (!activeTaskId || !canOperateThread || busyKey !== null) return;
    setBusyKey("retry");
    void Haptics.selectionAsync();
    try {
      await botvisMobileApi.batchTaskAction(
        environmentId,
        "retry",
        [activeTaskId],
        "mobile_user_retry",
      );
      onMutated();
      await fetchDetail(activeTaskId);
    } catch (error) {
      Dialog.alert(
        t("Could not retry task", "重试任务失败"),
        resolveErrorMessage(error, t("Request failed", "请求失败")),
      );
    }
    setBusyKey(null);
  };

  const handleDismissTask = async () => {
    if (!activeTaskId || !canOperateThread || busyKey !== null) return;
    setBusyKey("dismiss");
    void Haptics.selectionAsync();
    try {
      await botvisMobileApi.batchTaskAction(
        environmentId,
        "dismiss_attention",
        [activeTaskId],
        "mobile_user_confirmed",
      );
      onMutated();
      onClose();
    } catch (error) {
      Dialog.alert(
        t("Action failed", "操作失败"),
        resolveErrorMessage(error, t("Request failed", "请求失败")),
      );
    }
    setBusyKey(null);
  };

  const sheetTitle =
    target.kind === "approval" && navStack.length === 0
      ? t("Approval Details", "审批详情")
      : inboxProposal?.kind === "finding"
        ? t("Finding Details", "洞察详情")
        : inboxProposal?.kind === "proposed_task"
          ? t("Proposal Details", "提案详情")
          : t("Pending Item Details", "待处理详情");

  const headerSubtitle = effectiveTask?.updatedAt
    ? t("Updated {time}", "更新于 {time}").replace(
        "{time}",
        formatRelativeTime(effectiveTask.updatedAt, locale),
      )
    : initialApproval?.createdAt
      ? formatRelativeTime(initialApproval.createdAt, locale)
      : undefined;

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics} style={{ flex: 1 }}>
      <View className="flex-1 bg-sheet">
        <SafeAreaView
          edges={Platform.OS === "ios" ? ["bottom"] : ["top", "bottom"]}
          style={{ flex: 1 }}
        >
          {Platform.OS === "ios" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Close details", "关闭详情")}
              onPress={onClose}
              className="items-center pt-2 pb-0.5"
            >
              <View className="h-1 w-9 rounded-full bg-border" />
            </Pressable>
          ) : null}
          <SheetHeader
            presentation="inline"
            title={sheetTitle}
            subtitle={headerSubtitle}
            onClose={onClose}
            accessibilityLabel={t("Close details", "关闭详情")}
          />

          {navStack.length > 0 ? (
            <View className="border-b border-border-subtle px-4 pb-2.5">
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void Haptics.selectionAsync();
                  setNavStack((prev) => prev.slice(0, -1));
                }}
                className="flex-row items-center gap-1.5 self-start rounded-lg bg-subtle px-2.5 py-1 active:opacity-75"
              >
                <SymbolView name="chevron.left" size={12} tintColorClassName="accent-foreground" />
                <Text textRole="micro" className="font-t3-medium text-foreground">
                  {t("Back to previous task", "返回上一项")}
                </Text>
              </Pressable>
            </View>
          ) : null}

          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            className="flex-1"
          >
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              className="flex-1"
              contentContainerClassName="gap-3.5 px-4 pt-3.5 pb-8"
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={() => {
                    if (activeTaskId) {
                      void fetchDetail(activeTaskId, { isRefresh: true });
                    }
                  }}
                />
              }
            >
              {loadError ? (
                <View className="flex-row items-center justify-between gap-2 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5">
                  <Text textRole="footnote" className="min-w-0 flex-1 text-foreground">
                    {loadError}
                  </Text>
                  {activeTaskId ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void fetchDetail(activeTaskId)}
                      className="shrink-0 rounded-lg border border-border bg-card px-2.5 py-1 active:opacity-75"
                    >
                      <Text textRole="micro" className="font-t3-medium text-foreground">
                        {t("Retry", "重试")}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}

              {/* Task Header Card */}
              <View className="gap-2.5 rounded-2xl border border-border-subtle bg-card p-3.5">
                <View className="flex-row flex-wrap items-center gap-1.5">
                  {inboxProposal ? (
                    <View
                      className={cn(
                        "rounded-full px-2 py-0.5",
                        inboxProposal.kind === "finding"
                          ? "bg-adaptive-sky-500-a12-a16"
                          : "bg-adaptive-amber-500-a12-a16",
                      )}
                    >
                      <Text
                        textRole="micro"
                        className={cn(
                          "font-t3-semibold",
                          inboxProposal.kind === "finding"
                            ? "text-adaptive-sky-700-300"
                            : "text-adaptive-amber-700-300",
                        )}
                      >
                        {inboxProposal.kind === "finding"
                          ? t("Inbox Finding", "收件箱洞察")
                          : t("Proposed Task", "任务提案")}
                      </Text>
                    </View>
                  ) : null}

                  {effectiveTask ? (
                    <View className="rounded-full bg-adaptive-amber-500-a12-a16 px-2 py-0.5">
                      <Text textRole="micro" className="font-t3-medium text-adaptive-amber-700-300">
                        {pendingProposal
                          ? inboxProposal?.kind === "finding"
                            ? t("Needs Review", "待查看")
                            : t("Action Needed", "待确认")
                          : inboxProposal?.resolution === "acknowledged"
                            ? t("Acknowledged", "已知悉")
                            : inboxProposal?.resolution === "accepted"
                              ? t("Accepted", "已接受")
                              : inboxProposal?.resolution === "dismissed"
                                ? t("Dismissed", "已忽略")
                                : taskStatusLabel(effectiveTask.status, t)}
                      </Text>
                    </View>
                  ) : null}

                  {effectiveTask?.priority ? (
                    <View className="rounded-full bg-subtle px-2 py-0.5">
                      <Text textRole="micro" className="text-foreground-muted">
                        {t("Priority", "优先级")}: {effectiveTask.priority}
                      </Text>
                    </View>
                  ) : null}

                  {inboxProposal?.sourceLabel ? (
                    <View className="rounded-full bg-subtle px-2 py-0.5">
                      <Text textRole="micro" className="text-foreground-muted">
                        {inboxProposal.sourceLabel}
                      </Text>
                    </View>
                  ) : null}

                  {loading && !refreshing ? <AppActivityIndicator size="small" /> : null}
                </View>

                <Text
                  textRole="body"
                  selectable
                  className="font-t3-semibold leading-6 text-foreground"
                >
                  {effectiveTask?.title ||
                    initialApproval?.summary ||
                    initialApproval?.action ||
                    activeTaskId ||
                    t("Pending Item", "待处理项")}
                </Text>

                <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
                  {activeTaskId ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={handleCopyTaskId}
                      className="flex-row items-center gap-1 active:opacity-70"
                    >
                      <Text textRole="micro" className="font-mono text-foreground-tertiary">
                        {activeTaskId}
                      </Text>
                      <SymbolView
                        name={copiedId ? "checkmark" : "doc.on.doc"}
                        size={11}
                        tintColorClassName="accent-icon-muted"
                      />
                    </Pressable>
                  ) : null}
                  {effectiveTask?.createdAt ? (
                    <Text textRole="micro" className="text-foreground-tertiary">
                      {t("Created", "创建于")} {formatShortTime(effectiveTask.createdAt, locale)}
                    </Text>
                  ) : null}
                </View>

                {showOpenSession || showRetry || showDismiss ? (
                  <View className="flex-row flex-wrap items-center gap-2 border-t border-border-subtle pt-2.5">
                    {showOpenSession ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={busyKey !== null}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          onClose();
                          onOpenSession(sessionTarget);
                        }}
                        className={cn(
                          "flex-row items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 active:opacity-80",
                          busyKey !== null && "opacity-50",
                        )}
                      >
                        <SymbolView
                          name="arrow.up.right"
                          size={12}
                          tintColorClassName="accent-white"
                        />
                        <Text textRole="micro" className="font-t3-bold text-white">
                          {pendingProposal
                            ? t("Source Chat", "来源对话")
                            : t("Open Session", "进入会话")}
                        </Text>
                      </Pressable>
                    ) : null}

                    {showRetry ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={!canOperateThread || busyKey !== null}
                        onPress={() => void handleRetryTask()}
                        className={cn(
                          "flex-row items-center gap-1.5 rounded-lg border border-border bg-subtle px-3 py-1.5 active:opacity-80",
                          (!canOperateThread || busyKey !== null) && "opacity-50",
                        )}
                      >
                        <Text textRole="micro" className="font-t3-medium text-foreground">
                          {busyKey === "retry" ? t("Working…", "处理中…") : t("Retry", "重试")}
                        </Text>
                      </Pressable>
                    ) : null}

                    {showDismiss ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={!canOperateThread || busyKey !== null}
                        onPress={() => void handleDismissTask()}
                        className={cn(
                          "flex-row items-center gap-1.5 rounded-lg border border-border bg-subtle px-3 py-1.5 active:opacity-80",
                          (!canOperateThread || busyKey !== null) && "opacity-50",
                        )}
                      >
                        <Text textRole="micro" className="font-t3-medium text-foreground">
                          {busyKey === "dismiss"
                            ? t("Working…", "处理中…")
                            : effectiveTask?.status === "failed"
                              ? t("Dismiss", "忽略")
                              : t("Mark Handled", "确认已处理")}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
              </View>

              {/* Approvals Section */}
              {approvals.length > 0 ? (
                <View className="gap-2">
                  <Text textRole="caption" className="px-1 font-t3-semibold text-foreground-muted">
                    {t("Approval Requests", "审批请求")} ({approvals.length})
                  </Text>
                  {approvals.map((approval) => {
                    const isBusy = busyKey === `apr:${approval.id}`;
                    const payloadRows = formatApprovalPayloadPreview(approval.requestPayload);
                    const riskText = riskLevelLabel(approval.riskLevel, t);
                    return (
                      <View
                        key={approval.id}
                        className="gap-2.5 rounded-2xl border border-amber-500/35 bg-card p-3.5"
                      >
                        <View className="flex-row flex-wrap items-center justify-between gap-2">
                          <View className="flex-row flex-wrap items-center gap-1.5">
                            <View className="rounded-full bg-adaptive-amber-500-a12-a16 px-2 py-0.5">
                              <Text
                                textRole="micro"
                                className="font-t3-medium text-adaptive-amber-700-300"
                              >
                                {approvalStatusLabel(approval.status, t)}
                              </Text>
                            </View>
                            {riskText ? (
                              <View className="rounded-full bg-subtle px-2 py-0.5">
                                <Text textRole="micro" className="text-foreground-muted">
                                  {riskText}
                                </Text>
                              </View>
                            ) : null}
                          </View>
                          <Text textRole="micro" className="text-foreground-tertiary">
                            {formatRelativeTime(approval.createdAt, locale)}
                          </Text>
                        </View>

                        <Text
                          textRole="footnote"
                          selectable
                          className="font-t3-medium leading-5 text-foreground"
                        >
                          {approval.summary || approval.action}
                        </Text>

                        {approval.action && approval.summary ? (
                          <Text textRole="micro" selectable className="text-foreground-muted">
                            {t("Action", "动作")}: {approval.action}
                          </Text>
                        ) : null}

                        {approval.provider || approval.model || approval.actor ? (
                          <Text textRole="micro" className="text-foreground-tertiary">
                            {[approval.actor, approval.provider, approval.model]
                              .filter(Boolean)
                              .join(" · ")}
                          </Text>
                        ) : null}

                        {payloadRows.length > 0 ? (
                          <View className="gap-1.5 rounded-xl border border-border-subtle bg-subtle/60 p-2.5">
                            {payloadRows.map((row) => (
                              <View key={row.key} className="gap-0.5">
                                <Text
                                  textRole="micro"
                                  className="font-mono text-foreground-tertiary"
                                >
                                  {row.key}
                                </Text>
                                <Text
                                  textRole="micro"
                                  selectable
                                  className="font-mono text-foreground"
                                >
                                  {row.value}
                                </Text>
                              </View>
                            ))}
                          </View>
                        ) : null}

                        {approval.status === "pending" ? (
                          <View className="flex-row items-center gap-2 pt-0.5">
                            <Pressable
                              accessibilityRole="button"
                              disabled={!canOperateThread || busyKey !== null}
                              onPress={() => void handleDecideApproval(approval, "approved")}
                              className={cn(
                                "rounded-lg bg-amber-500 px-3.5 py-2 active:opacity-80",
                                (!canOperateThread || busyKey !== null) && "opacity-50",
                              )}
                            >
                              <Text textRole="micro" className="font-t3-bold text-white">
                                {isBusy ? t("Working…", "处理中…") : t("Approve", "批准")}
                              </Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              disabled={!canOperateThread || busyKey !== null}
                              onPress={() => void handleDecideApproval(approval, "rejected")}
                              className={cn(
                                "rounded-lg border border-border bg-subtle px-3.5 py-2 active:opacity-80",
                                (!canOperateThread || busyKey !== null) && "opacity-50",
                              )}
                            >
                              <Text textRole="micro" className="font-t3-medium text-foreground">
                                {t("Reject", "拒绝")}
                              </Text>
                            </Pressable>
                          </View>
                        ) : approval.decisionNote ? (
                          <Text textRole="micro" selectable className="text-foreground-muted">
                            {t("Note", "备注")}: {approval.decisionNote}
                          </Text>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {/* Inbox Proposal / Finding Section */}
              {inboxProposal ? (
                <View className="gap-2.5 rounded-2xl border border-border-subtle bg-card p-3.5">
                  <Text textRole="caption" className="font-t3-semibold text-foreground">
                    {inboxProposal.kind === "finding"
                      ? t("Finding Summary", "洞察详情")
                      : t("Proposal Details", "提案详情")}
                  </Text>

                  {inboxProposal.recommendation ? (
                    <View className="gap-1 rounded-xl bg-subtle/70 px-3 py-2.5">
                      <Text textRole="micro" className="font-t3-semibold text-foreground-muted">
                        {t("Recommendation", "建议")}
                      </Text>
                      <Text textRole="footnote" selectable className="leading-5 text-foreground">
                        {inboxProposal.recommendation}
                      </Text>
                    </View>
                  ) : null}

                  {inboxProposal.evidence && inboxProposal.evidence.length > 0 ? (
                    <View className="gap-1.5">
                      <Text textRole="micro" className="font-t3-semibold text-foreground-muted">
                        {t("Evidence", "依据")}
                      </Text>
                      <View className="gap-1.5 border-l-2 border-border pl-2.5">
                        {inboxProposal.evidence.map((line) => (
                          <Text
                            key={line}
                            textRole="micro"
                            selectable
                            className="font-mono leading-5 text-foreground-muted"
                          >
                            {line}
                          </Text>
                        ))}
                      </View>
                    </View>
                  ) : null}

                  {inboxProposal.executionPrompt ? (
                    <View className="gap-1">
                      <Text textRole="micro" className="font-t3-semibold text-foreground-muted">
                        {t("Execution Prompt", "执行指令")}
                      </Text>
                      <Text
                        textRole="micro"
                        selectable
                        className="rounded-xl border border-border-subtle bg-subtle/40 px-3 py-2 leading-5 text-foreground-muted"
                      >
                        {inboxProposal.executionPrompt}
                      </Text>
                    </View>
                  ) : null}

                  {pendingProposal ? (
                    <View className="gap-2.5 border-t border-border-subtle pt-2.5">
                      {proposalNoteOpen ? (
                        <TextInput
                          value={proposalNote}
                          onChangeText={setProposalNote}
                          placeholder={t(
                            "Add direction or constraint before running…",
                            "补充决策或约束条件再执行…",
                          )}
                          placeholderTextColor="#8e8e93"
                          multiline
                          editable={canOperateThread && busyKey === null}
                          className="min-h-[64px] rounded-xl border border-border bg-subtle/60 px-3 py-2 text-sm text-foreground"
                        />
                      ) : null}

                      <View className="flex-row flex-wrap items-center gap-2">
                        {inboxProposal.kind === "finding" ? (
                          <>
                            <Pressable
                              accessibilityRole="button"
                              disabled={!canOperateThread || busyKey !== null}
                              onPress={() => void handleResolveProposal("acknowledge")}
                              className={cn(
                                "rounded-lg bg-amber-500 px-3.5 py-2 active:opacity-80",
                                (!canOperateThread || busyKey !== null) && "opacity-50",
                              )}
                            >
                              <Text textRole="micro" className="font-t3-bold text-white">
                                {busyKey === "proposal:acknowledge"
                                  ? t("Saving…", "处理中…")
                                  : t("Got it", "知道了")}
                              </Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              disabled={!canOperateThread || busyKey !== null}
                              onPress={() => void handleResolveProposal("accept")}
                              className={cn(
                                "rounded-lg border border-border bg-subtle px-3 py-2 active:opacity-80",
                                (!canOperateThread || busyKey !== null) && "opacity-50",
                              )}
                            >
                              <Text textRole="micro" className="font-t3-medium text-foreground">
                                {busyKey === "proposal:accept"
                                  ? t("Dispatching…", "派发中…")
                                  : t("Run as Task", "转为任务")}
                              </Text>
                            </Pressable>
                          </>
                        ) : (
                          <Pressable
                            accessibilityRole="button"
                            disabled={!canOperateThread || busyKey !== null}
                            onPress={() => void handleResolveProposal("accept")}
                            className={cn(
                              "rounded-lg bg-amber-500 px-3.5 py-2 active:opacity-80",
                              (!canOperateThread || busyKey !== null) && "opacity-50",
                            )}
                          >
                            <Text textRole="micro" className="font-t3-bold text-white">
                              {busyKey === "proposal:accept"
                                ? t("Dispatching…", "派发中…")
                                : t("Accept & Run", "接受并执行")}
                            </Text>
                          </Pressable>
                        )}

                        <Pressable
                          accessibilityRole="button"
                          disabled={!canOperateThread || busyKey !== null}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            setProposalNoteOpen((prev) => !prev);
                          }}
                          className={cn(
                            "rounded-lg border border-border bg-subtle px-3 py-2 active:opacity-80",
                            (!canOperateThread || busyKey !== null) && "opacity-50",
                          )}
                        >
                          <Text textRole="micro" className="font-t3-medium text-foreground">
                            {proposalNoteOpen
                              ? t("Hide Note", "收起说明")
                              : t("Add Note", "补充说明")}
                          </Text>
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          disabled={!canOperateThread || busyKey !== null}
                          onPress={() => void handleResolveProposal("dismiss")}
                          className={cn(
                            "rounded-lg border border-border bg-subtle px-3 py-2 active:opacity-80",
                            (!canOperateThread || busyKey !== null) && "opacity-50",
                          )}
                        >
                          <Text textRole="micro" className="font-t3-medium text-foreground">
                            {busyKey === "proposal:dismiss"
                              ? t("Working…", "处理中…")
                              : t("Dismiss", "忽略")}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  ) : (
                    <View className="gap-2 border-t border-border-subtle pt-2.5">
                      <Text textRole="micro" className="text-foreground-muted">
                        {inboxProposal.resolution === "acknowledged"
                          ? t("Marked as acknowledged", "已标记为「知道了」")
                          : inboxProposal.resolution === "accepted"
                            ? t("Accepted and dispatched", "已接受并派发执行")
                            : t("Dismissed", "已忽略")}
                        {inboxProposal.resolvedAt
                          ? ` · ${formatRelativeTime(inboxProposal.resolvedAt, locale)}`
                          : ""}
                      </Text>
                      {inboxProposal.resolvedNote ? (
                        <Text textRole="footnote" selectable className="text-foreground">
                          {inboxProposal.resolvedNote}
                        </Text>
                      ) : null}
                      <View className="flex-row flex-wrap items-center gap-2">
                        {resolvedDispatchedTarget ? (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              void Haptics.selectionAsync();
                              onClose();
                              onOpenSession(resolvedDispatchedTarget);
                            }}
                            className="flex-row items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 active:opacity-80"
                          >
                            <SymbolView
                              name="arrow.up.right"
                              size={12}
                              tintColorClassName="accent-white"
                            />
                            <Text textRole="micro" className="font-t3-bold text-white">
                              {t("Open Execution Session", "打开执行会话")}
                            </Text>
                          </Pressable>
                        ) : null}
                        <Pressable
                          accessibilityRole="button"
                          disabled={!canOperateThread || busyKey !== null}
                          onPress={() => void handleResolveProposal("reopen")}
                          className={cn(
                            "rounded-lg border border-border bg-subtle px-3 py-1.5 active:opacity-80",
                            (!canOperateThread || busyKey !== null) && "opacity-50",
                          )}
                        >
                          <Text textRole="micro" className="font-t3-medium text-foreground">
                            {busyKey === "proposal:reopen"
                              ? t("Reopening…", "重新打开中…")
                              : t("Reopen", "重新打开")}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  )}
                </View>
              ) : null}

              {/* Description */}
              {effectiveTask?.description ? (
                <View className="gap-1.5 rounded-2xl border border-border-subtle bg-card p-3.5">
                  <Text textRole="caption" className="font-t3-semibold text-foreground-muted">
                    {t("Description", "任务描述")}
                  </Text>
                  <Text textRole="footnote" selectable className="leading-5 text-foreground">
                    {effectiveTask.description}
                  </Text>
                </View>
              ) : null}

              {/* Linked Projects */}
              {detail && detail.linkedProjects.length > 0 ? (
                <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                  <Text textRole="caption" className="font-t3-semibold text-foreground-muted">
                    {t("Linked Projects", "关联项目")} ({detail.linkedProjects.length})
                  </Text>
                  <View className="flex-row flex-wrap gap-2">
                    {detail.linkedProjects.map((link) => (
                      <View
                        key={`${link.taskId}:${link.projectId}:${link.relation}`}
                        className="flex-row items-center gap-1.5 rounded-lg border border-border-subtle bg-subtle/60 px-2.5 py-1"
                      >
                        <SymbolView
                          name="folder"
                          size={12}
                          tintColorClassName="accent-icon-muted"
                        />
                        <Text textRole="micro" className="font-t3-medium text-foreground">
                          {link.project?.name ?? link.projectId}
                        </Text>
                        <Text textRole="micro" className="text-foreground-tertiary">
                          {link.relation}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}

              {/* Recent Runs */}
              {detail && detail.runs.length > 0 ? (
                <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                  <Text textRole="caption" className="font-t3-semibold text-foreground-muted">
                    {t("Runs", "运行记录")} ({detail.runs.length})
                  </Text>
                  <View className="gap-2">
                    {detail.runs.slice(0, 5).map((run) => (
                      <View
                        key={run.id}
                        className="gap-1 rounded-xl border border-border-subtle bg-subtle/40 p-2.5"
                      >
                        <View className="flex-row items-center justify-between gap-2">
                          <Text textRole="micro" className="font-t3-semibold text-foreground">
                            {runStatusLabel(run.status, t)}
                            {run.provider || run.model
                              ? ` · ${[run.provider, run.model].filter(Boolean).join(" / ")}`
                              : ""}
                          </Text>
                          <Text textRole="micro" className="text-foreground-tertiary">
                            {formatRelativeTime(
                              run.completedAt ?? run.startedAt ?? run.createdAt,
                              locale,
                            )}
                          </Text>
                        </View>
                        {run.error ? (
                          <Text
                            textRole="micro"
                            selectable
                            className="font-mono leading-4 text-rose-500"
                          >
                            {run.error}
                          </Text>
                        ) : null}
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}

              {/* Parent / Child Tasks */}
              {detail && (detail.parentTask || detail.childTasks.length > 0) ? (
                <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                  <Text textRole="caption" className="font-t3-semibold text-foreground-muted">
                    {t("Related Tasks", "关联任务")}
                  </Text>
                  {detail.parentTask ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setNavStack((prev) => [...prev, detail.parentTask!.id]);
                      }}
                      className="flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle bg-subtle/40 px-3 py-2 active:opacity-75"
                    >
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text textRole="micro" className="text-foreground-tertiary">
                          {t("Parent Task", "父任务")}
                        </Text>
                        <Text
                          textRole="footnote"
                          numberOfLines={2}
                          className="font-t3-medium text-foreground"
                        >
                          {detail.parentTask.title}
                        </Text>
                      </View>
                      <SymbolView
                        name="chevron.right"
                        size={12}
                        tintColorClassName="accent-icon-muted"
                      />
                    </Pressable>
                  ) : null}
                  {visibleChildTasks.map((child) => (
                    <Pressable
                      key={child.id}
                      accessibilityRole="button"
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setNavStack((prev) => [...prev, child.id]);
                      }}
                      className="flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle bg-subtle/40 px-3 py-2 active:opacity-75"
                    >
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text
                          textRole="footnote"
                          numberOfLines={2}
                          className="font-t3-medium text-foreground"
                        >
                          {child.title}
                        </Text>
                        <Text textRole="micro" className="text-foreground-tertiary">
                          {taskStatusLabel(child.status, t)}
                        </Text>
                      </View>
                      <SymbolView
                        name="chevron.right"
                        size={12}
                        tintColorClassName="accent-icon-muted"
                      />
                    </Pressable>
                  ))}
                  {hiddenChildTasksCount > 0 ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setExpandedChildTasksForId(activeTaskId);
                      }}
                      className="items-center rounded-xl border border-border-subtle bg-subtle/40 py-2 active:opacity-75"
                    >
                      <Text textRole="micro" className="font-t3-medium text-foreground-muted">
                        {t(
                          `Show ${hiddenChildTasksCount} more sub-tasks`,
                          `展开其余 ${hiddenChildTasksCount} 个子任务`,
                        )}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}

              {/* Recent Timeline */}
              {detail && detail.timeline.length > 0 ? (
                <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                  <Text textRole="caption" className="font-t3-semibold text-foreground-muted">
                    {t("Timeline", "动态记录")} ({detail.timeline.length})
                  </Text>
                  <View className="gap-2">
                    {detail.timeline.slice(-10).map((entry) => (
                      <View
                        key={entry.id}
                        className="gap-0.5 border-l-2 border-border-subtle pl-2.5"
                      >
                        <Text textRole="micro" selectable className="leading-4 text-foreground">
                          {entry.summary || entry.kind}
                        </Text>
                        <Text textRole="micro" className="text-foreground-tertiary">
                          {formatShortTime(entry.occurredAt, locale)}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}
            </ScrollView>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </View>
    </SafeAreaProvider>
  );
}
