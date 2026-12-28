import { assert, it } from "@effect/vitest";
import type { ServerProviderModel } from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import {
  discoverClaudeCustomEndpointModels,
  parseClaudeCustomEndpointModelsResponse,
  resolveClaudeCustomEndpointModelUrls,
} from "./ClaudeCustomEndpointModels.ts";

const builtInCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "effort",
      label: "Reasoning",
      type: "select",
      options: [
        { id: "low", label: "Low" },
        { id: "high", label: "High", isDefault: true },
      ],
      currentValue: "high",
    },
  ],
});

const builtInModels: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    isCustom: false,
    isDefault: true,
    capabilities: builtInCapabilities,
  },
];

it("resolves /v1/models and /models candidate URLs and ignores official Anthropic URL", () => {
  assert.deepStrictEqual(resolveClaudeCustomEndpointModelUrls("http://127.0.0.1:57331"), [
    "http://127.0.0.1:57331/v1/models",
    "http://127.0.0.1:57331/models",
  ]);
  assert.deepStrictEqual(resolveClaudeCustomEndpointModelUrls("https://api.clawto.link/v1/"), [
    "https://api.clawto.link/v1/models",
  ]);
  assert.deepStrictEqual(
    resolveClaudeCustomEndpointModelUrls("https://relay.example.com/custom/models"),
    ["https://relay.example.com/custom/models"],
  );
  assert.deepStrictEqual(resolveClaudeCustomEndpointModelUrls("https://api.anthropic.com"), []);
  assert.deepStrictEqual(resolveClaudeCustomEndpointModelUrls(undefined), []);
});

it("parses OpenAI-compatible /v1/models payloads and preserves built-in capabilities when slugs match", () => {
  const models = parseClaudeCustomEndpointModelsResponse(
    {
      object: "list",
      data: [
        { id: "china/deepseek-v4.1-flash", object: "model" },
        { id: "claude-opus-5-5", object: "model" },
        { id: "claude-opus-5-5", object: "model" },
      ],
    },
    builtInModels,
  );

  assert.isDefined(models);
  assert.deepStrictEqual(
    models.map((model) => model.slug),
    ["china/deepseek-v4.1-flash", "claude-opus-5-5"],
  );
  assert.strictEqual(models[1]?.name, "Claude Opus 5.5");
  assert.strictEqual(models[1]?.isDefault, true);
  assert.deepStrictEqual(models[1]?.capabilities, builtInCapabilities);
});

it.effect("discovers models from custom OpenAI-compatible /v1/models with bearer auth", () =>
  Effect.gen(function* () {
    const requests: Array<{
      readonly url: string;
      readonly auth: string | undefined;
      readonly apiKey: string | undefined;
    }> = [];
    const http = HttpClient.make((request) =>
      Effect.sync(() => {
        requests.push({
          url: request.url,
          auth: request.headers.authorization,
          apiKey: request.headers["x-api-key"],
        });
        return HttpClientResponse.fromWeb(
          request,
          new Response(
            JSON.stringify({
              object: "list",
              data: [{ id: "china/deepseek-v4.1-flash" }, { id: "claude-opus-5-5" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }),
    );

    const models = yield* discoverClaudeCustomEndpointModels({
      baseUrl: "http://127.0.0.1:57331",
      authToken: "sk-relay-token",
      builtInModels,
    }).pipe(Effect.provideService(HttpClient.HttpClient, http));

    assert.deepStrictEqual(requests, [
      {
        url: "http://127.0.0.1:57331/v1/models",
        auth: "Bearer sk-relay-token",
        apiKey: "sk-relay-token",
      },
    ]);
    assert.deepStrictEqual(
      models?.map((model) => model.slug),
      ["china/deepseek-v4.1-flash", "claude-opus-5-5"],
    );
  }),
);

it.effect("returns undefined when the custom endpoint does not expose a models list", () =>
  Effect.gen(function* () {
    const http = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 })),
      ),
    );
    const models = yield* discoverClaudeCustomEndpointModels({
      baseUrl: "https://relay.example.com",
      authToken: "sk-relay-token",
      builtInModels,
    }).pipe(Effect.provideService(HttpClient.HttpClient, http));

    assert.isUndefined(models);
  }),
);

it.effect(
  "returns all GetToken models when modelFilter is omitted (matching Botvis) and still respects explicit claude-only",
  () =>
    Effect.gen(function* () {
      const http = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({
              items: [
                {
                  model: "claude-opus-5-5",
                  route_key: "claude-stable",
                  default: true,
                  platform: "anthropic",
                },
                { model: "gpt-6.3-astra", route_key: "default", default: true, platform: "openai" },
                {
                  model: "deepseek-v4.1-flash",
                  route_key: "china",
                  default: true,
                  platform: "anthropic",
                },
              ],
            }),
          ),
        ),
      );
      const allModels = yield* discoverClaudeCustomEndpointModels({
        baseUrl: "https://api.clawto.link",
        authToken: "sk-gt-token",
        builtInModels,
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));

      assert.deepStrictEqual(
        allModels?.map((model) => model.slug),
        ["claude-opus-5-5", "gpt-6.3-astra", "deepseek-v4.1-flash"],
      );

      const claudeOnly = yield* discoverClaudeCustomEndpointModels({
        baseUrl: "https://api.clawto.link",
        authToken: "sk-gt-token",
        modelFilter: "claude-only",
        builtInModels,
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));

      assert.deepStrictEqual(
        claudeOnly?.map((model) => model.slug),
        ["claude-opus-5-5"],
      );
    }),
);

it.effect(
  "preserves Botvis multi-route channel metadata from /v1/models and /v1/model-pricing",
  () =>
    Effect.gen(function* () {
      const http = HttpClient.make((request) => {
        if (request.url.endsWith("/v1/model-pricing")) {
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({
                models: [
                  {
                    modelCode: "claude-sonnet-4-6",
                    baseModelCode: "claude-sonnet-4-6",
                    routeKey: "default",
                    routeLabel: "经济线",
                    routeDescription: "价格更省，适合日常对话与开发；高峰期偶有排队或波动",
                    isDefaultRoute: true,
                    vendor: "anthropic",
                    billingMode: "token",
                    consumptionSpeed: 0.6,
                    rateDescription: "0.6×",
                    enabled: true,
                  },
                  {
                    modelCode: "stable/claude-sonnet-4-6",
                    baseModelCode: "claude-sonnet-4-6",
                    routeKey: "stable",
                    routeLabel: "高稳线",
                    routeDescription: "企业级高稳上游，成功率与响应更稳；适合长任务与关键交付",
                    isDefaultRoute: false,
                    vendor: "anthropic",
                    billingMode: "token",
                    consumptionSpeed: 1.3,
                    rateDescription: "1.3×",
                    enabled: true,
                  },
                ],
              }),
            ),
          );
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({
              data: [
                {
                  id: "claude-sonnet-4-6",
                  display_name: "Claude Sonnet 4.6",
                  platform: "anthropic",
                  base_model: "claude-sonnet-4-6",
                  route_key: "default",
                  channel: "经济线",
                  channel_description: "价格更省，适合日常对话与开发；高峰期偶有排队或波动",
                  is_default_channel: true,
                  rate_multiplier: 0.6,
                  rate_multiplier_description: "0.6×",
                },
                {
                  id: "stable/claude-sonnet-4-6",
                  display_name: "Claude Sonnet 4.6",
                  platform: "anthropic",
                  base_model: "claude-sonnet-4-6",
                  route_key: "stable",
                  channel: "高稳线",
                  channel_description: "企业级高稳上游，成功率与响应更稳；适合长任务与关键交付",
                  is_default_channel: false,
                  rate_multiplier: 1.3,
                  rate_multiplier_description: "1.3×",
                },
              ],
            }),
          ),
        );
      });

      const models = yield* discoverClaudeCustomEndpointModels({
        baseUrl: "https://gateway.botvis.dev/v1/llm",
        authToken: "sk-botvis",
        relayProvider: "botvis",
        builtInModels,
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));

      assert.strictEqual(models?.length, 2);
      assert.strictEqual(models?.[0]?.slug, "claude-sonnet-4-6");
      assert.strictEqual(models?.[0]?.channelLabel, "经济线");
      assert.strictEqual(models?.[0]?.channelRouteKey, "default");
      assert.strictEqual(models?.[0]?.channelBaseModel, "claude-sonnet-4-6");
      assert.strictEqual(models?.[0]?.isDefaultChannel, true);
      assert.strictEqual(
        models?.[0]?.channelDescription,
        "价格更省，适合日常对话与开发；高峰期偶有排队或波动",
      );

      assert.strictEqual(models?.[1]?.slug, "stable/claude-sonnet-4-6");
      assert.strictEqual(models?.[1]?.channelLabel, "高稳线");
      assert.strictEqual(models?.[1]?.channelRouteKey, "stable");
      assert.strictEqual(models?.[1]?.channelBaseModel, "claude-sonnet-4-6");
      assert.strictEqual(models?.[1]?.isDefaultChannel, false);
      assert.strictEqual(
        models?.[1]?.channelDescription,
        "企业级高稳上游，成功率与响应更稳；适合长任务与关键交付",
      );
    }),
);
