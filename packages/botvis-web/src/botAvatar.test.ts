import { describe, expect, it } from "vite-plus/test";
import {
  BOTVIS_BRAND_AVATAR,
  encodeBotAvatar,
  getCustomBotAvatarMimeType,
  isBotvisBrandAvatar,
  isCustomBotAvatar,
  resolveBotAppearance,
} from "./botAvatar.ts";
import {
  buildBotAvatarPrompts,
  hashAvatarKey,
  isAnimatedPngBuffer,
  isAnimatedWebpBuffer,
  isGifBuffer,
  processCustomBotAvatarSvgText,
  validateSvgMarkup,
} from "./customBotAvatar.ts";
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

  it("recognizes valid custom image data URLs and rejects unsafe or non-image strings", () => {
    const pngDataUrl = "data:image/png;base64,iVBORw0KGgo=";
    const gifDataUrl =
      "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    const svgDataUrl = "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=";

    expect(isCustomBotAvatar(pngDataUrl)).toBe(true);
    expect(isCustomBotAvatar(gifDataUrl)).toBe(true);
    expect(isCustomBotAvatar(svgDataUrl)).toBe(true);
    expect(getCustomBotAvatarMimeType(gifDataUrl)).toBe("image/gif");
    expect(getCustomBotAvatarMimeType(svgDataUrl)).toBe("image/svg+xml");

    expect(isCustomBotAvatar("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);
    expect(isCustomBotAvatar("https://example.com/icon.png")).toBe(false);
    expect(isCustomBotAvatar("star:teal")).toBe(false);
    expect(isBotvisBrandAvatar(pngDataUrl, "bot-default")).toBe(false);

    // Switching from a custom avatar falls back deterministically for built-in picker defaults.
    expect(resolveBotAppearance(pngDataUrl, "bot-alpha")).toEqual(
      resolveBotAppearance(null, "bot-alpha"),
    );
  });

  it("detects animated GIF, APNG, and animated WebP binary headers", () => {
    const gifHeader = new TextEncoder().encode("GIF89a\x01\x00\x01\x00");
    expect(isGifBuffer(gifHeader)).toBe(true);
    expect(isGifBuffer(new TextEncoder().encode("PNG123"))).toBe(false);

    // Minimal PNG header + acTL chunk (APNG) vs IDAT chunk (static PNG)
    const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const ihdr = [
      0,
      0,
      0,
      13,
      0x49,
      0x48,
      0x44,
      0x52,
      ...new Array<number>(13).fill(0),
      0,
      0,
      0,
      0,
    ];
    const actl = [0, 0, 0, 8, 0x61, 0x63, 0x54, 0x4c, ...new Array<number>(8).fill(0), 0, 0, 0, 0];
    const idat = [0, 0, 0, 4, 0x49, 0x44, 0x41, 0x54, 0, 0, 0, 0, 0, 0, 0, 0];
    expect(isAnimatedPngBuffer(new Uint8Array([...pngSig, ...ihdr, ...actl, ...idat]))).toBe(true);
    expect(isAnimatedPngBuffer(new Uint8Array([...pngSig, ...ihdr, ...idat]))).toBe(false);

    // Minimal RIFF WEBP with VP8X animation flag (bit 1 = 0x02) vs static VP8X
    const webpHeader = [
      0x52, 0x49, 0x46, 0x46, 0x1e, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38,
      0x58, 0x0a, 0x00, 0x00, 0x00,
    ];
    expect(
      isAnimatedWebpBuffer(new Uint8Array([...webpHeader, 0x02, ...new Array<number>(9).fill(0)])),
    ).toBe(true);
    expect(
      isAnimatedWebpBuffer(new Uint8Array([...webpHeader, 0x10, ...new Array<number>(9).fill(0)])),
    ).toBe(false);
  });

  it("validates safe animated SVGs and blocks scripts, handlers, and external URLs", () => {
    const safeAnimatedSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><style>@keyframes bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}</style><circle cx="64" cy="64" r="40" fill="#ff8424"/></svg>`;
    expect(validateSvgMarkup(safeAnimatedSvg, "en")).toEqual({ ok: true, animated: true });

    const safeStaticSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><circle cx="64" cy="64" r="40"/></svg>`;
    expect(validateSvgMarkup(safeStaticSvg, "en")).toEqual({ ok: true, animated: false });

    expect(validateSvgMarkup(`<svg><script>alert(1)</script></svg>`, "en").ok).toBe(false);
    expect(validateSvgMarkup(`<svg onload="alert(1)"></svg>`, "en").ok).toBe(false);
    expect(validateSvgMarkup(`<svg><image href="https://evil.test/x.png"/></svg>`, "en").ok).toBe(
      false,
    );
    expect(validateSvgMarkup(`<svg><foreignObject></foreignObject></svg>`, "en").ok).toBe(false);
  });

  it("extracts and encodes pasted SVG code including markdown-fenced AI replies", () => {
    const fencedReply = [
      "Here is your animated bot icon:",
      "```svg",
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><style>@keyframes float{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}</style><circle cx="64" cy="64" r="40" fill="#ff8424"/></svg>',
      "```",
      "Save or paste it directly!",
    ].join("\n");

    const processed = processCustomBotAvatarSvgText(fencedReply, "zh");
    expect(processed.mimeType).toBe("image/svg+xml");
    expect(processed.animated).toBe(true);
    expect(isCustomBotAvatar(processed.dataUrl)).toBe(true);

    expect(() => processCustomBotAvatarSvgText("not an svg at all", "en")).toThrow();
    expect(() =>
      processCustomBotAvatarSvgText("```svg\n<svg><script>alert(1)</script></svg>\n```", "en"),
    ).toThrow();
  });

  it("hashes long custom avatar keys and builds bilingual AI icon generation prompts", () => {
    const longA = `data:image/png;base64,${"A".repeat(400)}`;
    const longB = `data:image/png;base64,${"A".repeat(399)}B`;
    expect(hashAvatarKey("star:orange")).toBe("star:orange");
    expect(hashAvatarKey(longA)).not.toBe(hashAvatarKey(longB));
    expect(hashAvatarKey(longA).length).toBeLessThan(48);

    const zhPrompts = buildBotAvatarPrompts({
      botName: "运维橘猫",
      description: "负责服务器巡检",
      locale: "zh",
    });
    expect(zhPrompts.map((p) => p.mode)).toEqual([
      "animated_svg",
      "static_image",
      "animated_raster",
    ]);
    for (const item of zhPrompts) {
      expect(item.prompt).toContain("运维橘猫");
      expect(item.prompt).toContain("负责服务器巡检");
    }

    const enPrompts = buildBotAvatarPrompts({ locale: "en" });
    expect(enPrompts).toHaveLength(3);
    expect(enPrompts[0]?.prompt).toContain('viewBox="0 0 128 128"');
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
