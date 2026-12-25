import {
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_ROUTES,
  type CreateCustomMcpConnectorInput,
  type UpdateCodexAudioGenSettingsInput,
  type UpdateCustomMcpConnectorInput,
} from "@botvis/contracts";
import * as Effect from "effect/Effect";
import {
  ServerSettingsService,
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import { defineBotvisRoute, jsonResponse, requireParam } from "./httpHelpers.ts";
import {
  buildMcpConnectorsInventory,
  createCustomMcpConnector,
  deleteCustomMcpConnector,
  updateCustomMcpConnector,
} from "./mcpConnectors.ts";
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

    const inventory = buildMcpConnectorsInventory(cp, {
      extraClaudeConfigDirs,
      extraCodexHomes,
      ...(providerInstances ? { providerInstances } : {}),
    });
    return jsonResponse(inventory, 200);
  }) as unknown as HttpRouteContribution["handler"],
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

export const BOTVIS_CONNECTOR_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  listMcpConnectorsRoute,
  getCodexAudioGenStatusRoute,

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
