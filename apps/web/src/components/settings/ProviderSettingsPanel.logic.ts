import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  AuthProvidersManageScope,
  DEFAULT_MODEL_BY_PROVIDER,
  defaultInstanceIdForDriver,
  type EnvironmentId,
  type ModelAccountSelectionMode,
  type ModelSelection,
  type ProjectId,
  type ProjectSettingsOverrides,
  type ProviderDriverKind,
  ProviderInstanceId,
  type RuntimeMode,
  sessionGrantsScope,
  type ServerProvider,
  type ServerSettings,
  type SessionGrantInput,
} from "@t3tools/contracts";
import {
  checkPrimaryFallbackConflict,
  type PrimaryFallbackConflictReason,
} from "@t3tools/shared/fallbackModelConflict";
import { isAutoSwitchableDriver } from "@t3tools/shared/providerAccountSwitch";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";

import {
  detectRelayProvider,
  getDefaultProviderInstanceModel,
  isProviderInstanceHealthy,
  isProviderInstanceRunnable,
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import {
  isProviderSettingsRelayKind,
  parseProviderSettingsRelayGroupKey,
  providerSettingsGroupKeyForRelay,
  type ProviderSettingsGroupKey,
  type ProviderSettingsRelayKind,
} from "./providerAccounts.logic";

export interface ProviderEnvironmentOptionLike {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export function isProviderSettingsEnvironmentAvailable(input: {
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
}): boolean {
  return input.connectionPhase === "connected" && input.hasServerConfig;
}

export function buildProviderEnvironmentOptions<T extends ProviderEnvironmentOptionLike>(
  environments: ReadonlyArray<T>,
  primaryEnvironmentId: EnvironmentId | null,
  environmentIds?: readonly EnvironmentId[],
): ReadonlyArray<T> {
  const allowed = environmentIds ? new Set(environmentIds) : null;
  return environments
    .filter((environment) => !allowed || allowed.has(environment.environmentId))
    .toSorted((left, right) => {
      const leftIsPrimary = left.environmentId === primaryEnvironmentId;
      const rightIsPrimary = right.environmentId === primaryEnvironmentId;
      if (leftIsPrimary !== rightIsPrimary) {
        return leftIsPrimary ? -1 : 1;
      }
      return (
        left.label.localeCompare(right.label) ||
        String(left.environmentId).localeCompare(String(right.environmentId))
      );
    });
}

export function resolveSelectedProviderEnvironmentId(
  environments: ReadonlyArray<ProviderEnvironmentOptionLike>,
  selectedEnvironmentId: EnvironmentId | null,
  primaryEnvironmentId: EnvironmentId | null,
): EnvironmentId | null {
  if (
    selectedEnvironmentId !== null &&
    environments.some((environment) => environment.environmentId === selectedEnvironmentId)
  ) {
    return selectedEnvironmentId;
  }
  if (
    primaryEnvironmentId !== null &&
    environments.some((environment) => environment.environmentId === primaryEnvironmentId)
  ) {
    return primaryEnvironmentId;
  }
  return environments[0]?.environmentId ?? null;
}

export type ProviderEnvironmentAccess =
  | { readonly kind: "editable" }
  | { readonly kind: "loading"; readonly reason: "config" | "permissions" }
  | { readonly kind: "read-only" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "error" };

export type ProviderOperateAccess = "granted" | "denied" | "pending";

export function resolveRemoteOperateAccess(input: {
  readonly session: SessionGrantInput | null;
  readonly isPending: boolean;
  readonly hasError: boolean;
}): ProviderOperateAccess {
  if (input.hasError) return "denied";
  if (input.session === null) return input.isPending ? "pending" : "denied";
  return sessionGrantsScope(input.session, AuthProvidersManageScope) ? "granted" : "denied";
}

/** Send providerInstances even when empty; omission preserves the stored map for older clients. */

export function buildProviderInstanceOverridePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectIds: readonly ProjectId[],
  instanceId: ProviderInstanceId,
  value: boolean | undefined,
): Record<ProjectId, ProjectSettingsOverrides | null> {
  const patch: Record<ProjectId, ProjectSettingsOverrides | null> = {};
  for (const projectId of projectIds) {
    const current = settings.projectSettingsOverrides[projectId];
    const instances = { ...current?.providerInstances };
    const instance = { ...instances[instanceId] };
    if (value === undefined) delete instance.enabled;
    else instance.enabled = value;
    if (Object.keys(instance).length > 0) instances[instanceId] = instance;
    else delete instances[instanceId];

    const { providerInstances: _omit, ...rest } = current ?? {};
    const nextEntry: ProjectSettingsOverrides = { ...rest, providerInstances: instances };
    patch[projectId] =
      Object.keys(rest).length === 0 && Object.keys(instances).length === 0 ? null : nextEntry;
  }
  return patch;
}

export function classifyProviderEnvironmentAccess(input: {
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
  readonly operateAccess: ProviderOperateAccess;
}): ProviderEnvironmentAccess {
  if (input.connectionPhase === "error") {
    return { kind: "error" };
  }
  if (input.connectionPhase !== "connected") {
    return { kind: "unavailable" };
  }
  if (!input.hasServerConfig) {
    return { kind: "loading", reason: "config" };
  }
  if (input.operateAccess === "pending") {
    return { kind: "loading", reason: "permissions" };
  }
  if (input.operateAccess === "denied") {
    return { kind: "read-only" };
  }
  return { kind: "editable" };
}

export interface EffectiveDefaultAgentDriver {
  readonly driver: ProviderDriverKind | null;
  readonly groupKey: ProviderSettingsGroupKey | null;
  readonly relay: ProviderSettingsRelayKind | null;
  readonly isExplicit: boolean;
  readonly selection: ModelSelection | null;
}

function resolveDriverForInstanceId(
  instanceId: ProviderInstanceId,
  settings: Pick<ServerSettings, "providerInstances">,
  serverProviders: ReadonlyArray<ServerProvider>,
  candidateDrivers: ReadonlyArray<ProviderDriverKind>,
): ProviderDriverKind | null {
  const fromLive = serverProviders.find((provider) => provider.instanceId === instanceId);
  if (fromLive) return fromLive.driver;
  const fromSettings = settings.providerInstances?.[instanceId];
  if (fromSettings) return fromSettings.driver;
  for (const driver of candidateDrivers) {
    if (defaultInstanceIdForDriver(driver) === instanceId) {
      return driver;
    }
  }
  return null;
}

function resolveRelayForInstanceId(
  instanceId: ProviderInstanceId,
  settings: Pick<ServerSettings, "providerInstances">,
  serverProviders: ReadonlyArray<ServerProvider>,
): ProviderSettingsRelayKind | null {
  const fromLive = serverProviders.find((provider) => provider.instanceId === instanceId);
  const fromSettings = settings.providerInstances?.[instanceId];
  const config =
    fromSettings?.config !== null && typeof fromSettings?.config === "object"
      ? (fromSettings.config as Readonly<Record<string, unknown>>)
      : null;
  const relay = detectRelayProvider({
    instanceId,
    configRelayProvider: config?.relayProvider,
    endpointUrl: config?.apiBaseUrl ?? fromLive?.auth.endpoint,
  });
  return isProviderSettingsRelayKind(relay) ? relay : null;
}

export function resolveEffectiveDefaultAgentDriver(input: {
  readonly settings: ServerSettings;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  readonly candidateDrivers: ReadonlyArray<ProviderDriverKind>;
}): EffectiveDefaultAgentDriver {
  const isExplicit =
    input.projectId !== null
      ? input.settings.projectSettingsOverrides[input.projectId]?.defaultModelSelection !==
        undefined
      : input.settings.defaultModelSelection !== null;
  const configured = resolveProjectSettings(input.settings, input.projectId).settings
    .defaultModelSelection;
  if (configured !== null) {
    const driver = resolveDriverForInstanceId(
      configured.instanceId,
      input.settings,
      input.serverProviders,
      input.candidateDrivers,
    );
    const relay = resolveRelayForInstanceId(
      configured.instanceId,
      input.settings,
      input.serverProviders,
    );
    return {
      driver,
      groupKey: relay ? providerSettingsGroupKeyForRelay(relay) : driver,
      relay,
      isExplicit,
      selection: configured,
    };
  }
  const automatic = resolveProjectDefaultProviderModelSelection(
    input.serverProviders,
    input.settings,
    input.projectId,
  );
  const driver = automatic
    ? resolveDriverForInstanceId(
        automatic.instanceId,
        input.settings,
        input.serverProviders,
        input.candidateDrivers,
      )
    : null;
  const relay = automatic
    ? resolveRelayForInstanceId(automatic.instanceId, input.settings, input.serverProviders)
    : null;
  return {
    driver,
    groupKey: relay ? providerSettingsGroupKeyForRelay(relay) : driver,
    relay,
    isExplicit,
    selection: automatic,
  };
}

export function buildDefaultAgentModelSelectionForDriver(input: {
  readonly driver: ProviderDriverKind;
  readonly settings: ServerSettings;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
}): ModelSelection {
  const entries = providerInstanceEntriesFor(
    input.serverProviders,
    input.settings,
    input.projectId,
  ).filter((entry) => entry.driverKind === input.driver && entry.relayProvider === undefined);

  const currentSelection = resolveProjectSettings(input.settings, input.projectId).settings
    .defaultModelSelection;
  if (currentSelection !== null) {
    const matchingCurrent = entries.find(
      (entry) =>
        entry.instanceId === currentSelection.instanceId && entry.enabled && entry.isAvailable,
    );
    if (matchingCurrent) {
      return currentSelection;
    }
  }

  const nativeEntries = entries.filter(
    (entry) => entry.relayProvider === undefined && entry.isCustomEndpoint !== true,
  );
  const chosen =
    nativeEntries.find(isProviderInstanceHealthy) ??
    nativeEntries.find(isProviderInstanceRunnable) ??
    entries.find(isProviderInstanceHealthy) ??
    entries.find(isProviderInstanceRunnable) ??
    nativeEntries.find((entry) => entry.enabled && entry.isAvailable) ??
    entries.find((entry) => entry.enabled && entry.isAvailable) ??
    nativeEntries.find((entry) => entry.enabled) ??
    entries.find((entry) => entry.enabled) ??
    nativeEntries[0] ??
    entries[0];

  const instanceId = chosen?.instanceId ?? defaultInstanceIdForDriver(input.driver);
  const model =
    getDefaultProviderInstanceModel(input.serverProviders, instanceId) ??
    DEFAULT_MODEL_BY_PROVIDER[input.driver] ??
    "";

  return { instanceId, model };
}

export function buildDefaultAgentModelSelectionForGroup(input: {
  readonly groupKey: ProviderSettingsGroupKey;
  readonly settings: ServerSettings;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
}): ModelSelection | null {
  const relay = parseProviderSettingsRelayGroupKey(input.groupKey);
  if (relay === null) {
    return buildDefaultAgentModelSelectionForDriver({
      driver: input.groupKey as ProviderDriverKind,
      settings: input.settings,
      serverProviders: input.serverProviders,
      projectId: input.projectId,
    });
  }

  const entries = providerInstanceEntriesFor(
    input.serverProviders,
    input.settings,
    input.projectId,
  ).filter((entry) => entry.relayProvider === relay);

  const currentSelection = resolveProjectSettings(input.settings, input.projectId).settings
    .defaultModelSelection;
  if (currentSelection !== null) {
    const matchingCurrent = entries.find(
      (entry) =>
        entry.instanceId === currentSelection.instanceId && entry.enabled && entry.isAvailable,
    );
    if (matchingCurrent) {
      return currentSelection;
    }
  }

  const hasModels = (entry: ProviderInstanceEntry) => entry.models.length > 0;
  const chosen =
    entries.find((entry) => isProviderInstanceHealthy(entry) && hasModels(entry)) ??
    entries.find(isProviderInstanceHealthy) ??
    entries.find((entry) => isProviderInstanceRunnable(entry) && hasModels(entry)) ??
    entries.find(isProviderInstanceRunnable) ??
    entries.find((entry) => entry.enabled && entry.isAvailable && hasModels(entry)) ??
    entries.find((entry) => entry.enabled && entry.isAvailable) ??
    entries.find((entry) => entry.enabled) ??
    entries[0];

  if (!chosen) return null;
  const model =
    getDefaultProviderInstanceModel(input.serverProviders, chosen.instanceId) ??
    DEFAULT_MODEL_BY_PROVIDER[chosen.driverKind] ??
    "";
  return { instanceId: chosen.instanceId, model };
}

export function buildDefaultAgentModelSelectionForInstance(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly settings: ServerSettings;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
}): ModelSelection {
  const currentSelection = resolveProjectSettings(input.settings, input.projectId).settings
    .defaultModelSelection;
  const targetProvider = input.serverProviders.find(
    (provider) => provider.instanceId === input.instanceId,
  );
  if (
    currentSelection !== null &&
    targetProvider?.models.some((model) => model.slug === currentSelection.model)
  ) {
    return {
      instanceId: input.instanceId,
      model: currentSelection.model,
      ...(currentSelection.options && currentSelection.options.length > 0
        ? { options: currentSelection.options }
        : {}),
    };
  }
  const model =
    getDefaultProviderInstanceModel(input.serverProviders, input.instanceId) ??
    DEFAULT_MODEL_BY_PROVIDER[input.driver] ??
    "";
  return { instanceId: input.instanceId, model };
}

export interface EffectiveFallbackAgentSelection {
  readonly driver: ProviderDriverKind | null;
  readonly groupKey: ProviderSettingsGroupKey | null;
  readonly relay: ProviderSettingsRelayKind | null;
  readonly selection: ModelSelection | null;
  readonly accountMode: ModelAccountSelectionMode;
}

export function resolveEffectiveFallbackAgent(input: {
  readonly settings: ServerSettings;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly candidateDrivers: ReadonlyArray<ProviderDriverKind>;
}): EffectiveFallbackAgentSelection {
  const configured = input.settings.fallbackModelSelection;
  if (configured === null) {
    return {
      driver: null,
      groupKey: null,
      relay: null,
      selection: null,
      accountMode: input.settings.fallbackModelAccountMode,
    };
  }
  const driver = resolveDriverForInstanceId(
    configured.instanceId,
    input.settings,
    input.serverProviders,
    input.candidateDrivers,
  );
  const relay = resolveRelayForInstanceId(
    configured.instanceId,
    input.settings,
    input.serverProviders,
  );
  return {
    driver,
    groupKey: relay ? providerSettingsGroupKeyForRelay(relay) : driver,
    relay,
    selection: configured,
    accountMode:
      relay !== null || (driver && !isAutoSwitchableDriver(driver))
        ? "manual"
        : input.settings.fallbackModelAccountMode,
  };
}

interface FallbackSelectionContext {
  readonly primarySelection: ModelSelection | null;
  readonly primaryDriver: ProviderDriverKind | null;
  readonly primaryAccountMode: ModelAccountSelectionMode;
  readonly settings: ServerSettings;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
}

export function checkFallbackOptionConflict(
  input: FallbackSelectionContext & {
    readonly candidateDriver: ProviderDriverKind | null;
    readonly candidateSelection: ModelSelection;
    readonly candidateAccountMode: ModelAccountSelectionMode;
  },
): PrimaryFallbackConflictReason | null {
  return checkPrimaryFallbackConflict({
    primary: {
      selection: input.primarySelection,
      driver: input.primaryDriver,
      accountMode: input.primaryAccountMode,
    },
    fallback: {
      selection: input.candidateSelection,
      driver: input.candidateDriver,
      accountMode: input.candidateAccountMode,
    },
    providers: input.serverProviders,
    providerInstances: input.settings.providerInstances,
  });
}

export function buildFallbackAgentSelectionForDriver(
  input: FallbackSelectionContext & {
    readonly driver: ProviderDriverKind;
    readonly pinnedInstanceId?: ProviderInstanceId;
  },
): {
  readonly selection: ModelSelection;
  readonly accountMode: ModelAccountSelectionMode;
} | null {
  const entries = providerInstanceEntriesFor(input.serverProviders, input.settings, null).filter(
    (entry) =>
      entry.driverKind === input.driver &&
      entry.relayProvider === undefined &&
      entry.enabled &&
      (!input.pinnedInstanceId || entry.instanceId === input.pinnedInstanceId),
  );
  const modes: ModelAccountSelectionMode[] =
    !input.pinnedInstanceId && isAutoSwitchableDriver(input.driver)
      ? ["auto", "manual"]
      : ["manual"];
  const preferred = input.settings.fallbackModelSelection;
  for (const accountMode of modes) {
    const candidates = entries.flatMap((entry) => {
      const { instanceId, models } = entry;
      const allowed = (model: string) =>
        checkFallbackOptionConflict({
          ...input,
          candidateDriver: input.driver,
          candidateSelection: { instanceId, model },
          candidateAccountMode: accountMode,
        }) === null;
      if (
        preferred &&
        models.some((model) => model.slug === preferred.model) &&
        allowed(preferred.model)
      ) {
        return [{ entry, selection: { ...preferred, instanceId } }];
      }
      const defaultModel =
        getDefaultProviderInstanceModel(input.serverProviders, instanceId) ??
        DEFAULT_MODEL_BY_PROVIDER[input.driver] ??
        "";
      const model = allowed(defaultModel)
        ? defaultModel
        : input.driver === "antigravity"
          ? (
              models.find(
                (candidate) =>
                  !candidate.isLegacy && !candidate.isCustom && allowed(candidate.slug),
              ) ?? models.find((candidate) => allowed(candidate.slug))
            )?.slug
          : undefined;
      return model === undefined ? [] : [{ entry, selection: { instanceId, model } }];
    });
    const chosen =
      candidates.find(({ entry }) => isProviderInstanceHealthy(entry)) ??
      candidates.find(({ entry }) => isProviderInstanceRunnable(entry)) ??
      candidates.find(({ entry }) => entry.isAvailable) ??
      candidates[0];
    if (chosen) return { selection: chosen.selection, accountMode };
  }
  return null;
}

export function buildFallbackAgentSelectionForGroup(
  input: FallbackSelectionContext & {
    readonly groupKey: ProviderSettingsGroupKey;
    readonly pinnedInstanceId?: ProviderInstanceId;
  },
): {
  readonly selection: ModelSelection;
  readonly accountMode: ModelAccountSelectionMode;
} | null {
  const relay = parseProviderSettingsRelayGroupKey(input.groupKey);
  if (relay === null) {
    return buildFallbackAgentSelectionForDriver({
      ...input,
      driver: input.groupKey as ProviderDriverKind,
    });
  }

  const entries = providerInstanceEntriesFor(input.serverProviders, input.settings, null).filter(
    (entry) =>
      entry.relayProvider === relay &&
      entry.enabled &&
      (!input.pinnedInstanceId || entry.instanceId === input.pinnedInstanceId),
  );
  const preferred = input.settings.fallbackModelSelection;
  const candidates = entries.flatMap((entry) => {
    const { instanceId, models, driverKind } = entry;
    const allowed = (model: string) =>
      checkFallbackOptionConflict({
        ...input,
        candidateDriver: driverKind,
        candidateSelection: { instanceId, model },
        candidateAccountMode: "manual",
      }) === null;
    if (
      preferred &&
      preferred.instanceId === instanceId &&
      models.some((model) => model.slug === preferred.model) &&
      allowed(preferred.model)
    ) {
      return [{ entry, selection: { ...preferred, instanceId } }];
    }
    const defaultModel =
      getDefaultProviderInstanceModel(input.serverProviders, instanceId) ??
      DEFAULT_MODEL_BY_PROVIDER[driverKind] ??
      "";
    if (allowed(defaultModel)) {
      return [{ entry, selection: { instanceId, model: defaultModel } }];
    }
    const fallbackModel = models.find((candidate) => allowed(candidate.slug))?.slug;
    return fallbackModel === undefined
      ? []
      : [{ entry, selection: { instanceId, model: fallbackModel } }];
  });
  const chosen =
    candidates.find(({ entry }) => isProviderInstanceHealthy(entry) && entry.models.length > 0) ??
    candidates.find(({ entry }) => isProviderInstanceHealthy(entry)) ??
    candidates.find(({ entry }) => isProviderInstanceRunnable(entry) && entry.models.length > 0) ??
    candidates.find(({ entry }) => isProviderInstanceRunnable(entry)) ??
    candidates.find(({ entry }) => entry.isAvailable) ??
    candidates[0];
  return chosen ? { selection: chosen.selection, accountMode: "manual" } : null;
}

export interface AgentDefaultModelOption {
  readonly value: string;
  readonly instanceId: ProviderInstanceId;
  readonly slug: string;
  readonly name: string;
  readonly isUnavailable?: boolean | undefined;
}

export function encodeAgentDefaultModelOptionValue(
  instanceId: ProviderInstanceId,
  slug: string,
): string {
  return `${instanceId}\u0000${slug}`;
}

export function decodeAgentDefaultModelOptionValue(
  value: string,
): { readonly instanceId: ProviderInstanceId; readonly slug: string } | null {
  const separatorIndex = value.indexOf("\u0000");
  if (separatorIndex <= 0) return null;
  const rawInstanceId = value.slice(0, separatorIndex);
  const slug = value.slice(separatorIndex + 1);
  if (!rawInstanceId || !slug) return null;
  return {
    instanceId: ProviderInstanceId.make(rawInstanceId),
    slug,
  };
}

export function resolveDefaultModelOptionsForAgent(input: {
  readonly settings: Parameters<typeof getCustomModelOptionsByInstance>[0];
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly activeInstanceId: ProviderInstanceId | null;
  readonly activeModel: string;
  readonly relay: ProviderSettingsRelayKind | null;
}): ReadonlyArray<AgentDefaultModelOption> {
  if (input.activeInstanceId === null) return [];

  if (input.relay === null) {
    const models =
      getCustomModelOptionsByInstance(
        input.settings,
        input.serverProviders,
        input.activeInstanceId,
        input.activeModel,
      ).get(input.activeInstanceId) ?? [];
    return models.map((option) => ({
      value: encodeAgentDefaultModelOptionValue(input.activeInstanceId!, option.slug),
      instanceId: input.activeInstanceId!,
      slug: option.slug,
      name: option.name,
      ...(option.isUnavailable === true ? { isUnavailable: true } : {}),
    }));
  }

  const relayEntries = input.entries.filter(
    (entry) =>
      entry.relayProvider === input.relay &&
      (entry.enabled || entry.instanceId === input.activeInstanceId),
  );
  const orderedEntries = [
    ...relayEntries.filter((entry) => entry.instanceId === input.activeInstanceId),
    ...relayEntries.filter((entry) => entry.instanceId !== input.activeInstanceId),
  ];

  const rawItems: Array<{
    readonly instanceId: ProviderInstanceId;
    readonly displayName: string;
    readonly slug: string;
    readonly name: string;
    readonly isUnavailable?: boolean | undefined;
  }> = [];
  const seenInstanceSlug = new Set<string>();
  const slugInstanceCount = new Map<string, number>();

  for (const entry of orderedEntries) {
    const models =
      getCustomModelOptionsByInstance(
        input.settings,
        input.serverProviders,
        entry.instanceId,
        entry.instanceId === input.activeInstanceId ? input.activeModel : undefined,
      ).get(entry.instanceId) ?? [];
    for (const option of models) {
      const dedupeKey = encodeAgentDefaultModelOptionValue(entry.instanceId, option.slug);
      if (seenInstanceSlug.has(dedupeKey)) continue;
      seenInstanceSlug.add(dedupeKey);
      slugInstanceCount.set(option.slug, (slugInstanceCount.get(option.slug) ?? 0) + 1);
      rawItems.push({
        instanceId: entry.instanceId,
        displayName: entry.displayName,
        slug: option.slug,
        name: option.name,
        ...(option.isUnavailable === true ? { isUnavailable: true } : {}),
      });
    }
  }

  return rawItems.map((item) => ({
    value: encodeAgentDefaultModelOptionValue(item.instanceId, item.slug),
    instanceId: item.instanceId,
    slug: item.slug,
    name:
      (slugInstanceCount.get(item.slug) ?? 0) > 1
        ? `${item.name} · ${item.displayName}`
        : item.name,
    ...(item.isUnavailable === true ? { isUnavailable: true } : {}),
  }));
}

export function buildDefaultModelSelectionOverridePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectIds: readonly ProjectId[],
  value: ModelSelection | undefined,
): Record<ProjectId, ProjectSettingsOverrides | null> {
  const patch: Record<ProjectId, ProjectSettingsOverrides | null> = {};
  for (const projectId of projectIds) {
    const current = settings.projectSettingsOverrides[projectId];
    const { defaultModelSelection: _omit, ...rest } = current ?? {};
    if (value === undefined) {
      patch[projectId] = Object.keys(rest).length === 0 ? null : rest;
    } else {
      patch[projectId] = { ...rest, defaultModelSelection: value };
    }
  }
  return patch;
}

export function buildDefaultRuntimeModeOverridePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectIds: readonly ProjectId[],
  value: RuntimeMode | undefined,
): Record<ProjectId, ProjectSettingsOverrides | null> {
  const patch: Record<ProjectId, ProjectSettingsOverrides | null> = {};
  for (const projectId of projectIds) {
    const current = settings.projectSettingsOverrides[projectId];
    const { defaultRuntimeMode: _omit, ...rest } = current ?? {};
    if (value === undefined) {
      patch[projectId] = Object.keys(rest).length === 0 ? null : rest;
    } else {
      patch[projectId] = { ...rest, defaultRuntimeMode: value };
    }
  }
  return patch;
}
