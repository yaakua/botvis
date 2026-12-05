package execution

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

func openExecutionTestStore(t *testing.T, skipSeed bool) *store.Store {
	t.Helper()
	tmp := t.TempDir()
	st, err := store.Open(context.Background(), store.Options{
		DBPath:       filepath.Join(tmp, "botvis-exec-test.db"),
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

func insertTestTask(t *testing.T, st *store.Store, taskID, title, projectID string) {
	t.Helper()
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	var pp any
	if projectID != "" {
		pp = projectID
	}
	if _, err := st.DB().ExecContext(
		context.Background(),
		`INSERT INTO tasks (
			id, title, description, scope, primary_project_id, source, status, needs_action, priority, metadata, created_at, updated_at
		) VALUES (?, ?, '', 'project', ?, 'manual', 'queued', 0, 'normal', '{}', ?, ?)`,
		taskID, title, pp, nowISO, nowISO,
	); err != nil {
		t.Fatalf("insert test task: %v", err)
	}
}

func TestKeychainValidatorAndSecretRedactor(t *testing.T) {
	ctx := context.Background()
	v := NewKeychainValidator()
	red := NewSecretRedactor()
	kc := NewKeychainStore("mock", nil)

	validRefs := []string{
		"keychain://botvis/claude/primary",
		"env://OPENAI_API_KEY",
		"vault://secret/data/codex",
		"op://Engineering/Botvis/token",
	}
	for _, ref := range validRefs {
		if err := v.ValidateCredentialRef(ref); err != nil {
			t.Fatalf("expected valid credentialRef %q, got %v", ref, err)
		}
	}

	badRefs := []string{
		"",
		"sk-ant-api03-supersecretkeyvalue1234567",
		"sk-proj-abcdefghijklmnopqrstuvwxyz",
		"ghp_1234567890abcdefghijklmnop",
		"Bearer my_secret_token_99999",
		"-----BEGIN RSA PRIVATE KEY-----\nMIIE...\n-----END RSA PRIVATE KEY-----",
		"plain-raw-token-without-scheme",
	}
	for _, bad := range badRefs {
		err := v.ValidateCredentialRef(bad)
		var pse *domain.PlaintextSecretError
		if !errors.As(err, &pse) {
			t.Fatalf("expected PlaintextSecretError for %q, got %v", bad, err)
		}
	}

	secret := "sk-ant-api03-verysecretvalue123456"
	ref := "keychain://botvis/claude-primary"
	if err := kc.SetSecret(ctx, ref, secret); err != nil {
		t.Fatal(err)
	}
	if got, ok, err := kc.GetSecret(ctx, ref); err != nil || !ok || got != secret {
		t.Fatalf("GetSecret mismatch: ok=%v err=%v", ok, err)
	}

	rawStr := "Auth: Bearer tok_supersecret999 and ghp_1234567890abcdefghijklmnop and " + secret
	redStr, labels := red.RedactString(rawStr, secret)
	if strings.Contains(redStr, secret) || strings.Contains(redStr, "tok_supersecret999") || strings.Contains(redStr, "ghp_") {
		t.Fatalf("secret leaked in RedactString: %q", redStr)
	}
	if len(labels) < 3 {
		t.Fatalf("expected >= 3 redaction labels, got %v", labels)
	}

	redMap, _ := red.RedactMap(map[string]any{
		"credentialRef": ref,
		"apiKey":        "sk-proj-rawsecretkey1234567890",
		"nested":        map[string]any{"note": "token=" + secret},
	})
	if redMap["credentialRef"] != ref || redMap["apiKey"] != "[REDACTED]" {
		t.Fatalf("unexpected RedactMap output: %+v", redMap)
	}
	nested := redMap["nested"].(map[string]any)
	if strings.Contains(nested["note"].(string), secret) {
		t.Fatalf("secret leaked in nested map: %v", nested["note"])
	}

	// Verify 19-field HandoffContext redaction & JSON serialization.
	hc, _ := red.RedactHandoffContext(domain.HandoffContext{
		SchemaVersion:      1,
		ConversationID:     "conv_1",
		TaskID:             "task_1",
		SourceRunID:        "run_1",
		Goal:               "Use " + secret,
		AcceptanceCriteria: []string{"no ghp_1234567890abcdefghijklmnop"},
		UserConstraints:    []string{},
		Decisions:          []string{},
		ProjectID:          "proj_1",
		RecentSummary:      "Bearer tok_supersecret999",
		OpenQuestions:      []string{},
		NextActions:        []string{},
		PermissionMode:     "workspace_write",
		RiskFlags:          []string{},
	}, secret)
	rawHC, _ := json.Marshal(hc)
	if strings.Contains(string(rawHC), secret) || strings.Contains(string(rawHC), "tok_supersecret999") {
		t.Fatalf("secret leaked in HandoffContext JSON: %s", string(rawHC))
	}
	if len(hc.ExcludedSecrets) < 2 {
		t.Fatalf("expected ExcludedSecrets populated, got %v", hc.ExcludedSecrets)
	}
}

func TestAccountBrokerLeasesBudgetsHealthAndFailover(t *testing.T) {
	ctx := context.Background()
	st := openExecutionTestStore(t, true)
	clock := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	svc := NewService(st, WithKeychainMode("mock"), WithClock(func() time.Time { return clock }), WithDefaultLeaseTTL(time.Minute))

	// Plaintext credential rejected.
	if _, err := svc.RegisterAccount(ctx, domain.RegisterAccountInput{
		Provider:      "claude",
		DisplayName:   "Bad",
		CredentialRef: "sk-ant-plaintext1234567890",
	}); err == nil {
		t.Fatalf("expected plaintext credential rejection")
	}

	primary, err := svc.RegisterAccount(ctx, domain.RegisterAccountInput{
		ID:                "acct_claude_1",
		Provider:          "claude",
		DisplayName:       "Claude Primary",
		CredentialRef:     "keychain://botvis/claude-1",
		MaxConcurrentRuns: 1,
		Priority:          10,
	})
	if err != nil {
		t.Fatal(err)
	}
	backup, err := svc.RegisterAccount(ctx, domain.RegisterAccountInput{
		ID:                "acct_codex_1",
		Provider:          "codex",
		DisplayName:       "Codex Backup",
		CredentialRef:     "env://BOTVIS_TEST_CODEX_KEY",
		MaxConcurrentRuns: 2,
		Priority:          5,
	})
	if err != nil {
		t.Fatal(err)
	}

	lease1, err := svc.ReserveAccountLease(ctx, "run_1", domain.ReserveLeaseInput{
		AccountID: primary.ID,
		TTLMs:     10_000,
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.ReserveAccountLease(ctx, "run_2", domain.ReserveLeaseInput{AccountID: primary.ID})
	var concErr *domain.AccountConcurrencyError
	if !errors.As(err, &concErr) {
		t.Fatalf("expected AccountConcurrencyError, got %v", err)
	}

	// Advance clock past TTL -> cleanup releases lease1.
	clock = clock.Add(15 * time.Second)
	cleaned, err := svc.Accounts().CleanupExpiredLeases(ctx)
	if err != nil || cleaned != 1 {
		t.Fatalf("expected 1 expired lease cleaned, got %d err=%v", cleaned, err)
	}
	lease2, err := svc.ReserveAccountLease(ctx, "run_2", domain.ReserveLeaseInput{AccountID: primary.ID})
	if err != nil || lease2.ID == lease1.ID {
		t.Fatalf("expected new lease2, got %+v err=%v", lease2, err)
	}
	if _, err := svc.ReleaseAccountLease(ctx, lease2.ID); err != nil {
		t.Fatal(err)
	}

	// Soft approval threshold + hard budget limit.
	reqAbove := 1.0
	if _, err := svc.Accounts().SetBudgetPolicy(ctx, domain.BudgetPolicy{
		Scope:                   "project",
		ScopeID:                 "proj_1",
		LimitUSD:                2.0,
		HardLimit:               true,
		RequireApprovalAboveUSD: &reqAbove,
	}); err != nil {
		t.Fatal(err)
	}

	warnSel, err := svc.Accounts().SelectAndReserveAccount(ctx, AccountSelectionCriteria{
		RunID:            "run_warn",
		Provider:         "claude",
		ProjectID:        "proj_1",
		EstimatedCostUSD: 1.2,
	})
	if err != nil || !warnSel.RequiresApproval {
		t.Fatalf("expected RequiresApproval=true, got %+v err=%v", warnSel, err)
	}
	_, _ = svc.Accounts().ReleaseLeasesForRun(ctx, "run_warn")

	_, err = svc.Accounts().SelectAndReserveAccount(ctx, AccountSelectionCriteria{
		RunID:            "run_over",
		Provider:         "claude",
		ProjectID:        "proj_1",
		EstimatedCostUSD: 2.5,
	})
	var budgetErr *domain.BudgetExceededError
	if !errors.As(err, &budgetErr) {
		t.Fatalf("expected BudgetExceededError, got %v", err)
	}

	// CheckAccountHealth degrades backup when env:// var is missing, then recovers when set.
	hcMissing, err := svc.CheckAccountHealth(ctx, backup.ID)
	if err != nil || hcMissing.Report.Health != "degraded" || hcMissing.Report.CredentialPresent {
		t.Fatalf("expected degraded health for unset env ref, got %+v err=%v", hcMissing, err)
	}
	t.Setenv("BOTVIS_TEST_CODEX_KEY", "sk-proj-envtestsecret123456")
	hcPresent, err := svc.CheckAccountHealth(ctx, backup.ID)
	if err != nil || hcPresent.Report.Health != "healthy" || !hcPresent.Report.CredentialPresent {
		t.Fatalf("expected healthy after setting env ref, got %+v err=%v", hcPresent, err)
	}

	// Exhaust primary quota -> failover selects backup.
	zero := 0.0
	if _, err := svc.Accounts().RecordQuotaSnapshot(ctx, domain.QuotaSnapshot{
		AccountID: primary.ID,
		Window:    "session",
		Remaining: &zero,
	}); err != nil {
		t.Fatal(err)
	}
	failover, err := svc.Accounts().SelectFailoverCandidate(ctx, primary.ID, "claude", AccountSelectionCriteria{
		RunID: "run_failover",
	})
	if err != nil || failover.Account.ID != backup.ID || failover.Provider != "codex" {
		t.Fatalf("expected failover to backup codex, got %+v err=%v", failover, err)
	}
	_, _ = svc.Accounts().ReleaseLeasesForRun(ctx, "run_failover")

	// Usage summary & account usage.
	if _, err := svc.Accounts().RecordUsage(ctx, backup.ID, "codex", "gpt-5.3-codex", "run_failover", 120, 80, 0.015, "", "", "proj_1"); err != nil {
		t.Fatal(err)
	}
	acctUsage, err := svc.GetAccountUsage(ctx, backup.ID)
	if err != nil || acctUsage.Usage.TotalTokens != 200 {
		t.Fatalf("unexpected account usage: %+v err=%v", acctUsage, err)
	}
	summary, err := svc.GetUsageSummary(ctx)
	if err != nil || summary.TotalTokens != 200 || len(summary.ByProvider) != 2 {
		t.Fatalf("unexpected global usage summary: %+v err=%v", summary, err)
	}
}

func TestWorktreeLeaseManagerGitDiffAndArtifactCapture(t *testing.T) {
	ctx := context.Background()
	st := openExecutionTestStore(t, true)
	svc := NewService(st, WithKeychainMode("mock"))
	wt := svc.Worktrees()

	// Exclusive write lock & checkpoint write-blocking.
	leaseA, err := wt.AcquireLease(ctx, AcquireWorktreeLeaseInput{
		ProjectID:  "p1",
		WorktreeID: "wt1",
		RunID:      "run_a",
		TaskID:     "task_1",
	})
	if err != nil || leaseA.WriteBlocked {
		t.Fatalf("AcquireLease failed: %+v err=%v", leaseA, err)
	}

	_, err = wt.AcquireLease(ctx, AcquireWorktreeLeaseInput{
		ProjectID:  "p1",
		WorktreeID: "wt1",
		RunID:      "run_b",
		TaskID:     "task_2",
	})
	var conflictErr *domain.WorktreeLeaseConflictError
	if !errors.As(err, &conflictErr) {
		t.Fatalf("expected WorktreeLeaseConflictError, got %v", err)
	}

	if err := wt.AssertCanWrite(ctx, "p1", "wt1", "run_a"); err != nil {
		t.Fatal(err)
	}
	if _, err := wt.BlockWrites(ctx, "p1", "wt1", "run_a"); err != nil {
		t.Fatal(err)
	}
	err = wt.AssertCanWrite(ctx, "p1", "wt1", "run_a")
	var wbErr *domain.WorktreeWriteBlockedError
	if !errors.As(err, &wbErr) {
		t.Fatalf("expected WorktreeWriteBlockedError, got %v", err)
	}
	if _, err := wt.UnblockWrites(ctx, "p1", "wt1", "run_a"); err != nil {
		t.Fatal(err)
	}
	if err := wt.AssertCanWrite(ctx, "p1", "wt1", "run_a"); err != nil {
		t.Fatal(err)
	}

	prev, next, err := wt.TransferLease(ctx, "p1", "wt1", "run_a", "run_b", "task_1")
	if err != nil || prev.ReleasedAt == nil || next.RunID != "run_b" {
		t.Fatalf("TransferLease failed: prev=%+v next=%+v err=%v", prev, next, err)
	}
	if err := wt.AssertCanWrite(ctx, "p1", "wt1", "run_a"); err == nil {
		t.Fatalf("expected run_a write assertion to fail after transfer")
	}
	if err := wt.AssertCanWrite(ctx, "p1", "wt1", "run_b"); err != nil {
		t.Fatalf("expected run_b write assertion to pass: %v", err)
	}

	// Real temp git repository diff capture into st.Artifacts().
	repoDir := t.TempDir()
	runGit := func(args ...string) {
		cmd := exec.Command("git", args...)
		cmd.Dir = repoDir
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=Test", "GIT_AUTHOR_EMAIL=test@example.com", "GIT_COMMITTER_NAME=Test", "GIT_COMMITTER_EMAIL=test@example.com")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v (%s)", args, err, string(out))
		}
	}
	runGit("init")
	if err := os.WriteFile(filepath.Join(repoDir, "main.go"), []byte("package main\nfunc main() {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit("add", "main.go")
	runGit("commit", "-m", "init")
	if err := os.WriteFile(filepath.Join(repoDir, "main.go"), []byte("package main\n// token=sk-ant-api03-leakdiff123456\nfunc main() { println(\"hi\") }\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	snap := CaptureGitDiff(ctx, repoDir)
	if !snap.IsGitRepo || snap.BaseCommit == nil || !strings.Contains(snap.Diff, "println") {
		t.Fatalf("unexpected git snapshot: %+v", snap)
	}
	artID, excluded, err := wt.SaveDiffArtifact(ctx, "task_1", "run_b", snap.Summary, snap.Diff, snap.ChangedFiles, nil)
	if err != nil || artID == nil || len(excluded) == 0 {
		t.Fatalf("SaveDiffArtifact failed: artID=%v excluded=%v err=%v", artID, excluded, err)
	}
	artBytes, _, err := st.Artifacts().Read(ctx, *artID)
	if err != nil {
		t.Fatalf("read saved diff artifact: %v", err)
	}
	if strings.Contains(string(artBytes), "sk-ant-") {
		t.Fatalf("diff artifact leaked secret: %s", string(artBytes))
	}
}

func TestLocalCLIProvidersDetectionUpstreamFederationAndHooks(t *testing.T) {
	ctx := context.Background()
	st := openExecutionTestStore(t, false)

	installedBins := map[string]string{
		"claude": "/usr/local/bin/claude",
		"codex":  "/usr/local/bin/codex",
		"agy":    "/usr/local/bin/agy",
		"fx":     "/usr/local/bin/fx",
	}
	svc := NewService(
		st,
		WithKeychainMode("mock"),
		WithLookPath(func(bin string) (string, error) {
			if p, ok := installedBins[bin]; ok {
				return p, nil
			}
			return "", errors.New("not found")
		}),
		WithUpstreamProviders(func(context.Context) ([]domain.ProviderInfo, error) {
			return []domain.ProviderInfo{
				{
					ID:            "claudeAgent",
					Kind:          "claudeAgent",
					Name:          "Claude Agent (Upstream)",
					Available:     true,
					Authenticated: true,
					Models:        []string{"claude-opus-4-6"},
					Source:        "upcomputer",
				},
			}, nil
		}),
		WithProviderHook("local", func(_ context.Context, req ProviderRunRequest) (ProviderRunOutcome, error) {
			return ProviderRunOutcome{
				RunID:           req.RunID,
				Provider:        "local",
				AccountID:       req.AccountID,
				Model:           req.Model,
				NativeSessionID: "hook_sess_1",
				Status:          "completed",
				ToolCallCount:   3,
			}, nil
		}),
	)

	providers, err := svc.ListProviders(ctx)
	if err != nil {
		t.Fatalf("ListProviders: %v", err)
	}
	expectedProviders := []string{
		"claude", "codex", "cursor", "opencode", "antigravity",
		"grok", "kiro", "pi", "muse", "fx", "local",
	}
	byID := map[string]domain.ProviderInfo{}
	for _, p := range providers {
		byID[p.ID] = p
	}
	for _, id := range expectedProviders {
		if _, ok := byID[id]; !ok {
			t.Fatalf("missing expected provider %q in %v", id, expectedProviders)
		}
	}
	if !byID["claude"].Installed || byID["grok"].Installed || !byID["local"].Installed || !byID["fx"].Installed {
		t.Fatalf("unexpected CLI detection flags: claude=%v grok=%v local=%v fx=%v",
			byID["claude"].Installed, byID["grok"].Installed, byID["local"].Installed, byID["fx"].Installed)
	}
	if byID["claude"].Source != "upcomputer" {
		t.Fatalf("expected upstream merged source=upcomputer, got %q", byID["claude"].Source)
	}
	hasUpstreamModel := false
	for _, m := range byID["claude"].Models {
		if m == "claude-opus-4-6" {
			hasUpstreamModel = true
		}
	}
	if !hasUpstreamModel {
		t.Fatalf("expected upstream model claude-opus-4-6 merged into claude models: %v", byID["claude"].Models)
	}

	if _, err := svc.RegisterAccount(ctx, domain.RegisterAccountInput{
		Provider:          "local",
		DisplayName:       "Local Test",
		CredentialRef:     "keychain://botvis/test/local",
		MaxConcurrentRuns: 2,
	}); err != nil {
		t.Fatalf("RegisterAccount local: %v", err)
	}
	insertTestTask(t, st, "task_hook", "Hook test", "")
	res, err := svc.StartRun(ctx, domain.StartRunInput{
		TaskID:   "task_hook",
		Provider: "local",
		Goal:     "Run deterministic hook",
	})
	if err != nil {
		t.Fatalf("StartRun with hook: %v", err)
	}
	if res.Run.Status != "completed" || res.Run.ToolCallCount != 3 {
		t.Fatalf("unexpected hook run result: %+v", res.Run)
	}
}

func TestHandoffNativeResumeRollbackConcurrencyAndFailover(t *testing.T) {
	ctx := context.Background()
	st := openExecutionTestStore(t, true)
	fixedNow := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	svc := NewService(st, WithKeychainMode("mock"), WithClock(func() time.Time { return fixedNow }))

	rawSecret := "sk-ant-handoffsecret9876543210"
	_ = svc.Keychain().SetSecret(ctx, "keychain://botvis/claude-h", rawSecret)
	_ = svc.Keychain().SetSecret(ctx, "keychain://botvis/codex-h", "sk-proj-codexsecret9876543210")

	if _, err := svc.RegisterAccount(ctx, domain.RegisterAccountInput{
		ID:                "acct_claude",
		Provider:          "claude",
		DisplayName:       "Claude",
		CredentialRef:     "keychain://botvis/claude-h",
		MaxConcurrentRuns: 12,
		Priority:          10,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.RegisterAccount(ctx, domain.RegisterAccountInput{
		ID:                "acct_codex",
		Provider:          "codex",
		DisplayName:       "Codex",
		CredentialRef:     "keychain://botvis/codex-h",
		MaxConcurrentRuns: 12,
		Priority:          5,
	}); err != nil {
		t.Fatal(err)
	}

	insertTestTask(t, st, "task_h1", "Refactor API", "proj_h")

	started, err := svc.StartRun(ctx, domain.StartRunInput{
		TaskID:     "task_h1",
		ProjectID:  strPtr("proj_h"),
		WorktreeID: strPtr("wt_h1"),
		Provider:   "claude",
		Goal:       "Refactor API without leaking " + rawSecret,
	})
	if err != nil || started.Run.Status != "running" {
		t.Fatalf("StartRun failed: %+v err=%v", started, err)
	}

	// Cross-provider Claude -> Codex handoff + idempotency.
	hoff1, err := svc.CreateTaskHandoffWithOptions(ctx, "task_h1", domain.CreateHandoffInput{
		HandoffRequestID: "hreq_fixed_1",
		SourceRunID:      &started.Run.ID,
		TargetProvider:   "codex",
		Reason:           "Cross-provider continuation",
	}, HandoffRequestOptions{
		Trigger:      "manual",
		KnownSecrets: []string{rawSecret},
	})
	if err != nil {
		t.Fatalf("handoff1 failed: %v", err)
	}
	if hoff1.IdempotentHit || hoff1.Handoff.Mode != "cross_provider_bundle" ||
		hoff1.Handoff.Status != "completed" || hoff1.SourceRun.Status != "handoff" ||
		hoff1.TargetRun == nil || hoff1.TargetRun.Provider != "codex" ||
		hoff1.TargetRun.ContinuesRunID == nil || *hoff1.TargetRun.ContinuesRunID != started.Run.ID {
		t.Fatalf("unexpected handoff1 result: %+v", hoff1)
	}
	ctxBytes, _ := json.Marshal(hoff1.Handoff.Context)
	if strings.Contains(string(ctxBytes), rawSecret) {
		t.Fatalf("handoff context leaked secret: %s", string(ctxBytes))
	}

	// Idempotent replay.
	replay, err := svc.CreateTaskHandoff(ctx, "task_h1", domain.CreateHandoffInput{
		HandoffRequestID: "hreq_fixed_1",
		SourceRunID:      &started.Run.ID,
		TargetProvider:   "codex",
	})
	if err != nil || !replay.IdempotentHit || replay.Handoff.ID != hoff1.Handoff.ID {
		t.Fatalf("expected idempotent replay, got %+v err=%v", replay, err)
	}

	// Same-provider native_resume (Codex -> Codex).
	nativeHoff, err := svc.CreateTaskHandoff(ctx, "task_h1", domain.CreateHandoffInput{
		HandoffRequestID: "hreq_native_1",
		SourceRunID:      &hoff1.TargetRun.ID,
		TargetProvider:   "codex",
	})
	if err != nil {
		t.Fatalf("native handoff failed: %v", err)
	}
	if nativeHoff.Handoff.Mode != "native_resume" || nativeHoff.TargetRun == nil ||
		nativeHoff.TargetRun.NativeSessionID == nil || *nativeHoff.TargetRun.NativeSessionID != *hoff1.TargetRun.NativeSessionID {
		t.Fatalf("expected native_resume keeping nativeSessionId, got %+v", nativeHoff)
	}

	// Failure rollback restores source run & exclusive worktree lease, and flags task needs_user.
	_, err = svc.CreateTaskHandoffWithOptions(ctx, "task_h1", domain.CreateHandoffInput{
		HandoffRequestID: "hreq_fail_1",
		SourceRunID:      &nativeHoff.TargetRun.ID,
		TargetProvider:   "claude",
	}, HandoffRequestOptions{
		TargetSimulateFailure: "start_failure",
	})
	var hfErr *domain.HandoffFailedError
	if !errors.As(err, &hfErr) || !hfErr.RolledBack {
		t.Fatalf("expected HandoffFailedError with RolledBack=true, got %v", err)
	}
	restored, err := svc.GetRun(ctx, nativeHoff.TargetRun.ID)
	if err != nil || restored == nil || restored.Status != "running" {
		t.Fatalf("expected restored source run running, got %+v err=%v", restored, err)
	}
	if err := svc.Worktrees().AssertCanWrite(ctx, "proj_h", "wt_h1", nativeHoff.TargetRun.ID); err != nil {
		t.Fatalf("expected source run worktree write lease restored after rollback: %v", err)
	}
	var taskStatus string
	_ = st.DB().QueryRowContext(ctx, "SELECT status FROM tasks WHERE id = 'task_h1'").Scan(&taskStatus)
	if taskStatus != "needs_user" {
		t.Fatalf("expected task flagged needs_user on rollback, got %q", taskStatus)
	}

	// Pause -> Resume -> Cancel lifecycle.
	paused, err := svc.PauseRun(ctx, nativeHoff.TargetRun.ID)
	if err != nil || paused.Status != "paused" {
		t.Fatalf("PauseRun: %+v err=%v", paused, err)
	}
	resumed, err := svc.ResumeRun(ctx, nativeHoff.TargetRun.ID, "Continue")
	if err != nil || resumed.Status != "running" {
		t.Fatalf("ResumeRun: %+v err=%v", resumed, err)
	}
	cancelled, err := svc.CancelRun(ctx, nativeHoff.TargetRun.ID, "Done testing")
	if err != nil || cancelled.Status != "cancelled" {
		t.Fatalf("CancelRun: %+v err=%v", cancelled, err)
	}

	// Concurrent 10 handoffs under -race.
	var wg sync.WaitGroup
	errs := make(chan error, 10)
	for i := 0; i < 10; i++ {
		tid := "stress_task_" + string(rune('a'+i))
		insertTestTask(t, st, tid, "Stress", "proj_stress")
		wtID := "wt_" + string(rune('a'+i))
		startedStress, err := svc.StartRun(ctx, domain.StartRunInput{
			TaskID:     tid,
			ProjectID:  strPtr("proj_stress"),
			WorktreeID: &wtID,
			Provider:   "claude",
			Goal:       "Stress work",
		})
		if err != nil {
			t.Fatal(err)
		}
		wg.Add(1)
		go func(taskID, runID string) {
			defer wg.Done()
			res, hErr := svc.CreateTaskHandoff(ctx, taskID, domain.CreateHandoffInput{
				HandoffRequestID: "stress_hreq_" + taskID,
				SourceRunID:      &runID,
				TargetProvider:   "codex",
			})
			if hErr != nil {
				errs <- hErr
				return
			}
			if res.Handoff.Status != "completed" || res.TargetRun == nil || res.TargetRun.Provider != "codex" {
				errs <- errors.New("unexpected stress handoff result")
			}
		}(tid, startedStress.Run.ID)
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		t.Fatalf("concurrent handoff failed: %v", e)
	}

	// Automatic failover on quota_exhausted + RequestID idempotency.
	if err := svc.SetSimulatedFailure("claude", "acct_claude", "quota_exhausted"); err != nil {
		t.Fatal(err)
	}
	insertTestTask(t, st, "task_failover", "Failover test", "proj_f")
	failRun, err := svc.StartRun(ctx, domain.StartRunInput{
		RequestID:  "req_failover_idem",
		TaskID:     "task_failover",
		ProjectID:  strPtr("proj_f"),
		WorktreeID: strPtr("wt_f"),
		Provider:   "claude",
		Goal:       "Auto failover run",
	})
	if err != nil {
		t.Fatalf("StartRun failover failed: %v", err)
	}
	if !failRun.FailoverAttempted || failRun.Run.Provider != "codex" || failRun.IdempotentHit {
		t.Fatalf("expected failover to codex, got %+v", failRun)
	}
	idemRun, err := svc.StartRun(ctx, domain.StartRunInput{
		RequestID: "req_failover_idem",
		TaskID:    "task_failover",
		Provider:  "claude",
	})
	if err != nil || !idemRun.IdempotentHit || idemRun.Run.ID != failRun.Run.ID {
		t.Fatalf("expected StartRun requestId idempotency hit, got %+v err=%v", idemRun, err)
	}
}

func strPtr(s string) *string { return &s }
