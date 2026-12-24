import type { DataSpace, OntologyEntity, OntologyRelation } from "@botvis/contracts";
import type { OntologyStore } from "@botvis/execution";

const prefix = "data-hub:";
function entityId(space: string, table: string) {
  return prefix + encodeURIComponent(space) + ":" + encodeURIComponent(table);
}

export function discoverDataHub(ontology: OntologyStore, spaces: DataSpace[]) {
  const entities: OntologyEntity[] = [];
  const relations: OntologyRelation[] = [];
  const live = new Set<string>();
  for (const space of spaces) {
    for (const table of space.tables) {
      const id = entityId(space.id, table.id);
      live.add(id);
      entities.push(
        ontology.upsertEntity({
          id,
          kind: "concept",
          name: space.name + " / " + table.name,
          origin: "discovered",
          status: "active",
          summary: table.fields.map((f) => f.name).join(", "),
          metadata: {
            spaceId: space.id,
            tableId: table.id,
            fields: table.fields.map(({ id, name, type }) => ({ id, name, type })),
          },
        }),
      );
    }
  }
  const references = new Map<string, Map<string, string[]>>();
  for (const space of spaces) {
    for (const table of space.tables) {
      const source = entityId(space.id, table.id);
      const targets = new Map<string, string[]>();
      for (const field of table.fields) {
        const system =
          field.type === "asset" || field.type === "assets"
            ? "assets"
            : field.type === "project"
              ? "projects"
              : field.type === "package"
                ? "packages"
                : null;
        const target = system
          ? entityId("hub", system)
          : field.targetTableId
            ? entityId(field.targetSpaceId ?? space.id, field.targetTableId)
            : null;
        if (!target || target === source || !live.has(target)) continue;
        targets.set(target, [...(targets.get(target) ?? []), field.name]);
      }
      references.set(source, targets);
    }
  }
  const manual = new Set<string>();
  for (const rel of ontology.listRelations({ relationType: "references" })) {
    if (rel.origin === "manual")
      manual.add(JSON.stringify([rel.sourceEntityId, rel.targetEntityId]));
    else if (
      rel.sourceRef === "data-hub" &&
      !references.get(rel.sourceEntityId)?.has(rel.targetEntityId)
    )
      ontology.deleteRelation(rel.id);
  }
  for (const [sourceEntityId, targets] of references) {
    for (const [targetEntityId, fields] of targets) {
      if (manual.has(JSON.stringify([sourceEntityId, targetEntityId]))) continue;
      relations.push(
        ontology.upsertRelation({
          sourceEntityId,
          targetEntityId,
          relationType: "references",
          origin: "discovered",
          sourceRef: "data-hub",
          label: fields.join(", "),
        }),
      );
    }
  }
  for (const entity of ontology.listEntities({ kind: "concept", status: "active" })) {
    if (entity.origin === "discovered" && entity.id.startsWith(prefix) && !live.has(entity.id)) {
      ontology.updateEntity(entity.id, { status: "archived" });
    }
  }
  return { entities, relations };
}
