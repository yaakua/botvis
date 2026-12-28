// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { id } from "./id.ts";
import { MemoryHistory } from "./memory-history.ts";
import { reorganizeLegacyMemories } from "./memory-organizer.ts";
import {
  SqliteExecutionPersistence,
  type BotMemoryEntry,
  type DomainEvent,
  type IdempotencyRecord,
} from "./types.ts";

export interface BotvisDatabaseOptions {
  busyTimeoutMs?: number | undefined;
  readOnly?: boolean | undefined;
  backupsDir?: string | undefined;
}

export const PROJECTION_SCHEMA_VERSION = 13;

const RECALL_MODE_COLUMN =
  "TEXT NOT NULL DEFAULT 'auto' CHECK (recall_mode IN ('auto', 'always', 'on_demand'))";

const PROJECTION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_root_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  host_id TEXT NOT NULL,
  path TEXT NOT NULL,
  max_depth INTEGER NOT NULL DEFAULT 3,
  include_patterns TEXT NOT NULL DEFAULT '[]',
  exclude_patterns TEXT NOT NULL DEFAULT '[]',
  scan_mode TEXT NOT NULL DEFAULT 'manual_review_then_incremental',
  status TEXT NOT NULL DEFAULT 'idle',
  last_scan_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(host_id, path)
);

CREATE TABLE IF NOT EXISTS project_candidates (
  id TEXT PRIMARY KEY,
  root_group_id TEXT NOT NULL,
  name TEXT,
  real_path TEXT NOT NULL,
  workspace_root TEXT NOT NULL,
  kind TEXT NOT NULL,
  project_kind TEXT NOT NULL,
  confidence REAL NOT NULL,
  evidence TEXT NOT NULL DEFAULT '[]',
  derived_tags TEXT NOT NULL DEFAULT '[]',
  review_state TEXT NOT NULL DEFAULT 'pending',
  fingerprint TEXT NOT NULL,
  git_common_dir TEXT,
  remote_url TEXT,
  default_branch TEXT,
  logo_ref TEXT,
  logo_candidates TEXT NOT NULL DEFAULT '[]',
  discovered_at TEXT NOT NULL,
  UNIQUE(root_group_id, real_path)
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  root_group_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  stable_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  real_path TEXT NOT NULL,
  workspace_root TEXT NOT NULL,
  git_common_dir TEXT,
  remote_url TEXT,
  default_branch TEXT,
  scan_fingerprint TEXT NOT NULL,
  kind TEXT NOT NULL,
  derived_tags TEXT NOT NULL DEFAULT '[]',
  user_tags TEXT NOT NULL DEFAULT '[]',
  aliases TEXT NOT NULL DEFAULT '[]',
  logo_ref TEXT,
  user_logo_ref TEXT,
  logo_artifact_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  health_status TEXT NOT NULL DEFAULT 'unknown',
  health_source TEXT,
  health_summary TEXT,
  health_observed_at TEXT,
  last_seen_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);

CREATE TABLE IF NOT EXISTS project_tags (
  project_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('derived', 'user')),
  PRIMARY KEY (project_id, tag, source),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS project_health (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  source TEXT NOT NULL,
  health_status TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  last_error TEXT,
  details_ref TEXT,
  summary TEXT,
  metadata TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_project_health_project_observed ON project_health(project_id, observed_at DESC);

CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  avatar TEXT,
  description TEXT,
  policy_ref TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  capabilities TEXT NOT NULL DEFAULT '[]',
  provider TEXT,
  model TEXT,
  allowed_root_group_ids TEXT NOT NULL DEFAULT '[]',
  allowed_tags TEXT NOT NULL DEFAULT '[]',
  tool_whitelist TEXT NOT NULL DEFAULT '[]',
  skills TEXT NOT NULL DEFAULT '[]',
  permission_mode TEXT,
  trigger_statuses TEXT NOT NULL DEFAULT '[]',
  fallback_bot_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  bot_id TEXT,
  title TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'global',
  project_id TEXT,
  archived_at TEXT,
  compacted_at TEXT,
  compacted_summary TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversation_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  sender_type TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  target_bot_id TEXT,
  source_conversation_id TEXT,
  linked_subconversation_id TEXT,
  task_id TEXT,
  run_id TEXT,
  handoff_id TEXT,
  approval_id TEXT,
  kind TEXT NOT NULL,
  content_ref TEXT NOT NULL,
  content TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE(conversation_id, sequence),
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_conversation_messages_history ON conversation_messages(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT 'global',
  primary_project_id TEXT,
  parent_task_id TEXT,
  source_conversation_id TEXT,
  schedule_id TEXT,
  occurrence_id TEXT,
  assigned_bot_id TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'queued',
  needs_action INTEGER NOT NULL DEFAULT 0,
  priority TEXT NOT NULL DEFAULT 'normal',
  archived_at TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_status_needs_updated ON tasks(status, needs_action, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_archived_bot_status ON tasks(archived_at, assigned_bot_id, status, needs_action);
CREATE INDEX IF NOT EXISTS idx_tasks_source_conv ON tasks(source_conversation_id);
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_task_id);
CREATE INDEX IF NOT EXISTS idx_tasks_schedule ON tasks(schedule_id);

CREATE TABLE IF NOT EXISTS task_project_links (
  task_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  relation TEXT NOT NULL,
  display_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (task_id, project_id, relation)
);
CREATE INDEX IF NOT EXISTS idx_task_project_links_project ON task_project_links(project_id, task_id);

CREATE TABLE IF NOT EXISTS read_receipts (
  task_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  read_at TEXT NOT NULL,
  PRIMARY KEY (task_id, user_id),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prompt_template TEXT NOT NULL,
  cron TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  enabled INTEGER NOT NULL DEFAULT 1,
  target_scope TEXT NOT NULL DEFAULT 'portfolio',
  target_project_ids TEXT NOT NULL DEFAULT '[]',
  bot_id TEXT NOT NULL,
  concurrency_policy TEXT NOT NULL DEFAULT 'skip',
  misfire_policy TEXT NOT NULL DEFAULT 'run_once',
  max_active_occurrences INTEGER NOT NULL DEFAULT 1,
  next_run_at TEXT,
  last_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schedule_occurrences (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  root_task_id TEXT NOT NULL,
  scheduled_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  status TEXT NOT NULL,
  error TEXT,
  FOREIGN KEY (schedule_id) REFERENCES schedules(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_schedule_occurrences_scheduled ON schedule_occurrences(scheduled_at DESC);
CREATE INDEX IF NOT EXISTS idx_schedule_occurrences_schedule_scheduled ON schedule_occurrences(schedule_id, scheduled_at DESC);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  run_id TEXT,
  conversation_id TEXT,
  project_id TEXT,
  worktree_id TEXT,
  bot_id TEXT,
  provider TEXT,
  account_id TEXT,
  model TEXT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  risk_level TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  summary TEXT NOT NULL,
  request_payload TEXT NOT NULL DEFAULT '{}',
  untrusted_source INTEGER NOT NULL DEFAULT 0,
  decided_by TEXT,
  decision_note TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_approvals_task ON approvals(task_id);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_approvals_conv ON approvals(conversation_id);
CREATE INDEX IF NOT EXISTS idx_approvals_project ON approvals(project_id);

CREATE TABLE IF NOT EXISTS audit_records (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  bot_id TEXT,
  agent TEXT,
  project_id TEXT,
  worktree_id TEXT,
  provider TEXT,
  account_id TEXT,
  model TEXT,
  action TEXT NOT NULL,
  original_request TEXT,
  approved_by TEXT,
  approved_at TEXT,
  tool_calls TEXT NOT NULL DEFAULT '[]',
  result TEXT,
  error TEXT,
  task_id TEXT,
  run_id TEXT,
  handoff_id TEXT,
  approval_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_records_task ON audit_records(task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_records_created ON audit_records(created_at);

CREATE TABLE IF NOT EXISTS bot_memories (
  id TEXT PRIMARY KEY,
  bot_id TEXT,
  owner_id TEXT NOT NULL DEFAULT 'local',
  source_bot_id TEXT,
  scope TEXT NOT NULL CHECK (scope IN ('bot', 'global', 'project', 'task', 'conversation')),
  project_id TEXT,
  task_id TEXT,
  conversation_id TEXT,
  category TEXT NOT NULL DEFAULT 'fact',
  recall_mode ${RECALL_MODE_COLUMN},
  summary TEXT,
  source_ref TEXT NOT NULL,
  content_ref TEXT NOT NULL,
  content TEXT,
  created_by TEXT NOT NULL DEFAULT 'system',
  user_locked INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  supersedes_memory_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ontology_entities (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL DEFAULT 'local',
  kind TEXT NOT NULL,
  ref_type TEXT,
  ref_id TEXT,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  metadata TEXT NOT NULL DEFAULT '{}',
  origin TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ontology_entities_ref
  ON ontology_entities(ref_type, ref_id) WHERE ref_type IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ontology_entities_owner_kind_status
  ON ontology_entities(owner_id, kind, status);

CREATE TABLE IF NOT EXISTS ontology_relations (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL DEFAULT 'local',
  source_entity_id TEXT NOT NULL,
  target_entity_id TEXT NOT NULL,
  relation_type TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  confidence REAL NOT NULL DEFAULT 1.0,
  origin TEXT NOT NULL DEFAULT 'manual',
  source_ref TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(source_entity_id, target_entity_id, relation_type)
);
CREATE INDEX IF NOT EXISTS idx_ontology_relations_source ON ontology_relations(source_entity_id);
CREATE INDEX IF NOT EXISTS idx_ontology_relations_target ON ontology_relations(target_entity_id);

CREATE TABLE IF NOT EXISTS memory_topic_links (
  memory_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (memory_id, topic)
);
CREATE INDEX IF NOT EXISTS idx_memory_topic_links_topic ON memory_topic_links(topic, memory_id);

CREATE TABLE IF NOT EXISTS memory_entity_links (
  memory_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'subject',
  created_at TEXT NOT NULL,
  PRIMARY KEY (memory_id, entity_id)
);
CREATE INDEX IF NOT EXISTS idx_memory_entity_links_entity ON memory_entity_links(entity_id);

CREATE TABLE IF NOT EXISTS bot_skills (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '1.0.0',
  triggers TEXT NOT NULL DEFAULT '[]',
  content_ref TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  parameters TEXT NOT NULL DEFAULT '{}',
  secret_refs TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_skills_bot ON bot_skills(bot_id, enabled);

CREATE TABLE IF NOT EXISTS memory_history_keys (
  key TEXT PRIMARY KEY
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS bot_memory_proposals (
  id TEXT PRIMARY KEY,
  source_ref TEXT,
  bot_id TEXT NOT NULL,
  conversation_id TEXT,
  task_id TEXT,
  action TEXT NOT NULL,
  target_scope TEXT NOT NULL,
  target_project_id TEXT,
  target_memory_id TEXT,
  target_skill_id TEXT,
  linked_entity_ids TEXT NOT NULL DEFAULT '[]',
  proposed_content TEXT NOT NULL,
  proposed_summary TEXT,
  proposed_skill_name TEXT,
  category TEXT NOT NULL DEFAULT 'fact',
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_bot_memory_proposals_bot ON bot_memory_proposals(bot_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS secret_metadata (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  secret_ref TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other',
  scope TEXT NOT NULL DEFAULT 'global',
  bot_id TEXT,
  project_id TEXT,
  allowed_bot_ids TEXT NOT NULL DEFAULT '[]',
  allowed_skill_ids TEXT NOT NULL DEFAULT '[]',
  require_approval INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_secret_metadata_scope ON secret_metadata(scope, project_id);

CREATE TABLE IF NOT EXISTS secret_access_logs (
  id TEXT PRIMARY KEY,
  secret_id TEXT NOT NULL,
  secret_key TEXT NOT NULL,
  action TEXT NOT NULL,
  bot_id TEXT,
  skill_id TEXT,
  project_id TEXT,
  task_id TEXT,
  run_id TEXT,
  actor TEXT NOT NULL DEFAULT 'system',
  allowed INTEGER NOT NULL DEFAULT 1,
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_secret_access_logs_secret ON secret_access_logs(secret_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_secret_access_logs_created ON secret_access_logs(created_at);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  scope TEXT NOT NULL DEFAULT 'default',
  key TEXT NOT NULL,
  operation TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response TEXT NOT NULL,
  resource_type TEXT,
  resource_id TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  PRIMARY KEY (scope, key)
);
CREATE INDEX IF NOT EXISTS idx_idempotency_created ON idempotency_keys(created_at);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  global_seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  UNIQUE(aggregate_id, sequence)
);
CREATE INDEX IF NOT EXISTS idx_events_aggregate ON events(aggregate_type, aggregate_id, sequence);
CREATE INDEX IF NOT EXISTS idx_events_occurred ON events(occurred_at);

CREATE TABLE IF NOT EXISTS quick_commands (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('project', 'bot')),
  project_id TEXT,
  workspace_root TEXT,
  bot_id TEXT,
  name TEXT NOT NULL,
  description TEXT,
  command TEXT NOT NULL,
  cwd TEXT,
  category TEXT NOT NULL DEFAULT 'custom',
  long_running INTEGER NOT NULL DEFAULT 0,
  confirm_before_run INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  source_conversation_id TEXT,
  source_thread_id TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  last_run_id TEXT,
  last_run_status TEXT,
  last_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quick_commands_project ON quick_commands(project_id);
CREATE INDEX IF NOT EXISTS idx_quick_commands_workspace ON quick_commands(workspace_root);
CREATE INDEX IF NOT EXISTS idx_quick_commands_bot_scope ON quick_commands(bot_id, scope);

CREATE TABLE IF NOT EXISTS quick_command_proposals (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('project', 'bot')),
  bot_id TEXT,
  conversation_id TEXT,
  thread_id TEXT,
  project_id TEXT,
  workspace_root TEXT,
  message_id TEXT,
  reason TEXT,
  items_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  created_command_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_quick_command_proposals_conversation_status
  ON quick_command_proposals(conversation_id, status);
CREATE INDEX IF NOT EXISTS idx_quick_command_proposals_thread_status
  ON quick_command_proposals(thread_id, status);
CREATE INDEX IF NOT EXISTS idx_quick_command_proposals_bot_status
  ON quick_command_proposals(bot_id, status);
CREATE INDEX IF NOT EXISTS idx_quick_command_proposals_project_status
  ON quick_command_proposals(project_id, status);

CREATE TABLE IF NOT EXISTS quick_command_runs (
  id TEXT PRIMARY KEY,
  command_id TEXT NOT NULL,
  command_name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('project', 'bot')),
  project_id TEXT,
  bot_id TEXT,
  command_snapshot TEXT NOT NULL,
  cwd TEXT NOT NULL,
  status TEXT NOT NULL,
  pid INTEGER,
  exit_code INTEGER,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER,
  log_path TEXT NOT NULL,
  summary_tail TEXT,
  triggered_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quick_command_runs_command_started
  ON quick_command_runs(command_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_quick_command_runs_status
  ON quick_command_runs(status);

CREATE TABLE IF NOT EXISTS botvis_thread_turn_context (
  thread_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  bot_id TEXT,
  project_id TEXT,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (thread_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_botvis_thread_turn_context_thread_created
  ON botvis_thread_turn_context(thread_id, created_at);

CREATE TABLE IF NOT EXISTS bot_assets (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'document', 'copy', 'markdown', 'file')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'starred', 'approved')),
  lifecycle TEXT NOT NULL DEFAULT 'staging' CHECK (lifecycle IN ('staging', 'saved')),
  expires_at TEXT,
  saved_at TEXT,
  hub_asset_id TEXT,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  bot_id TEXT,
  conversation_id TEXT,
  message_id TEXT,
  run_id TEXT,
  parent_asset_id TEXT,
  capability_code TEXT,
  model_code TEXT,
  source_url TEXT,
  local_path TEXT,
  relative_path TEXT,
  byte_size INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT,
  preview_text TEXT,
  content_text TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  feishu_sync_json TEXT NOT NULL DEFAULT '{"status":"idle"}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_assets_bot_created ON bot_assets(bot_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_assets_conv_created ON bot_assets(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_assets_kind_status ON bot_assets(kind, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_assets_parent ON bot_assets(parent_asset_id);

CREATE TABLE IF NOT EXISTS managed_systems (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  stack TEXT NOT NULL DEFAULT 'botvis-golden-v1',
  root_dir TEXT NOT NULL,
  schema_name TEXT NOT NULL,
  database_secret_key TEXT,
  mcp_token_secret_key TEXT,
  build_command TEXT NOT NULL DEFAULT 'npm run build',
  start_command TEXT NOT NULL DEFAULT 'npm start',
  health_path TEXT NOT NULL DEFAULT '/health',
  mcp_path TEXT NOT NULL DEFAULT '/mcp',
  port INTEGER,
  pid INTEGER,
  status TEXT NOT NULL DEFAULT 'stopped',
  reattached INTEGER NOT NULL DEFAULT 0,
  embeddable INTEGER NOT NULL DEFAULT 1,
  auto_start INTEGER NOT NULL DEFAULT 0,
  lan_exposed INTEGER NOT NULL DEFAULT 0,
  lan_passcode_hash TEXT,
  mcp_access_policy TEXT NOT NULL DEFAULT 'workspace',
  mcp_allowed_bot_ids TEXT NOT NULL DEFAULT '[]',
  discovered_tools_json TEXT NOT NULL DEFAULT '[]',
  proxy_base_path TEXT NOT NULL,
  last_error TEXT,
  last_health_at TEXT,
  started_at TEXT,
  distribution_mode TEXT NOT NULL DEFAULT 'forkable_source',
  upstream_version TEXT,
  detached_from_upstream INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_managed_systems_bot ON managed_systems(bot_id, created_at DESC);

CREATE TABLE IF NOT EXISTS managed_system_upgrade_sessions (
  id TEXT PRIMARY KEY,
  system_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  distribution_mode TEXT NOT NULL DEFAULT 'forkable_source',
  from_version TEXT,
  target_version TEXT NOT NULL,
  status TEXT NOT NULL,
  pre_upgrade_backup_id TEXT,
  ddl_audit_json TEXT NOT NULL DEFAULT '{}',
  conflicts_json TEXT NOT NULL DEFAULT '[]',
  gates_json TEXT NOT NULL DEFAULT '[]',
  decision_options_json TEXT NOT NULL DEFAULT '[]',
  shadow_staging_dir TEXT,
  release_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_managed_system_upgrade_sessions_sys
  ON managed_system_upgrade_sessions(system_id, created_at DESC);

CREATE TABLE IF NOT EXISTS business_db_schemas (
  slug TEXT PRIMARY KEY,
  schema_name TEXT NOT NULL UNIQUE,
  role_name TEXT NOT NULL UNIQUE,
  app_id TEXT,
  bot_id TEXT,
  driver TEXT NOT NULL DEFAULT 'local_isolated',
  secret_key TEXT NOT NULL,
  database_url_preview TEXT NOT NULL,
  search_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS business_db_backups (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('schema', 'full')),
  schema_name TEXT,
  slug TEXT,
  driver TEXT NOT NULL DEFAULT 'local_isolated',
  file_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  byte_size INTEGER NOT NULL DEFAULT 0,
  compressed INTEGER NOT NULL DEFAULT 1,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_business_db_backups_slug_created ON business_db_backups(slug, created_at DESC);

CREATE TABLE IF NOT EXISTS run_stream_events (
  run_id TEXT NOT NULL,
  event_seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  status TEXT,
  message TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (run_id, event_seq)
);
CREATE INDEX IF NOT EXISTS idx_run_stream_events_run_seq ON run_stream_events(run_id, event_seq ASC);
CREATE INDEX IF NOT EXISTS idx_run_stream_events_occurred ON run_stream_events(occurred_at);

CREATE TABLE IF NOT EXISTS proactive_open_loops (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'open_loop' CHECK (kind IN ('open_loop', 'long_term_goal')),
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  user_intent TEXT NOT NULL DEFAULT '',
  trigger_type TEXT NOT NULL,
  trigger_condition_json TEXT,
  due_at TEXT,
  related_project_ids_json TEXT NOT NULL DEFAULT '[]',
  related_task_ids_json TEXT NOT NULL DEFAULT '[]',
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  confidence REAL NOT NULL DEFAULT 0.72,
  importance TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'open',
  snoozed_until TEXT,
  remind_count INTEGER NOT NULL DEFAULT 0,
  last_reminded_at TEXT,
  last_evaluated_at TEXT,
  resolution_note TEXT,
  dedupe_key TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_proactive_loops_bot_status_updated ON proactive_open_loops(bot_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_proactive_loops_bot_dedupe ON proactive_open_loops(bot_id, dedupe_key);
CREATE INDEX IF NOT EXISTS idx_proactive_loops_bot_kind_status ON proactive_open_loops(bot_id, kind, status);

CREATE TABLE IF NOT EXISTS proactive_suggestions (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  open_loop_id TEXT,
  category TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal',
  delivery_channel TEXT NOT NULL,
  title TEXT NOT NULL,
  what_found TEXT NOT NULL DEFAULT '',
  why_now TEXT NOT NULL DEFAULT '',
  what_can_do TEXT NOT NULL DEFAULT '',
  primary_action_label TEXT NOT NULL DEFAULT '',
  action_kind TEXT NOT NULL DEFAULT 'chat_prompt',
  action_prompt TEXT NOT NULL DEFAULT '',
  action_payload_json TEXT NOT NULL DEFAULT '{}',
  target_project_ids_json TEXT NOT NULL DEFAULT '[]',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  analysis_meta_json TEXT NOT NULL DEFAULT '{}',
  conversation_id TEXT,
  message_id TEXT,
  inbox_task_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  feedback_action TEXT,
  feedback_note TEXT,
  snoozed_until TEXT,
  dedupe_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_proactive_suggestions_bot_status_created ON proactive_suggestions(bot_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_proactive_suggestions_bot_conv_created ON proactive_suggestions(bot_id, conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_proactive_suggestions_bot_dedupe ON proactive_suggestions(bot_id, dedupe_key);
CREATE INDEX IF NOT EXISTS idx_proactive_suggestions_inbox_task ON proactive_suggestions(inbox_task_id);

CREATE TABLE IF NOT EXISTS proactive_analysis_runs (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  pass_kind TEXT NOT NULL,
  status TEXT NOT NULL,
  model_label TEXT,
  data_scopes_json TEXT NOT NULL DEFAULT '[]',
  scanned_messages INTEGER NOT NULL DEFAULT 0,
  extracted_loops INTEGER NOT NULL DEFAULT 0,
  closed_loops INTEGER NOT NULL DEFAULT 0,
  generated_suggestions INTEGER NOT NULL DEFAULT 0,
  delivered_count INTEGER NOT NULL DEFAULT 0,
  estimated_tokens INTEGER NOT NULL DEFAULT 0,
  skip_reason TEXT,
  started_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_proactive_runs_bot_started ON proactive_analysis_runs(bot_id, started_at DESC);
`;

export function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class BotvisDatabase {
  readonly dbPath: string;
  readonly handle: NodeSqlite.DatabaseSync;
  readonly memoryHistory: MemoryHistory;
  readonly backupsDir: string | null;
  lastPreUpgradeBackupDir: string | null = null;
  private closed = false;
  private txDepth = 0;
  private readonly readOnly: boolean;
  private readonly memoryListeners = new Set<(entries: readonly BotMemoryEntry[]) => void>();
  private readonly memoryChanges: BotMemoryEntry[] = [];

  constructor(dbPath = ":memory:", options: BotvisDatabaseOptions = {}) {
    this.dbPath = dbPath;
    this.backupsDir = options.backupsDir ?? null;
    this.readOnly = options.readOnly ?? false;
    const busyTimeoutMs = options.busyTimeoutMs ?? 5000;
    if (dbPath !== ":memory:") {
      NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
    }
    this.handle = new NodeSqlite.DatabaseSync(dbPath, {
      timeout: busyTimeoutMs,
      enableForeignKeyConstraints: true,
      readOnly: this.readOnly,
    });
    this.memoryHistory = new MemoryHistory(this.handle);
    this.handle.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyTimeoutMs))};`);
    this.handle.exec("PRAGMA foreign_keys = ON;");
    if (!this.readOnly && dbPath !== ":memory:") {
      // Enable incremental auto_vacuum on fresh databases before any tables exist so
      // freed pages from compacted cold conversations can be returned to the OS online.
      const pageCountRow = this.handle.prepare("PRAGMA page_count;").get() as
        | { page_count?: number }
        | undefined;
      if ((pageCountRow?.page_count ?? 0) === 0) {
        this.handle.exec("PRAGMA auto_vacuum = INCREMENTAL;");
      }
      this.handle.exec("PRAGMA journal_mode = WAL;");
      this.handle.exec("PRAGMA synchronous = NORMAL;");
      this.handle.exec("PRAGMA temp_store = MEMORY;");
      this.handle.exec("PRAGMA cache_size = -16384;");
      this.handle.exec("PRAGMA journal_size_limit = 67108864;");
      this.handle.exec("PRAGMA mmap_size = 67108864;");
    }
    if (!this.readOnly) {
      this.migrate();
    }
  }

  getSchemaVersion(): number {
    try {
      const row = this.handle.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as
        | { v?: number | null }
        | undefined;
      return typeof row?.v === "number" ? row.v : 0;
    } catch {
      return 0;
    }
  }

  private hasColumn(table: string, column: string): boolean {
    const rows = this.handle.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name?: string;
    }>;
    return rows.some((r) => r.name === column);
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    if (!this.hasColumn(table, column)) {
      this.handle.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private createPreUpgradeSnapshot(fromVersion: number, toVersion: number): string | null {
    if (this.dbPath === ":memory:" || !NodeFS.existsSync(this.dbPath)) return null;
    const backupRoot =
      this.backupsDir ?? NodePath.join(NodePath.dirname(this.dbPath), "..", "backups");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const destDir = NodePath.join(
      backupRoot,
      `pre-upgrade-v${fromVersion}-to-v${toVersion}-${stamp}`,
    );
    NodeFS.mkdirSync(destDir, { recursive: true });
    NodeFS.copyFileSync(this.dbPath, NodePath.join(destDir, NodePath.basename(this.dbPath)));
    for (const suffix of ["-wal", "-shm"]) {
      const sidecar = `${this.dbPath}${suffix}`;
      if (NodeFS.existsSync(sidecar)) {
        NodeFS.copyFileSync(
          sidecar,
          NodePath.join(destDir, `${NodePath.basename(this.dbPath)}${suffix}`),
        );
      }
    }
    this.lastPreUpgradeBackupDir = destDir;
    this.rotatePreUpgradeSnapshots(backupRoot, 3);
    return destDir;
  }

  private rotatePreUpgradeSnapshots(backupRoot: string, keep: number): void {
    try {
      const entries = NodeFS.readdirSync(backupRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.startsWith("pre-upgrade-"))
        .map((entry) => {
          const fullPath = NodePath.join(backupRoot, entry.name);
          let mtimeMs = 0;
          try {
            mtimeMs = NodeFS.statSync(fullPath).mtimeMs;
          } catch {
            mtimeMs = 0;
          }
          return { name: entry.name, fullPath, mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
      for (const stale of entries.slice(keep)) {
        NodeFS.rmSync(stale.fullPath, { recursive: true, force: true });
      }
    } catch {
      // Best-effort rotation; never fail migration on backup cleanup.
    }
  }

  private migrate(): void {
    const priorVersion = this.getSchemaVersion();
    if (priorVersion > 0 && priorVersion < PROJECTION_SCHEMA_VERSION) {
      this.createPreUpgradeSnapshot(priorVersion, PROJECTION_SCHEMA_VERSION);
    }

    const _execSchema = new SqliteExecutionPersistence(this.handle);
    void _execSchema;
    this.handle.exec(PROJECTION_SCHEMA_SQL);

    // Forward-only v2 column additions for existing v1 databases
    this.ensureColumn("bots", "instructions", "TEXT");
    this.ensureColumn("bots", "chat_intro", "TEXT");
    this.ensureColumn("bots", "starter_prompts", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("bots", "custom_role_label", "TEXT");
    this.ensureColumn("bots", "project_scope_json", `TEXT NOT NULL DEFAULT '{"mode":"all"}'`);
    this.ensureColumn("bots", "skill_ids", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("bots", "memory_policy_json", "TEXT NOT NULL DEFAULT '{}'");
    this.ensureColumn("bots", "default_instance_id", "TEXT");
    this.ensureColumn("bots", "default_provider", "TEXT");
    this.ensureColumn("bots", "default_model", "TEXT");
    this.ensureColumn("bots", "default_model_options_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("bots", "local_override", "TEXT");
    this.ensureColumn("bots", "pack_instance_id", "TEXT");
    this.ensureColumn("bots", "pack_logical_key", "TEXT");
    this.ensureColumn("bots", "pack_upstream_removed", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("bots", "enabled_connector_slots_json", "TEXT");
    this.ensureColumn("bots", "connector_bindings_json", "TEXT");
    this.ensureColumn("bots", "capability_model_overrides_json", "TEXT");
    this.ensureColumn("bots", "guardrails_json", "TEXT");
    this.ensureColumn("bots", "protection_mode", "TEXT NOT NULL DEFAULT 'local_share'");
    this.ensureColumn("bots", "publisher_type", "TEXT");
    this.ensureColumn("bots", "license_type", "TEXT");
    this.ensureColumn("bots", "app_install_channel", "TEXT");
    this.ensureColumn("bots", "dev_source_slug", "TEXT");
    this.ensureColumn("bots", "dev_build_version", "TEXT");

    this.ensureColumn("schedules", "project_scope_mode", "TEXT NOT NULL DEFAULT 'inherit_bot'");
    this.ensureColumn("schedules", "filter_tags", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("schedules", "inherit_bot_memory", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("schedules", "inherit_bot_skills", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("schedules", "executor_override_json", "TEXT");
    this.ensureColumn("schedules", "report_conversation_id", "TEXT");
    this.ensureColumn("schedules", "notify_policy", "TEXT NOT NULL DEFAULT 'always'");

    this.ensureColumn("schedule_occurrences", "bot_id", "TEXT");
    this.ensureColumn("schedule_occurrences", "resolved_project_ids", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("schedule_occurrences", "context_summary", "TEXT");
    this.ensureColumn("schedule_occurrences", "silent", "INTEGER NOT NULL DEFAULT 0");
    this.handle.exec(
      "CREATE INDEX IF NOT EXISTS idx_schedule_occurrences_silent_status ON schedule_occurrences(silent, status);",
    );

    this.ensureColumn("runs", "executor_spec_json", "TEXT");

    this.ensureColumn("conversations", "archived_at", "TEXT");
    this.ensureColumn("conversations", "compacted_at", "TEXT");
    this.ensureColumn("conversations", "compacted_summary", "TEXT");
    this.handle.exec(`
      CREATE INDEX IF NOT EXISTS idx_conversations_archived_updated ON conversations(archived_at, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_conversations_bot_archived_updated ON conversations(bot_id, archived_at, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_conversations_project_archived_updated ON conversations(project_id, archived_at, updated_at DESC);
    `);

    // Shared with Go desktop store (apps/desktop-wails/internal/store/sqlite.go), which requires secret_ref NOT NULL.
    this.ensureColumn("secret_metadata", "secret_ref", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("secret_metadata", "expires_at", "TEXT");
    this.handle.exec(
      "UPDATE secret_metadata SET secret_ref = 'secret://' || key WHERE secret_ref IS NULL OR secret_ref = ''",
    );

    // Upgrade v1/v2 bot_memories table so bot_id is nullable, owner_id & source_bot_id exist,
    // and legacy bot-owned scope='global' rows migrate to scope='bot'
    const tableSqlRow = this.handle
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bot_memories'")
      .get() as { sql?: string } | undefined;
    const memCols = this.handle.prepare("PRAGMA table_info(bot_memories)").all() as Array<{
      name?: string;
      notnull?: number;
    }>;
    const botIdCol = memCols.find((c) => c.name === "bot_id");
    const needsBotMemoriesRebuild =
      (tableSqlRow?.sql && !tableSqlRow.sql.includes("'bot'")) || botIdCol?.notnull === 1;

    if (needsBotMemoriesRebuild) {
      const colNames = new Set(memCols.map((c) => c.name));
      const ownerExpr = colNames.has("owner_id") ? "COALESCE(owner_id, 'local')" : "'local'";
      const sourceBotExpr = colNames.has("source_bot_id")
        ? "COALESCE(source_bot_id, bot_id)"
        : "bot_id";
      const categoryExpr = colNames.has("category") ? "COALESCE(category, 'fact')" : "'fact'";
      const recallExpr = colNames.has("recall_mode") ? "COALESCE(recall_mode, 'auto')" : "'auto'";
      const summaryExpr = colNames.has("summary") ? "summary" : "NULL";
      const statusExpr = colNames.has("status") ? "COALESCE(status, 'active')" : "'active'";
      const supersedesExpr = colNames.has("supersedes_memory_id") ? "supersedes_memory_id" : "NULL";
      const scopeExpr =
        priorVersion > 0 && priorVersion < 3
          ? "CASE WHEN scope = 'global' AND bot_id IS NOT NULL THEN 'bot' ELSE scope END"
          : "scope";

      this.transaction(() => {
        this.handle.exec(`
          CREATE TABLE bot_memories_v3 (
            id TEXT PRIMARY KEY,
            bot_id TEXT,
            owner_id TEXT NOT NULL DEFAULT 'local',
            source_bot_id TEXT,
            scope TEXT NOT NULL CHECK (scope IN ('bot', 'global', 'project', 'task', 'conversation')),
            project_id TEXT,
            task_id TEXT,
            conversation_id TEXT,
            category TEXT NOT NULL DEFAULT 'fact',
            recall_mode ${RECALL_MODE_COLUMN},
            summary TEXT,
            source_ref TEXT NOT NULL,
            content_ref TEXT NOT NULL,
            content TEXT,
            created_by TEXT NOT NULL DEFAULT 'system',
            user_locked INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'active',
            supersedes_memory_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          INSERT INTO bot_memories_v3 (
            id, bot_id, owner_id, source_bot_id, scope, project_id, task_id, conversation_id,
            category, recall_mode, summary, source_ref, content_ref, content, created_by, user_locked,
            status, supersedes_memory_id, created_at, updated_at
          )
          SELECT
            id, bot_id, ${ownerExpr}, ${sourceBotExpr}, ${scopeExpr}, project_id, task_id, conversation_id,
            ${categoryExpr}, ${recallExpr}, ${summaryExpr}, source_ref, content_ref, content, created_by, user_locked,
            ${statusExpr}, ${supersedesExpr}, created_at, updated_at
          FROM bot_memories;
          DROP TABLE bot_memories;
          ALTER TABLE bot_memories_v3 RENAME TO bot_memories;
        `);
      });
    } else {
      this.ensureColumn("bot_memories", "owner_id", "TEXT NOT NULL DEFAULT 'local'");
      this.ensureColumn("bot_memories", "source_bot_id", "TEXT");
      this.ensureColumn("bot_memories", "category", "TEXT NOT NULL DEFAULT 'fact'");
      this.ensureColumn("bot_memories", "recall_mode", RECALL_MODE_COLUMN);
      this.ensureColumn("bot_memories", "summary", "TEXT");
      this.ensureColumn("bot_memories", "status", "TEXT NOT NULL DEFAULT 'active'");
      this.ensureColumn("bot_memories", "supersedes_memory_id", "TEXT");
      if (priorVersion > 0 && priorVersion < 3) {
        this.handle.exec(`
          UPDATE bot_memories
          SET scope = 'bot', source_bot_id = COALESCE(source_bot_id, bot_id)
          WHERE scope = 'global' AND bot_id IS NOT NULL;
        `);
      }
    }
    if (priorVersion < 6) {
      this.handle.exec(`
        DELETE FROM memory_topic_links WHERE memory_id NOT IN (SELECT id FROM bot_memories WHERE status = 'active');
        DELETE FROM memory_entity_links WHERE memory_id NOT IN (SELECT id FROM bot_memories WHERE status = 'active');
      `);
    }
    this.ensureColumn("bot_memory_proposals", "source_ref", "TEXT");
    this.ensureColumn("bot_memory_proposals", "linked_entity_ids", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("bot_memory_proposals", "proposed_recall_mode", "TEXT");
    this.ensureColumn("bot_memory_proposals", "diagnostic_json", "TEXT");
    this.ensureColumn("bots", "tap_first_interactive", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("bots", "ui_surface_json", "TEXT");
    this.ensureColumn(
      "managed_systems",
      "distribution_mode",
      "TEXT NOT NULL DEFAULT 'forkable_source'",
    );
    this.ensureColumn("managed_systems", "upstream_version", "TEXT");
    this.ensureColumn("managed_systems", "detached_from_upstream", "INTEGER NOT NULL DEFAULT 0");
    if (priorVersion < 7) this.transaction(() => this.memoryHistory.migrate());
    const nowIso = new Date().toISOString();
    if (priorVersion > 0 && priorVersion < 8) {
      this.transaction(() => reorganizeLegacyMemories(this.handle, nowIso));
    }

    // Upgrade bot_assets to v11: add 'document' kind + lifecycle ('staging' | 'saved'), expires_at, saved_at, hub_asset_id.
    // Historical migration rule:
    // - starred / approved -> lifecycle='saved' (permanent)
    // - draft (including legacy auto-collected drafts) -> lifecycle='staging' with a fresh 14-day retention window
    const assetsTableSqlRow = this.handle
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bot_assets'")
      .get() as { sql?: string } | undefined;
    const assetCols = this.handle.prepare("PRAGMA table_info(bot_assets)").all() as Array<{
      name?: string;
    }>;
    const assetColNames = new Set(assetCols.map((c) => c.name));
    const needsBotAssetsRebuild =
      !assetColNames.has("lifecycle") ||
      (assetsTableSqlRow?.sql ? !assetsTableSqlRow.sql.includes("'document'") : false);

    if (needsBotAssetsRebuild) {
      const legacyExpiresIso = new Date(Date.now() + 14 * 86_400_000).toISOString();
      const lifecycleExpr = assetColNames.has("lifecycle")
        ? "COALESCE(lifecycle, CASE WHEN status IN ('starred', 'approved') THEN 'saved' ELSE 'staging' END)"
        : "CASE WHEN status IN ('starred', 'approved') THEN 'saved' ELSE 'staging' END";
      const expiresExpr = assetColNames.has("expires_at")
        ? "expires_at"
        : `CASE WHEN status IN ('starred', 'approved') THEN NULL ELSE '${legacyExpiresIso}' END`;
      const savedAtExpr = assetColNames.has("saved_at")
        ? "saved_at"
        : "CASE WHEN status IN ('starred', 'approved') THEN updated_at ELSE NULL END";
      const hubAssetIdExpr = assetColNames.has("hub_asset_id") ? "hub_asset_id" : "NULL";

      this.transaction(() => {
        this.handle.exec(`
          CREATE TABLE bot_assets_v11 (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'document', 'copy', 'markdown', 'file')),
            status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'starred', 'approved')),
            lifecycle TEXT NOT NULL DEFAULT 'staging' CHECK (lifecycle IN ('staging', 'saved')),
            expires_at TEXT,
            saved_at TEXT,
            hub_asset_id TEXT,
            mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
            bot_id TEXT,
            conversation_id TEXT,
            message_id TEXT,
            run_id TEXT,
            parent_asset_id TEXT,
            capability_code TEXT,
            model_code TEXT,
            source_url TEXT,
            local_path TEXT,
            relative_path TEXT,
            byte_size INTEGER NOT NULL DEFAULT 0,
            sha256 TEXT,
            preview_text TEXT,
            content_text TEXT,
            tags_json TEXT NOT NULL DEFAULT '[]',
            metadata_json TEXT NOT NULL DEFAULT '{}',
            feishu_sync_json TEXT NOT NULL DEFAULT '{"status":"idle"}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          INSERT INTO bot_assets_v11 (
            id, title, kind, status, lifecycle, expires_at, saved_at, hub_asset_id,
            mime_type, bot_id, conversation_id, message_id, run_id, parent_asset_id,
            capability_code, model_code, source_url, local_path, relative_path,
            byte_size, sha256, preview_text, content_text, tags_json, metadata_json,
            feishu_sync_json, created_at, updated_at
          )
          SELECT
            id, title, kind, status, ${lifecycleExpr}, ${expiresExpr}, ${savedAtExpr}, ${hubAssetIdExpr},
            mime_type, bot_id, conversation_id, message_id, run_id, parent_asset_id,
            capability_code, model_code, source_url, local_path, relative_path,
            byte_size, sha256, preview_text, content_text, tags_json, metadata_json,
            feishu_sync_json, created_at, updated_at
          FROM bot_assets;
          DROP TABLE bot_assets;
          ALTER TABLE bot_assets_v11 RENAME TO bot_assets;
        `);
      });
    } else {
      this.ensureColumn(
        "bot_assets",
        "lifecycle",
        "TEXT NOT NULL DEFAULT 'staging' CHECK (lifecycle IN ('staging', 'saved'))",
      );
      this.ensureColumn("bot_assets", "expires_at", "TEXT");
      this.ensureColumn("bot_assets", "saved_at", "TEXT");
      this.ensureColumn("bot_assets", "hub_asset_id", "TEXT");
    }

    this.handle.exec(`
      CREATE INDEX IF NOT EXISTS idx_bot_memory_proposals_source ON bot_memory_proposals(source_ref) WHERE source_ref IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_bot_memories_lookup ON bot_memories(bot_id, scope, project_id, status);
      CREATE INDEX IF NOT EXISTS idx_bot_memories_project_scope ON bot_memories(scope, project_id, status);
      CREATE INDEX IF NOT EXISTS idx_bot_memories_owner_scope ON bot_memories(owner_id, scope, status);
      CREATE INDEX IF NOT EXISTS idx_bot_memories_history_rules ON bot_memories(scope, project_id, bot_id)
        WHERE status = 'active' AND (category IN ('preference', 'constraint') OR user_locked = 1);
      DROP INDEX IF EXISTS idx_conversations_bot_archive_updated;
      CREATE INDEX IF NOT EXISTS idx_bot_assets_bot_created ON bot_assets(bot_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_bot_assets_conv_created ON bot_assets(conversation_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_bot_assets_kind_status ON bot_assets(kind, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_bot_assets_parent ON bot_assets(parent_asset_id);
      CREATE INDEX IF NOT EXISTS idx_bot_assets_lifecycle_expires ON bot_assets(lifecycle, expires_at);

      CREATE TABLE IF NOT EXISTS proactive_open_loops (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'open_loop' CHECK (kind IN ('open_loop', 'long_term_goal')),
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        user_intent TEXT NOT NULL DEFAULT '',
        trigger_type TEXT NOT NULL,
        trigger_condition_json TEXT,
        due_at TEXT,
        related_project_ids_json TEXT NOT NULL DEFAULT '[]',
        related_task_ids_json TEXT NOT NULL DEFAULT '[]',
        source_refs_json TEXT NOT NULL DEFAULT '[]',
        confidence REAL NOT NULL DEFAULT 0.72,
        importance TEXT NOT NULL DEFAULT 'normal',
        status TEXT NOT NULL DEFAULT 'open',
        snoozed_until TEXT,
        remind_count INTEGER NOT NULL DEFAULT 0,
        last_reminded_at TEXT,
        last_evaluated_at TEXT,
        resolution_note TEXT,
        dedupe_key TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        closed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_proactive_loops_bot_status_updated ON proactive_open_loops(bot_id, status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_proactive_loops_bot_dedupe ON proactive_open_loops(bot_id, dedupe_key);
      CREATE INDEX IF NOT EXISTS idx_proactive_loops_bot_kind_status ON proactive_open_loops(bot_id, kind, status);

      CREATE TABLE IF NOT EXISTS proactive_suggestions (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        open_loop_id TEXT,
        category TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'normal',
        delivery_channel TEXT NOT NULL,
        title TEXT NOT NULL,
        what_found TEXT NOT NULL DEFAULT '',
        why_now TEXT NOT NULL DEFAULT '',
        what_can_do TEXT NOT NULL DEFAULT '',
        primary_action_label TEXT NOT NULL DEFAULT '',
        action_kind TEXT NOT NULL DEFAULT 'chat_prompt',
        action_prompt TEXT NOT NULL DEFAULT '',
        action_payload_json TEXT NOT NULL DEFAULT '{}',
        target_project_ids_json TEXT NOT NULL DEFAULT '[]',
        evidence_json TEXT NOT NULL DEFAULT '[]',
        analysis_meta_json TEXT NOT NULL DEFAULT '{}',
        conversation_id TEXT,
        message_id TEXT,
        inbox_task_id TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        feedback_action TEXT,
        feedback_note TEXT,
        snoozed_until TEXT,
        dedupe_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_proactive_suggestions_bot_status_created ON proactive_suggestions(bot_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_proactive_suggestions_bot_conv_created ON proactive_suggestions(bot_id, conversation_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_proactive_suggestions_bot_dedupe ON proactive_suggestions(bot_id, dedupe_key);
      CREATE INDEX IF NOT EXISTS idx_proactive_suggestions_inbox_task ON proactive_suggestions(inbox_task_id);

      CREATE TABLE IF NOT EXISTS proactive_analysis_runs (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        pass_kind TEXT NOT NULL,
        status TEXT NOT NULL,
        model_label TEXT,
        data_scopes_json TEXT NOT NULL DEFAULT '[]',
        scanned_messages INTEGER NOT NULL DEFAULT 0,
        extracted_loops INTEGER NOT NULL DEFAULT 0,
        closed_loops INTEGER NOT NULL DEFAULT 0,
        generated_suggestions INTEGER NOT NULL DEFAULT 0,
        delivered_count INTEGER NOT NULL DEFAULT 0,
        estimated_tokens INTEGER NOT NULL DEFAULT 0,
        skip_reason TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_proactive_runs_bot_started ON proactive_analysis_runs(bot_id, started_at DESC);

      CREATE TABLE IF NOT EXISTS managed_mcp_connectors (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        display_name TEXT,
        transport TEXT NOT NULL CHECK (transport IN ('stdio', 'http', 'sse', 'streamable_http')),
        command TEXT,
        args_json TEXT NOT NULL DEFAULT '[]',
        url TEXT,
        env_json TEXT NOT NULL DEFAULT '{}',
        headers_json TEXT NOT NULL DEFAULT '{}',
        secret_bindings_json TEXT NOT NULL DEFAULT '{}',
        account_binding_id TEXT,
        owner_bot_id TEXT,
        access_policy TEXT NOT NULL DEFAULT 'workspace' CHECK (access_policy IN ('workspace', 'allowlist', 'owner_only')),
        allowed_bot_ids_json TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        trusted INTEGER NOT NULL DEFAULT 1,
        lifecycle_state TEXT NOT NULL DEFAULT 'managed_enabled',
        config_revision INTEGER NOT NULL DEFAULT 1,
        scope_revision INTEGER NOT NULL DEFAULT 1,
        active_generation INTEGER NOT NULL DEFAULT 0,
        indexed_tool_count INTEGER NOT NULL DEFAULT 0,
        last_refreshed_at TEXT,
        expires_at TEXT,
        last_error TEXT,
        source_ref TEXT,
        source_client TEXT,
        source_config_path TEXT,
        source_project_path TEXT,
        source_revision TEXT,
        stashed_direct INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mcp_tool_index (
        scope_key TEXT NOT NULL,
        connector_id TEXT NOT NULL,
        generation INTEGER NOT NULL,
        upstream_name TEXT NOT NULL,
        tool_id TEXT NOT NULL UNIQUE,
        config_revision INTEGER NOT NULL,
        scope_revision INTEGER NOT NULL,
        schema_version TEXT NOT NULL,
        sanitized_descriptor_json TEXT NOT NULL,
        schema_json TEXT NOT NULL,
        refreshed_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (scope_key, connector_id, generation, upstream_name),
        FOREIGN KEY (connector_id) REFERENCES managed_mcp_connectors(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_mcp_tool_index_connector_gen ON mcp_tool_index(connector_id, generation);

      CREATE TABLE IF NOT EXISTS thread_tool_use (
        scope_key TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        schema_version TEXT NOT NULL,
        last_selected_at TEXT NOT NULL,
        last_success_at TEXT,
        bounded_success_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (scope_key, thread_id, tool_id)
      );
      CREATE INDEX IF NOT EXISTS idx_thread_tool_use_recent ON thread_tool_use(scope_key, thread_id, last_selected_at DESC);

      CREATE TABLE IF NOT EXISTS bot_tool_affinity (
        scope_key TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        decayed_score REAL NOT NULL DEFAULT 0,
        last_success_at TEXT NOT NULL,
        success_count INTEGER NOT NULL DEFAULT 0,
        distinct_thread_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (scope_key, bot_id, tool_id)
      );
      CREATE INDEX IF NOT EXISTS idx_bot_tool_affinity_bot ON bot_tool_affinity(scope_key, bot_id, decayed_score DESC);

      CREATE TABLE IF NOT EXISTS tool_usage_dedup (
        scope_key TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        call_id TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        PRIMARY KEY (scope_key, thread_id, tool_id, call_id)
      );
    `);

    for (let v = 1; v <= PROJECTION_SCHEMA_VERSION; v += 1) {
      this.handle
        .prepare("INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)")
        .run(v, nowIso);
    }
  }

  getJournalMode(): string {
    const row = this.handle.prepare("PRAGMA journal_mode;").get() as
      | { journal_mode?: string }
      | undefined;
    return row?.journal_mode ?? "unknown";
  }

  inspectStorage(): {
    databaseBytes: number;
    reclaimableBytes: number;
    incrementalVacuumEnabled: boolean;
  } {
    const pages = this.handle.prepare("PRAGMA page_count;").get() as
      | { page_count?: number }
      | undefined;
    const free = this.handle.prepare("PRAGMA freelist_count;").get() as
      | { freelist_count?: number }
      | undefined;
    const size = this.handle.prepare("PRAGMA page_size;").get() as
      | { page_size?: number }
      | undefined;
    const mode = this.handle.prepare("PRAGMA auto_vacuum;").get() as
      | { auto_vacuum?: number }
      | undefined;
    const pageSize = Number(size?.page_size ?? 0);
    return {
      databaseBytes: Number(pages?.page_count ?? 0) * pageSize,
      reclaimableBytes: Number(free?.freelist_count ?? 0) * pageSize,
      incrementalVacuumEnabled: Number(mode?.auto_vacuum ?? 0) === 2,
    };
  }

  reclaimSpace(options?: { readonly allowFullVacuum?: boolean | undefined }): {
    beforeBytes: number;
    afterBytes: number;
    reclaimedBytes: number;
    reclaimableBytes: number;
  } {
    const before = this.inspectStorage();
    if (this.dbPath === ":memory:") {
      return {
        beforeBytes: before.databaseBytes,
        afterBytes: before.databaseBytes,
        reclaimedBytes: 0,
        reclaimableBytes: before.reclaimableBytes,
      };
    }
    if (before.incrementalVacuumEnabled) {
      let remainingFree = before.reclaimableBytes;
      let reclaimedAny = false;
      for (let i = 0; i < 64 && remainingFree > 0; i += 1) {
        this.handle.exec("PRAGMA incremental_vacuum(1024);");
        const nextFree = this.inspectStorage().reclaimableBytes;
        if (nextFree >= remainingFree) break;
        reclaimedAny = true;
        remainingFree = nextFree;
      }
      this.handle.exec(
        reclaimedAny ? "PRAGMA wal_checkpoint(TRUNCATE);" : "PRAGMA wal_checkpoint(PASSIVE);",
      );
    } else if (options?.allowFullVacuum && before.reclaimableBytes > 0 && this.txDepth === 0) {
      // One-time upgrade for legacy DBs created before incremental auto_vacuum.
      this.handle.exec("PRAGMA auto_vacuum = INCREMENTAL;");
      this.handle.exec("VACUUM;");
      this.handle.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    if (this.txDepth === 0) {
      try {
        this.handle.exec("PRAGMA optimize;");
      } catch {
        // Best-effort planner statistics refresh.
      }
    }
    const after = this.inspectStorage();
    return {
      beforeBytes: before.databaseBytes,
      afterBytes: after.databaseBytes,
      reclaimedBytes: Math.max(0, before.databaseBytes - after.databaseBytes),
      reclaimableBytes: after.reclaimableBytes,
    };
  }

  onMemoriesChanged(listener: (entries: readonly BotMemoryEntry[]) => void): () => void {
    this.memoryListeners.add(listener);
    return () => this.memoryListeners.delete(listener);
  }

  memoryChanged(entry: BotMemoryEntry): void {
    if (this.memoryListeners.size > 0) this.memoryChanges.push(entry);
  }

  private flushMemoryChanges(): void {
    if (this.memoryChanges.length === 0) return;
    const changes = new Map<string, BotMemoryEntry>();
    for (const entry of this.memoryChanges.splice(0)) {
      const key = JSON.stringify([
        entry.id,
        entry.ownerId,
        entry.scope,
        entry.botId,
        entry.projectId,
        entry.conversationId,
        entry.taskId,
      ]);
      changes.set(key, entry);
    }
    const batch = Array.from(changes.values());
    for (const listener of this.memoryListeners) listener(batch);
  }

  transaction<T>(fn: () => T): T {
    const savepoint = this.txDepth > 0 ? `sp_${this.txDepth}` : null;
    const pending = this.memoryChanges.length;
    this.handle.exec(savepoint ? `SAVEPOINT ${savepoint}` : "BEGIN IMMEDIATE");
    this.txDepth++;
    let result: T;
    try {
      result = fn();
      this.handle.exec(savepoint ? `RELEASE SAVEPOINT ${savepoint}` : "COMMIT");
    } catch (error) {
      this.memoryChanges.length = pending;
      this.handle.exec(
        savepoint
          ? `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`
          : "ROLLBACK",
      );
      throw error;
    } finally {
      this.txDepth--;
    }
    // Mirrors must never observe a savepoint that an outer transaction can still roll back.
    if (!savepoint) this.flushMemoryChanges();
    return result;
  }

  async backupTo(destinationPath: string): Promise<void> {
    NodeFS.mkdirSync(NodePath.dirname(destinationPath), { recursive: true });
    await NodeSqlite.backup(this.handle, destinationPath);
  }

  isOpen(): boolean {
    return !this.closed;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.memoryListeners.clear();
    if (!this.readOnly && this.dbPath !== ":memory:") {
      try {
        this.handle.exec("PRAGMA optimize;");
        this.handle.exec("PRAGMA wal_checkpoint(PASSIVE);");
      } catch {
        // Best-effort close-time maintenance.
      }
    }
    this.handle.close();
  }
}

export function openDatabase(
  dbPath = ":memory:",
  options: BotvisDatabaseOptions = {},
): BotvisDatabase {
  return new BotvisDatabase(dbPath, options);
}

export class EventLogStore {
  private readonly db: NodeSqlite.DatabaseSync;

  constructor(db: NodeSqlite.DatabaseSync) {
    this.db = db;
  }

  append(
    aggregateType: string,
    aggregateId: string,
    type: string,
    payload: Record<string, unknown>,
    occurredAt = new Date().toISOString(),
  ): DomainEvent {
    const row = this.db
      .prepare("SELECT COALESCE(MAX(sequence), 0) AS max_seq FROM events WHERE aggregate_id = ?")
      .get(aggregateId) as { max_seq: number };
    const sequence = Number(row.max_seq) + 1;
    const eventId = id("evt");
    const res = this.db
      .prepare(
        `INSERT INTO events (id, aggregate_type, aggregate_id, sequence, type, payload, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        eventId,
        aggregateType,
        aggregateId,
        sequence,
        type,
        JSON.stringify(payload),
        occurredAt,
      );
    return {
      id: eventId,
      globalSeq: Number(res.lastInsertRowid),
      aggregateType,
      aggregateId,
      sequence,
      type,
      payload,
      occurredAt,
    };
  }

  list(
    filter: {
      aggregateType?: string | undefined;
      aggregateId?: string | undefined;
      afterGlobalSeq?: number | undefined;
      limit?: number | undefined;
      tail?: boolean | undefined;
    } = {},
  ): DomainEvent[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.aggregateType) {
      clauses.push("aggregate_type = ?");
      params.push(filter.aggregateType);
    }
    if (filter.aggregateId) {
      clauses.push("aggregate_id = ?");
      params.push(filter.aggregateId);
    }
    if (filter.afterGlobalSeq !== undefined) {
      clauses.push("global_seq > ?");
      params.push(filter.afterGlobalSeq);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const hasLimit =
      filter.limit !== undefined && Number.isFinite(filter.limit) && filter.limit > 0;
    const limitVal = hasLimit ? Math.floor(filter.limit!) : 0;
    const query = hasLimit
      ? filter.tail
        ? `SELECT * FROM (SELECT * FROM events ${where} ORDER BY global_seq DESC LIMIT ?) ORDER BY global_seq ASC`
        : `SELECT * FROM events ${where} ORDER BY global_seq ASC LIMIT ?`
      : `SELECT * FROM events ${where} ORDER BY global_seq ASC`;
    const rows = (
      hasLimit
        ? this.db.prepare(query).all(...params, limitVal)
        : this.db.prepare(query).all(...params)
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      globalSeq: Number(r.global_seq),
      aggregateType: String(r.aggregate_type),
      aggregateId: String(r.aggregate_id),
      sequence: Number(r.sequence),
      type: String(r.type),
      payload: parseJson<Record<string, unknown>>(r.payload, {}),
      occurredAt: String(r.occurred_at),
    }));
  }
}

const DEFAULT_IDEMPOTENCY_SCOPE = "default";

export class IdempotencyStore {
  private readonly db: NodeSqlite.DatabaseSync;
  private readonly hasScopeColumn: boolean;

  constructor(db: NodeSqlite.DatabaseSync) {
    this.db = db;
    const columns = this.db.prepare("PRAGMA table_info(idempotency_keys)").all() as Array<{
      name?: string;
    }>;
    this.hasScopeColumn = columns.some((c) => c.name === "scope");
  }

  get(key: string): IdempotencyRecord | null {
    const row = (
      this.hasScopeColumn
        ? this.db
            .prepare("SELECT * FROM idempotency_keys WHERE scope = ? AND key = ?")
            .get(DEFAULT_IDEMPOTENCY_SCOPE, key)
        : this.db.prepare("SELECT * FROM idempotency_keys WHERE key = ?").get(key)
    ) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (row.expires_at && String(row.expires_at) <= new Date().toISOString()) {
      return null;
    }
    return {
      key: String(row.key),
      operation: String(row.operation),
      statusCode: Number(row.status_code),
      response: parseJson(row.response, null),
      resourceType: row.resource_type ? String(row.resource_type) : null,
      resourceId: row.resource_id ? String(row.resource_id) : null,
      createdAt: String(row.created_at),
      expiresAt: row.expires_at ? String(row.expires_at) : null,
    };
  }

  save(record: IdempotencyRecord): IdempotencyRecord {
    if (this.hasScopeColumn) {
      this.db
        .prepare(
          `INSERT INTO idempotency_keys (scope, key, operation, status_code, response, resource_type, resource_id, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope, key) DO UPDATE SET
             operation = excluded.operation,
             status_code = excluded.status_code,
             response = excluded.response,
             resource_type = excluded.resource_type,
             resource_id = excluded.resource_id,
             expires_at = excluded.expires_at`,
        )
        .run(
          DEFAULT_IDEMPOTENCY_SCOPE,
          record.key,
          record.operation,
          record.statusCode,
          JSON.stringify(record.response),
          record.resourceType,
          record.resourceId,
          record.createdAt,
          record.expiresAt,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO idempotency_keys (key, operation, status_code, response, resource_type, resource_id, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET
             status_code = excluded.status_code,
             response = excluded.response,
             resource_type = excluded.resource_type,
             resource_id = excluded.resource_id`,
        )
        .run(
          record.key,
          record.operation,
          record.statusCode,
          JSON.stringify(record.response),
          record.resourceType,
          record.resourceId,
          record.createdAt,
          record.expiresAt,
        );
    }
    return { ...record };
  }

  async withIdempotency<T>(
    key: string | null | undefined,
    operation: string,
    fn: () => Promise<{
      response: T;
      statusCode?: number | undefined;
      resourceType?: string | undefined;
      resourceId?: string | undefined;
    }>,
  ): Promise<{ replayed: boolean; response: T; statusCode: number }> {
    if (key) {
      const existing = this.get(key);
      if (existing) {
        return {
          replayed: true,
          response: existing.response as T,
          statusCode: existing.statusCode,
        };
      }
    }
    const executed = await fn();
    const statusCode = executed.statusCode ?? 200;
    if (key) {
      this.save({
        key,
        operation,
        statusCode,
        response: executed.response,
        resourceType: executed.resourceType ?? null,
        resourceId: executed.resourceId ?? null,
        createdAt: new Date().toISOString(),
        expiresAt: null,
      });
    }
    return { replayed: false, response: executed.response, statusCode };
  }
}
