import type { BotMemoryCategory, BotMemoryScope } from "./domain.ts";
import { MEMORY_CONCEPTS } from "./memory-relevance.ts";

export function normalizeMemoryTopics(topics: unknown): string[] {
  if (topics === undefined) return [];
  if (!Array.isArray(topics) || topics.length > 12) {
    throw new Error("Invalid memory topics. Supply an array of up to 12 paths.");
  }
  const unique = new Set<string>();
  for (const topic of topics) {
    if (typeof topic !== "string") throw new Error("Invalid memory topic. Expected a string.");
    const path = topic.normalize("NFKC");
    const parts = path.split("/").map((part) => part.trim());
    if (
      /[\p{Cc}\p{Zl}\p{Zp}\\]/u.test(path) ||
      parts.length > 4 ||
      parts.some((part) => !part || part === "." || part === ".." || Array.from(part).length > 48)
    ) {
      throw new Error(
        "Invalid memory topic. Use one to four non-empty segments of at most 48 characters.",
      );
    }
    unique.add(parts.join("/"));
  }
  return [...unique];
}

export function topicsForText(text: string): string[] {
  const normalized = text.normalize("NFKC").toLowerCase();
  return MEMORY_CONCEPTS.filter(({ pattern }) => pattern.test(normalized)).map(
    ({ topic }) => topic,
  );
}

// Keep inferred topics derived so edits and old records never retain a stale classification.
export function effectiveMemoryTopics(memory: {
  readonly topics?: readonly string[] | undefined;
  readonly category?: BotMemoryCategory | undefined;
  readonly summary?: string | null | undefined;
  readonly content?: string | null | undefined;
  readonly scope: BotMemoryScope;
}): string[] {
  if (memory.topics?.length) return [...memory.topics];
  if (memory.category === "preference" || memory.category === "constraint")
    return [`core/${memory.category}`];
  const preview = Array.from((memory.content ?? "").slice(0, 192))
    .slice(0, 96)
    .join("");
  const auto = topicsForText(`${memory.summary ?? ""} ${preview}`.slice(0, 8192));
  return auto.length ? auto : [`${memory.scope}/${memory.category ?? "fact"}`];
}

export function memoryBrief(entry: {
  summary?: string | null | undefined;
  content?: string | null | undefined;
  contentRef: string;
}) {
  const content = (entry.summary?.trim() || entry.content || entry.contentRef)
    .replace(/\s+/gu, " ")
    .trim();
  const chars = Array.from(content.slice(0, 194));
  return chars.length > 96 ? chars.slice(0, 95).join("") + "…" : content;
}
