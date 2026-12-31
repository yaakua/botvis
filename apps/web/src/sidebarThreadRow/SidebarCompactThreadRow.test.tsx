import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

// The jsdom test environment cannot load this repo's test setup (it imports
// `node:sea`), so the DOM is installed by hand before React and Base UI load.
await vi.hoisted(async () => {
  // @ts-expect-error jsdom ships no type declarations and this repo has no @types/jsdom.
  const { JSDOM } = await import("jsdom");
  const { window } = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const source = window as unknown as Record<string, unknown>;
  // Node's own event classes cannot be dispatched on jsdom nodes.
  const replaced = new Set(["navigator", "Event", "CustomEvent", "EventTarget"]);
  for (const key of Object.getOwnPropertyNames(window)) {
    if (replaced.has(key) || !(key in globalThis)) {
      Object.defineProperty(globalThis, key, { configurable: true, value: source[key] });
    }
  }
  Object.defineProperty(globalThis, "window", { configurable: true, value: window });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
});

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
type Root = import("react-dom/client").Root;

const surface = vi.hoisted(() => ({ sidebarThreadRow: "upcomputer" as "upstream" | "upcomputer" }));
vi.mock("../product/productFlags", () => ({
  productSurface: () => surface.sidebarThreadRow,
}));
// Stands in for the Tasks feature's run badge: it replaces the time on one thread.
vi.mock("../product/ProductSlots", () => ({
  ProductThreadRowAccessory: (props: { threadId: string; fallback: unknown }) =>
    props.threadId === "with-runs" ? <span data-testid="task-runs">2 runs</span> : props.fallback,
}));
vi.mock("../components/ProjectFavicon", () => ({
  ProjectFavicon: () => <span data-testid="project-favicon" />,
}));
vi.mock("../state/entities", () => ({
  useProjects: () => [],
  useServerConfigs: () => new Map(),
}));

import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import type { SidebarCompactThreadRowProps } from "./SidebarCompactThreadRow";

const { __setClientSettingsForTests, persistClientSettingsPatch } =
  await import("../hooks/useSettings");
const { SidebarCompactThreadRow } = await import("./SidebarCompactThreadRow");
const { useSidebarThreadRowSurface } = await import("./threadListSetting");

const environmentId = "env-local";
const HOUR = 60 * 60 * 1000;
const FIXED_NOW_MS = Date.UTC(2026, 11, 1, 12, 0, 0);
const FIXED_NOW_ISO = new Date(FIXED_NOW_MS).toISOString();

function thread(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    environmentId,
    projectId: "project",
    title: `Thread ${id}`,
    lastVisitedAt: new Date(FIXED_NOW_MS - HOUR).toISOString(),
    latestRun: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: null,
    // The label counts from the start of the current minute.
    latestUserMessageAt: new Date(FIXED_NOW_MS - 3 * HOUR - 60_000).toISOString(),
    updatedAt: new Date(FIXED_NOW_MS - 3 * HOUR - 60_000).toISOString(),
    titleRegeneration: null,
    ...overrides,
  } as unknown as SidebarCompactThreadRowProps["thread"];
}

const spies = {
  onThreadClick: vi.fn(),
  onThreadActivate: vi.fn(),
  onStartRename: vi.fn(),
  onRenameTitleChange: vi.fn(),
  onCommitRename: vi.fn(),
  onCancelRename: vi.fn(),
  onContextMenu: vi.fn(),
};

function rowProps(
  overrides: Partial<SidebarCompactThreadRowProps> = {},
): SidebarCompactThreadRowProps {
  return {
    thread: thread("plain"),
    variantAction: "settle",
    sweepAction: null,
    snoozeWakeLabelText: null,
    isActive: false,
    jumpLabel: null,
    project: {
      id: "project",
      environmentId,
      title: "UpComputer",
      workspaceRoot: "/work/upcomputer",
    } as unknown as SidebarCompactThreadRowProps["project"],
    projectDisplayName: "UpComputer",
    isRenaming: false,
    renamingTitle: "",
    ...spies,
    ...overrides,
  };
}

/** Upstream's row, as the sidebar would get it with "Detailed". */
function UpstreamRow(props: SidebarCompactThreadRowProps) {
  return <li data-testid="sidebar-row-upstream">{props.thread.title}</li>;
}

/** The sidebar's hook line: one list, and the row component follows the setting. */
function ThreadList(props: { readonly rows: ReadonlyArray<SidebarCompactThreadRowProps> }) {
  const ThreadRow =
    useSidebarThreadRowSurface() === "upcomputer" ? SidebarCompactThreadRow : UpstreamRow;
  return (
    <ul>
      {props.rows.map((row) => (
        <ThreadRow key={row.thread.id} {...row} />
      ))}
    </ul>
  );
}

let root: Root;
let container: HTMLDivElement;

function render(rows: ReadonlyArray<SidebarCompactThreadRowProps>) {
  return act(async () => {
    root.render(<ThreadList rows={rows} />);
  });
}

function setThreadList(value: "compact" | "detailed") {
  return act(async () => {
    await persistClientSettingsPatch({ sidebarThreadList: value }, async () => undefined);
  });
}

const compactRows = () => [
  ...container.querySelectorAll<HTMLElement>("[data-testid='sidebar-row-compact']"),
];

beforeEach(() => {
  vi.useFakeTimers({ now: FIXED_NOW_MS, toFake: ["Date"] });
  surface.sidebarThreadRow = "upcomputer";
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  for (const spy of Object.values(spies)) spy.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("Thread list setting", () => {
  it("defaults to Compact", async () => {
    expect(DEFAULT_CLIENT_SETTINGS.sidebarThreadList).toBe("compact");
    await render([rowProps()]);
    expect(compactRows()).toHaveLength(1);
  });

  it("switches between compact and upstream rows at once, with the same props", async () => {
    const rows = [rowProps(), rowProps({ thread: thread("second") })];
    await render(rows);
    expect(compactRows()).toHaveLength(2);

    await setThreadList("detailed");
    expect(compactRows()).toHaveLength(0);
    expect(
      [...container.querySelectorAll("[data-testid='sidebar-row-upstream']")].map(
        (row) => row.textContent,
      ),
    ).toEqual(["Thread plain", "Thread second"]);

    await setThreadList("compact");
    expect(compactRows()).toHaveLength(2);
  });

  it("keeps upstream's rows in a build with the upstream surface", async () => {
    surface.sidebarThreadRow = "upstream";
    await render([rowProps()]);
    expect(compactRows()).toHaveLength(0);
    expect(container.querySelector("[data-testid='sidebar-row-upstream']")).not.toBeNull();
  });
});

describe("SidebarCompactThreadRow", () => {
  it("shows the project icon, title and relative time on one line", async () => {
    await render([rowProps()]);
    const [row] = compactRows();
    expect(row?.querySelector("[data-testid='project-favicon']")).not.toBeNull();
    expect(row?.textContent).toContain("Thread plain");
    expect(row?.textContent).toContain("3h");
    expect(row?.getAttribute("aria-label")).toBe("Thread plain, UpComputer");
    expect(row?.querySelector("[data-testid='sidebar-row-status']")).toBeNull();
  });

  it("advances the relative time each minute without a re-mount", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 10, 10, 12, 0, 30), toFake: ["setTimeout", "Date"] });
    try {
      await render([
        rowProps({
          thread: thread("recent", { latestUserMessageAt: "2026-11-10T11:51:00.000Z" }),
        }),
      ]);
      const [row] = compactRows();
      expect(row?.textContent).toContain("9m");

      await act(async () => vi.advanceTimersByTime(30_000));
      expect(compactRows()[0]).toBe(row);
      expect(row?.textContent).toContain("10m");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows upstream's statuses as V1's text labels before the title, without an icon", async () => {
    const completedAt = FIXED_NOW_ISO;
    await render([
      rowProps({ thread: thread("working", { runtime: { status: "running" } }) }),
      rowProps({ thread: thread("waiting", { runtime: { status: "idle" } }) }),
      rowProps({ thread: thread("input", { hasPendingUserInput: true }) }),
      rowProps({ thread: thread("approval", { hasPendingApprovals: true }) }),
      rowProps({ thread: thread("failed", { runtime: { status: "failed" } }) }),
      rowProps({
        thread: thread("limited", {
          runtime: { status: "failed", lastErrorClass: "usage_limit" },
        }),
      }),
      rowProps({ thread: thread("unread", { latestRun: { completedAt } }) }),
      rowProps({ thread: thread("read") }),
    ]);
    const labels = compactRows().map((row) =>
      row.querySelector<HTMLElement>("[data-testid='sidebar-row-status']"),
    );
    expect(labels.map((label) => label?.textContent ?? null)).toEqual([
      "Working",
      "Waiting",
      "Awaiting Input",
      "Pending Approval",
      "Failed",
      "Limited",
      "Completed",
      null,
    ]);
    // Waiting uses amber warning token to match Bot's All Sessions; Limited uses warning token.
    expect(labels[1]?.classList.contains("text-warning-foreground")).toBe(true);
    expect(labels[5]?.classList.contains("text-warning-foreground")).toBe(true);
    for (const [index, row] of compactRows().entries()) {
      // Only the actions button and quick-preview button retain icons.
      expect(
        [...row.querySelectorAll("svg")].every((icon) =>
          icon.closest(
            "button[aria-label^='Thread actions'], button[data-testid='sidebar-row-preview-button']",
          ),
        ),
      ).toBe(true);
      // V1's placement: the label sits right before the title.
      if (labels[index]) {
        expect(labels[index]?.nextElementSibling?.textContent).toMatch(/^Thread /);
      }
    }
  });

  it("uses semantic status dot colors matching Botvis status tokens", async () => {
    const completedAt = "2026-12-01T10:05:00.000Z";
    const visitedBefore = "2026-12-01T10:00:00.000Z";
    await render([
      rowProps({ thread: thread("working", { runtime: { status: "running" } }) }),
      rowProps({
        thread: thread("waiting", {
          runtime: { status: "running" },
          blockedOnThreadWait: true,
        }),
      }),
      rowProps({ thread: thread("input", { hasPendingUserInput: true }) }),
      rowProps({ thread: thread("approval", { hasPendingApprovals: true }) }),
      rowProps({
        thread: thread("failed-unseen", {
          lastVisitedAt: visitedBefore,
          runtime: { status: "failed" },
          latestRun: { status: "failed", completedAt },
        }),
      }),
      rowProps({
        thread: thread("failed-seen", {
          lastVisitedAt: completedAt,
          runtime: { status: "failed" },
          latestRun: { status: "failed", completedAt: visitedBefore },
        }),
      }),
      rowProps({
        thread: thread("limited-unseen", {
          lastVisitedAt: visitedBefore,
          runtime: { status: "failed", lastErrorClass: "usage_limit" },
          latestRun: { status: "failed", completedAt },
        }),
      }),
      rowProps({
        thread: thread("unread", {
          lastVisitedAt: visitedBefore,
          latestRun: { completedAt },
        }),
      }),
    ]);
    const dots = compactRows().map((row) =>
      row.querySelector<HTMLElement>("[data-testid='sidebar-row-status-dot']"),
    );
    expect(dots[0]?.classList.contains("bg-info")).toBe(true);
    expect(dots[1]?.classList.contains("bg-warning")).toBe(true);
    expect(dots[2]?.classList.contains("bg-indigo-500")).toBe(true);
    expect(dots[3]?.classList.contains("bg-warning")).toBe(true);
    expect(dots[4]?.classList.contains("bg-error")).toBe(true);
    expect(dots[5]?.classList.contains("bg-error")).toBe(true);
    expect(dots[6]?.classList.contains("bg-warning")).toBe(true);
    expect(dots[7]?.classList.contains("bg-success")).toBe(true);
    expect(dots[7]?.classList.contains("bg-warning")).toBe(false);
  });

  it("keeps running, unread, and active titles full-contrast while dimming read idle titles", async () => {
    const completedAt = FIXED_NOW_ISO;
    await render([
      rowProps({ thread: thread("read") }),
      rowProps({ thread: thread("unread", { latestRun: { completedAt } }) }),
      rowProps({
        thread: thread("working", {
          runtime: { status: "running" },
          titleRegeneration: { startedAt: completedAt, trigger: "auto" },
        }),
      }),
      rowProps({ thread: thread("open"), isActive: true }),
    ]);
    const titles = compactRows().map((row) => row.querySelector("span[aria-hidden]")!.className);
    // Read idle threads stay soft muted gray.
    expect(titles[0]).toContain("text-sidebar-muted-foreground");
    expect(titles[0]).not.toContain("font-medium");
    // Unread, running (even while regenerating title), and active threads stay full-contrast.
    for (const activeTitle of [titles[1], titles[2], titles[3]]) {
      expect(activeTitle).toContain("text-foreground");
      expect(activeTitle).toContain("font-medium");
      expect(activeTitle).not.toContain("text-sidebar-muted-foreground");
      expect(activeTitle).not.toContain("opacity-55");
    }
  });

  it("uses dedicated amber row surfaces for waiting rows without altering normal active rows", async () => {
    await render([
      rowProps({
        thread: thread("waiting-active", { runtime: { status: "idle" } }),
        isActive: true,
      }),
      rowProps({
        thread: thread("waiting-rest", { runtime: { status: "idle" } }),
        isActive: false,
      }),
      rowProps({
        thread: thread("normal-active"),
        isActive: true,
      }),
    ]);
    const [waitingActive, waitingRest, normalActive] = compactRows();
    expect(waitingActive?.className).toContain("bg-warning/12");
    expect(waitingActive?.className).toContain("ring-warning/30");
    expect(waitingActive?.className).not.toContain("bg-primary/10");
    expect(waitingRest?.className).toContain("bg-warning/[0.06]");
    expect(waitingRest?.className).toContain("ring-warning/20");
    expect(normalActive?.className).toContain("bg-primary/10");
  });

  it("renders the shelves' rows compactly: snoozed and working", async () => {
    await render([
      rowProps({
        thread: thread("snoozed"),
        variantAction: "unsnooze",
        snoozeWakeLabelText: "2h",
      }),
      rowProps({ thread: thread("working", { runtime: { status: "running" } }) }),
    ]);
    const [snoozed, working] = compactRows();
    // Snoozed rows show when they come back, not when they were last touched.
    expect(snoozed?.textContent).toContain("2h");
    expect(snoozed?.textContent).not.toContain("3h");
    expect(working?.querySelector("[data-testid='sidebar-row-status']")?.textContent).toBe(
      "Working",
    );
  });

  it("opens upstream's thread actions from the … button and keeps the row highlighted", async () => {
    await render([rowProps()]);
    const [row] = compactRows();
    const actions = container.querySelector<HTMLButtonElement>(
      "button[aria-label='Thread actions for Thread plain']",
    )!;
    await act(async () => actions.click());

    expect(spies.onContextMenu).toHaveBeenCalledTimes(1);
    expect(spies.onContextMenu.mock.calls[0]?.[0]).toEqual({
      environmentId,
      threadId: "plain",
    });
    expect(spies.onThreadClick).not.toHaveBeenCalled();
    expect(row?.classList.contains("bg-sidebar-row-hover")).toBe(true);
    expect(actions.classList.contains("opacity-100")).toBe(true);

    // Moving through the menu keeps it; choosing an item or dismissing it lets go.
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown" }));
    });
    expect(row?.classList.contains("bg-sidebar-row-hover")).toBe(true);
    await act(async () => {
      document.body.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(row?.classList.contains("bg-sidebar-row-hover")).toBe(false);
    expect(actions.classList.contains("opacity-0")).toBe(true);
  });

  it("opens the same actions on right-click", async () => {
    await render([rowProps()]);
    await act(async () => {
      compactRows()[0]?.dispatchEvent(
        new window.MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 20 }),
      );
    });
    expect(spies.onContextMenu).toHaveBeenCalledWith(
      { environmentId, threadId: "plain" },
      { x: 10, y: 20 },
      "mouse",
    );
  });

  it("keeps the task-run badge in place of the time", async () => {
    await render([rowProps({ thread: thread("with-runs") }), rowProps()]);
    const [withRuns, plain] = compactRows();
    const badge = withRuns?.querySelector("[data-testid='task-runs']");
    expect(badge?.textContent).toBe("2 runs");
    expect(withRuns?.textContent).not.toContain("3h");
    expect(plain?.querySelector("[data-testid='task-runs']")).toBeNull();
    // The time and the badge take the title's size, as in V1.
    const time = [...(plain?.querySelectorAll("span") ?? [])].find(
      (span) => span.textContent === "3h",
    );
    expect(time?.closest(".text-sm, .text-xs")?.classList.contains("text-sm")).toBe(true);
    expect(badge?.closest(".text-sm, .text-xs")?.classList.contains("text-sm")).toBe(true);
  });

  it("opens and renames the thread like upstream's row", async () => {
    await render([rowProps()]);
    await act(async () => compactRows()[0]?.click());
    expect(spies.onThreadClick).toHaveBeenCalledTimes(1);
    await act(async () => {
      compactRows()[0]?.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
    });
    expect(spies.onStartRename).toHaveBeenCalledWith(
      { environmentId, threadId: "plain" },
      "Thread plain",
    );

    await render([rowProps({ isRenaming: true, renamingTitle: "Renamed" })]);
    const input = container.querySelector<HTMLInputElement>("input[aria-label='Thread title']")!;
    await act(async () => {
      input.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    });
    expect(spies.onCommitRename).toHaveBeenCalledWith(
      { environmentId, threadId: "plain" },
      "Renamed",
      "Thread plain",
    );
  });

  it("shows a bordered project badge on flat session rows when enabled, and hides it in folder rows", async () => {
    await render([
      rowProps({ thread: thread("session"), showProjectBadge: true }),
      rowProps({ thread: thread("folder-child"), variant: "folder", showProjectBadge: true }),
      rowProps({ thread: thread("no-project"), projectDisplayName: null, showProjectBadge: true }),
    ]);
    const [sessionRow, folderRow, noProjectRow] = compactRows();
    const badge = sessionRow?.querySelector("[data-testid='sidebar-row-project-badge']");
    expect(badge?.textContent).toBe("UpComputer");
    expect(folderRow?.querySelector("[data-testid='sidebar-row-project-badge']")).toBeNull();
    expect(noProjectRow?.querySelector("[data-testid='sidebar-row-project-badge']")).toBeNull();
  });

  it("shows a direct hover archive button on completed threads and omits it while running", async () => {
    const onArchive = vi.fn();
    await render([
      rowProps({ thread: thread("completed"), onArchive }),
      rowProps({ thread: thread("running", { runtime: { status: "running" } }), onArchive }),
    ]);
    const [completedRow, runningRow] = compactRows();
    const archiveButton = completedRow?.querySelector<HTMLButtonElement>(
      "[data-testid='sidebar-row-archive-button']",
    );
    expect(archiveButton).not.toBeNull();
    expect(runningRow?.querySelector("[data-testid='sidebar-row-archive-button']")).toBeNull();

    await act(async () => archiveButton?.click());
    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(onArchive).toHaveBeenCalledWith({ environmentId, threadId: "completed" });
    expect(spies.onThreadClick).not.toHaveBeenCalled();
  });

  it("renders the thread provider icon on both flat session rows and single-line rows", async () => {
    const providerEntryByInstanceId = new Map([
      [
        "antigravity",
        {
          instanceId: "antigravity",
          driverKind: "antigravity",
          enabled: true,
          displayName: "Antigravity",
          accentColor: undefined,
          acpRegistryAgentId: undefined,
          acpRegistryIconUrl: undefined,
          models: [],
        },
      ],
    ]) as unknown as NonNullable<SidebarCompactThreadRowProps["providerEntryByInstanceId"]>;
    const withProvider = (id: string) =>
      thread(id, {
        modelSelection: {
          instanceId: "antigravity",
          provider: "antigravity",
          model: "gemini-2.5-pro",
        },
        providerInstanceHistory: [],
      });
    await render([
      rowProps({
        thread: withProvider("flat-session"),
        showProjectBadge: true,
        providerEntryByInstanceId,
      }),
      rowProps({
        thread: withProvider("folder-session"),
        variant: "folder",
        providerEntryByInstanceId,
      }),
      rowProps({
        thread: withProvider("no-map"),
        showProjectBadge: true,
      }),
    ]);
    const [flatRow, folderRow, noMapRow] = compactRows();
    expect(flatRow?.querySelector("[data-testid='sidebar-row-provider-icon']")).not.toBeNull();
    expect(folderRow?.querySelector("[data-testid='sidebar-row-provider-icon']")).not.toBeNull();
    expect(noMapRow?.querySelector("[data-testid='sidebar-row-provider-icon']")).toBeNull();
  });
});
