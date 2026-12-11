import {
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_BASE_PATH,
  BOTVIS_HTTP_ROUTES,
  type ConversationScope,
  type DynamicExecutorSpec,
  type ScheduleConcurrencyPolicy,
  type ScheduleMisfirePolicy,
  type ScheduleProjectScopeMode,
} from "@botvis/contracts";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import {
  ensureScheduleOccurrenceSession,
  launchBotvisScheduleOccurrence,
  reconcileScheduleOccurrencesForHost,
  refineScheduleWithAi,
  stopAllActiveBotvisScheduleRuns,
} from "./chatBridge.ts";
import { mapErrorToHttp, NotFoundError, ValidationError } from "./errors.ts";
import {
  defineBotvisRoute,
  getHeader,
  jsonResponse,
  parseJsonString,
  requireParam,
  runWithIdempotency,
} from "./httpHelpers.ts";
import { normalizeProviderId } from "./routes-accounts.ts";
import { BotvisControlPlaneService } from "./runtime.ts";
import type { ScheduleAiRefineDraft, ScheduleAiRefineTurn } from "./scheduleAiRefine.ts";

export const BOTVIS_RUN_SCHEDULE_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  defineBotvisRoute(
    "tasks.runs.start",
    "POST",
    `${BOTVIS_HTTP_BASE_PATH}/tasks/:taskId/runs`,
    async (ctx) => {
      const taskId = requireParam(ctx.params, "taskId");
      const task = ctx.cp.store.inbox.getTask(taskId);
      if (!task) throw new NotFoundError(`Task "${taskId}" not found`);
      const body = ctx.readBody<{
        provider?: string;
        preferredAccountId?: string;
        model?: string;
        goal?: string;
        worktreeId?: string;
      }>();
      return runWithIdempotency(ctx, "task.run_start", async () => {
        const project = task.primaryProjectId
          ? ctx.cp.store.getProject(task.primaryProjectId)
          : null;
        const started = await ctx.cp.orchestrator.startRun({
          requestId: ctx.idempotencyKey ?? undefined,
          taskId,
          conversationId: task.sourceConversationId,
          projectId: task.primaryProjectId,
          workspacePath: project?.realPath ?? null,
          worktreeId: body.worktreeId,
          provider: body.provider ? normalizeProviderId(body.provider) : undefined,
          preferredAccountId: body.preferredAccountId,
          model: body.model,
          goal: body.goal ?? task.title,
        });
        return { body: started, status: 201, resourceType: "run", resourceId: started.run.id };
      });
    },
  ),

  defineBotvisRoute(
    "tasks.handoffs.list",
    "GET",
    BOTVIS_HTTP_ROUTES.taskHandoffs,
    ({ cp, params }) => {
      const taskId = requireParam(params, "taskId");
      if (!cp.store.inbox.getTask(taskId)) throw new NotFoundError(`Task "${taskId}" not found`);
      return jsonResponse({ handoffs: cp.orchestrator.listTaskHandoffs(taskId) });
    },
  ),

  defineBotvisRoute(
    "tasks.handoffs.create",
    "POST",
    BOTVIS_HTTP_ROUTES.taskHandoffs,
    async (ctx) => {
      const taskId = requireParam(ctx.params, "taskId");
      const body = ctx.readBody<{
        sourceRunId?: string | null;
        targetProvider?: string;
        targetAccountId?: string | null;
        targetModel?: string | null;
        reason?: string;
        goal?: string;
        nextActions?: string[];
        permissionMode?: string;
      }>();
      return runWithIdempotency(ctx, "task.handoff", async () => {
        const result = await ctx.cp.createTaskHandoff(taskId, {
          ...body,
          handoffRequestId: ctx.idempotencyKey ?? undefined,
        });
        return {
          body: result,
          status: 201,
          resourceType: "handoff",
          resourceId: result.handoff.id,
        };
      });
    },
  ),

  defineBotvisRoute("runs.pause", "POST", BOTVIS_HTTP_ROUTES.runPause, async (ctx) => {
    const runId = requireParam(ctx.params, "runId");
    return runWithIdempotency(ctx, "run.pause", async () => {
      const run = await ctx.cp.orchestrator.pauseRun(runId);
      return { body: { run }, status: 200, resourceType: "run", resourceId: runId };
    });
  }),

  defineBotvisRoute("runs.resume", "POST", BOTVIS_HTTP_ROUTES.runResume, async (ctx) => {
    const runId = requireParam(ctx.params, "runId");
    const body = ctx.readBody<{ prompt?: string }>();
    return runWithIdempotency(ctx, "run.resume", async () => {
      const run = await ctx.cp.orchestrator.resumeRun(
        runId,
        typeof body.prompt === "string" ? body.prompt : undefined,
      );
      return { body: { run }, status: 200, resourceType: "run", resourceId: runId };
    });
  }),

  defineBotvisRoute("runs.cancel", "POST", BOTVIS_HTTP_ROUTES.runCancel, async (ctx) => {
    const runId = requireParam(ctx.params, "runId");
    const body = ctx.readBody<{ reason?: string }>();
    return runWithIdempotency(ctx, "run.cancel", async () => {
      const run = await ctx.cp.orchestrator.cancelRun(
        runId,
        typeof body.reason === "string" ? body.reason : undefined,
      );
      return { body: { run }, status: 200, resourceType: "run", resourceId: runId };
    });
  }),

  defineBotvisRoute("schedules.list", "GET", BOTVIS_HTTP_ROUTES.schedules, ({ cp, query }) =>
    jsonResponse({ schedules: cp.store.schedules.listSchedules(query.get("botId") || undefined) }),
  ),

  defineBotvisRoute(
    "bots.schedules.list",
    "GET",
    BOTVIS_HTTP_ROUTES.botSchedules,
    ({ cp, params }) => {
      const botId = requireParam(params, "botId");
      if (!cp.store.getBot(botId)) throw new NotFoundError(`Bot "${botId}" not found`);
      return jsonResponse({ schedules: cp.store.schedules.listSchedules(botId) });
    },
  ),

  defineBotvisRoute(
    "bots.schedules.create",
    "POST",
    BOTVIS_HTTP_ROUTES.botSchedules,
    async (ctx) => {
      const botId = requireParam(ctx.params, "botId");
      if (!ctx.cp.store.getBot(botId)) throw new NotFoundError(`Bot "${botId}" not found`);
      const body = ctx.readBody<{
        name?: string;
        promptTemplate?: string;
        cron?: string;
        timezone?: string;
        targetScope?: ConversationScope;
        projectScopeMode?: ScheduleProjectScopeMode;
        filterTags?: string[];
        targetProjectIds?: string[];
        inheritBotMemory?: boolean;
        inheritBotSkills?: boolean;
        executorOverride?: DynamicExecutorSpec | null;
        reportConversationId?: string | null;
        concurrencyPolicy?: ScheduleConcurrencyPolicy;
        misfirePolicy?: ScheduleMisfirePolicy;
        maxActiveOccurrences?: number;
        enabled?: boolean;
      }>();
      if (!body.name?.trim() || !body.promptTemplate?.trim() || !body.cron?.trim()) {
        throw new ValidationError("Fields 'name', 'promptTemplate', and 'cron' are required");
      }
      const name = body.name;
      const promptTemplate = body.promptTemplate;
      const cron = body.cron;
      return runWithIdempotency(ctx, "bot.schedule.create", async () => {
        const schedule = ctx.cp.store.schedules.createSchedule({
          name,
          promptTemplate,
          cron,
          timezone: body.timezone,
          botId,
          targetScope: body.targetScope,
          projectScopeMode: body.projectScopeMode,
          filterTags: Array.isArray(body.filterTags) ? body.filterTags.map(String) : undefined,
          targetProjectIds: Array.isArray(body.targetProjectIds)
            ? body.targetProjectIds.map(String)
            : undefined,
          inheritBotMemory: body.inheritBotMemory,
          inheritBotSkills: body.inheritBotSkills,
          executorOverride: body.executorOverride ?? null,
          reportConversationId: body.reportConversationId ?? null,
          concurrencyPolicy: body.concurrencyPolicy,
          misfirePolicy: body.misfirePolicy,
          maxActiveOccurrences: body.maxActiveOccurrences,
          enabled: body.enabled,
        });
        return {
          body: { schedule },
          status: 201,
          resourceType: "schedule",
          resourceId: schedule.id,
        };
      });
    },
  ),

  defineBotvisRoute("schedules.create", "POST", BOTVIS_HTTP_ROUTES.schedules, async (ctx) => {
    const body = ctx.readBody<{
      name?: string;
      promptTemplate?: string;
      cron?: string;
      timezone?: string;
      botId?: string;
      targetScope?: ConversationScope;
      projectScopeMode?: ScheduleProjectScopeMode;
      filterTags?: string[];
      targetProjectIds?: string[];
      inheritBotMemory?: boolean;
      inheritBotSkills?: boolean;
      executorOverride?: DynamicExecutorSpec | null;
      reportConversationId?: string | null;
      concurrencyPolicy?: ScheduleConcurrencyPolicy;
      misfirePolicy?: ScheduleMisfirePolicy;
      maxActiveOccurrences?: number;
      enabled?: boolean;
    }>();
    if (
      !body.name?.trim() ||
      !body.promptTemplate?.trim() ||
      !body.cron?.trim() ||
      !body.botId?.trim()
    ) {
      throw new ValidationError(
        "Fields 'name', 'promptTemplate', 'cron', and 'botId' are required",
      );
    }
    const name = body.name;
    const promptTemplate = body.promptTemplate;
    const cron = body.cron;
    const botId = body.botId;
    return runWithIdempotency(ctx, "schedule.create", async () => {
      const schedule = ctx.cp.store.schedules.createSchedule({
        name,
        promptTemplate,
        cron,
        timezone: body.timezone,
        botId,
        targetScope: body.targetScope,
        projectScopeMode: body.projectScopeMode,
        filterTags: Array.isArray(body.filterTags) ? body.filterTags.map(String) : undefined,
        targetProjectIds: Array.isArray(body.targetProjectIds)
          ? body.targetProjectIds.map(String)
          : undefined,
        inheritBotMemory: body.inheritBotMemory,
        inheritBotSkills: body.inheritBotSkills,
        executorOverride: body.executorOverride ?? null,
        reportConversationId: body.reportConversationId ?? null,
        concurrencyPolicy: body.concurrencyPolicy,
        misfirePolicy: body.misfirePolicy,
        maxActiveOccurrences: body.maxActiveOccurrences,
        enabled: body.enabled,
      });
      return { body: { schedule }, status: 201, resourceType: "schedule", resourceId: schedule.id };
    });
  }),

  defineBotvisRoute("schedules.update", "PATCH", BOTVIS_HTTP_ROUTES.scheduleById, async (ctx) => {
    const scheduleId = requireParam(ctx.params, "scheduleId");
    const body = ctx.readBody<Record<string, unknown>>();
    return runWithIdempotency(ctx, "schedule.update", async () => {
      const schedule = ctx.cp.store.schedules.updateSchedule(scheduleId, body);
      return {
        body: { schedule },
        status: 200,
        resourceType: "schedule",
        resourceId: scheduleId,
      };
    });
  }),

  defineBotvisRoute("schedules.delete", "DELETE", BOTVIS_HTTP_ROUTES.scheduleById, async (ctx) => {
    const scheduleId = requireParam(ctx.params, "scheduleId");
    return runWithIdempotency(ctx, "schedule.delete", async () => {
      const deleted = ctx.cp.store.schedules.deleteSchedule(scheduleId);
      if (!deleted) throw new NotFoundError(`Schedule "${scheduleId}" not found`);
      return {
        body: { ok: true, deletedId: scheduleId },
        status: 200,
        resourceType: "schedule",
        resourceId: scheduleId,
      };
    });
  }),

  defineHttpRouteContribution({
    id: "schedules.trigger",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.scheduleTrigger,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");
      const idempotencyKey = getHeader(request, "x-idempotency-key");
      const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

      const outcome = yield* Effect.gen(function* () {
        const scheduleId = requireParam(params, "scheduleId");
        const schedule = cp.store.schedules.getSchedule(scheduleId);
        if (!schedule) {
          return yield* Effect.fail(new NotFoundError(`Schedule "${scheduleId}" not found`));
        }
        const body = rawBody.trim()
          ? parseJsonString<{
              scheduledAt?: string;
              dedupeKey?: string;
              occurrenceId?: string;
              conversationId?: string;
            }>(rawBody)
          : {};

        // Clear any stale/orphaned active occurrences that no longer have a live execution.
        yield* reconcileScheduleOccurrencesForHost(cp, scheduleId).pipe(Effect.ignore);

        const retryOccurrenceId =
          typeof body.occurrenceId === "string" && body.occurrenceId.trim().length > 0
            ? body.occurrenceId.trim()
            : undefined;
        const targetConversationId =
          typeof body.conversationId === "string" && body.conversationId.trim().length > 0
            ? body.conversationId.trim()
            : undefined;

        const execTrigger = () =>
          cp.store.schedules.triggerSchedule(scheduleId, {
            scheduledAt: typeof body.scheduledAt === "string" ? body.scheduledAt : undefined,
            dedupeKey: typeof body.dedupeKey === "string" ? body.dedupeKey : undefined,
            occurrenceId: retryOccurrenceId,
            manual: true,
          });

        const scopedIdempotencyKey = idempotencyKey
          ? `POST:${BOTVIS_HTTP_ROUTES.scheduleTrigger}:${scheduleId}:${idempotencyKey}`
          : null;

        let freshResult: ReturnType<typeof execTrigger> | null = null;
        const idempotent = yield* Effect.promise(() =>
          cp.store.idempotency.withIdempotency<Record<string, unknown>>(
            scopedIdempotencyKey,
            "schedule.trigger",
            async () => {
              const r = execTrigger();
              freshResult = r;
              return {
                response: {
                  occurrence: r.occurrence,
                  task: r.rootTask,
                  rootTask: r.rootTask,
                  childTasks: r.childTasks,
                  resolvedProjectIds: r.occurrence.resolvedProjectIds ?? [],
                  contextSummary: r.occurrence.contextSummary ?? null,
                  deduplicated: r.deduplicated,
                  skipped: r.skipped,
                },
                statusCode: 200,
                resourceType: "schedule_occurrence",
                resourceId: r.occurrence.id,
              };
            },
          ),
        );

        if (idempotent.replayed || !freshResult) {
          return jsonResponse(
            idempotent.response,
            idempotent.statusCode,
            idempotent.replayed ? { "x-idempotent-replayed": "true" } : {},
          );
        }

        const result: ReturnType<typeof execTrigger> = freshResult;
        let launched = false;
        if (!result.skipped && !result.deduplicated && result.rootTask) {
          launched = yield* launchBotvisScheduleOccurrence({
            cp,
            schedule,
            occurrence: result.occurrence,
            rootTask: result.rootTask,
            childTasks: result.childTasks,
            conversationId: targetConversationId,
          }).pipe(Effect.orElseSucceed(() => false));
        }

        const latestRootTask = result.rootTask
          ? (cp.store.inbox.getTask(result.rootTask.id) ?? result.rootTask)
          : null;
        const latestOccurrence =
          cp.store.schedules
            .listScheduleOccurrences(scheduleId, 20)
            .find((occ) => occ.id === result.occurrence.id) ?? result.occurrence;

        cp.publishDomainEvent("schedule", scheduleId, "schedule.triggered", {
          occurrenceId: latestOccurrence.id,
          rootTaskId: latestRootTask?.id ?? null,
          resolvedProjectIds: latestOccurrence.resolvedProjectIds ?? [],
          childCount: result.childTasks.length,
          launched,
        });

        return jsonResponse(
          {
            occurrence: latestOccurrence,
            task: latestRootTask,
            rootTask: latestRootTask,
            childTasks: result.childTasks,
            resolvedProjectIds: latestOccurrence.resolvedProjectIds ?? [],
            contextSummary: latestOccurrence.contextSummary ?? null,
            deduplicated: result.deduplicated,
            skipped: result.skipped,
            launched,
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
    "schedules.occurrences.all",
    "GET",
    BOTVIS_HTTP_ROUTES.scheduleOccurrencesAll,
    ({ cp, query }) => {
      const scheduleId = query.get("scheduleId")?.trim() || undefined;
      const botId = query.get("botId")?.trim() || undefined;
      const rawLimit = Number(query.get("limit") ?? 300);
      const limit = Number.isFinite(rawLimit)
        ? Math.min(Math.max(Math.trunc(rawLimit), 1), 1000)
        : 300;
      cp.store.schedules.reconcileActiveOccurrences(scheduleId);
      const all = cp.store.schedules.listScheduleOccurrences(scheduleId, limit);
      const occurrences = botId ? all.filter((occ) => occ.botId === botId) : all;
      return jsonResponse({ occurrences });
    },
  ),

  defineBotvisRoute(
    "schedules.occurrence.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.scheduleOccurrenceById,
    ({ cp, params }) => {
      const occurrenceId = requireParam(params, "occurrenceId");
      const existing = cp.store.schedules.getScheduleOccurrence(occurrenceId);
      if (!existing) {
        throw new NotFoundError(`Schedule occurrence "${occurrenceId}" not found`);
      }
      const deleted = cp.store.schedules.deleteScheduleOccurrence(occurrenceId);
      if (!deleted) {
        throw new NotFoundError(`Schedule occurrence "${occurrenceId}" not found`);
      }
      cp.publishDomainEvent("schedule", existing.scheduleId, "schedule.occurrence_deleted", {
        occurrenceId,
        scheduleId: existing.scheduleId,
        botId: existing.botId ?? null,
      });
      return jsonResponse({ deleted: true, occurrenceId, scheduleId: existing.scheduleId });
    },
  ),

  defineHttpRouteContribution({
    id: "schedules.occurrence.session",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.scheduleOccurrenceSession,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");

      const outcome = yield* Effect.gen(function* () {
        const occurrenceId = requireParam(params, "occurrenceId");
        const ensured = yield* ensureScheduleOccurrenceSession(cp, occurrenceId);
        if (!ensured) {
          return yield* Effect.fail(
            new NotFoundError(`Schedule occurrence "${occurrenceId}" not found`),
          );
        }
        return jsonResponse(ensured, 200);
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
    "schedules.occurrences",
    "GET",
    BOTVIS_HTTP_ROUTES.scheduleOccurrences,
    ({ cp, params }) => {
      const scheduleId = requireParam(params, "scheduleId");
      if (!cp.store.schedules.getSchedule(scheduleId)) {
        throw new NotFoundError(`Schedule "${scheduleId}" not found`);
      }
      cp.store.schedules.reconcileActiveOccurrences(scheduleId);
      return jsonResponse({
        occurrences: cp.store.schedules.listScheduleOccurrences(scheduleId, 200),
      });
    },
  ),

  defineHttpRouteContribution({
    id: "schedules.ai-refine",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.scheduleAiRefine,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const requestId = getHeader(request, "x-request-id");
      const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

      const outcome = yield* Effect.gen(function* () {
        const body = rawBody.trim()
          ? parseJsonString<{
              kind?: "botvis" | "host";
              scheduleId?: string;
              botId?: string;
              instruction?: string;
              draft?: ScheduleAiRefineDraft;
              history?: ScheduleAiRefineTurn[];
              locale?: "zh" | "en";
            }>(rawBody)
          : {};
        const instruction = typeof body.instruction === "string" ? body.instruction.trim() : "";
        if (!instruction) {
          return yield* Effect.fail(new ValidationError("Field 'instruction' is required"));
        }
        const kind = body.kind === "host" ? "host" : "botvis";
        const history = Array.isArray(body.history)
          ? body.history.filter(
              (item): item is ScheduleAiRefineTurn =>
                Boolean(item) &&
                (item.role === "user" || item.role === "assistant") &&
                typeof item.content === "string" &&
                item.content.trim().length > 0,
            )
          : undefined;
        const result = yield* refineScheduleWithAi({
          cp,
          kind,
          scheduleId: typeof body.scheduleId === "string" ? body.scheduleId : undefined,
          botId: typeof body.botId === "string" ? body.botId : undefined,
          draft: body.draft && typeof body.draft === "object" ? body.draft : {},
          instruction,
          history,
          locale: body.locale === "en" ? "en" : body.locale === "zh" ? "zh" : undefined,
        });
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
    id: "schedules.stop-active",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.schedulesStopActive,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const requestId = getHeader(request, "x-request-id");
      const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

      const outcome = yield* Effect.gen(function* () {
        const body = rawBody.trim()
          ? yield* Effect.try({
              try: () =>
                parseJsonString<{ titleContains?: string; archiveThreads?: boolean }>(rawBody),
              catch: (err) => new ValidationError(err instanceof Error ? err.message : String(err)),
            })
          : {};
        const result = yield* stopAllActiveBotvisScheduleRuns(cp, {
          titleContains:
            typeof body.titleContains === "string" && body.titleContains.trim().length > 0
              ? body.titleContains.trim()
              : undefined,
          archiveThreads: body.archiveThreads === true,
        });
        return jsonResponse({ ok: true, ...result }, 200);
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
