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

it("keeps the recent session list open while switching between project threads in the Bot sidebar", async () => {
  const first = threadWithQuestion("alpha", "Confirm alpha?");
  const second = threadWithQuestion("beta", "Confirm beta?");
  const unreadAt = DateTime.makeUnsafe("2026-03-17T19:15:00.000Z");
  const makeUnread = (name: string) => {
    const base = threadWithHistory(name, 1);
    return {
      ...base,
      runs: base.runs.map((entry) => ({ ...entry, completedAt: unreadAt })),
    };
  };
  const unreadOne = makeUnread("gamma");
  const unreadTwo = makeUnread("delta");
  const historicalRead = Array.from({ length: 24 }, (_, index) => {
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
  using _environment = installFakeEnvironment(
    [
      ...[first, second].map((thread) => ({
        ...thread,
        pendingRuntimeRequest: thread.runtimeRequests![0]!,
      })),
      unreadOne,
      unreadTwo,
      ...historicalRead,
    ],
    { acceptCommands: true },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarSessionCenterMode: "inline",
    sidebarViewSwitcherEnabled: true,
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const sessions = screen.getByRole("button", { name: /Recent Sessions/ });
  await expect.element(sessions).toBeVisible();

  // Header shows a compact mark-all-read icon with the unread count badge next to the title.
  const markAllRead = screen.getByRole("button", { name: /Mark 2 unread sessions as read/ });
  await expect.element(markAllRead).toBeVisible();
  expect(document.querySelector("[data-botvis-recent-sessions-unread-count]")?.textContent).toBe(
    "2",
  );
  await userEvent.click(markAllRead);
  await expect.element(markAllRead).not.toBeInTheDocument();
  await expect.element(sessions).toHaveAttribute("aria-expanded", "false");

  await userEvent.click(sessions);
  const beta = screen.getByRole("button", { name: /Thread beta/ }).first();
  await expect.element(beta).toBeVisible();
  await userEvent.click(beta);
  await expect.element(beta).toHaveAttribute("aria-current", "page");
  await expect.element(sessions).toHaveAttribute("aria-expanded", "true");
  const alpha = screen.getByRole("button", { name: /Thread alpha/ }).first();
  await userEvent.click(alpha);
  await expect.element(alpha).toHaveAttribute("aria-current", "page");

  // Dragging the divider resizes the recent sessions list while keeping the Bot list scrollable.
  const divider = screen.getByRole("separator", { name: /Resize recent sessions height/ });
  await expect.element(divider).toBeVisible();
  const listEl = document.querySelector<HTMLElement>("[data-botvis-recent-sessions-list]");
  expect(listEl).not.toBeNull();
  const dividerEl = divider.element() as HTMLElement;
  const startRect = dividerEl.getBoundingClientRect();
  dividerEl.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      button: 0,
      pointerId: 1,
      clientY: startRect.top,
    }),
  );
  dividerEl.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      pointerId: 1,
      clientY: startRect.top + 900,
    }),
  );
  dividerEl.dispatchEvent(
    new PointerEvent("pointerup", {
      bubbles: true,
      pointerId: 1,
      clientY: startRect.top + 900,
    }),
  );
  await expect.poll(() => Number.parseFloat(listEl!.style.maxHeight)).toBeGreaterThan(150);
  // Even with a tall custom maxHeight, the list shrinks to fit its actual rows with no trailing blank gap.
  expect(listEl!.style.height).toBe("");
  expect(listEl!.getBoundingClientRect().height).toBeLessThan(150);
  const botScrollViewport = document.querySelector<HTMLElement>(
    "[data-botvis-sidebar-bots] [data-slot='scroll-area-viewport']",
  );
  expect(botScrollViewport).not.toBeNull();
  expect(botScrollViewport!.getBoundingClientRect().height).toBeGreaterThanOrEqual(135);

  // Double-clicking the divider resets back to the default maxHeight cap.
  await userEvent.dblClick(divider);
  await expect.poll(() => listEl!.style.maxHeight).toContain("18rem");

  // "View session history" is tucked into the header as a hover-reveal icon instead of taking a bottom row in the list.
  const viewHistory = screen.getByRole("button", { name: "View session history" });
  const viewHistoryEl = viewHistory.element() as HTMLElement;
  expect(listEl!.contains(viewHistoryEl)).toBe(false);
  await userEvent.unhover(divider);
  await expect.poll(() => Number.parseFloat(getComputedStyle(viewHistoryEl).opacity)).toBe(0);

  await userEvent.hover(sessions);
  await expect.poll(() => Number.parseFloat(getComputedStyle(viewHistoryEl).opacity)).toBe(1);
  await userEvent.click(viewHistory);
  await expect.poll(() => router.state.location.pathname).toBe("/sessions");
  await expect.element(page.getByRole("dialog", { name: "All Sessions" })).not.toBeInTheDocument();
  await expect.poll(() => document.querySelector("[data-botvis-all-sessions-page]")).not.toBeNull();
  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: first.id },
  });

  await userEvent.click(screen.getByTestId("sidebar-view-mode-projects"));
  await expect.element(sessions).not.toBeInTheDocument();
  await userEvent.click(screen.getByTestId("sidebar-view-mode-bots"));
  await expect.element(sessions).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(sessions);
  await expect.element(sessions).toHaveAttribute("aria-expanded", "false");

  // Still reachable from the collapsed header on hover (navigates to real /sessions tab).
  await userEvent.hover(sessions);
  await expect
    .poll(() => Number.parseFloat(getComputedStyle(viewHistory.element() as HTMLElement).opacity))
    .toBe(1);
  await userEvent.click(viewHistory);
  await expect.poll(() => router.state.location.pathname).toBe("/sessions");
  await expect.element(page.getByRole("dialog", { name: "All Sessions" })).not.toBeInTheDocument();
});

it("opens Session Center secondary sidebar from status reminders and permanent toolbar trigger", async () => {
  const first = threadWithQuestion("alpha", "Confirm alpha?");
  const unreadAt = DateTime.makeUnsafe("2026-03-17T19:15:00.000Z");
  const base = threadWithHistory("gamma", 1);
  const unreadOne = {
    ...base,
    runs: base.runs.map((entry) => ({ ...entry, completedAt: unreadAt })),
  };
  using _environment = installFakeEnvironment(
    [{ ...first, pendingRuntimeRequest: first.runtimeRequests![0]! }, unreadOne],
    { acceptCommands: true },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarSessionCenterMode: "status_bar",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    router: false,
  });

  // Dynamic reminder strip shows non-zero counts; clicking opens the secondary sidebar in Recent view.
  const attentionPill = screen.getByTestId("session-center-pill-attention");
  await expect.element(attentionPill).toBeVisible();
  await userEvent.click(attentionPill);

  const panel = page.getByRole("complementary", { name: "Session Center" });
  await expect.element(panel).toBeVisible();
  await expect.element(panel).toHaveAttribute("data-grouping", "recent");
  await expect.element(panel).toHaveAttribute("data-status-filter", "attention");

  // Switching grouping keeps the status filter active.
  await userEvent.click(screen.getByTestId("session-center-grouping-project"));
  await expect.element(panel).toHaveAttribute("data-grouping", "project");
  await expect.element(panel).toHaveAttribute("data-status-filter", "attention");

  // Clicking the active reminder pill cancels only the status filter.
  await userEvent.click(attentionPill);
  await expect.element(panel).toHaveAttribute("data-status-filter", "all");

  // Escape closes unpinned panel; pin keeps it open on Escape.
  await userEvent.keyboard("{Escape}");
  await expect.element(panel).not.toBeInTheDocument();

  await userEvent.click(screen.getByTestId("botvis-sidebar-session-center-trigger"));
  await expect.element(panel).toBeVisible();
  await userEvent.click(screen.getByTestId("session-center-pin"));
  await expect.element(panel).toHaveAttribute("data-pinned", "true");
  await userEvent.keyboard("{Escape}");
  await expect.element(panel).toBeVisible();
  await userEvent.click(screen.getByTestId("session-center-close"));
  await expect.element(panel).not.toBeInTheDocument();
});

it("respects sidebar layout settings for list/cards Bot modes, Recent Sessions, host switcher, and bottom view tabs", async () => {
  const first = threadWithQuestion("alpha", "Confirm alpha?");
  using _environment = installFakeEnvironment([first], { acceptCommands: true });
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
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  // Recent Sessions, host switcher, and bottom view tabs are hidden; pinned Bots stay in list with pin icon.
  await expect.poll(() => document.querySelector("[data-botvis-sidebar-bots]")).not.toBeNull();
  expect(
    document.querySelector("[data-botvis-sidebar-bots]")?.getAttribute("data-botvis-bot-layout"),
  ).toBe("list");
  expect(document.querySelector("[data-botvis-all-sessions-trigger]")).toBeNull();
  expect(document.querySelector("[data-botvis-pinned-grid]")).toBeNull();
  expect(document.querySelector("[data-sidebar-view-switcher]")).toBeNull();
  expect(document.querySelector("[data-sidebar-host-switcher]")).toBeNull();

  // More actions remains visible and surfaces the hidden view tabs, Recent sessions, and Environments.
  const moreActions = screen.getByRole("button", { name: /More actions/ });
  await expect.element(moreActions).toBeVisible();
  await userEvent.click(moreActions);
  await expect.element(page.getByTestId("sidebar-more-view-mode-bots")).toBeVisible();
  await expect.element(page.getByTestId("sidebar-more-view-mode-projects")).toBeVisible();
  await expect.element(page.getByTestId("sidebar-more-view-mode-tasks")).toBeVisible();
  await expect.element(page.getByTestId("sidebar-more-recent-sessions")).toBeVisible();
  await expect.element(page.getByTestId("sidebar-more-environments")).toBeVisible();

  // Switching via More actions to Projects works seamlessly.
  await userEvent.click(page.getByTestId("sidebar-more-view-mode-projects"));
  await expect.poll(() => document.querySelector("[data-botvis-sidebar-bots]")).toBeNull();

  // Switch back to Bots and switch layout to cards.
  await userEvent.click(moreActions);
  await userEvent.click(page.getByTestId("sidebar-more-view-mode-bots"));
  await persistClientSettingsPatch({ sidebarBotLayout: "cards" }, async () => undefined);
  await expect
    .poll(() =>
      document.querySelector("[data-botvis-sidebar-bots]")?.getAttribute("data-botvis-bot-layout"),
    )
    .toBe("cards");
});

it("caps Session Center recent list and paginates full history on the real /sessions tab", async () => {
  const first = threadWithQuestion("alpha", "Confirm alpha?");
  const second = threadWithQuestion("beta", "Confirm beta?");
  const historicalRead = Array.from({ length: 24 }, (_, index) => {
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
  using _environment = installFakeEnvironment(
    [
      ...[first, second].map((thread) => ({
        ...thread,
        pendingRuntimeRequest: thread.runtimeRequests![0]!,
      })),
      ...historicalRead,
    ],
    { acceptCommands: true },
  );
  using _reset = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarSessionCenterMode: "status_bar",
  });
  await page.viewport(1440, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    router: false,
  });

  await userEvent.click(screen.getByTestId("botvis-sidebar-session-center-trigger"));
  const panel = page.getByRole("complementary", { name: "Session Center" });
  await expect.element(panel).toBeVisible();
  await userEvent.click(screen.getByTestId("session-center-grouping-recent"));
  await userEvent.click(screen.getByTestId("session-center-pin"));

  // Recently viewed is capped at preview (7) initially and at most 20 after expanding, never dumping all 24+.
  await expect
    .poll(() => panel.element().querySelectorAll("[data-session-center-item]").length)
    .toBeLessThanOrEqual(22);
  const viewAllBtn = screen.getByTestId("session-center-recent-view-all");
  await expect.element(viewAllBtn).toBeVisible();

  // Clicking "View all" navigates to the real /sessions workspace tab with no modal dialog.
  await userEvent.click(viewAllBtn);
  await expect.poll(() => router.state.location.pathname).toBe("/sessions");
  await expect.element(page.getByRole("dialog", { name: "All Sessions" })).not.toBeInTheDocument();
  await expect.poll(() => document.querySelector("[data-botvis-all-sessions-page]")).not.toBeNull();

  // Page 1 shows 20 rows; clicking Next advances to page 2 with the remaining rows.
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
