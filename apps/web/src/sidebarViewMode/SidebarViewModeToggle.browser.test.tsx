import "../index.css";
import "../adaptiveSidebar/adaptiveSidebar.css";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { render } from "../../test/render";
import { SIDEBAR_COMPACT_WIDTH } from "../adaptiveSidebar/sidebarWidthMode";
import { SidebarViewModeToggle } from "./SidebarViewModeToggle";
import { resetSidebarViewModeForTest, setSidebarViewUnreadCounts } from "./sidebarViewMode";

it("moves focus with the selected view and advances once per horizontal gesture", async () => {
  resetSidebarViewModeForTest();
  await using screen = await render(
    <ul>
      <SidebarViewModeToggle />
    </ul>,
  );
  const bots = screen.getByTestId("sidebar-view-mode-bots");
  const projects = screen.getByTestId("sidebar-view-mode-projects");
  await userEvent.click(bots);
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(screen.getByTestId("sidebar-view-mode-tasks")).toHaveFocus();
  await userEvent.keyboard("{Home}");
  await expect.element(bots).toHaveFocus();
  const list = screen.getByRole("tablist").element();
  const wheel = (deltaX: number, deltaY: number) =>
    list.dispatchEvent(new WheelEvent("wheel", { deltaX, deltaY, cancelable: true }));
  expect(wheel(10, 80)).toBe(true);
  expect(wheel(20, 0)).toBe(false);
  await expect.element(bots).toHaveAttribute("aria-selected", "true");
  wheel(20, 0);
  wheel(60, 0);
  await expect.element(projects).toHaveAttribute("aria-selected", "true");
  await userEvent.click(bots);
});

it("displays completion progress ratios while work is running and totals once finished", async () => {
  resetSidebarViewModeForTest();
  setSidebarViewUnreadCounts({
    bots: { pendingApproval: 0, running: 1, unread: 2 },
    projects: { pendingApproval: 0, running: 3, unread: 0 },
    tasks: { pendingApproval: 0, running: 0, unread: 4 },
  });
  await using screen = await render(
    <ul>
      <SidebarViewModeToggle />
    </ul>,
  );

  const botsBadge = screen.getByTestId("sidebar-view-mode-bots-badge");
  await expect.element(botsBadge).toHaveTextContent("2/3");
  await expect.element(botsBadge).toHaveAttribute("data-badge-tone", "running");
  await expect.element(botsBadge).toHaveAttribute("data-badge-progress", "true");
  await expect
    .element(screen.getByTestId("sidebar-view-mode-bots"))
    .toHaveAttribute("aria-label", "Bot, 2 completed · 1 running");

  const projectsBadge = screen.getByTestId("sidebar-view-mode-projects-badge");
  await expect.element(projectsBadge).toHaveTextContent("0/3");
  await expect.element(projectsBadge).toHaveAttribute("data-badge-tone", "running");
  await expect.element(projectsBadge).toHaveAttribute("data-badge-progress", "true");

  const tasksBadge = screen.getByTestId("sidebar-view-mode-tasks-badge");
  await expect.element(tasksBadge).toHaveTextContent("4");
  await expect.element(tasksBadge).toHaveAttribute("data-badge-tone", "unread");
  expect(tasksBadge.element().getAttribute("data-badge-progress")).toBeNull();

  resetSidebarViewModeForTest();
});

it("hides individual bottom tabs and hides the bar entirely when disabled or fewer than two tabs remain", async () => {
  resetSidebarViewModeForTest();
  using _reset = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarHiddenViewModes: ["tasks"],
  });
  await using partialScreen = await render(
    <ul>
      <SidebarViewModeToggle />
    </ul>,
  );
  await expect.element(partialScreen.getByTestId("sidebar-view-mode-bots")).toBeVisible();
  await expect.element(partialScreen.getByTestId("sidebar-view-mode-projects")).toBeVisible();
  expect(
    partialScreen.container.querySelector('[data-testid="sidebar-view-mode-tasks"]'),
  ).toBeNull();

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarViewSwitcherEnabled: false,
  });
  await using hiddenScreen = await render(
    <ul>
      <SidebarViewModeToggle />
    </ul>,
  );
  expect(hiddenScreen.container.querySelector("[data-sidebar-view-switcher]")).toBeNull();

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarViewSwitcherEnabled: true,
    sidebarHiddenViewModes: ["projects", "tasks"],
  });
  await using singleTabHiddenScreen = await render(
    <ul>
      <SidebarViewModeToggle />
    </ul>,
  );
  expect(singleTabHiddenScreen.container.querySelector("[data-sidebar-view-switcher]")).toBeNull();
});

it("keeps compact rail badges inline beside icons without overlapping them", async () => {
  resetSidebarViewModeForTest();
  setSidebarViewUnreadCounts({
    bots: { pendingApproval: 0, running: 2, unread: 0 },
    projects: { pendingApproval: 0, running: 2, unread: 0 },
    tasks: { pendingApproval: 0, running: 2, unread: 0 },
  });
  await using screen = await render(
    <div data-sidebar-compact="true">
      <div data-app-sidebar="" style={{ width: SIDEBAR_COMPACT_WIDTH }}>
        <div data-sidebar="footer">
          <ul data-sidebar="menu" className="w-full">
            <SidebarViewModeToggle />
          </ul>
        </div>
      </div>
    </div>,
  );

  for (const category of ["bots", "projects", "tasks"] as const) {
    const tab = screen.getByTestId(`sidebar-view-mode-${category}`).element();
    const icon = tab.querySelector("svg")!;
    const badge = screen.getByTestId(`sidebar-view-mode-${category}-badge`).element();
    const tabBox = tab.getBoundingClientRect();
    const iconBox = icon.getBoundingClientRect();
    const badgeBox = badge.getBoundingClientRect();
    expect(iconBox.right).toBeLessThanOrEqual(badgeBox.left + 0.5);
    expect(badgeBox.right).toBeLessThanOrEqual(tabBox.right + 0.5);
  }

  resetSidebarViewModeForTest();
});

it("moves status badges to tab corners when narrow and restores them inline when wide", async () => {
  resetSidebarViewModeForTest();
  setSidebarViewUnreadCounts({
    bots: { pendingApproval: 0, running: 2, unread: 0 },
    projects: { pendingApproval: 0, running: 3, unread: 0 },
    tasks: { pendingApproval: 0, running: 1, unread: 0 },
  });
  await using screen = await render(
    <div data-testid="tab-width-host" style={{ width: 240 }}>
      <ul>
        <SidebarViewModeToggle />
      </ul>
    </div>,
  );

  const projectsBadge = screen.getByTestId("sidebar-view-mode-projects-badge");
  await expect.element(projectsBadge).toHaveAttribute("data-badge-layout", "corner");

  const projectsTab = screen.getByTestId("sidebar-view-mode-projects").element();
  const projectsLabel = projectsTab.querySelector<HTMLElement>("[data-tab-label]")!;
  expect(projectsLabel.scrollWidth).toBeLessThanOrEqual(projectsLabel.clientWidth + 1);

  const host = screen.getByTestId("tab-width-host").element() as HTMLElement;
  host.style.width = "360px";
  await expect.element(projectsBadge).toHaveAttribute("data-badge-layout", "inline");

  resetSidebarViewModeForTest();
});

it("hides individual bottom tabs and hides the bar entirely when disabled or fewer than two tabs remain", async () => {
  resetSidebarViewModeForTest();
  using _reset = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarHiddenViewModes: ["tasks"],
  });
  await using partialScreen = await render(
    <ul>
      <SidebarViewModeToggle />
    </ul>,
  );
  await expect.element(partialScreen.getByTestId("sidebar-view-mode-bots")).toBeVisible();
  await expect.element(partialScreen.getByTestId("sidebar-view-mode-projects")).toBeVisible();
  expect(
    partialScreen.container.querySelector('[data-testid="sidebar-view-mode-tasks"]'),
  ).toBeNull();

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarViewSwitcherEnabled: false,
  });
  await using hiddenScreen = await render(
    <ul>
      <SidebarViewModeToggle />
    </ul>,
  );
  expect(hiddenScreen.container.querySelector("[data-sidebar-view-switcher]")).toBeNull();

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarViewSwitcherEnabled: true,
    sidebarHiddenViewModes: ["projects", "tasks"],
  });
  await using singleTabHiddenScreen = await render(
    <ul>
      <SidebarViewModeToggle />
    </ul>,
  );
  expect(singleTabHiddenScreen.container.querySelector("[data-sidebar-view-switcher]")).toBeNull();
});
