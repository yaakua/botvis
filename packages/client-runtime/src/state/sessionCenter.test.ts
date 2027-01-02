import { describe, expect, it } from "vite-plus/test";

import {
  applyStickyReadRetention,
  buildLatestBotConversationIdMap,
  buildPaginationRange,
  buildRecentSessionCenterSections,
  buildSessionCenterMarkReadPlan,
  buildSessionCenterOpenItemReadPlan,
  capSessionCenterBucketItems,
  collectUnreadConversationCountByBotId,
  compressBreadcrumbPath,
  computeSessionCenterCounts,
  computeSessionCenterTabCounts,
  filterSessionCenterEntitiesForEnvironment,
  filterSessionCenterItems,
  foldScheduleRunsForHistory,
  formatSessionCenterCountsSummary,
  groupActiveTasksWithParents,
  groupSessionCenterByBot,
  groupSessionCenterByProject,
  hasSessionCenterAutoExpandItems,
  isSessionCenterBotConversationUnread,
  isSessionCenterNodeExpanded,
  queryAllSessionsPage,
  resolveBotScopedProjects,
  resolveSessionCenterBotDefaultExpanded,
  resolveSessionCenterProjectDefaultExpanded,
  resolveSessionCenterProjectExpandKey,
  resolveSessionCenterStatusBreakdownDisplay,
  resolveSessionCenterStatusFilterUpdate,
  resolveSessionCenterTabBadgeDisplay,
  resolveSessionIdentity,
  toggleSessionCenterNodeExpansion,
  SESSION_CENTER_GROUP_MAX_LIMIT,
  SESSION_CENTER_RECENT_READ_MAX_LIMIT,
  type SessionCenterBotLike,
  type SessionCenterItem,
  type SessionCenterProjectLike,
} from "./sessionCenter.ts";

function makeItem(overrides: Partial<SessionCenterItem> & { id: string }): SessionCenterItem {
  return {
    sourceKind: "chat",
    ownerKind: "project",
    title: overrides.id,
    status: "idle",
    pendingActionCount: 0,
    hasChatSession: true,
    environmentId: "env-mac",
    environmentLabel: "MacBook",
    projectId: null,
    projectKey: null,
    projectName: null,
    projectPath: null,
    linkedProjectKeys: [],
    isCrossProject: false,
    botId: null,
    botName: null,
    conversationId: null,
    threadId: null,
    taskId: null,
    parentTaskId: null,
    scheduleId: null,
    scheduleName: null,
    occurrenceId: null,
    startedAt: null,
    scheduledAt: null,
    lastActivityAt: "2026-12-27T12:00:00.000Z",
    lastVisitedAt: null,
    isCurrent: false,
    isSilent: false,
    isArchived: false,
    isOffline: false,
    ...overrides,
  };
}

const PROJECTS: SessionCenterProjectLike[] = [
  {
    id: "p-web",
    projectKey: "env-mac:p-web",
    environmentId: "env-mac",
    environmentLabel: "MacBook",
    name: "botvis.dev",
    path: "/work/botvis-dev",
    tags: ["web"],
  },
  {
    id: "p-sub",
    projectKey: "env-mac:p-sub",
    environmentId: "env-mac",
    environmentLabel: "MacBook",
    name: "botvis-sub2api",
    path: "/work/sub2api",
    tags: ["infra"],
  },
  {
    id: "p-empty",
    projectKey: "env-mac:p-empty",
    environmentId: "env-mac",
    environmentLabel: "MacBook",
    name: "empty-sandbox",
    path: "/work/empty-sandbox",
    tags: ["lab"],
  },
];

const BOTS: SessionCenterBotLike[] = [
  {
    id: "bot-rd",
    name: "产品研发",
    projectScope: { mode: "explicit", projectIds: ["p-web"] },
  },
  {
    id: "bot-ops",
    name: "统一站点运维",
    projectScope: { mode: "explicit", projectIds: ["p-web", "p-sub"] },
  },
  {
    id: "bot-video",
    name: "视频制作",
    projectScope: { mode: "explicit", projectIds: [] },
  },
];

describe("sessionCenter", () => {
  it("resolves both Bot and scoped project identities while never borrowing another environment's project icon", () => {
    const bots = new Map(BOTS.map((bot) => [bot.id, bot]));
    const projects = new Map(PROJECTS.map((project) => [project.projectKey, project]));
    const item = makeItem({ id: "chat", botId: "bot-rd", projectKey: "env-mac:p-web" });
    expect(resolveSessionIdentity(item, bots, projects)).toEqual({
      bot: BOTS[0],
      project: PROJECTS[0],
    });
    expect(
      resolveSessionIdentity({ ...item, projectKey: "env-other:p-web" }, bots, projects),
    ).toEqual({ bot: BOTS[0] });
    expect(resolveSessionIdentity({ ...item, botId: null }, bots, projects)).toEqual({
      project: PROJECTS[0],
    });
    expect(
      resolveSessionIdentity(
        { ...item, botId: "removed", projectKey: "env-other:p-web" },
        bots,
        projects,
      ),
    ).toBeNull();
  });
  it("handles zero reminders with empty projects surfaced on search and hidden by default", () => {
    const groupedBrowse = groupSessionCenterByProject({
      items: [],
      projects: PROJECTS,
      hasActiveFilter: false,
      query: "",
    });
    expect(groupedBrowse.projectBuckets).toHaveLength(0);
    expect(groupedBrowse.emptyProjects.map((p) => p.projectKey)).toEqual([
      "env-mac:p-web",
      "env-mac:p-sub",
      "env-mac:p-empty",
    ]);

    const groupedSearch = groupSessionCenterByProject({
      items: [],
      projects: PROJECTS,
      hasActiveFilter: false,
      query: "empty-sandbox",
    });
    expect(groupedSearch.projectBuckets.map((b) => b.projectKey)).toEqual(["env-mac:p-empty"]);
    expect(groupedSearch.emptyProjects).toHaveLength(0);
  });

  it("keeps 4 active items unique across recent, project, and bot views including shared projects", () => {
    const items: SessionCenterItem[] = [
      makeItem({
        id: "conv:hero",
        sourceKind: "chat",
        ownerKind: "bot",
        title: "首页首屏改版",
        status: "running",
        projectId: "p-web",
        projectKey: "env-mac:p-web",
        projectName: "botvis.dev",
        linkedProjectKeys: ["env-mac:p-web"],
        botId: "bot-rd",
        botName: "产品研发",
        conversationId: "hero",
        lastActivityAt: "2026-12-27T12:04:00.000Z",
      }),
      makeItem({
        id: "thread:env-mac:voice",
        sourceKind: "chat",
        ownerKind: "project",
        title: "语音模型接入",
        status: "running",
        projectId: "p-sub",
        projectKey: "env-mac:p-sub",
        projectName: "botvis-sub2api",
        linkedProjectKeys: ["env-mac:p-sub"],
        threadId: "voice",
        lastActivityAt: "2026-12-27T12:03:00.000Z",
      }),
      makeItem({
        id: "task:env-mac:clip",
        sourceKind: "task",
        ownerKind: "task",
        title: "剪辑演示片",
        status: "running",
        hasChatSession: false,
        botId: "bot-video",
        botName: "视频制作",
        taskId: "clip",
        lastActivityAt: "2026-12-27T12:02:00.000Z",
      }),
      makeItem({
        id: "sched:env-mac:occ-1",
        sourceKind: "schedule",
        ownerKind: "schedule",
        title: "晚间巡检",
        status: "running",
        linkedProjectKeys: ["env-mac:p-web", "env-mac:p-sub"],
        linkedProjectNames: ["botvis.dev", "botvis-sub2api"],
        isCrossProject: true,
        botId: "bot-ops",
        botName: "统一站点运维",
        scheduleId: "nightly",
        scheduleName: "晚间巡检",
        occurrenceId: "occ-1",
        lastActivityAt: "2026-12-27T12:01:00.000Z",
      }),
    ];

    expect(computeSessionCenterCounts(items)).toEqual({
      attentionCount: 0,
      runningCount: 4,
      unreadCount: 0,
      waitingCount: 0,
    });

    const recent = buildRecentSessionCenterSections(items);
    expect(recent.running.map((i) => i.id)).toEqual([
      "conv:hero",
      "thread:env-mac:voice",
      "task:env-mac:clip",
      "sched:env-mac:occ-1",
    ]);

    const byProject = groupSessionCenterByProject({
      items,
      projects: PROJECTS,
      hasActiveFilter: true,
    });
    const projectIds = [
      ...byProject.projectBuckets.flatMap((b) => b.items.map((i) => i.id)),
      ...byProject.crossProjectItems.map((i) => i.id),
      ...byProject.noProjectItems.map((i) => i.id),
      ...byProject.unlinkedBotItems.map((i) => i.id),
    ];
    expect(projectIds.sort()).toEqual(items.map((i) => i.id).sort());
    expect(byProject.crossProjectItems.map((i) => i.id)).toEqual(["sched:env-mac:occ-1"]);
    expect(byProject.noProjectItems).toHaveLength(0);
    expect(byProject.unlinkedBotItems.map((i) => i.id)).toEqual(["task:env-mac:clip"]);

    // Cross-project item matches searching any linked project name.
    expect(filterSessionCenterItems(items, { query: "botvis-sub2api" }).map((i) => i.id)).toContain(
      "sched:env-mac:occ-1",
    );

    const hiddenFilters = { query: "missing", sourceFilter: "task", onlyBotId: "other" } as const;
    expect(filterSessionCenterItems(items, { ...hiddenFilters, groupingMode: "recent" })).toEqual(
      filterSessionCenterItems(items),
    );
    expect(filterSessionCenterItems(items, { ...hiddenFilters, groupingMode: "bot" })).toEqual([]);

    // Multi-Bot shared project: botvis.dev is in both bot-rd and bot-ops scopes,
    // but ONLY bot-rd owns conv:hero; bot-ops shows no fake duplicate copy.
    const byBot = groupSessionCenterByBot({
      items,
      bots: BOTS,
      projects: PROJECTS,
      hasActiveFilter: true,
    });
    const allBots = [
      ...byBot.pinnedBots,
      ...byBot.ungroupedBots,
      ...byBot.groupNodes.flatMap((n) => n.bots),
    ];
    const rdBucket = allBots.find((b) => b.botId === "bot-rd")!;
    const opsBucket = allBots.find((b) => b.botId === "bot-ops")!;
    expect(
      rdBucket.scopedProjects.find((p) => p.projectKey === "env-mac:p-web")?.items,
    ).toHaveLength(1);
    expect(opsBucket.scopedProjects.find((p) => p.projectKey === "env-mac:p-web")).toBeUndefined();
    expect(opsBucket.crossProjectItems.map((i) => i.id)).toEqual(["sched:env-mac:occ-1"]);

    const botViewIds = [
      ...allBots.flatMap((b) => [
        ...b.directItems.map((i) => i.id),
        ...b.crossProjectItems.map((i) => i.id),
        ...b.scopedProjects.flatMap((p) => p.items.map((i) => i.id)),
      ]),
      ...byBot.directProjectGroups.flatMap((g) => g.items.map((i) => i.id)),
    ];
    expect(botViewIds.sort()).toEqual(items.map((i) => i.id).sort());
  });

  it("flags duplicate project titles across different environments for disambiguation", () => {
    const dualEnvProjects: SessionCenterProjectLike[] = [
      {
        id: "p1",
        projectKey: "env-a:p1",
        environmentId: "env-a",
        environmentLabel: "MacBook",
        name: "website",
        path: "/Users/dev/website",
      },
      {
        id: "p2",
        projectKey: "env-b:p2",
        environmentId: "env-b",
        environmentLabel: "VPS",
        name: "website",
        path: "/srv/website",
      },
    ];
    const grouped = groupSessionCenterByProject({
      items: [
        makeItem({
          id: "thread:env-a:t1",
          projectId: "p1",
          projectKey: "env-a:p1",
          projectName: "website",
          linkedProjectKeys: ["env-a:p1"],
        }),
        makeItem({
          id: "thread:env-b:t2",
          environmentId: "env-b",
          projectId: "p2",
          projectKey: "env-b:p2",
          projectName: "website",
          linkedProjectKeys: ["env-b:p2"],
        }),
      ],
      projects: dualEnvProjects,
    });
    expect(grouped.duplicateTitleKeys.has("env-a:p1")).toBe(true);
    expect(grouped.duplicateTitleKeys.has("env-b:p2")).toBe(true);
    expect(grouped.projectBuckets.every((b) => b.isDuplicateTitle)).toBe(true);
  });

  it("counts concurrent schedule runs separately, counts multi-action item once, and isolates silent runs", () => {
    const items: SessionCenterItem[] = [
      makeItem({
        id: "sched:env-mac:occ-2000",
        sourceKind: "schedule",
        ownerKind: "schedule",
        title: "晚间巡检",
        status: "attention",
        pendingActionCount: 3,
        conversationId: "shared-conv",
        scheduleId: "nightly",
        scheduleName: "晚间巡检",
        occurrenceId: "occ-2000",
        startedAt: "2026-12-27T12:00:00.000Z",
        lastActivityAt: "2026-12-27T12:05:00.000Z",
      }),
      makeItem({
        id: "sched:env-mac:occ-2015",
        sourceKind: "schedule",
        ownerKind: "schedule",
        title: "晚间巡检",
        status: "running",
        conversationId: "shared-conv",
        scheduleId: "nightly",
        scheduleName: "晚间巡检",
        occurrenceId: "occ-2015",
        startedAt: "2026-12-27T12:15:00.000Z",
        lastActivityAt: "2026-12-27T12:15:00.000Z",
      }),
      makeItem({
        id: "sched:env-mac:occ-silent",
        sourceKind: "schedule",
        ownerKind: "schedule",
        title: "静默巡检",
        status: "unread",
        isSilent: true,
        scheduleId: "silent",
        scheduleName: "静默巡检",
        occurrenceId: "occ-silent",
        lastActivityAt: "2026-12-27T11:00:00.000Z",
      }),
      makeItem({
        id: "conv:report",
        sourceKind: "chat",
        ownerKind: "bot",
        title: "巡检报告",
        status: "unread",
        botId: "bot-ops",
        conversationId: "report",
        lastActivityAt: "2026-12-27T12:10:00.000Z",
      }),
    ];

    expect(computeSessionCenterCounts(items)).toEqual({
      attentionCount: 1,
      runningCount: 1,
      unreadCount: 1,
      waitingCount: 0,
    });

    // Folding history keeps unresolved confirmation & running run uncollapsed.
    const historyItems = [
      ...items,
      makeItem({
        id: "sched:env-mac:occ-done-1",
        sourceKind: "schedule",
        ownerKind: "schedule",
        title: "晚间巡检",
        status: "idle",
        scheduleId: "nightly",
        scheduleName: "晚间巡检",
        occurrenceId: "occ-done-1",
        lastActivityAt: "2026-12-26T12:00:00.000Z",
      }),
      makeItem({
        id: "sched:env-mac:occ-done-2",
        sourceKind: "schedule",
        ownerKind: "schedule",
        title: "晚间巡检",
        status: "idle",
        scheduleId: "nightly",
        scheduleName: "晚间巡检",
        occurrenceId: "occ-done-2",
        lastActivityAt: "2026-12-25T12:00:00.000Z",
      }),
    ];
    const folded = foldScheduleRunsForHistory(historyItems);
    const group = folded.find((e) => e.kind === "schedule-history-group");
    expect(group).toMatchObject({
      kind: "schedule-history-group",
      scheduleId: "nightly",
      runCount: 2,
    });
    expect(folded.some((e) => e.kind === "item" && e.item.id === "sched:env-mac:occ-2000")).toBe(
      true,
    );
    expect(folded.some((e) => e.kind === "item" && e.item.id === "sched:env-mac:occ-2015")).toBe(
      true,
    );
  });

  it("groups child tasks under parent summary headers without double counting summary-only parents", () => {
    const parentSummary = makeItem({
      id: "task:env-mac:parent-1",
      sourceKind: "task",
      ownerKind: "task",
      title: "发布流水线",
      status: "running",
      taskId: "parent-1",
      isParentSummaryOnly: true,
    });
    const child1 = makeItem({
      id: "task:env-mac:child-1",
      sourceKind: "task",
      ownerKind: "task",
      title: "构建镜像",
      status: "running",
      taskId: "child-1",
      parentTaskId: "parent-1",
    });
    const child2 = makeItem({
      id: "task:env-mac:child-2",
      sourceKind: "task",
      ownerKind: "task",
      title: "确认上线",
      status: "attention",
      pendingActionCount: 1,
      taskId: "child-2",
      parentTaskId: "parent-1",
    });

    expect(computeSessionCenterCounts([parentSummary, child1, child2])).toEqual({
      attentionCount: 1,
      runningCount: 1,
      unreadCount: 0,
      waitingCount: 0,
    });

    const grouped = groupActiveTasksWithParents(
      [parentSummary, child1, child2],
      new Map([["parent-1", { id: "parent-1", title: "发布流水线" }]]),
    );
    expect(grouped).toHaveLength(1);
    expect(grouped[0]).toMatchObject({
      kind: "parent-group",
      parentTaskId: "parent-1",
      runningCount: 1,
      attentionCount: 1,
      independentParentItem: null,
    });
  });

  it("retains recently read items in place and orders recentRead by lastVisitedAt", () => {
    const settled = makeItem({
      id: "conv:just-read",
      status: "idle",
      lastActivityAt: "2026-12-27T12:00:00.000Z",
      lastVisitedAt: "2026-12-27T12:10:00.000Z",
    });
    const allItemsById = new Map([[settled.id, settled]]);
    const retained = applyStickyReadRetention({
      filteredItems: [],
      allItemsById,
      retainedIds: new Set([settled.id]),
      statusFilter: "unread",
    });
    expect(retained).toHaveLength(1);
    expect(retained[0]?.stickySettledLabel).toBe("read");

    // In default Recent view (`statusFilter: "all"`), clicking a middle unread item keeps its
    // exact slot in the Unread section with `stickySettledLabel: "read"` (never moving it into
    // `recentRead`), while live counts drop immediately.
    const unreadTop = makeItem({
      id: "conv:u-top",
      status: "unread",
      lastActivityAt: "2026-12-27T12:30:00.000Z",
    });
    const unreadMidNowRead = makeItem({
      id: "conv:u-mid",
      status: "idle",
      isCurrent: true,
      lastActivityAt: "2026-12-27T12:20:00.000Z",
      lastVisitedAt: "2026-12-27T12:35:00.000Z",
    });
    const unreadBottom = makeItem({
      id: "conv:u-bottom",
      status: "unread",
      lastActivityAt: "2026-12-27T12:10:00.000Z",
    });
    const runningNowDone = makeItem({
      id: "conv:run-done",
      status: "idle",
      lastActivityAt: "2026-12-27T12:25:00.000Z",
      lastVisitedAt: "2026-12-27T12:35:00.000Z",
    });
    const reTriggeredUnread = makeItem({
      id: "conv:re-unread",
      status: "unread",
      lastActivityAt: "2026-12-27T12:15:00.000Z",
    });
    const recentItems = [
      unreadTop,
      unreadMidNowRead,
      unreadBottom,
      runningNowDone,
      reTriggeredUnread,
    ];
    const recentById = new Map(recentItems.map((item) => [item.id, item] as const));
    const retainedInAll = applyStickyReadRetention({
      filteredItems: recentItems,
      allItemsById: recentById,
      retainedIds: new Map([
        [unreadMidNowRead.id, "read"],
        [runningNowDone.id, "completed"],
        [reTriggeredUnread.id, "read"],
      ]),
      statusFilter: "all",
    });
    const stickySections = buildRecentSessionCenterSections(retainedInAll);
    expect(stickySections.unread.map((item) => item.id)).toEqual([
      unreadTop.id,
      unreadMidNowRead.id,
      reTriggeredUnread.id,
      unreadBottom.id,
    ]);
    expect(stickySections.unread[1]?.stickySettledLabel).toBe("read");
    expect(stickySections.unread[2]?.stickySettledLabel).toBeUndefined();
    expect(stickySections.running.map((item) => item.id)).toEqual([runningNowDone.id]);
    expect(stickySections.running[0]?.stickySettledLabel).toBe("completed");
    expect(stickySections.recentRead).toEqual([]);
    expect(computeSessionCenterCounts(recentItems).unreadCount).toBe(3);

    // Clearing retainedIds moves settled items out of Unread/Running into recentRead.
    const refreshedSections = buildRecentSessionCenterSections(
      applyStickyReadRetention({
        filteredItems: recentItems,
        allItemsById: recentById,
        retainedIds: new Map(),
        statusFilter: "all",
      }),
    );
    expect(refreshedSections.unread.map((item) => item.id)).toEqual([
      unreadTop.id,
      reTriggeredUnread.id,
      unreadBottom.id,
    ]);
    expect(refreshedSections.recentRead.map((item) => item.id)).toEqual([
      runningNowDone.id,
      unreadMidNowRead.id,
    ]);

    const readItems = Array.from({ length: 9 }, (_, i) =>
      makeItem({
        id: `conv:r${i}`,
        status: "idle",
        lastActivityAt: `2026-12-27T12:0${i}:00.000Z`,
        lastVisitedAt: `2026-12-27T10:0${8 - i}:00.000Z`,
      }),
    );
    const sections = buildRecentSessionCenterSections(readItems, { readLimit: 7 });
    expect(sections.recentRead).toHaveLength(7);
    expect(sections.hiddenReadCount).toBe(2);
    expect(sections.recentRead[0]?.id).toBe("conv:r0");
  });

  it("sorts sessions inside project and bot groups by status priority before recency", () => {
    const projectItems: SessionCenterItem[] = [
      makeItem({
        id: "thread:env-mac:idle-newest",
        status: "idle",
        projectId: "p-web",
        projectKey: "env-mac:p-web",
        projectName: "botvis.dev",
        linkedProjectKeys: ["env-mac:p-web"],
        lastActivityAt: "2026-12-27T12:50:00.000Z",
      }),
      makeItem({
        id: "thread:env-mac:silent-unread",
        status: "unread",
        isSilent: true,
        projectId: "p-web",
        projectKey: "env-mac:p-web",
        projectName: "botvis.dev",
        linkedProjectKeys: ["env-mac:p-web"],
        lastActivityAt: "2026-12-27T12:45:00.000Z",
      }),
      makeItem({
        id: "thread:env-mac:waiting",
        status: "waiting",
        projectId: "p-web",
        projectKey: "env-mac:p-web",
        projectName: "botvis.dev",
        linkedProjectKeys: ["env-mac:p-web"],
        lastActivityAt: "2026-12-27T12:40:00.000Z",
      }),
      makeItem({
        id: "thread:env-mac:unread",
        status: "unread",
        projectId: "p-web",
        projectKey: "env-mac:p-web",
        projectName: "botvis.dev",
        linkedProjectKeys: ["env-mac:p-web"],
        lastActivityAt: "2026-12-27T12:30:00.000Z",
      }),
      makeItem({
        id: "thread:env-mac:running-older",
        status: "running",
        projectId: "p-web",
        projectKey: "env-mac:p-web",
        projectName: "botvis.dev",
        linkedProjectKeys: ["env-mac:p-web"],
        lastActivityAt: "2026-12-27T12:10:00.000Z",
      }),
      makeItem({
        id: "thread:env-mac:running-newer",
        status: "running",
        projectId: "p-web",
        projectKey: "env-mac:p-web",
        projectName: "botvis.dev",
        linkedProjectKeys: ["env-mac:p-web"],
        lastActivityAt: "2026-12-27T12:20:00.000Z",
      }),
      makeItem({
        id: "thread:env-mac:attention-oldest",
        status: "attention",
        pendingActionCount: 1,
        projectId: "p-web",
        projectKey: "env-mac:p-web",
        projectName: "botvis.dev",
        linkedProjectKeys: ["env-mac:p-web"],
        lastActivityAt: "2026-12-27T12:00:00.000Z",
      }),
      makeItem({
        id: "conv:bot-idle",
        ownerKind: "bot",
        status: "idle",
        botId: "bot-rd",
        botName: "产品研发",
        projectId: "p-web",
        projectKey: "env-mac:p-web",
        projectName: "botvis.dev",
        linkedProjectKeys: ["env-mac:p-web"],
        lastActivityAt: "2026-12-27T12:55:00.000Z",
      }),
      makeItem({
        id: "conv:bot-running",
        ownerKind: "bot",
        status: "running",
        botId: "bot-rd",
        botName: "产品研发",
        projectId: "p-web",
        projectKey: "env-mac:p-web",
        projectName: "botvis.dev",
        linkedProjectKeys: ["env-mac:p-web"],
        lastActivityAt: "2026-12-27T12:05:00.000Z",
      }),
      makeItem({
        id: "conv:cross-idle",
        ownerKind: "bot",
        status: "idle",
        botId: "bot-ops",
        botName: "统一站点运维",
        isCrossProject: true,
        linkedProjectKeys: ["env-mac:p-web", "env-mac:p-sub"],
        lastActivityAt: "2026-12-27T12:55:00.000Z",
      }),
      makeItem({
        id: "conv:cross-running",
        ownerKind: "bot",
        status: "running",
        botId: "bot-ops",
        botName: "统一站点运维",
        isCrossProject: true,
        linkedProjectKeys: ["env-mac:p-web", "env-mac:p-sub"],
        lastActivityAt: "2026-12-27T12:05:00.000Z",
      }),
      makeItem({
        id: "conv:direct-idle",
        ownerKind: "bot",
        status: "idle",
        botId: "bot-video",
        botName: "视频制作",
        lastActivityAt: "2026-12-27T12:55:00.000Z",
      }),
      makeItem({
        id: "conv:direct-attention",
        ownerKind: "bot",
        status: "attention",
        pendingActionCount: 1,
        botId: "bot-video",
        botName: "视频制作",
        lastActivityAt: "2026-12-27T12:05:00.000Z",
      }),
      makeItem({
        id: "thread:env-mac:scratch-idle",
        ownerKind: "project",
        status: "idle",
        lastActivityAt: "2026-12-27T12:50:00.000Z",
      }),
      makeItem({
        id: "thread:env-mac:scratch-unread",
        ownerKind: "project",
        status: "unread",
        lastActivityAt: "2026-12-27T12:00:00.000Z",
      }),
    ];

    const byProject = groupSessionCenterByProject({
      items: projectItems,
      projects: PROJECTS,
    });
    expect(byProject.projectBuckets[0]?.items.map((item) => item.id)).toEqual([
      "thread:env-mac:waiting",
      "thread:env-mac:unread",
      "thread:env-mac:running-newer",
      "thread:env-mac:running-older",
      "conv:bot-running",
      "thread:env-mac:attention-oldest",
      "conv:bot-idle",
      "thread:env-mac:idle-newest",
      "thread:env-mac:silent-unread",
    ]);
    expect(byProject.crossProjectItems.map((item) => item.id)).toEqual([
      "conv:cross-running",
      "conv:cross-idle",
    ]);
    expect(byProject.noProjectItems.map((item) => item.id)).toEqual([
      "thread:env-mac:scratch-unread",
      "thread:env-mac:scratch-idle",
    ]);
    expect(byProject.unlinkedBotItems.map((item) => item.id)).toEqual([
      "conv:direct-attention",
      "conv:direct-idle",
    ]);

    const byBot = groupSessionCenterByBot({
      items: projectItems,
      bots: BOTS,
      projects: PROJECTS,
    });
    const rdBucket = byBot.ungroupedBots.find((b) => b.botId === "bot-rd")!;
    const opsBucket = byBot.ungroupedBots.find((b) => b.botId === "bot-ops")!;
    const videoBucket = byBot.ungroupedBots.find((b) => b.botId === "bot-video")!;
    expect(
      rdBucket.scopedProjects
        .find((p) => p.projectKey === "env-mac:p-web")
        ?.items.map((item) => item.id),
    ).toEqual(["conv:bot-running", "conv:bot-idle"]);
    expect(opsBucket.crossProjectItems.map((item) => item.id)).toEqual([
      "conv:cross-running",
      "conv:cross-idle",
    ]);
    expect(videoBucket.directItems.map((item) => item.id)).toEqual([
      "conv:direct-attention",
      "conv:direct-idle",
    ]);
    expect(byBot.directProjectGroups[0]?.items.map((item) => item.id)).toEqual([
      "thread:env-mac:waiting",
      "thread:env-mac:unread",
      "thread:env-mac:running-newer",
      "thread:env-mac:running-older",
      "thread:env-mac:attention-oldest",
      "thread:env-mac:idle-newest",
      "thread:env-mac:silent-unread",
    ]);
  });

  it("resolves Bot scoped projects and compresses deep breadcrumb paths", () => {
    expect(resolveBotScopedProjects(BOTS[1]!, PROJECTS).map((p) => p.id)).toEqual([
      "p-web",
      "p-sub",
    ]);
    expect(
      resolveBotScopedProjects(
        {
          id: "bot-filter",
          name: "Filter",
          projectScope: { mode: "filter", tags: ["web"], excludeProjectIds: [] },
        },
        PROJECTS,
      ).map((p) => p.id),
    ).toEqual(["p-web"]);
    expect(compressBreadcrumbPath("/Users/dev/org/team/repo/app", 3)).toBe(
      "Users / … / repo / app",
    );
  });

  it("caps recentRead even when expanded so large histories never flood the sidebar", () => {
    const isoMinuteOffset = (minutesAgo: number) => {
      const totalMinutes = 12 * 60 - minutesAgo;
      const hours = Math.floor(totalMinutes / 60);
      const mins = totalMinutes % 60;
      return `2026-12-27T${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:00.000Z`;
    };
    const manyRead = Array.from({ length: 120 }, (_, i) =>
      makeItem({
        id: `conv:r-${i}`,
        status: "idle",
        lastActivityAt: isoMinuteOffset(i),
        lastVisitedAt: isoMinuteOffset(i),
      }),
    );

    const preview = buildRecentSessionCenterSections(manyRead);
    expect(preview.recentRead).toHaveLength(7);
    expect(preview.totalReadCount).toBe(120);
    expect(preview.hiddenReadCount).toBe(113);
    expect(preview.cappedReadCount).toBe(120 - SESSION_CENTER_RECENT_READ_MAX_LIMIT);
    expect(preview.canExpandMoreInPlace).toBe(true);

    const expanded = buildRecentSessionCenterSections(manyRead, { expandedRead: true });
    expect(expanded.recentRead).toHaveLength(SESSION_CENTER_RECENT_READ_MAX_LIMIT);
    expect(expanded.totalReadCount).toBe(120);
    expect(expanded.hiddenReadCount).toBe(120 - SESSION_CENTER_RECENT_READ_MAX_LIMIT);
    expect(expanded.canExpandMoreInPlace).toBe(false);
  });

  it("caps project/Bot bucket lists while retaining priority items", () => {
    const items = Array.from({ length: 40 }, (_, i) =>
      makeItem({
        id: `thread:env-mac:t-${i}`,
        status: i === 25 ? "running" : "idle",
        isCurrent: i === 30,
        lastActivityAt: `2026-12-27T11:${String(59 - i).padStart(2, "0")}:00.000Z`,
      }),
    );

    const preview = capSessionCenterBucketItems(items);
    expect(preview.visibleItems.map((item) => item.id)).toContain("thread:env-mac:t-25");
    expect(preview.visibleItems.map((item) => item.id)).toContain("thread:env-mac:t-30");
    expect(preview.visibleItems).toHaveLength(7);
    expect(preview.canExpandMoreInPlace).toBe(true);

    const expanded = capSessionCenterBucketItems(items, { expanded: true });
    expect(expanded.visibleItems).toHaveLength(SESSION_CENTER_GROUP_MAX_LIMIT + 2);
    expect(expanded.cappedCount).toBe(40 - (SESSION_CENTER_GROUP_MAX_LIMIT + 2));
    expect(expanded.canExpandMoreInPlace).toBe(false);
  });

  it("filters, aggregates counts, sorts, and paginates All Sessions across multiple dimensions", () => {
    const nowMs = Date.parse("2026-12-27T12:00:00.000Z");
    const items: SessionCenterItem[] = [
      makeItem({
        id: "conv:1",
        title: "Alpha Bot Chat",
        sourceKind: "chat",
        ownerKind: "bot",
        status: "running",
        environmentId: "env-mac",
        projectId: "p-web",
        projectKey: "env-mac:p-web",
        projectName: "botvis.dev",
        botId: "bot-rd",
        botName: "研发助手",
        lastActivityAt: "2026-12-27T11:50:00.000Z",
      }),
      makeItem({
        id: "thread:2",
        title: "Beta Project Fix",
        sourceKind: "chat",
        ownerKind: "project",
        status: "unread",
        environmentId: "env-mac",
        projectId: "p-web",
        projectKey: "env-mac:p-web",
        projectName: "botvis.dev",
        lastActivityAt: "2026-12-26T10:00:00.000Z",
      }),
      makeItem({
        id: "sched:3",
        title: "Gamma Nightly Job",
        sourceKind: "schedule",
        ownerKind: "schedule",
        status: "attention",
        environmentId: "env-vps",
        projectId: "p-sub",
        projectKey: "env-vps:p-sub",
        projectName: "botvis-sub2api",
        botId: "bot-ops",
        botName: "统一站点运维",
        lastActivityAt: "2026-12-20T08:00:00.000Z",
      }),
      makeItem({
        id: "conv:archived",
        title: "Delta Archived Thread",
        sourceKind: "chat",
        ownerKind: "bot",
        status: "idle",
        environmentId: "env-mac",
        projectId: "p-web",
        projectKey: "env-mac:p-web",
        projectName: "botvis.dev",
        botId: "bot-rd",
        botName: "研发助手",
        isArchived: true,
        lastActivityAt: "2026-12-27T09:00:00.000Z",
      }),
    ];

    const activePage = queryAllSessionsPage(
      items,
      { archiveMode: "active", nowMs },
      { page: 1, pageSize: 2 },
    );
    expect(activePage.totalItems).toBe(3);
    expect(activePage.totalPages).toBe(2);
    expect(activePage.items.map((i) => i.id)).toEqual(["conv:1", "thread:2"]);
    expect(activePage.startIndex).toBe(1);
    expect(activePage.endIndex).toBe(2);
    expect(activePage.hasPrevPage).toBe(false);
    expect(activePage.hasNextPage).toBe(true);
    expect(activePage.counts).toEqual({
      all: 3,
      attention: 1,
      running: 1,
      unread: 1,
      waiting: 0,
      idle: 0,
    });

    const filteredProject = queryAllSessionsPage(
      items,
      {
        projectId: "p-web",
        archiveMode: "all",
        timeRange: "3d",
        sortBy: "title_asc",
        nowMs,
      },
      { page: 1, pageSize: 10 },
    );
    expect(filteredProject.items.map((i) => i.id)).toEqual(["conv:1", "thread:2", "conv:archived"]);

    const archivedOnly = queryAllSessionsPage(
      items,
      { archiveMode: "archived", botId: "bot-rd", nowMs },
      { page: 1, pageSize: 10 },
    );
    expect(archivedOnly.items.map((i) => i.id)).toEqual(["conv:archived"]);

    const scopedItems: SessionCenterItem[] = [
      ...items,
      makeItem({
        id: "sched:cross",
        isCrossProject: true,
        linkedProjectKeys: ["env-mac:p-web", "env-mac:p-sub"],
        lastActivityAt: "2026-12-27T11:40:00.000Z",
      }),
      makeItem({
        id: "thread:scratch",
        ownerKind: "project",
        lastActivityAt: "2026-12-27T11:30:00.000Z",
      }),
    ];
    expect(
      queryAllSessionsPage(scopedItems, { projectScope: "cross", nowMs }).items.map((i) => i.id),
    ).toEqual(["sched:cross"]);
    expect(
      queryAllSessionsPage(scopedItems, { projectScope: "none", nowMs }).items.map((i) => i.id),
    ).toEqual(["thread:scratch"]);

    const pageOutOfRange = queryAllSessionsPage(
      items,
      { archiveMode: "active", nowMs },
      { page: 99, pageSize: 2 },
    );
    expect(pageOutOfRange.page).toBe(2);
    expect(pageOutOfRange.items.map((i) => i.id)).toEqual(["sched:3"]);

    expect(buildPaginationRange(5, 20)).toEqual([
      1,
      "ellipsis-left",
      4,
      5,
      6,
      "ellipsis-right",
      20,
    ]);
    expect(buildPaginationRange(1, 5)).toEqual([1, 2, 3, 4, 5]);
  });

  it("honors Bot-level read watermarks and never inflates unread across historical Bot conversations", () => {
    const latestMap = buildLatestBotConversationIdMap(
      [
        { id: "c-old", botId: "b1", updatedAt: "2026-12-25T10:00:00.000Z" },
        { id: "c-latest", botId: "b1", updatedAt: "2026-12-27T10:00:00.000Z" },
        { id: "conv_sched_1", botId: "b1", updatedAt: "2026-12-27T12:00:00.000Z" },
        { id: "c-silent", botId: "b1", silent: true, updatedAt: "2026-12-27T13:00:00.000Z" },
        {
          id: "c-archived",
          botId: "b1",
          archivedAt: "2026-12-27T14:00:00.000Z",
          updatedAt: "2026-12-27T14:00:00.000Z",
        },
      ],
      { silentConversationIds: new Set(["c-silent"]) },
    );
    expect(latestMap.get("b1")).toBe("c-latest");

    // Bot-level lastReadAt newer than completedAt clears unread even when thread.lastVisitedAt is older.
    expect(
      isSessionCenterBotConversationUnread({
        completedAt: "2026-12-27T10:05:00.000Z",
        completedStatus: "completed",
        threadLastVisitedAt: "2026-12-27T10:00:00.000Z",
        botLastReadAt: "2026-12-27T10:06:00.000Z",
        botCompletionUnread: false,
        isLatestBotConversation: true,
      }),
    ).toBe(false);

    // Local Bot read override also clears unread immediately before server refresh.
    expect(
      isSessionCenterBotConversationUnread({
        completedAt: "2026-12-27T10:05:00.000Z",
        completedStatus: "completed",
        threadLastVisitedAt: "2026-12-27T10:00:00.000Z",
        botLocalReadOverride: { mode: "read", readAt: "2026-12-27T10:06:00.000Z" },
        botCompletionUnread: true,
        isLatestBotConversation: true,
      }),
    ).toBe(false);

    // Visiting another conversation of the same Bot must not clear an unread sibling
    // conversation that already has its own older threadLastVisitedAt watermark.
    expect(
      isSessionCenterBotConversationUnread({
        completedAt: "2026-12-27T10:05:00.000Z",
        completedStatus: "completed",
        threadLastVisitedAt: "2026-12-27T10:00:00.000Z",
        botLastReadAt: "2026-12-27T10:06:00.000Z",
        botLocalReadOverride: { mode: "read", readAt: "2026-12-27T10:06:00.000Z" },
        botCompletionUnread: false,
        isLatestBotConversation: false,
      }),
    ).toBe(true);

    // Never-read Bot only marks its latest conversation unread, not older history.
    expect(
      isSessionCenterBotConversationUnread({
        completedAt: "2026-12-25T10:05:00.000Z",
        completedStatus: "completed",
        threadLastVisitedAt: null,
        botLastReadAt: null,
        botCompletionUnread: true,
        isLatestBotConversation: false,
      }),
    ).toBe(false);
    expect(
      isSessionCenterBotConversationUnread({
        completedAt: "2026-12-27T10:05:00.000Z",
        completedStatus: "completed",
        threadLastVisitedAt: null,
        botLastReadAt: null,
        botCompletionUnread: true,
        isLatestBotConversation: true,
      }),
    ).toBe(true);

    // Interrupted / cancelled / failed completions are never counted as unread completions.
    expect(
      isSessionCenterBotConversationUnread({
        completedAt: "2026-12-27T10:05:00.000Z",
        completedStatus: "interrupted",
        threadLastVisitedAt: "2026-12-27T10:00:00.000Z",
        botCompletionUnread: true,
        isLatestBotConversation: true,
      }),
    ).toBe(false);
  });

  it("aggregates unread conversation counts per Bot including isolated sibling conversations and cold-cache fallbacks", () => {
    const extractConversationId = (thread: { readonly id: string }) =>
      thread.id.startsWith("botvis:conv:") ? thread.id.slice("botvis:conv:".length) : null;

    const counts = collectUnreadConversationCountByBotId({
      bots: [
        {
          id: "bot-sibling",
          enabled: true,
          running: 0,
          waiting: 0,
          lastCompletedAt: "2026-12-27T10:06:00.000Z",
          lastReadAt: "2026-12-27T10:07:00.000Z",
          hasUnreadCompletion: false,
        },
        {
          id: "bot-cold",
          enabled: true,
          running: 0,
          waiting: 0,
          lastCompletedAt: "2026-12-27T10:06:00.000Z",
          lastReadAt: "2026-12-27T10:00:00.000Z",
          hasUnreadCompletion: true,
        },
        {
          id: "bot-locally-read",
          enabled: true,
          running: 0,
          waiting: 0,
          lastCompletedAt: "2026-12-27T10:06:00.000Z",
          lastReadAt: "2026-12-27T10:00:00.000Z",
          hasUnreadCompletion: true,
        },
      ],
      conversations: [
        { id: "c-older-unread", botId: "bot-sibling", updatedAt: "2026-12-27T10:05:00.000Z" },
        { id: "c-latest-read", botId: "bot-sibling", updatedAt: "2026-12-27T10:07:00.000Z" },
        { id: "c-local-read", botId: "bot-locally-read", updatedAt: "2026-12-27T10:06:00.000Z" },
      ],
      threads: [
        {
          environmentId: "env-1",
          id: "botvis:conv:c-older-unread",
          archivedAt: null,
          deletedAt: null,
          updatedAt: "2026-12-27T10:05:00.000Z",
          lastVisitedAt: "2026-12-27T10:00:00.000Z",
          latestRun: { status: "completed", completedAt: "2026-12-27T10:05:00.000Z" },
        },
        {
          environmentId: "env-1",
          id: "botvis:conv:c-latest-read",
          archivedAt: null,
          deletedAt: null,
          updatedAt: "2026-12-27T10:07:00.000Z",
          lastVisitedAt: "2026-12-27T10:07:00.000Z",
          latestRun: { status: "completed", completedAt: "2026-12-27T10:06:00.000Z" },
        },
        {
          environmentId: "env-1",
          id: "botvis:conv:c-local-read",
          archivedAt: null,
          deletedAt: null,
          updatedAt: "2026-12-27T10:06:00.000Z",
          lastVisitedAt: "2026-12-27T10:00:00.000Z",
          latestRun: { status: "completed", completedAt: "2026-12-27T10:06:00.000Z" },
        },
      ],
      extractConversationId,
      localThreadVisitedAtByKey: {
        "env-1:botvis:conv:c-local-read": "2026-12-27T10:08:00.000Z",
      },
    });

    expect(counts.get("bot-sibling")).toBe(1);
    expect(counts.get("bot-cold")).toBe(1);
    expect(counts.has("bot-locally-read")).toBe(false);
  });

  it("builds a unified mark-read plan covering standalone inbox tasks, bot chats, project threads, and schedule runs", () => {
    const now = "2026-12-28T00:15:00.000Z";
    const plan = buildSessionCenterMarkReadPlan(
      [
        makeItem({
          id: "task:env-mac:task-1",
          sourceKind: "task",
          ownerKind: "task",
          status: "unread",
          hasChatSession: false,
          environmentId: "env-mac",
          botId: "bot-ops",
          taskId: "task-1",
          lastActivityAt: "2026-12-28T00:10:00.000Z",
        }),
        makeItem({
          id: "task:env-mac:task-2",
          sourceKind: "task",
          ownerKind: "task",
          status: "unread",
          hasChatSession: false,
          environmentId: "env-mac",
          botId: "bot-ops",
          taskId: "task-2",
          lastActivityAt: "2026-12-28T00:20:00.000Z", // slightly ahead of local clock
        }),
        makeItem({
          id: "conv:conv-1",
          sourceKind: "chat",
          ownerKind: "bot",
          status: "unread",
          environmentId: "env-mac",
          botId: "bot-ops",
          conversationId: "conv-1",
          threadId: "botvis:conv:conv-1",
          lastActivityAt: "2026-12-28T00:12:00.000Z",
        }),
        makeItem({
          id: "thread:env-mac:thread-1",
          sourceKind: "chat",
          ownerKind: "project",
          status: "unread",
          environmentId: "env-mac",
          threadId: "thread-1",
          lastActivityAt: "2026-12-28T00:11:00.000Z",
        }),
        makeItem({
          id: "sched:env-mac:occ-1",
          sourceKind: "schedule",
          ownerKind: "schedule",
          status: "unread",
          environmentId: "env-mac",
          botId: "bot-sched",
          threadId: "botvis:conv:conv_sched_1",
          occurrenceId: "occ-1",
          taskId: "task-root-1",
          startedAt: "2026-12-28T00:05:00.000Z",
          scheduledAt: "2026-12-28T00:00:00.000Z",
          lastActivityAt: "2026-12-28T00:08:00.000Z",
        }),
        // Must be excluded: attention, silent unread, running, idle
        makeItem({
          id: "task:env-mac:task-attention",
          sourceKind: "task",
          ownerKind: "task",
          status: "attention",
          taskId: "task-attention",
        }),
        makeItem({
          id: "conv:silent-unread",
          status: "unread",
          isSilent: true,
          botId: "bot-silent",
          taskId: "task-silent",
        }),
        makeItem({
          id: "thread:env-mac:running",
          status: "running",
          threadId: "thread-running",
        }),
      ],
      { now },
    );

    expect(plan.itemIds).toEqual([
      "task:env-mac:task-1",
      "task:env-mac:task-2",
      "conv:conv-1",
      "thread:env-mac:thread-1",
      "sched:env-mac:occ-1",
    ]);
    expect(plan.readAt).toBe("2026-12-28T00:20:00.000Z");
    expect(plan.taskIds).toEqual(["task-1", "task-2", "task-root-1"]);
    expect(plan.botReads).toEqual([
      { botId: "bot-ops", readAt: "2026-12-28T00:20:00.000Z" },
      { botId: "bot-sched", readAt: now },
    ]);
    expect(plan.threadVisits).toEqual([
      {
        environmentId: "env-mac",
        threadId: "botvis:conv:conv-1",
        visitedAt: now,
        syncServer: false,
      },
      {
        environmentId: "env-mac",
        threadId: "thread-1",
        visitedAt: now,
        syncServer: true,
      },
      {
        environmentId: "env-mac",
        threadId: "botvis:conv:conv_sched_1",
        visitedAt: now,
        syncServer: true,
      },
    ]);
    expect(plan.occurrenceReads).toEqual([
      {
        occurrenceId: "occ-1",
        readAt: now,
        startedAt: "2026-12-28T00:05:00.000Z",
        scheduledAt: "2026-12-28T00:00:00.000Z",
      },
    ]);
    expect(plan.scheduleRunReads).toEqual([
      {
        key: "occ:occ-1",
        occurrenceId: "occ-1",
        readAt: now,
        startedAt: "2026-12-28T00:05:00.000Z",
        scheduledAt: "2026-12-28T00:00:00.000Z",
      },
    ]);
  });

  it("builds a single-item open read plan for project threads, linked tasks, failed schedules, and host runs", () => {
    const now = "2026-12-28T00:16:00.000Z";

    // Unread project thread with linked task syncs both server thread visit and task read.
    const threadPlan = buildSessionCenterOpenItemReadPlan(
      makeItem({
        id: "thread:env-mac:thr-1",
        sourceKind: "task",
        ownerKind: "task",
        status: "unread",
        environmentId: "env-mac",
        threadId: "thr-1",
        taskId: "task-linked-1",
        botId: "bot-dev",
        lastActivityAt: "2026-12-28T00:10:00.000Z",
      }),
      { now },
    );
    expect(threadPlan.threadVisits).toEqual([
      { environmentId: "env-mac", threadId: "thr-1", visitedAt: now, syncServer: true },
    ]);
    expect(threadPlan.taskIds).toEqual(["task-linked-1"]);
    // Standalone/thread task without a Bot conversation does not mark unrelated Bot chats read.
    expect(threadPlan.botReads).toEqual([]);

    // Unread Bot conversation includes conversationId on botRead and syncs server thread visit.
    const botConvPlan = buildSessionCenterOpenItemReadPlan(
      makeItem({
        id: "conv:conv-9",
        sourceKind: "chat",
        ownerKind: "bot",
        status: "unread",
        environmentId: "env-mac",
        botId: "bot-ops",
        conversationId: "conv-9",
        threadId: "botvis:conv:conv-9",
        lastActivityAt: "2026-12-28T00:12:00.000Z",
      }),
      { now },
    );
    expect(botConvPlan.botReads).toEqual([
      { botId: "bot-ops", readAt: now, conversationId: "conv-9" },
    ]);
    expect(botConvPlan.threadVisits).toEqual([
      {
        environmentId: "env-mac",
        threadId: "botvis:conv:conv-9",
        visitedAt: now,
        syncServer: true,
      },
    ]);

    // Failed host scheduled run (attention, no occurrenceId) still produces scheduleRunReads + threadVisits.
    const hostSchedulePlan = buildSessionCenterOpenItemReadPlan(
      makeItem({
        id: "sched:env-mac:host-thread:thr-sched",
        sourceKind: "schedule",
        ownerKind: "schedule",
        status: "attention",
        environmentId: "env-mac",
        threadId: "thr-sched",
        occurrenceId: null,
        scheduleRunKey: "host-thread:thr-sched",
        startedAt: "2026-12-28T00:05:00.000Z",
        scheduledAt: "2026-12-28T00:05:00.000Z",
        lastActivityAt: "2026-12-28T00:06:00.000Z",
      }),
      { now },
    );
    expect(hostSchedulePlan.scheduleRunReads).toEqual([
      {
        key: "host-thread:thr-sched",
        occurrenceId: null,
        readAt: now,
        startedAt: "2026-12-28T00:05:00.000Z",
        scheduledAt: "2026-12-28T00:05:00.000Z",
      },
    ]);
    expect(hostSchedulePlan.threadVisits).toEqual([
      { environmentId: "env-mac", threadId: "thr-sched", visitedAt: now, syncServer: true },
    ]);

    // Running or idle items produce an empty open plan so live completions are not stamped prematurely.
    expect(
      buildSessionCenterOpenItemReadPlan(
        makeItem({ id: "thread:env-mac:thr-run", status: "running", threadId: "thr-run" }),
        { now },
      ).itemIds,
    ).toEqual([]);
  });

  it("allows collapsing auto-expanded nodes when a filter or current session is active", () => {
    const key = resolveSessionCenterProjectExpandKey("env-mac:p-web", "bot-ops");
    expect(key).toBe("bot-ops:env-mac:p-web");
    expect(resolveSessionCenterProjectExpandKey("env-mac:p-web", null)).toBe("env-mac:p-web");

    // Default collapsed (no filter, no current session): toggle expands then collapses.
    let state: {
      readonly expandedKeys: ReadonlyArray<string>;
      readonly collapsedKeys: ReadonlyArray<string>;
    } = { expandedKeys: [], collapsedKeys: [] };
    expect(isSessionCenterNodeExpanded({ key, defaultExpanded: false, ...state })).toBe(false);
    state = toggleSessionCenterNodeExpansion({ key, defaultExpanded: false, ...state });
    expect(isSessionCenterNodeExpanded({ key, defaultExpanded: false, ...state })).toBe(true);
    state = toggleSessionCenterNodeExpansion({ key, defaultExpanded: false, ...state });
    expect(isSessionCenterNodeExpanded({ key, defaultExpanded: false, ...state })).toBe(false);

    // Default expanded (e.g. schedule source filter or current session): toggle collapses then re-expands.
    expect(isSessionCenterNodeExpanded({ key, defaultExpanded: true, ...state })).toBe(true);
    state = toggleSessionCenterNodeExpansion({ key, defaultExpanded: true, ...state });
    expect(isSessionCenterNodeExpanded({ key, defaultExpanded: true, ...state })).toBe(false);
    expect(state.collapsedKeys).toEqual([key]);
    state = toggleSessionCenterNodeExpansion({ key, defaultExpanded: true, ...state });
    expect(isSessionCenterNodeExpanded({ key, defaultExpanded: true, ...state })).toBe(true);
    expect(state.collapsedKeys).toEqual([]);
  });

  it("computes per-tab status counts and corner badge displays across recent, project, tasks, and bot", () => {
    const items: SessionCenterItem[] = [
      // Direct project thread (running)
      makeItem({
        id: "thread:env-mac:thr-1",
        sourceKind: "chat",
        ownerKind: "project",
        status: "running",
        projectKey: "env-mac:p-web",
        linkedProjectKeys: ["env-mac:p-web"],
      }),
      // Direct project thread (unread)
      makeItem({
        id: "thread:env-mac:thr-2",
        sourceKind: "chat",
        ownerKind: "project",
        status: "unread",
        projectKey: "env-mac:p-web",
        linkedProjectKeys: ["env-mac:p-web"],
      }),
      // Unlinked Bot conversation (attention)
      makeItem({
        id: "conv:conv-bot-1",
        sourceKind: "chat",
        ownerKind: "bot",
        status: "attention",
        pendingActionCount: 1,
        botId: "bot-ops",
        botName: "统一站点运维",
      }),
      // Scheduled run linked to a project and Bot (running)
      makeItem({
        id: "sched:env-mac:occ-1",
        sourceKind: "schedule",
        ownerKind: "schedule",
        status: "running",
        projectKey: "env-mac:p-sub",
        linkedProjectKeys: ["env-mac:p-sub"],
        botId: "bot-ops",
        botName: "统一站点运维",
      }),
      // Scheduled run without project (waiting)
      makeItem({
        id: "sched:env-mac:occ-2",
        sourceKind: "schedule",
        ownerKind: "schedule",
        status: "waiting",
        botId: "bot-video",
        botName: "视频制作",
      }),
      // Silent unread schedule run (excluded from counts)
      makeItem({
        id: "sched:env-mac:occ-silent",
        sourceKind: "schedule",
        ownerKind: "schedule",
        status: "unread",
        isSilent: true,
        botId: "bot-ops",
      }),
      // Idle direct thread (excluded from badge total)
      makeItem({
        id: "thread:env-mac:thr-idle",
        sourceKind: "chat",
        ownerKind: "project",
        status: "idle",
        projectKey: "env-mac:p-web",
        linkedProjectKeys: ["env-mac:p-web"],
      }),
    ];

    const desktopTabs = computeSessionCenterTabCounts({
      items,
      projects: PROJECTS,
      bots: BOTS,
      projectScope: "direct-threads",
    });
    expect(desktopTabs).toEqual({
      recent: { attentionCount: 1, runningCount: 2, unreadCount: 1, waitingCount: 1 },
      project: { attentionCount: 0, runningCount: 1, unreadCount: 1, waitingCount: 0 },
      tasks: { attentionCount: 0, runningCount: 1, unreadCount: 0, waitingCount: 1 },
      bot: { attentionCount: 1, runningCount: 1, unreadCount: 0, waitingCount: 1 },
    });

    const groupedTabs = computeSessionCenterTabCounts({
      items,
      projects: PROJECTS,
      bots: BOTS,
      projectScope: "grouped",
    });
    // Grouped project view includes project-linked schedule runs but excludes unlinked Bot chats.
    expect(groupedTabs.project).toEqual({
      attentionCount: 0,
      runningCount: 2,
      unreadCount: 1,
      waitingCount: 0,
    });

    // Badge tone priority: attention > running > unread > waiting, and 99+ cap.
    expect(resolveSessionCenterTabBadgeDisplay(desktopTabs.recent)).toEqual({
      tone: "attention",
      total: 5,
      text: "5",
      counts: { attentionCount: 1, runningCount: 2, unreadCount: 1, waitingCount: 1 },
    });
    expect(resolveSessionCenterTabBadgeDisplay(desktopTabs.project)).toEqual({
      tone: "running",
      total: 2,
      text: "2",
      counts: { attentionCount: 0, runningCount: 1, unreadCount: 1, waitingCount: 0 },
    });
    expect(
      resolveSessionCenterTabBadgeDisplay({
        attentionCount: 0,
        runningCount: 0,
        unreadCount: 3,
        waitingCount: 1,
      }),
    ).toMatchObject({ tone: "unread", total: 4, text: "4" });
    expect(
      resolveSessionCenterTabBadgeDisplay({
        attentionCount: 0,
        runningCount: 0,
        unreadCount: 0,
        waitingCount: 2,
      }),
    ).toMatchObject({ tone: "waiting", total: 2, text: "2" });
    expect(
      resolveSessionCenterTabBadgeDisplay({
        attentionCount: 0,
        runningCount: 0,
        unreadCount: 0,
        waitingCount: 0,
      }),
    ).toBeNull();
    expect(
      resolveSessionCenterTabBadgeDisplay({
        attentionCount: 0,
        runningCount: 105,
        unreadCount: 0,
        waitingCount: 0,
      })?.text,
    ).toBe("99+");

    expect(resolveSessionCenterStatusBreakdownDisplay(desktopTabs.recent)).toEqual({
      tone: "attention",
      total: 4,
      text: "1/2/1",
      segments: [
        { tone: "attention", count: 1, text: "1" },
        { tone: "running", count: 2, text: "2" },
        { tone: "unread", count: 1, text: "1" },
      ],
      counts: { attentionCount: 1, runningCount: 2, unreadCount: 1, waitingCount: 0 },
    });
    expect(
      resolveSessionCenterStatusBreakdownDisplay({
        attentionCount: 0,
        runningCount: 3,
        unreadCount: 0,
      }),
    ).toEqual({
      tone: "running",
      total: 3,
      text: "3",
      segments: [{ tone: "running", count: 3, text: "3" }],
      counts: { attentionCount: 0, runningCount: 3, unreadCount: 0, waitingCount: 0 },
    });
    expect(
      resolveSessionCenterStatusBreakdownDisplay({
        attentionCount: 2,
        runningCount: 0,
        unreadCount: 120,
      }),
    ).toEqual({
      tone: "attention",
      total: 122,
      text: "2/99+",
      segments: [
        { tone: "attention", count: 2, text: "2" },
        { tone: "unread", count: 120, text: "99+" },
      ],
      counts: { attentionCount: 2, runningCount: 0, unreadCount: 120, waitingCount: 0 },
    });
    expect(
      resolveSessionCenterStatusBreakdownDisplay({
        attentionCount: 0,
        runningCount: 0,
        unreadCount: 0,
      }),
    ).toBeNull();

    expect(formatSessionCenterCountsSummary(desktopTabs.recent, (_en, zh) => zh)).toBe(
      "待我处理 1 · 运行中 2 · 排队中 1 · 未读 1",
    );
    expect(
      formatSessionCenterCountsSummary(
        { attentionCount: 0, runningCount: 0, unreadCount: 0, waitingCount: 0 },
        (en) => en,
      ),
    ).toBeNull();
  });

  it("resets sourceFilter to all whenever a specific statusFilter is selected", () => {
    expect(
      resolveSessionCenterStatusFilterUpdate(
        { statusFilter: "all", sourceFilter: "schedule" },
        "unread",
      ),
    ).toEqual({
      statusFilter: "unread",
      sourceFilter: "all",
    });

    expect(
      resolveSessionCenterStatusFilterUpdate(
        { statusFilter: "unread", sourceFilter: "task" },
        "running",
      ),
    ).toEqual({
      statusFilter: "running",
      sourceFilter: "all",
    });

    expect(
      resolveSessionCenterStatusFilterUpdate(
        { statusFilter: "unread", sourceFilter: "all" },
        "all",
      ),
    ).toEqual({
      statusFilter: "all",
      sourceFilter: "all",
    });
  });

  it("ranks active/running projects ahead of idle projects and orders idle projects by latest activity", () => {
    const alphaProjects: SessionCenterProjectLike[] = [
      {
        id: "p-a",
        projectKey: "env-mac:p-a",
        environmentId: "env-mac",
        name: "adventbuds.com",
      },
      {
        id: "p-b",
        projectKey: "env-mac:p-b",
        environmentId: "env-mac",
        name: "ai-pose-changer",
      },
      {
        id: "p-c",
        projectKey: "env-mac:p-c",
        environmentId: "env-mac",
        name: "botvis",
      },
      {
        id: "p-d",
        projectKey: "env-mac:p-d",
        environmentId: "env-mac",
        name: "z-attention",
      },
    ];

    const grouped = groupSessionCenterByProject({
      projects: alphaProjects,
      items: [
        makeItem({
          id: "thread:a-idle-older",
          status: "idle",
          projectId: "p-a",
          projectKey: "env-mac:p-a",
          lastActivityAt: "2026-12-27T10:00:00.000Z",
        }),
        makeItem({
          id: "thread:b-idle-newer",
          status: "idle",
          projectId: "p-b",
          projectKey: "env-mac:p-b",
          lastActivityAt: "2026-12-27T12:50:00.000Z",
        }),
        makeItem({
          id: "thread:c-running",
          status: "running",
          projectId: "p-c",
          projectKey: "env-mac:p-c",
          lastActivityAt: "2026-12-27T11:00:00.000Z",
        }),
        makeItem({
          id: "thread:d-attention",
          status: "attention",
          pendingActionCount: 1,
          projectId: "p-d",
          projectKey: "env-mac:p-d",
          lastActivityAt: "2026-12-27T09:00:00.000Z",
        }),
      ],
    });

    expect(grouped.projectBuckets.map((b) => b.projectKey)).toEqual([
      "env-mac:p-c",
      "env-mac:p-d",
      "env-mac:p-b",
      "env-mac:p-a",
    ]);

    // Updating lastActivityAt or transitioning between running/unread/attention keeps active projects
    // stably ordered by project name and sessions within each project stably ordered by createdAt desc.
    const stableUpdate = groupSessionCenterByProject({
      projects: alphaProjects,
      items: [
        makeItem({
          id: "thread:c-older-created",
          status: "attention",
          pendingActionCount: 1,
          projectId: "p-c",
          projectKey: "env-mac:p-c",
          createdAt: "2026-12-27T08:00:00.000Z",
          lastActivityAt: "2026-12-27T13:59:00.000Z",
        }),
        makeItem({
          id: "thread:c-newer-created",
          status: "running",
          projectId: "p-c",
          projectKey: "env-mac:p-c",
          createdAt: "2026-12-27T10:00:00.000Z",
          lastActivityAt: "2026-12-27T10:05:00.000Z",
        }),
        makeItem({
          id: "thread:c-idle-newest",
          status: "idle",
          projectId: "p-c",
          projectKey: "env-mac:p-c",
          createdAt: "2026-12-27T12:00:00.000Z",
          lastActivityAt: "2026-12-27T12:30:00.000Z",
        }),
        makeItem({
          id: "thread:d-unread",
          status: "unread",
          projectId: "p-d",
          projectKey: "env-mac:p-d",
          createdAt: "2026-12-27T11:00:00.000Z",
          lastActivityAt: "2026-12-27T14:00:00.000Z",
        }),
        makeItem({
          id: "thread:b-running",
          status: "running",
          projectId: "p-b",
          projectKey: "env-mac:p-b",
          createdAt: "2026-12-27T09:00:00.000Z",
          lastActivityAt: "2026-12-27T09:01:00.000Z",
        }),
      ],
    });
    expect(stableUpdate.projectBuckets.map((b) => b.projectKey)).toEqual([
      "env-mac:p-b",
      "env-mac:p-c",
      "env-mac:p-d",
    ]);
    expect(stableUpdate.projectBuckets[1]!.items.map((item) => item.id)).toEqual([
      "thread:c-newer-created",
      "thread:c-older-created",
      "thread:c-idle-newest",
    ]);

    // Auto-expand active/running/attention/unread projects by default while keeping idle and empty projects collapsed.
    expect(hasSessionCenterAutoExpandItems(grouped.projectBuckets[0]!.items)).toBe(true);
    expect(
      resolveSessionCenterProjectDefaultExpanded({
        items: grouped.projectBuckets[1]!.items,
        hasActiveFilter: false,
      }),
    ).toBe(true);
    expect(
      resolveSessionCenterProjectDefaultExpanded({
        items: grouped.projectBuckets[2]!.items,
        hasActiveFilter: false,
      }),
    ).toBe(false);
    expect(
      resolveSessionCenterProjectDefaultExpanded({
        items: [],
        hasActiveFilter: true,
      }),
    ).toBe(false);

    // Bot buckets auto-expand when a scoped project has a running session and sort active scoped projects first.
    const byBot = groupSessionCenterByBot({
      bots: [{ id: "bot-ops", name: "Ops", projectScope: { mode: "all" } }],
      projects: alphaProjects,
      items: [
        makeItem({
          id: "conv:a-idle",
          ownerKind: "bot",
          botId: "bot-ops",
          status: "idle",
          projectId: "p-a",
          projectKey: "env-mac:p-a",
          lastActivityAt: "2026-12-27T12:50:00.000Z",
        }),
        makeItem({
          id: "conv:c-running",
          ownerKind: "bot",
          botId: "bot-ops",
          status: "running",
          projectId: "p-c",
          projectKey: "env-mac:p-c",
          lastActivityAt: "2026-12-27T11:00:00.000Z",
        }),
      ],
    });
    const opsBucket = byBot.ungroupedBots[0]!;
    expect(opsBucket.scopedProjects.slice(0, 2).map((p) => p.projectKey)).toEqual([
      "env-mac:p-c",
      "env-mac:p-a",
    ]);
    expect(
      resolveSessionCenterBotDefaultExpanded({
        directItems: opsBucket.directItems,
        crossProjectItems: opsBucket.crossProjectItems,
        scopedProjects: opsBucket.scopedProjects,
        hasActiveFilter: false,
      }),
    ).toBe(true);
    expect(
      resolveSessionCenterBotDefaultExpanded({
        directItems: [makeItem({ id: "conv:idle", status: "idle" })],
        crossProjectItems: [],
        scopedProjects: [],
        hasActiveFilter: false,
      }),
    ).toBe(false);
  });

  it("scopes projects, threads, and read-later entries strictly to the active environment", () => {
    const entries = [
      { id: "local-1", environmentId: "env-local" },
      { id: "remote-1", environmentId: "env-remote" },
      { id: "local-2", environmentId: "env-local" },
    ];
    expect(
      filterSessionCenterEntitiesForEnvironment(entries, "env-local").map((entry) => entry.id),
    ).toEqual(["local-1", "local-2"]);
    expect(
      filterSessionCenterEntitiesForEnvironment(entries, "env-remote").map((entry) => entry.id),
    ).toEqual(["remote-1"]);
    expect(
      filterSessionCenterEntitiesForEnvironment(entries, null).map((entry) => entry.id),
    ).toEqual(["local-1", "remote-1", "local-2"]);
  });
});
