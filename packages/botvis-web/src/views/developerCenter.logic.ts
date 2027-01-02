import type {
  AppAnalyticsRange,
  AppErrorCode,
  AppErrorSource,
  AppIssueSeverity,
  AppIssueStatus,
  BotProfile,
  DeveloperAppOverviewItem,
  DeveloperAppVersionItem,
  DeveloperAppWorkspaceStatus,
  DeveloperIssueSummary,
  SandboxEnvironmentMode,
  SandboxEnvironmentStatus,
  StartSandboxEnvironmentInput,
} from "@botvis/contracts";
import { isDevLocalAiApp } from "@t3tools/client-runtime/bot-source";
import {
  extractUtcDayFromIso,
  formatMetricPercent,
  formatMetricRatio,
  getAvailableIssueTransitions,
  getControlledIssueTitle,
  getControlledSourceLabel,
  prepareDeveloperDailyTrend,
} from "@t3tools/client-runtime/developer-center";

export type DeveloperCenterTab = "overview" | "versions" | "issues";

export interface DeveloperIssueFilterState {
  readonly status: AppIssueStatus | "";
  readonly source: AppErrorSource | "";
  readonly severity: AppIssueSeverity | "";
  readonly version: string;
}

export const DEFAULT_DEVELOPER_ISSUE_FILTERS: DeveloperIssueFilterState = {
  status: "",
  source: "",
  severity: "",
  version: "",
};

export function resetFiltersForAppSwitch(): DeveloperIssueFilterState {
  return { ...DEFAULT_DEVELOPER_ISSUE_FILTERS };
}

export function shouldShowSystemStartMetric(params: {
  readonly hasManagedSystems: boolean;
  readonly denominator: number;
}): boolean {
  return params.hasManagedSystems || params.denominator > 0;
}

export function sortOverviewApps(
  apps: ReadonlyArray<DeveloperAppOverviewItem>,
): DeveloperAppOverviewItem[] {
  return [...apps].sort(
    (a, b) =>
      b.unresolvedIssues - a.unresolvedIssues ||
      b.activeInstances - a.activeInstances ||
      a.name.localeCompare(b.name),
  );
}

export function formatIssueHeadline(
  issue: Pick<DeveloperIssueSummary, "code" | "source" | "component">,
  locale: "zh" | "en",
): string {
  return getControlledIssueTitle(issue.code, issue.source, issue.component, locale);
}

export function severityBadgeClass(severity: AppIssueSeverity): string {
  switch (severity) {
    case "critical":
      return "border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300";
    case "error":
      return "border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300";
    case "warning":
      return "border-yellow-500/40 bg-yellow-500/15 text-yellow-800 dark:text-yellow-300";
    default:
      return "border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300";
  }
}

export function issueStatusLabel(status: AppIssueStatus, locale: "zh" | "en"): string {
  if (locale === "zh") {
    switch (status) {
      case "open":
        return "待处理";
      case "investigating":
        return "排查中";
      case "resolved":
        return "已修复";
      case "ignored":
        return "已忽略";
    }
  }
  switch (status) {
    case "open":
      return "Open";
    case "investigating":
      return "Investigating";
    case "resolved":
      return "Resolved";
    case "ignored":
      return "Ignored";
  }
}

export function rangeLabel(range: AppAnalyticsRange, locale: "zh" | "en"): string {
  if (locale === "zh") {
    if (range === "7d") return "近 7 天";
    if (range === "90d") return "近 90 天";
    return "近 30 天";
  }
  return range;
}

export {
  extractUtcDayFromIso,
  formatMetricPercent,
  formatMetricRatio,
  getAvailableIssueTransitions,
  getControlledSourceLabel,
  prepareDeveloperDailyTrend,
};

export function failureCodeLabel(code: AppErrorCode, locale: "zh" | "en"): string {
  return getControlledIssueTitle(code, "mcp_tool", "runtime", locale).replace(
    /^[^：:]+[：:]\s*/u,
    "",
  );
}

export function formatArtifactBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return "-";
  }
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatSha256Prefix(sha256: string | null | undefined, length = 8): string {
  if (!sha256) return "-";
  const trimmed = sha256.trim();
  if (!trimmed) return "-";
  return trimmed.slice(0, Math.max(4, length));
}

export function filterRelinkableBots<
  T extends Pick<
    BotProfile,
    "id" | "name" | "protectionMode" | "appInstallChannel" | "packInstanceId" | "tags"
  >,
>(bots: ReadonlyArray<T>): T[] {
  return bots.filter((bot) => bot.protectionMode !== "store_protected" && !isDevLocalAiApp(bot));
}

export function resolveSelectedAppWorkspace(
  workspaces: ReadonlyArray<DeveloperAppWorkspaceStatus>,
  app: Pick<DeveloperAppOverviewItem, "listingId" | "slug"> | null,
): DeveloperAppWorkspaceStatus | null {
  if (!app) return null;
  const byListing = workspaces.find((ws) => ws.listingId && ws.listingId === app.listingId);
  if (byListing) return byListing;
  return workspaces.find((ws) => ws.slug === app.slug) ?? null;
}

export function isWorkspaceLocallyLinked(
  workspace: DeveloperAppWorkspaceStatus | null | undefined,
): boolean {
  return Boolean(workspace && workspace.linked && workspace.linkedBotIds.length > 0);
}

export function resolveDefaultCheckoutVersion(
  versions: ReadonlyArray<DeveloperAppVersionItem>,
): string | null {
  const withSource = versions.find((v) => v.artifacts.source.available);
  return withSource?.version ?? null;
}

export function buildStartSandboxInput(params: {
  readonly mode: SandboxEnvironmentMode;
  readonly inheritHostMcp: boolean;
  readonly autoSideload: boolean;
  readonly slug?: string | undefined;
  readonly label?: string | undefined;
  readonly profileId?: string | undefined;
}): StartSandboxEnvironmentInput {
  const trimmedSlug = params.slug?.trim();
  return {
    mode: params.mode,
    inheritHostMcp: params.inheritHostMcp,
    ...(params.profileId?.trim() ? { profileId: params.profileId.trim() } : {}),
    ...(params.label?.trim() ? { label: params.label.trim() } : {}),
    ...(params.autoSideload && trimmedSlug ? { autoSideloadSlug: trimmedSlug } : {}),
  };
}

export function sandboxModeLabel(
  mode: SandboxEnvironmentMode | null | undefined,
  locale: "zh" | "en",
): string {
  if (mode === "fresh") return locale === "zh" ? "全新模式" : "Fresh";
  return locale === "zh" ? "复用模式" : "Persistent";
}

export function sandboxStatusLabel(status: SandboxEnvironmentStatus, locale: "zh" | "en"): string {
  if (locale === "zh") {
    switch (status) {
      case "running":
        return "运行中";
      case "starting":
        return "启动中";
      case "error":
        return "异常";
      default:
        return "已停止";
    }
  }
  switch (status) {
    case "running":
      return "Running";
    case "starting":
      return "Starting";
    case "error":
      return "Error";
    default:
      return "Stopped";
  }
}
