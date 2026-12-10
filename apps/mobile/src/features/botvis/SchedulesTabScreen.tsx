import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceState } from "../../state/workspace";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import type { WorkspaceListHeaderProps } from "../layout/workspace/WorkspaceListHeader.types";
import {
  useWorkspaceTabScrollToTop,
  useWorkspaceTabs,
} from "../layout/workspace/WorkspaceTabsContext";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { openSettings } from "../settings/settings-navigation";
import { ActionPillButton } from "./ActionPillButton";
import {
  formatRelativeTime,
  formatShortTime,
  useBotvisMobileLocale,
  useBotvisMobileText,
} from "./i18n";
import {
  filterUnifiedSchedules,
  formatScheduleRuleLabel,
  getUnifiedScheduleLastError,
  getUnifiedScheduleTitle,
  resolveUnifiedScheduleStatus,
  sortUnifiedSchedules,
  summarizeUnifiedSchedules,
  toUnifiedBotScheduleItem,
  toUnifiedProjectScheduleItem,
  type UnifiedMobileScheduleItem,
  type UnifiedScheduleFilter,
  type UnifiedScheduleStatus,
} from "./schedules.logic";
import { botvisMobileApi } from "./api";
import {
  bumpBotvisMobileRefresh,
  useBotvisWorkspaceSnapshot,
  usePrimaryBotvisEnvironment,
} from "./state";
import { enableBotvisDemoMode } from "./demoWorkspace";
import type { ScheduleOccurrence } from "./types";

export type ScheduleDetailRouteParams = {
  readonly environmentId: string;
  readonly kind: "bot" | "project";
  readonly scheduleId: string;
};

type SchedulesStackRoutes = {
  ScheduleDetail: ScheduleDetailRouteParams;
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

export function SchedulesTabScreen(
  props: {
    readonly sidebar?: WorkspaceListHeaderProps["sidebar"];
  } = {},
) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const navigation = useNavigation<NativeStackNavigationProp<SchedulesStackRoutes>>();
  const workspace = useWorkspaceTabs();
  const selectTab = useSelectWorkspaceTab();
  const insets = useSafeAreaInsets();
  const contentTopInset = useContentTopInset();
  const listRef = useRef<LegendListRef>(null);
  useWorkspaceTabScrollToTop("schedules", () => {
    void listRef.current?.scrollToOffset({
      offset: -contentTopInset,
      animated: true,
    });
  });
  const columnSafeBottom = useNativeColumnLayoutMetrics()?.safeArea.bottom;
  const bottomSafeArea =
    Platform.OS === "ios" ? (columnSafeBottom ?? insets.bottom) : insets.bottom;

  const { state: _catalogState } = useWorkspaceState();
  const primaryEnv = usePrimaryBotvisEnvironment();
  const snapshot = useBotvisWorkspaceSnapshot(primaryEnv.environmentId);
  const workspaceProjects = useProjects();
  const hostTasksQuery = useEnvironmentQuery(
    primaryEnv.environmentId
      ? serverEnvironment.scheduledTasksLive({ environmentId: primaryEnv.environmentId, input: {} })
      : null,
  );
  const runHostTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "botvis mobile schedule run now",
    reportFailure: false,
  });

  const [filterMode, setFilterMode] = useState<UnifiedScheduleFilter>("all");
  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const [triggeringKey, setTriggeringKey] = useState<string | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);

  const searchQuery =
    Platform.OS === "android"
      ? localSearchQuery
      : (workspace?.state.tabs.schedules.query ?? localSearchQuery);
  const setSearchQuery = (query: string) => {
    if (Platform.OS !== "android" && workspace) {
      workspace.dispatch({ type: "query", query, tab: "schedules" });
    } else {
      setLocalSearchQuery(query);
    }
  };
  const [latestOccurrencesById, setLatestOccurrencesById] = useState<
    Readonly<Record<string, ScheduleOccurrence>>
  >({});

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrate each Bot schedule's latest occurrence status/error because GET /schedules omits lastStatus
  useEffect(() => {
    const envId = primaryEnv.environmentId;
    if (!envId || snapshot.schedules.length === 0) return;
    let cancelled = false;
    void Promise.all(
      snapshot.schedules.map((schedule) =>
        botvisMobileApi.listScheduleOccurrences(envId, schedule.id, 1).then(
          (rows) => [schedule.id, rows[0] ?? null] as const,
          () => [schedule.id, null] as const,
        ),
      ),
    ).then((entries) => {
      if (cancelled) return;
      setLatestOccurrencesById((prev) => {
        const next: Record<string, ScheduleOccurrence> = { ...prev };
        let changed = false;
        for (const [scheduleId, occurrence] of entries) {
          if (!occurrence) continue;
          const existing = next[scheduleId];
          if (
            !existing ||
            existing.id !== occurrence.id ||
            existing.status !== occurrence.status ||
            existing.error !== occurrence.error
          ) {
            next[scheduleId] = occurrence;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [primaryEnv.environmentId, snapshot.schedules]);

  const botNameById = new Map<string, string>();
  for (const bot of snapshot.bots) {
    botNameById.set(bot.id, bot.name);
  }

  const projectTitleById = new Map<string, string>();
  for (const proj of snapshot.projects) {
    projectTitleById.set(proj.id, proj.name);
  }
  for (const proj of workspaceProjects) {
    if (primaryEnv.environmentId === null || proj.environmentId === primaryEnv.environmentId) {
      projectTitleById.set(proj.id, proj.title);
    }
  }

  const unifiedItems: UnifiedMobileScheduleItem[] = [];
  if (primaryEnv.environmentId !== null) {
    for (const schedule of snapshot.schedules) {
      unifiedItems.push(
        toUnifiedBotScheduleItem({
          environmentId: primaryEnv.environmentId,
          schedule,
          botName: botNameById.get(schedule.botId) ?? schedule.botId,
          latestOccurrence: latestOccurrencesById[schedule.id] ?? null,
        }),
      );
    }
    for (const task of hostTasksQuery.data?.tasks ?? []) {
      unifiedItems.push(
        toUnifiedProjectScheduleItem({
          environmentId: primaryEnv.environmentId,
          task,
          projectName: projectTitleById.get(task.projectId) ?? task.projectId,
          timezone: hostTasksQuery.data?.timeZone ?? null,
        }),
      );
    }
  }

  const sortedItems = sortUnifiedSchedules(unifiedItems);
  const summary = summarizeUnifiedSchedules(sortedItems);
  const filteredItems = filterUnifiedSchedules(sortedItems, filterMode, searchQuery);

  const handleRefresh = async () => {
    setManualRefreshing(true);
    hostTasksQuery.refresh();
    await snapshot.refresh().catch(() => undefined);
    setManualRefreshing(false);
  };

  const handleTriggerNow = async (item: UnifiedMobileScheduleItem) => {
    if (triggeringKey !== null) return;
    if (item.kind === "project" && item.schedule.type === "webhook") {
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
    setTriggeringKey(item.key);
    if (item.kind === "bot") {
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
        const res = await botvisMobileApi.triggerSchedule(item.environmentId, item.id);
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
        setTriggeringKey(null);
        return;
      }
      const { res } = outcome;
      const triggeredOccurrence = res.occurrence;
      if (triggeredOccurrence) {
        setLatestOccurrencesById((prev) => ({
          ...prev,
          [item.id]: triggeredOccurrence,
        }));
      }
      if (!res.ok) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
        Dialog.alert(
          t("Trigger skipped", "本次未执行"),
          triggeredOccurrence?.error ??
            t("This schedule was skipped by its concurrency policy.", "本次触发因并发策略被跳过。"),
        );
      } else {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      }
      bumpBotvisMobileRefresh();
      await snapshot.refresh();
      setTriggeringKey(null);
      return;
    }

    if (!readEnvironmentScope(item.environmentId, AuthOrchestrationOperateScope)) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      Dialog.alert(
        t("Permission required", "需要操作权限"),
        t(
          "This connection cannot trigger scheduled tasks in this environment.",
          "当前连接无权在此环境手动触发定时任务。",
        ),
      );
      setTriggeringKey(null);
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
        environmentId: item.environmentId,
        input: { id: item.id },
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
      setTriggeringKey(null);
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
      setTriggeringKey(null);
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    hostTasksQuery.refresh();
    bumpBotvisMobileRefresh();
    setTriggeringKey(null);
  };

  const openScheduleDetail = (item: UnifiedMobileScheduleItem) => {
    void Haptics.selectionAsync().catch(() => {});
    navigation.navigate("ScheduleDetail", {
      environmentId: String(item.environmentId),
      kind: item.kind,
      scheduleId: item.id,
    });
  };

  const isInitialLoading =
    (snapshot.isLoading || hostTasksQuery.isPending) && sortedItems.length === 0;
  const combinedError = snapshot.error ?? hostTasksQuery.error;

  return (
    <View className="flex-1 bg-screen">
      <WorkspaceListHeader
        accessibilityLabel={t("Botvis, Schedules", "Botvis, 定时任务")}
        tab="schedules"
        onOpenEnvironments={() => openSettings(navigation, "SettingsEnvironments")}
        onOpenSettings={workspace ? () => selectTab("settings") : undefined}
        sidebar={props.sidebar}
        search={{
          value: searchQuery,
          onChangeText: setSearchQuery,
          placeholder: t("Search schedules", "搜索定时任务"),
          accessibilityLabel: t("Search schedules", "搜索定时任务"),
        }}
        filter={{
          customized: filterMode !== "all",
          items: [
            {
              id: "all",
              title: t("All", "全部"),
              selected: filterMode === "all",
              onPress: () => setFilterMode("all"),
            },
            {
              id: "enabled",
              title: t("Enabled", "已启用"),
              selected: filterMode === "enabled",
              onPress: () => setFilterMode("enabled"),
            },
            {
              id: "failed",
              title: t("Failed", "最近失败"),
              selected: filterMode === "failed",
              onPress: () => setFilterMode("failed"),
            },
            {
              id: "paused",
              title: t("Paused", "已暂停"),
              selected: filterMode === "paused",
              onPress: () => setFilterMode("paused"),
            },
          ],
        }}
      />

      <LegendList
        ref={listRef}
        data={filteredItems}
        extraData={{ locale, filterMode, triggeringKey }}
        keyExtractor={(item) => item.key}
        estimatedItemSize={164}
        recycleItems
        alwaysBounceVertical
        renderScrollComponent={NativeScrollView}
        contentInsetAdjustmentBehavior="never"
        contentInset={Platform.OS === "ios" ? { top: contentTopInset } : undefined}
        refreshControl={
          <RefreshControl
            refreshing={manualRefreshing}
            onRefresh={() => void handleRefresh()}
            progressViewOffset={Platform.OS === "ios" ? 60 : undefined}
          />
        }
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: Math.max(bottomSafeArea, workspace?.bottomClearance ?? 0) + 20,
        }}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View className="gap-2.5 pb-3">
            <View className="flex-row flex-wrap items-center gap-2">
              <Chip
                label={t(`All (${summary.total})`, `全部 (${summary.total})`)}
                selected={filterMode === "all"}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setFilterMode("all");
                }}
              />
              <Chip
                label={t(`Enabled (${summary.enabled})`, `已启用 (${summary.enabled})`)}
                selected={filterMode === "enabled"}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setFilterMode("enabled");
                }}
              />
              <Chip
                label={t(`Failed (${summary.failed})`, `最近失败 (${summary.failed})`)}
                selected={filterMode === "failed"}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setFilterMode("failed");
                }}
              />
              <Chip
                label={t(`Paused (${summary.paused})`, `已暂停 (${summary.paused})`)}
                selected={filterMode === "paused"}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setFilterMode("paused");
                }}
              />
            </View>

            <View className="flex-row flex-wrap items-center justify-between gap-2 px-0.5">
              <Text textRole="caption" className="text-foreground-muted">
                {t(
                  `${summary.total} schedules · ${summary.enabled} enabled · ${summary.running} running · ${summary.failed} failed`,
                  `共 ${summary.total} 个 · 已启用 ${summary.enabled} · 运行中 ${summary.running} · 失败 ${summary.failed}`,
                )}
              </Text>
            </View>

            {combinedError ? (
              <Text textRole="caption" className="text-danger-foreground">
                {combinedError}
              </Text>
            ) : null}
          </View>
        }
        renderItem={({ item }) => {
          const title = getUnifiedScheduleTitle(item);
          const ruleLabel = formatScheduleRuleLabel(item, locale);
          const status = resolveUnifiedScheduleStatus(item);
          const statusTone = scheduleStatusTone(status, t);
          const errorPreview = getUnifiedScheduleLastError(item);
          const isWebhook = item.kind === "project" && item.schedule.type === "webhook";
          const isTriggering = triggeringKey === item.key;
          const sourceLabel =
            item.kind === "bot"
              ? t(`Bot · ${item.botName}`, `Bot · ${item.botName}`)
              : t(`Project · ${item.projectName}`, `项目 · ${item.projectName}`);

          return (
            <View className="mb-3 overflow-hidden rounded-[22px] border border-border bg-card">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={title}
                onPress={() => openScheduleDetail(item)}
                className="gap-2.5 p-4 pb-3 active:opacity-75"
              >
                <View className="flex-row items-start justify-between gap-2">
                  <View className="min-w-0 flex-1 gap-1.5">
                    <View className="flex-row flex-wrap items-center gap-1.5">
                      <View className="flex-row items-center gap-1 rounded-full bg-grouped-card px-2.5 py-0.5">
                        <SymbolView
                          name={item.kind === "bot" ? "robot" : "folder"}
                          size={12}
                          tintColorClassName="accent-icon-muted"
                        />
                        <Text
                          className="max-w-44 text-2xs font-t3-medium text-foreground-muted"
                          numberOfLines={1}
                        >
                          {sourceLabel}
                        </Text>
                      </View>
                      <StatusPill {...statusTone} size="compact" />
                    </View>

                    <Text
                      textRole="headline"
                      className="font-t3-bold text-foreground"
                      numberOfLines={1}
                    >
                      {title}
                    </Text>
                  </View>

                  <SymbolView
                    name="chevron.right"
                    size={15}
                    tintColorClassName="accent-chevron"
                    type="monochrome"
                  />
                </View>

                <View className="flex-row items-center gap-1.5">
                  <SymbolView
                    name="calendar.badge.clock"
                    size={14}
                    tintColorClassName="accent-icon-muted"
                  />
                  <Text
                    textRole="footnote"
                    className="min-w-0 flex-1 font-mono text-foreground-secondary"
                    numberOfLines={1}
                  >
                    {ruleLabel}
                  </Text>
                </View>

                <View className="flex-row flex-wrap items-center gap-x-4 gap-y-1">
                  <Text className="text-2xs tabular-nums text-foreground-muted">
                    {t(
                      `Last: ${item.lastRunAt ? formatRelativeTime(item.lastRunAt, locale) : "Never"}`,
                      `上次执行: ${item.lastRunAt ? formatRelativeTime(item.lastRunAt, locale) : "尚未执行"}`,
                    )}
                  </Text>
                  <Text className="text-2xs tabular-nums text-foreground-muted">
                    {item.enabled
                      ? t(
                          `Next: ${item.nextRunAt ? formatShortTime(item.nextRunAt, locale) : "-"}`,
                          `下次执行: ${item.nextRunAt ? formatShortTime(item.nextRunAt, locale) : "-"}`,
                        )
                      : t("Next: Paused", "下次执行: 已暂停")}
                  </Text>
                </View>

                {errorPreview ? (
                  <View className="flex-row items-center gap-1.5 rounded-xl border border-danger-border bg-danger px-2.5 py-1.5">
                    <SymbolView
                      name="exclamationmark.triangle"
                      size={13}
                      tintColorClassName="accent-danger-foreground"
                    />
                    <Text
                      className="min-w-0 flex-1 text-2xs text-danger-foreground"
                      numberOfLines={1}
                    >
                      {errorPreview}
                    </Text>
                  </View>
                ) : null}
              </Pressable>

              <View className="flex-row items-center justify-between gap-2 border-t border-border-subtle pt-3 px-4 pb-3">
                <ActionPillButton
                  tone="secondary"
                  icon="clock"
                  label={t("History", "执行记录")}
                  accessibilityLabel={t(`Open details for ${title}`, `查看 ${title} 执行记录`)}
                  onPress={() => openScheduleDetail(item)}
                />

                <ActionPillButton
                  tone="primary"
                  icon="play"
                  label={isTriggering ? t("Running…", "触发中…") : t("Run Now", "立即触发")}
                  loading={isTriggering}
                  disabled={triggeringKey !== null || isWebhook}
                  onPress={() => void handleTriggerNow(item)}
                />
              </View>
            </View>
          );
        }}
        ListEmptyComponent={
          <View className="pt-8">
            <EmptyState
              variant="plain"
              title={
                !primaryEnv.hasConnections
                  ? t("No environments connected", "尚未连接运行环境")
                  : isInitialLoading
                    ? t("Loading schedules…", "正在加载定时任务…")
                    : filterMode !== "all" || searchQuery.trim().length > 0
                      ? t("No matching schedules", "没有匹配的定时任务")
                      : t("No scheduled tasks yet", "暂无定时任务")
              }
              detail={
                !primaryEnv.hasConnections
                  ? t(
                      "Connect a desktop or server environment to inspect Bot and Project schedules, or explore the offline Demo Workspace.",
                      "请先连接桌面或服务端环境，或先体验内置离线演示空间。",
                    )
                  : isInitialLoading
                    ? t("Fetching Bot and Project schedules.", "正在获取 Bot 与项目定时任务。")
                    : filterMode !== "all" || searchQuery.trim().length > 0
                      ? t(
                          "Try another filter or search keyword.",
                          "可尝试切换筛选条件或搜索关键词。",
                        )
                      : t(
                          "Bot schedules and project scheduled tasks will appear here.",
                          "创建的 Bot 定时任务与项目定时任务会显示在这里。",
                        )
              }
              action={
                !primaryEnv.hasConnections ? (
                  <View className="flex-row flex-wrap items-center justify-center gap-2.5">
                    <Button
                      tone="primary"
                      label={t("Manage environments", "管理环境")}
                      onPress={() => openSettings(navigation, "SettingsEnvironments")}
                    />
                    <Button
                      tone="secondary"
                      label={t("Explore Demo Workspace", "体验演示空间")}
                      onPress={() => enableBotvisDemoMode()}
                    />
                  </View>
                ) : undefined
              }
              actionLabel={
                primaryEnv.hasConnections && filterMode !== "all"
                  ? t("Show all", "查看全部")
                  : undefined
              }
              onAction={
                primaryEnv.hasConnections && filterMode !== "all"
                  ? () => setFilterMode("all")
                  : undefined
              }
            />
          </View>
        }
      />
    </View>
  );
}
