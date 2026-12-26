import { assert, it } from "@effect/vitest";
import {
  AuthProvidersManageScope,
  ProviderDriverKind,
  ProviderInstanceId,
  WS_METHODS,
  clientRpcRequiredScopes,
  type ProviderInstanceConfig,
  type ProviderInstanceMutation,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { NodeServices } from "@effect/platform-node";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { HttpClient, HttpClientResponse } from "effect/http";
import { describe, expect } from "@effect/vitest";

import { requiredScopeForRpcMethod } from "../auth/RpcAuthorization.ts";
import { discoverClaudeCustomEndpointModels } from "./ClaudeCustomEndpointModels.ts";
import { discoverCodexCustomEndpointModels } from "./CodexCustomEndpointModels.ts";
import {
  cancelGetTokenConnect,
  createGetTokenChannelStatsCache,
  createGetTokenConnectFlowStore,
  getTokenBalance,
  getTokenChannelStats,
  importGetTokenProviders,
  pollGetTokenConnect,
  startGetTokenConnect,
  type ImportGetTokenProvidersDeps,
} from "./GetTokenConnectService.ts";
import {
  applyModelPlazaMetadata,
  isClaudeModelSlug,
  parseGetTokenModelChannelsPayload,
  parseModelPlazaMetadata,
  parseModelPricingTableMetadata,
  splitGetTokenModelsForProviders,
} from "./GetTokenModelCatalog.ts";

const SAMPLE_MODEL_CHANNELS = {
  code: 0,
  data: {
    catalog_version: "v5",
    generated_at: "2026-12-22T12:00:00.000Z",
    max_age_seconds: 60,
    refresh_coalesced: false,
    items: [
      {
        model: "gpt-5.4",
        channel: "OpenAI Official",
        route_key: "openai",
        routed_model: "openai/gpt-5.4",
        platform: "openai",
        multiplier: 1,
        default: true,
      },
      // Duplicate of the default channel route must not appear twice.
      {
        model: "gpt-5.4",
        channel: "OpenAI Official",
        route_key: "openai",
        routed_model: "openai/gpt-5.4",
        platform: "openai",
        multiplier: 1,
        default: false,
      },
      // Non-default channel for the same model MUST stay with route_key prefix.
      {
        model: "gpt-5.4",
        channel: "fast-internal",
        description: "Fast Line",
        route_key: "fast",
        routed_model: "fast/gpt-5.4",
        platform: "openai",
        multiplier: 1.2,
        default: false,
      },
      {
        model: "claude-sonnet-4-6",
        channel: "Anthropic Official",
        route_key: "ant",
        routed_model: "ant/claude-sonnet-4-6",
        platform: "anthropic",
        multiplier: 1,
        default: true,
      },
      {
        model: "claude-sonnet-4-6",
        channel: "Bedrock",
        route_key: "bedrock",
        routed_model: "bedrock/claude-sonnet-4-6",
        platform: "anthropic",
        multiplier: 0.9,
        default: false,
      },
      {
        model: "gemini-2.5-pro",
        channel: "Google",
        route_key: "",
        routed_model: "gemini-2.5-pro",
        platform: "gemini",
        multiplier: 1,
        default: true,
      },
      {
        model: "deepseek-r1",
        channel: "DeepSeek Direct",
        route_key: "ds",
        routed_model: "ds/deepseek-r1",
        platform: "openai",
        multiplier: 0.5,
        default: false,
      },
      {
        model: "deepseek-v4.1-flash",
        channel: "Domestic Promo",
        description: "国模特惠",
        route_key: "guomo",
        routed_model: "guomo/deepseek-v4.1-flash",
        platform: "anthropic",
        multiplier: 0.17,
        default: true,
      },
      {
        model: "gemini-4-carbon",
        channel: "Default Channel",
        description: "默认渠道",
        route_key: "default",
        routed_model: "default/gemini-4-carbon",
        platform: "anthropic",
        multiplier: 1.3,
        default: true,
      },
    ],
  },
};

function makeFakeServerSettings(initialInstances: Record<string, ProviderInstanceConfig> = {}) {
  const instances = new Map<string, ProviderInstanceConfig>(Object.entries(initialInstances));
  const mutations: ProviderInstanceMutation[] = [];

  const serverSettings = {
    getSettings: Effect.sync(
      () =>
        ({
          providerInstances: Object.fromEntries(instances.entries()),
        }) as unknown as Effect.Success<
          ImportGetTokenProvidersDeps["serverSettings"]["getSettings"]
        >,
    ),
    updateProviderInstance: (mutation: ProviderInstanceMutation) =>
      Effect.sync(() => {
        mutations.push(mutation);
        if (mutation.operation === "remove") {
          instances.delete(mutation.instanceId);
        } else if (mutation.operation !== "setGetTokenGateway") {
          instances.set(mutation.instanceId, mutation.instance);
        }
        return {} as Effect.Success<
          ReturnType<ImportGetTokenProvidersDeps["serverSettings"]["updateProviderInstance"]>
        >;
      }),
  } as unknown as ImportGetTokenProvidersDeps["serverSettings"];

  return { serverSettings, instances, mutations };
}

describe("GetTokenModelCatalog", () => {
  it("keeps bare slugs for default channels, retains non-default routed slugs, avoids duplicates, and splits Claude vs Codex", () => {
    const parsed = parseGetTokenModelChannelsPayload(SAMPLE_MODEL_CHANNELS);
    expect(parsed).toBeDefined();
    expect(parsed?.map((item) => item.slug)).toEqual([
      "gpt-5.4",
      "claude-sonnet-4-6",
      "gemini-2.5-pro",
      "deepseek-v4.1-flash",
      "gemini-4-carbon",
      "fast/gpt-5.4",
      "bedrock/claude-sonnet-4-6",
      "ds/deepseek-r1",
    ]);

    const { codexModels, claudeModels } = splitGetTokenModelsForProviders(parsed!);
    expect(codexModels.map((item) => item.slug)).toEqual([
      "gpt-5.4",
      "gemini-2.5-pro",
      "deepseek-v4.1-flash",
      "gemini-4-carbon",
      "fast/gpt-5.4",
      "ds/deepseek-r1",
    ]);
    expect(claudeModels.map((item) => item.slug)).toEqual([
      "claude-sonnet-4-6",
      "bedrock/claude-sonnet-4-6",
    ]);

    expect(isClaudeModelSlug("bedrock/claude-opus-4-6")).toBe(true);
    expect(isClaudeModelSlug("us.anthropic.claude-opus-4-6-v1")).toBe(true);
    expect(isClaudeModelSlug("deepseek-v4.1-flash", "anthropic")).toBe(false);
    expect(isClaudeModelSlug("gemini-4-carbon", "anthropic")).toBe(false);
    expect(isClaudeModelSlug("custom/model", "anthropic")).toBe(false);
    expect(isClaudeModelSlug("gpt-5.4", "openai")).toBe(false);
    expect(isClaudeModelSlug("ds/deepseek-r1", "openai")).toBe(false);
  });
});

it.layer(NodeServices.layer)("GetToken custom endpoint model discovery", (it) => {
  it.effect("discovers and filters GetToken model channels separately for Codex and Claude", () =>
    Effect.gen(function* () {
      const requestedUrls: string[] = [];
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          requestedUrls.push(request.url);
          return HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify(SAMPLE_MODEL_CHANNELS), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }),
      );

      const codexCapabilities = createModelCapabilities({ optionDescriptors: [] });
      const claudeCapabilities = createModelCapabilities({ optionDescriptors: [] });
      const nativeCodexModels: ReadonlyArray<ServerProviderModel> = [
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          isCustom: false,
          isDefault: true,
          capabilities: codexCapabilities,
        },
      ];
      const builtInClaudeModels: ReadonlyArray<ServerProviderModel> = [
        {
          slug: "claude-sonnet-4-6",
          name: "Claude Sonnet 4.6",
          isCustom: false,
          isDefault: true,
          capabilities: claudeCapabilities,
        },
      ];

      const codexModels = yield* discoverCodexCustomEndpointModels({
        config: {},
        environment: { OPENAI_API_KEY: "sk-gt-test" },
        fallbackBaseUrl: "https://api.clawto.link",
        modelFilter: "non-claude",
        relayProvider: "gettoken",
        nativeModels: nativeCodexModels,
        mapCapabilities: () => codexCapabilities,
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));

      const claudeModels = yield* discoverClaudeCustomEndpointModels({
        baseUrl: "https://api.clawto.link",
        authToken: "sk-gt-test",
        modelFilter: "claude-only",
        relayProvider: "gettoken",
        builtInModels: builtInClaudeModels,
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));

      assert.deepStrictEqual(requestedUrls, [
        "https://api.clawto.link/v1/model-channels?include_stats=false",
        "https://api.clawto.link/v1/model-channels?include_stats=false",
      ]);
      assert.deepStrictEqual(
        codexModels?.map((m) => m.slug),
        [
          "gpt-5.4",
          "gemini-2.5-pro",
          "deepseek-v4.1-flash",
          "gemini-4-carbon",
          "fast/gpt-5.4",
          "ds/deepseek-r1",
        ],
      );
      assert.strictEqual(codexModels?.[0]?.vendor, "openai");
      assert.strictEqual(codexModels?.[0]?.channelRouteKey, "openai");
      assert.strictEqual(codexModels?.[2]?.channelRouteKey, "guomo");
      assert.strictEqual(codexModels?.[2]?.channelLabel, "国模特惠");
      assert.strictEqual(codexModels?.[3]?.channelRouteKey, "default");
      assert.strictEqual(codexModels?.[3]?.channelLabel, "默认渠道");
      assert.strictEqual(codexModels?.[4]?.channelRouteKey, "fast");
      assert.strictEqual(claudeModels?.[1]?.channelRouteKey, "bedrock");
      assert.strictEqual(codexModels?.[0]?.rateMultiplier, 1);
      assert.strictEqual(codexModels?.[4]?.rateMultiplier, 1.2);
      assert.strictEqual(codexModels?.[4]?.channelLabel, "Fast Line");
      assert.strictEqual(codexModels?.[5]?.rateMultiplier, 0.5);
      assert.deepStrictEqual(
        claudeModels?.map((m) => m.slug),
        ["claude-sonnet-4-6", "bedrock/claude-sonnet-4-6"],
      );
      assert.strictEqual(claudeModels?.[0]?.isDefault, true);
      assert.strictEqual(claudeModels?.[1]?.capabilities, claudeCapabilities);
      assert.strictEqual(claudeModels?.[1]?.rateMultiplier, 0.9);
      assert.strictEqual(claudeModels?.[1]?.channelLabel, "Bedrock");
    }),
  );

  it.effect("enriches models with lowest effective rate multiplier from Sub2API model-plaza", () =>
    Effect.sync(() => {
      const metadata = parseModelPlazaMetadata({
        data: {
          groups: [
            {
              name: "Standard Group",
              platform: "openai",
              rate_multiplier: 1.5,
              models: [{ name: "gpt-5.4", platform: "openai" }],
            },
            {
              name: "Discount Group",
              platform: "openai",
              rate_multiplier: 0.6,
              models: [
                { name: "gpt-5.4", platform: "openai" },
                { name: "deepseek-r1", platform: "deepseek" },
              ],
            },
          ],
        },
      });
      assert.ok(metadata);
      const enriched = applyModelPlazaMetadata(
        [
          { slug: "gpt-5.4", name: "GPT-5.4" },
          { slug: "ds/deepseek-r1", name: "DeepSeek R1" },
        ],
        metadata,
      );
      assert.deepStrictEqual(enriched, [
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          vendor: "openai",
          rateMultiplier: 0.6,
          channelLabel: "Discount Group",
        },
        {
          slug: "ds/deepseek-r1",
          name: "DeepSeek R1",
          vendor: "deepseek",
          rateMultiplier: 0.6,
          channelLabel: "Discount Group",
        },
      ]);
    }),
  );

  it.effect(
    "parses cached /v1/model-pricing table metadata from botvis-sub2api including aliases and legacy api.botvis.dev fallback",
    () =>
      Effect.gen(function* () {
        const pricingPayload = {
          baselineModelCode: "minimax-m4",
          models: [
            {
              modelCode: "MiniMax-M4",
              vendor: "minimax",
              channelSource: "tencent_tokenhub",
              consumptionSpeed: 0.25,
              rateDescription: "0.25×",
            },
            {
              modelCode: "deepseek-v4.1-flash",
              vendor: "deepseek",
              channelSource: "tencent_tokenhub",
              consumptionSpeed: 0.2,
              rateDescription: "0.2×",
              aliases: ["deepseek-v4.1-flash-1214", "deepseek/deepseek-flash"],
            },
            {
              modelCode: "disabled-model",
              vendor: "openai",
              enabled: false,
            },
            {
              modelCode: "per-image-model",
              vendor: "openai",
              billingMode: "per_image",
            },
          ],
        };
        const metadata = parseModelPricingTableMetadata(pricingPayload);
        assert.ok(metadata);
        const enriched = applyModelPlazaMetadata(
          [
            { slug: "MiniMax-M4", name: "MiniMax M4" },
            { slug: "deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash" },
            { slug: "deepseek/deepseek-flash", name: "DeepSeek Flash" },
          ],
          metadata,
        );
        assert.deepStrictEqual(enriched, [
          {
            slug: "MiniMax-M4",
            name: "MiniMax M4",
            vendor: "minimax",
            rateMultiplier: 0.25,
            rateDescription: "0.25×",
          },
          {
            slug: "deepseek-v4.1-flash-1214",
            name: "DeepSeek V4.1 Flash",
            vendor: "deepseek",
            rateMultiplier: 0.2,
            rateDescription: "0.2×",
          },
          {
            slug: "deepseek/deepseek-flash",
            name: "DeepSeek Flash",
            vendor: "deepseek",
            rateMultiplier: 0.2,
            rateDescription: "0.2×",
          },
        ]);

        const requested: Array<{ url: string; auth: string | undefined }> = [];
        const http = HttpClient.make((request) =>
          Effect.sync(() => {
            requested.push({ url: request.url, auth: request.headers.authorization });
            if (request.url.endsWith("/models")) {
              return HttpClientResponse.fromWeb(
                request,
                Response.json({
                  object: "list",
                  data: [
                    {
                      id: "deepseek-v4.1-flash-1214",
                      owned_by: "deepseek",
                      channel: "tencent_tokenhub",
                      rate_multiplier: 0.2,
                    },
                    {
                      id: "deepseek-v4.1-flash",
                      owned_by: "deepseek",
                      channel: "tencent_tokenhub",
                      rate_multiplier: 0.2,
                    },
                    {
                      id: "deepseek/deepseek-flash",
                      owned_by: "deepseek",
                      channel: "tencent_tokenhub",
                      rate_multiplier: 0.2,
                    },
                    { id: "glm-*" },
                    { id: "gpt-image-2.6-flare" },
                    { id: "phantom-unpriced-model" },
                    { id: "disabled-model" },
                    { id: "per-image-model" },
                  ],
                }),
              );
            }
            if (request.url === "https://tokenapi.youidian.com/v1/model-pricing") {
              return HttpClientResponse.fromWeb(request, Response.json(pricingPayload));
            }
            return HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 }));
          }),
        );

        // Even without explicit relayProvider, legacy api.botvis.dev resolves pricing on tokenapi.youidian.com without forwarding auth cross-origin.
        const codexModels = yield* discoverCodexCustomEndpointModels({
          config: {},
          environment: { OPENAI_API_KEY: "sk-botvis-secret" },
          fallbackBaseUrl: "https://api.botvis.dev/v1/llm",
          nativeModels: [],
          mapCapabilities: () => createModelCapabilities({ optionDescriptors: [] }),
        }).pipe(Effect.provideService(HttpClient.HttpClient, http));

        const claudeModels = yield* discoverClaudeCustomEndpointModels({
          baseUrl: "https://tokenapi.youidian.com/v1",
          authToken: "sk-botvis-secret",
          builtInModels: [],
        }).pipe(Effect.provideService(HttpClient.HttpClient, http));

        // Multiple aliases from /v1/models collapse to the single primary modelCode and strip upstream channel metadata.
        assert.strictEqual(codexModels?.length, 1);
        assert.strictEqual(codexModels?.[0]?.slug, "deepseek-v4.1-flash");
        assert.strictEqual(codexModels?.[0]?.rateMultiplier, 0.2);
        assert.strictEqual(codexModels?.[0]?.rateDescription, "0.2×");
        assert.strictEqual(codexModels?.[0]?.vendor, "deepseek");
        assert.strictEqual(codexModels?.[0]?.channelLabel, undefined);
        assert.strictEqual(claudeModels?.length, 1);
        assert.strictEqual(claudeModels?.[0]?.slug, "deepseek-v4.1-flash");
        assert.strictEqual(claudeModels?.[0]?.rateMultiplier, 0.2);
        assert.strictEqual(claudeModels?.[0]?.rateDescription, "0.2×");
        assert.strictEqual(claudeModels?.[0]?.channelLabel, undefined);
        const crossOriginPricingReq = requested.find(
          (entry) =>
            entry.url === "https://tokenapi.youidian.com/v1/model-pricing" &&
            entry.auth === undefined,
        );
        assert.isDefined(crossOriginPricingReq);
      }),
  );

  it.effect(
    "falls back to public Botvis /v1/model-pricing when /v1/models fails with 403 insufficient balance",
    () =>
      Effect.gen(function* () {
        const pricingPayload = {
          models: [
            {
              modelCode: "gpt-6.3-astra",
              vendor: "openai",
              channelSource: "apimart",
              billingMode: "token",
              consumptionSpeed: 1,
              rateDescription: "1×",
              enabled: true,
            },
            {
              modelCode: "claude-opus-5-6",
              vendor: "anthropic",
              channelSource: "apimart",
              billingMode: "token",
              consumptionSpeed: 0.6,
              rateDescription: "0.6×",
              enabled: true,
            },
            {
              modelCode: "gpt-5.2",
              vendor: "openai",
              channelSource: "apimart",
              billingMode: "token",
              consumptionSpeed: 0.2,
              enabled: false,
            },
            {
              modelCode: "gpt-image-2.6-flare",
              vendor: "openai",
              channelSource: "apimart",
              billingMode: "per_call",
              enabled: true,
            },
          ],
        };

        const http = HttpClient.make((request) =>
          Effect.sync(() => {
            if (request.url.endsWith("/models")) {
              return HttpClientResponse.fromWeb(
                request,
                Response.json(
                  { code: "INSUFFICIENT_BALANCE", message: "Insufficient account balance" },
                  { status: 403 },
                ),
              );
            }
            if (request.url === "https://tokenapi.youidian.com/v1/model-pricing") {
              return HttpClientResponse.fromWeb(request, Response.json(pricingPayload));
            }
            return HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 }));
          }),
        );

        const codexModels = yield* discoverCodexCustomEndpointModels({
          config: {},
          environment: { OPENAI_API_KEY: "sk-botvis-zero-balance" },
          fallbackBaseUrl: "https://tokenapi.youidian.com/v1",
          relayProvider: "botvis",
          modelFilter: "all",
          nativeModels: [],
          mapCapabilities: () => createModelCapabilities({ optionDescriptors: [] }),
        }).pipe(Effect.provideService(HttpClient.HttpClient, http));

        const claudeModels = yield* discoverClaudeCustomEndpointModels({
          baseUrl: "https://tokenapi.youidian.com",
          authToken: "sk-botvis-zero-balance",
          relayProvider: "botvis",
          modelFilter: "all",
          builtInModels: [],
        }).pipe(Effect.provideService(HttpClient.HttpClient, http));

        assert.deepStrictEqual(
          codexModels?.map((m) => m.slug),
          ["gpt-6.3-astra", "claude-opus-5-6"],
        );
        assert.strictEqual(codexModels?.[0]?.rateDescription, "1×");
        assert.strictEqual(codexModels?.[0]?.channelLabel, undefined);
        assert.deepStrictEqual(
          claudeModels?.map((m) => m.slug),
          ["gpt-6.3-astra", "claude-opus-5-6"],
        );
        assert.strictEqual(claudeModels?.[1]?.rateDescription, "0.6×");
        assert.strictEqual(claudeModels?.[1]?.channelLabel, undefined);
      }),
  );
});

const testSecureRandom = SecureRandom.make((size) => {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return bytes;
});

describe("GetTokenConnectService", () => {
  it.effect(
    "reads the selected gateway balance without confusing key and subscription limits with cash",
    () =>
      Effect.gen(function* () {
        const instanceId = ProviderInstanceId.make("claudeAgent_gettoken");
        const instance = {
          driver: ProviderDriverKind.make("claudeAgent"),
          config: { apiBaseUrl: "https://api2.clawto.link/v1/" },
          environment: [{ name: "ANTHROPIC_AUTH_TOKEN", value: "test-only", sensitive: true }],
        };
        const { serverSettings, instances } = makeFakeServerSettings({ [instanceId]: instance });
        const requests: string[] = [];
        let payload: unknown;
        const http = HttpClient.make((request) =>
          Effect.sync(() => {
            requests.push(request.url);
            assert.strictEqual(request.headers.authorization, "Bearer test-only");
            return HttpClientResponse.fromWeb(request, Response.json(payload));
          }),
        );
        const read = getTokenBalance({ instanceId }, serverSettings).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        payload = { remaining: 0, unit: "USD", extra: "Wallet balance: $0.00" };
        assert.deepStrictEqual(yield* read, { kind: "wallet", remaining: 0 });
        payload = { remaining: 5, unit: "USD", planName: "Pro" };
        assert.deepStrictEqual(yield* read, { kind: "subscription", remaining: 5 });
        payload = { remaining: 1.2, unit: "USD", extra: "API key quota: $1.00 used" };
        assert.deepStrictEqual(yield* read, { kind: "key", remaining: 1.2 });
        payload = { error: "unavailable" };
        assert.isNull(yield* read);
        instances.set(instanceId, {
          ...instance,
          config: { apiBaseUrl: "https://custom.example" },
        });
        assert.isNull(yield* read);
        assert.deepStrictEqual(requests, Array(4).fill("https://api2.clawto.link/v1/user/balance"));
      }),
  );

  it.effect(
    "fetches, caches, and force-refreshes 30-minute GetToken channel monitoring stats without skewing backwards",
    () =>
      Effect.gen(function* () {
        const instanceId = ProviderInstanceId.make("codex_gettoken");
        const instance = {
          driver: ProviderDriverKind.make("codex"),
          config: { apiBaseUrl: "https://api.clawto.link/v1" },
          environment: [{ name: "OPENAI_API_KEY", value: "gt-stats-key", sensitive: true }],
        };
        const { serverSettings, instances } = makeFakeServerSettings({ [instanceId]: instance });
        const cache = createGetTokenChannelStatsCache();
        const requests: Array<{ url: string; cacheControl: string | undefined }> = [];
        const bins = Array.from({ length: 30 }, (_, index) => ({
          success: index % 5 === 0 ? 4 : 1,
          failure: index === 29 ? 1 : 0,
          ttft_ms_sum: 800,
          ttft_samples: 2,
        }));
        let generatedAt = "2026-10-09T12:30:00Z";
        let cacheRefreshed = false;
        let avgTtftMs: number | null = 420.5;
        let responseCode = 0;

        const http = HttpClient.make((request) =>
          Effect.sync(() => {
            requests.push({
              url: request.url,
              cacheControl: request.headers["cache-control"],
            });
            assert.strictEqual(request.headers.authorization, "Bearer gt-stats-key");
            return HttpClientResponse.fromWeb(
              request,
              Response.json({
                code: responseCode,
                message: "success",
                data: {
                  generated_at: generatedAt,
                  window_start: "2026-10-09T12:00:00Z",
                  window_end: generatedAt,
                  window_seconds: 1800,
                  bucket_seconds: 60,
                  max_age_seconds: 180,
                  refresh_interval_seconds: 30,
                  source: "channel_monitor",
                  cache_refreshed: cacheRefreshed,
                  items: [
                    {
                      model: "gpt-6.3-astra",
                      route_key: "main",
                      routed_model: "main/gpt-6.3-astra",
                      attribution: "exact",
                      bins,
                      success: 48,
                      failure: 1,
                      success_rate: 48 / 49,
                      avg_ttft_ms: avgTtftMs,
                      ttft_samples: 40,
                      avg_duration_ms: 4200,
                      duration_samples: 48,
                    },
                  ],
                },
              }),
            );
          }),
        );

        const first = yield* getTokenChannelStats({ instanceId }, serverSettings, { cache }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        assert.isNotNull(first);
        assert.strictEqual(first?.generatedAt, "2026-10-09T12:30:00Z");
        assert.strictEqual(first?.items[0]?.routedModel, "main/gpt-6.3-astra");
        assert.strictEqual(first?.items[0]?.avgTtftMs, 420.5);
        assert.strictEqual(first?.items[0]?.avgDurationMs, 4200);
        assert.strictEqual(first?.items[0]?.bins.length, 30);

        // Cached within 30s TTL: does not re-hit upstream.
        const second = yield* getTokenChannelStats({ instanceId }, serverSettings, { cache }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        assert.strictEqual(requests.length, 1);
        assert.deepStrictEqual(second, first);

        // Force refresh bypasses cache, sets no-cache headers, and preserves null avg_ttft_ms (never 0).
        generatedAt = "2026-10-09T12:31:00Z";
        cacheRefreshed = true;
        avgTtftMs = null;
        const refreshed = yield* getTokenChannelStats(
          { instanceId, forceRefresh: true },
          serverSettings,
          { cache },
        ).pipe(Effect.provideService(HttpClient.HttpClient, http));
        assert.strictEqual(requests.length, 2);
        assert.strictEqual(
          requests[1]?.url,
          "https://api.clawto.link/v1/model-channels/stats?window_minutes=30&source=channel_monitor&force_refresh=true",
        );
        assert.strictEqual(requests[1]?.cacheControl, "no-cache, no-store");
        assert.strictEqual(refreshed?.generatedAt, "2026-10-09T12:31:00Z");
        assert.strictEqual(refreshed?.cacheRefreshed, true);
        assert.isNull(refreshed?.items[0]?.avgTtftMs);

        // Replica skew: an older snapshot returned on force refresh never regresses the cached newer snapshot.
        generatedAt = "2026-10-09T12:29:00Z";
        const skewSafe = yield* getTokenChannelStats(
          { instanceId, forceRefresh: true },
          serverSettings,
          { cache },
        ).pipe(Effect.provideService(HttpClient.HttpClient, http));
        assert.strictEqual(skewSafe?.generatedAt, "2026-10-09T12:31:00Z");

        // Non-zero API code or non-GetToken custom URL fails gracefully to null.
        responseCode = 1;
        assert.isNull(
          yield* getTokenChannelStats({ instanceId, forceRefresh: true }, serverSettings, {
            cache,
          }).pipe(Effect.provideService(HttpClient.HttpClient, http)),
        );
        instances.set(instanceId, {
          ...instance,
          config: { apiBaseUrl: "https://other.example/v1" },
        });
        assert.isNull(
          yield* getTokenChannelStats({ instanceId }, serverSettings, { cache }).pipe(
            Effect.provideService(HttpClient.HttpClient, http),
          ),
        );
      }),
  );

  it.effect(
    "resolves default Claude and Codex CLI home GetToken credentials and retries balance with a channel model",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempHome = yield* fs.makeTempDirectoryScoped();
        const claudeDir = path.join(tempHome, ".claude");
        const codexDir = path.join(tempHome, ".codex");
        yield* fs.makeDirectory(claudeDir, { recursive: true });
        yield* fs.makeDirectory(codexDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(claudeDir, "settings.json"),
          JSON.stringify({
            env: {
              ANTHROPIC_BASE_URL: "https://api.clawto.link",
              ANTHROPIC_AUTH_TOKEN: "gt-claude-home-key",
            },
          }),
        );
        yield* fs.writeFileString(
          path.join(codexDir, "config.toml"),
          [
            'model_provider = "gettoken"',
            "",
            "[model_providers.gettoken]",
            'base_url = "https://api2.clawto.link/v1"',
          ].join("\n"),
        );
        yield* fs.writeFileString(
          path.join(codexDir, "auth.json"),
          JSON.stringify({ OPENAI_API_KEY: "gt-codex-home-key" }),
        );

        // Neither default `claudeAgent` nor `codex` is explicitly in serverSettings.providerInstances.
        const { serverSettings } = makeFakeServerSettings({});
        const cache = createGetTokenChannelStatsCache();
        const requests: Array<{ url: string; auth: string | undefined }> = [];
        const bins = Array.from({ length: 30 }, () => ({ success: 2, failure: 0 }));

        const http = HttpClient.make((request) =>
          Effect.sync(() => {
            requests.push({ url: request.url, auth: request.headers.authorization });
            const url = new URL(request.url);
            if (url.pathname === "/v1/user/balance") {
              if (!url.searchParams.get("model")) {
                return HttpClientResponse.fromWeb(
                  request,
                  Response.json(
                    {
                      error: {
                        code: "model_not_found",
                        message: "model is required to select a default channel",
                        type: "invalid_request_error",
                      },
                    },
                    { status: 400 },
                  ),
                );
              }
              return HttpClientResponse.fromWeb(
                request,
                Response.json({
                  extra: "Wallet balance: $42.50",
                  remaining: 42.5,
                  unit: "USD",
                }),
              );
            }
            if (url.pathname === "/v1/model-channels") {
              return HttpClientResponse.fromWeb(
                request,
                Response.json({
                  code: 0,
                  data: {
                    items: [
                      {
                        model: "claude-opus-5-5",
                        route_key: "claude-stable",
                        routed_model: "claude-stable/claude-opus-5-5",
                        platform: "anthropic",
                        default: true,
                      },
                    ],
                  },
                }),
              );
            }
            if (url.pathname === "/v1/model-channels/stats") {
              return HttpClientResponse.fromWeb(
                request,
                Response.json({
                  code: 0,
                  data: {
                    generated_at: "2026-12-25T07:00:00Z",
                    window_start: "2026-12-25T06:30:00Z",
                    window_end: "2026-12-25T07:00:00Z",
                    window_seconds: 1800,
                    bucket_seconds: 60,
                    source: "channel_monitor",
                    items: [
                      // Malformed entry should be skipped rather than wiping out valid items.
                      { model: "", route_key: "broken", routed_model: "broken/", bins: [] },
                      {
                        model: "deepseek-v4.1-flash",
                        route_key: "china",
                        routed_model: "china/deepseek-v4.1-flash",
                        attribution: "exact",
                        bins,
                        success: 60,
                        failure: 0,
                        success_rate: 1,
                        avg_ttft_ms: 1200,
                        ttft_samples: 60,
                      },
                    ],
                  },
                }),
              );
            }
            return HttpClientResponse.fromWeb(request, Response.json({}, { status: 404 }));
          }),
        );

        const runEnv = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) =>
          effect.pipe(
            Effect.provideService(HttpClient.HttpClient, http),
            Effect.provideService(HostProcess.HomeDirectory, tempHome),
            Effect.provideService(HostProcess.Environment, {}),
          );

        const claudeBalance = yield* runEnv(
          getTokenBalance({ instanceId: ProviderInstanceId.make("claudeAgent") }, serverSettings, {
            cache,
          }),
        );
        assert.deepStrictEqual(claudeBalance, { kind: "wallet", remaining: 42.5 });

        // Subsequent balance call reuses the cached balance model without a 400 roundtrip.
        const secondBalance = yield* runEnv(
          getTokenBalance({ instanceId: ProviderInstanceId.make("claudeAgent") }, serverSettings, {
            cache,
          }),
        );
        assert.deepStrictEqual(secondBalance, { kind: "wallet", remaining: 42.5 });

        const claudeStats = yield* runEnv(
          getTokenChannelStats(
            { instanceId: ProviderInstanceId.make("claudeAgent") },
            serverSettings,
            { cache },
          ),
        );
        assert.isNotNull(claudeStats);
        assert.strictEqual(claudeStats?.items.length, 1);
        assert.strictEqual(claudeStats?.items[0]?.routedModel, "china/deepseek-v4.1-flash");

        const codexStats = yield* runEnv(
          getTokenChannelStats({ instanceId: ProviderInstanceId.make("codex") }, serverSettings, {
            cache,
          }),
        );
        assert.isNotNull(codexStats);
        assert.strictEqual(codexStats?.items[0]?.routedModel, "china/deepseek-v4.1-flash");

        assert.deepStrictEqual(requests, [
          {
            url: "https://api.clawto.link/v1/user/balance",
            auth: "Bearer gt-claude-home-key",
          },
          {
            url: "https://api.clawto.link/v1/model-channels?include_stats=false",
            auth: "Bearer gt-claude-home-key",
          },
          {
            url: "https://api.clawto.link/v1/user/balance?model=claude-opus-5-5",
            auth: "Bearer gt-claude-home-key",
          },
          {
            url: "https://api.clawto.link/v1/user/balance?model=claude-opus-5-5",
            auth: "Bearer gt-claude-home-key",
          },
          {
            url: "https://api.clawto.link/v1/model-channels/stats?window_minutes=30&source=channel_monitor",
            auth: "Bearer gt-claude-home-key",
          },
          {
            url: "https://api2.clawto.link/v1/model-channels/stats?window_minutes=30&source=channel_monitor",
            auth: "Bearer gt-codex-home-key",
          },
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "evicts a failing cached balance model and falls back across diversified default channels",
    () =>
      Effect.gen(function* () {
        const instanceId = ProviderInstanceId.make("claudeAgent_gettoken");
        const { serverSettings } = makeFakeServerSettings({
          [instanceId]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            config: { apiBaseUrl: "https://api.clawto.link" },
            environment: [
              { name: "ANTHROPIC_AUTH_TOKEN", value: "gt-fallback-key", sensitive: true },
            ],
          },
        });
        const cache = createGetTokenChannelStatsCache();
        cache.balanceModels.set("cn\0gt-fallback-key", "stalled-cached-model");
        const requestedUrls: string[] = [];

        const http = HttpClient.make((request) =>
          Effect.sync(() => {
            requestedUrls.push(request.url);
            const url = new URL(request.url);
            if (url.pathname === "/v1/model-channels") {
              return HttpClientResponse.fromWeb(
                request,
                Response.json({
                  items: [
                    {
                      model: "claude-opus-5-5",
                      route_key: "claude-stable",
                      default: true,
                      platform: "anthropic",
                    },
                    {
                      model: "gpt-6.3-astra",
                      route_key: "default",
                      default: true,
                      platform: "openai",
                    },
                  ],
                }),
              );
            }
            if (url.pathname === "/v1/user/balance") {
              const model = url.searchParams.get("model");
              if (model === "gpt-6.3-astra") {
                return HttpClientResponse.fromWeb(
                  request,
                  Response.json({
                    remaining: 168.77,
                    unit: "USD",
                    extra: "Wallet balance: $168.77",
                  }),
                );
              }
              return HttpClientResponse.fromWeb(
                request,
                Response.json({ error: "timeout" }, { status: 504 }),
              );
            }
            return HttpClientResponse.fromWeb(request, Response.json({}, { status: 404 }));
          }),
        );

        const first = yield* getTokenBalance({ instanceId }, serverSettings, { cache }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        assert.deepStrictEqual(first, { kind: "wallet", remaining: 168.77 });

        // Working fallback model is cached so the next balance call succeeds on the first request.
        const second = yield* getTokenBalance({ instanceId }, serverSettings, { cache }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        assert.deepStrictEqual(second, { kind: "wallet", remaining: 168.77 });

        assert.deepStrictEqual(requestedUrls, [
          "https://api.clawto.link/v1/user/balance?model=stalled-cached-model",
          "https://api.clawto.link/v1/model-channels?include_stats=false",
          "https://api.clawto.link/v1/user/balance?model=claude-opus-5-5",
          "https://api.clawto.link/v1/user/balance?model=gpt-6.3-astra",
          "https://api.clawto.link/v1/user/balance?model=gpt-6.3-astra",
        ]);
      }),
  );

  it("guards all GetToken connect RPCs with AuthProvidersManageScope", () => {
    for (const method of [
      WS_METHODS.providerGetTokenBalance,
      WS_METHODS.providerGetTokenChannelStats,
      WS_METHODS.providerGetTokenConnectStart,
      WS_METHODS.providerGetTokenConnectPoll,
      WS_METHODS.providerGetTokenConnectImport,
      WS_METHODS.providerGetTokenConnectCancel,
    ]) {
      expect(clientRpcRequiredScopes(method, {})).toEqual([AuthProvidersManageScope]);
      expect(requiredScopeForRpcMethod(method)).toBe(AuthProvidersManageScope);
    }
  });

  it.effect(
    "runs start -> pending -> approved -> importProviders end-to-end and cleans up flow state",
    () =>
      Effect.gen(function* () {
        const store = createGetTokenConnectFlowStore();
        const { serverSettings, instances } = makeFakeServerSettings();
        let pollCount = 0;

        const http = HttpClient.make((request) =>
          Effect.sync(() => {
            const url = new URL(request.url);
            if (request.method === "POST" && url.pathname === "/api/desktop/connect/sessions") {
              return HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    success: true,
                    ok: true,
                    data: {
                      sessionId: "sess_123",
                      pollToken: "poll_secret_xyz",
                      authorizeUrl: "https://gettoken.dev/auth/client-connect?session=sess_123",
                      expiresAt: "2099-01-01T00:00:00.000Z",
                      pollIntervalMs: 1500,
                    },
                  }),
                  { status: 201, headers: { "content-type": "application/json" } },
                ),
              );
            }

            if (
              request.method === "GET" &&
              url.pathname === "/api/desktop/connect/sessions/sess_123"
            ) {
              expect(request.headers["x-connect-poll-token"]).toBe("poll_secret_xyz");
              pollCount += 1;
              const body =
                pollCount === 1
                  ? {
                      success: true,
                      ok: true,
                      data: { status: "pending", expiresAt: "2099-01-01T00:00:00.000Z" },
                    }
                  : {
                      success: true,
                      ok: true,
                      data: {
                        status: "approved",
                        accessToken: "desktop_token_abc",
                        tokenType: "Bearer",
                        expiresAt: "2099-01-01T00:00:00.000Z",
                      },
                    };
              return HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify(body), {
                  status: 200,
                  headers: { "content-type": "application/json" },
                }),
              );
            }

            if (request.method === "GET" && url.pathname === "/api/desktop/bootstrap") {
              expect(request.headers.authorization).toBe("Bearer desktop_token_abc");
              return HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    success: true,
                    ok: true,
                    data: {
                      user: { id: 1, name: "Yang", email: "yang@example.com" },
                      apiKeys: [
                        { id: 10, name: "Codex++", masked: "sk-gt••••1234", isDefault: true },
                      ],
                      recommendedApiKeyId: 10,
                      gateway: { baseUrl: "https://api.clawto.link", protocol: "responses" },
                    },
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                ),
              );
            }

            if (request.method === "GET" && url.pathname === "/api/desktop/model-channels") {
              expect(url.searchParams.get("apiKeyId")).toBe("10");
              return HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    success: true,
                    ok: true,
                    data: SAMPLE_MODEL_CHANNELS.data,
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                ),
              );
            }

            if (request.method === "POST" && url.pathname === "/api/desktop/bootstrap/credential") {
              return HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    success: true,
                    ok: true,
                    data: {
                      user: { id: 1, name: "Yang", email: "yang@example.com" },
                      credential: {
                        apiKey: "sk-gt-real-secret-key",
                        baseUrl: "https://api.clawto.link",
                      },
                    },
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                ),
              );
            }

            return HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }));
          }),
        );

        const started = yield* startGetTokenConnect({ deviceName: "TestMac" }, { store }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(SecureRandom.SecureRandom, testSecureRandom),
        );

        expect(started.authorizeUrl).toBe(
          "https://gettoken.dev/auth/client-connect?session=sess_123",
        );
        expect(started.pollIntervalMs).toBe(1500);

        const firstPoll = yield* pollGetTokenConnect({ flowId: started.flowId }, { store }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        expect(firstPoll.status).toBe("pending");

        const secondPoll = yield* pollGetTokenConnect({ flowId: started.flowId }, { store }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        expect(secondPoll.status).toBe("approved");
        if (secondPoll.status !== "approved") return;
        expect(secondPoll.account.userEmail).toBe("yang@example.com");
        expect(secondPoll.account.codexModels.map((m) => m.slug)).toEqual([
          "gpt-5.4",
          "gemini-2.5-pro",
          "deepseek-v4.1-flash",
          "gemini-4-carbon",
          "fast/gpt-5.4",
          "ds/deepseek-r1",
        ]);
        expect(secondPoll.account.claudeModels.map((m) => m.slug)).toEqual([
          "claude-sonnet-4-6",
          "bedrock/claude-sonnet-4-6",
        ]);

        const imported = yield* importGetTokenProviders(
          {
            flowId: started.flowId,
            importCodex: true,
            importClaude: true,
          },
          { serverSettings, store },
        ).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(SecureRandom.SecureRandom, testSecureRandom),
        );

        expect(imported.codexInstanceId).toBe("codex_gettoken");
        expect(imported.claudeInstanceId).toBe("claudeAgent_gettoken");
        expect(imported.codexModelCount).toBe(6);
        expect(imported.claudeModelCount).toBe(2);

        const codexInstance = instances.get("codex_gettoken");
        expect(codexInstance).toMatchObject({
          driver: ProviderDriverKind.make("codex"),
          displayName: "GetToken",
          enabled: true,
          config: {
            setupMode: "existing",
            apiBaseUrl: "https://api.clawto.link",
            customEndpointModelFilter: "non-claude",
            relayProvider: "gettoken",
          },
          environment: [
            { name: "OPENAI_API_KEY", value: "sk-gt-real-secret-key", sensitive: true },
          ],
        });

        const claudeInstance = instances.get("claudeAgent_gettoken");
        expect(claudeInstance).toMatchObject({
          driver: ProviderDriverKind.make("claudeAgent"),
          displayName: "GetToken",
          enabled: true,
          config: {
            apiBaseUrl: "https://api.clawto.link",
            customEndpointModelFilter: "claude-only",
            relayProvider: "gettoken",
          },
          environment: [
            { name: "ANTHROPIC_AUTH_TOKEN", value: "sk-gt-real-secret-key", sensitive: true },
          ],
        });

        // Flow must be cleared from memory once imported.
        const afterImportPoll = yield* pollGetTokenConnect(
          { flowId: started.flowId },
          { store },
        ).pipe(Effect.provideService(HttpClient.HttpClient, http));
        expect(afterImportPoll.status).toBe("expired");

        // Re-importing the same API key updates the existing GetToken instances instead of spawning _2 duplicates.
        pollCount = 1;
        const restarted = yield* startGetTokenConnect({ deviceName: "TestMac" }, { store }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(SecureRandom.SecureRandom, testSecureRandom),
        );
        const rePolled = yield* pollGetTokenConnect({ flowId: restarted.flowId }, { store }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        expect(rePolled.status).toBe("approved");
        const reImported = yield* importGetTokenProviders(
          {
            flowId: restarted.flowId,
            importCodex: true,
            importClaude: true,
          },
          { serverSettings, store },
        ).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(SecureRandom.SecureRandom, testSecureRandom),
        );
        expect(reImported.codexInstanceId).toBe("codex_gettoken");
        expect(reImported.claudeInstanceId).toBe("claudeAgent_gettoken");
        expect([...instances.keys()].toSorted()).toEqual([
          "claudeAgent_gettoken",
          "codex_gettoken",
        ]);
      }),
  );

  it.effect("cancels an active flow cleanly", () =>
    Effect.gen(function* () {
      const store = createGetTokenConnectFlowStore();
      const http = HttpClient.make((request) =>
        Effect.sync(() =>
          HttpClientResponse.fromWeb(
            request,
            new Response(
              JSON.stringify({
                success: true,
                ok: true,
                data: {
                  sessionId: "sess_cancel",
                  pollToken: "poll_cancel",
                  authorizeUrl: "https://gettoken.dev/auth/client-connect?session=sess_cancel",
                  expiresAt: "2099-01-01T00:00:00.000Z",
                  pollIntervalMs: 2000,
                },
              }),
              { status: 201, headers: { "content-type": "application/json" } },
            ),
          ),
        ),
      );
      const started = yield* startGetTokenConnect({}, { store }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(SecureRandom.SecureRandom, testSecureRandom),
      );
      const cancelled = yield* cancelGetTokenConnect({ flowId: started.flowId }, { store });
      expect(cancelled.cancelled).toBe(true);
      const again = yield* cancelGetTokenConnect({ flowId: started.flowId }, { store });
      expect(again.cancelled).toBe(false);
    }),
  );
});
