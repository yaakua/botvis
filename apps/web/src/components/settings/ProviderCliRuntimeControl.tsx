import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  ThreadId,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstallState,
  type ProviderInstanceId,
  type ServerConfig,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveProviderSignInCommand } from "@t3tools/shared/providerSignIn";
import { useAtomValue } from "@effect/atom-react";
import {
  CheckCircle2Icon,
  CopyIcon,
  DownloadIcon,
  LogInIcon,
  RefreshCwIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { m as resolveMessage } from "~/i18n/messages";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { useThreadRunningTerminalIds } from "../../state/terminalSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import { SetupTerminal } from "../onboarding/SetupTerminal";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import {
  hasManagedCliUpdate,
  isManagedCliInstallActive,
  resolveCategoryCliBarAction,
  resolveCliInstallCommand,
  supportsManagedCliInstall,
} from "./providerCliRuntime.logic";
import { getProviderVersionLabel } from "./providerStatus";

const SETTINGS_CLI_TERMINAL_THREAD_ID = ThreadId.make("settings-provider-cli-setup");

interface CliTerminalSession {
  readonly command: string;
  readonly kind: "install" | "signIn";
  readonly label: string;
}

function formatInstallProgressLabel(
  installation: ProviderInstallState,
  gt: ReturnType<typeof useGT>,
): string {
  if (installation.phase === "downloading") {
    if (installation.totalBytes !== null && installation.totalBytes > 0) {
      const percent = Math.min(
        100,
        Math.round((installation.downloadedBytes / installation.totalBytes) * 100),
      );
      return gt("Downloading {percent}%", { percent });
    }
    return gt("Downloading {downloaded} MB", {
      downloaded: (installation.downloadedBytes / 1_000_000).toFixed(1),
    });
  }
  if (installation.phase === "extracting") return gt("Extracting…");
  if (installation.phase === "verifying") return gt("Verifying…");
  return gt("Installing…");
}

/**
 * Embedded PTY terminal used inside Provider Settings to install a CLI or sign in / re-login
 * using the instance's own environment (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, managed PATH).
 */
export function ProviderInlineSetupTerminal({
  environmentId,
  instanceId,
  driver,
  providerLabel,
  serverConfig,
  command,
  kind,
  onCommandFinished,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly providerLabel: string;
  readonly serverConfig: Omit<ServerConfig, "providers">;
  readonly command: string;
  readonly kind: "install" | "signIn";
  readonly onCommandFinished: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const openTerminal = useAtomCommand(terminalEnvironment.open, { reportFailure: false });
  const writeTerminal = useAtomCommand(terminalEnvironment.write, { reportFailure: false });
  const closeTerminal = useAtomCommand(terminalEnvironment.close, { reportFailure: false });
  const setupQueueRef = useRef(Promise.resolve());
  const setupGenerationRef = useRef(0);
  const activeSetupGenerationRef = useRef<number | null>(null);
  const [terminalId] = useState(() => `settings-cli-${driver}-${randomUUID()}`);
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [setupState, setSetupState] = useState<
    "preparing" | "ready" | "openFailed" | "writeFailed"
  >("preparing");
  const terminalReady = setupState === "ready" || setupState === "writeFailed";
  const commandRunning = useThreadRunningTerminalIds({
    environmentId,
    threadId: SETTINGS_CLI_TERMINAL_THREAD_ID,
  }).includes(terminalId);
  const commandStartedRef = useRef(false);
  const handleCommandFinished = useEffectEvent(onCommandFinished);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes provider status once the interactive setup command finishes in the PTY
  useEffect(() => {
    if (commandRunning) {
      commandStartedRef.current = true;
    } else if (commandStartedRef.current) {
      commandStartedRef.current = false;
      handleCommandFinished();
    }
  }, [commandRunning]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the setup PTY, pre-types the install/sign-in command, and closes it on unmount
  useEffect(() => {
    const generation = setupGenerationRef.current + 1;
    setupGenerationRef.current = generation;
    activeSetupGenerationRef.current = generation;
    // oxlint-disable-next-line react/set-state-in-effect -- resets terminal preparation state when reopening or retrying a setup command
    setSetupState("preparing");

    setupQueueRef.current = setupQueueRef.current.then(async () => {
      if (activeSetupGenerationRef.current !== generation) return;
      if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
        setSetupState("openFailed");
        return;
      }
      const opened = await openTerminal({
        environmentId,
        input: {
          threadId: SETTINGS_CLI_TERMINAL_THREAD_ID,
          terminalId,
          cwd: serverConfig.cwd,
          providerInstanceId: instanceId,
        },
      });
      if (opened._tag !== "Success") {
        if (activeSetupGenerationRef.current === generation) setSetupState("openFailed");
        return;
      }
      if (activeSetupGenerationRef.current !== generation) return;
      if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
        setSetupState("writeFailed");
        return;
      }
      const wrote = await writeTerminal({
        environmentId,
        input: { threadId: SETTINGS_CLI_TERMINAL_THREAD_ID, terminalId, data: command },
      });
      if (activeSetupGenerationRef.current !== generation) return;
      setSetupState(wrote._tag === "Success" ? "ready" : "writeFailed");
    });

    return () => {
      if (activeSetupGenerationRef.current === generation) {
        activeSetupGenerationRef.current = null;
      }
      setupQueueRef.current = setupQueueRef.current.then(async () => {
        if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
        await closeTerminal({
          environmentId,
          input: { threadId: SETTINGS_CLI_TERMINAL_THREAD_ID, terminalId, deleteHistory: true },
        });
      });
    };
  }, [
    closeTerminal,
    command,
    environmentId,
    instanceId,
    openTerminal,
    serverConfig.cwd,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- setupAttempt triggers a fresh PTY retry
    setupAttempt,
    terminalId,
    writeTerminal,
  ]);

  const statusText =
    setupState === "preparing"
      ? gt("Opening terminal for {agent}…", { agent: providerLabel })
      : setupState === "openFailed"
        ? gt("Could not open terminal for {agent}.", { agent: providerLabel })
        : setupState === "writeFailed"
          ? gt("Run `{command}` below, then click Refresh status.", { command })
          : kind === "install"
            ? gt("Press Enter to install {agent} CLI, then wait for completion.", {
                agent: providerLabel,
              })
            : gt("Press Enter to sign in to {agent}.", { agent: providerLabel });

  return (
    <SetupTerminal
      session={{
        environmentId,
        threadId: SETTINGS_CLI_TERMINAL_THREAD_ID,
        terminalId,
        cwd: serverConfig.cwd,
        providerInstanceId: instanceId,
        label:
          kind === "install"
            ? gt("Install {agent}", { agent: providerLabel })
            : gt("Sign in to {agent}", { agent: providerLabel }),
        keybindings: serverConfig.keybindings,
      }}
      status={statusText}
      actions={
        <>
          {setupState === "openFailed" ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => setSetupAttempt((attempt) => attempt + 1)}
            >
              <T>Retry</T>
            </Button>
          ) : (
            <Button size="xs" variant="ghost-muted" onClick={onCommandFinished}>
              <T>Refresh status</T>
            </Button>
          )}
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Close terminal")}
            onClick={onClose}
          >
            <XIcon aria-hidden />
          </Button>
        </>
      }
      showTerminal={terminalReady}
      onSessionExited={onCommandFinished}
      autoFocus={false}
    />
  );
}

/**
 * Compact one-click managed CLI install/update button for provider overview & category rows.
 */
export function ManagedCliQuickInstallButton({
  environmentId,
  instanceId,
  providerLabel,
  mode,
  disabled = false,
  onSuccess,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly providerLabel: string;
  readonly mode: "install" | "update";
  readonly disabled?: boolean;
  readonly onSuccess?: () => void;
}) {
  const gt = useGT();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const target = { environmentId, input: { instanceId } };
  const installQuery = useEnvironmentQuery(
    serverEnvironment.providerInstallState(target),
    useMessages(),
  );
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, {
    reportFailure: false,
    reportDefect: false,
  });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [starting, setStarting] = useState(false);
  const installation = installQuery.data;
  const active = isManagedCliInstallActive(installation);
  const prevPhaseRef = useRef<ProviderInstallState["phase"] | undefined>(undefined);
  const notifySuccess = useEffectEvent(() => {
    void refreshProviders({ environmentId, input: { instanceId } });
    onSuccess?.();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes provider status when a managed download finishes
  useEffect(() => {
    const prev = prevPhaseRef.current;
    const current = installation?.phase;
    prevPhaseRef.current = current;
    if (
      (prev === "downloading" || prev === "extracting" || prev === "verifying") &&
      current === "succeeded"
    ) {
      notifySuccess();
    }
  }, [installation?.phase]);

  const handleClick = async () => {
    if (starting || active || disabled || !canManageProviders) return;
    setStarting(true);
    const settled = await settlePromise(() => startInstall(target));
    setStarting(false);
    if (settled._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt("Could not start {provider} CLI install", { provider: providerLabel }),
      });
      return;
    }
    const result = settled.value;
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Could not start {provider} CLI install", { provider: providerLabel }),
        description:
          failure instanceof Error
            ? (thrownErrorMessage(failure, resolveMessage) ?? failure.message)
            : gt("Try again from provider settings."),
      });
    }
  };

  return (
    <Button
      type="button"
      size="xs"
      variant={mode === "install" ? "outline" : "ghost-muted"}
      disabled={disabled || !canManageProviders || starting || active}
      aria-busy={starting || active}
      onClick={(event) => {
        event.stopPropagation();
        void handleClick();
      }}
    >
      {starting || active ? (
        <>
          <Spinner size="sm" />
          <span>
            {active && installation
              ? formatInstallProgressLabel(installation, gt)
              : gt("Starting…")}
          </span>
        </>
      ) : (
        <>
          <DownloadIcon aria-hidden className="size-3.5" />
          <span>{mode === "install" ? gt("Install CLI") : gt("Update CLI")}</span>
        </>
      )}
    </Button>
  );
}

/**
 * Full CLI Runtime & Account Sign-In control shown inside a provider's Account & Authentication
 * subpage (and optionally category header) so users can always install/update the underlying CLI
 * or re-authenticate CLI accounts directly in-app.
 */
export function ProviderCliSetupSection({
  environmentId,
  instanceId,
  driver,
  providerLabel,
  provider,
  binaryPath,
  settings,
  readOnly,
  onRunUpdate,
  isUpdating = false,
  showSignInRow = true,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly providerLabel: string;
  readonly provider: ServerProvider | undefined;
  readonly binaryPath: string;
  readonly settings: ServerSettings;
  readonly readOnly: boolean;
  readonly onRunUpdate?: (() => void) | undefined;
  readonly isUpdating?: boolean;
  readonly showSignInRow?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const managedSupported = supportsManagedCliInstall({ driver, instanceId, binaryPath });
  const target = { environmentId, input: { instanceId } };
  const installQuery = useEnvironmentQuery(
    managedSupported ? serverEnvironment.providerInstallState(target) : null,
    messages,
  );
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, {
    reportFailure: false,
    reportDefect: false,
  });
  const cancelInstall = useAtomCommand(serverEnvironment.cancelProviderInstall, {
    reportFailure: false,
    reportDefect: false,
  });
  const { copyToClipboard } = useCopyToClipboard<string>();

  const [pendingAction, setPendingAction] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [terminalSession, setTerminalSession] = useState<CliTerminalSession | null>(null);

  const platformOs = serverConfig?.environment.platform.os ?? "darwin";
  const installation = managedSupported ? installQuery.data : null;
  const installActive = isManagedCliInstallActive(installation);
  const managedUpdateAvailable = managedSupported && hasManagedCliUpdate(installation);
  const installed =
    provider?.installed === true || (managedSupported && installation?.installedVersion != null);
  const nativeInstallCommand = resolveCliInstallCommand(driver, platformOs);
  const signInCommand =
    provider && showSignInRow ? resolveProviderSignInCommand(provider, settings, platformOs) : null;
  const isUnauthenticated = provider?.auth.status === "unauthenticated";
  const isAuthenticated = provider?.auth.status === "authenticated";

  const prevPhaseRef = useRef<ProviderInstallState["phase"] | undefined>(undefined);
  const handleInstallCompleted = useEffectEvent(() => {
    void refreshProviders({ environmentId, input: { instanceId } });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes provider status once a managed download finishes
  useEffect(() => {
    const prev = prevPhaseRef.current;
    const current = installation?.phase;
    prevPhaseRef.current = current;
    if (
      (prev === "downloading" || prev === "extracting" || prev === "verifying") &&
      current === "succeeded"
    ) {
      handleInstallCompleted();
    }
  }, [installation?.phase]);

  async function runManagedCommand<A, E>(request: () => Promise<AtomCommandResult<A, E>>) {
    if (pendingAction || readOnly || !canManageProviders) return;
    setPendingAction(true);
    setInstallError(null);
    const settled = await settlePromise(request);
    setPendingAction(false);
    if (settled._tag === "Failure") {
      setInstallError(gt("Could not update the CLI runtime. Try again."));
      return;
    }
    const result = settled.value;
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setInstallError(
        failure instanceof Error
          ? (thrownErrorMessage(failure, resolveMessage) ?? failure.message)
          : gt("Could not update the CLI runtime. Try again."),
      );
    }
  }

  const showRuntimeRow =
    managedSupported || !installed || onRunUpdate !== undefined || nativeInstallCommand !== null;
  const showCliSignInRow = showSignInRow && signInCommand !== null;

  if (!showRuntimeRow && !showCliSignInRow) {
    return null;
  }

  const versionLabel = getProviderVersionLabel(
    provider?.version ?? installation?.installedVersion ?? null,
  );
  const runtimeDescription =
    installActive && installation
      ? formatInstallProgressLabel(installation, gt)
      : installed
        ? managedUpdateAvailable && installation?.version
          ? gt("Version {current} installed · {latest} available.", {
              current: versionLabel ?? installation.installedVersion ?? "",
              latest: getProviderVersionLabel(installation.version) ?? installation.version,
            })
          : installation?.source === "managed"
            ? gt("Managed by Botvis ({version}).", {
                version: versionLabel ?? gt("installed"),
              })
            : gt("Detected CLI runtime ({version}).", {
                version: versionLabel ?? gt("installed"),
              })
        : managedSupported
          ? gt(
              "Download and manage the {provider} CLI directly inside Botvis so all local accounts work without manual PATH setup.",
              { provider: providerLabel },
            )
          : nativeInstallCommand
            ? gt("Install the {provider} CLI in a terminal, then refresh status.", {
                provider: providerLabel,
              })
            : gt("CLI runtime not detected on this device.");

  const downloadPercent =
    installation?.phase === "downloading" &&
    installation.totalBytes !== null &&
    installation.totalBytes > 0
      ? Math.min(100, Math.round((installation.downloadedBytes / installation.totalBytes) * 100))
      : null;

  return (
    <>
      {showRuntimeRow ? (
        <SettingsRow
          title={gt("CLI runtime")}
          description={runtimeDescription}
          status={
            <div className="space-y-1.5">
              {downloadPercent !== null ? (
                <div className="h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary transition-[width] duration-200"
                    style={{ width: `${downloadPercent}%` }}
                  />
                </div>
              ) : null}
              {!installActive && installation?.phase === "failed" && installation.message ? (
                <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
                  {installation.message}
                </p>
              ) : null}
              {installError ? (
                <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
                  {installError}
                </p>
              ) : null}
            </div>
          }
          control={
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {installActive && installation?.operationId ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={readOnly || pendingAction}
                  onClick={() => {
                    const opId = installation.operationId;
                    if (!opId) return;
                    void runManagedCommand(() =>
                      cancelInstall({ environmentId, input: { instanceId, operationId: opId } }),
                    );
                  }}
                >
                  <T>Cancel</T>
                </Button>
              ) : managedSupported ? (
                <Button
                  type="button"
                  size="sm"
                  variant={installed && !managedUpdateAvailable ? "ghost-muted" : "outline"}
                  disabled={readOnly || !canManageProviders || pendingAction}
                  onClick={() => void runManagedCommand(() => startInstall(target))}
                >
                  {pendingAction ? <Spinner size="sm" /> : <DownloadIcon aria-hidden />}
                  {!installed
                    ? gt("Install {provider} CLI", { provider: providerLabel })
                    : managedUpdateAvailable
                      ? gt("Update {provider} CLI", { provider: providerLabel })
                      : gt("Check / Reinstall CLI")}
                </Button>
              ) : null}

              {onRunUpdate ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={readOnly || !canManageProviders || isUpdating}
                  onClick={onRunUpdate}
                >
                  {isUpdating ? <Spinner size="sm" /> : <DownloadIcon aria-hidden />}
                  {isUpdating ? gt("Updating…") : gt("Update CLI")}
                </Button>
              ) : null}

              {!installed && !managedSupported && nativeInstallCommand ? (
                canOperateTerminal && serverConfig ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={readOnly}
                    onClick={() =>
                      setTerminalSession({
                        command: nativeInstallCommand,
                        kind: "install",
                        label: gt("Install {provider}", { provider: providerLabel }),
                      })
                    }
                  >
                    <TerminalIcon aria-hidden />
                    {gt("Install {provider} CLI", { provider: providerLabel })}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => copyToClipboard(nativeInstallCommand, providerLabel)}
                  >
                    <CopyIcon aria-hidden />
                    <T>Copy install command</T>
                  </Button>
                )
              ) : null}
            </div>
          }
        />
      ) : null}

      {showCliSignInRow ? (
        <SettingsRow
          title={gt("Account login")}
          description={
            !installed
              ? gt("Install the {provider} CLI first to sign in or refresh credentials.", {
                  provider: providerLabel,
                })
              : isUnauthenticated
                ? gt(
                    "This account is signed out or its session expired. Sign in again to continue.",
                  )
                : isAuthenticated
                  ? gt(
                      "Signed in. Re-run login if your credentials expire or you want to switch accounts.",
                    )
                  : gt("Run CLI login to connect or refresh this account.")
          }
          control={
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {canOperateTerminal && serverConfig ? (
                <Button
                  type="button"
                  size="sm"
                  variant={isUnauthenticated ? "default" : "outline"}
                  disabled={readOnly || !installed}
                  onClick={() =>
                    setTerminalSession({
                      command: signInCommand,
                      kind: "signIn",
                      label: gt("Sign in to {provider}", { provider: providerLabel }),
                    })
                  }
                >
                  <LogInIcon aria-hidden />
                  {isAuthenticated ? gt("Re-sign in") : gt("Sign in")}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!installed}
                  onClick={() => copyToClipboard(signInCommand, providerLabel)}
                >
                  <CopyIcon aria-hidden />
                  <T>Copy login command</T>
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost-muted"
                onClick={() => void refreshProviders({ environmentId, input: { instanceId } })}
              >
                <RefreshCwIcon aria-hidden />
                <T>Refresh</T>
              </Button>
            </div>
          }
        />
      ) : null}

      {terminalSession && serverConfig ? (
        <div className="px-3 pb-3 sm:px-4">
          <ProviderInlineSetupTerminal
            key={`${environmentId}:${instanceId}:${terminalSession.command}`}
            environmentId={environmentId}
            instanceId={instanceId}
            driver={driver}
            providerLabel={providerLabel}
            serverConfig={serverConfig}
            command={terminalSession.command}
            kind={terminalSession.kind}
            onCommandFinished={() => {
              void refreshProviders({ environmentId, input: { instanceId } });
            }}
            onClose={() => {
              setTerminalSession(null);
              void refreshProviders({ environmentId, input: { instanceId } });
            }}
          />
        </div>
      ) : null}
    </>
  );
}

/**
 * Compact CLI runtime status bar shown at the top of a provider Category view (e.g. Codex, Claude,
 * Antigravity, OpenCode) so users can install or update the shared underlying CLI right from the
 * agent list.
 */
export function ProviderCategoryCliBar({
  environmentId,
  driver,
  driverLabel,
  representativeInstanceId,
  representativeProvider,
  binaryPath,
  readOnly,
  onRunUpdate,
  isUpdating = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly driver: ProviderDriverKind;
  readonly driverLabel: string;
  readonly representativeInstanceId: ProviderInstanceId;
  readonly representativeProvider: ServerProvider | undefined;
  readonly binaryPath: string;
  readonly readOnly: boolean;
  readonly onRunUpdate?: (() => void) | undefined;
  readonly isUpdating?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const managedSupported = supportsManagedCliInstall({
    driver,
    instanceId: representativeInstanceId,
    binaryPath,
  });
  const installQuery = useEnvironmentQuery(
    managedSupported
      ? serverEnvironment.providerInstallState({
          environmentId,
          input: { instanceId: representativeInstanceId },
        })
      : null,
    messages,
  );
  const installation = managedSupported ? installQuery.data : null;
  const installActive = isManagedCliInstallActive(installation);
  const managedUpdateAvailable = managedSupported && hasManagedCliUpdate(installation);
  const installed =
    representativeProvider?.installed === true ||
    (managedSupported && installation?.installedVersion != null);
  const platformOs = serverConfig?.environment.platform.os ?? "darwin";
  const nativeInstallCommand = resolveCliInstallCommand(driver, platformOs);
  const [terminalOpen, setTerminalOpen] = useState(false);

  // Only show when there is a managed install, a native install, an update, or missing CLI.
  if (!managedSupported && !nativeInstallCommand && !onRunUpdate && installed) {
    return null;
  }

  const barAction = resolveCategoryCliBarAction({
    installed,
    managedSupported,
    managedUpdateAvailable,
    installActive,
    hasNativeInstallCommand: nativeInstallCommand !== null,
    hasRunUpdate: onRunUpdate !== undefined,
  });

  const versionLabel = getProviderVersionLabel(
    representativeProvider?.version ?? installation?.installedVersion ?? null,
  );

  return (
    <div className="border-b border-border/60 bg-muted/20 px-3 py-2.5 sm:px-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          {installed ? (
            <CheckCircle2Icon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
          ) : (
            <DownloadIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
          )}
          <span className="font-medium text-foreground">
            {gt("{provider} CLI runtime", { provider: driverLabel })}
          </span>
          {versionLabel ? (
            <Badge variant="secondary" size="sm">
              <code className="font-mono">{versionLabel}</code>
            </Badge>
          ) : !installed ? (
            <Badge variant="warning" size="sm">
              <T>Not installed</T>
            </Badge>
          ) : null}
          {!installed && managedSupported ? (
            <span className="truncate text-2xs text-muted-foreground">
              <T>Install once to enable all accounts</T>
            </span>
          ) : null}
        </div>
        {barAction !== null ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {barAction === "managed_install" || barAction === "managed_update" ? (
              <ManagedCliQuickInstallButton
                environmentId={environmentId}
                instanceId={representativeInstanceId}
                providerLabel={driverLabel}
                mode={barAction === "managed_install" ? "install" : "update"}
                disabled={readOnly}
                onSuccess={() => void refreshProviders({ environmentId, input: {} })}
              />
            ) : barAction === "terminal_install" &&
              nativeInstallCommand &&
              canOperateTerminal &&
              serverConfig ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={readOnly || terminalOpen}
                onClick={() => setTerminalOpen(true)}
              >
                <TerminalIcon aria-hidden />
                <T>Install CLI</T>
              </Button>
            ) : barAction === "run_update" && onRunUpdate ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={readOnly || isUpdating}
                onClick={onRunUpdate}
              >
                {isUpdating ? <Spinner size="sm" /> : <DownloadIcon aria-hidden />}
                {isUpdating ? gt("Updating…") : gt("Update CLI")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {terminalOpen && nativeInstallCommand && serverConfig ? (
        <ProviderInlineSetupTerminal
          environmentId={environmentId}
          instanceId={representativeInstanceId}
          driver={driver}
          providerLabel={driverLabel}
          serverConfig={serverConfig}
          command={nativeInstallCommand}
          kind="install"
          onCommandFinished={() => void refreshProviders({ environmentId, input: {} })}
          onClose={() => {
            setTerminalOpen(false);
            void refreshProviders({ environmentId, input: {} });
          }}
        />
      ) : null}
    </div>
  );
}
