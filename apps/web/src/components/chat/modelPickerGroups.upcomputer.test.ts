import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  formatAccountSecondaryLabel,
  formatAccountShortLabel,
  groupModelPickerInstances,
  resolveAutoSwitchAccountInstance,
  resolveGroupSelectedInstance,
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
});
