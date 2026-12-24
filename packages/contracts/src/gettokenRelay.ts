import * as Schema from "effect/Schema";
import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const GETTOKEN_GATEWAYS = {
  cn: "https://api.clawto.link",
  backup: "https://api2.clawto.link",
  global: "https://api.gettoken.dev",
} as const;
export type GetTokenGateway = keyof typeof GETTOKEN_GATEWAYS;

export function getTokenGateway(baseUrl: unknown): GetTokenGateway | undefined {
  if (typeof baseUrl !== "string") return undefined;
  const origin = baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/i, "").toLowerCase();
  return (Object.keys(GETTOKEN_GATEWAYS) as GetTokenGateway[]).find(
    (gateway) => GETTOKEN_GATEWAYS[gateway] === origin,
  );
}

export const GetTokenBalanceInput = Schema.Struct({
  instanceId: ProviderInstanceId,
});
export type GetTokenBalanceInput = typeof GetTokenBalanceInput.Type;

export const GetTokenBalance = Schema.Struct({
  kind: Schema.Literals(["wallet", "subscription", "key", "remaining"]),
  remaining: Schema.Number.check(Schema.isFinite()),
});
export type GetTokenBalance = typeof GetTokenBalance.Type;

export const GetTokenChannelStatsInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  forceRefresh: Schema.optionalKey(Schema.Boolean),
});
export type GetTokenChannelStatsInput = typeof GetTokenChannelStatsInput.Type;

export const GetTokenChannelStatsBin = Schema.Struct({
  success: NonNegativeInt,
  failure: NonNegativeInt,
  ttftMsSum: Schema.optionalKey(Schema.Number.check(Schema.isFinite())),
  ttftSamples: Schema.optionalKey(NonNegativeInt),
});
export type GetTokenChannelStatsBin = typeof GetTokenChannelStatsBin.Type;

export const GetTokenChannelStatsItem = Schema.Struct({
  model: TrimmedNonEmptyString,
  routeKey: TrimmedNonEmptyString,
  routedModel: TrimmedNonEmptyString,
  attribution: Schema.String,
  bins: Schema.Array(GetTokenChannelStatsBin),
  success: NonNegativeInt,
  failure: NonNegativeInt,
  successRate: Schema.NullOr(Schema.Number.check(Schema.isFinite())),
  avgTtftMs: Schema.optionalKey(Schema.NullOr(Schema.Number.check(Schema.isFinite()))),
  ttftSamples: Schema.optionalKey(NonNegativeInt),
  avgDurationMs: Schema.optionalKey(Schema.NullOr(Schema.Number.check(Schema.isFinite()))),
  durationSamples: Schema.optionalKey(NonNegativeInt),
});
export type GetTokenChannelStatsItem = typeof GetTokenChannelStatsItem.Type;

export const GetTokenChannelStats = Schema.Struct({
  generatedAt: TrimmedNonEmptyString,
  windowStart: TrimmedNonEmptyString,
  windowEnd: TrimmedNonEmptyString,
  windowSeconds: NonNegativeInt,
  bucketSeconds: NonNegativeInt,
  maxAgeSeconds: Schema.optionalKey(NonNegativeInt),
  refreshIntervalSeconds: Schema.optionalKey(NonNegativeInt),
  source: Schema.String,
  cacheRefreshed: Schema.optionalKey(Schema.Boolean),
  items: Schema.Array(GetTokenChannelStatsItem),
});
export type GetTokenChannelStats = typeof GetTokenChannelStats.Type;

export class GetTokenConnectError extends Schema.TaggedError<GetTokenConnectError>()(
  "GetTokenConnectError",
  {
    code: Schema.Literals([
      "INVALID_BASE_URL",
      "UPSTREAM_UNAVAILABLE",
      "FLOW_NOT_FOUND",
      "FLOW_EXPIRED",
      "FLOW_NOT_APPROVED",
      "NO_API_KEY",
      "NOTHING_SELECTED",
    ]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export const GetTokenApiKeyOption = Schema.Struct({
  id: NonNegativeInt,
  name: TrimmedNonEmptyString,
  masked: TrimmedNonEmptyString,
  isDefault: Schema.Boolean,
});
export type GetTokenApiKeyOption = typeof GetTokenApiKeyOption.Type;

export const GetTokenModelPreviewItem = Schema.Struct({
  slug: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  channel: Schema.optionalKey(TrimmedNonEmptyString),
  isDefaultChannel: Schema.Boolean,
  platform: Schema.String,
});
export type GetTokenModelPreviewItem = typeof GetTokenModelPreviewItem.Type;

export const GetTokenConnectAccountSummary = Schema.Struct({
  userName: Schema.optionalKey(TrimmedNonEmptyString),
  userEmail: Schema.optionalKey(TrimmedNonEmptyString),
  gatewayBaseUrl: TrimmedNonEmptyString,
  apiKeys: Schema.Array(GetTokenApiKeyOption),
  selectedApiKeyId: NonNegativeInt,
  codexModels: Schema.Array(GetTokenModelPreviewItem),
  claudeModels: Schema.Array(GetTokenModelPreviewItem),
});
export type GetTokenConnectAccountSummary = typeof GetTokenConnectAccountSummary.Type;

export const GetTokenConnectStartInput = Schema.Struct({
  baseUrl: Schema.optionalKey(TrimmedNonEmptyString),
  deviceName: Schema.optionalKey(TrimmedNonEmptyString),
});
export type GetTokenConnectStartInput = typeof GetTokenConnectStartInput.Type;

export const GetTokenConnectStartResult = Schema.Struct({
  flowId: TrimmedNonEmptyString,
  authorizeUrl: TrimmedNonEmptyString,
  expiresAt: TrimmedNonEmptyString,
  pollIntervalMs: NonNegativeInt,
});
export type GetTokenConnectStartResult = typeof GetTokenConnectStartResult.Type;

export const GetTokenConnectPollInput = Schema.Struct({
  flowId: TrimmedNonEmptyString,
  apiKeyId: Schema.optionalKey(NonNegativeInt),
});
export type GetTokenConnectPollInput = typeof GetTokenConnectPollInput.Type;

export const GetTokenConnectPollResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("pending"),
    expiresAt: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    status: Schema.Literal("approved"),
    account: GetTokenConnectAccountSummary,
  }),
  Schema.Struct({
    status: Schema.Literal("denied"),
  }),
  Schema.Struct({
    status: Schema.Literal("expired"),
  }),
]);
export type GetTokenConnectPollResult = typeof GetTokenConnectPollResult.Type;

export const GetTokenConnectImportInput = Schema.Struct({
  flowId: TrimmedNonEmptyString,
  apiKeyId: Schema.optionalKey(NonNegativeInt),
  importCodex: Schema.Boolean,
  importClaude: Schema.Boolean,
  codexDisplayName: Schema.optionalKey(TrimmedNonEmptyString),
  claudeDisplayName: Schema.optionalKey(TrimmedNonEmptyString),
});
export type GetTokenConnectImportInput = typeof GetTokenConnectImportInput.Type;

export const GetTokenConnectImportResult = Schema.Struct({
  codexInstanceId: Schema.optionalKey(ProviderInstanceId),
  claudeInstanceId: Schema.optionalKey(ProviderInstanceId),
  codexModelCount: NonNegativeInt,
  claudeModelCount: NonNegativeInt,
});
export type GetTokenConnectImportResult = typeof GetTokenConnectImportResult.Type;

export const GetTokenConnectCancelInput = Schema.Struct({
  flowId: TrimmedNonEmptyString,
});
export type GetTokenConnectCancelInput = typeof GetTokenConnectCancelInput.Type;

export const GetTokenConnectCancelResult = Schema.Struct({
  cancelled: Schema.Boolean,
});
export type GetTokenConnectCancelResult = typeof GetTokenConnectCancelResult.Type;
