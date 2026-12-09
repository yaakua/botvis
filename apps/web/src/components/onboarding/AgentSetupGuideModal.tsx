import { useAtomValue } from "@effect/atom-react";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  defaultInstanceIdForDriver,
  isManagedDriverAllowed,
  ProviderDriverKind,
  type DiscoveredLocalProviderAccount,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import { resolveProviderSignInCommand } from "@t3tools/shared/providerSignIn";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  FolderSearchIcon,
  LogInIcon,
  RefreshCwIcon,
  Settings2Icon,
  TerminalIcon,
} from "lucide-react";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { analyzeAgentReadiness, shouldPromptAgentSetup } from "../../onboarding/usableAgents.logic";
import { turnedOnInstance, welcomeAgentState } from "../../onboarding/welcomePage.logic";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  ManagedCliQuickInstallButton,
  ProviderInlineSetupTerminal,
} from "../settings/ProviderCliRuntimeControl";
import {
  resolveCliInstallCommand,
  supportsManagedCliInstall,
} from "../settings/providerCliRuntime.logic";
import { providerClients } from "../settings/providerDriverMeta";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";

const CHECK_SETTLE_WAIT_MS = 5_000;
const FEATURED_SETUP_DRIVERS = ["codex", "claudeAgent", "antigravity", "opencode"] as const;

interface ModalTerminalSession {
  readonly provider: ServerProvider;
  readonly command: string;
  readonly kind: "install" | "signIn";
}

function configuredBinaryPath(
  settings: ServerConfig["settings"] | undefined,
  instanceId: ProviderInstanceId,
): string {
  const config = settings?.providerInstances[instanceId]?.config;
  if (config === null || typeof config !== "object" || !("binaryPath" in config)) return "";
  return typeof config.binaryPath === "string" ? config.binaryPath.trim() : "";
}

function filterImportableAccounts(
  accounts: ReadonlyArray<DiscoveredLocalProviderAccount>,
  managedPolicy: ServerConfig["managedPolicy"],
): ReadonlyArray<DiscoveredLocalProviderAccount> {
  const seen = new Set<string>();
  const result: DiscoveredLocalProviderAccount[] = [];
  for (const account of accounts) {
    if (account.alreadyConfigured) continue;
    if (!isManagedDriverAllowed(managedPolicy, account.driver)) continue;
    const dedupeKey = account.accountEmail
      ? `${account.driver}\0email:${account.accountEmail.toLowerCase()}`
      : `${account.driver}\0path:${account.homePath}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    result.push(account);
  }
  return result;
}

/**
 * Monitors the primary environment's provider readiness on launch (both first run and every
 * subsequent launch). Whenever zero usable agents exist after initial checks settle, opens
 * a non-blocking setup guide so the user can import local accounts, install missing CLIs,
 * or sign in to existing CLIs immediately.
 */
export function AgentSetupGuideGate({
  environmentId,
  enabled,
  hostedStatic,
  blockingOverlayOpen = false,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly enabled: boolean;
  readonly hostedStatic: boolean;
  readonly blockingOverlayOpen?: boolean;
}) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const [dismissedForSession, setDismissedForSession] = useState(false);
  const [waitOver, setWaitOver] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- caps initial check wait so a hung provider probe never suppresses setup guidance
  useEffect(() => {
    if (environmentId === null || !enabled || hostedStatic) return;
    const timer = window.setTimeout(() => setWaitOver(true), CHECK_SETTLE_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, environmentId, hostedStatic]);

  if (environmentId === null || !enabled || hostedStatic) {
    return null;
  }

  return (
    <AgentSetupGuideGateInner
      environmentId={environmentId}
      pathname={pathname}
      waitOver={waitOver}
      dismissedForSession={dismissedForSession}
      blockingOverlayOpen={blockingOverlayOpen}
      onDismiss={() => setDismissedForSession(true)}
    />
  );
}

function AgentSetupGuideGateInner({
  environmentId,
  pathname,
  waitOver,
  dismissedForSession,
  blockingOverlayOpen,
  onDismiss,
}: {
  readonly environmentId: EnvironmentId;
  readonly pathname: string;
  readonly waitOver: boolean;
  readonly dismissedForSession: boolean;
  readonly blockingOverlayOpen: boolean;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const readiness = analyzeAgentReadiness({
    providers,
    settings: serverConfig?.settings,
    managedPolicy: serverConfig?.managedPolicy,
  });

  const open = shouldPromptAgentSetup({
    enabled: true,
    hostedStatic: false,
    pathname,
    providersLoaded: providers !== undefined,
    checking: readiness.checking,
    waitOver,
    hasUsableAgent: readiness.hasUsableAgent,
    dismissedForSession,
    blockingOverlayOpen,
  });

  const wasOpenRef = useRef(false);
  const notifyReady = useEffectEvent(() => {
    toastManager.add({
      type: "success",
      title: gt("Coding agent ready"),
      description: gt("Your agent is connected and ready to use."),
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- celebrates once an agent becomes ready while the setup guide was open
  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      return;
    }
    if (wasOpenRef.current && readiness.hasUsableAgent) {
      wasOpenRef.current = false;
      notifyReady();
    }
  }, [open, readiness.hasUsableAgent]);

  if (!open || serverConfig === null) {
    return null;
  }

  return (
    <AgentSetupGuideDialog
      environmentId={environmentId}
      providers={providers ?? []}
      serverConfig={serverConfig}
      readiness={readiness}
      onDismiss={onDismiss}
    />
  );
}

function AgentSetupGuideDialog({
  environmentId,
  providers,
  serverConfig,
  readiness,
  onDismiss,
}: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly serverConfig: Omit<ServerConfig, "providers">;
  readonly readiness: ReturnType<typeof analyzeAgentReadiness>;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const discoverLocalAccounts = useAtomCommand(serverEnvironment.discoverLocalProviderAccounts, {
    reportFailure: false,
  });
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);

  const [discoveredAccounts, setDiscoveredAccounts] = useState<
    ReadonlyArray<DiscoveredLocalProviderAccount>
  >([]);
  const [scanRevision, setScanRevision] = useState(0);
  const [completedScanRevision, setCompletedScanRevision] = useState(-1);
  const [importingKeys, setImportingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [turningOnId, setTurningOnId] = useState<ProviderInstanceId | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [terminalSession, setTerminalSession] = useState<ModalTerminalSession | null>(null);

  const isScanning = canManageProviders && completedScanRevision < scanRevision;
  const platformOs = serverConfig.environment.platform.os;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scans host local CLI accounts when the setup guide opens or rescans
  useEffect(() => {
    if (!canManageProviders) return;
    let cancelled = false;
    const revision = scanRevision;
    void discoverLocalAccounts({ environmentId, input: {} }).then((result) => {
      if (cancelled) return;
      setCompletedScanRevision(revision);
      if (result._tag === "Success") {
        setDiscoveredAccounts(result.value.accounts);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [canManageProviders, discoverLocalAccounts, environmentId, scanRevision]);

  const importableAccounts = filterImportableAccounts(
    discoveredAccounts,
    serverConfig.managedPolicy,
  );

  const accountKey = (account: DiscoveredLocalProviderAccount) =>
    `${account.driver}\0${account.homePath}`;

  // Identify drivers that have local accounts (already imported or discovered) but lack an installed CLI.
  const driversMissingCliForLocalAccounts = (() => {
    const driverSet = new Set<ProviderDriverKind>();
    for (const account of importableAccounts) {
      driverSet.add(account.driver);
    }
    for (const provider of readiness.missingCli) {
      if (provider.driver === "codex" || provider.driver === "antigravity") {
        driverSet.add(provider.driver);
      }
    }
    const missing: Array<{
      readonly driver: ProviderDriverKind;
      readonly instanceId: ProviderInstanceId;
      readonly label: string;
    }> = [];
    for (const driver of driverSet) {
      const driverProviders = providers.filter((p) => p.driver === driver);
      if (driverProviders.some((p) => p.installed)) continue;
      const representative =
        driverProviders.find((p) => p.instanceId === defaultInstanceIdForDriver(driver)) ??
        driverProviders[0];
      if (!representative) continue;
      const binaryPath = configuredBinaryPath(serverConfig.settings, representative.instanceId);
      if (
        supportsManagedCliInstall({
          driver,
          instanceId: representative.instanceId,
          binaryPath,
        })
      ) {
        missing.push({
          driver,
          instanceId: representative.instanceId,
          label: providerClients.get(driver)?.label ?? String(driver),
        });
      }
    }
    return missing;
  })();

  // Representative cards for installing/enabling primary coding agents.
  const setupCards = (() => {
    const cards: ServerProvider[] = [];
    const seenDrivers = new Set<string>();
    const signInIds = new Set(readiness.needsSignIn.map((provider) => provider.instanceId));

    for (const driverName of FEATURED_SETUP_DRIVERS) {
      const driver = ProviderDriverKind.make(driverName);
      if (!isManagedDriverAllowed(serverConfig.managedPolicy, driver)) continue;
      const candidates = readiness.allowedRealProviders.filter((p) => p.driver === driver);
      const picked =
        candidates.find((p) => p.instanceId === defaultInstanceIdForDriver(driver)) ??
        candidates[0];
      if (picked && !signInIds.has(picked.instanceId)) {
        cards.push(picked);
        seenDrivers.add(driverName);
      }
    }
    return cards;
  })();

  const handleImportAccounts = async (
    accountsToImport: ReadonlyArray<DiscoveredLocalProviderAccount>,
  ) => {
    if (
      accountsToImport.length === 0 ||
      !readEnvironmentScope(environmentId, AuthProvidersManageScope)
    ) {
      return;
    }
    const keys = accountsToImport.map(accountKey);
    setImportingKeys((prev) => new Set([...prev, ...keys]));
    let addedCount = 0;
    let firstError: string | null = null;

    for (const account of accountsToImport) {
      const result = await persistProviderInstance({
        operation: "create",
        instanceId: account.suggestedInstanceId,
        instance: account.instanceConfig,
      });
      if (result._tag === "Success") {
        addedCount += 1;
      } else if (!isAtomCommandInterrupted(result) && firstError === null) {
        const cause = squashAtomCommandFailure(result);
        firstError = cause instanceof Error ? cause.message : gt("Could not import account.");
      }
    }

    setImportingKeys((prev) => {
      const next = new Set(prev);
      for (const key of keys) next.delete(key);
      return next;
    });

    if (addedCount > 0) {
      toastManager.add({
        type: "success",
        title: gt("Local accounts imported"),
        description: gt(
          "{count, plural, one {Imported {count} local agent account.} other {Imported {count} local agent accounts.}}",
          { count: addedCount },
        ),
      });
      void refreshProviders({ environmentId, input: {} });
      setScanRevision((value) => value + 1);
    }
    if (firstError !== null) {
      toastManager.add({
        type: "error",
        title: gt("Could not import local account"),
        description: firstError,
      });
    }
  };

  const handleTurnOn = async (provider: ServerProvider) => {
    if (turningOnId !== null) return;
    setTurningOnId(provider.instanceId);
    const existing = serverConfig.settings.providerInstances[provider.instanceId] ?? {
      driver: provider.driver,
    };
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId: provider.instanceId,
      instance: turnedOnInstance(existing),
    });
    setTurningOnId(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt("Could not turn on {agent}", {
            agent: resolveProviderInstanceDisplayName(provider),
          }),
          ...(cause instanceof Error ? { description: cause.message } : {}),
        });
      }
      return;
    }
    void refreshProviders({ environmentId, input: { instanceId: provider.instanceId } });
  };

  const handleRefreshAll = async () => {
    if (refreshing) return;
    setRefreshing(true);
    await refreshProviders({ environmentId, input: {} });
    if (canManageProviders) {
      setScanRevision((value) => value + 1);
    }
    setRefreshing(false);
  };

  const openProviderSettings = (provider?: ServerProvider) => {
    onDismiss();
    void navigate({
      to: "/settings/providers",
      search: provider
        ? {
            environmentId,
            instanceId: provider.instanceId,
            driver: provider.driver,
            section: "account",
          }
        : { environmentId },
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onDismiss();
      }}
    >
      <DialogPopup className="max-w-2xl" data-agent-setup-guide="">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <DialogTitle>
              <T>Complete your agent setup</T>
            </DialogTitle>
            <Badge variant="warning" size="sm">
              <T>No usable agent</T>
            </Badge>
          </div>
          <DialogDescription>
            <T>
              No coding agent is ready to run yet. Import a local account, install a CLI runtime, or
              sign in to an installed agent below.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {/* 1. Installed agents that only need account sign-in / re-login */}
          {readiness.needsSignIn.length > 0 ? (
            <section className="space-y-2 rounded-xl border border-warning/35 bg-warning/5 p-3.5">
              <div className="flex items-center gap-2">
                <AlertCircleIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />
                <h3 className="text-xs font-semibold text-foreground">
                  <T>Installed agents needing sign-in</T>
                </h3>
              </div>
              <div className="grid gap-2">
                {readiness.needsSignIn.map((provider) => {
                  const name = resolveProviderInstanceDisplayName(provider);
                  const signInCommand = resolveProviderSignInCommand(
                    provider,
                    serverConfig.settings,
                    platformOs,
                  );
                  const isActiveTerminal =
                    terminalSession?.provider.instanceId === provider.instanceId &&
                    terminalSession.kind === "signIn";
                  return (
                    <div
                      key={provider.instanceId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-3 py-2"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <ProviderInstanceIcon
                          driverKind={provider.driver}
                          displayName={name}
                          iconClassName="size-4"
                        />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-foreground">{name}</p>
                          <p className="truncate text-2xs text-muted-foreground">
                            {gt("CLI installed · Sign in required to activate")}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {provider.setup?.canAuthenticate ? (
                          <Button
                            size="xs"
                            variant="default"
                            onClick={() => openProviderSettings(provider)}
                          >
                            <LogInIcon aria-hidden />
                            <T>Sign in</T>
                          </Button>
                        ) : signInCommand && canOperateTerminal ? (
                          <Button
                            size="xs"
                            variant={isActiveTerminal ? "secondary" : "default"}
                            disabled={isActiveTerminal}
                            onClick={() =>
                              setTerminalSession({
                                provider,
                                command: signInCommand,
                                kind: "signIn",
                              })
                            }
                          >
                            <LogInIcon aria-hidden />
                            <T>Sign in</T>
                          </Button>
                        ) : (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => openProviderSettings(provider)}
                          >
                            <T>Configure</T>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* 2. Detected local accounts (e.g. ~/.codex-fourth) + missing CLI one-click installer */}
          {isScanning || importableAccounts.length > 0 ? (
            <section className="space-y-2.5 rounded-xl border border-border/70 bg-muted/25 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FolderSearchIcon aria-hidden className="size-4 text-primary" />
                  <h3 className="text-xs font-semibold text-foreground">
                    <T>Detected local accounts</T>
                  </h3>
                  {importableAccounts.length > 0 ? (
                    <Badge variant="info" size="sm">
                      {importableAccounts.length}
                    </Badge>
                  ) : null}
                </div>
                <div className="flex items-center gap-1.5">
                  {importableAccounts.length > 1 ? (
                    <Button
                      size="xs"
                      disabled={importingKeys.size > 0 || !canManageProviders}
                      onClick={() => void handleImportAccounts(importableAccounts)}
                    >
                      <T>Import all</T>
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={isScanning || importingKeys.size > 0}
                    onClick={() => setScanRevision((value) => value + 1)}
                  >
                    <RefreshCwIcon aria-hidden />
                    {isScanning ? gt("Scanning…") : gt("Rescan")}
                  </Button>
                </div>
              </div>

              {importableAccounts.length > 0 ? (
                <div className="grid gap-2">
                  {importableAccounts.map((account) => {
                    const key = accountKey(account);
                    const importing = importingKeys.has(key);
                    const missingCliEntry = driversMissingCliForLocalAccounts.find(
                      (entry) => entry.driver === account.driver,
                    );
                    return (
                      <div
                        key={key}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-background px-3 py-2"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <ProviderInstanceIcon
                            driverKind={account.driver}
                            displayName={account.suggestedLabel}
                            iconClassName="size-4"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-medium text-foreground">
                              {account.suggestedLabel}
                            </p>
                            <p className="truncate font-mono text-2xs text-muted-foreground">
                              {account.displayPath}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {missingCliEntry ? (
                            <ManagedCliQuickInstallButton
                              environmentId={environmentId}
                              instanceId={missingCliEntry.instanceId}
                              providerLabel={missingCliEntry.label}
                              mode="install"
                              onSuccess={() => void refreshProviders({ environmentId, input: {} })}
                            />
                          ) : null}
                          <Button
                            size="xs"
                            disabled={importing || !canManageProviders}
                            onClick={() => void handleImportAccounts([account])}
                          >
                            {importing ? gt("Importing…") : gt("Import")}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  <T>Scanning this computer for existing Claude Code, Codex, and CLI logins…</T>
                </p>
              )}
            </section>
          ) : null}

          {/* 3. Install / enable underlying CLI runtimes */}
          {setupCards.length > 0 ? (
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  <T>Install or configure an agent</T>
                </h3>
                <span className="text-2xs text-muted-foreground">
                  <T>One working agent is enough to begin</T>
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {setupCards.map((provider) => {
                  const name = resolveProviderInstanceDisplayName(provider);
                  const state = welcomeAgentState(provider, serverConfig.settings);
                  const binaryPath = configuredBinaryPath(
                    serverConfig.settings,
                    provider.instanceId,
                  );
                  const managedSupported = supportsManagedCliInstall({
                    driver: provider.driver,
                    instanceId: provider.instanceId,
                    binaryPath,
                  });
                  const nativeInstallCommand = resolveCliInstallCommand(
                    provider.driver,
                    platformOs,
                  );
                  const isActiveTerminal =
                    terminalSession?.provider.instanceId === provider.instanceId &&
                    terminalSession.kind === "install";

                  const statusLabel =
                    state === "disabled"
                      ? gt("Turned off")
                      : state === "install"
                        ? gt("CLI not installed")
                        : state === "checking"
                          ? gt("Checking…")
                          : gt("Needs setup");

                  return (
                    <div
                      key={provider.instanceId}
                      className="flex items-center justify-between gap-2.5 rounded-xl border border-border/70 bg-background/80 px-3 py-2.5"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <ProviderInstanceIcon
                          driverKind={provider.driver}
                          displayName={name}
                          iconClassName="size-4"
                        />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-foreground">{name}</p>
                          <p className="truncate text-2xs text-muted-foreground">{statusLabel}</p>
                        </div>
                      </div>
                      <div className="shrink-0">
                        {state === "disabled" ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={!canManageProviders || turningOnId === provider.instanceId}
                            onClick={() => void handleTurnOn(provider)}
                          >
                            {turningOnId === provider.instanceId ? gt("Enabling…") : gt("Turn on")}
                          </Button>
                        ) : state === "install" && managedSupported ? (
                          <ManagedCliQuickInstallButton
                            environmentId={environmentId}
                            instanceId={provider.instanceId}
                            providerLabel={name}
                            mode="install"
                            onSuccess={() => void refreshProviders({ environmentId, input: {} })}
                          />
                        ) : state === "install" && nativeInstallCommand && canOperateTerminal ? (
                          <Button
                            size="xs"
                            variant={isActiveTerminal ? "secondary" : "outline"}
                            disabled={isActiveTerminal}
                            onClick={() =>
                              setTerminalSession({
                                provider,
                                command: nativeInstallCommand,
                                kind: "install",
                              })
                            }
                          >
                            <TerminalIcon aria-hidden />
                            <T>Install CLI</T>
                          </Button>
                        ) : (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => openProviderSettings(provider)}
                          >
                            <T>Set up</T>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          {terminalSession !== null ? (
            <ProviderInlineSetupTerminal
              key={`${environmentId}:${terminalSession.provider.instanceId}:${terminalSession.command}`}
              environmentId={environmentId}
              instanceId={terminalSession.provider.instanceId}
              driver={terminalSession.provider.driver}
              providerLabel={resolveProviderInstanceDisplayName(terminalSession.provider)}
              serverConfig={serverConfig}
              command={terminalSession.command}
              kind={terminalSession.kind}
              onCommandFinished={() => {
                void refreshProviders({
                  environmentId,
                  input: { instanceId: terminalSession.provider.instanceId },
                });
              }}
              onClose={() => {
                setTerminalSession(null);
                void refreshProviders({ environmentId, input: {} });
              }}
            />
          ) : null}
        </DialogPanel>

        <DialogFooter>
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost-muted"
              disabled={refreshing}
              onClick={() => void handleRefreshAll()}
            >
              <RefreshCwIcon aria-hidden />
              {refreshing ? gt("Refreshing…") : gt("Check again")}
            </Button>
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" variant="ghost-muted" onClick={onDismiss}>
                <T>Later</T>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => openProviderSettings()}
              >
                <Settings2Icon aria-hidden />
                <T>Agent settings</T>
              </Button>
            </div>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
