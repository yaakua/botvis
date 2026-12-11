import { describe, expect, it } from "vite-plus/test";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";

import {
  buildInterruptedTaskRestartPayload,
  buildRunningTasksState,
  reconcileInterruptedTasks,
} from "./InterruptedTasksCoordinator.logic.ts";

const ENV_ID = "env-local" as EnvironmentId;
const PROJECT_ID = "proj-1" as ProjectId;

function makeProject(overrides: Partial<EnvironmentProject> = {}): EnvironmentProject {
  return {
    id: PROJECT_ID,
    environmentId: ENV_ID,
    title: "Botvis",
    cwd: "/workspace/botvis",
    ...overrides,
  } as EnvironmentProject;
}

function makeThread(overrides: Partial<EnvironmentThreadShell> = {}): EnvironmentThreadShell {
  return {
    id: "thread-1" as ThreadId,
    environmentId: ENV_ID,
    projectId: PROJECT_ID,
    title: "Implement recovery modal",
    archivedAt: null,
    updatedAt: "2026-12-08T10:00:00.000Z",
    runtimeMode: "full-access",
    lineage: {
      relationshipToParent: "root",
      parentThreadId: null,
      sideChat: false,
    },
    runtime: {
      status: "running",
      activeRunId: "run-1" as RunId,
      activityStartedAt: "2026-12-08T10:00:00.000Z",
    },
    latestRun: {
      runId: "run-1" as RunId,
      status: "running",
      completedAt: null,
    },
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

const t = (en: string, _zh: string) => en;

describe("InterruptedTasksCoordinator.logic", () => {
  it("collects active top-level threads and filters subagents, archived, and idle threads", () => {
    const runningThread = makeThread();
    const botThread = makeThread({
      id: "botvis:conv:bot-thread-1" as ThreadId,
      title: "Daily triage",
      runtime: {
        status: "waiting",
        activeRunId: "run-bot-1" as RunId,
        activityStartedAt: "2026-12-08T10:01:00.000Z",
      } as EnvironmentThreadShell["runtime"],
    });
    const subagentThread = makeThread({
      id: "sub-1" as ThreadId,
      lineage: {
        relationshipToParent: "subagent",
        parentThreadId: "thread-1" as ThreadId,
        sideChat: false,
      } as EnvironmentThreadShell["lineage"],
    });
    const idleThread = makeThread({
      id: "idle-1" as ThreadId,
      runtime: { status: "idle", activeRunId: null } as EnvironmentThreadShell["runtime"],
    });

    const state = buildRunningTasksState({
      threads: [
        runningThread,
        botThread,
        subagentThread,
        idleThread,
        makeThread({ id: "botvis:chat-profile:bot-1:123" as ThreadId, title: "Bot Profile" }),
      ],
      projects: [makeProject()],
      conversations: [{ id: "bot-thread-1", botId: "bot-product" }],
      confirmQuitWithRunningTasks: true,
      t,
    });

    expect(state.confirmQuitWithRunningTasks).toBe(true);
    expect(state.tasks).toHaveLength(2);
    expect(state.tasks[0]).toMatchObject({
      environmentId: ENV_ID,
      threadId: "thread-1",
      runId: "run-1",
      title: "Implement recovery modal",
      subtitle: "Botvis",
      kind: "thread",
    });
    expect(state.tasks[1]).toMatchObject({
      environmentId: ENV_ID,
      threadId: "botvis:conv:bot-thread-1",
      runId: "run-bot-1",
      title: "Daily triage",
      subtitle: "Bot conversation",
      kind: "bot",
      botId: "bot-product",
    });
    expect(state.labels?.message).toContain("2 tasks are still running");
  });

  it("reconciles saved tasks against live threads and skips already-running, archived, or missing ones", () => {
    const interruptedThread = makeThread({
      id: "thread-interrupted" as ThreadId,
      title: "Interrupted work",
      runtime: { status: "idle", activeRunId: null } as EnvironmentThreadShell["runtime"],
      latestRun: {
        runId: "run-interrupted" as RunId,
        status: "interrupted",
        completedAt: "2026-12-08T10:05:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
    });
    const alreadyRunning = makeThread({
      id: "thread-running" as ThreadId,
      title: "Already resumed",
    });
    const archived = makeThread({
      id: "thread-archived" as ThreadId,
      archivedAt: "2026-12-08T10:06:00.000Z",
      runtime: { status: "idle", activeRunId: null } as EnvironmentThreadShell["runtime"],
    });

    const recoverable = reconcileInterruptedTasks({
      savedTasks: [
        {
          environmentId: ENV_ID,
          threadId: "thread-interrupted",
          runId: "run-interrupted",
          title: "Old title",
          kind: "thread",
        },
        // Duplicate entry should be deduplicated
        {
          environmentId: ENV_ID,
          threadId: "thread-interrupted",
          runId: "run-interrupted",
          title: "Old title",
          kind: "thread",
        },
        {
          environmentId: ENV_ID,
          threadId: "thread-running",
          runId: "run-2",
          title: "Already resumed",
          kind: "thread",
        },
        {
          environmentId: ENV_ID,
          threadId: "thread-archived",
          runId: "run-3",
          title: "Archived",
          kind: "thread",
        },
        {
          environmentId: ENV_ID,
          threadId: "thread-deleted",
          runId: "run-4",
          title: "Deleted",
          kind: "thread",
        },
      ],
      interruptedAt: "2026-12-08T10:05:00.000Z",
      threads: [interruptedThread, alreadyRunning, archived],
      projects: [makeProject()],
    });

    expect(recoverable).toEqual([
      {
        key: `${ENV_ID}:thread-interrupted`,
        environmentId: ENV_ID,
        threadId: "thread-interrupted",
        runId: "run-interrupted",
        manualContinuationRunId: "run-interrupted",
        title: "Interrupted work",
        subtitle: "Botvis",
        kind: "thread",
        runtimeMode: "full-access",
        interruptedAt: "2026-12-08T10:05:00.000Z",
      },
    ]);
  });

  it("omits manualContinuationOfRunId for server-shutdown cancelled runs and resolves bot conversation identity", () => {
    const cancelledBotThread = makeThread({
      id: "botvis:conv:conv-prod-2" as ThreadId,
      title: "需求与架构设计文档",
      runtime: { status: "idle", activeRunId: null } as EnvironmentThreadShell["runtime"],
      latestRun: {
        runId: "run-cancelled-on-shutdown" as RunId,
        status: "cancelled",
        completedAt: "2026-12-09T11:22:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
    });

    const recoverable = reconcileInterruptedTasks({
      savedTasks: [
        {
          environmentId: ENV_ID,
          threadId: "botvis:conv:conv-prod-2",
          runId: "run-cancelled-on-shutdown",
          title: "需求与架构设计文档",
          kind: "bot",
        },
      ],
      threads: [cancelledBotThread],
      projects: [makeProject()],
      conversations: [{ id: "conv-prod-2", botId: "bot-product" }],
      botSubtitle: "Bot 对话",
    });

    expect(recoverable).toHaveLength(1);
    expect(recoverable[0]).toMatchObject({
      threadId: "botvis:conv:conv-prod-2",
      runId: "run-cancelled-on-shutdown",
      manualContinuationRunId: null,
      kind: "bot",
      botId: "bot-product",
      conversationId: "conv-prod-2",
    });

    expect(buildInterruptedTaskRestartPayload(recoverable[0]!, "继续之前未完成的任务。")).toEqual({
      threadId: "botvis:conv:conv-prod-2",
      text: "继续之前未完成的任务。",
      runtimeMode: "full-access",
    });
  });

  it("classifies dispatched botvis:task:* threads under real projects as project threads", () => {
    const runningTaskThread = makeThread({
      id: "botvis:task:task_e351b7bb" as ThreadId,
      projectId: "proj-1" as ProjectId,
      title: "Fix build script",
    });

    const state = buildRunningTasksState({
      threads: [runningTaskThread],
      projects: [makeProject({ id: "proj-1" as ProjectId, title: "botvis" })],
      confirmQuitWithRunningTasks: true,
      t: (en) => en,
    });

    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0]).toMatchObject({
      threadId: "botvis:task:task_e351b7bb",
      kind: "thread",
      subtitle: "botvis",
    });
  });
});
