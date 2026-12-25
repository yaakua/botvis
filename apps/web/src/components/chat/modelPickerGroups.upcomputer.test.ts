import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  formatAccountSecondaryLabel,
  formatAccountShortLabel,
  formatModelPickerSourceLabel,
  groupModelPickerInstances,
  resolveAutoSwitchAccountInstance,
  resolveGroupSelectedInstance,
  resolveModelPickerAccountDisplay,
} from "./modelPickerGroups";

const NOW = Date.parse("2026-12-04T12:00:00.000Z");

function makeSnapshot(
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
    models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: {} }],
    slashCommands: [],
    skills: [],
    ...rest,
  };
}

describe("groupModelPickerInstances", () => {
  it("groups multiple accounts of the same driver under one icon while keeping distinct ACP agents separate", () => {
    const entries = deriveProviderInstanceEntries([
      makeSnapshot({ instanceId: "codex", displayName: "Codex" }),
      makeSnapshot({
        instanceId: "codex_work",
        displayName: "Codex - work@example.com",
        auth: { status: "authenticated", email: "work@example.com" },
      }),
      makeSnapshot({
        instanceId: "claudeAgent",
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude",
      }),
      makeSnapshot({
        instanceId: "acp_first",
        driver: ProviderDriverKind.make("acpRegistry"),
        displayName: "First agent",
      }),
      makeSnapshot({
        instanceId: "acp_second",
        driver: ProviderDriverKind.make("acpRegistry"),
        displayName: "Second agent",
      }),
    ]);

    const groups = groupModelPickerInstances(entries);
    expect(groups.map((group) => [group.label, group.entries.length])).toEqual([
      ["Codex", 2],
      ["Claude", 1],
      ["First agent", 1],
      ["Second agent", 1],
    ]);
  });

  it("prefers a non-exhausted account when switching into a multi-account group", () => {
    const entries = deriveProviderInstanceEntries([
      makeSnapshot({
        instanceId: "codex",
        displayName: "Codex",
        usageLimits: {
          checkedAt: "2026-12-04T11:55:00.000Z",
          windows: [
            {
              id: "primary",
              kind: "session",
              label: "5h",
              usedPercent: 100,
              resetsAt: "2026-12-04T15:00:00.000Z",
            },
          ],
        },
      }),
      makeSnapshot({
        instanceId: "codex_backup",
        displayName: "Codex - backup@example.com",
        usageLimits: {
          checkedAt: "2026-12-04T11:55:00.000Z",
          windows: [
            {
              id: "primary",
              kind: "session",
              label: "5h",
              usedPercent: 15,
              resetsAt: "2026-12-04T15:00:00.000Z",
            },
          ],
        },
      }),
    ]);

    const [group] = groupModelPickerInstances(entries);
    expect(resolveGroupSelectedInstance(group!, { now: NOW })).toBe(
      ProviderInstanceId.make("codex_backup"),
    );
  });

  it("strips the redundant provider prefix from account short labels", () => {
    const [defaultEntry, prefixedEntry] = deriveProviderInstanceEntries([
      makeSnapshot({
        instanceId: "codex",
        displayName: "Codex",
        auth: { status: "authenticated", email: "me@example.com" },
      }),
      makeSnapshot({
        instanceId: "codex_work",
        displayName: "Codex - work@example.com",
        auth: { status: "authenticated", email: "work@example.com" },
      }),
    ]);

    expect(formatAccountShortLabel(defaultEntry!, "Codex")).toBe("me@example.com");
    expect(formatAccountShortLabel(prefixedEntry!, "Codex")).toBe("work@example.com");
  });

  it("omits redundant subscription auth labels from account secondary labels", () => {
    const [plusEntry, customNameEntry, apiKeyEntry] = deriveProviderInstanceEntries([
      makeSnapshot({
        instanceId: "codex",
        displayName: "Codex",
        auth: {
          status: "authenticated",
          email: "me@example.com",
          label: "ChatGPT Plus Subscription",
        },
      }),
      makeSnapshot({
        instanceId: "codex_work",
        displayName: "Codex - Work",
        auth: {
          status: "authenticated",
          email: "work@example.com",
          label: "ChatGPT Plus Subscription",
        },
      }),
      makeSnapshot({
        instanceId: "codex_api",
        displayName: "Codex - API",
        auth: {
          status: "authenticated",
          type: "apiKey",
          label: "OpenAI API",
        },
      }),
    ]);

    expect(formatAccountSecondaryLabel(plusEntry!, "me@example.com")).toBeNull();
    expect(formatAccountSecondaryLabel(customNameEntry!, "Work")).toBe("work@example.com");
    expect(formatAccountSecondaryLabel(apiKeyEntry!, "API")).toBe("API key");
  });

  it("keeps a healthy current account when selecting auto-switch and moves off an exhausted one", () => {
    const entries = deriveProviderInstanceEntries([
      makeSnapshot({
        instanceId: "codex",
        displayName: "Codex",
        usageLimits: {
          checkedAt: "2026-12-04T11:55:00.000Z",
          windows: [
            {
              id: "primary",
              kind: "session",
              label: "5h",
              usedPercent: 100,
              resetsAt: "2026-12-04T15:00:00.000Z",
            },
          ],
        },
      }),
      makeSnapshot({
        instanceId: "codex_backup",
        displayName: "Codex - backup@example.com",
        usageLimits: {
          checkedAt: "2026-12-04T11:55:00.000Z",
          windows: [
            {
              id: "primary",
              kind: "session",
              label: "5h",
              usedPercent: 20,
              resetsAt: "2026-12-04T15:00:00.000Z",
            },
          ],
        },
      }),
    ]);

    const [group] = groupModelPickerInstances(entries);
    expect(
      resolveAutoSwitchAccountInstance(group!, {
        currentInstanceId: ProviderInstanceId.make("codex"),
        now: NOW,
      }),
    ).toBe(ProviderInstanceId.make("codex_backup"));
    expect(
      resolveAutoSwitchAccountInstance(group!, {
        currentInstanceId: ProviderInstanceId.make("codex_backup"),
        now: NOW,
      }),
    ).toBe(ProviderInstanceId.make("codex_backup"));
  });

  it("chooses auto accounts by the selected Antigravity model's quota", () => {
    const entries = deriveProviderInstanceEntries(
      ["a", "b"].map((instanceId, index) =>
        makeSnapshot({
          instanceId,
          driver: ProviderDriverKind.make("antigravity"),
          models: ["gemini-4-neon", "claude-opus-5-5"].map((slug) => ({
            slug,
            name: slug,
            isCustom: false,
            capabilities: {},
          })),
          usageLimits: {
            checkedAt: "2026-12-04T11:55:00.000Z",
            windows: [
              {
                id: "gemini-weekly",
                label: "Gemini",
                kind: "weekly",
                usedPercent: index ? 20 : 100,
              },
              {
                id: "3p-5h",
                label: "Claude & GPT",
                kind: "session",
                usedPercent: index ? 100 : 90,
              },
            ],
          },
        }),
      ),
    );
    const group = groupModelPickerInstances(entries)[0]!;
    const geminiOnly = makeSnapshot({
      instanceId: "gemini_only",
      driver: group.driverKind,
      models: entries[0]!.models.slice(0, 1),
    });
    const mixed = groupModelPickerInstances(
      deriveProviderInstanceEntries([geminiOnly, ...entries.map((entry) => entry.snapshot)]),
    )[0]!;
    expect(
      resolveAutoSwitchAccountInstance(mixed, {
        currentInstanceId: entries[1]!.instanceId,
        model: "claude-opus-5-5",
        now: NOW,
      }),
    ).toBe("a");
    for (const [model, expected] of [
      ["gemini-4-neon", "b"],
      ["claude-opus-5-5", "a"],
    ] as const) {
      expect(
        resolveAutoSwitchAccountInstance(group, {
          currentInstanceId: entries[0]!.instanceId,
          now: NOW,
          model,
        }),
      ).toBe(expected);
    }
  });

  it("moves off a rateLimitedUntil account and prefers the sibling with the most remaining quota", () => {
    const entries = deriveProviderInstanceEntries([
      makeSnapshot({
        instanceId: "codex",
        displayName: "Codex",
        rateLimitedUntil: "2026-12-04T16:00:00.000Z",
      }),
      makeSnapshot({
        instanceId: "codex_low",
        displayName: "Codex - low@example.com",
        usageLimits: {
          checkedAt: "2026-12-04T11:55:00.000Z",
          windows: [
            {
              id: "primary",
              kind: "session",
              label: "5h",
              usedPercent: 85,
              resetsAt: "2026-12-04T15:00:00.000Z",
            },
          ],
        },
      }),
      makeSnapshot({
        instanceId: "codex_fresh",
        displayName: "Codex - fresh@example.com",
        usageLimits: {
          checkedAt: "2026-12-04T11:55:00.000Z",
          windows: [
            {
              id: "primary",
              kind: "session",
              label: "5h",
              usedPercent: 5,
              resetsAt: "2026-12-04T15:00:00.000Z",
            },
          ],
        },
      }),
    ]);

    const [group] = groupModelPickerInstances(entries);
    expect(
      resolveAutoSwitchAccountInstance(group!, {
        currentInstanceId: ProviderInstanceId.make("codex"),
        now: NOW,
      }),
    ).toBe(ProviderInstanceId.make("codex_fresh"));
  });

  it("distinguishes auto-switch vs pinned account labels only for multi-account providers", () => {
    const entries = deriveProviderInstanceEntries([
      makeSnapshot({
        instanceId: "codex",
        displayName: "Codex - alpha@example.com",
        auth: { status: "authenticated", email: "alpha@example.com" },
      }),
      makeSnapshot({
        instanceId: "codex_backup",
        displayName: "Codex - beta@example.com",
        auth: { status: "authenticated", email: "beta@example.com" },
      }),
      makeSnapshot({
        instanceId: "claudeAgent",
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude",
      }),
    ]);

    // Single-account provider needs no account badge.
    expect(
      resolveModelPickerAccountDisplay({
        activeEntry: entries[2]!,
        entries,
        environmentAutoSwitch: true,
      }),
    ).toBeNull();

    // Multi-account provider follows global auto-switch when uncontrolled.
    expect(
      resolveModelPickerAccountDisplay({
        activeEntry: entries[0]!,
        entries,
        environmentAutoSwitch: true,
        hasEnvironment: true,
      }),
    ).toEqual({ mode: "auto", accountLabel: "alpha@example.com" });

    expect(
      resolveModelPickerAccountDisplay({
        activeEntry: entries[0]!,
        entries,
        environmentAutoSwitch: false,
        hasEnvironment: true,
      }),
    ).toEqual({ mode: "manual", accountLabel: "alpha@example.com" });

    // Controlled per-selection mode overrides global setting in both directions.
    expect(
      resolveModelPickerAccountDisplay({
        activeEntry: entries[1]!,
        entries,
        accountSelectionMode: "manual",
        environmentAutoSwitch: true,
      }),
    ).toEqual({ mode: "manual", accountLabel: "beta@example.com" });

    expect(
      resolveModelPickerAccountDisplay({
        activeEntry: entries[1]!,
        entries,
        accountSelectionMode: "auto",
        environmentAutoSwitch: false,
      }),
    ).toEqual({ mode: "auto", accountLabel: "beta@example.com" });

    // Auto-numbered accounts ("Codex4" / legacy "Codex 4") surface their email in the compact badge.
    const numberedEntries = deriveProviderInstanceEntries([
      makeSnapshot({
        instanceId: "codex_2",
        displayName: "Codex2",
        auth: { status: "authenticated", email: "two@icloud.com" },
      }),
      makeSnapshot({
        instanceId: "codex_4",
        displayName: "Codex 4",
        auth: { status: "authenticated", email: "sniff_sea8g@icloud.com" },
      }),
    ]);
    expect(
      resolveModelPickerAccountDisplay({
        activeEntry: numberedEntries[0]!,
        entries: numberedEntries,
        environmentAutoSwitch: true,
        hasEnvironment: true,
      }),
    ).toEqual({ mode: "auto", accountLabel: "two@icloud.com" });
    expect(
      resolveModelPickerAccountDisplay({
        activeEntry: numberedEntries[1]!,
        entries: numberedEntries,
        environmentAutoSwitch: true,
        hasEnvironment: true,
      }),
    ).toEqual({ mode: "auto", accountLabel: "sniff_sea8g@icloud.com" });
  });

  it("surfaces Botvis and GetToken relays as unified tabs and separates custom endpoints from native drivers", () => {
    const entries = deriveProviderInstanceEntries([
      makeSnapshot({ instanceId: "codex", displayName: "Codex" }),
      makeSnapshot({
        instanceId: "claudeAgent",
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude",
      }),
      makeSnapshot({
        instanceId: "codex_botvis_official",
        displayName: "Codex - Botvis 官方默认",
        auth: { status: "authenticated", endpoint: "https://tokenapi.youidian.com" },
      }),
      makeSnapshot({
        instanceId: "claudeAgent_botvis_official",
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude Code - Botvis 官方默认",
        auth: { status: "authenticated", endpoint: "https://tokenapi.youidian.com" },
      }),
      makeSnapshot({
        instanceId: "codex_gettoken",
        displayName: "GetToken",
        auth: { status: "authenticated", endpoint: "https://api.clawto.link" },
      }),
      makeSnapshot({
        instanceId: "claudeAgent_gettoken",
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "GetToken",
        auth: { status: "authenticated", endpoint: "https://api.clawto.link" },
      }),
      makeSnapshot({
        instanceId: "codex_my_proxy",
        displayName: "My Relay",
        auth: { status: "authenticated", endpoint: "https://llm.example.com" },
      }),
    ]);

    const groups = groupModelPickerInstances(entries);
    expect(
      groups.map((group) => [group.key, group.label, group.entries.length, group.relayKind]),
    ).toEqual([
      ["relay:botvis", "Botvis", 2, "botvis"],
      ["relay:gettoken", "GetToken", 2, "gettoken"],
      ["driver:codex", "Codex", 1, undefined],
      ["driver:claudeAgent", "Claude", 1, undefined],
      ["instance:codex_my_proxy", "My Relay", 1, undefined],
    ]);

    expect(
      resolveModelPickerAccountDisplay({
        activeEntry: entries[2]!,
        entries,
        environmentAutoSwitch: true,
        hasEnvironment: true,
      }),
    ).toBeNull();
  });

  it("formats agent, account, relay, custom endpoint, and channel source labels for cross-agent views", () => {
    const entries = deriveProviderInstanceEntries([
      makeSnapshot({
        instanceId: "codex_c2",
        displayName: "Codex - C2",
        auth: { status: "authenticated", email: "c2@example.com" },
      }),
      makeSnapshot({
        instanceId: "codex_c3",
        displayName: "Codex - C3",
        auth: { status: "authenticated", email: "c3@example.com" },
      }),
      makeSnapshot({
        instanceId: "claudeAgent",
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude",
        auth: { status: "authenticated", email: "claude@example.com" },
      }),
      makeSnapshot({
        instanceId: "codex_botvis",
        displayName: "Codex - Botvis 官方默认",
        auth: { status: "authenticated", endpoint: "https://tokenapi.youidian.com" },
      }),
      makeSnapshot({
        instanceId: "codex_gettoken",
        displayName: "Codex - GetToken",
        auth: { status: "authenticated", endpoint: "https://api.clawto.link/v1" },
      }),
      makeSnapshot({
        instanceId: "claudeAgent_gettoken",
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude - GetToken",
        auth: { status: "authenticated", endpoint: "https://api.clawto.link/v1" },
      }),
      makeSnapshot({
        instanceId: "codex_my_proxy",
        displayName: "My Relay",
        auth: { status: "authenticated", endpoint: "https://llm.example.com/v1" },
      }),
      makeSnapshot({
        instanceId: "opencode",
        driver: ProviderDriverKind.make("opencode"),
        displayName: "OpenCode",
      }),
    ]);

    expect(
      formatModelPickerSourceLabel({
        entry: entries[0]!,
        hasMultipleAccountsInGroup: true,
      }),
    ).toBe("Codex · C2");
    expect(
      formatModelPickerSourceLabel({
        entry: entries[2]!,
        hasMultipleAccountsInGroup: false,
      }),
    ).toBe("Claude");
    expect(
      formatModelPickerSourceLabel({
        entry: entries[3]!,
        hasMultipleAccountsInGroup: false,
        channelLabel: "tencent_tokenhub",
      }),
    ).toBe("Botvis · Codex");
    expect(
      formatModelPickerSourceLabel({
        entry: entries[4]!,
        hasMultipleAccountsInGroup: false,
        channelLabel: "Fast Line",
        channelRouteKey: "fast",
        slug: "fast/gpt-6.3-astra",
      }),
    ).toBe("GetToken · Codex · Fast Line");
    expect(
      formatModelPickerSourceLabel({
        entry: entries[5]!,
        hasMultipleAccountsInGroup: false,
        slug: "china/glm-5.4",
      }),
    ).toBe("GetToken · Claude · china");
    expect(
      formatModelPickerSourceLabel({
        entry: entries[6]!,
        hasMultipleAccountsInGroup: false,
      }),
    ).toBe("My Relay · Codex");
    expect(
      formatModelPickerSourceLabel({
        entry: entries[7]!,
        hasMultipleAccountsInGroup: false,
        subProvider: "Anthropic",
      }),
    ).toBe("OpenCode · Anthropic");
  });
});
