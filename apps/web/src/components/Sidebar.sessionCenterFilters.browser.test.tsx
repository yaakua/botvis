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
import { __setClientSettingsForTests } from "~/hooks/useSettings";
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

it("opens Session Center secondary sidebar from the fixed menu and More actions despite legacy inline preferences", async () => {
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
    sidebarSessionCenterMode: "inline",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    router: false,
  });

  const menu = screen.getByRole("button", { name: "Session Center", exact: true });
  await expect.element(menu).toHaveAttribute("aria-expanded", "false");
  const recent = screen.getByTestId("session-center-menu-count");
  await expect.element(recent).toHaveTextContent("1/1");
  await expect.element(recent).toHaveAttribute("data-badge-tone", "attention");
  await expect.element(recent).toHaveAttribute("data-attention", "1");
  await expect.element(recent).toHaveAttribute("data-running", "0");
  await expect.element(recent).toHaveAttribute("data-unread", "1");
  expect(
    Array.from(recent.element().querySelectorAll("[data-status-tone]")).map((el) => ({
      tone: el.getAttribute("data-status-tone"),
      text: el.textContent,
    })),
  ).toEqual([
    { tone: "attention", text: "1" },
    { tone: "unread", text: "1" },
  ]);
  await userEvent.click(recent);

  const panel = page.getByRole("complementary", { name: "Session Center" });
  await expect.element(panel).toBeVisible();
  await expect.element(panel).toHaveAttribute("data-grouping", "recent");
  await expect.element(panel).toHaveAttribute("data-status-filter", "all");
  await userEvent.click(screen.getByTestId("session-center-recent-attention"));
  await expect.element(panel).toHaveAttribute("data-status-filter", "attention");

  // Only the Recent grouping tab displays the corner badge summarizing attention, running, unread, and queued items.
  const recentBadge = screen.getByTestId("session-center-grouping-recent-badge");
  await expect.element(recentBadge).toHaveTextContent("2");
  await expect.element(recentBadge).toHaveAttribute("data-badge-tone", "attention");
  await expect.element(recentBadge).toHaveAttribute("data-attention", "1");
  await expect.element(recentBadge).toHaveAttribute("data-unread", "1");
  expect(
    panel.element().querySelector('[data-testid="session-center-grouping-project-badge"]'),
  ).toBeNull();
  expect(
    panel.element().querySelector('[data-testid="session-center-grouping-tasks-badge"]'),
  ).toBeNull();
  expect(
    panel.element().querySelector('[data-testid="session-center-grouping-bot-badge"]'),
  ).toBeNull();

  // Switching grouping keeps the status filter active.
  await userEvent.click(screen.getByTestId("session-center-grouping-project"));
  await expect.element(panel).toHaveAttribute("data-grouping", "project");
  await expect.element(panel).toHaveAttribute("data-status-filter", "attention");

  // Project tab keeps Search and New thread on one row, drops the collapsible Projects header,
  // and exposes Add Project alongside Manage Projects and All Sessions in the footer.
  const projectList = panel
    .element()
    .querySelector<HTMLElement>("[data-session-center-project-list]");
  expect(projectList).not.toBeNull();
  expect(projectList!.querySelector('[data-testid="sidebar-threads-toggle"]')).toBeNull();
  const projectSearch = projectList!.querySelector<HTMLElement>(
    'input[aria-label="Search threads"]',
  );
  const projectNewThread = projectList!.querySelector<HTMLElement>(
    'button[aria-label="New thread"]',
  );
  expect(projectSearch).not.toBeNull();
  expect(projectNewThread).not.toBeNull();
  expect(
    Math.abs(
      projectSearch!.getBoundingClientRect().top - projectNewThread!.getBoundingClientRect().top,
    ),
  ).toBeLessThan(12);
  const projectFolder = projectList!.querySelector<HTMLElement>(
    '[data-testid="sidebar-project-folder"]',
  );
  expect(projectFolder).not.toBeNull();
  const folderStatusCounts = projectFolder!.querySelector<HTMLElement>(
    '[data-testid="sidebar-project-folder-status-counts"]',
  );
  expect(folderStatusCounts).not.toBeNull();
  expect(folderStatusCounts!.getAttribute("data-badge-tone")).toBe("attention");
  expect(folderStatusCounts!.getAttribute("data-attention")).toBe("1");
  expect(folderStatusCounts!.getAttribute("data-running")).toBe("0");
  expect(folderStatusCounts!.getAttribute("data-unread")).toBe("1");
  expect(
    Array.from(folderStatusCounts!.querySelectorAll("[data-status-tone]")).map((el) => ({
      tone: el.getAttribute("data-status-tone"),
      text: el.textContent,
    })),
  ).toEqual([
    { tone: "attention", text: "1" },
    { tone: "unread", text: "1" },
  ]);
  expect(projectFolder!.querySelector('button[aria-label^="New thread in "]')).not.toBeNull();
  expect(projectFolder!.querySelector('button[aria-label^="Project settings"]')).toBeNull();
  expect(projectFolder!.querySelector('button[aria-label^="More actions"]')).toBeNull();
  await expect.element(screen.getByTestId("session-center-all-sessions")).toBeVisible();
  await expect.element(screen.getByTestId("session-center-manage-projects")).toBeVisible();
  await expect.element(screen.getByTestId("session-center-add-project")).toBeVisible();

  await userEvent.click(menu);
  await expect.element(panel).not.toBeInTheDocument();
  await userEvent.click(menu);
  await expect.element(menu).toHaveAttribute("aria-expanded", "true");
  await expect.element(panel).toHaveAttribute("data-grouping", "project");
  await expect.element(panel).toHaveAttribute("data-status-filter", "all");

  // Escape closes unpinned panel; pin keeps it open on Escape.
  await userEvent.keyboard("{Escape}");
  await expect.element(panel).not.toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: /More actions/ }));
  await expect.element(page.getByTestId("sidebar-more-session-center")).toBeVisible();
  await userEvent.click(page.getByTestId("sidebar-more-session-center"));
  await expect.element(panel).toBeVisible();
  await userEvent.click(screen.getByTestId("session-center-pin"));
  await expect.element(panel).toHaveAttribute("data-pinned", "true");
  await userEvent.keyboard("{Escape}");
  await expect.element(panel).toBeVisible();
  await userEvent.click(screen.getByTestId("session-center-close"));
  await expect.element(panel).not.toBeInTheDocument();
});

it("resets Session Center source filter to All when clicking a status pill and toggles without a Clear button", async () => {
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
  using _reset = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };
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

  await userEvent.click(screen.getByRole("button", { name: /More actions/ }));
  await userEvent.click(page.getByTestId("sidebar-more-session-center"));
  const panel = page.getByRole("complementary", { name: "Session Center" });
  await expect.element(panel).toBeVisible();

  await userEvent.click(screen.getByTestId("session-center-grouping-bot"));
  await userEvent.click(screen.getByTestId("session-center-source-schedule"));
  await expect
    .element(screen.getByTestId("session-center-source-schedule"))
    .toHaveAttribute("aria-pressed", "true");

  await userEvent.click(screen.getByTestId("session-center-filter-unread"));
  await expect.element(panel).toHaveAttribute("data-status-filter", "unread");
  await expect
    .element(screen.getByTestId("session-center-source-all"))
    .toHaveAttribute("aria-pressed", "true");
  await expect
    .element(screen.getByTestId("session-center-source-schedule"))
    .toHaveAttribute("aria-pressed", "false");
  expect(
    Array.from(panel.element().querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Clear" || btn.textContent?.trim() === "取消筛选",
    ),
  ).toBeUndefined();

  await userEvent.click(screen.getByTestId("session-center-filter-unread"));
  await expect.element(panel).toHaveAttribute("data-status-filter", "all");
  await userEvent.click(screen.getByTestId("session-center-close"));
});
