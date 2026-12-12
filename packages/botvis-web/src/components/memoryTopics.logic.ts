import type { BotMemoryEntry } from "@botvis/contracts";
import { effectiveMemoryTopics, normalizeMemoryTopics } from "@botvis/contracts/memory-topics";

export function parseMemoryTopics(text: string) {
  try {
    return normalizeMemoryTopics(
      text
        .split(/[,，、\n]/u)
        .map((topic) => topic.trim())
        .filter(Boolean),
    );
  } catch {
    return null;
  }
}

type TopicMemory = Parameters<typeof effectiveMemoryTopics>[0] & Pick<BotMemoryEntry, "status">;

export function visibleMemoryTopics(memory: TopicMemory) {
  return memory.status && memory.status !== "active" ? [] : effectiveMemoryTopics(memory);
}

export function groupMemoriesByTopic<T extends TopicMemory>(memories: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const memory of memories) {
    const paths = new Set<string>();
    for (const topic of visibleMemoryTopics(memory)) {
      const segments = topic.split("/");
      for (let depth = 1; depth <= segments.length; depth++) {
        paths.add(segments.slice(0, depth).join("/"));
      }
    }
    for (const path of paths) {
      const group = groups.get(path);
      if (group) group.push(memory);
      else groups.set(path, [memory]);
    }
  }
  return groups;
}
