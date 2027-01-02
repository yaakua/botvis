import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import {
  COMPUTER_USE_RPC_METHODS,
  COMPUTER_USE_RPC_NAMESPACE,
  ComputerUseRpcError,
  ComputerUseRpcGroup,
  type ComputerUseSettingsInput,
  type ComputerUseStateSnapshot,
} from "@t3tools/computer-use-contracts/rpc";
import {
  COMPUTER_USE_DEFAULT_FAST_MODEL,
  COMPUTER_USE_DEFAULT_SLOW_MODEL,
} from "@t3tools/computer-use-contracts/settings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ServerConfig } from "../../../../apps/server/src/config.ts";
import {
  defineNamespacedRpcContribution,
  ServerSettingsService,
} from "../../../../apps/server/src/extensionApi.ts";
import {
  BrowserAutomationService,
  type BrowserAutomationServiceShape,
} from "../browser/BrowserAutomationService.ts";
import {
  browserUseSettingsSection,
  readBrowserUseSettings,
} from "../browser/BrowserUseSettings.ts";
import {
  ComputerUseService,
  type ComputerUseServiceShape,
} from "../computerUse/ComputerUseService.ts";
import type { FastModelResolverSettingsInput } from "../computerUse/FastComputerUseModelResolver.ts";
import {
  readSettingsSections,
  updateSettingsSection,
} from "../settings/ComputerUseSettingsFile.ts";

interface RuntimeServices {
  readonly browser: BrowserAutomationServiceShape;
  readonly computerUse: ComputerUseServiceShape;
  readonly settingsPath: string;
  readonly serverSettings: Option.Option<ServerSettingsService["Service"]>;
}

const runtimeServices = Effect.gen(function* () {
  return {
    browser: yield* BrowserAutomationService,
    computerUse: yield* ComputerUseService,
    settingsPath: (yield* ServerConfig).settingsPath,
    serverSettings: yield* Effect.serviceOption(ServerSettingsService),
  } satisfies RuntimeServices;
});

function messageFromDoctor(stdout: string, stderr: string): string | undefined {
  const message = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n").slice(0, 2_000);
  return message || undefined;
}

async function snapshotFor(services: RuntimeServices): Promise<ComputerUseStateSnapshot> {
  const modelContext: FastModelResolverSettingsInput = Option.isSome(services.serverSettings)
    ? await Effect.runPromise(
        services.serverSettings.value.getSettings.pipe(
          Effect.map((s) => ({
            providerInstances: s.providerInstances,
            textGenerators: s.textGenerators,
          })),
          Effect.orElseSucceed(() => ({})),
        ),
      )
    : {};
  const [browser, browserUse, computerUse, codexNative, fastExecution] = await Promise.all([
    services.browser.snapshot(),
    readBrowserUseSettings(services.settingsPath),
    services.computerUse.snapshot(),
    services.computerUse.probeCodexNative(),
    services.computerUse.probeFastExecution(modelContext),
  ]);
  const redactedSettings: ComputerUseSettingsInput = {
    ...computerUse.settings,
    fastExecution: {
      ...computerUse.settings.fastExecution,
      customApiKey: "",
      hasCustomApiKey: Boolean(computerUse.settings.fastExecution.customApiKey.trim()),
    },
  };
  return {
    browser: {
      status: browser.status,
      alwaysUseChrome: browserUse.browserForAgents === "chrome",
      browserForAgents: browserUse.browserForAgents,
      profilePath: browser.profilePath,
      installed: browser.installed,
      ...(browser.launchError ? { launchError: browser.launchError } : {}),
      ...(browser.browserName ? { browserName: browser.browserName } : {}),
      ...(browser.currentUrl ? { currentUrl: browser.currentUrl } : {}),
      ...(browser.currentTitle ? { currentTitle: browser.currentTitle } : {}),
    },
    computerUse: {
      status: computerUse.status,
      managed: true,
      command: computerUse.command,
      args: computerUse.args,
      mode: computerUse.settings.mode,
      actionApproval: computerUse.settings.requireActionApproval,
      settings: redactedSettings,
      tools: computerUse.tools,
      missingRequiredTools: computerUse.missingRequiredTools,
      ...(computerUse.lastError ? { lastError: computerUse.lastError } : {}),
      ...(computerUse.doctor
        ? {
            doctorStatus: computerUse.doctor.status,
            checkedAt: computerUse.doctor.checkedAt,
            ...(messageFromDoctor(computerUse.doctor.stdout, computerUse.doctor.stderr)
              ? {
                  doctorMessage: messageFromDoctor(
                    computerUse.doctor.stdout,
                    computerUse.doctor.stderr,
                  ),
                }
              : {}),
          }
        : {}),
      codexNative,
      fastExecution,
    },
  };
}

function readPreviousFastExecution(rawSection: unknown): Record<string, unknown> | undefined {
  if (rawSection === null || typeof rawSection !== "object" || Array.isArray(rawSection)) {
    return undefined;
  }
  const fast = (rawSection as Record<string, unknown>).fastExecution;
  if (fast === null || typeof fast !== "object" || Array.isArray(fast)) {
    return undefined;
  }
  return fast as Record<string, unknown>;
}

function normalizeComputerUseSettings(
  settings: ComputerUseSettingsInput,
  previousSection?: unknown,
): Record<string, unknown> {
  const binaryPath = settings.binaryPath.trim();
  if (!binaryPath) throw new Error("Computer Use backend command is required.");
  const previousFast = readPreviousFastExecution(previousSection);
  const previousCustomKey =
    typeof previousFast?.customApiKey === "string" ? previousFast.customApiKey : "";
  const incomingFast = settings.fastExecution;
  let fastExecution: Record<string, unknown> | undefined;
  if (incomingFast) {
    const trimmedKey = incomingFast.customApiKey.trim();
    const nextCustomApiKey =
      incomingFast.clearCustomApiKey === true ? "" : trimmedKey ? trimmedKey : previousCustomKey;
    fastExecution = {
      enabled: incomingFast.enabled,
      modelMode: incomingFast.modelMode,
      defaultFastModel: incomingFast.defaultFastModel.trim() || COMPUTER_USE_DEFAULT_FAST_MODEL,
      defaultSlowModel: incomingFast.defaultSlowModel.trim() || COMPUTER_USE_DEFAULT_SLOW_MODEL,
      customBaseUrl: incomingFast.customBaseUrl.trim(),
      customApiKey: nextCustomApiKey,
      customTransport: incomingFast.customTransport,
    };
  } else if (previousFast) {
    fastExecution = previousFast;
  }
  return {
    enabled: settings.enabled,
    mode: settings.mode,
    binaryPath,
    mcpArgs: settings.mcpArgs.map((arg) => arg.trim()).filter(Boolean),
    requireActionApproval: settings.requireActionApproval,
    allowCoordinateFallback: settings.allowCoordinateFallback,
    allowedApps: [...new Set(settings.allowedApps.map((app) => app.trim()).filter(Boolean))],
    preferCodexNative: settings.preferCodexNative ?? true,
    ...(fastExecution ? { fastExecution } : {}),
  };
}

const rpcError = (cause: unknown) =>
  new ComputerUseRpcError({
    message: cause instanceof Error ? cause.message : String(cause),
  });

const runtimeAction = Effect.fn("ComputerUseRpc.runtimeAction")(function* (
  action: (services: RuntimeServices) => Promise<unknown>,
) {
  const services = yield* runtimeServices;
  yield* Effect.tryPromise({ try: () => action(services), catch: rpcError });
  return yield* Effect.tryPromise({ try: () => snapshotFor(services), catch: rpcError });
});

export const COMPUTER_USE_RPC_CONTRIBUTION = defineNamespacedRpcContribution({
  id: "computer-use-rpc-v1",
  ownerId: "upcomputer.computer-use",
  version: 1,
  namespace: COMPUTER_USE_RPC_NAMESPACE,
  group: ComputerUseRpcGroup,
  // Reading the state is a read; everything that starts, stops or saves operates.
  requiredScopes: {
    [COMPUTER_USE_RPC_METHODS.snapshot]: AuthOrchestrationReadScope,
    [COMPUTER_USE_RPC_METHODS.openBrowser]: AuthOrchestrationOperateScope,
    [COMPUTER_USE_RPC_METHODS.closeBrowser]: AuthOrchestrationOperateScope,
    [COMPUTER_USE_RPC_METHODS.clearBrowserProfile]: AuthOrchestrationOperateScope,
    [COMPUTER_USE_RPC_METHODS.updateBrowserSettings]: AuthOrchestrationOperateScope,
    [COMPUTER_USE_RPC_METHODS.startComputerUse]: AuthOrchestrationOperateScope,
    [COMPUTER_USE_RPC_METHODS.stopComputerUse]: AuthOrchestrationOperateScope,
    [COMPUTER_USE_RPC_METHODS.doctorComputerUse]: AuthOrchestrationOperateScope,
    [COMPUTER_USE_RPC_METHODS.refreshComputerUseTools]: AuthOrchestrationOperateScope,
    [COMPUTER_USE_RPC_METHODS.updateComputerUseSettings]: AuthOrchestrationOperateScope,
  },
  handlers: () =>
    ComputerUseRpcGroup.toLayer(
      ComputerUseRpcGroup.of({
        [COMPUTER_USE_RPC_METHODS.snapshot]: () => runtimeAction(async () => undefined),
        [COMPUTER_USE_RPC_METHODS.openBrowser]: ({ url }) =>
          runtimeAction((services) =>
            services.browser.openLoginWindow(url === undefined ? {} : { url }),
          ),
        [COMPUTER_USE_RPC_METHODS.closeBrowser]: () =>
          runtimeAction((services) => services.browser.closeBrowser()),
        [COMPUTER_USE_RPC_METHODS.clearBrowserProfile]: () =>
          runtimeAction((services) => services.browser.clearProfileData()),
        [COMPUTER_USE_RPC_METHODS.updateBrowserSettings]: ({ alwaysUseChrome, browserForAgents }) =>
          runtimeAction(async (services) => {
            const choice = browserForAgents ?? (alwaysUseChrome ? "chrome" : "builtin");
            await updateSettingsSection(
              services.settingsPath,
              "browser",
              browserUseSettingsSection(choice),
            );
          }),
        [COMPUTER_USE_RPC_METHODS.startComputerUse]: () =>
          runtimeAction((services) => services.computerUse.restart()),
        [COMPUTER_USE_RPC_METHODS.stopComputerUse]: () =>
          runtimeAction((services) => services.computerUse.stop()),
        [COMPUTER_USE_RPC_METHODS.doctorComputerUse]: () =>
          runtimeAction((services) => services.computerUse.doctor()),
        [COMPUTER_USE_RPC_METHODS.refreshComputerUseTools]: () =>
          runtimeAction((services) => services.computerUse.refreshTools()),
        [COMPUTER_USE_RPC_METHODS.updateComputerUseSettings]: ({ settings }) =>
          runtimeAction(async (services) => {
            const { computerUse: previousSection } = await readSettingsSections(
              services.settingsPath,
            );
            const normalizedSettings = normalizeComputerUseSettings(settings, previousSection);
            await updateSettingsSection(services.settingsPath, "computerUse", normalizedSettings);
            if (!normalizedSettings.enabled) await services.computerUse.stop();
          }),
      }),
    ),
});
