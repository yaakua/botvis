import type { Conversation } from "@botvis/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { BotSidebarStatusKind } from "./BotvisSidebarSection.logic.ts";
import {
  buildConversationTabContextMenuItems,
  closeConversationShortcutLabel,
  computeConversationMenuBadgeCount,
  computeTabStripOverflow,
  countViewportOverflowTabs,
  matchesCloseConversationShortcut,
  partitionHiddenConversationsForMenu,
  resolveAfterClosingConversationTabs,
  resolveCloseActiveConversationTabAction,
  resolveConversationTabBatchClose,
  resolveHorizontalWheelDelta,
  selectAutoHiddenTabIds,
  sortTabsForConversationMenu,
  type ConversationTabCloseCandidate,
  type MeasuredTabCandidate,
} from "./BotConversationTabBar.logic.ts";

function makeConv(id: string, updatedAt: string): Conversation {
  return {
    id,
    botId: "bot-1",
    title: id,
    scope: "global",
    projectId: null,
    createdAt: updatedAt,
    updatedAt,
  };
}

describe("BotConversationTabBar.logic", () => {
  it("reports no overflow when content fits within epsilon", () => {
    expect(computeTabStripOverflow({ scrollLeft: 0, scrollWidth: 400, clientWidth: 400 })).toEqual({
      canScrollLeft: false,
      canScrollRight: false,
      isOverflowing: false,
    });
    expect(computeTabStripOverflow({ scrollLeft: 0, scrollWidth: 402, clientWidth: 400 })).toEqual({
      canScrollLeft: false,
      canScrollRight: false,
      isOverflowing: false,
    });
    // The overflow menu itself must not keep the strip overflowing after a resize.
    expect(
      computeTabStripOverflow({
        scrollLeft: 0,
        scrollWidth: 400,
        clientWidth: 378,
        availableWidth: 410,
      }),
    ).toEqual({ canScrollLeft: false, canScrollRight: false, isOverflowing: false });
  });

  it("tracks left, middle, and right overflow edges", () => {
    expect(computeTabStripOverflow({ scrollLeft: 0, scrollWidth: 700, clientWidth: 400 })).toEqual({
      canScrollLeft: false,
      canScrollRight: true,
      isOverflowing: true,
    });

    expect(
      computeTabStripOverflow({ scrollLeft: 120, scrollWidth: 700, clientWidth: 400 }),
    ).toEqual({
      canScrollLeft: true,
      canScrollRight: true,
      isOverflowing: true,
    });

    expect(
      computeTabStripOverflow({ scrollLeft: 299, scrollWidth: 700, clientWidth: 400 }),
    ).toEqual({
      canScrollLeft: true,
      canScrollRight: false,
      isOverflowing: true,
    });
  });

  it("maps dominant vertical wheel motion to horizontal scroll and preserves trackpad horizontal motion", () => {
    expect(resolveHorizontalWheelDelta({ deltaX: 0, deltaY: 48 })).toBe(48);
    expect(resolveHorizontalWheelDelta({ deltaX: 4, deltaY: -36 })).toBe(-36);
    expect(resolveHorizontalWheelDelta({ deltaX: 40, deltaY: 12 })).toBeNull();
    expect(resolveHorizontalWheelDelta({ deltaX: 0, deltaY: 0 })).toBeNull();
  });

  it("caps non-today read/idle hidden conversations to 3 and keeps unread/active items visible", () => {
    const now = new Date(2026, 11, 15, 14, 0, 0);
    const yesterday = new Date(2026, 11, 14, 10, 0, 0).toISOString();
    const hidden = [
      makeConv("conv_sched_unread", yesterday),
      makeConv("conv-main", yesterday),
      makeConv("conv_sched_old_2", yesterday),
      makeConv("conv_sched_old_3", yesterday),
      makeConv("conv_sched_old_4", yesterday),
      makeConv("conv_sched_old_5", yesterday),
    ];
    const statuses = new Map<string, BotSidebarStatusKind>([["conv_sched_unread", "unread"]]);
    const result = partitionHiddenConversationsForMenu({
      hiddenConversations: hidden,
      conversationStatusById: statuses,
      now,
    });

    expect(result.visibleHidden.map((c) => c.id)).toEqual([
      "conv_sched_unread",
      "conv-main",
      "conv_sched_old_2",
      "conv_sched_old_3",
    ]);
    expect(result.overflowHiddenCount).toBe(2);
    expect(result.priorityHiddenCount).toBe(1);
    expect(result.clearableIdleIds).toEqual([
      "conv-main",
      "conv_sched_old_2",
      "conv_sched_old_3",
      "conv_sched_old_4",
      "conv_sched_old_5",
    ]);
    expect(
      computeConversationMenuBadgeCount({
        autoHiddenTabCount: 2,
        priorityHiddenCount: result.priorityHiddenCount,
      }),
    ).toBe(3);
    expect(
      computeConversationMenuBadgeCount({
        autoHiddenTabCount: 0,
        overflowTabCount: 0,
        priorityHiddenCount: 0,
      }),
    ).toBe(0);
    expect(
      computeConversationMenuBadgeCount({
        autoHiddenTabCount: 2,
        overflowTabCount: 1,
        priorityHiddenCount: 0,
      }),
    ).toBe(3);
  });

  it("counts tabs clipped or scrolled outside the viewport", () => {
    const bounds = [
      { left: 0, right: 160 },
      { left: 164, right: 324 },
      { left: 328, right: 488 },
      { left: 492, right: 652 },
      { left: 656, right: 816 },
    ];
    expect(countViewportOverflowTabs({ tabBounds: bounds, scrollLeft: 0, clientWidth: 820 })).toBe(
      0,
    );
    expect(countViewportOverflowTabs({ tabBounds: bounds, scrollLeft: 0, clientWidth: 500 })).toBe(
      2,
    );
    expect(
      countViewportOverflowTabs({ tabBounds: bounds, scrollLeft: 164, clientWidth: 500 }),
    ).toBe(2);
    expect(
      countViewportOverflowTabs({
        tabBounds: [{ left: 0, right: 200 }],
        scrollLeft: 0,
        clientWidth: 120,
      }),
    ).toBe(0);
  });

  it("shows more read/idle conversations when they occurred today (up to todayLimit) and hides older ones", () => {
    const now = new Date(2026, 11, 15, 14, 0, 0);
    const todayTs = (hour: number) => new Date(2026, 11, 15, hour, 0, 0).toISOString();
    const yesterdayTs = new Date(2026, 11, 14, 18, 0, 0).toISOString();

    const hidden = [
      makeConv("conv_sched_t1", todayTs(13)),
      makeConv("conv_sched_t2", todayTs(12)),
      makeConv("conv_sched_t3", todayTs(11)),
      makeConv("conv_sched_t4", todayTs(10)),
      makeConv("conv_sched_t5", todayTs(9)),
      makeConv("conv_sched_y1", yesterdayTs),
      makeConv("conv_sched_y2", yesterdayTs),
    ];
    const result = partitionHiddenConversationsForMenu({
      hiddenConversations: hidden,
      conversationStatusById: new Map(),
      now,
    });

    expect(result.visibleHidden.map((c) => c.id)).toEqual([
      "conv_sched_t1",
      "conv_sched_t2",
      "conv_sched_t3",
      "conv_sched_t4",
      "conv_sched_t5",
    ]);
    expect(result.overflowHiddenCount).toBe(2);
  });

  it("fills up to 3 total with older items when fewer than 3 idle conversations happened today", () => {
    const now = new Date(2026, 11, 15, 14, 0, 0);
    const todayTs = new Date(2026, 11, 15, 9, 0, 0).toISOString();
    const yesterdayTs = new Date(2026, 11, 14, 18, 0, 0).toISOString();

    const hidden = [
      makeConv("conv_sched_t1", todayTs),
      makeConv("conv_sched_y1", yesterdayTs),
      makeConv("conv_sched_y2", yesterdayTs),
      makeConv("conv_sched_y3", yesterdayTs),
    ];
    const result = partitionHiddenConversationsForMenu({
      hiddenConversations: hidden,
      conversationStatusById: new Map(),
      now,
    });

    expect(result.visibleHidden.map((c) => c.id)).toEqual([
      "conv_sched_t1",
      "conv_sched_y1",
      "conv_sched_y2",
    ]);
    expect(result.overflowHiddenCount).toBe(1);
  });

  it("does not auto-hide any tabs when the container width fits all candidates", () => {
    const candidates: MeasuredTabCandidate[] = [
      { id: "conv-read-old", priority: false, width: 160, activityMs: 1_000, createdMs: 1_000 },
      { id: "conv-read-recent", priority: false, width: 160, activityMs: 2_000, createdMs: 2_000 },
      { id: "conv-unread", priority: true, width: 160, activityMs: 3_000, createdMs: 3_000 },
      { id: "__draft__", priority: true, width: 90, activityMs: Infinity, createdMs: Infinity },
    ];
    // Total tabs width = 160*3 + 90 + 3*4 = 582px; + button = 24px + 4px gap -> needs >= 610px without menu.
    expect([
      ...selectAutoHiddenTabIds({
        candidates,
        containerWidth: 800,
        newChatButtonWidth: 24,
        menuTriggerWidth: 42,
        hasBaseHistoryEntries: false,
      }),
    ]).toEqual([]);

    // Still fits with base history menu already reserved (610 + 42 + 4 = 656px <= 700px).
    expect([
      ...selectAutoHiddenTabIds({
        candidates,
        containerWidth: 700,
        newChatButtonWidth: 24,
        menuTriggerWidth: 42,
        hasBaseHistoryEntries: true,
      }),
    ]).toEqual([]);

    // Fits with compact history trigger (chevron-only, 24px) even when badge trigger (42px) would not.
    expect([
      ...selectAutoHiddenTabIds({
        candidates,
        containerWidth: 642,
        newChatButtonWidth: 24,
        menuTriggerWidth: 42,
        baseHistoryMenuTriggerWidth: 24,
        hasBaseHistoryEntries: true,
      }),
    ]).toEqual([]);

    // Never auto-hides before layout measurement completes.
    expect([
      ...selectAutoHiddenTabIds({
        candidates,
        containerWidth: 0,
        newChatButtonWidth: 24,
        menuTriggerWidth: 42,
        hasBaseHistoryEntries: false,
      }),
    ]).toEqual([]);
  });

  it("auto-hides oldest read tabs first only when candidates exceed available width, keeping priority tabs visible", () => {
    const candidates: MeasuredTabCandidate[] = [
      { id: "conv-old-short", priority: false, width: 80, activityMs: 1_000, createdMs: 1_000 },
      { id: "conv-mid", priority: false, width: 160, activityMs: 2_000, createdMs: 2_000 },
      { id: "conv-recent", priority: false, width: 160, activityMs: 3_000, createdMs: 3_000 },
      { id: "conv-unread", priority: true, width: 160, activityMs: 4_000, createdMs: 4_000 },
      { id: "conv-selected", priority: true, width: 160, activityMs: 5_000, createdMs: 5_000 },
    ];
    // stripAreaBudget = 600 - 24 - 4 = 572; menuReservation = 42 + 4 = 46; budgetWithMenu = 526.
    // Priority tabs: 160 + 4 + 160 = 324.
    // Adding conv-recent: 324 + 4 + 160 = 488 <= 526 (kept).
    // Adding conv-mid: 488 + 4 + 160 = 652 > 526 (hidden; strict priority stops so conv-old-short is also hidden).
    expect([
      ...selectAutoHiddenTabIds({
        candidates,
        containerWidth: 600,
        newChatButtonWidth: 24,
        menuTriggerWidth: 42,
        hasBaseHistoryEntries: false,
      }),
    ]).toEqual(["conv-mid", "conv-old-short"]);

    // When container is too narrow even for priority tabs, hide all read tabs but never hide priority tabs.
    expect([
      ...selectAutoHiddenTabIds({
        candidates,
        containerWidth: 320,
        newChatButtonWidth: 24,
        menuTriggerWidth: 42,
        hasBaseHistoryEntries: false,
      }),
    ]).toEqual(["conv-recent", "conv-mid", "conv-old-short"]);
  });

  it("orders dropdown tabs as draft, active statuses, unread, then read without changing strip order", () => {
    const ordered = sortTabsForConversationMenu([
      {
        id: "read-old",
        active: false,
        status: "idle",
        activityMs: 1_000,
        createdMs: 1_000,
      },
      {
        id: "read-selected",
        active: true,
        status: "idle",
        activityMs: 500,
        createdMs: 500,
      },
      {
        id: "unread-older",
        active: false,
        status: "unread",
        activityMs: 2_000,
        createdMs: 2_000,
      },
      {
        id: "running-1",
        active: false,
        status: "running",
        activityMs: 1_500,
        createdMs: 1_500,
      },
      {
        id: "attention-1",
        active: false,
        status: "attention",
        activityMs: 1_200,
        createdMs: 1_200,
      },
      {
        id: "read-recent",
        active: false,
        status: "idle",
        activityMs: 4_000,
        createdMs: 4_000,
      },
      {
        id: "unread-newer",
        active: false,
        status: "unread",
        activityMs: 3_000,
        createdMs: 3_000,
      },
      {
        id: "__draft__",
        active: true,
        status: "idle",
        isDraft: true,
        activityMs: Infinity,
        createdMs: Infinity,
      },
    ]);

    expect(ordered.map((tab) => tab.id)).toEqual([
      "__draft__",
      "attention-1",
      "running-1",
      "unread-newer",
      "unread-older",
      "read-selected",
      "read-recent",
      "read-old",
    ]);
  });

  it("matches Cmd+W on macOS and Ctrl+W on non-macOS while rejecting extra modifiers", () => {
    const base = {
      key: "w",
      code: "KeyW",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    };

    expect(matchesCloseConversationShortcut({ ...base, metaKey: true }, "MacIntel")).toBe(true);
    expect(matchesCloseConversationShortcut({ ...base, metaKey: true, key: "W" }, "MacIntel")).toBe(
      true,
    );
    expect(matchesCloseConversationShortcut({ ...base, metaKey: true, key: "ц" }, "MacIntel")).toBe(
      true,
    );
    expect(matchesCloseConversationShortcut({ ...base, ctrlKey: true }, "MacIntel")).toBe(false);
    expect(
      matchesCloseConversationShortcut({ ...base, metaKey: true, shiftKey: true }, "MacIntel"),
    ).toBe(false);
    expect(
      matchesCloseConversationShortcut({ ...base, metaKey: true, altKey: true }, "MacIntel"),
    ).toBe(false);

    expect(matchesCloseConversationShortcut({ ...base, ctrlKey: true }, "Win32")).toBe(true);
    expect(matchesCloseConversationShortcut({ ...base, metaKey: true }, "Win32")).toBe(false);
    expect(
      matchesCloseConversationShortcut({ ...base, ctrlKey: true, shiftKey: true }, "Linux x86_64"),
    ).toBe(false);

    expect(closeConversationShortcutLabel("MacIntel")).toBe("⌘W");
    expect(closeConversationShortcutLabel("Win32")).toBe("Ctrl+W");
  });

  it("resolves close action for active draft, idle, unread, and running conversation tabs", () => {
    const activeConversations = [makeConv("conv-1", "2026-12-20T00:00:00.000Z")];

    expect(
      resolveCloseActiveConversationTabAction({
        isDraftConversation: true,
        selectedConversationId: "conv-1",
        activeConversations,
        conversationStatusById: new Map(),
      }),
    ).toEqual({ kind: "close-draft" });

    expect(
      resolveCloseActiveConversationTabAction({
        isDraftConversation: true,
        selectedConversationId: null,
        activeConversations,
        conversationStatusById: new Map(),
      }),
    ).toEqual({ kind: "none" });

    expect(
      resolveCloseActiveConversationTabAction({
        isDraftConversation: false,
        selectedConversationId: "conv-1",
        activeConversations,
        conversationStatusById: new Map(),
      }),
    ).toEqual({ kind: "close-conversation", conversationId: "conv-1" });

    expect(
      resolveCloseActiveConversationTabAction({
        isDraftConversation: false,
        selectedConversationId: "conv-1",
        activeConversations,
        conversationStatusById: new Map([["conv-1", "unread"]]),
      }),
    ).toEqual({ kind: "close-conversation", conversationId: "conv-1" });

    for (const status of ["running", "waiting", "attention"] as const) {
      expect(
        resolveCloseActiveConversationTabAction({
          isDraftConversation: false,
          selectedConversationId: "conv-1",
          activeConversations,
          conversationStatusById: new Map([["conv-1", status]]),
        }),
      ).toEqual({ kind: "blocked-active" });
    }

    expect(
      resolveCloseActiveConversationTabAction({
        isDraftConversation: false,
        selectedConversationId: "missing",
        activeConversations,
        conversationStatusById: new Map(),
      }),
    ).toEqual({ kind: "none" });

    expect(
      resolveCloseActiveConversationTabAction({
        isDraftConversation: false,
        selectedConversationId: null,
        activeConversations,
        conversationStatusById: new Map(),
      }),
    ).toEqual({ kind: "none" });
  });

  it("resolves context menu close-left, close-right, close-others, and close-all plans while protecting active and auto-hidden tabs", () => {
    const allTabs: ConversationTabCloseCandidate[] = [
      { id: "c0-hidden", isDraft: false, canClose: true },
      { id: "c1-running", isDraft: false, canClose: false },
      { id: "c2-idle", isDraft: false, canClose: true },
      { id: "c3-unread", isDraft: false, canClose: true },
      { id: "__draft__", isDraft: true, canClose: true },
    ];
    // Suppose c0-hidden was auto-hidden by strip width, so only c1..__draft__ are visible.
    const visibleTabs = allTabs.slice(1);

    // On c1-running (leftmost visible tab): cannot close self or left, can close right / others / all.
    const tEn = (en: string) => en;
    const runningMenu = buildConversationTabContextMenuItems({
      targetTabId: "c1-running",
      targetActive: false,
      allTabs,
      visibleTabs,
      closeShortcutHint: "⌘W",
      t: tEn,
    });
    expect(runningMenu.map((item) => [item.id, Boolean(item.disabled)])).toEqual([
      ["close", true],
      ["close-others", false],
      ["close-left", true],
      ["close-right", false],
      ["close-all", false],
    ]);

    // On c2-idle: only c1-running is visibly to the left, so close-left is disabled; close-right closes c3 + draft.
    expect(
      resolveConversationTabBatchClose({
        action: "close-left",
        targetTabId: "c2-idle",
        allTabs,
        visibleTabs,
      }),
    ).toEqual({ conversationIds: [], closeDraft: false, preferredFallbackId: null });
    expect(
      resolveConversationTabBatchClose({
        action: "close-right",
        targetTabId: "c2-idle",
        allTabs,
        visibleTabs,
      }),
    ).toEqual({
      conversationIds: ["c3-unread"],
      closeDraft: true,
      preferredFallbackId: "c2-idle",
    });

    // On c3-unread: c2-idle is visibly to the left, so close-left closes BOTH auto-hidden c0 and visible c2 (skipping c1-running).
    expect(
      resolveConversationTabBatchClose({
        action: "close-left",
        targetTabId: "c3-unread",
        allTabs,
        visibleTabs,
      }),
    ).toEqual({
      conversationIds: ["c0-hidden", "c2-idle"],
      closeDraft: false,
      preferredFallbackId: "c3-unread",
    });

    // Close others on c3-unread includes auto-hidden c0, c2, and draft while skipping c1-running.
    expect(
      resolveConversationTabBatchClose({
        action: "close-others",
        targetTabId: "c3-unread",
        allTabs,
        visibleTabs,
      }),
    ).toEqual({
      conversationIds: ["c0-hidden", "c2-idle"],
      closeDraft: true,
      preferredFallbackId: "c3-unread",
    });

    // Close all closes every closable tab including auto-hidden c0 and draft, skipping c1-running.
    expect(
      resolveConversationTabBatchClose({
        action: "close-all",
        targetTabId: "c2-idle",
        allTabs,
        visibleTabs,
      }),
    ).toEqual({
      conversationIds: ["c0-hidden", "c2-idle", "c3-unread"],
      closeDraft: true,
      preferredFallbackId: null,
    });

    // Active tab shows shortcut detail and localized Chinese labels when locale is zh.
    const tZh = (_en: string, zh: string) => zh;
    const draftMenu = buildConversationTabContextMenuItems({
      targetTabId: "__draft__",
      targetActive: true,
      allTabs,
      visibleTabs,
      closeShortcutHint: "⌘W",
      t: tZh,
    });
    expect(draftMenu[0]).toMatchObject({
      id: "close",
      label: "关闭标签页",
      detail: "⌘W",
      disabled: false,
    });
    expect(draftMenu.find((item) => item.id === "close-left")).toMatchObject({
      label: "关闭左侧所有标签页",
      disabled: false,
    });
    expect(draftMenu.find((item) => item.id === "close-right")).toMatchObject({
      label: "关闭右侧所有标签页",
      disabled: true,
    });
    expect(draftMenu.find((item) => item.id === "close-all")).toMatchObject({
      label: "关闭所有标签页",
      separatorBefore: true,
      disabled: false,
    });
  });

  it("computes next tab selection cleanly across batch closes, running tabs, and draft state", () => {
    const convs = [
      makeConv("c1", "2026-12-20T01:00:00.000Z"),
      makeConv("c2", "2026-12-20T02:00:00.000Z"),
      makeConv("c3", "2026-12-20T03:00:00.000Z"),
    ];

    // Closing tabs to the right of c1 while viewing c3 switches to anchor c1.
    expect(
      resolveAfterClosingConversationTabs({
        activeConversations: convs,
        conversationStatusById: new Map(),
        selectedConversationId: "c3",
        preferredSelectedConversationId: "c3",
        isDraftConversation: false,
        closingConversationIds: ["c2", "c3"],
        preferredFallbackId: "c1",
      }),
    ).toEqual({
      closedConversationIds: ["c2", "c3"],
      nextSelectedConversationId: "c1",
      nextIsDraftConversation: false,
      selectionChanged: true,
    });

    // Closing all tabs when none are running transitions to empty New Chat draft.
    expect(
      resolveAfterClosingConversationTabs({
        activeConversations: convs,
        conversationStatusById: new Map(),
        selectedConversationId: "c2",
        preferredSelectedConversationId: "c2",
        isDraftConversation: false,
        closingConversationIds: ["c1", "c2", "c3"],
      }),
    ).toEqual({
      closedConversationIds: ["c1", "c2", "c3"],
      nextSelectedConversationId: null,
      nextIsDraftConversation: true,
      selectionChanged: true,
    });

    // Closing all tabs protects a running tab and switches selection to it.
    expect(
      resolveAfterClosingConversationTabs({
        activeConversations: convs,
        conversationStatusById: new Map([["c1", "running"]]),
        selectedConversationId: "c2",
        preferredSelectedConversationId: "c2",
        isDraftConversation: false,
        closingConversationIds: ["c1", "c2", "c3"],
      }),
    ).toEqual({
      closedConversationIds: ["c2", "c3"],
      nextSelectedConversationId: "c1",
      nextIsDraftConversation: false,
      selectionChanged: true,
    });

    // Staying on draft while closing tabs to the left clears the closed background preferred selection.
    expect(
      resolveAfterClosingConversationTabs({
        activeConversations: convs,
        conversationStatusById: new Map(),
        selectedConversationId: "c2",
        preferredSelectedConversationId: "c2",
        isDraftConversation: true,
        closingConversationIds: ["c1", "c2", "c3"],
        closeDraft: false,
      }),
    ).toEqual({
      closedConversationIds: ["c1", "c2", "c3"],
      nextSelectedConversationId: null,
      nextIsDraftConversation: true,
      selectionChanged: true,
    });

    // Closing right of c1 while viewing draft closes both c2/c3 and the draft, landing on c1.
    expect(
      resolveAfterClosingConversationTabs({
        activeConversations: convs,
        conversationStatusById: new Map(),
        selectedConversationId: "c2",
        preferredSelectedConversationId: "c2",
        isDraftConversation: true,
        closingConversationIds: ["c2", "c3"],
        closeDraft: true,
        preferredFallbackId: "c1",
      }),
    ).toEqual({
      closedConversationIds: ["c2", "c3"],
      nextSelectedConversationId: "c1",
      nextIsDraftConversation: false,
      selectionChanged: true,
    });
  });
});
