import { effectiveMemoryTopics } from "@botvis/contracts/memory-topics";
import type {
  BotMemoryEntry,
  MemoryEntityLink,
  OntologyEntity,
  OntologyEntityKind,
  OntologyGraphSnapshot,
  OntologyRelation,
  OntologyRelationType,
} from "@botvis/contracts";

export type OntologyFilterPreset = "all" | "projects" | "sessions" | "infra";

export const ONTOLOGY_LANE_ORDER: ReadonlyArray<OntologyEntityKind> = [
  "product_line",
  "bot",
  "project",
  "environment",
  "conversation",
  "decision",
  "concept",
];

const PRESET_KINDS: Readonly<Record<OntologyFilterPreset, ReadonlySet<OntologyEntityKind>>> = {
  all: new Set(ONTOLOGY_LANE_ORDER),
  projects: new Set<OntologyEntityKind>(["product_line", "bot", "project", "environment"]),
  sessions: new Set<OntologyEntityKind>(["project", "conversation", "decision", "concept"]),
  infra: new Set<OntologyEntityKind>(["product_line", "project", "environment"]),
};

const PRESET_RELATIONS: Readonly<
  Record<OntologyFilterPreset, ReadonlySet<OntologyRelationType> | null>
> = {
  all: null,
  projects: new Set<OntologyRelationType>([
    "depends_on",
    "belongs_to",
    "deploys_to",
    "consumes_api",
    "shares_infra",
    "replaces",
    "manages",
    "related_to",
  ]),
  sessions: new Set<OntologyRelationType>([
    "continues",
    "discusses",
    "decided_in",
    "supersedes",
    "references",
    "related_to",
  ]),
  infra: new Set<OntologyRelationType>([
    "belongs_to",
    "deploys_to",
    "shares_infra",
    "depends_on",
    "consumes_api",
  ]),
};

export interface PositionedOntologyNode {
  readonly entity: OntologyEntity;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly memoryCount: number;
  readonly degree: number;
  readonly laneIndex: number;
  readonly matchedSearch: boolean;
}

export interface PositionedOntologyEdge {
  readonly relation: OntologyRelation;
  readonly path: string;
  readonly labelX: number;
  readonly labelY: number;
  readonly sourceId: string;
  readonly targetId: string;
}

export interface OntologyLaneHeader {
  readonly kind: OntologyEntityKind;
  readonly x: number;
  readonly width: number;
  readonly count: number;
}

export interface OntologyGraphLayout {
  readonly nodes: ReadonlyArray<PositionedOntologyNode>;
  readonly edges: ReadonlyArray<PositionedOntologyEdge>;
  readonly lanes: ReadonlyArray<OntologyLaneHeader>;
  readonly width: number;
  readonly height: number;
}

export interface OntologyNeighborHighlight {
  readonly nodeIds: ReadonlySet<string>;
  readonly relationIds: ReadonlySet<string>;
}

const NODE_WIDTH = 184;
const NODE_HEIGHT = 64;
const COL_SPACING = 252;
const SUBCOL_SPACING = 204;
const ROW_SPACING = 88;
const MAX_ROWS_PER_SUBCOL = 6;
const PADDING_X = 48;
const PADDING_TOP = 64;
const PADDING_BOTTOM = 48;

export function countMemoriesByEntity(
  entities: ReadonlyArray<OntologyEntity>,
  memoryLinks: ReadonlyArray<MemoryEntityLink>,
  memories: ReadonlyArray<BotMemoryEntry>,
): ReadonlyMap<string, number> {
  const sets = new Map<string, Set<string>>();
  const ensure = (id: string) => {
    let set = sets.get(id);
    if (!set) {
      set = new Set<string>();
      sets.set(id, set);
    }
    return set;
  };

  const activeIds = new Set<string>();

  const projectEntityByRef = new Map<string, string>();
  const botEntityByRef = new Map<string, string>();
  const convEntityByRef = new Map<string, string>();
  for (const entity of entities) {
    if (entity.refType === "project" && entity.refId) {
      projectEntityByRef.set(entity.refId, entity.id);
    } else if (entity.refType === "bot" && entity.refId) {
      botEntityByRef.set(entity.refId, entity.id);
    } else if (entity.refType === "conversation" && entity.refId) {
      convEntityByRef.set(entity.refId, entity.id);
    }
  }

  for (const mem of memories) {
    if (mem.status === "forgotten" || mem.status === "superseded") continue;
    activeIds.add(mem.id);
    if (mem.scope === "project" && mem.projectId) {
      const entityId = projectEntityByRef.get(mem.projectId);
      if (entityId) ensure(entityId).add(mem.id);
    }
    if (mem.scope === "conversation" && mem.conversationId) {
      const entityId = convEntityByRef.get(mem.conversationId);
      if (entityId) ensure(entityId).add(mem.id);
    }
    if (mem.scope === "bot" && mem.botId) {
      const entityId = botEntityByRef.get(mem.botId);
      if (entityId) ensure(entityId).add(mem.id);
    }
  }

  for (const link of memoryLinks) {
    if (activeIds.has(link.memoryId)) ensure(link.entityId).add(link.memoryId);
  }

  const counts = new Map<string, number>();
  for (const [id, set] of sets) {
    counts.set(id, set.size);
  }
  return counts;
}

export function filterOntologySnapshot(
  snapshot: OntologyGraphSnapshot,
  options?: {
    readonly preset?: OntologyFilterPreset | undefined;
    readonly searchQuery?: string | undefined;
  },
): {
  readonly entities: OntologyEntity[];
  readonly relations: OntologyRelation[];
  readonly matchedIds: ReadonlySet<string>;
} {
  const preset = options?.preset ?? "all";
  const allowedKinds = PRESET_KINDS[preset];
  const allowedRelTypes = PRESET_RELATIONS[preset];
  const query = (options?.searchQuery ?? "").trim().toLowerCase();

  const presetEntities = snapshot.entities.filter(
    (entity) => entity.status !== "archived" && allowedKinds.has(entity.kind),
  );
  const presetEntityIds = new Set(presetEntities.map((e) => e.id));

  const presetRelations = snapshot.relations.filter(
    (rel) =>
      rel.status !== "archived" &&
      presetEntityIds.has(rel.sourceEntityId) &&
      presetEntityIds.has(rel.targetEntityId) &&
      (allowedRelTypes === null || allowedRelTypes.has(rel.relationType)),
  );

  if (!query) {
    return {
      entities: presetEntities,
      relations: presetRelations,
      matchedIds: new Set<string>(),
    };
  }

  const matchingMemories = snapshot.memories.filter((memory) =>
    [memory.summary, memory.content, ...effectiveMemoryTopics(memory)]
      .join(" ")
      .toLowerCase()
      .includes(query),
  );
  const linkedMatches = countMemoriesByEntity(
    presetEntities,
    snapshot.memoryLinks,
    matchingMemories,
  );
  const matchedIds = new Set<string>();
  for (const entity of presetEntities) {
    const haystack = [entity.name, entity.summary, entity.kind, ...entity.tags]
      .join(" ")
      .toLowerCase();
    if (linkedMatches.has(entity.id) || haystack.includes(query)) {
      matchedIds.add(entity.id);
    }
  }

  const visibleIds = new Set<string>(matchedIds);
  for (const rel of presetRelations) {
    if (matchedIds.has(rel.sourceEntityId) || matchedIds.has(rel.targetEntityId)) {
      visibleIds.add(rel.sourceEntityId);
      visibleIds.add(rel.targetEntityId);
    }
  }

  return {
    entities: presetEntities.filter((e) => visibleIds.has(e.id)),
    relations: presetRelations.filter(
      (r) => visibleIds.has(r.sourceEntityId) && visibleIds.has(r.targetEntityId),
    ),
    matchedIds,
  };
}

export function computeNeighborHighlight(
  relations: ReadonlyArray<OntologyRelation>,
  focusEntityId: string | null,
): OntologyNeighborHighlight {
  if (!focusEntityId) {
    return { nodeIds: new Set<string>(), relationIds: new Set<string>() };
  }
  const nodeIds = new Set<string>([focusEntityId]);
  const relationIds = new Set<string>();
  for (const rel of relations) {
    if (rel.sourceEntityId === focusEntityId) {
      nodeIds.add(rel.targetEntityId);
      relationIds.add(rel.id);
    } else if (rel.targetEntityId === focusEntityId) {
      nodeIds.add(rel.sourceEntityId);
      relationIds.add(rel.id);
    }
  }
  return { nodeIds, relationIds };
}

export function computeOntologyGraphLayout(
  snapshot: OntologyGraphSnapshot,
  options?: {
    readonly preset?: OntologyFilterPreset | undefined;
    readonly searchQuery?: string | undefined;
  },
): OntologyGraphLayout {
  const { entities, relations, matchedIds } = filterOntologySnapshot(snapshot, options);
  if (entities.length === 0) {
    return {
      nodes: [],
      edges: [],
      lanes: [],
      width: 820,
      height: 440,
    };
  }

  const memoryCounts = countMemoriesByEntity(entities, snapshot.memoryLinks, snapshot.memories);
  const degreeMap = new Map<string, number>();
  for (const rel of relations) {
    degreeMap.set(rel.sourceEntityId, (degreeMap.get(rel.sourceEntityId) ?? 0) + 1);
    degreeMap.set(rel.targetEntityId, (degreeMap.get(rel.targetEntityId) ?? 0) + 1);
  }

  const grouped = new Map<OntologyEntityKind, OntologyEntity[]>();
  for (const kind of ONTOLOGY_LANE_ORDER) {
    grouped.set(kind, []);
  }
  for (const entity of entities) {
    const bucket = grouped.get(entity.kind);
    if (bucket) {
      bucket.push(entity);
    }
  }

  const activeKinds = ONTOLOGY_LANE_ORDER.filter((kind) => (grouped.get(kind)?.length ?? 0) > 0);
  const nodes: PositionedOntologyNode[] = [];
  const lanes: OntologyLaneHeader[] = [];
  const nodeById = new Map<string, PositionedOntologyNode>();

  let cursorX = PADDING_X;
  let maxRowCount = 1;

  for (let laneIdx = 0; laneIdx < activeKinds.length; laneIdx += 1) {
    const kind = activeKinds[laneIdx]!;
    const bucket = [...(grouped.get(kind) ?? [])].sort((a, b) => {
      const memDiff = (memoryCounts.get(b.id) ?? 0) - (memoryCounts.get(a.id) ?? 0);
      if (memDiff !== 0) return memDiff;
      const degDiff = (degreeMap.get(b.id) ?? 0) - (degreeMap.get(a.id) ?? 0);
      if (degDiff !== 0) return degDiff;
      return a.name.localeCompare(b.name);
    });

    const subColCount = Math.max(1, Math.ceil(bucket.length / MAX_ROWS_PER_SUBCOL));
    const rowsInLane = Math.ceil(bucket.length / subColCount);
    if (rowsInLane > maxRowCount) maxRowCount = rowsInLane;

    const laneWidth = NODE_WIDTH + (subColCount - 1) * SUBCOL_SPACING;
    lanes.push({
      kind,
      x: cursorX,
      width: laneWidth,
      count: bucket.length,
    });

    for (let i = 0; i < bucket.length; i += 1) {
      const entity = bucket[i]!;
      const subCol = Math.floor(i / rowsInLane);
      const row = i % rowsInLane;
      const x = cursorX + subCol * SUBCOL_SPACING;
      const y = PADDING_TOP + row * ROW_SPACING;
      const positioned: PositionedOntologyNode = {
        entity,
        x,
        y,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        memoryCount: memoryCounts.get(entity.id) ?? 0,
        degree: degreeMap.get(entity.id) ?? 0,
        laneIndex: laneIdx,
        matchedSearch: matchedIds.has(entity.id),
      };
      nodes.push(positioned);
      nodeById.set(entity.id, positioned);
    }

    cursorX += laneWidth + (COL_SPACING - NODE_WIDTH);
  }

  const totalWidth = Math.max(820, cursorX - (COL_SPACING - NODE_WIDTH) + PADDING_X);
  const totalHeight = Math.max(
    440,
    PADDING_TOP + (maxRowCount - 1) * ROW_SPACING + NODE_HEIGHT + PADDING_BOTTOM,
  );

  // Count parallel edges between the same unordered pair so curves do not overlap.
  const pairIndex = new Map<string, number>();
  const edges: PositionedOntologyEdge[] = [];

  for (const relation of relations) {
    const source = nodeById.get(relation.sourceEntityId);
    const target = nodeById.get(relation.targetEntityId);
    if (!source || !target) continue;

    const pairKey =
      source.entity.id < target.entity.id
        ? `${source.entity.id}::${target.entity.id}`
        : `${target.entity.id}::${source.entity.id}`;
    const parallelIdx = pairIndex.get(pairKey) ?? 0;
    pairIndex.set(pairKey, parallelIdx + 1);
    const curveOffset =
      parallelIdx === 0 ? 0 : (parallelIdx % 2 === 1 ? 1 : -1) * 22 * Math.ceil(parallelIdx / 2);

    const sameColumn = Math.abs(source.x - target.x) < 12;
    let path: string;
    let labelX: number;
    let labelY: number;

    if (sameColumn) {
      const startX = source.x + source.width;
      const startY = source.y + source.height / 2;
      const endX = target.x + target.width;
      const endY = target.y + target.height / 2;
      const arc = 48 + Math.abs(curveOffset) + Math.min(40, Math.abs(endY - startY) * 0.16);
      path = `M ${startX} ${startY} C ${startX + arc} ${startY}, ${endX + arc} ${endY}, ${endX} ${endY}`;
      labelX = startX + arc * 0.78;
      labelY = (startY + endY) / 2;
    } else {
      const leftToRight = source.x < target.x;
      const startX = leftToRight ? source.x + source.width : source.x;
      const startY = source.y + source.height / 2;
      const endX = leftToRight ? target.x : target.x + target.width;
      const endY = target.y + target.height / 2;
      const dx = Math.max(40, Math.abs(endX - startX) * 0.45);
      const cp1X = leftToRight ? startX + dx : startX - dx;
      const cp2X = leftToRight ? endX - dx : endX + dx;
      const cp1Y = startY + curveOffset;
      const cp2Y = endY + curveOffset;
      path = `M ${startX} ${startY} C ${cp1X} ${cp1Y}, ${cp2X} ${cp2Y}, ${endX} ${endY}`;
      labelX = (startX + endX) / 2;
      labelY = (startY + endY) / 2 + curveOffset * 0.65 - 6;
    }

    edges.push({
      relation,
      path,
      labelX,
      labelY,
      sourceId: source.entity.id,
      targetId: target.entity.id,
    });
  }

  return {
    nodes,
    edges,
    lanes,
    width: totalWidth,
    height: totalHeight,
  };
}
