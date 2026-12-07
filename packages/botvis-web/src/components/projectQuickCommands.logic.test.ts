import type { QuickCommand, QuickCommandProposal, QuickCommandRun } from "@botvis/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  clearProjectQuickCommandFocus,
  collectImportableProjectScripts,
  countRunningQuickCommands,
  filterToProjectQuickCommandProposals,
  filterToProjectQuickCommands,
  focusProjectBackgroundTask,
  focusProjectQuickCommand,
  getProjectQuickCommandFocusSnapshot,
  inferQuickCommandCategoryFromScript,
  resolveSelectedProjectQuickCommand,
  subscribeProjectQuickCommandFocus,
} from "./projectQuickCommands.logic.ts";

function makeCommand(overrides: Partial<QuickCommand> = {}): QuickCommand {
  return {
    id: overrides.id ?? "qcmd-1",
    scope: overrides.scope ?? "project",
    projectId: overrides.projectId ?? "proj-1",
    workspaceRoot: overrides.workspaceRoot ?? "/work/app",
    botId: overrides.botId ?? null,
    name: overrides.name ?? "Run Tests",
    description: overrides.description ?? null,
    command: overrides.command ?? "pnpm test",
    cwd: overrides.cwd ?? null,
    category: overrides.category ?? "test",
    longRunning: overrides.longRunning ?? false,
    confirmBeforeRun: overrides.confirmBeforeRun ?? false,
    source: overrides.source ?? "manual",
    sourceConversationId: overrides.sourceConversationId ?? null,
    sourceThreadId: overrides.sourceThreadId ?? null,
    pinned: overrides.pinned ?? false,
    sortOrder: overrides.sortOrder ?? 0,
    lastRunId: overrides.lastRunId ?? null,
    lastRunStatus: overrides.lastRunStatus ?? null,
    lastRunAt: overrides.lastRunAt ?? null,
    createdAt: overrides.createdAt ?? "2026-12-06T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-06T00:00:00.000Z",
  };
}

function makeRun(overrides: Partial<QuickCommandRun> = {}): QuickCommandRun {
  return {
    id: overrides.id ?? "qcrun-1",
    commandId: overrides.commandId ?? "qcmd-1",
    commandName: overrides.commandName ?? "Run Tests",
    scope: overrides.scope ?? "project",
    projectId: overrides.projectId ?? "proj-1",
    botId: overrides.botId ?? null,
    commandSnapshot: overrides.commandSnapshot ?? "pnpm test",
    cwd: overrides.cwd ?? "/work/app",
    status: overrides.status ?? "running",
    pid: overrides.pid ?? 1234,
    exitCode: overrides.exitCode ?? null,
    startedAt: overrides.startedAt ?? "2026-12-06T00:00:00.000Z",
    finishedAt: overrides.finishedAt ?? null,
    durationMs: overrides.durationMs ?? null,
    logPath: overrides.logPath ?? "/tmp/qcrun-1.log",
    summaryTail: overrides.summaryTail ?? null,
    triggeredBy: overrides.triggeredBy ?? "project_ui",
  };
}

function makeProposal(overrides: Partial<QuickCommandProposal> = {}): QuickCommandProposal {
  return {
    id: overrides.id ?? "qprop-1",
    scope: overrides.scope ?? "project",
    botId: overrides.botId ?? null,
    conversationId: overrides.conversationId ?? null,
    threadId: overrides.threadId ?? "thread-1",
    projectId: overrides.projectId ?? "proj-1",
    workspaceRoot: overrides.workspaceRoot ?? "/work/app",
    messageId: overrides.messageId ?? null,
    reason: overrides.reason ?? null,
    items: overrides.items ?? [
      {
        action: "create",
        scope: "project",
        name: "Lint",
        command: "pnpm lint",
        category: "lint",
      },
    ],
    status: overrides.status ?? "pending",
    createdAt: overrides.createdAt ?? "2026-12-06T00:00:00.000Z",
    resolvedAt: overrides.resolvedAt ?? null,
  };
}

describe("projectQuickCommands focus store", () => {
  it("notifies thread-scoped subscribers and clears cleanly", () => {
    const threadKey = "env-1:thread-focus-test";
    clearProjectQuickCommandFocus(threadKey);
    expect(getProjectQuickCommandFocusSnapshot(threadKey)).toBeNull();

    let notifications = 0;
    const unsubscribe = subscribeProjectQuickCommandFocus(threadKey, () => {
      notifications += 1;
    });

    focusProjectQuickCommand(threadKey, { commandId: "qcmd-a", runId: "qcrun-10" });
    const first = getProjectQuickCommandFocusSnapshot(threadKey);
    expect(first).toMatchObject({ commandId: "qcmd-a", runId: "qcrun-10" });
    expect(notifications).toBe(1);

    focusProjectQuickCommand(threadKey, { commandId: "qcmd-b" });
    const second = getProjectQuickCommandFocusSnapshot(threadKey);
    expect(second).toMatchObject({ commandId: "qcmd-b", runId: null });
    expect(second?.seq).toBeGreaterThan(first!.seq);
    expect(notifications).toBe(2);

    clearProjectQuickCommandFocus(threadKey);
    expect(getProjectQuickCommandFocusSnapshot(threadKey)).toBeNull();
    expect(notifications).toBe(3);

    focusProjectBackgroundTask(threadKey, "managed:bgrun-42");
    const bgFocus = getProjectQuickCommandFocusSnapshot(threadKey);
    expect(bgFocus).toMatchObject({
      kind: "background",
      backgroundTaskId: "managed:bgrun-42",
    });
    expect(notifications).toBe(4);
    clearProjectQuickCommandFocus(threadKey);

    unsubscribe();
    focusProjectQuickCommand(threadKey, { commandId: "qcmd-c" });
    expect(notifications).toBe(5);
    clearProjectQuickCommandFocus(threadKey);
  });
});

describe("projectQuickCommands selection & isolation", () => {
  it("isolates commands and proposals to project scope", () => {
    const commands = filterToProjectQuickCommands([
      makeCommand({ id: "bot-1", scope: "bot", projectId: null, workspaceRoot: null, botId: "b1" }),
      makeCommand({ id: "proj-unpinned", scope: "project", pinned: false }),
      makeCommand({ id: "proj-pinned", scope: "project", pinned: true }),
    ]);
    expect(commands.map((c) => c.id)).toEqual(["proj-pinned", "proj-unpinned"]);

    const proposals = filterToProjectQuickCommandProposals([
      makeProposal({ id: "p-bot", scope: "bot", status: "pending" }),
      makeProposal({ id: "p-done", scope: "project", status: "confirmed" }),
      makeProposal({ id: "p-ok", scope: "project", status: "pending" }),
    ]);
    expect(proposals.map((p) => p.id)).toEqual(["p-ok"]);
  });

  it("auto-selects focused command, then running command, then latest run command, then first", () => {
    const cmd1 = makeCommand({
      id: "cmd-1",
      lastRunId: "run-old",
      lastRunAt: "2026-12-06T01:00:00.000Z",
    });
    const cmd2 = makeCommand({
      id: "cmd-2",
      lastRunId: "run-newer",
      lastRunAt: "2026-12-06T02:00:00.000Z",
    });
    const cmd3 = makeCommand({ id: "cmd-3" });

    // Focused wins when present in commands
    expect(
      resolveSelectedProjectQuickCommand({
        commands: [cmd1, cmd2, cmd3],
        activeRuns: [],
        focused: { commandId: "cmd-3", runId: "run-explicit", seq: 1 },
      }),
    ).toEqual({ command: cmd3, initialRunId: "run-explicit" });

    // Running command wins over latest run when focus is null or missing
    const activeRun = makeRun({ id: "run-live", commandId: "cmd-1", status: "running" });
    expect(
      resolveSelectedProjectQuickCommand({
        commands: [cmd1, cmd2, cmd3],
        activeRuns: [activeRun],
        focused: { commandId: "deleted-cmd", runId: null, seq: 2 },
      }),
    ).toEqual({ command: cmd1, initialRunId: "run-live" });

    // Most recently run wins when nothing is focused or running
    expect(
      resolveSelectedProjectQuickCommand({
        commands: [cmd1, cmd2, cmd3],
        activeRuns: [],
        focused: null,
      }),
    ).toEqual({ command: cmd2, initialRunId: "run-newer" });

    // Falls back to first command when none have runs
    const never1 = makeCommand({ id: "never-1" });
    const never2 = makeCommand({ id: "never-2" });
    expect(
      resolveSelectedProjectQuickCommand({
        commands: [never1, never2],
        activeRuns: [],
        focused: null,
      }),
    ).toEqual({ command: never1, initialRunId: null });

    expect(countRunningQuickCommands([cmd1, cmd2], [activeRun])).toBe(1);
  });
});

describe("collectImportableProjectScripts", () => {
  it("dedupes scripts, skips existing commands, and infers category and flags", () => {
    expect(
      inferQuickCommandCategoryFromScript({ name: "Run unit", command: "vp test", icon: "test" }),
    ).toBe("test");
    expect(
      inferQuickCommandCategoryFromScript({ name: "Check", command: "oxlint", icon: "lint" }),
    ).toBe("lint");
    expect(
      inferQuickCommandCategoryFromScript({ name: "Compile", command: "vite build", icon: "play" }),
    ).toBe("build");

    const importable = collectImportableProjectScripts({
      projectScripts: [
        { name: "Dev Server", command: "pnpm dev", icon: "play" },
        { name: "Already Saved", command: "pnpm test", icon: "test" },
      ],
      fileScripts: [
        { name: "Dev Duplicate", command: "pnpm dev", icon: "play" },
        { name: "Typecheck", command: "pnpm typecheck", icon: "lint" },
        { name: "Reset DB", command: "rm -rf ./tmp-cache", icon: "configure" },
      ],
      existingCommands: [{ command: "pnpm test" }],
    });

    expect(importable).toEqual([
      {
        name: "Dev Server",
        command: "pnpm dev",
        category: "dev",
        longRunning: true,
        confirmBeforeRun: false,
      },
      {
        name: "Typecheck",
        command: "pnpm typecheck",
        category: "lint",
        longRunning: false,
        confirmBeforeRun: false,
      },
      {
        name: "Reset DB",
        command: "rm -rf ./tmp-cache",
        category: "custom",
        longRunning: false,
        confirmBeforeRun: true,
      },
    ]);
  });
});
