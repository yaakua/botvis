import { describe, expect, it } from "vite-plus/test";
import {
  BOTVIS_BRAND_AVATAR,
  encodeBotAvatar,
  isBotvisBrandAvatar,
  resolveBotAppearance,
} from "./botAvatar.ts";
import {
  driverKindToBotvisProvider,
  pickFirstValidModelWithQuota,
  resolveBotChatModelSelection,
  resolveGlobalDefaultAgentModel,
} from "./defaultAgentModel.ts";

describe("botAvatar", () => {
  it("encodes and decodes shape:color avatar strings", () => {
    const encoded = encodeBotAvatar("star", "teal");
    expect(encoded).toBe("star:teal");
    expect(resolveBotAppearance(encoded, "bot-123")).toEqual({
      shape: "star",
      color: "teal",
      accessory: "none",
    });
  });

  it("falls back deterministically for legacy avatars", () => {
    expect(resolveBotAppearance("bot", "bot-default")).toEqual({
      shape: "circle",
      color: "gray",
      accessory: "none",
    });
    const first = resolveBotAppearance(null, "bot-alpha");
    const second = resolveBotAppearance(undefined, "bot-alpha");
    expect(first).toEqual(second);
  });

  it("uses the Botvis brand avatar for bot-default unless explicitly customized", () => {
    expect(isBotvisBrandAvatar("sparkles", "bot-default")).toBe(true);
    expect(isBotvisBrandAvatar(null, "bot-default")).toBe(true);
    expect(isBotvisBrandAvatar(BOTVIS_BRAND_AVATAR, "bot-default")).toBe(true);
    expect(isBotvisBrandAvatar(BOTVIS_BRAND_AVATAR, "bot-custom")).toBe(true);
    expect(isBotvisBrandAvatar("star:teal", "bot-default")).toBe(false);
    expect(isBotvisBrandAvatar("sparkles", "bot-alpha")).toBe(false);
  });
});

describe("defaultAgentModel", () => {
  it("maps claudeAgent to claude provider id", () => {
    expect(driverKindToBotvisProvider("claudeAgent")).toBe("claude");
    expect(driverKindToBotvisProvider("codex")).toBe("codex");
  });

  it("resolves global defaultModelSelection when present", () => {
    const resolved = resolveGlobalDefaultAgentModel(
      { instanceId: "claude-1" as never, model: "claude-opus-4-6" },
      [
        {
          instanceId: "claude-1" as never,
          driverKind: "claudeAgent" as never,
          enabled: true,
          models: [{ slug: "claude-opus-4-6" }],
        } as never,
      ],
    );
    expect(resolved).toEqual({
      provider: "claude",
      model: "claude-opus-4-6",
      instanceId: "claude-1",
    });
  });

  it("falls back to default claude model when no selection or providers exist", () => {
    expect(resolveGlobalDefaultAgentModel(null, [])).toEqual({
      provider: "claude",
      model: "claude-sonnet-4-5",
      instanceId: null,
    });
  });

  it("picks the first healthy provider and model with remaining quota", () => {
    const now = Date.parse("2026-12-05T12:00:00Z");
    const makeEntry = (opts: {
      instanceId: string;
      driverKind: string;
      models: Array<{ slug: string }>;
      healthy?: boolean;
      usedPercent?: number;
      modelIds?: string[];
    }) =>
      ({
        instanceId: opts.instanceId,
        driverKind: opts.driverKind,
        enabled: true,
        installed: opts.healthy ?? true,
        isAvailable: opts.healthy ?? true,
        status: (opts.healthy ?? true) ? "ready" : "error",
        models: opts.models,
        snapshot: {
          auth: { status: (opts.healthy ?? true) ? "authenticated" : "unauthenticated" },
          ...(opts.usedPercent !== undefined
            ? {
                usageLimits: {
                  windows: [
                    {
                      kind: "session",
                      label: "5h",
                      usedPercent: opts.usedPercent,
                      resetsAt: "2026-12-05T17:00:00Z",
                      ...(opts.modelIds ? { modelIds: opts.modelIds } : {}),
                    },
                  ],
                },
              }
            : {}),
        },
      }) as never;

    const exhaustedClaude = makeEntry({
      instanceId: "claudeAgent",
      driverKind: "claudeAgent",
      models: [{ slug: "claude-opus-5-5" }],
      usedPercent: 100,
    });
    const unhealthyCodex = makeEntry({
      instanceId: "codex",
      driverKind: "codex",
      models: [{ slug: "gpt-5.4" }],
      healthy: false,
    });
    const healthyAntigravity = makeEntry({
      instanceId: "antigravity",
      driverKind: "antigravity",
      models: [{ slug: "gemini-4-neon" }, { slug: "gemini-4-pro" }],
      usedPercent: 25,
    });

    const picked = pickFirstValidModelWithQuota(
      [exhaustedClaude, unhealthyCodex, healthyAntigravity],
      now,
    );
    expect(picked?.entry.instanceId).toBe("antigravity");
    expect(picked?.model).toBe("gemini-4-neon");

    // Also verifies resolveGlobalDefaultAgentModel uses the same quota-aware fallback
    expect(
      resolveGlobalDefaultAgentModel(
        null,
        [exhaustedClaude, unhealthyCodex, healthyAntigravity],
        now,
      ),
    ).toEqual({
      provider: "antigravity",
      model: "gemini-4-neon",
      instanceId: "antigravity",
    });
  });

  it("resolves Bot chat model in priority order: lastSelected -> botDefault -> systemDefault -> first valid with quota", () => {
    const now = Date.parse("2026-12-05T12:00:00Z");
    const makeEntry = (opts: {
      instanceId: string;
      driverKind: string;
      models: Array<{ slug: string }>;
      usedPercent?: number;
    }) =>
      ({
        instanceId: opts.instanceId,
        driverKind: opts.driverKind,
        enabled: true,
        installed: true,
        isAvailable: true,
        status: "ready",
        models: opts.models,
        snapshot: {
          auth: { status: "authenticated" },
          ...(opts.usedPercent !== undefined
            ? {
                usageLimits: {
                  windows: [
                    {
                      kind: "session",
                      label: "5h",
                      usedPercent: opts.usedPercent,
                      resetsAt: "2026-12-05T17:00:00Z",
                    },
                  ],
                },
              }
            : {}),
        },
      }) as never;

    const claudeExhausted = makeEntry({
      instanceId: "claudeAgent",
      driverKind: "claudeAgent",
      models: [{ slug: "claude-opus-5-5" }],
      usedPercent: 100,
    });
    const codexOk = makeEntry({
      instanceId: "codex",
      driverKind: "codex",
      models: [{ slug: "gpt-5.4" }],
      usedPercent: 10,
    });
    const antigravityOk = makeEntry({
      instanceId: "antigravity",
      driverKind: "antigravity",
      models: [{ slug: "gemini-4-neon" }],
      usedPercent: 20,
    });
    const entries = [claudeExhausted, codexOk, antigravityOk];

    // 1. Last selected wins when healthy & has quota
    const fromLast = resolveBotChatModelSelection({
      entries,
      lastSelected: { instanceId: "antigravity", model: "gemini-4-neon" },
      botDefault: { provider: "codex", model: "gpt-5.4" },
      systemDefaultSelection: { instanceId: "codex", model: "gpt-5.4" },
      now,
    });
    expect(fromLast.entry?.instanceId).toBe("antigravity");
    expect(fromLast.model).toBe("gemini-4-neon");
    expect(fromLast.source).toBe("lastSelected");
    expect(fromLast.hasValidModel).toBe(true);

    // 2. Falls back to Bot default when no lastSelected
    const fromBot = resolveBotChatModelSelection({
      entries,
      lastSelected: null,
      botDefault: { provider: "codex", model: "gpt-5.4" },
      systemDefaultSelection: { instanceId: "antigravity", model: "gemini-4-neon" },
      now,
    });
    expect(fromBot.entry?.instanceId).toBe("codex");
    expect(fromBot.model).toBe("gpt-5.4");
    expect(fromBot.source).toBe("botDefault");
    expect(fromBot.hasValidModel).toBe(true);

    // 3. Skips exhausted Bot default and uses system default
    const fromSystem = resolveBotChatModelSelection({
      entries,
      lastSelected: null,
      botDefault: { provider: "claude", model: "claude-opus-5-5" },
      systemDefaultSelection: { instanceId: "antigravity", model: "gemini-4-neon" },
      now,
    });
    expect(fromSystem.entry?.instanceId).toBe("antigravity");
    expect(fromSystem.model).toBe("gemini-4-neon");
    expect(fromSystem.source).toBe("systemDefault");
    expect(fromSystem.hasValidModel).toBe(true);

    // 4. Skips exhausted Bot default & unset system default -> first valid with quota
    const fromAuto = resolveBotChatModelSelection({
      entries,
      lastSelected: null,
      botDefault: { provider: "claude", model: "claude-opus-5-5" },
      systemDefaultSelection: null,
      now,
    });
    expect(fromAuto.entry?.instanceId).toBe("codex");
    expect(fromAuto.model).toBe("gpt-5.4");
    expect(fromAuto.source).toBe("systemAuto");
    expect(fromAuto.hasValidModel).toBe(true);

    // 5. Reports hasValidModel=false when no healthy non-exhausted provider exists
    const noValid = resolveBotChatModelSelection({
      entries: [claudeExhausted],
      lastSelected: null,
      botDefault: { provider: "claude", model: "claude-opus-5-5" },
      systemDefaultSelection: null,
      now,
    });
    expect(noValid.source).toBe("fallback");
    expect(noValid.hasValidModel).toBe(false);

    const noProviders = resolveBotChatModelSelection({
      entries: [],
      lastSelected: null,
      botDefault: null,
      systemDefaultSelection: null,
      now,
    });
    expect(noProviders.source).toBe("fallback");
    expect(noProviders.hasValidModel).toBe(false);
  });
});
