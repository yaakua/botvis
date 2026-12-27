import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveThreadBotBadge } from "../botvis/projectSessions.logic";
import type { BotRosterItem } from "../botvis/types";
import type { HomeProjectScope } from "./homeThreadList";
import {
  buildProjectFilterOptions,
  filterProjectFilterOptions,
  sortProjectFilterOptions,
  summarizeBotFilterOption,
} from "./projectFilterSheet.logic";

const ENV_ID = "env-1" as EnvironmentId;
const NOW = "2026-12-10T12:00:00.000Z";

function makeProject(id: string, title: string, workspaceRoot: string): EnvironmentProject {
  return {
    environmentId: ENV_ID,
    id: id as ProjectId,
    title,
    workspaceRoot,
    defaultModelSelection: null,
    scripts: [],
    createdAt: NOW,
    updatedAt: NOW,
  } as unknown as EnvironmentProject;
}

function makeThread(
  id: string,
  projectId: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    environmentId: ENV_ID,
    id: id as ThreadId,
    projectId: projectId as ProjectId,
    title: id,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    deletedAt: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    pinnedAt: null,
    lastVisitedAt: NOW,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: null,
    latestRun: null,
    lineage: null,
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

describe("projectFilterSheet.logic", () => {
  it("builds project filter options with counts, icons metadata, and scratch flag", () => {
    const botvis = makeProject("p-botvis", "botvis", "/Users/dev/workspace/botvis");
    const scratch = makeProject("p-scratch", "No project", "/Users/dev/.botvis/scratch");
    const scopes: HomeProjectScope[] = [
      {
        key: "env-1:p-botvis",
        title: "botvis",
        representative: botvis,
        projects: [botvis],
        projectRefs: [{ environmentId: ENV_ID, projectId: botvis.id }],
        pinned: false,
        archived: false,
      },
      {
        key: "scratch",
        title: "无项目",
        representative: scratch,
        projects: [scratch],
        projectRefs: [{ environmentId: ENV_ID, projectId: scratch.id }],
        pinned: false,
        archived: false,
      },
    ];

    const threads = [
      makeThread("t-run", "p-botvis", {
        runtime: { status: "running", activeRunId: "r-1" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread("t-input", "p-botvis", { hasPendingUserInput: true }),
      makeThread("t-unread", "p-botvis", {
        latestRun: {
          runId: "r-2",
          status: "completed",
          completedAt: "2026-12-10T11:55:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
        lastVisitedAt: "2026-12-10T11:00:00.000Z",
      }),
      makeThread("t-archived", "p-botvis", { archivedAt: NOW }),
      makeThread("t-scratch", "p-scratch"),
    ];

    const options = buildProjectFilterOptions({
      scopes,
      threads,
      scratchRootsByEnv: new Map([[String(ENV_ID), "/Users/dev/.botvis/scratch"]]),
      now: NOW,
    });

    expect(options).toHaveLength(2);
    expect(options[0]).toMatchObject({
      key: "env-1:p-botvis",
      label: "botvis",
      isScratch: false,
      sessionCount: 3,
      activeCount: 1,
      abnormalCount: 1,
      unreadCount: 1,
    });
    expect(options[0]?.representative).toBe(botvis);
    expect(options[1]).toMatchObject({
      key: "scratch",
      label: "无项目",
      isScratch: true,
      sessionCount: 1,
    });

    expect(filterProjectFilterOptions(options, "bot").map((item) => item.key)).toEqual([
      "env-1:p-botvis",
    ]);
    expect(
      filterProjectFilterOptions(options, "/workspace/botvis").map((item) => item.key),
    ).toEqual(["env-1:p-botvis"]);
    expect(filterProjectFilterOptions(options, "missing")).toEqual([]);
    expect(
      sortProjectFilterOptions([
        { key: "idle", label: "Idle", sessionCount: 0, activeCount: 0 },
        { key: "has-sessions", label: "Recent", sessionCount: 2, activeCount: 0 },
        { key: "running", label: "Running", sessionCount: 2, activeCount: 1 },
        { key: "unread", label: "Unread", sessionCount: 2, unreadCount: 1 },
        { key: "approval", label: "Approval", sessionCount: 2, abnormalCount: 1 },
      ]).map((item) => item.key),
    ).toEqual(["approval", "unread", "running", "has-sessions", "idle"]);
  });

  it("resolves bot icon and name for bot-generated sessions and falls back gracefully", () => {
    const bot = {
      id: "bot-seo",
      name: "新站总负责人",
      avatar: "preset:rocket",
      enabled: true,
      unread: 0,
      needsAction: 0,
      approvals: 0,
      running: 0,
      waiting: 0,
      lastRunStatus: null,
    } as BotRosterItem;

    const botThread = makeThread("botvis:conv:conv-123", "botvis-chat-project");
    expect(
      resolveThreadBotBadge({
        thread: botThread,
        project: null,
        bots: [bot],
        conversations: [{ id: "conv-123", botId: "bot-seo" }],
      }),
    ).toEqual({
      id: "bot-seo",
      name: "新站总负责人",
      avatar: "preset:rocket",
    });

    expect(
      resolveThreadBotBadge({
        thread: botThread,
        project: null,
        bots: [],
        conversations: [],
      }),
    ).toEqual({
      id: "bot",
      name: "Bot",
      avatar: null,
    });

    const regularProject = makeProject("p-botvis", "botvis", "/Users/dev/workspace/botvis");
    expect(
      resolveThreadBotBadge({
        thread: makeThread("thread-normal", "p-botvis"),
        project: regularProject,
        bots: [bot],
        conversations: [{ id: "conv-123", botId: "bot-seo" }],
      }),
    ).toBeNull();
  });

  it("summarizes Bot conversation counts for the unified project/Bot filter sheet", () => {
    const summary = summarizeBotFilterOption({
      threads: [
        makeThread("botvis:conv:c-run", "botvis-chat-project", {
          runtime: { status: "running", activeRunId: "r-1" } as EnvironmentThreadShell["runtime"],
        }),
        makeThread("botvis:conv:c-approval", "botvis-chat-project", {
          hasPendingApprovals: true,
        }),
        makeThread("botvis:conv:c-idle", "botvis-chat-project"),
        makeThread("proj-thread", "p-botvis", {
          runtime: { status: "running", activeRunId: "r-2" } as EnvironmentThreadShell["runtime"],
        }),
      ],
      now: NOW,
    });

    expect(summary).toEqual({
      sessionCount: 3,
      activeCount: 1,
      abnormalCount: 1,
      unreadCount: 0,
    });
  });
});
