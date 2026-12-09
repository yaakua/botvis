import { BOTVIS_HTTP_ROUTES, type ProjectKind, type ProjectStatus } from "@botvis/contracts";
import type { HttpRouteContribution } from "../../../apps/server/src/extensionApi.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import {
  defineBotvisRoute,
  jsonResponse,
  requireParam,
  runWithIdempotency,
} from "./httpHelpers.ts";

export const BOTVIS_DISCOVERY_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  defineBotvisRoute("discovery.root-groups.list", "GET", BOTVIS_HTTP_ROUTES.rootGroups, ({ cp }) =>
    jsonResponse({ rootGroups: cp.store.listRootGroups() }),
  ),

  defineBotvisRoute(
    "discovery.root-groups.create",
    "POST",
    BOTVIS_HTTP_ROUTES.rootGroups,
    async (ctx) => {
      const body = ctx.readBody<{
        name?: string;
        path?: string;
        maxDepth?: number;
        includePatterns?: string[];
        excludePatterns?: string[];
      }>();
      if (typeof body.path !== "string" || !body.path.trim()) {
        throw new ValidationError("Field 'path' is required");
      }
      const path = body.path;
      return runWithIdempotency(ctx, "root_group.create", async () => {
        const group = ctx.cp.createRootGroup({
          name: typeof body.name === "string" ? body.name : undefined,
          path,
          maxDepth: typeof body.maxDepth === "number" ? body.maxDepth : undefined,
          includePatterns: Array.isArray(body.includePatterns)
            ? body.includePatterns.map(String)
            : undefined,
          excludePatterns: Array.isArray(body.excludePatterns)
            ? body.excludePatterns.map(String)
            : undefined,
        });
        return { body: group, status: 201, resourceType: "root_group", resourceId: group.id };
      });
    },
  ),

  defineBotvisRoute(
    "discovery.root-groups.scan",
    "POST",
    BOTVIS_HTTP_ROUTES.rootGroupScan,
    async (ctx) => {
      const rootGroupId = requireParam(ctx.params, "id");
      return runWithIdempotency(ctx, "root_group.scan", async () => {
        const scan = await ctx.cp.applyIncrementalScan(rootGroupId);
        return { body: scan, status: 200, resourceType: "root_group", resourceId: rootGroupId };
      });
    },
  ),

  defineBotvisRoute(
    "discovery.root-groups.scan-cancel",
    "DELETE",
    BOTVIS_HTTP_ROUTES.rootGroupScan,
    async (ctx) => {
      const rootGroupId = requireParam(ctx.params, "id");
      return runWithIdempotency(ctx, "root_group.scan_cancel", async () => {
        const result = ctx.cp.cancelScan(rootGroupId);
        return { body: result, status: 200, resourceType: "root_group", resourceId: rootGroupId };
      });
    },
  ),

  defineBotvisRoute(
    "discovery.root-groups.candidates",
    "GET",
    BOTVIS_HTTP_ROUTES.rootGroupCandidates,
    ({ cp, params, query }) => {
      const rootGroupId = requireParam(params, "id");
      if (!cp.store.listRootGroups().some((g) => g.id === rootGroupId)) {
        throw new NotFoundError(`Project root group "${rootGroupId}" not found`);
      }
      const reviewState = query.get("reviewState")?.trim() || "";
      const candidates = cp.store
        .listCandidates()
        .filter(
          (c) => c.rootGroupId === rootGroupId && (!reviewState || c.reviewState === reviewState),
        );
      return jsonResponse({ candidates });
    },
  ),

  defineBotvisRoute(
    "discovery.candidates.confirm",
    "POST",
    BOTVIS_HTTP_ROUTES.candidateConfirm,
    async (ctx) => {
      const candidateId = requireParam(ctx.params, "id");
      const body = ctx.readBody<{
        decision?: "confirmed_project" | "confirmed_folder";
        name?: string;
        userTags?: string[];
        aliases?: string[];
        userLogoRef?: string | null;
      }>();
      const decision = body.decision ?? "confirmed_project";
      return runWithIdempotency(ctx, "candidate.confirm", async () => {
        const res = ctx.cp.confirmCandidate(candidateId, {
          decision,
          name: typeof body.name === "string" ? body.name : undefined,
          userTags: Array.isArray(body.userTags) ? body.userTags.map(String) : undefined,
          aliases: Array.isArray(body.aliases) ? body.aliases.map(String) : undefined,
          userLogoRef:
            body.userLogoRef === null || typeof body.userLogoRef === "string"
              ? body.userLogoRef
              : undefined,
        });
        if (res.project && (body.userLogoRef !== undefined || body.userTags !== undefined)) {
          const normalizedLogo =
            typeof body.userLogoRef === "string"
              ? body.userLogoRef.trim() || null
              : body.userLogoRef === null
                ? null
                : undefined;
          await ctx.syncCoreProjectMetadata({
            workspaceRoot: res.project.workspaceRoot || res.project.realPath,
            ...(normalizedLogo !== undefined
              ? {
                  faviconPath: normalizedLogo,
                  ...(normalizedLogo ? { clearProjectIcon: true } : {}),
                }
              : {}),
            ...(body.userTags !== undefined ? { userTags: res.project.userTags } : {}),
          });
        }
        return {
          body: res,
          status: 200,
          resourceType: "project_candidate",
          resourceId: candidateId,
        };
      });
    },
  ),

  defineBotvisRoute(
    "discovery.candidates.ignore",
    "POST",
    BOTVIS_HTTP_ROUTES.candidateIgnore,
    async (ctx) => {
      const candidateId = requireParam(ctx.params, "id");
      return runWithIdempotency(ctx, "candidate.ignore", async () => {
        const res = ctx.cp.ignoreCandidate(candidateId);
        return {
          body: res,
          status: 200,
          resourceType: "project_candidate",
          resourceId: candidateId,
        };
      });
    },
  ),

  defineBotvisRoute(
    "discovery.projects.search",
    "GET",
    BOTVIS_HTTP_ROUTES.projectsSearch,
    ({ cp, query }) => {
      const projects = cp.searchProjects({
        q: query.get("q") ?? undefined,
        tag: query.get("tag") ?? undefined,
        kind: (query.get("kind") as ProjectKind | null) ?? undefined,
        status: (query.get("status") as ProjectStatus | null) ?? undefined,
        rootGroupId: query.get("rootGroupId") ?? undefined,
      });
      return jsonResponse({ projects });
    },
  ),

  defineBotvisRoute(
    "discovery.projects.sync",
    "POST",
    BOTVIS_HTTP_ROUTES.projectsSync,
    async (ctx) => {
      const body = ctx.readBody<{
        projects?: ReadonlyArray<{
          name?: string;
          path?: string;
          defaultBranch?: string | null;
        }>;
      }>();
      const rawProjects = Array.isArray(body.projects) ? body.projects : [];
      const items = rawProjects.flatMap((item) =>
        typeof item?.path === "string" && item.path.trim()
          ? [
              {
                name: typeof item.name === "string" ? item.name : undefined,
                path: item.path,
                defaultBranch:
                  typeof item.defaultBranch === "string" || item.defaultBranch === null
                    ? item.defaultBranch
                    : undefined,
              },
            ]
          : [],
      );
      const result = await ctx.cp.syncWorkspaceProjectsAsync(items);
      return jsonResponse(result);
    },
  ),

  defineBotvisRoute(
    "discovery.projects.get",
    "GET",
    BOTVIS_HTTP_ROUTES.projectById,
    ({ cp, params }) => jsonResponse(cp.getProjectDetail(requireParam(params, "projectId"))),
  ),

  defineBotvisRoute(
    "discovery.projects.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.projectById,
    async (ctx) => {
      const projectId = requireParam(ctx.params, "projectId");
      const body = ctx.readBody<{
        name?: string;
        userTags?: string[];
        aliases?: string[];
        userLogoRef?: string | null;
        resetAutoDetection?: boolean;
      }>();
      return runWithIdempotency(ctx, "project.update", async () => {
        const project = ctx.cp.updateProject(projectId, {
          name: typeof body.name === "string" ? body.name : undefined,
          userTags: Array.isArray(body.userTags) ? body.userTags.map(String) : undefined,
          aliases: Array.isArray(body.aliases) ? body.aliases.map(String) : undefined,
          userLogoRef:
            body.userLogoRef === null || typeof body.userLogoRef === "string"
              ? body.userLogoRef
              : undefined,
          resetAutoDetection:
            typeof body.resetAutoDetection === "boolean" ? body.resetAutoDetection : undefined,
        });
        if (
          body.userLogoRef !== undefined ||
          body.userTags !== undefined ||
          body.resetAutoDetection === true
        ) {
          const normalizedLogo =
            body.resetAutoDetection === true
              ? null
              : typeof body.userLogoRef === "string"
                ? body.userLogoRef.trim() || null
                : body.userLogoRef === null
                  ? null
                  : undefined;
          await ctx.syncCoreProjectMetadata({
            workspaceRoot: project.workspaceRoot || project.realPath,
            ...(normalizedLogo !== undefined
              ? {
                  faviconPath: normalizedLogo,
                  ...(normalizedLogo || body.resetAutoDetection === true
                    ? { clearProjectIcon: true }
                    : {}),
                }
              : {}),
            ...(body.userTags !== undefined ? { userTags: project.userTags } : {}),
          });
        }
        return { body: { project }, status: 200, resourceType: "project", resourceId: projectId };
      });
    },
  ),

  defineBotvisRoute(
    "discovery.projects.sessions",
    "GET",
    BOTVIS_HTTP_ROUTES.projectSessions,
    ({ cp, params, query }) =>
      jsonResponse(
        cp.getProjectSessions(requireParam(params, "projectId"), {
          q: query.get("q") ?? undefined,
          botId: query.get("botId") ?? undefined,
        }),
      ),
  ),

  defineBotvisRoute(
    "discovery.projects.health.list",
    "GET",
    BOTVIS_HTTP_ROUTES.projectHealth,
    ({ cp, params }) => {
      const projectId = requireParam(params, "projectId");
      if (!cp.store.getProject(projectId))
        throw new NotFoundError(`Project "${projectId}" not found`);
      const observations = cp.store.listProjectHealth(projectId, 100);
      return jsonResponse({ observations, healthObservations: observations });
    },
  ),

  defineBotvisRoute(
    "discovery.projects.health.check",
    "POST",
    BOTVIS_HTTP_ROUTES.projectHealth,
    async (ctx) => {
      const projectId = requireParam(ctx.params, "projectId");
      return runWithIdempotency(ctx, "project.health_check", async () => {
        const result = await ctx.cp.checkProjectHealth(projectId);
        return { body: result, status: 200, resourceType: "project", resourceId: projectId };
      });
    },
  ),
];
