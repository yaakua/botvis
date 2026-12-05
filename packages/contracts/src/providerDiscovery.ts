import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "./providerInstance.ts";

export const DiscoveredLocalProviderAccount = Schema.Struct({
  driver: ProviderDriverKind,
  source: Schema.optionalKey(TrimmedNonEmptyString),
  homePath: TrimmedNonEmptyString,
  displayPath: TrimmedNonEmptyString,
  suggestedLabel: TrimmedNonEmptyString,
  suggestedInstanceId: ProviderInstanceId,
  accountEmail: Schema.optionalKey(TrimmedNonEmptyString),
  apiBaseUrl: Schema.optionalKey(TrimmedNonEmptyString),
  maskedCredential: Schema.optionalKey(TrimmedNonEmptyString),
  authKind: Schema.optionalKey(TrimmedNonEmptyString),
  plan: Schema.optionalKey(TrimmedNonEmptyString),
  isDefaultHome: Schema.Boolean,
  alreadyConfigured: Schema.Boolean,
  existingInstanceId: Schema.optionalKey(ProviderInstanceId),
  instanceConfig: ProviderInstanceConfig,
});
export type DiscoveredLocalProviderAccount = typeof DiscoveredLocalProviderAccount.Type;

export const ProviderDiscoverLocalAccountsInput = Schema.Struct({
  driver: Schema.optionalKey(ProviderDriverKind),
});
export type ProviderDiscoverLocalAccountsInput = typeof ProviderDiscoverLocalAccountsInput.Type;

export const ProviderDiscoverLocalAccountsResult = Schema.Struct({
  accounts: Schema.Array(DiscoveredLocalProviderAccount),
});
export type ProviderDiscoverLocalAccountsResult = typeof ProviderDiscoverLocalAccountsResult.Type;
