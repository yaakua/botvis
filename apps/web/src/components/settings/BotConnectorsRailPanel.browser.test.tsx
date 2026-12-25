import { useEffect, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type {
  BotPackCapabilitySlotProbe,
  BotRosterItem,
  BotvisAccountState,
  BotvisCapabilityCatalog,
  BotvisCapabilityConfigMap,
  McpConnectorsInventoryResponse,
} from "@botvis/web/api";

import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { render } from "../../../test/render";

const mockAccount: BotvisAccountState = {
  connected: true,
  authType: "desktop_oauth",
  webUrl: "https://botvis.dev",
  gatewayUrl: "https://tokenapi.youidian.com",
  sessionId: "sess-1",
  expiresAt: null,
  user: {
    id: "u-1",
    name: "YangKui",
    email: "u-1@botvis.dev",
    avatarUrl: null,
    role: "user",
  },
  wallet: {
    balanceCredits: 2400,
    frozenCredits: 0,
    lifetimeRecharged: 2400,
    lifetimeSpent: 0,
    dailyLimitCredits: 10000,
    sessionDailyCreditLimit: null,
    spentTodayCredits: 0,
    sessionSpentTodayCredits: 0,
    updatedAt: "2026-12-24T12:00:00Z",
  },
  lastSyncedAt: "2026-12-24T12:00:00Z",
  lastError: null,
  rechargeUrl: "https://botvis.dev/recharge",
  sessionsManageUrl: "https://botvis.dev/sessions",
};

const mockCatalog: BotvisCapabilityCatalog = {
  gatewayUrl: "https://tokenapi.youidian.com",
  baseCreditsPerCny: 100,
  fetchedAt: "2026-12-24T12:00:00Z",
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
          supportedResolutions: ["1024x1024", "2K", "4K"],
          defaultResolution: "1024x1024",
          supportedDurations: [],
          defaultDuration: null,
          estimatedCredits: 12,
          availableChannels: 1,
          billingUnit: "per_image",
        },
        {
          code: "gpt-image-2.6-flare",
          displayName: "GPT Image 2.6 Flare（高清稳定主力）",
          isDefault: false,
          supportedResolutions: ["1024x1024", "2048x2048"],
          defaultResolution: "1024x1024",
          supportedDurations: [],
          defaultDuration: null,
          estimatedCredits: 57,
          availableChannels: 2,
          billingUnit: "per_image",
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
    gatewayModel: capability === "image.generate" ? "nano-banana-2-ext" : null,
    gatewayResolution: capability === "image.generate" ? "1024x1024" : null,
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
    updatedAt: "2026-12-24T12:00:00Z",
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
  scannedAt: "2026-12-24T12:00:00Z",
  summary: {
    total: 2,
    officialCount: 2,
    userCount: 0,
    managedAppCount: 0,
    readyCount: 1,
    disabledCount: 0,
    scannedSources: 1,
    byDomain: {
      audio_speech: 0,
      image_design: 1,
      video_media: 0,
      social_content: 0,
      docs_collab: 1,
      data_analytics: 0,
      dev_infra: 0,
      ai_platform: 0,
      other: 0,
    },
  },
  connectors: [
    {
      id: "official:image-generate",
      name: "image-generate",
      titleEn: "Image Generation",
      titleZh: "图片生成",
      descriptionEn: "Image generation",
      descriptionZh: "官方图片生成连接器",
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
      modelSummary: "Nano Banana 2 · 约 12 积分/张",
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
      toolNames: ["botvis_generate_image"],
      envKeys: [],
      headerKeys: [],
      editable: false,
      detectedAt: "2026-12-24T12:00:00Z",
    },
    {
      id: "official:feishu-sync",
      name: "feishu-sync",
      titleEn: "Feishu Docs / Bitable",
      titleZh: "飞书文档 / 多维表格",
      descriptionEn: "Feishu sync",
      descriptionZh: "同步多维表格与云文档",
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
      toolNames: ["botvis_feishu_sync"],
      envKeys: [],
      headerKeys: [],
      editable: false,
      detectedAt: "2026-12-24T12:00:00Z",
    },
  ],
};

const mockProbes: BotPackCapabilitySlotProbe[] = [
  {
    slotKey: "image.generate",
    label: "图片生成",
    category: "image",
    expectedDomain: "image_design",
    required: true,
    description: "",
    status: "ready",
    reusable: true,
    reusableMessage: "已满足 · Botvis 官方连接器",
    candidates: [
      {
        source: "gateway",
        id: "gateway:image.generate",
        label: "Botvis 官方连接器 (YangKui)",
        detail: "官方积分余额 2400",
        domain: "image_design",
        domains: ["image_design"],
        compatibility: "exact",
      },
    ],
    recommendedCandidateId: "gateway:image.generate",
  },
  {
    slotKey: "docs.feishu",
    label: "飞书文档 / 多维表格",
    category: "connector",
    expectedDomain: "docs_collab",
    required: true,
    description: "",
    status: "missing_required",
    reusable: false,
    reusableMessage: null,
    candidates: [],
    recommendedCandidateId: null,
  },
  {
    slotKey: "mcp.missing_srv",
    label: "MCP · missing_srv",
    category: "mcp",
    expectedDomain: "social_content",
    required: true,
    description: "",
    status: "missing_required",
    reusable: false,
    reusableMessage: null,
    candidates: [],
    recommendedCandidateId: null,
  },
];

const mockUpdateBot = vi.fn(async (_botId: string, _patch: Record<string, unknown>) => ({}));

const mockApi = {
  listInstalledBotPacks: vi.fn(async () => []),
  getAccountState: vi.fn(async () => mockAccount),
  getCapabilitiesConfig: vi.fn(async () => mockConfig),
  getCapabilitiesCatalog: vi.fn(async () => ({ catalog: mockCatalog, config: mockConfig })),
  listMcpConnectors: vi.fn(async () => mockInventory),
  probeConnectorSlots: vi.fn(async () => mockProbes),
  updateBot: mockUpdateBot,
  getFeishuConnectorConfig: vi.fn(async () => ({
    configured: false,
    authMode: "app",
    appId: "",
    hasAppSecret: false,
    targetType: "bitable",
    appToken: "",
    tableId: "",
    docToken: "",
  })),
  updateFeishuConnectorConfig: vi.fn(async () => ({})),
  updateCapabilitySlotConfig: vi.fn(async () => mockConfig),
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

vi.mock("@botvis/web/i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@botvis/web/i18n")>();
  return {
    ...actual,
    useBotvisLocale: () => "zh" as const,
    useBotvisText: () => (_en: string, zh: string) => zh,
  };
});

const { BotConnectorsPanel } = await import("@botvis/web/connectors-panel");
const { BOT_CONNECTORS_SURFACE_ID, BotComposerToolsMenu } =
  await import("@botvis/web/task-status-bar");

const ENV_ID = "env-test" as EnvironmentId;
const THREAD_ID = "thread-bot-connectors" as ThreadId;

const initialBot: BotRosterItem = {
  id: "bot-video-ops",
  name: "视频与图文发布 Bot",
  description: "负责生图、飞书归档与社媒采集",
  enabled: true,
  enabledConnectorSlots: ["image.generate", "docs.feishu", "mcp.missing_srv"],
  connectorBindings: {
    "image.generate": { slotKey: "image.generate", mode: "official_gateway" },
    "docs.feishu": { slotKey: "docs.feishu", mode: "official_gateway" },
    "mcp.missing_srv": {
      slotKey: "mcp.missing_srv",
      mode: "reused_local",
      targetSource: "mcp",
      targetId: "mcp:user:missing_srv",
      targetLabel: "missing_srv",
      targetDomain: "social_content",
    },
  },
  capabilityModelOverrides: {
    "image.generate": { model: "nano-banana-2-ext", resolution: "1024x1024" },
  },
  unread: 0,
  needsAction: 0,
  approvals: 0,
  running: 0,
  waiting: 0,
  lastRunStatus: null,
  createdAt: "2026-12-24T00:00:00Z",
  updatedAt: "2026-12-24T00:00:00Z",
};

function BotChatRailAndConnectorsHarness() {
  const [bot] = useState<BotRosterItem>(initialBot);
  const threadRef = scopeThreadRef(ENV_ID, THREAD_ID);
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, threadRef),
  );
  const connectorsOpen =
    rightPanelState.isOpen &&
    rightPanelState.surfaces.some(
      (s) =>
        s.id === rightPanelState.activeSurfaceId &&
        s.kind === "feature" &&
        s.featureSurfaceId === BOT_CONNECTORS_SURFACE_ID,
    );

  return (
    <div className="flex h-[760px] w-full flex-col bg-background text-foreground">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border/70 px-4">
        <div className="text-sm font-medium text-foreground">视频与图文发布 Bot</div>
        <button
          type="button"
          aria-label={rightPanelState.isOpen ? "收起右侧面板" : "展开右侧面板"}
          data-right-panel-toggle=""
          onClick={() => useRightPanelStore.getState().toggleVisibility(threadRef)}
          className="flex size-8 items-center justify-center rounded-full text-foreground/75 hover:bg-foreground/[0.06]"
        >
          {rightPanelState.isOpen ? "×" : "◫"}
        </button>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex flex-1 flex-col justify-between p-6">
          <div className="flex flex-1 flex-col items-center justify-center text-xs text-muted-foreground">
            <div className="font-medium text-foreground">视频与图文发布 Bot 对话区</div>
            <div className="mt-1">点击输入框底部的工具按钮，直接查看与编辑关联连接器</div>
          </div>
          <div className="mx-auto w-full max-w-[760px] rounded-3xl border border-border/80 bg-card p-3 shadow-xs">
            <textarea
              rows={2}
              placeholder="想问什么都可以"
              className="w-full resize-none bg-transparent text-sm outline-none"
            />
            <div className="mt-2 flex items-center justify-end gap-2">
              <BotComposerToolsMenu
                environmentId={ENV_ID}
                threadId={THREAD_ID}
                botId={bot.id}
                bridgeOverride={{
                  botTasks: [],
                  projectsById: new Map(),
                  pendingProposalCount: 0,
                  connectorStatus: {
                    totalCount: 3,
                    readyCount: 1,
                    gapCount: 2,
                    requiredGapCount: 2,
                    optionalGapCount: 0,
                    overrideCount: 1,
                    badgeCount: 2,
                    badgeTone: "warning",
                    badgePosition: "top-right",
                  },
                }}
              />
              <button
                type="button"
                aria-label="发送"
                className="flex size-8 items-center justify-center rounded-full bg-foreground/15 text-muted-foreground"
              >
                ↑
              </button>
            </div>
          </div>
        </div>
        {connectorsOpen ? (
          <div className="flex w-[380px] shrink-0 flex-col border-l border-border/70">
            <BotConnectorsPanel bot={bot} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

it("shows warning count badge on the composer tools trigger and opens inline editable connectors panel", async () => {
  await page.viewport(1200, 800);
  const screenshotDir =
    (import.meta.env.VITE_CONNECTORS_RAIL_SCREENSHOT_DIR as string | undefined) ||
    (typeof process !== "undefined" ? process.env.CONNECTORS_RAIL_SCREENSHOT_DIR : undefined);

  await using screen = await render(<BotChatRailAndConnectorsHarness />, { router: false });

  // 1. Composer tools trigger renders with amber warning badge count = 2
  const toolsTrigger = screen.container.querySelector(
    "button[data-chat-tools-trigger]",
  ) as HTMLButtonElement;
  await expect.element(toolsTrigger).toBeVisible();
  expect(toolsTrigger.getAttribute("data-chat-tools-indicator-tone")).toBe("warning");
  const triggerBadge = toolsTrigger.querySelector(
    "[data-chat-tools-indicator-badge]",
  ) as HTMLElement;
  await expect.element(triggerBadge).toBeVisible();
  await expect.element(triggerBadge).toHaveTextContent("2");

  // 2. Open menu -> Connectors item shows warning badge count = 2
  await userEvent.click(toolsTrigger);
  const connectorsItem = page
    .getByRole("menuitem", { name: /Connectors|连接器/ })
    .element() as HTMLElement;
  await expect.element(connectorsItem).toBeVisible();
  expect(connectorsItem.getAttribute("data-botvis-rail-item")).toBe("connectors");
  expect(connectorsItem.getAttribute("data-botvis-connector-warning-count")).toBe("2");
  const badge = connectorsItem.querySelector(
    '[data-botvis-rail-badge-tone="warning"]',
  ) as HTMLElement;
  await expect.element(badge).toBeVisible();
  await expect.element(badge).toHaveTextContent("2");

  // 3. Click connectors menu item -> opens BotConnectorsPanel right beside chat
  await userEvent.click(connectorsItem);

  const panel = screen.container.querySelector("[data-botvis-bot-connectors-pane]") as HTMLElement;
  await expect.element(panel).toBeVisible();
  await expect
    .element(panel.querySelector('[data-botvis-connectors-gap-badge="2"]') as HTMLElement)
    .toBeVisible();
  const warningBox = panel.querySelector("[data-botvis-connectors-warning-box]") as HTMLElement;
  await expect.element(warningBox).toBeVisible();
  expect(warningBox.textContent).toContain("当前 Bot 有 2/3 项连接器尚未配置或不存在");

  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/bot-chat-rail-connectors-panel.png`,
      fullPage: true,
    });
  }

  // 3. Edit Per-Bot model override directly inside right panel -> persists via api.updateBot
  const modelSelect = panel.querySelector(
    'select[data-bot-capability-model-select="image.generate"]',
  ) as HTMLSelectElement;
  await expect.element(modelSelect).toBeVisible();
  await userEvent.selectOptions(modelSelect, "gpt-image-2.6-flare");
  expect(mockUpdateBot).toHaveBeenCalledWith(
    "bot-video-ops",
    expect.objectContaining({
      capabilityModelOverrides: expect.objectContaining({
        "image.generate": expect.objectContaining({ model: "gpt-image-2.6-flare" }),
      }),
    }),
  );

  // 4. Click "立即配置密钥 / 通道" on unconfigured Feishu slot -> opens credential dialog in place
  const configBtn = panel.querySelector(
    'button[data-configure-connector-slot="docs.feishu"]',
  ) as HTMLButtonElement;
  await expect.element(configBtn).toBeVisible();
  await userEvent.click(configBtn);
  await expect.element(page.getByText("飞书文档 / 多维表格").first()).toBeVisible();
});
