// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import type * as NodeSqlite from "node:sqlite";
import type { BotMemoryCategory, DomainEvent, MemoryProposal } from "./types.ts";

const PENDING_BACKFILL = "id GLOB 'history_v1_proposal_*' AND status = 'pending'";

export function normalizedMemoryText(text: string): string {
  return text
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .replace(/[.。!！]+$/u, "")
    .trimEnd();
}

interface Candidate {
  botId: string;
  scope: "global" | "bot" | "project";
  projectId: string | null;
  sourceRefs: readonly string[];
  content: string;
  category: BotMemoryCategory;
}

interface Evidence {
  scope?: unknown;
  botId?: unknown;
  projectId?: unknown;
  sourceRef?: unknown;
  content?: unknown;
  summary?: unknown;
}

function scopeKey({ scope, botId, projectId }: Evidence) {
  if (scope === "global") return "global";
  if (scope === "project" && typeof projectId === "string" && projectId)
    return `project:${projectId}`;
  if (scope === "bot" && typeof botId === "string" && botId) return `bot:${botId}`;
  return null;
}

function sourceKey(value: unknown) {
  const ref = typeof value === "string" ? value.trim() : "";
  return /^(manual|auto:conversation|chat|conversation:[^:]+)$/i.test(ref) ? "" : ref;
}

// A turn can resolve to a different scope after the Bot's project binding changes.
function sourceScope(source: string, scope: string | null) {
  return /^(?:turn|reply|conversation):[^:]+:.+$/u.test(source) ? "*" : scope;
}

function digest(scope: string, kind: "source" | "content" | "review", text = "") {
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify([scope, kind, text]))
    .digest("hex");
}

// These are suppression keys for historical replay. A fresh user request can still
// legitimately restore a preference that the user had previously removed.
export class MemoryHistory {
  private readonly db: NodeSqlite.DatabaseSync;
  private insert?: NodeSqlite.StatementSync;

  constructor(db: NodeSqlite.DatabaseSync) {
    this.db = db;
  }

  private add(key: string) {
    this.insert ??= this.db.prepare("INSERT OR IGNORE INTO memory_history_keys (key) VALUES (?)");
    this.insert.run(key);
  }

  remember(entry: Evidence): void {
    const scope = scopeKey(entry);
    const source = sourceKey(entry.sourceRef);
    const origin = sourceScope(source, scope);
    if (source && origin) this.add(digest(origin, "source", source));
    if (!scope) return;
    const content = entry.content ?? entry.summary;
    const text = typeof content === "string" ? normalizedMemoryText(content) : "";
    if (text) this.add(digest(scope, "content", text));
  }

  rememberProposal(proposal: MemoryProposal): void {
    this.remember({
      scope: proposal.targetScope,
      botId: proposal.botId,
      projectId: proposal.targetProjectId,
      sourceRef: proposal.sourceRef,
      content: proposal.proposedContent,
    });
  }

  hasPendingProposals(): boolean {
    return !!this.db
      .prepare(`SELECT 1 FROM bot_memory_proposals WHERE ${PENDING_BACKFILL} LIMIT 1`)
      .get();
  }

  removePendingProposals(): void {
    this.db.prepare(`DELETE FROM bot_memory_proposals WHERE ${PENDING_BACKFILL}`).run();
  }

  guard() {
    const has = this.db.prepare("SELECT 1 FROM memory_history_keys WHERE key = ?");
    const rules = this.db.prepare(`
      SELECT 1 FROM bot_memories WHERE scope = $scope AND status = 'active'
        AND COALESCE(created_by, '') <> 'history_v1'
        AND (category IN ('preference', 'constraint') OR user_locked = 1)
        AND (scope <> 'bot' OR bot_id = $bot)
        AND (scope <> 'project' OR project_id = $project)
      LIMIT 1`);
    const unknown = digest("*", "review");
    return (input: Candidate): "skip" | "review" | "allow" => {
      const scope = scopeKey(input);
      if (!scope) return "review";
      const text = normalizedMemoryText(input.content);
      if (!text || has.get(digest(scope, "content", text))) return "skip";
      const sources = input.sourceRefs.map(sourceKey).filter(Boolean);
      if (sources.some((source) => has.get(digest(sourceScope(source, scope)!, "source", source))))
        return "skip";
      if (!sources.length || has.get(unknown) || has.get(digest(scope, "review"))) return "review";
      return rules.get({ $scope: input.scope, $bot: input.botId, $project: input.projectId })
        ? "review"
        : "allow";
    };
  }

  exportKeys(): string[] {
    return this.db
      .prepare("SELECT key FROM memory_history_keys")
      .all()
      .map((row) => String(row.key));
  }

  importKeys(keys: readonly string[]) {
    for (const key of keys) {
      if (typeof key === "string" && /^[a-f0-9]{64}$/.test(key)) this.add(key);
    }
  }

  // Older edits and deletes omitted the original text. A prior save can identify
  // the source, or at least limit the need for review to the affected scope.
  recoverEvents(events: Iterable<Pick<DomainEvent, "type" | "aggregateId" | "payload">>) {
    const sources = new Map<string, Evidence>();
    for (const { type, aggregateId, payload } of events) {
      if (type === "memory.saved") {
        const entry = (payload.memory ?? payload) as Evidence;
        const { scope, botId, projectId, sourceRef } = entry;
        sources.set(aggregateId, { scope, botId, projectId, sourceRef });
        this.remember(entry);
      } else if (type === "memory.deleted" || type === "memory.updated") {
        const entry =
          sources.get(aggregateId) ?? (payload.memory as Evidence | undefined) ?? payload;
        if (entry.scope === "conversation" || entry.scope === "task") continue;
        const scope = scopeKey(entry);
        if (type === "memory.updated" && !scope) continue;
        if (!sources.has(aggregateId)) this.remember(entry);
        if (!sourceKey(entry.sourceRef) || !scope) {
          this.add(digest(scope ?? "*", "review"));
        }
      } else if (type === "memory_proposal.created" || type === "memory_proposal.resolved") {
        this.rememberProposal((payload.proposal ?? payload) as MemoryProposal);
      }
    }
  }

  migrate() {
    const entries = this.db.prepare(`
      SELECT scope, bot_id AS botId, project_id AS projectId, source_ref AS sourceRef, content, summary
        FROM bot_memories
      UNION ALL
      SELECT target_scope, bot_id, target_project_id, source_ref, proposed_content, proposed_summary
        FROM bot_memory_proposals`);
    for (const entry of entries.iterate()) this.remember(entry);
    const events = this.db.prepare(`
      SELECT type, aggregate_id, payload FROM events
      WHERE aggregate_type IN ('memory', 'memory_proposal')
        AND type IN ('memory.saved','memory.updated','memory.deleted','memory_proposal.created','memory_proposal.resolved')
      ORDER BY global_seq`);
    function* evidence() {
      for (const row of events.iterate()) {
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(String(row.payload)) ?? {};
        } catch {
          payload = {};
        }
        yield { type: String(row.type), aggregateId: String(row.aggregate_id), payload };
      }
    }
    this.recoverEvents(evidence());
  }
}
