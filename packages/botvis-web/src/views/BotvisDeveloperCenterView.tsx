import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type {
  AppAnalyticsRange,
  AppErrorSource,
  AppIssueSeverity,
  AppIssueStatus,
  DeveloperAppAnalyticsResponse,
  DeveloperErrorReportSample,
  DeveloperIssueDetailResponse,
  DeveloperIssueSummary,
  DeveloperOverviewResponse,
  IssueResolutionCode,
} from "@botvis/contracts";
import {
  APP_ANALYTICS_RANGES,
  APP_ERROR_SOURCES,
  APP_ISSUE_SEVERITIES,
  APP_ISSUE_STATUSES,
  ISSUE_RESOLUTION_CODES,
} from "@botvis/contracts";
import {
  AlertCircleIcon,
  BarChart3Icon,
  ChevronRightIcon,
  LayersIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  StoreIcon,
  XIcon,
} from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { BotvisShell } from "../components/BotvisShell.tsx";
import { useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  DEFAULT_DEVELOPER_ISSUE_FILTERS,
  type DeveloperCenterTab,
  type DeveloperIssueFilterState,
  failureCodeLabel,
  formatIssueHeadline,
  formatMetricPercent,
  formatMetricRatio,
  getAvailableIssueTransitions,
  getControlledSourceLabel,
  issueStatusLabel,
  rangeLabel,
  resetFiltersForAppSwitch,
  severityBadgeClass,
  shouldShowSystemStartMetric,
  sortOverviewApps,
} from "./developerCenter.logic.ts";

function MetricCard({
  label,
  value,
  sublabel,
}: {
  readonly label: string;
  readonly value: string;
  readonly sublabel?: string | undefined;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-3.5">
      <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums text-foreground">{value}</div>
      {sublabel ? <div className="mt-0.5 text-[11px] text-muted-foreground">{sublabel}</div> : null}
    </div>
  );
}

export default function BotvisDeveloperCenterView() {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const lang: "zh" | "en" = locale === "zh" ? "zh" : "en";
  const emptyText = t("No data", "暂无数据");

  const [range, setRange] = useState<AppAnalyticsRange>("30d");
  const [selectedListingId, setSelectedListingId] = useState<string>("all");
  const [activeTab, setActiveTab] = useState<DeveloperCenterTab>("overview");
  const [overview, setOverview] = useState<DeveloperOverviewResponse | null>(null);
  const [analytics, setAnalytics] = useState<DeveloperAppAnalyticsResponse | null>(null);
  const [issues, setIssues] = useState<DeveloperIssueSummary[]>([]);
  const [issuesNextCursor, setIssuesNextCursor] = useState<string | null>(null);
  const [filters, setFilters] = useState<DeveloperIssueFilterState>(
    DEFAULT_DEVELOPER_ISSUE_FILTERS,
  );
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [issueDetail, setIssueDetail] = useState<DeveloperIssueDetailResponse | null>(null);
  const [loadedSample, setLoadedSample] = useState<DeveloperErrorReportSample | null>(null);
  const [loadingSampleId, setLoadingSampleId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Resolve dialog state inside detail drawer
  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolvedVersionId, setResolvedVersionId] = useState("");
  const [resolutionCode, setResolutionCode] = useState<IssueResolutionCode>(
    "config_or_upstream_resolved",
  );
  const [patchBusy, setPatchBusy] = useState(false);
  const [patchError, setPatchError] = useState<string | null>(null);

  const reqSeqRef = useRef(0);

  const refreshData = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const ov = await api.getDeveloperOverview(range);
      if (seq !== reqSeqRef.current) return;
      setOverview(ov);

      const targetListingId =
        selectedListingId !== "all" && ov.apps.some((a) => a.listingId === selectedListingId)
          ? selectedListingId
          : (ov.apps[0]?.listingId ?? null);

      if (selectedListingId !== "all" && targetListingId) {
        const [an, iss] = await Promise.all([
          api.getDeveloperAppAnalytics(targetListingId, range),
          api.listDeveloperAppIssues(targetListingId, {
            range,
            status: filters.status || undefined,
            source: filters.source || undefined,
            severity: filters.severity || undefined,
            version: filters.version || undefined,
            limit: 20,
          }),
        ]);
        if (seq !== reqSeqRef.current) return;
        setAnalytics(an);
        setIssues([...iss.items]);
        setIssuesNextCursor(iss.nextCursor);
      } else {
        setAnalytics(null);
        setIssues([]);
        setIssuesNextCursor(null);
      }
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setOverview(null);
      setAnalytics(null);
      setIssues([]);
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to load Developer Center data", "加载开发者中心数据失败"),
      );
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [
    api,
    filters.severity,
    filters.source,
    filters.status,
    filters.version,
    range,
    selectedListingId,
    t,
  ]);

  // Clear cached private data and refresh when target environment or filters change
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads Developer Center analytics from local proxy on filter or environment change
  useEffect(() => {
    const timer = setTimeout(() => {
      setOverview(null);
      setAnalytics(null);
      setIssues([]);
      setSelectedGroupId(null);
      setIssueDetail(null);
      setLoadedSample(null);
      void refreshData();
    }, 0);
    return () => clearTimeout(timer);
  }, [refreshData]);

  const loadIssueDetail = useCallback(
    async (listingId: string, groupId: string) => {
      setSelectedGroupId(groupId);
      setIssueDetail(null);
      setLoadedSample(null);
      setPatchError(null);
      setResolveOpen(false);
      try {
        const detail = await api.getDeveloperAppIssueDetail(listingId, groupId);
        setIssueDetail(detail);
        setResolvedVersionId(detail.approvedVersions[0]?.id ?? "");
      } catch (err) {
        setPatchError(
          err instanceof Error
            ? err.message
            : t("Failed to load issue details", "加载问题详情失败"),
        );
      }
    },
    [api, t],
  );

  const handleLoadMoreIssues = async () => {
    if (!issuesNextCursor || selectedListingId === "all") return;
    try {
      const more = await api.listDeveloperAppIssues(selectedListingId, {
        range,
        status: filters.status || undefined,
        source: filters.source || undefined,
        severity: filters.severity || undefined,
        version: filters.version || undefined,
        cursor: issuesNextCursor,
        limit: 20,
      });
      setIssues((prev) => [...prev, ...more.items]);
      setIssuesNextCursor(more.nextCursor);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to load more issues", "加载更多失败"),
      );
    }
  };

  const handleLoadSample = async (reportId: string) => {
    if (!issueDetail || loadingSampleId) return;
    setLoadingSampleId(reportId);
    setPatchError(null);
    try {
      const sample = await api.getDeveloperIssueReportSample(
        issueDetail.issue.listingId,
        issueDetail.issue.groupId,
        reportId,
      );
      setLoadedSample(sample);
    } catch (err) {
      setPatchError(
        err instanceof Error
          ? err.message
          : t("Failed to load diagnostic sample", "加载样本正文失败"),
      );
    } finally {
      setLoadingSampleId(null);
    }
  };

  const handleStatusPatch = async (
    nextStatus: AppIssueStatus,
    extra?: { resolvedVersionId?: string; resolutionCode?: IssueResolutionCode },
  ) => {
    if (!issueDetail || patchBusy) return;
    setPatchBusy(true);
    setPatchError(null);
    try {
      await api.updateDeveloperAppIssueStatus(
        issueDetail.issue.listingId,
        issueDetail.issue.groupId,
        {
          status: nextStatus,
          expectedRevision: issueDetail.issue.revision,
          ...(extra?.resolvedVersionId ? { resolvedVersionId: extra.resolvedVersionId } : {}),
          ...(extra?.resolutionCode ? { resolutionCode: extra.resolutionCode } : {}),
        },
      );
      setResolveOpen(false);
      await Promise.all([
        loadIssueDetail(issueDetail.issue.listingId, issueDetail.issue.groupId),
        refreshData(),
      ]);
    } catch (err) {
      setPatchError(
        err instanceof Error
          ? err.message
          : t(
              "Status conflict or update failed. Refresh and retry.",
              "状态已变化或更新失败，请刷新后重试。",
            ),
      );
    } finally {
      setPatchBusy(false);
    }
  };

  const handleSelectApp = (nextId: string) => {
    setSelectedListingId(nextId);
    setFilters(resetFiltersForAppSwitch());
    setSelectedGroupId(null);
    setIssueDetail(null);
    setLoadedSample(null);
    if (nextId === "all") setActiveTab("overview");
  };

  const apps = overview ? sortOverviewApps(overview.apps) : [];

  return (
    <BotvisShell
      section="developer-center"
      title={t("Developer Center", "开发者中心")}
      actions={
        <Button size="xs" variant="outline" onClick={() => void refreshData()} disabled={loading}>
          <RefreshCwIcon className={loading ? "size-3.5 animate-spin" : "size-3.5"} />
          <span>{t("Refresh", "刷新")}</span>
        </Button>
      }
    >
      <div className="mx-auto max-w-6xl space-y-5" data-testid="developer-center-view">
        {/* Filter & Coverage Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label={t("Select app", "选择应用")}
              value={selectedListingId}
              onChange={(e) => handleSelectApp(e.target.value)}
              className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground"
            >
              <option value="all">{t("All My Apps", "全部我的应用")}</option>
              {apps.map((app) => (
                <option key={app.listingId} value={app.listingId}>
                  {app.name} (v{app.latestVersion})
                </option>
              ))}
            </select>

            <div className="flex rounded-lg border border-border bg-muted/40 p-0.5">
              {APP_ANALYTICS_RANGES.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRange(r)}
                  className={
                    range === r
                      ? "rounded-md bg-background px-2.5 py-1 text-xs font-medium text-foreground shadow-xs"
                      : "rounded-md px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                  }
                >
                  {rangeLabel(r, lang)}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <Badge variant="secondary" size="sm">
              {t("Opted-in instances only · UTC", "仅含同意分享统计的实例 · UTC")}
            </Badge>
            {overview?.asOf ? (
              <span>
                {t("Today incomplete", "今日未结束")} ·{" "}
                {new Date(overview.asOf).toLocaleTimeString()}
              </span>
            ) : null}
          </div>
        </div>

        {error ? (
          <div className="flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive">
            <AlertCircleIcon className="size-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        {loading && !overview ? (
          <div className="py-12 text-center text-xs text-muted-foreground">
            {t("Loading Developer Center...", "正在加载开发者中心...")}
          </div>
        ) : overview && overview.apps.length === 0 ? (
          <div className="space-y-3 rounded-xl border border-dashed border-border bg-card p-8 text-center">
            <StoreIcon className="mx-auto size-8 text-muted-foreground" />
            <div className="text-sm font-semibold text-foreground">
              {t("No published AI apps yet", "暂未发布 AI 应用")}
            </div>
            <p className="mx-auto max-w-md text-xs text-muted-foreground">
              {t(
                "Publish an AI app pack from the Botvis AI App Store to view opted-in install metrics, version health, and sanitized diagnostic reports here.",
                "在 Botvis AI 应用商店发布应用后，可在此查看经用户授权的安装统计、版本健康度和脱敏诊断报告。",
              )}
            </p>
            <Button
              size="sm"
              onClick={() => void navigate({ to: "/$", params: { _splat: "bot-store" } })}
            >
              {t("Open AI App Store", "前往 AI 应用商店")}
            </Button>
          </div>
        ) : overview && selectedListingId === "all" ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <MetricCard
                label={t("New Successful Installs", "新增成功安装")}
                value={String(overview.totals.newInstalls)}
                sublabel={
                  overview.collectionStartedAt
                    ? `${t("Since", "起算")}: ${overview.collectionStartedAt.slice(0, 10)}`
                    : t("No events yet", "暂无事件")
                }
              />
              <MetricCard
                label={t("Install Success Rate", "安装成功率")}
                value={formatMetricRatio(overview.totals.installSuccess, emptyText)}
              />
              <MetricCard
                label={t("Active Instances (Interactive)", "活跃安装实例（人工）")}
                value={String(overview.totals.activeInstances)}
                sublabel={`${t("Auto runs", "自动任务")}: ${overview.totals.scheduledActiveInstances}`}
              />
              <MetricCard
                label={t("Unresolved Issues / Reports", "未解决问题 / 报告数")}
                value={`${overview.totals.unresolvedIssues} / ${overview.totals.reportsReceived}`}
              />
            </div>

            <div className="overflow-hidden rounded-xl border border-border bg-card">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">{t("App", "应用")}</th>
                    <th className="px-3 py-2.5 font-medium">{t("Version", "版本")}</th>
                    <th className="px-3 py-2.5 font-medium">{t("New Installs", "新增安装")}</th>
                    <th className="px-3 py-2.5 font-medium">{t("Active", "活跃")}</th>
                    <th className="px-3 py-2.5 font-medium">{t("Failure Rate", "失败率")}</th>
                    <th className="px-3 py-2.5 font-medium">{t("Issues", "待处理")}</th>
                    <th className="px-3 py-2.5 font-medium">
                      {t("Historical Pulls", "历史拉取次数")}
                    </th>
                    <th className="px-3 py-2.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {apps.map((app) => (
                    <tr
                      key={app.listingId}
                      className="cursor-pointer hover:bg-muted/30"
                      onClick={() => handleSelectApp(app.listingId)}
                    >
                      <td className="px-4 py-3 font-medium text-foreground">{app.name}</td>
                      <td className="px-3 py-3 font-mono text-muted-foreground">
                        v{app.latestVersion}
                      </td>
                      <td className="px-3 py-3 tabular-nums">{app.newInstalls}</td>
                      <td className="px-3 py-3 tabular-nums">{app.activeInstances}</td>
                      <td className="px-3 py-3 tabular-nums">
                        {formatMetricPercent(app.interactiveFailureRate, emptyText)}
                      </td>
                      <td className="px-3 py-3 tabular-nums">
                        {app.unresolvedIssues > 0 ? (
                          <Badge variant="outline" size="sm">
                            {app.unresolvedIssues}
                          </Badge>
                        ) : (
                          "0"
                        )}
                      </td>
                      <td className="px-3 py-3 tabular-nums text-muted-foreground">
                        {app.historicalPullCount}
                      </td>
                      <td className="px-3 py-3 text-right">
                        <ChevronRightIcon className="inline size-4 text-muted-foreground" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : analytics ? (
          <div className="space-y-4">
            {/* App Sub-Navigation Tabs */}
            <div className="flex flex-wrap items-center gap-2 border-b border-border pb-2">
              {(
                [
                  { id: "overview", icon: BarChart3Icon, label: t("Overview", "总览") },
                  { id: "versions", icon: LayersIcon, label: t("Versions", "版本") },
                  {
                    id: "issues",
                    icon: ShieldAlertIcon,
                    label: `${t("Issues", "问题与排查")} (${analytics.unresolvedIssues})`,
                  },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <Button
                    key={tab.id}
                    size="xs"
                    variant={active ? "default" : "ghost"}
                    onClick={() => setActiveTab(tab.id)}
                  >
                    <Icon className="size-3.5" />
                    <span>{tab.label}</span>
                  </Button>
                );
              })}
            </div>

            {activeTab === "overview" ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <MetricCard
                    label={t("New Successful Installs", "新增成功安装")}
                    value={String(analytics.newInstalls)}
                    sublabel={`${t("Historical Pulls", "历史拉取次数")}: ${analytics.historicalPullCount}`}
                  />
                  <MetricCard
                    label={t("Install Success Rate", "安装成功率")}
                    value={formatMetricRatio(analytics.installSuccess, emptyText)}
                    sublabel={`${t("Cancelled", "取消")}: ${analytics.installCancelled}`}
                  />
                  <MetricCard
                    label={t("Readiness Rate", "环境就绪率")}
                    value={formatMetricRatio(analytics.readinessRate, emptyText)}
                    sublabel={`${t("Waiting login", "待登录")}: ${analytics.readinessBreakdown.waiting_login} · ${t("Missing dep", "缺依赖")}: ${analytics.readinessBreakdown.missing_dependency}`}
                  />
                  <MetricCard
                    label={t("First-Run Success", "首跑成功率")}
                    value={formatMetricRatio(analytics.firstRunSuccess, emptyText)}
                    sublabel={`${t("Awaiting", "待首跑")}: ${analytics.awaitingFirstRunCount}`}
                  />
                  <MetricCard
                    label={t("Active Instances", "活跃安装实例")}
                    value={String(analytics.activeInstances)}
                    sublabel={`DAU ${analytics.dau} / WAU ${analytics.wau} / MAU ${analytics.mau}`}
                  />
                  <MetricCard
                    label={t("Interactive Failure Rate", "人工执行失败率")}
                    value={formatMetricRatio(analytics.interactiveFailureRate, emptyText)}
                  />
                  <MetricCard
                    label={t("Auto Task Failure Rate", "自动任务失败率")}
                    value={formatMetricRatio(analytics.autoFailureRate, emptyText)}
                    sublabel={`${t("Auto instances", "自动活跃")}: ${analytics.scheduledActiveInstances}`}
                  />
                  {shouldShowSystemStartMetric({
                    hasManagedSystems: analytics.hasManagedSystems,
                    denominator: analytics.systemStartFailure.denominator,
                  }) ? (
                    <MetricCard
                      label={t("System Start Failure", "系统启动失败率")}
                      value={formatMetricRatio(analytics.systemStartFailure, emptyText)}
                    />
                  ) : (
                    <MetricCard
                      label={t("Reports / Unresolved", "收到报告 / 未解决")}
                      value={`${analytics.reportsReceived} / ${analytics.unresolvedIssues}`}
                    />
                  )}
                </div>

                {analytics.suppressedDimensions.length > 0 ? (
                  <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
                    {t(
                      "OS and locale breakdowns are hidden when fewer than 5 distinct instances are active.",
                      "为保护隐私，活跃实例少于 5 个时自动隐藏 OS 等细分维度。",
                    )}
                  </div>
                ) : analytics.osBreakdown ? (
                  <div className="rounded-xl border border-border bg-card p-3.5 text-xs">
                    <div className="mb-2 font-medium text-foreground">
                      {t("OS Breakdown", "操作系统分布")}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {analytics.osBreakdown.map((item) => (
                        <Badge key={item.os} variant="outline" size="sm">
                          {item.os}: {item.count}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* Daily UTC Trend Table */}
                <div className="overflow-x-auto rounded-xl border border-border bg-card">
                  <div className="border-b border-border px-4 py-2.5 text-xs font-medium text-foreground">
                    {t("Daily Trend (UTC)", "按日趋势 (UTC)")}
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                      <tr>
                        <th className="px-4 py-2 font-medium">{t("Day", "日期")}</th>
                        <th className="px-3 py-2 font-medium">{t("New Installs", "新增安装")}</th>
                        <th className="px-3 py-2 font-medium">{t("Active", "活跃")}</th>
                        <th className="px-3 py-2 font-medium">
                          {t("Interactive OK/Fail", "人工 成功/失败")}
                        </th>
                        <th className="px-3 py-2 font-medium">
                          {t("Auto OK/Fail", "自动 成功/失败")}
                        </th>
                        <th className="px-3 py-2 font-medium">{t("Reports", "报告数")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border tabular-nums">
                      {analytics.daily.map((d) => (
                        <tr key={d.dayUtc}>
                          <td className="px-4 py-2 font-mono">{d.dayUtc}</td>
                          <td className="px-3 py-2">{d.newInstalls}</td>
                          <td className="px-3 py-2">{d.activeInstances}</td>
                          <td className="px-3 py-2">
                            {d.interactiveOk} / {d.interactiveFailed}
                          </td>
                          <td className="px-3 py-2">
                            {d.autoOk} / {d.autoFailed}
                          </td>
                          <td className="px-3 py-2">{d.reportsReceived}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {analytics.failureCodes.length > 0 ? (
                  <div className="rounded-xl border border-border bg-card p-3.5 text-xs">
                    <div className="mb-2 font-medium text-foreground">
                      {t("Top Controlled Failure Codes", "受控失败码分布")}
                    </div>
                    <div className="space-y-1.5">
                      {analytics.failureCodes.map((fc) => (
                        <div
                          key={`${fc.source ?? "any"}-${fc.code}`}
                          className="flex items-center justify-between rounded-lg bg-muted/40 px-3 py-1.5"
                        >
                          <span>
                            {fc.source ? `${getControlledSourceLabel(fc.source, lang)} · ` : ""}
                            {failureCodeLabel(fc.code, lang)}{" "}
                            <span className="font-mono text-[11px] text-muted-foreground">
                              ({fc.code})
                            </span>
                          </span>
                          <span className="font-semibold tabular-nums">{fc.count}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {activeTab === "versions" ? (
              <div className="overflow-x-auto rounded-xl border border-border bg-card">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">{t("Version", "版本")}</th>
                      <th className="px-3 py-2.5 font-medium">
                        {t("Active Share (Last Used)", "活跃占比（最后使用）")}
                      </th>
                      <th className="px-3 py-2.5 font-medium">{t("Install", "安装成功率")}</th>
                      <th className="px-3 py-2.5 font-medium">{t("First Run", "首跑成功率")}</th>
                      <th className="px-3 py-2.5 font-medium">{t("Run Failure", "人工失败率")}</th>
                      <th className="px-3 py-2.5 font-medium">{t("Reports", "报告")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border tabular-nums">
                    {analytics.versions.map((ver) => (
                      <tr
                        key={ver.version}
                        className="cursor-pointer hover:bg-muted/30"
                        onClick={() => {
                          setFilters({ ...DEFAULT_DEVELOPER_ISSUE_FILTERS, version: ver.version });
                          setActiveTab("issues");
                        }}
                      >
                        <td className="px-4 py-2.5 font-mono font-medium">
                          v{ver.version}{" "}
                          {ver.reviewStatus ? (
                            <Badge variant="outline" size="sm" className="ml-1">
                              {ver.reviewStatus}
                            </Badge>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5">
                          {ver.activeInstances}
                          {ver.share !== null ? ` (${(ver.share * 100).toFixed(1)}%)` : ""}
                        </td>
                        <td className="px-3 py-2.5">
                          {formatMetricRatio(ver.installSuccess, emptyText)}
                        </td>
                        <td className="px-3 py-2.5">
                          {formatMetricRatio(ver.firstRunSuccess, emptyText)}
                        </td>
                        <td className="px-3 py-2.5">
                          {formatMetricRatio(ver.interactiveFailureRate, emptyText)}
                        </td>
                        <td className="px-3 py-2.5">{ver.reportsReceived}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {activeTab === "issues" ? (
              <div className="space-y-3">
                {/* Filters */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    value={filters.status}
                    onChange={(e) =>
                      setFilters((prev) => ({
                        ...prev,
                        status: e.target.value as AppIssueStatus | "",
                      }))
                    }
                    className="rounded-lg border border-border bg-background px-2.5 py-1.5"
                  >
                    <option value="">{t("All Statuses", "全部状态")}</option>
                    {APP_ISSUE_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {issueStatusLabel(s, lang)}
                      </option>
                    ))}
                  </select>
                  <select
                    value={filters.source}
                    onChange={(e) =>
                      setFilters((prev) => ({
                        ...prev,
                        source: e.target.value as AppErrorSource | "",
                      }))
                    }
                    className="rounded-lg border border-border bg-background px-2.5 py-1.5"
                  >
                    <option value="">{t("All Sources", "全部来源")}</option>
                    {APP_ERROR_SOURCES.map((s) => (
                      <option key={s} value={s}>
                        {getControlledSourceLabel(s, lang)}
                      </option>
                    ))}
                  </select>
                  <select
                    value={filters.severity}
                    onChange={(e) =>
                      setFilters((prev) => ({
                        ...prev,
                        severity: e.target.value as AppIssueSeverity | "",
                      }))
                    }
                    className="rounded-lg border border-border bg-background px-2.5 py-1.5"
                  >
                    <option value="">{t("All Severities", "全部严重度")}</option>
                    {APP_ISSUE_SEVERITIES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                  {filters.version ? (
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => setFilters((prev) => ({ ...prev, version: "" }))}
                    >
                      v{filters.version} <XIcon className="size-3" />
                    </Button>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div className="overflow-hidden rounded-xl border border-border bg-card">
                    {issues.length === 0 ? (
                      <div className="p-6 text-center text-xs text-muted-foreground">
                        {t("No matching issue groups.", "暂无符合条件的问题组。")}
                      </div>
                    ) : (
                      <div className="divide-y divide-border">
                        {issues.map((item) => (
                          <button
                            key={item.groupId}
                            type="button"
                            onClick={() => void loadIssueDetail(item.listingId, item.groupId)}
                            className={`flex w-full items-start justify-between gap-2 px-4 py-3 text-left text-xs hover:bg-muted/40 ${selectedGroupId === item.groupId ? "bg-muted/50" : ""}`}
                          >
                            <div className="min-w-0 space-y-1">
                              <div className="font-medium text-foreground">
                                {formatIssueHeadline(item, lang)}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                                <Badge
                                  variant="outline"
                                  size="sm"
                                  className={severityBadgeClass(item.severity)}
                                >
                                  {item.severity}
                                </Badge>
                                <Badge variant="secondary" size="sm">
                                  {issueStatusLabel(item.status, lang)}
                                </Badge>
                                {item.latestVersion ? <span>v{item.latestVersion}</span> : null}
                              </div>
                            </div>
                            <div className="shrink-0 text-right tabular-nums text-muted-foreground">
                              <div className="font-semibold text-foreground">
                                {item.reportCount} {t("reports", "份报告")}
                              </div>
                              <div className="text-[10px]">
                                {new Date(item.lastSeenAt).toLocaleDateString()}
                              </div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                    {issuesNextCursor ? (
                      <div className="border-t border-border p-2 text-center">
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => void handleLoadMoreIssues()}
                        >
                          {t("Load more", "加载更多")}
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {/* Issue Detail Panel */}
                  <div className="rounded-xl border border-border bg-card p-4 text-xs">
                    {!issueDetail ? (
                      <div className="py-10 text-center text-muted-foreground">
                        {t(
                          "Select an issue group to inspect samples and update status.",
                          "选择一个问题组以查看样本与更新状态。",
                        )}
                      </div>
                    ) : (
                      <div className="space-y-4">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-sm font-semibold text-foreground">
                              {formatIssueHeadline(issueDetail.issue, lang)}
                            </div>
                            <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                              rev {issueDetail.issue.revision} · {issueDetail.issue.reportCount}{" "}
                              {t("reports received", "份报告")}
                              {issueDetail.issue.resolvedVersion
                                ? ` · ${t("Fixed in", "修复于")} v${issueDetail.issue.resolvedVersion}`
                                : ""}
                            </div>
                          </div>
                          <Badge variant="secondary">
                            {issueStatusLabel(issueDetail.issue.status, lang)}
                          </Badge>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {getAvailableIssueTransitions(issueDetail.issue.status).map((next) =>
                            next === "resolved" ? (
                              <Button
                                key={next}
                                size="xs"
                                onClick={() => setResolveOpen(true)}
                                disabled={patchBusy}
                              >
                                {issueStatusLabel(next, lang)}
                              </Button>
                            ) : (
                              <Button
                                key={next}
                                size="xs"
                                variant="outline"
                                onClick={() => void handleStatusPatch(next)}
                                disabled={patchBusy}
                              >
                                {issueStatusLabel(next, lang)}
                              </Button>
                            ),
                          )}
                        </div>

                        {resolveOpen ? (
                          <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3">
                            <div className="font-medium text-foreground">
                              {t("Mark as Resolved", "标记已修复")}
                            </div>
                            <select
                              value={resolvedVersionId}
                              onChange={(e) => setResolvedVersionId(e.target.value)}
                              className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                            >
                              <option value="">
                                {t(
                                  "Config / upstream fix (no app version)",
                                  "配置/上游修复（无需新版本）",
                                )}
                              </option>
                              {issueDetail.approvedVersions.map((v) => (
                                <option key={v.id} value={v.id}>
                                  v{v.version}
                                </option>
                              ))}
                            </select>
                            {!resolvedVersionId ? (
                              <select
                                value={resolutionCode}
                                onChange={(e) =>
                                  setResolutionCode(e.target.value as IssueResolutionCode)
                                }
                                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                              >
                                {ISSUE_RESOLUTION_CODES.filter((c) => c !== "fixed_in_version").map(
                                  (c) => (
                                    <option key={c} value={c}>
                                      {c}
                                    </option>
                                  ),
                                )}
                              </select>
                            ) : null}
                            <div className="flex justify-end gap-1.5">
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => setResolveOpen(false)}
                              >
                                {t("Cancel", "取消")}
                              </Button>
                              <Button
                                size="xs"
                                disabled={patchBusy}
                                onClick={() =>
                                  void handleStatusPatch("resolved", {
                                    ...(resolvedVersionId ? { resolvedVersionId } : {}),
                                    resolutionCode: resolvedVersionId
                                      ? "fixed_in_version"
                                      : resolutionCode,
                                  })
                                }
                              >
                                {t("Confirm Resolve", "确认标记修复")}
                              </Button>
                            </div>
                          </div>
                        ) : null}

                        {patchError ? (
                          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
                            {patchError}
                          </div>
                        ) : null}

                        <div className="space-y-1.5">
                          <div className="font-medium text-foreground">
                            {t("Recent Diagnostic Samples (30d TTL)", "最近诊断样本（30 天保留）")}
                          </div>
                          {issueDetail.samples.length === 0 ? (
                            <div className="text-muted-foreground">
                              {t(
                                "No active samples (expired or withdrawn).",
                                "暂无有效样本（已过期或已撤回）。",
                              )}
                            </div>
                          ) : (
                            <div className="space-y-1.5">
                              {issueDetail.samples.map((s) => (
                                <div
                                  key={s.reportId}
                                  className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-2.5 py-1.5"
                                >
                                  <div className="font-mono text-[11px]">
                                    v{s.appVersion} · {s.os}/{s.arch}
                                  </div>
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    disabled={loadingSampleId === s.reportId}
                                    onClick={() => void handleLoadSample(s.reportId)}
                                  >
                                    {t("Load Sample", "加载样本正文")}
                                  </Button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        {loadedSample ? (
                          <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3">
                            <div className="text-[11px] font-medium text-muted-foreground">
                              {t(
                                "Plain-text sanitized sample (no HTML/links executed)",
                                "纯文本脱敏样本（禁用富文本与自动外链）",
                              )}
                            </div>
                            {loadedSample.userNote ? (
                              <pre className="whitespace-pre-wrap break-words rounded border border-border bg-background p-2 font-sans text-xs">
                                {loadedSample.userNote}
                              </pre>
                            ) : null}
                            {loadedSample.dependencies.length > 0 ? (
                              <pre className="whitespace-pre-wrap break-words rounded border border-border bg-background p-2 font-mono text-[11px]">
                                {JSON.stringify(loadedSample.dependencies, null, 2)}
                              </pre>
                            ) : null}
                            {loadedSample.logTail ? (
                              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-background p-2 font-mono text-[11px]">
                                {loadedSample.logTail}
                              </pre>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </BotvisShell>
  );
}
