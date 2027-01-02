import {
  defaultInstanceIdForDriver,
  isProviderAvailable,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  type ModelSelection,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type ServerSettings,
} from "@t3tools/contracts";

import {
  antigravityQuotaPool,
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
  differentAntigravityQuotaPools,
  exhaustedUsageWindow,
  isModelUnavailableOnProvider,
  isProviderRateLimited,
  resolveNewThreadModelSelection,
  resolveUsageLimitModelSlug,
  usageWindowAppliesToModel,
} from "./usageLimits.ts";

export { isProviderRateLimited } from "./usageLimits.ts";

/** Synthetic continuation prompt sent when switching accounts after a usage limit failure. */
export const ACCOUNT_SWITCH_CONTINUATION_PROMPT = "Continue and complete the previous request.";

export interface ProviderAccountQuotaSummary {
  readonly exhausted: boolean;
  /** True when blocked only by a runtime rate-limit cooldown (`rateLimitedUntil`) rather than an exhausted quota window. */
  readonly rateLimited?: boolean | undefined;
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
  /**
   * When true, only consider sibling accounts that advertise `model` (by slug or alias) or have
   * not finished loading their catalog yet, instead of falling back to another model.
   */
  readonly requireExactModel?: boolean | undefined;
}

export interface AutoSwitchSiblingAccountMatch {
  readonly provider: ServerProvider;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
}

const KNOWN_BOTVIS_RELAY_INSTANCE_IDS = new Set<string>([
  "codex_botvis",
  "codex_botvis_official",
  "claudeAgent_botvis",
  "claudeAgent_botvis_official",
]);

export function isBotvisRelay(provider: Pick<ServerProvider, "instanceId" | "auth">): boolean {
  return isBotvisRelayEndpoint(provider.instanceId, provider.auth?.endpoint);
}

export function isBotvisRelayEndpoint(instanceId: string, endpoint?: unknown): boolean {
  const host = parseEndpointHostname(endpoint);
  return (
    KNOWN_BOTVIS_RELAY_INSTANCE_IDS.has(instanceId) ||
    host === "tokenapi.youidian.com" ||
    host === "gateway.botvis.dev" ||
    host === "api.botvis.dev"
  );
}

const KNOWN_GETTOKEN_RELAY_INSTANCE_IDS = new Set<string>([
  "codex_gettoken",
  "claudeAgent_gettoken",
]);

function parseEndpointHostname(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isCustomEndpointHostname(driver: ProviderDriverKind, host: string): boolean {
  if (
    host === "tokenapi.youidian.com" ||
    host === "gateway.botvis.dev" ||
    host === "api.clawto.link" ||
    host === "api2.clawto.link" ||
    host === "api.gettoken.dev" ||
    host === "gettoken.dev" ||
    host.endsWith(".gettoken.dev")
  ) {
    return true;
  }
  if (
    driver === "codex" &&
    (host === "api.openai.com" || host === "chatgpt.com" || host.endsWith(".openai.com"))
  ) {
    return false;
  }
  if (
    driver === "claudeAgent" &&
    (host === "api.anthropic.com" || host.endsWith(".anthropic.com"))
  ) {
    return false;
  }
  return driver === "codex" || driver === "claudeAgent";
}

/**
 * Distinct ACP Registry agents and custom OpenAI-compatible endpoints are not
 * interchangeable accounts of the same provider.
 */
function isProviderVerificationRequired(
  provider: Pick<ServerProvider, "usageLimits"> | undefined,
): boolean {
  return provider?.usageLimits?.unavailable?.verificationRequired === true;
}

export function isAutoSwitchableDriver(driver: ProviderDriverKind): boolean {
  return driver !== "acpRegistry" && driver !== "openaiCompatible";
}

/**
 * True when an instance represents a credit-billed relay (Botvis / GetToken) or custom API
 * endpoint rather than a first-party provider account. Such instances belong to separate
 * billing/model groups and must never participate in automatic same-driver account switching.
 */
function isIsolatedProviderInstance(
  provider: Pick<ServerProvider, "instanceId" | "driver"> & {
    readonly auth?: Pick<ServerProvider["auth"], "type" | "endpoint"> | undefined;
  },
  settings?: Pick<ServerSettings, "providerInstances"> | null | undefined,
): boolean {
  if (!isAutoSwitchableDriver(provider.driver)) return true;

  const instanceId = String(provider.instanceId);
  if (
    KNOWN_BOTVIS_RELAY_INSTANCE_IDS.has(instanceId) ||
    KNOWN_GETTOKEN_RELAY_INSTANCE_IDS.has(instanceId)
  ) {
    return true;
  }

  if (provider.auth?.type === "customEndpoint") {
    return true;
  }

  const configured = settings?.providerInstances?.[provider.instanceId];
  const config =
    configured?.config !== null && typeof configured?.config === "object"
      ? (configured.config as Readonly<Record<string, unknown>>)
      : null;

  if (typeof config?.relayProvider === "string" && config.relayProvider.trim().length > 0) {
    return true;
  }

  const endpointUrl = config?.apiBaseUrl ?? provider.auth?.endpoint;
  const host = parseEndpointHostname(endpointUrl);
  if (host && isCustomEndpointHostname(provider.driver, host)) {
    return true;
  }

  return false;
}

export function isAutoSwitchableProviderInstance(
  provider: Pick<ServerProvider, "instanceId" | "driver"> & {
    readonly auth?: Pick<ServerProvider["auth"], "type" | "endpoint"> | undefined;
  },
  settings?: Pick<ServerSettings, "providerInstances"> | null | undefined,
): boolean {
  return !isIsolatedProviderInstance(provider, settings);
}

export function hasOtherSameDriverProviderAccounts(input: {
  readonly currentInstanceId: ProviderInstanceId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings?:
    | Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">
    | undefined;
  readonly projectId?: ProjectId | null | undefined;
}): boolean {
  const current = input.providers.find((entry) => entry.instanceId === input.currentInstanceId);
  if (!current || !isAutoSwitchableProviderInstance(current, input.settings)) return false;

  return input.providers.some((candidate) => {
    if (candidate.instanceId === input.currentInstanceId) return false;
    if (candidate.driver !== current.driver) return false;
    if (!isAutoSwitchableProviderInstance(candidate, input.settings)) return false;
    if (
      !candidate.enabled ||
      !candidate.installed ||
      !isProviderAvailable(candidate) ||
      candidate.auth.status === "unauthenticated" ||
      candidate.status === "error" ||
      isProviderVerificationRequired(candidate)
    ) {
      return false;
    }
    if (
      input.settings &&
      !resolveProjectProviderInstanceEnabled(
        input.settings,
        input.projectId ?? null,
        candidate.instanceId,
      )
    ) {
      return false;
    }
    return true;
  });
}

function isWindowActiveForModel(
  provider: ServerProvider | undefined,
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
  return usageWindowAppliesToModel(provider, window, model);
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
    isWindowActiveForModel(provider, window, now, model),
  );
  return summarizeQuotaWindows(activeWindows);
}

export function summarizeAntigravityQuotaPools(
  provider: ServerProvider,
  now: number,
  model?: string,
) {
  const limits = provider.usageLimits;
  if (provider.driver !== "antigravity" || !limits || limits.unavailable) return [];
  const activePool = antigravityQuotaPool(resolveUsageLimitModelSlug(provider, model));
  return (["gemini", "3p"] as const).flatMap((pool) => {
    const active = pool === activePool;
    const windows = summarizeQuotaWindows(
      limits.windows.filter(
        (window) =>
          antigravityQuotaPool(window.id) === pool &&
          isWindowActiveForModel(provider, window, now, active ? model : undefined),
      ),
    );
    return windows.length > 0 ? [{ pool, active, windows }] : [];
  });
}

function summarizeQuotaWindows(activeWindows: readonly ServerProviderUsageWindow[]) {
  const byHorizon = new Map<string, ServerProviderUsageWindow>();
  for (const window of activeWindows) {
    const key = quotaWindowHorizonKey(window);
    const existing = byHorizon.get(key);
    if (
      !existing ||
      window.usedPercent > existing.usedPercent ||
      (window.usedPercent === existing.usedPercent && !existing.resetsAt && window.resetsAt)
    ) {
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
  const exhausted = exhaustedUsageWindow(provider, now, model);
  if (exhausted !== undefined) {
    return {
      exhausted: true,
      ...(exhausted.id === "rate_limit" ? { rateLimited: true } : {}),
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

  const limits = provider?.usageLimits;
  if (!limits || limits.unavailable !== undefined || limits.windows.length === 0) return null;

  const activeWindows = limits.windows.filter((window) =>
    isWindowActiveForModel(provider, window, now, model),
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

function resolveCandidateModel(
  provider: ServerProvider,
  requestedModel: string,
  requireExactModel: boolean,
): {
  readonly model: string;
  readonly exactModelMatch: boolean;
  readonly catalogConfirmed: boolean;
} | null {
  const slug = requestedModel.trim();
  if (provider.models.length === 0 || provider.modelsPending === true) {
    return { model: requestedModel, exactModelMatch: true, catalogConfirmed: false };
  }
  const exact = provider.models.find((m) => m.slug === slug || m.aliases?.includes(slug));
  if (exact) {
    return { model: exact.slug, exactModelMatch: true, catalogConfirmed: true };
  }
  if (requireExactModel && isModelUnavailableOnProvider(provider, slug)) {
    return null;
  }
  const fallback =
    provider.models.find((m) => m.isDefault && !m.isCustom) ??
    provider.models.find((m) => !m.isCustom) ??
    provider.models[0];
  return fallback ? { model: fallback.slug, exactModelMatch: false, catalogConfirmed: true } : null;
}

function candidateRemainingScore(provider: ServerProvider, now: number, model: string): number {
  if (isProviderRateLimited(provider, now, model)) return 0;
  const limits = provider.usageLimits;
  if (!limits || limits.unavailable !== undefined || limits.windows.length === 0) {
    // Unknown quota (e.g. API key or not yet probed): prefer clearly healthy known accounts, beat near-empty ones.
    return 50;
  }
  const active = limits.windows.filter((window) =>
    isWindowActiveForModel(provider, window, now, model),
  );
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
  if (!current || !isAutoSwitchableProviderInstance(current, input.settings)) return null;

  const requestedModel =
    current.driver === "antigravity"
      ? (resolveUsageLimitModelSlug(current, input.model) ?? input.model)
      : input.model;
  const requireExactModel =
    input.requireExactModel === true ||
    (current.driver === "antigravity" && antigravityQuotaPool(requestedModel) !== undefined);
  const defaultId = defaultInstanceIdForDriver(current.driver);
  const candidates: Array<{
    readonly provider: ServerProvider;
    readonly model: string;
    readonly exactModelMatch: boolean;
    readonly catalogConfirmed: boolean;
    readonly isReady: boolean;
    readonly remainingScore: number;
    readonly isDefault: boolean;
    readonly order: number;
  }> = [];

  for (const [order, candidate] of input.providers.entries()) {
    if (candidate.instanceId === input.currentInstanceId) continue;
    if (candidate.driver !== current.driver) continue;
    if (!isAutoSwitchableProviderInstance(candidate, input.settings)) continue;
    if (input.excludedInstanceIds?.has(candidate.instanceId)) continue;
    const cooldownUntil = input.cooldownUntilByInstance?.get(candidate.instanceId) ?? 0;
    if (cooldownUntil > input.now) continue;
    if (
      !candidate.enabled ||
      !candidate.installed ||
      !isProviderAvailable(candidate) ||
      candidate.auth.status === "unauthenticated" ||
      candidate.status === "error" ||
      isProviderVerificationRequired(candidate)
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
    const resolved = resolveCandidateModel(candidate, requestedModel, requireExactModel);
    if (resolved === null) continue;
    if (exhaustedUsageWindow(candidate, input.now, resolved.model) !== undefined) continue;

    candidates.push({
      provider: candidate,
      model: resolved.model,
      exactModelMatch: resolved.exactModelMatch,
      catalogConfirmed: resolved.catalogConfirmed,
      isReady: candidate.status === "ready",
      remainingScore: candidateRemainingScore(candidate, input.now, resolved.model),
      isDefault: candidate.instanceId === defaultId,
      order,
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort(
    (left, right) =>
      Number(right.exactModelMatch) - Number(left.exactModelMatch) ||
      Number(right.catalogConfirmed) - Number(left.catalogConfirmed) ||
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

export function resolveUsageLimitRecoveryAccountSelection(input: {
  readonly rateLimitedSelection: ModelSelection;
  readonly draftSelection?: ModelSelection | null | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly now: number;
  readonly settings?:
    | Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">
    | undefined;
  readonly projectId?: ProjectId | null | undefined;
}): AutoSwitchSiblingAccountMatch | null {
  const { rateLimitedSelection, draftSelection, providers, now, settings, projectId } = input;
  const currentProvider = providers.find(
    (entry) => entry.instanceId === rateLimitedSelection.instanceId,
  );
  if (
    currentProvider &&
    draftSelection &&
    draftSelection.instanceId !== rateLimitedSelection.instanceId &&
    isAutoSwitchableProviderInstance(currentProvider, settings)
  ) {
    const draftProvider = providers.find((entry) => entry.instanceId === draftSelection.instanceId);
    if (
      draftProvider &&
      draftProvider.driver === currentProvider.driver &&
      isAutoSwitchableProviderInstance(draftProvider, settings) &&
      draftProvider.enabled &&
      draftProvider.installed &&
      isProviderAvailable(draftProvider) &&
      draftProvider.auth.status !== "unauthenticated" &&
      draftProvider.status !== "error" &&
      !isProviderVerificationRequired(draftProvider) &&
      (!settings ||
        resolveProjectProviderInstanceEnabled(
          settings,
          projectId ?? null,
          draftProvider.instanceId,
        )) &&
      !isProviderRateLimited(draftProvider, now, draftSelection.model) &&
      exhaustedUsageWindow(draftProvider, now, draftSelection.model) === undefined &&
      !isModelUnavailableOnProvider(draftProvider, draftSelection.model)
    ) {
      return {
        provider: draftProvider,
        instanceId: draftProvider.instanceId,
        model: draftSelection.model,
      };
    }
  }
  return selectAutoSwitchSiblingAccount({
    currentInstanceId: rateLimitedSelection.instanceId,
    model: rateLimitedSelection.model,
    providers,
    now,
    settings,
    projectId,
  });
}

export function isUsageLimitBlockedThread(input: {
  readonly status?: string | null | undefined;
  readonly lastErrorClass?: string | null | undefined;
  readonly lastErrorCode?: string | null | undefined;
  readonly latestRunId?: string | null | undefined;
  readonly settledOverride?: string | null | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly deletedAt?: string | null | undefined;
  readonly hasPendingRequest?: boolean | undefined;
}): boolean {
  if (input.status !== "failed") return false;
  if (!input.latestRunId) return false;
  if (input.settledOverride === "settled") return false;
  if (input.archivedAt != null || input.deletedAt != null) return false;
  if (input.hasPendingRequest === true) return false;
  const chatGptLimit =
    input.lastErrorCode === CHATGPT_USAGE_LIMIT_CODE ||
    input.lastErrorCode === CHATGPT_WORKSPACE_USAGE_LIMIT_CODE;
  return input.lastErrorClass === "usage_limit" || chatGptLimit;
}

/**
 * Decides whether explicitly selecting `nextSelection` on a thread blocked by a usage limit
 * should immediately dispatch a continuation turn instead of waiting for manual input.
 */
export function shouldAutoContinueAfterUsageLimitSelectionChange(input: {
  readonly threadBlocked: boolean;
  readonly canContinue: boolean;
  readonly rateLimitedSelection: ModelSelection;
  readonly nextSelection: ModelSelection;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly now: number;
  readonly settings?:
    | Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">
    | undefined;
  readonly projectId?: ProjectId | null | undefined;
}): boolean {
  if (!input.threadBlocked || !input.canContinue) return false;
  const { rateLimitedSelection, nextSelection, providers, now, settings, projectId } = input;
  const nextProvider = providers.find((entry) => entry.instanceId === nextSelection.instanceId);
  if (!nextProvider) return false;
  if (
    !nextProvider.enabled ||
    !nextProvider.installed ||
    !isProviderAvailable(nextProvider) ||
    nextProvider.auth.status === "unauthenticated" ||
    nextProvider.status === "error" ||
    isProviderVerificationRequired(nextProvider)
  ) {
    return false;
  }
  if (settings) {
    const projectOverride =
      projectId == null
        ? undefined
        : settings.projectSettingsOverrides[projectId]?.providerInstances?.[nextProvider.instanceId]
            ?.enabled;
    if (projectOverride === false) return false;
    if (
      projectOverride === undefined &&
      Object.hasOwn(settings.providerInstances, nextProvider.instanceId)
    ) {
      const instanceConfig = settings.providerInstances[nextProvider.instanceId];
      if (instanceConfig !== undefined && !resolveProviderInstanceEnabled(instanceConfig)) {
        return false;
      }
    }
  }
  if (isProviderRateLimited(nextProvider, now, nextSelection.model)) return false;
  if (exhaustedUsageWindow(nextProvider, now, nextSelection.model) !== undefined) return false;
  if (isModelUnavailableOnProvider(nextProvider, nextSelection.model)) return false;

  if (nextSelection.instanceId === rateLimitedSelection.instanceId) {
    // Switching models on the same account only clears the limit when it leaves the exhausted
    // quota pool (for example Antigravity Gemini vs Claude/GPT, or a model-scoped weekly limit).
    if (nextProvider.driver === "antigravity") {
      const prevModel = resolveUsageLimitModelSlug(nextProvider, rateLimitedSelection.model);
      const nextModel = resolveUsageLimitModelSlug(nextProvider, nextSelection.model);
      if (differentAntigravityQuotaPools(prevModel, nextModel)) {
        return true;
      }
    }
    return exhaustedUsageWindow(nextProvider, now, rateLimitedSelection.model) !== undefined;
  }

  return true;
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
    const modelUnavailable = isModelUnavailableOnProvider(provider, selection.model);
    const verificationRequired = isProviderVerificationRequired(provider);
    if (provider && (window || modelUnavailable || verificationRequired)) {
      const switchAccount = (target: ModelSelection) => {
        const sibling = selectAutoSwitchSiblingAccount({
          currentInstanceId: target.instanceId,
          model: target.model,
          providers: input.providers,
          now: input.now,
          settings: input.settings,
          projectId: input.projectId ?? null,
          requireExactModel: modelUnavailable && !window && !verificationRequired,
        });
        return (
          sibling && {
            selection: { ...target, instanceId: sibling.instanceId, model: sibling.model },
            fallback: { provider, resetsAt: window?.resetsAt ?? null },
          }
        );
      };
      const primary = switchAccount(selection);
      if (primary) return primary;

      const secondary = input.fallbackSelection;
      const secondaryProvider = secondary
        ? input.providers.find(
            (entry) => entry.instanceId === secondary.instanceId && entry.driver === "antigravity",
          )
        : undefined;
      if (
        window &&
        provider.driver === "antigravity" &&
        secondary &&
        secondaryProvider &&
        input.settings.fallbackModelAccountMode === "auto" &&
        differentAntigravityQuotaPools(
          resolveUsageLimitModelSlug(provider, selection.model),
          resolveUsageLimitModelSlug(secondaryProvider, secondary.model),
        )
      ) {
        const direct = resolveNewThreadModelSelection(input);
        return direct.fallback ? direct : (switchAccount(secondary) ?? direct);
      }
    }
  }
  return resolveNewThreadModelSelection(input);
}
