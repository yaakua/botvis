import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  isManagedDriverAllowed,
  type DiscoveredLocalProviderAccount,
  type EnvironmentId,
  type ExecutionEnvironmentPlatformOs,
  type ManagedPolicySummary,
  type ServerProvider,
  type ServerSettings,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveProviderSignInCommand } from "@t3tools/shared/providerSignIn";
import { DEFAULT_BOT_THREAD_ID, isDefaultBot, type Bot } from "@t3tools/tasks-contracts/v1";

import {
  getOnboardingProviderState,
  resolveOnboardingProviderInstallCommand,
} from "../../../../apps/web/src/onboarding/providerReadiness.logic.ts";
import {
  isBrokenVersion,
  welcomeAgentState,
} from "../../../../apps/web/src/onboarding/welcomePage.logic.ts";

export type DefaultBotWelcomeMode = "cold-start" | "ready";
export type DefaultBotQuickActionId =
  | "create-bot"
  | "import-projects"
  | "software-settings"
  | "configure-agents";

export const DEFAULT_BOT_QUICK_ACTION_IDS: ReadonlyArray<DefaultBotQuickActionId> = [
  "create-bot",
  "import-projects",
  "software-settings",
  "configure-agents",
];

export const PRIMARY_QUICK_SETUP_DRIVERS = [
  "claudeAgent",
  "codex",
  "opencode",
  "cursor",
  "antigravity",
  "grok",
] as const;

type ComputerSettings = Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;
type InstallableDriver = "claudeAgent" | "codex";

const isInstallableDriver = (driver: string): driver is InstallableDriver =>
  driver === "claudeAgent" || driver === "codex";

export interface DefaultBotThreadMatch {
  readonly isDefault: boolean;
  readonly bot: Bot | null;
}

/**
 * Matches whether an open thread belongs to the built-in default entry bot (`Botvis`).
 * Recognizes `DEFAULT_BOT_THREAD_ID` immediately while the bot list is still loading.
 */
export function resolveDefaultBotForThread(
  threadId: ThreadId,
  bots: ReadonlyArray<Bot>,
  botsLoaded: boolean,
): DefaultBotThreadMatch {
  const matched = bots.find((entry) => entry.threadId === threadId && isDefaultBot(entry)) ?? null;
  if (matched !== null) {
    return { isDefault: true, bot: matched };
  }
  if (!botsLoaded && threadId === DEFAULT_BOT_THREAD_ID) {
    return { isDefault: true, bot: null };
  }
  return { isDefault: false, bot: null };
}

export interface DefaultBotProviderSummary {
  readonly mode: DefaultBotWelcomeMode;
  readonly checking: boolean;
  readonly readyCount: number;
  readonly readyRealCount: number;
  readonly allowedRealProviders: ReadonlyArray<ServerProvider>;
}

/**
 * Computes whether the default entry bot should show cold-start first-agent onboarding
 * or the ready welcome card. Excludes the dev `replay` provider unless it is the only
 * provider available in the environment.
 */
export function summarizeDefaultBotProviders(
  providers: ReadonlyArray<ServerProvider> | null | undefined,
  settings: ComputerSettings | null | undefined,
  managedPolicy: ManagedPolicySummary | undefined = undefined,
): DefaultBotProviderSummary {
  if (providers == null) {
    return {
      mode: "cold-start",
      checking: true,
      readyCount: 0,
      readyRealCount: 0,
      allowedRealProviders: [],
    };
  }
  const allowed = providers.filter((provider) =>
    isManagedDriverAllowed(managedPolicy, provider.driver),
  );
  const allowedRealProviders = allowed.filter((provider) => provider.driver !== "replay");
  const replayProviders = allowed.filter((provider) => provider.driver === "replay");

  let readyRealCount = 0;
  let realChecking = false;
  for (const provider of allowedRealProviders) {
    const state = welcomeAgentState(provider, settings);
    if (state === "ready") readyRealCount += 1;
    if (state === "checking") realChecking = true;
  }

  let readyReplayCount = 0;
  for (const provider of replayProviders) {
    if (getOnboardingProviderState(provider) === "ready") {
      readyReplayCount += 1;
    }
  }

  if (readyRealCount > 0) {
    return {
      mode: "ready",
      checking: false,
      readyCount: readyRealCount,
      readyRealCount,
      allowedRealProviders,
    };
  }

  if (allowedRealProviders.length === 0 && readyReplayCount > 0) {
    return {
      mode: "ready",
      checking: false,
      readyCount: readyReplayCount,
      readyRealCount: 0,
      allowedRealProviders,
    };
  }

  return {
    mode: "cold-start",
    checking: realChecking,
    readyCount: 0,
    readyRealCount: 0,
    allowedRealProviders,
  };
}

export interface QuickSetupProviderCard {
  readonly provider: ServerProvider;
  readonly state: ReturnType<typeof welcomeAgentState>;
  readonly actionKind: "turnOn" | "install" | "signIn" | "settings";
  readonly terminalCommand: string | null;
}

function pickRepresentativeProvider(
  candidates: ReadonlyArray<ServerProvider>,
  settings: ComputerSettings | null | undefined,
): ServerProvider | undefined {
  if (candidates.length === 0) return undefined;
  const score = (provider: ServerProvider) => {
    const state = welcomeAgentState(provider, settings);
    if (state === "ready") return 0;
    if (state === "signIn") return 1;
    if (provider.installed) return 2;
    if (state === "disabled") return 3;
    return 4;
  };
  return [...candidates].toSorted((a, b) => score(a) - score(b))[0];
}

/**
 * Selects the primary coding agents to feature in Botvis's inline cold-start setup panel,
 * paired with their best direct setup action (turn on, inline install/sign-in terminal, or settings).
 */
export function selectQuickSetupProviders(input: {
  readonly providers: ReadonlyArray<ServerProvider> | null | undefined;
  readonly settings: ServerSettings | null | undefined;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
  readonly platformOs: ExecutionEnvironmentPlatformOs;
}): ReadonlyArray<QuickSetupProviderCard> {
  const { providers, settings, managedPolicy, platformOs } = input;
  if (!providers || providers.length === 0) return [];
  const allowedReal = providers.filter(
    (provider) =>
      provider.driver !== "replay" && isManagedDriverAllowed(managedPolicy, provider.driver),
  );
  const picked: ServerProvider[] = [];
  const seenDrivers = new Set<string>();

  for (const driver of PRIMARY_QUICK_SETUP_DRIVERS) {
    const candidate = pickRepresentativeProvider(
      allowedReal.filter((provider) => provider.driver === driver),
      settings,
    );
    if (candidate) {
      picked.push(candidate);
      seenDrivers.add(driver);
    }
  }

  for (const provider of allowedReal) {
    if (seenDrivers.has(provider.driver)) continue;
    const state = welcomeAgentState(provider, settings);
    if (provider.installed && (state === "signIn" || state === "disabled")) {
      picked.push(provider);
      seenDrivers.add(provider.driver);
    }
  }

  return picked.map((provider) => {
    const state = welcomeAgentState(provider, settings);
    if (state === "disabled") {
      return { provider, state, actionKind: "turnOn", terminalCommand: null };
    }
    if (isBrokenVersion(provider)) {
      return { provider, state, actionKind: "settings", terminalCommand: null };
    }
    if (state === "install" && isInstallableDriver(provider.driver)) {
      return {
        provider,
        state,
        actionKind: "install",
        terminalCommand: resolveOnboardingProviderInstallCommand(provider.driver, platformOs),
      };
    }
    if (state === "signIn" && settings) {
      const signInCommand = resolveProviderSignInCommand(provider, settings, platformOs);
      if (signInCommand !== null) {
        return {
          provider,
          state,
          actionKind: "signIn",
          terminalCommand: signInCommand,
        };
      }
    }
    return { provider, state, actionKind: "settings", terminalCommand: null };
  });
}

/**
 * Counts real imported workspace projects on an environment, excluding archived projects
 * and the hidden scratch workspace.
 */
export function countDefaultBotWorkspaceProjects<
  Project extends {
    readonly environmentId: EnvironmentId;
    readonly workspaceRoot: string;
    readonly archivedAt?: string | null | undefined;
  },
>(
  projects: ReadonlyArray<Project>,
  environmentId: EnvironmentId,
  scratchWorkspaceRoot: string | null | undefined,
): number {
  let count = 0;
  for (const project of projects) {
    if (project.environmentId !== environmentId) continue;
    if (project.archivedAt != null) continue;
    if (isScratchProject(project, scratchWorkspaceRoot)) continue;
    count += 1;
  }
  return count;
}

/**
 * Filters discovered local CLI accounts down to unconfigured, policy-allowed entries,
 * deduplicating repeated credentials for the same driver and account email.
 */
export function filterImportableLocalAccounts(
  accounts: ReadonlyArray<DiscoveredLocalProviderAccount>,
  managedPolicy: ManagedPolicySummary | undefined = undefined,
): ReadonlyArray<DiscoveredLocalProviderAccount> {
  const seenKeys = new Set<string>();
  const result: DiscoveredLocalProviderAccount[] = [];
  for (const account of accounts) {
    if (account.alreadyConfigured) continue;
    if (!isManagedDriverAllowed(managedPolicy, account.driver)) continue;
    const dedupeKey = account.accountEmail
      ? `${account.driver}\0email:${account.accountEmail.toLowerCase()}`
      : `${account.driver}\0path:${account.homePath}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    result.push(account);
  }
  return result;
}
