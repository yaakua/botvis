import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import * as Haptics from "expo-haptics";
import { useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { StatusPill } from "../../components/StatusPill";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import { formatRelativeTime, useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import {
  resolveProjectSessionStatusTone,
  summarizePendingBatchSelection,
  type PendingBatchTarget,
  type PendingSessionKind,
  type ThreadBotBadgeInfo,
} from "./projectSessions.logic";

export type PendingBatchAction =
  | "approve"
  | "decline"
  | "dismiss_input"
  | "mark_seen"
  | "settle"
  | "archive"
  | "delete";

export interface PendingBatchActionResult {
  readonly succeeded: number;
  readonly skipped: number;
  readonly failed: number;
}

type KindFilter = "all" | PendingSessionKind;

function kindFilterLabel(kind: KindFilter, t: (en: string, zh: string) => string): string {
  switch (kind) {
    case "all":
      return t("All", "全部");
    case "approval":
      return t("Approval", "待审批");
    case "input":
      return t("Input", "待输入");
    case "request":
      return t("Request", "待处理");
    case "failed":
      return t("Failed", "失败");
    case "limited":
      return t("Limited", "受限");
  }
}

function BatchActionButton(props: {
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly tone: "emerald" | "amber" | "indigo" | "neutral" | "danger";
  readonly loading: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const containerClass =
    props.tone === "emerald"
      ? "border border-emerald-500/35 bg-adaptive-emerald-500-a12-a16"
      : props.tone === "amber"
        ? "border border-amber-500/35 bg-adaptive-amber-500-a12-a16"
        : props.tone === "indigo"
          ? "border border-indigo-500/35 bg-adaptive-indigo-500-a12-a16"
          : props.tone === "danger"
            ? "border border-red-500/35 bg-red-500/15"
            : "border border-border-subtle bg-subtle";

  const textClass =
    props.tone === "emerald"
      ? "text-adaptive-emerald-700-300"
      : props.tone === "amber"
        ? "text-adaptive-amber-700-300"
        : props.tone === "indigo"
          ? "text-adaptive-indigo-600-300"
          : props.tone === "danger"
            ? "text-adaptive-red-700-300"
            : "text-foreground";

  const iconTintClass = props.tone === "danger" ? "accent-danger-foreground" : "accent-icon";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled, busy: props.loading }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        "flex-row items-center gap-1.5 rounded-xl px-3 py-2 active:opacity-75",
        containerClass,
        props.disabled && "opacity-50",
      )}
    >
      {props.loading ? (
        <AppActivityIndicator colorClassName={iconTintClass} />
      ) : (
        <SymbolView name={props.icon} size={13} tintColorClassName={iconTintClass} />
      )}
      <Text textRole="caption" className={cn("font-t3-semibold", textClass)}>
        {props.label}
      </Text>
    </Pressable>
  );
}

export function BatchPendingSessionsSheet(props: {
  readonly visible: boolean;
  readonly loading?: boolean;
  readonly targets: ReadonlyArray<PendingBatchTarget>;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly threadBotByKey: ReadonlyMap<string, ThreadBotBadgeInfo>;
  readonly onClose: () => void;
  readonly onOpenThread: (thread: EnvironmentThreadShell) => void;
  readonly onExecuteBatchAction: (
    action: PendingBatchAction,
    targets: ReadonlyArray<PendingBatchTarget>,
  ) => Promise<PendingBatchActionResult>;
}) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const {
    visible,
    loading = false,
    targets,
    projectByKey,
    threadBotByKey,
    onClose,
    onOpenThread,
  } = props;

  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [busyAction, setBusyAction] = useState<PendingBatchAction | null>(null);
  const [wasVisible, setWasVisible] = useState(false);
  const [wasLoading, setWasLoading] = useState(false);

  if (visible && !wasVisible) {
    setWasVisible(true);
    setKindFilter("all");
    setSelectedKeys(new Set(targets.map((target) => target.key)));
  } else if (!visible && wasVisible) {
    setWasVisible(false);
  }

  if (visible && wasLoading && !loading) {
    setWasLoading(false);
    setSelectedKeys(new Set(targets.map((target) => target.key)));
  } else if (loading !== wasLoading) {
    setWasLoading(loading);
  }

  const validKeySet = useMemo(() => new Set(targets.map((target) => target.key)), [targets]);
  const effectiveSelectedKeys = useMemo(() => {
    const next = new Set<string>();
    for (const key of selectedKeys) {
      if (validKeySet.has(key)) next.add(key);
    }
    return next;
  }, [selectedKeys, validKeySet]);

  const visibleTargets = useMemo(
    () => (kindFilter === "all" ? targets : targets.filter((target) => target.kind === kindFilter)),
    [kindFilter, targets],
  );

  const summary = useMemo(
    () => summarizePendingBatchSelection(targets, effectiveSelectedKeys),
    [effectiveSelectedKeys, targets],
  );

  const visibleSelectedCount = visibleTargets.reduce(
    (count, target) => count + (effectiveSelectedKeys.has(target.key) ? 1 : 0),
    0,
  );
  const allVisibleSelected =
    visibleTargets.length > 0 && visibleSelectedCount === visibleTargets.length;

  const filterTabs = useMemo(() => {
    const orderedKinds: ReadonlyArray<PendingSessionKind> = [
      "approval",
      "input",
      "request",
      "failed",
      "limited",
    ];
    const activeKinds = orderedKinds.filter((kind) => summary.kindCounts[kind] > 0);
    if (activeKinds.length <= 1) return [];
    return [
      { id: "all" as const, count: targets.length },
      ...activeKinds.map((kind) => ({ id: kind, count: summary.kindCounts[kind] })),
    ];
  }, [summary.kindCounts, targets.length]);

  const breakdownParts: string[] = [];
  if (summary.kindCounts.approval > 0) {
    breakdownParts.push(
      t(`${summary.kindCounts.approval} approval`, `${summary.kindCounts.approval} 待审批`),
    );
  }
  if (summary.kindCounts.input > 0) {
    breakdownParts.push(
      t(`${summary.kindCounts.input} input`, `${summary.kindCounts.input} 待输入`),
    );
  }
  if (summary.kindCounts.request > 0) {
    breakdownParts.push(
      t(`${summary.kindCounts.request} request`, `${summary.kindCounts.request} 待处理`),
    );
  }
  if (summary.kindCounts.failed > 0) {
    breakdownParts.push(
      t(`${summary.kindCounts.failed} failed`, `${summary.kindCounts.failed} 失败`),
    );
  }
  if (summary.kindCounts.limited > 0) {
    breakdownParts.push(
      t(`${summary.kindCounts.limited} limited`, `${summary.kindCounts.limited} 受限`),
    );
  }

  const handleClose = () => {
    if (busyAction !== null) return;
    onClose();
  };

  const handleToggleRow = (key: string) => {
    if (busyAction !== null) return;
    void Haptics.selectionAsync().catch(() => {});
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleToggleSelectAllVisible = () => {
    if (busyAction !== null || visibleTargets.length === 0) return;
    void Haptics.selectionAsync().catch(() => {});
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (allVisibleSelected) {
        for (const target of visibleTargets) next.delete(target.key);
      } else {
        for (const target of visibleTargets) next.add(target.key);
      }
      return next;
    });
  };

  const runAction = async (
    action: PendingBatchAction,
    actionTargets: ReadonlyArray<PendingBatchTarget>,
  ) => {
    if (busyAction !== null || actionTargets.length === 0) return;
    setBusyAction(action);
    const result = await props.onExecuteBatchAction(action, actionTargets).catch(() => null);
    setBusyAction(null);
    if (result === null) {
      Dialog.alert(
        t("Batch action failed", "批量处理失败"),
        t("Please try again.", "请稍后重试。"),
      );
      return;
    }
    if (result.succeeded > 0) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    }
    if (result.failed > 0 || result.skipped > 0) {
      Dialog.alert(
        t("Batch action completed", "批量处理结果"),
        t(
          `${result.succeeded} succeeded, ${result.skipped} skipped, ${result.failed} failed.`,
          `成功 ${result.succeeded} 条，跳过 ${result.skipped} 条，失败 ${result.failed} 条。`,
        ),
      );
    }
    if (result.failed === 0 && result.skipped === 0 && actionTargets.length >= targets.length) {
      onClose();
    }
  };

  const handleActionPress = (action: PendingBatchAction) => {
    const eligibleTargets = (() => {
      switch (action) {
        case "approve":
        case "decline":
          return summary.selectedTargets.filter((target) => target.canResolveApproval);
        case "dismiss_input":
          return summary.selectedTargets.filter((target) => target.canDismissInput);
        case "mark_seen":
          return summary.selectedTargets.filter((target) => target.canMarkSeen);
        case "settle":
          return summary.selectedTargets.filter((target) => target.canSettle);
        case "archive":
          return summary.selectedTargets.filter((target) => target.canArchive);
        case "delete":
          return summary.selectedTargets;
      }
    })();

    if (eligibleTargets.length === 0) return;

    if (action === "delete") {
      Dialog.confirm({
        title: t("Delete selected sessions?", "确认批量删除会话？"),
        message: t(
          `${eligibleTargets.length} pending sessions will be permanently deleted.`,
          `将永久删除选中的 ${eligibleTargets.length} 条待处理会话及其历史记录。`,
        ),
        confirmText: t("Delete", "删除"),
        destructive: true,
        onConfirm: () => {
          void runAction("delete", eligibleTargets);
        },
      });
      return;
    }

    if (action === "approve") {
      Dialog.confirm({
        title: t("Approve selected requests?", "确认批量批准？"),
        message: t(
          `Approve pending requests in ${eligibleTargets.length} sessions?`,
          `将批准选中的 ${eligibleTargets.length} 条会话中正在等待确认的请求。`,
        ),
        confirmText: t("Approve all", "全部批准"),
        onConfirm: () => {
          void runAction("approve", eligibleTargets);
        },
      });
      return;
    }

    void runAction(action, eligibleTargets);
  };

  const hasSelection = summary.selectedTargets.length > 0;
  const isBusy = busyAction !== null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={handleClose}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 justify-end bg-backdrop">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Close batch actions", "关闭批量处理")}
            className="flex-1"
            onPress={handleClose}
          />
          <View className="max-h-[84%] overflow-hidden rounded-t-[26px] border-t border-border bg-screen">
            <SafeAreaView edges={["bottom", "left", "right"]}>
              {/* Header */}
              <View className="border-b border-border-subtle px-4 pt-3.5 pb-3">
                <View className="flex-row items-center justify-between gap-2">
                  <View className="flex-row items-center gap-2">
                    <SymbolView
                      name="slider.horizontal.3"
                      size={17}
                      tintColorClassName="accent-icon"
                    />
                    <Text textRole="headline" className="font-t3-bold text-foreground">
                      {t("Batch Handle Pending", "批量处理待处理会话")}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("Close", "关闭")}
                    disabled={isBusy}
                    hitSlop={8}
                    onPress={handleClose}
                    className={cn(
                      "size-8 items-center justify-center rounded-full bg-subtle active:opacity-70",
                      isBusy && "opacity-50",
                    )}
                  >
                    <SymbolView name="xmark" size={13} tintColorClassName="accent-icon-muted" />
                  </Pressable>
                </View>

                <Text textRole="caption" className="mt-1 text-foreground-muted">
                  {targets.length === 0
                    ? t("All pending sessions have been handled.", "当前范围已无待处理会话。")
                    : breakdownParts.length > 0
                      ? t(
                          `${targets.length} pending · ${breakdownParts.join(" · ")}`,
                          `共 ${targets.length} 条待处理 · ${breakdownParts.join(" · ")}`,
                        )
                      : t(
                          `${targets.length} pending sessions`,
                          `共 ${targets.length} 条待处理会话`,
                        )}
                </Text>

                {filterTabs.length > 0 ? (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    className="mt-2.5"
                    contentContainerClassName="flex-row items-center gap-1.5"
                  >
                    {filterTabs.map((tab) => {
                      const selected = kindFilter === tab.id;
                      return (
                        <Pressable
                          key={tab.id}
                          accessibilityRole="tab"
                          accessibilityState={{ selected }}
                          disabled={isBusy}
                          onPress={() => {
                            void Haptics.selectionAsync().catch(() => {});
                            setKindFilter(tab.id);
                          }}
                          className={cn(
                            "flex-row items-center gap-1 rounded-full px-3 py-1.5 active:opacity-75",
                            selected ? "bg-foreground" : "bg-subtle",
                          )}
                        >
                          <Text
                            textRole="caption"
                            className={cn(
                              "font-t3-medium",
                              selected ? "text-screen" : "text-foreground-muted",
                            )}
                          >
                            {kindFilterLabel(tab.id, t)}
                          </Text>
                          <Text
                            textRole="micro"
                            className={cn(selected ? "text-screen/80" : "text-foreground-tertiary")}
                          >
                            {tab.count}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                ) : null}

                {visibleTargets.length > 0 ? (
                  <View className="mt-2.5 flex-row items-center justify-between">
                    <Pressable
                      accessibilityRole="button"
                      disabled={isBusy}
                      hitSlop={6}
                      onPress={handleToggleSelectAllVisible}
                      className="flex-row items-center gap-1.5 py-0.5 active:opacity-70"
                    >
                      <SymbolView
                        name={allVisibleSelected ? "checkmark.circle.fill" : "circle"}
                        size={16}
                        tintColorClassName={
                          allVisibleSelected ? "accent-primary" : "accent-icon-muted"
                        }
                      />
                      <Text textRole="caption" className="font-t3-medium text-foreground">
                        {allVisibleSelected
                          ? t("Deselect all", "取消全选")
                          : t("Select all", "全选")}
                      </Text>
                    </Pressable>
                    <Text textRole="micro" className="text-foreground-muted">
                      {t(
                        `${summary.selectedTargets.length} of ${targets.length} selected`,
                        `已选 ${summary.selectedTargets.length} / ${targets.length} 条`,
                      )}
                    </Text>
                  </View>
                ) : null}
              </View>

              {/* Pending Sessions List */}
              <ScrollView
                showsVerticalScrollIndicator={false}
                style={{ maxHeight: 380 }}
                contentContainerClassName="gap-2 px-4 py-3"
              >
                {loading && visibleTargets.length === 0 ? (
                  <View className="items-center gap-2 py-10">
                    <AppActivityIndicator colorClassName="accent-icon-muted" />
                    <Text textRole="caption" className="text-foreground-muted">
                      {t("Loading pending sessions…", "正在加载待处理会话…")}
                    </Text>
                  </View>
                ) : visibleTargets.length === 0 ? (
                  <View className="items-center py-10">
                    <Text textRole="footnote" className="text-foreground-muted">
                      {t("No pending sessions to handle.", "暂无需要处理的会话。")}
                    </Text>
                  </View>
                ) : (
                  visibleTargets.map((target) => {
                    const checked = effectiveSelectedKeys.has(target.key);
                    const tone = resolveProjectSessionStatusTone(target.thread, t);
                    const project =
                      projectByKey.get(
                        scopedProjectKey(target.thread.environmentId, target.thread.projectId),
                      ) ?? null;
                    const bot =
                      threadBotByKey.get(
                        scopedThreadKey(target.thread.environmentId, target.thread.id),
                      ) ?? null;
                    const ownerLabel = bot?.name ?? project?.title ?? "";
                    const timeLabel = formatRelativeTime(
                      target.thread.latestRun?.completedAt ?? target.thread.updatedAt,
                      locale,
                    );
                    return (
                      <View
                        key={target.key}
                        className={cn(
                          "flex-row items-center gap-2.5 rounded-2xl border px-3 py-2.5",
                          checked
                            ? "border-amber-500/40 bg-adaptive-amber-500-a12-a16"
                            : "border-border-subtle bg-card",
                        )}
                      >
                        <Pressable
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked, disabled: isBusy }}
                          disabled={isBusy}
                          onPress={() => handleToggleRow(target.key)}
                          className="min-w-0 flex-1 flex-row items-center gap-2.5 active:opacity-75"
                        >
                          <SymbolView
                            name={checked ? "checkmark.circle.fill" : "circle"}
                            size={18}
                            tintColorClassName={checked ? "accent-primary" : "accent-icon-muted"}
                          />
                          {bot ? (
                            <BotvisMobileBotAvatar
                              avatar={bot.avatar}
                              botId={bot.id}
                              size={26}
                              state="attention"
                            />
                          ) : project ? (
                            <View className="size-7 items-center justify-center rounded-lg border border-border-subtle bg-subtle">
                              <ProjectFavicon
                                environmentId={project.environmentId}
                                projectTitle={project.title}
                                workspaceRoot={project.workspaceRoot}
                                faviconPath={project.faviconPath}
                                projectIcon={project.projectIcon}
                                size={16}
                              />
                            </View>
                          ) : null}
                          <View className="min-w-0 flex-1 gap-0.5">
                            <View className="flex-row items-center justify-between gap-2">
                              <Text
                                textRole="footnote"
                                numberOfLines={1}
                                className="min-w-0 flex-1 font-t3-semibold text-foreground"
                              >
                                {target.thread.title}
                              </Text>
                              <StatusPill
                                size="compact"
                                label={tone.label}
                                dotClassName={tone.dotClassName}
                                pillClassName={tone.pillClassName}
                                textClassName={tone.textClassName}
                              />
                            </View>
                            <View className="flex-row items-center gap-1.5">
                              {ownerLabel ? (
                                <Text
                                  textRole="micro"
                                  numberOfLines={1}
                                  className="shrink text-foreground-muted"
                                >
                                  {ownerLabel}
                                </Text>
                              ) : null}
                              {ownerLabel && timeLabel ? (
                                <Text textRole="micro" className="text-foreground-tertiary">
                                  ·
                                </Text>
                              ) : null}
                              {timeLabel ? (
                                <Text
                                  textRole="micro"
                                  className="shrink-0 text-foreground-tertiary"
                                >
                                  {timeLabel}
                                </Text>
                              ) : null}
                            </View>
                          </View>
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("Open session", "打开会话")}
                          disabled={isBusy}
                          hitSlop={6}
                          onPress={() => {
                            void Haptics.selectionAsync().catch(() => {});
                            onClose();
                            onOpenThread(target.thread);
                          }}
                          className="size-7 shrink-0 items-center justify-center rounded-lg bg-subtle/80 active:opacity-70"
                        >
                          <SymbolView
                            name="arrow.up.right"
                            size={12}
                            tintColorClassName="accent-icon-muted"
                          />
                        </Pressable>
                      </View>
                    );
                  })
                )}
              </ScrollView>

              {/* Batch Action Footer */}
              <View className="gap-2 border-t border-border-subtle px-4 py-3">
                {!hasSelection ? (
                  <Text textRole="caption" className="text-foreground-muted">
                    {t(
                      "Select one or more sessions to run a batch action.",
                      "请勾选至少一条会话进行批量处理。",
                    )}
                  </Text>
                ) : (
                  <View className="flex-row flex-wrap items-center gap-2">
                    {summary.approvalCount > 0 ? (
                      <>
                        <BatchActionButton
                          label={t(
                            `Approve (${summary.approvalCount})`,
                            `批准 (${summary.approvalCount})`,
                          )}
                          icon="checkmark.circle"
                          tone="emerald"
                          loading={busyAction === "approve"}
                          disabled={isBusy}
                          onPress={() => handleActionPress("approve")}
                        />
                        <BatchActionButton
                          label={t(
                            `Decline (${summary.approvalCount})`,
                            `拒绝 (${summary.approvalCount})`,
                          )}
                          icon="xmark"
                          tone="amber"
                          loading={busyAction === "decline"}
                          disabled={isBusy}
                          onPress={() => handleActionPress("decline")}
                        />
                      </>
                    ) : null}

                    {summary.dismissInputCount > 0 ? (
                      <BatchActionButton
                        label={t(
                          `Dismiss input (${summary.dismissInputCount})`,
                          `跳过待输入 (${summary.dismissInputCount})`,
                        )}
                        icon="xmark"
                        tone="indigo"
                        loading={busyAction === "dismiss_input"}
                        disabled={isBusy}
                        onPress={() => handleActionPress("dismiss_input")}
                      />
                    ) : null}

                    {summary.markSeenCount > 0 ? (
                      <BatchActionButton
                        label={t(
                          `Mark seen (${summary.markSeenCount})`,
                          `已阅忽略 (${summary.markSeenCount})`,
                        )}
                        icon="checkmark.circle"
                        tone="emerald"
                        loading={busyAction === "mark_seen"}
                        disabled={isBusy}
                        onPress={() => handleActionPress("mark_seen")}
                      />
                    ) : null}

                    {summary.settleCount > 0 ? (
                      <BatchActionButton
                        label={t(
                          `Settle (${summary.settleCount})`,
                          `收尾 (${summary.settleCount})`,
                        )}
                        icon="checkmark"
                        tone="neutral"
                        loading={busyAction === "settle"}
                        disabled={isBusy}
                        onPress={() => handleActionPress("settle")}
                      />
                    ) : null}

                    {summary.archiveCount > 0 ? (
                      <BatchActionButton
                        label={t(
                          `Archive (${summary.archiveCount})`,
                          `归档 (${summary.archiveCount})`,
                        )}
                        icon="archivebox"
                        tone="neutral"
                        loading={busyAction === "archive"}
                        disabled={isBusy}
                        onPress={() => handleActionPress("archive")}
                      />
                    ) : null}

                    {summary.deleteCount > 0 ? (
                      <BatchActionButton
                        label={t(
                          `Delete (${summary.deleteCount})`,
                          `删除 (${summary.deleteCount})`,
                        )}
                        icon="trash"
                        tone="danger"
                        loading={busyAction === "delete"}
                        disabled={isBusy}
                        onPress={() => handleActionPress("delete")}
                      />
                    ) : null}
                  </View>
                )}
              </View>
            </SafeAreaView>
          </View>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
