import { describe, expect, it } from "vite-plus/test";
import type { Conversation } from "@botvis/contracts";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";

import type { BotRosterItem } from "../api.ts";
import {
  ALL_SESSIONS_READ_LIMIT,
  buildAllBotSessionsModel,
  resolveAllSessionsPinnedStatus,
  resolveRecentSessionRows,
} from "./BotAllSessionsDialog.logic.ts";
import type { SidebarTaskRunItem } from "./BotvisTasksSidebarSection.logic.ts";

function makeBot(id: string, name: string, overrides: Partial<BotRosterItem> = {}): BotRosterItem {
  return {
    id,
    name,
    role: "domain",
    description: `${name} desc`,
    instructions: "",
    avatar: undefined,
    enabled: true,
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 0,
    lastRunStatus: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeConversation(
  id: string,
  botId: string,
  title: string,
  overrides: Partial<Conversation> = {},
): Conversation {
  return {
    id,
    botId,
    title,
    scope: "bot",
    projectId: null,
    createdAt: "2026-12-16T08:00:00.000Z",
    updatedAt: "2026-12-16T09:00:00.000Z",
    ...overrides,
  };
}

function makeThread(
  convId: string,
  overrides: Partial<EnvironmentThreadShell> & {
    readonly latestMessageText?: string | null;
    readonly latestMessageRole?: "assistant" | "user" | "system";
    readonly latestMessageAt?: string;
  } = {},
): EnvironmentThreadShell {
  const { latestMessageText, latestMessageRole, latestMessageAt, ...rest } = overrides;
  return {
    environmentId: "env-1" as EnvironmentThreadShell["environmentId"],
    id: `botvis:conv:${convId}` as EnvironmentThreadShell["id"],
    projectId: "proj-1" as EnvironmentThreadShell["projectId"],
    title: convId,
    providerInstanceId: "inst-1" as EnvironmentThreadShell["providerInstanceId"],
    modelSelection: {
      instanceId: "inst-1" as EnvironmentThreadShell["providerInstanceId"],
      model: "gpt-5",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      rootThreadId: `botvis:conv:${convId}` as EnvironmentThreadShell["id"],
      relationshipToParent: null,
      sideChat: false,
    },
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
    itemCount: 2,
    visibleItemCount: 2,
    createdAt: "2026-12-16T08:00:00.000Z",
    updatedAt: "2026-12-16T09:00:00.000Z",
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
    lastVisitedAt: "2026-12-16T09:05:00.000Z",
    deletedAt: null,
    source: {
      latestVisibleMessage:
        latestMessageText === undefined || latestMessageText === null
          ? null
          : {
              id: "msg-1",
              role: latestMessageRole ?? "assistant",
              text: latestMessageText,
              updatedAt: latestMessageAt ?? "2026-12-16T09:00:00.000Z",
            },
    } as unknown as EnvironmentThreadShell["source"],
    ...rest,
  };
}

const BASE_RUNTIME: NonNullable<EnvironmentThreadShell["runtime"]> = {
  status: "running",
  activeRunId: "run-1" as NonNullable<EnvironmentThreadShell["runtime"]>["activeRunId"],
  activityStartedAt: "2026-12-17T09:50:00.000Z",
  providerInstanceId: "inst-1" as EnvironmentThreadShell["providerInstanceId"],
  providerName: "Codex",
  lastError: null,
  lastErrorClass: null,
  updatedAt: "2026-12-17T10:00:00.000Z",
};

describe("buildAllBotSessionsModel", () => {
  const NOW_MS = Date.parse("2026-12-17T12:00:00.000Z");

  it("orders unread/attention first, processing second, and recent read last", () => {
    const botA = makeBot("bot-a", "Alpha Bot");
    const botB = makeBot("bot-b", "Beta Bot");
    const botC = makeBot("bot-c", "Gamma Bot");

    const conversations = [
      makeConversation("conv-read", "bot-a", "Read session", {
        createdAt: "2026-12-17T08:00:00.000Z",
        updatedAt: "2026-12-17T11:30:00.000Z",
      }),
      makeConversation("conv-running", "bot-b", "Running session", {
        createdAt: "2026-12-17T09:00:00.000Z",
        updatedAt: "2026-12-17T11:40:00.000Z",
      }),
      makeConversation("conv-waiting", "bot-b", "Waiting session", {
        createdAt: "2026-12-17T09:10:00.000Z",
        updatedAt: "2026-12-17T11:45:00.000Z",
      }),
      makeConversation("conv-unread-older", "bot-c", "Unread older", {
        createdAt: "2026-12-17T07:00:00.000Z",
        updatedAt: "2026-12-17T10:00:00.000Z",
      }),
      makeConversation("conv-unread-newer", "bot-a", "Unread newer", {
        createdAt: "2026-12-17T10:00:00.000Z",
        updatedAt: "2026-12-17T11:20:00.000Z",
      }),
      makeConversation("conv-attention", "bot-c", "Needs approval", {
        createdAt: "2026-12-17T09:30:00.000Z",
        updatedAt: "2026-12-17T10:30:00.000Z",
      }),
    ];

    const threads = [
      makeThread("conv-read", {
        updatedAt: "2026-12-17T11:30:00.000Z",
        lastVisitedAt: "2026-12-17T11:35:00.000Z",
        latestRun: {
          runId: "r-read" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
          status: "completed",
          completedAt: "2026-12-17T11:30:00.000Z",
        } as NonNullable<EnvironmentThreadShell["latestRun"]>,
        latestMessageText: "All checks passed.",
      }),
      makeThread("conv-running", {
        updatedAt: "2026-12-17T11:40:00.000Z",
        runtime: { ...BASE_RUNTIME, status: "running", updatedAt: "2026-12-17T11:40:00.000Z" },
        latestMessageText: "Earlier reply",
      }),
      makeThread("conv-waiting", {
        updatedAt: "2026-12-17T11:45:00.000Z",
        runtime: { ...BASE_RUNTIME, status: "waiting", updatedAt: "2026-12-17T11:45:00.000Z" },
        latestMessageText: "Waiting for dependency",
      }),
      makeThread("conv-unread-older", {
        updatedAt: "2026-12-17T10:00:00.000Z",
        lastVisitedAt: "2026-12-17T09:00:00.000Z",
        latestRun: {
          runId: "r-u1" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
          status: "completed",
          completedAt: "2026-12-17T10:00:00.000Z",
        } as NonNullable<EnvironmentThreadShell["latestRun"]>,
        latestMessageText: "**Done**: migrated 3 tables",
      }),
      makeThread("conv-unread-newer", {
        updatedAt: "2026-12-17T11:20:00.000Z",
        lastVisitedAt: "2026-12-17T10:00:00.000Z",
        latestRun: {
          runId: "r-u2" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
          status: "completed",
          completedAt: "2026-12-17T11:20:00.000Z",
        } as NonNullable<EnvironmentThreadShell["latestRun"]>,
        latestMessageText: "Deployed preview build",
      }),
      makeThread("conv-attention", {
        updatedAt: "2026-12-17T10:30:00.000Z",
        hasPendingApprovals: true,
        latestMessageText: "Need confirmation to deploy",
      }),
    ];

    const model = buildAllBotSessionsModel({
      bots: [botA, botB, botC],
      conversations,
      threads,
      livePreviewByThreadKey: {
        "env-1:botvis:conv:conv-running": "Running integration tests...",
      },
      nowMs: NOW_MS,
    });

    expect(model.items.map((item) => item.conversationId)).toEqual([
      "conv-attention",
      "conv-unread-newer",
      "conv-unread-older",
      "conv-running",
      "conv-waiting",
      "conv-read",
    ]);
    expect(model.unreadItems.map((item) => item.conversationId)).toEqual([
      "conv-attention",
      "conv-unread-newer",
      "conv-unread-older",
    ]);
    expect(model.processingItems.map((item) => item.conversationId)).toEqual([
      "conv-running",
      "conv-waiting",
    ]);
    expect(model.readItems.map((item) => item.conversationId)).toEqual(["conv-read"]);
    expect(model.badgeCount).toBe(5);

    const initial = resolveRecentSessionRows(model, []);
    expect(initial).toEqual([...model.unreadItems, ...model.processingItems]);
    const opened = {
      ...initial[1]!,
      status: "idle" as const,
      bucket: "read" as const,
      isCurrent: true,
    };
    const incoming = { ...initial[0]!, id: "new" };
    const refreshed = {
      unreadItems: [incoming, initial[2]!, initial[0]!],
      processingItems: [initial[4]!],
      recentReadItems: [...model.recentReadItems, opened],
    };
    // While hovering inside the list, keep rows in place after clicking so the list doesn't jump under the cursor.
    const whileViewing = resolveRecentSessionRows(
      refreshed,
      initial.map((row) => row.id),
      { holdNonCurrentRead: true },
    );
    expect(whileViewing).toEqual([initial[0], opened, initial[2], initial[4], incoming]);

    // When the pointer is outside, all unread/attention sessions stay strictly ahead of processing
    // and any currently viewed read row.
    const whileViewingOutside = resolveRecentSessionRows(
      refreshed,
      initial.map((row) => row.id),
      { holdNonCurrentRead: false },
    );
    expect(whileViewingOutside).toEqual([incoming, initial[2], initial[0], initial[4], opened]);

    // After switching away from `opened`, it stays only while the pointer is still inside the list.
    const leftOpened = { ...opened, isCurrent: false };
    const afterSwitch = {
      ...refreshed,
      recentReadItems: [...model.recentReadItems, leftOpened],
    };
    const whileHovering = resolveRecentSessionRows(
      afterSwitch,
      whileViewing.map((row) => row.id),
      { holdNonCurrentRead: true },
    );
    expect(whileHovering).toEqual([initial[0], leftOpened, initial[2], initial[4], incoming]);

    // Once the pointer leaves (or switched from outside), the non-current read row auto-hides
    // and unread/attention sessions snap back to the top ahead of processing rows.
    const afterPointerLeave = resolveRecentSessionRows(
      afterSwitch,
      whileHovering.map((row) => row.id),
      { holdNonCurrentRead: false },
    );
    expect(afterPointerLeave).toEqual([incoming, initial[2], initial[0], initial[4]]);

    // If that hidden session or a processing session becomes unread, it moves straight to the front.
    const reactivated = { ...leftOpened, status: "unread" as const, bucket: "unread" as const };
    const reappeared = resolveRecentSessionRows(
      {
        ...afterSwitch,
        unreadItems: [reactivated, ...afterSwitch.unreadItems],
      },
      afterPointerLeave.map((row) => row.id),
      { holdNonCurrentRead: false },
    );
    expect(reappeared).toEqual([reactivated, incoming, initial[2], initial[0], initial[4]]);

    expect(resolveRecentSessionRows(refreshed, [])).toEqual([
      ...refreshed.unreadItems,
      ...refreshed.processingItems,
    ]);

    const runningItem = model.processingItems[0]!;
    expect(runningItem.latestReplyText).toBe("Running integration tests...");
    expect(runningItem.bot?.name).toBe("Beta Bot");
    expect(runningItem.createdAt).toBe("2026-12-17T09:00:00.000Z");

    const unreadOlder = model.unreadItems[2]!;
    expect(unreadOlder.latestReplyText).toBe("Done: migrated 3 tables");
  });

  it("caps read sessions to 7 recent items and hides older or excess read sessions", () => {
    const bot = makeBot("bot-a", "Alpha Bot");
    const conversations: Conversation[] = [];
    const threads: EnvironmentThreadShell[] = [];

    // 9 recent read sessions within the 7-day window.
    for (let i = 1; i <= 9; i += 1) {
      const hour = String(i).padStart(2, "0");
      const convId = `conv-recent-${i}`;
      conversations.push(
        makeConversation(convId, "bot-a", `Recent ${i}`, {
          createdAt: `2026-12-17T${hour}:00:00.000Z`,
          updatedAt: `2026-12-17T${hour}:30:00.000Z`,
        }),
      );
      threads.push(
        makeThread(convId, {
          updatedAt: `2026-12-17T${hour}:30:00.000Z`,
          lastVisitedAt: `2026-12-17T${hour}:45:00.000Z`,
          latestMessageText: `Reply ${i}`,
        }),
      );
    }

    // 2 older read sessions outside the 7-day window.
    for (let i = 1; i <= 2; i += 1) {
      const convId = `conv-stale-${i}`;
      conversations.push(
        makeConversation(convId, "bot-a", `Stale ${i}`, {
          createdAt: `2026-12-01T0${i}:00:00.000Z`,
          updatedAt: `2026-12-01T0${i}:30:00.000Z`,
        }),
      );
      threads.push(
        makeThread(convId, {
          updatedAt: `2026-12-01T0${i}:30:00.000Z`,
          lastVisitedAt: `2026-12-01T0${i}:45:00.000Z`,
          latestMessageText: `Old reply ${i}`,
        }),
      );
    }

    // 1 stale unread session: unread must NEVER be dropped by the recency window or read cap.
    conversations.push(
      makeConversation("conv-stale-unread", "bot-a", "Stale Unread", {
        createdAt: "2026-12-01T05:00:00.000Z",
        updatedAt: "2026-12-01T05:30:00.000Z",
      }),
    );
    threads.push(
      makeThread("conv-stale-unread", {
        updatedAt: "2026-12-01T05:30:00.000Z",
        lastVisitedAt: "2026-12-01T05:00:00.000Z",
        latestRun: {
          runId: "r-stale-unread" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
          status: "completed",
          completedAt: "2026-12-01T05:30:00.000Z",
        } as NonNullable<EnvironmentThreadShell["latestRun"]>,
        latestMessageText: "Unread result",
      }),
    );

    const model = buildAllBotSessionsModel({
      bots: [bot],
      conversations,
      threads,
      nowMs: NOW_MS,
    });

    expect(model.unreadItems.map((item) => item.conversationId)).toEqual(["conv-stale-unread"]);
    expect(model.readItems).toHaveLength(ALL_SESSIONS_READ_LIMIT);
    expect(model.readItems.map((item) => item.conversationId)).toEqual([
      "conv-recent-9",
      "conv-recent-8",
      "conv-recent-7",
      "conv-recent-6",
      "conv-recent-5",
      "conv-recent-4",
      "conv-recent-3",
    ]);
    // 11 total read conversations - 7 visible = 4 hidden (2 excess recent + 2 stale)
    expect(model.hiddenReadCount).toBe(4);
  });

  it("treats never-visited completed conversations on an unread Bot as unread and respects optimistic local visit", () => {
    const bot = makeBot("bot-b", "Beta Bot", {
      lastCompletedAt: "2026-12-17T11:00:00.000Z",
      lastReadAt: "2026-12-17T10:00:00.000Z",
      hasUnreadCompletion: true,
    });
    const conv = makeConversation("conv-bg-new", "bot-b", "Scheduled report", {
      createdAt: "2026-12-17T10:55:00.000Z",
      updatedAt: "2026-12-17T11:00:00.000Z",
    });
    const thread = makeThread("conv-bg-new", {
      lastVisitedAt: null,
      updatedAt: "2026-12-17T11:00:00.000Z",
      latestRun: {
        runId: "r-bg" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
        status: "completed",
        completedAt: "2026-12-17T11:00:00.000Z",
      } as NonNullable<EnvironmentThreadShell["latestRun"]>,
      latestMessageText: "Weekly digest ready.",
    });

    const unreadModel = buildAllBotSessionsModel({
      bots: [bot],
      conversations: [conv],
      threads: [thread],
      nowMs: NOW_MS,
    });
    expect(unreadModel.unreadItems.map((item) => item.conversationId)).toEqual(["conv-bg-new"]);

    // Once visited locally (even before server lastVisitedAt catches up), it moves to read.
    const readModel = buildAllBotSessionsModel({
      bots: [bot],
      conversations: [conv],
      threads: [thread],
      threadLastVisitedAtById: {
        "env-1:botvis:conv:conv-bg-new": "2026-12-17T11:05:00.000Z",
      },
      nowMs: NOW_MS,
    });
    expect(readModel.unreadItems).toHaveLength(0);
    expect(readModel.readItems.map((item) => item.conversationId)).toEqual(["conv-bg-new"]);
  });

  it("excludes archived conversations, disabled bots, and empty untouched threads", () => {
    const activeBot = makeBot("bot-a", "Active Bot");
    const disabledBot = makeBot("bot-off", "Disabled Bot", { enabled: false });

    const conversations = [
      makeConversation("conv-archived", "bot-a", "Archived", {
        archivedAt: "2026-12-17T11:00:00.000Z",
      }),
      makeConversation("conv-disabled-bot", "bot-off", "Disabled"),
      makeConversation("conv-empty", "bot-a", "Empty"),
      makeConversation("conv-live", "bot-a", "Live", {
        createdAt: "2026-12-17T10:00:00.000Z",
        updatedAt: "2026-12-17T11:00:00.000Z",
      }),
    ];
    const threads = [
      makeThread("conv-empty", {
        visibleItemCount: 0,
        itemCount: 0,
        latestMessageText: null,
        latestRun: null,
      }),
      makeThread("conv-live", {
        updatedAt: "2026-12-17T11:00:00.000Z",
        lastVisitedAt: "2026-12-17T11:05:00.000Z",
        latestMessageText: "Ready to review",
      }),
    ];

    const model = buildAllBotSessionsModel({
      bots: [activeBot, disabledBot],
      conversations,
      threads,
      nowMs: NOW_MS,
    });

    expect(model.items.map((item) => item.conversationId)).toEqual(["conv-live"]);
  });

  it("unifies Bot conversations and Project threads while excluding scheduled task runs from daily recent sessions and unread counts", () => {
    const bot = makeBot("bot-a", "Alpha Bot");
    const project = {
      id: "proj-web" as ProjectId,
      environmentId: "env-1" as EnvironmentId,
      title: "botvis-web",
      workspaceRoot: "/workspace/botvis",
      archivedAt: null,
    } as unknown as EnvironmentProject;

    const regularBotConv = makeConversation("conv-regular-1", "bot-a", "Architecture Q&A", {
      createdAt: "2026-12-17T09:10:00.000Z",
      updatedAt: "2026-12-17T11:00:00.000Z",
    });
    const regularBotThread = makeThread("conv-regular-1", {
      title: "Architecture Q&A",
      lastVisitedAt: "2026-12-17T10:00:00.000Z",
      latestRun: {
        runId: "r-bot" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
        status: "completed",
        completedAt: "2026-12-17T11:00:00.000Z",
      } as NonNullable<EnvironmentThreadShell["latestRun"]>,
      updatedAt: "2026-12-17T11:00:00.000Z",
    });
    const schedBotConv = makeConversation("conv-sched-1", "bot-a", "Daily digest", {
      createdAt: "2026-12-17T09:00:00.000Z",
      updatedAt: "2026-12-17T10:00:00.000Z",
    });
    const projectThread: EnvironmentThreadShell = {
      ...makeThread("conv-ignored"),
      id: "thread-proj-1" as ThreadId,
      projectId: "proj-web" as ProjectId,
      title: "Fix Safari redirect loop",
      createdAt: "2026-12-17T09:30:00.000Z",
      updatedAt: "2026-12-17T11:30:00.000Z",
      lastVisitedAt: "2026-12-17T10:00:00.000Z",
      latestRun: {
        runId: "r-proj" as NonNullable<EnvironmentThreadShell["latestRun"]>["runId"],
        status: "completed",
        completedAt: "2026-12-17T11:30:00.000Z",
      } as NonNullable<EnvironmentThreadShell["latestRun"]>,
      source: {
        latestVisibleMessage: {
          id: "m-proj",
          role: "assistant",
          text: "Patched redirect guard and added regression test.",
          updatedAt: "2026-12-17T11:30:00.000Z",
        },
      } as unknown as EnvironmentThreadShell["source"],
    };

    const taskRuns: SidebarTaskRunItem[] = [
      {
        key: "run-linked",
        source: "botvis",
        occurrenceId: "occ-1",
        scheduleId: "sched-1",
        scheduleName: "Daily Digest",
        scheduleCron: "0 9 * * *",
        botId: "bot-a",
        botName: "Alpha Bot",
        botAvatar: null,
        status: "completed",
        needsApproval: false,
        needsInput: false,
        scheduledAt: "2026-12-17T09:00:00.000Z",
        startedAt: "2026-12-17T09:00:00.000Z",
        completedAt: "2026-12-17T10:00:00.000Z",
        error: null,
        summary: "Digest sent",
        rootTaskId: "task-1",
        conversationId: "conv-sched-1",
        threadId: null,
        threadLastVisitedAt: null,
        environmentId: "env-1",
        hasSession: true,
      },
      {
        key: "run-standalone",
        source: "botvis",
        occurrenceId: "occ-2",
        scheduleId: "sched-2",
        scheduleName: "Nightly SEO Audit",
        scheduleCron: "0 2 * * *",
        botId: "bot-a",
        botName: "Alpha Bot",
        botAvatar: null,
        status: "running",
        needsApproval: false,
        needsInput: false,
        scheduledAt: "2026-12-17T11:50:00.000Z",
        startedAt: "2026-12-17T11:50:00.000Z",
        completedAt: null,
        error: null,
        summary: "Crawling 42 pages...",
        rootTaskId: null,
        conversationId: null,
        threadId: null,
        threadLastVisitedAt: null,
        environmentId: "env-1",
        hasSession: false,
      },
    ];

    const model = buildAllBotSessionsModel({
      bots: [bot],
      conversations: [regularBotConv, schedBotConv],
      threads: [regularBotThread, projectThread],
      projects: [project],
      taskRuns,
      nowMs: NOW_MS,
    });

    expect(model.items).toHaveLength(2);
    expect(model.unreadItems.map((item) => item.id)).toEqual([
      "project:env-1:thread-proj-1",
      "bot:conv-regular-1",
    ]);
    expect(model.processingItems).toEqual([]);
    expect(model.sourceCounts).toEqual({ bot: 1, project: 1, schedule: 0 });

    const t = (_en: string, zh: string) => zh;
    const pinnedStatus = resolveAllSessionsPinnedStatus(model, t);
    expect(pinnedStatus.kind).toBe("unread");
    expect(pinnedStatus.count).toBe(2);
    expect(pinnedStatus.compactLabel).toBe("2 未读");
    expect(pinnedStatus.fullLabel).toBe("2 条未读");
  });

  it("excludes all scheduled task child conversations (both running and completed) from daily recent sessions", () => {
    const bot = makeBot("bot-ops", "服务器监控");
    const silentRunningConv = makeConversation(
      "conv_sched_task-silent-run",
      "bot-ops",
      "7 台服务器巡检 · 12-17 17:05",
      { updatedAt: "2026-12-17T09:05:10.000Z" },
    );
    const silentDoneConv = makeConversation(
      "conv_sched_task-silent-done",
      "bot-ops",
      "7 台服务器巡检 · 12-17 15:05",
      { updatedAt: "2026-12-17T07:06:10.000Z" },
    );
    const silentRunningThread = makeThread("conv_sched_task-silent-run", {
      title: "7 台服务器巡检",
      runtime: { status: "running", activityStartedAt: "2026-12-17T09:05:00.000Z" } as never,
      updatedAt: "2026-12-17T09:05:10.000Z",
    });
    const taskRuns: SidebarTaskRunItem[] = [
      {
        key: "occ:occ-silent-run",
        source: "botvis",
        occurrenceId: "occ-silent-run",
        scheduleId: "sched-srv",
        scheduleName: "7 台服务器巡检",
        scheduleCron: "5 * * * *",
        botId: "bot-ops",
        botName: "服务器监控",
        botAvatar: null,
        status: "running",
        needsApproval: false,
        needsInput: false,
        silent: true,
        scheduledAt: "2026-12-17T09:05:00.000Z",
        startedAt: "2026-12-17T09:05:01.000Z",
        completedAt: null,
        error: null,
        summary: null,
        rootTaskId: "task-silent-run",
        conversationId: silentRunningConv.id,
        threadId: silentRunningThread.id,
        threadLastVisitedAt: null,
        environmentId: "env-1",
        hasSession: true,
      },
      {
        key: "occ:occ-silent-done",
        source: "botvis",
        occurrenceId: "occ-silent-done",
        scheduleId: "sched-srv",
        scheduleName: "7 台服务器巡检",
        scheduleCron: "5 * * * *",
        botId: "bot-ops",
        botName: "服务器监控",
        botAvatar: null,
        status: "completed",
        needsApproval: false,
        needsInput: false,
        silent: true,
        scheduledAt: "2026-12-17T07:05:00.000Z",
        startedAt: "2026-12-17T07:05:01.000Z",
        completedAt: "2026-12-17T07:06:10.000Z",
        error: null,
        summary: null,
        rootTaskId: "task-silent-done",
        conversationId: silentDoneConv.id,
        threadId: "botvis:conv:conv_sched_task-silent-done",
        threadLastVisitedAt: null,
        environmentId: "env-1",
        hasSession: true,
      },
    ];

    const model = buildAllBotSessionsModel({
      bots: [bot],
      conversations: [silentRunningConv, silentDoneConv],
      threads: [silentRunningThread],
      projects: [],
      taskRuns,
      nowMs: NOW_MS,
    });

    expect(model.unreadItems).toEqual([]);
    expect(model.processingItems).toEqual([]);
    expect(model.items).toEqual([]);
  });

  it("surfaces conversations with pending confirmations as attention/needsConfirmation instead of unread", () => {
    const bot = makeBot("bot-confirm", "项目助手", {
      pendingConfirmations: 1,
      pendingConfirmationConversationIds: ["conv-confirm"],
      lastCompletedAt: "2026-12-17T09:00:00.000Z",
      hasUnreadCompletion: false,
    });
    const conv = makeConversation("conv-confirm", "bot-confirm", "多项目改造", {
      updatedAt: "2026-12-17T09:00:00.000Z",
    });
    const thread = makeThread("conv-confirm", {
      title: "多项目改造",
      latestRun: {
        id: "run-confirm",
        status: "completed",
        completedAt: "2026-12-17T09:00:00.000Z",
      } as never,
      lastVisitedAt: "2026-12-17T08:00:00.000Z",
      updatedAt: "2026-12-17T09:00:00.000Z",
    });

    const model = buildAllBotSessionsModel({
      bots: [bot],
      conversations: [conv],
      threads: [thread],
      projects: [],
      nowMs: NOW_MS,
    });

    expect(model.attentionCount).toBe(1);
    expect(model.unreadOnlyCount).toBe(0);
    expect(model.unreadItems[0]?.status).toBe("attention");
    expect(model.unreadItems[0]?.needsConfirmation).toBe(true);
  });

  it("hides silent conversations outside taskRuns when conversation.silent is true", () => {
    const bot = makeBot("bot-ops", "服务器监控", {
      lastReadAt: "2026-12-16T00:00:00.000Z",
      hasUnreadCompletion: false,
    });
    const oldSilentConv = makeConversation(
      "conv_sched_task-old-silent",
      "bot-ops",
      "7 台服务器巡检 · 12-16 22:05",
      {
        silent: true,
        updatedAt: "2026-12-16T14:07:00.000Z",
      },
    );
    const oldSilentThread = makeThread(oldSilentConv.id, {
      title: "7 台服务器巡检",
      lastVisitedAt: "2026-12-16T00:00:00.000Z",
      latestRun: {
        id: "run-old-silent",
        status: "completed",
        completedAt: "2026-12-16T14:07:00.000Z",
      } as never,
      updatedAt: "2026-12-16T14:07:00.000Z",
    });

    const model = buildAllBotSessionsModel({
      bots: [bot],
      conversations: [oldSilentConv],
      threads: [oldSilentThread],
      projects: [],
      taskRuns: [],
      nowMs: NOW_MS,
    });

    expect(model.items).toEqual([]);
    expect(model.unreadItems).toEqual([]);
  });
});
