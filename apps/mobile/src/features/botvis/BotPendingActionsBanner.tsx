import type { EnvironmentId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import { botvisMobileApi } from "./api";
import {
  canDismissBotTaskAttention,
  canRetryBotTask,
  extractBotTaskSessionTarget,
  filterNeedsActionTasksForBot,
  filterPendingApprovalsForBot,
  type BotPendingTaskSessionTarget,
} from "./botPendingActions.logic";
import { formatRelativeTime, useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import type { BotApprovalRequest, BotInboxTask, TaskStatus } from "./types";

export interface BotPendingActionsBannerProps {
  readonly environmentId: EnvironmentId;
  readonly botId: string | null;
  readonly currentConversationId: string | null;
  readonly expectedNeedsActionCount: number;
  readonly expectedApprovalsCount: number;
  readonly canOperateThread: boolean;
  readonly onOpenSession: (target: BotPendingTaskSessionTarget) => void;
  readonly onMutated: () => void;
}

function taskStatusLabel(status: TaskStatus, t: (en: string, zh: string) => string): string {
  switch (status) {
    case "needs_user":
      return t("Needs confirmation", "待确认");
    case "approval":
      return t("Awaiting approval", "待审批");
    case "blocked":
      return t("Blocked", "已阻塞");
    case "failed":
      return t("Failed", "执行失败");
    default:
      return t("Needs action", "待处理");
  }
}

export function BotPendingActionsBanner(props: BotPendingActionsBannerProps) {
  const {
    environmentId,
    botId,
    currentConversationId,
    expectedNeedsActionCount,
    expectedApprovalsCount,
    canOperateThread,
    onOpenSession,
    onMutated,
  } = props;
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();

  const shouldLoad = botId !== null && (expectedNeedsActionCount > 0 || expectedApprovalsCount > 0);

  const [loaded, setLoaded] = useState<{
    readonly botId: string | null;
    readonly tasks: BotInboxTask[];
    readonly approvals: BotApprovalRequest[];
  }>({ botId: null, tasks: [], approvals: [] });
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  const loadPendingItems = useCallback(async () => {
    if (!shouldLoad || botId === null) {
      return;
    }
    try {
      const [rawTasks, rawApprovals] = await Promise.all([
        expectedNeedsActionCount > 0 || expectedApprovalsCount > 0
          ? botvisMobileApi.listInboxTasks(environmentId, { botId, needsActionOnly: true })
          : Promise.resolve([] as BotInboxTask[]),
        expectedApprovalsCount > 0
          ? botvisMobileApi.listApprovals(environmentId, { status: "pending" })
          : Promise.resolve([] as BotApprovalRequest[]),
      ]);
      const botTasks = filterNeedsActionTasksForBot({ botId, tasks: rawTasks });
      const botTaskIds = new Set(botTasks.map((task) => task.id));
      const botApprovals = filterPendingApprovalsForBot({
        botId,
        approvals: rawApprovals,
        botTaskIds,
      });
      setLoaded({ botId, tasks: botTasks, approvals: botApprovals });
    } catch {
      // Keep previous items on transient fetch errors; user can still chat normally.
    }
  }, [botId, environmentId, expectedApprovalsCount, expectedNeedsActionCount, shouldLoad]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch pending Botvis tasks and approvals when viewing a Bot with pending action counts
  useEffect(() => {
    if (!shouldLoad || botId === null) {
      return;
    }
    let cancelled = false;
    void Promise.all([
      expectedNeedsActionCount > 0 || expectedApprovalsCount > 0
        ? botvisMobileApi.listInboxTasks(environmentId, { botId, needsActionOnly: true })
        : Promise.resolve([] as BotInboxTask[]),
      expectedApprovalsCount > 0
        ? botvisMobileApi.listApprovals(environmentId, { status: "pending" })
        : Promise.resolve([] as BotApprovalRequest[]),
    ])
      .then(([rawTasks, rawApprovals]) => {
        if (cancelled) return;
        const botTasks = filterNeedsActionTasksForBot({ botId, tasks: rawTasks });
        const botTaskIds = new Set(botTasks.map((task) => task.id));
        const botApprovals = filterPendingApprovalsForBot({
          botId,
          approvals: rawApprovals,
          botTaskIds,
        });
        setLoaded({ botId, tasks: botTasks, approvals: botApprovals });
      })
      .catch(() => {
        // Keep previous items on transient fetch errors.
      });
    return () => {
      cancelled = true;
    };
  }, [botId, environmentId, expectedApprovalsCount, expectedNeedsActionCount, shouldLoad]);

  const tasks = loaded.botId === botId ? loaded.tasks : [];
  const approvals = loaded.botId === botId ? loaded.approvals : [];
  const approvalTaskIds = new Set(approvals.map((approval) => approval.taskId));
  const visibleTasks = tasks.filter(
    (task) => !(task.status === "approval" && approvalTaskIds.has(task.id)),
  );
  const totalCount = approvals.length + visibleTasks.length;

  if (!shouldLoad || totalCount === 0) {
    return null;
  }

  const handleDecideApproval = async (
    approval: BotApprovalRequest,
    decision: "approved" | "rejected",
  ) => {
    if (!canOperateThread || busyKey !== null) return;
    setBusyKey(`apr:${approval.id}`);
    void Haptics.selectionAsync();
    try {
      await botvisMobileApi.decideApproval(environmentId, approval.id, decision);
      setLoaded((prev) => ({
        ...prev,
        approvals: prev.approvals.filter((item) => item.id !== approval.id),
      }));
      onMutated();
      void loadPendingItems();
    } catch (error) {
      Dialog.alert(
        t("Action failed", "操作失败"),
        error instanceof Error ? error.message : t("Request failed", "请求失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleRetryTask = async (task: BotInboxTask) => {
    if (!canOperateThread || busyKey !== null) return;
    setBusyKey(`retry:${task.id}`);
    void Haptics.selectionAsync();
    try {
      await botvisMobileApi.batchTaskAction(environmentId, "retry", [task.id], "mobile_user_retry");
      setLoaded((prev) => ({
        ...prev,
        tasks: prev.tasks.filter((item) => item.id !== task.id),
      }));
      onMutated();
      void loadPendingItems();
    } catch (error) {
      Dialog.alert(
        t("Could not retry task", "重试任务失败"),
        error instanceof Error ? error.message : t("Request failed", "请求失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDismissTask = async (task: BotInboxTask) => {
    if (!canOperateThread || busyKey !== null) return;
    setBusyKey(`dismiss:${task.id}`);
    void Haptics.selectionAsync();
    try {
      await botvisMobileApi.batchTaskAction(
        environmentId,
        "dismiss_attention",
        [task.id],
        "mobile_user_confirmed",
      );
      setLoaded((prev) => ({
        ...prev,
        tasks: prev.tasks.filter((item) => item.id !== task.id),
      }));
      onMutated();
      void loadPendingItems();
    } catch (error) {
      Dialog.alert(
        t("Action failed", "操作失败"),
        error instanceof Error ? error.message : t("Request failed", "请求失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <View className="shrink-0 px-4 pb-2.5">
      <View className="overflow-hidden rounded-2xl border border-amber-500/35 bg-card">
        <Pressable
          accessibilityRole="button"
          onPress={() => setCollapsed((prev) => !prev)}
          className="flex-row items-center justify-between gap-2 bg-amber-500/[0.10] px-3.5 py-2.5 active:bg-amber-500/[0.16]"
        >
          <View className="min-w-0 flex-1 flex-row items-center gap-2">
            <View className="size-2 shrink-0 rounded-full bg-amber-500" />
            <Text
              textRole="footnote"
              numberOfLines={1}
              className="font-t3-bold text-adaptive-amber-700-300"
            >
              {totalCount > 1
                ? t("{count} items need confirmation", "{count} 项待处理").replace(
                    "{count}",
                    String(totalCount),
                  )
                : t("1 item needs confirmation", "1 项待处理")}
            </Text>
          </View>
          <SymbolView
            name={collapsed ? "chevron.down" : "chevron.up"}
            size={12}
            tintColorClassName="accent-icon-muted"
          />
        </Pressable>

        {!collapsed ? (
          <View className="divide-y divide-border-subtle">
            {approvals.map((approval) => {
              const isBusy = busyKey === `apr:${approval.id}`;
              return (
                <View key={approval.id} className="gap-2 px-3.5 py-2.5">
                  <View className="flex-row items-start justify-between gap-2">
                    <Text
                      textRole="footnote"
                      numberOfLines={2}
                      className="min-w-0 flex-1 font-t3-medium text-foreground"
                    >
                      {approval.summary || approval.action}
                    </Text>
                    <Text textRole="micro" className="shrink-0 text-foreground-tertiary">
                      {formatRelativeTime(approval.createdAt, locale)}
                    </Text>
                  </View>
                  <View className="flex-row items-center gap-2">
                    <Pressable
                      accessibilityRole="button"
                      disabled={!canOperateThread || busyKey !== null}
                      onPress={() => void handleDecideApproval(approval, "approved")}
                      className={cn(
                        "rounded-lg bg-amber-500 px-3 py-1.5 active:opacity-80",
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
                        "rounded-lg border border-border bg-subtle px-3 py-1.5 active:opacity-80",
                        (!canOperateThread || busyKey !== null) && "opacity-50",
                      )}
                    >
                      <Text textRole="micro" className="font-t3-medium text-foreground">
                        {t("Reject", "拒绝")}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}

            {visibleTasks.map((task) => {
              const sessionTarget = extractBotTaskSessionTarget(task);
              const isCurrentConv =
                sessionTarget?.kind === "conversation" &&
                currentConversationId !== null &&
                sessionTarget.conversationId === currentConversationId;
              const showOpenSession = sessionTarget !== null && !isCurrentConv;
              const showRetry = canRetryBotTask(task);
              const showDismiss = canDismissBotTaskAttention(task);
              const isBusy = busyKey === `retry:${task.id}` || busyKey === `dismiss:${task.id}`;

              return (
                <View key={task.id} className="gap-2 px-3.5 py-2.5">
                  <View className="flex-row items-start justify-between gap-2">
                    <Text
                      textRole="footnote"
                      numberOfLines={2}
                      className="min-w-0 flex-1 font-t3-medium text-foreground"
                    >
                      {task.title}
                    </Text>
                    <View className="shrink-0 flex-row items-center gap-1.5">
                      <View className="rounded-full bg-adaptive-amber-500-a12-a16 px-1.5 py-0.5">
                        <Text
                          textRole="micro"
                          className="font-t3-medium text-adaptive-amber-700-300"
                        >
                          {taskStatusLabel(task.status, t)}
                        </Text>
                      </View>
                      <Text textRole="micro" className="text-foreground-tertiary">
                        {formatRelativeTime(task.updatedAt, locale)}
                      </Text>
                    </View>
                  </View>

                  <View className="flex-row flex-wrap items-center gap-2">
                    {showOpenSession ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={busyKey !== null}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          onOpenSession(sessionTarget);
                        }}
                        className={cn(
                          "rounded-lg bg-amber-500 px-3 py-1.5 active:opacity-80",
                          busyKey !== null && "opacity-50",
                        )}
                      >
                        <Text textRole="micro" className="font-t3-bold text-white">
                          {t("Open Session", "进入会话")}
                        </Text>
                      </Pressable>
                    ) : null}

                    {showRetry ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={!canOperateThread || busyKey !== null}
                        onPress={() => void handleRetryTask(task)}
                        className={cn(
                          "rounded-lg border border-border bg-subtle px-3 py-1.5 active:opacity-80",
                          (!canOperateThread || busyKey !== null) && "opacity-50",
                        )}
                      >
                        <Text textRole="micro" className="font-t3-medium text-foreground">
                          {isBusy ? t("Working…", "处理中…") : t("Retry", "重试")}
                        </Text>
                      </Pressable>
                    ) : null}

                    {showDismiss ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={!canOperateThread || busyKey !== null}
                        onPress={() => void handleDismissTask(task)}
                        className={cn(
                          "rounded-lg border border-border bg-subtle px-3 py-1.5 active:opacity-80",
                          (!canOperateThread || busyKey !== null) && "opacity-50",
                        )}
                      >
                        <Text textRole="micro" className="font-t3-medium text-foreground">
                          {isBusy
                            ? t("Working…", "处理中…")
                            : task.status === "failed"
                              ? t("Dismiss", "忽略")
                              : t("Mark Handled", "确认已处理")}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>
        ) : null}
      </View>
    </View>
  );
}
