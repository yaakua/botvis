import {
  getTokenGateway,
  type CustomEndpointModelFilter,
  type ModelCapabilities,
  type ServerProviderModel,
} from "@t3tools/contracts";
import {
  createModelCapabilities,
  formatModelSlugName,
  isSelectableChatModelSlug,
} from "@t3tools/shared/model";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { HttpClient, HttpClientRequest } from "effect/http";

import { customClaudeApiEndpointHost } from "./Drivers/ClaudeSkills.ts";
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
  stripModelChannelPrefix,
} from "./GetTokenModelCatalog.ts";

const CLAUDE_CUSTOM_ENDPOINT_MODELS_TIMEOUT_MS = 5_000;
const ANTHROPIC_VERSION_HEADER = "2023-06-01";
const DEFAULT_CUSTOM_MODEL_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [],
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function buildUrlWithSuffix(base: URL, suffix: string): string {
  const url = new URL(base.toString());
  const normalizedPath = url.pathname.replace(/\/+$/, "");
  if (suffix) {
    url.pathname = `${normalizedPath}${suffix}`;
  } else if (normalizedPath.length > 0) {
    url.pathname = normalizedPath;
  }
  return url.toString();
}

export function resolveClaudeCustomEndpointModelUrls(
  baseUrl: string | undefined,
): ReadonlyArray<string> {
  const trimmed = nonEmptyString(baseUrl);
  if (!trimmed || customClaudeApiEndpointHost(trimmed) === undefined) {
    return [];
  }
  const parsed = URL.parse(trimmed);
  if (!parsed || !/^https?:$/.test(parsed.protocol)) {
    return [];
  }

  const urls: string[] = [];
  const pushUnique = (candidate: string) => {
    if (!urls.includes(candidate)) {
      urls.push(candidate);
    }
  };

  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  if (/\/models$/i.test(normalizedPath)) {
    pushUnique(buildUrlWithSuffix(parsed, ""));
  } else if (/\/v\d+$/i.test(normalizedPath)) {
    pushUnique(buildUrlWithSuffix(parsed, "/models"));
  } else {
    // Prefer standard OpenAI / Anthropic /v1/models first, then fall back to /models.
    pushUnique(buildUrlWithSuffix(parsed, "/v1/models"));
    pushUnique(buildUrlWithSuffix(parsed, "/models"));
  }

  return urls;
}

function buildBuiltInLookup(
  builtInModels: ReadonlyArray<ServerProviderModel>,
): ReadonlyMap<string, ServerProviderModel> {
  const map = new Map<string, ServerProviderModel>();
  for (const model of builtInModels) {
    map.set(model.slug.toLowerCase(), model);
    for (const alias of model.aliases ?? []) {
      const key = alias.toLowerCase();
      if (!map.has(key)) {
        map.set(key, model);
      }
    }
  }
  return map;
}

function formatEndpointModelName(
  slug: string,
  displayName: string | undefined,
  builtInName: string | undefined,
): string {
  const trimmed = nonEmptyString(displayName);
  if (trimmed && trimmed !== slug) {
    return trimmed;
  }
  return builtInName ?? formatModelSlugName(slug);
}

export function parseClaudeCustomEndpointModelsResponse(
  payload: unknown,
  builtInModels: ReadonlyArray<ServerProviderModel>,
  modelFilter?: CustomEndpointModelFilter | undefined,
): ReadonlyArray<ServerProviderModel> | undefined {
  if (!isRecord(payload)) return undefined;
  const rawItems = Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload.models)
      ? payload.models
      : undefined;
  if (!rawItems) return undefined;

  const builtInByKey = buildBuiltInLookup(builtInModels);
  const models: ServerProviderModel[] = [];
  const seen = new Set<string>();

  for (const item of rawItems) {
    if (!isRecord(item)) continue;
    const slug = nonEmptyString(item.id) ?? nonEmptyString(item.slug);
    if (!slug || seen.has(slug) || !isSelectableChatModelSlug(slug)) continue;

    const visibility = nonEmptyString(item.visibility);
    if (visibility !== undefined && visibility !== "list") continue;

    const platform = nonEmptyString(item.platform);
    if (!matchesCustomEndpointModelFilter(slug, modelFilter, platform)) continue;

    seen.add(slug);
    const baseModel = stripModelChannelPrefix(slug);
    const builtIn =
      builtInByKey.get(slug.toLowerCase()) ?? builtInByKey.get(baseModel.toLowerCase());
    const displayName = nonEmptyString(item.display_name) ?? nonEmptyString(item.name);
    const name = formatEndpointModelName(slug, displayName, builtIn?.name);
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
      ...(builtIn?.isDefault && baseModel === slug ? { isDefault: true } : {}),
      capabilities: builtIn?.capabilities ?? DEFAULT_CUSTOM_MODEL_CAPABILITIES,
    });
  }

  return models.length > 0 ? models : undefined;
}

function parseClaudeGetTokenModelChannelsResponse(
  payload: unknown,
  builtInModels: ReadonlyArray<ServerProviderModel>,
  modelFilter?: CustomEndpointModelFilter | undefined,
): ReadonlyArray<ServerProviderModel> | undefined {
  const parsed = parseGetTokenModelChannelsPayload(payload);
  if (!parsed) return undefined;
  const builtInByKey = buildBuiltInLookup(builtInModels);
  const models: ServerProviderModel[] = [];

  for (const item of parsed) {
    if (!matchesCustomEndpointModelFilter(item.slug, modelFilter, item.platform)) {
      continue;
    }
    const builtIn =
      builtInByKey.get(item.slug.toLowerCase()) ?? builtInByKey.get(item.baseModel.toLowerCase());
    models.push({
      slug: item.slug,
      name: item.isDefaultChannel ? (builtIn?.name ?? item.name) : item.name,
      isCustom: false,
      ...(item.vendor ? { vendor: item.vendor } : {}),
      ...(item.rateMultiplier !== undefined ? { rateMultiplier: item.rateMultiplier } : {}),
      ...(item.rateDescription ? { rateDescription: item.rateDescription } : {}),
      ...(item.channel ? { channelLabel: item.channel } : {}),
      ...(item.routeKey ? { channelRouteKey: item.routeKey } : {}),
      ...(!item.isDefaultChannel ? { channelBaseModel: item.baseModel } : {}),
      ...(item.isDefaultChannel ? { isDefaultChannel: true } : {}),
      ...(item.isDefaultChannel && builtIn?.isDefault ? { isDefault: true } : {}),
      capabilities: builtIn?.capabilities ?? DEFAULT_CUSTOM_MODEL_CAPABILITIES,
    });
  }
  return models.length > 0 ? models : undefined;
}

export const discoverClaudeCustomEndpointModels = Effect.fn("discoverClaudeCustomEndpointModels")(
  function* (input: {
    readonly baseUrl?: string | undefined;
    readonly authToken?: string | undefined;
    readonly apiKey?: string | undefined;
    readonly modelFilter?: CustomEndpointModelFilter | undefined;
    readonly relayProvider?: string | undefined;
    readonly builtInModels: ReadonlyArray<ServerProviderModel>;
    readonly timeoutMs?: number;
  }): Effect.fn.Return<ReadonlyArray<ServerProviderModel> | undefined, never, never> {
    const urls = resolveClaudeCustomEndpointModelUrls(input.baseUrl);
    if (urls.length === 0) return undefined;

    const httpOption = yield* Effect.serviceOption(HttpClient.HttpClient);
    if (Option.isNone(httpOption)) return undefined;
    const http = httpOption.value;

    const totalTimeoutMs = Math.max(
      0,
      Math.min(
        input.timeoutMs ?? CLAUDE_CUSTOM_ENDPOINT_MODELS_TIMEOUT_MS,
        CLAUDE_CUSTOM_ENDPOINT_MODELS_TIMEOUT_MS,
      ),
    );
    if (totalTimeoutMs <= 0) return undefined;

    const authToken = nonEmptyString(input.authToken);
    const apiKey = nonEmptyString(input.apiKey);
    const credential = authToken ?? apiKey;

    const headers: Record<string, string> = {
      accept: "application/json",
      "anthropic-version": ANTHROPIC_VERSION_HEADER,
      ...(credential ? { authorization: `Bearer ${credential}` } : {}),
      ...((apiKey ?? authToken) ? { "x-api-key": (apiKey ?? authToken)! } : {}),
    };

    const isGetTokenRelay =
      input.relayProvider?.trim().toLowerCase() === "gettoken" ||
      getTokenGateway(input.baseUrl) !== undefined;
    // GetToken policy: only Claude models run on Claude Code; non-Claude models default to Codex.
    const effectiveModelFilter: CustomEndpointModelFilter | undefined =
      input.modelFilter ?? (isGetTokenRelay ? "claude-only" : undefined);
    const getTokenChannelsUrl = isGetTokenRelay
      ? resolveGetTokenModelChannelsUrl(input.baseUrl)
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
                    parseClaudeGetTokenModelChannelsResponse(
                      payload,
                      input.builtInModels,
                      effectiveModelFilter,
                    ),
                  ),
                )
              : Effect.undefined,
          ),
          Effect.catch((cause) =>
            Effect.logDebug("Claude GetToken model-channels discovery failed.", {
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
        const builtInByKey = buildBuiltInLookup(input.builtInModels);
        const models: ServerProviderModel[] = [];
        for (const item of parsed) {
          if (!matchesCustomEndpointModelFilter(item.slug, effectiveModelFilter, item.vendor)) {
            continue;
          }
          const baseModel = stripModelChannelPrefix(item.slug);
          const builtIn =
            builtInByKey.get(item.slug.toLowerCase()) ?? builtInByKey.get(baseModel.toLowerCase());
          models.push({
            slug: item.slug,
            name: formatEndpointModelName(item.slug, undefined, builtIn?.name),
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
            ...(builtIn?.isDefault && baseModel === item.slug ? { isDefault: true } : {}),
            capabilities: builtIn?.capabilities ?? DEFAULT_CUSTOM_MODEL_CAPABILITIES,
          });
        }
        return models.length > 0 ? models : undefined;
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

      for (const url of urls) {
        let request = HttpClientRequest.get(url);
        for (const [key, value] of Object.entries(headers)) {
          request = HttpClientRequest.setHeader(request, key, value);
        }

        const models = yield* http.execute(request).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? response.json.pipe(
                  Effect.map((payload) =>
                    parseClaudeCustomEndpointModelsResponse(
                      payload,
                      input.builtInModels,
                      effectiveModelFilter,
                    ),
                  ),
                )
              : Effect.undefined,
          ),
          Effect.catch((cause) =>
            Effect.logDebug("Claude custom endpoint model discovery request failed.", {
              url,
              cause,
            }).pipe(Effect.as(undefined)),
          ),
        );

        if (models && models.length > 0) {
          const effectiveBaseUrl = input.baseUrl ?? url;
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
      // so the client never falls back to unfiltered built-in / CLI-cached models.
      const fallbackBaseUrl = input.baseUrl ?? urls[0];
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
