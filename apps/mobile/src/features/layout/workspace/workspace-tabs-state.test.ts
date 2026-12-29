import { describe, expect, it, vi } from "vite-plus/test";
import { act, createElement, createContext, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceRootScreen } from "./WorkspaceRootScreen.android";
import {
  initialWorkspaceTabsState,
  phoneWorkspaceGroup,
  workspaceTabsReducer,
  shouldRestoreNativeSearch,
  workspaceTabForNativeSlot,
  workspaceTabOf,
  resolveWorkspaceTabOrder,
  workspaceSearchBottomClearance,
  workspaceDockBottomClearance,
  workspaceUsesColumns,
  type WorkspaceTab,
  type WorkspaceTabsState,
} from "./workspace-tabs-state";

describe("compact list clearance", () => {
  it("opens recent by default and respects explicit phone destinations even for a reselected tab", () => {
    const initial = initialWorkspaceTabsState();
    expect(phoneWorkspaceGroup(initial)).toBe("recent");
    for (const [tab, expected] of [
      ["bots", "bot"],
      ["projects", "project"],
      ["schedules", "tasks"],
      ["threads", "recent"],
    ] as const) {
      expect(
        phoneWorkspaceGroup(workspaceTabsReducer(initial, { type: "select", tab, reopen: true })),
      ).toBe(expected);
    }
  });
  it.each([
    { bottomInset: 34, keyboardHeight: 300, clearance: 380 },
    { bottomInset: 34, keyboardHeight: 0, clearance: 114 },
    { bottomInset: 34, keyboardHeight: 20, clearance: 114 },
  ])("keeps the last result above the keyboard and dock: %j", ({ clearance, ...input }) => {
    expect(workspaceDockBottomClearance(input)).toBe(clearance);
  });
});

describe("Duo list clearance", () => {
  it.each([18, 60])(
    "scrolls the last row above search with a %s-point native bar inset",
    (bottomBarInset) => {
      const clearance = workspaceSearchBottomClearance({
        bottomInset: 34,
        bottomBarInset,
        keyboardHeight: 0,
      });
      expect(clearance).toBe(bottomBarInset + 48 + 16);
    },
  );

  it("keeps the last row above search when the keyboard lifts the field", () => {
    expect(
      workspaceSearchBottomClearance({ bottomInset: 34, bottomBarInset: 18, keyboardHeight: 300 }),
    ).toBe(300 + 8 + 48 + 16);
  });

  it("falls back to the field's safe-area spacing before native bar metrics arrive", () => {
    expect(workspaceSearchBottomClearance({ bottomInset: 34, keyboardHeight: 0 })).toBe(
      34 + 48 + 16,
    );
    expect(workspaceSearchBottomClearance({ bottomInset: 0, keyboardHeight: 0 })).toBe(
      12 + 48 + 16,
    );
  });
});

describe("workspace root navigation", () => {
  it("supports detail columns across all four workspace tabs", () => {
    expect(workspaceUsesColumns("bots")).toBe(true);
    expect(workspaceUsesColumns("projects")).toBe(true);
    expect(workspaceUsesColumns("threads")).toBe(true);
    expect(workspaceUsesColumns("schedules")).toBe(true);
    expect(workspaceUsesColumns("schedules", true)).toBe(true);
  });

  it("keeps the originating workspace tab when opening any thread so Back returns to it", () => {
    expect(workspaceTabOf(undefined)).toBe("bots");
    expect(workspaceTabOf("Thread", { threadId: "project-thread-1" }, "bots")).toBe("bots");
    expect(workspaceTabOf("Thread", { threadId: "botvis:conv:conv-1" }, "threads")).toBe("threads");
    expect(workspaceTabOf("Thread", { threadId: "project-thread-1" }, "schedules")).toBe(
      "schedules",
    );
    expect(workspaceTabOf("Thread", { threadId: "botvis:conv:conv-1" })).toBe("bots");
    expect(workspaceTabOf("Thread", { threadId: "project-thread-1" })).toBe("threads");
  });

  it("keeps the registered defaults while customization is unavailable", () => {
    expect(resolveWorkspaceTabOrder(undefined)).toEqual([
      "bots",
      "projects",
      "threads",
      "schedules",
    ]);
    expect(resolveWorkspaceTabOrder(["home", "schedules", "projects", "threads"])).toEqual(
      resolveWorkspaceTabOrder(undefined),
    );
  });

  it("retains separate queries and positions across tabs, and cancels only the current search", () => {
    let state = initialWorkspaceTabsState("threads");
    state = workspaceTabsReducer(state, { type: "scroll", tab: "threads", offset: 640 });
    state = workspaceTabsReducer(state, { type: "search" });
    state = workspaceTabsReducer(state, { type: "query", query: "keyboard" });
    state = workspaceTabsReducer(state, { type: "scroll", tab: "threads", offset: 160 });
    state = workspaceTabsReducer(state, { type: "expand" });
    state = workspaceTabsReducer(state, { type: "select", tab: "projects" });
    expect(state.tabs.projects.query).toBe("");
    state = workspaceTabsReducer(state, { type: "scroll", tab: "projects", offset: 240 });
    state = workspaceTabsReducer(state, { type: "search" });
    state = workspaceTabsReducer(state, { type: "query", query: "navigation" });
    state = workspaceTabsReducer(state, { type: "select", tab: "threads" });
    expect(state.tabs.threads).toMatchObject({
      query: "keyboard",
      scrollOffset: 160,
      searchMode: "expanded",
    });
    state = workspaceTabsReducer(state, { type: "cancel" });
    expect(state.tabs.threads).toMatchObject({
      query: "",
      scrollOffset: 640,
      searchMode: "resting",
    });
    expect(state.tabs.projects).toMatchObject({
      query: "navigation",
      scrollOffset: 240,
      searchMode: "active",
    });
  });

  it("clear keeps search active without losing the position cancel restores", () => {
    let state = initialWorkspaceTabsState("threads");
    state = workspaceTabsReducer(state, { type: "scroll", tab: "threads", offset: 500 });
    state = workspaceTabsReducer(state, { type: "search" });
    state = workspaceTabsReducer(state, { type: "query", query: "diff" });
    state = workspaceTabsReducer(state, { type: "scroll", tab: "threads", offset: 80 });
    state = workspaceTabsReducer(state, { type: "query", query: "" });
    state = workspaceTabsReducer(state, { type: "search" });
    expect(state.tabs.threads).toMatchObject({
      query: "",
      searchMode: "active",
      searchEntryOffset: 500,
    });
    expect(workspaceTabsReducer(state, { type: "cancel" }).tabs.threads.scrollOffset).toBe(500);
  });

  it("keeps the Settings search apart from the tab Settings opened over", () => {
    let state = workspaceTabsReducer(initialWorkspaceTabsState("threads"), {
      type: "query",
      query: "diff",
      tab: "threads",
    });
    state = workspaceTabsReducer(state, { type: "search", tab: "settings" });
    state = workspaceTabsReducer(state, { type: "query", query: "theme", tab: "settings" });
    expect(state.tabs.settings).toMatchObject({ query: "theme", searchMode: "active" });
    state = workspaceTabsReducer(state, { type: "cancel", tab: "settings" });
    expect(state.tabs.settings).toMatchObject({ query: "", searchMode: "resting" });
    expect(state.tabs.threads.query).toBe("diff");
  });

  it("applying an empty-query view resets the position that search cancellation restores", () => {
    let state = initialWorkspaceTabsState("threads");
    state = workspaceTabsReducer(state, { type: "scroll", tab: "projects", offset: 640 });
    state = workspaceTabsReducer(state, { type: "search", tab: "projects" });
    state = workspaceTabsReducer(state, { type: "query", tab: "projects", query: "old query" });
    state = workspaceTabsReducer(state, { type: "scroll", tab: "projects", offset: 80 });
    state = workspaceTabsReducer(state, { type: "cancel", tab: "projects", scrollToTop: true });
    expect(state.tabs.projects).toEqual({
      query: "",
      searchMode: "resting",
      scrollOffset: 0,
      searchEntryOffset: 0,
    });
  });

  it("a late native blur cannot reopen a cancelled search", () => {
    let state = workspaceTabsReducer(initialWorkspaceTabsState("threads"), { type: "search" });
    state = workspaceTabsReducer(state, { type: "cancel" });
    expect(workspaceTabsReducer(state, { type: "expand" })).toBe(state);
  });

  it("a blur from the previous native tab cannot open search in the selected tab", () => {
    let state = workspaceTabsReducer(initialWorkspaceTabsState("threads"), { type: "search" });
    state = workspaceTabsReducer(state, { type: "query", query: "keyboard" });
    state = workspaceTabsReducer(state, { type: "select", tab: "projects" });
    state = workspaceTabsReducer(state, { type: "expand", tab: "threads" });
    expect(state.tabs.threads).toMatchObject({ query: "keyboard", searchMode: "expanded" });
    expect(state.tabs.projects.searchMode).toBe("resting");
    expect(workspaceTabsReducer(state, { type: "select", tab: "projects" })).toBe(state);
    expect(
      workspaceTabsReducer(state, { type: "select", tab: "projects", reopen: true })
        .selectionRevision,
    ).toBe(state.selectionRevision + 1);
  });

  it("keeps an empty search closed after iOS closes it with only a blur", () => {
    const opened = workspaceTabsReducer(initialWorkspaceTabsState("threads"), { type: "search" });
    const closed = workspaceTabsReducer(opened, { type: "expand" });
    const filtered = workspaceTabsReducer(closed, { type: "query", query: "skia" });

    expect(shouldRestoreNativeSearch(closed.tabs.threads, false)).toBe(false);
    expect(shouldRestoreNativeSearch(closed.tabs.threads, true)).toBe(true);
    expect(shouldRestoreNativeSearch(filtered.tabs.threads, false)).toBe(true);
    expect(shouldRestoreNativeSearch(opened.tabs.threads, false)).toBe(true);
    expect(shouldRestoreNativeSearch(initialWorkspaceTabsState("threads").tabs.threads, true)).toBe(
      false,
    );
  });

  it("switches across tabs without losing list state", () => {
    let state = workspaceTabsReducer(initialWorkspaceTabsState("threads"), {
      type: "query",
      query: "retained",
      tab: "threads",
    });
    for (const tab of ["bots", "projects", "schedules"] as const) {
      state = workspaceTabsReducer(state, { type: "select", tab });
      expect(state.selectedTab).toBe(tab);
    }
    state = workspaceTabsReducer(state, { type: "select", tab: "threads" });
    expect(state.tabs.threads.query).toBe("retained");
  });
  it("opens Settings on native reselection instead of selecting its overflow section", () => {
    const order = ["bots", "projects", "threads", "schedules"] as const;
    expect(workspaceTabForNativeSlot(order, "settings")).toBe("settings");
    expect(workspaceTabForNativeSlot(order, "first")).toBe("bots");
    expect(workspaceTabForNativeSlot(order, "third")).toBe("threads");
    expect(workspaceTabForNativeSlot(order, "fourth")).toBe("schedules");
    expect(workspaceTabForNativeSlot(order, "removed")).toBeNull();
  });
});

const mocks = vi.hoisted(() => ({
  split: false,
  floating: false,
  state: undefined as WorkspaceTabsState | undefined,
  openWorkspaceTab: (_tab: string) => {},
  backListeners: new Set<() => boolean>(),
}));

vi.mock("../../settings/appearance/AppearancePreferencesProvider", () => ({
  useAndroidFloatingTabs: () => mocks.floating,
}));
vi.mock("react-native", () => ({
  BackHandler: {
    addEventListener: (_event: string, listener: () => boolean) => {
      mocks.backListeners.add(listener);
      return { remove: () => mocks.backListeners.delete(listener) };
    },
  },
  Keyboard: { dismiss: () => undefined },
  Linking: {
    getInitialURL: () => Promise.resolve(null),
    addEventListener: () => ({ remove: () => undefined }),
  },
  useWindowDimensions: () => ({ width: 400, height: 800 }),
  View: ({ children }: { children: ReactNode }) => createElement("div", null, children),
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaInsetsContext: createContext({ top: 0, right: 0, bottom: 24, left: 0 }),
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 24, left: 0 }),
}));
vi.mock("../AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({
    layout: { variant: mocks.split ? "expanded" : "medium", usesSplitView: mocks.split },
    startNewTask: () => undefined,
  }),
}));
vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
  useNavigation: () => ({}),
}));
vi.mock("../../botvis/BotsHeaderControls", () => ({ BotsHeaderControls: () => null }));
vi.mock("../../botvis/QuickSettingsDrawer", () => ({ QuickSettingsDrawer: () => null }));
vi.mock("../../botvis/state", () => ({
  useBotvisMobileAppearance: () => ({
    viewSwitcherEnabled: true,
    viewSwitcherMode: "tabs",
  }),
}));
vi.mock("../adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({
    layout: { variant: mocks.split ? "expanded" : "medium" },
    openWorkspaceTab: mocks.openWorkspaceTab,
  }),
}));
vi.mock("./navigation-tabs", () => ({
  useEnabledNavigationTabs: () => ["bots", "projects", "threads", "schedules"],
}));
vi.mock("./WorkspaceTabsContext", () => ({
  WorkspaceTabsContext: createContext(null),
  useWorkspaceTabs: () => ({ state: mocks.state, dispatch: () => undefined }),
}));
vi.mock("../../botvis/BotsTabScreen", () => ({
  BotsTabScreen: () => null,
}));
vi.mock("../../botvis/ProjectsTabScreen", () => ({
  ProjectsTabScreen: () => null,
}));
vi.mock("../../botvis/SchedulesTabScreen", () => ({
  SchedulesTabScreen: function SchedulesProbe() {
    const [tab, setTab] = useState("Schedules");
    return createElement("button", { onClick: () => setTab("History") }, tab);
  },
}));
vi.mock("../../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("../../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../WorkspaceEmptyDetail", () => ({ WorkspaceEmptyDetail: () => null }));
vi.mock("../../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children: ReactNode }) => createElement("div", null, children),
}));
vi.mock("../../../components/ui/useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ fabClearance: 64, scale: 1, fabSize: 56 }),
}));
vi.mock("../../botvis/SessionCenterScreen", () => ({ SessionCenterScreen: () => null }));
vi.mock("./AndroidWorkspaceNavigation", () => ({
  AndroidWorkspaceNavigation: () => null,
  FloatingWorkspaceTabs: () => null,
}));
vi.mock("./WorkspaceNoTabs", () => ({ WorkspaceNoTabs: () => null }));
vi.mock("../../../components/ui/Pane", () => ({ usePaneRole: () => "screen" }));
vi.mock("./AndroidWorkspaceSidebar.android", () => ({ AndroidWorkspaceSidebar: () => null }));
vi.mock("../../../components/ui/WorkspaceAppBar.android", () => ({
  WorkspaceAppBarScope: ({ children }: { children: ReactNode }) => children,
}));

function setup(split: boolean, floating: boolean, state = selected("schedules")) {
  mocks.split = split;
  mocks.floating = floating;
  mocks.state = state;
  mocks.openWorkspaceTab = () => undefined;
  mocks.backListeners.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return { [Symbol.dispose]: () => vi.unstubAllGlobals() };
}

function selected(tab: WorkspaceTab) {
  return workspaceTabsReducer(initialWorkspaceTabsState(), { type: "select", tab });
}

/** Android calls the newest listener first and stops at the first that handles Back. */
function pressBack() {
  return [...mocks.backListeners].reverse().some((listener) => listener());
}

it("Back from the Projects tab returns to Bots instead of leaving the app", async () => {
  using _actEnvironment = setup(false, false, selected("projects"));
  const opened: string[] = [];
  mocks.openWorkspaceTab = (tab) => opened.push(tab);
  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  await act(async () => root.render(createElement(WorkspaceRootScreen)));

  expect(pressBack()).toBe(true);
  expect(opened).toEqual(["bots"]);
});

it.each([false, true])(
  "keeps the Schedules page mounted through navigation bar transitions (floating: %s)",
  async (floating) => {
    using _actEnvironment = setup(false, floating);
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    await act(async () => root.render(createElement(WorkspaceRootScreen)));

    const button = container.querySelector("button")!;
    await act(async () => button.click());
    expect(button.textContent).toBe("History");

    for (const nextFloating of [!floating, floating, !floating, floating]) {
      mocks.floating = nextFloating;
      await act(async () => root.render(createElement(WorkspaceRootScreen)));
      expect(container.querySelector("button")?.textContent).toBe("History");
      expect(container.querySelector("button")).toBe(button);
    }
  },
);
