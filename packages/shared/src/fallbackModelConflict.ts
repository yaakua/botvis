import {
  ProviderDriverKind,
  isProviderAvailable,
  resolveProjectProviderInstanceEnabled,
  type ModelAccountSelectionMode,
  type ModelSelection,
  type ProjectId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";

import {
  isAutoSwitchableDriver,
  isAutoSwitchableProviderInstance,
  selectAutoSwitchSiblingAccount,
} from "./providerAccountSwitch.ts";
import {
  differentAntigravityQuotaPools,
  exhaustedUsageWindow,
  isModelUnavailableOnProvider,
  resolveUsageLimitModelSlug,
} from "./usageLimits.ts";

export type PrimaryFallbackConflictReason =
  | "same_driver_both_auto"
  | "same_driver_auto_covers_manual"
  | "same_account";

const KNOWN_BUILTIN_DRIVERS = new Set<string>([
  "codex",
  "claudeAgent",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "antigravity",
  "kiro",
  "museCode",
  "fx",
  "acpRegistry",
  "openaiCompatible",
]);

function resolveDriverForModelSelection(
  instanceId: ProviderInstanceId | string | null | undefined,
  context?: {
    readonly providers?: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver">> | undefined;
    readonly providerInstances?: ServerSettings["providerInstances"] | undefined;
  },
): ProviderDriverKind | null {
  if (!instanceId) return null;
  const fromLive = context?.providers?.find((provider) => provider.instanceId === instanceId);
  if (fromLive) return fromLive.driver;
  const fromConfig = context?.providerInstances?.[instanceId as ProviderInstanceId];
  if (fromConfig?.driver) return fromConfig.driver;
  if (KNOWN_BUILTIN_DRIVERS.has(String(instanceId))) {
    return ProviderDriverKind.make(String(instanceId));
  }
  return null;
}

export interface ModelSlotConfig {
  readonly selection:
    | (Pick<ModelSelection, "instanceId"> & Partial<Pick<ModelSelection, "model">>)
    | null
    | undefined;
  readonly accountMode?: ModelAccountSelectionMode | undefined;
  readonly driver?: ProviderDriverKind | null | undefined;
}

/**
 * Returns a conflict reason if primary and fallback overlap on the same provider
 * (both auto, auto + manual, or same pinned account); returns null when valid.
 */
export function checkPrimaryFallbackConflict(input: {
  readonly primary: ModelSlotConfig;
  readonly fallback: ModelSlotConfig;
  readonly providers?:
    | ReadonlyArray<
        Pick<ServerProvider, "instanceId" | "driver"> &
          Partial<Pick<ServerProvider, "models" | "auth">>
      >
    | undefined;
  readonly providerInstances?: ServerSettings["providerInstances"] | undefined;
}): PrimaryFallbackConflictReason | null {
  const primarySelection = input.primary.selection;
  const fallbackSelection = input.fallback.selection;
  if (!primarySelection || !fallbackSelection) return null;

  const lookupCtx = {
    providers: input.providers,
    providerInstances: input.providerInstances,
  };
  const primaryDriver =
    input.primary.driver ?? resolveDriverForModelSelection(primarySelection.instanceId, lookupCtx);
  const fallbackDriver =
    input.fallback.driver ??
    resolveDriverForModelSelection(fallbackSelection.instanceId, lookupCtx);

  if (primaryDriver && fallbackDriver && primaryDriver !== fallbackDriver) {
    return null;
  }

  if (!primaryDriver || !fallbackDriver) {
    return primarySelection.instanceId === fallbackSelection.instanceId ? "same_account" : null;
  }

  if (primaryDriver === "antigravity") {
    const resolveAntigravityModel = (instanceId: ProviderInstanceId, model: string | undefined) => {
      const provider =
        input.providers?.find((entry) => entry.instanceId === instanceId) ??
        input.providers?.find((entry) => entry.driver === "antigravity");
      return provider?.models
        ? resolveUsageLimitModelSlug({ models: provider.models }, model)
        : model;
    };
    if (
      differentAntigravityQuotaPools(
        resolveAntigravityModel(primarySelection.instanceId, primarySelection.model),
        resolveAntigravityModel(fallbackSelection.instanceId, fallbackSelection.model),
      )
    ) {
      return null;
    }
  }

  // Non-auto-switchable drivers and isolated relay/custom-endpoint instances are independent
  // accounts per instanceId and never auto-switch into or out of first-party driver pools.
  const settingsLike = input.providerInstances
    ? { providerInstances: input.providerInstances }
    : undefined;
  const primaryProvider = input.providers?.find(
    (entry) => entry.instanceId === primarySelection.instanceId,
  );
  const fallbackProvider = input.providers?.find(
    (entry) => entry.instanceId === fallbackSelection.instanceId,
  );
  const primaryCanAutoSwitch = isAutoSwitchableProviderInstance(
    primaryProvider ?? { instanceId: primarySelection.instanceId, driver: primaryDriver },
    settingsLike,
  );
  const fallbackCanAutoSwitch = isAutoSwitchableProviderInstance(
    fallbackProvider ?? { instanceId: fallbackSelection.instanceId, driver: fallbackDriver },
    settingsLike,
  );
  if (!primaryCanAutoSwitch || !fallbackCanAutoSwitch) {
    return primarySelection.instanceId === fallbackSelection.instanceId ? "same_account" : null;
  }

  const canAutoSwitch = isAutoSwitchableDriver(primaryDriver);
  const primaryMode: ModelAccountSelectionMode = canAutoSwitch
    ? (input.primary.accountMode ?? "auto")
    : "manual";
  const fallbackMode: ModelAccountSelectionMode = canAutoSwitch
    ? (input.fallback.accountMode ?? "auto")
    : "manual";

  if (primaryMode === "auto" && fallbackMode === "auto") {
    return "same_driver_both_auto";
  }
  if (primaryMode === "auto" || fallbackMode === "auto") {
    return "same_driver_auto_covers_manual";
  }
  return primarySelection.instanceId === fallbackSelection.instanceId ? "same_account" : null;
}

function isScheduleProviderUsable(
  provider: ServerProvider,
  model: string,
  nowMs: number,
  settings?: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides"> | null,
  projectId?: ProjectId | null,
  excludedInstanceIds?: ReadonlySet<ProviderInstanceId>,
): boolean {
  if (excludedInstanceIds?.has(provider.instanceId)) return false;
  if (
    !provider.enabled ||
    !provider.installed ||
    !isProviderAvailable(provider) ||
    provider.status === "disabled" ||
    provider.status === "error" ||
    provider.auth?.status === "unauthenticated"
  ) {
    return false;
  }
  if (
    settings &&
    projectId &&
    !resolveProjectProviderInstanceEnabled(settings, projectId, provider.instanceId)
  ) {
    return false;
  }
  if (provider.driver === "antigravity" && isModelUnavailableOnProvider(provider, model)) {
    return false;
  }
  if (exhaustedUsageWindow(provider, nowMs, model) !== undefined) {
    return false;
  }
  return true;
}

function resolveModelForProvider(provider: ServerProvider, requestedModel: string): string {
  const trimmed = requestedModel.trim();
  if (trimmed.length > 0) {
    return trimmed;
  }
  return provider.models[0]?.slug ?? trimmed;
}

export interface ResolvedScheduleSlot {
  readonly selection: ModelSelection;
  readonly provider: ServerProvider;
}

function resolveScheduleSlotSelection(input: {
  readonly selection: ModelSelection;
  readonly accountMode: ModelAccountSelectionMode;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings?:
    | Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">
    | null
    | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly nowMs: number;
  readonly excludedInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
}): ResolvedScheduleSlot | null {
  const { selection, accountMode, providers, settings, projectId, nowMs, excludedInstanceIds } =
    input;
  const current = providers.find((provider) => provider.instanceId === selection.instanceId);

  if (
    current &&
    isScheduleProviderUsable(
      current,
      selection.model,
      nowMs,
      settings,
      projectId,
      excludedInstanceIds,
    )
  ) {
    return {
      selection: {
        ...selection,
        model: resolveModelForProvider(current, selection.model),
      },
      provider: current,
    };
  }

  if (accountMode !== "auto") {
    return null;
  }

  const driver =
    current?.driver ??
    resolveDriverForModelSelection(selection.instanceId, {
      providers,
      providerInstances: settings?.providerInstances,
    });
  if (
    !driver ||
    !isAutoSwitchableProviderInstance(
      current ?? { instanceId: selection.instanceId, driver },
      settings ?? undefined,
    )
  ) {
    return null;
  }

  if (current) {
    const sibling = selectAutoSwitchSiblingAccount({
      currentInstanceId: current.instanceId,
      model: selection.model,
      providers,
      now: nowMs,
      settings: settings ?? undefined,
      projectId: projectId ?? null,
      excludedInstanceIds,
    });
    if (sibling) {
      return {
        selection: {
          ...selection,
          instanceId: sibling.instanceId,
          model: sibling.model,
        },
        provider: sibling.provider,
      };
    }
    return null;
  }

  // Stored primary/fallback instance was removed; find any healthy non-exhausted sibling of the same driver.
  const firstUsable = providers.find(
    (candidate) =>
      candidate.driver === driver &&
      isAutoSwitchableProviderInstance(candidate, settings ?? undefined) &&
      isScheduleProviderUsable(
        candidate,
        selection.model,
        nowMs,
        settings,
        projectId,
        excludedInstanceIds,
      ),
  );
  if (!firstUsable) return null;
  return {
    selection: {
      ...selection,
      instanceId: firstUsable.instanceId,
      model: resolveModelForProvider(firstUsable, selection.model),
    },
    provider: firstUsable,
  };
}

export function resolveScheduleFallbackRetrySelection(input: {
  readonly settings:
    | Pick<
        ServerSettings,
        | "fallbackModelSelection"
        | "fallbackModelAccountMode"
        | "providerInstances"
        | "projectSettingsOverrides"
      >
    | null
    | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId?: ProjectId | null | undefined;
  readonly nowMs: number;
  readonly failedModel?: string | null | undefined;
  readonly excludedInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
}): ResolvedScheduleSlot | null {
  const fallback = input.settings?.fallbackModelSelection ?? null;
  if (!fallback) return null;
  const fallbackProvider =
    input.providers.find((entry) => entry.instanceId === fallback.instanceId) ??
    input.providers.find((entry) => entry.driver === "antigravity");
  const independentPool =
    input.failedModel &&
    resolveDriverForModelSelection(fallback.instanceId, {
      providers: input.providers,
      providerInstances: input.settings?.providerInstances,
    }) === "antigravity" &&
    differentAntigravityQuotaPools(
      resolveUsageLimitModelSlug(fallbackProvider, input.failedModel),
      resolveUsageLimitModelSlug(fallbackProvider, fallback.model),
    );
  return resolveScheduleSlotSelection({
    selection: fallback,
    accountMode: input.settings?.fallbackModelAccountMode ?? "auto",
    providers: input.providers,
    settings: input.settings,
    projectId: input.projectId,
    nowMs: input.nowMs,
    excludedInstanceIds: independentPool ? undefined : input.excludedInstanceIds,
  });
}

export function resolvePrimaryThenFallbackScheduleSelection(input: {
  readonly primarySelection: ModelSelection | null;
  readonly primaryAccountMode: ModelAccountSelectionMode;
  readonly settings:
    | Pick<
        ServerSettings,
        | "fallbackModelSelection"
        | "fallbackModelAccountMode"
        | "providerInstances"
        | "projectSettingsOverrides"
      >
    | null
    | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId?: ProjectId | null | undefined;
  readonly nowMs: number;
  readonly excludedInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
}):
  | (ResolvedScheduleSlot & {
      readonly tier: "primary";
    })
  | (ResolvedScheduleSlot & {
      readonly tier: "fallback";
      readonly fallbackReason: "primary_unavailable";
    })
  | null {
  if (input.primarySelection) {
    const primaryResolved = resolveScheduleSlotSelection({
      selection: input.primarySelection,
      accountMode: input.primaryAccountMode,
      providers: input.providers,
      settings: input.settings,
      projectId: input.projectId,
      nowMs: input.nowMs,
      excludedInstanceIds: input.excludedInstanceIds,
    });
    if (primaryResolved) {
      return { ...primaryResolved, tier: "primary" };
    }
  }

  const fallbackResolved = resolveScheduleFallbackRetrySelection({
    settings: input.settings,
    providers: input.providers,
    projectId: input.projectId,
    nowMs: input.nowMs,
    failedModel: input.primarySelection?.model,
    excludedInstanceIds: input.excludedInstanceIds,
  });
  if (fallbackResolved) {
    return {
      ...fallbackResolved,
      tier: "fallback",
      fallbackReason: "primary_unavailable",
    };
  }
  return null;
}
