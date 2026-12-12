// @effect-diagnostics globalDate:off
import type * as NodeSqlite from "node:sqlite";
import type { GovernanceStore } from "./governance-store.ts";
import { id } from "./id.ts";
import { parseJson, type BotvisDatabase, type EventLogStore } from "./projection-db.ts";
import type {
  BotMemoryEntry,
  BotProfile,
  Conversation,
  MemoryEntityLink,
  MemoryEntityLinkRole,
  OntologyEntity,
  OntologyEntityDetail,
  OntologyEntityKind,
  OntologyEntityRefType,
  OntologyGraphSnapshot,
  OntologyOrigin,
  OntologyRelation,
  OntologyRelationType,
  ProjectInstance,
} from "./types.ts";

export interface UpsertOntologyEntityInput {
  id?: string | undefined;
  ownerId?: string | undefined;
  kind: OntologyEntityKind;
  refType?: OntologyEntityRefType | null | undefined;
  refId?: string | null | undefined;
  name: string;
  summary?: string | undefined;
  tags?: string[] | undefined;
  metadata?: Record<string, unknown> | undefined;
  origin?: OntologyOrigin | undefined;
  status?: "active" | "archived" | undefined;
  dedupeByName?: boolean | undefined;
}

export interface ListOntologyEntitiesFilter {
  ownerId?: string | undefined;
  kind?: OntologyEntityKind | undefined;
  refType?: OntologyEntityRefType | undefined;
  status?: "active" | "archived" | undefined;
  q?: string | undefined;
}

export type UpdateOntologyEntityPatch = Partial<
  Pick<OntologyEntity, "name" | "summary" | "tags" | "metadata" | "status">
>;

export interface UpsertOntologyRelationInput {
  id?: string | undefined;
  ownerId?: string | undefined;
  sourceEntityId: string;
  targetEntityId: string;
  relationType: OntologyRelationType;
  label?: string | undefined;
  confidence?: number | undefined;
  origin?: OntologyOrigin | undefined;
  sourceRef?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
  status?: "active" | "archived" | undefined;
}

export interface ListOntologyRelationsFilter {
  entityId?: string | undefined;
  sourceEntityId?: string | undefined;
  targetEntityId?: string | undefined;
  relationType?: OntologyRelationType | undefined;
  status?: "active" | "archived" | undefined;
}

export interface SyncNativeEntitiesInput {
  projects: ProjectInstance[];
  bots: BotProfile[];
  conversations: Conversation[];
}

export interface RecordSessionDecisionInput {
  conversationId: string;
  botId?: string | null | undefined;
  projectId?: string | null | undefined;
  title: string;
  summary: string;
  continuesConversationId?: string | null | undefined;
  memoryId?: string | null | undefined;
}

export interface LinkSessionsInput {
  sourceConversationId: string;
  targetConversationId: string;
  relationType: "continues" | "supersedes" | "references";
  label?: string | undefined;
  sourceRef?: string | null | undefined;
}

export interface RelatedOntologyEntity {
  entity: OntologyEntity;
  viaRelation: OntologyRelationType;
  hop: 1 | 2;
  fromEntityId: string;
}

function rowToEntity(row: Record<string, unknown>): OntologyEntity {
  return {
    id: String(row.id),
    ownerId: row.owner_id ? String(row.owner_id) : "local",
    kind: String(row.kind) as OntologyEntityKind,
    refType: row.ref_type ? (String(row.ref_type) as OntologyEntityRefType) : null,
    refId: row.ref_id ? String(row.ref_id) : null,
    name: String(row.name),
    summary: row.summary ? String(row.summary) : "",
    tags: parseJson<string[]>(row.tags, []),
    metadata: parseJson<Record<string, unknown>>(row.metadata, {}),
    origin: (row.origin ? String(row.origin) : "manual") as OntologyOrigin,
    status: (row.status ? String(row.status) : "active") as "active" | "archived",
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToRelation(row: Record<string, unknown>): OntologyRelation {
  return {
    id: String(row.id),
    ownerId: row.owner_id ? String(row.owner_id) : "local",
    sourceEntityId: String(row.source_entity_id),
    targetEntityId: String(row.target_entity_id),
    relationType: String(row.relation_type) as OntologyRelationType,
    label: row.label ? String(row.label) : "",
    confidence: typeof row.confidence === "number" ? row.confidence : Number(row.confidence ?? 1),
    origin: (row.origin ? String(row.origin) : "manual") as OntologyOrigin,
    sourceRef: row.source_ref ? String(row.source_ref) : null,
    metadata: parseJson<Record<string, unknown>>(row.metadata, {}),
    status: (row.status ? String(row.status) : "active") as "active" | "archived",
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToMemoryLink(row: Record<string, unknown>): MemoryEntityLink {
  return {
    memoryId: String(row.memory_id),
    entityId: String(row.entity_id),
    role: (row.role ? String(row.role) : "subject") as MemoryEntityLinkRole,
    createdAt: String(row.created_at),
  };
}

function normalizeTags(tags?: string[]): string[] {
  if (!tags || tags.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const trimmed = tag.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function resolveMatchingProjectsForBot(
  bot: BotProfile,
  projects: ProjectInstance[],
): ProjectInstance[] {
  const scope = bot.projectScope;
  const excluded = new Set(scope?.excludeProjectIds ?? []);
  const active = projects.filter((p) => p.status !== "ignored" && !excluded.has(p.id));
  if (scope?.mode === "explicit") {
    const explicitSet = new Set(scope.projectIds ?? []);
    return active.filter((p) => explicitSet.has(p.id));
  }
  if (scope?.mode === "filter") {
    const groupSet = new Set(scope.rootGroupIds ?? []);
    const tagSet = new Set((scope.tags ?? []).map((t) => t.toLowerCase()));
    return active.filter((p) => {
      if (groupSet.size > 0 && !groupSet.has(p.rootGroupId)) return false;
      if (tagSet.size > 0) {
        const allTags = [...p.userTags, ...p.derivedTags, p.kind].map((t) => t.toLowerCase());
        if (!allTags.some((t) => tagSet.has(t))) return false;
      }
      return true;
    });
  }
  if ((bot.allowedRootGroupIds?.length ?? 0) > 0 || (bot.allowedTags?.length ?? 0) > 0) {
    const groupSet = new Set(bot.allowedRootGroupIds ?? []);
    const tagSet = new Set((bot.allowedTags ?? []).map((t) => t.toLowerCase()));
    return active.filter((p) => {
      if (groupSet.size > 0 && !groupSet.has(p.rootGroupId)) return false;
      if (tagSet.size > 0) {
        const allTags = [...p.userTags, ...p.derivedTags, p.kind].map((t) => t.toLowerCase());
        if (!allTags.some((t) => tagSet.has(t))) return false;
      }
      return true;
    });
  }
  return active;
}

export class OntologyStore {
  private readonly database: BotvisDatabase;
  private readonly db: NodeSqlite.DatabaseSync;
  private readonly governance: GovernanceStore;
  private readonly events: EventLogStore;
  private readonly now: () => Date;

  constructor(
    database: BotvisDatabase,
    governance: GovernanceStore,
    events: EventLogStore,
    now: () => Date = () => new Date(),
  ) {
    this.database = database;
    this.db = database.handle;
    this.governance = governance;
    this.events = events;
    this.now = now;
  }

  upsertEntity(input: UpsertOntologyEntityInput): OntologyEntity {
    const name = input.name.trim();
    if (!name) throw new Error("Ontology entity name is required");

    const ownerId = input.ownerId?.trim() || "local";
    const refType = input.refType ?? null;
    const refId = refType ? input.refId?.trim() || null : null;

    let existing: OntologyEntity | null = null;
    if (input.id) {
      existing = this.getEntity(input.id);
    }
    if (!existing && refType && refId) {
      existing = this.getEntityByRef(refType, refId);
    }
    if (!existing && input.dedupeByName) {
      const row = this.db
        .prepare(
          `SELECT * FROM ontology_entities
           WHERE owner_id = ? AND kind = ? AND LOWER(name) = LOWER(?) AND status = 'active'
           LIMIT 1`,
        )
        .get(ownerId, input.kind, name) as Record<string, unknown> | undefined;
      if (row) existing = rowToEntity(row);
    }

    const nowIso = this.now().toISOString();
    const incomingOrigin = input.origin ?? "manual";
    const resolvedOrigin: OntologyOrigin =
      existing?.origin === "manual" && incomingOrigin !== "manual" ? "manual" : incomingOrigin;
    const resolvedSummary =
      input.summary !== undefined
        ? input.summary.trim() || (existing?.origin === "manual" ? existing.summary : "")
        : (existing?.summary ?? "");
    const resolvedTags =
      input.tags !== undefined ? normalizeTags(input.tags) : (existing?.tags ?? []);
    const resolvedMetadata: Record<string, unknown> = {
      ...existing?.metadata,
      ...input.metadata,
    };

    const entity: OntologyEntity = {
      id: existing?.id ?? input.id ?? id("ent"),
      ownerId: existing?.ownerId ?? ownerId,
      kind: input.kind,
      refType: refType ?? existing?.refType ?? null,
      refId: refId ?? existing?.refId ?? null,
      name,
      summary: resolvedSummary,
      tags: resolvedTags,
      metadata: resolvedMetadata,
      origin: resolvedOrigin,
      status: input.status ?? existing?.status ?? "active",
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    this.db
      .prepare(
        `INSERT INTO ontology_entities
          (id, owner_id, kind, ref_type, ref_id, name, summary, tags, metadata, origin, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          kind = excluded.kind,
          ref_type = excluded.ref_type,
          ref_id = excluded.ref_id,
          name = excluded.name,
          summary = excluded.summary,
          tags = excluded.tags,
          metadata = excluded.metadata,
          origin = excluded.origin,
          status = excluded.status,
          updated_at = excluded.updated_at`,
      )
      .run(
        entity.id,
        entity.ownerId,
        entity.kind,
        entity.refType,
        entity.refId,
        entity.name,
        entity.summary,
        JSON.stringify(entity.tags),
        JSON.stringify(entity.metadata),
        entity.origin,
        entity.status,
        entity.createdAt,
        entity.updatedAt,
      );

    this.events.append(
      "ontology_entity",
      entity.id,
      "ontology.entity_upserted",
      {
        entityId: entity.id,
        kind: entity.kind,
        refType: entity.refType,
        refId: entity.refId,
        name: entity.name,
        origin: entity.origin,
      },
      nowIso,
    );
    return entity;
  }

  getEntity(entityId: string): OntologyEntity | null {
    const row = this.db.prepare("SELECT * FROM ontology_entities WHERE id = ?").get(entityId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToEntity(row) : null;
  }

  getEntityByRef(refType: OntologyEntityRefType, refId: string): OntologyEntity | null {
    const row = this.db
      .prepare("SELECT * FROM ontology_entities WHERE ref_type = ? AND ref_id = ?")
      .get(refType, refId) as Record<string, unknown> | undefined;
    return row ? rowToEntity(row) : null;
  }

  listEntities(filter: ListOntologyEntitiesFilter = {}): OntologyEntity[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.ownerId) {
      clauses.push("owner_id = ?");
      params.push(filter.ownerId);
    }
    if (filter.kind) {
      clauses.push("kind = ?");
      params.push(filter.kind);
    }
    if (filter.refType) {
      clauses.push("ref_type = ?");
      params.push(filter.refType);
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.q?.trim()) {
      const needle = `%${filter.q.trim().toLowerCase()}%`;
      clauses.push("(LOWER(name) LIKE ? OR LOWER(summary) LIKE ? OR LOWER(tags) LIKE ?)");
      params.push(needle, needle, needle);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM ontology_entities ${where} ORDER BY updated_at DESC, name ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToEntity);
  }

  updateEntity(entityId: string, patch: UpdateOntologyEntityPatch): OntologyEntity {
    const existing = this.getEntity(entityId);
    if (!existing) throw new Error(`Ontology entity ${entityId} not found`);

    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    if (!nextName) throw new Error("Ontology entity name cannot be empty");

    const nowIso = this.now().toISOString();
    const updated: OntologyEntity = {
      ...existing,
      name: nextName,
      summary: patch.summary !== undefined ? patch.summary.trim() : existing.summary,
      tags: patch.tags !== undefined ? normalizeTags(patch.tags) : existing.tags,
      metadata: patch.metadata !== undefined ? { ...patch.metadata } : existing.metadata,
      status: patch.status ?? existing.status,
      updatedAt: nowIso,
    };

    this.db
      .prepare(
        `UPDATE ontology_entities
         SET name = ?, summary = ?, tags = ?, metadata = ?, status = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        updated.name,
        updated.summary,
        JSON.stringify(updated.tags),
        JSON.stringify(updated.metadata),
        updated.status,
        updated.updatedAt,
        updated.id,
      );

    this.events.append(
      "ontology_entity",
      updated.id,
      "ontology.entity_updated",
      { entityId: updated.id, name: updated.name, status: updated.status },
      nowIso,
    );
    return updated;
  }

  deleteEntity(entityId: string): boolean {
    return this.database.transaction(() => {
      const existing = this.getEntity(entityId);
      if (!existing) return false;
      const links = this.listMemoryEntityLinks({ entityId });
      this.db.prepare("DELETE FROM memory_entity_links WHERE entity_id = ?").run(entityId);
      for (const link of links) this.memoryLinksChanged(link.memoryId);
      this.db
        .prepare(
          "DELETE FROM ontology_relations WHERE source_entity_id = ? OR target_entity_id = ?",
        )
        .run(entityId, entityId);
      this.db.prepare("DELETE FROM ontology_entities WHERE id = ?").run(entityId);
      this.events.append(
        "ontology_entity",
        entityId,
        "ontology.entity_deleted",
        { entityId },
        this.now().toISOString(),
      );
      return true;
    });
  }

  upsertRelation(input: UpsertOntologyRelationInput): OntologyRelation {
    if (input.sourceEntityId === input.targetEntityId) {
      throw new Error("Ontology relation cannot connect an entity to itself");
    }
    if (!this.getEntity(input.sourceEntityId)) {
      throw new Error(`Source ontology entity ${input.sourceEntityId} not found`);
    }
    if (!this.getEntity(input.targetEntityId)) {
      throw new Error(`Target ontology entity ${input.targetEntityId} not found`);
    }

    const ownerId = input.ownerId?.trim() || "local";
    let existing: OntologyRelation | null = null;
    if (input.id) {
      const byId = this.db
        .prepare("SELECT * FROM ontology_relations WHERE id = ?")
        .get(input.id) as Record<string, unknown> | undefined;
      if (byId) existing = rowToRelation(byId);
    }
    if (!existing) {
      const byTriple = this.db
        .prepare(
          `SELECT * FROM ontology_relations
           WHERE source_entity_id = ? AND target_entity_id = ? AND relation_type = ?`,
        )
        .get(input.sourceEntityId, input.targetEntityId, input.relationType) as
        | Record<string, unknown>
        | undefined;
      if (byTriple) existing = rowToRelation(byTriple);
    }

    const nowIso = this.now().toISOString();
    const incomingOrigin = input.origin ?? "manual";
    const resolvedOrigin: OntologyOrigin =
      existing?.origin === "manual" && incomingOrigin !== "manual" ? "manual" : incomingOrigin;
    const rawConfidence = input.confidence ?? existing?.confidence ?? 1.0;
    const confidence = Math.max(0, Math.min(1, rawConfidence));

    const relation: OntologyRelation = {
      id: existing?.id ?? input.id ?? id("rel"),
      ownerId: existing?.ownerId ?? ownerId,
      sourceEntityId: input.sourceEntityId,
      targetEntityId: input.targetEntityId,
      relationType: input.relationType,
      label: input.label !== undefined ? input.label.trim() : (existing?.label ?? ""),
      confidence,
      origin: resolvedOrigin,
      sourceRef: input.sourceRef !== undefined ? input.sourceRef : (existing?.sourceRef ?? null),
      metadata: {
        ...existing?.metadata,
        ...input.metadata,
      },
      status: input.status ?? existing?.status ?? "active",
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    this.db
      .prepare(
        `INSERT INTO ontology_relations
          (id, owner_id, source_entity_id, target_entity_id, relation_type, label, confidence, origin, source_ref, metadata, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          label = excluded.label,
          confidence = excluded.confidence,
          origin = excluded.origin,
          source_ref = excluded.source_ref,
          metadata = excluded.metadata,
          status = excluded.status,
          updated_at = excluded.updated_at`,
      )
      .run(
        relation.id,
        relation.ownerId,
        relation.sourceEntityId,
        relation.targetEntityId,
        relation.relationType,
        relation.label,
        relation.confidence,
        relation.origin,
        relation.sourceRef,
        JSON.stringify(relation.metadata),
        relation.status,
        relation.createdAt,
        relation.updatedAt,
      );

    this.events.append(
      "ontology_relation",
      relation.id,
      "ontology.relation_upserted",
      {
        relationId: relation.id,
        sourceEntityId: relation.sourceEntityId,
        targetEntityId: relation.targetEntityId,
        relationType: relation.relationType,
      },
      nowIso,
    );
    return relation;
  }

  listRelations(filter: ListOntologyRelationsFilter = {}): OntologyRelation[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.entityId) {
      clauses.push("(source_entity_id = ? OR target_entity_id = ?)");
      params.push(filter.entityId, filter.entityId);
    }
    if (filter.sourceEntityId) {
      clauses.push("source_entity_id = ?");
      params.push(filter.sourceEntityId);
    }
    if (filter.targetEntityId) {
      clauses.push("target_entity_id = ?");
      params.push(filter.targetEntityId);
    }
    if (filter.relationType) {
      clauses.push("relation_type = ?");
      params.push(filter.relationType);
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM ontology_relations ${where} ORDER BY updated_at DESC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToRelation);
  }

  deleteRelation(relationId: string): boolean {
    const res = this.db.prepare("DELETE FROM ontology_relations WHERE id = ?").run(relationId);
    if (Number(res.changes) > 0) {
      this.events.append(
        "ontology_relation",
        relationId,
        "ontology.relation_deleted",
        { relationId },
        this.now().toISOString(),
      );
      return true;
    }
    return false;
  }

  private memoryLinksChanged(memoryId: string): void {
    const memory = this.governance.getBotMemory(memoryId);
    if (memory) this.database.memoryChanged(memory);
  }

  linkMemoryToEntity(
    memoryId: string,
    entityId: string,
    role?: MemoryEntityLinkRole,
  ): MemoryEntityLink {
    return this.database.transaction(() => {
      const memory = this.governance.getBotMemory(memoryId);
      if (!memory) throw new Error(`Bot memory ${memoryId} not found`);
      if (memory.status !== "active") throw new Error(`Invalid bot memory ${memoryId}: not active`);
      const entity = this.getEntity(entityId);
      if (!entity || entity.ownerId !== memory.ownerId)
        throw new Error(`Ontology entity ${entityId} not found`);
      if (entity.status !== "active")
        throw new Error(`Invalid ontology entity ${entityId}: not active`);
      const previous = this.listMemoryEntityLinks({ memoryId, entityId })[0];
      if (previous && (!role || role === previous.role)) return previous;
      const nowIso = this.now().toISOString();
      const row = this.db
        .prepare(
          `INSERT INTO memory_entity_links (memory_id, entity_id, role, created_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(memory_id, entity_id) DO UPDATE SET role = excluded.role
           RETURNING *`,
        )
        .get(memoryId, entityId, role ?? "subject", nowIso)!;
      this.memoryLinksChanged(memoryId);
      return rowToMemoryLink(row);
    });
  }

  unlinkMemoryFromEntity(memoryId: string, entityId: string): boolean {
    return this.database.transaction(() => {
      const res = this.db
        .prepare("DELETE FROM memory_entity_links WHERE memory_id = ? AND entity_id = ?")
        .run(memoryId, entityId);
      if (!res.changes) return false;
      this.memoryLinksChanged(memoryId);
      return true;
    });
  }

  listMemoryEntityLinks(
    filter: { memoryId?: string | undefined; entityId?: string | undefined } = {},
  ): MemoryEntityLink[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.memoryId) {
      clauses.push("memory_id = ?");
      params.push(filter.memoryId);
    }
    if (filter.entityId) {
      clauses.push("entity_id = ?");
      params.push(filter.entityId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM memory_entity_links ${where} ORDER BY created_at DESC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToMemoryLink);
  }

  listMemoriesForEntity(entityId: string): BotMemoryEntry[] {
    const entity = this.getEntity(entityId);
    const byId = new Map<string, BotMemoryEntry>();

    const links = this.listMemoryEntityLinks({ entityId });
    for (const link of links) {
      const mem = this.governance.getBotMemory(link.memoryId);
      if (mem && (mem.status ?? "active") === "active") {
        byId.set(mem.id, mem);
      }
    }

    if (entity?.refType === "project" && entity.refId) {
      const projMems = this.governance.listBotMemories({
        scope: "project",
        projectId: entity.refId,
        sharedProject: true,
        status: "active",
      });
      for (const mem of projMems) byId.set(mem.id, mem);
    } else if (entity?.refType === "bot" && entity.refId) {
      const botMems = this.governance.listBotMemories({
        botId: entity.refId,
        scope: "bot",
        status: "active",
      });
      for (const mem of botMems) byId.set(mem.id, mem);
    } else if (entity?.refType === "conversation" && entity.refId) {
      const convMems = this.governance.listBotMemories({
        scope: "conversation",
        conversationId: entity.refId,
        status: "active",
      });
      for (const mem of convMems) byId.set(mem.id, mem);
    }

    return Array.from(byId.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getEntityDetail(entityId: string): OntologyEntityDetail | null {
    const entity = this.getEntity(entityId);
    if (!entity) return null;

    const outgoingRaw = this.listRelations({ sourceEntityId: entityId, status: "active" });
    const incomingRaw = this.listRelations({ targetEntityId: entityId, status: "active" });

    const outgoingRelations = outgoingRaw.map((rel) => ({
      ...rel,
      targetEntity: this.getEntity(rel.targetEntityId),
    }));
    const incomingRelations = incomingRaw.map((rel) => ({
      ...rel,
      sourceEntity: this.getEntity(rel.sourceEntityId),
    }));

    const memories = this.listMemoriesForEntity(entityId);

    const sessionMap = new Map<string, OntologyEntity>();
    for (const rel of outgoingRelations) {
      if (rel.targetEntity?.kind === "conversation") {
        sessionMap.set(rel.targetEntity.id, rel.targetEntity);
      }
    }
    for (const rel of incomingRelations) {
      if (rel.sourceEntity?.kind === "conversation") {
        sessionMap.set(rel.sourceEntity.id, rel.sourceEntity);
      }
    }

    return {
      entity,
      outgoingRelations,
      incomingRelations,
      memories,
      linkedSessions: Array.from(sessionMap.values()),
    };
  }

  getGraphSnapshot(
    filter: {
      kind?: OntologyEntityKind | undefined;
      projectId?: string | undefined;
      botId?: string | undefined;
      q?: string | undefined;
    } = {},
  ): OntologyGraphSnapshot {
    let entities = this.listEntities({ status: "active" });

    if (filter.projectId || filter.botId) {
      const anchorIds: string[] = [];
      if (filter.projectId) {
        const projEnt = this.getEntityByRef("project", filter.projectId);
        if (projEnt) anchorIds.push(projEnt.id);
      }
      if (filter.botId) {
        const botEnt = this.getEntityByRef("bot", filter.botId);
        if (botEnt) anchorIds.push(botEnt.id);
      }
      if (anchorIds.length === 0) {
        entities = [];
      } else {
        const related = this.findRelatedEntities(anchorIds, 1);
        const allowedIds = new Set<string>([...anchorIds, ...related.map((r) => r.entity.id)]);
        entities = entities.filter((e) => allowedIds.has(e.id));
      }
    }

    if (filter.kind) {
      entities = entities.filter((e) => e.kind === filter.kind);
    }
    if (filter.q?.trim()) {
      const needle = filter.q.trim().toLowerCase();
      entities = entities.filter(
        (e) =>
          e.name.toLowerCase().includes(needle) ||
          e.summary.toLowerCase().includes(needle) ||
          e.tags.some((t) => t.toLowerCase().includes(needle)),
      );
    }

    const entityIds = new Set(entities.map((e) => e.id));
    const relations = this.listRelations({ status: "active" }).filter(
      (r) => entityIds.has(r.sourceEntityId) && entityIds.has(r.targetEntityId),
    );
    const memoryLinks = this.listMemoryEntityLinks().filter((l) => entityIds.has(l.entityId));

    const memoryMap = new Map<string, BotMemoryEntry>();
    for (const mem of this.governance.listBotMemories({ scope: "global", status: "active" })) {
      memoryMap.set(mem.id, mem);
    }
    const projectIdsInGraph = new Set(
      entities.filter((e) => e.refType === "project" && e.refId).map((e) => e.refId!),
    );
    for (const mem of this.governance.listBotMemories({
      scope: "project",
      includeAll: true,
      sharedProject: true,
      status: "active",
    })) {
      if (!filter.projectId || (mem.projectId && projectIdsInGraph.has(mem.projectId))) {
        memoryMap.set(mem.id, mem);
      }
    }
    for (const link of memoryLinks) {
      if (!memoryMap.has(link.memoryId)) {
        const mem = this.governance.getBotMemory(link.memoryId);
        if (mem && (mem.status ?? "active") === "active") {
          memoryMap.set(mem.id, mem);
        }
      }
    }

    const memories = Array.from(memoryMap.values()).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
    const linkedMemoryIds = new Set(memoryLinks.map((l) => l.memoryId));

    return {
      entities,
      relations,
      memoryLinks,
      memories,
      stats: {
        entityCount: entities.length,
        relationCount: relations.length,
        globalMemoryCount: memories.filter((m) => m.scope === "global").length,
        sharedProjectMemoryCount: memories.filter((m) => m.scope === "project").length,
        linkedMemoryCount: linkedMemoryIds.size,
      },
    };
  }

  syncNativeEntities(input: SyncNativeEntitiesInput): {
    entitiesSynced: number;
    relationsSynced: number;
  } {
    return this.database.transaction(() => {
      let entitiesSynced = 0;
      let relationsSynced = 0;

      const projectEntities = new Map<string, OntologyEntity>();
      for (const project of input.projects) {
        const entity = this.upsertEntity({
          kind: "project",
          refType: "project",
          refId: project.id,
          name: project.name,
          summary: project.healthSummary || project.realPath,
          tags: [...project.derivedTags, ...project.userTags, project.kind],
          metadata: {
            kind: project.kind,
            realPath: project.realPath,
            status: project.status,
            remoteUrl: project.remoteUrl,
            rootGroupId: project.rootGroupId,
          },
          origin: "discovered",
          status: project.status === "ignored" ? "archived" : "active",
        });
        projectEntities.set(project.id, entity);
        entitiesSynced += 1;
      }

      const botEntities = new Map<string, OntologyEntity>();
      for (const bot of input.bots) {
        const entity = this.upsertEntity({
          kind: "bot",
          refType: "bot",
          refId: bot.id,
          name: bot.name,
          summary: bot.description ?? bot.customRoleLabel ?? "",
          tags: bot.tags ?? [],
          metadata: {
            role: bot.role ?? "worker",
            enabled: bot.enabled,
            projectScopeMode: bot.projectScope?.mode ?? "all",
          },
          origin: "discovered",
          status: bot.enabled ? "active" : "archived",
        });
        botEntities.set(bot.id, entity);
        entitiesSynced += 1;
      }

      const convEntities = new Map<string, OntologyEntity>();
      for (const conv of input.conversations) {
        const entity = this.upsertEntity({
          kind: "conversation",
          refType: "conversation",
          refId: conv.id,
          name: conv.title.trim() || `Conversation ${conv.id}`,
          summary: `Conversation (${conv.scope})`,
          tags: [conv.scope],
          metadata: {
            scope: conv.scope,
            botId: conv.botId,
            projectId: conv.projectId,
          },
          origin: "discovered",
          status: "active",
        });
        convEntities.set(conv.id, entity);
        entitiesSynced += 1;
      }

      for (const conv of input.conversations) {
        if (!conv.projectId) continue;
        const convEntity = convEntities.get(conv.id);
        const projEntity =
          projectEntities.get(conv.projectId) ?? this.getEntityByRef("project", conv.projectId);
        if (convEntity && projEntity) {
          this.upsertRelation({
            sourceEntityId: convEntity.id,
            targetEntityId: projEntity.id,
            relationType: "discusses",
            label: "discusses",
            confidence: 1.0,
            origin: "discovered",
            sourceRef: `conversation:${conv.id}`,
          });
          relationsSynced += 1;
        }
      }

      for (const bot of input.bots) {
        if (!bot.enabled) continue;
        const botEntity = botEntities.get(bot.id);
        if (!botEntity) continue;
        const managedProjects = resolveMatchingProjectsForBot(bot, input.projects);
        for (const project of managedProjects) {
          const projEntity = projectEntities.get(project.id);
          if (!projEntity) continue;
          this.upsertRelation({
            sourceEntityId: botEntity.id,
            targetEntityId: projEntity.id,
            relationType: "manages",
            label: "manages",
            confidence: 1.0,
            origin: "discovered",
            sourceRef: `bot:${bot.id}`,
          });
          relationsSynced += 1;
        }
      }

      return { entitiesSynced, relationsSynced };
    });
  }

  private ensureConversationEntity(conversationId: string): OntologyEntity {
    const existing = this.getEntityByRef("conversation", conversationId);
    if (existing) return existing;
    return this.upsertEntity({
      kind: "conversation",
      refType: "conversation",
      refId: conversationId,
      name: `Session ${conversationId}`,
      summary: `Conversation ${conversationId}`,
      origin: "inferred",
    });
  }

  recordSessionDecision(input: RecordSessionDecisionInput): {
    conversationEntity: OntologyEntity;
    decisionEntity: OntologyEntity;
    relations: OntologyRelation[];
  } {
    return this.database.transaction(() => {
      const conversationEntity = this.ensureConversationEntity(input.conversationId);
      const decisionEntity = this.upsertEntity({
        kind: "decision",
        name: input.title,
        summary: input.summary,
        tags: ["decision"],
        metadata: {
          conversationId: input.conversationId,
          botId: input.botId ?? null,
          projectId: input.projectId ?? null,
          memoryId: input.memoryId ?? null,
        },
        origin: "inferred",
        dedupeByName: true,
      });

      const relations: OntologyRelation[] = [];
      relations.push(
        this.upsertRelation({
          sourceEntityId: decisionEntity.id,
          targetEntityId: conversationEntity.id,
          relationType: "decided_in",
          label: "decided in",
          confidence: 1.0,
          origin: "inferred",
          sourceRef: `conversation:${input.conversationId}`,
        }),
      );

      if (input.projectId) {
        const projectEntity =
          this.getEntityByRef("project", input.projectId) ??
          this.upsertEntity({
            kind: "project",
            refType: "project",
            refId: input.projectId,
            name: input.projectId,
            summary: `Project ${input.projectId}`,
            origin: "inferred",
          });
        relations.push(
          this.upsertRelation({
            sourceEntityId: conversationEntity.id,
            targetEntityId: projectEntity.id,
            relationType: "discusses",
            label: "discusses",
            confidence: 1.0,
            origin: "inferred",
            sourceRef: `conversation:${input.conversationId}`,
          }),
        );
        relations.push(
          this.upsertRelation({
            sourceEntityId: decisionEntity.id,
            targetEntityId: projectEntity.id,
            relationType: "related_to",
            label: "applies to",
            confidence: 1.0,
            origin: "inferred",
            sourceRef: `conversation:${input.conversationId}`,
          }),
        );
      }

      if (input.continuesConversationId && input.continuesConversationId !== input.conversationId) {
        relations.push(
          this.linkSessions({
            sourceConversationId: input.conversationId,
            targetConversationId: input.continuesConversationId,
            relationType: "continues",
            sourceRef: `decision:${decisionEntity.id}`,
          }),
        );
      }

      if (input.memoryId) {
        this.linkMemoryToEntity(input.memoryId, decisionEntity.id, "decision");
      }

      return { conversationEntity, decisionEntity, relations };
    });
  }

  linkSessions(input: LinkSessionsInput): OntologyRelation {
    return this.database.transaction(() => {
      const sourceEntity = this.ensureConversationEntity(input.sourceConversationId);
      const targetEntity = this.ensureConversationEntity(input.targetConversationId);
      return this.upsertRelation({
        sourceEntityId: sourceEntity.id,
        targetEntityId: targetEntity.id,
        relationType: input.relationType,
        label: input.label ?? input.relationType,
        confidence: 1.0,
        origin: "manual",
        sourceRef: input.sourceRef ?? null,
      });
    });
  }

  findRelatedEntities(anchorEntityIds: string[], maxHops: 1 | 2 = 1): RelatedOntologyEntity[] {
    const visited = new Set<string>(anchorEntityIds.filter(Boolean));
    if (visited.size === 0) return [];

    const results: RelatedOntologyEntity[] = [];
    let frontier = Array.from(visited);

    for (let hop = 1 as 1 | 2; hop <= maxHops; hop = (hop + 1) as 1 | 2) {
      const nextFrontier: string[] = [];
      for (const currentId of frontier) {
        const rels = this.listRelations({ entityId: currentId, status: "active" });
        for (const rel of rels) {
          const neighborId =
            rel.sourceEntityId === currentId ? rel.targetEntityId : rel.sourceEntityId;
          if (visited.has(neighborId)) continue;
          const neighbor = this.getEntity(neighborId);
          if (!neighbor || neighbor.status !== "active") continue;
          visited.add(neighborId);
          results.push({
            entity: neighbor,
            viaRelation: rel.relationType,
            hop,
            fromEntityId: currentId,
          });
          nextFrontier.push(neighborId);
        }
      }
      frontier = nextFrontier;
      if (frontier.length === 0) break;
    }

    return results;
  }
}
