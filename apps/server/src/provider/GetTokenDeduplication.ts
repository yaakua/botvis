import {
  defaultInstanceIdForDriver,
  getTokenGateway,
  ProviderDriverKind,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
  type ServerSettings,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const DEFAULT_CODEX_INSTANCE_ID = defaultInstanceIdForDriver(CODEX_DRIVER);
const DEFAULT_CLAUDE_INSTANCE_ID = defaultInstanceIdForDriver(CLAUDE_DRIVER);

const GETTOKENSWITCH_ID_PATTERN = /(?:^|[-_])gettokenswitch(?:$|[-_0-9])/i;
const GETTOKENSWITCH_LABEL_PATTERN = /\bgettokenswitch\b/i;
const GETTOKEN_PLATFORM_ID_PATTERN = /^(?:codex|claudeAgent)_gettoken(?:$|_)/i;
const GETTOKEN_CODEX_MODEL_PROVIDERS = new Set(["get-token", "gettoken", "gettokenswitch"]);

const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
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

export interface ParsedCodexTomlRouting {
  readonly modelProvider?: string | undefined;
  readonly baseUrl?: string | undefined;
}

export function parseCodexTomlRouting(tomlText: string): ParsedCodexTomlRouting {
  let currentSection = "";
  let selectedProvider: string | undefined;
  let topLevelBaseUrl: string | undefined;
  const providerBaseUrls = new Map<string, string>();

  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;

    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch) {
      currentSection = sectionMatch[1]!.trim();
      continue;
    }

    const kvMatch = /^([a-zA-Z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (!kvMatch) continue;
    const key = kvMatch[1]!;
    const value = unquoteTomlString(kvMatch[2]!);
    if (!value) continue;

    if (currentSection === "") {
      if (key === "model_provider") {
        selectedProvider = value;
      } else if (key === "openai_base_url" || key === "base_url") {
        topLevelBaseUrl = value;
      }
    } else if (currentSection.startsWith("model_providers.") && key === "base_url") {
      const providerKey = currentSection
        .slice("model_providers.".length)
        .trim()
        .replace(/^["']|["']$/g, "");
      if (providerKey) {
        providerBaseUrls.set(providerKey, value);
      }
    }
  }

  const baseUrl =
    selectedProvider && providerBaseUrls.has(selectedProvider)
      ? providerBaseUrls.get(selectedProvider)
      : topLevelBaseUrl;
  return {
    ...(selectedProvider ? { modelProvider: selectedProvider } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  };
}

export function isGetTokenCodexModelProvider(modelProvider: string | undefined): boolean {
  const normalized = nonEmptyString(modelProvider)?.toLowerCase();
  return normalized !== undefined && GETTOKEN_CODEX_MODEL_PROVIDERS.has(normalized);
}

export function normalizeEndpointKey(rawUrl: unknown): string | undefined {
  const value = nonEmptyString(rawUrl);
  if (!value) return undefined;
  return value.replace(/\/+$/, "").replace(/\/v1$/i, "").replace(/\/+$/, "").toLowerCase();
}

function endpointOriginKey(rawUrl: unknown): string | undefined {
  const value = nonEmptyString(rawUrl);
  if (!value) return undefined;
  const parsed = URL.parse(value);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return undefined;
  return parsed.origin.toLowerCase();
}

function isGetTokenEndpointUrl(rawUrl: unknown): boolean {
  if (getTokenGateway(rawUrl) !== undefined) return true;
  const value = nonEmptyString(rawUrl);
  if (!value) return false;
  const parsed = URL.parse(value);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return false;
  const host = parsed.hostname.toLowerCase();
  return (
    host === "api.clawto.link" ||
    host === "api2.clawto.link" ||
    host === "api.gettoken.dev" ||
    host === "gettoken.dev" ||
    host.endsWith(".gettoken.dev")
  );
}

export interface LocalGetTokenSwitchEndpoints {
  readonly normalizedEndpoints: ReadonlySet<string>;
  readonly loopbackOrigins: ReadonlySet<string>;
}

const EMPTY_SWITCH_ENDPOINTS: LocalGetTokenSwitchEndpoints = {
  normalizedEndpoints: new Set(),
  loopbackOrigins: new Set(),
};

function addEndpointVariants(
  rawUrl: unknown,
  normalizedEndpoints: Set<string>,
  loopbackOrigins: Set<string>,
): void {
  const normalized = normalizeEndpointKey(rawUrl);
  if (normalized) {
    normalizedEndpoints.add(normalized);
  }
  const value = nonEmptyString(rawUrl);
  if (!value) return;
  const parsed = URL.parse(value);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return;
  const host = parsed.hostname.toLowerCase();
  if (host === "127.0.0.1" || host === "localhost") {
    const portSuffix = parsed.port ? `:${parsed.port}` : "";
    const altHost = host === "127.0.0.1" ? "localhost" : "127.0.0.1";
    const originA = `${parsed.protocol}//${host}${portSuffix}`.toLowerCase();
    const originB = `${parsed.protocol}//${altHost}${portSuffix}`.toLowerCase();
    loopbackOrigins.add(originA);
    loopbackOrigins.add(originB);
    normalizedEndpoints.add(originA);
    normalizedEndpoints.add(originB);
  }
}

export function matchesGetTokenOrSwitchEndpoint(
  rawUrl: unknown,
  switchEndpoints: LocalGetTokenSwitchEndpoints,
): boolean {
  if (isGetTokenEndpointUrl(rawUrl)) return true;
  const normalized = normalizeEndpointKey(rawUrl);
  if (normalized && switchEndpoints.normalizedEndpoints.has(normalized)) {
    return true;
  }
  const origin = endpointOriginKey(rawUrl);
  return origin !== undefined && switchEndpoints.loopbackOrigins.has(origin);
}

const readTextFile = Effect.fn("GetTokenDeduplication.readTextFile")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => undefined));
});

const readJsonRecord = Effect.fn("GetTokenDeduplication.readJsonRecord")(function* (
  filePath: string,
) {
  const content = yield* readTextFile(filePath);
  if (content === undefined) return undefined;
  const parsed = Option.getOrUndefined(decodeUnknownJson(content));
  return isRecord(parsed) ? parsed : undefined;
});

const isDirectory = Effect.fn("GetTokenDeduplication.isDirectory")(function* (targetPath: string) {
  const fs = yield* FileSystem.FileSystem;
  const stat = yield* fs.stat(targetPath).pipe(Effect.orElseSucceed(() => undefined));
  return stat?.type === "Directory";
});

export const readLocalGetTokenSwitchCodexHomes = Effect.fn(
  "GetTokenDeduplication.readLocalGetTokenSwitchCodexHomes",
)(function* (
  homeDirectory: string,
): Effect.fn.Return<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const gtsRoot = path.join(homeDirectory, ".gettokenswitch");
  if (!(yield* isDirectory(gtsRoot))) {
    return [];
  }

  const homes: Array<string> = [];
  const seen = new Set<string>();
  const addHome = (candidate: string) => {
    const resolved = path.resolve(candidate);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    homes.push(resolved);
  };

  const codexDoc = yield* readJsonRecord(path.join(gtsRoot, "codex-instance.json"));
  const primaryCodexHome = nonEmptyString(codexDoc?.codexHome);
  if (primaryCodexHome) {
    const resolvedHome = path.resolve(expandHomePath(primaryCodexHome, homeDirectory));
    if (yield* isDirectory(resolvedHome)) {
      addHome(resolvedHome);
    }
  }

  const instancesRoot = path.join(gtsRoot, "instances");
  const entries = yield* fs
    .readDirectory(instancesRoot)
    .pipe(Effect.orElseSucceed(() => [] as Array<string>));
  for (const entry of entries) {
    const candidateHome = path.join(instancesRoot, entry, "home");
    if (yield* isDirectory(candidateHome)) {
      addHome(candidateHome);
    }
  }

  return homes;
});

export const readLocalGetTokenSwitchEndpoints = Effect.fn(
  "GetTokenDeduplication.readLocalGetTokenSwitchEndpoints",
)(function* (
  homeDirectory: string,
): Effect.fn.Return<LocalGetTokenSwitchEndpoints, never, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  const gtsRoot = path.join(homeDirectory, ".gettokenswitch");
  if (!(yield* isDirectory(gtsRoot))) {
    return EMPTY_SWITCH_ENDPOINTS;
  }

  const normalizedEndpoints = new Set<string>();
  const loopbackOrigins = new Set<string>();

  const codexDoc = yield* readJsonRecord(path.join(gtsRoot, "codex-instance.json"));
  const helperPort = codexDoc?.helperPort;
  if (
    typeof helperPort === "number" &&
    Number.isInteger(helperPort) &&
    helperPort > 0 &&
    helperPort <= 65535
  ) {
    addEndpointVariants(`http://127.0.0.1:${helperPort}`, normalizedEndpoints, loopbackOrigins);
  }
  const codexHomes = yield* readLocalGetTokenSwitchCodexHomes(homeDirectory);
  for (const codexHome of codexHomes) {
    const toml = yield* readTextFile(path.join(codexHome, "config.toml"));
    if (toml) {
      addEndpointVariants(
        parseCodexTomlRouting(toml).baseUrl,
        normalizedEndpoints,
        loopbackOrigins,
      );
    }
  }

  const claudeConn = yield* readJsonRecord(path.join(gtsRoot, "claude", "runtime-connection.json"));
  const native = isRecord(claudeConn?.native) ? claudeConn.native : undefined;
  addEndpointVariants(native?.inferenceGatewayBaseUrl, normalizedEndpoints, loopbackOrigins);

  return { normalizedEndpoints, loopbackOrigins };
});

export function isExplicitGetTokenPlatformInstance(
  instance: ProviderInstanceConfig | undefined,
  instanceId?: string | undefined,
): boolean {
  if (!instance || instance.removed === true) return false;
  if (!resolveProviderInstanceEnabled(instance)) return false;
  if (instance.driver !== CODEX_DRIVER && instance.driver !== CLAUDE_DRIVER) return false;
  const config = isRecord(instance.config) ? instance.config : undefined;
  if (nonEmptyString(config?.relayProvider)?.toLowerCase() === "gettoken") {
    return true;
  }
  return (
    instanceId !== undefined &&
    GETTOKEN_PLATFORM_ID_PATTERN.test(instanceId) &&
    !GETTOKENSWITCH_ID_PATTERN.test(instanceId) &&
    isGetTokenEndpointUrl(config?.apiBaseUrl)
  );
}

export function getActiveGetTokenPlatformDrivers(
  providerInstances: ProviderInstanceConfigMap | undefined,
): ReadonlySet<ProviderDriverKind> {
  const drivers = new Set<ProviderDriverKind>();
  for (const [rawId, instance] of Object.entries(providerInstances ?? {})) {
    if (isExplicitGetTokenPlatformInstance(instance, rawId)) {
      drivers.add(instance.driver);
    }
  }
  return drivers;
}

function readInstanceExplicitEndpoint(
  driver: ProviderDriverKind,
  instance: ProviderInstanceConfig | undefined,
): string | undefined {
  if (!instance) return undefined;
  const config = isRecord(instance.config) ? instance.config : undefined;
  const fromConfig = nonEmptyString(config?.apiBaseUrl);
  if (fromConfig) return fromConfig;
  const envName = driver === CODEX_DRIVER ? "OPENAI_BASE_URL" : "ANTHROPIC_BASE_URL";
  const envEntry = instance.environment?.find(
    (variable) => variable.name === envName && typeof variable.value === "string",
  );
  return envEntry && typeof envEntry.value === "string"
    ? nonEmptyString(envEntry.value)
    : undefined;
}

function readInstanceHomeDir(
  driver: ProviderDriverKind,
  instance: ProviderInstanceConfig | undefined,
  isDefault: boolean,
  homeDirectory: string,
  path: Path.Path,
): string | undefined {
  const config = isRecord(instance?.config) ? instance.config : undefined;
  if (driver === CODEX_DRIVER) {
    const raw =
      nonEmptyString(config?.shadowHomePath) ??
      nonEmptyString(config?.homePath) ??
      nonEmptyString(
        instance?.environment?.find(
          (variable) => variable.name === "CODEX_HOME" && typeof variable.value === "string",
        )?.value,
      ) ??
      (isDefault ? path.join(homeDirectory, ".codex") : undefined);
    return raw ? path.resolve(expandHomePath(raw, homeDirectory)) : undefined;
  }
  if (driver === CLAUDE_DRIVER) {
    const raw =
      nonEmptyString(config?.homePath) ??
      nonEmptyString(
        instance?.environment?.find(
          (variable) => variable.name === "CLAUDE_CONFIG_DIR" && typeof variable.value === "string",
        )?.value,
      ) ??
      (isDefault ? path.join(homeDirectory, ".claude") : undefined);
    return raw ? path.resolve(expandHomePath(raw, homeDirectory)) : undefined;
  }
  return undefined;
}

export interface SupersededGetTokenInstance {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly isDefault: boolean;
}

const isCliHomeConfiguredForGetToken = Effect.fn(
  "GetTokenDeduplication.isCliHomeConfiguredForGetToken",
)(function* (
  driver: ProviderDriverKind,
  cliHomeDir: string,
  switchEndpoints: LocalGetTokenSwitchEndpoints,
) {
  const path = yield* Path.Path;
  if (driver === CODEX_DRIVER) {
    const toml = yield* readTextFile(path.join(cliHomeDir, "config.toml"));
    if (!toml) return false;
    const routing = parseCodexTomlRouting(toml);
    if (matchesGetTokenOrSwitchEndpoint(routing.baseUrl, switchEndpoints)) {
      return true;
    }
    return isGetTokenCodexModelProvider(routing.modelProvider) && routing.baseUrl !== undefined;
  }
  if (driver === CLAUDE_DRIVER) {
    const settingsJson = yield* readJsonRecord(path.join(cliHomeDir, "settings.json"));
    const settingsEnv = isRecord(settingsJson?.env) ? settingsJson.env : undefined;
    return matchesGetTokenOrSwitchEndpoint(settingsEnv?.ANTHROPIC_BASE_URL, switchEndpoints);
  }
  return false;
});

const findSupersededGetTokenDuplicateInstances = Effect.fn(
  "GetTokenDeduplication.findSupersededGetTokenDuplicateInstances",
)(function* (input: {
  readonly providerInstances: ProviderInstanceConfigMap;
  readonly drivers: ReadonlySet<ProviderDriverKind>;
  readonly keepInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
}): Effect.fn.Return<
  ReadonlyArray<SupersededGetTokenInstance>,
  never,
  FileSystem.FileSystem | Path.Path
> {
  const targetDrivers = [...input.drivers].filter(
    (driver) => driver === CODEX_DRIVER || driver === CLAUDE_DRIVER,
  );
  if (targetDrivers.length === 0) return [];

  const path = yield* Path.Path;
  const homeDirectory = path.resolve(yield* HostProcess.HomeDirectory);
  const switchEndpoints = yield* readLocalGetTokenSwitchEndpoints(homeDirectory);
  const targetDriverSet = new Set<ProviderDriverKind>(targetDrivers);
  const superseded: SupersededGetTokenInstance[] = [];

  const candidates: Array<{
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
    readonly instance: ProviderInstanceConfig | undefined;
    readonly isDefault: boolean;
  }> = [];

  for (const driver of targetDrivers) {
    const defaultId =
      driver === CODEX_DRIVER ? DEFAULT_CODEX_INSTANCE_ID : DEFAULT_CLAUDE_INSTANCE_ID;
    const explicitDefault = Object.hasOwn(input.providerInstances, defaultId)
      ? input.providerInstances[defaultId]
      : undefined;
    candidates.push({
      instanceId: defaultId,
      driver,
      instance: explicitDefault,
      isDefault: true,
    });
  }

  for (const [rawId, instance] of Object.entries(input.providerInstances)) {
    if (!targetDriverSet.has(instance.driver)) continue;
    const instanceId = ProviderInstanceId.make(rawId);
    if (instanceId === DEFAULT_CODEX_INSTANCE_ID || instanceId === DEFAULT_CLAUDE_INSTANCE_ID) {
      continue;
    }
    candidates.push({
      instanceId,
      driver: instance.driver,
      instance,
      isDefault: false,
    });
  }

  for (const candidate of candidates) {
    if (input.keepInstanceIds?.has(candidate.instanceId)) continue;
    if (candidate.instance?.removed === true) continue;
    if (isExplicitGetTokenPlatformInstance(candidate.instance, candidate.instanceId)) continue;

    const config = isRecord(candidate.instance?.config) ? candidate.instance.config : undefined;
    const explicitRelay = nonEmptyString(config?.relayProvider)?.toLowerCase();
    if (explicitRelay === "botvis" || explicitRelay === "gettoken") continue;

    if (
      !candidate.isDefault &&
      (GETTOKENSWITCH_ID_PATTERN.test(candidate.instanceId) ||
        GETTOKENSWITCH_LABEL_PATTERN.test(candidate.instance?.displayName ?? ""))
    ) {
      superseded.push({
        instanceId: candidate.instanceId,
        driver: candidate.driver,
        isDefault: false,
      });
      continue;
    }

    const explicitEndpoint = readInstanceExplicitEndpoint(candidate.driver, candidate.instance);
    if (explicitEndpoint !== undefined) {
      if (matchesGetTokenOrSwitchEndpoint(explicitEndpoint, switchEndpoints)) {
        superseded.push({
          instanceId: candidate.instanceId,
          driver: candidate.driver,
          isDefault: candidate.isDefault,
        });
      }
      continue;
    }

    const cliHomeDir = readInstanceHomeDir(
      candidate.driver,
      candidate.instance,
      candidate.isDefault,
      homeDirectory,
      path,
    );
    if (
      cliHomeDir &&
      (yield* isCliHomeConfiguredForGetToken(candidate.driver, cliHomeDir, switchEndpoints))
    ) {
      superseded.push({
        instanceId: candidate.instanceId,
        driver: candidate.driver,
        isDefault: candidate.isDefault,
      });
    }
  }

  return superseded;
});

function applySupersededGetTokenDeduplication(
  settings: ServerSettings,
  superseded: ReadonlyArray<SupersededGetTokenInstance>,
  replacementByDriver?: ReadonlyMap<ProviderDriverKind, ProviderInstanceId>,
): ServerSettings {
  if (superseded.length === 0) return settings;

  const providerInstances: Record<string, ProviderInstanceConfig> = {
    ...settings.providerInstances,
  };
  const retiredIds = new Set<ProviderInstanceId>();

  for (const item of superseded) {
    retiredIds.add(item.instanceId);
    if (item.isDefault) {
      providerInstances[item.instanceId] = {
        driver: item.driver,
        enabled: false,
        removed: true,
      };
    } else {
      delete providerInstances[item.instanceId];
    }
  }

  const resolveReplacement = (driver: ProviderDriverKind): ProviderInstanceId | undefined => {
    const preferred = replacementByDriver?.get(driver);
    if (preferred && !retiredIds.has(preferred)) return preferred;
    for (const [rawId, entry] of Object.entries(providerInstances)) {
      if (entry.driver === driver && isExplicitGetTokenPlatformInstance(entry, rawId)) {
        return ProviderInstanceId.make(rawId);
      }
    }
    return undefined;
  };

  const replacementByRetiredId = new Map<ProviderInstanceId, ProviderInstanceId>();
  for (const item of superseded) {
    const replacement = resolveReplacement(item.driver);
    if (replacement) {
      replacementByRetiredId.set(item.instanceId, replacement);
    }
  }

  const migrateSelection = <T extends { readonly instanceId: ProviderInstanceId }>(
    selection: T | null,
  ): T | null => {
    if (!selection) return selection;
    const replacement = replacementByRetiredId.get(selection.instanceId);
    return replacement ? { ...selection, instanceId: replacement } : selection;
  };

  let projectOverridesChanged = false;
  const nextProjectSettingsOverrides: Record<
    string,
    ServerSettings["projectSettingsOverrides"][keyof ServerSettings["projectSettingsOverrides"]]
  > = { ...settings.projectSettingsOverrides };

  for (const [projectId, override] of Object.entries(settings.projectSettingsOverrides)) {
    if (!override) continue;
    let entryChanged = false;
    let nextDefaultSelection = override.defaultModelSelection;
    if (nextDefaultSelection) {
      const migrated = migrateSelection(nextDefaultSelection);
      if (migrated !== nextDefaultSelection && migrated !== null) {
        nextDefaultSelection = migrated;
        entryChanged = true;
      }
    }
    let nextProjectInstances = override.providerInstances;
    if (nextProjectInstances) {
      const filtered: Record<ProviderInstanceId, { readonly enabled?: boolean }> = {};
      let removedAny = false;
      for (const [rawId, instanceOverride] of Object.entries(nextProjectInstances)) {
        const instanceId = ProviderInstanceId.make(rawId);
        if (retiredIds.has(instanceId)) {
          removedAny = true;
          continue;
        }
        filtered[instanceId] = instanceOverride;
      }
      if (removedAny) {
        nextProjectInstances = Object.keys(filtered).length > 0 ? filtered : undefined;
        entryChanged = true;
      }
    }
    if (entryChanged) {
      projectOverridesChanged = true;
      const {
        defaultModelSelection: _prevDefaultSelection,
        providerInstances: _prevProviderInstances,
        ...restOverride
      } = override;
      nextProjectSettingsOverrides[projectId] = {
        ...restOverride,
        ...(nextDefaultSelection !== undefined
          ? { defaultModelSelection: nextDefaultSelection }
          : {}),
        ...(nextProjectInstances !== undefined ? { providerInstances: nextProjectInstances } : {}),
      };
    }
  }

  return {
    ...settings,
    providerInstances: providerInstances as ServerSettings["providerInstances"],
    defaultModelSelection: migrateSelection(settings.defaultModelSelection),
    fallbackModelSelection: migrateSelection(settings.fallbackModelSelection),
    ...(projectOverridesChanged
      ? {
          projectSettingsOverrides:
            nextProjectSettingsOverrides as ServerSettings["projectSettingsOverrides"],
        }
      : {}),
  };
}

export const deduplicateSupersededGetTokenInstances = Effect.fn(
  "GetTokenDeduplication.deduplicateSupersededGetTokenInstances",
)(function* (
  settings: ServerSettings,
  options?: {
    readonly drivers?: ReadonlySet<ProviderDriverKind> | undefined;
    readonly keepInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
    readonly replacementByDriver?: ReadonlyMap<ProviderDriverKind, ProviderInstanceId> | undefined;
  },
): Effect.fn.Return<ServerSettings, never, FileSystem.FileSystem | Path.Path> {
  const drivers = options?.drivers ?? getActiveGetTokenPlatformDrivers(settings.providerInstances);
  if (drivers.size === 0) return settings;

  const superseded = yield* findSupersededGetTokenDuplicateInstances({
    providerInstances: settings.providerInstances,
    drivers,
    keepInstanceIds: options?.keepInstanceIds,
  });
  return applySupersededGetTokenDeduplication(settings, superseded, options?.replacementByDriver);
});
