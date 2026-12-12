import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { JAVASCRIPT_TRIM_WHITESPACE } from "./deferredCommandMessage.ts";
import { nonPlaceholderMessageCondition } from "./messageSearchIndex.ts";

export interface MemoryHistoryCursor {
  readonly createdAt: string;
  readonly messageId: string;
}

export interface MemoryHistoryMessage extends MemoryHistoryCursor {
  readonly threadId: string;
  readonly projectId: string;
  readonly workspaceRoot: string;
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface MemoryHistoryQuery {
  readonly cutoff: string;
  readonly cursor?: MemoryHistoryCursor | null | undefined;
  readonly limit?: number | undefined;
}

export interface MemoryHistoryPage {
  readonly messages: ReadonlyArray<MemoryHistoryMessage>;
  readonly nextCursor: MemoryHistoryCursor | null;
}

const MAX_TEXT_LENGTH = 16_384;
const PAGE_SIZE = 100;

// Bound the scan before inspecting provenance. An entirely filtered page still advances.
export const readMemoryHistoryPage = Effect.fn("MemoryHistory.readPage")(function* (
  sql: SqlClient.SqlClient,
  { cutoff, cursor, limit = PAGE_SIZE }: MemoryHistoryQuery,
) {
  const take = Number.isFinite(limit)
    ? Math.max(1, Math.min(Math.trunc(limit), PAGE_SIZE))
    : PAGE_SIZE;
  // With both bounds SQLite seeks to the cutoff on every page, rescanning newer messages.
  const before =
    cursor && cursor.createdAt <= cutoff
      ? sql`(created_at, message_id) < (${cursor.createdAt}, ${cursor.messageId})`
      : sql`created_at <= ${cutoff}`;
  const promptText = sql`ltrim(json_extract(prompt.payload_json, '$.text'), ${JAVASCRIPT_TRIM_WHITESPACE})`;
  // Tasks is optional. Even adopted project threads use its separate memory policy and tombstones.
  const taskTables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('bots', 'task_agent_runs')
  `;
  const omitBot = taskTables.some(({ name }) => name === "bots")
    ? sql`OR EXISTS (SELECT 1 FROM bots WHERE thread_id = m.thread_id)`
    : sql.literal("");
  const omitAgentRun = taskTables.some(({ name }) => name === "task_agent_runs")
    ? sql`OR EXISTS (SELECT 1 FROM task_agent_runs WHERE thread_id = m.thread_id)`
    : sql.literal("");
  const rows = yield* sql<
    MemoryHistoryCursor & {
      readonly threadId: string;
      readonly projectId: string | null;
      readonly workspaceRoot: string | null;
      readonly role: "user" | "assistant";
      readonly text: string | null;
    }
  >`
    WITH page AS MATERIALIZED (
      SELECT created_at, message_id
      FROM orchestration_v2_projection_messages
      WHERE streaming = 0 AND role IN ('user', 'assistant')
        AND ${before}
      ORDER BY created_at DESC, message_id DESC
      LIMIT ${take + 1}
    )
    SELECT page.created_at AS "createdAt", page.message_id AS "messageId",
      m.thread_id AS "threadId", m.role, p.project_id AS "projectId", p.workspace_root AS "workspaceRoot",
      CASE
        WHEN p.project_id IS NULL OR t.deleted_at IS NOT NULL OR p.deleted_at IS NOT NULL
          OR t.interaction_mode = 'plan' OR r.status = 'rolled_back'
          OR (m.thread_id GLOB 'botvis:*' AND m.thread_id NOT GLOB 'botvis:conv:?*')
          OR m.thread_id GLOB 'botvis:conv:conv_sched_*'
          OR m.thread_id GLOB 'bot-chat:*'
          ${omitBot}
          ${omitAgentRun}
          OR NOT json_valid(t.payload_json) OR NOT json_valid(m.payload_json)
          OR NOT json_valid(prompt.payload_json) OR (r.run_id IS NOT NULL AND NOT json_valid(r.payload_json))
        THEN NULL
        WHEN json_extract(t.payload_json, '$.createdBy') = 'user'
          AND json_extract(t.payload_json, '$.creationSource') IN ('web', 'mobile')
          AND json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NULL
          AND json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
          AND json_extract(t.payload_json, '$.sidebarHidden') IS NOT 1
          AND json_extract(t.payload_json, '$.delegatedFrom') IS NULL
          AND json_extract(t.payload_json, '$.linkOrigin') IS NULL
          AND json_extract(t.payload_json, '$.guestShare') IS NULL
          AND json_extract(r.payload_json, '$.sourcePlanRef') IS NULL
          AND json_extract(r.payload_json, '$.delegatedTaskId') IS NULL
          AND json_extract(r.payload_json, '$.delegatedCompletion') IS NULL
          AND json_extract(r.payload_json, '$.restartContinuationOfRunId') IS NULL
          AND json_extract(r.payload_json, '$.manualContinuationOfRunId') IS NULL
          AND json_extract(r.payload_json, '$.usageLimitContinuationOfRunId') IS NULL
          -- Removing an adopted bot drops the mapping. Its Tasks memory marker survives in the run.
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_run_attempts AS attempt
            WHERE attempt.run_id = r.run_id AND json_valid(attempt.payload_json)
              AND json_extract(attempt.payload_json, '$.turnContextMarker') LIKE '%fingerprint%snapshot%'
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items AS plan
            WHERE plan.run_id = r.run_id AND plan.type = 'proposed_plan'
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_plans AS plan
            WHERE plan.run_id = r.run_id AND plan.kind = 'proposed_plan'
          )
          AND prompt.role = 'user' AND prompt.streaming = 0
          AND prompt.message_id NOT GLOB 'botvis:*'
          AND prompt.message_id NOT GLOB 'scheduled-task-message:*'
          AND json_extract(prompt.payload_json, '$.createdBy') = 'user'
          AND json_extract(prompt.payload_json, '$.creationSource') IN ('web', 'mobile')
          AND json_extract(prompt.payload_json, '$.notification') IS NULL
          AND json_extract(prompt.payload_json, '$.scheduledTaskId') IS NULL
          AND json_extract(prompt.payload_json, '$.idleCompaction') IS NULL
          AND json_extract(prompt.payload_json, '$.senderThreadId') IS NULL
          AND json_extract(prompt.payload_json, '$.linkedSender') IS NULL
          AND json_extract(prompt.payload_json, '$.delegatedCompletion') IS NULL
          AND json_extract(prompt.payload_json, '$.workflowScript') IS NOT 1
          AND json_type(prompt.payload_json, '$.text') = 'text'
          AND length(json_extract(prompt.payload_json, '$.text')) BETWEEN 1 AND ${MAX_TEXT_LENGTH}
          AND ${nonPlaceholderMessageCondition(sql, "prompt")}
          AND ${promptText} NOT LIKE '/%'
          AND ${promptText} NOT LIKE '[Botvis%'
          AND ${promptText} NOT LIKE '[Role:%'
          AND ${promptText} NOT LIKE '[Active Memory & Ontology Context]%'
          AND ${promptText} NOT LIKE '[Workspace Context Note]%'
          AND json_type(m.payload_json, '$.text') = 'text'
          AND length(json_extract(m.payload_json, '$.text')) BETWEEN 1 AND ${MAX_TEXT_LENGTH}
          AND (m.role = 'user' OR (
            r.status = 'completed' AND r.completed_at <= ${cutoff}
            AND json_extract(m.payload_json, '$.createdBy') = 'agent'
            AND json_extract(m.payload_json, '$.creationSource') = 'provider'
            AND json_extract(m.payload_json, '$.notification') IS NULL
            AND m.message_id = (
              SELECT CASE WHEN item.status = 'completed' AND json_valid(item.payload_json)
                AND COALESCE(json_extract(item.payload_json, '$.phase'), 'final_answer') = 'final_answer'
                AND json_extract(item.payload_json, '$.streaming') IS NOT 1
                THEN json_extract(item.payload_json, '$.messageId') END
              FROM orchestration_v2_projection_turn_items AS item
              WHERE item.run_id = r.run_id AND item.thread_id = m.thread_id
                AND item.type = 'assistant_message' AND item.parent_item_id IS NULL
                AND (item.provider_thread_id IS NULL OR item.provider_thread_id = r.provider_thread_id)
              ORDER BY item.ordinal DESC LIMIT 1
            )
          ))
        THEN json_extract(m.payload_json, '$.text')
      END AS text
    FROM page
    JOIN orchestration_v2_projection_messages AS m ON m.message_id = page.message_id
    LEFT JOIN orchestration_v2_projection_threads AS t ON t.thread_id = m.thread_id
    LEFT JOIN projection_projects AS p ON p.project_id = t.project_id
    LEFT JOIN orchestration_v2_projection_runs AS r ON r.thread_id = m.thread_id
      AND r.run_id = COALESCE(m.run_id, (
        SELECT i.run_id FROM orchestration_v2_projection_turn_items AS i
        WHERE i.thread_id = m.thread_id AND i.type IN ('user_message', 'assistant_message')
          -- Remove column affinity so SQLite can seek on both keys of migration 94's expression index.
          AND json_valid(i.payload_json) AND json_extract(i.payload_json, '$.messageId') = +m.message_id
        ORDER BY i.ordinal LIMIT 1
      ))
    LEFT JOIN orchestration_v2_projection_messages AS prompt ON prompt.thread_id = m.thread_id
      AND prompt.message_id = CASE
        WHEN m.role = 'user' THEN m.message_id
        WHEN json_valid(r.payload_json) THEN json_extract(r.payload_json, '$.userMessageId')
      END
    ORDER BY page.created_at DESC, page.message_id DESC
  `;
  const messages: MemoryHistoryMessage[] = [];
  for (const row of rows.slice(0, take)) {
    const { projectId, workspaceRoot, text } = row;
    if (projectId && workspaceRoot && text?.trim()) {
      messages.push({ ...row, projectId, workspaceRoot, text });
    }
  }
  const last = rows.length > take ? rows[take - 1] : undefined;
  return {
    messages,
    nextCursor: last ? { createdAt: last.createdAt, messageId: last.messageId } : null,
  };
});
