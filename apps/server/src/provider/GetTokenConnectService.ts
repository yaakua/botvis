import * as NodeOS from "node:os";
import {
  defaultInstanceIdForDriver,
  GetTokenConnectError,
  GETTOKEN_GATEWAYS,
  getTokenGateway,
  type GetTokenBalance,
  type GetTokenBalanceInput,
  type GetTokenChannelStats,
  type GetTokenChannelStatsBin,
  type GetTokenChannelStatsInput,
  type GetTokenChannelStatsItem,
  type GetTokenGateway,
  NonNegativeInt,
  ProviderDriverKind,
  ProviderInstanceId,
  type GetTokenApiKeyOption,
  type GetTokenConnectAccountSummary,
  type GetTokenConnectCancelInput,
  type GetTokenConnectCancelResult,
  type GetTokenConnectImportInput,
  type GetTokenConnectImportResult,
  type GetTokenConnectPollInput,
  type GetTokenConnectPollResult,
  type GetTokenConnectStartInput,
  type GetTokenConnectStartResult,
  type GetTokenModelPreviewItem,
  type ProviderInstanceConfig,
  type ServerSettingsError,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type * as ServerSettingsService from "../serverSettings.ts";
import { readClaudeSettingsEnv } from "./Drivers/ClaudeSkills.ts";
import {
  formatRelayBaseModelName,
  isClaudeModelSlug,
  parseGetTokenModelChannelsPayload,
  splitGetTokenModelsForProviders,
} from "./GetTokenModelCatalog.ts";
import {
  isExplicitGetTokenPlatformInstance,
  parseCodexTomlRouting,
} from "./GetTokenDeduplication.ts";

const DEFAULT_GETTOKEN_BASE_URL = "https://gettoken.dev";
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const FLOW_TTL_MS = 15 * 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
const INSTANCE_ID_MAX_CHARS = 64;
const CHANNEL_STATS_CACHE_TTL_MS = 30_000;
const CHANNEL_STATS_EXPECTED_WINDOW_SECONDS = 1_800;
const CHANNEL_STATS_EXPECTED_BUCKET_SECONDS = 60;
const CHANNEL_STATS_EXPECTED_BIN_COUNT = 30;

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

interface RemoteBootstrapState {
  readonly userName?: string | undefined;
  readonly userEmail?: string | undefined;
  readonly gatewayBaseUrl: string;
  readonly apiKeys: ReadonlyArray<GetTokenApiKeyOption>;
  readonly recommendedApiKeyId: number;
}

interface CachedModelSplit {
  readonly codexModels: ReadonlyArray<GetTokenModelPreviewItem>;
  readonly claudeModels: ReadonlyArray<GetTokenModelPreviewItem>;
}

interface ActiveGetTokenConnectFlow {
  readonly flowId: string;
  readonly baseUrl: string;
  readonly remoteSessionId: string;
  readonly pollToken: string;
  readonly expiresAtMs: number;
  accessToken?: string;
  bootstrap?: RemoteBootstrapState;
  readonly modelsByApiKeyId: Map<number, CachedModelSplit>;
}

export interface GetTokenConnectFlowStore {
  readonly flows: Map<string, ActiveGetTokenConnectFlow>;
}

export interface GetTokenChannelStatsCache {
  readonly entries: Map<
    string,
    { readonly fetchedAtMs: number; readonly data: GetTokenChannelStats }
  >;
  readonly balanceModels: Map<string, string>;
}

export function createGetTokenChannelStatsCache(): GetTokenChannelStatsCache {
  return { entries: new Map(), balanceModels: new Map() };
}

const defaultChannelStatsCache = createGetTokenChannelStatsCache();

export interface ImportGetTokenProvidersDeps {
  readonly serverSettings: Pick<
    ServerSettingsService.ServerSettingsService["Service"],
    "getSettings" | "updateProviderInstance"
  >;
  readonly store?: GetTokenConnectFlowStore;
}

export function createGetTokenConnectFlowStore(): GetTokenConnectFlowStore {
  return { flows: new Map() };
}

const defaultFlowStore = createGetTokenConnectFlowStore();

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function positiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function formatEpochIso(ms: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(ms));
}

function resolveGetTokenBaseUrl(
  override?: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Effect.Effect<string, GetTokenConnectError> {
  const raw =
    nonEmptyString(override) ?? nonEmptyString(env.GETTOKEN_BASE_URL) ?? DEFAULT_GETTOKEN_BASE_URL;
  const parsed = URL.parse(raw);
  if (!parsed || !/^https?:$/.test(parsed.protocol)) {
    return Effect.fail(
      new GetTokenConnectError({
        code: "INVALID_BASE_URL",
        detail: `Invalid GetToken base URL: ${raw}`,
      }),
    );
  }
  const isLoopback = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !isLoopback) {
    return Effect.fail(
      new GetTokenConnectError({
        code: "INVALID_BASE_URL",
        detail: "GetToken base URL must use HTTPS unless targeting localhost.",
      }),
    );
  }
  return Effect.succeed(parsed.toString().replace(/\/+$/, ""));
}

function extractApiErrorMessage(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined;
  if (isRecord(payload.error)) {
    return nonEmptyString(payload.error.message);
  }
  return nonEmptyString(payload.message);
}

function extractApiErrorCode(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined;
  if (isRecord(payload.error)) {
    return nonEmptyString(payload.error.code);
  }
  return nonEmptyString(payload.code);
}

function isBalanceModelRequiredResponse(status: number, payload: unknown): boolean {
  if (status !== 400 && status !== 404) return false;
  const code = extractApiErrorCode(payload)?.toLowerCase();
  if (code === "model_not_found") return true;
  const message = extractApiErrorMessage(payload)?.toLowerCase();
  return message !== undefined && message.includes("model");
}

const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function unwrapApiData(payload: unknown): Record<string, unknown> | undefined {
  if (!isRecord(payload)) return undefined;
  if (isRecord(payload.data)) return payload.data;
  return payload;
}

const executeJsonRequest = Effect.fn("GetTokenConnect.executeJsonRequest")(function* (
  request: HttpClientRequest.HttpClientRequest,
  errorPrefix: string,
): Effect.fn.Return<
  { readonly status: number; readonly payload: unknown },
  GetTokenConnectError,
  HttpClient.HttpClient
> {
  const http = yield* HttpClient.HttpClient;
  const response = yield* http.execute(request).pipe(
    Effect.timeoutOption(Duration.millis(REQUEST_TIMEOUT_MS)),
    Effect.mapError(
      (cause) =>
        new GetTokenConnectError({
          code: "UPSTREAM_UNAVAILABLE",
          detail: `${errorPrefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    ),
    Effect.flatMap(
      Option.match({
        onSome: (res) => Effect.succeed(res),
        onNone: () =>
          Effect.fail(
            new GetTokenConnectError({
              code: "UPSTREAM_UNAVAILABLE",
              detail: `${errorPrefix}: request timed out.`,
            }),
          ),
      }),
    ),
  );

  const payload = yield* response.json.pipe(Effect.orElseSucceed(() => undefined));
  return { status: response.status, payload };
});

function parseBalance(payload: unknown): GetTokenBalance | null {
  const data = unwrapApiData(payload);
  if (!data || data.unit !== "USD") return null;
  const remaining = data.balance ?? data.remaining;
  if (typeof remaining !== "number" || !Number.isFinite(remaining)) return null;
  const extra = nonEmptyString(data.extra);
  const kind =
    data.balance !== undefined || extra?.startsWith("Wallet balance:")
      ? "wallet"
      : data.planName
        ? "subscription"
        : extra?.startsWith("API key quota:")
          ? "key"
          : "remaining";
  return { kind, remaining };
}

const readCodexHomeGetTokenAuth = Effect.fn("GetTokenConnect.readCodexHomeAuth")(function* (
  codexHome: string,
  needBaseUrl: boolean,
  needCredential: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let baseUrl: string | undefined;
  let credential: string | undefined;

  if (needBaseUrl) {
    const toml = yield* fs
      .readFileString(path.join(codexHome, "config.toml"))
      .pipe(Effect.orElseSucceed(() => undefined));
    if (toml) {
      baseUrl = parseCodexTomlRouting(toml).baseUrl;
    }
  }

  if (needCredential) {
    const authText = yield* fs
      .readFileString(path.join(codexHome, "auth.json"))
      .pipe(Effect.orElseSucceed(() => undefined));
    if (authText) {
      const parsed = Option.getOrUndefined(decodeUnknownJson(authText));
      if (isRecord(parsed)) {
        const apiKey = nonEmptyString(parsed.OPENAI_API_KEY);
        const tokens = isRecord(parsed.tokens) ? parsed.tokens : undefined;
        credential = apiKey ?? nonEmptyString(tokens?.access_token);
      }
    }
  }

  return { baseUrl, credential };
});

const resolveGetTokenInstanceAuth = Effect.fn("GetTokenConnect.resolveInstanceAuth")(function* (
  instanceId: ProviderInstanceId,
  serverSettings: Pick<ImportGetTokenProvidersDeps["serverSettings"], "getSettings">,
): Effect.fn.Return<
  { readonly gateway: GetTokenGateway; readonly credential: string } | null,
  ServerSettingsError
> {
  const instance = (yield* serverSettings.getSettings).providerInstances[instanceId];
  if (instance && (instance.enabled === false || instance.removed)) {
    return null;
  }

  const driver =
    instance?.driver ??
    (instanceId === defaultInstanceIdForDriver(CLAUDE_DRIVER)
      ? CLAUDE_DRIVER
      : instanceId === defaultInstanceIdForDriver(CODEX_DRIVER)
        ? CODEX_DRIVER
        : undefined);
  if (driver !== CODEX_DRIVER && driver !== CLAUDE_DRIVER) {
    return null;
  }

  const config = isRecord(instance?.config) ? instance.config : undefined;
  const variables = instance?.environment;
  const readInstanceEnv = (name: string) =>
    nonEmptyString(variables?.find((item) => item.name === name)?.value);

  const explicitBaseUrl =
    nonEmptyString(config?.apiBaseUrl) ??
    readInstanceEnv(driver === CODEX_DRIVER ? "OPENAI_BASE_URL" : "ANTHROPIC_BASE_URL");
  if (explicitBaseUrl !== undefined && getTokenGateway(explicitBaseUrl) === undefined) {
    return null;
  }

  const explicitCredential =
    driver === CODEX_DRIVER
      ? readInstanceEnv("OPENAI_API_KEY")
      : (readInstanceEnv("ANTHROPIC_AUTH_TOKEN") ?? readInstanceEnv("ANTHROPIC_API_KEY"));

  if (explicitBaseUrl !== undefined && explicitCredential !== undefined) {
    const gateway = getTokenGateway(explicitBaseUrl);
    return gateway ? { gateway, credential: explicitCredential } : null;
  }

  const hostEnv = yield* HostProcess.Environment;
  const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOpt = yield* Effect.serviceOption(Path.Path);

  if (driver === CLAUDE_DRIVER) {
    const claudeConfigDir = readInstanceEnv("CLAUDE_CONFIG_DIR");
    const claudeEnv: NodeJS.ProcessEnv = {
      ...hostEnv,
      ...(claudeConfigDir ? { CLAUDE_CONFIG_DIR: claudeConfigDir } : {}),
    };
    const settingsEnv =
      Option.isSome(fsOpt) && Option.isSome(pathOpt)
        ? yield* readClaudeSettingsEnv(
            { homePath: nonEmptyString(config?.homePath) ?? "" },
            undefined,
            claudeEnv,
          ).pipe(
            Effect.provideService(FileSystem.FileSystem, fsOpt.value),
            Effect.provideService(Path.Path, pathOpt.value),
          )
        : undefined;

    const baseUrl =
      explicitBaseUrl ??
      nonEmptyString(settingsEnv?.ANTHROPIC_BASE_URL) ??
      nonEmptyString(hostEnv.ANTHROPIC_BASE_URL);
    const gateway = getTokenGateway(baseUrl);
    if (!gateway) return null;

    const credential =
      explicitCredential ??
      nonEmptyString(settingsEnv?.ANTHROPIC_AUTH_TOKEN) ??
      nonEmptyString(settingsEnv?.ANTHROPIC_API_KEY) ??
      nonEmptyString(hostEnv.ANTHROPIC_AUTH_TOKEN) ??
      nonEmptyString(hostEnv.ANTHROPIC_API_KEY);
    if (!credential) return null;
    return { gateway, credential };
  }

  let codexHomeAuth:
    | { readonly baseUrl?: string | undefined; readonly credential?: string | undefined }
    | undefined;
  if (Option.isSome(fsOpt) && Option.isSome(pathOpt)) {
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const rawHome =
      nonEmptyString(config?.shadowHomePath) ??
      nonEmptyString(config?.homePath) ??
      readInstanceEnv("CODEX_HOME") ??
      nonEmptyString(hostEnv.CODEX_HOME) ??
      pathOpt.value.join(homeDirectory, ".codex");
    const codexHome = pathOpt.value.resolve(expandHomePath(rawHome, homeDirectory));
    codexHomeAuth = yield* readCodexHomeGetTokenAuth(
      codexHome,
      explicitBaseUrl === undefined,
      explicitCredential === undefined,
    ).pipe(
      Effect.provideService(FileSystem.FileSystem, fsOpt.value),
      Effect.provideService(Path.Path, pathOpt.value),
    );
  }

  const baseUrl =
    explicitBaseUrl ?? codexHomeAuth?.baseUrl ?? nonEmptyString(hostEnv.OPENAI_BASE_URL);
  const gateway = getTokenGateway(baseUrl);
  if (!gateway) return null;

  const credential =
    explicitCredential ?? codexHomeAuth?.credential ?? nonEmptyString(hostEnv.OPENAI_API_KEY);
  if (!credential) return null;
  return { gateway, credential };
});

function nonNegativeSafeInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  return undefined;
}

function nonNegativeFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  return undefined;
}

function parseChannelStatsBin(value: unknown): GetTokenChannelStatsBin | null {
  if (!isRecord(value)) return null;
  const success = nonNegativeSafeInt(value.success);
  const failure = nonNegativeSafeInt(value.failure);
  if (success === undefined || failure === undefined) return null;
  if (!Number.isSafeInteger(success + failure)) return null;
  const ttftMsSum = nonNegativeFiniteNumber(value.ttft_ms_sum);
  const ttftSamples = nonNegativeSafeInt(value.ttft_samples);
  return {
    success: NonNegativeInt.make(success),
    failure: NonNegativeInt.make(failure),
    ...(ttftMsSum !== undefined ? { ttftMsSum } : {}),
    ...(ttftSamples !== undefined ? { ttftSamples: NonNegativeInt.make(ttftSamples) } : {}),
  };
}

function parseChannelStatsItem(value: unknown): GetTokenChannelStatsItem | null {
  if (!isRecord(value)) return null;
  const model = nonEmptyString(value.model);
  const routeKey = nonEmptyString(value.route_key);
  const routedModel = nonEmptyString(value.routed_model);
  if (!model || !routeKey || !routedModel) return null;
  if (!Array.isArray(value.bins) || value.bins.length !== CHANNEL_STATS_EXPECTED_BIN_COUNT) {
    return null;
  }
  const bins: GetTokenChannelStatsBin[] = [];
  let sumSuccess = 0;
  let sumFailure = 0;
  for (const rawBin of value.bins) {
    const parsedBin = parseChannelStatsBin(rawBin);
    if (!parsedBin) return null;
    bins.push(parsedBin);
    sumSuccess += parsedBin.success;
    sumFailure += parsedBin.failure;
  }
  const success = nonNegativeSafeInt(value.success) ?? sumSuccess;
  const failure = nonNegativeSafeInt(value.failure) ?? sumFailure;
  const successRate =
    value.success_rate === null
      ? null
      : typeof value.success_rate === "number" &&
          Number.isFinite(value.success_rate) &&
          value.success_rate >= 0 &&
          value.success_rate <= 1
        ? value.success_rate
        : null;
  const hasAvgTtft = "avg_ttft_ms" in value;
  const avgTtftMs = hasAvgTtft
    ? value.avg_ttft_ms === null
      ? null
      : (nonNegativeFiniteNumber(value.avg_ttft_ms) ?? null)
    : undefined;
  const ttftSamples = nonNegativeSafeInt(value.ttft_samples);
  const hasAvgDuration = "avg_duration_ms" in value;
  const avgDurationMs = hasAvgDuration
    ? value.avg_duration_ms === null
      ? null
      : (nonNegativeFiniteNumber(value.avg_duration_ms) ?? null)
    : undefined;
  const durationSamples = nonNegativeSafeInt(value.duration_samples);

  return {
    model,
    routeKey,
    routedModel,
    attribution: nonEmptyString(value.attribution) ?? "partial",
    bins,
    success: NonNegativeInt.make(success),
    failure: NonNegativeInt.make(failure),
    successRate,
    ...(hasAvgTtft ? { avgTtftMs: avgTtftMs ?? null } : {}),
    ...(ttftSamples !== undefined ? { ttftSamples: NonNegativeInt.make(ttftSamples) } : {}),
    ...(hasAvgDuration ? { avgDurationMs: avgDurationMs ?? null } : {}),
    ...(durationSamples !== undefined
      ? { durationSamples: NonNegativeInt.make(durationSamples) }
      : {}),
  };
}

function parseChannelStats(payload: unknown): GetTokenChannelStats | null {
  if (!isRecord(payload) || payload.code !== 0) return null;
  const data = unwrapApiData(payload);
  if (!data) return null;
  const generatedAt = nonEmptyString(data.generated_at);
  const windowStart = nonEmptyString(data.window_start);
  const windowEnd = nonEmptyString(data.window_end) ?? generatedAt;
  if (
    !generatedAt ||
    !windowStart ||
    !windowEnd ||
    !Number.isFinite(Date.parse(generatedAt)) ||
    !Number.isFinite(Date.parse(windowStart)) ||
    !Number.isFinite(Date.parse(windowEnd))
  ) {
    return null;
  }
  const windowSeconds = nonNegativeSafeInt(data.window_seconds);
  const bucketSeconds = nonNegativeSafeInt(data.bucket_seconds);
  if (
    windowSeconds !== CHANNEL_STATS_EXPECTED_WINDOW_SECONDS ||
    bucketSeconds !== CHANNEL_STATS_EXPECTED_BUCKET_SECONDS ||
    !Array.isArray(data.items)
  ) {
    return null;
  }
  const items: GetTokenChannelStatsItem[] = [];
  for (const rawItem of data.items) {
    const parsedItem = parseChannelStatsItem(rawItem);
    if (parsedItem) {
      items.push(parsedItem);
    }
  }
  if (data.items.length > 0 && items.length === 0) {
    return null;
  }
  const maxAgeSeconds = nonNegativeSafeInt(data.max_age_seconds);
  const refreshIntervalSeconds = nonNegativeSafeInt(data.refresh_interval_seconds);
  return {
    generatedAt,
    windowStart,
    windowEnd,
    windowSeconds: NonNegativeInt.make(windowSeconds),
    bucketSeconds: NonNegativeInt.make(bucketSeconds),
    ...(maxAgeSeconds !== undefined ? { maxAgeSeconds: NonNegativeInt.make(maxAgeSeconds) } : {}),
    ...(refreshIntervalSeconds !== undefined
      ? { refreshIntervalSeconds: NonNegativeInt.make(refreshIntervalSeconds) }
      : {}),
    source: nonEmptyString(data.source) ?? "channel_monitor",
    ...(typeof data.cache_refreshed === "boolean" ? { cacheRefreshed: data.cache_refreshed } : {}),
    items,
  };
}

function channelStatsCacheKey(gateway: GetTokenGateway, credential: string): string {
  return `${gateway}\0${credential}`;
}

export const getTokenBalance = Effect.fn("GetTokenConnect.balance")(function* (
  { instanceId }: GetTokenBalanceInput,
  serverSettings: Pick<ImportGetTokenProvidersDeps["serverSettings"], "getSettings">,
  options?: { readonly cache?: GetTokenChannelStatsCache },
) {
  const auth = yield* resolveGetTokenInstanceAuth(instanceId, serverSettings);
  if (!auth) return null;

  const cache = options?.cache ?? defaultChannelStatsCache;
  const cacheKey = channelStatsCacheKey(auth.gateway, auth.credential);
  const gatewayBase = GETTOKEN_GATEWAYS[auth.gateway];

  const fetchBalance = (model?: string) => {
    const url = model
      ? `${gatewayBase}/v1/user/balance?model=${encodeURIComponent(model)}`
      : `${gatewayBase}/v1/user/balance`;
    const request = HttpClientRequest.get(url).pipe(
      HttpClientRequest.setHeader("accept", "application/json"),
      HttpClientRequest.bearerToken(auth.credential),
    );
    return executeJsonRequest(request, "GetToken balance unavailable").pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.timeout(Duration.seconds(6)),
      Effect.orElseSucceed(() => null),
    );
  };

  const discoverBalanceModels = () => {
    const request = HttpClientRequest.get(
      `${gatewayBase}/v1/model-channels?include_stats=false`,
    ).pipe(
      HttpClientRequest.setHeader("accept", "application/json"),
      HttpClientRequest.bearerToken(auth.credential),
    );
    return executeJsonRequest(request, "GetToken model channels unavailable").pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.timeout(Duration.seconds(6)),
      Effect.map(({ status, payload }) => {
        if (status !== 200) return [] as ReadonlyArray<string>;
        const channels = parseGetTokenModelChannelsPayload(payload);
        if (!channels || channels.length === 0) return [] as ReadonlyArray<string>;
        const defaultChannels = channels.filter((item) => item.isDefaultChannel);
        const ordered = defaultChannels.length > 0 ? defaultChannels : channels;
        const picked: string[] = [];
        const seenModels = new Set<string>();
        const seenPlatforms = new Set<string>();
        // Prefer distinct upstream platforms first so a stalled upstream channel does not
        // block fallback balance probes.
        for (const item of ordered) {
          const modelKey = item.baseModel.toLowerCase();
          const platformKey = item.platform.toLowerCase();
          if (seenModels.has(modelKey)) continue;
          if (platformKey && seenPlatforms.has(platformKey)) continue;
          seenModels.add(modelKey);
          if (platformKey) seenPlatforms.add(platformKey);
          picked.push(item.baseModel);
          if (picked.length >= 3) return picked;
        }
        for (const item of ordered) {
          const modelKey = item.baseModel.toLowerCase();
          if (seenModels.has(modelKey)) continue;
          seenModels.add(modelKey);
          picked.push(item.baseModel);
          if (picked.length >= 3) return picked;
        }
        return picked;
      }),
      Effect.orElseSucceed(() => [] as ReadonlyArray<string>),
    );
  };

  const tryBalanceForModel = (model: string) =>
    fetchBalance(model).pipe(
      Effect.map((response) => {
        if (response?.status !== 200) return null;
        const parsed = parseBalance(response.payload);
        if (parsed !== null) {
          cache.balanceModels.set(cacheKey, model);
        }
        return parsed;
      }),
    );

  const triedModels = new Set<string>();
  const cachedModel = cache.balanceModels.get(cacheKey);
  if (cachedModel) {
    triedModels.add(cachedModel.toLowerCase());
    const fromCached = yield* tryBalanceForModel(cachedModel);
    if (fromCached !== null) {
      return fromCached;
    }
    cache.balanceModels.delete(cacheKey);
  } else {
    const bare = yield* fetchBalance();
    if (bare?.status === 200) {
      return parseBalance(bare.payload);
    }
    if (bare !== null && !isBalanceModelRequiredResponse(bare.status, bare.payload)) {
      return null;
    }
  }

  const statsItems = [...(cache.entries.get(cacheKey)?.data.items ?? [])].toSorted(
    (left, right) => right.success - left.success,
  );
  let statsAttempts = 0;
  for (const item of statsItems) {
    const key = item.model.toLowerCase();
    if (triedModels.has(key)) continue;
    triedModels.add(key);
    const fromStats = yield* tryBalanceForModel(item.model);
    if (fromStats !== null) {
      return fromStats;
    }
    statsAttempts += 1;
    if (statsAttempts >= 2) break;
  }

  const discoveredModels = yield* discoverBalanceModels();
  for (const model of discoveredModels) {
    const key = model.toLowerCase();
    if (triedModels.has(key)) continue;
    triedModels.add(key);
    const fromCatalog = yield* tryBalanceForModel(model);
    if (fromCatalog !== null) {
      return fromCatalog;
    }
  }
  return null;
});

export const getTokenChannelStats = Effect.fn("GetTokenConnect.channelStats")(function* (
  { instanceId, forceRefresh }: GetTokenChannelStatsInput,
  serverSettings: Pick<ImportGetTokenProvidersDeps["serverSettings"], "getSettings">,
  options?: { readonly cache?: GetTokenChannelStatsCache },
) {
  const auth = yield* resolveGetTokenInstanceAuth(instanceId, serverSettings);
  if (!auth) return null;

  const cache = options?.cache ?? defaultChannelStatsCache;
  const cacheKey = channelStatsCacheKey(auth.gateway, auth.credential);
  const nowMs = yield* Clock.currentTimeMillis;

  if (forceRefresh !== true) {
    const cached = cache.entries.get(cacheKey);
    if (cached && nowMs - cached.fetchedAtMs < CHANNEL_STATS_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const query =
    forceRefresh === true
      ? "window_minutes=30&source=channel_monitor&force_refresh=true"
      : "window_minutes=30&source=channel_monitor";
  let request = HttpClientRequest.get(
    `${GETTOKEN_GATEWAYS[auth.gateway]}/v1/model-channels/stats?${query}`,
  ).pipe(
    HttpClientRequest.setHeader("accept", "application/json"),
    HttpClientRequest.bearerToken(auth.credential),
  );
  if (forceRefresh === true) {
    request = HttpClientRequest.setHeader(request, "cache-control", "no-cache, no-store");
  }

  const fetched = yield* executeJsonRequest(request, "GetToken channel stats unavailable").pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.timeout(Duration.seconds(12)),
    Effect.map(({ status, payload }) => (status === 200 ? parseChannelStats(payload) : null)),
    Effect.orElseSucceed(() => null),
  );

  if (!fetched) return null;

  const completedMs = yield* Clock.currentTimeMillis;
  const existing = cache.entries.get(cacheKey);
  if (existing && Date.parse(fetched.generatedAt) < Date.parse(existing.data.generatedAt)) {
    return existing.data;
  }
  cache.entries.set(cacheKey, { fetchedAtMs: completedMs, data: fetched });
  return fetched;
});

function pruneExpiredFlows(store: GetTokenConnectFlowStore, nowMs: number) {
  for (const [id, flow] of store.flows) {
    if (flow.expiresAtMs <= nowMs) {
      store.flows.delete(id);
    }
  }
}

function allocateRelayInstanceId(
  driver: ProviderDriverKind,
  seed: string,
  usedIds: Set<string>,
  fallbackToken: string,
): ProviderInstanceId {
  const slug = seed
    .replace(/[^a-zA-Z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  const base = `${driver}_${slug || "gettoken"}`.slice(0, INSTANCE_ID_MAX_CHARS);
  if (!usedIds.has(base)) {
    usedIds.add(base);
    return ProviderInstanceId.make(base);
  }
  for (let suffix = 2; suffix < 10_000; suffix++) {
    const suffixText = `_${suffix}`;
    const candidate = `${base.slice(0, INSTANCE_ID_MAX_CHARS - suffixText.length)}${suffixText}`;
    if (!usedIds.has(candidate)) {
      usedIds.add(candidate);
      return ProviderInstanceId.make(candidate);
    }
  }
  const randomSuffix = fallbackToken.replaceAll("-", "").slice(0, 6);
  const fallback = `${driver}_gettoken_${randomSuffix}`.slice(0, INSTANCE_ID_MAX_CHARS);
  usedIds.add(fallback);
  return ProviderInstanceId.make(fallback);
}

function parseBootstrapPayload(payload: unknown): RemoteBootstrapState | undefined {
  const data = unwrapApiData(payload);
  if (!data) return undefined;
  const user = isRecord(data.user) ? data.user : undefined;
  const gateway = isRecord(data.gateway) ? data.gateway : undefined;
  const gatewayBaseUrl = nonEmptyString(gateway?.baseUrl)?.replace(/\/+$/, "");
  if (!gatewayBaseUrl) return undefined;

  const rawKeys = Array.isArray(data.apiKeys) ? data.apiKeys : [];
  const apiKeys: GetTokenApiKeyOption[] = [];
  for (const rawKey of rawKeys) {
    if (!isRecord(rawKey)) continue;
    const id = positiveInt(rawKey.id);
    if (id === undefined) continue;
    apiKeys.push({
      id: NonNegativeInt.make(id),
      name: nonEmptyString(rawKey.name) ?? `API Key #${id}`,
      masked: nonEmptyString(rawKey.masked) ?? "••••••••",
      isDefault: rawKey.isDefault === true,
    });
  }
  const recommendedApiKeyId =
    positiveInt(data.recommendedApiKeyId) ??
    apiKeys.find((item) => item.isDefault)?.id ??
    apiKeys[0]?.id;
  if (recommendedApiKeyId === undefined) return undefined;

  return {
    ...(nonEmptyString(user?.name) ? { userName: nonEmptyString(user?.name) } : {}),
    ...(nonEmptyString(user?.email) ? { userEmail: nonEmptyString(user?.email) } : {}),
    gatewayBaseUrl,
    apiKeys,
    recommendedApiKeyId,
  };
}

function parseFallbackOpenAiModels(payload: unknown): CachedModelSplit {
  if (!isRecord(payload)) return { codexModels: [], claudeModels: [] };
  const rawItems = Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload.models)
      ? payload.models
      : [];
  const codexModels: GetTokenModelPreviewItem[] = [];
  const claudeModels: GetTokenModelPreviewItem[] = [];
  const seen = new Set<string>();

  for (const item of rawItems) {
    if (!isRecord(item)) continue;
    const slug = nonEmptyString(item.id) ?? nonEmptyString(item.slug);
    if (!slug) continue;
    const key = slug.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const platform = nonEmptyString(item.platform)?.toLowerCase() ?? "";
    const preview: GetTokenModelPreviewItem = {
      slug,
      name:
        nonEmptyString(item.display_name) ??
        nonEmptyString(item.name) ??
        formatRelayBaseModelName(slug),
      isDefaultChannel: !slug.includes("/"),
      platform,
    };
    if (isClaudeModelSlug(slug, platform)) {
      claudeModels.push(preview);
    } else {
      codexModels.push(preview);
    }
  }

  return { codexModels, claudeModels };
}

const fetchDesktopBootstrap = Effect.fn("GetTokenConnect.fetchDesktopBootstrap")(function* (
  baseUrl: string,
  accessToken: string,
): Effect.fn.Return<RemoteBootstrapState, GetTokenConnectError, HttpClient.HttpClient> {
  const request = HttpClientRequest.get(`${baseUrl}/api/desktop/bootstrap`).pipe(
    HttpClientRequest.setHeader("accept", "application/json"),
    HttpClientRequest.setHeader("authorization", `Bearer ${accessToken}`),
  );
  const { status, payload } = yield* executeJsonRequest(
    request,
    "Failed to load GetToken account info",
  );
  if (status < 200 || status >= 300) {
    return yield* new GetTokenConnectError({
      code: "UPSTREAM_UNAVAILABLE",
      detail: extractApiErrorMessage(payload) ?? `GetToken bootstrap failed (HTTP ${status}).`,
    });
  }
  const parsed = parseBootstrapPayload(payload);
  if (!parsed) {
    return yield* new GetTokenConnectError({
      code: "NO_API_KEY",
      detail: "GetToken account returned no usable API key or gateway endpoint.",
    });
  }
  return parsed;
});

const fetchDesktopCredential = Effect.fn("GetTokenConnect.fetchDesktopCredential")(function* (
  baseUrl: string,
  accessToken: string,
  apiKeyId: number,
): Effect.fn.Return<
  { readonly apiKey: string; readonly gatewayBaseUrl: string },
  GetTokenConnectError,
  HttpClient.HttpClient
> {
  const request = HttpClientRequest.post(`${baseUrl}/api/desktop/bootstrap/credential`).pipe(
    HttpClientRequest.setHeader("accept", "application/json"),
    HttpClientRequest.setHeader("authorization", `Bearer ${accessToken}`),
    HttpClientRequest.bodyJsonUnsafe({ apiKeyId }),
  );
  const { status, payload } = yield* executeJsonRequest(
    request,
    "Failed to fetch GetToken API key",
  );
  if (status < 200 || status >= 300) {
    return yield* new GetTokenConnectError({
      code: "UPSTREAM_UNAVAILABLE",
      detail:
        extractApiErrorMessage(payload) ?? `GetToken credential request failed (HTTP ${status}).`,
    });
  }
  const data = unwrapApiData(payload);
  const credential = isRecord(data?.credential) ? data.credential : undefined;
  const apiKey = nonEmptyString(credential?.apiKey);
  const gatewayBaseUrl = nonEmptyString(credential?.baseUrl)?.replace(/\/+$/, "");
  if (!apiKey || !gatewayBaseUrl) {
    return yield* new GetTokenConnectError({
      code: "NO_API_KEY",
      detail: "GetToken did not return a valid API key credential.",
    });
  }
  return { apiKey, gatewayBaseUrl };
});

const fetchModelsForApiKey = Effect.fn("GetTokenConnect.fetchModelsForApiKey")(function* (
  flow: ActiveGetTokenConnectFlow,
  apiKeyId: number,
): Effect.fn.Return<CachedModelSplit, GetTokenConnectError, HttpClient.HttpClient> {
  const cached = flow.modelsByApiKeyId.get(apiKeyId);
  if (cached) return cached;

  const accessToken = flow.accessToken;
  if (!accessToken) {
    return { codexModels: [], claudeModels: [] };
  }

  const request = HttpClientRequest.get(
    `${flow.baseUrl}/api/desktop/model-channels?apiKeyId=${encodeURIComponent(String(apiKeyId))}`,
  ).pipe(
    HttpClientRequest.setHeader("accept", "application/json"),
    HttpClientRequest.setHeader("authorization", `Bearer ${accessToken}`),
  );
  const { status, payload } = yield* executeJsonRequest(
    request,
    "Failed to load GetToken model catalog",
  ).pipe(Effect.orElseSucceed(() => ({ status: 0, payload: undefined })));

  if (status >= 200 && status < 300) {
    const parsedChannels = parseGetTokenModelChannelsPayload(payload);
    if (parsedChannels && parsedChannels.length > 0) {
      const split = splitGetTokenModelsForProviders(parsedChannels);
      flow.modelsByApiKeyId.set(apiKeyId, split);
      return split;
    }
  }

  // Graceful fallback to gateway /v1/models when model-channels is unavailable.
  const credential = yield* fetchDesktopCredential(flow.baseUrl, accessToken, apiKeyId).pipe(
    Effect.option,
  );
  if (Option.isSome(credential)) {
    const gatewayModelsUrl = `${credential.value.gatewayBaseUrl.replace(/\/v1$/i, "")}/v1/models`;
    const gatewayRequest = HttpClientRequest.get(gatewayModelsUrl).pipe(
      HttpClientRequest.setHeader("accept", "application/json"),
      HttpClientRequest.setHeader("authorization", `Bearer ${credential.value.apiKey}`),
    );
    const fallbackResult = yield* executeJsonRequest(
      gatewayRequest,
      "Failed to load GetToken gateway models",
    ).pipe(Effect.orElseSucceed(() => ({ status: 0, payload: undefined })));
    if (fallbackResult.status >= 200 && fallbackResult.status < 300) {
      const split = parseFallbackOpenAiModels(fallbackResult.payload);
      flow.modelsByApiKeyId.set(apiKeyId, split);
      return split;
    }
  }

  const empty: CachedModelSplit = { codexModels: [], claudeModels: [] };
  flow.modelsByApiKeyId.set(apiKeyId, empty);
  return empty;
});

export const startGetTokenConnect = Effect.fn("GetTokenConnect.start")(function* (
  input: GetTokenConnectStartInput,
  options?: {
    readonly store?: GetTokenConnectFlowStore;
    readonly env?: NodeJS.ProcessEnv;
  },
): Effect.fn.Return<
  GetTokenConnectStartResult,
  GetTokenConnectError,
  HttpClient.HttpClient | SecureRandom.SecureRandom
> {
  const store = options?.store ?? defaultFlowStore;
  const nowMs = yield* Clock.currentTimeMillis;
  pruneExpiredFlows(store, nowMs);

  const baseUrl = yield* resolveGetTokenBaseUrl(input.baseUrl, options?.env);
  const deviceName =
    nonEmptyString(input.deviceName) ?? (NodeOS.hostname().trim() || "Botvis Desktop");

  const request = HttpClientRequest.post(`${baseUrl}/api/desktop/connect/sessions`).pipe(
    HttpClientRequest.setHeader("accept", "application/json"),
    HttpClientRequest.bodyJsonUnsafe({
      clientName: "Botvis",
      deviceName,
    }),
  );

  const { status, payload } = yield* executeJsonRequest(
    request,
    "Could not start GetToken login session",
  );
  if (status < 200 || status >= 300) {
    return yield* new GetTokenConnectError({
      code: "UPSTREAM_UNAVAILABLE",
      detail:
        extractApiErrorMessage(payload) ??
        `GetToken login endpoint returned HTTP ${status}. Ensure GetToken has deployed external client connect support.`,
    });
  }

  const data = unwrapApiData(payload);
  const remoteSessionId = nonEmptyString(data?.sessionId);
  const pollToken = nonEmptyString(data?.pollToken);
  const authorizeUrl = nonEmptyString(data?.authorizeUrl);
  const expiresAt = nonEmptyString(data?.expiresAt) ?? formatEpochIso(nowMs + FLOW_TTL_MS);
  const pollIntervalMs = positiveInt(data?.pollIntervalMs) ?? DEFAULT_POLL_INTERVAL_MS;

  if (!remoteSessionId || !pollToken || !authorizeUrl) {
    return yield* new GetTokenConnectError({
      code: "UPSTREAM_UNAVAILABLE",
      detail: "GetToken returned an incomplete login session response.",
    });
  }

  const parsedExpiresAtMs = Date.parse(expiresAt);
  const expiresAtMs = Number.isFinite(parsedExpiresAtMs)
    ? Math.max(parsedExpiresAtMs, nowMs + 60_000)
    : nowMs + FLOW_TTL_MS;

  const random = yield* SecureRandom.SecureRandom;
  const flowId = yield* random.uuidV4();
  store.flows.set(flowId, {
    flowId,
    baseUrl,
    remoteSessionId,
    pollToken,
    expiresAtMs,
    modelsByApiKeyId: new Map(),
  });

  return {
    flowId,
    authorizeUrl,
    expiresAt,
    pollIntervalMs: NonNegativeInt.make(pollIntervalMs),
  };
});

export const pollGetTokenConnect = Effect.fn("GetTokenConnect.poll")(function* (
  input: GetTokenConnectPollInput,
  options?: { readonly store?: GetTokenConnectFlowStore },
): Effect.fn.Return<GetTokenConnectPollResult, GetTokenConnectError, HttpClient.HttpClient> {
  const store = options?.store ?? defaultFlowStore;
  const nowMs = yield* Clock.currentTimeMillis;
  pruneExpiredFlows(store, nowMs);

  const flow = store.flows.get(input.flowId);
  if (!flow) {
    return { status: "expired" as const };
  }

  if (!flow.accessToken) {
    const request = HttpClientRequest.get(
      `${flow.baseUrl}/api/desktop/connect/sessions/${encodeURIComponent(flow.remoteSessionId)}`,
    ).pipe(
      HttpClientRequest.setHeader("accept", "application/json"),
      HttpClientRequest.setHeader("x-connect-poll-token", flow.pollToken),
    );
    const { status, payload } = yield* executeJsonRequest(
      request,
      "Failed to check GetToken login status",
    );
    if (status === 404 || status === 410) {
      store.flows.delete(flow.flowId);
      return { status: "expired" as const };
    }
    if (status < 200 || status >= 300) {
      return yield* new GetTokenConnectError({
        code: "UPSTREAM_UNAVAILABLE",
        detail: extractApiErrorMessage(payload) ?? `GetToken poll request failed (HTTP ${status}).`,
      });
    }

    const data = unwrapApiData(payload);
    const remoteStatus = nonEmptyString(data?.status);
    if (remoteStatus === "pending") {
      return {
        status: "pending" as const,
        expiresAt: nonEmptyString(data?.expiresAt) ?? formatEpochIso(flow.expiresAtMs),
      };
    }
    if (remoteStatus === "denied") {
      store.flows.delete(flow.flowId);
      return { status: "denied" as const };
    }
    if (remoteStatus === "expired") {
      store.flows.delete(flow.flowId);
      return { status: "expired" as const };
    }
    if (remoteStatus === "approved") {
      const accessToken = nonEmptyString(data?.accessToken);
      if (!accessToken) {
        return yield* new GetTokenConnectError({
          code: "UPSTREAM_UNAVAILABLE",
          detail: "GetToken approved the login but did not return an access token.",
        });
      }
      flow.accessToken = accessToken;
    } else {
      return yield* new GetTokenConnectError({
        code: "UPSTREAM_UNAVAILABLE",
        detail: `Unexpected GetToken login status: ${remoteStatus ?? "unknown"}.`,
      });
    }
  }

  const bootstrap =
    flow.bootstrap ?? (yield* fetchDesktopBootstrap(flow.baseUrl, flow.accessToken));
  flow.bootstrap = bootstrap;

  const requestedApiKeyId =
    input.apiKeyId !== undefined && bootstrap.apiKeys.some((item) => item.id === input.apiKeyId)
      ? input.apiKeyId
      : bootstrap.recommendedApiKeyId;

  const models = yield* fetchModelsForApiKey(flow, requestedApiKeyId);

  const account: GetTokenConnectAccountSummary = {
    ...(bootstrap.userName ? { userName: bootstrap.userName } : {}),
    ...(bootstrap.userEmail ? { userEmail: bootstrap.userEmail } : {}),
    gatewayBaseUrl: bootstrap.gatewayBaseUrl,
    apiKeys: bootstrap.apiKeys,
    selectedApiKeyId: NonNegativeInt.make(requestedApiKeyId),
    codexModels: models.codexModels,
    claudeModels: models.claudeModels,
  };

  return {
    status: "approved" as const,
    account,
  };
});

export const importGetTokenProviders = Effect.fn("GetTokenConnect.importProviders")(function* (
  input: GetTokenConnectImportInput,
  deps: ImportGetTokenProvidersDeps,
): Effect.fn.Return<
  GetTokenConnectImportResult,
  GetTokenConnectError | ServerSettingsError,
  HttpClient.HttpClient | SecureRandom.SecureRandom
> {
  const store = deps.store ?? defaultFlowStore;
  const nowMs = yield* Clock.currentTimeMillis;
  pruneExpiredFlows(store, nowMs);

  if (!input.importCodex && !input.importClaude) {
    return yield* new GetTokenConnectError({
      code: "NOTHING_SELECTED",
      detail: "Select at least one provider (Codex or Claude Code) to import.",
    });
  }

  const flow = store.flows.get(input.flowId);
  if (!flow) {
    return yield* new GetTokenConnectError({
      code: "FLOW_EXPIRED",
      detail: "GetToken login session expired. Please sign in again.",
    });
  }
  if (!flow.accessToken) {
    return yield* new GetTokenConnectError({
      code: "FLOW_NOT_APPROVED",
      detail: "GetToken login has not been approved yet.",
    });
  }

  const bootstrap =
    flow.bootstrap ?? (yield* fetchDesktopBootstrap(flow.baseUrl, flow.accessToken));
  flow.bootstrap = bootstrap;

  const selectedApiKeyId =
    input.apiKeyId !== undefined && bootstrap.apiKeys.some((item) => item.id === input.apiKeyId)
      ? input.apiKeyId
      : bootstrap.recommendedApiKeyId;

  const [credential, models, currentSettings] = yield* Effect.all([
    fetchDesktopCredential(flow.baseUrl, flow.accessToken, selectedApiKeyId),
    fetchModelsForApiKey(flow, selectedApiKeyId),
    deps.serverSettings.getSettings,
  ]);

  const usedIds = new Set<string>([
    "codex",
    "claudeAgent",
    ...Object.keys(currentSettings.providerInstances ?? {}),
  ]);

  const findExistingGetTokenInstanceWithApiKey = (
    driver: ProviderDriverKind,
    apiKey: string,
  ): ProviderInstanceId | undefined => {
    const envNames =
      driver === CODEX_DRIVER ? ["OPENAI_API_KEY"] : ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"];
    for (const [rawId, entry] of Object.entries(currentSettings.providerInstances ?? {})) {
      if (entry.driver !== driver || !isExplicitGetTokenPlatformInstance(entry, rawId)) continue;
      const existingKey = entry.environment?.find(
        (variable) => envNames.includes(variable.name) && typeof variable.value === "string",
      );
      if (
        existingKey &&
        typeof existingKey.value === "string" &&
        existingKey.value.trim() === apiKey
      ) {
        return ProviderInstanceId.make(rawId);
      }
    }
    return undefined;
  };

  const preservedHomeConfig = (
    existingInstanceId: ProviderInstanceId | undefined,
  ): Record<string, unknown> => {
    if (!existingInstanceId) return {};
    const existing = currentSettings.providerInstances?.[existingInstanceId];
    const config =
      existing?.config !== null && typeof existing?.config === "object"
        ? (existing.config as Record<string, unknown>)
        : undefined;
    if (!config) return {};
    return {
      ...(typeof config.homePath === "string" && config.homePath.trim().length > 0
        ? { homePath: config.homePath }
        : {}),
      ...(typeof config.shadowHomePath === "string" && config.shadowHomePath.trim().length > 0
        ? { shadowHomePath: config.shadowHomePath }
        : {}),
    };
  };

  const random = yield* SecureRandom.SecureRandom;
  let codexInstanceId: ProviderInstanceId | undefined;
  let claudeInstanceId: ProviderInstanceId | undefined;

  if (input.importCodex) {
    const displayName = input.codexDisplayName?.trim() || "GetToken";
    const existingInstanceId = findExistingGetTokenInstanceWithApiKey(
      CODEX_DRIVER,
      credential.apiKey,
    );
    const instanceId =
      existingInstanceId ??
      allocateRelayInstanceId(CODEX_DRIVER, "gettoken", usedIds, yield* random.uuidV4());
    const instance: ProviderInstanceConfig = {
      driver: CODEX_DRIVER,
      enabled: true,
      displayName,
      config: {
        ...preservedHomeConfig(existingInstanceId),
        setupMode: "existing",
        apiBaseUrl: credential.gatewayBaseUrl,
        customEndpointModelFilter: "non-claude",
        relayProvider: "gettoken",
      },
      environment: [
        {
          name: "OPENAI_API_KEY",
          value: credential.apiKey,
          sensitive: true,
        },
      ],
    };
    yield* deps.serverSettings.updateProviderInstance({
      operation: existingInstanceId ? "upsert" : "create",
      instanceId,
      instance,
    });
    codexInstanceId = instanceId;
  }

  if (input.importClaude) {
    const displayName = input.claudeDisplayName?.trim() || "GetToken";
    const existingInstanceId = findExistingGetTokenInstanceWithApiKey(
      CLAUDE_DRIVER,
      credential.apiKey,
    );
    const instanceId =
      existingInstanceId ??
      allocateRelayInstanceId(CLAUDE_DRIVER, "gettoken", usedIds, yield* random.uuidV4());
    const instance: ProviderInstanceConfig = {
      driver: CLAUDE_DRIVER,
      enabled: true,
      displayName,
      config: {
        ...preservedHomeConfig(existingInstanceId),
        apiBaseUrl: credential.gatewayBaseUrl,
        customEndpointModelFilter: "claude-only",
        relayProvider: "gettoken",
      },
      environment: [
        {
          name: "ANTHROPIC_AUTH_TOKEN",
          value: credential.apiKey,
          sensitive: true,
        },
      ],
    };
    yield* deps.serverSettings.updateProviderInstance({
      operation: existingInstanceId ? "upsert" : "create",
      instanceId,
      instance,
    });
    claudeInstanceId = instanceId;
  }

  // Drop tokens from memory immediately after importing.
  store.flows.delete(flow.flowId);

  return {
    ...(codexInstanceId ? { codexInstanceId } : {}),
    ...(claudeInstanceId ? { claudeInstanceId } : {}),
    codexModelCount: NonNegativeInt.make(input.importCodex ? models.codexModels.length : 0),
    claudeModelCount: NonNegativeInt.make(input.importClaude ? models.claudeModels.length : 0),
  };
});

export function cancelGetTokenConnect(
  input: GetTokenConnectCancelInput,
  options?: { readonly store?: GetTokenConnectFlowStore },
): Effect.Effect<GetTokenConnectCancelResult> {
  return Effect.sync(() => {
    const store = options?.store ?? defaultFlowStore;
    const cancelled = store.flows.delete(input.flowId);
    return { cancelled };
  });
}
