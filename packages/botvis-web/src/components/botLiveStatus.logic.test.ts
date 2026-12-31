import { describe, expect, it } from "vite-plus/test";
import type {
  EnvironmentThreadShell,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";

import type { BotRosterItem } from "../api.ts";
import {
  extractLiveTurnProgressPreview,
  mergeBotsWithLiveThreads,
  resolveActiveConversationForBot,
  resolveConversationTabStatusMap,
} from "./botLiveStatus.logic.ts";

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
              updatedAt: "2026-12-08T01:05:00.000Z",
            },
    } as unknown as EnvironmentThreadShell["source"],
    ...rest,
  };
}

describe("botLiveStatus.logic", () => {
  it("merges live running host threads into bot roster even when server roster reports running=0", () => {
    const bots = [
      makeBot({
        id: "bot-domains",
        name: "我的域名",
        description: "域名资产、DNS、SSL 与邮件路由",
        running: 0,
        lastMessagePreview: null,
      }),
    ];
    const conversations = [
      { id: "conv-dns", botId: "bot-domains", title: "帮我把botvis.dev域名配置一下dns" },
    ];
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-dns",
        title: "帮我把botvis.dev域名配置一下dns",
        runtime: {
          status: "running",
          activeRunId: "run-9" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
          activityStartedAt: "2026-12-08T02:00:00.000Z",
          providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-12-08T02:01:11.000Z",
        },
        updatedAt: "2026-12-08T02:01:11.000Z",
      }),
    ];

    const merged = mergeBotsWithLiveThreads({
      bots,
      conversations,
      threads,
      livePreviewByThreadKey: {
        "env-1:botvis:conv:conv-dns":
          "Target domain zone is active with correct nameservers configured",
      },
    });

    expect(merged[0]?.running).toBe(1);
    expect(merged[0]?.lastMessagePreview).toBe(
      "Target domain zone is active with correct nameservers configured",
    );
    expect(merged[0]?.hasUnreadCompletion).toBe(false);
  });

  it("keeps server lastMessagePreview while running instead of overwriting it with thread title", () => {
    const bots = [
      makeBot({
        id: "bot-rd",
        name: "产品研发",
        running: 1,
        lastMessagePreview: "正在运行单元测试验证修复",
        lastMessageAt: "2026-12-08T02:01:00.000Z",
      }),
    ];
    const conversations = [{ id: "conv-rd", botId: "bot-rd", title: "用户的初始提问标题" }];
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-rd",
        title: "用户的初始提问标题",
        runtime: {
          status: "running",
          activeRunId: "run-9" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
          activityStartedAt: "2026-12-08T02:00:00.000Z",
          providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-12-08T02:01:11.000Z",
        },
        updatedAt: "2026-12-08T02:01:11.000Z",
      }),
    ];

    const merged = mergeBotsWithLiveThreads({
      bots,
      conversations,
      threads,
    });

    expect(merged[0]?.running).toBe(1);
    expect(merged[0]?.lastMessagePreview).toBe("正在运行单元测试验证修复");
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
    const conversations = [{ id: "conv-new", botId: "bot-rd", title: "排查侧栏 Bot 状态" }];
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-new",
        title: "排查侧栏 Bot 状态",
        latestMessageText: "请帮我实时展示该 Bot 最近的会话信息",
        latestMessageRole: "user",
        runtime: {
          status: "running",
          activeRunId: "run-15" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
          activityStartedAt: "2026-12-08T02:04:00.000Z",
          providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-12-08T02:05:00.000Z",
        },
        updatedAt: "2026-12-08T02:05:00.000Z",
      }),
    ];

    const withFreshUserMsg = mergeBotsWithLiveThreads({ bots, conversations, threads });
    expect(withFreshUserMsg[0]?.running).toBe(1);
    expect(withFreshUserMsg[0]?.lastMessagePreview).toBe("请帮我实时展示该 Bot 最近的会话信息");

    const withoutMsg = mergeBotsWithLiveThreads({
      bots,
      conversations,
      threads: [
        makeBotThread({
          id: "botvis:conv:conv-new",
          title: "排查侧栏 Bot 状态",
          runtime: threads[0]!.runtime,
          updatedAt: "2026-12-08T02:05:00.000Z",
        }),
      ],
    });
    expect(withoutMsg[0]?.running).toBe(1);
    expect(withoutMsg[0]?.lastMessagePreview).toBe("排查侧栏 Bot 状态");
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
        runtime: {
          status: "running",
          activeRunId: "run-new" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
          activityStartedAt: "2026-12-08T02:04:00.000Z",
          providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-12-08T02:05:00.000Z",
        },
        updatedAt: "2026-12-08T02:05:00.000Z",
      }),
    ];

    const merged = mergeBotsWithLiveThreads({ bots, conversations, threads });
    expect(merged[0]?.running).toBe(1);
    expect(merged[0]?.lastMessagePreview).toBe("正在执行构建任务");
  });

  it("marks bot unread and refreshes preview when a live host thread completes after lastReadAt", () => {
    const bots = [
      makeBot({
        id: "bot-domains",
        name: "我的域名",
        running: 0,
        lastCompletedAt: null,
        lastReadAt: "2026-12-08T01:00:00.000Z",
        hasUnreadCompletion: false,
        lastMessagePreview: "旧消息",
        lastMessageAt: "2026-12-08T00:50:00.000Z",
      }),
      makeBot({
        id: "bot-already-read",
        name: "已读助手",
        running: 0,
        lastCompletedAt: null,
        lastReadAt: "2026-12-08T03:00:00.000Z",
        hasUnreadCompletion: false,
      }),
    ];
    const conversations = [
      { id: "conv-dns", botId: "bot-domains", title: "配置 DNS" },
      { id: "conv-read", botId: "bot-already-read", title: "巡检" },
    ];
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-dns",
        title: "配置 DNS",
        latestMessageText: "DNS 记录已全部配置完成。",
        updatedAt: "2026-12-08T02:05:00.000Z",
        latestRun: {
          runId: "run-10",
          status: "completed",
          completedAt: "2026-12-08T02:05:00.000Z",
        } as unknown as EnvironmentThreadShell["latestRun"],
      }),
      makeBotThread({
        id: "botvis:conv:conv-read",
        title: "巡检",
        latestMessageText: "巡检完成。",
        updatedAt: "2026-12-08T02:00:00.000Z",
        latestRun: {
          runId: "run-11",
          status: "completed",
          completedAt: "2026-12-08T02:00:00.000Z",
        } as unknown as EnvironmentThreadShell["latestRun"],
      }),
    ];

    const merged = mergeBotsWithLiveThreads({ bots, conversations, threads });
    expect(merged[0]?.lastCompletedAt).toBe("2026-12-08T02:05:00.000Z");
    expect(merged[0]?.hasUnreadCompletion).toBe(true);
    expect(merged[0]?.lastMessagePreview).toBe("DNS 记录已全部配置完成。");
    expect(merged[1]?.lastCompletedAt).toBe("2026-12-08T02:00:00.000Z");
    expect(merged[1]?.hasUnreadCompletion).toBe(false);

    // Re-merging already-merged bots stays idempotent.
    const remerged = mergeBotsWithLiveThreads({ bots: merged, conversations, threads });
    expect(remerged[0]?.hasUnreadCompletion).toBe(true);
    expect(remerged[1]?.hasUnreadCompletion).toBe(false);
  });

  it("clears stale server running count when all live host threads for the bot are idle", () => {
    const bots = [
      makeBot({
        id: "bot-video",
        name: "视频制作",
        running: 1,
        waiting: 0,
        lastCompletedAt: "2026-12-16T09:00:00.000Z",
        lastReadAt: "2026-12-16T08:00:00.000Z",
        hasUnreadCompletion: false,
        lastMessagePreview: "处理中",
      }),
    ];
    const conversations = [
      { id: "conv-video-main", botId: "bot-video", title: "PAH 历史视频全量重做" },
    ];
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-video-main",
        title: "PAH 历史视频全量重做",
        latestMessageText: "已更新全局指令 allChats。",
        updatedAt: "2026-12-16T10:00:00.000Z",
        runtime: {
          status: "idle",
          activeRunId: null,
          activityStartedAt: null,
          providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-12-16T10:00:00.000Z",
        },
        latestRun: {
          runId: "run-done",
          status: "completed",
          completedAt: "2026-12-16T10:00:00.000Z",
        } as unknown as EnvironmentThreadShell["latestRun"],
      }),
    ];

    const merged = mergeBotsWithLiveThreads({ bots, conversations, threads });
    expect(merged[0]?.running).toBe(0);
    expect(merged[0]?.waiting).toBe(0);
    expect(merged[0]?.hasUnreadCompletion).toBe(true);
    expect(merged[0]?.lastMessagePreview).toBe("已更新全局指令 allChats。");
  });

  it("excludes scheduled child conversations (conv_sched_*) from daily Bot unread completion and preview", () => {
    const bots = [
      makeBot({
        id: "bot-monitor",
        name: "服务器监控",
        running: 0,
        waiting: 0,
        lastCompletedAt: "2026-12-16T08:00:00.000Z",
        lastReadAt: "2026-12-16T09:00:00.000Z",
        hasUnreadCompletion: false,
        lastMessagePreview: "常规对话总结",
      }),
    ];
    const conversations = [
      { id: "conv_sched_monitor-1", botId: "bot-monitor", title: "服务器巡检" },
    ];
    const threads = [
      makeBotThread({
        id: "botvis:conv:conv_sched_monitor-1",
        title: "服务器巡检",
        latestMessageText: "巡检完成，一切正常。",
        updatedAt: "2026-12-16T10:00:00.000Z",
        runtime: {
          status: "idle",
          activeRunId: null,
          activityStartedAt: null,
          providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-12-16T10:00:00.000Z",
        },
        latestRun: {
          runId: "run-sched-done",
          status: "completed",
          completedAt: "2026-12-16T10:00:00.000Z",
        } as unknown as EnvironmentThreadShell["latestRun"],
      }),
    ];

    const merged = mergeBotsWithLiveThreads({ bots, conversations, threads });
    expect(merged[0]?.hasUnreadCompletion).toBe(false);
    expect(merged[0]?.lastMessagePreview).toBe("常规对话总结");
  });

  it("extracts live progress from active turn items and streaming assistant text", () => {
    const turnItems = [
      {
        id: "ti-1",
        runId: "run-1",
        type: "reasoning",
        summary: "Checking Cloudflare zone records",
      },
      {
        id: "ti-2",
        runId: "run-1",
        type: "command_execution",
        command: "dig botvis.dev NS",
      },
    ] as unknown as ReadonlyArray<ThreadStructureTurnItem>;

    expect(
      extractLiveTurnProgressPreview({
        turnItems,
        activeRunId: "run-1",
      }),
    ).toBe("dig botvis.dev NS");

    const messages = [
      {
        id: "m-1",
        runId: "run-1",
        role: "assistant",
        text: "**DNS records** have been updated.",
      },
    ];

    expect(
      extractLiveTurnProgressPreview({
        turnItems,
        messages,
        activeRunId: "run-1",
      }),
    ).toBe("DNS records have been updated.");
  });

  it("resolves per-conversation tab statuses with attention > running > waiting > unread priority", () => {
    const baseRuntime = {
      activeRunId: "run-1" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
      activityStartedAt: "2026-12-08T02:00:00.000Z",
      providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
      providerName: "Antigravity",
      lastError: null,
      lastErrorClass: null,
      updatedAt: "2026-12-08T02:00:10.000Z",
    };

    const threads = [
      makeBotThread({
        id: "botvis:conv:conv-running",
        title: "Running tab",
        runtime: { ...baseRuntime, status: "running" },
      }),
      makeBotThread({
        id: "botvis:conv:conv-waiting",
        title: "Waiting tab",
        runtime: { ...baseRuntime, status: "queued" },
      }),
      makeBotThread({
        id: "botvis:conv:conv-blocked-wait",
        title: "Blocked wait tab",
        runtime: { ...baseRuntime, status: "running" },
        blockedOnThreadWait: true,
      }),
      makeBotThread({
        id: "botvis:conv:conv-attention",
        title: "Attention tab",
        runtime: { ...baseRuntime, status: "running" },
        hasPendingApprovals: true,
      }),
      makeBotThread({
        id: "botvis:conv:conv-unread-bg",
        title: "Unread background tab",
        lastVisitedAt: "2026-12-08T01:00:00.000Z",
        latestRun: {
          runId: "run-done" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
          status: "completed",
          completedAt: "2026-12-08T02:00:00.000Z",
        } as NonNullable<EnvironmentThreadShell["latestRun"]>,
      }),
      makeBotThread({
        id: "botvis:conv:conv-unread-local",
        title: "Unread via local watermark",
        lastVisitedAt: null,
        latestRun: {
          runId: "run-done-2" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
          status: "completed",
          completedAt: "2026-12-08T02:00:00.000Z",
        } as NonNullable<EnvironmentThreadShell["latestRun"]>,
      }),
      makeBotThread({
        id: "botvis:conv:conv-active-completed",
        title: "Active tab",
        lastVisitedAt: "2026-12-08T01:00:00.000Z",
        latestRun: {
          runId: "run-active" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
          status: "completed",
          completedAt: "2026-12-08T02:00:00.000Z",
        } as NonNullable<EnvironmentThreadShell["latestRun"]>,
      }),
      makeBotThread({
        id: "botvis:conv:conv-cancelled",
        title: "Cancelled tab",
        lastVisitedAt: "2026-12-08T01:00:00.000Z",
        latestRun: {
          runId: "run-cancel" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
          status: "cancelled",
          completedAt: "2026-12-08T02:00:00.000Z",
        } as NonNullable<EnvironmentThreadShell["latestRun"]>,
      }),
      makeBotThread({
        id: "botvis:conv:conv-archived",
        title: "Archived tab",
        archivedAt: "2026-12-08T02:01:00.000Z",
        runtime: { ...baseRuntime, status: "running" },
      }),
    ];

    const statusMap = resolveConversationTabStatusMap({
      threads,
      activeConversationId: "conv-active-completed",
      threadLastVisitedAtById: {
        "env-1:botvis:conv:conv-unread-local": "2026-12-08T01:30:00.000Z",
      },
    });

    expect(statusMap.get("conv-running")).toBe("running");
    expect(statusMap.get("conv-waiting")).toBe("waiting");
    expect(statusMap.get("conv-blocked-wait")).toBe("waiting");
    expect(statusMap.get("conv-attention")).toBe("attention");
    expect(statusMap.get("conv-unread-bg")).toBe("unread");
    expect(statusMap.get("conv-unread-local")).toBe("unread");
    expect(statusMap.get("conv-active-completed")).toBeUndefined();
    expect(statusMap.get("conv-cancelled")).toBeUndefined();
    expect(statusMap.get("conv-archived")).toBeUndefined();
  });

  it("resolves the highest-priority active conversation for a Bot while keeping an already active selection", () => {
    const baseRuntime = {
      activeRunId: "run-1" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
      activityStartedAt: "2026-12-08T02:00:00.000Z",
      providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
      providerName: "Antigravity",
      lastError: null,
      lastErrorClass: null,
      updatedAt: "2026-12-08T02:00:10.000Z",
    };
    const conversations = [
      { id: "conv-main", botId: "bot-1" },
      { id: "conv_sched_task-1", botId: "bot-1" },
      { id: "conv-secondary", botId: "bot-1" },
      { id: "conv-other", botId: "bot-2" },
    ];
    const runningSched = makeBotThread({
      id: "botvis:conv:conv_sched_task-1",
      title: "Scheduled run",
      updatedAt: "2026-12-08T02:00:00.000Z",
      runtime: { ...baseRuntime, status: "running" },
    });
    const runningSecondary = makeBotThread({
      id: "botvis:conv:conv-secondary",
      title: "Secondary tab",
      updatedAt: "2026-12-08T01:00:00.000Z",
      runtime: { ...baseRuntime, status: "running" },
    });
    const attentionSecondary = makeBotThread({
      id: "botvis:conv:conv-secondary",
      title: "Secondary tab",
      updatedAt: "2026-12-08T01:00:00.000Z",
      hasPendingApprovals: true,
    });
    const otherBotRunning = makeBotThread({
      id: "botvis:conv:conv-other",
      title: "Other bot tab",
      updatedAt: "2026-12-08T03:00:00.000Z",
      runtime: { ...baseRuntime, status: "running" },
    });

    // When currently viewing idle main tab, jumps straight to the running schedule child session.
    expect(
      resolveActiveConversationForBot({
        botId: "bot-1",
        conversations,
        threads: [runningSched, runningSecondary, otherBotRunning],
        currentConversationId: "conv-main",
      }),
    ).toBe("conv_sched_task-1");

    // When already watching one of multiple running tabs, keeps the current tab instead of jumping.
    expect(
      resolveActiveConversationForBot({
        botId: "bot-1",
        conversations,
        threads: [runningSched, runningSecondary],
        currentConversationId: "conv-secondary",
      }),
    ).toBe("conv-secondary");

    // Attention takes precedence over running even when already on a running tab.
    expect(
      resolveActiveConversationForBot({
        botId: "bot-1",
        conversations,
        threads: [runningSched, attentionSecondary],
        currentConversationId: "conv_sched_task-1",
      }),
    ).toBe("conv-secondary");

    // Returns null when the bot has no active threads.
    expect(
      resolveActiveConversationForBot({
        botId: "bot-1",
        conversations,
        threads: [otherBotRunning],
        currentConversationId: "conv-main",
      }),
    ).toBeNull();
  });

  it("prioritizes unread completed conversations ahead of running, ordered by earliest completedAt", () => {
    const baseRuntime = {
      activeRunId: "run-1" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
      activityStartedAt: "2026-12-08T02:00:00.000Z",
      providerInstanceId: "provider-1" as EnvironmentThreadShell["providerInstanceId"],
      providerName: "Antigravity",
      lastError: null,
      lastErrorClass: null,
      updatedAt: "2026-12-08T02:00:10.000Z",
    };
    const conversations = [
      { id: "conv-main", botId: "bot-1" },
      { id: "conv-done-early", botId: "bot-1" },
      { id: "conv-done-late", botId: "bot-1" },
      { id: "conv-running", botId: "bot-1" },
      { id: "conv-attention", botId: "bot-1" },
    ];
    const unreadEarly = makeBotThread({
      id: "botvis:conv:conv-done-early",
      title: "Earlier finished tab",
      lastVisitedAt: "2026-12-08T01:00:00.000Z",
      updatedAt: "2026-12-08T02:00:00.000Z",
      latestRun: {
        runId: "run-early" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
        status: "completed",
        completedAt: "2026-12-08T02:00:00.000Z",
      } as NonNullable<EnvironmentThreadShell["latestRun"]>,
    });
    const unreadLate = makeBotThread({
      id: "botvis:conv:conv-done-late",
      title: "Later finished tab",
      lastVisitedAt: null,
      updatedAt: "2026-12-08T02:10:00.000Z",
      latestRun: {
        runId: "run-late" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
        status: "completed",
        completedAt: "2026-12-08T02:10:00.000Z",
      } as NonNullable<EnvironmentThreadShell["latestRun"]>,
    });
    const runningTab = makeBotThread({
      id: "botvis:conv:conv-running",
      title: "Running tab",
      updatedAt: "2026-12-08T02:15:00.000Z",
      runtime: { ...baseRuntime, status: "running" },
    });
    const attentionTab = makeBotThread({
      id: "botvis:conv:conv-attention",
      title: "Attention tab",
      updatedAt: "2026-12-08T02:05:00.000Z",
      hasPendingApprovals: true,
    });
    const localVisits = {
      "env-1:botvis:conv:conv-done-late": "2026-12-08T01:50:00.000Z",
    };

    // Unread completed takes precedence over running, and multiple unread pick earliest completedAt
    // even when currentConversationId points to a later-completed or running tab.
    expect(
      resolveActiveConversationForBot({
        botId: "bot-1",
        conversations,
        threads: [unreadLate, runningTab, unreadEarly],
        currentConversationId: "conv-done-late",
        threadLastVisitedAtById: localVisits,
      }),
    ).toBe("conv-done-early");

    expect(
      resolveActiveConversationForBot({
        botId: "bot-1",
        conversations,
        threads: [runningTab, unreadLate],
        currentConversationId: "conv-running",
        threadLastVisitedAtById: localVisits,
      }),
    ).toBe("conv-done-late");

    // When already viewing the earliest unread tab on this Bot, clicking again advances to the next unread tab.
    expect(
      resolveActiveConversationForBot({
        botId: "bot-1",
        conversations,
        threads: [unreadLate, runningTab, unreadEarly],
        currentConversationId: "conv-done-early",
        activeConversationId: "conv-done-early",
        threadLastVisitedAtById: localVisits,
      }),
    ).toBe("conv-done-late");

    // Once all completed tabs are read, falls back to the running conversation.
    const readEarly = { ...unreadEarly, lastVisitedAt: "2026-12-08T02:01:00.000Z" };
    const readLate = { ...unreadLate, lastVisitedAt: "2026-12-08T02:11:00.000Z" };
    expect(
      resolveActiveConversationForBot({
        botId: "bot-1",
        conversations,
        threads: [readEarly, readLate, runningTab],
        currentConversationId: "conv-main",
      }),
    ).toBe("conv-running");

    // Pending approvals / input (attention) still takes precedence over unread completions.
    expect(
      resolveActiveConversationForBot({
        botId: "bot-1",
        conversations,
        threads: [unreadEarly, attentionTab, runningTab],
        currentConversationId: "conv-main",
      }),
    ).toBe("conv-attention");
  });

  it("ignores silent scheduled conversations in tab statuses and Bot landing unless they need attention", () => {
    const silentConvId = "conv_sched_task-silent-check";
    const conversations = [
      { id: "conv-main", botId: "bot-1" },
      { id: silentConvId, botId: "bot-1" },
    ];
    const silentUnreadThread = makeBotThread({
      id: `botvis:conv:${silentConvId}`,
      title: "7 台服务器巡检",
      latestRun: {
        runId: "run-silent" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
        status: "completed",
        completedAt: "2026-12-08T03:05:58.000Z",
      } as NonNullable<EnvironmentThreadShell["latestRun"]>,
      lastVisitedAt: null,
    });
    const silentRunningThread = makeBotThread({
      id: `botvis:conv:${silentConvId}`,
      title: "7 台服务器巡检",
      runtime: {
        status: "running",
        updatedAt: "2026-12-08T03:05:10.000Z",
      } as EnvironmentThreadShell["runtime"],
    });
    const silentAttentionThread = makeBotThread({
      id: `botvis:conv:${silentConvId}`,
      title: "7 台服务器巡检",
      hasPendingApprovals: true,
      runtime: {
        status: "running",
        updatedAt: "2026-12-08T03:05:20.000Z",
      } as EnvironmentThreadShell["runtime"],
    });
    const silentSet = new Set([silentConvId]);

    expect(
      resolveConversationTabStatusMap({
        threads: [silentUnreadThread],
        silentConversationIds: silentSet,
      }).get(silentConvId),
    ).toBeUndefined();
    expect(
      resolveConversationTabStatusMap({
        threads: [silentRunningThread],
        silentConversationIds: silentSet,
      }).get(silentConvId),
    ).toBeUndefined();
    expect(
      resolveConversationTabStatusMap({
        threads: [silentAttentionThread],
        silentConversationIds: silentSet,
      }).get(silentConvId),
    ).toBe("attention");

    expect(
      resolveActiveConversationForBot({
        botId: "bot-1",
        conversations,
        threads: [silentUnreadThread],
        currentConversationId: "conv-main",
        silentConversationIds: silentSet,
      }),
    ).toBeNull();
    expect(
      resolveActiveConversationForBot({
        botId: "bot-1",
        conversations,
        threads: [silentAttentionThread],
        currentConversationId: "conv-main",
        silentConversationIds: silentSet,
      }),
    ).toBe(silentConvId);

    // Pending confirmation conversations suppress unread completion and surface as attention.
    const mergedWithConfirm = mergeBotsWithLiveThreads({
      bots: [
        makeBot({
          id: "bot-1",
          name: "Confirm Bot",
          pendingConfirmations: 1,
          pendingConfirmationConversationIds: ["conv-confirm"],
          lastCompletedAt: "2026-12-08T03:00:00.000Z",
          hasUnreadCompletion: false,
        }),
      ],
      conversations: [{ id: "conv-confirm", botId: "bot-1", title: "确认项目" }],
      threads: [
        makeBotThread({
          id: "botvis:conv:conv-confirm",
          title: "确认项目",
          latestRun: {
            runId: "run-confirm" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
            status: "completed",
            completedAt: "2026-12-08T03:05:00.000Z",
          } as NonNullable<EnvironmentThreadShell["latestRun"]>,
        }),
      ],
    });
    expect(mergedWithConfirm[0]?.hasUnreadCompletion).toBe(false);
    expect(
      resolveConversationTabStatusMap({
        threads: [],
        pendingConfirmationConversationIds: new Set(["conv-confirm"]),
      }).get("conv-confirm"),
    ).toBe("attention");
    expect(
      resolveActiveConversationForBot({
        botId: "bot-1",
        conversations: [
          { id: "conv-main", botId: "bot-1" },
          { id: "conv-confirm", botId: "bot-1" },
        ],
        threads: [],
        currentConversationId: "conv-main",
        pendingConfirmationConversationIds: new Set(["conv-confirm"]),
      }),
    ).toBe("conv-confirm");
  });
});
