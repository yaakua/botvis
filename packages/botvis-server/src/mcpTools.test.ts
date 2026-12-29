import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it } from "@effect/vitest";
import {
  MessageId,
  ProjectId,
  ThreadId,
  EnvironmentId,
  ProviderInstanceId,
  ScheduledTaskId,
} from "@t3tools/contracts";
import { McpSchema, McpServer } from "effect/ai";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { describe, expect, vi } from "vite-plus/test";
import { readInboxProposal, type DomainEvent } from "@botvis/contracts";
import { ScheduledTaskService } from "../../../apps/server/src/scheduledTasks/ScheduledTaskService.ts";
import { liveThreadShell } from "../../../apps/server/src/mcp/McpToolAccess.testkit.ts";
import {
  McpInvocationContext,
  ProjectStoreV2,
  ProviderRegistry,
  ThreadManagementService,
} from "../../../apps/server/src/extensionApi.ts";
import { ProjectService } from "../../../apps/server/src/project/ProjectService.ts";
import { ServerSettingsService } from "../../../apps/server/src/serverSettings.ts";

import {
  buildChatTurnPrompt,
  buildProjectTaskPrompt,
  deliverBotTaskCompletionWake,
} from "./chatBridge.ts";
import {
  BOT_DISPATCH_WAKE_NEXT,
  BotvisMcpToolsLive,
  createBotvisSchedule,
  deleteBotvisSchedule,
  dispatchBotvisBotTask,
  dispatchBotvisProjectTask,
  listBotvisQuickCommands,
  listBotvisSecrets,
  proposeBotvisQuickCommands,
  resolveBotvisSecret,
  submitBotvisInboxItem,
  queryBotvisBots,
  queryBotvisProjects,
  queryBotvisSchedules,
  resolveCallerContext,
  saveBotvisSecret,
  updateBotvisSchedule,
} from "./mcpTools.ts";
import { BotvisControlPlane, BotvisControlPlaneService } from "./runtime.ts";
import { dataToolNames } from "./dataHubTools.ts";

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
          ...dataToolNames,
          "botvis_manage_webhook",
          "botvis_list_memory_topics",
          "botvis_get_memory_topic",
          "botvis_recall_memory",
          "botvis_read_memory",
          "botvis_related_memories",
          "botvis_search_memories",
          "botvis_save_memory",
          "botvis_forget_memory",
          "botvis_list_secrets",
          "botvis_save_secret",
          "botvis_resolve_secret",
        ]),
      );
    }).pipe(
      Effect.provide(
        BotvisMcpToolsLive.pipe(
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provide(
            Layer.effect(
              BotvisControlPlaneService,
              Effect.acquireRelease(Effect.sync(setupControlPlaneWithProjects), ({ cp, tmpDir }) =>
                Effect.sync(() => {
                  cp.close();
                  NodeFS.rmSync(tmpDir, { recursive: true, force: true });
                }),
              ).pipe(Effect.map(({ cp }) => cp)),
            ),
          ),
        ),
      ),
    ),
  );

  it.effect("allows webhook creation only in a user-initiated Bot chat", () =>
    Effect.gen(function* () {
      const { tmpDir, cp } = setupControlPlaneWithProjects();
      try {
        const botId = "bot-default";
        const id = cp.store.inbox.createConversation({ title: "Main", scope: "bot", botId }).id;
        const hook = cp.store.inbox.createConversation({
          id: "conv_hook_alert",
          title: "Alert",
          scope: "bot",
          botId,
        }).id;
        const info = { name: "test", version: "1" };
        const protocolVersion = "2025-06-18";
        const client = McpSchema.McpServerClient.of({
          clientId: 1,
          clientInfo: info,
          protocolVersion,
          clientCapabilities: {},
          initializePayload: { protocolVersion, capabilities: {}, clientInfo: info },
          getClient: Effect.die("unused"),
        });
        const call = (
          threadId: ThreadId,
          data?: { name: string; arguments: Record<string, unknown> },
        ) =>
          Effect.gen(function* () {
            const server = yield* McpServer.McpServer;
            return yield* server
              .callTool(
                data ?? {
                  name: "botvis_manage_webhook",
                  arguments: {
                    action: "create",
                    name: "Deploy",
                    promptTemplate: "Check {{body.domain}}",
                  },
                },
              )
              .pipe(
                Effect.provideService(McpInvocationContext, {
                  environmentId: EnvironmentId.make("local"),
                  requestNamespace: "bot-chat",
                  thread: {
                    threadId,
                    providerSessionId: "bot-chat",
                    providerInstanceId: ProviderInstanceId.make("codex"),
                  },
                  client: undefined,
                  capabilities: new Set(["orchestration"] as const),
                  issuedAt: 1,
                }),
                Effect.provideService(McpSchema.McpServerClient, client),
              );
          });
        const layer = BotvisMcpToolsLive.pipe(
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provideMerge(Layer.succeed(BotvisControlPlaneService, cp)),
          Layer.provideMerge(
            Layer.mock(ThreadManagementService)({
              getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
              getThreadRecords: () =>
                Effect.succeed({
                  runs: [{ id: "run:mcp-test", userMessageId: "message" }],
                  messages: [
                    { id: "message", role: "user", createdBy: "user", text: "Create a webhook" },
                  ],
                } as never),
            }),
          ),
          Layer.provideMerge(
            Layer.mock(ScheduledTaskService)({
              list: () => Effect.succeed({ tasks: [] }),
              upsert: (input) =>
                Effect.succeed({
                  task: {
                    ...input,
                    id: ScheduledTaskId.make("hook"),
                    webhook: { path: "/secret", url: "https://example.com/secret" },
                  },
                } as never),
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const botThread = ThreadId.make("botvis:conv:" + id);
          const query = {
            name: "botvis_data_query",
            arguments: { spaceId: "hub", tableId: "projects" },
          };
          expect((yield* call(botThread, query)).isError).toBe(true);
          cp.assetHub.executeData("set_grant", { ...query.arguments, botId, access: "read" });
          const allowed = yield* call(botThread, query);
          expect(allowed.content).toEqual([
            { type: "text", text: expect.stringContaining('"total":') },
          ]);
          const dataCall = (action: string, args: Record<string, unknown>) =>
            call(botThread, { name: `botvis_data_${action}`, arguments: args });
          const created = yield* dataCall("create_space", { name: "Publishing" });
          expect(created.isError).not.toBe(true);
          const content = created.content[0];
          if (content?.type !== "text") throw new Error("Missing Data Hub result");
          const { space } = JSON.parse(content.text) as { space: { id: string } };
          const ref = { spaceId: space.id, tableId: "posts" };
          const fields = [{ id: "title", name: "Title", type: "text" }];
          expect((yield* dataCall("list_spaces", {})).content).toEqual([
            { type: "text", text: expect.stringContaining(space.id) },
          ]);
          expect(
            (yield* dataCall("create_table", {
              spaceId: "hub",
              id: "denied",
              name: "Denied",
              fields,
            })).isError,
          ).toBe(true);
          expect(
            (yield* dataCall("create_table", {
              ...ref,
              id: ref.tableId,
              name: "Posts",
              fields,
            })).isError,
          ).not.toBe(true);
          expect((yield* dataCall("describe_table", ref)).content).toEqual([
            { type: "text", text: expect.stringContaining('"title"') },
          ]);
          expect(
            (yield* dataCall("insert", {
              ...ref,
              values: { title: "First post" },
            })).isError,
          ).not.toBe(true);
          const page = yield* dataCall("query", ref);
          const pageContent = page.content[0];
          if (pageContent?.type !== "text") throw new Error("Missing records");
          const { rows } = JSON.parse(pageContent.text) as { rows: { id: string }[] };
          const row = { ...ref, id: rows[0]!.id };
          expect(
            (yield* dataCall("update", {
              ...row,
              values: { title: "Revised post" },
            })).isError,
          ).not.toBe(true);
          expect(
            (yield* dataCall("alter_table", {
              ...ref,
              name: "Calendar",
              fields: [...fields, { id: "status", name: "Status", type: "text" }],
            })).isError,
          ).not.toBe(true);
          expect((yield* dataCall("query", ref)).content).toEqual([
            { type: "text", text: expect.stringContaining("Revised post") },
          ]);
          expect((yield* dataCall("delete", row)).isError).not.toBe(true);
          expect((yield* dataCall("delete_table", { ...ref, confirm: false })).isError).toBe(true);
          expect((yield* dataCall("delete_table", { ...ref, confirm: true })).isError).not.toBe(
            true,
          );
          expect(
            (yield* dataCall("delete_space", { spaceId: space.id, confirm: true })).isError,
          ).not.toBe(true);

          // Asset Hub save disambiguation: single project auto-resolves; multiple projects require explicit choice
          const store = cp.assetHub.requireStore();
          const projA = store.createProject({ name: "Alpha Brand", slug: "alpha-brand" });
          const singlePkg = yield* call(botThread, {
            name: "botvis_asset_hub_save_package",
            arguments: { title: "Single project draft", body_text: "Hello" },
          });
          expect(singlePkg.isError).not.toBe(true);
          expect(singlePkg.content).toEqual([
            { type: "text", text: expect.stringContaining(projA.id) },
          ]);

          const projB = store.createProject({ name: "Beta Brand", slug: "beta-brand" });
          const ambiguousPkg = yield* call(botThread, {
            name: "botvis_asset_hub_save_package",
            arguments: { title: "Ambiguous draft", body_text: "Hello" },
          });
          expect(ambiguousPkg.isError).toBe(true);
          expect(ambiguousPkg.content).toEqual([
            { type: "text", text: expect.stringContaining("Multiple Data Hub projects exist") },
          ]);
          expect(ambiguousPkg.content).toEqual([
            { type: "text", text: expect.stringContaining(projB.id) },
          ]);

          const explicitPkg = yield* call(botThread, {
            name: "botvis_asset_hub_save_package",
            arguments: { project_id: projB.id, title: "Explicit draft", body_text: "Hello" },
          });
          expect(explicitPkg.isError).not.toBe(true);
          expect(explicitPkg.content).toEqual([
            { type: "text", text: expect.stringContaining(projB.id) },
          ]);

          const ambiguousAsset = yield* call(botThread, {
            name: "botvis_asset_hub_save_asset",
            arguments: { title: "Ambiguous note", content_text: "Body" },
          });
          expect(ambiguousAsset.isError).toBe(true);
          expect(ambiguousAsset.content).toEqual([
            { type: "text", text: expect.stringContaining("Multiple Data Hub projects exist") },
          ]);

          const publicAsset = yield* call(botThread, {
            name: "botvis_asset_hub_save_asset",
            arguments: { title: "Public note", scope: "public", content_text: "Body" },
          });
          expect(publicAsset.isError).not.toBe(true);

          const explicitAsset = yield* call(botThread, {
            name: "botvis_asset_hub_save_asset",
            arguments: { title: "Project note", project_id: projA.id, content_text: "Body" },
          });
          expect(explicitAsset.isError).not.toBe(true);
          expect(explicitAsset.content).toEqual([
            { type: "text", text: expect.stringContaining(projA.id) },
          ]);

          const result = yield* call(ThreadId.make("botvis:conv:" + id));
          expect(result.content).toEqual([
            { type: "text", text: expect.stringContaining('"botId":"bot-default"') },
          ]);
          expect(JSON.stringify(result.content)).not.toContain("/secret");
          expect((yield* call(ThreadId.make("botvis:conv:" + hook))).isError).toBe(true);
          expect((yield* call(ThreadId.make("project-thread"))).isError).toBe(true);
        }).pipe(Effect.provide(layer));
      } finally {
        cp.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      }
    }),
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
          expect(
            cp.store.inbox.listThreadTurnContexts(callerThreadId).some((row) => row.projectAction),
          ).toBe(false);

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

  it.effect(
    "dispatches unambiguous single-project Bot tasks directly and confirms multi-project or ambiguous targets",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha, beta } = setupControlPlaneWithProjects();
        try {
          const conv = cp.store.inbox.createConversation({
            title: "Mentions",
            scope: "bot",
            botId: "bot-default",
          });
          const threadId = `botvis:conv:${conv.id}`;
          const dispatch = (
            text: string,
            projectIds: string[],
            extra?: {
              readonly selectionMode?: "single" | "multiple";
              readonly requireConfirmation?: boolean;
            },
          ) =>
            dispatchBotvisProjectTask(
              cp,
              {
                title: "Check routes",
                prompt: "Check @alpha-web and @beta-api",
                projectIds,
                ...extra,
              },
              threadId,
            ).pipe(
              Effect.provide(
                Layer.mock(ThreadManagementService)({
                  getThreadShell: () => Effect.succeed({ activeRunId: "active" } as never),
                  getThreadRecords: () =>
                    Effect.succeed({
                      runs: [{ id: "active", userMessageId: "current" }],
                      messages: [
                        { id: "old", role: "user", createdBy: "user", text: "@beta-api" },
                        { id: "current", role: "user", createdBy: "user", text },
                        { id: "reply", role: "assistant", text: "@beta-api" },
                        { id: "queued", role: "user", createdBy: "user", text: "@beta-api" },
                      ],
                    } as never),
                }),
              ),
            );
          expect((yield* dispatch("@alpha-web 修改接口", [alpha.id])).awaitingConfirmation).toBe(
            false,
          );
          expect((yield* dispatch("认可", [beta.id])).awaitingConfirmation).toBe(false);
          expect((yield* dispatch("检查 beta-api", [beta.id])).awaitingConfirmation).toBe(false);
          expect(
            (yield* dispatch('@"alpha-web"，@beta-api 检查', [alpha.id, beta.id]))
              .awaitingConfirmation,
          ).toBe(false);
          expect(
            (yield* dispatch("@alpha-web、@beta-api 检查", [alpha.id, beta.id]))
              .awaitingConfirmation,
          ).toBe(false);

          const count = cp.store.inbox.listTasks().length;
          expect(
            (yield* dispatch("@alpha-web 修改接口", [alpha.id, beta.id])).awaitingConfirmation,
          ).toBe(true);
          expect((yield* dispatch("@alpha-web 修改接口", [beta.id])).awaitingConfirmation).toBe(
            true,
          );
          expect(
            (yield* dispatch("帮我改一下项目", [beta.id], {
              selectionMode: "multiple",
            })).awaitingConfirmation,
          ).toBe(true);
          expect(
            (yield* dispatch("帮我改一下项目", [beta.id], {
              requireConfirmation: true,
            })).awaitingConfirmation,
          ).toBe(true);
          cp.updateProject(beta.id, { aliases: ["alpha-web"] });
          expect((yield* dispatch("@alpha-web 修改接口", [alpha.id])).awaitingConfirmation).toBe(
            true,
          );
          expect(cp.store.inbox.listTasks()).toHaveLength(count);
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

          // 3. Bot dispatch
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

          const legacyRequest = {
            botId: opsBot.id,
            prompt: "Check deployment logs",
            conversationId: botDispatched.conversationId,
          };
          const incoming = yield* Effect.all(
            [
              dispatchBotvisBotTask(cp, legacyRequest, String(projectThreadId)),
              dispatchBotvisBotTask(
                cp,
                { botId: opsBot.id, prompt: "Review alerts" },
                botDispatched.threadId,
              ),
            ],
            { concurrency: "unbounded" },
          ).pipe(Effect.provide(projectCtxLayer));
          expect(new Set([botDispatched, ...incoming].map((result) => result.threadId)).size).toBe(
            3,
          );
          for (const result of incoming) {
            const messages = cp.store.inbox.listRecentConversationMessages(
              result.conversationId,
              10,
            );
            expect(messages.map((message) => message.taskId)).toEqual([
              result.taskId,
              result.taskId,
            ]);
          }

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

  it.effect(
    "submits Findings and Proposed Tasks via botvis_submit_inbox_item with dedupeKey anti-spam",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha } = setupControlPlaneWithProjects();
        const events: DomainEvent[] = [];
        const unsubscribe = cp.subscribe((evt) => events.push(evt));
        try {
          const opsBot = cp.store.saveBot({
            id: "bot-ops-inbox",
            name: "Ops Chief",
            role: "worker",
            enabled: true,
          });

          const first = yield* submitBotvisInboxItem(cp, {
            kind: "proposed_task",
            title: "Sync docs for v2.1 release",
            summary: "Detected 3 undocumented API changes since v2.0.",
            evidence: ["packages/contracts/src/http.ts", "CHANGELOG.md"],
            recommendation: "Open a docs PR targeting main",
            executionPrompt: "Update docs for v2.1 release endpoints",
            targetProjectIds: [alpha.name],
            targetBotId: opsBot.id,
            priority: "high",
            sourceLabel: "Release Routine",
            dedupeKey: "docs-sync-v2.1",
          });
          expect(first.ok).toBe(true);
          expect(first.deduplicated).toBe(false);
          expect(first.status).toBe("idea");

          const stored = cp.store.inbox.getTask(first.taskId);
          expect(stored?.needsAction).toBe(true);
          expect(stored?.primaryProjectId).toBe(alpha.id);
          expect(stored?.assignedBotId).toBe(opsBot.id);
          expect(readInboxProposal(stored)).toMatchObject({
            kind: "proposed_task",
            dedupeKey: "docs-sync-v2.1",
            sourceLabel: "Release Routine",
            resolution: null,
          });

          // Repeating the same dedupeKey updates in place instead of spamming duplicates
          const second = yield* submitBotvisInboxItem(cp, {
            kind: "proposed_task",
            title: "Sync docs for v2.1 release (4 changes)",
            summary: "Detected 4 undocumented API changes since v2.0.",
            targetProjectIds: [alpha.id],
            targetBotId: opsBot.id,
            priority: "urgent",
            dedupeKey: "docs-sync-v2.1",
          });
          expect(second.deduplicated).toBe(true);
          expect(second.taskId).toBe(first.taskId);
          expect(cp.store.inbox.getTask(first.taskId)?.priority).toBe("urgent");
          expect(cp.store.inbox.listTasks({ status: "idea" })).toHaveLength(1);

          const finding = yield* submitBotvisInboxItem(cp, {
            kind: "finding",
            title: "Demo environment is live for pilot customer",
            summary: "Engineering enabled demo while sales is waiting on prod credentials.",
            evidence: ["#sales", "#eng"],
          });
          expect(finding.ok).toBe(true);
          expect(finding.kind).toBe("finding");
          expect(cp.store.inbox.listTasks({ status: "idea" })).toHaveLength(2);
          expect(events.filter((e) => e.type === "task.created")).toHaveLength(2);
          expect(events.some((e) => e.type === "task.updated")).toBe(true);

          // Dismissing attention on an inbox proposal acknowledges it and prevents the same dedupeKey from recreating it.
          const dismissed = cp.store.inbox.batchTaskAction({
            action: "dismiss_attention",
            taskIds: [first.taskId],
            reason: "mobile_user_confirmed",
          });
          expect(dismissed.succeeded).toBe(1);
          expect(dismissed.items[0]?.taskStatus).toBe("done");
          const afterDismiss = cp.store.inbox.getTask(first.taskId);
          expect(afterDismiss?.status).toBe("done");
          expect(afterDismiss?.needsAction).toBe(false);
          expect(readInboxProposal(afterDismiss)).toMatchObject({
            dedupeKey: "docs-sync-v2.1",
            resolution: "acknowledged",
            resolvedNote: "mobile_user_confirmed",
          });

          const suppressed = yield* submitBotvisInboxItem(cp, {
            kind: "proposed_task",
            title: "Sync docs for v2.1 release (re-check)",
            summary: "Recurring check saw the same state again.",
            targetProjectIds: [alpha.id],
            targetBotId: opsBot.id,
            dedupeKey: "docs-sync-v2.1",
          });
          expect(suppressed.ok).toBe(true);
          expect(suppressed.deduplicated).toBe(true);
          expect(suppressed.taskId).toBe(first.taskId);
          expect(suppressed.status).toBe("done");
          expect(cp.store.inbox.getTask(first.taskId)?.needsAction).toBe(false);
          expect(cp.store.inbox.listTasks({ status: "idea", needsAction: true })).toHaveLength(1);
        } finally {
          unsubscribe();
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "saves, lists, and strictly resolves Botvis Vault secrets without leaking plaintext",
    () =>
      Effect.sync(() => {
        const { tmpDir, cp, alpha } = setupControlPlaneWithProjects();
        try {
          const callerBotA = {
            threadId: "botvis:conv:conv-a",
            botId: "bot-domain",
            conversationId: "conv-a",
            parentTaskId: null,
            projectId: alpha.id,
            workspaceRoot: alpha.realPath,
            isProjectThread: false,
          };
          const callerBotB = {
            threadId: "botvis:conv:conv-b",
            botId: "bot-other",
            conversationId: "conv-b",
            parentTaskId: null,
            projectId: null,
            workspaceRoot: null,
            isProjectThread: false,
          };

          // Save direct global secret
          const savedGlobal = saveBotvisSecret(cp, callerBotA, {
            key: "tencent/edgeone-secret-id",
            label: "Tencent EdgeOne SecretId",
            value: "AKID_SUPER_SECRET_VALUE",
          });
          expect(savedGlobal.created).toBe(true);
          expect(savedGlobal.secret.secretRef).toBe("secret://tencent/edgeone-secret-id");
          expect(savedGlobal.secret.kind).toBe("api_key");
          expect(savedGlobal.secret.scope).toBe("global");
          expect(JSON.stringify(savedGlobal)).not.toContain("AKID_SUPER_SECRET_VALUE");

          // Save via fromFile (0600 file) scoped to bot-domain
          const tmpSecretFile = NodePath.join(tmpDir, "incoming.secret");
          NodeFS.writeFileSync(tmpSecretFile, "SK_FROM_FILE_999\n", { mode: 0o600 });
          const savedPrivate = saveBotvisSecret(cp, callerBotA, {
            key: "bot-domain/private-key",
            fromFile: tmpSecretFile,
            scope: "bot",
          });
          expect(savedPrivate.created).toBe(true);
          expect(savedPrivate.secret.botId).toBe("bot-domain");
          expect(JSON.stringify(savedPrivate)).not.toContain("SK_FROM_FILE_999");

          // Bot A sees both; Bot B sees only global
          expect(listBotvisSecrets(cp, callerBotA).secrets.map((s) => s.key)).toEqual([
            "bot-domain/private-key",
            "tencent/edgeone-secret-id",
          ]);
          expect(listBotvisSecrets(cp, callerBotB).secrets.map((s) => s.key)).toEqual([
            "tencent/edgeone-secret-id",
          ]);

          // Strict-mode resolution returns ephemeral 0600 file path, never plaintext
          const resolvedEnv = resolveBotvisSecret(cp, callerBotA, {
            secretRefs: [
              { secretRef: "secret://tencent/edgeone-secret-id", envName: "EDGEONE_ID" },
              "secret://bot-domain/private-key",
            ],
          });
          expect(resolvedEnv.format).toBe("env");
          expect(JSON.stringify(resolvedEnv)).not.toContain("AKID_SUPER_SECRET_VALUE");
          expect(JSON.stringify(resolvedEnv)).not.toContain("SK_FROM_FILE_999");
          const envContents = NodeFS.readFileSync(resolvedEnv.file, "utf8");
          expect(envContents).toContain("export EDGEONE_ID='AKID_SUPER_SECRET_VALUE'");
          expect(envContents).toContain("export BOT_DOMAIN_PRIVATE_KEY='SK_FROM_FILE_999'");
          expect(NodeFS.statSync(resolvedEnv.file).mode & 0o777).toBe(0o600);

          // Unauthorized Bot B cannot resolve Bot A's private secret
          expect(() =>
            resolveBotvisSecret(cp, callerBotB, {
              secretRef: "secret://bot-domain/private-key",
            }),
          ).toThrow(/restricted to bot/i);

          // Expired secret metadata is surfaced in botvis_list_secrets and rejected by botvis_resolve_secret
          const savedExpired = saveBotvisSecret(cp, callerBotA, {
            key: "npm/expired-token",
            label: "Expired npm token",
            value: "npm_expired_value",
            expiresAt: "2020-02-01",
          });
          expect(savedExpired.secret.expiresAt).toBe("2020-02-01T23:59:59.999Z");
          expect(savedExpired.secret.isExpired).toBe(true);
          expect(savedExpired.secret.expirationStatus).toBe("expired");
          expect(savedExpired.secret.expiredNotice).toContain("2020-02-01");

          const listedExpired = listBotvisSecrets(cp, callerBotA, {
            query: "npm/expired-token",
          }).secrets[0];
          expect(listedExpired?.isExpired).toBe(true);
          expect(listedExpired?.expiredNotice).toContain("2020-02-01");

          expect(() =>
            resolveBotvisSecret(cp, callerBotA, {
              secretRef: "secret://npm/expired-token",
            }),
          ).toThrow(/expired on 2020-02-01/i);

          // Renewing the secret with expiresInDays restores resolution
          const renewed = saveBotvisSecret(cp, callerBotA, {
            key: "npm/expired-token",
            value: "npm_renewed_value",
            expiresInDays: 90,
          });
          expect(renewed.secret.isExpired).toBe(false);
          expect(renewed.secret.expirationStatus).toBe("active");
          const resolvedRenewed = resolveBotvisSecret(cp, callerBotA, {
            secretRef: "secret://npm/expired-token",
            format: "raw",
          });
          expect(NodeFS.readFileSync(resolvedRenewed.file, "utf8")).toBe("npm_renewed_value");

          // Audit logs recorded resolve + deny
          const logs = cp.vault.listAccessLogs(undefined, 20);
          expect(logs.some((l) => l.action === "resolve" && l.allowed)).toBe(true);
          expect(logs.some((l) => l.action === "deny" && !l.allowed)).toBe(true);
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "propagates caller runtimeMode across botvis_dispatch_bot_task and skips confirmation on full-access transferred Bot turns",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha } = setupControlPlaneWithProjects();
        try {
          const defaultPermBot = cp.store.saveBot({
            id: "bot-target-default-perm",
            name: "Memory Bot",
            role: "worker",
            enabled: true,
          });
          const restrictedBot = cp.store.saveBot({
            id: "bot-target-restricted",
            name: "Restricted Bot",
            role: "worker",
            enabled: true,
            permissionMode: "approval_required",
          });
          const fullPermBot = cp.store.saveBot({
            id: "bot-target-full",
            name: "Full Bot",
            role: "worker",
            enabled: true,
            permissionMode: "full",
          });

          const fullCallerThreadId = ThreadId.make("botvis:conv:caller-full");
          const supervisedCallerThreadId = ThreadId.make("botvis:conv:caller-supervised");
          const createdThreads = new Map<string, string>();
          const dispatchedModes: Array<{
            threadId: string;
            type: string;
            runtimeMode?: string | undefined;
          }> = [];

          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              {
                instanceId: ProviderInstanceId.make("codex"),
                driver: "codex",
                enabled: true,
                installed: true,
                status: "ready",
                models: [{ slug: "gpt-5.4", name: "GPT-5.4" }],
              } as never,
            ]),
          });
          const fakeProjects = Layer.mock(ProjectService)({
            bootstrap: () =>
              Effect.succeed({
                project: {
                  id: ProjectId.make("botvis-chat-project"),
                  title: "Botvis",
                  workspaceRoot: tmpDir,
                },
                created: false,
              } as never),
          });
          const fakeSettings = Layer.mock(ServerSettingsService)({
            getSettings: Effect.succeed({
              defaultRuntimeMode: "approval-required",
              defaultModelSelection: null,
            } as never),
          });
          const fakeThreads = Layer.mock(ThreadManagementService)({
            getThreadShell: (tid) => {
              if (tid === fullCallerThreadId) {
                return Effect.succeed({
                  id: tid,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                } as never);
              }
              if (tid === supervisedCallerThreadId) {
                return Effect.succeed({
                  id: tid,
                  runtimeMode: "approval-required",
                  interactionMode: "default",
                } as never);
              }
              const createdMode = createdThreads.get(String(tid));
              return Effect.succeed(
                createdMode
                  ? ({
                      id: tid,
                      runtimeMode: createdMode,
                      interactionMode: "default",
                    } as never)
                  : null,
              );
            },
            hasReceipt: () => Effect.succeed(false),
            dispatch: (cmd: unknown) => {
              const typed = cmd as { type: string; threadId?: string; runtimeMode?: string };
              if (
                typed.threadId &&
                (typed.type === "thread.create" || typed.type === "thread.runtime-mode.set")
              ) {
                if (typed.runtimeMode) {
                  createdThreads.set(String(typed.threadId), typed.runtimeMode);
                }
                dispatchedModes.push({
                  threadId: String(typed.threadId),
                  type: typed.type,
                  runtimeMode: typed.runtimeMode,
                });
              }
              return Effect.succeed({ sequence: dispatchedModes.length } as never);
            },
            sendToThread: () =>
              Effect.succeed({ run: { id: "run-dispatched", status: "running" } } as never),
            streamDomainEvents: (() => {
              throw new Error("unused");
            }) as never,
            waitForThread: () =>
              Effect.succeed({
                threadId: fullCallerThreadId,
                run: { id: "run-dispatched", status: "completed" } as never,
                timedOut: false,
              }),
            getThreadRecords: () =>
              Effect.succeed({ messages: [], runs: [], turnItems: [] } as never),
          });
          const layer = Layer.mergeAll(fakeProviders, fakeProjects, fakeSettings, fakeThreads);

          // 1. Caller in full-access dispatching to a default-permission Bot inherits full-access
          //    even when system defaultRuntimeMode is approval-required.
          const toDefaultBot = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: defaultPermBot.id,
              title: "Sync context",
              prompt: "Save this context into Bot memory.",
            },
            String(fullCallerThreadId),
          ).pipe(Effect.provide(layer));
          expect(createdThreads.get(toDefaultBot.threadId)).toBe("full-access");
          expect(cp.store.inbox.getTask(toDefaultBot.taskId)?.metadata?.runtimeMode).toBe(
            "full-access",
          );

          // 2. Caller in full-access dispatching to an explicitly restricted Bot keeps approval-required.
          const toRestrictedBot = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: restrictedBot.id,
              title: "Restricted check",
              prompt: "Review release notes.",
            },
            String(fullCallerThreadId),
          ).pipe(Effect.provide(layer));
          expect(createdThreads.get(toRestrictedBot.threadId)).toBe("approval-required");
          expect(cp.store.inbox.getTask(toRestrictedBot.taskId)?.metadata?.runtimeMode).toBe(
            "approval-required",
          );

          // 3. Caller in approval-required dispatching to a full-access Bot does NOT escalate.
          const toFullBotFromSupervised = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: fullPermBot.id,
              title: "Supervised handoff",
              prompt: "Inspect repo status.",
            },
            String(supervisedCallerThreadId),
          ).pipe(Effect.provide(layer));
          expect(createdThreads.get(toFullBotFromSupervised.threadId)).toBe("approval-required");

          // 4. Inside the transferred full-access Bot conversation, dispatching a project task
          //    runs directly without blocking on a confirmation card.
          const directFromTransferredFull = yield* dispatchBotvisProjectTask(
            cp,
            {
              title: "Update alpha",
              prompt: "Update docs in alpha-web",
              projectIds: [alpha.id],
            },
            toDefaultBot.threadId,
          ).pipe(Effect.provide(layer));
          expect(directFromTransferredFull.awaitingConfirmation).toBe(false);
          if (!directFromTransferredFull.awaitingConfirmation) {
            expect(
              cp.store.inbox.getTask(directFromTransferredFull.taskId)?.metadata?.runtimeMode,
            ).toBe("full-access");
          }

          // 5. Inside the transferred approval-required Bot conversation, dispatching a project task
          //    still asks for confirmation.
          const confirmFromTransferredSupervised = yield* dispatchBotvisProjectTask(
            cp,
            {
              title: "Update alpha",
              prompt: "Update docs in alpha-web",
              projectIds: [alpha.id],
            },
            toRestrictedBot.threadId,
          ).pipe(Effect.provide(layer));
          expect(confirmFromTransferredSupervised.awaitingConfirmation).toBe(true);
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "saves, refines, and forgets layered file-backed memories in the current Bot or Project scope while gating global and background writes",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha } = setupControlPlaneWithProjects();
        try {
          const videoBot = cp.store.saveBot({
            id: "bot-video",
            name: "Video Producer",
            enabled: true,
            projectScope: { mode: "all" },
          });
          const botConv = cp.store.inbox.createConversation({
            title: "Shorts Production",
            scope: "bot",
            botId: videoBot.id,
          });
          const hookConv = cp.store.inbox.createConversation({
            id: "conv_hook_video",
            title: "Webhook",
            scope: "bot",
            botId: videoBot.id,
          });
          const schedConv = cp.store.inbox.createConversation({
            id: "conv_sched_video",
            title: "Scheduled",
            scope: "bot",
            botId: videoBot.id,
          });
          const schedTask = cp.store.inbox.createTask({
            title: "Daily Pinterest nurture",
            scope: "bot",
            assignedBotId: videoBot.id,
            source: "schedule",
          });
          const schedPendingReply = cp.store.inbox.addConversationMessage({
            conversationId: schedConv.id,
            senderType: "bot",
            senderId: videoBot.id,
            taskId: schedTask.id,
            kind: "text",
            content: "",
          });
          const schedThreadId = ThreadId.make(`botvis:conv:${schedConv.id}`);
          const projectThreadId = ThreadId.make("thread-proj-alpha");
          const scheduledProjectThreadId = ThreadId.make("thread-proj-alpha-sched");
          const planThreadId = ThreadId.make(`botvis:conv:${botConv.id}:plan`);

          const info = { name: "test", version: "1" };
          const protocolVersion = "2025-06-18";
          const client = McpSchema.McpServerClient.of({
            clientId: 1,
            clientInfo: info,
            protocolVersion,
            clientCapabilities: {},
            initializePayload: { protocolVersion, capabilities: {}, clientInfo: info },
            getClient: Effect.die("unused"),
          });

          const invoke = (
            toolName: "botvis_recall_memory" | "botvis_save_memory" | "botvis_forget_memory",
            args: Record<string, unknown>,
            threadId: ThreadId,
            options?: { subagent?: boolean },
          ) =>
            Effect.gen(function* () {
              const server = yield* McpServer.McpServer;
              return yield* server.callTool({ name: toolName, arguments: args }).pipe(
                Effect.provideService(McpInvocationContext, {
                  environmentId: EnvironmentId.make("local"),
                  requestNamespace: "bot-chat",
                  thread: {
                    threadId,
                    providerSessionId: "bot-chat",
                    providerInstanceId: ProviderInstanceId.make("codex"),
                    ...(options?.subagent ? { subagent: true } : {}),
                  },
                  client: undefined,
                  capabilities: new Set(["orchestration"] as const),
                  issuedAt: 1,
                }),
                Effect.provideService(McpSchema.McpServerClient, client),
              );
            });

          const layer = BotvisMcpToolsLive.pipe(
            Layer.provideMerge(McpServer.McpServer.layer),
            Layer.provideMerge(Layer.succeed(BotvisControlPlaneService, cp)),
            Layer.provideMerge(
              Layer.mock(ThreadManagementService)({
                getThreadShell: (tid) => {
                  if (tid === projectThreadId || tid === scheduledProjectThreadId) {
                    return Effect.succeed({
                      ...liveThreadShell(tid),
                      projectId: ProjectId.make(alpha.id),
                      worktreePath: alpha.realPath,
                    });
                  }
                  if (tid === planThreadId) {
                    return Effect.succeed({
                      ...liveThreadShell(tid),
                      interactionMode: "plan" as const,
                    });
                  }
                  return Effect.succeed(liveThreadShell(tid));
                },
                getMessagesById: (tid, ids) =>
                  Effect.succeed(
                    new Map(
                      ids.map((id) => [
                        id,
                        {
                          role: "user",
                          createdBy: "user",
                          threadId: tid,
                          text: "Remember this workflow rule",
                        },
                      ]),
                    ) as never,
                  ),
                getThreadRecords: (tid) =>
                  Effect.succeed({
                    turnItems: [],
                    runs: [
                      {
                        id: "run:mcp-test",
                        userMessageId:
                          tid === schedThreadId ? `botvis:msg:${schedPendingReply.id}` : "message",
                      },
                    ],
                    messages: [
                      {
                        id:
                          tid === schedThreadId ? `botvis:msg:${schedPendingReply.id}` : "message",
                        role: "user",
                        createdBy: "user",
                        ...(tid === scheduledProjectThreadId
                          ? { scheduledTaskId: "sched-task-1" }
                          : {}),
                        text: "Remember this workflow rule",
                      },
                    ],
                  } as never),
              }),
            ),
            Layer.provideMerge(
              Layer.mock(ProjectStoreV2)({
                get: (pid) =>
                  Effect.succeed(
                    String(pid) === alpha.id
                      ? Option.some({ workspaceRoot: alpha.realPath, title: alpha.name } as never)
                      : Option.none(),
                  ),
              }),
            ),
          );

          const botThreadId = ThreadId.make(`botvis:conv:${botConv.id}`);
          yield* Effect.gen(function* () {
            // 1. Bot chat defaults to current Bot scope and mirrors to assets/memories/<botId>/bot/
            const savedRes = yield* invoke(
              "botvis_save_memory",
              {
                content: "录屏与网页实操统一在 ego-lite 中完成，不另开新浏览器窗口。",
                category: "preference",
                summary: "录屏统一使用 ego-lite",
              },
              botThreadId,
            );
            expect(savedRes.isError).toBe(false);
            const savedPayload = JSON.parse((savedRes.content[0] as { text: string }).text) as {
              status: string;
              memory: { id: string; scope: string; botId: string; filePath: string };
            };
            expect(savedPayload.status).toBe("saved");
            expect(savedPayload.memory.scope).toBe("bot");
            expect(savedPayload.memory.botId).toBe(videoBot.id);
            expect(NodeFS.existsSync(savedPayload.memory.filePath)).toBe(true);
            expect(cp.store.governance.listBotMemories({ scope: "global" })).toHaveLength(0);

            // 2. Duplicate save is a no-op; refining via memoryId updates in place
            const dupRes = yield* invoke(
              "botvis_save_memory",
              { content: "录屏与网页实操统一在 ego-lite 中完成，不另开新浏览器窗口。" },
              botThreadId,
            );
            expect(JSON.parse((dupRes.content[0] as { text: string }).text).status).toBe(
              "unchanged",
            );

            const refinedRes = yield* invoke(
              "botvis_save_memory",
              {
                memoryId: savedPayload.memory.id,
                content:
                  "制作视频需要录屏或打开网页实操时，全部在 ego-lite 内操作，禁止新开浏览器。",
                category: "constraint",
              },
              botThreadId,
            );
            expect(refinedRes.isError).toBe(false);
            const refinedPayload = JSON.parse((refinedRes.content[0] as { text: string }).text) as {
              status: string;
              memory: { id: string; recallMode: string };
              supersededMemoryId: string;
            };
            expect(refinedPayload.status).toBe("updated");
            expect(refinedPayload.supersededMemoryId).toBe(savedPayload.memory.id);
            expect(
              cp.store.governance.listBotMemories({
                botId: videoBot.id,
                scope: "bot",
                status: "active",
              }),
            ).toHaveLength(1);
            expect(cp.store.governance.getBotMemory(savedPayload.memory.id)?.status).toBe(
              "superseded",
            );

            // 3. Global scope saves directly as on_demand without a confirmation popup and can be undone in one click
            const globalRes = yield* invoke(
              "botvis_save_memory",
              {
                scope: "global",
                recallMode: "always",
                content: "所有跨项目脚本统一通过 Secret Vault 读取凭据。",
              },
              botThreadId,
            );
            expect(globalRes.isError).toBe(false);
            const globalPayload = JSON.parse((globalRes.content[0] as { text: string }).text) as {
              status: string;
              memory: { id: string; scope: string; recallMode: string };
              note?: string;
            };
            expect(globalPayload.status).toBe("saved");
            expect(globalPayload.memory.scope).toBe("global");
            expect(globalPayload.memory.recallMode).toBe("on_demand");
            expect(globalPayload.note).toContain("on_demand");
            expect(
              cp.store.governance.listBotMemories({ scope: "global", status: "active" }),
            ).toHaveLength(1);
            expect(
              cp.store.governance.listMemoryProposals({ targetScope: "global", status: "pending" }),
            ).toHaveLength(0);
            // Undo global memory in one click
            const revertedGlobal = cp.store.governance.revertBotMemory(globalPayload.memory.id);
            expect(revertedGlobal.revertedMemory.status).toBe("forgotten");
            expect(
              cp.store.governance.listBotMemories({ scope: "global", status: "active" }),
            ).toHaveLength(0);

            // 4. Project chat defaults to shared project scope and rejects bot scope
            const projSave = yield* invoke(
              "botvis_save_memory",
              { content: "alpha-web 构建统一使用 pnpm build" },
              projectThreadId,
            );
            expect(projSave.isError).toBe(false);
            const projPayload = JSON.parse((projSave.content[0] as { text: string }).text) as {
              status: string;
              memory: { scope: string; projectId: string; botId: string | null; filePath: string };
            };
            expect(projPayload.memory.scope).toBe("project");
            expect(projPayload.memory.projectId).toBe(alpha.id);
            expect(projPayload.memory.botId).toBeNull();
            expect(projPayload.memory.filePath).toContain(
              NodePath.join("shared", "projects", alpha.id),
            );

            const projAsBot = yield* invoke(
              "botvis_save_memory",
              { scope: "bot", content: "Invalid bot memory in project thread" },
              projectThreadId,
            );
            expect(projAsBot.isError).toBe(true);

            // 5. Scheduled conversations, scheduled project threads, and Bot tasks can save & forget memories
            const schedSave = yield* invoke(
              "botvis_save_memory",
              { content: "新注册且已登录的账号统一汇交给内容出稿与发布运营。" },
              schedThreadId,
            );
            expect(schedSave.isError).toBe(false);
            const schedPayload = JSON.parse((schedSave.content[0] as { text: string }).text) as {
              status: string;
              memory: { id: string; scope: string; botId: string };
            };
            expect(schedPayload.status).toBe("saved");
            expect(schedPayload.memory.scope).toBe("bot");
            expect(schedPayload.memory.botId).toBe(videoBot.id);

            const schedForget = yield* invoke(
              "botvis_forget_memory",
              { id: schedPayload.memory.id, reason: "Verified scheduled forget" },
              schedThreadId,
            );
            expect(schedForget.isError).toBe(false);
            expect(cp.store.governance.getBotMemory(schedPayload.memory.id)?.status).toBe(
              "forgotten",
            );

            const schedProjSave = yield* invoke(
              "botvis_save_memory",
              { content: "alpha-web 定时巡检发现构建缓存需要每周清理一次" },
              scheduledProjectThreadId,
            );
            expect(schedProjSave.isError).toBe(false);

            const taskSave = yield* invoke(
              "botvis_save_memory",
              { content: "定时任务执行日志保留在工作区 logs/ 目录。" },
              ThreadId.make(`botvis:task:${schedTask.id}`),
            );
            expect(taskSave.isError).toBe(false);

            // Long checklists/manuals saved as always fold automatically to on_demand for progressive recall
            const longSave = yield* invoke(
              "botvis_save_memory",
              {
                content: "视频制作重点项目清单：" + "项目详细说明与渠道规范。".repeat(25),
                category: "constraint",
                recallMode: "always",
                summary: "视频制作重点项目清单",
                topics: ["Video/Scope"],
              },
              botThreadId,
            );
            expect(longSave.isError).toBe(false);
            const longPayload = JSON.parse((longSave.content[0] as { text: string }).text) as {
              status: string;
              note?: string;
              memory: { recallMode: string };
            };
            expect(longPayload.status).toBe("saved");
            expect(longPayload.memory.recallMode).toBe("on_demand");
            expect(longPayload.note).toContain("on_demand");

            // 5b. Auto-saves directly (even if legacy requireConfirmation: true is passed),
            // attaches autoRecordedMemoryIds to thread enrichment for lightweight Undo, and
            // deduplicates repeated saves without creating confirmation popups.
            const autoFirst = yield* invoke(
              "botvis_save_memory",
              {
                content: "竖屏 App 演示一律采用 756x1644 Hero 全画幅大手机布局（禁小框分栏）",
                summary: "竖屏 App 演示布局规范",
                category: "constraint",
                reason: "将本次验证过的竖屏布局沉淀为长期规则",
                requireConfirmation: true,
              },
              botThreadId,
            );
            expect(autoFirst.isError).toBe(false);
            const autoFirstPayload = JSON.parse(
              (autoFirst.content[0] as { text: string }).text,
            ) as { status: string; memory: { id: string; scope: string; recallMode: string } };
            expect(autoFirstPayload.status).toBe("saved");
            expect(autoFirstPayload.memory.scope).toBe("bot");
            expect(autoFirstPayload.memory.recallMode).toBe("on_demand");

            // Repeating the exact same save is a no-op
            const autoDup = yield* invoke(
              "botvis_save_memory",
              {
                content: "竖屏 App 演示一律采用 756x1644 Hero 全画幅大手机布局（禁小框分栏）",
                requireConfirmation: true,
              },
              botThreadId,
            );
            expect(autoDup.isError).toBe(false);
            const autoDupPayload = JSON.parse((autoDup.content[0] as { text: string }).text) as {
              status: string;
              memory: { id: string };
            };
            expect(autoDupPayload.status).toBe("unchanged");
            expect(autoDupPayload.memory.id).toBe(autoFirstPayload.memory.id);

            const autoSecond = yield* invoke(
              "botvis_save_memory",
              {
                content: "导出演示视频前必须做首帧和尾帧清晰度抽检",
                category: "constraint",
              },
              botThreadId,
            );
            expect(autoSecond.isError).toBe(false);
            const autoSecondPayload = JSON.parse(
              (autoSecond.content[0] as { text: string }).text,
            ) as { status: string; memory: { id: string } };
            expect(autoSecondPayload.status).toBe("saved");

            // Both auto-recorded memory IDs are attached to the thread's turn enrichment
            const botTurnEnrichments = cp.store.inbox.listThreadTurnContexts(String(botThreadId));
            const linkedAutoIds = botTurnEnrichments.flatMap((e) => e.autoRecordedMemoryIds ?? []);
            expect(linkedAutoIds).toContain(autoFirstPayload.memory.id);
            expect(linkedAutoIds).toContain(autoSecondPayload.memory.id);
            expect(cp.store.governance.listMemoryProposals({ status: "pending" })).toHaveLength(0);

            // Refining via memoryId supersedes non-destructively so users can restore the old version in one click
            const autoUpdate = yield* invoke(
              "botvis_save_memory",
              {
                memoryId: refinedPayload.memory.id,
                content: "视频封面统一使用 3:4 亮色编辑风格并内嵌 1.25 秒片头",
                requireConfirmation: true,
              },
              botThreadId,
            );
            expect(autoUpdate.isError).toBe(false);
            const autoUpdatePayload = JSON.parse(
              (autoUpdate.content[0] as { text: string }).text,
            ) as { status: string; memory: { id: string }; supersededMemoryId: string };
            expect(autoUpdatePayload.status).toBe("updated");
            expect(autoUpdatePayload.supersededMemoryId).toBe(refinedPayload.memory.id);
            const revertedUpdate = cp.store.governance.revertBotMemory(autoUpdatePayload.memory.id);
            expect(revertedUpdate.restoredMemory?.id).toBe(refinedPayload.memory.id);
            expect(revertedUpdate.restoredMemory?.status).toBe("active");

            // 6. Rejects secrets, locked edits/forgets, plan mode, subagents, and webhooks
            const secretRes = yield* invoke(
              "botvis_save_memory",
              { content: "API key is sk-1234567890abcdefghijklmnop" },
              botThreadId,
            );
            expect(secretRes.isError).toBe(true);

            const locked = cp.store.governance.saveBotMemory({
              botId: videoBot.id,
              scope: "bot",
              category: "constraint",
              content: "User locked guardrail",
              sourceRef: "manual",
              contentRef: "inline:locked",
              userLocked: true,
            });
            const forgetLocked = yield* invoke(
              "botvis_forget_memory",
              { id: locked.id },
              botThreadId,
            );
            expect(forgetLocked.isError).toBe(true);

            const forgetUnlocked = yield* invoke(
              "botvis_forget_memory",
              { id: savedPayload.memory.id, reason: "Replaced by new workflow" },
              botThreadId,
            );
            expect(forgetUnlocked.isError).toBe(false);
            expect(cp.store.governance.getBotMemory(savedPayload.memory.id)?.status).toBe(
              "forgotten",
            );

            for (const [label, tid, opts] of [
              ["plan", planThreadId, undefined],
              ["subagent", botThreadId, { subagent: true }],
              ["webhook", ThreadId.make(`botvis:conv:${hookConv.id}`), undefined],
            ] as const) {
              const blocked = yield* invoke(
                "botvis_save_memory",
                { content: `Should block in ${label}` },
                tid,
                opts,
              );
              expect(blocked.isError).toBe(true);
            }

            vi.stubEnv("BOTVIS_MEMORY_V3", "1");
            try {
              const original = "Remember this workflow rule";
              const saved = yield* invoke(
                "botvis_save_memory",
                { content: original, summary: "Workflow", topics: ["Workflow"] },
                botThreadId,
              );
              const savedText = (saved.content[0] as { text: string }).text;
              expect(saved.isError, savedText).toBe(false);
              expect(savedText).not.toContain(original);
              const id = JSON.parse(savedText).memory.id;
              const read = yield* invoke("botvis_recall_memory", { memoryIds: [id] }, botThreadId);
              const result = JSON.parse((read.content[0] as { text: string }).text);
              expect(result.items).toMatchObject([{ id, content: original }]);
              const repeated = yield* invoke(
                "botvis_recall_memory",
                { memoryIds: [id], receipt: result.receipt },
                botThreadId,
              );
              expect(JSON.parse((repeated.content[0] as { text: string }).text).items).toEqual([]);
              const blocked = yield* invoke(
                "botvis_save_memory",
                { content: original, summary: "Workflow", topics: ["Workflow"] },
                planThreadId,
              );
              expect(blocked.isError).toBe(true);
            } finally {
              vi.unstubAllEnvs();
            }
          }).pipe(Effect.provide(layer));
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "supports opt-in wake_caller completion callbacks for botvis_dispatch_bot_task across bot and project threads",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha, beta } = setupControlPlaneWithProjects();
        const waitForTask = (
          taskId: string,
          predicate: (task: NonNullable<ReturnType<typeof cp.store.inbox.getTask>>) => boolean,
        ) =>
          Effect.gen(function* () {
            const current = cp.store.inbox.getTask(taskId);
            if (current && predicate(current)) return current;
            const done =
              yield* Deferred.make<NonNullable<ReturnType<typeof cp.store.inbox.getTask>>>();
            const unsub = cp.subscribe((evt) => {
              if (evt.aggregateId !== taskId || evt.type !== "task.updated") return;
              const latest = cp.store.inbox.getTask(taskId);
              if (latest && predicate(latest)) {
                Deferred.doneUnsafe(done, Effect.succeed(latest));
              }
            });
            try {
              const afterSub = cp.store.inbox.getTask(taskId);
              if (afterSub && predicate(afterSub)) return afterSub;
              return yield* Deferred.await(done);
            } finally {
              unsub();
            }
          });

        try {
          const leadBot = cp.store.saveBot({
            id: "bot-lead",
            name: "Lead Bot",
            role: "worker",
            enabled: true,
          });
          const auditBot = cp.store.saveBot({
            id: "bot-audit",
            name: "Audit Bot",
            role: "worker",
            enabled: true,
          });
          const callerConv = cp.store.inbox.createConversation({
            title: "Lead coordination",
            scope: "bot",
            botId: leadBot.id,
          });
          const callerBotThreadId = ThreadId.make(`botvis:conv:${callerConv.id}`);
          const projectThreadId = ThreadId.make("thread-proj-alpha-wake");

          const wakeDispatches: Array<Record<string, unknown>> = [];
          const runOutcomes = new Map<
            string,
            {
              readonly status: "completed" | "failed" | "cancelled";
              readonly timedOut?: boolean;
              readonly text: string;
            }
          >();
          const runSeqByThread = new Map<string, string>();
          let nextRunOutcome: {
            readonly status: "completed" | "failed" | "cancelled";
            readonly timedOut?: boolean;
            readonly text: string;
          } = { status: "completed", text: "Default reply" };
          let runCounter = 0;

          const shellOverrides = new Map<string, Record<string, unknown> | null>([
            [
              String(callerBotThreadId),
              {
                id: callerBotThreadId,
                projectId: ProjectId.make("botvis-chat-project"),
                runtimeMode: "full-access",
                interactionMode: "default",
                status: "completed",
                archivedAt: null,
                deletedAt: null,
              },
            ],
            [
              String(projectThreadId),
              {
                id: projectThreadId,
                projectId: ProjectId.make("t3-alpha"),
                worktreePath: null,
                runtimeMode: "full-access",
                interactionMode: "default",
                status: "completed",
                archivedAt: null,
                deletedAt: null,
              },
            ],
          ]);

          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              {
                instanceId: ProviderInstanceId.make("codex"),
                driver: "codex",
                enabled: true,
                installed: true,
                status: "ready",
                models: [{ slug: "gpt-5.4", name: "GPT-5.4" }],
              } as never,
            ]),
          });
          const fakeProjects = Layer.mock(ProjectService)({
            getById: () => Effect.succeedNone,
            bootstrap: () =>
              Effect.succeed({
                project: {
                  id: ProjectId.make("botvis-chat-project"),
                  title: "Botvis",
                  workspaceRoot: tmpDir,
                },
                created: false,
              } as never),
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
          const fakeSettings = Layer.mock(ServerSettingsService)({
            getSettings: Effect.succeed({
              defaultRuntimeMode: "full-access",
              defaultModelSelection: null,
            } as never),
          });
          const fakeThreads = Layer.mock(ThreadManagementService)({
            getThreadShell: (tid) => {
              const key = String(tid);
              if (shellOverrides.has(key)) {
                return Effect.succeed(shellOverrides.get(key) as never);
              }
              return Effect.succeed(null);
            },
            getShellSnapshot: () => Effect.succeed({ threads: [], archivedThreads: [] } as never),
            hasReceipt: () => Effect.succeed(false),
            dispatch: (cmd: unknown) => {
              const typed = cmd as Record<string, unknown>;
              if (typed.type === "message.dispatch") {
                wakeDispatches.push(typed);
              }
              return Effect.succeed({ sequence: wakeDispatches.length + 1 } as never);
            },
            sendToThread: (input) => {
              runCounter += 1;
              const runId = `run-wake-${runCounter}`;
              runOutcomes.set(runId, nextRunOutcome);
              runSeqByThread.set(String(input.threadId), runId);
              return Effect.succeed({
                run: { id: runId, status: "running" },
                delivery: "started",
              } as never);
            },
            streamDomainEvents: Stream.empty,
            waitForThread: (input) => {
              const runId = String(input.runId ?? runSeqByThread.get(String(input.threadId)) ?? "");
              const plan = runOutcomes.get(runId) ?? { status: "completed", text: "" };
              return Effect.succeed({
                threadId: input.threadId,
                run: { id: runId, status: plan.status } as never,
                timedOut: Boolean(plan.timedOut),
              });
            },
            getThreadRecords: (tid) => {
              const runId = runSeqByThread.get(String(tid));
              const plan = runId ? runOutcomes.get(runId) : undefined;
              return Effect.succeed({
                messages:
                  plan && plan.text
                    ? [
                        {
                          id: MessageId.make(`msg-${runId}`),
                          role: "assistant",
                          runId,
                          text: plan.text,
                        },
                      ]
                    : [],
                runs: runId ? [{ id: runId, status: plan?.status ?? "completed" }] : [],
                turnItems: [],
              } as never);
            },
          });

          const layer = Layer.mergeAll(
            fakeProviders,
            fakeProjects,
            fakeProjectStore,
            fakeSettings,
            fakeThreads,
          );

          // 1. Default fire-and-forget leaves behavior unchanged (no next hint, no wake dispatched).
          nextRunOutcome = { status: "completed", text: "Fire and forget done." };
          const fireAndForget = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: auditBot.id,
              title: "Silent audit",
              prompt: "Run silent check",
            },
            String(callerBotThreadId),
          ).pipe(Effect.provide(layer));
          expect(fireAndForget.onCompleteMode).toBe("none");
          expect("next" in fireAndForget).toBe(false);
          const silentTask = yield* waitForTask(fireAndForget.taskId, (t) => t.status === "done");
          expect(silentTask.metadata?.onCompleteMode).toBe("none");
          expect(silentTask.metadata?.wakeDelivered).toBeUndefined();
          expect(wakeDispatches).toHaveLength(0);

          // 2. Opt-in wake_caller WITHOUT projectIds (launchBotvisChatTurn branch) wakes Bot caller on completion.
          nextRunOutcome = { status: "completed", text: "Verdict: PASS. All 4 checks green." };
          const wakeBotDone = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: auditBot.id,
              title: "Compliance check",
              prompt: "Audit the landing page copy",
              onCompleteMode: "wake_caller",
            },
            String(callerBotThreadId),
          ).pipe(Effect.provide(layer));
          expect(wakeBotDone.launched).toBe(true);
          expect(wakeBotDone.onCompleteMode).toBe("wake_caller");
          expect("next" in wakeBotDone && wakeBotDone.next).toBe(BOT_DISPATCH_WAKE_NEXT);

          const doneTask = yield* waitForTask(
            wakeBotDone.taskId,
            (t) => t.metadata?.wakeDelivered === true,
          );
          expect(doneTask.status).toBe("done");
          expect(doneTask.metadata?.sourceThreadId).toBe(String(callerBotThreadId));
          expect(doneTask.metadata?.sourceBotId).toBe(leadBot.id);
          expect(doneTask.metadata?.wakeRound).toBe(1);
          expect(doneTask.metadata?.maxAutoWakeRounds).toBe(3);

          // Target conversation stays visible with bidirectional reference to caller.
          const targetConv = cp.store.inbox.getConversation(wakeBotDone.conversationId);
          expect(targetConv?.botId).toBe(auditBot.id);
          const targetMsgs = cp.store.inbox.listRecentConversationMessages(
            wakeBotDone.conversationId,
            10,
          );
          expect(targetMsgs[0]?.metadata?.sourceThreadId).toBe(String(callerBotThreadId));

          expect(wakeDispatches).toHaveLength(1);
          const firstWake = wakeDispatches[0]!;
          expect(firstWake.threadId).toBe(callerBotThreadId);
          expect(firstWake.senderThreadId).toBe(ThreadId.make(wakeBotDone.threadId));
          expect(firstWake.createdBy).toBe("agent");
          expect(firstWake.creationSource).toBe("server");
          expect(firstWake.dispatchMode).toEqual({ type: "queue_after_active" });
          expect(String(firstWake.text)).toContain("[Bot Task Completed]");
          expect(String(firstWake.text)).toContain(wakeBotDone.taskId);
          expect(String(firstWake.text)).toContain(auditBot.id);
          expect(String(firstWake.text)).toContain(auditBot.name);
          expect(String(firstWake.text)).toContain(wakeBotDone.conversationId);
          expect(String(firstWake.text)).toContain(wakeBotDone.threadId);
          expect(String(firstWake.text)).toContain("autoWakeRound: 1/3");
          expect(String(firstWake.text)).toContain("Verdict: PASS. All 4 checks green.");
          expect(String(firstWake.text)).toContain("t3_thread_read");
          expect(firstWake.notification).toMatchObject({
            source: { kind: "subagent", childThreadId: wakeBotDone.threadId },
            outcome: "completed",
          });

          // Double delivery guard: invoking deliverBotTaskCompletionWake again is a no-op.
          const duplicateResult = yield* deliverBotTaskCompletionWake({
            cp,
            taskId: wakeBotDone.taskId,
            taskTitle: "Compliance check",
            botId: auditBot.id,
            botName: auditBot.name,
            sourceThreadId: String(callerBotThreadId),
            sourceConversationId: callerConv.id,
            targetConversationId: wakeBotDone.conversationId,
            targetThreadId: wakeBotDone.threadId,
            wakeRound: 1,
            maxAutoWakeRounds: 3,
            outcome: { status: "completed", text: "Duplicate" },
          }).pipe(Effect.provide(layer));
          expect(duplicateResult.delivered).toBe(false);
          expect(wakeDispatches).toHaveLength(1);

          // 3. Opt-in notifyCallerOnComplete alias WITH projectIds (launchBotvisTaskSession branch)
          //    wakes Project View caller on failure too.
          nextRunOutcome = { status: "failed", text: "" };
          const wakeProjFailed = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: auditBot.id,
              title: "Beta API release audit",
              prompt: "Check beta-api migrations",
              projectIds: [beta.id],
              notifyCallerOnComplete: true,
              maxAutoWakeRounds: 99, // clamped to 5
            },
            String(projectThreadId),
          ).pipe(Effect.provide(layer));
          expect(wakeProjFailed.launched).toBe(true);
          expect(wakeProjFailed.onCompleteMode).toBe("wake_caller");
          expect("next" in wakeProjFailed && wakeProjFailed.next).toBe(BOT_DISPATCH_WAKE_NEXT);

          const failedTask = yield* waitForTask(
            wakeProjFailed.taskId,
            (t) => t.metadata?.wakeDelivered === true,
          );
          expect(failedTask.status).toBe("failed");
          expect(failedTask.metadata?.maxAutoWakeRounds).toBe(5);
          expect(wakeDispatches).toHaveLength(2);
          const secondWake = wakeDispatches[1]!;
          expect(secondWake.threadId).toBe(projectThreadId);
          expect(String(secondWake.text)).toContain("[Bot Task Failed]");
          expect(String(secondWake.text)).toContain("status: failed");
          expect(String(secondWake.text)).toContain("error: failed");
          expect(String(secondWake.text)).toContain("autoWakeRound: 1/5");
          expect(secondWake.notification).toMatchObject({
            source: { kind: "subagent", childThreadId: wakeProjFailed.threadId },
            outcome: "failed",
          });

          // 4. Without projectIds, timeout failure also wakes caller cleanly.
          nextRunOutcome = { status: "failed", timedOut: true, text: "" };
          const wakeBotTimeout = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: auditBot.id,
              title: "Slow check",
              prompt: "Run slow check",
              onCompleteMode: "wake_caller",
            },
            String(projectThreadId),
          ).pipe(Effect.provide(layer));
          const timedOutTask = yield* waitForTask(
            wakeBotTimeout.taskId,
            (t) => t.metadata?.wakeDelivered === true,
          );
          expect(timedOutTask.status).toBe("failed");
          expect(wakeDispatches).toHaveLength(3);
          expect(String(wakeDispatches[2]!.text)).toContain("status: failed (timeout)");
          expect(String(wakeDispatches[2]!.text)).toContain("error: timeout");
          expect(String(wakeDispatches[2]!.text)).toContain("autoWakeRound: 2/3");

          // 4b. Cancelled run also wakes caller with cancelled status and outcome.
          nextRunOutcome = { status: "cancelled", text: "" };
          const wakeBotCancelled = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: auditBot.id,
              title: "Cancelled audit",
              prompt: "Run cancelled check",
              onCompleteMode: "wake_caller",
            },
            String(callerBotThreadId),
          ).pipe(Effect.provide(layer));
          const cancelledTask = yield* waitForTask(
            wakeBotCancelled.taskId,
            (t) => t.metadata?.wakeDelivered === true,
          );
          expect(cancelledTask.status).toBe("cancelled");
          expect(wakeDispatches).toHaveLength(4);
          expect(String(wakeDispatches[3]!.text)).toContain("[Bot Task Cancelled]");
          expect(String(wakeDispatches[3]!.text)).toContain("status: cancelled");
          expect(wakeDispatches[3]!.notification).toMatchObject({
            source: { kind: "subagent", childThreadId: wakeBotCancelled.threadId },
            outcome: "cancelled",
          });

          // 5. Loop guardrail: maxAutoWakeRounds=2 already reached for (projectThreadId, auditBot.id) -> skip wake!
          nextRunOutcome = { status: "completed", text: "Third run complete" };
          const cappedDispatch = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: auditBot.id,
              title: "Third round check",
              prompt: "Should not auto-wake",
              onCompleteMode: "wake_caller",
              maxAutoWakeRounds: 2,
            },
            String(projectThreadId),
          ).pipe(Effect.provide(layer));
          expect(cappedDispatch.onCompleteMode).toBe("wake_caller");
          expect("next" in cappedDispatch).toBe(false);
          expect("wakeSkippedReason" in cappedDispatch && cappedDispatch.wakeSkippedReason).toBe(
            "max_auto_wake_rounds_exceeded",
          );
          const cappedTask = yield* waitForTask(cappedDispatch.taskId, (t) => t.status === "done");
          expect(cappedTask.metadata?.wakeSkippedReason).toBe("max_auto_wake_rounds_exceeded");
          expect(wakeDispatches).toHaveLength(4);

          // 6. Hop-depth ping-pong guardrail: child Bot thread inherits wakeRound from its parent task.
          //    wakeBotDone was round 1 in auditBot's thread; dispatching back to leadBot with maxAutoWakeRounds=1 skips!
          shellOverrides.set(wakeBotDone.threadId, {
            id: ThreadId.make(wakeBotDone.threadId),
            projectId: ProjectId.make("botvis-chat-project"),
            runtimeMode: "full-access",
            interactionMode: "default",
            status: "completed",
            archivedAt: null,
            deletedAt: null,
          });
          nextRunOutcome = { status: "completed", text: "Ping pong reply" };
          const pingPong = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: leadBot.id,
              title: "Bounce back",
              prompt: "Reply back to Lead Bot",
              onCompleteMode: "wake_caller",
              maxAutoWakeRounds: 1,
            },
            wakeBotDone.threadId,
          ).pipe(Effect.provide(layer));
          expect("next" in pingPong).toBe(false);
          expect("wakeSkippedReason" in pingPong && pingPong.wakeSkippedReason).toBe(
            "max_auto_wake_rounds_exceeded",
          );
          yield* waitForTask(pingPong.taskId, (t) => t.status === "done");
          expect(wakeDispatches).toHaveLength(4);
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "skips wake_caller delivery when source thread is archived, deleted, or manually interrupted",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp } = setupControlPlaneWithProjects();
        const waitForTask = (
          taskId: string,
          predicate: (task: NonNullable<ReturnType<typeof cp.store.inbox.getTask>>) => boolean,
        ) =>
          Effect.gen(function* () {
            const current = cp.store.inbox.getTask(taskId);
            if (current && predicate(current)) return current;
            const done =
              yield* Deferred.make<NonNullable<ReturnType<typeof cp.store.inbox.getTask>>>();
            const unsub = cp.subscribe((evt) => {
              if (evt.aggregateId !== taskId || evt.type !== "task.updated") return;
              const latest = cp.store.inbox.getTask(taskId);
              if (latest && predicate(latest)) {
                Deferred.doneUnsafe(done, Effect.succeed(latest));
              }
            });
            try {
              const afterSub = cp.store.inbox.getTask(taskId);
              if (afterSub && predicate(afterSub)) return afterSub;
              return yield* Deferred.await(done);
            } finally {
              unsub();
            }
          });

        try {
          const workerBot = cp.store.saveBot({
            id: "bot-worker-guard",
            name: "Worker Guard",
            role: "worker",
            enabled: true,
          });
          const archivedThreadId = ThreadId.make("thread-archived-caller");
          const deletedThreadId = ThreadId.make("thread-deleted-caller");
          const interruptedThreadId = ThreadId.make("thread-interrupted-caller");
          const archivedConv = cp.store.inbox.createConversation({
            title: "Archived bot chat",
            scope: "bot",
            botId: workerBot.id,
          });
          const archivedBotThreadId = ThreadId.make(`botvis:conv:${archivedConv.id}`);

          const wakeDispatches: Array<Record<string, unknown>> = [];
          let currentGate: Deferred.Deferred<void> | null = null;
          const shells = new Map<string, Record<string, unknown> | null>([
            [
              String(archivedThreadId),
              {
                id: archivedThreadId,
                projectId: ProjectId.make("t3-alpha"),
                runtimeMode: "full-access",
                interactionMode: "default",
                status: "running",
                archivedAt: null,
                deletedAt: null,
              },
            ],
            [
              String(deletedThreadId),
              {
                id: deletedThreadId,
                projectId: ProjectId.make("t3-alpha"),
                runtimeMode: "full-access",
                interactionMode: "default",
                status: "running",
                archivedAt: null,
                deletedAt: null,
              },
            ],
            [
              String(interruptedThreadId),
              {
                id: interruptedThreadId,
                projectId: ProjectId.make("t3-alpha"),
                runtimeMode: "full-access",
                interactionMode: "default",
                status: "running",
                archivedAt: null,
                deletedAt: null,
              },
            ],
            [
              String(archivedBotThreadId),
              {
                id: archivedBotThreadId,
                projectId: ProjectId.make("botvis-chat-project"),
                runtimeMode: "full-access",
                interactionMode: "default",
                status: "running",
                archivedAt: null,
                deletedAt: null,
              },
            ],
          ]);

          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              {
                instanceId: ProviderInstanceId.make("codex"),
                driver: "codex",
                enabled: true,
                installed: true,
                status: "ready",
                models: [{ slug: "gpt-5.4", name: "GPT-5.4" }],
              } as never,
            ]),
          });
          const fakeProjects = Layer.mock(ProjectService)({
            getById: () => Effect.succeedNone,
            bootstrap: () =>
              Effect.succeed({
                project: {
                  id: ProjectId.make("botvis-chat-project"),
                  title: "Botvis",
                  workspaceRoot: tmpDir,
                },
                created: false,
              } as never),
          });
          const fakeSettings = Layer.mock(ServerSettingsService)({
            getSettings: Effect.succeed({
              defaultRuntimeMode: "full-access",
              defaultModelSelection: null,
            } as never),
          });
          let runIdx = 0;
          const fakeThreads = Layer.mock(ThreadManagementService)({
            getThreadShell: (tid) => Effect.succeed((shells.get(String(tid)) ?? null) as never),
            getShellSnapshot: () => Effect.succeed({ threads: [], archivedThreads: [] } as never),
            hasReceipt: () => Effect.succeed(false),
            dispatch: (cmd: unknown) => {
              const typed = cmd as Record<string, unknown>;
              if (typed.type === "message.dispatch") wakeDispatches.push(typed);
              return Effect.succeed({ sequence: wakeDispatches.length + 1 } as never);
            },
            sendToThread: () => {
              runIdx += 1;
              return Effect.succeed({
                run: { id: `run-guard-${runIdx}`, status: "running" },
                delivery: "started",
              } as never);
            },
            streamDomainEvents: Stream.empty,
            waitForThread: (input) =>
              Effect.gen(function* () {
                if (currentGate) yield* Deferred.await(currentGate);
                return {
                  threadId: input.threadId,
                  run: { id: input.runId ?? "run-guard", status: "completed" } as never,
                  timedOut: false,
                };
              }),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg-guard-done"),
                    role: "assistant",
                    runId: null,
                    text: "Completed work",
                  },
                ],
                runs: [],
                turnItems: [],
              } as never),
          });

          const layer = Layer.mergeAll(fakeProviders, fakeProjects, fakeSettings, fakeThreads);

          // Dispatch four tasks while their callers are active, then mutate each caller state before release.
          const cases = [
            {
              callerThreadId: String(archivedThreadId),
              mutate: () =>
                shells.set(String(archivedThreadId), {
                  ...shells.get(String(archivedThreadId))!,
                  archivedAt: "2026-12-17T08:00:00.000Z",
                }),
              expectedReason: "source_thread_archived",
            },
            {
              callerThreadId: String(deletedThreadId),
              mutate: () => shells.set(String(deletedThreadId), null),
              expectedReason: "source_thread_deleted",
            },
            {
              callerThreadId: String(interruptedThreadId),
              mutate: () =>
                shells.set(String(interruptedThreadId), {
                  ...shells.get(String(interruptedThreadId))!,
                  status: "interrupted",
                  latestRunStopRequested: true,
                }),
              expectedReason: "source_thread_interrupted",
            },
            {
              callerThreadId: String(archivedBotThreadId),
              mutate: () => {
                cp.store.inbox.archiveConversation(archivedConv.id);
              },
              expectedReason: "source_thread_archived",
            },
          ] as const;

          for (const testCase of cases) {
            const gate = yield* Deferred.make<void>();
            currentGate = gate;
            const dispatched = yield* dispatchBotvisBotTask(
              cp,
              {
                botId: workerBot.id,
                title: `Guard ${testCase.expectedReason}`,
                prompt: "Do guarded work",
                onCompleteMode: "wake_caller",
              },
              testCase.callerThreadId,
            ).pipe(Effect.provide(layer));
            // Mutate caller state before the target Bot completes.
            testCase.mutate();
            yield* Deferred.succeed(gate, undefined);

            const task = yield* waitForTask(
              dispatched.taskId,
              (t) => typeof t.metadata?.wakeSkippedReason === "string",
            );
            expect(task.status).toBe("done");
            expect(task.metadata?.wakeDelivered).toBe(false);
            expect(task.metadata?.wakeSkippedReason).toBe(testCase.expectedReason);
          }

          expect(wakeDispatches).toHaveLength(0);
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "uses system default model for bot-dispatched project and bot tasks unless an explicit model is requested",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha } = setupControlPlaneWithProjects();
        try {
          const opsBot = cp.store.saveBot({
            id: "bot-site-ops",
            name: "Site Ops",
            enabled: true,
            defaultInstanceId: "codex-personal",
            defaultProvider: "codex",
            defaultModel: "gpt-6.2-sol",
            projectScope: { mode: "all" },
          });
          const helperBot = cp.store.saveBot({
            id: "bot-helper-custom",
            name: "Custom Helper",
            enabled: true,
            defaultInstanceId: "codex-personal",
            defaultProvider: "codex",
            defaultModel: "gpt-6.2-sol",
            projectScope: { mode: "all" },
          });

          const conv = cp.store.inbox.createConversation({
            title: "Site Ops Main",
            scope: "bot",
            botId: opsBot.id,
          });
          const callerThreadId = ThreadId.make(`botvis:conv:${conv.id}`);

          const systemDefault = {
            instanceId: ProviderInstanceId.make("antigravity-main"),
            model: "gemini-4-neon",
            options: [{ id: "effort", value: "high" }],
          };
          const createdModelByThread = new Map<string, unknown>();
          const sentModelByThread = new Map<string, unknown>();

          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              {
                instanceId: ProviderInstanceId.make("codex-personal"),
                driver: "codex",
                enabled: true,
                installed: true,
                status: "ready",
                models: [{ slug: "gpt-6.2-sol", name: "6.2 Sol" }],
              },
              {
                instanceId: ProviderInstanceId.make("antigravity-main"),
                driver: "antigravity",
                enabled: true,
                installed: true,
                status: "ready",
                models: [{ slug: "gemini-4-neon", name: "Gemini 4 Neon" }],
              },
              {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                driver: "claudeAgent",
                enabled: true,
                installed: true,
                status: "ready",
                models: [{ slug: "claude-opus-4-6", name: "Claude Opus 4.6" }],
              },
            ] as never),
          });
          const fakeProjects = Layer.mock(ProjectService)({
            bootstrap: (input) =>
              Effect.succeed({
                project: {
                  id: input.projectId,
                  title: input.title,
                  workspaceRoot: input.workspaceRoot,
                },
                created: false,
              } as never),
          });
          const fakeSettings = Layer.mock(ServerSettingsService)({
            getSettings: Effect.succeed({
              defaultRuntimeMode: "full-access",
              defaultModelSelection: systemDefault,
            } as never),
          });
          const fakeThreads = Layer.mock(ThreadManagementService)({
            getThreadShell: (tid) =>
              Effect.succeed(
                tid === callerThreadId
                  ? ({
                      id: callerThreadId,
                      runtimeMode: "full-access",
                      interactionMode: "default",
                    } as never)
                  : null,
              ),
            hasReceipt: () => Effect.succeed(false),
            dispatch: (cmd: unknown) => {
              const typed = cmd as {
                type: string;
                threadId?: string;
                modelSelection?: unknown;
              };
              if (typed.type === "thread.create" && typed.threadId) {
                createdModelByThread.set(String(typed.threadId), typed.modelSelection);
              }
              return Effect.succeed({ sequence: 1 } as never);
            },
            sendToThread: (input) => {
              sentModelByThread.set(String(input.threadId), input.modelSelection);
              return Effect.succeed({
                run: { id: "run-model-check", status: "running" },
              } as never);
            },
            streamDomainEvents: Stream.empty,
            waitForThread: (input) =>
              Effect.succeed({
                threadId: input.threadId,
                run: { id: "run-model-check", status: "completed" } as never,
                timedOut: false,
              }),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg-model-check"),
                    role: "assistant",
                    runId: "run-model-check",
                    text: "Completed.",
                    streaming: false,
                  },
                ],
                runs: [{ id: "run-model-check", status: "completed" }],
                turnItems: [],
              } as never),
          });
          const layer = Layer.mergeAll(fakeProviders, fakeProjects, fakeSettings, fakeThreads);

          const waitForTaskDone = (taskId: string) =>
            Effect.gen(function* () {
              const existing = cp.store.inbox.getTask(taskId);
              if (existing && (existing.status === "done" || existing.status === "failed")) {
                return existing;
              }
              const done = yield* Deferred.make<void>();
              const unsub = cp.subscribe((ev: DomainEvent) => {
                if (ev.type !== "task.updated") return;
                const t = (ev.payload as { task?: { id?: string; status?: string } })?.task;
                if (t?.id === taskId && (t.status === "done" || t.status === "failed")) {
                  Deferred.doneUnsafe(done, Effect.void);
                }
              });
              try {
                yield* Deferred.await(done);
              } finally {
                unsub();
              }
              return cp.store.inbox.getTask(taskId)!;
            });

          // 1. Project dispatch without explicit model uses system default instead of opsBot's codex default.
          const projDefault = yield* dispatchBotvisProjectTask(
            cp,
            {
              title: "Check alpha logs",
              prompt: "Inspect recent errors",
              projectIds: [alpha.id],
              requireConfirmation: false,
            },
            String(callerThreadId),
          ).pipe(Effect.provide(layer));
          expect(projDefault.awaitingConfirmation).toBe(false);
          if (!projDefault.awaitingConfirmation) {
            const finished = yield* waitForTaskDone(projDefault.taskId);
            const projThreadId = `botvis:task:${projDefault.taskId}`;
            expect(finished.metadata?.model).toBe("gemini-4-neon");
            expect(sentModelByThread.get(projThreadId)).toEqual(systemDefault);
          }

          // 2. Project dispatch WITH explicit model honors the requested model and preserves it across confirmation.
          const projConfirm = yield* dispatchBotvisProjectTask(
            cp,
            {
              title: "Audit alpha with Opus",
              prompt: "Deep audit",
              projectIds: [alpha.id],
              requireConfirmation: true,
              model: "claude-opus-4-6",
            },
            String(callerThreadId),
          ).pipe(Effect.provide(layer));
          expect(projConfirm.awaitingConfirmation).toBe(true);
          if (projConfirm.awaitingConfirmation && projConfirm.conversationId) {
            const confirmed = cp.resolveProjectAction(
              projConfirm.conversationId,
              projConfirm.messageId,
              { decision: "confirm", projectIds: [alpha.id] },
            );
            expect(confirmed.task?.metadata?.requestedExecutorSpec).toEqual({
              model: "claude-opus-4-6",
            });
          }

          // 3. Bot dispatch without explicit model creates thread and runs on system default instead of helperBot's codex default.
          const botDefault = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: helperBot.id,
              title: "Run helper check",
              prompt: "Summarize metrics",
            },
            String(callerThreadId),
          ).pipe(Effect.provide(layer));
          const finishedBotDefault = yield* waitForTaskDone(botDefault.taskId);
          expect(finishedBotDefault.status).toBe("done");
          expect(createdModelByThread.get(botDefault.threadId)).toEqual(systemDefault);
          expect(sentModelByThread.get(botDefault.threadId)).toEqual(systemDefault);

          // 4. Bot dispatch WITH explicit model honors the requested model.
          const botOverride = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: helperBot.id,
              title: "Run helper with Opus",
              prompt: "Deep synthesis",
              model: "claude-opus-4-6",
            },
            String(callerThreadId),
          ).pipe(Effect.provide(layer));
          const finishedBotOverride = yield* waitForTaskDone(botOverride.taskId);
          expect(finishedBotOverride.status).toBe("done");
          expect(createdModelByThread.get(botOverride.threadId)).toEqual({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-4-6",
          });
          expect(sentModelByThread.get(botOverride.threadId)).toEqual({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-4-6",
          });
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "attaches botvis:task: projectAction and quickCommandProposal confirmations to the task thread instead of injecting orphan rows into the parent Bot conversation",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha, beta } = setupControlPlaneWithProjects();
        try {
          const bot = cp.store.saveBot({
            id: "bot-task-caller",
            name: "Task Caller Bot",
            role: "worker",
            enabled: true,
          });
          const conv = cp.store.inbox.createConversation({
            title: "Parent Bot Chat",
            scope: "bot",
            botId: bot.id,
          });
          const parentMsg = cp.store.inbox.addConversationMessage({
            conversationId: conv.id,
            senderType: "bot",
            senderId: bot.id,
            taskId: null,
            kind: "text",
            content: "Dispatched initial task",
            metadata: { status: "completed" },
          });
          const task = cp.store.inbox.createTask({
            title: "Initial project check",
            scope: "project",
            assignedBotId: bot.id,
            primaryProjectId: alpha.id,
            sourceConversationId: conv.id,
            status: "in_progress",
            metadata: { sourceMessageId: parentMsg.id },
          });
          const taskThreadId = `botvis:task:${task.id}`;

          const proposed = yield* dispatchBotvisProjectTask(
            cp,
            {
              title: "Follow-up deploy",
              reason: "Needs confirmation before deploying beta",
              prompt: "Deploy beta",
              projectIds: [beta.id],
              requireConfirmation: true,
            },
            taskThreadId,
          );
          expect(proposed.ok).toBe(true);
          expect(proposed.awaitingConfirmation).toBe(true);
          if (!proposed.awaitingConfirmation) {
            throw new Error("Expected awaitingConfirmation=true");
          }
          expect(proposed.conversationId).toBeNull();
          expect(proposed.threadId).toBe(taskThreadId);

          const taskEnrichments = cp.store.inbox.listThreadTurnContexts(taskThreadId);
          expect(taskEnrichments).toHaveLength(1);
          expect(taskEnrichments[0]?.projectAction?.status).toBe("pending");
          expect(taskEnrichments[0]?.projectAction?.title).toBe("Follow-up deploy");
          expect(taskEnrichments[0]?.botId).toBe(bot.id);

          // Parent Bot conversation must NOT receive an orphan pending projectAction message.
          const parentMsgsAfterProject = cp.store.inbox.listConversationMessages(conv.id, 50);
          expect(parentMsgsAfterProject).toHaveLength(1);
          expect(parentMsgsAfterProject[0]?.id).toBe(parentMsg.id);

          // Same isolation for quick command proposals from a botvis:task: thread.
          const qcProposed = yield* proposeBotvisQuickCommands(
            cp,
            {
              reason: "Useful verification command",
              items: [
                {
                  scope: "project",
                  projectId: alpha.id,
                  name: "Run alpha tests",
                  command: "pnpm test",
                  category: "test",
                },
              ],
            },
            taskThreadId,
          );
          expect(qcProposed.ok).toBe(true);
          const storedQc = cp.store.quickCommands.getProposal(qcProposed.proposalId);
          expect(storedQc?.conversationId).toBeNull();
          expect(storedQc?.threadId).toBe(taskThreadId);
          expect(cp.store.inbox.listConversationMessages(conv.id, 50)).toHaveLength(1);
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );
});
