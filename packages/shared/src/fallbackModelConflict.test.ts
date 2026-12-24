import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  checkPrimaryFallbackConflict,
  resolvePrimaryThenFallbackScheduleSelection,
  resolveScheduleFallbackRetrySelection,
} from "./fallbackModelConflict.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";

function makeProvider(
  instanceId: string,
  driver: string,
  models: ReadonlyArray<{
    slug: string;
    name: string;
    isDefault?: boolean;
    aliases?: ReadonlyArray<string>;
  }>,
  overrides?: Partial<ServerProvider>,
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    displayName: instanceId,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    models: models.map((m) => ({
      slug: m.slug,
      name: m.name,
      isCustom: false,
      isDefault: m.isDefault ?? false,
      ...(m.aliases ? { aliases: m.aliases } : {}),
      capabilities: null,
    })),
    ...overrides,
  } as unknown as ServerProvider;
}

describe("fallbackModelConflict", () => {
  const codexA = makeProvider("codex_a", "codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]);
  const codexB = makeProvider("codex_b", "codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]);
  const claude = makeProvider("claudeAgent", "claudeAgent", [
    { slug: "claude-opus-4-6", name: "Claude Opus 4.6" },
  ]);
  const openaiA = makeProvider("openai_a", "openaiCompatible", [{ slug: "m1", name: "M1" }]);
  const openaiB = makeProvider("openai_b", "openaiCompatible", [{ slug: "m2", name: "M2" }]);
  const providers = [codexA, codexB, claude, openaiA, openaiB];

  it("enforces primary/fallback conflict rules across providers and account modes", () => {
    // Different drivers never conflict, even when both use auto-switch.
    expect(
      checkPrimaryFallbackConflict({
        primary: { selection: { instanceId: codexA.instanceId }, accountMode: "auto" },
        fallback: { selection: { instanceId: claude.instanceId }, accountMode: "auto" },
        providers,
      }),
    ).toBeNull();

    // Same driver with both auto-switch conflicts.
    expect(
      checkPrimaryFallbackConflict({
        primary: { selection: { instanceId: codexA.instanceId }, accountMode: "auto" },
        fallback: { selection: { instanceId: codexB.instanceId }, accountMode: "auto" },
        providers,
      }),
    ).toBe("same_driver_both_auto");

    // Same driver with one auto and one manual conflicts because auto already covers all accounts.
    expect(
      checkPrimaryFallbackConflict({
        primary: { selection: { instanceId: codexA.instanceId }, accountMode: "auto" },
        fallback: { selection: { instanceId: codexB.instanceId }, accountMode: "manual" },
        providers,
      }),
    ).toBe("same_driver_auto_covers_manual");
    expect(
      checkPrimaryFallbackConflict({
        primary: { selection: { instanceId: codexA.instanceId }, accountMode: "manual" },
        fallback: { selection: { instanceId: codexB.instanceId }, accountMode: "auto" },
        providers,
      }),
    ).toBe("same_driver_auto_covers_manual");

    // Same driver with both manual: same account conflicts, different accounts are allowed.
    expect(
      checkPrimaryFallbackConflict({
        primary: { selection: { instanceId: codexA.instanceId }, accountMode: "manual" },
        fallback: { selection: { instanceId: codexA.instanceId }, accountMode: "manual" },
        providers,
      }),
    ).toBe("same_account");
    expect(
      checkPrimaryFallbackConflict({
        primary: { selection: { instanceId: codexA.instanceId }, accountMode: "manual" },
        fallback: { selection: { instanceId: codexB.instanceId }, accountMode: "manual" },
        providers,
      }),
    ).toBeNull();

    // Non-auto-switchable drivers treat distinct instances as independent accounts.
    expect(
      checkPrimaryFallbackConflict({
        primary: { selection: { instanceId: openaiA.instanceId }, accountMode: "auto" },
        fallback: { selection: { instanceId: openaiB.instanceId }, accountMode: "auto" },
        providers,
      }),
    ).toBeNull();
    expect(
      checkPrimaryFallbackConflict({
        primary: { selection: { instanceId: openaiA.instanceId }, accountMode: "auto" },
        fallback: { selection: { instanceId: openaiA.instanceId }, accountMode: "auto" },
        providers,
      }),
    ).toBe("same_account");

    // Botvis/GetToken relays and custom endpoints do not overlap with native driver auto-switch.
    const codexBotvis = makeProvider("codex_botvis", "codex", [
      { slug: "gpt-5.4", name: "GPT-5.4" },
    ]);
    expect(
      checkPrimaryFallbackConflict({
        primary: { selection: { instanceId: codexA.instanceId }, accountMode: "auto" },
        fallback: { selection: { instanceId: codexBotvis.instanceId }, accountMode: "manual" },
        providers: [...providers, codexBotvis],
      }),
    ).toBeNull();
    expect(
      checkPrimaryFallbackConflict({
        primary: { selection: { instanceId: codexBotvis.instanceId }, accountMode: "manual" },
        fallback: { selection: { instanceId: codexBotvis.instanceId }, accountMode: "manual" },
        providers: [...providers, codexBotvis],
      }),
    ).toBe("same_account");
  });

  it("prevents persisting conflicting primary/fallback pairs via applyServerSettingsPatch", () => {
    const base = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      providerInstances: {
        [codexA.instanceId]: { driver: ProviderDriverKind.make("codex"), config: {} },
        [codexB.instanceId]: { driver: ProviderDriverKind.make("codex"), config: {} },
        [claude.instanceId]: { driver: ProviderDriverKind.make("claudeAgent"), config: {} },
      },
      defaultModelSelection: { instanceId: codexA.instanceId, model: "gpt-5.4" },
      defaultModelAccountMode: "auto",
      fallbackModelSelection: { instanceId: claude.instanceId, model: "claude-opus-4-6" },
      fallbackModelAccountMode: "auto",
    });
    expect(base.fallbackModelSelection).toEqual({
      instanceId: claude.instanceId,
      model: "claude-opus-4-6",
    });

    // Attempting to set a conflicting fallback (same driver, both auto) keeps the previous fallback.
    const rejectedFallback = applyServerSettingsPatch(base, {
      fallbackModelSelection: { instanceId: codexB.instanceId, model: "gpt-5.4" },
      fallbackModelAccountMode: "auto",
    });
    expect(rejectedFallback.fallbackModelSelection).toEqual(base.fallbackModelSelection);

    // Changing primary into a conflict with the existing fallback clears the fallback.
    const clearedFallback = applyServerSettingsPatch(base, {
      defaultModelSelection: { instanceId: claude.instanceId, model: "claude-opus-4-6" },
      defaultModelAccountMode: "auto",
    });
    expect(clearedFallback.fallbackModelSelection).toBeNull();

    // Same driver with two distinct manual accounts is accepted.
    const manualDistinct = applyServerSettingsPatch(base, {
      defaultModelSelection: { instanceId: codexA.instanceId, model: "gpt-5.4" },
      defaultModelAccountMode: "manual",
      fallbackModelSelection: { instanceId: codexB.instanceId, model: "gpt-5.4" },
      fallbackModelAccountMode: "manual",
    });
    expect(manualDistinct.fallbackModelSelection).toEqual({
      instanceId: codexB.instanceId,
      model: "gpt-5.4",
    });
    expect(manualDistinct.defaultModelAccountMode).toBe("manual");
    expect(manualDistinct.fallbackModelAccountMode).toBe("manual");
  });

  it.each([
    ["gemini-4-neon", "claude-opus-5-5"],
    ["claude-opus-5-5", "orchestrator-neon"],
  ])("allows %s to fall back to %s on the same Antigravity account", (model, other) => {
    const instanceId = ProviderInstanceId.make("antigravity_work");
    const primary = { instanceId, model };
    const fallback = { instanceId, model: other };
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      providerInstances: { [instanceId]: { driver: ProviderDriverKind.make("antigravity") } },
      defaultModelSelection: primary,
      defaultModelAccountMode: "auto",
      fallbackModelSelection: fallback,
      fallbackModelAccountMode: "auto",
    });
    expect(settings.fallbackModelSelection).toEqual(fallback);
    expect(
      applyServerSettingsPatch(settings, { fallbackModelAccountMode: "manual" })
        .fallbackModelSelection,
    ).toEqual(fallback);
    const samePool = model.startsWith("claude") ? "gpt-5" : "gemini-4-carbon";
    expect(
      applyServerSettingsPatch(settings, {
        fallbackModelSelection: { instanceId, model: samePool },
      }).fallbackModelSelection,
    ).toEqual(fallback);
    expect(
      applyServerSettingsPatch(settings, { defaultModelSelection: fallback })
        .fallbackModelSelection,
    ).toBeNull();
  });

  it("resolves primary with account mode and falls back pre-dispatch and on retry", () => {
    const nowMs = Date.parse("2026-12-19T02:00:00.000Z");
    const providerInstances = {
      [codexA.instanceId]: { driver: ProviderDriverKind.make("codex"), config: {} },
      [codexB.instanceId]: { driver: ProviderDriverKind.make("codex"), config: {} },
      [claude.instanceId]: { driver: ProviderDriverKind.make("claudeAgent"), config: {} },
    };
    const exhaustedCodexA = makeProvider(
      "codex_a",
      "codex",
      [{ slug: "gpt-5.4", name: "GPT-5.4" }],
      {
        usageLimits: {
          checkedAt: "2026-12-19T01:55:00.000Z",
          windows: [{ id: "primary", kind: "session", label: "5h", usedPercent: 100 }],
        },
      },
    );
    const exhaustedCodexB = makeProvider(
      "codex_b",
      "codex",
      [{ slug: "gpt-5.4", name: "GPT-5.4" }],
      {
        usageLimits: {
          checkedAt: "2026-12-19T01:55:00.000Z",
          windows: [{ id: "primary", kind: "session", label: "5h", usedPercent: 100 }],
        },
      },
    );

    // Manual primary (exhausted codexA) falls back immediately to manual secondary (codexB).
    const manualFallback = resolvePrimaryThenFallbackScheduleSelection({
      primarySelection: { instanceId: codexA.instanceId, model: "gpt-5.4" },
      primaryAccountMode: "manual",
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances,
        fallbackModelSelection: { instanceId: codexB.instanceId, model: "gpt-5.4" },
        fallbackModelAccountMode: "manual",
      },
      providers: [exhaustedCodexA, codexB, claude],
      nowMs,
    });
    expect(manualFallback?.tier).toBe("fallback");
    expect(manualFallback?.selection.instanceId).toBe(codexB.instanceId);

    // Auto primary rotates to sibling codexB before needing fallback claude.
    const autoPrimarySibling = resolvePrimaryThenFallbackScheduleSelection({
      primarySelection: { instanceId: codexA.instanceId, model: "gpt-5.4" },
      primaryAccountMode: "auto",
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances,
        fallbackModelSelection: { instanceId: claude.instanceId, model: "claude-opus-4-6" },
        fallbackModelAccountMode: "auto",
      },
      providers: [exhaustedCodexA, codexB, claude],
      nowMs,
    });
    expect(autoPrimarySibling?.tier).toBe("primary");
    expect(autoPrimarySibling?.selection.instanceId).toBe(codexB.instanceId);

    // When all accounts of auto primary are exhausted, falls back to secondary claude.
    const autoFallback = resolvePrimaryThenFallbackScheduleSelection({
      primarySelection: { instanceId: codexA.instanceId, model: "gpt-5.4" },
      primaryAccountMode: "auto",
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances,
        fallbackModelSelection: { instanceId: claude.instanceId, model: "claude-opus-4-6" },
        fallbackModelAccountMode: "auto",
      },
      providers: [exhaustedCodexA, exhaustedCodexB, claude],
      nowMs,
    });
    expect(autoFallback?.tier).toBe("fallback");
    expect(autoFallback?.selection.instanceId).toBe(claude.instanceId);

    const agy = makeProvider("antigravity", "antigravity", [
      { slug: "gemini-4-neon", name: "Gemini", isDefault: true, aliases: ["antigravity-default"] },
      { slug: "claude-opus-5-5", name: "Claude" },
    ]);
    expect(
      checkPrimaryFallbackConflict({
        primary: {
          selection: { instanceId: agy.instanceId, model: "antigravity-default" },
          accountMode: "auto",
        },
        fallback: {
          selection: { instanceId: agy.instanceId, model: "claude-opus-5-5" },
          accountMode: "auto",
        },
        providers: [agy],
      }),
    ).toBeNull();
    const primary = { instanceId: agy.instanceId, model: "gemini-4-neon" };
    const fallback = { instanceId: agy.instanceId, model: "claude-opus-5-5" };
    const retryInput = {
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        defaultModelSelection: primary,
        fallbackModelSelection: fallback,
      },
      providers: [agy],
      nowMs,
      excludedInstanceIds: new Set([agy.instanceId]),
    };
    expect(
      resolveScheduleFallbackRetrySelection({ ...retryInput, failedModel: primary.model })
        ?.selection,
    ).toEqual(fallback);
    expect(
      resolvePrimaryThenFallbackScheduleSelection({
        ...retryInput,
        primarySelection: primary,
        primaryAccountMode: "auto",
      }),
    ).toMatchObject({ tier: "fallback", selection: fallback });
    expect(
      resolveScheduleFallbackRetrySelection({ ...retryInput, failedModel: fallback.model }),
    ).toBeNull();
    expect(
      resolveScheduleFallbackRetrySelection({
        ...retryInput,
        providers: [{ ...agy, models: agy.models.slice(0, 1) }],
        failedModel: primary.model,
      }),
    ).toBeNull();

    // Retry resolution skips already-tried instanceIds.
    const retry = resolveScheduleFallbackRetrySelection({
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances,
        fallbackModelSelection: { instanceId: claude.instanceId, model: "claude-opus-4-6" },
        fallbackModelAccountMode: "auto",
      },
      providers: [codexA, claude],
      nowMs,
      excludedInstanceIds: new Set([codexA.instanceId]),
    });
    expect(retry?.selection).toEqual({
      instanceId: claude.instanceId,
      model: "claude-opus-4-6",
    });
  });
});
