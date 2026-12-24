import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { SecretReference } from "./secretReference.ts";

const PROVIDER_SLUG_MAX_CHARS = 64;
const PROVIDER_SLUG_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
const ENVIRONMENT_VARIABLE_NAME_MAX_CHARS = 128;
const ENVIRONMENT_VARIABLE_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const PROVIDER_SUBSCRIPTION_EXPIRES_AT_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const slugSchema = TrimmedNonEmptyString.check(
  Schema.isMaxLength(PROVIDER_SLUG_MAX_CHARS),
  Schema.isPattern(PROVIDER_SLUG_PATTERN),
);

export const ProviderSubscriptionExpiresAt = TrimmedNonEmptyString.check(
  Schema.isPattern(PROVIDER_SUBSCRIPTION_EXPIRES_AT_PATTERN),
);
export type ProviderSubscriptionExpiresAt = typeof ProviderSubscriptionExpiresAt.Type;

export const ProviderDriverKind = slugSchema.pipe(Schema.brand("ProviderDriverKind"));
export type ProviderDriverKind = typeof ProviderDriverKind.Type;

export const isProviderDriverKind = Schema.is(ProviderDriverKind);

export const ProviderInstanceId = slugSchema.pipe(Schema.brand("ProviderInstanceId"));
export type ProviderInstanceId = typeof ProviderInstanceId.Type;

export const ProviderInstanceEnvironmentVariableName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(ENVIRONMENT_VARIABLE_NAME_MAX_CHARS),
  Schema.isPattern(ENVIRONMENT_VARIABLE_NAME_PATTERN),
);
export type ProviderInstanceEnvironmentVariableName =
  typeof ProviderInstanceEnvironmentVariableName.Type;

const ProviderInstanceEnvironmentVariableValue = Schema.Struct({
  name: ProviderInstanceEnvironmentVariableName,
  value: Schema.Union([Schema.String, SecretReference]),
  sensitive: Schema.Boolean,
  valueRedacted: Schema.optionalKey(Schema.Boolean),
});

// A reference is encoded beside an empty value so older servers and clients still decode it.
const StoredProviderInstanceEnvironmentVariable = Schema.Struct({
  name: ProviderInstanceEnvironmentVariableName,
  value: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  sensitive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  valueRedacted: Schema.optionalKey(Schema.Boolean),
  secret: Schema.optionalKey(SecretReference),
});

export const ProviderInstanceEnvironmentVariable = StoredProviderInstanceEnvironmentVariable.pipe(
  Schema.decodeTo(
    Schema.toType(ProviderInstanceEnvironmentVariableValue),
    SchemaTransformation.transform<
      typeof ProviderInstanceEnvironmentVariableValue.Type,
      typeof StoredProviderInstanceEnvironmentVariable.Type
    >({
      decode: ({ secret, ...variable }) =>
        secret === undefined ? variable : { ...variable, value: secret, sensitive: true },
      encode: ({ value, ...variable }) =>
        typeof value === "string"
          ? { ...variable, value }
          : { ...variable, value: "", secret: value },
    }),
  ),
);
export type ProviderInstanceEnvironmentVariable = typeof ProviderInstanceEnvironmentVariable.Type;

export const ProviderInstanceEnvironment = Schema.Array(ProviderInstanceEnvironmentVariable);
export type ProviderInstanceEnvironment = typeof ProviderInstanceEnvironment.Type;

/** What drivers receive: every secret reference has been read into a plain value. */
export type ResolvedProviderInstanceEnvironment = ReadonlyArray<
  Omit<ProviderInstanceEnvironmentVariable, "value"> & { readonly value: string }
>;

/** Drivers decode their own config; unknown-driver envelopes round-trip verbatim across versions. */
export const ProviderInstanceConfig = Schema.Struct({
  driver: ProviderDriverKind,
  displayName: Schema.optional(TrimmedNonEmptyString),
  accentColor: Schema.optional(TrimmedNonEmptyString),
  subscriptionPlan: Schema.optional(TrimmedNonEmptyString),
  subscriptionExpiresAt: Schema.optional(ProviderSubscriptionExpiresAt),
  environment: Schema.optionalKey(ProviderInstanceEnvironment),
  enabled: Schema.optionalKey(Schema.Boolean),
  removed: Schema.optionalKey(Schema.Boolean),
  config: Schema.optionalKey(Schema.Unknown),
});
export type ProviderInstanceConfig = typeof ProviderInstanceConfig.Type;

export const ProviderInstanceMutation = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("setGetTokenGateway"),
    gateway: Schema.Literals(["cn", "backup", "global"]),
  }),
  Schema.Struct({
    operation: Schema.Literal("create"),
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  }),
  Schema.Struct({
    operation: Schema.Literal("upsert"),
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  }),
  Schema.Struct({
    operation: Schema.Literal("remove"),
    instanceId: ProviderInstanceId,
    deleteLocalConfigDir: Schema.optionalKey(Schema.Boolean),
  }),
]);
export type ProviderInstanceMutation = typeof ProviderInstanceMutation.Type;

export const ProviderInstanceConfigMap = Schema.Record(ProviderInstanceId, ProviderInstanceConfig);
export type ProviderInstanceConfigMap = typeof ProviderInstanceConfigMap.Type;

/** Driver-kind ids keep stored selections routable without migration. */
export const defaultInstanceIdForDriver = (driver: ProviderDriverKind): ProviderInstanceId =>
  ProviderInstanceId.make(driver);

const ISOLATED_PROVIDER_LOCAL_CONFIG_DIR_PATTERNS: Readonly<Record<string, RegExp>> = {
  codex: /^\.codex[-_.a-z0-9]+$/i,
  claudeAgent: /^\.claude[-_.a-z0-9]+$/i,
  antigravity: /^\.gemini[-_.a-z0-9]+$/i,
  grok: /^\.grok[-_.a-z0-9]+$/i,
  cursor: /^\.cursor[-_.a-z0-9]+$/i,
  kiro: /^\.kiro[-_.a-z0-9]+$/i,
  pi: /^\.pi[-_.a-z0-9]+$/i,
};

function readNonEmptyConfigString(config: unknown, key: string): string | null {
  if (config === null || typeof config !== "object" || !(key in config)) return null;
  const value = (config as Record<string, unknown>)[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeConfiguredLocalPath(rawPath: string): string {
  return rawPath.trim().replaceAll("\\", "/").replace(/\/+$/, "");
}

function extractIsolatedLocalConfigDirName(
  driver: ProviderDriverKind,
  rawPath: string,
): string | null {
  const normalized = normalizeConfiguredLocalPath(rawPath);
  if (normalized.length === 0 || normalized.includes("..")) return null;

  let dirName: string | null = null;
  if (normalized.startsWith("~/")) {
    const rest = normalized.slice(2);
    if (rest.length > 0 && !rest.includes("/")) {
      dirName = rest;
    }
  } else if (normalized.startsWith("/") || /^[a-zA-Z]:\//.test(normalized)) {
    const segments = normalized.split("/").filter(Boolean);
    if (segments.length >= 2) {
      dirName = segments[segments.length - 1] ?? null;
    }
  }

  if (dirName === null) return null;
  return isIsolatedProviderLocalConfigDirName(driver, dirName) ? dirName : null;
}

/**
 * Whether `dirName` is an isolated non-default profile directory name directly under `$HOME`
 * for `driver` (for example `.codex-work`, `.codex2`, or `.gemini-work`, never `.codex` or `.gemini`).
 */
export function isIsolatedProviderLocalConfigDirName(
  driver: ProviderDriverKind,
  dirName: string,
): boolean {
  const pattern = ISOLATED_PROVIDER_LOCAL_CONFIG_DIR_PATTERNS[driver];
  return pattern !== undefined && pattern.test(dirName);
}

/**
 * Returns the configured isolated local config directory path for a removable non-default provider
 * instance when no other configured instance references the same directory; otherwise `null`.
 */
export function resolveRemovableProviderLocalConfigPath(
  instanceId: ProviderInstanceId,
  instance: ProviderInstanceConfig,
  allInstances: Readonly<Record<string, ProviderInstanceConfig>>,
): string | null {
  if (instanceId === defaultInstanceIdForDriver(instance.driver)) return null;

  const rawPath =
    readNonEmptyConfigString(instance.config, "shadowHomePath") ??
    readNonEmptyConfigString(instance.config, "homePath");
  if (rawPath === null) return null;

  const dirName = extractIsolatedLocalConfigDirName(instance.driver, rawPath);
  if (dirName === null) return null;

  const normalizedTarget = normalizeConfiguredLocalPath(rawPath);
  for (const [otherId, otherInstance] of Object.entries(allInstances)) {
    if (otherId === instanceId) continue;
    const otherRawPath =
      readNonEmptyConfigString(otherInstance.config, "shadowHomePath") ??
      readNonEmptyConfigString(otherInstance.config, "homePath");
    if (otherRawPath === null) continue;
    const otherNormalized = normalizeConfiguredLocalPath(otherRawPath);
    if (
      otherNormalized === normalizedTarget ||
      (otherInstance.driver === instance.driver &&
        extractIsolatedLocalConfigDirName(otherInstance.driver, otherRawPath) === dirName)
    ) {
      return null;
    }
  }

  return normalizedTarget;
}
