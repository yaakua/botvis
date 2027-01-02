import { useEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import type {
  BotvisAccountState,
  BotvisAccountUsageQuery,
  BotvisAccountUsageResponse,
  BotvisBillingCatalog,
} from "@botvis/web/api";

import "~/index.css";

import { render } from "../../../test/render";

const mockAccount: BotvisAccountState = {
  connected: true,
  authType: "desktop_oauth",
  webUrl: "https://botvis.dev",
  gatewayUrl: "https://tokenapi.youidian.com",
  sessionId: "sess_demo_1",
  expiresAt: null,
  user: {
    id: "user_demo_1",
    name: "杨奎",
    email: "yangkui@botvis.dev",
    avatarUrl: null,
  },
  role: "admin",
  developerApplication: null,
  developerApplyUrl: "https://botvis.dev/account",
  wallet: {
    balanceCredits: 9428,
    frozenCredits: 0,
    lifetimeRecharged: 10500,
    lifetimeSpent: 1072,
    dailyLimitCredits: 50000,
    sessionDailyCreditLimit: null,
    spentTodayCredits: 186,
    sessionSpentTodayCredits: 186,
    updatedAt: "2026-12-24T02:00:00.000Z",
    nextExpiring: null,
    lots: [],
  },
  lastSyncedAt: "2026-12-24T02:00:00.000Z",
  lastError: null,
  rechargeUrl: "https://botvis.dev/zh/credits",
  sessionsManageUrl: "https://botvis.dev/account",
};

const mockCatalog: BotvisBillingCatalog = {
  fixedCreditsPerCny: 100,
  freeTrial: { credits: 500, validityDays: 30, valueCny: 5 },
  packages: [
    {
      productCode: "botvis_credits_10",
      label: "入门体验包",
      credits: 1000,
      baseCredits: 1000,
      bonusPercent: 0,
      priceCny: 10,
      priceUsd: 1.5,
      amountMinorCny: 1000,
      amountMinorUsd: 150,
      validityDays: 365,
    },
    {
      productCode: "botvis_credits_100",
      label: "标准开发包",
      credits: 10000,
      baseCredits: 10000,
      bonusPercent: 0,
      priceCny: 100,
      priceUsd: 14,
      amountMinorCny: 10000,
      amountMinorUsd: 1400,
      validityDays: 365,
    },
    {
      productCode: "botvis_credits_500",
      label: "团队高频包",
      credits: 52500,
      baseCredits: 50000,
      bonusPercent: 5,
      priceCny: 500,
      priceUsd: 70,
      amountMinorCny: 50000,
      amountMinorUsd: 7000,
      validityDays: 365,
      popular: true,
      badge: "+5%",
    },
  ],
  fetchedAt: "2026-12-24T02:00:00.000Z",
  source: "remote",
  error: null,
};

const allUsageItems: BotvisAccountUsageResponse["items"] = [
  {
    id: 501,
    requestId: "req_llm_9a28f1c0",
    category: "llm",
    model: "gpt-5.4-mini",
    capabilityCode: null,
    billingMode: "token",
    creditsCost: 0.45,
    inputTokens: 3200,
    outputTokens: 860,
    cacheReadTokens: 1200,
    cacheCreationTokens: 0,
    totalTokens: 5260,
    imageCount: 0,
    imageSize: null,
    videoCount: 0,
    videoResolution: null,
    videoDurationSeconds: null,
    durationMs: 1420,
    createdAt: "2026-12-24T01:52:00.000Z",
  },
  {
    id: 502,
    requestId: "req_img_7b12c4e9",
    category: "image",
    model: "gpt-image-2.6-flare",
    capabilityCode: "image.generate",
    billingMode: "image",
    creditsCost: 57,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 0,
    imageCount: 1,
    imageSize: "2K",
    videoCount: 0,
    videoResolution: null,
    videoDurationSeconds: null,
    durationMs: 6800,
    createdAt: "2026-12-24T01:15:00.000Z",
  },
  {
    id: 503,
    requestId: "req_vid_3d01e8aa",
    category: "video",
    model: "seedance_2.0_fast",
    capabilityCode: "video.generate",
    billingMode: "video",
    creditsCost: 128,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 0,
    imageCount: 0,
    imageSize: null,
    videoCount: 1,
    videoResolution: "1080p",
    videoDurationSeconds: 5,
    durationMs: 19400,
    createdAt: "2026-12-23T14:20:00.000Z",
  },
  {
    id: 504,
    requestId: "req_tts_8f40b211",
    category: "other",
    model: "speech-02-hd",
    capabilityCode: "audio.tts",
    billingMode: "per_request",
    creditsCost: 12,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 0,
    imageCount: 0,
    imageSize: null,
    videoCount: 0,
    videoResolution: null,
    videoDurationSeconds: null,
    durationMs: 2100,
    createdAt: "2026-12-22T09:10:00.000Z",
  },
];

const mockGetCreditUsageHistory = vi.fn(
  async (query: BotvisAccountUsageQuery = {}): Promise<BotvisAccountUsageResponse> => {
    const days = query.days ?? 7;
    const category = query.category ?? "all";
    const items =
      category === "all"
        ? allUsageItems
        : allUsageItems.filter((item) => item.category === category);
    const totalCreditsSpent =
      Math.round(items.reduce((acc, item) => acc + item.creditsCost, 0) * 100) / 100;
    const totalTokens = items.reduce((acc, item) => acc + item.totalTokens, 0);
    return {
      userId: "user_demo_1",
      since: "2026-12-18T00:00:00.000Z",
      until: "2026-12-24T02:00:00.000Z",
      summary: {
        days,
        category,
        totalCreditsSpent,
        totalRequests: items.length,
        totalInputTokens: items.reduce((acc, i) => acc + i.inputTokens, 0),
        totalOutputTokens: items.reduce((acc, i) => acc + i.outputTokens, 0),
        totalCacheTokens: items.reduce((acc, i) => acc + i.cacheReadTokens, 0),
        totalTokens,
        daily: [
          { date: "2026-12-18", requests: 2, creditsSpent: 18.5, totalTokens: 8200 },
          { date: "2026-12-19", requests: 0, creditsSpent: 0, totalTokens: 0 },
          { date: "2026-12-20", requests: 5, creditsSpent: 64.2, totalTokens: 19400 },
          { date: "2026-12-21", requests: 3, creditsSpent: 42, totalTokens: 11200 },
          { date: "2026-12-22", requests: 4, creditsSpent: 12, totalTokens: 3200 },
          { date: "2026-12-23", requests: 6, creditsSpent: 128, totalTokens: 15800 },
          { date: "2026-12-24", requests: 2, creditsSpent: 57.45, totalTokens: 5260 },
        ],
      },
      items,
      pagination: {
        page: query.page ?? 1,
        pageSize: query.pageSize ?? 20,
        total: items.length,
        hasMore: false,
      },
      orders: [
        {
          id: "ord_20261220_01",
          productCode: "botvis_credits_100",
          creditsGranted: 10000,
          amountMinor: 10000,
          currency: "CNY",
          status: "paid",
          createdAt: "2026-12-20T08:30:00.000Z",
          paidAt: "2026-12-20T08:31:00.000Z",
        },
      ],
    };
  },
);

const mockApi = {
  getAccountState: vi.fn(async () => mockAccount),
  getBillingCatalog: vi.fn(async () => mockCatalog),
  getCapabilitiesCatalog: vi.fn(async () => ({
    catalog: {
      gatewayUrl: "https://tokenapi.youidian.com",
      baseCreditsPerCny: 100,
      capabilities: [],
      fetchedAt: "2026-12-24T02:00:00.000Z",
      error: null,
    },
    config: { slots: {} },
  })),
  getModelPricingTable: vi.fn(async () => null),
  getFeishuConnectorConfig: vi.fn(async () => null),
  getCreditUsageHistory: mockGetCreditUsageHistory,
  refreshAccountWallet: vi.fn(async () => mockAccount),
};

vi.mock("@botvis/web/context", () => ({
  useBotvisApi: () => mockApi,
  useBotvisEnvironmentId: () => null,
  useBotvisRefreshEffect: (fn: () => void) => {
    useEffect(() => {
      fn();
    }, [fn]);
  },
  syncBotvisAccountSummary: vi.fn(),
  bumpBotvisEventVersion: vi.fn(),
  openBotvisCreditTopupModal: vi.fn(),
  openBotvisWelcomeOnboarding: vi.fn(),
}));

vi.mock("@botvis/web/i18n", () => ({
  useBotvisLocale: () => "zh" as const,
  useBotvisText: () => (_en: string, zh: string) => zh,
}));

const { BotvisAccountGatewaySettingsPage } = await import("@botvis/web/account-settings");

it("renders Account Center tabs and displays 7-day credit usage history, category filtering, and recharge orders", async () => {
  mockGetCreditUsageHistory.mockClear();
  await page.viewport(1280, 900);

  await using screen = await render(
    <div className="min-h-screen bg-background text-foreground">
      <BotvisAccountGatewaySettingsPage />
    </div>,
    { router: false }, // standalone account settings page test does not read router params
  );

  // Trigger initial load in mocked refresh effect by waiting for account balance
  await expect.element(screen.getByTestId("account-center-tabs")).toBeVisible();
  await expect.element(screen.getByTestId("account-tab-overview")).toBeVisible();
  await expect.element(screen.getByTestId("account-tab-usage")).toBeVisible();
  await expect.element(screen.getByTestId("account-tab-pricing")).toBeVisible();
  await expect.element(screen.getByTestId("account-tab-connectors")).not.toBeInTheDocument();

  const screenshotDir =
    (import.meta.env.VITE_ACCOUNT_SCREENSHOT_DIR as string | undefined) ||
    (typeof process !== "undefined" ? process.env.ACCOUNT_SCREENSHOT_DIR : undefined);

  // Switch to Usage History tab (defaults to 7 days)
  await userEvent.click(screen.getByTestId("account-tab-usage"));
  await expect.element(screen.getByTestId("credit-usage-history-panel")).toBeVisible();
  await expect
    .element(screen.getByTestId("usage-summary-credits"))
    .toHaveTextContent("-197.45 积分");
  await expect.element(screen.getByText("gpt-5.4-mini")).toBeVisible();
  await expect.element(screen.getByText("gpt-image-2.6-flare")).toBeVisible();
  await expect.element(screen.getByText("seedance_2.0_fast")).toBeVisible();

  if (screenshotDir) {
    await page.screenshot({ path: `${screenshotDir}/account-usage-7d.png`, fullPage: true });
  }

  // Filter by LLM category
  await userEvent.click(screen.getByTestId("usage-category-llm"));
  await expect.element(screen.getByTestId("usage-summary-credits")).toHaveTextContent("-0.45 积分");
  expect(mockGetCreditUsageHistory).toHaveBeenCalledWith(
    expect.objectContaining({ days: 7, category: "llm", page: 1 }),
  );

  // Switch back to all and switch to Recharge Orders sub-tab
  await userEvent.click(screen.getByTestId("usage-subtab-orders"));
  await expect.element(screen.getByTestId("usage-orders-list")).toBeVisible();
  await expect.element(screen.getByText("botvis_credits_100")).toBeVisible();

  if (screenshotDir) {
    await expect.element(screen.getByTestId("usage-subtab-orders")).toHaveClass("bg-primary");
    await page.screenshot({ path: `${screenshotDir}/account-usage-orders.png`, fullPage: true });
  }

  // Switch back to Overview tab to capture full Account + Top-Up layout
  await userEvent.click(screen.getByTestId("account-tab-overview"));
  await expect.element(screen.getByTestId("botvis-credit-topup-panel")).toBeVisible();

  if (screenshotDir) {
    await page.screenshot({ path: `${screenshotDir}/account-overview.png`, fullPage: true });
  }
});
