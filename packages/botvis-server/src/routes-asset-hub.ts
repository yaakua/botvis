// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  BOTVIS_HTTP_ROUTES,
  type AssetHubAssetCategory,
  type AssetHubAssetStatus,
  type AssetHubMediaType,
  type AssetHubPackageAssetRole,
  type AssetHubPackageStatus,
  type AssetHubProjectType,
  type AssetHubReviewDecision,
  type AssetHubScope,
  type UpdateLocalAssetHubSettingsInput,
} from "@botvis/contracts";
import { inferMimeType } from "@botvis/execution";
import type { HttpRouteContribution } from "../../../apps/server/src/extensionApi.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import { assertBotFileAccessAllowed } from "./botPackProtection.ts";
import { defineBotvisRoute, jsonResponse, requireParam } from "./httpHelpers.ts";
import { serveMediaFileResponse } from "./mediaResponse.ts";

function getMediaKeyFromPath(rawUrl: string): string {
  const withoutQuery = rawUrl.split("?")[0] ?? "";
  const marker = "/asset-hub/media/";
  const idx = withoutQuery.indexOf(marker);
  if (idx === -1) return "";
  return withoutQuery
    .slice(idx + marker.length)
    .split("/")
    .map((seg) => decodeURIComponent(seg))
    .join("/");
}

export const BOTVIS_ASSET_HUB_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  defineBotvisRoute("data-hub.execute", "POST", BOTVIS_HTTP_ROUTES.dataHub, (ctx) => {
    const body = ctx.readBody();
    return jsonResponse(ctx.cp.assetHub.executeData(body.action, body.input ?? {}));
  }),
  defineBotvisRoute("asset-hub.status", "GET", BOTVIS_HTTP_ROUTES.assetHubStatus, ({ cp }) => {
    return jsonResponse({ status: cp.assetHub.getStatus() });
  }),

  defineBotvisRoute(
    "asset-hub.settings.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.assetHubSettings,
    async (ctx) => {
      const body = ctx.readBody() as UpdateLocalAssetHubSettingsInput;
      const status = await ctx.cp.assetHub.updateSettings(body);
      ctx.cp.publishDomainEvent("system", "asset-hub", "asset_hub.settings_updated", {
        enabled: status.enabled,
        effectiveStorageDir: status.effectiveStorageDir,
      });
      return jsonResponse({ status });
    },
  ),

  defineBotvisRoute(
    "asset-hub.platforms.list",
    "GET",
    BOTVIS_HTTP_ROUTES.assetHubPlatforms,
    ({ cp, query }) => {
      const store = cp.assetHub.requireStore();
      const onlyActive = query.get("includeInactive") !== "true";
      return jsonResponse({ platforms: store.listPlatforms({ onlyActive }) });
    },
  ),

  defineBotvisRoute(
    "asset-hub.projects.list",
    "GET",
    BOTVIS_HTTP_ROUTES.assetHubProjects,
    ({ cp, query }) => {
      const store = cp.assetHub.requireStore();
      const includeInactive = query.get("includeInactive") === "true";
      const q = query.get("query") || undefined;
      return jsonResponse({ projects: store.listProjects({ includeInactive, query: q }) });
    },
  ),

  defineBotvisRoute(
    "asset-hub.projects.create",
    "POST",
    BOTVIS_HTTP_ROUTES.assetHubProjects,
    (ctx) => {
      const store = ctx.cp.assetHub.requireStore();
      const body = ctx.readBody<{
        name?: string;
        slug?: string;
        project_type?: AssetHubProjectType;
        category?: string | null;
        description?: string | null;
        logo_url?: string | null;
        botvis_project_id?: string | null;
        brand_spec?: Record<string, unknown>;
      }>();
      if (!body.name?.trim()) {
        throw new ValidationError("Field 'name' is required");
      }
      const project = store.createProject({
        name: body.name,
        slug: body.slug,
        project_type: body.project_type,
        category: body.category,
        description: body.description,
        logo_url: body.logo_url,
        botvis_project_id: body.botvis_project_id,
        brand_spec: body.brand_spec,
      });
      return jsonResponse({ project }, 201);
    },
  ),

  defineBotvisRoute(
    "asset-hub.projects.sync-botvis",
    "POST",
    BOTVIS_HTTP_ROUTES.assetHubProjectSync,
    ({ cp }) => {
      const store = cp.assetHub.requireStore();
      const botvisProjects = cp.store.listProjects().filter((p) => p.status === "active");
      const created: ReturnType<typeof store.listProjects> = [];
      for (const bp of botvisProjects) {
        if (store.getProject(bp.id)) continue;
        const proj = store.createProject({
          name: bp.name,
          project_type: "other",
          description: bp.realPath,
          botvis_project_id: bp.id,
        });
        created.push(proj);
      }
      return jsonResponse({
        createdCount: created.length,
        projects: store.listProjects({ includeInactive: true }),
      });
    },
  ),

  defineBotvisRoute(
    "asset-hub.projects.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.assetHubProjectById,
    (ctx) => {
      const store = ctx.cp.assetHub.requireStore();
      const projectId = requireParam(ctx.params, "projectId");
      const body = ctx.readBody<{
        name?: string;
        slug?: string;
        project_type?: AssetHubProjectType;
        category?: string | null;
        description?: string | null;
        logo_url?: string | null;
        brand_spec?: Record<string, unknown>;
        is_active?: boolean;
      }>();
      const project = store.updateProject(projectId, body);
      if (!project) throw new NotFoundError(`Project "${projectId}" not found`);
      return jsonResponse({ project });
    },
  ),

  defineBotvisRoute(
    "asset-hub.projects.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.assetHubProjectById,
    (ctx) => {
      const store = ctx.cp.assetHub.requireStore();
      const projectId = requireParam(ctx.params, "projectId");
      const deleted = store.deleteProject(projectId);
      if (!deleted) throw new NotFoundError(`Project "${projectId}" not found`);
      return jsonResponse({ ok: true, deletedId: projectId });
    },
  ),

  defineBotvisRoute(
    "asset-hub.assets.list",
    "GET",
    BOTVIS_HTTP_ROUTES.assetHubAssets,
    ({ cp, query }) => {
      const store = cp.assetHub.requireStore();
      const scopeParam = query.get("scope");
      const scope =
        scopeParam === "project" || scopeParam === "public" || scopeParam === "all"
          ? scopeParam
          : "all";
      const assets = store.listAssets({
        project_id: query.get("projectId") || undefined,
        scope,
        media_type: (query.get("mediaType") as AssetHubMediaType | null) || undefined,
        asset_category: (query.get("category") as AssetHubAssetCategory | null) || undefined,
        status: (query.get("status") as AssetHubAssetStatus | null) || undefined,
        query: query.get("query") || undefined,
        limit: query.get("limit") ? Number(query.get("limit")) : 100,
        offset: query.get("offset") ? Number(query.get("offset")) : 0,
      });
      return jsonResponse({ assets });
    },
  ),

  defineBotvisRoute("asset-hub.assets.create", "POST", BOTVIS_HTTP_ROUTES.assetHubAssets, (ctx) => {
    const store = ctx.cp.assetHub.requireStore();
    const body = ctx.readBody<{
      project_id?: string | null;
      scope?: AssetHubScope;
      title?: string;
      description?: string | null;
      asset_category?: AssetHubAssetCategory;
      production_role?: string;
      media_type?: AssetHubMediaType;
      mime_type?: string | null;
      original_filename?: string | null;
      source_file_path?: string;
      content_base64?: string;
      content_text?: string;
      tags?: string[];
      status?: AssetHubAssetStatus;
      is_public_shared?: boolean;
      origin_type?: string;
      metadata?: Record<string, unknown>;
    }>();
    const title = body.title?.trim() || body.original_filename?.trim() || "";
    if (!title) throw new ValidationError("Field 'title' is required");
    const asset = store.saveAsset({
      project_id: body.project_id ?? null,
      scope: body.scope,
      title,
      description: body.description ?? null,
      asset_category: body.asset_category,
      production_role: body.production_role,
      media_type: body.media_type,
      mime_type: body.mime_type ?? null,
      original_filename: body.original_filename ?? null,
      source_file_path: body.source_file_path,
      content_base64: body.content_base64,
      content_text: body.content_text,
      tags: body.tags,
      status: body.status,
      is_public_shared: body.is_public_shared,
      origin_type: body.origin_type,
      metadata: body.metadata,
    });
    return jsonResponse({ asset }, 201);
  }),

  defineBotvisRoute(
    "asset-hub.assets.import-path",
    "POST",
    BOTVIS_HTTP_ROUTES.assetHubAssetImportPath,
    (ctx) => {
      const store = ctx.cp.assetHub.requireStore();
      const body = ctx.readBody<{
        source_file_path?: string;
        project_id?: string | null;
        scope?: AssetHubScope;
        title?: string;
        asset_category?: AssetHubAssetCategory;
        tags?: string[];
      }>();
      if (!body.source_file_path?.trim()) {
        throw new ValidationError("Field 'source_file_path' is required");
      }
      assertBotFileAccessAllowed(ctx.cp, null, body.source_file_path.trim());
      const asset = store.saveAsset({
        source_file_path: body.source_file_path.trim(),
        project_id: body.project_id ?? null,
        scope: body.scope,
        title: body.title?.trim() || NodePath.basename(body.source_file_path.trim()),
        asset_category: body.asset_category,
        tags: body.tags,
      });
      return jsonResponse({ asset }, 201);
    },
  ),

  defineBotvisRoute(
    "asset-hub.assets.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.assetHubAssetById,
    (ctx) => {
      const store = ctx.cp.assetHub.requireStore();
      const assetId = requireParam(ctx.params, "assetId");
      const body = ctx.readBody<{
        project_id?: string | null;
        scope?: AssetHubScope;
        title?: string;
        description?: string | null;
        asset_category?: AssetHubAssetCategory;
        tags?: string[];
        status?: AssetHubAssetStatus;
        is_public_shared?: boolean;
      }>();
      const asset = store.updateAsset(assetId, body);
      if (!asset) throw new NotFoundError(`Asset "${assetId}" not found`);
      return jsonResponse({ asset });
    },
  ),

  defineBotvisRoute(
    "asset-hub.assets.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.assetHubAssetById,
    (ctx) => {
      const store = ctx.cp.assetHub.requireStore();
      const assetId = requireParam(ctx.params, "assetId");
      const deleted = store.deleteAsset(assetId);
      if (!deleted) throw new NotFoundError(`Asset "${assetId}" not found`);
      return jsonResponse({ ok: true, deletedId: assetId });
    },
  ),

  defineBotvisRoute(
    "asset-hub.packages.list",
    "GET",
    BOTVIS_HTTP_ROUTES.assetHubPackages,
    ({ cp, query }) => {
      const store = cp.assetHub.requireStore();
      const packages = store.listPackages({
        project_id: query.get("projectId") || undefined,
        platform: query.get("platform") || undefined,
        status: query.get("status") || undefined,
        query: query.get("query") || undefined,
        limit: query.get("limit") ? Number(query.get("limit")) : 100,
        offset: query.get("offset") ? Number(query.get("offset")) : 0,
      });
      return jsonResponse({ packages });
    },
  ),

  defineBotvisRoute(
    "asset-hub.packages.detail",
    "GET",
    BOTVIS_HTTP_ROUTES.assetHubPackageById,
    (ctx) => {
      const store = ctx.cp.assetHub.requireStore();
      const packageId = requireParam(ctx.params, "packageId");
      const pkg = store.getPackage(packageId);
      if (!pkg) throw new NotFoundError(`Content package "${packageId}" not found`);
      return jsonResponse({ package: pkg });
    },
  ),

  defineBotvisRoute(
    "asset-hub.packages.create",
    "POST",
    BOTVIS_HTTP_ROUTES.assetHubPackages,
    (ctx) => {
      const store = ctx.cp.assetHub.requireStore();
      const body = ctx.readBody<{
        project_id?: string;
        platform?: string;
        target_platforms?: string[];
        title?: string | null;
        body_text?: string;
        first_comment?: string | null;
        hashtags?: string[];
        platform_meta?: Record<string, unknown>;
        status?: AssetHubPackageStatus;
        attached_assets?: Array<{
          asset_id: string;
          role_in_package?: AssetHubPackageAssetRole;
          sort_order?: number;
        }>;
      }>();
      const projectId = body.project_id?.trim() || store.ensureDefaultProject().id;
      const pkg = store.createPackage({
        project_id: projectId,
        platform: body.platform || "xiaohongshu",
        target_platforms: body.target_platforms,
        title: body.title ?? null,
        body_text: body.body_text ?? "",
        first_comment: body.first_comment ?? null,
        hashtags: body.hashtags,
        platform_meta: body.platform_meta,
        status: body.status ?? "approved",
        attached_assets: body.attached_assets,
      });
      return jsonResponse({ package: pkg }, 201);
    },
  ),

  defineBotvisRoute(
    "asset-hub.packages.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.assetHubPackageById,
    (ctx) => {
      const store = ctx.cp.assetHub.requireStore();
      const packageId = requireParam(ctx.params, "packageId");
      const body = ctx.readBody<{
        project_id?: string;
        platform?: string;
        target_platforms?: string[];
        title?: string | null;
        body_text?: string;
        first_comment?: string | null;
        hashtags?: string[];
        platform_meta?: Record<string, unknown>;
        status?: AssetHubPackageStatus;
        review_feedback?: string | null;
        attached_assets?: Array<{
          asset_id: string;
          role_in_package?: AssetHubPackageAssetRole;
          sort_order?: number;
        }>;
      }>();
      const pkg = store.updatePackage(packageId, body);
      if (!pkg) throw new NotFoundError(`Content package "${packageId}" not found`);
      return jsonResponse({ package: pkg });
    },
  ),

  defineBotvisRoute(
    "asset-hub.packages.review",
    "POST",
    BOTVIS_HTTP_ROUTES.assetHubPackageReview,
    (ctx) => {
      const store = ctx.cp.assetHub.requireStore();
      const packageId = requireParam(ctx.params, "packageId");
      const body = ctx.readBody<{ decision?: AssetHubReviewDecision; feedback?: string }>();
      if (!body.decision || !["approve", "revision_requested", "reject"].includes(body.decision)) {
        throw new ValidationError(
          "Field 'decision' must be approve, revision_requested, or reject",
        );
      }
      const receipt = store.reviewPackage(packageId, body.decision, body.feedback ?? "");
      return jsonResponse(receipt);
    },
  ),

  defineBotvisRoute(
    "asset-hub.packages.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.assetHubPackageById,
    (ctx) => {
      const store = ctx.cp.assetHub.requireStore();
      const packageId = requireParam(ctx.params, "packageId");
      const deleted = store.deletePackage(packageId);
      if (!deleted) throw new NotFoundError(`Content package "${packageId}" not found`);
      return jsonResponse({ ok: true, deletedId: packageId });
    },
  ),

  defineBotvisRoute(
    "asset-hub.publish-records.create",
    "POST",
    BOTVIS_HTTP_ROUTES.assetHubPublishRecords,
    (ctx) => {
      const store = ctx.cp.assetHub.requireStore();
      const body = ctx.readBody<{
        package_id?: string;
        platform?: string;
        post_url?: string | null;
        published_at?: string;
        status?: "published" | "failed" | "captcha_blocked";
      }>();
      if (!body.package_id) throw new ValidationError("Field 'package_id' is required");
      const publish_record = store.createPublishRecord({
        package_id: body.package_id,
        platform: body.platform,
        post_url: body.post_url ?? null,
        published_at: body.published_at,
        status: body.status,
      });
      return jsonResponse({ publish_record }, 201);
    },
  ),

  defineBotvisRoute(
    "asset-hub.publish-records.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.assetHubPublishRecordById,
    (ctx) => {
      const store = ctx.cp.assetHub.requireStore();
      const recordId = requireParam(ctx.params, "recordId");
      const deleted = store.deletePublishRecord(recordId);
      if (!deleted) throw new NotFoundError(`Publish record "${recordId}" not found`);
      return jsonResponse({ ok: true, deletedId: recordId });
    },
  ),

  defineBotvisRoute(
    "asset-hub.media.get",
    "GET",
    BOTVIS_HTTP_ROUTES.assetHubMedia,
    ({ cp, request }) => {
      const store = cp.assetHub.requireStore();
      const key = getMediaKeyFromPath(request.url);
      const filePath = store.resolveMediaFilePath(key);
      if (!filePath || !NodeFS.existsSync(filePath)) {
        throw new NotFoundError("Media file not found");
      }
      const mimeType = inferMimeType(NodePath.basename(filePath));
      return serveMediaFileResponse(filePath, {
        request,
        mimeType,
      });
    },
  ),
];
