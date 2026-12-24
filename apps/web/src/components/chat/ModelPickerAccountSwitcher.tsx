import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import {
  isAutoSwitchableDriver,
  summarizeAntigravityQuotaPools,
  summarizeProviderAccountQuotaWindows,
  type ProviderAccountQuotaSummary,
} from "@t3tools/shared/providerAccountSwitch";
import { providerRateLimitUntil, resetCountdown } from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  RefreshCwIcon,
  Settings2Icon,
} from "lucide-react";
import { memo, useRef, useState } from "react";

import {
  useEnvironmentAutoSwitchAccounts,
  useEnvironmentProviderInstances,
  useUpdateEnvironmentSettings,
} from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  findDuplicateCodexHomes,
  formatDuplicateCodexHomeConflictTooltip,
  formatProviderSubscriptionExpiryBadge,
  formatProviderSubscriptionExpiryTitle,
  resolveProviderPlanBadge,
  resolveProviderSubscriptionExpiry,
} from "../settings/providerAccounts.logic";
import {
  formatAccountSecondaryLabel,
  formatAccountShortLabel,
  formatQuotaWindowTag,
  isModelPickerEntrySelectable,
  resolveAutoSwitchAccountInstance,
  type ModelPickerAccountSelectionMode,
  type ModelPickerProviderGroup,
} from "./modelPickerGroups";

type AccountStatusIndicatorState =
  | "ready"
  | "quota_exhausted"
  | "rate_limited"
  | "warning"
  | "error"
  | "not_ready";

interface AccountStatusIndicator {
  readonly state: AccountStatusIndicatorState;
  readonly dotClass: string;
  readonly tooltip: string;
}

function AccountStatusDot(props: { readonly indicator: AccountStatusIndicator }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={props.indicator.tooltip}
            data-account-status={props.indicator.state}
            className="inline-flex size-2.5 shrink-0 items-center justify-center"
          >
            <span
              aria-hidden="true"
              className={cn("size-1.5 rounded-full", props.indicator.dotClass)}
            />
          </span>
        }
      />
      <TooltipPopup side="top" sideOffset={6}>
        {props.indicator.tooltip}
      </TooltipPopup>
    </Tooltip>
  );
}

interface ExhaustedQuotaResetItem {
  readonly key: string;
  readonly tag: string;
  readonly compactReset: string;
  readonly fullResetsIn: string;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function isQuotaWindowExhausted(window: ProviderAccountQuotaSummary): boolean {
  return window.exhausted || window.remainingPercent === 0;
}

function formatCompactDuration(ms: number): string {
  const remaining = Math.max(0, ms);
  const days = Math.floor(remaining / DAY_MS);
  const hours = Math.floor((remaining % DAY_MS) / HOUR_MS);
  const minutes = Math.floor((remaining % HOUR_MS) / MINUTE_MS);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${Math.max(1, minutes)}m`;
}

function formatCompactQuotaReset(window: ProviderAccountQuotaSummary, now: number): string | null {
  if (!window.resetsAt) return null;
  const countdown = resetCountdown(
    {
      id: window.windowKind,
      kind: window.windowKind,
      label: window.windowLabel,
      usedPercent: window.usedPercent,
      resetsAt: window.resetsAt,
    },
    now,
  );
  if (countdown === null) return null;
  if (countdown.kind === "now") return "↻ 0m";
  if (countdown.kind === "momentarily") return "↻ <1m";
  return `↻ ${formatCompactDuration(countdown.ms)}`;
}

function formatQuotaWindowResetsIn(
  window: ProviderAccountQuotaSummary,
  now: number,
  resolve: ReturnType<typeof useMessages>,
): string | null {
  if (!window.resetsAt) return null;
  return formatResetsIn(
    {
      id: window.windowKind,
      kind: window.windowKind,
      label: window.windowLabel,
      usedPercent: window.usedPercent,
      resetsAt: window.resetsAt,
    },
    now,
    resolve,
  );
}

function collectExhaustedWindowResets(
  windows: ReadonlyArray<ProviderAccountQuotaSummary>,
  now: number,
  resolve: ReturnType<typeof useMessages>,
): ReadonlyArray<ExhaustedQuotaResetItem> {
  const items: ExhaustedQuotaResetItem[] = [];
  for (const window of windows) {
    if (!isQuotaWindowExhausted(window)) continue;
    const compactReset = formatCompactQuotaReset(window, now);
    const fullResetsIn = formatQuotaWindowResetsIn(window, now, resolve);
    if (!compactReset || !fullResetsIn) continue;
    const tag = formatQuotaWindowTag(window);
    items.push({
      key: `${window.windowKind}-${tag}`,
      tag,
      compactReset,
      fullResetsIn,
    });
  }
  return items;
}

function QuotaResetHint(props: {
  readonly item: ExhaustedQuotaResetItem;
  readonly label?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-quota-reset-window={props.item.tag}
            aria-label={props.ariaLabel ?? props.item.fullResetsIn}
            className={cn(
              "whitespace-nowrap font-mono text-2xs tabular-nums text-warning/85",
              props.className,
            )}
          >
            {props.label ?? props.item.compactReset}
          </span>
        }
      />
      <TooltipPopup side="top" sideOffset={6}>
        {props.item.fullResetsIn}
      </TooltipPopup>
    </Tooltip>
  );
}

function AccountQuotaWindows(props: {
  readonly windows: ReadonlyArray<ProviderAccountQuotaSummary>;
  readonly layout: "inline" | "stacked";
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  if (props.windows.length === 0) return null;
  return (
    <span
      data-model-picker-quota-windows="true"
      className={cn(
        "flex shrink-0 font-mono text-2xs tabular-nums",
        props.layout === "stacked"
          ? "flex-col items-end justify-center gap-0.5 leading-tight"
          : "items-center gap-1.5",
      )}
    >
      {props.windows.map((window) => {
        const tag = formatQuotaWindowTag(window);
        const isWarning = isQuotaWindowExhausted(window) || window.remainingPercent <= 15;
        const resetsIn = formatQuotaWindowResetsIn(window, props.now, m);
        const ariaLabel = resetsIn
          ? gt("{label}: {remaining}% left, {resetsIn}", {
              label: window.windowLabel,
              remaining: window.remainingPercent,
              resetsIn,
            })
          : gt("{label}: {remaining}% left", {
              label: window.windowLabel,
              remaining: window.remainingPercent,
            });
        return (
          <span
            key={`${window.windowKind}-${tag}`}
            aria-label={ariaLabel}
            className={cn(
              "whitespace-nowrap",
              isWarning ? "font-medium text-warning" : "text-muted-foreground",
            )}
          >
            {`${tag} ${window.remainingPercent}%`}
          </span>
        );
      })}
    </span>
  );
}

const ANTIGRAVITY_POOL_NAMES = { gemini: "Gemini", "3p": "Claude / GPT" };

function AntigravityQuotaRows(props: {
  readonly pools: ReturnType<typeof summarizeAntigravityQuotaPools>;
  readonly now: number;
  readonly header?: boolean;
}) {
  const m = useMessages();
  if (!props.pools.length) return null;
  return (
    <div className="mt-0.5 grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] items-baseline gap-x-2 gap-y-0.5 text-2xs">
      {props.pools.map(({ pool, active, windows }) => (
        <div key={pool} data-quota-pool={pool} className="contents">
          <span
            className={cn(
              "whitespace-nowrap",
              active ? "font-medium text-foreground" : "text-muted-foreground",
            )}
          >
            {ANTIGRAVITY_POOL_NAMES[pool]}
          </span>
          <span className="flex min-w-0 flex-wrap gap-x-1.5 gap-y-0.5">
            {windows.map((window) => {
              const reset = collectExhaustedWindowResets([window], props.now, m)[0];
              return (
                <span key={formatQuotaWindowTag(window)} className="inline-flex items-center gap-1">
                  <AccountQuotaWindows windows={[window]} layout="inline" now={props.now} />
                  {reset ? (
                    <QuotaResetHint
                      item={reset}
                      ariaLabel={props.header ? `${reset.tag}: ${reset.fullResetsIn}` : undefined}
                    />
                  ) : null}
                </span>
              );
            })}
          </span>
        </div>
      ))}
    </div>
  );
}

export const ModelPickerAccountSwitcher = memo(function ModelPickerAccountSwitcher(props: {
  readonly environmentId: EnvironmentId | null;
  readonly group: ModelPickerProviderGroup;
  readonly model?: string | undefined;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly accountSelectionMode?: ModelPickerAccountSelectionMode | undefined;
  readonly disabledInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
  readonly selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
  readonly onSelectAccount: (instanceId: ProviderInstanceId) => void;
  readonly onAccountSelectionModeChange?:
    | ((mode: ModelPickerAccountSelectionMode, instanceId: ProviderInstanceId) => void)
    | undefined;
  readonly onRequestClose?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const [openGroupKey, setOpenGroupKey] = useState<string | null>(null);
  const isMultiAccount = props.group.entries.length > 1;
  const isOpen = isMultiAccount && openGroupKey === props.group.key;
  const isControlledMode = props.accountSelectionMode !== undefined;
  const autoSwitchEnabled = useEnvironmentAutoSwitchAccounts(props.environmentId);
  const providerInstances = useEnvironmentProviderInstances(props.environmentId);
  const updateSettings = useUpdateEnvironmentSettings(props.environmentId);
  const canWriteSettings = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const canRefreshQuota =
    useEnvironmentScope(props.environmentId, AuthOrchestrationReadScope) &&
    props.environmentId !== null;
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const supportsAutoSwitch =
    isMultiAccount &&
    (isControlledMode || props.environmentId !== null) &&
    props.group.relayKind === undefined &&
    props.group.isCustomEndpointGroup !== true &&
    isAutoSwitchableDriver(props.group.driverKind);
  const isAutoSelected =
    supportsAutoSwitch &&
    (isControlledMode ? props.accountSelectionMode === "auto" : autoSwitchEnabled);
  const canToggleAuto = isControlledMode || canWriteSettings;
  const [now, setNow] = useState(() => Date.now());
  const [isRefreshingQuota, setIsRefreshingQuota] = useState(false);
  const refreshingQuotaRef = useRef(false);

  const latestCheckedAtMs = props.group.entries.reduce((latest, entry) => {
    const providerMs = Date.parse(entry.snapshot.checkedAt);
    const usageMs = entry.snapshot.usageLimits
      ? Date.parse(entry.snapshot.usageLimits.checkedAt)
      : Number.NaN;
    return Math.max(
      latest,
      Number.isFinite(providerMs) ? providerMs : 0,
      Number.isFinite(usageMs) ? usageMs : 0,
    );
  }, 0);
  const effectiveNow = Math.max(now, latestCheckedAtMs);

  const resolveAccountStatusIndicator = (input: {
    readonly entry: ProviderInstanceEntry;
    readonly ready: boolean;
    readonly quotaWindows: ReadonlyArray<ProviderAccountQuotaSummary>;
  }): AccountStatusIndicator => {
    if (input.entry.status === "error") {
      return {
        state: "error",
        dotClass: "bg-destructive",
        tooltip: input.entry.snapshot.message?.trim() || gt("Unavailable"),
      };
    }
    if (!input.ready) {
      return {
        state: "not_ready",
        dotClass: "bg-muted-foreground/45",
        tooltip: input.entry.snapshot.message?.trim() || gt("Not ready"),
      };
    }
    const exhaustedWindow = input.quotaWindows.find((window) => window.exhausted);
    if (exhaustedWindow) {
      const windowTag = formatQuotaWindowTag(exhaustedWindow);
      const resetsIn = formatQuotaWindowResetsIn(exhaustedWindow, effectiveNow, m);
      return {
        state: "quota_exhausted",
        dotClass: "bg-warning",
        tooltip: resetsIn
          ? gt("{window} quota exhausted · {resetsIn}", { window: windowTag, resetsIn })
          : gt("{window} quota exhausted", { window: windowTag }),
      };
    }
    const until = providerRateLimitUntil(input.entry.snapshot, effectiveNow, props.model);
    if (until) {
      const resetsIn = formatResetsIn(
        {
          id: "rate_limit",
          kind: "session",
          label: "",
          usedPercent: 100,
          resetsAt: until,
        },
        effectiveNow,
        m,
      );
      return {
        state: "rate_limited",
        dotClass: "bg-warning",
        tooltip: resetsIn
          ? gt("Temporarily rate-limited · {resetsIn}", { resetsIn })
          : gt("Temporarily rate-limited"),
      };
    }
    if (input.entry.status === "warning") {
      return {
        state: "warning",
        dotClass: "bg-warning",
        tooltip: input.entry.snapshot.message?.trim() || gt("Needs attention"),
      };
    }
    return {
      state: "ready",
      dotClass: "bg-emerald-500",
      tooltip: gt("Available"),
    };
  };

  const selectedEntry =
    props.group.entries.find((entry) => entry.instanceId === props.selectedInstanceId) ??
    props.group.representative;
  const hasConfiguredCodexInstance =
    props.group.driverKind === "codex" &&
    Object.values(providerInstances).some((instance) => instance.driver === "codex");
  const duplicateCodexHomes =
    props.group.driverKind === "codex" && hasConfiguredCodexInstance
      ? findDuplicateCodexHomes(providerInstances, {
          includeImplicitDefault: props.group.entries.some(
            (entry) => entry.instanceId === "codex" && entry.enabled,
          ),
          displayNames: Object.fromEntries(
            props.group.entries.map((entry) => [
              entry.instanceId,
              formatAccountShortLabel(entry, props.group.label),
            ]),
          ),
        })
      : null;
  const selectedCodexHomeConflict = duplicateCodexHomes?.get(selectedEntry.instanceId);
  const selectedCodexHomeConflictTooltip = selectedCodexHomeConflict
    ? formatDuplicateCodexHomeConflictTooltip(selectedCodexHomeConflict, m)
    : null;
  const selectedLabel = formatAccountShortLabel(selectedEntry, props.group.label);
  const selectedPlanBadge = resolveProviderPlanBadge(
    selectedEntry.snapshot,
    providerInstances[selectedEntry.instanceId],
  );
  const selectedPools = summarizeAntigravityQuotaPools(
    selectedEntry.snapshot,
    effectiveNow,
    props.model,
  );
  const selectedQuotaWindows = summarizeProviderAccountQuotaWindows(
    selectedEntry.snapshot,
    effectiveNow,
    props.model,
  );
  const selectedReady = isProviderInstancePickerReady(selectedEntry);
  const selectedStatus = resolveAccountStatusIndicator({
    entry: selectedEntry,
    ready: selectedReady,
    quotaWindows: selectedQuotaWindows,
  });

  const toggleOpen = () => {
    if (!isMultiAccount) return;
    setNow(Date.now());
    setOpenGroupKey((current) => (current === props.group.key ? null : props.group.key));
  };

  const closeMenu = () => {
    setOpenGroupKey(null);
  };

  const handleRefreshQuota = () => {
    const environmentId = props.environmentId;
    if (!environmentId || !canRefreshQuota || refreshingQuotaRef.current) return;
    const enabledEntries = props.group.entries.filter((entry) => entry.enabled);
    const targetEntries = enabledEntries.length > 0 ? enabledEntries : props.group.entries;
    if (targetEntries.length === 0) return;

    refreshingQuotaRef.current = true;
    setIsRefreshingQuota(true);
    setNow(Date.now());
    void Promise.all(
      targetEntries.map((entry) =>
        refreshProviders({
          environmentId,
          input: { instanceId: entry.instanceId },
        }),
      ),
    ).finally(() => {
      refreshingQuotaRef.current = false;
      setIsRefreshingQuota(false);
      setNow(Date.now());
    });
  };

  const selectedExhaustedResets = collectExhaustedWindowResets(
    selectedQuotaWindows,
    effectiveNow,
    m,
  );
  const refreshLabel = isRefreshingQuota ? gt("Refreshing quota…") : gt("Refresh quota");

  const headerContent = (
    <>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {isAutoSelected ? (
            <Badge variant="secondary" size="sm">
              <RefreshCwIcon aria-hidden="true" className="size-2.5 shrink-0" />
              <T context="short badge indicating automatic account failover is on">Auto</T>
            </Badge>
          ) : null}
          <AccountStatusDot indicator={selectedStatus} />
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-xs",
              isAutoSelected ? "text-muted-foreground" : "font-medium text-foreground",
            )}
          >
            {selectedLabel}
          </span>
          {selectedStatus.state === "rate_limited" ? (
            <Badge variant="warning" size="sm">
              <T context="short badge indicating an account is temporarily in rate-limit cooldown">
                Cooldown
              </T>
            </Badge>
          ) : null}
          {selectedCodexHomeConflict && selectedCodexHomeConflictTooltip ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Badge
                    variant="warning"
                    size="sm"
                    data-codex-home-conflict="true"
                    aria-label={selectedCodexHomeConflictTooltip}
                  >
                    <AlertTriangleIcon aria-hidden="true" className="size-2.5 shrink-0" />
                    <T context="short warning badge when multiple Codex accounts share the same CODEX_HOME directory">
                      Shared home
                    </T>
                  </Badge>
                }
              />
              <TooltipPopup side="top" sideOffset={6}>
                {selectedCodexHomeConflictTooltip}
              </TooltipPopup>
            </Tooltip>
          ) : null}
          {selectedPlanBadge ? (
            <Badge variant="secondary" size="sm">
              {selectedPlanBadge}
            </Badge>
          ) : null}
          {selectedPools.length === 0 ? (
            <AccountQuotaWindows
              windows={selectedQuotaWindows}
              layout="inline"
              now={effectiveNow}
            />
          ) : null}
        </div>
        {selectedPools.length > 0 ? (
          <AntigravityQuotaRows pools={selectedPools} now={effectiveNow} header />
        ) : selectedExhaustedResets.length > 0 ? (
          <div
            data-model-picker-header-quota-resets="true"
            className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"
          >
            {selectedExhaustedResets.map((item) => (
              <QuotaResetHint
                key={item.key}
                item={item}
                label={`${item.tag} ${item.compactReset}`}
                ariaLabel={`${item.tag}: ${item.fullResetsIn}`}
                className="text-warning/90"
              />
            ))}
          </div>
        ) : null}
      </div>
      {isMultiAccount ? (
        <ChevronDownIcon
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
            isOpen && "rotate-180",
          )}
        />
      ) : null}
    </>
  );

  return (
    <div
      className="relative shrink-0 border-b border-border/70"
      data-model-picker-account-switcher="true"
      onMouseDown={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Escape" && isOpen) {
          event.preventDefault();
          event.stopPropagation();
          closeMenu();
        }
      }}
    >
      <div className="flex items-center">
        {isMultiAccount ? (
          <button
            type="button"
            aria-expanded={isOpen}
            aria-haspopup="listbox"
            aria-label={gt("Switch account for {provider}", { provider: props.group.label })}
            data-model-picker-account-trigger="true"
            data-account-selection-mode={isAutoSelected ? "auto" : "manual"}
            onClick={toggleOpen}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-2.5 py-2 text-left transition-colors hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:outline-none"
          >
            {headerContent}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-1.5 px-2.5 py-2 text-left">
            {headerContent}
          </div>
        )}
        {canRefreshQuota ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  disabled={isRefreshingQuota}
                  aria-busy={isRefreshingQuota}
                  aria-label={refreshLabel}
                  data-model-picker-quota-refresh="true"
                  onClick={(event) => {
                    event.stopPropagation();
                    handleRefreshQuota();
                  }}
                  className="mr-1.5 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:bg-foreground/10 focus-visible:text-foreground focus-visible:outline-none disabled:cursor-wait disabled:opacity-60"
                >
                  <RefreshCwIcon
                    aria-hidden="true"
                    className={cn("size-3", isRefreshingQuota && "animate-spin")}
                  />
                </button>
              }
            />
            <TooltipPopup side="top" sideOffset={6}>
              {refreshLabel}
            </TooltipPopup>
          </Tooltip>
        ) : null}
      </div>

      {isOpen ? (
        <>
          <div aria-hidden="true" className="fixed inset-0 z-20" onClick={closeMenu} />
          <div
            role="listbox"
            aria-label={gt("Accounts for {provider}", { provider: props.group.label })}
            data-model-picker-option-menu="true"
            className="absolute inset-x-1 top-[calc(100%+0.25rem)] z-30 overflow-hidden rounded-lg border border-border bg-popover shadow-lg"
          >
            <div className="max-h-56 overflow-y-auto overscroll-contain p-1">
              {supportsAutoSwitch ? (
                <>
                  <button
                    type="button"
                    role="option"
                    aria-selected={isAutoSelected}
                    disabled={!canToggleAuto}
                    data-model-picker-account-option="auto"
                    onClick={() => {
                      if (!canToggleAuto) return;
                      closeMenu();
                      const bestInstanceId = resolveAutoSwitchAccountInstance(props.group, {
                        currentInstanceId: props.selectedInstanceId,
                        model: props.model,
                        disabledInstanceIds: props.disabledInstanceIds,
                        selectableUnavailableInstanceIds: props.selectableUnavailableInstanceIds,
                        now: effectiveNow,
                      });
                      if (isControlledMode) {
                        props.onAccountSelectionModeChange?.("auto", bestInstanceId);
                        return;
                      }
                      if (!autoSwitchEnabled) {
                        void updateSettings({ autoSwitchProviderAccounts: true });
                      }
                      if (bestInstanceId !== props.selectedInstanceId) {
                        props.onSelectAccount(bestInstanceId);
                      }
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-accent/70 focus-visible:bg-accent/70 focus-visible:outline-none",
                      isAutoSelected && "bg-accent/50",
                      !canToggleAuto && "cursor-not-allowed opacity-50 hover:bg-transparent",
                    )}
                  >
                    <RefreshCwIcon
                      aria-hidden="true"
                      className="size-3 shrink-0 text-muted-foreground"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-foreground">
                        <T>Auto-switch account</T>
                      </div>
                      <div className="truncate text-2xs text-muted-foreground">
                        <T>Switch to another account when limited</T>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center">
                      {isAutoSelected ? (
                        <CheckIcon aria-hidden="true" className="size-3.5 text-foreground" />
                      ) : (
                        <span aria-hidden="true" className="size-3.5" />
                      )}
                    </div>
                  </button>
                  <div aria-hidden="true" className="my-1 border-t border-border/70" />
                </>
              ) : null}

              {props.group.entries.map((entry) => {
                const isAccountActive = entry.instanceId === props.selectedInstanceId;
                const isSelected = !isAutoSelected && isAccountActive;
                const ready = isProviderInstancePickerReady(entry);
                const selectable = isModelPickerEntrySelectable(
                  entry,
                  props.disabledInstanceIds,
                  props.selectableUnavailableInstanceIds,
                );
                const pools = summarizeAntigravityQuotaPools(
                  entry.snapshot,
                  effectiveNow,
                  props.model,
                );
                const activeWindows = summarizeProviderAccountQuotaWindows(
                  entry.snapshot,
                  effectiveNow,
                  props.model,
                );
                const quotaWindows = pools.length > 0 ? [] : activeWindows;
                const weeklyQuotaWindow = quotaWindows.find(
                  (window) => window.windowKind === "weekly",
                );
                const trailingQuotaWindows = weeklyQuotaWindow
                  ? quotaWindows.filter((window) => window !== weeklyQuotaWindow)
                  : quotaWindows;
                const weeklyExhaustedReset =
                  weeklyQuotaWindow && isQuotaWindowExhausted(weeklyQuotaWindow)
                    ? (collectExhaustedWindowResets([weeklyQuotaWindow], effectiveNow, m)[0] ??
                      null)
                    : null;
                const trailingExhaustedResets = collectExhaustedWindowResets(
                  trailingQuotaWindows,
                  effectiveNow,
                  m,
                );
                const statusIndicator = resolveAccountStatusIndicator({
                  entry,
                  ready,
                  quotaWindows: activeWindows,
                });
                const instanceConfig = providerInstances[entry.instanceId];
                const planBadge = resolveProviderPlanBadge(entry.snapshot, instanceConfig);
                const codexHomeConflict = duplicateCodexHomes?.get(entry.instanceId);
                const codexHomeConflictTooltip = codexHomeConflict
                  ? formatDuplicateCodexHomeConflictTooltip(codexHomeConflict, m)
                  : null;
                const subscriptionExpiry = resolveProviderSubscriptionExpiry(
                  instanceConfig?.subscriptionExpiresAt,
                  effectiveNow,
                );
                const primaryLabel = formatAccountShortLabel(entry, props.group.label);
                const secondaryLabel = formatAccountSecondaryLabel(entry, primaryLabel);

                return (
                  <button
                    key={entry.instanceId}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={!selectable}
                    data-model-picker-account-option={entry.instanceId}
                    onClick={() => {
                      if (!selectable) return;
                      closeMenu();
                      if (isControlledMode) {
                        props.onAccountSelectionModeChange?.("manual", entry.instanceId);
                        return;
                      }
                      props.onSelectAccount(entry.instanceId);
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-accent/70 focus-visible:bg-accent/70 focus-visible:outline-none",
                      isSelected && "bg-accent/50",
                      !selectable && "cursor-not-allowed opacity-50 hover:bg-transparent",
                    )}
                  >
                    <AccountStatusDot indicator={statusIndicator} />
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <div className="flex min-w-0 flex-1 items-center gap-1">
                          <span className="min-w-0 truncate text-xs font-medium text-foreground">
                            {primaryLabel}
                          </span>
                          {statusIndicator.state === "rate_limited" ? (
                            <Badge variant="warning" size="sm">
                              <T context="short badge indicating an account is temporarily in rate-limit cooldown">
                                Cooldown
                              </T>
                            </Badge>
                          ) : null}
                          {codexHomeConflict && codexHomeConflictTooltip ? (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <Badge
                                    variant="warning"
                                    size="sm"
                                    data-codex-home-conflict="true"
                                    aria-label={codexHomeConflictTooltip}
                                  >
                                    <AlertTriangleIcon
                                      aria-hidden="true"
                                      className="size-2.5 shrink-0"
                                    />
                                    <T context="short warning badge when multiple Codex accounts share the same CODEX_HOME directory">
                                      Shared home
                                    </T>
                                  </Badge>
                                }
                              />
                              <TooltipPopup side="top" sideOffset={6}>
                                {codexHomeConflictTooltip}
                              </TooltipPopup>
                            </Tooltip>
                          ) : null}
                          {isAutoSelected && isAccountActive ? (
                            <Badge variant="outline" size="sm">
                              <T context="badge indicating the account currently active under automatic switching">
                                Active
                              </T>
                            </Badge>
                          ) : null}
                          {planBadge ? (
                            <Badge variant="secondary" size="sm">
                              {planBadge}
                            </Badge>
                          ) : null}
                          {subscriptionExpiry ? (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <Badge
                                    variant={
                                      subscriptionExpiry.state === "expired"
                                        ? "error"
                                        : subscriptionExpiry.state === "expiringSoon"
                                          ? "warning"
                                          : "outline"
                                    }
                                    size="sm"
                                    aria-label={formatProviderSubscriptionExpiryTitle(
                                      subscriptionExpiry,
                                      m,
                                    )}
                                  >
                                    {formatProviderSubscriptionExpiryBadge(subscriptionExpiry, m)}
                                  </Badge>
                                }
                              />
                              <TooltipPopup side="top" sideOffset={6}>
                                {formatProviderSubscriptionExpiryTitle(subscriptionExpiry, m)}
                              </TooltipPopup>
                            </Tooltip>
                          ) : null}
                          {entry.isDefault ? (
                            <Badge variant="secondary" size="sm">
                              <T context="badge for the default provider account">Default</T>
                            </Badge>
                          ) : null}
                        </div>
                        <AccountQuotaWindows
                          windows={trailingQuotaWindows}
                          layout="inline"
                          now={effectiveNow}
                        />
                      </div>
                      <AntigravityQuotaRows pools={pools} now={effectiveNow} />
                      {weeklyQuotaWindow || trailingExhaustedResets.length > 0 || secondaryLabel ? (
                        <div className="mt-0.5 flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-2xs text-muted-foreground">
                          {weeklyQuotaWindow || secondaryLabel ? (
                            <div className="flex min-w-0 items-center gap-1.5">
                              {weeklyQuotaWindow ? (
                                <AccountQuotaWindows
                                  windows={[weeklyQuotaWindow]}
                                  layout="inline"
                                  now={effectiveNow}
                                />
                              ) : null}
                              {weeklyQuotaWindow && weeklyExhaustedReset ? (
                                <QuotaResetHint item={weeklyExhaustedReset} />
                              ) : null}
                              {weeklyQuotaWindow && secondaryLabel ? (
                                <span aria-hidden="true">·</span>
                              ) : null}
                              {secondaryLabel ? (
                                <span className="min-w-0 truncate">{secondaryLabel}</span>
                              ) : null}
                            </div>
                          ) : null}
                          {trailingExhaustedResets.length > 0 ? (
                            <div className="ml-auto flex shrink-0 items-center gap-1.5">
                              {trailingExhaustedResets.map((item) => (
                                <QuotaResetHint
                                  key={item.key}
                                  item={item}
                                  label={
                                    trailingExhaustedResets.length > 1
                                      ? `${item.tag} ${item.compactReset}`
                                      : item.compactReset
                                  }
                                />
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : !ready ? (
                        <div className="mt-0.5 truncate text-2xs text-muted-foreground">
                          {entry.snapshot.message?.trim() || gt("Not ready")}
                        </div>
                      ) : null}
                    </div>
                    {!isAutoSelected ? (
                      <div className="flex shrink-0 items-center">
                        {isSelected ? (
                          <CheckIcon aria-hidden="true" className="size-3.5 text-foreground" />
                        ) : (
                          <span aria-hidden="true" className="size-3.5" />
                        )}
                      </div>
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-1 border-t border-border/70 p-1">
              <button
                type="button"
                onClick={() => {
                  closeMenu();
                  props.onRequestClose?.();
                  void navigate({
                    to: "/settings/providers",
                    search: {
                      ...(props.environmentId ? { environmentId: props.environmentId } : {}),
                      driver: props.group.driverKind,
                    },
                  });
                }}
                className="flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground"
              >
                <Settings2Icon aria-hidden="true" className="size-3.5 shrink-0" />
                <span>
                  <T>Manage accounts</T>
                </span>
              </button>
              {canRefreshQuota ? (
                <button
                  type="button"
                  disabled={isRefreshingQuota}
                  aria-busy={isRefreshingQuota}
                  data-model-picker-menu-quota-refresh="true"
                  onClick={(event) => {
                    event.stopPropagation();
                    handleRefreshQuota();
                  }}
                  className="flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground disabled:cursor-wait disabled:opacity-60"
                >
                  <RefreshCwIcon
                    aria-hidden="true"
                    className={cn("size-3 shrink-0", isRefreshingQuota && "animate-spin")}
                  />
                  <span>{refreshLabel}</span>
                </button>
              ) : null}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
});
