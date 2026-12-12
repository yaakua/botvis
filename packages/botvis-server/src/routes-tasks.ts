import {
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_ROUTES,
  type BatchTaskAction,
  type BotMemoryPolicy,
  type BotProfile,
  type BotProjectExecutionMode,
  type BotProjectScope,
  type BotSidebarLayout,
  type ConversationScope,
  type DynamicExecutorSpec,
  type InboxTaskPriority,
  type MemoryProposal,
  type PermissionMode,
  type QuickCommandProposal,
  type Task,
  type TaskStatus,
  type ThreadBotvisContextResponse,
} from "@botvis/contracts";
import { ChatAttachment } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  ProjectStoreV2,
  ThreadManagementService,
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import { hasBotChatProfile, hasBotResponsibilityPatchChanged } from "./botChatProfile.ts";
import { buildBotOnboardingAiPrompt, buildBotOnboardingPrompt } from "./botOnboarding.ts";
import {
  cancelBotvisChatTurn,
  cancelBotvisTaskSession,
  ensureBotChatProfile,
  ensureBotvisConversationThread,
  hasHostChatRuntime,
  launchBotvisChatTurn,
  launchBotvisTaskSession,
  patchTaskMetadata,
  reconcileBotvisTaskStatus,
  reconcileBotvisTasksForConversation,
  retryBotvisChatMessage,
  retryBotvisTaskSession,
  syncBotReadWatermarkToHostThreads,
} from "./chatBridge.ts";
import { NotFoundError, ValidationError, mapErrorToHttp } from "./errors.ts";
import {
  defineBotvisRoute,
  getHeader,
  getIdempotencyKey,
  getPathname,
  getQueryParams,
  jsonResponse,
  parseJsonString,
  requireParam,
  runWithIdempotency,
} from "./httpHelpers.ts";
import { dispatchBotvisBotTask, dispatchBotvisProjectTask } from "./mcpTools.ts";
import { BotvisControlPlaneService } from "./runtime.ts";
import { resolveBotvisThreadTarget } from "./turnContext.ts";

const VALID_BATCH_ACTIONS = new Set<string>([
  "mark_read",
  "dismiss_attention",
  "archive",
  "cancel",
  "retry",
  "delete",
]);
const decodeChatAttachments = Schema.decodeUnknownOption(Schema.Array(ChatAttachment));

export const BOTVIS_TASK_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  defineBotvisRoute("bots.list", "GET", BOTVIS_HTTP_ROUTES.bots, ({ cp }) =>
    jsonResponse({ bots: cp.listBotRoster() }),
  ),

  defineBotvisRoute(
    "bots.sidebar-preferences.get",
    "GET",
    BOTVIS_HTTP_ROUTES.botSidebarPreferences,
    ({ cp }) => jsonResponse(cp.getBotSidebarPreferences()),
  ),

  defineBotvisRoute(
    "bots.sidebar-preferences.put",
    "PUT",
    BOTVIS_HTTP_ROUTES.botSidebarPreferences,
    (ctx) => {
      const body = ctx.readBody<{
        pinnedBotIds?: ReadonlyArray<string>;
        layout?: BotSidebarLayout;
      }>();
      return jsonResponse(
        ctx.cp.updateBotSidebarPreferences({
          ...(body.pinnedBotIds !== undefined ? { pinnedBotIds: body.pinnedBotIds } : {}),
          ...(body.layout !== undefined ? { layout: body.layout } : {}),
        }),
      );
    },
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
          chatIntro?: string | null;
          starterPrompts?: BotProfile["starterPrompts"];
          customRoleLabel?: string | null;
          role?: BotProfile["role"];
          projectScope?: BotProjectScope;
          skillIds?: string[];
          memoryPolicy?: Partial<BotMemoryPolicy>;
          defaultInstanceId?: string | null;
          defaultProvider?: string | null;
          defaultModel?: string | null;
          defaultModelOptions?: BotProfile["defaultModelOptions"];
          provider?: string | null;
          model?: string | null;
          permissionMode?: PermissionMode | null;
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
                ...(createdBot.defaultInstanceId
                  ? { instanceId: createdBot.defaultInstanceId }
                  : {}),
                provider: createdBot.defaultProvider ?? createdBot.provider,
                model: createdBot.defaultModel ?? createdBot.model,
                ...(createdBot.defaultModelOptions && createdBot.defaultModelOptions.length > 0
                  ? { modelOptions: createdBot.defaultModelOptions }
                  : {}),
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
          if (!hasBotChatProfile(createdBot)) {
            yield* ensureBotChatProfile({
              cp,
              botId: createdBot.id,
              locale: body.locale,
              background: true,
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

  defineHttpRouteContribution({
    id: "bots.update",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "PATCH",
    path: BOTVIS_HTTP_ROUTES.botById,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");
      const idempotencyKey = getIdempotencyKey(request);
      const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

      const outcome = yield* Effect.gen(function* () {
        const botId = requireParam(params, "botId");
        const body = parseJsonString<
          Partial<
            Omit<
              BotProfile,
              "id" | "createdAt" | "defaultProvider" | "defaultModel" | "provider" | "model"
            >
          > & {
            defaultProvider?: string | null;
            defaultModel?: string | null;
            provider?: string | null;
            model?: string | null;
          }
        >(rawBody);
        const hostChatAvailable = yield* hasHostChatRuntime;
        const existingBefore = cp.store.getBot(botId);
        const responsibilityChanged = Boolean(
          existingBefore &&
          body.chatIntro === undefined &&
          body.starterPrompts === undefined &&
          hasBotResponsibilityPatchChanged(existingBefore, body),
        );
        const scopedKey = idempotencyKey
          ? `${request.method}:${getPathname(request)}:${idempotencyKey}`
          : null;

        const idemResult = yield* Effect.tryPromise({
          try: () =>
            cp.store.idempotency.withIdempotency(scopedKey, "bot.update", async () => {
              const bot = cp.updateBot(botId, body);
              return {
                response: { bot },
                statusCode: 200,
                resourceType: "bot",
                resourceId: botId,
              };
            }),
          catch: (err) => err,
        });

        if (!idemResult.replayed && hostChatAvailable && responsibilityChanged) {
          yield* ensureBotChatProfile({
            cp,
            botId,
            force: true,
            background: true,
          });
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

  defineBotvisRoute("bots.delete", "DELETE", BOTVIS_HTTP_ROUTES.botById, async (ctx) => {
    const botId = requireParam(ctx.params, "botId");
    return runWithIdempotency(ctx, "bot.delete", async () => {
      const res = ctx.cp.deleteBot(botId);
      return { body: res, status: 200, resourceType: "bot", resourceId: botId };
    });
  }),

  defineHttpRouteContribution({
    id: "bots.read",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.botRead,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");
      const rawText = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

      const outcome = yield* Effect.gen(function* () {
        const botId = requireParam(params, "botId");
        const body = (rawText.trim() ? parseJsonString(rawText) : {}) as {
          readAt?: unknown;
          unread?: unknown;
        };
        const readAt = typeof body.readAt === "string" ? body.readAt : undefined;
        if (readAt !== undefined && Number.isNaN(Date.parse(readAt))) {
          return yield* Effect.fail(
            new ValidationError("Field 'readAt' must be a valid ISO timestamp"),
          );
        }
        const unread = body.unread === true;
        const res = yield* Effect.try({
          try: () =>
            cp.markBotRead(botId, {
              ...(readAt !== undefined ? { readAt } : {}),
              unread,
            }),
          catch: (err) => err,
        });
        yield* syncBotReadWatermarkToHostThreads(cp, botId, {
          readAt: res.lastReadAt ?? readAt,
          unread,
        });
        return jsonResponse(res, 200);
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

  defineBotvisRoute("bots.activity", "GET", BOTVIS_HTTP_ROUTES.botActivity, ({ cp, params }) =>
    jsonResponse(cp.getBotActivity(requireParam(params, "botId"))),
  ),

  defineBotvisRoute("bots.projects", "GET", BOTVIS_HTTP_ROUTES.botProjects, ({ cp, params }) =>
    jsonResponse(cp.getBotManagedProjects(requireParam(params, "botId"))),
  ),

  defineHttpRouteContribution({
    id: "bots.chat-profile",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.botChatProfile,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");
      const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

      const outcome = yield* Effect.gen(function* () {
        const botId = requireParam(params, "botId");
        const body = rawBody.trim()
          ? parseJsonString<{ locale?: "zh" | "en"; force?: boolean }>(rawBody)
          : {};
        const result = yield* ensureBotChatProfile({
          cp,
          botId,
          locale: body.locale === "en" ? "en" : body.locale === "zh" ? "zh" : undefined,
          force: body.force === true,
          background: false,
        });
        if (!result) {
          return yield* Effect.fail(new NotFoundError(`Bot "${botId}" not found`));
        }
        return jsonResponse({ bot: result.bot, generated: result.generated }, 200);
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
          attachments?: unknown;
          dispatchMode?: string;
          freshContext?: boolean;
          interactionMode?: string;
        }>(rawBody);
        const dispatchMode =
          body.dispatchMode === "auto" ||
          body.dispatchMode === "steer" ||
          body.dispatchMode === "queue" ||
          body.dispatchMode === "restart"
            ? body.dispatchMode
            : undefined;
        const freshContext = body.freshContext === true ? true : undefined;
        const interactionMode =
          body.interactionMode === "default" || body.interactionMode === "plan"
            ? body.interactionMode
            : undefined;
        const decodedAttachments = Array.isArray(body.attachments)
          ? Option.getOrNull(decodeChatAttachments(body.attachments))
          : null;
        if (body.attachments !== undefined && decodedAttachments === null) {
          return yield* Effect.fail(new ValidationError("Field 'attachments' is invalid"));
        }
        const attachments = decodedAttachments ?? [];
        const rawContent = typeof body.content === "string" ? body.content : "";
        if (!rawContent.trim() && attachments.length === 0) {
          return yield* Effect.fail(new ValidationError("Field 'content' is required"));
        }
        const content = rawContent;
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
                ...(attachments.length > 0 ? { attachments } : {}),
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
          const hintProjects =
            responseBody.routePlan.targetProjects &&
            responseBody.routePlan.targetProjects.length > 0
              ? responseBody.routePlan.targetProjects
              : responseBody.routePlan.project
                ? [responseBody.routePlan.project]
                : undefined;
          yield* launchBotvisChatTurn({
            cp,
            conversationId,
            replyMessageId: responseBody.reply.id,
            bot: responseBody.routePlan.bot ?? null,
            userContent: content.trim(),
            ...(attachments.length > 0 ? { attachments } : {}),
            ...(hintProjects ? { hintProjects } : {}),
            ...(dispatchMode ? { dispatchMode } : {}),
            ...(freshContext ? { freshContext } : {}),
            ...(interactionMode ? { interactionMode } : {}),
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
        } else if (
          !idemResult.replayed &&
          hostChatAvailable &&
          responseBody.reply.metadata?.kind === "bot_onboarding_confirmed" &&
          responseBody.reply.senderId
        ) {
          yield* ensureBotChatProfile({
            cp,
            botId: responseBody.reply.senderId,
            force: true,
            background: true,
          });
        } else if (
          !idemResult.replayed &&
          hostChatAvailable &&
          responseBody.routePlan.status === "ready" &&
          responseBody.task &&
          responseBody.task.status === "queued"
        ) {
          const allProjects = cp.store.listProjects();
          const projectById = new Map(allProjects.map((p) => [p.id, p]));
          const executorSpec = {
            ...responseBody.routePlan.executorSpec,
            ...body.executorSpec,
          };
          if (responseBody.childTasks.length > 0) {
            for (const child of responseBody.childTasks) {
              if (child.status !== "queued") continue;
              const childProj = child.primaryProjectId
                ? (projectById.get(child.primaryProjectId) ?? null)
                : null;
              if (!childProj) continue;
              const childBot = child.assignedBotId
                ? cp.store.getBot(child.assignedBotId)
                : (responseBody.routePlan.workerBot ?? responseBody.routePlan.bot ?? null);
              yield* launchBotvisTaskSession({
                cp,
                task: child,
                bot: childBot,
                targetProjects: [childProj],
                executorSpec,
              }).pipe(Effect.orElseSucceed(() => false));
            }
          } else {
            const targetProj =
              responseBody.routePlan.project ??
              (responseBody.task.primaryProjectId
                ? (projectById.get(responseBody.task.primaryProjectId) ?? null)
                : null);
            if (targetProj) {
              const taskBot = responseBody.task.assignedBotId
                ? cp.store.getBot(responseBody.task.assignedBotId)
                : (responseBody.routePlan.bot ?? null);
              yield* launchBotvisTaskSession({
                cp,
                task: responseBody.task,
                bot: taskBot,
                targetProjects: [targetProj],
                executorSpec,
              }).pipe(Effect.orElseSucceed(() => false));
            }
          }
          const refreshedTask = cp.store.inbox.getTask(responseBody.task.id) ?? responseBody.task;
          const refreshedChildren = responseBody.childTasks.map(
            (child) => cp.store.inbox.getTask(child.id) ?? child,
          );
          const refreshedTimeline = cp.store.inbox.listConversationMessages(conversationId, 500);
          responseBody = {
            ...responseBody,
            task: refreshedTask,
            childTasks: refreshedChildren,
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

  defineHttpRouteContribution({
    id: "conversations.timeline",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "GET",
    path: BOTVIS_HTTP_ROUTES.conversationTimeline,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");

      const outcome = yield* Effect.gen(function* () {
        const conversationId = requireParam(params, "conversationId");
        const conversation = cp.store.inbox
          .listConversations()
          .find((c) => c.id === conversationId);
        if (!conversation) {
          return yield* Effect.fail(
            new NotFoundError(`Conversation "${conversationId}" not found`),
          );
        }
        yield* reconcileBotvisTasksForConversation(cp, conversationId).pipe(Effect.ignore);
        const messages = cp.store.inbox.listConversationMessages(conversationId, 500);
        const runEvents = cp.orchestrator.listConversationTimeline(conversationId);
        return jsonResponse({ conversation, timeline: messages, messages, runEvents });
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

  defineHttpRouteContribution({
    id: "tasks.batch",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.taskBatch,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const requestId = getHeader(request, "x-request-id");
      const idempotencyKey = getIdempotencyKey(request);
      const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

      const outcome = yield* Effect.gen(function* () {
        const body = parseJsonString<{
          action?: string;
          taskIds?: string[];
          userId?: string;
          reason?: string;
        }>(rawBody);
        if (typeof body.action !== "string" || !VALID_BATCH_ACTIONS.has(body.action)) {
          return yield* Effect.fail(
            new ValidationError(`Invalid batch action "${String(body.action)}"`),
          );
        }
        if (!Array.isArray(body.taskIds)) {
          return yield* Effect.fail(new ValidationError("Field 'taskIds' must be an array"));
        }
        const action = body.action as BatchTaskAction;
        const taskIds = body.taskIds.map(String);
        const scopedKey = idempotencyKey
          ? `${request.method}:${getPathname(request)}:${idempotencyKey}`
          : null;

        const idemResult = yield* Effect.tryPromise({
          try: () =>
            cp.store.idempotency.withIdempotency(scopedKey, `task.batch.${action}`, async () => {
              const result = cp.store.inbox.batchTaskAction({
                action,
                taskIds,
                userId: typeof body.userId === "string" ? body.userId : "local-user",
                idempotencyKey: idempotencyKey ? `batch:${idempotencyKey}` : null,
                reason: typeof body.reason === "string" ? body.reason : undefined,
              });
              return {
                response: result,
                statusCode: 200,
                resourceType: "batch_task",
              };
            }),
          catch: (err) => err,
        });

        if (!idemResult.replayed) {
          for (const item of idemResult.response.items) {
            if (item.status !== "succeeded") continue;
            if (action === "cancel") {
              yield* cancelBotvisTaskSession(cp, item.taskId).pipe(Effect.ignore);
            }
            if (action === "retry") {
              yield* retryBotvisTaskSession(cp, item.taskId).pipe(Effect.ignore);
            }
            if (action === "delete") {
              cp.publishDomainEvent("task", item.taskId, "task.deleted", { taskId: item.taskId });
              continue;
            }
            const refreshed = cp.store.inbox.getTask(item.taskId);
            if (refreshed) {
              cp.publishDomainEvent("task", item.taskId, "task.updated", { task: refreshed });
            }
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

  defineHttpRouteContribution({
    id: "tasks.timeline",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "GET",
    path: BOTVIS_HTTP_ROUTES.taskTimeline,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");

      const outcome = yield* Effect.gen(function* () {
        const taskId = yield* Effect.try({
          try: () => requireParam(params, "taskId"),
          catch: (err) => err,
        });
        yield* reconcileBotvisTaskStatus(cp, taskId).pipe(Effect.ignore);
        const detail = yield* Effect.try({
          try: () => cp.getTaskDetail(taskId),
          catch: (err) => err,
        });
        return jsonResponse(detail);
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
    id: "conversations.ensure-thread",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.conversationEnsureThread,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");

      const outcome = yield* Effect.gen(function* () {
        const conversationId = yield* Effect.try({
          try: () => requireParam(params, "conversationId"),
          catch: (err) => err,
        });
        const conv = cp.store.inbox.listConversations().find((c) => c.id === conversationId);
        if (!conv) {
          return yield* Effect.fail(
            new NotFoundError(`Conversation "${conversationId}" not found`),
          );
        }
        const result = yield* ensureBotvisConversationThread(cp, conversationId);
        return jsonResponse(result, 200);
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
    id: "threads.context",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "GET",
    path: BOTVIS_HTTP_ROUTES.threadContext,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const projectStoreOpt = yield* Effect.serviceOption(ProjectStoreV2);
      const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
      const requestId = getHeader(request, "x-request-id");

      const outcome = yield* Effect.gen(function* () {
        const threadId = yield* Effect.try({
          try: () => requireParam(params, "threadId"),
          catch: (err) => err,
        });
        const query = getQueryParams(request);
        const projectIdHint = query.get("projectId");
        const target = yield* resolveBotvisThreadTarget(
          cp,
          threadId,
          projectIdHint,
          projectStoreOpt,
          threadsOpt,
        );

        const mode: "bot" | "project" = target.kind === "bot" ? "bot" : "project";
        const bot = target.kind === "bot" ? target.bot : null;
        const project =
          target.kind === "bot"
            ? target.project
            : target.kind === "project"
              ? target.project
              : null;
        const conversationId =
          target.kind === "bot"
            ? (target.conversation?.id ??
              (threadId.startsWith("botvis:conv:")
                ? threadId.slice("botvis:conv:".length).split(":")[0] || null
                : null))
            : null;

        if (mode === "bot" && conversationId) {
          yield* reconcileBotvisTasksForConversation(cp, conversationId).pipe(Effect.ignore);
        } else if (threadId.startsWith("botvis:task:")) {
          const rest = threadId.slice("botvis:task:".length).trim();
          const taskId = rest.includes(":") ? rest.slice(0, rest.indexOf(":")).trim() : rest;
          if (taskId) {
            yield* reconcileBotvisTaskStatus(cp, taskId).pipe(Effect.ignore);
          }
        }

        const turnEnrichments = cp.store.inbox.listThreadTurnContexts(threadId);
        let tasks = cp.store.inbox.listTasksForThread(
          threadId,
          conversationId,
          project?.id ?? null,
        );
        let anyThreadTaskReconciled = false;
        for (const task of tasks) {
          if (
            task.status === "in_progress" ||
            task.status === "queued" ||
            task.status === "failed" ||
            task.status === "cancelled"
          ) {
            const res = yield* reconcileBotvisTaskStatus(cp, task.id).pipe(
              Effect.orElseSucceed(() => ({ reconciled: false, task: null })),
            );
            if (res.reconciled) {
              anyThreadTaskReconciled = true;
            }
          }
        }
        if (anyThreadTaskReconciled) {
          tasks = cp.store.inbox.listTasksForThread(threadId, conversationId, project?.id ?? null);
        }
        const taskIds = new Set(tasks.map((t) => t.id));
        const approvals = cp.store.governance
          .listApprovals()
          .filter(
            (a) =>
              (a.taskId && taskIds.has(a.taskId)) ||
              (conversationId !== null && a.conversationId === conversationId) ||
              (mode === "project" && project !== null && a.projectId === project.id),
          );

        const memoryProposalsById = new Map<string, MemoryProposal>();
        for (const enrichment of turnEnrichments) {
          for (const pid of enrichment.memoryProposalIds ?? []) {
            const found = cp.store.governance.getMemoryProposal(pid);
            if (found) memoryProposalsById.set(found.id, found);
          }
        }
        if (mode === "bot" && bot) {
          for (const proposal of cp.store.governance.listMemoryProposals({ botId: bot.id })) {
            if (proposal.id.startsWith("history_v1_proposal_")) continue;
            if (proposal.conversationId === conversationId || proposal.conversationId === null) {
              memoryProposalsById.set(proposal.id, proposal);
            }
          }
        }
        const memoryProposals = Array.from(memoryProposalsById.values()).toSorted((a, b) =>
          b.createdAt.localeCompare(a.createdAt),
        );

        const qcById = new Map<string, QuickCommandProposal>();
        for (const prop of cp.listQuickCommandProposals({ threadId })) {
          qcById.set(prop.id, prop);
        }
        if (conversationId) {
          for (const prop of cp.listQuickCommandProposals({ conversationId })) {
            qcById.set(prop.id, prop);
          }
        }
        if (mode === "project" && project) {
          for (const prop of cp.listQuickCommandProposals({
            projectId: project.id,
            workspaceRoot: project.workspaceRoot || project.realPath,
          })) {
            if (prop.threadId === null || prop.threadId === threadId) {
              qcById.set(prop.id, prop);
            }
          }
        }
        for (const enrichment of turnEnrichments) {
          for (const pid of enrichment.quickCommandProposalIds ?? []) {
            const prop = cp.store.quickCommands.getProposal(pid);
            if (prop) qcById.set(prop.id, prop);
          }
        }
        const quickCommandProposals = Array.from(qcById.values()).toSorted((a, b) =>
          b.createdAt.localeCompare(a.createdAt),
        );

        const legacyMessages =
          mode === "bot" && conversationId
            ? cp.store.inbox.listConversationMessages(conversationId, 500)
            : [];

        const payload: ThreadBotvisContextResponse = {
          mode,
          bot,
          project,
          conversationId,
          tasks,
          approvals,
          memoryProposals,
          quickCommandProposals,
          turnEnrichments,
          legacyMessages,
        };
        return jsonResponse(payload, 200);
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
    id: "threads.dispatch-mention",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.threadDispatchMention,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");
      const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

      const outcome = yield* Effect.gen(function* () {
        const { threadId, body } = yield* Effect.try({
          try: () => {
            const tid = requireParam(params, "threadId");
            const parsed = parseJsonString<{
              targetType?: "bot" | "project";
              botId?: string;
              projectIds?: string[];
              projectId?: string;
              title?: string;
              prompt?: string;
              executionMode?: BotProjectExecutionMode;
              requireConfirmation?: boolean;
              conversationId?: string;
            }>(rawBody);
            if (typeof parsed.prompt !== "string" || !parsed.prompt.trim()) {
              throw new ValidationError("Field 'prompt' is required");
            }
            return { threadId: tid, body: parsed };
          },
          catch: (err) => err,
        });

        const projectIds = Array.isArray(body.projectIds)
          ? body.projectIds.filter(
              (item): item is string => typeof item === "string" && item.trim().length > 0,
            )
          : typeof body.projectId === "string" && body.projectId.trim()
            ? [body.projectId.trim()]
            : [];

        if (
          body.targetType === "bot" ||
          (typeof body.botId === "string" && body.botId.trim() && projectIds.length === 0)
        ) {
          const result = yield* dispatchBotvisBotTask(
            cp,
            {
              botId: body.botId?.trim() ?? "",
              prompt: body.prompt!.trim(),
              title: typeof body.title === "string" ? body.title : undefined,
              ...(projectIds.length > 0 ? { projectIds } : {}),
              conversationId:
                typeof body.conversationId === "string" ? body.conversationId : undefined,
            },
            threadId,
          ).pipe(Effect.mapError((err) => new ValidationError(err.message)));
          return jsonResponse({ kind: "bot", ...result }, 201);
        }

        if (projectIds.length === 0) {
          return yield* Effect.fail(
            new ValidationError("Provide 'botId' or at least one projectId in 'projectIds'"),
          );
        }

        const result = yield* dispatchBotvisProjectTask(
          cp,
          {
            title:
              typeof body.title === "string" && body.title.trim()
                ? body.title.trim()
                : body.prompt!.trim().slice(0, 80),
            prompt: body.prompt!.trim(),
            projectIds,
            executionMode:
              body.executionMode === "single_session" || body.executionMode === "per_project"
                ? body.executionMode
                : undefined,
            requireConfirmation: body.requireConfirmation === true,
            botId: typeof body.botId === "string" ? body.botId : undefined,
          },
          threadId,
        ).pipe(Effect.mapError((err) => new ValidationError(err.message)));

        return jsonResponse({ kind: "project", ...result }, 201);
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
    id: "threads.project-action",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.threadProjectAction,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const projectStoreOpt = yield* Effect.serviceOption(ProjectStoreV2);
      const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
      const requestId = getHeader(request, "x-request-id");
      const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

      const outcome = yield* Effect.gen(function* () {
        const { threadId, messageId, decision, projectIds, executionMode } = yield* Effect.try({
          try: () => {
            const tid = requireParam(params, "threadId");
            const body = parseJsonString<{
              messageId?: string;
              decision?: "confirm" | "cancel";
              projectIds?: string[];
              executionMode?: BotProjectExecutionMode;
            }>(rawBody);
            if (typeof body.messageId !== "string" || !body.messageId.trim()) {
              throw new ValidationError("Field 'messageId' is required");
            }
            const resolvedDecision: "confirm" | "cancel" =
              body.decision === "cancel" ? "cancel" : "confirm";
            const resolvedExecutionMode: BotProjectExecutionMode | undefined =
              body.executionMode === "single_session" || body.executionMode === "per_project"
                ? body.executionMode
                : undefined;
            return {
              threadId: tid,
              messageId: body.messageId.trim(),
              decision: resolvedDecision,
              projectIds: Array.isArray(body.projectIds) ? body.projectIds : undefined,
              executionMode: resolvedExecutionMode,
            };
          },
          catch: (err) => err,
        });

        const target = yield* resolveBotvisThreadTarget(
          cp,
          threadId,
          undefined,
          projectStoreOpt,
          threadsOpt,
        );
        const convId =
          target.kind === "bot"
            ? (target.conversation?.id ??
              (threadId.startsWith("botvis:conv:")
                ? threadId.slice("botvis:conv:".length).split(":")[0] || null
                : null))
            : null;
        const convMsg = convId ? cp.store.inbox.getConversationMessage(messageId) : null;
        if (
          convId &&
          convMsg &&
          convMsg.conversationId === convId &&
          convMsg.metadata?.projectAction &&
          typeof convMsg.metadata.projectAction === "object"
        ) {
          const result = yield* Effect.try({
            try: () =>
              cp.resolveProjectAction(convId, messageId, {
                decision,
                projectIds,
                executionMode,
              }),
            catch: (err) => err,
          });
          if (result.task) {
            patchTaskMetadata(cp, result.task.id, { sourceThreadId: threadId });
          }
          for (const child of result.childTasks) {
            patchTaskMetadata(cp, child.id, { sourceThreadId: threadId });
          }
          const hostChatAvailable = yield* hasHostChatRuntime;
          if (decision === "confirm" && hostChatAvailable && result.dispatchTargets.length > 0) {
            for (const targetItem of result.dispatchTargets) {
              const bot = targetItem.task.assignedBotId
                ? cp.store.getBot(targetItem.task.assignedBotId)
                : null;
              yield* launchBotvisTaskSession({
                cp,
                task: targetItem.task,
                bot,
                targetProjects: targetItem.projects,
                targetConversationId: targetItem.targetConversationId,
              });
            }
          }
          const dispatchedIds = [
            ...(result.task ? [result.task.id] : []),
            ...result.childTasks.map((c) => c.id),
          ];
          const updatedAction = result.message.metadata?.projectAction as
            | typeof convMsg.metadata.projectAction
            | undefined;
          const enrichment = cp.store.inbox.upsertThreadTurnContext({
            threadId,
            messageId,
            botId: target.kind === "bot" ? (target.bot?.id ?? null) : null,
            projectId: target.kind === "bot" ? (target.project?.id ?? null) : null,
            patch: {
              ...(updatedAction ? { projectAction: updatedAction as never } : {}),
              ...(dispatchedIds.length > 0 ? { dispatchedTaskIds: dispatchedIds } : {}),
            },
          });
          cp.publishDomainEvent("thread", threadId, "thread.context_updated", {
            threadId,
            messageId,
            conversationId: convId,
          });

          const refreshedTask = result.task
            ? (cp.store.inbox.getTask(result.task.id) ?? result.task)
            : null;
          const refreshedChildren = result.childTasks.map(
            (child) => cp.store.inbox.getTask(child.id) ?? child,
          );
          return jsonResponse(
            {
              message: result.message,
              enrichment,
              task: refreshedTask,
              childTasks: refreshedChildren,
              targetConversation: result.targetConversation,
            },
            200,
          );
        }

        // Proposal persisted in botvis_thread_turn_context (Project View or host-message Bot thread)
        const existingEnrichment = cp.store.inbox
          .listThreadTurnContexts(threadId)
          .find((e) => e.messageId === messageId);
        if (!existingEnrichment || !existingEnrichment.projectAction) {
          return yield* Effect.fail(
            new NotFoundError(
              `Pending project action for message "${messageId}" on thread "${threadId}" not found`,
            ),
          );
        }

        const proposal = existingEnrichment.projectAction;
        if (decision === "cancel") {
          const updated = cp.store.inbox.upsertThreadTurnContext({
            threadId,
            messageId,
            botId: existingEnrichment.botId,
            projectId: existingEnrichment.projectId,
            patch: {
              projectAction: {
                ...proposal,
                status: "cancelled",
              },
            },
          });
          cp.publishDomainEvent("thread", threadId, "thread.context_updated", {
            threadId,
            messageId,
            projectId: existingEnrichment.projectId,
          });
          return jsonResponse(
            {
              enrichment: updated,
              task: null,
              childTasks: [],
              targetConversation: null,
            },
            200,
          );
        }

        const requestedIds = Array.from(
          new Set(
            (projectIds ?? proposal.suggestedProjectIds).map((pid) => pid.trim()).filter(Boolean),
          ),
        );
        const allProjects = cp.store.listProjects();
        const selectedProjects = requestedIds.filter((pid) =>
          allProjects.some((p) => p.id === pid && p.status === "active"),
        );
        if (selectedProjects.length === 0) {
          return yield* Effect.fail(
            new ValidationError("At least one valid active project must be selected"),
          );
        }

        const effectiveMode: BotProjectExecutionMode =
          selectedProjects.length <= 1
            ? "single_session"
            : (executionMode ?? proposal.executionMode ?? "per_project");

        const dispatched = yield* dispatchBotvisProjectTask(
          cp,
          {
            title: proposal.title,
            prompt: proposal.taskPrompt,
            projectIds: selectedProjects,
            executionMode: effectiveMode,
            requireConfirmation: false,
            botId: existingEnrichment.botId ?? undefined,
          },
          threadId,
        ).pipe(Effect.mapError((err) => new ValidationError(err.message)));

        if (dispatched.awaitingConfirmation) {
          return yield* Effect.fail(new ValidationError("Unexpected confirmation state"));
        }

        const dispatchedIds = [dispatched.taskId, ...dispatched.childTaskIds];
        const updatedEnrichment = cp.store.inbox.upsertThreadTurnContext({
          threadId,
          messageId,
          botId: existingEnrichment.botId,
          projectId: existingEnrichment.projectId,
          patch: {
            projectAction: {
              ...proposal,
              executionMode: effectiveMode,
              status: "confirmed",
              confirmedProjectIds: selectedProjects,
              createdTaskId: dispatched.taskId,
            },
            dispatchedTaskIds: dispatchedIds,
          },
        });
        cp.publishDomainEvent("thread", threadId, "thread.context_updated", {
          threadId,
          messageId,
          projectId: existingEnrichment.projectId,
        });

        const refreshedTask: Task | null = cp.store.inbox.getTask(dispatched.taskId);
        const refreshedChildren: Task[] = dispatched.childTaskIds
          .map((id) => cp.store.inbox.getTask(id))
          .filter((t): t is Task => Boolean(t));

        return jsonResponse(
          {
            enrichment: updatedEnrichment,
            task: refreshedTask,
            childTasks: refreshedChildren,
            targetConversation: null,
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
];
