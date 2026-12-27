import { describe, expect, it } from "vite-plus/test";

import {
  applyStickyReadRetention,
  buildRecentSessionCenterSections,
  compressBreadcrumbPath,
  computeSessionCenterCounts,
  filterSessionCenterItems,
  foldScheduleRunsForHistory,
  groupActiveTasksWithParents,
  groupSessionCenterByBot,
  groupSessionCenterByProject,
  resolveBotScopedProjects,
  resolveSessionCenterDisplayMode,
  resolveSessionIdentity,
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
  it("uses the Bot avatar before a scoped project and never borrows another environment's project icon", () => {
    const bots = new Map(BOTS.map((bot) => [bot.id, bot]));
    const projects = new Map(PROJECTS.map((project) => [project.projectKey, project]));
    const item = makeItem({ id: "chat", botId: "bot-rd", projectKey: "env-mac:p-web" });
    expect(resolveSessionIdentity(item, bots, projects)).toEqual({ bot: BOTS[0] });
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
  it("resolves display mode with legacy fallback to hidden when recentSessionsEnabled is false", () => {
    expect(resolveSessionCenterDisplayMode({})).toBe("status_bar");
    expect(resolveSessionCenterDisplayMode({ recentSessionsEnabled: false })).toBe("hidden");
    expect(
      resolveSessionCenterDisplayMode({
        sessionCenterMode: "inline",
        recentSessionsEnabled: false,
      }),
    ).toBe("inline");
    expect(resolveSessionCenterDisplayMode({ sessionCenterMode: "hidden" })).toBe("hidden");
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
    ];
    expect(projectIds.sort()).toEqual(items.map((i) => i.id).sort());
    expect(byProject.crossProjectItems.map((i) => i.id)).toEqual(["sched:env-mac:occ-1"]);
    expect(byProject.noProjectItems.map((i) => i.id)).toEqual(["task:env-mac:clip"]);

    // Cross-project item matches searching any linked project name.
    expect(filterSessionCenterItems(items, { query: "botvis-sub2api" }).map((i) => i.id)).toContain(
      "sched:env-mac:occ-1",
    );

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
});
