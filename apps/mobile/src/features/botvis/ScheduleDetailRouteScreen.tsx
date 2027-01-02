import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isTaskRunUnread } from "@t3tools/client-runtime/state/task-run-badges";
import { AuthOrchestrationOperateScope, EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { cn } from "../../lib/cn";
import { ScreenContent } from "../../components/ui/ScreenContent";
import {
  ScreenScrollView,
  ScreenScrollViewBottomInset,
  ScreenScrollViewSurface,
} from "../../components/ui/ScreenScrollView";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import {
  startOpeningEnvironmentThread,
  steadyNavigationThreadShellsAtom,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { openSettings } from "../settings/settings-navigation";
import { ActionPillButton } from "./ActionPillButton";
import { DemoConversationModal } from "./DemoConversationModal";
import { isBotvisDemoEnvironmentId, resolveDemoScheduleRunTarget } from "./demoWorkspace";
import { isThreadStatusRunning } from "./botsList.logic";
import {
  formatRelativeTime,
  formatShortTime,
  useBotvisMobileLocale,
  useBotvisMobileText,
} from "./i18n";
import type { ScheduleDetailRouteParams } from "./SchedulesTabScreen";
import {
  buildExecutionThreadLookup,
  buildScheduleChildConversationId,
  findMatchedOccurrenceThread,
  findMatchingExecutionThreads,
  formatScheduleRuleLabel,
  getUnifiedSchedulePrompt,
  getUnifiedScheduleTitle,
  isScheduleSubscriptionLoading,
  resolveMobileTaskRunRowPresentation,
  resolveUnifiedScheduleStatus,
  toUnifiedBotScheduleItem,
  toUnifiedProjectScheduleItem,
  type UnifiedScheduleStatus,
} from "./schedules.logic";
import { botvisMobileApi } from "./api";
import {
  bumpBotvisMobileRefresh,
  markMobileScheduleRunRead,
  useBotvisWorkspaceSnapshotView,
  useMobileScheduleRunReadState,
  useScheduleOccurrences,
} from "./state";
import type { ScheduleOccurrence, ScheduleOccurrenceStatus } from "./types";

type OccurrenceWithLinks = ScheduleOccurrence & {
  readonly conversationId?: string | null | undefined;
  readonly threadId?: string | null | undefined;
};

type ScheduleDetailListRow =
  | {
      readonly kind: "occurrence";
      readonly key: string;
      readonly occ: ScheduleOccurrence;
    }
  | {
      readonly kind: "project-thread";
      readonly key: string;
      readonly thread: EnvironmentThreadShell;
    };

function scheduleStatusTone(
  status: UnifiedScheduleStatus,
  t: (en: string, zh: string) => string,
): StatusTone {
  switch (status) {
    case "running":
      return {
        label: t("Running", "运行中"),
        pillClassName: "bg-adaptive-sky-500-a12-a16",
        textClassName: "text-adaptive-sky-700-300",
        dotClassName: "bg-adaptive-sky-600-400",
        breathing: true,
      };
    case "succeeded":
      return {
        label: t("Succeeded", "成功"),
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
    case "failed":
      return {
        label: t("Failed", "失败"),
        pillClassName: "bg-danger",
        textClassName: "text-danger-foreground",
      };
    case "paused":
      return {
        label: t("Paused", "已暂停"),
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      };
    case "pending":
      return {
        label: t("Pending", "待运行"),
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
  }
}

function occurrenceStatusTone(
  status: ScheduleOccurrenceStatus,
  t: (en: string, zh: string) => string,
): StatusTone {
  switch (status) {
    case "completed":
      return {
        label: t("Completed", "已完成"),
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
    case "running":
      return {
        label: t("Running", "运行中"),
        pillClassName: "bg-adaptive-sky-500-a12-a16",
        textClassName: "text-adaptive-sky-700-300",
        dotClassName: "bg-adaptive-sky-600-400",
        breathing: true,
      };
    case "failed":
      return {
        label: t("Failed", "失败"),
        pillClassName: "bg-danger",
        textClassName: "text-danger-foreground",
      };
    case "pending":
      return {
        label: t("Pending", "等待中"),
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "skipped":
      return {
        label: t("Skipped", "已跳过"),
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      };
  }
}

function projectRunTone(
  status: "never" | "running" | "succeeded" | "failed",
  t: (en: string, zh: string) => string,
): StatusTone {
  switch (status) {
    case "running":
      return occurrenceStatusTone("running", t);
    case "succeeded":
      return occurrenceStatusTone("completed", t);
    case "failed":
      return occurrenceStatusTone("failed", t);
    case "never":
      return {
        label: t("Never run", "尚未执行"),
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      };
  }
}

function parseMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function ScheduleDetailRouteScreen({ route }: StaticScreenProps<ScheduleDetailRouteParams>) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const insets = useSafeAreaInsets();

  const envId = EnvironmentId.make(route.params.environmentId);
  const { kind, scheduleId } = route.params;

  const snapshot = useBotvisWorkspaceSnapshotView(envId);
  const hostTasksQuery = useEnvironmentQuery(
    kind === "project"
      ? serverEnvironment.scheduledTasksLive({ environmentId: envId, input: {} })
      : null,
  );
  const occurrencesQuery = useScheduleOccurrences(
    kind === "bot" ? envId : null,
    kind === "bot" ? scheduleId : null,
  );
  const workspaceProjects = useProjects();
  const allThreads = useAtomValue(steadyNavigationThreadShellsAtom);

  const runHostTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "botvis mobile schedule detail run now",
    reportFailure: false,
  });
  const setHostTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "botvis mobile schedule detail toggle",
    reportFailure: false,
  });
  const visitThread = useAtomCommand(threadEnvironment.visit, {
    reportFailure: false,
  });
  const localRunReadState = useMobileScheduleRunReadState(envId);

  const [busyAction, setBusyAction] = useState<"trigger" | "toggle" | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [demoRunTarget, setDemoRunTarget] = useState<{
    readonly botId: string;
    readonly botAvatar?: string | null | undefined;
    readonly botName: string;
    readonly conversationId: string;
    readonly subtitle: string;
  } | null>(null);

  const projectNameById = new Map<string, string>();
  for (const proj of snapshot.projects) {
    projectNameById.set(proj.id, proj.name);
  }
  for (const proj of workspaceProjects) {
    if (proj.environmentId === envId) {
      projectNameById.set(proj.id, proj.title);
    }
  }

  const botSchedule =
    kind === "bot" ? (snapshot.schedules.find((item) => item.id === scheduleId) ?? null) : null;
  const hostTask =
    kind === "project"
      ? (hostTasksQuery.data?.tasks.find((item) => item.id === scheduleId) ?? null)
      : null;

  const sortedOccurrences = [...occurrencesQuery.occurrences].sort(
    (left, right) => parseMs(right.scheduledAt) - parseMs(left.scheduledAt),
  );

  const botName = botSchedule
    ? (snapshot.bots.find((bot) => bot.id === botSchedule.botId)?.name ?? botSchedule.botId)
    : "";

  const unifiedItem =
    kind === "bot" && botSchedule
      ? toUnifiedBotScheduleItem({
          environmentId: envId,
          schedule: botSchedule,
          botName,
          latestOccurrence: sortedOccurrences[0] ?? null,
        })
      : kind === "project" && hostTask
        ? toUnifiedProjectScheduleItem({
            environmentId: envId,
            task: hostTask,
            projectName: projectNameById.get(hostTask.projectId) ?? hostTask.projectId,
            timezone: hostTasksQuery.data?.timeZone ?? null,
          })
        : null;

  const scheduleTitle = unifiedItem
    ? getUnifiedScheduleTitle(unifiedItem)
    : t("Schedule details", "定时任务详情");
  const ownerLabel = unifiedItem
    ? unifiedItem.kind === "bot"
      ? t(`Bot · ${unifiedItem.botName}`, `Bot · ${unifiedItem.botName}`)
      : t(`Project · ${unifiedItem.projectName}`, `项目 · ${unifiedItem.projectName}`)
    : undefined;

  const projectTasksLoading = kind === "project" && isScheduleSubscriptionLoading(hostTasksQuery);
  const isLoading =
    unifiedItem === null && ((kind === "bot" && snapshot.isLoading) || projectTasksLoading);
  const isRefreshing =
    snapshot.isRefreshing || projectTasksLoading || occurrencesQuery.isRefreshing;
  const loadError =
    snapshot.error ?? (kind === "project" ? hostTasksQuery.error : occurrencesQuery.error);

  const handleRefresh = async () => {
    if (kind === "project") {
      hostTasksQuery.refresh();
    } else {
      await occurrencesQuery.refresh();
    }
    await snapshot.refresh();
  };

  const handleTriggerNow = async () => {
    if (!unifiedItem || busyAction !== null) return;
    if (unifiedItem.kind === "project" && unifiedItem.schedule.type === "webhook") {
      Dialog.alert(
        t("Webhook trigger", "Webhook 任务"),
        t(
          "Webhook tasks run automatically when their endpoint receives a request.",
          "Webhook 类型的定时任务仅在收到 HTTP 请求时触发。",
        ),
      );
      return;
    }

    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setBusyAction("trigger");
    if (unifiedItem.kind === "bot") {
      let outcome:
        | {
            readonly ok: true;
            readonly res: {
              readonly ok: boolean;
              readonly occurrence?: ScheduleOccurrence | null;
            };
          }
        | { readonly ok: false; readonly error: unknown };
      try {
        const res = await botvisMobileApi.triggerSchedule(envId, unifiedItem.id);
        outcome = { ok: true, res };
      } catch (error) {
        outcome = { ok: false, error };
      }
      if (!outcome.ok) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        Dialog.alert(
          t("Could not trigger schedule", "立即触发失败"),
          outcome.error instanceof Error
            ? outcome.error.message
            : t("Unknown error", "发生未知错误"),
        );
        setBusyAction(null);
        return;
      }
      if (!outcome.res.ok) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
        Dialog.alert(
          t("Trigger skipped", "本次未执行"),
          outcome.res.occurrence?.error ??
            t(
              "Skipped because the previous run is still in progress.",
              "上一次任务仍在运行中，本次定时执行已自动跳过。",
            ),
        );
      } else {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      }
      bumpBotvisMobileRefresh();
      await Promise.all([occurrencesQuery.refresh(), snapshot.refresh()]);
      setBusyAction(null);
      return;
    }

    if (!readEnvironmentScope(envId, AuthOrchestrationOperateScope)) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      Dialog.alert(
        t("Permission required", "需要操作权限"),
        t(
          "This connection cannot trigger scheduled tasks in this environment.",
          "当前连接无权在此环境手动触发定时任务。",
        ),
      );
      setBusyAction(null);
      return;
    }

    let hostOutcome:
      | {
          readonly ok: true;
          readonly result: Awaited<ReturnType<typeof runHostTaskNow>>;
        }
      | { readonly ok: false; readonly error: unknown };
    try {
      const result = await runHostTaskNow({
        environmentId: envId,
        input: { id: unifiedItem.id },
      });
      hostOutcome = { ok: true, result };
    } catch (error) {
      hostOutcome = { ok: false, error };
    }
    if (!hostOutcome.ok) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      Dialog.alert(
        t("Could not trigger schedule", "立即触发失败"),
        hostOutcome.error instanceof Error
          ? hostOutcome.error.message
          : t("Unknown error", "发生未知错误"),
      );
      setBusyAction(null);
      return;
    }
    if (hostOutcome.result._tag === "Failure") {
      if (!isAtomCommandInterrupted(hostOutcome.result)) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        Dialog.alert(
          t("Could not trigger schedule", "立即触发失败"),
          String(squashAtomCommandFailure(hostOutcome.result)),
        );
      }
      setBusyAction(null);
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    hostTasksQuery.refresh();
    bumpBotvisMobileRefresh();
    setBusyAction(null);
  };

  const handleToggleEnabled = async () => {
    if (!unifiedItem || busyAction !== null) return;
    void Haptics.selectionAsync().catch(() => {});
    setBusyAction("toggle");
    if (unifiedItem.kind === "bot") {
      let toggleOutcome: { readonly ok: true } | { readonly ok: false; readonly error: unknown };
      try {
        await botvisMobileApi.patchSchedule(envId, unifiedItem.id, {
          enabled: !unifiedItem.enabled,
        });
        toggleOutcome = { ok: true };
      } catch (error) {
        toggleOutcome = { ok: false, error };
      }
      if (!toggleOutcome.ok) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        Dialog.alert(
          t("Could not update schedule", "更新任务状态失败"),
          toggleOutcome.error instanceof Error
            ? toggleOutcome.error.message
            : t("Unknown error", "发生未知错误"),
        );
      } else {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        bumpBotvisMobileRefresh();
        await snapshot.refresh();
      }
      setBusyAction(null);
      return;
    }

    if (!readEnvironmentScope(envId, AuthOrchestrationOperateScope)) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      Dialog.alert(
        t("Permission required", "需要操作权限"),
        t(
          "This connection cannot update scheduled tasks in this environment.",
          "当前连接无权修改此环境的定时任务。",
        ),
      );
      setBusyAction(null);
      return;
    }

    let hostToggleOutcome:
      | {
          readonly ok: true;
          readonly result: Awaited<ReturnType<typeof setHostTaskEnabled>>;
        }
      | { readonly ok: false; readonly error: unknown };
    try {
      const result = await setHostTaskEnabled({
        environmentId: envId,
        input: { id: unifiedItem.id, enabled: !unifiedItem.enabled },
      });
      hostToggleOutcome = { ok: true, result };
    } catch (error) {
      hostToggleOutcome = { ok: false, error };
    }
    if (!hostToggleOutcome.ok) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      Dialog.alert(
        t("Could not update schedule", "更新任务状态失败"),
        hostToggleOutcome.error instanceof Error
          ? hostToggleOutcome.error.message
          : t("Unknown error", "发生未知错误"),
      );
      setBusyAction(null);
      return;
    }
    if (hostToggleOutcome.result._tag === "Failure") {
      if (!isAtomCommandInterrupted(hostToggleOutcome.result)) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        Dialog.alert(
          t("Could not update schedule", "更新任务状态失败"),
          String(squashAtomCommandFailure(hostToggleOutcome.result)),
        );
      }
      setBusyAction(null);
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    hostTasksQuery.refresh();
    bumpBotvisMobileRefresh();
    setBusyAction(null);
  };

  const openThreadById = (threadId: ThreadId) => {
    void Haptics.selectionAsync().catch(() => {});
    startOpeningEnvironmentThread(envId, threadId);
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(envId),
        threadId: String(threadId),
      },
    });
  };

  const syncDetailRunRead = (input: {
    readonly key: string;
    readonly scheduledAt: string;
    readonly startedAt: string | null;
    readonly completedAt: string | null;
    readonly threadId: ThreadId | null;
    readonly rootTaskId?: string | null | undefined;
  }) => {
    const readAt = markMobileScheduleRunRead({
      environmentId: envId,
      key: input.key,
      scheduledAt: input.scheduledAt,
      startedAt: input.startedAt,
      completedAt: input.completedAt,
    });
    if (input.threadId) {
      void visitThread({
        environmentId: envId,
        input: {
          threadId: input.threadId,
          visitedAt: readAt,
        },
      });
    }
    if (input.rootTaskId) {
      void botvisMobileApi.markTasksRead(envId, [input.rootTaskId]).catch(() => undefined);
    }
  };

  const openOccurrenceConversation = async (input: {
    readonly occurrence: ScheduleOccurrence;
    readonly conversationId: string | null;
    readonly directThreadId: ThreadId | null;
  }) => {
    if (openingId !== null) return;
    void Haptics.selectionAsync().catch(() => {});
    const { occurrence } = input;
    if (isBotvisDemoEnvironmentId(envId)) {
      syncDetailRunRead({
        key: `occ:${occurrence.id}`,
        scheduledAt: occurrence.scheduledAt,
        startedAt: occurrence.startedAt ?? null,
        completedAt: occurrence.completedAt ?? null,
        threadId: null,
        rootTaskId: occurrence.rootTaskId?.trim() || null,
      });
      const target = resolveDemoScheduleRunTarget({
        scheduleId: occurrence.scheduleId,
        botId: occurrence.botId ?? botSchedule?.botId,
      });
      const matchedBot = snapshot.bots.find((bot) => bot.id === target.botId);
      setDemoRunTarget({
        botId: target.botId,
        botAvatar: matchedBot?.avatar ?? null,
        botName: matchedBot?.name ?? botName ?? "Botvis",
        conversationId: target.conversationId,
        subtitle: `${scheduleTitle} · ${t("Demo Run", "演示记录")}`,
      });
      return;
    }
    if (input.directThreadId) {
      syncDetailRunRead({
        key: `occ:${occurrence.id}`,
        scheduledAt: occurrence.scheduledAt,
        startedAt: occurrence.startedAt ?? null,
        completedAt: occurrence.completedAt ?? null,
        threadId: input.directThreadId,
        rootTaskId: occurrence.rootTaskId?.trim() || null,
      });
      openThreadById(input.directThreadId);
      return;
    }
    if (!input.conversationId) {
      return;
    }

    setOpeningId(occurrence.id);
    let outcome:
      | { readonly ok: true; readonly threadId: string }
      | { readonly ok: false; readonly error: unknown };
    try {
      const ensured = await botvisMobileApi.ensureConversationThread(envId, input.conversationId);
      outcome = { ok: true, threadId: ensured.threadId };
    } catch (error) {
      outcome = { ok: false, error };
    }
    setOpeningId(null);
    if (!outcome.ok) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      Dialog.alert(
        t("Could not open conversation", "无法打开会话"),
        outcome.error instanceof Error ? outcome.error.message : t("Unknown error", "发生未知错误"),
      );
      return;
    }
    const resolvedThreadId = ThreadId.make(outcome.threadId);
    syncDetailRunRead({
      key: `occ:${occurrence.id}`,
      scheduledAt: occurrence.scheduledAt,
      startedAt: occurrence.startedAt ?? null,
      completedAt: occurrence.completedAt ?? null,
      threadId: resolvedThreadId,
      rootTaskId: occurrence.rootTaskId?.trim() || null,
    });
    openThreadById(resolvedThreadId);
  };

  const envThreads = allThreads.filter((thread) => thread.environmentId === envId);
  const threadLookup = buildExecutionThreadLookup(envThreads);
  const conversationIds = new Set(snapshot.conversations.map((conv) => conv.id));

  const matchedProjectThreads =
    unifiedItem?.kind === "project" ? findMatchingExecutionThreads(unifiedItem, envThreads) : [];

  const isWebhook = unifiedItem?.kind === "project" && unifiedItem.schedule.type === "webhook";

  const listRows: ScheduleDetailListRow[] =
    unifiedItem === null
      ? []
      : unifiedItem.kind === "bot"
        ? sortedOccurrences.map((occ) => ({
            kind: "occurrence" as const,
            key: `occ:${occ.id}`,
            occ,
          }))
        : matchedProjectThreads.map((thread) => ({
            kind: "project-thread" as const,
            key: `thread:${thread.environmentId}:${thread.id}`,
            thread,
          }));

  const headerContent = (
    <View className="gap-4 pb-3">
      {loadError ? (
        <View className="rounded-2xl border border-danger-border bg-danger px-4 py-3">
          <Text textRole="footnote" className="text-danger-foreground">
            {loadError}
          </Text>
        </View>
      ) : null}

      {isLoading ? (
        <View className="items-center gap-3 py-12">
          <AppActivityIndicator colorClassName="accent-icon" />
          <Text textRole="footnote" className="text-foreground-muted">
            {t("Loading schedule details…", "正在加载定时任务详情…")}
          </Text>
        </View>
      ) : unifiedItem === null ? (
        <View className="pt-6">
          <EmptyState
            title={t("Schedule not found", "未找到定时任务")}
            detail={t(
              "This schedule may have been deleted or belongs to an offline environment.",
              "该定时任务可能已被删除，或所属环境尚未连接。",
            )}
            actionLabel={t("Refresh", "刷新")}
            onAction={() => void handleRefresh()}
          />
        </View>
      ) : (
        <>
          <View className="flex-row flex-wrap items-center gap-2.5">
            <ActionPillButton
              tone="primary"
              size="md"
              icon="play"
              label={
                busyAction === "trigger" ? t("Triggering…", "触发中…") : t("Run Now", "立即触发")
              }
              loading={busyAction === "trigger"}
              disabled={busyAction !== null || isWebhook}
              onPress={() => void handleTriggerNow()}
            />
            <ActionPillButton
              tone="secondary"
              size="md"
              icon={unifiedItem.enabled ? "pause" : "play"}
              label={unifiedItem.enabled ? t("Pause", "暂停") : t("Enable", "启用")}
              loading={busyAction === "toggle"}
              disabled={busyAction !== null}
              onPress={() => void handleToggleEnabled()}
            />
            <ActionPillButton
              tone="secondary"
              size="md"
              icon="arrow.clockwise"
              label={t("Refresh", "刷新")}
              loading={isRefreshing}
              disabled={busyAction !== null}
              onPress={() => void handleRefresh()}
            />
          </View>

          <View className="gap-3.5 rounded-[22px] border border-border bg-card p-4">
            <View className="flex-row items-center justify-between gap-2">
              <View className="flex-row items-center gap-1.5 rounded-full bg-grouped-card px-2.5 py-1">
                <SymbolView
                  name={unifiedItem.kind === "bot" ? "robot" : "folder"}
                  size={13}
                  tintColorClassName="accent-icon-muted"
                />
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  {ownerLabel ?? ""}
                </Text>
              </View>
              <StatusPill
                {...scheduleStatusTone(resolveUnifiedScheduleStatus(unifiedItem), t)}
                size="compact"
              />
            </View>

            <View className="gap-2.5 border-t border-border-subtle pt-3">
              <View className="flex-row items-start justify-between gap-3">
                <Text textRole="caption" className="text-foreground-muted">
                  {t("Schedule rule", "调度规则")}
                </Text>
                <Text textRole="caption" className="shrink text-right font-mono text-foreground">
                  {unifiedItem.timezone
                    ? `${formatScheduleRuleLabel(unifiedItem, locale)} · ${unifiedItem.timezone}`
                    : formatScheduleRuleLabel(unifiedItem, locale)}
                </Text>
              </View>

              <View className="flex-row items-start justify-between gap-3">
                <Text textRole="caption" className="text-foreground-muted">
                  {t("Next run", "下次执行")}
                </Text>
                <Text textRole="caption" className="shrink text-right tabular-nums text-foreground">
                  {!unifiedItem.enabled
                    ? t("Paused", "已暂停")
                    : unifiedItem.nextRunAt
                      ? `${formatShortTime(unifiedItem.nextRunAt, locale)} (${formatRelativeTime(unifiedItem.nextRunAt, locale)})`
                      : "-"}
                </Text>
              </View>

              <View className="flex-row items-start justify-between gap-3">
                <Text textRole="caption" className="text-foreground-muted">
                  {t("Last run", "上次执行")}
                </Text>
                <Text textRole="caption" className="shrink text-right tabular-nums text-foreground">
                  {unifiedItem.lastRunAt
                    ? `${formatShortTime(unifiedItem.lastRunAt, locale)} (${formatRelativeTime(unifiedItem.lastRunAt, locale)})`
                    : t("Never", "尚未执行")}
                </Text>
              </View>

              <View className="flex-row items-start justify-between gap-3">
                <Text textRole="caption" className="text-foreground-muted">
                  {t("Run count", "累计次数")}
                </Text>
                <Text
                  textRole="caption"
                  className="shrink text-right font-mono tabular-nums text-foreground"
                >
                  {unifiedItem.kind === "project"
                    ? String(unifiedItem.runCount)
                    : occurrencesQuery.isLoading && sortedOccurrences.length === 0
                      ? "-"
                      : String(sortedOccurrences.length)}
                </Text>
              </View>
            </View>

            <View className="gap-1.5 border-t border-border-subtle pt-3">
              <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                {t("Prompt preview", "执行指令")}
              </Text>
              <View className="rounded-2xl bg-grouped-card p-3">
                <Text textRole="footnote" className="leading-relaxed text-foreground">
                  {getUnifiedSchedulePrompt(unifiedItem)}
                </Text>
              </View>
            </View>
          </View>

          <View className="flex-row items-center justify-between px-1">
            <Text textRole="headline" className="font-t3-bold text-foreground">
              {t("Execution History", "执行记录")}
            </Text>
            <Text textRole="caption" className="font-mono tabular-nums text-foreground-muted">
              {unifiedItem.kind === "bot"
                ? String(sortedOccurrences.length)
                : String(matchedProjectThreads.length)}
            </Text>
          </View>

          {unifiedItem.kind === "project" ? (
            <View className="gap-2.5 rounded-[20px] border border-border bg-card p-4">
              <View className="flex-row flex-wrap items-center justify-between gap-2">
                <StatusPill {...projectRunTone(unifiedItem.lastRunStatus, t)} size="compact" />
                <Text className="text-2xs tabular-nums text-foreground-muted">
                  {unifiedItem.lastRunAt
                    ? formatShortTime(unifiedItem.lastRunAt, locale)
                    : t("No runs yet", "尚未执行")}
                </Text>
              </View>

              <Text textRole="caption" className="text-foreground-muted">
                {t(
                  `Total executions: ${unifiedItem.runCount}`,
                  `累计执行次数: ${unifiedItem.runCount}`,
                )}
              </Text>

              {unifiedItem.lastRunError ? (
                <View className="rounded-xl border border-danger-border bg-danger px-3 py-2">
                  <Text textRole="caption" className="text-danger-foreground">
                    {unifiedItem.lastRunError}
                  </Text>
                </View>
              ) : null}

              {unifiedItem.threadId !== null &&
              !matchedProjectThreads.some((thread) => thread.id === unifiedItem.threadId) ? (
                <View className="flex-row pt-1">
                  <ActionPillButton
                    tone="secondary"
                    icon="text.bubble"
                    label={t("Open execution session", "进入执行会话")}
                    onPress={() => {
                      if (unifiedItem.threadId !== null) {
                        openThreadById(unifiedItem.threadId);
                      }
                    }}
                  />
                </View>
              ) : null}
            </View>
          ) : null}
        </>
      )}
    </View>
  );

  const emptyHistoryContent =
    unifiedItem === null ? null : unifiedItem.kind === "bot" ? (
      occurrencesQuery.isLoading && sortedOccurrences.length === 0 ? (
        <View className="items-center gap-2 rounded-[20px] border border-border bg-card py-8">
          <AppActivityIndicator colorClassName="accent-icon" />
          <Text textRole="caption" className="text-foreground-muted">
            {t("Loading execution records…", "正在加载执行记录…")}
          </Text>
        </View>
      ) : (
        <EmptyState
          title={t("No execution history yet", "暂无执行记录")}
          detail={t(
            "Tap Run Now above to trigger an immediate run.",
            "点击上方「立即触发」可手动执行一次并查看记录。",
          )}
        />
      )
    ) : unifiedItem.threadId === null ? (
      <EmptyState
        title={t("No execution sessions yet", "暂无关联执行会话")}
        detail={t(
          "Sessions created when this task runs will appear here for one-tap access.",
          "任务执行生成的会话将显示在这里，可一键进入查看详情。",
        )}
      />
    ) : null;

  return (
    <View collapsable={false} className="flex-1 bg-screen">
      <AppBar
        title={scheduleTitle}
        subtitle={ownerLabel}
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
          else navigation.dispatch(StackActions.replace("Home"));
        }}
        hideBottomBorder
      />

      <ScreenScrollViewBottomInset value={0}>
        <ScreenScrollViewSurface value="bg-screen">
          <ScreenContent surface="screen">
            <LegendList
              data={listRows}
              extraData={{
                locale,
                openingId,
                localRunReadState,
                isRefreshing,
                busyAction,
              }}
              keyExtractor={(row) => row.key}
              estimatedItemSize={128}
              recycleItems
              renderScrollComponent={ScreenScrollView}
              contentInsetAdjustmentBehavior="automatic"
              showsVerticalScrollIndicator={false}
              className="flex-1"
              refreshControl={
                <RefreshControl refreshing={isRefreshing} onRefresh={() => void handleRefresh()} />
              }
              contentContainerStyle={{
                paddingHorizontal: 16,
                paddingTop: 12,
                paddingBottom: Math.max(insets.bottom, 20) + 20,
              }}
              ListHeaderComponent={headerContent}
              ListEmptyComponent={emptyHistoryContent}
              renderItem={({ item: row }) => {
                if (row.kind === "occurrence") {
                  const occ = row.occ;
                  const occMeta = occ as OccurrenceWithLinks;
                  const childConvId = occ.rootTaskId
                    ? buildScheduleChildConversationId(occ.rootTaskId)
                    : null;
                  const matchedThread = findMatchedOccurrenceThread(occMeta, threadLookup);
                  const resolvedConversationId =
                    occMeta.conversationId ??
                    (childConvId && conversationIds.has(childConvId) ? childConvId : null) ??
                    (matchedThread
                      ? null
                      : unifiedItem?.kind === "bot"
                        ? (unifiedItem.reportConversationId ?? null)
                        : null);
                  const canOpenConversation =
                    isBotvisDemoEnvironmentId(envId) ||
                    resolvedConversationId !== null ||
                    matchedThread !== undefined;
                  const occProjects = (occ.resolvedProjectIds ?? []).map(
                    (pid) => projectNameById.get(pid) ?? pid,
                  );
                  let effectiveStatus: ScheduleOccurrenceStatus = occ.status;
                  if (
                    matchedThread &&
                    isThreadStatusRunning(matchedThread.runtime?.status) &&
                    occ.status !== "completed" &&
                    occ.status !== "failed"
                  ) {
                    effectiveStatus = "running";
                  }
                  const needsApproval = Boolean(
                    matchedThread?.hasPendingApprovals ||
                    matchedThread?.pendingSubagentRequest === "approval",
                  );
                  const needsInput =
                    !needsApproval &&
                    Boolean(
                      matchedThread?.hasPendingUserInput ||
                      matchedThread?.pendingSubagentRequest === "user_input",
                    );
                  const occKey = `occ:${occ.id}`;
                  const isUnread = isTaskRunUnread(
                    {
                      status: effectiveStatus,
                      silent: occ.silent,
                      needsApproval,
                      needsInput,
                      scheduledAt: occ.scheduledAt,
                      startedAt: occ.startedAt ?? null,
                      completedAt: occ.completedAt ?? null,
                      threadLastVisitedAt: matchedThread?.lastVisitedAt ?? null,
                    },
                    { localOverride: localRunReadState[occKey] },
                  );
                  const presentation = resolveMobileTaskRunRowPresentation({
                    status: effectiveStatus,
                    needsApproval,
                    needsInput,
                    isUnread,
                    t,
                  });

                  return (
                    <View
                      className={cn(
                        "mb-3 gap-2.5 rounded-[20px] border bg-card p-4",
                        presentation.cardBorderClassName,
                      )}
                    >
                      <View className="flex-row flex-wrap items-center justify-between gap-2">
                        <StatusPill {...presentation.statusTone} size="compact" />
                        <Text className="text-2xs tabular-nums text-foreground-muted">
                          {occ.completedAt
                            ? `${formatShortTime(occ.scheduledAt, locale)} -> ${formatShortTime(occ.completedAt, locale)}`
                            : formatShortTime(occ.scheduledAt, locale)}
                        </Text>
                      </View>

                      {occProjects.length > 0 ? (
                        <View className="flex-row flex-wrap items-center gap-1.5">
                          {occProjects.slice(0, 4).map((name) => (
                            <View key={name} className="rounded-md bg-grouped-card px-2 py-0.5">
                              <Text className="text-2xs text-foreground-muted">{name}</Text>
                            </View>
                          ))}
                          {occProjects.length > 4 ? (
                            <Text className="text-2xs text-foreground-muted">
                              +{occProjects.length - 4}
                            </Text>
                          ) : null}
                        </View>
                      ) : null}

                      {occ.contextSummary ? (
                        <Text textRole="caption" className={presentation.summaryColorClassName}>
                          {occ.contextSummary}
                        </Text>
                      ) : null}

                      {occ.error ? (
                        <View
                          className={cn(
                            "rounded-xl border px-3 py-2",
                            presentation.errorBoxClassName,
                          )}
                        >
                          <Text textRole="caption" className={presentation.errorTextClassName}>
                            {occ.error}
                          </Text>
                        </View>
                      ) : null}

                      {canOpenConversation ? (
                        <View className="flex-row pt-1">
                          <ActionPillButton
                            tone="secondary"
                            icon="text.bubble"
                            label={t("View conversation", "查看对话")}
                            loading={openingId === occ.id}
                            disabled={openingId !== null}
                            onPress={() =>
                              void openOccurrenceConversation({
                                occurrence: occ,
                                conversationId: resolvedConversationId,
                                directThreadId: matchedThread?.id ?? null,
                              })
                            }
                          />
                        </View>
                      ) : null}
                    </View>
                  );
                }

                const thread = row.thread;
                const runtimeStatus = thread.runtime?.status ?? null;
                const threadStatus: ScheduleOccurrenceStatus = isThreadStatusRunning(runtimeStatus)
                  ? "running"
                  : runtimeStatus === "failed" || thread.latestRun?.status === "failed"
                    ? "failed"
                    : thread.latestRun?.status === "interrupted" ||
                        thread.latestRun?.status === "cancelled"
                      ? "skipped"
                      : "completed";
                const needsApproval = Boolean(
                  thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval",
                );
                const needsInput =
                  !needsApproval &&
                  Boolean(
                    thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input",
                  );
                const runKey = `host-thread:${thread.id}`;
                const scheduledAt = thread.createdAt ?? thread.updatedAt;
                const isUnread = isTaskRunUnread(
                  {
                    status: threadStatus,
                    scheduledAt,
                    startedAt: thread.createdAt ?? null,
                    completedAt: thread.latestRun?.completedAt ?? null,
                    threadLastVisitedAt: thread.lastVisitedAt ?? null,
                  },
                  { localOverride: localRunReadState[runKey] },
                );
                const presentation = resolveMobileTaskRunRowPresentation({
                  status: threadStatus,
                  needsApproval,
                  needsInput,
                  isUnread,
                  t,
                });

                return (
                  <View
                    className={cn(
                      "mb-3 gap-2.5 rounded-[20px] border bg-card p-4",
                      presentation.cardBorderClassName,
                    )}
                  >
                    <View className="flex-row items-center justify-between gap-2">
                      <StatusPill {...presentation.statusTone} size="compact" />
                      <Text className="text-2xs tabular-nums text-foreground-muted">
                        {formatRelativeTime(thread.updatedAt, locale)}
                      </Text>
                    </View>

                    <Text
                      textRole="body"
                      className={cn(
                        presentation.titleBold && "font-t3-medium",
                        presentation.titleColorClassName,
                      )}
                      numberOfLines={1}
                    >
                      {thread.title || t("Scheduled session", "定时执行会话")}
                    </Text>

                    <View className="flex-row">
                      <ActionPillButton
                        tone="secondary"
                        icon="text.bubble"
                        label={t("Open execution session", "进入执行会话")}
                        onPress={() => {
                          syncDetailRunRead({
                            key: runKey,
                            scheduledAt,
                            startedAt: thread.createdAt ?? null,
                            completedAt: thread.latestRun?.completedAt ?? null,
                            threadId: thread.id,
                          });
                          openThreadById(thread.id);
                        }}
                      />
                    </View>
                  </View>
                );
              }}
            />
          </ScreenContent>
        </ScreenScrollViewSurface>
      </ScreenScrollViewBottomInset>
      <DemoConversationModal
        visible={demoRunTarget !== null}
        botId={demoRunTarget?.botId ?? null}
        botAvatar={demoRunTarget?.botAvatar}
        conversationId={demoRunTarget?.conversationId ?? null}
        title={demoRunTarget?.botName ?? "Botvis"}
        subtitle={demoRunTarget?.subtitle}
        onClose={() => setDemoRunTarget(null)}
        onConnectHost={() => openSettings(navigation, "SettingsEnvironmentNew")}
      />
    </View>
  );
}
