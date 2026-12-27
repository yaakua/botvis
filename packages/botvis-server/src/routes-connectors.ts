import {
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_ROUTES,
  type CreateCustomMcpConnectorInput,
  type ManagedConnectorAction,
  type McpConnectorSourceActionInput,
  type McpConnectorsOrganizeApplyInput,
  type McpConnectorsRepairSettings,
  type McpMigrationApplyItemInput,
  type UpdateCodexAudioGenSettingsInput,
  type UpdateCustomMcpConnectorInput,
} from "@botvis/contracts";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http";
import {
  ServerSettingsService,
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import { NotFoundError, ValidationError, mapErrorToHttp } from "./errors.ts";
import { defineBotvisRoute, jsonResponse, parseJsonString, requireParam } from "./httpHelpers.ts";
import {
  applyMcpConnectorsOrganize,
  autoRepairBrokenMcpConfigs,
  buildMcpConnectorsOrganizePlan,
  deleteMcpConnectorSources,
  toggleMcpConnectorSources,
  writeMcpRepairSettings,
} from "./mcpConfigManager.ts";
import {
  buildMcpConnectorsInventory,
  createCustomMcpConnector,
  deleteCustomMcpConnector,
  updateCustomMcpConnector,
} from "./mcpConnectors.ts";
import {
  applyMcpConnectorsMigration,
  previewMcpConnectorsMigration,
  runManagedConnectorAction,
} from "./mcpGateway/migration.ts";
import { BotvisControlPlaneService } from "./runtime.ts";

function extractExtraClientDirs(providerInstances: Record<string, unknown> | undefined): {
  readonly extraClaudeConfigDirs: string[];
  readonly extraCodexHomes: string[];
} {
  const extraClaudeConfigDirs: string[] = [];
  const extraCodexHomes: string[] = [];
  if (!providerInstances) {
    return { extraClaudeConfigDirs, extraCodexHomes };
  }
  for (const instance of Object.values(providerInstances)) {
    if (!instance || typeof instance !== "object") continue;
    const record = instance as Record<string, unknown>;
    const cfg =
      record.config && typeof record.config === "object" && !Array.isArray(record.config)
        ? (record.config as Record<string, unknown>)
        : null;
    if (record.driver === "claudeAgent") {
      const dir =
        (typeof record.configDir === "string" && record.configDir.trim()) ||
        (typeof cfg?.homePath === "string" && cfg.homePath.trim()) ||
        "";
      if (dir) extraClaudeConfigDirs.push(dir);
    }
    if (record.driver === "codex") {
      const dir =
        (typeof cfg?.shadowHomePath === "string" && cfg.shadowHomePath.trim()) ||
        (typeof cfg?.homePath === "string" && cfg.homePath.trim()) ||
        (typeof record.codexHome === "string" && record.codexHome.trim()) ||
        "";
      if (dir) extraCodexHomes.push(dir);
    }
  }
  return { extraClaudeConfigDirs, extraCodexHomes };
}

const listMcpConnectorsRoute = defineHttpRouteContribution({
  id: "connectors.mcp.list",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "GET",
  path: BOTVIS_HTTP_ROUTES.mcpConnectors,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const settings =
      serverSettingsOpt._tag === "Some"
        ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;

    const providerInstances = settings?.providerInstances as Record<string, unknown> | undefined;
    const { extraClaudeConfigDirs, extraCodexHomes } = extractExtraClientDirs(providerInstances);

    if (providerInstances) {
      yield* Effect.tryPromise({
        try: () => cp.codexAudioGen.refreshStatus(providerInstances),
        catch: (err) => err,
      }).pipe(Effect.ignore);
    }

    const projectRoots = cp.store.listProjects().map((p) => p.workspaceRoot || p.realPath);
    const scopeOptions = {
      dataDir: cp.dataDirLayout.dataDir,
      projectRoots,
      extraClaudeConfigDirs,
      extraCodexHomes,
    };

    const repairOutcome = autoRepairBrokenMcpConfigs(scopeOptions);

    const inventory = buildMcpConnectorsInventory(cp, {
      extraClaudeConfigDirs,
      extraCodexHomes,
      ...(providerInstances ? { providerInstances } : {}),
    });
    const organizePlan = buildMcpConnectorsOrganizePlan(scopeOptions);
    return jsonResponse(
      {
        ...inventory,
        summary: {
          ...inventory.summary,
          duplicateGroupCount: organizePlan.actionableCount + organizePlan.driftCount,
          repairIssueCount: repairOutcome.remainingIssues.length,
          autoFixableIssueCount: repairOutcome.remainingIssues.filter((i) => i.autoFixable).length,
        },
        repairIssues: repairOutcome.remainingIssues,
        autoRepairs: repairOutcome.repaired,
        repairSettings: repairOutcome.settings,
      },
      200,
    );
  }) as unknown as HttpRouteContribution["handler"],
});

const getMcpOrganizePlanRoute = defineHttpRouteContribution({
  id: "connectors.mcp.organize.plan",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "GET",
  path: BOTVIS_HTTP_ROUTES.mcpConnectorsOrganizePlan,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const settings =
      serverSettingsOpt._tag === "Some"
        ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;
    const providerInstances = settings?.providerInstances as Record<string, unknown> | undefined;
    const { extraClaudeConfigDirs, extraCodexHomes } = extractExtraClientDirs(providerInstances);
    const projectRoots = cp.store.listProjects().map((p) => p.workspaceRoot || p.realPath);
    const plan = buildMcpConnectorsOrganizePlan({
      dataDir: cp.dataDirLayout.dataDir,
      projectRoots,
      extraClaudeConfigDirs,
      extraCodexHomes,
    });
    return jsonResponse(plan, 200);
  }) as unknown as HttpRouteContribution["handler"],
});

const toggleMcpSourcesRoute = defineHttpRouteContribution({
  id: "connectors.mcp.sources.toggle",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "POST",
  path: BOTVIS_HTTP_ROUTES.mcpConnectorSourcesToggle,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const settings =
      serverSettingsOpt._tag === "Some"
        ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;
    const providerInstances = settings?.providerInstances as Record<string, unknown> | undefined;
    const { extraClaudeConfigDirs, extraCodexHomes } = extractExtraClientDirs(providerInstances);
    const projectRoots = cp.store.listProjects().map((p) => p.workspaceRoot || p.realPath);
    const body = yield* Effect.try({
      try: () => parseJsonString(rawBody) as unknown as McpConnectorSourceActionInput,
      catch: (err) => err,
    });
    if (!Array.isArray(body.sources) || body.sources.length === 0) {
      return jsonResponse({ error: "Field 'sources' must be a non-empty array" }, 400);
    }
    const enabled = body.enabled;
    if (typeof enabled !== "boolean") {
      return jsonResponse({ error: "Field 'enabled' must be a boolean" }, 400);
    }
    const result = yield* Effect.try({
      try: () =>
        toggleMcpConnectorSources(
          {
            dataDir: cp.dataDirLayout.dataDir,
            projectRoots,
            extraClaudeConfigDirs,
            extraCodexHomes,
          },
          body.sources,
          enabled,
        ),
      catch: (err) => err,
    });
    return jsonResponse(result, 200);
  }).pipe(
    Effect.catch((err) => Effect.succeed(mapErrorToHttp(err))),
  ) as unknown as HttpRouteContribution["handler"],
});

const deleteMcpSourcesRoute = defineHttpRouteContribution({
  id: "connectors.mcp.sources.delete",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "POST",
  path: BOTVIS_HTTP_ROUTES.mcpConnectorSourcesDelete,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const settings =
      serverSettingsOpt._tag === "Some"
        ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;
    const providerInstances = settings?.providerInstances as Record<string, unknown> | undefined;
    const { extraClaudeConfigDirs, extraCodexHomes } = extractExtraClientDirs(providerInstances);
    const projectRoots = cp.store.listProjects().map((p) => p.workspaceRoot || p.realPath);
    const body = yield* Effect.try({
      try: () => parseJsonString(rawBody) as unknown as McpConnectorSourceActionInput,
      catch: (err) => err,
    });
    if (!Array.isArray(body.sources) || body.sources.length === 0) {
      return jsonResponse({ error: "Field 'sources' must be a non-empty array" }, 400);
    }
    const result = yield* Effect.try({
      try: () =>
        deleteMcpConnectorSources(
          {
            dataDir: cp.dataDirLayout.dataDir,
            projectRoots,
            extraClaudeConfigDirs,
            extraCodexHomes,
          },
          body.sources,
        ),
      catch: (err) => err,
    });
    return jsonResponse(result, 200);
  }).pipe(
    Effect.catch((err) => Effect.succeed(mapErrorToHttp(err))),
  ) as unknown as HttpRouteContribution["handler"],
});

const applyMcpOrganizeRoute = defineHttpRouteContribution({
  id: "connectors.mcp.organize.apply",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "POST",
  path: BOTVIS_HTTP_ROUTES.mcpConnectorsOrganizeApply,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const settings =
      serverSettingsOpt._tag === "Some"
        ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;
    const providerInstances = settings?.providerInstances as Record<string, unknown> | undefined;
    const { extraClaudeConfigDirs, extraCodexHomes } = extractExtraClientDirs(providerInstances);
    const projectRoots = cp.store.listProjects().map((p) => p.workspaceRoot || p.realPath);
    const body = yield* Effect.try({
      try: () => parseJsonString(rawBody) as unknown as McpConnectorsOrganizeApplyInput,
      catch: (err) => err,
    });
    if (!Array.isArray(body.operations) || body.operations.length === 0) {
      return jsonResponse({ error: "Field 'operations' must be a non-empty array" }, 400);
    }
    const result = yield* Effect.try({
      try: () =>
        applyMcpConnectorsOrganize(
          {
            dataDir: cp.dataDirLayout.dataDir,
            projectRoots,
            extraClaudeConfigDirs,
            extraCodexHomes,
          },
          body.operations,
        ),
      catch: (err) => err,
    });
    return jsonResponse(result, 200);
  }).pipe(
    Effect.catch((err) => Effect.succeed(mapErrorToHttp(err))),
  ) as unknown as HttpRouteContribution["handler"],
});

const getCodexAudioGenStatusRoute = defineHttpRouteContribution({
  id: "connectors.codex-audiogen.status",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "GET",
  path: BOTVIS_HTTP_ROUTES.codexAudioGenStatus,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const settings =
      serverSettingsOpt._tag === "Some"
        ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;
    const providerInstances = settings?.providerInstances as Record<string, unknown> | undefined;
    const status = yield* Effect.tryPromise({
      try: () => cp.codexAudioGen.refreshStatus(providerInstances, { forceRefresh: true }),
      catch: (err) => err,
    }).pipe(Effect.orElseSucceed(() => cp.codexAudioGen.getStatus(providerInstances)));
    return jsonResponse({ status }, 200);
  }) as unknown as HttpRouteContribution["handler"],
});

const previewMcpMigrationRoute = defineHttpRouteContribution({
  id: "connectors.mcp.migrate.preview",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "GET",
  path: BOTVIS_HTTP_ROUTES.mcpConnectorsMigratePreview,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const settings =
      serverSettingsOpt._tag === "Some"
        ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;
    const providerInstances = settings?.providerInstances as Record<string, unknown> | undefined;
    const { extraClaudeConfigDirs, extraCodexHomes } = extractExtraClientDirs(providerInstances);
    const projectRoots = cp.store.listProjects().map((p) => p.workspaceRoot || p.realPath);
    const preview = previewMcpConnectorsMigration(cp, {
      dataDir: cp.dataDirLayout.dataDir,
      projectRoots,
      extraClaudeConfigDirs,
      extraCodexHomes,
    });
    return jsonResponse(preview, 200);
  }) as unknown as HttpRouteContribution["handler"],
});

const applyMcpMigrationRoute = defineHttpRouteContribution({
  id: "connectors.mcp.migrate.apply",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "POST",
  path: BOTVIS_HTTP_ROUTES.mcpConnectorsMigrateApply,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const settings =
      serverSettingsOpt._tag === "Some"
        ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;
    const providerInstances = settings?.providerInstances as Record<string, unknown> | undefined;
    const { extraClaudeConfigDirs, extraCodexHomes } = extractExtraClientDirs(providerInstances);
    const projectRoots = cp.store.listProjects().map((p) => p.workspaceRoot || p.realPath);
    const body = yield* Effect.try({
      try: () => parseJsonString(rawBody) as { items?: ReadonlyArray<McpMigrationApplyItemInput> },
      catch: (err) => err,
    });
    if (!Array.isArray(body.items) || body.items.length === 0) {
      return jsonResponse({ error: "Field 'items' must be a non-empty array" }, 400);
    }
    const result = yield* Effect.tryPromise({
      try: () =>
        applyMcpConnectorsMigration(
          cp,
          {
            dataDir: cp.dataDirLayout.dataDir,
            projectRoots,
            extraClaudeConfigDirs,
            extraCodexHomes,
          },
          body.items!,
        ),
      catch: (err) => err,
    });
    return jsonResponse(result, 200);
  }).pipe(
    Effect.catch((err) => Effect.succeed(mapErrorToHttp(err))),
  ) as unknown as HttpRouteContribution["handler"],
});

const refreshManagedMcpConnectorRoute = defineHttpRouteContribution({
  id: "connectors.mcp.refresh",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "POST",
  path: BOTVIS_HTTP_ROUTES.mcpConnectorRefresh,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const urlParts = request.url.split("?")[0]!.split("/").filter(Boolean);
    const idx = urlParts.lastIndexOf("refresh");
    const connectorId = idx > 0 ? decodeURIComponent(urlParts[idx - 1]!) : "";
    if (!connectorId) {
      return jsonResponse({ error: "Missing connectorId" }, 400);
    }
    const result = yield* Effect.tryPromise({
      try: () => cp.mcpGateway.indexManagedConnector(connectorId),
      catch: (err) => err,
    });
    return jsonResponse(result, result.ok ? 200 : 400);
  }).pipe(
    Effect.catch((err) => Effect.succeed(mapErrorToHttp(err))),
  ) as unknown as HttpRouteContribution["handler"],
});

const managedMcpConnectorActionRoute = defineHttpRouteContribution({
  id: "connectors.mcp.action",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "POST",
  path: BOTVIS_HTTP_ROUTES.mcpConnectorAction,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
    const urlParts = request.url.split("?")[0]!.split("/").filter(Boolean);
    const idx = urlParts.lastIndexOf("action");
    const connectorId = idx > 0 ? decodeURIComponent(urlParts[idx - 1]!) : "";
    if (!connectorId) {
      return jsonResponse({ error: "Missing connectorId" }, 400);
    }
    const body = yield* Effect.try({
      try: () => parseJsonString(rawBody) as { action?: ManagedConnectorAction },
      catch: (err) => err,
    });
    if (!body.action) {
      return jsonResponse({ error: "Field 'action' is required" }, 400);
    }
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const settings =
      serverSettingsOpt._tag === "Some"
        ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;
    const providerInstances = settings?.providerInstances as Record<string, unknown> | undefined;
    const { extraClaudeConfigDirs, extraCodexHomes } = extractExtraClientDirs(providerInstances);
    const projectRoots = cp.store.listProjects().map((p) => p.workspaceRoot || p.realPath);
    const result = yield* Effect.tryPromise({
      try: () =>
        runManagedConnectorAction(
          cp,
          {
            dataDir: cp.dataDirLayout.dataDir,
            projectRoots,
            extraClaudeConfigDirs,
            extraCodexHomes,
          },
          connectorId,
          body.action!,
        ),
      catch: (err) => err,
    });
    return jsonResponse(result, result.ok ? 200 : 400);
  }).pipe(
    Effect.catch((err) => Effect.succeed(mapErrorToHttp(err))),
  ) as unknown as HttpRouteContribution["handler"],
});

export const BOTVIS_CONNECTOR_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  listMcpConnectorsRoute,
  getMcpOrganizePlanRoute,
  toggleMcpSourcesRoute,
  deleteMcpSourcesRoute,
  applyMcpOrganizeRoute,
  previewMcpMigrationRoute,
  applyMcpMigrationRoute,
  refreshManagedMcpConnectorRoute,
  managedMcpConnectorActionRoute,
  getCodexAudioGenStatusRoute,

  defineBotvisRoute(
    "bots.tool-affinity.clear",
    "POST",
    BOTVIS_HTTP_ROUTES.botToolAffinityClear,
    (ctx) => {
      const botId = requireParam(ctx.params, "botId");
      const cleared = ctx.cp.store.toolGateway.clearBotAffinity(botId);
      return jsonResponse({ ok: true, botId, cleared });
    },
  ),

  defineBotvisRoute(
    "connectors.mcp.repair.settings.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.mcpConnectorsRepairSettings,
    (ctx) => {
      const body = ctx.readBody<
        Record<string, unknown>
      >() as unknown as Partial<McpConnectorsRepairSettings>;
      if (typeof body.autoRepairBrokenPaths !== "boolean") {
        throw new ValidationError("Field 'autoRepairBrokenPaths' must be a boolean");
      }
      const settings = writeMcpRepairSettings(ctx.cp.dataDirLayout.dataDir, {
        autoRepairBrokenPaths: body.autoRepairBrokenPaths,
      });
      return jsonResponse({ settings });
    },
  ),

  defineBotvisRoute(
    "connectors.codex-audiogen.settings.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.codexAudioGenSettings,
    (ctx) => {
      const body = ctx.readBody<
        Record<string, unknown>
      >() as unknown as UpdateCodexAudioGenSettingsInput;
      if (typeof body.enabled !== "boolean") {
        throw new ValidationError("Field 'enabled' must be a boolean");
      }
      ctx.cp.codexAudioGen.setEnabled(body.enabled);
      const status = ctx.cp.codexAudioGen.getStatus();
      return jsonResponse({ status });
    },
  ),

  defineBotvisRoute("connectors.mcp.create", "POST", BOTVIS_HTTP_ROUTES.mcpConnectors, (ctx) => {
    const body = ctx.readBody<
      Record<string, unknown>
    >() as unknown as CreateCustomMcpConnectorInput;
    const connector = createCustomMcpConnector(ctx.cp.dataDirLayout.dataDir, body);
    return jsonResponse({ connector }, 201);
  }),

  defineBotvisRoute(
    "connectors.mcp.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.mcpConnectorById,
    (ctx) => {
      const connectorId = requireParam(ctx.params, "connectorId");
      const body = ctx.readBody<
        Record<string, unknown>
      >() as unknown as UpdateCustomMcpConnectorInput;
      const connector = updateCustomMcpConnector(ctx.cp.dataDirLayout.dataDir, connectorId, body);
      if (!connector) {
        throw new NotFoundError(`Custom MCP connector "${connectorId}" not found`);
      }
      return jsonResponse({ connector });
    },
  ),

  defineBotvisRoute(
    "connectors.mcp.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.mcpConnectorById,
    (ctx) => {
      const connectorId = requireParam(ctx.params, "connectorId");
      const deleted = deleteCustomMcpConnector(ctx.cp.dataDirLayout.dataDir, connectorId);
      if (!deleted) {
        throw new NotFoundError(`Custom MCP connector "${connectorId}" not found`);
      }
      return jsonResponse({ ok: true, deletedId: connectorId });
    },
  ),
];
