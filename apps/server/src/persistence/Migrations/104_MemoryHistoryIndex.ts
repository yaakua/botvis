import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_messages_memory_history_idx
    ON orchestration_v2_projection_messages(created_at, message_id)
    WHERE streaming = 0 AND role IN ('user', 'assistant')
  `;
});
