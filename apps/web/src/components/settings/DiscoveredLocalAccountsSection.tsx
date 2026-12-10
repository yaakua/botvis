import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  type DiscoveredLocalProviderAccount,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import {
  ChevronRightIcon,
  FolderSearchIcon,
  GlobeIcon,
  KeyRoundIcon,
  MailIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { T, useGT, Var } from "gt-react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { m as resolveMessage } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { toastManager } from "../ui/toast";
import { groupProviderAccountEntries } from "./providerAccounts.logic";
import { providerClients } from "./providerDriverMeta";
import { SettingsGroup } from "./SettingsGroup";

export function discoveredLocalAccountKey(
  account: Pick<DiscoveredLocalProviderAccount, "driver" | "homePath">,
): string {
  return `${account.driver}\0${account.homePath}`;
}

export function computeInitialSelectedLocalAccountKeys(
  discovered: ReadonlyArray<DiscoveredLocalProviderAccount>,
  mode: "all-unique" | "single-only" = "all-unique",
): ReadonlySet<string> {
  if (mode === "single-only") {
    const byDriver = new Map<
      ProviderDriverKind,
      { hasConfigured: boolean; ready: DiscoveredLocalProviderAccount[] }
    >();
    for (const account of discovered) {
      let bucket = byDriver.get(account.driver);
      if (!bucket) {
        bucket = { hasConfigured: false, ready: [] };
        byDriver.set(account.driver, bucket);
      }
      if (account.alreadyConfigured) {
        bucket.hasConfigured = true;
      } else {
        bucket.ready.push(account);
      }
    }
    const initialSelected = new Set<string>();
    for (const bucket of byDriver.values()) {
      if (bucket.hasConfigured) continue;
      if (bucket.ready.length === 1) {
        initialSelected.add(discoveredLocalAccountKey(bucket.ready[0]!));
        continue;
      }
      const defaultHomeAccounts = bucket.ready.filter((account) => account.isDefaultHome);
      if (defaultHomeAccounts.length === 1) {
        initialSelected.add(discoveredLocalAccountKey(defaultHomeAccounts[0]!));
      }
    }
    return initialSelected;
  }

  const seenEmails = new Set<string>();
  const initialSelected = new Set<string>();
  for (const account of discovered) {
    if (account.alreadyConfigured) {
      if (account.accountEmail) {
        seenEmails.add(`${account.driver}\0${account.accountEmail.toLowerCase()}`);
      }
      continue;
    }
    const emailKey = account.accountEmail
      ? `${account.driver}\0${account.accountEmail.toLowerCase()}`
      : undefined;
    if (emailKey && seenEmails.has(emailKey)) continue;
    if (emailKey) seenEmails.add(emailKey);
    initialSelected.add(discoveredLocalAccountKey(account));
  }
  return initialSelected;
}

export function sortDiscoveredLocalAccounts(
  accounts: ReadonlyArray<DiscoveredLocalProviderAccount>,
): ReadonlyArray<DiscoveredLocalProviderAccount> {
  return [...accounts].sort(
    (left, right) => Number(left.alreadyConfigured) - Number(right.alreadyConfigured),
  );
}

function formatAuthKind(
  authKind: string | undefined,
  plan: string | undefined,
  gt: ReturnType<typeof useGT>,
): string | null {
  if (!authKind) return null;
  const base =
    authKind === "chatgpt"
      ? "ChatGPT"
      : authKind === "apiKey"
        ? gt("API key")
        : authKind === "oauth-personal"
          ? "Google"
          : authKind === "oauth-business"
            ? gt("Enterprise")
            : authKind === "oauth"
              ? "OAuth"
              : authKind;
  return plan ? `${base} · ${plan}` : base;
}

export interface DiscoveredLocalAccountAdded {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
}

export function useDiscoveredLocalAccounts({
  environmentId,
  open,
  allowedDrivers,
  rescanSignal = 0,
  autoSelectMode = "all-unique",
  onAdded,
}: {
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly allowedDrivers: ReadonlySet<ProviderDriverKind>;
  readonly rescanSignal?: number;
  readonly autoSelectMode?: "all-unique" | "single-only";
  readonly onAdded?: (added: ReadonlyArray<DiscoveredLocalAccountAdded>) => void;
}) {
  const gt = useGT();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const discover = useAtomCommand(serverEnvironment.discoverLocalProviderAccounts, {
    reportFailure: false,
  });
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);

  const [accounts, setAccounts] = useState<ReadonlyArray<DiscoveredLocalProviderAccount>>([]);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [scanRevision, setScanRevision] = useState(0);
  const [completedScanKey, setCompletedScanKey] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const currentScanKey = `${environmentId}:${scanRevision}:${rescanSignal}`;
  const isScanning = open && canManageProviders && completedScanKey !== currentScanKey;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches host-side local provider accounts over RPC when opened or rescanned
  useEffect(() => {
    if (!open || !canManageProviders) return;
    let cancelled = false;
    const scanKey = `${environmentId}:${scanRevision}:${rescanSignal}`;
    void Promise.resolve(discover({ environmentId, input: {} })).then((result) => {
      if (cancelled) return;
      setCompletedScanKey(scanKey);
      if (result?._tag !== "Success") return;
      const discovered = result.value.accounts;
      setAccounts(discovered);
      setSelectedKeys(computeInitialSelectedLocalAccountKeys(discovered, autoSelectMode));
    });
    return () => {
      cancelled = true;
    };
  }, [
    open,
    environmentId,
    canManageProviders,
    scanRevision,
    rescanSignal,
    discover,
    autoSelectMode,
  ]);

  const triggerRescan = () => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    setScanRevision((value) => value + 1);
  };

  const allowedAccounts = accounts.filter((account) => allowedDrivers.has(account.driver));

  const toggleAccount = (account: DiscoveredLocalProviderAccount, checked: boolean) => {
    const key = discoveredLocalAccountKey(account);
    setSelectedKeys((previous) => {
      const next = new Set(previous);
      if (checked) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  };

  const toggleSelectAll = (selectableAccounts: ReadonlyArray<DiscoveredLocalProviderAccount>) => {
    const selectedCount = selectableAccounts.filter((account) =>
      selectedKeys.has(discoveredLocalAccountKey(account)),
    ).length;
    const allSelected =
      selectableAccounts.length > 0 && selectedCount === selectableAccounts.length;
    setSelectedKeys((previous) => {
      const next = new Set(previous);
      for (const account of selectableAccounts) {
        if (allSelected) next.delete(discoveredLocalAccountKey(account));
        else next.add(discoveredLocalAccountKey(account));
      }
      return next;
    });
  };

  const addAccounts = async (accountsToAdd: ReadonlyArray<DiscoveredLocalProviderAccount>) => {
    if (
      isAdding ||
      accountsToAdd.length === 0 ||
      !readEnvironmentScope(environmentId, AuthProvidersManageScope)
    ) {
      return;
    }
    setIsAdding(true);
    const added: Array<DiscoveredLocalAccountAdded> = [];
    let firstError: string | null = null;

    for (const account of accountsToAdd) {
      const result = await persistProviderInstance({
        operation: "create",
        instanceId: account.suggestedInstanceId,
        instance: account.instanceConfig,
      });
      if (result._tag === "Success") {
        added.push({ instanceId: account.suggestedInstanceId, driver: account.driver });
      } else if (firstError === null) {
        const error = squashAtomCommandFailure(result);
        firstError =
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt("The settings update failed.");
      }
    }

    setIsAdding(false);
    if (added.length > 0) {
      toastManager.add({
        type: "success",
        title: gt("Local accounts added"),
        description: gt("Added {count} detected account(s) without manual sign-in.", {
          count: added.length,
        }),
      });
      onAdded?.(added);
      triggerRescan();
    }
    if (firstError !== null) {
      toastManager.add({
        type: "error",
        title: gt("Some accounts could not be added"),
        description: firstError,
      });
      triggerRescan();
    }
  };

  return {
    canManageProviders,
    allowedAccounts,
    selectedKeys,
    isScanning,
    isAdding,
    triggerRescan,
    toggleAccount,
    toggleSelectAll,
    addAccounts,
  };
}

export function DiscoveredLocalAccountRow({
  account,
  checked,
  disabled,
  variant = "card",
  onCheckedChange,
}: {
  readonly account: DiscoveredLocalProviderAccount;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly variant?: "card" | "page";
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const gt = useGT();
  const authBadge = formatAuthKind(account.authKind, account.plan, gt);
  const driverLabel = providerClients.get(account.driver)?.label ?? String(account.driver);
  return (
    <label
      className={cn(
        "flex min-w-0 cursor-pointer items-center gap-3 text-left transition-colors has-data-disabled:cursor-default has-data-disabled:opacity-65",
        variant === "page"
          ? "px-3 py-3 hover:bg-muted/25 sm:px-4"
          : "rounded-md border border-border/60 bg-background/80 px-2.5 py-2 hover:bg-background",
      )}
    >
      <Checkbox
        checked={checked}
        disabled={disabled}
        onCheckedChange={(nextChecked) => onCheckedChange(nextChecked === true)}
      />
      <ProviderInstanceIcon
        driverKind={account.driver}
        displayName={driverLabel}
        iconClassName={variant === "page" ? "size-4" : "size-3.5"}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={cn(
              "truncate font-medium text-foreground",
              variant === "page" ? "text-sm" : "text-xs",
            )}
          >
            {account.suggestedLabel}
          </span>
          {account.source ? (
            <Badge variant="secondary" size="sm">
              {account.source}
            </Badge>
          ) : null}
          {authBadge ? (
            <Badge variant="outline" size="sm">
              {authBadge}
            </Badge>
          ) : null}
        </div>
        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs text-muted-foreground">
          <span className="max-w-full truncate font-mono">{account.displayPath}</span>
          {account.accountEmail ? (
            <span className="inline-flex max-w-full min-w-0 items-center gap-1">
              <MailIcon aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{account.accountEmail}</span>
            </span>
          ) : null}
          {account.apiBaseUrl ? (
            <span className="inline-flex max-w-full min-w-0 items-center gap-1 font-mono">
              <GlobeIcon aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{account.apiBaseUrl}</span>
            </span>
          ) : null}
          {account.maskedCredential ? (
            <span className="inline-flex shrink-0 items-center gap-1 font-mono">
              <KeyRoundIcon aria-hidden className="size-3 shrink-0" />
              <span>{account.maskedCredential}</span>
            </span>
          ) : null}
        </div>
      </div>
      {account.alreadyConfigured ? (
        <Badge variant="secondary" size="sm">
          <T>Added</T>
        </Badge>
      ) : null}
    </label>
  );
}

interface DiscoveredLocalAccountsSectionProps {
  readonly environmentId: EnvironmentId;
  readonly selectedDriver?: ProviderDriverKind | undefined;
  readonly open: boolean;
  readonly allowedDrivers: ReadonlySet<ProviderDriverKind>;
  readonly variant?: "card" | "banner" | "page";
  readonly defaultShowAll?: boolean;
  readonly hideWhenNoNew?: boolean;
  readonly showEmptyState?: boolean;
  readonly rescanSignal?: number;
  readonly className?: string;
  readonly onOpenImportPage?: () => void;
  readonly onAdded?: (
    added: ReadonlyArray<{
      readonly instanceId: ProviderInstanceId;
      readonly driver: ProviderDriverKind;
    }>,
  ) => void;
  readonly onClose?: () => void;
  readonly onVisibilityChange?: (visible: boolean) => void;
}

export function DiscoveredLocalAccountsSection({
  environmentId,
  selectedDriver,
  open,
  allowedDrivers,
  variant = "card",
  defaultShowAll = false,
  hideWhenNoNew = false,
  showEmptyState = false,
  rescanSignal = 0,
  className,
  onOpenImportPage,
  onAdded,
  onClose,
  onVisibilityChange,
}: DiscoveredLocalAccountsSectionProps) {
  const gt = useGT();
  const {
    canManageProviders,
    allowedAccounts,
    selectedKeys,
    isScanning,
    isAdding,
    triggerRescan,
    toggleAccount,
    toggleSelectAll,
    addAccounts,
  } = useDiscoveredLocalAccounts({
    environmentId,
    open,
    allowedDrivers,
    rescanSignal,
    autoSelectMode: "all-unique",
    ...(onAdded ? { onAdded } : {}),
  });

  const [showAllProviders, setShowAllProviders] = useState(
    defaultShowAll || selectedDriver === undefined,
  );
  const [pageDriverFilter, setPageDriverFilter] = useState<ProviderDriverKind | null>(
    defaultShowAll ? null : (selectedDriver ?? null),
  );

  const driverAccounts =
    selectedDriver !== undefined
      ? allowedAccounts.filter((account) => account.driver === selectedDriver)
      : [];
  const newAccounts = allowedAccounts.filter((account) => !account.alreadyConfigured);
  const totalNewCount = newAccounts.length;
  const effectivePageFilter =
    pageDriverFilter !== null &&
    allowedAccounts.some((account) => account.driver === pageDriverFilter)
      ? pageDriverFilter
      : null;
  const visibleAccounts =
    variant === "page"
      ? effectivePageFilter === null
        ? allowedAccounts
        : allowedAccounts.filter((account) => account.driver === effectivePageFilter)
      : showAllProviders || driverAccounts.length === 0
        ? allowedAccounts
        : driverAccounts;
  const selectableVisibleAccounts = visibleAccounts.filter((account) => !account.alreadyConfigured);
  const selectedVisibleAccounts = selectableVisibleAccounts.filter((account) =>
    selectedKeys.has(discoveredLocalAccountKey(account)),
  );

  const isVisible =
    open &&
    canManageProviders &&
    !(hideWhenNoNew && !showEmptyState && (isScanning || totalNewCount === 0)) &&
    !(!isScanning && allowedAccounts.length === 0 && !showEmptyState);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- informs parent whether the banner rendered so duplicate scan actions stay hidden
  useEffect(() => {
    onVisibilityChange?.(isVisible);
  }, [isVisible, onVisibilityChange]);

  if (!isVisible) {
    return null;
  }

  const toggleSelectAllVisible = () => toggleSelectAll(selectableVisibleAccounts);
  const handleAddSelected = () => addAccounts(selectedVisibleAccounts);

  const renderAccountRow = (account: DiscoveredLocalProviderAccount) => {
    const key = discoveredLocalAccountKey(account);
    const checked = !account.alreadyConfigured && selectedKeys.has(key);
    return (
      <DiscoveredLocalAccountRow
        key={key}
        account={account}
        checked={checked}
        disabled={account.alreadyConfigured || isAdding}
        variant={variant === "page" ? "page" : "card"}
        onCheckedChange={(nextChecked) => toggleAccount(account, nextChecked)}
      />
    );
  };

  if (variant === "banner") {
    const newByDriver = groupProviderAccountEntries(newAccounts);
    const driverBreakdown = newByDriver
      .map(
        (group) =>
          `${providerClients.get(group.driver)?.label ?? String(group.driver)} ${group.items.length}`,
      )
      .join(" · ");

    return (
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/30 px-3.5 py-3 sm:px-4",
          className,
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <FolderSearchIcon aria-hidden className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-foreground">
                <T>Detected local accounts</T>
              </span>
              {totalNewCount > 0 ? (
                <Badge variant="info" size="sm">
                  {gt("{count} ready", { count: totalNewCount })}
                </Badge>
              ) : null}
            </div>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">
              {driverBreakdown
                ? gt("{summary} · Reuse existing local sign-ins without logging in again.", {
                    summary: driverBreakdown,
                  })
                : gt("Reuses existing local sign-ins without logging in again.")}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt("Rescan")}
            disabled={isScanning}
            onClick={triggerRescan}
          >
            <RefreshCwIcon aria-hidden className={cn(isScanning && "animate-spin")} />
          </Button>
          {onOpenImportPage ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={isScanning}
              onClick={onOpenImportPage}
            >
              <T>Review & import</T>
              <ChevronRightIcon aria-hidden className="size-3.5" />
            </Button>
          ) : null}
          {onClose ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt("Dismiss detected local accounts")}
              onClick={onClose}
            >
              <XIcon aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  if (variant === "page") {
    const groupedAll = groupProviderAccountEntries(allowedAccounts);
    const groupedVisible = groupProviderAccountEntries(visibleAccounts);
    const allVisibleSelected =
      selectableVisibleAccounts.length > 0 &&
      selectedVisibleAccounts.length === selectableVisibleAccounts.length;

    return (
      <div className={cn("space-y-4", className)}>
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground tabular-nums">
              {isScanning
                ? gt("Scanning local accounts…")
                : gt(
                    "{count, plural, one {{count} local account found} other {{count} local accounts found}}",
                    { count: allowedAccounts.length },
                  )}
            </span>
            {!isScanning && totalNewCount > 0 ? (
              <Badge variant="info" size="sm">
                {gt("{count} ready", { count: totalNewCount })}
              </Badge>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            {selectableVisibleAccounts.length > 0 ? (
              <Button
                type="button"
                variant="ghost-muted"
                size="xs"
                disabled={isScanning || isAdding}
                onClick={toggleSelectAllVisible}
              >
                {allVisibleSelected ? gt("Clear selection") : gt("Select all ready")}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={isScanning || isAdding}
              onClick={triggerRescan}
            >
              <RefreshCwIcon aria-hidden className={cn(isScanning && "animate-spin")} />
              {isScanning ? gt("Scanning…") : gt("Rescan")}
            </Button>
          </div>
        </div>

        {groupedAll.length > 1 ? (
          <div className="flex flex-wrap gap-1.5 px-1">
            <Badge
              render={
                <button
                  type="button"
                  onClick={() => setPageDriverFilter(null)}
                  aria-pressed={effectivePageFilter === null}
                />
              }
              variant={effectivePageFilter === null ? "default" : "secondary"}
              size="sm"
            >
              {gt("All ({count})", { count: allowedAccounts.length })}
            </Badge>
            {groupedAll.map((group) => {
              const label = providerClients.get(group.driver)?.label ?? String(group.driver);
              const active = effectivePageFilter === group.driver;
              return (
                <Badge
                  key={group.driver}
                  render={
                    <button
                      type="button"
                      onClick={() => setPageDriverFilter(active ? null : group.driver)}
                      aria-pressed={active}
                    />
                  }
                  variant={active ? "default" : "secondary"}
                  size="sm"
                >
                  {label} ({group.items.length})
                </Badge>
              );
            })}
          </div>
        ) : null}

        {groupedVisible.length > 0 ? (
          <div className="space-y-4">
            {groupedVisible.map((group) => {
              const groupLabel = providerClients.get(group.driver)?.label ?? String(group.driver);
              return (
                <SettingsGroup key={group.driver} divided={false} className="overflow-hidden">
                  <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/35 px-3 py-2 sm:px-4">
                    <span className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
                      <ProviderInstanceIcon
                        driverKind={group.driver}
                        displayName={groupLabel}
                        className="size-3.5 shrink-0"
                      />
                      <span className="truncate">{groupLabel}</span>
                      <span className="text-2xs tabular-nums text-muted-foreground/75">
                        {group.items.length}
                      </span>
                    </span>
                  </div>
                  <div className="divide-y divide-border/50">
                    {group.items.map(renderAccountRow)}
                  </div>
                </SettingsGroup>
              );
            })}
          </div>
        ) : !isScanning ? (
          <SettingsGroup divided={false}>
            <div className="px-4 py-8 text-center text-sm text-muted-foreground">
              <T>No additional local accounts were found on this device.</T>
            </div>
          </SettingsGroup>
        ) : null}

        {selectableVisibleAccounts.length > 0 ? (
          <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/80 bg-background/95 px-4 py-3 shadow-sm backdrop-blur-sm">
            <span className="text-xs text-muted-foreground">
              <T>Reuses existing local sign-ins without logging in again.</T>
            </span>
            <Button
              type="button"
              size="sm"
              disabled={isAdding || selectedVisibleAccounts.length === 0 || !canManageProviders}
              onClick={() => void handleAddSelected()}
            >
              {isAdding ? (
                gt("Adding…")
              ) : (
                <T>
                  Add selected (<Var>{selectedVisibleAccounts.length}</Var>)
                </T>
              )}
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className={cn("mt-3 rounded-lg border border-border/70 bg-muted/30 p-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FolderSearchIcon aria-hidden className="size-3.5 text-primary" />
          <span className="text-xs font-medium text-foreground">
            <T>Detected local accounts</T>
          </span>
          {totalNewCount > 0 ? (
            <Badge variant="info" size="sm">
              {gt("{count} ready", { count: totalNewCount })}
            </Badge>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          {selectedDriver !== undefined &&
          driverAccounts.length > 0 &&
          allowedAccounts.length > driverAccounts.length ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="xs"
              disabled={isScanning || isAdding}
              onClick={() => setShowAllProviders((value) => !value)}
            >
              {showAllProviders
                ? gt("Selected provider only")
                : gt("Show all ({count})", { count: allowedAccounts.length })}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"
            disabled={isScanning || isAdding}
            onClick={triggerRescan}
          >
            <RefreshCwIcon aria-hidden />
            {isScanning ? gt("Scanning…") : gt("Rescan")}
          </Button>
          {onClose ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt("Dismiss detected local accounts")}
              disabled={isAdding}
              onClick={onClose}
            >
              <XIcon aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>

      {visibleAccounts.length > 0 ? (
        <div className="mt-2.5 grid max-h-48 min-w-0 gap-1.5 overflow-x-hidden overflow-y-auto pr-0.5">
          {visibleAccounts.map(renderAccountRow)}
        </div>
      ) : !isScanning && showEmptyState ? (
        <p className="mt-2 text-2xs text-muted-foreground">
          <T>No additional local accounts were found on this device.</T>
        </p>
      ) : null}

      {selectedVisibleAccounts.length > 0 ? (
        <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          <span className="text-2xs text-muted-foreground">
            <T>Reuses existing local sign-ins without logging in again.</T>
          </span>
          <Button
            type="button"
            size="xs"
            disabled={isAdding || !canManageProviders}
            onClick={() => void handleAddSelected()}
          >
            {isAdding ? (
              gt("Adding…")
            ) : (
              <T>
                Add selected (<Var>{selectedVisibleAccounts.length}</Var>)
              </T>
            )}
          </Button>
        </div>
      ) : !isScanning && showEmptyState ? (
        <p className="mt-2 text-2xs text-muted-foreground">
          <T>No additional local accounts were found on this device.</T>
        </p>
      ) : null}
    </div>
  );
}
