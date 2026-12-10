import {
  defaultInstanceIdForDriver,
  type ExecutionEnvironmentPlatformOs,
  type ProviderDriverKind,
  type ProviderInstallState,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveProviderSignInCommand } from "@t3tools/shared/providerSignIn";

import { resolveOnboardingProviderInstallCommand } from "../../onboarding/providerReadiness.logic";
import { isProviderSettingsUpdateCandidate } from "../ProviderUpdateLaunchNotification.logic";
import { isManagedOpenCodeBinaryPath } from "./providerStatus";

export type ProviderCliActionKind =
  | "install_managed"
  | "install_terminal"
  | "update_managed"
  | "update_cli"
  | "sign_in_oauth"
  | "sign_in_terminal";

export interface ProviderCliAction {
  readonly kind: ProviderCliActionKind;
  readonly command?: string | undefined;
  readonly targetVersion?: string | undefined;
}

/**
 * Whether Botvis's server can download and manage the underlying CLI binary for this instance
 * through `provider.install.*` RPCs.
 */
export function supportsManagedCliInstall(input: {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly binaryPath: string;
}): boolean {
  const trimmed = input.binaryPath.trim();
  if (input.driver === "codex") {
    return trimmed === "" || trimmed === "codex";
  }
  if (input.driver === "antigravity") {
    return trimmed === "";
  }
  if (input.driver === "opencode") {
    return (
      input.instanceId === defaultInstanceIdForDriver(input.driver) &&
      (trimmed === "" || trimmed === "opencode" || isManagedOpenCodeBinaryPath(trimmed))
    );
  }
  return false;
}

/**
 * Returns the shell install command for drivers that install via an official terminal installer.
 */
export function resolveCliInstallCommand(
  driver: ProviderDriverKind,
  platformOs: ExecutionEnvironmentPlatformOs,
): string | null {
  if (driver === "claudeAgent") {
    return resolveOnboardingProviderInstallCommand("claudeAgent", platformOs);
  }
  if (driver === "codex") {
    return resolveOnboardingProviderInstallCommand("codex", platformOs);
  }
  return null;
}

/**
 * Whether a Botvis-managed runtime has a newer release ready to install.
 */
export function hasManagedCliUpdate(
  installation: ProviderInstallState | null | undefined,
): boolean {
  return (
    installation !== null &&
    installation !== undefined &&
    installation.source !== "local" &&
    installation.installedVersion !== null &&
    installation.version !== null &&
    installation.version !== installation.installedVersion
  );
}

export type CategoryCliBarAction =
  | "managed_install"
  | "managed_update"
  | "terminal_install"
  | "run_update"
  | null;

/**
 * Resolves the single action button (if any) to display in the provider category CLI status bar.
 * Never prompts to install when the CLI is already installed; only surfaces an update action when
 * a newer version is available or a managed install/update is currently in progress.
 */
export function resolveCategoryCliBarAction(input: {
  readonly installed: boolean;
  readonly managedSupported: boolean;
  readonly managedUpdateAvailable: boolean;
  readonly installActive: boolean;
  readonly hasNativeInstallCommand: boolean;
  readonly hasRunUpdate: boolean;
}): CategoryCliBarAction {
  if (input.managedSupported) {
    if (!input.installed) {
      return "managed_install";
    }
    if (input.managedUpdateAvailable || input.installActive) {
      return "managed_update";
    }
    return input.hasRunUpdate ? "run_update" : null;
  }

  if (!input.installed) {
    return input.hasNativeInstallCommand ? "terminal_install" : null;
  }

  return input.hasRunUpdate ? "run_update" : null;
}

/**
 * Whether a managed install operation is currently downloading, extracting, or verifying.
 */
export function isManagedCliInstallActive(
  installation: ProviderInstallState | null | undefined,
): boolean {
  return (
    installation?.phase === "downloading" ||
    installation?.phase === "extracting" ||
    installation?.phase === "verifying"
  );
}

/**
 * Resolves the highest-priority actionable CLI or account remediation for a provider instance.
 * Missing CLI takes priority over sign-in (you cannot sign in without the CLI), followed by
 * sign-in when unauthenticated, then CLI updates when available.
 */
export function resolveProviderCliAction(input: {
  readonly provider: ServerProvider | undefined;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly binaryPath: string;
  readonly enabled: boolean;
  readonly settings: ServerSettings;
  readonly platformOs: ExecutionEnvironmentPlatformOs;
  readonly installation?: ProviderInstallState | null | undefined;
}): ProviderCliAction | null {
  const { provider, instanceId, driver, binaryPath, enabled, settings, platformOs, installation } =
    input;
  if (!enabled || provider === undefined || provider.statusPending === true) {
    return null;
  }

  const managedSupported = supportsManagedCliInstall({ driver, instanceId, binaryPath });

  if (!provider.installed) {
    if (managedSupported) {
      return { kind: "install_managed" };
    }
    const installCommand = resolveCliInstallCommand(driver, platformOs);
    if (installCommand !== null) {
      return { kind: "install_terminal", command: installCommand };
    }
    return null;
  }

  const isAntigravityAwaitingOAuth =
    provider.driver === "antigravity" &&
    provider.auth.status === "unknown" &&
    provider.status !== "ready" &&
    (provider.auth.type === undefined ||
      provider.auth.type === "oauth-personal" ||
      provider.auth.type === "oauth-business");

  if (provider.auth.status === "unauthenticated" || isAntigravityAwaitingOAuth) {
    if (provider.setup?.canAuthenticate) {
      return { kind: "sign_in_oauth" };
    }
    const signInCommand = resolveProviderSignInCommand(provider, settings, platformOs);
    if (signInCommand !== null) {
      return { kind: "sign_in_terminal", command: signInCommand };
    }
  }

  if (managedSupported && hasManagedCliUpdate(installation)) {
    return {
      kind: "update_managed",
      targetVersion: installation?.version ?? undefined,
    };
  }

  if (isProviderSettingsUpdateCandidate(provider)) {
    return {
      kind: "update_cli",
      targetVersion:
        provider.compatibilityAdvisory?.recommendedVersion ??
        provider.versionAdvisory?.latestVersion ??
        undefined,
    };
  }

  return null;
}

/**
 * Summarizes the top-level CLI/auth action for a provider driver group in the overview list.
 */
export function resolveProviderGroupCliAction(input: {
  readonly driver: ProviderDriverKind;
  readonly items: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly binaryPath: string;
    readonly enabled: boolean;
    readonly liveProvider: ServerProvider | undefined;
  }>;
  readonly settings: ServerSettings;
  readonly platformOs: ExecutionEnvironmentPlatformOs;
}): {
  readonly action: ProviderCliAction;
  readonly targetInstanceId: ProviderInstanceId;
} | null {
  const enabledItems = input.items.filter((item) => item.enabled);
  if (enabledItems.length === 0) return null;

  // Priority: missing CLI first, then auth needed when none are signed in, then updates.
  const anyInstalled = enabledItems.some((item) => item.liveProvider?.installed === true);
  const anyAuthenticated = enabledItems.some(
    (item) => item.liveProvider?.auth.status === "authenticated",
  );

  if (!anyInstalled) {
    for (const item of enabledItems) {
      const action = resolveProviderCliAction({
        provider: item.liveProvider,
        instanceId: item.instanceId,
        driver: input.driver,
        binaryPath: item.binaryPath,
        enabled: item.enabled,
        settings: input.settings,
        platformOs: input.platformOs,
      });
      if (action?.kind === "install_managed" || action?.kind === "install_terminal") {
        return { action, targetInstanceId: item.instanceId };
      }
    }
  }

  if (anyInstalled && !anyAuthenticated) {
    for (const item of enabledItems) {
      const action = resolveProviderCliAction({
        provider: item.liveProvider,
        instanceId: item.instanceId,
        driver: input.driver,
        binaryPath: item.binaryPath,
        enabled: item.enabled,
        settings: input.settings,
        platformOs: input.platformOs,
      });
      if (action?.kind === "sign_in_oauth" || action?.kind === "sign_in_terminal") {
        return { action, targetInstanceId: item.instanceId };
      }
    }
  }

  for (const item of enabledItems) {
    const action = resolveProviderCliAction({
      provider: item.liveProvider,
      instanceId: item.instanceId,
      driver: input.driver,
      binaryPath: item.binaryPath,
      enabled: item.enabled,
      settings: input.settings,
      platformOs: input.platformOs,
    });
    if (action?.kind === "update_cli" || action?.kind === "update_managed") {
      return { action, targetInstanceId: item.instanceId };
    }
  }

  return null;
}
