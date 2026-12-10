package inbox

import (
	"context"
	"errors"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

func openInboxTestStore(t *testing.T) *store.Store {
	t.Helper()
	tmp := t.TempDir()
	st, err := store.Open(context.Background(), store.Options{
		DBPath:       filepath.Join(tmp, "botvis-test.db"),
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

type mockRouter struct {
	planFn            func(context.Context, domain.RouteInput) (domain.RoutePlan, error)
	managedProjectsFn func(context.Context, string) (domain.BotManagedProjectsResult, error)
}

func (m *mockRouter) ListBots(context.Context) ([]domain.BotProfile, error) { return nil, nil }
func (m *mockRouter) GetBot(context.Context, string) (*domain.BotProfile, error) {
	return nil, nil
}
func (m *mockRouter) CreateBot(_ context.Context, in domain.CreateBotInput) (domain.BotProfile, error) {
	return domain.BotProfile{ID: in.ID, Name: in.Name, Enabled: true}, nil
}
func (m *mockRouter) UpdateBot(_ context.Context, id string, _ domain.UpdateBotInput) (domain.BotProfile, error) {
	return domain.BotProfile{ID: id}, nil
}
func (m *mockRouter) SaveBot(_ context.Context, b domain.BotProfile) (domain.BotProfile, error) {
	return b, nil
}
func (m *mockRouter) DeleteBot(context.Context, string) error { return nil }
func (m *mockRouter) ListBotTemplates(context.Context) []domain.BotTemplate {
	return nil
}
func (m *mockRouter) ResolveBotProjects(ctx context.Context, botID string) (domain.BotManagedProjectsResult, error) {
	if m.managedProjectsFn != nil {
		return m.managedProjectsFn(ctx, botID)
	}
	return domain.BotManagedProjectsResult{BotID: botID, ProjectScope: domain.DefaultBotProjectScope()}, nil
}
func (m *mockRouter) ListBotRoster(context.Context) ([]domain.BotRosterItem, error) {
	return nil, nil
}
func (m *mockRouter) GetBotSidebarPreferences(context.Context) (domain.BotSidebarPreferences, error) {
	return domain.BotSidebarPreferences{}, nil
}
func (m *mockRouter) UpdateBotSidebarPreferences(context.Context, domain.UpdateBotSidebarPreferencesInput) (domain.BotSidebarPreferences, error) {
	return domain.BotSidebarPreferences{}, nil
}
func (m *mockRouter) MarkBotRead(context.Context, string, domain.MarkBotReadInput) (domain.MarkBotReadResult, error) {
	return domain.MarkBotReadResult{}, nil
}
func (m *mockRouter) GetBotActivity(context.Context, string) (domain.BotActivity, error) {
	return domain.BotActivity{}, nil
}
func (m *mockRouter) PlanRoute(ctx context.Context, in domain.RouteInput) (domain.RoutePlan, error) {
	return m.planFn(ctx, in)
}
func (m *mockRouter) RouteTask(context.Context, string, domain.RouteTaskInput) (domain.RouteTaskResult, error) {
	return domain.RouteTaskResult{}, nil
}

type mockExecution struct {
	mu      sync.Mutex
	started []domain.StartRunInput
	failErr error
}

func (m *mockExecution) ListProviders(context.Context) ([]domain.ProviderInfo, error) {
	return nil, nil
}
func (m *mockExecution) ListAccounts(context.Context, string) ([]domain.AgentAccount, error) {
	return nil, nil
}
func (m *mockExecution) RegisterAccount(context.Context, domain.RegisterAccountInput) (domain.AgentAccount, error) {
	return domain.AgentAccount{}, nil
}
func (m *mockExecution) CheckAccountHealth(context.Context, string) (domain.AccountHealthCheckResult, error) {
	return domain.AccountHealthCheckResult{}, nil
}
func (m *mockExecution) GetUsageSummary(context.Context) (domain.UsageSummary, error) {
	return domain.UsageSummary{}, nil
}
func (m *mockExecution) GetAccountUsage(context.Context, string) (domain.AccountUsageResult, error) {
	return domain.AccountUsageResult{}, nil
}
func (m *mockExecution) ReserveAccountLease(context.Context, string, domain.ReserveLeaseInput) (domain.AccountLease, error) {
	return domain.AccountLease{}, nil
}
func (m *mockExecution) ReleaseAccountLease(context.Context, string) (*domain.AccountLease, error) {
	return nil, nil
}
func (m *mockExecution) StartRun(_ context.Context, in domain.StartRunInput) (domain.StartRunResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.started = append(m.started, in)
	if m.failErr != nil {
		return domain.StartRunResult{}, m.failErr
	}
	return domain.StartRunResult{
		Run: domain.Run{
			ID:       "run_mock_" + in.TaskID,
			TaskID:   in.TaskID,
			Provider: in.Provider,
			Model:    in.Model,
			Status:   "running",
		},
	}, nil
}
func (m *mockExecution) GetRun(context.Context, string) (*domain.Run, error) { return nil, nil }
func (m *mockExecution) ListRuns(context.Context, string) ([]domain.Run, error) {
	return nil, nil
}
func (m *mockExecution) PauseRun(context.Context, string) (domain.Run, error) {
	return domain.Run{}, nil
}
func (m *mockExecution) ResumeRun(context.Context, string, string) (domain.Run, error) {
	return domain.Run{}, nil
}
func (m *mockExecution) CancelRun(context.Context, string, string) (domain.Run, error) {
	return domain.Run{}, nil
}
func (m *mockExecution) ListTaskHandoffs(context.Context, string) ([]domain.HandoffRecord, error) {
	return nil, nil
}
func (m *mockExecution) CreateTaskHandoff(context.Context, string, domain.CreateHandoffInput) (domain.HandoffResult, error) {
	return domain.HandoffResult{}, nil
}

func TestInbox9TierPrioritySortingUnreadAndIndependentReadReceipts(t *testing.T) {
	ctx := context.Background()
	st := openInboxTestStore(t)
	fixedNow := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	svc := NewService(st, WithClock(func() time.Time { return fixedNow }))

	statuses := []string{
		"cancelled",
		"done",
		"queued",
		"to_verify",
		"in_progress",
		"failed",
		"blocked",
		"approval",
		"needs_user",
	}

	byStatus := make(map[string]string, len(statuses))
	for _, stName := range statuses {
		res, err := svc.CreateTask(ctx, domain.CreateTaskInput{
			Title:  "Task " + stName,
			Status: stName,
		})
		if err != nil {
			t.Fatalf("create task %s: %v", stName, err)
		}
		byStatus[stName] = res.Task.ID
	}

	ordered, err := svc.ListInbox(ctx, domain.InboxFilter{Filter: "all"})
	if err != nil {
		t.Fatalf("ListInbox all: %v", err)
	}
	wantOrder := []string{
		"needs_user",
		"approval",
		"blocked",
		"failed",
		"in_progress",
		"to_verify",
		"queued",
		"done",
		"cancelled",
	}
	if len(ordered) != len(wantOrder) {
		t.Fatalf("got %d tasks, want %d", len(ordered), len(wantOrder))
	}
	for i, want := range wantOrder {
		if ordered[i].Status != want {
			t.Fatalf("index %d: got status %q, want %q", i, ordered[i].Status, want)
		}
	}

	// Independent read receipts MUST NOT modify task status or needsAction.
	approvalID := byStatus["approval"]
	blockedID := byStatus["blocked"]
	receipts, err := svc.MarkTasksRead(ctx, []string{approvalID, blockedID, "nonexistent"}, "user-1")
	if err != nil {
		t.Fatalf("MarkTasksRead: %v", err)
	}
	if len(receipts) != 2 {
		t.Fatalf("got %d receipts, want 2", len(receipts))
	}

	aprDetail, err := svc.GetTaskDetail(ctx, approvalID)
	if err != nil {
		t.Fatalf("GetTaskDetail approval: %v", err)
	}
	if aprDetail.Task.Status != "approval" || !aprDetail.Task.NeedsAction {
		t.Fatalf("approval state mutated unexpectedly: %+v", aprDetail.Task)
	}
	blkDetail, err := svc.GetTaskDetail(ctx, blockedID)
	if err != nil {
		t.Fatalf("GetTaskDetail blocked: %v", err)
	}
	if blkDetail.Task.Status != "blocked" || !blkDetail.Task.NeedsAction {
		t.Fatalf("blocked state mutated unexpectedly: %+v", blkDetail.Task)
	}

	// Verify user-1 sees those two as read in ListInbox, and unread excludes them.
	allUser1, err := svc.ListInbox(ctx, domain.InboxFilter{Filter: "all", UserID: "user-1"})
	if err != nil {
		t.Fatalf("ListInbox all user-1: %v", err)
	}
	for _, it := range allUser1 {
		if (it.ID == approvalID || it.ID == blockedID) && !it.IsRead {
			t.Fatalf("expected task %s to be marked read for user-1", it.ID)
		}
	}

	// Verify default local-user read receipt reflects in GetTaskDetail too without mutating task state.
	if _, err := svc.MarkTasksRead(ctx, []string{approvalID}, ""); err != nil {
		t.Fatalf("MarkTasksRead local-user: %v", err)
	}
	aprLocal, err := svc.GetTaskDetail(ctx, approvalID)
	if err != nil {
		t.Fatal(err)
	}
	if !aprLocal.Task.IsRead || aprLocal.Task.Status != "approval" || !aprLocal.Task.NeedsAction {
		t.Fatalf("expected local-user IsRead=true with approval state intact, got %+v", aprLocal.Task)
	}

	unread, err := svc.ListInbox(ctx, domain.InboxFilter{Filter: "unread", UserID: "user-1"})
	if err != nil {
		t.Fatalf("ListInbox unread: %v", err)
	}
	if len(unread) != 7 {
		t.Fatalf("expected 7 unread tasks, got %d", len(unread))
	}
	for _, item := range unread {
		if item.ID == approvalID || item.ID == blockedID {
			t.Fatalf("read task %s appeared in unread inbox", item.ID)
		}
	}
}

func TestBatchTaskActionGuardsAndIdempotency(t *testing.T) {
	ctx := context.Background()
	st := openInboxTestStore(t)
	fixedNow := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	svc := NewService(st, WithClock(func() time.Time { return fixedNow }))

	approvalTask, err := svc.CreateTask(ctx, domain.CreateTaskInput{Title: "Approval Task", Status: "approval"})
	if err != nil {
		t.Fatal(err)
	}
	blockedTask, err := svc.CreateTask(ctx, domain.CreateTaskInput{Title: "Blocked Task", Status: "blocked"})
	if err != nil {
		t.Fatal(err)
	}
	failedTask, err := svc.CreateTask(ctx, domain.CreateTaskInput{Title: "Failed Task", Status: "failed"})
	if err != nil {
		t.Fatal(err)
	}
	doneTask, err := svc.CreateTask(ctx, domain.CreateTaskInput{Title: "Done Task", Status: "done"})
	if err != nil {
		t.Fatal(err)
	}
	queuedLeaseTask, err := svc.CreateTask(ctx, domain.CreateTaskInput{Title: "Leased Task", Status: "queued"})
	if err != nil {
		t.Fatal(err)
	}
	queuedFreeTask, err := svc.CreateTask(ctx, domain.CreateTaskInput{Title: "Free Task", Status: "queued"})
	if err != nil {
		t.Fatal(err)
	}

	// Insert an active run + live account lease for queuedLeaseTask.
	futureExp := fixedNow.Add(30 * time.Minute).Format(time.RFC3339Nano)
	nowISO := fixedNow.Format(time.RFC3339Nano)
	if _, err := st.DB().ExecContext(
		ctx,
		`INSERT INTO runs (id, task_id, provider, account_id, model, status, created_at, updated_at)
		 VALUES ('run_live_1', ?, 'claude', 'acct-claude-primary', 'claude-sonnet-4-5', 'running', ?, ?)`,
		queuedLeaseTask.Task.ID, nowISO, nowISO,
	); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB().ExecContext(
		ctx,
		`INSERT INTO account_leases (id, account_id, run_id, reserved_at, expires_at, released_at)
		 VALUES ('lease_live_1', 'acct-claude-primary', 'run_live_1', ?, ?, NULL)`,
		nowISO, futureExp,
	); err != nil {
		t.Fatal(err)
	}

	idemKey := "batch-archive-1"
	archiveRes, err := svc.BatchTaskAction(ctx, domain.BatchTaskActionInput{
		Action:         "archive",
		TaskIDs:        []string{approvalTask.Task.ID, blockedTask.Task.ID, queuedLeaseTask.Task.ID, doneTask.Task.ID, "missing_id"},
		IdempotencyKey: &idemKey,
	})
	if err != nil {
		t.Fatalf("BatchTaskAction archive: %v", err)
	}
	if archiveRes.Succeeded != 1 || archiveRes.Failed != 4 {
		t.Fatalf("unexpected archive counts: %+v", archiveRes)
	}
	statusByID := make(map[string]string)
	for _, it := range archiveRes.Items {
		statusByID[it.TaskID] = it.Status
	}
	if statusByID[approvalTask.Task.ID] != "invalid_state" ||
		statusByID[blockedTask.Task.ID] != "invalid_state" ||
		statusByID[queuedLeaseTask.Task.ID] != "invalid_state" ||
		statusByID[doneTask.Task.ID] != "succeeded" ||
		statusByID["missing_id"] != "not_found" {
		t.Fatalf("unexpected archive item results: %+v", statusByID)
	}

	// Idempotency replay returns identical response without re-archiving doneTask as "skipped".
	replayRes, err := svc.BatchTaskAction(ctx, domain.BatchTaskActionInput{
		Action:         "archive",
		TaskIDs:        []string{approvalTask.Task.ID, blockedTask.Task.ID, queuedLeaseTask.Task.ID, doneTask.Task.ID, "missing_id"},
		IdempotencyKey: &idemKey,
	})
	if err != nil {
		t.Fatalf("BatchTaskAction replay: %v", err)
	}
	if replayRes.Succeeded != 1 || replayRes.Skipped != 0 {
		t.Fatalf("expected idempotent replay with succeeded=1 skipped=0, got %+v", replayRes)
	}

	// Retry: failed -> queued, approval -> invalid_state.
	retryRes, err := svc.BatchTaskAction(ctx, domain.BatchTaskActionInput{
		Action:  "retry",
		TaskIDs: []string{failedTask.Task.ID, approvalTask.Task.ID},
	})
	if err != nil {
		t.Fatalf("BatchTaskAction retry: %v", err)
	}
	if retryRes.Succeeded != 1 || retryRes.Failed != 1 {
		t.Fatalf("unexpected retry counts: %+v", retryRes)
	}
	retriedDetail, err := svc.GetTaskDetail(ctx, failedTask.Task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if retriedDetail.Task.Status != "queued" || retriedDetail.Task.NeedsAction {
		t.Fatalf("expected retried task to be queued with needsAction=false, got %+v", retriedDetail.Task)
	}

	// Cancel: blocks blockedTask and queuedLeaseTask; cancels queuedFreeTask.
	cancelRes, err := svc.BatchTaskAction(ctx, domain.BatchTaskActionInput{
		Action:  "cancel",
		TaskIDs: []string{blockedTask.Task.ID, queuedLeaseTask.Task.ID, queuedFreeTask.Task.ID},
	})
	if err != nil {
		t.Fatalf("BatchTaskAction cancel: %v", err)
	}
	if cancelRes.Succeeded != 1 || cancelRes.Failed != 2 {
		t.Fatalf("unexpected cancel counts: %+v", cancelRes)
	}

	// Delete: blocks queuedLeaseTask (active lease); deletes cancelled queuedFreeTask.
	deleteRes, err := svc.BatchTaskAction(ctx, domain.BatchTaskActionInput{
		Action:  "delete",
		TaskIDs: []string{queuedLeaseTask.Task.ID, queuedFreeTask.Task.ID},
	})
	if err != nil {
		t.Fatalf("BatchTaskAction delete: %v", err)
	}
	if deleteRes.Succeeded != 1 || deleteRes.Failed != 1 {
		t.Fatalf("unexpected delete counts: %+v", deleteRes)
	}
	if _, err := svc.GetTaskDetail(ctx, queuedFreeTask.Task.ID); err == nil {
		t.Fatalf("expected deleted task %s to be gone", queuedFreeTask.Task.ID)
	}

	// Invalid action returns ValidationError.
	_, err = svc.BatchTaskAction(ctx, domain.BatchTaskActionInput{
		Action:  "nuke",
		TaskIDs: []string{queuedFreeTask.Task.ID},
	})
	var ve *domain.ValidationError
	if !errors.As(err, &ve) {
		t.Fatalf("expected ValidationError for invalid action, got %v", err)
	}
}

func TestSendConversationMessageRoutingPortfolioAndStartRun(t *testing.T) {
	ctx := context.Background()
	st := openInboxTestStore(t)

	// Insert two projects so GetTaskDetail and routing work with real project rows.
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	for _, p := range []struct {
		id, name, path string
	}{
		{"proj_alpha", "web-alpha", "/tmp/web-alpha"},
		{"proj_beta", "web-beta", "/tmp/web-beta"},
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

	execMock := &mockExecution{}
	routerMock := &mockRouter{
		planFn: func(_ context.Context, in domain.RouteInput) (domain.RoutePlan, error) {
			switch in.Text {
			case "@WebBot @web-alpha fix navbar":
				return domain.RoutePlan{
					Status:     "ready",
					Bot:        &domain.BotProfile{ID: "bot-web", Name: "WebBot", Provider: "claude", Model: "claude-sonnet-4-5"},
					Project:    &domain.ProjectInstance{ID: "proj_alpha", Name: "web-alpha", RealPath: "/tmp/web-alpha"},
					TaskScope:  "project",
					WorkerRole: "worker",
				}, nil
			case "Check all web projects":
				return domain.RoutePlan{
					Status: "ready",
					Bot:    &domain.BotProfile{ID: "bot-supervisor", Name: "Supervisor", Provider: "claude", Model: "claude-sonnet-4-5"},
					WorkerBot: &domain.BotProfile{
						ID: "bot-web-worker", Name: "Web Worker", Provider: "codex", Model: "gpt-5.3-codex",
					},
					TargetProjects: []domain.ProjectInstance{
						{ID: "proj_alpha", Name: "web-alpha", RealPath: "/tmp/web-alpha"},
						{ID: "proj_beta", Name: "web-beta", RealPath: "/tmp/web-beta"},
					},
					TaskScope:  "portfolio",
					WorkerRole: "worker",
				}, nil
			default:
				return domain.RoutePlan{
					Status:     "needs_confirmation",
					Bot:        &domain.BotProfile{ID: "bot-supervisor", Name: "Supervisor"},
					TaskScope:  "global",
					WorkerRole: "worker",
					Candidates: []domain.RouteCandidate{
						{
							Project:    domain.ProjectInstance{ID: "proj_alpha", Name: "web-alpha", RealPath: "/tmp/web-alpha"},
							Score:      0.45,
							Confidence: 0.45,
							Reasons:    []string{"keyword overlap"},
						},
					},
				}, nil
			}
		},
	}

	svc := NewService(st, WithRouter(routerMock), WithExecution(execMock))

	conv, err := svc.CreateConversation(ctx, domain.CreateConversationInput{
		ID:    "conv-test-main",
		Title: "Bot Chat",
		BotID: strPtr("bot-supervisor"),
		Scope: "bot",
	})
	if err != nil {
		t.Fatalf("CreateConversation: %v", err)
	}

	// 1. Single-project ready route -> task_card + auto StartRun
	res1, err := svc.SendConversationMessage(ctx, conv.ID, domain.SendConversationMessageInput{
		Content: "@WebBot @web-alpha fix navbar",
	})
	if err != nil {
		t.Fatalf("SendConversationMessage single: %v", err)
	}
	if res1.RoutePlan.Status != "ready" || res1.Task == nil || res1.Task.PrimaryProjectID == nil || *res1.Task.PrimaryProjectID != "proj_alpha" {
		t.Fatalf("unexpected single route result: %+v", res1)
	}
	if len(res1.Replies) != 1 || res1.Replies[0].Kind != "task_card" || res1.Replies[0].RunID == nil {
		t.Fatalf("expected task_card reply with RunID, got %+v", res1.Replies)
	}

	// 2. Portfolio route -> parent + 2 child tasks + StartRun on both children
	res2, err := svc.SendConversationMessage(ctx, conv.ID, domain.SendConversationMessageInput{
		Content: "Check all web projects",
	})
	if err != nil {
		t.Fatalf("SendConversationMessage portfolio: %v", err)
	}
	if res2.Task == nil || res2.Task.Scope != "portfolio" || len(res2.ChildTasks) != 2 {
		t.Fatalf("expected portfolio parent + 2 child tasks, got task=%+v children=%d", res2.Task, len(res2.ChildTasks))
	}
	detail2, err := svc.GetTaskDetail(ctx, res2.Task.ID)
	if err != nil {
		t.Fatalf("GetTaskDetail portfolio: %v", err)
	}
	if len(detail2.ChildTasks) != 2 || len(detail2.LinkedProjects) != 2 {
		t.Fatalf("expected 2 child tasks and 2 linked projects, got %d/%d", len(detail2.ChildTasks), len(detail2.LinkedProjects))
	}

	// 3. Ambiguous route -> needs_user task + route_confirmation reply, no StartRun!
	execMock.mu.Lock()
	runsBeforeAmbiguous := len(execMock.started)
	execMock.mu.Unlock()

	res3, err := svc.SendConversationMessage(ctx, conv.ID, domain.SendConversationMessageInput{
		Content: "fix something vague",
	})
	if err != nil {
		t.Fatalf("SendConversationMessage ambiguous: %v", err)
	}
	if res3.Task == nil || res3.Task.Status != "needs_user" || !res3.Task.NeedsAction {
		t.Fatalf("expected needs_user task, got %+v", res3.Task)
	}
	if len(res3.Replies) != 1 || res3.Replies[0].Kind != "route_confirmation" {
		t.Fatalf("expected route_confirmation reply, got %+v", res3.Replies)
	}
	if _, ok := res3.Replies[0].Metadata["candidates"]; !ok {
		t.Fatalf("expected candidates metadata on route_confirmation reply: %+v", res3.Replies[0].Metadata)
	}
	execMock.mu.Lock()
	runsAfterAmbiguous := len(execMock.started)
	execMock.mu.Unlock()
	if runsAfterAmbiguous != runsBeforeAmbiguous {
		t.Fatalf("expected no StartRun for ambiguous route, got %d -> %d", runsBeforeAmbiguous, runsAfterAmbiguous)
	}

	// 4. Child task creation & conversation timeline check
	childRes, err := svc.CreateChildTask(ctx, res1.Task.ID, domain.CreateChildTaskInput{
		Title:            "Follow-up test",
		PrimaryProjectID: strPtr("proj_beta"),
	})
	if err != nil {
		t.Fatalf("CreateChildTask: %v", err)
	}
	if childRes.ParentTaskID == nil || *childRes.ParentTaskID != res1.Task.ID {
		t.Fatalf("unexpected child ParentTaskID: %+v", childRes)
	}

	convTL, err := svc.GetConversationTimeline(ctx, conv.ID)
	if err != nil {
		t.Fatalf("GetConversationTimeline: %v", err)
	}
	if len(convTL.Messages) != 6 {
		t.Fatalf("expected 6 messages (3 user + 3 bot), got %d", len(convTL.Messages))
	}

	// 5. Unbound pure Bot chat (bot_chat) does NOT create a needs_user project task!
	routerMock.planFn = func(_ context.Context, _ domain.RouteInput) (domain.RoutePlan, error) {
		noConfirm := false
		return domain.RoutePlan{
			Status:               "ready",
			IntentKind:           "bot_chat",
			Bot:                  &domain.BotProfile{ID: "bot-personal", Name: "PersonalBot"},
			TaskScope:            "bot",
			RequiresConfirmation: &noConfirm,
		}, nil
	}
	resChat, err := svc.SendConversationMessage(ctx, conv.ID, domain.SendConversationMessageInput{
		Content: "Let us discuss our coding guidelines",
	})
	if err != nil {
		t.Fatalf("SendConversationMessage unbound bot chat: %v", err)
	}
	if resChat.Task != nil {
		t.Fatalf("expected Task=nil for unbound bot chat, got %+v", resChat.Task)
	}
	if resChat.Reply == nil || resChat.Reply.Kind != "text" {
		t.Fatalf("expected direct text reply for unbound bot chat, got %+v", resChat.Reply)
	}

	// 5. CreateTask with StartRun=true delegates to ExecutionService and populates TaskDetail timeline.
	createdWithRun, err := svc.CreateTask(ctx, domain.CreateTaskInput{
		Title:            "Direct run task",
		PrimaryProjectID: strPtr("proj_alpha"),
		StartRun:         true,
		Provider:         "claude",
		Model:            "claude-sonnet-4-5",
	})
	if err != nil {
		t.Fatalf("CreateTask StartRun: %v", err)
	}
	if createdWithRun.Run == nil || createdWithRun.Run.ID == "" {
		t.Fatalf("expected started run on CreateTaskResult, got %+v", createdWithRun)
	}
	dt, err := svc.GetTaskDetail(ctx, createdWithRun.Task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(dt.Timeline) == 0 {
		t.Fatalf("expected non-empty timeline on GetTaskDetail")
	}
}

func TestInboxConcurrentRaceSafety(t *testing.T) {
	ctx := context.Background()
	st := openInboxTestStore(t)
	svc := NewService(st)

	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			res, err := svc.CreateTask(ctx, domain.CreateTaskInput{Title: "Concurrent task"})
			if err != nil {
				t.Errorf("concurrent CreateTask %d: %v", idx, err)
				return
			}
			_, _ = svc.MarkTasksRead(ctx, []string{res.Task.ID}, "user-race")
			_, _ = svc.ListInbox(ctx, domain.InboxFilter{Filter: "all"})
		}(i)
	}
	wg.Wait()
}

func strPtr(s string) *string { return &s }
