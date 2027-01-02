import {
  extractUtcDayFromIso,
  formatMetricPercent,
  formatMetricRatio,
  getAvailableIssueTransitions,
  getControlledIssueTitle,
  prepareDeveloperDailyTrend,
  type AppIssueStatusLike,
} from "@t3tools/client-runtime/developer-center";
import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { botvisMobileApi } from "./api";
import type {
  MobileAppAnalyticsRange,
  MobileDeveloperAppAnalyticsResponse,
  MobileDeveloperErrorReportSample,
  MobileDeveloperIssueDetailResponse,
  MobileDeveloperIssueSummary,
  MobileDeveloperOverviewResponse,
} from "./developerCenter.types";
import { useBotvisMobileLocale, useBotvisMobileText } from "./i18n";

export interface DeveloperCenterSheetProps {
  readonly visible: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly onClose: () => void;
}

const RANGES: ReadonlyArray<MobileAppAnalyticsRange> = ["7d", "30d", "90d"];
const STATUS_FILTERS: ReadonlyArray<AppIssueStatusLike | "all"> = [
  "all",
  "open",
  "investigating",
  "resolved",
  "ignored",
];

export function DeveloperCenterSheet(props: DeveloperCenterSheetProps) {
  const { visible, environmentId, onClose } = props;
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const shortLocale: "zh" | "en" = locale === "zh" ? "zh" : "en";
  const emptyMetric = t("No data", "暂无数据");

  const [range, setRange] = useState<MobileAppAnalyticsRange>("30d");
  const [tab, setTab] = useState<"overview" | "versions" | "issues">("overview");
  const [overview, setOverview] = useState<MobileDeveloperOverviewResponse | null>(null);
  const [selectedListingId, setSelectedListingId] = useState<string | null>(null);
  const [analytics, setAnalytics] = useState<MobileDeveloperAppAnalyticsResponse | null>(null);
  const [statusFilter, setStatusFilter] = useState<AppIssueStatusLike | "all">("all");
  const [issues, setIssues] = useState<ReadonlyArray<MobileDeveloperIssueSummary>>([]);
  const [selectedIssue, setSelectedIssue] = useState<MobileDeveloperIssueDetailResponse | null>(
    null,
  );
  const [loadedSample, setLoadedSample] = useState<MobileDeveloperErrorReportSample | null>(null);
  const [selectedResolvedVersionId, setSelectedResolvedVersionId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadOverview = useCallback(() => {
    if (!environmentId) return;
    setLoading(true);
    setError(null);
    void botvisMobileApi
      .getDeveloperOverview(environmentId, range)
      .then((ov) => {
        setOverview(ov);
        const nextId =
          selectedListingId && ov.apps.some((a) => a.listingId === selectedListingId)
            ? selectedListingId
            : (ov.apps[0]?.listingId ?? null);
        setSelectedListingId(nextId);
        if (!nextId) {
          setAnalytics(null);
          setIssues([]);
          setLoading(false);
          return;
        }
        return Promise.all([
          botvisMobileApi.getDeveloperAppAnalytics(environmentId, nextId, range),
          botvisMobileApi.listDeveloperAppIssues(environmentId, nextId, {
            range,
            status: statusFilter === "all" ? undefined : statusFilter,
          }),
        ]).then(([an, isList]) => {
          setAnalytics(an);
          setIssues(isList.items);
          setLoading(false);
        });
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
  }, [environmentId, range, selectedListingId, statusFilter]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads Developer Center overview when sheet opens or filters change
  useEffect(() => {
    if (!visible || !environmentId) return;
    const timer = setTimeout(() => {
      loadOverview();
    }, 0);
    return () => clearTimeout(timer);
  }, [environmentId, loadOverview, visible]);

  const openIssueDetail = (groupId: string) => {
    if (!environmentId || !selectedListingId) return;
    setBusy(true);
    setError(null);
    setLoadedSample(null);
    void botvisMobileApi
      .getDeveloperIssueDetail(environmentId, selectedListingId, groupId)
      .then((detail) => {
        setSelectedIssue(detail);
        setSelectedResolvedVersionId(detail.approvedVersions[0]?.id ?? null);
        setBusy(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
        setBusy(false);
      });
  };

  const loadSample = (reportId: string) => {
    if (!environmentId || !selectedListingId || !selectedIssue) return;
    setBusy(true);
    setError(null);
    void botvisMobileApi
      .getDeveloperIssueReportSample(
        environmentId,
        selectedListingId,
        selectedIssue.issue.groupId,
        reportId,
      )
      .then((sample) => {
        setLoadedSample(sample);
        setBusy(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
        setBusy(false);
      });
  };

  const transitionIssue = (nextStatus: AppIssueStatusLike) => {
    if (!environmentId || !selectedListingId || !selectedIssue) return;
    setBusy(true);
    setError(null);
    void botvisMobileApi
      .patchDeveloperIssue(environmentId, selectedListingId, selectedIssue.issue.groupId, {
        status: nextStatus,
        expectedRevision: selectedIssue.issue.revision,
        ...(nextStatus === "resolved" && selectedResolvedVersionId
          ? {
              resolvedVersionId: selectedResolvedVersionId,
              resolutionCode: "fixed_in_version",
            }
          : {}),
      })
      .then(() =>
        botvisMobileApi.getDeveloperIssueDetail(
          environmentId,
          selectedListingId,
          selectedIssue.issue.groupId,
        ),
      )
      .then((refreshed) => {
        setSelectedIssue(refreshed);
        loadOverview();
        setBusy(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
        setBusy(false);
      });
  };

  const statusLabel = (s: AppIssueStatusLike | "all"): string => {
    switch (s) {
      case "open":
        return t("Open", "待处理");
      case "investigating":
        return t("Investigating", "排查中");
      case "resolved":
        return t("Resolved", "已解决");
      case "ignored":
        return t("Ignored", "已忽略");
      default:
        return t("All", "全部");
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
      onRequestClose={onClose}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 bg-screen">
          <SafeAreaView
            edges={Platform.OS === "ios" ? ["bottom"] : ["top", "bottom"]}
            style={{ flex: 1 }}
          >
            <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3">
              <View className="flex-row items-center gap-2">
                {selectedIssue ? (
                  <Pressable
                    accessibilityRole="button"
                    hitSlop={8}
                    onPress={() => {
                      setSelectedIssue(null);
                      setLoadedSample(null);
                    }}
                    className="size-8 items-center justify-center rounded-full bg-subtle"
                  >
                    <SymbolView name="chevron.left" size={14} tintColorClassName="accent-icon" />
                  </Pressable>
                ) : null}
                <Text textRole="headline" className="font-t3-bold text-foreground">
                  {selectedIssue
                    ? t("Issue Detail", "问题详情")
                    : t("Developer Center", "开发者中心")}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Close", "关闭")}
                hitSlop={10}
                onPress={onClose}
                className="size-8 items-center justify-center rounded-full bg-subtle"
              >
                <SymbolView name="xmark" size={14} tintColorClassName="accent-icon" />
              </Pressable>
            </View>

            <ScrollView className="flex-1" contentContainerClassName="gap-3.5 p-4 pb-8">
              {error ? (
                <View className="rounded-xl border border-red-500/30 bg-red-500/10 p-3">
                  <Text textRole="footnote" className="text-red-500">
                    {error}
                  </Text>
                </View>
              ) : null}

              {!environmentId ? (
                <Text textRole="footnote" className="text-foreground-muted">
                  {t("Connect a Botvis host first.", "请先连接一台 Botvis 主机。")}
                </Text>
              ) : selectedIssue ? (
                <View className="gap-3">
                  <View className="gap-1.5 rounded-2xl border border-border-subtle bg-card p-3.5">
                    <Text textRole="headline" className="font-t3-bold text-foreground">
                      {getControlledIssueTitle(
                        selectedIssue.issue.code,
                        selectedIssue.issue.source,
                        selectedIssue.issue.component,
                        shortLocale,
                      )}
                    </Text>
                    <Text textRole="caption" className="text-foreground-muted">
                      {statusLabel(selectedIssue.issue.status)} · {selectedIssue.issue.reportCount}{" "}
                      {t("reports", "次上报")} · {t("rev", "版本")} {selectedIssue.issue.revision}
                    </Text>
                    {selectedIssue.issue.resolvedVersion ? (
                      <Text textRole="caption" className="text-emerald-500">
                        {t(
                          `Resolved in v${selectedIssue.issue.resolvedVersion}`,
                          `已在 v${selectedIssue.issue.resolvedVersion} 修复`,
                        )}
                      </Text>
                    ) : null}
                  </View>

                  {selectedIssue.approvedVersions.length > 0 ? (
                    <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                      <Text textRole="caption" className="font-t3-semibold text-foreground-muted">
                        {t("Fixed version (approved only)", "修复版本（仅可选已通过审核版本）")}
                      </Text>
                      <View className="flex-row flex-wrap gap-2">
                        {selectedIssue.approvedVersions.map((ver) => {
                          const active = selectedResolvedVersionId === ver.id;
                          return (
                            <Pressable
                              key={ver.id}
                              onPress={() => setSelectedResolvedVersionId(ver.id)}
                              className={cn(
                                "rounded-full border px-3 py-1",
                                active
                                  ? "border-primary bg-primary/15"
                                  : "border-border-subtle bg-screen",
                              )}
                            >
                              <Text textRole="micro" className="font-mono text-foreground">
                                v{ver.version}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
                  ) : null}

                  <View className="flex-row flex-wrap gap-2">
                    {getAvailableIssueTransitions(selectedIssue.issue.status).map((nextStatus) => (
                      <Button
                        key={nextStatus}
                        size="compact"
                        disabled={busy}
                        tone={nextStatus === "resolved" ? "primary" : "secondary"}
                        label={statusLabel(nextStatus)}
                        onPress={() => void transitionIssue(nextStatus)}
                      />
                    ))}
                  </View>

                  <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                    <Text textRole="headline" className="font-t3-bold text-foreground">
                      {t("Sanitized Samples", "脱敏样本")}
                    </Text>
                    {selectedIssue.samples.length === 0 ? (
                      <Text textRole="footnote" className="text-foreground-muted">
                        {t("No unexpired samples.", "暂无未过期的脱敏样本。")}
                      </Text>
                    ) : (
                      selectedIssue.samples.map((s) => (
                        <View
                          key={s.reportId}
                          className="flex-row items-center justify-between gap-2 border-t border-border-subtle pt-2"
                        >
                          <View className="min-w-0 flex-1">
                            <Text textRole="micro" className="font-mono text-foreground">
                              v{s.appVersion} · {s.os}/{s.arch}
                            </Text>
                            <Text textRole="micro" className="text-foreground-muted">
                              {s.reportId}
                            </Text>
                          </View>
                          <Button
                            size="compact"
                            tone="secondary"
                            disabled={busy}
                            label={t("Load Sample", "查看样本")}
                            onPress={() => void loadSample(s.reportId)}
                          />
                        </View>
                      ))
                    )}
                  </View>

                  {loadedSample ? (
                    <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                      <Text textRole="footnote" className="font-t3-semibold text-foreground">
                        {t("Sample Detail (Plain Text)", "样本详情（纯文本）")}
                      </Text>
                      {loadedSample.userNote ? (
                        <Text textRole="footnote" selectable className="text-foreground">
                          {loadedSample.userNote}
                        </Text>
                      ) : null}
                      {loadedSample.logTail ? (
                        <ScrollView horizontal className="max-h-56 rounded-xl bg-screen p-2.5">
                          <Text textRole="micro" selectable className="font-mono text-foreground">
                            {loadedSample.logTail}
                          </Text>
                        </ScrollView>
                      ) : (
                        <Text textRole="micro" className="text-foreground-muted">
                          {t("No log tail included in this sample.", "该样本未附带日志。")}
                        </Text>
                      )}
                    </View>
                  ) : null}
                </View>
              ) : (
                <>
                  {/* Range Pills */}
                  <View className="flex-row items-center gap-2">
                    {RANGES.map((r) => (
                      <Pressable
                        key={r}
                        onPress={() => setRange(r)}
                        className={cn(
                          "rounded-full border px-3 py-1",
                          range === r
                            ? "border-primary bg-primary/15"
                            : "border-border-subtle bg-card",
                        )}
                      >
                        <Text
                          textRole="caption"
                          className="font-mono font-t3-semibold text-foreground"
                        >
                          {r}
                        </Text>
                      </Pressable>
                    ))}
                    <Pressable
                      onPress={() => void loadOverview()}
                      className="ml-auto rounded-full border border-border-subtle bg-card px-3 py-1"
                    >
                      <Text textRole="caption" className="text-foreground">
                        {t("Refresh", "刷新")}
                      </Text>
                    </Pressable>
                  </View>

                  {/* App Picker */}
                  {overview && overview.apps.length > 0 ? (
                    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                      <View className="flex-row gap-2">
                        {overview.apps.map((app) => {
                          const active = app.listingId === selectedListingId;
                          return (
                            <Pressable
                              key={app.listingId}
                              onPress={() => setSelectedListingId(app.listingId)}
                              className={cn(
                                "rounded-full border px-3 py-1.5",
                                active
                                  ? "border-primary bg-primary/15"
                                  : "border-border-subtle bg-card",
                              )}
                            >
                              <Text textRole="caption" className="font-t3-medium text-foreground">
                                {app.name}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </ScrollView>
                  ) : null}

                  {/* Tabs */}
                  <View className="flex-row gap-1 rounded-xl border border-border-subtle bg-card p-1">
                    {(["overview", "versions", "issues"] as const).map((item) => (
                      <Pressable
                        key={item}
                        onPress={() => setTab(item)}
                        className={cn(
                          "flex-1 items-center rounded-lg py-1.5",
                          tab === item ? "bg-subtle" : "bg-transparent",
                        )}
                      >
                        <Text textRole="caption" className="font-t3-semibold text-foreground">
                          {item === "overview"
                            ? t("Overview", "总览")
                            : item === "versions"
                              ? t("Versions", "版本")
                              : t("Issues", "问题")}
                        </Text>
                      </Pressable>
                    ))}
                  </View>

                  {loading && !overview ? (
                    <View className="items-center py-8">
                      <AppActivityIndicator />
                    </View>
                  ) : !overview || overview.apps.length === 0 ? (
                    <View className="gap-1.5 rounded-2xl border border-border-subtle bg-card p-4">
                      <Text textRole="headline" className="font-t3-bold text-foreground">
                        {t("No published AI apps yet", "暂无已上架的 AI 应用")}
                      </Text>
                      <Text textRole="footnote" className="text-foreground-muted">
                        {t(
                          "Publish an app from Botvis desktop AI App Store to inspect installs and issue reports here.",
                          "请先在 Botvis 桌面端 AI 应用商店上架应用，即可在此查看安装量与脱敏问题单。",
                        )}
                      </Text>
                    </View>
                  ) : tab === "overview" && analytics ? (
                    <View className="gap-2.5">
                      <View className="flex-row gap-2.5">
                        <View className="flex-1 gap-1 rounded-2xl border border-border-subtle bg-card p-3.5">
                          <Text textRole="micro" className="text-foreground-muted">
                            {t("New Installs", "新增安装")}
                          </Text>
                          <Text textRole="title" className="font-mono font-t3-bold text-foreground">
                            {analytics.newInstalls}
                          </Text>
                          {typeof analytics.historicalPullCount === "number" ? (
                            <Text textRole="micro" className="text-foreground-muted">
                              {t("Pulls", "历史拉取")}: {analytics.historicalPullCount}
                            </Text>
                          ) : null}
                        </View>
                        <View className="flex-1 gap-1 rounded-2xl border border-border-subtle bg-card p-3.5">
                          <Text textRole="micro" className="text-foreground-muted">
                            {t("Active Instances", "活跃实例")}
                          </Text>
                          <Text textRole="title" className="font-mono font-t3-bold text-foreground">
                            {analytics.activeInstances}
                          </Text>
                        </View>
                      </View>
                      <View className="flex-row gap-2.5">
                        <View className="flex-1 gap-1 rounded-2xl border border-border-subtle bg-card p-3.5">
                          <Text textRole="micro" className="text-foreground-muted">
                            {t("Install Success", "安装成功率")}
                          </Text>
                          <Text
                            textRole="footnote"
                            className="font-mono font-t3-bold text-foreground"
                          >
                            {formatMetricRatio(analytics.installSuccess, emptyMetric)}
                          </Text>
                        </View>
                        <View className="flex-1 gap-1 rounded-2xl border border-border-subtle bg-card p-3.5">
                          <Text textRole="micro" className="text-foreground-muted">
                            {t("Interactive Failure", "交互失败率")}
                          </Text>
                          <Text
                            textRole="footnote"
                            className="font-mono font-t3-bold text-foreground"
                          >
                            {formatMetricPercent(analytics.interactiveFailureRate, emptyMetric)}
                          </Text>
                        </View>
                      </View>
                      <View className="flex-row gap-2.5">
                        <View className="flex-1 gap-1 rounded-2xl border border-border-subtle bg-card p-3.5">
                          <Text textRole="micro" className="text-foreground-muted">
                            {t("First Run", "首次成功")}
                          </Text>
                          <Text
                            textRole="footnote"
                            className="font-mono font-t3-bold text-foreground"
                          >
                            {formatMetricRatio(analytics.firstRunSuccess, emptyMetric)}
                          </Text>
                        </View>
                        <View className="flex-1 gap-1 rounded-2xl border border-border-subtle bg-card p-3.5">
                          <Text textRole="micro" className="text-foreground-muted">
                            {t("Open Issues", "待处理问题")}
                          </Text>
                          <Text textRole="title" className="font-mono font-t3-bold text-foreground">
                            {analytics.unresolvedIssues}
                          </Text>
                        </View>
                      </View>
                      {analytics.daily && analytics.daily.length > 0
                        ? (() => {
                            const selectedOverviewApp = overview?.apps.find(
                              (app) => app.listingId === analytics.listingId,
                            );
                            const publishedAt =
                              analytics.publishedAt ?? selectedOverviewApp?.publishedAt ?? null;
                            const dailyRows = prepareDeveloperDailyTrend(
                              analytics.daily,
                              publishedAt,
                            );
                            const publishedDay = extractUtcDayFromIso(publishedAt);
                            const hasPulls = dailyRows.some((d) => typeof d.pulls === "number");
                            return (
                              <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                                <View className="flex-row items-center justify-between gap-2">
                                  <Text
                                    textRole="footnote"
                                    className="font-t3-semibold text-foreground"
                                  >
                                    {t("Daily Trend (UTC)", "按日趋势 (UTC)")}
                                  </Text>
                                  {publishedDay ? (
                                    <Text
                                      textRole="micro"
                                      className="font-mono text-foreground-muted"
                                    >
                                      {t("Launched", "上架首日")}: {publishedDay}
                                    </Text>
                                  ) : null}
                                </View>
                                <View className="gap-1.5">
                                  {dailyRows.map((d) => (
                                    <View
                                      key={d.dayUtc}
                                      className="flex-row items-center justify-between border-t border-border-subtle/70 pt-1.5"
                                    >
                                      <Text
                                        textRole="caption"
                                        className="font-mono text-foreground"
                                      >
                                        {d.dayUtc}
                                      </Text>
                                      <Text
                                        textRole="micro"
                                        className="font-mono text-foreground-muted"
                                      >
                                        {hasPulls ? `${t("Pull", "拉取")} ${d.pulls ?? 0} · ` : ""}
                                        {t("Inst", "安装")} {d.newInstalls} · {t("Act", "活跃")}{" "}
                                        {d.activeInstances} · {d.interactiveOk}/
                                        {d.interactiveFailed}
                                      </Text>
                                    </View>
                                  ))}
                                </View>
                              </View>
                            );
                          })()
                        : null}
                    </View>
                  ) : tab === "versions" && analytics ? (
                    <View className="gap-2.5">
                      {analytics.versions.length === 0 ? (
                        <Text textRole="footnote" className="text-foreground-muted">
                          {t("No version metrics yet.", "暂无版本指标数据。")}
                        </Text>
                      ) : (
                        analytics.versions.map((ver) => (
                          <View
                            key={ver.version}
                            className="gap-1.5 rounded-2xl border border-border-subtle bg-card p-3.5"
                          >
                            <View className="flex-row items-center justify-between">
                              <Text
                                textRole="headline"
                                className="font-mono font-t3-bold text-foreground"
                              >
                                v{ver.version}
                              </Text>
                              <Text textRole="micro" className="text-foreground-muted">
                                {ver.activeInstances} {t("active", "活跃")}
                              </Text>
                            </View>
                            <Text textRole="caption" className="font-mono text-foreground-muted">
                              {t("Install", "安装")}:{" "}
                              {formatMetricPercent(ver.installSuccess, emptyMetric)} ·{" "}
                              {t("Fail", "失败")}:{" "}
                              {formatMetricPercent(ver.interactiveFailureRate, emptyMetric)} ·{" "}
                              {t("Reports", "上报")}: {ver.reportsReceived}
                            </Text>
                          </View>
                        ))
                      )}
                    </View>
                  ) : (
                    <View className="gap-2.5">
                      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                        <View className="flex-row gap-1.5">
                          {STATUS_FILTERS.map((s) => (
                            <Pressable
                              key={s}
                              onPress={() => setStatusFilter(s)}
                              className={cn(
                                "rounded-full border px-2.5 py-1",
                                statusFilter === s
                                  ? "border-primary bg-primary/15"
                                  : "border-border-subtle bg-card",
                              )}
                            >
                              <Text textRole="micro" className="text-foreground">
                                {statusLabel(s)}
                              </Text>
                            </Pressable>
                          ))}
                        </View>
                      </ScrollView>
                      {issues.length === 0 ? (
                        <Text textRole="footnote" className="text-foreground-muted">
                          {t("No matching issues.", "暂无匹配的问题单。")}
                        </Text>
                      ) : (
                        issues.map((issue) => (
                          <Pressable
                            key={issue.groupId}
                            onPress={() => void openIssueDetail(issue.groupId)}
                            className="gap-1 rounded-2xl border border-border-subtle bg-card p-3.5 active:opacity-75"
                          >
                            <View className="flex-row items-center justify-between gap-2">
                              <Text
                                textRole="footnote"
                                numberOfLines={2}
                                className="min-w-0 flex-1 font-t3-semibold text-foreground"
                              >
                                {getControlledIssueTitle(
                                  issue.code,
                                  issue.source,
                                  issue.component,
                                  shortLocale,
                                )}
                              </Text>
                              <Text textRole="micro" className="font-t3-medium text-primary-text">
                                {statusLabel(issue.status)}
                              </Text>
                            </View>
                            <Text textRole="micro" className="font-mono text-foreground-muted">
                              {issue.reportCount} {t("reports", "次")} · v
                              {issue.latestVersion ?? "-"} · {issue.severity}
                            </Text>
                          </Pressable>
                        ))
                      )}
                    </View>
                  )}
                </>
              )}
            </ScrollView>
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
