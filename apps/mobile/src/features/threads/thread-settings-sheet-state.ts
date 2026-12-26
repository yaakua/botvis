import type { ModelOption, ProviderGroup } from "../../lib/modelOptions";
import { isReasoningControl } from "@t3tools/client-runtime/model-traits";
import {
  formatModelPickerSourceLabel,
  formatProviderAccountShortLabel,
  modelPickerGroupKeyForProvider,
  modelPickerGroupOrderWeight,
  resolveProviderInstanceRelayMeta,
  type ModelPickerRelayKind,
} from "@t3tools/client-runtime/model-picker-relay";
import {
  inferModelVendor,
  resolveConsumptionSpeed,
  resolveRelayExecutionDriver,
  type ModelVendorKey,
} from "@t3tools/client-runtime/model-vendor";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  PROVIDER_DISPLAY_NAMES,
  ProviderInstanceId,
  defaultInstanceIdForDriver,
  getTokenGateway,
  isProviderDriverKind,
  type GetTokenGateway,
  type ModelSelection,
  type ProviderOptionDescriptor,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  isAutoSwitchableDriver,
  isAutoSwitchableProviderInstance,
} from "@t3tools/shared/providerAccountSwitch";
import {
  summarizeMobileAccountQuota,
  type AccountQuotaDisplay,
} from "../usage/accountQuotaSummary";

export const FAVORITES_AGENT_KEY = "@favorites";

export type ModelFamilyFilterKey = "all" | ModelVendorKey;

export type AgentAccountEntry = {
  readonly group: ProviderGroup;
  readonly providerKey: string;
  readonly driver: string;
  readonly displayName: string;
  readonly shortLabel: string;
  readonly secondaryLabel: string | null;
  readonly isDefaultAccount: boolean;
  readonly quota: AccountQuotaDisplay;
  readonly quotaExhausted: boolean;
  readonly quotaTag: string | null;
  readonly status: "ready" | "warning" | "error" | "disabled";
};

export type AgentGroup = {
  readonly key: string;
  readonly driver: string;
  readonly label: string;
  readonly iconUrl: string | undefined;
  readonly relayKind?: ModelPickerRelayKind | undefined;
  readonly isCustomEndpointGroup?: boolean | undefined;
  readonly accounts: ReadonlyArray<AgentAccountEntry>;
};

export function modelFavoriteKey(provider: ProviderInstanceId, model: string): string {
  return `${provider}:${model}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveAcpRegistryAgentId(
  config: ServerConfig | null | undefined,
  providerKey: string,
): string | undefined {
  const configValue =
    config?.settings?.providerInstances[ProviderInstanceId.make(providerKey)]?.config;
  if (configValue === null || typeof configValue !== "object") return undefined;
  if ("source" in configValue && configValue.source === "local") return undefined;
  const agentId = "agentId" in configValue ? configValue.agentId : undefined;
  return typeof agentId === "string" ? agentId.trim() || undefined : undefined;
}

export function agentGroupKeyForProvider(input: {
  readonly driver: string;
  readonly providerKey: string;
  readonly relayProvider?: string | undefined;
  readonly isCustomEndpoint?: boolean | undefined;
  readonly acpRegistryAgentId?: string | undefined;
}): string {
  return modelPickerGroupKeyForProvider({
    driverKind: input.driver,
    instanceId: input.providerKey,
    relayProvider: input.relayProvider,
    isCustomEndpoint: input.isCustomEndpoint,
    acpRegistryAgentId: input.acpRegistryAgentId,
  });
}

function formatAccountSecondaryLabel(input: {
  readonly primaryLabel: string;
  readonly email?: string | undefined;
  readonly authType?: string | undefined;
  readonly endpoint?: string | undefined;
}): string | null {
  const parts: string[] = [];
  const normalizedPrimary = input.primaryLabel.toLowerCase();
  const email = input.email?.trim();
  if (email && !normalizedPrimary.includes(email.toLowerCase())) {
    parts.push(email);
  }
  if (input.authType === "apiKey") {
    parts.push("API key");
  }
  const endpoint = input.endpoint?.trim();
  if (endpoint && parts.length === 0) {
    try {
      const host = new URL(endpoint).host;
      if (host && !normalizedPrimary.includes(host.toLowerCase())) {
        parts.push(host);
      }
    } catch {
      // Ignore malformed endpoint URLs in display hints.
    }
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function groupProviderGroupsByAgent(
  providerGroups: ReadonlyArray<ProviderGroup>,
  config?: ServerConfig | null,
  now = Date.now(),
  activeModelSelection?: ModelSelection | null,
): ReadonlyArray<AgentGroup> {
  const buckets = new Map<
    string,
    {
      driver: string;
      iconUrl: string | undefined;
      relayKind: ModelPickerRelayKind | undefined;
      isCustomEndpoint: boolean;
      groups: ProviderGroup[];
    }
  >();

  for (const group of providerGroups) {
    const snapshot = config?.providers.find(
      (provider) => provider.instanceId === group.providerKey,
    );
    const driver = group.models[0]?.providerDriver ?? snapshot?.driver ?? group.providerKey;
    const resolvedRelay = resolveProviderInstanceRelayMeta(
      {
        instanceId: ProviderInstanceId.make(group.providerKey),
        driver: driver as ServerProvider["driver"],
        ...(snapshot?.auth ? { auth: snapshot.auth } : {}),
      },
      config?.settings,
    );
    const relayProvider =
      group.relayProvider ?? group.models[0]?.relayProvider ?? resolvedRelay.relayProvider;
    const isCustomEndpoint =
      relayProvider !== undefined ||
      group.isCustomEndpoint === true ||
      group.models[0]?.isCustomEndpoint === true ||
      resolvedRelay.isCustomEndpoint;
    const key = agentGroupKeyForProvider({
      driver,
      providerKey: group.providerKey,
      relayProvider,
      isCustomEndpoint,
      acpRegistryAgentId: resolveAcpRegistryAgentId(config, group.providerKey),
    });
    const existing = buckets.get(key);
    if (existing) {
      existing.groups.push(group);
      existing.iconUrl ??= group.models[0]?.providerIconUrl ?? snapshot?.iconUrl;
      existing.relayKind ??= relayProvider;
      existing.isCustomEndpoint ||= isCustomEndpoint;
    } else {
      buckets.set(key, {
        driver,
        iconUrl: group.models[0]?.providerIconUrl ?? snapshot?.iconUrl,
        relayKind: relayProvider,
        isCustomEndpoint,
        groups: [group],
      });
    }
  }

  const result: AgentGroup[] = [];
  for (const [key, bucket] of buckets) {
    const firstGroup = bucket.groups[0]!;
    const relayKind =
      key === "relay:botvis" ? "botvis" : key === "relay:gettoken" ? "gettoken" : bucket.relayKind;
    const isCustomEndpointGroup =
      relayKind === undefined &&
      (bucket.driver === "openaiCompatible" || bucket.isCustomEndpoint === true);
    const driverLabel =
      relayKind === undefined &&
      !isCustomEndpointGroup &&
      bucket.driver !== "acpRegistry" &&
      bucket.driver !== "openaiCompatible" &&
      isProviderDriverKind(bucket.driver)
        ? PROVIDER_DISPLAY_NAMES[bucket.driver]
        : undefined;
    const label =
      relayKind === "botvis"
        ? "Botvis"
        : relayKind === "gettoken"
          ? "GetToken"
          : bucket.groups.length > 1 && driverLabel
            ? driverLabel
            : firstGroup.providerLabel;

    const activeSelectionInBucket =
      activeModelSelection !== null &&
      activeModelSelection !== undefined &&
      bucket.groups.some((group) => group.providerKey === activeModelSelection.instanceId)
        ? activeModelSelection.model
        : undefined;
    const quotaModel =
      bucket.driver === "antigravity"
        ? (activeSelectionInBucket ??
          firstGroup.models.find((model) => model.isDefault)?.selection.model ??
          firstGroup.models[0]?.selection.model)
        : undefined;

    const accounts: AgentAccountEntry[] = bucket.groups.map((group) => {
      const snapshot = config?.providers.find(
        (provider) => provider.instanceId === group.providerKey,
      );
      const quota = summarizeMobileAccountQuota(snapshot, now, quotaModel);
      const shortLabel = formatProviderAccountShortLabel({
        displayName: group.providerLabel,
        email: snapshot?.auth.email,
        groupLabel: label,
        instanceId: group.providerKey,
      });
      const secondaryLabel = formatAccountSecondaryLabel({
        primaryLabel: shortLabel,
        email: snapshot?.auth.email,
        authType: snapshot?.auth.type,
        endpoint: snapshot?.auth.endpoint,
      });
      const isDefaultAccount = isProviderDriverKind(bucket.driver)
        ? group.providerKey === defaultInstanceIdForDriver(bucket.driver)
        : group.providerKey === bucket.driver;
      return {
        group,
        providerKey: group.providerKey,
        driver: bucket.driver,
        displayName: group.providerLabel,
        shortLabel,
        secondaryLabel,
        isDefaultAccount,
        quota,
        quotaExhausted: quota.exhausted,
        quotaTag: quota.summaryText,
        status: snapshot?.status ?? "ready",
      };
    });

    result.push({
      key,
      driver: bucket.driver,
      label,
      iconUrl: bucket.iconUrl,
      ...(relayKind ? { relayKind } : {}),
      ...(isCustomEndpointGroup ? { isCustomEndpointGroup: true } : {}),
      accounts,
    });
  }

  return [...result].sort(
    (left, right) => modelPickerGroupOrderWeight(left) - modelPickerGroupOrderWeight(right),
  );
}

export function resolveActiveAgentKey(input: {
  readonly agentGroups: ReadonlyArray<AgentGroup>;
  readonly selectedAgentKey: string | null;
  readonly displayedModelSelection: ModelSelection | null;
  readonly allowFavorites?: boolean;
}): string | null {
  if (input.selectedAgentKey === FAVORITES_AGENT_KEY && input.allowFavorites !== false) {
    return FAVORITES_AGENT_KEY;
  }
  if (
    input.selectedAgentKey !== null &&
    input.agentGroups.some((agent) => agent.key === input.selectedAgentKey)
  ) {
    return input.selectedAgentKey;
  }
  if (input.displayedModelSelection !== null) {
    const matched = input.agentGroups.find((agent) =>
      agent.accounts.some(
        (account) => account.providerKey === input.displayedModelSelection?.instanceId,
      ),
    );
    if (matched) {
      return matched.key;
    }
  }
  return input.agentGroups[0]?.key ?? null;
}

export function resolveActiveAccountForAgent(input: {
  readonly agent: AgentGroup;
  readonly preferredProviderKey?: string | undefined;
  readonly displayedModelSelection: ModelSelection | null;
}): AgentAccountEntry | null {
  if (input.preferredProviderKey !== undefined) {
    const preferred = input.agent.accounts.find(
      (account) => account.providerKey === input.preferredProviderKey,
    );
    if (preferred) return preferred;
  }
  if (input.displayedModelSelection !== null) {
    const displayed = input.agent.accounts.find(
      (account) => account.providerKey === input.displayedModelSelection?.instanceId,
    );
    if (displayed) return displayed;
  }
  const defaultReady = input.agent.accounts.find(
    (account) => account.isDefaultAccount && !account.quotaExhausted && account.status !== "error",
  );
  if (defaultReady) return defaultReady;
  const anyReady = input.agent.accounts.find(
    (account) => !account.quotaExhausted && account.status !== "error",
  );
  if (anyReady) return anyReady;
  const defaultAccount = input.agent.accounts.find((account) => account.isDefaultAccount);
  return defaultAccount ?? input.agent.accounts[0] ?? null;
}

export function agentSupportsAutoSwitch(agent: AgentGroup | null): boolean {
  return (
    agent !== null &&
    agent.relayKind === undefined &&
    agent.isCustomEndpointGroup !== true &&
    agent.accounts.length > 1 &&
    isProviderDriverKind(agent.driver) &&
    isAutoSwitchableDriver(agent.driver)
  );
}

export function resolveAutoSwitchAccountForAgent(input: {
  readonly agent: AgentGroup;
  readonly currentAccount: AgentAccountEntry | null;
}): AgentAccountEntry | null {
  const current = input.currentAccount;
  if (
    current &&
    input.agent.accounts.some((account) => account.providerKey === current.providerKey) &&
    !current.quotaExhausted &&
    current.status !== "error"
  ) {
    return current;
  }
  return resolveActiveAccountForAgent({
    agent: input.agent,
    displayedModelSelection: null,
  });
}

export function findMatchingModelInAccount(
  account: AgentAccountEntry,
  currentSelection: ModelSelection | null,
): ModelOption | null {
  if (!currentSelection) return null;
  return (
    account.group.models.find(
      (option) =>
        option.selection.model === currentSelection.model &&
        !option.isUnavailable &&
        !option.isHidden,
    ) ?? null
  );
}

/**
 * Picks the best immediate target model when switching accounts within the active agent:
 * matches the current model slug first, then falls back to the account's default selectable model.
 */
export function resolveTargetModelForAccountSwitch(
  account: AgentAccountEntry,
  currentSelection: ModelSelection | null,
): ModelOption | null {
  return (
    findMatchingModelInAccount(account, currentSelection) ??
    account.group.models.find(
      (option) => option.isDefault && !option.isUnavailable && !option.isHidden,
    ) ??
    account.group.models.find((option) => !option.isUnavailable && !option.isHidden) ??
    null
  );
}

export function filterAgentAccounts(
  accounts: ReadonlyArray<AgentAccountEntry>,
  query: string,
): ReadonlyArray<AgentAccountEntry> {
  const needle = query.trim().toLocaleLowerCase();
  if (needle.length === 0) return accounts;
  return accounts.filter((account) =>
    [
      account.shortLabel,
      account.secondaryLabel ?? "",
      account.displayName,
      account.providerKey,
    ].some((value) => value.toLocaleLowerCase().includes(needle)),
  );
}

export function getTokenBaseModelForOption(option: ModelOption): string {
  const slug = option.selection.model;
  if (option.channelBaseModel) return option.channelBaseModel;
  if (option.channelRouteKey && !slug.startsWith(`${option.channelRouteKey}/`)) {
    return slug;
  }
  const slashIndex = slug.indexOf("/");
  return slashIndex >= 0 ? slug.slice(slashIndex + 1) : slug;
}

export function getTokenRouteLabelForOption(option: ModelOption): string | undefined {
  const slug = option.selection.model;
  return (
    option.channelLabel ??
    option.channelRouteKey ??
    (slug.includes("/") ? slug.slice(0, slug.indexOf("/")) : undefined)
  );
}

export function formatRelayModelDisplayLabel(
  option: ModelOption,
  routeLabel?: string | undefined,
): string {
  const effectiveRoute = routeLabel?.trim() || undefined;
  const suffix = effectiveRoute ? ` · ${effectiveRoute}` : "";
  if (suffix && option.label.endsWith(suffix)) {
    return option.label.slice(0, -suffix.length);
  }
  const slug = option.selection.model;
  if (effectiveRoute && option.label === slug && slug.includes("/")) {
    return slug.slice(slug.indexOf("/") + 1);
  }
  return option.label;
}

/**
 * Merges multi-driver relay backends (Botvis / GetToken) into one unified deduplicated model list,
 * matching PC's `ModelPickerContent`: Claude models route to Claude Code; all other models default
 * to Codex. For GetToken, also groups multi-channel routes by base model.
 */
export function buildRelayCatalogModels(input: {
  readonly agent: AgentGroup;
  readonly activeModelSelection: ModelSelection | null;
}): {
  readonly models: ReadonlyArray<ModelOption>;
  readonly channelsByBaseModel: ReadonlyMap<string, ReadonlyArray<ModelOption>>;
} {
  const rawModels = input.agent.accounts.flatMap((account) => account.group.models);
  const bySlug = new Map<string, ModelOption>();

  for (const candidate of rawModels) {
    const key = candidate.selection.model.toLowerCase();
    const existing = bySlug.get(key);
    if (!existing) {
      bySlug.set(key, candidate);
      continue;
    }
    const preferredDriver = resolveRelayExecutionDriver(
      candidate.selection.model,
      candidate.vendor,
    );
    const candidateMatchesPreferred = candidate.providerDriver === preferredDriver;
    const existingMatchesPreferred = existing.providerDriver === preferredDriver;
    const candidateHasRate = resolveConsumptionSpeed(candidate) !== null;
    const existingHasRate = resolveConsumptionSpeed(existing) !== null;
    const candidateIsActive =
      input.activeModelSelection?.instanceId === candidate.selection.instanceId;
    const existingIsActive =
      input.activeModelSelection?.instanceId === existing.selection.instanceId;

    const preferCandidate =
      (candidateMatchesPreferred && !existingMatchesPreferred) ||
      (candidateMatchesPreferred === existingMatchesPreferred &&
        ((candidateHasRate && !existingHasRate) ||
          (candidateHasRate === existingHasRate && candidateIsActive && !existingIsActive)));
    const winner = preferCandidate ? candidate : existing;
    const donor = preferCandidate ? existing : candidate;

    bySlug.set(key, {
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
      ...(winner.channelLabel
        ? {}
        : donor.channelLabel
          ? { channelLabel: donor.channelLabel }
          : {}),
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
    });
  }

  let deduped = [...bySlug.values()];
  const channelsByBaseModel = new Map<string, ModelOption[]>();

  if (input.agent.relayKind === "gettoken") {
    for (const item of deduped) {
      const base = getTokenBaseModelForOption(item);
      const routes = channelsByBaseModel.get(base);
      if (routes) {
        routes.push(item);
      } else {
        channelsByBaseModel.set(base, [item]);
      }
    }
    deduped = Array.from(channelsByBaseModel, ([base, routes]) => {
      const preferredDriver = resolveRelayExecutionDriver(base);
      return (
        routes.find(
          (item) =>
            input.activeModelSelection !== null &&
            item.selection.instanceId === input.activeModelSelection.instanceId &&
            item.selection.model === input.activeModelSelection.model,
        ) ??
        routes.find(
          (item) => item.providerDriver === preferredDriver && item.selection.model === base,
        ) ??
        routes.find((item) => item.providerDriver === preferredDriver) ??
        routes.find((item) => item.selection.model === base) ??
        routes[0]!
      );
    });
  }

  return { models: deduped, channelsByBaseModel };
}

export function buildModelFamilyCounts(
  models: ReadonlyArray<ModelOption>,
): ReadonlyMap<ModelVendorKey, number> {
  const counts = new Map<ModelVendorKey, number>();
  for (const model of models) {
    const vendor = inferModelVendor(model.selection.model, model.vendor);
    counts.set(vendor, (counts.get(vendor) ?? 0) + 1);
  }
  return counts;
}

export function filterModelsByFamily(
  models: ReadonlyArray<ModelOption>,
  family: ModelFamilyFilterKey,
): ReadonlyArray<ModelOption> {
  if (family === "all") return models;
  const filtered = models.filter(
    (model) => inferModelVendor(model.selection.model, model.vendor) === family,
  );
  return filtered.length > 0 ? filtered : models;
}

export function formatMobileModelSourceLabel(input: {
  readonly option: ModelOption;
  readonly agentGroups: ReadonlyArray<AgentGroup>;
  readonly config?: ServerConfig | null;
}): string {
  const snapshot = input.config?.providers.find(
    (provider) => provider.instanceId === input.option.providerKey,
  );
  const matchingGroup = input.agentGroups.find((group) =>
    group.accounts.some((account) => account.providerKey === input.option.providerKey),
  );
  return formatModelPickerSourceLabel({
    driverKind: input.option.providerDriver,
    displayName: input.option.providerLabel,
    instanceId: input.option.providerKey,
    email: snapshot?.auth.email,
    relayProvider: input.option.relayProvider ?? matchingGroup?.relayKind,
    isCustomEndpoint:
      input.option.isCustomEndpoint ?? matchingGroup?.isCustomEndpointGroup ?? false,
    hasMultipleAccountsInGroup: (matchingGroup?.accounts.length ?? 1) > 1,
    channelLabel: input.option.channelLabel,
    channelRouteKey: input.option.channelRouteKey,
    subProvider: input.option.subtitle || undefined,
    slug: input.option.selection.model,
  });
}

export function resolveMobileGetTokenGatewayAccount(input: {
  readonly agent: AgentGroup | null;
  readonly config: ServerConfig | null | undefined;
  readonly activeInstanceId?: ProviderInstanceId | null;
}): {
  readonly account: ProviderInstanceId | undefined;
  readonly gateway: GetTokenGateway | undefined;
  readonly mixed: boolean;
} {
  if (!input.agent || input.agent.relayKind !== "gettoken") {
    return { account: undefined, gateway: undefined, mixed: false };
  }
  const gateways = new Map<ProviderInstanceId, GetTokenGateway>();
  for (const account of input.agent.accounts) {
    if (account.driver !== "codex" && account.driver !== "claudeAgent") continue;
    const instanceId = ProviderInstanceId.make(account.providerKey);
    const configured = input.config?.settings?.providerInstances[instanceId]?.config;
    const snapshot = input.config?.providers.find((provider) => provider.instanceId === instanceId);
    const url =
      configured && typeof configured === "object" && "apiBaseUrl" in configured
        ? configured.apiBaseUrl
        : snapshot?.auth.endpoint;
    const route = getTokenGateway(url);
    if (route) gateways.set(instanceId, route);
  }
  const account =
    input.activeInstanceId && gateways.has(input.activeInstanceId)
      ? input.activeInstanceId
      : gateways.keys().next().value;
  const gateway = account ? gateways.get(account) : undefined;
  const mixed = new Set(gateways.values()).size > 1;
  return { account, gateway, mixed };
}

export type FooterOptionDescriptors = {
  readonly reasoningSelect: Extract<ProviderOptionDescriptor, { type: "select" }> | null;
  readonly booleanToggles: ReadonlyArray<Extract<ProviderOptionDescriptor, { type: "boolean" }>>;
  readonly secondarySelects: ReadonlyArray<Extract<ProviderOptionDescriptor, { type: "select" }>>;
};

export function splitFooterOptionDescriptors(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
): FooterOptionDescriptors {
  let reasoningSelect: Extract<ProviderOptionDescriptor, { type: "select" }> | null = null;
  const booleanToggles: Array<Extract<ProviderOptionDescriptor, { type: "boolean" }>> = [];
  const secondarySelects: Array<Extract<ProviderOptionDescriptor, { type: "select" }>> = [];

  for (const descriptor of descriptors) {
    if (descriptor.type === "select") {
      if (reasoningSelect === null && isReasoningControl(descriptor)) {
        reasoningSelect = descriptor;
      } else {
        secondarySelects.push(descriptor);
      }
    } else {
      booleanToggles.push(descriptor);
    }
  }

  return { reasoningSelect, booleanToggles, secondarySelects };
}

/**
 * Resolves a tapped model option for immediate application (no Save/Confirm staging step).
 * Returns null when the model is hidden, unavailable, or missing from the current catalog.
 */
export function resolveImmediateModelSelection(input: {
  readonly pressed: ModelOption;
  readonly groups: ReadonlyArray<ProviderGroup>;
  readonly restoreSelection?: (selection: ModelSelection) => ModelSelection;
}): ModelOption | null {
  if (!canCommitPendingModel(input.pressed, input.groups)) {
    return null;
  }
  return input.restoreSelection
    ? { ...input.pressed, selection: input.restoreSelection(input.pressed.selection) }
    : input.pressed;
}

export function favoritesFirst(
  models: ReadonlyArray<ModelOption>,
  favoriteKeys: ReadonlySet<string>,
): ReadonlyArray<ModelOption> {
  const favorites: ModelOption[] = [];
  const others: ModelOption[] = [];
  for (const model of models) {
    (favoriteKeys.has(model.key) ? favorites : others).push(model);
  }
  return [...favorites, ...others];
}

export function modelMatchesCatalogQuery(input: {
  readonly model: ModelOption;
  readonly providerLabel: string;
  readonly query: string;
}): boolean {
  const query = input.query.trim().toLocaleLowerCase();
  if (query.length === 0) {
    return true;
  }

  return [
    input.model.label,
    input.model.subtitle,
    input.model.selection.model,
    input.providerLabel,
    input.model.relayProvider ?? "",
    input.model.channelLabel ?? "",
  ].some((value) => value.toLocaleLowerCase().includes(query));
}

export function pendingModelAfterPress(input: {
  readonly current: ModelOption | null;
  readonly pressed: ModelOption;
  readonly pressedIsApplied: boolean;
  readonly restoreSelection?: (selection: ModelSelection) => ModelSelection;
}): ModelOption | null {
  if (input.pressedIsApplied) {
    return null;
  }
  if (input.current?.key === input.pressed.key) {
    return input.current;
  }
  return input.restoreSelection
    ? { ...input.pressed, selection: input.restoreSelection(input.pressed.selection) }
    : input.pressed;
}

export function canCommitPendingModel(
  pending: ModelOption,
  groups: ReadonlyArray<ProviderGroup>,
): boolean {
  return groups.some((group) =>
    group.models.some(
      (model) => model.key === pending.key && !model.isUnavailable && !model.isHidden,
    ),
  );
}

export function providerSectionIsCollapsed(input: {
  readonly defaultExpanded: boolean;
  readonly hasExpansionOverride: boolean;
  readonly isNarrowed: boolean;
}): boolean {
  if (input.isNarrowed) {
    return false;
  }
  return input.defaultExpanded ? input.hasExpansionOverride : !input.hasExpansionOverride;
}

export interface MobileComposerAccountDisplay {
  readonly mode: "auto" | "manual";
  readonly accountLabel: string;
}

/**
 * Resolves the inline account pill for the mobile chat composer.
 * Returns null for single-account providers or isolated relay/custom endpoints.
 */
export function resolveMobileComposerAccountDisplay(input: {
  readonly provider: ServerProvider | null | undefined;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
  readonly settings: ServerConfig["settings"] | undefined;
}): MobileComposerAccountDisplay | null {
  const { provider, providers, settings } = input;
  if (!provider || !providers || !isAutoSwitchableProviderInstance(provider, settings)) {
    return null;
  }

  let groupCount = 0;
  for (const candidate of providers) {
    if (!candidate.enabled) continue;
    if (candidate.driver !== provider.driver) continue;
    if (!isAutoSwitchableProviderInstance(candidate, settings)) continue;
    groupCount += 1;
    if (groupCount > 1) break;
  }
  if (groupCount <= 1) return null;

  const groupLabel =
    isProviderDriverKind(provider.driver) &&
    provider.driver !== "acpRegistry" &&
    provider.driver !== "openaiCompatible"
      ? (PROVIDER_DISPLAY_NAMES[provider.driver] ?? String(provider.driver))
      : String(provider.driver);

  const resolvedName = resolveProviderInstanceDisplayName(provider);
  const email = provider.auth.email?.trim();
  const isAutoNumberedName =
    groupLabel.length > 0 &&
    new RegExp(`^${escapeRegExp(groupLabel)}\\s*\\d+$`, "i").test(resolvedName.trim());
  const accountLabel =
    isAutoNumberedName && email
      ? email
      : formatProviderAccountShortLabel({
          displayName: resolvedName,
          email,
          groupLabel,
          instanceId: String(provider.instanceId),
        });

  return {
    mode: settings?.autoSwitchProviderAccounts === true ? "auto" : "manual",
    accountLabel,
  };
}
