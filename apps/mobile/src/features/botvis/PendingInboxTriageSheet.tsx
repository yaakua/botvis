import { isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, View } from "react-native";
import Animated, { FadeIn, FadeOut, useReducedMotion } from "react-native-reanimated";
import {
  SafeAreaProvider,
  SafeAreaView,
  initialWindowMetrics,
} from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import { botvisMobileApi } from "./api";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import type { BotPendingTaskSessionTarget } from "./botPendingActions.logic";
import { formatRelativeTime, useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import {
  TRIAGE_UNDO_WINDOW_MS,
  buildPendingTriageQueue,
  isDelayedUndoTriageAction,
  removeTriageEntryById,
  restoreTriageEntryAtFront,
  type PendingTriageActionKind,
  type PendingTriageEntry,
} from "./pendingInboxTriage.logic";
import { useBotvisWorkspaceSnapshotView } from "./state";
import type { BotApprovalRequest, BotInboxTask, BotRosterItem } from "./types";

export interface PendingInboxTriageSheetProps {
  readonly visible: boolean;
  readonly environmentId: EnvironmentId;
  /** Optional Bot scope; omit to triage pending items across all Bots. */
  readonly botId?: string | null | undefined;
  readonly currentConversationId?: string | null | undefined;
  readonly canOperate?: boolean | undefined;
  readonly onClose: () => void;
  readonly onOpenSession?:
    | ((target: BotPendingTaskSessionTarget, botId: string | null) => void)
    | undefined;
  readonly onMutated: () => void;
}

interface PendingDelayedCommit {
  readonly entry: PendingTriageEntry;
  readonly action: PendingTriageActionKind;
  readonly toastLabel: string;
  readonly timer: ReturnType<typeof setTimeout>;
}

function resolveErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function PendingInboxTriageSheet(props: PendingInboxTriageSheetProps) {
  const { visible, onClose } = props;
  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
      onRequestClose={onClose}
    >
      {visible ? <PendingInboxTriageSheetBody {...props} /> : null}
    </Modal>
  );
}

function PendingInboxTriageSheetBody(props: PendingInboxTriageSheetProps) {
  const {
    environmentId,
    botId = null,
    currentConversationId = null,
    canOperate = true,
    onClose,
    onOpenSession,
    onMutated,
  } = props;
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const reduceMotion = useReducedMotion();
  const workspace = useBotvisWorkspaceSnapshotView(environmentId, { deferInitialFetch: true });

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [queue, setQueue] = useState<PendingTriageEntry[]>([]);
  const [initialCount, setInitialCount] = useState(0);
  const [busyAction, setBusyAction] = useState<PendingTriageActionKind | null>(null);
  const [undoToast, setUndoToast] = useState<{
    readonly entryId: string;
    readonly label: string;
    readonly canUndo: boolean;
  } | null>(null);

  const pendingCommitRef = useRef<PendingDelayedCommit | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const botsById = useMemo(() => {
    const map = new Map<string, BotRosterItem>();
    for (const bot of workspace.bots) {
      map.set(bot.id, bot);
    }
    return map;
  }, [workspace.bots]);

  const executeCommit = useCallback(
    async (entry: PendingTriageEntry, action: PendingTriageActionKind) => {
      if (entry.kind === "approval") {
        const decision = action === "approve" ? "approved" : "rejected";
        await botvisMobileApi.decideApproval(environmentId, entry.approval.id, decision);
        onMutated();
        return;
      }
      if (action === "acknowledge" || action === "accept" || action === "dismiss") {
        await botvisMobileApi.resolveInboxProposal(environmentId, entry.task.id, {
          decision: action,
        });
        onMutated();
        return;
      }
      if (action === "retry") {
        await botvisMobileApi.batchTaskAction(
          environmentId,
          "retry",
          [entry.task.id],
          "mobile_triage_retry",
        );
        onMutated();
        return;
      }
      await botvisMobileApi.batchTaskAction(
        environmentId,
        "dismiss_attention",
        [entry.task.id],
        "mobile_triage_confirmed",
      );
      onMutated();
    },
    [environmentId, onMutated],
  );

  const flushPendingCommit = useCallback(() => {
    const pending = pendingCommitRef.current;
    if (!pending) return;
    pendingCommitRef.current = null;
    clearTimeout(pending.timer);
    void executeCommit(pending.entry, pending.action).catch(() => {
      // Errors on background flush are surfaced on next refresh.
    });
  }, [executeCommit]);

  const handleClose = useCallback(() => {
    flushPendingCommit();
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    if (autoCloseTimerRef.current) clearTimeout(autoCloseTimerRef.current);
    onClose();
  }, [flushPendingCommit, onClose]);

  const fetchQueue = useCallback(async () => {
    const taskFilter = botId
      ? { botId, needsActionOnly: true as const }
      : { needsActionOnly: true as const };
    try {
      const [tasks, approvals]: [BotInboxTask[], BotApprovalRequest[]] = await Promise.all([
        botvisMobileApi.listInboxTasks(environmentId, taskFilter),
        botvisMobileApi.listApprovals(environmentId, { status: "pending" }),
      ]);
      const built = buildPendingTriageQueue({ tasks, approvals, botId });
      setQueue(built);
      setInitialCount(built.length);
      setLoadError(null);
    } catch (error) {
      setLoadError(resolveErrorMessage(error, t("Failed to load pending items", "加载待处理失败")));
    }
    setLoading(false);
  }, [botId, environmentId, t]);

  const reloadQueue = () => {
    setLoading(true);
    setLoadError(null);
    void fetchQueue();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch fresh pending triage items when sheet opens and flush delayed commits on unmount
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      botvisMobileApi.listInboxTasks(environmentId, {
        ...(botId ? { botId } : {}),
        needsActionOnly: true,
      }),
      botvisMobileApi.listApprovals(environmentId, { status: "pending" }),
    ])
      .then(([tasks, approvals]) => {
        if (cancelled) return;
        const built = buildPendingTriageQueue({ tasks, approvals, botId });
        setQueue(built);
        setInitialCount(built.length);
        setLoadError(null);
        setLoading(false);
      })
      .catch((error) => {
        if (cancelled) return;
        setLoadError(
          resolveErrorMessage(error, t("Failed to load pending items", "加载待处理失败")),
        );
        setLoading(false);
      });
    return () => {
      cancelled = true;
      flushPendingCommit();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (autoCloseTimerRef.current) clearTimeout(autoCloseTimerRef.current);
    };
  }, [botId, environmentId, flushPendingCommit, t]);

  const showToast = useCallback((entryId: string, label: string, canUndo: boolean) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setUndoToast({ entryId, label, canUndo });
    if (!canUndo) {
      toastTimerRef.current = setTimeout(() => {
        setUndoToast((current) => (current?.entryId === entryId ? null : current));
      }, 2400);
    }
  }, []);

  const scheduleAutoCloseIfDone = useCallback(
    (remainingCount: number, hasUndo: boolean) => {
      if (autoCloseTimerRef.current) clearTimeout(autoCloseTimerRef.current);
      if (remainingCount > 0) return;
      // Keep the sheet open slightly longer when an undo toast is active so the user can still undo.
      autoCloseTimerRef.current = setTimeout(
        () => {
          handleClose();
        },
        hasUndo ? TRIAGE_UNDO_WINDOW_MS + 250 : 650,
      );
    },
    [handleClose],
  );

  const handleAction = async (entry: PendingTriageEntry, action: PendingTriageActionKind) => {
    if (!canOperate || busyAction !== null) return;
    void Haptics.selectionAsync();

    // Flush any earlier pending delayed commit before queuing the next one.
    flushPendingCommit();
    if (autoCloseTimerRef.current) clearTimeout(autoCloseTimerRef.current);

    const actionLabels: Record<PendingTriageActionKind, string> = {
      acknowledge: t("Marked as noted", "已标记「知道了」"),
      accept: t("Converted to task", "已转为任务"),
      dismiss: t("Dismissed", "已忽略"),
      dismiss_attention: t("Marked as handled", "已确认处理"),
      retry: t("Retried task", "已触发重试"),
      approve: t("Approved", "已批准"),
      reject: t("Rejected", "已拒绝"),
    };
    const toastLabel = actionLabels[action];

    if (isDelayedUndoTriageAction(action)) {
      const nextQueue = removeTriageEntryById(queue, entry.id);
      setQueue(nextQueue);
      showToast(entry.id, toastLabel, true);
      const timer = setTimeout(() => {
        if (pendingCommitRef.current?.entry.id !== entry.id) return;
        pendingCommitRef.current = null;
        setUndoToast((current) => (current?.entryId === entry.id ? null : current));
        void executeCommit(entry, action).catch((error) => {
          setQueue((prev) => restoreTriageEntryAtFront(prev, entry));
          Dialog.alert(
            t("Action failed", "操作失败"),
            resolveErrorMessage(error, t("Request failed", "请求失败")),
          );
        });
      }, TRIAGE_UNDO_WINDOW_MS);
      pendingCommitRef.current = { entry, action, toastLabel, timer };
      scheduleAutoCloseIfDone(nextQueue.length, true);
      return;
    }

    setBusyAction(action);
    try {
      await executeCommit(entry, action);
      const nextQueue = removeTriageEntryById(queue, entry.id);
      setQueue(nextQueue);
      showToast(entry.id, toastLabel, false);
      scheduleAutoCloseIfDone(nextQueue.length, false);
    } catch (error) {
      Dialog.alert(
        t("Action failed", "操作失败"),
        resolveErrorMessage(error, t("Request failed", "请求失败")),
      );
    }
    setBusyAction(null);
  };

  const handleUndo = () => {
    const pending = pendingCommitRef.current;
    if (!pending) return;
    void Haptics.selectionAsync();
    clearTimeout(pending.timer);
    if (autoCloseTimerRef.current) clearTimeout(autoCloseTimerRef.current);
    pendingCommitRef.current = null;
    setUndoToast(null);
    setQueue((prev) => restoreTriageEntryAtFront(prev, pending.entry));
  };

  const currentEntry = queue[0] ?? null;
  const currentBot = currentEntry?.botId ? (botsById.get(currentEntry.botId) ?? null) : null;
  const processedCount = Math.max(0, initialCount - queue.length);
  const progressText =
    initialCount > 0 && queue.length > 0
      ? t(
          `${processedCount + 1} of ${initialCount} · Clear without switching chats`,
          `第 ${processedCount + 1} / ${initialCount} 项 · 无需切换聊天室`,
        )
      : t("Quick triage inbox", "待处理快速收件箱");

  const canJumpToSession =
    currentEntry?.sessionTarget != null &&
    onOpenSession != null &&
    !(
      currentEntry.sessionTarget.kind === "conversation" &&
      currentConversationId !== null &&
      currentEntry.sessionTarget.conversationId === currentConversationId
    );

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics} style={{ flex: 1 }}>
      <View className="flex-1 bg-sheet">
        <SafeAreaView
          edges={Platform.OS === "ios" ? ["bottom"] : ["top", "bottom"]}
          style={{ flex: 1 }}
        >
          {/* Sheet Grabber */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Close pending inbox", "关闭待处理收件箱")}
            onPress={handleClose}
            className="items-center pt-2.5 pb-1"
          >
            <View className="h-1 w-9 rounded-full bg-border" />
          </Pressable>

          {/* Compact Header */}
          <View className="flex-row items-center justify-between gap-2 border-b border-border-subtle px-4 pt-1 pb-3">
            <View className="min-w-0 flex-1">
              <Text textRole="title" numberOfLines={1} className="font-t3-bold text-foreground">
                {botId && currentBot
                  ? t(`${currentBot.name} · Pending`, `${currentBot.name} · 待处理`)
                  : t("Pending Inbox", "待处理收件箱")}
              </Text>
              <Text textRole="caption" numberOfLines={1} className="mt-0.5 text-foreground-muted">
                {progressText}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Done", "完成")}
              onPress={handleClose}
              className="min-h-9 items-center justify-center rounded-full bg-subtle px-3.5 active:opacity-75"
            >
              <Text textRole="caption" className="font-t3-semibold text-foreground">
                {t("Done", "完成")}
              </Text>
            </Pressable>
          </View>

          {loading ? (
            <View className="flex-1 items-center justify-center gap-2.5 px-6">
              <AppActivityIndicator size="small" />
              <Text textRole="caption" className="text-foreground-muted">
                {t("Loading pending items…", "正在加载待处理…")}
              </Text>
            </View>
          ) : loadError ? (
            <View className="flex-1 items-center justify-center gap-3 px-6">
              <Text textRole="footnote" className="text-center text-foreground-muted">
                {loadError}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={reloadQueue}
                className="min-h-11 items-center justify-center rounded-xl border border-border bg-card px-5 active:opacity-75"
              >
                <Text textRole="footnote" className="font-t3-semibold text-foreground">
                  {t("Retry", "重试")}
                </Text>
              </Pressable>
            </View>
          ) : currentEntry === null ? (
            <View className="flex-1 items-center justify-center gap-2.5 px-6">
              <View className="size-12 items-center justify-center rounded-full bg-adaptive-emerald-500-a12-a16">
                <SymbolView
                  name="checkmark"
                  size={22}
                  tintColorClassName="accent-adaptive-emerald-600-400"
                />
              </View>
              <Text textRole="headline" className="font-t3-bold text-foreground">
                {t("All caught up", "已全部清零")}
              </Text>
              <Text textRole="footnote" className="text-center text-foreground-muted">
                {t("No pending items remain.", "当前没有待处理的洞察或审批。")}
              </Text>
            </View>
          ) : (
            <View className="flex-1">
              <ScrollView
                className="flex-1"
                contentContainerClassName="px-4 pt-4 pb-6"
                showsVerticalScrollIndicator={false}
              >
                <Animated.View
                  key={currentEntry.id}
                  entering={reduceMotion ? undefined : FadeIn.duration(160)}
                  exiting={reduceMotion ? undefined : FadeOut.duration(130)}
                  className="gap-3 rounded-2xl border border-border-subtle bg-card p-4"
                >
                  {/* Bot + Time + Kind Pill */}
                  <View className="flex-row items-center justify-between gap-2">
                    <View className="min-w-0 flex-1 flex-row items-center gap-2">
                      {currentBot ? (
                        <BotvisMobileBotAvatar
                          botId={currentBot.id}
                          avatar={currentBot.avatar}
                          size={22}
                          state="idle"
                          storeApp={isStoreInstalledAiApp(currentBot)}
                        />
                      ) : (
                        <SymbolView
                          name="archivebox"
                          size={16}
                          tintColorClassName="accent-adaptive-amber-700-400"
                        />
                      )}
                      <Text
                        textRole="caption"
                        numberOfLines={1}
                        className="min-w-0 shrink font-t3-semibold text-foreground"
                      >
                        {currentBot?.name ?? t("Botvis", "Botvis")}
                      </Text>
                      <View
                        className={cn(
                          "rounded-full px-2 py-0.5",
                          currentEntry.kind === "approval"
                            ? "bg-adaptive-amber-500-a12-a16"
                            : currentEntry.proposal?.kind === "finding"
                              ? "bg-adaptive-sky-500-a12-a16"
                              : "bg-adaptive-amber-500-a12-a16",
                        )}
                      >
                        <Text
                          textRole="micro"
                          className={cn(
                            "font-t3-semibold",
                            currentEntry.kind === "approval"
                              ? "text-adaptive-amber-700-300"
                              : currentEntry.proposal?.kind === "finding"
                                ? "text-adaptive-sky-700-300"
                                : "text-adaptive-amber-700-300",
                          )}
                        >
                          {currentEntry.kind === "approval"
                            ? t("Approval", "审批")
                            : currentEntry.proposal?.kind === "finding"
                              ? t("Finding", "洞察")
                              : currentEntry.proposal?.kind === "proposed_task"
                                ? t("Proposal", "提案")
                                : t("Needs action", "待处理")}
                        </Text>
                      </View>
                    </View>
                    <Text textRole="micro" className="shrink-0 text-foreground-muted">
                      {formatRelativeTime(currentEntry.updatedAt, locale)}
                    </Text>
                  </View>

                  {/* Title */}
                  <Text textRole="headline" className="font-t3-bold leading-snug text-foreground">
                    {currentEntry.title}
                  </Text>

                  {/* Recommendation / Summary */}
                  {currentEntry.summary ? (
                    <View className="rounded-xl bg-subtle/80 p-3">
                      <Text
                        textRole="footnote"
                        className="leading-relaxed text-foreground-secondary"
                      >
                        {currentEntry.summary}
                      </Text>
                    </View>
                  ) : null}

                  {/* Evidence preview */}
                  {currentEntry.kind === "task" &&
                  currentEntry.proposal?.evidence &&
                  currentEntry.proposal.evidence.length > 0 ? (
                    <View className="gap-1">
                      <Text textRole="micro" className="font-t3-semibold text-foreground-muted">
                        {t("Evidence", "依据")}
                      </Text>
                      {currentEntry.proposal.evidence.slice(0, 3).map((item) => (
                        <Text
                          key={item}
                          textRole="micro"
                          numberOfLines={2}
                          className="text-foreground-muted"
                        >
                          {`• ${item}`}
                        </Text>
                      ))}
                    </View>
                  ) : null}
                </Animated.View>
              </ScrollView>

              {/* Thumb-zone Action Footer */}
              <View className="gap-2.5 border-t border-border-subtle bg-sheet px-4 pt-3 pb-4">
                {currentEntry.kind === "approval" ? (
                  <View className="flex-row gap-2">
                    <Pressable
                      accessibilityRole="button"
                      disabled={!canOperate || busyAction !== null}
                      onPress={() => void handleAction(currentEntry, "approve")}
                      className={cn(
                        "min-h-12 flex-1 items-center justify-center rounded-2xl bg-emerald-600 active:opacity-85",
                        (!canOperate || busyAction !== null) && "opacity-50",
                      )}
                    >
                      <Text textRole="footnote" className="font-t3-bold text-white">
                        {busyAction === "approve"
                          ? t("Approving…", "批准中…")
                          : t("Approve", "批准")}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      disabled={!canOperate || busyAction !== null}
                      onPress={() => void handleAction(currentEntry, "reject")}
                      className={cn(
                        "min-h-12 flex-1 items-center justify-center rounded-2xl border border-border bg-subtle active:opacity-85",
                        (!canOperate || busyAction !== null) && "opacity-50",
                      )}
                    >
                      <Text textRole="footnote" className="font-t3-semibold text-foreground">
                        {busyAction === "reject" ? t("Rejecting…", "拒绝中…") : t("Reject", "拒绝")}
                      </Text>
                    </Pressable>
                  </View>
                ) : currentEntry.isPendingProposal && currentEntry.proposal?.kind === "finding" ? (
                  <View className="flex-row gap-2">
                    <Pressable
                      accessibilityRole="button"
                      disabled={!canOperate || busyAction !== null}
                      onPress={() => void handleAction(currentEntry, "acknowledge")}
                      className={cn(
                        "min-h-12 flex-[1.3] items-center justify-center rounded-2xl bg-amber-500 active:opacity-85",
                        (!canOperate || busyAction !== null) && "opacity-50",
                      )}
                    >
                      <Text textRole="footnote" className="font-t3-bold text-white">
                        {t("Got it", "知道了")}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      disabled={!canOperate || busyAction !== null}
                      onPress={() => void handleAction(currentEntry, "accept")}
                      className={cn(
                        "min-h-12 flex-1 items-center justify-center rounded-2xl border border-border bg-subtle active:opacity-85",
                        (!canOperate || busyAction !== null) && "opacity-50",
                      )}
                    >
                      <Text textRole="footnote" className="font-t3-semibold text-foreground">
                        {busyAction === "accept"
                          ? t("Creating…", "创建中…")
                          : t("To task", "转为任务")}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      disabled={!canOperate || busyAction !== null}
                      onPress={() => void handleAction(currentEntry, "dismiss")}
                      className={cn(
                        "min-h-12 flex-[0.8] items-center justify-center rounded-2xl border border-border bg-subtle active:opacity-85",
                        (!canOperate || busyAction !== null) && "opacity-50",
                      )}
                    >
                      <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                        {t("Ignore", "忽略")}
                      </Text>
                    </Pressable>
                  </View>
                ) : currentEntry.isPendingProposal ? (
                  <View className="flex-row gap-2">
                    <Pressable
                      accessibilityRole="button"
                      disabled={!canOperate || busyAction !== null}
                      onPress={() => void handleAction(currentEntry, "accept")}
                      className={cn(
                        "min-h-12 flex-[1.3] items-center justify-center rounded-2xl bg-amber-500 active:opacity-85",
                        (!canOperate || busyAction !== null) && "opacity-50",
                      )}
                    >
                      <Text textRole="footnote" className="font-t3-bold text-white">
                        {busyAction === "accept"
                          ? t("Running…", "执行中…")
                          : t("Approve & Run", "批准执行")}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      disabled={!canOperate || busyAction !== null}
                      onPress={() => void handleAction(currentEntry, "dismiss")}
                      className={cn(
                        "min-h-12 flex-1 items-center justify-center rounded-2xl border border-border bg-subtle active:opacity-85",
                        (!canOperate || busyAction !== null) && "opacity-50",
                      )}
                    >
                      <Text textRole="footnote" className="font-t3-semibold text-foreground">
                        {t("Dismiss", "忽略")}
                      </Text>
                    </Pressable>
                  </View>
                ) : (
                  <View className="flex-row gap-2">
                    {currentEntry.canDismiss ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={!canOperate || busyAction !== null}
                        onPress={() => void handleAction(currentEntry, "dismiss_attention")}
                        className={cn(
                          "min-h-12 flex-1 items-center justify-center rounded-2xl bg-amber-500 active:opacity-85",
                          (!canOperate || busyAction !== null) && "opacity-50",
                        )}
                      >
                        <Text textRole="footnote" className="font-t3-bold text-white">
                          {t("Mark handled", "确认已处理")}
                        </Text>
                      </Pressable>
                    ) : null}
                    {currentEntry.canRetry ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={!canOperate || busyAction !== null}
                        onPress={() => void handleAction(currentEntry, "retry")}
                        className={cn(
                          "min-h-12 flex-1 items-center justify-center rounded-2xl border border-border bg-subtle active:opacity-85",
                          (!canOperate || busyAction !== null) && "opacity-50",
                        )}
                      >
                        <Text textRole="footnote" className="font-t3-semibold text-foreground">
                          {busyAction === "retry" ? t("Retrying…", "重试中…") : t("Retry", "重试")}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                )}

                {canJumpToSession && currentEntry.sessionTarget ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      const target = currentEntry.sessionTarget;
                      if (!target) return;
                      handleClose();
                      onOpenSession?.(target, currentEntry.botId);
                    }}
                    className="min-h-9 flex-row items-center justify-center gap-1 active:opacity-70"
                  >
                    <Text textRole="caption" className="font-t3-medium text-primary-text">
                      {currentBot
                        ? t(`Open ${currentBot.name} chat`, `进入「${currentBot.name}」会话`)
                        : t("Open session", "进入关联会话")}
                    </Text>
                    <SymbolView
                      name="chevron.right"
                      size={11}
                      tintColorClassName="accent-primary-text"
                    />
                  </Pressable>
                ) : null}
              </View>
            </View>
          )}

          {/* Undo Toast */}
          {undoToast ? (
            <Animated.View
              entering={reduceMotion ? undefined : FadeIn.duration(140)}
              exiting={reduceMotion ? undefined : FadeOut.duration(120)}
              className="absolute right-4 bottom-24 left-4 flex-row items-center justify-between gap-3 rounded-2xl border border-border bg-card px-3.5 py-2.5 shadow-lg"
            >
              <Text textRole="caption" numberOfLines={1} className="min-w-0 flex-1 text-foreground">
                {undoToast.label}
              </Text>
              {undoToast.canUndo ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={handleUndo}
                  hitSlop={8}
                  className="rounded-lg bg-adaptive-amber-500-a12-a16 px-2.5 py-1 active:opacity-75"
                >
                  <Text textRole="caption" className="font-t3-bold text-adaptive-amber-700-300">
                    {t("Undo", "撤销")}
                  </Text>
                </Pressable>
              ) : null}
            </Animated.View>
          ) : null}
        </SafeAreaView>
      </View>
    </SafeAreaProvider>
  );
}
