import { type UserFeedback, UserFeedbackError } from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import serverPackageJson from "../../../../apps/server/package.json" with { type: "json" };
import * as ServerConfig from "../../../../apps/server/src/config.ts";
import { detectServerEnvironmentMachineKind } from "../../../../apps/server/src/environment/ServerEnvironmentMachine.ts";
import { HostProcess } from "../../../../apps/server/src/extensionApi.ts";
import * as ManagedPolicy from "../../../../apps/server/src/policy/ManagedPolicy.ts";
import * as ProcessRunner from "../../../../apps/server/src/processRunner.ts";
import { serverBuildKind } from "../../../../apps/server/src/telemetry/AnalyticsService.ts";
import { getTelemetryIdentity } from "../../../../apps/server/src/telemetry/Identify.ts";
import * as TelemetryOptOut from "../../../../apps/server/src/telemetry/TelemetryOptOut.ts";

declare const __T3CODE_BUILD_CHANNEL__: string | undefined;

export const DEFAULT_BOTVIS_BACKEND_URL = "https://api.botvis.dev";
export const DEFAULT_BOTVIS_TELEMETRY_PING_INTERVAL_MS = 86_400_000;
const PING_TIMEOUT = "5 seconds";
const FEEDBACK_TIMEOUT = "10 seconds";
const DISABLED_ENV_VALUES = new Set(["false", "0", "no", "off"]);

export type BotvisTelemetryChannel = "stable" | "nightly" | "rc" | "dev";
export type BotvisTelemetryMode = "desktop" | "server";

export interface BotvisTelemetryPingPayload {
  readonly installId: string;
  readonly appVersion: string;
  readonly desktopVersion?: string;
  readonly channel: BotvisTelemetryChannel;
  readonly mode: BotvisTelemetryMode;
  readonly environment: {
    readonly os: string;
    readonly osRelease: string;
    readonly arch: string;
    readonly machineKind: string;
    readonly nodeVersion: string;
    readonly locale: string;
    readonly isWsl: boolean;
  };
  readonly timestamp: string;
}

export interface BotvisFeedbackPayload {
  readonly installId?: string;
  readonly message: string;
  readonly contactEmail?: string;
  readonly category: "general";
  readonly appVersion?: string;
  readonly environment?: {
    readonly os: string;
    readonly osRelease: string;
    readonly arch: string;
    readonly mode: BotvisTelemetryMode;
    readonly systemLabel?: string;
    readonly providers: ReadonlyArray<string>;
  };
  readonly submittedAt: string;
}

export class BotvisTelemetryClient extends Context.Service<
  BotvisTelemetryClient,
  {
    readonly backendUrl: string;
    readonly pingIntervalMs: number;
    readonly sendPing: Effect.Effect<boolean>;
    readonly sendFeedback: (feedback: UserFeedback) => Effect.Effect<void, UserFeedbackError>;
  }
>()("@botvis/server/telemetry/BotvisTelemetryClient") {}

const readOptionalString = (name: string) =>
  Config.String(name).pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );

const readOptionalBoolean = (name: string) =>
  Config.Boolean(name).pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<boolean>()),
  );

const readOptionalNumber = (name: string) =>
  Config.Number(name).pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<number>()),
  );

function normalizeBackendUrl(raw: string): string {
  return raw.trim().replace(/\/+$/u, "");
}

function channelFromBuildKind(
  buildKind: "dev" | "localtest" | "rc" | "nightly" | "stable",
): BotvisTelemetryChannel {
  switch (buildKind) {
    case "stable":
    case "nightly":
    case "rc":
      return buildKind;
    case "dev":
    case "localtest":
      return "dev";
  }
}

function resolveSystemLocale(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || "en";
  } catch {
    return "en";
  }
}

function isDisabledEnvFlag(value: string | undefined): boolean {
  return value !== undefined && DISABLED_ENV_VALUES.has(value.trim().toLowerCase());
}

export const make = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const hostPlatform = yield* HostProcess.Platform;
  const hostArchitecture = yield* HostProcess.Architecture;
  const hostKernelRelease = yield* HostProcess.KernelRelease;
  const httpClientOpt = yield* Effect.serviceOption(HttpClient.HttpClient);
  const policyOpt = yield* Effect.serviceOption(ManagedPolicy.ManagedPolicy);
  const fileSystemOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOpt = yield* Effect.serviceOption(Path.Path);
  const cryptoOpt = yield* Effect.serviceOption(SecureRandom.SecureRandom);
  const processRunnerOpt = yield* Effect.serviceOption(ProcessRunner.ProcessRunner);

  const hostEnv = yield* HostProcess.Environment;
  const defaultBackendUrl =
    typeof __T3CODE_BUILD_CHANNEL__ !== "undefined" ? DEFAULT_BOTVIS_BACKEND_URL : "";
  const botvisBackendUrl = yield* readOptionalString("BOTVIS_BACKEND_URL");
  const t3BackendUrl = yield* readOptionalString("T3CODE_BACKEND_URL");
  // Check HostProcess.Environment before Config.String because Effect Config treats "" as missing.
  const rawBackendUrl =
    hostEnv.BOTVIS_BACKEND_URL !== undefined
      ? hostEnv.BOTVIS_BACKEND_URL
      : Option.isSome(botvisBackendUrl)
        ? botvisBackendUrl.value
        : hostEnv.T3CODE_BACKEND_URL !== undefined
          ? hostEnv.T3CODE_BACKEND_URL
          : Option.isSome(t3BackendUrl)
            ? t3BackendUrl.value
            : defaultBackendUrl;
  const backendUrl = normalizeBackendUrl(rawBackendUrl);

  const botvisPingInterval = yield* readOptionalNumber("BOTVIS_TELEMETRY_PING_INTERVAL_MS");
  const t3PingInterval = yield* readOptionalNumber("T3CODE_TELEMETRY_PING_INTERVAL_MS");
  const configuredInterval = Option.getOrUndefined(
    Option.orElse(botvisPingInterval, () => t3PingInterval),
  );
  const pingIntervalMs =
    configuredInterval !== undefined &&
    Number.isFinite(configuredInterval) &&
    configuredInterval > 0
      ? Math.floor(configuredInterval)
      : DEFAULT_BOTVIS_TELEMETRY_PING_INTERVAL_MS;

  const botvisEnabled = yield* readOptionalBoolean("BOTVIS_TELEMETRY_ENABLED");
  const t3Enabled = yield* readOptionalBoolean("T3CODE_TELEMETRY_ENABLED");
  const telemetryEnabledConfig = Option.getOrElse(
    Option.orElse(botvisEnabled, () => t3Enabled),
    () => true,
  );

  const botvisDesktopVersion = yield* readOptionalString("BOTVIS_DESKTOP_VERSION");
  const t3DesktopVersion = yield* readOptionalString("T3CODE_DESKTOP_VERSION");
  const rawDesktopVersion = Option.getOrUndefined(
    Option.orElse(botvisDesktopVersion, () => t3DesktopVersion),
  )?.trim();
  const desktopVersion =
    rawDesktopVersion !== undefined && rawDesktopVersion.length > 0 ? rawDesktopVersion : undefined;

  const wslDistroName = Option.getOrUndefined(yield* readOptionalString("WSL_DISTRO_NAME"))?.trim();
  const isWsl =
    (wslDistroName !== undefined && wslDistroName.length > 0) ||
    (hostPlatform === "linux" && hostKernelRelease.toLowerCase().includes("microsoft"));

  const policyAllows = Option.match(policyOpt, {
    onNone: () => true,
    onSome: (policy) => ManagedPolicy.deniedBy(policy, "telemetry") === undefined,
  });

  const buildKind = yield* serverBuildKind;
  const channel = channelFromBuildKind(buildKind);
  const mode: BotvisTelemetryMode = serverConfig.mode === "desktop" ? "desktop" : "server";
  const machineKindRef = yield* Ref.make<string | null>(null);

  const isOptedOutLive = Effect.fn("BotvisTelemetryClient.isOptedOutLive")(function* () {
    if (!policyAllows || !telemetryEnabledConfig) return true;
    const hostEnv = yield* HostProcess.Environment;
    if (hostEnv.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING === "1") return true;
    const liveEnv = hostEnv.BOTVIS_TELEMETRY_ENABLED ?? hostEnv.T3CODE_TELEMETRY_ENABLED;
    if (isDisabledEnvFlag(liveEnv)) return true;

    if (Option.isSome(fileSystemOpt) && Option.isSome(pathOpt)) {
      const { optedOut } = yield* TelemetryOptOut.load.pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystemOpt.value),
        Effect.provideService(Path.Path, pathOpt.value),
        Effect.provideService(ServerConfig.ServerConfig, serverConfig),
      );
      if (optedOut) return true;
    }
    return false;
  });

  const resolveInstallId = Effect.fn("BotvisTelemetryClient.resolveInstallId")(function* () {
    if (Option.isNone(fileSystemOpt) || Option.isNone(pathOpt) || Option.isNone(cryptoOpt)) {
      return null;
    }
    const { installId } = yield* getTelemetryIdentity.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystemOpt.value),
      Effect.provideService(Path.Path, pathOpt.value),
      Effect.provideService(SecureRandom.SecureRandom, cryptoOpt.value),
      Effect.provideService(ServerConfig.ServerConfig, serverConfig),
    );
    return installId;
  });

  const resolveMachineKind = Effect.fn("BotvisTelemetryClient.resolveMachineKind")(function* () {
    const cached = yield* Ref.get(machineKindRef);
    if (cached !== null) return cached;
    let detected: string | null = null;
    if (Option.isSome(processRunnerOpt) && Option.isSome(fileSystemOpt)) {
      detected = yield* detectServerEnvironmentMachineKind().pipe(
        Effect.provideService(HostProcess.Platform, hostPlatform),
        Effect.provideService(ProcessRunner.ProcessRunner, processRunnerOpt.value),
        Effect.provideService(FileSystem.FileSystem, fileSystemOpt.value),
        Effect.catchCause(() => Effect.succeed(null)),
      );
    }
    const resolved = detected ?? hostPlatform;
    yield* Ref.set(machineKindRef, resolved);
    return resolved;
  });

  const sendPing: BotvisTelemetryClient["Service"]["sendPing"] = Effect.gen(function* () {
    if (backendUrl === "" || Option.isNone(httpClientOpt)) return false;
    if (yield* isOptedOutLive()) return false;
    const installId = yield* resolveInstallId();
    if (installId === null) return false;

    const payload: BotvisTelemetryPingPayload = {
      installId,
      appVersion: serverPackageJson.version,
      ...(desktopVersion === undefined ? {} : { desktopVersion }),
      channel,
      mode,
      environment: {
        os: hostPlatform,
        osRelease: hostKernelRelease,
        arch: hostArchitecture,
        machineKind: yield* resolveMachineKind(),
        nodeVersion: process.versions.node,
        locale: resolveSystemLocale(),
        isWsl,
      },
      timestamp: DateTime.formatIso(yield* DateTime.now),
    };

    return yield* HttpClientRequest.post(`${backendUrl}/api/v1/telemetry/ping`).pipe(
      HttpClientRequest.bodyJson(payload),
      Effect.flatMap(httpClientOpt.value.execute),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.timeout(PING_TIMEOUT),
      Effect.as(true),
      Effect.catchCause((cause) =>
        Effect.logDebug("Failed to send Botvis telemetry ping", { cause }).pipe(Effect.as(false)),
      ),
    );
  }).pipe(Effect.withSpan("BotvisTelemetryClient.sendPing"));

  const sendFeedback: BotvisTelemetryClient["Service"]["sendFeedback"] = Effect.fn(
    "BotvisTelemetryClient.sendFeedback",
  )(function* (feedback) {
    if (!policyAllows) {
      return yield* new UserFeedbackError({ reason: "unavailable" });
    }
    if (backendUrl === "" || Option.isNone(httpClientOpt)) {
      yield* Effect.logWarning(
        "Botvis feedback is unavailable because BOTVIS_BACKEND_URL is not configured",
      );
      return yield* new UserFeedbackError({ reason: "unavailable" });
    }

    const submittedAt = DateTime.formatIso(yield* DateTime.now);
    const { systemInfo } = feedback;
    let payload: BotvisFeedbackPayload;
    if (systemInfo === undefined) {
      payload = {
        message: feedback.text,
        ...(feedback.email === undefined ? {} : { contactEmail: feedback.email }),
        category: "general",
        submittedAt,
      };
    } else {
      const installId = (yield* isOptedOutLive()) ? null : yield* resolveInstallId();
      payload = {
        ...(installId === null ? {} : { installId }),
        message: feedback.text,
        ...(feedback.email === undefined ? {} : { contactEmail: feedback.email }),
        category: "general",
        appVersion: systemInfo.appVersion,
        environment: {
          os: hostPlatform,
          osRelease: hostKernelRelease,
          arch: hostArchitecture,
          mode,
          ...(systemInfo.system === null ? {} : { systemLabel: systemInfo.system }),
          providers: [...systemInfo.providers],
        },
        submittedAt,
      };
    }

    yield* HttpClientRequest.post(`${backendUrl}/api/v1/feedback`).pipe(
      HttpClientRequest.bodyJson(payload),
      Effect.flatMap(httpClientOpt.value.execute),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.timeout(FEEDBACK_TIMEOUT),
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to submit Botvis feedback", { cause }).pipe(
          Effect.andThen(Effect.fail(new UserFeedbackError({ reason: "send-failed" }))),
        ),
      ),
    );
  });

  return BotvisTelemetryClient.of({
    backendUrl,
    pingIntervalMs,
    sendPing,
    sendFeedback,
  });
});

export const BotvisTelemetryClientLive = Layer.effect(BotvisTelemetryClient, make);

export const BotvisTelemetryPingLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const client = yield* BotvisTelemetryClient;
    if (client.backendUrl === "") return;
    yield* Effect.gen(function* () {
      yield* client.sendPing;
      return yield* Effect.forever(
        Effect.sleep(Duration.millis(client.pingIntervalMs)).pipe(Effect.andThen(client.sendPing)),
        { disableYield: true },
      );
    }).pipe(Effect.ignoreCause, Effect.forkScoped);
  }),
).pipe(Layer.provideMerge(BotvisTelemetryClientLive));
