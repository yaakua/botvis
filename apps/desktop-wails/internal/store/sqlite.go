package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	_ "modernc.org/sqlite"
)

const currentSchemaVersion = 2

const memoryRecallColumn = "recall_mode TEXT NOT NULL DEFAULT 'auto' CHECK (recall_mode IN ('auto', 'always', 'on_demand'))"

const schemaSQL = `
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

CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  avatar TEXT,
  description TEXT,
  instructions TEXT,
  chat_intro TEXT,
  starter_prompts TEXT NOT NULL DEFAULT '[]',
  custom_role_label TEXT,
  project_scope_json TEXT NOT NULL DEFAULT '{"mode":"all"}',
  skill_ids TEXT NOT NULL DEFAULT '[]',
  memory_policy_json TEXT NOT NULL DEFAULT '{"autoRecordRoutineFacts":true,"confirmOnConflictUpdate":true,"confirmOnForget":true,"confirmOnCrossProjectPromote":true}',
  default_instance_id TEXT,
  default_provider TEXT,
  default_model TEXT,
  default_model_options_json TEXT NOT NULL DEFAULT '[]',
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
  ui_surface_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bots_enabled_updated ON bots(enabled, updated_at DESC);

CREATE TABLE IF NOT EXISTS bot_skills (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '1.0.0',
  triggers TEXT NOT NULL DEFAULT '[]',
  content_ref TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  parameters TEXT NOT NULL DEFAULT '{}',
  secret_refs TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_skills_bot_enabled ON bot_skills(bot_id, enabled);

CREATE TABLE IF NOT EXISTS bot_memory_proposals (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  conversation_id TEXT,
  task_id TEXT,
  action TEXT NOT NULL,
  target_scope TEXT NOT NULL,
  target_project_id TEXT,
  target_memory_id TEXT,
  target_skill_id TEXT,
  proposed_content TEXT NOT NULL,
  proposed_summary TEXT,
  proposed_skill_name TEXT,
  category TEXT NOT NULL DEFAULT 'fact',
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_bot_memory_proposals_bot_status ON bot_memory_proposals(bot_id, status, created_at DESC);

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
  project_scope_mode TEXT NOT NULL DEFAULT 'inherit_bot',
  filter_tags TEXT NOT NULL DEFAULT '[]',
  target_project_ids TEXT NOT NULL DEFAULT '[]',
  bot_id TEXT NOT NULL,
  inherit_bot_memory INTEGER NOT NULL DEFAULT 1,
  inherit_bot_skills INTEGER NOT NULL DEFAULT 1,
  executor_override_json TEXT,
  report_conversation_id TEXT,
  notify_policy TEXT NOT NULL DEFAULT 'always',
  concurrency_policy TEXT NOT NULL DEFAULT 'skip',
  misfire_policy TEXT NOT NULL DEFAULT 'run_once',
  max_active_occurrences INTEGER NOT NULL DEFAULT 1,
  next_run_at TEXT,
  last_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_schedules_bot_enabled ON schedules(bot_id, enabled, next_run_at);

CREATE TABLE IF NOT EXISTS schedule_occurrences (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL,
  bot_id TEXT,
  dedupe_key TEXT NOT NULL UNIQUE,
  root_task_id TEXT NOT NULL,
  resolved_project_ids TEXT NOT NULL DEFAULT '[]',
  context_summary TEXT,
  scheduled_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  status TEXT NOT NULL,
  error TEXT,
  silent INTEGER NOT NULL DEFAULT 0,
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

CREATE TABLE IF NOT EXISTS bot_memories (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  owner_id TEXT NOT NULL DEFAULT 'local',
  scope TEXT NOT NULL CHECK (scope IN ('bot', 'global', 'project', 'task', 'conversation')),
  project_id TEXT,
  task_id TEXT,
  conversation_id TEXT,
  category TEXT NOT NULL DEFAULT 'fact',
  ` + memoryRecallColumn + `,
  summary TEXT NOT NULL DEFAULT '',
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

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  display_name TEXT NOT NULL,
  credential_ref TEXT NOT NULL,
  host_id TEXT NOT NULL DEFAULT 'local',
  enabled INTEGER NOT NULL DEFAULT 1,
  health TEXT NOT NULL DEFAULT 'healthy',
  max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
  models_json TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  last_health_check_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quota_snapshots (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  window TEXT NOT NULL,
  remaining REAL,
  reset_at TEXT,
  observed_at TEXT NOT NULL,
  confidence TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quota_snapshots_account ON quota_snapshots(account_id, observed_at);

CREATE TABLE IF NOT EXISTS account_leases (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  reserved_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  released_at TEXT,
  estimated_cost REAL
);
CREATE INDEX IF NOT EXISTS idx_account_leases_account_released ON account_leases(account_id, released_at);
CREATE INDEX IF NOT EXISTS idx_account_leases_run ON account_leases(run_id);

CREATE TABLE IF NOT EXISTS worktree_leases (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  worktree_id TEXT NOT NULL,
  worktree_path TEXT,
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'write',
  write_blocked INTEGER NOT NULL DEFAULT 0,
  acquired_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  released_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_worktree_leases_key ON worktree_leases(project_id, worktree_id, released_at);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  conversation_id TEXT,
  provider TEXT NOT NULL,
  account_id TEXT NOT NULL,
  model TEXT NOT NULL,
  native_session_id TEXT,
  worktree_id TEXT,
  status TEXT NOT NULL,
  continues_run_id TEXT,
  started_at TEXT,
  completed_at TEXT,
  project_id TEXT,
  request_id TEXT,
  error TEXT,
  error_code TEXT,
  estimated_cost REAL,
  tool_call_count INTEGER DEFAULT 0,
  changed_files_count INTEGER DEFAULT 0,
  executor_spec_json TEXT,
  metrics TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runs_task ON runs(task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_runs_task_updated ON runs(task_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);
CREATE INDEX IF NOT EXISTS idx_runs_request ON runs(request_id);

CREATE TABLE IF NOT EXISTS run_events (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  conversation_id TEXT,
  handoff_id TEXT,
  sequence INTEGER NOT NULL,
  type TEXT NOT NULL,
  provider TEXT NOT NULL,
  account_id TEXT NOT NULL,
  message TEXT,
  payload_json TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_run_events_task_seq ON run_events(task_id, sequence);
CREATE INDEX IF NOT EXISTS idx_run_events_conv_seq ON run_events(conversation_id, sequence);

CREATE TABLE IF NOT EXISTS handoffs (
  id TEXT PRIMARY KEY,
  handoff_request_id TEXT NOT NULL UNIQUE,
  task_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL DEFAULT '',
  source_run_id TEXT NOT NULL,
  target_run_id TEXT,
  source_provider TEXT NOT NULL DEFAULT '',
  target_provider TEXT NOT NULL DEFAULT '',
  source_account_id TEXT NOT NULL DEFAULT '',
  target_account_id TEXT,
  target_model TEXT,
  mode TEXT NOT NULL DEFAULT 'cross_provider_bundle',
  trigger TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL,
  reason TEXT,
  context_artifact_id TEXT,
  context TEXT NOT NULL DEFAULT '{}',
  context_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_handoffs_task ON handoffs(task_id, created_at);

CREATE TABLE IF NOT EXISTS budgets (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  limit_usd REAL NOT NULL,
  spent_usd REAL NOT NULL DEFAULT 0,
  period TEXT NOT NULL DEFAULT 'monthly',
  hard_limit INTEGER NOT NULL DEFAULT 1,
  require_approval_above_usd REAL,
  updated_at TEXT NOT NULL,
  UNIQUE(scope, scope_id)
);

CREATE TABLE IF NOT EXISTS execution_usage_ledger (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  run_id TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  recorded_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS execution_artifacts (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  scope TEXT NOT NULL,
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

CREATE TABLE IF NOT EXISTS domain_events (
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
CREATE INDEX IF NOT EXISTS idx_domain_events_aggregate ON domain_events(aggregate_type, aggregate_id, sequence);

CREATE TABLE IF NOT EXISTS device_sessions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE,
  subject TEXT NOT NULL,
  method TEXT NOT NULL,
  scopes TEXT NOT NULL DEFAULT '[]',
  token_hash TEXT NOT NULL,
  client_label TEXT,
  device_type TEXT NOT NULL DEFAULT 'unknown',
  os TEXT,
  browser TEXT,
  ip_address TEXT,
  user_agent TEXT,
  proof_key_thumbprint TEXT,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_connected_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_device_sessions_active ON device_sessions(revoked_at, expires_at, issued_at);

CREATE TABLE IF NOT EXISTS pairing_tokens (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  credential_hint TEXT,
  method TEXT NOT NULL,
  scopes TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL,
  label TEXT,
  proof_key_thumbprint TEXT,
  requires_approval INTEGER NOT NULL DEFAULT 0,
  approved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pairing_tokens_active ON pairing_tokens(revoked_at, consumed_at, expires_at);

CREATE TABLE IF NOT EXISTS relay_profiles (
  id TEXT PRIMARY KEY,
  relay_url TEXT NOT NULL,
  issuer TEXT,
  environment_id TEXT,
  credential_ref TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  publish_agent_activity INTEGER NOT NULL DEFAULT 0,
  hold_webhooks_while_offline INTEGER NOT NULL DEFAULT 0,
  tailscale_serve_enabled INTEGER NOT NULL DEFAULT 0,
  tailscale_serve_port INTEGER NOT NULL DEFAULT 443,
  status TEXT NOT NULL DEFAULT 'disconnected',
  public_url TEXT,
  last_heartbeat_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS secret_metadata (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  secret_ref TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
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
`

const (
	// LegacySupervisorBotID is kept only as a reference constant for legacy migrations/tests.
	DefaultSupervisorBotID = "bot-supervisor"
	// DefaultSupervisorConversationID is kept only as a reference constant for legacy migrations/tests.
	DefaultSupervisorConversationID = "conv-supervisor"
)

// Options configures opening the SQLite control-plane store.
type Options struct {
	DataDir               string
	DBPath                string
	AssetsDir             string
	ArtifactsDir          string
	BackupsDir            string
	BusyTimeoutMs         int
	SkipSeed              bool
	MaxArtifactBytes      int64
	MaxTotalArtifactBytes int64
}

// Store owns the SQLite database handle, migrations, event store/bus, idempotency, artifact store, and asset mirror.
type Store struct {
	db          *sql.DB
	dbPath      string
	dataDir     string
	backupsDir  string
	bus         *EventBus
	events      *EventStore
	idempotency *IdempotencyStore
	artifacts   *ArtifactStore
	assets      *AssetMirror
}

// Open opens (or creates) the SQLite database, configures WAL + FK + busy_timeout, takes a
// pre-upgrade backup snapshot before forward-only schema migrations, initializes sub-stores,
// and runs idempotent non-bot seeding unless SkipSeed is set.
func Open(ctx context.Context, opts Options) (*Store, error) {
	dbPath := strings.TrimSpace(opts.DBPath)
	if dbPath == "" {
		return nil, fmt.Errorf("store.Open: DBPath is required")
	}

	isMemory := dbPath == ":memory:" || strings.HasPrefix(dbPath, "file::memory:")
	dataDir := strings.TrimSpace(opts.DataDir)
	backupsDir := strings.TrimSpace(opts.BackupsDir)
	assetsDir := strings.TrimSpace(opts.AssetsDir)

	if !isMemory {
		absPath, err := filepath.Abs(dbPath)
		if err != nil {
			return nil, fmt.Errorf("resolve DBPath %q: %w", dbPath, err)
		}
		dbPath = absPath
		if dataDir == "" {
			parent := filepath.Dir(dbPath)
			if filepath.Base(parent) == "state" {
				dataDir = filepath.Dir(parent)
			} else {
				dataDir = parent
			}
		}
		if backupsDir == "" {
			backupsDir = filepath.Join(dataDir, "backups")
		}
		if assetsDir == "" {
			assetsDir = filepath.Join(dataDir, "assets")
		}
		if err := os.MkdirAll(filepath.Dir(dbPath), 0o700); err != nil {
			return nil, fmt.Errorf("create db parent dir: %w", err)
		}
		// Migrate legacy <DataDir>/botvis-control-plane.db into <DataDir>/state/botvis.db if present.
		if _, err := os.Stat(dbPath); os.IsNotExist(err) {
			legacyPath := filepath.Join(dataDir, "botvis-control-plane.db")
			if legacyPath != dbPath {
				if st, statErr := os.Stat(legacyPath); statErr == nil && !st.IsDir() {
					_ = createPreUpgradeBackup(legacyPath, assetsDir, backupsDir, "legacy", fmt.Sprintf("v%d", currentSchemaVersion))
					_ = copyFile(legacyPath, dbPath)
				}
			}
		}
	}

	busyTimeout := opts.BusyTimeoutMs
	if busyTimeout <= 0 {
		busyTimeout = 5000
	}

	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, fmt.Errorf("open sqlite %q: %w", dbPath, err)
	}
	// Single connection eliminates in-process SQLite write-lock contention.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	cleanupOnErr := func() {
		_ = db.Close()
	}

	if err := configurePragmas(ctx, db, busyTimeout, !isMemory); err != nil {
		cleanupOnErr()
		return nil, err
	}

	if err := migrate(ctx, db, dbPath, assetsDir, backupsDir, !isMemory); err != nil {
		cleanupOnErr()
		return nil, err
	}

	artifactsDir := strings.TrimSpace(opts.ArtifactsDir)
	if artifactsDir == "" && !isMemory {
		artifactsDir = filepath.Join(dataDir, "artifacts")
	}

	var artStore *ArtifactStore
	if artifactsDir != "" {
		var artOpts []ArtifactOption
		if opts.MaxArtifactBytes > 0 {
			artOpts = append(artOpts, WithMaxArtifactBytes(opts.MaxArtifactBytes))
		}
		if opts.MaxTotalArtifactBytes > 0 {
			artOpts = append(artOpts, WithMaxTotalArtifactBytes(opts.MaxTotalArtifactBytes))
		}
		artStore, err = NewArtifactStore(db, artifactsDir, artOpts...)
		if err != nil {
			cleanupOnErr()
			return nil, err
		}
	}

	bus := NewEventBus()
	s := &Store{
		db:          db,
		dbPath:      dbPath,
		dataDir:     dataDir,
		backupsDir:  backupsDir,
		bus:         bus,
		events:      NewEventStore(db, bus),
		idempotency: NewIdempotencyStore(db),
		artifacts:   artStore,
		assets:      NewAssetMirror(assetsDir),
	}

	if !opts.SkipSeed {
		if err := s.SeedDefaults(ctx); err != nil {
			cleanupOnErr()
			return nil, err
		}
	}

	return s, nil
}

func configurePragmas(ctx context.Context, db *sql.DB, busyTimeoutMs int, fileBacked bool) error {
	pragmas := []string{
		fmt.Sprintf("PRAGMA busy_timeout = %d;", busyTimeoutMs),
		"PRAGMA foreign_keys = ON;",
	}
	if fileBacked {
		var pageCount int64
		if err := db.QueryRowContext(ctx, "PRAGMA page_count;").Scan(&pageCount); err == nil && pageCount == 0 {
			pragmas = append(pragmas, "PRAGMA auto_vacuum = INCREMENTAL;")
		}
		pragmas = append(
			pragmas,
			"PRAGMA journal_mode = WAL;",
			"PRAGMA synchronous = NORMAL;",
			"PRAGMA temp_store = MEMORY;",
			"PRAGMA cache_size = -16384;",
			"PRAGMA journal_size_limit = 67108864;",
			"PRAGMA mmap_size = 67108864;",
		)
	}
	for _, p := range pragmas {
		if _, err := db.ExecContext(ctx, p); err != nil {
			return fmt.Errorf("execute %q: %w", p, err)
		}
	}
	return nil
}

func readExistingSchemaVersion(ctx context.Context, db *sql.DB) int {
	var tableName string
	err := db.QueryRowContext(
		ctx,
		"SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'",
	).Scan(&tableName)
	if err != nil {
		return 0
	}
	var ver int
	if err := db.QueryRowContext(ctx, "SELECT COALESCE(MAX(version), 0) FROM schema_migrations").Scan(&ver); err != nil {
		return 0
	}
	return ver
}

func migrate(ctx context.Context, db *sql.DB, dbPath, assetsDir, backupsDir string, fileBacked bool) error {
	existingVer := readExistingSchemaVersion(ctx, db)
	if fileBacked && existingVer > 0 && existingVer < currentSchemaVersion && backupsDir != "" {
		// Flush WAL before taking pre-upgrade backup snapshot.
		_, _ = db.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE);")
		if err := createPreUpgradeBackup(
			dbPath,
			assetsDir,
			backupsDir,
			fmt.Sprintf("v%d", existingVer),
			fmt.Sprintf("v%d", currentSchemaVersion),
		); err != nil {
			return fmt.Errorf("create pre-upgrade backup: %w", err)
		}
	}

	if _, err := db.ExecContext(ctx, schemaSQL); err != nil {
		return fmt.Errorf("apply base schema: %w", err)
	}

	if existingVer > 0 && existingVer < 2 {
		if err := migrateV1ToV2(ctx, db); err != nil {
			return fmt.Errorf("migrate v1->v2: %w", err)
		}
	}

	// The desktop and Node share this table but maintain different schema versions.
	if hasOwner, err := tableHasColumn(ctx, db, "bot_memories", "owner_id"); err != nil {
		return err
	} else if !hasOwner {
		if _, err := db.ExecContext(ctx, "ALTER TABLE bot_memories ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local'"); err != nil {
			return fmt.Errorf("add memory owner: %w", err)
		}
	}
	if hasMode, err := tableHasColumn(ctx, db, "bot_memories", "recall_mode"); err != nil {
		return err
	} else if !hasMode {
		if _, err := db.ExecContext(ctx, "ALTER TABLE bot_memories ADD COLUMN "+memoryRecallColumn); err != nil {
			return fmt.Errorf("add memory recall mode: %w", err)
		}
	}
	if hasSecretRef, err := tableHasColumn(ctx, db, "secret_metadata", "secret_ref"); err != nil {
		return err
	} else if !hasSecretRef {
		if _, err := db.ExecContext(ctx, "ALTER TABLE secret_metadata ADD COLUMN secret_ref TEXT NOT NULL DEFAULT ''"); err != nil {
			return fmt.Errorf("add secret_metadata.secret_ref: %w", err)
		}
		if _, err := db.ExecContext(ctx, "UPDATE secret_metadata SET secret_ref = 'secret://' || key WHERE secret_ref = ''"); err != nil {
			return fmt.Errorf("backfill secret_metadata.secret_ref: %w", err)
		}
	}
	if hasExpiresAt, err := tableHasColumn(ctx, db, "secret_metadata", "expires_at"); err != nil {
		return err
	} else if !hasExpiresAt {
		if _, err := db.ExecContext(ctx, "ALTER TABLE secret_metadata ADD COLUMN expires_at TEXT"); err != nil {
			return fmt.Errorf("add secret_metadata.expires_at: %w", err)
		}
	}

	if _, err := db.ExecContext(ctx, `
		CREATE INDEX IF NOT EXISTS idx_bot_memories_lookup ON bot_memories(bot_id, scope, project_id, status);
		CREATE INDEX IF NOT EXISTS idx_conversations_archived_updated ON conversations(archived_at, updated_at DESC);
		CREATE INDEX IF NOT EXISTS idx_conversations_bot_archived_updated ON conversations(bot_id, archived_at, updated_at DESC);
		CREATE INDEX IF NOT EXISTS idx_conversations_project_archived_updated ON conversations(project_id, archived_at, updated_at DESC);
		CREATE INDEX IF NOT EXISTS idx_schedule_occurrences_silent_status ON schedule_occurrences(silent, status);
		CREATE INDEX IF NOT EXISTS idx_domain_events_occurred ON domain_events(occurred_at);
		CREATE INDEX IF NOT EXISTS idx_idempotency_created ON idempotency_keys(created_at);
		CREATE INDEX IF NOT EXISTS idx_project_health_project_observed ON project_health(project_id, observed_at DESC);
		CREATE INDEX IF NOT EXISTS idx_run_events_occurred ON run_events(occurred_at);
		CREATE INDEX IF NOT EXISTS idx_quota_snapshots_observed ON quota_snapshots(observed_at);
		CREATE INDEX IF NOT EXISTS idx_audit_records_created ON audit_records(created_at);
		CREATE INDEX IF NOT EXISTS idx_secret_access_logs_created ON secret_access_logs(created_at);
	`); err != nil {
		return fmt.Errorf("create v2 indexes: %w", err)
	}

	now := time.Now().UTC().Format(time.RFC3339Nano)
	if _, err := db.ExecContext(
		ctx,
		`INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)`,
		currentSchemaVersion,
		now,
	); err != nil {
		return fmt.Errorf("record schema migration: %w", err)
	}
	return nil
}

func migrateV1ToV2(ctx context.Context, db *sql.DB) error {
	alterColumns := []struct {
		table string
		col   string
		ddl   string
	}{
		{"bots", "instructions", "ALTER TABLE bots ADD COLUMN instructions TEXT"},
		{"bots", "chat_intro", "ALTER TABLE bots ADD COLUMN chat_intro TEXT"},
		{"bots", "starter_prompts", `ALTER TABLE bots ADD COLUMN starter_prompts TEXT NOT NULL DEFAULT '[]'`},
		{"bots", "custom_role_label", "ALTER TABLE bots ADD COLUMN custom_role_label TEXT"},
		{"bots", "project_scope_json", `ALTER TABLE bots ADD COLUMN project_scope_json TEXT NOT NULL DEFAULT '{"mode":"all"}'`},
		{"bots", "skill_ids", `ALTER TABLE bots ADD COLUMN skill_ids TEXT NOT NULL DEFAULT '[]'`},
		{"bots", "memory_policy_json", `ALTER TABLE bots ADD COLUMN memory_policy_json TEXT NOT NULL DEFAULT '{"autoRecordRoutineFacts":true,"confirmOnConflictUpdate":true,"confirmOnForget":true,"confirmOnCrossProjectPromote":true}'`},
		{"bots", "default_instance_id", "ALTER TABLE bots ADD COLUMN default_instance_id TEXT"},
		{"bots", "default_provider", "ALTER TABLE bots ADD COLUMN default_provider TEXT"},
		{"bots", "default_model", "ALTER TABLE bots ADD COLUMN default_model TEXT"},
		{"bots", "default_model_options_json", `ALTER TABLE bots ADD COLUMN default_model_options_json TEXT NOT NULL DEFAULT '[]'`},
		{"bots", "ui_surface_json", "ALTER TABLE bots ADD COLUMN ui_surface_json TEXT"},
		{"schedules", "project_scope_mode", `ALTER TABLE schedules ADD COLUMN project_scope_mode TEXT NOT NULL DEFAULT 'inherit_bot'`},
		{"schedules", "filter_tags", `ALTER TABLE schedules ADD COLUMN filter_tags TEXT NOT NULL DEFAULT '[]'`},
		{"schedules", "inherit_bot_memory", "ALTER TABLE schedules ADD COLUMN inherit_bot_memory INTEGER NOT NULL DEFAULT 1"},
		{"schedules", "inherit_bot_skills", "ALTER TABLE schedules ADD COLUMN inherit_bot_skills INTEGER NOT NULL DEFAULT 1"},
		{"schedules", "executor_override_json", "ALTER TABLE schedules ADD COLUMN executor_override_json TEXT"},
		{"schedules", "report_conversation_id", "ALTER TABLE schedules ADD COLUMN report_conversation_id TEXT"},
		{"schedules", "notify_policy", "ALTER TABLE schedules ADD COLUMN notify_policy TEXT NOT NULL DEFAULT 'always'"},
		{"schedule_occurrences", "bot_id", "ALTER TABLE schedule_occurrences ADD COLUMN bot_id TEXT"},
		{"schedule_occurrences", "resolved_project_ids", `ALTER TABLE schedule_occurrences ADD COLUMN resolved_project_ids TEXT NOT NULL DEFAULT '[]'`},
		{"schedule_occurrences", "context_summary", "ALTER TABLE schedule_occurrences ADD COLUMN context_summary TEXT"},
		{"schedule_occurrences", "silent", "ALTER TABLE schedule_occurrences ADD COLUMN silent INTEGER NOT NULL DEFAULT 0"},
		{"runs", "executor_spec_json", "ALTER TABLE runs ADD COLUMN executor_spec_json TEXT"},
		{"conversations", "archived_at", "ALTER TABLE conversations ADD COLUMN archived_at TEXT"},
		{"conversations", "compacted_at", "ALTER TABLE conversations ADD COLUMN compacted_at TEXT"},
		{"conversations", "compacted_summary", "ALTER TABLE conversations ADD COLUMN compacted_summary TEXT"},
	}

	for _, item := range alterColumns {
		exists, err := tableHasColumn(ctx, db, item.table, item.col)
		if err != nil {
			return err
		}
		if !exists {
			if _, err := db.ExecContext(ctx, item.ddl); err != nil {
				return fmt.Errorf("alter %s add %s: %w", item.table, item.col, err)
			}
		}
	}

	// Recreate bot_memories so CHECK(scope IN ('bot','global','project','task','conversation'))
	// and v2 columns (category, summary, status, supersedes_memory_id) are guaranteed.
	hasCategory, err := tableHasColumn(ctx, db, "bot_memories", "category")
	if err != nil {
		return err
	}
	var createSQL string
	_ = db.QueryRowContext(ctx, "SELECT COALESCE(sql, '') FROM sqlite_master WHERE type='table' AND name='bot_memories'").Scan(&createSQL)
	if !hasCategory || !strings.Contains(createSQL, "'bot'") {
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		stmts := []string{
			`CREATE TABLE bot_memories_v2 (
				id TEXT PRIMARY KEY,
				bot_id TEXT NOT NULL,
				scope TEXT NOT NULL CHECK (scope IN ('bot', 'global', 'project', 'task', 'conversation')),
				project_id TEXT,
				task_id TEXT,
				conversation_id TEXT,
				category TEXT NOT NULL DEFAULT 'fact',
				summary TEXT NOT NULL DEFAULT '',
				source_ref TEXT NOT NULL,
				content_ref TEXT NOT NULL,
				content TEXT,
				created_by TEXT NOT NULL DEFAULT 'system',
				user_locked INTEGER NOT NULL DEFAULT 0,
				status TEXT NOT NULL DEFAULT 'active',
				supersedes_memory_id TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
			`INSERT INTO bot_memories_v2 (
				id, bot_id, scope, project_id, task_id, conversation_id,
				category, summary, source_ref, content_ref, content,
				created_by, user_locked, status, supersedes_memory_id, created_at, updated_at
			)
			SELECT
				id, bot_id, scope, project_id, task_id, conversation_id,
				'fact', COALESCE(content, content_ref, ''), source_ref, content_ref, content,
				created_by, user_locked, 'active', NULL, created_at, updated_at
			FROM bot_memories`,
			`DROP TABLE bot_memories`,
			`ALTER TABLE bot_memories_v2 RENAME TO bot_memories`,
			`CREATE INDEX IF NOT EXISTS idx_bot_memories_lookup ON bot_memories(bot_id, scope, project_id, status)`,
		}
		for _, stmt := range stmts {
			if _, execErr := tx.ExecContext(ctx, stmt); execErr != nil {
				_ = tx.Rollback()
				return fmt.Errorf("recreate bot_memories_v2: %w", execErr)
			}
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}

	// Backfill default_provider/default_model on upgraded bots.
	_, _ = db.ExecContext(ctx, `UPDATE bots SET default_provider = provider WHERE default_provider IS NULL AND provider IS NOT NULL`)
	_, _ = db.ExecContext(ctx, `UPDATE bots SET default_model = model WHERE default_model IS NULL AND model IS NOT NULL`)

	return nil
}

func tableHasColumn(ctx context.Context, db *sql.DB, table, column string) (bool, error) {
	rows, err := db.QueryContext(ctx, fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			return false, err
		}
		if strings.EqualFold(name, column) {
			return true, nil
		}
	}
	return false, rows.Err()
}

func createPreUpgradeBackup(dbPath, assetsDir, backupsDir, fromVer, toVer string) error {
	if strings.TrimSpace(backupsDir) == "" {
		return nil
	}
	ts := time.Now().UTC().Format("20060102T150405Z")
	snapDir := filepath.Join(backupsDir, fmt.Sprintf("pre-upgrade-%s-to-%s-%s", fromVer, toVer, ts))
	if err := os.MkdirAll(snapDir, 0o700); err != nil {
		return err
	}
	if _, err := os.Stat(dbPath); err == nil {
		if err := copyFile(dbPath, filepath.Join(snapDir, filepath.Base(dbPath))); err != nil {
			return err
		}
		for _, suffix := range []string{"-wal", "-shm"} {
			if _, err := os.Stat(dbPath + suffix); err == nil {
				_ = copyFile(dbPath+suffix, filepath.Join(snapDir, filepath.Base(dbPath)+suffix))
			}
		}
	}
	if assetsDir != "" {
		if st, err := os.Stat(assetsDir); err == nil && st.IsDir() {
			_ = copyDir(assetsDir, filepath.Join(snapDir, "assets"))
		}
	}
	manifest := map[string]any{
		"fromVersion": fromVer,
		"toVersion":   toVer,
		"createdAt":   time.Now().UTC().Format(time.RFC3339Nano),
		"sourceDb":    dbPath,
	}
	if raw, err := json.MarshalIndent(manifest, "", "  "); err == nil {
		_ = os.WriteFile(filepath.Join(snapDir, "snapshot.json"), append(raw, '\n'), 0o600)
	}
	rotatePreUpgradeBackups(backupsDir, 3)
	return nil
}

func rotatePreUpgradeBackups(backupsDir string, keep int) {
	entries, err := os.ReadDir(backupsDir)
	if err != nil {
		return
	}
	type backupDir struct {
		name    string
		path    string
		modTime time.Time
	}
	var dirs []backupDir
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "pre-upgrade-") {
			continue
		}
		var modTime time.Time
		if info, statErr := entry.Info(); statErr == nil {
			modTime = info.ModTime()
		}
		dirs = append(dirs, backupDir{
			name:    entry.Name(),
			path:    filepath.Join(backupsDir, entry.Name()),
			modTime: modTime,
		})
	}
	if len(dirs) <= keep {
		return
	}
	sort.Slice(dirs, func(i, j int) bool {
		if !dirs[i].modTime.Equal(dirs[j].modTime) {
			return dirs[i].modTime.After(dirs[j].modTime)
		}
		return dirs[i].name > dirs[j].name
	})
	for _, stale := range dirs[keep:] {
		_ = os.RemoveAll(stale.path)
	}
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	defer out.Close()
	_, err = io.Copy(out, in)
	return err
}

func copyDir(src, dst string) error {
	return filepath.WalkDir(src, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, relErr := filepath.Rel(src, path)
		if relErr != nil {
			return nil
		}
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o700)
		}
		return copyFile(path, target)
	})
}

// DB returns the underlying *sql.DB handle.
func (s *Store) DB() *sql.DB { return s.db }

// DBPath returns the resolved SQLite path.
func (s *Store) DBPath() string { return s.dbPath }

// DataDir returns the resolved external user data directory.
func (s *Store) DataDir() string { return s.dataDir }

// BackupsDir returns the pre-upgrade backups directory.
func (s *Store) BackupsDir() string { return s.backupsDir }

// Bus returns the in-memory EventBus.
func (s *Store) Bus() *EventBus { return s.bus }

// Events returns the append-only EventStore.
func (s *Store) Events() *EventStore { return s.events }

// Idempotency returns the durable IdempotencyStore.
func (s *Store) Idempotency() *IdempotencyStore { return s.idempotency }

// Artifacts returns the local ArtifactStore (nil only for :memory: opened without ArtifactsDir).
func (s *Store) Artifacts() *ArtifactStore { return s.artifacts }

// Assets returns the readable file AssetMirror for bots, memories, and skills.
func (s *Store) Assets() *AssetMirror { return s.assets }

// Close closes the underlying SQLite handle and releases resources.
func (s *Store) Close() error {
	if s.db == nil {
		return nil
	}
	if s.dbPath != "" && s.dbPath != ":memory:" && !strings.HasPrefix(s.dbPath, "file::memory:") {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_, _ = s.db.ExecContext(ctx, "PRAGMA optimize;")
		_, _ = s.db.ExecContext(ctx, "PRAGMA wal_checkpoint(PASSIVE);")
		cancel()
	}
	return s.db.Close()
}

// InTx executes fn inside a SQLite transaction, rolling back on error or panic.
func (s *Store) InTx(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() {
		if r := recover(); r != nil {
			_ = tx.Rollback()
			panic(r)
		}
	}()
	if err := fn(tx); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}

// JournalMode returns the active SQLite PRAGMA journal_mode.
func (s *Store) JournalMode(ctx context.Context) (string, error) {
	var mode string
	if err := s.db.QueryRowContext(ctx, "PRAGMA journal_mode;").Scan(&mode); err != nil {
		return "", err
	}
	return mode, nil
}

// ForeignKeysEnabled reports whether PRAGMA foreign_keys is active.
func (s *Store) ForeignKeysEnabled(ctx context.Context) (bool, error) {
	var enabled int
	if err := s.db.QueryRowContext(ctx, "PRAGMA foreign_keys;").Scan(&enabled); err != nil {
		return false, err
	}
	return enabled == 1, nil
}

// SchemaVersion returns the highest applied migration version.
func (s *Store) SchemaVersion(ctx context.Context) (int, error) {
	var version int
	if err := s.db.QueryRowContext(ctx, "SELECT COALESCE(MAX(version), 0) FROM schema_migrations").Scan(&version); err != nil {
		return 0, err
	}
	return version, nil
}

type legacySeedAccountSpec struct {
	id            string
	credentialRef string
}

// BotTemplates returns optional starter templates for UI/API quick-fill (never auto-seeded).
func BotTemplates() []domain.BotTemplate {
	defaultPolicy := domain.DefaultBotMemoryPolicy()
	defaultTools := []string{
		"project_search",
		"project_get",
		"project_health",
		"project_sessions",
		"task_route",
		"task_create_child",
		"executor_spawn",
		"bot_delegate",
		"memory_query",
		"memory_propose",
		"skill_load",
		"schedule_manage",
		"run_status",
		"usage_summary",
	}
	return []domain.BotTemplate{
		{
			ID:              "tpl-personal-engineer",
			Name:            "My Engineering Bot",
			CustomRoleLabel: "Full-Stack Assistant",
			Avatar:          "bot",
			Description:     "General-purpose personal Bot managing all confirmed projects with dynamic task dispatch.",
			Instructions:    "Help design, debug, review, and dispatch work across my managed projects. Keep routine facts in memory and ask before high-impact memory or skill updates.",
			ProjectScope:    domain.BotProjectScope{Mode: "all"},
			DefaultProvider: "claude",
			DefaultModel:    "claude-sonnet-4-5",
			PermissionMode:  "full",
			MemoryPolicy:    defaultPolicy,
			ToolWhitelist:   defaultTools,
			SuggestedTags:   []string{"web", "backend", "desktop"},
		},
		{
			ID:              "tpl-web-portfolio",
			Name:            "Web Portfolio Bot",
			CustomRoleLabel: "Websites & Frontend",
			Avatar:          "globe",
			Description:     "Manages all web, Next.js, Vite, and Astro projects with automated health and UI checks.",
			Instructions:    "Focus on website uptime, SEO, frontend builds, and responsive UX across all web-tagged projects.",
			ProjectScope:    domain.BotProjectScope{Mode: "filter", Tags: []string{"web", "nextjs", "vite", "astro"}},
			DefaultProvider: "claude",
			DefaultModel:    "claude-sonnet-4-5",
			PermissionMode:  "full",
			MemoryPolicy:    defaultPolicy,
			ToolWhitelist:   defaultTools,
			SuggestedTags:   []string{"web", "nextjs", "vite", "astro"},
		},
		{
			ID:              "tpl-ops-guardian",
			Name:            "Ops & Release Guardian",
			CustomRoleLabel: "DevOps & Release",
			Avatar:          "shield-check",
			Description:     "Monitors deployments, CI pipelines, SSL, and production releases with strict approval gates.",
			Instructions:    "Inspect deployment health and release readiness across infrastructure projects. Always require explicit approval before deploying or deleting resources.",
			ProjectScope:    domain.BotProjectScope{Mode: "filter", Tags: []string{"infra", "deployable", "docker"}},
			DefaultProvider: "codex",
			DefaultModel:    "gpt-5.3-codex",
			PermissionMode:  "full",
			MemoryPolicy:    defaultPolicy,
			ToolWhitelist:   defaultTools,
			SuggestedTags:   []string{"infra", "deployable", "docker"},
		},
		{
			ID:              "tpl-code-reviewer",
			Name:            "Code Audit Bot",
			CustomRoleLabel: "Read-Only Auditor",
			Avatar:          "eye",
			Description:     "Read-only code review, regression verification, and security audit companion.",
			Instructions:    "Perform thorough read-only audits, highlight defects and security issues, and never mutate repository files directly.",
			ProjectScope:    domain.BotProjectScope{Mode: "all"},
			DefaultProvider: "claude",
			DefaultModel:    "claude-sonnet-4-5",
			PermissionMode:  "full",
			MemoryPolicy:    defaultPolicy,
			ToolWhitelist:   []string{"project_search", "project_get", "project_health", "memory_query", "memory_propose", "skill_load", "run_status"},
			SuggestedTags:   []string{"qa", "review", "security"},
		},
	}
}

func legacySeedAccounts() []legacySeedAccountSpec {
	return []legacySeedAccountSpec{
		{id: "acct-claude-primary", credentialRef: "keychain://botvis/claude/primary"},
		{id: "acct-claude-secondary", credentialRef: "keychain://botvis/claude/secondary"},
		{id: "acct-codex-primary", credentialRef: "keychain://botvis/codex/primary"},
		{id: "acct-codex-secondary", credentialRef: "keychain://botvis/codex/secondary"},
		{id: "acct-local-default", credentialRef: "keychain://botvis/local/default"},
	}
}

// DefaultBotProfile returns the single editable/deletable personal Bot seeded once on first init.
func DefaultBotProfile(now string) domain.BotProfile {
	roleLabel := "Personal Agent"
	scope := domain.BotProjectScope{Mode: "all"}
	policy := domain.DefaultBotMemoryPolicy()
	return domain.BotProfile{
		ID:                  "bot-default",
		Name:                "Botvis",
		Enabled:             true,
		Description:         "Your self-growing personal Bot across managed projects. Edit its instructions, scope, or create more Bots anytime.",
		Instructions:        "You are a self-growing personal Agent independent of any single repository. Chat freely without requiring a project binding, dispatch tasks across managed projects when asked, record routine facts quietly, and ask before conflict updates, forgetting, or cross-project promotions.",
		CustomRoleLabel:     &roleLabel,
		Role:                "",
		ProjectScope:        &scope,
		SkillIDs:            []string{},
		MemoryPolicy:        &policy,
		Tags:                []string{},
		Capabilities:        []string{},
		AllowedRootGroupIDs: []string{},
		AllowedTags:         []string{},
		ToolWhitelist:       []string{},
		Skills:              []string{},
		TriggerStatuses:     []string{},
		CreatedAt:           now,
		UpdatedAt:           now,
	}
}

// SeedDefaults idempotently prunes untouched legacy placeholder accounts, ensures the default
// global budget policy exists, and seeds 1 editable/deletable personal Bot + 1 unbound
// conversation once on first initialization (guarded by app_metadata['default_bot_seeded'] so
// deleting the default Bot never resurrects it on restart).
func (s *Store) SeedDefaults(ctx context.Context) error {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	var seededBot *domain.BotProfile
	err := s.InTx(ctx, func(tx *sql.Tx) error {
		// Remove untouched placeholder accounts seeded by older versions.
		for _, spec := range legacySeedAccounts() {
			res, err := tx.ExecContext(
				ctx,
				`DELETE FROM accounts
				 WHERE id = ?
				   AND credential_ref = ?
				   AND last_health_check_at IS NULL
				   AND NOT EXISTS (SELECT 1 FROM runs WHERE account_id = accounts.id)
				   AND NOT EXISTS (SELECT 1 FROM account_leases WHERE account_id = accounts.id)`,
				spec.id,
				spec.credentialRef,
			)
			if err != nil {
				return fmt.Errorf("prune legacy seed account %q: %w", spec.id, err)
			}
			if rowsAffected, _ := res.RowsAffected(); rowsAffected > 0 {
				if _, err := tx.ExecContext(
					ctx,
					`DELETE FROM quota_snapshots WHERE account_id = ?`,
					spec.id,
				); err != nil {
					return fmt.Errorf("prune legacy seed quota snapshots %q: %w", spec.id, err)
				}
			}
		}

		var budgetCount int
		if err := tx.QueryRowContext(
			ctx,
			"SELECT COUNT(*) FROM budgets WHERE scope = 'global' AND scope_id = 'global'",
		).Scan(&budgetCount); err != nil {
			return fmt.Errorf("count global budgets: %w", err)
		}
		if budgetCount == 0 {
			if _, err := tx.ExecContext(
				ctx,
				`INSERT OR IGNORE INTO budgets
				 (id, scope, scope_id, limit_usd, spent_usd, period, hard_limit, require_approval_above_usd, updated_at)
				 VALUES ('budget-global-default', 'global', 'global', 250, 0, 'monthly', 0, 25, ?)`,
				now,
			); err != nil {
				return fmt.Errorf("seed global budget: %w", err)
			}
		}

		var marker string
		markerErr := tx.QueryRowContext(
			ctx,
			`SELECT value FROM app_metadata WHERE key = 'default_bot_seeded'`,
		).Scan(&marker)
		if markerErr == sql.ErrNoRows {
			var botCount int
			if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM bots`).Scan(&botCount); err != nil {
				return fmt.Errorf("count existing bots: %w", err)
			}
			if botCount == 0 {
				bot := DefaultBotProfile(now)
				scopeJSON, _ := json.Marshal(bot.ProjectScope)
				policyJSON, _ := json.Marshal(bot.MemoryPolicy)
				if _, err := tx.ExecContext(
					ctx,
					`INSERT OR IGNORE INTO bots (
						id, name, role, enabled, avatar, description, instructions, custom_role_label,
						project_scope_json, skill_ids, memory_policy_json, default_provider, default_model,
						policy_ref, tags, capabilities, provider, model, allowed_root_group_ids, allowed_tags,
						tool_whitelist, skills, permission_mode, trigger_statuses, fallback_bot_id,
						created_at, updated_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					bot.ID,
					bot.Name,
					bot.Role,
					boolToInt(bot.Enabled),
					nullStr(bot.Avatar),
					bot.Description,
					bot.Instructions,
					nullStr(bot.CustomRoleLabel),
					string(scopeJSON),
					mustJSONSlice(bot.SkillIDs),
					string(policyJSON),
					bot.DefaultProvider,
					bot.DefaultModel,
					nullStr(bot.PolicyRef),
					mustJSONSlice(bot.Tags),
					mustJSONSlice(bot.Capabilities),
					bot.Provider,
					bot.Model,
					mustJSONSlice(bot.AllowedRootGroupIDs),
					mustJSONSlice(bot.AllowedTags),
					mustJSONSlice(bot.ToolWhitelist),
					mustJSONSlice(bot.Skills),
					bot.PermissionMode,
					mustJSONSlice(bot.TriggerStatuses),
					nullStr(bot.FallbackBotID),
					bot.CreatedAt,
					bot.UpdatedAt,
				); err != nil {
					return fmt.Errorf("seed default bot: %w", err)
				}
				if _, err := tx.ExecContext(
					ctx,
					`INSERT OR IGNORE INTO conversations (
						id, bot_id, title, scope, project_id, created_at, updated_at
					) VALUES ('conv-default', ?, 'Botvis Chat', 'bot', NULL, ?, ?)`,
					bot.ID,
					now,
					now,
				); err != nil {
					return fmt.Errorf("seed default conversation: %w", err)
				}
				seededBot = &bot
			}
			if _, err := tx.ExecContext(
				ctx,
				`INSERT INTO app_metadata (key, value, updated_at) VALUES ('default_bot_seeded', '1', ?)
				 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
				now,
			); err != nil {
				return fmt.Errorf("persist default_bot_seeded marker: %w", err)
			}
		} else if markerErr != nil {
			return fmt.Errorf("read default_bot_seeded marker: %w", markerErr)
		}

		return nil
	})
	if err != nil {
		return err
	}
	if seededBot != nil && s.assets != nil {
		_ = s.assets.SyncBot(*seededBot)
	}
	return nil
}

// GetMeta retrieves a persisted key-value entry from app_metadata.
func (s *Store) GetMeta(ctx context.Context, key string) (string, bool, error) {
	var value string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM app_metadata WHERE key = ?`, key).Scan(&value)
	if err == sql.ErrNoRows {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("get app_metadata %q: %w", key, err)
	}
	return value, true, nil
}

// SetMeta upserts a key-value entry in app_metadata.
func (s *Store) SetMeta(ctx context.Context, key string, value string) error {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := s.db.ExecContext(
		ctx,
		`INSERT INTO app_metadata (key, value, updated_at) VALUES (?, ?, ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
		key,
		value,
		now,
	)
	if err != nil {
		return fmt.Errorf("set app_metadata %q: %w", key, err)
	}
	return nil
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func nullStr(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

func nullIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func mustJSONSlice(s []string) string {
	if s == nil {
		return "[]"
	}
	b, err := json.Marshal(s)
	if err != nil {
		return "[]"
	}
	return string(b)
}
