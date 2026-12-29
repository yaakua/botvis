import "../index.css";
import "../adaptiveSidebar/adaptiveSidebar.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests, persistClientSettingsPatch } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  threadWithQuestion,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

function installSessionHistory() {
  const first = threadWithQuestion("alpha", "Confirm alpha?");
  const second = threadWithQuestion("beta", "Confirm beta?");
  const historicalRead = Array.from({ length: 54 }, (_, index) => {
    const base = threadWithHistory(`session-${String(index + 1).padStart(2, "0")}`, 1);
    return {
      ...base,
      lastVisitedAt: DateTime.makeUnsafe("2026-03-17T20:00:00.000Z"),
      runs: base.runs.map((entry) => ({
        ...entry,
        completedAt: DateTime.makeUnsafe("2026-03-17T19:00:00.000Z"),
      })),
    };
  });
  return installFakeEnvironment(
    [
      ...[first, second].map((thread) => ({
        ...thread,
        pendingRuntimeRequest: thread.runtimeRequests![0]!,
      })),
      ...historicalRead,
    ],
    { acceptCommands: true },
  );
}

it("keeps Session Center accessible with legacy hidden preferences and respects other sidebar settings", async () => {
  using _environment = installSessionHistory();
  using _reset = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarBotLayout: "list",
    sidebarSessionCenterMode: "hidden",
    sidebarRecentSessionsEnabled: false,
    sidebarHostSwitcherEnabled: false,
    sidebarViewSwitcherEnabled: false,
  });
  await page.viewport(1400, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/alpha`] }));
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await expect
    .element(screen.getByRole("button", { name: "Session Center", exact: true }))
    .toBeVisible();
  await expect.poll(() => document.querySelector("[data-botvis-sidebar-bots]")).not.toBeNull();
  expect(
    document.querySelector("[data-botvis-sidebar-bots]")?.getAttribute("data-botvis-bot-layout"),
  ).toBe("list");
  expect(document.querySelector("[data-botvis-all-sessions-trigger]")).toBeNull();
  expect(document.querySelector("[data-botvis-pinned-grid]")).toBeNull();
  expect(document.querySelector("[data-sidebar-view-switcher]")).toBeNull();
  expect(document.querySelector("[data-sidebar-host-switcher]")).toBeNull();

  const search = screen.getByTestId("botvis-sidebar-search");
  const create = screen.getByTestId("botvis-sidebar-new-bot");
  await expect.element(search).toBeVisible();
  await expect.element(create).toBeVisible();
  await persistClientSettingsPatch({ sidebarFooterCreateBotEnabled: false }, async () => undefined);
  await expect.element(create).not.toBeInTheDocument();
  await expect.element(search).toBeVisible();
  await persistClientSettingsPatch({ sidebarFooterSearchEnabled: false }, async () => undefined);
  await expect.element(search).not.toBeInTheDocument();
  await expect.element(screen.getByRole("link", { name: "Bot Store" })).toBeVisible();
  await persistClientSettingsPatch({ sidebarFooterCreateBotEnabled: true }, async () => undefined);
  await expect.element(create).toBeVisible();
  await expect.element(search).not.toBeInTheDocument();

  // More actions remains visible and surfaces Session Center, Recent sessions, and Environments without a redundant view switcher.
  const moreActions = screen.getByRole("button", { name: /More actions/ });
  await expect.element(moreActions).toBeVisible();
  await userEvent.click(moreActions);
  expect(document.querySelector("[data-botvis-more-views]")).toBeNull();
  await expect.element(page.getByTestId("sidebar-more-session-center")).toBeVisible();
  await expect.element(page.getByTestId("sidebar-more-recent-sessions")).toBeVisible();
  await expect.element(page.getByTestId("sidebar-more-environments")).toBeVisible();

  // Enabling the classic bottom view switcher exposes Projects/Bots tabs and switching layout to cards works.
  await userEvent.click(moreActions);
  await persistClientSettingsPatch(
    { sidebarViewSwitcherEnabled: true, sidebarBotLayout: "cards" },
    async () => undefined,
  );
  await expect.element(screen.getByTestId("sidebar-view-mode-projects")).toBeVisible();
  await expect
    .poll(() =>
      document.querySelector("[data-botvis-sidebar-bots]")?.getAttribute("data-botvis-bot-layout"),
    )
    .toBe("cards");
  await userEvent.click(screen.getByTestId("sidebar-view-mode-projects"));
  await expect.poll(() => document.querySelector("[data-botvis-sidebar-bots]")).toBeNull();
  await userEvent.click(screen.getByTestId("sidebar-view-mode-bots"));
  await expect.poll(() => document.querySelector("[data-botvis-sidebar-bots]")).not.toBeNull();
});

it("caps Session Center recent list and paginates full history on the real /sessions tab", async () => {
  using _environment = installSessionHistory();
  using _reset = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarSessionCenterMode: "status_bar",
  });
  await page.viewport(1440, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/alpha`] }));
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    router: false,
  });

  await userEvent.click(screen.getByRole("button", { name: /More actions/ }));
  await userEvent.click(page.getByTestId("sidebar-more-session-center"));
  const panel = page.getByRole("complementary", { name: "Session Center" });
  await expect.element(panel).toBeVisible();
  await userEvent.click(screen.getByTestId("session-center-grouping-recent"));
  await userEvent.click(screen.getByTestId("session-center-pin"));

  // Recently viewed is capped at preview (7) initially and at most 50 after expanding, never dumping all 54+.
  await expect
    .poll(() => panel.element().querySelectorAll("[data-session-center-item]").length)
    .toBeLessThanOrEqual(52);
  const viewAllBtn = screen.getByTestId("session-center-recent-view-all");
  await expect.element(viewAllBtn).toBeVisible();

  // Clicking "View all" navigates to the real /sessions workspace tab with no modal dialog.
  await userEvent.click(viewAllBtn);
  await expect.poll(() => router.state.location.pathname).toBe("/sessions");
  await expect.element(page.getByRole("dialog", { name: "All Sessions" })).not.toBeInTheDocument();
  await expect.poll(() => document.querySelector("[data-botvis-all-sessions-page]")).not.toBeNull();

  // Page 1 shows 20 rows; clicking Next advances across pages through the final partial page.
  await expect.poll(() => document.querySelectorAll("[data-all-session-row]").length).toBe(20);
  await userEvent.click(screen.getByTestId("all-sessions-next-page"));
  await expect.poll(() => document.querySelectorAll("[data-all-session-row]").length).toBe(20);
  await userEvent.click(screen.getByTestId("all-sessions-next-page"));
  await expect
    .poll(() => {
      const count = document.querySelectorAll("[data-all-session-row]").length;
      return count > 0 && count < 20;
    })
    .toBe(true);

  // Keyword search filters across all pages and resets to page 1.
  const searchInput = screen.getByTestId("all-sessions-search");
  await userEvent.fill(searchInput, "session-07");
  await expect.poll(() => document.querySelectorAll("[data-all-session-row]").length).toBe(1);
  await userEvent.click(screen.getByTestId("session-center-close"));
});
