import { CheckIcon } from "lucide-react";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useLegendListRef } from "~/hooks/useLegendListRef";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  AuthOrchestrationReadScope,
  type ProviderInstanceId,
  type EnvironmentId,
  type ProviderDriverKind,
  type ResolvedKeybindingsConfig,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
} from "@t3tools/contracts";
import {
  isSelectableChatModelSlug,
  matchesModelIdentity,
  resolveSelectableModel,
} from "@t3tools/shared/model";
import { isAutoSwitchableDriver } from "@t3tools/shared/providerAccountSwitch";
import { useAtomValue } from "@effect/atom-react";
import { formatProviderUpdateRequiredNotice } from "@t3tools/client-runtime/providerUpdateRequiredModels";
import { groupModelsBySubProvider } from "@t3tools/client-runtime/providerSubProviders";
import { useNavigate } from "@tanstack/react-router";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  memo,
  useState,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ActivityIcon,
  ArrowDownWideNarrowIcon,
  ChevronRightIcon,
  CoinsIcon,
  RefreshCwIcon,
} from "lucide-react";
import { BotvisIcon, GetTokenIcon } from "../Icons";
import {
  BOTVIS_BALANCE_POLL_INTERVAL_MS,
  useBotvisAccountBalance,
} from "../../state/botvisAccountBalance";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { GetTokenMonitorBadges, useGetTokenChannelStats } from "./GetTokenMonitor";
import { findGetTokenChannelStatsItem, sortGetTokenModelsByHealth } from "./getTokenMonitor.logic";
import { GetTokenGatewayBar, resolveGetTokenGatewayAccount } from "./GetTokenPickerControls";
import { ModelFamilyFilter, type ModelFamily } from "./ModelFamilyFilter";
import { ModelListRow } from "./ModelListRow";
import { ModelPickerAccountSwitcher } from "./ModelPickerAccountSwitcher";
import { ModelPickerSidebar } from "./ModelPickerSidebar";
import {
  buildUnifiedRelayCatalog,
  getTokenBaseModelKey,
  resolveRelayModelRouteLabel,
} from "@t3tools/client-runtime/model-picker-relay";
import {
  inferModelVendor,
  type ModelVendorKey,
  resolveConsumptionSpeed,
  sortModelsByConsumptionSpeed,
} from "./modelVendor.logic";
import {
  formatModelPickerSourceLabel,
  groupModelPickerInstances,
  isModelPickerGroupSelectable,
  modelPickerGroupKey,
  resolveAutoSwitchAccountInstance,
  resolveGroupSelectedInstance,
  type ModelPickerAccountSelectionMode,
  type ModelPickerProviderGroup,
  type ModelPickerRelayKind,
} from "./modelPickerGroups";
import { useProviderWorkspaceSnapshotRefresh } from "./useProviderWorkspaceSnapshotRefresh";
import { getProviderStatusMessage, hasProviderSetup } from "./ProviderStatusBanner";
import {
  modelPickerLegacySectionKey,
  modelPickerModelKey,
  modelPickerSubProviderSectionKey,
  parseModelPickerLegacySectionKey,
  parseModelPickerModelKey,
} from "./modelPickerKeys";
import { rankModelPickerSearch } from "@t3tools/client-runtime/model-search";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxListVirtualized,
} from "../ui/combobox";
import { ModelEsque } from "./providerIconUtils";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { registerModelPickerContent } from "../../modelPickerVisibility";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  modelPickerJumpCommandForIndex,
  modelPickerJumpIndexFromCommand,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../../keybindings";
import {
  useEnvironmentAutoSwitchAccounts,
  useEnvironmentModelPreferences,
  useEnvironmentSettings,
  useEnvironmentProviderInstances,
  useToggleEnvironmentModelFavorite,
} from "~/hooks/useSettings";
import { announce } from "~/lib/announce";
import { cn } from "~/lib/utils";
import { getVirtualizedScrollFadeClassName } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { InlineButton } from "../ui/button";
import { Badge } from "../ui/badge";
import {
  isProviderInstancePickerReady,
  isProviderInstancePickerVisible,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { providerModelKey, sortProviderModelItems } from "../../modelOrdering";
import { hasRuntimeModelCatalog } from "../../providerModels";

type ModelPickerItem = {
  slug: string;
  name: string;
  shortName?: string;
  subProvider?: string;
  badge?: "new";
  vendor?: string;
  rateMultiplier?: number;
  rateDescription?: string;
  channelLabel?: string;
  channelRouteKey?: string;
  channelBaseModel?: string;
  channelDescription?: string;
  isDefaultChannel?: boolean;
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  instanceDisplayName: string;
  instanceAccentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  relayProvider?: string | undefined;
  isCustomEndpoint?: boolean | undefined;
  continuationGroupKey?: string | undefined;
  isLegacy?: boolean | undefined;
  isUnavailable?: boolean | undefined;
};

function getTokenBaseModel(model: ModelPickerItem) {
  return getTokenBaseModelKey(model);
}

function getTokenLabel(model: ModelPickerItem) {
  return (
    model.channelLabel ??
    model.channelRouteKey ??
    (model.slug.includes("/") ? model.slug.split("/")[0] : undefined)
  );
}

export function resolveModelPickerSelectedModel(input: {
  driverKind: ProviderDriverKind | undefined;
  model: string;
  options: ReadonlyArray<ModelEsque>;
}) {
  if (input.driverKind === "antigravity" && input.model === ANTIGRAVITY_DEFAULT_MODEL) {
    const availableModels = input.options.filter(
      (option) => option.slug !== ANTIGRAVITY_DEFAULT_MODEL && !option.isUnavailable,
    );
    return (
      availableModels.find((option) => option.aliases?.includes(ANTIGRAVITY_DEFAULT_MODEL)) ??
      availableModels.find((option) => option.isDefault)
    );
  }
  return input.options.find((option) => option.slug === input.model);
}

function shouldIncludeModelPickerOption(input: {
  readonly entry: ProviderInstanceEntry;
  readonly option: ModelEsque;
  readonly activeInstanceId: ProviderInstanceId;
  readonly activeModel: string;
}): boolean {
  if (input.entry.driverKind === "antigravity" && input.option.slug === ANTIGRAVITY_DEFAULT_MODEL) {
    return false;
  }
  if (!isSelectableChatModelSlug(input.option.slug)) {
    return false;
  }
  if (isProviderInstancePickerReady(input.entry)) return true;
  return (
    input.entry.enabled &&
    hasRuntimeModelCatalog(input.entry.driverKind) &&
    input.entry.instanceId === input.activeInstanceId &&
    input.option.slug === input.activeModel &&
    input.option.isUnavailable === true
  );
}

export function shouldOfferModelPickerSetup(
  entry: ProviderInstanceEntry,
  options: ReadonlyArray<ModelEsque>,
): boolean {
  return (
    entry.enabled &&
    entry.status !== "disabled" &&
    // UpComputer: a provider still being checked has not shown that it needs setup.
    entry.snapshot.statusPending !== true &&
    hasProviderSetup(entry.snapshot) &&
    (!isProviderInstancePickerReady(entry) ||
      !entry.installed ||
      entry.snapshot.auth.status === "unauthenticated" ||
      !options.some((option) => !option.isUnavailable))
  );
}

function adjacentModelPickerGroup(input: {
  groups: ReadonlyArray<ModelPickerProviderGroup>;
  selectedGroupKey: string | "favorites";
  direction: 1 | -1;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
}): string | "favorites" {
  const keys: Array<string | "favorites"> = [
    "favorites",
    ...input.groups
      .filter((group) =>
        isModelPickerGroupSelectable(
          group,
          input.disabledInstanceIds,
          input.selectableUnavailableInstanceIds,
        ),
      )
      .map((group) => group.key),
  ];
  const index = keys.indexOf(input.selectedGroupKey);
  return keys[
    index < 0
      ? input.direction === 1
        ? 0
        : keys.length - 1
      : (index + input.direction + keys.length) % keys.length
  ]!;
}

const EMPTY_MODEL_JUMP_LABELS = new Map<string, string>();
const MODEL_LIST_ESTIMATED_ITEM_SIZE = 32;
// Rendered heights in `--spacing` units. Chrome is the search box and list padding, plus a 1px border.
const ROW_UNITS = 8;
const ROW_SEPARATOR_UNITS = 0.5;
const ACCOUNT_SWITCHER_UNITS = 9.5;
const LIST_CHROME_UNITS = 15.5;

function ModelListSeparator() {
  return <div className="h-0.5" />;
}

function modelJumpLabelsByKey(
  modelKeys: ReadonlyArray<string>,
  keybindings: ResolvedKeybindingsConfig,
  terminalOpen: boolean,
): ReadonlyMap<string, string> {
  const shortcutLabelOptions = {
    platform: navigator.platform,
    context: { terminalFocus: false, terminalOpen, modelPickerOpen: true },
  };
  const mapping = new Map<string, string>();
  for (const [index, modelKey] of modelKeys.entries()) {
    const command = modelPickerJumpCommandForIndex(index);
    const label = command && shortcutLabelForCommand(keybindings, command, shortcutLabelOptions);
    if (label) {
      mapping.set(modelKey, label);
    }
  }
  return mapping.size > 0 ? mapping : EMPTY_MODEL_JUMP_LABELS;
}

function ModelPickerProviderNotices({
  setupEntries,
  updateRequiredNotices,
  emptyLabel,
  onRequestClose,
  onOpenProviderSetup,
}: {
  setupEntries: ReadonlyArray<ProviderInstanceEntry>;
  emptyLabel: string;
  updateRequiredNotices: ReadonlyArray<{ instanceId: ProviderInstanceId; notice: string }>;
  onRequestClose: (() => void) | undefined;
  onOpenProviderSetup: ((instanceId: ProviderInstanceId) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  return (
    <>
      {setupEntries.length > 0 ? (
        <div className="max-h-44 shrink-0 overflow-y-auto border-t border-border/70 p-2">
          {setupEntries.map((entry) => (
            <div key={entry.instanceId} className="px-1 py-1.5 text-xs leading-snug">
              <p className="line-clamp-3 text-muted-foreground">
                {getProviderStatusMessage(entry.snapshot, messages)}
              </p>
              <InlineButton
                className="mt-1"
                onClick={() => {
                  onRequestClose?.();
                  onOpenProviderSetup?.(entry.instanceId);
                }}
              >
                {setupEntries.length > 1
                  ? gt("Set up {provider}", { provider: entry.displayName })
                  : gt("Open provider setup")}
              </InlineButton>
            </div>
          ))}
        </div>
      ) : (
        <ComboboxEmpty className="empty:h-0">{emptyLabel}</ComboboxEmpty>
      )}
      {updateRequiredNotices.map(({ instanceId, notice }) => (
        <p
          key={instanceId}
          className="shrink-0 border-t border-border/70 px-3 py-2 text-xs leading-snug text-muted-foreground"
        >
          {notice}{" "}
          <InlineButton
            onClick={() => {
              onRequestClose?.();
              void navigate({ to: "/settings/providers" });
            }}
          >
            <T>Model setup</T>
          </InlineButton>
        </p>
      ))}
    </>
  );
}

function ModelPickerList({
  listRef,
  itemKeys,
  activeModelKey,
  extraData,
  renderItem,
}: {
  listRef: RefObject<LegendListRef | null>;
  itemKeys: ReadonlyArray<string>;
  activeModelKey: string | null;
  extraData: unknown;
  renderItem: (props: { item: string; index: number }) => ReactNode;
}) {
  const [showTopScrollFade, setShowTopScrollFade] = useState(false);
  const [showBottomScrollFade, setShowBottomScrollFade] = useState(false);
  const updateScrollFades = () => {
    const metrics = listRef.current?.getState();
    if (!metrics) return;
    setShowTopScrollFade(!metrics.isAtStart);
    setShowBottomScrollFade(!metrics.isAtEnd);
  };
  const scrollRef = useLegendListRef(listRef, updateScrollFades);

  return (
    <div
      className={cn(
        "relative min-h-0 overflow-hidden pr-px",
        itemKeys.length > 0 ? "flex-1" : "h-0",
      )}
    >
      <ComboboxListVirtualized>
        <LegendList<string>
          ref={scrollRef}
          data={itemKeys}
          extraData={extraData}
          keyExtractor={(modelKey) => modelKey}
          renderItem={renderItem}
          estimatedItemSize={MODEL_LIST_ESTIMATED_ITEM_SIZE}
          drawDistance={480}
          recycleItems
          contentContainerClassName="pl-2 pr-px"
          ItemSeparatorComponent={ModelListSeparator}
          onLayout={updateScrollFades}
          onScroll={updateScrollFades}
          onReady={() => {
            const index = activeModelKey ? itemKeys.indexOf(activeModelKey) : -1;
            if (index > 0) {
              void listRef.current?.scrollIndexIntoView({ index, animated: false });
            }
            updateScrollFades();
          }}
          className={cn(
            "scrollbar-gutter-stable h-full overflow-x-hidden overscroll-y-contain py-1.5 [&::-webkit-scrollbar-track]:my-2",
            getVirtualizedScrollFadeClassName({
              top: showTopScrollFade,
              bottom: showBottomScrollFade,
            }),
          )}
        />
      </ComboboxListVirtualized>
    </div>
  );
}

// Capture gives picker shortcuts priority over the composer.
function BotvisRelayCreditsBar({
  environmentId,
  onOpenAccount,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly onOpenAccount: () => void;
}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const effectiveEnvironmentId = environmentId ?? primaryEnvironmentId;
  const { account, loaded, refreshing, refresh } = useBotvisAccountBalance(effectiveEnvironmentId, {
    pollIntervalMs: BOTVIS_BALANCE_POLL_INTERVAL_MS,
  });

  if (!account) {
    const isSyncing = effectiveEnvironmentId !== null && !loaded;
    return (
      <div
        data-model-picker-botvis-credits={isSyncing ? "loading" : "unavailable"}
        onMouseDown={(event) => event.stopPropagation()}
        className="flex items-center justify-between gap-1.5 rounded-md border border-border/60 bg-background/70 px-2 py-1"
      >
        <button
          type="button"
          data-model-picker-botvis-credits-link=""
          onClick={onOpenAccount}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <CoinsIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          <span className="truncate text-2xs text-muted-foreground">
            <T>Available credits</T>
          </span>
          <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
            {isSyncing ? <T>Syncing…</T> : gt("Unavailable")}
          </span>
        </button>
        {effectiveEnvironmentId !== null ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-model-picker-botvis-credits-refresh=""
                  disabled={refreshing || isSyncing}
                  aria-busy={refreshing || isSyncing}
                  aria-label={gt("Refresh credits")}
                  onClick={(event) => {
                    event.stopPropagation();
                    void refresh();
                  }}
                  className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60"
                >
                  <RefreshCwIcon
                    aria-hidden
                    className={cn("size-2.5", (refreshing || isSyncing) && "animate-spin")}
                  />
                </button>
              }
            />
            <TooltipPopup side="top" align="end">
              {gt("Refresh credits")}
            </TooltipPopup>
          </Tooltip>
        ) : null}
      </div>
    );
  }

  if (!account.connected) {
    return (
      <button
        type="button"
        data-model-picker-botvis-credits="signed-out"
        onMouseDown={(event) => event.stopPropagation()}
        onClick={onOpenAccount}
        className="flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-md border border-primary/25 bg-primary/8 px-2 py-1 text-left transition-colors outline-none hover:bg-primary/14 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-2xs font-medium text-primary">
          <CoinsIcon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">
            <T>Sign in to Botvis to view credits</T>
          </span>
        </span>
        <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-primary/80" />
      </button>
    );
  }

  const balanceCredits = account.wallet?.balanceCredits ?? null;
  const frozenCredits = account.wallet?.frozenCredits ?? 0;
  const spentTodayCredits = account.wallet?.spentTodayCredits ?? 0;
  const isLowBalance = balanceCredits !== null && balanceCredits <= 0;

  return (
    <div
      data-model-picker-botvis-credits="connected"
      onMouseDown={(event) => event.stopPropagation()}
      className="flex items-center justify-between gap-1.5 rounded-md border border-border/60 bg-background/70 px-2 py-1"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-model-picker-botvis-credits-link=""
              onClick={onOpenAccount}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <CoinsIcon
                aria-hidden
                className={cn(
                  "size-3 shrink-0",
                  isLowBalance ? "text-destructive" : "text-warning",
                )}
              />
              <span className="truncate text-2xs text-muted-foreground">
                <T>Available credits</T>
              </span>
              {balanceCredits !== null ? (
                <span
                  data-model-picker-botvis-credits-value=""
                  className={cn(
                    "ml-auto shrink-0 font-mono text-xs font-semibold tabular-nums",
                    isLowBalance ? "text-destructive" : "text-foreground",
                  )}
                >
                  {balanceCredits.toLocaleString()}
                </span>
              ) : (
                <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
                  <T>Syncing…</T>
                </span>
              )}
            </button>
          }
        />
        <TooltipPopup side="top" align="start">
          <div className="flex flex-col gap-0.5 text-xs">
            <span className="font-medium text-foreground">
              {balanceCredits !== null
                ? gt("Available credits: {credits}", {
                    credits: balanceCredits.toLocaleString(),
                  })
                : gt("Syncing Botvis credits…")}
            </span>
            {frozenCredits > 0 ? (
              <span className="text-muted-foreground">
                {gt("Frozen: {credits}", { credits: frozenCredits.toLocaleString() })}
              </span>
            ) : null}
            {spentTodayCredits > 0 ? (
              <span className="text-muted-foreground">
                {gt("Spent today: {credits}", { credits: spentTodayCredits.toLocaleString() })}
              </span>
            ) : null}
            <span className="text-muted-foreground">
              <T>Click to view credits or top up</T>
            </span>
          </div>
        </TooltipPopup>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-model-picker-botvis-credits-refresh=""
              disabled={refreshing}
              aria-busy={refreshing}
              aria-label={gt("Refresh credits")}
              onClick={(event) => {
                event.stopPropagation();
                void refresh();
              }}
              className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60"
            >
              <RefreshCwIcon aria-hidden className={cn("size-2.5", refreshing && "animate-spin")} />
            </button>
          }
        />
        <TooltipPopup side="top" align="end">
          {gt("Refresh credits")}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}

function WindowKeyDownListener({ onKeyDown }: { onKeyDown: (event: KeyboardEvent) => void }) {
  const handleKeyDown = useEffectEvent(onKeyDown);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes a capture-phase window keydown listener for the picker's lifetime
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKeyDown(event);
    window.addEventListener("keydown", listener, true);
    return () => {
      window.removeEventListener("keydown", listener, true);
    };
  }, []);
  return null;
}

export const ModelPickerContent = memo(function ModelPickerContent(props: {
  environmentId: EnvironmentId | null;
  /** Keeps the open provider tab's catalog fresh for this directory. */
  workspaceCwd?: string | null;
  activeInstanceId: ProviderInstanceId;
  model: string;
  selectedModels?: ReadonlyArray<{ instanceId: ProviderInstanceId; model: string }>;
  onToggleModel?: (instanceId: ProviderInstanceId, model: string) => void;
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey?: string | null;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings?: ResolvedKeybindingsConfig;
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  terminalOpen: boolean;
  onRequestClose?: () => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  getModelDisabledReason?: (instanceId: ProviderInstanceId, model: string) => string | null;
  onInstanceModelChange: (
    instanceId: ProviderInstanceId,
    model: string,
    accountSelectionMode?: ModelPickerAccountSelectionMode,
  ) => void;
  /** Controlled per-selection account mode ("auto" vs pinned "manual") when the caller manages it independently of global settings. */
  accountSelectionMode?: ModelPickerAccountSelectionMode | undefined;
  /** Applies a controlled account mode or account switch inside the picker without closing it. */
  onAccountSelectionModeChange?:
    | ((
        mode: ModelPickerAccountSelectionMode,
        instanceId: ProviderInstanceId,
        model: string,
      ) => void)
    | undefined;
  /** Applies an account switch inside a docked picker without moving focus away from the picker. */
  onAccountSwitch?: (
    instanceId: ProviderInstanceId,
    model: string,
    options?: { readonly fromAccountChooser?: boolean },
  ) => void;
  /** Opens directly on this provider instance (e.g. usage-limit recovery account chooser). */
  initialInstanceId?: ProviderInstanceId | undefined;
  /** Preferred model slug when switching accounts away from another draft provider. */
  initialPreferredModel?: string | undefined;
  /** Opens the account switcher menu immediately and closes the picker after selecting an account. */
  initialOpenAccountSwitcher?: boolean | undefined;
  /** The owning popup moves focus here when it opens (its `initialFocus`). */
  searchInputRef: RefObject<HTMLInputElement | null>;
  /** Sits beside an effort column: fills the shared row, and stacks above it on narrow screens. */
  docked?: boolean;
  /** Right at the end of the search text moves into the popup's effort column. */
  onFocusEffort?: () => void;
  /** Closes the list column, inside the popup's fixed height. */
  listFooter?: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const {
    searchInputRef,
    keybindings: providedKeybindings,
    modelOptionsByInstance,
    instanceEntries,
    getModelDisabledReason,
    onInstanceModelChange,
    onToggleModel,
    onRequestClose,
    onOpenProviderSetup,
  } = props;
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState("");
  const [familyByRelay, setFamilyByRelay] = useState<Record<ModelPickerRelayKind, ModelFamily>>({
    botvis: "all",
    gettoken: "all",
  });
  const widePicker = useMediaQuery(props.docked ? "(min-width: 46rem)" : "(min-width: 33rem)");
  const [expandedModel, setExpandedModel] = useState("");
  const [sortMode, setSortMode] = useState<"default" | "speed" | "health">("default");
  const [pendingAccountModeByGroup, setPendingAccountModeByGroup] = useState<
    ReadonlyMap<string, ModelPickerAccountSelectionMode>
  >(() => new Map());
  const environmentInstances = useEnvironmentProviderInstances(props.environmentId);
  const canRefreshRelayModels =
    useEnvironmentScope(props.environmentId, AuthOrchestrationReadScope) &&
    props.environmentId !== null;
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [isRefreshingRelayModels, setIsRefreshingRelayModels] = useState(false);
  const refreshingRelayModelsRef = useRef(false);
  const modelListRef = useRef<LegendListRef | null>(null);
  const pickerContentRef = useRef<HTMLDivElement>(null);
  const selectedInstanceByGroupRef = useRef(new Map<string, ProviderInstanceId>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this picker's mount to global keydown handlers
  useLayoutEffect(() => registerModelPickerContent(), []);
  const highlightedModelKeyRef = useRef<string | null>(null);
  const { favorites } = useEnvironmentModelPreferences(props.environmentId);
  const environmentAutoSwitch = useEnvironmentAutoSwitchAccounts(props.environmentId);
  const activeEntry = props.instanceEntries.find(
    (entry) => entry.instanceId === props.activeInstanceId,
  );
  const activeModel = resolveModelPickerSelectedModel({
    driverKind: activeEntry?.driverKind,
    model: props.model,
    options: modelOptionsByInstance.get(props.activeInstanceId) ?? [],
  });
  const activeModelSlug =
    activeModel?.slug ?? (props.model === ANTIGRAVITY_DEFAULT_MODEL ? "" : props.model);
  const activeModelKey = activeModelSlug
    ? modelPickerModelKey(props.activeInstanceId, activeModelSlug)
    : null;
  const selectedModelKeys = props.selectedModels?.map((selection) => {
    const entry = instanceEntries.find((entry) => entry.instanceId === selection.instanceId);
    const model = resolveModelPickerSelectedModel({
      driverKind: entry?.driverKind,
      model: selection.model,
      options: modelOptionsByInstance.get(selection.instanceId) ?? [],
    });
    return modelPickerModelKey(selection.instanceId, model?.slug ?? selection.model);
  });
  const selectedModelKeySet = new Set(
    selectedModelKeys ?? (activeModelKey ? [activeModelKey] : []),
  );
  const activeInstanceHasSelectableUnavailableModel =
    activeEntry !== undefined &&
    (modelOptionsByInstance.get(props.activeInstanceId) ?? []).some((option) =>
      shouldIncludeModelPickerOption({
        entry: activeEntry,
        option,
        activeInstanceId: props.activeInstanceId,
        activeModel: activeModelSlug,
      }),
    ) &&
    !isProviderInstancePickerReady(activeEntry);
  const activeInstanceNeedsSetup =
    onOpenProviderSetup !== undefined &&
    activeEntry !== undefined &&
    shouldOfferModelPickerSetup(
      activeEntry,
      modelOptionsByInstance.get(props.activeInstanceId) ?? [],
    );
  const [selectedInstanceId, setSelectedInstanceId] = useState<ProviderInstanceId | "favorites">(
    () => {
      if (
        props.initialInstanceId !== undefined &&
        instanceEntries.some((entry) => entry.instanceId === props.initialInstanceId)
      ) {
        return props.initialInstanceId;
      }
      if (
        props.lockedProvider !== null ||
        activeInstanceHasSelectableUnavailableModel ||
        activeInstanceNeedsSetup ||
        (activeEntry !== undefined && isProviderInstancePickerReady(activeEntry))
      ) {
        return props.activeInstanceId;
      }
      const hasPickableFavorite = favorites.some((favorite) => {
        const entry = instanceEntries.find((entry) => entry.instanceId === favorite.provider);
        return (
          entry !== undefined &&
          (modelOptionsByInstance.get(favorite.provider) ?? []).some(
            (option) =>
              option.slug === favorite.model &&
              shouldIncludeModelPickerOption({
                entry,
                option,
                activeInstanceId: props.activeInstanceId,
                activeModel: activeModelSlug,
              }),
          )
        );
      });
      return hasPickableFavorite ? "favorites" : props.activeInstanceId;
    },
  );
  const { scanning: workspaceModelsScanning } = useProviderWorkspaceSnapshotRefresh({
    environmentId: props.environmentId,
    gitCwd: props.workspaceCwd ?? null,
    instanceId: selectedInstanceId === "favorites" ? undefined : selectedInstanceId,
  });
  const favoritesSet = new Set(favorites.map((fav) => providerModelKey(fav.provider, fav.model)));
  const [expandedLegacyInstances, setExpandedLegacyInstances] = useState(
    () =>
      new Set<ProviderInstanceId>(
        activeModel?.isLegacy &&
          !favoritesSet.has(providerModelKey(props.activeInstanceId, activeModelSlug))
          ? [props.activeInstanceId]
          : [],
      ),
  );
  // The thread's backend opens expanded, so its models show without a click.
  const [expandedSubProviderKeys, setExpandedSubProviderKeys] = useState(
    () =>
      new Set<string>(
        activeModel?.subProvider
          ? [modelPickerSubProviderSectionKey(props.activeInstanceId, activeModel.subProvider)]
          : [],
      ),
  );
  const serverKeybindings = useAtomValue(primaryServerKeybindingsAtom);
  const keybindings = providedKeybindings ?? serverKeybindings;
  const [searchHeight, setSearchHeight] = useState(0);
  const toggleFavorite = useToggleEnvironmentModelFavorite(props.environmentId);

  const focusSearchInput = () => {
    searchInputRef.current?.focus({ preventScroll: true });
  };

  const handleSelectInstance = (instanceId: ProviderInstanceId | "favorites") => {
    setSearchQuery("");
    setSelectedInstanceId(instanceId);
    // Focusing the search on touch raises the on-screen keyboard on every provider tap.
    if (window.matchMedia("(pointer: coarse)").matches) return;
    window.requestAnimationFrame(() => {
      focusSearchInput();
    });
  };

  const toggleLegacySection = (instanceId: ProviderInstanceId) => {
    setExpandedLegacyInstances((expanded) => {
      const next = new Set(expanded);
      if (next.has(instanceId)) {
        next.delete(instanceId);
      } else {
        next.add(instanceId);
      }
      return next;
    });
  };

  const toggleSubProviderSection = (key: string) => {
    setExpandedSubProviderKeys((expanded) => {
      const next = new Set(expanded);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };

  const modelJumpShortcutContext = {
    terminalFocus: false,
    terminalOpen: props.terminalOpen,
    modelPickerOpen: true,
  } as const;
  const lockedProvider = props.lockedProvider;
  const lockedContinuationGroupKey = props.lockedContinuationGroupKey;
  const canOpenProviderSetup = onOpenProviderSetup !== undefined;

  const entryByInstanceId = new Map(instanceEntries.map((entry) => [entry.instanceId, entry]));
  const matchesLockedProvider = (
    entry: Pick<ProviderInstanceEntry, "driverKind" | "continuationGroupKey">,
  ): boolean => {
    if (lockedProvider === null) return true;
    if (entry.driverKind !== lockedProvider) return false;
    if (!lockedContinuationGroupKey) return true;
    return entry.continuationGroupKey === lockedContinuationGroupKey;
  };

  const selectableUnavailableInstanceIds = (() => {
    const instanceIds = new Set<ProviderInstanceId>();
    if (activeInstanceHasSelectableUnavailableModel) {
      instanceIds.add(props.activeInstanceId);
    }
    if (canOpenProviderSetup) {
      for (const entry of instanceEntries) {
        if (
          shouldOfferModelPickerSetup(entry, modelOptionsByInstance.get(entry.instanceId) ?? [])
        ) {
          instanceIds.add(entry.instanceId);
        }
      }
    }
    return instanceIds.size > 0 ? instanceIds : undefined;
  })();

  const flatModels = (() => {
    const out: ModelPickerItem[] = [];
    const seenKeys = new Set<string>();
    for (const [instanceId, models] of modelOptionsByInstance) {
      const entry = entryByInstanceId.get(instanceId);
      if (!entry) {
        continue;
      }
      for (const model of models) {
        const key = modelPickerModelKey(instanceId, model.slug);
        if (
          seenKeys.has(key) ||
          !shouldIncludeModelPickerOption({
            entry,
            option: model,
            activeInstanceId: props.activeInstanceId,
            activeModel: activeModelSlug,
          })
        ) {
          continue;
        }
        seenKeys.add(key);
        out.push({
          slug: model.slug,
          name: model.name,
          ...(model.shortName ? { shortName: model.shortName } : {}),
          ...(model.subProvider ? { subProvider: model.subProvider } : {}),
          ...(model.badge ? { badge: model.badge } : {}),
          ...(model.vendor ? { vendor: model.vendor } : {}),
          ...(model.rateMultiplier !== undefined ? { rateMultiplier: model.rateMultiplier } : {}),
          ...(model.rateDescription ? { rateDescription: model.rateDescription } : {}),
          ...(model.channelLabel ? { channelLabel: model.channelLabel } : {}),
          ...(model.channelBaseModel ? { channelBaseModel: model.channelBaseModel } : {}),
          ...(model.channelRouteKey ? { channelRouteKey: model.channelRouteKey } : {}),
          ...(model.channelDescription ? { channelDescription: model.channelDescription } : {}),
          ...(model.isDefaultChannel !== undefined
            ? { isDefaultChannel: model.isDefaultChannel }
            : {}),
          ...(model.isLegacy ? { isLegacy: true } : {}),
          ...(model.isUnavailable ? { isUnavailable: true } : {}),
          instanceId,
          driverKind: entry.driverKind,
          instanceDisplayName: entry.displayName,
          ...(entry.accentColor ? { instanceAccentColor: entry.accentColor } : {}),
          ...(entry.acpRegistryAgentId ? { acpRegistryAgentId: entry.acpRegistryAgentId } : {}),
          ...(entry.acpRegistryIconUrl ? { acpRegistryIconUrl: entry.acpRegistryIconUrl } : {}),
          ...(entry.relayProvider ? { relayProvider: entry.relayProvider } : {}),
          ...(entry.isCustomEndpoint ? { isCustomEndpoint: true } : {}),
          ...(entry.continuationGroupKey
            ? { continuationGroupKey: entry.continuationGroupKey }
            : {}),
        });
      }
    }
    return out;
  })();

  const subProvidersByInstance = new Map(
    instanceEntries.flatMap((entry) =>
      entry.snapshot.subProviders?.length
        ? [[entry.instanceId, entry.snapshot.subProviders] as const]
        : [],
    ),
  );
  const isLocked = lockedProvider !== null;
  const isSearching = searchQuery.trim().length > 0;
  // Fit the tallest tab so switching tabs never resizes the popup and moves the rail under the cursor.
  const tallestTabUnits = (() => {
    const unitsByTab = new Map<ProviderInstanceId | "favorites", number>();
    const addRow = (tab: ProviderInstanceId | "favorites") => {
      const previous = unitsByTab.get(tab);
      unitsByTab.set(
        tab,
        previous === undefined ? ROW_UNITS : previous + ROW_SEPARATOR_UNITS + ROW_UNITS,
      );
    };
    const tabsWithLegacyRow = new Set<ProviderInstanceId>();
    for (const model of flatModels) {
      if (!matchesLockedProvider(model)) continue;
      const isFavorite = favoritesSet.has(providerModelKey(model.instanceId, model.slug));
      if (isFavorite) addRow("favorites");
      if (model.isLegacy && !isFavorite) {
        tabsWithLegacyRow.add(model.instanceId);
      } else {
        addRow(model.instanceId);
      }
    }
    for (const instanceId of tabsWithLegacyRow) addRow(instanceId);
    for (const [instanceId, subProviders] of subProvidersByInstance) {
      for (const _subProvider of subProviders) addRow(instanceId);
    }
    return Math.max(0, ...unitsByTab.values());
  })();
  const lockedDisabledInstanceIds = (() => {
    if (!isLocked) {
      return undefined;
    }
    const disabled = new Set<ProviderInstanceId>();
    for (const entry of instanceEntries) {
      if (!matchesLockedProvider(entry)) {
        disabled.add(entry.instanceId);
      }
    }
    return disabled;
  })();
  const sidebarInstanceEntries = (() => {
    const enabledEntries = instanceEntries.filter(isProviderInstancePickerVisible);
    if (!isLocked) {
      return enabledEntries;
    }
    const available: ProviderInstanceEntry[] = [];
    const disabled: ProviderInstanceEntry[] = [];
    for (const entry of enabledEntries) {
      if (matchesLockedProvider(entry)) {
        available.push(entry);
      } else {
        disabled.push(entry);
      }
    }
    return [...available, ...disabled];
  })();
  const sidebarGroups = groupModelPickerInstances(sidebarInstanceEntries);
  const groupAccountCountByKey = new Map(
    sidebarGroups.map((group) => [group.key, group.entries.length] as const),
  );
  const resolveModelSourceLabel = (model: ModelPickerItem): string | undefined => {
    const entry = entryByInstanceId.get(model.instanceId);
    if (!entry) return model.instanceDisplayName;
    const groupKey = modelPickerGroupKey(entry);
    return formatModelPickerSourceLabel({
      entry,
      hasMultipleAccountsInGroup: (groupAccountCountByKey.get(groupKey) ?? 1) > 1,
      channelLabel: model.channelLabel,
      channelRouteKey: model.channelRouteKey,
      subProvider: model.subProvider,
      slug: model.slug,
    });
  };
  const selectedGroup =
    selectedInstanceId === "favorites"
      ? null
      : (sidebarGroups.find((group) =>
          group.entries.some((entry) => entry.instanceId === selectedInstanceId),
        ) ?? null);
  const selectedGroupKey: string | "favorites" =
    selectedInstanceId === "favorites"
      ? "favorites"
      : (selectedGroup?.key ??
        (entryByInstanceId.has(selectedInstanceId)
          ? modelPickerGroupKey(entryByInstanceId.get(selectedInstanceId)!)
          : "favorites"));
  const instanceOrder = instanceEntries.map((entry) => entry.instanceId);

  const quotaModelForGroup = (group: ModelPickerProviderGroup) => {
    if (group.driverKind !== "antigravity") return undefined;
    if (activeEntry?.driverKind === group.driverKind && activeModelSlug) return activeModelSlug;
    const models = group.representative.models;
    return models.find((model) => model.isDefault)?.slug ?? models[0]?.slug;
  };

  const handleSelectGroup = (groupKey: string | "favorites") => {
    if (groupKey === "favorites") {
      handleSelectInstance("favorites");
      return;
    }
    const group = sidebarGroups.find((candidate) => candidate.key === groupKey);
    if (!group) return;
    const nextInstanceId = resolveGroupSelectedInstance(group, {
      model: quotaModelForGroup(group),
      preferredInstanceId: selectedInstanceByGroupRef.current.get(group.key),
      activeInstanceId: props.activeInstanceId,
      disabledInstanceIds: lockedDisabledInstanceIds,
      selectableUnavailableInstanceIds,
    });
    selectedInstanceByGroupRef.current.set(group.key, nextInstanceId);
    handleSelectInstance(nextInstanceId);
  };

  const resolveTargetModelForInstance = (nextInstanceId: ProviderInstanceId): string | null => {
    const nextEntry = entryByInstanceId.get(nextInstanceId);
    const nextOptions = modelOptionsByInstance.get(nextInstanceId);
    const preferredModel =
      selectedGroup !== null &&
      activeEntry !== undefined &&
      selectedGroup.entries.some((entry) => entry.instanceId === activeEntry.instanceId)
        ? activeModelSlug
        : (props.initialPreferredModel ?? activeModelSlug);
    if (!nextEntry || !nextOptions || nextOptions.length === 0) return preferredModel || null;
    const targetSlug =
      (preferredModel &&
        resolveSelectableModel(nextEntry.driverKind, preferredModel, nextOptions)) ||
      nextOptions.find((option) => option.isDefault && !option.isUnavailable)?.slug ||
      nextOptions.find((option) => !option.isUnavailable)?.slug;
    if (!targetSlug || getModelDisabledReason?.(nextInstanceId, targetSlug)) return null;
    return targetSlug;
  };

  const hasMultiModelSelection =
    props.selectedModels !== undefined && props.selectedModels.length > 1;

  const handleRefreshRelayModels = () => {
    const environmentId = props.environmentId;
    if (
      !environmentId ||
      !canRefreshRelayModels ||
      !selectedGroup ||
      refreshingRelayModelsRef.current
    ) {
      return;
    }
    const enabledEntries = selectedGroup.entries.filter((entry) => entry.enabled);
    const targetEntries = enabledEntries.length > 0 ? enabledEntries : selectedGroup.entries;
    if (targetEntries.length === 0) return;

    refreshingRelayModelsRef.current = true;
    setIsRefreshingRelayModels(true);
    void Promise.allSettled(
      targetEntries.map((entry) =>
        refreshProviders({
          environmentId,
          input: { instanceId: entry.instanceId, refreshModels: true },
        }),
      ),
    ).finally(() => {
      refreshingRelayModelsRef.current = false;
      setIsRefreshingRelayModels(false);
    });
  };

  const handleSelectAccount = (nextInstanceId: ProviderInstanceId) => {
    if (selectedGroup) {
      selectedInstanceByGroupRef.current.set(selectedGroup.key, nextInstanceId);
    }
    handleSelectInstance(nextInstanceId);

    const applyForAccountChooser = props.initialOpenAccountSwitcher === true;
    // When already using this provider in a single-model docked picker (or opened from the
    // usage-limit "Choose account" action), switching account applies immediately.
    const activeBelongsToGroup =
      selectedGroup !== null &&
      activeEntry !== undefined &&
      selectedGroup.entries.some((entry) => entry.instanceId === activeEntry.instanceId);
    if (
      hasMultiModelSelection ||
      (!applyForAccountChooser &&
        (!props.docked || nextInstanceId === props.activeInstanceId || !activeBelongsToGroup))
    ) {
      return;
    }
    if (nextInstanceId !== props.activeInstanceId) {
      const targetSlug = resolveTargetModelForInstance(nextInstanceId);
      if (targetSlug) {
        if (props.onAccountSwitch) {
          props.onAccountSwitch(
            nextInstanceId,
            targetSlug,
            applyForAccountChooser ? { fromAccountChooser: true } : undefined,
          );
        } else {
          onInstanceModelChange(nextInstanceId, targetSlug);
        }
      }
    }
    if (applyForAccountChooser) {
      onRequestClose?.();
    }
  };

  const handleAccountSelectionModeChange = (
    mode: ModelPickerAccountSelectionMode,
    nextInstanceId: ProviderInstanceId,
  ) => {
    if (selectedGroup) {
      selectedInstanceByGroupRef.current.set(selectedGroup.key, nextInstanceId);
      setPendingAccountModeByGroup((current) => {
        const next = new Map(current);
        next.set(selectedGroup.key, mode);
        return next;
      });
    }
    handleSelectInstance(nextInstanceId);

    if (
      hasMultiModelSelection ||
      selectedGroup === null ||
      activeEntry === undefined ||
      !selectedGroup.entries.some((entry) => entry.instanceId === activeEntry.instanceId)
    ) {
      return;
    }
    const targetSlug = resolveTargetModelForInstance(nextInstanceId);
    if (!targetSlug) return;
    props.onAccountSelectionModeChange?.(mode, nextInstanceId, targetSlug);
  };

  const effectiveSwitcherAccountMode: ModelPickerAccountSelectionMode | undefined =
    props.accountSelectionMode !== undefined && selectedGroup !== null
      ? (pendingAccountModeByGroup.get(selectedGroup.key) ?? props.accountSelectionMode)
      : undefined;

  const handleModelSelect = (
    modelSlug: string,
    instanceId: ProviderInstanceId,
    additive = false,
  ): string | null => {
    if (getModelDisabledReason?.(instanceId, modelSlug)) {
      return null;
    }
    const options = modelOptionsByInstance.get(instanceId);
    if (!options) {
      return null;
    }
    const entry = instanceEntries.find((candidate) => candidate.instanceId === instanceId);
    if (!entry) {
      return null;
    }
    const resolvedModel = resolveSelectableModel(entry.driverKind, modelSlug, options);
    if (!resolvedModel) return null;
    if (additive && onToggleModel) {
      onToggleModel(instanceId, resolvedModel);
    } else {
      const targetGroupKey = modelPickerGroupKey(entry);
      const resolvedAccountMode =
        props.accountSelectionMode !== undefined
          ? (pendingAccountModeByGroup.get(targetGroupKey) ?? props.accountSelectionMode)
          : undefined;
      let targetInstanceId = instanceId;
      let targetModel = resolvedModel;
      const isAutoActive =
        props.accountSelectionMode !== undefined
          ? resolvedAccountMode === "auto"
          : environmentAutoSwitch && props.environmentId !== null;
      if (isAutoActive && isAutoSwitchableDriver(entry.driverKind)) {
        const targetGroup = sidebarGroups.find((group) => group.key === targetGroupKey);
        if (targetGroup && !targetGroup.relayKind && targetGroup.entries.length > 1) {
          const autoInstanceId = resolveAutoSwitchAccountInstance(targetGroup, {
            currentInstanceId: instanceId,
            model: resolvedModel,
            disabledInstanceIds: lockedDisabledInstanceIds,
            selectableUnavailableInstanceIds,
          });
          if (autoInstanceId !== instanceId) {
            const autoOptions = modelOptionsByInstance.get(autoInstanceId);
            const autoModel = autoOptions
              ? resolveSelectableModel(entry.driverKind, resolvedModel, autoOptions)
              : null;
            if (autoModel && !getModelDisabledReason?.(autoInstanceId, autoModel)) {
              targetInstanceId = autoInstanceId;
              targetModel = autoModel;
              selectedInstanceByGroupRef.current.set(targetGroup.key, autoInstanceId);
              if (selectedInstanceId !== "favorites") {
                setSelectedInstanceId(autoInstanceId);
              }
            }
          }
        }
      }
      onInstanceModelChange(targetInstanceId, targetModel, resolvedAccountMode);
    }
    return resolvedModel;
  };

  const isRelayGroupSelected = selectedGroup?.relayKind !== undefined;
  const selectedGroupInstanceIds = selectedGroup
    ? new Set(selectedGroup.entries.map((entry) => entry.instanceId))
    : null;

  const availableModels =
    lockedProvider === null ? flatModels : flatModels.filter(matchesLockedProvider);
  const defaultSelection = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.defaultModelSelection,
  );
  const defaultModel =
    !isSearching && defaultSelection
      ? availableModels.find(
          (item) =>
            matchesModelIdentity(defaultSelection, item.instanceId, item.slug) &&
            !item.isUnavailable &&
            !getModelDisabledReason?.(item.instanceId, item.slug),
        )
      : undefined;
  let channelsByModel: ReadonlyMap<string, ReadonlyArray<ModelPickerItem>> = new Map();
  const groupModels = (() => {
    let result = availableModels;

    if (selectedInstanceId === "favorites") {
      result = result.filter((m) => favoritesSet.has(providerModelKey(m.instanceId, m.slug)));
    } else if (
      isRelayGroupSelected &&
      selectedGroupInstanceIds !== null &&
      selectedGroup?.relayKind !== undefined
    ) {
      const relayModels = result.filter((m) => selectedGroupInstanceIds.has(m.instanceId));
      const unified = buildUnifiedRelayCatalog({
        relayKind: selectedGroup.relayKind,
        models: relayModels.map((item) => ({
          ...item,
          label: item.name,
        })),
        activeInstanceId: props.activeInstanceId,
        activeModelSlug,
      });
      channelsByModel = unified.channelsByBaseModel;
      result = [...unified.models];
    } else {
      result = result.filter((m) => m.instanceId === selectedInstanceId);
    }

    return result;
  })();

  const relay = selectedGroup?.relayKind;
  const getTokenGatewayInfo =
    relay === "gettoken" && selectedGroup !== null
      ? resolveGetTokenGatewayAccount(
          selectedGroup.entries,
          environmentInstances,
          props.activeInstanceId,
        )
      : null;
  const getTokenMonitorEnabled =
    relay === "gettoken" &&
    props.environmentId !== null &&
    getTokenGatewayInfo?.account !== undefined;
  const getTokenMonitor = useGetTokenChannelStats({
    enabled: getTokenMonitorEnabled,
    environmentId: props.environmentId,
    instanceId: getTokenGatewayInfo?.account,
    gateway: getTokenGatewayInfo?.gateway,
  });
  const familyCounts = new Map<ModelVendorKey, number>();
  const requestedFamily = relay ? familyByRelay[relay] : "all";
  const familyModels: ModelPickerItem[] = [];
  if (relay) {
    for (const model of groupModels) {
      const key = inferModelVendor(model.slug, model.vendor);
      familyCounts.set(key, (familyCounts.get(key) ?? 0) + 1);
      if (key === requestedFamily) familyModels.push(model);
    }
  }
  const family = familyCounts.size > 1 && familyModels.length > 0 ? requestedFamily : "all";
  const familyOptions = family === "all" ? groupModels : familyModels;
  const globalSearch = isSearching && selectedInstanceId === "favorites";
  const showSidebar = sidebarGroups.length > 0;
  const familyControl = () =>
    pickerContentRef.current?.querySelector<HTMLElement>(
      '[data-model-families] button[aria-pressed="true"], [data-model-family-select]',
    );
  const focusProviders = () => {
    const sidebar = pickerContentRef.current?.querySelector("[data-model-picker-sidebar]");
    const button =
      sidebar?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]:not(:disabled)') ??
      sidebar?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    button?.focus();
  };
  const familyFilter =
    relay && familyCounts.size > 1 && !globalSearch ? (
      <ModelFamilyFilter
        compact={!widePicker}
        counts={familyCounts}
        total={groupModels.length}
        value={family}
        onChange={(value) => {
          setExpandedModel("");
          setFamilyByRelay((previous) => ({ ...previous, [relay]: value }));
        }}
        onFocusProviders={focusProviders}
        onFocusSearch={focusSearchInput}
      />
    ) : null;

  const effectiveSortMode =
    sortMode === "health" && (relay !== "gettoken" || getTokenMonitor.stats === null)
      ? "default"
      : sortMode;

  const filteredModels = (() => {
    const result = familyOptions;
    const applySort = (items: ReadonlyArray<ModelPickerItem>) => {
      if (effectiveSortMode === "speed") {
        return sortModelsByConsumptionSpeed(items);
      }
      if (effectiveSortMode === "health" && getTokenMonitor.stats) {
        return sortGetTokenModelsByHealth(items, (item) =>
          findGetTokenChannelStatsItem(getTokenMonitor.stats, item),
        );
      }
      return [...items];
    };
    if (isSearching) {
      const candidates = globalSearch ? availableModels : result;
      const ranked = rankModelPickerSearch(candidates, searchQuery, (model) => {
        const sourceLabel = globalSearch ? resolveModelSourceLabel(model) : undefined;
        return {
          name: model.name,
          ...(model.shortName ? { shortName: model.shortName } : {}),
          ...(model.subProvider ? { subProvider: model.subProvider } : {}),
          driverKind: model.driverKind,
          providerDisplayName: sourceLabel
            ? `${sourceLabel} ${model.instanceDisplayName}`
            : model.instanceDisplayName,
          isFavorite: favoritesSet.has(providerModelKey(model.instanceId, model.slug)),
        };
      });
      return !globalSearch ? applySort(ranked) : ranked;
    }
    const sorted = sortProviderModelItems(result, {
      favoriteModelKeys: favoritesSet,
      groupFavorites: selectedInstanceId !== "favorites",
      instanceOrder: selectedInstanceId === "favorites" ? instanceOrder : [],
    });
    return selectedInstanceId !== "favorites" ? applySort(sorted) : sorted;
  })();

  const hasAnySpeedInfo =
    selectedInstanceId !== "favorites" &&
    groupModels.some((model) => resolveConsumptionSpeed(model) !== null);
  const showRelayHeader =
    !globalSearch &&
    selectedGroup !== null &&
    selectedInstanceId !== "favorites" &&
    (selectedGroup.relayKind !== undefined ||
      (selectedGroup.isCustomEndpointGroup === true && hasAnySpeedInfo));

  const legacySection = (() => {
    if (isSearching || selectedInstanceId === "favorites") {
      return null;
    }
    const currentModels: ModelPickerItem[] = [];
    const legacyModels: ModelPickerItem[] = [];
    for (const model of filteredModels) {
      const isLegacy =
        model.isLegacy && !favoritesSet.has(providerModelKey(model.instanceId, model.slug));
      (isLegacy ? legacyModels : currentModels).push(model);
    }
    if (legacyModels.length === 0) {
      return null;
    }
    return {
      key: modelPickerLegacySectionKey(selectedInstanceId),
      currentModels,
      legacyModels,
      isExpanded: expandedLegacyInstances.has(selectedInstanceId),
    };
  })();

  // A provider whose models run on several backends, such as fx, lists each
  // backend as a collapsible heading. Search and Favorites stay flat.
  const subProviderSections = (() => {
    const subProviders =
      isSearching || selectedInstanceId === "favorites"
        ? undefined
        : subProvidersByInstance.get(selectedInstanceId);
    if (!subProviders || selectedInstanceId === "favorites") return null;
    const { ungrouped, groups } = groupModelsBySubProvider(
      filteredModels,
      subProviders,
      (model) => model.subProvider,
    );
    return {
      ungrouped,
      sections: groups.map(({ subProvider, models }) => {
        const key = modelPickerSubProviderSectionKey(selectedInstanceId, subProvider.name);
        return {
          key,
          name: subProvider.name,
          unavailableReason: subProvider.unavailableReason,
          models,
          isExpanded: expandedSubProviderKeys.has(key),
        };
      }),
    };
  })();
  const subProviderSectionByKey = new Map(
    subProviderSections?.sections.map((section) => [section.key, section] as const),
  );

  const visibleModels = (() => {
    if (subProviderSections) {
      return [
        ...subProviderSections.ungrouped,
        ...subProviderSections.sections.flatMap((section) =>
          section.isExpanded ? section.models : [],
        ),
      ];
    }
    if (!legacySection) {
      return filteredModels;
    }
    return [
      ...legacySection.currentModels,
      ...(legacySection.isExpanded ? legacySection.legacyModels : []),
    ];
  })();

  const selectedEntry =
    selectedInstanceId === "favorites" ? undefined : entryByInstanceId.get(selectedInstanceId);
  const providerSetupEntries =
    !isSearching && canOpenProviderSetup
      ? instanceEntries.filter(
          (entry) =>
            matchesLockedProvider(entry) &&
            shouldOfferModelPickerSetup(
              entry,
              modelOptionsByInstance.get(entry.instanceId) ?? [],
            ) &&
            (selectedEntry
              ? entry.instanceId === selectedEntry.instanceId
              : filteredModels.length === 0),
        )
      : [];

  const updateRequiredNotices = instanceEntries.flatMap((entry) => {
    const shown = globalSearch
      ? matchesLockedProvider(entry)
      : isRelayGroupSelected && selectedGroupInstanceIds !== null
        ? selectedGroupInstanceIds.has(entry.instanceId)
        : entry.instanceId === selectedEntry?.instanceId;
    const notice = shown
      ? formatProviderUpdateRequiredNotice(entry.snapshot, searchQuery, messages, locale)
      : null;
    return notice ? [{ instanceId: entry.instanceId, notice }] : [];
  });

  const modelJumpModelKeys = visibleModels
    .filter((model) => !getModelDisabledReason?.(model.instanceId, model.slug))
    .slice(0, MODEL_PICKER_JUMP_KEYBINDING_COMMANDS.length)
    .map((model) => modelPickerModelKey(model.instanceId, model.slug));
  const channelItems = new Map<string, ModelPickerItem>(
    (channelsByModel.get(expandedModel) ?? []).map(
      (item) => [`channel:${modelPickerModelKey(item.instanceId, item.slug)}`, item] as const,
    ),
  );
  const resolvePickerItem = (key: string) => channelItems.get(key) ?? parseModelPickerModelKey(key);
  const allItemKeys = ((): string[] => [
    ...channelItems.keys(),
    ...flatModels.map((model) => modelPickerModelKey(model.instanceId, model.slug)),
    ...new Set(
      flatModels
        .filter((model) => model.isLegacy)
        .map((model) => modelPickerLegacySectionKey(model.instanceId)),
    ),
    ...[...subProvidersByInstance].flatMap(([instanceId, subProviders]) =>
      subProviders.map((subProvider) =>
        modelPickerSubProviderSectionKey(instanceId, subProvider.name),
      ),
    ),
  ])();
  const filteredItemKeys = ((): string[] => {
    const keyOf = (model: ModelPickerItem) => modelPickerModelKey(model.instanceId, model.slug);
    if (subProviderSections) {
      return [
        ...subProviderSections.ungrouped.map(keyOf),
        ...subProviderSections.sections.flatMap((section) => [
          section.key,
          ...(section.isExpanded ? section.models.map(keyOf) : []),
        ]),
      ];
    }
    const modelKeys = visibleModels.flatMap((model) =>
      channelItems.size && getTokenBaseModel(model) === expandedModel
        ? [keyOf(model), ...channelItems.keys()]
        : [keyOf(model)],
    );
    // The toggle trails the list, so expanding it reveals older models above it.
    return legacySection ? [...modelKeys, legacySection.key] : modelKeys;
  })();
  const filteredModelByKey = ((): ReadonlyMap<string, ModelPickerItem> =>
    new Map(
      visibleModels.map(
        (model) => [modelPickerModelKey(model.instanceId, model.slug), model] as const,
      ),
    ))();

  const modelJumpLabelByKey = modelJumpLabelsByKey(
    modelJumpModelKeys,
    keybindings,
    props.terminalOpen,
  );
  const badgedInstanceIds = new Set(
    instanceEntries
      .filter((entry) => shouldShowInstanceBadge(entry, instanceEntries))
      .map((entry) => entry.instanceId),
  );
  const showCrossAgentSourceLabel = selectedInstanceId === "favorites" || globalSearch;
  const modelListExtraData = {
    badgedInstanceIds,
    favoritesSet,
    modelJumpLabelByKey,
    activeModelKey,
    selectedModelKeySet,
    getTokenMonitorStats: getTokenMonitor.stats,
    getTokenMonitorLoading: getTokenMonitor.loading,
    getTokenMonitorError: getTokenMonitor.error,
    widePicker,
    showCrossAgentSourceLabel,
  };

  const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229 ||
      isCommandPaletteOpen()
    ) {
      return;
    }

    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: modelJumpShortcutContext,
    });
    if (command === "modelPicker.previousProvider" || command === "modelPicker.nextProvider") {
      event.preventDefault();
      event.stopPropagation();
      const nextGroupKey = adjacentModelPickerGroup({
        groups: sidebarGroups,
        selectedGroupKey,
        direction: command === "modelPicker.nextProvider" ? 1 : -1,
        disabledInstanceIds: lockedDisabledInstanceIds,
        selectableUnavailableInstanceIds,
      });
      handleSelectGroup(nextGroupKey);
      const nextGroup = sidebarGroups.find((group) => group.key === nextGroupKey);
      announce(
        nextGroupKey === "favorites" ? gt("Favorites") : (nextGroup?.label ?? nextGroupKey),
        "model-picker",
      );
      return;
    }
    const jumpIndex = modelPickerJumpIndexFromCommand(command ?? "");
    if (jumpIndex === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    const targetModelKey = modelJumpModelKeys[jumpIndex];
    if (!targetModelKey) {
      return;
    }
    const model = parseModelPickerModelKey(targetModelKey);
    if (!model) {
      return;
    }
    const selectedSlug = handleModelSelect(model.slug, model.instanceId);
    if (selectedSlug === null) return;
    const name = flatModels.find(
      (item) => item.slug === selectedSlug && item.instanceId === model.instanceId,
    )?.name;
    announce(gt("Model: {name}", { name: name ?? selectedSlug }), "model-picker");
  };

  return (
    <TooltipProvider delay={0}>
      <WindowKeyDownListener onKeyDown={onWindowKeyDown} />
      <div
        ref={pickerContentRef}
        className={cn(
          "relative flex w-screen flex-row overflow-hidden",
          widePicker && familyCounts.size > 1
            ? relay === "gettoken"
              ? "max-w-136"
              : "max-w-126"
            : widePicker && relay === "gettoken"
              ? "max-w-108"
              : "max-w-90",
          props.docked ? "max-sm:h-56 max-sm:w-full max-sm:max-w-none" : "max-h-86.5",
          props.docked && familyCounts.size > 1 && "max-sm:w-[min(24rem,calc(100vw-1.5rem))]",
        )}
        // Docked, the popup sets the height; a minimum here would overflow short windows.
        style={
          props.docked
            ? undefined
            : isSearching
              ? { height: searchHeight }
              : {
                  minHeight: `min(calc(var(--spacing) * ${
                    tallestTabUnits + LIST_CHROME_UNITS + (showSidebar ? ACCOUNT_SWITCHER_UNITS : 0)
                  } + 1px), calc(var(--spacing) * 86.5))`,
                }
        }
        data-model-picker-content="true"
      >
        {showSidebar && (
          <ModelPickerSidebar
            selectedGroupKey={selectedGroupKey}
            onSelectGroup={handleSelectGroup}
            onFocusSearch={() => {
              const control = familyControl();
              if (control) control.focus();
              else focusSearchInput();
            }}
            groups={sidebarGroups}
            showFavorites
            onOpenProviderSettings={() => {
              onRequestClose?.();
              void navigate({
                to: "/settings/providers",
                ...(props.environmentId ? { search: { environmentId: props.environmentId } } : {}),
              });
            }}
            {...(selectableUnavailableInstanceIds ? { selectableUnavailableInstanceIds } : {})}
            {...(lockedDisabledInstanceIds
              ? {
                  disabledInstanceIds: lockedDisabledInstanceIds,
                  getDisabledInstanceTooltip: (entry: ProviderInstanceEntry) =>
                    gt(
                      "{provider} is unavailable in this thread. Start a new thread to switch providers.",
                      { provider: entry.displayName },
                    ),
                }
              : {})}
          />
        )}

        {widePicker && familyFilter}
        <Combobox<string, boolean>
          inline
          items={allItemKeys}
          filteredItems={filteredItemKeys}
          filter={null}
          autoHighlight
          open
          virtualized
          multiple={onToggleModel !== undefined}
          value={onToggleModel ? [...selectedModelKeySet] : activeModelKey}
          onItemHighlighted={(modelKey, eventDetails) => {
            highlightedModelKeyRef.current = typeof modelKey === "string" ? modelKey : null;
            if (eventDetails.reason === "keyboard" && eventDetails.index >= 0) {
              void modelListRef.current?.scrollIndexIntoView?.({
                index: eventDetails.index,
                animated: false,
              });
            }
          }}
          onValueChange={(value, details) => {
            const modelKey = Array.isArray(value)
              ? (value.find((key) => !selectedModelKeySet.has(key)) ??
                [...selectedModelKeySet].find((key) => !value.includes(key)))
              : value;
            if (typeof modelKey !== "string") {
              return;
            }
            const legacyInstanceId = parseModelPickerLegacySectionKey(modelKey);
            if (legacyInstanceId) {
              toggleLegacySection(legacyInstanceId);
              return;
            }
            if (subProviderSectionByKey.has(modelKey)) {
              toggleSubProviderSection(modelKey);
              return;
            }
            const model = resolvePickerItem(modelKey);
            if (model) {
              handleModelSelect(
                model.slug,
                model.instanceId,
                "shiftKey" in details.event && details.event.shiftKey === true,
              );
            }
          }}
        >
          <div
            className={cn(
              "relative flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/40",
              showSidebar && "border-l border-border/70",
            )}
          >
            {showRelayHeader && selectedGroup !== null ? (
              <div
                data-model-picker-relay-header={selectedGroup.relayKind ?? "custom"}
                className="flex shrink-0 flex-col gap-1.5 border-b border-border/70 px-2.5 py-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {selectedGroup.relayKind === "botvis" ? (
                      <BotvisIcon className="size-4 shrink-0" />
                    ) : selectedGroup.relayKind === "gettoken" ? (
                      <GetTokenIcon className="size-3.5 shrink-0 text-foreground" />
                    ) : null}
                    <span className="truncate text-xs font-medium text-foreground">
                      {selectedGroup.label}
                    </span>
                    {!widePicker && familyFilter ? (
                      familyFilter
                    ) : (
                      <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                        {gt("{count, plural, one {{count} model} other {{count} models}}", {
                          count: groupModels.length,
                        })}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {relay === "gettoken" && getTokenMonitor.stats !== null ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <button
                              type="button"
                              aria-pressed={effectiveSortMode === "health"}
                              aria-label={gt("Sort by 30-minute success rate first")}
                              onClick={() =>
                                setSortMode((prev) => (prev === "health" ? "default" : "health"))
                              }
                              className={cn(
                                "inline-flex h-5.5 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 text-4xs font-medium transition-colors",
                                effectiveSortMode === "health"
                                  ? "border-success/35 bg-success/12 text-success-foreground"
                                  : "border-border/70 bg-background/70 text-muted-foreground hover:bg-accent hover:text-foreground",
                              )}
                            >
                              <ActivityIcon className="size-2.5 shrink-0" aria-hidden />
                              <span>{gt("Health")}</span>
                            </button>
                          }
                        />
                        <TooltipPopup side="top" align="end">
                          {gt("Sort by 30-minute success rate first")}
                        </TooltipPopup>
                      </Tooltip>
                    ) : null}
                    {hasAnySpeedInfo ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <button
                              type="button"
                              aria-pressed={effectiveSortMode === "speed"}
                              aria-label={gt("Sort by lowest consumption rate first")}
                              onClick={() =>
                                setSortMode((prev) => (prev === "speed" ? "default" : "speed"))
                              }
                              className={cn(
                                "inline-flex h-5.5 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 text-4xs font-medium transition-colors",
                                effectiveSortMode === "speed"
                                  ? "border-success/35 bg-success/12 text-success-foreground"
                                  : "border-border/70 bg-background/70 text-muted-foreground hover:bg-accent hover:text-foreground",
                              )}
                            >
                              <ArrowDownWideNarrowIcon className="size-2.5 shrink-0" aria-hidden />
                              <span>{gt("Rate")}</span>
                            </button>
                          }
                        />
                        <TooltipPopup side="top" align="end">
                          {gt("Sort by lowest consumption rate first")}
                        </TooltipPopup>
                      </Tooltip>
                    ) : null}
                    {canRefreshRelayModels ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <button
                              type="button"
                              data-model-picker-relay-models-refresh="true"
                              disabled={isRefreshingRelayModels}
                              aria-busy={isRefreshingRelayModels}
                              aria-label={
                                isRefreshingRelayModels
                                  ? gt("Refreshing models…")
                                  : gt("Refresh models")
                              }
                              onMouseDown={(event) => event.stopPropagation()}
                              onClick={(event) => {
                                event.stopPropagation();
                                handleRefreshRelayModels();
                              }}
                              className="inline-flex size-5.5 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border/70 bg-background/70 text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60"
                            >
                              <RefreshCwIcon
                                aria-hidden="true"
                                className={cn(
                                  "size-2.5",
                                  isRefreshingRelayModels && "animate-spin",
                                )}
                              />
                            </button>
                          }
                        />
                        <TooltipPopup side="top" align="end">
                          {isRefreshingRelayModels
                            ? gt("Refreshing models…")
                            : gt("Refresh models")}
                        </TooltipPopup>
                      </Tooltip>
                    ) : null}
                  </div>
                </div>
                {selectedGroup.relayKind === "gettoken" && props.environmentId !== null ? (
                  <GetTokenGatewayBar
                    environmentId={props.environmentId}
                    entries={selectedGroup.entries}
                    activeInstanceId={props.activeInstanceId}
                  />
                ) : null}
                {selectedGroup.relayKind === "botvis" ? (
                  <BotvisRelayCreditsBar
                    environmentId={props.environmentId}
                    onOpenAccount={() => {
                      onRequestClose?.();
                      void navigate({ to: "/settings/botvis-account" as never });
                    }}
                  />
                ) : null}
              </div>
            ) : selectedGroup !== null && selectedInstanceId !== "favorites" ? (
              <ModelPickerAccountSwitcher
                environmentId={props.environmentId}
                group={selectedGroup}
                model={quotaModelForGroup(selectedGroup)}
                selectedInstanceId={selectedInstanceId}
                {...(props.initialOpenAccountSwitcher ? { initialOpen: true } : {})}
                {...(effectiveSwitcherAccountMode !== undefined
                  ? {
                      accountSelectionMode: effectiveSwitcherAccountMode,
                      onAccountSelectionModeChange: handleAccountSelectionModeChange,
                    }
                  : {})}
                disabledInstanceIds={lockedDisabledInstanceIds}
                selectableUnavailableInstanceIds={selectableUnavailableInstanceIds}
                onSelectAccount={handleSelectAccount}
                onRequestClose={onRequestClose}
              />
            ) : null}
            <ComboboxSearchInput
              ref={searchInputRef}
              placeholder={gt("Search models...")}
              value={searchQuery}
              onChange={(e) => {
                if (!isSearching) setSearchHeight(pickerContentRef.current?.offsetHeight ?? 0);
                setSearchQuery(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) {
                  (e as typeof e & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
                  e.stopPropagation();
                  return;
                }
                if (
                  showSidebar &&
                  !e.altKey &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  ((e.key === "ArrowLeft" && !e.shiftKey && searchQuery.length === 0) ||
                    (e.key === "Tab" && e.shiftKey))
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  const control = familyControl();
                  if (control) control.focus();
                  else focusProviders();
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  onRequestClose?.();
                  return;
                }
                if (
                  props.onFocusEffort &&
                  e.key === "ArrowRight" &&
                  !e.altKey &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  !e.shiftKey &&
                  e.currentTarget.selectionStart === searchQuery.length
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  // The column shows the selected model's effort, so a highlighted model is picked
                  // first; the owning popup then moves focus to that model's levels.
                  const highlighted = highlightedModelKeyRef.current
                    ? resolvePickerItem(highlightedModelKeyRef.current)
                    : null;
                  const pickedNew =
                    highlighted !== null &&
                    highlightedModelKeyRef.current !== activeModelKey &&
                    handleModelSelect(highlighted.slug, highlighted.instanceId) !== null;
                  if (!pickedNew) props.onFocusEffort();
                  return;
                }
                if (e.key === "Enter" && highlightedModelKeyRef.current) {
                  (e as typeof e & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
                  e.preventDefault();
                  e.stopPropagation();
                  const legacyInstanceId = parseModelPickerLegacySectionKey(
                    highlightedModelKeyRef.current,
                  );
                  if (legacyInstanceId) {
                    toggleLegacySection(legacyInstanceId);
                    return;
                  }
                  if (subProviderSectionByKey.has(highlightedModelKeyRef.current)) {
                    toggleSubProviderSection(highlightedModelKeyRef.current);
                    return;
                  }
                  const model = resolvePickerItem(highlightedModelKeyRef.current);
                  if (model) {
                    handleModelSelect(model.slug, model.instanceId, e.shiftKey);
                  }
                  return;
                }
                e.stopPropagation();
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
            />
            {defaultModel ? (
              <button
                type="button"
                className="mx-2 flex min-h-9 shrink-0 items-center gap-2 rounded-md px-2 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => handleModelSelect(defaultModel.slug, defaultModel.instanceId)}
              >
                <span className="shrink-0 text-xs text-muted-foreground">
                  {gt("Default model")}
                </span>
                <span className="truncate">{defaultModel.name}</span>
                {selectedModelKeySet.has(
                  modelPickerModelKey(defaultModel.instanceId, defaultModel.slug),
                ) ? (
                  <CheckIcon className="ml-auto size-4 shrink-0" />
                ) : null}
              </button>
            ) : null}
            <ModelPickerList
              key={family}
              listRef={modelListRef}
              itemKeys={filteredItemKeys}
              activeModelKey={activeModelKey}
              extraData={modelListExtraData}
              renderItem={({ item: modelKey, index }) => {
                if (legacySection?.key === modelKey) {
                  return (
                    <ComboboxItem
                      hideIndicator
                      index={index}
                      value={modelKey}
                      aria-expanded={legacySection.isExpanded}
                      className="group w-full cursor-pointer"
                    >
                      <span className="text-sm leading-snug text-muted-foreground group-hover:text-foreground group-data-highlighted:text-foreground">
                        {legacySection.isExpanded
                          ? gt("Show less", { $context: "collapses the list of older models" })
                          : gt("Show more", { $context: "expands the list of older models" })}
                      </span>
                    </ComboboxItem>
                  );
                }
                const subProviderSection = subProviderSectionByKey.get(modelKey);
                if (subProviderSection) {
                  const unavailable = subProviderSection.unavailableReason !== undefined;
                  return (
                    <ComboboxItem
                      hideIndicator
                      index={index}
                      value={modelKey}
                      disabled={unavailable}
                      aria-expanded={unavailable ? undefined : subProviderSection.isExpanded}
                      className="group w-full cursor-pointer"
                    >
                      <div className="min-w-0 flex-1 text-left">
                        <div className="flex min-w-0 items-center gap-2">
                          <div className="min-w-0 truncate text-sm font-normal leading-snug">
                            {subProviderSection.name}
                          </div>
                          {unavailable ? (
                            <Badge variant="outline" size="sm">
                              {gt("Unavailable", { $context: "backend cannot be used right now" })}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="mt-1 text-xs font-normal leading-snug text-muted-foreground">
                          {subProviderSection.unavailableReason ??
                            gt("{count, plural, one {{count} model} other {{count} models}}", {
                              count: subProviderSection.models.length,
                            })}
                        </div>
                      </div>
                      {unavailable ? null : (
                        <ChevronRightIcon
                          className={cn(
                            "size-4 shrink-0 transition-transform",
                            subProviderSection.isExpanded && "rotate-90",
                          )}
                        />
                      )}
                    </ComboboxItem>
                  );
                }
                const route = channelItems.get(modelKey);
                if (route) {
                  const rate = resolveConsumptionSpeed(route);
                  const selected = visibleModels.includes(route);
                  const routeStatsItem = getTokenMonitorEnabled
                    ? findGetTokenChannelStatsItem(getTokenMonitor.stats, route)
                    : null;
                  return (
                    <ComboboxItem
                      hideIndicator
                      index={index}
                      value={modelKey}
                      disabled={Boolean(getModelDisabledReason?.(route.instanceId, route.slug))}
                      className="cursor-pointer"
                    >
                      <span className="ml-4 flex min-w-0 flex-1 flex-col gap-0.5 border-l border-border pl-2 text-xs">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="flex size-3 shrink-0 items-center text-primary">
                            {selected ? <CheckIcon className="size-3" /> : null}
                          </span>
                          <span className="flex min-w-0 flex-1 items-center gap-1.5">
                            <span className="truncate">
                              {getTokenLabel(route) ?? gt("Default")}
                            </span>
                            {route.isDefaultChannel &&
                            (relay === "botvis" || relay === "gettoken") ? (
                              <span className="shrink-0 rounded border border-border/70 bg-muted/70 px-1 py-0 text-3xs font-medium text-muted-foreground">
                                {gt("Default")}
                              </span>
                            ) : null}
                          </span>
                          {rate ? (
                            <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                              {rate.label}
                            </span>
                          ) : null}
                          {getTokenMonitorEnabled ? (
                            <GetTokenMonitorBadges
                              stats={getTokenMonitor.stats}
                              checkedAtMs={getTokenMonitor.checkedAtMs}
                              item={routeStatsItem}
                              loading={getTokenMonitor.loading}
                              error={getTokenMonitor.error}
                              compact={!widePicker}
                              sparklineWidthClass="w-12"
                            />
                          ) : null}
                        </span>
                        {route.channelDescription ? (
                          <span className="pl-5 text-2xs leading-snug text-muted-foreground whitespace-normal">
                            {route.channelDescription}
                          </span>
                        ) : null}
                      </span>
                    </ComboboxItem>
                  );
                }
                const model = filteredModelByKey.get(modelKey);
                if (!model) {
                  return null;
                }
                const disabledReason =
                  getModelDisabledReason?.(model.instanceId, model.slug) ?? null;
                const modelStatsItem =
                  getTokenMonitorEnabled && !globalSearch && selectedInstanceId !== "favorites"
                    ? findGetTokenChannelStatsItem(getTokenMonitor.stats, model)
                    : null;
                const modelChannelCount = channelsByModel.get(getTokenBaseModel(model))?.length;
                return (
                  <ModelListRow
                    key={modelKey}
                    index={index}
                    slug={model.slug}
                    name={model.name}
                    subProvider={model.subProvider}
                    vendor={model.vendor}
                    rateMultiplier={model.rateMultiplier}
                    rateDescription={model.rateDescription}
                    channelLabel={model.channelLabel}
                    routeLabel={resolveRelayModelRouteLabel({
                      relayKind: relay,
                      model,
                      channelCount: modelChannelCount,
                      defaultLabel: gt("Default"),
                    })}
                    channelCount={modelChannelCount}
                    expanded={getTokenBaseModel(model) === expandedModel}
                    onToggleChannels={() =>
                      setExpandedModel(
                        expandedModel === getTokenBaseModel(model) ? "" : getTokenBaseModel(model),
                      )
                    }
                    monitorSlot={
                      getTokenMonitorEnabled &&
                      !globalSearch &&
                      selectedInstanceId !== "favorites" ? (
                        <GetTokenMonitorBadges
                          stats={getTokenMonitor.stats}
                          checkedAtMs={getTokenMonitor.checkedAtMs}
                          item={modelStatsItem}
                          loading={getTokenMonitor.loading}
                          error={getTokenMonitor.error}
                          compact={!widePicker}
                        />
                      ) : undefined
                    }
                    useVendorIcon={
                      !globalSearch &&
                      selectedInstanceId !== "favorites" &&
                      (selectedGroup?.relayKind !== undefined ||
                        selectedGroup?.isCustomEndpointGroup === true)
                    }
                    executionDriver={
                      !globalSearch &&
                      selectedInstanceId !== "favorites" &&
                      selectedGroup?.relayKind !== undefined
                        ? model.driverKind
                        : undefined
                    }
                    sourceLabel={
                      showCrossAgentSourceLabel ? resolveModelSourceLabel(model) : undefined
                    }
                    instanceId={model.instanceId}
                    driverKind={model.driverKind}
                    providerDisplayName={model.instanceDisplayName}
                    providerAccentColor={model.instanceAccentColor}
                    acpRegistryAgentId={model.acpRegistryAgentId}
                    acpRegistryIconUrl={model.acpRegistryIconUrl}
                    relayProvider={model.relayProvider}
                    isFavorite={favoritesSet.has(providerModelKey(model.instanceId, model.slug))}
                    isSelected={
                      selectedModelKeys !== undefined
                        ? selectedModelKeySet.has(modelKey)
                        : modelKey === activeModelKey
                    }
                    favoriteStarOnHover={selectedInstanceId === "favorites" && !isSearching}
                    showInstanceBadge={
                      (selectedInstanceId === "favorites" || globalSearch) &&
                      badgedInstanceIds.has(model.instanceId)
                    }
                    showNewBadge={model.badge === "new"}
                    unavailable={model.isUnavailable === true}
                    jumpLabel={modelJumpLabelByKey.get(modelKey) ?? null}
                    disabledReason={disabledReason}
                    onToggleFavorite={toggleFavorite}
                  />
                );
              }}
            />
            <ModelPickerProviderNotices
              setupEntries={providerSetupEntries}
              updateRequiredNotices={updateRequiredNotices}
              emptyLabel={
                selectedInstanceId === "favorites" && !isSearching
                  ? gt("No favorites yet")
                  : workspaceModelsScanning
                    ? gt("Searching project models...")
                    : gt("No models found")
              }
              onRequestClose={onRequestClose}
              onOpenProviderSetup={onOpenProviderSetup}
            />
            {props.listFooter}
          </div>
        </Combobox>
      </div>
    </TooltipProvider>
  );
});
