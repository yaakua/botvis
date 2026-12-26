import type {
  AppAnalyticsRange,
  AppErrorCode,
  AppErrorSource,
  AppIssueSeverity,
  AppIssueStatus,
  DeveloperAppOverviewItem,
  DeveloperIssueSummary,
} from "@botvis/contracts";
import {
  formatMetricPercent,
  formatMetricRatio,
  getAvailableIssueTransitions,
  getControlledIssueTitle,
  getControlledSourceLabel,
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
  formatMetricPercent,
  formatMetricRatio,
  getAvailableIssueTransitions,
  getControlledSourceLabel,
};

export function failureCodeLabel(code: AppErrorCode, locale: "zh" | "en"): string {
  return getControlledIssueTitle(code, "mcp_tool", "runtime", locale).replace(
    /^[^：:]+[：:]\s*/u,
    "",
  );
}
