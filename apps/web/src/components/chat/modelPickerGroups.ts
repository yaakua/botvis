import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import {
  isAutoSwitchableDriver,
  summarizeProviderAccountQuota,
  type ProviderAccountQuotaSummary,
} from "@t3tools/shared/providerAccountSwitch";
import { isModelUnavailableOnProvider } from "@t3tools/shared/usageLimits";

import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";

export type ModelPickerRelayKind = "botvis" | "gettoken";

export interface ModelPickerProviderGroup {
  readonly key: string;
  readonly driverKind: ProviderDriverKind;
  readonly label: string;
  readonly representative: ProviderInstanceEntry;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly relayKind?: ModelPickerRelayKind | undefined;
  readonly isCustomEndpointGroup?: boolean | undefined;
}

/**
 * Groups provider instances that represent accounts of the same agent under one icon.
 * Botvis and GetToken relay instances each get their own unified provider group (using the
 * Botvis / GetToken logo), and other custom API endpoints stay separate from native drivers.
 */
export function modelPickerGroupKey(entry: ProviderInstanceEntry): string {
  if (entry.relayProvider === "botvis") {
    return "relay:botvis";
  }
  if (entry.relayProvider === "gettoken") {
    return "relay:gettoken";
  }
  if (entry.driverKind === "acpRegistry") {
    return entry.acpRegistryAgentId
      ? `acp:${entry.acpRegistryAgentId}`
      : `instance:${entry.instanceId}`;
  }
  if (entry.driverKind === "openaiCompatible" || entry.isCustomEndpoint) {
    return `instance:${entry.instanceId}`;
  }
  return `driver:${entry.driverKind}`;
}

export function groupModelPickerInstances(
  entries: ReadonlyArray<ProviderInstanceEntry>,
): ReadonlyArray<ModelPickerProviderGroup> {
  const buckets = new Map<string, ProviderInstanceEntry[]>();
  for (const entry of entries) {
    const key = modelPickerGroupKey(entry);
    const list = buckets.get(key);
    if (list) {
      list.push(entry);
    } else {
      buckets.set(key, [entry]);
    }
  }

  const groups: ModelPickerProviderGroup[] = [];
  for (const [key, groupEntries] of buckets) {
    const representative =
      groupEntries.find((entry) => entry.isDefault && isProviderInstancePickerReady(entry)) ??
      groupEntries.find(isProviderInstancePickerReady) ??
      groupEntries.find((entry) => entry.isDefault) ??
      groupEntries[0]!;
    if (key === "relay:botvis") {
      groups.push({
        key,
        driverKind: representative.driverKind,
        label: "Botvis",
        representative,
        entries: groupEntries,
        relayKind: "botvis",
      });
      continue;
    }
    if (key === "relay:gettoken") {
      groups.push({
        key,
        driverKind: representative.driverKind,
        label: "GetToken",
        representative,
        entries: groupEntries,
        relayKind: "gettoken",
      });
      continue;
    }
    const isCustomEndpointGroup =
      representative.driverKind === "openaiCompatible" || representative.isCustomEndpoint === true;
    const driverLabel =
      !isCustomEndpointGroup && representative.driverKind !== "acpRegistry"
        ? PROVIDER_DISPLAY_NAMES[representative.driverKind]
        : undefined;
    const label = groupEntries.length > 1 && driverLabel ? driverLabel : representative.displayName;
    groups.push({
      key,
      driverKind: representative.driverKind,
      label,
      representative,
      entries: groupEntries,
      ...(isCustomEndpointGroup ? { isCustomEndpointGroup: true } : {}),
    });
  }
  // Surface our own Botvis relay right after Favorites, followed by GetToken, then native/custom entries.
  const orderWeight = (group: ModelPickerProviderGroup) => {
    if (group.relayKind === "botvis") return 0;
    if (group.relayKind === "gettoken") return 1;
    if (group.isCustomEndpointGroup) return 3;
    return 2;
  };
  return groups.toSorted((left, right) => orderWeight(left) - orderWeight(right));
}

export function isModelPickerEntrySelectable(
  entry: ProviderInstanceEntry,
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>,
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>,
): boolean {
  if (disabledInstanceIds?.has(entry.instanceId)) return false;
  return (
    isProviderInstancePickerReady(entry) ||
    (selectableUnavailableInstanceIds?.has(entry.instanceId) ?? false)
  );
}

export function isModelPickerGroupSelectable(
  group: ModelPickerProviderGroup,
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>,
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>,
): boolean {
  return group.entries.some((entry) =>
    isModelPickerEntrySelectable(entry, disabledInstanceIds, selectableUnavailableInstanceIds),
  );
}

function canRunSelectedModel(entry: ProviderInstanceEntry, model: string | undefined) {
  return entry.driverKind !== "antigravity" || !isModelUnavailableOnProvider(entry.snapshot, model);
}

export function resolveGroupSelectedInstance(
  group: ModelPickerProviderGroup,
  input: {
    readonly preferredInstanceId?: ProviderInstanceId | undefined;
    readonly activeInstanceId?: ProviderInstanceId | undefined;
    readonly disabledInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
    readonly selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
    readonly now?: number | undefined;
    readonly model?: string | undefined;
  } = {},
): ProviderInstanceId {
  const canPick = (entry: ProviderInstanceEntry) =>
    isModelPickerEntrySelectable(
      entry,
      input.disabledInstanceIds,
      input.selectableUnavailableInstanceIds,
    );

  if (input.preferredInstanceId !== undefined) {
    const preferred = group.entries.find(
      (entry) => entry.instanceId === input.preferredInstanceId && canPick(entry),
    );
    if (preferred) return preferred.instanceId;
  }

  if (input.activeInstanceId !== undefined) {
    const active = group.entries.find(
      (entry) => entry.instanceId === input.activeInstanceId && canPick(entry),
    );
    if (active) return active.instanceId;
  }

  const now = input.now ?? Date.now();
  const ready = group.entries.filter(
    (entry) =>
      canPick(entry) &&
      isProviderInstancePickerReady(entry) &&
      canRunSelectedModel(entry, input.model),
  );
  const readyNonExhausted = ready
    .map((entry, order) => {
      const quota = summarizeProviderAccountQuota(entry.snapshot, now, input.model);
      return {
        entry,
        order,
        exhausted: quota?.exhausted === true,
        remainingScore: quota ? quota.remainingPercent : 50,
      };
    })
    .filter((candidate) => !candidate.exhausted)
    .toSorted(
      (left, right) =>
        right.remainingScore - left.remainingScore ||
        Number(right.entry.isDefault) - Number(left.entry.isDefault) ||
        left.order - right.order,
    );
  if (readyNonExhausted[0]) return readyNonExhausted[0].entry.instanceId;

  if (ready[0]) return ready[0].instanceId;

  const anySelectable = group.entries.find(canPick);
  if (anySelectable) return anySelectable.instanceId;

  return group.entries[0]!.instanceId;
}

export function resolveAutoSwitchAccountInstance(
  group: ModelPickerProviderGroup,
  input: {
    readonly currentInstanceId: ProviderInstanceId;
    readonly disabledInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
    readonly selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
    readonly now?: number | undefined;
    readonly model?: string | undefined;
  },
): ProviderInstanceId {
  const now = input.now ?? Date.now();
  const canPick = (entry: ProviderInstanceEntry) =>
    isModelPickerEntrySelectable(
      entry,
      input.disabledInstanceIds,
      input.selectableUnavailableInstanceIds,
    );
  const current = group.entries.find((entry) => entry.instanceId === input.currentInstanceId);
  if (
    current &&
    canPick(current) &&
    isProviderInstancePickerReady(current) &&
    canRunSelectedModel(current, input.model) &&
    summarizeProviderAccountQuota(current.snapshot, now, input.model)?.exhausted !== true
  ) {
    return current.instanceId;
  }
  return resolveGroupSelectedInstance(group, {
    model: input.model,
    disabledInstanceIds: input.disabledInstanceIds,
    selectableUnavailableInstanceIds: input.selectableUnavailableInstanceIds,
    now,
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strips the redundant provider prefix (e.g. "Codex - ") when the user is already
 * inside that provider's account switcher, falling back to email or displayName.
 */
export function formatAccountShortLabel(entry: ProviderInstanceEntry, groupLabel: string): string {
  const rawName = entry.displayName.trim();
  const email = entry.snapshot.auth.email?.trim();
  const normalizedGroup = groupLabel.trim();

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

  return rawName || email || String(entry.instanceId);
}

export function formatAccountSecondaryLabel(
  entry: ProviderInstanceEntry,
  primaryLabel: string,
): string | null {
  const parts: string[] = [];
  const normalizedPrimary = primaryLabel.toLowerCase();
  const email = entry.snapshot.auth.email?.trim();
  if (email && !normalizedPrimary.includes(email.toLowerCase())) {
    parts.push(email);
  }
  if (entry.snapshot.auth.type === "apiKey") {
    parts.push("API key");
  }
  const endpoint = entry.snapshot.auth.endpoint?.trim();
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

export type ModelPickerAccountSelectionMode = "auto" | "manual";

export interface ModelPickerAccountDisplay {
  readonly mode: ModelPickerAccountSelectionMode;
  readonly accountLabel: string;
}

/**
 * Resolves the compact account indicator for a selected provider entry.
 * Returns `null` when the provider only has a single account in its group.
 */
export function resolveModelPickerAccountDisplay(input: {
  readonly activeEntry: ProviderInstanceEntry | null;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly accountSelectionMode?: ModelPickerAccountSelectionMode | undefined;
  readonly environmentAutoSwitch?: boolean | undefined;
  readonly hasEnvironment?: boolean | undefined;
}): ModelPickerAccountDisplay | null {
  const { activeEntry, entries } = input;
  if (!activeEntry) return null;
  if (activeEntry.relayProvider === "botvis" || activeEntry.relayProvider === "gettoken") {
    return null;
  }

  const groupKey = modelPickerGroupKey(activeEntry);
  let groupCount = 0;
  for (const candidate of entries) {
    if (modelPickerGroupKey(candidate) === groupKey) {
      groupCount += 1;
      if (groupCount > 1) break;
    }
  }
  if (groupCount <= 1) return null;

  const driverLabel =
    activeEntry.driverKind !== "acpRegistry" && activeEntry.driverKind !== "openaiCompatible"
      ? PROVIDER_DISPLAY_NAMES[activeEntry.driverKind]
      : undefined;
  const groupLabel = driverLabel ?? activeEntry.displayName;
  const rawName = activeEntry.displayName.trim();
  const email = activeEntry.snapshot.auth.email?.trim();
  const isAutoNumberedName =
    groupLabel.length > 0 && new RegExp(`^${escapeRegExp(groupLabel)}\\s*\\d+$`, "i").test(rawName);
  const accountLabel =
    isAutoNumberedName && email ? email : formatAccountShortLabel(activeEntry, groupLabel);

  const supportsAutoSwitch = isAutoSwitchableDriver(activeEntry.driverKind);
  const isAuto =
    input.accountSelectionMode !== undefined
      ? supportsAutoSwitch && input.accountSelectionMode === "auto"
      : supportsAutoSwitch &&
        input.hasEnvironment !== false &&
        input.environmentAutoSwitch === true;

  return {
    mode: isAuto ? "auto" : "manual",
    accountLabel,
  };
}

export function formatQuotaWindowTag(quota: ProviderAccountQuotaSummary): string {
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

function pushUniqueSourcePart(parts: string[], raw: string | null | undefined): void {
  const trimmed = raw?.trim();
  if (!trimmed) return;
  const lower = trimmed.toLowerCase();
  if (parts.some((existing) => existing.toLowerCase() === lower)) return;
  parts.push(trimmed);
}

/**
 * Formats a concise agent / provider / account / channel subtitle for cross-agent views
 * (such as Favorites and global model search) so identically named models can be told apart.
 */
export function formatModelPickerSourceLabel(input: {
  readonly entry: ProviderInstanceEntry;
  readonly hasMultipleAccountsInGroup?: boolean | undefined;
  readonly channelLabel?: string | undefined;
  readonly channelRouteKey?: string | undefined;
  readonly subProvider?: string | undefined;
  readonly slug?: string | undefined;
}): string {
  const { entry } = input;
  const parts: string[] = [];
  const driverLabel =
    entry.driverKind !== "acpRegistry" && entry.driverKind !== "openaiCompatible"
      ? PROVIDER_DISPLAY_NAMES[entry.driverKind]
      : undefined;
  const slugRoute =
    entry.relayProvider === "gettoken" && input.slug?.includes("/")
      ? input.slug.slice(0, input.slug.indexOf("/"))
      : undefined;
  const channel = input.channelLabel?.trim() || input.channelRouteKey?.trim() || slugRoute?.trim();

  if (entry.relayProvider === "botvis") {
    pushUniqueSourcePart(parts, "Botvis");
    pushUniqueSourcePart(parts, driverLabel);
    pushUniqueSourcePart(parts, input.subProvider);
    return parts.join(" · ");
  }

  if (entry.relayProvider === "gettoken") {
    pushUniqueSourcePart(parts, "GetToken");
    pushUniqueSourcePart(parts, driverLabel);
    pushUniqueSourcePart(parts, channel);
    pushUniqueSourcePart(parts, input.subProvider);
    return parts.join(" · ");
  }

  if (entry.driverKind === "openaiCompatible" || entry.isCustomEndpoint === true) {
    const displayName = entry.displayName.trim();
    pushUniqueSourcePart(parts, displayName);
    if (driverLabel && !displayName.toLowerCase().includes(driverLabel.toLowerCase())) {
      pushUniqueSourcePart(parts, driverLabel);
    }
    pushUniqueSourcePart(parts, channel);
    pushUniqueSourcePart(parts, input.subProvider);
    return parts.join(" · ");
  }

  if (entry.driverKind === "acpRegistry") {
    pushUniqueSourcePart(parts, entry.displayName);
    pushUniqueSourcePart(parts, channel);
    pushUniqueSourcePart(parts, input.subProvider);
    return parts.join(" · ");
  }

  const groupLabel = driverLabel ?? entry.displayName.trim();
  pushUniqueSourcePart(parts, groupLabel);
  const shortAccount = formatAccountShortLabel(entry, groupLabel);
  const hasCustomDisplayName = entry.displayName.trim().toLowerCase() !== groupLabel.toLowerCase();
  if (input.hasMultipleAccountsInGroup || hasCustomDisplayName) {
    pushUniqueSourcePart(parts, shortAccount);
  }
  pushUniqueSourcePart(parts, channel);
  pushUniqueSourcePart(parts, input.subProvider);
  return parts.join(" · ");
}
