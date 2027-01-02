import {
  BOTVIS_HTTP_ROUTES,
  type DeveloperWorkspaceCheckoutInput,
  type DeveloperWorkspaceRelinkInput,
  type DeveloperWorkspaceSyncInput,
  type InstallLocalDevAppInput,
} from "@botvis/contracts";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
} from "@t3tools/contracts";
import type { AppSourceWorkspaceService } from "./appSourceWorkspace.ts";
import { ValidationError } from "./errors.ts";
import {
  defineBotvisRoute,
  jsonResponse,
  requireParam,
  type BotvisRequestContext,
} from "./httpHelpers.ts";
import { installLocalDevApp, uninstallLocalDevApp } from "./localDevAppInstaller.ts";

type WithAppSourceWorkspace = {
  readonly appSourceWorkspace?: AppSourceWorkspaceService | undefined;
};

function requireAppSourceWorkspace(cp: BotvisRequestContext["cp"]): AppSourceWorkspaceService {
  const service = (cp as WithAppSourceWorkspace).appSourceWorkspace;
  if (!service) {
    throw new ValidationError("Developer source workspace service is not initialized");
  }
  return service;
}

export const BOTVIS_DEVELOPER_WORKSPACE_ROUTES = [
  defineBotvisRoute(
    "bot-store.developer.app.versions",
    "GET",
    BOTVIS_HTTP_ROUTES.botStoreDeveloperAppVersions,
    async ({ cp, params }) => {
      const listingId = requireParam(params, "listingId");
      const service = requireAppSourceWorkspace(cp);
      const data = await service.listDeveloperAppVersions(listingId);
      return jsonResponse(data, 200);
    },
    {
      requiredScopes: [AuthOrchestrationReadScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.workspaces.list",
    "GET",
    BOTVIS_HTTP_ROUTES.developerWorkspaces,
    async ({ cp }) => {
      const service = requireAppSourceWorkspace(cp);
      return jsonResponse({ workspaces: await service.listWorkspaces() }, 200);
    },
    {
      requiredScopes: [AuthOrchestrationReadScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.workspaces.get",
    "GET",
    BOTVIS_HTTP_ROUTES.developerWorkspaceBySlug,
    async ({ cp, params }) => {
      const slug = requireParam(params, "slug");
      const service = requireAppSourceWorkspace(cp);
      return jsonResponse({ workspace: await service.getWorkspace(slug) }, 200);
    },
    {
      requiredScopes: [AuthOrchestrationReadScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.workspaces.sync",
    "POST",
    BOTVIS_HTTP_ROUTES.developerWorkspaceSync,
    async (ctx) => {
      const slug = requireParam(ctx.params, "slug");
      const rawBody = ctx.readBody<Record<string, unknown>>();
      const body: DeveloperWorkspaceSyncInput = {
        commitMessage:
          typeof rawBody.commitMessage === "string" ? rawBody.commitMessage : undefined,
        tagVersion: typeof rawBody.tagVersion === "string" ? rawBody.tagVersion : undefined,
        botIds: Array.isArray(rawBody.botIds) ? rawBody.botIds.map((id) => String(id)) : undefined,
        listingId: typeof rawBody.listingId === "string" ? rawBody.listingId : undefined,
      };
      const service = requireAppSourceWorkspace(ctx.cp);
      const result = await service.syncWorkspace(slug, body);
      return jsonResponse(result, 200);
    },
    {
      requiredScopes: [AuthProvidersManageScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.workspaces.relink",
    "POST",
    BOTVIS_HTTP_ROUTES.developerWorkspaceRelink,
    async (ctx) => {
      const slug = requireParam(ctx.params, "slug");
      const body = ctx.readBody<Partial<DeveloperWorkspaceRelinkInput>>();
      if (!body.listingId?.trim()) {
        throw new ValidationError("Field 'listingId' is required");
      }
      if (!Array.isArray(body.botIds) || body.botIds.length === 0) {
        throw new ValidationError("Field 'botIds' must be a non-empty array");
      }
      const service = requireAppSourceWorkspace(ctx.cp);
      const result = await service.relinkLocalBots({
        listingId: body.listingId.trim(),
        slug,
        botIds: body.botIds,
      });
      return jsonResponse(result, 200);
    },
    {
      requiredScopes: [AuthProvidersManageScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.workspaces.checkout",
    "POST",
    BOTVIS_HTTP_ROUTES.developerWorkspaceCheckout,
    async (ctx) => {
      const slug = requireParam(ctx.params, "slug");
      const body = ctx.readBody<Partial<DeveloperWorkspaceCheckoutInput>>();
      if (!body.listingId?.trim()) {
        throw new ValidationError("Field 'listingId' is required");
      }
      const service = requireAppSourceWorkspace(ctx.cp);
      const result = await service.checkoutFromCloud({
        listingId: body.listingId.trim(),
        slug,
        gitRef: typeof body.gitRef === "string" ? body.gitRef : undefined,
        version:
          typeof body.version === "string" && body.version.trim() ? body.version.trim() : undefined,
      });
      return jsonResponse(result, 200);
    },
    {
      requiredScopes: [AuthProvidersManageScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.workspaces.bundle-preview",
    "POST",
    BOTVIS_HTTP_ROUTES.developerWorkspaceBundlePreview,
    (ctx) => {
      const slug = requireParam(ctx.params, "slug");
      const body = ctx.readBody<{ version?: string }>();
      const service = requireAppSourceWorkspace(ctx.cp);
      const preview = service.previewBundles(
        slug,
        typeof body.version === "string" && body.version.trim() ? body.version.trim() : undefined,
      );
      return jsonResponse({ preview }, 200);
    },
    {
      requiredScopes: [AuthOrchestrationReadScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.workspaces.retry-artifacts",
    "POST",
    BOTVIS_HTTP_ROUTES.developerWorkspaceRetryArtifacts,
    async (ctx) => {
      const slug = requireParam(ctx.params, "slug");
      const service = requireAppSourceWorkspace(ctx.cp);
      const result = await service.retryPendingArtifacts(slug);
      return jsonResponse(result, result.ok ? 200 : 409);
    },
    {
      requiredScopes: [AuthProvidersManageScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.workspaces.install-dev",
    "POST",
    BOTVIS_HTTP_ROUTES.developerWorkspaceInstallDev,
    async (ctx) => {
      const slug = requireParam(ctx.params, "slug");
      const rawBody = ctx.readBody<Partial<InstallLocalDevAppInput>>();
      const input: InstallLocalDevAppInput = {
        ...(Array.isArray(rawBody.botIds)
          ? { botIds: rawBody.botIds.map((id) => String(id)) }
          : {}),
        ...(typeof rawBody.versionLabel === "string" && rawBody.versionLabel.trim()
          ? { versionLabel: rawBody.versionLabel.trim() }
          : {}),
        ...(typeof rawBody.autoStartSystems === "boolean"
          ? { autoStartSystems: rawBody.autoStartSystems }
          : {}),
      };
      const result = await installLocalDevApp(ctx.cp, slug, input);
      return jsonResponse(result, 200);
    },
    {
      requiredScopes: [AuthOrchestrationOperateScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.workspaces.uninstall-dev",
    "DELETE",
    BOTVIS_HTTP_ROUTES.developerWorkspaceInstallDev,
    async (ctx) => {
      const slug = requireParam(ctx.params, "slug");
      const result = await uninstallLocalDevApp(ctx.cp, slug);
      return jsonResponse(result, 200);
    },
    {
      requiredScopes: [AuthOrchestrationOperateScope],
      requireDeveloperAccountAuthority: true,
    },
  ),
];
