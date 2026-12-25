import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  classifyVerificationRecheckOutcome,
  findDuplicateCodexHomes,
  formatProviderSubscriptionExpiryBadge,
  formatProviderSubscriptionExpiryTitle,
  groupProviderAccountEntries,
  isAntigravityFreeTierProvider,
  normalizeCodexHomePath,
  normalizeProviderSubscriptionExpiresAt,
  orderProviderUsageWindows,
  parseProviderSettingsViewSearch,
  parseUsageWindowDisplay,
  resolveEffectiveCodexHomePath,
  resolveProviderAccountDescriptor,
  resolveProviderPlanBadge,
  resolveProviderSettingsView,
  resolveProviderSubscriptionExpiry,
  summarizeProviderAccounts,
} from "./providerAccounts.logic";

const codex = ProviderDriverKind.make("codex");
const claude = ProviderDriverKind.make("claudeAgent");
const antigravity = ProviderDriverKind.make("antigravity");
const grok = ProviderDriverKind.make("grok");

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: codex,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-07-24T12:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("resolveProviderAccountDescriptor", () => {
  it("prefers authenticated email, then custom endpoint, then configured home path", () => {
    expect(
      resolveProviderAccountDescriptor({
        instance: { driver: antigravity, config: { homePath: "~/.gemini" } },
        liveProvider: makeProvider({
          driver: antigravity,
          auth: {
            status: "authenticated",
            email: "alice@gmail.com",
            endpoint: "https://example.invalid",
          },
        }),
      }),
    ).toEqual({ kind: "email", value: "alice@gmail.com" });

    expect(
      resolveProviderAccountDescriptor({
        instance: { driver: claude, config: { homePath: "~/.claude" } },
        liveProvider: makeProvider({
          driver: claude,
          auth: {
            status: "authenticated",
            type: "customEndpoint",
            endpoint: "https://api.custom.dev",
          },
        }),
      }),
    ).toEqual({ kind: "endpoint", value: "https://api.custom.dev" });

    expect(
      resolveProviderAccountDescriptor({
        instance: { driver: antigravity, config: { homePath: "~/.mirasim/agent-accounts/agy-1" } },
        liveProvider: undefined,
      }),
    ).toEqual({ kind: "path", value: "~/.mirasim/agent-accounts/agy-1" });

    expect(
      resolveProviderAccountDescriptor({
        instance: {
          driver: grok,
          environment: [{ name: "GROK_HOME", value: "~/.grok-work", sensitive: false }],
        },
        liveProvider: undefined,
      }),
    ).toEqual({ kind: "path", value: "~/.grok-work" });

    expect(
      resolveProviderAccountDescriptor({
        instance: { driver: codex },
        liveProvider: makeProvider({ auth: { status: "unknown" } }),
      }),
    ).toBeNull();
  });
});

describe("summarizeProviderAccounts", () => {
  it("counts totals, enabled, authenticated, and per-driver breakdowns in order", () => {
    expect(
      summarizeProviderAccounts([
        { driver: codex, enabled: true, authenticated: true },
        { driver: codex, enabled: true, authenticated: false },
        { driver: antigravity, enabled: false, authenticated: false },
        { driver: antigravity, enabled: true, authenticated: true },
        { driver: antigravity, enabled: true, authenticated: true },
      ]),
    ).toEqual({
      total: 5,
      enabled: 4,
      authenticated: 3,
      byDriver: [
        { driver: codex, count: 2, enabledCount: 2, authenticatedCount: 1 },
        { driver: antigravity, count: 3, enabledCount: 2, authenticatedCount: 2 },
      ],
    });
  });
});

describe("resolveProviderPlanBadge", () => {
  it("extracts concise plan tier badges from provider auth labels", () => {
    expect(
      resolveProviderPlanBadge(
        makeProvider({
          driver: antigravity,
          auth: { status: "authenticated", label: "Google AI Ultra" },
        }),
      ),
    ).toBe("Ultra");
    expect(
      resolveProviderPlanBadge(
        makeProvider({
          driver: antigravity,
          auth: { status: "authenticated", label: "Google AI Pro" },
        }),
      ),
    ).toBe("Pro");
    expect(
      resolveProviderPlanBadge(
        makeProvider({
          driver: codex,
          auth: { status: "authenticated", label: "ChatGPT Pro 200 Subscription" },
        }),
      ),
    ).toBe("Pro");
    expect(
      resolveProviderPlanBadge(
        makeProvider({
          driver: antigravity,
          auth: { status: "authenticated", label: "Google account" },
        }),
      ),
    ).toBeNull();
    expect(
      resolveProviderPlanBadge(
        makeProvider({
          driver: antigravity,
          auth: { status: "authenticated", label: "Google account" },
        }),
        { subscriptionPlan: "Ultra" },
      ),
    ).toBe("Ultra");
    expect(
      resolveProviderPlanBadge(
        makeProvider({
          driver: antigravity,
          auth: { status: "authenticated", label: "Google AI Pro" },
        }),
        { subscriptionPlan: "Ultra" },
      ),
    ).toBe("Ultra");
  });

  it("detects Free or downgraded Antigravity accounts from weekly-only Gemini quota", () => {
    const downgraded = makeProvider({
      driver: antigravity,
      auth: { status: "authenticated", type: "oauth-personal", label: "Google account" },
      usageLimits: {
        checkedAt: "2026-12-25T00:00:00.000Z",
        windows: [
          {
            id: "gemini-weekly",
            label: "Gemini · Weekly",
            kind: "weekly",
            usedPercent: 0,
            windowDurationMins: 7 * 24 * 60,
          },
        ],
      },
    });
    expect(isAntigravityFreeTierProvider(downgraded)).toBe(true);
    expect(resolveProviderPlanBadge(downgraded)).toBe("Free");
    expect(resolveProviderPlanBadge(downgraded, { subscriptionPlan: "Pro" })).toBe("Free");

    const paid = makeProvider({
      driver: antigravity,
      auth: { status: "authenticated", type: "oauth-personal", label: "Google account" },
      usageLimits: {
        checkedAt: "2026-12-25T00:00:00.000Z",
        windows: [
          {
            id: "gemini-weekly",
            label: "Gemini · Weekly",
            kind: "weekly",
            usedPercent: 4,
            windowDurationMins: 7 * 24 * 60,
          },
          {
            id: "gemini-5h",
            label: "Gemini · 5-hour",
            kind: "session",
            usedPercent: 14,
            windowDurationMins: 5 * 60,
          },
          {
            id: "3p-weekly",
            label: "Claude & GPT (shared) · Weekly",
            kind: "weekly",
            usedPercent: 0,
            windowDurationMins: 7 * 24 * 60,
          },
        ],
      },
    });
    expect(isAntigravityFreeTierProvider(paid)).toBe(false);
    expect(resolveProviderPlanBadge(paid)).toBeNull();
    expect(resolveProviderPlanBadge(paid, { subscriptionPlan: "Pro" })).toBe("Pro");

    const business = makeProvider({
      driver: antigravity,
      auth: { status: "authenticated", type: "oauth-business", label: "Google Workspace" },
      usageLimits: downgraded.usageLimits,
    });
    expect(isAntigravityFreeTierProvider(business)).toBe(false);

    const probeFailed = makeProvider({
      driver: antigravity,
      auth: { status: "authenticated", type: "oauth-personal", label: "Google account" },
      usageLimits: {
        checkedAt: "2026-12-25T00:00:00.000Z",
        windows: [],
        unavailable: { reason: "probeFailed", message: "Could not read limits." },
      },
    });
    expect(isAntigravityFreeTierProvider(probeFailed)).toBe(false);
  });
});

describe("resolveProviderSubscriptionExpiry", () => {
  it("classifies active, expiring soon, expired, and invalid dates", () => {
    const nowMs = new Date(2026, 11, 7, 12, 0, 0).getTime(); // 2026-12-07 local
    expect(resolveProviderSubscriptionExpiry("2026-12-31", nowMs)).toEqual({
      date: "2026-12-31",
      daysRemaining: 24,
      state: "active",
    });
    expect(resolveProviderSubscriptionExpiry("2026-12-10", nowMs)).toEqual({
      date: "2026-12-10",
      daysRemaining: 3,
      state: "expiringSoon",
    });
    expect(resolveProviderSubscriptionExpiry("2026-12-07", nowMs)).toEqual({
      date: "2026-12-07",
      daysRemaining: 0,
      state: "expiringSoon",
    });
    expect(resolveProviderSubscriptionExpiry("2026-12-06", nowMs)).toEqual({
      date: "2026-12-06",
      daysRemaining: -1,
      state: "expired",
    });
    expect(resolveProviderSubscriptionExpiry("2026-02-30", nowMs)).toBeNull();
    expect(resolveProviderSubscriptionExpiry("not-a-date", nowMs)).toBeNull();
    expect(normalizeProviderSubscriptionExpiresAt(" 2026-12-15 ")).toBe("2026-12-15");
    expect(normalizeProviderSubscriptionExpiresAt("2026-02-30")).toBeUndefined();

    const active = resolveProviderSubscriptionExpiry("2026-12-31", nowMs)!;
    const today = resolveProviderSubscriptionExpiry("2026-12-07", nowMs)!;
    const expired = resolveProviderSubscriptionExpiry("2026-12-06", nowMs)!;
    expect(formatProviderSubscriptionExpiryBadge(active)).toBe("in 24d");
    expect(formatProviderSubscriptionExpiryTitle(active)).toBe("Expires 2026-12-31");
    expect(formatProviderSubscriptionExpiryBadge(today)).toBe("Ends today");
    expect(formatProviderSubscriptionExpiryTitle(today)).toBe("Expires 2026-12-07");
    expect(formatProviderSubscriptionExpiryBadge(expired)).toBe("Expired");
    expect(formatProviderSubscriptionExpiryTitle(expired)).toBe("Expired 2026-12-06");
  });
});

describe("groupProviderAccountEntries", () => {
  it("groups entries by driver in first-seen order", () => {
    const groups = groupProviderAccountEntries([
      { id: "a", driver: codex },
      { id: "b", driver: antigravity },
      { id: "c", driver: codex },
      { id: "d", driver: antigravity },
    ]);
    expect(groups).toEqual([
      {
        driver: codex,
        items: [
          { id: "a", driver: codex },
          { id: "c", driver: codex },
        ],
      },
      {
        driver: antigravity,
        items: [
          { id: "b", driver: antigravity },
          { id: "d", driver: antigravity },
        ],
      },
    ]);
  });
});

describe("provider settings drill-down view helpers", () => {
  it("parses valid search params and ignores invalid values", () => {
    expect(
      parseProviderSettingsViewSearch({
        view: "import",
        driver: "antigravity",
        section: "models",
      }),
    ).toEqual({
      view: "import",
      driver: antigravity,
      section: "models",
    });

    expect(
      parseProviderSettingsViewSearch({
        view: "unknown",
        driver: "   ",
        section: "invalid",
      }),
    ).toEqual({});
  });

  it("resolves overview, import, category, instance, and sub-detail views in priority order", () => {
    const instanceId = ProviderInstanceId.make("antigravity_work");
    expect(resolveProviderSettingsView({})).toEqual({ kind: "overview" });
    expect(resolveProviderSettingsView({ view: "import", driver: antigravity })).toEqual({
      kind: "import",
      driver: antigravity,
    });
    expect(resolveProviderSettingsView({ driver: antigravity })).toEqual({
      kind: "category",
      driver: antigravity,
    });
    expect(
      resolveProviderSettingsView({ driver: antigravity, instanceId, section: "account" }),
    ).toEqual({
      kind: "instance",
      driver: antigravity,
      instanceId,
      section: "account",
    });
  });
});

describe("provider quota window ordering and display parsing", () => {
  it("orders Antigravity Gemini windows before shared 3p windows and 5h before weekly", () => {
    const ordered = orderProviderUsageWindows(antigravity, [
      { id: "3p-weekly", label: "Claude & GPT (shared) · Weekly", kind: "weekly", usedPercent: 40 },
      { id: "gemini-weekly", label: "Gemini · Weekly", kind: "weekly", usedPercent: 20 },
      { id: "3p-5h", label: "Claude & GPT (shared) · 5-hour", kind: "session", usedPercent: 10 },
      { id: "gemini-5h", label: "Gemini · 5-hour", kind: "session", usedPercent: 4 },
    ]);
    expect(ordered.map((window) => window.id)).toEqual([
      "gemini-5h",
      "gemini-weekly",
      "3p-5h",
      "3p-weekly",
    ]);
  });

  it("parses horizon and optional model scope cleanly across providers", () => {
    expect(
      parseUsageWindowDisplay({
        kind: "session",
        label: "Gemini · 5-hour",
        windowDurationMins: 300,
      }),
    ).toEqual({
      scopeLabel: "Gemini",
      horizon: { kind: "hours", value: 5 },
    });

    expect(
      parseUsageWindowDisplay({
        kind: "weekly",
        label: "Claude & GPT (shared) · Weekly",
        windowDurationMins: 10080,
      }),
    ).toEqual({
      scopeLabel: "Claude & GPT (shared)",
      horizon: { kind: "days", value: 7 },
    });

    expect(
      parseUsageWindowDisplay({
        kind: "session",
        label: "5-hour",
        windowDurationMins: 300,
      }),
    ).toEqual({
      scopeLabel: null,
      horizon: { kind: "hours", value: 5 },
    });

    expect(
      parseUsageWindowDisplay({
        kind: "weekly",
        label: "Weekly",
      }),
    ).toEqual({
      scopeLabel: null,
      horizon: { kind: "days", value: 7 },
    });
  });
});

describe("findDuplicateCodexHomes", () => {
  it("normalizes CODEX_HOME paths and prefers shadowHomePath over homePath", () => {
    expect(normalizeCodexHomePath(undefined)).toBe("~/.codex");
    expect(normalizeCodexHomePath("   ")).toBe("~/.codex");
    expect(normalizeCodexHomePath("~/.codex/")).toBe("~/.codex");
    expect(normalizeCodexHomePath("~//.codex//.")).toBe("~/.codex");
    expect(normalizeCodexHomePath("  /Users/alice//.codex-work/  ")).toBe(
      "/Users/alice/.codex-work",
    );

    expect(
      resolveEffectiveCodexHomePath({
        config: { homePath: "~/.codex-shared", shadowHomePath: "~/.codex-shadow/" },
      }),
    ).toBe("~/.codex-shadow");
    expect(
      resolveEffectiveCodexHomePath({
        config: { homePath: "~/.codex-work/" },
      }),
    ).toBe("~/.codex-work");
    expect(resolveEffectiveCodexHomePath({ config: {} })).toBe("~/.codex");
  });

  it("flags two enabled Codex instances that both implicitly resolve to ~/.codex", () => {
    const codexId = ProviderInstanceId.make("codex");
    const backupId = ProviderInstanceId.make("codex_backup");
    const conflicts = findDuplicateCodexHomes({
      [codexId]: { driver: codex, enabled: true, config: {} },
      [backupId]: { driver: codex, displayName: "Backup Codex", enabled: true, config: {} },
    });

    expect(conflicts.get(codexId)).toEqual({
      effectiveHomePath: "~/.codex",
      siblings: [{ instanceId: backupId, displayName: "Backup Codex" }],
    });
    expect(conflicts.get(backupId)).toEqual({
      effectiveHomePath: "~/.codex",
      siblings: [{ instanceId: codexId, displayName: "Codex" }],
    });
  });

  it("flags explicit ~/.codex against the implicit default codex instance", () => {
    const codexId = ProviderInstanceId.make("codex");
    const workId = ProviderInstanceId.make("codex_work");
    const conflicts = findDuplicateCodexHomes(
      {
        [workId]: {
          driver: codex,
          displayName: "Work Codex",
          enabled: true,
          config: { homePath: "  ~//.codex/  " },
        },
      },
      { includeImplicitDefault: true },
    );

    expect(conflicts.get(codexId)).toEqual({
      effectiveHomePath: "~/.codex",
      siblings: [{ instanceId: workId, displayName: "Work Codex" }],
    });
    expect(conflicts.get(workId)).toEqual({
      effectiveHomePath: "~/.codex",
      siblings: [{ instanceId: codexId, displayName: "Codex" }],
    });
  });

  it("does not flag distinct shadow homes, non-codex drivers, or disabled instances", () => {
    const codexId = ProviderInstanceId.make("codex");
    const workId = ProviderInstanceId.make("codex_work");
    const personalId = ProviderInstanceId.make("codex_personal");
    const disabledId = ProviderInstanceId.make("codex_disabled");
    const claudeId = ProviderInstanceId.make("claudeAgent");

    const conflicts = findDuplicateCodexHomes({
      [codexId]: { driver: codex, enabled: true, config: {} },
      [workId]: {
        driver: codex,
        enabled: true,
        config: { homePath: "~/.codex", shadowHomePath: "~/.codex-t3/work" },
      },
      [personalId]: {
        driver: codex,
        enabled: true,
        config: { homePath: "~/.codex", shadowHomePath: "~/.codex-t3/personal" },
      },
      [disabledId]: {
        driver: codex,
        enabled: false,
        config: {},
      },
      [claudeId]: {
        driver: claude,
        enabled: true,
        config: { homePath: "~/.codex" },
      },
    });

    expect(conflicts.size).toBe(0);
  });
});

describe("classifyVerificationRecheckOutcome", () => {
  const verificationRequired = {
    checkedAt: "2026-10-09T12:00:00.000Z",
    windows: [],
    unavailable: {
      reason: "probeFailed" as const,
      verificationRequired: true,
      message: "Verify your account to continue.",
    },
  };

  it("returns null when the previous snapshot did not require verification", () => {
    expect(
      classifyVerificationRecheckOutcome(undefined, {
        checkedAt: "2026-10-09T12:01:00.000Z",
        windows: [],
      }),
    ).toBeNull();
    expect(
      classifyVerificationRecheckOutcome(
        {
          checkedAt: "2026-10-09T12:00:00.000Z",
          windows: [],
          unavailable: { reason: "probeFailed" },
        },
        {
          checkedAt: "2026-10-09T12:01:00.000Z",
          windows: [],
        },
      ),
    ).toBeNull();
  });

  it("classifies restored, still_required, probe_failed, and non-probe unavailable outcomes", () => {
    expect(
      classifyVerificationRecheckOutcome(verificationRequired, {
        checkedAt: "2026-10-09T12:01:00.000Z",
        windows: [{ id: "gemini-5h", kind: "session", label: "Gemini · 5-hour", usedPercent: 5 }],
      }),
    ).toBe("verified");
    expect(
      classifyVerificationRecheckOutcome(verificationRequired, {
        ...verificationRequired,
        checkedAt: "2026-10-09T12:01:00.000Z",
      }),
    ).toBe("still_required");
    expect(classifyVerificationRecheckOutcome(verificationRequired, undefined)).toBe(
      "probe_failed",
    );
    expect(
      classifyVerificationRecheckOutcome(verificationRequired, {
        checkedAt: "2026-10-09T12:01:00.000Z",
        windows: [],
        unavailable: { reason: "probeFailed" },
      }),
    ).toBe("probe_failed");
    expect(
      classifyVerificationRecheckOutcome(verificationRequired, {
        checkedAt: "2026-10-09T12:01:00.000Z",
        windows: [],
        unavailable: { reason: "unsupported" },
      }),
    ).toBeNull();
  });
});
