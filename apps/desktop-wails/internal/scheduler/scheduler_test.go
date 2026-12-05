package scheduler

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/discovery"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/governance"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/inbox"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/router"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

func openSchedulerTestStore(t *testing.T) *store.Store {
	t.Helper()
	tmp := t.TempDir()
	st, err := store.Open(context.Background(), store.Options{
		DBPath:       filepath.Join(tmp, "botvis-sched-test.db"),
		ArtifactsDir: filepath.Join(tmp, "artifacts"),
		SkipSeed:     false,
	})
	if err != nil {
		t.Fatalf("open test store: %v", err)
	}
	t.Cleanup(func() {
		_ = st.Close()
	})
	return st
}

func TestCronIANATimezoneAndValidation(t *testing.T) {
	ctx := context.Background()
	st := openSchedulerTestStore(t)
	inboxSvc := inbox.NewService(st)
	fixedNow := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	svc := NewService(st, inboxSvc, WithClock(func() time.Time { return fixedNow }))

	nextUTC, err := ComputeNextCronRun("*/15 * * * *", "UTC", fixedNow)
	if err != nil || nextUTC == nil || *nextUTC != "2026-05-01T10:15:00Z" {
		t.Fatalf("ComputeNextCronRun UTC got=%v err=%v", nextUTC, err)
	}

	// America/New_York in May is EDT (UTC-4): 08:00 EDT == 12:00 UTC.
	nextNY, err := ComputeNextCronRun("0 8 * * *", "America/New_York", fixedNow)
	if err != nil || nextNY == nil || *nextNY != "2026-05-01T12:00:00Z" {
		t.Fatalf("ComputeNextCronRun America/New_York got=%v err=%v", nextNY, err)
	}

	if _, err := svc.CreateSchedule(ctx, domain.CreateScheduleInput{
		Name:           "Bad TZ",
		PromptTemplate: "Audit",
		Cron:           "0 * * * *",
		Timezone:       "Mars/Olympus",
		BotID:          "bot-web",
	}); err == nil {
		t.Fatalf("expected invalid timezone to fail")
	} else {
		var ve *domain.ValidationError
		if !errors.As(err, &ve) {
			t.Fatalf("expected ValidationError for timezone, got %T: %v", err, err)
		}
	}

	if _, err := svc.CreateSchedule(ctx, domain.CreateScheduleInput{
		Name:           "Bad Cron",
		PromptTemplate: "Audit",
		Cron:           "not a cron",
		Timezone:       "UTC",
		BotID:          "bot-web",
	}); err == nil {
		t.Fatalf("expected invalid cron to fail")
	}
}

func TestScheduleDedupeConcurrencyAndParentChildLinks(t *testing.T) {
	ctx := context.Background()
	st := openSchedulerTestStore(t)
	inboxSvc := inbox.NewService(st)

	nowISO := "2026-05-01T10:00:00Z"
	for _, p := range []struct{ id, name, path string }{
		{"proj_a", "Alpha", "/tmp/alpha"},
		{"proj_b", "Beta", "/tmp/beta"},
	} {
		if _, err := st.DB().ExecContext(
			ctx,
			`INSERT INTO projects (
				id, root_group_id, host_id, stable_key, name, real_path, workspace_root,
				scan_fingerprint, kind, status, created_at, updated_at
			) VALUES (?, 'rg_1', 'local', ?, ?, ?, ?, 'fp', 'web', 'active', ?, ?)`,
			p.id, "local:"+p.path, p.name, p.path, p.path, nowISO, nowISO,
		); err != nil {
			t.Fatal(err)
		}
	}

	fixedNow := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	svc := NewService(st, inboxSvc, WithClock(func() time.Time { return fixedNow }))

	sched, err := svc.CreateSchedule(ctx, domain.CreateScheduleInput{
		Name:                 "Nightly Audit",
		PromptTemplate:       "Check repos",
		Cron:                 "0 * * * *",
		Timezone:             "UTC",
		BotID:                "bot-web",
		TargetScope:          "portfolio",
		TargetProjectIDs:     []string{"proj_a", "proj_b"},
		ConcurrencyPolicy:    "skip",
		MisfirePolicy:        "run_once",
		MaxActiveOccurrences: 1,
	})
	if err != nil {
		t.Fatalf("CreateSchedule: %v", err)
	}

	first, err := svc.TriggerSchedule(ctx, sched.ID, domain.TriggerScheduleInput{
		ScheduledAt: "2026-05-01T11:00:00Z",
	})
	if err != nil {
		t.Fatalf("first TriggerSchedule: %v", err)
	}
	if first.Deduplicated || first.Skipped || first.RootTask == nil || len(first.ChildTasks) != 2 {
		t.Fatalf("unexpected first trigger: %+v", first)
	}
	if first.RootTask.ScheduleID == nil || *first.RootTask.ScheduleID != sched.ID {
		t.Fatalf("expected rootTask scheduleId=%s, got %v", sched.ID, first.RootTask.ScheduleID)
	}
	for _, ct := range first.ChildTasks {
		if ct.ParentTaskID == nil || *ct.ParentTaskID != first.RootTask.ID {
			t.Fatalf("child task missing parentTaskId: %+v", ct)
		}
		if ct.ScheduleID == nil || *ct.ScheduleID != sched.ID {
			t.Fatalf("child task missing scheduleId: %+v", ct)
		}
	}

	// Verify inbox sees parent + child tasks linked by scheduleId.
	inboxTasks, err := inboxSvc.ListInbox(ctx, domain.InboxFilter{ScheduleID: sched.ID})
	if err != nil || len(inboxTasks) != 3 {
		t.Fatalf("expected 3 tasks in inbox for schedule, got %d err=%v", len(inboxTasks), err)
	}

	// Same minute bucket -> deduplicated!
	dup, err := svc.TriggerSchedule(ctx, sched.ID, domain.TriggerScheduleInput{
		ScheduledAt: "2026-05-01T11:00:42Z",
	})
	if err != nil {
		t.Fatalf("dup TriggerSchedule: %v", err)
	}
	if !dup.Deduplicated || dup.Occurrence.ID != first.Occurrence.ID {
		t.Fatalf("expected dedupe hit returning %s, got %+v", first.Occurrence.ID, dup)
	}

	// Different minute while first occurrence is still running -> concurrencyPolicy=skip!
	skipped, err := svc.TriggerSchedule(ctx, sched.ID, domain.TriggerScheduleInput{
		ScheduledAt: "2026-05-01T12:00:00Z",
	})
	if err != nil {
		t.Fatalf("skipped TriggerSchedule: %v", err)
	}
	if !skipped.Skipped || skipped.Occurrence.Status != "skipped" {
		t.Fatalf("expected skipped occurrence, got %+v", skipped)
	}

	// Test concurrencyPolicy=queue and concurrencyPolicy=allow.
	queueSched, err := svc.CreateSchedule(ctx, domain.CreateScheduleInput{
		Name:                 "Queued Job",
		PromptTemplate:       "Queue me",
		Cron:                 "0 * * * *",
		BotID:                "bot-web",
		TargetScope:          "global",
		ConcurrencyPolicy:    "queue",
		MaxActiveOccurrences: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	q1, err := svc.TriggerSchedule(ctx, queueSched.ID, domain.TriggerScheduleInput{ScheduledAt: "2026-05-01T11:00:00Z"})
	if err != nil || q1.Occurrence.Status != "running" {
		t.Fatalf("expected q1 running, got %+v err=%v", q1, err)
	}
	q2, err := svc.TriggerSchedule(ctx, queueSched.ID, domain.TriggerScheduleInput{ScheduledAt: "2026-05-01T12:00:00Z"})
	if err != nil || q2.Skipped || q2.Occurrence.Status != "pending" {
		t.Fatalf("expected q2 queued/pending, got %+v err=%v", q2, err)
	}

	allowSched, err := svc.CreateSchedule(ctx, domain.CreateScheduleInput{
		Name:                 "Allow Job",
		PromptTemplate:       "Allow concurrent",
		Cron:                 "0 * * * *",
		BotID:                "bot-web",
		TargetScope:          "global",
		ConcurrencyPolicy:    "allow",
		MaxActiveOccurrences: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	a1, err := svc.TriggerSchedule(ctx, allowSched.ID, domain.TriggerScheduleInput{ScheduledAt: "2026-05-01T11:00:00Z"})
	if err != nil || a1.Occurrence.Status != "running" {
		t.Fatalf("expected a1 running, got %+v err=%v", a1, err)
	}
	a2, err := svc.TriggerSchedule(ctx, allowSched.ID, domain.TriggerScheduleInput{ScheduledAt: "2026-05-01T12:00:00Z"})
	if err != nil || a2.Occurrence.Status != "running" {
		t.Fatalf("expected a2 running under allow policy, got %+v err=%v", a2, err)
	}

	// Mark first occurrence completed, then test misfire policies.
	if _, err := svc.UpdateOccurrenceStatus(ctx, first.Occurrence.ID, "completed", nil); err != nil {
		t.Fatal(err)
	}
	occs, err := svc.ListScheduleOccurrences(ctx, sched.ID, 50)
	if err != nil || len(occs) != 2 {
		t.Fatalf("expected 2 occurrences for %s, got %d err=%v", sched.ID, len(occs), err)
	}
}

func TestMisfirePoliciesAndBackgroundStartStop(t *testing.T) {
	ctx := context.Background()
	st := openSchedulerTestStore(t)
	inboxSvc := inbox.NewService(st)

	clock := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	svc := NewService(st, inboxSvc, WithClock(func() time.Time { return clock }))

	// 1. run_once: 3 missed hourly runs (11:00, 12:00, 13:00) at 13:05 -> triggers 1, skips 2.
	runOnceSched, err := svc.CreateSchedule(ctx, domain.CreateScheduleInput{
		Name:                 "RunOnce",
		PromptTemplate:       "Once",
		Cron:                 "0 * * * *",
		BotID:                "bot-web",
		TargetScope:          "global",
		ConcurrencyPolicy:    "allow",
		MisfirePolicy:        "run_once",
		MaxActiveOccurrences: 5,
	})
	if err != nil {
		t.Fatal(err)
	}
	resRunOnce, err := svc.EvaluateDueSchedules(ctx, time.Date(2026, 5, 1, 13, 5, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if len(resRunOnce) != 1 || len(resRunOnce[0].TriggeredOccurrences) != 1 || resRunOnce[0].SkippedMisfires != 2 {
		t.Fatalf("unexpected run_once evaluation: %+v", resRunOnce)
	}

	// 2. catch_up: triggers all 3 missed runs (11:00, 12:00, 13:00).
	catchUpSched, err := svc.CreateSchedule(ctx, domain.CreateScheduleInput{
		Name:                 "CatchUp",
		PromptTemplate:       "Catch up",
		Cron:                 "0 * * * *",
		BotID:                "bot-web",
		TargetScope:          "global",
		ConcurrencyPolicy:    "allow",
		MisfirePolicy:        "catch_up",
		MaxActiveOccurrences: 5,
	})
	if err != nil {
		t.Fatal(err)
	}
	_ = runOnceSched
	// Disable runOnceSched so EvaluateDueSchedules focuses on catchUpSched and skipSched.
	f := false
	_, _ = svc.UpdateSchedule(ctx, runOnceSched.ID, domain.UpdateScheduleInput{Enabled: &f})

	// 3. skip: if latest due run is >1m old (13:00 evaluated at 13:05), skips all 3 without spawning.
	skipSched, err := svc.CreateSchedule(ctx, domain.CreateScheduleInput{
		Name:                 "Skip",
		PromptTemplate:       "Skip",
		Cron:                 "0 * * * *",
		BotID:                "bot-web",
		TargetScope:          "global",
		ConcurrencyPolicy:    "allow",
		MisfirePolicy:        "skip",
		MaxActiveOccurrences: 5,
	})
	if err != nil {
		t.Fatal(err)
	}

	resAll, err := svc.EvaluateDueSchedules(ctx, time.Date(2026, 5, 1, 13, 5, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]EvaluateScheduleResult{}
	for _, r := range resAll {
		byID[r.ScheduleID] = r
	}
	if got := byID[catchUpSched.ID]; len(got.TriggeredOccurrences) != 3 || got.SkippedMisfires != 0 {
		t.Fatalf("unexpected catch_up result: %+v", got)
	}
	if got := byID[skipSched.ID]; len(got.TriggeredOccurrences) != 0 || got.SkippedMisfires != 3 {
		t.Fatalf("unexpected skip result: %+v", got)
	}

	// Background Start / Stop smoke + race safety.
	var triggered atomic.Int32
	bgSvc := NewService(
		st,
		inboxSvc,
		WithPollInterval(10*time.Millisecond),
		WithClock(func() time.Time { return time.Date(2026, 5, 1, 14, 5, 0, 0, time.UTC) }),
		WithOnTriggered(func(context.Context, domain.TriggerScheduleResult) {
			triggered.Add(1)
		}),
	)
	bgSvc.Start(ctx)
	bgSvc.Start(ctx) // idempotent
	deadline := time.Now().Add(2 * time.Second)
	for triggered.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	bgSvc.Stop()
	bgSvc.Stop() // idempotent
	if triggered.Load() == 0 {
		t.Fatalf("expected background scheduler to trigger due schedule")
	}
}

func TestBotOwnedScheduleInheritScopeAndContextSnapshot(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	cfg := config.Config{DataDir: tmp}
	cfg.FillDerivedPaths()
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatalf("EnsureDirs: %v", err)
	}
	st, err := store.Open(ctx, store.Options{
		DBPath:       cfg.DBPath,
		DataDir:      cfg.DataDir,
		AssetsDir:    cfg.AssetsDir,
		BackupsDir:   cfg.BackupsDir,
		ArtifactsDir: cfg.ArtifactsDir,
	})
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	discSvc := discovery.NewService(st, "local")
	routerSvc := router.NewService(st, discSvc)
	govSvc := governance.NewService(st, cfg)
	inboxSvc := inbox.NewService(st, inbox.WithRouter(routerSvc), inbox.WithGovernance(govSvc))

	bot, err := routerSvc.CreateBot(ctx, domain.CreateBotInput{
		Name:         "Frontend Guardian",
		Instructions: "Audit frontend projects for accessibility and bundle size.",
		ProjectScope: &domain.BotProjectScope{
			Mode: "filter",
			Tags: []string{"frontend"},
		},
	})
	if err != nil {
		t.Fatalf("CreateBot: %v", err)
	}

	if _, err := govSvc.SaveMemory(ctx, domain.SaveMemoryInput{
		BotID:      bot.ID,
		Scope:      "bot",
		Category:   "preference",
		Summary:    "Use pnpm everywhere",
		Content:    "Always prefer pnpm over npm in frontend repos",
		ContentRef: "inline:pnpm",
		CreatedBy:  "user",
	}); err != nil {
		t.Fatalf("SaveMemory: %v", err)
	}

	if _, err := govSvc.CreateSkill(ctx, bot.ID, domain.CreateSkillInput{
		Name:        "Lighthouse Audit",
		Description: "Run lighthouse checks",
		Content:     "1. Run build\n2. Run lighthouse CI",
		Triggers:    []string{"audit", "lighthouse"},
	}); err != nil {
		t.Fatalf("CreateSkill: %v", err)
	}

	nowISO := "2026-05-01T10:00:00Z"
	insertProject := func(id, name, path, tagsJSON string) {
		t.Helper()
		if _, err := st.DB().ExecContext(
			ctx,
			`INSERT INTO projects (
				id, root_group_id, host_id, stable_key, name, real_path, workspace_root,
				scan_fingerprint, kind, status, derived_tags, user_tags, created_at, updated_at
			) VALUES (?, 'rg_1', 'local', ?, ?, ?, ?, 'fp', 'web', 'active', ?, '[]', ?, ?)`,
			id, "local:"+path, name, path, path, tagsJSON, nowISO, nowISO,
		); err != nil {
			t.Fatal(err)
		}
	}
	insertProject("proj_fe_1", "Landing", "/tmp/landing", `["frontend","marketing"]`)
	insertProject("proj_be_1", "BillingAPI", "/tmp/billing", `["backend"]`)

	fixedNow := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	svc := NewService(
		st,
		inboxSvc,
		WithClock(func() time.Time { return fixedNow }),
		WithRouter(routerSvc),
		WithGovernance(govSvc),
	)

	inheritMem := true
	inheritSkills := true
	sched, err := svc.CreateSchedule(ctx, domain.CreateScheduleInput{
		Name:                 "Weekly Frontend Audit",
		PromptTemplate:       "Run lighthouse audit across managed frontend repos",
		Cron:                 "0 9 * * 1",
		Timezone:             "UTC",
		BotID:                bot.ID,
		ProjectScopeMode:     "inherit_bot",
		InheritBotMemory:     &inheritMem,
		InheritBotSkills:     &inheritSkills,
		ConcurrencyPolicy:    "allow",
		MaxActiveOccurrences: 5,
		ExecutorOverride: &domain.DynamicExecutorSpec{
			Provider: "codex",
			Model:    "gpt-5-codex",
			RoleHint: "frontend-auditor",
		},
	})
	if err != nil {
		t.Fatalf("CreateSchedule: %v", err)
	}

	botScheds, err := svc.ListBotSchedules(ctx, bot.ID)
	if err != nil || len(botScheds) != 1 || botScheds[0].ID != sched.ID {
		t.Fatalf("ListBotSchedules got=%+v err=%v", botScheds, err)
	}

	// First trigger: only proj_fe_1 matches bot's filter scope.
	res1, err := svc.TriggerSchedule(ctx, sched.ID, domain.TriggerScheduleInput{
		ScheduledAt: "2026-05-04T09:00:00Z",
	})
	if err != nil {
		t.Fatalf("first TriggerSchedule: %v", err)
	}
	if len(res1.ResolvedProjectIDs) != 1 || res1.ResolvedProjectIDs[0] != "proj_fe_1" {
		t.Fatalf("expected [proj_fe_1], got %+v", res1.ResolvedProjectIDs)
	}
	if res1.ContextSummary == nil || !strings.Contains(*res1.ContextSummary, "memories") || !strings.Contains(*res1.ContextSummary, "skills") {
		t.Fatalf("expected contextSummary with inherited memories & skills, got %v", res1.ContextSummary)
	}
	if res1.RootTask == nil || res1.RootTask.AssignedBotID == nil || *res1.RootTask.AssignedBotID != bot.ID {
		t.Fatalf("expected rootTask assigned to bot %s, got %+v", bot.ID, res1.RootTask)
	}

	// Add a second frontend project later -> inherit_bot dynamically picks it up!
	insertProject("proj_fe_2", "Dashboard", "/tmp/dashboard", `["frontend","app"]`)
	res2, err := svc.TriggerSchedule(ctx, sched.ID, domain.TriggerScheduleInput{
		ScheduledAt: "2026-05-11T09:00:00Z",
	})
	if err != nil {
		t.Fatalf("second TriggerSchedule: %v", err)
	}
	if len(res2.ResolvedProjectIDs) != 2 || len(res2.ChildTasks) != 2 {
		t.Fatalf("expected 2 dynamically resolved frontend projects & 2 child tasks, got ids=%v children=%d", res2.ResolvedProjectIDs, len(res2.ChildTasks))
	}

	// Filter schedule mode narrows within the Bot's managed scope:
	// filterTags=["marketing"] selects only proj_fe_1 (not proj_fe_2 or out-of-scope proj_be_1).
	filterSched, err := svc.CreateSchedule(ctx, domain.CreateScheduleInput{
		Name:             "Marketing Frontend Audit",
		PromptTemplate:   "Check marketing frontend",
		Cron:             "0 10 * * *",
		BotID:            bot.ID,
		ProjectScopeMode: "filter",
		FilterTags:       []string{"marketing"},
	})
	if err != nil {
		t.Fatalf("CreateSchedule filter: %v", err)
	}
	res3, err := svc.TriggerSchedule(ctx, filterSched.ID, domain.TriggerScheduleInput{
		ScheduledAt: "2026-05-05T10:00:00Z",
	})
	if err != nil {
		t.Fatalf("filter TriggerSchedule: %v", err)
	}
	if len(res3.ResolvedProjectIDs) != 1 || res3.ResolvedProjectIDs[0] != "proj_fe_1" {
		t.Fatalf("expected [proj_fe_1] for filterTags=[marketing], got %v", res3.ResolvedProjectIDs)
	}

	// DeleteSchedule works and removes it from ListBotSchedules.
	if err := svc.DeleteSchedule(ctx, filterSched.ID); err != nil {
		t.Fatalf("DeleteSchedule: %v", err)
	}
	remaining, err := svc.ListBotSchedules(ctx, bot.ID)
	if err != nil || len(remaining) != 1 {
		t.Fatalf("expected 1 remaining schedule after delete, got %d err=%v", len(remaining), err)
	}
}
