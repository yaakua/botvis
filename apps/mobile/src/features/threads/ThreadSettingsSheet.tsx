import {
  getPromptControlledTraits,
  getTraitSelectChange,
} from "@t3tools/client-runtime/model-traits";
import { useGT, useLocale, useMessages } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
} from "@t3tools/contracts";
import {
  modelPreferencesMigrationPatch,
  resolveModelPreferences,
} from "@t3tools/shared/serverSettings";
import type {
  EnvironmentId,
  GetTokenBalance,
  GetTokenChannelStats,
  GetTokenChannelStatsItem,
  GetTokenGateway,
  ModelSelection,
  ProjectId,
  ProviderOptionDescriptor,
  ProviderOptionSelection,
  RuntimeMode,
  ServerConfig,
  ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import {
  extractGetTokenTtft,
  findGetTokenChannelStatsItem,
  formatGetTokenMonitorMs,
  getGetTokenTtftSeverity,
  isGetTokenSnapshotStale,
  sortGetTokenModelsByHealth,
  summarizeGetTokenHealth,
  type GetTokenLatencySeverity,
  type GetTokenMonitorTone,
} from "@t3tools/client-runtime/gettoken-monitor";
import {
  resolveRelayModelRouteLabel,
  type ModelPickerRelayKind,
} from "@t3tools/client-runtime/model-picker-relay";
import {
  inferModelVendor,
  resolveConsumptionSpeed,
  sortModelsByConsumptionSpeed,
  type ModelVendorKey,
} from "@t3tools/client-runtime/model-vendor";
import type { LegendListRenderItemProps } from "@legendapp/list/react-native";
import { RegistryContext, useAtomMount, useAtomValue } from "@effect/atom-react";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import {
  matchesModelIdentity,
  getProviderOptionCurrentLabel,
  getProviderOptionCurrentValue,
} from "@t3tools/shared/model";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { type NativeStackNavigationProp } from "@react-navigation/native-stack";
import * as Haptics from "expo-haptics";
import { AsyncResult } from "effect/reactivity";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Keyboard, Platform, Pressable, ScrollView, TextInput, View } from "react-native";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { ROW_MIN_HEIGHT } from "../../components/ui/listMetrics";
import { RefreshControl } from "../../components/ui/RefreshControl";
import Animated, {
  FadeIn,
  FadeOut,
  LinearTransition,
  useReducedMotion,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ModelVendorIcon } from "../../components/ModelVendorIcon";
import { BotvisIcon, GetTokenIcon, ProviderIcon } from "../../components/ProviderIcon";
import { botvisMobileApi } from "../botvis/api";
import { cn } from "../../lib/cn";
import { useNowMinuteMs } from "../../lib/clock";
import { useReduceMotionEnabled } from "../../lib/appState";
import {
  buildModelOptions,
  groupByProvider,
  serverConfigForCwd,
  type ModelOption,
  type ProviderGroup,
  withStoredThreadModelOptions,
} from "../../lib/modelOptions";
import { groupModelsBySubProvider } from "@t3tools/client-runtime/providerSubProviders";
import {
  applyProviderOptionSelection,
  resolveProviderOptionDescriptors,
} from "../../lib/providerOptions";
import {
  rememberModelOptions,
  withRememberedModelOptions,
} from "../../state/use-model-option-memory";
import { ChatGptSharingStatus } from "./ChatGptSharingStatus";
import { AccountQuotaBadges } from "../usage/AccountQuotaBadges";
import { hasVisibleAccountQuota } from "../usage/accountQuotaSummary";
import { environmentCatalog } from "../../connection/catalog";
import { useEnvironmentQuery } from "../../state/query";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useThreadReportedModelSelection } from "../../state/entities";
import {
  setComposerDraftText,
  updateComposerDraftSettings,
  useComposerDraft,
  useComposerDraftSettings,
} from "../../state/use-composer-drafts";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { activeComposerDraftKey, useQueuedRunEdit } from "../../state/queued-run-edit";
import { selectThreadModel } from "../../state/thread-model-selection";
import { useThreadSelection } from "../../state/use-thread-selection";
import { useSelectedThreadWorktree } from "../../state/use-selected-thread-worktree";
import { providerWorkspaceSnapshotRefresh } from "../../state/provider-workspace-snapshot-refresh";
import { threadAllowsProviderSwitch } from "../../state/thread-provider-switching";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useNewTaskFlow } from "./new-task-flow-provider";
import {
  createProviderCatalogRefreshRunner,
  providerCatalogRefreshError,
} from "./provider-catalog-refresh";
import { ModelRow, ChoiceRow } from "./ThreadSettingsRows";
import {
  compatibleRuntimeModeForChoices,
  runtimeModeChoicesForSupportedModes,
  withManagedRuntimeModeLimits,
  type RuntimeModeChoice,
  selectableChoices,
} from "./thread-settings-options";
import {
  FAVORITES_AGENT_KEY,
  agentSupportsAutoSwitch,
  buildModelFamilyCounts,
  buildRelayCatalogModels,
  favoritesFirst,
  filterAgentAccounts,
  filterModelsByFamily,
  formatMobileModelSourceLabel,
  formatRelayModelDisplayLabel,
  getTokenBaseModelForOption,
  getTokenRouteLabelForOption,
  groupProviderGroupsByAgent,
  modelFavoriteKey,
  modelMatchesCatalogQuery,
  providerSectionIsCollapsed,
  resolveActiveAccountForAgent,
  resolveActiveAgentKey,
  resolveAutoSwitchAccountForAgent,
  resolveImmediateModelSelection,
  resolveMobileGetTokenGatewayAccount,
  resolveTargetModelForAccountSwitch,
  splitFooterOptionDescriptors,
  type AgentAccountEntry,
  type AgentGroup,
  type ModelFamilyFilterKey,
} from "./thread-settings-sheet-state";
import { formatProviderUpdateRequiredNotice } from "@t3tools/client-runtime/providerUpdateRequiredModels";
import type { MessageResolver } from "../../i18n/messages";

const THREAD_SETTINGS_MAINTAIN_VISIBLE_CONTENT_POSITION = {
  data: false,
  size: true,
} as const;
const THREAD_SETTINGS_CATALOG_LAYOUT_TRANSITION = LinearTransition.duration(160);
const THREAD_SETTINGS_CATALOG_ENTER_TRANSITION = FadeIn.duration(120);
const THREAD_SETTINGS_CATALOG_EXIT_TRANSITION = FadeOut.duration(100);
const ACCOUNT_FILTER_THRESHOLD = 6;
const EMPTY_MODEL_FAVORITES: ReadonlyArray<{
  readonly provider: ProviderInstanceId;
  readonly model: string;
}> = [];
// Servers that predate `migrateModelPreferences` drop it and keep reporting null favorites.
const attemptedMigrationGenerations = new Map<EnvironmentId, number>();

const POPOVER_ELEVATION_STYLE = Platform.select({
  ios: {
    shadowColor: "#000000",
    shadowOpacity: 0.16,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
  },
  android: { elevation: 8 },
  default: {},
});

type FooterPopoverState =
  | { readonly kind: "runtime" }
  | { readonly kind: "descriptor"; readonly id: string }
  | { readonly kind: "gettokenGateway" }
  | null;

type MobileSortMode = "default" | "speed" | "health";

type MobileGetTokenMonitorState = {
  readonly stats: GetTokenChannelStats | null;
  readonly checkedAtMs: number;
  readonly loading: boolean;
  readonly error: boolean;
};

type MobileBotvisBalanceState = {
  readonly connected: boolean;
  readonly balanceCredits: number | null;
  readonly frozenCredits: number;
  readonly spentTodayCredits: number;
} | null;

type ThreadSettingsSessionProps = {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly cwd: string | null;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly lockedProviderInstanceId?: ProviderInstanceId;
  readonly providerGroups: ReadonlyArray<ProviderGroup>;
  readonly selectedModel: ModelSelection | null;
  readonly prompt: string;
  readonly onPromptChange: (prompt: string) => void;
  readonly reportedModelSelection?: ModelSelection | null;
  readonly onSelectModel: (option: ModelOption) => void;
  readonly restoreSelection?: (selection: ModelSelection) => ModelSelection;
  readonly optionDescriptors: ReadonlyArray<ProviderOptionDescriptor>;
  readonly onUpdateOptionSelections: (selections: ReadonlyArray<ProviderOptionSelection>) => void;
  readonly runtimeMode: RuntimeMode;
  readonly onUpdateRuntimeMode: (mode: RuntimeMode) => void;
  readonly initialOpenAccountSwitcher?: boolean;
  readonly initialAgentInstanceId?: ProviderInstanceId;
  readonly initialPreferredModel?: string;
  readonly onClose: () => void;
};

/** The composer draft the sheet edits: the thread's own, or a queued message being edited. */
export type ExistingThreadSettingsRouteParams = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly draftKey: string;
  readonly initialOpenAccountSwitcher?: boolean;
  readonly initialAgentInstanceId?: ProviderInstanceId;
  readonly initialPreferredModel?: string;
};

type ThreadSettingsSessionValue = {
  readonly environmentId: EnvironmentId | null;
  readonly config: ServerConfig | undefined;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly providerGroups: ReadonlyArray<ProviderGroup>;
  readonly agentGroups: ReadonlyArray<AgentGroup>;
  readonly activeAgentKey: string | null;
  readonly activeAgent: AgentGroup | null;
  readonly activeAccount: AgentAccountEntry | null;
  readonly relayCatalog: {
    readonly models: ReadonlyArray<ModelOption>;
    readonly channelsByBaseModel: ReadonlyMap<string, ReadonlyArray<ModelOption>>;
  } | null;
  readonly familyByRelay: Readonly<Record<ModelPickerRelayKind, ModelFamilyFilterKey>>;
  readonly setFamilyForRelay: (relay: ModelPickerRelayKind, family: ModelFamilyFilterKey) => void;
  readonly sortMode: MobileSortMode;
  readonly setSortMode: (mode: MobileSortMode) => void;
  readonly expandedChannelBaseModel: string;
  readonly setExpandedChannelBaseModel: (baseModel: string) => void;
  readonly getTokenGatewayInfo: {
    readonly account: ProviderInstanceId | undefined;
    readonly gateway: GetTokenGateway | undefined;
    readonly mixed: boolean;
  };
  readonly getTokenMonitor: MobileGetTokenMonitorState;
  readonly canReadGetTokenBalance: boolean;
  readonly canEditGetTokenGateway: boolean;
  readonly setGetTokenGateway: (gateway: GetTokenGateway) => Promise<void>;
  readonly autoSwitchEnabled: boolean;
  readonly canWriteSettings: boolean;
  readonly canRefreshQuota: boolean;
  readonly activeAgentAutoSelected: boolean;
  readonly accountDropdownOpen: boolean;
  readonly setAccountDropdownOpen: (open: boolean) => void;
  readonly accountFilterQuery: string;
  readonly setAccountFilterQuery: (query: string) => void;
  readonly footerPopover: FooterPopoverState;
  readonly setFooterPopover: (next: FooterPopoverState) => void;
  readonly selectAgent: (agentKey: string) => void;
  readonly selectAccount: (agentKey: string, providerKey: string) => void;
  readonly selectAutoAccount: (agentKey: string) => void;
  readonly favoriteKeys: ReadonlySet<string>;
  readonly favoritesLoaded: boolean;
  readonly toggleFavorite: (option: ModelOption) => void;
  readonly toggleHidden: (option: ModelOption) => void;
  readonly pendingHiddenKeys: ReadonlySet<string>;
  readonly manageHidden: boolean;
  readonly setManageHidden: (value: boolean) => void;
  readonly runtimeMode: RuntimeMode;
  readonly runtimeModeChoices: ReadonlyArray<RuntimeModeChoice>;
  readonly onUpdateRuntimeMode: (mode: RuntimeMode) => void;
  readonly displayedDescriptors: ReadonlyArray<ProviderOptionDescriptor>;
  readonly promptTraits: ReturnType<typeof getPromptControlledTraits>;
  readonly displayedModelSelection: ModelSelection | null;
  readonly reportedModelSelection: ModelSelection | null;
  readonly providerExpansionOverrides: ReadonlySet<string>;
  readonly searchQuery: string;
  readonly searchFocused: boolean;
  readonly setSearchFocused: (focused: boolean) => void;
  readonly showLegacy: boolean;
  readonly applyOptionChange: (id: string, value: string | boolean) => void;
  readonly isApplied: (option: ModelOption) => boolean;
  readonly selectModel: (option: ModelOption) => void;
  readonly setSearchQuery: (query: string) => void;
  readonly setShowLegacy: (showLegacy: boolean) => void;
  readonly toggleProvider: (providerKey: string) => void;
  readonly onClose: () => void;
  /** The provider whose catalog for this folder the picker keeps fresh. */
  readonly workspaceScan: { readonly instanceId: ProviderInstanceId; readonly cwd: string } | null;
};

const ThreadSettingsSessionContext = createContext<ThreadSettingsSessionValue | null>(null);

function ThreadSettingsSessionProvider(
  props: ThreadSettingsSessionProps & { readonly children: ReactNode },
) {
  const gt = useGT();
  const messages = useMessages();
  const registry = use(RegistryContext);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const configs = useAtomValue(environmentServerConfigsAtom);
  const config = props.environmentId ? configs.get(props.environmentId) : undefined;
  const settings = config?.settings;
  const autoSwitchEnabled = (settings ?? DEFAULT_SERVER_SETTINGS).autoSwitchProviderAccounts;
  const canWriteSettings = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const canRefreshQuota =
    useEnvironmentScope(props.environmentId, AuthOrchestrationReadScope) &&
    props.environmentId !== null;
  const connection = useEnvironmentQuery(
    props.environmentId ? environmentCatalog.stateAtom(props.environmentId) : null,
  ).data;
  const connectionGeneration = connection?.phase === "connected" ? connection.generation : null;
  const [manageHidden, setManageHidden] = useState(false);
  const pendingHidden = useRef(new Set<string>());
  const pendingFavorites = useRef(
    new Map<string, { favorite: boolean; settings: ServerSettings; pending: boolean }>(),
  );
  const [pendingHiddenKeys, setPendingHiddenKeys] = useState<ReadonlySet<string>>(() => new Set());
  const providerGroups =
    manageHidden && config
      ? groupByProvider(
          buildModelOptions(
            serverConfigForCwd(config, props.cwd),
            props.selectedModel,
            props.lockedProviderInstanceId,
            props.projectId,
            true,
          ),
        )
      : props.providerGroups;
  const legacyFavorites = AsyncResult.isSuccess(preferences)
    ? (preferences.value.modelFavorites ?? EMPTY_MODEL_FAVORITES)
    : EMPTY_MODEL_FAVORITES;
  const favoritesLoaded =
    settings !== undefined && (settings.favorites !== null || AsyncResult.isSuccess(preferences));
  const modelFavorites = resolveModelPreferences(settings ?? DEFAULT_SERVER_SETTINGS, {
    favorites: legacyFavorites,
  }).favorites;
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, "model favorites update");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the one-time legacy model favorites migration to server settings once per connection
  useEffect(() => {
    if (
      !props.environmentId ||
      !settings ||
      !AsyncResult.isSuccess(preferences) ||
      connectionGeneration === null ||
      attemptedMigrationGenerations.get(props.environmentId) === connectionGeneration
    )
      return;
    const patch = modelPreferencesMigrationPatch(settings, { favorites: legacyFavorites });
    if (!patch) return;
    attemptedMigrationGenerations.set(props.environmentId, connectionGeneration);
    void saveSettings({ environmentId: props.environmentId, input: { patch } });
  }, [
    connectionGeneration,
    legacyFavorites,
    preferences,
    props.environmentId,
    saveSettings,
    settings,
  ]);
  const favoriteKeys = new Set(
    modelFavorites.map((favorite) => modelFavoriteKey(favorite.provider, favorite.model)),
  );
  const toggleFavorite = async (option: ModelOption) => {
    const environmentId = props.environmentId;
    if (!favoritesLoaded || !environmentId) return;
    const currentSettings = registry.get(environmentServerConfigsAtom).get(environmentId)?.settings;
    if (!currentSettings) return;
    const favorites = resolveModelPreferences(currentSettings, {
      favorites: legacyFavorites,
    }).favorites;
    const key = JSON.stringify([
      environmentId,
      option.selection.instanceId,
      option.selection.model,
    ]);
    const previous = pendingFavorites.current.get(key);
    const previousFavorite =
      previous && (previous.pending || previous.settings.favorites === currentSettings.favorites)
        ? previous.favorite
        : favorites.some(
            (favorite) =>
              favorite.provider === option.selection.instanceId &&
              favorite.model === option.selection.model,
          );
    const pending = { favorite: !previousFavorite, settings: currentSettings, pending: true };
    pendingFavorites.current.set(key, pending);
    void Haptics.selectionAsync();
    const result = await saveSettings({
      environmentId: environmentId,
      input: {
        patch: {
          setModelFavorites: [
            {
              provider: option.selection.instanceId,
              model: option.selection.model,
              favorite: pending.favorite,
            },
          ],
          ...(currentSettings.favorites === null ? { migrateModelPreferences: { favorites } } : {}),
        },
      },
    });
    if (
      AsyncResult.isSuccess(result) &&
      registry.get(environmentServerConfigsAtom).get(environmentId)?.settings.favorites ===
        currentSettings.favorites
    ) {
      pending.pending = false;
    }
    if (pending.pending && pendingFavorites.current.get(key) === pending) {
      if (
        previous &&
        !previous.pending &&
        registry.get(environmentServerConfigsAtom).get(environmentId)?.settings.favorites ===
          previous.settings.favorites
      ) {
        pendingFavorites.current.set(key, previous);
      } else {
        pendingFavorites.current.delete(key);
      }
    }
  };
  const toggleHidden = (option: ModelOption) => {
    if (
      !settings ||
      !props.environmentId ||
      !option.canHide ||
      pendingHidden.current.has(option.key)
    )
      return;
    pendingHidden.current.add(option.key);
    setPendingHiddenKeys(new Set(pendingHidden.current));
    void Haptics.selectionAsync();
    void saveSettings({
      environmentId: props.environmentId,
      input: {
        patch: {
          setModelsHidden: [
            {
              provider: option.selection.instanceId,
              model: option.selection.model,
              hidden: !option.isHidden,
            },
          ],
        },
      },
    }).then(() => {
      pendingHidden.current.delete(option.key);
      setPendingHiddenKeys(new Set(pendingHidden.current));
    });
  };
  const now = useNowMinuteMs();
  const [showLegacyToggle, setShowLegacyToggle] = useState(false);
  const [selectedAgentKey, setSelectedAgentKey] = useState<string | null>(null);
  const [selectedAccountByAgent, setSelectedAccountByAgent] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [familyByRelay, setFamilyByRelay] = useState<
    Readonly<Record<ModelPickerRelayKind, ModelFamilyFilterKey>>
  >({ botvis: "all", gettoken: "all" });
  const [sortMode, setSortMode] = useState<MobileSortMode>("default");
  const [expandedChannelBaseModel, setExpandedChannelBaseModel] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [accountDropdownOpen, setAccountDropdownOpenState] = useState(
    () => props.initialOpenAccountSwitcher === true,
  );
  const [accountFilterQuery, setAccountFilterQuery] = useState("");
  const [footerPopover, setFooterPopoverState] = useState<FooterPopoverState>(null);
  const [providerExpansionOverrides, setProviderExpansionOverrides] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const displayedModelSelection = props.selectedModel;

  const setAccountDropdownOpen = (open: boolean) => {
    setAccountDropdownOpenState(open);
    if (open) {
      setFooterPopoverState(null);
    } else {
      setAccountFilterQuery("");
    }
  };

  const setFooterPopover = (next: FooterPopoverState) => {
    setFooterPopoverState(next);
    if (next !== null) {
      setAccountDropdownOpenState(false);
      setAccountFilterQuery("");
    }
  };

  const agentGroups = groupProviderGroupsByAgent(
    providerGroups,
    config,
    now,
    displayedModelSelection,
  );
  const initialTargetAgentKey =
    props.initialAgentInstanceId !== undefined
      ? (agentGroups.find((agent) =>
          agent.accounts.some((account) => account.providerKey === props.initialAgentInstanceId),
        )?.key ?? null)
      : null;
  const activeAgentKey = resolveActiveAgentKey({
    agentGroups,
    selectedAgentKey: selectedAgentKey ?? initialTargetAgentKey,
    displayedModelSelection,
    allowFavorites: true,
  });
  const activeAgent =
    activeAgentKey !== null && activeAgentKey !== FAVORITES_AGENT_KEY
      ? (agentGroups.find((agent) => agent.key === activeAgentKey) ?? null)
      : null;
  const activeAccount = activeAgent
    ? resolveActiveAccountForAgent({
        agent: activeAgent,
        preferredProviderKey:
          selectedAccountByAgent.get(activeAgent.key) ??
          (activeAgent.key === initialTargetAgentKey ? props.initialAgentInstanceId : undefined),
        displayedModelSelection,
      })
    : null;
  const activeAgentAutoSelected =
    props.environmentId !== null && agentSupportsAutoSwitch(activeAgent) && autoSwitchEnabled;

  const relayCatalog =
    activeAgent?.relayKind !== undefined
      ? buildRelayCatalogModels({
          agent: activeAgent,
          activeModelSelection: displayedModelSelection,
        })
      : null;

  const getTokenGatewayInfo = resolveMobileGetTokenGatewayAccount({
    agent: activeAgent,
    config,
    activeInstanceId: displayedModelSelection?.instanceId ?? null,
  });

  const canReadGetTokenBalance = useAtomValue(
    serverEnvironment.getTokenBalance.permissionAtom(props.environmentId),
  );
  const canReadGetTokenChannelStats = useAtomValue(
    serverEnvironment.getTokenChannelStats.permissionAtom(props.environmentId),
  );
  const canMutateProviderInstance = useAtomValue(
    serverEnvironment.mutateProviderInstance.permissionAtom(props.environmentId),
  );
  const canEditGetTokenGateway = canReadGetTokenBalance && canMutateProviderInstance;
  const mutateProviderInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
  });
  const readGetTokenChannelStats = useAtomCommand(serverEnvironment.getTokenChannelStats, {
    reportFailure: false,
  });

  const getTokenMonitorEnabled =
    activeAgent?.relayKind === "gettoken" &&
    props.environmentId !== null &&
    getTokenGatewayInfo.account !== undefined &&
    canReadGetTokenChannelStats;
  const [getTokenMonitor, setGetTokenMonitor] = useState<MobileGetTokenMonitorState>(() => ({
    stats: null,
    checkedAtMs: Date.now(),
    loading: false,
    error: false,
  }));
  const getTokenMonitorScope =
    getTokenMonitorEnabled && props.environmentId && getTokenGatewayInfo.account
      ? `${props.environmentId}:${getTokenGatewayInfo.account}:${getTokenGatewayInfo.gateway ?? "custom"}`
      : null;

  const fetchGetTokenChannelStats = useEffectEvent(
    (environmentId: EnvironmentId, instanceId: ProviderInstanceId, signal: AbortSignal) =>
      readGetTokenChannelStats({ environmentId, input: { instanceId } }, { signal }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads GetToken 30-minute channel health stats while the GetToken tab is active
  useEffect(() => {
    if (!getTokenMonitorScope || !props.environmentId || !getTokenGatewayInfo.account) {
      return;
    }
    const environmentId = props.environmentId;
    const instanceId = getTokenGatewayInfo.account;
    const controller = new AbortController();
    let cancelled = false;

    const loadStats = async () => {
      setGetTokenMonitor((prev) => ({
        ...prev,
        loading: prev.stats === null,
        error: false,
      }));
      const result = await fetchGetTokenChannelStats(environmentId, instanceId, controller.signal);
      if (cancelled || controller.signal.aborted) return;
      const nowMs = Date.now();
      if (result._tag === "Success" && result.value !== null) {
        setGetTokenMonitor({
          stats: result.value,
          checkedAtMs: nowMs,
          loading: false,
          error: false,
        });
      } else {
        setGetTokenMonitor((prev) => ({
          ...prev,
          checkedAtMs: nowMs,
          loading: false,
          error: true,
        }));
      }
    };

    void loadStats();
    const timer = setInterval(() => {
      void loadStats();
    }, 30_000);

    return () => {
      cancelled = true;
      controller.abort();
      clearInterval(timer);
    };
  }, [getTokenGatewayInfo.account, getTokenMonitorScope, props.environmentId]);

  const setFamilyForRelay = (relay: ModelPickerRelayKind, family: ModelFamilyFilterKey) => {
    void Haptics.selectionAsync();
    setExpandedChannelBaseModel("");
    setFamilyByRelay((previous) => ({ ...previous, [relay]: family }));
  };

  const setGetTokenGateway = async (gateway: GetTokenGateway) => {
    if (!props.environmentId) return;
    if (!getTokenGatewayInfo.mixed && gateway === getTokenGatewayInfo.gateway) return;
    const result = await mutateProviderInstance({
      environmentId: props.environmentId,
      input: {
        patch: {},
        providerInstanceMutation: { operation: "setGetTokenGateway", gateway },
      },
    });
    if (result._tag === "Failure") {
      Dialog.alert(gt("Could not change network route"), gt("Please try again."));
    }
  };

  const isApplied = (option: ModelOption) =>
    matchesModelIdentity(props.selectedModel, option.selection.instanceId, option.selection.model);

  const displayedDescriptors = props.optionDescriptors;
  const promptTraits = getPromptControlledTraits(displayedDescriptors, props.prompt);
  const displayedModel =
    props.providerGroups.flatMap((group) => group.models).find((option) => isApplied(option)) ??
    null;
  const runtimeModeChoices = withManagedRuntimeModeLimits(
    runtimeModeChoicesForSupportedModes(displayedModel?.supportedRuntimeModes),
    [config?.managedPolicy],
    messages,
  );
  const compatibleRuntimeMode = compatibleRuntimeModeForChoices(
    props.runtimeMode,
    runtimeModeChoices,
  );

  const applyOptionChange = (id: string, value: string | boolean) => {
    const descriptor = displayedDescriptors.find((entry) => entry.id === id);
    const change =
      descriptor?.type === "select" && typeof value === "string"
        ? getTraitSelectChange(
            { ...promptTraits, descriptors: displayedDescriptors },
            descriptor,
            props.prompt,
            value,
          )
        : null;
    if (descriptor?.type === "select") {
      if (!change) return;
      if (change.prompt !== props.prompt) {
        props.onPromptChange(change.prompt);
      }
    }
    const next = change
      ? (change.modelOptions ?? [])
      : applyProviderOptionSelection(displayedDescriptors, { id, value });
    if (!next) {
      return;
    }
    void Haptics.selectionAsync();
    props.onUpdateOptionSelections(next);
  };

  const toggleProvider = (providerKey: string) => {
    setProviderExpansionOverrides((current) => {
      const next = new Set(current);
      if (!next.delete(providerKey)) {
        next.add(providerKey);
      }
      return next;
    });
  };

  const selectModel = (option: ModelOption) => {
    if (isApplied(option)) {
      void Haptics.selectionAsync();
      props.onClose();
      return;
    }
    const resolved = resolveImmediateModelSelection({
      pressed: option,
      groups: props.providerGroups,
      restoreSelection: props.restoreSelection,
    });
    if (!resolved) {
      Dialog.alert(
        gt("Model unavailable"),
        gt("Set up this provider on web or desktop, or select another model."),
      );
      return;
    }
    void Haptics.selectionAsync();
    props.onSelectModel(resolved);
    props.onClose();
  };

  const selectAgent = (agentKey: string) => {
    void Haptics.selectionAsync();
    Keyboard.dismiss();
    setSearchQuery("");
    setSearchFocused(false);
    setExpandedChannelBaseModel("");
    setAccountDropdownOpen(false);
    setFooterPopover(null);
    setSelectedAgentKey(agentKey);
  };

  const switchAccountSelection = (agentKey: string, providerKey: string) => {
    Keyboard.dismiss();
    setSelectedAccountByAgent((current) => {
      if (current.get(agentKey) === providerKey) return current;
      const next = new Map(current);
      next.set(agentKey, providerKey);
      return next;
    });
    setAccountDropdownOpen(false);
    const agent = agentGroups.find((candidate) => candidate.key === agentKey);
    const nextAccount = agent?.accounts.find((account) => account.providerKey === providerKey);
    if (!agent || !nextAccount) {
      return;
    }
    const displayedBelongsToAgent =
      displayedModelSelection !== null &&
      agent.accounts.some((account) => account.providerKey === displayedModelSelection.instanceId);
    const applyForAccountChooser = props.initialOpenAccountSwitcher === true;
    const referenceSelection: ModelSelection | null = displayedBelongsToAgent
      ? displayedModelSelection
      : props.initialAgentInstanceId !== undefined && props.initialPreferredModel !== undefined
        ? { instanceId: props.initialAgentInstanceId, model: props.initialPreferredModel }
        : displayedModelSelection;
    if (
      (displayedBelongsToAgent || applyForAccountChooser) &&
      displayedModelSelection?.instanceId !== nextAccount.providerKey
    ) {
      const target = resolveTargetModelForAccountSwitch(nextAccount, referenceSelection);
      if (target) {
        const resolved = resolveImmediateModelSelection({
          pressed: target,
          groups: props.providerGroups,
          restoreSelection: props.restoreSelection,
        });
        if (resolved) {
          props.onSelectModel(resolved);
        }
      }
    }
    if (applyForAccountChooser) {
      props.onClose();
    }
  };

  const selectAccount = (agentKey: string, providerKey: string) => {
    void Haptics.selectionAsync();
    switchAccountSelection(agentKey, providerKey);
  };

  const selectAutoAccount = (agentKey: string) => {
    if (!props.environmentId || !canWriteSettings) return;
    void Haptics.selectionAsync();
    if (!autoSwitchEnabled) {
      void saveSettings({
        environmentId: props.environmentId,
        input: { patch: { autoSwitchProviderAccounts: true } },
      });
    }
    const agent = agentGroups.find((candidate) => candidate.key === agentKey);
    if (!agent) {
      setAccountDropdownOpen(false);
      return;
    }
    const currentAccount = resolveActiveAccountForAgent({
      agent,
      preferredProviderKey: selectedAccountByAgent.get(agent.key),
      displayedModelSelection,
    });
    const bestAccount = resolveAutoSwitchAccountForAgent({
      agent,
      currentAccount,
    });
    if (
      bestAccount &&
      (bestAccount.providerKey !== currentAccount?.providerKey ||
        props.initialOpenAccountSwitcher === true)
    ) {
      switchAccountSelection(agentKey, bestAccount.providerKey);
    } else {
      setAccountDropdownOpen(false);
    }
  };

  const environmentId = props.environmentId;
  // Like the web picker's open tab: scanning every provider would spawn a probe per provider.
  const scannedInstanceId = activeAccount
    ? ProviderInstanceId.make(activeAccount.providerKey)
    : props.providerInstanceId;
  const workspaceScan =
    props.cwd && scannedInstanceId ? { instanceId: scannedInstanceId, cwd: props.cwd } : null;

  const value = {
    environmentId,
    config,
    providerInstanceId: props.providerInstanceId,
    providerGroups,
    agentGroups,
    activeAgentKey,
    activeAgent,
    activeAccount,
    relayCatalog,
    familyByRelay,
    setFamilyForRelay,
    sortMode,
    setSortMode,
    expandedChannelBaseModel,
    setExpandedChannelBaseModel,
    getTokenGatewayInfo,
    getTokenMonitor,
    canReadGetTokenBalance,
    canEditGetTokenGateway,
    setGetTokenGateway,
    autoSwitchEnabled,
    canWriteSettings,
    canRefreshQuota,
    activeAgentAutoSelected,
    accountDropdownOpen,
    setAccountDropdownOpen,
    accountFilterQuery,
    setAccountFilterQuery,
    footerPopover,
    setFooterPopover,
    selectAgent,
    selectAccount,
    selectAutoAccount,
    manageHidden,
    setManageHidden,
    toggleHidden,
    pendingHiddenKeys,
    runtimeMode: compatibleRuntimeMode,
    runtimeModeChoices,
    onUpdateRuntimeMode: props.onUpdateRuntimeMode,
    displayedDescriptors,
    promptTraits,
    displayedModelSelection,
    reportedModelSelection: props.reportedModelSelection ?? null,
    favoriteKeys,
    favoritesLoaded,
    providerExpansionOverrides,
    searchQuery,
    searchFocused,
    setSearchFocused,
    showLegacy: showLegacyToggle,
    applyOptionChange,
    isApplied,
    selectModel,
    setSearchQuery,
    setShowLegacy: setShowLegacyToggle,
    toggleProvider,
    toggleFavorite,
    onClose: props.onClose,
    workspaceScan,
  } satisfies ThreadSettingsSessionValue;

  return (
    <ThreadSettingsSessionContext.Provider value={value}>
      {environmentId && workspaceScan ? (
        <ProviderWorkspaceSnapshotScan
          key={workspaceScan.instanceId}
          environmentId={environmentId}
          instanceId={workspaceScan.instanceId}
          cwd={workspaceScan.cwd}
        />
      ) : null}
      {props.children}
    </ThreadSettingsSessionContext.Provider>
  );
}

/** A project's own provider config can add models only its workspace scan lists. */
function ProviderWorkspaceSnapshotScan(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly cwd: string;
}) {
  useAtomMount(providerWorkspaceSnapshotRefresh(props));
  return null;
}

function useThreadSettingsSession() {
  const value = use(ThreadSettingsSessionContext);
  if (!value) {
    throw new Error("useThreadSettingsSession must be used inside ThreadSettingsSessionProvider.");
  }
  return value;
}

type ThreadSettingsCatalogItem =
  | {
      readonly kind: "subProvider";
      readonly key: string;
      readonly expansionKey: string;
      readonly label: string;
      readonly detail: string | undefined;
      readonly collapsed: boolean;
      readonly modelCount: number;
    }
  | {
      readonly kind: "model";
      readonly key: string;
      readonly option: ModelOption;
      readonly displayLabel?: string;
      readonly showProviderIcon: boolean;
      readonly useVendorIcon?: boolean;
      readonly executionDriver?: string;
      readonly routeLabel?: string;
      readonly channelBaseModel?: string;
      readonly channelCount?: number;
      readonly channelsExpanded?: boolean;
      readonly showGetTokenMonitor?: boolean;
      readonly isFirst: boolean;
      readonly isLast: boolean;
    }
  | {
      readonly kind: "channel";
      readonly key: string;
      readonly option: ModelOption;
      readonly routeLabel: string;
      readonly selected: boolean;
    }
  | {
      readonly kind: "legacyToggle";
      readonly key: string;
      readonly expanded: boolean;
      readonly hiddenLegacyCount: number;
    }
  | {
      readonly kind: "notice";
      readonly key: string;
      readonly text: string;
    }
  | {
      readonly kind: "sharing";
      readonly key: "sharing";
    }
  | {
      readonly kind: "empty";
      readonly key: "empty";
    };

const GETTOKEN_HEALTH_TONE_CLASS: Readonly<Record<GetTokenMonitorTone, string>> = {
  good: "text-adaptive-emerald-600-400",
  warn: "text-warning-foreground",
  bad: "text-danger-foreground",
  idle: "text-foreground-muted",
};

const GETTOKEN_LATENCY_TONE_CLASS: Readonly<Record<GetTokenLatencySeverity, string>> = {
  good: "text-foreground-muted",
  warn: "text-warning-foreground",
  slow: "text-warning-foreground",
  critical: "font-t3-semibold text-danger-foreground",
};

function MobileGetTokenMonitorBadge(props: {
  readonly monitor: MobileGetTokenMonitorState;
  readonly item: GetTokenChannelStatsItem | null;
}) {
  const gt = useGT();
  const stale = isGetTokenSnapshotStale(props.monitor.stats, props.monitor.checkedAtMs);
  const summary = summarizeGetTokenHealth(props.item, {
    loading: props.monitor.loading,
    error: props.monitor.error,
    stale,
  });
  const ttft = extractGetTokenTtft(props.item);
  const showLatency = summary.valid && summary.total > 0 && ttft !== null;

  const compactLabel =
    summary.statusKey === "loading"
      ? "…"
      : summary.statusKey === "unavailable"
        ? gt("N/A")
        : summary.statusKey === "no_data"
          ? null
          : summary.statusKey === "partial"
            ? gt("Partial")
            : summary.statusKey === "no_calls"
              ? gt("Idle")
              : summary.rateText;

  if (compactLabel === null && !showLatency) {
    return null;
  }

  return (
    <View className="shrink-0 flex-row items-center gap-1.5">
      {compactLabel !== null ? (
        <Text
          className={cn("font-t3-semibold tabular-nums", GETTOKEN_HEALTH_TONE_CLASS[summary.tone])}
          style={{ fontSize: 10, lineHeight: 13 }}
        >
          {compactLabel}
        </Text>
      ) : null}
      {showLatency ? (
        <View className="flex-row items-center gap-0.5">
          <SymbolView
            name="clock"
            size={9}
            tintColorClassName="accent-icon-subtle"
            type="monochrome"
          />
          <Text
            className={cn(
              "tabular-nums",
              ttft.ms === null
                ? "text-foreground-muted"
                : GETTOKEN_LATENCY_TONE_CLASS[getGetTokenTtftSeverity(ttft.ms)],
            )}
            style={{ fontSize: 10, lineHeight: 13 }}
          >
            {formatGetTokenMonitorMs(ttft.ms)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function BotvisRelayCreditsBar(props: { readonly environmentId: EnvironmentId | null }) {
  const gt = useGT();
  const [balanceState, setBalanceState] = useState<{
    readonly environmentId: EnvironmentId | null;
    readonly balance: MobileBotvisBalanceState;
    readonly loaded: boolean;
  }>({ environmentId: null, balance: null, loaded: false });
  const [refreshing, setRefreshing] = useState(false);
  const mountedRef = useRef(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads Botvis credits summary when the Botvis relay tab is shown
  useEffect(() => {
    mountedRef.current = true;
    const environmentId = props.environmentId;
    if (!environmentId) {
      return () => {
        mountedRef.current = false;
      };
    }
    let cancelled = false;
    void botvisMobileApi.getAccountBalance(environmentId).then((result) => {
      if (cancelled || !mountedRef.current) return;
      setBalanceState({ environmentId, balance: result, loaded: true });
    });
    return () => {
      cancelled = true;
      mountedRef.current = false;
    };
  }, [props.environmentId]);

  const matchesEnv =
    props.environmentId !== null && balanceState.environmentId === props.environmentId;
  const loaded = props.environmentId === null ? true : matchesEnv && balanceState.loaded;
  const balance = matchesEnv ? balanceState.balance : null;

  const handleRefresh = () => {
    const environmentId = props.environmentId;
    if (!environmentId || refreshing) return;
    setRefreshing(true);
    void Haptics.selectionAsync();
    void botvisMobileApi.refreshAccountWallet(environmentId).then((result) => {
      if (!mountedRef.current) return;
      setBalanceState((prev) => ({
        environmentId,
        balance: result ?? (prev.environmentId === environmentId ? prev.balance : null),
        loaded: true,
      }));
      setRefreshing(false);
    });
  };

  if (!loaded && !balance) {
    return (
      <View className="flex-row items-center justify-between rounded-lg border border-border-subtle bg-card/75 px-2.5 py-1.5">
        <Text className="text-2xs text-foreground-muted">{gt("Available credits")}</Text>
        <Text className="text-2xs text-foreground-muted">{gt("Syncing…")}</Text>
      </View>
    );
  }

  if (balance && !balance.connected) {
    return (
      <View className="flex-row items-center justify-between rounded-lg border border-primary/25 bg-primary/10 px-2.5 py-1.5">
        <Text className="min-w-0 flex-1 text-2xs font-t3-medium text-primary" numberOfLines={1}>
          {gt("Sign in to Botvis to view credits")}
        </Text>
      </View>
    );
  }

  const credits = balance?.balanceCredits ?? null;
  const isLow = credits !== null && credits <= 0;

  return (
    <View className="flex-row items-center justify-between gap-2 rounded-lg border border-border-subtle bg-card/75 px-2.5 py-1.5">
      <Text className="text-2xs text-foreground-muted" numberOfLines={1}>
        {gt("Available credits")}
      </Text>
      <View className="flex-row items-center gap-1.5">
        <Text
          className={cn(
            "text-xs font-t3-semibold tabular-nums",
            credits === null
              ? "text-foreground-muted"
              : isLow
                ? "text-danger-foreground"
                : "text-foreground",
          )}
        >
          {credits !== null ? credits.toLocaleString() : gt("Unavailable")}
        </Text>
        {props.environmentId ? (
          <Pressable
            accessibilityLabel={gt("Refresh credits")}
            accessibilityRole="button"
            disabled={refreshing}
            onPress={handleRefresh}
            className={cn(
              "h-6 w-6 items-center justify-center rounded active:bg-subtle",
              refreshing && "opacity-45",
            )}
          >
            <SymbolView
              name="arrow.clockwise"
              size={11}
              tintColorClassName="accent-icon-subtle"
              type="monochrome"
            />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function GetTokenGatewayBar() {
  const gt = useGT();
  const session = useThreadSettingsSession();
  const readBalance = useAtomCommand(serverEnvironment.getTokenBalance, { reportFailure: false });
  const { account, gateway, mixed } = session.getTokenGatewayInfo;
  const balanceScope =
    session.environmentId && account && session.canReadGetTokenBalance
      ? `${session.environmentId}:${account}:${gateway ?? "custom"}`
      : null;
  const [balanceState, setBalanceState] = useState<{
    readonly scope: string | null;
    readonly value: GetTokenBalance | null;
  }>({ scope: null, value: null });
  const [refreshing, setRefreshing] = useState(false);
  const requestRef = useRef<AbortController | null>(null);

  const readGetTokenBalance = useEffectEvent(
    (environmentId: EnvironmentId, instanceId: ProviderInstanceId, signal: AbortSignal) =>
      readBalance({ environmentId, input: { instanceId } }, { signal }),
  );

  const fetchBalance = useEffectEvent(async (scope: string, manual: boolean) => {
    if (!session.environmentId || !account || !session.canReadGetTokenBalance) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    const result = await readGetTokenBalance(session.environmentId, account, controller.signal);
    if (controller.signal.aborted) return;
    setBalanceState({ scope, value: result._tag === "Success" ? result.value : null });
    if (manual) setRefreshing(false);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches GetToken balance when the GetToken tab, account, or gateway changes
  useEffect(() => {
    if (!balanceScope || !session.environmentId || !account || !session.canReadGetTokenBalance) {
      return;
    }
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    void readGetTokenBalance(session.environmentId, account, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setBalanceState({
        scope: balanceScope,
        value: result._tag === "Success" ? result.value : null,
      });
    });
    return () => {
      controller.abort();
    };
  }, [account, balanceScope, session.canReadGetTokenBalance, session.environmentId]);

  const balance = balanceScope && balanceState.scope === balanceScope ? balanceState.value : null;
  const pending = refreshing || (balanceScope !== null && balanceState.scope !== balanceScope);

  const gatewayLabels: Record<GetTokenGateway, string> = {
    cn: gt("China preferred"),
    backup: gt("China backup"),
    global: gt("Global"),
  };
  const routeText = mixed ? gt("Mixed") : gateway ? gatewayLabels[gateway] : gt("Custom");
  const balanceLabel =
    balance?.kind === "subscription"
      ? gt("Plan remaining")
      : balance?.kind === "key"
        ? gt("Key remaining")
        : balance?.kind === "remaining"
          ? gt("Remaining")
          : gt("Balance");
  const amountText = balance
    ? `$${balance.remaining.toFixed(2)}`
    : pending
      ? "…"
      : gt("Unavailable");

  return (
    <View className="flex-row items-center justify-between gap-1.5 rounded-lg border border-border-subtle bg-card/75 px-2 py-1">
      <Pressable
        accessibilityLabel={`${gt("Network route")}: ${routeText}`}
        accessibilityRole="button"
        disabled={!gateway || !session.canEditGetTokenGateway}
        onPress={() => {
          if (!gateway || !session.canEditGetTokenGateway) return;
          void Haptics.selectionAsync();
          session.setFooterPopover(
            session.footerPopover?.kind === "gettokenGateway" ? null : { kind: "gettokenGateway" },
          );
        }}
        className="min-w-0 flex-1 flex-row items-center gap-1 rounded px-1 py-1 active:bg-subtle"
      >
        <SymbolView
          name="point.3.connected.trianglepath.dotted"
          size={11}
          tintColorClassName="accent-icon-subtle"
          type="monochrome"
        />
        <Text className="min-w-0 shrink text-2xs font-t3-medium text-foreground" numberOfLines={1}>
          {routeText}
        </Text>
        {gateway && session.canEditGetTokenGateway ? (
          <SymbolView
            name="chevron.down"
            size={9}
            tintColorClassName="accent-icon-subtle"
            type="monochrome"
          />
        ) : null}
      </Pressable>

      {account && session.canReadGetTokenBalance ? (
        <View className="shrink-0 flex-row items-center gap-1">
          <Text className="text-3xs text-foreground-muted">{balanceLabel}</Text>
          <Text className="text-2xs font-t3-semibold text-foreground tabular-nums">
            {amountText}
          </Text>
          <Pressable
            accessibilityLabel={gt("Refresh balance")}
            accessibilityRole="button"
            disabled={pending}
            onPress={() => {
              if (!balanceScope) return;
              void Haptics.selectionAsync();
              setRefreshing(true);
              void fetchBalance(balanceScope, true);
            }}
            className={cn(
              "h-6 w-6 items-center justify-center rounded active:bg-subtle",
              pending && "opacity-45",
            )}
          >
            <SymbolView
              name="arrow.clockwise"
              size={10}
              tintColorClassName="accent-icon-subtle"
              type="monochrome"
            />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function ModelFamilyFilterBar(props: {
  readonly relay: ModelPickerRelayKind;
  readonly counts: ReadonlyMap<ModelVendorKey, number>;
  readonly total: number;
  readonly value: ModelFamilyFilterKey;
}) {
  const gt = useGT();
  const session = useThreadSettingsSession();
  const labels: Record<ModelFamilyFilterKey, string> = {
    all: gt("All"),
    openai: "GPT",
    anthropic: "Claude",
    google: "Gemini",
    deepseek: "DeepSeek",
    zhipu: gt("GLM"),
    moonshot: "Kimi",
    minimax: "MiniMax",
    qwen: "Qwen",
    tencent: gt("Hunyuan"),
    xai: "Grok",
    meta: "Llama",
    mistral: "Mistral",
    bytedance: gt("Doubao"),
    unknown: gt("Other"),
  };
  const families = (Object.keys(labels) as ModelFamilyFilterKey[]).filter(
    (key) => key === "all" || props.counts.has(key),
  );
  const countOf = (key: ModelFamilyFilterKey) =>
    key === "all" ? props.total : (props.counts.get(key) ?? 0);

  return (
    // Keep nestedScrollEnabled off on this horizontal chip bar: Android formSheet's
    // BottomSheetBehavior.findScrollingChild() walks depth-first and binds to the first view
    // with nested scrolling enabled, which would steal sheet scroll coordination from
    // ModelListPane below and leave the vertical model list unscrollable.
    <ScrollView
      horizontal
      nestedScrollEnabled={false}
      keyboardShouldPersistTaps="handled"
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ paddingHorizontal: 10, paddingVertical: 6, gap: 6 }}
      className="shrink-0 border-b border-border-subtle bg-subtle/30"
    >
      {families.map((key) => {
        const active = props.value === key;
        return (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => session.setFamilyForRelay(props.relay, key)}
            className={cn(
              "h-7 flex-row items-center gap-1.5 rounded-full border px-2.5 active:opacity-75",
              active ? "border-primary/40 bg-primary/12" : "border-border-subtle bg-card",
            )}
          >
            {key !== "all" && key !== "unknown" ? <ModelVendorIcon vendor={key} size={12} /> : null}
            <Text
              className={cn(
                "text-2xs",
                active ? "font-t3-semibold text-primary" : "font-t3-medium text-foreground-muted",
              )}
              numberOfLines={1}
            >
              {labels[key]}
            </Text>
            <Text
              className={cn(
                "text-3xs tabular-nums",
                active ? "text-primary/80" : "text-foreground-muted/80",
              )}
            >
              {countOf(key)}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

function accountStatusDotClass(account: AgentAccountEntry): string {
  if (account.status === "error" || account.status === "disabled") return "bg-foreground-muted/40";
  if (account.quotaExhausted || account.status === "warning") return "bg-amber-500";
  return "bg-emerald-500";
}

function ProviderIconRail() {
  const gt = useGT();
  const session = useThreadSettingsSession();
  const displayedInstanceId = session.displayedModelSelection?.instanceId ?? null;
  const isSearching = session.searchQuery.trim().length > 0;

  return (
    <View
      collapsable={false}
      className="min-h-0 w-[52px] shrink-0 overflow-hidden border-r border-border-subtle bg-subtle/45"
    >
      <ScrollView
        className="min-h-0 flex-1"
        style={{ flex: 1 }}
        alwaysBounceVertical
        nestedScrollEnabled
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ alignItems: "center", paddingTop: 6, paddingBottom: 8, gap: 4 }}
      >
        <View className="relative w-full items-center">
          {!isSearching && session.activeAgentKey === FAVORITES_AGENT_KEY ? (
            <View className="absolute left-0 top-2.5 h-6 w-[3px] rounded-r-full bg-primary" />
          ) : null}
          <Pressable
            accessibilityLabel={gt("Favorites")}
            accessibilityRole="tab"
            accessibilityState={{
              selected: !isSearching && session.activeAgentKey === FAVORITES_AGENT_KEY,
            }}
            onPress={() => session.selectAgent(FAVORITES_AGENT_KEY)}
            className={cn(
              "h-11 w-11 items-center justify-center rounded-xl active:opacity-70",
              !isSearching &&
                session.activeAgentKey === FAVORITES_AGENT_KEY &&
                "border border-border-subtle bg-card",
            )}
          >
            <SymbolView
              name={
                !isSearching && session.activeAgentKey === FAVORITES_AGENT_KEY
                  ? "star.fill"
                  : "star"
              }
              size={18}
              tintColorClassName={
                !isSearching && session.activeAgentKey === FAVORITES_AGENT_KEY
                  ? "accent-icon"
                  : "accent-icon-subtle"
              }
              type="monochrome"
            />
          </Pressable>
        </View>

        <View className="my-1 h-px w-7 bg-border-subtle" />

        {session.agentGroups.map((agent) => {
          const selected = !isSearching && session.activeAgentKey === agent.key;
          const containsActiveModel =
            displayedInstanceId !== null &&
            agent.accounts.some((account) => account.providerKey === displayedInstanceId);
          const showAccountCountBadge = !agent.relayKind && agent.accounts.length > 1;
          return (
            <View key={agent.key} className="relative w-full items-center">
              {selected ? (
                <View className="absolute left-0 top-2.5 h-6 w-[3px] rounded-r-full bg-primary" />
              ) : null}
              <Pressable
                accessibilityLabel={
                  showAccountCountBadge ? `${agent.label}, ${agent.accounts.length}` : agent.label
                }
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                onPress={() => session.selectAgent(agent.key)}
                className={cn(
                  "h-11 w-11 items-center justify-center rounded-xl active:opacity-70",
                  selected && "border border-border-subtle bg-card",
                )}
              >
                {agent.isCustomEndpointGroup ? (
                  <View className="h-6 w-6 items-center justify-center rounded-md border border-border bg-card">
                    <Text
                      className="font-t3-semibold text-foreground"
                      style={{ fontSize: 9, lineHeight: 11 }}
                      numberOfLines={1}
                    >
                      {agent.label
                        .trim()
                        .split(/\s+/)
                        .slice(0, 2)
                        .map((part) => Array.from(part)[0] ?? "")
                        .join("")
                        .toUpperCase() || "API"}
                    </Text>
                  </View>
                ) : (
                  <ProviderIcon
                    iconUrl={agent.iconUrl}
                    provider={agent.driver}
                    relayProvider={agent.relayKind}
                    size={agent.relayKind === "botvis" ? 22 : 20}
                  />
                )}
                {containsActiveModel && !selected ? (
                  <View className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary" />
                ) : null}
                {showAccountCountBadge ? (
                  <View className="absolute bottom-1 right-1 min-w-[14px] items-center justify-center rounded-full bg-grouped-card px-1">
                    <Text
                      className="font-t3-bold text-foreground-muted tabular-nums"
                      style={{ fontSize: 9, lineHeight: 12 }}
                    >
                      {agent.accounts.length}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            </View>
          );
        })}
      </ScrollView>

      <View className="shrink-0 items-center border-t border-border-subtle py-1.5">
        <Pressable
          accessibilityLabel={gt("Manage hidden models")}
          accessibilityRole="switch"
          accessibilityState={{ checked: session.manageHidden }}
          onPress={() => {
            void Haptics.selectionAsync();
            session.setManageHidden(!session.manageHidden);
          }}
          className={cn(
            "h-10 w-10 items-center justify-center rounded-xl active:opacity-70",
            session.manageHidden && "border border-border-subtle bg-card",
          )}
        >
          <SymbolView
            name={session.manageHidden ? "eye" : "eye.slash"}
            size={16}
            tintColorClassName={session.manageHidden ? "accent-icon" : "accent-icon-subtle"}
            type="monochrome"
          />
        </Pressable>
      </View>
    </View>
  );
}

function RightPaneHeader() {
  const gt = useGT();
  const session = useThreadSettingsSession();
  const refreshProvidersCommand = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [isRefreshingQuota, setIsRefreshingQuota] = useState(false);
  const refreshingQuotaRef = useRef(false);
  const [isRefreshingRelayModels, setIsRefreshingRelayModels] = useState(false);
  const refreshingRelayModelsRef = useRef(false);

  const isSearching = session.searchQuery.trim().length > 0;
  if (isSearching || session.searchFocused) {
    return null;
  }

  if (session.activeAgentKey === FAVORITES_AGENT_KEY) {
    return (
      <View className="min-h-11 shrink-0 flex-row items-center gap-2 border-b border-border-subtle px-3 py-2">
        <SymbolView name="star.fill" size={14} tintColorClassName="accent-icon" type="monochrome" />
        <Text className="text-sm font-t3-semibold text-foreground">{gt("Favorites")}</Text>
      </View>
    );
  }

  const agent = session.activeAgent;
  const account = session.activeAccount;
  if (!agent || !account) {
    return null;
  }

  const relayKind = agent.relayKind;
  const relayModels = relayKind ? (session.relayCatalog?.models ?? []) : account.group.models;
  const hasAnySpeedInfo = relayModels.some((model) => resolveConsumptionSpeed(model) !== null);
  const showRelayHeader =
    relayKind !== undefined || (agent.isCustomEndpointGroup === true && hasAnySpeedInfo);

  if (showRelayHeader) {
    const familyCounts = relayKind ? buildModelFamilyCounts(relayModels) : null;
    const requestedFamily = relayKind ? session.familyByRelay[relayKind] : "all";
    const activeFamily: ModelFamilyFilterKey =
      familyCounts &&
      familyCounts.size > 1 &&
      (requestedFamily === "all" || familyCounts.has(requestedFamily))
        ? requestedFamily
        : "all";
    const canSortHealth = relayKind === "gettoken" && session.getTokenMonitor.stats !== null;
    const effectiveSortMode =
      session.sortMode === "health" && !canSortHealth ? "default" : session.sortMode;
    const handleRefreshRelayModels = () => {
      const environmentId = session.environmentId;
      if (!environmentId || !session.canRefreshQuota || refreshingRelayModelsRef.current) return;
      if (agent.accounts.length === 0) return;

      refreshingRelayModelsRef.current = true;
      setIsRefreshingRelayModels(true);
      void Haptics.selectionAsync();
      void Promise.allSettled(
        agent.accounts.map((entry) =>
          refreshProvidersCommand({
            environmentId,
            input: {
              instanceId: ProviderInstanceId.make(entry.providerKey),
              refreshModels: true,
            },
          }),
        ),
      ).finally(() => {
        refreshingRelayModelsRef.current = false;
        setIsRefreshingRelayModels(false);
      });
    };

    return (
      <View className="shrink-0">
        <View className="gap-2 border-b border-border-subtle px-3 py-2">
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
              {relayKind === "botvis" ? (
                <BotvisIcon size={16} />
              ) : relayKind === "gettoken" ? (
                <GetTokenIcon size={15} />
              ) : null}
              <Text
                className="min-w-0 shrink text-sm font-t3-semibold text-foreground"
                numberOfLines={1}
              >
                {agent.label}
              </Text>
              <Text className="shrink-0 text-2xs text-foreground-muted tabular-nums">
                {gt("{count, plural, one {{count} model} other {{count} models}}", {
                  count: relayModels.length,
                })}
              </Text>
            </View>
            <View className="shrink-0 flex-row items-center gap-1">
              {canSortHealth ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: effectiveSortMode === "health" }}
                  accessibilityLabel={gt("Sort by 30-minute success rate first")}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    session.setSortMode(effectiveSortMode === "health" ? "default" : "health");
                  }}
                  className={cn(
                    "h-7 flex-row items-center gap-1 rounded-md border px-2 active:opacity-75",
                    effectiveSortMode === "health"
                      ? "border-emerald-500/40 bg-adaptive-emerald-500-a12-a16"
                      : "border-border-subtle bg-card",
                  )}
                >
                  <Text
                    className={cn(
                      "text-3xs font-t3-semibold",
                      effectiveSortMode === "health"
                        ? "text-adaptive-emerald-600-400"
                        : "text-foreground-muted",
                    )}
                  >
                    {gt("Health")}
                  </Text>
                </Pressable>
              ) : null}
              {hasAnySpeedInfo ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: effectiveSortMode === "speed" }}
                  accessibilityLabel={gt("Sort by lowest consumption rate first")}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    session.setSortMode(effectiveSortMode === "speed" ? "default" : "speed");
                  }}
                  className={cn(
                    "h-7 flex-row items-center gap-1 rounded-md border px-2 active:opacity-75",
                    effectiveSortMode === "speed"
                      ? "border-emerald-500/40 bg-adaptive-emerald-500-a12-a16"
                      : "border-border-subtle bg-card",
                  )}
                >
                  <Text
                    className={cn(
                      "text-3xs font-t3-semibold",
                      effectiveSortMode === "speed"
                        ? "text-adaptive-emerald-600-400"
                        : "text-foreground-muted",
                    )}
                  >
                    {gt("Rate")}
                  </Text>
                </Pressable>
              ) : null}
              {session.canRefreshQuota && session.environmentId !== null ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{
                    busy: isRefreshingRelayModels,
                    disabled: isRefreshingRelayModels,
                  }}
                  accessibilityLabel={
                    isRefreshingRelayModels ? gt("Refreshing models…") : gt("Refresh models")
                  }
                  disabled={isRefreshingRelayModels}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={handleRefreshRelayModels}
                  className={cn(
                    "h-7 w-7 items-center justify-center rounded-md border border-border-subtle bg-card active:opacity-75",
                    isRefreshingRelayModels && "opacity-45",
                  )}
                >
                  <SymbolView
                    name="arrow.clockwise"
                    size={12}
                    tintColorClassName="accent-icon-subtle"
                    type="monochrome"
                  />
                </Pressable>
              ) : null}
            </View>
          </View>
          {relayKind === "botvis" ? (
            <BotvisRelayCreditsBar environmentId={session.environmentId} />
          ) : null}
          {relayKind === "gettoken" && session.environmentId !== null ? (
            <GetTokenGatewayBar />
          ) : null}
        </View>
        {relayKind && familyCounts && familyCounts.size > 1 ? (
          <ModelFamilyFilterBar
            relay={relayKind}
            counts={familyCounts}
            total={relayModels.length}
            value={activeFamily}
          />
        ) : null}
      </View>
    );
  }

  const isMultiAccount = agent.accounts.length > 1;
  const hasQuota = hasVisibleAccountQuota(account.quota);
  const autoLabel = gt("Auto", { $context: "short label for automatic account switching" });
  const activeIndex = agent.accounts.findIndex((item) => item.providerKey === account.providerKey);

  const handleRefreshAccountQuotas = () => {
    const environmentId = session.environmentId;
    if (!environmentId || !session.canRefreshQuota || refreshingQuotaRef.current) return;
    if (agent.accounts.length === 0) return;

    refreshingQuotaRef.current = true;
    setIsRefreshingQuota(true);
    void Haptics.selectionAsync();
    void Promise.allSettled(
      agent.accounts.map((entry) =>
        refreshProvidersCommand({
          environmentId,
          input: { instanceId: ProviderInstanceId.make(entry.providerKey) },
        }),
      ),
    ).finally(() => {
      refreshingQuotaRef.current = false;
      setIsRefreshingQuota(false);
    });
  };

  const titleContent = (
    <View className="min-w-0 flex-1">
      <View className="flex-row items-center gap-1.5">
        {isMultiAccount && session.activeAgentAutoSelected ? (
          <View className="flex-row items-center gap-1 rounded-md bg-subtle-strong px-1.5 py-0.5">
            <SymbolView
              name="arrow.clockwise"
              size={10}
              tintColorClassName="accent-foreground"
              type="monochrome"
            />
            <Text className="text-3xs font-t3-bold text-foreground">{autoLabel}</Text>
          </View>
        ) : null}
        <View className={cn("h-2 w-2 shrink-0 rounded-full", accountStatusDotClass(account))} />
        <Text
          className={cn(
            "min-w-0 flex-1 text-sm font-t3-semibold",
            isMultiAccount && session.activeAgentAutoSelected
              ? "text-foreground-muted"
              : "text-foreground",
          )}
          numberOfLines={1}
        >
          {isMultiAccount ? account.shortLabel : agent.label}
        </Text>
        {isMultiAccount ? (
          <View className="flex-row items-center gap-1">
            {activeIndex >= 0 ? (
              <Text className="text-3xs font-t3-medium text-foreground-muted tabular-nums">
                {`${activeIndex + 1}/${agent.accounts.length}`}
              </Text>
            ) : null}
            <SymbolView
              name={session.accountDropdownOpen ? "chevron.up" : "chevron.down"}
              size={11}
              tintColorClassName="accent-icon-subtle"
              type="monochrome"
            />
          </View>
        ) : null}
      </View>
      {hasQuota ? <AccountQuotaBadges quota={account.quota} className="mt-1" /> : null}
    </View>
  );

  return (
    <View className="shrink-0 flex-row items-center border-b border-border-subtle">
      {isMultiAccount ? (
        <Pressable
          accessibilityLabel={`${gt("Account")}: ${account.shortLabel}`}
          accessibilityRole="button"
          accessibilityState={{ expanded: session.accountDropdownOpen }}
          onPress={() => {
            void Haptics.selectionAsync();
            session.setAccountDropdownOpen(!session.accountDropdownOpen);
          }}
          className="min-h-11 min-w-0 flex-1 flex-row items-center px-3 py-2 active:bg-subtle/70"
        >
          {titleContent}
        </Pressable>
      ) : (
        <View className="min-h-11 min-w-0 flex-1 flex-row items-center px-3 py-2">
          {titleContent}
        </View>
      )}
      {session.canRefreshQuota ? (
        <Pressable
          accessibilityLabel={gt("Refresh")}
          accessibilityRole="button"
          accessibilityState={{ busy: isRefreshingQuota, disabled: isRefreshingQuota }}
          disabled={isRefreshingQuota}
          onPress={handleRefreshAccountQuotas}
          className={cn(
            "mr-1.5 h-9 w-9 shrink-0 items-center justify-center rounded-lg active:bg-subtle",
            isRefreshingQuota && "opacity-45",
          )}
        >
          <SymbolView
            name="arrow.clockwise"
            size={13}
            tintColorClassName="accent-icon-subtle"
            type="monochrome"
          />
        </Pressable>
      ) : null}
    </View>
  );
}

function InlineAccountDropdown() {
  const gt = useGT();
  const session = useThreadSettingsSession();
  const agent = session.activeAgent;

  if (!session.accountDropdownOpen || !agent || agent.relayKind || agent.accounts.length <= 1) {
    return null;
  }

  const supportsAutoSwitch = session.environmentId !== null && agentSupportsAutoSwitch(agent);
  const autoSelected = supportsAutoSwitch && session.autoSwitchEnabled;
  const showFilter = agent.accounts.length >= ACCOUNT_FILTER_THRESHOLD;
  const filteredAccounts = filterAgentAccounts(agent.accounts, session.accountFilterQuery);
  const hasFilterQuery = session.accountFilterQuery.trim().length > 0;

  return (
    <View className="absolute inset-0 z-30 px-2 py-1.5">
      <Pressable
        accessibilityLabel={gt("Close")}
        accessibilityRole="button"
        onPress={() => {
          Keyboard.dismiss();
          session.setAccountDropdownOpen(false);
        }}
        className="absolute inset-0 bg-foreground/15"
      />
      <View
        className="overflow-hidden rounded-2xl border border-border bg-sheet-solid"
        style={[POPOVER_ELEVATION_STYLE, { maxHeight: "100%" }]}
      >
        {showFilter ? (
          <View className="border-b border-border-subtle px-2.5 py-2">
            <View className="h-8 flex-row items-center gap-1.5 rounded-lg bg-input px-2">
              <SymbolView
                name="magnifyingglass"
                size={12}
                tintColorClassName="accent-icon-subtle"
                type="monochrome"
              />
              <TextInput
                value={session.accountFilterQuery}
                onChangeText={session.setAccountFilterQuery}
                placeholder={gt("Filter accounts")}
                placeholderTextColorClassName="accent-placeholder"
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                className="flex-1 py-0 text-xs text-foreground"
              />
              {hasFilterQuery ? (
                <Pressable
                  accessibilityLabel={gt("Clear")}
                  accessibilityRole="button"
                  onPress={() => session.setAccountFilterQuery("")}
                  className="h-6 w-6 items-center justify-center"
                >
                  <SymbolView
                    name="xmark.circle.fill"
                    size={13}
                    tintColorClassName="accent-icon-subtle"
                    type="monochrome"
                  />
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        <ScrollView
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator
        >
          {supportsAutoSwitch && !hasFilterQuery ? (
            <ChoiceRow
              compact
              label={gt("Auto-switch account")}
              description={gt("Switch to another account when limited")}
              disabled={!session.canWriteSettings}
              selected={autoSelected}
              isLast={filteredAccounts.length === 0}
              labelLeading={
                <SymbolView
                  name="arrow.clockwise"
                  size={12}
                  tintColorClassName="accent-icon-subtle"
                  type="monochrome"
                />
              }
              onPress={() => session.selectAutoAccount(agent.key)}
            />
          ) : null}

          {filteredAccounts.length === 0 ? (
            <View className="items-center px-4 py-5">
              <Text className="text-xs text-foreground-muted">{gt("No matching accounts")}</Text>
            </View>
          ) : (
            filteredAccounts.map((account, index) => {
              const isCurrentAccount = session.activeAccount?.providerKey === account.providerKey;
              const isActiveUnderAuto = autoSelected && isCurrentAccount;
              const activeLabel = isActiveUnderAuto
                ? gt("Active", {
                    $context: "label for the account currently active under automatic switching",
                  })
                : null;
              const hasQuota = hasVisibleAccountQuota(account.quota);
              return (
                <ChoiceRow
                  key={account.providerKey}
                  compact
                  label={account.shortLabel}
                  description={account.secondaryLabel ?? undefined}
                  labelLeading={
                    <View
                      className={cn(
                        "h-2 w-2 shrink-0 rounded-full",
                        accountStatusDotClass(account),
                      )}
                    />
                  }
                  labelTrailing={
                    activeLabel ? (
                      <View className="shrink-0 rounded-md bg-subtle-strong px-1.5 py-0.5">
                        <Text className="text-3xs font-t3-bold text-foreground-muted">
                          {activeLabel}
                        </Text>
                      </View>
                    ) : undefined
                  }
                  footer={
                    hasQuota ? (
                      <AccountQuotaBadges quota={account.quota} className="mt-1" />
                    ) : undefined
                  }
                  selected={!autoSelected && isCurrentAccount}
                  isLast={index === filteredAccounts.length - 1}
                  onPress={() => session.selectAccount(agent.key, account.providerKey)}
                />
              );
            })
          )}
        </ScrollView>
      </View>
    </View>
  );
}

function InlineSearchInput() {
  const gt = useGT();
  const session = useThreadSettingsSession();
  const hasQuery = session.searchQuery.length > 0;
  const showCancel = session.searchFocused || hasQuery;

  return (
    <View className="shrink-0 flex-row items-center gap-1.5 border-b border-border-subtle px-2.5 py-1.5">
      <View className="h-9 min-w-0 flex-1 flex-row items-center gap-2 rounded-xl bg-input px-2.5">
        <SymbolView
          name="magnifyingglass"
          size={13}
          tintColorClassName="accent-icon-subtle"
          type="monochrome"
        />
        <TextInput
          value={session.searchQuery}
          onFocus={() => {
            if (session.accountDropdownOpen) {
              session.setAccountDropdownOpen(false);
            }
            session.setSearchFocused(true);
          }}
          onBlur={() => session.setSearchFocused(false)}
          onChangeText={(text) => {
            if (session.accountDropdownOpen) {
              session.setAccountDropdownOpen(false);
            }
            session.setSearchQuery(text);
          }}
          onSubmitEditing={() => Keyboard.dismiss()}
          placeholder={gt("Find a model")}
          placeholderTextColorClassName="accent-placeholder"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          accessibilityLabel={gt("Find a model")}
          className="flex-1 py-0 text-sm text-foreground"
        />
        {hasQuery ? (
          <Pressable
            accessibilityLabel={gt("Clear model search")}
            accessibilityRole="button"
            onPress={() => session.setSearchQuery("")}
            className="h-7 w-7 items-center justify-center"
          >
            <SymbolView
              name="xmark.circle.fill"
              size={14}
              tintColorClassName="accent-icon-subtle"
              type="monochrome"
            />
          </Pressable>
        ) : null}
      </View>
      {showCancel ? (
        <Pressable
          accessibilityLabel={gt("Cancel")}
          accessibilityRole="button"
          hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
          onPress={() => {
            session.setSearchQuery("");
            session.setSearchFocused(false);
            Keyboard.dismiss();
          }}
          className="h-9 shrink-0 items-center justify-center rounded-lg px-2 active:bg-subtle"
        >
          <Text className="text-xs font-t3-medium text-foreground-muted">{gt("Cancel")}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function SubProviderSectionHeader(props: {
  readonly item: Extract<ThreadSettingsCatalogItem, { kind: "subProvider" }>;
}) {
  const gt = useGT();
  const session = useThreadSettingsSession();
  const collapsible = props.item.detail === undefined;

  if (!collapsible) {
    return (
      <View className="mx-3 mt-2 pb-1">
        <Text className="text-xs font-t3-medium text-foreground-muted">{props.item.label}</Text>
        {props.item.detail ? (
          <Text className="text-2xs text-foreground-muted">{props.item.detail}</Text>
        ) : null}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityLabel={gt(
        "{provider}, {count, plural, one {{count} model} other {{count} models}}",
        {
          provider: props.item.label,
          count: props.item.modelCount,
        },
      )}
      accessibilityRole="button"
      accessibilityState={{ expanded: !props.item.collapsed }}
      onPress={() => session.toggleProvider(props.item.expansionKey)}
      className="mx-2 mt-1 min-h-9 flex-row items-center gap-1.5 rounded-lg px-2 active:bg-subtle/70"
    >
      <Text className="flex-1 text-xs font-t3-medium text-foreground-muted" numberOfLines={1}>
        {props.item.label}
      </Text>
      {props.item.collapsed ? (
        <Text className="text-3xs font-t3-medium text-foreground-muted tabular-nums">
          {props.item.modelCount}
        </Text>
      ) : null}
      <SymbolView
        name={props.item.collapsed ? "chevron.down" : "chevron.up"}
        size={11}
        tintColorClassName="accent-icon-subtle"
        type="monochrome"
      />
    </Pressable>
  );
}

function modelItems(
  models: ReadonlyArray<ModelOption>,
  options: { readonly showProviderIcon: boolean; readonly showProviderSubtitle: boolean },
): ReadonlyArray<ThreadSettingsCatalogItem> {
  return models.map((option, index) => {
    const decorated =
      options.showProviderSubtitle && !option.subtitle
        ? { ...option, subtitle: option.providerLabel }
        : option;
    return {
      kind: "model" as const,
      key: `model:${option.key}`,
      option: decorated,
      showProviderIcon: options.showProviderIcon,
      isFirst: index === 0,
      isLast: index === models.length - 1,
    };
  });
}

function subProviderCatalogItems(
  session: ThreadSettingsSessionValue,
  group: ProviderGroup,
  models: ReadonlyArray<ModelOption>,
): ReadonlyArray<ThreadSettingsCatalogItem> | null {
  if (
    !group.subProviders?.length ||
    session.searchQuery.trim().length > 0 ||
    session.activeAgentKey === FAVORITES_AGENT_KEY
  ) {
    return null;
  }
  const { ungrouped, groups } = groupModelsBySubProvider(
    models,
    group.subProviders,
    (option) => option.subtitle,
  );
  return [
    ...modelItems(ungrouped, { showProviderIcon: false, showProviderSubtitle: false }),
    ...groups.flatMap(({ subProvider, models: backendModels }) => {
      const expansionKey = `${group.providerKey}:sub-provider:${subProvider.name}`;
      const collapsed =
        subProvider.unavailableReason !== undefined ||
        providerSectionIsCollapsed({
          defaultExpanded: backendModels.some(session.isApplied),
          hasExpansionOverride: session.providerExpansionOverrides.has(expansionKey),
          isNarrowed: false,
        });
      return [
        {
          kind: "subProvider" as const,
          key: `sub-provider:${expansionKey}`,
          expansionKey,
          label: subProvider.name,
          detail: subProvider.unavailableReason,
          collapsed,
          modelCount: backendModels.length,
        },
        ...(collapsed
          ? []
          : modelItems(
              backendModels.map((option) => ({ ...option, subtitle: "" })),
              { showProviderIcon: false, showProviderSubtitle: false },
            )),
      ];
    }),
  ];
}

function buildCompactCatalogItems(
  session: ThreadSettingsSessionValue,
  resolve: MessageResolver,
  locale: string,
  gt: ReturnType<typeof useGT>,
): ReadonlyArray<ThreadSettingsCatalogItem> {
  const isSearching = session.searchQuery.trim().length > 0;

  if (isSearching) {
    const searchableModels = session.agentGroups.flatMap((agent) => {
      if (agent.relayKind) {
        const { models } = buildRelayCatalogModels({
          agent,
          activeModelSelection: session.displayedModelSelection,
        });
        return models.filter((model) =>
          modelMatchesCatalogQuery({
            model,
            providerLabel: agent.label,
            query: session.searchQuery,
          }),
        );
      }
      return agent.accounts.flatMap((account) =>
        account.group.models.filter((model) =>
          modelMatchesCatalogQuery({
            model,
            providerLabel: account.group.providerLabel,
            query: session.searchQuery,
          }),
        ),
      );
    });
    const matchingModels = favoritesFirst(searchableModels, session.favoriteKeys);
    const notices = session.providerGroups.flatMap((group) => {
      const notice = group.updateRequired
        ? formatProviderUpdateRequiredNotice(
            group.updateRequired,
            session.searchQuery,
            resolve,
            locale,
          )
        : null;
      return notice
        ? [{ kind: "notice" as const, key: `notice:${group.providerKey}`, text: notice }]
        : [];
    });
    if (matchingModels.length === 0 && notices.length === 0) {
      return [{ kind: "empty", key: "empty" }];
    }
    return [
      ...matchingModels.map((option, index) => {
        const sourceLabel = formatMobileModelSourceLabel({
          option,
          agentGroups: session.agentGroups,
          config: session.config,
        });
        const routeLabel =
          option.relayProvider === "gettoken" ? getTokenRouteLabelForOption(option) : undefined;
        return {
          kind: "model" as const,
          key: `model:${option.key}`,
          option: { ...option, subtitle: sourceLabel || option.providerLabel },
          displayLabel: formatRelayModelDisplayLabel(option, routeLabel),
          showProviderIcon: true,
          isFirst: index === 0,
          isLast: index === matchingModels.length - 1,
        };
      }),
      ...notices,
    ];
  }

  if (session.activeAgentKey === FAVORITES_AGENT_KEY) {
    const favoriteModels = session.providerGroups.flatMap((group) =>
      group.models.filter((model) => session.favoriteKeys.has(model.key)),
    );
    if (favoriteModels.length === 0) {
      return [{ kind: "empty", key: "empty" }];
    }
    return favoriteModels.map((option, index) => {
      const sourceLabel = formatMobileModelSourceLabel({
        option,
        agentGroups: session.agentGroups,
        config: session.config,
      });
      const routeLabel =
        option.relayProvider === "gettoken" ? getTokenRouteLabelForOption(option) : undefined;
      return {
        kind: "model" as const,
        key: `model:${option.key}`,
        option: { ...option, subtitle: sourceLabel || option.providerLabel },
        displayLabel: formatRelayModelDisplayLabel(option, routeLabel),
        showProviderIcon: true,
        isFirst: index === 0,
        isLast: index === favoriteModels.length - 1,
      };
    });
  }

  const activeAgent = session.activeAgent;
  const activeAccount = session.activeAccount;
  if (!activeAgent || !activeAccount) {
    return [{ kind: "empty", key: "empty" }];
  }

  const relayKind = activeAgent.relayKind;
  if (relayKind !== undefined && session.relayCatalog !== null) {
    const allRelayModels = session.relayCatalog.models;
    const requestedFamily = session.familyByRelay[relayKind];
    const familyFiltered = filterModelsByFamily(allRelayModels, requestedFamily);
    const legacyCount = familyFiltered.filter(
      (model) =>
        model.isLegacy && !session.isApplied(model) && !session.favoriteKeys.has(model.key),
    ).length;
    const includeLegacy = session.manageHidden || session.showLegacy;
    const visibleRelayModels = includeLegacy
      ? familyFiltered
      : familyFiltered.filter(
          (model) =>
            !model.isLegacy || session.isApplied(model) || session.favoriteKeys.has(model.key),
        );
    const canSortHealth = relayKind === "gettoken" && session.getTokenMonitor.stats !== null;
    const effectiveSortMode =
      session.sortMode === "health" && !canSortHealth ? "default" : session.sortMode;
    let orderedModels = favoritesFirst(visibleRelayModels, session.favoriteKeys);
    if (effectiveSortMode === "speed") {
      orderedModels = sortModelsByConsumptionSpeed(orderedModels);
    } else if (effectiveSortMode === "health" && session.getTokenMonitor.stats) {
      const stats = session.getTokenMonitor.stats;
      orderedModels = sortGetTokenModelsByHealth(orderedModels, (model) =>
        findGetTokenChannelStatsItem(stats, {
          slug: model.selection.model,
          channelRouteKey: model.channelRouteKey,
          channelBaseModel: model.channelBaseModel,
        }),
      );
    }

    const showGetTokenMonitor =
      relayKind === "gettoken" &&
      session.environmentId !== null &&
      session.getTokenGatewayInfo.account !== undefined;
    const supportsMultiChannels = relayKind === "gettoken" || relayKind === "botvis";
    const items: ThreadSettingsCatalogItem[] = [];
    for (const [index, option] of orderedModels.entries()) {
      const baseModel = getTokenBaseModelForOption(option);
      const channels = supportsMultiChannels
        ? (session.relayCatalog.channelsByBaseModel.get(baseModel) ?? [])
        : [];
      const routeLabel = resolveRelayModelRouteLabel({
        relayKind,
        model: {
          slug: option.selection.model,
          channelLabel: option.channelLabel,
          channelRouteKey: option.channelRouteKey,
          channelBaseModel: option.channelBaseModel,
        },
        channelCount: channels.length,
        defaultLabel: gt("Default"),
      });
      const expanded =
        supportsMultiChannels &&
        channels.length > 1 &&
        session.expandedChannelBaseModel === baseModel;
      items.push({
        kind: "model",
        key: `model:${option.key}`,
        option,
        displayLabel: formatRelayModelDisplayLabel(option, routeLabel),
        showProviderIcon: false,
        useVendorIcon: true,
        executionDriver: option.providerDriver,
        ...(routeLabel ? { routeLabel } : {}),
        ...(channels.length > 1
          ? { channelBaseModel: baseModel, channelCount: channels.length }
          : {}),
        channelsExpanded: expanded,
        showGetTokenMonitor,
        isFirst: index === 0,
        isLast: index === orderedModels.length - 1,
      });
      if (expanded) {
        for (const route of channels) {
          items.push({
            kind: "channel",
            key: `channel:${route.key}`,
            option: route,
            routeLabel: getTokenRouteLabelForOption(route) ?? gt("Default"),
            selected: route.key === option.key,
          });
        }
      }
    }

    if (!session.manageHidden && legacyCount > 0) {
      items.push({
        kind: "legacyToggle",
        key: `legacy:${activeAgent.key}`,
        expanded: session.showLegacy,
        hiddenLegacyCount: legacyCount,
      });
    }

    const updateNotices = activeAgent.accounts.flatMap((account) => {
      const notice = account.group.updateRequired
        ? formatProviderUpdateRequiredNotice(account.group.updateRequired, "", resolve, locale)
        : null;
      return notice
        ? [{ kind: "notice" as const, key: `notice:${account.providerKey}`, text: notice }]
        : [];
    });
    items.push(...updateNotices);

    return items.length === 0 ? [{ kind: "empty", key: "empty" }] : items;
  }

  const group = activeAccount.group;
  const legacyCount = group.models.filter(
    (model) => model.isLegacy && !session.isApplied(model) && !session.favoriteKeys.has(model.key),
  ).length;
  const includeLegacy = session.manageHidden || session.showLegacy;
  const filteredModels = includeLegacy
    ? group.models
    : group.models.filter(
        (model) =>
          !model.isLegacy || session.isApplied(model) || session.favoriteKeys.has(model.key),
      );
  let orderedModels = favoritesFirst(filteredModels, session.favoriteKeys);
  if (activeAgent.isCustomEndpointGroup === true && session.sortMode === "speed") {
    orderedModels = sortModelsByConsumptionSpeed(orderedModels);
  }
  const updateRequiredNotice = group.updateRequired
    ? formatProviderUpdateRequiredNotice(group.updateRequired, "", resolve, locale)
    : null;

  const listBody =
    orderedModels.length > 0
      ? (subProviderCatalogItems(session, group, orderedModels) ??
        orderedModels.map((option, index) => ({
          kind: "model" as const,
          key: `model:${option.key}`,
          option,
          showProviderIcon: false,
          useVendorIcon: activeAgent.isCustomEndpointGroup === true,
          isFirst: index === 0,
          isLast: index === orderedModels.length - 1,
        })))
      : [];

  const items: ThreadSettingsCatalogItem[] = [
    ...listBody,
    ...(!session.manageHidden && legacyCount > 0
      ? [
          {
            kind: "legacyToggle" as const,
            key: `legacy:${group.providerKey}`,
            expanded: session.showLegacy,
            hiddenLegacyCount: legacyCount,
          },
        ]
      : []),
    ...(updateRequiredNotice
      ? [
          {
            kind: "notice" as const,
            key: `notice:${group.providerKey}`,
            text: updateRequiredNotice,
          },
        ]
      : []),
    { kind: "sharing" as const, key: "sharing" },
  ];

  return listBody.length === 0 && !updateRequiredNotice && legacyCount === 0
    ? [
        { kind: "empty", key: "empty" },
        { kind: "sharing", key: "sharing" },
      ]
    : items;
}

function ModelListPane() {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const session = useThreadSettingsSession();
  const configs = useAtomValue(environmentServerConfigsAtom);
  const defaultSelection = session.environmentId
    ? configs.get(session.environmentId)?.settings.defaultModelSelection
    : null;
  const defaultModel =
    defaultSelection && !session.manageHidden && !session.searchQuery.trim()
      ? session.providerGroups
          .find((group) => group.providerKey === defaultSelection.instanceId)
          ?.models.find(
            (option) =>
              !option.isUnavailable &&
              !option.isHidden &&
              matchesModelIdentity(
                defaultSelection,
                option.selection.instanceId,
                option.selection.model,
              ),
          )
      : undefined;
  const selectedProvider = session.environmentId
    ? (configs
        .get(session.environmentId)
        ?.providers.find(
          (provider) =>
            provider.instanceId ===
            (session.activeAccount?.providerKey ?? session.providerInstanceId),
        ) ?? null)
    : null;

  const refreshProvidersCommand = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const refreshProviderCatalog = createProviderCatalogRefreshRunner(refreshProvidersCommand);
  const registry = use(RegistryContext);
  const refreshModelCatalog = useEffectEvent(() => {
    const environmentId = session.environmentId;
    if (!environmentId) return;
    const config = registry.get(environmentServerConfigsAtom).get(environmentId);
    if (config?.environment.capabilities.modelCatalogRefresh !== true) return;
    void refreshProvidersCommand({ environmentId, input: { modelCatalogOnly: true } });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server for newly released models when the picker opens
  useEffect(() => {
    refreshModelCatalog();
  }, []);

  const [isRefreshingProviders, setIsRefreshingProviders] = useState(false);
  const refreshProviders = () => {
    if (!session.environmentId || isRefreshingProviders) return;
    setIsRefreshingProviders(true);
    const environmentId = session.environmentId;
    const workspaceScan = session.workspaceScan;
    void refreshProviderCatalog(environmentId)
      .then(async (result) => {
        if (result._tag === "Success" && workspaceScan) {
          await refreshProvidersCommand({
            environmentId,
            input: { ...workspaceScan, fresh: true },
          });
        }
        return result;
      })
      .then((result) => {
        setIsRefreshingProviders(false);
        const error = providerCatalogRefreshError(result);
        if (error) Dialog.alert(gt("Could not refresh models"), error);
      });
  };

  const [listLoaded, setListLoaded] = useState(false);
  const reducedMotion = useReducedMotion();
  const reduceMotionEnabled = useReduceMotionEnabled();
  const animationsReady = listLoaded && !reducedMotion && !reduceMotionEnabled;
  const hasActiveSearch = session.searchQuery.trim().length > 0;
  const activeRelayFamily = session.activeAgent?.relayKind
    ? session.familyByRelay[session.activeAgent.relayKind]
    : "all";
  const listDataKey = hasActiveSearch
    ? "search"
    : `${session.activeAgentKey ?? "none"}:${session.activeAccount?.providerKey ?? "none"}:${activeRelayFamily}:${session.sortMode}`;
  const listItems = buildCompactCatalogItems(session, m, locale, gt);

  const renderItem = (itemProps: LegendListRenderItemProps<ThreadSettingsCatalogItem>) => {
    const item = itemProps.item;
    let content: ReactNode;

    if (item.kind === "subProvider") {
      content = <SubProviderSectionHeader item={item} />;
    } else if (item.kind === "channel") {
      const rate = resolveConsumptionSpeed(item.option);
      const statsItem = findGetTokenChannelStatsItem(session.getTokenMonitor.stats, {
        slug: item.option.selection.model,
        channelRouteKey: item.option.channelRouteKey,
        channelBaseModel: item.option.channelBaseModel,
      });
      const showChannelMonitor =
        session.activeAgent?.relayKind === "gettoken" &&
        Boolean(session.getTokenGatewayInfo.account);
      content = (
        <Pressable
          accessibilityRole="radio"
          accessibilityState={{ checked: item.selected }}
          onPress={() => session.selectModel(item.option)}
          className="ml-6 mr-2 my-0.5 min-h-9 flex-col gap-0.5 rounded-lg border-l-2 border-border-subtle bg-subtle/40 px-2.5 py-1.5 active:bg-subtle"
        >
          <View className="flex-row items-center gap-2">
            <View className="w-3.5 items-center justify-center">
              {item.selected ? (
                <SymbolView
                  name="checkmark"
                  size={12}
                  tintColorClassName="accent-primary"
                  type="monochrome"
                />
              ) : null}
            </View>
            <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
              <Text className="shrink text-xs font-t3-medium text-foreground" numberOfLines={1}>
                {item.routeLabel}
              </Text>
              {item.option.isDefaultChannel &&
              (session.activeAgent?.relayKind === "botvis" ||
                session.activeAgent?.relayKind === "gettoken") ? (
                <Text className="shrink-0 rounded bg-subtle px-1 py-0.5 text-3xs font-t3-medium text-foreground-muted">
                  {gt("Default")}
                </Text>
              ) : null}
            </View>
            {rate ? (
              <Text className="shrink-0 text-3xs font-t3-medium text-foreground-muted tabular-nums">
                {rate.label}
              </Text>
            ) : null}
            {showChannelMonitor ? (
              <MobileGetTokenMonitorBadge monitor={session.getTokenMonitor} item={statsItem} />
            ) : null}
          </View>
          {item.option.channelDescription ? (
            <Text className="pl-5 text-3xs text-foreground-muted" numberOfLines={2}>
              {item.option.channelDescription}
            </Text>
          ) : null}
        </Pressable>
      );
    } else if (item.kind === "model") {
      const rate = resolveConsumptionSpeed(item.option);
      const executionAgentLabel =
        item.executionDriver === "claudeAgent"
          ? "Claude"
          : item.executionDriver === "codex"
            ? "Codex"
            : null;
      const statsItem = item.showGetTokenMonitor
        ? findGetTokenChannelStatsItem(session.getTokenMonitor.stats, {
            slug: item.option.selection.model,
            channelRouteKey: item.option.channelRouteKey,
            channelBaseModel: item.option.channelBaseModel,
          })
        : null;
      const hasMetaLine =
        Boolean(executionAgentLabel) || Boolean(item.routeLabel) || item.showGetTokenMonitor;
      const metaLine = hasMetaLine ? (
        <View className="flex-row items-center justify-between gap-2">
          <View className="min-w-0 flex-1 flex-row items-center gap-1">
            {executionAgentLabel && item.executionDriver ? (
              <View className="shrink-0 flex-row items-center gap-1">
                <ProviderIcon provider={item.executionDriver} size={10} />
                <Text className="text-3xs text-foreground-muted" numberOfLines={1}>
                  {executionAgentLabel}
                </Text>
              </View>
            ) : null}
            {item.channelCount && item.channelCount > 1 && item.channelBaseModel ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: item.channelsExpanded === true }}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                onPress={(event) => {
                  event.stopPropagation();
                  void Haptics.selectionAsync();
                  session.setExpandedChannelBaseModel(
                    item.channelsExpanded ? "" : item.channelBaseModel!,
                  );
                }}
                className="min-w-0 shrink flex-row items-center gap-0.5 rounded bg-subtle px-1.5 py-0.5 active:opacity-75"
              >
                <Text
                  className="min-w-0 shrink text-3xs font-t3-medium text-foreground"
                  numberOfLines={1}
                >
                  {item.routeLabel}
                </Text>
                <SymbolView
                  name={item.channelsExpanded ? "chevron.up" : "chevron.down"}
                  size={9}
                  tintColorClassName="accent-icon-subtle"
                  type="monochrome"
                />
              </Pressable>
            ) : item.routeLabel ? (
              <Text
                className="min-w-0 shrink text-3xs font-t3-medium text-foreground-muted"
                numberOfLines={1}
              >
                · {item.routeLabel}
              </Text>
            ) : null}
          </View>
          {item.showGetTokenMonitor ? (
            <MobileGetTokenMonitorBadge monitor={session.getTokenMonitor} item={statsItem} />
          ) : null}
        </View>
      ) : undefined;

      content = (
        <ModelRow
          compact
          isFirst={item.isFirst}
          isLast={item.isLast}
          onPress={() => session.selectModel(item.option)}
          isFavorite={session.favoriteKeys.has(item.option.key)}
          favoritesLoaded={session.favoritesLoaded}
          onToggleFavorite={() => session.toggleFavorite(item.option)}
          onToggleHidden={
            session.manageHidden && item.option.canHide
              ? () => session.toggleHidden(item.option)
              : undefined
          }
          hiddenUpdatePending={session.pendingHiddenKeys.has(item.option.key)}
          displayLabel={item.displayLabel}
          rateBadge={rate}
          metaLine={metaLine}
          leadingIcon={
            item.useVendorIcon ? (
              <ModelVendorIcon
                vendor={inferModelVendor(item.option.selection.model, item.option.vendor)}
                fallbackLabel={item.displayLabel ?? item.option.label}
                size={16}
              />
            ) : item.showProviderIcon ? (
              <ProviderIcon
                iconUrl={item.option.providerIconUrl}
                provider={item.option.providerDriver}
                relayProvider={item.option.relayProvider}
                size={15}
              />
            ) : undefined
          }
          option={item.option}
          selected={session.isApplied(item.option)}
        />
      );
    } else if (item.kind === "legacyToggle") {
      content = (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: item.expanded }}
          onPress={() => {
            void Haptics.selectionAsync();
            session.setShowLegacy(!item.expanded);
          }}
          className="mx-1.5 my-0.5 min-h-10 flex-row items-center justify-between rounded-xl px-2.5 active:bg-subtle"
        >
          <Text className="text-xs font-t3-medium text-foreground-muted">
            {item.expanded
              ? gt("Show less", { $context: "collapses the list of older models" })
              : gt("Show more", { $context: "expands the list of older models" })}
          </Text>
          <SymbolView
            name={item.expanded ? "chevron.up" : "chevron.down"}
            size={11}
            tintColorClassName="accent-icon-subtle"
            type="monochrome"
          />
        </Pressable>
      );
    } else if (item.kind === "notice") {
      content = <Text className="mx-3 my-2 text-2xs text-foreground-muted">{item.text}</Text>;
    } else if (item.kind === "sharing") {
      content = <ChatGptSharingStatus provider={selectedProvider} />;
    } else {
      content = (
        <View className="items-center px-5 py-10">
          <Text className="text-center text-sm text-foreground-muted">
            {session.activeAgentKey === FAVORITES_AGENT_KEY && !hasActiveSearch
              ? gt("No favorite models")
              : hasActiveSearch
                ? gt("No matching models")
                : gt("No available models")}
          </Text>
        </View>
      );
    }

    return (
      <Animated.View
        key={item.key}
        entering={animationsReady ? THREAD_SETTINGS_CATALOG_ENTER_TRANSITION : undefined}
        exiting={animationsReady ? THREAD_SETTINGS_CATALOG_EXIT_TRANSITION : undefined}
      >
        {content}
      </Animated.View>
    );
  };

  return (
    // oxlint-disable-next-line t3code/require-registered-list-scroll -- Sheet content; sheets sit outside workspace columns and keep their own header handling.
    <AnimatedLegendList
      alwaysBounceVertical
      className="flex-1"
      style={{ flex: 1 }}
      nestedScrollEnabled
      contentContainerStyle={{ paddingTop: 4, paddingBottom: 16 }}
      ListHeaderComponent={
        defaultModel ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: session.isApplied(defaultModel) }}
            onPress={() => session.selectModel(defaultModel)}
            className="mx-1.5 min-h-11 flex-row items-center gap-2 rounded-xl px-2.5 active:bg-subtle"
          >
            <Text className="text-xs text-foreground-muted">
              {gt("Default", { $context: "badge on the default model" })}
            </Text>
            <Text numberOfLines={1} className="flex-1 text-sm font-t3-medium text-foreground">
              {defaultModel.label}
            </Text>
            {session.isApplied(defaultModel) ? (
              <SymbolView
                name="checkmark"
                size={14}
                tintColorClassName="accent-icon"
                type="monochrome"
              />
            ) : null}
          </Pressable>
        ) : null
      }
      data={listItems}
      dataKey={listDataKey}
      estimatedItemSize={ROW_MIN_HEIGHT.control}
      extraData={{
        animationsReady,
        expandedChannelBaseModel: session.expandedChannelBaseModel,
        getTokenMonitor: session.getTokenMonitor,
      }}
      getItemType={(item) => item.kind}
      itemLayoutAnimation={THREAD_SETTINGS_CATALOG_LAYOUT_TRANSITION}
      keyExtractor={(item) => item.key}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      maintainVisibleContentPosition={THREAD_SETTINGS_MAINTAIN_VISIBLE_CONTENT_POSITION}
      recycleItems
      refreshControl={
        session.environmentId ? (
          <RefreshControl refreshing={isRefreshingProviders} onRefresh={refreshProviders} />
        ) : undefined
      }
      onLoad={() => setListLoaded(true)}
      renderItem={renderItem}
      showsVerticalScrollIndicator
    />
  );
}

function DockedOptionsFooter() {
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const session = useThreadSettingsSession();
  const { reasoningSelect, booleanToggles, secondarySelects } = splitFooterOptionDescriptors(
    session.displayedDescriptors,
  );

  const reasoningChoices = reasoningSelect ? selectableChoices(reasoningSelect) : [];
  const reasoningCurrentValue = reasoningSelect
    ? session.promptTraits.ultrathinkPromptControlled &&
      reasoningSelect.id === session.promptTraits.primarySelectDescriptor?.id
      ? "ultrathink"
      : getProviderOptionCurrentValue(
          reasoningSelect,
          session.displayedModelSelection,
          session.reportedModelSelection,
        )
    : undefined;

  const runtimeLabel = (() => {
    const label = session.runtimeModeChoices.find(
      (choice) => choice.mode === session.runtimeMode,
    )?.label;
    return label === undefined
      ? gt("Runtime", { $context: "agent permission mode setting" })
      : m(label);
  })();

  const handleReasoningPress = (choiceId: string) => {
    if (!reasoningSelect) return;
    if (
      session.promptTraits.ultrathinkInBodyText &&
      reasoningSelect.id === session.promptTraits.primarySelectDescriptor?.id
    ) {
      Dialog.alert(
        gt("Reasoning controlled by prompt"),
        gt('Your prompt contains "ultrathink" in the text. Remove it to change this option.'),
      );
      return;
    }
    session.applyOptionChange(reasoningSelect.id, choiceId);
  };

  const hasSecondaryRow =
    session.runtimeModeChoices.length > 0 ||
    booleanToggles.length > 0 ||
    secondarySelects.length > 0;

  if (!reasoningSelect && !hasSecondaryRow) {
    return <View className="shrink-0" style={{ height: Math.max(insets.bottom, 8) }} />;
  }

  return (
    <View
      collapsable={false}
      className="shrink-0 border-t border-border-subtle bg-subtle/40"
      style={{ paddingBottom: Math.max(insets.bottom, 8) }}
    >
      {reasoningSelect && reasoningChoices.length > 0 ? (
        <View className="flex-row items-center gap-2 px-3 pb-1 pt-2">
          <Text className="shrink-0 text-xs font-t3-medium text-foreground-muted">
            {reasoningSelect.label}
          </Text>
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ alignItems: "center", gap: 4 }}
          >
            {reasoningChoices.map((choice) => {
              const selected = choice.id === reasoningCurrentValue;
              return (
                <Pressable
                  key={choice.id}
                  accessibilityLabel={`${reasoningSelect.label}: ${choice.label}`}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  onPress={() => handleReasoningPress(choice.id)}
                  className={cn(
                    "min-h-8 items-center justify-center rounded-lg px-2.5 active:opacity-75",
                    selected ? "bg-prominent-action" : "border border-border-subtle bg-card",
                  )}
                >
                  <Text
                    className={cn(
                      "text-xs",
                      selected
                        ? "font-t3-semibold text-prominent-action-foreground"
                        : "font-t3-medium text-foreground-muted",
                    )}
                    numberOfLines={1}
                  >
                    {choice.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      {hasSecondaryRow ? (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 12,
            paddingTop: reasoningSelect ? 6 : 8,
            paddingBottom: 4,
          }}
        >
          {session.runtimeModeChoices.length > 0 ? (
            <Pressable
              accessibilityLabel={`${gt("Runtime", { $context: "agent permission mode setting" })}: ${runtimeLabel}`}
              accessibilityRole="button"
              accessibilityState={{ expanded: session.footerPopover?.kind === "runtime" }}
              onPress={() => {
                void Haptics.selectionAsync();
                session.setFooterPopover(
                  session.footerPopover?.kind === "runtime" ? null : { kind: "runtime" },
                );
              }}
              className={cn(
                "min-h-8 flex-row items-center gap-1.5 rounded-full border px-2.5 active:opacity-75",
                session.footerPopover?.kind === "runtime"
                  ? "border-foreground/30 bg-card"
                  : "border-border-subtle bg-card",
              )}
            >
              <SymbolView
                name="slider.horizontal.3"
                size={12}
                tintColorClassName="accent-icon-subtle"
                type="monochrome"
              />
              <Text className="text-xs font-t3-medium text-foreground" numberOfLines={1}>
                {runtimeLabel}
              </Text>
              <SymbolView
                name={session.footerPopover?.kind === "runtime" ? "chevron.down" : "chevron.up"}
                size={10}
                tintColorClassName="accent-icon-subtle"
                type="monochrome"
              />
            </Pressable>
          ) : null}

          {booleanToggles.map((descriptor) => {
            const active = descriptor.currentValue === true;
            const isFast = descriptor.id === "fastMode";
            return (
              <Pressable
                key={descriptor.id}
                accessibilityLabel={descriptor.label}
                accessibilityRole="switch"
                accessibilityState={{ checked: active }}
                onPress={() => session.applyOptionChange(descriptor.id, !active)}
                className={cn(
                  "min-h-8 flex-row items-center gap-1 rounded-full border px-2.5 active:opacity-75",
                  active
                    ? "border-prominent-action bg-prominent-action"
                    : "border-border-subtle bg-card",
                )}
              >
                {isFast ? (
                  <SymbolView
                    name="bolt.circle"
                    size={12}
                    tintColorClassName={
                      active ? "accent-prominent-action-foreground" : "accent-icon-subtle"
                    }
                    type="monochrome"
                  />
                ) : null}
                <Text
                  className={cn(
                    "text-xs",
                    active
                      ? "font-t3-semibold text-prominent-action-foreground"
                      : "font-t3-medium text-foreground-muted",
                  )}
                  numberOfLines={1}
                >
                  {descriptor.label}
                </Text>
              </Pressable>
            );
          })}

          {secondarySelects.map((descriptor) => {
            const open =
              session.footerPopover?.kind === "descriptor" &&
              session.footerPopover.id === descriptor.id;
            const currentLabel = getProviderOptionCurrentLabel(
              descriptor,
              session.displayedModelSelection,
              session.reportedModelSelection,
            );
            return (
              <Pressable
                key={descriptor.id}
                accessibilityLabel={
                  currentLabel ? `${descriptor.label}: ${currentLabel}` : descriptor.label
                }
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                onPress={() => {
                  void Haptics.selectionAsync();
                  session.setFooterPopover(open ? null : { kind: "descriptor", id: descriptor.id });
                }}
                className={cn(
                  "min-h-8 flex-row items-center gap-1 rounded-full border px-2.5 active:opacity-75",
                  open ? "border-foreground/30 bg-card" : "border-border-subtle bg-card",
                )}
              >
                <Text className="text-xs font-t3-medium text-foreground-muted" numberOfLines={1}>
                  {descriptor.label}
                </Text>
                {currentLabel ? (
                  <Text className="text-xs font-t3-semibold text-foreground" numberOfLines={1}>
                    {currentLabel}
                  </Text>
                ) : null}
                <SymbolView
                  name={open ? "chevron.down" : "chevron.up"}
                  size={10}
                  tintColorClassName="accent-icon-subtle"
                  type="monochrome"
                />
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
    </View>
  );
}

function FooterOptionPopover() {
  const gt = useGT();
  const m = useMessages();
  const session = useThreadSettingsSession();
  const popover = session.footerPopover;

  if (!popover) return null;

  const activeDescriptor =
    popover.kind === "descriptor"
      ? session.displayedDescriptors.find(
          (descriptor) => descriptor.type === "select" && descriptor.id === popover.id,
        )
      : undefined;

  const title =
    popover.kind === "runtime"
      ? gt("Runtime", { $context: "agent permission mode setting" })
      : popover.kind === "gettokenGateway"
        ? gt("Network route")
        : (activeDescriptor?.label ?? gt("Option"));

  const rows =
    popover.kind === "runtime"
      ? session.runtimeModeChoices.map((choice) => ({
          id: choice.mode,
          label: m(choice.label),
          description: choice.disabledReason ?? m(choice.description),
          disabled: choice.disabledReason !== undefined,
          selected: choice.mode === session.runtimeMode,
          onPress: () => {
            void Haptics.selectionAsync();
            session.onUpdateRuntimeMode(choice.mode);
            session.setFooterPopover(null);
          },
        }))
      : popover.kind === "gettokenGateway"
        ? (
            [
              { id: "cn" as const, label: gt("China preferred") },
              { id: "backup" as const, label: gt("China backup") },
              { id: "global" as const, label: gt("Global") },
            ] as const
          ).map((route) => ({
            id: route.id,
            label: route.label,
            description: undefined,
            disabled: false,
            selected:
              !session.getTokenGatewayInfo.mixed &&
              session.getTokenGatewayInfo.gateway === route.id,
            onPress: () => {
              void Haptics.selectionAsync();
              session.setFooterPopover(null);
              void session.setGetTokenGateway(route.id);
            },
          }))
        : activeDescriptor?.type === "select"
          ? selectableChoices(activeDescriptor).map((choice) => ({
              id: choice.id,
              label: choice.label,
              description: choice.description,
              disabled: false,
              selected:
                choice.id ===
                getProviderOptionCurrentValue(
                  activeDescriptor,
                  session.displayedModelSelection,
                  session.reportedModelSelection,
                ),
              onPress: () => {
                session.applyOptionChange(activeDescriptor.id, choice.id);
                session.setFooterPopover(null);
              },
            }))
          : [];

  if (rows.length === 0) return null;

  return (
    <View className="absolute inset-0 z-40 justify-end">
      <Pressable
        accessibilityLabel={gt("Close")}
        accessibilityRole="button"
        onPress={() => session.setFooterPopover(null)}
        className="absolute inset-0 bg-foreground/15"
      />
      <View
        className="mx-3 mb-2 overflow-hidden rounded-2xl border border-border bg-sheet-solid"
        style={[POPOVER_ELEVATION_STYLE, { maxHeight: "82%" }]}
      >
        <View className="border-b border-border-subtle px-3.5 py-2">
          <Text className="text-xs font-t3-semibold text-foreground-muted">{title}</Text>
        </View>
        <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled">
          {rows.map((row, index) => (
            <ChoiceRow
              key={row.id}
              compact
              label={row.label}
              description={row.description}
              disabled={row.disabled}
              selected={row.selected}
              isLast={index === rows.length - 1}
              onPress={row.onPress}
            />
          ))}
        </ScrollView>
      </View>
    </View>
  );
}

function ThreadSettingsCompactSheet() {
  const session = useThreadSettingsSession();
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  const showRail =
    session.agentGroups.length > 1 ||
    session.favoriteKeys.size > 0 ||
    session.activeAgentKey === FAVORITES_AGENT_KEY;

  return (
    // Without collapsable={false}, Android formSheet layout can collapse the flex list wrapper.
    // The right pane renders first in a reversed row so sheet nested-scroll discovery binds to
    // ModelListPane instead of the narrow left ProviderIconRail ScrollView.
    <KeyboardAvoidingView
      automaticOffset
      behavior="padding"
      collapsable={false}
      className="flex-1 bg-sheet pt-5"
    >
      <View
        collapsable={false}
        className="relative min-h-0 flex-1 flex-row-reverse overflow-hidden"
      >
        <View collapsable={false} className="min-h-0 min-w-0 flex-1 bg-sheet">
          <RightPaneHeader />
          <View collapsable={false} className="relative min-h-0 flex-1 overflow-hidden">
            <InlineSearchInput />
            <ModelListPane />
            <InlineAccountDropdown />
          </View>
        </View>
        {showRail ? <ProviderIconRail /> : null}
        <FooterOptionPopover />
      </View>
      {keyboardVisible ? null : <DockedOptionsFooter />}
    </KeyboardAvoidingView>
  );
}

export function ThreadSettingsPickerScreen(props: ThreadSettingsSessionProps) {
  return (
    <ThreadSettingsSessionProvider {...props}>
      <ThreadSettingsCompactSheet />
    </ThreadSettingsSessionProvider>
  );
}

export function ExistingThreadSettingsRouteScreen({
  route,
}: StaticScreenProps<ExistingThreadSettingsRouteParams>) {
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  // Reads the same environmentId/threadId params as the Thread route beneath it.
  const { selectedThread, selectedThreadDetailRef, selectedEnvironmentRuntime } =
    useThreadSelection();
  const { selectedThreadCwd } = useSelectedThreadWorktree();
  // Streamed text would otherwise re-render the whole model picker on every delta.
  const structure = useQuietThreadStructure(selectedThreadDetailRef);
  const reportedModelSelection = useThreadReportedModelSelection(selectedThreadDetailRef);
  const threadKey = scopedThreadKey(route.params.environmentId, route.params.threadId);
  const draftSettings = useComposerDraftSettings(threadKey);
  const queuedRunEdit = useQueuedRunEdit(threadKey);
  // A queued edit can end while the sheet is open; the prompt then belongs to the thread's draft.
  const draftKey = activeComposerDraftKey(threadKey, route.params.draftKey, queuedRunEdit);
  const draft = useComposerDraft(draftKey);
  const prompt = draft.text;
  const hasDraftContent = draft.text.trim().length > 0 || draft.attachments.length > 0;

  if (!selectedThread) {
    return <View className="flex-1 bg-sheet" />;
  }

  const serverConfig = serverConfigForCwd(
    selectedEnvironmentRuntime?.serverConfig ?? null,
    selectedThreadCwd,
  );
  const modelSelection = draftSettings.modelSelection ?? selectedThread.modelSelection;
  const canSwitchThreadProvider = threadAllowsProviderSwitch({
    thread: selectedThread,
    projection: structure?.projection,
  });
  const lockedProviderInstanceId = canSwitchThreadProvider ? undefined : modelSelection.instanceId;
  const modelOptions = buildModelOptions(
    serverConfig,
    modelSelection,
    lockedProviderInstanceId,
    selectedThread.projectId,
  );
  const currentModelOption =
    modelOptions.find(
      (option) =>
        option.selection.instanceId === modelSelection.instanceId &&
        option.selection.model === modelSelection.model,
    ) ?? null;
  const updateModelSelection = (selection: ModelSelection) =>
    selectThreadModel(
      route.params,
      selection,
      queuedRunEdit === null
        ? {
            usageLimitRecovery: {
              serverConfig,
              canSwitchProvider: canSwitchThreadProvider,
              hasDraftContent,
              ignoreDraftContent: route.params.initialOpenAccountSwitcher === true,
            },
          }
        : undefined,
    );

  return (
    <ThreadSettingsPickerScreen
      environmentId={selectedThread.environmentId}
      projectId={selectedThread.projectId}
      cwd={selectedThreadCwd}
      providerInstanceId={modelSelection.instanceId}
      {...(lockedProviderInstanceId ? { lockedProviderInstanceId } : {})}
      providerGroups={groupByProvider(modelOptions)}
      selectedModel={modelSelection}
      prompt={prompt}
      onPromptChange={(text) => setComposerDraftText(draftKey, text)}
      reportedModelSelection={reportedModelSelection}
      onSelectModel={(option) =>
        updateModelSelection(
          withStoredThreadModelOptions(
            withRememberedModelOptions(option.selection),
            selectedThread.modelSelection,
          ),
        )
      }
      restoreSelection={withRememberedModelOptions}
      optionDescriptors={resolveProviderOptionDescriptors({
        capabilities: currentModelOption?.capabilities,
        selections: modelSelection.options,
      })}
      onUpdateOptionSelections={(options) => {
        rememberModelOptions(modelSelection.instanceId, modelSelection.model, options ?? []);
        updateModelSelection({ ...modelSelection, options });
      }}
      runtimeMode={draftSettings.runtimeMode ?? selectedThread.runtimeMode}
      onUpdateRuntimeMode={(runtimeMode) => updateComposerDraftSettings(threadKey, { runtimeMode })}
      {...(route.params.initialOpenAccountSwitcher ? { initialOpenAccountSwitcher: true } : {})}
      {...(route.params.initialAgentInstanceId
        ? { initialAgentInstanceId: route.params.initialAgentInstanceId }
        : {})}
      {...(route.params.initialPreferredModel
        ? { initialPreferredModel: route.params.initialPreferredModel }
        : {})}
      onClose={() => navigation.goBack()}
    />
  );
}

/** Compact bottom sheet for selecting agent, account, model, and options on a new task draft. */
export function NewTaskThreadSettingsRouteScreen() {
  const flow = useNewTaskFlow();
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  const optionDescriptors = resolveProviderOptionDescriptors({
    capabilities: flow.selectedModelOption?.capabilities,
    selections: flow.selectedModel?.options,
  });

  return (
    <ThreadSettingsPickerScreen
      environmentId={flow.selectedEnvironmentId}
      projectId={flow.selectedProject?.id ?? null}
      cwd={flow.workspaceCwd}
      {...(flow.selectedModel ? { providerInstanceId: flow.selectedModel.instanceId } : {})}
      providerGroups={flow.providerGroups}
      selectedModel={flow.selectedModel}
      prompt={flow.prompt}
      onPromptChange={flow.setPrompt}
      onSelectModel={(option) => flow.setSelectedModelKey(option.key, option.selection.options)}
      restoreSelection={withRememberedModelOptions}
      optionDescriptors={optionDescriptors}
      onUpdateOptionSelections={flow.setSelectedModelOptions}
      runtimeMode={flow.runtimeMode}
      onUpdateRuntimeMode={flow.setRuntimeMode}
      onClose={() => navigation.goBack()}
    />
  );
}
