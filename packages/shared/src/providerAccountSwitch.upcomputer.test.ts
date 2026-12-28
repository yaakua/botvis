import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  hasOtherSameDriverProviderAccounts,
  isUsageLimitBlockedThread,
  resolveNewThreadModelSelectionWithAutoSwitch,
  resolveUsageLimitRecoveryAccountSelection,
  selectAutoSwitchSiblingAccount,
  shouldAutoContinueAfterUsageLimitSelectionChange,
  summarizeProviderAccountQuota,
  summarizeProviderAccountQuotaWindows,
} from "./providerAccountSwitch.ts";
import { CHATGPT_USAGE_LIMIT_CODE, CHATGPT_WORKSPACE_USAGE_LIMIT_CODE } from "./usageLimits.ts";

const NOW = Date.parse("2026-12-04T12:00:00.000Z");

function makeProvider(
  overrides: Omit<Partial<ServerProvider>, "instanceId"> & { instanceId: string },
): ServerProvider {
  const { instanceId, ...rest } = overrides;
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-04T11:55:00.000Z",
    models: [
      { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: {} },
      { slug: "gpt-5.4-mini", name: "GPT-5.4 Mini", isCustom: false, capabilities: {} },
    ],
    slashCommands: [],
    skills: [],
    ...rest,
  };
}

describe("selectAutoSwitchSiblingAccount", () => {
  it("picks the sibling account of the same driver with the most remaining quota", () => {
    const primary = makeProvider({
      instanceId: "codex",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 100,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
        ],
      },
    });
    const busy = makeProvider({
      instanceId: "codex_b",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 80,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
        ],
      },
    });
    const fresh = makeProvider({
      instanceId: "codex_c",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 12,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
        ],
      },
    });
    const otherDriver = makeProvider({
      instanceId: "claudeAgent",
      driver: ProviderDriverKind.make("claudeAgent"),
    });

    const match = selectAutoSwitchSiblingAccount({
      currentInstanceId: primary.instanceId,
      model: "gpt-5.4",
      providers: [primary, busy, fresh, otherDriver],
      now: NOW,
    });

    expect(match?.instanceId).toBe(fresh.instanceId);
    expect(match?.model).toBe("gpt-5.4");
  });

  it("skips excluded, cooled-down, exhausted, unauthenticated, and project-disabled siblings", () => {
    const projectId = ProjectId.make("project-1");
    const primary = makeProvider({ instanceId: "codex" });
    const excluded = makeProvider({ instanceId: "codex_excluded" });
    const cooledDown = makeProvider({ instanceId: "codex_cooldown" });
    const exhausted = makeProvider({
      instanceId: "codex_exhausted",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 100,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
        ],
      },
    });
    const unauthed = makeProvider({
      instanceId: "codex_unauthed",
      auth: { status: "unauthenticated" },
    });
    const projectDisabled = makeProvider({ instanceId: "codex_project_off" });
    const eligible = makeProvider({ instanceId: "codex_ok" });

    const match = selectAutoSwitchSiblingAccount({
      currentInstanceId: primary.instanceId,
      model: "gpt-5.4",
      providers: [primary, excluded, cooledDown, exhausted, unauthed, projectDisabled, eligible],
      now: NOW,
      projectId,
      settings: {
        providerInstances: {
          [projectDisabled.instanceId]: { driver: projectDisabled.driver, enabled: true },
          [eligible.instanceId]: { driver: eligible.driver, enabled: true },
        },
        projectSettingsOverrides: {
          [projectId]: {
            providerInstances: {
              [projectDisabled.instanceId]: { enabled: false },
            },
          },
        },
      },
      excludedInstanceIds: new Set([excluded.instanceId]),
      cooldownUntilByInstance: new Map([[cooledDown.instanceId, NOW + 60_000]]),
    });

    expect(match?.instanceId).toBe(eligible.instanceId);
  });

  it("does not auto-switch across distinct acpRegistry or openaiCompatible instances", () => {
    const first = makeProvider({
      instanceId: "acp_1",
      driver: ProviderDriverKind.make("acpRegistry"),
    });
    const second = makeProvider({
      instanceId: "acp_2",
      driver: ProviderDriverKind.make("acpRegistry"),
    });
    expect(
      selectAutoSwitchSiblingAccount({
        currentInstanceId: first.instanceId,
        model: "gpt-5.4",
        providers: [first, second],
        now: NOW,
      }),
    ).toBeNull();
  });

  it("never auto-switches between native accounts and Botvis/GetToken relays or custom endpoints", () => {
    const nativeExhausted = makeProvider({
      instanceId: "codex_c5",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 100,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
        ],
      },
    });
    const nativeLowQuota = makeProvider({
      instanceId: "codex_c2",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 70,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
        ],
      },
    });
    const botvisRelay = makeProvider({
      instanceId: "codex_botvis",
      auth: {
        status: "authenticated",
        type: "customEndpoint",
        endpoint: "https://tokenapi.youidian.com",
      },
    });
    const botvisOfficial = makeProvider({
      instanceId: "codex_botvis_official",
      auth: { status: "authenticated" },
    });
    const gettokenRelay = makeProvider({
      instanceId: "codex_gettoken",
      auth: {
        status: "authenticated",
        type: "customEndpoint",
        endpoint: "https://api.clawto.link",
      },
    });
    const customProxy = makeProvider({
      instanceId: "codex_custom_proxy",
      auth: {
        status: "authenticated",
        type: "customEndpoint",
        endpoint: "https://proxy.example.com",
      },
    });

    // Native C5 must switch to native C2 even though relays/custom endpoints have unknown (50%) quota.
    expect(
      selectAutoSwitchSiblingAccount({
        currentInstanceId: nativeExhausted.instanceId,
        model: "gpt-5.4",
        providers: [
          nativeExhausted,
          botvisRelay,
          botvisOfficial,
          gettokenRelay,
          customProxy,
          nativeLowQuota,
        ],
        now: NOW,
      })?.instanceId,
    ).toBe(nativeLowQuota.instanceId);

    // When no other native account exists, must NOT switch to Botvis/GetToken/custom endpoints.
    expect(
      selectAutoSwitchSiblingAccount({
        currentInstanceId: nativeExhausted.instanceId,
        model: "gpt-5.4",
        providers: [nativeExhausted, botvisRelay, botvisOfficial, gettokenRelay, customProxy],
        now: NOW,
      }),
    ).toBeNull();

    // Also catches custom instance IDs configured with relayProvider/apiBaseUrl in settings.
    const customBotvisId = makeProvider({
      instanceId: "codex_my_relay",
      auth: { status: "authenticated" },
    });
    expect(
      selectAutoSwitchSiblingAccount({
        currentInstanceId: nativeExhausted.instanceId,
        model: "gpt-5.4",
        providers: [nativeExhausted, customBotvisId],
        now: NOW,
        settings: {
          providerInstances: {
            [customBotvisId.instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              config: { relayProvider: "botvis" },
            },
          },
          projectSettingsOverrides: {},
        },
      }),
    ).toBeNull();

    // Relays/custom endpoints do not count as sibling accounts of native drivers or each other.
    expect(
      hasOtherSameDriverProviderAccounts({
        currentInstanceId: nativeExhausted.instanceId,
        providers: [nativeExhausted, botvisRelay, botvisOfficial, gettokenRelay, customProxy],
      }),
    ).toBe(false);
    expect(
      hasOtherSameDriverProviderAccounts({
        currentInstanceId: botvisRelay.instanceId,
        providers: [nativeExhausted, botvisRelay, botvisOfficial, nativeLowQuota],
      }),
    ).toBe(false);
    expect(
      selectAutoSwitchSiblingAccount({
        currentInstanceId: botvisRelay.instanceId,
        model: "gpt-5.4",
        providers: [nativeLowQuota, botvisRelay, botvisOfficial],
        now: NOW,
      }),
    ).toBeNull();
  });
});

describe("summarizeProviderAccountQuota", () => {
  it("reports exhausted windows and otherwise prefers the session window unless another is >=85%", () => {
    const normal = makeProvider({
      instanceId: "codex",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 16,
            windowDurationMins: 300,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
          {
            id: "secondary",
            kind: "weekly",
            label: "7d",
            usedPercent: 40,
            windowDurationMins: 10080,
            resetsAt: "2026-12-09T12:00:00.000Z",
          },
        ],
      },
    });
    expect(summarizeProviderAccountQuota(normal, NOW)).toMatchObject({
      exhausted: false,
      usedPercent: 16,
      remainingPercent: 84,
      windowKind: "session",
      windowDurationMins: 300,
    });

    const nearWeeklyCap = makeProvider({
      instanceId: "codex_2",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 10,
            windowDurationMins: 300,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
          {
            id: "secondary",
            kind: "weekly",
            label: "7d",
            usedPercent: 92,
            windowDurationMins: 10080,
            resetsAt: "2026-12-09T12:00:00.000Z",
          },
        ],
      },
    });
    expect(summarizeProviderAccountQuota(nearWeeklyCap, NOW)).toMatchObject({
      exhausted: false,
      usedPercent: 92,
      windowKind: "weekly",
    });
  });

  it("ignores unrelated provider pools and optional overage caps for the selected model", () => {
    const antigravity = makeProvider({
      instanceId: "antigravity",
      driver: ProviderDriverKind.make("antigravity"),
      models: [
        {
          slug: "gemini-4-neon",
          name: "Gemini 4 Neon",
          isCustom: false,
          isDefault: true,
          aliases: ["antigravity-default"],
          capabilities: {},
        },
      ],
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini · 5-hour",
            usedPercent: 10,
            windowDurationMins: 300,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude & GPT (shared) · 5-hour",
            usedPercent: 100,
            windowDurationMins: 300,
            resetsAt: "2026-12-04T15:00:00.000Z",
          },
        ],
      },
    });
    expect(summarizeProviderAccountQuota(antigravity, NOW, "gemini-4-neon")).toMatchObject({
      exhausted: false,
      usedPercent: 10,
      remainingPercent: 90,
      windowLabel: "Gemini · 5-hour",
    });
    expect(summarizeProviderAccountQuota(antigravity, NOW, "antigravity-default")).toMatchObject({
      exhausted: false,
      usedPercent: 10,
      remainingPercent: 90,
      windowLabel: "Gemini · 5-hour",
    });
    expect(summarizeProviderAccountQuota(antigravity, NOW, "claude-opus-5-5")).toMatchObject({
      exhausted: true,
      usedPercent: 100,
      remainingPercent: 0,
      windowLabel: "Claude & GPT (shared) · 5-hour",
    });

    const claude = makeProvider({
      instanceId: "claude",
      driver: ProviderDriverKind.make("claudeAgent"),
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 20,
            windowDurationMins: 300,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
          {
            id: "seven_day_sonnet",
            kind: "weekly",
            label: "Weekly · Sonnet",
            usedPercent: 100,
            windowDurationMins: 10080,
            resetsAt: "2026-12-10T12:00:00.000Z",
          },
          {
            id: "monthly_spend",
            kind: "monthly",
            label: "Monthly spend",
            usedPercent: 100,
          },
        ],
      },
    });
    expect(summarizeProviderAccountQuota(claude, NOW, "claude-opus-4-6")).toMatchObject({
      exhausted: false,
      usedPercent: 20,
      remainingPercent: 80,
      windowLabel: "Session",
    });
    expect(summarizeProviderAccountQuota(claude, NOW)).toMatchObject({
      exhausted: false,
      usedPercent: 20,
      remainingPercent: 80,
    });
    expect(summarizeProviderAccountQuota(claude, NOW, "claude-sonnet-4-6")).toMatchObject({
      exhausted: true,
      remainingPercent: 0,
      windowLabel: "Weekly · Sonnet",
    });

    const codexWithIndividualCap = makeProvider({
      instanceId: "codex",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "Session",
            usedPercent: 15,
            windowDurationMins: 300,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
          {
            id: "individual",
            kind: "monthly",
            label: "Monthly credit limit",
            usedPercent: 100,
            resetsAt: "2026-12-31T00:00:00.000Z",
          },
        ],
      },
    });
    expect(summarizeProviderAccountQuota(codexWithIndividualCap, NOW)).toMatchObject({
      exhausted: false,
      usedPercent: 15,
      remainingPercent: 85,
    });
  });
});

describe("resolveNewThreadModelSelectionWithAutoSwitch", () => {
  it("switches to a healthy sibling account before falling back to another provider", () => {
    const limited = makeProvider({
      instanceId: "codex",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 100,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
        ],
      },
    });
    const sibling = makeProvider({
      instanceId: "codex_2",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 10,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
        ],
      },
    });
    const claude = makeProvider({
      instanceId: "claudeAgent",
      driver: ProviderDriverKind.make("claudeAgent"),
      models: [{ slug: "claude-opus-4-6", name: "Claude Opus", isCustom: false, capabilities: {} }],
    });

    const settingsWithSibling = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [sibling.instanceId]: { driver: sibling.driver, enabled: true },
      },
    };
    const result = resolveNewThreadModelSelectionWithAutoSwitch({
      defaultSelection: { instanceId: limited.instanceId, model: "gpt-5.4" },
      fallbackSelection: { instanceId: claude.instanceId, model: "claude-opus-4-6" },
      providers: [limited, sibling, claude],
      now: NOW,
      settings: { ...settingsWithSibling, autoSwitchProviderAccounts: true },
    });

    expect(result.selection).toEqual({ instanceId: sibling.instanceId, model: "gpt-5.4" });
    expect(result.fallback?.provider.instanceId).toBe(limited.instanceId);

    const disabled = resolveNewThreadModelSelectionWithAutoSwitch({
      defaultSelection: { instanceId: limited.instanceId, model: "gpt-5.4" },
      fallbackSelection: { instanceId: claude.instanceId, model: "claude-opus-4-6" },
      providers: [limited, sibling, claude],
      now: NOW,
      settings: { ...settingsWithSibling, autoSwitchProviderAccounts: false },
    });

    expect(disabled.selection).toEqual({
      instanceId: claude.instanceId,
      model: "claude-opus-4-6",
    });
  });
});

describe("summarizeProviderAccountQuotaWindows", () => {
  it("returns ordered 5h and 7d windows and keeps the most constrained bucket per horizon", () => {
    const antigravity = makeProvider({
      instanceId: "antigravity",
      driver: ProviderDriverKind.make("antigravity"),
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini · Weekly",
            usedPercent: 18,
            windowDurationMins: 10080,
            resetsAt: "2026-12-10T12:00:00.000Z",
          },
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini · 5-hour",
            usedPercent: 4,
            windowDurationMins: 300,
            resetsAt: "2026-12-04T16:00:00.000Z",
          },
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude & GPT (shared) · 5-hour",
            usedPercent: 100,
            windowDurationMins: 300,
            resetsAt: "2026-12-04T15:00:00.000Z",
          },
          {
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude & GPT (shared) · Weekly",
            usedPercent: 62,
            windowDurationMins: 10080,
            resetsAt: "2026-12-10T12:00:00.000Z",
          },
          {
            id: "expired-5h",
            kind: "session",
            label: "Expired · 5-hour",
            usedPercent: 100,
            windowDurationMins: 300,
            resetsAt: "2026-12-04T11:00:00.000Z",
          },
        ],
      },
    });

    expect(summarizeProviderAccountQuotaWindows(antigravity, NOW)).toEqual([
      {
        exhausted: true,
        usedPercent: 100,
        remainingPercent: 0,
        windowKind: "session",
        windowDurationMins: 300,
        windowLabel: "Claude & GPT (shared) · 5-hour",
        resetsAt: "2026-12-04T15:00:00.000Z",
      },
      {
        exhausted: false,
        usedPercent: 62,
        remainingPercent: 38,
        windowKind: "weekly",
        windowDurationMins: 10080,
        windowLabel: "Claude & GPT (shared) · Weekly",
        resetsAt: "2026-12-10T12:00:00.000Z",
      },
    ]);

    const tiedExhausted = makeProvider({
      instanceId: "antigravity_tied",
      driver: ProviderDriverKind.make("antigravity"),
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini · Weekly",
            usedPercent: 100,
            windowDurationMins: 10080,
          },
          {
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude & GPT (shared) · Weekly",
            usedPercent: 100,
            windowDurationMins: 10080,
            resetsAt: "2026-12-08T14:00:00.000Z",
          },
        ],
      },
    });
    expect(summarizeProviderAccountQuotaWindows(tiedExhausted, NOW)).toEqual([
      {
        exhausted: true,
        usedPercent: 100,
        remainingPercent: 0,
        windowKind: "weekly",
        windowDurationMins: 10080,
        windowLabel: "Claude & GPT (shared) · Weekly",
        resetsAt: "2026-12-08T14:00:00.000Z",
      },
    ]);
  });

  it("treats server-reported rateLimitedUntil as exhausted even without exhausted usageLimits windows", () => {
    const rateLimited = makeProvider({
      instanceId: "antigravity_a",
      driver: ProviderDriverKind.make("antigravity"),
      rateLimitedUntil: "2026-12-04T16:08:24.000Z",
      models: [
        {
          slug: "gemini-4-neon",
          name: "Gemini 4 Neon",
          isCustom: false,
          isDefault: true,
          capabilities: {},
        },
      ],
    });
    const healthy = makeProvider({
      instanceId: "antigravity_b",
      driver: ProviderDriverKind.make("antigravity"),
      models: [
        {
          slug: "gemini-4-neon",
          name: "Gemini 4 Neon",
          isCustom: false,
          isDefault: true,
          capabilities: {},
        },
      ],
    });

    const scoped = { ...healthy, rateLimitedUntilByPool: { gemini: "2026-12-04T16:08:24.000Z" } };
    expect(summarizeProviderAccountQuota(scoped, NOW, "gemini-4-neon")?.rateLimited).toBe(true);
    expect(summarizeProviderAccountQuota(scoped, NOW, "claude-opus-5-5")).toBeNull();
    expect(
      selectAutoSwitchSiblingAccount({
        currentInstanceId: rateLimited.instanceId,
        model: "claude-opus-5-5",
        providers: [rateLimited, healthy],
        now: NOW,
      }),
    ).toBeNull();

    expect(summarizeProviderAccountQuota(rateLimited, NOW, "gemini-4-neon")).toMatchObject({
      exhausted: true,
      rateLimited: true,
      usedPercent: 100,
      remainingPercent: 0,
      resetsAt: "2026-12-04T16:08:24.000Z",
    });

    const resolved = resolveNewThreadModelSelectionWithAutoSwitch({
      defaultSelection: { instanceId: rateLimited.instanceId, model: "gemini-4-neon" },
      fallbackSelection: null,
      providers: [rateLimited, healthy],
      now: NOW,
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        autoSwitchProviderAccounts: true,
        providerInstances: {
          [rateLimited.instanceId]: {
            driver: ProviderDriverKind.make("antigravity"),
            enabled: true,
          },
          [healthy.instanceId]: { driver: ProviderDriverKind.make("antigravity"), enabled: true },
        },
      },
    });
    expect(resolved.selection).toEqual({
      instanceId: healthy.instanceId,
      model: "gemini-4-neon",
    });
    expect(resolved.fallback?.resetsAt).toBe("2026-12-04T16:08:24.000Z");

    // Once the cooldown expires, the account is no longer treated as exhausted.
    expect(
      summarizeProviderAccountQuota(
        rateLimited,
        Date.parse("2026-12-04T16:09:00.000Z"),
        "gemini-4-neon",
      ),
    ).toBeNull();
  });

  it("tries the secondary Antigravity model on another account only in auto mode", () => {
    const driver = ProviderDriverKind.make("antigravity");
    const models = ["gemini-4-neon", "claude-opus-5-5"].map((slug) => ({
      slug,
      name: slug,
      isCustom: false,
      capabilities: {},
    }));
    const until = "2026-12-04T16:00:00.000Z";
    const first = makeProvider({
      instanceId: "antigravity",
      driver,
      models,
      rateLimitedUntilByPool: { gemini: until, "3p": until },
    });
    const second = makeProvider({
      instanceId: "antigravity_b",
      driver,
      models,
      rateLimitedUntilByPool: { gemini: until },
    });
    const input = {
      defaultSelection: { instanceId: first.instanceId, model: "gemini-4-neon" },
      fallbackSelection: { instanceId: first.instanceId, model: "claude-opus-5-5" },
      providers: [first, second],
      now: NOW,
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [first.instanceId]: { driver, enabled: true },
          [second.instanceId]: { driver, enabled: true },
        },
      },
    };
    expect(resolveNewThreadModelSelectionWithAutoSwitch(input).selection).toEqual({
      instanceId: second.instanceId,
      model: "claude-opus-5-5",
    });
    const geminiOnly = {
      ...first,
      models: models.slice(0, 1),
      rateLimitedUntilByPool: { gemini: until },
    };
    expect(
      resolveNewThreadModelSelectionWithAutoSwitch({
        ...input,
        providers: [geminiOnly, second],
      }).selection,
    ).toEqual({ instanceId: second.instanceId, model: "claude-opus-5-5" });
    expect(
      resolveNewThreadModelSelectionWithAutoSwitch({
        ...input,
        settings: { ...input.settings, fallbackModelAccountMode: "manual" },
      }).fallback,
    ).toBeNull();
    expect(
      resolveNewThreadModelSelectionWithAutoSwitch({
        ...input,
        providers: [{ ...first, rateLimitedUntilByPool: { gemini: until } }, second],
      }).selection,
    ).toEqual(input.fallbackSelection);
  });

  it("detects when another enabled same-driver account exists even if it is currently rate-limited", () => {
    const primary = makeProvider({
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      rateLimitedUntil: "2026-12-04T16:08:24.000Z",
    });
    const backup = makeProvider({
      instanceId: ProviderInstanceId.make("antigravity_backup"),
      driver: ProviderDriverKind.make("antigravity"),
      rateLimitedUntil: "2026-12-04T16:08:24.000Z",
    });
    expect(
      hasOtherSameDriverProviderAccounts({
        currentInstanceId: primary.instanceId,
        providers: [primary, backup],
      }),
    ).toBe(true);
    expect(
      hasOtherSameDriverProviderAccounts({
        currentInstanceId: primary.instanceId,
        providers: [primary],
      }),
    ).toBe(false);
  });

  it("skips accounts marked verificationRequired and auto-switches away from them on new threads", () => {
    const driver = ProviderDriverKind.make("antigravity");
    const models = [
      {
        slug: "gemini-4-neon",
        name: "Gemini Neon",
        isCustom: false,
        isDefault: true,
        capabilities: {},
      },
    ];
    const gated = makeProvider({
      instanceId: "antigravity_gated",
      driver,
      models,
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [],
        unavailable: {
          reason: "probeFailed",
          message: "Verify your account to continue.",
          verificationRequired: true,
          actionUrl: "https://accounts.google.com/signin/continue?sarp=1",
          actionLabel: "Verify account",
        },
      },
    });
    const healthy = makeProvider({
      instanceId: "antigravity_healthy",
      driver,
      models,
    });
    const primary = makeProvider({
      instanceId: "antigravity_primary",
      driver,
      models,
    });

    expect(
      selectAutoSwitchSiblingAccount({
        currentInstanceId: primary.instanceId,
        model: "gemini-4-neon",
        providers: [primary, gated, healthy],
        now: NOW,
      })?.instanceId,
    ).toBe(healthy.instanceId);

    expect(
      resolveNewThreadModelSelectionWithAutoSwitch({
        defaultSelection: { instanceId: gated.instanceId, model: "gemini-4-neon" },
        fallbackSelection: null,
        providers: [gated, healthy],
        now: NOW,
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          autoSwitchProviderAccounts: true,
          providerInstances: {
            [gated.instanceId]: { driver, enabled: true },
            [healthy.instanceId]: { driver, enabled: true },
          },
        },
      }).selection,
    ).toEqual({ instanceId: healthy.instanceId, model: "gemini-4-neon" });
  });

  it("prefers a healthy user-selected sibling draft account for usage-limit recovery", () => {
    const driver = ProviderDriverKind.make("codex");
    const models = [
      {
        slug: "gpt-5.3-codex",
        name: "6.3 Astra",
        isCustom: false,
        isDefault: true,
        capabilities: {},
      },
    ];
    const limited = makeProvider({
      instanceId: "codex",
      driver,
      models,
      rateLimitedUntil: "2026-12-04T16:00:00.000Z",
    });
    const backup = makeProvider({
      instanceId: "codex_backup",
      driver,
      models,
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [{ id: "5h", kind: "session", label: "5h", usedPercent: 10 }],
      },
    });
    const chosen = makeProvider({
      instanceId: "codex_chosen",
      driver,
      models,
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [{ id: "5h", kind: "session", label: "5h", usedPercent: 40 }],
      },
    });
    const otherAgent = makeProvider({
      instanceId: "antigravity",
      driver: ProviderDriverKind.make("antigravity"),
      models: [
        {
          slug: "gemini-4-neon",
          name: "Neon",
          isCustom: false,
          isDefault: true,
          capabilities: {},
        },
      ],
    });

    expect(
      resolveUsageLimitRecoveryAccountSelection({
        rateLimitedSelection: { instanceId: limited.instanceId, model: "gpt-5.3-codex" },
        draftSelection: { instanceId: chosen.instanceId, model: "gpt-5.3-codex" },
        providers: [limited, backup, chosen, otherAgent],
        now: NOW,
      })?.instanceId,
    ).toBe(chosen.instanceId);

    // Switching the draft to another provider still recovers against the rate-limited provider's siblings.
    expect(
      resolveUsageLimitRecoveryAccountSelection({
        rateLimitedSelection: { instanceId: limited.instanceId, model: "gpt-5.3-codex" },
        draftSelection: { instanceId: otherAgent.instanceId, model: "gemini-4-neon" },
        providers: [limited, backup, chosen, otherAgent],
        now: NOW,
      })?.instanceId,
    ).toBe(backup.instanceId);
  });
});

describe("isUsageLimitBlockedThread", () => {
  it("recognizes usage_limit and ChatGPT sharing limit failures and excludes non-recoverable states", () => {
    expect(
      isUsageLimitBlockedThread({
        status: "failed",
        lastErrorClass: "usage_limit",
        latestRunId: "run-1",
      }),
    ).toBe(true);
    expect(
      isUsageLimitBlockedThread({
        status: "failed",
        lastErrorClass: "provider_error",
        lastErrorCode: CHATGPT_USAGE_LIMIT_CODE,
        latestRunId: "run-1",
      }),
    ).toBe(true);
    expect(
      isUsageLimitBlockedThread({
        status: "failed",
        lastErrorClass: "provider_error",
        lastErrorCode: CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
        latestRunId: "run-1",
      }),
    ).toBe(true);
    expect(
      isUsageLimitBlockedThread({
        status: "failed",
        lastErrorClass: "usage_limit",
        latestRunId: "run-1",
        settledOverride: "settled",
      }),
    ).toBe(false);
    expect(
      isUsageLimitBlockedThread({
        status: "failed",
        lastErrorClass: "usage_limit",
        latestRunId: "run-1",
        archivedAt: "2026-12-04T12:00:00.000Z",
      }),
    ).toBe(false);
    expect(
      isUsageLimitBlockedThread({
        status: "failed",
        lastErrorClass: "usage_limit",
        latestRunId: "run-1",
        hasPendingRequest: true,
      }),
    ).toBe(false);
    expect(
      isUsageLimitBlockedThread({
        status: "failed",
        lastErrorClass: "provider_error",
        latestRunId: "run-1",
      }),
    ).toBe(false);
    expect(
      isUsageLimitBlockedThread({
        status: "completed",
        lastErrorClass: "usage_limit",
        latestRunId: "run-1",
      }),
    ).toBe(false);
  });
});

describe("shouldAutoContinueAfterUsageLimitSelectionChange", () => {
  it("continues when switching to a healthy different agent, sibling account, or relay", () => {
    const codexLimited = makeProvider({
      instanceId: "codex",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [{ id: "primary", kind: "session", label: "5h", usedPercent: 100 }],
      },
    });
    const codexBackup = makeProvider({
      instanceId: "codex_b",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [{ id: "primary", kind: "session", label: "5h", usedPercent: 20 }],
      },
    });
    const antigravity = makeProvider({
      instanceId: "antigravity",
      driver: ProviderDriverKind.make("antigravity"),
      models: [
        { slug: "gemini-4-helium", name: "Gemini Helium", isCustom: false, capabilities: {} },
        { slug: "claude-opus-4", name: "Claude Opus", isCustom: false, capabilities: {} },
      ],
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          { id: "gemini-5h", kind: "session", label: "5h", usedPercent: 98 },
          { id: "3p-5h", kind: "session", label: "5h", usedPercent: 100 },
        ],
      },
    });
    const relay = makeProvider({
      instanceId: "codex_botvis",
      driver: ProviderDriverKind.make("codex"),
      auth: { status: "authenticated", type: "customEndpoint", endpoint: "https://api.botvis.dev" },
    });
    const providers = [codexLimited, codexBackup, antigravity, relay];
    const rateLimitedSelection = { instanceId: codexLimited.instanceId, model: "gpt-5.4" };

    expect(
      shouldAutoContinueAfterUsageLimitSelectionChange({
        threadBlocked: true,
        canContinue: true,
        rateLimitedSelection,
        nextSelection: { instanceId: antigravity.instanceId, model: "gemini-4-helium" },
        providers,
        now: NOW,
        settings: DEFAULT_SERVER_SETTINGS,
      }),
    ).toBe(true);
    expect(
      shouldAutoContinueAfterUsageLimitSelectionChange({
        threadBlocked: true,
        canContinue: true,
        rateLimitedSelection,
        nextSelection: { instanceId: antigravity.instanceId, model: "gemini-4-helium" },
        providers,
        now: NOW,
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [antigravity.instanceId]: {
              driver: ProviderDriverKind.make("antigravity"),
              enabled: false,
            },
          },
        },
      }),
    ).toBe(false);
    expect(
      shouldAutoContinueAfterUsageLimitSelectionChange({
        threadBlocked: true,
        canContinue: true,
        rateLimitedSelection,
        nextSelection: { instanceId: codexBackup.instanceId, model: "gpt-5.4" },
        providers,
        now: NOW,
      }),
    ).toBe(true);
    expect(
      shouldAutoContinueAfterUsageLimitSelectionChange({
        threadBlocked: true,
        canContinue: true,
        rateLimitedSelection,
        nextSelection: { instanceId: relay.instanceId, model: "gpt-5.4" },
        providers,
        now: NOW,
      }),
    ).toBe(true);
    // Exhausted pool on the target agent does not auto-continue.
    expect(
      shouldAutoContinueAfterUsageLimitSelectionChange({
        threadBlocked: true,
        canContinue: true,
        rateLimitedSelection,
        nextSelection: { instanceId: antigravity.instanceId, model: "claude-opus-4" },
        providers,
        now: NOW,
      }),
    ).toBe(false);
  });

  it("handles same-account model switches by quota pool and skips exhausted or ineligible targets", () => {
    const codexLimited = makeProvider({
      instanceId: "codex",
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [{ id: "primary", kind: "session", label: "5h", usedPercent: 100 }],
      },
    });
    const codexStale = makeProvider({ instanceId: "codex_stale" });
    const antigravity = makeProvider({
      instanceId: "antigravity",
      driver: ProviderDriverKind.make("antigravity"),
      models: [
        { slug: "gemini-4-helium", name: "Gemini Helium", isCustom: false, capabilities: {} },
        { slug: "claude-opus-4", name: "Claude Opus", isCustom: false, capabilities: {} },
      ],
      rateLimitedUntilByPool: { "3p": "2026-12-04T16:00:00.000Z" },
    });
    const claude = makeProvider({
      instanceId: "claudeAgent",
      driver: ProviderDriverKind.make("claudeAgent"),
      models: [
        { slug: "claude-opus-4-6", name: "Opus", isCustom: false, capabilities: {} },
        { slug: "claude-sonnet-4-6", name: "Sonnet", isCustom: false, capabilities: {} },
      ],
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          { id: "five_hour", kind: "session", label: "5h", usedPercent: 20 },
          { id: "seven_day_opus", kind: "weekly", label: "7d Opus", usedPercent: 100 },
        ],
      },
    });
    const unauth = makeProvider({
      instanceId: "codex_unauth",
      auth: { status: "unauthenticated" },
    });
    const providers = [codexLimited, codexStale, antigravity, claude, unauth];

    // Antigravity: switching from rate-limited 3p pool to Gemini pool on same account continues.
    expect(
      shouldAutoContinueAfterUsageLimitSelectionChange({
        threadBlocked: true,
        canContinue: true,
        rateLimitedSelection: { instanceId: antigravity.instanceId, model: "claude-opus-4" },
        nextSelection: { instanceId: antigravity.instanceId, model: "gemini-4-helium" },
        providers,
        now: NOW,
      }),
    ).toBe(true);
    // Claude: switching from exhausted scoped weekly model to an unexhausted sibling model continues.
    expect(
      shouldAutoContinueAfterUsageLimitSelectionChange({
        threadBlocked: true,
        canContinue: true,
        rateLimitedSelection: { instanceId: claude.instanceId, model: "claude-opus-4-6" },
        nextSelection: { instanceId: claude.instanceId, model: "claude-sonnet-4-6" },
        providers,
        now: NOW,
      }),
    ).toBe(true);
    // Codex: switching model on same account does not clear an account-wide or unknown limit.
    expect(
      shouldAutoContinueAfterUsageLimitSelectionChange({
        threadBlocked: true,
        canContinue: true,
        rateLimitedSelection: { instanceId: codexLimited.instanceId, model: "gpt-5.4" },
        nextSelection: { instanceId: codexLimited.instanceId, model: "gpt-5.4-mini" },
        providers,
        now: NOW,
      }),
    ).toBe(false);
    expect(
      shouldAutoContinueAfterUsageLimitSelectionChange({
        threadBlocked: true,
        canContinue: true,
        rateLimitedSelection: { instanceId: codexStale.instanceId, model: "gpt-5.4" },
        nextSelection: { instanceId: codexStale.instanceId, model: "gpt-5.4-mini" },
        providers,
        now: NOW,
      }),
    ).toBe(false);
    // Unauthenticated account or non-blocked thread does not continue.
    expect(
      shouldAutoContinueAfterUsageLimitSelectionChange({
        threadBlocked: true,
        canContinue: true,
        rateLimitedSelection: { instanceId: codexLimited.instanceId, model: "gpt-5.4" },
        nextSelection: { instanceId: unauth.instanceId, model: "gpt-5.4" },
        providers,
        now: NOW,
      }),
    ).toBe(false);
    expect(
      shouldAutoContinueAfterUsageLimitSelectionChange({
        threadBlocked: false,
        canContinue: true,
        rateLimitedSelection: { instanceId: codexLimited.instanceId, model: "gpt-5.4" },
        nextSelection: { instanceId: antigravity.instanceId, model: "gemini-4-helium" },
        providers,
        now: NOW,
      }),
    ).toBe(false);
  });
});
