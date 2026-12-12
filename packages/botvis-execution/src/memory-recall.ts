import { resolveMemoryRecallMode } from "@botvis/contracts";
import type { AssembledBotContext } from "./types.ts";

export function rankedMemories(
  context: Pick<
    AssembledBotContext,
    | "globalMemories"
    | "projectMemories"
    | "botMemories"
    | "conversationMemories"
    | "taskMemories"
    | "relatedProjectMemories"
  >,
  relevance: (text: string) => number,
  search = false,
  entityHits: ReadonlySet<string> = new Set(),
) {
  const ranked = [];
  const entries = [
    ...context.conversationMemories,
    ...context.taskMemories,
    ...context.projectMemories,
    ...context.botMemories,
    ...context.globalMemories,
    ...context.relatedProjectMemories,
  ];
  for (const entry of entries) {
    const related = "sourceProjectName" in entry;
    const always = !search && !related && resolveMemoryRecallMode(entry) === "always";
    const body = (entry.content ?? entry.summary ?? entry.contentRef).trim();
    const linked = entry.linkedEntityIds?.some((id) => entityHits.has(id));
    const score = always ? 0 : relevance(`${entry.summary ?? ""} ${body}`) + (linked ? 0.5 : 0);
    if (!body || (!always && score === 0)) continue;
    const priority = !always
      ? 0
      : entry.userLocked && entry.category === "constraint"
        ? 3
        : entry.category === "constraint" || entry.userLocked
          ? 2
          : 1;
    ranked.push({ entry, body, priority, score });
  }
  return ranked.sort(
    (a, b) =>
      b.priority - a.priority ||
      b.score - a.score ||
      b.entry.updatedAt.localeCompare(a.entry.updatedAt) ||
      a.entry.id.localeCompare(b.entry.id),
  );
}
