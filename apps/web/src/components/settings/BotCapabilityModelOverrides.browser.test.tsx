import { useEffect, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import type {
  BotCapabilityModelOverrides,
  BotvisCapabilityCatalog,
  BotvisCapabilityConfigMap,
  McpConnectorsInventoryResponse,
} from "@botvis/web/api";

import "~/index.css";

import { render } from "../../../test/render";

const mockCatalog: BotvisCapabilityCatalog = {
  gatewayUrl: "https://tokenapi.youidian.com",
  baseCreditsPerCny: 100,
  fetchedAt: "2026-12-24T03:00:00.000Z",
  error: null,
  capabilities: [
    {
      code: "image.generate",
      name: "图片生成 (Image Generation)",
      category: "image",
      defaultModelCode: "nano-banana-2-ext",
      models: [
        {
          code: "nano-banana-2-ext",
          displayName: "Nano Banana 2（高性价比特惠通道 · 默认主力）",
          isDefault: true,
          supportedResolutions: ["1024x1024", "1024x1536", "2K", "4K"],
          defaultResolution: "1024x1024",
          supportedDurations: [],
          defaultDuration: null,
          estimatedCredits: 12,
          availableChannels: 1,
          billingUnit: "per_image",
          pricingTiers: [
            { resolution: "1024x1024", credits: 12 },
            { resolution: "2K", credits: 14 },
            { resolution: "4K", credits: 18 },
          ],
        },
        {
          code: "gpt-image-2.6-flare",
          displayName: "GPT Image 2.6 Flare（高清稳定主力）",
          isDefault: false,
          supportedResolutions: ["1024x1024", "2048x2048", "4096x4096"],
          defaultResolution: "1024x1024",
          supportedDurations: [],
          defaultDuration: null,
          estimatedCredits: 57,
          availableChannels: 2,
          billingUnit: "per_image",
          pricingTiers: [
            { resolution: "1024x1024", credits: 57 },
            { resolution: "2048x2048", credits: 113 },
            { resolution: "4096x4096", credits: 150 },
          ],
        },
        {
          code: "flux-kontext-pro",
          displayName: "FLUX Kontext Pro（指令修图 · APIMart）",
          isDefault: false,
          supportedResolutions: ["1024x1024", "2K"],
          defaultResolution: "1024x1024",
          supportedDurations: [],
          defaultDuration: null,
          estimatedCredits: 39,
          availableChannels: 1,
          billingUnit: "per_image",
        },
        {
          code: "nano-banana-pro-official",
          displayName: "Nano Banana Pro（官方直连渠道兜底 · 价格更高）",
          isDefault: false,
          supportedResolutions: ["1024x1024", "2K", "4K"],
          defaultResolution: "1024x1024",
          supportedDurations: [],
          defaultDuration: null,
          estimatedCredits: 105,
          availableChannels: 1,
          billingUnit: "per_image",
          pricingNotice:
            "官方直连渠道兜底，单价较高（105~187 积分），日常出图推荐高性价比主力通道。",
          pricingTiers: [
            { resolution: "1024x1024", credits: 105 },
            { resolution: "2K", credits: 105 },
            { resolution: "4K", credits: 187 },
          ],
        },
      ],
    },
    {
      code: "audio.tts",
      name: "文本转语音 (MiniMax / AI 配音)",
      category: "audio",
      defaultModelCode: "speech-02-hd",
      models: [
        {
          code: "speech-02-hd",
          displayName: "MiniMax Speech-02 HD（高清情感配音）",
          isDefault: true,
          supportedResolutions: [],
          defaultResolution: null,
          supportedDurations: [60],
          defaultDuration: 60,
          estimatedCredits: 11,
          availableChannels: 2,
          billingUnit: "per_minute",
        },
        {
          code: "speech-02-turbo",
          displayName: "MiniMax Speech-02 Turbo（极速低价配音）",
          isDefault: false,
          supportedResolutions: [],
          defaultResolution: null,
          supportedDurations: [60],
          defaultDuration: 60,
          estimatedCredits: 7,
          availableChannels: 2,
          billingUnit: "per_minute",
        },
      ],
    },
    {
      code: "video.generate",
      name: "视频生成 (Video Generation)",
      category: "video",
      defaultModelCode: "seedance_2.0_mini",
      models: [
        {
          code: "seedance_2.0_mini",
          displayName: "Seedance 2.0 Mini (GetToken)",
          isDefault: true,
          supportedResolutions: ["720p"],
          defaultResolution: "720p",
          supportedDurations: [4, 5, 8, 10],
          defaultDuration: 5,
          estimatedCredits: 282,
          availableChannels: 1,
          billingUnit: "per_second",
          pricingTiers: [
            { resolution: "720p", durationSec: 5, credits: 282 },
            { resolution: "720p", durationSec: 8, credits: 450 },
          ],
        },
        {
          code: "seedance_2.0",
          displayName: "Seedance 2.0 (GetToken)",
          isDefault: false,
          supportedResolutions: ["720p", "1080p"],
          defaultResolution: "720p",
          supportedDurations: [5, 8, 10],
          defaultDuration: 5,
          estimatedCredits: 557,
          availableChannels: 1,
          billingUnit: "per_second",
          pricingTiers: [
            { resolution: "720p", durationSec: 5, credits: 557 },
            { resolution: "1080p", durationSec: 5, credits: 1395 },
          ],
        },
      ],
    },
  ],
};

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
    updatedAt: "2026-12-24T03:00:00.000Z",
  };
}

const mockConfig: BotvisCapabilityConfigMap = {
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

const mockInventory: McpConnectorsInventoryResponse = {
  scannedAt: "2026-12-24T03:00:00.000Z",
  summary: {
    total: 3,
    officialCount: 3,
    userCount: 0,
    managedAppCount: 0,
    readyCount: 3,
    disabledCount: 0,
    scannedSources: 1,
    byDomain: {
      audio_speech: 1,
      image_design: 1,
      video_media: 1,
      social_content: 0,
      docs_collab: 0,
      data_analytics: 0,
      dev_infra: 0,
      ai_platform: 0,
      other: 0,
    },
  },
  connectors: [
    {
      id: "official:image.generate",
      name: "botvis-image-gen",
      titleEn: "Image Generation",
      titleZh: "图片生成",
      descriptionEn: "Product hero shots and posters.",
      descriptionZh: "商品主图、场景图、电商详情视觉与海报生成。",
      category: "capability",
      domain: "image_design",
      domains: ["image_design"],
      providerKind: "official",
      providerLabel: "Botvis Official",
      transport: "builtin",
      status: "ready",
      statusReason: null,
      endpointOrCommand: "builtin://botvis/capability/image.generate",
      toolNames: ["botvis_generate_image"],
      envKeys: [],
      headerKeys: [],
      capabilityCode: "image.generate",
      channelMode: "gateway",
      modelSummary: "Nano Banana 2（高性价比特惠通道 · 默认主力） · 约 12 积分/张",
      modelDisplayName: "Nano Banana 2（高性价比特惠通道 · 默认主力）",
      estimatedCredits: 12,
      billingUnit: "per_image",
      pricingNotice: null,
      defaultResolution: "1024x1024",
      defaultDuration: null,
      sources: [
        {
          client: "botvis_official",
          clientLabel: "Botvis Official",
          scope: "builtin",
          configPath: null,
          projectPath: null,
          enabled: true,
        },
      ],
      upstreamServices: [],
      customKeyPolicy: {
        allowCustomKey: true,
        protocol: "openai_compatible",
        protocolLabelEn: "OpenAI Compatible",
        protocolLabelZh: "OpenAI 兼容协议",
      },
      referencedByBots: [],
      editable: false,
      detectedAt: "2026-12-24T03:00:00.000Z",
    },
    {
      id: "official:audio.tts",
      name: "botvis-audio-tts",
      titleEn: "Text to Speech",
      titleZh: "文本转语音（AI 配音）",
      descriptionEn: "Natural voiceover narration.",
      descriptionZh: "使用 MiniMax 等官方语音通道一键生成口播配音。",
      category: "capability",
      domain: "audio_speech",
      domains: ["audio_speech"],
      providerKind: "official",
      providerLabel: "Botvis Official",
      transport: "builtin",
      status: "ready",
      statusReason: null,
      endpointOrCommand: "builtin://botvis/capability/audio.tts",
      toolNames: ["botvis_text_to_speech"],
      envKeys: [],
      headerKeys: [],
      capabilityCode: "audio.tts",
      channelMode: "gateway",
      modelSummary: "MiniMax Speech-02 HD（高清情感配音） · 约 11 积分/分钟",
      modelDisplayName: "MiniMax Speech-02 HD（高清情感配音）",
      estimatedCredits: 11,
      billingUnit: "per_minute",
      pricingNotice: null,
      defaultResolution: null,
      defaultDuration: 60,
      sources: [
        {
          client: "botvis_official",
          clientLabel: "Botvis Official",
          scope: "builtin",
          configPath: null,
          projectPath: null,
          enabled: true,
        },
      ],
      upstreamServices: [],
      customKeyPolicy: {
        allowCustomKey: true,
        protocol: "openai_compatible",
        protocolLabelEn: "OpenAI Compatible",
        protocolLabelZh: "OpenAI 兼容协议",
      },
      referencedByBots: [],
      editable: false,
      detectedAt: "2026-12-24T03:00:00.000Z",
    },
    {
      id: "official:video.generate",
      name: "botvis-video-gen",
      titleEn: "Video Generation",
      titleZh: "短视频生成",
      descriptionEn: "Short promotional video clips.",
      descriptionZh: "文生视频与商品图转带货短视频。",
      category: "capability",
      domain: "video_media",
      domains: ["video_media"],
      providerKind: "official",
      providerLabel: "Botvis Official",
      transport: "builtin",
      status: "ready",
      statusReason: null,
      endpointOrCommand: "builtin://botvis/capability/video.generate",
      toolNames: ["botvis_generate_video"],
      envKeys: [],
      headerKeys: [],
      capabilityCode: "video.generate",
      channelMode: "gateway",
      modelSummary: "Seedance 2.0 Mini (GetToken) · 约 282 积分/秒",
      modelDisplayName: "Seedance 2.0 Mini (GetToken)",
      estimatedCredits: 282,
      billingUnit: "per_second",
      pricingNotice: null,
      defaultResolution: "720p",
      defaultDuration: 5,
      sources: [
        {
          client: "botvis_official",
          clientLabel: "Botvis Official",
          scope: "builtin",
          configPath: null,
          projectPath: null,
          enabled: true,
        },
      ],
      upstreamServices: [],
      customKeyPolicy: {
        allowCustomKey: true,
        protocol: "openai_compatible",
        protocolLabelEn: "OpenAI Compatible",
        protocolLabelZh: "OpenAI 兼容协议",
      },
      referencedByBots: [],
      editable: false,
      detectedAt: "2026-12-24T03:00:00.000Z",
    },
  ],
};

const mockUpdateSlot = vi.fn(async (input: Record<string, unknown>) => {
  const cap = String(input.capability) as keyof BotvisCapabilityConfigMap["slots"];
  mockConfig.slots[cap] = {
    ...mockConfig.slots[cap],
    mode: (input.mode as "gateway" | "byok") ?? "gateway",
    gatewayModel: (input.gatewayModel as string | null) ?? null,
    gatewayResolution: (input.gatewayResolution as string | null) ?? null,
    gatewayDuration: (input.gatewayDuration as number | null) ?? null,
  };
  return mockConfig;
});

const mockApi = {
  listMcpConnectors: vi.fn(async () => mockInventory),
  probeConnectorSlots: vi.fn(async () => []),
  getCapabilitiesCatalog: vi.fn(async () => ({ catalog: mockCatalog, config: mockConfig })),
  getCapabilitiesConfig: vi.fn(async () => mockConfig),
  updateCapabilitySlotConfig: mockUpdateSlot,
  getFeishuConnectorConfig: vi.fn(async () => null),
};

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useNavigate: () => vi.fn(),
  };
});

vi.mock("@botvis/web/context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@botvis/web/context")>();
  return {
    ...actual,
    useBotvisApi: () => mockApi,
    useBotvisRefreshEffect: (fn: () => void) => {
      useEffect(() => {
        fn();
      }, [fn]);
    },
    syncBotvisAccountSummary: vi.fn(),
    bumpBotvisEventVersion: vi.fn(),
  };
});

vi.mock("@botvis/web/i18n", () => ({
  useBotvisLocale: () => "zh" as const,
  useBotvisText: () => (_en: string, zh: string) => zh,
}));

const { BotConnectorBindingsSection } = await import("@botvis/web/connector-bindings");
const { BotvisConnectorsSettingsPage } = await import("@botvis/web/connectors-view");

function BotSettingsHarness() {
  const [overrides, setOverrides] = useState<BotCapabilityModelOverrides>({
    "image.generate": { model: "nano-banana-pro-official", resolution: "2K" },
    "audio.tts": { model: "speech-02-turbo" },
  });
  return (
    <div className="mx-auto max-w-4xl bg-background p-6 text-foreground">
      <BotConnectorBindingsSection
        enabledSlots={[]}
        bindings={{}}
        capabilityModelOverrides={overrides}
        onCapabilityModelOverridesChange={setOverrides}
        onChange={() => {}}
        inline
      />
    </div>
  );
}

it("renders Per-Bot capability model overrides and Connector default model overview with live credits and pricing notices", async () => {
  await page.viewport(1280, 900);
  const screenshotDir =
    (import.meta.env.VITE_CAPABILITY_SCREENSHOT_DIR as string | undefined) ||
    (typeof process !== "undefined" ? process.env.CAPABILITY_SCREENSHOT_DIR : undefined);

  // 1. Bot Settings Per-Bot Capability Model Override section
  {
    await using botScreen = await render(<BotSettingsHarness />, { router: false });
    const imgSelect = botScreen.container.querySelector(
      'select[data-bot-capability-model-select="image.generate"]',
    ) as HTMLSelectElement;
    await expect.element(imgSelect).toBeVisible();
    expect(imgSelect.options[0]?.textContent).toContain(
      "跟随全局默认（Nano Banana 2 · 约 12 积分/张）",
    );
    expect(imgSelect.value).toBe("nano-banana-pro-official");
    await expect
      .element(
        botScreen.container.querySelector(
          '[data-capability-pricing-notice="image.generate"]',
        ) as HTMLElement,
      )
      .toBeVisible();

    if (screenshotDir) {
      await page.screenshot({
        path: `${screenshotDir}/bot-settings-capability-overrides.png`,
        fullPage: true,
      });
    }
  }

  // 2. Connectors Overview + click default model pill to open global model selector dialog
  {
    await using connScreen = await render(
      <div className="min-h-screen bg-background text-foreground">
        <BotvisConnectorsSettingsPage />
      </div>,
      { router: false },
    );

    const imgPill = connScreen.container.querySelector(
      '[data-connector-default-model-pill="image.generate"]',
    ) as HTMLButtonElement;
    await expect.element(imgPill).toBeVisible();
    await expect.element(imgPill).toHaveTextContent("默认：Nano Banana 2 · 约 12 积分/张");

    if (screenshotDir) {
      await page.screenshot({
        path: `${screenshotDir}/connectors-overview-default-models.png`,
        fullPage: true,
      });
    }

    await userEvent.click(imgPill);
    const dialogSelect = document.querySelector(
      'select[data-connector-dialog-model-select="image.generate"]',
    ) as HTMLSelectElement;
    await expect.element(dialogSelect).toBeVisible();

    if (screenshotDir) {
      await page.screenshot({
        path: `${screenshotDir}/connector-global-model-dialog.png`,
        fullPage: true,
      });
    }
  }
});
