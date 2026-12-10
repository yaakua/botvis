import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { m as resolveMessage } from "~/i18n/messages";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { CheckIcon, ChevronDownIcon, FolderSearchIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";
import {
  type AcpRegistrySearchAgent,
  AuthProvidersManageScope,
  ProviderInstanceId,
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  isManagedDriverAllowed,
} from "@t3tools/contracts";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";

import { cn } from "../../lib/utils";
import { managedInstanceLocks, useManagedPolicy } from "../../state/managedPolicy";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { ChatGptConnectionButton } from "./ChatGptConnectionButton";
import { Dialog } from "../ui/dialog";
import { Badge } from "../ui/badge";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { RadioGroup } from "../ui/radio-group";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { providerClients } from "./providerDriverMeta";
import { SettingsGroup } from "./SettingsGroup";
import { ProviderSettingsForm, deriveProviderSettingsFields } from "./ProviderSettingsForm";
import { WizardPanel, WizardPopup, WizardHeader, WizardFooter } from "../ui/wizard";
import {
  ADD_PROVIDER_WIZARD_STEPS,
  ACP_REGISTRY_WIZARD_STEPS,
  resolveAcpRegistryWizardNavigation,
  resolveWizardNavigation,
  type WizardNavigation,
} from "./AddProviderInstanceDialog.logic";
import { AddProviderInstanceWizardSteps } from "./AddProviderInstanceWizardSteps";
import { AcpRegistrySearchStep, useAcpRegistrySearch } from "./AcpRegistrySearchStep";
import { ProviderWizardAuthenticationStep } from "./ProviderWizardAuthenticationStep";
import { resolveOfficialAcpRegistryIconUrl } from "./AcpRegistryIcon";
import { AddManagedCodexAccountDialog } from "./CodexSetupSection";
import {
  DiscoveredLocalAccountRow,
  discoveredLocalAccountKey,
  sortDiscoveredLocalAccounts,
  useDiscoveredLocalAccounts,
} from "./DiscoveredLocalAccountsSection";
import { MultipleAccountsNote } from "./MultipleAccountsNote";
import { ProviderEnvironmentSection } from "./ProviderInstanceCard";
import { useSecretSources } from "./SecretSourceInput";

const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("codex");
const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");
const GUIDED_SIGN_IN_DRIVERS = new Set<string>([
  "antigravity",
  "cursor",
  "claudeAgent",
  "opencode",
  "grok",
  "kiro",
]);
const DEFAULT_DRIVER_OPTION = providerClients.definitions[0]!;
const DRIVER_OPTIONS = providerClients.definitions.filter(
  (option) => option.driverKind !== ACP_REGISTRY_DRIVER_KIND,
);
const FEATURED_DRIVER_OPTIONS = DRIVER_OPTIONS.filter((option) => option.featured !== false);
const MORE_DRIVER_OPTIONS = DRIVER_OPTIONS.filter((option) => option.featured === false);
const EMPTY_CONFIG_DRAFT: Record<string, unknown> = {};

function ProviderOptionGrid({
  options,
  value,
  disabled,
  onValueChange,
  ...labelProps
}: {
  readonly options: ReadonlyArray<ProviderClientDefinition>;
  readonly value: ProviderDriverKind;
  readonly disabled: boolean;
  readonly onValueChange: (value: string) => void;
  readonly "aria-label"?: string;
  readonly "aria-labelledby"?: string;
}) {
  return (
    <RadioGroup
      {...labelProps}
      disabled={disabled}
      value={value}
      onValueChange={onValueChange}
      className="grid grid-cols-1 sm:grid-cols-2"
    >
      {options.map((option) => (
        <RadioPrimitive.Root
          key={option.driverKind}
          value={option.driverKind}
          className="relative flex cursor-pointer items-center gap-3 rounded-lg bg-card px-3 py-3 text-left text-muted-foreground outline-none ring-1 ring-black/5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-checked:bg-primary/8 data-checked:text-foreground data-checked:ring-2 data-checked:ring-inset data-checked:ring-primary data-checked:hover:bg-primary/8 dark:bg-white/3 dark:ring-white/5 dark:hover:bg-white/5 dark:data-checked:bg-primary/15 dark:data-checked:ring-primary dark:data-checked:hover:bg-primary/15"
        >
          <ProviderInstanceIcon
            driverKind={option.driverKind}
            displayName={option.label}
            iconClassName="size-4"
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {option.label}
          </span>
          <RadioPrimitive.Indicator
            className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
            aria-hidden
          >
            <CheckIcon className="size-3.5 shrink-0" />
          </RadioPrimitive.Indicator>
          {option.badgeLabel ? (
            <Badge variant="warning" size="sm">
              {option.badgeLabel}
            </Badge>
          ) : null}
        </RadioPrimitive.Root>
      ))}
    </RadioGroup>
  );
}

interface AddProviderInstanceDialogProps {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => void;
  /** Opens with "Show more" expanded, so the ACP Registry search is in view. */
  readonly showMoreProviders?: boolean;
  /** Preselects a specific provider driver when adding another account to that agent group. */
  readonly initialDriver?: ProviderDriverKind | undefined;
}

export function AddProviderInstanceDialog({
  open,
  environmentId,
  environmentLabel,
  onOpenChange,
  onCreated,
  showMoreProviders: initialShowMoreProviders = false,
  initialDriver,
}: AddProviderInstanceDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const secretSources = useSecretSources(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);

  const [wizardStep, setWizardStep] = useState(0);
  const [addMode, setAddMode] = useState<"local" | "new">("local");
  const [addingChatGptAccount, setAddingChatGptAccount] = useState(false);
  // Drivers the administrator's policy leaves out are not offered at all.
  const managedPolicy = useManagedPolicy(environmentId);
  const featuredDriverOptions = FEATURED_DRIVER_OPTIONS.filter((option) =>
    isManagedDriverAllowed(managedPolicy, option.driverKind),
  );
  const moreDriverOptions = MORE_DRIVER_OPTIONS.filter((option) =>
    isManagedDriverAllowed(managedPolicy, option.driverKind),
  );
  const acpRegistryAllowed = isManagedDriverAllowed(managedPolicy, ACP_REGISTRY_DRIVER_KIND);
  const [driver, setDriver] = useState<ProviderDriverKind>(() => {
    if (
      initialDriver !== undefined &&
      isManagedDriverAllowed(managedPolicy, initialDriver) &&
      (featuredDriverOptions.some((option) => option.driverKind === initialDriver) ||
        moreDriverOptions.some((option) => option.driverKind === initialDriver) ||
        (initialDriver === ACP_REGISTRY_DRIVER_KIND && acpRegistryAllowed))
    ) {
      return initialDriver;
    }
    return (
      (featuredDriverOptions[0] ?? moreDriverOptions[0])?.driverKind ??
      (acpRegistryAllowed ? ACP_REGISTRY_DRIVER_KIND : DEFAULT_DRIVER_KIND)
    );
  });
  const [selectedAcp, setSelectedAcp] = useState<AcpRegistrySearchAgent | null>(null);
  const [localEnvironment, setLocalEnvironment] = useState<
    ReadonlyArray<ProviderInstanceEnvironmentVariable>
  >([]);
  const [isManualAcpConfiguration, setIsManualAcpConfiguration] = useState(false);
  const [showMoreProviders, setShowMoreProviders] = useState(
    () =>
      initialShowMoreProviders ||
      (initialDriver !== undefined &&
        (initialDriver === ACP_REGISTRY_DRIVER_KIND ||
          moreDriverOptions.some((option) => option.driverKind === initialDriver))),
  );
  const [configByDriver, setConfigByDriver] = useState<Record<string, Record<string, unknown>>>({});
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [createdInstanceId, setCreatedInstanceId] = useState<ProviderInstanceId | null>(null);

  // Reserve Codex/Claude default ids because they run before configuration; other unconfigured slots are
  // available.
  const existingIds = new Set([
    "codex",
    "claudeAgent",
    ...Object.keys(settings.providerInstances ?? {}),
  ]);

  const driverOption = providerClients.get(driver) ?? DEFAULT_DRIVER_OPTION;
  const isAcpRegistry = driver === ACP_REGISTRY_DRIVER_KIND;
  const showRegistrySearch =
    !createdInstanceId &&
    !addingChatGptAccount &&
    wizardStep === 0 &&
    !(isAcpRegistry && isManualAcpConfiguration);
  // Searches while Show more is closed, so the fold opens on results.
  const registry = useAcpRegistrySearch(environmentId, showRegistrySearch);
  const isPreparingRegistryAgent = registry.preparingId !== null;
  const driverSettingsFields = deriveProviderSettingsFields(driverOption, undefined, m);

  const configDraft = configByDriver[driver] ?? EMPTY_CONFIG_DRAFT;
  const isLocalAcp = isAcpRegistry && isManualAcpConfiguration && configDraft.source === "local";
  const hasConfigStep = !isAcpRegistry && driverSettingsFields.length > 0;
  const localCommandPath =
    typeof configDraft.commandPath === "string" ? configDraft.commandPath.trim() : "";
  const manualAgentId = typeof configDraft.agentId === "string" ? configDraft.agentId.trim() : "";
  const acpSelectionError = isLocalAcp
    ? localCommandPath.length > 0
      ? null
      : gt("Executable is required.")
    : selectedAcp !== null || (isManualAcpConfiguration && manualAgentId.length > 0)
      ? null
      : gt("Select an ACP or configure one manually.");
  const wizardStepSummaries = isAcpRegistry
    ? ([selectedAcp?.name ?? (manualAgentId || null), null] as const)
    : ([driverOption.label, null] as const);
  const setConfigDraft = (config: Record<string, unknown> | undefined) => {
    setConfigByDriver((existing) => {
      const next = { ...existing };
      if (config === undefined || Object.keys(config).length === 0) {
        delete next[driver];
      } else {
        next[driver] = config;
      }
      return next;
    });
  };
  const selectDriver = (value: string) => {
    setDriver(ProviderDriverKind.make(value));
    setAddMode("local");
    setIsManualAcpConfiguration(false);
    setHasAttemptedSubmit(false);
  };

  const applyWizardNavigation = (navigation: WizardNavigation) => {
    if (isSaving || isPreparingRegistryAgent || createdInstanceId) return;
    if (navigation.kind === "blocked") {
      setHasAttemptedSubmit(true);
    }
    if (isAcpRegistry && !isLocalAcp && navigation.kind === "navigate" && navigation.step === 1) {
      void handleSave();
      return;
    }
    setWizardStep(navigation.step);
  };

  const navigateToStep = (requestedStep: number) => {
    applyWizardNavigation(
      isAcpRegistry
        ? resolveAcpRegistryWizardNavigation(wizardStep, requestedStep, {
            selectionError: acpSelectionError,
          })
        : resolveWizardNavigation(wizardStep, requestedStep, ADD_PROVIDER_WIZARD_STEPS.length),
    );
  };

  const persistInstance = async ({
    targetDriver,
    targetLabel,
    targetInstanceId,
    config,
    environment,
    continueToSignIn,
    providerLabel,
  }: {
    readonly targetDriver: ProviderDriverKind;
    readonly targetLabel: string;
    readonly targetInstanceId: string;
    readonly config: Record<string, unknown>;
    readonly environment?: ReadonlyArray<ProviderInstanceEnvironmentVariable>;
    readonly continueToSignIn: boolean;
    readonly providerLabel: string;
  }) => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    if (isSaving || createdInstanceId) return;

    const hasConfig = Object.keys(config).length > 0;
    const nextInstance: ProviderInstanceConfig = {
      driver: targetDriver,
      enabled: true,
      ...(targetLabel.trim().length > 0 ? { displayName: targetLabel.trim() } : {}),
      ...(hasConfig ? { config } : {}),
      ...(environment && environment.length > 0 ? { environment } : {}),
    };
    const brandedId = ProviderInstanceId.make(targetInstanceId);
    setIsSaving(true);
    const result = await persistProviderInstance({
      operation: "create",
      instanceId: brandedId,
      instance: nextInstance,
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setIsSaving(false);
      toastManager.add({
        type: "error",
        title: gt("Could not add provider instance"),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt("The settings update failed."),
      });
      return;
    }
    onCreated?.(brandedId, targetDriver);
    if (continueToSignIn) {
      setCreatedInstanceId(brandedId);
      setIsSaving(false);
      setWizardStep(1);
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Provider instance added"),
      description: gt("{provider} instance ''{instanceId}'' was added.", {
        provider: providerLabel,
        instanceId: targetInstanceId,
      }),
    });
    onOpenChange(false);
  };

  const handleAcpPrepared = (agent: AcpRegistrySearchAgent) => {
    setDriver(ACP_REGISTRY_DRIVER_KIND);
    const nextLabel = agent.name;
    const registryIconUrl = resolveOfficialAcpRegistryIconUrl(agent.icon);
    const nextInstanceId = deriveAvailableInstanceId(
      (candidateLabel) => deriveInstanceId(ACP_REGISTRY_DRIVER_KIND, candidateLabel),
      nextLabel,
      existingIds,
    );
    const nextConfig: Record<string, unknown> = {
      agentId: agent.id,
      distribution: "auto",
      ...(registryIconUrl ? { registryIconUrl } : {}),
    };
    setSelectedAcp(agent);
    setIsManualAcpConfiguration(false);
    setConfigByDriver((existing) => ({
      ...existing,
      [ACP_REGISTRY_DRIVER_KIND]: nextConfig,
    }));
    setHasAttemptedSubmit(false);
    void persistInstance({
      targetDriver: ACP_REGISTRY_DRIVER_KIND,
      targetLabel: nextLabel,
      targetInstanceId: nextInstanceId,
      config: nextConfig,
      continueToSignIn: true,
      providerLabel: nextLabel,
    });
  };

  const handleManualAcpConfiguration = () => {
    setDriver(ACP_REGISTRY_DRIVER_KIND);
    setSelectedAcp(null);
    setIsManualAcpConfiguration(true);
    setConfigByDriver((existing) => {
      const next = { ...existing };
      delete next[ACP_REGISTRY_DRIVER_KIND];
      return next;
    });
    setHasAttemptedSubmit(false);
  };

  const handleLocalAcpConfiguration = () => {
    setDriver(ACP_REGISTRY_DRIVER_KIND);
    setSelectedAcp(null);
    setIsManualAcpConfiguration(true);
    setConfigByDriver((existing) => ({
      ...existing,
      [ACP_REGISTRY_DRIVER_KIND]: { source: "local", commandArgs: [] },
    }));
    setLocalEnvironment([]);
    setHasAttemptedSubmit(false);
  };

  // A policy that owns this driver's launch settings also rules out ChatGPT's own runtime.
  const driverLocks = managedInstanceLocks(managedPolicy, driver, m);

  const allowedLocalDrivers = new Set([
    ...featuredDriverOptions.map((option) => option.driverKind),
    ...moreDriverOptions.map((option) => option.driverKind),
  ]);
  const localAccounts = useDiscoveredLocalAccounts({
    environmentId,
    open: open && wizardStep === 0,
    allowedDrivers: allowedLocalDrivers,
    autoSelectMode: "single-only",
    onAdded: (added) => {
      const last = added.at(-1);
      if (last) onCreated?.(last.instanceId, last.driver);
      onOpenChange(false);
    },
  });
  const driverLocalAccounts = isAcpRegistry
    ? []
    : sortDiscoveredLocalAccounts(
        localAccounts.allowedAccounts.filter((account) => account.driver === driver),
      );
  const readyDriverLocalAccounts = driverLocalAccounts.filter(
    (account) => !account.alreadyConfigured,
  );
  const selectedDriverLocalAccounts = readyDriverLocalAccounts.filter((account) =>
    localAccounts.selectedKeys.has(discoveredLocalAccountKey(account)),
  );
  const allReadyDriverAccountsSelected =
    readyDriverLocalAccounts.length > 0 &&
    selectedDriverLocalAccounts.length === readyDriverLocalAccounts.length;
  const hasReadyLocalAccounts =
    !isAcpRegistry && wizardStep === 0 && readyDriverLocalAccounts.length > 0;
  const effectiveAddMode: "local" | "new" = hasReadyLocalAccounts ? addMode : "new";
  const isImportingLocal = wizardStep === 0 && effectiveAddMode === "local";
  const supportsGuidedSignIn = GUIDED_SIGN_IN_DRIVERS.has(driver);
  const antigravityUsesApiCredentials =
    driver === "antigravity" &&
    (configDraft.authMethod === "gemini-api-key" || configDraft.authMethod === "agent-platform");
  const manualSaveContinuesToSignIn =
    (isAcpRegistry && !isLocalAcp) ||
    (driver === "antigravity" && !antigravityUsesApiCredentials) ||
    driver === "cursor";
  const showWizardSteps =
    !isImportingLocal &&
    (createdInstanceId !== null ||
      (isAcpRegistry && !isLocalAcp) ||
      hasConfigStep ||
      supportsGuidedSignIn);

  const handleSave = async (options?: { readonly forceSignIn?: boolean }) => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    if (isSaving || createdInstanceId) return;
    setHasAttemptedSubmit(true);
    if (isAcpRegistry && acpSelectionError !== null) return;

    const targetLabel = isLocalAcp
      ? gt("Local ACP")
      : isAcpRegistry
        ? (selectedAcp?.name ?? manualAgentId)
        : driverOption.label;
    const targetInstanceId = deriveAvailableInstanceId(
      (candidateLabel) => {
        if (!candidateLabel.trim() || candidateLabel === driverOption.label) {
          return isAcpRegistry ? `${driver}_custom` : driver;
        }
        return deriveInstanceId(driver, candidateLabel);
      },
      targetLabel,
      existingIds,
    );
    const config =
      driver === "codex"
        ? { ...configByDriver[driver], setupMode: "existing" }
        : (configByDriver[driver] ?? {});

    await persistInstance({
      targetDriver: driver,
      targetLabel,
      targetInstanceId,
      config,
      ...(isLocalAcp && localEnvironment.length > 0 ? { environment: localEnvironment } : {}),
      continueToSignIn: Boolean(options?.forceSignIn) || manualSaveContinuesToSignIn,
      providerLabel: driverOption.label,
    });
  };

  if (addingChatGptAccount) {
    return (
      <AddManagedCodexAccountDialog
        environmentId={environmentId}
        onClose={() => onOpenChange(false)}
        onAccountCreated={(instanceId) => onCreated?.(instanceId, ProviderDriverKind.make("codex"))}
      />
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <WizardPopup size="wide">
        <WizardHeader
          title={gt("Add provider")}
          description={
            <T>
              Add an account or configure a provider on <Var>{environmentLabel}</Var>.
            </T>
          }
        >
          {!showWizardSteps ? null : isAcpRegistry ? (
            <AddProviderInstanceWizardSteps
              currentStep={wizardStep}
              summaries={wizardStepSummaries}
              steps={ACP_REGISTRY_WIZARD_STEPS}
              disabled={isSaving || isPreparingRegistryAgent || createdInstanceId !== null}
              prerequisite={{ step: 0, error: acpSelectionError }}
              onNavigation={applyWizardNavigation}
            />
          ) : createdInstanceId !== null || (supportsGuidedSignIn && wizardStep === 0) ? (
            <AddProviderInstanceWizardSteps
              currentStep={createdInstanceId !== null ? 1 : wizardStep}
              summaries={wizardStepSummaries}
              steps={ACP_REGISTRY_WIZARD_STEPS}
              disabled={isSaving || isPreparingRegistryAgent || createdInstanceId !== null}
              onNavigation={
                supportsGuidedSignIn && wizardStep === 0
                  ? (navigation) => {
                      if (navigation.kind === "navigate" && navigation.step === 1) {
                        void handleSave({ forceSignIn: true });
                      }
                    }
                  : applyWizardNavigation
              }
            />
          ) : (
            <AddProviderInstanceWizardSteps
              currentStep={wizardStep}
              summaries={wizardStepSummaries}
              disabled={isSaving || isPreparingRegistryAgent}
              onNavigation={applyWizardNavigation}
            />
          )}
        </WizardHeader>

        {createdInstanceId ? (
          <ProviderWizardAuthenticationStep
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={createdInstanceId}
            onFinish={() => onOpenChange(false)}
          />
        ) : (
          <>
            <WizardPanel>
              <div className={cn("grid gap-2", wizardStep !== 0 && "hidden")}>
                <div id="add-instance-driver-label" className="text-sm font-medium text-foreground">
                  {gt("Provider", { $context: "wizard step" })}
                </div>
                <ProviderOptionGrid
                  options={featuredDriverOptions}
                  value={driver}
                  disabled={isPreparingRegistryAgent || localAccounts.isAdding}
                  onValueChange={selectDriver}
                  aria-labelledby="add-instance-driver-label"
                />
              </div>

              {wizardStep === 0 && (moreDriverOptions.length > 0 || acpRegistryAllowed) ? (
                <Collapsible open={showMoreProviders} onOpenChange={setShowMoreProviders}>
                  <div className="flex pt-2">
                    <CollapsibleTrigger render={<Button variant="ghost-muted" size="xs" />}>
                      {showMoreProviders ? gt("Show less") : gt("Show more")}
                      <ChevronDownIcon
                        aria-hidden
                        className={cn("transition-transform", showMoreProviders && "rotate-180")}
                      />
                    </CollapsibleTrigger>
                  </div>
                  {/* WizardPanel already animates its height, so the fold opens without its own. */}
                  <CollapsiblePanel animate={false}>
                    <div className="space-y-4 pt-4">
                      <ProviderOptionGrid
                        options={moreDriverOptions}
                        value={driver}
                        disabled={isPreparingRegistryAgent || localAccounts.isAdding}
                        onValueChange={selectDriver}
                        aria-label={gt("More providers")}
                      />
                      {!acpRegistryAllowed ? null : (
                        <div className="flex items-center gap-3 text-xs text-muted-foreground">
                          <div aria-hidden className="flex-1 border-t border-border/70" />
                          <span>
                            <T>Or choose from ACP Registry</T>
                          </span>
                          <div aria-hidden className="flex-1 border-t border-border/70" />
                        </div>
                      )}
                      {!acpRegistryAllowed ? null : isAcpRegistry && isManualAcpConfiguration ? (
                        <div className="grid gap-4">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <h3 className="text-sm font-medium text-foreground">
                                {isLocalAcp ? gt("Local ACP command") : gt("Enter manually")}
                              </h3>
                              <p className="mt-0.5 text-xs text-muted-foreground">
                                {isLocalAcp
                                  ? gt("Run an installed ACP executable on {environment}.", {
                                      environment: environmentLabel,
                                    })
                                  : gt(
                                      "Enter an official registry ID and any local executable or auth override.",
                                    )}
                              </p>
                            </div>
                            <Button
                              onClick={() => {
                                setIsManualAcpConfiguration(false);
                                setHasAttemptedSubmit(false);
                              }}
                              size="xs"
                              variant="ghost"
                            >
                              <T>Search registry</T>
                            </Button>
                          </div>
                          <SettingsGroup variant="plain">
                            <ProviderSettingsForm
                              definition={driverOption}
                              value={configDraft}
                              idPrefix="add-provider-acpRegistry-manual"
                              variant="settings"
                              onChange={setConfigDraft}
                              environmentId={environmentId}
                            />
                            {isLocalAcp ? (
                              <ProviderEnvironmentSection
                                environment={localEnvironment}
                                onChange={setLocalEnvironment}
                                secretSources={secretSources}
                                environmentId={environmentId}
                              />
                            ) : null}
                          </SettingsGroup>
                          {isAcpRegistry && hasAttemptedSubmit && acpSelectionError ? (
                            <p className="text-2xs text-destructive">{acpSelectionError}</p>
                          ) : null}
                        </div>
                      ) : (
                        <>
                          <AcpRegistrySearchStep
                            environmentId={environmentId}
                            registry={registry}
                            providerInstances={settings.providerInstances}
                            onPrepared={handleAcpPrepared}
                            onManualConfiguration={handleManualAcpConfiguration}
                            onLocalConfiguration={handleLocalAcpConfiguration}
                          />
                          {isAcpRegistry && hasAttemptedSubmit && acpSelectionError ? (
                            <p className="mt-2 text-2xs text-destructive">{acpSelectionError}</p>
                          ) : null}
                        </>
                      )}
                    </div>
                  </CollapsiblePanel>
                </Collapsible>
              ) : null}

              {wizardStep === 0 && hasReadyLocalAccounts ? (
                <div className="grid min-w-0 gap-3 pt-4">
                  <ToggleGroup
                    value={[effectiveAddMode]}
                    onValueChange={(nextValue) => {
                      const nextMode = nextValue[0];
                      if (nextMode === "local" || nextMode === "new") {
                        setAddMode(nextMode);
                      }
                    }}
                    className="grid w-full grid-cols-2"
                    aria-label={gt("Add method")}
                  >
                    <ToggleGroupItem
                      value="local"
                      disabled={localAccounts.isAdding}
                      className="w-full justify-center"
                    >
                      <FolderSearchIcon aria-hidden className="size-3.5" />
                      <span>
                        <T>Import local</T>
                      </span>
                      <Badge variant="info" size="sm">
                        {readyDriverLocalAccounts.length}
                      </Badge>
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="new"
                      disabled={localAccounts.isAdding}
                      className="w-full justify-center"
                    >
                      <T>Set up new</T>
                    </ToggleGroupItem>
                  </ToggleGroup>

                  {effectiveAddMode === "local" ? (
                    <div className="min-w-0 rounded-lg border border-border/70 bg-muted/30 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-foreground">
                            <T>Detected local accounts</T>
                          </span>
                          <span className="text-2xs text-muted-foreground">
                            <T>Select accounts to import</T>
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {readyDriverLocalAccounts.length > 1 ? (
                            <Button
                              type="button"
                              variant="ghost-muted"
                              size="xs"
                              disabled={localAccounts.isScanning || localAccounts.isAdding}
                              onClick={() =>
                                localAccounts.toggleSelectAll(readyDriverLocalAccounts)
                              }
                            >
                              {allReadyDriverAccountsSelected
                                ? gt("Clear selection")
                                : gt("Select all ready")}
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost-muted"
                            size="xs"
                            disabled={localAccounts.isScanning || localAccounts.isAdding}
                            onClick={localAccounts.triggerRescan}
                          >
                            <RefreshCwIcon
                              aria-hidden
                              className={cn(localAccounts.isScanning && "animate-spin")}
                            />
                            {localAccounts.isScanning ? gt("Scanning…") : gt("Rescan")}
                          </Button>
                        </div>
                      </div>
                      <div className="mt-2.5 grid max-h-52 min-w-0 gap-1.5 overflow-x-hidden overflow-y-auto pr-0.5">
                        {driverLocalAccounts.map((account) => {
                          const key = discoveredLocalAccountKey(account);
                          const checked =
                            !account.alreadyConfigured && localAccounts.selectedKeys.has(key);
                          return (
                            <DiscoveredLocalAccountRow
                              key={key}
                              account={account}
                              checked={checked}
                              disabled={account.alreadyConfigured || localAccounts.isAdding}
                              variant="card"
                              onCheckedChange={(nextChecked) =>
                                localAccounts.toggleAccount(account, nextChecked)
                              }
                            />
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {wizardStep === 0 ? (
                <div className="pt-3 empty:hidden">
                  <MultipleAccountsNote environmentId={environmentId} driver={driver} />
                </div>
              ) : null}

              {hasConfigStep ? (
                <SettingsGroup variant="plain" className={cn(wizardStep !== 1 && "hidden")}>
                  <ProviderSettingsForm
                    definition={driverOption}
                    value={configDraft}
                    idPrefix={`add-provider-${driver}`}
                    variant="settings"
                    onChange={setConfigDraft}
                    managed={
                      driverLocks && { keys: driverLocks.configKeys, reason: driverLocks.reason }
                    }
                    environmentId={environmentId}
                  />
                </SettingsGroup>
              ) : null}
            </WizardPanel>

            <WizardFooter
              leading={
                isImportingLocal ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Reuses existing local sign-ins without logging in again.</T>
                  </span>
                ) : undefined
              }
            >
              <Button
                variant={wizardStep === 0 ? "ghost-muted" : "outline"}
                size="sm"
                disabled={isSaving || isPreparingRegistryAgent || localAccounts.isAdding}
                onClick={() => {
                  if (wizardStep === 0) {
                    onOpenChange(false);
                    return;
                  }
                  setWizardStep((step) => Math.max(0, step - 1));
                }}
              >
                {wizardStep === 0 ? gt("Cancel") : gt("Back")}
              </Button>
              {isImportingLocal ? (
                <Button
                  size="sm"
                  disabled={
                    localAccounts.isAdding ||
                    selectedDriverLocalAccounts.length === 0 ||
                    !canManageProviders
                  }
                  onClick={() => void localAccounts.addAccounts(selectedDriverLocalAccounts)}
                >
                  {localAccounts.isAdding ? (
                    gt("Adding…")
                  ) : selectedDriverLocalAccounts.length > 0 ? (
                    <T>
                      Import selected (<Var>{selectedDriverLocalAccounts.length}</Var>)
                    </T>
                  ) : (
                    <T>Import selected</T>
                  )}
                </Button>
              ) : wizardStep === 0 && driver === "codex" ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => navigateToStep(1)}>
                    <T>Configure manually</T>
                  </Button>
                  {driverLocks?.configKeys.has("setupMode") ? null : (
                    <ChatGptConnectionButton
                      size="sm"
                      onClick={() => setAddingChatGptAccount(true)}
                    />
                  )}
                </>
              ) : wizardStep === 0 && supportsGuidedSignIn ? (
                <>
                  {hasConfigStep ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isSaving || isPreparingRegistryAgent}
                      onClick={() => navigateToStep(1)}
                    >
                      <T>Configure manually</T>
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    disabled={isSaving || isPreparingRegistryAgent || !canManageProviders}
                    onClick={() => void handleSave({ forceSignIn: true })}
                  >
                    {isSaving ? gt("Adding...") : gt("Continue to sign-in")}
                  </Button>
                </>
              ) : wizardStep === 0 && hasConfigStep ? (
                <Button
                  size="sm"
                  disabled={isPreparingRegistryAgent}
                  onClick={() => navigateToStep(1)}
                >
                  <T>Next</T>
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={isSaving || isPreparingRegistryAgent || !canManageProviders}
                  onClick={() => void handleSave()}
                >
                  {isSaving
                    ? gt("Adding...")
                    : manualSaveContinuesToSignIn
                      ? gt("Continue to sign-in")
                      : gt("Add instance")}
                </Button>
              )}
            </WizardFooter>
          </>
        )}
      </WizardPopup>
    </Dialog>
  );
}
