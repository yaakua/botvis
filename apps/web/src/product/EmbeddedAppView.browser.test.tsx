import { expect, it, vi } from "vite-plus/test";
import type { ManagedSystem } from "@botvis/contracts";
import "~/index.css";
import { render } from "../../test/render";
import { EmbeddedAppView } from "../../../../packages/botvis-web/src/components/EmbeddedAppView";

vi.mock("@botvis/web/context", () => ({
  useBotvisBaseUrl: () => "",
  useBotvisStore: () => ({}),
  useBotvisApi: () => ({
    startManagedSystem: async () => ({ status: "running", startedAt: null }),
  }),
  resolveDesktopBootstrapMediaToken: () => null,
}));
vi.mock("@botvis/web/i18n", () => ({ useBotvisText: () => (_en: string, zh: string) => zh }));

it("recovers an installed app when the reported running status is stale", async () => {
  const system = {
    id: "orders",
    name: "订单管理",
    schemaName: "app_orders",
    slug: "orders",
    proxyBasePath: "/api/extensions/botvis.core/apps/orders",
    discoveredTools: [],
    status: "stopped",
    startedAt: null,
  } as ManagedSystem;
  const view = (status: ManagedSystem["status"]) => (
    <EmbeddedAppView system={{ ...system, status }} />
  );
  await using screen = await render(view("stopped"));
  using _request = vi
    .spyOn(window, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 200 }));
  await expect.element(screen.getByText("启动应用")).toBeVisible();
  await screen.rerender(view("running"));
  await expect.element(screen.getByText("应用访问认证失败")).toBeVisible();
  await screen.getByText("重试").click();
  await expect.element(screen.getByText("暂时无法打开应用")).toBeVisible();
  await screen.getByText("检查并启动").click();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-botvis-embedded-app-iframe]")).toBeTruthy(),
  );
});
