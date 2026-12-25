import {
  ProviderDriverKind,
  ProviderInstanceId,
  isProviderDriverKind,
  resolveProviderInstanceEnabled,
  type ProviderInstanceConfig,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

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

export type ProviderSettingsRelayKind = "botvis" | "gettoken";

export type ProviderSettingsGroupKey = ProviderDriverKind | `relay:${ProviderSettingsRelayKind}`;

export const PROVIDER_SETTINGS_RELAY_LABELS: Readonly<Record<ProviderSettingsRelayKind, string>> = {
  botvis: "Botvis",
  gettoken: "GetToken",
};

export function isProviderSettingsRelayKind(value: unknown): value is ProviderSettingsRelayKind {
  return value === "botvis" || value === "gettoken";
}

export function providerSettingsGroupKeyForRelay(
  relay: ProviderSettingsRelayKind,
): ProviderSettingsGroupKey {
  return `relay:${relay}`;
}

export function parseProviderSettingsRelayGroupKey(
  value: string | null | undefined,
): ProviderSettingsRelayKind | null {
  if (value === "relay:gettoken") return "gettoken";
  if (value === "relay:botvis") return "botvis";
  return null;
}

export function isProviderSettingsGroupKey(value: unknown): value is ProviderSettingsGroupKey {
  return (
    typeof value === "string" &&
    (parseProviderSettingsRelayGroupKey(value) !== null || isProviderDriverKind(value))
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

export type ProviderAccountDescriptor =
  | { readonly kind: "email"; readonly value: string }
  | { readonly kind: "endpoint"; readonly value: string }
  | { readonly kind: "path"; readonly value: string };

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

export function resolveProviderAccountDescriptor(input: {
  readonly instance: ProviderInstanceConfig;
  readonly liveProvider: ServerProvider | undefined;
}): ProviderAccountDescriptor | null {
  const email = input.liveProvider?.auth.email?.trim();
  if (email) {
    return { kind: "email", value: email };
  }

  const endpoint = input.liveProvider?.auth.endpoint?.trim();
  if (endpoint) {
    return { kind: "endpoint", value: endpoint };
  }

  const homePath =
    readNonEmptyConfigString(input.instance.config, "shadowHomePath") ??
    readNonEmptyConfigString(input.instance.config, "homePath") ??
    readPlainEnvString(input.instance.environment, "GROK_HOME");
  if (homePath) {
    return { kind: "path", value: homePath };
  }

  return null;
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

export const PROVIDER_SUBSCRIPTION_PLAN_OPTIONS = [
  "Free",
  "Pro",
  "Ultra",
  "Plus",
  "Max",
  "Team",
  "Enterprise",
] as const;

const PLAN_TIER_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bultra\b/i, "Ultra"],
  [/\bpro\b/i, "Pro"],
  [/\bmax\b/i, "Max"],
  [/\bplus\b/i, "Plus"],
  [/\bteam\b/i, "Team"],
  [/\benterprise\b/i, "Enterprise"],
  [/\bfree\b/i, "Free"],
];

const EXPIRES_AT_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const EXPIRING_SOON_DAYS = 7;
const MS_PER_DAY = 86_400_000;

export type ProviderSubscriptionExpiryState = "active" | "expiringSoon" | "expired";

export interface ProviderSubscriptionExpiry {
  readonly date: string;
  readonly daysRemaining: number;
  readonly state: ProviderSubscriptionExpiryState;
}

function parseCalendarDateParts(value: string | undefined): {
  readonly date: string;
  readonly year: number;
  readonly month: number;
  readonly day: number;
} | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const match = EXPIRES_AT_DATE_PATTERN.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null;
  }
  return { date: trimmed, year, month, day };
}

export function normalizeProviderSubscriptionExpiresAt(
  value: string | undefined,
): string | undefined {
  return parseCalendarDateParts(value)?.date;
}

export function resolveProviderSubscriptionExpiry(
  expiresAt: string | undefined,
  nowMs: number = Date.now(),
): ProviderSubscriptionExpiry | null {
  const parsed = parseCalendarDateParts(expiresAt);
  if (!parsed) return null;
  const nowDate = new Date(nowMs);
  const todayUtcMs = Date.UTC(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const expiryUtcMs = Date.UTC(parsed.year, parsed.month - 1, parsed.day);
  const daysRemaining = Math.round((expiryUtcMs - todayUtcMs) / MS_PER_DAY);
  const state: ProviderSubscriptionExpiryState =
    daysRemaining < 0 ? "expired" : daysRemaining <= EXPIRING_SOON_DAYS ? "expiringSoon" : "active";
  return {
    date: parsed.date,
    daysRemaining,
    state,
  };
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

export function isAntigravityFreeTierProvider(liveProvider: ServerProvider | undefined): boolean {
  if (!liveProvider || liveProvider.driver !== "antigravity") return false;
  if (liveProvider.auth.status !== "authenticated") return false;
  if (liveProvider.auth.type !== undefined && liveProvider.auth.type !== "oauth-personal") {
    return false;
  }
  const limits = liveProvider.usageLimits;
  if (!limits || limits.unavailable !== undefined || limits.windows.length === 0) {
    return false;
  }
  return limits.windows.every(
    (window) => window.kind === "weekly" && window.id.startsWith("gemini-"),
  );
}

export function resolveProviderPlanBadge(
  liveProvider: ServerProvider | undefined,
  instance?: Pick<ProviderInstanceConfig, "subscriptionPlan"> | undefined,
): string | null {
  if (isAntigravityFreeTierProvider(liveProvider)) {
    return PROVIDER_SUBSCRIPTION_PLAN_OPTIONS[0];
  }
  const manualPlan = instance?.subscriptionPlan?.trim();
  if (manualPlan) {
    for (const [pattern, badge] of PLAN_TIER_PATTERNS) {
      if (pattern.test(manualPlan)) return badge;
    }
    return manualPlan;
  }
  const label = liveProvider?.auth.label?.trim();
  if (!label) return null;
  for (const [pattern, badge] of PLAN_TIER_PATTERNS) {
    if (pattern.test(label)) return badge;
  }
  return null;
}

export interface ProviderAccountGroup<T> {
  readonly driver: ProviderDriverKind;
  readonly items: ReadonlyArray<T>;
}

export interface ProviderSettingsGroup<T> {
  readonly key: ProviderSettingsGroupKey;
  readonly driver: ProviderDriverKind;
  readonly relay?: ProviderSettingsRelayKind | undefined;
  readonly items: ReadonlyArray<T>;
}

export function groupProviderAccountEntries<T extends { readonly driver: ProviderDriverKind }>(
  entries: ReadonlyArray<T>,
): ReadonlyArray<ProviderAccountGroup<T>> {
  const groups = new Map<ProviderDriverKind, T[]>();
  for (const entry of entries) {
    const existing = groups.get(entry.driver);
    if (existing) {
      existing.push(entry);
    } else {
      groups.set(entry.driver, [entry]);
    }
  }
  return Array.from(groups.entries(), ([driver, items]) => ({ driver, items }));
}

/**
 * Groups provider settings rows into peer agent providers: native drivers stay grouped by
 * driver kind, while third-party/managed relay instances (e.g. GetToken, Botvis) form their
 * own peer provider groups placed alongside native drivers rather than nested under Codex/Claude.
 */
export function groupProviderSettingsEntries<
  T extends {
    readonly driver: ProviderDriverKind;
    readonly relayProvider?: ProviderSettingsRelayKind | undefined;
  },
>(entries: ReadonlyArray<T>): ReadonlyArray<ProviderSettingsGroup<T>> {
  const nativeGroups = new Map<ProviderDriverKind, T[]>();
  const relayGroups = new Map<ProviderSettingsRelayKind, T[]>();

  for (const entry of entries) {
    if (entry.relayProvider !== undefined) {
      const existing = relayGroups.get(entry.relayProvider);
      if (existing) {
        existing.push(entry);
      } else {
        relayGroups.set(entry.relayProvider, [entry]);
      }
      continue;
    }
    const existing = nativeGroups.get(entry.driver);
    if (existing) {
      existing.push(entry);
    } else {
      nativeGroups.set(entry.driver, [entry]);
    }
  }

  const result: ProviderSettingsGroup<T>[] = [];
  for (const [driver, items] of nativeGroups) {
    result.push({ key: driver, driver, items });
  }
  for (const [relay, items] of relayGroups) {
    result.push({
      key: providerSettingsGroupKeyForRelay(relay),
      driver: items[0]!.driver,
      relay,
      items,
    });
  }
  return result;
}

export interface ProviderDriverAccountCount {
  readonly driver: ProviderDriverKind;
  readonly count: number;
  readonly enabledCount: number;
  readonly authenticatedCount: number;
}

export interface ProviderAccountsSummary {
  readonly total: number;
  readonly enabled: number;
  readonly authenticated: number;
  readonly byDriver: ReadonlyArray<ProviderDriverAccountCount>;
}

export function summarizeProviderAccounts(
  entries: ReadonlyArray<{
    readonly driver: ProviderDriverKind;
    readonly enabled: boolean;
    readonly authenticated: boolean;
  }>,
): ProviderAccountsSummary {
  let enabled = 0;
  let authenticated = 0;
  const countsByDriver = new Map<
    ProviderDriverKind,
    { count: number; enabledCount: number; authenticatedCount: number }
  >();

  for (const entry of entries) {
    if (entry.enabled) enabled += 1;
    if (entry.authenticated) authenticated += 1;
    const current = countsByDriver.get(entry.driver);
    if (current) {
      current.count += 1;
      if (entry.enabled) current.enabledCount += 1;
      if (entry.authenticated) current.authenticatedCount += 1;
    } else {
      countsByDriver.set(entry.driver, {
        count: 1,
        enabledCount: entry.enabled ? 1 : 0,
        authenticatedCount: entry.authenticated ? 1 : 0,
      });
    }
  }

  return {
    total: entries.length,
    enabled,
    authenticated,
    byDriver: Array.from(countsByDriver, ([driver, counts]) => ({
      driver,
      ...counts,
    })),
  };
}

const USAGE_WINDOW_KIND_ORDER: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

const HORIZON_LABEL_SUFFIX_PATTERN =
  /^(?:5[- ]?hour|5h|session|weekly|7[- ]?day|7d|monthly|30[- ]?day|30d|quota)$/i;

export type UsageWindowHorizon =
  | { readonly kind: "hours"; readonly value: number }
  | { readonly kind: "days"; readonly value: number }
  | { readonly kind: "weekly" }
  | { readonly kind: "monthly" }
  | { readonly kind: "session" }
  | { readonly kind: "custom"; readonly label: string };

export interface ParsedUsageWindowDisplay {
  readonly scopeLabel: string | null;
  readonly horizon: UsageWindowHorizon;
}

export function orderProviderUsageWindows(
  driver: ProviderDriverKind,
  windows: ReadonlyArray<ServerProviderUsageWindow>,
): ReadonlyArray<ServerProviderUsageWindow> {
  if (windows.length <= 1) return windows;
  if (driver === "antigravity") {
    return [...windows].sort(
      (left, right) =>
        Number(!left.id.startsWith("gemini-")) - Number(!right.id.startsWith("gemini-")) ||
        left.id
          .replace(/-(5h|weekly|quota)$/, "")
          .localeCompare(right.id.replace(/-(5h|weekly|quota)$/, "")) ||
        USAGE_WINDOW_KIND_ORDER[left.kind] - USAGE_WINDOW_KIND_ORDER[right.kind],
    );
  }
  if (driver === "cursor") {
    const hasAuto = windows.some((window) => window.id === "autoPercentUsed");
    const hasApi = windows.some((window) => window.id === "apiPercentUsed");
    const filtered =
      hasAuto && hasApi ? windows.filter((window) => window.id !== "totalPercentUsed") : windows;
    return [...filtered].sort(
      (left, right) => USAGE_WINDOW_KIND_ORDER[left.kind] - USAGE_WINDOW_KIND_ORDER[right.kind],
    );
  }
  return [...windows].sort(
    (left, right) => USAGE_WINDOW_KIND_ORDER[left.kind] - USAGE_WINDOW_KIND_ORDER[right.kind],
  );
}

export function parseUsageWindowDisplay(
  window: Pick<ServerProviderUsageWindow, "kind" | "label" | "windowDurationMins">,
): ParsedUsageWindowDisplay {
  const parts = window.label
    .split("·")
    .map((part) => part.trim())
    .filter(Boolean);
  let scopeLabel: string | null = null;
  if (parts.length >= 2) {
    const tail = parts.at(-1)!;
    if (HORIZON_LABEL_SUFFIX_PATTERN.test(tail)) {
      scopeLabel = parts.slice(0, -1).join(" · ");
    } else {
      scopeLabel = window.label.trim();
    }
  } else if (parts.length === 1 && !HORIZON_LABEL_SUFFIX_PATTERN.test(parts[0]!)) {
    scopeLabel = parts[0]!;
  }

  let horizon: UsageWindowHorizon;
  if (
    window.windowDurationMins !== undefined &&
    Number.isFinite(window.windowDurationMins) &&
    window.windowDurationMins > 0
  ) {
    if (window.windowDurationMins % (24 * 60) === 0) {
      horizon = { kind: "days", value: window.windowDurationMins / (24 * 60) };
    } else if (window.windowDurationMins % 60 === 0) {
      horizon = { kind: "hours", value: window.windowDurationMins / 60 };
    } else {
      horizon = { kind: "custom", label: window.label.trim() };
    }
  } else if (window.kind === "weekly") {
    horizon = { kind: "days", value: 7 };
  } else if (window.kind === "monthly") {
    horizon = { kind: "monthly" };
  } else if (window.kind === "session") {
    horizon = /\b5[- ]?h/i.test(window.label) ? { kind: "hours", value: 5 } : { kind: "session" };
  } else {
    horizon = { kind: "custom", label: window.label.trim() };
  }

  return { scopeLabel, horizon };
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
