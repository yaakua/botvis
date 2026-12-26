// @effect-diagnostics nodeBuiltinImport:off
import type * as NodeSqlite from "node:sqlite";
import type { BotMemoryCategory, BotMemoryRecallMode, BotMemoryScope } from "@botvis/contracts";
import { effectiveMemoryTopics } from "@botvis/contracts/memory-topics";

/**
 * Maximum body length (in characters) for a non-locked "always" memory to be
 * inlined verbatim into L0 (`stableText`). Longer entries automatically fold
 * into the progressive L1 summary/topic index and are read on demand via
 * `botvis_read_memory`.
 */
export const MAX_INLINE_ALWAYS_CHARS = 240;

const MAX_AUTO_ENTITY_LINKS = 12;

const LINKABLE_ENTITY_KINDS = new Set([
  "project",
  "product_line",
  "environment",
  "decision",
  "document",
  "service",
]);

const GENERIC_ENTITY_NAMES = new Set([
  "inbox",
  "tasks-inbox",
  "default",
  "local",
  "workspace",
  "home",
  "root",
  "app",
  "web",
  "server",
  "client",
  "test",
  "demo",
  "tmp",
  "temp",
  "botvis-chat",
  "bot",
  "project",
  "general",
  "misc",
  "notes",
]);

const CJK_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const ASCII_ALNUM_START = /^[a-z0-9]/i;
const ASCII_ALNUM_END = /[a-z0-9]$/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseMetadata(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function extractHostname(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = /^https?:\/\//i.test(trimmed) ? new URL(trimmed) : new URL(`https://${trimmed}`);
    const host = url.hostname.replace(/^www\./i, "").toLowerCase();
    return host.includes(".") && host.length >= 4 ? host : null;
  } catch {
    return null;
  }
}

function collectEntityMatchTokens(name: string, metadata: Record<string, unknown>): string[] {
  const candidates: string[] = [name];
  if (Array.isArray(metadata.aliases)) {
    for (const alias of metadata.aliases) {
      if (typeof alias === "string") candidates.push(alias);
    }
  }
  const urlHost = extractHostname(metadata.url);
  if (urlHost) candidates.push(urlHost);
  const domainHost = extractHostname(metadata.domain);
  if (domainHost) candidates.push(domainHost);

  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const normalized = raw.normalize("NFKC").trim().toLowerCase();
    if (!normalized || seen.has(normalized) || GENERIC_ENTITY_NAMES.has(normalized)) continue;
    const isCjk = CJK_PATTERN.test(normalized);
    const minLen = isCjk ? 2 : 3;
    if (Array.from(normalized).length < minLen) continue;
    seen.add(normalized);
    tokens.push(normalized);
  }
  return tokens;
}

function tokenMatchesText(normalizedText: string, token: string): boolean {
  if (!normalizedText.includes(token)) return false;
  if (CJK_PATTERN.test(token)) return true;
  const prefix = ASCII_ALNUM_START.test(token) ? "(?<![a-z0-9])" : "";
  const suffix = ASCII_ALNUM_END.test(token) ? "(?![a-z0-9])" : "";
  if (!prefix && !suffix) return true;
  return new RegExp(`${prefix}${escapeRegExp(token)}${suffix}`, "i").test(normalizedText);
}

interface EntityRow {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly ref_type: string | null;
  readonly ref_id: string | null;
  readonly metadata: string | null;
}

export interface InferMemoryEntityIdsInput {
  readonly ownerId?: string | undefined;
  readonly projectId?: string | null | undefined;
  readonly text: string;
  readonly maxLinks?: number | undefined;
}

/**
 * Deterministically infers active Knowledge Graph entity IDs mentioned in or
 * directly owned by a memory entry, so newly saved and legacy memories stay
 * wired into `memory_entity_links` without requiring manual linking.
 */
export function inferMemoryEntityIds(
  db: NodeSqlite.DatabaseSync,
  input: InferMemoryEntityIdsInput,
): string[] {
  const ownerId = input.ownerId?.trim() || "local";
  const maxLinks = Math.max(1, input.maxLinks ?? MAX_AUTO_ENTITY_LINKS);
  const normalizedText = input.text.normalize("NFKC").toLowerCase();
  const rows = db
    .prepare(
      `SELECT id, kind, name, ref_type, ref_id, metadata
       FROM ontology_entities
       WHERE status = 'active' AND owner_id = ?`,
    )
    .all(ownerId) as unknown as EntityRow[];

  if (rows.length === 0) return [];

  const matched: Array<{ id: string; score: number }> = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!LINKABLE_ENTITY_KINDS.has(row.kind)) continue;
    // Project-scoped memories are already scoped by `project_id`; don't redundantly
    // self-link them to their owning project entity or mentioning @project would falsely
    // rank every unrelated fact in that project as a direct entity binding.
    if (input.projectId && row.ref_type === "project" && row.ref_id === input.projectId) {
      continue;
    }
    if (!normalizedText) continue;
    const metadata = parseMetadata(row.metadata);
    const tokens = collectEntityMatchTokens(row.name, metadata);
    let bestLen = 0;
    for (const token of tokens) {
      if (token.length > bestLen && tokenMatchesText(normalizedText, token)) {
        bestLen = token.length;
      }
    }
    if (bestLen > 0 && !seen.has(row.id)) {
      seen.add(row.id);
      matched.push({ id: row.id, score: bestLen });
    }
  }

  matched.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return matched.map((item) => item.id).slice(0, maxLinks);
}

/** Derives a clean single-line summary when a legacy memory lacks one. */
export function deriveMemorySummary(
  content: string | null | undefined,
  contentRef: string,
): string {
  const raw = (content?.trim() || contentRef.trim()).replace(/\r\n?/g, "\n");
  const firstLine =
    raw
      .split("\n")
      .map((line) => line.replace(/^\s*(?:#{1,6}\s*|[-*•]\s*)/u, "").trim())
      .find((line) => line.length > 0) ?? raw.trim();
  const compact = firstLine.replace(/\s+/gu, " ").trim();
  const chars = Array.from(compact);
  return chars.length > 120 ? chars.slice(0, 119).join("") + "…" : compact;
}

export interface LegacyMemoryReorganizationReport {
  readonly demotedCount: number;
  readonly summarizedCount: number;
  readonly entityLinkedCount: number;
}

interface ActiveMemoryRow {
  readonly id: string;
  readonly owner_id: string | null;
  readonly scope: BotMemoryScope;
  readonly project_id: string | null;
  readonly category: BotMemoryCategory | null;
  readonly recall_mode: BotMemoryRecallMode | null;
  readonly summary: string | null;
  readonly content_ref: string;
  readonly content: string | null;
  readonly user_locked: number;
}

/**
 * Idempotent v8 upgrade migration: demotes oversized (>240 chars) non-locked
 * always-loaded memories to `on_demand`, backfills missing summaries, and links
 * active Knowledge Graph entities without mutating explicit topics.
 */
export function reorganizeLegacyMemories(
  db: NodeSqlite.DatabaseSync,
  nowIso: string,
): LegacyMemoryReorganizationReport {
  const memories = db
    .prepare(
      `SELECT id, owner_id, scope, project_id, category, recall_mode, summary, content_ref, content, user_locked
       FROM bot_memories
       WHERE status = 'active'`,
    )
    .all() as unknown as ActiveMemoryRow[];

  if (memories.length === 0) {
    return { demotedCount: 0, summarizedCount: 0, entityLinkedCount: 0 };
  }

  const updateRecallMode = db.prepare("UPDATE bot_memories SET recall_mode = ? WHERE id = ?");
  const updateSummary = db.prepare("UPDATE bot_memories SET summary = ? WHERE id = ?");
  const listTopics = db.prepare("SELECT topic FROM memory_topic_links WHERE memory_id = ?");
  const insertEntityLink = db.prepare(
    "INSERT OR IGNORE INTO memory_entity_links (memory_id, entity_id, role, created_at) VALUES (?, ?, 'subject', ?)",
  );

  let demotedCount = 0;
  let summarizedCount = 0;
  let entityLinkedCount = 0;

  for (const row of memories) {
    const category = (row.category ?? "fact") as BotMemoryCategory;
    const recallMode = (row.recall_mode ?? "auto") as BotMemoryRecallMode;
    const userLocked = Boolean(row.user_locked);
    const body = (row.content ?? "").trim();

    // 1. Demote oversized non-locked always-loaded entries to on_demand.
    const effectivelyAlways = recallMode === "always";
    if (!userLocked && effectivelyAlways && body.length > MAX_INLINE_ALWAYS_CHARS) {
      updateRecallMode.run("on_demand", row.id);
      demotedCount += 1;
    }

    // 2. Backfill blank summaries.
    let summary = row.summary?.trim() ?? "";
    if (!summary) {
      summary = deriveMemorySummary(row.content, row.content_ref);
      if (summary) {
        updateSummary.run(summary, row.id);
        summarizedCount += 1;
      }
    }

    // 3. Backfill Knowledge Graph entity links (additive only; preserves manual links).
    const explicitTopics = (listTopics.all(row.id) as Array<{ topic: string }>).map((t) => t.topic);
    const effectiveTopics =
      explicitTopics.length > 0
        ? explicitTopics
        : effectiveMemoryTopics({
            category,
            summary,
            content: row.content,
            scope: row.scope,
          });
    const inferredEntities = inferMemoryEntityIds(db, {
      ownerId: row.owner_id ?? "local",
      projectId: row.project_id,
      text: [summary, body, effectiveTopics.join(" ")].filter(Boolean).join("\n"),
    });
    for (const entityId of inferredEntities) {
      const res = insertEntityLink.run(row.id, entityId, nowIso);
      if (Number(res.changes ?? 0) > 0) entityLinkedCount += 1;
    }
  }

  return { demotedCount, summarizedCount, entityLinkedCount };
}
