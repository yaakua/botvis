import type {
  EnvironmentThreadShell,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_BOT_ID,
  EMPTY_BOT_SIDEBAR_LAYOUT,
  collectSilentScheduleConversationIds,
  createBotGroup,
  deleteBotGroup,
  extractLatestThreadMessagePreview,
  extractLiveTurnProgressPreview,
  findCachedHostThreadForConversation,
  formatBotPreviewText,
  isBotCompletionUnread,
  mergeBotsWithLiveThreads,
  moveBotToGroup,
  normalizeBotSidebarLayout,
  partitionBotsForSidebar,
  renameBotGroup,
  resolveBotLiveConversationContext,
  resolveBotRowPreview,
  resolveBotRowStatus,
  resolveMarkReadTimestamp,
  selectPreferredBotConversation,
  toggleBotGroupCollapsed,
} from "./botsList.logic";
import type { BotRosterItem } from "./types";

function makeBot(overrides: Partial<BotRosterItem> = {}): BotRosterItem {
  return {
    id: "bot-1",
    name: "Research Bot",
    enabled: true,
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 0,
    lastRunStatus: null,
    lastCompletedAt: "2026-04-01T10:00:00.000Z",
    lastReadAt: null,
    hasUnreadCompletion: false,
    ...overrides,
  };
}

describe("isBotCompletionUnread", () => {
  it("returns false when PC already marked read even if legacy bot.unread inbox count is positive", () => {
    const bot = makeBot({
      unread: 5,
      lastCompletedAt: "2026-04-01T10:00:00.000Z",
      lastReadAt: "2026-04-01T10:05:00.000Z",
      hasUnreadCompletion: false,
    });
    expect(isBotCompletionUnread(bot)).toBe(false);
  });

  it("returns true when server reports hasUnreadCompletion: true", () => {
    const bot = makeBot({
      unread: 0,
      lastCompletedAt: "2026-04-01T10:00:00.000Z",
      lastReadAt: "2026-04-01T09:00:00.000Z",
      hasUnreadCompletion: true,
    });
    expect(isBotCompletionUnread(bot)).toBe(true);
  });

  it("falls back to comparing lastCompletedAt vs lastReadAt when hasUnreadCompletion is omitted", () => {
    const unreadBot = makeBot({
      hasUnreadCompletion: undefined,
      lastCompletedAt: "2026-04-01T10:00:00.000Z",
      lastReadAt: "2026-04-01T09:59:59.000Z",
    });
    const readBot = makeBot({
      hasUnreadCompletion: undefined,
      lastCompletedAt: "2026-04-01T10:00:00.000Z",
      lastReadAt: "2026-04-01T10:00:00.000Z",
    });
    expect(isBotCompletionUnread(unreadBot)).toBe(true);
    expect(isBotCompletionUnread(readBot)).toBe(false);
  });

  it("returns false while bot is running or waiting, or has no lastCompletedAt", () => {
    expect(isBotCompletionUnread(makeBot({ running: 1, hasUnreadCompletion: true }))).toBe(false);
    expect(isBotCompletionUnread(makeBot({ waiting: 1, hasUnreadCompletion: true }))).toBe(false);
    expect(
      isBotCompletionUnread(makeBot({ lastCompletedAt: null, hasUnreadCompletion: true })),
    ).toBe(false);
  });

  it("honors local optimistic read and unread overrides", () => {
    const unreadBot = makeBot({
      lastCompletedAt: "2026-04-01T10:00:00.000Z",
      lastReadAt: "2026-04-01T09:00:00.000Z",
      hasUnreadCompletion: true,
    });
    expect(
      isBotCompletionUnread(unreadBot, {
        mode: "read",
        readAt: "2026-04-01T10:00:00.000Z",
      }),
    ).toBe(false);

    // Newer completion after local read override becomes unread again
    const newerCompletionBot = makeBot({
      lastCompletedAt: "2026-04-01T10:05:00.000Z",
      lastReadAt: "2026-04-01T09:00:00.000Z",
      hasUnreadCompletion: true,
    });
    expect(
      isBotCompletionUnread(newerCompletionBot, {
        mode: "read",
        readAt: "2026-04-01T10:00:00.000Z",
      }),
    ).toBe(true);

    // Local mark-as-unread override applies to the matching completion
    const readBot = makeBot({
      lastCompletedAt: "2026-04-01T10:00:00.000Z",
      lastReadAt: "2026-04-01T10:05:00.000Z",
      hasUnreadCompletion: false,
    });
    expect(
      isBotCompletionUnread(readBot, {
        mode: "unread",
        targetCompletedAt: "2026-04-01T10:00:00.000Z",
      }),
    ).toBe(true);
    // Stale unread override for an older completion does not force unread
    expect(
      isBotCompletionUnread(readBot, {
        mode: "unread",
        targetCompletedAt: "2026-04-01T08:00:00.000Z",
      }),
    ).toBe(false);
  });
});

describe("resolveMarkReadTimestamp", () => {
  it("preserves a future lastCompletedAt so clock skew never leaves a bot unread", () => {
    const futureIso = "2099-01-01T00:00:00.000Z";
    expect(resolveMarkReadTimestamp(futureIso)).toBe(futureIso);
  });

  it("returns a valid ISO timestamp when lastCompletedAt is missing or in the past", () => {
    const pastIso = "2020-01-01T00:00:00.000Z";
    const resolved = resolveMarkReadTimestamp(pastIso);
    expect(Number.isNaN(Date.parse(resolved))).toBe(false);
    expect(Date.parse(resolved)).toBeGreaterThan(Date.parse(pastIso));
  });
});

describe("resolveBotRowStatus", () => {
  it("follows attention > running > waiting > unread > idle precedence matching PC", () => {
    const busyBot = makeBot({
      running: 1,
      waiting: 2,
      approvals: 1,
      needsAction: 2,
      hasUnreadCompletion: true,
    });
    expect(resolveBotRowStatus(busyBot, { running: 2 }, true)).toEqual({
      kind: "attention",
      count: 3,
      characterState: "attention",
    });

    expect(
      resolveBotRowStatus(
        makeBot({ running: 1, waiting: 2, hasUnreadCompletion: true }),
        { running: 2 },
        true,
      ),
    ).toEqual({
      kind: "running",
      count: 2,
      characterState: "working",
    });

    expect(
      resolveBotRowStatus(makeBot({ waiting: 1, hasUnreadCompletion: true }), { waiting: 3 }, true),
    ).toEqual({
      kind: "waiting",
      count: 3,
      characterState: "waiting",
    });

    expect(
      resolveBotRowStatus(makeBot({ hasUnreadCompletion: true }), { unread: 2 }, true),
    ).toEqual({
      kind: "unread",
      count: 2,
      characterState: "idle",
    });

    expect(resolveBotRowStatus(makeBot({ hasUnreadCompletion: false }), undefined, false)).toEqual({
      kind: "idle",
      count: 0,
      characterState: "idle",
    });
  });

  it("uses live thread counts even when server snapshot counts are still zero", () => {
    const idleServerBot = makeBot({ running: 0, waiting: 0, hasUnreadCompletion: true });
    expect(resolveBotRowStatus(idleServerBot, { running: 1 }, true)).toEqual({
      kind: "running",
      count: 1,
      characterState: "working",
    });
    expect(resolveBotRowStatus(idleServerBot, { waiting: 1 }, true)).toEqual({
      kind: "waiting",
      count: 1,
      characterState: "waiting",
    });
  });
});

function makeBotThread(
  overrides: Omit<Partial<EnvironmentThreadShell>, "id"> & {
    id: string;
    title: string;
    latestMessageText?: string | null;
    latestMessageRole?: "user" | "assistant";
  },
): EnvironmentThreadShell {
  const { latestMessageText, latestMessageRole, id: rawId, title, ...rest } = overrides;
  return {
    environmentId: (rest.environmentId ?? "env-1") as EnvironmentId,
    id: rawId as ThreadId,
    projectId: (rest.projectId ?? "botvis-chat-project") as ProjectId,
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
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 1,
    visibleItemCount: 1,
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
    lastVisitedAt: null,
    deletedAt: null,
    source: {
      latestVisibleMessage:
        latestMessageText === undefined || latestMessageText === null
          ? null
          : {
              id: "msg-1",
              role: latestMessageRole ?? "assistant",
              text: latestMessageText,
              updatedAt: DateTime.makeUnsafe(rest.updatedAt ?? "2026-12-08T01:05:00.000Z"),
            },
    } as unknown as EnvironmentThreadShell["source"],
    ...rest,
  };
}

describe("live Bot preview resolution", () => {
  const t = (_en: string, zh: string) => zh;

  it("strips markdown syntax from preview text", () => {
    expect(formatBotPreviewText("## **检查完成**\n- 所有站点 `200 OK`")).toBe(
      "检查完成 所有站点 200 OK",
    );
    expect(formatBotPreviewText("   ")).toBeNull();
    expect(
      formatBotPreviewText('平台：抖音 <botvis_form_submission> { "formId": "video", "fields"…'),
    ).toBe("平台：抖音");
  });

  it("extracts live turn progress from streaming assistant text or latest turn item", () => {
    const turnItems = [
      { type: "user_message", runId: "run-1", text: "检查一下" },
      { type: "command_execution", runId: "run-1", command: "vp test run botsList.logic.test.ts" },
    ] as unknown as ReadonlyArray<ThreadStructureTurnItem>;

    expect(
      extractLiveTurnProgressPreview({
        turnItems,
        messages: [],
        activeRunId: "run-1",
      }),
    ).toBe("vp test run botsList.logic.test.ts");

    expect(
      extractLiveTurnProgressPreview({
        turnItems,
        messages: [{ role: "assistant", runId: "run-1", text: "正在对比 PC 端与移动端状态逻辑" }],
        activeRunId: "run-1",
      }),
    ).toBe("正在对比 PC 端与移动端状态逻辑");
  });

  it("prefers live running turn progress over stale server preview and bot description", () => {
    const bots = [
      makeBot({
        id: "bot-default",
        name: "Botvis",
        description: "跨项目自演进个人总控 Bot，记忆全局上下文",
        running: 0,
        lastMessagePreview: "旧的历史回复",
        lastMessageAt: "2026-12-08T01:00:00.000Z",
      }),
    ];
    const conversations = [{ id: "conv-1", botId: "bot-default", title: "排查移动端列表状态" }];
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-1",
        title: "排查移动端列表状态",
        updatedAt: "2026-12-08T02:05:00.000Z",
        runtime: {
          status: "running",
          activeRunId: "run-9" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
          activityStartedAt: "2026-12-08T02:00:00.000Z",
          providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-12-08T02:05:00.000Z",
        },
      }),
    ];

    const merged = mergeBotsWithLiveThreads({
      bots,
      conversations,
      threads,
      environmentId: "env-1" as EnvironmentId,
      livePreviewByThreadKey: {
        "env-1:botvis:conv:conv-1": "正在分析 BotsTabScreen 实时状态同步",
      },
    });

    expect(merged[0]?.running).toBe(1);
    expect(merged[0]?.lastMessagePreview).toBe("正在分析 BotsTabScreen 实时状态同步");
  });

  it("keeps server lastMessagePreview while running when no local live turn preview is loaded (does not overwrite with thread title)", () => {
    const bots = [
      makeBot({
        id: "bot-rd",
        name: "产品研发",
        description: "产品研发",
        running: 1,
        lastMessagePreview: "正在执行构建并检查移动端同步逻辑",
        lastMessageAt: "2026-12-08T02:04:00.000Z",
      }),
    ];
    const conversations = [
      { id: "conv-rd", botId: "bot-rd", title: "@know-me-quiz-xhs 将这个做成一个小红书工具" },
    ];
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-rd",
        title: "@know-me-quiz-xhs 将这个做成一个小红书工具",
        updatedAt: "2026-12-08T02:05:00.000Z",
        runtime: {
          status: "running",
          activeRunId: "run-12" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
          activityStartedAt: "2026-12-08T02:00:00.000Z",
          providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-12-08T02:05:00.000Z",
        },
      }),
    ];

    const merged = mergeBotsWithLiveThreads({
      bots,
      conversations,
      threads,
      environmentId: "env-1" as EnvironmentId,
    });

    expect(merged[0]?.running).toBe(1);
    expect(merged[0]?.lastMessagePreview).toBe("正在执行构建并检查移动端同步逻辑");
  });

  it("replaces stale idle server preview with running conversation info when a bot starts a new turn", () => {
    const bots = [
      makeBot({
        id: "bot-rd",
        name: "产品研发",
        running: 0,
        lastMessagePreview: "昨天的旧汇报已完成",
        lastMessageAt: "2026-12-07T02:00:00.000Z",
      }),
    ];
    const conversations = [{ id: "conv-new", botId: "bot-rd", title: "排查移动端侧栏 Bot 状态" }];
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-new",
        title: "排查移动端侧栏 Bot 状态",
        updatedAt: "2026-12-08T02:05:00.000Z",
        runtime: {
          status: "running",
          activeRunId: "run-15" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
          activityStartedAt: "2026-12-08T02:04:00.000Z",
          providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-12-08T02:05:00.000Z",
        },
        source: {
          latestVisibleMessage: {
            id: "msg-user-1",
            role: "user",
            text: "请帮我实时展示该 Bot 最近的会话信息",
            updatedAt: DateTime.makeUnsafe("2026-12-08T02:04:30.000Z"),
          },
        } as EnvironmentThreadShell["source"],
      }),
    ];

    const withFreshUserMsg = mergeBotsWithLiveThreads({
      bots,
      conversations,
      threads,
      environmentId: "env-1" as EnvironmentId,
    });
    expect(withFreshUserMsg[0]?.running).toBe(1);
    expect(withFreshUserMsg[0]?.lastMessagePreview).toBe("请帮我实时展示该 Bot 最近的会话信息");

    const withoutMsg = mergeBotsWithLiveThreads({
      bots,
      conversations,
      threads: [
        makeBotThread({
          ...threads[0]!,
          source: { latestVisibleMessage: null } as EnvironmentThreadShell["source"],
        }),
      ],
      environmentId: "env-1" as EnvironmentId,
    });
    expect(withoutMsg[0]?.running).toBe(1);
    expect(withoutMsg[0]?.lastMessagePreview).toBe("排查移动端侧栏 Bot 状态");
  });

  it("preserves server running count when an unmapped newly-created bot thread is running in shells", () => {
    const bots = [
      makeBot({
        id: "bot-rd",
        name: "产品研发",
        running: 1,
        lastMessagePreview: "正在执行构建任务",
        lastMessageAt: "2026-12-08T02:05:00.000Z",
      }),
    ];
    const conversations = [{ id: "conv-old", botId: "bot-rd", title: "历史对话" }];
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-old",
        title: "历史对话",
        updatedAt: "2026-12-07T02:00:00.000Z",
      }),
      makeBotThread({
        id: "botvis:conv:conv-brand-new",
        title: "新发起的对话",
        updatedAt: "2026-12-08T02:05:00.000Z",
        runtime: {
          status: "running",
          activeRunId: "run-new" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
          activityStartedAt: "2026-12-08T02:04:00.000Z",
          providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-12-08T02:05:00.000Z",
        },
      }),
    ];

    const merged = mergeBotsWithLiveThreads({
      bots,
      conversations,
      threads,
      environmentId: "env-1" as EnvironmentId,
    });
    expect(merged[0]?.running).toBe(1);
    expect(merged[0]?.lastMessagePreview).toBe("正在执行构建任务");
  });

  it("resolves active conversation title, running threads order, current bot, and unmapped active threads", () => {
    const envId = "env-1" as EnvironmentId;
    const bots = [
      makeBot({ id: "bot-a", name: "产品研发" }),
      makeBot({ id: "bot-b", name: "内容运营" }),
    ];
    const conversations = [
      { id: "conv-a-old", botId: "bot-a", title: "历史闲聊" },
      { id: "conv-a-run", botId: "bot-a", title: "修复移动端侧栏状态" },
      { id: "conv-b-run", botId: "bot-b", title: "小红书选题策划" },
    ];
    const runningRuntime = {
      status: "running" as const,
      activeRunId: "run-1" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
      activityStartedAt: "2026-12-08T02:00:00.000Z",
      providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
      providerName: "Antigravity",
      lastError: null,
      updatedAt: "2026-12-08T02:05:00.000Z",
    };
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-a-old",
        title: "历史闲聊",
        updatedAt: "2026-12-08T02:06:00.000Z",
      }),
      makeBotThread({
        id: "botvis:conv:conv-a-run",
        title: "New Conversation",
        updatedAt: "2026-12-08T02:04:00.000Z",
        runtime: runningRuntime,
      }),
      makeBotThread({
        id: "botvis:conv:conv-b-run",
        title: "小红书选题策划",
        updatedAt: "2026-12-08T02:07:00.000Z",
        runtime: { ...runningRuntime, updatedAt: "2026-12-08T02:07:00.000Z" },
      }),
      makeBotThread({
        id: "botvis:conv:conv-unmapped",
        title: "刚创建的新会话",
        updatedAt: "2026-12-08T02:08:00.000Z",
        runtime: runningRuntime,
      }),
    ];

    const ctx = resolveBotLiveConversationContext({
      bots,
      conversations,
      threads,
      environmentId: envId,
      currentThreadId: "botvis:conv:conv-a-run",
    });

    // Running conversation title wins over newer idle conversation title and falls back to conversation.title when thread.title is generic.
    expect(ctx.activeConversationTitleByBotId.get("bot-a")).toBe("修复移动端侧栏状态");
    expect(ctx.activeConversationTitleByBotId.get("bot-b")).toBe("小红书选题策划");
    expect(ctx.currentThreadBotId).toBe("bot-a");
    expect(ctx.hasUnmappedActiveBotThread).toBe(true);
    // Current thread is prioritized first for live projection subscription.
    expect(ctx.runningBotThreads.map((item) => String(item.id))).toEqual([
      "botvis:conv:conv-a-run",
      "botvis:conv:conv-b-run",
    ]);
  });

  it("does not overwrite newer server lastMessagePreview with stale cached mobile thread messages", () => {
    const bots = [
      makeBot({
        id: "bot-seo",
        name: "关键词和网站分析助手",
        description: "关键词调研",
        running: 0,
        lastMessagePreview: "已完成最新关键词分析报告",
        lastMessageAt: "2026-12-08T02:05:00.000Z",
      }),
    ];
    const conversations = [{ id: "conv-seo", botId: "bot-seo", title: "关键词分析" }];
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-seo",
        title: "关键词分析",
        updatedAt: "2026-12-08T02:06:00.000Z",
      }),
    ];

    const merged = mergeBotsWithLiveThreads({
      bots,
      conversations,
      threads,
      environmentId: "env-1" as EnvironmentId,
      cachedMessagePreviewByThreadKey: {
        "env-1:botvis:conv:conv-seo": {
          text: "1天前的旧消息",
          updatedAt: "2026-12-07T02:00:00.000Z",
        },
      },
    });

    expect(merged[0]?.lastMessagePreview).toBe("已完成最新关键词分析报告");
  });

  it("ignores subagent and sideChat threads and falls back to cached thread messages when shell latestVisibleMessage is null", () => {
    const bots = [
      makeBot({
        id: "bot-rd",
        name: "产品研发",
        description: "产品研发",
        lastMessagePreview: null,
        lastMessageAt: "2026-12-08T01:00:00.000Z",
      }),
    ];
    const conversations = [{ id: "conv-rd", botId: "bot-rd", title: "移动端优化" }];
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-rd",
        title: "移动端优化",
        updatedAt: "2026-12-08T03:00:00.000Z",
      }),
      makeBotThread({
        id: "botvis:conv:conv-rd:sub",
        title: "子代理",
        updatedAt: "2026-12-08T04:00:00.000Z",
        lineage: {
          kind: "child",
          relationshipToParent: "subagent",
          parentThreadId: "botvis:conv:conv-rd",
        } as unknown as EnvironmentThreadShell["lineage"],
        runtime: {
          status: "running",
          activeRunId: "run-sub" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
          activityStartedAt: "2026-12-08T04:00:00.000Z",
          providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-12-08T04:00:00.000Z",
        },
      }),
    ];

    const cachedPreview = extractLatestThreadMessagePreview([
      { role: "user", text: "帮我看下移动端 Bot 列表" },
      { role: "assistant", text: "已完成根因排查，准备提交修复。" },
    ]);
    const merged = mergeBotsWithLiveThreads({
      bots,
      conversations,
      threads,
      environmentId: "env-1" as EnvironmentId,
      cachedMessagePreviewByThreadKey: {
        "env-1:botvis:conv:conv-rd": cachedPreview,
      },
    });

    expect(merged[0]?.running).toBe(0);
    expect(merged[0]?.lastMessagePreview).toBe("已完成根因排查，准备提交修复。");
  });

  it("clears stale server running count when live threads settle and maps blockedOnThreadWait to waiting", () => {
    const bots = [
      makeBot({
        id: "bot-finished",
        name: "Finished Bot",
        running: 1,
        lastCompletedAt: "2026-12-08T01:00:00.000Z",
        lastReadAt: "2026-12-08T01:05:00.000Z",
        hasUnreadCompletion: false,
      }),
      makeBot({
        id: "bot-blocked",
        name: "Blocked Bot",
        running: 1,
        waiting: 0,
      }),
    ];
    const conversations = [
      { id: "conv-fin", botId: "bot-finished", title: "Done" },
      { id: "conv-blk", botId: "bot-blocked", title: "Waiting" },
    ];
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-fin",
        title: "Done",
        updatedAt: "2026-12-08T02:00:00.000Z",
        latestRun: {
          status: "completed",
          completedAt: "2026-12-08T02:00:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      makeBotThread({
        id: "botvis:conv:conv-blk",
        title: "Waiting",
        updatedAt: "2026-12-08T02:00:00.000Z",
        blockedOnThreadWait: true,
        runtime: {
          status: "running",
          activeRunId: "run-blk" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
          activityStartedAt: "2026-12-08T01:55:00.000Z",
          providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-12-08T02:00:00.000Z",
        },
      }),
    ];

    const merged = mergeBotsWithLiveThreads({
      bots,
      conversations,
      threads,
      environmentId: "env-1" as EnvironmentId,
    });

    expect(merged[0]?.running).toBe(0);
    expect(merged[0]?.hasUnreadCompletion).toBe(true);
    expect(merged[1]?.running).toBe(0);
    expect(merged[1]?.waiting).toBe(1);
  });

  it("shows running status label instead of bot description when running with no preview text", () => {
    const bot = makeBot({
      id: "bot-default",
      name: "Botvis",
      description: "跨项目自演进个人总控 Bot，记忆全局上下文",
      running: 1,
      lastMessagePreview: null,
    });
    const rowStatus = resolveBotRowStatus(bot, { running: 1 }, false);

    expect(
      resolveBotRowPreview({
        bot,
        rowStatus,
        runningCount: 1,
        waitingCount: 0,
        latestConversationTitle: "New Conversation",
        t,
      }),
    ).toBe("会话处理中");
  });

  it("falls back to meaningful conversation title before bot description when idle without message preview", () => {
    const bot = makeBot({
      id: "bot-seo",
      name: "关键词和网站分析助手",
      description: "关键词调研、新词挖掘与竞品/市场分析",
      lastMessagePreview: null,
    });
    const rowStatus = resolveBotRowStatus(bot, undefined, false);

    expect(
      resolveBotRowPreview({
        bot,
        rowStatus,
        runningCount: 0,
        waitingCount: 0,
        latestConversationTitle: "分析本周英文工具词增长趋势",
        t,
      }),
    ).toBe("分析本周英文工具词增长趋势");

    expect(
      resolveBotRowPreview({
        bot,
        rowStatus,
        runningCount: 0,
        waitingCount: 0,
        latestConversationTitle: "New Conversation",
        t,
      }),
    ).toBe("关键词调研、新词挖掘与竞品/市场分析");

    expect(
      resolveBotRowPreview({
        bot,
        rowStatus,
        runningCount: 0,
        waitingCount: 0,
        latestConversationTitle: "Thread botvis:conv:conv_94456dbd-26a2-4f15-93da-f629",
        t,
      }),
    ).toBe("关键词调研、新词挖掘与竞品/市场分析");
  });

  it("partitions pinned bots, 2-level directory groups, and ungrouped bots matching PC", () => {
    const entries = [
      { bot: makeBot({ id: DEFAULT_BOT_ID, name: "Botvis", createdAt: "2026-12-01T00:00:00Z" }) },
      { bot: makeBot({ id: "bot-pin", name: "Pinned Helper", createdAt: "2026-12-02T00:00:00Z" }) },
      { bot: makeBot({ id: "bot-g1", name: "Level 1 Bot", createdAt: "2026-12-03T00:00:00Z" }) },
      { bot: makeBot({ id: "bot-g2", name: "Level 2 Bot", createdAt: "2026-12-04T00:00:00Z" }) },
      {
        bot: makeBot({ id: "bot-free", name: "Ungrouped Bot", createdAt: "2026-12-05T00:00:00Z" }),
      },
    ];

    let layout = createBotGroup(EMPTY_BOT_SIDEBAR_LAYOUT, { id: "g1", name: "Work" });
    layout = createBotGroup(layout, { id: "g2", name: "Frontend", parentId: "g1" });
    layout = createBotGroup(layout, { id: "g3", name: "TooDeep", parentId: "g2" });
    layout = moveBotToGroup(layout, "bot-g1", "g1");
    layout = moveBotToGroup(layout, "bot-g2", "g2");
    layout = renameBotGroup(layout, "g2", "Mobile UI");

    const preferences = {
      pinnedBotIds: ["bot-pin"],
      layout,
      updatedAt: "2026-12-10T00:00:00Z",
    };
    const flat = partitionBotsForSidebar(entries, preferences, false);
    expect(flat.level1Groups).toEqual([]);
    expect(flat.ungroupedEntries.map((e) => e.bot.id).sort()).toEqual([
      "bot-free",
      "bot-g1",
      "bot-g2",
    ]);
    const partitioned = partitionBotsForSidebar(entries, preferences);

    expect(partitioned.pinnedEntries.map((e) => e.bot.id)).toEqual([DEFAULT_BOT_ID, "bot-pin"]);
    expect(partitioned.level1Groups.map((g) => g.id)).toEqual(["g1"]);
    expect(partitioned.childGroupsByParent.get("g1")?.map((g) => g.name)).toEqual(["Mobile UI"]);
    expect(partitioned.botsByGroupId.get("g1")?.map((e) => e.bot.id)).toEqual(["bot-g1"]);
    expect(partitioned.botsByGroupId.get("g2")?.map((e) => e.bot.id)).toEqual(["bot-g2"]);
    expect(partitioned.ungroupedEntries.map((e) => e.bot.id)).toEqual(["bot-free"]);

    const collapsed = toggleBotGroupCollapsed(layout, "g1");
    expect(collapsed.groups.find((g) => g.id === "g1")?.collapsed).toBe(true);

    const afterDeleteChild = deleteBotGroup(layout, "g2");
    expect(afterDeleteChild.botGroupById["bot-g2"]).toBe("g1");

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
});

describe("selectPreferredBotConversation & findCachedHostThreadForConversation", () => {
  const envId = "env-1" as EnvironmentId;

  it("opens the latest reply even when its conversation record is older", () => {
    const createdAt = "2026-12-09T12:00:00.000Z";
    const old = { id: "old", createdAt, updatedAt: "2026-12-09T21:44:00.000Z" };
    const recent = { id: "recent", createdAt, updatedAt: createdAt };
    const replyAt = "2026-12-10T17:03:00.000Z";
    const oldThread = makeBotThread({
      id: "botvis:conv:old",
      title: "Old",
      updatedAt: old.updatedAt,
    });
    const recentThread = makeBotThread({
      id: "botvis:conv:recent:r2",
      title: "Recent",
      updatedAt: replyAt,
    });
    const select = (threads: EnvironmentThreadShell[]) =>
      selectPreferredBotConversation({
        environmentId: envId,
        conversations: [old, recent],
        threads,
      });

    expect(select([])?.conversation.id).toBe("old");
    expect(select([oldThread, recentThread])?.cachedThread?.id).toBe(recentThread.id);
    const completedRun = (completedAt: string) =>
      ({ status: "completed", completedAt }) as EnvironmentThreadShell["latestRun"];
    const touched = {
      ...oldThread,
      updatedAt: "2026-12-10T17:40:00.000Z",
      latestRun: completedRun(old.updatedAt),
    };
    const reply = makeBotThread({
      id: recentThread.id,
      title: "Recent",
      updatedAt: replyAt,
      latestMessageText: "Done",
    });
    expect(select([touched, reply])?.conversation.id).toBe("recent");

    const running = {
      ...oldThread,
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    };
    expect(select([running, reply])?.conversation.id).toBe("recent");
    const completed = { ...recentThread, latestRun: completedRun(replyAt) };
    expect(select([running, completed])?.conversation.id).toBe("recent");
  });

  it("prefers a conversation whose live host thread has pending approvals or user input over a newer idle conversation", () => {
    const convNew = {
      id: "conv-new",
      updatedAt: "2026-12-10T12:00:00.000Z",
      createdAt: "2026-12-10T11:00:00.000Z",
    };
    const convPending = {
      id: "conv-pending",
      updatedAt: "2026-12-10T10:00:00.000Z",
      createdAt: "2026-12-10T09:00:00.000Z",
    };

    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-new",
        title: "New",
        updatedAt: "2026-12-10T12:00:00.000Z",
      }),
      makeBotThread({
        id: "botvis:conv:conv-pending",
        title: "Pending",
        updatedAt: "2026-12-10T10:00:00.000Z",
        hasPendingUserInput: true,
      }),
    ];

    const selected = selectPreferredBotConversation({
      environmentId: envId,
      conversations: [convNew, convPending],
      threads,
    });

    expect(selected?.conversation.id).toBe("conv-pending");
    expect(selected?.cachedThread?.id).toBe("botvis:conv:conv-pending");
  });

  it("prefers a running conversation over a newer idle conversation when none need attention", () => {
    const convIdle = {
      id: "conv-idle",
      updatedAt: "2026-12-10T12:00:00.000Z",
      createdAt: "2026-12-10T11:00:00.000Z",
    };
    const convRunning = {
      id: "conv-running",
      updatedAt: "2026-12-10T11:00:00.000Z",
      createdAt: "2026-12-10T10:00:00.000Z",
    };

    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-idle",
        title: "Idle",
        updatedAt: "2026-12-10T12:00:00.000Z",
      }),
      makeBotThread({
        id: "botvis:conv:conv-running",
        title: "Running",
        updatedAt: "2026-12-10T11:00:00.000Z",
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
    ];

    const selected = selectPreferredBotConversation({
      environmentId: envId,
      conversations: [convIdle, convRunning],
      threads,
    });

    expect(selected?.conversation.id).toBe("conv-running");
    expect(selected?.cachedThread?.id).toBe("botvis:conv:conv-running");
  });

  it("matches reset-suffixed host threads and ignores archived or other-environment threads", () => {
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-1",
        title: "Conv 1",
        updatedAt: "2026-12-10T09:00:00.000Z",
      }),
      makeBotThread({
        id: "botvis:conv:conv-1:r2",
        title: "Conv 1 r2",
        updatedAt: "2026-12-10T12:00:00.000Z",
      }),
      makeBotThread({
        environmentId: "env-2" as EnvironmentId,
        id: "botvis:conv:conv-1:r3",
        title: "Conv 1 r3",
        updatedAt: "2026-12-10T13:00:00.000Z",
        hasPendingApprovals: true,
      }),
    ];

    const matched = findCachedHostThreadForConversation({
      environmentId: envId,
      conversationId: "conv-1",
      threads,
    });
    expect(matched?.id).toBe("botvis:conv:conv-1:r2");
  });

  it("matches forked Bot conversations whose host thread ID is a raw UUID", () => {
    const forkId = "41e15f43-db84-4e7c-833a-2a179e6ff8b2";
    const forkThread = makeBotThread({
      id: forkId,
      title: "Forked Bot thread",
      updatedAt: "2026-12-15T17:55:00.000Z",
      lineage: {
        relationshipToParent: "fork",
        parentThreadId: "botvis:conv:conv-root" as ThreadId,
        rootThreadId: "botvis:conv:conv-root" as ThreadId,
        sideChat: false,
      },
    });
    const matched = findCachedHostThreadForConversation({
      environmentId: envId,
      conversationId: forkId,
      threads: [forkThread],
    });
    expect(matched?.id).toBe(forkId);

    const selected = selectPreferredBotConversation({
      environmentId: envId,
      conversations: [
        {
          id: "conv-root",
          updatedAt: "2026-12-15T10:00:00.000Z",
          createdAt: "2026-12-15T09:00:00.000Z",
        },
        {
          id: forkId,
          updatedAt: "2026-12-15T17:00:00.000Z",
          createdAt: "2026-12-15T17:00:00.000Z",
        },
      ],
      threads: [forkThread],
    });
    expect(selected?.conversation.id).toBe(forkId);
    expect(selected?.cachedThread?.id).toBe(forkId);
  });

  it("suppresses silent scheduled threads in mergeBotsWithLiveThreads and selectPreferredBotConversation unless attention/failed", () => {
    const silentIds = collectSilentScheduleConversationIds({
      conversations: [
        { id: "conv_sched_task_prev_day", silent: true },
        { id: "conv_sched_task_unsilenced", silent: true },
      ],
      silentConversationIds: ["conv_sched_task_server_meta", "conv_sched_task_unsilenced"],
      occurrences: [
        { id: "occ-today", rootTaskId: "task_today", status: "completed", silent: true },
        { id: "occ-unsilenced", rootTaskId: "task_unsilenced", status: "completed", silent: false },
        { id: "occ-failed", rootTaskId: "task_failed", status: "failed", silent: true },
      ],
    });
    expect(silentIds.has("conv_sched_task_prev_day")).toBe(true);
    expect(silentIds.has("conv_sched_task_server_meta")).toBe(true);
    expect(silentIds.has("conv_sched_task_today")).toBe(true);
    expect(silentIds.has("conv_sched_task_unsilenced")).toBe(false);
    expect(silentIds.has("conv_sched_task_failed")).toBe(false);

    const bot = makeBot({
      id: "bot-ops",
      name: "服务器监控",
      lastCompletedAt: "2026-12-20T09:00:00.000Z",
      lastReadAt: "2026-12-20T10:00:00.000Z",
      hasUnreadCompletion: false,
      lastMessagePreview: "Normal status",
    });
    const mainConv = {
      id: "conv-main",
      botId: "bot-ops",
      title: "服务器监控",
      updatedAt: "2026-12-20T09:00:00.000Z",
      createdAt: "2026-12-19T09:00:00.000Z",
    };
    const silentConv = {
      id: "conv_sched_task_prev_day",
      botId: "bot-ops",
      title: "7台服务器巡检",
      silent: true,
      updatedAt: "2026-12-21T14:07:00.000Z",
      createdAt: "2026-12-21T14:05:00.000Z",
    };
    const silentThread = makeBotThread({
      id: "botvis:conv:conv_sched_task_prev_day",
      title: "7台服务器巡检",
      updatedAt: "2026-12-21T14:07:00.000Z",
      latestRun: {
        status: "completed",
        completedAt: "2026-12-21T14:07:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
      source: {
        latestVisibleMessage: {
          id: "msg-silent",
          role: "assistant",
          text: "[SILENT]",
          updatedAt: DateTime.makeUnsafe("2026-12-21T14:07:00.000Z"),
        },
      } as EnvironmentThreadShell["source"],
    });
    const mainThread = makeBotThread({
      id: "botvis:conv:conv-main",
      title: "服务器监控",
      updatedAt: "2026-12-20T09:00:00.000Z",
    });

    const merged = mergeBotsWithLiveThreads({
      bots: [bot],
      conversations: [mainConv, silentConv],
      threads: [mainThread, silentThread],
      environmentId: envId,
      silentConversationIds: silentIds,
    });
    expect(merged[0]?.hasUnreadCompletion).toBe(false);
    expect(merged[0]?.lastMessagePreview).toBe("Normal status");
    expect(merged[0]?.running).toBe(0);

    const selected = selectPreferredBotConversation({
      environmentId: envId,
      conversations: [silentConv, mainConv],
      threads: [silentThread, mainThread],
      silentConversationIds: silentIds,
    });
    expect(selected?.conversation.id).toBe("conv-main");

    // Pending approval on a silent scheduled thread must still surface.
    const approvalThread = makeBotThread({
      ...silentThread,
      hasPendingApprovals: true,
    });
    const mergedWithApproval = mergeBotsWithLiveThreads({
      bots: [bot],
      conversations: [mainConv, silentConv],
      threads: [mainThread, approvalThread],
      environmentId: envId,
      silentConversationIds: silentIds,
    });
    expect(mergedWithApproval[0]?.approvals).toBe(1);
    const selectedWithApproval = selectPreferredBotConversation({
      environmentId: envId,
      conversations: [silentConv, mainConv],
      threads: [approvalThread, mainThread],
      silentConversationIds: silentIds,
    });
    expect(selectedWithApproval?.conversation.id).toBe("conv_sched_task_prev_day");
  });
});
