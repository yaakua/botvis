import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveNewThreadModelSelectionWithAutoSwitch,
  selectAutoSwitchSiblingAccount,
  summarizeProviderAccountQuota,
  summarizeProviderAccountQuotaWindows,
} from "./providerAccountSwitch.ts";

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
  });
});
