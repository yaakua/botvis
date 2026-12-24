import { useMemo, useSyncExternalStore } from "react";
import {
  isProviderRateLimited,
  summarizeProviderAccountQuota,
} from "@t3tools/shared/providerAccountSwitch";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import {
  isProviderInstanceHealthy,
  providerInstanceEntriesFor,
  type ProviderInstanceEntry,
} from "~/providerInstances";
import { useEnvironmentProviders } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";

import { useBotvisEnvironment } from "./context/BotvisContext.tsx";

export interface ModelSelectionLike {
  readonly instanceId: string;
  readonly model: string;
}

export interface ResolvedGlobalAgentModel {
  readonly provider: string;
  readonly model: string;
  readonly instanceId: string | null;
}

export interface ResolvedProviderModelEntry {
  readonly entry: ProviderInstanceEntry;
  readonly model: string;
}

export interface BotModelDefaultLike {
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
}

type QuotaStatus = "available" | "unknown" | "exhausted";

const LAST_SELECTED_MODEL_STORAGE_KEY = "botvis:last-selected-model-v1";
const lastSelectedListeners = new Set<() => void>();
let lastSelectedHydrated = false;
let lastSelectedCache: ModelSelectionLike | null = null;

function readLastSelectedFromStorage(): ModelSelectionLike | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(LAST_SELECTED_MODEL_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { instanceId?: unknown }).instanceId === "string" &&
      typeof (parsed as { model?: unknown }).model === "string"
    ) {
      const instanceId = (parsed as { instanceId: string }).instanceId.trim();
      const model = (parsed as { model: string }).model.trim();
      if (instanceId && model) {
        return { instanceId, model };
      }
    }
  } catch {
    // Ignore storage read errors in restricted environments.
  }
  return null;
}

export function getLastSelectedAgentModel(): ModelSelectionLike | null {
  if (!lastSelectedHydrated) {
    lastSelectedHydrated = true;
    lastSelectedCache = readLastSelectedFromStorage();
  }
  return lastSelectedCache;
}

export function recordLastSelectedAgentModel(selection: ModelSelectionLike): void {
  const instanceId = selection.instanceId.trim();
  const model = selection.model.trim();
  if (!instanceId || !model) return;
  const next: ModelSelectionLike = { instanceId, model };
  lastSelectedHydrated = true;
  if (
    lastSelectedCache &&
    lastSelectedCache.instanceId === next.instanceId &&
    lastSelectedCache.model === next.model
  ) {
    return;
  }
  lastSelectedCache = next;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(LAST_SELECTED_MODEL_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage quota or privacy-mode write errors.
  }
  for (const listener of lastSelectedListeners) {
    listener();
  }
}

export function useLastSelectedAgentModel(): ModelSelectionLike | null {
  return useSyncExternalStore(
    (listener) => {
      lastSelectedListeners.add(listener);
      return () => {
        lastSelectedListeners.delete(listener);
      };
    },
    getLastSelectedAgentModel,
    () => null,
  );
}

export function driverKindToBotvisProvider(driverKind: string): string {
  return driverKind === "claudeAgent" ? "claude" : driverKind;
}

function isModelAvailableOnEntry(
  entry: ProviderInstanceEntry,
  model: ProviderInstanceEntry["models"][number],
): boolean {
  const subProviders = entry.snapshot?.subProviders;
  if (!subProviders || !model.subProvider) return true;
  const matched = subProviders.find((sp) => sp.name === model.subProvider);
  return matched ? matched.unavailableReason === undefined : true;
}

function orderedCandidateModels(entry: ProviderInstanceEntry) {
  const available = entry.models.filter((model) => isModelAvailableOnEntry(entry, model));
  const pool = available.length > 0 ? available : entry.models;
  const current = pool.filter((model) => model.isLegacy !== true);
  return current.length > 0 ? current : pool;
}

function getModelQuotaStatus(
  entry: ProviderInstanceEntry,
  modelSlug: string,
  now: number,
): QuotaStatus {
  if (entry.driverKind === "antigravity") {
    const quota = summarizeProviderAccountQuota(entry.snapshot, now, modelSlug);
    return !quota ? "unknown" : quota.exhausted ? "exhausted" : "available";
  }
  if (isProviderRateLimited(entry.snapshot, now)) {
    return "exhausted";
  }
  const limits = entry.snapshot?.usageLimits;
  if (!limits || limits.unavailable !== undefined || limits.windows.length === 0) {
    return "unknown";
  }

  const activeWindows = limits.windows.filter((window) => {
    if (
      window.resetsAt !== undefined &&
      Number.isFinite(Date.parse(window.resetsAt)) &&
      Date.parse(window.resetsAt) <= now
    ) {
      return false;
    }
    if (window.modelIds !== undefined && !window.modelIds.includes(modelSlug)) return false;
    if (
      window.providerIds !== undefined &&
      !window.providerIds.includes(modelSlug.split("/")[0] ?? "")
    ) {
      return false;
    }
    return true;
  });

  if (activeWindows.length === 0) return "unknown";

  const exhausted = activeWindows.filter((window) => (window.usedPercent ?? 0) >= 100);
  if (exhausted.length === 0) return "available";

  switch (String(entry.driverKind)) {
    case "cursor": {
      const api = exhausted.some((window) => window.id === "apiPercentUsed");
      const auto = exhausted.some((window) => window.id === "autoPercentUsed");
      const blocked = /^(auto|default|grok|composer)/.test(modelSlug) ? auto && api : api;
      return blocked ? "exhausted" : "available";
    }
    case "codex": {
      const hasPlanWindows = limits.windows.some(
        (window) => window.id === "primary" || window.id === "secondary",
      );
      const blocked = exhausted.some((window) => window.id !== "individual" || !hasPlanWindows);
      return blocked ? "exhausted" : "available";
    }
    case "opencode": {
      const blocked = exhausted.some(
        (window) => !window.id?.startsWith("go_") || modelSlug.startsWith("opencode-go/"),
      );
      return blocked ? "exhausted" : "available";
    }
    default:
      return "exhausted";
  }
}

/**
 * Picks the first valid (healthy) provider & model that still has remaining quota.
 * Prefers providers with explicitly confirmed remaining quota, then healthy non-exhausted
 * providers (e.g. API key / unreported quota), then any healthy/enabled fallback.
 */
export function pickFirstValidModelWithQuota(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  now: number = Date.now(),
): ResolvedProviderModelEntry | null {
  const healthyEntries = entries.filter(
    (entry) => isProviderInstanceHealthy(entry) && entry.models.length > 0,
  );

  const isRelayOrCustom = (entry: ProviderInstanceEntry): boolean =>
    entry.relayProvider !== undefined || entry.isCustomEndpoint === true;
  const nativeHealthyEntries = healthyEntries.filter((entry) => !isRelayOrCustom(entry));
  const orderedHealthyEntries = [
    ...nativeHealthyEntries,
    ...healthyEntries.filter(isRelayOrCustom),
  ];

  for (const entry of orderedHealthyEntries) {
    const model = orderedCandidateModels(entry).find(
      (candidate) => getModelQuotaStatus(entry, candidate.slug, now) === "available",
    );
    if (model) {
      return { entry, model: model.slug };
    }
  }

  for (const entry of orderedHealthyEntries) {
    const model = orderedCandidateModels(entry).find(
      (candidate) => getModelQuotaStatus(entry, candidate.slug, now) !== "exhausted",
    );
    if (model) {
      return { entry, model: model.slug };
    }
  }

  const firstHealthy = orderedHealthyEntries[0];
  if (firstHealthy) {
    const model = orderedCandidateModels(firstHealthy)[0] ?? firstHealthy.models[0];
    if (model) {
      return { entry: firstHealthy, model: model.slug };
    }
  }

  const firstEnabled = entries.find((entry) => entry.enabled && entry.models.length > 0);
  if (firstEnabled) {
    const model = orderedCandidateModels(firstEnabled)[0] ?? firstEnabled.models[0];
    if (model) {
      return { entry: firstEnabled, model: model.slug };
    }
  }

  const first = entries[0];
  if (first) {
    return {
      entry: first,
      model: first.models[0]?.slug ?? "claude-sonnet-4-5",
    };
  }

  return null;
}

export function resolveGlobalDefaultAgentModel(
  defaultModelSelection: ModelSelectionLike | null | undefined,
  entries: ReadonlyArray<ProviderInstanceEntry>,
  now: number = Date.now(),
): ResolvedGlobalAgentModel {
  if (defaultModelSelection) {
    const matched = entries.find((entry) => entry.instanceId === defaultModelSelection.instanceId);
    const provider = matched
      ? driverKindToBotvisProvider(String(matched.driverKind))
      : driverKindToBotvisProvider(String(defaultModelSelection.instanceId));
    return {
      provider,
      model: defaultModelSelection.model,
      instanceId: String(defaultModelSelection.instanceId),
    };
  }

  const preferred = pickFirstValidModelWithQuota(entries, now);
  if (preferred) {
    return {
      provider: driverKindToBotvisProvider(String(preferred.entry.driverKind)),
      model: preferred.model,
      instanceId: String(preferred.entry.instanceId),
    };
  }

  return {
    provider: "claude",
    model: "claude-sonnet-4-5",
    instanceId: null,
  };
}

function matchProviderEntries(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  botProvider: string | undefined,
): ProviderInstanceEntry[] {
  const normalized = botProvider?.trim().toLowerCase();
  if (!normalized) return [];
  return entries.filter((entry) => {
    const instanceId = String(entry.instanceId).toLowerCase();
    if (instanceId === normalized) return true;
    if (entry.relayProvider !== undefined || entry.isCustomEndpoint === true) return false;
    const driverKind = String(entry.driverKind).toLowerCase();
    if (driverKind === normalized) return true;
    return normalized === "claude" && String(entry.driverKind) === "claudeAgent";
  });
}

function resolveModelForHealthyEntry(
  entry: ProviderInstanceEntry,
  preferredModel: string | undefined,
  now: number,
): string | null {
  const trimmed = preferredModel?.trim();
  if (trimmed) {
    const exact = entry.models.find((m) => m.slug === trimmed);
    if (exact && isModelAvailableOnEntry(entry, exact)) {
      if (getModelQuotaStatus(entry, exact.slug, now) !== "exhausted") {
        return exact.slug;
      }
    } else if (
      entry.models.length === 0 &&
      getModelQuotaStatus(entry, trimmed, now) !== "exhausted"
    ) {
      return trimmed;
    }
  }
  const firstNonExhausted = orderedCandidateModels(entry).find(
    (candidate) => getModelQuotaStatus(entry, candidate.slug, now) !== "exhausted",
  );
  return firstNonExhausted?.slug ?? null;
}

export type BotChatModelSource =
  | "override"
  | "lastSelected"
  | "botDefault"
  | "systemDefault"
  | "systemAuto"
  | "fallback";

export interface ResolvedBotChatModelSelection {
  readonly entry: ProviderInstanceEntry | null;
  readonly model: string;
  readonly source: BotChatModelSource;
  readonly hasValidModel: boolean;
}

/** Priority: composer override -> last selected -> Bot default -> system default (first valid with quota). */
export function resolveBotChatModelSelection(input: {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly overrideSelection?: ModelSelectionLike | null | undefined;
  readonly lastSelected?: ModelSelectionLike | null | undefined;
  readonly botDefault?: BotModelDefaultLike | null | undefined;
  readonly systemDefaultSelection?: ModelSelectionLike | null | undefined;
  readonly now?: number | undefined;
}): ResolvedBotChatModelSelection {
  const now = input.now ?? Date.now();
  const { entries } = input;
  const isEntryModelValid = (entry: ProviderInstanceEntry | null, model: string): boolean =>
    entry !== null &&
    model.trim().length > 0 &&
    isProviderInstanceHealthy(entry) &&
    getModelQuotaStatus(entry, model, now) !== "exhausted";

  if (input.overrideSelection) {
    const matched = entries.find(
      (entry) => entry.instanceId === input.overrideSelection!.instanceId,
    );
    if (matched) {
      return {
        entry: matched,
        model: input.overrideSelection.model,
        source: "override",
        hasValidModel: isEntryModelValid(matched, input.overrideSelection.model),
      };
    }
  }

  if (input.lastSelected) {
    const matched = entries.find((entry) => entry.instanceId === input.lastSelected!.instanceId);
    if (
      matched &&
      isProviderInstanceHealthy(matched) &&
      getModelQuotaStatus(matched, input.lastSelected.model, now) !== "exhausted"
    ) {
      return {
        entry: matched,
        model: input.lastSelected.model,
        source: "lastSelected",
        hasValidModel: true,
      };
    }
  }

  const botProvider = input.botDefault?.provider?.trim();
  const botModel = input.botDefault?.model?.trim();
  if (botProvider) {
    const matchedEntries = matchProviderEntries(entries, botProvider).filter(
      isProviderInstanceHealthy,
    );
    for (const entry of matchedEntries) {
      const resolvedModel = resolveModelForHealthyEntry(entry, botModel, now);
      if (resolvedModel) {
        return {
          entry,
          model: resolvedModel,
          source: "botDefault",
          hasValidModel: true,
        };
      }
    }
  }

  if (input.systemDefaultSelection) {
    const matched = entries.find(
      (entry) => entry.instanceId === input.systemDefaultSelection!.instanceId,
    );
    if (
      matched &&
      isProviderInstanceHealthy(matched) &&
      getModelQuotaStatus(matched, input.systemDefaultSelection.model, now) !== "exhausted"
    ) {
      return {
        entry: matched,
        model: input.systemDefaultSelection.model,
        source: "systemDefault",
        hasValidModel: true,
      };
    }
  }

  const systemAuto = pickFirstValidModelWithQuota(entries, now);
  if (systemAuto) {
    const valid = isEntryModelValid(systemAuto.entry, systemAuto.model);
    return {
      entry: systemAuto.entry,
      model: systemAuto.model,
      source: valid ? "systemAuto" : "fallback",
      hasValidModel: valid,
    };
  }

  return {
    entry: null,
    model: botModel ?? "",
    source: "fallback",
    hasValidModel: false,
  };
}

export function useGlobalDefaultAgentModel(): ResolvedGlobalAgentModel {
  const activeEnvironment = useBotvisEnvironment();
  const environmentSettings = useEnvironmentSettings(activeEnvironment?.environmentId ?? null);
  const providersByEnvironment = useEnvironmentProviders();

  const serverProviders =
    (activeEnvironment?.serverConfig
      ? providersByEnvironment.get(activeEnvironment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;

  const entries = useMemo(
    () => providerInstanceEntriesFor(serverProviders, environmentSettings, null),
    [environmentSettings, serverProviders],
  );

  return useMemo(
    () => resolveGlobalDefaultAgentModel(environmentSettings.defaultModelSelection, entries),
    [entries, environmentSettings.defaultModelSelection],
  );
}
