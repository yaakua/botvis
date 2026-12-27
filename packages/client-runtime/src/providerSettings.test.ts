import {
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildProviderSettingsRows,
  getProviderStatusKey,
  groupProviderSettingsEntries,
  isProviderAccountQuotaExhausted,
  resolveConfiguredDefaultProviderGroupKey,
  resolveProviderInstanceDisplayTitle,
  resolveProviderQuotaAvailability,
  resolveProviderSettingsGroupLabel,
  resolveProviderSettingsRowEnabled,
  summarizeProviderAccounts,
} from "./providerSettings.ts";

const codex = ProviderDriverKind.make("codex");
const claude = ProviderDriverKind.make("claudeAgent");
const antigravity = ProviderDriverKind.make("antigravity");
const cursor = ProviderDriverKind.make("cursor");
const opencode = ProviderDriverKind.make("opencode");

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: codex,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-27T01:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("buildProviderSettingsRows & groupProviderSettingsEntries", () => {
  it("excludes unconfigured disabled default slots and removed instances while keeping all configured drivers", () => {
    const agy1 = ProviderInstanceId.make("antigravity_alice");
    const agy2 = ProviderInstanceId.make("antigravity_bob");
    const codexWork = ProviderInstanceId.make("codex_work");
    const opencodeDefault = ProviderInstanceId.make("opencode");
    const removedAntigravity = ProviderInstanceId.make("antigravity");
    const removedCursor = ProviderInstanceId.make("cursor");

    const settings: Pick<ServerSettings, "providerInstances"> = {
      providerInstances: {
        [removedAntigravity]: { driver: antigravity, enabled: false, removed: true },
        [removedCursor]: { driver: cursor, enabled: false, removed: true },
        [agy1]: {
          driver: antigravity,
          displayName: "Antigravity - alice@gmail.com",
          enabled: true,
        },
        [agy2]: { driver: antigravity, displayName: "Antigravity - bob@gmail.com", enabled: true },
        [codexWork]: { driver: codex, displayName: "Codex Work", enabled: true },
        [opencodeDefault]: { driver: opencode, enabled: true },
      },
    };

    const serverProviders: ReadonlyArray<ServerProvider> = [
      makeProvider({
        instanceId: removedCursor,
        driver: cursor,
        enabled: false,
        setup: { canAuthenticate: true, canInstall: false },
      }),
      makeProvider({
        instanceId: removedAntigravity,
        driver: antigravity,
        enabled: false,
        setup: { canAuthenticate: true, canInstall: true },
      }),
      makeProvider({
        instanceId: agy1,
        driver: antigravity,
        displayName: "Antigravity - alice@gmail.com",
        setup: { canAuthenticate: true, canInstall: true },
      }),
      makeProvider({
        instanceId: agy2,
        driver: antigravity,
        displayName: "Antigravity - bob@gmail.com",
        setup: { canAuthenticate: true, canInstall: true },
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("codex"),
        driver: codex,
        setup: { canAuthenticate: false, canInstall: true },
      }),
      makeProvider({
        instanceId: codexWork,
        driver: codex,
        displayName: "Codex Work",
        setup: { canAuthenticate: false, canInstall: true },
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: claude,
        setup: { canAuthenticate: false, canInstall: false },
      }),
      makeProvider({
        instanceId: opencodeDefault,
        driver: opencode,
        setup: { canAuthenticate: false, canInstall: false },
      }),
    ];

    const rows = buildProviderSettingsRows({ settings, serverProviders });
    expect(rows.map((row) => row.instanceId)).toEqual([
      ProviderInstanceId.make("codex"),
      codexWork,
      ProviderInstanceId.make("claudeAgent"),
      opencodeDefault,
      agy1,
      agy2,
    ]);

    const groups = groupProviderSettingsEntries(rows);
    expect(groups.map((group) => [group.key, group.items.length])).toEqual([
      [codex, 2],
      [claude, 1],
      [opencode, 1],
      [antigravity, 2],
    ]);
  });

  it("separates Botvis and GetToken relay instances into peer groups alongside native drivers", () => {
    const botvisCodex = ProviderInstanceId.make("codex_botvis");
    const botvisClaude = ProviderInstanceId.make("claudeAgent_botvis");
    const getTokenCodex = ProviderInstanceId.make("codex_gettoken");

    const settings: Pick<ServerSettings, "providerInstances"> = {
      providerInstances: {
        [botvisCodex]: {
          driver: codex,
          displayName: "Botvis (Codex)",
          enabled: true,
          config: { relayProvider: "botvis", apiBaseUrl: "https://tokenapi.youidian.com/v1" },
        },
        [botvisClaude]: {
          driver: claude,
          displayName: "Botvis (Claude)",
          enabled: true,
          config: { relayProvider: "botvis", apiBaseUrl: "https://tokenapi.youidian.com" },
        },
        [getTokenCodex]: {
          driver: codex,
          displayName: "GetToken",
          enabled: true,
          config: { apiBaseUrl: "https://api.clawto.link/v1" },
        },
      },
    };

    const rows = buildProviderSettingsRows({ settings, serverProviders: [] });
    const groups = groupProviderSettingsEntries(rows);

    expect(
      groups.map((group) => [
        group.key,
        resolveProviderSettingsGroupLabel(group.key),
        group.items.length,
      ]),
    ).toEqual([
      [codex, "Codex", 1],
      [claude, "Claude", 1],
      ["relay:botvis", "Botvis", 2],
      ["relay:gettoken", "GetToken", 1],
    ]);

    const summary = summarizeProviderAccounts(
      rows.map((row) => ({
        driver: row.driver,
        enabled: true,
        authenticated: row.relayProvider !== undefined,
      })),
    );
    expect(summary).toMatchObject({ total: 5, enabled: 5, authenticated: 3 });
  });

  it("resolves project overrides, display titles, default group keys, and Antigravity dual-pool exhaustion", () => {
    const projectId = ProjectId.make("proj_1");
    const codexId = ProviderInstanceId.make("codex");
    const botvisId = ProviderInstanceId.make("codex_botvis");
    const settings: Pick<
      ServerSettings,
      "providerInstances" | "projectSettingsOverrides" | "defaultModelSelection"
    > = {
      providerInstances: {
        [codexId]: { driver: codex, enabled: true },
        [botvisId]: {
          driver: codex,
          enabled: true,
          config: { relayProvider: "botvis" },
        },
      },
      projectSettingsOverrides: {
        [projectId]: {
          defaultModelSelection: { instanceId: botvisId, model: "gpt-5" },
          providerInstances: {
            [codexId]: { enabled: false },
          },
        },
      },
      defaultModelSelection: { instanceId: codexId, model: "gpt-5" },
    };

    const rows = buildProviderSettingsRows({ settings, serverProviders: [] });
    const codexRow = rows.find((row) => row.instanceId === codexId)!;

    expect(
      resolveProviderSettingsRowEnabled({
        settings,
        row: codexRow,
        projectId,
        supportsProjectOverrides: true,
      }),
    ).toBe(false);
    expect(
      resolveProviderSettingsRowEnabled({
        settings,
        row: codexRow,
        projectId,
        supportsProjectOverrides: false,
      }),
    ).toBe(true);

    expect(
      resolveConfiguredDefaultProviderGroupKey({
        settings,
        serverProviders: [],
        rows,
        projectId: null,
      }),
    ).toBe(codex);
    expect(
      resolveConfiguredDefaultProviderGroupKey({
        settings,
        serverProviders: [],
        rows,
        projectId,
      }),
    ).toBe("relay:botvis");

    expect(
      resolveProviderInstanceDisplayTitle({
        driver: antigravity,
        explicitInstance: undefined,
        liveProvider: makeProvider({ driver: antigravity, displayName: "Antigravity Pro" }),
      }),
    ).toBe("Antigravity Pro");

    const now = Date.parse("2026-12-27T01:00:00.000Z");
    const partialAgy = makeProvider({
      driver: antigravity,
      usageLimits: {
        checkedAt: "2026-12-27T01:00:00.000Z",
        windows: [
          { id: "gemini-weekly", label: "Gemini · Weekly", kind: "weekly", usedPercent: 100 },
          { id: "3p-weekly", label: "Claude & GPT · Weekly", kind: "weekly", usedPercent: 10 },
        ],
      },
    });
    expect(isProviderAccountQuotaExhausted(partialAgy, now)).toBe(false);

    const exhaustedAgy = makeProvider({
      driver: antigravity,
      usageLimits: {
        checkedAt: "2026-12-27T01:00:00.000Z",
        windows: [
          { id: "gemini-weekly", label: "Gemini · Weekly", kind: "weekly", usedPercent: 100 },
          { id: "3p-weekly", label: "Claude & GPT · Weekly", kind: "weekly", usedPercent: 100 },
        ],
      },
    });
    expect(isProviderAccountQuotaExhausted(exhaustedAgy, now)).toBe(true);
  });

  it("classifies account quota availability consistently for PC and Mobile badges", () => {
    const now = Date.parse("2026-12-27T01:00:00.000Z");

    expect(
      resolveProviderQuotaAvailability(
        makeProvider({
          driver: codex,
          usageLimits: {
            checkedAt: "2026-12-27T01:00:00.000Z",
            windows: [
              { id: "5h", label: "5-hour", kind: "session", usedPercent: 10 },
              { id: "7d", label: "Weekly", kind: "weekly", usedPercent: 5 },
            ],
          },
        }),
        true,
        now,
      ),
    ).toBe("available");

    expect(
      resolveProviderQuotaAvailability(
        makeProvider({
          driver: codex,
          usageLimits: {
            checkedAt: "2026-12-27T01:00:00.000Z",
            windows: [{ id: "5h", label: "5-hour", kind: "session", usedPercent: 85 }],
          },
        }),
        true,
        now,
      ),
    ).toBe("low");

    expect(
      resolveProviderQuotaAvailability(
        makeProvider({
          driver: antigravity,
          usageLimits: {
            checkedAt: "2026-12-27T01:00:00.000Z",
            windows: [
              { id: "gemini-weekly", label: "Gemini · Weekly", kind: "weekly", usedPercent: 100 },
              { id: "3p-weekly", label: "Claude & GPT · Weekly", kind: "weekly", usedPercent: 0 },
            ],
          },
        }),
        true,
        now,
      ),
    ).toBe("partial");

    expect(
      resolveProviderQuotaAvailability(
        makeProvider({
          driver: antigravity,
          usageLimits: {
            checkedAt: "2026-12-27T01:00:00.000Z",
            windows: [
              { id: "gemini-weekly", label: "Gemini · Weekly", kind: "weekly", usedPercent: 100 },
              { id: "3p-weekly", label: "Claude & GPT · Weekly", kind: "weekly", usedPercent: 100 },
            ],
          },
        }),
        true,
        now,
      ),
    ).toBe("exhausted");

    expect(
      resolveProviderQuotaAvailability(
        makeProvider({
          driver: antigravity,
          usageLimits: {
            checkedAt: "2026-12-27T01:00:00.000Z",
            windows: [],
            unavailable: { reason: "probeFailed", verificationRequired: true },
          },
        }),
        true,
        now,
      ),
    ).toBe("verification_required");

    expect(
      resolveProviderQuotaAvailability(
        makeProvider({
          driver: codex,
          rateLimitedUntil: "2026-12-27T02:00:00.000Z",
        }),
        true,
        now,
      ),
    ).toBe("rate_limited");

    expect(
      resolveProviderQuotaAvailability(
        makeProvider({
          driver: antigravity,
          usageLimits: {
            checkedAt: "2026-12-27T01:00:00.000Z",
            windows: [],
            unavailable: { reason: "probeFailed" },
          },
        }),
        true,
        now,
      ),
    ).toBe("probe_failed");

    expect(resolveProviderQuotaAvailability(makeProvider(), false, now)).toBeNull();
    expect(getProviderStatusKey(makeProvider({ status: "ready" }), false)).toBe("disabled");
    expect(getProviderStatusKey(makeProvider({ status: "ready" }), true)).toBe("ready");
  });
});
