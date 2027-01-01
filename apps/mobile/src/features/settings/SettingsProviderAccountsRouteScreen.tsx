import { RemoteProviderSharing } from "./RemoteProviderSharing";
import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  buildProviderSettingsRows,
  getProviderStatusKey,
  getProviderVersionLabel,
  groupProviderSettingsEntries,
  isAntigravitySignInUnchecked,
  isProviderAccountQuotaExhausted,
  resolveConfiguredDefaultProviderGroupKey,
  resolveProviderAccountDescriptor,
  resolveProviderInstanceDisplayTitle,
  resolveProviderPlanBadge,
  resolveProviderQuotaAvailability,
  resolveProviderSettingsGroupLabel,
  resolveProviderSettingsRowEnabled,
  resolveProviderSubscriptionExpiry,
  summarizeProviderAccounts,
  type ProviderQuotaAvailabilityStatus,
  type ProviderSettingsGroup,
  type ProviderSettingsGroupKey,
  type ProviderSettingsInstanceRow,
  type ProviderStatusKey,
  type ProviderSubscriptionExpiry,
} from "@t3tools/client-runtime/provider-settings";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  isManagedDriverAllowed,
  isManagedSettingPath,
  type ProjectId,
  type ProjectSettingsOverrides,
  type ProviderAuthResponse,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { isProviderRateLimited } from "@t3tools/shared/providerAccountSwitch";
import { T, useGT, Var } from "gt-react-native";
import { useRef, useState } from "react";
import { Linking, Pressable, ScrollView, TextInput, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { Menu } from "../../components/ui/Menu";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { m } from "../../i18n/messages";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { AddClaudeAccount, ClaudeAccountForm, useProviderInstanceMutation } from "./ClaudeAccounts";
import { CLAUDE_DRIVER, claudeConfigDir, DEFAULT_CLAUDE_INSTANCE_ID } from "./claude-accounts";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { MobileProviderQuotaPanel, ProviderQuotaAvailabilityBadge } from "./ProviderQuotaPanel";
import { useDefaultAgentSummaryValue } from "./SettingsDefaultAgentRouteScreen";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";

function buildProjectProviderOverridePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectId: ProjectId,
  instanceId: ProviderInstanceId,
  value: boolean,
): Record<ProjectId, ProjectSettingsOverrides | null> {
  const current = settings.projectSettingsOverrides[projectId];
  const instances = {
    ...current?.providerInstances,
    [instanceId]: {
      ...current?.providerInstances?.[instanceId],
      enabled: value,
    },
  };
  const { providerInstances: _omit, ...rest } = current ?? {};
  return {
    [projectId]: { ...rest, providerInstances: instances },
  };
}

function canUseInAppAuth(
  row: ProviderSettingsInstanceRow,
  liveProvider: ServerProvider | undefined,
): boolean {
  if (!liveProvider) return false;
  return Boolean(
    liveProvider.setup?.canAuthenticate || (row.driver === "acpRegistry" && liveProvider.installed),
  );
}

function hasDetailedQuotaPanel(
  liveProvider: ServerProvider | undefined,
  enabled: boolean,
  now: number,
): boolean {
  if (!enabled || !liveProvider) return false;
  if (isProviderRateLimited(liveProvider, now)) return true;
  const limits = liveProvider.usageLimits;
  if (!limits) return false;
  return (
    limits.windows.length > 0 ||
    limits.unavailable?.verificationRequired === true ||
    limits.unavailable?.reason === "probeFailed"
  );
}

function statusDotClassName(statusKey: ProviderStatusKey): string | null {
  switch (statusKey) {
    case "ready":
      return "bg-adaptive-emerald-600-400";
    case "warning":
      return "bg-warning-foreground";
    case "error":
      return "bg-danger-foreground";
    default:
      return null;
  }
}

export function SettingsProviderAccountsRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const selectedProjectGroup = projectGroups.find((group) => group.key === selectedProjectKey);
  const permittedEnvironments = useEnvironmentsWithScope(selectedTargets, AuthProvidersManageScope);
  const writableSettingsEnvironments = useEnvironmentsWithScope(
    selectedTargets,
    AuthSettingsWriteScope,
  );
  const readableEnvironments = useEnvironmentsWithScope(
    selectedTargets,
    AuthOrchestrationReadScope,
  );
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const refreshProvidersCommand = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
    reportDefect: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const defaultAgentValue = useDefaultAgentSummaryValue();
  const insets = useSafeAreaInsets();

  const canRefreshAny = selectedTargets.some((target) =>
    readableEnvironments.has(target.environmentId),
  );

  const handleRefreshAll = () => {
    if (refreshingRef.current || !canRefreshAny) return;
    const targets = selectedTargets.filter((target) =>
      readEnvironmentScope(target.environmentId, AuthOrchestrationReadScope),
    );
    if (targets.length === 0) return;
    refreshingRef.current = true;
    setRefreshing(true);
    void Promise.all(
      targets.map((target) =>
        refreshProvidersCommand({
          environmentId: target.environmentId,
          input: { refreshModels: true, reloadSecrets: true },
        }),
      ),
    ).finally(() => {
      refreshingRef.current = false;
      setRefreshing(false);
    });
  };

  return (
    <SettingsScreen title={gt("Providers")} menus={[environmentMenu]}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        refreshControl={
          canRefreshAny ? (
            <RefreshControl refreshing={refreshing} onRefresh={handleRefreshAll} />
          ) : undefined
        }
      >
        {selectedTargets.length === 0 ? (
          <Text className="text-foreground-muted">
            <T>Select a connected environment.</T>
          </Text>
        ) : (
          <>
            <SettingsSection>
              <SettingsRow
                icon="robot"
                label={gt("Default agent")}
                value={defaultAgentValue}
                target="SettingsDefaultAgent"
              />
            </SettingsSection>
            {selectedTargets.map((environment) => {
              const projectId =
                selectedProjectKey !== null
                  ? (selectedProjectGroup?.members.find(
                      (member) => member.project.environmentId === environment.environmentId,
                    )?.project.id ?? null)
                  : null;
              return (
                <EnvironmentProvidersSection
                  key={environment.environmentId}
                  environment={environment}
                  serverProviders={providersByEnvironment.get(environment.environmentId) ?? []}
                  projectId={projectId}
                  canManage={permittedEnvironments.has(environment.environmentId)}
                  canWriteSettings={writableSettingsEnvironments.has(environment.environmentId)}
                  canRead={readableEnvironments.has(environment.environmentId)}
                />
              );
            })}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function EnvironmentProvidersSection({
  environment,
  serverProviders,
  projectId,
  canManage,
  canWriteSettings,
  canRead,
}: {
  readonly environment: SettingsTarget;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  readonly canManage: boolean;
  readonly canWriteSettings: boolean;
  readonly canRead: boolean;
}) {
  const gt = useGT();
  const now = useNowMinuteMs();
  const settings = environment.serverConfig.settings;
  const managedPolicy = environment.serverConfig.managedPolicy;
  const supportsProjectOverrides =
    environment.serverConfig.environment.capabilities.projectProviderInstanceOverrides === true;
  const showProjectOverride = projectId !== null && supportsProjectOverrides;

  const refreshProvidersCommand = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
    reportDefect: false,
  });
  const updateSettingsCommand = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
    reportDefect: false,
  });
  const { run: runInstanceMutation } = useProviderInstanceMutation(environment);
  const [refreshingEnv, setRefreshingEnv] = useState(false);
  const [refreshingInstanceIds, setRefreshingInstanceIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [togglingIds, setTogglingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [toggleError, setToggleError] = useState<string | null>(null);

  const liveProviderByInstanceId = new Map(
    serverProviders.map((provider) => [provider.instanceId, provider] as const),
  );

  const rows = buildProviderSettingsRows({
    settings,
    serverProviders,
  });
  const groupedRows = groupProviderSettingsEntries(rows);
  const defaultGroupKey = resolveConfiguredDefaultProviderGroupKey({
    settings,
    serverProviders,
    rows,
    projectId,
  });

  const isRowEnabled = (row: ProviderSettingsInstanceRow) =>
    resolveProviderSettingsRowEnabled({
      settings,
      row,
      projectId,
      supportsProjectOverrides,
    });

  const latestCheckedAtMs = serverProviders.reduce((latest, provider) => {
    const providerMs = Date.parse(provider.checkedAt);
    const usageMs = provider.usageLimits ? Date.parse(provider.usageLimits.checkedAt) : Number.NaN;
    return Math.max(
      latest,
      Number.isFinite(providerMs) ? providerMs : 0,
      Number.isFinite(usageMs) ? usageMs : 0,
    );
  }, 0);
  const effectiveNow = Math.max(now, latestCheckedAtMs);

  const accountsSummary = summarizeProviderAccounts(
    rows.map((row) => {
      const enabled = isRowEnabled(row);
      const liveProvider = liveProviderByInstanceId.get(row.instanceId);
      return {
        driver: row.driver,
        enabled,
        authenticated: enabled && liveProvider?.auth.status === "authenticated",
      };
    }),
  );

  let totalQuotaAvailableCount = 0;
  let totalQuotaExhaustedCount = 0;
  for (const row of rows) {
    if (!isRowEnabled(row)) continue;
    const exhausted = isProviderAccountQuotaExhausted(
      liveProviderByInstanceId.get(row.instanceId),
      effectiveNow,
    );
    if (exhausted === null) continue;
    if (exhausted) totalQuotaExhaustedCount += 1;
    else totalQuotaAvailableCount += 1;
  }

  const canAddClaude = canManage && isManagedDriverAllowed(managedPolicy, CLAUDE_DRIVER);

  const handleRefreshEnvironment = () => {
    if (refreshingEnv || !canRead) return;
    setRefreshingEnv(true);
    void refreshProvidersCommand({
      environmentId: environment.environmentId,
      input: { refreshModels: true, reloadSecrets: true },
    }).finally(() => setRefreshingEnv(false));
  };

  const handleRefreshInstance = (instanceId: ProviderInstanceId) => {
    if (!canRead) return;
    const key = String(instanceId);
    if (refreshingInstanceIds.has(key)) return;
    setRefreshingInstanceIds((current) => {
      const next = new Set(current);
      next.add(key);
      return next;
    });
    void refreshProvidersCommand({
      environmentId: environment.environmentId,
      input: { instanceId },
    }).finally(() => {
      setRefreshingInstanceIds((current) => {
        if (!current.has(key)) return current;
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    });
  };

  const applyRowsEnabled = async (
    targetRows: ReadonlyArray<ProviderSettingsInstanceRow>,
    nextEnabled: boolean,
  ) => {
    for (const row of targetRows) {
      const currentEnabled = isRowEnabled(row);
      if (currentEnabled === nextEnabled) continue;
      if (nextEnabled && !isManagedDriverAllowed(managedPolicy, row.driver)) continue;
      if (showProjectOverride && projectId !== null) {
        const result = await updateSettingsCommand({
          environmentId: environment.environmentId,
          input: {
            patch: {
              projectSettingsOverrides: buildProjectProviderOverridePatch(
                settings,
                projectId,
                row.instanceId,
                nextEnabled,
              ),
            },
          },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const failure = squashAtomCommandFailure(result);
          setToggleError(
            failure instanceof Error
              ? (errorDisplayMessage(failure, m) ?? failure.message)
              : gt("Could not update provider settings."),
          );
        }
      } else {
        const baseInstance: ProviderInstanceConfig = row.explicitInstance ?? {
          driver: row.driver,
        };
        const ok = await runInstanceMutation({
          operation: "upsert",
          instanceId: row.instanceId,
          instance: { ...baseInstance, enabled: nextEnabled },
        });
        if (!ok) {
          setToggleError(gt("Could not update provider settings."));
        }
      }
    }
  };

  const setRowsEnabled = (
    targetRows: ReadonlyArray<ProviderSettingsInstanceRow>,
    nextEnabled: boolean,
  ) => {
    if (!canManage) return;
    if (showProjectOverride && !canWriteSettings) return;
    const ids = targetRows.map((row) => String(row.instanceId));
    setToggleError(null);
    setTogglingIds((current) => {
      const next = new Set(current);
      for (const id of ids) next.add(id);
      return next;
    });
    void applyRowsEnabled(targetRows, nextEnabled).finally(() => {
      setTogglingIds((current) => {
        const next = new Set(current);
        for (const id of ids) next.delete(id);
        return next;
      });
    });
  };

  const toggleGroupCollapsed = (key: string) => {
    setCollapsedGroupKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <SettingsSection
      title={environment.label}
      trailing={
        canRead ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Refresh provider status")}
            disabled={refreshingEnv}
            onPress={handleRefreshEnvironment}
            hitSlop={8}
            className="flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1 active:opacity-70"
          >
            {refreshingEnv ? (
              <AppActivityIndicator size="small" colorClassName="accent-foreground-muted" />
            ) : (
              <SymbolView
                name="arrow.clockwise"
                size={12}
                tintColorClassName="accent-foreground-muted"
              />
            )}
            <Text textRole="micro" className="font-t3-medium text-foreground-muted">
              {refreshingEnv ? gt("Refreshing…") : gt("Refresh")}
            </Text>
          </Pressable>
        ) : null
      }
    >
      {!canManage ? (
        <View className="gap-1 border-b border-border-subtle bg-subtle/40 px-4 py-3">
          <Text textRole="footnote" className="font-t3-semibold text-foreground">
            <T>Limited permissions</T>
          </Text>
          <Text textRole="caption" className="text-foreground-muted">
            {gt(
              "This session can view {environment}''s providers but can't change their settings.",
              { environment: environment.label },
            )}
          </Text>
        </View>
      ) : null}

      {accountsSummary.total > 0 ? (
        <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-0.5 border-b border-border-subtle bg-subtle/35 px-4 py-2.5">
          <Text textRole="caption" className="font-t3-semibold tabular-nums text-foreground">
            {gt("{count, plural, one {{count} account} other {{count} accounts}}", {
              count: accountsSummary.total,
            })}
          </Text>
          <Text textRole="caption" className="tabular-nums text-foreground-muted">
            {totalQuotaAvailableCount + totalQuotaExhaustedCount > 0
              ? gt("{enabled} enabled · {available} with quota · {exhausted} limit reached", {
                  enabled: accountsSummary.enabled,
                  available: totalQuotaAvailableCount,
                  exhausted: totalQuotaExhaustedCount,
                })
              : gt("{enabled} enabled · {authenticated} signed in", {
                  enabled: accountsSummary.enabled,
                  authenticated: accountsSummary.authenticated,
                })}
          </Text>
        </View>
      ) : null}

      {toggleError ? (
        <Text
          accessibilityRole="alert"
          className="border-b border-border-subtle px-4 py-2 text-xs text-danger-foreground"
        >
          {toggleError}
        </Text>
      ) : null}

      {groupedRows.length === 0 ? (
        <Text className="p-4 text-foreground-muted">
          <T>No providers configured.</T>
        </Text>
      ) : (
        groupedRows.map((group, groupIndex) => (
          <ProviderGroupBlock
            key={group.key}
            environment={environment}
            group={group}
            liveProviderByInstanceId={liveProviderByInstanceId}
            isRowEnabled={isRowEnabled}
            isDefaultGroup={defaultGroupKey === group.key}
            now={effectiveNow}
            canManage={canManage}
            canToggle={canManage && (!showProjectOverride || canWriteSettings)}
            canRead={canRead}
            canAddClaude={canAddClaude}
            togglingIds={togglingIds}
            refreshingEnv={refreshingEnv}
            refreshingInstanceIds={refreshingInstanceIds}
            collapsed={collapsedGroupKeys.has(group.key)}
            divider={groupIndex > 0}
            onToggleCollapsed={() => toggleGroupCollapsed(group.key)}
            onToggleGroupEnabled={(nextEnabled) => setRowsEnabled(group.items, nextEnabled)}
            onToggleRowEnabled={(row, nextEnabled) => setRowsEnabled([row], nextEnabled)}
            onRefreshInstance={handleRefreshInstance}
          />
        ))
      )}
      {canManage && projectId === null ? (
        <RemoteProviderSharing environmentId={environment.environmentId} />
      ) : null}
    </SettingsSection>
  );
}

function ProviderGroupBlock({
  environment,
  group,
  liveProviderByInstanceId,
  isRowEnabled,
  isDefaultGroup,
  now,
  canManage,
  canToggle,
  canRead,
  canAddClaude,
  togglingIds,
  refreshingEnv,
  refreshingInstanceIds,
  collapsed,
  divider,
  onToggleCollapsed,
  onToggleGroupEnabled,
  onToggleRowEnabled,
  onRefreshInstance,
}: {
  readonly environment: SettingsTarget;
  readonly group: ProviderSettingsGroup<ProviderSettingsInstanceRow>;
  readonly liveProviderByInstanceId: ReadonlyMap<ProviderInstanceId, ServerProvider>;
  readonly isRowEnabled: (row: ProviderSettingsInstanceRow) => boolean;
  readonly isDefaultGroup: boolean;
  readonly now: number;
  readonly canManage: boolean;
  readonly canToggle: boolean;
  readonly canRead: boolean;
  readonly canAddClaude: boolean;
  readonly togglingIds: ReadonlySet<string>;
  readonly refreshingEnv: boolean;
  readonly refreshingInstanceIds: ReadonlySet<string>;
  readonly collapsed: boolean;
  readonly divider: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onToggleGroupEnabled: (nextEnabled: boolean) => void;
  readonly onToggleRowEnabled: (row: ProviderSettingsInstanceRow, nextEnabled: boolean) => void;
  readonly onRefreshInstance: (instanceId: ProviderInstanceId) => void;
}) {
  const gt = useGT();
  const managedPolicy = environment.serverConfig.managedPolicy;
  const groupLabel = resolveProviderSettingsGroupLabel(group.key);
  const isNativeClaudeGroup = group.driver === CLAUDE_DRIVER && group.relay === undefined;

  const singleRow = group.items.length === 1 ? group.items[0] : undefined;
  if (singleRow) {
    const liveProvider = liveProviderByInstanceId.get(singleRow.instanceId);
    const enabled = isRowEnabled(singleRow);
    const managedAllowed = isManagedDriverAllowed(managedPolicy, singleRow.driver);
    return (
      <View className={divider ? "border-t border-border-subtle" : undefined}>
        <ProviderInstanceItem
          environment={environment}
          row={singleRow}
          liveProvider={liveProvider}
          enabled={enabled}
          now={now}
          canManage={canManage}
          canToggle={canToggle && (enabled || managedAllowed)}
          canRead={canRead}
          toggling={togglingIds.has(String(singleRow.instanceId))}
          isRefreshing={refreshingEnv || refreshingInstanceIds.has(String(singleRow.instanceId))}
          showProviderIcon
          groupRelay={group.relay}
          isDefaultGroup={isDefaultGroup}
          nested={false}
          divider={false}
          onToggleEnabled={(nextEnabled) => onToggleRowEnabled(singleRow, nextEnabled)}
          onRefresh={() => onRefreshInstance(singleRow.instanceId)}
        />
        {isNativeClaudeGroup && canAddClaude ? (
          <AddClaudeAccount environment={environment} />
        ) : null}
      </View>
    );
  }

  let enabledCount = 0;
  let authenticatedCount = 0;
  let quotaAvailableCount = 0;
  let quotaExhaustedCount = 0;
  let hasAttention = false;
  for (const row of group.items) {
    const enabled = isRowEnabled(row);
    const liveProvider = liveProviderByInstanceId.get(row.instanceId);
    const statusKey = getProviderStatusKey(
      liveProvider ? { ...liveProvider, enabled } : undefined,
      enabled,
    );
    if (
      statusKey === "warning" ||
      statusKey === "error" ||
      (enabled && liveProvider?.usageLimits?.unavailable?.verificationRequired === true)
    ) {
      hasAttention = true;
    }
    if (enabled) {
      enabledCount += 1;
      if (liveProvider?.auth.status === "authenticated") {
        authenticatedCount += 1;
      }
      const exhausted = isProviderAccountQuotaExhausted(liveProvider, now);
      if (exhausted !== null) {
        if (exhausted) quotaExhaustedCount += 1;
        else quotaAvailableCount += 1;
      }
    }
  }
  const groupEnabled = enabledCount > 0;
  const groupManagedAllowed = group.items.some((row) =>
    isManagedDriverAllowed(managedPolicy, row.driver),
  );
  const groupToggling = group.items.some((row) => togglingIds.has(String(row.instanceId)));
  const representativeLive = group.items
    .map((row) => liveProviderByInstanceId.get(row.instanceId))
    .find((provider) => provider !== undefined);
  const summaryLine =
    quotaAvailableCount + quotaExhaustedCount > 0
      ? gt("{enabled} enabled · {available} with quota · {exhausted} limit reached", {
          enabled: enabledCount,
          available: quotaAvailableCount,
          exhausted: quotaExhaustedCount,
        })
      : gt("{enabled} enabled · {authenticated} signed in", {
          enabled: enabledCount,
          authenticated: authenticatedCount,
        });

  return (
    <View className={divider ? "border-t border-border-subtle" : undefined}>
      <View className="min-h-16 flex-row items-center gap-3 px-4 py-3">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: !collapsed }}
          accessibilityLabel={groupLabel}
          onPress={onToggleCollapsed}
          className="min-w-0 flex-1 flex-row items-center gap-3 active:opacity-70"
        >
          <View className={cn("shrink-0", !groupEnabled && "opacity-55")}>
            <ProviderIcon
              provider={group.driver}
              relayProvider={group.relay}
              iconUrl={representativeLive?.iconUrl}
              size={22}
            />
          </View>
          <View className={cn("min-w-0 flex-1 gap-0.5", !groupEnabled && "opacity-70")}>
            <View className="flex-row flex-wrap items-center gap-1.5">
              <Text
                textRole="body"
                className="shrink font-t3-semibold text-foreground"
                numberOfLines={1}
              >
                {groupLabel}
              </Text>
              {isDefaultGroup ? <DefaultBadge /> : null}
              <View className="rounded-full bg-subtle px-1.5 py-0.5">
                <Text
                  textRole="micro"
                  className="font-t3-medium tabular-nums text-foreground-muted"
                >
                  {group.items.length}
                </Text>
              </View>
              {hasAttention ? (
                <View className="size-1.5 rounded-full bg-warning-foreground" />
              ) : null}
            </View>
            <Text textRole="footnote" className="text-foreground-muted" numberOfLines={2}>
              {summaryLine}
            </Text>
          </View>
        </Pressable>
        <View className="shrink-0 flex-row items-center gap-2">
          {canToggle ? (
            <ThemedSwitch
              accessibilityLabel={gt("Enable all {provider} accounts", { provider: groupLabel })}
              value={groupEnabled}
              disabled={groupToggling || (!groupEnabled && !groupManagedAllowed)}
              onValueChange={onToggleGroupEnabled}
            />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={collapsed ? gt("Expand") : gt("Collapse")}
            hitSlop={8}
            onPress={onToggleCollapsed}
            className="p-1 active:opacity-60"
          >
            <SymbolView
              name={collapsed ? "chevron.right" : "chevron.down"}
              size={13}
              tintColorClassName="accent-foreground-muted"
            />
          </Pressable>
        </View>
      </View>

      {!collapsed ? (
        <View className="border-t border-border-subtle bg-subtle/20">
          {group.items.map((row, index) => {
            const liveProvider = liveProviderByInstanceId.get(row.instanceId);
            const enabled = isRowEnabled(row);
            const managedAllowed = isManagedDriverAllowed(managedPolicy, row.driver);
            return (
              <ProviderInstanceItem
                key={row.instanceId}
                environment={environment}
                row={row}
                liveProvider={liveProvider}
                enabled={enabled}
                now={now}
                canManage={canManage}
                canToggle={canToggle && (enabled || managedAllowed)}
                canRead={canRead}
                toggling={togglingIds.has(String(row.instanceId))}
                isRefreshing={refreshingEnv || refreshingInstanceIds.has(String(row.instanceId))}
                showProviderIcon={false}
                groupRelay={group.relay}
                isDefaultGroup={false}
                nested
                divider={index > 0}
                onToggleEnabled={(nextEnabled) => onToggleRowEnabled(row, nextEnabled)}
                onRefresh={() => onRefreshInstance(row.instanceId)}
              />
            );
          })}
          {isNativeClaudeGroup && canAddClaude ? (
            <AddClaudeAccount environment={environment} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

interface ProviderInstanceItemProps {
  readonly environment: SettingsTarget;
  readonly row: ProviderSettingsInstanceRow;
  readonly liveProvider: ServerProvider | undefined;
  readonly enabled: boolean;
  readonly now: number;
  readonly canManage: boolean;
  readonly canToggle: boolean;
  readonly canRead: boolean;
  readonly toggling: boolean;
  readonly isRefreshing: boolean;
  readonly showProviderIcon: boolean;
  readonly groupRelay: ProviderSettingsGroup<ProviderSettingsInstanceRow>["relay"];
  readonly isDefaultGroup: boolean;
  readonly nested: boolean;
  readonly divider: boolean;
  readonly onToggleEnabled: (nextEnabled: boolean) => void;
  readonly onRefresh: () => void;
}

function ProviderInstanceItem(props: ProviderInstanceItemProps) {
  if (canUseInAppAuth(props.row, props.liveProvider) && props.liveProvider) {
    return <AuthCapableProviderRow {...props} liveProvider={props.liveProvider} />;
  }
  return <StandardProviderRow {...props} />;
}

function useProviderRowStatusHeadline(
  liveProvider: ServerProvider | undefined,
  enabled: boolean,
): string {
  const gt = useGT();
  if (!enabled || liveProvider?.status === "disabled") {
    return gt("Disabled", { $context: "provider status" });
  }
  if (!liveProvider || liveProvider.statusPending === true) {
    return gt("Checking…");
  }
  if (!liveProvider.installed) {
    return gt("Not found", { $context: "provider status, CLI is missing" });
  }
  const authLabel =
    liveProvider.auth.type === "customEndpoint"
      ? gt("Custom API endpoint")
      : (liveProvider.auth.label ?? liveProvider.auth.type);
  if (liveProvider.auth.status === "unauthenticated") {
    return authLabel
      ? gt("Not authenticated · {method}", { method: authLabel })
      : gt("Not authenticated");
  }
  if (isAntigravitySignInUnchecked(liveProvider)) {
    return gt("Installed · Sign-in not checked");
  }
  if (liveProvider.status === "warning") {
    return liveProvider.message
      ? `${gt("Needs attention")} · ${liveProvider.message}`
      : gt("Needs attention");
  }
  if (liveProvider.status === "error") {
    return liveProvider.message
      ? `${gt("Unavailable", { $context: "provider status" })} · ${liveProvider.message}`
      : gt("Unavailable", { $context: "provider status" });
  }
  if (liveProvider.auth.status === "authenticated") {
    return authLabel ? gt("Authenticated · {method}", { method: authLabel }) : gt("Authenticated");
  }
  return gt("Available", { $context: "provider status" });
}

function StandardProviderRow({
  environment,
  row,
  liveProvider,
  enabled,
  now,
  canManage,
  canToggle,
  canRead,
  toggling,
  isRefreshing,
  showProviderIcon,
  groupRelay,
  isDefaultGroup,
  nested,
  divider,
  onToggleEnabled,
  onRefresh,
}: ProviderInstanceItemProps) {
  const gt = useGT();
  const stacked = useWindowDimensions().fontScale >= 1.5;
  const [editingClaude, setEditingClaude] = useState(false);
  const { run, pending, error } = useProviderInstanceMutation(environment);

  const instance: ProviderInstanceConfig = row.explicitInstance ?? { driver: row.driver };
  const isNativeClaude = row.driver === CLAUDE_DRIVER && row.relayProvider === undefined;
  const configDir = isNativeClaude ? claudeConfigDir(row.explicitInstance) : "";

  const name =
    showProviderIcon && groupRelay !== undefined && !row.explicitInstance?.displayName
      ? resolveProviderSettingsGroupLabel(`relay:${groupRelay}` as ProviderSettingsGroupKey)
      : resolveProviderInstanceDisplayTitle({
          driver: row.driver,
          explicitInstance: row.explicitInstance,
          liveProvider,
        });

  const signedIn = liveProvider?.auth.status === "authenticated";
  const descriptor = resolveProviderAccountDescriptor({ instance, liveProvider });
  const email = enabled && signedIn && descriptor?.kind === "email" ? descriptor.value : undefined;
  const nonEmailDetail =
    descriptor && descriptor.kind !== "email"
      ? descriptor.value
      : isNativeClaude
        ? configDir || gt("Default config folder")
        : undefined;
  const planBadge = resolveProviderPlanBadge(liveProvider, row.explicitInstance);
  const subscriptionExpiry = resolveProviderSubscriptionExpiry(
    row.explicitInstance?.subscriptionExpiresAt,
    now,
  );
  const versionLabel = getProviderVersionLabel(liveProvider?.version);
  const statusKey = getProviderStatusKey(
    liveProvider ? { ...liveProvider, enabled } : undefined,
    enabled,
  );
  const statusHeadline = useProviderRowStatusHeadline(liveProvider, enabled);
  const quotaAvailability = resolveProviderQuotaAvailability(liveProvider, enabled, now);
  const showQuotaPanel = hasDetailedQuotaPanel(liveProvider, enabled, now);

  const claudeRemovable =
    isNativeClaude &&
    canManage &&
    row.instanceId !== DEFAULT_CLAUDE_INSTANCE_ID &&
    !isManagedSettingPath(
      environment.serverConfig.managedPolicy,
      `providerInstances.${row.instanceId}`,
    );

  const claudeActions: MenuAction[] =
    isNativeClaude && canManage
      ? [
          { id: "edit", title: gt("Edit"), image: "pencil" },
          ...(claudeRemovable
            ? [
                {
                  id: "remove",
                  title: gt("Remove"),
                  image: "trash",
                  attributes: { destructive: true },
                } satisfies MenuAction,
              ]
            : []),
        ]
      : [];

  function removeClaude() {
    Dialog.alert(
      gt("Remove {account}?", { account: name }),
      gt(
        "It leaves the model picker on {environment}. The config folder and its sign-in stay on the server.",
        { environment: environment.label },
      ),
      [
        { text: gt("Cancel"), style: "cancel" },
        {
          text: gt("Remove"),
          style: "destructive",
          onPress: () => {
            void run({ operation: "remove", instanceId: row.instanceId });
          },
        },
      ],
    );
  }

  return (
    <View className={divider ? "border-t border-border-subtle" : undefined}>
      <View
        className={cn(
          stacked ? "min-h-16 items-start gap-3 py-3" : "min-h-16 flex-row items-center gap-3 py-3",
          nested ? "pl-8 pr-4" : "px-4",
        )}
      >
        {showProviderIcon ? (
          <View className={cn("shrink-0", !enabled && "opacity-55")}>
            <ProviderIcon
              provider={row.driver}
              relayProvider={groupRelay}
              iconUrl={liveProvider?.iconUrl}
              size={22}
            />
          </View>
        ) : null}
        <ProviderAccountSummary
          key={email ?? nonEmailDetail ?? row.instanceId}
          name={name}
          status={statusHeadline}
          statusKey={statusKey}
          email={email}
          detail={nonEmailDetail}
          planBadge={planBadge}
          subscriptionExpiry={subscriptionExpiry}
          versionLabel={versionLabel}
          quotaAvailability={quotaAvailability}
          isDefaultGroup={isDefaultGroup}
          dimmed={!enabled}
        />
        <View className="shrink-0 flex-row items-center gap-1.5">
          {canRead && enabled ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Refresh {provider} quota", { provider: name })}
              disabled={isRefreshing}
              onPress={onRefresh}
              hitSlop={8}
              className="size-8 items-center justify-center rounded-full active:opacity-60"
            >
              {isRefreshing ? (
                <AppActivityIndicator size="small" colorClassName="accent-foreground-muted" />
              ) : (
                <SymbolView
                  name="arrow.clockwise"
                  size={14}
                  tintColorClassName="accent-foreground-muted"
                />
              )}
            </Pressable>
          ) : null}
          {canToggle ? (
            <ThemedSwitch
              accessibilityLabel={gt("Enable {provider}", { provider: name })}
              value={enabled}
              disabled={toggling || pending}
              onValueChange={onToggleEnabled}
            />
          ) : null}
          {!editingClaude && claudeActions.length > 0 ? (
            <Menu
              accessible
              accessibilityRole="button"
              accessibilityLabel={gt("{account} options", { account: name })}
              title={name}
              actions={claudeActions}
              onPressAction={({ nativeEvent }) => {
                if (pending) return;
                if (nativeEvent.event === "edit") setEditingClaude(true);
                else if (nativeEvent.event === "remove") removeClaude();
              }}
            >
              <ControlPill
                icon="ellipsis"
                accessibilityLabel={gt("{account} options", { account: name })}
                disabled={pending}
              />
            </Menu>
          ) : null}
        </View>
      </View>
      {showQuotaPanel && liveProvider ? (
        <View className={cn("pb-3", nested ? "pl-8 pr-4" : "px-4")}>
          <MobileProviderQuotaPanel
            driver={row.driver}
            usageLimits={liveProvider.usageLimits}
            rateLimitedUntil={liveProvider.rateLimitedUntil}
            now={now}
            isRefreshing={isRefreshing}
            onRefresh={canRead ? onRefresh : undefined}
          />
        </View>
      ) : null}
      {editingClaude ? (
        <ClaudeAccountForm
          environment={environment}
          instanceId={row.instanceId}
          initial={{ name: row.explicitInstance?.displayName ?? "", configDir }}
          onDone={() => setEditingClaude(false)}
        />
      ) : error ? (
        <Text accessibilityRole="alert" className="px-4 pb-3 text-danger-foreground">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function AuthCapableProviderRow({
  environment,
  row,
  liveProvider,
  enabled,
  now,
  canManage,
  canToggle,
  canRead,
  toggling,
  isRefreshing,
  showProviderIcon,
  groupRelay,
  isDefaultGroup,
  nested,
  divider,
  onToggleEnabled,
  onRefresh,
}: ProviderInstanceItemProps & { readonly liveProvider: ServerProvider }) {
  const gt = useGT();
  const environmentId = environment.environmentId;
  const instanceId = liveProvider.instanceId;
  const target = { environmentId, input: { instanceId } };
  const auth = useEnvironmentQuery(serverEnvironment.providerAuthState(target));
  const options = { reportFailure: false, reportDefect: false };
  const start = useAtomCommand(serverEnvironment.startProviderAuth, options);
  const respond = useAtomCommand(serverEnvironment.respondProviderAuth, options);
  const complete = useAtomCommand(serverEnvironment.completeProviderAuth, options);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderAuth, options);
  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, options);
  const removeMethod = useAtomCommand(serverEnvironment.removeProviderAuthMethod, options);
  const canRemoveMethod = useAtomValue(
    serverEnvironment.removeProviderAuthMethod.permissionAtom(environmentId),
  );
  // Matches ListRowLayout: large text stacks the action below instead of squeezing the status.
  const stacked = useWindowDimensions().fontScale >= 1.5;
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState({ id: "", values: {} as Record<string, string> });
  const state = auth.data;
  const interaction = state?.interaction;
  const draftId = `${state?.flowId ?? ""}:${interaction?.id ?? ""}`;
  const values = draft.id === draftId ? draft.values : {};
  const active =
    state?.phase === "starting" || state?.phase === "waiting" || state?.phase === "verifying";
  const signedIn =
    liveProvider.auth.status === "authenticated" ||
    (liveProvider.auth.status === "unknown" && state?.phase === "succeeded");
  const isDiscovering =
    liveProvider.driver === "acpRegistry" &&
    !active &&
    !signedIn &&
    !auth.error &&
    state?.methods === undefined;
  const needsExternalSetup =
    !active &&
    !signedIn &&
    (liveProvider.setup?.canAuthenticate === false ||
      (liveProvider.driver === "acpRegistry" && state?.methods?.length === 0));
  const url =
    interaction?.type === "browser" || interaction?.type === "deviceCode"
      ? interaction.url
      : state?.authorizationUrl;
  const disabled = pending || auth.error !== null || isDiscovering;

  async function run(command: () => Promise<AtomCommandResult<unknown, unknown>>) {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    const result = await command();
    pendingRef.current = false;
    setPending(false);
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? (errorDisplayMessage(failure, m) ?? failure.message)
          : gt("Could not update provider sign-in."),
      );
    }
    return false;
  }

  function send(response: ProviderAuthResponse) {
    if (!state?.flowId || !interaction) return Promise.resolve(false);
    return run(() =>
      respond({
        environmentId,
        input: { instanceId, flowId: state.flowId!, interactionId: interaction.id, response },
      }),
    );
  }

  function field(name: string, label: string, secret: boolean) {
    return (
      <TextInput
        accessibilityLabel={label}
        className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
        placeholderTextColorClassName="accent-foreground-muted"
        placeholder={label}
        secureTextEntry={secret}
        autoCapitalize="none"
        autoCorrect={false}
        editable={!disabled}
        maxLength={secret && interaction?.type === "terminal" ? 4_095 : 16_384}
        value={values[name] ?? ""}
        onChangeText={(value) => setDraft({ id: draftId, values: { ...values, [name]: value } })}
      />
    );
  }

  const instance: ProviderInstanceConfig = row.explicitInstance ?? { driver: row.driver };
  const name = resolveProviderInstanceDisplayTitle({
    driver: row.driver,
    explicitInstance: row.explicitInstance,
    liveProvider,
  });
  const descriptor = resolveProviderAccountDescriptor({ instance, liveProvider });
  const email =
    signedIn && !active && enabled && descriptor?.kind === "email" ? descriptor.value : undefined;
  const nonEmailDetail =
    !active && descriptor && descriptor.kind !== "email" ? descriptor.value : undefined;
  const planBadge = resolveProviderPlanBadge(liveProvider, row.explicitInstance);
  const subscriptionExpiry = resolveProviderSubscriptionExpiry(
    row.explicitInstance?.subscriptionExpiresAt,
    now,
  );
  const versionLabel = getProviderVersionLabel(liveProvider.version);
  const statusKey = getProviderStatusKey({ ...liveProvider, enabled }, enabled);
  const defaultStatusHeadline = useProviderRowStatusHeadline(liveProvider, enabled);
  const quotaAvailability = !active
    ? resolveProviderQuotaAvailability(liveProvider, enabled, now)
    : null;
  const showQuotaPanel = !active && hasDetailedQuotaPanel(liveProvider, enabled, now);

  const methods = state?.methods ?? [];
  const managedAllowed = isManagedDriverAllowed(environment.serverConfig.managedPolicy, row.driver);
  const canSignIn =
    canManage &&
    managedAllowed &&
    !active &&
    !needsExternalSetup &&
    liveProvider.setup?.canAuthenticate !== false &&
    enabled &&
    liveProvider.installed;
  const signInDisabled = disabled || state === null;
  const canSignOut =
    canManage &&
    !active &&
    signedIn &&
    (liveProvider.auth.canLogout ?? liveProvider.setup?.canAuthenticate);
  const showCallback =
    Boolean(url) && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction);
  const usesCredentials =
    liveProvider.driver === "antigravity" &&
    (liveProvider.auth.type === "gemini-api-key" || liveProvider.auth.type === "agent-platform");
  const status =
    active || state?.phase === "failed" || state?.phase === "cancelled"
      ? state.message
      : !enabled
        ? gt("Disabled", { $context: "provider status" })
        : isDiscovering
          ? gt("Discovering sign-in methods…")
          : needsExternalSetup
            ? gt("No in-app sign-in advertised. Follow the provider's docs to finish setup.")
            : !liveProvider.installed
              ? gt("Not found", { $context: "provider status, CLI is missing" })
              : !signedIn && usesCredentials
                ? gt("Connect to load models")
                : defaultStatusHeadline;

  const methodActions: MenuAction[] = methods.map((method) => ({
    id: `method:${method.id}`,
    title: method.name,
  }));
  const removableMethods = methods.filter((method) => method.canRemove);
  const removeActions: MenuAction[] = removableMethods.length
    ? [
        {
          id: "remove",
          title: gt("Remove incomplete connection"),
          attributes: { disabled: disabled || active || !canRemoveMethod },
          subactions: removableMethods.map((method) => ({
            id: `remove:${method.id}`,
            title: method.name,
            attributes: { destructive: true, disabled: disabled || active || !canRemoveMethod },
          })),
        },
      ]
    : [];

  function startSignIn(methodId?: string) {
    void run(() => start(methodId ? { environmentId, input: { instanceId, methodId } } : target));
  }

  function signOut() {
    Dialog.alert(
      gt("Sign out?"),
      gt(
        "Running threads sharing this sign-in on {environment} will stop. Thread history is kept.",
        { environment: environment.label },
      ),
      [
        { text: gt("Cancel"), style: "cancel" },
        {
          text: gt("Sign out"),
          style: "destructive",
          onPress: () => {
            void run(() => logout(target));
          },
        },
      ],
    );
  }

  function onMenuAction(id: string) {
    if (id === "signOut") signOut();
    else if (signInDisabled) return;
    else if (id.startsWith("remove:")) {
      if (active || !canRemoveMethod) return;
      const methodId = id.slice("remove:".length);
      if (!removableMethods.some((method) => method.id === methodId)) return;
      void run(() => removeMethod({ environmentId, input: { instanceId, methodId } }));
    } else if (id.startsWith("method:")) startSignIn(id.slice("method:".length));
    else if (id === "change") startSignIn();
  }

  const accountActions: MenuAction[] = [
    ...removeActions,
    ...(canSignIn
      ? [
          {
            id: "change",
            title: gt("Change account"),
            image: "person.crop.circle",
            attributes: { disabled: signInDisabled },
            ...(methodActions.length > 1
              ? {
                  subactions: methodActions.map((action) => ({
                    ...action,
                    attributes: { disabled: signInDisabled },
                  })),
                }
              : {}),
          },
        ]
      : []),
    ...(canSignOut
      ? [
          {
            id: "signOut",
            title: gt("Sign out"),
            image: "rectangle.portrait.and.arrow.right",
            attributes: { destructive: true, disabled: disabled || state === null },
          },
        ]
      : []),
  ];

  const trailingAuthAction = pending ? (
    <View className="h-11 w-11 items-center justify-center">
      <AppActivityIndicator colorClassName="accent-icon" />
    </View>
  ) : signedIn && !active && accountActions.length > 0 ? (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt("{provider} account options", { provider: name })}
      title={name}
      actions={accountActions}
      onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
    >
      <ControlPill
        icon="ellipsis"
        accessibilityLabel={gt("{provider} account options", { provider: name })}
      />
    </Menu>
  ) : null;

  const secondaryAuthButton = pending ? null : needsExternalSetup &&
    liveProvider.setup?.documentationUrl ? (
    <ControlPill
      variant="pill"
      label={gt("Docs")}
      onPress={() => {
        void Linking.openURL(liveProvider.setup!.documentationUrl!).catch(() =>
          setError(gt("Could not open the provider docs.")),
        );
      }}
    />
  ) : active && state?.flowId && canManage ? (
    <ControlPill
      variant="pill"
      label={gt("Cancel")}
      accessibilityLabel={gt("Cancel {provider} sign-in", { provider: name })}
      disabled={disabled}
      onPress={() => {
        void run(() => cancel({ environmentId, input: { instanceId, flowId: state.flowId! } }));
      }}
    />
  ) : canSignIn && !signedIn && methodActions.length > 1 && !signInDisabled ? (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt("Sign in to {provider}", { provider: name })}
      title={gt("Sign in with")}
      actions={[...methodActions, ...removeActions]}
      onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
    >
      <ControlPill
        variant="pill"
        label={gt("Sign in")}
        accessibilityLabel={gt("Sign in to {provider}", { provider: name })}
      />
    </Menu>
  ) : canSignIn && !signedIn ? (
    <ControlPill
      variant="pill"
      label={usesCredentials ? gt("Connect") : gt("Sign in")}
      accessibilityLabel={
        usesCredentials
          ? gt("Connect to {provider}", { provider: name })
          : gt("Sign in to {provider}", { provider: name })
      }
      disabled={signInDisabled}
      onPress={() => startSignIn()}
    />
  ) : null;

  return (
    <View className={divider ? "border-t border-border-subtle" : undefined}>
      <View
        className={cn(
          stacked ? "min-h-16 items-start gap-3 py-3" : "min-h-16 flex-row items-center gap-3 py-3",
          nested ? "pl-8 pr-4" : "px-4",
        )}
      >
        {showProviderIcon ? (
          <View className={cn("shrink-0", !enabled && "opacity-55")}>
            <ProviderIcon
              provider={row.driver}
              relayProvider={groupRelay}
              iconUrl={liveProvider.iconUrl}
              size={22}
            />
          </View>
        ) : null}
        <ProviderAccountSummary
          key={email ?? nonEmailDetail ?? row.instanceId}
          name={name}
          status={status}
          statusKey={statusKey}
          email={email}
          detail={nonEmailDetail}
          planBadge={planBadge}
          subscriptionExpiry={subscriptionExpiry}
          versionLabel={versionLabel}
          quotaAvailability={quotaAvailability}
          isDefaultGroup={isDefaultGroup}
          dimmed={!enabled}
        />
        <View className="shrink-0 flex-row items-center gap-1.5">
          {canRead && enabled && !active ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Refresh {provider} quota", { provider: name })}
              disabled={isRefreshing}
              onPress={onRefresh}
              hitSlop={8}
              className="size-8 items-center justify-center rounded-full active:opacity-60"
            >
              {isRefreshing ? (
                <AppActivityIndicator size="small" colorClassName="accent-foreground-muted" />
              ) : (
                <SymbolView
                  name="arrow.clockwise"
                  size={14}
                  tintColorClassName="accent-foreground-muted"
                />
              )}
            </Pressable>
          ) : null}
          {canToggle ? (
            <ThemedSwitch
              accessibilityLabel={gt("Enable {provider}", { provider: name })}
              value={enabled}
              disabled={toggling || pending || active}
              onValueChange={onToggleEnabled}
            />
          ) : null}
          {trailingAuthAction}
        </View>
      </View>
      {showQuotaPanel ? (
        <View className={cn("pb-3", nested ? "pl-8 pr-4" : "px-4")}>
          <MobileProviderQuotaPanel
            driver={row.driver}
            usageLimits={liveProvider.usageLimits}
            rateLimitedUntil={liveProvider.rateLimitedUntil}
            now={now}
            isRefreshing={isRefreshing}
            onRefresh={canRead ? onRefresh : undefined}
          />
        </View>
      ) : null}
      {secondaryAuthButton ? (
        <View className={cn("items-start pb-3", nested ? "pl-8 pr-4" : "px-4")}>
          {secondaryAuthButton}
        </View>
      ) : null}
      {interaction?.type === "deviceCode" ||
      interaction?.type === "terminal" ||
      interaction?.type === "credentials" ||
      showCallback ||
      error ||
      auth.error ? (
        <View className={cn("gap-2 pb-3", nested ? "pl-8 pr-4" : "px-4")}>
          {interaction?.type === "deviceCode" ? (
            <Text selectable className="text-foreground">
              <T>
                Enter code <Var>{interaction.userCode}</Var> on the sign-in page.
              </T>
            </Text>
          ) : null}
          {interaction?.type === "terminal" ? (
            <>
              <ScrollView className="max-h-64" nestedScrollEnabled>
                <Text selectable className="font-mono text-sm text-foreground">
                  {interaction.output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")}
                </Text>
              </ScrollView>
              {field("input", gt("Terminal response"), true)}
              <SettingsActionRow
                icon="arrow.up"
                label={gt("Send response")}
                disabled={disabled}
                onPress={() => {
                  void send({ type: "terminal", data: `${values.input ?? ""}\r` }).then((sent) => {
                    if (sent) setDraft({ id: "", values: {} });
                  });
                }}
              />
            </>
          ) : null}
          {interaction?.type === "credentials" ? (
            <>
              {interaction.fields.map((entry) => (
                <View key={entry.name}>{field(entry.name, entry.label, entry.secret)}</View>
              ))}
              <SettingsActionRow
                icon="person.crop.circle"
                label={gt("Connect")}
                disabled={disabled}
                onPress={() => {
                  void send({ type: "credentials", values }).then((sent) => {
                    if (sent) setDraft({ id: "", values: {} });
                  });
                }}
              />
            </>
          ) : null}
          {showCallback ? (
            <>
              {field("callback", gt("Final localhost URL"), false)}
              <SettingsActionRow
                icon="arrow.right"
                label={gt("Continue")}
                disabled={disabled || !values.callback?.trim()}
                onPress={() => {
                  if (!state?.flowId) return;
                  void run(() =>
                    complete({
                      environmentId,
                      input: { instanceId, flowId: state.flowId!, callbackUrl: values.callback! },
                    }),
                  ).then((sent) => {
                    if (sent) setDraft({ id: "", values: {} });
                  });
                }}
              />
            </>
          ) : null}
          {error || auth.error ? (
            <Text accessibilityRole="alert" className="text-danger-foreground">
              {error ?? auth.error}
            </Text>
          ) : null}
        </View>
      ) : null}
      {url ? (
        <SettingsActionRow
          icon="globe"
          label={gt("Open sign-in page")}
          disabled={disabled}
          onPress={() => {
            void (async () => {
              if (
                interaction?.type === "browser" &&
                interaction.requiresConsent &&
                !(await send({ type: "browser", action: "accept" }))
              )
                return;
              await Linking.openURL(url);
            })().catch(() => setError(gt("Could not open the sign-in page.")));
          }}
        />
      ) : null}
    </View>
  );
}

function DefaultBadge() {
  const gt = useGT();
  return (
    <View className="rounded-md bg-primary/15 px-1.5 py-0.5">
      <Text textRole="micro" className="font-t3-semibold text-primary-text">
        {gt("Default")}
      </Text>
    </View>
  );
}

function PlanBadge({ plan }: { readonly plan: string }) {
  const gt = useGT();
  const isFree = plan === "Free";
  return (
    <View
      className={cn(
        "rounded-md border px-1.5 py-0.5",
        isFree ? "border-warning-border bg-warning" : "border-border-subtle bg-subtle",
      )}
    >
      <Text
        textRole="micro"
        className={cn(
          "font-t3-medium",
          isFree ? "text-warning-foreground" : "text-foreground-muted",
        )}
      >
        {isFree
          ? gt("Free", { $context: "short badge for a Free or downgraded account tier" })
          : plan}
      </Text>
    </View>
  );
}

function SubscriptionExpiryBadge({ expiry }: { readonly expiry: ProviderSubscriptionExpiry }) {
  const gt = useGT();
  const label =
    expiry.daysRemaining < 0
      ? gt("Expired")
      : expiry.daysRemaining === 0
        ? gt("Ends today", { $context: "short badge for a subscription expiring today" })
        : gt("in {days}d", {
            days: expiry.daysRemaining,
            $context:
              "short relative countdown badge for a subscription expiration date, e.g. in 30d",
          });
  return (
    <View
      className={cn(
        "rounded-md border px-1.5 py-0.5",
        expiry.state === "expired"
          ? "border-danger-border bg-danger"
          : expiry.state === "expiringSoon"
            ? "border-warning-border bg-warning"
            : "border-border-subtle bg-subtle",
      )}
    >
      <Text
        textRole="micro"
        className={cn(
          "font-t3-medium tabular-nums",
          expiry.state === "expired"
            ? "text-danger-foreground"
            : expiry.state === "expiringSoon"
              ? "text-warning-foreground"
              : "text-foreground-muted",
        )}
      >
        {label}
      </Text>
    </View>
  );
}

function ProviderAccountSummary({
  name,
  status,
  statusKey,
  email,
  detail,
  planBadge,
  subscriptionExpiry,
  versionLabel,
  quotaAvailability,
  isDefaultGroup,
  dimmed,
}: {
  readonly name: string;
  readonly status: string | null | undefined;
  readonly statusKey: ProviderStatusKey;
  readonly email: string | undefined;
  readonly detail: string | undefined;
  readonly planBadge: string | null;
  readonly subscriptionExpiry: ProviderSubscriptionExpiry | null;
  readonly versionLabel: string | null;
  readonly quotaAvailability: ProviderQuotaAvailabilityStatus | null;
  readonly isDefaultGroup: boolean;
  readonly dimmed: boolean;
}) {
  const gt = useGT();
  const [revealed, setRevealed] = useState(false);
  const dotClass = statusDotClassName(statusKey);
  const accountLine = email ? (revealed ? email : "••••••@••••••") : detail;

  const content = (
    <>
      <View className="flex-row flex-wrap items-center gap-1.5">
        <Text
          textRole="body"
          className={cn("shrink text-foreground", dimmed && "opacity-70")}
          numberOfLines={1}
        >
          {name}
        </Text>
        {isDefaultGroup ? <DefaultBadge /> : null}
        <ProviderQuotaAvailabilityBadge status={quotaAvailability} />
        {planBadge ? <PlanBadge plan={planBadge} /> : null}
        {subscriptionExpiry ? <SubscriptionExpiryBadge expiry={subscriptionExpiry} /> : null}
        {versionLabel ? (
          <Text textRole="micro" className="font-mono text-foreground-tertiary">
            {versionLabel}
          </Text>
        ) : null}
      </View>
      {accountLine ? (
        <Text textRole="caption" className="text-foreground-muted" numberOfLines={1}>
          {accountLine}
        </Text>
      ) : null}
      {status ? (
        <View className="flex-row items-center gap-1.5">
          {dotClass ? <View className={cn("size-1.5 shrink-0 rounded-full", dotClass)} /> : null}
          <Text
            accessibilityLiveRegion="polite"
            textRole="footnote"
            className="min-w-0 shrink text-foreground-muted"
            numberOfLines={2}
          >
            {status}
          </Text>
        </View>
      ) : null}
    </>
  );

  if (!email) {
    return (
      <View
        accessible
        accessibilityLabel={[name, planBadge, accountLine, status].filter(Boolean).join(", ")}
        className="min-w-0 shrink grow gap-0.5"
      >
        {content}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[name, planBadge, revealed ? email : null, status]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint={revealed ? gt("Hides the account email") : gt("Reveals the account email")}
      onPress={() => setRevealed((value) => !value)}
      className="min-w-0 shrink grow gap-0.5"
    >
      {content}
    </Pressable>
  );
}
