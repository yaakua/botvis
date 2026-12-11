import { describe, expect, it } from "vite-plus/test";

import type { BotRosterItem } from "../api.ts";
import {
  applyCreatedBotGroupSelection,
  buildBotContextMenuItems,
  buildBotGroupContextMenuItems,
  buildBotGroupOptions,
  buildSidebarPanelContextMenuItems,
  createBotGroup,
  deleteBotGroup,
  EMPTY_BOT_SIDEBAR_LAYOUT,
  getBotGroupDepth,
  isBotCompletionUnread,
  moveBotToGroup,
  normalizeBotSidebarLayout,
  orderBotsStably,
  renameBotGroup,
  reorderBotGroup,
  reorderBotInLayout,
  reorderPinnedBotIds,
  resolveBotCharacterState,
  resolveBotSidebarPreview,
  resolveBotSidebarStatus,
  sortBotsByRecentActivity,
  toggleBotGroupCollapsed,
} from "./BotvisSidebarSection.logic.ts";

const zh = (_en: string, text: string) => text;

function makeBot(overrides: Partial<BotRosterItem> & { id: string; name: string }): BotRosterItem {
  return {
    enabled: true,
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 0,
    lastRunStatus: null,
    ...overrides,
  };
}

describe("BotvisSidebarSection.logic", () => {
  it("maps running, waiting, attention, and idle to character states", () => {
    expect(resolveBotCharacterState({ running: 1, waiting: 2, approvals: 1, needsAction: 1 })).toBe(
      "working",
    );
    expect(resolveBotCharacterState({ running: 0, waiting: 1, approvals: 1, needsAction: 0 })).toBe(
      "waiting",
    );
    expect(resolveBotCharacterState({ running: 0, waiting: 0, approvals: 1, needsAction: 0 })).toBe(
      "attention",
    );
    expect(resolveBotCharacterState({ running: 0, waiting: 0, approvals: 0, needsAction: 0 })).toBe(
      "idle",
    );
  });

  it("formats compact and full labels for running and waiting sessions", () => {
    const running = resolveBotSidebarStatus(
      { running: 2, waiting: 1, approvals: 0, needsAction: 0 },
      zh,
    );
    expect(running.kind).toBe("running");
    expect(running.compactLabel).toBe("2 处理中");
    expect(running.fullLabel).toBe("2 处理中 · 1 等待中");

    const waiting = resolveBotSidebarStatus(
      { running: 0, waiting: 1, approvals: 0, needsAction: 0 },
      zh,
    );
    expect(waiting.kind).toBe("waiting");
    expect(waiting.compactLabel).toBe("等待中");
    expect(waiting.fullLabel).toBe("会话等待中");
  });

  it("prefers lastMessagePreview and cleans markdown bullets on description fallback", () => {
    expect(
      resolveBotSidebarPreview(
        {
          lastMessagePreview: "已完成 12 个站点健康检查，全部 200 OK",
          description: "- 日常巡检与状态监控：定时巡检站点可用性",
          customRoleLabel: "运维",
        },
        "已就绪",
      ),
    ).toBe("已完成 12 个站点健康检查，全部 200 OK");

    expect(
      resolveBotSidebarPreview(
        {
          lastMessagePreview: null,
          description: "- 日常巡检与状态监控：定时巡检站点可用性",
          customRoleLabel: "运维",
        },
        "已就绪",
      ),
    ).toBe("日常巡检与状态监控：定时巡检站点可用性");
  });

  it("prioritizes running, waiting, and unread bots ahead of idle bots by recent activity", () => {
    const sorted = sortBotsByRecentActivity([
      makeBot({ id: "idle-new", name: "Idle", lastMessageAt: "2026-12-05T10:00:00Z" }),
      makeBot({
        id: "unread-old",
        name: "Unread",
        lastMessageAt: "2026-12-05T08:30:00Z",
        lastCompletedAt: "2026-12-05T08:30:00Z",
        hasUnreadCompletion: true,
      }),
      makeBot({ id: "wait-old", name: "Wait", waiting: 1, lastMessageAt: "2026-12-05T08:00:00Z" }),
      makeBot({ id: "run-old", name: "Run", running: 1, lastMessageAt: "2026-12-05T07:00:00Z" }),
    ]);
    expect(sorted.map((b) => b.id)).toEqual(["run-old", "wait-old", "unread-old", "idle-new"]);
  });

  it("evaluates isBotCompletionUnread and unread sidebar status respecting optimistic overrides", () => {
    const baseBot = makeBot({
      id: "bot-unread",
      name: "Unread Bot",
      lastCompletedAt: "2026-12-07T08:00:00.000Z",
      lastReadAt: null,
      hasUnreadCompletion: true,
    });

    expect(isBotCompletionUnread(baseBot)).toBe(true);
    expect(
      isBotCompletionUnread(baseBot, {
        mode: "read",
        readAt: "2026-12-07T08:05:00.000Z",
      }),
    ).toBe(false);

    // Newer completion after local optimistic read becomes unread again.
    expect(
      isBotCompletionUnread(
        {
          ...baseBot,
          lastCompletedAt: "2026-12-07T08:10:00.000Z",
        },
        {
          mode: "read",
          readAt: "2026-12-07T08:05:00.000Z",
        },
      ),
    ).toBe(true);

    // Optimistic mark-unread shows unread when server has not caught up yet.
    expect(
      isBotCompletionUnread(
        {
          ...baseBot,
          lastReadAt: "2026-12-07T08:01:00.000Z",
          hasUnreadCompletion: false,
        },
        {
          mode: "unread",
          targetCompletedAt: "2026-12-07T08:00:00.000Z",
        },
      ),
    ).toBe(true);

    // Newer completion arriving while an optimistic mark-unread override is present stays unread.
    expect(
      isBotCompletionUnread(
        {
          ...baseBot,
          lastCompletedAt: "2026-12-07T08:15:00.000Z",
          lastReadAt: "2026-12-07T08:01:00.000Z",
          hasUnreadCompletion: true,
        },
        {
          mode: "unread",
          targetCompletedAt: "2026-12-07T08:00:00.000Z",
        },
      ),
    ).toBe(true);

    // Running or waiting bots do not downgrade into unread status.
    expect(isBotCompletionUnread({ ...baseBot, running: 1 })).toBe(false);

    const unreadSummary = resolveBotSidebarStatus(baseBot, zh, { isUnread: true });
    expect(unreadSummary.kind).toBe("unread");
    expect(unreadSummary.compactLabel).toBe("未读");
    expect(unreadSummary.fullLabel).toBe("有新的已完成结果");

    const attentionOverUnread = resolveBotSidebarStatus({ ...baseBot, approvals: 1 }, zh, {
      isUnread: true,
    });
    expect(attentionOverUnread.kind).toBe("attention");
    expect(attentionOverUnread.compactLabel).toBe("等待我批准");
    expect(attentionOverUnread.fullLabel).toBe("1 项等待我批准或确认");

    // Pending approval takes precedence over running so blocked sessions are never shadowed.
    const approvalOverRunning = resolveBotSidebarStatus(
      { ...baseBot, running: 1, approvals: 1 },
      zh,
    );
    expect(approvalOverRunning.kind).toBe("attention");
    expect(approvalOverRunning.compactLabel).toBe("等待我批准");

    const needsActionStatus = resolveBotSidebarStatus({ ...baseBot, needsAction: 2 }, zh);
    expect(needsActionStatus.kind).toBe("attention");
    expect(needsActionStatus.compactLabel).toBe("2 待处理");
    expect(needsActionStatus.fullLabel).toBe("2 项待处理任务");

    const combinedAttentionStatus = resolveBotSidebarStatus(
      { ...baseBot, approvals: 1, needsAction: 2 },
      zh,
    );
    expect(combinedAttentionStatus.kind).toBe("attention");
    expect(combinedAttentionStatus.compactLabel).toBe("3 待处理");
    expect(combinedAttentionStatus.fullLabel).toBe("1 项等待我批准，2 项待处理任务");
  });

  it("builds context menu actions for regular, pinned, unread, and default bots", () => {
    const unpinnedRead = buildBotContextMenuItems({
      isDefaultBot: false,
      isPinned: false,
      isUnread: false,
      canMarkUnread: true,
      t: zh,
    });
    expect(unpinnedRead.map((item) => item.id)).toEqual([
      "new-chat",
      "pin",
      "mark-unread",
      "settings",
      "schedules",
      "tasks",
      "projects",
      "memories",
      "skills",
      "delete",
    ]);
    expect(unpinnedRead.find((item) => item.id === "delete")?.destructive).toBe(true);

    const pinnedUnread = buildBotContextMenuItems({
      isDefaultBot: false,
      isPinned: true,
      isUnread: true,
      canMarkUnread: false,
      t: zh,
    });
    expect(pinnedUnread.map((item) => item.id)).toEqual([
      "new-chat",
      "unpin",
      "mark-read",
      "settings",
      "schedules",
      "tasks",
      "projects",
      "memories",
      "skills",
      "delete",
    ]);

    const defaultBot = buildBotContextMenuItems({
      isDefaultBot: true,
      isPinned: true,
      isUnread: false,
      canMarkUnread: false,
      t: zh,
    });
    expect(defaultBot.map((item) => item.id)).toEqual([
      "new-chat",
      "settings",
      "schedules",
      "tasks",
      "projects",
      "memories",
      "skills",
    ]);

    const groupedBot = buildBotContextMenuItems({
      isDefaultBot: false,
      isPinned: false,
      isUnread: false,
      canMarkUnread: false,
      hasGroups: true,
      inGroup: true,
      t: zh,
    });
    expect(groupedBot.map((item) => item.id)).toContain("move-to-group");
    expect(groupedBot.map((item) => item.id)).toContain("remove-from-group");

    expect(buildSidebarPanelContextMenuItems(zh).map((item) => item.id)).toEqual([
      "new-group",
      "new-bot",
    ]);

    expect(
      buildBotGroupContextMenuItems({ depth: 1, collapsed: false, t: zh }).map((item) => item.id),
    ).toEqual(["new-subgroup", "rename-group", "toggle-collapse", "delete-group"]);

    expect(
      buildBotGroupContextMenuItems({ depth: 2, collapsed: true, t: zh }).map((item) => item.id),
    ).toEqual(["rename-group", "toggle-collapse", "delete-group"]);
  });

  it("sorts bots by createdAt descending by default and puts newly added bots first while preserving manual order", () => {
    const bots = [
      makeBot({
        id: "b1",
        name: "Alpha",
        createdAt: "2026-05-01T08:00:00.000Z",
        hasUnreadCompletion: true,
      }),
      makeBot({
        id: "b2",
        name: "Beta",
        createdAt: "2026-05-01T09:00:00.000Z",
        running: 1,
      }),
      makeBot({
        id: "b3",
        name: "Gamma",
        createdAt: "2026-05-01T10:00:00.000Z",
      }),
    ];

    // Without custom order, sorts by createdAt descending (newest first), ignoring unread/running.
    expect(orderBotsStably(bots, []).map((b) => b.id)).toEqual(["b3", "b2", "b1"]);

    // Drag b1 before b3 -> ["b1", "b3", "b2"].
    const afterDrag = reorderBotInLayout(EMPTY_BOT_SIDEBAR_LAYOUT, {
      allBotIds: ["b3", "b2", "b1"],
      draggedBotId: "b1",
      targetBotId: "b3",
      position: "before",
      targetGroupId: null,
    });
    expect(orderBotsStably(bots, afterDrag.botOrder).map((b) => b.id)).toEqual(["b1", "b3", "b2"]);

    // Adding new bots puts them at the very front sorted by createdAt DESC,
    // while keeping the manually reordered bots intact underneath.
    const nextBots = [
      makeBot({
        id: "b1",
        name: "Alpha",
        createdAt: "2026-05-01T08:00:00.000Z",
        hasUnreadCompletion: false,
      }),
      makeBot({
        id: "b2",
        name: "Beta",
        createdAt: "2026-05-01T09:00:00.000Z",
        running: 0,
      }),
      makeBot({
        id: "b3",
        name: "Gamma",
        createdAt: "2026-05-01T10:00:00.000Z",
      }),
      makeBot({
        id: "b4",
        name: "Delta",
        createdAt: "2026-05-01T11:00:00.000Z",
      }),
      makeBot({
        id: "b5",
        name: "Epsilon",
        createdAt: "2026-05-01T12:00:00.000Z",
      }),
    ];
    expect(orderBotsStably(nextBots, afterDrag.botOrder).map((b) => b.id)).toEqual([
      "b5",
      "b4",
      "b1",
      "b3",
      "b2",
    ]);

    // Dragging a newly added bot into a manual position matches the visible order.
    const afterDraggingNew = reorderBotInLayout(afterDrag, {
      allBotIds: ["b5", "b4", "b3", "b2", "b1"],
      draggedBotId: "b5",
      targetBotId: "b3",
      position: "after",
      targetGroupId: null,
    });
    expect(orderBotsStably(nextBots, afterDraggingNew.botOrder).map((b) => b.id)).toEqual([
      "b4",
      "b1",
      "b3",
      "b5",
      "b2",
    ]);

    // Pinned bot drag reordering keeps default bot first.
    expect(
      reorderPinnedBotIds(["bot-default", "b1", "b2", "b3"], {
        defaultBotId: "bot-default",
        draggedBotId: "b3",
        targetBotId: "b1",
        position: "before",
      }),
    ).toEqual(["bot-default", "b3", "b1", "b2"]);
  });

  it("enforces max 2 group levels and handles group CRUD and bot assignment safely", () => {
    let layout = EMPTY_BOT_SIDEBAR_LAYOUT;
    layout = createBotGroup(layout, { id: "g1", name: "运营" });
    layout = createBotGroup(layout, { id: "g2", name: "SEO", parentId: "g1" });
    // Level 3 creation is rejected.
    layout = createBotGroup(layout, { id: "g3", name: "子子分组", parentId: "g2" });
    expect(layout.groups.map((g) => g.id)).toEqual(["g1", "g2"]);
    expect(getBotGroupDepth(layout.groups, "g1")).toBe(1);
    expect(getBotGroupDepth(layout.groups, "g2")).toBe(2);

    // Rename & collapse
    layout = renameBotGroup(layout, "g2", "外链与SEO");
    expect(layout.groups.find((g) => g.id === "g2")?.name).toBe("外链与SEO");
    layout = toggleBotGroupCollapsed(layout, "g2");
    expect(layout.groups.find((g) => g.id === "g2")?.collapsed).toBe(true);

    // Moving a bot into a collapsed group expands it.
    layout = moveBotToGroup(layout, "bot-a", "g2");
    expect(layout.botGroupById["bot-a"]).toBe("g2");
    expect(layout.groups.find((g) => g.id === "g2")?.collapsed).toBe(false);

    // Deleting a level-2 group moves its bots up to the parent level-1 group.
    const afterDeleteChild = deleteBotGroup(layout, "g2");
    expect(afterDeleteChild.groups.map((g) => g.id)).toEqual(["g1"]);
    expect(afterDeleteChild.botGroupById["bot-a"]).toBe("g1");

    // Deleting a level-1 group removes its children and moves bots back to ungrouped.
    const afterDeleteParent = deleteBotGroup(layout, "g1");
    expect(afterDeleteParent.groups).toEqual([]);
    expect(afterDeleteParent.botGroupById["bot-a"]).toBeUndefined();

    // Sibling group reordering works only among siblings.
    let siblingLayout = createBotGroup(EMPTY_BOT_SIDEBAR_LAYOUT, { id: "a", name: "A" });
    siblingLayout = createBotGroup(siblingLayout, { id: "b", name: "B" });
    siblingLayout = reorderBotGroup(siblingLayout, {
      draggedGroupId: "b",
      targetGroupId: "a",
      position: "before",
    });
    expect(siblingLayout.groups.map((g) => g.id)).toEqual(["b", "a"]);

    // Normalization strips invalid level-3 groups and dangling bot assignments.
    const normalized = normalizeBotSidebarLayout({
      groups: [
        { id: "l1", name: "L1", parentId: null, collapsed: false },
        { id: "l2", name: "L2", parentId: "l1", collapsed: false },
        { id: "l3", name: "L3", parentId: "l2", collapsed: false },
      ],
      botGroupById: { b1: "l2", b2: "l3" },
      botOrder: ["b1", "b1", "b2"],
    });
    expect(normalized.groups.map((g) => g.id)).toEqual(["l1", "l2"]);
    expect(normalized.botGroupById).toEqual({ b1: "l2" });
    expect(normalized.botOrder).toEqual(["b1", "b2"]);
  });

  it("builds picker options and applies optional existing or new group selection for newly created bots", () => {
    let layout = EMPTY_BOT_SIDEBAR_LAYOUT;
    layout = createBotGroup(layout, { id: "g1", name: "运营" });
    layout = createBotGroup(layout, { id: "g2", name: "SEO", parentId: "g1" });
    layout = createBotGroup(layout, { id: "g3", name: "研发" });

    expect(buildBotGroupOptions(layout.groups)).toEqual([
      {
        id: "g1",
        name: "运营",
        parentId: null,
        parentName: null,
        depth: 1,
        displayLabel: "运营",
      },
      {
        id: "g2",
        name: "SEO",
        parentId: "g1",
        parentName: "运营",
        depth: 2,
        displayLabel: "运营 / SEO",
      },
      {
        id: "g3",
        name: "研发",
        parentId: null,
        parentName: null,
        depth: 1,
        displayLabel: "研发",
      },
    ]);

    // Selecting no group leaves layout untouched.
    const ungrouped = applyCreatedBotGroupSelection(layout, {
      botId: "bot-new-1",
      selectedGroupId: null,
    });
    expect(ungrouped.changed).toBe(false);
    expect(ungrouped.assignedGroupId).toBeNull();
    expect(ungrouped.layout).toBe(layout);

    // Selecting a collapsed subgroup expands both the subgroup and its collapsed parent.
    let collapsedLayout = toggleBotGroupCollapsed(layout, "g2");
    collapsedLayout = toggleBotGroupCollapsed(collapsedLayout, "g1");
    const intoSubgroup = applyCreatedBotGroupSelection(collapsedLayout, {
      botId: "bot-new-2",
      selectedGroupId: "g2",
    });
    expect(intoSubgroup.changed).toBe(true);
    expect(intoSubgroup.assignedGroupId).toBe("g2");
    expect(intoSubgroup.layout.botGroupById["bot-new-2"]).toBe("g2");
    expect(intoSubgroup.layout.groups.find((g) => g.id === "g1")?.collapsed).toBe(false);
    expect(intoSubgroup.layout.groups.find((g) => g.id === "g2")?.collapsed).toBe(false);

    // Selecting a newly created pending group persists both the group and bot assignment.
    const withPendingGroup = applyCreatedBotGroupSelection(layout, {
      botId: "bot-new-3",
      selectedGroupId: "g-new",
      pendingGroups: [{ id: "g-new", name: "产品", parentId: null, collapsed: false }],
    });
    expect(withPendingGroup.changed).toBe(true);
    expect(withPendingGroup.assignedGroupId).toBe("g-new");
    expect(withPendingGroup.layout.groups.map((g) => g.id)).toEqual(["g1", "g2", "g3", "g-new"]);
    expect(withPendingGroup.layout.botGroupById["bot-new-3"]).toBe("g-new");

    // Submitting with an uncommitted draft group name creates and assigns it.
    const withDraftGroup = applyCreatedBotGroupSelection(layout, {
      botId: "bot-new-4",
      selectedGroupId: null,
      draftGroupName: "  设计  ",
      createGroupId: () => "g-draft",
    });
    expect(withDraftGroup.changed).toBe(true);
    expect(withDraftGroup.assignedGroupId).toBe("g-draft");
    expect(withDraftGroup.layout.groups.find((g) => g.id === "g-draft")?.name).toBe("设计");
    expect(withDraftGroup.layout.botGroupById["bot-new-4"]).toBe("g-draft");

    // Matching an existing level-1 group name reuses it instead of duplicating.
    const reusedByName = applyCreatedBotGroupSelection(layout, {
      botId: "bot-new-5",
      selectedGroupId: null,
      draftGroupName: "研发",
      createGroupId: () => "g-unused",
    });
    expect(reusedByName.changed).toBe(true);
    expect(reusedByName.assignedGroupId).toBe("g3");
    expect(reusedByName.layout.groups.map((g) => g.id)).toEqual(["g1", "g2", "g3"]);
    expect(reusedByName.layout.botGroupById["bot-new-5"]).toBe("g3");
  });
});
