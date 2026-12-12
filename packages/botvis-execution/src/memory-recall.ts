import { resolveMemoryRecallMode } from "@botvis/contracts";
import { effectiveMemoryTopics, topicsForText } from "@botvis/contracts/memory-topics";
import type { MemoryGraphHit } from "./memory-graph.ts";
import type { AssembledBotContext, BotMemoryEntry } from "./types.ts";

type Candidates = Pick<
  AssembledBotContext,
  | "globalMemories"
  | "projectMemories"
  | "botMemories"
  | "conversationMemories"
  | "taskMemories"
  | "relatedProjectMemories"
>;

export function memoryEntries(context: Candidates) {
  return [
    ...context.conversationMemories,
    ...context.taskMemories,
    ...context.projectMemories,
    ...context.botMemories,
    ...context.globalMemories,
    ...context.relatedProjectMemories,
  ];
}

export function memoryConnections(
  entry: BotMemoryEntry,
  graph: ReadonlyMap<string, MemoryGraphHit>,
) {
  const hits: MemoryGraphHit[] = [];
  for (const hit of graph.values()) {
    const ref = hit.entity.refId;
    if (
      entry.linkedEntityIds?.includes(hit.entityId) ||
      (ref &&
        ((entry.scope === "project" &&
          hit.entity.refType === "project" &&
          entry.projectId === ref) ||
          (entry.scope === "conversation" &&
            hit.entity.refType === "conversation" &&
            entry.conversationId === ref) ||
          (entry.scope === "task" && hit.entity.refType === "task" && entry.taskId === ref)))
    )
      hits.push(hit);
  }
  return hits;
}

export function rankedMemories(
  context: Candidates,
  relevance: (text: string) => number,
  options: {
    search?: boolean;
    graph?: ReadonlyMap<string, MemoryGraphHit>;
    query?: string | undefined;
  } = {},
) {
  const ranked = [];
  const query = options.query?.normalize("NFKC").toLowerCase().slice(0, 4096) ?? "";
  const intents = new Set(topicsForText(query));
  for (const entry of memoryEntries(context)) {
    const related = "sourceProjectName" in entry;
    const always = !options.search && !related && resolveMemoryRecallMode(entry) === "always";
    const body = (entry.content ?? entry.summary ?? entry.contentRef).trim();
    if (!body) continue;
    const topics = effectiveMemoryTopics(entry);
    const exact = topics.find((topic) => topic.length > 1 && query.includes(topic.toLowerCase()));
    // Mentioning the current project sets scope. Only explicit bindings or a traversed edge rank a memory.
    const graphHit =
      options.graph &&
      memoryConnections(entry, options.graph).find(
        (hit) => hit.selected && (hit.hop > 0 || entry.linkedEntityIds?.includes(hit.entityId)),
      );
    const intent = topics.find(
      (topic) =>
        intents.has(topic) ||
        (entry.topics?.length && topicsForText(topic).some((t) => intents.has(t))),
    );
    const topicScore = entry.topics?.length ? relevance(topics.join(" ")) : 0;
    const textScore = always ? 0 : relevance(`${entry.summary ?? ""} ${body}`);
    const reason = always
      ? "always"
      : exact
        ? `topic → ${exact}`
        : (graphHit?.reason ??
          (intent || topicScore > 0 ? `topic → ${intent ?? topics[0]}` : "text"));
    const score = always
      ? 0
      : (exact ? 5 : graphHit ? 4 : intent ? 2 : 0) + Math.max(topicScore, textScore);
    if (!always && score === 0) continue;
    const priority = !always
      ? 0
      : entry.userLocked && entry.category === "constraint"
        ? 3
        : entry.category === "constraint" || entry.userLocked
          ? 2
          : 1;
    ranked.push({ entry, body, priority, score, reason, topic: exact ?? intent ?? topics[0] });
  }
  return ranked.sort(
    (a, b) =>
      b.priority - a.priority ||
      b.score - a.score ||
      b.entry.updatedAt.localeCompare(a.entry.updatedAt) ||
      a.entry.id.localeCompare(b.entry.id),
  );
}
