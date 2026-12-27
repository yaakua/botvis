import * as DateTime from "effect/DateTime";
import {
  defaultInstanceIdForDriver,
  isProviderDriverKind,
  ProviderDriverKind,
  type ProjectId,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  isProviderRateLimited,
  summarizeAntigravityQuotaPools,
  summarizeProviderAccountQuota,
} from "@t3tools/shared/providerAccountSwitch";
import { providerRateLimitUntil } from "@t3tools/shared/usageLimits";
import type { ServerProviderUsageWindow } from "@t3tools/contracts";

import { detectRelayProvider } from "./modelPicker/relayProvider.ts";
import { providerClients } from "./providerClients.ts";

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

export function resolveProviderSettingsGroupLabel(groupKey: ProviderSettingsGroupKey): string {
  const relay = parseProviderSettingsRelayGroupKey(groupKey);
  if (relay !== null) return PROVIDER_SETTINGS_RELAY_LABELS[relay];
  return providerClients.get(groupKey as ProviderDriverKind)?.label ?? String(groupKey);
}

/** @public Used by apps/mobile, which Botvis keeps outside the pnpm workspace. */
export function resolveProviderInstanceDisplayTitle(input: {
  readonly driver: ProviderDriverKind;
  readonly explicitInstance?: Pick<ProviderInstanceConfig, "displayName"> | undefined;
  readonly liveProvider?: Pick<ServerProvider, "displayName"> | undefined;
}): string {
  return (
    input.explicitInstance?.displayName?.trim() ||
    input.liveProvider?.displayName?.trim() ||
    providerClients.get(input.driver)?.label ||
    String(input.driver)
  );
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

export interface ProviderSettingsInstanceRow {
  readonly instanceId: ProviderInstanceId;
  /** Undefined for a default slot the user never configured. */
  readonly explicitInstance: ProviderInstanceConfig | undefined;
  readonly driver: ProviderDriverKind;
  readonly relayProvider?: ProviderSettingsRelayKind | undefined;
  readonly isDefault: boolean;
  readonly isDirty?: boolean;
}

const PROVIDER_SETTINGS_DEFINITIONS = providerClients.definitions.map((definition) => ({
  provider: definition.driverKind,
  hasDefaultInstance: definition.hasDefaultInstance !== false,
}));

const CURSOR_DEFAULT_INSTANCE_ID = defaultInstanceIdForDriver(ProviderDriverKind.make("cursor"));

/**
 * Builds the canonical list of provider instances shown in Settings across PC and Mobile.
 *
 * Excludes removed instances (`removed && enabled === false`) and unconfigured default slots for
 * opt-in drivers (such as Cursor and Antigravity), while preserving all configured accounts,
 * default Codex/Claude slots, and Botvis/GetToken relay metadata.
 */
export function buildProviderSettingsRows(input: {
  readonly settings: Pick<ServerSettings, "providerInstances">;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
}): ReadonlyArray<ProviderSettingsInstanceRow> {
  const { settings, serverProviders, targetInstanceId } = input;
  const liveProviderByInstanceId = new Map(
    serverProviders.map((provider) => [provider.instanceId, provider] as const),
  );

  const visibleProviderSettings = PROVIDER_SETTINGS_DEFINITIONS.filter(
    (providerSettings) =>
      providerSettings.provider !== "cursor" ||
      liveProviderByInstanceId.has(CURSOR_DEFAULT_INSTANCE_ID),
  );

  const resolveRowRelayProvider = (
    instanceId: ProviderInstanceId,
    explicitInstance: ProviderInstanceConfig | undefined,
  ): ProviderSettingsRelayKind | undefined => {
    const liveProvider = liveProviderByInstanceId.get(instanceId);
    const config =
      explicitInstance?.config !== null && typeof explicitInstance?.config === "object"
        ? (explicitInstance.config as Readonly<Record<string, unknown>>)
        : null;
    const detected = detectRelayProvider({
      instanceId,
      configRelayProvider: config?.relayProvider,
      endpointUrl: config?.apiBaseUrl ?? liveProvider?.auth.endpoint,
    });
    return isProviderSettingsRelayKind(detected) ? detected : undefined;
  };

  const instancesByDriver = new Map<
    ProviderDriverKind,
    Array<[ProviderInstanceId, ProviderInstanceConfig]>
  >();
  for (const [rawId, instance] of Object.entries(settings.providerInstances ?? {})) {
    if (instance.removed && instance.enabled === false) continue;
    const driver = instance.driver;
    const list = instancesByDriver.get(driver) ?? [];
    list.push([rawId as ProviderInstanceId, instance]);
    instancesByDriver.set(driver, list);
  }

  const defaultSlotIdsBySource = new Set<string>(
    visibleProviderSettings.map((providerSettings) =>
      String(defaultInstanceIdForDriver(providerSettings.provider)),
    ),
  );

  const rows: ProviderSettingsInstanceRow[] = [];
  const visibleDriverKinds = new Set<ProviderDriverKind>(
    visibleProviderSettings.map((providerSettings) => providerSettings.provider),
  );

  for (const providerSettings of visibleProviderSettings) {
    const driver = providerSettings.provider;
    const defaultInstanceId = defaultInstanceIdForDriver(driver);
    const explicitInstance = settings.providerInstances?.[defaultInstanceId];
    const isDirty = explicitInstance !== undefined;
    const hasDefaultSlot = providerSettings.hasDefaultInstance || explicitInstance !== undefined;
    if (
      hasDefaultSlot &&
      !(explicitInstance?.removed && explicitInstance.enabled === false) &&
      (driver === "codex" ||
        driver === "claudeAgent" ||
        isDirty ||
        resolveProviderInstanceEnabled(explicitInstance ?? { driver }) ||
        defaultInstanceId === targetInstanceId)
    ) {
      rows.push({
        instanceId: defaultInstanceId,
        explicitInstance,
        driver,
        relayProvider: resolveRowRelayProvider(defaultInstanceId, explicitInstance),
        isDefault: true,
        isDirty,
      });
    }
    for (const [id, instance] of instancesByDriver.get(providerSettings.provider) ?? []) {
      if (id === defaultInstanceId) continue;
      rows.push({
        instanceId: id,
        explicitInstance: instance,
        driver: instance.driver,
        relayProvider: resolveRowRelayProvider(id, instance),
        isDefault: false,
      });
    }
  }
  for (const [driver, list] of instancesByDriver) {
    if (visibleDriverKinds.has(driver)) continue;
    for (const [id, instance] of list) {
      rows.push({
        instanceId: id,
        explicitInstance: instance,
        driver: instance.driver,
        relayProvider: resolveRowRelayProvider(id, instance),
        isDefault: defaultSlotIdsBySource.has(String(id)),
      });
    }
  }

  return rows;
}

/** @public Used by apps/mobile, which Botvis keeps outside the pnpm workspace. */
export function resolveProviderSettingsRowEnabled(input: {
  readonly settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;
  readonly row: Pick<ProviderSettingsInstanceRow, "instanceId" | "explicitInstance" | "driver">;
  readonly projectId?: ProjectId | null | undefined;
  readonly supportsProjectOverrides?: boolean | undefined;
}): boolean {
  if (input.projectId != null && input.supportsProjectOverrides === true) {
    return resolveProjectProviderInstanceEnabled(
      input.settings,
      input.projectId,
      input.row.instanceId,
    );
  }
  return resolveProviderInstanceEnabled(input.row.explicitInstance ?? { driver: input.row.driver });
}

export type ProviderStatusKey = "checking" | "disabled" | "error" | "neutral" | "ready" | "warning";

// Antigravity's local health check verifies installation, not Google sign-in.
// API-key and Agent Platform warnings still need attention.
export function isAntigravitySignInUnchecked(provider: ServerProvider): boolean {
  return (
    provider.driver === "antigravity" &&
    provider.installed &&
    provider.status === "warning" &&
    provider.auth.status === "unknown" &&
    (provider.auth.type === undefined ||
      provider.auth.type === "oauth-personal" ||
      provider.auth.type === "oauth-business")
  );
}

/** Until a check reports, a provider is neither missing nor in need of attention. */
export function getProviderStatusKey(
  provider: ServerProvider | undefined,
  enabled: boolean = provider?.enabled ?? true,
): ProviderStatusKey {
  if (!enabled || provider?.enabled === false) return "disabled";
  if (provider === undefined || provider.statusPending === true) return "checking";
  if (isAntigravitySignInUnchecked(provider)) return "neutral";
  return provider.status;
}

export function getProviderVersionLabel(version: string | null | undefined): string | null {
  if (!version) return null;
  const antigravity = /^agy_acp_server_(\d{4})(\d{2})(\d{2})_\d+(?:_(\w+))?$/.exec(version);
  if (antigravity) {
    const [, year, month, day, candidate] = antigravity;
    return `${year}-${month}-${day}${candidate ? ` ${candidate}` : ""}`;
  }
  return /^\d/.test(version) ? `v${version}` : version;
}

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
  const utc = DateTime.toPartsUtc(DateTime.makeUnsafe(Date.UTC(year, month - 1, day)));
  if (utc.year !== year || utc.month !== month || utc.day !== day) {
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
  nowMs: number = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): ProviderSubscriptionExpiry | null {
  const parsed = parseCalendarDateParts(expiresAt);
  if (!parsed) return null;
  // @effect-diagnostics-next-line globalDate:off - local calendar day comparison for YYYY-MM-DD expiry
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

export type ProviderQuotaAvailabilityStatus =
  | "available"
  | "low"
  | "partial"
  | "exhausted"
  | "rate_limited"
  | "verification_required"
  | "probe_failed";

/**
 * Resolves the canonical account-level quota availability status shown alongside provider rows
 * on both PC and Mobile.
 */
export function resolveProviderQuotaAvailability(
  provider: ServerProvider | undefined,
  enabled: boolean,
  now: number,
): ProviderQuotaAvailabilityStatus | null {
  if (!enabled || !provider || !provider.enabled) return null;
  if (provider.usageLimits?.unavailable?.verificationRequired === true) {
    return "verification_required";
  }
  if (provider.driver === "antigravity") {
    const pools = summarizeAntigravityQuotaPools(provider, now);
    if (pools.length > 0) {
      let exhaustedPools = 0;
      let lowestRemaining = 100;
      for (const { pool, windows } of pools) {
        const poolExhausted =
          windows.some((window) => window.exhausted) ||
          providerRateLimitUntil(provider, now, pool === "gemini" ? "gemini" : "3p-model") !==
            undefined;
        if (poolExhausted) {
          exhaustedPools += 1;
        } else {
          for (const window of windows) {
            if (window.remainingPercent < lowestRemaining) {
              lowestRemaining = window.remainingPercent;
            }
          }
        }
      }
      if (exhaustedPools === pools.length) return "exhausted";
      if (exhaustedPools > 0) return "partial";
      return lowestRemaining <= 20 ? "low" : "available";
    }
  }
  if (isProviderRateLimited(provider, now)) {
    return "rate_limited";
  }
  const exhausted = isProviderAccountQuotaExhausted(provider, now);
  if (exhausted === true) return "exhausted";
  if (exhausted === false) {
    const summary = summarizeProviderAccountQuota(provider, now);
    if (summary && summary.remainingPercent <= 20) return "low";
    return "available";
  }
  if (provider.usageLimits?.unavailable?.reason === "probeFailed") {
    return "probe_failed";
  }
  return null;
}

export function isProviderAccountQuotaExhausted(
  provider: ServerProvider | undefined,
  now: number,
): boolean | null {
  if (!provider) return null;
  if (provider.driver === "antigravity") {
    const pools = summarizeAntigravityQuotaPools(provider, now);
    if (pools.length > 0) {
      return pools.every(
        ({ pool, windows }) =>
          windows.some((window) => window.exhausted) ||
          providerRateLimitUntil(provider, now, pool === "gemini" ? "gemini" : "3p-model") !==
            undefined,
      );
    }
  }
  const summary = summarizeProviderAccountQuota(provider, now);
  return summary ? summary.exhausted : null;
}

/** @public Used by apps/mobile, which Botvis keeps outside the pnpm workspace. */
export function resolveConfiguredDefaultProviderGroupKey(input: {
  readonly settings: Pick<
    ServerSettings,
    "providerInstances" | "projectSettingsOverrides" | "defaultModelSelection"
  >;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly rows: ReadonlyArray<ProviderSettingsInstanceRow>;
  readonly projectId?: ProjectId | null | undefined;
}): ProviderSettingsGroupKey | null {
  const selection =
    input.projectId != null
      ? (input.settings.projectSettingsOverrides[input.projectId]?.defaultModelSelection ??
        input.settings.defaultModelSelection)
      : input.settings.defaultModelSelection;
  if (selection === null) return null;

  const matchedRow = input.rows.find((row) => row.instanceId === selection.instanceId);
  if (matchedRow) {
    return matchedRow.relayProvider !== undefined
      ? providerSettingsGroupKeyForRelay(matchedRow.relayProvider)
      : matchedRow.driver;
  }

  const fromLive = input.serverProviders.find(
    (provider) => provider.instanceId === selection.instanceId,
  );
  const fromSettings = input.settings.providerInstances?.[selection.instanceId];
  const config =
    fromSettings?.config !== null && typeof fromSettings?.config === "object"
      ? (fromSettings.config as Readonly<Record<string, unknown>>)
      : null;
  const relay = detectRelayProvider({
    instanceId: selection.instanceId,
    configRelayProvider: config?.relayProvider,
    endpointUrl: config?.apiBaseUrl ?? fromLive?.auth.endpoint,
  });
  if (isProviderSettingsRelayKind(relay)) {
    return providerSettingsGroupKeyForRelay(relay);
  }
  return fromLive?.driver ?? fromSettings?.driver ?? null;
}
