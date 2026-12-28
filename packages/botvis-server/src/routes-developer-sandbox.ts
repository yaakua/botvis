import {
  BOTVIS_HTTP_ROUTES,
  type SideloadSandboxAppInput,
  type StartSandboxEnvironmentInput,
} from "@botvis/contracts";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import { ValidationError } from "./errors.ts";
import { defineBotvisRoute, getHeader, jsonResponse, requireParam } from "./httpHelpers.ts";
import {
  getRuntimeBannerInfo,
  getSandboxManagerForControlPlane,
  receiveSandboxSideload,
  type DevSideloadPayload,
} from "./sandboxManager.ts";

export const BOTVIS_DEVELOPER_SANDBOX_ROUTES = [
  defineBotvisRoute(
    "developer.sandboxes.list",
    "GET",
    BOTVIS_HTTP_ROUTES.developerSandboxes,
    ({ cp }) => {
      const manager = getSandboxManagerForControlPlane(cp);
      return jsonResponse({ sandboxes: manager.list() }, 200);
    },
    { requiredScopes: [AuthOrchestrationReadScope] },
  ),

  defineBotvisRoute(
    "developer.sandboxes.start",
    "POST",
    BOTVIS_HTTP_ROUTES.developerSandboxes,
    async (ctx) => {
      const body = ctx.readBody<Partial<StartSandboxEnvironmentInput>>();
      const mode = body.mode === "fresh" ? "fresh" : "persistent";
      const manager = getSandboxManagerForControlPlane(ctx.cp);
      const sandbox = await manager.start({
        mode,
        ...(typeof body.profileId === "string" ? { profileId: body.profileId } : {}),
        ...(typeof body.label === "string" ? { label: body.label } : {}),
        ...(typeof body.inheritHostMcp === "boolean"
          ? { inheritHostMcp: body.inheritHostMcp }
          : {}),
        ...(typeof body.autoSideloadSlug === "string"
          ? { autoSideloadSlug: body.autoSideloadSlug }
          : {}),
      });
      return jsonResponse({ sandbox }, 201);
    },
    {
      requiredScopes: [AuthOrchestrationOperateScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.sandboxes.get",
    "GET",
    BOTVIS_HTTP_ROUTES.developerSandboxById,
    ({ cp, params }) => {
      const sandboxId = requireParam(params, "sandboxId");
      const manager = getSandboxManagerForControlPlane(cp);
      const sandbox = manager.get(sandboxId);
      if (!sandbox) {
        return jsonResponse({ error: `Sandbox "${sandboxId}" not found`, code: "NOT_FOUND" }, 404);
      }
      return jsonResponse({ sandbox }, 200);
    },
    { requiredScopes: [AuthOrchestrationReadScope] },
  ),

  defineBotvisRoute(
    "developer.sandboxes.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.developerSandboxById,
    async ({ cp, params }) => {
      const sandboxId = requireParam(params, "sandboxId");
      const manager = getSandboxManagerForControlPlane(cp);
      const result = await manager.destroy(sandboxId);
      return jsonResponse(result, 200);
    },
    {
      requiredScopes: [AuthOrchestrationOperateScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.sandboxes.open-url",
    "POST",
    BOTVIS_HTTP_ROUTES.developerSandboxOpenUrl,
    async ({ cp, params }) => {
      const sandboxId = requireParam(params, "sandboxId");
      const manager = getSandboxManagerForControlPlane(cp);
      const issued = await manager.issueOpenUrl(sandboxId);
      return jsonResponse(issued, 200);
    },
    {
      requiredScopes: [AuthOrchestrationOperateScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.sandboxes.stop",
    "POST",
    BOTVIS_HTTP_ROUTES.developerSandboxStop,
    async ({ cp, params }) => {
      const sandboxId = requireParam(params, "sandboxId");
      const manager = getSandboxManagerForControlPlane(cp);
      const sandbox = await manager.stop(sandboxId);
      return jsonResponse({ sandbox }, 200);
    },
    {
      requiredScopes: [AuthOrchestrationOperateScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.sandboxes.reset",
    "POST",
    BOTVIS_HTTP_ROUTES.developerSandboxReset,
    async ({ cp, params }) => {
      const sandboxId = requireParam(params, "sandboxId");
      const manager = getSandboxManagerForControlPlane(cp);
      const sandbox = await manager.reset(sandboxId);
      return jsonResponse({ sandbox }, 200);
    },
    {
      requiredScopes: [AuthOrchestrationOperateScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  defineBotvisRoute(
    "developer.sandboxes.sideload",
    "POST",
    BOTVIS_HTTP_ROUTES.developerSandboxSideload,
    async (ctx) => {
      const sandboxId = requireParam(ctx.params, "sandboxId");
      const body = ctx.readBody<Partial<SideloadSandboxAppInput>>();
      if (!body.slug?.trim()) {
        throw new ValidationError("Field 'slug' is required.");
      }
      const manager = getSandboxManagerForControlPlane(ctx.cp);
      const result = await manager.sideloadDevApp(sandboxId, {
        slug: body.slug.trim(),
        ...(Array.isArray(body.botIds) ? { botIds: body.botIds } : {}),
        ...(typeof body.versionLabel === "string" ? { versionLabel: body.versionLabel } : {}),
      });
      return jsonResponse(result, 200);
    },
    {
      requiredScopes: [AuthOrchestrationOperateScope],
      requireDeveloperAccountAuthority: true,
    },
  ),

  // Host -> Sandbox loopback push authenticated strictly by BOTVIS_SANDBOX_ADMIN_TOKEN
  // (timingSafeEqual) inside receiveSandboxSideload; no session scope authOptions needed.
  defineBotvisRoute(
    "developer.sandboxes.receive-sideload",
    "POST",
    BOTVIS_HTTP_ROUTES.developerSandboxReceiveSideload,
    async (ctx) => {
      const body = ctx.readBody<Record<string, unknown>>();
      if (typeof body.slug !== "string" || !body.slug.trim() || !body.manifest) {
        throw new ValidationError("Fields 'slug' and 'manifest' are required.");
      }
      const result = await receiveSandboxSideload(ctx.cp, body as unknown as DevSideloadPayload, {
        sandboxToken: getHeader(ctx.request, "x-botvis-sandbox-token"),
        authorization: getHeader(ctx.request, "authorization"),
      });
      return jsonResponse(result, 200);
    },
  ),

  defineBotvisRoute(
    "developer.sandboxes.runtime-info",
    "GET",
    BOTVIS_HTTP_ROUTES.developerSandboxRuntimeInfo,
    ({ cp }) => {
      return jsonResponse(getRuntimeBannerInfo(cp.dataDirLayout.dataDir), 200);
    },
  ),
];
