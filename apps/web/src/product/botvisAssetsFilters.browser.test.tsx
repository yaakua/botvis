import type { BotRosterItem } from "@botvis/web/api";
import { GTProvider } from "gt-react";
import { type ComponentProps, useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";

const mockListAssets = vi.fn();
const mockFetchMediaBlob = vi.fn();
const mockApi = {
  listAssets: mockListAssets,
  getAssetHubStatus: vi.fn().mockResolvedValue({ stagingRetentionDays: 14 }),
  assetContentUrl: (id: string) => `/api/extensions/botvis.core/assets/${id}/content`,
  fetchMediaBlob: mockFetchMediaBlob,
  updateAsset: vi.fn(),
  deleteAsset: vi.fn(),
  saveAssetToPermanent: vi.fn(),
  purgeStagingAssets: vi.fn(),
  downloadAssetsBundle: vi.fn(),
  relayAssetToBot: vi.fn(),
  requestAssetFeishuSync: vi.fn(),
};
const mockStore = {
  bots: [],
  conversations: [],
};

vi.mock("@botvis/web/context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@botvis/web/context")>();
  return {
    ...actual,
    locateBotvisAssetConversation: vi.fn(),
    quoteBotvisAssetInComposer: vi.fn(),
    selectBotvisBot: vi.fn(),
    selectBotvisConversation: vi.fn(),
    setBotvisDraftConversation: vi.fn(),
    setBotvisSettingsOpen: vi.fn(),
    setBotvisWorkspaceMode: vi.fn(),
    useBotvisApi: () => mockApi,
    useBotvisRefreshEffect: (fn: () => void | Promise<void>) => {
      useEffect(() => {
        void fn();
      }, [fn]);
    },
    useBotvisStore: () => mockStore,
  };
});

import { BotvisAssetsContent } from "@botvis/web/assets-view";

type TestConversations = NonNullable<ComponentProps<typeof BotvisAssetsContent>["conversations"]>;

const SAMPLE_BOTS: ReadonlyArray<BotRosterItem> = [
  {
    id: "bot-ops",
    name: "统一站点运维",
    enabled: true,
    avatar: "drop:navy",
    customRoleLabel: "站点巡检与 SEO",
    description: "监控 7 台服务器、健康检查与 Plausible 数据日报",
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 0,
    lastRunStatus: null,
  },
  {
    id: "bot-yinzi",
    name: "音子 AI 助手",
    enabled: true,
    avatar: "cloud:teal",
    customRoleLabel: "海外下载与音视频",
    description: "每日巡检海外解析服务与错误告警",
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 0,
    lastRunStatus: null,
  },
  {
    id: "bot-media",
    name: "短视频工厂",
    enabled: true,
    avatar: "circle:yellow",
    customRoleLabel: "脚本与视觉成片",
    description: "生成商品主图、Shorts 与双语配音",
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 0,
    lastRunStatus: null,
  },
  {
    id: "bot-growth",
    name: "出海增长参谋",
    enabled: true,
    avatar: "triangle:coral",
    customRoleLabel: "社媒矩阵与投放",
    description: "统筹 YouTube 矩阵、外链规划与留存复盘",
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 0,
    lastRunStatus: null,
  },
];

const SAMPLE_CONVERSATIONS: TestConversations = [
  {
    id: "conv-1",
    botId: "bot-ops",
    title: "ps5emulation.com · 20261215 改版复盘（SEO/停留/AdSense）",
    scope: "bot",
    projectId: null,
    createdAt: "2026-12-24T02:20:00.000Z",
    updatedAt: "2026-12-24T02:30:00.000Z",
    lastMessageAt: "2026-12-24T02:30:00.000Z",
  },
  {
    id: "conv-2",
    botId: "bot-ops",
    title: "imgto.link · 12 月 12 日改版日常复查（已有日报则跳过）",
    scope: "bot",
    projectId: null,
    createdAt: "2026-12-24T02:10:00.000Z",
    updatedAt: "2026-12-24T02:20:00.000Z",
    lastMessageAt: "2026-12-24T02:20:00.000Z",
  },
  {
    id: "conv-3",
    botId: "bot-media",
    title: "B站每日上午（10:00-10:55 动态）自动发布 1 条 PAH 已过审视频",
    scope: "bot",
    projectId: null,
    createdAt: "2026-12-24T02:00:00.000Z",
    updatedAt: "2026-12-24T02:10:00.000Z",
    lastMessageAt: "2026-12-24T02:10:00.000Z",
  },
  {
    id: "conv-4",
    botId: "bot-ops",
    title: "7 台服务器巡检 · 执行结果核对",
    scope: "bot",
    projectId: null,
    createdAt: "2026-12-24T01:55:00.000Z",
    updatedAt: "2026-12-24T02:05:00.000Z",
    lastMessageAt: "2026-12-24T02:05:00.000Z",
  },
  {
    id: "conv-5",
    botId: "bot-ops",
    title: "Free Vocal Remover 生产可用性与核心接口巡检",
    scope: "bot",
    projectId: null,
    createdAt: "2026-12-24T01:50:00.000Z",
    updatedAt: "2026-12-24T02:00:00.000Z",
    lastMessageAt: "2026-12-24T02:00:00.000Z",
  },
  {
    id: "conv-6",
    botId: "bot-yinzi",
    title: "音子 AI · 海外下载每日错误与服务巡检",
    scope: "bot",
    projectId: null,
    createdAt: "2026-12-24T01:20:00.000Z",
    updatedAt: "2026-12-24T01:30:00.000Z",
    lastMessageAt: "2026-12-24T01:30:00.000Z",
  },
  {
    id: "conv-7",
    botId: "bot-growth",
    title: "gamertagcraft.com 冷启动自有相关游戏站群外链规划与添加",
    scope: "bot",
    projectId: null,
    createdAt: "2026-12-23T23:00:00.000Z",
    updatedAt: "2026-12-23T23:30:00.000Z",
    lastMessageAt: "2026-12-23T23:30:00.000Z",
  },
  {
    id: "conv-8",
    botId: "bot-growth",
    title: "YouTube 矩阵 · @TaisMulcahey 早中晚动态错峰发布",
    scope: "bot",
    projectId: null,
    createdAt: "2026-12-23T22:00:00.000Z",
    updatedAt: "2026-12-23T22:30:00.000Z",
    lastMessageAt: "2026-12-23T22:30:00.000Z",
  },
];

const SAMPLE_ASSETS = [
  {
    id: "asset-1",
    botId: "bot-yinzi",
    conversationId: "conv-6",
    messageId: "msg-1",
    kind: "markdown",
    status: "draft",
    lifecycle: "saved",
    expiresAt: null,
    byteSize: 2048,
    title: "音子 AI (yinziai-v3) 当日海外下载与解析服务巡检简报",
    mimeType: "text/markdown",
    contentText:
      "## 音子 AI (yinziai-v3) 海外下载与解析服务巡检简报\n\n**巡检结论**：正常，核心节点响应稳定。\n**统计窗口**：最近 24 小时（Asia/Shanghai）",
    tags: [],
    feishuSync: { status: "idle" },
    createdAt: "2026-12-24T01:30:00.000Z",
    updatedAt: "2026-12-24T01:30:00.000Z",
  },
  {
    id: "asset-2",
    botId: "bot-ops",
    conversationId: "conv-1",
    messageId: "msg-2",
    kind: "markdown",
    status: "approved",
    lifecycle: "saved",
    expiresAt: null,
    byteSize: 4096,
    title: "ps5emulation.com 改版复盘报告",
    mimeType: "text/markdown",
    contentText: "## SEO 与停留复盘\n\n核心落地页跳出率下降 11.4%，自然搜索点击量周环比 +18.2%。",
    tags: [],
    feishuSync: { status: "idle" },
    createdAt: "2026-12-24T02:30:00.000Z",
    updatedAt: "2026-12-24T02:30:00.000Z",
  },
  {
    id: "asset-3",
    botId: "bot-media",
    conversationId: "conv-3",
    messageId: "msg-3",
    kind: "document",
    status: "draft",
    lifecycle: "staging",
    expiresAt: "2027-01-07T02:30:00.000Z",
    byteSize: 328_400,
    title: "2026 Q4 带货短视频脚本与数据复盘.pdf",
    mimeType: "application/pdf",
    localPath: "/tmp/q4-review.pdf",
    tags: [],
    feishuSync: { status: "idle" },
    createdAt: "2026-12-24T02:10:00.000Z",
    updatedAt: "2026-12-24T02:10:00.000Z",
  },
];

describe("BotvisAssetsContent filter controls", () => {
  it("opens the Bot picker modal with icons and names, and searches older conversations inside the dropdown", async () => {
    await page.viewport(1280, 820);
    mockListAssets.mockReset();
    mockListAssets.mockImplementation(async (filter?: { lifecycle?: string }) => {
      if (filter?.lifecycle === "staging") {
        return SAMPLE_ASSETS.filter((item) => item.lifecycle === "staging");
      }
      if (filter?.lifecycle === "saved") {
        return SAMPLE_ASSETS.filter((item) => item.lifecycle === "saved");
      }
      return SAMPLE_ASSETS;
    });

    await using screen = await render(
      <GTProvider locale="zh" translations={{}}>
        <div className="min-h-screen bg-background p-4">
          <BotvisAssetsContent bots={SAMPLE_BOTS} conversations={SAMPLE_CONVERSATIONS} />
        </div>
      </GTProvider>,
      { router: "/botvis/assets" },
    );

    // Default tab is 待归档 (first tab) with the primary 保存到资产 action immediately visible
    await expect.element(screen.getByRole("button", { name: /^待归档/ })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "保存到资产" })).toBeVisible();
    const tabButtons = Array.from(screen.container.querySelectorAll("button"))
      .map((btn) => btn.textContent?.trim() ?? "")
      .filter((text) => text.startsWith("待归档") || text.startsWith("正式资产"));
    expect(tabButtons[0]).toMatch(/^待归档/);
    expect(tabButtons[1]).toMatch(/^正式资产/);

    await userEvent.click(screen.getByRole("button", { name: /^正式资产/ }));
    await expect.element(screen.getByText("永久保留")).toBeVisible();

    // 1. Open conversation popover: shows only the 6 most recent conversations + search hint
    const convTrigger = screen.container.querySelector<HTMLButtonElement>(
      "[data-botvis-assets-conversation-filter]",
    );
    expect(convTrigger).not.toBeNull();
    await userEvent.click(convTrigger!);

    await expect.element(page.getByText("最近会话")).toBeVisible();
    await expect
      .element(page.getByText("ps5emulation.com · 20261215 改版复盘（SEO/停留/AdSense）"))
      .toBeVisible();
    await expect.element(page.getByText(/另有 2 个历史会话/)).toBeVisible();
    await expect
      .element(page.getByText("gamertagcraft.com 冷启动自有相关游戏站群外链规划与添加"))
      .not.toBeInTheDocument();

    // 2. Search for an older conversation beyond the recent cap
    const convSearchInput = page.getByPlaceholder("搜索会话名称...");
    await userEvent.type(convSearchInput, "gamertagcraft");
    const olderResult = page.getByText("gamertagcraft.com 冷启动自有相关游戏站群外链规划与添加");
    await expect.element(olderResult).toBeVisible();
    await userEvent.click(olderResult);

    await expect
      .element(page.elementLocator(convTrigger!))
      .toHaveTextContent("gamertagcraft.com 冷启动自有相关游戏站群外链规划与添加");

    // 3. Open Bot picker modal (instead of a dropdown) showing Bot icons and names
    const botTrigger = screen.container.querySelector<HTMLButtonElement>(
      "[data-botvis-assets-bot-filter]",
    );
    expect(botTrigger).not.toBeNull();
    await userEvent.click(botTrigger!);

    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText("选择 Bot")).toBeVisible();
    await expect.element(dialog.getByText("音子 AI 助手")).toBeVisible();
    await expect.element(dialog.getByText("短视频工厂")).toBeVisible();

    // Select a Bot and verify trigger updates and incompatible conversation filter resets
    await userEvent.click(dialog.getByRole("button", { name: /音子 AI 助手/ }));
    await expect.element(page.elementLocator(botTrigger!)).toHaveTextContent("音子 AI 助手");
    await expect.element(page.elementLocator(convTrigger!)).toHaveTextContent("全部会话");
  });

  it("falls back to authenticated fetch blob preview when direct media load fails and hints first video frame", async () => {
    const svgBlob = new Blob(
      [
        `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#2563eb"/><text x="20" y="96" fill="#fff" font-size="22">Preview OK</text></svg>`,
      ],
      { type: "image/svg+xml" },
    );
    mockFetchMediaBlob.mockReset();
    mockFetchMediaBlob.mockResolvedValue(svgBlob);

    mockListAssets.mockReset();
    mockListAssets.mockResolvedValue([
      {
        id: "asset-img-preview",
        title: "qa_contact_sheet.png",
        kind: "image",
        status: "draft",
        lifecycle: "staging",
        expiresAt: "2027-01-07T00:00:00Z",
        savedAt: null,
        hubAssetId: null,
        mimeType: "image/png",
        botId: "bot-video",
        conversationId: "conv-1",
        messageId: "msg-1",
        runId: null,
        parentAssetId: null,
        capabilityCode: null,
        modelCode: null,
        sourceUrl: null,
        localPath: "/tmp/qa_contact_sheet.png",
        relativePath: "staging/asset-img-preview.png",
        byteSize: 1_048_576,
        sha256: null,
        previewText: null,
        contentText: null,
        tags: [],
        metadata: {},
        feishuSync: { status: "idle" },
        createdAt: "2026-12-24T06:13:00Z",
        updatedAt: "2026-12-24T06:13:00Z",
      },
      {
        id: "asset-vid-preview",
        title: "botvis_memory_bilibili_4k_zh.mp4",
        kind: "video",
        status: "draft",
        lifecycle: "staging",
        expiresAt: "2027-01-07T00:00:00Z",
        savedAt: null,
        hubAssetId: null,
        mimeType: "video/mp4",
        botId: "bot-video",
        conversationId: "conv-1",
        messageId: "msg-2",
        runId: null,
        parentAssetId: null,
        capabilityCode: null,
        modelCode: null,
        sourceUrl: null,
        localPath: "/tmp/botvis_memory_bilibili_4k_zh.mp4",
        relativePath: "staging/asset-vid-preview.mp4",
        byteSize: 35_500_000,
        sha256: null,
        previewText: null,
        contentText: null,
        tags: [],
        metadata: {},
        feishuSync: { status: "idle" },
        createdAt: "2026-12-24T06:13:00Z",
        updatedAt: "2026-12-24T06:13:00Z",
      },
    ]);

    await using screen = await render(
      <GTProvider locale="zh" translations={{}}>
        <div className="min-h-screen bg-background p-4">
          <BotvisAssetsContent bots={SAMPLE_BOTS} conversations={SAMPLE_CONVERSATIONS} />
        </div>
      </GTProvider>,
      { router: "/botvis/assets" },
    );

    await vi.waitFor(() => {
      const img = screen.container.querySelector<HTMLImageElement>(
        'img[alt="qa_contact_sheet.png"]',
      );
      expect(img).not.toBeNull();
      expect(img!.src.startsWith("blob:")).toBe(true);
      expect(img!.complete && img!.naturalWidth > 0).toBe(true);
    });
    expect(mockFetchMediaBlob).toHaveBeenCalledWith(
      "/api/extensions/botvis.core/assets/asset-img-preview/content",
      expect.any(AbortSignal),
    );

    const video = screen.container.querySelector<HTMLVideoElement>("video");
    expect(video).not.toBeNull();
    expect(video!.playsInline).toBe(true);
    expect(video!.getAttribute("src")).toContain("#t=0.001");
  });
});
