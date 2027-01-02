import { describe, expect, it } from "vite-plus/test";
import type {
  BotPackCapabilitySlotProbe,
  BotPackLockRecord,
  BotPackPreflightReport,
  BotTemplate,
} from "@botvis/contracts";

import {
  buildBotPackInstallPayload,
  buildDefaultSlotBindings,
  buildSlotBindingOptions,
  canConfirmBotPackInstall,
  findMatchingInstalledPack,
  mergeCapabilityTableRows,
  resolveBotStoreCardAction,
  resolveSelectedSlotOptionValue,
  summarizeSlotReadiness,
} from "./botStoreInstall.logic.ts";

function makeTemplate(overrides: Partial<BotTemplate> = {}): BotTemplate {
  return {
    id: "tpl-general-assistant",
    kind: "bot",
    name: "General Bot",
    customRoleLabel: "Assistant",
    avatar: "sparkles",
    description: "Desc",
    instructions: "Do work",
    projectScope: { mode: "all" },
    defaultProvider: "codex",
    defaultModel: "",
    permissionMode: "approval_required",
    memoryPolicy: {
      autoRecordRoutineFacts: true,
      confirmOnConflictUpdate: true,
      confirmOnForget: true,
      confirmOnCrossProjectPromote: true,
    },
    toolWhitelist: [],
    ...overrides,
  };
}

function makePackLock(overrides: Partial<BotPackLockRecord> = {}): BotPackLockRecord {
  return {
    packInstanceId: "pack_demo_1234",
    slug: "demo-cloud-bot",
    listingId: "listing_1",
    source: "cloud",
    name: "Demo Cloud Bot",
    kind: "single",
    version: "1.0.0",
    installedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    detached: false,
    dataDir: "~/.botvis/packs/pack_demo_1234/data",
    baseSnapshotDir: "~/.botvis/packs/pack_demo_1234/base-snapshot",
    memberMap: {},
    scheduleIds: [],
    webhookIds: [],
    quickCommandIds: [],
    connectorRefs: [],
    slotBindings: {},
    permissionsAccepted: {
      directories: ["~/.botvis/packs/pack_demo_1234/data"],
      outboundDomains: [],
      secrets: [],
      connectors: [],
      defaultPermissionMode: "approval_required",
    },
    guardrails: {
      maxTurnsPerRun: 12,
      maxSubtasksPerRun: 6,
      scheduleConsecutiveFailureLimit: 3,
    },
    rollbackSnapshots: [],
    ...overrides,
  };
}

function makePreflight(overrides: Partial<BotPackPreflightReport> = {}): BotPackPreflightReport {
  return {
    slug: "demo-pack",
    name: "Demo Pack",
    version: "1.0.0",
    kind: "single",
    currentOs: "darwin",
    supportedOs: ["darwin", "win32", "linux"],
    osCompatible: true,
    osWarning: null,
    recommendedModelTier: "coding",
    currentModelTier: "coding",
    modelTierWarning: null,
    permissions: {
      directories: ["~/.botvis/packs/<packInstanceId>/data"],
      outboundDomains: [],
      secrets: [],
      connectors: [],
      defaultPermissionMode: "approval_required",
    },
    capabilitySlots: [],
    dependencies: {
      templateId: "demo-pack",
      checkedAt: "2026-01-01T00:00:00.000Z",
      allRequiredSatisfied: true,
      items: [],
    },
    requiredSlotsReady: true,
    requiredDepsReady: true,
    canInstall: true,
    manifest: {} as BotPackPreflightReport["manifest"],
    ...overrides,
  };
}

describe("botStoreInstall.logic", () => {
  it("routes new builtin and cloud installs through detail modal, and active cloud updates through 3-way merge", () => {
    const builtinTpl = makeTemplate({ id: "tpl-ecom-cluster", kind: "cluster" });
    const cloudTpl = makeTemplate({
      id: "cloud:demo-cloud-bot",
      source: "cloud",
      storeSlug: "demo-cloud-bot",
      storeListingId: "listing_1",
      version: "1.2.0",
    });

    const activePack = makePackLock({ slug: "demo-cloud-bot", detached: false });
    const detachedPack = makePackLock({
      packInstanceId: "pack_detached",
      slug: "demo-cloud-bot",
      detached: true,
    });

    expect(resolveBotStoreCardAction(builtinTpl, [activePack])).toEqual({
      kind: "open_detail_modal",
    });
    expect(resolveBotStoreCardAction(cloudTpl, [])).toEqual({
      kind: "open_detail_modal",
    });
    expect(resolveBotStoreCardAction(cloudTpl, [detachedPack])).toEqual({
      kind: "open_detail_modal",
    });
    expect(findMatchingInstalledPack(cloudTpl, [detachedPack, activePack])).toEqual(activePack);
    expect(resolveBotStoreCardAction(cloudTpl, [detachedPack, activePack])).toEqual({
      kind: "open_update_merge",
      pack: activePack,
    });
  });

  it("ignores dev_local and dev:-prefixed sideloaded packs so store_prod can install side-by-side", () => {
    const cloudTpl = makeTemplate({
      id: "cloud:demo-cloud-bot",
      source: "cloud",
      storeSlug: "demo-cloud-bot",
      storeListingId: "listing_1",
      version: "1.2.0",
    });
    const devByChannel = makePackLock({
      packInstanceId: "pack_local_sideload_1",
      slug: "demo-cloud-bot",
      listingId: "listing_1",
      installChannel: "dev_local",
      detached: false,
    });
    const devByPrefix = makePackLock({
      packInstanceId: "dev:demo-cloud-bot",
      slug: "demo-cloud-bot",
      listingId: "listing_1",
      detached: false,
    });
    const prodPack = makePackLock({
      packInstanceId: "store:demo-cloud-bot",
      slug: "demo-cloud-bot",
      listingId: "listing_1",
      installChannel: "store_prod",
      detached: false,
    });

    expect(findMatchingInstalledPack(cloudTpl, [devByChannel, devByPrefix])).toBeNull();
    expect(resolveBotStoreCardAction(cloudTpl, [devByChannel, devByPrefix])).toEqual({
      kind: "open_detail_modal",
    });
    expect(findMatchingInstalledPack(cloudTpl, [devByChannel, devByPrefix, prodPack])).toEqual(
      prodPack,
    );
    expect(resolveBotStoreCardAction(cloudTpl, [devByChannel, devByPrefix, prodPack])).toEqual({
      kind: "open_update_merge",
      pack: prodPack,
    });
  });

  it("enforces OS compatibility override and permission acceptance before confirming install", () => {
    const compatiblePf = makePreflight({ osCompatible: true });
    const incompatiblePf = makePreflight({
      osCompatible: false,
      supportedOs: ["win32"],
      osWarning: "Only Windows supported",
    });

    expect(
      canConfirmBotPackInstall({
        checkingDeps: true,
        preflight: compatiblePf,
        permissionsAccepted: true,
        allowIncompatibleOs: false,
      }),
    ).toBe(false);

    expect(
      canConfirmBotPackInstall({
        checkingDeps: false,
        preflight: compatiblePf,
        permissionsAccepted: false,
        allowIncompatibleOs: false,
      }),
    ).toBe(false);

    expect(
      canConfirmBotPackInstall({
        checkingDeps: false,
        preflight: incompatiblePf,
        permissionsAccepted: true,
        allowIncompatibleOs: false,
      }),
    ).toBe(false);

    expect(
      canConfirmBotPackInstall({
        checkingDeps: false,
        preflight: incompatiblePf,
        permissionsAccepted: true,
        allowIncompatibleOs: true,
      }),
    ).toBe(true);

    // Login gate blocks confirmation until signed in
    expect(
      canConfirmBotPackInstall({
        checkingDeps: false,
        preflight: compatiblePf,
        permissionsAccepted: true,
        allowIncompatibleOs: false,
        requiresLogin: true,
      }),
    ).toBe(false);

    // Connector gap gate requires explicit acknowledgment when gaps > 0
    expect(
      canConfirmBotPackInstall({
        checkingDeps: false,
        preflight: compatiblePf,
        permissionsAccepted: true,
        allowIncompatibleOs: false,
        connectorGapCount: 2,
        connectorGapsAcknowledged: false,
      }),
    ).toBe(false);

    expect(
      canConfirmBotPackInstall({
        checkingDeps: false,
        preflight: compatiblePf,
        permissionsAccepted: true,
        allowIncompatibleOs: false,
        connectorGapCount: 2,
        connectorGapsAcknowledged: true,
      }),
    ).toBe(true);
  });

  it("summarizes live local connector/capability readiness and gap counts accurately", () => {
    const slots: BotPackCapabilitySlotProbe[] = [
      {
        slotKey: "image.generate",
        label: "封面底图生图",
        category: "image",
        required: true,
        description: "",
        status: "reusable",
        reusable: true,
        reusableMessage: "可用同类本机 MCP 替代：forma",
        candidates: [
          {
            source: "mcp",
            id: "mcp:forma",
            label: "forma (Codex)",
            detail: "STDIO",
            compatibility: "same_domain",
          },
        ],
        recommendedCandidateId: "mcp:forma",
      },
      {
        slotKey: "video.generate",
        label: "视频生成",
        category: "video",
        required: true,
        description: "",
        status: "missing_required",
        reusable: false,
        reusableMessage: null,
        candidates: [],
        recommendedCandidateId: null,
      },
      {
        slotKey: "audio.tts",
        label: "中英文旁白配音",
        category: "audio",
        required: false,
        description: "",
        status: "lazy_optional",
        reusable: false,
        reusableMessage: null,
        candidates: [],
        recommendedCandidateId: null,
      },
    ];

    const unloggedSummary = summarizeSlotReadiness({
      capabilitySlots: slots,
      slotBindings: {
        "image.generate": {
          slotKey: "image.generate",
          mode: "reused_local",
          targetSource: "mcp",
          targetId: "mcp:forma",
          targetLabel: "forma (Codex)",
        },
        "video.generate": {
          slotKey: "video.generate",
          mode: "official_gateway",
          targetSource: "gateway",
          targetId: "gateway:video.generate",
          targetLabel: "Botvis 官方连接器",
        },
        "audio.tts": {
          slotKey: "audio.tts",
          mode: "deferred_lazy",
        },
      },
      accountState: { connected: false } as never,
      capabilityConfigs: null,
      locale: "zh",
    });

    expect(unloggedSummary.totalCount).toBe(3);
    expect(unloggedSummary.readyCount).toBe(1);
    expect(unloggedSummary.gapCount).toBe(2);
    expect(unloggedSummary.requiredGapCount).toBe(1);
    expect(unloggedSummary.optionalGapCount).toBe(1);
    expect(unloggedSummary.bySlotKey["image.generate"]?.ready).toBe(true);
    expect(unloggedSummary.bySlotKey["video.generate"]?.reasonCode).toBe("not_logged_in");
    expect(unloggedSummary.bySlotKey["audio.tts"]?.reasonCode).toBe("deferred_lazy");

    // Once user logs into Botvis account, official_gateway slot becomes ready immediately
    const loggedSummary = summarizeSlotReadiness({
      capabilitySlots: slots,
      slotBindings: {
        "image.generate": {
          slotKey: "image.generate",
          mode: "reused_local",
          targetSource: "mcp",
          targetId: "mcp:forma",
          targetLabel: "forma (Codex)",
        },
        "video.generate": {
          slotKey: "video.generate",
          mode: "official_gateway",
          targetSource: "gateway",
          targetId: "gateway:video.generate",
          targetLabel: "Botvis 官方连接器",
        },
        "audio.tts": {
          slotKey: "audio.tts",
          mode: "official_gateway",
          targetSource: "gateway",
          targetId: "gateway:audio.tts",
          targetLabel: "Botvis 官方连接器",
        },
      },
      accountState: { connected: true } as never,
      capabilityConfigs: null,
      locale: "zh",
    });
    expect(loggedSummary.gapCount).toBe(0);
    expect(loggedSummary.readyCount).toBe(3);
  });

  it("builds default and switchable capability slot bindings (local reuse, official gateway, lazy optional)", () => {
    const slots: BotPackCapabilitySlotProbe[] = [
      {
        slotKey: "image.generate",
        label: "Image Gen",
        category: "image",
        required: true,
        description: "",
        status: "reusable",
        reusable: true,
        reusableMessage: "可复用本机 BYOK",
        candidates: [
          {
            source: "byok",
            id: "byok:image.generate",
            label: "本机 BYOK (flux)",
            detail: "https://byok.example",
          },
          {
            source: "gateway",
            id: "gateway:image.generate",
            label: "Botvis 官方连接器 (Admin)",
            detail: "100 credits",
          },
        ],
        recommendedCandidateId: "byok:image.generate",
      },
      {
        slotKey: "mcp.custom_parser",
        label: "Custom Parser",
        category: "video",
        required: false,
        description: "",
        status: "lazy_optional",
        reusable: false,
        reusableMessage: null,
        candidates: [],
        recommendedCandidateId: null,
      },
      {
        slotKey: "feishu.docs",
        label: "Feishu Docs",
        category: "connector",
        required: false,
        description: "",
        status: "reusable",
        reusable: true,
        reusableMessage: "可复用本机飞书连接器",
        candidates: [
          {
            source: "connector",
            id: "connector:feishu",
            label: "本机飞书连接器",
            detail: "tenant_access_token",
          },
        ],
        recommendedCandidateId: "connector:feishu",
      },
    ];

    const defaults = buildDefaultSlotBindings(slots, "zh");
    expect(defaults["image.generate"]).toMatchObject({
      slotKey: "image.generate",
      mode: "reused_local",
      targetSource: "byok",
      targetId: "byok:image.generate",
    });
    expect(defaults["mcp.custom_parser"]).toMatchObject({
      slotKey: "mcp.custom_parser",
      mode: "deferred_lazy",
    });
    expect(defaults["feishu.docs"]).toMatchObject({
      slotKey: "feishu.docs",
      mode: "reused_local",
      targetSource: "connector",
      targetId: "connector:feishu",
    });

    const feishuOptions = buildSlotBindingOptions(slots[2]!, "zh");
    expect(feishuOptions.map((o) => o.binding.mode)).toEqual([
      "reused_local",
      "official_gateway",
      "deferred_lazy",
    ]);
    expect(resolveSelectedSlotOptionValue(defaults["feishu.docs"], feishuOptions)).toBe(
      "candidate:connector:feishu",
    );
    expect(
      resolveSelectedSlotOptionValue(
        { slotKey: "feishu.docs", mode: "deferred_lazy" },
        feishuOptions,
      ),
    ).toBe("deferred_lazy");
  });

  it("hides cross-domain MCPs by default and flags cross-domain overrides when opted in", () => {
    const audioSlot: BotPackCapabilitySlotProbe = {
      slotKey: "audio.tts",
      label: "Text to Speech",
      category: "audio",
      expectedDomain: "audio_speech",
      required: true,
      description: "Voice synthesis",
      status: "reusable",
      reusable: true,
      reusableMessage: "可用同类本机 MCP 替代",
      candidates: [
        {
          source: "mcp",
          id: "mcp:external:elevenlabs",
          label: "elevenlabs (Claude Code)",
          detail: "STDIO",
          domain: "audio_speech",
          compatibility: "same_domain",
        },
        {
          source: "mcp",
          id: "mcp:external:imgto-link",
          label: "imgto-link (Codex)",
          detail: "HTTP",
          domain: "image_design",
          compatibility: "cross_domain",
        },
      ],
      recommendedCandidateId: "mcp:external:elevenlabs",
    };

    const defaultOpts = buildSlotBindingOptions(audioSlot, "zh");
    expect(defaultOpts.some((o) => o.value.includes("elevenlabs"))).toBe(true);
    expect(defaultOpts.some((o) => o.value.includes("imgto-link"))).toBe(false);

    const allOpts = buildSlotBindingOptions(audioSlot, "zh", { includeCrossDomain: true });
    const crossOpt = allOpts.find((o) => o.value.includes("imgto-link"));
    expect(crossOpt?.group).toBe("cross_domain");
    expect(crossOpt?.binding.isCrossDomainOverride).toBe(true);
    expect(crossOpt?.binding.targetDomain).toBe("image_design");

    // Defaults never auto-pick a cross-domain or fuzzy same-domain MCP
    const missingOnlyCross: BotPackCapabilitySlotProbe = {
      ...audioSlot,
      slotKey: "mcp.custom_tts",
      status: "missing_required",
      reusable: false,
      reusableMessage: null,
      candidates: [audioSlot.candidates[1]!],
      recommendedCandidateId: null,
    };
    const fallbackDefaults = buildDefaultSlotBindings([missingOnlyCross], "zh");
    expect(fallbackDefaults["mcp.custom_tts"]?.mode).toBe("deferred_lazy");

    // Standard capability defaults to official_gateway even when unlogged-in with only fuzzy same-domain MCPs
    const unloggedImageWithFuzzyMcp: BotPackCapabilitySlotProbe = {
      slotKey: "image.generate",
      label: "Image Gen",
      category: "image",
      expectedDomain: "image_design",
      required: false,
      description: "",
      status: "lazy_optional",
      reusable: true,
      reusableMessage: null,
      candidates: [
        {
          source: "mcp",
          id: "mcp:forma",
          label: "forma (Claude Code / Codex)",
          detail: "HTTP",
          domain: "image_design",
          compatibility: "same_domain",
        },
      ],
      recommendedCandidateId: null,
    };
    const unloggedDefaults = buildDefaultSlotBindings([unloggedImageWithFuzzyMcp], "zh");
    expect(unloggedDefaults["image.generate"]).toMatchObject({
      mode: "official_gateway",
      targetId: "gateway:image.generate",
    });
    const unloggedOpts = buildSlotBindingOptions(unloggedImageWithFuzzyMcp, "zh");
    expect(unloggedOpts[0]?.value).toBe("official_gateway");
    expect(unloggedOpts.some((o) => o.value === "candidate:mcp:forma")).toBe(true);

    // Official gateway (exact) wins over fuzzy same-domain MCP replacements by default,
    // while keeping the same-domain MCP selectable when the user clicks Change.
    const imageWithGatewayAndFuzzyMcp: BotPackCapabilitySlotProbe = {
      slotKey: "image.generate",
      label: "Image Gen",
      category: "image",
      expectedDomain: "image_design",
      required: false,
      description: "",
      status: "ready",
      reusable: true,
      reusableMessage: null,
      candidates: [
        {
          source: "gateway",
          id: "gateway:image.generate",
          label: "Botvis 官方连接器 (Admin)",
          detail: "100 credits",
          domain: "image_design",
          compatibility: "exact",
        },
        {
          source: "mcp",
          id: "mcp:forma",
          label: "forma (Claude Code / Codex)",
          detail: "HTTP",
          domain: "image_design",
          compatibility: "same_domain",
        },
      ],
      recommendedCandidateId: "gateway:image.generate",
    };
    const imageDefaults = buildDefaultSlotBindings([imageWithGatewayAndFuzzyMcp], "zh");
    expect(imageDefaults["image.generate"]).toMatchObject({
      mode: "official_gateway",
      targetId: "gateway:image.generate",
    });
    const imageOpts = buildSlotBindingOptions(imageWithGatewayAndFuzzyMcp, "zh");
    expect(imageOpts.some((o) => o.value === "candidate:mcp:forma")).toBe(true);
  });

  it("constructs unified installBotPack payloads for builtin and cloud templates with slotBindings", () => {
    const slotBindings = {
      "image.generate": {
        slotKey: "image.generate",
        mode: "reused_local" as const,
        targetSource: "byok" as const,
        targetId: "byok:image.generate",
        targetLabel: "本机 BYOK",
      },
    };

    const builtinPayload = buildBotPackInstallPayload(makeTemplate({ id: "tpl-ecom-cluster" }), {
      acceptPermissions: true,
      allowIncompatibleOs: false,
      slotBindings,
      locale: "zh",
    });
    expect(builtinPayload).toEqual({
      templateId: "tpl-ecom-cluster",
      source: "builtin",
      acceptPermissions: true,
      allowIncompatibleOs: false,
      slotBindings,
      locale: "zh",
    });

    const cloudPayload = buildBotPackInstallPayload(
      makeTemplate({
        id: "cloud:growth-pack",
        source: "cloud",
        storeSlug: "growth-pack",
        storeListingId: "lst_99",
      }),
      {
        acceptPermissions: true,
        allowIncompatibleOs: true,
        slotBindings,
        locale: "en",
      },
    );
    expect(cloudPayload).toEqual({
      cloudSlug: "growth-pack",
      source: "cloud",
      listingId: "lst_99",
      acceptPermissions: true,
      allowIncompatibleOs: true,
      enableAppTelemetry: true,
      slotBindings,
      locale: "en",
    });

    const optedOutPayload = buildBotPackInstallPayload(
      makeTemplate({
        id: "cloud:growth-pack",
        source: "cloud",
        storeSlug: "growth-pack",
        storeListingId: "lst_99",
      }),
      {
        acceptPermissions: true,
        allowIncompatibleOs: true,
        enableAppTelemetry: false,
        slotBindings,
        locale: "en",
      },
    );
    expect(optedOutPayload.enableAppTelemetry).toBe(false);
  });

  it("merges declared capability rows with preflight slots without duplication and appends unmatched slots", () => {
    const preflightSlots: BotPackCapabilitySlotProbe[] = [
      {
        slotKey: "image.generate",
        label: "图片生成",
        category: "media",
        required: false,
        description: "Probed image desc",
        status: "reusable",
        reusable: true,
        reusableMessage: "可复用本机 MCP",
        candidates: [
          {
            source: "mcp",
            id: "mcp:forma",
            label: "forma",
            detail: "Local MCP",
          },
        ],
        recommendedCandidateId: "mcp:forma",
      },
      {
        slotKey: "mcp.feishu",
        label: "飞书消息",
        category: "messaging",
        required: true,
        description: "Send alerts",
        status: "missing_required",
        reusable: false,
        reusableMessage: null,
        candidates: [],
        recommendedCandidateId: null,
      },
    ];

    const merged = mergeCapabilityTableRows(
      [
        {
          code: "image.generate",
          slotKey: "image.generate",
          label: "封面底图与关键帧生图",
          description: "按需生成素材",
          required: true,
        },
        {
          code: "audio.tts",
          slotKey: "audio.tts",
          label: "中英文旁白配音",
          description: "生成旁白",
          required: false,
        },
      ],
      preflightSlots,
    );

    expect(merged).toHaveLength(3);
    expect(merged[0]).toMatchObject({
      code: "image.generate",
      slotKey: "image.generate",
      label: "封面底图与关键帧生图",
      description: "按需生成素材",
      required: false,
    });
    expect(merged[0]?.slot?.slotKey).toBe("image.generate");
    expect(merged[1]).toMatchObject({
      code: "audio.tts",
      slotKey: "audio.tts",
      slot: null,
    });
    expect(merged[2]).toMatchObject({
      code: "mcp.feishu",
      slotKey: "mcp.feishu",
      label: "飞书消息",
      required: true,
    });
    expect(merged[2]?.slot?.slotKey).toBe("mcp.feishu");
  });
});
