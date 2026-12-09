import type { ModelOption, ProviderGroup } from "../../lib/modelOptions";
import {
  PROVIDER_DISPLAY_NAMES,
  ProviderInstanceId,
  defaultInstanceIdForDriver,
  isProviderDriverKind,
  type ModelSelection,
  type ServerConfig,
} from "@t3tools/contracts";
import {
  isAutoSwitchableDriver,
  summarizeProviderAccountQuota,
  type ProviderAccountQuotaSummary,
} from "@t3tools/shared/providerAccountSwitch";

export const FAVORITES_AGENT_KEY = "@favorites";

export type AgentAccountEntry = {
  readonly group: ProviderGroup;
  readonly providerKey: string;
  readonly driver: string;
  readonly displayName: string;
  readonly shortLabel: string;
  readonly secondaryLabel: string | null;
  readonly isDefaultAccount: boolean;
  readonly quotaExhausted: boolean;
  readonly quotaTag: string | null;
  readonly status: "ready" | "warning" | "error" | "disabled";
};

export type AgentGroup = {
  readonly key: string;
  readonly driver: string;
  readonly label: string;
  readonly iconUrl: string | undefined;
  readonly accounts: ReadonlyArray<AgentAccountEntry>;
};

export function modelFavoriteKey(provider: ProviderInstanceId, model: string): string {
  return `${provider}:${model}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatQuotaWindowTag(quota: ProviderAccountQuotaSummary): string {
  const mins = quota.windowDurationMins;
  if (mins !== undefined && mins > 0) {
    if (mins % 1440 === 0) return `${mins / 1440}d`;
    if (mins % 60 === 0) return `${mins / 60}h`;
    return `${mins}m`;
  }
  switch (quota.windowKind) {
    case "session":
      return "5h";
    case "weekly":
      return "7d";
    case "monthly":
      return "30d";
    default:
      return quota.windowLabel;
  }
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
  readonly acpRegistryAgentId?: string | undefined;
}): string {
  if (input.driver === "acpRegistry") {
    return input.acpRegistryAgentId
      ? `acp:${input.acpRegistryAgentId}`
      : `instance:${input.providerKey}`;
  }
  if (input.driver === "openaiCompatible") {
    return `instance:${input.providerKey}`;
  }
  return `driver:${input.driver}`;
}

function formatAccountShortLabel(input: {
  readonly displayName: string;
  readonly email?: string | undefined;
  readonly groupLabel: string;
  readonly providerKey: string;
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

  return rawName || email || input.providerKey;
}

function formatAccountSecondaryLabel(input: {
  readonly primaryLabel: string;
  readonly email?: string | undefined;
  readonly authLabel?: string | undefined;
  readonly authType?: string | undefined;
  readonly endpoint?: string | undefined;
}): string | null {
  const parts: string[] = [];
  const normalizedPrimary = input.primaryLabel.toLowerCase();
  const email = input.email?.trim();
  if (email && !normalizedPrimary.includes(email.toLowerCase())) {
    parts.push(email);
  }
  const authLabel = input.authLabel?.trim();
  if (authLabel && !normalizedPrimary.includes(authLabel.toLowerCase())) {
    parts.push(authLabel);
  } else if (input.authType === "apiKey") {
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
): ReadonlyArray<AgentGroup> {
  const buckets = new Map<
    string,
    {
      driver: string;
      iconUrl: string | undefined;
      groups: ProviderGroup[];
    }
  >();

  for (const group of providerGroups) {
    const snapshot = config?.providers.find(
      (provider) => provider.instanceId === group.providerKey,
    );
    const driver = group.models[0]?.providerDriver ?? snapshot?.driver ?? group.providerKey;
    const key = agentGroupKeyForProvider({
      driver,
      providerKey: group.providerKey,
      acpRegistryAgentId: resolveAcpRegistryAgentId(config, group.providerKey),
    });
    const existing = buckets.get(key);
    if (existing) {
      existing.groups.push(group);
      existing.iconUrl ??= group.models[0]?.providerIconUrl ?? snapshot?.iconUrl;
    } else {
      buckets.set(key, {
        driver,
        iconUrl: group.models[0]?.providerIconUrl ?? snapshot?.iconUrl,
        groups: [group],
      });
    }
  }

  const result: AgentGroup[] = [];
  for (const [key, bucket] of buckets) {
    const driverLabel =
      bucket.driver !== "acpRegistry" &&
      bucket.driver !== "openaiCompatible" &&
      isProviderDriverKind(bucket.driver)
        ? PROVIDER_DISPLAY_NAMES[bucket.driver]
        : undefined;
    const firstGroup = bucket.groups[0]!;
    const label = bucket.groups.length > 1 && driverLabel ? driverLabel : firstGroup.providerLabel;

    const accounts: AgentAccountEntry[] = bucket.groups.map((group) => {
      const snapshot = config?.providers.find(
        (provider) => provider.instanceId === group.providerKey,
      );
      const quota = summarizeProviderAccountQuota(snapshot, now);
      const shortLabel = formatAccountShortLabel({
        displayName: group.providerLabel,
        email: snapshot?.auth.email,
        groupLabel: label,
        providerKey: group.providerKey,
      });
      const secondaryLabel = formatAccountSecondaryLabel({
        primaryLabel: shortLabel,
        email: snapshot?.auth.email,
        authLabel: snapshot?.auth.label,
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
        quotaExhausted: quota?.exhausted === true,
        quotaTag:
          quota && !quota.exhausted ? `${formatQuotaWindowTag(quota)} ${quota.usedPercent}%` : null,
        status: snapshot?.status ?? "ready",
      };
    });

    result.push({
      key,
      driver: bucket.driver,
      label,
      iconUrl: bucket.iconUrl,
      accounts,
    });
  }

  return result;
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
