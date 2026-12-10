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
});
