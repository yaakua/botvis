import { assert, it } from "@effect/vitest";
import { CodexSettings, type ServerProviderModel } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  discoverCodexCustomEndpointModels,
  resolveCodexCustomEndpointConfig,
} from "./CodexCustomEndpointModels.ts";
import { checkCodexProviderStatus, mapCodexModelCapabilities } from "./CodexProvider.ts";

const decodeCodexSettings = Schema.decodeEffect(CodexSettings);

const nativeFallbackCapabilities = mapCodexModelCapabilities({
  id: "gpt-6.2-sol",
  model: "gpt-6.2-sol",
  displayName: "GPT-6.2-Sol",
  description: "",
  hidden: false,
  isDefault: true,
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: [
    { reasoningEffort: "low", description: "Low" },
    { reasoningEffort: "medium", description: "Medium" },
    { reasoningEffort: "high", description: "High" },
  ],
});

const nativeModels: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "gpt-6.2-sol",
    name: "GPT-6.2-Sol",
    isCustom: false,
    isDefault: true,
    capabilities: nativeFallbackCapabilities,
  },
];

it("resolves candidate URLs and ignores native OpenAI routes", () => {
  assert.deepStrictEqual(
    resolveCodexCustomEndpointConfig({
      model_provider: "gettoken",
      model_providers: {
        gettoken: {
          base_url: "https://api.gettoken.dev",
          requires_openai_auth: true,
        },
      },
    })?.urls,
    ["https://api.gettoken.dev/models", "https://api.gettoken.dev/v1/models"],
  );

  assert.deepStrictEqual(
    resolveCodexCustomEndpointConfig({
      model_provider: "proxy",
      model_providers: {
        proxy: {
          base_url: "https://proxy.example.com/v1/",
          query_params: { "api-version": "2026-01-01" },
        },
      },
    })?.urls,
    ["https://proxy.example.com/v1/models?api-version=2026-01-01"],
  );

  assert.deepStrictEqual(
    resolveCodexCustomEndpointConfig({
      model_provider: "gateway",
      model_providers: {
        gateway: {
          base_url: "https://gateway.example.com/openai",
          model_catalog_url: "https://gateway.example.com/catalog/models",
        },
      },
    })?.urls,
    [
      "https://gateway.example.com/catalog/models",
      "https://gateway.example.com/openai/models",
      "https://gateway.example.com/openai/v1/models",
    ],
  );

  assert.deepStrictEqual(
    resolveCodexCustomEndpointConfig({}, { OPENAI_BASE_URL: "http://127.0.0.1:8317/v1" })?.urls,
    ["http://127.0.0.1:8317/v1/models"],
  );

  assert.isUndefined(resolveCodexCustomEndpointConfig({}));
  assert.isUndefined(
    resolveCodexCustomEndpointConfig({ openai_base_url: "https://api.openai.com/v1" }),
  );
  assert.isUndefined(
    resolveCodexCustomEndpointConfig({ openai_base_url: "https://chatgpt.com/backend-api/codex" }),
  );
});

it.layer(NodeServices.layer)("discoverCodexCustomEndpointModels", (it) => {
  it.effect("reads auth.json API key and parses Codex-format /models catalog", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const codexHome = yield* fs.makeTempDirectoryScoped({ prefix: "codex-custom-models-" });
      yield* fs.writeFileString(
        path.join(codexHome, "auth.json"),
        JSON.stringify({ OPENAI_API_KEY: "sk-gettoken-secret" }),
      );

      const requests: Array<{ readonly url: string; readonly auth: string | undefined }> = [];
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          requests.push({ url: request.url, auth: request.headers.authorization });
          return HttpClientResponse.fromWeb(
            request,
            new Response(
              JSON.stringify({
                models: [
                  {
                    slug: "china/deepseek-v4.1-flash",
                    display_name: "china/deepseek-v4.1-flash",
                    visibility: "list",
                    default_reasoning_level: "medium",
                    supported_reasoning_levels: [
                      { effort: "low", description: "Fast" },
                      { effort: "medium", description: "Balanced" },
                      { effort: "high", description: "Deep" },
                    ],
                    service_tiers: [],
                  },
                  {
                    slug: "hidden-internal-model",
                    display_name: "Hidden",
                    visibility: "hidden",
                  },
                  {
                    slug: "claude-opus-5-5",
                    display_name: "claude-opus-5-5",
                    visibility: "list",
                    default_reasoning_level: "high",
                    supported_reasoning_levels: [{ effort: "high", description: "Deep" }],
                  },
                  {
                    slug: "gpt-6.2-sol",
                    display_name: "GPT-6.2 Sol",
                    visibility: "list",
                    default_reasoning_level: "medium",
                    supported_reasoning_levels: [{ effort: "medium", description: "Balanced" }],
                  },
                ],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }),
      );

      const models = yield* discoverCodexCustomEndpointModels({
        config: {
          model_provider: "gettoken",
          model_providers: {
            gettoken: {
              base_url: "https://api.gettoken.dev",
              requires_openai_auth: true,
            },
          },
        },
        codexHome,
        nativeModels,
        mapCapabilities: mapCodexModelCapabilities,
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));

      assert.deepStrictEqual(requests, [
        { url: "https://api.gettoken.dev/models", auth: "Bearer sk-gettoken-secret" },
      ]);
      assert.deepStrictEqual(
        models?.map((model) => [model.slug, model.name]),
        [
          ["china/deepseek-v4.1-flash", "china/deepseek-v4.1-flash"],
          ["claude-opus-5-5", "Claude Opus 5.5"],
          ["gpt-6.2-sol", "GPT-6.2 Sol"],
        ],
      );
      assert.deepStrictEqual(models?.[0]?.capabilities?.optionDescriptors, [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium", isDefault: true },
            { id: "high", label: "High" },
          ],
          currentValue: "medium",
        },
      ]);
    }),
  );

  it.effect("falls back from /models 404 to OpenAI /v1/models and preserves capabilities", () =>
    Effect.gen(function* () {
      const requestedUrls: string[] = [];
      let receivedHeader: string | undefined;
      let receivedAuth: string | undefined;
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          requestedUrls.push(request.url);
          receivedHeader = request.headers["x-gateway-key"];
          receivedAuth = request.headers.authorization;
          if (request.url === "https://relay.example.com/models") {
            return HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }));
          }
          return HttpClientResponse.fromWeb(
            request,
            new Response(
              JSON.stringify({
                object: "list",
                data: [
                  { id: "gpt-6.2-sol", object: "model" },
                  { id: "deepseek-r1", object: "model" },
                  { id: "deepseek-r1", object: "model" },
                  { id: "gemini-4-neon", name: "Gemini 4 Neon", object: "model" },
                ],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }),
      );

      const models = yield* discoverCodexCustomEndpointModels({
        config: {
          model_provider: "relay",
          model_providers: {
            relay: {
              base_url: "https://relay.example.com",
              env_key: "RELAY_API_KEY",
              env_http_headers: { "X-Gateway-Key": "RELAY_GATEWAY_HEADER" },
            },
          },
        },
        environment: {
          RELAY_API_KEY: "relay-token",
          RELAY_GATEWAY_HEADER: "gw-123",
        },
        nativeModels,
        mapCapabilities: mapCodexModelCapabilities,
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));

      assert.deepStrictEqual(requestedUrls, [
        "https://relay.example.com/models",
        "https://relay.example.com/v1/models",
      ]);
      assert.strictEqual(receivedAuth, "Bearer relay-token");
      assert.strictEqual(receivedHeader, "gw-123");
      assert.deepStrictEqual(
        models?.map((model) => [model.slug, model.name]),
        [
          ["gpt-6.2-sol", "GPT-6.2-Sol"],
          ["deepseek-r1", "deepseek-r1"],
          ["gemini-4-neon", "Gemini 4 Neon"],
        ],
      );
      assert.deepStrictEqual(models?.[0]?.capabilities, nativeFallbackCapabilities);
      assert.deepStrictEqual(models?.[1]?.capabilities, nativeFallbackCapabilities);
    }),
  );

  it.effect("returns undefined without error when endpoint fails or route is native OpenAI", () =>
    Effect.gen(function* () {
      let calls = 0;
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          calls += 1;
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }));
        }),
      );

      const nativeResult = yield* discoverCodexCustomEndpointModels({
        config: {},
        nativeModels,
        mapCapabilities: mapCodexModelCapabilities,
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));
      assert.isUndefined(nativeResult);
      assert.strictEqual(calls, 0);

      const failedResult = yield* discoverCodexCustomEndpointModels({
        config: {
          model_provider: "local",
          model_providers: {
            local: {
              base_url: "http://127.0.0.1:11434/v1",
              requires_openai_auth: false,
            },
          },
        },
        nativeModels,
        mapCapabilities: mapCodexModelCapabilities,
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));
      assert.isUndefined(failedResult);
      assert.strictEqual(calls, 1);
    }),
  );

  it.effect(
    "replaces bundled app-server models in checkCodexProviderStatus for custom endpoints",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const codexHome = yield* fs.makeTempDirectoryScoped({ prefix: "codex-status-custom-" });
        yield* fs.writeFileString(
          path.join(codexHome, "auth.json"),
          JSON.stringify({ OPENAI_API_KEY: "sk-custom-key" }),
        );

        const spawner = ChildProcessSpawner.make(() =>
          Effect.gen(function* () {
            const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
            const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
            const respond = (id: number, result: unknown) =>
              Queue.offer(output, new TextEncoder().encode(`${JSON.stringify({ id, result })}\n`));
            return ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(900_123_456),
              exitCode: Deferred.await(exited),
              isRunning: Effect.map(Deferred.isDone(exited), (done) => !done),
              kill: () =>
                Deferred.succeed(exited, ChildProcessSpawner.ExitCode(0)).pipe(
                  Effect.andThen(Queue.end(output)),
                  Effect.asVoid,
                ),
              unref: Effect.succeed(Effect.void),
              stdin: Sink.forEach((chunk: string | Uint8Array) =>
                Effect.forEach(
                  (typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk))
                    .split("\n")
                    .filter(Boolean),
                  (line) => {
                    const frame = JSON.parse(line) as { id?: number; method?: string };
                    if (frame.id === undefined || !frame.method) return Effect.void;
                    switch (frame.method) {
                      case "initialize":
                        return respond(frame.id, {
                          codexHome,
                          platformFamily: "unix",
                          platformOs: "darwin",
                          userAgent: "codex_cli_rs/0.175.0",
                        });
                      case "account/read":
                        return respond(frame.id, {
                          account: { type: "apiKey" },
                          requiresOpenaiAuth: true,
                        });
                      case "config/read":
                        return respond(frame.id, {
                          config: {
                            model_provider: "gettoken",
                            model_providers: {
                              gettoken: {
                                base_url: "https://api.gettoken.dev",
                                requires_openai_auth: true,
                              },
                            },
                          },
                          origins: {},
                        });
                      case "skills/list":
                        return respond(frame.id, { data: [] });
                      case "model/list":
                        return respond(frame.id, {
                          data: [
                            {
                              id: "gpt-6.2-sol",
                              model: "gpt-6.2-sol",
                              displayName: "gpt-6.2-sol",
                              description: "",
                              hidden: false,
                              isDefault: true,
                              defaultReasoningEffort: "medium",
                              supportedReasoningEfforts: [
                                { reasoningEffort: "low", description: "Low" },
                                { reasoningEffort: "medium", description: "Medium" },
                              ],
                            },
                          ],
                          nextCursor: null,
                        });
                      default:
                        return respond(frame.id, {});
                    }
                  },
                  { discard: true },
                ),
              ),
              stdout: Stream.fromQueue(output),
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            });
          }),
        );

        const http = HttpClient.make((request) =>
          Effect.sync(() =>
            HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  object: "list",
                  data: [
                    { id: "china/deepseek-v4.1-flash", object: "model" },
                    { id: "claude-opus-5-5", object: "model" },
                    { id: "gpt-6.2-sol", object: "model" },
                  ],
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
            ),
          ),
        );

        const status = yield* checkCodexProviderStatus(
          yield* decodeCodexSettings({ homePath: codexHome }),
          undefined,
          {},
        ).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(HttpClient.HttpClient, http),
        );

        assert.strictEqual(status.status, "ready");
        assert.strictEqual(status.auth.endpoint, "https://api.gettoken.dev");
        assert.deepStrictEqual(
          status.models.map((model) => model.slug),
          ["china/deepseek-v4.1-flash", "claude-opus-5-5", "gpt-6.2-sol"],
        );
        assert.strictEqual(status.models.find((model) => model.isDefault)?.slug, "gpt-6.2-sol");
      }),
  );
});
