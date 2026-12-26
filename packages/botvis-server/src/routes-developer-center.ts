import {
  BOTVIS_HTTP_ROUTES,
  type AppAnalyticsRange,
  type AppErrorSource,
  type AppIssueSeverity,
  type AppIssueStatus,
  type DeveloperIssuePatchInput,
} from "@botvis/contracts";
import {
  AuthDiagnosticsReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts";
import { HttpServerResponse } from "effect/http";
import { ValidationError } from "./errors.ts";
import { defineBotvisRoute, jsonResponse, requireParam } from "./httpHelpers.ts";

export const BOTVIS_DEVELOPER_CENTER_ROUTES = [
  defineBotvisRoute(
    "bot-store.privacy.get",
    "GET",
    BOTVIS_HTTP_ROUTES.botStorePrivacy,
    async ({ cp }) => {
      const state = await cp.appTelemetry.getPrivacyState();
      return jsonResponse(state, 200);
    },
    { requiredScopes: [AuthOrchestrationReadScope] },
  ),

  defineBotvisRoute(
    "bot-store.privacy.patch",
    "PATCH",
    BOTVIS_HTTP_ROUTES.botStorePrivacyByListing,
    async (ctx) => {
      const listingId = requireParam(ctx.params, "listingId");
      const body = ctx.readBody<{
        enabled?: boolean;
        expectedConsentEpoch?: number;
      }>();
      if (typeof body.enabled !== "boolean") {
        throw new ValidationError("Field 'enabled' must be a boolean");
      }
      const state = await ctx.cp.appTelemetry.setListingConsent(listingId, {
        enabled: body.enabled,
        expectedConsentEpoch:
          typeof body.expectedConsentEpoch === "number" ? body.expectedConsentEpoch : undefined,
      });
      return jsonResponse(state, 200);
    },
    { requiredScopes: [AuthSettingsWriteScope] },
  ),

  defineBotvisRoute(
    "bot-store.incidents.resolve",
    "GET",
    BOTVIS_HTTP_ROUTES.botStoreIncidentsResolve,
    ({ cp, query }) => {
      const summary = cp.appDiagnostics.resolveIncident({
        incidentRef: query.get("incidentRef"),
        threadId: query.get("threadId"),
        systemId: query.get("systemId"),
        packInstanceId: query.get("packInstanceId"),
        listingId: query.get("listingId"),
      });
      return jsonResponse({ incident: summary }, 200);
    },
    { requiredScopes: [AuthOrchestrationReadScope] },
  ),

  defineBotvisRoute(
    "bot-store.diagnostics.preview",
    "POST",
    BOTVIS_HTTP_ROUTES.botStoreDiagnosticsPreview,
    async (ctx) => {
      const body = ctx.readBody<{
        incidentRef?: string;
        includeLogs?: boolean;
        includeDependencies?: boolean;
        userNote?: string;
      }>();
      if (!body.incidentRef?.trim()) {
        throw new ValidationError("Field 'incidentRef' is required");
      }
      const snapshot = await ctx.cp.appDiagnostics.createPreview({
        principalSubject: ctx.principalSubject,
        incidentRef: body.incidentRef.trim(),
        includeLogs: Boolean(body.includeLogs),
        includeDependencies: Boolean(body.includeDependencies),
        userNote: typeof body.userNote === "string" ? body.userNote : "",
      });
      return jsonResponse({ snapshot }, 200);
    },
    { requiredScopes: [AuthOrchestrationReadScope] },
  ),

  defineBotvisRoute(
    "bot-store.diagnostics.confirm",
    "POST",
    BOTVIS_HTTP_ROUTES.botStoreDiagnosticsConfirm,
    async (ctx) => {
      const body = ctx.readBody<{ snapshotId?: string }>();
      if (!body.snapshotId?.trim()) {
        throw new ValidationError("Field 'snapshotId' is required");
      }
      const receipt = await ctx.cp.appDiagnostics.confirmPreview({
        principalSubject: ctx.principalSubject,
        snapshotId: body.snapshotId.trim(),
      });
      return jsonResponse({ receipt }, 201);
    },
    { requiredScopes: [AuthOrchestrationOperateScope] },
  ),

  defineBotvisRoute(
    "bot-store.diagnostics.preview.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.botStoreDiagnosticsPreviewById,
    (ctx) => {
      const snapshotId = requireParam(ctx.params, "snapshotId");
      ctx.cp.appDiagnostics.cancelPreview(ctx.principalSubject, snapshotId);
      return HttpServerResponse.empty({ status: 204 });
    },
    { requiredScopes: [AuthOrchestrationReadScope] },
  ),

  defineBotvisRoute(
    "bot-store.reports.list",
    "GET",
    BOTVIS_HTTP_ROUTES.botStoreReports,
    ({ cp }) => {
      const receipts = cp.appDiagnostics.listReceipts();
      return jsonResponse({ receipts }, 200);
    },
    { requiredScopes: [AuthOrchestrationReadScope] },
  ),

  defineBotvisRoute(
    "bot-store.reports.get",
    "GET",
    BOTVIS_HTTP_ROUTES.botStoreReportByRef,
    async ({ cp, params }) => {
      const receiptRef = requireParam(params, "receiptRef");
      const receipt = await cp.appDiagnostics.refreshReceipt(receiptRef);
      return jsonResponse({ receipt }, 200);
    },
    { requiredScopes: [AuthOrchestrationReadScope] },
  ),

  defineBotvisRoute(
    "bot-store.reports.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.botStoreReportByRef,
    async ({ cp, params }) => {
      const receiptRef = requireParam(params, "receiptRef");
      const receipt = await cp.appDiagnostics.withdrawReceipt(receiptRef);
      return jsonResponse({ receipt }, 200);
    },
    { requiredScopes: [AuthOrchestrationOperateScope] },
  ),

  defineBotvisRoute(
    "bot-store.developer.overview",
    "GET",
    BOTVIS_HTTP_ROUTES.botStoreDeveloperOverview,
    async ({ cp, query }) => {
      const range = (query.get("range") || "30d") as AppAnalyticsRange;
      const data = await cp.appDiagnostics.getDeveloperOverview(range);
      return jsonResponse(data, 200);
    },
    {
      requiredScopes: [AuthOrchestrationReadScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "bot-store.developer.app.analytics",
    "GET",
    BOTVIS_HTTP_ROUTES.botStoreDeveloperAppAnalytics,
    async ({ cp, params, query }) => {
      const listingId = requireParam(params, "listingId");
      const range = (query.get("range") || "30d") as AppAnalyticsRange;
      const data = await cp.appDiagnostics.getDeveloperAppAnalytics(listingId, range);
      return jsonResponse(data, 200);
    },
    {
      requiredScopes: [AuthOrchestrationReadScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "bot-store.developer.app.issues.list",
    "GET",
    BOTVIS_HTTP_ROUTES.botStoreDeveloperAppIssues,
    async ({ cp, params, query }) => {
      const listingId = requireParam(params, "listingId");
      const limitRaw = query.get("limit");
      const data = await cp.appDiagnostics.listDeveloperAppIssues(listingId, {
        range: (query.get("range") as AppAnalyticsRange | null) ?? null,
        status: (query.get("status") as AppIssueStatus | null) ?? null,
        source: (query.get("source") as AppErrorSource | null) ?? null,
        severity: (query.get("severity") as AppIssueSeverity | null) ?? null,
        version: query.get("version"),
        cursor: query.get("cursor"),
        limit: limitRaw ? Number.parseInt(limitRaw, 10) : undefined,
      });
      return jsonResponse(data, 200);
    },
    {
      requiredScopes: [AuthOrchestrationReadScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "bot-store.developer.app.issue.detail",
    "GET",
    BOTVIS_HTTP_ROUTES.botStoreDeveloperAppIssueDetail,
    async ({ cp, params }) => {
      const listingId = requireParam(params, "listingId");
      const groupId = requireParam(params, "groupId");
      const data = await cp.appDiagnostics.getDeveloperAppIssueDetail(listingId, groupId);
      return jsonResponse(data, 200);
    },
    {
      requiredScopes: [AuthOrchestrationReadScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "bot-store.developer.app.issue.sample",
    "GET",
    BOTVIS_HTTP_ROUTES.botStoreDeveloperAppIssueReportSample,
    async ({ cp, params }) => {
      const listingId = requireParam(params, "listingId");
      const groupId = requireParam(params, "groupId");
      const reportId = requireParam(params, "reportId");
      const data = await cp.appDiagnostics.getDeveloperIssueReportSample(
        listingId,
        groupId,
        reportId,
      );
      return jsonResponse(data, 200, { "cache-control": "no-store, private" });
    },
    {
      requiredScopes: [AuthDiagnosticsReadScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "bot-store.developer.app.issue.patch",
    "PATCH",
    BOTVIS_HTTP_ROUTES.botStoreDeveloperAppIssueDetail,
    async (ctx) => {
      const listingId = requireParam(ctx.params, "listingId");
      const groupId = requireParam(ctx.params, "groupId");
      const body = ctx.readBody() as unknown as DeveloperIssuePatchInput;
      const data = await ctx.cp.appDiagnostics.updateDeveloperAppIssueStatus(
        listingId,
        groupId,
        body,
      );
      return jsonResponse(data, 200);
    },
    {
      requiredScopes: [AuthProvidersManageScope],
      requireDeveloperAccountAuthority: true,
    },
  ),
];
