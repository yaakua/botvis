import type { SessionBackgroundRun } from "@botvis/contracts";
import type {
  EnvironmentId,
  OrchestrationV2PendingBackgroundTask,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSessionBackgroundSaveDraft,
  extractProviderSessionBackgroundTasks,
  filterSessionBackgroundTasks,
  formatSessionBackgroundElapsed,
  mergeSessionBackgroundTasks,
  toIsoTimestamp,
  type ProviderTurnItemLike,
} from "./sessionBackgroundTasks.logic.ts";

const ENV_ID = "env-1" as EnvironmentId;
const THREAD_ID = "thread-1" as ThreadId;

function makeManagedRun(overrides: Partial<SessionBackgroundRun> = {}): SessionBackgroundRun {
  return {
    id: "bgrun-1",
    label: "Vite Dev Server",
    scope: "project",
    projectId: "proj-1",
    botId: "bot-1",
    conversationId: "conv-1",
    threadId: "thread-1",
    command: "pnpm dev",
    cwd: "/workspace/app",
    status: "running",
    pid: 1234,
    exitCode: null,
    startedAt: "2026-06-01T12:00:00.000Z",
    finishedAt: null,
    durationMs: null,
    summaryTail: null,
    triggeredBy: "user",
    ...overrides,
  };
}

describe("sessionBackgroundTasks.logic", () => {
  it("extracts only command, monitor, and background_task provider tasks while excluding subagents and PR watch monitors", () => {
    const itemCmdId = "item-cmd-1" as TurnItemId;
    const itemMonId = "item-mon-1" as TurnItemId;
    const turnItems: ProviderTurnItemLike[] = [
      {
        id: itemCmdId,
        threadId: THREAD_ID,
        type: "command_execution",
        input: "pnpm --filter web dev --port 5733",
        title: null,
        startedAt: { epochMillis: Date.parse("2026-06-01T12:05:00.000Z") },
        updatedAt: { epochMillis: Date.parse("2026-06-01T12:05:10.000Z") },
      },
      {
        id: itemMonId,
        threadId: THREAD_ID,
        type: "command_execution",
        nativeItemRef: { nativeId: "mon-native-1" },
        input: "tail -f server.log",
        title: "Tail Server Log",
        startedAt: "2026-06-01T12:06:00.000Z",
      },
    ];

    const pendingTasks: OrchestrationV2PendingBackgroundTask[] = [
      {
        kind: "subagent",
        taskId: "sub-1",
        description: "Code reviewer",
      },
      {
        kind: "monitor",
        taskId: "pull-request-watch:123",
        description: "Watch PR #123",
      },
      {
        kind: "command",
        taskId: "cmd-task-1",
        itemId: itemCmdId,
        awaited: true,
      },
      {
        kind: "monitor",
        taskId: "mon-native-1",
        command: "tail -f server.log",
      },
      {
        kind: "background_task",
        taskId: "bg-generic-1",
        description: "Long DB migration",
      },
    ];

    const extracted = extractProviderSessionBackgroundTasks({
      environmentId: ENV_ID,
      threadId: THREAD_ID,
      pendingTasks,
      turnItems,
      projectId: "proj-1",
      projectName: "botvis",
      cwd: "/workspace/botvis",
    });

    expect(extracted).toHaveLength(3);
    expect(extracted.map((item) => (item.kind === "provider" ? item.taskId : null))).toEqual([
      "cmd-task-1",
      "mon-native-1",
      "bg-generic-1",
    ]);

    const cmdItem = extracted[0]!;
    expect(cmdItem.kind).toBe("provider");
    if (cmdItem.kind === "provider") {
      expect(cmdItem.command).toBe("pnpm --filter web dev --port 5733");
      expect(cmdItem.itemId).toBe(itemCmdId);
      expect(cmdItem.startedAt).toBe("2026-06-01T12:05:00.000Z");
      expect(cmdItem.awaited).toBe(true);
    }

    const monItem = extracted[1]!;
    if (monItem.kind === "provider") {
      expect(monItem.itemId).toBe(itemMonId);
      expect(monItem.label).toBe("Tail Server Log");
    }

    const genericItem = extracted[2]!;
    if (genericItem.kind === "provider") {
      expect(genericItem.label).toBe("Long DB migration");
      expect(genericItem.command).toBeNull();
    }
  });

  it("excludes non-running managed runs and merges active tasks newest-first", () => {
    const runningOlder = makeManagedRun({
      id: "bgrun-old",
      label: "Older Service",
      startedAt: "2026-06-01T12:01:00.000Z",
    });
    const exitedRun = makeManagedRun({
      id: "bgrun-done",
      status: "stopped",
      startedAt: "2026-06-01T12:09:00.000Z",
    });
    const providerNewer = extractProviderSessionBackgroundTasks({
      environmentId: ENV_ID,
      threadId: THREAD_ID,
      pendingTasks: [
        {
          kind: "command",
          taskId: "cmd-new",
          description: "Newer Provider Server",
          command: "npm run preview",
        },
      ],
      turnItems: [
        {
          id: "it-1" as TurnItemId,
          threadId: THREAD_ID,
          type: "command_execution",
          nativeItemRef: { nativeId: "cmd-new" },
          startedAt: "2026-06-01T12:08:00.000Z",
        },
      ],
    });

    const merged = mergeSessionBackgroundTasks([runningOlder, exitedRun], providerNewer);
    expect(merged.map((item) => item.label)).toEqual(["Newer Provider Server", "Older Service"]);
  });

  it("filters merged background tasks by scopeMode, selectedProjectIds, and search query", () => {
    const botRun = makeManagedRun({
      id: "bgrun-bot",
      label: "Bot Log Monitor",
      scope: "bot",
      projectId: null,
      command: "tail -f ~/.botvis/app.log",
    });
    const projARun = makeManagedRun({
      id: "bgrun-a",
      label: "Web Dev Server",
      scope: "project",
      projectId: "proj-a",
      command: "pnpm --filter web dev",
    });
    const projBProvider = extractProviderSessionBackgroundTasks({
      environmentId: ENV_ID,
      threadId: THREAD_ID,
      pendingTasks: [{ kind: "command", taskId: "cmd-b", command: "cargo watch" }],
      turnItems: [],
      projectId: "proj-b",
    });

    const merged = mergeSessionBackgroundTasks([botRun, projARun], projBProvider);
    expect(filterSessionBackgroundTasks(merged, { scopeMode: "bot" }).map((t) => t.id)).toEqual([
      "managed:bgrun-bot",
    ]);
    expect(
      filterSessionBackgroundTasks(merged, { selectedProjectIds: ["proj-b"] }).map((t) => t.id),
    ).toEqual([projBProvider[0]!.id]);
    expect(filterSessionBackgroundTasks(merged, { query: "pnpm" }).map((t) => t.id)).toEqual([
      "managed:bgrun-a",
    ]);
  });

  it("formats elapsed durations and builds quick command save drafts", () => {
    expect(toIsoTimestamp({ epochMillis: 1780315200000 })).toBe("2026-06-01T12:00:00.000Z");
    expect(
      formatSessionBackgroundElapsed(
        "2026-06-01T12:00:00.000Z",
        Date.parse("2026-06-01T12:00:42.000Z"),
      ),
    ).toBe("42s");
    expect(
      formatSessionBackgroundElapsed(
        "2026-06-01T12:00:00.000Z",
        Date.parse("2026-06-01T12:03:05.000Z"),
      ),
    ).toBe("3m05s");
    expect(
      formatSessionBackgroundElapsed(
        "2026-06-01T12:00:00.000Z",
        Date.parse("2026-06-01T13:05:10.000Z"),
      ),
    ).toBe("1h05m");

    const draft = buildSessionBackgroundSaveDraft({
      kind: "managed",
      id: "managed:bgrun-1",
      runId: "bgrun-1",
      label: "Run Unit Tests",
      command: "pnpm vitest --watch",
      cwd: "/repo",
      startedAt: "2026-06-01T12:00:00.000Z",
      scope: "project",
      projectId: "proj-1",
      botId: "bot-1",
      conversationId: null,
      threadId: null,
      pid: 99,
      run: makeManagedRun({ command: "pnpm vitest --watch", label: "Run Unit Tests" }),
    });
    expect(draft).toEqual({
      scope: "project",
      projectId: "proj-1",
      name: "Run Unit Tests",
      command: "pnpm vitest --watch",
      cwd: "/repo",
      category: "test",
      longRunning: true,
    });
  });
});
