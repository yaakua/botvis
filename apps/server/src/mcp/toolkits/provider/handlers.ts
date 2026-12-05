import {
  OrchestratorMcpFailure,
  ProviderDriverKind,
  ProviderInstanceEnvironmentVariableName,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironment,
  type ServerProvider,
  type ServerSettings,
  type ServerSettingsError,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { readCustomModelEntries } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";

import * as ServerConfig from "../../../config.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import { discoverLocalProviderAccounts } from "../../../provider/LocalProviderAccountDiscovery.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ProviderSignIn from "../../../provider/ProviderSignIn.ts";
import * as ServerSettingsService from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import { ProviderToolkit } from "./tools.ts";

const FAILURE_CODES = {
  unknown_provider: "invalid_request",
  disabled: "provider_unavailable",
  not_installed: "provider_unavailable",
  no_window: "capability_denied",
  terminal_failed: "orchestration_error",
} as const;

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const GROK_DRIVER = ProviderDriverKind.make("grok");
const GROK_HOME_ENV_NAME = ProviderInstanceEnvironmentVariableName.make("GROK_HOME");

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function customModelSlugsFromConfig(config: unknown): ReadonlyArray<string> {
  if (!isRecord(config)) return [];
  return readCustomModelEntries(config.customModels).map((entry) => entry.slug);
}

function settingsFailure(error: ServerSettingsError): OrchestratorMcpFailure {
  if (
    error.operation === "write-managed-setting" ||
    error.operation === "use-disallowed-provider"
  ) {
    return new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });
  }
  return unavailable();
}

export function summarizeProvider(
  provider: ServerProvider,
  settings: ServerSettings,
  overrides?: {
    readonly enabled?: boolean;
    readonly displayName?: string | null;
  },
) {
  const instanceConfig = Object.hasOwn(settings.providerInstances, provider.instanceId)
    ? settings.providerInstances[provider.instanceId]
    : undefined;
  const enabled = overrides?.enabled ?? provider.enabled;
  const displayName =
    overrides?.displayName !== undefined
      ? overrides.displayName
      : (provider.displayName ?? instanceConfig?.displayName ?? null);
  return {
    instanceId: provider.instanceId,
    driver: provider.driver,
    displayName,
    enabled,
    installed: provider.installed,
    status: !enabled ? ("disabled" as const) : provider.status,
    authStatus: provider.auth.status,
    statusMessage: provider.message ?? provider.unavailableReason ?? null,
    models: provider.models.map(({ slug, name }) => ({ slug, name })),
    customModels: customModelSlugsFromConfig(instanceConfig?.config),
    disabledModels: settings.providerModelPreferences?.[provider.instanceId]?.hiddenModels ?? [],
  };
}

function summarizeConfiguredInstance(
  instanceId: ProviderInstanceId,
  instance: ProviderInstanceConfig,
  settings: ServerSettings,
) {
  const enabled = resolveProviderInstanceEnabled(instance);
  return {
    instanceId,
    driver: instance.driver,
    displayName: instance.displayName ?? null,
    enabled,
    installed: false,
    status: enabled ? ("warning" as const) : ("disabled" as const),
    authStatus: "unknown" as const,
    statusMessage: null,
    models: [],
    customModels: customModelSlugsFromConfig(instance.config),
    disabledModels: settings.providerModelPreferences?.[instanceId]?.hiddenModels ?? [],
  };
}

function updateGrokHomeEnvironment(
  existing: ProviderInstanceEnvironment | undefined,
  homePath: string,
): ProviderInstanceEnvironment | undefined {
  const withoutGrokHome = (existing ?? []).filter((entry) => entry.name !== GROK_HOME_ENV_NAME);
  if (homePath.length === 0) {
    return withoutGrokHome.length > 0 ? withoutGrokHome : undefined;
  }
  return [...withoutGrokHome, { name: GROK_HOME_ENV_NAME, value: homePath, sensitive: false }];
}

export const layer = McpToolAccess.toLayer(ProviderToolkit, {
  provider_sign_in: McpToolAccess.actsAsCaller(({ provider }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "provider_sign_in");
      const signIn = yield* ProviderSignIn.ProviderSignIn;
      return yield* signIn.signIn({ threadId: thread.threadId, provider }).pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: FAILURE_CODES[error.reason],
              message: error.message,
            }),
        ),
      );
    }),
  ),
  t3_provider_list: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      yield* readCaller();
      const registry = yield* ProviderRegistry.ProviderRegistry;
      const settingsService = yield* ServerSettingsService.ServerSettingsService;
      const [providers, settings] = yield* Effect.all([
        registry.getProviders,
        settingsService.getSettings.pipe(Effect.mapError(unavailable)),
      ]);
      const seen = new Set(providers.map((provider) => provider.instanceId));
      const summaries = providers.map((provider) => summarizeProvider(provider, settings));
      for (const [rawId, instance] of Object.entries(settings.providerInstances)) {
        const instanceId = ProviderInstanceId.make(rawId);
        if (seen.has(instanceId)) continue;
        summaries.push(summarizeConfiguredInstance(instanceId, instance, settings));
      }
      return {
        providers: summaries,
        defaultModelSelection: settings.defaultModelSelection,
      };
    }),
  ),
  t3_provider_discover_local_accounts: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      yield* readCaller();
      const settingsService = yield* ServerSettingsService.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const settings = yield* settingsService.getSettings.pipe(Effect.mapError(unavailable));
      const discovered = yield* discoverLocalProviderAccounts(
        input,
        settings.providerInstances,
        config.stateDir,
      );
      return {
        accounts: discovered.accounts.map(({ instanceConfig: _omitted, ...summary }) => summary),
      };
    }),
  ),
  t3_provider_configure: McpToolAccess.writesEnvironment((input, check) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const configure = Effect.gen(function* () {
        yield* check;
        const registry = yield* ProviderRegistry.ProviderRegistry;
        const settingsService = yield* ServerSettingsService.ServerSettingsService;
        const [currentSettings, currentProviders] = yield* Effect.all([
          settingsService.getSettings.pipe(Effect.mapError(unavailable)),
          registry.getProviders,
        ]);
        const existingConfig = Object.hasOwn(currentSettings.providerInstances, input.instanceId)
          ? currentSettings.providerInstances[input.instanceId]
          : undefined;
        const existingProvider = currentProviders.find(
          (provider) => provider.instanceId === input.instanceId,
        );
        const existingDriver = existingConfig?.driver ?? existingProvider?.driver;
        if (
          existingDriver !== undefined &&
          input.driver !== undefined &&
          input.driver !== existingDriver
        ) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Provider instance '${input.instanceId}' already uses driver '${existingDriver}' and cannot switch to '${input.driver}'.`,
          });
        }
        const driver = existingDriver ?? input.driver;
        if (driver === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Pass \`driver\` when creating a new provider instance '${input.instanceId}'.`,
          });
        }

        const nextEnabled =
          input.enabled ??
          (existingConfig !== undefined
            ? resolveProviderInstanceEnabled(existingConfig)
            : (existingProvider?.enabled ?? true));
        if (typeof input.setDefaultModel === "string" && !nextEnabled) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Cannot set defaultModelSelection to a disabled provider instance.",
          });
        }

        const nextConfig: Record<string, unknown> = isRecord(existingConfig?.config)
          ? { ...existingConfig.config }
          : {};
        // Top-level `enabled` is authoritative; a stale `config.enabled: false` would override re-enabling.
        delete nextConfig.enabled;

        if (input.binaryPath !== undefined) {
          const trimmed = input.binaryPath.trim();
          if (trimmed.length === 0) {
            delete nextConfig.binaryPath;
          } else {
            nextConfig.binaryPath = trimmed;
          }
        }

        let nextEnvironment = existingConfig?.environment;
        if (input.homePath !== undefined) {
          const trimmed = input.homePath.trim();
          if (driver === GROK_DRIVER) {
            nextEnvironment = updateGrokHomeEnvironment(nextEnvironment, trimmed);
          } else if (trimmed.length === 0) {
            delete nextConfig.homePath;
          } else {
            nextConfig.homePath = trimmed;
            if (driver === CODEX_DRIVER && nextConfig.setupMode === undefined) {
              nextConfig.setupMode = "existing";
            }
          }
        }

        if (input.customModels !== undefined) {
          nextConfig.customModels = [...new Set(input.customModels)];
        }

        const nextDisplayName =
          input.displayName === undefined
            ? existingConfig?.displayName
            : input.displayName === null
              ? undefined
              : input.displayName;

        const nextInstance: ProviderInstanceConfig = {
          driver,
          enabled: nextEnabled,
          ...(nextDisplayName === undefined ? {} : { displayName: nextDisplayName }),
          ...(existingConfig?.accentColor === undefined
            ? {}
            : { accentColor: existingConfig.accentColor }),
          ...(nextEnvironment === undefined ? {} : { environment: nextEnvironment }),
          ...(Object.keys(nextConfig).length > 0 ? { config: nextConfig } : {}),
        };

        const existingModelPrefs = currentSettings.providerModelPreferences ?? {};
        const existingInstancePrefs = existingModelPrefs[input.instanceId] ?? {
          hiddenModels: [],
          modelOrder: [],
        };
        const patch: ServerSettingsPatch = {
          ...(input.disabledModels === undefined
            ? {}
            : {
                providerModelPreferences: {
                  ...existingModelPrefs,
                  [input.instanceId]: {
                    ...existingInstancePrefs,
                    hiddenModels: [...new Set(input.disabledModels)],
                  },
                },
              }),
          ...(input.setDefaultModel === undefined
            ? {}
            : {
                defaultModelSelection:
                  input.setDefaultModel === null
                    ? null
                    : { instanceId: input.instanceId, model: input.setDefaultModel },
              }),
        };

        const updatedSettings = yield* settingsService
          .updateProviderInstance(
            { operation: "upsert", instanceId: input.instanceId, instance: nextInstance },
            patch,
          )
          .pipe(Effect.mapError(settingsFailure));

        const refreshedProviders = yield* registry
          .refreshInstance(input.instanceId)
          .pipe(
            Effect.catchCause(() =>
              registry.getProviders.pipe(Effect.catchCause(() => Effect.succeed([]))),
            ),
          );
        const refreshed = refreshedProviders.find(
          (provider) => provider.instanceId === input.instanceId,
        );
        const persistedInstance =
          updatedSettings.providerInstances[input.instanceId] ?? nextInstance;
        const summary =
          refreshed === undefined
            ? summarizeConfiguredInstance(input.instanceId, persistedInstance, updatedSettings)
            : summarizeProvider(refreshed, updatedSettings, {
                enabled: resolveProviderInstanceEnabled(persistedInstance),
                displayName: persistedInstance.displayName ?? refreshed.displayName ?? null,
              });

        return {
          provider: summary,
          defaultModelSelection: updatedSettings.defaultModelSelection,
        };
      });
      return yield* scope.thread === undefined
        ? configure
        : executor.withLock(scope.thread.threadId, configure);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ProviderToolkit.tools>);
