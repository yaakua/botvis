import {
  AuthProvidersManageScope,
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildDefaultAgentModelSelectionForDriver,
  buildDefaultAgentModelSelectionForGroup,
  buildDefaultAgentModelSelectionForInstance,
  buildDefaultModelSelectionOverridePatch,
  buildDefaultRuntimeModeOverridePatch,
  buildFallbackAgentSelectionForDriver,
  buildFallbackAgentSelectionForGroup,
  buildProviderInstanceOverridePatch,
  resolveDefaultModelOptionsForAgent,
  resolveEffectiveDefaultAgentDriver,
  resolveEffectiveFallbackAgent,
  resolveRemoteOperateAccess,
} from "./ProviderSettingsPanel.logic";
import { groupProviderSettingsEntries } from "./providerAccounts.logic";
import { providerInstanceEntriesFor } from "../../providerInstances";

describe("buildProviderInstanceOverridePatch", () => {
  const projectId = ProjectId.make("project-a");
  const instanceId = ProviderInstanceId.make("codex_work");

  it("writes the same choice to every checkout of the project", () => {
    const siblingId = ProjectId.make("project-a-worktree");
    const settings: Pick<ServerSettings, "projectSettingsOverrides"> = {
      projectSettingsOverrides: {
        [siblingId]: { newWorktreesStartFromOrigin: true },
      },
    };

    expect(
      buildProviderInstanceOverridePatch(settings, [projectId, siblingId], instanceId, false),
    ).toEqual({
      [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      [siblingId]: {
        newWorktreesStartFromOrigin: true,
        providerInstances: { [instanceId]: { enabled: false } },
      },
    });
  });

  it("resets the only override by clearing the whole project entry", () => {
    const settings: Pick<ServerSettings, "projectSettingsOverrides"> = {
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    };

    expect(
      buildProviderInstanceOverridePatch(settings, [projectId], instanceId, undefined),
    ).toEqual({ [projectId]: null });
  });

  it("sends providerInstances: {} explicitly when clearing the last instance override leaves other keys", () => {
    const settings: Pick<ServerSettings, "projectSettingsOverrides"> = {
      projectSettingsOverrides: {
        [projectId]: {
          newWorktreesStartFromOrigin: true,
          providerInstances: { [instanceId]: { enabled: true } },
        },
      },
    };

    expect(
      buildProviderInstanceOverridePatch(settings, [projectId], instanceId, undefined),
    ).toEqual({
      [projectId]: { newWorktreesStartFromOrigin: true, providerInstances: {} },
    });
  });
});

describe("remote operate access", () => {
  it("does not treat the old orchestration grant as provider management", () => {
    expect(
      resolveRemoteOperateAccess({
        session: {
          authenticated: true,
          scopes: ["orchestration:operate"],
          auth: { serverUpdateScope: "environment:maintain" },
        },
        isPending: false,
        hasError: false,
      }),
    ).toBe("denied");
  });

  it("accepts the orchestration grant from a server that predates providers:manage", () => {
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: true, scopes: ["orchestration:operate"], auth: {} },
        isPending: false,
        hasError: false,
      }),
    ).toBe("granted");
  });
  it("derives access from the environment session's granted scopes", () => {
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: true, scopes: [AuthProvidersManageScope] },
        isPending: false,
        hasError: false,
      }),
    ).toBe("granted");
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: true, scopes: ["orchestration:read"] },
        isPending: false,
        hasError: false,
      }),
    ).toBe("denied");
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: false },
        isPending: false,
        hasError: false,
      }),
    ).toBe("denied");
  });
});

function makeServerProvider(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly status?: ServerProvider["status"];
}): ServerProvider {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: input.status ?? "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [
      {
        slug: `${input.driver}-default-model`,
        name: `${input.driver} Default`,
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  };
}

describe("default agent settings helpers", () => {
  const codexDriver = ProviderDriverKind.make("codex");
  const claudeDriver = ProviderDriverKind.make("claudeAgent");
  const antigravityDriver = ProviderDriverKind.make("antigravity");
  const codexId = ProviderInstanceId.make("codex");
  const claudeId = ProviderInstanceId.make("claudeAgent");
  const antigravityId = ProviderInstanceId.make("antigravity");
  const antigravitySecondaryId = ProviderInstanceId.make("antigravity_work");
  const projectId = ProjectId.make("project-default-agent");

  const providers: ReadonlyArray<ServerProvider> = [
    makeServerProvider({ instanceId: codexId, driver: codexDriver }),
    makeServerProvider({ instanceId: claudeId, driver: claudeDriver }),
    makeServerProvider({
      instanceId: antigravityId,
      driver: antigravityDriver,
      status: "error",
    }),
    makeServerProvider({
      instanceId: antigravitySecondaryId,
      driver: antigravityDriver,
      status: "ready",
    }),
  ];

  const baseSettings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      [antigravityId]: { driver: antigravityDriver, enabled: true },
      [antigravitySecondaryId]: { driver: antigravityDriver, enabled: true },
    },
  };

  it("resolves explicit environment, project override, and automatic default agent drivers", () => {
    const automatic = resolveEffectiveDefaultAgentDriver({
      settings: baseSettings,
      serverProviders: providers,
      projectId: null,
      candidateDrivers: [codexDriver, claudeDriver, antigravityDriver],
    });
    expect(automatic.driver).toBe(codexDriver);
    expect(automatic.isExplicit).toBe(false);

    const envExplicit = resolveEffectiveDefaultAgentDriver({
      settings: {
        ...baseSettings,
        defaultModelSelection: { instanceId: claudeId, model: "claudeAgent-default-model" },
      },
      serverProviders: providers,
      projectId: null,
      candidateDrivers: [codexDriver, claudeDriver, antigravityDriver],
    });
    expect(envExplicit.driver).toBe(claudeDriver);
    expect(envExplicit.isExplicit).toBe(true);

    const projectOverride = resolveEffectiveDefaultAgentDriver({
      settings: {
        ...baseSettings,
        defaultModelSelection: { instanceId: claudeId, model: "claudeAgent-default-model" },
        projectSettingsOverrides: {
          [projectId]: {
            defaultModelSelection: {
              instanceId: antigravitySecondaryId,
              model: "antigravity-default-model",
            },
          },
        },
      },
      serverProviders: providers,
      projectId,
      candidateDrivers: [codexDriver, claudeDriver, antigravityDriver],
    });
    expect(projectOverride.driver).toBe(antigravityDriver);
    expect(projectOverride.isExplicit).toBe(true);
  });

  it("picks the healthy instance and default model when switching to another driver", () => {
    const selection = buildDefaultAgentModelSelectionForDriver({
      driver: antigravityDriver,
      settings: baseSettings,
      serverProviders: providers,
      projectId: null,
    });
    expect(selection).toEqual({
      instanceId: antigravitySecondaryId,
      model: "antigravity-default-model",
    });
  });

  it("preserves the existing model selection when re-selecting the same active driver", () => {
    const saved = { instanceId: claudeId, model: "claude-opus-4-6" };
    const selection = buildDefaultAgentModelSelectionForDriver({
      driver: claudeDriver,
      settings: {
        ...baseSettings,
        defaultModelSelection: saved,
      },
      serverProviders: providers,
      projectId: null,
    });
    expect(selection).toEqual(saved);
  });

  it("preserves supported model when switching accounts within a driver and falls back otherwise", () => {
    const kept = buildDefaultAgentModelSelectionForInstance({
      instanceId: antigravitySecondaryId,
      driver: antigravityDriver,
      settings: {
        ...baseSettings,
        defaultModelSelection: {
          instanceId: antigravityId,
          model: "antigravity-default-model",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      },
      serverProviders: providers,
      projectId: null,
    });
    expect(kept).toEqual({
      instanceId: antigravitySecondaryId,
      model: "antigravity-default-model",
      options: [{ id: "reasoningEffort", value: "high" }],
    });

    const fallback = buildDefaultAgentModelSelectionForInstance({
      instanceId: antigravitySecondaryId,
      driver: antigravityDriver,
      settings: {
        ...baseSettings,
        defaultModelSelection: {
          instanceId: claudeId,
          model: "claudeAgent-default-model",
        },
      },
      serverProviders: providers,
      projectId: null,
    });
    expect(fallback).toEqual({
      instanceId: antigravitySecondaryId,
      model: "antigravity-default-model",
    });
  });

  it("picks non-conflicting secondary default agent selections across drivers and accounts", () => {
    const agent = makeServerProvider({ instanceId: antigravityId, driver: antigravityDriver });
    const gemini = { ...agent.models[0]!, slug: "gemini-4-neon" };
    const claude = { ...gemini, slug: "claude-opus-5-5", isDefault: false };
    for (const [primary, secondary] of [
      [gemini, claude],
      [claude, gemini],
    ] as const) {
      expect(
        buildFallbackAgentSelectionForDriver({
          driver: antigravityDriver,
          primarySelection: { instanceId: antigravityId, model: primary.slug },
          primaryDriver: antigravityDriver,
          primaryAccountMode: "auto",
          settings: baseSettings,
          serverProviders: [
            { ...agent, models: [primary] },
            { ...agent, instanceId: antigravitySecondaryId, models: [gemini, claude] },
          ],
        }),
      ).toEqual({
        selection: { instanceId: antigravitySecondaryId, model: secondary.slug },
        accountMode: "auto",
      });
    }

    // Unknown models cannot be assumed to use different quota pools.
    expect(
      buildFallbackAgentSelectionForDriver({
        driver: antigravityDriver,
        primarySelection: { instanceId: antigravityId, model: "antigravity-default-model" },
        primaryDriver: antigravityDriver,
        primaryAccountMode: "auto",
        settings: baseSettings,
        serverProviders: providers,
      }),
    ).toBeNull();

    // Same driver as primary when primary is pinned to a specific account -> picks distinct second account in manual mode.
    expect(
      buildFallbackAgentSelectionForDriver({
        driver: antigravityDriver,
        primarySelection: { instanceId: antigravityId, model: "antigravity-default-model" },
        primaryDriver: antigravityDriver,
        primaryAccountMode: "manual",
        settings: baseSettings,
        serverProviders: providers,
      }),
    ).toEqual({
      selection: { instanceId: antigravitySecondaryId, model: "antigravity-default-model" },
      accountMode: "manual",
    });

    // Different driver from primary -> allowed with auto-switch mode.
    expect(
      buildFallbackAgentSelectionForDriver({
        driver: claudeDriver,
        primarySelection: { instanceId: antigravityId, model: "antigravity-default-model" },
        primaryDriver: antigravityDriver,
        primaryAccountMode: "auto",
        settings: baseSettings,
        serverProviders: providers,
      }),
    ).toEqual({
      selection: { instanceId: claudeId, model: "claudeAgent-default-model" },
      accountMode: "auto",
    });
  });

  it("writes and clears project defaultModelSelection overrides cleanly", () => {
    const siblingId = ProjectId.make("project-default-agent-worktree");
    const selection = { instanceId: claudeId, model: "claudeAgent-default-model" };

    expect(
      buildDefaultModelSelectionOverridePatch(
        {
          projectSettingsOverrides: {
            [siblingId]: { newWorktreesStartFromOrigin: true },
          },
        },
        [projectId, siblingId],
        selection,
      ),
    ).toEqual({
      [projectId]: { defaultModelSelection: selection },
      [siblingId]: {
        newWorktreesStartFromOrigin: true,
        defaultModelSelection: selection,
      },
    });

    expect(
      buildDefaultModelSelectionOverridePatch(
        {
          projectSettingsOverrides: {
            [projectId]: { defaultModelSelection: selection },
            [siblingId]: {
              newWorktreesStartFromOrigin: true,
              defaultModelSelection: selection,
            },
          },
        },
        [projectId, siblingId],
        undefined,
      ),
    ).toEqual({
      [projectId]: null,
      [siblingId]: { newWorktreesStartFromOrigin: true },
    });
  });

  it("writes and clears project defaultRuntimeMode overrides cleanly", () => {
    const siblingId = ProjectId.make("project-default-permissions-worktree");

    expect(
      buildDefaultRuntimeModeOverridePatch(
        {
          projectSettingsOverrides: {
            [siblingId]: { newWorktreesStartFromOrigin: true },
          },
        },
        [projectId, siblingId],
        "approval-required",
      ),
    ).toEqual({
      [projectId]: { defaultRuntimeMode: "approval-required" },
      [siblingId]: {
        newWorktreesStartFromOrigin: true,
        defaultRuntimeMode: "approval-required",
      },
    });

    expect(
      buildDefaultRuntimeModeOverridePatch(
        {
          projectSettingsOverrides: {
            [projectId]: { defaultRuntimeMode: "approval-required" },
            [siblingId]: {
              newWorktreesStartFromOrigin: true,
              defaultRuntimeMode: "approval-required",
            },
          },
        },
        [projectId, siblingId],
        undefined,
      ),
    ).toEqual({
      [projectId]: null,
      [siblingId]: { newWorktreesStartFromOrigin: true },
    });
  });

  it("treats GetToken relay instances as a peer provider group selectable as default and secondary agent", () => {
    const getTokenCodexId = ProviderInstanceId.make("codex_gettoken");
    const getTokenClaudeId = ProviderInstanceId.make("claudeAgent_gettoken");
    const relaySettings: ServerSettings = {
      ...baseSettings,
      providerInstances: {
        ...baseSettings.providerInstances,
        [getTokenCodexId]: {
          driver: codexDriver,
          displayName: "Codex - GetToken",
          enabled: true,
          config: { apiBaseUrl: "https://api.clawto.link", relayProvider: "gettoken" },
        },
        [getTokenClaudeId]: {
          driver: claudeDriver,
          displayName: "Claude Code - GetToken",
          enabled: true,
          config: { apiBaseUrl: "https://api.clawto.link", relayProvider: "gettoken" },
        },
      },
    };
    const relayProviders: ReadonlyArray<ServerProvider> = [
      ...providers,
      {
        ...makeServerProvider({ instanceId: getTokenCodexId, driver: codexDriver }),
        displayName: "Codex - GetToken",
        auth: { status: "authenticated", endpoint: "https://api.clawto.link" },
        models: [
          {
            slug: "gpt-5.4",
            name: "GPT-5.4",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
      },
      {
        ...makeServerProvider({ instanceId: getTokenClaudeId, driver: claudeDriver }),
        displayName: "Claude Code - GetToken",
        auth: { status: "authenticated", endpoint: "https://api.clawto.link" },
        models: [
          {
            slug: "claude-sonnet-4-6",
            name: "Claude Sonnet 4.6",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
      },
    ];

    const groups = groupProviderSettingsEntries([
      { instanceId: codexId, driver: codexDriver },
      { instanceId: getTokenCodexId, driver: codexDriver, relayProvider: "gettoken" as const },
      { instanceId: claudeId, driver: claudeDriver },
      { instanceId: getTokenClaudeId, driver: claudeDriver, relayProvider: "gettoken" as const },
    ]);
    expect(groups.map((group) => [group.key, group.items.length])).toEqual([
      ["codex", 1],
      ["claudeAgent", 1],
      ["relay:gettoken", 2],
    ]);

    const pickedDefault = buildDefaultAgentModelSelectionForGroup({
      groupKey: "relay:gettoken",
      settings: relaySettings,
      serverProviders: relayProviders,
      projectId: null,
    });
    expect(pickedDefault).toEqual({ instanceId: getTokenCodexId, model: "gpt-5.4" });

    const resolvedDefault = resolveEffectiveDefaultAgentDriver({
      settings: { ...relaySettings, defaultModelSelection: pickedDefault },
      serverProviders: relayProviders,
      projectId: null,
      candidateDrivers: [codexDriver, claudeDriver],
    });
    expect(resolvedDefault.groupKey).toBe("relay:gettoken");
    expect(resolvedDefault.relay).toBe("gettoken");

    const mergedModels = resolveDefaultModelOptionsForAgent({
      settings: {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: relaySettings.providerInstances,
        defaultModelSelection: pickedDefault,
      },
      serverProviders: relayProviders,
      entries: providerInstanceEntriesFor(relayProviders, relaySettings, null),
      activeInstanceId: getTokenCodexId,
      activeModel: "gpt-5.4",
      relay: "gettoken",
    });
    expect(mergedModels.map((item) => [item.instanceId, item.slug])).toEqual([
      [getTokenCodexId, "gpt-5.4"],
      [getTokenClaudeId, "claude-sonnet-4-6"],
    ]);

    const fallback = buildFallbackAgentSelectionForGroup({
      groupKey: "relay:gettoken",
      primarySelection: { instanceId: codexId, model: "codex-default-model" },
      primaryDriver: codexDriver,
      primaryAccountMode: "auto",
      settings: relaySettings,
      serverProviders: relayProviders,
    });
    expect(fallback).toEqual({
      selection: { instanceId: getTokenCodexId, model: "gpt-5.4" },
      accountMode: "manual",
    });

    const resolvedFallback = resolveEffectiveFallbackAgent({
      settings: {
        ...relaySettings,
        fallbackModelSelection: fallback!.selection,
        fallbackModelAccountMode: fallback!.accountMode,
      },
      serverProviders: relayProviders,
      candidateDrivers: [codexDriver, claudeDriver],
    });
    expect(resolvedFallback.groupKey).toBe("relay:gettoken");
    expect(resolvedFallback.relay).toBe("gettoken");
  });
});
