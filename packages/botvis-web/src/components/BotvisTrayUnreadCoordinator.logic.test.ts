import { describe, expect, it } from "vite-plus/test";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";

import type { BotRosterItem } from "../api.ts";
import {
  buildSidebarCategoryBadgeCounts,
  buildTrayStructuralSignature,
  buildTrayUnreadState,
  resolveTrayThreadProjectRef,
} from "./BotvisTrayUnreadCoordinator.logic.ts";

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

function makeThread(
  overrides: Omit<Partial<EnvironmentThreadShell>, "id"> & {
    id: string;
    title: string;
    latestMessageText?: string | null;
  },
): EnvironmentThreadShell {
  const { latestMessageText, id: rawId, title, ...rest } = overrides;
  const environmentId = (rest.environmentId ?? "env-1") as EnvironmentId;
  const id = rawId as ThreadId;
  const projectId = (rest.projectId ?? "proj-1") as ProjectId;
  return {
    environmentId,
    id,
    projectId,
    title,
    providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
    modelSelection: {} as EnvironmentThreadShell["modelSelection"],
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      kind: "root",
      relationshipToParent: null,
      parentThreadId: null,
    } as unknown as EnvironmentThreadShell["lineage"],
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    activeProviderThreadId: null,
    latestRun: {
      runId: "run-1" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
      status: "completed",
      requestedAt: "2026-12-08T01:00:00.000Z",
      startedAt: "2026-12-08T01:00:01.000Z",
      completedAt: "2026-12-08T01:05:00.000Z",
      assistantMessageId: null,
    },
    runtime: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 2,
    visibleItemCount: 2,
    createdAt: "2026-12-08T01:00:00.000Z",
    updatedAt: "2026-12-08T01:05:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    lastVisitedAt: "2026-12-08T01:01:00.000Z",
    deletedAt: null,
    source: {
      latestVisibleMessage:
        latestMessageText === undefined || latestMessageText === null
          ? null
          : {
              id: "msg-1",
              role: "assistant",
              text: latestMessageText,
              updatedAt: "2026-12-08T01:05:00.000Z",
            },
    } as unknown as EnvironmentThreadShell["source"],
    ...rest,
  };
}

function makeProject(overrides: {
  id: string;
  title: string;
  environmentId?: string;
}): EnvironmentProject {
  return {
    environmentId: (overrides.environmentId ?? "env-1") as EnvironmentId,
    id: overrides.id as ProjectId,
    title: overrides.title,
  } as unknown as EnvironmentProject;
}

describe("BotvisTrayUnreadCoordinator.logic", () => {
  it("merges unread bots and unread project threads sorted newest first and excludes claimed/read items", () => {
    const claimedBotThread = makeThread({
      id: "thread-bot-owned",
      title: "Bot internal thread",
      latestMessageText: "Should not duplicate bot",
    });
    const claimedKey = `${claimedBotThread.environmentId}:${claimedBotThread.id}`;

    const state = buildTrayUnreadState({
      bots: [
        makeBot({
          id: "bot-unread",
          name: "Ops Bot",
          hasUnreadCompletion: true,
          lastCompletedAt: "2026-12-08T02:00:00.000Z",
          lastMessagePreview: "**Deploy finished** on prod",
        }),
        makeBot({
          id: "bot-read",
          name: "Read Bot",
          hasUnreadCompletion: false,
          lastCompletedAt: "2026-12-08T01:00:00.000Z",
          lastReadAt: "2026-12-08T01:10:00.000Z",
          lastMessagePreview: "Already read",
        }),
        makeBot({
          id: "bot-disabled",
          name: "Disabled Bot",
          enabled: false,
          hasUnreadCompletion: true,
          lastCompletedAt: "2026-12-08T03:00:00.000Z",
          lastMessagePreview: "Ignored",
        }),
      ],
      localBotReadState: {},
      threads: [
        makeThread({
          id: "thread-unread",
          projectId: "proj-1" as ProjectId,
          title: "Fix tray menu",
          latestMessageText: "Updated tray icon and menu",
          latestRun: {
            runId: "run-2" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
            status: "completed",
            requestedAt: "2026-12-08T02:20:00.000Z",
            startedAt: "2026-12-08T02:21:00.000Z",
            completedAt: "2026-12-08T02:30:00.000Z",
            assistantMessageId: null,
          },
          lastVisitedAt: "2026-12-08T02:00:00.000Z",
        }),
        makeThread({
          id: "thread-read",
          projectId: "proj-1" as ProjectId,
          title: "Already visited",
          latestMessageText: "Done",
          lastVisitedAt: "2026-12-08T02:00:00.000Z",
        }),
        claimedBotThread,
      ],
      projects: [makeProject({ id: "proj-1", title: "botvis" })],
      claimedThreadKeys: new Set([claimedKey]),
      threadLastVisitedAtById: {},
      t: zh,
    });

    expect(state.totalUnreadCount).toBe(2);
    expect(state.items).toEqual([
      {
        id: "thread:env-1:thread-unread",
        kind: "thread",
        title: "botvis / Fix tray menu",
        preview: "Updated tray icon and menu",
        environmentId: "env-1",
        threadId: "thread-unread",
      },
      {
        id: "bot:bot-unread",
        kind: "bot",
        title: "Ops Bot",
        preview: "Deploy finished on prod",
        botId: "bot-unread",
      },
    ]);
    expect(state.labels?.unreadHeader).toBe("未读消息 (2)");
    expect(state.labels?.tooltip).toBe("Botvis: 2 条未读");
  });

  it("respects optimistic local read override and computes overflow label past 5 items", () => {
    const bots = Array.from({ length: 7 }, (_, index) =>
      makeBot({
        id: `bot-${index + 1}`,
        name: `Bot ${index + 1}`,
        hasUnreadCompletion: true,
        lastCompletedAt: `2026-12-08T0${index + 1}:00:00.000Z`,
        lastMessagePreview: `Reply ${index + 1}`,
      }),
    );

    const state = buildTrayUnreadState({
      bots,
      localBotReadState: {
        "bot-7": { mode: "read", readAt: "2026-12-08T09:00:00.000Z" },
      },
      threads: [],
      projects: [],
      claimedThreadKeys: new Set(),
      threadLastVisitedAtById: {},
      t: zh,
    });

    expect(state.totalUnreadCount).toBe(6);
    expect(state.items[0]?.botId).toBe("bot-6");
    expect(state.labels?.moreUnread).toBe("其余 1 条未读");
  });

  it("excludes botvis internal threads, settled, deleted, snoozed, running, and archived-project threads", () => {
    const nowMs = Date.parse("2026-12-08T03:00:00.000Z");
    const state = buildTrayUnreadState({
      bots: [],
      localBotReadState: {},
      threads: [
        makeThread({
          id: "botvis:conv-1",
          projectId: "proj-1" as ProjectId,
          title: "Internal bot chat by id",
          latestMessageText: "Should be ignored",
        }),
        makeThread({
          id: "thread-in-botvis-project",
          projectId: "botvis-chat-project" as ProjectId,
          title: "Internal bot chat by projectId",
          latestMessageText: "Should be ignored",
        }),
        makeThread({
          id: "thread-settled",
          projectId: "proj-1" as ProjectId,
          title: "Settled thread",
          settledOverride: "settled",
          latestMessageText: "Old settled thread",
        }),
        makeThread({
          id: "thread-deleted",
          projectId: "proj-1" as ProjectId,
          title: "Deleted thread",
          deletedAt: "2026-12-08T02:00:00.000Z",
          latestMessageText: "Deleted",
        }),
        makeThread({
          id: "thread-snoozed",
          projectId: "proj-1" as ProjectId,
          title: "Snoozed thread",
          snoozedUntil: "2026-12-09T00:00:00.000Z",
          latestMessageText: "Snoozed",
        }),
        makeThread({
          id: "thread-running",
          projectId: "proj-1" as ProjectId,
          title: "Running thread",
          runtime: {
            status: "running",
            activeRunId: "run-2",
            providerInstanceId: "provider-1",
            providerName: null,
            lastError: null,
            lastErrorClass: null,
            lastErrorCode: null,
            usageLimitResetAt: null,
            updatedAt: "2026-12-08T02:50:00.000Z",
          } as unknown as EnvironmentThreadShell["runtime"],
          latestMessageText: "Running now",
        }),
        makeThread({
          id: "thread-archived-project",
          projectId: "proj-archived" as ProjectId,
          title: "Archived project thread",
          latestMessageText: "Archived project",
        }),
      ],
      projects: [
        makeProject({ id: "proj-1", title: "botvis" }),
        {
          ...makeProject({ id: "proj-archived", title: "old-repo" }),
          archivedAt: "2026-12-01T00:00:00.000Z",
        } as unknown as EnvironmentProject,
      ],
      claimedThreadKeys: new Set(),
      threadLastVisitedAtById: {},
      t: zh,
      nowMs,
    });

    expect(state.totalUnreadCount).toBe(0);
    expect(state.items).toEqual([]);
    expect(state.runningCount).toBe(1);
    expect(state.runningItems?.[0]?.threadId).toBe("thread-running");
  });

  it("surfaces running bot sessions and recent replies in tray state with localized badge label", () => {
    const state = buildTrayUnreadState({
      bots: [
        makeBot({
          id: "bot-domains",
          name: "我的域名",
          running: 0,
          lastMessagePreview: null,
        }),
        makeBot({
          id: "bot-seo",
          name: "网站合规审计",
          lastCompletedAt: "2026-12-08T01:30:00.000Z",
          lastReadAt: "2026-12-08T01:35:00.000Z",
          hasUnreadCompletion: false,
          lastMessagePreview: "已完成 sitemap 与 robots.txt 巡检",
        }),
      ],
      conversations: [{ id: "conv-dns", botId: "bot-domains", title: "帮我配置一个域名邮箱" }],
      localBotReadState: {},
      threads: [
        makeThread({
          id: "botvis:conv:conv-dns",
          projectId: "botvis-chat-project" as ProjectId,
          title: "帮我配置一个域名邮箱",
          runtime: {
            status: "running",
            activeRunId: "run-9",
            providerInstanceId: "provider-1",
            providerName: "Antigravity",
            lastError: null,
            updatedAt: "2026-12-08T02:55:00.000Z",
          } as unknown as EnvironmentThreadShell["runtime"],
          latestMessageText: "已验证生效，并已记录下来。",
          updatedAt: "2026-12-08T02:55:00.000Z",
        }),
      ],
      projects: [],
      claimedThreadKeys: new Set(),
      threadLastVisitedAtById: {},
      livePreviewByThreadKey: {
        "env-1:botvis:conv:conv-dns": "正在检查 Cloudflare DNS 记录",
      },
      t: zh,
    });

    expect(state.runningCount).toBe(1);
    expect(state.totalUnreadCount).toBe(0);
    expect(state.failedCount).toBe(0);
    expect(state.status).toBe("running");
    expect(state.labels?.badgeLabel).toBe(" 1");
    expect(state.labels?.runningHeader).toBe("处理中 (1)");
    expect(state.labels?.tooltip).toBe("Botvis: 1 个会话处理中");
    expect(state.runningItems).toEqual([
      {
        id: "running:bot:bot-domains:conv-dns",
        kind: "bot",
        title: "我的域名 / 帮我配置一个域名邮箱",
        preview: "正在检查 Cloudflare DNS 记录",
        botId: "bot-domains",
        conversationId: "conv-dns",
        environmentId: "env-1",
        threadId: "botvis:conv:conv-dns",
      },
    ]);
    expect(state.recentItems?.map((item) => item.preview)).toEqual([
      "已验证生效，并已记录下来。",
      "已完成 sitemap 与 robots.txt 巡检",
    ]);
    expect(state.labels?.recentHeader).toBe("最近回复 (2)");
  });

  it("counts newly completed live bot host threads as unread in tray state even before server roster updates", () => {
    const state = buildTrayUnreadState({
      bots: [
        makeBot({
          id: "bot-domains",
          name: "我的域名",
          running: 0,
          lastCompletedAt: null,
          lastReadAt: "2026-12-08T01:00:00.000Z",
          hasUnreadCompletion: false,
          lastMessagePreview: null,
        }),
      ],
      conversations: [{ id: "conv-dns", botId: "bot-domains", title: "帮我配置一个域名邮箱" }],
      localBotReadState: {},
      threads: [
        makeThread({
          id: "botvis:conv:conv-dns",
          projectId: "botvis-chat-project" as ProjectId,
          title: "帮我配置一个域名邮箱",
          latestMessageText: "域名邮箱已全部配置完成。",
          updatedAt: "2026-12-08T02:55:00.000Z",
          latestRun: {
            runId: "run-12",
            status: "completed",
            completedAt: "2026-12-08T02:55:00.000Z",
          } as unknown as EnvironmentThreadShell["latestRun"],
        }),
      ],
      projects: [],
      claimedThreadKeys: new Set(),
      threadLastVisitedAtById: {},
      t: zh,
    });

    expect(state.runningCount).toBe(0);
    expect(state.totalUnreadCount).toBe(1);
    expect(state.failedCount).toBe(0);
    expect(state.status).toBe("completed");
    expect(state.labels?.badgeLabel).toBe(" 1");
    expect(state.labels?.unreadHeader).toBe("未读消息 (1)");
    expect(state.items).toEqual([
      {
        id: "bot:bot-domains",
        kind: "bot",
        title: "我的域名",
        preview: "域名邮箱已全部配置完成。",
        botId: "bot-domains",
      },
    ]);
  });

  it("prioritizes failed status over running and completed and keeps badge label count-only", () => {
    const state = buildTrayUnreadState({
      bots: [
        makeBot({
          id: "bot-failed",
          name: "Deploy Bot",
          lastCompletedAt: null,
          lastReadAt: "2026-12-08T01:00:00.000Z",
          hasUnreadCompletion: false,
        }),
        makeBot({
          id: "bot-done",
          name: "Report Bot",
          lastCompletedAt: "2026-12-08T02:00:00.000Z",
          lastReadAt: "2026-12-08T01:00:00.000Z",
          hasUnreadCompletion: true,
          lastRunStatus: "completed",
          lastMessagePreview: "Daily report ready",
        }),
      ],
      conversations: [{ id: "conv-fail", botId: "bot-failed", title: "Prod rollout" }],
      localBotReadState: {},
      threads: [
        makeThread({
          id: "botvis:conv:conv-fail",
          projectId: "botvis-chat-project" as ProjectId,
          title: "Prod rollout",
          latestMessageText: "Deployment failed with exit code 1",
          updatedAt: "2026-12-08T02:55:00.000Z",
          latestRun: {
            runId: "run-fail",
            status: "failed",
            completedAt: "2026-12-08T02:55:00.000Z",
          } as unknown as EnvironmentThreadShell["latestRun"],
        }),
        makeThread({
          id: "thread-running",
          projectId: "proj-1" as ProjectId,
          title: "Long build",
          runtime: {
            status: "running",
            activeRunId: "run-live",
            providerInstanceId: "provider-1",
            providerName: null,
            lastError: null,
            updatedAt: "2026-12-08T02:56:00.000Z",
          } as unknown as EnvironmentThreadShell["runtime"],
          latestMessageText: "Building...",
        }),
      ],
      projects: [makeProject({ id: "proj-1", title: "botvis" })],
      claimedThreadKeys: new Set(),
      threadLastVisitedAtById: {},
      t: zh,
    });

    expect(state.failedCount).toBe(1);
    expect(state.runningCount).toBe(1);
    expect(state.totalUnreadCount).toBe(2);
    expect(state.status).toBe("failed");
    expect(state.labels?.badgeLabel).toBe(" 1");
    expect(state.labels?.tooltip).toBe("Botvis: 1 个会话失败 · 1 个会话处理中 · 2 条未读");
  });

  it("resolves the owning project ref when a tray thread item belongs to a project", () => {
    const threads = [
      makeThread({
        id: "thread-1",
        projectId: "proj-1" as ProjectId,
        title: "UI redesign",
      }),
      makeThread({
        id: "thread-orphan",
        projectId: "proj-missing" as ProjectId,
        title: "Orphan thread",
      }),
    ];
    const projects = [makeProject({ id: "proj-1", title: "project-asset-hub" })];

    expect(
      resolveTrayThreadProjectRef(
        { kind: "thread", environmentId: "env-1", threadId: "thread-1" },
        threads,
        projects,
      ),
    ).toEqual({
      environmentId: "env-1",
      projectId: "proj-1",
    });

    expect(
      resolveTrayThreadProjectRef(
        { kind: "thread", environmentId: "env-1", threadId: "thread-orphan" },
        threads,
        projects,
      ),
    ).toBeNull();

    expect(
      resolveTrayThreadProjectRef(
        { kind: "bot", environmentId: "env-1", threadId: "thread-1" },
        threads,
        projects,
      ),
    ).toBeNull();
  });

  it("splits pendingApproval, running, and unread counts across bots, projects, and tasks", () => {
    const counts = buildSidebarCategoryBadgeCounts({
      bots: [
        makeBot({
          id: "bot-approval",
          name: "Approval Bot",
          approvals: 1,
          running: 1,
          lastCompletedAt: "2026-12-08T02:00:00.000Z",
          lastReadAt: "2026-12-08T01:00:00.000Z",
        }),
        makeBot({
          id: "bot-running",
          name: "Running Bot",
          running: 2,
        }),
        makeBot({
          id: "bot-unread",
          name: "Unread Bot",
          lastCompletedAt: "2026-12-08T02:05:00.000Z",
          lastReadAt: "2026-12-08T01:00:00.000Z",
        }),
      ],
      localBotReadState: {},
      threads: [
        makeThread({
          id: "thread-proj-approval",
          title: "Needs approval",
          hasPendingApprovals: true,
          runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
        }),
        makeThread({
          id: "thread-proj-running",
          title: "Running work",
          runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
          latestRun: null,
        }),
        makeThread({
          id: "thread-proj-unread",
          title: "Fix badge layout",
          latestMessageText: "Done",
        }),
      ],
      projects: [makeProject({ id: "proj-1", title: "botvis" })],
      claimedThreadKeys: new Set(),
      threadLastVisitedAtById: {},
      taskCounts: { pendingApproval: 1, running: 2, unread: 4 },
    });

    expect(counts).toEqual({
      bots: { pendingApproval: 1, running: 2, unread: 1 },
      projects: { pendingApproval: 1, running: 1, unread: 1 },
      tasks: { pendingApproval: 1, running: 2, unread: 4 },
    });
  });
});

describe("buildTrayStructuralSignature", () => {
  it("ignores preview-only churn while detecting status, count, and item structural changes", () => {
    const base = {
      status: "running" as const,
      totalUnreadCount: 0,
      runningCount: 1,
      failedCount: 0,
      items: [],
      runningItems: [
        {
          id: "running:bot:b1:c1",
          kind: "bot" as const,
          title: "Planner / Audit",
          preview: "Step 1: reading files",
          botId: "b1",
          conversationId: "c1",
        },
      ],
      recentItems: [],
    };

    const previewUpdated = {
      ...base,
      runningItems: [
        {
          ...base.runningItems[0]!,
          preview: "Step 2: checking tests",
        },
      ],
    };
    expect(buildTrayStructuralSignature(previewUpdated)).toBe(buildTrayStructuralSignature(base));

    const completed = {
      ...base,
      status: "completed" as const,
      runningCount: 0,
      totalUnreadCount: 1,
      runningItems: [],
      items: [
        {
          id: "bot:b1:c1",
          kind: "bot" as const,
          title: "Planner / Audit",
          preview: "Done",
          botId: "b1",
          conversationId: "c1",
        },
      ],
    };
    expect(buildTrayStructuralSignature(completed)).not.toBe(buildTrayStructuralSignature(base));
  });
});
