import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionSelection,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import { getProviderOptionDescriptors } from "@t3tools/shared/model";

import type { ModelOption } from "../../lib/modelOptions";
import { appAtomRegistry } from "../../state/atom-registry";
import { modelOptionMemoryAtom } from "../../state/use-composer-drafts";
import {
  rememberModelOptions,
  withRememberedModelOptions,
} from "../../state/use-model-option-memory";
import {
  FAVORITES_AGENT_KEY,
  agentSupportsAutoSwitch,
  buildModelFamilyCounts,
  buildRelayCatalogModels,
  canCommitPendingModel,
  filterAgentAccounts,
  filterModelsByFamily,
  findMatchingModelInAccount,
  formatMobileModelSourceLabel,
  groupProviderGroupsByAgent,
  pendingModelAfterPress,
  resolveActiveAccountForAgent,
  resolveActiveAgentKey,
  resolveAutoSwitchAccountForAgent,
  resolveMobileComposerAccountDisplay,
  resolveImmediateModelSelection,
  resolveTargetModelForAccountSwitch,
  splitFooterOptionDescriptors,
} from "./thread-settings-sheet-state";

function modelOption(
  model: string,
  options: ReadonlyArray<ProviderOptionSelection> = [],
): ModelOption {
  return {
    key: `codex:${model}`,
    label: model,
    subtitle: "",
    providerKey: "codex",
    providerLabel: "Codex",
    providerDriver: "codex",
    isDefault: false,
    isLegacy: false,
    capabilities: {
      optionDescriptors: [
        {
          id: "effort",
          label: "Reasoning",
          type: "select",
          options: [
            { id: "medium", label: "Medium", isDefault: true },
            { id: "high", label: "High" },
          ],
          currentValue: "medium",
        },
        {
          id: "serviceTier",
          label: "Service Tier",
          type: "select",
          options: [
            { id: "default", label: "Standard", isDefault: true },
            { id: "priority", label: "Fast" },
          ],
          currentValue: "default",
        },
      ],
    },
    selection: {
      instanceId: ProviderInstanceId.make("codex"),
      model,
      options,
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  appAtomRegistry.set(modelOptionMemoryAtom, {});
});

describe("thread settings sheet state", () => {
  it("preserves in-progress edits when the staged model is pressed again", () => {
    rememberModelOptions("codex", "gpt-next", [{ id: "effort", value: "medium" }]);
    const pending = modelOption("gpt-next", [{ id: "effort", value: "high" }]);

    expect(
      pendingModelAfterPress({
        current: pending,
        pressed: modelOption("gpt-next"),
        pressedIsApplied: false,
        restoreSelection: withRememberedModelOptions,
      })?.selection.options,
    ).toEqual([{ id: "effort", value: "high" }]);
  });

  it("previews remembered options before Save when switching models", () => {
    const remembered = [
      { id: "effort", value: "high" },
      { id: "serviceTier", value: "priority" },
    ];
    rememberModelOptions("codex", "gpt-other", remembered);
    const pressed = modelOption("gpt-other");

    const pending = pendingModelAfterPress({
      current: modelOption("gpt-next"),
      pressed,
      pressedIsApplied: false,
      restoreSelection: withRememberedModelOptions,
    });

    expect(pending?.selection).toEqual({ ...pressed.selection, options: remembered });
    const preview = getProviderOptionDescriptors({
      caps: pressed.capabilities!,
      selections: pending?.selection.options,
    });
    expect(preview.map(({ id, currentValue }) => ({ id, value: currentValue }))).toEqual(
      remembered,
    );
    expect(pending?.selection).toEqual(withRememberedModelOptions(pressed.selection));
    const other = { ...pressed.selection, instanceId: ProviderInstanceId.make("codex_work") };
    expect(withRememberedModelOptions(other).options).toEqual([remembered[0]]);
    rememberModelOptions(other.instanceId, other.model, [{ id: "effort", value: "low" }]);
    expect(withRememberedModelOptions(pressed.selection).options).toEqual([
      { id: "effort", value: "low" },
      remembered[1],
    ]);
  });

  it("keeps catalog defaults for scheduled-task picks even when options are remembered", () => {
    rememberModelOptions("codex", "gpt-other", [
      { id: "effort", value: "high" },
      { id: "serviceTier", value: "priority" },
    ]);
    const pressed = modelOption("gpt-other");

    const pending = pendingModelAfterPress({
      current: modelOption("gpt-next"),
      pressed,
      pressedIsApplied: false,
    });

    expect(pending?.selection).toEqual(pressed.selection);
    const preview = getProviderOptionDescriptors({
      caps: pressed.capabilities!,
      selections: pending?.selection.options,
    });
    expect(preview.map(({ id, currentValue }) => ({ id, value: currentValue }))).toEqual([
      { id: "effort", value: "medium" },
      { id: "serviceTier", value: "default" },
    ]);
  });

  // regression: #16816 sync model favorites and visibility across clients
  it("cannot select a hidden model exposed only for visibility management", () => {
    const pending = modelOption("gpt-next");
    expect(
      canCommitPendingModel(pending, [
        { providerKey: "codex", providerLabel: "Codex", models: [{ ...pending, isHidden: true }] },
      ]),
    ).toBe(false);
  });

  it("cannot save a staged model after sign-out removes it from the catalog", () => {
    const pending = modelOption("gemini-native");
    const group = { providerKey: "codex", providerLabel: "Codex", models: [pending] };

    expect(canCommitPendingModel(pending, [group])).toBe(true);
    expect(canCommitPendingModel(pending, [])).toBe(false);
    expect(
      canCommitPendingModel(pending, [
        {
          ...group,
          models: [{ ...pending, isUnavailable: true }],
        },
      ]),
    ).toBe(false);
  });

  it("groups multiple accounts of the same driver under one agent while keeping custom endpoints separate", () => {
    const codexDefault = modelOption("gpt-6-astra");
    const codexGetToken: ModelOption = {
      ...codexDefault,
      key: "codex-gettoken:gpt-6-astra",
      providerKey: "codex-gettoken",
      providerLabel: "GetToken",
      providerDriver: "codex",
      selection: {
        instanceId: ProviderInstanceId.make("codex-gettoken"),
        model: "gpt-6-astra",
      },
    };
    const claudeModel: ModelOption = {
      ...codexDefault,
      key: "claudeAgent:claude-opus",
      label: "Claude Opus",
      providerKey: "claudeAgent",
      providerLabel: "Claude",
      providerDriver: "claudeAgent",
      selection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus",
      },
    };
    const customEndpointA: ModelOption = {
      ...codexDefault,
      key: "openai-a:deepseek",
      label: "DeepSeek",
      providerKey: "openai-a",
      providerLabel: "DeepSeek API",
      providerDriver: "openaiCompatible",
      selection: {
        instanceId: ProviderInstanceId.make("openai-a"),
        model: "deepseek",
      },
    };
    const customEndpointB: ModelOption = {
      ...codexDefault,
      key: "openai-b:qwen",
      label: "Qwen",
      providerKey: "openai-b",
      providerLabel: "Qwen API",
      providerDriver: "openaiCompatible",
      selection: {
        instanceId: ProviderInstanceId.make("openai-b"),
        model: "qwen",
      },
    };

    const agents = groupProviderGroupsByAgent([
      { providerKey: "codex", providerLabel: "Codex", models: [codexDefault] },
      { providerKey: "codex-gettoken", providerLabel: "GetToken", models: [codexGetToken] },
      { providerKey: "claudeAgent", providerLabel: "Claude", models: [claudeModel] },
      { providerKey: "openai-a", providerLabel: "DeepSeek API", models: [customEndpointA] },
      { providerKey: "openai-b", providerLabel: "Qwen API", models: [customEndpointB] },
    ]);

    expect(
      agents.map((agent) => ({ key: agent.key, label: agent.label, count: agent.accounts.length })),
    ).toEqual([
      { key: "driver:codex", label: "Codex", count: 2 },
      { key: "driver:claudeAgent", label: "Claude", count: 1 },
      { key: "instance:openai-a", label: "DeepSeek API", count: 1 },
      { key: "instance:openai-b", label: "Qwen API", count: 1 },
    ]);
    expect(agents[0]?.accounts.map((account) => account.shortLabel)).toEqual(["Codex", "GetToken"]);
  });

  it("resolves active agent, account, and matching model across account switches", () => {
    const codexDefault = modelOption("gpt-6-astra");
    const codexGetToken: ModelOption = {
      ...codexDefault,
      key: "codex-gettoken:gpt-6-astra",
      providerKey: "codex-gettoken",
      providerLabel: "GetToken",
      providerDriver: "codex",
      selection: {
        instanceId: ProviderInstanceId.make("codex-gettoken"),
        model: "gpt-6-astra",
      },
    };
    const claudeModel: ModelOption = {
      ...codexDefault,
      key: "claudeAgent:claude-opus",
      label: "Claude Opus",
      providerKey: "claudeAgent",
      providerLabel: "Claude",
      providerDriver: "claudeAgent",
      selection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus",
      },
    };
    const agents = groupProviderGroupsByAgent([
      { providerKey: "codex", providerLabel: "Codex", models: [codexDefault] },
      { providerKey: "codex-gettoken", providerLabel: "GetToken", models: [codexGetToken] },
      { providerKey: "claudeAgent", providerLabel: "Claude", models: [claudeModel] },
    ]);

    expect(
      resolveActiveAgentKey({
        agentGroups: agents,
        selectedAgentKey: null,
        displayedModelSelection: codexGetToken.selection,
      }),
    ).toBe("driver:codex");

    expect(
      resolveActiveAgentKey({
        agentGroups: agents,
        selectedAgentKey: FAVORITES_AGENT_KEY,
        displayedModelSelection: codexGetToken.selection,
      }),
    ).toBe(FAVORITES_AGENT_KEY);

    const codexAgent = agents[0]!;
    expect(
      resolveActiveAccountForAgent({
        agent: codexAgent,
        displayedModelSelection: codexGetToken.selection,
      })?.providerKey,
    ).toBe("codex-gettoken");

    expect(
      resolveActiveAccountForAgent({
        agent: codexAgent,
        preferredProviderKey: "codex",
        displayedModelSelection: codexGetToken.selection,
      })?.providerKey,
    ).toBe("codex");

    expect(findMatchingModelInAccount(codexAgent.accounts[1]!, codexDefault.selection)?.key).toBe(
      "codex-gettoken:gpt-6-astra",
    );
    expect(agentSupportsAutoSwitch(codexAgent)).toBe(true);
    expect(agentSupportsAutoSwitch(agents[1]!)).toBe(false);

    const exhaustedCodexAgent = {
      ...codexAgent,
      accounts: [
        { ...codexAgent.accounts[0]!, quotaExhausted: true },
        { ...codexAgent.accounts[1]!, quotaExhausted: false },
      ],
    };
    expect(
      resolveAutoSwitchAccountForAgent({
        agent: exhaustedCodexAgent,
        currentAccount: exhaustedCodexAgent.accounts[0]!,
      })?.providerKey,
    ).toBe("codex-gettoken");
    expect(
      resolveAutoSwitchAccountForAgent({
        agent: exhaustedCodexAgent,
        currentAccount: exhaustedCodexAgent.accounts[1]!,
      })?.providerKey,
    ).toBe("codex-gettoken");
  });

  it("exposes both 5h and 7d remaining quotas, exhausted reset countdowns, and cooldown state per account", () => {
    const nowIso = "2026-12-18T12:00:00.000Z";
    const now = Date.parse(nowIso);
    const makeProvider = (
      overrides: Partial<ServerProvider> & Pick<ServerProvider, "instanceId" | "displayName">,
    ): ServerProvider => ({
      driver: ProviderDriverKind.make("antigravity"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", label: "Google account" },
      checkedAt: nowIso,
      models: [{ slug: "gemini-3", name: "Gemini 3", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
      ...overrides,
    });

    const providers: ReadonlyArray<ServerProvider> = [
      makeProvider({
        instanceId: ProviderInstanceId.make("antigravity_weekly_hit"),
        displayName: "Antigravity - weekly@example.com",
        auth: { status: "authenticated", email: "weekly@example.com", label: "Google account" },
        usageLimits: {
          checkedAt: nowIso,
          windows: [
            {
              id: "gemini-5h",
              kind: "session",
              label: "Gemini · 5-hour",
              usedPercent: 0,
              windowDurationMins: 300,
              resetsAt: "2026-12-18T17:00:00.000Z",
            },
            {
              id: "gemini-weekly",
              kind: "weekly",
              label: "Gemini · Weekly",
              usedPercent: 100,
              windowDurationMins: 10080,
              resetsAt: "2026-12-21T16:00:00.000Z",
            },
          ],
        },
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("antigravity_low_weekly"),
        displayName: "Antigravity - low@example.com",
        auth: { status: "authenticated", email: "low@example.com", label: "Google account" },
        usageLimits: {
          checkedAt: nowIso,
          windows: [
            {
              id: "gemini-5h",
              kind: "session",
              label: "Gemini · 5-hour",
              usedPercent: 21,
              windowDurationMins: 300,
              resetsAt: "2026-12-18T15:00:00.000Z",
            },
            {
              id: "gemini-weekly",
              kind: "weekly",
              label: "Gemini · Weekly",
              usedPercent: 97,
              windowDurationMins: 10080,
              resetsAt: "2026-12-23T12:00:00.000Z",
            },
          ],
        },
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("antigravity_cooldown"),
        displayName: "Antigravity - cooldown@example.com",
        auth: { status: "authenticated", email: "cooldown@example.com", label: "Google account" },
        rateLimitedUntil: "2026-12-18T12:25:00.000Z",
        usageLimits: {
          checkedAt: nowIso,
          windows: [
            {
              id: "gemini-5h",
              kind: "session",
              label: "Gemini · 5-hour",
              usedPercent: 10,
              windowDurationMins: 300,
            },
            {
              id: "gemini-weekly",
              kind: "weekly",
              label: "Gemini · Weekly",
              usedPercent: 30,
              windowDurationMins: 10080,
            },
          ],
        },
      }),
    ];

    const groups = providers.map((provider) => ({
      providerKey: String(provider.instanceId),
      providerLabel: provider.displayName ?? String(provider.instanceId),
      models: [
        {
          ...modelOption("gemini-3"),
          key: `${provider.instanceId}:gemini-3`,
          providerKey: String(provider.instanceId),
          providerLabel: provider.displayName ?? String(provider.instanceId),
          providerDriver: "antigravity",
          selection: { instanceId: provider.instanceId, model: "gemini-3" },
        },
      ],
    }));

    const agents = groupProviderGroupsByAgent(
      groups,
      { providers } as unknown as ServerConfig,
      now,
    );
    expect(agents).toHaveLength(1);
    const [weeklyHit, lowWeekly, cooldown] = agents[0]!.accounts;

    expect(weeklyHit?.quotaExhausted).toBe(true);
    expect(weeklyHit?.secondaryLabel).toBeNull();
    expect(
      weeklyHit?.quota.windows.map((w) => ({
        tag: w.tag,
        remainingPercent: w.remainingPercent,
        exhausted: w.exhausted,
        low: w.low,
        compactReset: w.compactReset,
      })),
    ).toEqual([
      { tag: "5h", remainingPercent: 100, exhausted: false, low: false, compactReset: null },
      { tag: "7d", remainingPercent: 0, exhausted: true, low: true, compactReset: "↻ 3d 4h" },
    ]);

    expect(lowWeekly?.quotaExhausted).toBe(false);
    expect(
      lowWeekly?.quota.windows.map((w) => ({
        tag: w.tag,
        remainingPercent: w.remainingPercent,
        low: w.low,
      })),
    ).toEqual([
      { tag: "5h", remainingPercent: 79, low: false },
      { tag: "7d", remainingPercent: 3, low: true },
    ]);

    expect(cooldown?.quotaExhausted).toBe(true);
    expect(cooldown?.quota.rateLimited).toBe(true);
    expect(cooldown?.quota.rateLimitedCompactReset).toBe("↻ 25m");
    expect(cooldown?.quota.windows.map((w) => `${w.tag} ${w.remainingPercent}%`)).toEqual([
      "5h 90%",
      "7d 70%",
    ]);
  });

  it("immediately resolves selectable models with remembered options and rejects hidden or unavailable ones", () => {
    const remembered = [{ id: "effort", value: "high" }];
    rememberModelOptions("codex", "gpt-5.4", remembered);
    const active = modelOption("gpt-5.4");
    const hidden = { ...modelOption("gpt-hidden"), isHidden: true };
    const unavailable = { ...modelOption("gpt-down"), isUnavailable: true };
    const groups = [
      { providerKey: "codex", providerLabel: "Codex", models: [active, hidden, unavailable] },
    ];

    expect(
      resolveImmediateModelSelection({
        pressed: active,
        groups,
        restoreSelection: withRememberedModelOptions,
      })?.selection.options,
    ).toEqual(remembered);

    expect(
      resolveImmediateModelSelection({
        pressed: active,
        groups,
      })?.selection.options,
    ).toEqual([]);

    expect(resolveImmediateModelSelection({ pressed: hidden, groups })).toBeNull();
    expect(resolveImmediateModelSelection({ pressed: unavailable, groups })).toBeNull();
  });

  it("filters many accounts by label, email, or key and falls back to default model on account switch", () => {
    const defaultModel = { ...modelOption("gpt-5.4"), isDefault: true };
    const altModel = {
      ...modelOption("gpt-mini"),
      key: "codex-work:gpt-mini",
      providerKey: "codex-work",
      providerLabel: "Work",
      isDefault: true,
      selection: { instanceId: ProviderInstanceId.make("codex-work"), model: "gpt-mini" },
    };
    const agents = groupProviderGroupsByAgent([
      { providerKey: "codex", providerLabel: "Codex", models: [defaultModel] },
      { providerKey: "codex-work", providerLabel: "Work", models: [altModel] },
    ]);
    const accounts = agents[0]!.accounts;

    expect(filterAgentAccounts(accounts, "")).toHaveLength(2);
    expect(filterAgentAccounts(accounts, "work").map((a) => a.providerKey)).toEqual(["codex-work"]);
    expect(filterAgentAccounts(accounts, "nonexistent")).toHaveLength(0);

    // When target account lacks the current model slug, falls back to its default selectable model.
    expect(resolveTargetModelForAccountSwitch(accounts[1]!, defaultModel.selection)?.key).toBe(
      "codex-work:gpt-mini",
    );
  });

  it("splits reasoning select, boolean toggles, and secondary selects for the compact footer bar", () => {
    const split = splitFooterOptionDescriptors([
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
        ],
        currentValue: "high",
      },
      {
        id: "fastMode",
        label: "Fast",
        type: "boolean",
        currentValue: true,
      },
      {
        id: "serviceTier",
        label: "Service Tier",
        type: "select",
        options: [
          { id: "default", label: "Standard" },
          { id: "priority", label: "Priority" },
        ],
        currentValue: "default",
      },
    ]);

    expect(split.reasoningSelect?.id).toBe("effort");
    expect(split.booleanToggles.map((d) => d.id)).toEqual(["fastMode"]);
    expect(split.secondarySelects.map((d) => d.id)).toEqual(["serviceTier"]);
  });

  it("exposes both Gemini and Claude / GPT quota pools for Antigravity and evaluates active pool exhaustion per model", () => {
    const nowIso = "2026-12-20T04:00:00.000Z";
    const now = Date.parse(nowIso);
    const provider: ServerProvider = {
      driver: ProviderDriverKind.make("antigravity"),
      instanceId: ProviderInstanceId.make("antigravity_dual"),
      displayName: "Antigravity - dual@example.com",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "dual@example.com", label: "Google account" },
      checkedAt: nowIso,
      models: [
        { slug: "gemini-4-neon", name: "Gemini Neon", isCustom: false, capabilities: {} },
        { slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: nowIso,
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini · 5-hour",
            usedPercent: 0,
            windowDurationMins: 300,
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini · Weekly",
            usedPercent: 100,
            windowDurationMins: 10080,
            resetsAt: "2026-12-21T04:00:00.000Z",
          },
          {
            id: "claude-5h",
            kind: "session",
            label: "Claude / GPT · 5-hour",
            usedPercent: 20,
            windowDurationMins: 300,
          },
          {
            id: "claude-weekly",
            kind: "weekly",
            label: "Claude / GPT · Weekly",
            usedPercent: 40,
            windowDurationMins: 10080,
          },
        ],
      },
    };

    const groups = [
      {
        providerKey: String(provider.instanceId),
        providerLabel: provider.displayName ?? String(provider.instanceId),
        models: provider.models.map((m) => ({
          ...modelOption(m.slug),
          key: `${provider.instanceId}:${m.slug}`,
          label: m.name,
          providerKey: String(provider.instanceId),
          providerLabel: provider.displayName ?? String(provider.instanceId),
          providerDriver: "antigravity",
          selection: { instanceId: provider.instanceId, model: m.slug },
        })),
      },
    ];

    const geminiActive = groupProviderGroupsByAgent(
      groups,
      { providers: [provider] } as unknown as ServerConfig,
      now,
      { instanceId: provider.instanceId, model: "gemini-4-neon" },
    )[0]!.accounts[0]!;

    expect(geminiActive.quotaExhausted).toBe(true);
    expect(
      geminiActive.quota.pools.map((p) => ({
        pool: p.pool,
        label: p.label,
        active: p.active,
        windows: p.windows.map((w) => `${w.tag} ${w.remainingPercent}%`),
      })),
    ).toEqual([
      { pool: "gemini", label: "Gemini", active: true, windows: ["5h 100%", "7d 0%"] },
      { pool: "3p", label: "Claude / GPT", active: false, windows: ["5h 80%", "7d 60%"] },
    ]);

    const claudeActive = groupProviderGroupsByAgent(
      groups,
      { providers: [provider] } as unknown as ServerConfig,
      now,
      { instanceId: provider.instanceId, model: "claude-sonnet-4-6" },
    )[0]!.accounts[0]!;

    expect(claudeActive.quotaExhausted).toBe(false);
    expect(claudeActive.quota.pools.map((p) => ({ pool: p.pool, active: p.active }))).toEqual([
      { pool: "gemini", active: false },
      { pool: "3p", active: true },
    ]);
  });

  it("resolves mobile composer account badge for multi-account providers and hides it for single-account or relay providers", () => {
    const nowIso = "2026-12-25T12:00:00.000Z";
    const codex2: ServerProvider = {
      instanceId: ProviderInstanceId.make("codex_2"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated", email: "two@icloud.com" },
      checkedAt: nowIso,
      models: [],
      slashCommands: [],
      skills: [],
    };
    const codex4: ServerProvider = {
      instanceId: ProviderInstanceId.make("codex_4"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex 4",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated", email: "sniff_sea8g@icloud.com" },
      checkedAt: nowIso,
      models: [],
      slashCommands: [],
      skills: [],
    };
    const claudeSingle: ServerProvider = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated", email: "solo@example.com" },
      checkedAt: nowIso,
      models: [],
      slashCommands: [],
      skills: [],
    };
    const codexRelay: ServerProvider = {
      instanceId: ProviderInstanceId.make("codex_botvis_official"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - Botvis",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated", endpoint: "https://gateway.botvis.dev" },
      checkedAt: nowIso,
      models: [],
      slashCommands: [],
      skills: [],
    };
    const providers = [codex2, codex4, claudeSingle, codexRelay];

    expect(
      resolveMobileComposerAccountDisplay({
        provider: codex4,
        providers,
        settings: {
          autoSwitchProviderAccounts: true,
          providerInstances: {},
        } as ServerConfig["settings"],
      }),
    ).toEqual({ mode: "auto", accountLabel: "sniff_sea8g@icloud.com" });

    expect(
      resolveMobileComposerAccountDisplay({
        provider: codex2,
        providers,
        settings: {
          autoSwitchProviderAccounts: false,
          providerInstances: {},
        } as ServerConfig["settings"],
      }),
    ).toEqual({ mode: "manual", accountLabel: "two@icloud.com" });

    expect(
      resolveMobileComposerAccountDisplay({
        provider: claudeSingle,
        providers,
        settings: {
          autoSwitchProviderAccounts: true,
          providerInstances: {},
        } as ServerConfig["settings"],
      }),
    ).toBeNull();

    expect(
      resolveMobileComposerAccountDisplay({
        provider: codexRelay,
        providers,
        settings: {
          autoSwitchProviderAccounts: true,
          providerInstances: {},
        } as ServerConfig["settings"],
      }),
    ).toBeNull();
  });

  it("separates Botvis, GetToken, and custom endpoints from native agents and orders tabs like PC", () => {
    const nowIso = "2026-12-25T12:00:00.000Z";
    const codexNative1 = modelOption("gpt-5.4");
    const codexNative2: ModelOption = {
      ...codexNative1,
      key: "codex_2:gpt-5.4",
      providerKey: "codex_2",
      providerLabel: "Codex - second@icloud.com",
      selection: { instanceId: ProviderInstanceId.make("codex_2"), model: "gpt-5.4" },
    };
    const codexBotvis: ModelOption = {
      ...codexNative1,
      key: "codex_botvis_official:gpt-5.4",
      providerKey: "codex_botvis_official",
      providerLabel: "Botvis 官方默认",
      relayProvider: "botvis",
      isCustomEndpoint: true,
      selection: { instanceId: ProviderInstanceId.make("codex_botvis_official"), model: "gpt-5.4" },
    };
    const claudeBotvis: ModelOption = {
      ...codexNative1,
      key: "claudeAgent_botvis_official:claude-sonnet-4-6",
      label: "Claude Sonnet 4.6",
      providerKey: "claudeAgent_botvis_official",
      providerLabel: "Botvis Claude",
      providerDriver: "claudeAgent",
      relayProvider: "botvis",
      isCustomEndpoint: true,
      selection: {
        instanceId: ProviderInstanceId.make("claudeAgent_botvis_official"),
        model: "claude-sonnet-4-6",
      },
    };
    const codexGetToken: ModelOption = {
      ...codexNative1,
      key: "codex_gettoken:deepseek-r1",
      label: "DeepSeek R1",
      providerKey: "codex_gettoken",
      providerLabel: "GetToken",
      relayProvider: "gettoken",
      isCustomEndpoint: true,
      selection: { instanceId: ProviderInstanceId.make("codex_gettoken"), model: "deepseek-r1" },
    };
    const customCodex: ModelOption = {
      ...codexNative1,
      key: "codex_proxy:gpt-5.4",
      providerKey: "codex_proxy",
      providerLabel: "My Proxy",
      isCustomEndpoint: true,
      selection: { instanceId: ProviderInstanceId.make("codex_proxy"), model: "gpt-5.4" },
    };
    const claudeNative: ModelOption = {
      ...codexNative1,
      key: "claudeAgent:claude-opus-4-6",
      label: "Claude Opus 4.6",
      providerKey: "claudeAgent",
      providerLabel: "Claude",
      providerDriver: "claudeAgent",
      selection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-4-6" },
    };

    const config = {
      providers: [
        {
          instanceId: ProviderInstanceId.make("codex"),
          driver: ProviderDriverKind.make("codex"),
          displayName: "Codex",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated", email: "first@icloud.com" },
          checkedAt: nowIso,
          models: [],
          slashCommands: [],
          skills: [],
        },
        {
          instanceId: ProviderInstanceId.make("codex_2"),
          driver: ProviderDriverKind.make("codex"),
          displayName: "Codex - second@icloud.com",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated", email: "second@icloud.com" },
          checkedAt: nowIso,
          models: [],
          slashCommands: [],
          skills: [],
        },
        {
          instanceId: ProviderInstanceId.make("codex_botvis_official"),
          driver: ProviderDriverKind.make("codex"),
          displayName: "Botvis 官方默认",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated", endpoint: "https://tokenapi.youidian.com/v1" },
          checkedAt: nowIso,
          models: [],
          slashCommands: [],
          skills: [],
        },
        {
          instanceId: ProviderInstanceId.make("claudeAgent_botvis_official"),
          driver: ProviderDriverKind.make("claudeAgent"),
          displayName: "Botvis Claude",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated", endpoint: "https://tokenapi.youidian.com" },
          checkedAt: nowIso,
          models: [],
          slashCommands: [],
          skills: [],
        },
        {
          instanceId: ProviderInstanceId.make("codex_gettoken"),
          driver: ProviderDriverKind.make("codex"),
          displayName: "GetToken",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated", endpoint: "https://api.clawto.link/v1" },
          checkedAt: nowIso,
          models: [],
          slashCommands: [],
          skills: [],
        },
        {
          instanceId: ProviderInstanceId.make("codex_proxy"),
          driver: ProviderDriverKind.make("codex"),
          displayName: "My Proxy",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated", endpoint: "https://proxy.example.com/v1" },
          checkedAt: nowIso,
          models: [],
          slashCommands: [],
          skills: [],
        },
        {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          driver: ProviderDriverKind.make("claudeAgent"),
          displayName: "Claude",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated", email: "claude@example.com" },
          checkedAt: nowIso,
          models: [],
          slashCommands: [],
          skills: [],
        },
      ],
      settings: { providerInstances: {} },
    } as unknown as ServerConfig;

    const agents = groupProviderGroupsByAgent(
      [
        { providerKey: "codex_proxy", providerLabel: "My Proxy", models: [customCodex] },
        { providerKey: "codex", providerLabel: "Codex", models: [codexNative1] },
        {
          providerKey: "codex_2",
          providerLabel: "Codex - second@icloud.com",
          models: [codexNative2],
        },
        {
          providerKey: "codex_botvis_official",
          providerLabel: "Botvis 官方默认",
          models: [codexBotvis],
        },
        {
          providerKey: "claudeAgent_botvis_official",
          providerLabel: "Botvis Claude",
          models: [claudeBotvis],
        },
        { providerKey: "claudeAgent", providerLabel: "Claude", models: [claudeNative] },
        { providerKey: "codex_gettoken", providerLabel: "GetToken", models: [codexGetToken] },
      ],
      config,
    );

    expect(
      agents.map((agent) => ({
        key: agent.key,
        label: agent.label,
        relayKind: agent.relayKind,
        isCustomEndpointGroup: agent.isCustomEndpointGroup,
        accounts: agent.accounts.map((a) => a.providerKey),
      })),
    ).toEqual([
      {
        key: "relay:botvis",
        label: "Botvis",
        relayKind: "botvis",
        isCustomEndpointGroup: undefined,
        accounts: ["codex_botvis_official", "claudeAgent_botvis_official"],
      },
      {
        key: "relay:gettoken",
        label: "GetToken",
        relayKind: "gettoken",
        isCustomEndpointGroup: undefined,
        accounts: ["codex_gettoken"],
      },
      {
        key: "driver:codex",
        label: "Codex",
        relayKind: undefined,
        isCustomEndpointGroup: undefined,
        accounts: ["codex", "codex_2"],
      },
      {
        key: "driver:claudeAgent",
        label: "Claude",
        relayKind: undefined,
        isCustomEndpointGroup: undefined,
        accounts: ["claudeAgent"],
      },
      {
        key: "instance:codex_proxy",
        label: "My Proxy",
        relayKind: undefined,
        isCustomEndpointGroup: true,
        accounts: ["codex_proxy"],
      },
    ]);

    expect(agentSupportsAutoSwitch(agents[0]!)).toBe(false);
    expect(agentSupportsAutoSwitch(agents[1]!)).toBe(false);
    expect(agentSupportsAutoSwitch(agents[2]!)).toBe(true);
    expect(agentSupportsAutoSwitch(agents[4]!)).toBe(false);

    expect(
      formatMobileModelSourceLabel({
        option: claudeBotvis,
        agentGroups: agents,
        config,
      }),
    ).toBe("Botvis · Claude");
    expect(
      formatMobileModelSourceLabel({
        option: codexNative2,
        agentGroups: agents,
        config,
      }),
    ).toBe("Codex · second@icloud.com");
  });

  it("deduplicates relay models by preferred execution driver, groups GetToken channels, and filters model families", () => {
    const claudeViaCodex: ModelOption = {
      ...modelOption("claude-sonnet-4-6"),
      key: "codex_botvis:claude-sonnet-4-6",
      label: "Claude Sonnet 4.6",
      providerKey: "codex_botvis",
      providerLabel: "Botvis",
      providerDriver: "codex",
      relayProvider: "botvis",
      rateMultiplier: 1.5,
      selection: {
        instanceId: ProviderInstanceId.make("codex_botvis"),
        model: "claude-sonnet-4-6",
      },
    };
    const claudeViaClaude: ModelOption = {
      ...claudeViaCodex,
      key: "claudeAgent_botvis:claude-sonnet-4-6",
      providerKey: "claudeAgent_botvis",
      providerDriver: "claudeAgent",
      rateMultiplier: undefined,
      selection: {
        instanceId: ProviderInstanceId.make("claudeAgent_botvis"),
        model: "claude-sonnet-4-6",
      },
    };
    const gptViaClaude: ModelOption = {
      ...modelOption("gpt-5.4"),
      key: "claudeAgent_botvis:gpt-5.4",
      label: "GPT-5.4",
      providerKey: "claudeAgent_botvis",
      providerLabel: "Botvis",
      providerDriver: "claudeAgent",
      relayProvider: "botvis",
      selection: { instanceId: ProviderInstanceId.make("claudeAgent_botvis"), model: "gpt-5.4" },
    };
    const gptViaCodex: ModelOption = {
      ...gptViaClaude,
      key: "codex_botvis:gpt-5.4",
      providerKey: "codex_botvis",
      providerDriver: "codex",
      rateMultiplier: 0.4,
      selection: { instanceId: ProviderInstanceId.make("codex_botvis"), model: "gpt-5.4" },
    };

    const [botvisAgent] = groupProviderGroupsByAgent([
      {
        providerKey: "codex_botvis",
        providerLabel: "Botvis",
        relayProvider: "botvis",
        models: [claudeViaCodex, gptViaCodex],
      },
      {
        providerKey: "claudeAgent_botvis",
        providerLabel: "Botvis",
        relayProvider: "botvis",
        models: [claudeViaClaude, gptViaClaude],
      },
    ]);

    const { models } = buildRelayCatalogModels({
      agent: botvisAgent!,
      activeModelSelection: null,
    });
    expect(
      models.map((m) => ({
        slug: m.selection.model,
        driver: m.providerDriver,
        rateMultiplier: m.rateMultiplier,
      })),
    ).toEqual([
      { slug: "claude-sonnet-4-6", driver: "claudeAgent", rateMultiplier: 1.5 },
      { slug: "gpt-5.4", driver: "codex", rateMultiplier: 0.4 },
    ]);

    const familyCounts = buildModelFamilyCounts(models);
    expect([...familyCounts.entries()]).toEqual([
      ["anthropic", 1],
      ["openai", 1],
    ]);
    expect(filterModelsByFamily(models, "anthropic").map((m) => m.selection.model)).toEqual([
      "claude-sonnet-4-6",
    ]);

    const gtDefault: ModelOption = {
      ...modelOption("gpt-5.4"),
      key: "codex_gettoken:gpt-5.4",
      label: "GPT-5.4",
      providerKey: "codex_gettoken",
      providerLabel: "GetToken",
      providerDriver: "codex",
      relayProvider: "gettoken",
      channelBaseModel: "gpt-5.4",
      channelRouteKey: "std",
      channelLabel: "Standard",
      selection: { instanceId: ProviderInstanceId.make("codex_gettoken"), model: "gpt-5.4" },
    };
    const gtFast: ModelOption = {
      ...gtDefault,
      key: "codex_gettoken:fast/gpt-5.4",
      label: "GPT-5.4 · Fast",
      channelRouteKey: "fast",
      channelLabel: "Fast",
      selection: { instanceId: ProviderInstanceId.make("codex_gettoken"), model: "fast/gpt-5.4" },
    };
    const [getTokenAgent] = groupProviderGroupsByAgent([
      {
        providerKey: "codex_gettoken",
        providerLabel: "GetToken",
        relayProvider: "gettoken",
        models: [gtFast, gtDefault],
      },
    ]);
    const gtCatalog = buildRelayCatalogModels({
      agent: getTokenAgent!,
      activeModelSelection: null,
    });
    expect(gtCatalog.models.map((m) => m.selection.model)).toEqual(["gpt-5.4"]);
    expect(gtCatalog.channelsByBaseModel.get("gpt-5.4")?.map((m) => m.channelLabel)).toEqual([
      "Standard",
      "Fast",
    ]);

    // Single-backend GetToken preserves multi-vendor families just like Botvis.
    const gtClaudeOnlyBackendGpt: ModelOption = {
      ...modelOption("gpt-6.3-astra"),
      key: "claudeAgent:gpt-6.3-astra",
      label: "GPT-6.3-Astra",
      providerKey: "claudeAgent",
      providerLabel: "GetToken",
      providerDriver: "claudeAgent",
      relayProvider: "gettoken",
      channelRouteKey: "default",
      channelLabel: "特惠渠道",
      isDefaultChannel: true,
      selection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "gpt-6.3-astra" },
    };
    const gtClaudeOnlyBackendClaude: ModelOption = {
      ...modelOption("claude-opus-5-5"),
      key: "claudeAgent:claude-opus-5-5",
      label: "Claude Opus 5.5",
      providerKey: "claudeAgent",
      providerLabel: "GetToken",
      providerDriver: "claudeAgent",
      relayProvider: "gettoken",
      channelRouteKey: "claude-stable",
      channelLabel: "稳定渠道",
      isDefaultChannel: true,
      selection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" },
    };
    const [singleBackendGetTokenAgent] = groupProviderGroupsByAgent([
      {
        providerKey: "claudeAgent",
        providerLabel: "GetToken",
        relayProvider: "gettoken",
        models: [gtClaudeOnlyBackendClaude, gtClaudeOnlyBackendGpt],
      },
    ]);
    const singleGtCatalog = buildRelayCatalogModels({
      agent: singleBackendGetTokenAgent!,
      activeModelSelection: null,
    });
    expect(singleGtCatalog.models.map((m) => m.selection.model)).toEqual([
      "claude-opus-5-5",
      "gpt-6.3-astra",
    ]);
    expect([...buildModelFamilyCounts(singleGtCatalog.models).entries()]).toEqual([
      ["anthropic", 1],
      ["openai", 1],
    ]);
  });

  it("drops stale wrong-driver Botvis aliases and collapses duplicate display labels", () => {
    const deepseekCodex: ModelOption = {
      ...modelOption("deepseek-v4.1-flash"),
      key: "codex_botvis_official:deepseek-v4.1-flash",
      label: "DeepSeek-V4.1-Flash（编码主力·峰谷）",
      providerKey: "codex_botvis_official",
      providerLabel: "Botvis",
      providerDriver: "codex",
      relayProvider: "botvis",
      vendor: "deepseek",
      rateMultiplier: 0.02,
      selection: {
        instanceId: ProviderInstanceId.make("codex_botvis_official"),
        model: "deepseek-v4.1-flash",
      },
    };
    const deepseekClaudeAlias1: ModelOption = {
      ...deepseekCodex,
      key: "claudeAgent_botvis_official:deepseek-v4.1-flash-1214",
      providerKey: "claudeAgent_botvis_official",
      providerDriver: "claudeAgent",
      selection: {
        instanceId: ProviderInstanceId.make("claudeAgent_botvis_official"),
        model: "deepseek-v4.1-flash-1214",
      },
    };
    const deepseekClaudeAlias2: ModelOption = {
      ...deepseekCodex,
      key: "claudeAgent_botvis_official:deepseek/deepseek-flash",
      providerKey: "claudeAgent_botvis_official",
      providerDriver: "claudeAgent",
      selection: {
        instanceId: ProviderInstanceId.make("claudeAgent_botvis_official"),
        model: "deepseek/deepseek-flash",
      },
    };
    const claudeModel: ModelOption = {
      ...modelOption("claude-opus-5-5"),
      key: "claudeAgent_botvis_official:claude-opus-5-5",
      label: "Claude Opus 5.5",
      providerKey: "claudeAgent_botvis_official",
      providerLabel: "Botvis",
      providerDriver: "claudeAgent",
      relayProvider: "botvis",
      vendor: "anthropic",
      selection: {
        instanceId: ProviderInstanceId.make("claudeAgent_botvis_official"),
        model: "claude-opus-5-5",
      },
    };

    const [botvisAgent] = groupProviderGroupsByAgent([
      {
        providerKey: "codex_botvis_official",
        providerLabel: "Botvis",
        relayProvider: "botvis",
        models: [deepseekCodex],
      },
      {
        providerKey: "claudeAgent_botvis_official",
        providerLabel: "Botvis",
        relayProvider: "botvis",
        models: [claudeModel, deepseekClaudeAlias1, deepseekClaudeAlias2],
      },
    ]);

    const { models } = buildRelayCatalogModels({
      agent: botvisAgent!,
      activeModelSelection: null,
    });
    expect(models.map((m) => `${m.providerDriver}:${m.selection.model}`)).toEqual([
      "codex:deepseek-v4.1-flash",
      "claudeAgent:claude-opus-5-5",
    ]);
  });
});
