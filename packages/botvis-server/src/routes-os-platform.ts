// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import {
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_ROUTES,
  type BotvisCapabilityCode,
  type ManagedSystemMcpAccessPolicy,
  type ManagedSystemStack,
  type ManagedSystemUpgradeDecisionChoice,
  type RunStreamEvent,
  type RunStreamResumeSnapshot,
} from "@botvis/contracts";
import * as NodeCrypto from "node:crypto";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import { normalizeBotFormCard, validateBotFormSubmission } from "./botFormCard.ts";
import { installBotPack, packBotWithSystems, previewBotPack } from "./botvisOsPackEngine.ts";
import {
  buildBotvisBridgeResponse,
  estimateBotvisCapabilityCredits,
  validateBotvisBridgeRequest,
} from "./botvisBridge.ts";
import { ConflictError, mapErrorToHttp, NotFoundError, ValidationError } from "./errors.ts";
import { evaluateManagedSystemStackPolicy } from "./goldenAppScaffold.ts";
import {
  defineBotvisRoute,
  getHeader,
  getQueryParams,
  jsonResponse,
  requireParam,
} from "./httpHelpers.ts";
import { exportManagedSystemStandalone } from "./managedSystemExport.ts";
import { resolveSystemUpgradeSession, syncSystemUpstream } from "./managedSystemSync.ts";
import { type BotvisControlPlane, BotvisControlPlaneService } from "./runtime.ts";

const SSE_HEARTBEAT_INTERVAL = Duration.seconds(20);

function extractProxySlugAndSubpath(rawUrl: string): {
  readonly appSlug: string;
  readonly subpath: string;
  readonly search: string;
} {
  const qIdx = rawUrl.indexOf("?");
  const pathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
  const search = qIdx === -1 ? "" : rawUrl.slice(qIdx);
  const marker = "/apps/";
  const idx = pathname.indexOf(marker);
  if (idx === -1) return { appSlug: "", subpath: "/", search };
  const after = pathname.slice(idx + marker.length);
  const slashIdx = after.indexOf("/");
  if (slashIdx === -1) {
    return { appSlug: decodeURIComponent(after), subpath: "/", search };
  }
  const appSlug = decodeURIComponent(after.slice(0, slashIdx));
  const rest = after.slice(slashIdx);
  return {
    appSlug,
    subpath: rest.length === 0 ? "/" : rest,
    search,
  };
}

function makeManagedSystemProxyRoute(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS",
): HttpRouteContribution {
  return defineHttpRouteContribution({
    id: `managed-systems.proxy.${method.toLowerCase()}`,
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method,
    path: BOTVIS_HTTP_ROUTES.managedSystemAppProxy,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const query = getQueryParams(request);
      const { appSlug, subpath, search } = extractProxySlugAndSubpath(request.url);
      if (!appSlug) {
        return jsonResponse({ error: "Missing managed system appSlug in proxy path" }, 400);
      }
      const rawBody =
        method === "GET" || method === "OPTIONS"
          ? null
          : yield* request.arrayBuffer.pipe(
              Effect.map((buf) => new Uint8Array(buf)),
              Effect.orElseSucceed(() => null),
            );
      const remoteAddr =
        getHeader(request, "x-forwarded-for")?.split(",")[0]?.trim() ??
        (request.remoteAddress._tag === "Some" ? request.remoteAddress.value : "127.0.0.1");

      const flatHeaders: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(request.headers)) {
        if (typeof v === "string") flatHeaders[k] = v;
      }

      const proxied = yield* Effect.tryPromise({
        try: () =>
          cp.managedSystems.proxyRequest({
            appSlug,
            method,
            subpath,
            search,
            headers: flatHeaders,
            body: rawBody,
            remoteAddress: remoteAddr,
            queryPasscode: query.get("passcode"),
          }),
        catch: (err) => err,
      });

      return HttpServerResponse.uint8Array(proxied.body, {
        status: proxied.status,
        headers: proxied.headers,
      });
    }).pipe(
      Effect.catch((err) => Effect.succeed(mapErrorToHttp(err))),
    ) as unknown as HttpRouteContribution["handler"],
  });
}

const runEventsStreamRoute = defineHttpRouteContribution({
  id: "runs.events.stream",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "GET",
  path: BOTVIS_HTTP_ROUTES.runEventsStream,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = yield* HttpRouter.params;
    const query = getQueryParams(request);
    const runId = requireParam(params, "runId");
    const afterRaw =
      query.get("afterSeq") ?? query.get("since") ?? getHeader(request, "last-event-id");
    const afterSeq =
      afterRaw && Number.isFinite(Number(afterRaw)) ? Math.max(0, Number(afterRaw)) : 0;

    const formatRunEvent = (ev: RunStreamEvent): string =>
      `id: ${ev.eventSeq}\nevent: ${ev.kind}\ndata: ${JSON.stringify(ev)}\n\n`;

    const backlog = cp.store.osPlatform.listRunStreamEvents(runId, afterSeq);
    let lastSentSeq = backlog.at(-1)?.eventSeq ?? afterSeq;
    const intro = Stream.fromIterable([
      "retry: 2000\n\n",
      `: connected run=${runId} afterSeq=${afterSeq}\n\n`,
      ...backlog.map(formatRunEvent),
    ]);

    const live = Stream.callback<string>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          cp.subscribe((domainEvent) => {
            const evRunId =
              domainEvent.aggregateType === "run"
                ? domainEvent.aggregateId
                : typeof domainEvent.payload.runId === "string"
                  ? domainEvent.payload.runId
                  : null;
            if (evRunId !== runId) return;
            const fresh = cp.store.osPlatform.listRunStreamEvents(runId, lastSentSeq);
            for (const item of fresh) {
              lastSentSeq = Math.max(lastSentSeq, item.eventSeq);
              Queue.offerUnsafe(queue, formatRunEvent(item));
            }
          }),
        ),
        (unsubscribe) => Effect.sync(() => unsubscribe()),
      ),
    );

    const heartbeat = Stream.tick(SSE_HEARTBEAT_INTERVAL).pipe(Stream.map(() => ": ping\n\n"));
    const body = Stream.concat(intro, live).pipe(
      Stream.merge(heartbeat, { haltStrategy: "left" }),
      Stream.encodeText,
    );

    return HttpServerResponse.stream(body, {
      contentType: "text/event-stream",
      headers: {
        "cache-control": "no-store, no-transform",
        "x-accel-buffering": "no",
        connection: "keep-alive",
      },
    });
  }) as unknown as HttpRouteContribution["handler"],
});

function resolveManagedAppGatewayToken(
  cp: BotvisControlPlane,
  secretRef: string,
  botId: string,
): string {
  try {
    return cp.vault
      .resolveSecretForRuntime({
        secretRef,
        botId,
        actor: "managed-system-gateway-proxy",
      })
      .value.trim();
  } catch {
    return "";
  }
}

export const BOTVIS_OS_PLATFORM_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  // P1-1: Form card submit & lock (+ optional direct MCP tool invocation)
  defineBotvisRoute(
    "threads.form.submit",
    "POST",
    BOTVIS_HTTP_ROUTES.threadFormSubmit,
    async (ctx) => {
      const threadId = requireParam(ctx.params, "threadId");
      const body = ctx.readBody<{
        messageId?: string;
        formId?: string;
        values?: Record<string, unknown>;
        card?: unknown;
      }>();
      const values =
        body.values && typeof body.values === "object" && !Array.isArray(body.values)
          ? body.values
          : {};
      const enrichments = ctx.cp.store.inbox.listThreadTurnContexts(threadId, 200);
      const targetEnrichment =
        (body.messageId
          ? enrichments.find((e) => e.messageId === body.messageId && e.formCard)
          : undefined) ??
        (body.formId ? enrichments.find((e) => e.formCard?.id === body.formId) : undefined) ??
        enrichments.find((e) => e.formCard);

      const card = targetEnrichment?.formCard ?? normalizeBotFormCard(body.card);
      if (!card) {
        throw new NotFoundError("Form card not found in thread context");
      }
      if (card.submitted) {
        throw new ConflictError(`Form "${card.id}" has already been submitted and locked`);
      }

      const validation = validateBotFormSubmission(card, values);
      if (!validation.valid) {
        throw new ValidationError(Object.values(validation.errors).join("; "));
      }

      let mcpResult: unknown = null;
      let submissionSummary = "Submitted";
      if (card.submitTarget?.mode === "mcp_tool") {
        const invoked = await ctx.cp.managedSystems.invokeMcpTool({
          appSlug: card.submitTarget.appSlug,
          toolName: card.submitTarget.toolName,
          arguments: values,
          callerBotId: targetEnrichment?.botId ?? null,
        });
        mcpResult = invoked;
        if (invoked.isError) {
          throw new ValidationError(
            invoked.content.map((c) => c.text ?? "").join(" ") || "MCP tool invocation failed",
          );
        }
        submissionSummary = `Invoked ${invoked.qualifiedName}`;
      }

      const submittedAt = ctx.cp.nowDate().toISOString();
      const lockedCard = {
        ...card,
        submitted: true,
        submittedAt,
        submittedValues: values,
        submissionSummary,
      };

      const messageId = targetEnrichment?.messageId ?? body.messageId ?? `form:${card.id}`;
      ctx.cp.store.inbox.upsertThreadTurnContext({
        threadId,
        messageId,
        botId: targetEnrichment?.botId ?? null,
        projectId: targetEnrichment?.projectId ?? null,
        patch: { formCard: lockedCard },
      });
      ctx.cp.publishDomainEvent("thread", threadId, "thread.context_updated", {
        threadId,
        messageId,
        formCardId: lockedCard.id,
        submitted: true,
      });

      return jsonResponse({
        ok: true,
        formCard: lockedCard,
        mcpResult,
        summary: submissionSummary,
      });
    },
  ),

  // P1-3: Hot-swappable Web UI bundles
  defineBotvisRoute("ui-bundles.list", "GET", BOTVIS_HTTP_ROUTES.uiBundles, ({ cp }) =>
    jsonResponse({ state: cp.uiBundles.getState() }),
  ),

  defineBotvisRoute("ui-bundles.install", "POST", BOTVIS_HTTP_ROUTES.uiBundleInstall, (ctx) => {
    const body = ctx.readBody<{
      version?: string;
      sourceDir?: string;
      files?: Record<string, string>;
      activate?: boolean;
      metadata?: Record<string, unknown>;
    }>();
    if (!body.version?.trim()) {
      throw new ValidationError("Field 'version' is required");
    }
    const state = ctx.cp.uiBundles.installBundle({
      version: body.version,
      sourceDir: body.sourceDir,
      files: body.files,
      activate: body.activate,
      metadata: body.metadata,
    });
    return jsonResponse({ state }, 201);
  }),

  defineBotvisRoute("ui-bundles.activate", "POST", BOTVIS_HTTP_ROUTES.uiBundleActivate, (ctx) => {
    const body = ctx.readBody<{ version?: string }>();
    if (!body.version?.trim()) {
      throw new ValidationError("Field 'version' is required");
    }
    const state = ctx.cp.uiBundles.activateBundle(body.version);
    return jsonResponse({ state });
  }),

  defineBotvisRoute("ui-bundles.reload", "POST", BOTVIS_HTTP_ROUTES.uiBundleReload, ({ cp }) => {
    const state = cp.uiBundles.reloadFromDisk(true);
    return jsonResponse({ state });
  }),

  // P1-3: Resumable run event stream (snapshot + SSE)
  defineBotvisRoute(
    "runs.events.list",
    "GET",
    BOTVIS_HTTP_ROUTES.runEvents,
    ({ cp, params, query }) => {
      const runId = requireParam(params, "runId");
      const afterRaw = query.get("afterSeq") ?? query.get("since");
      const afterSeq =
        afterRaw && Number.isFinite(Number(afterRaw)) ? Math.max(0, Number(afterRaw)) : 0;
      const events = cp.store.osPlatform.listRunStreamEvents(runId, afterSeq);
      const lastEventSeq = cp.store.osPlatform.getLatestRunStreamSeq(runId);
      const run = cp.store.execution.getRun(runId);
      const lastStatus = events.at(-1)?.status ?? run?.status ?? "unknown";
      const active =
        lastStatus === "queued" || lastStatus === "running" || lastStatus === "checkpointing";
      const snapshot: RunStreamResumeSnapshot = {
        runId,
        status: lastStatus,
        lastEventSeq,
        events,
        active,
      };
      return jsonResponse(snapshot);
    },
  ),
  runEventsStreamRoute,

  // P2-1: Multi-Schema Shared Business Database & Backups
  defineBotvisRoute("business-db.status", "GET", BOTVIS_HTTP_ROUTES.businessDbStatus, ({ cp }) =>
    jsonResponse({ status: cp.businessDb.getStatus() }),
  ),

  defineBotvisRoute(
    "business-db.schemas.create",
    "POST",
    BOTVIS_HTTP_ROUTES.businessDbSchemas,
    (ctx) => {
      const body = ctx.readBody<{ slug?: string; appId?: string; botId?: string }>();
      if (!body.slug?.trim()) throw new ValidationError("Field 'slug' is required");
      const provisioned = ctx.cp.businessDb.provisionSchema({
        slug: body.slug,
        appId: body.appId ?? null,
        botId: body.botId ?? null,
      });
      return jsonResponse(
        {
          schema: provisioned.record,
          secretKey: provisioned.secretKey,
          ddlStatements: provisioned.ddlStatements,
        },
        201,
      );
    },
  ),

  defineBotvisRoute(
    "business-db.backups.create",
    "POST",
    BOTVIS_HTTP_ROUTES.businessDbBackup,
    (ctx) => {
      const body = ctx.readBody<{ scope?: "schema" | "full"; slug?: string }>();
      const backup =
        body.scope === "full" || !body.slug
          ? ctx.cp.businessDb.backupFull()
          : ctx.cp.businessDb.backupSchema(body.slug);
      ctx.cp.publishDomainEvent("system", "business-db", "business_db.backup_created", { backup });
      return jsonResponse({ backup }, 201);
    },
  ),

  defineBotvisRoute(
    "business-db.backups.restore",
    "POST",
    BOTVIS_HTTP_ROUTES.businessDbRestore,
    (ctx) => {
      const backupId = requireParam(ctx.params, "backupId");
      const body = ctx.readBody<{ targetSlug?: string }>();
      const result = ctx.cp.businessDb.restoreBackup(backupId, body.targetSlug);
      ctx.cp.publishDomainEvent("system", "business-db", "business_db.backup_restored", {
        backupId,
        restoredSchema: result.restoredSchema,
        restoredRows: result.restoredRows,
      });
      return jsonResponse(result);
    },
  ),

  // P2-2, P2-3, P2-4: Managed Systems CRUD, Lifecycle, Logs & MCP Tools
  defineBotvisRoute(
    "managed-systems.list",
    "GET",
    BOTVIS_HTTP_ROUTES.managedSystems,
    ({ cp, query }) => {
      const botId = query.get("botId") || undefined;
      return jsonResponse({ systems: cp.managedSystems.listSystems({ botId }) });
    },
  ),

  defineBotvisRoute(
    "managed-systems.create",
    "POST",
    BOTVIS_HTTP_ROUTES.managedSystems,
    async (ctx) => {
      const body = ctx.readBody<{
        botId?: string;
        slug?: string;
        name?: string;
        description?: string | null;
        stack?: ManagedSystemStack;
        confirmCustomStack?: boolean;
        rootDir?: string;
        buildCommand?: string;
        startCommand?: string;
        healthPath?: string;
        mcpPath?: string;
        embeddable?: boolean;
        autoStart?: boolean;
        lanExposed?: boolean;
        lanPasscode?: string | null;
        mcpAccessPolicy?: ManagedSystemMcpAccessPolicy;
        mcpAllowedBotIds?: string[];
        scaffold?: boolean;
        autoStartNow?: boolean;
      }>();
      if (!body.botId?.trim() || !body.slug?.trim() || !body.name?.trim()) {
        throw new ValidationError("Fields 'botId', 'slug', and 'name' are required");
      }
      const policy = evaluateManagedSystemStackPolicy({
        stack: body.stack,
        confirmCustomStack: body.confirmCustomStack,
      });
      if (!policy.allowed) {
        return jsonResponse({ error: policy.warning, requiresConfirmation: true, policy }, 409);
      }
      const result = await ctx.cp.managedSystems.createSystem({
        botId: body.botId,
        slug: body.slug,
        name: body.name,
        description: body.description,
        stack: body.stack,
        confirmCustomStack: body.confirmCustomStack,
        rootDir: body.rootDir,
        buildCommand: body.buildCommand,
        startCommand: body.startCommand,
        healthPath: body.healthPath,
        mcpPath: body.mcpPath,
        embeddable: body.embeddable,
        autoStart: body.autoStart,
        lanExposed: body.lanExposed,
        lanPasscode: body.lanPasscode,
        mcpAccessPolicy: body.mcpAccessPolicy,
        mcpAllowedBotIds: body.mcpAllowedBotIds,
        scaffold: body.scaffold,
        autoStartNow: body.autoStartNow,
      });
      return jsonResponse(result, 201);
    },
  ),

  defineBotvisRoute(
    "managed-systems.get",
    "GET",
    BOTVIS_HTTP_ROUTES.managedSystemById,
    ({ cp, params }) => {
      const systemId = requireParam(params, "systemId");
      const system = cp.managedSystems.getSystem(systemId);
      if (!system) throw new NotFoundError(`Managed system "${systemId}" not found`);
      return jsonResponse({ system });
    },
  ),

  defineBotvisRoute(
    "managed-systems.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.managedSystemById,
    (ctx) => {
      const systemId = requireParam(ctx.params, "systemId");
      const body = ctx.readBody<{
        name?: string;
        description?: string | null;
        buildCommand?: string;
        startCommand?: string;
        healthPath?: string;
        mcpPath?: string;
        embeddable?: boolean;
        autoStart?: boolean;
        lanExposed?: boolean;
        lanPasscode?: string | null;
        mcpAccessPolicy?: ManagedSystemMcpAccessPolicy;
        mcpAllowedBotIds?: string[];
      }>();
      const system = ctx.cp.managedSystems.updateSystem(systemId, body);
      return jsonResponse({ system });
    },
  ),

  defineBotvisRoute(
    "managed-systems.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.managedSystemById,
    async ({ cp, params, query }) => {
      const systemId = requireParam(params, "systemId");
      const removeFiles = query.get("removeFiles") === "true";
      const deleted = await cp.managedSystems.deleteSystem(systemId, { removeFiles });
      if (!deleted) throw new NotFoundError(`Managed system "${systemId}" not found`);
      return jsonResponse({ ok: true, systemId });
    },
  ),

  defineBotvisRoute(
    "managed-systems.start",
    "POST",
    BOTVIS_HTTP_ROUTES.managedSystemStart,
    async ({ cp, params }) => {
      const systemId = requireParam(params, "systemId");
      const system = await cp.managedSystems.startSystem(systemId);
      return jsonResponse({ system });
    },
  ),

  defineBotvisRoute(
    "managed-systems.stop",
    "POST",
    BOTVIS_HTTP_ROUTES.managedSystemStop,
    async ({ cp, params }) => {
      const systemId = requireParam(params, "systemId");
      const system = await cp.managedSystems.stopSystem(systemId);
      return jsonResponse({ system });
    },
  ),

  defineBotvisRoute(
    "managed-systems.restart",
    "POST",
    BOTVIS_HTTP_ROUTES.managedSystemRestart,
    async ({ cp, params }) => {
      const systemId = requireParam(params, "systemId");
      const system = await cp.managedSystems.restartSystem(systemId);
      return jsonResponse({ system });
    },
  ),

  defineBotvisRoute(
    "managed-systems.logs",
    "GET",
    BOTVIS_HTTP_ROUTES.managedSystemLogs,
    ({ cp, params, query }) => {
      const systemId = requireParam(params, "systemId");
      const tail = query.get("tail") ? Number(query.get("tail")) : 200;
      const logs = cp.managedSystems.readLogs(systemId, Number.isFinite(tail) ? tail : 200);
      return jsonResponse({ logs });
    },
  ),

  defineBotvisRoute(
    "managed-systems.tools",
    "GET",
    BOTVIS_HTTP_ROUTES.managedSystemTools,
    async ({ cp, params, query }) => {
      const systemId = requireParam(params, "systemId");
      const refresh = query.get("refresh") === "true";
      const system = cp.managedSystems.getSystem(systemId);
      if (!system) throw new NotFoundError(`Managed system "${systemId}" not found`);
      const tools = refresh
        ? await cp.managedSystems.discoverSystemMcpTools(system.id)
        : system.discoveredTools;
      return jsonResponse({ tools });
    },
  ),

  defineBotvisRoute(
    "managed-systems.tools.invoke",
    "POST",
    BOTVIS_HTTP_ROUTES.managedSystemInvokeTool,
    async (ctx) => {
      const systemId = requireParam(ctx.params, "systemId");
      const toolName = requireParam(ctx.params, "toolName");
      const system = ctx.cp.managedSystems.getSystem(systemId);
      if (!system) throw new NotFoundError(`Managed system "${systemId}" not found`);
      const body = ctx.readBody<{ arguments?: Record<string, unknown>; callerBotId?: string }>();
      const result = await ctx.cp.managedSystems.invokeMcpTool({
        appSlug: system.slug,
        toolName,
        arguments: body.arguments ?? {},
        callerBotId: body.callerBotId ?? null,
      });
      return jsonResponse({ result });
    },
  ),

  defineBotvisRoute(
    "managed-systems.release",
    "POST",
    BOTVIS_HTTP_ROUTES.managedSystemRelease,
    async (ctx) => {
      const systemId = requireParam(ctx.params, "systemId");
      const body = ctx.readBody<{
        commitMessage?: string;
        skipBuild?: boolean;
        healthTimeoutMs?: number;
      }>();
      const result = await ctx.cp.managedSystems.releaseSystem(systemId, {
        commitMessage: body.commitMessage,
        skipBuild: body.skipBuild,
        healthTimeoutMs: body.healthTimeoutMs,
      });
      return jsonResponse(result);
    },
  ),

  defineBotvisRoute(
    "managed-systems.diff",
    "GET",
    BOTVIS_HTTP_ROUTES.managedSystemDiff,
    ({ cp, params }) => {
      const systemId = requireParam(params, "systemId");
      const diff = cp.managedSystems.getRepoDiff(systemId);
      return jsonResponse({ diff });
    },
  ),

  defineBotvisRoute(
    "managed-systems.revert",
    "POST",
    BOTVIS_HTTP_ROUTES.managedSystemRevert,
    ({ cp, params }) => {
      const systemId = requireParam(params, "systemId");
      const status = cp.managedSystems.revertRepoChanges(systemId);
      return jsonResponse({ status });
    },
  ),

  defineBotvisRoute(
    "managed-systems.rollback",
    "POST",
    BOTVIS_HTTP_ROUTES.managedSystemRollback,
    async (ctx) => {
      const systemId = requireParam(ctx.params, "systemId");
      const body = ctx.readBody<{
        targetReleaseId?: string;
        restoreSchema?: boolean;
        revertGit?: boolean;
        backupId?: string;
      }>();
      const result = await ctx.cp.managedSystems.rollbackRelease(systemId, body.targetReleaseId, {
        restoreSchema: body.restoreSchema,
        revertGit: body.revertGit,
        backupId: body.backupId,
      });
      return jsonResponse(result);
    },
  ),

  defineBotvisRoute(
    "managed-systems.releases",
    "GET",
    BOTVIS_HTTP_ROUTES.managedSystemReleases,
    ({ cp, params }) => {
      const systemId = requireParam(params, "systemId");
      const releases = cp.managedSystems.listReleases(systemId);
      return jsonResponse({ releases });
    },
  ),

  // P3-1: Controlled sandbox botvisBridge HTTP endpoint (whitelist-only, zero token/secret exposure)
  defineBotvisRoute(
    "managed-systems.bridge",
    "POST",
    BOTVIS_HTTP_ROUTES.managedSystemBridge,
    async (ctx) => {
      const systemId = requireParam(ctx.params, "systemId");
      const system = ctx.cp.managedSystems.getSystem(systemId);
      if (!system) throw new NotFoundError(`Managed system "${systemId}" not found`);
      const body = ctx.readBody<Record<string, unknown>>();
      const requestId =
        typeof body.requestId === "string" && body.requestId.trim()
          ? body.requestId.trim()
          : "bridge-req";
      const validation = validateBotvisBridgeRequest({
        data: body,
        expectedAppSlug: system.slug,
      });
      if (!validation.allowed || !validation.request) {
        return jsonResponse(
          buildBotvisBridgeResponse({
            requestId,
            appSlug: system.slug,
            ok: false,
            code: validation.code ?? "forbidden_privilege",
            error: validation.reason ?? "Bridge request denied",
          }),
          403,
        );
      }
      const req = validation.request;
      const payload = req.payload ?? {};

      if (req.action === "capability.estimate") {
        const capability =
          typeof payload.capability === "string" ? payload.capability : "image.generate";
        const estimate = estimateBotvisCapabilityCredits({
          capability,
          resolution: typeof payload.resolution === "string" ? payload.resolution : undefined,
          duration: typeof payload.duration === "number" ? payload.duration : undefined,
          count: typeof payload.count === "number" ? payload.count : undefined,
        });
        return jsonResponse(
          buildBotvisBridgeResponse({
            requestId: req.requestId,
            appSlug: system.slug,
            ok: true,
            data: estimate,
          }),
        );
      }

      if (req.action === "capability.invoke") {
        const capability = typeof payload.capability === "string" ? payload.capability : "";
        if (!capability) {
          return jsonResponse(
            buildBotvisBridgeResponse({
              requestId: req.requestId,
              appSlug: system.slug,
              ok: false,
              error: "Field 'capability' is required",
            }),
            400,
          );
        }
        const invoked = await ctx.cp.gateway.invokeCapability({
          capability: capability as BotvisCapabilityCode,
          model: typeof payload.model === "string" ? payload.model : undefined,
          resolution: typeof payload.resolution === "string" ? payload.resolution : undefined,
          duration: typeof payload.duration === "number" ? payload.duration : undefined,
          params:
            payload.params && typeof payload.params === "object" && !Array.isArray(payload.params)
              ? (payload.params as Record<string, unknown>)
              : payload,
          botId: system.botId,
          autoRegisterAsset: true,
        });
        return jsonResponse(
          buildBotvisBridgeResponse({
            requestId: req.requestId,
            appSlug: system.slug,
            ok: true,
            data: invoked,
          }),
        );
      }

      if (req.action === "mcp.list_tools") {
        return jsonResponse(
          buildBotvisBridgeResponse({
            requestId: req.requestId,
            appSlug: system.slug,
            ok: true,
            data: { tools: system.discoveredTools },
          }),
        );
      }

      if (req.action === "mcp.call_tool") {
        const toolName = typeof payload.toolName === "string" ? payload.toolName.trim() : "";
        if (!toolName) {
          return jsonResponse(
            buildBotvisBridgeResponse({
              requestId: req.requestId,
              appSlug: system.slug,
              ok: false,
              error: "Field 'toolName' is required",
            }),
            400,
          );
        }
        const toolArgs =
          payload.arguments &&
          typeof payload.arguments === "object" &&
          !Array.isArray(payload.arguments)
            ? (payload.arguments as Record<string, unknown>)
            : {};
        const invoked = await ctx.cp.managedSystems.invokeMcpTool({
          appSlug: system.slug,
          toolName,
          arguments: toolArgs,
          callerBotId: system.botId,
        });
        return jsonResponse(
          buildBotvisBridgeResponse({
            requestId: req.requestId,
            appSlug: system.slug,
            ok: !invoked.isError,
            data: invoked,
          }),
        );
      }

      return jsonResponse(
        buildBotvisBridgeResponse({
          requestId: req.requestId,
          appSlug: system.slug,
          ok: true,
          data: { accepted: true },
        }),
      );
    },
  ),

  // P3-3: Upstream sync, Shadow Git 3-Way Merge, Decision Card & Gates
  defineBotvisRoute(
    "managed-systems.sync-upstream",
    "POST",
    BOTVIS_HTTP_ROUTES.managedSystemSyncUpstream,
    async (ctx) => {
      const systemId = requireParam(ctx.params, "systemId");
      const body = ctx.readBody<{
        targetVersion?: string;
        distFiles?: Record<string, string>;
        repoFiles?: Record<string, string>;
        migrations?: Record<string, string>;
        packArchiveBase64?: string;
        allowDestructiveDdl?: boolean;
        typecheckCommand?: string;
        testCommand?: string;
        buildCommand?: string;
        healthTimeoutMs?: number;
      }>();
      if (!body.targetVersion?.trim()) {
        throw new ValidationError("Field 'targetVersion' is required");
      }
      const result = await syncSystemUpstream(ctx.cp, systemId, {
        targetVersion: body.targetVersion,
        distFiles: body.distFiles,
        repoFiles: body.repoFiles,
        migrations: body.migrations,
        packArchiveBase64: body.packArchiveBase64,
        allowDestructiveDdl: body.allowDestructiveDdl,
        typecheckCommand: body.typecheckCommand,
        testCommand: body.testCommand,
        buildCommand: body.buildCommand,
        healthTimeoutMs: body.healthTimeoutMs,
      });
      return jsonResponse(result);
    },
  ),

  defineBotvisRoute(
    "managed-systems.upgrade-sessions.list",
    "GET",
    BOTVIS_HTTP_ROUTES.managedSystemUpgradeSessions,
    ({ cp, params }) => {
      const systemId = requireParam(params, "systemId");
      const sys = cp.managedSystems.getSystem(systemId);
      if (!sys) throw new NotFoundError(`Managed system "${systemId}" not found`);
      const sessions = cp.store.osPlatform.listUpgradeSessions(sys.id, 30);
      return jsonResponse({ sessions });
    },
  ),

  defineBotvisRoute(
    "managed-systems.upgrade-sessions.resolve",
    "POST",
    BOTVIS_HTTP_ROUTES.managedSystemUpgradeResolve,
    async (ctx) => {
      const systemId = requireParam(ctx.params, "systemId");
      const sessionId = requireParam(ctx.params, "sessionId");
      const body = ctx.readBody<{
        choice?: ManagedSystemUpgradeDecisionChoice;
        resolutions?: Record<string, string>;
        replayedFiles?: Record<string, string>;
        detach?: boolean;
        allowDestructiveDdl?: boolean;
        typecheckCommand?: string;
        testCommand?: string;
        buildCommand?: string;
      }>();
      if (
        body.choice !== "ai_intent_replay" &&
        body.choice !== "manual_diff_resolve" &&
        body.choice !== "defer_or_detach"
      ) {
        throw new ValidationError(
          "Field 'choice' must be one of: ai_intent_replay, manual_diff_resolve, defer_or_detach",
        );
      }
      const result = await resolveSystemUpgradeSession(ctx.cp, systemId, sessionId, {
        choice: body.choice,
        resolutions: body.resolutions,
        replayedFiles: body.replayedFiles,
        detach: body.detach,
        allowDestructiveDdl: body.allowDestructiveDdl,
        typecheckCommand: body.typecheckCommand,
        testCommand: body.testCommand,
        buildCommand: body.buildCommand,
      });
      return jsonResponse(result);
    },
  ),

  // P3-4: Standalone Export (Eject / Zero Botvis Lock-in)
  defineBotvisRoute(
    "managed-systems.export-standalone",
    "POST",
    BOTVIS_HTTP_ROUTES.managedSystemExportStandalone,
    (ctx) => {
      const systemId = requireParam(ctx.params, "systemId");
      const body = ctx.readBody<{ format?: "zip" | "directory"; outputDir?: string }>();
      const exported = exportManagedSystemStandalone(ctx.cp, systemId, {
        format: body.format,
        outputDir: body.outputDir,
      });
      const wantsDownload =
        ctx.query.get("download") === "1" || ctx.query.get("download") === "true";
      if (wantsDownload && exported.zipBuffer) {
        return HttpServerResponse.uint8Array(new Uint8Array(exported.zipBuffer), {
          status: 200,
          headers: {
            "content-type": "application/zip",
            "content-disposition": `attachment; filename="${exported.result.zipFileName}"`,
            "cache-control": "no-store",
          },
        });
      }
      return jsonResponse({ export: exported.result }, 201);
    },
  ),

  // P3-2: Dual-Artifact Bot Pack v2 Export, Preview & 5-Step Ready-to-Run Install
  defineBotvisRoute("bot-packs.export", "POST", BOTVIS_HTTP_ROUTES.osBotPackExport, (ctx) => {
    const body = ctx.readBody<{
      botId?: string;
      version?: string;
      includeSource?: boolean;
      systemSlugs?: string[];
      packName?: string;
      description?: string;
    }>();
    if (!body.botId?.trim()) {
      throw new ValidationError("Field 'botId' is required");
    }
    const packed = packBotWithSystems(ctx.cp, {
      botId: body.botId.trim(),
      version: body.version,
      includeSource: body.includeSource,
      systemSlugs: body.systemSlugs,
      packName: body.packName,
      description: body.description,
    });
    return jsonResponse(
      {
        manifest: packed.manifest,
        fileName: packed.fileName,
        byteSize: packed.archiveBuffer.byteLength,
        archiveFiles: packed.archiveFiles,
        archiveBase64: packed.archiveBuffer.toString("base64"),
      },
      201,
    );
  }),

  defineBotvisRoute("bot-packs.preview", "POST", BOTVIS_HTTP_ROUTES.osBotPackPreview, (ctx) => {
    const body = ctx.readBody<{ archiveBase64?: string }>();
    if (!body.archiveBase64?.trim()) {
      throw new ValidationError("Field 'archiveBase64' is required");
    }
    const preview = previewBotPack(Buffer.from(body.archiveBase64.trim(), "base64"));
    return jsonResponse(preview);
  }),

  defineBotvisRoute(
    "bot-packs.install",
    "POST",
    BOTVIS_HTTP_ROUTES.osBotPackInstall,
    async (ctx) => {
      const body = ctx.readBody<{
        archiveBase64?: string;
        confirmedPermissions?: boolean;
        autoStartNow?: boolean;
        allowDestructiveDdl?: boolean;
        targetBotId?: string;
      }>();
      if (!body.archiveBase64?.trim()) {
        throw new ValidationError("Field 'archiveBase64' is required");
      }
      const installed = await installBotPack(ctx.cp, {
        archiveBuffer: Buffer.from(body.archiveBase64.trim(), "base64"),
        confirmedPermissions: body.confirmedPermissions === true,
        autoStartNow: body.autoStartNow,
        allowDestructiveDdl: body.allowDestructiveDdl,
        targetBotId: body.targetBotId,
      });
      return jsonResponse(installed, 201);
    },
  ),

  // Authenticated local gateway proxy for Managed Systems: /api/extensions/botvis.core/apps-gateway/*
  // Lets installed apps call allowed Botvis Gateway MCP endpoints (e.g. /mcp/pdd) using the
  // signed-in user's account automatically without asking the user to paste an API key.
  defineHttpRouteContribution({
    id: "managed-systems.gateway-proxy.post",
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method: "POST",
    path: BOTVIS_HTTP_ROUTES.managedSystemGatewayProxy,
    handler: Effect.gen(function* () {
      const cp = yield* BotvisControlPlaneService;
      const request = yield* HttpServerRequest.HttpServerRequest;

      const appSlug = (getHeader(request, "x-botvis-app-slug") ?? "").trim();
      const rawAuth =
        getHeader(request, "x-botvis-mcp-token") ??
        getHeader(request, "authorization")?.replace(/^Bearer\s+/iu, "") ??
        "";
      const providedToken = rawAuth.trim();
      if (!appSlug || !providedToken) {
        return jsonResponse({ error: "Missing managed app credentials" }, 401);
      }

      const sys = cp.store.osPlatform.getManagedSystemBySlug(appSlug);
      if (!sys || !sys.mcpTokenSecretKey) {
        return jsonResponse({ error: "Unknown managed system" }, 401);
      }
      const mcpTokenSecretKey = sys.mcpTokenSecretKey;
      const expectedToken = resolveManagedAppGatewayToken(cp, mcpTokenSecretKey, sys.botId);

      const expectedBuf = Buffer.from(expectedToken, "utf8");
      const providedBuf = Buffer.from(providedToken, "utf8");
      if (
        expectedBuf.length === 0 ||
        expectedBuf.length !== providedBuf.length ||
        !NodeCrypto.timingSafeEqual(expectedBuf, providedBuf)
      ) {
        return jsonResponse({ error: "Invalid managed app token" }, 401);
      }

      const qIdx = request.url.indexOf("?");
      const pathname = qIdx === -1 ? request.url : request.url.slice(0, qIdx);
      const marker = "/apps-gateway";
      const idx = pathname.indexOf(marker);
      const subpath = idx === -1 ? "" : pathname.slice(idx + marker.length);
      if (!subpath) {
        return jsonResponse({ error: "Missing gateway subpath" }, 400);
      }

      const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
      const accept = getHeader(request, "accept") ?? undefined;
      const proxied = yield* Effect.tryPromise({
        try: () =>
          cp.gateway.proxyAuthenticatedMcp({
            subpath,
            body: rawBody,
            accept,
          }),
        catch: (err) => err,
      });

      return HttpServerResponse.text(proxied.body, {
        status: proxied.status,
        headers: {
          "content-type": proxied.contentType,
          "cache-control": "no-store",
        },
      });
    }).pipe(
      Effect.catch((err) => Effect.succeed(mapErrorToHttp(err))),
    ) as unknown as HttpRouteContribution["handler"],
  }),

  // Unified reverse proxy for Managed Systems: /api/extensions/botvis.core/apps/*
  makeManagedSystemProxyRoute("GET"),
  makeManagedSystemProxyRoute("POST"),
  makeManagedSystemProxyRoute("PUT"),
  makeManagedSystemProxyRoute("PATCH"),
  makeManagedSystemProxyRoute("DELETE"),
  makeManagedSystemProxyRoute("OPTIONS"),
];
