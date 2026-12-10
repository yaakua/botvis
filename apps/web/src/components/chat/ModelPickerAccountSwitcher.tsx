import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import {
  isAutoSwitchableDriver,
  summarizeProviderAccountQuotaWindows,
  type ProviderAccountQuotaSummary,
} from "@t3tools/shared/providerAccountSwitch";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon, RefreshCwIcon, Settings2Icon } from "lucide-react";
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
  resolveProviderPlanBadge,
  resolveProviderSubscriptionExpiry,
} from "../settings/providerAccounts.logic";
import {
  formatAccountSecondaryLabel,
  formatAccountShortLabel,
  formatQuotaWindowTag,
  isModelPickerEntrySelectable,
  resolveAutoSwitchAccountInstance,
  type ModelPickerProviderGroup,
} from "./modelPickerGroups";

function accountStatusDotClass(input: {
  readonly ready: boolean;
  readonly exhausted: boolean;
  readonly status: ProviderInstanceEntry["status"];
}): string {
  if (!input.ready || input.status === "error") return "bg-muted-foreground/45";
  if (input.exhausted || input.status === "warning") return "bg-warning";
  return "bg-emerald-500";
}

function AccountQuotaWindows(props: {
  readonly windows: ReadonlyArray<ProviderAccountQuotaSummary>;
  readonly layout: "inline" | "stacked";
}) {
  const gt = useGT();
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
        const isWarning = window.exhausted || window.remainingPercent <= 15;
        return (
          <span
            key={`${window.windowKind}-${tag}`}
            aria-label={gt("{label}: {remaining}% left", {
              label: window.windowLabel,
              remaining: window.remainingPercent,
            })}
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

export const ModelPickerAccountSwitcher = memo(function ModelPickerAccountSwitcher(props: {
  readonly environmentId: EnvironmentId | null;
  readonly group: ModelPickerProviderGroup;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly disabledInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
  readonly selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
  readonly onSelectAccount: (instanceId: ProviderInstanceId) => void;
  readonly onRequestClose?: (() => void) | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [openGroupKey, setOpenGroupKey] = useState<string | null>(null);
  const isMultiAccount = props.group.entries.length > 1;
  const isOpen = isMultiAccount && openGroupKey === props.group.key;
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
    props.environmentId !== null &&
    isAutoSwitchableDriver(props.group.driverKind);
  const isAutoSelected = supportsAutoSwitch && autoSwitchEnabled;
  const [now, setNow] = useState(() => Date.now());
  const [isRefreshingQuota, setIsRefreshingQuota] = useState(false);
  const refreshingQuotaRef = useRef(false);

  const selectedEntry =
    props.group.entries.find((entry) => entry.instanceId === props.selectedInstanceId) ??
    props.group.representative;
  const selectedLabel = formatAccountShortLabel(selectedEntry, props.group.label);
  const selectedPlanBadge = resolveProviderPlanBadge(
    selectedEntry.snapshot,
    providerInstances[selectedEntry.instanceId],
  );
  const selectedQuotaWindows = summarizeProviderAccountQuotaWindows(selectedEntry.snapshot, now);
  const selectedExhausted = selectedQuotaWindows.some((window) => window.exhausted);
  const selectedReady = isProviderInstancePickerReady(selectedEntry);

  const toggleOpen = () => {
    if (!isMultiAccount) return;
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
    void (async () => {
      try {
        await Promise.all(
          targetEntries.map((entry) =>
            refreshProviders({
              environmentId,
              input: { instanceId: entry.instanceId },
            }),
          ),
        );
      } finally {
        refreshingQuotaRef.current = false;
        setIsRefreshingQuota(false);
        setNow(Date.now());
      }
    })();
  };

  const refreshLabel = isRefreshingQuota ? gt("Refreshing quota…") : gt("Refresh quota");

  const headerContent = (
    <>
      {isAutoSelected ? (
        <Badge variant="secondary" size="sm">
          <RefreshCwIcon aria-hidden="true" className="size-2.5 shrink-0" />
          <T context="short badge indicating automatic account failover is on">Auto</T>
        </Badge>
      ) : null}
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          accountStatusDotClass({
            ready: selectedReady,
            exhausted: selectedExhausted,
            status: selectedEntry.status,
          }),
        )}
      />
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-xs",
          isAutoSelected ? "text-muted-foreground" : "font-medium text-foreground",
        )}
      >
        {selectedLabel}
      </span>
      {selectedPlanBadge ? (
        <Badge variant="secondary" size="sm">
          {selectedPlanBadge}
        </Badge>
      ) : null}
      <AccountQuotaWindows windows={selectedQuotaWindows} layout="inline" />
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
            className="absolute inset-x-1.5 top-[calc(100%+0.25rem)] z-30 overflow-hidden rounded-lg border border-border bg-popover shadow-lg"
          >
            <div className="max-h-56 overflow-y-auto overscroll-contain p-1">
              {supportsAutoSwitch ? (
                <>
                  <button
                    type="button"
                    role="option"
                    aria-selected={isAutoSelected}
                    disabled={!canWriteSettings}
                    data-model-picker-account-option="auto"
                    onClick={() => {
                      if (!canWriteSettings) return;
                      closeMenu();
                      if (!autoSwitchEnabled) {
                        void updateSettings({ autoSwitchProviderAccounts: true });
                      }
                      const bestInstanceId = resolveAutoSwitchAccountInstance(props.group, {
                        currentInstanceId: props.selectedInstanceId,
                        disabledInstanceIds: props.disabledInstanceIds,
                        selectableUnavailableInstanceIds: props.selectableUnavailableInstanceIds,
                        now,
                      });
                      if (bestInstanceId !== props.selectedInstanceId) {
                        props.onSelectAccount(bestInstanceId);
                      }
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/70 focus-visible:bg-accent/70 focus-visible:outline-none",
                      isAutoSelected && "bg-accent/50",
                      !canWriteSettings && "cursor-not-allowed opacity-50 hover:bg-transparent",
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
                const quotaWindows = summarizeProviderAccountQuotaWindows(entry.snapshot, now);
                const weeklyQuotaWindow = quotaWindows.find(
                  (window) => window.windowKind === "weekly",
                );
                const trailingQuotaWindows = weeklyQuotaWindow
                  ? quotaWindows.filter((window) => window !== weeklyQuotaWindow)
                  : quotaWindows;
                const exhausted = quotaWindows.some((window) => window.exhausted);
                const instanceConfig = providerInstances[entry.instanceId];
                const planBadge = resolveProviderPlanBadge(entry.snapshot, instanceConfig);
                const subscriptionExpiry = resolveProviderSubscriptionExpiry(
                  instanceConfig?.subscriptionExpiresAt,
                  now,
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
                      if (isAutoSelected && canWriteSettings) {
                        void updateSettings({ autoSwitchProviderAccounts: false });
                      }
                      props.onSelectAccount(entry.instanceId);
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/70 focus-visible:bg-accent/70 focus-visible:outline-none",
                      isSelected && "bg-accent/50",
                      !selectable && "cursor-not-allowed opacity-50 hover:bg-transparent",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        accountStatusDotClass({
                          ready,
                          exhausted,
                          status: entry.status,
                        }),
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="min-w-0 truncate text-xs font-medium text-foreground">
                          {primaryLabel}
                        </span>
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
                          <Badge
                            variant={
                              subscriptionExpiry.state === "expired"
                                ? "error"
                                : subscriptionExpiry.state === "expiringSoon"
                                  ? "warning"
                                  : "outline"
                            }
                            size="sm"
                          >
                            {subscriptionExpiry.state === "expired"
                              ? gt("Expired {date}", { date: subscriptionExpiry.date })
                              : gt("Expires {date}", { date: subscriptionExpiry.date })}
                          </Badge>
                        ) : null}
                        {entry.isDefault ? (
                          <Badge variant="secondary" size="sm">
                            <T context="badge for the default provider account">Default</T>
                          </Badge>
                        ) : null}
                      </div>
                      {weeklyQuotaWindow || secondaryLabel ? (
                        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
                          {weeklyQuotaWindow ? (
                            <AccountQuotaWindows windows={[weeklyQuotaWindow]} layout="inline" />
                          ) : null}
                          {weeklyQuotaWindow && secondaryLabel ? (
                            <span aria-hidden="true">·</span>
                          ) : null}
                          {secondaryLabel ? (
                            <span className="min-w-0 truncate">{secondaryLabel}</span>
                          ) : null}
                        </div>
                      ) : !ready ? (
                        <div className="truncate text-2xs text-muted-foreground">
                          {entry.snapshot.message?.trim() || gt("Not ready")}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <AccountQuotaWindows windows={trailingQuotaWindows} layout="stacked" />
                      {isSelected ? (
                        <CheckIcon aria-hidden="true" className="size-3.5 text-foreground" />
                      ) : (
                        <span aria-hidden="true" className="size-3.5" />
                      )}
                    </div>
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
                  void navigate({ to: "/settings/providers" });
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
