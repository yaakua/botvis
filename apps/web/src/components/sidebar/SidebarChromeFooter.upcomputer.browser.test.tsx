import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import {
  resetSidebarViewModeForTest,
  setSidebarFeedbackUnreadCount,
  setSidebarViewUnreadCounts,
} from "../../sidebarViewMode/sidebarViewMode";
import { persistClientSettingsPatch } from "../../hooks/useSettings";
import {
  COMPACT_FOOTER_STATES,
  FULL_FOOTER_STATES,
  type FooterState,
} from "../../uiStates/sidebarFooter.fixture";

// The same data sources sidebar-footer.states.tsx mocks, so both draw the same states.
vi.mock("../../state/desktopUpdate", async (importOriginal) => {
  const { footerSource } = await import("../../uiStates/sidebarFooter.source");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    useDesktopUpdateState: () => footerSource.update,
  };
});
vi.mock("../../state/entities", async (importOriginal) => {
  const { footerSource } = await import("../../uiStates/sidebarFooter.source");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    useServerConfigs: () =>
      new Map([["environment-ui-states", { backgroundNotices: footerSource.notices }]]),
  };
});
vi.mock("../../state/server", async (importOriginal) => {
  const { footerSource } = await import("../../uiStates/sidebarFooter.source");
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    primaryServerProvidersAtom: Atom.make(() => footerSource.providers),
  };
});
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isElectron: true,
}));
vi.mock("../../state/environments", async (importOriginal) => {
  const { footerSource } = await import("../../uiStates/sidebarFooter.source");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    usePullRequestsSupported: () => footerSource.pullRequestsSupported,
  };
});
vi.mock("../../hooks/useShownPathname", async () => {
  const { footerSource } = await import("../../uiStates/sidebarFooter.source");
  return { useShownPathname: () => footerSource.pathname };
});

/** The notices a state shows above the row, each as its label and its action, if any. */
function expectedNotices(options: FooterState["options"]) {
  const notices: Array<readonly [label: string, action: string | null]> = [];
  if (options.providers?.length) notices.push(["Updating Claude", null]);
  if (options.update?.appArch === "x64") {
    const status = options.update.status;
    const action = status === "available" ? "Download" : status === "downloaded" ? "Restart" : null;
    notices.push(["Intel build on Apple Silicon", action]);
  }
  if (options.undo === "showing") notices.push(["Archived", "Undo"]);
  if (options.undo === "showing-two") notices.push(["Archived 2", "Undo"]);
  return notices;
}

const STATES = [...FULL_FOOTER_STATES, ...COMPACT_FOOTER_STATES];

import { SidebarChromeHeader, SidebarChromeFooter } from "./SidebarChrome";
import { SidebarProvider } from "../ui/sidebar";

it.each(STATES.map((state) => [state.name, state] as const))(
  "footer, %s: keeps notices separate from navigation",
  async (_name, state) => {
    await persistClientSettingsPatch({ sidebarViewSwitcherEnabled: true });
    const undo = state.setup?.();
    try {
      await using screen = await render(state.render());
      await state.settle?.(screen.container);
      const footer = screen.container.querySelector('[data-sidebar="footer"]')!;
      const menus = [...footer.querySelectorAll(':scope > [data-sidebar="menu"]')];
      const isCompact = footer.closest('[data-sidebar-compact="true"]') !== null;

      const views = footer.querySelector("[data-sidebar-view-switcher]");
      expect(views).not.toBeNull();
      const viewsMenu = views!.closest('[data-sidebar="menu"]');
      const tabs = views!.querySelectorAll('[role="tab"]');
      expect(tabs).toHaveLength(3);
      const first = tabs[0]!.getBoundingClientRect();
      const last = tabs[2]!.getBoundingClientRect();
      if (isCompact) {
        expect(first.bottom).toBeLessThanOrEqual(last.top);
        expect(first.width).toBeGreaterThanOrEqual(40);
        // Compact rail keeps the icon-only More actions button above the vertical view tabs.
        expect(menus).toHaveLength(2);
        const utilityRow = menus[0]!;
        expect(viewsMenu).toBe(utilityRow.nextElementSibling);
        const buttons = [...utilityRow.querySelectorAll('[data-sidebar="menu-button"]')];
        expect(buttons).toHaveLength(1);
        expect(buttons[0]?.getAttribute("data-size")).toBe("icon");
        expect(utilityRow.querySelector("[data-sidebar-more-actions]")).not.toBeNull();
        expect(utilityRow.querySelector("[inert]")).toBeNull();
      } else {
        expect(first.right).toBeLessThanOrEqual(last.left);
        expect(first.height).toBeGreaterThanOrEqual(32);
        // Expanded Botvis footer stays a pure single-row view switcher (More actions moved
        // to the top sidebar header, and the host switcher lives inside More actions by default).
        expect(menus).toHaveLength(1);
        expect(menus[0]).toBe(viewsMenu);
        expect(footer.querySelector("[data-sidebar-more-actions]")).toBeNull();
        expect(footer.querySelector("[data-sidebar-host-switcher]")).toBeNull();
      }

      // A notice that ended is inert while it fades out; only a fading state may have one.
      // The icon column's undo tile portals out of the footer and leaves a hidden anchor.
      const notices = [...footer.children].filter(
        (child) =>
          !child.hasAttribute("data-store-shortcut") &&
          !child.hasAttribute("data-sidebar-shortcuts") &&
          !menus.includes(child) &&
          !child.contains(views) &&
          !child.hasAttribute("data-sidebar-host-switcher") &&
          !(child as HTMLElement).hidden,
      );
      const leaving = notices.filter((notice) => notice.hasAttribute("inert"));
      expect(leaving.length).toBeLessThanOrEqual(state.options.undo === "fading" ? 1 : 0);
      const shown = notices.filter((notice) => !leaving.includes(notice));
      expect(
        shown.map((notice) => [
          notice.textContent,
          // The provider pill's label is a button of its own.
          notice.querySelector("button:not([data-provider-update-main])")?.textContent ?? null,
        ]),
      ).toEqual(
        expectedNotices(state.options).map(([label, action]) => [
          expect.stringContaining(label),
          action === null ? null : expect.stringContaining(action),
        ]),
      );
    } finally {
      if (undo) await act(undo);
    }
  },
);

it("header More actions opens the full secondary menu (including embedded host switcher) and shows unread feedback badge", async () => {
  for (const mode of ["bots", "projects", "tasks"] as const) {
    resetSidebarViewModeForTest(mode);
    await using screen = await render(
      <SidebarProvider>
        <div data-sidebar-compact="false" className="w-64">
          <SidebarChromeHeader isElectron={false} />
        </div>
      </SidebarProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    await expect.element(page.getByText("Model Setup")).toBeVisible();
    await expect.element(page.getByText("Data Hub")).toBeVisible();
    await expect.element(page.getByText("Bot Store")).toBeVisible();
    await expect.element(page.getByText("Connectors")).toBeVisible();
    await expect.element(page.getByText("Settings")).toBeVisible();
    await expect.element(page.getByTestId("sidebar-more-environments")).toBeVisible();
  }

  resetSidebarViewModeForTest("bots");
  setSidebarFeedbackUnreadCount(3);
  try {
    await using screen = await render(
      <SidebarProvider>
        <div data-sidebar-compact="false" className="w-64">
          <SidebarChromeHeader isElectron={false} />
        </div>
      </SidebarProvider>,
    );
    await expect
      .element(screen.getByTestId("sidebar-more-actions-feedback-badge"))
      .toHaveTextContent("3");
    await userEvent.click(screen.getByRole("button", { name: "More actions (3)" }));
    await expect.element(page.getByTestId("sidebar-more-feedback-badge")).toHaveTextContent("3");
  } finally {
    setSidebarFeedbackUnreadCount(0);
  }
});

it("does not show a view switcher or hidden view badges in More actions when bottom view switcher is off", async () => {
  resetSidebarViewModeForTest("bots");
  setSidebarFeedbackUnreadCount(0);
  setSidebarViewUnreadCounts({
    bots: { pendingApproval: 0, running: 0, unread: 0 },
    projects: { pendingApproval: 0, running: 1, unread: 0 },
    tasks: { pendingApproval: 0, running: 0, unread: 12 },
  });
  await persistClientSettingsPatch({
    sidebarViewSwitcherEnabled: false,
    sidebarHiddenViewModes: ["tasks"],
  });
  try {
    await page.viewport(1280, 900);
    await using screen = await render(
      <SidebarProvider>
        <div data-sidebar-compact="false" className="w-64">
          <SidebarChromeHeader isElectron={false} />
        </div>
      </SidebarProvider>,
    );
    await expect
      .element(screen.getByTestId("sidebar-more-actions-feedback-badge"))
      .not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    await expect.element(page.getByText("Model Setup")).toBeVisible();
    expect(document.querySelector("[data-botvis-more-views]")).toBeNull();
  } finally {
    await persistClientSettingsPatch({
      sidebarViewSwitcherEnabled: false,
      sidebarHiddenViewModes: [],
    });
    resetSidebarViewModeForTest("bots");
  }
});

it("keeps the store accessible from More after hiding its shortcut across mounts", async () => {
  const sidebar = () => (
    <SidebarProvider>
      <div data-sidebar-compact="false" className="w-64 bg-sidebar">
        <SidebarChromeHeader isElectron={false} />
        <SidebarChromeFooter />
      </div>
    </SidebarProvider>
  );
  {
    await using screen = await render(sidebar());
    await userEvent.click(screen.getByRole("button", { name: "Hide" }));
    await expect.element(screen.getByTestId("botvis-sidebar-search")).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Bot Store" })).not.toBeInTheDocument();
  }
  await using screen = await render(sidebar());
  await expect.element(screen.getByRole("link", { name: "Bot Store" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "More actions" }));
  await expect.element(page.getByText("Bot Store")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Pin" }));
  await expect.element(screen.getByRole("link", { name: "Bot Store" })).toBeVisible();
});
