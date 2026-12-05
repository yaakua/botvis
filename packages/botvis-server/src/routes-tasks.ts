import {
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_ROUTES,
  type BatchTaskAction,
  type BotMemoryPolicy,
  type BotProfile,
  type BotProjectExecutionMode,
  type BotProjectScope,
  type ConversationScope,
  type DynamicExecutorSpec,
  type InboxTaskPriority,
  type PermissionMode,
  type TaskStatus,
} from "@botvis/contracts";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import { buildBotOnboardingAiPrompt, buildBotOnboardingPrompt } from "./botOnboarding.ts";
import {
  cancelBotvisChatTurn,
  hasHostChatRuntime,
  launchBotvisChatTurn,
  launchBotvisTaskSession,
  retryBotvisChatMessage,
} from "./chatBridge.ts";
import { NotFoundError, ValidationError, mapErrorToHttp } from "./errors.ts";
import {
  defineBotvisRoute,
  getHeader,
  getIdempotencyKey,
  getPathname,
  jsonResponse,
  parseJsonString,
  requireParam,
  runWithIdempotency,
} from "./httpHelpers.ts";
import { BotvisControlPlaneService } from "./runtime.ts";

const VALID_BATCH_ACTIONS = new Set<string>(["mark_read", "archive", "cancel", "retry"]);

export const BOTVIS_TASK_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  defineBotvisRoute("bots.list", "GET", BOTVIS_HTTP_ROUTES.bots, ({ cp }) =>
    jsonResponse({ bots: cp.listBotRoster() }),
  ),

  defineBotvisRoute("bots.templates", "GET", BOTVIS_HTTP_ROUTES.botTemplates, ({ cp }) =>
    jsonResponse({ templates: cp.listBotTemplates() }),
  ),

  defineHttpRouteContribution({
    id: "bots.create",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.bots,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const requestId = getHeader(request, "x-request-id");
      const idempotencyKey = getIdempotencyKey(request);
      const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

      const outcome = yield* Effect.gen(function* () {
        const body = parseJsonString<{
          id?: string;
          name?: string;
          enabled?: boolean;
          avatar?: string | null;
          description?: string;
          instructions?: string;
          customRoleLabel?: string | null;
          role?: BotProfile["role"];
          projectScope?: BotProjectScope;
          skillIds?: string[];
          memoryPolicy?: Partial<BotMemoryPolicy>;
          defaultProvider?: string;
          defaultModel?: string;
          provider?: string;
          model?: string;
          permissionMode?: PermissionMode;
          toolWhitelist?: string[];
          tags?: string[];
          capabilities?: string[];
          autoOnboard?: boolean;
          locale?: "zh" | "en";
        }>(rawBody);
        if (typeof body.name !== "string" || !body.name.trim()) {
          return yield* Effect.fail(new ValidationError("Field 'name' is required"));
        }
        const name = body.name;
        const hostChatAvailable = yield* hasHostChatRuntime;
        const scopedKey = idempotencyKey
          ? `${request.method}:${getPathname(request)}:${idempotencyKey}`
          : null;

        const idemResult = yield* Effect.tryPromise({
          try: () =>
            cp.store.idempotency.withIdempotency(scopedKey, "bot.create", async () => {
              const bot = cp.createBot({
                ...body,
                name,
                deferOnboarding: hostChatAvailable,
              });
              return {
                response: { bot },
                statusCode: 201,
                resourceType: "bot",
                resourceId: bot.id,
              };
            }),
          catch: (err) => err,
        });

        if (!idemResult.replayed && hostChatAvailable) {
          const createdBot = idemResult.response.bot;
          const pending = cp.getPendingBotOnboarding(createdBot.id);
          if (pending) {
            const fallback = buildBotOnboardingPrompt(createdBot.name, pending.locale);
            yield* launchBotvisChatTurn({
              cp,
              conversationId: pending.conversationId,
              replyMessageId: pending.messageId,
              bot: createdBot,
              userContent: createdBot.name,
              executorSpec: {
                provider: createdBot.defaultProvider ?? createdBot.provider,
                model: createdBot.defaultModel ?? createdBot.model,
              },
              threadIdOverride: `botvis:onboard:${pending.conversationId}`,
              promptOverride: buildBotOnboardingAiPrompt(createdBot, pending.locale),
              fallbackOnFailure: {
                content: fallback.content,
                metadata: {
                  kind: "bot_onboarding",
                  status: "awaiting_reply",
                  choiceCard: fallback.choiceCard,
                  suggestedDirections: [...fallback.suggestedDirections],
                  locale: fallback.locale,
                },
              },
            });
          }
        }

        const headers: Record<string, string> = {};
        if (idemResult.replayed) {
          headers["x-idempotent-replayed"] = "true";
        }
        return jsonResponse(idemResult.response, idemResult.statusCode, headers);
      }).pipe(
        Effect.catch((err) => {
          const mapped = mapErrorToHttp(err);
          return Effect.succeed(
            jsonResponse({ error: mapped.error, code: mapped.code }, mapped.status),
          );
        }),
      );

      return requestId ? HttpServerResponse.setHeader(outcome, "x-request-id", requestId) : outcome;
    }) as unknown as HttpRouteContribution["handler"],
  }),

  defineBotvisRoute("bots.update", "PATCH", BOTVIS_HTTP_ROUTES.botById, async (ctx) => {
    const botId = requireParam(ctx.params, "botId");
    const body = ctx.readBody<Partial<Omit<BotProfile, "id" | "createdAt">>>();
    return runWithIdempotency(ctx, "bot.update", async () => {
      const bot = ctx.cp.updateBot(botId, body);
      return { body: { bot }, status: 200, resourceType: "bot", resourceId: botId };
    });
  }),

  defineBotvisRoute("bots.delete", "DELETE", BOTVIS_HTTP_ROUTES.botById, async (ctx) => {
    const botId = requireParam(ctx.params, "botId");
    return runWithIdempotency(ctx, "bot.delete", async () => {
      const res = ctx.cp.deleteBot(botId);
      return { body: res, status: 200, resourceType: "bot", resourceId: botId };
    });
  }),

  defineBotvisRoute("bots.activity", "GET", BOTVIS_HTTP_ROUTES.botActivity, ({ cp, params }) =>
    jsonResponse(cp.getBotActivity(requireParam(params, "botId"))),
  ),

  defineBotvisRoute("bots.projects", "GET", BOTVIS_HTTP_ROUTES.botProjects, ({ cp, params }) =>
    jsonResponse(cp.getBotManagedProjects(requireParam(params, "botId"))),
  ),

  defineBotvisRoute(
    "conversations.list",
    "GET",
    BOTVIS_HTTP_ROUTES.conversations,
    ({ cp, query }) => {
      const botId = query.get("botId") || undefined;
      const projectId = query.get("projectId") || undefined;
      const conversations = cp.store.inbox.listConversations().filter((conv) => {
        if (botId && conv.botId !== botId) return false;
        if (projectId && conv.projectId !== projectId) return false;
        return true;
      });
      return jsonResponse({ conversations });
    },
  ),

  defineBotvisRoute(
    "conversations.create",
    "POST",
    BOTVIS_HTTP_ROUTES.conversations,
    async (ctx) => {
      const body = ctx.readBody<{
        title?: string;
        botId?: string | null;
        scope?: ConversationScope;
        projectId?: string | null;
      }>();
      if (typeof body.title !== "string" || !body.title.trim()) {
        throw new ValidationError("Field 'title' is required");
      }
      const title = body.title;
      return runWithIdempotency(ctx, "conversation.create", async () => {
        const conversation = ctx.cp.store.inbox.createConversation({
          title,
          botId: body.botId ?? null,
          scope: body.scope,
          projectId: body.projectId ?? null,
        });
        ctx.cp.publishDomainEvent("conversation", conversation.id, "conversation.created", {
          conversation,
        });
        return {
          body: { conversation },
          status: 201,
          resourceType: "conversation",
          resourceId: conversation.id,
        };
      });
    },
  ),

  defineHttpRouteContribution({
    id: "conversations.messages.create",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.conversationMessages,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");
      const idempotencyKey = getIdempotencyKey(request);
      const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

      const outcome = yield* Effect.gen(function* () {
        const conversationId = requireParam(params, "conversationId");
        const body = parseJsonString<{
          content?: string;
          senderId?: string;
          targetBotId?: string | null;
          projectId?: string | null;
          forceFanout?: boolean;
          executorSpec?: DynamicExecutorSpec | null;
        }>(rawBody);
        if (typeof body.content !== "string" || !body.content.trim()) {
          return yield* Effect.fail(new ValidationError("Field 'content' is required"));
        }
        const content = body.content;
        const hostChatAvailable = yield* hasHostChatRuntime;

        const scopedKey = idempotencyKey
          ? `${request.method}:${getPathname(request)}:${idempotencyKey}`
          : null;

        const idemResult = yield* Effect.tryPromise({
          try: () =>
            cp.store.idempotency.withIdempotency(scopedKey, "conversation.message", async () => {
              const dispatched = cp.sendConversationMessage(conversationId, {
                content,
                senderId: typeof body.senderId === "string" ? body.senderId : undefined,
                targetBotId: body.targetBotId ?? undefined,
                projectId: body.projectId ?? undefined,
                forceFanout: Boolean(body.forceFanout),
                executorSpec: body.executorSpec ?? undefined,
                deferBotChatReply: hostChatAvailable,
              });
              return {
                response: dispatched,
                statusCode: 201,
                resourceType: "conversation",
                resourceId: conversationId,
              };
            }),
          catch: (err) => err,
        });

        let responseBody = idemResult.response;
        if (
          !idemResult.replayed &&
          hostChatAvailable &&
          responseBody.routePlan.intentKind === "bot_chat" &&
          responseBody.reply.metadata?.status === "pending"
        ) {
          yield* launchBotvisChatTurn({
            cp,
            conversationId,
            replyMessageId: responseBody.reply.id,
            bot: responseBody.routePlan.bot ?? null,
            userContent: content.trim(),
            executorSpec: {
              ...responseBody.routePlan.executorSpec,
              ...body.executorSpec,
            },
            assembledContext: responseBody.assembledContext,
          });
          const refreshedReply =
            cp.store.inbox.getConversationMessage(responseBody.reply.id) ?? responseBody.reply;
          const refreshedTimeline = cp.store.inbox.listConversationMessages(conversationId, 500);
          responseBody = {
            ...responseBody,
            reply: refreshedReply,
            replies: responseBody.replies.map((r) =>
              r.id === refreshedReply.id ? refreshedReply : r,
            ),
            timeline: refreshedTimeline,
          };
        }

        const headers: Record<string, string> = {};
        if (idemResult.replayed) {
          headers["x-idempotent-replayed"] = "true";
        }
        return jsonResponse(responseBody, idemResult.statusCode, headers);
      }).pipe(
        Effect.catch((err) => {
          const mapped = mapErrorToHttp(err);
          return Effect.succeed(
            jsonResponse({ error: mapped.error, code: mapped.code }, mapped.status),
          );
        }),
      );

      return requestId ? HttpServerResponse.setHeader(outcome, "x-request-id", requestId) : outcome;
    }) as unknown as HttpRouteContribution["handler"],
  }),

  defineHttpRouteContribution({
    id: "conversations.messages.cancel",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.conversationMessageCancel,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");

      const outcome = yield* Effect.gen(function* () {
        const conversationId = requireParam(params, "conversationId");
        const messageId = requireParam(params, "messageId");
        const updated = yield* cancelBotvisChatTurn({ cp, conversationId, messageId });
        if (!updated) {
          return yield* Effect.fail(new NotFoundError(`Message '${messageId}' not found`));
        }
        return jsonResponse({
          message: updated,
          timeline: cp.store.inbox.listConversationMessages(conversationId, 500),
        });
      }).pipe(
        Effect.catch((err) => {
          const mapped = mapErrorToHttp(err);
          return Effect.succeed(
            jsonResponse({ error: mapped.error, code: mapped.code }, mapped.status),
          );
        }),
      );

      return requestId ? HttpServerResponse.setHeader(outcome, "x-request-id", requestId) : outcome;
    }) as unknown as HttpRouteContribution["handler"],
  }),

  defineHttpRouteContribution({
    id: "conversations.messages.retry",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.conversationMessageRetry,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");

      const outcome = yield* Effect.gen(function* () {
        const conversationId = requireParam(params, "conversationId");
        const messageId = requireParam(params, "messageId");
        const updated = yield* retryBotvisChatMessage({ cp, conversationId, messageId });
        if (!updated) {
          return yield* Effect.fail(
            new ValidationError(`Message '${messageId}' cannot be retried`),
          );
        }
        return jsonResponse({
          message: updated,
          timeline: cp.store.inbox.listConversationMessages(conversationId, 500),
        });
      }).pipe(
        Effect.catch((err) => {
          const mapped = mapErrorToHttp(err);
          return Effect.succeed(
            jsonResponse({ error: mapped.error, code: mapped.code }, mapped.status),
          );
        }),
      );

      return requestId ? HttpServerResponse.setHeader(outcome, "x-request-id", requestId) : outcome;
    }) as unknown as HttpRouteContribution["handler"],
  }),

  defineHttpRouteContribution({
    id: "conversations.messages.project-action",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.conversationMessageProjectAction,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");
      const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

      const outcome = yield* Effect.gen(function* () {
        const { decision, result } = yield* Effect.try({
          try: () => {
            const conversationId = requireParam(params, "conversationId");
            const messageId = requireParam(params, "messageId");
            const body = parseJsonString<{
              decision?: "confirm" | "cancel";
              projectIds?: string[];
              executionMode?: BotProjectExecutionMode;
            }>(rawBody);
            const resolvedDecision: "confirm" | "cancel" =
              body.decision === "cancel" ? "cancel" : "confirm";
            const resolvedResult = cp.resolveProjectAction(conversationId, messageId, {
              decision: resolvedDecision,
              projectIds: Array.isArray(body.projectIds) ? body.projectIds : undefined,
              executionMode:
                body.executionMode === "single_session" || body.executionMode === "per_project"
                  ? body.executionMode
                  : undefined,
            });
            return { decision: resolvedDecision, result: resolvedResult };
          },
          catch: (err) => err,
        });

        const hostChatAvailable = yield* hasHostChatRuntime;
        if (decision === "confirm" && hostChatAvailable && result.dispatchTargets.length > 0) {
          for (const target of result.dispatchTargets) {
            const bot = target.task.assignedBotId
              ? cp.store.getBot(target.task.assignedBotId)
              : null;
            yield* launchBotvisTaskSession({
              cp,
              task: target.task,
              bot,
              targetProjects: target.projects,
              targetConversationId: target.targetConversationId,
            });
          }
        }

        const refreshedTask = result.task
          ? (cp.store.inbox.getTask(result.task.id) ?? result.task)
          : null;
        const refreshedChildren = result.childTasks.map(
          (child) => cp.store.inbox.getTask(child.id) ?? child,
        );

        return jsonResponse(
          {
            message: result.message,
            task: refreshedTask,
            childTasks: refreshedChildren,
            targetConversation: result.targetConversation,
          },
          200,
        );
      }).pipe(
        Effect.catch((err) => {
          const mapped = mapErrorToHttp(err);
          return Effect.succeed(
            jsonResponse({ error: mapped.error, code: mapped.code }, mapped.status),
          );
        }),
      );

      return requestId ? HttpServerResponse.setHeader(outcome, "x-request-id", requestId) : outcome;
    }) as unknown as HttpRouteContribution["handler"],
  }),

  defineBotvisRoute(
    "conversations.timeline",
    "GET",
    BOTVIS_HTTP_ROUTES.conversationTimeline,
    ({ cp, params }) => {
      const conversationId = requireParam(params, "conversationId");
      const conversation = cp.store.inbox.listConversations().find((c) => c.id === conversationId);
      if (!conversation) throw new NotFoundError(`Conversation "${conversationId}" not found`);
      const messages = cp.store.inbox.listConversationMessages(conversationId, 500);
      const runEvents = cp.orchestrator.listConversationTimeline(conversationId);
      return jsonResponse({ conversation, timeline: messages, messages, runEvents });
    },
  ),

  defineBotvisRoute("tasks.inbox", "GET", BOTVIS_HTTP_ROUTES.taskInbox, ({ cp, query }) => {
    const filterParam = query.get("filter") || "";
    const unreadOnly = query.get("unreadOnly") === "true" || filterParam === "unread";
    const needsActionOnly =
      query.get("needsActionOnly") === "true" || filterParam === "needs_action";
    const limit = query.get("limit") ? Number(query.get("limit")) : 200;
    const offset = query.get("offset") ? Number(query.get("offset")) : 0;

    const tasks = cp.store.inbox.listInbox({
      filter: unreadOnly ? "unread" : "all",
      needsAction: needsActionOnly ? true : undefined,
      status: (query.get("status") as TaskStatus | null) || undefined,
      projectId: query.get("projectId") || undefined,
      botId: query.get("botId") || undefined,
      q: query.get("q") || undefined,
      userId: query.get("userId") || "local-user",
      limit: Number.isFinite(limit) ? limit : 200,
      offset: Number.isFinite(offset) ? offset : 0,
    });
    return jsonResponse({ tasks, inbox: tasks });
  }),

  defineBotvisRoute("tasks.list", "GET", BOTVIS_HTTP_ROUTES.tasks, ({ cp, query }) => {
    const tasks = cp.store.inbox.listInbox({
      projectId: query.get("projectId") || undefined,
      botId: query.get("botId") || undefined,
      status: (query.get("status") as TaskStatus | null) || undefined,
      scheduleId: query.get("scheduleId") || undefined,
      includeArchived: query.get("includeArchived") === "true",
      q: query.get("q") || undefined,
      limit: 500,
    });
    return jsonResponse({ tasks });
  }),

  defineBotvisRoute("tasks.create", "POST", BOTVIS_HTTP_ROUTES.tasks, async (ctx) => {
    const body = ctx.readBody<{
      title?: string;
      description?: string;
      scope?: ConversationScope;
      primaryProjectId?: string | null;
      assignedBotId?: string | null;
      priority?: InboxTaskPriority;
      status?: TaskStatus;
      startRun?: boolean;
      provider?: string;
      model?: string;
    }>();
    if (typeof body.title !== "string" || !body.title.trim()) {
      throw new ValidationError("Field 'title' is required");
    }
    const title = body.title;
    return runWithIdempotency(ctx, "task.create", async () => {
      const task = ctx.cp.store.inbox.createTask({
        title,
        description: typeof body.description === "string" ? body.description : undefined,
        scope: body.scope,
        primaryProjectId: body.primaryProjectId ?? null,
        assignedBotId: body.assignedBotId ?? null,
        priority: body.priority,
        status: body.status,
        source: "manual",
      });
      ctx.cp.publishDomainEvent("task", task.id, "task.created", { task });
      let run = null;
      if (body.startRun) {
        const project = task.primaryProjectId
          ? ctx.cp.store.getProject(task.primaryProjectId)
          : null;
        const started = await ctx.cp.orchestrator.startRun({
          taskId: task.id,
          projectId: task.primaryProjectId,
          workspacePath: project?.realPath ?? null,
          goal: task.title,
          provider: body.provider,
          model: body.model,
        });
        run = started.run;
      }
      const inboxTask = ctx.cp.getTaskDetail(task.id).task;
      return {
        body: { task: inboxTask, ...(run ? { run } : {}) },
        status: 201,
        resourceType: "task",
        resourceId: task.id,
      };
    });
  }),

  defineBotvisRoute(
    "tasks.children.create",
    "POST",
    BOTVIS_HTTP_ROUTES.taskChildren,
    async (ctx) => {
      const parentTaskId = requireParam(ctx.params, "taskId");
      const body = ctx.readBody<{
        title?: string;
        description?: string;
        primaryProjectId?: string | null;
        assignedBotId?: string | null;
        priority?: InboxTaskPriority;
      }>();
      if (typeof body.title !== "string" || !body.title.trim()) {
        throw new ValidationError("Field 'title' is required");
      }
      const title = body.title;
      return runWithIdempotency(ctx, "task.create_child", async () => {
        const child = ctx.cp.store.inbox.createChildTask(parentTaskId, {
          title,
          description: typeof body.description === "string" ? body.description : undefined,
          primaryProjectId: body.primaryProjectId ?? null,
          assignedBotId: body.assignedBotId ?? null,
          priority: body.priority,
        });
        ctx.cp.publishDomainEvent("task", child.id, "task.created", { task: child, parentTaskId });
        return {
          body: { task: ctx.cp.getTaskDetail(child.id).task },
          status: 201,
          resourceType: "task",
          resourceId: child.id,
        };
      });
    },
  ),

  defineBotvisRoute("tasks.route", "POST", BOTVIS_HTTP_ROUTES.taskRoute, async (ctx) => {
    const taskId = requireParam(ctx.params, "taskId");
    const body = ctx.readBody<{ projectId?: string; botId?: string | null; confirmed?: boolean }>();
    if (typeof body.projectId !== "string" || !body.projectId.trim()) {
      throw new ValidationError("Field 'projectId' is required");
    }
    const projectId = body.projectId;
    return runWithIdempotency(ctx, "task.route", async () => {
      const res = ctx.cp.routeTask(taskId, {
        projectId,
        botId: body.botId,
        confirmed: body.confirmed,
      });
      return { body: res, status: 200, resourceType: "task", resourceId: taskId };
    });
  }),

  defineBotvisRoute(
    "tasks.read-receipts",
    "POST",
    BOTVIS_HTTP_ROUTES.taskReadReceipts,
    async (ctx) => {
      const body = ctx.readBody<{ taskIds?: string[]; userId?: string }>();
      if (!Array.isArray(body.taskIds))
        throw new ValidationError("Field 'taskIds' must be an array");
      const taskIds = body.taskIds.map(String);
      const userId =
        typeof body.userId === "string" && body.userId.trim() ? body.userId.trim() : "local-user";
      return runWithIdempotency(ctx, "task.read_receipts", async () => {
        const receipts = ctx.cp.store.inbox.markRead(taskIds, userId);
        return {
          body: { ok: true, count: receipts.length, receipts },
          status: 200,
          resourceType: "read_receipts",
        };
      });
    },
  ),

  defineBotvisRoute("tasks.batch", "POST", BOTVIS_HTTP_ROUTES.taskBatch, async (ctx) => {
    const body = ctx.readBody<{
      action?: string;
      taskIds?: string[];
      userId?: string;
      reason?: string;
    }>();
    if (typeof body.action !== "string" || !VALID_BATCH_ACTIONS.has(body.action)) {
      throw new ValidationError(`Invalid batch action "${String(body.action)}"`);
    }
    if (!Array.isArray(body.taskIds)) throw new ValidationError("Field 'taskIds' must be an array");
    const action = body.action as BatchTaskAction;
    const taskIds = body.taskIds.map(String);
    return runWithIdempotency(ctx, `task.batch.${action}`, async () => {
      const result = ctx.cp.store.inbox.batchTaskAction({
        action,
        taskIds,
        userId: typeof body.userId === "string" ? body.userId : "local-user",
        idempotencyKey: ctx.idempotencyKey ? `batch:${ctx.idempotencyKey}` : null,
        reason: typeof body.reason === "string" ? body.reason : undefined,
      });
      return { body: result, status: 200, resourceType: "batch_task" };
    });
  }),

  defineBotvisRoute("tasks.timeline", "GET", BOTVIS_HTTP_ROUTES.taskTimeline, ({ cp, params }) =>
    jsonResponse(cp.getTaskDetail(requireParam(params, "taskId"))),
  ),
];
