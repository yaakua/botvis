import { describe, expect, it } from "vite-plus/test";
import {
  canAccessDeveloperCenter,
  formatMetricPercent,
  formatMetricRatio,
  getAvailableIssueTransitions,
  getControlledIssueTitle,
  resolveReceiptDisplayStatus,
} from "./index.ts";

describe("client-runtime developer-center helpers", () => {
  it("formats ratios with null zero denominators", () => {
    expect(formatMetricRatio({ numerator: 0, denominator: 0, ratio: null }, "暂无数据")).toBe(
      "暂无数据",
    );
    expect(formatMetricRatio({ numerator: 3, denominator: 4, ratio: 0.75 }, "No data")).toBe(
      "75.0% (3/4)",
    );
    expect(formatMetricPercent({ numerator: 1, denominator: 2, ratio: 0.5 }, "-")).toBe("50.0%");
  });

  it("maps controlled issue titles and valid transitions", () => {
    expect(getControlledIssueTitle("DEPENDENCY_MISSING", "mcp_tool", "dependency", "zh")).toBe(
      "工具：缺少运行依赖",
    );
    expect(
      getControlledIssueTitle("SYSTEM_CRASH_EXIT", "managed_system", "managed_system", "en"),
    ).toBe("System: Managed system exited unexpectedly");
    expect(getAvailableIssueTransitions("open")).toEqual(["investigating", "resolved", "ignored"]);
    expect(getAvailableIssueTransitions("resolved")).toEqual(["open"]);
  });

  it("distinguishes receipt reverse states", () => {
    const base = {
      status: "open" as const,
      resolvedVersion: null,
      latestStoreVersion: "1.1.0",
      detailExpired: false,
      receiptExpiresAt: "2027-03-01T00:00:00Z",
      withdrawnAt: null,
      syncError: null,
    };
    const now = Date.parse("2026-12-26T00:00:00Z");
    expect(resolveReceiptDisplayStatus(base, now)).toBe("submitted");
    expect(resolveReceiptDisplayStatus({ ...base, withdrawnAt: "2026-12-25T00:00:00Z" }, now)).toBe(
      "withdrawn",
    );
    expect(
      resolveReceiptDisplayStatus({ ...base, receiptExpiresAt: "2026-12-25T00:00:00Z" }, now),
    ).toBe("receipt_expired");
    expect(resolveReceiptDisplayStatus({ ...base, detailExpired: true }, now)).toBe(
      "detail_expired",
    );
    expect(resolveReceiptDisplayStatus({ ...base, syncError: "network" }, now)).toBe("sync_error");
    expect(
      resolveReceiptDisplayStatus({ ...base, status: "resolved", resolvedVersion: "1.1.0" }, now),
    ).toBe("resolved_update_available");
  });

  it("gates developer center access by account role or published links", () => {
    expect(canAccessDeveloperCenter(null, [])).toBe(false);
    expect(canAccessDeveloperCenter({ connected: false, role: "developer" }, [])).toBe(false);
    expect(canAccessDeveloperCenter({ connected: true, role: "user" }, [])).toBe(false);
    expect(canAccessDeveloperCenter({ connected: true, role: "developer" }, [])).toBe(true);
    expect(canAccessDeveloperCenter({ connected: true, role: "admin" }, [])).toBe(true);
    expect(
      canAccessDeveloperCenter({ connected: true, role: "user" }, [{ role: "published" }]),
    ).toBe(true);
  });
});
