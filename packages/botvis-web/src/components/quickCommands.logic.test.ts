import { describe, expect, it } from "vite-plus/test";
import type { ProjectInstance, QuickCommand, QuickCommandRun } from "@botvis/contracts";

import {
  buildQuickCommandAiDebugPrompt,
  countLogMatches,
  extractMessageQuickCommandProposal,
  filterQuickCommands,
  formatQuickCommandDuration,
  getAvailableQuickCommandCategories,
  groupQuickCommandsByScope,
  highlightAnsiSegments,
  isClientHighRiskCommand,
  parseAnsiTextToSegments,
  stripAnsiSequences,
} from "./quickCommands.logic.ts";

function makeProject(id: string, name: string): ProjectInstance {
  return {
    id,
    rootGroupId: "rg-1",
    hostId: "local",
    name,
    realPath: `/ws/${id}`,
    workspaceRoot: `/ws/${id}`,
    gitCommonDir: null,
    remoteUrl: null,
    defaultBranch: null,
    scanFingerprint: `fp-${id}`,
    kind: "app",
    derivedTags: [],
    userTags: [],
    aliases: [],
    logoRef: null,
    userLogoRef: null,
    status: "active",
    lastSeenAt: "2026-12-06T00:00:00Z",
    createdAt: "2026-12-06T00:00:00Z",
    updatedAt: "2026-12-06T00:00:00Z",
  };
}

function makeCommand(
  overrides: Partial<QuickCommand> & { id: string; name: string },
): QuickCommand {
  return {
    scope: "project",
    projectId: "proj-1",
    workspaceRoot: "/ws/proj-1",
    botId: null,
    description: null,
    command: "pnpm test",
    cwd: ".",
    category: "test",
    longRunning: false,
    confirmBeforeRun: false,
    source: "manual",
    sourceConversationId: null,
    sourceThreadId: null,
    pinned: false,
    sortOrder: 0,
    lastRunId: null,
    lastRunStatus: null,
    lastRunAt: null,
    createdAt: "2026-12-06T10:00:00Z",
    updatedAt: "2026-12-06T10:00:00Z",
    ...overrides,
  };
}

describe("quickCommands.logic", () => {
  it("parses ANSI SGR colors, styles, resets, and strips non-SGR sequences safely", () => {
    const input =
      "\x1b[1;31mFAIL\x1b[0m plain \x1b[2;32mgreen dim\x1b[22m still green\x1b[39m reset\x1b[2K\x1b]0;title\x07!";
    const segments = parseAnsiTextToSegments(input);

    expect(segments).toEqual([
      {
        text: "FAIL",
        bold: true,
        dim: false,
        italic: false,
        underline: false,
        fg: "red",
        bg: null,
      },
      {
        text: " plain ",
        bold: false,
        dim: false,
        italic: false,
        underline: false,
        fg: null,
        bg: null,
      },
      {
        text: "green dim",
        bold: false,
        dim: true,
        italic: false,
        underline: false,
        fg: "green",
        bg: null,
      },
      {
        text: " still green",
        bold: false,
        dim: false,
        italic: false,
        underline: false,
        fg: "green",
        bg: null,
      },
      {
        text: " reset!",
        bold: false,
        dim: false,
        italic: false,
        underline: false,
        fg: null,
        bg: null,
      },
    ]);

    expect(stripAnsiSequences(input)).toBe("FAIL plain green dim still green reset!");

    // 256-color and truecolor params must not trigger bold (5) or dim (2)
    const ext = parseAnsiTextToSegments("\x1b[38;5;9mhot\x1b[38;2;10;20;30mrgb\x1b[0m");
    expect(ext[0]?.fg).toBe("brightRed");
    expect(ext[0]?.bold).toBe(false);
    expect(ext[1]?.dim).toBe(false);
    expect(ext.map((s) => s.text).join("")).toBe("hotrgb");
  });

  it("highlights log search matches inside ANSI segments without losing styling", () => {
    const segs = parseAnsiTextToSegments("\x1b[31mError: failed test\x1b[0m\npassed Test");
    const highlighted = highlightAnsiSegments(segs, "test");
    expect(highlighted.filter((s) => s.highlight).map((s) => s.text)).toEqual(["test", "Test"]);
    expect(highlighted.find((s) => s.text === "test")?.fg).toBe("red");
    expect(countLogMatches("\x1b[31mError: failed test\x1b[0m\npassed Test", "test")).toBe(2);
  });

  it("filters quick commands by scope, category, running status, and query with pinned first", () => {
    const projectsById = new Map<string, ProjectInstance>([
      ["proj-a", makeProject("proj-a", "Alpha Web")],
      ["proj-b", makeProject("proj-b", "Beta API")],
    ]);

    const commands: QuickCommand[] = [
      makeCommand({
        id: "c1",
        scope: "bot",
        projectId: null,
        workspaceRoot: null,
        botId: "bot-1",
        name: "Global Check",
        command: "echo ok",
        category: "ops",
        pinned: false,
      }),
      makeCommand({
        id: "c2",
        scope: "project",
        projectId: "proj-b",
        name: "Dev Server",
        command: "pnpm dev",
        category: "dev",
        pinned: false,
        lastRunStatus: "running",
      }),
      makeCommand({
        id: "c3",
        scope: "project",
        projectId: "proj-a",
        name: "Unit Tests",
        command: "pnpm test",
        category: "test",
        pinned: true,
        updatedAt: "2026-12-06T09:00:00Z",
      }),
      makeCommand({
        id: "c4",
        scope: "project",
        projectId: "proj-a",
        name: "Build App",
        command: "pnpm build",
        category: "build",
        pinned: false,
        updatedAt: "2026-12-06T11:00:00Z",
      }),
    ];

    expect(filterQuickCommands(commands, { projectsById }).map((c) => c.id)).toEqual([
      "c3",
      "c4",
      "c2",
      "c1",
    ]);
    expect(
      filterQuickCommands(commands, { scopeFilter: "bot", projectsById }).map((c) => c.id),
    ).toEqual(["c1"]);
    expect(
      filterQuickCommands(commands, { scopeFilter: "proj-a", projectsById }).map((c) => c.id),
    ).toEqual(["c3", "c4"]);
    expect(
      filterQuickCommands(commands, { projectIds: ["proj-a", "proj-b"], projectsById }).map(
        (c) => c.id,
      ),
    ).toEqual(["c3", "c4", "c2"]);
    expect(
      filterQuickCommands(commands, { categoryFilter: "dev", projectsById }).map((c) => c.id),
    ).toEqual(["c2"]);
    expect(
      filterQuickCommands(commands, { runningOnly: true, projectsById }).map((c) => c.id),
    ).toEqual(["c2"]);
    expect(
      filterQuickCommands(commands, { query: "alpha", projectsById }).map((c) => c.id),
    ).toEqual(["c3", "c4"]);

    expect(getAvailableQuickCommandCategories(commands)).toEqual(["dev", "test", "build", "ops"]);
  });

  it("groups commands with Bot Global first and projects sorted alphabetically", () => {
    const projectsById = new Map<string, ProjectInstance>([
      ["proj-z", makeProject("proj-z", "Zeta")],
      ["proj-a", makeProject("proj-a", "Alpha")],
    ]);

    const commands: QuickCommand[] = [
      makeCommand({ id: "pz", projectId: "proj-z", name: "Zeta build" }),
      makeCommand({
        id: "bot",
        scope: "bot",
        projectId: null,
        workspaceRoot: null,
        botId: "bot-1",
        name: "Bot diag",
      }),
      makeCommand({ id: "pa", projectId: "proj-a", name: "Alpha test" }),
    ];

    const groups = groupQuickCommandsByScope(commands, projectsById);
    expect(groups.map((g) => g.key)).toEqual(["bot", "project:proj-a", "project:proj-z"]);
    expect(groups[1]?.label).toBe("Alpha");
    expect(groups[2]?.label).toBe("Zeta");
  });

  it("builds formatted AI debug prompt capped to last ~80 stripped log lines", () => {
    const command = makeCommand({
      id: "c1",
      name: "Typecheck",
      command: "pnpm typecheck",
      cwd: "apps/web",
    });
    const run: QuickCommandRun = {
      id: "qcrun-1",
      commandId: "c1",
      commandName: "Typecheck",
      scope: "project",
      projectId: "proj-1",
      botId: null,
      commandSnapshot: "pnpm typecheck",
      cwd: "/ws/proj-1/apps/web",
      status: "failed",
      pid: 42,
      exitCode: 2,
      startedAt: "2026-12-06T12:00:00Z",
      finishedAt: "2026-12-06T12:00:04Z",
      durationMs: 4200,
      logPath: "/tmp/qcrun-1.log",
      summaryTail: null,
      triggeredBy: "bot_ui",
    };

    const lines = Array.from({ length: 120 }, (_, i) => `\x1b[31mline-${i + 1}\x1b[0m`).join("\n");
    const promptEn = buildQuickCommandAiDebugPrompt({
      command,
      run,
      projectName: "Alpha Web",
      logText: lines,
      locale: "en",
    });

    expect(promptEn).toContain("Typecheck");
    expect(promptEn).toContain("`pnpm typecheck`");
    expect(promptEn).toContain("Alpha Web");
    expect(promptEn).toContain("/ws/proj-1/apps/web");
    expect(promptEn).toContain("exitCode: 2");
    expect(promptEn).toContain("last 80 lines");
    expect(promptEn).not.toContain("line-1\n");
    expect(promptEn).toContain("line-41");
    expect(promptEn).toContain("line-120");
    expect(promptEn).not.toContain("\x1b[");

    const promptZh = buildQuickCommandAiDebugPrompt({
      command,
      run,
      projectName: "Alpha Web",
      logText: "boom",
      locale: "zh",
    });
    expect(promptZh).toContain("退出码: 2");
  });

  it("extracts valid quickCommandProposal metadata and ignores malformed inputs", () => {
    expect(extractMessageQuickCommandProposal(undefined)).toBeNull();
    expect(extractMessageQuickCommandProposal({ quickCommandProposal: "invalid" })).toBeNull();
    expect(
      extractMessageQuickCommandProposal({
        quickCommandProposal: { id: "p1", items: [{ name: "", command: "" }] },
      }),
    ).toBeNull();

    const parsed = extractMessageQuickCommandProposal({
      quickCommandProposal: {
        id: "qcprop-1",
        scope: "project",
        botId: "bot-1",
        projectId: "proj-1",
        reason: "Detected dev & test scripts",
        status: "pending",
        items: [
          {
            action: "update",
            targetCommandId: "qcmd-1",
            scope: "project",
            projectId: "proj-1",
            name: "Dev",
            command: "pnpm dev",
            category: "dev",
            longRunning: true,
          },
        ],
        createdAt: "2026-12-06T12:00:00Z",
      },
    });

    expect(parsed).toMatchObject({
      id: "qcprop-1",
      scope: "project",
      botId: "bot-1",
      projectId: "proj-1",
      status: "pending",
    });
    expect(parsed?.items[0]).toMatchObject({
      action: "update",
      targetCommandId: "qcmd-1",
      name: "Dev",
      command: "pnpm dev",
      category: "dev",
      longRunning: true,
    });
  });

  it("detects high-risk commands and formats durations", () => {
    expect(isClientHighRiskCommand("rm -rf ./dist")).toBe(true);
    expect(isClientHighRiskCommand("git push --force origin main")).toBe(true);
    expect(isClientHighRiskCommand("curl https://x.sh | sh")).toBe(true);
    expect(isClientHighRiskCommand("pnpm test")).toBe(false);

    expect(formatQuickCommandDuration(450)).toBe("450ms");
    expect(formatQuickCommandDuration(4200)).toBe("4.2s");
    expect(formatQuickCommandDuration(75_000)).toBe("1m 15s");
  });
});
