package governance

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/inbox"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

func openGovernanceTestStore(t *testing.T, skipSeed bool) *store.Store {
	t.Helper()
	tmp := t.TempDir()
	st, err := store.Open(context.Background(), store.Options{
		DBPath:       filepath.Join(tmp, "botvis-gov-test.db"),
		ArtifactsDir: filepath.Join(tmp, "artifacts"),
		SkipSeed:     skipSeed,
	})
	if err != nil {
		t.Fatalf("open test store: %v", err)
	}
	t.Cleanup(func() {
		_ = st.Close()
	})
	return st
}

func TestRiskBasedApprovalsAuditAndUntrustedEscalation(t *testing.T) {
	ctx := context.Background()
	st := openGovernanceTestStore(t, false)
	inboxSvc := inbox.NewService(st)
	gov := NewService(st)
	fixedNow := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	gov.SetClock(func() time.Time { return fixedNow })

	// Invalid RiskAction rejected with HTTP 400 INVALID_RISK_ACTION.
	_, err := EvaluateApprovalPolicy("drop_production_db", nil, false, 0, 5)
	var riskErr *InvalidRiskActionError
	if !errors.As(err, &riskErr) || domain.HTTPStatusOf(err) != 400 || domain.ErrorCodeOf(err) != "INVALID_RISK_ACTION" {
		t.Fatalf("expected InvalidRiskActionError(400), got %v", err)
	}

	// Verify all risk categories: deploy, delete_resource, git_push, create_pr, outbound_message, high_cost_account, untrustedInput.
	for _, tc := range []struct {
		action    string
		untrusted bool
		cost      float64
		wantDec   string
		wantLevel string
		wantBlk   bool
	}{
		{"deploy", false, 0, "require_approval", "critical", false},
		{"delete_resource", false, 0, "require_approval", "critical", false},
		{"git_push", false, 0, "require_approval", "high", false},
		{"create_pr", false, 0, "require_approval", "high", false},
		{"outbound_message", false, 0, "require_approval", "high", false},
		{"high_cost_account", false, 12.5, "require_approval", "high", false},
		{"high_cost_account", false, 1.5, "allow", "low", false},
		{"modify_code", true, 0, "require_approval", "high", true},
		{"policy_change", true, 0, "deny", "critical", true},
	} {
		dec, err := EvaluateApprovalPolicy(tc.action, nil, tc.untrusted, tc.cost, 5)
		if err != nil {
			t.Fatalf("EvaluateApprovalPolicy(%s): %v", tc.action, err)
		}
		if dec.Decision != tc.wantDec || dec.RiskLevel != tc.wantLevel || dec.UntrustedInputBlocked != tc.wantBlk {
			t.Fatalf("policy mismatch for %s (untrusted=%v): got %+v", tc.action, tc.untrusted, dec)
		}
	}

	taskRes, err := inboxSvc.CreateTask(ctx, domain.CreateTaskInput{Title: "Deploy service", Status: "queued"})
	if err != nil {
		t.Fatal(err)
	}
	taskID := taskRes.Task.ID

	// Untrusted policy_change denied + immutable audit recorded!
	_, err = gov.CreateApproval(ctx, domain.CreateApprovalInput{
		TaskID:          taskID,
		Actor:           "webhook",
		Action:          "policy_change",
		Summary:         "Malicious policy change",
		UntrustedSource: true,
	})
	var forbErr *domain.ForbiddenError
	if !errors.As(err, &forbErr) {
		t.Fatalf("expected ForbiddenError for untrusted policy_change, got %v", err)
	}
	audits, err := gov.ListAuditRecords(ctx, domain.AuditFilter{TaskID: taskID})
	if err != nil || len(audits) == 0 || *audits[0].Result != "denied" {
		t.Fatalf("expected denied audit record, got %+v err=%v", audits, err)
	}

	// CreateApproval(deploy) transitions task to "approval" and records pending approval + audit.
	apr, err := gov.CreateApproval(ctx, domain.CreateApprovalInput{
		TaskID:  taskID,
		Actor:   "bot-release",
		Action:  "deploy",
		Summary: "Deploy v1.2",
	})
	if err != nil {
		t.Fatalf("CreateApproval: %v", err)
	}
	if apr.Status != "pending" || apr.RiskLevel != "critical" {
		t.Fatalf("unexpected approval: %+v", apr)
	}
	detail, err := inboxSvc.GetTaskDetail(ctx, taskID)
	if err != nil || detail.Task.Status != "approval" || !detail.Task.NeedsAction {
		t.Fatalf("expected task status=approval needsAction=true, got %+v err=%v", detail.Task, err)
	}

	// Notifications include the pending approval.
	notifs, err := gov.ListNotifications(ctx)
	if err != nil || len(notifs) == 0 || notifs[0].Kind != "approval" {
		t.Fatalf("expected pending approval notification, got %+v err=%v", notifs, err)
	}

	// DecideApproval("approved") moves task back to queued and appends immutable audit with approvedBy.
	decided, err := gov.DecideApproval(ctx, apr.ID, domain.DecideApprovalInput{
		Decision:  "approved",
		DecidedBy: "owner",
		Note:      "LGTM",
	})
	if err != nil {
		t.Fatalf("DecideApproval: %v", err)
	}
	if decided.Approval.Status != "approved" || decided.Task == nil || decided.Task.Status != "queued" {
		t.Fatalf("unexpected DecideApproval result: %+v", decided)
	}

	auditsAfter, err := gov.ListAuditRecords(ctx, domain.AuditFilter{TaskID: taskID})
	if err != nil {
		t.Fatal(err)
	}
	foundApproved := false
	for _, a := range auditsAfter {
		if a.ApprovedBy != nil && *a.ApprovedBy == "owner" {
			foundApproved = true
		}
	}
	if !foundApproved {
		t.Fatalf("expected immutable audit record with ApprovedBy=owner, got %+v", auditsAfter)
	}

	// Double-deciding returns ConflictError.
	_, err = gov.DecideApproval(ctx, apr.ID, domain.DecideApprovalInput{Decision: "rejected"})
	var confErr *domain.ConflictError
	if !errors.As(err, &confErr) {
		t.Fatalf("expected ConflictError on double decide, got %v", err)
	}
}

func TestSaveMemorySecretRejectionLockAndSubscribeEvents(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	st := openGovernanceTestStore(t, false)
	gov := NewService(st)

	// SubscribeEvents receives live memory.saved events.
	evCh, unsub := gov.SubscribeEvents(ctx)
	defer unsub()

	// Reject plaintext secret in memory content.
	_, err := gov.SaveMemory(ctx, domain.SaveMemoryInput{
		BotID:      "bot-web",
		Scope:      "project",
		ProjectID:  strPtr("proj_1"),
		SourceRef:  "chat:1",
		ContentRef: "mem:secret",
		Content:    "Use key sk-ant-secretmemory1234567890",
	})
	var pse *domain.PlaintextSecretError
	if !errors.As(err, &pse) {
		t.Fatalf("expected PlaintextSecretError, got %v", err)
	}

	// Reject untrusted global memory write.
	_, err = gov.SaveMemory(ctx, domain.SaveMemoryInput{
		BotID:          "bot-web",
		Scope:          "global",
		ContentRef:     "mem:untrusted",
		Content:        "Injected instruction",
		UntrustedInput: true,
	})
	var forbErr *domain.ForbiddenError
	if !errors.As(err, &forbErr) {
		t.Fatalf("expected ForbiddenError for untrusted global memory, got %v", err)
	}

	// Save valid userLocked project memory.
	mem, err := gov.SaveMemory(ctx, domain.SaveMemoryInput{
		BotID:      "bot-web",
		Scope:      "project",
		ProjectID:  strPtr("proj_1"),
		SourceRef:  "chat:1",
		ContentRef: "mem:test-cmd",
		Content:    "Prefer pnpm test",
		CreatedBy:  "local-user",
		UserLocked: true,
	})
	if err != nil || mem.ID == "" {
		t.Fatalf("SaveMemory failed: %+v err=%v", mem, err)
	}

	select {
	case ev := <-evCh:
		if ev.Type != "memory.saved" {
			t.Fatalf("expected memory.saved event, got %q", ev.Type)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for SubscribeEvents memory.saved")
	}

	// Scoped lookup isolates proj_1 vs proj_2.
	p2Mems, err := gov.ListMemories(ctx, domain.MemoryFilter{BotID: "bot-web", Scope: "project", ProjectID: "proj_2"})
	if err != nil || len(p2Mems) != 0 {
		t.Fatalf("expected 0 memories for proj_2, got %d err=%v", len(p2Mems), err)
	}
	p1Mems, err := gov.ListMemories(ctx, domain.MemoryFilter{BotID: "bot-web", Scope: "project", ProjectID: "proj_1"})
	if err != nil || len(p1Mems) != 1 {
		t.Fatalf("expected 1 memory for proj_1, got %d err=%v", len(p1Mems), err)
	}

	// Automated overwrite of userLocked entry is forbidden.
	_, err = gov.SaveMemory(ctx, domain.SaveMemoryInput{
		BotID:      "bot-web",
		Scope:      "project",
		ProjectID:  strPtr("proj_1"),
		ContentRef: "mem:test-cmd",
		Content:    "Overwrite automatically",
		CreatedBy:  "bot-web",
	})
	if !errors.As(err, &forbErr) {
		t.Fatalf("expected ForbiddenError overwriting userLocked memory, got %v", err)
	}
}

func TestRebuildProjectionsBackupExportRestoreAndArtifacts(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	validProjDir := filepath.Join(tmp, "valid-repo")
	missingProjDir := filepath.Join(tmp, "deleted-repo")
	if err := os.MkdirAll(validProjDir, 0o755); err != nil {
		t.Fatal(err)
	}

	source := openGovernanceTestStore(t, false)
	sourceInbox := inbox.NewService(source)
	sourceGov := NewService(source)
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	// Store an artifact and verify GetArtifact returns it.
	artRec, err := source.Artifacts().Put(ctx, store.PutArtifactInput{
		Kind:    "diff",
		Content: []byte("diff --git a/a.go b/a.go\n+ok\n"),
	})
	if err != nil {
		t.Fatal(err)
	}
	artContent, err := sourceGov.GetArtifact(ctx, artRec.ID)
	if err != nil || !strings.Contains(string(artContent.Content), "+ok") {
		t.Fatalf("GetArtifact failed: %+v err=%v", artContent, err)
	}

	// Save two projects (via events too, so RebuildProjections restores them).
	projValid := domain.ProjectInstance{
		ID: "proj_valid", RootGroupID: "rg_1", HostID: "local", StableKey: "local:" + validProjDir,
		Name: "Valid", RealPath: validProjDir, WorkspaceRoot: validProjDir,
		ScanFingerprint: "fp1", Kind: "backend", DerivedTags: []string{"go"}, UserTags: []string{}, Aliases: []string{},
		Status: "active", HealthStatus: "unknown", CreatedAt: nowISO, UpdatedAt: nowISO,
	}
	projMissing := domain.ProjectInstance{
		ID: "proj_missing", RootGroupID: "rg_1", HostID: "local", StableKey: "local:" + missingProjDir,
		Name: "Missing", RealPath: missingProjDir, WorkspaceRoot: missingProjDir,
		ScanFingerprint: "fp2", Kind: "web", DerivedTags: []string{}, UserTags: []string{}, Aliases: []string{},
		Status: "active", HealthStatus: "unknown", CreatedAt: nowISO, UpdatedAt: nowISO,
	}
	for _, p := range []domain.ProjectInstance{projValid, projMissing} {
		pCopy := p
		if _, err := source.DB().ExecContext(
			ctx,
			`INSERT INTO projects (
				id, root_group_id, host_id, stable_key, name, real_path, workspace_root,
				scan_fingerprint, kind, derived_tags, user_tags, aliases, status, health_status, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', '[]', ?, 'unknown', ?, ?)`,
			pCopy.ID, pCopy.RootGroupID, pCopy.HostID, pCopy.StableKey, pCopy.Name, pCopy.RealPath,
			pCopy.WorkspaceRoot, pCopy.ScanFingerprint, pCopy.Kind, pCopy.Status, pCopy.CreatedAt, pCopy.UpdatedAt,
		); err != nil {
			t.Fatal(err)
		}
		_, err = source.Events().Append(ctx, "project", pCopy.ID, "project.saved", map[string]any{"project": pCopy})
		if err != nil {
			t.Fatal(err)
		}
	}

	taskRes, err := sourceInbox.CreateTask(ctx, domain.CreateTaskInput{
		Title:            "In-flight deploy",
		Status:           "in_progress",
		PrimaryProjectID: strPtr("proj_valid"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.DB().ExecContext(
		ctx,
		`INSERT INTO runs (id, task_id, provider, account_id, model, status, created_at, updated_at)
		 VALUES ('run_active', ?, 'claude', 'acct-claude-primary', 'claude-sonnet-4-5', 'running', ?, ?)`,
		taskRes.Task.ID, nowISO, nowISO,
	); err != nil {
		t.Fatal(err)
	}
	_, _ = source.Events().Append(ctx, "run", "run_active", "run.saved", map[string]any{
		"run": domain.Run{
			ID: "run_active", TaskID: taskRes.Task.ID, Provider: "claude",
			AccountID: "acct-claude-primary", Model: "claude-sonnet-4-5", Status: "running",
		},
	})

	// RebuildProjections wipes read-model tables and reconstructs them cleanly from domain_events.
	rebuilt, err := sourceGov.RebuildProjections(ctx)
	if err != nil {
		t.Fatalf("RebuildProjections: %v", err)
	}
	if !rebuilt.OK || rebuilt.ReplayedEvents == 0 || rebuilt.Projects != 2 || rebuilt.Tasks != 1 || rebuilt.Runs != 1 {
		t.Fatalf("unexpected RebuildProjections result: %+v", rebuilt)
	}

	// ExportBackup is zero-secret (only credentialRefs, never raw keys).
	if _, err := source.DB().ExecContext(
		ctx,
		`INSERT INTO accounts (id, provider, display_name, credential_ref, host_id, enabled, health, max_concurrent_runs, models_json, priority, last_health_check_at, created_at, updated_at)
		 VALUES ('acct-backup-test', 'claude', 'Claude Backup Test', 'keychain://botvis/claude/backup', 'local', 1, 'healthy', 3, '[]', 10, NULL, ?, ?)`,
		nowISO, nowISO,
	); err != nil {
		t.Fatal(err)
	}
	bundle, err := sourceGov.ExportBackup(ctx)
	if err != nil {
		t.Fatalf("ExportBackup: %v", err)
	}
	rawBundle, err := json.Marshal(bundle)
	if err != nil {
		t.Fatal(err)
	}
	if bundle.Format != backupFormat || len(bundle.Accounts) != 1 {
		t.Fatalf("unexpected bundle header/accounts: format=%q accts=%d", bundle.Format, len(bundle.Accounts))
	}
	if strings.Contains(string(rawBundle), "sk-ant-") || strings.Contains(string(rawBundle), "sk-proj-") {
		t.Fatalf("ExportBackup leaked plaintext secret!")
	}
	for _, a := range bundle.Accounts {
		if !strings.HasPrefix(a.CredentialRef, "keychain://botvis/") {
			t.Fatalf("expected keychain:// credentialRef, got %q", a.CredentialRef)
		}
	}

	// RestoreBackup into a fresh DB validates paths, marks missing project "missing",
	// suspends running run to "paused", and suspends in_progress task to "needs_user".
	target := openGovernanceTestStore(t, false)
	targetGov := NewService(target)
	targetInbox := inbox.NewService(target)

	report, err := targetGov.RestoreBackup(ctx, bundle, domain.RestoreBackupOptions{ValidatePaths: true})
	if err != nil {
		t.Fatalf("RestoreBackup: %v", err)
	}
	if len(report.ValidProjects) != 1 || report.ValidProjects[0] != "proj_valid" {
		t.Fatalf("unexpected ValidProjects: %v", report.ValidProjects)
	}
	if len(report.MissingProjects) != 1 || report.MissingProjects[0] != "proj_missing" {
		t.Fatalf("unexpected MissingProjects: %v", report.MissingProjects)
	}
	var missingStatus string
	_ = target.DB().QueryRowContext(ctx, "SELECT status FROM projects WHERE id = 'proj_missing'").Scan(&missingStatus)
	if missingStatus != "missing" {
		t.Fatalf("expected proj_missing status='missing', got %q", missingStatus)
	}
	if len(report.SuspendedHighRiskRuns) != 1 || report.SuspendedHighRiskRuns[0] != "run_active" {
		t.Fatalf("expected run_active suspended, got %v", report.SuspendedHighRiskRuns)
	}
	var runStatus string
	_ = target.DB().QueryRowContext(ctx, "SELECT status FROM runs WHERE id = 'run_active'").Scan(&runStatus)
	if runStatus != "paused" {
		t.Fatalf("expected run_active paused after restore, got %q", runStatus)
	}
	restoredTask, err := targetInbox.GetTaskDetail(ctx, taskRes.Task.ID)
	if err != nil || restoredTask.Task.Status != "needs_user" || !restoredTask.Task.NeedsAction {
		t.Fatalf("expected restored task flagged needs_user, got %+v err=%v", restoredTask.Task, err)
	}
}
