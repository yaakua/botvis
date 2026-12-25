// @effect-diagnostics-next-line nodeBuiltinImport:off -- sha256 only hashes sibling instance IDs to match hashed Antigravity profile folder names.
import * as NodeCrypto from "node:crypto";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type DiscoveredLocalProviderAccount,
  type ProviderDiscoverLocalAccountsInput,
  type ProviderDiscoverLocalAccountsResult,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import {
  extractAntigravityCliTokenEmail,
  readAntigravityLogEmail,
} from "./antigravityAuthSupport.ts";
import { AntigravityCliKeyring } from "./antigravityUsageLimits.ts";
import { antigravityAuthDirectory } from "./acp/AntigravityProfilePaths.ts";
import {
  getActiveGetTokenPlatformDrivers,
  isGetTokenCodexModelProvider,
  matchesGetTokenOrSwitchEndpoint,
  normalizeEndpointKey,
  parseCodexTomlRouting,
  readLocalGetTokenSwitchEndpoints,
} from "./GetTokenDeduplication.ts";

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");
const GROK_DRIVER = ProviderDriverKind.make("grok");

const CODEX_DIR_PATTERN = /^\.codex(?:$|[-_0-9.].*)/i;
const CLAUDE_DIR_PATTERN = /^\.claude(?:$|[-_0-9.].*)/i;
const ANTIGRAVITY_DIR_PATTERN = /^\.(?:gemini|antigravity)(?:$|[-_0-9.].*)/i;
const GROK_DIR_PATTERN = /^\.grok(?:$|[-_0-9.].*)/i;

const INSTANCE_ID_MAX_CHARS = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function maskSecret(raw: string | undefined): string | undefined {
  const value = nonEmptyString(raw);
  if (!value) return undefined;
  if (value.length <= 4) return "••••";
  if (value.length <= 8) return `${value.slice(0, 2)}••••`;
  if (value.length <= 14) return `${value.slice(0, 3)}••••${value.slice(-3)}`;
  return `${value.slice(0, 6)}••••${value.slice(-4)}`;
}

function unquoteTomlString(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return nonEmptyString(trimmed.slice(1, -1));
  }
  return nonEmptyString(trimmed);
}

function parseCodexConfigBaseUrl(tomlText: string): string | undefined {
  return parseCodexTomlRouting(tomlText).baseUrl;
}

function parseCodexCredentialsStore(tomlText: string): string | undefined {
  let currentSection = "";
  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;

    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch) {
      currentSection = sectionMatch[1]!.trim();
      continue;
    }

    if (currentSection !== "") continue;
    const kvMatch = /^cli_auth_credentials_store\s*=\s*(.+)$/.exec(line);
    if (!kvMatch) continue;
    const value = unquoteTomlString(kvMatch[1]!);
    if (value) return value.toLowerCase();
  }
  return undefined;
}

function parseSimpleTomlBaseUrl(tomlText: string): string | undefined {
  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "").trim();
    const kvMatch = /^base_url\s*=\s*(.+)$/.exec(line);
    if (kvMatch) {
      const value = unquoteTomlString(kvMatch[1]!);
      if (value) return value;
    }
  }
  return undefined;
}

function toDisplayPath(path: Path.Path, homeDirectory: string, fullPath: string): string {
  const relative = path.relative(homeDirectory, fullPath);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    return fullPath;
  }
  return `~/${relative.replaceAll("\\", "/")}`;
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .replace(/^\.+/, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "account";
}

function allocateInstanceId(
  driver: ProviderDriverKind,
  rawSeed: string,
  usedIds: Set<string>,
): ProviderInstanceId {
  const seedSlug = sanitizeSlug(rawSeed);
  const driverPrefix = `${driver}_`;
  const normalizedSlug = seedSlug.toLowerCase().startsWith(driver.toLowerCase())
    ? sanitizeSlug(seedSlug.slice(driver.length)) || seedSlug
    : seedSlug;
  const base = `${driverPrefix}${normalizedSlug}`.slice(0, INSTANCE_ID_MAX_CHARS);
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
  const fallback = `${driverPrefix}local`.slice(0, INSTANCE_ID_MAX_CHARS);
  usedIds.add(fallback);
  return ProviderInstanceId.make(fallback);
}

function decodeJwtPayload(token: string): Record<string, unknown> | undefined {
  const parts = token.split(".");
  if (parts.length < 2) return undefined;
  try {
    const json = Buffer.from(parts[1]!, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(json);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const readFileMtimeMs = Effect.fn("LocalProviderAccountDiscovery.readFileMtimeMs")(function* (
  filePath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const stat = yield* fileSystem.stat(filePath).pipe(Effect.orElseSucceed(() => undefined));
  if (!stat || stat.mtime._tag !== "Some") return 0;
  return stat.mtime.value.getTime();
});

function parseIsoMs(value: unknown): number {
  const text = nonEmptyString(value);
  if (!text) return 0;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

const readTextFile = Effect.fn("LocalProviderAccountDiscovery.readTextFile")(function* (
  filePath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.readFileString(filePath).pipe(Effect.orElseSucceed(() => undefined));
});

const readJsonRecord = Effect.fn("LocalProviderAccountDiscovery.readJsonRecord")(function* (
  filePath: string,
) {
  const content = yield* readTextFile(filePath);
  if (content === undefined) return undefined;
  const parsed = Option.getOrUndefined(decodeUnknownJson(content));
  return isRecord(parsed) ? parsed : undefined;
});

function collectConfiguredEndpoints(
  existingInstances: ProviderInstanceConfigMap | undefined,
): ReadonlyMap<string, ProviderInstanceId> {
  const configured = new Map<string, ProviderInstanceId>();
  const register = (
    driver: ProviderDriverKind,
    rawUrl: string | undefined,
    instanceId: ProviderInstanceId,
  ) => {
    const normalized = normalizeEndpointKey(rawUrl);
    if (!normalized) return;
    const key = `${driver}\0${normalized}`;
    if (!configured.has(key)) {
      configured.set(key, instanceId);
    }
  };

  for (const [rawId, entry] of Object.entries(existingInstances ?? {})) {
    if (entry.removed) continue;
    const instanceId = ProviderInstanceId.make(rawId);
    const config = isRecord(entry.config) ? entry.config : undefined;
    if (entry.driver === CODEX_DRIVER) {
      register(CODEX_DRIVER, nonEmptyString(config?.apiBaseUrl), instanceId);
      const envUrl = entry.environment?.find(
        (variable) => variable.name === "OPENAI_BASE_URL" && typeof variable.value === "string",
      );
      if (envUrl && typeof envUrl.value === "string") {
        register(CODEX_DRIVER, envUrl.value, instanceId);
      }
    } else if (entry.driver === CLAUDE_DRIVER) {
      register(CLAUDE_DRIVER, nonEmptyString(config?.apiBaseUrl), instanceId);
      const envUrl = entry.environment?.find(
        (variable) => variable.name === "ANTHROPIC_BASE_URL" && typeof variable.value === "string",
      );
      if (envUrl && typeof envUrl.value === "string") {
        register(CLAUDE_DRIVER, envUrl.value, instanceId);
      }
    }
  }

  return configured;
}

function collectConfiguredHomes(
  path: Path.Path,
  homeDirectory: string,
  existingInstances: ProviderInstanceConfigMap | undefined,
): ReadonlyMap<string, ProviderInstanceId> {
  const configured = new Map<string, ProviderInstanceId>();
  const register = (
    driver: ProviderDriverKind,
    rawPath: string,
    instanceId: ProviderInstanceId,
  ) => {
    const resolved = path.resolve(expandHomePath(rawPath, homeDirectory));
    const key = `${driver}\0${resolved}`;
    if (!configured.has(key)) {
      configured.set(key, instanceId);
    }
  };

  const entries = Object.entries(existingInstances ?? {});
  const hasExplicitCodex = Object.hasOwn(existingInstances ?? {}, "codex");
  const hasExplicitClaude = Object.hasOwn(existingInstances ?? {}, "claudeAgent");

  if (!hasExplicitCodex) {
    register(CODEX_DRIVER, path.join(homeDirectory, ".codex"), ProviderInstanceId.make("codex"));
  }
  if (!hasExplicitClaude) {
    register(
      CLAUDE_DRIVER,
      path.join(homeDirectory, ".claude"),
      ProviderInstanceId.make("claudeAgent"),
    );
  }

  for (const [rawId, entry] of entries) {
    if (entry.removed) continue;
    const instanceId = ProviderInstanceId.make(rawId);
    const config = isRecord(entry.config) ? entry.config : undefined;

    if (entry.driver === CODEX_DRIVER) {
      const homePath = nonEmptyString(config?.homePath);
      const shadowHomePath = nonEmptyString(config?.shadowHomePath);
      const envHome = entry.environment?.find(
        (variable) => variable.name === "CODEX_HOME" && typeof variable.value === "string",
      );
      const explicitEnvHome =
        envHome && typeof envHome.value === "string" ? nonEmptyString(envHome.value) : undefined;
      if (shadowHomePath) {
        register(CODEX_DRIVER, shadowHomePath, instanceId);
      } else if (homePath) {
        register(CODEX_DRIVER, homePath, instanceId);
      } else if (explicitEnvHome) {
        register(CODEX_DRIVER, explicitEnvHome, instanceId);
      } else if (rawId === "codex" || !nonEmptyString(config?.apiBaseUrl)) {
        register(CODEX_DRIVER, path.join(homeDirectory, ".codex"), instanceId);
      }
    } else if (entry.driver === CLAUDE_DRIVER) {
      const homePath = nonEmptyString(config?.homePath);
      const envHome = entry.environment?.find(
        (variable) => variable.name === "CLAUDE_CONFIG_DIR" && typeof variable.value === "string",
      );
      const explicitEnvHome =
        envHome && typeof envHome.value === "string" ? nonEmptyString(envHome.value) : undefined;
      if (homePath) {
        register(CLAUDE_DRIVER, homePath, instanceId);
      } else if (explicitEnvHome) {
        register(CLAUDE_DRIVER, explicitEnvHome, instanceId);
      } else if (rawId === "claudeAgent" || !nonEmptyString(config?.apiBaseUrl)) {
        register(CLAUDE_DRIVER, path.join(homeDirectory, ".claude"), instanceId);
      }
    } else if (entry.driver === ANTIGRAVITY_DRIVER) {
      const homePath = nonEmptyString(config?.homePath);
      if (homePath) {
        register(ANTIGRAVITY_DRIVER, homePath, instanceId);
      }
    } else if (entry.driver === GROK_DRIVER) {
      const envHome = entry.environment?.find(
        (variable) => variable.name === "GROK_HOME" && typeof variable.value === "string",
      );
      const grokHome =
        envHome && typeof envHome.value === "string" ? nonEmptyString(envHome.value) : undefined;
      register(GROK_DRIVER, grokHome ?? path.join(homeDirectory, ".grok"), instanceId);
    }
  }

  return configured;
}

const inspectCodexDirectory = Effect.fn("LocalProviderAccountDiscovery.inspectCodexDirectory")(
  function* (dirName: string, fullPath: string) {
    const path = yield* Path.Path;
    const authPath = path.join(fullPath, "auth.json");
    const configTomlPath = path.join(fullPath, "config.toml");
    const auth = yield* readJsonRecord(authPath);
    const configToml = yield* readTextFile(configTomlPath);
    const codexRouting = configToml ? parseCodexTomlRouting(configToml) : undefined;
    const apiBaseUrl = codexRouting?.baseUrl;
    const isGetTokenProvider =
      isGetTokenCodexModelProvider(codexRouting?.modelProvider) && apiBaseUrl !== undefined;

    const tokens = auth && isRecord(auth.tokens) ? auth.tokens : undefined;
    const idToken = nonEmptyString(tokens?.id_token);
    const accessToken = nonEmptyString(tokens?.access_token);
    const refreshToken = nonEmptyString(tokens?.refresh_token);
    const accountId = nonEmptyString(tokens?.account_id);
    const apiKey = auth ? nonEmptyString(auth.OPENAI_API_KEY) : undefined;

    if (!idToken && !accessToken && !refreshToken && !apiKey) {
      const credentialsStore = configToml ? parseCodexCredentialsStore(configToml) : undefined;
      if (credentialsStore !== "keyring" && credentialsStore !== "auto") {
        return undefined;
      }

      const suggestedLabel = dirName === ".codex" ? "Codex (Keychain)" : `Codex (${dirName})`;
      const freshnessMs = yield* readFileMtimeMs(configTomlPath);
      return {
        driver: CODEX_DRIVER,
        suggestedLabel,
        ...(apiBaseUrl ? { apiBaseUrl } : {}),
        ...(isGetTokenProvider ? { isGetTokenProvider: true } : {}),
        authKind: "keyring",
        isDefaultHome: dirName === ".codex",
        freshnessMs,
        buildConfig: (displayPath: string): ProviderInstanceConfig => ({
          driver: CODEX_DRIVER,
          displayName: suggestedLabel,
          enabled: true,
          config: {
            enabled: true,
            setupMode: "existing",
            homePath: displayPath,
          },
        }),
      };
    }

    let accountEmail: string | undefined;
    let plan: string | undefined;
    if (idToken) {
      const payload = decodeJwtPayload(idToken);
      accountEmail = nonEmptyString(payload?.email);
      const authClaims = isRecord(payload?.["https://api.openai.com/auth"])
        ? payload["https://api.openai.com/auth"]
        : undefined;
      plan = nonEmptyString(authClaims?.chatgpt_plan_type);
    }

    const authKind = idToken || accessToken || refreshToken ? "chatgpt" : "apiKey";
    const maskedCredential = maskSecret(apiKey ?? accountId ?? refreshToken ?? accessToken);
    const suggestedLabel = accountEmail
      ? `Codex - ${accountEmail}`
      : authKind === "apiKey"
        ? `Codex API (${dirName})`
        : `Codex (${dirName})`;

    const authMtimeMs = yield* readFileMtimeMs(authPath);
    const freshnessMs = Math.max(authMtimeMs, parseIsoMs(auth?.last_refresh));

    return {
      driver: CODEX_DRIVER,
      suggestedLabel,
      ...(accountEmail ? { accountEmail } : {}),
      ...(apiBaseUrl ? { apiBaseUrl } : {}),
      ...(isGetTokenProvider ? { isGetTokenProvider: true } : {}),
      ...(maskedCredential ? { maskedCredential } : {}),
      authKind,
      ...(plan ? { plan } : {}),
      isDefaultHome: dirName === ".codex",
      freshnessMs,
      buildConfig: (displayPath: string): ProviderInstanceConfig => ({
        driver: CODEX_DRIVER,
        displayName: suggestedLabel,
        enabled: true,
        config: {
          enabled: true,
          setupMode: "existing",
          homePath: displayPath,
        },
      }),
    };
  },
);

const inspectAntigravityDirectory = Effect.fn(
  "LocalProviderAccountDiscovery.inspectAntigravityDirectory",
)(function* (
  dirName: string,
  fullPath: string,
  hints?: {
    readonly email?: string;
    readonly label?: string;
    readonly source?: string;
  },
) {
  const path = yield* Path.Path;
  const authDir = yield* Effect.promise(() => antigravityAuthDirectory(fullPath));
  const accountDir = path.join(fullPath, authDir);
  const cliDir = path.join(fullPath, "antigravity-cli");
  const acpTokenPath = path.join(accountDir, "acp_token.json");
  const acpToken = authDir === "antigravity-acp" ? yield* readJsonRecord(acpTokenPath) : undefined;
  const acpRefreshToken = nonEmptyString(acpToken?.refresh_token);
  const hasAcpToken = acpRefreshToken !== undefined;
  const cliTokenPath = path.join(accountDir, "antigravity-oauth-token");
  const cliToken = yield* readJsonRecord(cliTokenPath);
  const cliTokenInner = isRecord(cliToken?.token) ? cliToken.token : undefined;
  const cliAccessToken = nonEmptyString(cliTokenInner?.access_token);
  const cliRefreshToken = nonEmptyString(cliTokenInner?.refresh_token);
  const cliIdToken = nonEmptyString(cliTokenInner?.id_token);
  const hasCliToken = cliAccessToken !== undefined || cliRefreshToken !== undefined;

  const authStatePath = path.join(cliDir, "cache", "acp-auth-state.json");
  const authState = yield* readJsonRecord(authStatePath);
  const authStateMethod = nonEmptyString(authState?.methodId);

  const googleAccountsPath = path.join(fullPath, "google_accounts.json");
  const googleAccounts = yield* readJsonRecord(googleAccountsPath);
  const activeGoogleEmail = nonEmptyString(googleAccounts?.active);
  const hasDefaultKeyringAccount =
    !hints?.source && dirName === ".gemini" && activeGoogleEmail !== undefined;

  if (!hasAcpToken && !hasCliToken && !authStateMethod && !hasDefaultKeyringAccount) {
    return undefined;
  }

  const mtimes = yield* Effect.all([
    hasAcpToken ? readFileMtimeMs(acpTokenPath) : Effect.succeed(0),
    cliToken ? readFileMtimeMs(cliTokenPath) : Effect.succeed(0),
    authStateMethod ? readFileMtimeMs(authStatePath) : Effect.succeed(0),
    hasDefaultKeyringAccount ? readFileMtimeMs(googleAccountsPath) : Effect.succeed(0),
  ]);
  const freshnessMs = Math.max(...mtimes);

  const profileSettings = yield* readJsonRecord(path.join(accountDir, "settings.json"));
  const settingsAuth = isRecord(profileSettings?.auth) ? profileSettings.auth : undefined;
  const settingsGcp = isRecord(profileSettings?.gcp) ? profileSettings.gcp : undefined;

  const rawMethod =
    nonEmptyString(settingsAuth?.type) ?? nonEmptyString(cliToken?.auth_method) ?? authStateMethod;
  const authMethod = rawMethod === "oauth-business" ? "oauth-business" : "oauth-personal";
  const gcpProject = nonEmptyString(settingsGcp?.project) ?? nonEmptyString(acpToken?.project_id);
  const gcpLocation = nonEmptyString(settingsGcp?.location);

  let accountEmail =
    nonEmptyString(cliToken?.id_token_email) ??
    nonEmptyString(acpToken?.email) ??
    nonEmptyString(cliToken?.email) ??
    (cliIdToken ? nonEmptyString(decodeJwtPayload(cliIdToken)?.email) : undefined) ??
    activeGoogleEmail ??
    nonEmptyString(hints?.email);
  if (!accountEmail && !hints?.source && dirName === ".gemini" && authStateMethod) {
    const platform = yield* HostProcess.Platform;
    const architecture = yield* HostProcess.Architecture;
    const keyringRaw = yield* (yield* AntigravityCliKeyring)(platform, architecture).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    accountEmail = extractAntigravityCliTokenEmail(keyringRaw);
  }
  if (!accountEmail) {
    accountEmail = yield* readAntigravityLogEmail(fullPath);
  }
  const maskedCredential = maskSecret(acpRefreshToken ?? cliRefreshToken ?? cliAccessToken);

  const baseLabel = nonEmptyString(hints?.label);
  const suggestedLabel = baseLabel
    ? baseLabel
    : accountEmail
      ? `Antigravity - ${accountEmail}`
      : `Antigravity (${dirName})`;

  return {
    driver: ANTIGRAVITY_DRIVER,
    ...(hints?.source ? { source: hints.source } : {}),
    suggestedLabel,
    ...(accountEmail ? { accountEmail } : {}),
    ...(maskedCredential ? { maskedCredential } : {}),
    authKind: authMethod,
    isDefaultHome: !hints?.source && dirName === ".gemini",
    freshnessMs,
    buildConfig: (displayPath: string): ProviderInstanceConfig => ({
      driver: ANTIGRAVITY_DRIVER,
      displayName: suggestedLabel,
      enabled: true,
      config: {
        enabled: true,
        authMethod,
        homePath: displayPath,
        ...(gcpProject ? { gcpProject } : {}),
        ...(gcpLocation ? { gcpLocation } : {}),
      },
    }),
  };
});

const inspectClaudeDirectory = Effect.fn("LocalProviderAccountDiscovery.inspectClaudeDirectory")(
  function* (dirName: string, fullPath: string, homeDirectory: string) {
    const path = yield* Path.Path;
    const isDefaultHome = dirName === ".claude";
    const claudeJson =
      (yield* readJsonRecord(path.join(fullPath, ".claude.json"))) ??
      (isDefaultHome ? yield* readJsonRecord(path.join(homeDirectory, ".claude.json")) : undefined);
    const oauthAccount = isRecord(claudeJson?.oauthAccount) ? claudeJson.oauthAccount : undefined;
    const accountEmail = nonEmptyString(oauthAccount?.emailAddress);
    const accountUuid = nonEmptyString(oauthAccount?.accountUuid);
    const orgUuid = nonEmptyString(oauthAccount?.organizationUuid);

    const credentials = yield* readJsonRecord(path.join(fullPath, ".credentials.json"));
    const claudeOAuth = isRecord(credentials?.claudeAiOauth)
      ? credentials.claudeAiOauth
      : undefined;
    const hasOAuthCreds = claudeOAuth !== undefined;

    const settingsJson = yield* readJsonRecord(path.join(fullPath, "settings.json"));
    const settingsEnv = isRecord(settingsJson?.env) ? settingsJson.env : undefined;
    const apiBaseUrl = nonEmptyString(settingsEnv?.ANTHROPIC_BASE_URL);
    const settingsApiKey =
      nonEmptyString(settingsEnv?.ANTHROPIC_AUTH_TOKEN) ??
      nonEmptyString(settingsEnv?.ANTHROPIC_API_KEY);

    if (!accountEmail && !accountUuid && !orgUuid && !hasOAuthCreds && !settingsApiKey) {
      return undefined;
    }

    const maskedCredential = maskSecret(
      settingsApiKey ??
        nonEmptyString(claudeOAuth?.accessToken) ??
        nonEmptyString(claudeOAuth?.refreshToken) ??
        accountUuid,
    );
    const authKind = settingsApiKey && !accountEmail && !hasOAuthCreds ? "apiKey" : "oauth";
    const suggestedLabel = accountEmail
      ? `Claude - ${accountEmail}`
      : authKind === "apiKey"
        ? `Claude API (${dirName})`
        : `Claude (${dirName})`;
    const plan = nonEmptyString(oauthAccount?.seatTier);
    const freshnessMs = Math.max(
      ...(yield* Effect.all([
        readFileMtimeMs(path.join(fullPath, ".claude.json")),
        isDefaultHome
          ? readFileMtimeMs(path.join(homeDirectory, ".claude.json"))
          : Effect.succeed(0),
        readFileMtimeMs(path.join(fullPath, ".credentials.json")),
        readFileMtimeMs(path.join(fullPath, "settings.json")),
      ])),
    );

    return {
      driver: CLAUDE_DRIVER,
      suggestedLabel,
      ...(accountEmail ? { accountEmail } : {}),
      ...(apiBaseUrl ? { apiBaseUrl } : {}),
      ...(maskedCredential ? { maskedCredential } : {}),
      authKind,
      ...(plan ? { plan } : {}),
      isDefaultHome,
      freshnessMs,
      buildConfig: (displayPath: string): ProviderInstanceConfig => ({
        driver: CLAUDE_DRIVER,
        displayName: suggestedLabel,
        enabled: true,
        config: {
          enabled: true,
          homePath: displayPath,
        },
      }),
    };
  },
);

const inspectGrokDirectory = Effect.fn("LocalProviderAccountDiscovery.inspectGrokDirectory")(
  function* (dirName: string, fullPath: string) {
    const path = yield* Path.Path;
    const authPath = path.join(fullPath, "auth.json");
    const auth = yield* readJsonRecord(authPath);
    if (!auth) return undefined;
    let firstCredential: string | undefined;
    for (const value of Object.values(auth)) {
      const direct = nonEmptyString(value);
      if (direct) {
        firstCredential = direct;
        break;
      }
      if (isRecord(value)) {
        for (const nested of Object.values(value)) {
          const nestedValue = nonEmptyString(nested);
          if (nestedValue) {
            firstCredential = nestedValue;
            break;
          }
        }
        if (firstCredential) break;
      }
    }
    if (!firstCredential) return undefined;

    const configToml = yield* readTextFile(path.join(fullPath, "config.toml"));
    const apiBaseUrl = configToml ? parseSimpleTomlBaseUrl(configToml) : undefined;
    const maskedCredential = maskSecret(firstCredential);
    const isDefaultHome = dirName === ".grok";
    const suggestedLabel = `Grok (${dirName})`;
    const freshnessMs = yield* readFileMtimeMs(authPath);

    return {
      driver: GROK_DRIVER,
      suggestedLabel,
      ...(apiBaseUrl ? { apiBaseUrl } : {}),
      ...(maskedCredential ? { maskedCredential } : {}),
      authKind: "oauth",
      isDefaultHome,
      freshnessMs,
      buildConfig: (displayPath: string): ProviderInstanceConfig => ({
        driver: GROK_DRIVER,
        displayName: suggestedLabel,
        enabled: true,
        ...(isDefaultHome
          ? {}
          : {
              environment: [{ name: "GROK_HOME", value: displayPath, sensitive: false }],
            }),
      }),
    };
  },
);

interface InspectedAccount {
  readonly driver: ProviderDriverKind;
  readonly source?: string;
  readonly suggestedLabel: string;
  readonly accountEmail?: string;
  readonly apiBaseUrl?: string;
  readonly isGetTokenProvider?: boolean;
  readonly maskedCredential?: string;
  readonly authKind?: string;
  readonly plan?: string;
  readonly isDefaultHome: boolean;
  readonly freshnessMs: number;
  readonly buildConfig: (displayPath: string) => ProviderInstanceConfig;
}

const isDirectory = Effect.fn("LocalProviderAccountDiscovery.isDirectory")(function* (
  targetPath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const stat = yield* fileSystem.stat(targetPath).pipe(Effect.orElseSucceed(() => undefined));
  return stat?.type === "Directory";
});

const readDirectoryEntries = Effect.fn("LocalProviderAccountDiscovery.readDirectoryEntries")(
  function* (dirPath: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    const entries = yield* fileSystem
      .readDirectory(dirPath)
      .pipe(Effect.orElseSucceed(() => [] as Array<string>));
    return [...entries].sort((a, b) => a.localeCompare(b));
  },
);

const scanMirasimAccounts = Effect.fn("LocalProviderAccountDiscovery.scanMirasimAccounts")(
  function* (homeDirectory: string, driverFilter: ProviderDriverKind | undefined) {
    const path = yield* Path.Path;
    const mirasimRoot = path.join(homeDirectory, ".mirasim");
    if (!(yield* isDirectory(mirasimRoot)))
      return [] as Array<{
        readonly fullPath: string;
        readonly idSeed: string;
        readonly match: InspectedAccount;
      }>;

    const setting = yield* readJsonRecord(path.join(mirasimRoot, "setting.json"));
    const metaById = new Map<string, { readonly email?: string; readonly label?: string }>();
    if (Array.isArray(setting?.agent_accounts)) {
      for (const item of setting.agent_accounts) {
        if (!isRecord(item)) continue;
        const id = nonEmptyString(item.id);
        if (!id) continue;
        const email = nonEmptyString(item.email);
        const label = nonEmptyString(item.label) ?? nonEmptyString(item.name);
        metaById.set(id, { ...(email ? { email } : {}), ...(label ? { label } : {}) });
      }
    }

    const results: Array<{
      readonly fullPath: string;
      readonly idSeed: string;
      readonly match: InspectedAccount;
    }> = [];
    const accountsRoot = path.join(mirasimRoot, "agent-accounts");

    if (!driverFilter || driverFilter === ANTIGRAVITY_DRIVER) {
      const agyRoot = path.join(accountsRoot, "antigravity");
      for (const entry of yield* readDirectoryEntries(agyRoot)) {
        const entryDir = path.join(agyRoot, entry);
        if (!(yield* isDirectory(entryDir))) continue;
        const nestedGemini = path.join(entryDir, ".gemini");
        const targetDir = (yield* isDirectory(nestedGemini)) ? nestedGemini : entryDir;
        const meta = metaById.get(entry);
        const match = yield* inspectAntigravityDirectory(entry, targetDir, {
          source: "Mirasim",
          ...(meta?.email ? { email: meta.email } : {}),
          ...(meta?.label ? { label: meta.label } : {}),
        });
        if (match) {
          results.push({ fullPath: path.resolve(targetDir), idSeed: `mirasim_${entry}`, match });
        }
      }
    }

    if (!driverFilter || driverFilter === CODEX_DRIVER) {
      const codexRoot = path.join(accountsRoot, "codex");
      for (const entry of yield* readDirectoryEntries(codexRoot)) {
        const entryDir = path.join(codexRoot, entry);
        if (!(yield* isDirectory(entryDir))) continue;
        const match = yield* inspectCodexDirectory(entry, entryDir);
        if (match) {
          results.push({
            fullPath: path.resolve(entryDir),
            idSeed: `mirasim_${entry}`,
            match: { ...match, source: "Mirasim", isDefaultHome: false },
          });
        }
      }
    }

    if (!driverFilter || driverFilter === CLAUDE_DRIVER) {
      const claudeRoot = path.join(accountsRoot, "claude");
      for (const entry of yield* readDirectoryEntries(claudeRoot)) {
        const entryDir = path.join(claudeRoot, entry);
        if (!(yield* isDirectory(entryDir))) continue;
        const match = yield* inspectClaudeDirectory(entry, entryDir, homeDirectory);
        if (match) {
          results.push({
            fullPath: path.resolve(entryDir),
            idSeed: `mirasim_${entry}`,
            match: { ...match, source: "Mirasim", isDefaultHome: false },
          });
        }
      }
    }

    return results;
  },
);

const scanPaseoAccounts = Effect.fn("LocalProviderAccountDiscovery.scanPaseoAccounts")(function* (
  homeDirectory: string,
  driverFilter: ProviderDriverKind | undefined,
) {
  const path = yield* Path.Path;
  const paseoRoot = path.join(homeDirectory, ".paseo");
  if (!(yield* isDirectory(paseoRoot)))
    return [] as Array<{
      readonly fullPath: string;
      readonly idSeed: string;
      readonly match: InspectedAccount;
    }>;

  const results: Array<{
    readonly fullPath: string;
    readonly idSeed: string;
    readonly match: InspectedAccount;
  }> = [];

  if (!driverFilter || driverFilter === ANTIGRAVITY_DRIVER) {
    const agyPluginRoot = path.join(paseoRoot, "plugin-data", "antigravity-accounts");
    const accountsDoc = yield* readJsonRecord(path.join(agyPluginRoot, "accounts.json"));
    const metaById = new Map<string, { readonly email?: string; readonly label?: string }>();
    if (Array.isArray(accountsDoc?.accounts)) {
      for (const item of accountsDoc.accounts) {
        if (!isRecord(item)) continue;
        const id = nonEmptyString(item.id);
        if (!id) continue;
        const email = nonEmptyString(item.email);
        const label = nonEmptyString(item.label);
        metaById.set(id, { ...(email ? { email } : {}), ...(label ? { label } : {}) });
      }
    }

    const profilesRoot = path.join(agyPluginRoot, "profiles");
    for (const entry of yield* readDirectoryEntries(profilesRoot)) {
      const entryDir = path.join(profilesRoot, entry);
      if (!(yield* isDirectory(entryDir))) continue;
      const nestedHomeGemini = path.join(entryDir, "home", ".gemini");
      const nestedGemini = path.join(entryDir, ".gemini");
      const targetDir = (yield* isDirectory(nestedHomeGemini))
        ? nestedHomeGemini
        : (yield* isDirectory(nestedGemini))
          ? nestedGemini
          : entryDir;
      const meta = metaById.get(entry);
      const match = yield* inspectAntigravityDirectory(entry, targetDir, {
        source: "Paseo",
        ...(meta?.email ? { email: meta.email } : {}),
        ...(meta?.label ? { label: meta.label } : {}),
      });
      if (match) {
        results.push({ fullPath: path.resolve(targetDir), idSeed: `paseo_${entry}`, match });
      }
    }
  }

  if (!driverFilter || driverFilter === CODEX_DRIVER) {
    const codexRoot = path.join(paseoRoot, "codex-multi-account");
    for (const subdir of ["profiles", "accounts"]) {
      const dir = path.join(codexRoot, subdir);
      for (const entry of yield* readDirectoryEntries(dir)) {
        const entryDir = path.join(dir, entry);
        if (!(yield* isDirectory(entryDir))) continue;
        const match = yield* inspectCodexDirectory(entry, entryDir);
        if (match) {
          results.push({
            fullPath: path.resolve(entryDir),
            idSeed: `paseo_${entry}`,
            match: { ...match, source: "Paseo", isDefaultHome: false },
          });
        }
      }
    }
  }

  return results;
});

const scanGetTokenSwitchAccounts = Effect.fn(
  "LocalProviderAccountDiscovery.scanGetTokenSwitchAccounts",
)(function* (homeDirectory: string, driverFilter: ProviderDriverKind | undefined) {
  const path = yield* Path.Path;
  const gtsRoot = path.join(homeDirectory, ".gettokenswitch");
  if (!(yield* isDirectory(gtsRoot))) {
    return [] as Array<{
      readonly fullPath: string;
      readonly idSeed: string;
      readonly match: InspectedAccount;
    }>;
  }

  const results: Array<{
    readonly fullPath: string;
    readonly idSeed: string;
    readonly match: InspectedAccount;
  }> = [];

  if (!driverFilter || driverFilter === CODEX_DRIVER) {
    const codexCandidateDirs: Array<{ readonly dir: string; readonly name: string }> = [];
    const seenDirs = new Set<string>();
    const addCodexCandidate = (dir: string, name: string) => {
      const resolved = path.resolve(dir);
      if (seenDirs.has(resolved)) return;
      seenDirs.add(resolved);
      codexCandidateDirs.push({ dir: resolved, name });
    };

    const codexInstanceDoc = yield* readJsonRecord(path.join(gtsRoot, "codex-instance.json"));
    const primaryCodexHome = nonEmptyString(codexInstanceDoc?.codexHome);
    if (primaryCodexHome) {
      const resolvedPrimary = path.resolve(expandHomePath(primaryCodexHome, homeDirectory));
      const parentName = path.basename(path.dirname(resolvedPrimary));
      addCodexCandidate(resolvedPrimary, parentName || "codex");
    }

    const instancesRoot = path.join(gtsRoot, "instances");
    for (const entry of yield* readDirectoryEntries(instancesRoot)) {
      const candidateHome = path.join(instancesRoot, entry, "home");
      if (yield* isDirectory(candidateHome)) {
        addCodexCandidate(candidateHome, entry);
      }
    }

    for (const { dir, name } of codexCandidateDirs) {
      if (!(yield* isDirectory(dir))) continue;
      const authPath = path.join(dir, "auth.json");
      const configTomlPath = path.join(dir, "config.toml");
      const auth = yield* readJsonRecord(authPath);
      const configToml = yield* readTextFile(configTomlPath);
      const apiBaseUrl = configToml
        ? parseCodexConfigBaseUrl(configToml)?.replace(/\/+$/, "")
        : undefined;
      const apiKey = auth ? nonEmptyString(auth.OPENAI_API_KEY) : undefined;
      if (!apiBaseUrl || !apiKey) continue;

      const maskedCredential = maskSecret(apiKey);
      const freshnessMs = Math.max(
        yield* readFileMtimeMs(authPath),
        yield* readFileMtimeMs(configTomlPath),
      );
      const suggestedLabel = `Codex - GetTokenSwitch (${name})`;

      results.push({
        fullPath: dir,
        idSeed: `gettokenswitch_${name}`,
        match: {
          driver: CODEX_DRIVER,
          source: "GetTokenSwitch",
          suggestedLabel,
          apiBaseUrl,
          ...(maskedCredential ? { maskedCredential } : {}),
          authKind: "apiKey",
          isDefaultHome: false,
          freshnessMs,
          // Migrate into a clean isolated Botvis instance instead of sharing GetTokenSwitch's home.
          buildConfig: (): ProviderInstanceConfig => ({
            driver: CODEX_DRIVER,
            displayName: suggestedLabel,
            enabled: true,
            config: {
              enabled: true,
              setupMode: "existing",
              apiBaseUrl,
            },
            environment: [
              {
                name: "OPENAI_API_KEY",
                value: apiKey,
                sensitive: true,
              },
            ],
          }),
        },
      });
    }
  }

  if (!driverFilter || driverFilter === CLAUDE_DRIVER) {
    const runtimeConnectionPath = path.join(gtsRoot, "claude", "runtime-connection.json");
    const runtimeConnection = yield* readJsonRecord(runtimeConnectionPath);
    const native = isRecord(runtimeConnection?.native) ? runtimeConnection.native : undefined;
    const baseUrl = nonEmptyString(native?.inferenceGatewayBaseUrl)?.replace(/\/+$/, "");
    const apiKey = nonEmptyString(native?.inferenceGatewayApiKey);
    if (baseUrl && apiKey) {
      const authScheme = nonEmptyString(native?.inferenceGatewayAuthScheme)?.toLowerCase();
      const envVarName =
        authScheme === "api-key" || authScheme === "x-api-key"
          ? "ANTHROPIC_API_KEY"
          : "ANTHROPIC_AUTH_TOKEN";
      const deploymentName = nonEmptyString(native?.deploymentDisplayName) ?? "GetTokenSwitch";
      const suggestedLabel = `Claude - ${deploymentName}`;
      const maskedCredential = maskSecret(apiKey);
      const freshnessMs = yield* readFileMtimeMs(runtimeConnectionPath);

      results.push({
        fullPath: path.resolve(path.join(gtsRoot, "claude")),
        idSeed: "gettokenswitch",
        match: {
          driver: CLAUDE_DRIVER,
          source: "GetTokenSwitch",
          suggestedLabel,
          apiBaseUrl: baseUrl,
          ...(maskedCredential ? { maskedCredential } : {}),
          authKind: "apiKey",
          isDefaultHome: false,
          freshnessMs,
          // Migrate into a clean isolated Botvis instance instead of sharing GetTokenSwitch's files.
          buildConfig: (): ProviderInstanceConfig => ({
            driver: CLAUDE_DRIVER,
            displayName: suggestedLabel,
            enabled: true,
            config: {
              enabled: true,
              apiBaseUrl: baseUrl,
            },
            environment: [
              {
                name: envVarName,
                value: apiKey,
                sensitive: true,
              },
            ],
          }),
        },
      });
    }
  }

  return results;
});

const SIBLING_T3_PLATFORMS = [
  { dirName: ".t3", label: "T3 Code", slug: "t3" },
  { dirName: ".upcomputer", label: "Up.computer", slug: "upcomputer" },
  { dirName: ".botvis", label: "Botvis", slug: "botvis" },
] as const;

const scanSiblingT3Platforms = Effect.fn("LocalProviderAccountDiscovery.scanSiblingT3Platforms")(
  function* (
    homeDirectory: string,
    driverFilter: ProviderDriverKind | undefined,
    currentStateDir: string | undefined,
  ) {
    const path = yield* Path.Path;
    const resolvedCurrentStateDir = currentStateDir ? path.resolve(currentStateDir) : undefined;
    const results: Array<{
      readonly fullPath: string;
      readonly idSeed: string;
      readonly match: InspectedAccount;
    }> = [];

    for (const platform of SIBLING_T3_PLATFORMS) {
      const stateDir = path.resolve(homeDirectory, platform.dirName, "userdata");
      if (resolvedCurrentStateDir && stateDir === resolvedCurrentStateDir) continue;
      if (!(yield* isDirectory(stateDir))) continue;

      const settings = yield* readJsonRecord(path.join(stateDir, "settings.json"));
      const instances = isRecord(settings?.providerInstances)
        ? settings.providerInstances
        : undefined;
      const agyMetaByHash = new Map<
        string,
        { readonly instanceId: string; readonly label?: string }
      >();
      if (instances) {
        for (const [instanceId, rawConfig] of Object.entries(instances)) {
          if (!isRecord(rawConfig) || rawConfig.driver !== "antigravity") continue;
          const hash = NodeCrypto.createHash("sha256").update(instanceId).digest("hex");
          const label = nonEmptyString(rawConfig.displayName);
          agyMetaByHash.set(hash, { instanceId, ...(label ? { label } : {}) });
        }
      }

      if (!driverFilter || driverFilter === ANTIGRAVITY_DRIVER) {
        const agyRoot = path.join(stateDir, "providers", "antigravity");
        for (const entry of yield* readDirectoryEntries(agyRoot)) {
          const entryDir = path.join(agyRoot, entry);
          if (!(yield* isDirectory(entryDir))) continue;
          const meta = agyMetaByHash.get(entry);
          const match = yield* inspectAntigravityDirectory(
            meta?.instanceId ?? entry.slice(0, 8),
            entryDir,
            {
              source: platform.label,
              ...(meta?.label ? { label: meta.label } : {}),
            },
          );
          if (match) {
            results.push({
              fullPath: path.resolve(entryDir),
              idSeed: `${platform.slug}_${meta?.instanceId ?? entry.slice(0, 8)}`,
              match,
            });
          }
        }
      }

      if (!driverFilter || driverFilter === CODEX_DRIVER) {
        const codexRoot = path.join(stateDir, "providers", "codex");
        for (const entry of yield* readDirectoryEntries(codexRoot)) {
          const shadowDir = path.join(codexRoot, entry, "shadow");
          if (!(yield* isDirectory(shadowDir))) continue;
          const match = yield* inspectCodexDirectory(entry, shadowDir);
          if (match) {
            results.push({
              fullPath: path.resolve(shadowDir),
              idSeed: `${platform.slug}_${entry}`,
              match: { ...match, source: platform.label, isDefaultHome: false },
            });
          }
        }
      }
    }

    return results;
  },
);

export const discoverLocalProviderAccounts = Effect.fn("LocalProviderAccountDiscovery.discover")(
  function* (
    input: ProviderDiscoverLocalAccountsInput,
    existingInstances: ProviderInstanceConfigMap | undefined,
    currentStateDir?: string,
  ): Effect.fn.Return<
    ProviderDiscoverLocalAccountsResult,
    never,
    FileSystem.FileSystem | Path.Path
  > {
    const path = yield* Path.Path;
    const homeDirectory = path.resolve(yield* HostProcess.HomeDirectory);

    const sortedEntries = yield* readDirectoryEntries(homeDirectory);
    const driverFilter = input.driver;
    const activeGetTokenDrivers = getActiveGetTokenPlatformDrivers(existingInstances);
    const localSwitchEndpoints =
      activeGetTokenDrivers.size > 0
        ? yield* readLocalGetTokenSwitchEndpoints(homeDirectory)
        : undefined;
    const configuredHomes = collectConfiguredHomes(path, homeDirectory, existingInstances);
    const configuredEndpoints = collectConfiguredEndpoints(existingInstances);
    const usedIds = new Set<string>([
      "codex",
      "claudeAgent",
      ...Object.keys(existingInstances ?? {}),
    ]);
    const seenPathKeys = new Set<string>();
    const rawCandidates: Array<{
      readonly fullPath: string;
      readonly displayPath: string;
      readonly idSeed: string;
      readonly existingInstanceId: ProviderInstanceId | undefined;
      readonly match: InspectedAccount;
    }> = [];

    const collectCandidate = (fullPath: string, idSeed: string, match: InspectedAccount) => {
      if (
        activeGetTokenDrivers.has(match.driver) &&
        (match.source === "GetTokenSwitch" ||
          match.isGetTokenProvider === true ||
          (localSwitchEndpoints !== undefined &&
            matchesGetTokenOrSwitchEndpoint(match.apiBaseUrl, localSwitchEndpoints)))
      ) {
        return;
      }
      const pathKey = `${match.driver}\0${fullPath}`;
      if (seenPathKeys.has(pathKey)) return;
      seenPathKeys.add(pathKey);
      const normalizedEndpoint = normalizeEndpointKey(match.apiBaseUrl);
      const existingByHome = configuredHomes.get(pathKey);
      const existingByEndpoint =
        normalizedEndpoint && match.source === "GetTokenSwitch"
          ? configuredEndpoints.get(`${match.driver}\0${normalizedEndpoint}`)
          : undefined;
      rawCandidates.push({
        fullPath,
        displayPath: toDisplayPath(path, homeDirectory, fullPath),
        idSeed,
        existingInstanceId: existingByHome ?? existingByEndpoint,
        match,
      });
    };

    for (const dirName of sortedEntries) {
      const matchCodex =
        (!driverFilter || driverFilter === CODEX_DRIVER) && CODEX_DIR_PATTERN.test(dirName);
      const matchAntigravity =
        (!driverFilter || driverFilter === ANTIGRAVITY_DRIVER) &&
        ANTIGRAVITY_DIR_PATTERN.test(dirName);
      const matchClaude =
        (!driverFilter || driverFilter === CLAUDE_DRIVER) && CLAUDE_DIR_PATTERN.test(dirName);
      const matchGrok =
        (!driverFilter || driverFilter === GROK_DRIVER) && GROK_DIR_PATTERN.test(dirName);

      if (!matchCodex && !matchAntigravity && !matchClaude && !matchGrok) continue;

      const fullPath = path.resolve(homeDirectory, dirName);
      if (!(yield* isDirectory(fullPath))) continue;

      const match: InspectedAccount | undefined = matchCodex
        ? yield* inspectCodexDirectory(dirName, fullPath)
        : matchAntigravity
          ? yield* inspectAntigravityDirectory(dirName, fullPath)
          : matchClaude
            ? yield* inspectClaudeDirectory(dirName, fullPath, homeDirectory)
            : yield* inspectGrokDirectory(dirName, fullPath);

      if (match) {
        collectCandidate(fullPath, dirName, match);
      }
    }

    for (const external of [
      ...(yield* scanGetTokenSwitchAccounts(homeDirectory, driverFilter)),
      ...(yield* scanMirasimAccounts(homeDirectory, driverFilter)),
      ...(yield* scanPaseoAccounts(homeDirectory, driverFilter)),
      ...(yield* scanSiblingT3Platforms(homeDirectory, driverFilter, currentStateDir)),
    ]) {
      collectCandidate(external.fullPath, external.idSeed, external.match);
    }

    // Merge duplicates (same driver + email, or same driver + apiBaseUrl + maskedCredential),
    // keeping the already-configured entry or otherwise the newest credential by freshnessMs.
    const dedupeKeyFor = (candidate: (typeof rawCandidates)[number]): string => {
      const email = nonEmptyString(candidate.match.accountEmail)?.toLowerCase();
      if (email) return `${candidate.match.driver}\0email\0${email}`;
      const apiBaseUrl = nonEmptyString(candidate.match.apiBaseUrl)?.toLowerCase();
      const masked = nonEmptyString(candidate.match.maskedCredential);
      if (apiBaseUrl && masked) return `${candidate.match.driver}\0api\0${apiBaseUrl}\0${masked}`;
      return `${candidate.match.driver}\0path\0${candidate.fullPath}`;
    };

    const compareCandidatePriority = (
      a: (typeof rawCandidates)[number],
      b: (typeof rawCandidates)[number],
    ): number => {
      const aConfigured = a.existingInstanceId !== undefined;
      const bConfigured = b.existingInstanceId !== undefined;
      if (aConfigured !== bConfigured) return aConfigured ? -1 : 1;
      if (a.match.freshnessMs !== b.match.freshnessMs) {
        return b.match.freshnessMs - a.match.freshnessMs;
      }
      if (a.match.isDefaultHome !== b.match.isDefaultHome) return a.match.isDefaultHome ? -1 : 1;
      const aLocal = !a.match.source;
      const bLocal = !b.match.source;
      if (aLocal !== bLocal) return aLocal ? -1 : 1;
      return a.displayPath.localeCompare(b.displayPath);
    };

    const grouped = new Map<string, Array<(typeof rawCandidates)[number]>>();
    for (const candidate of rawCandidates) {
      const key = dedupeKeyFor(candidate);
      const list = grouped.get(key);
      if (list) {
        list.push(candidate);
      } else {
        grouped.set(key, [candidate]);
      }
    }

    const discovered: Array<DiscoveredLocalProviderAccount> = [];
    for (const group of grouped.values()) {
      group.sort(compareCandidatePriority);
      const winner = group[0]!;
      const fallbackPlan = group.map((c) => nonEmptyString(c.match.plan)).find(Boolean);
      const fallbackApiBaseUrl = group.map((c) => nonEmptyString(c.match.apiBaseUrl)).find(Boolean);
      const fallbackMasked = group
        .map((c) => nonEmptyString(c.match.maskedCredential))
        .find(Boolean);

      const suggestedInstanceId =
        winner.existingInstanceId ??
        allocateInstanceId(winner.match.driver, winner.idSeed, usedIds);
      const accountEmail = nonEmptyString(winner.match.accountEmail);
      const apiBaseUrl = nonEmptyString(winner.match.apiBaseUrl) ?? fallbackApiBaseUrl;
      const maskedCredential = nonEmptyString(winner.match.maskedCredential) ?? fallbackMasked;
      const plan = nonEmptyString(winner.match.plan) ?? fallbackPlan;
      const source = nonEmptyString(winner.match.source);

      discovered.push({
        driver: winner.match.driver,
        ...(source ? { source } : {}),
        homePath: winner.fullPath,
        displayPath: winner.displayPath,
        suggestedLabel: winner.match.suggestedLabel,
        suggestedInstanceId,
        ...(accountEmail ? { accountEmail } : {}),
        ...(apiBaseUrl ? { apiBaseUrl } : {}),
        ...(maskedCredential ? { maskedCredential } : {}),
        ...(winner.match.authKind ? { authKind: winner.match.authKind } : {}),
        ...(plan ? { plan } : {}),
        isDefaultHome: winner.match.isDefaultHome,
        alreadyConfigured: winner.existingInstanceId !== undefined,
        ...(winner.existingInstanceId ? { existingInstanceId: winner.existingInstanceId } : {}),
        instanceConfig: winner.match.buildConfig(winner.displayPath),
      });
    }

    discovered.sort((a, b) => {
      if (a.driver !== b.driver) return a.driver.localeCompare(b.driver);
      if (a.isDefaultHome !== b.isDefaultHome) return a.isDefaultHome ? -1 : 1;
      if (a.alreadyConfigured !== b.alreadyConfigured) return a.alreadyConfigured ? 1 : -1;
      if ((a.source ?? "") !== (b.source ?? "")) {
        if (!a.source) return -1;
        if (!b.source) return 1;
        return a.source.localeCompare(b.source);
      }
      return a.displayPath.localeCompare(b.displayPath);
    });

    return { accounts: discovered };
  },
);
