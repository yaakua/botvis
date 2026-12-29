import { resolveMemoryRecallMode } from "@botvis/contracts";
import {
  memoryBrief,
  effectiveMemoryTopics,
  normalizeMemoryTopics,
} from "@botvis/contracts/memory-topics";
import { memoryConnections } from "./memory-recall.ts";
import type { MemoryGraphHit } from "./memory-graph.ts";
import type { BotMemoryEntry } from "./types.ts";

export const READ_MEMORY_PAGE_CHARS = 4000;

export type MemoryLookup =
  | { kind: "list"; parent?: string | undefined; offset?: number | undefined }
  | { kind: "topic"; topic: string; offset?: number | undefined }
  | {
      kind: "read";
      id?: string | undefined;
      ids?: ReadonlyArray<string> | undefined;
      offset?: number | undefined;
    }
  | {
      kind: "related";
      entityId?: string | undefined;
      relation?: string | undefined;
      offset?: number | undefined;
    };

function page<T>(items: readonly T[], offset: number) {
  return {
    items: items.slice(offset, offset + 16),
    ...(offset + 16 < items.length ? { nextOffset: offset + 16 } : {}),
  };
}

function detailPage(text: string, offset = 0) {
  let end = offset + READ_MEMORY_PAGE_CHARS;
  if (end < text.length && /[\uD800-\uDBFF]/u.test(text.charAt(end - 1))) end--;
  return text.slice(offset, end);
}

export function lookupMemories(
  entries: readonly BotMemoryEntry[],
  graph: ReadonlyMap<string, MemoryGraphHit>,
  request: MemoryLookup,
) {
  const offset =
    request.offset && Number.isSafeInteger(request.offset) && request.offset > 0
      ? request.offset
      : 0;
  if (request.kind === "read") {
    const requestedIds = request.ids?.length
      ? [...new Set(request.ids.map((id) => id.trim()).filter(Boolean))].slice(0, 8)
      : request.id?.trim()
        ? [request.id.trim()]
        : [];
    if (requestedIds.length === 0) return { items: [] };
    if (requestedIds.length === 1) {
      const memory = entries.find((m) => m.id === requestedIds[0]);
      if (!memory) return { items: [] };
      const text = memory.content ?? memory.summary ?? memory.contentRef;
      const content = detailPage(text, offset);
      return {
        items: [
          {
            id: memory.id,
            scope: memory.scope,
            projectId: memory.projectId,
            topics: effectiveMemoryTopics(memory),
            content,
            updatedAt: memory.updatedAt,
          },
        ],
        ...(offset + content.length < text.length ? { nextOffset: offset + content.length } : {}),
      };
    }
    const items = [];
    for (const id of requestedIds) {
      const memory = entries.find((m) => m.id === id);
      if (!memory) continue;
      const text = memory.content ?? memory.summary ?? memory.contentRef;
      const content = detailPage(text);
      items.push({
        id: memory.id,
        scope: memory.scope,
        projectId: memory.projectId,
        topics: effectiveMemoryTopics(memory),
        content,
        ...(content.length < text.length ? { truncated: true } : {}),
        updatedAt: memory.updatedAt,
      });
    }
    return { items };
  }
  const prefix =
    request.kind === "topic" ? request.topic : request.kind === "list" ? request.parent : undefined;
  let path = "";
  if (prefix || request.kind === "topic") {
    try {
      path = normalizeMemoryTopics([prefix])[0]!;
    } catch {
      return { items: [] };
    }
  }
  const children = new Map<
    string,
    { topic: string; count: number; summary: string; hasChildren: boolean }
  >();
  const summaries = [];
  for (const entry of entries) {
    const topics = effectiveMemoryTopics(entry);
    if (request.kind === "list") {
      const seen = new Set<string>();
      for (const topic of topics) {
        if (path && !topic.startsWith(path + "/")) continue;
        const child = topic
          .split("/")
          .slice(0, path ? path.split("/").length + 1 : 1)
          .join("/");
        const row = children.get(child) ?? {
          topic: child,
          count: 0,
          summary: memoryBrief(entry),
          hasChildren: false,
        };
        if (!seen.has(child)) row.count++;
        seen.add(child);
        if (topic !== child) row.hasChildren = true;
        children.set(child, row);
      }
      continue;
    }
    if (request.kind === "topic" && !topics.some((t) => t === path || t.startsWith(path + "/")))
      continue;
    const connections = memoryConnections(entry, graph).filter(
      (hit) =>
        request.kind !== "related" ||
        ((!request.entityId || hit.entityId === request.entityId) &&
          (!request.relation || request.relation === hit.relationType)),
    );
    if (request.kind === "related" && !connections.length) continue;
    summaries.push({
      id: entry.id,
      scope: entry.scope,
      projectId: entry.projectId,
      topics,
      summary: memoryBrief(entry),
      recallMode: resolveMemoryRecallMode(entry),
      updatedAt: entry.updatedAt,
      entities: connections
        .slice(0, 8)
        .map((hit) => ({ id: hit.entityId, name: hit.entityName, via: hit.relationType })),
    });
  }
  if (request.kind === "list")
    return page(
      [...children.values()].sort((a, b) => a.topic.localeCompare(b.topic)),
      offset,
    );
  return page(summaries, offset);
}
