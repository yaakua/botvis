import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_DEVELOPER_ISSUE_FILTERS,
  formatIssueHeadline,
  formatMetricRatio,
  issueStatusLabel,
  resetFiltersForAppSwitch,
  shouldShowSystemStartMetric,
} from "./developerCenter.logic.ts";

describe("developerCenter.logic", () => {
  it("resets filters on app switch and hides empty system start card", () => {
    expect(resetFiltersForAppSwitch()).toEqual(DEFAULT_DEVELOPER_ISSUE_FILTERS);
    expect(shouldShowSystemStartMetric({ hasManagedSystems: false, denominator: 0 })).toBe(false);
    expect(shouldShowSystemStartMetric({ hasManagedSystems: true, denominator: 0 })).toBe(true);
    expect(shouldShowSystemStartMetric({ hasManagedSystems: false, denominator: 2 })).toBe(true);
  });

  it("formats zero denominators, controlled titles, and status labels", () => {
    expect(formatMetricRatio({ numerator: 0, denominator: 0, ratio: null }, "暂无数据")).toBe(
      "暂无数据",
    );
    expect(
      formatIssueHeadline(
        { code: "SYSTEM_HEALTH_FAILED", source: "managed_system", component: "managed_system" },
        "zh",
      ),
    ).toBe("托管系统：托管系统健康检查失败");
    expect(issueStatusLabel("investigating", "zh")).toBe("排查中");
    expect(issueStatusLabel("resolved", "en")).toBe("Resolved");
  });
});
