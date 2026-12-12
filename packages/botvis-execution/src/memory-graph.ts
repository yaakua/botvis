import { topicsForText } from "@botvis/contracts/memory-topics";
import type { AssembleContextInput } from "./context-assembler.ts";
import type { OntologyStore } from "./ontology-store.ts";
import type {
  BotMemoryEntry,
  OntologyContextHighlight,
  OntologyEntity,
  OntologyRelationType,
} from "./types.ts";

// Direction matters. Sharing an environment doesn't make all of its other projects relevant.
function taskRelations(query: string) {
  const selected = new Set<OntologyRelationType>();
  const topics = topicsForText(query);
  if (topics.some((t) => t.startsWith("delivery/"))) selected.add("deploys_to");
  if (/接口|调用|鉴权|登录|\b(?:api|endpoint|oauth)\b/iu.test(query)) selected.add("consumes_api");
  if (/依赖|兼容|\bdependenc(?:y|ies)\b/iu.test(query)) selected.add("depends_on");
  if (/基础设施|服务器|\binfrastructure\b/iu.test(query)) selected.add("shares_infra");
  if (/上次|决定|决策|继续|之前|\b(?:continue|decisions?|previous)\b/iu.test(query))
    selected.add("decided_in");
  return selected;
}

export interface MemoryGraphHit extends OntologyContextHighlight {
  readonly entity: OntologyEntity;
  readonly selected: boolean;
  readonly reason: string;
}

export function memoryGraph(
  ontology: OntologyStore | null,
  input: AssembleContextInput,
  scoped: readonly BotMemoryEntry[],
  browse: boolean,
) {
  const nodes = new Map<string, MemoryGraphHit>();
  if (!ontology || input.includeMemories === false) return nodes;
  const query = (input.userMessage ?? "").slice(0, 4096).normalize("NFKC").toLowerCase();
  const relations = taskRelations(query);
  const bindings = new Set(scoped.flatMap((m) => m.linkedEntityIds ?? []));
  const visible = (entity: OntologyEntity | null): entity is OntologyEntity => {
    if (!entity || entity.status !== "active") return false;
    const memoryId = entity.metadata.memoryId;
    if (typeof memoryId === "string" && !bindings.has(entity.id)) return false;
    const projectId =
      entity.refType === "project" || entity.kind === "project"
        ? entity.refId
        : entity.metadata.projectId;
    if (
      typeof projectId === "string" &&
      input.allowedProjectIds &&
      !input.allowedProjectIds.has(projectId)
    )
      return false;
    if (entity.kind === "bot") return entity.refId === input.bot.id;
    if (entity.refType === "task") return entity.refId === input.taskId;
    if (entity.kind === "conversation" || entity.refType === "conversation") {
      if (entity.refId === input.conversationId) return true;
      return entity.metadata.botId === input.bot.id;
    }
    return (
      !entity.metadata.botId ||
      entity.metadata.botId === input.bot.id ||
      (!!projectId && input.bot.memoryPolicy?.shareProjectMemory !== false)
    );
  };
  const hit = (
    entity: OntologyEntity,
    relationType: OntologyContextHighlight["relationType"],
    hop: 0 | 1 | 2,
    selected: boolean,
  ) => {
    const prev = nodes.get(entity.id);
    if (prev && (!selected || prev.selected)) return;
    nodes.set(entity.id, {
      entity,
      entityId: entity.id,
      entityName: entity.name,
      entityKind: entity.kind,
      relationType,
      hop,
      summary: entity.summary || entity.name,
      selected,
      reason: `${relationType} → ${entity.name}`,
    });
  };
  for (const [kind, id] of [
    ["project", input.projectId],
    ["conversation", input.conversationId],
    ["task", input.taskId],
    ["bot", input.bot.id],
  ] as const) {
    if (!id) continue;
    const entity = ontology.getEntityByRef(kind, id);
    if (visible(entity)) hit(entity, "anchor", 0, false);
  }
  if (query) {
    for (const entity of ontology.listEntities({ status: "active" })) {
      if (!visible(entity) || entity.kind === "bot" || entity.kind === "conversation") continue;
      const names = [
        entity.name,
        ...(Array.isArray(entity.metadata.aliases) ? entity.metadata.aliases : []),
      ];
      if (
        names.some(
          (n) =>
            typeof n === "string" &&
            n.trim().length >= 2 &&
            query.includes(n.normalize("NFKC").trim().toLowerCase()),
        )
      )
        hit(entity, "anchor", 0, true);
    }
  }
  const anchors = Array.from(nodes.values()).filter(
    (hit) => hit.entity.kind !== "bot" && hit.entity.refType !== "task",
  );
  for (const anchor of anchors) {
    for (const edge of ontology.listRelations({ entityId: anchor.entityId, status: "active" })) {
      const forward = edge.sourceEntityId === anchor.entityId;
      if (
        !forward &&
        !["shares_infra", "related_to", "decided_in", "references"].includes(edge.relationType)
      )
        continue;
      if (["manages", "replaces"].includes(edge.relationType)) continue;
      const neighbor = ontology.getEntity(forward ? edge.targetEntityId : edge.sourceEntityId);
      if (!visible(neighbor) || neighbor.kind === "bot") continue;
      const typed = relations.has(edge.relationType);
      hit(neighbor, edge.relationType, 1, typed);
      if (
        neighbor.kind !== "conversation" ||
        !["continues", "references", "supersedes"].includes(edge.relationType)
      )
        continue;
      for (const link of ontology.listRelations({
        entityId: neighbor.id,
        status: "active",
        relationType: "decided_in",
      })) {
        const decision = ontology.getEntity(
          link.targetEntityId === neighbor.id ? link.sourceEntityId : link.targetEntityId,
        );
        if (visible(decision) && decision.kind === "decision")
          hit(decision, "decided_in", 2, relations.has("decided_in"));
      }
    }
  }
  // Include direct bindings in a directory listing without traversing into a new project.
  if (browse) {
    for (const entityId of bindings) {
      if (nodes.has(entityId)) continue;
      const entity = ontology.getEntity(entityId);
      if (visible(entity)) hit(entity, "anchor", 0, false);
    }
  }
  return nodes;
}
