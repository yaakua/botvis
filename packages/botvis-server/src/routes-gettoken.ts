import {
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_ROUTES,
  type GetTokenConfigureInput,
  type GetTokenRoutePreset,
  type GetTokenTestInput,
} from "@botvis/contracts";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http";
import {
  ServerSettingsService,
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import {
  GETTOKEN_CLAUDE_INSTANCE_ID,
  GETTOKEN_CODEX_INSTANCE_ID,
  buildGetTokenClaudeInstanceConfig,
  buildGetTokenCodexInstanceConfig,
  buildGetTokenConfigureResult,
  exchangeGetTokenPortalCredential,
  inspectGetTokenIntegrationStatus,
  resolveGetTokenBaseUrl,
  testGetTokenConnectivity,
} from "../../../apps/server/src/provider/GetTokenProviderService.ts";
import { ValidationError, mapErrorToHttp } from "./errors.ts";
import { defineBotvisRoute, jsonResponse, parseJsonString } from "./httpHelpers.ts";
import { BotvisControlPlaneService } from "./runtime.ts";

const VAULT_GETTOKEN_API_KEY = "botvis/gettoken/api_key";

const getTokenStatusRoute = defineHttpRouteContribution({
  id: "providers.gettoken.status",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "GET",
  path: BOTVIS_HTTP_ROUTES.getTokenStatus,
  handler: Effect.gen(function* () {
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const providerInstances =
      serverSettingsOpt._tag === "Some"
        ? (yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null)))
            ?.providerInstances
        : undefined;
    const status = inspectGetTokenIntegrationStatus(providerInstances);
    return jsonResponse({ status });
  }) as unknown as HttpRouteContribution["handler"],
});

const getTokenConfigureRoute = defineHttpRouteContribution({
  id: "providers.gettoken.configure",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "POST",
  path: BOTVIS_HTTP_ROUTES.getTokenConfigure,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

    return yield* Effect.tryPromise({
      try: async () => {
        const body = parseJsonString<Partial<GetTokenConfigureInput>>(rawBody);
        const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
        if (!apiKey) {
          throw new ValidationError("Field 'apiKey' is required");
        }
        const routePreset: GetTokenRoutePreset =
          body.routePreset === "backup" ||
          body.routePreset === "global" ||
          body.routePreset === "custom"
            ? body.routePreset
            : "cn";
        const baseUrl = resolveGetTokenBaseUrl(routePreset, body.baseUrl);
        const configureCodex = body.configureCodex !== false;
        const configureClaude = body.configureClaude !== false;
        const prefix = body.displayNamePrefix?.trim() || "GetToken";

        // Store encrypted backup in isolated vault key (never exposed to MCP tools)
        cp.vault.upsertSecret({
          key: VAULT_GETTOKEN_API_KEY,
          label: "GetToken Relay API Key (Isolated)",
          value: apiKey,
          kind: "api_key",
          scope: "global",
          actor: "botvis.providers.gettoken",
        });

        const codexInstance = configureCodex
          ? buildGetTokenCodexInstanceConfig({
              baseUrl,
              apiKey,
              displayName: `Codex - ${prefix}`,
            })
          : null;
        const claudeInstance = configureClaude
          ? buildGetTokenClaudeInstanceConfig({
              baseUrl,
              apiKey,
              claudeAuthHeader: body.claudeAuthHeader,
              displayName: `Claude Code - ${prefix}`,
            })
          : null;

        return {
          body: {
            apiKey,
            routePreset,
            baseUrl,
            configureCodex,
            configureClaude,
            claudeAuthHeader: body.claudeAuthHeader,
            displayNamePrefix: prefix,
          } satisfies GetTokenConfigureInput,
          codexInstance,
          claudeInstance,
        };
      },
      catch: (err) => err,
    }).pipe(
      Effect.flatMap(({ body, codexInstance, claudeInstance }) =>
        Effect.gen(function* () {
          let persisted = false;
          if (serverSettingsOpt._tag === "Some") {
            const settingsService = serverSettingsOpt.value;
            const current = yield* settingsService.getSettings.pipe(
              Effect.orElseSucceed(() => null),
            );
            if (codexInstance) {
              const exists = Boolean(current?.providerInstances?.[GETTOKEN_CODEX_INSTANCE_ID]);
              yield* settingsService.updateProviderInstance({
                operation: exists ? "upsert" : "create",
                instanceId: GETTOKEN_CODEX_INSTANCE_ID,
                instance: codexInstance,
              });
            }
            if (claudeInstance) {
              const exists = Boolean(current?.providerInstances?.[GETTOKEN_CLAUDE_INSTANCE_ID]);
              yield* settingsService.updateProviderInstance({
                operation: exists ? "upsert" : "create",
                instanceId: GETTOKEN_CLAUDE_INSTANCE_ID,
                instance: claudeInstance,
              });
            }
            persisted = true;
          }
          const result = buildGetTokenConfigureResult(body, persisted);
          return jsonResponse(result, 200);
        }),
      ),
      Effect.catch((err) => {
        const mapped = mapErrorToHttp(err);
        return Effect.succeed(
          jsonResponse({ error: mapped.error, code: mapped.code }, mapped.status),
        );
      }),
    );
  }) as unknown as HttpRouteContribution["handler"],
});

export const BOTVIS_GETTOKEN_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  getTokenStatusRoute,
  getTokenConfigureRoute,

  defineBotvisRoute(
    "providers.gettoken.portal-login",
    "POST",
    BOTVIS_HTTP_ROUTES.getTokenPortalLogin,
    async (ctx) => {
      const body = ctx.readBody<{
        loginToken?: string;
        deviceName?: string;
        webOrigin?: string;
      }>();
      if (!body.loginToken?.trim()) {
        throw new ValidationError("Field 'loginToken' is required");
      }
      const exchanged = await exchangeGetTokenPortalCredential({
        loginToken: body.loginToken,
        deviceName: body.deviceName,
        webOrigin: body.webOrigin,
      });
      return jsonResponse({ exchanged }, 200);
    },
  ),

  defineBotvisRoute(
    "providers.gettoken.test",
    "POST",
    BOTVIS_HTTP_ROUTES.getTokenTest,
    async (ctx) => {
      const body = ctx.readBody<Partial<GetTokenTestInput>>();
      if (!body.apiKey?.trim()) {
        throw new ValidationError("Field 'apiKey' is required");
      }
      const result = await testGetTokenConnectivity({
        apiKey: body.apiKey,
        routePreset:
          body.routePreset === "backup" ||
          body.routePreset === "global" ||
          body.routePreset === "custom"
            ? body.routePreset
            : "cn",
        baseUrl: body.baseUrl,
        claudeAuthHeader: body.claudeAuthHeader,
      });
      return jsonResponse({ result }, 200);
    },
  ),
];
