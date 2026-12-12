import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE orchestration_v2_projection_provider_session_bindings ADD COLUMN mcp_json TEXT
  `;
  // The old shared snapshot has no owner. Live clients report again on connection.
  yield* sql`
    UPDATE orchestration_v2_projection_provider_sessions
    SET payload_json = json_remove(payload_json, '$.mcp')
    WHERE driver = 'codex' AND json_valid(payload_json) AND json_type(payload_json, '$.mcp') IS NOT NULL
  `;
});
