// @effect-diagnostics globalDate:off
import {
  BOTVIS_HTTP_ROUTES,
  type BotMemoryCategory,
  type BotMemoryRecallMode,
  type BotMemoryStatus,
  type MemoryEntityLinkRole,
  type MemoryProposalStatus,
  type MemoryProposalTargetScope,
  type OntologyEntityKind,
  type OntologyEntityRefType,
  type OntologyOrigin,
  type OntologyRelationType,
} from "@botvis/contracts";
import type { HttpRouteContribution } from "../../../apps/server/src/extensionApi.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import {
  defineBotvisRoute,
  jsonResponse,
  requireParam,
  runWithIdempotency,
} from "./httpHelpers.ts";

const VALID_ENTITY_KINDS = new Set<string>([
  "project",
  "product_line",
  "environment",
  "conversation",
  "decision",
  "bot",
  "concept",
]);

const VALID_RELATION_TYPES = new Set<string>([
  "depends_on",
  "belongs_to",
  "deploys_to",
  "consumes_api",
  "shares_infra",
  "replaces",
  "continues",
  "discusses",
  "decided_in",
  "supersedes",
  "references",
  "manages",
  "related_to",
]);

const VALID_SESSION_RELATION_TYPES = new Set<string>(["continues", "supersedes", "references"]);

export const BOTVIS_ONTOLOGY_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  defineBotvisRoute(
    "memories.history.get",
    "GET",
    BOTVIS_HTTP_ROUTES.memoryHistoryOptimization,
    ({ cp }) => jsonResponse(cp.memoryHistory.status()),
  ),
  defineBotvisRoute(
    "memories.history.control",
    "POST",
    BOTVIS_HTTP_ROUTES.memoryHistoryOptimization,
    async (ctx) => {
      const { action } = ctx.readBody<{ action?: unknown }>();
      if (action !== "resume" && action !== "rollback")
        throw new ValidationError("Invalid history action");
      return runWithIdempotency(ctx, "memory_history." + action, async () => ({
        body: ctx.cp.memoryHistory.control(action),
        status: 200,
        resourceType: "memory_history",
        resourceId: "v1",
      }));
    },
  ),
  defineBotvisRoute(
    "memories.global.list",
    "GET",
    BOTVIS_HTTP_ROUTES.globalMemories,
    ({ cp, query }) => {
      const status = (query.get("status") as BotMemoryStatus | null) || undefined;
      const memories = cp.store.governance.listBotMemories({
        scope: "global",
        status,
      });
      const proposals = cp.store.governance
        .listMemoryProposals({ status: "pending" })
        .filter((p) => p.targetScope === "global");
      return jsonResponse({ memories, proposals });
    },
  ),

  defineBotvisRoute(
    "memories.global.create",
    "POST",
    BOTVIS_HTTP_ROUTES.globalMemories,
    async (ctx) => {
      const body = ctx.readBody<{
        sourceBotId?: string | null;
        botId?: string | null;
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
      const content = typeof body.content === "string" ? body.content.trim() : "";
      const contentRef = body.contentRef?.trim() || (content ? "inline:global-mem" : "");
      if (!content && !contentRef) {
        throw new ValidationError("Field 'content' or 'contentRef' is required");
      }
      return runWithIdempotency(ctx, "memory.global.create", async () => {
        const memory = ctx.cp.store.governance.saveBotMemory({
          botId: null,
          sourceBotId: body.sourceBotId ?? body.botId ?? null,
          scope: "global",
          projectId: null,
          taskId: null,
          conversationId: null,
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
        ctx.cp.publishDomainEvent("memory", memory.id, "memory.saved", { memory });
        return {
          body: { memory },
          status: 201,
          resourceType: "bot_memory",
          resourceId: memory.id,
        };
      });
    },
  ),

  defineBotvisRoute(
    "memories.by-id.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.memoryById,
    async (ctx) => {
      const memoryId = requireParam(ctx.params, "memoryId");
      const existing = ctx.cp.store.governance.getBotMemory(memoryId);
      if (!existing) throw new NotFoundError(`Memory "${memoryId}" not found`);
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
      return runWithIdempotency(ctx, "memory.update", async () => {
        const memory = ctx.cp.store.governance.updateBotMemory(memoryId, body, { actor: "user" });
        ctx.cp.publishDomainEvent("memory", memory.id, "memory.updated", { memory });
        return {
          body: { memory },
          status: 200,
          resourceType: "bot_memory",
          resourceId: memoryId,
        };
      });
    },
  ),

  defineBotvisRoute(
    "memories.by-id.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.memoryById,
    async (ctx) => {
      const memoryId = requireParam(ctx.params, "memoryId");
      const existing = ctx.cp.store.governance.getBotMemory(memoryId);
      if (!existing) throw new NotFoundError(`Memory "${memoryId}" not found`);
      return runWithIdempotency(ctx, "memory.delete", async () => {
        ctx.cp.store.governance.deleteBotMemory(memoryId, { force: true });
        ctx.cp.publishDomainEvent("memory", memoryId, "memory.deleted", {
          memoryId,
          scope: existing.scope,
        });
        return {
          body: { ok: true, deletedId: memoryId },
          status: 200,
          resourceType: "bot_memory",
          resourceId: memoryId,
        };
      });
    },
  ),

  defineBotvisRoute("memories.revert", "POST", BOTVIS_HTTP_ROUTES.memoryRevert, async (ctx) => {
    const memoryId = requireParam(ctx.params, "memoryId");
    const existing = ctx.cp.store.governance.getBotMemory(memoryId);
    if (!existing) throw new NotFoundError(`Memory "${memoryId}" not found`);
    return runWithIdempotency(ctx, "memory.revert", async () => {
      const result = ctx.cp.store.governance.revertBotMemory(memoryId, { actor: "user" });
      ctx.cp.publishDomainEvent("memory", result.revertedMemory.id, "memory.updated", {
        memory: result.revertedMemory,
      });
      if (result.restoredMemory) {
        ctx.cp.publishDomainEvent("memory", result.restoredMemory.id, "memory.updated", {
          memory: result.restoredMemory,
        });
      }
      return {
        body: {
          revertedMemory: result.revertedMemory,
          restoredMemory: result.restoredMemory,
        },
        status: 200,
        resourceType: "bot_memory",
        resourceId: memoryId,
      };
    });
  }),

  defineBotvisRoute("memories.promote", "POST", BOTVIS_HTTP_ROUTES.memoryPromote, async (ctx) => {
    const memoryId = requireParam(ctx.params, "memoryId");
    const existing = ctx.cp.store.governance.getBotMemory(memoryId);
    if (!existing) throw new NotFoundError(`Memory "${memoryId}" not found`);
    const body = ctx.readBody<{
      targetScope?: "global" | "project";
      targetProjectId?: string | null;
      createProposal?: boolean;
      botId?: string | null;
      reason?: string;
    }>();
    if (body.targetScope !== "global" && body.targetScope !== "project") {
      throw new ValidationError("Field 'targetScope' must be 'global' or 'project'");
    }
    const targetScope = body.targetScope;
    return runWithIdempotency(ctx, "memory.promote", async () => {
      const result = ctx.cp.store.governance.promoteBotMemory(memoryId, {
        targetScope,
        targetProjectId: body.targetProjectId ?? null,
        createProposal: Boolean(body.createProposal),
        botId: body.botId ?? existing.botId ?? null,
        reason: typeof body.reason === "string" ? body.reason : undefined,
        actor: "user",
      });
      if (result.memory) {
        ctx.cp.publishDomainEvent("memory", result.memory.id, "memory.saved", {
          memory: result.memory,
        });
      }
      if (result.proposal) {
        ctx.cp.publishDomainEvent(
          "memory_proposal",
          result.proposal.id,
          "memory_proposal.created",
          {
            proposal: result.proposal,
          },
        );
      }
      return {
        body: { memory: result.memory, proposal: result.proposal },
        status: 200,
        resourceType: "bot_memory",
        resourceId: result.memory?.id ?? result.proposal?.id ?? memoryId,
      };
    });
  }),

  defineBotvisRoute(
    "memory-proposals.all.list",
    "GET",
    BOTVIS_HTTP_ROUTES.memoryProposalsAll,
    ({ cp, query }) => {
      const status = (query.get("status") as MemoryProposalStatus | null) || undefined;
      const targetScope =
        (query.get("targetScope") as MemoryProposalTargetScope | null) || undefined;
      const botId = query.get("botId") || undefined;
      const proposals = cp.store.governance
        .listMemoryProposals({ botId, status })
        .filter((p) => (!targetScope ? true : p.targetScope === targetScope));
      return jsonResponse({ proposals });
    },
  ),

  defineBotvisRoute(
    "memory-proposals.global.resolve",
    "POST",
    BOTVIS_HTTP_ROUTES.memoryProposalResolveGlobal,
    async (ctx) => {
      const proposalId = requireParam(ctx.params, "proposalId");
      const existing = ctx.cp.store.governance.getMemoryProposal(proposalId);
      if (!existing) throw new NotFoundError(`Memory proposal "${proposalId}" not found`);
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
      return runWithIdempotency(ctx, "memory_proposal.resolve", async () => {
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
        if (res.skill) {
          ctx.cp.assetMirror.writeSkill(res.skill);
        }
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

  defineBotvisRoute(
    "ontology.graph.get",
    "GET",
    BOTVIS_HTTP_ROUTES.ontologyGraph,
    ({ cp, query }) => {
      const projects = cp.store.listProjects();
      const bots = cp.store.listBots();
      const needsProjectSync =
        projects.length > 0 && cp.store.ontology.listEntities({ kind: "project" }).length === 0;
      const needsBotSync =
        bots.length > 0 && cp.store.ontology.listEntities({ kind: "bot" }).length === 0;
      if (needsProjectSync || needsBotSync) {
        cp.store.ontology.syncNativeEntities({
          projects,
          bots,
          conversations: cp.store.inbox.listConversations(),
        });
      }
      const kindParam = query.get("kind") || undefined;
      const kind =
        kindParam && VALID_ENTITY_KINDS.has(kindParam)
          ? (kindParam as OntologyEntityKind)
          : undefined;
      const graph = cp.store.ontology.getGraphSnapshot({
        kind,
        projectId: query.get("projectId") || undefined,
        botId: query.get("botId") || undefined,
        q: query.get("q") || undefined,
      });
      return jsonResponse(graph);
    },
  ),

  defineBotvisRoute("ontology.discover", "POST", BOTVIS_HTTP_ROUTES.ontologyDiscover, async (ctx) =>
    runWithIdempotency(ctx, "ontology.discover", async () => {
      const result = ctx.cp.discoverAndSyncOntology();
      return {
        body: result,
        status: 200,
        resourceType: "ontology",
      };
    }),
  ),

  defineBotvisRoute(
    "ontology.entities.list",
    "GET",
    BOTVIS_HTTP_ROUTES.ontologyEntities,
    ({ cp, query }) => {
      const kindParam = query.get("kind") || undefined;
      const kind =
        kindParam && VALID_ENTITY_KINDS.has(kindParam)
          ? (kindParam as OntologyEntityKind)
          : undefined;
      const refType = (query.get("refType") as OntologyEntityRefType | null) || undefined;
      const statusParam = query.get("status");
      const status =
        statusParam === "active" || statusParam === "archived" ? statusParam : undefined;
      const entities = cp.store.ontology.listEntities({
        ownerId: query.get("ownerId") || undefined,
        kind,
        refType,
        status,
        q: query.get("q") || undefined,
      });
      return jsonResponse({ entities });
    },
  ),

  defineBotvisRoute(
    "ontology.entities.create",
    "POST",
    BOTVIS_HTTP_ROUTES.ontologyEntities,
    async (ctx) => {
      const body = ctx.readBody<{
        id?: string;
        ownerId?: string;
        kind?: OntologyEntityKind;
        refType?: OntologyEntityRefType | null;
        refId?: string | null;
        name?: string;
        summary?: string;
        tags?: string[];
        metadata?: Record<string, unknown>;
        origin?: OntologyOrigin;
        status?: "active" | "archived";
        dedupeByName?: boolean;
      }>();
      if (!body.kind || !VALID_ENTITY_KINDS.has(body.kind)) {
        throw new ValidationError(`Invalid or missing entity 'kind'`);
      }
      if (typeof body.name !== "string" || !body.name.trim()) {
        throw new ValidationError("Field 'name' is required");
      }
      const kind = body.kind;
      const name = body.name.trim();
      return runWithIdempotency(ctx, "ontology.entity.upsert", async () => {
        const entity = ctx.cp.store.ontology.upsertEntity({
          id: body.id,
          ownerId: body.ownerId,
          kind,
          refType: body.refType ?? null,
          refId: body.refId ?? null,
          name,
          summary: body.summary,
          tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
          metadata: body.metadata,
          origin: body.origin ?? "manual",
          status: body.status,
          dedupeByName: body.dedupeByName,
        });
        ctx.cp.publishDomainEvent("ontology", entity.id, "ontology.entity_upserted", { entity });
        return {
          body: { entity },
          status: 201,
          resourceType: "ontology_entity",
          resourceId: entity.id,
        };
      });
    },
  ),

  defineBotvisRoute(
    "ontology.entities.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.ontologyEntityById,
    async (ctx) => {
      const entityId = requireParam(ctx.params, "entityId");
      if (!ctx.cp.store.ontology.getEntity(entityId)) {
        throw new NotFoundError(`Ontology entity "${entityId}" not found`);
      }
      const body = ctx.readBody<{
        name?: string;
        summary?: string;
        tags?: string[];
        metadata?: Record<string, unknown>;
        status?: "active" | "archived";
      }>();
      return runWithIdempotency(ctx, "ontology.entity.update", async () => {
        const entity = ctx.cp.store.ontology.updateEntity(entityId, {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.summary !== undefined ? { summary: body.summary } : {}),
          ...(Array.isArray(body.tags) ? { tags: body.tags.map(String) } : {}),
          ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
        });
        ctx.cp.publishDomainEvent("ontology", entity.id, "ontology.entity_updated", { entity });
        return {
          body: { entity },
          status: 200,
          resourceType: "ontology_entity",
          resourceId: entityId,
        };
      });
    },
  ),

  defineBotvisRoute(
    "ontology.entities.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.ontologyEntityById,
    async (ctx) => {
      const entityId = requireParam(ctx.params, "entityId");
      return runWithIdempotency(ctx, "ontology.entity.delete", async () => {
        const deleted = ctx.cp.store.ontology.deleteEntity(entityId);
        if (!deleted) throw new NotFoundError(`Ontology entity "${entityId}" not found`);
        ctx.cp.publishDomainEvent("ontology", entityId, "ontology.entity_deleted", { entityId });
        return {
          body: { ok: true, deletedId: entityId },
          status: 200,
          resourceType: "ontology_entity",
          resourceId: entityId,
        };
      });
    },
  ),

  defineBotvisRoute(
    "ontology.entities.detail",
    "GET",
    BOTVIS_HTTP_ROUTES.ontologyEntityDetail,
    ({ cp, params }) => {
      const entityId = requireParam(params, "entityId");
      const detail = cp.store.ontology.getEntityDetail(entityId);
      if (!detail) throw new NotFoundError(`Ontology entity "${entityId}" not found`);
      return jsonResponse(detail);
    },
  ),

  defineBotvisRoute(
    "ontology.relations.create",
    "POST",
    BOTVIS_HTTP_ROUTES.ontologyRelations,
    async (ctx) => {
      const body = ctx.readBody<{
        id?: string;
        ownerId?: string;
        sourceEntityId?: string;
        targetEntityId?: string;
        relationType?: OntologyRelationType;
        label?: string;
        confidence?: number;
        origin?: OntologyOrigin;
        sourceRef?: string | null;
        metadata?: Record<string, unknown>;
        status?: "active" | "archived";
      }>();
      if (!body.sourceEntityId?.trim() || !body.targetEntityId?.trim()) {
        throw new ValidationError("Fields 'sourceEntityId' and 'targetEntityId' are required");
      }
      if (!body.relationType || !VALID_RELATION_TYPES.has(body.relationType)) {
        throw new ValidationError("Invalid or missing 'relationType'");
      }
      const sourceEntityId = body.sourceEntityId.trim();
      const targetEntityId = body.targetEntityId.trim();
      const relationType = body.relationType;
      return runWithIdempotency(ctx, "ontology.relation.upsert", async () => {
        const relation = ctx.cp.store.ontology.upsertRelation({
          id: body.id,
          ownerId: body.ownerId,
          sourceEntityId,
          targetEntityId,
          relationType,
          label: body.label,
          confidence: body.confidence,
          origin: body.origin ?? "manual",
          sourceRef: body.sourceRef ?? null,
          metadata: body.metadata,
          status: body.status,
        });
        ctx.cp.publishDomainEvent("ontology", relation.id, "ontology.relation_upserted", {
          relation,
        });
        return {
          body: { relation },
          status: 201,
          resourceType: "ontology_relation",
          resourceId: relation.id,
        };
      });
    },
  ),

  defineBotvisRoute(
    "ontology.relations.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.ontologyRelationById,
    async (ctx) => {
      const relationId = requireParam(ctx.params, "relationId");
      return runWithIdempotency(ctx, "ontology.relation.delete", async () => {
        const deleted = ctx.cp.store.ontology.deleteRelation(relationId);
        if (!deleted) throw new NotFoundError(`Ontology relation "${relationId}" not found`);
        ctx.cp.publishDomainEvent("ontology", relationId, "ontology.relation_deleted", {
          relationId,
        });
        return {
          body: { ok: true, deletedId: relationId },
          status: 200,
          resourceType: "ontology_relation",
          resourceId: relationId,
        };
      });
    },
  ),

  defineBotvisRoute(
    "ontology.memory-links.create",
    "POST",
    BOTVIS_HTTP_ROUTES.ontologyMemoryLinks,
    async (ctx) => {
      const body = ctx.readBody<{
        memoryId?: string;
        entityId?: string;
        role?: MemoryEntityLinkRole;
      }>();
      if (!body.memoryId?.trim() || !body.entityId?.trim()) {
        throw new ValidationError("Fields 'memoryId' and 'entityId' are required");
      }
      const memoryId = body.memoryId.trim();
      const entityId = body.entityId.trim();
      return runWithIdempotency(ctx, "ontology.memory_link.create", async () => {
        const link = ctx.cp.store.ontology.linkMemoryToEntity(memoryId, entityId, body.role);
        return {
          body: { link },
          status: 201,
          resourceType: "memory_entity_link",
          resourceId: `${memoryId}:${entityId}`,
        };
      });
    },
  ),

  defineBotvisRoute(
    "ontology.memory-links.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.ontologyMemoryLinks,
    async (ctx) => {
      const body = ctx.readBody<{ memoryId?: string; entityId?: string }>();
      const memoryId = (body.memoryId ?? ctx.query.get("memoryId") ?? "").trim();
      const entityId = (body.entityId ?? ctx.query.get("entityId") ?? "").trim();
      if (!memoryId || !entityId) {
        throw new ValidationError("Fields 'memoryId' and 'entityId' are required");
      }
      return runWithIdempotency(ctx, "ontology.memory_link.delete", async () => {
        const unlinked = ctx.cp.store.ontology.unlinkMemoryFromEntity(memoryId, entityId);
        return {
          body: { ok: true, unlinked, memoryId, entityId },
          status: 200,
          resourceType: "memory_entity_link",
          resourceId: `${memoryId}:${entityId}`,
        };
      });
    },
  ),

  defineBotvisRoute(
    "ontology.sessions.link",
    "POST",
    BOTVIS_HTTP_ROUTES.ontologySessionsLink,
    async (ctx) => {
      const body = ctx.readBody<{
        sourceConversationId?: string;
        targetConversationId?: string;
        relationType?: "continues" | "supersedes" | "references";
        label?: string;
        sourceRef?: string | null;
        conversationId?: string;
        title?: string;
        summary?: string;
        projectId?: string | null;
        botId?: string | null;
        continuesConversationId?: string | null;
        memoryId?: string | null;
      }>();

      if (body.sourceConversationId?.trim() && body.targetConversationId?.trim()) {
        const relationType = body.relationType ?? "continues";
        if (!VALID_SESSION_RELATION_TYPES.has(relationType)) {
          throw new ValidationError(
            "Field 'relationType' must be 'continues', 'supersedes', or 'references'",
          );
        }
        const sourceConversationId = body.sourceConversationId.trim();
        const targetConversationId = body.targetConversationId.trim();
        return runWithIdempotency(ctx, "ontology.sessions.link", async () => {
          const relation = ctx.cp.store.ontology.linkSessions({
            sourceConversationId,
            targetConversationId,
            relationType,
            label: body.label,
            sourceRef: body.sourceRef ?? null,
          });
          ctx.cp.publishDomainEvent("ontology", relation.id, "ontology.relation_upserted", {
            relation,
          });
          return {
            body: { relation },
            status: 201,
            resourceType: "ontology_relation",
            resourceId: relation.id,
          };
        });
      }

      if (body.conversationId?.trim() && body.title?.trim()) {
        const conversationId = body.conversationId.trim();
        const title = body.title.trim();
        return runWithIdempotency(ctx, "ontology.sessions.decision", async () => {
          const recorded = ctx.cp.store.ontology.recordSessionDecision({
            conversationId,
            title,
            summary: body.summary?.trim() || title,
            projectId: body.projectId ?? null,
            botId: body.botId ?? null,
            continuesConversationId: body.continuesConversationId ?? null,
            memoryId: body.memoryId ?? null,
          });
          ctx.cp.publishDomainEvent(
            "ontology",
            recorded.decisionEntity.id,
            "ontology.decision_recorded",
            {
              conversationEntity: recorded.conversationEntity,
              decisionEntity: recorded.decisionEntity,
              relations: recorded.relations,
            },
          );
          return {
            body: recorded,
            status: 201,
            resourceType: "ontology_entity",
            resourceId: recorded.decisionEntity.id,
          };
        });
      }

      throw new ValidationError(
        "Provide either ('sourceConversationId' & 'targetConversationId') or ('conversationId' & 'title')",
      );
    },
  ),
];
