import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  EVENT_LOG_PRUNE_MARK,
  EVENT_LOG_PRUNED_THROUGH,
} from "../persistence/OrchestrationEventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export class ProjectionMaintenanceError extends Schema.TaggedError<ProjectionMaintenanceError>()(
  "ProjectionMaintenanceError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface ProjectionMaintenanceV2Shape {
  /** Deletes events the projections already cover once they are older than the retained history. */
  readonly pruneEventStore: (betweenPages?: Effect.Effect<void>) => Effect.Effect<
    {
      readonly deletedEventCount: number;
      readonly deletedReceiptCount: number;
      readonly reclaimableBytes: number;
    },
    ProjectionMaintenanceError
  >;
  /** Builds compact text summaries for threads from their projected user/assistant messages. */
  readonly readThreadSummaries?: (
    threadIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyMap<string, string>, ProjectionMaintenanceError>;
  /** Purges heavy projection & event payload rows for already-deleted threads to reclaim SQLite space. */
  readonly purgeThreadPayloads?: (
    threadIds: ReadonlyArray<string>,
  ) => Effect.Effect<{ readonly purgedThreadCount: number }, ProjectionMaintenanceError>;
}

export class ProjectionMaintenanceV2 extends Context.Service<
  ProjectionMaintenanceV2,
  ProjectionMaintenanceV2Shape
>()("t3/orchestration-v2/ProjectionMaintenance/ProjectionMaintenanceV2") {}

// Reconnect replay and command-id retries read this tail; older cursors resync from a snapshot.
const RETAINED_EVENT_HISTORY = Duration.days(1);
// Small pages bound work on the reader worker and synchronous fallback.
const PAGE_SIZE = 50;
const REFERENCE_SCAN_WINDOW = 1000;

type MetadataRow = {
  readonly projection_name: string;
  readonly last_sequence: number;
  readonly updated_at: string;
};

export const layer: Layer.Layer<ProjectionMaintenanceV2, never, SqlClient.SqlClient> = Layer.effect(
  ProjectionMaintenanceV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const writeMetadata = (name: string, sequence: number, at: DateTime.Utc) => sql`
      INSERT INTO orchestration_v2_projection_metadata (
        projection_name, schema_version, last_sequence, updated_at
      )
      VALUES (
        ${name},
        ${ProjectionStore.ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION},
        ${sequence},
        ${DateTime.formatIso(at)}
      )
      ON CONFLICT(projection_name) DO UPDATE SET
        last_sequence = excluded.last_sequence,
        updated_at = excluded.updated_at
    `;

    // Collects anchors whose prompt later rows borrow through promptSequence.
    const readPromptReferences = Effect.fnUntraced(function* (
      afterSequence: number,
      throughSequence: number,
      betweenPages: Effect.Effect<void>,
    ) {
      const referenced = new Set<number>();
      for (let cursor = afterSequence; cursor < throughSequence;) {
        const windowEnd = Math.min(cursor + REFERENCE_SCAN_WINDOW, throughSequence);
        const rows = yield* sql<{ readonly prompt_sequence: number }>`
          SELECT json_extract(payload_json, '$.promptSequence') AS prompt_sequence
          FROM orchestration_events
          WHERE sequence > ${cursor}
            AND sequence <= ${windowEnd}
            AND event_type IN ('subagent.updated', 'turn-item.updated')
            AND json_type(payload_json, '$.promptSequence') = 'integer'
        `.pipe(NodeSqliteClient.readOnly);
        for (const row of rows) referenced.add(row.prompt_sequence);
        cursor = windowEnd;
        yield* betweenPages;
      }
      return referenced;
    });

    const pruneEvents = Effect.fnUntraced(function* (
      throughSequence: number,
      head: number,
      betweenPages: Effect.Effect<void>,
    ) {
      const referenced = yield* readPromptReferences(throughSequence, head, betweenPages);
      // Stream heads at or below the boundary are kept, so the anchors they borrow must stay too.
      const keptHeadReferences = yield* sql<{ readonly prompt_sequence: number }>`
        SELECT json_extract(event.payload_json, '$.promptSequence') AS prompt_sequence
        FROM (
          SELECT MAX(sequence) AS sequence FROM orchestration_events
          GROUP BY aggregate_kind, stream_id
        ) AS heads
        JOIN orchestration_events AS event ON event.sequence = heads.sequence
        WHERE heads.sequence <= ${throughSequence}
          AND event.event_type IN ('subagent.updated', 'turn-item.updated')
          AND json_type(event.payload_json, '$.promptSequence') = 'integer'
      `.pipe(NodeSqliteClient.readOnly);
      for (const row of keptHeadReferences) referenced.add(row.prompt_sequence);
      yield* betweenPages;
      let referencesThrough = head;
      let deleted = 0;
      let cursor = 0;
      while (cursor < throughSequence) {
        const rows = yield* sql<{ readonly sequence: number; readonly prunable: number }>`
          SELECT
            event.sequence,
            CASE
              WHEN event.application_event_version = 1 THEN 0
              -- The legacy importer treats a thread without thread.created as not yet imported.
              WHEN event.event_type = 'thread.created' THEN 0
              -- Codex usage history reads the selection a run attempt started with.
              WHEN event.event_type = 'run.updated'
                AND json_extract(event.payload_json, '$.status') = 'running' THEN 0
              -- The newest row keeps each stream's high water, stream_version, and snapshot sequence.
              WHEN event.sequence = (
                SELECT MAX(newer.sequence) FROM orchestration_events AS newer
                WHERE newer.aggregate_kind = event.aggregate_kind
                  AND newer.stream_id = event.stream_id
              ) THEN 0
              ELSE 1
            END AS prunable
          FROM orchestration_events AS event
          WHERE event.sequence > ${cursor}
            AND event.sequence <= ${throughSequence}
          ORDER BY event.sequence ASC
          LIMIT ${PAGE_SIZE}
        `.pipe(NodeSqliteClient.readOnly);
        const candidates = rows.filter((row) => row.prunable === 1).map((row) => row.sequence);
        // Never hold a transaction or the reader lock across a yield or a rest.
        yield* Effect.yieldNow;
        if (candidates.length > 0) {
          deleted += yield* sql.withTransaction(
            Effect.gen(function* () {
              // Rows appended since the reference scan may borrow a prompt from a candidate.
              const appended = yield* sql<{
                readonly sequence: number;
                readonly prompt_sequence: number | null;
              }>`
                SELECT
                  sequence,
                  CASE
                    WHEN event_type IN ('subagent.updated', 'turn-item.updated')
                      AND json_type(payload_json, '$.promptSequence') = 'integer'
                    THEN json_extract(payload_json, '$.promptSequence')
                  END AS prompt_sequence
                FROM orchestration_events
                WHERE sequence > ${referencesThrough}
              `;
              for (const row of appended) {
                if (row.prompt_sequence !== null) referenced.add(row.prompt_sequence);
                referencesThrough = Math.max(referencesThrough, row.sequence);
              }
              const obsolete = candidates.filter((sequence) => !referenced.has(sequence));
              if (obsolete.length === 0) return 0;
              yield* sql`DELETE FROM orchestration_events WHERE sequence IN ${sql.in(obsolete)}`;
              return obsolete.length;
            }),
          );
          yield* Effect.yieldNow;
        }
        // Rest after every page, including the last, so the next loop starts a fresh slice.
        yield* betweenPages;
        if (rows.length < PAGE_SIZE) break;
        cursor = rows.at(-1)?.sequence ?? throughSequence;
      }
      return deleted;
    });

    // Imported legacy threads are served from v2 rows; their v1 events and receipts have no reader.
    const pruneImportedLegacyHistory = Effect.fnUntraced(function* (
      throughSequence: number,
      throughReceiptRowId: number,
      betweenPages: Effect.Effect<void>,
    ) {
      let deletedEventCount = 0;
      let deletedReceiptCount = 0;
      for (let cursor = 0; ;) {
        const rows = yield* sql<{ readonly sequence: number; readonly imported: number }>`
          SELECT
            event.sequence,
            event.aggregate_kind = 'thread' AND EXISTS (
              SELECT 1 FROM orchestration_v2_legacy_imports AS legacy_import
              WHERE legacy_import.thread_id = event.stream_id
                AND legacy_import.transcript_imported_at IS NOT NULL
            ) AS imported
          FROM orchestration_events AS event
            INDEXED BY idx_orchestration_events_application_sequence
          WHERE event.application_event_version = 1
            AND event.sequence > ${cursor}
            AND event.sequence <= ${throughSequence}
          ORDER BY event.sequence ASC
          LIMIT ${PAGE_SIZE}
        `.pipe(NodeSqliteClient.readOnly);
        const obsolete = rows.filter((row) => row.imported === 1).map((row) => row.sequence);
        yield* Effect.yieldNow;
        if (obsolete.length > 0) {
          yield* sql`DELETE FROM orchestration_events WHERE sequence IN ${sql.in(obsolete)}`;
          deletedEventCount += obsolete.length;
          yield* Effect.yieldNow;
        }
        yield* betweenPages;
        if (rows.length < PAGE_SIZE) break;
        cursor = rows.at(-1)?.sequence ?? cursor;
      }
      for (let cursor = 0; ;) {
        const rows = yield* sql<{
          readonly row_id: number;
          readonly command_id: string;
          readonly imported: number;
        }>`
          SELECT
            receipt.rowid AS row_id,
            receipt.command_id,
            receipt.command_type = 'legacy' AND receipt.aggregate_kind = 'thread' AND EXISTS (
              SELECT 1 FROM orchestration_v2_legacy_imports AS legacy_import
              WHERE legacy_import.thread_id = receipt.aggregate_id
                AND legacy_import.transcript_imported_at IS NOT NULL
            ) AS imported
          FROM orchestration_command_receipts AS receipt
          WHERE receipt.rowid > ${cursor} AND receipt.rowid <= ${throughReceiptRowId}
          ORDER BY receipt.rowid ASC
          LIMIT ${PAGE_SIZE}
        `.pipe(NodeSqliteClient.readOnly);
        const obsolete = rows.filter((row) => row.imported === 1).map((row) => row.command_id);
        yield* Effect.yieldNow;
        if (obsolete.length > 0) {
          yield* sql`DELETE FROM orchestration_command_receipts WHERE command_id IN ${sql.in(obsolete)}`;
          deletedReceiptCount += obsolete.length;
          yield* Effect.yieldNow;
        }
        yield* betweenPages;
        if (rows.length < PAGE_SIZE) break;
        cursor = rows.at(-1)?.row_id ?? cursor;
      }
      return { deletedEventCount, deletedReceiptCount };
    });

    // A pass prunes through the mark the previous pass left once that mark is a day old, so
    // at least RETAINED_EVENT_HISTORY of events always remains. Receipts stay for idempotency.
    const pruneEventStore = Effect.fn("ProjectionMaintenance.pruneEventStore")(
      function* (betweenPages: Effect.Effect<void> = Effect.void) {
        const now = yield* DateTime.now;
        const metadata = yield* sql<MetadataRow>`
          SELECT projection_name, last_sequence, updated_at
          FROM orchestration_v2_projection_metadata
          WHERE projection_name IN (
            'thread-projections', ${EVENT_LOG_PRUNE_MARK}, ${EVENT_LOG_PRUNED_THROUGH}
          )
        `.pipe(NodeSqliteClient.readOnly);
        const read = (name: string) => metadata.find((row) => row.projection_name === name);
        const projected = read("thread-projections")?.last_sequence ?? 0;
        const mark = read(EVENT_LOG_PRUNE_MARK);
        const prunedThrough = read(EVENT_LOG_PRUNED_THROUGH)?.last_sequence ?? 0;
        // Fixed bounds: foreground commits during the pass wait for the next one.
        const bounds = yield* sql<{ readonly sequence: number; readonly receipt_row_id: number }>`
          SELECT
            COALESCE((SELECT MAX(sequence) FROM orchestration_events), 0) AS sequence,
            COALESCE((SELECT MAX(rowid) FROM orchestration_command_receipts), 0) AS receipt_row_id
        `.pipe(NodeSqliteClient.readOnly);
        const head = bounds[0]?.sequence ?? 0;

        let deletedEventCount = 0;
        const markIsDue =
          mark !== undefined &&
          DateTime.toEpochMillis(now) - Date.parse(mark.updated_at) >=
            Duration.toMillis(RETAINED_EVENT_HISTORY);
        if (mark !== undefined && markIsDue) {
          const throughSequence = Math.max(Math.min(mark.last_sequence, projected), prunedThrough);
          if (throughSequence > prunedThrough) {
            // Publish the boundary first so resuming clients take a snapshot, never a partial replay.
            yield* writeMetadata(EVENT_LOG_PRUNED_THROUGH, throughSequence, now);
          }
          deletedEventCount += yield* pruneEvents(throughSequence, head, betweenPages);
        }
        if (mark === undefined || markIsDue) yield* writeMetadata(EVENT_LOG_PRUNE_MARK, head, now);

        const legacy = yield* pruneImportedLegacyHistory(
          head,
          bounds[0]?.receipt_row_id ?? 0,
          betweenPages,
        );
        deletedEventCount += legacy.deletedEventCount;

        const freelistRows = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
        const pageSizeRows = yield* sql<{ readonly page_size: number }>`PRAGMA page_size`;
        const reclaimableBytes =
          (freelistRows[0]?.freelist_count ?? 0) * (pageSizeRows[0]?.page_size ?? 0);

        return {
          deletedEventCount,
          deletedReceiptCount: legacy.deletedReceiptCount,
          reclaimableBytes,
        };
      },
      Effect.mapError(
        (cause) => new ProjectionMaintenanceError({ operation: "prune event store", cause }),
      ),
    );

    const cleanSummarySnippet = (text: string, maxLen: number): string => {
      const normalized = text.replace(/\s+/g, " ").trim();
      if (normalized.length <= maxLen) return normalized;
      return `${normalized.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
    };

    const extractMessageText = (payloadJson: string): string => {
      try {
        const parsed = JSON.parse(payloadJson) as { text?: unknown; content?: unknown };
        if (typeof parsed.text === "string" && parsed.text.trim()) return parsed.text.trim();
        if (typeof parsed.content === "string" && parsed.content.trim())
          return parsed.content.trim();
      } catch {
        // Ignore malformed JSON rows.
      }
      return "";
    };

    const readThreadSummaries = Effect.fn("ProjectionMaintenance.readThreadSummaries")(
      function* (threadIds: ReadonlyArray<string>) {
        const unique = Array.from(new Set(threadIds.filter((id) => id.trim().length > 0)));
        const summaries = new Map<string, string>();
        if (unique.length === 0) return summaries;
        for (let offset = 0; offset < unique.length; offset += PAGE_SIZE) {
          const batch = unique.slice(offset, offset + PAGE_SIZE);
          const rows = yield* sql<{
            readonly thread_id: string;
            readonly role: string;
            readonly payload_json: string;
          }>`
            SELECT thread_id, role, payload_json
            FROM orchestration_v2_projection_messages
            WHERE thread_id IN ${sql.in(batch)}
            ORDER BY thread_id ASC, created_at ASC, message_id ASC
          `.pipe(NodeSqliteClient.readOnly);
          const byThread = new Map<string, { firstUser: string; lastAssistant: string }>();
          for (const row of rows) {
            const text = extractMessageText(row.payload_json);
            if (!text) continue;
            let acc = byThread.get(row.thread_id);
            if (!acc) {
              acc = { firstUser: "", lastAssistant: "" };
              byThread.set(row.thread_id, acc);
            }
            if (row.role === "user" && !acc.firstUser) {
              acc.firstUser = cleanSummarySnippet(text, 180);
            } else if (row.role === "assistant") {
              acc.lastAssistant = cleanSummarySnippet(text, 380);
            }
          }
          for (const [threadId, acc] of byThread) {
            const parts: string[] = [];
            if (acc.firstUser) parts.push(`Request: ${acc.firstUser}`);
            if (acc.lastAssistant) parts.push(`Summary: ${acc.lastAssistant}`);
            if (parts.length > 0) {
              summaries.set(threadId, cleanSummarySnippet(parts.join("\n"), 700));
            }
          }
        }
        return summaries;
      },
      Effect.mapError(
        (cause) => new ProjectionMaintenanceError({ operation: "read thread summaries", cause }),
      ),
    );

    const purgeThreadPayloads = Effect.fn("ProjectionMaintenance.purgeThreadPayloads")(
      function* (threadIds: ReadonlyArray<string>) {
        const unique = Array.from(new Set(threadIds.filter((id) => id.trim().length > 0)));
        if (unique.length === 0) return { purgedThreadCount: 0 };
        let purgedThreadCount = 0;
        for (let offset = 0; offset < unique.length; offset += PAGE_SIZE) {
          const batch = unique.slice(offset, offset + PAGE_SIZE);
          // Safety guard: only purge payload rows for threads already marked deleted.
          const deletedRows = yield* sql<{ readonly thread_id: string }>`
            SELECT thread_id
            FROM orchestration_v2_projection_threads
            WHERE thread_id IN ${sql.in(batch)}
              AND deleted_at IS NOT NULL
          `.pipe(NodeSqliteClient.readOnly);
          const eligible = deletedRows.map((row) => row.thread_id);
          if (eligible.length === 0) continue;

          yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* sql`DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_messages WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_plans WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_run_attempts WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_nodes WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_provider_turns WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_provider_threads WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_provider_sessions WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_checkpoint_scopes WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_checkpoints WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_runtime_requests WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_context_handoffs WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`
                DELETE FROM orchestration_v2_projection_context_transfers
                WHERE source_thread_id IN ${sql.in(eligible)} OR target_thread_id IN ${sql.in(eligible)}
              `;
              yield* sql`DELETE FROM orchestration_v2_projection_turn_item_counts WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_thread_item_counts WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_subagents WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_projection_provider_session_bindings WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_turn_item_positions WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_events WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`DELETE FROM orchestration_v2_command_receipts WHERE thread_id IN ${sql.in(eligible)}`;
              yield* sql`
                DELETE FROM orchestration_events
                WHERE aggregate_kind = 'thread' AND stream_id IN ${sql.in(eligible)}
              `;
              yield* sql`
                DELETE FROM orchestration_command_receipts
                WHERE aggregate_kind = 'thread' AND aggregate_id IN ${sql.in(eligible)}
              `;
            }),
          );
          purgedThreadCount += eligible.length;
          yield* Effect.yieldNow;
        }
        return { purgedThreadCount };
      },
      Effect.mapError(
        (cause) => new ProjectionMaintenanceError({ operation: "purge thread payloads", cause }),
      ),
    );

    return ProjectionMaintenanceV2.of({
      pruneEventStore,
      readThreadSummaries,
      purgeThreadPayloads,
    });
  }),
);
