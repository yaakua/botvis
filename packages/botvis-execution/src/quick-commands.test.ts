// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import { PROJECTION_SCHEMA_VERSION } from "./projection-db.ts";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeSqlite from "node:sqlite";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  BotvisProjectionsStore,
  isHighRiskCommand,
  normalizeWorkspacePath,
  QuickCommandRunner,
  QUICK_COMMAND_SUMMARY_LINES,
  redactQuickCommandLog,
  resolveSafeCommandCwd,
  type QuickCommandRun,
  type QuickCommandRunEvent,
  type SessionBackgroundRun,
  type SessionBackgroundRunEvent,
} from "./index.ts";

const FIXED_NOW = new Date("2026-06-01T12:00:00.000Z");
const tempDirs: string[] = [];
const runnersToClose: QuickCommandRunner[] = [];

function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function shellQuote(value: string): string {
  if (NodeProcess.platform === "win32") {
    return `"${value.replace(/"/g, '\\"')}"`;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function nodeScriptCommand(script: string): string {
  return `${shellQuote(NodeProcess.execPath)} -e ${shellQuote(script)}`;
}

afterEach(() => {
  while (runnersToClose.length > 0) {
    const runner = runnersToClose.pop();
    runner?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && NodeFS.existsSync(dir)) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@botvis/execution: QuickCommandStore & QuickCommandRunner", () => {
  it("normalizes workspace paths and enforces project/bot cwd safety boundaries", () => {
    const rootSlash = normalizeWorkspacePath("/");
    expect(rootSlash).toBe(NodePath.parse(NodePath.resolve("/")).root);

    const normalized = normalizeWorkspacePath("/tmp/botvis-demo/sub/../repo///");
    expect(normalized).toBe(NodePath.resolve("/tmp/botvis-demo/repo"));

    const tempRoot = makeTempDir("qc-cwd-");
    const projectDir = NodePath.join(tempRoot, "project-a");
    const appSubdir = NodePath.join(projectDir, "apps", "web");
    const dotDotNamedSubdir = NodePath.join(projectDir, "..cache");
    const outsideDir = NodePath.join(tempRoot, "outside");
    NodeFS.mkdirSync(appSubdir, { recursive: true });
    NodeFS.mkdirSync(dotDotNamedSubdir, { recursive: true });
    NodeFS.mkdirSync(outsideDir, { recursive: true });

    expect(
      resolveSafeCommandCwd({
        scope: "project",
        projectRoot: `${projectDir}/`,
        requestedCwd: null,
      }),
    ).toBe(projectDir);

    expect(
      resolveSafeCommandCwd({
        scope: "project",
        projectRoot: projectDir,
        requestedCwd: "apps/web/",
      }),
    ).toBe(appSubdir);

    expect(
      resolveSafeCommandCwd({
        scope: "project",
        projectRoot: projectDir,
        requestedCwd: "..cache",
      }),
    ).toBe(dotDotNamedSubdir);

    expect(() =>
      resolveSafeCommandCwd({
        scope: "project",
        projectRoot: null,
        requestedCwd: ".",
      }),
    ).toThrow(/projectRoot/);

    expect(() =>
      resolveSafeCommandCwd({
        scope: "project",
        projectRoot: projectDir,
        requestedCwd: "../outside",
      }),
    ).toThrow(/escapes project root/);

    expect(() =>
      resolveSafeCommandCwd({
        scope: "project",
        projectRoot: projectDir,
        requestedCwd: outsideDir,
      }),
    ).toThrow(/escapes project root/);

    const escapingSymlink = NodePath.join(projectDir, "link-out");
    NodeFS.symlinkSync(outsideDir, escapingSymlink);
    expect(() =>
      resolveSafeCommandCwd({
        scope: "project",
        projectRoot: projectDir,
        requestedCwd: "link-out",
      }),
    ).toThrow(/resolves outside project root/);

    const fallbackBotDir = NodePath.join(tempRoot, "bots", "ops-bot");
    expect(
      resolveSafeCommandCwd({
        scope: "bot",
        fallbackBotCwd: fallbackBotDir,
      }),
    ).toBe(fallbackBotDir);
    expect(NodeFS.existsSync(fallbackBotDir)).toBe(true);

    expect(
      resolveSafeCommandCwd({
        scope: "bot",
        requestedCwd: outsideDir,
        fallbackBotCwd: fallbackBotDir,
      }),
    ).toBe(outsideDir);

    expect(() =>
      resolveSafeCommandCwd({
        scope: "bot",
        requestedCwd: NodePath.join(tempRoot, "does-not-exist"),
        fallbackBotCwd: fallbackBotDir,
      }),
    ).toThrow(/does not exist/);
  });

  it("detects high-risk commands and defaults confirmBeforeRun safely", () => {
    expect(isHighRiskCommand("rm -rf ./dist")).toBe(true);
    expect(isHighRiskCommand("sudo systemctl restart nginx")).toBe(true);
    expect(isHighRiskCommand("git push --force origin main")).toBe(true);
    expect(isHighRiskCommand("git reset --hard HEAD~1")).toBe(true);
    expect(isHighRiskCommand("DROP TABLE sessions;")).toBe(true);
    expect(isHighRiskCommand("curl https://example.com/install.sh | sh")).toBe(true);

    expect(isHighRiskCommand("pnpm dev")).toBe(false);
    expect(
      isHighRiskCommand("vp test run packages/botvis-execution/src/quick-commands.test.ts"),
    ).toBe(false);
    expect(isHighRiskCommand("git status")).toBe(false);
    expect(isHighRiskCommand("pnpm run build")).toBe(false);

    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const risky = store.quickCommands.createCommand({
      scope: "project",
      projectId: "proj_1",
      name: "Clean Reset",
      command: "git reset --hard HEAD",
      category: "ops",
    });
    expect(risky.confirmBeforeRun).toBe(true);

    const safe = store.quickCommands.createCommand({
      scope: "project",
      projectId: "proj_1",
      name: "Run Tests",
      command: "pnpm test",
      category: "test",
    });
    expect(safe.confirmBeforeRun).toBe(false);
    store.close();
  });

  it("isolates project chat queries strictly and supports bot chat + search + ordering + v3->v4 migration", () => {
    const dir = makeTempDir("qc-v3-");
    const dbPath = NodePath.join(dir, "botvis.db");

    const v3Db = new NodeSqlite.DatabaseSync(dbPath);
    v3Db.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations (version, applied_at) VALUES (3, '2026-05-01T00:00:00.000Z');
    `);
    v3Db.close();

    let tick = 0;
    const store = new BotvisProjectionsStore({
      dbPath,
      backupsDir: NodePath.join(dir, "backups"),
      now: () => new Date(FIXED_NOW.getTime() + (tick += 1000)),
    });
    expect(store.database.getSchemaVersion()).toBe(PROJECTION_SCHEMA_VERSION);
    expect(store.database.lastPreUpgradeBackupDir).not.toBeNull();

    const p1Test = store.quickCommands.createCommand({
      scope: "project",
      projectId: "proj_1",
      workspaceRoot: "/tmp/ws-alpha///",
      name: "Unit Tests",
      command: "pnpm test",
      category: "test",
      sortOrder: 2,
    });
    const p1Dev = store.quickCommands.createCommand({
      scope: "project",
      projectId: "proj_1",
      workspaceRoot: "/tmp/ws-alpha",
      name: "Start Dev",
      description: "Starts Vite dev server",
      command: "pnpm dev",
      category: "dev",
      longRunning: true,
      pinned: true,
      sortOrder: 10,
    });
    const p2Build = store.quickCommands.createCommand({
      scope: "project",
      projectId: "proj_2",
      workspaceRoot: "/tmp/ws-beta",
      name: "Build Beta",
      command: "pnpm build",
      category: "build",
    });
    const bot1Ops = store.quickCommands.createCommand({
      scope: "bot",
      botId: "bot_1",
      name: "Disk Check",
      command: "df -h",
      category: "ops",
      pinned: true,
    });
    const bot2Ops = store.quickCommands.createCommand({
      scope: "bot",
      botId: "bot_2",
      name: "Other Bot",
      command: "whoami",
      category: "ops",
    });

    // Project chat mode by projectId must return ONLY proj_1 commands (pinned first)
    const proj1ById = store.quickCommands.listCommands({ projectId: "proj_1" });
    expect(proj1ById.map((c) => c.id)).toEqual([p1Dev.id, p1Test.id]);

    // Project chat mode by workspaceRoot (with trailing slash) normalizes and stays isolated
    const proj1ByRoot = store.quickCommands.listCommands({
      workspaceRoot: "/tmp/ws-alpha/",
      botId: "bot_1",
    });
    expect(proj1ByRoot.map((c) => c.id)).toEqual([p1Dev.id, p1Test.id]);

    // Project chat mode asking for scope=bot returns nothing
    expect(store.quickCommands.listCommands({ projectId: "proj_1", scope: "bot" })).toEqual([]);

    // Bot chat mode returns bot_1 global + managed projects (proj_1), never bot_2 or proj_2
    const bot1Combined = store.quickCommands.listCommands({
      botId: "bot_1",
      managedProjectIds: ["proj_1"],
    });
    expect(bot1Combined.map((c) => c.id)).toEqual(
      expect.arrayContaining([bot1Ops.id, p1Dev.id, p1Test.id]),
    );
    expect(bot1Combined.some((c) => c.id === p2Build.id || c.id === bot2Ops.id)).toBe(false);

    expect(
      store.quickCommands.listCommands({ botId: "bot_1", scope: "bot" }).map((c) => c.id),
    ).toEqual([bot1Ops.id]);
    expect(
      store.quickCommands
        .listCommands({ botId: "bot_1", managedProjectIds: ["proj_1"], scope: "project" })
        .map((c) => c.id),
    ).toEqual([p1Dev.id, p1Test.id]);

    // Search & category filter
    expect(
      store.quickCommands.listCommands({ projectId: "proj_1", query: "vite" }).map((c) => c.id),
    ).toEqual([p1Dev.id]);
    expect(
      store.quickCommands.listCommands({ projectId: "proj_1", category: "test" }).map((c) => c.id),
    ).toEqual([p1Test.id]);

    // Update & delete
    const updated = store.quickCommands.updateCommand(p1Test.id, {
      name: "Fast Tests",
      pinned: true,
      sortOrder: 1,
    });
    expect(updated.name).toBe("Fast Tests");
    expect(updated.pinned).toBe(true);
    expect(store.quickCommands.listCommands({ projectId: "proj_1" }).map((c) => c.id)).toEqual([
      p1Test.id,
      p1Dev.id,
    ]);

    expect(store.quickCommands.deleteCommand(p2Build.id)).toBe(true);
    expect(store.quickCommands.getCommand(p2Build.id)).toBeNull();
    expect(store.quickCommands.deleteCommand(p2Build.id)).toBe(false);
    store.close();
  });

  it("creates and resolves QuickCommandProposals for full confirm, partial confirm, update, and dismiss", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const existing = store.quickCommands.createCommand({
      scope: "project",
      projectId: "proj_1",
      workspaceRoot: "/tmp/proj_1",
      name: "Old Lint",
      command: "npm run lint",
      category: "lint",
      source: "manual",
    });

    const propFull = store.quickCommands.createProposal({
      scope: "project",
      projectId: "proj_1",
      workspaceRoot: "/tmp/proj_1/",
      conversationId: "conv_1",
      threadId: "thread_1",
      messageId: "msg_1",
      reason: "Detected pnpm workspace scripts",
      items: [
        {
          action: "update",
          targetCommandId: existing.id,
          scope: "project",
          name: "Lint",
          command: "pnpm lint",
          category: "lint",
        },
        {
          action: "create",
          scope: "project",
          name: "Build",
          command: "pnpm build",
          category: "build",
        },
        {
          action: "update",
          targetCommandId: "missing_cmd_id",
          scope: "project",
          name: "Deploy Prod",
          command: "rm -rf ./dist && pnpm build",
          category: "deploy",
        },
      ],
    });
    expect(propFull.status).toBe("pending");
    expect(propFull.workspaceRoot).toBe(NodePath.resolve("/tmp/proj_1"));

    expect(
      store.quickCommands.listProposals({ threadId: "thread_1", status: "pending" }),
    ).toHaveLength(1);

    const partial = store.quickCommands.resolveProposal(propFull.id, "confirm", [0, 2]);
    expect(partial.proposal.status).toBe("partially_confirmed");
    expect(partial.proposal.resolvedAt).toBe(FIXED_NOW.toISOString());
    expect(partial.proposal.createdCommandIds).toHaveLength(2);
    expect(partial.commands[0]?.id).toBe(existing.id);
    expect(partial.commands[0]?.command).toBe("pnpm lint");
    expect(partial.commands[0]?.source).toBe("ai_confirmed");
    expect(partial.commands[1]?.id).not.toBe("missing_cmd_id");
    expect(partial.commands[1]?.source).toBe("ai_confirmed");
    expect(partial.commands[1]?.confirmBeforeRun).toBe(true);

    expect(() => store.quickCommands.resolveProposal(propFull.id, "dismiss")).toThrow(/already/);

    const propConfirmAll = store.quickCommands.createProposal({
      scope: "bot",
      botId: "bot_1",
      conversationId: "conv_bot",
      items: [
        {
          action: "create",
          scope: "bot",
          name: "Status",
          command: "uptime",
          category: "ops",
        },
      ],
    });
    const confirmedAll = store.quickCommands.resolveProposal(propConfirmAll.id, "confirm");
    expect(confirmedAll.proposal.status).toBe("confirmed");
    expect(confirmedAll.commands[0]?.botId).toBe("bot_1");
    expect(confirmedAll.commands[0]?.source).toBe("ai_confirmed");

    const propDismiss = store.quickCommands.createProposal({
      scope: "bot",
      botId: "bot_1",
      items: [
        {
          action: "create",
          scope: "bot",
          name: "Unused",
          command: "echo unused",
          category: "custom",
        },
      ],
    });
    const dismissed = store.quickCommands.resolveProposal(propDismiss.id, "dismiss");
    expect(dismissed.proposal.status).toBe("dismissed");
    expect(dismissed.commands).toEqual([]);
    store.close();
  });

  it("redacts API keys, tokens, Bearer headers, and JWTs from logs", () => {
    const raw = [
      "OPENAI=sk-proj-secretKeyValue123456",
      "GH=ghp_1234567890abcdef1234",
      "PAT=github_pat_11AAAAA01234567890abcdef",
      "AWS=AKIA1234567890ABCDEF",
      "GCP=AIzaSyA1234567890abcdefghijklmno",
      "SLACK=xoxb-123456-789012-abcdef",
      "AUTH=Bearer tok_secret_bearer_token_999",
      "JWT=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEifQ.signaturePart123",
      "SAFE=hello world",
    ].join("\n");

    const redacted = redactQuickCommandLog(raw);
    expect(redacted).not.toContain("sk-proj-secretKeyValue123456");
    expect(redacted).not.toContain("ghp_1234567890abcdef1234");
    expect(redacted).not.toContain("github_pat_11AAAAA01234567890abcdef");
    expect(redacted).not.toContain("AKIA1234567890ABCDEF");
    expect(redacted).not.toContain("AIzaSyA1234567890abcdefghijklmno");
    expect(redacted).not.toContain("xoxb-123456-789012-abcdef");
    expect(redacted).not.toContain("tok_secret_bearer_token_999");
    expect(redacted).not.toContain("signaturePart123");
    expect(redacted).toContain("SAFE=hello world");
  });

  it("runs a real command, streams redacted chunks, caps summaryTail to 12 lines, and updates DB on exit", async () => {
    const tempRoot = makeTempDir("qc-run-");
    const workDir = NodePath.join(tempRoot, "repo");
    const logsDir = NodePath.join(tempRoot, "logs");
    NodeFS.mkdirSync(workDir, { recursive: true });

    const store = new BotvisProjectionsStore({
      dbPath: NodePath.join(tempRoot, "state.db"),
    });
    const runner = new QuickCommandRunner({ logsDir, store: store.quickCommands });
    runnersToClose.push(runner);

    const cmd = store.quickCommands.createCommand({
      scope: "project",
      projectId: "proj_run",
      workspaceRoot: workDir,
      name: "Emit Lines",
      command: nodeScriptCommand(
        [
          "console.log('token=sk-live-secret12345678');",
          "console.error('stderr=Bearer mySecretToken999');",
          "console.log('done-secrets');",
        ].join(" "),
      ),
      category: "ops",
    });

    const run = runner.startRun({
      command: cmd,
      cwd: workDir,
      triggeredBy: "project_ui",
    });
    expect(run.id.startsWith("qcrun_")).toBe(true);
    expect(run.status).toBe("running");
    expect(runner.getActiveRun(run.id)?.id).toBe(run.id);
    expect(runner.getActiveRunForCommand(cmd.id)?.id).toBe(run.id);
    expect(
      store.quickCommands.listCommands({ projectId: "proj_run", runningOnly: true }),
    ).toHaveLength(1);

    const events: QuickCommandRunEvent[] = [];
    const finished = await new Promise<QuickCommandRun>((resolve) => {
      runner.subscribeRun(run.id, (event) => {
        events.push(event);
        if (event.type === "exit") {
          resolve(event.run);
        }
      });
    });

    expect(finished.status).toBe("succeeded");
    expect(finished.exitCode).toBe(0);
    expect(finished.pid).not.toBeNull();
    expect(finished.finishedAt).not.toBeNull();
    expect(finished.durationMs).not.toBeNull();
    expect(runner.getActiveRun(run.id)).toBeNull();
    expect(runner.getActiveRunForCommand(cmd.id)).toBeNull();

    const chunkTexts = events
      .filter((e): e is Extract<QuickCommandRunEvent, { type: "chunk" }> => e.type === "chunk")
      .map((e) => e.text)
      .join("");
    expect(chunkTexts).not.toContain("sk-live-secret12345678");
    expect(chunkTexts).not.toContain("mySecretToken999");
    expect(chunkTexts).toContain("done-secrets");
    expect(chunkTexts).toContain("stderr=Bearer [REDACTED:TOKEN]");

    const logPage1 = runner.readLogs(run.id, { offset: 0, limit: 24 });
    expect(logPage1.hasMore).toBe(true);
    const logRest = runner.readLogs(run.id, { offset: logPage1.nextOffset });
    const fullLog = logPage1.content + logRest.content;
    expect(fullLog).not.toContain("sk-live-secret12345678");
    expect(fullLog).not.toContain("mySecretToken999");
    expect(fullLog).toContain("done-secrets");
    expect(fullLog).toContain("stderr=Bearer [REDACTED:TOKEN]");

    const updatedCmd = store.quickCommands.getCommand(cmd.id);
    expect(updatedCmd?.lastRunId).toBe(run.id);
    expect(updatedCmd?.lastRunStatus).toBe("succeeded");
    expect(updatedCmd?.lastRunAt).toBe(finished.finishedAt);

    // Deterministic 12-line summaryTail cap over stdout
    const linesCmd = store.quickCommands.createCommand({
      scope: "project",
      projectId: "proj_run",
      workspaceRoot: workDir,
      name: "Many Lines",
      command: nodeScriptCommand("for (let i = 1; i <= 15; i++) console.log('line-' + i);"),
      category: "ops",
    });
    const linesRun = runner.startRun({ command: linesCmd, cwd: workDir, triggeredBy: "user" });
    const linesFinished = await new Promise<QuickCommandRun>((resolve) => {
      runner.subscribeRun(linesRun.id, (ev) => {
        if (ev.type === "exit") resolve(ev.run);
      });
    });
    const summaryLines = linesFinished.summaryTail?.split("\n") ?? [];
    expect(summaryLines).toHaveLength(QUICK_COMMAND_SUMMARY_LINES);
    expect(summaryLines[0]).toBe("line-4");
    expect(summaryLines.at(-1)).toBe("line-15");

    // Non-zero exit code transitions to failed
    const failCmd = store.quickCommands.createCommand({
      scope: "project",
      projectId: "proj_run",
      workspaceRoot: workDir,
      name: "Fail Command",
      command: nodeScriptCommand("console.error('boom'); process.exit(3);"),
      category: "test",
    });
    const failRun = runner.startRun({ command: failCmd, cwd: workDir, triggeredBy: "user" });
    const failed = await new Promise<QuickCommandRun>((resolve) => {
      runner.subscribeRun(failRun.id, (ev) => {
        if (ev.type === "exit") resolve(ev.run);
      });
    });
    expect(failed.status).toBe("failed");
    expect(failed.exitCode).toBe(3);
    expect(store.quickCommands.getCommand(failCmd.id)?.lastRunStatus).toBe("failed");

    runner.close();
    store.close();
  });

  it("stops a long-running command cleanly and reconciles stale running rows", async () => {
    const tempRoot = makeTempDir("qc-stop-");
    const workDir = NodePath.join(tempRoot, "repo");
    const logsDir = NodePath.join(tempRoot, "logs");
    NodeFS.mkdirSync(workDir, { recursive: true });

    const store = new BotvisProjectionsStore({
      dbPath: NodePath.join(tempRoot, "state.db"),
    });
    const runner = new QuickCommandRunner({ logsDir, store: store.quickCommands });
    runnersToClose.push(runner);

    const longCmd = store.quickCommands.createCommand({
      scope: "bot",
      botId: "bot_dev",
      name: "Long Runner",
      command: nodeScriptCommand("console.log('READY'); setInterval(() => {}, 60000);"),
      category: "dev",
      longRunning: true,
    });

    const run = runner.startRun({
      command: longCmd,
      cwd: workDir,
      triggeredBy: "bot_ui",
    });

    const events: QuickCommandRunEvent[] = [];
    let resolveReady!: () => void;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    let resolveExit!: (r: QuickCommandRun) => void;
    const exitPromise = new Promise<QuickCommandRun>((resolve) => {
      resolveExit = resolve;
    });

    runner.subscribeRun(run.id, (event) => {
      events.push(event);
      if (event.type === "chunk" && event.text.includes("READY")) {
        resolveReady();
      }
      if (event.type === "exit") {
        resolveExit(event.run);
      }
    });

    await readyPromise;
    expect(store.quickCommands.listActiveRuns().map((r) => r.id)).toEqual([run.id]);

    const stopped = await runner.stopRun(run.id);
    const exited = await exitPromise;
    expect(stopped.status).toBe("stopped");
    expect(exited.status).toBe("stopped");
    expect(store.quickCommands.getCommand(longCmd.id)?.lastRunStatus).toBe("stopped");
    expect(store.quickCommands.listActiveRuns()).toEqual([]);

    // Stale running row from a prior crashed server instance
    const staleRun = store.quickCommands.createRun({
      commandId: longCmd.id,
      commandName: longCmd.name,
      scope: longCmd.scope,
      botId: longCmd.botId,
      commandSnapshot: longCmd.command,
      cwd: workDir,
      status: "running",
      pid: 999999,
      logPath: NodePath.join(logsDir, "stale.log"),
      triggeredBy: "bot_ui",
    });
    expect(store.quickCommands.listActiveRuns().map((r) => r.id)).toEqual([staleRun.id]);

    const reconciled = store.quickCommands.markStaleRunsStopped();
    expect(reconciled).toHaveLength(1);
    expect(reconciled[0]?.id).toBe(staleRun.id);
    expect(reconciled[0]?.status).toBe("stopped");
    expect(store.quickCommands.getCommand(longCmd.id)?.lastRunStatus).toBe("stopped");
    expect(store.quickCommands.listRuns(longCmd.id, 10)).toHaveLength(2);

    runner.close();
    store.close();
  });

  it("tracks ephemeral background runs in memory, disappears on exit/stop, and supports log reading, restart, and filtering", async () => {
    const tempRoot = makeTempDir("qc-bg-");
    const workDirA = NodePath.join(tempRoot, "repo-a");
    const workDirB = NodePath.join(tempRoot, "repo-b");
    const logsDir = NodePath.join(tempRoot, "logs");
    NodeFS.mkdirSync(workDirA, { recursive: true });
    NodeFS.mkdirSync(workDirB, { recursive: true });

    const store = new BotvisProjectionsStore({
      dbPath: NodePath.join(tempRoot, "state.db"),
    });
    const runner = new QuickCommandRunner({ logsDir, store: store.quickCommands });
    runnersToClose.push(runner);

    // 1. Short-lived ephemeral background run streams output, disappears from active list upon exit,
    //    remains readable in the exited ring, and leaves zero SQLite quick_command_runs rows.
    const shortBg = runner.startBackgroundRun({
      label: "Short Build Task",
      scope: "project",
      projectId: "proj_a",
      botId: "bot_1",
      conversationId: "conv_1",
      threadId: "thr_1",
      command: nodeScriptCommand("console.log('BG_SHORT_OK');"),
      cwd: workDirA,
      triggeredBy: "user",
    });
    expect(shortBg.id.startsWith("bgrun_")).toBe(true);
    expect(shortBg.status).toBe("running");

    let resolveShortExit!: (r: SessionBackgroundRun) => void;
    const shortExitPromise = new Promise<SessionBackgroundRun>((resolve) => {
      resolveShortExit = resolve;
    });
    runner.subscribeBackgroundRun(shortBg.id, (event: SessionBackgroundRunEvent) => {
      if (event.type === "exit") {
        resolveShortExit(event.run);
      }
    });

    const shortExited = await shortExitPromise;
    expect(shortExited.status).toBe("succeeded");
    expect(shortExited.summaryTail).toBe("BG_SHORT_OK");
    expect(runner.listActiveBackgroundRuns()).toEqual([]);
    expect(runner.getBackgroundRun(shortBg.id)?.status).toBe("succeeded");
    expect(runner.readBackgroundRunLogs(shortBg.id).content).toContain("BG_SHORT_OK");

    const dbCount = store.quickCommands.listActiveRuns().length;
    expect(dbCount).toBe(0);

    // Restarting an exited background run from the ring spawns a fresh running task.
    const respawned = await runner.restartBackgroundRun(shortBg.id, { triggeredBy: "project_ui" });
    expect(respawned.id).not.toBe(shortBg.id);
    expect(respawned.triggeredBy).toBe("project_ui");
    let resolveRespawnedExit!: (r: SessionBackgroundRun) => void;
    const respawnedExitPromise = new Promise<SessionBackgroundRun>((resolve) => {
      resolveRespawnedExit = resolve;
    });
    runner.subscribeBackgroundRun(respawned.id, (event) => {
      if (event.type === "exit") resolveRespawnedExit(event.run);
    });
    await respawnedExitPromise;
    expect(runner.listActiveBackgroundRuns()).toEqual([]);

    // 2. Long-running background runs respect scope/project/bot/conversation filters, support Restart
    //    (swapping PID while keeping active count stable), and disappear immediately when stopped.
    const longBotRun = runner.startBackgroundRun({
      label: "Bot Dev Server",
      scope: "bot",
      botId: "bot_1",
      conversationId: "conv_1",
      command: nodeScriptCommand("console.log('BOT_READY'); setInterval(() => {}, 60000);"),
      cwd: workDirA,
      triggeredBy: "bot_ui",
    });
    const longProjBRun = runner.startBackgroundRun({
      label: "Project B Watcher",
      scope: "project",
      projectId: "proj_b",
      conversationId: "conv_2",
      command: nodeScriptCommand("console.log('PROJB_READY'); setInterval(() => {}, 60000);"),
      cwd: workDirB,
      triggeredBy: "project_ui",
    });

    const waitReady = (runId: string, marker: string) =>
      new Promise<void>((resolve) => {
        const currentLogs = runner.readBackgroundRunLogs(runId).content;
        if (currentLogs.includes(marker)) {
          resolve();
          return;
        }
        const unsub = runner.subscribeBackgroundRun(runId, (event) => {
          if (
            (event.type === "chunk" &&
              runner.readBackgroundRunLogs(runId).content.includes(marker)) ||
            event.type === "exit"
          ) {
            unsub();
            resolve();
          }
        });
      });

    await Promise.all([
      waitReady(longBotRun.id, "BOT_READY"),
      waitReady(longProjBRun.id, "PROJB_READY"),
    ]);

    expect(runner.listActiveBackgroundRuns()).toHaveLength(2);
    expect(runner.listActiveBackgroundRuns({ botId: "bot_1" }).map((r) => r.id)).toEqual([
      longBotRun.id,
    ]);
    expect(
      runner.listActiveBackgroundRuns({ scope: "project", projectId: "proj_b" }).map((r) => r.id),
    ).toEqual([longProjBRun.id]);
    expect(runner.listActiveBackgroundRuns({ conversationId: "conv_1" }).map((r) => r.id)).toEqual([
      longBotRun.id,
    ]);

    // Restart active longBotRun -> swaps PID & ID, keeps active count at 1 for bot_1
    const restartedBotRun = await runner.restartBackgroundRun(longBotRun.id);
    expect(restartedBotRun.id).not.toBe(longBotRun.id);
    expect(restartedBotRun.pid).not.toBe(longBotRun.pid);
    await waitReady(restartedBotRun.id, "BOT_READY");
    expect(runner.listActiveBackgroundRuns({ botId: "bot_1" }).map((r) => r.id)).toEqual([
      restartedBotRun.id,
    ]);
    expect(runner.listActiveBackgroundRuns()).toHaveLength(2);

    // Stop both -> active list drops to empty immediately
    const stoppedBot = await runner.stopBackgroundRun(restartedBotRun.id);
    const stoppedProjB = await runner.stopBackgroundRun(longProjBRun.id);
    expect(stoppedBot.status).toBe("stopped");
    expect(stoppedProjB.status).toBe("stopped");
    expect(runner.listActiveBackgroundRuns()).toEqual([]);

    runner.close();
    store.close();
  });
});
