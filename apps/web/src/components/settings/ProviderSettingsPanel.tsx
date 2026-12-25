import { SettingsGroup } from "./SettingsGroup";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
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
  isUnconfiguredDefaultInstanceEnabled,
  type EnvironmentId,
  type AcpRegistryUrlAuthAction,
  isManagedDriverAllowed,
  type ModelSelection,
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  type ProjectId,
  type ProviderInstanceConfig,
  ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
  resolveEnvironmentMachineKind,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  resolveRemovableProviderLocalConfigPath,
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
  isProviderRateLimited,
  summarizeAntigravityQuotaPools,
  summarizeProviderAccountQuota,
} from "@t3tools/shared/providerAccountSwitch";
import { providerRateLimitUntil } from "@t3tools/shared/usageLimits";
import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Result from "effect/Result";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DownloadIcon,
  FolderSearchIcon,
  LogInIcon,
  PlusIcon,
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
import { ChatGptDotIntegrationsSection } from "@botvis/web";
import { hasBotvisFeature } from "../../product/ProductSlots";
import { ProviderAccountQuotaPanel } from "./ProviderAccountQuotaPanel";
import { ProviderPlanBadge } from "./ProviderPlanBadge";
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
import { resolveAppModelSelectionState } from "../../modelSelection";
import { detectRelayProvider, providerInstanceEntriesFor } from "../../providerInstances";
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
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";
import {
  PostSignInProjectImportDialog,
  usePostSignInProjectImportPrompt,
} from "./PostSignInProjectImportDialog";
import { toAgentSessionSources } from "./postSignInProjectImport.logic";
import { Spinner } from "../ui/spinner";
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
  buildDefaultAgentModelSelectionForGroup,
  buildDefaultAgentModelSelectionForInstance,
  buildDefaultModelSelectionOverridePatch,
  buildDefaultRuntimeModeOverridePatch,
  buildFallbackAgentSelectionForDriver,
  buildFallbackAgentSelectionForGroup,
  buildProviderEnvironmentOptions,
  buildProviderInstanceOverridePatch,
  checkFallbackOptionConflict,
  classifyProviderEnvironmentAccess,
  decodeAgentDefaultModelOptionValue,
  encodeAgentDefaultModelOptionValue,
  isProviderSettingsEnvironmentAvailable,
  type ProviderEnvironmentAccess,
  type ProviderOperateAccess,
  resolveDefaultModelOptionsForAgent,
  resolveEffectiveDefaultAgentDriver,
  resolveEffectiveFallbackAgent,
  resolveRemoteOperateAccess,
  resolveSelectedProviderEnvironmentId,
} from "./ProviderSettingsPanel.logic";
import { isAutoSwitchableDriver } from "@t3tools/shared/providerAccountSwitch";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { TraitsPicker } from "../chat/TraitsPicker";
import {
  PROVIDER_SETTINGS_RELAY_LABELS,
  classifyVerificationRecheckOutcome,
  groupProviderSettingsEntries,
  isProviderSettingsGroupKey,
  isProviderSettingsRelayKind,
  parseProviderSettingsRelayGroupKey,
  type ProviderDetailSection,
  type ProviderSettingsGroupKey,
  type ProviderSettingsRelayKind,
  type ProviderSettingsView,
  type VerificationRecheckOutcome,
  resolveProviderAccountDescriptor,
  resolveProviderPlanBadge,
  summarizeProviderAccounts,
} from "./providerAccounts.logic";

function providerInstanceName(instance: ProviderInstanceConfig): string {
  return (
    instance.displayName?.trim() ||
    providerClients.get(instance.driver)?.label ||
    String(instance.driver)
  );
}

function isProviderAccountQuotaExhausted(
  provider: ServerProvider | undefined,
  now: number,
): boolean | null {
  if (!provider) return null;
  if (provider.driver === "antigravity") {
    const pools = summarizeAntigravityQuotaPools(provider, now);
    if (pools.length > 0) {
      return pools.every(
        ({ pool, windows }) =>
          windows.some((window) => window.exhausted) ||
          providerRateLimitUntil(provider, now, pool === "gemini" ? "gemini" : "3p-model") !==
            undefined,
      );
    }
  }
  const summary = summarizeProviderAccountQuota(provider, now);
  return summary ? summary.exhausted : null;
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
  const canScanLocalSessions = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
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
  const [addInstanceInitialRelay, setAddInstanceInitialRelay] = useState<"gettoken" | undefined>(
    undefined,
  );
  const [pendingDeleteTarget, setPendingDeleteTarget] = useState<{
    readonly instanceId: ProviderInstanceId;
    readonly instance: ProviderInstanceConfig;
    readonly localConfigPath: string;
  } | null>(null);
  const [deleteLocalConfigChecked, setDeleteLocalConfigChecked] = useState(false);
  const [isDeletingInstance, setIsDeletingInstance] = useState(false);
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
  const [verificationOutcomeByInstanceId, setVerificationOutcomeByInstanceId] = useState<
    ReadonlyMap<ProviderInstanceId, VerificationRecheckOutcome>
  >(() => new Map());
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

  const dismissVerifiedNotice = useStableCallback((instanceId: ProviderInstanceId) => {
    setVerificationOutcomeByInstanceId((previous) => {
      if (!previous.has(instanceId)) return previous;
      const next = new Map(previous);
      next.delete(instanceId);
      return next;
    });
  });

  const refreshProviderInstance = useStableCallback(async (instanceId: ProviderInstanceId) => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) return;
    if (refreshingInstanceIdsRef.current.has(instanceId)) return;
    const beforeProvider = serverProviders.find((provider) => provider.instanceId === instanceId);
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
    if (result._tag === "Success") {
      const afterProvider = result.value?.providers?.find(
        (provider) => provider.instanceId === instanceId,
      );
      const outcome = classifyVerificationRecheckOutcome(
        beforeProvider?.usageLimits,
        afterProvider?.usageLimits,
      );
      if (outcome !== null) {
        setVerificationOutcomeByInstanceId((previous) => {
          const next = new Map(previous);
          next.set(instanceId, outcome);
          return next;
        });
        const email = afterProvider?.auth.email ?? beforeProvider?.auth.email;
        if (outcome === "verified") {
          toastManager.add({
            type: "success",
            title: gt("Account verified"),
            description: email
              ? gt("{account} is verified and quota limits are restored.", { account: email })
              : gt("Account verification succeeded and quota limits are restored."),
          });
        } else if (outcome === "still_required") {
          toastManager.add({
            type: "warning",
            title: gt("Verification still required"),
            description: email
              ? gt(
                  "Google still requires verification for {email}. Confirm you verified the same account in your browser, or try again shortly.",
                  { email },
                )
              : gt(
                  "Google still requires verification. Confirm you verified the same account in your browser, or try again shortly.",
                ),
          });
        } else {
          toastManager.add({
            type: "warning",
            title: gt("Could not check verification"),
            description: gt("Unable to confirm verification status right now. Try again shortly."),
          });
        }
      } else if (afterProvider?.usageLimits?.unavailable?.verificationRequired === true) {
        dismissVerifiedNotice(instanceId);
      }
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      if (beforeProvider?.usageLimits?.unavailable?.verificationRequired === true) {
        setVerificationOutcomeByInstanceId((previous) => {
          const next = new Map(previous);
          next.set(instanceId, "probe_failed");
          return next;
        });
        toastManager.add({
          type: "warning",
          title: gt("Could not check verification"),
          description: gt("Unable to confirm verification status right now. Try again shortly."),
        });
      }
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
    readonly relayProvider?: ProviderSettingsRelayKind | undefined;
    readonly isDefault: boolean;
    readonly isDirty?: boolean;
  }

  const liveProviderByInstanceId = new Map(
    serverProviders.map((provider) => [provider.instanceId, provider] as const),
  );

  const resolveRowRelayProvider = (
    instanceId: ProviderInstanceId,
    explicitInstance: ProviderInstanceConfig | undefined,
  ): ProviderSettingsRelayKind | undefined => {
    const liveProvider = liveProviderByInstanceId.get(instanceId);
    const config =
      explicitInstance?.config !== null && typeof explicitInstance?.config === "object"
        ? (explicitInstance.config as Readonly<Record<string, unknown>>)
        : null;
    const detected = detectRelayProvider({
      instanceId,
      configRelayProvider: config?.relayProvider,
      endpointUrl: config?.apiBaseUrl ?? liveProvider?.auth.endpoint,
    });
    return isProviderSettingsRelayKind(detected) ? detected : undefined;
  };

  const instancesByDriver = new Map<
    ProviderDriverKind,
    Array<[ProviderInstanceId, ProviderInstanceConfig]>
  >();
  for (const [rawId, instance] of Object.entries(settings.providerInstances ?? {})) {
    if (instance.removed && instance.enabled === false) continue;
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
      !(explicitInstance?.removed && explicitInstance.enabled === false) &&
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
        relayProvider: resolveRowRelayProvider(defaultInstanceId, explicitInstance),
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
        relayProvider: resolveRowRelayProvider(id, instance),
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
        relayProvider: resolveRowRelayProvider(id, instance),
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
  const latestProviderCheckedAtMs = serverProviders.reduce((latest, provider) => {
    const providerMs = Date.parse(provider.checkedAt);
    const usageMs = provider.usageLimits ? Date.parse(provider.usageLimits.checkedAt) : Number.NaN;
    return Math.max(
      latest,
      Number.isFinite(providerMs) ? providerMs : 0,
      Number.isFinite(usageMs) ? usageMs : 0,
    );
  }, 0);
  const effectiveQuotaNow = Math.max(quotaNow, latestProviderCheckedAtMs);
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
  const groupedRows = groupProviderSettingsEntries(rows);
  const groupedDrivers = Array.from(new Set(rows.map((row) => row.driver)));
  const groupLabelForKey = (groupKey: ProviderSettingsGroupKey): string => {
    const relay = parseProviderSettingsRelayGroupKey(groupKey);
    if (relay !== null) return PROVIDER_SETTINGS_RELAY_LABELS[relay];
    return providerClients.get(groupKey as ProviderDriverKind)?.label ?? String(groupKey);
  };
  const defaultAgent = resolveEffectiveDefaultAgentDriver({
    settings,
    serverProviders,
    projectId: representativeProjectId ?? null,
    candidateDrivers: groupedDrivers,
  });
  const isProjectScoped = projectIds.length > 0;
  const canEditDefaultAgent = !readOnly && canWriteSettings;
  const fallbackAgent = resolveEffectiveFallbackAgent({
    settings,
    serverProviders,
    candidateDrivers: groupedDrivers,
  });
  const effectiveDefaultAccountMode =
    defaultAgent.relay !== null ||
    (defaultAgent.driver !== null && !isAutoSwitchableDriver(defaultAgent.driver))
      ? "manual"
      : settings.defaultModelAccountMode;
  const saveDefaultModelSelection = useStableCallback(
    (nextSelection: ModelSelection | null, nextAccountMode?: "auto" | "manual") => {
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
      const resolvedNextMode = nextAccountMode ?? settings.defaultModelAccountMode;
      const shouldClearFallback =
        nextSelection !== null &&
        settings.fallbackModelSelection !== null &&
        checkFallbackOptionConflict({
          primarySelection: nextSelection,
          primaryDriver: null,
          primaryAccountMode: resolvedNextMode,
          candidateDriver: fallbackAgent.driver,
          candidateSelection: settings.fallbackModelSelection,
          candidateAccountMode: fallbackAgent.accountMode,
          settings,
          serverProviders,
        }) !== null;
      updateSettings({
        defaultModelSelection: nextSelection,
        ...(nextAccountMode !== undefined ? { defaultModelAccountMode: nextAccountMode } : {}),
        ...(shouldClearFallback ? { fallbackModelSelection: null } : {}),
      });
      if (shouldClearFallback) {
        toastManager.add({
          type: "info",
          title: gt("Secondary default agent cleared"),
          description: gt(
            "Cleared the secondary default agent because it conflicted with the new default agent.",
          ),
        });
      }
    },
  );
  const selectDefaultAgent = useStableCallback((groupKey: ProviderSettingsGroupKey) => {
    const nextSelection = buildDefaultAgentModelSelectionForGroup({
      groupKey,
      settings,
      serverProviders,
      projectId: representativeProjectId ?? null,
    });
    if (!nextSelection) return;
    const isRelay = parseProviderSettingsRelayGroupKey(groupKey) !== null;
    saveDefaultModelSelection(nextSelection, isRelay ? "manual" : undefined);
  });
  const selectDefaultAccountMode = useStableCallback((value: string) => {
    if (defaultAgent.driver === null || defaultAgent.relay !== null) return;
    if (value === "__auto__") {
      const nextSelection =
        defaultAgent.selection ??
        buildDefaultAgentModelSelectionForDriver({
          driver: defaultAgent.driver,
          settings,
          serverProviders,
          projectId: null,
        });
      saveDefaultModelSelection(nextSelection, "auto");
      return;
    }
    const instanceId = ProviderInstanceId.make(value);
    const nextSelection = buildDefaultAgentModelSelectionForInstance({
      instanceId,
      driver: defaultAgent.driver,
      settings,
      serverProviders,
      projectId: null,
    });
    saveDefaultModelSelection(nextSelection, "manual");
  });
  const activeDefaultInstanceId = defaultAgent.selection?.instanceId ?? null;
  const selectDefaultModel = useStableCallback((instanceId: ProviderInstanceId, model: string) => {
    saveDefaultModelSelection(pickModelSelection(defaultAgent.selection, instanceId, model));
  });
  const resetDefaultAgent = useStableCallback(() => {
    saveDefaultModelSelection(null);
  });
  const fallbackContext = {
    primarySelection: defaultAgent.selection,
    primaryDriver: defaultAgent.driver,
    primaryAccountMode: effectiveDefaultAccountMode,
    settings,
    serverProviders,
  };
  const fallbackConflicts = (
    candidateSelection: ModelSelection,
    candidateAccountMode?: typeof fallbackAgent.accountMode,
    candidateDriver?: ProviderDriverKind | null,
  ) =>
    checkFallbackOptionConflict({
      ...fallbackContext,
      candidateDriver: candidateDriver ?? fallbackAgent.driver,
      candidateSelection,
      candidateAccountMode: candidateAccountMode ?? fallbackAgent.accountMode,
    }) !== null;
  const pinnedFallback = (instanceId: ProviderInstanceId) =>
    fallbackAgent.driver &&
    fallbackAgent.relay === null &&
    buildFallbackAgentSelectionForDriver({
      ...fallbackContext,
      driver: fallbackAgent.driver,
      pinnedInstanceId: instanceId,
    });
  const selectFallbackAgent = useStableCallback((groupKey: ProviderSettingsGroupKey | null) => {
    if (groupKey === null) {
      updateSettings({ fallbackModelSelection: null });
      return;
    }
    const built = buildFallbackAgentSelectionForGroup({ ...fallbackContext, groupKey });
    if (!built) {
      toastManager.add({
        type: "error",
        title: gt("Secondary default agent conflicts with default agent"),
        description: gt(
          "Choose a different agent or switch both agents to distinct specific accounts.",
        ),
      });
      return;
    }
    updateSettings({
      fallbackModelSelection: built.selection,
      fallbackModelAccountMode: built.accountMode,
    });
  });
  const selectFallbackAccountMode = useStableCallback((value: string) => {
    if (!fallbackAgent.selection) return;
    if (value === "__auto__") {
      if (!fallbackConflicts(fallbackAgent.selection, "auto")) {
        updateSettings({ fallbackModelAccountMode: "auto" });
        return;
      }
    } else {
      const built = pinnedFallback(ProviderInstanceId.make(value));
      if (built) {
        updateSettings({
          fallbackModelSelection: built.selection,
          fallbackModelAccountMode: "manual",
        });
        return;
      }
    }
    toastManager.add({
      type: "error",
      title: gt("Secondary default agent conflicts with default agent"),
      description:
        value === "__auto__"
          ? gt("Auto-switch cannot share the same agent as the default agent.")
          : gt("Choose a different account from the default agent."),
    });
  });
  const selectFallbackModel = useStableCallback((instanceId: ProviderInstanceId, model: string) => {
    const selection = pickModelSelection(fallbackAgent.selection, instanceId, model);
    const targetDriver =
      serverProviders.find((entry) => entry.instanceId === instanceId)?.driver ??
      settings.providerInstances?.[instanceId]?.driver ??
      fallbackAgent.driver;
    if (!fallbackConflicts(selection, undefined, targetDriver)) {
      updateSettings({ fallbackModelSelection: selection });
    }
  });
  const resetFallbackAgent = useStableCallback(() => {
    updateSettings({ fallbackModelSelection: null });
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
  const defaultModelOptions = resolveDefaultModelOptionsForAgent({
    settings,
    serverProviders,
    entries: defaultProviderEntries,
    activeInstanceId: activeDefaultInstanceId,
    activeModel: activeDefaultModel,
    relay: defaultAgent.relay,
  });
  const defaultDriverEnabledAccounts =
    !isProjectScoped && defaultAgent.driver !== null && defaultAgent.relay === null
      ? defaultProviderEntries.filter(
          (entry) =>
            entry.driverKind === defaultAgent.driver &&
            entry.relayProvider === undefined &&
            entry.enabled,
        )
      : [];
  const activeFallbackInstanceId = fallbackAgent.selection?.instanceId ?? null;
  const activeFallbackModel = fallbackAgent.selection?.model ?? "";
  const activeFallbackEntry = activeFallbackInstanceId
    ? defaultProviderEntries.find((entry) => entry.instanceId === activeFallbackInstanceId)
    : undefined;
  const fallbackModelOptions = resolveDefaultModelOptionsForAgent({
    settings,
    serverProviders,
    entries: defaultProviderEntries,
    activeInstanceId: activeFallbackInstanceId,
    activeModel: activeFallbackModel,
    relay: fallbackAgent.relay,
  });
  const fallbackDriverEnabledAccounts =
    !isProjectScoped && fallbackAgent.driver !== null && fallbackAgent.relay === null
      ? defaultProviderEntries.filter(
          (entry) =>
            entry.driverKind === fallbackAgent.driver &&
            entry.relayProvider === undefined &&
            entry.enabled,
        )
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

  const performDeleteInstance = useStableCallback(
    async (
      instanceId: ProviderInstanceId,
      instance: ProviderInstanceConfig,
      deleteLocalConfigDir?: boolean,
    ) => {
      // Removing an override would recreate an implicitly enabled CLI account.
      const updateResult = await persistProviderInstance(
        isUnconfiguredDefaultInstanceEnabled(instanceId)
          ? {
              operation: "upsert",
              instanceId,
              instance: { driver: instance.driver, enabled: false, removed: true },
            }
          : {
              operation: "remove",
              instanceId,
              ...(deleteLocalConfigDir !== undefined ? { deleteLocalConfigDir } : {}),
            },
      );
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
        const deletedRelay =
          currentView.relay ?? rows.find((row) => row.instanceId === instanceId)?.relayProvider;
        if (deletedRelay !== undefined) {
          const remainingInRelay = rows.some(
            (row) => row.relayProvider === deletedRelay && row.instanceId !== instanceId,
          );
          navigateView(
            remainingInRelay ? { kind: "relay", relay: deletedRelay } : { kind: "overview" },
          );
        } else {
          const remainingInDriver = rows.some(
            (row) =>
              row.driver === instance.driver &&
              row.relayProvider === undefined &&
              row.instanceId !== instanceId,
          );
          navigateView(
            remainingInDriver
              ? { kind: "category", driver: instance.driver }
              : { kind: "overview" },
          );
        }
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

  const deleteInstance = useStableCallback(
    async (instanceId: ProviderInstanceId, instance: ProviderInstanceConfig) => {
      const localConfigPath = resolveRemovableProviderLocalConfigPath(
        instanceId,
        instance,
        settings.providerInstances ?? {},
      );
      if (localConfigPath !== null) {
        setDeleteLocalConfigChecked(false);
        setPendingDeleteTarget({ instanceId, instance, localConfigPath });
        return;
      }
      const confirmed = await confirmProviderInstanceRemoval(
        gt("Remove the {provider} provider instance?", {
          provider: providerInstanceName(instance),
        }),
      );
      if (!confirmed) return;
      await performDeleteInstance(instanceId, instance);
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
      navigateView(
        currentView.kind === "relay"
          ? { kind: "instance", instanceId, driver, relay: currentView.relay }
          : currentView.kind === "category"
            ? { kind: "instance", instanceId, driver }
            : { kind: "instance", instanceId },
      );
    },
  );
  const selectDetailSection = useStableCallback(
    (
      instanceId: ProviderInstanceId,
      driver: ProviderDriverKind,
      section: ProviderDetailSection,
    ) => {
      const returnDriver = currentView.kind === "instance" ? currentView.driver : driver;
      const returnRelay =
        currentView.kind === "instance"
          ? currentView.relay
          : currentView.kind === "relay"
            ? currentView.relay
            : undefined;
      navigateView({
        kind: "instance",
        instanceId,
        ...(returnDriver !== undefined ? { driver: returnDriver } : {}),
        ...(returnRelay !== undefined ? { relay: returnRelay } : {}),
        section,
      });
    },
  );

  const toggleGroupEnabled = useStableCallback(
    async (groupItems: ReadonlyArray<InstanceRow>, nextEnabled: boolean) => {
      if (readOnly) return;
      if (showProjectOverride) {
        if (!canWriteSettings) return;
        for (const item of groupItems) {
          const currentEnabled = resolveProjectProviderInstanceEnabled(
            settings,
            representativeProjectId,
            item.instanceId,
          );
          if (currentEnabled !== nextEnabled) {
            writeProjectOverride(item.instanceId, nextEnabled);
          }
        }
        return;
      }
      for (const item of groupItems) {
        const instance = item.explicitInstance ?? { driver: item.driver };
        const currentEnabled = resolveProviderInstanceEnabled(instance);
        if (currentEnabled !== nextEnabled) {
          await updateInstance(item.instanceId, instance, { ...instance, enabled: nextEnabled });
        }
      }
    },
  );

  const postSignInImport = usePostSignInProjectImportPrompt(environmentId);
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
    dismissVerifiedNotice,
    onProviderSignedIn: (driverKind) => {
      postSignInImport.triggerScanForDrivers([driverKind]);
    },
    onScanLocalSessions: (drivers) => {
      postSignInImport.triggerManualScanForDrivers(drivers);
    },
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
        verificationOutcome={verificationOutcomeByInstanceId.get(row.instanceId) ?? null}
        canRefresh={canRefreshProviders}
        canScanLocalSessions={canScanLocalSessions && !readOnly}
        isScanningLocalSessions={postSignInImport.isScanning}
        quotaNow={effectiveQuotaNow}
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

  const renderAddInstanceDialog = () => (
    <>
      {isAddInstanceDialogOpen && !readOnly ? (
        <AddProviderInstanceDialog
          key={
            addInstanceInitialRelay
              ? `relay:${addInstanceInitialRelay}`
              : (addInstanceInitialDriver ?? "all")
          }
          open
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          initialDriver={addInstanceInitialDriver}
          initialRelay={addInstanceInitialRelay}
          onOpenChange={(open) => {
            setIsAddInstanceDialogOpen(open);
            if (!open) {
              setAddInstanceInitialDriver(undefined);
              setAddInstanceInitialRelay(undefined);
            }
          }}
          onCreated={(instanceId, driver) => {
            const createdRelay =
              addInstanceInitialRelay === "gettoken" ? ("gettoken" as const) : undefined;
            navigateView({
              kind: "instance",
              instanceId,
              driver,
              ...(createdRelay ? { relay: createdRelay } : {}),
            });
            postSignInImport.triggerScanForDrivers([driver]);
          }}
        />
      ) : null}
      <PostSignInProjectImportDialog {...postSignInImport.dialogProps} />
      <AlertDialog
        open={pendingDeleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !isDeletingInstance) {
            setPendingDeleteTarget(null);
            setDeleteLocalConfigChecked(false);
          }
        }}
      >
        <AlertDialogPopup>
          {pendingDeleteTarget ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {gt("Remove the {provider} provider instance?", {
                    provider: providerInstanceName(pendingDeleteTarget.instance),
                  })}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  <T>Remove this provider instance and its saved settings from this device.</T>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <div className="px-6 pb-5">
                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-muted/35 p-3 text-left transition-colors hover:bg-muted/55">
                  <Checkbox
                    checked={deleteLocalConfigChecked}
                    disabled={isDeletingInstance}
                    onCheckedChange={(checked) => setDeleteLocalConfigChecked(Boolean(checked))}
                    className="mt-0.5"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">
                      <T>Also delete local config directory</T>
                    </span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                      <T>
                        Permanently removes{" "}
                        <code className="rounded bg-muted px-1 py-0.5 font-mono text-2xs text-foreground">
                          <Var>{pendingDeleteTarget.localConfigPath}</Var>
                        </code>{" "}
                        from disk so it will not be scanned again.
                      </T>
                    </span>
                  </span>
                </label>
              </div>
              <AlertDialogFooter>
                <AlertDialogClose
                  render={
                    <Button variant="outline" disabled={isDeletingInstance}>
                      <T>Cancel</T>
                    </Button>
                  }
                />
                <Button
                  variant="destructive"
                  disabled={isDeletingInstance}
                  onClick={() => {
                    const target = pendingDeleteTarget;
                    const deleteDir = deleteLocalConfigChecked;
                    setIsDeletingInstance(true);
                    void performDeleteInstance(
                      target.instanceId,
                      target.instance,
                      deleteDir,
                    ).finally(() => {
                      setIsDeletingInstance(false);
                      setPendingDeleteTarget(null);
                      setDeleteLocalConfigChecked(false);
                    });
                  }}
                >
                  <T>Delete provider</T>
                </Button>
              </AlertDialogFooter>
            </>
          ) : null}
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );

  const renderCurrentView = () => {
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
                : gt("Back to Model Setup")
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
        </>
      );
    }

    if (currentView.kind === "relay") {
      const categoryRelay = currentView.relay;
      const categoryLabel = PROVIDER_SETTINGS_RELAY_LABELS[categoryRelay];
      const categoryRows = rows.filter((row) => row.relayProvider === categoryRelay);
      const categorySummary = summarizeProviderAccounts(
        categoryRows.map((row) => {
          const instance = row.explicitInstance ?? { driver: row.driver };
          const enabled = showProjectOverride
            ? resolveProjectProviderInstanceEnabled(
                settings,
                representativeProjectId,
                row.instanceId,
              )
            : resolveProviderInstanceEnabled(instance);
          const liveProvider = liveProviderByInstanceId.get(row.instanceId);
          return {
            driver: row.driver,
            enabled,
            authenticated: enabled && liveProvider?.auth.status === "authenticated",
          };
        }),
      );
      const isRefreshingCategory =
        isRefreshingProviders ||
        categoryRows.some((row) => refreshingInstanceIds.has(row.instanceId));
      const representativeDriver = categoryRows[0]?.driver ?? ProviderDriverKind.make("codex");
      const canAddRelay = canAddProvider && categoryRelay === "gettoken";
      const scannableRelayDrivers = Array.from(
        new Set(
          categoryRows
            .map((row) => row.driver)
            .filter((driverKind) => toAgentSessionSources([driverKind]).length > 0),
        ),
      );

      return (
        <>
          <SubpageBackHeader
            backLabel={gt("Back to Model Setup")}
            onBack={() => navigateView({ kind: "overview" })}
            trailing={refreshAndUpdatesAction}
          />
          {renderDeviceTabsBar()}
          {renderReadOnlyBanner()}
          <SettingsSection
            title={categoryLabel}
            icon={
              <ProviderInstanceIcon
                driverKind={representativeDriver}
                displayName={categoryLabel}
                relayProvider={categoryRelay}
                className="size-5 shrink-0"
                iconClassName="size-4"
              />
            }
            titleAction={
              canAddRelay ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        onClick={() => {
                          setAddInstanceInitialDriver(undefined);
                          setAddInstanceInitialRelay("gettoken");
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
                {canScanLocalSessions && !readOnly && scannableRelayDrivers.length > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={postSignInImport.isScanning}
                    aria-busy={postSignInImport.isScanning}
                    onClick={() =>
                      postSignInImport.triggerManualScanForDrivers(scannableRelayDrivers)
                    }
                  >
                    {postSignInImport.isScanning ? (
                      <Spinner className="size-3.5" />
                    ) : (
                      <FolderSearchIcon aria-hidden />
                    )}
                    {postSignInImport.isScanning ? gt("Scanning…") : gt("Scan projects & sessions")}
                  </Button>
                ) : null}
              </div>
            }
            variant="plain"
          >
            <SettingsGroup divided={false} className="overflow-hidden">
              {categorySummary.total > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 border-b border-border/60 bg-muted/15 px-3 py-2.5 text-xs sm:px-4">
                  <span className="font-medium text-foreground tabular-nums">
                    {gt("{count, plural, one {{count} account} other {{count} accounts}}", {
                      count: categorySummary.total,
                    })}
                  </span>
                  <span className="text-2xs tabular-nums text-muted-foreground">
                    {gt("{enabled} enabled · {authenticated} signed in", {
                      enabled: categorySummary.enabled,
                      authenticated: categorySummary.authenticated,
                    })}
                  </span>
                </div>
              ) : null}

              {categoryRows.length > 0 ? (
                <div className="divide-y divide-border/50">
                  {categoryRows.map((row) => renderProviderInstance(row, "list"))}
                </div>
              ) : (
                <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                  {gt("No {provider} accounts configured.", { provider: categoryLabel })}
                </div>
              )}

              {canAddRelay ? (
                <button
                  type="button"
                  className="flex w-full cursor-pointer items-center gap-3 border-t border-border/50 px-3 py-3 text-left text-sm text-muted-foreground transition-colors outline-none hover:bg-muted/25 hover:text-foreground focus-visible:bg-muted/25 focus-visible:text-foreground sm:px-4"
                  onClick={() => {
                    setAddInstanceInitialDriver(undefined);
                    setAddInstanceInitialRelay("gettoken");
                    setIsAddInstanceDialogOpen(true);
                  }}
                >
                  <PlusIcon className="size-4 shrink-0" />
                  {gt("Add {provider} account", { provider: categoryLabel })}
                </button>
              ) : null}
            </SettingsGroup>
          </SettingsSection>
        </>
      );
    }

    if (currentView.kind === "category") {
      const categoryDriver = currentView.driver;
      const categoryLabel = providerClients.get(categoryDriver)?.label ?? String(categoryDriver);
      const categoryRows = rows.filter(
        (row) => row.driver === categoryDriver && row.relayProvider === undefined,
      );
      const categorySummary = summarizeProviderAccounts(
        categoryRows.map((row) => {
          const instance = row.explicitInstance ?? { driver: row.driver };
          const enabled = showProjectOverride
            ? resolveProjectProviderInstanceEnabled(
                settings,
                representativeProjectId,
                row.instanceId,
              )
            : resolveProviderInstanceEnabled(instance);
          const liveProvider = liveProviderByInstanceId.get(row.instanceId);
          return {
            driver: row.driver,
            enabled,
            authenticated: enabled && liveProvider?.auth.status === "authenticated",
          };
        }),
      );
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
        const exhausted = isProviderAccountQuotaExhausted(liveProvider, effectiveQuotaNow);
        if (exhausted === null) continue;
        if (exhausted) quotaExhaustedCount += 1;
        else quotaAvailableCount += 1;
      }

      const representativeCategoryRow =
        categoryRows.find((row) => row.isDefault) ?? categoryRows[0];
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
            backLabel={gt("Back to Model Setup")}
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
                          setAddInstanceInitialRelay(undefined);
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
                {canScanLocalSessions &&
                !readOnly &&
                toAgentSessionSources([categoryDriver]).length > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={postSignInImport.isScanning}
                    aria-busy={postSignInImport.isScanning}
                    onClick={() => postSignInImport.triggerManualScanForDrivers([categoryDriver])}
                  >
                    {postSignInImport.isScanning ? (
                      <Spinner className="size-3.5" />
                    ) : (
                      <FolderSearchIcon aria-hidden />
                    )}
                    {postSignInImport.isScanning ? gt("Scanning…") : gt("Scan projects & sessions")}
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
                      ? gt(
                          "{enabled} enabled · {available} with quota · {exhausted} limit reached",
                          {
                            enabled: categorySummary.enabled,
                            available: quotaAvailableCount,
                            exhausted: quotaExhaustedCount,
                          },
                        )
                      : gt("{enabled} enabled · {authenticated} signed in", {
                          enabled: categorySummary.enabled,
                          authenticated: categorySummary.authenticated,
                        })}
                  </span>
                </div>
              ) : null}

              {categoryRows.length > 0 ? (
                <div className="divide-y divide-border/50">
                  {categoryRows.map((row) => renderProviderInstance(row, "list"))}
                </div>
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
                    setAddInstanceInitialRelay(undefined);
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
          {hasBotvisFeature && !isProjectScoped && categoryDriver === "codex" ? (
            <ChatGptDotIntegrationsSection environmentId={environmentId} readOnly={readOnly} />
          ) : null}
        </>
      );
    }

    if (currentView.kind === "instance") {
      const returnToRelay =
        currentView.relay !== undefined &&
        rows.filter((row) => row.relayProvider === currentView.relay).length > 1
          ? currentView.relay
          : undefined;
      const returnToCategoryDriver =
        returnToRelay === undefined &&
        currentView.driver !== undefined &&
        rows.filter((row) => row.driver === currentView.driver && row.relayProvider === undefined)
          .length > 1
          ? currentView.driver
          : undefined;
      const returnToCategoryLabel = returnToRelay
        ? PROVIDER_SETTINGS_RELAY_LABELS[returnToRelay]
        : returnToCategoryDriver
          ? (providerClients.get(returnToCategoryDriver)?.label ?? String(returnToCategoryDriver))
          : null;
      const instanceDisplayName = selectedRow
        ? providerInstanceName(selectedRow.explicitInstance ?? { driver: selectedRow.driver })
        : null;
      const backTarget: ProviderSettingsView =
        currentView.section !== undefined && selectedRow !== null
          ? {
              kind: "instance",
              instanceId: selectedRow.instanceId,
              ...(currentView.driver !== undefined ? { driver: currentView.driver } : {}),
              ...(currentView.relay !== undefined ? { relay: currentView.relay } : {}),
            }
          : returnToRelay !== undefined
            ? { kind: "relay", relay: returnToRelay }
            : returnToCategoryDriver !== undefined
              ? { kind: "category", driver: returnToCategoryDriver }
              : { kind: "overview" };
      const backLabel =
        currentView.section !== undefined && instanceDisplayName !== null
          ? gt("Back to {provider}", { provider: instanceDisplayName })
          : returnToCategoryLabel !== null
            ? gt("Back to {provider}", { provider: returnToCategoryLabel })
            : gt("Back to Model Setup");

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
                    <T>Back to Model Setup</T>
                  </Button>
                </div>
              </SettingsGroup>
            )}
          </div>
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
                <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                  <Select<string>
                    disabled={!canEditDefaultAgent}
                    value={defaultAgent.groupKey}
                    onValueChange={(value) => {
                      if (value && isProviderSettingsGroupKey(value)) {
                        selectDefaultAgent(value);
                      }
                    }}
                  >
                    <SelectTrigger size="sm" className="min-w-44" aria-label={gt("Default agent")}>
                      {defaultAgent.groupKey !== null && defaultAgent.driver !== null ? (
                        <ProviderInstanceIcon
                          driverKind={defaultAgent.driver}
                          displayName={groupLabelForKey(defaultAgent.groupKey)}
                          relayProvider={defaultAgent.relay ?? undefined}
                          className="size-4 shrink-0"
                          iconClassName="size-3.5"
                        />
                      ) : null}
                      <SelectValue>
                        {(value: string | null) =>
                          value !== null && isProviderSettingsGroupKey(value)
                            ? groupLabelForKey(value)
                            : gt("Automatic")
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end" alignItemWithTrigger={false}>
                      {groupedRows.map((group) => {
                        const groupLabel = groupLabelForKey(group.key);
                        const enabledCount = group.items.filter((row) => {
                          const instance = row.explicitInstance ?? { driver: row.driver };
                          return showProjectOverride
                            ? resolveProjectProviderInstanceEnabled(
                                settings,
                                representativeProjectId,
                                row.instanceId,
                              )
                            : resolveProviderInstanceEnabled(instance);
                        }).length;
                        const groupAllowed = group.items.some((row) =>
                          isManagedDriverAllowed(managedPolicy, row.driver),
                        );
                        const disabled = enabledCount === 0 || !groupAllowed;
                        return (
                          <SelectItem key={group.key} value={group.key} disabled={disabled}>
                            <span className="inline-flex items-center gap-2">
                              <ProviderInstanceIcon
                                driverKind={group.driver}
                                displayName={groupLabel}
                                relayProvider={group.relay}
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
                  {!isProjectScoped &&
                  defaultAgent.driver !== null &&
                  defaultAgent.relay === null &&
                  defaultDriverEnabledAccounts.length >= 2 ? (
                    <Select
                      disabled={!canEditDefaultAgent}
                      value={
                        effectiveDefaultAccountMode === "auto"
                          ? "__auto__"
                          : (activeDefaultInstanceId ?? null)
                      }
                      onValueChange={(value) => {
                        if (value) {
                          selectDefaultAccountMode(value);
                        }
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        className="min-w-36"
                        aria-label={gt("Default agent account")}
                      >
                        <SelectValue>
                          {(value: string | null) => {
                            if (value === "__auto__") return gt("Auto-switch account");
                            const matched = defaultDriverEnabledAccounts.find(
                              (entry) => entry.instanceId === value,
                            );
                            return matched?.displayName ?? value ?? gt("Auto-switch account");
                          }}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        {isAutoSwitchableDriver(defaultAgent.driver) ? (
                          <SelectItem value="__auto__">{gt("Auto-switch account")}</SelectItem>
                        ) : null}
                        {defaultDriverEnabledAccounts.map((entry) => (
                          <SelectItem key={entry.instanceId} value={entry.instanceId}>
                            {entry.displayName}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  ) : null}
                </div>
              ) : (
                <span className="text-sm text-muted-foreground">
                  <T>No providers available</T>
                </span>
              )
            }
          />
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
                    value={
                      activeDefaultModel
                        ? encodeAgentDefaultModelOptionValue(
                            activeDefaultInstanceId,
                            activeDefaultModel,
                          )
                        : null
                    }
                    onValueChange={(value) => {
                      if (!value) return;
                      const decoded = decodeAgentDefaultModelOptionValue(value);
                      if (decoded) {
                        selectDefaultModel(decoded.instanceId, decoded.slug);
                      }
                    }}
                  >
                    <SelectTrigger size="sm" className="min-w-44" aria-label={gt("Default model")}>
                      <SelectValue>
                        {(value: string | null) => {
                          const matched = defaultModelOptions.find(
                            (option) => option.value === value,
                          );
                          return (
                            matched?.name ??
                            (value
                              ? (decodeAgentDefaultModelOptionValue(value)?.slug ?? value)
                              : gt("Automatic"))
                          );
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end" alignItemWithTrigger={false}>
                      {defaultModelOptions.map((option) => (
                        <SelectItem
                          key={option.value}
                          value={option.value}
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
                          createModelSelection(
                            activeDefaultInstanceId,
                            activeDefaultModel,
                            options,
                          ),
                        )
                      }
                    />
                  ) : null}
                </div>
              }
            />
          ) : null}
          {!isProjectScoped ? (
            <>
              <SettingsRow
                {...searchableSetting("secondary-default-agent")}
                description={gt(
                  "Backup agent used to automatically retry scheduled tasks when the default agent fails or runs out of usage.",
                )}
                resetAction={
                  settings.fallbackModelSelection !== null && canEditDefaultAgent ? (
                    <SettingResetButton
                      ariaLabel={gt("Reset secondary default agent")}
                      onClick={resetFallbackAgent}
                    />
                  ) : null
                }
                control={
                  groupedRows.length > 0 ? (
                    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                      <Select<string>
                        disabled={!canEditDefaultAgent}
                        value={fallbackAgent.groupKey ?? "__none__"}
                        onValueChange={(value) => {
                          if (value === "__none__") {
                            selectFallbackAgent(null);
                          } else if (value && isProviderSettingsGroupKey(value)) {
                            selectFallbackAgent(value);
                          }
                        }}
                      >
                        <SelectTrigger
                          size="sm"
                          className="min-w-44"
                          aria-label={gt("Secondary default agent")}
                        >
                          {fallbackAgent.groupKey !== null && fallbackAgent.driver !== null ? (
                            <ProviderInstanceIcon
                              driverKind={fallbackAgent.driver}
                              displayName={groupLabelForKey(fallbackAgent.groupKey)}
                              relayProvider={fallbackAgent.relay ?? undefined}
                              className="size-4 shrink-0"
                              iconClassName="size-3.5"
                            />
                          ) : null}
                          <SelectValue>
                            {(value: string | null) =>
                              value !== null &&
                              value !== "__none__" &&
                              isProviderSettingsGroupKey(value)
                                ? groupLabelForKey(value)
                                : gt("None", { $context: "no fallback model" })
                            }
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup align="end" alignItemWithTrigger={false}>
                          <SelectItem value="__none__">
                            {gt("None", { $context: "no fallback model" })}
                          </SelectItem>
                          {groupedRows.map((group) => {
                            const groupLabel = groupLabelForKey(group.key);
                            const enabledCount = group.items.filter((row) => {
                              const instance = row.explicitInstance ?? { driver: row.driver };
                              return resolveProviderInstanceEnabled(instance);
                            }).length;
                            const groupAllowed = group.items.some((row) =>
                              isManagedDriverAllowed(managedPolicy, row.driver),
                            );
                            const selectable =
                              enabledCount > 0 &&
                              groupAllowed &&
                              buildFallbackAgentSelectionForGroup({
                                ...fallbackContext,
                                groupKey: group.key,
                              }) !== null;
                            return (
                              <SelectItem key={group.key} value={group.key} disabled={!selectable}>
                                <span className="inline-flex items-center gap-2">
                                  <ProviderInstanceIcon
                                    driverKind={group.driver}
                                    displayName={groupLabel}
                                    relayProvider={group.relay}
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
                      {fallbackAgent.driver !== null &&
                      fallbackAgent.relay === null &&
                      fallbackDriverEnabledAccounts.length >= 2 ? (
                        <Select
                          disabled={!canEditDefaultAgent}
                          value={
                            fallbackAgent.accountMode === "auto"
                              ? "__auto__"
                              : (activeFallbackInstanceId ?? null)
                          }
                          onValueChange={(value) => {
                            if (value) {
                              selectFallbackAccountMode(value);
                            }
                          }}
                        >
                          <SelectTrigger
                            size="sm"
                            className="min-w-36"
                            aria-label={gt("Secondary default agent account")}
                          >
                            <SelectValue>
                              {(value: string | null) => {
                                if (value === "__auto__") return gt("Auto-switch account");
                                const matched = fallbackDriverEnabledAccounts.find(
                                  (entry) => entry.instanceId === value,
                                );
                                return matched?.displayName ?? value ?? gt("Auto-switch account");
                              }}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup align="end" alignItemWithTrigger={false}>
                            {isAutoSwitchableDriver(fallbackAgent.driver) ? (
                              <SelectItem
                                value="__auto__"
                                disabled={
                                  fallbackAgent.selection !== null &&
                                  fallbackConflicts(fallbackAgent.selection, "auto")
                                }
                              >
                                {gt("Auto-switch account")}
                              </SelectItem>
                            ) : null}
                            {fallbackDriverEnabledAccounts.map((entry) => {
                              const disabled = !pinnedFallback(entry.instanceId);
                              return (
                                <SelectItem
                                  key={entry.instanceId}
                                  value={entry.instanceId}
                                  disabled={disabled}
                                >
                                  {entry.displayName}
                                </SelectItem>
                              );
                            })}
                          </SelectPopup>
                        </Select>
                      ) : null}
                    </div>
                  ) : (
                    <span className="text-sm text-muted-foreground">
                      <T>No providers available</T>
                    </span>
                  )
                }
              />
              {activeFallbackInstanceId !== null && fallbackModelOptions.length > 0 ? (
                <SettingsRow
                  id="secondary-default-agent-model"
                  title={gt("Secondary default model")}
                  description={gt("Model used when falling back to the secondary default agent.")}
                  control={
                    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                      <Select
                        disabled={!canEditDefaultAgent}
                        value={
                          activeFallbackModel
                            ? encodeAgentDefaultModelOptionValue(
                                activeFallbackInstanceId,
                                activeFallbackModel,
                              )
                            : null
                        }
                        onValueChange={(value) => {
                          if (!value) return;
                          const decoded = decodeAgentDefaultModelOptionValue(value);
                          if (decoded) {
                            selectFallbackModel(decoded.instanceId, decoded.slug);
                          }
                        }}
                      >
                        <SelectTrigger
                          size="sm"
                          className="min-w-44"
                          aria-label={gt("Secondary default model")}
                        >
                          <SelectValue>
                            {(value: string | null) => {
                              const matched = fallbackModelOptions.find(
                                (option) => option.value === value,
                              );
                              return (
                                matched?.name ??
                                (value
                                  ? (decodeAgentDefaultModelOptionValue(value)?.slug ?? value)
                                  : gt("Automatic"))
                              );
                            }}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup align="end" alignItemWithTrigger={false}>
                          {fallbackModelOptions.map((option) => {
                            const optionDriver =
                              defaultProviderEntries.find(
                                (entry) => entry.instanceId === option.instanceId,
                              )?.driverKind ?? fallbackAgent.driver;
                            return (
                              <SelectItem
                                key={option.value}
                                value={option.value}
                                disabled={
                                  option.isUnavailable === true ||
                                  fallbackConflicts(
                                    {
                                      instanceId: option.instanceId,
                                      model: option.slug,
                                    },
                                    undefined,
                                    optionDriver,
                                  )
                                }
                              >
                                {option.name}
                              </SelectItem>
                            );
                          })}
                        </SelectPopup>
                      </Select>
                      {activeFallbackEntry && activeFallbackModel && canEditDefaultAgent ? (
                        <TraitsPicker
                          provider={activeFallbackEntry.driverKind}
                          instanceId={activeFallbackInstanceId}
                          models={activeFallbackEntry.models}
                          model={activeFallbackModel}
                          modelOptions={fallbackAgent.selection?.options ?? []}
                          allowPromptInjectedEffort={false}
                          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                          onModelOptionsChange={(options) =>
                            updateSettings({
                              fallbackModelSelection: createModelSelection(
                                activeFallbackInstanceId,
                                activeFallbackModel,
                                options,
                              ),
                            })
                          }
                        />
                      ) : null}
                    </div>
                  }
                />
              ) : null}
            </>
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
                <SelectTrigger
                  size="sm"
                  className="min-w-44"
                  aria-label={gt("Default permissions")}
                >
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
                        setAddInstanceInitialRelay(undefined);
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
                const groupLabel = groupLabelForKey(group.key);
                const enabledCount = group.items.filter((row) => {
                  const instance = row.explicitInstance ?? { driver: row.driver };
                  return showProjectOverride
                    ? resolveProjectProviderInstanceEnabled(
                        settings,
                        representativeProjectId,
                        row.instanceId,
                      )
                    : resolveProviderInstanceEnabled(instance);
                }).length;
                const authenticatedCount = group.items.filter((row) => {
                  const instance = row.explicitInstance ?? { driver: row.driver };
                  const enabled = showProjectOverride
                    ? resolveProjectProviderInstanceEnabled(
                        settings,
                        representativeProjectId,
                        row.instanceId,
                      )
                    : resolveProviderInstanceEnabled(instance);
                  const liveProvider = liveProviderByInstanceId.get(row.instanceId);
                  return enabled && liveProvider?.auth.status === "authenticated";
                }).length;
                const groupManagedAllowed = group.items.some((row) =>
                  isManagedDriverAllowed(managedPolicy, row.driver),
                );
                const groupEnabled = enabledCount > 0;
                const groupPartiallyEnabled = enabledCount > 0 && enabledCount < group.items.length;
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
                const singleInstance = singleItem
                  ? (singleItem.explicitInstance ?? { driver: singleItem.driver })
                  : undefined;
                const singleEnabled = singleItem
                  ? showProjectOverride
                    ? resolveProjectProviderInstanceEnabled(
                        settings,
                        representativeProjectId,
                        singleItem.instanceId,
                      )
                    : resolveProviderInstanceEnabled(singleInstance!)
                  : false;
                const singleLiveProvider = singleItem
                  ? liveProviderByInstanceId.get(singleItem.instanceId)
                  : undefined;
                const singleDescriptor = singleItem
                  ? resolveProviderAccountDescriptor({
                      instance: singleInstance!,
                      liveProvider: singleLiveProvider,
                    })
                  : null;
                const singlePlanBadge = singleItem
                  ? resolveProviderPlanBadge(singleLiveProvider, singleInstance)
                  : null;
                const singleHasDetailedQuota =
                  singleEnabled &&
                  (isProviderRateLimited(singleLiveProvider, effectiveQuotaNow) ||
                    (singleItem !== undefined &&
                      verificationOutcomeByInstanceId.get(singleItem.instanceId) === "verified") ||
                    (singleLiveProvider?.usageLimits !== undefined &&
                      (singleLiveProvider.usageLimits.windows.length > 0 ||
                        singleLiveProvider.usageLimits.unavailable?.reason === "probeFailed")));
                const singleQuota =
                  singleItem && !singleHasDetailedQuota
                    ? summarizeProviderAccountQuota(singleLiveProvider, effectiveQuotaNow)
                    : null;
                const singleQuotaText = singleQuota
                  ? singleQuota.rateLimited
                    ? gt("Rate-limited")
                    : singleQuota.exhausted
                      ? gt("Limit reached")
                      : gt("{remaining}% left", { remaining: singleQuota.remainingPercent })
                  : null;
                let groupQuotaAvailableCount = 0;
                let groupQuotaExhaustedCount = 0;
                for (const row of group.items) {
                  const instance = row.explicitInstance ?? { driver: row.driver };
                  const enabled = showProjectOverride
                    ? resolveProjectProviderInstanceEnabled(
                        settings,
                        representativeProjectId,
                        row.instanceId,
                      )
                    : resolveProviderInstanceEnabled(instance);
                  if (!enabled) continue;
                  const exhausted = isProviderAccountQuotaExhausted(
                    liveProviderByInstanceId.get(row.instanceId),
                    effectiveQuotaNow,
                  );
                  if (exhausted === null) continue;
                  if (exhausted) groupQuotaExhaustedCount += 1;
                  else groupQuotaAvailableCount += 1;
                }
                const isRefreshingGroup =
                  isRefreshingProviders ||
                  group.items.some((row) => refreshingInstanceIds.has(row.instanceId));
                const summaryLine =
                  group.items.length > 1 && groupQuotaAvailableCount + groupQuotaExhaustedCount > 0
                    ? gt("{enabled} enabled · {available} with quota · {exhausted} limit reached", {
                        enabled: enabledCount,
                        available: groupQuotaAvailableCount,
                        exhausted: groupQuotaExhaustedCount,
                      })
                    : gt("{enabled} enabled · {authenticated} signed in", {
                        enabled: enabledCount,
                        authenticated: authenticatedCount,
                      });
                const singleSubtitleParts = [
                  singleDescriptor?.value,
                  summaryLine,
                  singleQuotaText,
                ].filter((part): part is string => Boolean(part));
                const groupCliAction =
                  !readOnly && group.relay === undefined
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
                const canAddToGroup =
                  canAddProvider && (group.relay === undefined || group.relay === "gettoken");

                return (
                  <div key={group.key} data-provider-group={group.key}>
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
                                ...(group.relay ? { relay: group.relay } : {}),
                              })
                            : group.relay
                              ? navigateView({ kind: "relay", relay: group.relay })
                              : navigateView({ kind: "category", driver: group.driver })
                        }
                        aria-label={gt("Open {provider}", { provider: groupLabel })}
                      />
                      <div
                        className={cn(
                          "pointer-events-none flex min-w-0 flex-1 items-center gap-3 transition-opacity",
                          !groupEnabled && "opacity-60 group-hover:opacity-100",
                        )}
                      >
                        <ProviderInstanceIcon
                          driverKind={group.driver}
                          displayName={groupLabel}
                          relayProvider={group.relay}
                          className="size-6 shrink-0"
                          iconClassName="size-4.5"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium text-foreground">
                              {groupLabel}
                            </span>
                            {defaultAgent.groupKey === group.key ? (
                              <Badge variant="info" size="sm" className="shrink-0">
                                {gt("Default")}
                              </Badge>
                            ) : null}
                            {singleItem ? (
                              <ProviderPlanBadge
                                planBadge={singlePlanBadge}
                                liveProvider={singleLiveProvider}
                                className="shrink-0"
                              />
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
                        {canRefreshProviders && enabledCount > 0 ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  size="icon-micro"
                                  variant="ghost-muted"
                                  disabled={isRefreshingGroup}
                                  aria-busy={isRefreshingGroup}
                                  aria-label={gt("Refresh {provider} quota", {
                                    provider: groupLabel,
                                  })}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    void refreshCategoryQuota(group.items);
                                  }}
                                >
                                  <RefreshIcon refreshing={isRefreshingGroup} />
                                </Button>
                              }
                            />
                            <TooltipPopup side="top">
                              {isRefreshingGroup ? gt("Refreshing…") : gt("Refresh quota")}
                            </TooltipPopup>
                          </Tooltip>
                        ) : null}
                        {canAddToGroup ? (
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
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    if (group.relay === "gettoken") {
                                      setAddInstanceInitialDriver(undefined);
                                      setAddInstanceInitialRelay("gettoken");
                                    } else {
                                      setAddInstanceInitialRelay(undefined);
                                      setAddInstanceInitialDriver(group.driver);
                                    }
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
                        {!readOnly ? (
                          <Switch
                            size="sm"
                            checked={groupEnabled}
                            mixed={groupPartiallyEnabled}
                            disabled={
                              (showProjectOverride && !canWriteSettings) ||
                              (!groupEnabled && !groupManagedAllowed)
                            }
                            onClick={(event) => event.stopPropagation()}
                            onCheckedChange={(checked) =>
                              void toggleGroupEnabled(group.items, Boolean(checked))
                            }
                            aria-label={
                              group.items.length > 1
                                ? gt("Enable all {provider} accounts", { provider: groupLabel })
                                : gt("Enable {provider}", { provider: groupLabel })
                            }
                          />
                        ) : null}
                        <ChevronRightIcon
                          aria-hidden
                          className="pointer-events-none size-4 shrink-0 text-muted-foreground"
                        />
                      </div>
                    </div>
                    {group.items.length > 1 ? (
                      <div className="divide-y divide-border/40 border-t border-border/40 bg-muted/10 ps-3 sm:ps-5">
                        {group.items.map((item) => renderProviderInstance(item, "list"))}
                      </div>
                    ) : singleItem && singleHasDetailedQuota ? (
                      <div className="px-3 pb-3 sm:px-4">
                        <ProviderAccountQuotaPanel
                          driver={singleItem.driver}
                          accentColor={singleInstance?.accentColor}
                          usageLimits={singleLiveProvider?.usageLimits}
                          rateLimitedUntil={singleLiveProvider?.rateLimitedUntil}
                          now={effectiveQuotaNow}
                          accountEmail={singleLiveProvider?.auth.email}
                          instanceId={singleItem.instanceId}
                          displayName={singleItem.explicitInstance?.displayName ?? groupLabel}
                          isRefreshing={isRefreshingGroup}
                          verificationOutcome={
                            verificationOutcomeByInstanceId.get(singleItem.instanceId) ?? null
                          }
                          onRecheckVerification={
                            canRefreshProviders && singleEnabled
                              ? () => void actions.refreshInstance(singleItem.instanceId)
                              : undefined
                          }
                          onDismissVerifiedNotice={() =>
                            actions.dismissVerifiedNotice(singleItem.instanceId)
                          }
                        />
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
                    setAddInstanceInitialRelay(undefined);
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

        {hasBotvisFeature && !isProjectScoped ? (
          <ChatGptDotIntegrationsSection environmentId={environmentId} readOnly={readOnly} />
        ) : null}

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
      </>
    );
  };

  return (
    <>
      {renderCurrentView()}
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
  readonly dismissVerifiedNotice: (instanceId: ProviderInstanceId) => void;
  readonly onProviderSignedIn: (driverKind: ProviderDriverKind) => void;
  readonly onScanLocalSessions: (drivers: ReadonlyArray<ProviderDriverKind>) => void;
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
  verificationOutcome,
  canRefresh,
  canScanLocalSessions,
  isScanningLocalSessions,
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
  readonly verificationOutcome: VerificationRecheckOutcome | null;
  readonly canRefresh: boolean;
  readonly canScanLocalSessions: boolean;
  readonly isScanningLocalSessions: boolean;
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

  const primarySetup =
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
        onSignedIn={() => actions.onProviderSignedIn(driver)}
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
    ) : mode === "editor" && driver === "opencode" && isManagedOpenCodeBinaryPath(binaryPath) ? (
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
        onSignedIn={() => actions.onProviderSignedIn(driver)}
      />
    ) : null;

  const localSessionsScanRow =
    mode === "editor" && canScanLocalSessions && toAgentSessionSources([driver]).length > 0 ? (
      <SettingsRow
        title={gt("Local projects & sessions")}
        description={gt(
          "Scan this computer for historical projects and recent sessions to import.",
        )}
        control={
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={isScanningLocalSessions}
            aria-busy={isScanningLocalSessions}
            onClick={() => actions.onScanLocalSessions([driver])}
          >
            {isScanningLocalSessions ? (
              <Spinner className="size-3.5" />
            ) : (
              <FolderSearchIcon aria-hidden />
            )}
            {isScanningLocalSessions ? gt("Scanning…") : gt("Scan & import")}
          </Button>
        }
      />
    ) : null;

  const setupContent =
    primarySetup && localSessionsScanRow ? (
      <>
        {primarySetup}
        {localSessionsScanRow}
      </>
    ) : (
      (primarySetup ?? localSessionsScanRow)
    );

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
      verificationOutcome={verificationOutcome}
      onDismissVerifiedNotice={() => actions.dismissVerifiedNotice(instanceId)}
      readOnly={readOnly}
      canWriteSettings={canWriteSettings}
      setup={setupContent}
      onUpdate={(next) => actions.updateInstance(instanceId, instance, next)}
      onDelete={readOnly ? undefined : () => actions.deleteInstance(instanceId, instance)}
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
