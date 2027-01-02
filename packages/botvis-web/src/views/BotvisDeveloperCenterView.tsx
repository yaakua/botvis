import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type {
  AppAnalyticsRange,
  AppErrorSource,
  AppIssueSeverity,
  AppIssueStatus,
  DeveloperAppAnalyticsResponse,
  DeveloperAppVersionItem,
  DeveloperAppWorkspaceStatus,
  DeveloperErrorReportSample,
  DeveloperIssueDetailResponse,
  DeveloperIssueSummary,
  DeveloperOverviewResponse,
  DeveloperWorkspaceBundlePreview,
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
  AlertTriangleIcon,
  BarChart3Icon,
  ChevronRightIcon,
  CloudDownloadIcon,
  DownloadIcon,
  FlaskConicalIcon,
  GitBranchIcon,
  LayersIcon,
  Link2Icon,
  PackageCheckIcon,
  PlayIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  StoreIcon,
  Trash2Icon,
  UploadCloudIcon,
  XIcon,
} from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { isDevLocalAiApp } from "@t3tools/client-runtime/bot-source";
import type { BotRosterItem } from "../api.ts";
import { BotvisShell } from "../components/BotvisShell.tsx";
import {
  bumpBotvisEventVersion,
  selectBotvisBot,
  useBotvisApi,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  DEFAULT_DEVELOPER_ISSUE_FILTERS,
  type DeveloperCenterTab,
  type DeveloperIssueFilterState,
  extractUtcDayFromIso,
  failureCodeLabel,
  filterRelinkableBots,
  formatArtifactBytes,
  formatIssueHeadline,
  formatMetricPercent,
  formatMetricRatio,
  formatSha256Prefix,
  getAvailableIssueTransitions,
  getControlledSourceLabel,
  isWorkspaceLocallyLinked,
  issueStatusLabel,
  prepareDeveloperDailyTrend,
  rangeLabel,
  resetFiltersForAppSwitch,
  resolveDefaultCheckoutVersion,
  resolveSelectedAppWorkspace,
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
  const requestedListingId = useLocation({
    select: (location) => {
      const fromState = (location.state as { developerListingId?: string } | undefined)
        ?.developerListingId;
      if (typeof fromState === "string" && fromState.trim()) return fromState.trim();
      const searchStr = typeof location.searchStr === "string" ? location.searchStr : "";
      if (searchStr) {
        const params = new URLSearchParams(searchStr);
        const fromQuery = params.get("listingId")?.trim();
        if (fromQuery) return fromQuery;
      }
      return null;
    },
  });
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const lang: "zh" | "en" = locale === "zh" ? "zh" : "en";
  const emptyText = t("No data", "暂无数据");

  const [range, setRange] = useState<AppAnalyticsRange>("30d");
  const [manualSelection, setManualSelection] = useState<{
    readonly baseRequestedId: string | null;
    readonly listingId: string;
  } | null>(null);
  const selectedListingId =
    manualSelection && manualSelection.baseRequestedId === requestedListingId
      ? manualSelection.listingId
      : (requestedListingId ?? "all");
  const setSelectedListingId = (nextId: string) => {
    setManualSelection({ baseRequestedId: requestedListingId, listingId: nextId });
  };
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

  // Source workspaces, cloud version artifacts, and local DEV test installations
  const [workspaces, setWorkspaces] = useState<DeveloperAppWorkspaceStatus[]>([]);
  const [appVersions, setAppVersions] = useState<DeveloperAppVersionItem[]>([]);
  const [localBots, setLocalBots] = useState<BotRosterItem[]>([]);
  const [workbenchError, setWorkbenchError] = useState<string | null>(null);
  const [workbenchNotice, setWorkbenchNotice] = useState<string | null>(null);
  const [workbenchBusy, setWorkbenchBusy] = useState<string | null>(null);
  const [bundlePreview, setBundlePreview] = useState<DeveloperWorkspaceBundlePreview | null>(null);

  // Checkout / Relink dialog states
  const [gitRef, setGitRef] = useState<string | null>(null);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [checkoutVersion, setCheckoutVersion] = useState("");
  const [relinkOpen, setRelinkOpen] = useState(false);
  const [relinkBotIds, setRelinkBotIds] = useState<string[]>([]);

  const reqSeqRef = useRef(0);

  const refreshWorkspacesAndSandboxes = useCallback(async () => {
    const [wsRes, botsRes] = await Promise.allSettled([
      typeof api.listDeveloperWorkspaces === "function"
        ? api.listDeveloperWorkspaces()
        : Promise.resolve([]),
      typeof api.listBots === "function" ? api.listBots() : Promise.resolve([]),
    ]);
    if (wsRes.status === "fulfilled") setWorkspaces(wsRes.value);
    if (botsRes.status === "fulfilled") setLocalBots(botsRes.value);
  }, [api]);

  const refreshData = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [ov] = await Promise.all([
        api.getDeveloperOverview(range),
        refreshWorkspacesAndSandboxes(),
      ]);
      if (seq !== reqSeqRef.current) return;
      setOverview(ov);

      const targetListingId =
        selectedListingId !== "all" && ov.apps.some((a) => a.listingId === selectedListingId)
          ? selectedListingId
          : (ov.apps[0]?.listingId ?? null);

      if (selectedListingId !== "all" && targetListingId) {
        const [an, iss, verRes] = await Promise.all([
          api.getDeveloperAppAnalytics(targetListingId, range),
          api.listDeveloperAppIssues(targetListingId, {
            range,
            status: filters.status || undefined,
            source: filters.source || undefined,
            severity: filters.severity || undefined,
            version: filters.version || undefined,
            limit: 20,
          }),
          typeof api.listDeveloperAppVersions === "function"
            ? api.listDeveloperAppVersions(targetListingId).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (seq !== reqSeqRef.current) return;
        setAnalytics(an);
        setIssues([...iss.items]);
        setIssuesNextCursor(iss.nextCursor);
        setAppVersions(verRes ? [...verRes.versions] : []);
      } else {
        setAnalytics(null);
        setIssues([]);
        setIssuesNextCursor(null);
        setAppVersions([]);
      }
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setOverview(null);
      setAnalytics(null);
      setIssues([]);
      setAppVersions([]);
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
    refreshWorkspacesAndSandboxes,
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
    setBundlePreview(null);
    setWorkbenchError(null);
    setWorkbenchNotice(null);
    if (nextId === "all") setActiveTab("overview");
  };

  const apps = overview ? sortOverviewApps(overview.apps) : [];
  const selectedApp =
    selectedListingId !== "all"
      ? (apps.find((a) => a.listingId === selectedListingId) ?? null)
      : null;
  const selectedWorkspace = resolveSelectedAppWorkspace(workspaces, selectedApp);
  const isLinked = isWorkspaceLocallyLinked(selectedWorkspace);
  const relinkableBots = useMemo(() => filterRelinkableBots(localBots), [localBots]);
  const installedDevBots = localBots.filter((bot) => isDevLocalAiApp(bot));
  const installedDevBot = selectedApp
    ? (installedDevBots.find(
        (bot) =>
          bot.devSourceSlug === selectedApp.slug ||
          bot.packInstanceId === `dev:${selectedApp.slug}`,
      ) ?? null)
    : null;
  const artifactVersionByVer = useMemo(() => {
    const map = new Map<string, DeveloperAppVersionItem>();
    for (const item of appVersions) {
      map.set(item.version, item);
    }
    return map;
  }, [appVersions]);

  const handleCheckoutSource = async (version?: string, localRef?: string | null) => {
    if (!selectedApp || workbenchBusy) return;
    setWorkbenchBusy("checkout");
    setWorkbenchError(null);
    setWorkbenchNotice(null);
    try {
      const targetVer = version?.trim() || undefined;
      const res = await api.checkoutDeveloperWorkspace(selectedApp.slug, {
        listingId: selectedApp.listingId,
        slug: selectedApp.slug,
        ...(localRef ? { gitRef: localRef } : targetVer ? { version: targetVer } : {}),
      });
      setCheckoutOpen(false);
      setWorkbenchNotice(
        t(
          `Checked out ${res.version} into local workspace (${res.restoredBotIds.length} Bot(s) restored).`,
          `已检出 ${res.version} 源码至本机工作区（还原 ${res.restoredBotIds.length} 个 Bot）。`,
        ) +
          " " +
          res.warnings.join(" "),
      );
      await refreshWorkspacesAndSandboxes();
    } catch (err) {
      setWorkbenchError(
        err instanceof Error
          ? err.message
          : t("Failed to checkout source from cloud", "从云端检出源码失败"),
      );
    } finally {
      setWorkbenchBusy(null);
    }
  };

  const handleRelinkLocalBots = async () => {
    if (!selectedApp || relinkBotIds.length === 0 || workbenchBusy) return;
    setWorkbenchBusy("relink");
    setWorkbenchError(null);
    setWorkbenchNotice(null);
    try {
      await api.relinkDeveloperWorkspace(selectedApp.slug, {
        listingId: selectedApp.listingId,
        slug: selectedApp.slug,
        botIds: relinkBotIds,
      });
      setRelinkOpen(false);
      setWorkbenchNotice(
        t("Local Bot(s) linked to this app workspace.", "已将本机 Bot 关联至当前应用工作区。"),
      );
      await refreshWorkspacesAndSandboxes();
    } catch (err) {
      setWorkbenchError(
        err instanceof Error ? err.message : t("Failed to link local Bot(s)", "绑定本机 Bot 失败"),
      );
    } finally {
      setWorkbenchBusy(null);
    }
  };

  const handleSyncWorkspace = async () => {
    if (!selectedApp || workbenchBusy) return;
    setWorkbenchBusy("sync");
    setWorkbenchError(null);
    setWorkbenchNotice(null);
    try {
      const res = await api.syncDeveloperWorkspace(selectedApp.slug, {
        listingId: selectedApp.listingId,
      });
      setWorkbenchNotice(
        res.gitAvailable
          ? res.committed
            ? t(
                `Git snapshot committed (${res.commitHash?.slice(0, 7) ?? "HEAD"}).`,
                `已提交 Git 快照（${res.commitHash?.slice(0, 7) ?? "HEAD"}）。`,
              )
            : t("Workspace synced (no new changes).", "工作区已同步（无新增改动）。")
          : t("Local snapshot saved (Git unavailable).", "已保存本地快照（未检测到 Git）。"),
      );
      await refreshWorkspacesAndSandboxes();
    } catch (err) {
      setWorkbenchError(
        err instanceof Error ? err.message : t("Failed to sync workspace", "同步工作区快照失败"),
      );
    } finally {
      setWorkbenchBusy(null);
    }
  };

  const handlePreviewBundles = async () => {
    if (!selectedApp || workbenchBusy) return;
    setWorkbenchBusy("preview");
    setWorkbenchError(null);
    setWorkbenchNotice(null);
    try {
      const preview = await api.previewDeveloperWorkspaceBundles(
        selectedApp.slug,
        selectedApp.latestVersion,
      );
      setBundlePreview(preview);
    } catch (err) {
      setWorkbenchError(
        err instanceof Error ? err.message : t("Failed to preview bundles", "预览纯净双包失败"),
      );
    } finally {
      setWorkbenchBusy(null);
    }
  };

  const handleRetryArtifacts = async () => {
    if (!selectedApp || workbenchBusy) return;
    setWorkbenchBusy("retry");
    setWorkbenchError(null);
    setWorkbenchNotice(null);
    try {
      const res = await api.retryDeveloperWorkspaceArtifacts(selectedApp.slug);
      if (res.ok) {
        setWorkbenchNotice(
          t("Source and release bundles uploaded successfully.", "源码包与编译包已补传完成。"),
        );
      } else {
        setWorkbenchError(
          res.error || t("Artifact retry failed.", "源码/编译包补传失败，请稍后重试。"),
        );
      }
      await refreshData();
    } catch (err) {
      setWorkbenchError(
        err instanceof Error ? err.message : t("Failed to retry artifact upload", "补传产物失败"),
      );
    } finally {
      setWorkbenchBusy(null);
    }
  };

  const openBotInWorkspace = (botId: string) => {
    selectBotvisBot(botId);
    void navigate({ to: "/$", params: { _splat: "botvis" } });
  };

  const handleInstallOrReloadDevAppBySlug = async (
    slug: string,
    openAfter: boolean,
    botIds?: ReadonlyArray<string>,
  ) => {
    if (workbenchBusy) return;
    setWorkbenchBusy(`${openAfter ? "install-dev" : "reload-dev"}:${slug}`);
    setWorkbenchError(null);
    setWorkbenchNotice(null);
    try {
      const res = await api.installDeveloperWorkspaceDevApp(slug, {
        ...(botIds && botIds.length > 0 ? { botIds } : {}),
        autoStartSystems: true,
      });
      bumpBotvisEventVersion();
      await refreshWorkspacesAndSandboxes();
      setWorkbenchNotice(
        res.updated
          ? t(
              `Hot-updated DEV build v${res.devBuildVersion} in Testing.`,
              `已热更新测试环境开发版 v${res.devBuildVersion}。`,
            )
          : t(
              `Installed DEV build v${res.devBuildVersion} into Testing.`,
              `已将开发版 v${res.devBuildVersion} 安装到测试环境。`,
            ),
      );
      if (openAfter && res.primaryBotId) {
        openBotInWorkspace(res.primaryBotId);
      }
    } catch (err) {
      setWorkbenchError(
        err instanceof Error
          ? err.message
          : t("Failed to install DEV test app", "安装开发版测试应用失败"),
      );
    } finally {
      setWorkbenchBusy(null);
    }
  };

  const handleInstallOrReloadDevApp = async (openAfter: boolean) => {
    if (!selectedApp) return;
    await handleInstallOrReloadDevAppBySlug(
      selectedApp.slug,
      openAfter,
      selectedWorkspace?.linkedBotIds,
    );
  };

  const handleUninstallDevAppBySlug = async (slug: string) => {
    if (workbenchBusy) return;
    setWorkbenchBusy(`uninstall-dev:${slug}`);
    setWorkbenchError(null);
    setWorkbenchNotice(null);
    try {
      await api.uninstallDeveloperWorkspaceDevApp(slug);
      bumpBotvisEventVersion();
      await refreshWorkspacesAndSandboxes();
      setWorkbenchNotice(t("Removed DEV test app from Testing.", "已从测试环境移除开发版。"));
    } catch (err) {
      setWorkbenchError(
        err instanceof Error ? err.message : t("Failed to remove DEV test app", "移除开发版失败"),
      );
    } finally {
      setWorkbenchBusy(null);
    }
  };

  const handleUninstallDevApp = async () => {
    if (!selectedApp) return;
    await handleUninstallDevAppBySlug(selectedApp.slug);
  };

  const openCheckoutDialog = () => {
    setGitRef(null);
    const defaultVer =
      resolveDefaultCheckoutVersion(appVersions) ?? selectedApp?.latestVersion ?? "";
    setCheckoutVersion(defaultVer);
    setCheckoutOpen(true);
  };

  const openRelinkDialog = () => {
    setRelinkBotIds(selectedWorkspace?.linkedBotIds ? [...selectedWorkspace.linkedBotIds] : []);
    setRelinkOpen(true);
  };

  const mergedVersionRows = useMemo(() => {
    const rows: Array<{
      readonly version: string;
      readonly reviewStatus: string | null;
      readonly activeInstances: number | null;
      readonly share: number | null;
      readonly installSuccess:
        | DeveloperAppAnalyticsResponse["versions"][number]["installSuccess"]
        | null;
      readonly firstRunSuccess:
        | DeveloperAppAnalyticsResponse["versions"][number]["firstRunSuccess"]
        | null;
      readonly interactiveFailureRate:
        | DeveloperAppAnalyticsResponse["versions"][number]["interactiveFailureRate"]
        | null;
      readonly reportsReceived: number | null;
      readonly artifactItem: DeveloperAppVersionItem | null;
    }> = [];
    const seen = new Set<string>();
    for (const ver of analytics?.versions ?? []) {
      seen.add(ver.version);
      rows.push({
        version: ver.version,
        reviewStatus: ver.reviewStatus ?? null,
        activeInstances: ver.activeInstances,
        share: ver.share,
        installSuccess: ver.installSuccess,
        firstRunSuccess: ver.firstRunSuccess,
        interactiveFailureRate: ver.interactiveFailureRate,
        reportsReceived: ver.reportsReceived,
        artifactItem: artifactVersionByVer.get(ver.version) ?? null,
      });
    }
    for (const item of appVersions) {
      if (seen.has(item.version)) continue;
      rows.push({
        version: item.version,
        reviewStatus: item.reviewStatus,
        activeInstances: null,
        share: null,
        installSuccess: null,
        firstRunSuccess: null,
        interactiveFailureRate: null,
        reportsReceived: null,
        artifactItem: item,
      });
    }
    return rows;
  }, [analytics?.versions, appVersions, artifactVersionByVer]);

  const effectivePublishedAt = analytics?.publishedAt ?? selectedApp?.publishedAt ?? null;
  const dailyRows = analytics
    ? prepareDeveloperDailyTrend(analytics.daily, effectivePublishedAt)
    : [];
  const publishedDay = extractUtcDayFromIso(effectivePublishedAt);
  const hasDailyPulls = dailyRows.some((d) => typeof d.pulls === "number");

  return (
    <BotvisShell
      section="developer-center"
      title={t("Developer Center", "开发者中心")}
      actions={
        <Button size="xs" variant="outline" onClick={() => void refreshData()} disabled={loading}>
          <RefreshCwIcon className={loading ? "size-3.5 animate-spin" : "size-3.5"} />
          <span className="hidden sm:inline">{t("Refresh", "刷新")}</span>
        </Button>
      }
    >
      <div className="mx-auto max-w-6xl space-y-5" data-testid="developer-center-view">
        {/* Filter & Coverage Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted/35 px-3 py-2.5">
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

        {/* Local DEV Test Apps summary when not inside a specific app's full workbench */}
        {!analytics ? (
          <section
            data-testid="developer-global-dev-test-section"
            className="space-y-3 rounded-xl border border-border bg-card p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <FlaskConicalIcon className="size-4 text-primary" />
                  <h2 className="text-sm font-semibold text-foreground">
                    {t(
                      "Local DEV Test Apps (In-App Testing)",
                      "本机开发版测试应用（客户端内直接验证）",
                    )}
                  </h2>
                  <Badge variant="secondary" size="sm">
                    {installedDevBots.length}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t(
                    "Install DEV copies directly into this client's Testing directory to chat, test embedded workbenches, and hot-reload without touching source Bots or live Store installs.",
                    "开发版会像普通应用一样直接安装到侧栏「测试环境」（带 DEV 角标、独立数据空间与系统槽位），点开即可对话验证与热更新。选择下方具体应用可安装或管理源码。",
                  )}
                </p>
              </div>
            </div>

            {workbenchError ? (
              <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                <AlertCircleIcon className="size-3.5 shrink-0" />
                <span>{workbenchError}</span>
              </div>
            ) : null}
            {workbenchNotice ? (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
                {workbenchNotice}
              </div>
            ) : null}

            {installedDevBots.length > 0 ? (
              <div className="space-y-2">
                {installedDevBots.map((bot) => {
                  const devSlug =
                    bot.devSourceSlug ||
                    (bot.packInstanceId?.startsWith("dev:") ? bot.packInstanceId.slice(4) : null);
                  return (
                    <div
                      key={bot.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/80 bg-muted/20 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-foreground">{bot.name}</span>
                          <Badge
                            variant="outline"
                            size="sm"
                            className="border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200"
                          >
                            {t("DEV", "开发版")}
                          </Badge>
                          {bot.devBuildVersion ? (
                            <Badge variant="secondary" size="sm" className="font-mono">
                              v{bot.devBuildVersion}
                            </Badge>
                          ) : null}
                          {devSlug ? (
                            <span className="font-mono text-[11px] text-muted-foreground">
                              · {devSlug}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          size="xs"
                          disabled={workbenchBusy !== null}
                          onClick={() => openBotInWorkspace(bot.id)}
                        >
                          <PlayIcon className="size-3" />
                          <span>{t("Open", "打开")}</span>
                        </Button>
                        {devSlug ? (
                          <>
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={workbenchBusy !== null}
                              onClick={() => void handleInstallOrReloadDevAppBySlug(devSlug, false)}
                            >
                              <RefreshCwIcon
                                className={`size-3 ${workbenchBusy === `reload-dev:${devSlug}` ? "animate-spin" : ""}`}
                              />
                              <span>{t("Hot-Reload", "热更新")}</span>
                            </Button>
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={workbenchBusy !== null}
                              onClick={() => void handleUninstallDevAppBySlug(devSlug)}
                            >
                              <Trash2Icon className="size-3" />
                              <span>{t("Remove", "卸载")}</span>
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>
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
                    <th className="px-3 py-2.5 font-medium">{t("Source", "源码状态")}</th>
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
                  {apps.map((app) => {
                    const ws = resolveSelectedAppWorkspace(workspaces, app);
                    const linked = isWorkspaceLocallyLinked(ws);
                    return (
                      <tr
                        key={app.listingId}
                        className="cursor-pointer hover:bg-muted/30"
                        onClick={() => handleSelectApp(app.listingId)}
                      >
                        <td className="px-4 py-3 font-medium text-foreground">{app.name}</td>
                        <td className="px-3 py-3 font-mono text-muted-foreground">
                          v{app.latestVersion}
                        </td>
                        <td className="px-3 py-3">
                          {ws?.pendingArtifactVersion ? (
                            <Badge
                              variant="outline"
                              size="sm"
                              className="border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200"
                            >
                              {t("Pending upload", "待补传")}
                            </Badge>
                          ) : linked ? (
                            <Badge
                              variant="outline"
                              size="sm"
                              className="border-emerald-500/35 bg-emerald-500/12 text-emerald-800 dark:text-emerald-200"
                            >
                              {t("Linked", "已关联")}
                            </Badge>
                          ) : (
                            <Badge variant="secondary" size="sm">
                              {t("Unlinked", "未关联")}
                            </Badge>
                          )}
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
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : analytics ? (
          <div className="space-y-4">
            {/* Source Workspace & Local Verification Sandbox Workbench */}
            <section
              data-testid="developer-workspace-sandbox-section"
              className="space-y-3 rounded-xl border border-border bg-card p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <GitBranchIcon className="size-4 text-primary" />
                    <h2 className="text-sm font-semibold text-foreground">
                      {t("Source Workspace & Verification Sandbox", "源码工作区 & 本机验证沙盒")}
                    </h2>
                    {isLinked ? (
                      <Badge
                        variant="outline"
                        size="sm"
                        className="border-emerald-500/35 bg-emerald-500/12 text-emerald-800 dark:text-emerald-200"
                      >
                        {t("Linked locally", "本机已关联源码")}
                      </Badge>
                    ) : (
                      <Badge variant="secondary" size="sm">
                        {t("Not linked locally", "本机未关联源码")}
                      </Badge>
                    )}
                  </div>
                  {selectedApp ? (
                    <p className="font-mono text-[11px] text-muted-foreground">
                      {selectedApp.slug} · v{selectedApp.latestVersion}
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!isLinked ? (
                    <>
                      <Button
                        size="xs"
                        disabled={workbenchBusy !== null}
                        onClick={openCheckoutDialog}
                      >
                        <CloudDownloadIcon className="size-3.5" />
                        <span>{t("Checkout from Cloud", "从云端检出源码")}</span>
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={workbenchBusy !== null}
                        onClick={openRelinkDialog}
                      >
                        <Link2Icon className="size-3.5" />
                        <span>{t("Link Local Bot", "绑定本机已有 Bot")}</span>
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={workbenchBusy !== null}
                        onClick={() => void handleSyncWorkspace()}
                      >
                        <RefreshCwIcon
                          className={
                            workbenchBusy === "sync" ? "size-3.5 animate-spin" : "size-3.5"
                          }
                        />
                        <span>{t("Sync Git Snapshot", "同步 Git 快照")}</span>
                      </Button>
                      {selectedWorkspace?.git.initialized && (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={workbenchBusy !== null}
                          onClick={() => {
                            setGitRef("");
                            setCheckoutOpen(true);
                          }}
                        >
                          {t("Restore Git version", "恢复 Git 版本")}
                        </Button>
                      )}
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={workbenchBusy !== null}
                        onClick={() => void handlePreviewBundles()}
                      >
                        <PackageCheckIcon className="size-3.5" />
                        <span>{t("Preview Clean Bundles", "预览纯净双包")}</span>
                      </Button>
                    </>
                  )}
                  {isLinked ? (
                    installedDevBot ? (
                      <>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={workbenchBusy !== null}
                          onClick={() => void handleInstallOrReloadDevApp(false)}
                        >
                          <RefreshCwIcon
                            className={`size-3.5 ${workbenchBusy?.startsWith("reload-dev:") ? "animate-spin" : ""}`}
                          />
                          <span>{t("Hot-Reload DEV", "热更新开发版")}</span>
                        </Button>
                        <Button
                          size="xs"
                          variant="default"
                          disabled={workbenchBusy !== null}
                          onClick={() => openBotInWorkspace(installedDevBot.id)}
                        >
                          <PlayIcon className="size-3.5" />
                          <span>{t("Open DEV App", "打开开发版")}</span>
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="xs"
                        variant="default"
                        disabled={workbenchBusy !== null}
                        onClick={() => void handleInstallOrReloadDevApp(true)}
                      >
                        {workbenchBusy?.startsWith("install-dev:") ? (
                          <RefreshCwIcon className="size-3.5 animate-spin" />
                        ) : (
                          <DownloadIcon className="size-3.5" />
                        )}
                        <span>{t("Install DEV Test", "安装开发版测试")}</span>
                      </Button>
                    )
                  ) : null}
                </div>
              </div>

              {selectedWorkspace?.pendingArtifactVersion ? (
                <div
                  data-testid="pending-artifacts-banner"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/12 px-3 py-2 text-xs text-amber-950 dark:text-amber-100"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <AlertTriangleIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div className="min-w-0">
                      <span className="font-semibold">
                        {t(
                          `Pending artifact upload for v${selectedWorkspace.pendingArtifactVersion}`,
                          `版本 v${selectedWorkspace.pendingArtifactVersion} 源码/编译包待补传`,
                        )}
                      </span>
                      {selectedWorkspace.lastArtifactError ? (
                        <span className="ml-2 text-[11px] opacity-85">
                          ({selectedWorkspace.lastArtifactError})
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={workbenchBusy !== null}
                    className="shrink-0 border-amber-500/45 bg-background/80"
                    onClick={() => void handleRetryArtifacts()}
                  >
                    <UploadCloudIcon className="size-3.5" />
                    <span>{t("Retry Artifact Upload", "补传源码/编译包")}</span>
                  </Button>
                </div>
              ) : null}

              {workbenchError ? (
                <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  <AlertCircleIcon className="size-3.5 shrink-0" />
                  <span>{workbenchError}</span>
                </div>
              ) : null}
              {workbenchNotice ? (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
                  {workbenchNotice}
                </div>
              ) : null}

              {isLinked && selectedWorkspace ? (
                <div className="grid grid-cols-1 gap-2 rounded-lg border border-border/70 bg-muted/25 p-3 text-xs sm:grid-cols-3">
                  <div>
                    <div className="text-[11px] text-muted-foreground">
                      {t("Linked Bot(s)", "关联本机 Bot")}
                    </div>
                    <div className="mt-0.5 font-medium text-foreground">
                      {selectedWorkspace.linkedBotNames.length > 0
                        ? selectedWorkspace.linkedBotNames.join(", ")
                        : selectedWorkspace.linkedBotIds.join(", ")}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">
                      {t("Workspace Directory", "工作区目录")}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-foreground">
                      {selectedWorkspace.workspaceDir}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">
                      {selectedWorkspace.git.gitAvailable
                        ? selectedWorkspace.git.engine === "builtin"
                          ? t("Built-in Git", "内置 Git")
                          : t("Git Status", "Git 状态")
                        : t("Snapshot Fallback (No Git)", "快照模式（无 Git）")}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-foreground">
                      {selectedWorkspace.git.gitAvailable ? (
                        <>
                          <span>{selectedWorkspace.git.branch ?? "main"}</span>
                          <span>·</span>
                          <span>
                            {selectedWorkspace.git.headCommit
                              ? selectedWorkspace.git.headCommit.slice(0, 7)
                              : "init"}
                          </span>
                          <Badge
                            variant={
                              selectedWorkspace.git.dirtyFileCount > 0 ? "outline" : "secondary"
                            }
                            size="sm"
                          >
                            {selectedWorkspace.git.dirtyFileCount > 0
                              ? t(
                                  `${selectedWorkspace.git.dirtyFileCount} dirty`,
                                  `${selectedWorkspace.git.dirtyFileCount} 处未提交`,
                                )
                              : t("clean", "干净")}
                          </Badge>
                        </>
                      ) : (
                        <span>
                          {selectedWorkspace.git.lastSnapshotAt
                            ? new Date(selectedWorkspace.git.lastSnapshotAt).toLocaleString()
                            : t("Ready for snapshots", "支持本地快照")}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
                  {t(
                    "Not linked to a local source workspace yet. Check out source code from the cloud or link an existing local Bot to enable Git sync, clean bundle preview, and DEV sideloading.",
                    "本机未关联源码。你可以从云端检出最新或历史版本源码，或直接绑定本机已有 Bot，以恢复 Git 同步、双包预检与开发版侧载验证。",
                  )}
                </p>
              )}

              {bundlePreview ? (
                <div
                  data-testid="bundle-preview-panel"
                  className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                      <span>
                        {t(
                          `Clean Dual-Bundle Preview (v${bundlePreview.version})`,
                          `纯净双包预检结果（v${bundlePreview.version}）`,
                        )}
                      </span>
                      <Badge
                        variant="outline"
                        size="sm"
                        className={
                          bundlePreview.secretScanPassed
                            ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-800 dark:text-emerald-200"
                            : "border-destructive/40 bg-destructive/12 text-destructive"
                        }
                      >
                        {bundlePreview.secretScanPassed
                          ? t("Secret Scan Passed", "密钥扫描通过")
                          : t(
                              `Secret Scan Blocked (${bundlePreview.secretFindings.length})`,
                              `密钥扫描阻断（${bundlePreview.secretFindings.length} 项）`,
                            )}
                      </Badge>
                      <span className="text-[11px] text-muted-foreground">
                        {t(
                          `${bundlePreview.excludedCount} excluded`,
                          `已剔除 ${bundlePreview.excludedCount} 个无关/敏感文件`,
                        )}
                      </span>
                    </div>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={t("Close preview", "关闭预览")}
                      onClick={() => setBundlePreview(null)}
                    >
                      <XIcon className="size-3.5" />
                    </Button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="rounded-md border border-border/70 bg-background p-2 font-mono text-[11px]">
                      <div className="font-sans font-medium text-foreground">source.zip</div>
                      <div className="text-muted-foreground">
                        {bundlePreview.sourceFiles.length} {t("files", "文件")} ·{" "}
                        {formatArtifactBytes(bundlePreview.sourceSizeBytes)} ·{" "}
                        {formatSha256Prefix(bundlePreview.sourceSha256)}
                      </div>
                    </div>
                    <div className="rounded-md border border-border/70 bg-background p-2 font-mono text-[11px]">
                      <div className="font-sans font-medium text-foreground">release.zip</div>
                      <div className="text-muted-foreground">
                        {bundlePreview.releaseFiles.length} {t("files", "文件")} ·{" "}
                        {formatArtifactBytes(bundlePreview.releaseSizeBytes)} ·{" "}
                        {formatSha256Prefix(bundlePreview.releaseSha256)}
                      </div>
                    </div>
                  </div>
                  {bundlePreview.secretFindings.length > 0 ? (
                    <div className="space-y-1 rounded-md border border-destructive/30 bg-destructive/10 p-2 text-[11px] text-destructive">
                      {bundlePreview.secretFindings.map((finding) => (
                        <div
                          key={`${finding.file}:${finding.line}:${finding.rule}:${finding.message}`}
                          className="font-mono"
                        >
                          {finding.file}:{finding.line} [{finding.rule}] {finding.message}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Local DEV Test Installation */}
              <div className="space-y-2 border-t border-border/70 pt-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-1.5 font-medium text-foreground">
                    <FlaskConicalIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>{t("Local DEV Test App", "本机开发版测试应用")}</span>
                  </span>
                </div>
                {installedDevBot ? (
                  <div
                    data-testid={`dev-test-bot-row-${installedDevBot.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/80 bg-muted/20 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-foreground">{installedDevBot.name}</span>
                        <Badge
                          variant="outline"
                          size="sm"
                          className="border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200"
                        >
                          {t("DEV", "开发版")}
                        </Badge>
                        {installedDevBot.devBuildVersion ? (
                          <Badge variant="secondary" size="sm" className="font-mono">
                            v{installedDevBot.devBuildVersion}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {t(
                          "Installed inside this Botvis client with an isolated DEV data space and system slot.",
                          "已直接安装到当前客户端「测试环境」（独立数据空间与系统槽位，不影响开发源码和线上版）。",
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        size="xs"
                        disabled={workbenchBusy !== null}
                        onClick={() => openBotInWorkspace(installedDevBot.id)}
                      >
                        <PlayIcon className="size-3" />
                        <span>{t("Open", "打开")}</span>
                      </Button>
                      {isLinked ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={workbenchBusy !== null}
                          onClick={() => void handleInstallOrReloadDevApp(false)}
                        >
                          <RefreshCwIcon
                            className={`size-3 ${workbenchBusy?.startsWith("reload-dev:") ? "animate-spin" : ""}`}
                          />
                          <span>{t("Hot-Reload DEV", "热更新开发版")}</span>
                        </Button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={workbenchBusy !== null}
                        onClick={() => void handleUninstallDevApp()}
                      >
                        <Trash2Icon className="size-3" />
                        <span>{t("Remove", "卸载")}</span>
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-border/70 px-3 py-2 text-xs text-muted-foreground">
                    {t(
                      "No DEV test copy installed yet. Click Install DEV Test to install it into Testing just like a regular AI App.",
                      "尚未安装开发版测试副本。点击「安装开发版测试」即可像普通应用一样直接装入侧边栏「测试环境」进行对话验证与热更新。",
                    )}
                  </div>
                )}
              </div>
            </section>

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

                {analytics.historicalPullCount > 0 && analytics.newInstalls === 0 ? (
                  <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
                    {t(
                      `Historical pulls (${analytics.historicalPullCount}) include all store downloads before telemetry was enabled or when anonymous usage sharing was unchecked. Opted-in installs and active runs appear as users install/run with usage statistics enabled.`,
                      `历史拉取次数（${analytics.historicalPullCount}）统计所有商店下载拉取；上方「新增成功安装 / 活跃」仅统计开启匿名使用统计的实例，历史未开启统计的拉取不会计入其中。`,
                    )}
                  </div>
                ) : null}

                {/* Daily UTC Trend Table */}
                <div className="overflow-x-auto rounded-xl border border-border bg-card">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5 text-xs font-medium text-foreground">
                    <span>{t("Daily Trend (UTC)", "按日趋势 (UTC)")}</span>
                    {publishedDay ? (
                      <span className="font-mono text-[11px] font-normal text-muted-foreground">
                        {t("Launched", "上架首日")}: {publishedDay}
                      </span>
                    ) : null}
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                      <tr>
                        <th className="px-4 py-2 font-medium">{t("Day", "日期")}</th>
                        {hasDailyPulls ? (
                          <th className="px-3 py-2 font-medium">{t("Pulls", "拉取次数")}</th>
                        ) : null}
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
                      {dailyRows.map((d) => (
                        <tr key={d.dayUtc}>
                          <td className="px-4 py-2 font-mono">{d.dayUtc}</td>
                          {hasDailyPulls ? <td className="px-3 py-2">{d.pulls ?? 0}</td> : null}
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
                      <th className="px-3 py-2.5 font-medium">
                        {t("Source (source.zip)", "源码包 (source.zip)")}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {t("Release (release.zip)", "编译包 (release.zip)")}
                      </th>
                      <th className="px-3 py-2.5 text-right font-medium">{t("Action", "操作")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border tabular-nums">
                    {mergedVersionRows.map((ver) => {
                      const src = ver.artifactItem?.artifacts.source;
                      const rel = ver.artifactItem?.artifacts.release;
                      return (
                        <tr
                          key={ver.version}
                          className="cursor-pointer hover:bg-muted/30"
                          onClick={() => {
                            setFilters({
                              ...DEFAULT_DEVELOPER_ISSUE_FILTERS,
                              version: ver.version,
                            });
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
                            {ver.activeInstances !== null
                              ? `${ver.activeInstances}${
                                  ver.share !== null ? ` (${(ver.share * 100).toFixed(1)}%)` : ""
                                }`
                              : emptyText}
                          </td>
                          <td className="px-3 py-2.5">
                            {ver.installSuccess
                              ? formatMetricRatio(ver.installSuccess, emptyText)
                              : emptyText}
                          </td>
                          <td className="px-3 py-2.5">
                            {ver.firstRunSuccess
                              ? formatMetricRatio(ver.firstRunSuccess, emptyText)
                              : emptyText}
                          </td>
                          <td className="px-3 py-2.5">
                            {ver.interactiveFailureRate
                              ? formatMetricRatio(ver.interactiveFailureRate, emptyText)
                              : emptyText}
                          </td>
                          <td className="px-3 py-2.5">
                            {ver.reportsReceived !== null ? ver.reportsReceived : emptyText}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px]">
                            {src?.available ? (
                              <span className="text-emerald-700 dark:text-emerald-300">
                                {formatArtifactBytes(src.sizeBytes)} ·{" "}
                                {formatSha256Prefix(src.sha256)}
                              </span>
                            ) : (
                              <span className="font-sans text-muted-foreground">
                                {t("Not uploaded", "未上传")}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px]">
                            {rel?.available ? (
                              <span className="text-emerald-700 dark:text-emerald-300">
                                {formatArtifactBytes(rel.sizeBytes)} ·{" "}
                                {formatSha256Prefix(rel.sha256)}
                              </span>
                            ) : (
                              <span className="font-sans text-muted-foreground">
                                {t("Not uploaded", "未上传")}
                              </span>
                            )}
                          </td>
                          <td
                            className="px-3 py-2.5 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {src?.available ? (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={workbenchBusy !== null}
                                onClick={() => void handleCheckoutSource(ver.version)}
                              >
                                <CloudDownloadIcon className="size-3" />
                                <span>{t("Checkout Source", "检出此版本源码")}</span>
                              </Button>
                            ) : (
                              <span className="text-[11px] text-muted-foreground">-</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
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

      {/* Checkout Source Dialog */}
      <Dialog open={checkoutOpen} onOpenChange={setCheckoutOpen}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {gitRef !== null
                ? t("Restore Git version", "恢复 Git 版本")
                : t("Checkout Source from Cloud", "从云端检出源码")}
            </DialogTitle>
            <DialogDescription>
              {gitRef !== null
                ? t(
                    "Restore a commit or tag to the linked Bot. The current workspace will be backed up.",
                    "将提交或标签恢复到关联 Bot，当前工作区会先备份。",
                  )
                : t(
                    "Restore source.zip into a local workspace, initialize Git if available, and create an editable local_share Bot.",
                    "将云端托管的源码包解压到本机工作区（自动初始化 Git），并还原为可编辑的源码 Bot。",
                  )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-3 text-xs">
            <label className="block space-y-1">
              {gitRef !== null ? (
                <input
                  className="w-full rounded border p-2"
                  aria-label={t("Commit or tag", "提交号或标签")}
                  placeholder="v1.0.0 / a1b2c3d"
                  value={gitRef}
                  onChange={(e) => setGitRef(e.target.value)}
                />
              ) : (
                <>
                  <span className="font-medium text-foreground">
                    {t("Target Version", "目标版本")}
                  </span>
                  <select
                    value={checkoutVersion}
                    onChange={(e) => setCheckoutVersion(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                  >
                    <option value="">{t("Latest available version", "最新可用版本")}</option>
                    {appVersions.map((ver) => (
                      <option
                        key={ver.versionId}
                        value={ver.version}
                        disabled={!ver.artifacts.source.available}
                      >
                        v{ver.version} ·{" "}
                        {ver.artifacts.source.available
                          ? formatArtifactBytes(ver.artifacts.source.sizeBytes)
                          : t("No source archive", "无源码包")}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </label>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button size="sm" variant="outline" />}>
              {t("Cancel", "取消")}
            </DialogClose>
            <Button
              size="sm"
              disabled={workbenchBusy !== null || (gitRef !== null && !gitRef.trim())}
              onClick={() => void handleCheckoutSource(checkoutVersion || undefined, gitRef)}
            >
              <CloudDownloadIcon className="size-3.5" />
              <span>{t("Checkout", "立即检出")}</span>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {/* Relink Local Bot Dialog */}
      <Dialog open={relinkOpen} onOpenChange={setRelinkOpen}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("Link Local Bot(s)", "绑定本机已有 Bot")}</DialogTitle>
            <DialogDescription>
              {t(
                "Select editable local Bot(s) to bind to this published app. Protected store installs and DEV sideloads are excluded.",
                "选择本机已有的可编辑 Bot 关联到此上架应用。已自动排除受保护商店安装版与 DEV 开发侧载版。",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="max-h-64 space-y-1.5 overflow-y-auto text-xs">
            {relinkableBots.length === 0 ? (
              <div className="py-4 text-center text-muted-foreground">
                {t("No eligible local Bots found.", "未找到可绑定的本机 Bot。")}
              </div>
            ) : (
              relinkableBots.map((bot) => {
                const checked = relinkBotIds.includes(bot.id);
                return (
                  <label
                    key={bot.id}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/70 px-3 py-2 hover:bg-muted/40"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setRelinkBotIds((prev) =>
                          e.target.checked ? [...prev, bot.id] : prev.filter((id) => id !== bot.id),
                        );
                      }}
                    />
                    <span className="font-medium text-foreground">{bot.name}</span>
                    <span className="ml-auto font-mono text-[10.5px] text-muted-foreground">
                      {bot.id}
                    </span>
                  </label>
                );
              })
            )}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button size="sm" variant="outline" />}>
              {t("Cancel", "取消")}
            </DialogClose>
            <Button
              size="sm"
              disabled={relinkBotIds.length === 0 || workbenchBusy !== null}
              onClick={() => void handleRelinkLocalBots()}
            >
              <Link2Icon className="size-3.5" />
              <span>{t("Bind Selected", "绑定所选 Bot")}</span>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </BotvisShell>
  );
}
