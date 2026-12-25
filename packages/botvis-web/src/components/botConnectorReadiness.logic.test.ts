import { describe, expect, it } from "vite-plus/test";
import type {
  BotPackCapabilitySlotProbe,
  BotvisAccountState,
  BotvisCapabilityConfigMap,
  McpConnectorItem,
} from "@botvis/contracts";

import {
  buildBotConnectorSlotSpecs,
  collectBotConnectorSlots,
  evaluateBotConnectorReadiness,
  resolveConfigurableConnectorForSlot,
  summarizeBotConnectorRailStatus,
} from "./botConnectorReadiness.logic.ts";

function makeAccount(connected: boolean): BotvisAccountState {
  return {
    connected,
    authType: connected ? "desktop_oauth" : null,
    webUrl: "https://botvis.dev",
    gatewayUrl: "https://tokenapi.youidian.com",
    sessionId: connected ? "sess-1" : null,
    expiresAt: null,
    user: connected
      ? { id: "u-1", name: "Tester", email: "u-1@botvis.dev", avatarUrl: null, role: "user" }
      : null,
    wallet: connected
      ? {
          balanceCredits: 1000,
          frozenCredits: 0,
          lifetimeRecharged: 1000,
          lifetimeSpent: 0,
          dailyLimitCredits: 10000,
          sessionDailyCreditLimit: null,
          spentTodayCredits: 0,
          sessionSpentTodayCredits: 0,
          updatedAt: "2026-12-24T00:00:00Z",
        }
      : null,
    lastSyncedAt: null,
    lastError: null,
    rechargeUrl: "https://botvis.dev/recharge",
    sessionsManageUrl: "https://botvis.dev/sessions",
  };
}

function makeProbe(
  slotKey: string,
  overrides: Partial<BotPackCapabilitySlotProbe> = {},
): BotPackCapabilitySlotProbe {
  return {
    slotKey,
    label: slotKey,
    category: slotKey.split(".")[0] ?? "connector",
    expectedDomain: "image_design",
    required: true,
    description: "",
    status: "missing_required",
    reusable: false,
    reusableMessage: null,
    candidates: [],
    recommendedCandidateId: null,
    installHint: undefined,
    ...overrides,
  };
}

function makeEmptySlot(
  capability: BotvisCapabilityConfigMap["slots"][keyof BotvisCapabilityConfigMap["slots"]]["capability"],
) {
  return {
    capability,
    mode: "gateway" as const,
    gatewayModel: null,
    gatewayResolution: null,
    gatewayDuration: null,
    byok: {
      baseUrl: "",
      model: "",
      endpointPath: null,
      authType: "bearer" as const,
      authHeaderName: null,
      hasApiKey: false,
      apiKeySecretRef: null,
      defaultResolution: null,
      defaultDuration: null,
      extraHeaders: {},
      defaultParams: {},
    },
    updatedAt: "2026-12-24T00:00:00Z",
  };
}

function makeCapabilitiesConfig(): BotvisCapabilityConfigMap {
  return {
    gatewayUrl: "https://tokenapi.youidian.com",
    webUrl: "https://botvis.dev",
    slots: {
      "image.generate": makeEmptySlot("image.generate"),
      "video.generate": makeEmptySlot("video.generate"),
      "video.parse": makeEmptySlot("video.parse"),
      "audio.vocal_separate": makeEmptySlot("audio.vocal_separate"),
      "audio.tts": makeEmptySlot("audio.tts"),
      "audio.voice_clone": makeEmptySlot("audio.voice_clone"),
      "audio.asr": makeEmptySlot("audio.asr"),
      "audio.sfx": makeEmptySlot("audio.sfx"),
      "model.standard": makeEmptySlot("model.standard"),
      "ecommerce.white_background": makeEmptySlot("ecommerce.white_background"),
      "ecommerce.pose_change": makeEmptySlot("ecommerce.pose_change"),
    },
  };
}

describe("botConnectorReadiness.logic", () => {
  it("merges pack slot bindings, bot connector bindings, enabled slots, and active capability overrides", () => {
    const collected = collectBotConnectorSlots(
      {
        id: "bot-1",
        packInstanceId: "pack-1",
        enabledConnectorSlots: ["image.generate", "docs.feishu"],
        connectorBindings: {
          "mcp.tikhub": {
            slotKey: "mcp.tikhub",
            mode: "reused_local",
            targetSource: "mcp",
            targetId: "mcp:user:tikhub",
            targetLabel: "tikhub",
          },
        },
        capabilityModelOverrides: {
          "video.generate": { model: "veo-3-fast" },
          "audio.tts": { model: null, resolution: null, duration: null },
        },
      },
      {
        slotBindings: {
          "audio.asr": {
            slotKey: "audio.asr",
            mode: "official_gateway",
          },
        },
      },
    );

    expect(collected.hasDeclaredSlots).toBe(true);
    expect(collected.overrideCount).toBe(1);
    expect(collected.slotKeys).toEqual([
      "audio.asr",
      "mcp.tikhub",
      "image.generate",
      "docs.feishu",
      "video.generate",
    ]);
  });

  it("reports warning gap count when connectors are unconfigured, offline MCPs, deferred, or missing Feishu credentials", () => {
    const probes: BotPackCapabilitySlotProbe[] = [
      makeProbe("image.generate", { status: "ready" }),
      makeProbe("docs.feishu", {
        expectedDomain: "docs_collab",
        status: "missing_required",
      }),
      makeProbe("mcp.missing_srv", {
        expectedDomain: "social_content",
        status: "missing_required",
        candidates: [],
      }),
      makeProbe("video.generate", {
        expectedDomain: "video_media",
        required: false,
        status: "lazy_optional",
      }),
    ];

    const readiness = evaluateBotConnectorReadiness({
      probes,
      slotBindings: {
        "image.generate": { slotKey: "image.generate", mode: "official_gateway" },
        "docs.feishu": { slotKey: "docs.feishu", mode: "official_gateway" },
        "mcp.missing_srv": {
          slotKey: "mcp.missing_srv",
          mode: "reused_local",
          targetSource: "mcp",
          targetId: "mcp:user:missing_srv",
          targetLabel: "missing_srv",
        },
        "video.generate": { slotKey: "video.generate", mode: "deferred_lazy" },
      },
      accountState: makeAccount(true),
      capabilityConfigs: null,
      locale: "zh",
    });

    expect(readiness.totalCount).toBe(4);
    expect(readiness.readyCount).toBe(1);
    expect(readiness.gapCount).toBe(3);
    expect(readiness.bySlotKey["image.generate"]?.ready).toBe(true);
    expect(readiness.bySlotKey["docs.feishu"]?.ready).toBe(false);
    expect(readiness.bySlotKey["mcp.missing_srv"]?.reasonCode).toBe("mcp_offline");
    expect(readiness.bySlotKey["video.generate"]?.reasonCode).toBe("deferred_lazy");

    const railStatus = summarizeBotConnectorRailStatus(readiness, 0);
    expect(railStatus.badgeCount).toBe(3);
    expect(railStatus.badgeTone).toBe("warning");
    expect(railStatus.badgePosition).toBe("top-right");
  });

  it("switches rail badge to neutral bottom-right count when all linked connectors are configured", () => {
    const probes: BotPackCapabilitySlotProbe[] = [
      makeProbe("image.generate", { status: "ready" }),
      makeProbe("mcp.tikhub", {
        expectedDomain: "social_content",
        status: "reusable",
        candidates: [
          {
            source: "mcp",
            id: "mcp:user:tikhub",
            label: "tikhub",
            detail: "STDIO",
            domain: "social_content",
            domains: ["social_content"],
            compatibility: "exact",
          },
        ],
      }),
    ];

    const readiness = evaluateBotConnectorReadiness({
      probes,
      slotBindings: {
        "image.generate": { slotKey: "image.generate", mode: "official_gateway" },
        "mcp.tikhub": {
          slotKey: "mcp.tikhub",
          mode: "reused_local",
          targetSource: "mcp",
          targetId: "mcp:user:tikhub",
          targetLabel: "tikhub",
        },
      },
      accountState: makeAccount(true),
      capabilityConfigs: null,
      locale: "en",
    });

    expect(readiness.gapCount).toBe(0);
    expect(readiness.readyCount).toBe(2);

    const railStatus = summarizeBotConnectorRailStatus(readiness, 1);
    expect(railStatus.badgeCount).toBe(2);
    expect(railStatus.badgeTone).toBe("muted");
    expect(railStatus.badgePosition).toBe("bottom-right");
  });

  it("flags official connectors as unconfigured when neither signed in nor BYOK configured", () => {
    const probes: BotPackCapabilitySlotProbe[] = [makeProbe("image.generate", { status: "ready" })];

    const readiness = evaluateBotConnectorReadiness({
      probes,
      slotBindings: {},
      accountState: makeAccount(false),
      capabilityConfigs: makeCapabilitiesConfig(),
      locale: "zh",
    });

    expect(readiness.gapCount).toBe(1);
    expect(readiness.bySlotKey["image.generate"]?.reasonCode).toBe("not_logged_in");
  });

  it("builds specs and resolves configurable official & Feishu connector items", () => {
    const specs = buildBotConnectorSlotSpecs(
      ["image.generate", "docs.feishu", "slot_tts"],
      {},
      "zh",
    );
    expect(specs.map((s) => s.preferredCapabilityCode)).toEqual([
      "image.generate",
      undefined,
      "audio.tts",
    ]);

    const connectors: McpConnectorItem[] = [
      {
        id: "official:image-generate",
        name: "image-generate",
        titleEn: "Image Generation",
        titleZh: "图片生成",
        descriptionEn: "",
        descriptionZh: "",
        category: "capability",
        providerKind: "official",
        providerLabel: "Botvis Official",
        transport: "builtin",
        domain: "image_design",
        domains: ["image_design"],
        status: "ready",
        statusReason: null,
        endpointOrCommand: "builtin://botvis/capability/image.generate",
        capabilityCode: "image.generate",
        channelMode: "gateway",
        modelSummary: null,
        sources: [],
        upstreamServices: [],
        customKeyPolicy: {
          allowCustomKey: true,
          protocol: "openai_compatible",
          protocolLabelEn: "OpenAI-compatible",
          protocolLabelZh: "OpenAI 兼容协议",
          supportedAuthTypes: ["bearer"],
        },
        referencedByBots: [],
        toolNames: [],
        envKeys: [],
        headerKeys: [],
        editable: false,
        detectedAt: "2026-12-24T00:00:00Z",
      },
      {
        id: "official:feishu-sync",
        name: "feishu-sync",
        titleEn: "Feishu Docs",
        titleZh: "飞书文档",
        descriptionEn: "",
        descriptionZh: "",
        category: "platform",
        providerKind: "official",
        providerLabel: "Botvis Official",
        transport: "builtin",
        domain: "docs_collab",
        domains: ["docs_collab"],
        status: "needs_config",
        statusReason: null,
        endpointOrCommand: "builtin://botvis/connector/feishu",
        capabilityCode: null,
        channelMode: null,
        modelSummary: null,
        sources: [],
        upstreamServices: [],
        customKeyPolicy: {
          allowCustomKey: true,
          protocol: "feishu_open_api",
          protocolLabelEn: "Feishu Open API",
          protocolLabelZh: "飞书开放平台",
          supportedAuthTypes: ["bearer"],
        },
        referencedByBots: [],
        toolNames: [],
        envKeys: [],
        headerKeys: [],
        editable: false,
        detectedAt: "2026-12-24T00:00:00Z",
      },
    ];

    expect(resolveConfigurableConnectorForSlot("image.generate", connectors)?.id).toBe(
      "official:image-generate",
    );
    expect(resolveConfigurableConnectorForSlot("docs.feishu", connectors)?.id).toBe(
      "official:feishu-sync",
    );
    expect(resolveConfigurableConnectorForSlot("mcp.custom", connectors)).toBeNull();
  });
});
