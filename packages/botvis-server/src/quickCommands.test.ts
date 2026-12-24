// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { BOTVIS_HTTP_BASE_PATH, BOTVIS_HTTP_ROUTES } from "@botvis/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  ServerProduct,
  composeExperimentalServerFeatures,
  productHttpRoutesLayer,
} from "../../../apps/server/src/extensionApi.ts";
import {
  extractBotQuickCommandProposal,
  stripIncompleteQuickCommandBlock,
} from "./botQuickCommand.ts";
import * as ToolLaunch from "../../../apps/server/src/resourceTelemetry/ToolLaunch.ts";
import { BotvisControlPlane, BotvisControlPlaneService } from "./runtime.ts";
import { BOTVIS_SERVER_FEATURE } from "./serverFeature.ts";

const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  cleanups.push(() => {
    if (NodeFS.existsSync(dir)) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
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

function setupWebHarness(
  admit: ToolLaunch.ToolLaunch["Service"]["admit"] = () => Effect.succeed(true),
) {
  const base = makeTempDir("botvis-qc-http-");
  const repoA = NodePath.join(base, "repo-a");
  const repoB = NodePath.join(base, "repo-b");
  const subApp = NodePath.join(repoA, "apps", "web");
  const stateDir = NodePath.join(base, "state");
  NodeFS.mkdirSync(subApp, { recursive: true });
  NodeFS.mkdirSync(repoB, { recursive: true });
  NodeFS.mkdirSync(stateDir, { recursive: true });

  const dbPath = NodePath.join(stateDir, "botvis-core.sqlite");
  const artifactsDir = NodePath.join(stateDir, "artifacts");
  const cpHolder: { cp: BotvisControlPlane | null } = { cp: null };

  const composed = composeExperimentalServerFeatures([BOTVIS_SERVER_FEATURE]);
  const cpLayer = Layer.effect(
    BotvisControlPlaneService,
    Effect.acquireRelease(
      Effect.sync(() => {
        const cp = new BotvisControlPlane({ dbPath, artifactsDir });
        cpHolder.cp = cp;
        return cp;
      }),
      (cp) => Effect.sync(() => cp.close()),
    ),
  );
  const appLayer = productHttpRoutesLayer.pipe(
    Layer.provideMerge(cpLayer),
    Layer.provideMerge(Layer.succeed(ToolLaunch.ToolLaunch, { admit })),
    Layer.provide(Layer.succeed(ServerProduct, composed)),
  ) as unknown as Layer.Layer<never, never, HttpRouter.HttpRouter>;
  const webApp = HttpRouter.toWebHandler(appLayer);
  cleanups.push(async () => {
    await webApp.dispose();
  });

  const api = async (
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) => {
    const headers: Record<string, string> = { ...init.headers };
    let bodyStr: string | undefined;
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
      bodyStr = JSON.stringify(init.body);
    }
    const req = new Request(`http://127.0.0.1${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(bodyStr !== undefined ? { body: bodyStr } : {}),
    });
    const res = await webApp.handler(req);
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return {
      status: res.status,
      headers: res.headers,
      json: json as Record<string, unknown>,
      text,
    };
  };

  return { base, repoA, repoB, subApp, stateDir, dbPath, artifactsDir, webApp, api, cpHolder };
}

function parseSseDataEvents(raw: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const frame of raw.split("\n\n")) {
    const line = frame.split("\n").find((entry) => entry.startsWith("data: "));
    if (!line) continue;
    events.push(JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);
  }
  return events;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    await fn?.();
  }
});

describe("botvis-server Quick Commands runtime, HTTP API, SSE & fallback parser", () => {
  it("resolves projects bi-directionally, isolates project vs bot queries, validates cwd safety, and reconciles stale runs", () => {
    const base = makeTempDir("botvis-qc-runtime-");
    const repoA = NodePath.join(base, "repo-a");
    const subApp = NodePath.join(repoA, "apps", "web");
    const repoB = NodePath.join(base, "repo-b");
    const outsideDir = NodePath.join(base, "outside");
    NodeFS.mkdirSync(subApp, { recursive: true });
    NodeFS.mkdirSync(repoB, { recursive: true });
    NodeFS.mkdirSync(outsideDir, { recursive: true });

    const cp = new BotvisControlPlane({ dataDir: NodePath.join(base, "data") });
    const events: string[] = [];
    const unsub = cp.subscribe((ev) => events.push(ev.type));

    try {
      cp.syncWorkspaceProjects([
        { name: "repo-a", path: repoA },
        { name: "repo-b", path: repoB },
      ]);
      const projA = cp.store.listProjects().find((p) => p.name === "repo-a")!;
      const projB = cp.store.listProjects().find((p) => p.name === "repo-b")!;

      const bot = cp.createBot({
        name: "Scoped Bot",
        projectScope: { mode: "explicit", projectIds: [projA.id] },
        autoOnboard: false,
      });

      // Create by projectId -> automatically fills workspaceRoot and detects high-risk command
      const cmdRisky = cp.createQuickCommand({
        scope: "project",
        projectId: projA.id,
        name: "Force Clean",
        command: "git reset --hard HEAD",
        cwd: "apps/web",
        category: "ops",
      });
      expect(cmdRisky.workspaceRoot).toBe(NodePath.resolve(repoA));
      expect(cmdRisky.confirmBeforeRun).toBe(true);

      // Create by workspaceRoot with trailing slash -> automatically resolves projectId
      const cmdByRoot = cp.createQuickCommand({
        scope: "project",
        workspaceRoot: `${repoB}/`,
        name: "Build B",
        command: "echo build-b",
        category: "build",
      });
      expect(cmdByRoot.projectId).toBe(projB.id);
      expect(cmdByRoot.workspaceRoot).toBe(NodePath.resolve(repoB));
      expect(cmdByRoot.confirmBeforeRun).toBe(false);

      const cmdBot = cp.createQuickCommand({
        scope: "bot",
        botId: bot.id,
        name: "Bot Health",
        command: "echo bot-ok",
        category: "ops",
      });

      // Path traversal / non-existent bot cwd rejected as ValidationError
      expect(() =>
        cp.createQuickCommand({
          scope: "project",
          projectId: projA.id,
          name: "Escape",
          command: "pwd",
          cwd: "../outside",
        }),
      ).toThrow(/escapes project root/);
      expect(() =>
        cp.createQuickCommand({
          scope: "bot",
          botId: bot.id,
          name: "Bad Cwd",
          command: "pwd",
          cwd: NodePath.join(base, "missing-dir"),
        }),
      ).toThrow(/does not exist/);

      // Project isolation: strictly project-only even if scope=bot or managed projects exist
      const projAOnly = cp.listQuickCommands({ workspaceRoot: `${repoA}/` });
      expect(projAOnly.commands.map((c) => c.id)).toEqual([cmdRisky.id]);
      expect(cp.listQuickCommands({ projectId: projA.id, scope: "bot" }).commands).toEqual([]);

      // Bot mode returns only bot-scoped commands for that bot, decoupled from project commands
      const botList = cp.listQuickCommands({ botId: bot.id });
      expect(botList.commands.map((c) => c.id)).toEqual([cmdBot.id]);
      expect(cp.listQuickCommands({ botId: bot.id, scope: "project" }).commands).toEqual([]);

      // Update & delete
      const updated = cp.updateQuickCommand(cmdBot.id, { pinned: true, name: "Bot Health Pinned" });
      expect(updated.pinned).toBe(true);
      expect(cp.deleteQuickCommand(cmdByRoot.id)).toEqual({ ok: true, id: cmdByRoot.id });
      expect(() => cp.deleteQuickCommand(cmdByRoot.id)).toThrow(/not found/);

      expect(events).toEqual(
        expect.arrayContaining([
          "quick_command.created",
          "quick_command.updated",
          "quick_command.deleted",
        ]),
      );

      // Simulate stale running run left in DB before restart
      const stale = cp.store.quickCommands.createRun({
        commandId: cmdBot.id,
        commandName: cmdBot.name,
        scope: "bot",
        botId: bot.id,
        commandSnapshot: cmdBot.command,
        cwd: base,
        status: "running",
        pid: 999999,
        logPath: NodePath.join(base, "stale.log"),
        triggeredBy: "user",
      });
      unsub();
      cp.close();

      const reopened = new BotvisControlPlane({ dataDir: NodePath.join(base, "data") });
      expect(reopened.getQuickCommandRun(stale.id).status).toBe("stopped");
      reopened.close();
    } finally {
      unsub();
      cp.close();
    }
  });

  it("rejects pressure-blocked launches before spawning and never stops a blocked restart", async () => {
    let allow = false;
    let waiting = false;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<boolean>();
    const kinds: ToolLaunch.ToolKind[] = [];
    const { api, cpHolder } = setupWebHarness((kind) =>
      Effect.promise(async () => {
        kinds.push(kind);
        if (waiting) {
          entered.resolve();
          return release.promise;
        }
        return allow;
      }),
    );
    const bot = { scope: "bot", botId: "bot-default" };
    const created = await api(BOTVIS_HTTP_ROUTES.quickCommands, {
      method: "POST",
      body: { ...bot, name: "Build", category: "build", command: "echo build" },
    });
    const id = (created.json.command as { id: string }).id;
    const runPath = `${BOTVIS_HTTP_BASE_PATH}/quick-commands/${id}/run`;
    const request = { method: "POST", headers: { "idempotency-key": "test-launch" } };
    expect((await api(runPath, request)).status).toBe(409);
    expect(cpHolder.cp?.listQuickCommandRuns(id)).toEqual([]);
    const start = (command: string) =>
      api(BOTVIS_HTTP_ROUTES.backgroundRuns, { method: "POST", body: { ...bot, command } });
    expect((await start("echo ok")).status).toBe(201);
    const watcher = nodeScriptCommand("setInterval(() => {}, 60000)") + " && npm test";
    expect((await start(watcher)).status).toBe(409);
    expect(kinds).toEqual(["build", "test"]);
    allow = true;
    expect((await api(runPath, request)).status).toBe(201);
    const started = await start(watcher);
    const run = started.json.run as { id: string; pid: number };
    allow = false;
    expect((await api(runPath, request)).headers.get("x-idempotent-replayed")).toBe("true");
    const path = `${BOTVIS_HTTP_BASE_PATH}/background-runs/${run.id}`;
    expect((await api(path + "/restart", { method: "POST" })).status).toBe(409);
    expect(cpHolder.cp?.getBackgroundRun(run.id)).toMatchObject({
      pid: run.pid,
      status: "running",
    });
    waiting = true;
    const restart = api(path + "/restart", { method: "POST" });
    await entered.promise;
    expect((await api(path + "/stop", { method: "POST" })).status).toBe(200);
    release.resolve(true);
    expect((await restart).status).toBe(409);
    expect(kinds).toEqual(["build", "test", "build", "test", "test", "test"]);
  });

  it("does not launch an edited command or a duplicate request during a memory wait", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<boolean>();
    let calls = 0;
    const { api, cpHolder } = setupWebHarness(() =>
      Effect.promise(() => {
        if (++calls > 1) return Promise.resolve(true);
        entered.resolve();
        return release.promise;
      }),
    );
    const created = await api(BOTVIS_HTTP_ROUTES.quickCommands, {
      method: "POST",
      body: {
        scope: "bot",
        botId: "bot-default",
        name: "Suite",
        category: "test",
        command: "echo test",
      },
    });
    const id = (created.json.command as { id: string }).id;
    const launch = () =>
      api(`${BOTVIS_HTTP_BASE_PATH}/quick-commands/${id}/run`, {
        method: "POST",
        headers: { "idempotency-key": "waiting" },
      });
    const pending = launch();
    await entered.promise;
    const duplicate = await launch();
    cpHolder.cp?.updateQuickCommand(id, { command: "echo changed" });
    release.resolve(true);
    expect((await pending).status).toBe(409);
    expect(duplicate.status).toBe(409);
    expect(cpHolder.cp?.listQuickCommandRuns(id)).toEqual([]);
    expect((await launch()).status).toBe(201);
  });

  it("serves full HTTP CRUD, idempotency, real command runs, redacted logs, SSE stream & stop", async () => {
    const { repoA, api, webApp } = setupWebHarness();

    const syncRes = await api(BOTVIS_HTTP_ROUTES.projectsSync, {
      method: "POST",
      body: { projects: [{ name: "repo-a", path: repoA }] },
    });
    expect(syncRes.status).toBe(200);
    const projA = (syncRes.json.projects as Array<{ id: string }>).find(Boolean)!;

    // Create command with idempotency
    const createBody = {
      scope: "project",
      projectId: projA.id,
      name: "Emit & Redact",
      command: nodeScriptCommand(
        [
          "console.log('line-1 sk-live-secret987654321');",
          "setTimeout(() => { console.log('line-2 done'); }, 25);",
        ].join(" "),
      ),
      category: "test",
    };
    const createRes1 = await api(BOTVIS_HTTP_ROUTES.quickCommands, {
      method: "POST",
      headers: { "idempotency-key": "qc-create-1" },
      body: createBody,
    });
    expect(createRes1.status).toBe(201);
    const createdCmd = createRes1.json.command as { id: string; workspaceRoot: string };
    expect(createdCmd.workspaceRoot).toBe(NodePath.resolve(repoA));

    const createRes2 = await api(BOTVIS_HTTP_ROUTES.quickCommands, {
      method: "POST",
      headers: { "idempotency-key": "qc-create-1" },
      body: createBody,
    });
    expect(createRes2.status).toBe(201);
    expect(createRes2.headers.get("x-idempotent-replayed")).toBe("true");
    expect((createRes2.json.command as { id: string }).id).toBe(createdCmd.id);

    // List & patch
    const listRes = await api(
      `${BOTVIS_HTTP_ROUTES.quickCommands}?workspaceRoot=${encodeURIComponent(repoA)}`,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.json.commands as unknown[]).toHaveLength(1);

    const patchRes = await api(`${BOTVIS_HTTP_BASE_PATH}/quick-commands/${createdCmd.id}`, {
      method: "PATCH",
      body: { pinned: true },
    });
    expect(patchRes.status).toBe(200);
    expect((patchRes.json.command as { pinned: boolean }).pinned).toBe(true);

    // Start run & stream SSE until clean stream completion
    const runRes = await api(`${BOTVIS_HTTP_BASE_PATH}/quick-commands/${createdCmd.id}/run`, {
      method: "POST",
      body: { triggeredBy: "project_ui" },
    });
    expect(runRes.status).toBe(201);
    const startedRun = runRes.json.run as { id: string; status: string };
    expect(startedRun.status).toBe("running");

    const sseRes = await webApp.handler(
      new Request(
        `http://127.0.0.1${BOTVIS_HTTP_BASE_PATH}/quick-command-runs/${startedRun.id}/stream`,
      ),
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseRaw = "";
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      sseRaw += decoder.decode(part.value, { stream: true });
    }
    sseRaw += decoder.decode();
    const sseEvents = parseSseDataEvents(sseRaw);
    expect(sseEvents[0]?.type).toBe("snapshot");
    expect(sseEvents.at(-1)?.type).toBe("exit");
    expect((sseEvents.at(-1)?.run as { status?: string } | undefined)?.status).toBe("succeeded");

    const combinedStreamText = sseEvents
      .map((e) =>
        typeof e.content === "string" ? e.content : typeof e.text === "string" ? e.text : "",
      )
      .join("");
    expect(combinedStreamText).toContain("line-2 done");
    expect(combinedStreamText).not.toContain("sk-live-secret987654321");

    // Re-opening SSE on a finished run immediately emits snapshot + exit and ends
    const completedSseRes = await webApp.handler(
      new Request(
        `http://127.0.0.1${BOTVIS_HTTP_BASE_PATH}/quick-command-runs/${startedRun.id}/stream`,
      ),
    );
    expect(completedSseRes.status).toBe(200);
    const completedText = await completedSseRes.text();
    const completedEvents = parseSseDataEvents(completedText);
    expect(completedEvents.map((e) => e.type)).toEqual(["snapshot", "exit"]);

    // Missing run SSE returns 404 JSON
    const missingSseRes = await api(
      `${BOTVIS_HTTP_BASE_PATH}/quick-command-runs/qcrun_missing/stream`,
    );
    expect(missingSseRes.status).toBe(404);
    expect(missingSseRes.json.code).toBe("NOT_FOUND");

    // Logs pagination, run lookup, and command run history
    const logsPage1 = await api(
      `${BOTVIS_HTTP_BASE_PATH}/quick-command-runs/${startedRun.id}/logs?offset=0&limit=10`,
    );
    expect(logsPage1.status).toBe(200);
    expect(logsPage1.json.hasMore).toBe(true);
    const logsPage2 = await api(
      `${BOTVIS_HTTP_BASE_PATH}/quick-command-runs/${startedRun.id}/logs?offset=${String(logsPage1.json.nextOffset)}`,
    );
    expect(logsPage2.status).toBe(200);
    expect(`${String(logsPage1.json.content)}${String(logsPage2.json.content)}`).toContain(
      "line-2 done",
    );

    const runsListRes = await api(`${BOTVIS_HTTP_BASE_PATH}/quick-commands/${createdCmd.id}/runs`);
    expect(runsListRes.status).toBe(200);
    expect((runsListRes.json.runs as unknown[]).length).toBe(1);

    const runByIdRes = await api(`${BOTVIS_HTTP_BASE_PATH}/quick-command-runs/${startedRun.id}`);
    expect(runByIdRes.status).toBe(200);
    expect((runByIdRes.json.run as { status: string }).status).toBe("succeeded");

    // Long-running command -> stream until READY, then stop via HTTP
    const longCreate = await api(BOTVIS_HTTP_ROUTES.quickCommands, {
      method: "POST",
      body: {
        scope: "bot",
        botId: "bot-default",
        name: "Long Service",
        command: nodeScriptCommand("console.log('READY'); setInterval(() => {}, 60000);"),
        category: "dev",
        longRunning: true,
      },
    });
    expect(longCreate.status).toBe(201);
    const longCmd = longCreate.json.command as { id: string };

    const longRunRes = await api(`${BOTVIS_HTTP_BASE_PATH}/quick-commands/${longCmd.id}/run`, {
      method: "POST",
      body: { triggeredBy: "bot_ui" },
    });
    expect(longRunRes.status).toBe(201);
    const longRun = longRunRes.json.run as { id: string };

    const longSse = await webApp.handler(
      new Request(
        `http://127.0.0.1${BOTVIS_HTTP_BASE_PATH}/quick-command-runs/${longRun.id}/stream`,
      ),
    );
    const longReader = longSse.body!.getReader();
    let longAccum = "";
    while (!longAccum.includes("READY")) {
      const part = await longReader.read();
      if (part.done) break;
      longAccum += decoder.decode(part.value, { stream: true });
    }
    expect(longAccum).toContain("READY");

    const stopRes = await api(`${BOTVIS_HTTP_BASE_PATH}/quick-command-runs/${longRun.id}/stop`, {
      method: "POST",
      body: {},
    });
    expect(stopRes.status).toBe(200);
    expect((stopRes.json.run as { status: string }).status).toBe("stopped");

    // After stop, the open SSE stream emits exit and ends cleanly
    let tailRaw = "";
    while (true) {
      const part = await longReader.read();
      if (part.done) break;
      tailRaw += decoder.decode(part.value, { stream: true });
    }
    const tailEvents = parseSseDataEvents(longAccum + tailRaw);
    expect(tailEvents.at(-1)?.type).toBe("exit");

    // Delete command
    const delRes = await api(`${BOTVIS_HTTP_BASE_PATH}/quick-commands/${longCmd.id}`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    expect(delRes.json).toEqual({ ok: true, id: longCmd.id });
  });

  it("handles QuickCommandProposals listing (threadId OR workspaceRoot deduping) and resolution with message metadata update", async () => {
    const { repoA, api, cpHolder } = setupWebHarness();
    const syncRes = await api(BOTVIS_HTTP_ROUTES.projectsSync, {
      method: "POST",
      body: { projects: [{ name: "repo-a", path: repoA }] },
    });
    const projA = (syncRes.json.projects as Array<{ id: string }>).find(Boolean)!;

    // Seed a conversation + message and a proposal directly, then test via HTTP routes
    const convRes = await api(BOTVIS_HTTP_ROUTES.conversations, {
      method: "POST",
      body: { title: "QC Proposal Chat", scope: "bot", botId: "bot-default" },
    });
    expect(convRes.status).toBe(201);
    const convId = (convRes.json.conversation as { id: string }).id;

    // We test control plane proposal API directly + HTTP resolve route using a standalone CP too
    const base = makeTempDir("botvis-qc-prop-");
    const cp = new BotvisControlPlane({ dataDir: NodePath.join(base, "data") });
    const repoPath = NodePath.join(base, "proj-one");
    NodeFS.mkdirSync(repoPath, { recursive: true });
    cp.syncWorkspaceProjects([{ name: "proj-one", path: repoPath }]);
    const proj = cp.store.listProjects().find((p) => p.name === "proj-one")!;

    try {
      const conv = cp.store.inbox.createConversation({
        title: "Bot QC",
        scope: "bot",
        botId: "bot-default",
      });
      const botMsg = cp.store.inbox.addConversationMessage({
        conversationId: conv.id,
        senderType: "bot",
        senderId: "bot-default",
        kind: "text",
        content: "Here are suggested commands",
        metadata: { status: "completed" },
      });

      const propByThread = cp.createQuickCommandProposal({
        scope: "project",
        projectId: proj.id,
        threadId: "thread-1",
        reason: "Thread detected scripts",
        items: [
          {
            action: "create",
            scope: "project",
            name: "Dev",
            command: "pnpm dev",
            category: "dev",
            longRunning: true,
          },
          {
            action: "create",
            scope: "project",
            name: "Dangerous Clean",
            command: "rm -rf ./dist",
            category: "ops",
          },
        ],
      });

      const propByBot = cp.createQuickCommandProposal({
        scope: "project",
        botId: "bot-default",
        conversationId: conv.id,
        messageId: botMsg.id,
        projectId: proj.id,
        reason: "Bot suggested project test",
        items: [
          {
            action: "create",
            scope: "project",
            name: "Test",
            command: "pnpm test",
            category: "test",
          },
        ],
      });

      // Thread + workspaceRoot returns both thread proposal AND project proposal (deduped!)
      const combined = cp.listQuickCommandProposals({
        threadId: "thread-1",
        workspaceRoot: repoPath,
        status: "pending",
      });
      expect(combined.map((p) => p.id).sort()).toEqual([propByThread.id, propByBot.id].sort());

      // Resolve propByBot -> updates botMsg.metadata.quickCommandProposal
      const resolvedBot = cp.resolveQuickCommandProposal(propByBot.id, { decision: "confirm" });
      expect(resolvedBot.proposal.status).toBe("confirmed");
      expect(resolvedBot.commands).toHaveLength(1);
      expect(resolvedBot.message?.id).toBe(botMsg.id);
      expect(
        (resolvedBot.message?.metadata?.quickCommandProposal as { status?: string })?.status,
      ).toBe("confirmed");

      // Partial resolve with edited items on propByThread
      const partial = cp.resolveQuickCommandProposal(propByThread.id, {
        decision: "confirm",
        items: [
          {
            action: "create",
            scope: "project",
            name: "Dev Custom",
            command: "pnpm dev --port 4000",
            category: "dev",
            longRunning: true,
          },
        ],
      });
      expect(partial.proposal.status).toBe("partially_confirmed");
      expect(partial.commands[0]?.name).toBe("Dev Custom");
      expect(partial.commands[0]?.workspaceRoot).toBe(NodePath.resolve(repoPath));
    } finally {
      cp.close();
    }

    // Verify HTTP list & resolve endpoints end-to-end with message metadata sync & idempotency
    const cpInstance = cpHolder.cp!;
    const httpMsg = cpInstance.store.inbox.addConversationMessage({
      conversationId: convId,
      senderType: "bot",
      senderId: "bot-default",
      kind: "text",
      content: "Confirm HTTP proposal",
      metadata: { status: "completed" },
    });
    const httpProposal = cpInstance.createQuickCommandProposal({
      scope: "project",
      botId: "bot-default",
      conversationId: convId,
      messageId: httpMsg.id,
      projectId: projA.id,
      reason: "HTTP test proposal",
      items: [
        {
          action: "create",
          scope: "project",
          name: "HTTP Lint",
          command: "pnpm lint",
          category: "lint",
        },
        {
          action: "create",
          scope: "project",
          name: "HTTP Build",
          command: "pnpm build",
          category: "build",
        },
      ],
    });

    const listPropsRes = await api(
      `${BOTVIS_HTTP_ROUTES.quickCommandProposals}?workspaceRoot=${encodeURIComponent(repoA)}&status=pending`,
    );
    expect(listPropsRes.status).toBe(200);
    expect((listPropsRes.json.proposals as Array<{ id: string }>).map((p) => p.id)).toEqual([
      httpProposal.id,
    ]);

    const resolveRes = await api(
      `${BOTVIS_HTTP_BASE_PATH}/quick-command-proposals/${httpProposal.id}/resolve`,
      {
        method: "POST",
        headers: { "idempotency-key": "resolve-prop-1" },
        body: { decision: "confirm", selectedIndexes: [0] },
      },
    );
    expect(resolveRes.status).toBe(200);
    expect((resolveRes.json.proposal as { status: string }).status).toBe("partially_confirmed");
    expect((resolveRes.json.commands as Array<{ name: string }>).map((c) => c.name)).toEqual([
      "HTTP Lint",
    ]);
    expect(
      (resolveRes.json.message as { metadata?: { quickCommandProposal?: { status?: string } } })
        ?.metadata?.quickCommandProposal?.status,
    ).toBe("partially_confirmed");

    const replayResolve = await api(
      `${BOTVIS_HTTP_BASE_PATH}/quick-command-proposals/${httpProposal.id}/resolve`,
      {
        method: "POST",
        headers: { "idempotency-key": "resolve-prop-1" },
        body: { decision: "confirm", selectedIndexes: [0] },
      },
    );
    expect(replayResolve.status).toBe(200);
    expect(replayResolve.headers.get("x-idempotent-replayed")).toBe("true");

    const missingResolve = await api(
      `${BOTVIS_HTTP_BASE_PATH}/quick-command-proposals/qcprop_missing/resolve`,
      { method: "POST", body: { decision: "dismiss" } },
    );
    expect(missingResolve.status).toBe(404);
  });

  it("extracts fallback botvis-quick-command fenced JSON blocks and strips incomplete blocks", () => {
    const base = makeTempDir("botvis-qc-fence-");
    const cp = new BotvisControlPlane({ dataDir: base });
    const repoPath = NodePath.join(base, "web-site");
    NodeFS.mkdirSync(repoPath, { recursive: true });
    cp.syncWorkspaceProjects([{ name: "web-site", path: repoPath }]);
    const projects = cp.store.listProjects();
    const webSite = projects.find((p) => p.name === "web-site")!;

    try {
      const raw = [
        "我为你整理了两个常用命令，请确认添加：",
        "",
        "```botvis-quick-command",
        JSON.stringify({
          reason: "常用开发与构建脚本",
          items: [
            {
              scope: "project",
              projectId: "web-site",
              name: "启动开发",
              command: "pnpm dev",
              category: "dev",
              longRunning: true,
            },
            {
              scope: "bot",
              name: "磁盘检查",
              command: "df -h",
              category: "ops",
            },
          ],
        }),
        "```",
      ].join("\n");

      const parsed = extractBotQuickCommandProposal(raw, {
        defaultScope: "bot",
        defaultBotId: "bot-default",
        availableProjects: projects,
      });
      expect(parsed.text).toBe("我为你整理了两个常用命令，请确认添加：");
      expect(parsed.proposal?.reason).toBe("常用开发与构建脚本");
      expect(parsed.proposal?.items).toHaveLength(2);
      expect(parsed.proposal?.items[0]?.projectId).toBe(webSite.id);
      expect(parsed.proposal?.items[0]?.workspaceRoot).toBe(webSite.workspaceRoot);
      expect(parsed.proposal?.items[1]?.scope).toBe("bot");
      expect(parsed.proposal?.items[1]?.botId).toBe("bot-default");

      const partial = '正在准备命令提案...\n\n```botvis-quick-command\n{"items":[{"name":"Dev';
      expect(stripIncompleteQuickCommandBlock(partial)).toBe("正在准备命令提案...");
    } finally {
      cp.close();
    }
  });

  it("handles ephemeral session background runs via HTTP + SSE: start, filter, restart, stop, auto-remove, and exited logs", async () => {
    const { repoA, repoB, api, webApp, cpHolder } = setupWebHarness();
    const syncRes = await api(BOTVIS_HTTP_ROUTES.projectsSync, {
      method: "POST",
      body: {
        projects: [
          { name: "repo-a", path: repoA },
          { name: "repo-b", path: repoB },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    const projects = syncRes.json.projects as Array<{ id: string; workspaceRoot: string }>;
    const projA = projects.find((p) => p.workspaceRoot === repoA)!;
    const projB = projects.find((p) => p.workspaceRoot === repoB)!;

    // Bind projA to bot-default so botId filtering picks up projA runs as well.
    cpHolder.cp?.updateBot("bot-default", {
      projectScope: { mode: "explicit", projectIds: [projA.id] },
    });

    const startedEvents: string[] = [];
    const exitedEvents: string[] = [];
    cpHolder.cp?.emitter.on("event", (ev: { type: string; aggregateId: string }) => {
      if (ev.type === "background_run.started") startedEvents.push(ev.aggregateId);
      if (ev.type === "background_run.exited") exitedEvents.push(ev.aggregateId);
    });

    // 1. Start a project-scoped background run and a bot-scoped background run
    const startProjRes = await api(BOTVIS_HTTP_ROUTES.backgroundRuns, {
      method: "POST",
      body: {
        label: "Repo A Watcher",
        scope: "project",
        projectId: projA.id,
        command: nodeScriptCommand(
          "console.log('PROJ_' + 'BG_READY'); setInterval(() => {}, 60000);",
        ),
        triggeredBy: "project_ui",
      },
    });
    expect(startProjRes.status).toBe(201);
    const projRun = startProjRes.json.run as { id: string; pid: number | null; status: string };
    expect(projRun.id.startsWith("bgrun_")).toBe(true);
    expect(projRun.status).toBe("running");

    const startBotRes = await api(BOTVIS_HTTP_ROUTES.backgroundRuns, {
      method: "POST",
      body: {
        label: "Bot Log Tail",
        scope: "bot",
        botId: "bot-default",
        conversationId: "conv_http_bg",
        command: nodeScriptCommand(
          "console.log('BOT_' + 'BG_READY'); setInterval(() => {}, 60000);",
        ),
        triggeredBy: "bot_ui",
      },
    });
    expect(startBotRes.status).toBe(201);
    const botRun = startBotRes.json.run as { id: string; pid: number | null };

    // Stream projRun until READY arrives via SSE
    const decoder = new TextDecoder();
    const projSse = await webApp.handler(
      new Request(`http://127.0.0.1${BOTVIS_HTTP_BASE_PATH}/background-runs/${projRun.id}/stream`),
    );
    expect(projSse.status).toBe(200);
    const projReader = projSse.body!.getReader();
    let projAccum = "";
    while (!projAccum.includes("PROJ_BG_READY")) {
      const part = await projReader.read();
      if (part.done) break;
      projAccum += decoder.decode(part.value, { stream: true });
    }
    expect(projAccum).toContain("PROJ_BG_READY");

    // 2. Filtering checks (Bot mode returns only its own bot-scoped runs, decoupled from projects)
    const listBotRes = await api(`${BOTVIS_HTTP_ROUTES.backgroundRuns}?botId=bot-default`);
    expect(listBotRes.status).toBe(200);
    expect((listBotRes.json.runs as Array<{ id: string }>).map((r) => r.id)).toEqual([botRun.id]);

    const listProjBRes = await api(
      `${BOTVIS_HTTP_ROUTES.backgroundRuns}?scope=project&projectId=${projB.id}`,
    );
    expect(listProjBRes.status).toBe(200);
    expect(listProjBRes.json.runs).toEqual([]);

    // 3. Restart projRun -> stops old run (closes SSE with exit) and starts replacement with new PID
    const restartRes = await api(`${BOTVIS_HTTP_BASE_PATH}/background-runs/${projRun.id}/restart`, {
      method: "POST",
      body: { triggeredBy: "project_ui" },
    });
    expect(restartRes.status).toBe(201);
    const restartedProjRun = restartRes.json.run as { id: string; pid: number | null };
    expect(restartedProjRun.id).not.toBe(projRun.id);
    expect(restartedProjRun.pid).not.toBe(projRun.pid);

    let projTailRaw = "";
    while (true) {
      const part = await projReader.read();
      if (part.done) break;
      projTailRaw += decoder.decode(part.value, { stream: true });
    }
    expect(projTailRaw).toContain('"type":"exit"');

    // Old run is no longer active; active count for projA stays 1
    const listProjARes = await api(
      `${BOTVIS_HTTP_ROUTES.backgroundRuns}?scope=project&workspaceRoot=${encodeURIComponent(repoA)}`,
    );
    expect(listProjARes.status).toBe(200);
    expect((listProjARes.json.runs as Array<{ id: string }>).map((r) => r.id)).toEqual([
      restartedProjRun.id,
    ]);

    // 4. Stop both active runs -> active list drops to empty immediately, logs stay accessible via exited ring
    const stopRestarted = await api(
      `${BOTVIS_HTTP_BASE_PATH}/background-runs/${restartedProjRun.id}/stop`,
      { method: "POST", body: {} },
    );
    expect(stopRestarted.status).toBe(200);
    expect((stopRestarted.json.run as { status: string }).status).toBe("stopped");

    const stopBot = await api(`${BOTVIS_HTTP_BASE_PATH}/background-runs/${botRun.id}/stop`, {
      method: "POST",
      body: {},
    });
    expect(stopBot.status).toBe(200);
    expect((stopBot.json.run as { status: string }).status).toBe("stopped");

    const listAfterStop = await api(`${BOTVIS_HTTP_ROUTES.backgroundRuns}?botId=bot-default`);
    expect(listAfterStop.status).toBe(200);
    expect(listAfterStop.json.runs).toEqual([]);

    // Exited run & logs are still readable for open log drawers
    const exitedGetRes = await api(`${BOTVIS_HTTP_BASE_PATH}/background-runs/${projRun.id}`);
    expect(exitedGetRes.status).toBe(200);
    expect((exitedGetRes.json.run as { status: string }).status).toBe("stopped");

    const exitedLogsRes = await api(`${BOTVIS_HTTP_BASE_PATH}/background-runs/${projRun.id}/logs`);
    expect(exitedLogsRes.status).toBe(200);
    expect(String(exitedLogsRes.json.content)).toContain("PROJ_BG_READY");

    expect(startedEvents).toContain(projRun.id);
    expect(startedEvents).toContain(restartedProjRun.id);
    expect(exitedEvents).toContain(projRun.id);
    expect(exitedEvents).toContain(restartedProjRun.id);
    expect(exitedEvents).toContain(botRun.id);
  });
});
