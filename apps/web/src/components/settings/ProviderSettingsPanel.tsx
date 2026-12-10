import { SettingsGroup } from "./SettingsGroup";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import {
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  AuthOrchestrationReadScope,
} from "@t3tools/contracts";
import { useEnvironmentScope, readEnvironmentScope } from "../../state/session";
import { useAtomValue } from "@effect/atom-react";
import { connectionErrorText, connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { managedRuntimeModeDenial } from "@t3tools/client-runtime/contract-labels";
import {
  errorDisplayMessage,
  safeErrorLogAttributes,
  thrownErrorMessage,
} from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  defaultInstanceIdForDriver,
  type EnvironmentId,
  type AcpRegistryUrlAuthAction,
  isManagedDriverAllowed,
  isProviderDriverKind,
  type ModelSelection,
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  type ProjectId,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
  resolveEnvironmentMachineKind,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  getBackgroundActivityPresetSettings,
  resolveServerBackgroundActivitySettings,
} from "@t3tools/shared/backgroundActivitySettings";
import {
  isAutoSwitchableDriver,
  summarizeProviderAccountQuota,
} from "@t3tools/shared/providerAccountSwitch";
import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Result from "effect/Result";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DownloadIcon,
  FolderSearchIcon,
  LogInIcon,
  PlusIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { m as resolveNow, type MessageResolver } from "../../i18n/messages";

import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import {
  getProviderStatusKey,
  isManagedOpenCodeBinaryPath,
  PROVIDER_STATUS_STYLES,
  providerRowCanUpdateAll,
  withoutManagedOpenCodeNote,
} from "./providerStatus";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useUpdateEnvironmentSettings,
  useUpdateEnvironmentModelPreferences,
  useToggleEnvironmentModelFavorite,
} from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { ensureLocalApi } from "../../localApi";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { cn } from "../../lib/utils";
import {
  getCustomModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import {
  useEnvironments,
  usePrimaryEnvironmentId,
  type EnvironmentPresentation,
} from "../../state/environments";
import {
  EMPTY_SERVER_PROVIDERS,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../state/server";
import { useEnvironmentSessionState } from "../../state/session";
import { useProjects } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import {
  ConnectionStatusDot,
  connectionPhaseDotClassName,
  connectionPhasePingClassName,
} from "../ConnectionStatusDot";
import {
  isProviderSettingsUpdateCandidate,
  isProviderUpdateActive,
  type ProviderSettingsUpdateCandidate,
} from "../ProviderUpdateLaunchNotification.logic";
import { ProviderUpdatesAction } from "../ProviderUpdatesAction";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";
import { DiscoveredLocalAccountsSection } from "./DiscoveredLocalAccountsSection";
import { useManagedPolicy } from "~/state/managedPolicy";
import { ExpandableText } from "./ExpandableText";
import { IntervalSecondsField } from "./IntervalSecondsField";
import { ProviderInstanceCard } from "./ProviderInstanceCard";
import { useSecretSources } from "./SecretSourceInput";
import { TextGeneratorsSettings } from "./TextGeneratorsSettings";
import { UsageProviderSettings } from "./UsageProviderSettings";
import { ProviderSetupSection, readAntigravityAuthMethod } from "./ProviderSetupSection";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { CodexSetupSection, CodexManagedRuntimeFields } from "./CodexSetupSection";
import { readCodexSetupMode } from "./CodexSetupSection.logic";
import {
  ManagedCliQuickInstallButton,
  ProviderCategoryCliBar,
  ProviderCliSetupSection,
} from "./ProviderCliRuntimeControl";
import {
  resolveProviderCliAction,
  resolveProviderGroupCliAction,
} from "./providerCliRuntime.logic";
import { providerClients } from "./providerDriverMeta";
import { useSearchableSetting } from "./settingsSearch";
import { CompactIdleThreadsRow } from "./SettingsPanels";
import {
  backgroundActivityOverrideSettings,
  buildProviderInstanceUpdatePatch,
  durationToSeconds,
  PROVIDER_HEALTH_INTERVAL_STEP_SECONDS,
} from "./SettingsPanels.logic";
import {
  PolicyTooltip,
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  useSettingsSearchTargetId,
} from "./settingsLayout";
import {
  buildDefaultAgentModelSelectionForDriver,
  buildDefaultAgentModelSelectionForInstance,
  buildDefaultModelSelectionOverridePatch,
  buildDefaultRuntimeModeOverridePatch,
  buildProviderEnvironmentOptions,
  buildProviderInstanceOverridePatch,
  classifyProviderEnvironmentAccess,
  isProviderSettingsEnvironmentAvailable,
  type ProviderEnvironmentAccess,
  type ProviderOperateAccess,
  resolveEffectiveDefaultAgentDriver,
  resolveRemoteOperateAccess,
  resolveSelectedProviderEnvironmentId,
} from "./ProviderSettingsPanel.logic";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { TraitsPicker } from "../chat/TraitsPicker";
import {
  groupProviderAccountEntries,
  isProviderInstanceDeletable,
  type ProviderDetailSection,
  type ProviderSettingsView,
  resolveProviderAccountDescriptor,
  splitProviderCategoryRows,
  summarizeProviderAccounts,
} from "./providerAccounts.logic";

function providerInstanceName(instance: ProviderInstanceConfig): string {
  return (
    instance.displayName?.trim() ||
    providerClients.get(instance.driver)?.label ||
    String(instance.driver)
  );
}

async function confirmProviderInstanceRemoval(
  question: string,
  consequence = "",
): Promise<boolean> {
  const message = `${question}\n${resolveNow(msg("Its saved settings, including any custom binary path, will be removed."))}${consequence}`;
  const confirmed = await settlePromise(() =>
    ensureLocalApi().dialogs.confirm(message, { variant: "destructive" }),
  );
  return confirmed._tag === "Success" && confirmed.value;
}

function modelListChanges(current: ReadonlyArray<string>, next: ReadonlyArray<string>) {
  const currentSet = new Set(current);
  const nextSet = new Set(next.map((model) => model.trim()).filter(Boolean));
  return [...new Set([...currentSet, ...nextSet])]
    .filter((model) => currentSet.has(model) !== nextSet.has(model))
    .map((model) => ({ model, selected: nextSet.has(model) }));
}

function providerConfigString(config: unknown, key: string): string | null {
  if (config === null || typeof config !== "object") return null;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

const PROVIDER_SETTINGS = providerClients.definitions.map((definition) => ({
  provider: definition.driverKind,
  hasDefaultInstance: definition.hasDefaultInstance !== false,
}));

function configuredBinaryPath(config: unknown): string {
  if (config === null || typeof config !== "object" || !("binaryPath" in config)) return "";
  return typeof config.binaryPath === "string" ? config.binaryPath.trim() : "";
}

// Subscribe only in the label because every status push restamps all providers' checkedAt.
function ProviderLastChecked({
  environmentId,
  driver,
}: {
  readonly environmentId: EnvironmentId;
  readonly driver?: ProviderDriverKind | undefined;
}) {
  const serverProviders =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const scopedProviders =
    driver !== undefined
      ? serverProviders.filter((provider) => provider.driver === driver)
      : serverProviders;
  const lastCheckedAt =
    scopedProviders.length > 0
      ? scopedProviders.reduce((latest, provider) => {
          const timestamp =
            provider.usageLimits?.checkedAt && provider.usageLimits.checkedAt > provider.checkedAt
              ? provider.usageLimits.checkedAt
              : provider.checkedAt;
          return timestamp > latest ? timestamp : latest;
        }, scopedProviders[0]!.usageLimits?.checkedAt ?? scopedProviders[0]!.checkedAt)
      : null;
  const lastCheckedRelative = useRelativeTimeState(lastCheckedAt);
  const gt = useGT();

  if (lastCheckedRelative.status === "missing") {
    return null;
  }

  if (lastCheckedRelative.status === "invalid") {
    return (
      <span>
        <T>Checked unavailable</T>
      </span>
    );
  }

  return (
    <span>
      {lastCheckedRelative.suffix ? (
        <T context="the time is an elapsed time such as 5m">
          Checked{" "}
          <span className="font-mono tabular-nums">
            <Var>{lastCheckedRelative.value}</Var>
          </span>{" "}
          ago
        </T>
      ) : (
        gt("Checked {time}", { time: lastCheckedRelative.value })
      )}
    </span>
  );
}

const T3_CONNECT_NAME = "Botvis Connect";

function providerEnvironmentDetail(
  environment: EnvironmentPresentation,
  resolve: MessageResolver,
): string {
  if (environment.entry.target._tag === "PrimaryConnectionTarget")
    return resolve(msg("Primary device"));
  if (environment.relayManaged) return T3_CONNECT_NAME;
  if (environment.entry.target._tag === "SshConnectionTarget") return "SSH";
  if (isDesktopLocalConnectionTarget(environment.entry.target)) return resolve(msg("Local device"));
  return environment.displayUrl ?? resolve(msg("Remote device"));
}

const providerPlaceholderHeightClassName = "min-h-64";

function SubpageBackHeader({
  backLabel,
  onBack,
  trailing,
}: {
  readonly backLabel: string;
  readonly onBack: () => void;
  readonly trailing?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-1">
      <Button type="button" size="xs" variant="ghost-muted" onClick={onBack}>
        <ArrowLeftIcon aria-hidden />
        <span>{backLabel}</span>
      </Button>
      {trailing ? <div className="flex min-w-0 items-center gap-2">{trailing}</div> : null}
    </div>
  );
}

function ProviderSettingsPlaceholder({
  deviceTabs,
  icon,
  title,
  description,
  children,
}: {
  readonly deviceTabs?: ReactNode;
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  const searchableSetting = useSearchableSetting();
  return (
    <SettingsSection {...searchableSetting("providers")} variant="plain">
      {deviceTabs ? (
        <div className="flex min-h-11 min-w-0 items-center px-3 sm:px-4">{deviceTabs}</div>
      ) : null}
      <SettingsGroup
        divided={false}
        className={cn(
          providerPlaceholderHeightClassName,
          "flex items-center justify-center overflow-hidden",
        )}
      >
        <Empty>
          <EmptyMedia variant="icon">{icon}</EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{title}</EmptyTitle>
            <EmptyDescription>{description}</EmptyDescription>
          </EmptyHeader>
          {children ? <EmptyContent className="max-w-xl">{children}</EmptyContent> : null}
        </Empty>
      </SettingsGroup>
    </SettingsSection>
  );
}

function EnvironmentUnavailablePlaceholder({
  environment,
  access,
  deviceTabs,
}: {
  readonly environment: EnvironmentPresentation;
  readonly access: Exclude<ProviderEnvironmentAccess, { kind: "editable" | "read-only" }>;
  readonly deviceTabs?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const isLoading = access.kind === "loading";
  const title = isLoading
    ? gt("Loading provider settings")
    : access.kind === "error"
      ? gt("Could not connect to this device")
      : gt("Provider settings are unavailable");
  const description = isLoading
    ? access.reason === "permissions"
      ? gt("Checking what this session is allowed to change.")
      : gt("Waiting for {environment}''s configuration.", { environment: environment.label })
    : connectionStatusTitle(environment.connection, m);
  const error = isLoading ? null : connectionErrorText(environment.connection, m);
  // Wedged devices can remain here indefinitely; a spinner would continuously repaint.
  return (
    <ProviderSettingsPlaceholder
      deviceTabs={deviceTabs}
      icon={
        <EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(environment.serverConfig)} />
      }
      title={title}
      description={description}
    >
      {error ? (
        <ExpandableText
          key={environment.environmentId}
          text={error}
          className="w-full text-left font-mono text-xs leading-relaxed text-muted-foreground"
        />
      ) : null}
    </ProviderSettingsPlaceholder>
  );
}

interface ProviderSettingsTarget {
  readonly environmentId?: EnvironmentId;
  readonly instanceId?: ProviderInstanceId;
  readonly activeView?: ProviderSettingsView;
  readonly onNavigateView?: (next: ProviderSettingsView) => void;
  readonly scoped?: boolean;
  readonly environmentIds?: readonly EnvironmentId[];
  readonly projectIds?: readonly ProjectId[];
}

export function ProviderSettingsPanel(target: ProviderSettingsTarget) {
  return (
    <SettingsPageContainer className="@container/providers gap-8">
      <ProviderSettingsPanelContent key={target.environmentId ?? ""} {...target} />
    </SettingsPageContainer>
  );
}

function ProviderSettingsPanelContent(target: ProviderSettingsTarget) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const { environments, isReady } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const searchTargetId = useSettingsSearchTargetId();
  const options = buildProviderEnvironmentOptions(
    environments,
    primaryEnvironmentId,
    target.environmentIds,
  );
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(
    target.environmentId ?? primaryEnvironmentId,
  );
  const targetEnvironmentMissing =
    target.environmentId !== undefined &&
    selectedEnvironmentId === target.environmentId &&
    !options.some((environment) => environment.environmentId === target.environmentId);
  const effectiveEnvironmentId =
    target.scoped || targetEnvironmentMissing
      ? target.environmentId
      : resolveSelectedProviderEnvironmentId(options, selectedEnvironmentId, primaryEnvironmentId);
  const selectedEnvironment =
    options.find((environment) => environment.environmentId === effectiveEnvironmentId) ?? null;
  const selectedEnvironmentCanRenderSettings =
    selectedEnvironment !== null &&
    isProviderSettingsEnvironmentAvailable({
      connectionPhase: selectedEnvironment.connection.phase,
      hasServerConfig: selectedEnvironment.serverConfig !== null,
    });
  const searchableEnvironmentId = options.find((environment) =>
    isProviderSettingsEnvironmentAvailable({
      connectionPhase: environment.connection.phase,
      hasServerConfig: environment.serverConfig !== null,
    }),
  )?.environmentId;
  let searchRedirectEnvironmentId: EnvironmentId | undefined;
  {
    if (
      !target.scoped &&
      (searchTargetId === searchableSetting("provider-health-check-interval").id ||
        searchTargetId === searchableSetting("usage-providers").id) &&
      !selectedEnvironmentCanRenderSettings &&
      searchableEnvironmentId !== undefined
    ) {
      searchRedirectEnvironmentId = searchableEnvironmentId;
    }
  }
  if (
    searchRedirectEnvironmentId !== undefined &&
    searchRedirectEnvironmentId !== selectedEnvironmentId
  ) {
    setSelectedEnvironmentId(searchRedirectEnvironmentId);
  }
  const onlyPrimaryDevice =
    options.length === 1 && options[0]?.entry.target._tag === "PrimaryConnectionTarget";
  const deviceTabs =
    !target.scoped && !onlyPrimaryDevice && options.length > 0 ? (
      <ScrollArea radius="none" hideScrollbars scrollFade className="h-11 min-w-0 flex-1">
        <ToggleGroup
          aria-label={gt("Devices")}
          variant="segmented"
          className="my-2"
          value={effectiveEnvironmentId ? [effectiveEnvironmentId] : []}
          onValueChange={(next) => {
            const environment = options.find((option) => option.environmentId === next[0]);
            if (environment) setSelectedEnvironmentId(environment.environmentId);
          }}
        >
          {options.map((environment) => {
            const machine = resolveEnvironmentMachineKind(environment.serverConfig);
            const detail = providerEnvironmentDetail(environment, m);
            const statusText = connectionStatusTitle(environment.connection, m);
            return (
              <Tooltip key={environment.environmentId}>
                <TooltipTrigger
                  render={
                    <Toggle value={environment.environmentId}>
                      <EnvironmentMachineIcon
                        kind={machine}
                        className="size-3.5 shrink-0"
                        aria-hidden
                      />
                      <span className="max-w-40 truncate">{environment.label}</span>
                      {environment.connection.phase !== "connected" ? (
                        <ConnectionStatusDot
                          dotClassName={connectionPhaseDotClassName(environment.connection.phase)}
                          pingClassName={connectionPhasePingClassName(environment.connection.phase)}
                        />
                      ) : null}
                      <span className="sr-only">
                        {detail}, {statusText}
                      </span>
                    </Toggle>
                  }
                />
                <TooltipPopup side="top">
                  {detail} · {statusText}
                </TooltipPopup>
              </Tooltip>
            );
          })}
        </ToggleGroup>
      </ScrollArea>
    ) : null;

  return (
    <>
      {targetEnvironmentMissing ? (
        <ProviderSettingsPlaceholder
          deviceTabs={deviceTabs}
          icon={<EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(null)} />}
          title={gt("Device unavailable")}
          description={gt(
            "Reconnect this device to set up its provider, or select another device.",
          )}
        />
      ) : null}
      {options.length === 0 && !targetEnvironmentMissing ? (
        <ProviderSettingsPlaceholder
          icon={<EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(null)} />}
          title={isReady ? gt("No connected devices") : gt("Loading devices")}
          description={
            isReady
              ? gt("Connect an execution environment before configuring providers.")
              : gt("Reading connected execution environments.")
          }
        />
      ) : null}

      {selectedEnvironment ? (
        <RemoteSessionGatedProviderSettings
          key={selectedEnvironment.environmentId}
          environment={selectedEnvironment}
          deviceTabs={deviceTabs}
          targetInstanceId={
            target.environmentId === undefined ||
            selectedEnvironment.environmentId === target.environmentId
              ? target.instanceId
              : undefined
          }
          activeView={target.activeView}
          onNavigateView={target.onNavigateView}
          projectIds={target.projectIds ?? []}
        />
      ) : null}
    </>
  );
}

function RemoteSessionGatedProviderSettings({
  environment,
  deviceTabs,
  targetInstanceId,
  activeView,
  onNavigateView,
  projectIds,
}: {
  readonly environment: EnvironmentPresentation;
  readonly deviceTabs?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  readonly activeView?: ProviderSettingsView | undefined;
  readonly onNavigateView?: ((next: ProviderSettingsView) => void) | undefined;
  readonly projectIds: readonly ProjectId[];
}) {
  const sessionState = useEnvironmentSessionState(environment.environmentId);
  const operateAccess = resolveRemoteOperateAccess({
    session: sessionState.data,
    isPending: sessionState.isPending,
    hasError: sessionState.hasError,
  });
  return (
    <AccessGatedProviderSettings
      environment={environment}
      operateAccess={operateAccess}
      deviceTabs={deviceTabs}
      targetInstanceId={targetInstanceId}
      activeView={activeView}
      onNavigateView={onNavigateView}
      projectIds={projectIds}
    />
  );
}

function AccessGatedProviderSettings({
  environment,
  operateAccess,
  deviceTabs,
  targetInstanceId,
  activeView,
  onNavigateView,
  projectIds,
}: {
  readonly environment: EnvironmentPresentation;
  readonly operateAccess: ProviderOperateAccess;
  readonly deviceTabs?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  readonly activeView?: ProviderSettingsView | undefined;
  readonly onNavigateView?: ((next: ProviderSettingsView) => void) | undefined;
  readonly projectIds: readonly ProjectId[];
}) {
  const access = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: environment.serverConfig !== null,
    operateAccess,
  });
  if (access.kind !== "editable" && access.kind !== "read-only") {
    return (
      <EnvironmentUnavailablePlaceholder
        environment={environment}
        access={access}
        deviceTabs={deviceTabs}
      />
    );
  }
  return (
    <EnvironmentProviderSettings
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
      readOnly={access.kind === "read-only"}
      deviceTabs={deviceTabs}
      targetInstanceId={targetInstanceId}
      activeView={activeView}
      onNavigateView={onNavigateView}
      projectIds={projectIds}
    />
  );
}

const NO_PROJECT_IDS: readonly ProjectId[] = [];
const NO_FAVORITES: UnifiedSettings["favorites"] = [];
const AUTO_SWITCH_DEFAULT_ACCOUNT_VALUE = "__auto_switch__";

export function EnvironmentProviderSettings({
  environmentId,
  environmentLabel,
  readOnly = false,
  deviceTabs,
  targetInstanceId,
  activeView,
  onNavigateView,
  projectIds = NO_PROJECT_IDS,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly deviceTabs?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  readonly activeView?: ProviderSettingsView | undefined;
  readonly onNavigateView?: ((next: ProviderSettingsView) => void) | undefined;
  readonly projectIds?: readonly ProjectId[];
  readonly readOnly?: boolean;
}) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const managedPolicy = useManagedPolicy(environmentId);
  // A policy that allows no provider leaves nothing to add.
  const canAddProvider =
    !readOnly && managedPolicy?.limits?.providers?.allowedDrivers?.length !== 0;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canRefreshProviders = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const updateModelPreferences = useUpdateEnvironmentModelPreferences(environmentId);
  const toggleModelFavorite = useToggleEnvironmentModelFavorite(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const serverProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const platformOs = serverConfig?.environment.platform.os ?? "darwin";
  // Hide overrides on older servers that silently ignore providerInstances patches.
  const supportsProjectProviderOverrides =
    serverConfig?.environment.capabilities.projectProviderInstanceOverrides === true;
  const refreshServerProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, {
    reportFailure: false,
  });
  const uninstallAcpRegistryManagedBinary = useAtomCommand(
    serverEnvironment.uninstallAcpRegistryManagedBinary,
    { reportFailure: false },
  );
  const acceptAcpRegistryUrlAuth = useAtomCommand(serverEnvironment.acceptAcpRegistryUrlAuth, {
    reportFailure: false,
  });
  const [isRefreshingProviders, setIsRefreshingProviders] = useState(false);
  const [isAddInstanceDialogOpen, setIsAddInstanceDialogOpen] = useState(false);
  const [addInstanceInitialDriver, setAddInstanceInitialDriver] = useState<
    ProviderDriverKind | undefined
  >(undefined);
  const [localScanDismissed, setLocalScanDismissed] = useState(false);
  const [isLocalScanBannerVisible, setIsLocalScanBannerVisible] = useState(false);
  const [localScanSignal, setLocalScanSignal] = useState(0);
  const [globalAdvancedOpen, setGlobalAdvancedOpen] = useState(false);
  const searchTargetId = useSettingsSearchTargetId();
  const isGlobalAdvancedSearchTarget =
    searchTargetId === searchableSetting("usage-providers").id ||
    searchTargetId === searchableSetting("text-generators").id ||
    searchTargetId === searchableSetting("provider-health-check-interval").id ||
    searchTargetId === "compact-idle-threads";
  const effectiveGlobalAdvancedOpen = globalAdvancedOpen || isGlobalAdvancedSearchTarget;
  const [localView, setLocalView] = useState<ProviderSettingsView>(() =>
    targetInstanceId ? { kind: "instance", instanceId: targetInstanceId } : { kind: "overview" },
  );
  const currentView = activeView ?? localView;
  const navigateView = useStableCallback((next: ProviderSettingsView) => {
    const scroller = document.querySelector<HTMLElement>("[data-settings-page-scroll]");
    if (scroller) scroller.scrollTop = 0;
    if (onNavigateView) {
      onNavigateView(next);
      return;
    }
    setLocalView(next);
  });
  const allowedDiscoveryDrivers = new Set(
    providerClients.definitions
      .filter((option) => isManagedDriverAllowed(managedPolicy, option.driverKind))
      .map((option) => option.driverKind),
  );
  const [updatingProviderInstanceIds, setUpdatingProviderInstanceIds] = useState<
    ReadonlySet<ProviderInstanceId>
  >(() => new Set());
  const [refreshingInstanceIds, setRefreshingInstanceIds] = useState<
    ReadonlySet<ProviderInstanceId>
  >(() => new Set());
  const [quotaNow, setQuotaNow] = useState(() => Date.now());
  const refreshingRef = useRef(false);
  const refreshingInstanceIdsRef = useRef<Set<ProviderInstanceId>>(new Set());
  const updatingInstanceIdsRef = useRef<Set<ProviderInstanceId>>(new Set());

  const acceptUrlAuthentication = useStableCallback(
    (instanceId: ProviderInstanceId, action: AcpRegistryUrlAuthAction) => {
      void acceptAcpRegistryUrlAuth({
        environmentId,
        input: { instanceId, elicitationId: action.elicitationId },
      }).then((result) => {
        if (result._tag === "Success" && !result.value.accepted) {
          toastManager.add({
            type: "warning",
            title: gt("Authentication request expired"),
            description: gt("Refresh the provider and start the authentication flow again."),
          });
          return;
        }
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: gt("Could not continue authentication"),
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, resolveNow) ?? error.message)
                : gt("The authentication request expired."),
          });
        }
      });
    },
  );

  const visibleProviderSettings = PROVIDER_SETTINGS.filter(
    (providerSettings) =>
      providerSettings.provider !== "cursor" ||
      serverProviders.some(
        (provider) =>
          provider.instanceId === defaultInstanceIdForDriver(ProviderDriverKind.make("cursor")),
      ),
  );
  const resolvedBackgroundActivity = resolveServerBackgroundActivitySettings(settings);
  const providerHealthPreset = getBackgroundActivityPresetSettings(
    resolvedBackgroundActivity.profile,
  ).providerHealthRefreshInterval;
  const providerHealthRefreshIntervalSeconds = durationToSeconds(
    resolvedBackgroundActivity.providerHealthRefreshInterval,
  );
  const defaultProviderHealthRefreshIntervalSeconds = durationToSeconds(providerHealthPreset);

  const refreshProviders = () => {
    if (refreshingRef.current || !readEnvironmentScope(environmentId, AuthOrchestrationReadScope))
      return;
    refreshingRef.current = true;
    setIsRefreshingProviders(true);
    setQuotaNow(Date.now());
    void (async () => {
      const result = await refreshServerProviders({
        environmentId,
        input: { refreshModels: true, reloadSecrets: true },
      });
      refreshingRef.current = false;
      setIsRefreshingProviders(false);
      setQuotaNow(Date.now());
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        console.warn("Failed to refresh providers", {
          operation: "refresh-providers",
          environmentId,
          ...safeErrorLogAttributes(squashAtomCommandFailure(result)),
        });
      }
    })();
  };

  const refreshProviderInstance = useStableCallback(async (instanceId: ProviderInstanceId) => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) return;
    if (refreshingInstanceIdsRef.current.has(instanceId)) return;
    refreshingInstanceIdsRef.current.add(instanceId);
    setRefreshingInstanceIds((previous) => new Set(previous).add(instanceId));
    setQuotaNow(Date.now());
    const result = await refreshServerProviders({
      environmentId,
      input: { instanceId },
    });
    refreshingInstanceIdsRef.current.delete(instanceId);
    setRefreshingInstanceIds((previous) => {
      if (!previous.has(instanceId)) return previous;
      const next = new Set(previous);
      next.delete(instanceId);
      return next;
    });
    setQuotaNow(Date.now());
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      console.warn("Failed to refresh provider instance", {
        operation: "refresh-provider-instance",
        environmentId,
        instanceId,
        ...safeErrorLogAttributes(squashAtomCommandFailure(result)),
      });
    }
  });

  const runProviderUpdate = useStableCallback(
    async (
      candidate: Pick<ProviderSettingsUpdateCandidate, "driver" | "instanceId">,
      targetVersion?: string,
    ) => {
      if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
      // Guard re-entry with a ref; deferred state updates cannot gate dispatch.
      if (updatingInstanceIdsRef.current.has(candidate.instanceId)) {
        return;
      }
      updatingInstanceIdsRef.current.add(candidate.instanceId);
      setUpdatingProviderInstanceIds((previous) => new Set(previous).add(candidate.instanceId));

      const result = await updateProvider({
        environmentId,
        input: {
          provider: candidate.driver,
          instanceId: candidate.instanceId,
          ...(targetVersion ? { targetVersion } : {}),
        },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not update {provider}", {
              provider: PROVIDER_DISPLAY_NAMES[candidate.driver] ?? candidate.driver,
            }),
            description:
              error instanceof Error
                ? (errorDisplayMessage(error, resolveNow) ?? error.message)
                : gt("The provider update command could not be started."),
          }),
        );
      }
      updatingInstanceIdsRef.current.delete(candidate.instanceId);
      setUpdatingProviderInstanceIds((previous) => {
        if (!previous.has(candidate.instanceId)) {
          return previous;
        }
        const next = new Set(previous);
        next.delete(candidate.instanceId);
        return next;
      });
    },
  );

  interface InstanceRow {
    readonly instanceId: ProviderInstanceId;
    /** Undefined for a default slot the user never configured. */
    readonly explicitInstance: ProviderInstanceConfig | undefined;
    readonly driver: ProviderDriverKind;
    readonly isDefault: boolean;
    readonly isDirty?: boolean;
  }

  const instancesByDriver = new Map<
    ProviderDriverKind,
    Array<[ProviderInstanceId, ProviderInstanceConfig]>
  >();
  for (const [rawId, instance] of Object.entries(settings.providerInstances ?? {})) {
    const driver = instance.driver;
    const list = instancesByDriver.get(driver) ?? [];
    list.push([rawId as ProviderInstanceId, instance]);
    instancesByDriver.set(driver, list);
  }

  const defaultSlotIdsBySource = new Set<string>(
    visibleProviderSettings.map((providerSettings) =>
      String(defaultInstanceIdForDriver(providerSettings.provider)),
    ),
  );

  const rows: InstanceRow[] = [];
  const visibleDriverKinds = new Set<ProviderDriverKind>(
    visibleProviderSettings.map((providerSettings) => providerSettings.provider),
  );

  for (const providerSettings of visibleProviderSettings) {
    const driver = providerSettings.provider;
    const defaultInstanceId = defaultInstanceIdForDriver(driver);
    const explicitInstance = settings.providerInstances?.[defaultInstanceId];
    const isDirty = explicitInstance !== undefined;
    const hasDefaultSlot = providerSettings.hasDefaultInstance || explicitInstance !== undefined;
    if (
      hasDefaultSlot &&
      (driver === "codex" ||
        driver === "claudeAgent" ||
        isDirty ||
        resolveProviderInstanceEnabled(explicitInstance ?? { driver }) ||
        defaultInstanceId === targetInstanceId)
    ) {
      rows.push({
        instanceId: defaultInstanceId,
        explicitInstance,
        driver,
        isDefault: true,
        isDirty,
      });
    }
    for (const [id, instance] of instancesByDriver.get(providerSettings.provider) ?? []) {
      if (id === defaultInstanceId) continue;
      rows.push({
        instanceId: id,
        explicitInstance: instance,
        driver: instance.driver,
        isDefault: false,
      });
    }
  }
  for (const [driver, list] of instancesByDriver) {
    if (visibleDriverKinds.has(driver)) continue;
    for (const [id, instance] of list) {
      rows.push({
        instanceId: id,
        explicitInstance: instance,
        driver: instance.driver,
        isDefault: defaultSlotIdsBySource.has(String(id)),
      });
    }
  }

  const representativeProjectId = projectIds[0];
  const showProjectOverride =
    representativeProjectId !== undefined && supportsProjectProviderOverrides;
  const refreshCategoryQuota = useStableCallback(
    async (categoryRows: ReadonlyArray<InstanceRow>) => {
      if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) return;
      const enabledRows = categoryRows.filter((row) => {
        const instance = row.explicitInstance ?? { driver: row.driver };
        return showProjectOverride
          ? resolveProjectProviderInstanceEnabled(settings, representativeProjectId, row.instanceId)
          : resolveProviderInstanceEnabled(instance);
      });
      if (enabledRows.length === 0) return;
      await Promise.all(enabledRows.map((row) => refreshProviderInstance(row.instanceId)));
    },
  );
  const liveProviderByInstanceId = new Map(
    serverProviders.map((provider) => [provider.instanceId, provider] as const),
  );
  const accountsSummary = summarizeProviderAccounts(
    rows.map((row) => {
      const instance = row.explicitInstance ?? { driver: row.driver };
      const enabled = showProjectOverride
        ? resolveProjectProviderInstanceEnabled(settings, representativeProjectId, row.instanceId)
        : resolveProviderInstanceEnabled(instance);
      const liveProvider = liveProviderByInstanceId.get(row.instanceId);
      return {
        driver: row.driver,
        enabled,
        authenticated: enabled && liveProvider?.auth.status === "authenticated",
      };
    }),
  );
  const groupedRows = groupProviderAccountEntries(rows);
  const groupedDrivers = groupedRows.map((group) => group.driver);
  const defaultAgent = resolveEffectiveDefaultAgentDriver({
    settings,
    serverProviders,
    projectId: representativeProjectId ?? null,
    candidateDrivers: groupedDrivers,
  });
  const isProjectScoped = projectIds.length > 0;
  const canEditDefaultAgent = !readOnly && canWriteSettings;
  const saveDefaultModelSelection = useStableCallback((nextSelection: ModelSelection | null) => {
    if (isProjectScoped) {
      updateSettings({
        projectSettingsOverrides: buildDefaultModelSelectionOverridePatch(
          settings,
          projectIds,
          nextSelection ?? undefined,
        ),
      });
      return;
    }
    updateSettings({ defaultModelSelection: nextSelection });
  });
  const selectDefaultAgent = useStableCallback((driver: ProviderDriverKind) => {
    saveDefaultModelSelection(
      buildDefaultAgentModelSelectionForDriver({
        driver,
        settings,
        serverProviders,
        projectId: representativeProjectId ?? null,
      }),
    );
  });
  const defaultAgentAccountRows =
    defaultAgent.driver !== null ? rows.filter((row) => row.driver === defaultAgent.driver) : [];
  const activeDefaultInstanceId = defaultAgent.selection?.instanceId ?? null;
  const supportsDefaultAccountAutoSwitch =
    !isProjectScoped &&
    defaultAgent.driver !== null &&
    isAutoSwitchableDriver(defaultAgent.driver) &&
    defaultAgentAccountRows.length > 1;
  const defaultAccountSelectValue =
    supportsDefaultAccountAutoSwitch && settings.autoSwitchProviderAccounts
      ? AUTO_SWITCH_DEFAULT_ACCOUNT_VALUE
      : activeDefaultInstanceId;
  const selectAutoDefaultAccount = useStableCallback(() => {
    if (!settings.autoSwitchProviderAccounts) {
      updateSettings({ autoSwitchProviderAccounts: true });
    }
  });
  const selectDefaultAccount = useStableCallback(
    (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => {
      const nextSelection = buildDefaultAgentModelSelectionForInstance({
        instanceId,
        driver,
        settings,
        serverProviders,
        projectId: representativeProjectId ?? null,
      });
      if (
        !isProjectScoped &&
        supportsDefaultAccountAutoSwitch &&
        settings.autoSwitchProviderAccounts
      ) {
        updateSettings({
          defaultModelSelection: nextSelection,
          autoSwitchProviderAccounts: false,
        });
        return;
      }
      saveDefaultModelSelection(nextSelection);
    },
  );
  const selectDefaultModel = useStableCallback((instanceId: ProviderInstanceId, model: string) => {
    saveDefaultModelSelection(pickModelSelection(defaultAgent.selection, instanceId, model));
  });
  const resetDefaultAgent = useStableCallback(() => {
    saveDefaultModelSelection(null);
  });
  const effectiveDefaultRuntimeMode: RuntimeMode = isProjectScoped
    ? resolveProjectSettings(settings, representativeProjectId ?? null).settings.defaultRuntimeMode
    : settings.defaultRuntimeMode;
  const mixedDefaultRuntimeMode =
    isProjectScoped &&
    projectIds.length > 1 &&
    new Set(
      projectIds.map(
        (projectId) => resolveProjectSettings(settings, projectId).settings.defaultRuntimeMode,
      ),
    ).size > 1;
  const isDefaultRuntimeModeExplicit = isProjectScoped
    ? projectIds.some(
        (projectId) =>
          settings.projectSettingsOverrides[projectId]?.defaultRuntimeMode !== undefined,
      )
    : settings.defaultRuntimeMode !== DEFAULT_SERVER_SETTINGS.defaultRuntimeMode;
  const DefaultPermissionIcon = runtimeModeConfig[effectiveDefaultRuntimeMode].icon;
  const saveDefaultRuntimeMode = useStableCallback((mode: RuntimeMode) => {
    if (isProjectScoped) {
      updateSettings({
        projectSettingsOverrides: buildDefaultRuntimeModeOverridePatch(settings, projectIds, mode),
      });
      return;
    }
    updateSettings({ defaultRuntimeMode: mode });
  });
  const resetDefaultRuntimeMode = useStableCallback(() => {
    if (isProjectScoped) {
      updateSettings({
        projectSettingsOverrides: buildDefaultRuntimeModeOverridePatch(
          settings,
          projectIds,
          undefined,
        ),
      });
      return;
    }
    updateSettings({ defaultRuntimeMode: DEFAULT_SERVER_SETTINGS.defaultRuntimeMode });
  });
  const activeDefaultModel = defaultAgent.selection?.model ?? "";
  const defaultProviderEntries = providerInstanceEntriesFor(
    serverProviders,
    settings,
    representativeProjectId ?? null,
  );
  const activeDefaultEntry = activeDefaultInstanceId
    ? defaultProviderEntries.find((entry) => entry.instanceId === activeDefaultInstanceId)
    : undefined;
  const defaultModelOptions =
    activeDefaultInstanceId !== null
      ? (getCustomModelOptionsByInstance(
          settings,
          serverProviders,
          activeDefaultInstanceId,
          activeDefaultModel,
        ).get(activeDefaultInstanceId) ?? [])
      : [];
  const selectedRow =
    currentView.kind === "instance"
      ? (rows.find((row) => row.instanceId === currentView.instanceId) ?? null)
      : null;
  const targetInstanceMissing = currentView.kind === "instance" && selectedRow === null;

  const persistInstance = async (
    instanceId: ProviderInstanceId,
    next: ProviderInstanceConfig,
    textGenerationModelSelection?: Parameters<
      typeof buildProviderInstanceUpdatePatch
    >[0]["textGenerationModelSelection"],
  ) => {
    const { providerInstances: _providerInstances, ...patch } = buildProviderInstanceUpdatePatch({
      settings,
      instanceId,
      instance: next,
      textGenerationModelSelection,
    });
    const result = await persistProviderInstance(
      { operation: "upsert", instanceId, instance: next },
      patch,
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Could not update provider instance"),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveNow) ?? error.message)
            : gt("The settings update failed."),
      });
    }
    return result._tag !== "Failure";
  };

  const updateInstance = useStableCallback(
    (
      instanceId: ProviderInstanceId,
      previous: ProviderInstanceConfig,
      next: ProviderInstanceConfig,
    ) => {
      const isDisabling = next.enabled === false && resolveProviderInstanceEnabled(previous);
      const shouldClearTextGen =
        isDisabling &&
        resolveAppModelSelectionState(settings, serverProviders).instanceId === instanceId &&
        readEnvironmentScope(environmentId, AuthSettingsWriteScope);
      return persistInstance(
        instanceId,
        next,
        shouldClearTextGen ? DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection : undefined,
      );
    },
  );

  const enableInstance = useStableCallback(
    (instanceId: ProviderInstanceId, next: ProviderInstanceConfig) =>
      persistInstance(instanceId, next),
  );

  const deleteInstance = useStableCallback(
    async (instanceId: ProviderInstanceId, instance: ProviderInstanceConfig) => {
      const confirmed = await confirmProviderInstanceRemoval(
        gt("Remove the {provider} provider instance?", {
          provider: providerInstanceName(instance),
        }),
      );
      if (!confirmed) return;
      const updateResult = await persistProviderInstance({
        operation: "remove",
        instanceId,
      });
      if (updateResult._tag === "Failure") {
        const error = squashAtomCommandFailure(updateResult);
        toastManager.add({
          type: "error",
          title: gt("Could not delete provider instance"),
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveNow) ?? error.message)
              : gt("The settings update failed."),
        });
        return;
      }

      if (currentView.kind === "instance" && currentView.instanceId === instanceId) {
        const remainingInDriver = rows.some(
          (row) => row.driver === instance.driver && row.instanceId !== instanceId,
        );
        navigateView(
          remainingInDriver ? { kind: "category", driver: instance.driver } : { kind: "overview" },
        );
      }

      if (instance.driver !== ProviderDriverKind.make("acpRegistry")) return;
      if (providerConfigString(instance.config, "source") === "local") return;
      const agentId = providerConfigString(instance.config, "agentId");
      if (agentId === null) return;

      // Concurrent removals race client snapshots; let the server decide whether the agent remains in use.
      const uninstallResult = await uninstallAcpRegistryManagedBinary({
        environmentId,
        input: { agentId },
      });
      if (uninstallResult._tag === "Failure" && !isAtomCommandInterrupted(uninstallResult)) {
        const error = squashAtomCommandFailure(uninstallResult);
        toastManager.add({
          type: "warning",
          title: gt("Provider deleted, but managed files remain"),
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveNow) ?? error.message)
              : gt("Managed binary cleanup failed."),
        });
      }
    },
  );

  const resetDefaultInstance = useStableCallback(async (driverKind: ProviderDriverKind) => {
    const instanceId = defaultInstanceIdForDriver(driverKind);
    const instance = settings.providerInstances?.[instanceId] ?? { driver: driverKind };
    const turnsOff =
      resolveProviderInstanceEnabled(instance) &&
      !resolveProviderInstanceEnabled({ driver: driverKind });
    const confirmed = await confirmProviderInstanceRemoval(
      gt("Reset the {provider} provider to its defaults?", {
        provider: providerInstanceName(instance),
      }),
      turnsOff ? ` ${gt("It will also be turned off.")}` : "",
    );
    if (!confirmed) return;
    const result = await persistProviderInstance({ operation: "remove", instanceId });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Could not reset provider instance"),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveNow) ?? error.message)
            : gt("The settings update failed."),
      });
    }
  });

  const writeProjectOverride = useStableCallback(
    (instanceId: ProviderInstanceId, next: boolean | undefined) => {
      updateSettings({
        projectSettingsOverrides: buildProviderInstanceOverridePatch(
          settings,
          projectIds,
          instanceId,
          next,
        ),
      });
    },
  );

  const selectInstance = useStableCallback(
    (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => {
      navigateView({ kind: "instance", instanceId, driver });
    },
  );
  const selectDetailSection = useStableCallback(
    (
      instanceId: ProviderInstanceId,
      driver: ProviderDriverKind,
      section: ProviderDetailSection,
    ) => {
      navigateView({ kind: "instance", instanceId, driver, section });
    },
  );

  const stableUpdateModelPreferences = useStableCallback(updateModelPreferences);
  const stableToggleModelFavorite = useStableCallback(toggleModelFavorite);
  const actions: ProviderInstanceRowActions = {
    acceptUrlAuthentication,
    runProviderUpdate,
    updateInstance,
    enableInstance,
    deleteInstance,
    resetDefaultInstance,
    writeProjectOverride,
    updateModelPreferences: stableUpdateModelPreferences,
    toggleModelFavorite: stableToggleModelFavorite,
    selectInstance,
    selectDetailSection,
    refreshInstance: refreshProviderInstance,
  };
  // resolveModelPreferences falls back to a fresh `[]`; keep it stable for the rows.
  const favorites = settings.favorites.length > 0 ? settings.favorites : NO_FAVORITES;

  const renderProviderInstance = (
    row: InstanceRow,
    mode: "list" | "editor",
    detailSection?: ProviderDetailSection,
  ) => {
    const rawLiveProvider = liveProviderByInstanceId.get(row.instanceId);
    return (
      <ProviderInstanceRow
        key={row.instanceId}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={row.instanceId}
        driver={row.driver}
        explicitInstance={row.explicitInstance}
        isDefault={row.isDefault}
        isDirty={row.isDirty === true}
        mode={mode}
        detailSection={detailSection}
        readOnly={readOnly}
        canWriteSettings={canWriteSettings}
        liveProvider={withoutManagedOpenCodeNote(
          rawLiveProvider,
          configuredBinaryPath(row.explicitInstance?.config),
        )}
        isUpdateDispatching={updatingProviderInstanceIds.has(row.instanceId)}
        isRefreshing={isRefreshingProviders || refreshingInstanceIds.has(row.instanceId)}
        canRefresh={canRefreshProviders}
        quotaNow={quotaNow}
        settings={settings}
        platformOs={platformOs}
        canUpdateAll={providerRowCanUpdateAll(rawLiveProvider, serverProviders)}
        showProjectOverride={showProjectOverride}
        projectOverrideValue={
          showProjectOverride
            ? settings.projectSettingsOverrides[representativeProjectId]?.providerInstances?.[
                row.instanceId
              ]?.enabled
            : undefined
        }
        projectOverrideEffectiveEnabled={
          showProjectOverride
            ? resolveProjectProviderInstanceEnabled(
                settings,
                representativeProjectId,
                row.instanceId,
              )
            : false
        }
        modelPreferences={settings.providerModelPreferences?.[row.instanceId]}
        favorites={favorites}
        actions={actions}
      />
    );
  };

  const renderRefreshAndUpdatesAction = (driver?: ProviderDriverKind) => (
    // The ghost button's padding would inset its label, so pull the text to the card edge.
    <div className="-me-2 flex min-w-0 items-center gap-2">
      <ProviderUpdatesAction />
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={isRefreshingProviders || !canRefreshProviders}
              aria-busy={isRefreshingProviders}
              onClick={() => void refreshProviders()}
            >
              <RefreshIcon refreshing={isRefreshingProviders} />
              <span className="sr-only">
                <T>Refresh provider status</T>
              </span>
              <span className="hidden min-w-0 truncate sm:inline">
                {isRefreshingProviders ? (
                  gt("Refreshing providers")
                ) : (
                  <ProviderLastChecked environmentId={environmentId} driver={driver} />
                )}
              </span>
            </Button>
          }
        />
        <TooltipPopup side="top">
          <T>Refresh provider status</T>
        </TooltipPopup>
      </Tooltip>
    </div>
  );
  const refreshAndUpdatesAction = renderRefreshAndUpdatesAction();

  const renderReadOnlyBanner = () =>
    readOnly ? (
      <SettingsGroup divided={false} className="overflow-hidden">
        <SettingsRow
          title={gt("Limited permissions")}
          description={gt(
            "This session can view {environment}''s providers but can't change their settings.",
            { environment: environmentLabel },
          )}
        />
      </SettingsGroup>
    ) : null;

  const renderDeviceTabsBar = () =>
    deviceTabs ? (
      <div className="flex min-h-11 min-w-0 items-center gap-2 px-3 sm:px-4">{deviceTabs}</div>
    ) : null;

  const renderAddInstanceDialog = () =>
    isAddInstanceDialogOpen && !readOnly ? (
      <AddProviderInstanceDialog
        key={addInstanceInitialDriver ?? "all"}
        open
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        initialDriver={addInstanceInitialDriver}
        onOpenChange={(open) => {
          setIsAddInstanceDialogOpen(open);
          if (!open) setAddInstanceInitialDriver(undefined);
        }}
        onCreated={(instanceId, driver) => {
          navigateView({ kind: "instance", instanceId, driver });
        }}
      />
    ) : null;

  if (currentView.kind === "import") {
    const returnDriver = currentView.driver;
    const returnDriverLabel = returnDriver
      ? (providerClients.get(returnDriver)?.label ?? String(returnDriver))
      : null;
    return (
      <>
        <SubpageBackHeader
          backLabel={
            returnDriverLabel
              ? gt("Back to {provider}", { provider: returnDriverLabel })
              : gt("Back to Providers")
          }
          onBack={() =>
            navigateView(
              returnDriver ? { kind: "category", driver: returnDriver } : { kind: "overview" },
            )
          }
        />
        {renderDeviceTabsBar()}
        {renderReadOnlyBanner()}
        <SettingsSection title={gt("Import local accounts")} variant="plain">
          <DiscoveredLocalAccountsSection
            variant="page"
            environmentId={environmentId}
            selectedDriver={returnDriver}
            open
            allowedDrivers={allowedDiscoveryDrivers}
            defaultShowAll={returnDriver === undefined}
            showEmptyState
            rescanSignal={localScanSignal}
            onAdded={(added) => {
              const last = added.at(-1);
              if (last && added.length === 1) {
                navigateView({
                  kind: "instance",
                  instanceId: last.instanceId,
                  driver: last.driver,
                });
              }
            }}
          />
        </SettingsSection>
        {renderAddInstanceDialog()}
      </>
    );
  }

  if (currentView.kind === "category") {
    const categoryDriver = currentView.driver;
    const categoryLabel = providerClients.get(categoryDriver)?.label ?? String(categoryDriver);
    const categoryRows = rows.filter((row) => row.driver === categoryDriver);
    const categorySummary = summarizeProviderAccounts(
      categoryRows.map((row) => {
        const instance = row.explicitInstance ?? { driver: row.driver };
        const enabled = showProjectOverride
          ? resolveProjectProviderInstanceEnabled(settings, representativeProjectId, row.instanceId)
          : resolveProviderInstanceEnabled(instance);
        const liveProvider = liveProviderByInstanceId.get(row.instanceId);
        return {
          driver: row.driver,
          enabled,
          authenticated: enabled && liveProvider?.auth.status === "authenticated",
        };
      }),
    );
    const { defaultRows, additionalRows } = splitProviderCategoryRows(categoryRows);
    const showDefaultSplit = defaultRows.length > 0 && additionalRows.length > 0;
    const isRefreshingCategory =
      isRefreshingProviders ||
      categoryRows.some((row) => refreshingInstanceIds.has(row.instanceId));
    let quotaAvailableCount = 0;
    let quotaExhaustedCount = 0;
    for (const row of categoryRows) {
      const instance = row.explicitInstance ?? { driver: row.driver };
      const enabled = showProjectOverride
        ? resolveProjectProviderInstanceEnabled(settings, representativeProjectId, row.instanceId)
        : resolveProviderInstanceEnabled(instance);
      if (!enabled) continue;
      const liveProvider = liveProviderByInstanceId.get(row.instanceId);
      const summary = summarizeProviderAccountQuota(liveProvider, quotaNow);
      if (!summary) continue;
      if (summary.exhausted) quotaExhaustedCount += 1;
      else quotaAvailableCount += 1;
    }

    const representativeCategoryRow = categoryRows.find((row) => row.isDefault) ?? categoryRows[0];
    const representativeCategoryProvider = representativeCategoryRow
      ? liveProviderByInstanceId.get(representativeCategoryRow.instanceId)
      : undefined;
    const categoryUpdateCandidate = categoryRows
      .map((row) => liveProviderByInstanceId.get(row.instanceId))
      .find(
        (provider): provider is ServerProvider =>
          provider !== undefined && isProviderSettingsUpdateCandidate(provider),
      );
    const isCategoryUpdating =
      categoryUpdateCandidate !== undefined &&
      (updatingProviderInstanceIds.has(categoryUpdateCandidate.instanceId) ||
        isProviderUpdateActive(categoryUpdateCandidate));

    return (
      <>
        <SubpageBackHeader
          backLabel={gt("Back to Providers")}
          onBack={() => navigateView({ kind: "overview" })}
          trailing={renderRefreshAndUpdatesAction(categoryDriver)}
        />
        {renderDeviceTabsBar()}
        {renderReadOnlyBanner()}
        <SettingsSection
          title={categoryLabel}
          icon={
            <ProviderInstanceIcon
              driverKind={categoryDriver}
              displayName={categoryLabel}
              className="size-5 shrink-0"
              iconClassName="size-4"
            />
          }
          titleAction={
            canAddProvider ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      onClick={() => {
                        setAddInstanceInitialDriver(categoryDriver);
                        setIsAddInstanceDialogOpen(true);
                      }}
                      aria-label={gt("Add {provider} account", { provider: categoryLabel })}
                    >
                      <PlusIcon />
                    </Button>
                  }
                />
                <TooltipPopup side="top">
                  {gt("Add {provider} account", { provider: categoryLabel })}
                </TooltipPopup>
              </Tooltip>
            ) : null
          }
          headerAction={
            <div className="flex flex-wrap items-center gap-1.5">
              {canRefreshProviders && categorySummary.enabled > 0 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={isRefreshingCategory}
                  aria-busy={isRefreshingCategory}
                  onClick={() => void refreshCategoryQuota(categoryRows)}
                >
                  <RefreshIcon refreshing={isRefreshingCategory} />
                  {isRefreshingCategory ? gt("Refreshing…") : gt("Refresh quota")}
                </Button>
              ) : null}
              {canAddProvider ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setLocalScanSignal((value) => value + 1);
                    navigateView({ kind: "import", driver: categoryDriver });
                  }}
                >
                  <FolderSearchIcon aria-hidden />
                  <T>Scan local accounts</T>
                </Button>
              ) : null}
            </div>
          }
          variant="plain"
        >
          <SettingsGroup divided={false} className="overflow-hidden">
            {representativeCategoryRow ? (
              <ProviderCategoryCliBar
                environmentId={environmentId}
                driver={categoryDriver}
                driverLabel={categoryLabel}
                representativeInstanceId={representativeCategoryRow.instanceId}
                representativeProvider={representativeCategoryProvider}
                binaryPath={configuredBinaryPath(
                  representativeCategoryRow.explicitInstance?.config,
                )}
                readOnly={readOnly}
                onRunUpdate={
                  !readOnly && categoryUpdateCandidate
                    ? () => {
                        if (!isCategoryUpdating) {
                          void runProviderUpdate(categoryUpdateCandidate);
                        }
                      }
                    : undefined
                }
                isUpdating={isCategoryUpdating}
              />
            ) : null}
            {categorySummary.total > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 border-b border-border/60 bg-muted/15 px-3 py-2.5 text-xs sm:px-4">
                <span className="font-medium text-foreground tabular-nums">
                  {gt("{count, plural, one {{count} account} other {{count} accounts}}", {
                    count: categorySummary.total,
                  })}
                </span>
                <span className="text-2xs tabular-nums text-muted-foreground">
                  {quotaAvailableCount + quotaExhaustedCount > 0
                    ? gt("{enabled} enabled · {available} with quota · {exhausted} limit reached", {
                        enabled: categorySummary.enabled,
                        available: quotaAvailableCount,
                        exhausted: quotaExhaustedCount,
                      })
                    : gt("{enabled} enabled · {authenticated} signed in", {
                        enabled: categorySummary.enabled,
                        authenticated: categorySummary.authenticated,
                      })}
                </span>
              </div>
            ) : null}

            {categoryRows.length > 0 ? (
              showDefaultSplit ? (
                <div className="divide-y divide-border/50">
                  <div>
                    <div className="bg-muted/35 px-3 py-1.5 text-xs font-medium text-muted-foreground sm:px-4">
                      <T>Default account</T>
                    </div>
                    <div className="divide-y divide-border/50">
                      {defaultRows.map((row) => renderProviderInstance(row, "list"))}
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center justify-between bg-muted/35 px-3 py-1.5 text-xs font-medium text-muted-foreground sm:px-4">
                      <span>
                        <T>Additional accounts</T>
                      </span>
                      <span className="text-2xs tabular-nums text-muted-foreground/75">
                        {additionalRows.length}
                      </span>
                    </div>
                    <div className="divide-y divide-border/50">
                      {additionalRows.map((row) => renderProviderInstance(row, "list"))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="divide-y divide-border/50">
                  {categoryRows.map((row) => renderProviderInstance(row, "list"))}
                </div>
              )
            ) : (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                {gt("No {provider} accounts configured.", { provider: categoryLabel })}
              </div>
            )}

            {canAddProvider ? (
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-3 border-t border-border/50 px-3 py-3 text-left text-sm text-muted-foreground transition-colors outline-none hover:bg-muted/25 hover:text-foreground focus-visible:bg-muted/25 focus-visible:text-foreground sm:px-4"
                onClick={() => {
                  setAddInstanceInitialDriver(categoryDriver);
                  setIsAddInstanceDialogOpen(true);
                }}
              >
                <PlusIcon className="size-4 shrink-0" />
                {gt("Add {provider} account", { provider: categoryLabel })}
              </button>
            ) : null}
          </SettingsGroup>
        </SettingsSection>
        {renderAddInstanceDialog()}
      </>
    );
  }

  if (currentView.kind === "instance") {
    const parentDriver = selectedRow?.driver ?? currentView.driver;
    const parentDriverRowsCount =
      parentDriver !== undefined ? rows.filter((row) => row.driver === parentDriver).length : 0;
    const hasMultiAccountCategory = parentDriver !== undefined && parentDriverRowsCount > 1;
    const parentDriverLabel = parentDriver
      ? (providerClients.get(parentDriver)?.label ?? String(parentDriver))
      : null;
    const instanceDisplayName = selectedRow
      ? providerInstanceName(selectedRow.explicitInstance ?? { driver: selectedRow.driver })
      : null;
    const backTarget: ProviderSettingsView =
      currentView.section !== undefined && selectedRow !== null
        ? { kind: "instance", instanceId: selectedRow.instanceId, driver: selectedRow.driver }
        : hasMultiAccountCategory && parentDriver !== undefined
          ? { kind: "category", driver: parentDriver }
          : { kind: "overview" };
    const backLabel =
      currentView.section !== undefined && instanceDisplayName !== null
        ? gt("Back to {provider}", { provider: instanceDisplayName })
        : hasMultiAccountCategory && parentDriverLabel !== null
          ? gt("Back to {provider}", { provider: parentDriverLabel })
          : gt("Back to Providers");

    return (
      <>
        <SubpageBackHeader
          backLabel={backLabel}
          onBack={() => navigateView(backTarget)}
          trailing={refreshAndUpdatesAction}
        />
        {renderDeviceTabsBar()}
        {renderReadOnlyBanner()}
        <div data-provider-detail className="space-y-6">
          {selectedRow ? (
            renderProviderInstance(selectedRow, "editor", currentView.section)
          ) : (
            <SettingsGroup divided={false}>
              <div className="flex flex-col items-start gap-3 p-6 text-sm text-muted-foreground">
                <p>
                  {targetInstanceMissing
                    ? gt("This provider instance is no longer available on this device.")
                    : gt("No providers configured.")}
                </p>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => navigateView({ kind: "overview" })}
                >
                  <T>Back to Providers</T>
                </Button>
              </div>
            </SettingsGroup>
          )}
        </div>
        {renderAddInstanceDialog()}
      </>
    );
  }

  return (
    <>
      {renderDeviceTabsBar()}
      {renderReadOnlyBanner()}
      <SettingsSection title={gt("New threads")}>
        <SettingsRow
          {...searchableSetting("default-agent")}
          description={
            isProjectScoped
              ? gt("Default agent used for new threads in this project.")
              : gt("Default agent used for new threads.")
          }
          resetAction={
            defaultAgent.isExplicit && canEditDefaultAgent ? (
              <SettingResetButton
                ariaLabel={gt("Reset default agent to default")}
                onClick={resetDefaultAgent}
              />
            ) : null
          }
          control={
            groupedRows.length > 0 ? (
              <Select
                disabled={!canEditDefaultAgent}
                value={defaultAgent.driver}
                onValueChange={(value) => {
                  if (value && isProviderDriverKind(value)) {
                    selectDefaultAgent(value);
                  }
                }}
              >
                <SelectTrigger size="sm" className="min-w-44" aria-label={gt("Default agent")}>
                  {defaultAgent.driver !== null ? (
                    <ProviderInstanceIcon
                      driverKind={defaultAgent.driver}
                      displayName={
                        providerClients.get(defaultAgent.driver)?.label ??
                        String(defaultAgent.driver)
                      }
                      className="size-4 shrink-0"
                      iconClassName="size-3.5"
                    />
                  ) : null}
                  <SelectValue>
                    {(value: string | null) =>
                      value !== null && isProviderDriverKind(value)
                        ? (providerClients.get(value)?.label ?? String(value))
                        : gt("Automatic")
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {groupedRows.map((group) => {
                    const groupLabel =
                      providerClients.get(group.driver)?.label ?? String(group.driver);
                    const driverCounts = accountsSummary.byDriver.find(
                      (entry) => entry.driver === group.driver,
                    );
                    const enabledCount = driverCounts?.enabledCount ?? 0;
                    const disabled =
                      enabledCount === 0 || !isManagedDriverAllowed(managedPolicy, group.driver);
                    return (
                      <SelectItem key={group.driver} value={group.driver} disabled={disabled}>
                        <span className="inline-flex items-center gap-2">
                          <ProviderInstanceIcon
                            driverKind={group.driver}
                            displayName={groupLabel}
                            className="size-4 shrink-0"
                            iconClassName="size-3.5"
                          />
                          <span>{groupLabel}</span>
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectPopup>
              </Select>
            ) : (
              <span className="text-sm text-muted-foreground">
                <T>No providers available</T>
              </span>
            )
          }
        />
        {defaultAgent.driver !== null && defaultAgentAccountRows.length > 0 ? (
          <SettingsRow
            id="default-agent-account"
            title={gt("Default account")}
            description={
              isProjectScoped
                ? gt("Account used for new threads in this project.")
                : gt("Account used for new threads.")
            }
            control={
              <Select
                disabled={!canEditDefaultAgent}
                value={defaultAccountSelectValue}
                onValueChange={(value) => {
                  if (value === AUTO_SWITCH_DEFAULT_ACCOUNT_VALUE) {
                    selectAutoDefaultAccount();
                    return;
                  }
                  if (value && defaultAgent.driver !== null) {
                    selectDefaultAccount(value as ProviderInstanceId, defaultAgent.driver);
                  }
                }}
              >
                <SelectTrigger size="sm" className="min-w-44" aria-label={gt("Default account")}>
                  {defaultAccountSelectValue === AUTO_SWITCH_DEFAULT_ACCOUNT_VALUE ? (
                    <RefreshCwIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                  ) : null}
                  <SelectValue>
                    {(value: string | null) => {
                      if (value === AUTO_SWITCH_DEFAULT_ACCOUNT_VALUE) {
                        return gt("Auto-switch account");
                      }
                      const matched = defaultAgentAccountRows.find(
                        (row) => String(row.instanceId) === value,
                      );
                      if (!matched) return gt("Automatic");
                      const instance = matched.explicitInstance ?? { driver: matched.driver };
                      const name = providerInstanceName(instance);
                      const descriptor = resolveProviderAccountDescriptor({
                        instance,
                        liveProvider: liveProviderByInstanceId.get(matched.instanceId),
                      });
                      return descriptor ? `${name} · ${descriptor.value}` : name;
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {supportsDefaultAccountAutoSwitch ? (
                    <>
                      <SelectItem value={AUTO_SWITCH_DEFAULT_ACCOUNT_VALUE}>
                        <div className="flex min-w-0 items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-col">
                            <span className="inline-flex items-center gap-1.5 font-medium">
                              <RefreshCwIcon
                                aria-hidden="true"
                                className="size-3.5 shrink-0 text-muted-foreground"
                              />
                              <span className="truncate">{gt("Auto-switch account")}</span>
                            </span>
                            <span className="truncate text-xs text-muted-foreground">
                              {gt("Switch to another account when limited")}
                            </span>
                          </div>
                          {defaultAccountSelectValue === AUTO_SWITCH_DEFAULT_ACCOUNT_VALUE ? (
                            <CheckIcon
                              aria-hidden="true"
                              className="size-3.5 shrink-0 text-foreground"
                            />
                          ) : null}
                        </div>
                      </SelectItem>
                      <div aria-hidden="true" className="my-1 border-t border-border/60" />
                    </>
                  ) : null}
                  {defaultAgentAccountRows.map((row) => {
                    const instance = row.explicitInstance ?? { driver: row.driver };
                    const name = providerInstanceName(instance);
                    const descriptor = resolveProviderAccountDescriptor({
                      instance,
                      liveProvider: liveProviderByInstanceId.get(row.instanceId),
                    });
                    const enabled = showProjectOverride
                      ? resolveProjectProviderInstanceEnabled(
                          settings,
                          representativeProjectId,
                          row.instanceId,
                        )
                      : resolveProviderInstanceEnabled(instance);
                    const isSelected = defaultAccountSelectValue === row.instanceId;
                    return (
                      <SelectItem key={row.instanceId} value={row.instanceId} disabled={!enabled}>
                        <div className="flex min-w-0 items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-col">
                            <span className="truncate font-medium">{name}</span>
                            {descriptor ? (
                              <span className="truncate text-xs text-muted-foreground">
                                {descriptor.value}
                              </span>
                            ) : null}
                          </div>
                          {isSelected ? (
                            <CheckIcon
                              aria-hidden="true"
                              className="size-3.5 shrink-0 text-foreground"
                            />
                          ) : null}
                        </div>
                      </SelectItem>
                    );
                  })}
                </SelectPopup>
              </Select>
            }
          />
        ) : null}
        {activeDefaultInstanceId !== null && defaultModelOptions.length > 0 ? (
          <SettingsRow
            id="default-agent-model"
            title={gt("Default model")}
            description={
              isProjectScoped
                ? gt("Model used for new threads in this project.")
                : gt("Model used for new threads.")
            }
            control={
              <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                <Select
                  disabled={!canEditDefaultAgent}
                  value={activeDefaultModel || null}
                  onValueChange={(value) => {
                    if (value) {
                      selectDefaultModel(activeDefaultInstanceId, value);
                    }
                  }}
                >
                  <SelectTrigger size="sm" className="min-w-44" aria-label={gt("Default model")}>
                    <SelectValue>
                      {(value: string | null) => {
                        const matched = defaultModelOptions.find((option) => option.slug === value);
                        return matched?.name ?? value ?? gt("Automatic");
                      }}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {defaultModelOptions.map((option) => (
                      <SelectItem
                        key={option.slug}
                        value={option.slug}
                        disabled={option.isUnavailable === true}
                      >
                        {option.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                {activeDefaultEntry && activeDefaultModel && canEditDefaultAgent ? (
                  <TraitsPicker
                    provider={activeDefaultEntry.driverKind}
                    instanceId={activeDefaultInstanceId}
                    models={activeDefaultEntry.models}
                    model={activeDefaultModel}
                    modelOptions={defaultAgent.selection?.options ?? []}
                    allowPromptInjectedEffort={false}
                    triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                    onModelOptionsChange={(options) =>
                      saveDefaultModelSelection(
                        createModelSelection(activeDefaultInstanceId, activeDefaultModel, options),
                      )
                    }
                  />
                ) : null}
              </div>
            }
          />
        ) : null}
        <SettingsRow
          id="default-agent-permissions"
          title={gt("Default permissions")}
          description={
            isProjectScoped
              ? gt("Permissions for new threads in this project.")
              : gt(
                  "Default permissions for new threads and Bots. Projects and Bots can override them.",
                )
          }
          resetAction={
            isDefaultRuntimeModeExplicit && canEditDefaultAgent ? (
              <SettingResetButton
                ariaLabel={gt("Reset default permissions to default")}
                onClick={resetDefaultRuntimeMode}
              />
            ) : null
          }
          control={
            <Select
              disabled={!canEditDefaultAgent}
              value={mixedDefaultRuntimeMode ? null : effectiveDefaultRuntimeMode}
              onValueChange={(value) => {
                if (value) {
                  saveDefaultRuntimeMode(value as RuntimeMode);
                }
              }}
            >
              <SelectTrigger size="sm" className="min-w-44" aria-label={gt("Default permissions")}>
                {!mixedDefaultRuntimeMode ? (
                  <DefaultPermissionIcon className="size-3.5 shrink-0 text-muted-foreground" />
                ) : null}
                <SelectValue>
                  {mixedDefaultRuntimeMode
                    ? gt("Mixed", { $context: "values differ across targets" })
                    : m(runtimeModeConfig[effectiveDefaultRuntimeMode].label)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {runtimeModeOptions.map((mode) => {
                  const option = runtimeModeConfig[mode];
                  const Icon = option.icon;
                  const managedReason = managedRuntimeModeDenial(managedPolicy, mode, m);
                  return (
                    <SelectItem
                      key={mode}
                      value={mode}
                      disabled={managedReason !== undefined}
                      className="min-w-64"
                    >
                      <div className="grid gap-0.5">
                        <span className="inline-flex items-center gap-1.5 font-medium">
                          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                          {m(option.label)}
                        </span>
                        <span className="text-xs leading-4 text-muted-foreground">
                          {managedReason ?? m(option.description)}
                        </span>
                      </div>
                    </SelectItem>
                  );
                })}
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>

      <SettingsSection
        {...searchableSetting("providers")}
        variant="plain"
        titleAction={
          canAddProvider ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    onClick={() => {
                      setAddInstanceInitialDriver(undefined);
                      setIsAddInstanceDialogOpen(true);
                    }}
                    aria-label={gt("Add provider")}
                    data-track="settings.providers.add"
                  >
                    <PlusIcon />
                  </Button>
                }
              />
              <TooltipPopup side="top">
                <T>Add provider</T>
              </TooltipPopup>
            </Tooltip>
          ) : null
        }
        headerAction={refreshAndUpdatesAction}
      >
        {canAddProvider && !localScanDismissed ? (
          <DiscoveredLocalAccountsSection
            variant="banner"
            environmentId={environmentId}
            open
            allowedDrivers={allowedDiscoveryDrivers}
            defaultShowAll
            hideWhenNoNew
            rescanSignal={localScanSignal}
            onOpenImportPage={() => navigateView({ kind: "import" })}
            onClose={() => {
              setLocalScanDismissed(true);
              setIsLocalScanBannerVisible(false);
            }}
            onVisibilityChange={setIsLocalScanBannerVisible}
          />
        ) : null}
        <SettingsGroup divided={false} className="overflow-hidden">
          {accountsSummary.total > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 border-b border-border/60 bg-muted/15 px-3 py-2.5 text-xs sm:px-4">
              <span className="font-medium text-foreground tabular-nums">
                {gt("{count, plural, one {{count} account} other {{count} accounts}}", {
                  count: accountsSummary.total,
                })}
              </span>
              <span className="text-2xs tabular-nums text-muted-foreground">
                {gt("{enabled} enabled · {authenticated} signed in", {
                  enabled: accountsSummary.enabled,
                  authenticated: accountsSummary.authenticated,
                })}
              </span>
            </div>
          ) : null}

          <div className="divide-y divide-border/50">
            {groupedRows.map((group) => {
              const groupLabel = providerClients.get(group.driver)?.label ?? String(group.driver);
              const driverCounts = accountsSummary.byDriver.find(
                (entry) => entry.driver === group.driver,
              );
              const enabledCount = driverCounts?.enabledCount ?? 0;
              const authenticatedCount = driverCounts?.authenticatedCount ?? 0;
              const hasAttention = group.items.some((row) => {
                const instance = row.explicitInstance ?? { driver: row.driver };
                const enabled = showProjectOverride
                  ? resolveProjectProviderInstanceEnabled(
                      settings,
                      representativeProjectId,
                      row.instanceId,
                    )
                  : resolveProviderInstanceEnabled(instance);
                const liveProvider = liveProviderByInstanceId.get(row.instanceId);
                const statusKey = getProviderStatusKey(
                  liveProvider ? { ...liveProvider, enabled } : undefined,
                  enabled,
                );
                return statusKey === "warning" || statusKey === "error";
              });
              const attentionDotClass = hasAttention
                ? PROVIDER_STATUS_STYLES.warning.dot
                : undefined;
              const singleItem = group.items.length === 1 ? group.items[0] : undefined;
              const singleLiveProvider = singleItem
                ? liveProviderByInstanceId.get(singleItem.instanceId)
                : undefined;
              const singleDescriptor = singleItem
                ? resolveProviderAccountDescriptor({
                    instance: singleItem.explicitInstance ?? { driver: singleItem.driver },
                    liveProvider: singleLiveProvider,
                  })
                : null;
              const singleQuota = singleItem
                ? summarizeProviderAccountQuota(singleLiveProvider, quotaNow)
                : null;
              const singleQuotaText = singleQuota
                ? singleQuota.exhausted
                  ? gt("Limit reached")
                  : gt("{remaining}% left", { remaining: singleQuota.remainingPercent })
                : null;
              const summaryLine = gt("{enabled} enabled · {authenticated} signed in", {
                enabled: enabledCount,
                authenticated: authenticatedCount,
              });
              const singleSubtitleParts = [
                singleDescriptor?.value,
                summaryLine,
                singleQuotaText,
              ].filter((part): part is string => Boolean(part));
              const groupCliAction = !readOnly
                ? resolveProviderGroupCliAction({
                    driver: group.driver,
                    items: group.items.map((row) => {
                      const instance = row.explicitInstance ?? { driver: row.driver };
                      const enabled = showProjectOverride
                        ? resolveProjectProviderInstanceEnabled(
                            settings,
                            representativeProjectId,
                            row.instanceId,
                          )
                        : resolveProviderInstanceEnabled(instance);
                      return {
                        instanceId: row.instanceId,
                        binaryPath: configuredBinaryPath(row.explicitInstance?.config),
                        enabled,
                        liveProvider: liveProviderByInstanceId.get(row.instanceId),
                      };
                    }),
                    settings,
                    platformOs,
                  })
                : null;
              const groupUpdateTarget =
                groupCliAction?.action.kind === "update_cli"
                  ? liveProviderByInstanceId.get(groupCliAction.targetInstanceId)
                  : undefined;
              const isGroupUpdating =
                groupUpdateTarget !== undefined &&
                (updatingProviderInstanceIds.has(groupUpdateTarget.instanceId) ||
                  isProviderUpdateActive(groupUpdateTarget));

              return (
                <div key={group.driver} data-provider-group={group.driver}>
                  <div
                    data-slot="settings-row"
                    className="group relative flex min-h-16 items-center gap-3 px-3 py-3 transition-colors hover:bg-muted/25 sm:px-4"
                  >
                    <button
                      type="button"
                      className="absolute inset-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      onClick={() =>
                        singleItem
                          ? navigateView({
                              kind: "instance",
                              instanceId: singleItem.instanceId,
                              driver: group.driver,
                            })
                          : navigateView({ kind: "category", driver: group.driver })
                      }
                      aria-label={gt("Open {provider}", { provider: groupLabel })}
                    />
                    <div className="pointer-events-none flex min-w-0 flex-1 items-center gap-3">
                      <ProviderInstanceIcon
                        driverKind={group.driver}
                        displayName={groupLabel}
                        className="size-6 shrink-0"
                        iconClassName="size-4.5"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-foreground">
                            {groupLabel}
                          </span>
                          {defaultAgent.driver === group.driver ? (
                            <Badge variant="info" size="sm" className="shrink-0">
                              {gt("Default")}
                            </Badge>
                          ) : null}
                          {group.items.length > 1 ? (
                            <Badge variant="secondary" size="sm" className="shrink-0">
                              {group.items.length}
                            </Badge>
                          ) : null}
                          {attentionDotClass ? (
                            <span
                              className={cn("size-1.5 shrink-0 rounded-full", attentionDotClass)}
                              aria-hidden
                            />
                          ) : null}
                        </div>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">
                          {singleItem ? singleSubtitleParts.join(" · ") : summaryLine}
                        </p>
                      </div>
                    </div>
                    <div className="pointer-events-none relative flex shrink-0 items-center gap-1.5 *:pointer-events-auto">
                      {groupCliAction?.action.kind === "install_managed" ? (
                        <ManagedCliQuickInstallButton
                          environmentId={environmentId}
                          instanceId={groupCliAction.targetInstanceId}
                          providerLabel={groupLabel}
                          mode="install"
                          disabled={readOnly}
                          onSuccess={() => void refreshProviders()}
                        />
                      ) : groupCliAction?.action.kind === "update_managed" ? (
                        <ManagedCliQuickInstallButton
                          environmentId={environmentId}
                          instanceId={groupCliAction.targetInstanceId}
                          providerLabel={groupLabel}
                          mode="update"
                          disabled={readOnly}
                          onSuccess={() => void refreshProviders()}
                        />
                      ) : groupCliAction?.action.kind === "install_terminal" ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={(event) => {
                            event.stopPropagation();
                            navigateView({
                              kind: "instance",
                              instanceId: groupCliAction.targetInstanceId,
                              driver: group.driver,
                            });
                          }}
                        >
                          <DownloadIcon aria-hidden className="size-3.5" />
                          <T>Install CLI</T>
                        </Button>
                      ) : groupCliAction?.action.kind === "sign_in_oauth" ||
                        groupCliAction?.action.kind === "sign_in_terminal" ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="default"
                          onClick={(event) => {
                            event.stopPropagation();
                            navigateView({
                              kind: "instance",
                              instanceId: groupCliAction.targetInstanceId,
                              driver: group.driver,
                            });
                          }}
                        >
                          <LogInIcon aria-hidden className="size-3.5" />
                          <T>Sign in</T>
                        </Button>
                      ) : groupCliAction?.action.kind === "update_cli" && groupUpdateTarget ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost-muted"
                          disabled={isGroupUpdating}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (!isGroupUpdating) void runProviderUpdate(groupUpdateTarget);
                          }}
                        >
                          <DownloadIcon aria-hidden className="size-3.5" />
                          {isGroupUpdating ? gt("Updating…") : gt("Update CLI")}
                        </Button>
                      ) : null}
                      {canAddProvider ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                type="button"
                                size="icon-micro"
                                variant="ghost-muted"
                                aria-label={gt("Add {provider} account", {
                                  provider: groupLabel,
                                })}
                                onClick={() => {
                                  setAddInstanceInitialDriver(group.driver);
                                  setIsAddInstanceDialogOpen(true);
                                }}
                              >
                                <PlusIcon />
                              </Button>
                            }
                          />
                          <TooltipPopup side="top">
                            {gt("Add {provider} account", { provider: groupLabel })}
                          </TooltipPopup>
                        </Tooltip>
                      ) : null}
                      <ChevronRightIcon
                        aria-hidden
                        className="pointer-events-none size-4 shrink-0 text-muted-foreground"
                      />
                    </div>
                  </div>
                  {group.items.length > 1 ? (
                    <div className="divide-y divide-border/40 border-t border-border/40 bg-muted/15">
                      {group.items.map((item) => {
                        const instance = item.explicitInstance ?? { driver: item.driver };
                        const itemEnabled = showProjectOverride
                          ? resolveProjectProviderInstanceEnabled(
                              settings,
                              representativeProjectId,
                              item.instanceId,
                            )
                          : resolveProviderInstanceEnabled(instance);
                        const itemProvider = liveProviderByInstanceId.get(item.instanceId);
                        const itemStatusKey = getProviderStatusKey(
                          itemProvider ? { ...itemProvider, enabled: itemEnabled } : undefined,
                          itemEnabled,
                        );
                        const itemDotClass = PROVIDER_STATUS_STYLES[itemStatusKey].dot;
                        const itemName = providerInstanceName(instance);
                        const itemDescriptor = resolveProviderAccountDescriptor({
                          instance,
                          liveProvider: itemProvider,
                        });
                        const itemQuota = itemEnabled
                          ? summarizeProviderAccountQuota(itemProvider, quotaNow)
                          : null;
                        return (
                          <button
                            key={item.instanceId}
                            type="button"
                            onClick={() =>
                              navigateView({
                                kind: "instance",
                                instanceId: item.instanceId,
                                driver: group.driver,
                              })
                            }
                            className="flex w-full cursor-pointer items-center justify-between gap-3 py-2 pr-3 pl-12 text-left text-xs transition-colors outline-none hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:pr-4 sm:pl-13"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span
                                aria-hidden
                                className={cn("size-1.5 shrink-0 rounded-full", itemDotClass)}
                              />
                              <span
                                className={cn(
                                  "truncate font-medium",
                                  itemEnabled ? "text-foreground" : "text-muted-foreground",
                                )}
                              >
                                {itemName}
                              </span>
                              {itemDescriptor && itemDescriptor.value !== itemName ? (
                                <span className="truncate text-muted-foreground">
                                  {itemDescriptor.value}
                                </span>
                              ) : null}
                            </span>
                            <span className="flex shrink-0 items-center gap-2 tabular-nums text-muted-foreground">
                              {!itemEnabled ? (
                                <span>{gt("Disabled", { $context: "provider status" })}</span>
                              ) : itemQuota ? (
                                <span
                                  className={cn(
                                    itemQuota.exhausted || itemQuota.remainingPercent <= 20
                                      ? "text-warning"
                                      : "text-muted-foreground",
                                  )}
                                >
                                  {itemQuota.exhausted
                                    ? gt("Limit reached")
                                    : gt("{remaining}% left", {
                                        remaining: itemQuota.remainingPercent,
                                      })}
                                </span>
                              ) : null}
                              <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })}

            {groupedRows.length === 0 ? (
              <div className="px-4 py-6 text-sm text-muted-foreground">
                <T>No providers configured.</T>
              </div>
            ) : null}

            {canAddProvider ? (
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-3 px-3 py-3 text-left text-sm text-muted-foreground transition-colors outline-none hover:bg-muted/25 hover:text-foreground focus-visible:bg-muted/25 focus-visible:text-foreground sm:px-4"
                onClick={() => {
                  setAddInstanceInitialDriver(undefined);
                  setIsAddInstanceDialogOpen(true);
                }}
                data-track="settings.providers.add"
              >
                <PlusIcon className="size-4 shrink-0" />
                <T>Add provider</T>
              </button>
            ) : null}
            {canAddProvider && (localScanDismissed || !isLocalScanBannerVisible) ? (
              <button
                type="button"
                className="flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-3 text-left text-sm text-muted-foreground transition-colors outline-none hover:bg-muted/25 hover:text-foreground focus-visible:bg-muted/25 focus-visible:text-foreground sm:px-4"
                onClick={() => {
                  setLocalScanDismissed(false);
                  setLocalScanSignal((value) => value + 1);
                  navigateView({ kind: "import" });
                }}
              >
                <span className="flex items-center gap-3">
                  <FolderSearchIcon className="size-4 shrink-0" />
                  <T>Scan local accounts</T>
                </span>
                <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </button>
            ) : null}
          </div>
        </SettingsGroup>
      </SettingsSection>

      <Collapsible open={effectiveGlobalAdvancedOpen} onOpenChange={setGlobalAdvancedOpen}>
        <div className="overflow-hidden rounded-xl border border-border/70 bg-card">
          <CollapsibleTrigger
            render={
              <button
                type="button"
                className="flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-3 text-left transition-colors outline-none hover:bg-muted/25 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4"
              />
            }
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <SlidersHorizontalIcon
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="truncate text-sm font-medium text-foreground">
                <T>Global auxiliary models & maintenance</T>
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
              <span className="hidden tabular-nums sm:inline">
                {providerHealthRefreshIntervalSeconds > 0
                  ? gt("Health check: {seconds}s", {
                      seconds: providerHealthRefreshIntervalSeconds,
                    })
                  : gt("Health check: off")}
              </span>
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "size-4 shrink-0 text-muted-foreground transition-transform",
                  effectiveGlobalAdvancedOpen && "rotate-180",
                )}
              />
            </span>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="space-y-6 border-t border-border/60 bg-muted/10 p-3 sm:p-4">
              <UsageProviderSettings
                key={environmentId}
                environmentId={environmentId}
                environmentLabel={environmentLabel}
                sources={settings.usageLimitSources}
                readOnly={readOnly}
              />

              {/* The server drops text generators under a provider allow-list. */}
              {managedPolicy?.limits?.providers?.allowedDrivers === undefined ? (
                <TextGeneratorsSettings
                  key={`text-generators:${environmentId}`}
                  environmentId={environmentId}
                  environmentLabel={environmentLabel}
                  providers={serverProviders}
                  readOnly={readOnly}
                />
              ) : null}

              <SettingsSection title={gt("Advanced")}>
                <SettingsRow
                  id={searchableSetting("provider-health-check-interval").id}
                  title={
                    <span className="inline-flex items-center gap-1.5">
                      {searchableSetting("provider-health-check-interval").title}
                      <PolicyTooltip>
                        {gt(
                          "This interval is configured here, then the shared Background activity policy decides whether provider probes may run when the timer fires. Custom intervals appear as Advanced in Maintenance settings.",
                        )}
                      </PolicyTooltip>
                    </span>
                  }
                  description={gt(
                    "Refresh provider status, versions, and models in the background. Set to 0 to disable.",
                  )}
                  resetAction={
                    providerHealthRefreshIntervalSeconds !==
                    defaultProviderHealthRefreshIntervalSeconds ? (
                      <span
                        inert={!canWriteSettings}
                        className={!canWriteSettings ? "opacity-50" : undefined}
                      >
                        <SettingResetButton
                          ariaLabel={gt("Reset provider health check interval to default")}
                          onClick={() =>
                            updateSettings(
                              backgroundActivityOverrideSettings(
                                settings.backgroundActivity,
                                resolvedBackgroundActivity,
                                { providerHealthRefreshInterval: undefined },
                              ),
                            )
                          }
                        />
                      </span>
                    ) : null
                  }
                  control={
                    <div
                      inert={!canWriteSettings}
                      aria-disabled={!canWriteSettings || undefined}
                      className={cn(
                        "flex shrink-0 items-center gap-2",
                        !canWriteSettings && "opacity-50 select-none",
                      )}
                    >
                      <IntervalSecondsField
                        labels={{
                          decrease: gt("Decrease provider health check interval"),
                          input: gt("Provider health check interval in seconds"),
                          increase: gt("Increase provider health check interval"),
                        }}
                        value={providerHealthRefreshIntervalSeconds}
                        min={0}
                        step={PROVIDER_HEALTH_INTERVAL_STEP_SECONDS}
                        onCommit={(seconds, options) =>
                          updateSettings(
                            backgroundActivityOverrideSettings(
                              settings.backgroundActivity,
                              resolvedBackgroundActivity,
                              { providerHealthRefreshInterval: Duration.seconds(seconds) },
                            ),
                            options,
                          )
                        }
                      />
                      <span className="text-xs text-muted-foreground">
                        <T>seconds</T>
                      </span>
                    </div>
                  }
                />
                <CompactIdleThreadsRow />
              </SettingsSection>
            </div>
          </CollapsiblePanel>
        </div>
      </Collapsible>

      {renderAddInstanceDialog()}
    </>
  );
}

interface ProviderInstanceRowActions {
  readonly acceptUrlAuthentication: (
    instanceId: ProviderInstanceId,
    action: AcpRegistryUrlAuthAction,
  ) => void;
  readonly runProviderUpdate: (
    candidate: Pick<ProviderSettingsUpdateCandidate, "driver" | "instanceId">,
    targetVersion?: string,
  ) => Promise<void>;
  readonly updateInstance: (
    instanceId: ProviderInstanceId,
    previous: ProviderInstanceConfig,
    next: ProviderInstanceConfig,
  ) => Promise<boolean>;
  readonly enableInstance: (
    instanceId: ProviderInstanceId,
    next: ProviderInstanceConfig,
  ) => Promise<boolean>;
  readonly deleteInstance: (
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  ) => Promise<void>;
  readonly resetDefaultInstance: (driverKind: ProviderDriverKind) => Promise<void>;
  readonly writeProjectOverride: (
    instanceId: ProviderInstanceId,
    next: boolean | undefined,
  ) => void;
  readonly updateModelPreferences: ReturnType<typeof useUpdateEnvironmentModelPreferences>;
  readonly toggleModelFavorite: ReturnType<typeof useToggleEnvironmentModelFavorite>;
  readonly selectInstance: (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => void;
  readonly selectDetailSection: (
    instanceId: ProviderInstanceId,
    driver: ProviderDriverKind,
    section: ProviderDetailSection,
  ) => void;
  readonly refreshInstance: (instanceId: ProviderInstanceId) => Promise<void>;
}

const NO_MODELS: ReadonlyArray<string> = [];

/** Stable props let this boundary return cached cards even when settings rebuild parent row elements. */
function ProviderInstanceRow({
  environmentId,
  environmentLabel,
  instanceId,
  driver,
  explicitInstance,
  isDefault,
  isDirty,
  mode,
  detailSection,
  readOnly,
  canWriteSettings,
  liveProvider,
  isUpdateDispatching,
  isRefreshing,
  canRefresh,
  quotaNow,
  settings,
  platformOs,
  canUpdateAll,
  showProjectOverride,
  projectOverrideValue,
  projectOverrideEffectiveEnabled,
  modelPreferences,
  favorites,
  actions,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly explicitInstance: ProviderInstanceConfig | undefined;
  readonly isDefault: boolean;
  readonly isDirty: boolean;
  readonly mode: "list" | "editor";
  readonly detailSection?: ProviderDetailSection | undefined;
  readonly readOnly: boolean;
  readonly canWriteSettings: boolean;
  readonly liveProvider: ServerProvider | undefined;
  readonly isUpdateDispatching: boolean;
  readonly isRefreshing: boolean;
  readonly canRefresh: boolean;
  readonly quotaNow: number;
  readonly settings: UnifiedSettings;
  readonly platformOs: import("@t3tools/contracts").ExecutionEnvironmentPlatformOs;
  readonly canUpdateAll: boolean;
  readonly showProjectOverride: boolean;
  readonly projectOverrideValue: boolean | undefined;
  readonly projectOverrideEffectiveEnabled: boolean;
  readonly modelPreferences:
    | { readonly hiddenModels: ReadonlyArray<string>; readonly modelOrder: ReadonlyArray<string> }
    | undefined;
  readonly favorites: UnifiedSettings["favorites"];
  readonly actions: ProviderInstanceRowActions;
}) {
  const gt = useGT();
  const allProjects = useProjects();
  const secretSources = useSecretSources(environmentId);
  const acpProjects =
    mode === "editor" && liveProvider?.driver === "acpRegistry"
      ? allProjects.filter((project) => project.environmentId === environmentId)
      : undefined;
  const instance = explicitInstance ?? { driver };
  const driverOption = providerClients.get(driver);
  const updateCandidate =
    liveProvider !== undefined && isProviderSettingsUpdateCandidate(liveProvider)
      ? liveProvider
      : undefined;
  const isInstanceUpdateRunning =
    isUpdateDispatching || (liveProvider !== undefined && isProviderUpdateActive(liveProvider));
  const hiddenModels = modelPreferences?.hiddenModels ?? NO_MODELS;
  const modelOrder = modelPreferences?.modelOrder ?? NO_MODELS;
  const favoriteModels = Arr.filterMap(favorites, (favorite) =>
    favorite.provider === instanceId ? Result.succeed(favorite.model) : Result.failVoid,
  );
  const resetLabel = driverOption?.label ?? String(driver);
  const projectOverride = showProjectOverride
    ? {
        value: projectOverrideValue,
        effectiveEnabled: projectOverrideEffectiveEnabled,
        onChange: (next: boolean) => actions.writeProjectOverride(instanceId, next),
        onReset: () => actions.writeProjectOverride(instanceId, undefined),
      }
    : undefined;
  const codexSetupMode = driver === "codex" ? readCodexSetupMode(instance.config) : null;
  const binaryPath = configuredBinaryPath(instance.config);
  const effectiveEnabled = showProjectOverride
    ? projectOverrideEffectiveEnabled
    : resolveProviderInstanceEnabled(instance);
  const instanceCliAction = !readOnly
    ? resolveProviderCliAction({
        provider: liveProvider,
        instanceId,
        driver,
        binaryPath,
        enabled: effectiveEnabled,
        settings,
        platformOs,
      })
    : null;
  const recommendedVersion = liveProvider?.compatibilityAdvisory?.recommendedVersion;
  const canInstallRecommended =
    !readOnly &&
    liveProvider !== undefined &&
    Boolean(liveProvider.compatibilityAdvisory?.message) &&
    Boolean(recommendedVersion) &&
    liveProvider.versionAdvisory?.canInstallVersion === true;
  const listQuickAction =
    mode === "list" && instanceCliAction !== null ? (
      instanceCliAction.kind === "install_managed" ? (
        <ManagedCliQuickInstallButton
          environmentId={environmentId}
          instanceId={instanceId}
          providerLabel={resetLabel}
          mode="install"
          disabled={readOnly}
        />
      ) : instanceCliAction.kind === "install_terminal" ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={(event) => {
            event.stopPropagation();
            actions.selectDetailSection(instanceId, driver, "account");
          }}
        >
          <DownloadIcon aria-hidden className="size-3.5" />
          <T>Install CLI</T>
        </Button>
      ) : instanceCliAction.kind === "sign_in_oauth" ||
        instanceCliAction.kind === "sign_in_terminal" ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={(event) => {
            event.stopPropagation();
            actions.selectDetailSection(instanceId, driver, "account");
          }}
        >
          <LogInIcon aria-hidden className="size-3.5" />
          <T>Sign in</T>
        </Button>
      ) : null
    ) : undefined;

  return (
    <ProviderInstanceCard
      environmentId={environmentId}
      secretSources={secretSources}
      acpProjects={acpProjects}
      projectOverride={projectOverride}
      listQuickAction={listQuickAction}
      onAcceptUrlAuth={
        readOnly ? undefined : (action) => actions.acceptUrlAuthentication(instanceId, action)
      }
      instanceId={instanceId}
      instance={instance}
      driverOption={driverOption}
      liveProvider={liveProvider}
      mode={mode}
      isDefault={isDefault}
      onSelect={mode === "list" ? () => actions.selectInstance(instanceId, driver) : undefined}
      detailSection={detailSection}
      onSelectDetailSection={
        mode === "editor"
          ? (section) => actions.selectDetailSection(instanceId, driver, section)
          : undefined
      }
      quotaNow={quotaNow}
      onRefresh={canRefresh ? () => void actions.refreshInstance(instanceId) : undefined}
      isRefreshing={isRefreshing}
      readOnly={readOnly}
      runtime={
        mode === "editor" && codexSetupMode === "managed" ? (
          <CodexManagedRuntimeFields
            environmentId={environmentId}
            instanceId={instanceId}
            provider={liveProvider}
          />
        ) : undefined
      }
      canWriteSettings={canWriteSettings}
      setup={
        mode === "editor" && driver === "antigravity" ? (
          <ProviderSetupSection
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={instanceId}
            provider={liveProvider}
            binaryPath={configuredBinaryPath(instance.config)}
            authMethod={readAntigravityAuthMethod(instance.config)}
            enabled={resolveProviderInstanceEnabled(instance)}
            readOnly={readOnly}
            onEnable={() => actions.enableInstance(instanceId, { ...instance, enabled: true })}
          />
        ) : mode === "editor" && codexSetupMode === "managed" ? (
          <CodexSetupSection
            environmentId={environmentId}
            instanceId={instanceId}
            provider={liveProvider}
            mode={codexSetupMode}
            enabled={resolveProviderInstanceEnabled(instance)}
            readOnly={readOnly}
            onModeChange={(setupMode) =>
              actions.enableInstance(instanceId, {
                ...instance,
                enabled: true,
                config: {
                  ...(instance.config !== null && typeof instance.config === "object"
                    ? instance.config
                    : {}),
                  enabled: true,
                  setupMode,
                },
              })
            }
          />
        ) : mode === "editor" &&
          !readOnly &&
          liveProvider &&
          (liveProvider.setup?.canAuthenticate ||
            (liveProvider.driver === "acpRegistry" && liveProvider.installed)) ? (
          <ProviderAuthenticationSection
            key={`${environmentId}:${instanceId}`}
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={instanceId}
            provider={liveProvider}
            readOnly={readOnly}
          />
        ) : mode === "editor" &&
          !readOnly &&
          driver === "cursor" &&
          liveProvider?.setup?.canAuthenticate === false ? (
          <SettingsRow
            title={gt("Cursor account")}
            description={gt(
              "Using CURSOR_API_KEY. Remove it from this provider's environment to use browser sign-in.",
            )}
          />
        ) : mode === "editor" &&
          driver === "opencode" &&
          isManagedOpenCodeBinaryPath(binaryPath) ? (
          <SettingsRow
            title={gt("Managed by Botvis")}
            description={gt("Botvis installed this OpenCode and updates it with app releases.")}
          />
        ) : mode === "editor" ? (
          <ProviderCliSetupSection
            environmentId={environmentId}
            instanceId={instanceId}
            driver={driver}
            providerLabel={resetLabel}
            provider={liveProvider}
            binaryPath={binaryPath}
            settings={settings}
            readOnly={readOnly}
            onRunUpdate={
              !readOnly && updateCandidate
                ? () => {
                    if (!isInstanceUpdateRunning) void actions.runProviderUpdate(updateCandidate);
                  }
                : undefined
            }
            isUpdating={isInstanceUpdateRunning}
          />
        ) : null
      }
      onUpdate={(next) => actions.updateInstance(instanceId, instance, next)}
      onDelete={
        !readOnly &&
        isProviderInstanceDeletable({
          instanceId,
          driver,
          isDefault,
          isDirty,
          binaryPath: configuredBinaryPath(instance.config),
        })
          ? () => actions.deleteInstance(instanceId, instance)
          : undefined
      }
      headerAction={
        // Resetting the app-installed OpenCode drops its binary path and its opt-in
        // (OpenCode is off by default), which leaves a new user with no agent.
        mode === "editor" &&
        isDefault &&
        isDirty &&
        !isManagedOpenCodeBinaryPath(configuredBinaryPath(instance.config)) ? (
          <SettingResetButton
            ariaLabel={gt("Reset {provider} provider settings to default", {
              provider: resetLabel,
            })}
            onClick={() => actions.resetDefaultInstance(driver)}
          />
        ) : null
      }
      hiddenModels={hiddenModels}
      favoriteModels={favoriteModels}
      modelOrder={modelOrder}
      onHiddenModelsChange={(next, affectedModels) => {
        const hidden = new Set(next);
        void actions.updateModelPreferences({
          setModelsHidden: affectedModels.map((model) => ({
            provider: instanceId,
            model,
            hidden: hidden.has(model),
          })),
        });
      }}
      onToggleFavorite={(model) => {
        void actions.toggleModelFavorite(instanceId, model);
      }}
      onFavoriteModelsChange={(next) => {
        void actions.updateModelPreferences({
          setModelFavorites: modelListChanges(favoriteModels, next).map(({ model, selected }) => ({
            provider: instanceId,
            model,
            favorite: selected,
          })),
        });
      }}
      onModelOrderChange={(nextOrder) => {
        void actions.updateModelPreferences({
          setProviderModelOrder: { provider: instanceId, modelOrder: nextOrder },
        });
      }}
      onInstallRecommended={
        canInstallRecommended
          ? () => {
              void actions.runProviderUpdate(liveProvider, recommendedVersion ?? undefined);
            }
          : undefined
      }
      onRunUpdate={
        !readOnly && updateCandidate
          ? () => {
              if (!isInstanceUpdateRunning) void actions.runProviderUpdate(updateCandidate);
            }
          : undefined
      }
      isUpdating={isInstanceUpdateRunning}
      canUpdateAll={canUpdateAll}
    />
  );
}
