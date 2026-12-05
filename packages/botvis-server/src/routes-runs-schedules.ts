import {
  BOTVIS_HTTP_BASE_PATH,
  BOTVIS_HTTP_ROUTES,
  type ConversationScope,
  type DynamicExecutorSpec,
  type ScheduleConcurrencyPolicy,
  type ScheduleMisfirePolicy,
  type ScheduleProjectScopeMode,
} from "@botvis/contracts";
import type { HttpRouteContribution } from "../../../apps/server/src/extensionApi.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import {
  defineBotvisRoute,
  jsonResponse,
  requireParam,
  runWithIdempotency,
} from "./httpHelpers.ts";
import { normalizeProviderId } from "./routes-accounts.ts";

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

  defineBotvisRoute(
    "schedules.trigger",
    "POST",
    BOTVIS_HTTP_ROUTES.scheduleTrigger,
    async (ctx) => {
      const scheduleId = requireParam(ctx.params, "scheduleId");
      const body = ctx.readBody<{ scheduledAt?: string; dedupeKey?: string }>();
      return runWithIdempotency(ctx, "schedule.trigger", async () => {
        const result = ctx.cp.store.schedules.triggerSchedule(scheduleId, {
          scheduledAt: typeof body.scheduledAt === "string" ? body.scheduledAt : undefined,
          dedupeKey: typeof body.dedupeKey === "string" ? body.dedupeKey : undefined,
        });
        ctx.cp.publishDomainEvent("schedule", scheduleId, "schedule.triggered", {
          occurrenceId: result.occurrence.id,
          rootTaskId: result.rootTask?.id ?? null,
          resolvedProjectIds: result.occurrence.resolvedProjectIds ?? [],
          childCount: result.childTasks.length,
        });
        return {
          body: {
            occurrence: result.occurrence,
            task: result.rootTask,
            rootTask: result.rootTask,
            childTasks: result.childTasks,
            resolvedProjectIds: result.occurrence.resolvedProjectIds ?? [],
            contextSummary: result.occurrence.contextSummary ?? null,
            deduplicated: result.deduplicated,
            skipped: result.skipped,
          },
          status: 200,
          resourceType: "schedule_occurrence",
          resourceId: result.occurrence.id,
        };
      });
    },
  ),

  defineBotvisRoute(
    "schedules.occurrences",
    "GET",
    BOTVIS_HTTP_ROUTES.scheduleOccurrences,
    ({ cp, params }) => {
      const scheduleId = requireParam(params, "scheduleId");
      if (!cp.store.schedules.getSchedule(scheduleId)) {
        throw new NotFoundError(`Schedule "${scheduleId}" not found`);
      }
      return jsonResponse({
        occurrences: cp.store.schedules.listScheduleOccurrences(scheduleId, 200),
      });
    },
  ),
];
