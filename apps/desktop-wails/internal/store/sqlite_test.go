package store

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

func openTestStore(t *testing.T, skipSeed bool) *Store {
	t.Helper()
	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "botvis-control-plane.db")
	artDir := filepath.Join(tmp, "artifacts")
	s, err := Open(context.Background(), Options{
		DBPath:       dbPath,
		ArtifactsDir: artDir,
		SkipSeed:     skipSeed,
	})
	if err != nil {
		t.Fatalf("Open test store failed: %v", err)
	}
	t.Cleanup(func() {
		_ = s.Close()
	})
	return s
}

func TestWALModeMigrationsAndTables(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, true)

	mode, err := s.JournalMode(ctx)
	if err != nil {
		t.Fatalf("JournalMode failed: %v", err)
	}
	if !strings.EqualFold(mode, "wal") {
		t.Fatalf("expected WAL mode, got %q", mode)
	}

	fk, err := s.ForeignKeysEnabled(ctx)
	if err != nil {
		t.Fatalf("ForeignKeysEnabled failed: %v", err)
	}
	if !fk {
		t.Fatalf("expected foreign_keys=ON")
	}

	ver, err := s.SchemaVersion(ctx)
	if err != nil || ver != currentSchemaVersion {
		t.Fatalf("unexpected schema version: %d err=%v", ver, err)
	}

	if s.DB().Stats().MaxOpenConnections != 1 {
		t.Fatalf("expected MaxOpenConns=1, got %d", s.DB().Stats().MaxOpenConnections)
	}

	// Verify all required core and gateway tables exist.
	requiredTables := []string{
		"schema_migrations",
		"project_root_groups",
		"project_candidates",
		"projects",
		"project_tags",
		"project_health",
		"bots",
		"bot_skills",
		"bot_memory_proposals",
		"conversations",
		"conversation_messages",
		"tasks",
		"task_project_links",
		"read_receipts",
		"schedules",
		"schedule_occurrences",
		"approvals",
		"audit_records",
		"bot_memories",
		"memory_topic_links",
		"memory_entity_links",
		"accounts",
		"quota_snapshots",
		"account_leases",
		"worktree_leases",
		"runs",
		"run_events",
		"handoffs",
		"budgets",
		"execution_usage_ledger",
		"execution_artifacts",
		"idempotency_keys",
		"artifacts",
		"domain_events",
		"device_sessions",
		"pairing_tokens",
		"relay_profiles",
		"secret_metadata",
		"secret_access_logs",
	}
	for _, tbl := range requiredTables {
		var name string
		err := s.DB().QueryRowContext(
			ctx,
			"SELECT name FROM sqlite_master WHERE type='table' AND name=?",
			tbl,
		).Scan(&name)
		if err != nil {
			t.Fatalf("expected table %q to exist: %v", tbl, err)
		}
	}
}

func TestSeedIdempotency(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, true)

	assertCount := func(table string, want int) {
		t.Helper()
		var got int
		if err := s.DB().QueryRowContext(ctx, "SELECT COUNT(*) FROM "+table).Scan(&got); err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		if got != want {
			t.Fatalf("table %s: got %d rows, want %d", table, got, want)
		}
	}

	assertCount("bots", 0)
	assertCount("accounts", 0)

	if err := s.SeedDefaults(ctx); err != nil {
		t.Fatalf("first SeedDefaults failed: %v", err)
	}
	// Repeat seeding must be strictly idempotent.
	if err := s.SeedDefaults(ctx); err != nil {
		t.Fatalf("second SeedDefaults failed: %v", err)
	}

	// Fresh DB seeds 1 editable/deletable personal Bot ("bot-default") and 1 initial unbound conversation ("conv-default").
	assertCount("bots", 1)
	assertCount("accounts", 0)
	assertCount("quota_snapshots", 0)
	assertCount("budgets", 1)
	assertCount("conversations", 1)

	var botID, botName, customRole, convID, convScope string
	if err := s.DB().QueryRowContext(ctx, `SELECT id, name, COALESCE(custom_role_label, '') FROM bots WHERE id = 'bot-default'`).Scan(&botID, &botName, &customRole); err != nil {
		t.Fatalf("read default bot: %v", err)
	}
	if botID != "bot-default" || botName != "Botvis" || customRole != "Personal Agent" {
		t.Fatalf("unexpected default bot: id=%q name=%q role=%q", botID, botName, customRole)
	}
	if err := s.DB().QueryRowContext(ctx, `SELECT id, scope FROM conversations WHERE id = 'conv-default' AND bot_id = 'bot-default' AND project_id IS NULL`).Scan(&convID, &convScope); err != nil {
		t.Fatalf("read default conversation: %v", err)
	}
	if convID != "conv-default" || convScope != "bot" {
		t.Fatalf("unexpected default conversation: id=%q scope=%q", convID, convScope)
	}

	// Deleting bot-default and calling SeedDefaults again (or restarting) must NOT resurrect it.
	if _, err := s.DB().ExecContext(ctx, `DELETE FROM bots WHERE id = 'bot-default'`); err != nil {
		t.Fatalf("delete default bot: %v", err)
	}
	if _, err := s.DB().ExecContext(ctx, `DELETE FROM conversations WHERE id = 'conv-default'`); err != nil {
		t.Fatalf("delete default conversation: %v", err)
	}
	if err := s.SeedDefaults(ctx); err != nil {
		t.Fatalf("third SeedDefaults after delete failed: %v", err)
	}
	assertCount("bots", 0)
	assertCount("conversations", 0)

	// Optional starter templates are available without being auto-seeded.
	if len(BotTemplates()) == 0 {
		t.Fatalf("expected optional starter BotTemplates to be non-empty")
	}

	// Untouched legacy placeholder accounts are pruned on startup while user accounts are kept.
	now := "2026-01-01T00:00:00Z"
	if _, err := s.DB().ExecContext(
		ctx,
		`INSERT INTO accounts (id, provider, display_name, credential_ref, host_id, enabled, health, max_concurrent_runs, models_json, priority, last_health_check_at, created_at, updated_at)
		 VALUES ('acct-claude-primary', 'claude', 'Claude Primary', 'keychain://botvis/claude/primary', 'local', 1, 'healthy', 3, '[]', 10, NULL, ?, ?),
		        ('acct-user-custom', 'claude', 'My Claude', 'keychain://botvis/custom/claude', 'local', 1, 'healthy', 2, '[]', 10, NULL, ?, ?)`,
		now, now, now, now,
	); err != nil {
		t.Fatalf("insert test accounts: %v", err)
	}
	if _, err := s.DB().ExecContext(
		ctx,
		`INSERT INTO quota_snapshots (id, account_id, provider, model, window, remaining, reset_at, observed_at, confidence)
		 VALUES ('qsnap-seed-acct-claude-primary', 'acct-claude-primary', 'claude', NULL, 'session', 100, NULL, ?, 'estimated')`,
		now,
	); err != nil {
		t.Fatalf("insert test quota snapshot: %v", err)
	}
	if err := s.SeedDefaults(ctx); err != nil {
		t.Fatalf("prune SeedDefaults failed: %v", err)
	}
	assertCount("accounts", 1)
	assertCount("quota_snapshots", 0)
}

func TestEventSequencingAndPubSub(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, false)
	events := s.Events()

	ch, unsub := events.Subscribe(16)
	defer unsub()

	ev1, err := events.Append(ctx, "task", "task-1", "task.created", map[string]any{"title": "first"})
	if err != nil {
		t.Fatalf("append ev1: %v", err)
	}
	ev2, err := events.Append(ctx, "project", "proj-1", "project.saved", map[string]any{"name": "botvis"})
	if err != nil {
		t.Fatalf("append ev2: %v", err)
	}
	ev3, err := events.Append(ctx, "task", "task-1", "task.status_changed", map[string]any{"status": "in_progress"})
	if err != nil {
		t.Fatalf("append ev3: %v", err)
	}

	if ev1.GlobalSeq != 1 || ev2.GlobalSeq != 2 || ev3.GlobalSeq != 3 {
		t.Fatalf("expected monotonic globalSeq 1,2,3; got %d,%d,%d", ev1.GlobalSeq, ev2.GlobalSeq, ev3.GlobalSeq)
	}
	if ev1.Sequence != 1 || ev2.Sequence != 1 || ev3.Sequence != 2 {
		t.Fatalf("unexpected aggregate sequence numbers: %d, %d, %d", ev1.Sequence, ev2.Sequence, ev3.Sequence)
	}

	// Verify pub/sub delivery order.
	for _, want := range []domain.DomainEvent{ev1, ev2, ev3} {
		select {
		case got := <-ch:
			if got.ID != want.ID || got.GlobalSeq != want.GlobalSeq {
				t.Fatalf("pubsub mismatch: got %+v, want %+v", got, want)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for event %s", want.ID)
		}
	}

	after, err := events.ListAfter(ctx, 1)
	if err != nil {
		t.Fatalf("ListAfter failed: %v", err)
	}
	if len(after) != 2 || after[0].GlobalSeq != 2 || after[1].GlobalSeq != 3 {
		t.Fatalf("unexpected ListAfter(1) result: %+v", after)
	}

	// Verify concurrent Publish + Subscribe/Unsubscribe is race-free.
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			subCh, subUnsub := events.Subscribe(4)
			defer subUnsub()
			events.Publish(domain.DomainEvent{ID: "pub", GlobalSeq: int64(100 + idx)})
			select {
			case <-subCh:
			default:
			}
		}(i)
	}
	wg.Wait()
	unsub()
	unsub() // idempotent
}

func TestIdempotencyStoreScopedReplayAndExpiry(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, true)
	idem := s.Idempotency()

	execCount := 0
	fn := func(_ context.Context) (int, any, string, string, error) {
		execCount++
		return 201, map[string]any{"count": execCount, "ok": true}, "task", "task-123", nil
	}

	// First execution on scope A.
	out1, err := idem.Do(ctx, "POST:/tasks", "req-1", "task.create", time.Hour, fn)
	if err != nil {
		t.Fatalf("first Do failed: %v", err)
	}
	if out1.Replayed || out1.StatusCode != 201 || execCount != 1 {
		t.Fatalf("unexpected first outcome: %+v execCount=%d", out1, execCount)
	}

	// Replay on same (scope, key) does not re-run fn.
	out2, err := idem.Do(ctx, "POST:/tasks", "req-1", "task.create", time.Hour, fn)
	if err != nil {
		t.Fatalf("second Do failed: %v", err)
	}
	if !out2.Replayed || out2.StatusCode != 201 || execCount != 1 {
		t.Fatalf("expected replay without executing fn: %+v execCount=%d", out2, execCount)
	}
	if string(out2.Response) != string(out1.Response) {
		t.Fatalf("replay response mismatch: %s vs %s", out2.Response, out1.Response)
	}

	// Different scope with same key executes independently.
	out3, err := idem.Do(ctx, "POST:/schedules", "req-1", "schedule.create", time.Hour, fn)
	if err != nil {
		t.Fatalf("different scope Do failed: %v", err)
	}
	if out3.Replayed || execCount != 2 {
		t.Fatalf("different scope should not replay: %+v execCount=%d", out3, execCount)
	}

	// Expired record is ignored and cleaned up.
	past := time.Now().UTC().Add(-time.Minute).Format(time.RFC3339Nano)
	if err := idem.Save(ctx, domain.IdempotencyRecord{
		Scope:      "POST:/expired",
		Key:        "req-exp",
		Operation:  "op",
		StatusCode: 200,
		Response:   []byte(`{"old":true}`),
		ExpiresAt:  &past,
	}); err != nil {
		t.Fatalf("save expired record: %v", err)
	}
	gotExp, err := idem.Get(ctx, "POST:/expired", "req-exp")
	if err != nil || gotExp != nil {
		t.Fatalf("expected expired record to return nil, got %+v err=%v", gotExp, err)
	}
	deleted, err := idem.DeleteExpired(ctx)
	if err != nil || deleted != 1 {
		t.Fatalf("expected 1 expired key deleted, got %d err=%v", deleted, err)
	}
}

func TestArtifactStoreReadWriteAndTraversalProtection(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, true)
	art := s.Artifacts()

	payload := []byte("diff --git a/main.go b/main.go\n+fmt.Println(\"hello\")\n")
	rec, err := art.Put(ctx, PutArtifactInput{
		Kind:     "diff",
		Content:  payload,
		Metadata: map[string]any{"taskId": "task-1"},
	})
	if err != nil {
		t.Fatalf("Put failed: %v", err)
	}
	wantSum := sha256.Sum256(payload)
	if rec.SHA256 != hex.EncodeToString(wantSum[:]) {
		t.Fatalf("sha256 mismatch: got %q", rec.SHA256)
	}
	if rec.RelativePath != "diff/"+rec.ID+".patch" {
		t.Fatalf("unexpected relativePath: %q", rec.RelativePath)
	}

	gotBytes, gotRec, err := art.Read(ctx, rec.ID)
	if err != nil {
		t.Fatalf("Read failed: %v", err)
	}
	if !bytes.Equal(gotBytes, payload) || gotRec.ID != rec.ID {
		t.Fatalf("read content mismatch")
	}

	list, err := art.List(ctx, "diff")
	if err != nil || len(list) != 1 {
		t.Fatalf("List failed: len=%d err=%v", len(list), err)
	}

	// Reject path traversal and unsafe IDs.
	for _, badID := range []string{"../etc/passwd", "a/b", ".hidden", "bad..id"} {
		if _, err := art.Put(ctx, PutArtifactInput{ID: badID, Kind: "log", Content: []byte("x")}); err == nil {
			t.Fatalf("expected invalid artifact ID %q to fail", badID)
		}
	}
	if _, err := art.GetRecord(ctx, ""); err == nil {
		t.Fatalf("expected empty artifact ID on GetRecord to fail")
	}
	for _, badPath := range []string{"../escape.txt", "/etc/passwd", "diff/../../secret", "."} {
		if _, err := art.SafeRelativePath(badPath); err == nil {
			t.Fatalf("expected traversal path %q to fail", badPath)
		}
	}

	// Tampered relative_path in DB must be rejected on ResolvePath/Read.
	if _, err := s.DB().ExecContext(
		ctx,
		"UPDATE artifacts SET relative_path = '../../etc/passwd' WHERE id = ?",
		rec.ID,
	); err != nil {
		t.Fatal(err)
	}
	if _, _, err := art.Read(ctx, rec.ID); err == nil {
		t.Fatalf("expected tampered relative_path read to fail")
	} else {
		var ve *domain.ValidationError
		if !errors.As(err, &ve) {
			t.Fatalf("expected ValidationError, got %T: %v", err, err)
		}
	}

	// Restore valid relative_path and verify Delete removes file & DB row.
	if _, err := s.DB().ExecContext(
		ctx,
		"UPDATE artifacts SET relative_path = ? WHERE id = ?",
		rec.RelativePath,
		rec.ID,
	); err != nil {
		t.Fatal(err)
	}
	ok, err := art.Delete(ctx, rec.ID)
	if err != nil || !ok {
		t.Fatalf("Delete failed: ok=%v err=%v", ok, err)
	}
	if _, err := os.Stat(filepath.Join(art.BaseDir(), filepath.FromSlash(rec.RelativePath))); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected artifact file to be deleted, stat err=%v", err)
	}
}

func TestV1ToV2PreUpgradeBackupAndMigration(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	stateDir := filepath.Join(dataDir, "state")
	backupsDir := filepath.Join(dataDir, "backups")
	assetsDir := filepath.Join(dataDir, "assets")
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}
	dbPath := filepath.Join(stateDir, "botvis.db")

	// Create a minimal v1 database with legacy bots & bot_memories tables.
	rawDB, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	v1DDL := `
		CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
		INSERT INTO schema_migrations (version, applied_at) VALUES (1, '2026-01-01T00:00:00Z');
		CREATE TABLE bots (
			id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
			avatar TEXT, description TEXT, policy_ref TEXT, tags TEXT NOT NULL DEFAULT '[]',
			capabilities TEXT NOT NULL DEFAULT '[]', provider TEXT, model TEXT,
			allowed_root_group_ids TEXT NOT NULL DEFAULT '[]', allowed_tags TEXT NOT NULL DEFAULT '[]',
			tool_whitelist TEXT NOT NULL DEFAULT '[]', skills TEXT NOT NULL DEFAULT '[]',
			permission_mode TEXT, trigger_statuses TEXT NOT NULL DEFAULT '[]', fallback_bot_id TEXT,
			created_at TEXT NOT NULL, updated_at TEXT NOT NULL
		);
		INSERT INTO bots (id, name, role, provider, model, created_at, updated_at)
		VALUES ('bot-legacy', 'LegacyBot', 'worker', 'claude', 'claude-sonnet-4-5', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
		CREATE TABLE bot_memories (
			id TEXT PRIMARY KEY, bot_id TEXT NOT NULL,
			scope TEXT NOT NULL CHECK (scope IN ('global', 'project', 'task', 'conversation')),
			project_id TEXT, task_id TEXT, conversation_id TEXT, source_ref TEXT NOT NULL,
			content_ref TEXT NOT NULL, content TEXT, created_by TEXT NOT NULL DEFAULT 'system',
			user_locked INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
		);
		INSERT INTO bot_memories (id, bot_id, scope, source_ref, content_ref, content, created_at, updated_at)
		VALUES ('mem-v1', 'bot-legacy', 'global', 'manual', 'memory://v1', 'Always use pnpm', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
		CREATE TABLE schedules (
			id TEXT PRIMARY KEY, name TEXT NOT NULL, prompt_template TEXT NOT NULL, cron TEXT NOT NULL,
			timezone TEXT NOT NULL DEFAULT 'UTC', enabled INTEGER NOT NULL DEFAULT 1,
			target_scope TEXT NOT NULL DEFAULT 'portfolio', target_project_ids TEXT NOT NULL DEFAULT '[]',
			bot_id TEXT NOT NULL, concurrency_policy TEXT NOT NULL DEFAULT 'skip',
			misfire_policy TEXT NOT NULL DEFAULT 'run_once', max_active_occurrences INTEGER NOT NULL DEFAULT 1,
			next_run_at TEXT, last_run_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
		);
		CREATE TABLE schedule_occurrences (
			id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL, dedupe_key TEXT NOT NULL UNIQUE,
			root_task_id TEXT NOT NULL, scheduled_at TEXT NOT NULL, started_at TEXT,
			completed_at TEXT, status TEXT NOT NULL, error TEXT
		);
		CREATE TABLE runs (
			id TEXT PRIMARY KEY, task_id TEXT NOT NULL, conversation_id TEXT, provider TEXT NOT NULL,
			account_id TEXT NOT NULL, model TEXT NOT NULL, native_session_id TEXT, worktree_id TEXT,
			status TEXT NOT NULL, continues_run_id TEXT, started_at TEXT, completed_at TEXT,
			project_id TEXT, request_id TEXT, error TEXT, error_code TEXT, estimated_cost REAL,
			tool_call_count INTEGER DEFAULT 0, changed_files_count INTEGER DEFAULT 0,
			metrics TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
		);
	`
	if _, err := rawDB.ExecContext(ctx, v1DDL); err != nil {
		rawDB.Close()
		t.Fatalf("create v1 db: %v", err)
	}
	rawDB.Close()

	st, err := Open(ctx, Options{
		DataDir:    dataDir,
		DBPath:     dbPath,
		AssetsDir:  assetsDir,
		BackupsDir: backupsDir,
	})
	if err != nil {
		t.Fatalf("Open upgraded store failed: %v", err)
	}
	defer st.Close()

	ver, err := st.SchemaVersion(ctx)
	if err != nil || ver != 2 {
		t.Fatalf("expected upgraded schema version 2, got %d err=%v", ver, err)
	}

	// Verify pre-upgrade backup snapshot was created.
	entries, err := os.ReadDir(backupsDir)
	if err != nil || len(entries) == 0 {
		t.Fatalf("expected pre-upgrade backup snapshot in %q, got entries=%v err=%v", backupsDir, entries, err)
	}
	foundSnap := false
	for _, ent := range entries {
		if ent.IsDir() && strings.HasPrefix(ent.Name(), "pre-upgrade-v1-to-v2-") {
			foundSnap = true
			break
		}
	}
	if !foundSnap {
		t.Fatalf("expected pre-upgrade-v1-to-v2-* backup dir, got %v", entries)
	}

	// Verify legacy memory migrated and 'bot' scope is now accepted.
	var legacyContent, recallMode string
	if err := st.DB().QueryRowContext(ctx, "SELECT content, recall_mode FROM bot_memories WHERE id = 'mem-v1'").Scan(&legacyContent, &recallMode); err != nil || legacyContent != "Always use pnpm" || recallMode != "auto" {
		t.Fatalf("legacy memory lost after migration: content=%q recallMode=%q err=%v", legacyContent, recallMode, err)
	}
	if _, err := st.DB().ExecContext(ctx,
		`INSERT INTO bot_memories (id, bot_id, scope, category, summary, source_ref, content_ref, content, created_by, status, created_at, updated_at)
		 VALUES ('mem-v2', 'bot-legacy', 'bot', 'preference', 'Use bun', 'chat', 'memory://v2', 'Prefer bun', 'bot_auto', 'active', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z')`,
	); err != nil {
		t.Fatalf("expected 'bot' scope insert to succeed after v1->v2 migration: %v", err)
	}
}

func TestAssetMirrorSyncAndRebuildFromAssets(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	assetsDir := filepath.Join(dataDir, "assets")
	s1, err := Open(ctx, Options{
		DataDir:   dataDir,
		DBPath:    filepath.Join(dataDir, "state", "botvis.db"),
		AssetsDir: assetsDir,
	})
	if err != nil {
		t.Fatal(err)
	}

	scope := domain.BotProjectScope{Mode: "filter", Tags: []string{"web"}}
	policy := domain.DefaultBotMemoryPolicy()
	if err := s1.Assets().SyncBot(domain.BotProfile{
		ID:           "bot-alpha",
		Name:         "Alpha",
		Enabled:      true,
		Instructions: "Maintain web repos",
		ProjectScope: &scope,
		MemoryPolicy: &policy,
	}); err != nil {
		t.Fatalf("SyncBot: %v", err)
	}
	if err := s1.Assets().SyncMemory(domain.BotMemoryEntry{
		ID:              "mem-1",
		BotID:           "bot-alpha",
		Scope:           "bot",
		Category:        "preference",
		RecallMode:      "on_demand",
		Topics:          []string{"网站/前端"},
		LinkedEntityIDs: []string{"entity-js"},
		Summary:         "Use pnpm",
		SourceRef:       "chat",
		ContentRef:      "memory://mem-1",
		Content:         "Always use pnpm across web projects.",
		Status:          "active",
		CreatedAt:       "2026-01-01T00:00:00Z",
		UpdatedAt:       "2026-01-01T00:00:00Z",
	}); err != nil {
		t.Fatalf("SyncMemory: %v", err)
	}
	detail, err := os.ReadFile(filepath.Join(assetsDir, "memories", "bot-alpha", "bot", "mem-1.md"))
	if err != nil || !strings.Contains(string(detail), `topics: ["网站/前端"]`) || !strings.Contains(string(detail), `linkedEntityIds: ["entity-js"]`) {
		t.Fatalf("missing Markdown links: %s err=%v", detail, err)
	}
	if err := s1.Assets().SyncSkill(domain.BotSkill{
		ID:          "skill-1",
		BotID:       "bot-alpha",
		Name:        "Site Health Check",
		Description: "Check SSL and HTTP 200",
		Version:     "1.0.0",
		Triggers:    []string{"ssl", "health"},
		ContentRef:  "skill://skill-1",
		Content:     "1. Check TLS expiry\n2. Verify HTTP 200",
		Enabled:     true,
		CreatedAt:   "2026-01-01T00:00:00Z",
		UpdatedAt:   "2026-01-01T00:00:00Z",
	}); err != nil {
		t.Fatalf("SyncSkill: %v", err)
	}
	s1.Close()

	// Open a brand new SQLite DB pointing at the same external assetsDir and rebuild!
	s2, err := Open(ctx, Options{
		DataDir:   dataDir,
		DBPath:    filepath.Join(t.TempDir(), "rebuilt.db"),
		AssetsDir: assetsDir,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()

	rep, err := s2.RebuildFromAssets(ctx)
	if err != nil {
		t.Fatalf("RebuildFromAssets failed: %v", err)
	}
	// Both the mirrored default bot (bot-default) and custom bot (bot-alpha) are rebuilt from assets.
	if rep.Bots != 2 || rep.Memories != 1 || rep.Skills != 1 {
		t.Fatalf("unexpected rebuild counts: %+v", rep)
	}
	rebuilt, err := ScanBotMemory(s2.DB().QueryRowContext(ctx, SelectBotMemories+" WHERE id = 'mem-1'"))
	if err != nil || rebuilt.RecallMode != "on_demand" || len(rebuilt.Topics) != 1 || rebuilt.Topics[0] != "网站/前端" || len(rebuilt.LinkedEntityIDs) != 1 || rebuilt.LinkedEntityIDs[0] != "entity-js" {
		t.Fatalf("rebuilt memory lost recall settings: %+v err=%v", rebuilt, err)
	}

	var name string
	if err := s2.DB().QueryRowContext(ctx, "SELECT name FROM bots WHERE id = 'bot-alpha'").Scan(&name); err != nil || name != "Alpha" {
		t.Fatalf("rebuilt bot missing: name=%q err=%v", name, err)
	}
	var skillName string
	if err := s2.DB().QueryRowContext(ctx, "SELECT name FROM bot_skills WHERE id = 'skill-1'").Scan(&skillName); err != nil || skillName != "Site Health Check" {
		t.Fatalf("rebuilt skill missing: name=%q err=%v", skillName, err)
	}
}

func TestDefaultBotDeleteDoesNotResurrectAcrossRestart(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	dbPath := filepath.Join(dataDir, "state", "botvis.db")
	assetsDir := filepath.Join(dataDir, "assets")

	// 1. First startup seeds 1 editable default Bot + 1 unbound conversation + asset mirror file.
	s1, err := Open(ctx, Options{
		DataDir:   dataDir,
		DBPath:    dbPath,
		AssetsDir: assetsDir,
	})
	if err != nil {
		t.Fatalf("first Open: %v", err)
	}
	var count int
	if err := s1.DB().QueryRowContext(ctx, `SELECT COUNT(*) FROM bots WHERE id = 'bot-default'`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("expected 1 default bot on first open, got %d err=%v", count, err)
	}
	if _, err := os.Stat(filepath.Join(assetsDir, "bots", "bot-default.json")); err != nil {
		t.Fatalf("expected mirrored assets/bots/bot-default.json: %v", err)
	}

	// 2. User deletes bot-default and closes the app.
	if _, err := s1.DB().ExecContext(ctx, `DELETE FROM bots WHERE id = 'bot-default'`); err != nil {
		t.Fatalf("delete bot-default: %v", err)
	}
	_ = s1.Assets().DeleteBot("bot-default")
	if err := s1.Close(); err != nil {
		t.Fatalf("close s1: %v", err)
	}

	// 3. Second startup (full reopen) must NOT resurrect bot-default.
	s2, err := Open(ctx, Options{
		DataDir:   dataDir,
		DBPath:    dbPath,
		AssetsDir: assetsDir,
	})
	if err != nil {
		t.Fatalf("second Open: %v", err)
	}
	defer s2.Close()

	if err := s2.DB().QueryRowContext(ctx, `SELECT COUNT(*) FROM bots`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("expected 0 bots after restart (no resurrection), got %d err=%v", count, err)
	}
}

func TestFreshDBIncrementalAutoVacuumAndPreUpgradeRotation(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, true)
	var autoVacuum int
	if err := s.DB().QueryRowContext(ctx, "PRAGMA auto_vacuum;").Scan(&autoVacuum); err != nil {
		t.Fatalf("read auto_vacuum: %v", err)
	}
	if autoVacuum != 2 {
		t.Fatalf("expected fresh DB auto_vacuum=2 (INCREMENTAL), got %d", autoVacuum)
	}

	backupsDir := t.TempDir()
	stale := []string{
		"pre-upgrade-v0-to-v1-20260101T000000Z",
		"pre-upgrade-v0-to-v1-20260102T000000Z",
		"pre-upgrade-v0-to-v1-20260103T000000Z",
	}
	for i, name := range stale {
		dir := filepath.Join(backupsDir, name)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatalf("mkdir %s: %v", dir, err)
		}
		ts := time.Date(2026, 1, i+1, 0, 0, 0, 0, time.UTC)
		_ = os.Chtimes(dir, ts, ts)
	}
	if err := createPreUpgradeBackup(s.DBPath(), "", backupsDir, "v1", "v2"); err != nil {
		t.Fatalf("createPreUpgradeBackup: %v", err)
	}
	entries, err := os.ReadDir(backupsDir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	var kept []string
	for _, entry := range entries {
		if entry.IsDir() && strings.HasPrefix(entry.Name(), "pre-upgrade-") {
			kept = append(kept, entry.Name())
		}
	}
	if len(kept) != 3 {
		t.Fatalf("expected 3 newest pre-upgrade backups, got %d: %v", len(kept), kept)
	}
	for _, name := range kept {
		if name == stale[0] {
			t.Fatalf("expected oldest backup %q to be rotated out, kept=%v", stale[0], kept)
		}
	}
}

func TestArtifactStorePruneAndAutoEvict(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "botvis-control-plane.db")
	artDir := filepath.Join(tmp, "artifacts")
	s, err := Open(ctx, Options{
		DBPath:                dbPath,
		ArtifactsDir:          artDir,
		SkipSeed:              true,
		MaxArtifactBytes:      500,
		MaxTotalArtifactBytes: 400,
	})
	if err != nil {
		t.Fatalf("Open test store failed: %v", err)
	}
	defer s.Close()

	art := s.Artifacts()
	logo, err := art.Put(ctx, PutArtifactInput{ID: "logo_keep", Kind: "logo_thumbnail", Content: bytes.Repeat([]byte{1}, 100)})
	if err != nil {
		t.Fatalf("put logo: %v", err)
	}
	oldLog, err := art.Put(ctx, PutArtifactInput{ID: "log_1_old", Kind: "log", Content: bytes.Repeat([]byte{2}, 150)})
	if err != nil {
		t.Fatalf("put old log: %v", err)
	}
	newLog, err := art.Put(ctx, PutArtifactInput{ID: "log_2_new", Kind: "log", Content: bytes.Repeat([]byte{3}, 120)})
	if err != nil {
		t.Fatalf("put new log: %v", err)
	}

	// Inserting 150 bytes exceeds 400 byte cap and auto-evicts oldest non-logo artifact.
	if _, err := art.Put(ctx, PutArtifactInput{ID: "log_3_incoming", Kind: "log", Content: bytes.Repeat([]byte{4}, 150)}); err != nil {
		t.Fatalf("expected Put to auto-evict old artifact, got err: %v", err)
	}
	if rec, _ := art.GetRecord(ctx, logo.ID); rec == nil {
		t.Fatalf("expected logo_thumbnail to be preserved during auto-evict")
	}
	if rec, _ := art.GetRecord(ctx, oldLog.ID); rec != nil {
		t.Fatalf("expected oldest log artifact to be auto-evicted")
	}
	if rec, _ := art.GetRecord(ctx, newLog.ID); rec == nil {
		t.Fatalf("expected newer log artifact to remain")
	}

	// Backdate remaining log artifact >30 days and prune; logo_thumbnail stays.
	staleISO := time.Now().UTC().Add(-40 * 24 * time.Hour).Format(time.RFC3339Nano)
	if _, err := s.DB().ExecContext(ctx, "UPDATE artifacts SET created_at = ? WHERE id IN (?, ?)", staleISO, logo.ID, newLog.ID); err != nil {
		t.Fatalf("backdate artifacts: %v", err)
	}
	deleted, reclaimed, err := art.Prune(ctx, 30*24*time.Hour, 1000)
	if err != nil {
		t.Fatalf("Prune failed: %v", err)
	}
	if deleted != 1 || reclaimed != 120 {
		t.Fatalf("unexpected Prune result: deleted=%d reclaimed=%d", deleted, reclaimed)
	}
	if rec, _ := art.GetRecord(ctx, logo.ID); rec == nil {
		t.Fatalf("expected logo_thumbnail to survive age-based prune")
	}
}
