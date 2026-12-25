import {
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_ROUTES,
  type ProactiveAssistantConfigPatch,
  type ProactiveCategory,
  type ProactiveFeedbackAction,
  type ProactiveOpenLoopCreateInput,
  type ProactiveOpenLoopKind,
  type ProactiveOpenLoopStatus,
  type ProactiveOpenLoopUpdatePatch,
  type ProactiveSuggestionStatus,
  type RunProactiveAnalysisInput,
} from "@botvis/contracts";
import { DEFAULT_PROACTIVE_BOT_ID, getLocalDayBounds, sha256Hex } from "@botvis/execution";
import * as Effect from "effect/Effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import { NotFoundError, ValidationError, mapErrorToHttp } from "./errors.ts";
import {
  defineBotvisRoute,
  getHeader,
  getQueryParams,
  jsonResponse,
  parseJsonString,
} from "./httpHelpers.ts";
import { resolveProactiveSuggestion, runProactiveAnalysisPass } from "./proactiveAssistant.ts";
import { BotvisControlPlaneService } from "./runtime.ts";

export const BOTVIS_PROACTIVE_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  defineBotvisRoute(
    "proactive.snapshot",
    "GET",
    BOTVIS_HTTP_ROUTES.proactiveSnapshot,
    ({ cp, query }) => {
      const botId = query.get("botId")?.trim() || DEFAULT_PROACTIVE_BOT_ID;
      const config = cp.store.proactive.getConfig(botId);
      const snapshot = cp.store.proactive.getSnapshot(
        botId,
        getLocalDayBounds(cp.nowDate(), config.quietHours.timezone),
      );
      return jsonResponse(snapshot, 200);
    },
  ),

  defineBotvisRoute(
    "proactive.config.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.proactiveConfig,
    (ctx) => {
      const body = ctx.readBody<
        Record<string, unknown>
      >() as unknown as ProactiveAssistantConfigPatch & {
        readonly botId?: string;
        readonly resetFeedbackCategory?: ProactiveCategory | "all";
      };
      const botId =
        body.botId?.trim() || ctx.query.get("botId")?.trim() || DEFAULT_PROACTIVE_BOT_ID;
      const config = ctx.cp.store.proactive.updateConfig(botId, body);
      if (body.resetFeedbackCategory) {
        ctx.cp.store.proactive.resetFeedbackStats(
          botId,
          body.resetFeedbackCategory === "all" ? undefined : body.resetFeedbackCategory,
        );
      }
      ctx.cp.publishDomainEvent("proactive", botId, "proactive.config_updated", {
        botId,
        config,
      });
      const snapshot = ctx.cp.store.proactive.getSnapshot(
        botId,
        getLocalDayBounds(ctx.cp.nowDate(), config.quietHours.timezone),
      );
      return jsonResponse({ config, snapshot }, 200);
    },
  ),

  defineBotvisRoute(
    "proactive.open-loops.list",
    "GET",
    BOTVIS_HTTP_ROUTES.proactiveOpenLoops,
    ({ cp, query }) => {
      const botId = query.get("botId")?.trim() || DEFAULT_PROACTIVE_BOT_ID;
      const kind = query.get("kind")?.trim() as ProactiveOpenLoopKind | undefined;
      const category = query.get("category")?.trim() as ProactiveCategory | undefined;
      const statusParam = query.get("status")?.trim();
      const status = statusParam
        ? (statusParam
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean) as ProactiveOpenLoopStatus[])
        : undefined;
      const projectId = query.get("projectId")?.trim() || undefined;
      const q = query.get("q")?.trim() || undefined;
      const limitRaw = Number(query.get("limit") ?? 100);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 100;
      const items = cp.store.proactive.listOpenLoops({
        botId,
        ...(kind ? { kind } : {}),
        ...(category ? { category } : {}),
        ...(status && status.length > 0 ? { status } : {}),
        ...(projectId ? { projectId } : {}),
        ...(q ? { q } : {}),
        limit,
      });
      return jsonResponse({ items }, 200);
    },
  ),

  defineBotvisRoute(
    "proactive.open-loops.create",
    "POST",
    BOTVIS_HTTP_ROUTES.proactiveOpenLoops,
    (ctx) => {
      const body = ctx.readBody<
        Record<string, unknown>
      >() as unknown as ProactiveOpenLoopCreateInput;
      if (typeof body.title !== "string" || !body.title.trim()) {
        throw new ValidationError("Field 'title' is required");
      }
      const botId = body.botId?.trim() || DEFAULT_PROACTIVE_BOT_ID;
      const dedupeKey =
        body.dedupeKey?.trim() ||
        `manual:${sha256Hex(`${body.kind ?? "open_loop"}|${body.title.trim().toLowerCase()}`).slice(0, 18)}`;
      const item = ctx.cp.store.proactive.upsertOpenLoop({
        ...body,
        botId,
        dedupeKey,
      });
      ctx.cp.publishDomainEvent("proactive", item.id, "proactive.loop_updated", {
        botId,
        loopId: item.id,
        status: item.status,
      });
      return jsonResponse({ item }, 201);
    },
  ),

  defineBotvisRoute(
    "proactive.open-loops.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.proactiveOpenLoopById,
    (ctx) => {
      const loopId = ctx.params.loopId;
      if (!loopId) throw new ValidationError("Missing loopId");
      const body = ctx.readBody<
        Record<string, unknown>
      >() as unknown as ProactiveOpenLoopUpdatePatch;
      const item = ctx.cp.store.proactive.updateOpenLoop(loopId, body);
      if (!item) {
        throw new NotFoundError(`Open loop "${loopId}" not found`);
      }
      ctx.cp.publishDomainEvent("proactive", item.id, "proactive.loop_updated", {
        botId: item.botId,
        loopId: item.id,
        status: item.status,
      });
      return jsonResponse({ item }, 200);
    },
  ),

  defineBotvisRoute(
    "proactive.open-loops.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.proactiveOpenLoopById,
    ({ cp, params }) => {
      const loopId = params.loopId;
      if (!loopId) throw new ValidationError("Missing loopId");
      const existing = cp.store.proactive.getOpenLoop(loopId);
      if (!existing) {
        throw new NotFoundError(`Open loop "${loopId}" not found`);
      }
      cp.store.proactive.deleteOpenLoop(loopId);
      cp.publishDomainEvent("proactive", loopId, "proactive.loop_deleted", {
        botId: existing.botId,
        loopId,
      });
      return jsonResponse({ ok: true, id: loopId }, 200);
    },
  ),

  defineBotvisRoute(
    "proactive.suggestions.list",
    "GET",
    BOTVIS_HTTP_ROUTES.proactiveSuggestions,
    ({ cp, query }) => {
      const botId = query.get("botId")?.trim() || DEFAULT_PROACTIVE_BOT_ID;
      const category = query.get("category")?.trim() as ProactiveCategory | undefined;
      const conversationId = query.get("conversationId")?.trim() || undefined;
      const statusParam = query.get("status")?.trim();
      const status = statusParam
        ? (statusParam
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean) as ProactiveSuggestionStatus[])
        : undefined;
      const limitRaw = Number(query.get("limit") ?? 50);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 50;
      const items = cp.store.proactive.listSuggestions({
        botId,
        ...(category ? { category } : {}),
        ...(conversationId ? { conversationId } : {}),
        ...(status && status.length > 0 ? { status } : {}),
        limit,
      });
      return jsonResponse({ items }, 200);
    },
  ),

  defineBotvisRoute(
    "proactive.suggestions.resolve",
    "POST",
    BOTVIS_HTTP_ROUTES.proactiveSuggestionResolve,
    (ctx) => {
      const suggestionId = ctx.params.suggestionId;
      if (!suggestionId) throw new ValidationError("Missing suggestionId");
      const body = ctx.readBody<{
        readonly action?: ProactiveFeedbackAction;
        readonly snoozedUntil?: string | null;
        readonly note?: string | null;
      }>();
      if (!body.action) throw new ValidationError("Field 'action' is required");
      const result = resolveProactiveSuggestion(ctx.cp, suggestionId, {
        action: body.action,
        snoozedUntil: body.snoozedUntil ?? null,
        note: body.note ?? null,
      });
      return jsonResponse(result, 200);
    },
  ),

  defineHttpRouteContribution({
    id: "proactive.analyze",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.proactiveAnalyze,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const requestId = getHeader(request, "x-request-id");
      const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
      const response = yield* Effect.gen(function* () {
        const body = rawBody.trim()
          ? (parseJsonString<Record<string, unknown>>(
              rawBody,
            ) as unknown as RunProactiveAnalysisInput)
          : {};
        const query = getQueryParams(request);
        const result = yield* runProactiveAnalysisPass(cp, {
          botId: body.botId?.trim() || query.get("botId")?.trim() || DEFAULT_PROACTIVE_BOT_ID,
          passKind: body.passKind ?? "manual",
          forceDeliver: body.forceDeliver ?? true,
          deep: body.deep ?? false,
          locale: body.locale,
        });
        return jsonResponse(result, 200);
      }).pipe(
        Effect.catchDefect((err) => {
          const mapped = mapErrorToHttp(err);
          return Effect.succeed(
            jsonResponse({ error: mapped.error, code: mapped.code }, mapped.status),
          );
        }),
      );
      return requestId
        ? HttpServerResponse.setHeader(response, "x-request-id", requestId)
        : response;
    }) as unknown as HttpRouteContribution["handler"],
  }),

  defineBotvisRoute("proactive.clear", "POST", BOTVIS_HTTP_ROUTES.proactiveClear, (ctx) => {
    const body = ctx.readBody<{
      readonly botId?: string;
      readonly keepConfig?: boolean;
      readonly keepLongTermGoals?: boolean;
    }>();
    const botId = body.botId?.trim() || ctx.query.get("botId")?.trim() || DEFAULT_PROACTIVE_BOT_ID;
    const cleared = ctx.cp.store.proactive.clearHistory(botId, {
      keepConfig: body.keepConfig,
      keepLongTermGoals: body.keepLongTermGoals,
    });
    const config = ctx.cp.store.proactive.getConfig(botId);
    ctx.cp.publishDomainEvent("proactive", botId, "proactive.cleared", { botId, ...cleared });
    return jsonResponse(
      {
        ...cleared,
        snapshot: ctx.cp.store.proactive.getSnapshot(
          botId,
          getLocalDayBounds(ctx.cp.nowDate(), config.quietHours.timezone),
        ),
      },
      200,
    );
  }),
];
