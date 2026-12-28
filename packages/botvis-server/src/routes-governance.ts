// @effect-diagnostics globalDate:off
import {
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_BASE_PATH,
  BOTVIS_HTTP_ROUTES,
  type ApprovalDecision,
  type BotMemoryCategory,
  type BotMemoryRecallMode,
  type BotMemoryScope,
  type BotMemoryStatus,
  type ConflictResolutionChoice,
  type DomainEvent,
  type MemoryProposalAction,
  type MemoryProposalStatus,
  type MemoryProposalTargetScope,
  type RiskAction,
} from "@botvis/contracts";
import type { BackupBundle as ExecutionBackupBundle } from "@botvis/execution";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import { isStoreProtectedBot, listBotSkillsForClient } from "./botPackProtection.ts";
import {
  defineBotvisRoute,
  getHeader,
  getQueryParams,
  jsonResponse,
  requireParam,
  runWithIdempotency,
} from "./httpHelpers.ts";
import { BotvisControlPlaneService } from "./runtime.ts";

const SSE_HEARTBEAT_INTERVAL = Duration.seconds(20);

const eventsStreamRoute = defineHttpRouteContribution({
  id: "governance.events.stream",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "GET",
  path: `${BOTVIS_HTTP_BASE_PATH}/events/stream`,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const query = getQueryParams(request);
    const sinceRaw = query.get("since") ?? getHeader(request, "last-event-id");
    const sinceSeq = sinceRaw && Number.isFinite(Number(sinceRaw)) ? Number(sinceRaw) : null;

    const formatEvent = (ev: DomainEvent): string =>
      ev.globalSeq !== undefined
        ? `id: ${ev.globalSeq}\ndata: ${JSON.stringify(ev)}\n\n`
        : `data: ${JSON.stringify(ev)}\n\n`;

    const backlog =
      sinceSeq !== null
        ? cp.store.events.list({ afterGlobalSeq: sinceSeq, limit: 200, tail: true })
        : [];
    const intro = Stream.fromIterable([
      "retry: 3000\n\n",
      ": connected\n\n",
      ...backlog.map(formatEvent),
    ]);

    const live = Stream.callback<string>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          cp.subscribe((event) => {
            Queue.offerUnsafe(queue, formatEvent(event));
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

export const BOTVIS_GOVERNANCE_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  eventsStreamRoute,

  defineBotvisRoute(
    "governance.approvals.list",
    "GET",
    BOTVIS_HTTP_ROUTES.approvals,
    ({ cp, query }) =>
      jsonResponse({
        approvals: cp.store.governance.listApprovals({
          status: (query.get("status") as ApprovalDecision | null) || undefined,
          taskId: query.get("taskId") || undefined,
        }),
      }),
  ),

  defineBotvisRoute(
    "governance.approvals.create",
    "POST",
    BOTVIS_HTTP_ROUTES.approvals,
    async (ctx) => {
      const body = ctx.readBody<{
        taskId?: string;
        runId?: string | null;
        actor?: string;
        action?: string;
        summary?: string;
        botId?: string | null;
        untrustedSource?: boolean;
        requestPayload?: Record<string, unknown>;
      }>();
      if (!body.taskId?.trim() || !body.summary?.trim()) {
        throw new ValidationError("Fields 'taskId' and 'summary' are required");
      }
      const taskId = body.taskId;
      const summary = body.summary;
      return runWithIdempotency(ctx, "approval.create", async () => {
        const approval = ctx.cp.store.governance.createApprovalRequest({
          taskId,
          runId: body.runId ?? null,
          actor: body.actor?.trim() || "system",
          action: body.action as RiskAction,
          summary,
          botId: body.botId ?? null,
          untrustedSource: Boolean(body.untrustedSource),
          requestPayload: body.requestPayload,
        });
        ctx.cp.broadcastEvent({
          id: `evt-${approval.id}`,
          aggregateType: "approval",
          aggregateId: approval.id,
          sequence: 1,
          type: "approval.requested",
          payload: { approval },
          occurredAt: approval.createdAt,
        });
        return {
          body: { approval },
          status: 201,
          resourceType: "approval",
          resourceId: approval.id,
        };
      });
    },
  ),

  defineBotvisRoute(
    "governance.approvals.decide",
    "POST",
    BOTVIS_HTTP_ROUTES.approvalDecide,
    async (ctx) => {
      const approvalId = requireParam(ctx.params, "approvalId");
      const body = ctx.readBody<{
        decision?: string;
        note?: string;
        decisionNote?: string;
        decidedBy?: string;
      }>();
      if (body.decision !== "approved" && body.decision !== "rejected") {
        throw new ValidationError(
          `Invalid approval decision "${String(body.decision)}". Expected "approved" or "rejected"`,
        );
      }
      const decision = body.decision;
      return runWithIdempotency(ctx, "approval.decide", async () => {
        const res = ctx.cp.store.governance.decideApproval(approvalId, decision, {
          decidedBy: typeof body.decidedBy === "string" ? body.decidedBy : "local-user",
          note:
            typeof body.note === "string"
              ? body.note
              : typeof body.decisionNote === "string"
                ? body.decisionNote
                : undefined,
        });
        ctx.cp.broadcastEvent({
          id: `evt-dec-${approvalId}`,
          aggregateType: "approval",
          aggregateId: approvalId,
          sequence: 2,
          type: "approval.decided",
          payload: { approval: res.approval, decision },
          occurredAt: res.approval.updatedAt,
        });
        return { body: res, status: 200, resourceType: "approval", resourceId: approvalId };
      });
    },
  ),

  defineBotvisRoute("governance.audit.list", "GET", BOTVIS_HTTP_ROUTES.audit, ({ cp, query }) => {
    const actor = query.get("actor")?.trim().toLowerCase() || "";
    const projectId = query.get("projectId")?.trim() || "";
    const limit = query.get("limit") ? Number(query.get("limit")) : 200;
    const records = cp.store.governance
      .listAuditRecords({
        taskId: query.get("taskId") || undefined,
        action: query.get("action") || undefined,
        limit: Number.isFinite(limit) ? limit : 200,
      })
      .filter((rec) => {
        if (actor && !rec.actor.toLowerCase().includes(actor)) return false;
        if (projectId && rec.projectId !== projectId) return false;
        return true;
      });
    return jsonResponse({ records, audit: records });
  }),

  defineBotvisRoute(
    "governance.memories.list",
    "GET",
    BOTVIS_HTTP_ROUTES.memories,
    ({ cp, query }) => {
      const scope = (query.get("scope") as BotMemoryScope | null) || undefined;
      const projectId = query.get("projectId") || undefined;
      const taskId = query.get("taskId") || undefined;
      const conversationId = query.get("conversationId") || undefined;
      const memories = cp.store.governance.listBotMemories({
        botId: query.get("botId") || undefined,
        scope,
        projectId,
        taskId,
        conversationId,
        includeAll: !scope && !projectId && !taskId && !conversationId,
      });
      return jsonResponse({ memories });
    },
  ),

  defineBotvisRoute(
    "governance.memories.create",
    "POST",
    BOTVIS_HTTP_ROUTES.memories,
    async (ctx) => {
      const body = ctx.readBody<{
        botId?: string | null;
        sourceBotId?: string | null;
        scope?: BotMemoryScope;
        category?: BotMemoryCategory;
        summary?: string;
        recallMode?: BotMemoryRecallMode;
        projectId?: string | null;
        taskId?: string | null;
        conversationId?: string | null;
        sourceRef?: string;
        contentRef?: string;
        content?: string;
        createdBy?: string;
        userLocked?: boolean;
        untrustedInput?: boolean;
        topics?: string[];
        linkedEntityIds?: string[];
      }>();
      if (
        !body.scope ||
        !body.contentRef?.trim() ||
        (body.scope !== "global" && !body.botId?.trim())
      ) {
        throw new ValidationError(
          "Fields 'botId' (for non-global scope), 'scope', and 'contentRef' are required",
        );
      }
      const botId = body.scope === "global" ? null : (body.botId ?? null);
      const scope = body.scope;
      const contentRef = body.contentRef;
      return runWithIdempotency(ctx, "memory.save", async () => {
        const memory = ctx.cp.store.governance.saveBotMemory({
          botId,
          sourceBotId: body.sourceBotId ?? body.botId ?? null,
          scope,
          category: body.category,
          summary: body.summary,
          recallMode: body.recallMode,
          projectId: scope === "global" ? null : (body.projectId ?? null),
          taskId: body.taskId ?? null,
          conversationId: body.conversationId ?? null,
          sourceRef: body.sourceRef?.trim() || "manual",
          contentRef,
          content: typeof body.content === "string" ? body.content : undefined,
          createdBy: typeof body.createdBy === "string" ? body.createdBy : "local-user",
          userLocked: Boolean(body.userLocked),
          untrustedInput: Boolean(body.untrustedInput),
          topics: body.topics,
          linkedEntityIds: body.linkedEntityIds,
        });
        return { body: { memory }, status: 201, resourceType: "bot_memory", resourceId: memory.id };
      });
    },
  ),

  defineBotvisRoute(
    "bots.memories.list",
    "GET",
    BOTVIS_HTTP_ROUTES.botMemories,
    ({ cp, params, query }) => {
      const botId = requireParam(params, "botId");
      if (!cp.store.getBot(botId)) throw new NotFoundError(`Bot "${botId}" not found`);
      const scope = (query.get("scope") as BotMemoryScope | null) || undefined;
      const projectId = query.get("projectId") || undefined;
      const taskId = query.get("taskId") || undefined;
      const conversationId = query.get("conversationId") || undefined;
      const status = (query.get("status") as BotMemoryStatus | null) || undefined;
      const memories = cp.store.governance.listBotMemories({
        botId,
        scope,
        projectId,
        taskId,
        conversationId,
        status,
        includeAll: true,
        includeGlobal: query.get("includeGlobal") !== "false",
        sharedProject: query.get("sharedProject") !== "false",
      });
      return jsonResponse({ memories });
    },
  ),

  defineBotvisRoute("bots.memories.create", "POST", BOTVIS_HTTP_ROUTES.botMemories, async (ctx) => {
    const botId = requireParam(ctx.params, "botId");
    if (!ctx.cp.store.getBot(botId)) throw new NotFoundError(`Bot "${botId}" not found`);
    const body = ctx.readBody<{
      scope?: BotMemoryScope;
      projectId?: string | null;
      taskId?: string | null;
      conversationId?: string | null;
      category?: BotMemoryCategory;
      recallMode?: BotMemoryRecallMode;
      summary?: string;
      sourceRef?: string;
      contentRef?: string;
      content?: string;
      createdBy?: string;
      userLocked?: boolean;
      untrustedInput?: boolean;
      topics?: string[];
      linkedEntityIds?: string[];
    }>();
    const scope: BotMemoryScope = body.scope ?? "bot";
    const content = typeof body.content === "string" ? body.content.trim() : "";
    const contentRef = body.contentRef?.trim() || (content ? `inline:mem` : "");
    if (!content && !contentRef) {
      throw new ValidationError("Field 'content' or 'contentRef' is required");
    }
    return runWithIdempotency(ctx, "bot.memory.create", async () => {
      const memory = ctx.cp.store.governance.saveBotMemory({
        botId: scope === "global" ? null : botId,
        sourceBotId: botId,
        scope,
        projectId: scope === "global" ? null : (body.projectId ?? null),
        taskId: body.taskId ?? null,
        conversationId: body.conversationId ?? null,
        category: body.category,
        recallMode: body.recallMode,
        summary: body.summary,
        sourceRef: body.sourceRef?.trim() || "manual",
        contentRef,
        content: content || undefined,
        createdBy: typeof body.createdBy === "string" ? body.createdBy : "user",
        userLocked: Boolean(body.userLocked),
        untrustedInput: Boolean(body.untrustedInput),
        topics: body.topics,
        linkedEntityIds: body.linkedEntityIds,
      });
      return { body: { memory }, status: 201, resourceType: "bot_memory", resourceId: memory.id };
    });
  }),

  defineBotvisRoute(
    "bots.memories.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.botMemoryById,
    async (ctx) => {
      const botId = requireParam(ctx.params, "botId");
      const memoryId = requireParam(ctx.params, "memoryId");
      const existing = ctx.cp.store.governance.getBotMemory(memoryId);
      const accessible =
        existing &&
        (existing.botId === botId || existing.scope === "global" || existing.scope === "project");
      if (!accessible) {
        throw new NotFoundError(`Memory "${memoryId}" not found for bot "${botId}"`);
      }
      const body = ctx.readBody<{
        content?: string;
        summary?: string;
        category?: BotMemoryCategory;
        recallMode?: BotMemoryRecallMode;
        userLocked?: boolean;
        status?: BotMemoryStatus;
        topics?: string[];
        linkedEntityIds?: string[];
      }>();
      return runWithIdempotency(ctx, "bot.memory.update", async () => {
        const memory = ctx.cp.store.governance.updateBotMemory(memoryId, body, { actor: "user" });
        return { body: { memory }, status: 200, resourceType: "bot_memory", resourceId: memoryId };
      });
    },
  ),

  defineBotvisRoute(
    "bots.memories.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.botMemoryById,
    async (ctx) => {
      const botId = requireParam(ctx.params, "botId");
      const memoryId = requireParam(ctx.params, "memoryId");
      const existing = ctx.cp.store.governance.getBotMemory(memoryId);
      const accessible =
        existing &&
        (existing.botId === botId || existing.scope === "global" || existing.scope === "project");
      if (!accessible) {
        throw new NotFoundError(`Memory "${memoryId}" not found for bot "${botId}"`);
      }
      return runWithIdempotency(ctx, "bot.memory.delete", async () => {
        ctx.cp.store.governance.deleteBotMemory(memoryId, { force: true });
        return {
          body: { ok: true, deletedId: memoryId },
          status: 200,
          resourceType: "bot_memory",
          resourceId: memoryId,
        };
      });
    },
  ),

  defineBotvisRoute(
    "bots.memory-proposals.list",
    "GET",
    BOTVIS_HTTP_ROUTES.botMemoryProposals,
    ({ cp, params, query }) => {
      const botId = requireParam(params, "botId");
      if (!cp.store.getBot(botId)) throw new NotFoundError(`Bot "${botId}" not found`);
      const status = (query.get("status") as MemoryProposalStatus | null) || undefined;
      return jsonResponse({
        proposals: cp.store.governance.listMemoryProposals({ botId, status }),
      });
    },
  ),

  defineBotvisRoute(
    "bots.memory-proposals.create",
    "POST",
    BOTVIS_HTTP_ROUTES.botMemoryProposals,
    async (ctx) => {
      const botId = requireParam(ctx.params, "botId");
      if (!ctx.cp.store.getBot(botId)) throw new NotFoundError(`Bot "${botId}" not found`);
      const body = ctx.readBody<{
        conversationId?: string | null;
        taskId?: string | null;
        action?: MemoryProposalAction;
        targetScope?: MemoryProposalTargetScope;
        targetProjectId?: string | null;
        targetMemoryId?: string | null;
        targetSkillId?: string | null;
        proposedContent?: string;
        proposedSummary?: string | null;
        proposedSkillName?: string | null;
        category?: BotMemoryCategory;
        reason?: string;
      }>();
      if (!body.action || !body.targetScope || typeof body.proposedContent !== "string") {
        throw new ValidationError(
          "Fields 'action', 'targetScope', and 'proposedContent' are required",
        );
      }
      const action = body.action;
      const targetScope = body.targetScope;
      const proposedContent = body.proposedContent;
      return runWithIdempotency(ctx, "bot.memory_proposal.create", async () => {
        const proposal = ctx.cp.store.governance.createMemoryProposal({
          botId,
          conversationId: body.conversationId ?? null,
          taskId: body.taskId ?? null,
          action,
          targetScope,
          targetProjectId: body.targetProjectId ?? null,
          targetMemoryId: body.targetMemoryId ?? null,
          targetSkillId: body.targetSkillId ?? null,
          proposedContent,
          proposedSummary: body.proposedSummary ?? null,
          proposedSkillName: body.proposedSkillName ?? null,
          category: body.category,
          reason: body.reason ?? "",
        });
        return {
          body: { proposal },
          status: 201,
          resourceType: "memory_proposal",
          resourceId: proposal.id,
        };
      });
    },
  ),

  defineBotvisRoute(
    "bots.memory-proposals.resolve",
    "POST",
    BOTVIS_HTTP_ROUTES.botMemoryProposalResolve,
    async (ctx) => {
      const botId = requireParam(ctx.params, "botId");
      const proposalId = requireParam(ctx.params, "proposalId");
      const existing = ctx.cp.store.governance.getMemoryProposal(proposalId);
      if (!existing || existing.botId !== botId) {
        throw new NotFoundError(`Memory proposal "${proposalId}" not found for bot "${botId}"`);
      }
      const body = ctx.readBody<{
        decision?: "accept" | "reject" | "edit";
        editedContent?: string;
        editedSummary?: string;
        editedSkillName?: string;
        editedCategory?: BotMemoryCategory;
        editedRecallMode?: BotMemoryRecallMode;
        editedTargetScope?: MemoryProposalTargetScope;
        editedTargetProjectId?: string | null;
      }>();
      if (body.decision !== "accept" && body.decision !== "reject" && body.decision !== "edit") {
        throw new ValidationError("Field 'decision' must be 'accept', 'reject', or 'edit'");
      }
      if (
        body.editedRecallMode !== undefined &&
        body.editedRecallMode !== "auto" &&
        body.editedRecallMode !== "always" &&
        body.editedRecallMode !== "on_demand"
      ) {
        throw new ValidationError(
          "Field 'editedRecallMode' must be 'auto', 'always', or 'on_demand'",
        );
      }
      const decision = body.decision;
      return runWithIdempotency(ctx, "bot.memory_proposal.resolve", async () => {
        const res = ctx.cp.store.governance.resolveMemoryProposal(proposalId, {
          decision,
          editedContent: body.editedContent,
          editedSummary: body.editedSummary,
          editedSkillName: body.editedSkillName,
          editedCategory: body.editedCategory,
          editedRecallMode: body.editedRecallMode,
          editedTargetScope: body.editedTargetScope,
          editedTargetProjectId: body.editedTargetProjectId,
        });
        if (res.memory) {
          ctx.cp.publishDomainEvent("memory", res.memory.id, "memory.saved", {
            memory: res.memory,
          });
        }
        if (res.skill) ctx.cp.assetMirror.writeSkill(res.skill);
        ctx.cp.publishDomainEvent("memory_proposal", proposalId, "memory_proposal.resolved", {
          proposal: res.proposal,
        });
        return {
          body: res,
          status: 200,
          resourceType: "memory_proposal",
          resourceId: proposalId,
        };
      });
    },
  ),

  defineBotvisRoute("bots.skills.list", "GET", BOTVIS_HTTP_ROUTES.botSkills, ({ cp, params }) => {
    const botId = requireParam(params, "botId");
    if (!cp.store.getBot(botId)) throw new NotFoundError(`Bot "${botId}" not found`);
    return jsonResponse({ skills: listBotSkillsForClient(cp, botId) });
  }),

  defineBotvisRoute("bots.skills.create", "POST", BOTVIS_HTTP_ROUTES.botSkills, async (ctx) => {
    const botId = requireParam(ctx.params, "botId");
    if (!ctx.cp.store.getBot(botId)) throw new NotFoundError(`Bot "${botId}" not found`);
    const body = ctx.readBody<{
      name?: string;
      description?: string;
      version?: string;
      triggers?: string[];
      contentRef?: string;
      content?: string;
      parameters?: Record<string, string>;
      secretRefs?: string[];
      enabled?: boolean;
    }>();
    if (!body.name?.trim() || typeof body.content !== "string") {
      throw new ValidationError("Fields 'name' and 'content' are required");
    }
    const name = body.name;
    const content = body.content;
    return runWithIdempotency(ctx, "bot.skill.create", async () => {
      const skill = ctx.cp.store.governance.saveBotSkill({
        botId,
        name,
        description: body.description,
        version: body.version,
        triggers: body.triggers,
        contentRef: body.contentRef,
        content,
        parameters: body.parameters,
        secretRefs: body.secretRefs,
        enabled: body.enabled,
      });
      ctx.cp.assetMirror.writeSkill(skill);
      ctx.cp.publishDomainEvent("bot", botId, "bot.skill_changed", { botId });
      return { body: { skill }, status: 201, resourceType: "bot_skill", resourceId: skill.id };
    });
  }),

  defineBotvisRoute("bots.skills.update", "PATCH", BOTVIS_HTTP_ROUTES.botSkillById, async (ctx) => {
    const botId = requireParam(ctx.params, "botId");
    const skillId = requireParam(ctx.params, "skillId");
    const existing = ctx.cp.store.governance.getBotSkill(skillId);
    if (!existing || existing.botId !== botId) {
      throw new NotFoundError(`Skill "${skillId}" not found for bot "${botId}"`);
    }
    const body = ctx.readBody<Record<string, unknown>>();
    return runWithIdempotency(ctx, "bot.skill.update", async () => {
      const skill = ctx.cp.store.governance.updateBotSkill(skillId, body);
      ctx.cp.assetMirror.writeSkill(skill);
      ctx.cp.publishDomainEvent("bot", botId, "bot.skill_changed", { botId });
      return { body: { skill }, status: 200, resourceType: "bot_skill", resourceId: skillId };
    });
  }),

  defineBotvisRoute(
    "bots.skills.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.botSkillById,
    async (ctx) => {
      const botId = requireParam(ctx.params, "botId");
      const skillId = requireParam(ctx.params, "skillId");
      const existing = ctx.cp.store.governance.getBotSkill(skillId);
      if (!existing || existing.botId !== botId) {
        throw new NotFoundError(`Skill "${skillId}" not found for bot "${botId}"`);
      }
      return runWithIdempotency(ctx, "bot.skill.delete", async () => {
        ctx.cp.store.governance.deleteBotSkill(skillId);
        ctx.cp.assetMirror.removeSkill(botId, skillId);
        ctx.cp.publishDomainEvent("bot", botId, "bot.skill_changed", { botId });
        return {
          body: { ok: true, deletedId: skillId },
          status: 200,
          resourceType: "bot_skill",
          resourceId: skillId,
        };
      });
    },
  ),

  defineBotvisRoute(
    "bots.context.preview",
    "POST",
    BOTVIS_HTTP_ROUTES.botContextPreview,
    ({ cp, params, readBody }) => {
      const botId = requireParam(params, "botId");
      const bot = cp.store.getBot(botId);
      if (!bot) throw new NotFoundError(`Bot "${botId}" not found`);
      const body = readBody<{
        projectId?: string | null;
        conversationId?: string | null;
        taskId?: string | null;
        userMessage?: string;
      }>();
      const safeBot = isStoreProtectedBot(cp, bot) ? { ...bot, instructions: "" } : bot;
      const context = cp.contextAssembler.assemble({
        bot: safeBot,
        allowedProjectIds: new Set(cp.store.resolveBotManagedProjects(bot).map((p) => p.id)),
        projectId: body.projectId ?? null,
        conversationId: body.conversationId ?? null,
        taskId: body.taskId ?? null,
        userMessage: body.userMessage,
      });
      return jsonResponse({ context });
    },
  ),

  defineBotvisRoute(
    "bots.conflicts.resolve",
    "POST",
    BOTVIS_HTTP_ROUTES.botConflictsResolve,
    async (ctx) => {
      const botId = requireParam(ctx.params, "botId");
      if (!ctx.cp.store.getBot(botId)) throw new NotFoundError(`Bot "${botId}" not found`);
      const body = ctx.readBody<{
        choice?: ConflictResolutionChoice;
        memoryId?: string | null;
        skillId?: string | null;
        conversationId?: string | null;
        taskId?: string | null;
        note?: string;
      }>();
      if (
        body.choice !== "prefer_memory_update_skill" &&
        body.choice !== "prefer_skill_update_memory" &&
        body.choice !== "keep_both_once"
      ) {
        throw new ValidationError(
          "Field 'choice' must be 'prefer_memory_update_skill', 'prefer_skill_update_memory', or 'keep_both_once'",
        );
      }
      const choice = body.choice;
      return runWithIdempotency(ctx, "bot.conflict.resolve", async () => {
        const res = ctx.cp.contextAssembler.resolveConflict({
          botId,
          choice,
          memoryId: body.memoryId ?? null,
          skillId: body.skillId ?? null,
          conversationId: body.conversationId ?? null,
          taskId: body.taskId ?? null,
          note: body.note,
        });
        if (res.updatedSkill) ctx.cp.assetMirror.writeSkill(res.updatedSkill);
        return { body: res, status: 200, resourceType: "conflict_resolution" };
      });
    },
  ),

  defineBotvisRoute("governance.events.list", "GET", BOTVIS_HTTP_ROUTES.events, ({ cp, query }) => {
    const sinceRaw = query.get("since") ?? query.get("afterGlobalSeq");
    const afterGlobalSeq =
      sinceRaw && Number.isFinite(Number(sinceRaw)) ? Number(sinceRaw) : undefined;
    return jsonResponse({
      events: cp.store.events.list({
        aggregateType: query.get("aggregateType") || undefined,
        aggregateId: query.get("aggregateId") || undefined,
        afterGlobalSeq,
      }),
    });
  }),

  defineBotvisRoute(
    "governance.notifications.list",
    "GET",
    BOTVIS_HTTP_ROUTES.notifications,
    ({ cp }) => jsonResponse({ notifications: cp.listNotifications() }),
  ),

  defineBotvisRoute(
    "governance.projections.rebuild",
    "POST",
    BOTVIS_HTTP_ROUTES.projectionsRebuild,
    async (ctx) =>
      runWithIdempotency(ctx, "projections.rebuild", async () => {
        const counts = ctx.cp.store.rebuildProjections();
        return {
          body: {
            ok: true,
            replayedEvents: counts.replayedEvents,
            counts,
            message: `Rebuilt projections from ${counts.replayedEvents} events`,
          },
          status: 200,
        };
      }),
  ),

  defineBotvisRoute(
    "governance.backup.export",
    "POST",
    BOTVIS_HTTP_ROUTES.backupExport,
    async (ctx) =>
      runWithIdempotency(ctx, "backup.export", async () => {
        const bundle = await ctx.cp.exportBackup();
        return { body: bundle, status: 200, resourceType: "backup" };
      }),
  ),

  defineBotvisRoute(
    "governance.backup.restore",
    "POST",
    BOTVIS_HTTP_ROUTES.backupRestore,
    async (ctx) => {
      const body = ctx.readBody<{
        bundle?: ExecutionBackupBundle;
        validatePaths?: boolean;
        format?: string;
      }>();
      const bundle =
        body.bundle ??
        (body.format === "botvis-backup-v1" ? (body as unknown as ExecutionBackupBundle) : null);
      if (!bundle) throw new ValidationError("Field 'bundle' is required");
      return runWithIdempotency(ctx, "backup.restore", async () => {
        const report = await ctx.cp.restoreBackup(bundle, { validatePaths: body.validatePaths });
        return { body: { report }, status: 200, resourceType: "backup" };
      });
    },
  ),

  defineBotvisRoute(
    "governance.artifacts.get",
    "GET",
    BOTVIS_HTTP_ROUTES.artifactById,
    async ({ cp, params }) => {
      const artifactId = requireParam(params, "artifactId");
      const rec = await cp.artifacts.getRecord(artifactId);
      if (rec) {
        const buf = await cp.artifacts.readBuffer(artifactId);
        if (!buf) throw new NotFoundError(`Artifact "${artifactId}" payload not found`);
        return HttpServerResponse.uint8Array(new Uint8Array(buf), {
          status: 200,
          contentType: rec.mimeType,
          headers: {
            "cache-control": "private, max-age=3600",
            "x-content-type-options": "nosniff",
          },
        });
      }
      const execArtifact = cp.orchestrator.getArtifact(artifactId);
      if (!execArtifact) throw new NotFoundError(`Artifact "${artifactId}" not found`);
      const contentType =
        execArtifact.kind === "handoff_context"
          ? "application/json; charset=utf-8"
          : "text/plain; charset=utf-8";
      return HttpServerResponse.text(execArtifact.content, {
        status: 200,
        contentType,
        headers: { "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" },
      });
    },
  ),
];
