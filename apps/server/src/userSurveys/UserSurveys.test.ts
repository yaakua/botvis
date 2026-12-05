import { BotvisTelemetryClientLive, type BotvisFeedbackPayload } from "@botvis/server/telemetry";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { ManagedPolicyDocument, UserFeedback, UserSurveyReport } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { UpcomputerBuildKind } from "@t3tools/shared/upcomputerIdentity";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import * as UserSurveys from "./UserSurveys.ts";

const SURVEY_ID = "feedback-2026-11";
const NOW = Date.parse("2026-11-19T12:00:00.000Z");

interface RecordedRequest {
  readonly url: string;
  readonly body: unknown;
}

function fakeBackend(options: { readonly status?: number } = {}) {
  const requests: Array<RecordedRequest> = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const body =
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : null;
      requests.push({ url: request.url, body });
      return HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify({ ok: true }), { status: options.status ?? 201 }),
      );
    }),
  );
  return { client, requests };
}

const runServer = <A, E>(
  baseDir: string,
  client: HttpClient.HttpClient,
  use: (surveys: UserSurveys.UserSurveys["Service"]) => Effect.Effect<A, E>,
  options: {
    readonly telemetry?: boolean;
    readonly backendUrl?: string;
    readonly policy?: ManagedPolicyDocument;
    readonly buildKind?: UpcomputerBuildKind;
  } = {},
) =>
  Effect.flatMap(UserSurveys.UserSurveys, use).pipe(
    Effect.provide(
      UserSurveys.layerForBuild(options.buildKind ?? "stable").pipe(
        Layer.provideMerge(BotvisTelemetryClientLive),
        Layer.provideMerge(AnalyticsService.layer),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), baseDir)),
        Layer.provideMerge(ManagedPolicy.layerTest(options.policy)),
        Layer.provide(
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({
              BOTVIS_TELEMETRY_ENABLED: options.telemetry ?? true,
              T3CODE_TELEMETRY_ENABLED: options.telemetry ?? true,
              ...(options.backendUrl === undefined
                ? {}
                : { BOTVIS_BACKEND_URL: options.backendUrl }),
            }),
          ),
        ),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      ),
    ),
    Effect.provideService(HostProcess.HomeDirectory, baseDir),
    Effect.provideService(HostProcess.Platform, "darwin"),
    Effect.provideService(HostProcess.Architecture, "arm64"),
    Effect.provideService(HostProcess.KernelRelease, "25.2.0"),
  );

const ANSWERED: UserSurveyReport = {
  _tag: "Answered",
  surveyId: SURVEY_ID,
  answers: [{ questionId: "working", value: "All good" }],
};

const SYSTEM_INFO: NonNullable<UserFeedback["systemInfo"]> = {
  appVersion: "0.0.41",
  system: "macOS (arm64)",
  providers: ["Codex", "Claude"],
};

const tempDir = Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
  fileSystem.makeTempDirectoryScoped({ prefix: "t3-user-surveys-" }),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("UserSurveys", (it) => {
  it.effect("disables pop-up surveys: current returns null and report is a safe no-op", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const baseDir = yield* tempDir;
      const backend = fakeBackend();

      yield* runServer(
        baseDir,
        backend.client,
        (surveys) =>
          Effect.gen(function* () {
            assert.isNull((yield* surveys.current).survey);
            yield* surveys.report({ _tag: "Shown", surveyId: SURVEY_ID });
            yield* surveys.report({
              _tag: "Partial",
              surveyId: SURVEY_ID,
              answers: [{ questionId: "working", value: "All good" }],
            });
            yield* surveys.report({
              _tag: "Dismissed",
              surveyId: SURVEY_ID,
              step: { questionId: "working", index: 0 },
            });
            yield* surveys.report(ANSWERED);
            assert.isNull((yield* surveys.current).survey);
          }),
        { backendUrl: "https://telemetry.botvis.dev" },
      );

      assert.deepEqual(backend.requests, []);
    }),
  );

  it.effect("routes feedback to Botvis backend with systemInfo or anonymously", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* tempDir;
      const stateDir = path.join(baseDir, "userdata");

      const anonBackend = fakeBackend();
      yield* runServer(
        baseDir,
        anonBackend.client,
        (surveys) => surveys.sendFeedback({ text: "The sidebar flickers", email: "a@botvis.dev" }),
        { backendUrl: "https://telemetry.botvis.dev/" },
      );
      assert.lengthOf(anonBackend.requests, 1);
      assert.strictEqual(
        anonBackend.requests[0]!.url,
        "https://telemetry.botvis.dev/api/v1/feedback",
      );
      assert.deepEqual(anonBackend.requests[0]!.body as BotvisFeedbackPayload, {
        message: "The sidebar flickers",
        contactEmail: "a@botvis.dev",
        category: "general",
        submittedAt: "2026-11-19T12:00:00.000Z",
      });
      assert.isFalse(yield* fileSystem.exists(path.join(stateDir, "anonymous-id")));

      const infoBackend = fakeBackend();
      yield* runServer(
        baseDir,
        infoBackend.client,
        (surveys) => surveys.sendFeedback({ text: "Idea", systemInfo: SYSTEM_INFO }),
        { backendUrl: "https://telemetry.botvis.dev" },
      );
      assert.lengthOf(infoBackend.requests, 1);
      const infoPayload = infoBackend.requests[0]!.body as BotvisFeedbackPayload;
      assert.isString(infoPayload.installId);
      assert.strictEqual(infoPayload.message, "Idea");
      assert.strictEqual(infoPayload.category, "general");
      assert.strictEqual(infoPayload.appVersion, "0.0.41");
      assert.deepEqual(infoPayload.environment, {
        os: "darwin",
        osRelease: "25.2.0",
        arch: "arm64",
        mode: "server",
        systemLabel: "macOS (arm64)",
        providers: ["Codex", "Claude"],
      });
    }),
  );

  it.effect(
    "sends feedback in dev and localtest builds when BOTVIS_BACKEND_URL is configured",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const baseDir = yield* tempDir;
        for (const buildKind of ["dev", "localtest"] as const) {
          const backend = fakeBackend();
          yield* runServer(
            baseDir,
            backend.client,
            (surveys) => surveys.sendFeedback({ text: `Feedback from ${buildKind}` }),
            { buildKind, backendUrl: "http://127.0.0.1:8787" },
          );
          assert.lengthOf(backend.requests, 1);
          assert.strictEqual(backend.requests[0]!.url, "http://127.0.0.1:8787/api/v1/feedback");
          assert.strictEqual(
            (backend.requests[0]!.body as BotvisFeedbackPayload).message,
            `Feedback from ${buildKind}`,
          );
        }
      }),
  );

  it.effect(
    "fails cleanly when BOTVIS_BACKEND_URL is unset, policy denies, or backend returns 503",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const baseDir = yield* tempDir;
        const feedback: UserFeedback = { text: "The sidebar flickers" };

        const unconfigured = fakeBackend();
        const unavailable = yield* runServer(
          baseDir,
          unconfigured.client,
          (surveys) => Effect.flip(surveys.sendFeedback(feedback)),
          { buildKind: "dev" },
        );
        assert.strictEqual(unavailable.reason, "unavailable");
        assert.deepEqual(unconfigured.requests, []);

        const refusedBackend = fakeBackend();
        const refused = yield* runServer(
          baseDir,
          refusedBackend.client,
          (surveys) => Effect.flip(surveys.sendFeedback(feedback)),
          {
            backendUrl: "https://telemetry.botvis.dev",
            policy: { schemaVersion: 1, organization: "Acme", limits: { telemetry: false } },
          },
        );
        assert.strictEqual(refused.reason, "unavailable");
        assert.deepEqual(refusedBackend.requests, []);

        const failed = yield* runServer(
          baseDir,
          fakeBackend({ status: 503 }).client,
          (surveys) => Effect.flip(surveys.sendFeedback(feedback)),
          { backendUrl: "https://telemetry.botvis.dev" },
        );
        assert.strictEqual(failed.reason, "send-failed");
      }),
  );
});
