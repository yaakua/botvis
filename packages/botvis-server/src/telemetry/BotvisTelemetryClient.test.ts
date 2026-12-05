// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import { assert, it } from "@effect/vitest";
import type { ManagedPolicyDocument, UserFeedback } from "@t3tools/contracts";
import * as ConfigProvider from "effect/ConfigProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import serverPackageJson from "../../../../apps/server/package.json" with { type: "json" };
import * as ServerConfig from "../../../../apps/server/src/config.ts";
import { HostProcess } from "../../../../apps/server/src/extensionApi.ts";
import * as ManagedPolicy from "../../../../apps/server/src/policy/ManagedPolicy.ts";
import * as ProcessRunner from "../../../../apps/server/src/processRunner.ts";
import {
  BotvisTelemetryClient,
  BotvisTelemetryClientLive,
  BotvisTelemetryPingLive,
  DEFAULT_BOTVIS_BACKEND_URL,
  type BotvisFeedbackPayload,
  type BotvisTelemetryPingPayload,
} from "./BotvisTelemetryClient.ts";

const NOW = Date.parse("2026-12-05T08:00:00.000Z");
const STATE_DIR = "/virtual/botvis-state";
const ANONYMOUS_ID_PATH = `${STATE_DIR}/anonymous-id`;
const OPT_OUT_PATH = `${STATE_DIR}/telemetry-opt-out`;

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

function makeMemoryFileSystem(initial: Readonly<Record<string, string>> = {}) {
  const files = new Map<string, string>(Object.entries(initial));
  let tempCounter = 0;
  const notFound = (filePath: string) =>
    PlatformError.systemError({
      _tag: "NotFound",
      module: "FileSystem",
      method: "readFileString",
      pathOrDescriptor: filePath,
    });

  const layer = FileSystem.layerNoop({
    exists: (filePath) => Effect.succeed(files.has(filePath)),
    readFileString: (filePath) => {
      const content = files.get(filePath);
      return content === undefined ? Effect.fail(notFound(filePath)) : Effect.succeed(content);
    },
    writeFileString: (filePath, data) =>
      Effect.sync(() => {
        files.set(filePath, data);
      }),
    makeDirectory: () => Effect.void,
    makeTempDirectory: (options) =>
      Effect.sync(() => {
        tempCounter += 1;
        return `${options?.directory ?? "/tmp"}/${options?.prefix ?? "tmp-"}${tempCounter}`;
      }),
    stat: (filePath) =>
      files.has(filePath)
        ? Effect.succeed({ mode: 0o600 } as unknown as FileSystem.File.Info)
        : Effect.fail(notFound(filePath)),
    readLink: (filePath) => Effect.fail(notFound(filePath)),
    chmod: () => Effect.void,
    open: (filePath) =>
      Effect.succeed({
        writeAll: (bytes: Uint8Array) =>
          Effect.sync(() => {
            files.set(filePath, (files.get(filePath) ?? "") + new TextDecoder().decode(bytes));
          }),
        sync: Effect.void,
      } as unknown as FileSystem.File),
    rename: (oldPath, newPath) =>
      Effect.sync(() => {
        const content = files.get(oldPath);
        if (content !== undefined) {
          files.delete(oldPath);
          files.set(newPath, content);
        }
      }),
    remove: (filePath) =>
      Effect.sync(() => {
        files.delete(filePath);
      }),
  });
  return { files, layer };
}

function makeTestCryptoLayer(fixedUuid = "11111111-2222-4333-8444-555555555555") {
  return Layer.succeed(
    SecureRandom.SecureRandom,
    SecureRandom.SecureRandom.of({
      uuidV4: () => Effect.succeed(fixedUuid),
      uuidV7: () => Effect.succeed(fixedUuid),
      nextBytes: (length: number) => Effect.succeed(new Uint8Array(length)),
    } as unknown as SecureRandom.SecureRandom["Service"]),
  );
}

function makeFakeBackend(
  options: { readonly status?: number; readonly onRequest?: () => Effect.Effect<void> } = {},
) {
  const requests: Array<RecordedRequest> = [];
  const client = HttpClient.make((request) =>
    Effect.gen(function* () {
      const body =
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : null;
      requests.push({ method: request.method, url: request.url, body });
      if (options.onRequest !== undefined) {
        yield* options.onRequest();
      }
      return HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify({ ok: true }), { status: options.status ?? 200 }),
      );
    }),
  );
  return { requests, client };
}

function makeMockServerConfig(mode: "web" | "desktop" = "web") {
  return Layer.succeed(ServerConfig.ServerConfig, {
    stateDir: STATE_DIR,
    anonymousIdPath: ANONYMOUS_ID_PATH,
    mode,
  } as unknown as ServerConfig.ServerConfig["Service"]);
}

function makeProcessRunnerLayer(productName: string | null) {
  return Layer.succeed(
    ProcessRunner.ProcessRunner,
    ProcessRunner.ProcessRunner.of({
      run: (input: { readonly command: string }) =>
        Effect.succeed({
          code: productName === null ? 1 : 0,
          stdout:
            input.command === "ioreg" && productName !== null
              ? `"product-name" = <"${productName}">`
              : "",
          stderr: "",
          timedOut: false,
        }),
    } as unknown as ProcessRunner.ProcessRunner["Service"]),
  );
}

const buildClientLayer = (options: {
  readonly httpClient: HttpClient.HttpClient;
  readonly files?: Readonly<Record<string, string>>;
  readonly env?: Readonly<Record<string, unknown>>;
  readonly hostEnv?: NodeJS.ProcessEnv;
  readonly policy?: ManagedPolicyDocument;
  readonly mode?: "web" | "desktop";
  readonly platform?: NodeJS.Platform;
  readonly arch?: NodeJS.Architecture;
  readonly kernelRelease?: string;
  readonly machineProductName?: string | null;
  readonly withPingLoop?: boolean;
}) => {
  const memFs = makeMemoryFileSystem(options.files);
  const baseLayer = options.withPingLoop ? BotvisTelemetryPingLive : BotvisTelemetryClientLive;
  const layer = baseLayer.pipe(
    Layer.provide(makeMockServerConfig(options.mode ?? "web")),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(options.env ?? {}))),
    Layer.provide(
      Layer.mergeAll(
        memFs.layer,
        Path.layer,
        makeTestCryptoLayer(),
        Layer.succeed(HttpClient.HttpClient, options.httpClient),
        ManagedPolicy.layerTest(options.policy),
        Layer.succeed(HostProcess.Platform, options.platform ?? "darwin"),
        Layer.succeed(HostProcess.Architecture, options.arch ?? "arm64"),
        Layer.succeed(HostProcess.KernelRelease, options.kernelRelease ?? "25.2.0"),
        Layer.succeed(HostProcess.Environment, options.hostEnv ?? {}),
        makeProcessRunnerLayer(options.machineProductName ?? "MacBook Pro"),
      ),
    ),
  );
  return { layer, files: memFs.files };
};

it.effect("sends exact minimal telemetry ping payload with normalized backend URL", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const backend = makeFakeBackend();
    const { layer, files } = buildClientLayer({
      httpClient: backend.client,
      env: {
        BOTVIS_BACKEND_URL: "https://telemetry.botvis.dev///",
        BOTVIS_DESKTOP_VERSION: "0.9.0",
        WSL_DISTRO_NAME: "",
      },
      mode: "desktop",
      platform: "darwin",
      arch: "arm64",
      kernelRelease: "25.2.0",
      machineProductName: "MacBook Pro",
    });

    const ok = yield* Effect.flatMap(BotvisTelemetryClient, (client) => client.sendPing).pipe(
      Effect.provide(layer),
    );

    assert.isTrue(ok);
    assert.lengthOf(backend.requests, 1);
    const [req] = backend.requests;
    assert.strictEqual(req!.method, "POST");
    assert.strictEqual(req!.url, "https://telemetry.botvis.dev/api/v1/telemetry/ping");

    const rawId = files.get(ANONYMOUS_ID_PATH);
    assert.isString(rawId);
    const expectedInstallId = NodeCrypto.createHash("sha256").update(rawId!).digest("hex");

    const body = req!.body as BotvisTelemetryPingPayload;
    assert.deepEqual(Object.keys(body).toSorted(), [
      "appVersion",
      "channel",
      "desktopVersion",
      "environment",
      "installId",
      "mode",
      "timestamp",
    ]);
    assert.strictEqual(body.installId, expectedInstallId);
    assert.strictEqual(body.appVersion, serverPackageJson.version);
    assert.strictEqual(body.desktopVersion, "0.9.0");
    assert.strictEqual(body.channel, "dev");
    assert.strictEqual(body.mode, "desktop");
    assert.strictEqual(body.timestamp, "2026-12-05T08:00:00.000Z");
    assert.deepEqual(Object.keys(body.environment).toSorted(), [
      "arch",
      "isWsl",
      "locale",
      "machineKind",
      "nodeVersion",
      "os",
      "osRelease",
    ]);
    assert.strictEqual(body.environment.os, "darwin");
    assert.strictEqual(body.environment.osRelease, "25.2.0");
    assert.strictEqual(body.environment.arch, "arm64");
    assert.strictEqual(body.environment.machineKind, "laptop");
    assert.strictEqual(body.environment.nodeVersion, process.versions.node);
    assert.isString(body.environment.locale);
    assert.isFalse(body.environment.isWsl);
  }),
);

it.effect("never sends telemetry pings or creates anonymous-id when disabled or unconfigured", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly env?: Readonly<Record<string, unknown>>;
      readonly files?: Readonly<Record<string, string>>;
      readonly policy?: ManagedPolicyDocument;
    }> = [
      { label: "empty backend URL", env: {} },
      {
        label: "BOTVIS_TELEMETRY_ENABLED=false",
        env: {
          BOTVIS_BACKEND_URL: "https://telemetry.botvis.dev",
          BOTVIS_TELEMETRY_ENABLED: false,
        },
      },
      {
        label: "T3CODE_TELEMETRY_ENABLED=false",
        env: {
          BOTVIS_BACKEND_URL: "https://telemetry.botvis.dev",
          T3CODE_TELEMETRY_ENABLED: false,
        },
      },
      {
        label: "managed policy disables telemetry",
        env: { BOTVIS_BACKEND_URL: "https://telemetry.botvis.dev" },
        policy: { schemaVersion: 1, organization: "Acme", limits: { telemetry: false } },
      },
      {
        label: "telemetry-opt-out file present",
        env: { BOTVIS_BACKEND_URL: "https://telemetry.botvis.dev" },
        files: { [OPT_OUT_PATH]: "1\n" },
      },
    ];

    for (const testCase of cases) {
      const backend = makeFakeBackend();
      const { layer, files } = buildClientLayer({
        httpClient: backend.client,
        ...(testCase.env === undefined ? {} : { env: testCase.env }),
        ...(testCase.files === undefined ? {} : { files: testCase.files }),
        ...(testCase.policy === undefined ? {} : { policy: testCase.policy }),
      });
      const ok = yield* Effect.flatMap(BotvisTelemetryClient, (client) => client.sendPing).pipe(
        Effect.provide(layer),
      );
      assert.isFalse(ok, testCase.label);
      assert.lengthOf(backend.requests, 0, testCase.label);
      assert.isFalse(files.has(ANONYMOUS_ID_PATH), testCase.label);
    }
  }),
);

it.effect("startup ping loop repeats on interval and re-checks telemetry-opt-out live", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const firstPingDone = yield* Deferred.make<void>();
    const secondPingDone = yield* Deferred.make<void>();
    let count = 0;
    const backend = makeFakeBackend({
      onRequest: () =>
        Effect.gen(function* () {
          count += 1;
          if (count === 1) yield* Deferred.succeed(firstPingDone, undefined);
          if (count === 2) yield* Deferred.succeed(secondPingDone, undefined);
        }),
    });
    const { layer, files } = buildClientLayer({
      httpClient: backend.client,
      env: {
        BOTVIS_BACKEND_URL: "https://telemetry.botvis.dev",
        BOTVIS_TELEMETRY_PING_INTERVAL_MS: 60_000,
      },
      withPingLoop: true,
    });

    yield* Effect.gen(function* () {
      yield* Deferred.await(firstPingDone);
      assert.lengthOf(backend.requests, 1);

      // Let the startup ping fiber finish processing its response and enter the interval sleep.
      yield* TestClock.adjust(Duration.millis(1));
      yield* TestClock.adjust(Duration.millis(60_000));
      yield* Deferred.await(secondPingDone);
      assert.lengthOf(backend.requests, 2);

      // User toggles telemetry off in Settings while server is running.
      files.set(OPT_OUT_PATH, "1\n");
      yield* TestClock.adjust(Duration.millis(1));
      yield* TestClock.adjust(Duration.millis(60_000));
      yield* TestClock.adjust(Duration.millis(60_000));
      assert.lengthOf(backend.requests, 2);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("submits feedback with systemInfo and anonymously without systemInfo", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const backend = makeFakeBackend();
    const { layer, files } = buildClientLayer({
      httpClient: backend.client,
      env: { BOTVIS_BACKEND_URL: "https://telemetry.botvis.dev/" },
      mode: "web",
      platform: "darwin",
      arch: "arm64",
      kernelRelease: "25.2.0",
    });

    const anonymousFeedback: UserFeedback = {
      text: "Great workflow",
      email: "user@botvis.dev",
    };
    const identifiedFeedback: UserFeedback = {
      text: "Sidebar glitch",
      systemInfo: {
        appVersion: "0.1.0",
        system: "macOS (arm64)",
        providers: ["Codex", "Claude"],
      },
    };

    yield* Effect.gen(function* () {
      const client = yield* BotvisTelemetryClient;
      yield* client.sendFeedback(anonymousFeedback);
      assert.isFalse(files.has(ANONYMOUS_ID_PATH));

      yield* client.sendFeedback(identifiedFeedback);
      assert.isTrue(files.has(ANONYMOUS_ID_PATH));
    }).pipe(Effect.provide(layer));

    assert.lengthOf(backend.requests, 2);
    const [anonReq, infoReq] = backend.requests;
    assert.strictEqual(anonReq!.url, "https://telemetry.botvis.dev/api/v1/feedback");
    assert.strictEqual(infoReq!.url, "https://telemetry.botvis.dev/api/v1/feedback");

    const anonBody = anonReq!.body as BotvisFeedbackPayload;
    assert.deepEqual(anonBody, {
      message: "Great workflow",
      contactEmail: "user@botvis.dev",
      category: "general",
      submittedAt: "2026-12-05T08:00:00.000Z",
    });

    const rawId = files.get(ANONYMOUS_ID_PATH)!;
    const expectedInstallId = NodeCrypto.createHash("sha256").update(rawId).digest("hex");
    const infoBody = infoReq!.body as BotvisFeedbackPayload;
    assert.deepEqual(infoBody, {
      installId: expectedInstallId,
      message: "Sidebar glitch",
      category: "general",
      appVersion: "0.1.0",
      environment: {
        os: "darwin",
        osRelease: "25.2.0",
        arch: "arm64",
        mode: "server",
        systemLabel: "macOS (arm64)",
        providers: ["Codex", "Claude"],
      },
      submittedAt: "2026-12-05T08:00:00.000Z",
    });
  }),
);

it.effect(
  "fails feedback cleanly when backend URL is missing, policy denies, or server errors",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const feedback: UserFeedback = { text: "Need help" };

      const missingBackend = makeFakeBackend();
      const unavailableMissing = yield* Effect.flatMap(BotvisTelemetryClient, (client) =>
        Effect.flip(client.sendFeedback(feedback)),
      ).pipe(
        Effect.provide(buildClientLayer({ httpClient: missingBackend.client, env: {} }).layer),
      );
      assert.strictEqual(unavailableMissing.reason, "unavailable");
      assert.lengthOf(missingBackend.requests, 0);

      const policyBackend = makeFakeBackend();
      const unavailablePolicy = yield* Effect.flatMap(BotvisTelemetryClient, (client) =>
        Effect.flip(client.sendFeedback(feedback)),
      ).pipe(
        Effect.provide(
          buildClientLayer({
            httpClient: policyBackend.client,
            env: { BOTVIS_BACKEND_URL: "https://telemetry.botvis.dev" },
            policy: { schemaVersion: 1, organization: "Acme", limits: { telemetry: false } },
          }).layer,
        ),
      );
      assert.strictEqual(unavailablePolicy.reason, "unavailable");
      assert.lengthOf(policyBackend.requests, 0);

      const failingBackend = makeFakeBackend({ status: 500 });
      const failed = yield* Effect.flatMap(BotvisTelemetryClient, (client) =>
        Effect.flip(client.sendFeedback(feedback)),
      ).pipe(
        Effect.provide(
          buildClientLayer({
            httpClient: failingBackend.client,
            env: { BOTVIS_BACKEND_URL: "https://telemetry.botvis.dev" },
          }).layer,
        ),
      );
      assert.strictEqual(failed.reason, "send-failed");
      assert.lengthOf(failingBackend.requests, 1);
    }),
);

it.effect(
  "defaults backendUrl to https://api.botvis.dev in packaged builds unless BOTVIS_BACKEND_URL is explicitly set",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const globals = globalThis as Record<string, unknown>;
      const prevChannel = globals.__T3CODE_BUILD_CHANNEL__;
      const hadPrev = "__T3CODE_BUILD_CHANNEL__" in globals;

      yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          globals.__T3CODE_BUILD_CHANNEL__ = "latest";
        }),
        () =>
          Effect.gen(function* () {
            const defaultBackend = makeFakeBackend();
            const defaultUrl = yield* Effect.map(
              BotvisTelemetryClient,
              (client) => client.backendUrl,
            ).pipe(
              Effect.provide(
                buildClientLayer({ httpClient: defaultBackend.client, env: {} }).layer,
              ),
            );
            assert.strictEqual(defaultUrl, DEFAULT_BOTVIS_BACKEND_URL);

            const disabledBackend = makeFakeBackend();
            const disabledResult = yield* Effect.flatMap(BotvisTelemetryClient, (client) =>
              Effect.map(client.sendPing, (sent) => ({
                backendUrl: client.backendUrl,
                sent,
              })),
            ).pipe(
              Effect.provide(
                buildClientLayer({
                  httpClient: disabledBackend.client,
                  hostEnv: { BOTVIS_BACKEND_URL: "" },
                }).layer,
              ),
            );
            assert.strictEqual(disabledResult.backendUrl, "");
            assert.isFalse(disabledResult.sent);
            assert.lengthOf(disabledBackend.requests, 0);

            const customBackend = makeFakeBackend();
            const customUrl = yield* Effect.map(
              BotvisTelemetryClient,
              (client) => client.backendUrl,
            ).pipe(
              Effect.provide(
                buildClientLayer({
                  httpClient: customBackend.client,
                  env: { BOTVIS_BACKEND_URL: "https://custom.botvis.dev/" },
                }).layer,
              ),
            );
            assert.strictEqual(customUrl, "https://custom.botvis.dev");
          }),
        () =>
          Effect.sync(() => {
            if (hadPrev) {
              globals.__T3CODE_BUILD_CHANNEL__ = prevChannel;
            } else {
              delete globals.__T3CODE_BUILD_CHANNEL__;
            }
          }),
      );
    }),
);
