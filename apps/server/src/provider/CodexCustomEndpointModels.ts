import {
  getTokenGateway,
  type CustomEndpointModelFilter,
  type ModelCapabilities,
  type ServerProviderModel,
} from "@t3tools/contracts";
import {
  formatCodexModelName,
  formatModelSlugName,
  isSelectableChatModelSlug,
} from "@t3tools/shared/model";
import type * as CodexSchema from "effect-codex-app-server/schema";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";

import {
  applyModelPlazaMetadata,
  extractCustomModelPricingMetadata,
  filterModelsByPricingCatalog,
  isBotvisOfficialEndpointUrl,
  matchesCustomEndpointModelFilter,
  parseGetTokenModelChannelsPayload,
  parseModelPlazaMetadata,
  parseModelPricingTableMetadata,
  parseModelPricingTableModels,
  resolveGetTokenModelChannelsUrl,
  resolveModelPlazaUrl,
  resolveModelPricingUrl,
  stripModelChannelLabels,
} from "./GetTokenModelCatalog.ts";

const CODEX_CUSTOM_ENDPOINT_MODELS_TIMEOUT_MS = 5_000;

export interface CodexCustomEndpointConfig {
  readonly providerId: string;
  readonly urls: ReadonlyArray<string>;
  readonly httpHeaders: Readonly<Record<string, string>>;
  readonly envHttpHeaders: Readonly<Record<string, string>>;
  readonly experimentalBearerToken: string | undefined;
  readonly envKey: string | undefined;
  readonly requiresOpenaiAuth: boolean;
}

type MapCodexCapabilities = (model: CodexSchema.V2ModelListResponse__Model) => ModelCapabilities;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readStringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    const trimmedKey = key.trim();
    const trimmedValue = nonEmptyString(entry);
    if (trimmedKey && trimmedValue !== undefined) {
      result[trimmedKey] = trimmedValue;
    }
  }
  return result;
}

function isNativeOpenaiUrl(url: URL): boolean {
  return (
    url.protocol === "https:" &&
    (url.hostname === "api.openai.com" || url.hostname === "chatgpt.com")
  );
}

function parseCustomHttpUrl(raw: string | undefined): URL | undefined {
  if (!raw) return undefined;
  const parsed = URL.parse(raw);
  if (!parsed || !/^https?:$/.test(parsed.protocol) || isNativeOpenaiUrl(parsed)) {
    return undefined;
  }
  return parsed;
}

function buildEndpointUrl(
  base: URL,
  suffix: string,
  queryParams: Readonly<Record<string, string>>,
): string {
  const url = new URL(base.toString());
  const normalizedPath = url.pathname.replace(/\/+$/, "");
  if (suffix) {
    url.pathname = `${normalizedPath}${suffix}`;
  } else if (normalizedPath.length > 0) {
    url.pathname = normalizedPath;
  }
  for (const [key, value] of Object.entries(queryParams)) {
    if (!url.searchParams.has(key)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

export function resolveCodexCustomEndpointConfig(
  config: unknown,
  environment?: NodeJS.ProcessEnv,
  fallbackBaseUrl?: string,
): CodexCustomEndpointConfig | undefined {
  const record = isRecord(config) ? config : undefined;
  const providerId = nonEmptyString(record?.model_provider) ?? "openai";
  const modelProviders = isRecord(record?.model_providers) ? record.model_providers : undefined;
  const provider =
    providerId !== "openai" && modelProviders && isRecord(modelProviders[providerId])
      ? modelProviders[providerId]
      : undefined;

  const baseUrlRaw =
    providerId === "openai"
      ? (nonEmptyString(record?.openai_base_url) ??
        nonEmptyString(environment?.OPENAI_BASE_URL) ??
        nonEmptyString(fallbackBaseUrl))
      : (nonEmptyString(provider?.base_url) ?? nonEmptyString(fallbackBaseUrl));
  const modelCatalogUrlRaw =
    providerId === "openai" ? undefined : nonEmptyString(provider?.model_catalog_url);

  const queryParams = readStringRecord(provider?.query_params);
  const catalogUrl = parseCustomHttpUrl(modelCatalogUrlRaw);
  const baseUrl = parseCustomHttpUrl(baseUrlRaw);

  const urls: string[] = [];
  const pushUnique = (candidate: string) => {
    if (!urls.includes(candidate)) {
      urls.push(candidate);
    }
  };

  if (catalogUrl) {
    pushUnique(buildEndpointUrl(catalogUrl, "", queryParams));
  }

  if (baseUrl) {
    const normalizedPath = baseUrl.pathname.replace(/\/+$/, "");
    if (/\/models$/i.test(normalizedPath)) {
      pushUnique(buildEndpointUrl(baseUrl, "", queryParams));
    } else if (/\/v\d+$/i.test(normalizedPath)) {
      pushUnique(buildEndpointUrl(baseUrl, "/models", queryParams));
    } else {
      // Prefer /models first for Codex-compatible gateways that return full reasoning capabilities,
      // then fall back to standard OpenAI /v1/models.
      pushUnique(buildEndpointUrl(baseUrl, "/models", queryParams));
      pushUnique(buildEndpointUrl(baseUrl, "/v1/models", queryParams));
    }
  }

  if (urls.length === 0) {
    return undefined;
  }

  return {
    providerId,
    urls,
    httpHeaders: readStringRecord(provider?.http_headers),
    envHttpHeaders: readStringRecord(provider?.env_http_headers),
    experimentalBearerToken: nonEmptyString(provider?.experimental_bearer_token),
    envKey: nonEmptyString(provider?.env_key),
    requiresOpenaiAuth: providerId === "openai" ? true : provider?.requires_openai_auth !== false,
  };
}

function formatEndpointModelDisplayName(
  slug: string,
  displayName: string | undefined,
  nativeName?: string,
): string {
  const trimmed = nonEmptyString(displayName);
  if (trimmed && trimmed !== slug) {
    return /^gpt-\d/i.test(trimmed) ? formatCodexModelName(trimmed) : trimmed;
  }
  return nativeName ?? formatModelSlugName(slug);
}

function parseCodexCatalogModelArray(
  items: ReadonlyArray<unknown>,
  nativeBySlug: ReadonlyMap<string, ServerProviderModel>,
  fallbackCapabilities: ModelCapabilities | null,
  mapCapabilities: MapCodexCapabilities,
): ReadonlyArray<ServerProviderModel> | undefined {
  const models: ServerProviderModel[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    if (!isRecord(item)) continue;
    const slug = nonEmptyString(item.slug);
    if (!slug || seen.has(slug) || !isSelectableChatModelSlug(slug)) continue;

    const visibility = nonEmptyString(item.visibility);
    if (visibility !== undefined && visibility !== "list") continue;

    seen.add(slug);
    const native = nativeBySlug.get(slug);
    const name = formatEndpointModelDisplayName(
      slug,
      nonEmptyString(item.display_name),
      native?.name,
    );

    const rawEfforts = Array.isArray(item.supported_reasoning_levels)
      ? item.supported_reasoning_levels
      : [];
    const supportedReasoningEfforts = rawEfforts.flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const effort = nonEmptyString(entry.effort);
      if (!effort) return [];
      return [
        {
          reasoningEffort: effort,
          description: nonEmptyString(entry.description) ?? "",
        },
      ];
    });

    const additionalSpeedTiers = Array.isArray(item.additional_speed_tiers)
      ? item.additional_speed_tiers.flatMap((tier) => {
          const parsed = nonEmptyString(tier);
          return parsed ? [parsed] : [];
        })
      : undefined;

    const serviceTiers = Array.isArray(item.service_tiers)
      ? item.service_tiers.flatMap((tier) => {
          if (!isRecord(tier)) return [];
          const id = nonEmptyString(tier.id);
          const tierName = nonEmptyString(tier.name);
          if (!id || !tierName) return [];
          return [
            {
              id,
              name: tierName,
              description: nonEmptyString(tier.description) ?? "",
            },
          ];
        })
      : undefined;

    const catalogCapabilities =
      supportedReasoningEfforts.length > 0
        ? mapCapabilities({
            id: slug,
            model: slug,
            displayName: name,
            description: nonEmptyString(item.description) ?? "",
            hidden: false,
            isDefault: false,
            defaultReasoningEffort:
              nonEmptyString(item.default_reasoning_level) ??
              supportedReasoningEfforts[0]!.reasoningEffort,
            supportedReasoningEfforts,
            ...(additionalSpeedTiers !== undefined ? { additionalSpeedTiers } : {}),
            ...(serviceTiers !== undefined ? { serviceTiers } : {}),
          })
        : null;

    const meta = extractCustomModelPricingMetadata(item);

    models.push({
      slug,
      name,
      isCustom: false,
      ...(meta.vendor ? { vendor: meta.vendor } : {}),
      ...(meta.rateMultiplier !== undefined ? { rateMultiplier: meta.rateMultiplier } : {}),
      ...(meta.rateDescription ? { rateDescription: meta.rateDescription } : {}),
      ...(meta.channelLabel ? { channelLabel: meta.channelLabel } : {}),
      ...(meta.channelRouteKey ? { channelRouteKey: meta.channelRouteKey } : {}),
      ...(meta.channelBaseModel ? { channelBaseModel: meta.channelBaseModel } : {}),
      ...(meta.channelDescription ? { channelDescription: meta.channelDescription } : {}),
      ...(meta.isDefaultChannel !== undefined ? { isDefaultChannel: meta.isDefaultChannel } : {}),
      ...(native?.isDefault ? { isDefault: true } : {}),
      capabilities: catalogCapabilities ?? native?.capabilities ?? fallbackCapabilities,
    });
  }

  return models.length > 0 ? models : undefined;
}

function parseOpenAiModelListArray(
  items: ReadonlyArray<unknown>,
  nativeBySlug: ReadonlyMap<string, ServerProviderModel>,
  fallbackCapabilities: ModelCapabilities | null,
): ReadonlyArray<ServerProviderModel> | undefined {
  const models: ServerProviderModel[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    if (!isRecord(item)) continue;
    const slug = nonEmptyString(item.id);
    if (!slug || seen.has(slug) || !isSelectableChatModelSlug(slug)) continue;

    seen.add(slug);
    const native = nativeBySlug.get(slug);
    const displayName = nonEmptyString(item.display_name) ?? nonEmptyString(item.name);
    const name = formatEndpointModelDisplayName(slug, displayName, native?.name);
    const meta = extractCustomModelPricingMetadata(item);

    models.push({
      slug,
      name,
      isCustom: false,
      ...(meta.vendor ? { vendor: meta.vendor } : {}),
      ...(meta.rateMultiplier !== undefined ? { rateMultiplier: meta.rateMultiplier } : {}),
      ...(meta.rateDescription ? { rateDescription: meta.rateDescription } : {}),
      ...(meta.channelLabel ? { channelLabel: meta.channelLabel } : {}),
      ...(meta.channelRouteKey ? { channelRouteKey: meta.channelRouteKey } : {}),
      ...(meta.channelBaseModel ? { channelBaseModel: meta.channelBaseModel } : {}),
      ...(meta.channelDescription ? { channelDescription: meta.channelDescription } : {}),
      ...(meta.isDefaultChannel !== undefined ? { isDefaultChannel: meta.isDefaultChannel } : {}),
      ...(native?.isDefault ? { isDefault: true } : {}),
      capabilities: native?.capabilities ?? fallbackCapabilities,
    });
  }

  return models.length > 0 ? models : undefined;
}

function parseCodexCustomEndpointModelsResponse(
  payload: unknown,
  nativeModels: ReadonlyArray<ServerProviderModel>,
  mapCapabilities: MapCodexCapabilities,
): ReadonlyArray<ServerProviderModel> | undefined {
  if (!isRecord(payload)) return undefined;
  const nativeBySlug = new Map(nativeModels.map((model) => [model.slug, model] as const));
  const fallbackCapabilities =
    nativeModels.find((model) => model.capabilities)?.capabilities ?? null;

  if (Array.isArray(payload.models)) {
    const parsed = parseCodexCatalogModelArray(
      payload.models,
      nativeBySlug,
      fallbackCapabilities,
      mapCapabilities,
    );
    if (parsed) return parsed;
  }

  if (Array.isArray(payload.data)) {
    return parseOpenAiModelListArray(payload.data, nativeBySlug, fallbackCapabilities);
  }

  return undefined;
}

const decodeAuthJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const readCodexAuthJsonToken = Effect.fn("readCodexAuthJsonToken")(function* (
  codexHome: string | undefined,
) {
  const trimmedHome = nonEmptyString(codexHome);
  if (!trimmedHome) return undefined;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fileSystem
    .readFileString(path.join(trimmedHome, "auth.json"))
    .pipe(Effect.option);
  const parsed = Option.flatMap(text, decodeAuthJson);
  if (Option.isNone(parsed) || !isRecord(parsed.value)) return undefined;

  const apiKey = nonEmptyString(parsed.value.OPENAI_API_KEY);
  if (apiKey) return apiKey;
  const tokens = isRecord(parsed.value.tokens) ? parsed.value.tokens : undefined;
  return nonEmptyString(tokens?.access_token);
});

const resolveCustomEndpointHeaders = Effect.fn("resolveCustomEndpointHeaders")(function* (input: {
  readonly endpoint: CodexCustomEndpointConfig;
  readonly codexHome?: string | undefined;
  readonly environment?: NodeJS.ProcessEnv | undefined;
}) {
  const headers: Record<string, string> = {
    accept: "application/json",
    ...input.endpoint.httpHeaders,
  };

  for (const [headerName, envVarName] of Object.entries(input.endpoint.envHttpHeaders)) {
    const value = nonEmptyString(input.environment?.[envVarName]);
    if (value !== undefined) {
      headers[headerName] = value;
    }
  }

  const hasAuthorizationHeader = Object.keys(headers).some(
    (headerName) => headerName.toLowerCase() === "authorization",
  );
  if (!hasAuthorizationHeader) {
    const bearerToken =
      input.endpoint.experimentalBearerToken ??
      (input.endpoint.envKey
        ? nonEmptyString(input.environment?.[input.endpoint.envKey])
        : undefined) ??
      (input.endpoint.requiresOpenaiAuth
        ? (nonEmptyString(input.environment?.OPENAI_API_KEY) ??
          (yield* readCodexAuthJsonToken(input.codexHome)))
        : undefined);
    if (bearerToken) {
      headers.authorization = `Bearer ${bearerToken}`;
    }
  }

  return headers;
});

function filterCodexDiscoveredModels(
  models: ReadonlyArray<ServerProviderModel> | undefined,
  modelFilter: CustomEndpointModelFilter | undefined,
): ReadonlyArray<ServerProviderModel> | undefined {
  if (!models) return undefined;
  if (!modelFilter || modelFilter === "all") return models;
  const filtered = models.filter((model) =>
    matchesCustomEndpointModelFilter(model.slug, modelFilter),
  );
  return filtered.length > 0 ? filtered : undefined;
}

function parseCodexGetTokenModelChannelsResponse(
  payload: unknown,
  nativeModels: ReadonlyArray<ServerProviderModel>,
  modelFilter: CustomEndpointModelFilter | undefined,
): ReadonlyArray<ServerProviderModel> | undefined {
  const parsed = parseGetTokenModelChannelsPayload(payload);
  if (!parsed) return undefined;
  const nativeBySlug = new Map(
    nativeModels.map((model) => [model.slug.toLowerCase(), model] as const),
  );
  const fallbackCapabilities =
    nativeModels.find((model) => model.capabilities)?.capabilities ?? null;

  const models: ServerProviderModel[] = [];
  for (const item of parsed) {
    if (!matchesCustomEndpointModelFilter(item.slug, modelFilter, item.platform)) {
      continue;
    }
    const native =
      nativeBySlug.get(item.slug.toLowerCase()) ?? nativeBySlug.get(item.baseModel.toLowerCase());
    models.push({
      slug: item.slug,
      name: item.isDefaultChannel ? (native?.name ?? item.name) : item.name,
      isCustom: false,
      ...(item.vendor ? { vendor: item.vendor } : {}),
      ...(item.rateMultiplier !== undefined ? { rateMultiplier: item.rateMultiplier } : {}),
      ...(item.rateDescription ? { rateDescription: item.rateDescription } : {}),
      ...(item.channel ? { channelLabel: item.channel } : {}),
      ...(item.routeKey ? { channelRouteKey: item.routeKey } : {}),
      ...(!item.isDefaultChannel ? { channelBaseModel: item.baseModel } : {}),
      ...(item.isDefaultChannel ? { isDefaultChannel: true } : {}),
      ...(item.isDefaultChannel && native?.isDefault ? { isDefault: true } : {}),
      capabilities: native?.capabilities ?? fallbackCapabilities,
    });
  }
  return models.length > 0 ? models : undefined;
}

export const discoverCodexCustomEndpointModels = Effect.fn("discoverCodexCustomEndpointModels")(
  function* (input: {
    readonly config: unknown;
    readonly codexHome?: string | undefined;
    readonly environment?: NodeJS.ProcessEnv | undefined;
    readonly fallbackBaseUrl?: string | undefined;
    readonly modelFilter?: CustomEndpointModelFilter | undefined;
    readonly relayProvider?: string | undefined;
    readonly nativeModels: ReadonlyArray<ServerProviderModel>;
    readonly mapCapabilities: MapCodexCapabilities;
    readonly timeoutMs?: number;
  }): Effect.fn.Return<
    ReadonlyArray<ServerProviderModel> | undefined,
    never,
    FileSystem.FileSystem | Path.Path
  > {
    const endpoint = resolveCodexCustomEndpointConfig(
      input.config,
      input.environment,
      input.fallbackBaseUrl,
    );
    if (!endpoint) return undefined;

    const httpOption = yield* Effect.serviceOption(HttpClient.HttpClient);
    if (Option.isNone(httpOption)) return undefined;
    const http = httpOption.value;

    const totalTimeoutMs = Math.max(
      0,
      Math.min(
        input.timeoutMs ?? CODEX_CUSTOM_ENDPOINT_MODELS_TIMEOUT_MS,
        CODEX_CUSTOM_ENDPOINT_MODELS_TIMEOUT_MS,
      ),
    );
    if (totalTimeoutMs <= 0) return undefined;

    const headers = yield* resolveCustomEndpointHeaders({
      endpoint,
      codexHome: input.codexHome,
      environment: input.environment,
    });

    const isGetTokenRelay =
      input.relayProvider?.trim().toLowerCase() === "gettoken" ||
      getTokenGateway(input.fallbackBaseUrl) !== undefined ||
      getTokenGateway(endpoint.urls[0]) !== undefined;
    // GetToken policy: non-Claude models run on Codex; Claude models run on Claude Code.
    const effectiveModelFilter: CustomEndpointModelFilter | undefined =
      input.modelFilter ?? (isGetTokenRelay ? "non-claude" : undefined);
    const getTokenChannelsUrl = isGetTokenRelay
      ? resolveGetTokenModelChannelsUrl(input.fallbackBaseUrl ?? endpoint.urls[0])
      : undefined;

    const fetchModels = Effect.gen(function* () {
      if (getTokenChannelsUrl) {
        let request = HttpClientRequest.get(getTokenChannelsUrl);
        for (const [key, value] of Object.entries(headers)) {
          request = HttpClientRequest.setHeader(request, key, value);
        }
        const channelModels = yield* http.execute(request).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? response.json.pipe(
                  Effect.map((payload) =>
                    parseCodexGetTokenModelChannelsResponse(
                      payload,
                      input.nativeModels,
                      effectiveModelFilter,
                    ),
                  ),
                )
              : Effect.undefined,
          ),
          Effect.catch((cause) =>
            Effect.logDebug("Codex GetToken model-channels discovery failed.", {
              url: getTokenChannelsUrl,
              cause,
            }).pipe(Effect.as(undefined)),
          ),
        );
        if (channelModels && channelModels.length > 0) {
          return channelModels;
        }
      }

      const buildPricingFallbackModels = (
        payload: unknown,
      ): ReadonlyArray<ServerProviderModel> | undefined => {
        const parsed = parseModelPricingTableModels(payload);
        if (!parsed) return undefined;
        const nativeBySlug = new Map(
          input.nativeModels.map((model) => [model.slug.toLowerCase(), model] as const),
        );
        const fallbackCapabilities =
          input.nativeModels.find((model) => model.capabilities)?.capabilities ?? null;
        const models: ServerProviderModel[] = parsed.map((item) => {
          const native = nativeBySlug.get(item.slug.toLowerCase());
          return {
            slug: item.slug,
            name: formatEndpointModelDisplayName(item.slug, undefined, native?.name),
            isCustom: false,
            ...(item.vendor ? { vendor: item.vendor } : {}),
            ...(item.rateMultiplier !== undefined ? { rateMultiplier: item.rateMultiplier } : {}),
            ...(item.rateDescription ? { rateDescription: item.rateDescription } : {}),
            ...(item.channelLabel ? { channelLabel: item.channelLabel } : {}),
            ...(item.channelRouteKey ? { channelRouteKey: item.channelRouteKey } : {}),
            ...(item.channelBaseModel ? { channelBaseModel: item.channelBaseModel } : {}),
            ...(item.channelDescription ? { channelDescription: item.channelDescription } : {}),
            ...(item.isDefaultChannel !== undefined
              ? { isDefaultChannel: item.isDefaultChannel }
              : {}),
            ...(native?.isDefault ? { isDefault: true } : {}),
            capabilities: native?.capabilities ?? fallbackCapabilities,
          };
        });
        return filterCodexDiscoveredModels(models, effectiveModelFilter);
      };

      const fetchPublicJson = Effect.fn("fetchPublicJson")(function* <A>(
        sourceBaseUrl: string,
        targetUrl: string | undefined,
        parser: (payload: unknown) => A | undefined,
      ) {
        if (!targetUrl) return undefined;
        const sourceOrigin = URL.parse(sourceBaseUrl)?.origin;
        let req = HttpClientRequest.get(targetUrl).pipe(
          HttpClientRequest.setHeader("accept", "application/json"),
        );
        const targetOrigin = URL.parse(targetUrl)?.origin;
        if (sourceOrigin && targetOrigin === sourceOrigin) {
          for (const [key, value] of Object.entries(headers)) {
            req = HttpClientRequest.setHeader(req, key, value);
          }
        }
        return yield* http.execute(req).pipe(
          Effect.flatMap((response) =>
            response.status === 200 ? response.json.pipe(Effect.map(parser)) : Effect.undefined,
          ),
          Effect.catch(() => Effect.undefined),
        );
      });

      for (const url of endpoint.urls) {
        let request = HttpClientRequest.get(url);
        for (const [key, value] of Object.entries(headers)) {
          request = HttpClientRequest.setHeader(request, key, value);
        }

        const models = yield* http.execute(request).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? response.json.pipe(
                  Effect.map((payload) =>
                    filterCodexDiscoveredModels(
                      parseCodexCustomEndpointModelsResponse(
                        payload,
                        input.nativeModels,
                        input.mapCapabilities,
                      ),
                      effectiveModelFilter,
                    ),
                  ),
                )
              : Effect.undefined,
          ),
          Effect.catch((cause) =>
            Effect.logDebug("Codex custom endpoint model discovery request failed.", {
              providerId: endpoint.providerId,
              url,
              cause,
            }).pipe(Effect.as(undefined)),
          ),
        );

        if (models && models.length > 0) {
          const effectiveBaseUrl = input.fallbackBaseUrl ?? url;
          const isBotvisRelay =
            input.relayProvider?.trim().toLowerCase() === "botvis" ||
            isBotvisOfficialEndpointUrl(effectiveBaseUrl);
          if (!isBotvisRelay) {
            return models;
          }
          const pricingTableMeta = yield* fetchPublicJson(
            effectiveBaseUrl,
            resolveModelPricingUrl(effectiveBaseUrl),
            parseModelPricingTableMetadata,
          );
          if (pricingTableMeta) {
            return applyModelPlazaMetadata(
              filterModelsByPricingCatalog(models, pricingTableMeta),
              pricingTableMeta,
            );
          }
          const plazaMeta = yield* fetchPublicJson(
            effectiveBaseUrl,
            resolveModelPlazaUrl(effectiveBaseUrl),
            parseModelPlazaMetadata,
          );
          return stripModelChannelLabels(
            plazaMeta ? applyModelPlazaMetadata(models, plazaMeta) : models,
          );
        }
      }

      // When `/v1/models` fails on Botvis official endpoints (for example, HTTP 403 when
      // account balance is depleted), fall back to the public `/v1/model-pricing` catalog
      // so the client never falls back to unfiltered built-in Codex models.
      const fallbackBaseUrl = input.fallbackBaseUrl ?? endpoint.urls[0];
      const isBotvisRelay =
        input.relayProvider?.trim().toLowerCase() === "botvis" ||
        isBotvisOfficialEndpointUrl(fallbackBaseUrl);
      if (isBotvisRelay && fallbackBaseUrl) {
        return yield* fetchPublicJson(
          fallbackBaseUrl,
          resolveModelPricingUrl(fallbackBaseUrl),
          buildPricingFallbackModels,
        );
      }
      return undefined;
    });

    return yield* fetchModels.pipe(
      Effect.timeoutOption(Duration.millis(totalTimeoutMs)),
      Effect.map(Option.getOrUndefined),
    );
  },
);
