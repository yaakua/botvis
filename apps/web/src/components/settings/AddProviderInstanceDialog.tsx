import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { m as resolveMessage } from "~/i18n/messages";
import { GetTokenIcon } from "../Icons";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import {
  CheckIcon,
  ChevronDownIcon,
  FileJsonIcon,
  FolderSearchIcon,
  KeyRoundIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { useBotvisText } from "@botvis/web";
import { hasBotvisFeature } from "../../product/ProductSlots";
import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";
import {
  type AcpRegistrySearchAgent,
  AuthProvidersManageScope,
  ProviderInstanceId,
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderImportCodexAccountsResult,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  isManagedDriverAllowed,
} from "@t3tools/contracts";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";

import { cn } from "../../lib/utils";
import { useEnvironmentProviders } from "../../state/environments";
import { managedInstanceLocks, useManagedPolicy } from "../../state/managedPolicy";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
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
import { CodexJsonImportSection, type LoadedJsonFile } from "./CodexJsonImportSection";
import {
  buildCodexJsonImportPreview,
  collectExistingCodexSummaries,
  defaultSelectedPreviewRowIds,
  toCodexImportEntryInput,
  type CodexJsonImportPreviewValidItem,
} from "./CodexJsonImportSection.logic";
import {
  DiscoveredLocalAccountRow,
  discoveredLocalAccountKey,
  sortDiscoveredLocalAccounts,
  useDiscoveredLocalAccounts,
} from "./DiscoveredLocalAccountsSection";
import { ProviderEnvironmentSection } from "./ProviderInstanceCard";
import { useSecretSources } from "./SecretSourceInput";
import {
  CustomApiEndpointSection,
  DEFAULT_CUSTOM_API_ENDPOINT_DRAFT,
  deriveCustomEndpointDefaultLabel,
  hasCustomApiKeyValue,
  isValidCustomApiBaseUrl,
  type CustomApiEndpointDraft,
} from "./CustomApiEndpointSection";
import {
  GetTokenRelayConnectSection,
  useGetTokenRelayConnect,
} from "./GetTokenRelayConnectSection";

const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("codex");
const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");
const GUIDED_SIGN_IN_DRIVERS = new Set<string>([
  "codex",
  "antigravity",
  "cursor",
  "claudeAgent",
  "opencode",
  "grok",
  "kiro",
]);
// Drivers whose new accounts auto-isolate their CLI home directory and sign in directly via CLI.
const DIRECT_CLI_SIGN_IN_DRIVERS = new Set<string>(["codex", "claudeAgent"]);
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
  readonly value: ProviderDriverKind | "";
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
  /** Preselects a third-party relay when adding another account to that relay group. */
  readonly initialRelay?: "gettoken" | undefined;
}

export function AddProviderInstanceDialog({
  open,
  environmentId,
  environmentLabel,
  onOpenChange,
  onCreated,
  showMoreProviders: initialShowMoreProviders = false,
  initialDriver,
  initialRelay,
}: AddProviderInstanceDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const t = useBotvisText();
  const settings = useEnvironmentSettings(environmentId);
  const secretSources = useSecretSources(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const providersByEnvironment = useEnvironmentProviders();
  const importCodexAccounts = useAtomCommand(serverEnvironment.importCodexAccounts, {
    reportFailure: false,
  });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const managedPolicy = useManagedPolicy(environmentId);
  const featuredDriverOptions = FEATURED_DRIVER_OPTIONS.filter((option) =>
    isManagedDriverAllowed(managedPolicy, option.driverKind),
  );
  const moreDriverOptions = MORE_DRIVER_OPTIONS.filter((option) =>
    isManagedDriverAllowed(managedPolicy, option.driverKind),
  );
  const acpRegistryAllowed = isManagedDriverAllowed(managedPolicy, ACP_REGISTRY_DRIVER_KIND);
  const codexAllowed = isManagedDriverAllowed(managedPolicy, ProviderDriverKind.make("codex"));
  const claudeAllowed = isManagedDriverAllowed(
    managedPolicy,
    ProviderDriverKind.make("claudeAgent"),
  );
  const getTokenRelayAllowed = codexAllowed || claudeAllowed;

  const [wizardStep, setWizardStep] = useState(0);
  const [selectedRelay, setSelectedRelay] = useState<"gettoken" | null>(() =>
    initialRelay === "gettoken" && getTokenRelayAllowed ? "gettoken" : null,
  );
  const [addMode, setAddMode] = useState<"local" | "json" | "custom" | "new">("local");
  const [customEndpointDraft, setCustomEndpointDraft] = useState<CustomApiEndpointDraft>(
    DEFAULT_CUSTOM_API_ENDPOINT_DRAFT,
  );
  const [jsonFiles, setJsonFiles] = useState<ReadonlyArray<LoadedJsonFile>>([]);
  const [jsonPastedText, setJsonPastedText] = useState("");
  const [jsonSelectionOverrides, setJsonSelectionOverrides] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [isImportingJsonAccounts, setIsImportingJsonAccounts] = useState(false);
  const [jsonImportResult, setJsonImportResult] =
    useState<ProviderImportCodexAccountsResult | null>(null);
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
    !createdInstanceId && wizardStep === 0 && !(isAcpRegistry && isManualAcpConfiguration);
  // Searches while Show more is closed, so the fold opens on results.
  const registry = useAcpRegistrySearch(environmentId, showRegistrySearch);
  const isPreparingRegistryAgent = registry.preparingId !== null;
  const driverSettingsFields = deriveProviderSettingsFields(driverOption, undefined, m);

  const configDraft = configByDriver[driver] ?? EMPTY_CONFIG_DRAFT;
  const isLocalAcp = isAcpRegistry && isManualAcpConfiguration && configDraft.source === "local";
  const hasConfigStep =
    !isAcpRegistry && !DIRECT_CLI_SIGN_IN_DRIVERS.has(driver) && driverSettingsFields.length > 0;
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
  const getTokenRelay = useGetTokenRelayConnect({
    environmentId,
    active: open && wizardStep === 0 && selectedRelay === "gettoken",
    codexAllowed,
    claudeAllowed,
    onImported: (result) => {
      if (result.codexInstanceId) {
        onCreated?.(result.codexInstanceId, ProviderDriverKind.make("codex"));
      }
      if (result.claudeInstanceId) {
        onCreated?.(result.claudeInstanceId, ProviderDriverKind.make("claudeAgent"));
      }
      onOpenChange(false);
    },
  });
  const isGetTokenRelaySelected = wizardStep === 0 && selectedRelay === "gettoken";

  const selectDriver = (value: string) => {
    if (selectedRelay !== null) {
      getTokenRelay.reset();
    }
    setSelectedRelay(null);
    setDriver(ProviderDriverKind.make(value));
    setAddMode("local");
    setCustomEndpointDraft(DEFAULT_CUSTOM_API_ENDPOINT_DRAFT);
    setIsManualAcpConfiguration(false);
    setHasAttemptedSubmit(false);
    setJsonImportResult(null);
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
  const canImportCodexJson = driver === "codex" && wizardStep === 0;
  const canConfigureCustomApi =
    (driver === "codex" || driver === "claudeAgent") && wizardStep === 0;
  const effectiveAddMode: "local" | "json" | "custom" | "new" =
    canImportCodexJson && addMode === "json"
      ? "json"
      : canConfigureCustomApi && addMode === "custom"
        ? "custom"
        : hasReadyLocalAccounts && addMode === "local"
          ? "local"
          : "new";
  const isImportingLocal = wizardStep === 0 && effectiveAddMode === "local";
  const isImportingJson = wizardStep === 0 && effectiveAddMode === "json";
  const isConfiguringCustom = wizardStep === 0 && effectiveAddMode === "custom";
  const customApiCanSubmit =
    isConfiguringCustom &&
    isValidCustomApiBaseUrl(customEndpointDraft.apiBaseUrl) &&
    customEndpointDraft.apiKeyValid &&
    hasCustomApiKeyValue(customEndpointDraft.apiKey);

  const environmentProviders = providersByEnvironment.get(environmentId) ?? [];
  const existingCodexSummaries = collectExistingCodexSummaries({
    serverProviders: environmentProviders,
    providerInstances: settings.providerInstances,
    localAccounts: localAccounts.allowedAccounts,
  });
  const [jsonPreviewNowMs] = useState(() => Date.now());
  const jsonPreviewItems = isImportingJson
    ? buildCodexJsonImportPreview({
        files: jsonFiles,
        pastedText: jsonPastedText,
        existingCodexProviders: existingCodexSummaries,
        nowMs: jsonPreviewNowMs,
      })
    : [];
  const defaultJsonSelectedRowIds = defaultSelectedPreviewRowIds(jsonPreviewItems);
  const jsonSelectedRowIds = new Set<string>();
  for (const item of jsonPreviewItems) {
    if (item.kind !== "valid") continue;
    const override = jsonSelectionOverrides[item.rowId];
    if (override !== undefined ? override : defaultJsonSelectedRowIds.has(item.rowId)) {
      jsonSelectedRowIds.add(item.rowId);
    }
  }
  const selectedJsonPreviewItems = jsonPreviewItems.filter(
    (item): item is CodexJsonImportPreviewValidItem =>
      item.kind === "valid" && jsonSelectedRowIds.has(item.rowId),
  );

  const resetJsonImport = () => {
    setJsonFiles([]);
    setJsonPastedText("");
    setJsonSelectionOverrides({});
    setJsonImportResult(null);
  };

  const handleToggleJsonRow = (rowId: string, checked: boolean) => {
    setJsonSelectionOverrides((previous) => ({ ...previous, [rowId]: checked }));
  };

  const handleToggleSelectAllJson = () => {
    const validItems = jsonPreviewItems.filter((item) => item.kind === "valid");
    const allSelected =
      validItems.length > 0 && validItems.every((item) => jsonSelectedRowIds.has(item.rowId));
    const next: Record<string, boolean> = {};
    for (const item of validItems) {
      next[item.rowId] = !allSelected;
    }
    setJsonSelectionOverrides(next);
  };

  const handleImportJsonAccounts = async () => {
    if (
      isImportingJsonAccounts ||
      selectedJsonPreviewItems.length === 0 ||
      !readEnvironmentScope(environmentId, AuthProvidersManageScope)
    ) {
      return;
    }
    setIsImportingJsonAccounts(true);
    const entries = selectedJsonPreviewItems.map((item) => toCodexImportEntryInput(item.account));
    const result = await importCodexAccounts({
      environmentId,
      input: { accounts: entries },
    });
    setIsImportingJsonAccounts(false);

    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Could not import Codex accounts"),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt("The Codex account import failed."),
      });
      return;
    }

    setJsonImportResult(result.value);
    if (result.value.created > 0 || result.value.updated > 0) {
      void refreshProviders({ environmentId, input: { fresh: true } });
      localAccounts.triggerRescan();
      toastManager.add({
        type: result.value.failed > 0 ? "warning" : "success",
        title: gt("Codex accounts imported"),
        description: gt("{created} created, {updated} updated, {failed} failed.", {
          created: result.value.created,
          updated: result.value.updated,
          failed: result.value.failed,
        }),
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt("Could not import Codex accounts"),
        description: gt("All {count} account(s) failed to import.", {
          count: result.value.failed,
        }),
      });
    }
  };

  const supportsGuidedSignIn = GUIDED_SIGN_IN_DRIVERS.has(driver);
  const antigravityUsesApiCredentials =
    driver === "antigravity" &&
    (configDraft.authMethod === "gemini-api-key" || configDraft.authMethod === "agent-platform");
  const manualSaveContinuesToSignIn =
    (isAcpRegistry && !isLocalAcp) ||
    (driver === "antigravity" && !antigravityUsesApiCredentials) ||
    driver === "cursor";
  const showWizardSteps =
    !isGetTokenRelaySelected &&
    !isImportingLocal &&
    !isImportingJson &&
    !isConfiguringCustom &&
    (createdInstanceId !== null ||
      (isAcpRegistry && !isLocalAcp) ||
      hasConfigStep ||
      supportsGuidedSignIn);

  const handleSaveCustomEndpoint = async () => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    if (isSaving || createdInstanceId) return;
    setHasAttemptedSubmit(true);
    if (!customApiCanSubmit) return;

    const normalizedBaseUrl = customEndpointDraft.apiBaseUrl.trim().replace(/\/+$/, "");
    const targetLabel =
      customEndpointDraft.displayName.trim() ||
      deriveCustomEndpointDefaultLabel(driver, driverOption.label, normalizedBaseUrl);
    const targetInstanceId = deriveAvailableInstanceId(
      (candidateLabel) => deriveInstanceId(driver, candidateLabel),
      targetLabel,
      existingIds,
    );
    const apiKeyValue =
      typeof customEndpointDraft.apiKey === "string"
        ? customEndpointDraft.apiKey.trim()
        : customEndpointDraft.apiKey;

    const config: Record<string, unknown> =
      driver === "codex"
        ? {
            setupMode: "existing",
            apiBaseUrl: normalizedBaseUrl || "https://api.openai.com/v1",
          }
        : normalizedBaseUrl
          ? { apiBaseUrl: normalizedBaseUrl }
          : {};

    const environment: ProviderInstanceEnvironmentVariable[] =
      driver === "codex"
        ? [{ name: "OPENAI_API_KEY", value: apiKeyValue, sensitive: true }]
        : [
            {
              name: customEndpointDraft.claudeAuthHeader,
              value: apiKeyValue,
              sensitive: true,
            },
            ...(customEndpointDraft.defaultModel.trim()
              ? [
                  {
                    name: "ANTHROPIC_MODEL",
                    value: customEndpointDraft.defaultModel.trim(),
                    sensitive: false,
                  },
                ]
              : []),
          ];

    await persistInstance({
      targetDriver: driver,
      targetLabel,
      targetInstanceId,
      config,
      environment,
      continueToSignIn: false,
      providerLabel: driverOption.label,
    });
  };

  const handleSave = async (options?: { readonly forceSignIn?: boolean }) => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    if (isSaving || createdInstanceId) return;
    setHasAttemptedSubmit(true);
    if (isAcpRegistry && acpSelectionError !== null) return;

    const baseLabel = isLocalAcp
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
      baseLabel,
      existingIds,
    );
    const targetLabel =
      !isAcpRegistry && baseLabel === driverOption.label
        ? resolveProviderInstanceDisplayName({
            instanceId: ProviderInstanceId.make(targetInstanceId),
            driver,
            displayName: baseLabel,
          })
        : baseLabel;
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
                  value={isGetTokenRelaySelected ? "" : driver}
                  disabled={
                    isPreparingRegistryAgent ||
                    localAccounts.isAdding ||
                    isImportingJsonAccounts ||
                    getTokenRelay.isImporting
                  }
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
                        value={isGetTokenRelaySelected ? "" : driver}
                        disabled={
                          isPreparingRegistryAgent ||
                          localAccounts.isAdding ||
                          isImportingJsonAccounts ||
                          getTokenRelay.isImporting
                        }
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

              {wizardStep === 0 && getTokenRelayAllowed ? (
                <div className="grid gap-2 pt-3">
                  <div
                    id="add-instance-relay-label"
                    className="text-sm font-medium text-foreground"
                  >
                    {gt("Third-party relays")}
                  </div>
                  <div
                    role="radiogroup"
                    aria-labelledby="add-instance-relay-label"
                    className="grid grid-cols-1 sm:grid-cols-2"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={isGetTokenRelaySelected}
                      disabled={
                        isPreparingRegistryAgent ||
                        localAccounts.isAdding ||
                        isImportingJsonAccounts ||
                        getTokenRelay.isImporting
                      }
                      onClick={() => {
                        setSelectedRelay("gettoken");
                        setHasAttemptedSubmit(false);
                      }}
                      data-checked={isGetTokenRelaySelected ? "" : undefined}
                      className="relative flex cursor-pointer items-center gap-3 rounded-lg bg-card px-3 py-2.5 text-left text-muted-foreground outline-none ring-1 ring-black/5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-checked:bg-primary/8 data-checked:text-foreground data-checked:ring-2 data-checked:ring-inset data-checked:ring-primary data-checked:hover:bg-primary/8 dark:bg-white/3 dark:ring-white/5 dark:hover:bg-white/5 dark:data-checked:bg-primary/15 dark:data-checked:ring-primary dark:data-checked:hover:bg-primary/15"
                    >
                      <span className="inline-flex size-5 shrink-0 items-center justify-center text-foreground">
                        <GetTokenIcon className="size-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground">
                          GetToken
                        </span>
                        <span className="block truncate text-2xs text-muted-foreground">
                          <T>Third-party API relay</T>
                        </span>
                      </span>
                      {isGetTokenRelaySelected ? (
                        <span
                          className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
                          aria-hidden
                        >
                          <CheckIcon className="size-3.5 shrink-0" />
                        </span>
                      ) : null}
                    </button>
                  </div>
                </div>
              ) : null}

              {isGetTokenRelaySelected ? (
                <div className="pt-3">
                  <GetTokenRelayConnectSection
                    controller={getTokenRelay}
                    codexAllowed={codexAllowed}
                    claudeAllowed={claudeAllowed}
                    disabled={!canManageProviders || getTokenRelay.isImporting}
                  />
                </div>
              ) : null}

              {wizardStep === 0 &&
              !isGetTokenRelaySelected &&
              (hasReadyLocalAccounts || canImportCodexJson || canConfigureCustomApi) ? (
                <div className="grid min-w-0 gap-3 pt-4">
                  <ToggleGroup
                    value={[effectiveAddMode]}
                    onValueChange={(nextValue) => {
                      const nextMode = nextValue[0];
                      if (
                        nextMode === "local" ||
                        nextMode === "json" ||
                        nextMode === "custom" ||
                        nextMode === "new"
                      ) {
                        setAddMode(nextMode);
                        setHasAttemptedSubmit(false);
                      }
                    }}
                    className={cn(
                      "grid w-full",
                      hasReadyLocalAccounts && canImportCodexJson && canConfigureCustomApi
                        ? "grid-cols-2 sm:grid-cols-4"
                        : (hasReadyLocalAccounts && canImportCodexJson) ||
                            (hasReadyLocalAccounts && canConfigureCustomApi) ||
                            (canImportCodexJson && canConfigureCustomApi)
                          ? "grid-cols-3"
                          : "grid-cols-2",
                    )}
                    aria-label={gt("Add method")}
                  >
                    {hasReadyLocalAccounts ? (
                      <ToggleGroupItem
                        value="local"
                        disabled={localAccounts.isAdding || isImportingJsonAccounts}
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
                    ) : null}
                    {canImportCodexJson ? (
                      <ToggleGroupItem
                        value="json"
                        disabled={localAccounts.isAdding || isImportingJsonAccounts}
                        className="w-full justify-center"
                      >
                        <FileJsonIcon aria-hidden className="size-3.5" />
                        <span>
                          <T>Import JSON</T>
                        </span>
                      </ToggleGroupItem>
                    ) : null}
                    {canConfigureCustomApi ? (
                      <ToggleGroupItem
                        value="custom"
                        disabled={localAccounts.isAdding || isImportingJsonAccounts}
                        className="w-full justify-center"
                      >
                        <KeyRoundIcon aria-hidden className="size-3.5" />
                        <span>
                          <T>API key</T>
                        </span>
                      </ToggleGroupItem>
                    ) : null}
                    <ToggleGroupItem
                      value="new"
                      disabled={localAccounts.isAdding || isImportingJsonAccounts}
                      className="w-full justify-center"
                    >
                      <T>Set up new</T>
                    </ToggleGroupItem>
                  </ToggleGroup>

                  {effectiveAddMode === "local" && hasReadyLocalAccounts ? (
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

                  {effectiveAddMode === "json" ? (
                    <>
                      <CodexJsonImportSection
                        files={jsonFiles}
                        pastedText={jsonPastedText}
                        previewItems={jsonPreviewItems}
                        selectedRowIds={jsonSelectedRowIds}
                        isImporting={isImportingJsonAccounts}
                        result={jsonImportResult}
                        onAddFiles={(loaded) => {
                          setJsonImportResult(null);
                          setJsonSelectionOverrides({});
                          setJsonFiles((previous) => [...previous, ...loaded]);
                        }}
                        onRemoveFile={(id) => {
                          setJsonImportResult(null);
                          setJsonSelectionOverrides({});
                          setJsonFiles((previous) => previous.filter((file) => file.id !== id));
                        }}
                        onPastedTextChange={(value) => {
                          setJsonImportResult(null);
                          setJsonSelectionOverrides({});
                          setJsonPastedText(value);
                        }}
                        onToggleRow={handleToggleJsonRow}
                        onToggleSelectAll={handleToggleSelectAllJson}
                        onClearAll={resetJsonImport}
                      />
                      {hasBotvisFeature &&
                      jsonImportResult !== null &&
                      (jsonImportResult.created > 0 || jsonImportResult.updated > 0) ? (
                        <div className="mt-3 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs text-foreground">
                          <span>
                            {t(
                              "Optional: official ChatGPT Codex accounts can also pair a ChatGPT Dot web companion (independent quota) inside the account card or ",
                              "可选：官方 ChatGPT Codex 账号可在账号卡片内按需开启 ChatGPT Dot 网页伴生助手（独立额度），或前往 ",
                            )}
                          </span>
                          <Link
                            to="/settings/providers"
                            onClick={() => onOpenChange(false)}
                            className="font-medium text-primary underline underline-offset-2"
                          >
                            {t("Settings -> Model Setup", "设置 -> 智能体提供方")}
                          </Link>
                          <span>{t(".", "。")}</span>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                  {effectiveAddMode === "custom" ? (
                    <CustomApiEndpointSection
                      driver={driver}
                      draft={customEndpointDraft}
                      disabled={isSaving}
                      showErrors={hasAttemptedSubmit}
                      secretSources={secretSources}
                      environmentId={environmentId}
                      onChange={setCustomEndpointDraft}
                    />
                  ) : null}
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
                isGetTokenRelaySelected ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Adds GetToken as a third-party relay provider.</T>
                  </span>
                ) : isImportingLocal ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Reuses existing local sign-ins without logging in again.</T>
                  </span>
                ) : isImportingJson ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Stores isolated Codex credentials with owner-only permissions.</T>
                  </span>
                ) : isConfiguringCustom ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Creates an isolated profile and discovers models via /v1/models.</T>
                  </span>
                ) : undefined
              }
            >
              {isImportingJson && jsonImportResult !== null ? (
                <>
                  <Button variant="outline" size="sm" onClick={resetJsonImport}>
                    <T>Import more</T>
                  </Button>
                  <Button size="sm" onClick={() => onOpenChange(false)}>
                    <T>Done</T>
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant={wizardStep === 0 ? "ghost-muted" : "outline"}
                    size="sm"
                    disabled={
                      isSaving ||
                      isPreparingRegistryAgent ||
                      localAccounts.isAdding ||
                      isImportingJsonAccounts
                    }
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
                  {isGetTokenRelaySelected ? (
                    getTokenRelay.mode === "apikey" ? (
                      <Button
                        size="sm"
                        disabled={!getTokenRelay.canSaveApiKey || !canManageProviders}
                        onClick={() => void getTokenRelay.submitApiKey()}
                      >
                        {getTokenRelay.isImporting ? gt("Adding...") : gt("Add GetToken")}
                      </Button>
                    ) : getTokenRelay.phase.kind === "approved" ? (
                      <Button
                        size="sm"
                        disabled={!getTokenRelay.canImport || !canManageProviders}
                        onClick={() => void getTokenRelay.submitImport()}
                      >
                        {getTokenRelay.isImporting ? gt("Importing…") : gt("Import providers")}
                      </Button>
                    ) : getTokenRelay.phase.kind === "idle" ||
                      getTokenRelay.phase.kind === "denied" ||
                      getTokenRelay.phase.kind === "expired" ||
                      getTokenRelay.phase.kind === "error" ? (
                      <Button
                        size="sm"
                        disabled={!canManageProviders}
                        onClick={() => void getTokenRelay.startLogin()}
                      >
                        {gt("Sign in with GetToken")}
                      </Button>
                    ) : null
                  ) : isImportingLocal ? (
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
                  ) : isImportingJson ? (
                    <Button
                      size="sm"
                      disabled={
                        isImportingJsonAccounts ||
                        selectedJsonPreviewItems.length === 0 ||
                        !canManageProviders
                      }
                      onClick={() => void handleImportJsonAccounts()}
                    >
                      {isImportingJsonAccounts ? (
                        gt("Importing…")
                      ) : selectedJsonPreviewItems.length > 0 ? (
                        <T>
                          Import selected (<Var>{selectedJsonPreviewItems.length}</Var>)
                        </T>
                      ) : (
                        <T>Import selected</T>
                      )}
                    </Button>
                  ) : isConfiguringCustom ? (
                    <Button
                      size="sm"
                      disabled={isSaving || !customApiCanSubmit || !canManageProviders}
                      onClick={() => void handleSaveCustomEndpoint()}
                    >
                      {isSaving ? gt("Adding...") : gt("Add instance")}
                    </Button>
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
                </>
              )}
            </WizardFooter>
          </>
        )}
      </WizardPopup>
    </Dialog>
  );
}
