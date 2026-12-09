import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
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
import { ScreenContent } from "../../components/ui/ScreenContent";
import {
  ScreenScrollView as ScrollView,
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
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { ActionPillButton } from "./ActionPillButton";
import {
  formatRelativeTime,
  formatShortTime,
  useBotvisMobileLocale,
  useBotvisMobileText,
} from "./i18n";
import { extractBotConversationIdFromThreadId } from "./projectIdentity";
import type { ScheduleDetailRouteParams } from "./SchedulesTabScreen";
import {
  findMatchingExecutionThreads,
  formatScheduleRuleLabel,
  getUnifiedSchedulePrompt,
  getUnifiedScheduleTitle,
  resolveUnifiedScheduleStatus,
  toUnifiedBotScheduleItem,
  toUnifiedProjectScheduleItem,
  type UnifiedScheduleStatus,
} from "./schedules.logic";
import { botvisMobileApi } from "./api";
import {
  bumpBotvisMobileRefresh,
  useBotvisWorkspaceSnapshot,
  useScheduleOccurrences,
} from "./state";
import type { ScheduleOccurrence, ScheduleOccurrenceStatus } from "./types";

type OccurrenceWithLinks = ScheduleOccurrence & {
  readonly conversationId?: string | null | undefined;
  readonly threadId?: string | null | undefined;
};

function scheduleStatusTone(
  status: UnifiedScheduleStatus,
  t: (en: string, zh: string) => string,
): StatusTone {
  switch (status) {
    case "running":
      return {
        label: t("Running", "运行中"),
        pillClassName: "bg-primary/15",
        textClassName: "text-primary-text",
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
        pillClassName: "bg-primary/15",
        textClassName: "text-primary-text",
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

  const snapshot = useBotvisWorkspaceSnapshot(envId);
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

  const [busyAction, setBusyAction] = useState<"trigger" | "toggle" | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);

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

  const isLoading =
    unifiedItem === null &&
    ((kind === "bot" && snapshot.isLoading) || (kind === "project" && hostTasksQuery.isPending));
  const isRefreshing =
    snapshot.isRefreshing ||
    (kind === "project" && hostTasksQuery.isPending) ||
    occurrencesQuery.isLoading;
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
            t("This schedule was skipped by its concurrency policy.", "本次触发因并发策略被跳过。"),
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

  const openOccurrenceConversation = async (input: {
    readonly occurrenceId: string;
    readonly conversationId: string | null;
    readonly directThreadId: ThreadId | null;
  }) => {
    if (openingId !== null) return;
    void Haptics.selectionAsync().catch(() => {});
    if (!input.conversationId) {
      if (input.directThreadId) {
        openThreadById(input.directThreadId);
      }
      return;
    }

    setOpeningId(input.occurrenceId);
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
    openThreadById(ThreadId.make(outcome.threadId));
  };

  const envThreads = allThreads.filter((thread) => thread.environmentId === envId);
  const conversationIds = new Set(snapshot.conversations.map((conv) => conv.id));

  const matchedProjectThreads =
    unifiedItem?.kind === "project" ? findMatchingExecutionThreads(unifiedItem, envThreads) : [];

  const isWebhook = unifiedItem?.kind === "project" && unifiedItem.schedule.type === "webhook";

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
            <ScrollView
              contentInsetAdjustmentBehavior="automatic"
              showsVerticalScrollIndicator={false}
              className="flex-1"
              refreshControl={
                <RefreshControl refreshing={isRefreshing} onRefresh={() => void handleRefresh()} />
              }
              contentContainerClassName="gap-4 px-4 pt-3"
              contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 20 }}
            >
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
                        busyAction === "trigger"
                          ? t("Triggering…", "触发中…")
                          : t("Run Now", "立即触发")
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
                        <Text
                          textRole="caption"
                          className="shrink text-right font-mono text-foreground"
                        >
                          {unifiedItem.timezone
                            ? `${formatScheduleRuleLabel(unifiedItem, locale)} · ${unifiedItem.timezone}`
                            : formatScheduleRuleLabel(unifiedItem, locale)}
                        </Text>
                      </View>

                      <View className="flex-row items-start justify-between gap-3">
                        <Text textRole="caption" className="text-foreground-muted">
                          {t("Next run", "下次执行")}
                        </Text>
                        <Text
                          textRole="caption"
                          className="shrink text-right tabular-nums text-foreground"
                        >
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
                        <Text
                          textRole="caption"
                          className="shrink text-right tabular-nums text-foreground"
                        >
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

                  <View className="gap-3">
                    <View className="flex-row items-center justify-between px-1">
                      <Text textRole="headline" className="font-t3-bold text-foreground">
                        {t("Execution History", "执行记录")}
                      </Text>
                      <Text
                        textRole="caption"
                        className="font-mono tabular-nums text-foreground-muted"
                      >
                        {unifiedItem.kind === "bot"
                          ? String(sortedOccurrences.length)
                          : String(matchedProjectThreads.length)}
                      </Text>
                    </View>

                    {unifiedItem.kind === "bot" ? (
                      occurrencesQuery.isLoading && sortedOccurrences.length === 0 ? (
                        <View className="items-center gap-2 rounded-[20px] border border-border bg-card py-8">
                          <AppActivityIndicator colorClassName="accent-icon" />
                          <Text textRole="caption" className="text-foreground-muted">
                            {t("Loading execution records…", "正在加载执行记录…")}
                          </Text>
                        </View>
                      ) : sortedOccurrences.length === 0 ? (
                        <EmptyState
                          title={t("No execution history yet", "暂无执行记录")}
                          detail={t(
                            "Tap Run Now above to trigger an immediate run.",
                            "点击上方「立即触发」可手动执行一次并查看记录。",
                          )}
                        />
                      ) : (
                        sortedOccurrences.map((occ) => {
                          const occMeta = occ as OccurrenceWithLinks;
                          const childConvId = occ.rootTaskId
                            ? `conv_sched_${occ.rootTaskId}`
                            : null;
                          const matchedThread = allThreads.find(
                            (thread) =>
                              thread.environmentId === envId &&
                              ((occMeta.threadId != null && thread.id === occMeta.threadId) ||
                                (occ.rootTaskId.length > 0 &&
                                  (thread.id === `botvis:task:${occ.rootTaskId}` ||
                                    extractBotConversationIdFromThreadId(thread.id) ===
                                      childConvId)) ||
                                (occMeta.conversationId != null &&
                                  extractBotConversationIdFromThreadId(thread.id) ===
                                    occMeta.conversationId)),
                          );
                          const resolvedConversationId =
                            occMeta.conversationId ??
                            (childConvId && conversationIds.has(childConvId)
                              ? childConvId
                              : null) ??
                            (matchedThread ? null : (unifiedItem.reportConversationId ?? null));
                          const canOpenConversation =
                            resolvedConversationId !== null || matchedThread !== undefined;
                          const occProjects = (occ.resolvedProjectIds ?? []).map(
                            (pid) => projectNameById.get(pid) ?? pid,
                          );

                          return (
                            <View
                              key={occ.id}
                              className="gap-2.5 rounded-[20px] border border-border bg-card p-4"
                            >
                              <View className="flex-row flex-wrap items-center justify-between gap-2">
                                <StatusPill
                                  {...occurrenceStatusTone(occ.status, t)}
                                  size="compact"
                                />
                                <Text className="text-2xs tabular-nums text-foreground-muted">
                                  {occ.completedAt
                                    ? `${formatShortTime(occ.scheduledAt, locale)} -> ${formatShortTime(occ.completedAt, locale)}`
                                    : formatShortTime(occ.scheduledAt, locale)}
                                </Text>
                              </View>

                              {occProjects.length > 0 ? (
                                <View className="flex-row flex-wrap items-center gap-1.5">
                                  {occProjects.slice(0, 4).map((name) => (
                                    <View
                                      key={name}
                                      className="rounded-md bg-grouped-card px-2 py-0.5"
                                    >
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
                                <Text textRole="caption" className="text-foreground-secondary">
                                  {occ.contextSummary}
                                </Text>
                              ) : null}

                              {occ.error ? (
                                <View className="rounded-xl border border-danger-border bg-danger px-3 py-2">
                                  <Text textRole="caption" className="text-danger-foreground">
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
                                        occurrenceId: occ.id,
                                        conversationId: resolvedConversationId,
                                        directThreadId: matchedThread?.id ?? null,
                                      })
                                    }
                                  />
                                </View>
                              ) : null}
                            </View>
                          );
                        })
                      )
                    ) : (
                      <View className="gap-3">
                        <View className="gap-2.5 rounded-[20px] border border-border bg-card p-4">
                          <View className="flex-row flex-wrap items-center justify-between gap-2">
                            <StatusPill
                              {...projectRunTone(unifiedItem.lastRunStatus, t)}
                              size="compact"
                            />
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
                          !matchedProjectThreads.some(
                            (thread) => thread.id === unifiedItem.threadId,
                          ) ? (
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

                        {matchedProjectThreads.length > 0 ? (
                          matchedProjectThreads.map((thread) => (
                            <View
                              key={`${thread.environmentId}:${thread.id}`}
                              className="gap-2.5 rounded-[20px] border border-border bg-card p-4"
                            >
                              <View className="flex-row items-center justify-between gap-2">
                                <Text
                                  textRole="body"
                                  className="min-w-0 flex-1 font-t3-medium text-foreground"
                                  numberOfLines={1}
                                >
                                  {thread.title || t("Scheduled session", "定时执行会话")}
                                </Text>
                                <Text className="text-2xs tabular-nums text-foreground-muted">
                                  {formatRelativeTime(thread.updatedAt, locale)}
                                </Text>
                              </View>

                              <View className="flex-row">
                                <ActionPillButton
                                  tone="secondary"
                                  icon="text.bubble"
                                  label={t("Open execution session", "进入执行会话")}
                                  onPress={() => openThreadById(thread.id)}
                                />
                              </View>
                            </View>
                          ))
                        ) : unifiedItem.threadId === null ? (
                          <EmptyState
                            title={t("No execution sessions yet", "暂无关联执行会话")}
                            detail={t(
                              "Sessions created when this task runs will appear here for one-tap access.",
                              "任务执行生成的会话将显示在这里，可一键进入查看详情。",
                            )}
                          />
                        ) : null}
                      </View>
                    )}
                  </View>
                </>
              )}
            </ScrollView>
          </ScreenContent>
        </ScreenScrollViewSurface>
      </ScreenScrollViewBottomInset>
    </View>
  );
}
