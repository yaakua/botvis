import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it } from "@effect/vitest";
import { MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import { McpServer } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { describe, expect } from "vite-plus/test";
import type { DomainEvent } from "@botvis/contracts";
import { ProjectStoreV2, ThreadManagementService } from "../../../apps/server/src/extensionApi.ts";

import { buildChatTurnPrompt, buildProjectTaskPrompt } from "./chatBridge.ts";
import {
  BotvisMcpToolsLive,
  createBotvisSchedule,
  deleteBotvisSchedule,
  dispatchBotvisBotTask,
  dispatchBotvisProjectTask,
  listBotvisQuickCommands,
  proposeBotvisQuickCommands,
  queryBotvisBots,
  queryBotvisProjects,
  queryBotvisSchedules,
  resolveCallerContext,
  updateBotvisSchedule,
} from "./mcpTools.ts";
import { BotvisControlPlane, BotvisControlPlaneService } from "./runtime.ts";

function setupControlPlaneWithProjects() {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-mcp-tools-"));
  const cp = new BotvisControlPlane({ dataDir: tmpDir });
  const dirs = ["alpha-web", "beta-api", "gamma-docs", "delta-cli", "epsilon-app", "zeta-site"].map(
    (name) => {
      const full = NodePath.join(tmpDir, name);
      NodeFS.mkdirSync(full, { recursive: true });
      return { name, path: full };
    },
  );
  cp.syncWorkspaceProjects(dirs);
  const projects = cp.store.listProjects();
  const alpha = projects.find((p) => p.name === "alpha-web")!;
  const beta = projects.find((p) => p.name === "beta-api")!;
  cp.updateProject(alpha.id, { userTags: ["web", "marketing"] });
  cp.updateProject(beta.id, { userTags: ["backend"] });
  return { tmpDir, cp, projects: cp.store.listProjects(), alpha, beta };
}

describe("botvis MCP tools & clean prompt builders", () => {
  it.effect("registers the thread memory tools during server startup", () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      expect(server.tools.map(({ tool }) => tool.name)).toEqual(
        expect.arrayContaining([
          "botvis_list_memory_topics",
          "botvis_get_memory_topic",
          "botvis_read_memory",
          "botvis_related_memories",
          "botvis_search_memories",
        ]),
      );
    }).pipe(
      Effect.provide(
        BotvisMcpToolsLive.pipe(
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provide(Layer.mock(BotvisControlPlaneService)({})),
        ),
      ),
    ),
  );

  it("queries projects on demand with keyword, tag, and Bot scope filters", () => {
    const { tmpDir, cp, alpha } = setupControlPlaneWithProjects();
    try {
      const bot = cp.store.saveBot({
        id: "bot-web-ops",
        name: "Web Ops",
        enabled: true,
        projectScope: { mode: "filter", tags: ["web"] },
      });

      const scoped = queryBotvisProjects(cp, {}, bot.id);
      expect(scoped.totalMatched).toBe(1);
      expect(scoped.projects[0]?.id).toBe(alpha.id);

      const allWithQuery = queryBotvisProjects(cp, { allProjects: true, query: "beta" }, bot.id);
      expect(allWithQuery.totalMatched).toBe(1);
      expect(allWithQuery.projects[0]?.name).toBe("beta-api");

      const byTag = queryBotvisProjects(cp, { allProjects: true, tag: "backend" });
      expect(byTag.totalMatched).toBe(1);
      expect(byTag.projects[0]?.name).toBe("beta-api");

      const limited = queryBotvisProjects(cp, { allProjects: true, limit: 2 });
      expect(limited.totalMatched).toBe(6);
      expect(limited.returned).toBe(2);
    } finally {
      cp.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.effect(
    "asks for user confirmation by default (with no 5-project cap) and supports direct dispatch when explicitly requested",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, projects, alpha, beta } = setupControlPlaneWithProjects();
        try {
          const bot = cp.store.saveBot({
            id: "bot-ops",
            name: "Ops Bot",
            enabled: true,
          });
          const conv = cp.store.inbox.createConversation({
            title: "Ops Chat",
            scope: "bot",
            botId: bot.id,
          });
          const callerThreadId = `botvis:conv:${conv.id}`;

          // Simulate an active streaming bot reply in the conversation
          const streamingReply = cp.store.inbox.addConversationMessage({
            conversationId: conv.id,
            senderType: "bot",
            senderId: bot.id,
            taskId: null,
            kind: "text",
            content: "",
            metadata: { status: "streaming" },
          });

          // Default call (requireConfirmation omitted) accepts all 6 projects (no 5-project cap)
          // and attaches a pending projectAction confirmation card to the active reply.
          const proposed = yield* dispatchBotvisProjectTask(
            cp,
            {
              title: "Audit all 6 repos",
              reason: "Select which repos to include in the dependency audit",
              prompt: "Check outdated packages",
              projectIds: projects.map((p) => p.id),
              executionMode: "per_project",
            },
            callerThreadId,
          );
          expect(proposed.ok).toBe(true);
          expect(proposed.awaitingConfirmation).toBe(true);
          if (!proposed.awaitingConfirmation) {
            throw new Error("Expected awaitingConfirmation=true");
          }
          expect(proposed.conversationId).toBe(conv.id);
          expect(proposed.messageId).toBe(streamingReply.id);
          expect(proposed.projects).toHaveLength(6);

          // No tasks have been spawned yet prior to user confirmation
          expect(cp.store.inbox.listTasks()).toHaveLength(0);

          // User confirms a subset of projects (2 of 6) via resolveProjectAction
          const confirmed = cp.resolveProjectAction(conv.id, streamingReply.id, {
            decision: "confirm",
            projectIds: [alpha.id, beta.id],
            executionMode: "per_project",
          });
          expect(confirmed.childTasks).toHaveLength(2);
          expect(confirmed.dispatchTargets).toHaveLength(2);

          // Explicit requireConfirmation: false dispatches immediately (single project)
          const single = yield* dispatchBotvisProjectTask(
            cp,
            {
              title: "Check alpha sitemap",
              prompt: "Verify sitemap.xml and robots.txt",
              projectIds: [alpha.id],
              requireConfirmation: false,
            },
            callerThreadId,
          );
          expect(single.ok).toBe(true);
          expect(single.awaitingConfirmation).toBe(false);
          if (single.awaitingConfirmation) {
            throw new Error("Expected awaitingConfirmation=false");
          }
          expect(single.executionMode).toBe("single_session");
          expect(single.childTaskIds).toHaveLength(0);
          const singleTask = cp.store.inbox.getTask(single.taskId);
          expect(singleTask?.assignedBotId).toBe(bot.id);
          expect(singleTask?.sourceConversationId).toBe(conv.id);
          expect(singleTask?.primaryProjectId).toBe(alpha.id);

          // Explicit requireConfirmation: false also accepts >5 projects with no artificial limit
          const directAllSix = yield* dispatchBotvisProjectTask(
            cp,
            {
              title: "Batch check 6 repos",
              prompt: "Run lint check",
              projectIds: projects.map((p) => p.id),
              executionMode: "per_project",
              requireConfirmation: false,
            },
            callerThreadId,
          );
          expect(directAllSix.ok).toBe(true);
          expect(directAllSix.awaitingConfirmation).toBe(false);
          if (!directAllSix.awaitingConfirmation) {
            expect(directAllSix.childTaskIds).toHaveLength(6);
          }

          // Rejects unknown project ID
          const unknownErr = yield* dispatchBotvisProjectTask(
            cp,
            {
              title: "Unknown",
              prompt: "Check repo",
              projectIds: ["non-existent-project"],
            },
            callerThreadId,
          ).pipe(Effect.flip);
          expect(unknownErr.message).toContain("Unknown project(s): non-existent-project");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it("keeps Bot chat and project task prompts clean without forced wrappers or catalog dumps", () => {
    const { tmpDir, cp, projects, alpha, beta } = setupControlPlaneWithProjects();
    try {
      const bot = cp.store.saveBot({
        id: "bot-clean",
        name: "Clean Bot",
        enabled: true,
        instructions: "Respond concisely in Chinese.",
      });

      const chatPrompt = buildChatTurnPrompt({
        bot,
        userContent: "帮我检查今天 Reddit 账号的 Karma 变化",
        managedProjects: projects,
        isFollowUp: false,
      });
      expect(chatPrompt).toContain("[Workspace Context Note] 6 local workspace project(s)");
      expect(chatPrompt).toContain("botvis_list_projects");
      expect(chatPrompt).not.toContain("```botvis-project-action");
      expect(chatPrompt).not.toContain("alpha-web");
      expect(chatPrompt).not.toContain("beta-api");

      // Single-project task prompt has no synthetic [Bot Role:] / [Target Project] / [Task:] wrappers
      const singleTask = cp.store.inbox.createTask({
        title: "Fix footer link",
        description: "Update the footer copyright year to 2026.",
        scope: "project",
        primaryProjectId: alpha.id,
        assignedBotId: bot.id,
      });
      const singleTaskPrompt = buildProjectTaskPrompt(bot, singleTask, [alpha]);
      expect(singleTaskPrompt).toBe(
        "Respond concisely in Chinese.\n\nUpdate the footer copyright year to 2026.",
      );
      expect(singleTaskPrompt).not.toContain("[Bot Role:");
      expect(singleTaskPrompt).not.toContain("[Target Project]");
      expect(singleTaskPrompt).not.toContain("[Task:");

      // Multi-project single session adds only a concise workspace paths note
      const multiTaskPrompt = buildProjectTaskPrompt(null, singleTask, [alpha, beta]);
      expect(multiTaskPrompt).toContain("[Workspace Context Note] Target workspace paths:");
      expect(multiTaskPrompt).toContain("alpha-web");
      expect(multiTaskPrompt).toContain("beta-api");
      expect(multiTaskPrompt).not.toContain("[Target Projects (Single Combined Session)]");
    } finally {
      cp.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.effect(
    "resolves Project chat context optionally and handles botvis_list_quick_commands / botvis_propose_quick_commands for Project & Bot threads",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha, beta } = setupControlPlaneWithProjects();
        try {
          // 1. Without ThreadManagementService / ProjectStoreV2 layers provided, resolveCallerContext stays safe
          const fallbackCtx = yield* resolveCallerContext(cp, "thread-proj-alpha");
          expect(fallbackCtx.isProjectThread).toBe(false);

          // Seed commands across alpha, beta, and a bot
          const bot = cp.store.saveBot({ id: "bot-dev", name: "Dev Bot", enabled: true });
          const botCmd = cp.createQuickCommand({
            scope: "bot",
            botId: bot.id,
            name: "Global Status",
            command: "uptime",
            category: "ops",
          });
          const betaCmd = cp.createQuickCommand({
            scope: "project",
            projectId: beta.id,
            name: "Beta Test",
            command: "pnpm test",
            category: "test",
          });

          // 2. Project chat thread context via optional ThreadManagementService + ProjectStoreV2
          const projectThreadId = ThreadId.make("thread-proj-alpha");
          const fakeThreads = Layer.mock(ThreadManagementService)({
            getThreadShell: (tid) =>
              Effect.succeed(
                tid === projectThreadId
                  ? ({
                      id: projectThreadId,
                      projectId: ProjectId.make("t3-alpha-id"),
                      worktreePath: null,
                    } as never)
                  : null,
              ),
          });
          const fakeProjectStore = Layer.mock(ProjectStoreV2)({
            get: (pid) =>
              Effect.succeed(
                String(pid) === "t3-alpha-id"
                  ? Option.some({
                      projectId: pid,
                      title: "alpha-web",
                      workspaceRoot: alpha.workspaceRoot,
                    } as never)
                  : Option.none(),
              ),
          });
          const projectCtxLayer = Layer.mergeAll(fakeThreads, fakeProjectStore);

          const resolvedProjectCtx = yield* resolveCallerContext(cp, String(projectThreadId)).pipe(
            Effect.provide(projectCtxLayer),
          );
          expect(resolvedProjectCtx.isProjectThread).toBe(true);
          expect(resolvedProjectCtx.projectId).toBe(alpha.id);
          expect(resolvedProjectCtx.workspaceRoot).toBe(alpha.workspaceRoot);

          // Project thread cannot propose scope=bot or cross-project commands
          const botScopeErr = yield* proposeBotvisQuickCommands(
            cp,
            { items: [{ scope: "bot", name: "Global", command: "df -h" }] },
            String(projectThreadId),
          ).pipe(Effect.provide(projectCtxLayer), Effect.flip);
          expect(botScopeErr.message).toMatch(/project-scoped/i);

          const crossProjErr = yield* proposeBotvisQuickCommands(
            cp,
            { items: [{ projectId: beta.id, name: "Cross", command: "pwd" }] },
            String(projectThreadId),
          ).pipe(Effect.provide(projectCtxLayer), Effect.flip);
          expect(crossProjErr.message).toMatch(/current project/i);

          // Valid Project thread proposal defaults scope="project" and infers alpha's projectId/workspaceRoot
          const projProposed = yield* proposeBotvisQuickCommands(
            cp,
            {
              reason: "Detected alpha dev scripts",
              items: [
                {
                  name: "Alpha Dev",
                  command: "pnpm dev",
                  category: "dev",
                  longRunning: true,
                },
              ],
            },
            String(projectThreadId),
          ).pipe(Effect.provide(projectCtxLayer));
          expect(projProposed.ok).toBe(true);
          expect(projProposed.awaitingConfirmation).toBe(true);
          expect(projProposed.count).toBe(1);
          expect(projProposed.items[0]?.scope).toBe("project");
          expect(projProposed.items[0]?.projectId).toBe(alpha.id);
          expect(projProposed.items[0]?.workspaceRoot).toBe(alpha.workspaceRoot);

          const confirmedProj = cp.resolveQuickCommandProposal(projProposed.proposalId, {
            decision: "confirm",
          });
          expect(confirmedProj.commands).toHaveLength(1);

          // List in Project thread stays strictly isolated to alpha
          const projListed = yield* listBotvisQuickCommands(cp, {}, String(projectThreadId)).pipe(
            Effect.provide(projectCtxLayer),
          );
          expect(projListed.commands.map((c) => c.name)).toEqual(["Alpha Dev"]);
          expect(projListed.commands.some((c) => c.id === botCmd.id || c.id === betaCmd.id)).toBe(
            false,
          );

          // 3. Bot thread supports both scope="bot" and scope="project" (by project name), attaching to active reply
          const conv = cp.store.inbox.createConversation({
            title: "Dev Bot Chat",
            scope: "bot",
            botId: bot.id,
          });
          const streamingReply = cp.store.inbox.addConversationMessage({
            conversationId: conv.id,
            senderType: "bot",
            senderId: bot.id,
            kind: "text",
            content: "",
            metadata: { status: "streaming" },
          });
          const botThreadId = `botvis:conv:${conv.id}`;

          const botProposed = yield* proposeBotvisQuickCommands(
            cp,
            {
              reason: "Useful bot + beta commands",
              items: [
                { scope: "bot", name: "Disk Check", command: "df -h", category: "ops" },
                {
                  scope: "project",
                  projectId: "beta-api",
                  name: "Beta Build",
                  command: "pnpm build",
                  category: "build",
                },
              ],
            },
            botThreadId,
          );
          expect(botProposed.ok).toBe(true);
          expect(botProposed.count).toBe(2);
          expect(botProposed.items[0]?.botId).toBe(bot.id);
          expect(botProposed.items[1]?.projectId).toBe(beta.id);
          expect(botProposed.items[1]?.workspaceRoot).toBe(beta.workspaceRoot);

          const replyWithProposal = cp.store.inbox.getConversationMessage(streamingReply.id);
          expect((replyWithProposal?.metadata?.quickCommandProposal as { id?: string })?.id).toBe(
            botProposed.proposalId,
          );

          // Fallback when no active streaming reply exists creates a Bot message with attached proposal
          cp.store.inbox.updateConversationMessage(streamingReply.id, {
            metadata: { status: "completed" },
          });
          const fallbackProposed = yield* proposeBotvisQuickCommands(
            cp,
            {
              reason: "Extra check",
              items: [{ scope: "bot", name: "Env Check", command: "node -v", category: "ops" }],
            },
            botThreadId,
          );
          const storedProp = cp.store.quickCommands.getProposal(fallbackProposed.proposalId);
          expect(storedProp?.messageId).not.toBeNull();
          const resolvedFallback = cp.resolveQuickCommandProposal(fallbackProposed.proposalId, {
            decision: "confirm",
          });
          expect(resolvedFallback.message?.id).toBe(storedProp?.messageId);
          expect(
            (resolvedFallback.message?.metadata?.quickCommandProposal as { status?: string })
              ?.status,
          ).toBe("confirmed");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "persists Project View projectAction & dispatchedTaskIds into botvis_thread_turn_context and supports botvis_list_bots / botvis_dispatch_bot_task",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha, beta } = setupControlPlaneWithProjects();
        const events: DomainEvent[] = [];
        const unsubscribe = cp.subscribe((evt) => events.push(evt));

        try {
          const opsBot = cp.store.saveBot({
            id: "bot-ops-active",
            name: "Ops Runner",
            role: "worker",
            enabled: true,
            description: "Executes release checks",
            tags: ["ops", "host-thread:hidden-thread"],
          });
          cp.store.saveBot({
            id: "bot-disabled",
            name: "Disabled Helper",
            role: "worker",
            enabled: false,
          });

          // 1. botvis_list_bots skips disabled bots by default and excludes host-thread tags from query matching
          const listedDefault = queryBotvisBots(cp, {});
          expect(listedDefault.bots.map((b) => b.id)).toContain(opsBot.id);
          expect(listedDefault.bots.map((b) => b.id)).not.toContain("bot-disabled");
          expect(queryBotvisBots(cp, { query: "hidden-thread" }).bots).toHaveLength(0);
          expect(queryBotvisBots(cp, { includeDisabled: true }).bots.map((b) => b.id)).toContain(
            "bot-disabled",
          );

          // 2. Project View caller context with getThreadRecords returning latest message
          const projectThreadId = ThreadId.make("thread-proj-alpha-2");
          const fakeThreads = Layer.mock(ThreadManagementService)({
            getThreadShell: (tid) =>
              Effect.succeed(
                tid === projectThreadId
                  ? ({
                      id: projectThreadId,
                      projectId: ProjectId.make("t3-alpha"),
                      worktreePath: null,
                    } as never)
                  : null,
              ),
            getThreadRecords: (tid) =>
              Effect.succeed(
                tid === projectThreadId
                  ? ({
                      messages: [{ id: MessageId.make("msg-proj-latest") }],
                    } as never)
                  : ({ messages: [] } as never),
              ),
          });
          const fakeProjectStore = Layer.mock(ProjectStoreV2)({
            get: (pid) =>
              Effect.succeed(
                String(pid) === "t3-alpha"
                  ? Option.some({
                      projectId: pid,
                      title: "alpha-web",
                      workspaceRoot: alpha.workspaceRoot,
                    } as never)
                  : Option.none(),
              ),
          });
          const projectCtxLayer = Layer.mergeAll(fakeThreads, fakeProjectStore);

          const convCountBefore = cp.store.inbox.listConversations().length;
          const proposed = yield* dispatchBotvisProjectTask(
            cp,
            {
              title: "Sync beta routes",
              reason: "Needs confirmation on cross-project dispatch",
              prompt: "Check routes in beta-api",
              projectIds: [beta.id],
            },
            String(projectThreadId),
          ).pipe(Effect.provide(projectCtxLayer));

          expect(proposed.ok).toBe(true);
          expect(proposed.awaitingConfirmation).toBe(true);
          expect(proposed.conversationId).toBeNull();
          expect(proposed.messageId).toBe("msg-proj-latest");
          expect(cp.store.inbox.listConversations()).toHaveLength(convCountBefore);

          // Direct project task dispatch stamps sourceThreadId and updates botvis_thread_turn_context
          const directProj = yield* dispatchBotvisProjectTask(
            cp,
            {
              title: "Verify alpha & beta",
              prompt: "Run lint in both repos",
              projectIds: [alpha.id, beta.id],
              executionMode: "per_project",
              requireConfirmation: false,
            },
            String(projectThreadId),
          ).pipe(Effect.provide(projectCtxLayer));

          expect(directProj.awaitingConfirmation).toBe(false);
          if (!directProj.awaitingConfirmation) {
            const rootTask = cp.store.inbox.getTask(directProj.taskId);
            expect(rootTask?.metadata?.sourceThreadId).toBe(String(projectThreadId));
            for (const childId of directProj.childTaskIds) {
              expect(cp.store.inbox.getTask(childId)?.metadata?.sourceThreadId).toBe(
                String(projectThreadId),
              );
            }
          }

          // 3. dispatchBotvisBotTask creates a Bot conversation when absent, records sourceThreadId & dispatchedTaskIds
          const botDispatched = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: opsBot.id,
              title: "Release audit",
              prompt: "Audit release readiness for beta-api",
              projectIds: [beta.id],
            },
            String(projectThreadId),
          ).pipe(Effect.provide(projectCtxLayer));

          expect(botDispatched.ok).toBe(true);
          expect(botDispatched.botId).toBe(opsBot.id);
          expect(botDispatched.threadId).toBe(`botvis:conv:${botDispatched.conversationId}`);

          const delegatedTask = cp.store.inbox.getTask(botDispatched.taskId);
          expect(delegatedTask?.assignedBotId).toBe(opsBot.id);
          expect(delegatedTask?.sourceConversationId).toBe(botDispatched.conversationId);
          expect(delegatedTask?.metadata?.sourceThreadId).toBe(String(projectThreadId));

          const enrichments = cp.store.inbox.listThreadTurnContexts(String(projectThreadId));
          const latestEnrichment = enrichments.find((e) => e.messageId === "msg-proj-latest");
          expect(latestEnrichment?.projectAction?.title).toBe("Sync beta routes");
          expect(latestEnrichment?.dispatchedTaskIds).toContain(botDispatched.taskId);
          if (!directProj.awaitingConfirmation) {
            expect(latestEnrichment?.dispatchedTaskIds).toContain(directProj.taskId);
          }

          expect(
            cp.store.inbox.listTasksForThread(String(projectThreadId)).map((t) => t.id),
          ).toContain(botDispatched.taskId);
          expect(
            cp.store.inbox
              .listTasksForThread(botDispatched.threadId, botDispatched.conversationId)
              .map((t) => t.id),
          ).toContain(botDispatched.taskId);
          expect(events.some((e) => e.type === "thread.context_updated")).toBe(true);

          // Rejects disabled bots
          const disabledErr = yield* dispatchBotvisBotTask(
            cp,
            { botId: "bot-disabled", prompt: "Should fail" },
            String(projectThreadId),
          ).pipe(Effect.provide(projectCtxLayer), Effect.flip);
          expect(disabledErr.message).toMatch(/disabled/i);

          // 4. botvis_list_schedules / botvis_update_schedule: list caller Bot schedules (including paused) and apply direct updates
          const sched = cp.store.schedules.createSchedule({
            name: "服务器监控 · 每月 CDN/SSL 核对",
            promptTemplate: "执行每月 CDN/SSL 核对。",
            cron: "0 10 1 * *",
            timezone: "Asia/Shanghai",
            botId: opsBot.id,
            enabled: false,
          });
          cp.store.schedules.createSchedule({
            name: "其他 Bot 日报",
            promptTemplate: "生成日报。",
            cron: "0 9 * * *",
            timezone: "Asia/Shanghai",
            botId: "bot-default",
            enabled: true,
          });

          const listedOwn = queryBotvisSchedules(cp, {}, opsBot.id);
          expect(listedOwn.total).toBe(1);
          expect(listedOwn.schedules[0]?.id).toBe(sched.id);
          expect(listedOwn.schedules[0]?.enabled).toBe(false);

          const listedAll = queryBotvisSchedules(cp, { botId: "all" }, opsBot.id);
          expect(listedAll.total).toBe(2);

          const updated = updateBotvisSchedule(
            cp,
            {
              scheduleId: sched.name,
              cron: "30 9 15 * *",
              enabled: true,
              promptTemplate: "执行每月 15 日 CDN/SSL 核对并输出摘要。",
            },
            opsBot.id,
          );
          expect(updated.ok).toBe(true);
          expect(updated.changedFields).toEqual(["promptTemplate", "cron", "enabled"]);
          expect(updated.changes.cron).toEqual({ before: "0 10 1 * *", after: "30 9 15 * *" });
          expect(updated.changes.enabled).toEqual({ before: false, after: true });
          expect(cp.store.schedules.getSchedule(sched.id)?.enabled).toBe(true);
          expect(cp.store.schedules.getSchedule(sched.id)?.cron).toBe("30 9 15 * *");
          expect(events.some((e) => e.type === "schedule.updated")).toBe(true);

          expect(() =>
            updateBotvisSchedule(cp, { scheduleId: sched.id, cron: "not-a-cron" }, opsBot.id),
          ).toThrow(/5-field cron/i);

          // 5. botvis_create_schedule / botvis_delete_schedule: create with defaults & explicit project names, then delete
          const created = createBotvisSchedule(
            cp,
            {
              name: "每日巡检 08:30",
              promptTemplate: "检查线上服务健康状态并汇报异常。",
              cron: "30 8 * * *",
              timezone: "Asia/Shanghai",
              targetProjectIds: ["alpha-web"],
            },
            opsBot.id,
          );
          expect(created.ok).toBe(true);
          expect(created.schedule.botId).toBe(opsBot.id);
          expect(created.schedule.enabled).toBe(true);
          expect(created.schedule.projectScopeMode).toBe("explicit");
          expect(created.schedule.targetProjectIds).toHaveLength(1);
          expect(cp.store.schedules.getSchedule(created.schedule.id)?.name).toBe("每日巡检 08:30");
          expect(events.some((e) => e.type === "schedule.created")).toBe(true);

          expect(() =>
            createBotvisSchedule(
              cp,
              {
                name: "缺少 Bot",
                promptTemplate: "test",
                cron: "0 9 * * *",
              },
              null,
            ),
          ).toThrow(/botId.*required/i);

          expect(() =>
            createBotvisSchedule(
              cp,
              {
                name: "非法 Cron",
                promptTemplate: "test",
                cron: "bad",
              },
              opsBot.id,
            ),
          ).toThrow(/5-field cron/i);

          const deleted = deleteBotvisSchedule(cp, { scheduleId: "每日巡检 08:30" }, opsBot.id);
          expect(deleted.ok).toBe(true);
          expect(deleted.deletedId).toBe(created.schedule.id);
          expect(cp.store.schedules.getSchedule(created.schedule.id)).toBeNull();
          expect(events.some((e) => e.type === "schedule.deleted")).toBe(true);

          expect(() =>
            deleteBotvisSchedule(cp, { scheduleId: created.schedule.id }, opsBot.id),
          ).toThrow(/Unknown schedule/i);
        } finally {
          unsubscribe();
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );
});
