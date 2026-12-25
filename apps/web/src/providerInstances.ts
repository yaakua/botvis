import { pipe } from "effect/Function";
import {
  DEFAULT_MODEL_BY_PROVIDER,
  defaultInstanceIdForDriver,
  resolveProjectProviderInstanceEnabled,
  type ModelSelection,
  type ProjectId,
  type ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderModel,
  type ServerSettings,
  type ServerProviderState,
} from "@t3tools/contracts";
import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
  shouldShowInstanceBadge,
} from "@t3tools/client-runtime/state/provider-instance-display";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";

export { normalizeProviderAccentColor, shouldShowInstanceBadge };

/** Placeholder for untargetable drafts. Never persist or dispatch it; disable send until replaced. */
export const NO_PROVIDER_MODEL_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("t3code_no_provider"),
  model: "",
};

export interface ProviderInstanceEntry {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly continuationGroupKey?: string | undefined;
  readonly relayProvider?: string | undefined;
  readonly isCustomEndpoint?: boolean | undefined;
  readonly enabled: boolean;
  readonly installed: boolean;
  readonly status: ServerProviderState;
  readonly isDefault: boolean;
  readonly isAvailable: boolean;
  readonly snapshot: ServerProvider;
  readonly models: ReadonlyArray<ServerProviderModel>;
}

const KNOWN_BOTVIS_INSTANCE_IDS = new Set<string>([
  "codex_botvis",
  "codex_botvis_official",
  "claudeAgent_botvis",
  "claudeAgent_botvis_official",
]);

const KNOWN_GETTOKEN_INSTANCE_IDS = new Set<string>(["codex_gettoken", "claudeAgent_gettoken"]);

function normalizeRelayProvider(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "botvis" || trimmed === "gettoken") return trimmed;
  return undefined;
}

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

export function detectRelayProvider(input: {
  readonly instanceId: string;
  readonly configRelayProvider?: unknown;
  readonly endpointUrl?: unknown;
}): string | undefined {
  const explicit = normalizeRelayProvider(input.configRelayProvider);
  if (explicit) return explicit;

  const host = parseEndpointHostname(input.endpointUrl);
  if (host) {
    if (
      host === "tokenapi.youidian.com" ||
      host === "gateway.botvis.dev" ||
      host === "api.botvis.dev"
    ) {
      return "botvis";
    }
    if (
      host === "api.clawto.link" ||
      host === "api2.clawto.link" ||
      host === "api.gettoken.dev" ||
      host === "gettoken.dev" ||
      host.endsWith(".gettoken.dev")
    ) {
      return "gettoken";
    }
  }

  if (KNOWN_BOTVIS_INSTANCE_IDS.has(input.instanceId)) return "botvis";
  if (KNOWN_GETTOKEN_INSTANCE_IDS.has(input.instanceId)) return "gettoken";
  return undefined;
}

function isCustomEndpointUrl(driverKind: ProviderDriverKind, endpointUrl: unknown): boolean {
  if (driverKind === "openaiCompatible") return true;
  const host = parseEndpointHostname(endpointUrl);
  if (!host) return false;
  if (
    driverKind === "codex" &&
    (host === "api.openai.com" || host === "chatgpt.com" || host.endsWith(".openai.com"))
  ) {
    return false;
  }
  if (
    driverKind === "claudeAgent" &&
    (host === "api.anthropic.com" || host.endsWith(".anthropic.com"))
  ) {
    return false;
  }
  return driverKind === "codex" || driverKind === "claudeAgent";
}

/** Status dots share one corner per user, so a badge on one row can't move only that row's dot. */
export function hasInstanceBadge(entries: ReadonlyArray<ProviderInstanceEntry>): boolean {
  return entries.some((entry) => shouldShowInstanceBadge(entry, entries));
}

/**
 * Disabled instances may retain ready status until reconciliation. A warning still offers
 * the models of sub-providers that report no problem of their own.
 */
export function isProviderInstanceHealthy(entry: ProviderInstanceEntry): boolean {
  if (!entry.enabled || !entry.isAvailable) return false;
  if (entry.snapshot.auth.status === "unauthenticated") return false;
  if (!entry.installed) return false;
  if (entry.status === "ready") return true;
  if (entry.status !== "warning") return false;
  const usable = new Set(
    entry.snapshot.subProviders?.flatMap((subProvider) =>
      subProvider.unavailableReason === undefined ? [subProvider.name] : [],
    ),
  );
  return entry.models.some(
    (model) => model.subProvider !== undefined && usable.has(model.subProvider),
  );
}

/** Also true after a check that only failed or ran late: an earlier check's models stay offered. */
export function isProviderInstancePickerReady(entry: ProviderInstanceEntry): boolean {
  if (isProviderInstanceHealthy(entry)) return true;
  const { subProviders, auth, modelsRetained } = entry.snapshot;
  if (!entry.enabled || !entry.isAvailable || subProviders !== undefined) return false;
  if (modelsRetained === true) return true;
  // The sign-in was confirmed, so the warning is about something else, such as a late catalog.
  return (
    entry.status === "warning" &&
    entry.installed &&
    auth.status === "authenticated" &&
    entry.models.length > 0
  );
}

export function isProviderInstancePickerVisible(entry: ProviderInstanceEntry): boolean {
  return entry.enabled;
}

export function deriveProviderInstanceEntries(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ProviderInstanceEntry> {
  return providers.map((snapshot) => {
    const instanceId = snapshot.instanceId;
    const driverKind = snapshot.driver;
    const defaultId = defaultInstanceIdForDriver(driverKind);
    const isDefault = instanceId === defaultId;
    const relayProvider = detectRelayProvider({
      instanceId,
      endpointUrl: snapshot.auth?.endpoint,
    });
    const isCustomEndpoint =
      relayProvider !== undefined || isCustomEndpointUrl(driverKind, snapshot.auth?.endpoint);
    return {
      instanceId,
      driverKind,
      displayName: resolveProviderInstanceDisplayName(snapshot),
      accentColor: normalizeProviderAccentColor(snapshot.accentColor),
      ...(driverKind === "acpRegistry" && snapshot.iconUrl
        ? { acpRegistryIconUrl: snapshot.iconUrl }
        : {}),
      continuationGroupKey: snapshot.continuation?.groupKey,
      ...(relayProvider ? { relayProvider } : {}),
      ...(isCustomEndpoint ? { isCustomEndpoint: true } : {}),
      enabled: snapshot.enabled,
      installed: snapshot.installed,
      status: snapshot.status,
      isDefault,
      isAvailable: snapshot.availability !== "unavailable",
      snapshot,
      models: snapshot.models,
    } satisfies ProviderInstanceEntry;
  });
}

/** Instance ids repeat across environments; lookups must stay scoped. */
export function deriveProviderEntriesByEnvironment(
  providersByEnvironment: Iterable<
    readonly [
      string,
      ReadonlyArray<ServerProvider>,
      Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">?,
    ]
  >,
): ReadonlyMap<string, ReadonlyMap<string, ProviderInstanceEntry>> {
  const byEnvironment = new Map<string, ReadonlyMap<string, ProviderInstanceEntry>>();
  for (const [environmentId, providers, settings] of providersByEnvironment) {
    const derived = deriveProviderInstanceEntries(providers);
    const entries = settings ? brandProviderInstanceEntries(derived, settings) : derived;
    byEnvironment.set(
      environmentId,
      new Map(entries.map((entry) => [entry.instanceId as string, entry] as const)),
    );
  }
  return byEnvironment;
}

// The snapshot includes instances enabled by any project; machine settings alone do not.
export function brandProviderInstanceEntries(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  settings: Pick<ServerSettings, "providerInstances">,
): ReadonlyArray<ProviderInstanceEntry> {
  return entries.map((entry) => applyProviderInstanceBranding(entry, settings));
}

/** projectId applies project overrides; explicit null uses machine settings. */
export function applyProviderInstanceSettings(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  projectId: ProjectId | null,
): ReadonlyArray<ProviderInstanceEntry> {
  return entries.map((entry) => {
    const enabled = resolveProjectProviderInstanceEnabled(settings, projectId, entry.instanceId);
    return applyProviderInstanceBranding(
      enabled === entry.enabled ? entry : { ...entry, enabled },
      settings,
    );
  });
}

function applyProviderInstanceBranding(
  entry: ProviderInstanceEntry,
  settings: Pick<ServerSettings, "providerInstances">,
): ProviderInstanceEntry {
  const explicitInstance = Object.hasOwn(settings.providerInstances, entry.instanceId)
    ? settings.providerInstances[entry.instanceId]
    : undefined;
  const config =
    explicitInstance?.config !== null && typeof explicitInstance?.config === "object"
      ? (explicitInstance.config as Readonly<Record<string, unknown>>)
      : null;

  const relayProvider = detectRelayProvider({
    instanceId: entry.instanceId,
    configRelayProvider: config?.relayProvider,
    endpointUrl: config?.apiBaseUrl ?? entry.snapshot.auth?.endpoint,
  });
  const isCustomEndpoint =
    relayProvider !== undefined ||
    entry.isCustomEndpoint === true ||
    isCustomEndpointUrl(entry.driverKind, config?.apiBaseUrl ?? entry.snapshot.auth?.endpoint);

  let next = entry;
  if (
    relayProvider !== entry.relayProvider ||
    isCustomEndpoint !== Boolean(entry.isCustomEndpoint)
  ) {
    next = {
      ...next,
      ...(relayProvider ? { relayProvider } : { relayProvider: undefined }),
      ...(isCustomEndpoint ? { isCustomEndpoint: true } : { isCustomEndpoint: undefined }),
    };
  }

  if (next.driverKind !== "acpRegistry" || explicitInstance === undefined) return next;
  if (config?.source === "local") {
    return { ...next, acpRegistryAgentId: undefined, acpRegistryIconUrl: undefined };
  }
  const agentId = config?.agentId;
  const iconUrl = config?.registryIconUrl;
  return {
    ...next,
    ...(typeof agentId === "string" && agentId.trim()
      ? { acpRegistryAgentId: agentId.trim() }
      : {}),
    ...(typeof iconUrl === "string" && iconUrl.trim()
      ? { acpRegistryIconUrl: iconUrl.trim() }
      : {}),
  };
}

/** Picker order: each driver's default instance first, then its custom instances. */
export function providerInstanceEntriesFor(
  providers: ReadonlyArray<ServerProvider>,
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  projectId: ProjectId | null,
): ReadonlyArray<ProviderInstanceEntry> {
  return pipe(
    deriveProviderInstanceEntries(providers),
    (entries) => applyProviderInstanceSettings(entries, settings, projectId),
    sortProviderInstanceEntries,
  );
}

export function sortProviderInstanceEntries(
  entries: ReadonlyArray<ProviderInstanceEntry>,
): ReadonlyArray<ProviderInstanceEntry> {
  const byKind = new Map<ProviderDriverKind, ProviderInstanceEntry[]>();
  for (const entry of entries) {
    const bucket = byKind.get(entry.driverKind);
    if (bucket) {
      bucket.push(entry);
    } else {
      byKind.set(entry.driverKind, [entry]);
    }
  }
  const sorted: ProviderInstanceEntry[] = [];
  for (const bucket of byKind.values()) {
    const defaults = bucket.filter((entry) => entry.isDefault);
    const customs = bucket.filter((entry) => !entry.isDefault);
    sorted.push(...defaults, ...customs);
  }
  return sorted;
}

function getProviderInstanceEntry(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: ProviderInstanceId,
): ProviderInstanceEntry | undefined {
  return deriveProviderInstanceEntries(providers).find((entry) => entry.instanceId === instanceId);
}

export function getDefaultProviderInstanceModel(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: ProviderInstanceId,
): string | undefined {
  const entry = getProviderInstanceEntry(providers, instanceId);
  if (!entry) return undefined;
  return (
    entry.models.find((model) => model.isDefault && !model.isCustom)?.slug ??
    entry.models.find((model) => !model.isCustom)?.slug ??
    entry.models[0]?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[entry.driverKind]
  );
}

const isSelectableProviderInstanceEntry = (entry: ProviderInstanceEntry): boolean =>
  entry.enabled && entry.isAvailable;

export function isProviderInstanceRunnable(entry: ProviderInstanceEntry): boolean {
  return (
    isSelectableProviderInstanceEntry(entry) &&
    entry.status !== "error" &&
    entry.snapshot.auth.status !== "unauthenticated" &&
    (entry.installed || entry.snapshot.statusPending === true)
  );
}

export function isProviderInstanceIdRunnableForProject(
  providers: ReadonlyArray<ServerProvider>,
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides"> | undefined,
  projectId: ProjectId | null,
  instanceId: ProviderInstanceId | null | undefined,
): boolean {
  if (instanceId == null) return false;
  const entries = settings
    ? providerInstanceEntriesFor(providers, settings, projectId)
    : deriveProviderInstanceEntries(providers);
  const entry = entries.find((candidate) => candidate.instanceId === instanceId);
  return entry !== undefined && isProviderInstanceRunnable(entry);
}

export function resolveSelectableProviderInstanceEntry(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  instanceId: ProviderInstanceId | undefined,
): ProviderInstanceEntry | undefined {
  if (instanceId !== undefined) {
    const requested = entries.find((entry) => entry.instanceId === instanceId);
    if (
      requested &&
      isSelectableProviderInstanceEntry(requested) &&
      requested.snapshot.auth.status !== "unauthenticated" &&
      (requested.installed || requested.snapshot.statusPending === true)
    ) {
      return requested;
    }
  }
  return entries.find(isProviderInstanceHealthy) ?? entries.find(isProviderInstanceRunnable);
}

export function resolveSelectableProviderInstance(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: ProviderInstanceId | undefined,
): ProviderInstanceId | undefined {
  const entries = deriveProviderInstanceEntries(providers);
  return resolveSelectableProviderInstanceEntry(entries, instanceId)?.instanceId;
}

export function resolveDefaultProviderModelSelection(
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection | null | undefined,
): ModelSelection | null {
  const instanceId = resolveSelectableProviderInstance(providers, selection?.instanceId);
  if (instanceId === undefined) return null;
  if (selection?.instanceId === instanceId) return selection;
  const model = getDefaultProviderInstanceModel(providers, instanceId);
  return model ? { instanceId, model } : null;
}

export function resolveProjectDefaultProviderModelSelection(
  providers: ReadonlyArray<ServerProvider>,
  settings: ServerSettings,
  projectId: ProjectId | null,
  now: number = Date.now(),
): ModelSelection | null {
  const entries = providerInstanceEntriesFor(providers, settings, projectId);
  const isRelayOrCustom = (candidate: ProviderInstanceEntry): boolean =>
    candidate.relayProvider !== undefined || candidate.isCustomEndpoint === true;
  const nativeEntries = entries.filter((candidate) => !isRelayOrCustom(candidate));
  const firstNativeDriver = nativeEntries[0]?.driverKind;
  const firstDriverEntries = firstNativeDriver
    ? nativeEntries.filter((candidate) => candidate.driverKind === firstNativeDriver)
    : [];
  const isHealthyWithQuota = (candidate: ProviderInstanceEntry): boolean => {
    if (!isProviderInstanceHealthy(candidate)) return false;
    const candidateModel = getDefaultProviderInstanceModel(providers, candidate.instanceId);
    return exhaustedUsageWindow(candidate.snapshot, now, candidateModel) === undefined;
  };
  // Matches resolveComposerProviderSelection: healthy providers win before degraded fallbacks,
  // and non-exhausted accounts win before rate-limited/exhausted ones within the same driver.
  // Keep credit-billed relays and custom endpoints out of native driver auto-selection unless
  // no native provider is healthy.
  const entry =
    firstDriverEntries.find(isHealthyWithQuota) ??
    firstDriverEntries.find(isProviderInstanceHealthy) ??
    nativeEntries.find(isHealthyWithQuota) ??
    nativeEntries.find(isProviderInstanceHealthy) ??
    entries.find(isHealthyWithQuota) ??
    entries.find(isProviderInstanceHealthy) ??
    resolveSelectableProviderInstanceEntry(firstDriverEntries, undefined) ??
    resolveSelectableProviderInstanceEntry(nativeEntries, undefined) ??
    resolveSelectableProviderInstanceEntry(entries, undefined);
  const model = entry ? getDefaultProviderInstanceModel(providers, entry.instanceId) : undefined;
  return entry && model ? { instanceId: entry.instanceId, model } : null;
}
