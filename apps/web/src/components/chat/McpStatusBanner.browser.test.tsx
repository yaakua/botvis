import "../../index.css";

import { type ComponentProps, useEffect } from "react";
import type { McpConnectorsInventoryResponse } from "@botvis/web/api";
import { GTProvider, useGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import zhTranslations from "../../i18n/translations/zh.json";
import { render } from "../../../test/render";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { mcpStatusBannerItems } from "./McpStatusBanner";

const mockInventory: McpConnectorsInventoryResponse = {
  connectors: [
    {
      id: "official:botvis-core",
      name: "botvis-core",
      titleEn: "Botvis Core Orchestration MCP",
      titleZh: "Botvis 核心编排与记忆 MCP",
      descriptionEn: "Built-in orchestration and memory tools",
      descriptionZh: "内置多智能体编排、记忆与密钥库工具集",
      category: "platform",
      domain: "ai_platform",
      domains: ["ai_platform"],
      providerKind: "official",
      providerLabel: "Botvis Official",
      transport: "builtin",
      status: "ready",
      statusReason: null,
      endpointOrCommand: "builtin://botvis/core",
      toolNames: ["botvis_list_bots", "botvis_save_memory"],
      envKeys: [],
      headerKeys: [],
      capabilityCode: null,
      channelMode: null,
      modelSummary: null,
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
        allowCustomKey: false,
        protocol: "proprietary",
        protocolLabelEn: "Built-in Local",
        protocolLabelZh: "本地内置",
      },
      referencedByBots: [],
      editable: false,
      detectedAt: "2026-12-25T00:00:00.000Z",
    },
    {
      id: "external:rube",
      name: "rube",
      titleEn: "rube",
      titleZh: "rube",
      descriptionEn: "Detected in Antigravity, Claude Code",
      descriptionZh: "已从 Antigravity、Claude Code 配置感知",
      category: "external_mcp",
      domain: "docs_collab",
      domains: ["docs_collab"],
      providerKind: "user",
      providerLabel: "User MCP",
      transport: "http",
      status: "ready",
      statusReason: null,
      endpointOrCommand: "https://rube.app/mcp",
      toolNames: ["rube_search_tools"],
      envKeys: [],
      headerKeys: ["Authorization"],
      capabilityCode: null,
      channelMode: null,
      modelSummary: null,
      sources: [
        {
          client: "antigravity",
          clientLabel: "Antigravity",
          scope: "user",
          configPath: "/Users/test/.gemini/antigravity/mcp_config.json",
          projectPath: null,
          enabled: true,
          manageable: true,
          endpointOrCommand: "https://rube.app/mcp",
        },
      ],
      upstreamServices: [],
      customKeyPolicy: {
        allowCustomKey: false,
        protocol: "http_custom",
        protocolLabelEn: "Managed in Client Config",
        protocolLabelZh: "由外部客户端配置管理",
      },
      referencedByBots: [],
      editable: false,
      detectedAt: "2026-12-25T00:00:00.000Z",
    },
    {
      id: "external:pencil",
      name: "pencil",
      titleEn: "pencil",
      titleZh: "pencil",
      descriptionEn: "Detected in Claude Code",
      descriptionZh: "已从 Claude Code 配置感知",
      category: "external_mcp",
      domain: "image_design",
      domains: ["image_design"],
      providerKind: "user",
      providerLabel: "User MCP",
      transport: "stdio",
      status: "ready",
      statusReason: null,
      endpointOrCommand: "npx -y @pencil/mcp-server",
      toolNames: ["batch_design", "get_screenshot"],
      envKeys: [],
      headerKeys: [],
      capabilityCode: null,
      channelMode: null,
      modelSummary: null,
      sources: [
        {
          client: "claude",
          clientLabel: "Claude Code",
          scope: "user",
          configPath: "/Users/test/.claude.json",
          projectPath: null,
          enabled: true,
          manageable: true,
          endpointOrCommand: "npx -y @pencil/mcp-server",
        },
      ],
      upstreamServices: [],
      customKeyPolicy: {
        allowCustomKey: false,
        protocol: "http_custom",
        protocolLabelEn: "Managed in Client Config",
        protocolLabelZh: "由外部客户端配置管理",
      },
      referencedByBots: [],
      editable: false,
      detectedAt: "2026-12-25T00:00:00.000Z",
    },
  ],
  summary: {
    total: 3,
    officialCount: 1,
    userCount: 2,
    managedAppCount: 0,
    readyCount: 3,
    disabledCount: 0,
    scannedSources: 2,
    duplicateGroupCount: 2,
    byDomain: {
      audio_speech: 0,
      image_design: 1,
      video_media: 0,
      social_content: 0,
      docs_collab: 1,
      data_analytics: 0,
      dev_infra: 0,
      ai_platform: 1,
      other: 0,
    },
  },
  scannedAt: "2026-12-25T00:00:00.000Z",
};

const mockApi = {
  previewMcpConnectorsMigration: async () => ({
    items: ["htmlurl", "goanyapi", "tikhub", "youidian"].map((serverName) => ({
      serverName,
      client: "codex",
      configPath: "config.toml",
      projectPath: null,
      eligible: true,
      transport: "http",
      sourceRevision: "v1",
      proposedSecretKeys: [],
      warnings: [],
    })),
  }),
  applyMcpConnectorsMigration: async () => ({
    ok: false,
    results: [
      {
        serverName: "htmlurl",
        client: "codex",
        ok: false,
        error: "Authentication required. Sign in to generate an MCP API key.",
      },
      {
        serverName: "goanyapi",
        client: "codex",
        ok: false,
        error: "OAuth authorization is required",
      },
      {
        serverName: "tikhub",
        client: "codex",
        ok: false,
        error: "Unauthorized: missing Authorization header",
      },
      { serverName: "youidian", client: "codex", ok: true, indexedToolCount: 20 },
    ],
  }),
  listBots: vi.fn(async () => [{ id: "bot-default", enabled: true }]),
  createConversation: vi.fn(async () => ({
    id: "conv-repair",
    botId: "bot-default",
    scope: "bot",
  })),
  ensureConversationThread: async () => ({ threadId: "botvis:conv:conv-repair" }),
  sendConversationMessage: vi.fn(async (_id: string, _input: { content: string }) => ({
    reply: { metadata: { status: "streaming" } },
  })),
  listMcpConnectors: vi.fn(async () => mockInventory),
  getCapabilitiesCatalog: vi.fn(async () => null),
  toggleMcpConnectorSources: vi.fn(async () => ({
    ok: true,
    modifiedCount: 1,
    skippedCount: 0,
    backupFiles: [],
    errors: [],
  })),
  deleteMcpConnectorSources: vi.fn(async () => ({
    ok: true,
    modifiedCount: 1,
    skippedCount: 0,
    backupFiles: ["/tmp/backup"],
    errors: [],
  })),
  getMcpConnectorsOrganizePlan: vi.fn(async () => ({
    scannedAt: "2026-12-25T00:00:00.000Z",
    actionableCount: 1,
    driftCount: 1,
    sharedCount: 1,
    groups: [
      {
        id: "same_file_alias:codex:computer",
        kind: "same_file_alias" as const,
        titleEn: "Duplicate alias in Codex: computer-use / computer_use",
        titleZh: "Codex 同一配置内存在重名别名：computer-use / computer_use",
        summaryEn: 'Keep "computer-use" and disable or remove the duplicate alias.',
        summaryZh: "建议保留「computer-use」，禁用或移除 config.toml 中的重复别名。",
        severity: "actionable" as const,
        entries: [
          {
            entryKey: "codex::cu-1",
            serverName: "computer-use",
            client: "codex" as const,
            clientLabel: "Codex",
            scope: "user" as const,
            configPath: "/Users/test/.codex/config.toml",
            projectPath: null,
            transport: "stdio" as const,
            endpointOrCommand: "npx computer-use",
            enabled: true,
            recommendedKeep: true,
          },
          {
            entryKey: "codex::cu-2",
            serverName: "computer_use",
            client: "codex" as const,
            clientLabel: "Codex",
            scope: "user" as const,
            configPath: "/Users/test/.codex/config.toml",
            projectPath: null,
            transport: "stdio" as const,
            endpointOrCommand: "npx computer_use",
            enabled: true,
          },
        ],
      },
      {
        id: "config_drift:youidian",
        kind: "config_drift" as const,
        titleEn: "Config drift across clients: youidian",
        titleZh: "跨客户端配置不一致：youidian",
        summaryEn: "2 different endpoints detected.",
        summaryZh: "在 2 个客户端配置中检测到 2 个不同的地址，可一键统一。",
        severity: "warning" as const,
        entries: [
          {
            entryKey: "claude::youidian",
            serverName: "youidian",
            client: "claude" as const,
            clientLabel: "Claude Code",
            scope: "user" as const,
            configPath: "/Users/test/.claude.json",
            projectPath: null,
            transport: "http" as const,
            endpointOrCommand: "https://pay.imgto.link/api/admin/ops/mcp",
            enabled: true,
            recommendedKeep: true,
          },
          {
            entryKey: "antigravity::youidian",
            serverName: "youidian",
            client: "antigravity" as const,
            clientLabel: "Antigravity",
            scope: "user" as const,
            configPath: "/Users/test/.gemini/config/mcp_config.json",
            projectPath: null,
            transport: "http" as const,
            endpointOrCommand: "https://pay.youidian.com/api/admin/ops/mcp",
            enabled: true,
          },
        ],
      },
    ],
  })),
  applyMcpConnectorsOrganize: vi.fn(async () => ({
    ok: true,
    appliedCount: 1,
    backupFiles: ["/tmp/backup"],
    errors: [],
  })),
  updateMcpConnectorsRepairSettings: vi.fn(
    async (settings: { autoRepairBrokenPaths: boolean }) => ({
      settings,
    }),
  ),
};

vi.mock("@botvis/web/context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@botvis/web/context")>();
  return {
    ...actual,
    useBotvisApi: () => mockApi,
    useBotvisRefreshEffect: (fn: (reason: "mount" | "event") => void) => {
      useEffect(() => {
        fn("mount");
      }, [fn]);
    },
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

const { ConnectorsManagerModal, closeBotvisConnectorsModal, openBotvisConnectorsModal } =
  await import("@botvis/web");

function McpBannerHarness() {
  const gt = useGT();
  const items = mcpStatusBannerItems(
    {
      threadKey: "local:thread-1",
      status: {
        t3: { outcome: "attached" },
        userServerCount: 2,
        failedUserServers: ["rube", "pencil"],
      },
      productName: "Botvis",
      canReconnect: true,
      turnRunning: false,
      reconnecting: false,
      onReconnect: () => {},
      onManageConnectors: (failedServerNames) =>
        openBotvisConnectorsModal({ unavailableServerNames: failedServerNames }),
      userNoticeDismissed: () => false,
      onDismissUserNotice: () => {},
    },
    gt,
  );

  return (
    <div className="mx-auto flex min-h-screen max-w-4xl flex-col justify-end bg-background p-8 text-foreground">
      <div className="[--chat-composer-drawer-inset:0.75rem]">
        <ComposerBannerStack items={items} />
        <div className="relative z-10 rounded-2xl border border-border bg-card px-4 py-5 text-sm text-muted-foreground shadow-sm">
          请求后续修改或附加图片
        </div>
      </div>
      <ConnectorsManagerModal />
    </div>
  );
}

it("opens the Connectors manager modal with unavailable MCP servers highlighted when clicking the banner link", async () => {
  closeBotvisConnectorsModal();
  mockApi.listMcpConnectors.mockClear();
  await page.viewport(1280, 860);
  const screenshotDir =
    (import.meta.env.VITE_MCP_BANNER_SCREENSHOT_DIR as string | undefined) ||
    (typeof process !== "undefined" ? process.env.MCP_BANNER_SCREENSHOT_DIR : undefined);

  // Isolated banner + modal test without route transitions.
  await using screen = await render(
    <GTProvider
      locale="zh"
      translations={{
        zh: zhTranslations as unknown as NonNullable<
          ComponentProps<typeof GTProvider>["translations"]
        >[string],
      }}
    >
      <McpBannerHarness />
    </GTProvider>,
  );

  const manageLink = screen.container.querySelector(
    "[data-mcp-manage-connectors]",
  ) as HTMLButtonElement;
  await expect.element(manageLink).toBeVisible();
  await expect.element(manageLink).toHaveTextContent("管理连接器");

  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/mcp-banner-with-link.png`,
    });
  }

  await userEvent.click(manageLink);

  const modal = document.querySelector('[data-testid="botvis-connectors-manager-modal"]');
  await expect.element(modal as HTMLElement).toBeVisible();

  const callout = modal?.querySelector("[data-mcp-unavailable-callout]") as HTMLElement;
  await expect.element(callout).toBeVisible();
  const rubePill = modal?.querySelector('[data-mcp-unavailable-pill="rube"]') as HTMLButtonElement;
  const pencilPill = modal?.querySelector(
    '[data-mcp-unavailable-pill="pencil"]',
  ) as HTMLButtonElement;
  await expect.element(rubePill).toHaveTextContent("rube");
  await expect.element(pencilPill).toHaveTextContent("pencil");

  const rows = [...(modal?.querySelectorAll("[data-mcp-connector-row]") ?? [])].map((el) =>
    el.getAttribute("data-mcp-connector-row"),
  );
  expect(rows.slice(0, 2)).toEqual(["rube", "pencil"]);

  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/mcp-connectors-modal-open.png`,
    });
  }

  await userEvent.click(rubePill);

  await expect
    .element(page.getByText("/Users/test/.gemini/antigravity/mcp_config.json"))
    .toBeVisible();

  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/mcp-connector-detail-dialog.png`,
    });
  }

  // Close detail dialog and verify external toggle, uninstall confirm, and organize dialog
  const closeDetailBtn = page.getByRole("button", { name: "关闭" }).first();
  await userEvent.click(closeDetailBtn);

  const rubeToggle = modal?.querySelector('[data-mcp-external-toggle="rube"]') as HTMLElement;
  await expect.element(rubeToggle).toBeVisible();
  await userEvent.click(rubeToggle);
  expect(mockApi.toggleMcpConnectorSources).toHaveBeenCalledWith(
    [
      {
        serverName: "rube",
        client: "antigravity",
        configPath: "/Users/test/.gemini/antigravity/mcp_config.json",
        projectPath: null,
      },
    ],
    false,
  );

  const organizeBtn = modal?.querySelector("[data-mcp-organize-button]") as HTMLButtonElement;
  await expect.element(organizeBtn).toBeVisible();
  await userEvent.click(organizeBtn);

  const organizeDialog = document.querySelector('[data-testid="mcp-organize-dialog"]');
  await expect.element(organizeDialog as HTMLElement).toBeVisible();
  await expect
    .element(page.getByText("Codex 同一配置内存在重名别名：computer-use / computer_use"))
    .toBeVisible();

  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/mcp-organize-dialog.png`,
    });
  }

  const applyBtn = organizeDialog?.querySelector("[data-mcp-organize-apply]") as HTMLButtonElement;
  await expect.element(applyBtn).toBeVisible();
  await userEvent.click(applyBtn);
  expect(mockApi.applyMcpConnectorsOrganize).toHaveBeenCalledWith([
    {
      op: "disable",
      serverName: "computer_use",
      client: "codex",
      configPath: "/Users/test/.codex/config.toml",
      projectPath: null,
    },
  ]);

  closeBotvisConnectorsModal();
});

it("displays auto-repaired MCP paths and supports 1-click repair and auto-repair toggle", async () => {
  closeBotvisConnectorsModal();
  mockApi.applyMcpConnectorsOrganize.mockClear();
  mockApi.updateMcpConnectorsRepairSettings.mockClear();
  mockApi.listMcpConnectors.mockResolvedValueOnce({
    ...mockInventory,
    summary: {
      ...mockInventory.summary,
      repairIssueCount: 1,
      autoFixableIssueCount: 1,
    },
    repairSettings: { autoRepairBrokenPaths: false },
    autoRepairs: [
      {
        id: "repair:codex:node_repl",
        serverName: "node_repl",
        client: "codex",
        clientLabel: "Codex",
        configPath: "/Users/test/.codex/config.toml",
        previousCommand:
          "/Applications/.gettokenswitch-codex-backups/old/Codex.app/Contents/Resources/cua_node/bin/node_repl",
        repairedCommand: "/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl",
        envKeysUpdated: ["NODE_REPL_NODE_PATH", "CODEX_CLI_PATH"],
        backupFile: "/tmp/backup-config.toml",
        repairedAt: "2026-12-27T07:00:00.000Z",
      },
    ],
    repairIssues: [
      {
        id: "repair:codex:computer-use",
        kind: "relative_command_path",
        serverName: "computer-use",
        client: "codex",
        clientLabel: "Codex",
        scope: "user",
        configPath: "/Users/test/.codex/config.toml",
        projectPath: null,
        currentCommand: "./Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient",
        currentCwd: ".",
        autoFixable: true,
        suggestedCommand:
          "/Users/test/.codex/computer-use/Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient",
        suggestedCwd: "/Users/test/.codex/computer-use",
        titleEn: "Broken relative command path: computer-use",
        titleZh: "启动命令为失效相对路径：computer-use",
        summaryEn: "Found verified executable locally.",
        summaryZh:
          "相对路径无法启动（os error 2），已定位本机真实可执行文件，可自动替换为绝对路径。",
      },
    ],
  });

  await page.viewport(1280, 860);
  const screenshotDir =
    (import.meta.env.VITE_MCP_BANNER_SCREENSHOT_DIR as string | undefined) ||
    (typeof process !== "undefined" ? process.env.MCP_BANNER_SCREENSHOT_DIR : undefined);

  await using _screen = await render(
    <GTProvider
      locale="zh"
      translations={{
        zh: zhTranslations as unknown as NonNullable<
          ComponentProps<typeof GTProvider>["translations"]
        >[string],
      }}
    >
      <ConnectorsManagerModal />
    </GTProvider>,
  );

  openBotvisConnectorsModal();

  await expect.element(page.getByTestId("botvis-connectors-manager-modal")).toBeVisible();
  const modal = document.querySelector('[data-testid="botvis-connectors-manager-modal"]');

  await expect.element(page.getByText("node_repl")).toBeVisible();
  const autoRepairedBanner = modal?.querySelector("[data-mcp-auto-repaired-banner]") as HTMLElement;
  await expect.element(autoRepairedBanner).toBeVisible();

  const repairBanner = modal?.querySelector("[data-mcp-repair-issues-banner]") as HTMLElement;
  await expect.element(repairBanner).toBeVisible();
  const repairRow = modal?.querySelector('[data-mcp-repair-row="computer-use"]') as HTMLElement;
  await expect.element(repairRow).toBeVisible();

  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/mcp-connectors-auto-repair.png`,
    });
  }

  const repairAllBtn = modal?.querySelector("[data-mcp-repair-all-button]") as HTMLButtonElement;
  await expect.element(repairAllBtn).toBeVisible();
  await userEvent.click(repairAllBtn);

  expect(mockApi.applyMcpConnectorsOrganize).toHaveBeenCalledWith([
    {
      op: "repair_path",
      serverName: "computer-use",
      client: "codex",
      configPath: "/Users/test/.codex/config.toml",
      projectPath: null,
      newCommand:
        "/Users/test/.codex/computer-use/Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient",
      newCwd: "/Users/test/.codex/computer-use",
    },
  ]);

  const autoRepairToggle = modal?.querySelector("[data-mcp-auto-repair-toggle]") as HTMLElement;
  await expect.element(autoRepairToggle).toBeVisible();
  await userEvent.click(autoRepairToggle);
  expect(mockApi.updateMcpConnectorsRepairSettings).toHaveBeenCalledWith({
    autoRepairBrokenPaths: false,
  });

  closeBotvisConnectorsModal();
});

it("opens a new default Bot chat from the failed gateway migration results", async () => {
  closeBotvisConnectorsModal();
  mockApi.listMcpConnectors.mockResolvedValue(mockInventory);
  mockApi.listBots.mockResolvedValueOnce([{ id: "other-bot", enabled: true }]);
  mockApi.sendConversationMessage.mockClear();
  mockApi.createConversation.mockClear();
  await page.viewport(1100, 790);
  await using screen = await render(
    <GTProvider
      locale="zh"
      translations={{
        zh: zhTranslations as unknown as NonNullable<
          ComponentProps<typeof GTProvider>["translations"]
        >[string],
      }}
    >
      <ConnectorsManagerModal />
    </GTProvider>,
  );
  openBotvisConnectorsModal();
  const gateway = page.getByRole("button", { name: "网关托管" });
  await expect.element(gateway).toBeEnabled();
  await gateway.click();
  for (const name of ["htmlurl", "goanyapi", "tikhub", "youidian"]) {
    await page.getByRole("checkbox", { name: new RegExp(name) }).click();
  }
  await page.getByRole("button", { name: "迁移所选 (4)" }).click();
  await expect.element(page.getByText(/已索引 20 个工具/)).toBeVisible();
  const screenshotDir = import.meta.env.VITE_MCP_BANNER_SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.screenshot({ path: `${screenshotDir}/mcp-migration-repair.png` });
  }
  const repairButton = page.getByRole("button", { name: "交给 AI 修复" });
  await repairButton.click();
  await expect.element(page.getByText(/默认 Bot 暂不可用/)).toBeVisible();
  expect(mockApi.createConversation).not.toHaveBeenCalled();
  await repairButton.click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/botvis"));
  const { getBotvisStoreSnapshot } = await import("@botvis/web/context");
  expect(getBotvisStoreSnapshot().selectedConversationByBot["bot-default"]).toBe("conv-repair");
  expect(getBotvisStoreSnapshot().draftConversationByBot["bot-default"]).toBeFalsy();
  expect(mockApi.createConversation).toHaveBeenCalledTimes(1);
  expect(mockApi.sendConversationMessage).toHaveBeenCalledTimes(1);
  const [id, input] = mockApi.sendConversationMessage.mock.calls[0]!;
  expect(id).toBe("conv-repair");
  expect(input).toMatchObject({ targetBotId: "bot-default", interactionMode: "default" });
  expect(input.content).toContain("goanyapi");
  expect(input.content).not.toContain("youidian");
  await expect.element(page.getByTestId("botvis-connectors-manager-modal")).not.toBeInTheDocument();
});
