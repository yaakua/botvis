import { describe, expect, it } from "vite-plus/test";
import {
  APP_ERROR_CATEGORIES,
  APP_ERROR_CODES,
  APP_ERROR_COMPONENTS,
  APP_ERROR_SOURCES,
  APP_EVENT_KINDS,
  APP_EVENT_OUTCOMES,
  APP_ISSUE_SEVERITIES,
  APP_ISSUE_STATUSES,
  APP_LIFECYCLE_OPERATIONS,
  APP_READINESS_STATES,
  APP_RUN_TRIGGERS,
  BOTVIS_HTTP_ROUTES,
  CONTROLLED_DEPENDENCY_NAMES,
  DEV_CENTER_MAX_EVENT_BATCH_SIZE,
  DEV_CENTER_MAX_LOG_TAIL_BYTES,
  DEV_CENTER_MAX_LOG_TAIL_LINES,
  DEV_CENTER_MAX_REQUEST_BYTES,
  DEV_CENTER_MAX_USER_NOTE_CHARS,
  DEV_CENTER_MIN_SAMPLE_INSTANCES,
  DEV_CENTER_PROTOCOL_VERSION,
} from "@botvis/contracts";

describe("botvis-contracts developer-center v1 constants & routes", () => {
  it("matches frozen v1 protocol limits and controlled enums", () => {
    expect(DEV_CENTER_PROTOCOL_VERSION).toBe(1);
    expect(DEV_CENTER_MAX_EVENT_BATCH_SIZE).toBe(50);
    expect(DEV_CENTER_MAX_REQUEST_BYTES).toBe(65_536);
    expect(DEV_CENTER_MAX_LOG_TAIL_BYTES).toBe(16_384);
    expect(DEV_CENTER_MAX_LOG_TAIL_LINES).toBe(80);
    expect(DEV_CENTER_MAX_USER_NOTE_CHARS).toBe(500);
    expect(DEV_CENTER_MIN_SAMPLE_INSTANCES).toBe(5);
    expect(APP_EVENT_KINDS).toEqual([
      "instance_observed",
      "lifecycle_result",
      "readiness_changed",
      "run_result",
      "system_start_result",
    ]);
    expect(APP_LIFECYCLE_OPERATIONS).toEqual(["install", "update", "rollback", "uninstall"]);
    expect(APP_EVENT_OUTCOMES).toEqual(["ok", "failed", "cancelled", "blocked"]);
    expect(APP_READINESS_STATES).toContain("waiting_login");
    expect(APP_RUN_TRIGGERS).toEqual(["interactive", "schedule", "webhook"]);
    expect(APP_ERROR_SOURCES).toContain("managed_system");
    expect(APP_ERROR_COMPONENTS).toContain("dependency");
    expect(APP_ERROR_CATEGORIES).toContain("action_required");
    expect(APP_ERROR_CODES).toContain("DEPENDENCY_MISSING");
    expect(APP_ISSUE_SEVERITIES).toEqual(["critical", "error", "warning", "info"]);
    expect(APP_ISSUE_STATUSES).toEqual(["open", "investigating", "resolved", "ignored"]);
    expect(CONTROLLED_DEPENDENCY_NAMES).toContain("ffmpeg");
  });

  it("registers all local developer-center HTTP routes under /api/extensions/botvis.core", () => {
    const routes = [
      BOTVIS_HTTP_ROUTES.botStorePrivacy,
      BOTVIS_HTTP_ROUTES.botStorePrivacyByListing,
      BOTVIS_HTTP_ROUTES.botStoreIncidentsResolve,
      BOTVIS_HTTP_ROUTES.botStoreDiagnosticsPreview,
      BOTVIS_HTTP_ROUTES.botStoreDiagnosticsConfirm,
      BOTVIS_HTTP_ROUTES.botStoreDiagnosticsPreviewById,
      BOTVIS_HTTP_ROUTES.botStoreReports,
      BOTVIS_HTTP_ROUTES.botStoreReportByRef,
      BOTVIS_HTTP_ROUTES.botStoreDeveloperOverview,
      BOTVIS_HTTP_ROUTES.botStoreDeveloperAppAnalytics,
      BOTVIS_HTTP_ROUTES.botStoreDeveloperAppIssues,
      BOTVIS_HTTP_ROUTES.botStoreDeveloperAppIssueDetail,
      BOTVIS_HTTP_ROUTES.botStoreDeveloperAppIssueReportSample,
    ];
    for (const route of routes) {
      expect(route.startsWith("/api/extensions/botvis.core/bot-store/")).toBe(true);
    }
  });
});
