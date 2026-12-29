import { resolveMemoryRecallMode } from "@botvis/contracts";
import { effectiveMemoryTopics, topicsForText } from "@botvis/contracts/memory-topics";
import { matchTurnMemory, type memoryIntent } from "./memory-trigger.ts";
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

export interface RankedMemory {
  readonly entry: BotMemoryEntry;
  readonly trigger?: "intent";
  readonly clause?: string;
  readonly body: string;
  readonly priority: 0 | 1 | 2 | 3;
  readonly score: number;
  readonly reason: string;
  readonly matchReason: string | null;
  readonly topic: string;
}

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
    standingOnly?: boolean;
    turn?: { intent: ReturnType<typeof memoryIntent>; projectId?: string | null | undefined };
    graph?: ReadonlyMap<string, MemoryGraphHit>;
    query?: string | undefined;
  } = {},
): RankedMemory[] {
  const ranked: RankedMemory[] = [];
  const query = options.query?.normalize("NFKC").toLowerCase().slice(0, 4096) ?? "";
  const intents = new Set(options.standingOnly ? [] : topicsForText(query));
  for (const entry of memoryEntries(context)) {
    const related = "sourceProjectName" in entry;
    const always = !options.search && !related && resolveMemoryRecallMode(entry) === "always";
    if (options.standingOnly && !always) continue;
    const body = (entry.content ?? entry.summary ?? entry.contentRef).trim();
    if (!body) continue;
    const topics = options.standingOnly ? [] : effectiveMemoryTopics(entry);
    const exact = topics.find((topic) => topic.length > 1 && query.includes(topic.toLowerCase()));
    // A project alone sets scope. Explicit searches may also browse its direct links.
    const graphHit =
      options.graph &&
      memoryConnections(entry, options.graph).find(
        (hit) =>
          hit.selected &&
          (hit.hop > 0 ||
            ((options.search || hit.entityKind !== "project") &&
              entry.linkedEntityIds?.includes(hit.entityId))),
      );
    const intent = topics.find(
      (topic) =>
        intents.has(topic) ||
        (entry.topics?.length && topicsForText(topic).some((t) => intents.has(t))),
    );
    const topicScore = entry.topics?.length ? relevance(topics.join(" ")) : 0;
    const textScore = relevance(`${entry.summary ?? ""} ${body}`);
    const matchReason = exact
      ? `topic → ${exact}`
      : (graphHit?.reason ??
        (intent || topicScore > 0
          ? `topic → ${intent ?? topics[0]}`
          : textScore > 0
            ? "text"
            : null));
    const score = (exact ? 5 : graphHit ? 4 : intent ? 2 : 0) + Math.max(topicScore, textScore);
    const match =
      !always && !options.search && options.turn
        ? matchTurnMemory(entry, options.turn.intent, score)
        : "legacy";
    if (match === "omit") continue;
    const triggered = match === "full";
    if (triggered && (related || (entry.projectId && entry.projectId !== options.turn?.projectId)))
      continue;
    if (!always && !triggered && score === 0) continue;
    const reason = always ? "always" : triggered ? "summary:intent" : (matchReason ?? "index");
    const priority: 0 | 1 | 2 | 3 = !always
      ? 0
      : entry.userLocked && entry.category === "constraint"
        ? 3
        : entry.category === "constraint" || entry.userLocked
          ? 2
          : 1;
    ranked.push({
      entry,
      ...(triggered ? { trigger: "intent" as const } : {}),
      body,
      priority,
      score,
      reason,
      matchReason,
      topic: exact ?? intent ?? topics[0] ?? `${entry.scope}/${entry.category ?? "fact"}`,
    });
  }
  return ranked.sort(
    (a, b) =>
      b.priority - a.priority ||
      Number(!!b.trigger) - Number(!!a.trigger) ||
      b.score - a.score ||
      b.entry.updatedAt.localeCompare(a.entry.updatedAt) ||
      a.entry.id.localeCompare(b.entry.id),
  );
}
