import {
  ProviderDriverKind,
  ProviderInstanceId,
  isProviderDriverKind,
  resolveProviderInstanceEnabled,
  type ProviderInstanceConfig,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import {
  PROVIDER_SETTINGS_RELAY_LABELS,
  PROVIDER_SUBSCRIPTION_PLAN_OPTIONS,
  groupProviderAccountEntries,
  groupProviderSettingsEntries,
  isAntigravityFreeTierProvider,
  isProviderSettingsGroupKey,
  isProviderSettingsRelayKind,
  normalizeProviderSubscriptionExpiresAt,
  orderProviderUsageWindows,
  parseProviderSettingsRelayGroupKey,
  parseUsageWindowDisplay,
  providerSettingsGroupKeyForRelay,
  resolveProviderAccountDescriptor,
  resolveProviderPlanBadge,
  resolveProviderSubscriptionExpiry,
  summarizeProviderAccounts,
  type ParsedUsageWindowDisplay,
  type ProviderAccountDescriptor,
  type ProviderAccountGroup,
  type ProviderAccountsSummary,
  type ProviderDriverAccountCount,
  type ProviderSettingsGroup,
  type ProviderSettingsGroupKey,
  type ProviderSettingsRelayKind,
  type ProviderSubscriptionExpiry,
  type ProviderSubscriptionExpiryState,
  type UsageWindowHorizon,
} from "@t3tools/client-runtime/provider-settings";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

export {
  PROVIDER_SETTINGS_RELAY_LABELS,
  PROVIDER_SUBSCRIPTION_PLAN_OPTIONS,
  groupProviderAccountEntries,
  groupProviderSettingsEntries,
  isAntigravityFreeTierProvider,
  isProviderSettingsGroupKey,
  isProviderSettingsRelayKind,
  normalizeProviderSubscriptionExpiresAt,
  orderProviderUsageWindows,
  parseProviderSettingsRelayGroupKey,
  parseUsageWindowDisplay,
  providerSettingsGroupKeyForRelay,
  resolveProviderAccountDescriptor,
  resolveProviderPlanBadge,
  resolveProviderSubscriptionExpiry,
  summarizeProviderAccounts,
  type ParsedUsageWindowDisplay,
  type ProviderAccountDescriptor,
  type ProviderAccountGroup,
  type ProviderAccountsSummary,
  type ProviderDriverAccountCount,
  type ProviderSettingsGroup,
  type ProviderSettingsGroupKey,
  type ProviderSettingsRelayKind,
  type ProviderSubscriptionExpiry,
  type ProviderSubscriptionExpiryState,
  type UsageWindowHorizon,
};

export type ProviderDetailSection = "account" | "runtime" | "environment" | "models" | "sessions";

export const PROVIDER_DETAIL_SECTIONS = [
  "account",
  "runtime",
  "environment",
  "models",
  "sessions",
] as const satisfies ReadonlyArray<ProviderDetailSection>;

export function isProviderDetailSection(value: unknown): value is ProviderDetailSection {
  return (
    typeof value === "string" && (PROVIDER_DETAIL_SECTIONS as readonly string[]).includes(value)
  );
}

export type ProviderSettingsView =
  | { readonly kind: "overview" }
  | { readonly kind: "import"; readonly driver?: ProviderDriverKind | undefined }
  | { readonly kind: "category"; readonly driver: ProviderDriverKind }
  | { readonly kind: "relay"; readonly relay: ProviderSettingsRelayKind }
  | {
      readonly kind: "instance";
      readonly instanceId: ProviderInstanceId;
      readonly driver?: ProviderDriverKind | undefined;
      readonly relay?: ProviderSettingsRelayKind | undefined;
      readonly section?: ProviderDetailSection | undefined;
    };

export function resolveProviderSettingsView(input: {
  readonly view?: "import" | undefined;
  readonly driver?: ProviderDriverKind | undefined;
  readonly relay?: ProviderSettingsRelayKind | undefined;
  readonly instanceId?: ProviderInstanceId | undefined;
  readonly section?: ProviderDetailSection | undefined;
}): ProviderSettingsView {
  if (input.view === "import") {
    return input.driver !== undefined
      ? { kind: "import", driver: input.driver }
      : { kind: "import" };
  }
  if (input.instanceId !== undefined) {
    return {
      kind: "instance",
      instanceId: input.instanceId,
      ...(input.driver !== undefined ? { driver: input.driver } : {}),
      ...(input.relay !== undefined ? { relay: input.relay } : {}),
      ...(input.section !== undefined ? { section: input.section } : {}),
    };
  }
  if (input.relay !== undefined) {
    return { kind: "relay", relay: input.relay };
  }
  if (input.driver !== undefined) {
    return { kind: "category", driver: input.driver };
  }
  return { kind: "overview" };
}

export function parseProviderSettingsViewSearch(raw: Record<string, unknown>): {
  readonly view?: "import";
  readonly driver?: ProviderDriverKind;
  readonly relay?: ProviderSettingsRelayKind;
  readonly section?: ProviderDetailSection;
} {
  const trimmedDriver = typeof raw.driver === "string" ? raw.driver.trim() : "";
  const trimmedRelay = typeof raw.relay === "string" ? raw.relay.trim() : "";
  return {
    ...(raw.view === "import" ? { view: "import" as const } : {}),
    ...(trimmedDriver.length > 0 && isProviderDriverKind(trimmedDriver)
      ? { driver: trimmedDriver }
      : {}),
    ...(isProviderSettingsRelayKind(trimmedRelay) ? { relay: trimmedRelay } : {}),
    ...(isProviderDetailSection(raw.section) ? { section: raw.section } : {}),
  };
}

function readNonEmptyConfigString(config: unknown, key: string): string | null {
  if (config === null || typeof config !== "object") return null;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function readPlainEnvString(
  environment: ProviderInstanceConfig["environment"],
  name: string,
): string | null {
  const entry = environment?.find(
    (variable) =>
      variable.name === name &&
      !variable.valueRedacted &&
      typeof variable.value === "string" &&
      variable.value.trim().length > 0,
  );
  return entry && typeof entry.value === "string" ? entry.value.trim() : null;
}

const DEFAULT_CODEX_HOME = "~/.codex";
const DEFAULT_CODEX_INSTANCE_ID = ProviderInstanceId.make("codex");
const CODEX_DRIVER_KIND = ProviderDriverKind.make("codex");

export interface DuplicateCodexHomeSibling {
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
}

export interface DuplicateCodexHomeConflict {
  readonly effectiveHomePath: string;
  readonly siblings: ReadonlyArray<DuplicateCodexHomeSibling>;
}

export interface FindDuplicateCodexHomesOptions {
  /** Include the implicit default "codex" instance when it is absent from `providerInstances`. */
  readonly includeImplicitDefault?: boolean | undefined;
  /** Optional display name overrides keyed by instanceId. */
  readonly displayNames?: Readonly<Record<string, string | undefined>> | undefined;
}

export function normalizeCodexHomePath(rawPath: string | null | undefined): string {
  const trimmed = rawPath?.trim() ?? "";
  if (trimmed.length === 0) {
    return DEFAULT_CODEX_HOME;
  }
  let normalized = trimmed.replaceAll("\\", "/").replace(/\/{2,}/g, "/");
  while (normalized.includes("/./")) {
    normalized = normalized.replaceAll("/./", "/");
  }
  while (normalized.length > 1 && (normalized.endsWith("/") || normalized.endsWith("/."))) {
    normalized = normalized.endsWith("/.") ? normalized.slice(0, -2) : normalized.slice(0, -1);
  }
  return normalized.length === 0 ? "/" : normalized;
}

export function resolveEffectiveCodexHomePath(
  instance: Pick<ProviderInstanceConfig, "config" | "environment">,
): string {
  const raw =
    readNonEmptyConfigString(instance.config, "shadowHomePath") ??
    readNonEmptyConfigString(instance.config, "homePath") ??
    readPlainEnvString(instance.environment, "CODEX_HOME") ??
    DEFAULT_CODEX_HOME;
  return normalizeCodexHomePath(raw);
}

/**
 * Finds enabled Codex instances that resolve to the same effective CODEX_HOME credential store.
 * Returns a map from each conflicting instanceId to the shared path and sibling instances.
 */
export function findDuplicateCodexHomes(
  providerInstances: Readonly<Record<string, ProviderInstanceConfig>>,
  options?: FindDuplicateCodexHomesOptions,
): ReadonlyMap<ProviderInstanceId, DuplicateCodexHomeConflict> {
  const entries: Array<{
    readonly instanceId: ProviderInstanceId;
    readonly displayName: string;
    readonly effectiveHomePath: string;
  }> = [];

  let hasExplicitDefaultCodex = false;
  for (const [rawId, instance] of Object.entries(providerInstances)) {
    if (rawId === DEFAULT_CODEX_INSTANCE_ID) {
      hasExplicitDefaultCodex = true;
    }
    if (instance.driver !== CODEX_DRIVER_KIND) continue;
    if (!resolveProviderInstanceEnabled(instance)) continue;

    const instanceId = ProviderInstanceId.make(rawId);
    const displayName =
      options?.displayNames?.[rawId]?.trim() ||
      instance.displayName?.trim() ||
      (instanceId === DEFAULT_CODEX_INSTANCE_ID ? "Codex" : rawId);
    entries.push({
      instanceId,
      displayName,
      effectiveHomePath: resolveEffectiveCodexHomePath(instance),
    });
  }

  if (options?.includeImplicitDefault && !hasExplicitDefaultCodex) {
    const displayName = options.displayNames?.[DEFAULT_CODEX_INSTANCE_ID]?.trim() || "Codex";
    entries.unshift({
      instanceId: DEFAULT_CODEX_INSTANCE_ID,
      displayName,
      effectiveHomePath: DEFAULT_CODEX_HOME,
    });
  }

  const byEffectiveHome = new Map<string, Array<(typeof entries)[number]>>();
  for (const entry of entries) {
    const group = byEffectiveHome.get(entry.effectiveHomePath);
    if (group) {
      group.push(entry);
    } else {
      byEffectiveHome.set(entry.effectiveHomePath, [entry]);
    }
  }

  const conflicts = new Map<ProviderInstanceId, DuplicateCodexHomeConflict>();
  for (const [effectiveHomePath, group] of byEffectiveHome) {
    if (group.length < 2) continue;
    for (const entry of group) {
      conflicts.set(entry.instanceId, {
        effectiveHomePath,
        siblings: group
          .filter((other) => other.instanceId !== entry.instanceId)
          .map(({ instanceId, displayName }) => ({ instanceId, displayName })),
      });
    }
  }

  return conflicts;
}

export function formatDuplicateCodexHomeConflictTooltip(
  conflict: DuplicateCodexHomeConflict,
  resolve: MessageResolver = m,
): string {
  return resolve(
    msg(
      "Shares {path} with {others}. Set a separate CODEX_HOME or shadow home path to isolate credentials.",
      {
        path: conflict.effectiveHomePath,
        others: conflict.siblings.map((sibling) => sibling.displayName).join(", "),
      },
    ),
  );
}

export function formatProviderSubscriptionExpiryBadge(
  expiry: ProviderSubscriptionExpiry,
  resolve: MessageResolver = m,
): string {
  if (expiry.daysRemaining < 0) {
    return resolve(msg("Expired"));
  }
  if (expiry.daysRemaining === 0) {
    return resolve(
      msg("Ends today", { $context: "short badge for a subscription expiring today" }),
    );
  }
  return resolve(
    msg("in {days}d", {
      days: expiry.daysRemaining,
      $context: "short relative countdown badge for a subscription expiration date, e.g. in 30d",
    }),
  );
}

export function formatProviderSubscriptionExpiryTitle(
  expiry: ProviderSubscriptionExpiry,
  resolve: MessageResolver = m,
): string {
  return expiry.state === "expired"
    ? resolve(msg("Expired {date}", { date: expiry.date }))
    : resolve(msg("Expires {date}", { date: expiry.date }));
}

export type VerificationRecheckOutcome = "verified" | "still_required" | "probe_failed";

export function classifyVerificationRecheckOutcome(
  before: ServerProviderUsageLimits | undefined,
  after: ServerProviderUsageLimits | undefined,
): VerificationRecheckOutcome | null {
  if (before?.unavailable?.verificationRequired !== true) {
    return null;
  }
  if (after?.unavailable?.verificationRequired === true) {
    return "still_required";
  }
  if (after === undefined || after.unavailable?.reason === "probeFailed") {
    return "probe_failed";
  }
  if (after.unavailable !== undefined) {
    return null;
  }
  return "verified";
}
