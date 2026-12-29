// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import {
  McpInvocationContext,
  ThreadManagementService,
} from "../../../../apps/server/src/extensionApi.ts";
import { liveThreadShell } from "../../../../apps/server/src/mcp/McpToolAccess.testkit.ts";
import { HandlersLayer } from "../../../../apps/server/src/mcp/McpToolAccess.ts";
import * as Exposure from "../../../../apps/server/src/mcp/McpToolExposure.ts";
import * as Handlers from "../../../../apps/server/src/mcp/toolkits/toolSearch/handlers.ts";
import { ToolSearchToolkit } from "../../../../apps/server/src/mcp/toolkits/toolSearch/tools.ts";
import { BotvisControlPlane } from "../runtime.ts";

it.effect(
  "delivers only visible tool clauses once across concurrent searches and both aliases",
  () =>
    Effect.gen(function* () {
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-tool-memory-"));
      const cp = new BotvisControlPlane({ dataDir: root });
      try {
        const projects = ["alpha", "private"].map((name) => {
          const path = NodePath.join(root, name);
          NodeFS.mkdirSync(path);
          return { name, path };
        });
        cp.syncWorkspaceProjects(projects);
        const projectId = ProjectId.make(
          cp.store.listProjects().find((p) => p.name === "alpha")!.id,
        );
        let threadId = ThreadId.make("thread-test");
        const save = (project: string, tool: string, content: string) =>
          cp.store.governance.saveBotMemory({
            scope: "project",
            projectId: project,
            botId: null,
            topics: [tool],
            category: "constraint",
            content,
            sourceRef: "manual",
            contentRef: "inline:" + tool,
          });
        const clause = "部署前应核实目标环境。" + "x".repeat(100) + "完整条款结束。";
        const visible = save(projectId, "mock.deploy", clause);
        save(
          cp.store.listProjects().find((p) => p.name === "private")!.id,
          "mock.deploy",
          "SECRET",
        );
        const tools = [
          "mock.deploy",
          "coral_census",
          "botvis_read_memory",
          ...Array.from({ length: 6 }, (_, i) => "sample_" + i),
        ];
        const natural = save(projectId, "when/coral census", "Log the reef depth first");
        for (const tool of tools.slice(2)) save(projectId, tool, 'a"\n'.repeat(120) + tool);
        const exposure = Exposure.make(
          () => tools.map((name) => ({ name, description: name })),
          () => Effect.void,
        );
        yield* exposure.registerExternalGateway(cp.mcpGateway.asExposureGateway());
        let run = RunId.make("run-1");
        const built = yield* ToolSearchToolkit;
        const search = (query: string, cursor?: string, alias = false) =>
          built
            .handle(alias ? "connector_tool_search" : "tool_search", {
              query,
              scope: "builtin",
              limit: 1,
              ...(cursor ? { cursor } : {}),
            })
            .pipe(
              Stream.unwrap,
              Stream.run(Sink.last()),
              Effect.flatMap(Effect.fromOption),
              Effect.map(
                ({ encodedResult }) =>
                  JSON.parse(JSON.stringify(encodedResult)) as {
                    tools: unknown[];
                    memoryHints?: { id: string; text: string; complete: boolean }[];
                  },
              ),
              Effect.provideService(Exposure.McpToolExposure, exposure),
              Effect.provideService(McpInvocationContext, {
                thread: {
                  threadId,
                  providerInstanceId: ProviderInstanceId.make("codex"),
                  providerSessionId: "session",
                },
                environmentId: EnvironmentId.make("local"),
                requestNamespace: "scope",
                capabilities: new Set(["orchestration"] as const),
                issuedAt: 1,
                client: undefined,
              }),
              Effect.provide(
                Layer.mock(ThreadManagementService)({
                  getThreadShell: (id) =>
                    Effect.succeed({ ...liveThreadShell(id, { activeRunId: run }), projectId }),
                }),
              ),
            );
        expect((yield* search("mock.deploy", "1")).memoryHints).toBeUndefined();
        expect((yield* search("botvis_read_memory")).memoryHints).toBeUndefined();
        const first = yield* Effect.all(
          [search("mock.deploy"), search("mock.deploy", undefined, true)],
          { concurrency: "unbounded" },
        );
        for (const page of first) expect(page.tools).toMatchObject([{ name: "mock.deploy" }]);
        expect(first.flatMap((result) => result.memoryHints ?? [])).toMatchObject([
          { id: visible.id, text: clause, complete: true },
        ]);
        expect(JSON.stringify(first)).not.toContain("SECRET");
        expect((yield* search("coral_census")).memoryHints).toMatchObject([
          { id: natural.id, text: natural.content },
        ]);
        const more = yield* Effect.forEach(tools.slice(3), (tool) => search(tool), {
          concurrency: "unbounded",
        });
        const lengths = [...first, ...more].map(({ memoryHints }) =>
          memoryHints ? JSON.stringify({ memoryHints }).length : 0,
        );
        expect(Math.max(...lengths)).toBeLessThanOrEqual(480);
        expect(lengths.reduce((a, b) => a + b)).toBeLessThanOrEqual(1200);
        const summaries = more.flatMap((result) => result.memoryHints ?? []);
        expect(summaries.length).toBeGreaterThan(0);
        expect(summaries.length).toBeLessThan(more.length);
        for (const summary of summaries)
          expect(summary).toMatchObject({ level: "summary", complete: false });
        const bot = cp.store.saveBot({
          id: "test-bot",
          name: "Test",
          enabled: true,
          projectScope: { mode: "all" },
        });
        const schedule = cp.store.schedules.createSchedule({
          botId: bot.id,
          name: "Test",
          cron: "1 1 * * *",
          timezone: "UTC",
          enabled: false,
          promptTemplate: "Test",
          inheritBotMemory: false,
        });
        const task = cp.store.inbox.createTask({
          title: "Test",
          scope: "project",
          primaryProjectId: projectId,
          assignedBotId: bot.id,
          scheduleId: schedule.id,
          source: "schedule",
        });
        const child = cp.store.inbox.createTask({
          title: "Child",
          scope: "project",
          primaryProjectId: projectId,
          assignedBotId: bot.id,
          parentTaskId: task.id,
          source: "chat",
        });
        threadId = ThreadId.make("botvis:task:" + child.id);
        expect((yield* search("mock.deploy")).memoryHints).toBeUndefined();
        cp.store.schedules.updateSchedule(schedule.id, { inheritBotMemory: true });
        expect((yield* search("mock.deploy")).memoryHints).toMatchObject([{ id: visible.id }]);
        threadId = ThreadId.make("thread-test");
        run = RunId.make("run-2");
        expect((yield* search("mock.deploy")).memoryHints).toMatchObject([{ id: visible.id }]);
        cp.store.governance.deleteBotMemory(visible.id);
        run = RunId.make("run-3");
        expect((yield* search("mock.deploy")).memoryHints).toBeUndefined();
        yield* exposure.registerExternalGateway({
          ...cp.mcpGateway.asExposureGateway(),
          discoverMemoryHints: () => Effect.die("advisory lookup unavailable"),
        });
        expect(yield* search("mock.deploy")).toEqual({
          tools: [{ name: "mock.deploy", description: "mock.deploy" }],
        });
      } finally {
        cp.close();
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(HandlersLayer.layer(Handlers.layer)), Effect.scoped),
);
