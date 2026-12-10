import {
  defaultInstanceIdForDriver,
  isProviderAvailable,
  resolveProjectProviderInstanceEnabled,
  type ModelSelection,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type ServerSettings,
} from "@t3tools/contracts";

import { exhaustedUsageWindow, resolveNewThreadModelSelection } from "./usageLimits.ts";

export interface ProviderAccountQuotaSummary {
  readonly exhausted: boolean;
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly windowKind: ServerProviderUsageWindow["kind"];
  readonly windowDurationMins?: number | undefined;
  readonly windowLabel: string;
  readonly resetsAt?: string | undefined;
}

export interface SelectAutoSwitchSiblingAccountInput {
  readonly currentInstanceId: ProviderInstanceId;
  readonly model: string;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly now: number;
  readonly settings?:
    | Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">
    | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly excludedInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
  readonly cooldownUntilByInstance?: ReadonlyMap<ProviderInstanceId, number> | undefined;
}

export interface AutoSwitchSiblingAccountMatch {
  readonly provider: ServerProvider;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
}

/**
 * Distinct ACP Registry agents and custom OpenAI-compatible endpoints are not
 * interchangeable accounts of the same provider.
 */
export function isAutoSwitchableDriver(driver: ProviderDriverKind): boolean {
  return driver !== "acpRegistry" && driver !== "openaiCompatible";
}

function isWindowActiveForModel(
  window: ServerProviderUsageWindow,
  now: number,
  model?: string,
): boolean {
  if (
    window.resetsAt !== undefined &&
    Number.isFinite(Date.parse(window.resetsAt)) &&
    Date.parse(window.resetsAt) <= now
  ) {
    return false;
  }
  if (model === undefined) return true;
  if (window.modelIds !== undefined && !window.modelIds.includes(model)) return false;
  if (window.providerIds !== undefined && !window.providerIds.includes(model.split("/")[0] ?? "")) {
    return false;
  }
  return true;
}

const WINDOW_KIND_PRIORITY: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

function quotaWindowHorizonKey(window: ServerProviderUsageWindow): string {
  const mins = window.windowDurationMins;
  if (mins !== undefined && Number.isFinite(mins) && mins > 0) {
    if (mins % 1440 === 0) return `${mins / 1440}d`;
    if (mins % 60 === 0) return `${mins / 60}h`;
    return `${mins}m`;
  }
  switch (window.kind) {
    case "session":
      return "5h";
    case "weekly":
      return "7d";
    case "monthly":
      return "30d";
    default:
      return window.label.trim() || window.id;
  }
}

function toProviderAccountQuotaSummary(
  window: ServerProviderUsageWindow,
): ProviderAccountQuotaSummary {
  const usedPercent = Math.min(100, Math.max(0, Math.round(window.usedPercent)));
  return {
    exhausted: window.usedPercent >= 100,
    usedPercent,
    remainingPercent: Math.max(0, 100 - usedPercent),
    windowKind: window.kind,
    ...(window.windowDurationMins !== undefined
      ? { windowDurationMins: window.windowDurationMins }
      : {}),
    windowLabel: window.label,
    ...(window.resetsAt !== undefined ? { resetsAt: window.resetsAt } : {}),
  };
}

/**
 * Summarizes an account's active quota windows grouped by horizon (e.g. `5h`, `7d`),
 * keeping the most constrained window when a provider reports multiple buckets per horizon
 * (such as Antigravity's Gemini and Claude/3P pools or Claude's model-scoped weekly pools).
 */
export function summarizeProviderAccountQuotaWindows(
  provider: ServerProvider | undefined,
  now: number,
  model?: string,
): ReadonlyArray<ProviderAccountQuotaSummary> {
  const limits = provider?.usageLimits;
  if (!limits || limits.unavailable !== undefined || limits.windows.length === 0) return [];

  const activeWindows = limits.windows.filter((window) =>
    isWindowActiveForModel(window, now, model),
  );
  if (activeWindows.length === 0) return [];

  const byHorizon = new Map<string, ServerProviderUsageWindow>();
  for (const window of activeWindows) {
    const key = quotaWindowHorizonKey(window);
    const existing = byHorizon.get(key);
    if (!existing || window.usedPercent > existing.usedPercent) {
      byHorizon.set(key, window);
    }
  }

  return [...byHorizon.values()]
    .sort(
      (left, right) =>
        WINDOW_KIND_PRIORITY[left.kind] - WINDOW_KIND_PRIORITY[right.kind] ||
        (left.windowDurationMins ?? Number.POSITIVE_INFINITY) -
          (right.windowDurationMins ?? Number.POSITIVE_INFINITY),
    )
    .map(toProviderAccountQuotaSummary);
}

export function summarizeProviderAccountQuota(
  provider: ServerProvider | undefined,
  now: number,
  model?: string,
): ProviderAccountQuotaSummary | null {
  const limits = provider?.usageLimits;
  if (!limits || limits.unavailable !== undefined || limits.windows.length === 0) return null;

  const exhausted = exhaustedUsageWindow(provider, now, model);
  if (exhausted !== undefined) {
    return {
      exhausted: true,
      usedPercent: Math.min(100, Math.max(0, Math.round(exhausted.usedPercent))),
      remainingPercent: 0,
      windowKind: exhausted.kind,
      ...(exhausted.windowDurationMins !== undefined
        ? { windowDurationMins: exhausted.windowDurationMins }
        : {}),
      windowLabel: exhausted.label,
      ...(exhausted.resetsAt !== undefined ? { resetsAt: exhausted.resetsAt } : {}),
    };
  }

  const activeWindows = limits.windows.filter((window) =>
    isWindowActiveForModel(window, now, model),
  );
  if (activeWindows.length === 0) return null;

  // Prefer the shortest-horizon window (e.g. 5h session) unless another window is more constrained.
  const primary = [...activeWindows].sort(
    (left, right) =>
      WINDOW_KIND_PRIORITY[left.kind] - WINDOW_KIND_PRIORITY[right.kind] ||
      right.usedPercent - left.usedPercent,
  )[0]!;
  const bottleneck = [...activeWindows].sort(
    (left, right) =>
      right.usedPercent - left.usedPercent ||
      WINDOW_KIND_PRIORITY[left.kind] - WINDOW_KIND_PRIORITY[right.kind],
  )[0]!;
  const chosen = bottleneck.usedPercent >= 85 ? bottleneck : primary;
  const usedPercent = Math.min(100, Math.max(0, Math.round(chosen.usedPercent)));
  return {
    exhausted: false,
    usedPercent,
    remainingPercent: Math.max(0, 100 - usedPercent),
    windowKind: chosen.kind,
    ...(chosen.windowDurationMins !== undefined
      ? { windowDurationMins: chosen.windowDurationMins }
      : {}),
    windowLabel: chosen.label,
    ...(chosen.resetsAt !== undefined ? { resetsAt: chosen.resetsAt } : {}),
  };
}

function resolveCandidateModel(provider: ServerProvider, requestedModel: string): string | null {
  if (provider.models.length === 0) return requestedModel;
  const exact = provider.models.find((m) => m.slug === requestedModel);
  if (exact) return exact.slug;
  const fallback =
    provider.models.find((m) => m.isDefault && !m.isCustom) ??
    provider.models.find((m) => !m.isCustom) ??
    provider.models[0];
  return fallback?.slug ?? null;
}

function candidateRemainingScore(provider: ServerProvider, now: number, model: string): number {
  const limits = provider.usageLimits;
  if (!limits || limits.unavailable !== undefined || limits.windows.length === 0) {
    // Unknown quota (e.g. API key or not yet probed): prefer clearly healthy known accounts, beat near-empty ones.
    return 50;
  }
  const active = limits.windows.filter((window) => isWindowActiveForModel(window, now, model));
  if (active.length === 0) return 50;
  const maxUsed = Math.max(
    ...active.map((window) => Math.min(100, Math.max(0, window.usedPercent))),
  );
  return Math.max(0, 100 - maxUsed);
}

export function selectAutoSwitchSiblingAccount(
  input: SelectAutoSwitchSiblingAccountInput,
): AutoSwitchSiblingAccountMatch | null {
  const current = input.providers.find((entry) => entry.instanceId === input.currentInstanceId);
  if (!current || !isAutoSwitchableDriver(current.driver)) return null;

  const defaultId = defaultInstanceIdForDriver(current.driver);
  const candidates: Array<{
    readonly provider: ServerProvider;
    readonly model: string;
    readonly exactModelMatch: boolean;
    readonly isReady: boolean;
    readonly remainingScore: number;
    readonly isDefault: boolean;
    readonly order: number;
  }> = [];

  for (const [order, candidate] of input.providers.entries()) {
    if (candidate.instanceId === input.currentInstanceId) continue;
    if (candidate.driver !== current.driver) continue;
    if (input.excludedInstanceIds?.has(candidate.instanceId)) continue;
    const cooldownUntil = input.cooldownUntilByInstance?.get(candidate.instanceId) ?? 0;
    if (cooldownUntil > input.now) continue;
    if (
      !candidate.enabled ||
      !candidate.installed ||
      !isProviderAvailable(candidate) ||
      candidate.auth.status === "unauthenticated" ||
      candidate.status === "error"
    ) {
      continue;
    }
    if (
      input.settings &&
      !resolveProjectProviderInstanceEnabled(
        input.settings,
        input.projectId ?? null,
        candidate.instanceId,
      )
    ) {
      continue;
    }
    const targetModel = resolveCandidateModel(candidate, input.model);
    if (targetModel === null) continue;
    if (exhaustedUsageWindow(candidate, input.now, targetModel) !== undefined) continue;

    candidates.push({
      provider: candidate,
      model: targetModel,
      exactModelMatch: targetModel === input.model,
      isReady: candidate.status === "ready",
      remainingScore: candidateRemainingScore(candidate, input.now, targetModel),
      isDefault: candidate.instanceId === defaultId,
      order,
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort(
    (left, right) =>
      Number(right.exactModelMatch) - Number(left.exactModelMatch) ||
      Number(right.isReady) - Number(left.isReady) ||
      right.remainingScore - left.remainingScore ||
      Number(right.isDefault) - Number(left.isDefault) ||
      left.order - right.order,
  );

  const winner = candidates[0]!;
  return {
    provider: winner.provider,
    instanceId: winner.provider.instanceId,
    model: winner.model,
  };
}

export function resolveNewThreadModelSelectionWithAutoSwitch(input: {
  readonly defaultSelection: ModelSelection | null;
  readonly explicitSelection?: ModelSelection | null;
  readonly fallbackSelection: ModelSelection | null;
  readonly providers: readonly ServerProvider[];
  readonly now: number;
  readonly settings?: ServerSettings;
  readonly projectId?: ProjectId | null;
}) {
  const selection = input.explicitSelection ?? input.defaultSelection;
  if (
    !input.explicitSelection &&
    selection &&
    input.settings?.autoSwitchProviderAccounts === true
  ) {
    const provider = input.providers.find((entry) => entry.instanceId === selection.instanceId);
    const window = exhaustedUsageWindow(provider, input.now, selection.model);
    if (provider && window) {
      const sibling = selectAutoSwitchSiblingAccount({
        currentInstanceId: selection.instanceId,
        model: selection.model,
        providers: input.providers,
        now: input.now,
        settings: input.settings,
        projectId: input.projectId ?? null,
      });
      if (sibling) {
        return {
          selection: {
            ...selection,
            instanceId: sibling.instanceId,
            model: sibling.model,
          },
          fallback: { provider, resetsAt: window.resetsAt ?? null },
        };
      }
    }
  }
  return resolveNewThreadModelSelection(input);
}
