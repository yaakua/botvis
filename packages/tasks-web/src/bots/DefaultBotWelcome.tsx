import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ArrowRightIcon,
  BotIcon,
  CpuIcon,
  FolderGit2Icon,
  FolderSearchIcon,
  RefreshCwIcon,
  Settings2Icon,
  SlidersHorizontalIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  defaultInstanceIdForDriver,
  ThreadId,
  type DiscoveredLocalProviderAccount,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import { DEFAULT_BOT_ID, DEFAULT_BOT_NAME, type Bot } from "@t3tools/tasks-contracts/v1";

import { ProviderInstanceIcon } from "../../../../apps/web/src/components/chat/ProviderInstanceIcon.tsx";
import { SetupTerminal } from "../../../../apps/web/src/components/onboarding/SetupTerminal.tsx";
import { ManagedCliQuickInstallButton } from "../../../../apps/web/src/components/settings/ProviderCliRuntimeControl.tsx";
import { supportsManagedCliInstall } from "../../../../apps/web/src/components/settings/providerCliRuntime.logic.ts";
import { Badge } from "../../../../apps/web/src/components/ui/badge.tsx";
import { Button } from "../../../../apps/web/src/components/ui/button.tsx";
import { Spinner } from "../../../../apps/web/src/components/ui/spinner.tsx";
import { toastManager } from "../../../../apps/web/src/components/ui/toast.tsx";
import { usePersistEnvironmentProviderInstanceMutation } from "../../../../apps/web/src/hooks/useSettings.ts";
import { randomUUID } from "../../../../apps/web/src/lib/utils.ts";
import { turnedOnInstance } from "../../../../apps/web/src/onboarding/welcomePage.logic.ts";
import type { ExperimentalWebChatEmptyStateProps } from "../../../../apps/web/src/product/WebFeature.ts";
import { useProjects, useServerConfigs } from "../../../../apps/web/src/state/entities.ts";
import { useEnvironmentProviders } from "../../../../apps/web/src/state/environments.ts";
import { serverEnvironment } from "../../../../apps/web/src/state/server.ts";
import {
  readEnvironmentScope,
  useEnvironmentScope,
} from "../../../../apps/web/src/state/session.ts";
import { terminalEnvironment } from "../../../../apps/web/src/state/terminal.ts";
import { useThreadRunningTerminalIds } from "../../../../apps/web/src/state/terminalSessions.ts";
import { useAtomCommand } from "../../../../apps/web/src/state/use-atom-command.ts";
import { BotAvatar, ensureDefaultBot, useBots, useBotStatus } from "./botData.tsx";
import {
  countDefaultBotWorkspaceProjects,
  filterImportableLocalAccounts,
  resolveDefaultBotForThread,
  selectQuickSetupProviders,
  summarizeDefaultBotProviders,
  type DefaultBotQuickActionId,
  type QuickSetupProviderCard,
} from "./DefaultBotWelcome.logic.ts";

const AGENT_SETUP_THREAD_ID = ThreadId.make("onboarding-agent-setup");

function readConfiguredBinaryPath(
  providerInstances: ServerConfig["settings"]["providerInstances"] | undefined,
  instanceId: ProviderInstanceId,
): string {
  const config = providerInstances?.[instanceId]?.config;
  if (config === null || typeof config !== "object" || !("binaryPath" in config)) return "";
  return typeof config.binaryPath === "string" ? config.binaryPath.trim() : "";
}

interface InlineTerminalSession {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly cwd: string;
  readonly command: string;
  readonly keybindings: ServerConfig["keybindings"];
  readonly kind: "install" | "signIn";
}

export function DefaultBotWelcome({
  environmentId,
  threadId,
  onSendPrompt,
  onInsertPrompt,
}: ExperimentalWebChatEmptyStateProps) {
  const { bots, loaded } = useBots(environmentId);
  const match = resolveDefaultBotForThread(threadId, bots, loaded);
  const providersByEnvironment = useEnvironmentProviders();
  const serverConfigs = useServerConfigs();
  const projects = useProjects();
  const status = useBotStatus(environmentId, match.bot ?? undefined);

  const providers = providersByEnvironment.get(environmentId);
  const serverConfig = serverConfigs.get(environmentId) ?? null;
  const summary = useMemo(
    () =>
      summarizeDefaultBotProviders(providers, serverConfig?.settings, serverConfig?.managedPolicy),
    [providers, serverConfig?.managedPolicy, serverConfig?.settings],
  );

  // When a user starts with 0 ready providers and brings the first agent online,
  // re-run ensureDefaultBot once so the server heals Botvis's model selection.
  const sawColdStartRef = useRef(false);
  const healedAfterColdStartRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- heals the default bot's model selection on the server once the first provider transitions to ready
  useEffect(() => {
    if (!match.isDefault) return;
    if (!summary.checking && summary.mode === "cold-start") {
      sawColdStartRef.current = true;
      healedAfterColdStartRef.current = false;
      return;
    }
    if (summary.mode === "ready" && sawColdStartRef.current && !healedAfterColdStartRef.current) {
      healedAfterColdStartRef.current = true;
      void ensureDefaultBot(environmentId).catch(() => {
        healedAfterColdStartRef.current = false;
      });
    }
  }, [environmentId, match.isDefault, summary.checking, summary.mode]);

  if (!match.isDefault) return null;

  const botName = match.bot?.agent.name ?? DEFAULT_BOT_NAME;
  const botId = match.bot?.agent.id ?? DEFAULT_BOT_ID;
  const botAppearance = match.bot?.appearance;
  const projectsCount = countDefaultBotWorkspaceProjects(
    projects,
    environmentId,
    serverConfig?.scratchWorkspaceRoot,
  );
  const botsCount = Math.max(bots.length, 1);

  if (summary.mode === "cold-start") {
    return (
      <ColdStartOnboardingView
        environmentId={environmentId}
        botId={botId}
        botName={botName}
        botAppearance={botAppearance}
        botState={status.state}
        checking={summary.checking}
        providers={providers}
        serverConfig={serverConfig}
      />
    );
  }

  return (
    <ReadyWelcomeView
      botId={botId}
      botName={botName}
      botAppearance={botAppearance}
      botState={status.state}
      readyAgentCount={summary.readyCount}
      projectsCount={projectsCount}
      botsCount={botsCount}
      onTriggerPrompt={(prompt) => {
        if (onSendPrompt) {
          onSendPrompt(prompt);
        } else {
          onInsertPrompt?.(prompt);
        }
      }}
    />
  );
}

function ColdStartOnboardingView({
  environmentId,
  botId,
  botName,
  botAppearance,
  botState,
  checking,
  providers,
  serverConfig,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly botName: string;
  readonly botAppearance: Bot["appearance"] | undefined;
  readonly botState: ReturnType<typeof useBotStatus>["state"];
  readonly checking: boolean;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
  readonly serverConfig: Omit<ServerConfig, "providers"> | null;
}) {
  const gt = useGT();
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
  const [terminalSession, setTerminalSession] = useState<InlineTerminalSession | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const isScanningAccounts = canManageProviders && completedScanRevision < scanRevision;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scans local CLI accounts over RPC on mount and when the user requests a rescan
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

  const importableAccounts = useMemo(
    () => filterImportableLocalAccounts(discoveredAccounts, serverConfig?.managedPolicy),
    [discoveredAccounts, serverConfig?.managedPolicy],
  );

  const quickSetupCards = useMemo(
    () =>
      selectQuickSetupProviders({
        providers,
        settings: serverConfig?.settings,
        managedPolicy: serverConfig?.managedPolicy,
        platformOs: serverConfig?.environment.platform.os ?? "darwin",
      }),
    [
      providers,
      serverConfig?.environment.platform.os,
      serverConfig?.managedPolicy,
      serverConfig?.settings,
    ],
  );

  const providerInstances = serverConfig?.settings.providerInstances;
  const missingManagedCliByDriver = useMemo(() => {
    const map = new Map<
      string,
      { readonly instanceId: ProviderInstanceId; readonly label: string }
    >();
    if (!providers) return map;
    for (const account of importableAccounts) {
      if (map.has(account.driver)) continue;
      const driverProviders = providers.filter((p) => p.driver === account.driver);
      if (driverProviders.some((p) => p.installed)) continue;
      const representative =
        driverProviders.find((p) => p.instanceId === defaultInstanceIdForDriver(account.driver)) ??
        driverProviders[0];
      if (!representative) continue;
      if (
        supportsManagedCliInstall({
          driver: account.driver,
          instanceId: representative.instanceId,
          binaryPath: readConfiguredBinaryPath(providerInstances, representative.instanceId),
        })
      ) {
        map.set(account.driver, {
          instanceId: representative.instanceId,
          label: resolveProviderInstanceDisplayName(representative),
        });
      }
    }
    return map;
  }, [importableAccounts, providers, providerInstances]);

  const accountKey = (account: DiscoveredLocalProviderAccount) =>
    `${account.driver}\0${account.homePath}`;

  const importAccounts = async (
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
    if (serverConfig === null || turningOnId !== null) return;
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

  const handleOpenTerminal = (card: QuickSetupProviderCard) => {
    if (
      serverConfig === null ||
      card.terminalCommand === null ||
      (card.actionKind !== "install" && card.actionKind !== "signIn") ||
      !readEnvironmentScope(environmentId, AuthTerminalOperateScope)
    ) {
      return;
    }
    setTerminalSession({
      environmentId,
      provider: card.provider,
      cwd: serverConfig.cwd,
      command: card.terminalCommand,
      keybindings: serverConfig.keybindings,
      kind: card.actionKind,
    });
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

  const providerStatusText = (state: QuickSetupProviderCard["state"]) => {
    switch (state) {
      case "disabled":
        return gt("Turned off");
      case "install":
        return gt("Not installed");
      case "signIn":
        return gt("Sign in required");
      case "checking":
        return gt("Checking…");
      default:
        return gt("Needs setup");
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-4 py-10 sm:px-6">
      <div className="rounded-2xl border border-border/70 bg-card/60 p-6 shadow-xs">
        <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
          <div className="flex size-14 shrink-0 items-center justify-center rounded-2xl border border-border/60 bg-background">
            <BotAvatar id={botId} appearance={botAppearance} state={botState} active size={44} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight text-foreground">{botName}</h1>
              <Badge variant="warning" size="sm">
                <T>Connect an agent</T>
              </Badge>
            </div>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
              <T>
                Botvis is your unified entry assistant for creating specialist Bots, importing
                projects, tuning software settings, and managing coding agents. Install or sign in
                to your first coding agent below to wake Botvis up.
              </T>
            </p>
          </div>
        </div>

        {checking ? (
          <div className="mt-5 flex items-center gap-2 rounded-xl border border-border/60 bg-background/60 px-3.5 py-2.5 text-xs text-muted-foreground">
            <Spinner size="sm" />
            <span>
              <T>Checking installed coding agents on this computer…</T>
            </span>
          </div>
        ) : null}

        {isScanningAccounts || importableAccounts.length > 0 ? (
          <div className="mt-5 rounded-xl border border-border/70 bg-muted/30 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FolderSearchIcon aria-hidden className="size-4 text-primary" />
                <span className="text-xs font-medium text-foreground">
                  <T>Detected local CLI accounts</T>
                </span>
                {importableAccounts.length > 0 ? (
                  <Badge variant="info" size="sm">
                    {gt("{count} ready to import", { count: importableAccounts.length })}
                  </Badge>
                ) : null}
              </div>
              <div className="flex items-center gap-1.5">
                {importableAccounts.length > 1 ? (
                  <Button
                    size="xs"
                    disabled={importingKeys.size > 0 || !canManageProviders}
                    onClick={() => void importAccounts(importableAccounts)}
                  >
                    <T>Import all</T>
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={isScanningAccounts || importingKeys.size > 0}
                  onClick={() => setScanRevision((value) => value + 1)}
                >
                  <RefreshCwIcon aria-hidden />
                  {isScanningAccounts ? gt("Scanning…") : gt("Rescan")}
                </Button>
              </div>
            </div>

            {importableAccounts.length > 0 ? (
              <div className="mt-2.5 grid gap-2">
                {importableAccounts.map((account) => {
                  const key = accountKey(account);
                  const importing = importingKeys.has(key);
                  return (
                    <div
                      key={key}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/90 px-3 py-2"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <ProviderInstanceIcon
                          driverKind={account.driver}
                          displayName={account.suggestedLabel}
                          iconClassName="size-4"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-foreground">
                              {account.suggestedLabel}
                            </span>
                            {account.source ? (
                              <Badge variant="secondary" size="sm">
                                {account.source}
                              </Badge>
                            ) : null}
                          </div>
                          <p className="truncate font-mono text-2xs text-muted-foreground">
                            {account.accountEmail
                              ? `${account.accountEmail} · ${account.displayPath}`
                              : account.displayPath}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {missingManagedCliByDriver.has(account.driver) ? (
                          <ManagedCliQuickInstallButton
                            environmentId={environmentId}
                            instanceId={missingManagedCliByDriver.get(account.driver)!.instanceId}
                            providerLabel={missingManagedCliByDriver.get(account.driver)!.label}
                            mode="install"
                            onSuccess={() => void refreshProviders({ environmentId, input: {} })}
                          />
                        ) : null}
                        <Button
                          size="xs"
                          disabled={importing || !canManageProviders}
                          onClick={() => void importAccounts([account])}
                        >
                          {importing ? gt("Importing…") : gt("Import")}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">
                <T>Looking for existing Claude Code, Codex, and CLI logins…</T>
              </p>
            )}
          </div>
        ) : null}

        {quickSetupCards.length > 0 ? (
          <div className="mt-5">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                <T>Quick agent setup</T>
              </h2>
              <span className="text-2xs text-muted-foreground">
                <T>Pick any one to get started</T>
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {quickSetupCards.map((card) => {
                const name = resolveProviderInstanceDisplayName(card.provider);
                const isActiveTerminal =
                  terminalSession?.provider.instanceId === card.provider.instanceId;
                return (
                  <div
                    key={card.provider.instanceId}
                    className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-background/80 px-3 py-2.5"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <ProviderInstanceIcon
                        driverKind={card.provider.driver}
                        displayName={name}
                        iconClassName="size-4"
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">{name}</p>
                        <p className="truncate text-2xs text-muted-foreground">
                          {providerStatusText(card.state)}
                        </p>
                      </div>
                    </div>
                    <div className="shrink-0">
                      {card.actionKind === "turnOn" ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={
                            !canManageProviders ||
                            serverConfig === null ||
                            turningOnId === card.provider.instanceId
                          }
                          onClick={() => void handleTurnOn(card.provider)}
                        >
                          {turningOnId === card.provider.instanceId
                            ? gt("Enabling…")
                            : gt("Turn on")}
                        </Button>
                      ) : card.state === "install" &&
                        supportsManagedCliInstall({
                          driver: card.provider.driver,
                          instanceId: card.provider.instanceId,
                          binaryPath: readConfiguredBinaryPath(
                            providerInstances,
                            card.provider.instanceId,
                          ),
                        }) ? (
                        <ManagedCliQuickInstallButton
                          environmentId={environmentId}
                          instanceId={card.provider.instanceId}
                          providerLabel={name}
                          mode="install"
                          onSuccess={() => void refreshProviders({ environmentId, input: {} })}
                        />
                      ) : card.actionKind === "install" || card.actionKind === "signIn" ? (
                        <Button
                          size="xs"
                          variant={isActiveTerminal ? "secondary" : "outline"}
                          disabled={
                            isActiveTerminal || serverConfig === null || !canOperateTerminal
                          }
                          onClick={() => handleOpenTerminal(card)}
                        >
                          <TerminalIcon aria-hidden />
                          {card.actionKind === "install" ? gt("Install") : gt("Sign in")}
                        </Button>
                      ) : (
                        <Button
                          size="xs"
                          variant="outline"
                          render={
                            <Link
                              to="/settings/providers"
                              search={{
                                environmentId,
                                instanceId: card.provider.instanceId,
                              }}
                            />
                          }
                        >
                          <T>Set up</T>
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {terminalSession !== null ? (
          <InlineAgentSetupTerminal
            key={`${terminalSession.environmentId}:${terminalSession.provider.instanceId}:${terminalSession.command}`}
            session={terminalSession}
            onCommandFinished={() =>
              void refreshProviders({
                environmentId,
                input: { instanceId: terminalSession.provider.instanceId },
              })
            }
            onClose={() => {
              setTerminalSession(null);
              void refreshProviders({ environmentId, input: {} });
            }}
          />
        ) : null}

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4">
          <span className="text-xs text-muted-foreground">
            <T>Need an API key, custom endpoint, or ACP agent?</T>
          </span>
          <div className="flex items-center gap-2">
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={refreshing}
              onClick={() => void handleRefreshAll()}
            >
              <RefreshCwIcon aria-hidden />
              {refreshing ? gt("Refreshing…") : gt("Check again")}
            </Button>
            <Button size="xs" variant="outline" render={<Link to="/settings/providers" />}>
              <Settings2Icon aria-hidden />
              <T>Provider settings</T>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function InlineAgentSetupTerminal({
  session,
  onCommandFinished,
  onClose,
}: {
  readonly session: InlineTerminalSession;
  readonly onCommandFinished: () => void;
  readonly onClose: () => void;
}) {
  const { command, cwd, environmentId, keybindings, kind, provider } = session;
  const gt = useGT();
  const providerName = resolveProviderInstanceDisplayName(provider);
  const openTerminal = useAtomCommand(terminalEnvironment.open, { reportFailure: false });
  const writeTerminal = useAtomCommand(terminalEnvironment.write, { reportFailure: false });
  const closeTerminal = useAtomCommand(terminalEnvironment.close, { reportFailure: false });
  const setupQueueRef = useRef(Promise.resolve());
  const setupGenerationRef = useRef(0);
  const activeSetupGenerationRef = useRef<number | null>(null);
  const [terminalId] = useState(() => `botvis-setup-${provider.driver}-${randomUUID()}`);
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [setupState, setSetupState] = useState<
    "preparing" | "ready" | "openFailed" | "writeFailed"
  >("preparing");
  const terminalReady = setupState === "ready" || setupState === "writeFailed";
  const commandRunning = useThreadRunningTerminalIds({
    environmentId,
    threadId: AGENT_SETUP_THREAD_ID,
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
          threadId: AGENT_SETUP_THREAD_ID,
          terminalId,
          cwd,
          providerInstanceId: provider.instanceId,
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
        input: { threadId: AGENT_SETUP_THREAD_ID, terminalId, data: command },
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
          input: { threadId: AGENT_SETUP_THREAD_ID, terminalId, deleteHistory: true },
        });
      });
    };
  }, [
    closeTerminal,
    command,
    cwd,
    environmentId,
    openTerminal,
    provider.instanceId,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- setupAttempt triggers a fresh PTY retry
    setupAttempt,
    terminalId,
    writeTerminal,
  ]);

  const statusText =
    setupState === "preparing"
      ? gt("Opening terminal for {agent}…", { agent: providerName })
      : setupState === "openFailed"
        ? gt("Could not open terminal for {agent}.", { agent: providerName })
        : setupState === "writeFailed"
          ? gt("Run `{command}` below, then click Check again.", { command })
          : kind === "install"
            ? gt("Press Enter to install {agent}, then follow any sign-in prompt.", {
                agent: providerName,
              })
            : gt("Press Enter to sign in to {agent}.", { agent: providerName });

  return (
    <SetupTerminal
      session={{
        environmentId,
        threadId: AGENT_SETUP_THREAD_ID,
        terminalId,
        cwd,
        providerInstanceId: provider.instanceId,
        label:
          kind === "install"
            ? gt("Install {agent}", { agent: providerName })
            : gt("Sign in to {agent}", { agent: providerName }),
        keybindings,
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
              <T>Check status</T>
            </Button>
          )}
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Close setup terminal")}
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

function ReadyWelcomeView({
  botId,
  botName,
  botAppearance,
  botState,
  readyAgentCount,
  projectsCount,
  botsCount,
  onTriggerPrompt,
}: {
  readonly botId: string;
  readonly botName: string;
  readonly botAppearance: Bot["appearance"] | undefined;
  readonly botState: ReturnType<typeof useBotStatus>["state"];
  readonly readyAgentCount: number;
  readonly projectsCount: number;
  readonly botsCount: number;
  readonly onTriggerPrompt: (prompt: string) => void;
}) {
  const gt = useGT();

  const quickActions: ReadonlyArray<{
    readonly id: DefaultBotQuickActionId;
    readonly title: string;
    readonly description: string;
    readonly prompt: string;
    readonly icon: typeof BotIcon;
  }> = [
    {
      id: "create-bot",
      title: gt("Create a Bot"),
      description: gt(
        "Set up a dedicated specialist Bot with its own instructions, model, and memory.",
      ),
      prompt: gt(
        "Help me create a new specialist Bot. Ask what role it should play, then configure its name, instructions, model, and memory.",
      ),
      icon: BotIcon,
    },
    {
      id: "import-projects",
      title: gt("Import Projects"),
      description: gt("Scan local folders and IDE/CLI history, or clone a Git repository."),
      prompt: gt(
        "Help me import projects into Botvis. Scan my local directories and external IDE or CLI history, or help me clone a Git repository.",
      ),
      icon: FolderGit2Icon,
    },
    {
      id: "software-settings",
      title: gt("Software Settings"),
      description: gt("Review and update theme, default model, workspace, and task preferences."),
      prompt: gt(
        "Show my current Botvis software settings and help me adjust theme, default model, workspace, or task preferences.",
      ),
      icon: SlidersHorizontalIcon,
    },
    {
      id: "configure-agents",
      title: gt("Configure Agents"),
      description: gt(
        "Check coding agent status, import local CLI accounts, or sign in to another agent.",
      ),
      prompt: gt(
        "Inspect my configured coding agents, check for local CLI accounts to import, and help me sign in to or add another agent.",
      ),
      icon: CpuIcon,
    },
  ];

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-4 py-10 sm:px-6">
      <div className="flex flex-col items-center text-center">
        <div className="flex size-16 items-center justify-center rounded-2xl border border-border/60 bg-card/70 shadow-xs">
          <BotAvatar id={botId} appearance={botAppearance} state={botState} active size={50} />
        </div>
        <div className="mt-4 flex items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">{botName}</h1>
          <Badge variant="secondary" size="sm">
            <T>Default</T>
          </Badge>
        </div>
        <p className="mt-2 max-w-lg text-sm leading-relaxed text-muted-foreground">
          <T>
            Your unified entry point to Botvis. Ask me to create specialist Bots, import projects,
            adjust software settings, or configure your coding agents.
          </T>
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2.5 py-1">
            <span className="size-1.5 rounded-full bg-success-foreground" aria-hidden />
            {gt("{count, plural, one {# agent ready} other {# agents ready}}", {
              count: readyAgentCount,
            })}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2.5 py-1">
            {gt("{count, plural, one {# project} other {# projects}}", { count: projectsCount })}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2.5 py-1">
            {gt("{count, plural, one {# bot} other {# bots}}", { count: botsCount })}
          </span>
        </div>
      </div>

      <div className="mt-7 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {quickActions.map((action) => {
          const Icon = action.icon;
          return (
            <button
              key={action.id}
              type="button"
              data-default-bot-action={action.id}
              onClick={() => onTriggerPrompt(action.prompt)}
              className="group flex cursor-pointer items-start gap-3 rounded-xl border border-border/70 bg-card/50 p-3.5 text-left transition-colors outline-none hover:border-foreground/20 hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span
                aria-hidden
                className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background text-muted-foreground transition-colors group-hover:text-foreground"
              >
                <Icon className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2 text-sm font-medium text-foreground">
                  <span className="truncate">{action.title}</span>
                  <ArrowRightIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-100"
                  />
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                  {action.description}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
