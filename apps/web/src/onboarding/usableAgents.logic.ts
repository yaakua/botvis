import {
  isManagedDriverAllowed,
  type ManagedPolicySummary,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";

import { getOnboardingProviderState } from "./providerReadiness.logic";
import { welcomeAgentState } from "./welcomePage.logic";

type ComputerSettings = Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;

export interface AgentReadinessSummary {
  readonly checking: boolean;
  readonly hasUsableAgent: boolean;
  readonly readyCount: number;
  readonly allowedRealProviders: ReadonlyArray<ServerProvider>;
  readonly needsSignIn: ReadonlyArray<ServerProvider>;
  readonly missingCli: ReadonlyArray<ServerProvider>;
  readonly disabled: ReadonlyArray<ServerProvider>;
  readonly attention: ReadonlyArray<ServerProvider>;
}

/**
 * Classifies an environment's providers so onboarding and zero-usable-agent prompts know
 * whether any coding agent is actually ready to run and what concrete actions fix the rest.
 */
export function analyzeAgentReadiness(input: {
  readonly providers: ReadonlyArray<ServerProvider> | null | undefined;
  readonly settings: ComputerSettings | null | undefined;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
}): AgentReadinessSummary {
  const { providers, settings, managedPolicy } = input;
  if (providers == null) {
    return {
      checking: true,
      hasUsableAgent: false,
      readyCount: 0,
      allowedRealProviders: [],
      needsSignIn: [],
      missingCli: [],
      disabled: [],
      attention: [],
    };
  }

  const allowed = providers.filter((provider) =>
    isManagedDriverAllowed(managedPolicy, provider.driver),
  );
  const allowedRealProviders = allowed.filter((provider) => provider.driver !== "replay");
  const replayProviders = allowed.filter((provider) => provider.driver === "replay");

  let readyRealCount = 0;
  let realChecking = false;
  const needsSignIn: ServerProvider[] = [];
  const missingCli: ServerProvider[] = [];
  const disabled: ServerProvider[] = [];
  const attention: ServerProvider[] = [];

  for (const provider of allowedRealProviders) {
    const state = welcomeAgentState(provider, settings);
    if (state === "ready") {
      readyRealCount += 1;
      continue;
    }
    if (state === "checking") {
      realChecking = true;
      continue;
    }
    if (state === "signIn") {
      needsSignIn.push(provider);
      continue;
    }
    if (state === "install") {
      missingCli.push(provider);
      continue;
    }
    if (state === "disabled") {
      disabled.push(provider);
      continue;
    }
    attention.push(provider);
  }

  let readyReplayCount = 0;
  for (const provider of replayProviders) {
    if (getOnboardingProviderState(provider) === "ready") {
      readyReplayCount += 1;
    }
  }

  const hasUsableAgent =
    readyRealCount > 0 || (allowedRealProviders.length === 0 && readyReplayCount > 0);

  return {
    checking: !hasUsableAgent && realChecking,
    hasUsableAgent,
    readyCount: readyRealCount > 0 ? readyRealCount : readyReplayCount,
    allowedRealProviders,
    needsSignIn,
    missingCli,
    disabled,
    attention,
  };
}

const EXCLUDED_PROMPT_ROUTE_PREFIXES = [
  "/settings/providers",
  "/welcome",
  "/pair",
  "/connect-agent",
  "/approve-agent",
] as const;

export function isAgentSetupPromptSuppressedRoute(pathname: string): boolean {
  return EXCLUDED_PROMPT_ROUTE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * Decides whether the global zero-usable-agent setup guide should open.
 * Fires on first launch AND every subsequent launch whenever no usable agent exists,
 * once initial provider checks settle (or hit the wait ceiling), unless the user is
 * already on an agent setup route or explicitly dismissed it for this session.
 */
export function shouldPromptAgentSetup(input: {
  readonly enabled: boolean;
  readonly hostedStatic: boolean;
  readonly pathname: string;
  readonly providersLoaded: boolean;
  readonly checking: boolean;
  readonly waitOver: boolean;
  readonly hasUsableAgent: boolean;
  readonly dismissedForSession: boolean;
  readonly blockingOverlayOpen?: boolean;
}): boolean {
  if (
    !input.enabled ||
    input.hostedStatic ||
    input.dismissedForSession ||
    input.hasUsableAgent ||
    input.blockingOverlayOpen === true ||
    isAgentSetupPromptSuppressedRoute(input.pathname)
  ) {
    return false;
  }
  if (!input.providersLoaded) {
    return false;
  }
  if (input.checking && !input.waitOver) {
    return false;
  }
  return true;
}
