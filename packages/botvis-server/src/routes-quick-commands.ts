// @effect-diagnostics globalDate:off
import {
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_ROUTES,
  type QuickCommandCategory,
  type QuickCommandProposalItem,
  type QuickCommandProposalStatus,
  type QuickCommandRunStatus,
  type QuickCommandScope,
  type QuickCommandSource,
  type SessionBackgroundTriggeredBy,
} from "@botvis/contracts";
import type {
  QuickCommandLogsResult,
  QuickCommandRunEvent,
  QuickCommandTriggeredBy,
  SessionBackgroundRunEvent,
} from "@botvis/execution";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import { ValidationError, mapErrorToHttp } from "./errors.ts";
import {
  defineBotvisRoute,
  getHeader,
  jsonResponse,
  requireParam,
  runWithIdempotency,
} from "./httpHelpers.ts";
import { BotvisControlPlaneService } from "./runtime.ts";

const SSE_HEARTBEAT_INTERVAL = Duration.seconds(15);
const INITIAL_STREAM_LOG_LIMIT = 256 * 1024;

const VALID_SCOPES = new Set<string>(["project", "bot"]);
const VALID_PROPOSAL_STATUSES = new Set<string>([
  "pending",
  "confirmed",
  "partially_confirmed",
  "dismissed",
]);
const VALID_TRIGGERED_BY = new Set<string>(["user", "bot_ui", "project_ui"]);
const VALID_BG_TRIGGERED_BY = new Set<string>(["user", "bot_ui", "project_ui", "session_ai"]);

function parseOptionalInt(raw: string | null, name: string): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    throw new ValidationError(`Query parameter '${name}' must be an integer`);
  }
  return num;
}

function formatSseData(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function defineRunStreamRoute<
  TRun extends { status: QuickCommandRunStatus },
  TEvent extends
    | { type: "chunk"; seq: number; text: string; offset: number }
    | { type: "exit"; run: TRun },
>(config: {
  id: string;
  path: HttpRouteContribution["path"];
  getRun: (cp: BotvisControlPlaneService["Service"], runId: string) => TRun;
  readLogs: (
    cp: BotvisControlPlaneService["Service"],
    runId: string,
    opts: { offset?: number | undefined; limit?: number | undefined },
  ) => QuickCommandLogsResult;
  subscribeRun: (
    cp: BotvisControlPlaneService["Service"],
    runId: string,
    listener: (event: TEvent) => void,
  ) => () => void;
}): HttpRouteContribution {
  return defineHttpRouteContribution({
    id: config.id,
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "GET",
    path: config.path,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const requestId = getHeader(request, "x-request-id");

      const response = yield* Effect.try({
        try: () => {
          const runId = requireParam(params, "runId");
          const initialRun = config.getRun(cp, runId);
          const initialLogs = config.readLogs(cp, runId, {
            offset: 0,
            limit: INITIAL_STREAM_LOG_LIMIT,
          });

          let body: Stream.Stream<Uint8Array, never, never>;
          if (initialRun.status !== "running") {
            const snapshotFrame = formatSseData({
              type: "snapshot",
              run: initialRun,
              content: initialLogs.content,
              offset: initialLogs.offset,
              nextOffset: initialLogs.nextOffset,
              totalBytes: initialLogs.totalBytes,
              truncated: initialLogs.truncated,
            });
            const exitFrame = formatSseData({ type: "exit", run: initialRun });
            body = Stream.fromIterable([snapshotFrame, exitFrame]).pipe(Stream.encodeText);
          } else {
            const live = Stream.callback<string>((queue) =>
              Effect.acquireRelease(
                Effect.sync(() => {
                  let snapshotEndOffset = 0;
                  let snapshotReady = false;
                  let streamEnded = false;
                  const pendingEvents: TEvent[] = [];

                  const endStream = () => {
                    if (streamEnded) return;
                    streamEnded = true;
                    Queue.endUnsafe(queue);
                  };

                  const emitEvent = (event: TEvent) => {
                    if (streamEnded) return;
                    if (event.type === "chunk") {
                      if (event.offset <= snapshotEndOffset) return;
                      Queue.offerUnsafe(
                        queue,
                        formatSseData({
                          type: "chunk",
                          seq: event.seq,
                          text: event.text,
                          offset: event.offset,
                        }),
                      );
                      return;
                    }
                    Queue.offerUnsafe(queue, formatSseData({ type: "exit", run: event.run }));
                    endStream();
                  };

                  const unsubscribe = config.subscribeRun(cp, runId, (event) => {
                    if (!snapshotReady) {
                      pendingEvents.push(event);
                      return;
                    }
                    emitEvent(event);
                  });

                  const freshLogs = config.readLogs(cp, runId, {
                    offset: 0,
                    limit: INITIAL_STREAM_LOG_LIMIT,
                  });
                  const freshRun = config.getRun(cp, runId);
                  snapshotEndOffset = freshLogs.nextOffset;

                  Queue.offerUnsafe(
                    queue,
                    formatSseData({
                      type: "snapshot",
                      run: freshRun,
                      content: freshLogs.content,
                      offset: freshLogs.offset,
                      nextOffset: freshLogs.nextOffset,
                      totalBytes: freshLogs.totalBytes,
                      truncated: freshLogs.truncated,
                    }),
                  );
                  snapshotReady = true;

                  if (freshRun.status !== "running") {
                    // Unsubscribe immediately so subscribeRun's microtask does not double-emit exit.
                    unsubscribe();
                    Queue.offerUnsafe(queue, formatSseData({ type: "exit", run: freshRun }));
                    endStream();
                  } else {
                    for (const ev of pendingEvents) {
                      emitEvent(ev);
                    }
                  }
                  pendingEvents.length = 0;

                  return unsubscribe;
                }),
                (unsubscribe) => Effect.sync(() => unsubscribe()),
              ),
            );

            const heartbeat = Stream.tick(SSE_HEARTBEAT_INTERVAL).pipe(
              Stream.map(() => ": ping\n\n"),
            );
            body = live.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }), Stream.encodeText);
          }

          return HttpServerResponse.stream(body, {
            contentType: "text/event-stream",
            headers: {
              "cache-control": "no-store, no-transform",
              "x-accel-buffering": "no",
              connection: "keep-alive",
            },
          });
        },
        catch: (err) => err,
      }).pipe(
        Effect.catch((err) => {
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
  });
}

const quickCommandRunStreamRoute = defineRunStreamRoute({
  id: "quick-command-runs.stream",
  path: BOTVIS_HTTP_ROUTES.quickCommandRunStream,
  getRun: (cp, runId) => cp.getQuickCommandRun(runId),
  readLogs: (cp, runId, opts) => cp.readQuickCommandRunLogs(runId, opts),
  subscribeRun: (cp, runId, listener) =>
    cp.quickCommandRunner.subscribeRun(runId, listener as (event: QuickCommandRunEvent) => void),
});

const backgroundRunStreamRoute = defineRunStreamRoute({
  id: "background-runs.stream",
  path: BOTVIS_HTTP_ROUTES.backgroundRunStream,
  getRun: (cp, runId) => cp.getBackgroundRun(runId),
  readLogs: (cp, runId, opts) => cp.readBackgroundRunLogs(runId, opts),
  subscribeRun: (cp, runId, listener) =>
    cp.quickCommandRunner.subscribeBackgroundRun(
      runId,
      listener as (event: SessionBackgroundRunEvent) => void,
    ),
});

export const BOTVIS_QUICK_COMMAND_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  defineBotvisRoute(
    "quick-commands.list",
    "GET",
    BOTVIS_HTTP_ROUTES.quickCommands,
    ({ cp, query }) => {
      const rawScope = query.get("scope");
      if (rawScope && !VALID_SCOPES.has(rawScope)) {
        throw new ValidationError(`Invalid scope "${rawScope}"`);
      }
      const rawRunningOnly = query.get("runningOnly");
      const runningOnly = rawRunningOnly === "true" || rawRunningOnly === "1" || undefined;
      const result = cp.listQuickCommands({
        scope: (rawScope as QuickCommandScope | null) || undefined,
        projectId: query.get("projectId") || undefined,
        workspaceRoot: query.get("workspaceRoot") || undefined,
        botId: query.get("botId") || undefined,
        query: query.get("query") ?? query.get("q") ?? undefined,
        category: (query.get("category") as QuickCommandCategory | null) || undefined,
        runningOnly,
      });
      return jsonResponse(result);
    },
  ),

  defineBotvisRoute(
    "quick-commands.create",
    "POST",
    BOTVIS_HTTP_ROUTES.quickCommands,
    async (ctx) => {
      const body = ctx.readBody<{
        scope?: QuickCommandScope;
        projectId?: string | null;
        workspaceRoot?: string | null;
        botId?: string | null;
        name?: string;
        description?: string | null;
        command?: string;
        cwd?: string | null;
        category?: QuickCommandCategory;
        longRunning?: boolean;
        confirmBeforeRun?: boolean;
        source?: QuickCommandSource;
        sourceConversationId?: string | null;
        sourceThreadId?: string | null;
        pinned?: boolean;
        sortOrder?: number;
      }>();

      if (body.scope !== "project" && body.scope !== "bot") {
        throw new ValidationError("Field 'scope' must be 'project' or 'bot'");
      }
      if (typeof body.name !== "string" || !body.name.trim()) {
        throw new ValidationError("Field 'name' is required");
      }
      if (typeof body.command !== "string" || !body.command.trim()) {
        throw new ValidationError("Field 'command' is required");
      }

      const scope = body.scope;
      const name = body.name;
      const commandText = body.command;
      return runWithIdempotency(ctx, "quick_command.create", async () => {
        const command = ctx.cp.createQuickCommand({
          scope,
          projectId: body.projectId,
          workspaceRoot: body.workspaceRoot,
          botId: body.botId,
          name,
          description: body.description,
          command: commandText,
          cwd: body.cwd,
          category: body.category,
          longRunning: body.longRunning,
          confirmBeforeRun: body.confirmBeforeRun,
          source: body.source,
          sourceConversationId: body.sourceConversationId,
          sourceThreadId: body.sourceThreadId,
          pinned: body.pinned,
          sortOrder: body.sortOrder,
        });
        return {
          body: { command },
          status: 201,
          resourceType: "quick_command",
          resourceId: command.id,
        };
      });
    },
  ),

  defineBotvisRoute(
    "quick-commands.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.quickCommandById,
    async (ctx) => {
      const commandId = requireParam(ctx.params, "commandId");
      const body = ctx.readBody<{
        projectId?: string | null;
        workspaceRoot?: string | null;
        botId?: string | null;
        name?: string;
        description?: string | null;
        command?: string;
        cwd?: string | null;
        category?: QuickCommandCategory;
        longRunning?: boolean;
        confirmBeforeRun?: boolean;
        pinned?: boolean;
        sortOrder?: number;
      }>();
      return runWithIdempotency(ctx, "quick_command.update", async () => {
        const command = ctx.cp.updateQuickCommand(commandId, body);
        return {
          body: { command },
          status: 200,
          resourceType: "quick_command",
          resourceId: command.id,
        };
      });
    },
  ),

  defineBotvisRoute(
    "quick-commands.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.quickCommandById,
    async (ctx) => {
      const commandId = requireParam(ctx.params, "commandId");
      return runWithIdempotency(ctx, "quick_command.delete", async () => {
        const res = ctx.cp.deleteQuickCommand(commandId);
        return {
          body: res,
          status: 200,
          resourceType: "quick_command",
          resourceId: commandId,
        };
      });
    },
  ),

  defineBotvisRoute(
    "quick-commands.run",
    "POST",
    BOTVIS_HTTP_ROUTES.quickCommandRun,
    async (ctx) => {
      const commandId = requireParam(ctx.params, "commandId");
      const body = ctx.readBody<{ triggeredBy?: string }>();
      if (body.triggeredBy !== undefined && !VALID_TRIGGERED_BY.has(body.triggeredBy)) {
        throw new ValidationError("Field 'triggeredBy' must be 'user', 'bot_ui', or 'project_ui'");
      }
      const triggeredBy = (body.triggeredBy as QuickCommandTriggeredBy | undefined) ?? "user";
      return runWithIdempotency(ctx, "quick_command.run", async () => {
        const result = await ctx.cp.launchQuickCommand(
          commandId,
          triggeredBy,
          ctx.beforeCommand,
          ctx.idempotencyKey,
        );
        return {
          body: result,
          status: 201,
          resourceType: "quick_command_run",
          resourceId: result.run.id,
        };
      });
    },
  ),

  defineBotvisRoute(
    "quick-commands.runs.list",
    "GET",
    BOTVIS_HTTP_ROUTES.quickCommandRuns,
    ({ cp, params, query }) => {
      const commandId = requireParam(params, "commandId");
      const limit = parseOptionalInt(query.get("limit"), "limit");
      return jsonResponse({ runs: cp.listQuickCommandRuns(commandId, limit) });
    },
  ),

  defineBotvisRoute(
    "quick-command-runs.get",
    "GET",
    BOTVIS_HTTP_ROUTES.quickCommandRunById,
    ({ cp, params }) => {
      const runId = requireParam(params, "runId");
      return jsonResponse({ run: cp.getQuickCommandRun(runId) });
    },
  ),

  defineBotvisRoute(
    "quick-command-runs.stop",
    "POST",
    BOTVIS_HTTP_ROUTES.quickCommandRunStop,
    async (ctx) => {
      const runId = requireParam(ctx.params, "runId");
      const run = await ctx.cp.stopQuickCommandRun(runId);
      return jsonResponse({ run });
    },
  ),

  defineBotvisRoute(
    "quick-command-runs.logs",
    "GET",
    BOTVIS_HTTP_ROUTES.quickCommandRunLogs,
    ({ cp, params, query }) => {
      const runId = requireParam(params, "runId");
      const offset = parseOptionalInt(query.get("offset"), "offset");
      const limit = parseOptionalInt(query.get("limit"), "limit");
      const run = cp.getQuickCommandRun(runId);
      const logs = cp.readQuickCommandRunLogs(runId, { offset, limit });
      return jsonResponse({ run, ...logs });
    },
  ),

  quickCommandRunStreamRoute,

  defineBotvisRoute(
    "quick-command-proposals.list",
    "GET",
    BOTVIS_HTTP_ROUTES.quickCommandProposals,
    ({ cp, query }) => {
      const rawScope = query.get("scope");
      if (rawScope && !VALID_SCOPES.has(rawScope)) {
        throw new ValidationError(`Invalid scope "${rawScope}"`);
      }
      const rawStatus = query.get("status");
      if (rawStatus && !VALID_PROPOSAL_STATUSES.has(rawStatus)) {
        throw new ValidationError(`Invalid proposal status "${rawStatus}"`);
      }
      const proposals = cp.listQuickCommandProposals({
        scope: (rawScope as QuickCommandScope | null) || undefined,
        conversationId: query.get("conversationId") || undefined,
        threadId: query.get("threadId") || undefined,
        botId: query.get("botId") || undefined,
        projectId: query.get("projectId") || undefined,
        workspaceRoot: query.get("workspaceRoot") || undefined,
        status: (rawStatus as QuickCommandProposalStatus | null) || undefined,
      });
      return jsonResponse({ proposals });
    },
  ),

  defineBotvisRoute(
    "quick-command-proposals.resolve",
    "POST",
    BOTVIS_HTTP_ROUTES.quickCommandProposalResolve,
    async (ctx) => {
      const proposalId = requireParam(ctx.params, "proposalId");
      const body = ctx.readBody<{
        decision?: "confirm" | "dismiss";
        selectedIndexes?: number[];
        items?: QuickCommandProposalItem[];
      }>();

      if (body.decision !== "confirm" && body.decision !== "dismiss") {
        throw new ValidationError("Field 'decision' must be 'confirm' or 'dismiss'");
      }
      if (
        body.selectedIndexes !== undefined &&
        (!Array.isArray(body.selectedIndexes) ||
          body.selectedIndexes.some((idx) => typeof idx !== "number" || !Number.isInteger(idx)))
      ) {
        throw new ValidationError("Field 'selectedIndexes' must be an array of integers");
      }
      if (
        body.items !== undefined &&
        (!Array.isArray(body.items) ||
          body.items.some((item) => !item || typeof item !== "object" || Array.isArray(item)))
      ) {
        throw new ValidationError("Field 'items' must be an array of proposal items");
      }

      const decision = body.decision;
      return runWithIdempotency(ctx, "quick_command_proposal.resolve", async () => {
        const result = ctx.cp.resolveQuickCommandProposal(proposalId, {
          decision,
          selectedIndexes: body.selectedIndexes,
          items: body.items,
        });
        return {
          body: result,
          status: 200,
          resourceType: "quick_command_proposal",
          resourceId: proposalId,
        };
      });
    },
  ),

  defineBotvisRoute(
    "background-runs.list",
    "GET",
    BOTVIS_HTTP_ROUTES.backgroundRuns,
    ({ cp, query }) => {
      const rawScope = query.get("scope");
      if (rawScope && !VALID_SCOPES.has(rawScope)) {
        throw new ValidationError(`Invalid scope "${rawScope}"`);
      }
      const runs = cp.listBackgroundRuns({
        scope: (rawScope as QuickCommandScope | null) || undefined,
        projectId: query.get("projectId") || undefined,
        workspaceRoot: query.get("workspaceRoot") || undefined,
        botId: query.get("botId") || undefined,
        conversationId: query.get("conversationId") || undefined,
        threadId: query.get("threadId") || undefined,
      });
      return jsonResponse({ runs });
    },
  ),

  defineBotvisRoute(
    "background-runs.start",
    "POST",
    BOTVIS_HTTP_ROUTES.backgroundRuns,
    async (ctx) => {
      const body = ctx.readBody<{
        label?: string | null;
        scope?: QuickCommandScope;
        projectId?: string | null;
        workspaceRoot?: string | null;
        botId?: string | null;
        conversationId?: string | null;
        threadId?: string | null;
        command?: string;
        cwd?: string | null;
        triggeredBy?: SessionBackgroundTriggeredBy;
      }>();
      if (body.scope !== "project" && body.scope !== "bot") {
        throw new ValidationError("Field 'scope' must be 'project' or 'bot'");
      }
      if (typeof body.command !== "string" || !body.command.trim()) {
        throw new ValidationError("Field 'command' is required");
      }
      if (body.triggeredBy !== undefined && !VALID_BG_TRIGGERED_BY.has(body.triggeredBy)) {
        throw new ValidationError(`Invalid triggeredBy "${String(body.triggeredBy)}"`);
      }

      await ctx.beforeCommand(body.command);
      const run = ctx.cp.startBackgroundRun({
        label: body.label,
        scope: body.scope,
        projectId: body.projectId,
        workspaceRoot: body.workspaceRoot,
        botId: body.botId,
        conversationId: body.conversationId,
        threadId: body.threadId,
        command: body.command,
        cwd: body.cwd,
        triggeredBy: body.triggeredBy,
      });
      return jsonResponse({ run }, 201);
    },
  ),

  defineBotvisRoute(
    "background-runs.get",
    "GET",
    BOTVIS_HTTP_ROUTES.backgroundRunById,
    ({ cp, params }) => {
      const runId = requireParam(params, "runId");
      return jsonResponse({ run: cp.getBackgroundRun(runId) });
    },
  ),

  defineBotvisRoute(
    "background-runs.stop",
    "POST",
    BOTVIS_HTTP_ROUTES.backgroundRunStop,
    async (ctx) => {
      const runId = requireParam(ctx.params, "runId");
      const run = await ctx.cp.stopBackgroundRun(runId);
      return jsonResponse({ run });
    },
  ),

  defineBotvisRoute(
    "background-runs.restart",
    "POST",
    BOTVIS_HTTP_ROUTES.backgroundRunRestart,
    async (ctx) => {
      const runId = requireParam(ctx.params, "runId");
      const body = ctx.readBody<{ triggeredBy?: SessionBackgroundTriggeredBy }>();
      if (body.triggeredBy !== undefined && !VALID_BG_TRIGGERED_BY.has(body.triggeredBy)) {
        throw new ValidationError(`Invalid triggeredBy "${String(body.triggeredBy)}"`);
      }
      const run = await ctx.cp.restartBackgroundRun(runId, body.triggeredBy, ctx.beforeCommand);
      return jsonResponse({ run }, 201);
    },
  ),

  defineBotvisRoute(
    "background-runs.logs",
    "GET",
    BOTVIS_HTTP_ROUTES.backgroundRunLogs,
    ({ cp, params, query }) => {
      const runId = requireParam(params, "runId");
      const offset = parseOptionalInt(query.get("offset"), "offset");
      const limit = parseOptionalInt(query.get("limit"), "limit");
      const run = cp.getBackgroundRun(runId);
      const logs = cp.readBackgroundRunLogs(runId, { offset, limit });
      return jsonResponse({ run, ...logs });
    },
  ),

  backgroundRunStreamRoute,
];
