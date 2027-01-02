import { expect, it, vi } from "vite-plus/test";
import type { ManagedSystem } from "@botvis/contracts";
import "~/index.css";
import type { ComponentProps, ReactNode } from "react";
import { GTProvider } from "gt-react";
import zhTranslations from "~/i18n/translations/zh.json";
import { render } from "../../test/render";
import { ManagedAppLauncher } from "../../../../packages/botvis-web/src/components/ManagedAppLauncher";
import { EmbeddedAppView } from "../../../../packages/botvis-web/src/components/EmbeddedAppView";

const { startManagedSystem, sendConversationMessage, selectBotvisConversation } = vi.hoisted(
  () => ({
    startManagedSystem: vi.fn(),
    sendConversationMessage: vi.fn(),
    selectBotvisConversation: vi.fn(),
  }),
);

vi.mock("@botvis/web/context", () => ({
  selectBotvisConversation,
  selectBotvisBot: vi.fn(),
  setBotvisDraftConversation: vi.fn(),
  upsertBotvisConversation: vi.fn(),
  bumpBotvisEventVersion: vi.fn(),
  useBotvisBaseUrl: () => "",
  useBotvisEnvironmentFetch: () => fetch,
  useBotvisStore: () => ({}),
  useBotvisApi: () => ({
    startManagedSystem,
    listBots: async () => [{ id: "bot-default", enabled: true }],
    createConversation: async () => ({ id: "repair-chat" }),
    ensureConversationThread: async () => ({ threadId: "repair-thread" }),
    sendConversationMessage,
  }),
  resolveDesktopBootstrapMediaToken: () => null,
}));
vi.mock("@botvis/web/i18n", () => ({ useBotvisText: () => (_en: string, zh: string) => zh }));

function setup() {
  startManagedSystem.mockReset();
  sendConversationMessage.mockReset();
  selectBotvisConversation.mockClear();
  return {
    id: "sys-orders",
    botId: "bot-orders",
    name: "订单管理",
    schemaName: "app_orders",
    slug: "orders",
    proxyBasePath: "/api/extensions/botvis.core/apps/orders",
    discoveredTools: [],
    status: "stopped",
    startedAt: null,
  } as ManagedSystem;
}

it("recovers an installed app when the reported running status is stale", async () => {
  const system = setup();
  startManagedSystem.mockResolvedValueOnce({ ...system, status: "running" });
  const onOpenNewWindow = vi.fn();
  const view = (status: ManagedSystem["status"]) => (
    <EmbeddedAppView system={{ ...system, status }} onOpenNewWindow={onOpenNewWindow} />
  );
  await using screen = await render(view("stopped"));
  using _request = vi
    .spyOn(window, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 200 }));
  await expect.element(screen.getByText("启动应用")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "在浏览器打开" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "新开窗口" })).toBeDisabled();
  await screen.rerender(view("running"));
  await expect.element(screen.getByText("应用访问认证失败")).toBeVisible();
  await screen.getByText("重试").click();
  await expect.element(screen.getByText("暂时无法打开应用")).toBeVisible();
  await screen.getByText("检查并启动").click();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-botvis-embedded-app-iframe]")).toBeTruthy(),
  );
  await expect.element(screen.getByRole("button", { name: "在浏览器打开" })).toBeEnabled();
  await screen.getByRole("button", { name: "新开窗口" }).click();
  expect(onOpenNewWindow).toHaveBeenCalledTimes(1);
});

function localized(children: ReactNode) {
  return (
    <GTProvider
      locale="zh"
      translations={{
        zh: zhTranslations as unknown as NonNullable<
          ComponentProps<typeof GTProvider>["translations"]
        >[string],
      }}
    >
      {children}
    </GTProvider>
  );
}

it("offers a new repair chat only after a failed start and clears the error on recovery", async () => {
  const system = setup();
  const failed = {
    ...system,
    status: "unhealthy",
    port: 18008,
    lastError: "Health check failed at http://127.0.0.1:18008/health?token=private",
  } as const;
  startManagedSystem.mockResolvedValueOnce(failed);
  sendConversationMessage.mockResolvedValue({ reply: { metadata: { status: "queued" } } });
  const view = (app: ManagedSystem) => localized(<EmbeddedAppView system={app} />);
  await using screen = await render(view(system));
  const repair = screen.getByRole("button", { name: "交给 AI 修复" });
  await expect.element(repair).not.toBeInTheDocument();
  await screen.getByText("启动应用").click();
  await expect.element(screen.getByText(/未通过健康检查/)).toBeVisible();
  expect(sendConversationMessage).not.toHaveBeenCalled();
  await repair.click();
  await vi.waitFor(() =>
    expect(selectBotvisConversation).toHaveBeenCalledWith("bot-default", "repair-chat"),
  );
  expect(sendConversationMessage).toHaveBeenCalledTimes(1);
  const [id, input] = sendConversationMessage.mock.calls[0]!;
  expect(id).toBe("repair-chat");
  expect(input.targetBotId).toBe("bot-default");
  expect(input.content).toContain("sys-orders");
  expect(input.content).toContain("18008");
  expect(input.content).not.toContain("private");
  using _request = vi.spyOn(window, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
  await screen.rerender(view({ ...system, status: "running", startedAt: "later" }));
  await expect.element(repair).not.toBeInTheDocument();
});

it("allows a failed launch to be retried from the welcome card without starting a chat", async () => {
  const app = setup();
  const onOpenPanel = vi.fn();
  startManagedSystem
    .mockRejectedValueOnce(new Error("spawn ENOENT"))
    .mockResolvedValueOnce({ ...app, status: "running" });
  const view = (system: ManagedSystem) =>
    localized(
      <ManagedAppLauncher system={system} onChanged={() => {}} onOpenPanel={onOpenPanel} />,
    );
  await using screen = await render(view(app));
  await screen.getByText("启动应用").click();
  await expect.element(screen.getByText(/无法执行启动命令/)).toBeVisible();
  await screen.getByText("重新启动").click();
  const openInAppBtn = screen.getByRole("button", { name: "应用内打开" });
  await expect.element(openInAppBtn).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "打开应用" })).not.toBeInTheDocument();
  await openInAppBtn.click();
  expect(onOpenPanel).toHaveBeenCalledTimes(1);
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  expect(sendConversationMessage).not.toHaveBeenCalled();
  await screen.rerender(
    view({ ...app, status: "unhealthy", port: 18008, lastError: "Health check failed" }),
  );
  await expect.element(screen.getByRole("button", { name: "交给 AI 修复" })).toBeVisible();
  await screen.rerender(view({ ...app, status: "starting", lastError: "Health check failed" }));
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "启动中..." })).toBeDisabled();
});
