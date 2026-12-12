import { describe, expect, it } from "vite-plus/test";
import type {
  BotMemoryEntry,
  MemoryEntityLink,
  OntologyEntity,
  OntologyGraphSnapshot,
  OntologyRelation,
} from "@botvis/contracts";

import {
  computeNeighborHighlight,
  computeOntologyGraphLayout,
  filterOntologySnapshot,
} from "./ontologyGraph.logic.ts";

function makeEntity(
  id: string,
  kind: OntologyEntity["kind"],
  name: string,
  extra?: Partial<OntologyEntity>,
): OntologyEntity {
  return {
    id,
    ownerId: "local",
    kind,
    refType: null,
    refId: null,
    name,
    summary: "",
    tags: [],
    metadata: {},
    origin: "discovered",
    status: "active",
    createdAt: "2026-12-05T00:00:00Z",
    updatedAt: "2026-12-05T00:00:00Z",
    ...extra,
  };
}

function makeRelation(
  id: string,
  sourceEntityId: string,
  targetEntityId: string,
  relationType: OntologyRelation["relationType"],
): OntologyRelation {
  return {
    id,
    ownerId: "local",
    sourceEntityId,
    targetEntityId,
    relationType,
    label: "",
    confidence: 1,
    origin: "discovered",
    sourceRef: null,
    metadata: {},
    status: "active",
    createdAt: "2026-12-05T00:00:00Z",
    updatedAt: "2026-12-05T00:00:00Z",
  };
}

function sampleSnapshot(): OntologyGraphSnapshot {
  const entities: OntologyEntity[] = [
    makeEntity("pl-1", "product_line", "Cloud Suite", { tags: ["core"] }),
    makeEntity("proj-web", "project", "Admin Web", {
      refType: "project",
      refId: "p-web",
      tags: ["frontend"],
    }),
    makeEntity("proj-api", "project", "Core API", {
      refType: "project",
      refId: "p-api",
      tags: ["backend"],
    }),
    makeEntity("env-cnb", "environment", "CNB CI/Registry"),
    makeEntity("conv-1", "conversation", "Auth Migration Discussion", {
      refType: "conversation",
      refId: "c-1",
    }),
    makeEntity("dec-1", "decision", "Adopt JWT Short-Lived Tokens"),
  ];

  const relations: OntologyRelation[] = [
    makeRelation("rel-1", "proj-web", "pl-1", "belongs_to"),
    makeRelation("rel-2", "proj-api", "pl-1", "belongs_to"),
    makeRelation("rel-3", "proj-web", "proj-api", "consumes_api"),
    makeRelation("rel-4", "proj-api", "env-cnb", "deploys_to"),
    makeRelation("rel-5", "conv-1", "proj-api", "discusses"),
    makeRelation("rel-6", "dec-1", "conv-1", "decided_in"),
  ];

  const memoryLinks: MemoryEntityLink[] = [
    {
      memoryId: "mem-1",
      entityId: "proj-api",
      role: "subject",
      createdAt: "2026-12-05T00:00:00Z",
    },
  ];

  const memories: BotMemoryEntry[] = [
    {
      id: "mem-1",
      botId: "bot-1",
      scope: "project",
      projectId: "p-api",
      taskId: null,
      sourceRef: "manual",
      contentRef: "mem-1",
      content: "Core API runs on port 4000",
      topics: ["services/ports"],
      userLocked: false,
      status: "active",
      createdAt: "2026-12-05T00:00:00Z",
      updatedAt: "2026-12-05T00:00:00Z",
    },
    {
      id: "mem-2",
      botId: "bot-2",
      scope: "project",
      projectId: "p-api",
      taskId: null,
      sourceRef: "manual",
      contentRef: "mem-2",
      content: "Always run pnpm test before deploy",
      userLocked: true,
      status: "active",
      createdAt: "2026-12-05T00:00:00Z",
      updatedAt: "2026-12-05T00:00:00Z",
    },
  ];

  return {
    entities,
    relations,
    memoryLinks,
    memories,
    stats: {
      entityCount: entities.length,
      relationCount: relations.length,
      globalMemoryCount: 0,
      sharedProjectMemoryCount: 2,
      linkedMemoryCount: 1,
    },
  };
}

describe("ontologyGraph.logic", () => {
  it("computes deterministic lane-ordered positions, memory counts, and SVG edge paths", () => {
    const snapshot = sampleSnapshot();
    const layout = computeOntologyGraphLayout(snapshot, { preset: "all" });

    expect(layout.nodes).toHaveLength(6);
    expect(layout.edges).toHaveLength(6);
    expect(layout.lanes.map((lane) => lane.kind)).toEqual([
      "product_line",
      "project",
      "environment",
      "conversation",
      "decision",
    ]);

    const apiNode = layout.nodes.find((n) => n.entity.id === "proj-api");
    const webNode = layout.nodes.find((n) => n.entity.id === "proj-web");
    const plNode = layout.nodes.find((n) => n.entity.id === "pl-1");
    expect(apiNode?.memoryCount).toBe(2);
    expect(webNode?.memoryCount).toBe(0);
    expect(plNode && apiNode && plNode.x < apiNode.x).toBe(true);
    // Same-lane nodes do not overlap vertically
    expect(apiNode && webNode && apiNode.y !== webNode.y).toBe(true);
    expect(layout.edges.every((edge) => edge.path.startsWith("M "))).toBe(true);
  });

  it("filters by preset (projects, sessions, infra) and search query with 1-hop context", () => {
    const snapshot = sampleSnapshot();

    const projectPreset = filterOntologySnapshot(snapshot, { preset: "projects" });
    expect(projectPreset.entities.map((e) => e.id).sort()).toEqual([
      "env-cnb",
      "pl-1",
      "proj-api",
      "proj-web",
    ]);
    expect(projectPreset.relations.map((r) => r.id).sort()).toEqual([
      "rel-1",
      "rel-2",
      "rel-3",
      "rel-4",
    ]);

    const sessionPreset = filterOntologySnapshot(snapshot, { preset: "sessions" });
    expect(sessionPreset.entities.map((e) => e.id).sort()).toEqual([
      "conv-1",
      "dec-1",
      "proj-api",
      "proj-web",
    ]);
    expect(sessionPreset.relations.map((r) => r.id).sort()).toEqual(["rel-5", "rel-6"]);

    // Searching "JWT" matches dec-1 and pulls in its 1-hop neighbor conv-1
    const searchResult = filterOntologySnapshot(snapshot, {
      preset: "all",
      searchQuery: "jwt",
    });
    expect([...searchResult.matchedIds]).toEqual(["dec-1"]);
    expect(searchResult.entities.map((e) => e.id).sort()).toEqual(["conv-1", "dec-1"]);
    expect(searchResult.relations.map((r) => r.id)).toEqual(["rel-6"]);

    const linked = {
      ...snapshot,
      memoryLinks: snapshot.memoryLinks.map((link) => ({ ...link, entityId: "dec-1" })),
    };
    const topic = { searchQuery: "services" };
    expect([...filterOntologySnapshot(linked, topic).matchedIds].sort()).toEqual([
      "dec-1",
      "proj-api",
    ]);
    expect([...filterOntologySnapshot({ ...linked, memoryLinks: [] }, topic).matchedIds]).toEqual([
      "proj-api",
    ]);
    expect([
      ...filterOntologySnapshot(linked, { searchQuery: "delivery/deployment" }).matchedIds,
    ]).toEqual(["proj-api"]);
    const forgotten = {
      ...linked,
      memories: linked.memories.map((mem) => ({ ...mem, status: "forgotten" as const })),
    };
    expect(filterOntologySnapshot(forgotten, topic).matchedIds.size).toBe(0);
    expect(
      computeOntologyGraphLayout(forgotten).nodes.find((n) => n.entity.id === "dec-1")?.memoryCount,
    ).toBe(0);
  });

  it("highlights directly connected neighbors and incident relations for a focused node", () => {
    const snapshot = sampleSnapshot();
    const highlight = computeNeighborHighlight(snapshot.relations, "proj-api");

    expect([...highlight.nodeIds].sort()).toEqual([
      "conv-1",
      "env-cnb",
      "pl-1",
      "proj-api",
      "proj-web",
    ]);
    expect([...highlight.relationIds].sort()).toEqual(["rel-2", "rel-3", "rel-4", "rel-5"]);

    const empty = computeNeighborHighlight(snapshot.relations, null);
    expect(empty.nodeIds.size).toBe(0);
    expect(empty.relationIds.size).toBe(0);
  });
});
