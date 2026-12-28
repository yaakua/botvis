import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  inferModelVendor,
  resolveConsumptionSpeed,
  resolveRelayExecutionDriver,
} from "./modelVendor.ts";

export type ModelPickerRelayKind = "botvis" | "gettoken";

const KNOWN_BOTVIS_INSTANCE_IDS = new Set<string>([
  "codex_botvis",
  "codex_botvis_official",
  "claudeAgent_botvis",
  "claudeAgent_botvis_official",
]);

const KNOWN_GETTOKEN_INSTANCE_IDS = new Set<string>(["codex_gettoken", "claudeAgent_gettoken"]);

function normalizeRelayProvider(value: unknown): ModelPickerRelayKind | undefined {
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
}): ModelPickerRelayKind | undefined {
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

export function isCustomEndpointUrl(driverKind: string, endpointUrl: unknown): boolean {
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

export function resolveProviderInstanceRelayMeta(
  provider: Pick<ServerProvider, "instanceId" | "driver"> & {
    readonly auth?: Pick<ServerProvider["auth"], "type" | "endpoint"> | undefined;
  },
  settings?: Pick<ServerSettings, "providerInstances"> | null | undefined,
): {
  readonly relayProvider?: ModelPickerRelayKind | undefined;
  readonly isCustomEndpoint: boolean;
} {
  const explicitInstance =
    settings && Object.hasOwn(settings.providerInstances, provider.instanceId)
      ? settings.providerInstances[provider.instanceId]
      : undefined;
  const config =
    explicitInstance?.config !== null && typeof explicitInstance?.config === "object"
      ? (explicitInstance.config as Readonly<Record<string, unknown>>)
      : null;

  const endpointUrl = config?.apiBaseUrl ?? provider.auth?.endpoint;
  const relayProvider = detectRelayProvider({
    instanceId: String(provider.instanceId),
    configRelayProvider: config?.relayProvider,
    endpointUrl,
  });
  const isCustomEndpoint =
    relayProvider !== undefined ||
    provider.auth?.type === "customEndpoint" ||
    isCustomEndpointUrl(provider.driver, endpointUrl);

  return {
    ...(relayProvider ? { relayProvider } : {}),
    isCustomEndpoint,
  };
}

export function modelPickerGroupKeyForProvider(input: {
  readonly driverKind: string;
  readonly instanceId: string;
  readonly relayProvider?: string | undefined;
  readonly isCustomEndpoint?: boolean | undefined;
  readonly acpRegistryAgentId?: string | undefined;
}): string {
  if (input.relayProvider === "botvis") {
    return "relay:botvis";
  }
  if (input.relayProvider === "gettoken") {
    return "relay:gettoken";
  }
  if (input.driverKind === "acpRegistry") {
    return input.acpRegistryAgentId
      ? `acp:${input.acpRegistryAgentId}`
      : `instance:${input.instanceId}`;
  }
  if (input.driverKind === "openaiCompatible" || input.isCustomEndpoint) {
    return `instance:${input.instanceId}`;
  }
  return `driver:${input.driverKind}`;
}

/**
 * Surfaces Botvis relay right after Favorites, followed by GetToken, then native providers,
 * and finally custom API endpoints.
 */
export function modelPickerGroupOrderWeight(input: {
  readonly relayKind?: ModelPickerRelayKind | undefined;
  readonly isCustomEndpointGroup?: boolean | undefined;
}): number {
  if (input.relayKind === "botvis") return 0;
  if (input.relayKind === "gettoken") return 1;
  if (input.isCustomEndpointGroup) return 3;
  return 2;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pushUniqueSourcePart(parts: string[], raw: string | null | undefined): void {
  const trimmed = raw?.trim();
  if (!trimmed) return;
  const lower = trimmed.toLowerCase();
  if (parts.some((existing) => existing.toLowerCase() === lower)) return;
  parts.push(trimmed);
}

/**
 * Strips the redundant provider prefix (e.g. "Codex - ") when the user is already
 * inside that provider's account switcher, falling back to email or displayName.
 */
export function formatProviderAccountShortLabel(input: {
  readonly displayName: string;
  readonly email?: string | undefined;
  readonly groupLabel: string;
  readonly instanceId: string;
}): string {
  const rawName = input.displayName.trim();
  const email = input.email?.trim();
  const normalizedGroup = input.groupLabel.trim();

  if (rawName.toLowerCase() === normalizedGroup.toLowerCase()) {
    return email || rawName;
  }

  if (
    email &&
    normalizedGroup.length > 0 &&
    new RegExp(`^${escapeRegExp(normalizedGroup)}\\s*\\(\\.[^)]+\\)$`, "i").test(rawName)
  ) {
    return email;
  }

  if (normalizedGroup.length > 0) {
    const prefixPattern = new RegExp(
      `^${escapeRegExp(normalizedGroup)}\\s*[-·:\\u2013\\u2014]\\s*`,
      "i",
    );
    const stripped = rawName.replace(prefixPattern, "").trim();
    if (stripped.length > 0) {
      return stripped;
    }
  }

  return rawName || email || input.instanceId;
}

/**
 * Formats a concise agent / provider / account / channel subtitle for cross-agent views
 * (such as Favorites and global model search) so identically named models can be told apart.
 */
export function formatModelPickerSourceLabel(input: {
  readonly driverKind: string;
  readonly displayName: string;
  readonly instanceId: string;
  readonly email?: string | undefined;
  readonly relayProvider?: string | undefined;
  readonly isCustomEndpoint?: boolean | undefined;
  readonly hasMultipleAccountsInGroup?: boolean | undefined;
  readonly channelLabel?: string | undefined;
  readonly channelRouteKey?: string | undefined;
  readonly subProvider?: string | undefined;
  readonly slug?: string | undefined;
}): string {
  const parts: string[] = [];
  const driverLabel =
    input.driverKind !== "acpRegistry" && input.driverKind !== "openaiCompatible"
      ? PROVIDER_DISPLAY_NAMES[input.driverKind as ProviderDriverKind]
      : undefined;
  const slugRoute =
    input.relayProvider === "gettoken" && input.slug?.includes("/")
      ? input.slug.slice(0, input.slug.indexOf("/"))
      : undefined;
  const channel = input.channelLabel?.trim() || input.channelRouteKey?.trim() || slugRoute?.trim();

  if (input.relayProvider === "botvis") {
    pushUniqueSourcePart(parts, "Botvis");
    pushUniqueSourcePart(parts, driverLabel);
    pushUniqueSourcePart(parts, channel);
    pushUniqueSourcePart(parts, input.subProvider);
    return parts.join(" · ");
  }

  if (input.relayProvider === "gettoken") {
    pushUniqueSourcePart(parts, "GetToken");
    pushUniqueSourcePart(parts, driverLabel);
    pushUniqueSourcePart(parts, channel);
    pushUniqueSourcePart(parts, input.subProvider);
    return parts.join(" · ");
  }

  if (input.driverKind === "openaiCompatible" || input.isCustomEndpoint === true) {
    const displayName = input.displayName.trim();
    pushUniqueSourcePart(parts, displayName);
    if (driverLabel && !displayName.toLowerCase().includes(driverLabel.toLowerCase())) {
      pushUniqueSourcePart(parts, driverLabel);
    }
    pushUniqueSourcePart(parts, channel);
    pushUniqueSourcePart(parts, input.subProvider);
    return parts.join(" · ");
  }

  if (input.driverKind === "acpRegistry") {
    pushUniqueSourcePart(parts, input.displayName);
    pushUniqueSourcePart(parts, channel);
    pushUniqueSourcePart(parts, input.subProvider);
    return parts.join(" · ");
  }

  const groupLabel = driverLabel ?? input.displayName.trim();
  pushUniqueSourcePart(parts, groupLabel);
  const shortAccount = formatProviderAccountShortLabel({
    displayName: input.displayName,
    email: input.email,
    groupLabel,
    instanceId: input.instanceId,
  });
  const hasCustomDisplayName = input.displayName.trim().toLowerCase() !== groupLabel.toLowerCase();
  if (input.hasMultipleAccountsInGroup || hasCustomDisplayName) {
    pushUniqueSourcePart(parts, shortAccount);
  }
  pushUniqueSourcePart(parts, channel);
  pushUniqueSourcePart(parts, input.subProvider);
  return parts.join(" · ");
}

export interface RelayCatalogModelLike {
  readonly slug: string;
  readonly label: string;
  readonly instanceId: string;
  readonly driverKind: string;
  readonly vendor?: string | undefined;
  readonly rateMultiplier?: number | undefined;
  readonly rateDescription?: string | undefined;
  readonly channelLabel?: string | undefined;
  readonly channelRouteKey?: string | undefined;
  readonly channelBaseModel?: string | undefined;
  readonly channelDescription?: string | undefined;
  readonly isDefaultChannel?: boolean | undefined;
}

export interface BuildUnifiedRelayCatalogInput<T extends RelayCatalogModelLike> {
  readonly relayKind: ModelPickerRelayKind;
  readonly models: ReadonlyArray<T>;
  readonly activeInstanceId?: string | null | undefined;
  readonly activeModelSlug?: string | null | undefined;
}

export interface UnifiedRelayCatalog<T> {
  readonly models: ReadonlyArray<T>;
  readonly channelsByBaseModel: ReadonlyMap<string, ReadonlyArray<T>>;
}

function getTokenBaseModelName(
  model: Pick<RelayCatalogModelLike, "slug" | "channelRouteKey" | "channelBaseModel">,
): string {
  if (model.channelBaseModel) return model.channelBaseModel;
  if (model.channelRouteKey && !model.slug.startsWith(`${model.channelRouteKey}/`)) {
    return model.slug;
  }
  const slashIndex = model.slug.indexOf("/");
  return slashIndex >= 0 ? model.slug.slice(slashIndex + 1) : model.slug;
}

export function getTokenBaseModelKey(
  model: Pick<RelayCatalogModelLike, "slug" | "channelRouteKey" | "channelBaseModel">,
): string {
  return getTokenBaseModelName(model).trim().toLowerCase();
}

/**
 * Resolves the user-facing channel label for relay model rows on PC and Mobile:
 * Botvis models with explicit route metadata always show their line name even when single-route.
 */
export function resolveRelayModelRouteLabel(input: {
  readonly relayKind: ModelPickerRelayKind | undefined;
  readonly model: Pick<
    RelayCatalogModelLike,
    "slug" | "channelLabel" | "channelRouteKey" | "channelBaseModel"
  >;
  readonly channelCount?: number | undefined;
  readonly defaultLabel: string;
}): string | undefined {
  if (input.relayKind === undefined) return undefined;
  const label = input.model.channelLabel?.trim() || undefined;
  const routeKey = input.model.channelRouteKey?.trim() || undefined;
  const slugPrefix = input.model.slug.includes("/")
    ? input.model.slug.slice(0, input.model.slug.indexOf("/")).trim() || undefined
    : undefined;

  if (input.relayKind === "gettoken") {
    return label ?? routeKey ?? slugPrefix ?? input.defaultLabel;
  }

  if (input.relayKind === "botvis") {
    const hasExplicitRoute =
      (input.channelCount ?? 0) > 1 ||
      Boolean(routeKey) ||
      Boolean(input.model.channelBaseModel?.trim());
    if (!hasExplicitRoute) return undefined;
    return (
      label ??
      routeKey ??
      slugPrefix ??
      ((input.channelCount ?? 0) > 1 ? input.defaultLabel : undefined)
    );
  }

  return undefined;
}

function mergeRelayModelMetadata<T extends RelayCatalogModelLike>(winner: T, donor: T): T {
  return {
    ...winner,
    ...(winner.vendor ? {} : donor.vendor ? { vendor: donor.vendor } : {}),
    ...(winner.rateMultiplier !== undefined
      ? {}
      : donor.rateMultiplier !== undefined
        ? { rateMultiplier: donor.rateMultiplier }
        : {}),
    ...(winner.rateDescription
      ? {}
      : donor.rateDescription
        ? { rateDescription: donor.rateDescription }
        : {}),
    ...(winner.channelLabel ? {} : donor.channelLabel ? { channelLabel: donor.channelLabel } : {}),
    ...(winner.channelRouteKey
      ? {}
      : donor.channelRouteKey
        ? { channelRouteKey: donor.channelRouteKey }
        : {}),
    ...(winner.channelBaseModel
      ? {}
      : donor.channelBaseModel
        ? { channelBaseModel: donor.channelBaseModel }
        : {}),
    ...(winner.channelDescription
      ? {}
      : donor.channelDescription
        ? { channelDescription: donor.channelDescription }
        : {}),
    ...(winner.isDefaultChannel !== undefined
      ? {}
      : donor.isDefaultChannel !== undefined
        ? { isDefaultChannel: donor.isDefaultChannel }
        : {}),
  };
}

function normalizeRelayDisplayLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

function getTokenRouteDedupKey(model: RelayCatalogModelLike): string {
  if (model.channelRouteKey?.trim()) {
    return `route:${model.channelRouteKey.trim().toLowerCase()}`;
  }
  const slashIndex = model.slug.indexOf("/");
  if (slashIndex > 0) {
    return `route:${model.slug.slice(0, slashIndex).trim().toLowerCase()}`;
  }
  if (model.channelLabel?.trim()) {
    return `label:${model.channelLabel.trim().toLowerCase()}`;
  }
  return `slug:${model.slug.trim().toLowerCase()}`;
}

/**
 * Deduplicates relay catalogs across PC and Mobile: Claude models run on Claude Code, all others
 * default to Codex when both backends exist, GetToken routes group case-insensitively without
 * duplicate route entries, and Botvis aliases with identical vendor + display label collapse.
 */
export function buildUnifiedRelayCatalog<T extends RelayCatalogModelLike>(
  input: BuildUnifiedRelayCatalogInput<T>,
): UnifiedRelayCatalog<T> {
  const isActiveSelection = (model: T): boolean =>
    input.activeInstanceId !== null &&
    input.activeInstanceId !== undefined &&
    input.activeModelSlug !== null &&
    input.activeModelSlug !== undefined &&
    model.instanceId === input.activeInstanceId &&
    model.slug === input.activeModelSlug;

  const hasCodexBackend = input.models.some((model) => model.driverKind === "codex");
  const hasClaudeBackend = input.models.some((model) => model.driverKind === "claudeAgent");
  const enforcePreferredDriver =
    input.relayKind === "gettoken" || (hasCodexBackend && hasClaudeBackend);

  // Pass 1: Deduplicate identical slugs across relay backends.
  const bySlug = new Map<string, T>();
  for (const candidate of input.models) {
    const key = candidate.slug.trim().toLowerCase();
    const existing = bySlug.get(key);
    if (!existing) {
      bySlug.set(key, candidate);
      continue;
    }
    const preferredDriver = resolveRelayExecutionDriver(candidate.slug, candidate.vendor);
    const candidateMatchesPreferred = candidate.driverKind === preferredDriver;
    const existingMatchesPreferred = existing.driverKind === preferredDriver;
    const candidateHasRate = resolveConsumptionSpeed(candidate) !== null;
    const existingHasRate = resolveConsumptionSpeed(existing) !== null;
    const candidateIsActiveInstance =
      input.activeInstanceId !== null &&
      input.activeInstanceId !== undefined &&
      candidate.instanceId === input.activeInstanceId;
    const existingIsActiveInstance =
      input.activeInstanceId !== null &&
      input.activeInstanceId !== undefined &&
      existing.instanceId === input.activeInstanceId;

    const preferCandidate =
      (candidateMatchesPreferred && !existingMatchesPreferred) ||
      (candidateMatchesPreferred === existingMatchesPreferred &&
        ((candidateHasRate && !existingHasRate) ||
          (candidateHasRate === existingHasRate &&
            candidateIsActiveInstance &&
            !existingIsActiveInstance)));
    const winner = preferCandidate ? candidate : existing;
    const donor = preferCandidate ? existing : candidate;
    bySlug.set(key, mergeRelayModelMetadata(winner, donor));
  }

  let deduped = [...bySlug.values()];

  // Pass 2: When both Codex and Claude Code backends exist in the relay group, prevent
  // wrong-driver stale/alias models from leaking under the wrong execution agent.
  if (enforcePreferredDriver) {
    const driverFiltered = deduped.filter(
      (model) =>
        model.driverKind === resolveRelayExecutionDriver(model.slug, model.vendor) ||
        isActiveSelection(model),
    );
    if (driverFiltered.length > 0) {
      deduped = driverFiltered;
    }
  }

  const channelsByBaseModel = new Map<string, T[]>();

  const isDefaultRouteCandidate = (model: T, baseKey: string): boolean =>
    model.isDefaultChannel === true ||
    model.channelRouteKey?.trim().toLowerCase() === "default" ||
    model.slug.trim().toLowerCase() === baseKey;

  const groupRoutedModels = (items: ReadonlyArray<T>): T[] => {
    const rawByBase = new Map<string, T[]>();
    for (const item of items) {
      const baseKey = getTokenBaseModelKey(item);
      const routes = rawByBase.get(baseKey);
      if (routes) {
        routes.push(item);
      } else {
        rawByBase.set(baseKey, [item]);
      }
    }

    const representatives: T[] = [];
    for (const [baseKey, routes] of rawByBase) {
      const preferredDriver = resolveRelayExecutionDriver(baseKey);
      // Collapse duplicate channel routes (e.g. stale `default/gpt-6-sol` + bare `gpt-6-sol`).
      const byRoute = new Map<string, T>();
      for (const candidate of routes) {
        const routeKey = getTokenRouteDedupKey(candidate);
        const existing = byRoute.get(routeKey);
        if (!existing) {
          byRoute.set(routeKey, candidate);
          continue;
        }
        const candidateScore =
          (isActiveSelection(candidate) ? 16 : 0) +
          (candidate.driverKind === preferredDriver ? 8 : 0) +
          (candidate.slug.trim().toLowerCase() === baseKey ? 4 : 0) +
          (candidate.channelLabel ? 2 : 0) +
          (resolveConsumptionSpeed(candidate) !== null ? 1 : 0);
        const existingScore =
          (isActiveSelection(existing) ? 16 : 0) +
          (existing.driverKind === preferredDriver ? 8 : 0) +
          (existing.slug.trim().toLowerCase() === baseKey ? 4 : 0) +
          (existing.channelLabel ? 2 : 0) +
          (resolveConsumptionSpeed(existing) !== null ? 1 : 0);
        const winner = candidateScore > existingScore ? candidate : existing;
        const donor = candidateScore > existingScore ? existing : candidate;
        byRoute.set(routeKey, mergeRelayModelMetadata(winner, donor));
      }

      const dedupedRoutes =
        input.relayKind === "gettoken"
          ? [...byRoute.values()]
          : [...byRoute.values()].sort((a, b) => {
              const aDefault = isDefaultRouteCandidate(a, baseKey) ? 0 : 1;
              const bDefault = isDefaultRouteCandidate(b, baseKey) ? 0 : 1;
              return aDefault - bDefault;
            });
      channelsByBaseModel.set(baseKey, dedupedRoutes);

      const representative =
        dedupedRoutes.find(isActiveSelection) ??
        dedupedRoutes.find(
          (item) => item.driverKind === preferredDriver && isDefaultRouteCandidate(item, baseKey),
        ) ??
        dedupedRoutes.find((item) => item.driverKind === preferredDriver) ??
        dedupedRoutes.find((item) => isDefaultRouteCandidate(item, baseKey)) ??
        dedupedRoutes[0]!;
      representatives.push(representative);
    }
    return representatives;
  };

  if (input.relayKind === "gettoken") {
    return { models: groupRoutedModels(deduped), channelsByBaseModel };
  }

  // Pass 3 (non-GetToken relays such as Botvis):
  // - Models carrying explicit multi-route metadata (`channelRouteKey` / `channelBaseModel`)
  //   group into `channelsByBaseModel` with the default route first.
  // - Single-route models continue collapsing alias slugs sharing vendor + display label.
  const routedModels: T[] = [];
  const plainModels: T[] = [];
  for (const item of deduped) {
    if (item.channelRouteKey || item.channelBaseModel) {
      routedModels.push(item);
    } else {
      plainModels.push(item);
    }
  }
  const routedRepresentatives = routedModels.length > 0 ? groupRoutedModels(routedModels) : [];

  const byDisplayIdentity = new Map<string, T>();
  for (const candidate of plainModels) {
    const normalizedLabel = normalizeRelayDisplayLabel(candidate.label);
    const identityKey =
      normalizedLabel.length > 0
        ? `${inferModelVendor(candidate.slug, candidate.vendor)}\0${normalizedLabel}`
        : `slug:${candidate.slug.trim().toLowerCase()}`;
    const existing = byDisplayIdentity.get(identityKey);
    if (!existing) {
      byDisplayIdentity.set(identityKey, candidate);
      continue;
    }
    const preferredDriver = resolveRelayExecutionDriver(candidate.slug, candidate.vendor);
    const candidateMatchesPreferred = candidate.driverKind === preferredDriver;
    const existingMatchesPreferred = existing.driverKind === preferredDriver;
    const candidateIsActive = isActiveSelection(candidate);
    const existingIsActive = isActiveSelection(existing);
    const candidateIsBare = !candidate.slug.includes("/");
    const existingIsBare = !existing.slug.includes("/");
    const candidateHasRate = resolveConsumptionSpeed(candidate) !== null;
    const existingHasRate = resolveConsumptionSpeed(existing) !== null;

    const preferCandidate =
      (candidateMatchesPreferred && !existingMatchesPreferred) ||
      (candidateMatchesPreferred === existingMatchesPreferred &&
        ((candidateIsActive && !existingIsActive) ||
          (candidateIsActive === existingIsActive &&
            ((candidateIsBare && !existingIsBare) ||
              (candidateIsBare === existingIsBare &&
                ((candidateHasRate && !existingHasRate) ||
                  (candidateHasRate === existingHasRate &&
                    candidate.slug.length < existing.slug.length)))))));

    const winner = preferCandidate ? candidate : existing;
    const donor = preferCandidate ? existing : candidate;
    byDisplayIdentity.set(identityKey, mergeRelayModelMetadata(winner, donor));
  }

  return {
    models: [...routedRepresentatives, ...byDisplayIdentity.values()],
    channelsByBaseModel,
  };
}
