import "~/index.css";

import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { useBotvisStore } from "@botvis/web";
import { render } from "../../../test/render";
import { ProductSidebarSections } from "../../product/ProductSlots";
import { resetSidebarViewModeForTest } from "../../sidebarViewMode/sidebarViewMode";
import { SidebarChromeFooter } from "./SidebarChrome";
import { SidebarProvider, useSidebar } from "../ui/sidebar";

const mockEnvState = vi.hoisted(() => ({
  isElectron: true,
}));

vi.mock("../../env", () => ({
  get isElectron() {
    return mockEnvState.isElectron;
  },
  isSecretsFeatureEnabled: false,
}));

function setup(options: { isElectron: boolean; viewMode: "bots" | "tasks" }) {
  mockEnvState.isElectron = options.isElectron;
  resetSidebarViewModeForTest(options.viewMode);
  const platformSpy = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  return {
    [Symbol.dispose]: () => {
      platformSpy.mockRestore();
      mockEnvState.isElectron = true;
      resetSidebarViewModeForTest();
    },
  };
}

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return (
    a.left < b.right - 0.5 &&
    a.right > b.left + 0.5 &&
    a.top < b.bottom - 0.5 &&
    a.bottom > b.top + 0.5
  );
}

function assertNoPairwiseOverlap(elements: ReadonlyArray<HTMLElement>) {
  const rects = elements.map((el) => el.getBoundingClientRect());
  for (let i = 0; i < rects.length; i++) {
    const a = rects[i]!;
    expect(a.width).toBeGreaterThan(0);
    expect(a.height).toBeGreaterThan(0);
    for (let j = i + 1; j < rects.length; j++) {
      const b = rects[j]!;
      expect(rectsOverlap(a, b)).toBe(false);
    }
  }
}

describe("Botvis sidebar header responsive wrapping", () => {
  it("wraps Bots sidebar header actions onto a second row at narrow widths without overlapping", async () => {
    const previousViewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1280, 800);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(previousViewport.width, previousViewport.height),
    };
    using _env = setup({ isElectron: true, viewMode: "bots" });

    await using screen = await render(
      <SidebarProvider>
        <div data-testid="sidebar-frame" className="flex h-screen flex-col" style={{ width: 240 }}>
          <ProductSidebarSections />
          <SidebarChromeFooter />
        </div>
      </SidebarProvider>,
    );

    const frame = screen.getByTestId("sidebar-frame").element() as HTMLElement;
    const inboxButton = screen.getByTestId("sidebar-inbox-button");
    const moreButton = screen.getByRole("button", { name: /More actions/ });
    const newBotButton = screen.getByTestId("botvis-sidebar-new-bot");

    await expect.element(inboxButton).toBeVisible();
    await expect.element(moreButton).toBeVisible();
    await expect.element(newBotButton).toBeVisible();

    const versionTrigger = frame.querySelector<HTMLElement>("[data-sidebar-version-badge]")!;
    const actionsRow = frame.querySelector<HTMLElement>("[data-botvis-sidebar-actions]")!;
    const inboxEl = inboxButton.element() as HTMLElement;
    const moreEl = moreButton.element() as HTMLElement;
    const newBotEl = newBotButton.element() as HTMLElement;

    // At 240px with macOS traffic lights (< 256px), actions wrap cleanly below the titlebar row.
    const narrowBadgeRect = versionTrigger.getBoundingClientRect();
    const narrowActionsRect = actionsRow.getBoundingClientRect();
    expect(narrowActionsRect.top).toBeGreaterThanOrEqual(narrowBadgeRect.bottom - 1);
    assertNoPairwiseOverlap([versionTrigger, inboxEl, moreEl, newBotEl]);

    // At 208px (minimum sidebar width), still wraps with zero overlap and fits within sidebar bounds.
    frame.style.width = "208px";
    await vi.waitFor(() => {
      expect(frame.getBoundingClientRect().width).toBeCloseTo(208, 0);
    });
    const minFrameRect = frame.getBoundingClientRect();
    const search = screen.getByTestId("botvis-sidebar-search").element() as HTMLElement;
    const store = screen.getByRole("link", { name: /Bot Store/ }).element() as HTMLElement;
    assertNoPairwiseOverlap([store, search, newBotEl]);
    expect(newBotEl.getBoundingClientRect().top).toBeCloseTo(search.getBoundingClientRect().top);
    expect(newBotEl.getBoundingClientRect().top).toBeCloseTo(store.getBoundingClientRect().top);
    assertNoPairwiseOverlap([versionTrigger, inboxEl, moreEl, newBotEl]);
    for (const el of [versionTrigger, inboxEl, moreEl, newBotEl]) {
      expect(el.getBoundingClientRect().right).toBeLessThanOrEqual(minFrameRect.right + 1);
    }

    // At 360px (>= 256px), actions return to a single horizontal row beside the version badge.
    frame.style.width = "360px";
    await vi.waitFor(() => {
      const badgeRect = versionTrigger.getBoundingClientRect();
      const moreRect = moreEl.getBoundingClientRect();
      const badgeCenter = badgeRect.top + badgeRect.height / 2;
      const moreCenter = moreRect.top + moreRect.height / 2;
      expect(Math.abs(moreCenter - badgeCenter)).toBeLessThan(8);
    });
    assertNoPairwiseOverlap([versionTrigger, inboxEl, moreEl, newBotEl]);
  });

  it("wraps Tasks sidebar header actions onto a second row at narrow widths without overlapping", async () => {
    const previousViewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1280, 800);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(previousViewport.width, previousViewport.height),
    };
    using _env = setup({ isElectron: true, viewMode: "tasks" });

    await using screen = await render(
      <SidebarProvider>
        <div data-testid="sidebar-frame" className="flex h-screen flex-col" style={{ width: 256 }}>
          <ProductSidebarSections />
        </div>
      </SidebarProvider>,
    );

    const frame = screen.getByTestId("sidebar-frame").element() as HTMLElement;
    const inboxButton = screen.getByTestId("sidebar-inbox-button");
    const searchButton = screen.getByTestId("tasks-sidebar-search-toggle");
    const schedulesButton = screen.getByTestId("tasks-sidebar-open-schedules-page");

    await expect.element(inboxButton).toBeVisible();
    await expect.element(searchButton).toBeVisible();
    await expect.element(schedulesButton).toBeVisible();

    const versionTrigger = frame.querySelector<HTMLElement>("[data-sidebar-version-badge]")!;
    const actionsRow = frame.querySelector<HTMLElement>("[data-botvis-tasks-sidebar-actions]")!;
    const inboxEl = inboxButton.element() as HTMLElement;
    const searchEl = searchButton.element() as HTMLElement;
    const schedulesEl = schedulesButton.element() as HTMLElement;

    // At 256px with macOS traffic lights (< 348px), actions wrap cleanly onto row 2.
    const narrowBadgeRect = versionTrigger.getBoundingClientRect();
    const narrowActionsRect = actionsRow.getBoundingClientRect();
    expect(narrowActionsRect.top).toBeGreaterThanOrEqual(narrowBadgeRect.bottom - 1);
    assertNoPairwiseOverlap([versionTrigger, inboxEl, searchEl, schedulesEl]);

    // At 360px (>= 348px), actions return to a single horizontal row beside the version badge.
    frame.style.width = "360px";
    await vi.waitFor(() => {
      const badgeRect = versionTrigger.getBoundingClientRect();
      const searchRect = searchEl.getBoundingClientRect();
      const badgeCenter = badgeRect.top + badgeRect.height / 2;
      const searchCenter = searchRect.top + searchRect.height / 2;
      expect(Math.abs(searchCenter - badgeCenter)).toBeLessThan(8);
    });
    assertNoPairwiseOverlap([versionTrigger, inboxEl, searchEl, schedulesEl]);
  });

  it("closes the mobile sidebar sheet and opens Create Bot dialog when tapping + on mobile viewport", async () => {
    const previousViewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 844);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(previousViewport.width, previousViewport.height),
    };
    using _env = setup({ isElectron: false, viewMode: "bots" });

    function MobileSidebarHarness() {
      const { openMobile, setOpenMobile } = useSidebar();
      const { createBotDialogOpen } = useBotvisStore();
      return (
        <div>
          <button
            type="button"
            data-testid="open-mobile-sidebar"
            onClick={() => setOpenMobile(true)}
          >
            Open
          </button>
          <span data-testid="mobile-sidebar-state">{openMobile ? "open" : "closed"}</span>
          <span data-testid="create-bot-dialog-state">
            {createBotDialogOpen ? "open" : "closed"}
          </span>
          <div className="flex h-screen flex-col" style={{ width: 320 }}>
            <ProductSidebarSections />
            <SidebarChromeFooter />
          </div>
        </div>
      );
    }

    await using screen = await render(
      <SidebarProvider>
        <MobileSidebarHarness />
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByTestId("open-mobile-sidebar"));
    await expect.element(screen.getByTestId("mobile-sidebar-state")).toHaveTextContent("open");

    await userEvent.click(screen.getByTestId("botvis-sidebar-new-bot"));
    await expect.element(screen.getByTestId("mobile-sidebar-state")).toHaveTextContent("closed");
    await expect.element(screen.getByTestId("create-bot-dialog-state")).toHaveTextContent("open");
  });
});
