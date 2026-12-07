import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  groupProviderAccountEntries,
  isProviderInstanceDeletable,
  normalizeProviderSubscriptionExpiresAt,
  orderProviderUsageWindows,
  parseProviderSettingsViewSearch,
  parseUsageWindowDisplay,
  resolveProviderAccountDescriptor,
  resolveProviderPlanBadge,
  resolveProviderSettingsView,
  resolveProviderSubscriptionExpiry,
  splitProviderCategoryRows,
  summarizeProviderAccounts,
} from "./providerAccounts.logic";

const codex = ProviderDriverKind.make("codex");
const claude = ProviderDriverKind.make("claudeAgent");
const antigravity = ProviderDriverKind.make("antigravity");
const opencode = ProviderDriverKind.make("opencode");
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

describe("isProviderInstanceDeletable", () => {
  it("allows deleting custom instances and explicitly added default-off providers, but keeps core defaults", () => {
    expect(
      isProviderInstanceDeletable({
        instanceId: ProviderInstanceId.make("codex_work"),
        driver: codex,
        isDefault: false,
        isDirty: true,
        binaryPath: "",
      }),
    ).toBe(true);

    expect(
      isProviderInstanceDeletable({
        instanceId: ProviderInstanceId.make("codex"),
        driver: codex,
        isDefault: true,
        isDirty: true,
        binaryPath: "",
      }),
    ).toBe(false);

    expect(
      isProviderInstanceDeletable({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: claude,
        isDefault: true,
        isDirty: true,
        binaryPath: "",
      }),
    ).toBe(false);

    expect(
      isProviderInstanceDeletable({
        instanceId: ProviderInstanceId.make("antigravity"),
        driver: antigravity,
        isDefault: true,
        isDirty: true,
        binaryPath: "",
      }),
    ).toBe(true);

    expect(
      isProviderInstanceDeletable({
        instanceId: ProviderInstanceId.make("antigravity"),
        driver: antigravity,
        isDefault: true,
        isDirty: false,
        binaryPath: "",
      }),
    ).toBe(false);

    expect(
      isProviderInstanceDeletable({
        instanceId: ProviderInstanceId.make("opencode"),
        driver: opencode,
        isDefault: true,
        isDirty: true,
        binaryPath: "/Users/me/.upcomputer/tools/opencode/1.2.3/opencode",
      }),
    ).toBe(false);
  });
});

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

  it("splits default and additional rows within a provider category", () => {
    expect(
      splitProviderCategoryRows([
        { id: "default", isDefault: true },
        { id: "work", isDefault: false },
        { id: "personal", isDefault: false },
      ]),
    ).toEqual({
      defaultRows: [{ id: "default", isDefault: true }],
      additionalRows: [
        { id: "work", isDefault: false },
        { id: "personal", isDefault: false },
      ],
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
