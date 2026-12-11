import type {
  ConversationMessage,
  ProjectInstance,
  Task,
  ThreadBotvisContextResponse,
  ThreadTurnEnrichment,
} from "@botvis/contracts";
import type { RunId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import type { BotRosterItem } from "../api.ts";
import {
  buildBotvisComposerRecipients,
  convertLegacyMessagesToTimelineEntries,
  filterUnmigratedLegacyMessages,
  findTurnEnrichmentForMessage,
  hasProjectThreadOverlayContent,
  isBotModeThreadId,
  normalizeBotvisMessageIdCandidates,
  resolveLinkedTasksForEnrichment,
} from "./BotvisThreadIntegration.logic.ts";

function makeBot(overrides: Partial<BotRosterItem> = {}): BotRosterItem {
  return {
    id: overrides.id ?? "bot-1",
    name: overrides.name ?? "Reviewer",
    ...(overrides.description !== undefined ? { description: overrides.description } : {}),
    enabled: overrides.enabled ?? true,
    role: overrides.role ?? "reviewer",
    customRoleLabel: overrides.customRoleLabel ?? null,
    instructions: overrides.instructions ?? "",
    avatar: overrides.avatar ?? null,
    chatIntro: overrides.chatIntro ?? null,
    starterPrompts: overrides.starterPrompts ?? [],
    tags: overrides.tags ?? [],
    createdAt: overrides.createdAt ?? "2026-12-07T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-07T00:00:00.000Z",
    memoryPolicy: overrides.memoryPolicy ?? {
      autoRecordRoutineFacts: true,
      confirmOnConflictUpdate: true,
      confirmOnForget: true,
      confirmOnCrossProjectPromote: true,
    },
    unread: overrides.unread ?? 0,
    needsAction: overrides.needsAction ?? 0,
    approvals: overrides.approvals ?? 0,
    running: overrides.running ?? 0,
    waiting: overrides.waiting ?? 0,
    lastRunStatus: overrides.lastRunStatus ?? null,
  };
}

function makeProject(overrides: Partial<ProjectInstance> = {}): ProjectInstance {
  return {
    id: overrides.id ?? "proj-1",
    rootGroupId: overrides.rootGroupId ?? "root-1",
    hostId: overrides.hostId ?? "host-1",
    name: overrides.name ?? "botvis",
    realPath: overrides.realPath ?? "/repo/botvis",
    workspaceRoot: overrides.workspaceRoot ?? "/repo/botvis",
    gitCommonDir: null,
    remoteUrl: null,
    defaultBranch: "main",
    scanFingerprint: "fp",
    kind: "web",
    derivedTags: [],
    userTags: [],
    aliases: [],
    logoRef: null,
    userLogoRef: null,
    status: overrides.status ?? "active",
    lastSeenAt: null,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: overrides.id ?? "task-1",
    title: overrides.title ?? "Check API",
    description: overrides.description ?? "Verify contract endpoints",
    scope: overrides.scope ?? "project",
    primaryProjectId: overrides.primaryProjectId ?? "proj-2",
    parentTaskId: overrides.parentTaskId ?? null,
    sourceConversationId: overrides.sourceConversationId ?? null,
    scheduleId: overrides.scheduleId ?? null,
    assignedBotId: overrides.assignedBotId ?? null,
    source: overrides.source ?? "manual",
    status: overrides.status ?? "in_progress",
    needsAction: overrides.needsAction ?? false,
    priority: overrides.priority ?? "normal",
    createdAt: overrides.createdAt ?? "2026-12-07T01:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-07T01:00:00.000Z",
    completedAt: overrides.completedAt ?? null,
    ...(overrides.metadata !== undefined ? { metadata: overrides.metadata } : {}),
  };
}

function makeLegacyMessage(
  overrides: Partial<ConversationMessage> & Pick<ConversationMessage, "id">,
): ConversationMessage {
  return {
    id: overrides.id,
    conversationId: overrides.conversationId ?? "conv-1",
    senderType: overrides.senderType ?? "bot",
    senderId: overrides.senderId ?? "bot-1",
    targetBotId: overrides.targetBotId ?? null,
    sourceConversationId: overrides.sourceConversationId ?? null,
    linkedSubconversationId: overrides.linkedSubconversationId ?? null,
    taskId: overrides.taskId ?? null,
    runId: overrides.runId ?? null,
    kind: overrides.kind ?? "text",
    content: overrides.content ?? "",
    contentRef: overrides.contentRef ?? "",
    ...(overrides.metadata !== undefined ? { metadata: overrides.metadata } : {}),
    createdAt: overrides.createdAt ?? "2026-12-07T00:00:00.000Z",
  };
}

describe("BotvisThreadIntegration logic", () => {
  it("normalizes and correlates turn enrichments by direct id, botvis:msg prefix, and run userMessageId", () => {
    expect(normalizeBotvisMessageIdCandidates("botvis:msg:m1:a2")).toEqual([
      "botvis:msg:m1:a2",
      "m1:a2",
      "m1",
      "botvis:msg:m1",
    ]);

    const enrichments: ThreadTurnEnrichment[] = [
      {
        threadId: "thread-1",
        messageId: "user-msg-1",
        botId: null,
        projectId: "proj-1",
        citations: [
          {
            id: "mem-1",
            scope: "project",
            content: "Always run pnpm lint",
          },
        ],
        createdAt: "2026-12-07T01:00:00.000Z",
        updatedAt: "2026-12-07T01:00:00.000Z",
      },
      {
        threadId: "thread-1",
        messageId: "botvis:msg:assist-1",
        botId: null,
        projectId: "proj-1",
        dispatchedTaskIds: ["task-1"],
        createdAt: "2026-12-07T01:00:01.000Z",
        updatedAt: "2026-12-07T01:00:02.000Z",
      },
    ];

    const matched = findTurnEnrichmentForMessage({
      enrichments,
      messageId: "assist-1",
      runId: "run-1",
      runs: [{ id: "run-1" as RunId, userMessageId: "user-msg-1" as never }],
    });

    expect(matched).not.toBeNull();
    expect(matched?.citations).toHaveLength(1);
    expect(matched?.dispatchedTaskIds).toEqual(["task-1"]);
  });

  it("resolves dispatched tasks and child tasks with bot or project target labels", () => {
    const bot = makeBot({ id: "bot-reviewer", name: "CodeReviewer" });
    const proj2 = makeProject({ id: "proj-2", name: "backend-api" });
    const botTask = makeTask({
      id: "task-bot",
      assignedBotId: "bot-reviewer",
      primaryProjectId: null,
    });
    const projectTask = makeTask({
      id: "task-proj",
      assignedBotId: null,
      primaryProjectId: "proj-2",
    });
    const childTask = makeTask({
      id: "task-proj-child",
      parentTaskId: "task-proj",
      primaryProjectId: "proj-2",
    });

    const enrichment: ThreadTurnEnrichment = {
      threadId: "thread-1",
      messageId: "assist-1",
      botId: null,
      projectId: "proj-1",
      dispatchedTaskIds: ["task-bot", "task-proj", "task-missing"],
      createdAt: "2026-12-07T01:00:00.000Z",
      updatedAt: "2026-12-07T01:00:00.000Z",
    };

    const linked = resolveLinkedTasksForEnrichment({
      enrichment,
      tasks: [botTask, projectTask, childTask],
      botsById: new Map([[bot.id, bot]]),
      projectsById: new Map([[proj2.id, proj2]]),
    });

    expect(linked).toHaveLength(2);
    expect(linked[0]).toMatchObject({
      targetKind: "bot",
      targetLabel: "CodeReviewer",
      childTasks: [],
    });
    expect(linked[1]).toMatchObject({
      targetKind: "project",
      targetLabel: "backend-api",
    });
    expect(linked[1]?.childTasks).toHaveLength(1);
  });

  it("hides project composer overlay when context has no tasks, proposals, or citations", () => {
    const emptyContext: ThreadBotvisContextResponse = {
      mode: "project",
      bot: null,
      project: null,
      conversationId: null,
      tasks: [],
      approvals: [],
      memoryProposals: [],
      quickCommandProposals: [],
      turnEnrichments: [],
      legacyMessages: [],
    };
    expect(hasProjectThreadOverlayContent(null)).toBe(false);
    expect(hasProjectThreadOverlayContent(emptyContext)).toBe(false);
    expect(
      hasProjectThreadOverlayContent({
        ...emptyContext,
        tasks: [makeTask()],
      }),
    ).toBe(true);
  });

  it("filters and converts only unmigrated legacy SQLite messages into TimelineEntry items", () => {
    const legacyMessages: ConversationMessage[] = [
      makeLegacyMessage({
        id: "m-mirrored-host",
        senderType: "user",
        senderId: "local-user",
        content: "Already migrated via hostMessageId",
        metadata: { hostMessageId: "botvis:msg:srv-1" },
        createdAt: "2026-12-07T00:00:00.000Z",
      }),
      makeLegacyMessage({
        id: "m-mirrored-prefix",
        senderType: "bot",
        senderId: "bot-1",
        content: "Already migrated via botvis:msg prefix",
        createdAt: "2026-12-07T00:01:00.000Z",
      }),
      makeLegacyMessage({
        id: "m-steered",
        senderType: "bot",
        senderId: "bot-1",
        content: "Steered away",
        metadata: { status: "steered" },
        createdAt: "2026-12-07T00:02:00.000Z",
      }),
      makeLegacyMessage({
        id: "m-empty-pending",
        senderType: "bot",
        senderId: "bot-1",
        content: "",
        metadata: { status: "pending" },
        createdAt: "2026-12-07T00:02:30.000Z",
      }),
      makeLegacyMessage({
        id: "m-schedule-user-dup",
        senderType: "user",
        senderId: "local-user",
        content: "Run daily patrol",
        metadata: { source: "schedule" },
        createdAt: "2026-12-07T00:02:45.000Z",
      }),
      makeLegacyMessage({
        id: "m-onboarding",
        senderType: "bot",
        senderId: "bot-1",
        content: "Welcome! Pick a workspace.",
        createdAt: "2026-12-07T00:03:00.000Z",
      }),
    ];

    const unmigrated = filterUnmigratedLegacyMessages({
      legacyMessages,
      serverMessages: [
        { id: "botvis:msg:srv-1" },
        { id: "botvis:msg:m-mirrored-prefix" },
        { id: "botvis:msg:pending-reply-id", role: "user", text: "Run daily patrol" },
      ],
      serverRuns: [],
    });

    expect(unmigrated.map((m) => m.id)).toEqual(["m-onboarding"]);

    const entries = convertLegacyMessagesToTimelineEntries(unmigrated);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "botvis-legacy:m-onboarding",
      kind: "message",
      message: {
        id: "m-onboarding",
        role: "assistant",
        text: "Welcome! Pick a workspace.",
        streaming: false,
      },
    });
  });

  it("builds @Bot and @Project composer recipients differently for Project View vs Bot View", async () => {
    const bots = [
      makeBot({ id: "bot-1", name: "Planner", enabled: true }),
      makeBot({ id: "bot-2", name: "Reviewer", enabled: true }),
      makeBot({ id: "bot-disabled", name: "Disabled", enabled: false }),
    ];
    const projects = [
      makeProject({ id: "proj-1", name: "current-repo", workspaceRoot: "/repo/current" }),
      makeProject({ id: "proj-2", name: "other-repo", workspaceRoot: "/repo/other" }),
      makeProject({
        id: "proj-inactive",
        name: "old-repo",
        workspaceRoot: "/repo/old",
        status: "ignored",
      }),
    ];

    const sendToBot = vi.fn(async () => ({ repliesHere: false }));
    const openBot = vi.fn();
    const sendToProject = vi.fn(async () => ({ repliesHere: true }));
    const openProject = vi.fn();
    const openSchedule = vi.fn();
    const schedules = [
      {
        id: "sched-paused",
        name: "服务器监控 · 每月 CDN/SSL 核对",
        promptTemplate: "核对 CDN 与 SSL 证书",
        cron: "0 10 1 * *",
        timezone: "Asia/Shanghai",
        enabled: false,
        targetScope: "bot" as const,
        projectScopeMode: "inherit_bot" as const,
        targetProjectIds: [],
        botId: "bot-1",
        concurrencyPolicy: "skip" as const,
        misfirePolicy: "skip" as const,
        maxActiveOccurrences: 1,
        nextRunAt: null,
        lastRunAt: null,
        createdAt: "2026-04-10T00:00:00.000Z",
        updatedAt: "2026-04-10T00:00:00.000Z",
      },
      {
        id: "sched-active",
        name: "每日巡检",
        promptTemplate: "巡检所有站点",
        cron: "0 9 * * *",
        timezone: "Asia/Shanghai",
        enabled: true,
        targetScope: "bot" as const,
        projectScopeMode: "inherit_bot" as const,
        targetProjectIds: [],
        botId: "bot-1",
        concurrencyPolicy: "skip" as const,
        misfirePolicy: "skip" as const,
        maxActiveOccurrences: 1,
        nextRunAt: null,
        lastRunAt: null,
        createdAt: "2026-04-09T00:00:00.000Z",
        updatedAt: "2026-04-09T00:00:00.000Z",
      },
    ];

    const botIconById = new Map(bots.map((bot) => [bot.id, () => null] as const));
    const projectIconById = new Map(projects.map((project) => [project.id, () => null] as const));
    const fallbackBotIcon = () => null;
    const fallbackProjectIcon = () => null;

    const projectViewRecipients = buildBotvisComposerRecipients({
      threadId: "thread-project-123",
      currentProjectId: "proj-1",
      currentProjectWorkspaceRoot: "/repo/current",
      currentBotId: null,
      bots,
      projects,
      schedules,
      locale: "zh",
      botIcon: fallbackBotIcon,
      getBotIcon: (bot) => botIconById.get(bot.id),
      projectIcon: fallbackProjectIcon,
      getProjectIcon: (project) => projectIconById.get(project.id),
      sendToBot,
      openBot,
      sendToProject,
      openProject,
      openSchedule,
    });

    // Excludes disabled bot, excludes current project & ignored project.
    // @Bot stays inline-mention in both Project View and Bot View so the active agent keeps full context.
    expect(projectViewRecipients.map((r) => `${r.name}:${r.behavior}`)).toEqual([
      "Planner:inline-mention",
      "Reviewer:inline-mention",
      "other-repo:reroute",
    ]);
    expect(projectViewRecipients[0]?.icon).toBe(botIconById.get("bot-1"));
    expect(projectViewRecipients[1]?.icon).toBe(botIconById.get("bot-2"));
    expect(projectViewRecipients[2]?.icon).toBe(projectIconById.get("proj-2"));
    expect(projectViewRecipients[0]?.description).toBe("提及此 Bot 协作或同步任务");
    await projectViewRecipients[2]?.send("Run tests");
    expect(sendToProject).toHaveBeenCalledWith(projects[1], "Run tests");

    const botViewRecipients = buildBotvisComposerRecipients({
      threadId: "botvis:conv:conv-1",
      currentProjectId: null,
      currentProjectWorkspaceRoot: null,
      currentBotId: "bot-1",
      bots,
      projects,
      managedProjectIds: new Set(["proj-1", "proj-2"]),
      schedules,
      locale: "zh",
      botIcon: undefined,
      projectIcon: undefined,
      sendToBot,
      openBot,
      sendToProject,
      openProject,
      openSchedule,
    });

    // Excludes self bot ("bot-1"), offers Reviewer, active projects, and Bot-owned schedules as inline-mention.
    expect(botViewRecipients.map((r) => `${r.name}:${r.behavior}`)).toEqual([
      "Reviewer:inline-mention",
      "current-repo:inline-mention",
      "other-repo:inline-mention",
      "每日巡检:inline-mention",
      "服务器监控 · 每月 CDN/SSL 核对:inline-mention",
    ]);
    expect(botViewRecipients[0]?.description).toBe("提及此 Bot 协作或同步任务");
    expect(botViewRecipients[0]?.group).toBe("bot");
    expect(botViewRecipients[1]?.group).toBe("project");
    expect(botViewRecipients[1]?.searchTerms).toContain("proj-1");
    expect(botViewRecipients[3]?.group).toBe("schedule");
    expect(botViewRecipients[3]?.description).toBe("定时任务 · 已启用 (0 9 * * *)");
    expect(botViewRecipients[4]?.group).toBe("schedule");
    expect(botViewRecipients[4]?.description).toBe("定时任务 · 已暂停 (0 10 1 * *)");
    expect(botViewRecipients[4]?.searchTerms).toContain("sched-paused");
    botViewRecipients[4]?.open({} as never);
    expect(openSchedule).toHaveBeenCalledWith(schedules[0], expect.anything());

    // Filters out internal botvis-chat host projects and marks unmanaged projects & schedules as disabled.
    const scopedRecipients = buildBotvisComposerRecipients({
      threadId: "botvis:conv:conv-1",
      currentProjectId: null,
      currentProjectWorkspaceRoot: null,
      currentBotId: "bot-1",
      bots,
      projects: [
        ...projects,
        {
          ...projects[0]!,
          id: "proj-internal-chat",
          name: "Botvis",
          workspaceRoot: "/Users/test/.botvis/botvis-chat",
          realPath: "/Users/test/.botvis/botvis-chat",
        },
      ],
      managedProjectIds: new Set(["proj-1"]),
      schedules: [
        ...schedules,
        {
          ...schedules[0]!,
          id: "sched-other-bot",
          botId: "bot-2",
          name: "其他 Bot 定时任务",
          enabled: true,
        },
      ],
      locale: "zh",
      botIcon: fallbackBotIcon,
      getBotIcon: (bot) => botIconById.get(bot.id),
      projectIcon: fallbackProjectIcon,
      getProjectIcon: (project) => projectIconById.get(project.id),
      sendToBot,
      openBot,
      sendToProject,
      openProject,
      openSchedule,
    });

    expect(scopedRecipients.some((r) => r.id.includes("proj-internal-chat"))).toBe(false);
    const scopedBot = scopedRecipients.find((r) => r.id === "botvis-bot:bot-2");
    const managedProj = scopedRecipients.find((r) => r.id === "botvis-project:proj-1");
    const unmanagedProj = scopedRecipients.find((r) => r.id === "botvis-project:proj-2");
    expect(scopedBot?.icon).toBe(botIconById.get("bot-2"));
    expect(managedProj?.icon).toBe(projectIconById.get("proj-1"));
    expect(managedProj?.disabled).toBeUndefined();
    expect(unmanagedProj?.icon).toBe(projectIconById.get("proj-2"));
    expect(unmanagedProj?.disabled).toBe(true);
    expect(unmanagedProj?.disabledReason).toBe("当前项目不属于当前 Bot 管辖");

    const ownSchedule = scopedRecipients.find((r) => r.id === "botvis-schedule:sched-enabled");
    const otherBotSchedule = scopedRecipients.find(
      (r) => r.id === "botvis-schedule:sched-other-bot",
    );
    expect(ownSchedule?.disabled).toBeUndefined();
    expect(otherBotSchedule?.disabled).toBe(true);
    expect(otherBotSchedule?.disabledReason).toBe("当前定时任务不属于当前 Bot 管辖");
  });

  it("treats botvis:conv:* as Bot mode but botvis:task:* as a Project View thread", () => {
    expect(isBotModeThreadId("botvis:conv:conv-1")).toBe(true);
    expect(isBotModeThreadId("botvis:draft:bot-1")).toBe(true);
    expect(isBotModeThreadId("botvis:task:task_123")).toBe(false);
    expect(isBotModeThreadId("a56254f2-916c-4adc-92d7-c4ae81d20f8d")).toBe(false);
  });
});
