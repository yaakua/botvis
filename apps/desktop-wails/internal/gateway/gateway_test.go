package gateway

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/auth"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/relay"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/upstream"
)

// mockControlPlane implements domain.ControlPlane in memory with real EventStore/EventBus backing.
type mockControlPlane struct {
	st          *store.Store
	mu          sync.Mutex
	createCalls atomic.Int32
	closed      bool
	tasks       map[string]domain.InboxTask
	artifacts   map[string]domain.ArtifactContent
}

var _ domain.ControlPlane = (*mockControlPlane)(nil)

func newMockControlPlane(st *store.Store) *mockControlPlane {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	return &mockControlPlane{
		st:    st,
		tasks: map[string]domain.InboxTask{},
		artifacts: map[string]domain.ArtifactContent{
			"art-1": {
				Record: domain.ArtifactRecord{
					ID:           "art-1",
					Kind:         "diff",
					MimeType:     "text/x-diff",
					RelativePath: "diff/art-1.patch",
					ByteSize:     10,
					SHA256:       "abc",
					CreatedAt:    now,
				},
				Content: []byte("diff --git"),
			},
		},
	}
}

func (m *mockControlPlane) Close() error {
	m.closed = true
	return nil
}

// DiscoveryService
func (m *mockControlPlane) ListRootGroups(ctx context.Context) ([]domain.ProjectRootGroup, error) {
	return []domain.ProjectRootGroup{{ID: "rg-1", Name: "Workspace", HostID: "local", Path: "/tmp/ws", MaxDepth: 3, ScanMode: "manual_review_then_incremental", Status: "idle", IncludePatterns: []string{}, ExcludePatterns: []string{}}}, nil
}

func (m *mockControlPlane) CreateRootGroup(ctx context.Context, input domain.CreateRootGroupInput) (domain.ProjectRootGroup, error) {
	return domain.ProjectRootGroup{ID: "rg-created", Name: input.Name, HostID: "local", Path: input.Path, MaxDepth: 3, IncludePatterns: []string{}, ExcludePatterns: []string{}, ScanMode: "manual_review_then_incremental", Status: "idle"}, nil
}

func (m *mockControlPlane) DeleteRootGroup(ctx context.Context, rootGroupID string) error {
	if rootGroupID == "missing" {
		return domain.NewNotFoundError("root group %q not found", rootGroupID)
	}
	return nil
}

func (m *mockControlPlane) ScanRootGroup(ctx context.Context, rootGroupID string) (domain.ScanResult, error) {
	return domain.ScanResult{
		RootGroup:            domain.ProjectRootGroup{ID: rootGroupID, Name: "Workspace", HostID: "local", Path: "/tmp/ws", MaxDepth: 3, IncludePatterns: []string{}, ExcludePatterns: []string{}, Status: "idle"},
		Checkpoint:           domain.ScanCheckpoint{RootGroupID: rootGroupID, Status: "completed", Queue: []domain.ScanQueueEntry{}, Errors: []domain.ScanErrorEntry{}},
		Candidates:           []domain.ProjectCandidate{},
		PromotedProjects:     []domain.ProjectInstance{},
		MissingProjectIDs:    []string{},
		ProcessedDirectories: 4,
	}, nil
}

func (m *mockControlPlane) CancelScan(ctx context.Context, rootGroupID string) (domain.CancelScanResult, error) {
	return domain.CancelScanResult{OK: true}, nil
}

func (m *mockControlPlane) ListCandidates(ctx context.Context, rootGroupID string, reviewState string) ([]domain.ProjectCandidate, error) {
	return []domain.ProjectCandidate{{ID: "cand-1", RootGroupID: rootGroupID, RealPath: "/tmp/ws/app", WorkspaceRoot: "/tmp/ws/app", Kind: "web", ProjectKind: "web", Confidence: 0.9, ReviewState: "pending", Fingerprint: "fp1", Evidence: []domain.DetectionEvidence{}, DerivedTags: []string{"web"}}}, nil
}

func (m *mockControlPlane) ConfirmCandidate(ctx context.Context, candidateID string, input domain.ConfirmCandidateInput) (domain.ConfirmCandidateResult, error) {
	proj := domain.ProjectInstance{ID: "proj-1", RootGroupID: "rg-1", HostID: "local", Name: "app", RealPath: "/tmp/ws/app", WorkspaceRoot: "/tmp/ws/app", Kind: "web", Status: "active", DerivedTags: []string{}, UserTags: []string{}, Aliases: []string{}}
	return domain.ConfirmCandidateResult{
		Candidate: domain.ProjectCandidate{ID: candidateID, ReviewState: input.Decision, Evidence: []domain.DetectionEvidence{}, DerivedTags: []string{}},
		Project:   &proj,
	}, nil
}

func (m *mockControlPlane) IgnoreCandidate(ctx context.Context, candidateID string) (domain.ProjectCandidate, error) {
	return domain.ProjectCandidate{ID: candidateID, ReviewState: "ignored", Evidence: []domain.DetectionEvidence{}, DerivedTags: []string{}}, nil
}

func (m *mockControlPlane) SearchProjects(ctx context.Context, filter domain.ProjectSearchFilter) ([]domain.ProjectInstance, error) {
	return []domain.ProjectInstance{{ID: "proj-1", RootGroupID: "rg-1", HostID: "local", Name: "botvis", RealPath: "/tmp/ws/botvis", WorkspaceRoot: "/tmp/ws/botvis", Kind: "web", Status: "active", DerivedTags: []string{"go"}, UserTags: []string{}, Aliases: []string{}}}, nil
}

func (m *mockControlPlane) GetProject(ctx context.Context, projectID string) (*domain.ProjectInstance, error) {
	if projectID == "missing" {
		return nil, domain.NewNotFoundError("project %q not found", projectID)
	}
	return &domain.ProjectInstance{ID: projectID, RootGroupID: "rg-1", HostID: "local", Name: "botvis", RealPath: "/tmp/ws/botvis", WorkspaceRoot: "/tmp/ws/botvis", Kind: "web", Status: "active", DerivedTags: []string{}, UserTags: []string{}, Aliases: []string{}}, nil
}

func (m *mockControlPlane) GetProjectDetail(ctx context.Context, projectID string) (domain.ProjectDetail, error) {
	p, err := m.GetProject(ctx, projectID)
	if err != nil {
		return domain.ProjectDetail{}, err
	}
	return domain.ProjectDetail{Project: *p, HealthObservations: []domain.ProjectHealthObservation{}, Tasks: []domain.InboxTask{}, Sessions: []domain.ProjectSessionRecord{}}, nil
}

func (m *mockControlPlane) UpdateProject(ctx context.Context, projectID string, input domain.UpdateProjectInput) (domain.ProjectInstance, error) {
	p, err := m.GetProject(ctx, projectID)
	if err != nil {
		return domain.ProjectInstance{}, err
	}
	if input.Name != nil {
		p.Name = *input.Name
	}
	return *p, nil
}

func (m *mockControlPlane) GetProjectSessions(ctx context.Context, projectID string, filter domain.ProjectSessionsFilter) (domain.ProjectSessionsResult, error) {
	return domain.ProjectSessionsResult{ProjectID: projectID, Sessions: []domain.ProjectSessionRecord{}, Conversations: []domain.ProjectSessionRecord{}, Tasks: []domain.InboxTask{}, Runs: []domain.Run{}}, nil
}

func (m *mockControlPlane) ListProjectHealth(ctx context.Context, projectID string, limit int) ([]domain.ProjectHealthObservation, error) {
	return []domain.ProjectHealthObservation{{ProjectID: projectID, Source: "git", HealthStatus: "healthy"}}, nil
}

func (m *mockControlPlane) CheckProjectHealth(ctx context.Context, projectID string) (domain.CheckProjectHealthResult, error) {
	obs := domain.ProjectHealthObservation{ProjectID: projectID, Source: "git", HealthStatus: "healthy"}
	return domain.CheckProjectHealthResult{Observation: obs, Observations: []domain.ProjectHealthObservation{obs}}, nil
}

func defaultBotScopePtr() *domain.BotProjectScope {
	s := domain.DefaultBotProjectScope()
	return &s
}

func defaultBotPolicyPtr() *domain.BotMemoryPolicy {
	p := domain.DefaultBotMemoryPolicy()
	return &p
}

// RouterService
func (m *mockControlPlane) ListBots(ctx context.Context) ([]domain.BotProfile, error) {
	return []domain.BotProfile{}, nil
}

func (m *mockControlPlane) GetBot(ctx context.Context, botID string) (*domain.BotProfile, error) {
	if botID == "missing" {
		return nil, nil
	}
	return &domain.BotProfile{
		ID:           botID,
		Name:         "Custom Bot",
		Enabled:      true,
		ProjectScope: defaultBotScopePtr(),
		MemoryPolicy: defaultBotPolicyPtr(),
	}, nil
}

func (m *mockControlPlane) CreateBot(ctx context.Context, input domain.CreateBotInput) (domain.BotProfile, error) {
	id := input.ID
	if id == "" {
		id = "bot-created"
	}
	return domain.BotProfile{
		ID:           id,
		Name:         input.Name,
		Enabled:      true,
		Instructions: input.Instructions,
		ProjectScope: defaultBotScopePtr(),
		MemoryPolicy: defaultBotPolicyPtr(),
	}, nil
}

func (m *mockControlPlane) UpdateBot(ctx context.Context, botID string, input domain.UpdateBotInput) (domain.BotProfile, error) {
	name := "Custom Bot"
	if input.Name != nil {
		name = *input.Name
	}
	return domain.BotProfile{
		ID:           botID,
		Name:         name,
		Enabled:      true,
		ProjectScope: defaultBotScopePtr(),
		MemoryPolicy: defaultBotPolicyPtr(),
	}, nil
}

func (m *mockControlPlane) SaveBot(ctx context.Context, bot domain.BotProfile) (domain.BotProfile, error) {
	return bot, nil
}

func (m *mockControlPlane) DeleteBot(ctx context.Context, botID string) error {
	if botID == "missing" {
		return domain.NewNotFoundError("bot %q not found", botID)
	}
	return nil
}

func (m *mockControlPlane) ListBotTemplates(ctx context.Context) []domain.BotTemplate {
	return store.BotTemplates()
}

func (m *mockControlPlane) ResolveBotProjects(ctx context.Context, botID string) (domain.BotManagedProjectsResult, error) {
	return domain.BotManagedProjectsResult{
		BotID:        botID,
		ProjectScope: domain.DefaultBotProjectScope(),
		Projects:     []domain.ProjectInstance{},
	}, nil
}

func (m *mockControlPlane) ListBotRoster(ctx context.Context) ([]domain.BotRosterItem, error) {
	return []domain.BotRosterItem{}, nil
}

func (m *mockControlPlane) SyncReadLater(context.Context, domain.ReadLaterSyncInput) (domain.ReadLaterSyncResult, error) {
	return domain.ReadLaterSyncResult{}, nil
}
func (m *mockControlPlane) GetBotSidebarPreferences(ctx context.Context) (domain.BotSidebarPreferences, error) {
	return domain.BotSidebarPreferences{
		PinnedBotIDs: []string{"bot-default"},
		Layout: domain.BotSidebarLayout{
			Groups:       []domain.BotSidebarGroup{},
			BotGroupByID: map[string]string{},
			BotOrder:     []string{},
		},
	}, nil
}

func (m *mockControlPlane) UpdateBotSidebarPreferences(ctx context.Context, input domain.UpdateBotSidebarPreferencesInput) (domain.BotSidebarPreferences, error) {
	pinned := []string{"bot-default"}
	if input.PinnedBotIDs != nil {
		pinned = *input.PinnedBotIDs
	}
	layout := domain.BotSidebarLayout{
		Groups:       []domain.BotSidebarGroup{},
		BotGroupByID: map[string]string{},
		BotOrder:     []string{},
	}
	if input.Layout != nil {
		layout = *input.Layout
	}
	ts := "2026-12-09T02:45:00.000Z"
	return domain.BotSidebarPreferences{
		PinnedBotIDs: pinned,
		Layout:       layout,
		UpdatedAt:    &ts,
	}, nil
}

func (m *mockControlPlane) MarkBotRead(ctx context.Context, botID string, input domain.MarkBotReadInput) (domain.MarkBotReadResult, error) {
	readAt := "2026-12-09T02:45:00.000Z"
	if input.ReadAt != nil && *input.ReadAt != "" {
		readAt = *input.ReadAt
	}
	return domain.MarkBotReadResult{
		BotID:               botID,
		LastReadAt:          &readAt,
		HasUnreadCompletion: input.Unread,
	}, nil
}

func (m *mockControlPlane) GetBotActivity(ctx context.Context, botID string) (domain.BotActivity, error) {
	return domain.BotActivity{
		Bot: domain.BotRosterItem{BotProfile: domain.BotProfile{
			ID:           botID,
			Name:         "Custom Bot",
			Enabled:      true,
			ProjectScope: defaultBotScopePtr(),
			MemoryPolicy: defaultBotPolicyPtr(),
		}},
		Tasks:           []domain.Task{},
		Runs:            []domain.Run{},
		Approvals:       []domain.ApprovalRequest{},
		Conversations:   []domain.Conversation{},
		Memories:        []domain.BotMemoryEntry{},
		Skills:          []domain.BotSkill{},
		Proposals:       []domain.MemoryProposal{},
		Schedules:       []domain.Schedule{},
		ManagedProjects: []domain.ProjectInstance{},
	}, nil
}

func (m *mockControlPlane) PlanRoute(ctx context.Context, input domain.RouteInput) (domain.RoutePlan, error) {
	return domain.RoutePlan{Status: "ready", TaskScope: "global", WorkerRole: "supervisor", Candidates: []domain.RouteCandidate{}, Reasons: []string{"matched"}}, nil
}

func (m *mockControlPlane) RouteTask(ctx context.Context, taskID string, input domain.RouteTaskInput) (domain.RouteTaskResult, error) {
	return domain.RouteTaskResult{
		Task:      domain.InboxTask{Task: domain.Task{ID: taskID, Title: "Routed", Status: "queued", PrimaryProjectID: &input.ProjectID}},
		RoutePlan: domain.RoutePlan{Status: "ready", TaskScope: "project", WorkerRole: "worker", Candidates: []domain.RouteCandidate{}, Reasons: []string{"routed"}},
	}, nil
}

// InboxService
func (m *mockControlPlane) ListConversations(ctx context.Context, filter domain.ConversationFilter) ([]domain.Conversation, error) {
	return []domain.Conversation{{ID: "conv-supervisor", Title: "Supervisor Command Center", Scope: "global"}}, nil
}

func (m *mockControlPlane) GetConversation(ctx context.Context, conversationID string) (domain.Conversation, error) {
	return domain.Conversation{ID: conversationID, Title: "Supervisor Command Center", Scope: "global"}, nil
}

func (m *mockControlPlane) CreateConversation(ctx context.Context, input domain.CreateConversationInput) (domain.Conversation, error) {
	return domain.Conversation{ID: "conv-new", Title: input.Title, Scope: "global", BotID: input.BotID, ProjectID: input.ProjectID}, nil
}

func (m *mockControlPlane) ArchiveConversation(ctx context.Context, conversationID string) (domain.Conversation, error) {
	now := "2026-01-01T00:00:00Z"
	return domain.Conversation{ID: conversationID, Title: "Archived", Scope: "global", ArchivedAt: &now}, nil
}

func (m *mockControlPlane) UnarchiveConversation(ctx context.Context, conversationID string) (domain.Conversation, error) {
	return domain.Conversation{ID: conversationID, Title: "Restored", Scope: "global"}, nil
}

func (m *mockControlPlane) BulkArchiveConversations(ctx context.Context, input domain.BulkArchiveConversationsInput) (domain.BulkArchiveConversationsResult, error) {
	return domain.BulkArchiveConversationsResult{ArchivedCount: 0, ArchivedIDs: []string{}, Conversations: []domain.Conversation{}}, nil
}

func (m *mockControlPlane) GetConversationMaintenanceStatus(ctx context.Context) (domain.ConversationMaintenanceStatus, error) {
	return domain.ConversationMaintenanceStatus{}, nil
}

func (m *mockControlPlane) RunConversationMaintenance(ctx context.Context, input domain.RunConversationMaintenanceInput) (domain.ConversationMaintenanceReport, error) {
	return domain.ConversationMaintenanceReport{Trigger: "manual"}, nil
}

func (m *mockControlPlane) SendConversationMessage(ctx context.Context, conversationID string, input domain.SendConversationMessageInput) (domain.SendMessageResult, error) {
	msg := domain.ConversationMessage{ID: "msg-1", ConversationID: conversationID, SenderType: "user", SenderID: "local-user", Kind: "text", Content: input.Content}
	task := domain.Task{ID: "task-from-msg", Title: input.Content, Status: "queued"}
	return domain.SendMessageResult{
		Message:    msg,
		Replies:    []domain.ConversationMessage{{ID: "msg-2", ConversationID: conversationID, SenderType: "bot", SenderID: "bot-supervisor", Kind: "task_card", Content: "Routed"}},
		RoutePlan:  domain.RoutePlan{Status: "ready", TaskScope: "global", Candidates: []domain.RouteCandidate{}, Reasons: []string{}},
		Task:       &task,
		ChildTasks: []domain.Task{},
		Timeline:   []domain.ConversationMessage{msg},
	}, nil
}

func (m *mockControlPlane) GetConversationTimeline(ctx context.Context, conversationID string) (domain.ConversationTimeline, error) {
	return domain.ConversationTimeline{
		Conversation: domain.Conversation{ID: conversationID, Title: "Supervisor Command Center", Scope: "global"},
		Timeline:     []domain.ConversationMessage{},
		Messages:     []domain.ConversationMessage{},
		RunEvents:    []domain.RunEvent{},
	}, nil
}

func (m *mockControlPlane) ListTasks(ctx context.Context, filter domain.InboxFilter) ([]domain.InboxTask, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]domain.InboxTask, 0, len(m.tasks))
	for _, t := range m.tasks {
		out = append(out, t)
	}
	return out, nil
}

func (m *mockControlPlane) ListInbox(ctx context.Context, filter domain.InboxFilter) ([]domain.InboxTask, error) {
	return m.ListTasks(ctx, filter)
}

func (m *mockControlPlane) CreateTask(ctx context.Context, input domain.CreateTaskInput) (domain.CreateTaskResult, error) {
	n := m.createCalls.Add(1)
	id := "task-" + string(rune('0'+n))
	if input.ID != "" {
		id = input.ID
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	t := domain.InboxTask{
		Task: domain.Task{
			ID:        id,
			Title:     input.Title,
			Scope:     "global",
			Source:    "manual",
			Status:    "queued",
			Priority:  "normal",
			CreatedAt: now,
			UpdatedAt: now,
		},
		LinkedProjectIds: []string{},
	}
	m.mu.Lock()
	m.tasks[id] = t
	m.mu.Unlock()
	_, _ = m.st.Events().Append(ctx, "task", id, "task.created", map[string]any{"title": input.Title})
	return domain.CreateTaskResult{Task: t}, nil
}

func (m *mockControlPlane) CreateChildTask(ctx context.Context, parentTaskID string, input domain.CreateChildTaskInput) (domain.InboxTask, error) {
	return domain.InboxTask{Task: domain.Task{ID: "child-1", Title: input.Title, ParentTaskID: &parentTaskID, Status: "queued"}, LinkedProjectIds: []string{}}, nil
}

func (m *mockControlPlane) MarkTasksRead(ctx context.Context, taskIDs []string, userID string) ([]domain.TaskReadReceipt, error) {
	return []domain.TaskReadReceipt{{TaskID: taskIDs[0], UserID: userID, ReadAt: time.Now().UTC().Format(time.RFC3339Nano)}}, nil
}

func (m *mockControlPlane) BatchTaskAction(ctx context.Context, input domain.BatchTaskActionInput) (domain.BatchTaskResult, error) {
	return domain.BatchTaskResult{Action: input.Action, Total: len(input.TaskIDs), Succeeded: len(input.TaskIDs), Items: []domain.BatchTaskItemResult{}}, nil
}

func (m *mockControlPlane) ResolveTaskProposal(ctx context.Context, taskID string, input domain.ResolveTaskProposalInput) (domain.ResolveTaskProposalResult, error) {
	status := "done"
	needsAction := false
	if input.Decision == "dismiss" {
		status = "cancelled"
	} else if input.Decision == "reopen" {
		status = "idea"
		needsAction = true
	}
	return domain.ResolveTaskProposalResult{
		Task:     domain.InboxTask{Task: domain.Task{ID: taskID, Title: "Proposal", Status: status, NeedsAction: needsAction}, LinkedProjectIds: []string{}},
		Decision: input.Decision,
	}, nil
}

func (m *mockControlPlane) GetTaskDetail(ctx context.Context, taskID string) (domain.TaskDetail, error) {
	if taskID == "missing" {
		return domain.TaskDetail{}, domain.NewNotFoundError("task %q not found", taskID)
	}
	if taskID == "conflict" {
		return domain.TaskDetail{}, &domain.WorktreeLeaseConflictError{ProjectID: "p1", WorktreeID: "wt1", ConflictingRunID: "r1"}
	}
	return domain.TaskDetail{
		Task:           domain.InboxTask{Task: domain.Task{ID: taskID, Title: "Task", Status: "queued"}, LinkedProjectIds: []string{}},
		ChildTasks:     []domain.Task{},
		LinkedProjects: []domain.LinkedProjectDetail{},
		Runs:           []domain.Run{},
		Handoffs:       []domain.HandoffRecord{},
		Approvals:      []domain.ApprovalRequest{},
		Timeline:       []domain.TimelineEntry{},
	}, nil
}

// SchedulerService
func (m *mockControlPlane) ListSchedules(ctx context.Context) ([]domain.Schedule, error) {
	return []domain.Schedule{{ID: "sched-1", Name: "Nightly", Cron: "0 0 * * *", Timezone: "UTC", Enabled: true, TargetScope: "portfolio", ProjectScopeMode: "inherit_bot", TargetProjectIDs: []string{}, FilterTags: []string{}, BotID: "bot-1"}}, nil
}

func (m *mockControlPlane) ListBotSchedules(ctx context.Context, botID string) ([]domain.Schedule, error) {
	return []domain.Schedule{{ID: "sched-1", Name: "Nightly", Cron: "0 0 * * *", Timezone: "UTC", Enabled: true, TargetScope: "portfolio", ProjectScopeMode: "inherit_bot", TargetProjectIDs: []string{}, FilterTags: []string{}, BotID: botID}}, nil
}

func (m *mockControlPlane) CreateSchedule(ctx context.Context, input domain.CreateScheduleInput) (domain.Schedule, error) {
	return domain.Schedule{ID: "sched-new", Name: input.Name, PromptTemplate: input.PromptTemplate, Cron: input.Cron, Timezone: "UTC", Enabled: true, TargetScope: "portfolio", ProjectScopeMode: "inherit_bot", TargetProjectIDs: []string{}, FilterTags: []string{}, BotID: input.BotID}, nil
}

func (m *mockControlPlane) UpdateSchedule(ctx context.Context, scheduleID string, input domain.UpdateScheduleInput) (domain.Schedule, error) {
	return domain.Schedule{ID: scheduleID, Name: "Updated", Cron: "0 * * * *", TargetProjectIDs: []string{}, FilterTags: []string{}}, nil
}

func (m *mockControlPlane) DeleteSchedule(ctx context.Context, scheduleID string) error {
	return nil
}

func (m *mockControlPlane) TriggerSchedule(ctx context.Context, scheduleID string, input domain.TriggerScheduleInput) (domain.TriggerScheduleResult, error) {
	root := domain.Task{ID: "task-sched", Title: "Triggered", Status: "queued"}
	return domain.TriggerScheduleResult{
		Occurrence: domain.ScheduleOccurrence{ID: "occ-1", ScheduleID: scheduleID, RootTaskID: root.ID, Status: "completed"},
		Task:       &root,
		RootTask:   &root,
		ChildTasks: []domain.Task{},
	}, nil
}

func (m *mockControlPlane) ListScheduleOccurrences(ctx context.Context, scheduleID string, limit int) ([]domain.ScheduleOccurrence, error) {
	return []domain.ScheduleOccurrence{{ID: "occ-1", ScheduleID: scheduleID, RootTaskID: "task-sched", Status: "completed"}}, nil
}

func (m *mockControlPlane) ListScheduleOccurrencesQuery(ctx context.Context, query domain.ScheduleOccurrenceQuery) ([]domain.ScheduleOccurrence, error) {
	return m.ListScheduleOccurrences(ctx, query.ScheduleID, query.Limit)
}

func (m *mockControlPlane) UpdateOccurrenceStatus(ctx context.Context, occurrenceID string, status string, errMsg *string) (domain.ScheduleOccurrence, error) {
	return domain.ScheduleOccurrence{ID: occurrenceID, ScheduleID: "sched-1", RootTaskID: "task-sched", Status: status, Error: errMsg}, nil
}

func (m *mockControlPlane) DeleteScheduleOccurrence(ctx context.Context, occurrenceID string) error {
	return nil
}

// ExecutionService
func (m *mockControlPlane) ListProviders(ctx context.Context) ([]domain.ProviderInfo, error) {
	return []domain.ProviderInfo{{ID: "local", Name: "Local Deterministic", Available: true, Authenticated: true, Installed: true, Models: []string{"local-deterministic-v1"}, Capabilities: []string{"read"}, Source: "botvis"}}, nil
}

func (m *mockControlPlane) ListAccounts(ctx context.Context, provider string) ([]domain.AgentAccount, error) {
	return []domain.AgentAccount{{ID: "acct-1", Provider: "claude", DisplayName: "Claude", CredentialRef: "keychain://botvis/claude/primary", HostID: "local", Enabled: true, Health: "healthy", MaxConcurrentRuns: 3, Models: []string{}}}, nil
}

func (m *mockControlPlane) RegisterAccount(ctx context.Context, input domain.RegisterAccountInput) (domain.AgentAccount, error) {
	return domain.AgentAccount{ID: "acct-new", Provider: input.Provider, DisplayName: input.DisplayName, CredentialRef: input.CredentialRef, HostID: "local", Enabled: true, Health: "healthy", MaxConcurrentRuns: input.MaxConcurrentRuns, Models: []string{}}, nil
}

func (m *mockControlPlane) CheckAccountHealth(ctx context.Context, accountID string) (domain.AccountHealthCheckResult, error) {
	return domain.AccountHealthCheckResult{Report: domain.AccountHealthCheckReport{AccountID: accountID, Provider: "claude", Health: "healthy", CredentialPresent: true}}, nil
}

func (m *mockControlPlane) GetUsageSummary(ctx context.Context) (domain.UsageSummary, error) {
	return domain.UsageSummary{TotalRuns: 1, Accounts: []domain.AgentAccount{}, Leases: []domain.AccountLease{}, QuotaSnapshots: []domain.QuotaSnapshot{}, ByProvider: []domain.ProviderUsageBucket{}, Budgets: []domain.BudgetPolicy{}}, nil
}

func (m *mockControlPlane) GetAccountUsage(ctx context.Context, accountID string) (domain.AccountUsageResult, error) {
	return domain.AccountUsageResult{Usage: domain.AccountUsageSummary{AccountID: accountID, LatestQuotas: []domain.QuotaSnapshot{}, Entries: []domain.UsageLedgerEntry{}}, QuotaSnapshots: []domain.QuotaSnapshot{}, Leases: []domain.AccountLease{}}, nil
}

func (m *mockControlPlane) ReserveAccountLease(ctx context.Context, runID string, input domain.ReserveLeaseInput) (domain.AccountLease, error) {
	return domain.AccountLease{ID: "lease-1", AccountID: input.AccountID, RunID: runID}, nil
}

func (m *mockControlPlane) ReleaseAccountLease(ctx context.Context, leaseID string) (*domain.AccountLease, error) {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	return &domain.AccountLease{ID: leaseID, ReleasedAt: &now}, nil
}

func (m *mockControlPlane) StartRun(ctx context.Context, input domain.StartRunInput) (domain.StartRunResult, error) {
	return domain.StartRunResult{
		Run:            domain.Run{ID: "run-1", TaskID: input.TaskID, Provider: "claude", AccountID: "acct-1", Model: "claude-sonnet-4-5", Status: "running"},
		AccountLease:   domain.AccountLease{ID: "lease-1", AccountID: "acct-1", RunID: "run-1"},
		Events:         []domain.RunEvent{},
		BudgetWarnings: []string{},
	}, nil
}

func (m *mockControlPlane) GetRun(ctx context.Context, runID string) (*domain.Run, error) {
	return &domain.Run{ID: runID, Status: "running"}, nil
}

func (m *mockControlPlane) ListRuns(ctx context.Context, taskID string) ([]domain.Run, error) {
	return []domain.Run{}, nil
}

func (m *mockControlPlane) PauseRun(ctx context.Context, runID string) (domain.Run, error) {
	return domain.Run{ID: runID, Status: "paused"}, nil
}

func (m *mockControlPlane) ResumeRun(ctx context.Context, runID string, prompt string) (domain.Run, error) {
	return domain.Run{ID: runID, Status: "running"}, nil
}

func (m *mockControlPlane) CancelRun(ctx context.Context, runID string, reason string) (domain.Run, error) {
	return domain.Run{ID: runID, Status: "cancelled"}, nil
}

func (m *mockControlPlane) ListTaskHandoffs(ctx context.Context, taskID string) ([]domain.HandoffRecord, error) {
	return []domain.HandoffRecord{}, nil
}

func (m *mockControlPlane) CreateTaskHandoff(ctx context.Context, taskID string, input domain.CreateHandoffInput) (domain.HandoffResult, error) {
	return domain.HandoffResult{
		Handoff:   domain.HandoffRecord{ID: "hoff-1", TaskID: taskID, SourceRunID: "run-1", TargetProvider: input.TargetProvider, Status: "completed"},
		SourceRun: domain.Run{ID: "run-1", TaskID: taskID, Status: "completed"},
	}, nil
}

// GovernanceService
func (m *mockControlPlane) ListApprovals(ctx context.Context, filter domain.ApprovalFilter) ([]domain.ApprovalRequest, error) {
	return []domain.ApprovalRequest{{ID: "apr-1", TaskID: "task-1", Action: "deploy", RiskLevel: "high", Status: "pending", Summary: "Deploy prod"}}, nil
}

func (m *mockControlPlane) CreateApproval(ctx context.Context, input domain.CreateApprovalInput) (domain.ApprovalRequest, error) {
	return domain.ApprovalRequest{ID: "apr-new", TaskID: input.TaskID, Actor: input.Actor, Action: input.Action, RiskLevel: "high", Status: "pending", Summary: input.Summary}, nil
}

func (m *mockControlPlane) DecideApproval(ctx context.Context, approvalID string, input domain.DecideApprovalInput) (domain.DecideApprovalResult, error) {
	return domain.DecideApprovalResult{
		Approval: domain.ApprovalRequest{ID: approvalID, Status: input.Decision, DecidedBy: &input.DecidedBy},
	}, nil
}

func (m *mockControlPlane) ListAuditRecords(ctx context.Context, filter domain.AuditFilter) ([]domain.AuditRecord, error) {
	return []domain.AuditRecord{{ID: "aud-1", Actor: "local-user", Action: "task.create", ToolCalls: []string{}}}, nil
}

func (m *mockControlPlane) ListMemories(ctx context.Context, filter domain.MemoryFilter) ([]domain.BotMemoryEntry, error) {
	return []domain.BotMemoryEntry{}, nil
}

func (m *mockControlPlane) SaveMemory(ctx context.Context, input domain.SaveMemoryInput) (domain.BotMemoryEntry, error) {
	return domain.BotMemoryEntry{ID: "mem-1", BotID: input.BotID, Scope: input.Scope, ContentRef: input.ContentRef, Content: input.Content, Status: "active"}, nil
}

func (m *mockControlPlane) UpdateMemory(ctx context.Context, botID string, memoryID string, input domain.UpdateMemoryInput) (domain.BotMemoryEntry, error) {
	return domain.BotMemoryEntry{ID: memoryID, BotID: botID, Scope: "bot", Status: "active"}, nil
}

func (m *mockControlPlane) DeleteMemory(ctx context.Context, botID string, memoryID string) error {
	return nil
}

func (m *mockControlPlane) AutoRecordRoutineMemory(ctx context.Context, bot domain.BotProfile, input domain.SaveMemoryInput) (*domain.BotMemoryEntry, *domain.MemoryProposal, error) {
	return nil, nil, nil
}

func (m *mockControlPlane) ListMemoryProposals(ctx context.Context, botID string, status string) ([]domain.MemoryProposal, error) {
	return []domain.MemoryProposal{}, nil
}

func (m *mockControlPlane) CreateMemoryProposal(ctx context.Context, botID string, input domain.CreateMemoryProposalInput) (domain.MemoryProposal, error) {
	return domain.MemoryProposal{ID: "prop-1", BotID: botID, Action: input.Action, TargetScope: input.TargetScope, ProposedContent: input.ProposedContent, Status: "pending"}, nil
}

func (m *mockControlPlane) ResolveMemoryProposal(ctx context.Context, botID string, proposalID string, input domain.ResolveMemoryProposalInput) (domain.ResolveMemoryProposalResult, error) {
	return domain.ResolveMemoryProposalResult{
		Proposal: domain.MemoryProposal{ID: proposalID, BotID: botID, Status: "accepted"},
	}, nil
}

func (m *mockControlPlane) ListSkills(ctx context.Context, botID string) ([]domain.BotSkill, error) {
	return []domain.BotSkill{}, nil
}

func (m *mockControlPlane) CreateSkill(ctx context.Context, botID string, input domain.CreateSkillInput) (domain.BotSkill, error) {
	return domain.BotSkill{ID: "skill-1", BotID: botID, Name: input.Name, Content: input.Content, Enabled: true, Triggers: []string{}, Parameters: map[string]string{}, SecretRefs: []string{}}, nil
}

func (m *mockControlPlane) UpdateSkill(ctx context.Context, botID string, skillID string, input domain.UpdateSkillInput) (domain.BotSkill, error) {
	return domain.BotSkill{ID: skillID, BotID: botID, Name: "Updated Skill", Enabled: true, Triggers: []string{}, Parameters: map[string]string{}, SecretRefs: []string{}}, nil
}

func (m *mockControlPlane) DeleteSkill(ctx context.Context, botID string, skillID string) error {
	return nil
}

func (m *mockControlPlane) AssembleBotContext(ctx context.Context, botID string, input domain.AssembleContextInput) (domain.AssembledBotContext, error) {
	return domain.AssembledBotContext{
		BotID:                botID,
		PrecedenceOrder:      []string{"guardrails", "current_turn_and_conversation", "project_memory", "skill", "bot_memory"},
		BotMemories:          []domain.BotMemoryEntry{},
		ProjectMemories:      []domain.BotMemoryEntry{},
		ConversationMemories: []domain.BotMemoryEntry{},
		TaskMemories:         []domain.BotMemoryEntry{},
		Skills:               []domain.BotSkill{},
		AutoOverrideNotes:    []string{},
		Conflicts:            []domain.ContextConflict{},
	}, nil
}

func (m *mockControlPlane) ResolveContextConflict(ctx context.Context, botID string, input domain.ResolveConflictInput) (domain.ResolveConflictResult, error) {
	return domain.ResolveConflictResult{OK: true, Choice: input.Choice}, nil
}

func (m *mockControlPlane) GetExternalDataDirStatus(ctx context.Context) (domain.ExternalDataDirStatus, error) {
	return domain.ExternalDataDirStatus{
		DataDir:       "/tmp/botvis",
		Source:        "cli_arg",
		UpgradeSafe:   true,
		SchemaVersion: 2,
	}, nil
}

func (m *mockControlPlane) ExportMigrationBundle(ctx context.Context) (domain.ExportMigrationResult, error) {
	return domain.ExportMigrationResult{
		Filename: "botvis-migration.json",
		Bundle: domain.MigrationAssetBundle{
			Format:                   "botvis-migration-v1",
			SchemaVersion:            2,
			ExcludedPlaintextSecrets: true,
		},
	}, nil
}

func (m *mockControlPlane) ImportMigrationBundle(ctx context.Context, input domain.ImportMigrationInput) (domain.MigrationImportReport, error) {
	return domain.MigrationImportReport{
		ImportedAt:        time.Now().UTC().Format(time.RFC3339Nano),
		MissingProjects:   []string{},
		MissingSecretRefs: []string{},
		Warnings:          []string{},
	}, nil
}

// VaultService
func (m *mockControlPlane) ListSecrets(ctx context.Context, filter domain.SecretFilter) ([]domain.SecretMetadata, error) {
	return []domain.SecretMetadata{}, nil
}

func (m *mockControlPlane) CreateSecret(ctx context.Context, input domain.CreateSecretInput) (domain.SecretMetadata, error) {
	return domain.SecretMetadata{ID: "sec-1", Key: input.Key, SecretRef: "vault://global/" + input.Key, Label: input.Label, Kind: "api_key", Scope: "global", AllowedBotIDs: []string{}, AllowedSkillIDs: []string{}}, nil
}

func (m *mockControlPlane) UpdateSecret(ctx context.Context, secretID string, input domain.UpdateSecretInput) (domain.SecretMetadata, error) {
	return domain.SecretMetadata{ID: secretID, Key: "API_KEY", SecretRef: "vault://global/API_KEY", AllowedBotIDs: []string{}, AllowedSkillIDs: []string{}}, nil
}

func (m *mockControlPlane) DeleteSecret(ctx context.Context, secretID string) error {
	return nil
}

func (m *mockControlPlane) ListSecretAccessLogs(ctx context.Context, secretID string, limit int) ([]domain.SecretAccessLog, error) {
	return []domain.SecretAccessLog{}, nil
}

func (m *mockControlPlane) ExportVault(ctx context.Context, passphrase string) (domain.ExportVaultResult, error) {
	return domain.ExportVaultResult{
		Filename: "botvis-secrets.botvis-vault.enc",
		Envelope: domain.VaultExportEnvelope{Format: "botvis-vault-enc-v1", KDF: "scrypt"},
	}, nil
}

func (m *mockControlPlane) PreviewImportVault(ctx context.Context, input domain.ImportVaultInput) (domain.VaultImportPreview, error) {
	return domain.VaultImportPreview{Format: input.Format, Items: []domain.VaultImportPreviewItem{}, Warnings: []string{}}, nil
}

func (m *mockControlPlane) ImportVault(ctx context.Context, input domain.ImportVaultInput) (domain.VaultImportResult, error) {
	return domain.VaultImportResult{Format: input.Format, Strategy: input.Strategy, Items: []domain.VaultImportPreviewItem{}, Warnings: []string{}}, nil
}

func (m *mockControlPlane) DiscoverKeychainSecrets(ctx context.Context, filter domain.KeychainDiscoverFilter) (domain.KeychainDiscoverResult, error) {
	return domain.KeychainDiscoverResult{Supported: true, Platform: "darwin", Candidates: []domain.KeychainSecretCandidate{}, Warnings: []string{}}, nil
}

func (m *mockControlPlane) ImportKeychainSecrets(ctx context.Context, input domain.KeychainImportInput) (domain.VaultImportResult, error) {
	return domain.VaultImportResult{Format: "keychain", Strategy: input.Strategy, Imported: len(input.Items), Items: []domain.VaultImportPreviewItem{}, Warnings: []string{}}, nil
}

func (m *mockControlPlane) ListEvents(ctx context.Context, filter domain.EventFilter) ([]domain.DomainEvent, error) {
	return m.st.Events().List(ctx, filter)
}

func (m *mockControlPlane) SubscribeEvents(ctx context.Context) (<-chan domain.DomainEvent, func()) {
	return m.st.Events().Subscribe()
}

func (m *mockControlPlane) ListNotifications(ctx context.Context) ([]domain.NotificationItem, error) {
	return []domain.NotificationItem{}, nil
}

func (m *mockControlPlane) RebuildProjections(ctx context.Context) (domain.RebuildProjectionsResult, error) {
	return domain.RebuildProjectionsResult{OK: true, ReplayedEvents: 3, Tasks: 1, Message: "ok"}, nil
}

func (m *mockControlPlane) ExportBackup(ctx context.Context) (domain.BackupBundle, error) {
	return domain.BackupBundle{SchemaVersion: 1, Format: "botvis-backup-v1", ExportedAt: time.Now().UTC().Format(time.RFC3339Nano)}, nil
}

func (m *mockControlPlane) RestoreBackup(ctx context.Context, bundle domain.BackupBundle, opts domain.RestoreBackupOptions) (domain.RestoreReport, error) {
	return domain.RestoreReport{RestoredAt: time.Now().UTC().Format(time.RFC3339Nano), RestoredTasks: 1}, nil
}

func (m *mockControlPlane) GetArtifact(ctx context.Context, artifactID string) (domain.ArtifactContent, error) {
	art, ok := m.artifacts[artifactID]
	if !ok {
		return domain.ArtifactContent{}, domain.NewNotFoundError("artifact %q not found", artifactID)
	}
	return art, nil
}

func newTestGateway(t *testing.T, sup *upstream.Supervisor) (*Server, *store.Store, *auth.Service, *relay.Service, *mockControlPlane) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(context.Background(), store.Options{
		DBPath:       filepath.Join(dir, "gateway-test.db"),
		ArtifactsDir: filepath.Join(dir, "artifacts"),
	})
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	authSvc := auth.NewService(st, "gateway-test-secret")
	relaySvc := relay.NewService(st, relay.ManagerOptions{
		InitialBackoff:    10 * time.Millisecond,
		MaxBackoff:        50 * time.Millisecond,
		HeartbeatInterval: 200 * time.Millisecond,
	})
	cp := newMockControlPlane(st)

	cfg := config.Config{
		BaseDir:    dir,
		Host:       "127.0.0.1",
		Port:       0,
		Standalone: sup == nil || sup.Status().Mode == "standalone",
	}

	srv := NewServer(Options{
		ControlPlane: cp,
		Store:        st,
		Auth:         authSvc,
		Relay:        relaySvc,
		Upstream:     sup,
		Cfg:          cfg,
		PingInterval: 50 * time.Millisecond,
	})
	return srv, st, authSvc, relaySvc, cp
}

func doJSONReq(t *testing.T, handler http.Handler, method, path string, token string, body any, extraHeaders ...map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal request body: %v", err)
		}
		reader = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, reader)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for _, hdrs := range extraHeaders {
		for k, v := range hdrs {
			req.Header.Set(k, v)
		}
	}
	rr := httptest.NewRecorder()
	handler.ServeHTTP(rr, req)
	return rr
}

func TestGatewayBotvisRoutesIdempotencyAndErrors(t *testing.T) {
	srv, _, authSvc, _, cp := newTestGateway(t, nil)
	h := srv.Handler()
	adminTok := authSvc.CurrentBootstrapToken()

	// 1. Idempotency replay on POST /tasks
	headers := map[string]string{"Idempotency-Key": "idem-create-task-1", "X-Request-Id": "req-123"}
	r1 := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/tasks", adminTok, map[string]any{"title": "Build Go Gateway"}, headers)
	if r1.Code != http.StatusCreated {
		t.Fatalf("first POST /tasks got %d: %s", r1.Code, r1.Body.String())
	}
	if r1.Header().Get("X-Request-Id") != "req-123" {
		t.Fatalf("expected X-Request-Id echoed, got %q", r1.Header().Get("X-Request-Id"))
	}

	r2 := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/tasks", adminTok, map[string]any{"title": "Build Go Gateway"}, headers)
	if r2.Code != http.StatusCreated || r2.Header().Get("X-Idempotent-Replayed") != "true" {
		t.Fatalf("expected idempotent replay 201 + X-Idempotent-Replayed=true, got status=%d hdr=%q", r2.Code, r2.Header().Get("X-Idempotent-Replayed"))
	}
	if cp.createCalls.Load() != 1 {
		t.Fatalf("expected ControlPlane.CreateTask called once, got %d", cp.createCalls.Load())
	}

	// 2. Domain HTTP status mapping (400, 404, 409)
	r400 := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/tasks", adminTok, map[string]any{"title": "  "})
	if r400.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on blank title, got %d", r400.Code)
	}
	r404 := doJSONReq(t, h, http.MethodGet, botvisBasePath+"/tasks/missing/timeline", adminTok, nil)
	if r404.Code != http.StatusNotFound {
		t.Fatalf("expected 404 on missing task, got %d", r404.Code)
	}
	r409 := doJSONReq(t, h, http.MethodGet, botvisBasePath+"/tasks/conflict/timeline", adminTok, nil)
	if r409.Code != http.StatusConflict {
		t.Fatalf("expected 409 on WorktreeLeaseConflictError, got %d", r409.Code)
	}

	// 3. Exercise representative routes across discovery, bots, conversations, runs, schedules, accounts, governance, artifacts.
	checks := []struct {
		method string
		path   string
		body   any
		want   int
	}{
		{"GET", botvisBasePath + "/project-root-groups", nil, 200},
		{"POST", botvisBasePath + "/project-root-groups", map[string]any{"path": "/tmp/ws", "name": "WS"}, 201},
		{"POST", botvisBasePath + "/project-root-groups/rg-1/scan", map[string]any{}, 200},
		{"DELETE", botvisBasePath + "/project-root-groups/rg-1/scan", nil, 200},
		{"GET", botvisBasePath + "/project-root-groups/rg-1/candidates", nil, 200},
		{"POST", botvisBasePath + "/project-candidates/cand-1/confirm", map[string]any{"decision": "confirmed_project"}, 200},
		{"POST", botvisBasePath + "/project-candidates/cand-1/ignore", map[string]any{}, 200},
		{"GET", botvisBasePath + "/projects/search?q=botvis", nil, 200},
		{"GET", botvisBasePath + "/projects/proj-1", nil, 200},
		{"PATCH", botvisBasePath + "/projects/proj-1", map[string]any{"name": "Botvis Go"}, 200},
		{"GET", botvisBasePath + "/projects/proj-1/sessions", nil, 200},
		{"GET", botvisBasePath + "/projects/proj-1/health", nil, 200},
		{"POST", botvisBasePath + "/projects/proj-1/health", map[string]any{}, 200},
		{"GET", botvisBasePath + "/bots", nil, 200},
		{"GET", botvisBasePath + "/bot-templates", nil, 200},
		{"POST", botvisBasePath + "/bots", map[string]any{"name": "My Dev Bot", "instructions": "Help with Go"}, 201},
		{"PATCH", botvisBasePath + "/bots/bot-1", map[string]any{"name": "Renamed Bot"}, 200},
		{"DELETE", botvisBasePath + "/bots/bot-1", nil, 200},
		{"POST", botvisBasePath + "/bots/bot-1/read", map[string]any{"readAt": "2026-12-09T02:45:00.000Z"}, 200},
		{"GET", botvisBasePath + "/bots/bot-1/activity", nil, 200},
		{"GET", botvisBasePath + "/bots/bot-1/projects", nil, 200},
		{"GET", botvisBasePath + "/bots/bot-1/memories", nil, 200},
		{"POST", botvisBasePath + "/bots/bot-1/memories", map[string]any{"scope": "bot", "content": "Prefer strict types"}, 201},
		{"PATCH", botvisBasePath + "/bots/bot-1/memories/mem-1", map[string]any{"summary": "Updated"}, 200},
		{"DELETE", botvisBasePath + "/bots/bot-1/memories/mem-1", nil, 200},
		{"GET", botvisBasePath + "/bots/bot-1/memory-proposals", nil, 200},
		{"POST", botvisBasePath + "/bots/bot-1/memory-proposals", map[string]any{"action": "add", "targetScope": "bot", "proposedContent": "Use pnpm"}, 201},
		{"POST", botvisBasePath + "/bots/bot-1/memory-proposals/prop-1/resolve", map[string]any{"decision": "accept"}, 200},
		{"GET", botvisBasePath + "/bots/bot-1/skills", nil, 200},
		{"POST", botvisBasePath + "/bots/bot-1/skills", map[string]any{"name": "Release Check", "content": "Run tests"}, 201},
		{"PATCH", botvisBasePath + "/bots/bot-1/skills/skill-1", map[string]any{"enabled": false}, 200},
		{"DELETE", botvisBasePath + "/bots/bot-1/skills/skill-1", nil, 200},
		{"POST", botvisBasePath + "/bots/bot-1/context/preview", map[string]any{"userMessage": "hello"}, 200},
		{"POST", botvisBasePath + "/bots/bot-1/conflicts/resolve", map[string]any{"choice": "keep_both_once"}, 200},
		{"GET", botvisBasePath + "/bots/bot-1/schedules", nil, 200},
		{"POST", botvisBasePath + "/bots/bot-1/schedules", map[string]any{"name": "Weekly", "promptTemplate": "Audit", "cron": "0 9 * * 1"}, 201},
		{"DELETE", botvisBasePath + "/schedules/sched-1", nil, 200},
		{"GET", botvisBasePath + "/secrets", nil, 200},
		{"POST", botvisBasePath + "/secrets", map[string]any{"key": "OPENAI_API_KEY", "value": "sk-test-secret-1234"}, 201},
		{"PATCH", botvisBasePath + "/secrets/sec-1", map[string]any{"label": "Primary"}, 200},
		{"DELETE", botvisBasePath + "/secrets/sec-1", nil, 200},
		{"GET", botvisBasePath + "/secrets/access-logs", nil, 200},
		{"GET", botvisBasePath + "/secrets/sec-1/access-logs", nil, 200},
		{"POST", botvisBasePath + "/secrets/export", map[string]any{"passphrase": "strong-passphrase"}, 200},
		{"POST", botvisBasePath + "/secrets/import/preview", map[string]any{"format": "dotenv", "payload": "FOO=bar"}, 200},
		{"POST", botvisBasePath + "/secrets/import", map[string]any{"format": "dotenv", "payload": "FOO=bar", "strategy": "skip"}, 200},
		{"GET", botvisBasePath + "/system/data-dir", nil, 200},
		{"POST", botvisBasePath + "/migration/export", map[string]any{}, 200},
		{"POST", botvisBasePath + "/migration/import", map[string]any{"bundle": map[string]any{"format": "botvis-migration-v1", "schemaVersion": 2}}, 200},
		{"GET", botvisBasePath + "/conversations", nil, 200},
		{"POST", botvisBasePath + "/conversations", map[string]any{"title": "Test Chat"}, 201},
		{"POST", botvisBasePath + "/conversations/conv-supervisor/messages", map[string]any{"content": "check @botvis"}, 201},
		{"GET", botvisBasePath + "/conversations/conv-supervisor/timeline", nil, 200},
		{"GET", botvisBasePath + "/tasks/inbox?filter=all", nil, 200},
		{"GET", botvisBasePath + "/tasks", nil, 200},
		{"POST", botvisBasePath + "/tasks/task-1/children", map[string]any{"title": "Subtask"}, 201},
		{"POST", botvisBasePath + "/tasks/task-1/route", map[string]any{"projectId": "proj-1"}, 200},
		{"POST", botvisBasePath + "/tasks/read-receipts", map[string]any{"taskIds": []string{"task-1"}}, 200},
		{"POST", botvisBasePath + "/tasks/batch", map[string]any{"action": "mark_read", "taskIds": []string{"task-1"}}, 200},
		{"POST", botvisBasePath + "/tasks/task-1/runs", map[string]any{"provider": "claude"}, 201},
		{"GET", botvisBasePath + "/tasks/task-1/handoffs", nil, 200},
		{"POST", botvisBasePath + "/tasks/task-1/handoffs", map[string]any{"targetProvider": "codex"}, 201},
		{"POST", botvisBasePath + "/runs/run-1/pause", map[string]any{}, 200},
		{"POST", botvisBasePath + "/runs/run-1/resume", map[string]any{"prompt": "continue"}, 200},
		{"POST", botvisBasePath + "/runs/run-1/cancel", map[string]any{"reason": "done"}, 200},
		{"GET", botvisBasePath + "/schedules", nil, 200},
		{"GET", botvisBasePath + "/schedules/occurrences", nil, 200},
		{"PATCH", botvisBasePath + "/schedules/occurrences/occ-1", map[string]any{"status": "completed"}, 200},
		{"POST", botvisBasePath + "/schedules", map[string]any{"name": "Daily", "promptTemplate": "Audit", "cron": "0 9 * * *", "botId": "bot-supervisor"}, 201},
		{"PATCH", botvisBasePath + "/schedules/sched-1", map[string]any{"enabled": false}, 200},
		{"POST", botvisBasePath + "/schedules/sched-1/trigger", map[string]any{}, 200},
		{"GET", botvisBasePath + "/schedules/sched-1/occurrences", nil, 200},
		{"GET", botvisBasePath + "/providers", nil, 200},
		{"GET", botvisBasePath + "/accounts", nil, 200},
		{"POST", botvisBasePath + "/accounts", map[string]any{"provider": "claude-agent", "displayName": "Claude 2", "credentialRef": "keychain://botvis/claude/2"}, 201},
		{"POST", botvisBasePath + "/accounts/acct-1/health-check", map[string]any{}, 200},
		{"GET", botvisBasePath + "/usage", nil, 200},
		{"GET", botvisBasePath + "/usage/accounts/acct-1", nil, 200},
		{"POST", botvisBasePath + "/runs/run-1/leases", map[string]any{"accountId": "acct-1"}, 201},
		{"DELETE", botvisBasePath + "/runs/run-1/leases/lease-1", nil, 200},
		{"GET", botvisBasePath + "/approvals", nil, 200},
		{"POST", botvisBasePath + "/approvals", map[string]any{"taskId": "task-1", "action": "deploy", "summary": "Ship"}, 201},
		{"POST", botvisBasePath + "/approvals/apr-1/decide", map[string]any{"decision": "approved", "note": "lgtm"}, 200},
		{"GET", botvisBasePath + "/audit", nil, 200},
		{"GET", botvisBasePath + "/memories", nil, 200},
		{"POST", botvisBasePath + "/memories", map[string]any{"botId": "bot-supervisor", "scope": "global", "contentRef": "artifact://m1", "content": "note"}, 201},
		{"GET", botvisBasePath + "/events", nil, 200},
		{"GET", botvisBasePath + "/notifications", nil, 200},
		{"POST", botvisBasePath + "/projections/rebuild", map[string]any{}, 200},
		{"POST", botvisBasePath + "/backup/export", map[string]any{}, 200},
		{"POST", botvisBasePath + "/backup/restore", map[string]any{"bundle": map[string]any{"schemaVersion": 1}}, 200},
		{"GET", botvisBasePath + "/artifacts/art-1", nil, 200},
	}

	for _, tc := range checks {
		rr := doJSONReq(t, h, tc.method, tc.path, adminTok, tc.body)
		if rr.Code != tc.want {
			t.Fatalf("%s %s: got %d, want %d; body=%s", tc.method, tc.path, rr.Code, tc.want, rr.Body.String())
		}
	}
}

func TestGatewaySSEReplayLiveAndHeartbeat(t *testing.T) {
	srv, st, authSvc, _, _ := newTestGateway(t, nil)
	ctx := context.Background()

	// Seed 2 events before SSE connects.
	ev1, err := st.Events().Append(ctx, "task", "t1", "task.created", map[string]any{"step": 1})
	if err != nil {
		t.Fatalf("append ev1: %v", err)
	}
	ev2, err := st.Events().Append(ctx, "task", "t2", "task.updated", map[string]any{"step": 2})
	if err != nil {
		t.Fatalf("append ev2: %v", err)
	}

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	req, _ := http.NewRequest(http.MethodGet, ts.URL+botvisBasePath+"/events/stream", nil)
	req.Header.Set("Authorization", "Bearer "+authSvc.CurrentBootstrapToken())
	req.Header.Set("Last-Event-ID", "1")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("connect SSE: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK || !strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("unexpected SSE headers: status=%d ct=%q", resp.StatusCode, resp.Header.Get("Content-Type"))
	}

	linesCh := make(chan string, 32)
	go func() {
		scanner := bufio.NewScanner(resp.Body)
		for scanner.Scan() {
			linesCh <- scanner.Text()
		}
		close(linesCh)
	}()

	// Trigger a live event after connecting.
	_, err = st.Events().Append(ctx, "task", "t3", "task.live", map[string]any{"step": 3})
	if err != nil {
		t.Fatalf("append ev3: %v", err)
	}

	var collected strings.Builder
	deadline := time.After(3 * time.Second)
	for {
		text := collected.String()
		if strings.Contains(text, ev2.ID) &&
			strings.Contains(text, `"task.live"`) &&
			strings.Contains(text, ": ping") {
			break
		}
		select {
		case line, ok := <-linesCh:
			if !ok {
				t.Fatalf("SSE stream closed early; got:\n%s", collected.String())
			}
			collected.WriteString(line + "\n")
		case <-deadline:
			t.Fatalf("timed out waiting for SSE replay + live + ping; got:\n%s", collected.String())
		}
	}

	// Ensure ev1 (globalSeq=1) was NOT replayed because Last-Event-ID was 1.
	if strings.Contains(collected.String(), ev1.ID) {
		t.Fatalf("did not expect ev1 (%s) when Last-Event-ID=1", ev1.ID)
	}
}

// Shutdown waits for active connections, and the event stream stays open for the client's
// lifetime, so stopping it has to end that stream rather than wait out the deadline.
func TestGatewayShutdownClosesEventStreamWithoutWaitingForDeadline(t *testing.T) {
	srv, _, authSvc, _, _ := newTestGateway(t, nil)
	if err := srv.Start(context.Background()); err != nil {
		t.Fatalf("srv.Start: %v", err)
	}

	req, _ := http.NewRequest(http.MethodGet, srv.BaseURL()+botvisBasePath+"/events/stream", nil)
	req.Header.Set("Authorization", "Bearer "+authSvc.CurrentBootstrapToken())
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("connect SSE: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("SSE status = %d, want 200", resp.StatusCode)
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	started := time.Now()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("Shutdown returned %v; the open event stream held the connection", err)
	}
	// A passing run takes milliseconds; the broken path spends the whole 3s deadline.
	if elapsed := time.Since(started); elapsed > time.Second {
		t.Fatalf("Shutdown took %s with an open event stream, want under 1s", elapsed)
	}
}

func TestGatewayRemoteAuthPairingRelayHealthAndUpstreamFederation(t *testing.T) {
	// Mock upstream Node server to verify fallback reverse proxy & provider federation.
	mockUp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/t3/environment":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"environmentId":"env-up-1","serverVersion":"0.0.45"}`))
		case "/api/extensions/botvis.core/providers":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"providers":[{"id":"claude","name":"Claude Code","available":true,"authenticated":true,"installed":true,"models":["claude-sonnet-4-5"]}]}`))
		case botvisBasePath + "/memories/history-optimization":
			t.Error("local history operation escaped to an unrelated external database")
			w.WriteHeader(http.StatusOK)
		case "/oauth/token":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"access_token":"up-access-admin","issued_token_type":"urn:ietf:params:oauth:token-type:access_token","token_type":"Bearer","expires_in":3600,"scope":"access:write orchestration:operate orchestration:read"}`))
		case "/api/auth/session":
			w.Header().Set("Content-Type", "application/json")
			switch r.Header.Get("Authorization") {
			case "Bearer up-access-admin":
				_, _ = w.Write([]byte(`{"authenticated":true,"scopes":["access:write","orchestration:operate","orchestration:read"],"permissions":["access:write","orchestration:operate","orchestration:read"],"sessionMethod":"bearer-access-token"}`))
			case "Bearer up-access-ro":
				_, _ = w.Write([]byte(`{"authenticated":true,"scopes":["orchestration:read"],"permissions":["orchestration:read"],"sessionMethod":"bearer-access-token"}`))
			default:
				_, _ = w.Write([]byte(`{"authenticated":false}`))
			}
		case botvisBasePath + "/tasks/task-prop-1/proposal/resolve":
			if r.Method != http.MethodPost {
				w.WriteHeader(http.StatusMethodNotAllowed)
				return
			}
			if r.Header.Get("Authorization") != "Bearer up-access-admin" {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":"missing upstream bearer"}`))
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"task":{"id":"task-prop-1","status":"done","needsAction":false},"decision":"acknowledge"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockUp.Close()

	sup := upstream.NewSupervisor(upstream.Options{
		ExternalURL:      mockUp.URL,
		BootstrapSecret:  "gateway-test-secret",
		BaseDir:          t.TempDir(),
		ReadinessTimeout: 5 * time.Second,
		PollInterval:     20 * time.Millisecond,
	})
	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("Start external upstream: %v", err)
	}
	defer func() { _ = sup.Stop(context.Background()) }()

	srv, _, authSvc, relaySvc, _ := newTestGateway(t, sup)
	defer func() { _ = relaySvc.Stop() }()

	tunnel := relay.NewLoopbackTunnel("https://relay.example.com/env-up-1")
	relaySvc.SetTransport(tunnel)
	h := srv.Handler()
	adminTok := authSvc.CurrentBootstrapToken()

	// 1. Create pairing code for mobile:readonly -> exchange -> verify scope enforcement -> revoke.
	createResp := doJSONReq(t, h, http.MethodPost, "/api/botvis/v1/auth/pair/create", adminTok, map[string]any{
		"scopes": []string{auth.ScopeMobileReadonly},
		"label":  "Test iPad",
	})
	if createResp.Code != http.StatusCreated {
		t.Fatalf("pair/create got %d: %s", createResp.Code, createResp.Body.String())
	}
	var createdPair domain.PairingCode
	_ = json.Unmarshal(createResp.Body.Bytes(), &createdPair)

	exchResp := doJSONReq(t, h, http.MethodPost, "/api/botvis/v1/auth/pair/exchange", "", map[string]any{
		"code":       createdPair.Code,
		"deviceType": "ios",
	})
	if exchResp.Code != http.StatusOK {
		t.Fatalf("pair/exchange got %d: %s", exchResp.Code, exchResp.Body.String())
	}
	var exchBody struct {
		Session domain.DeviceSession `json:"session"`
		Token   string               `json:"token"`
	}
	_ = json.Unmarshal(exchResp.Body.Bytes(), &exchBody)
	if exchBody.Token == "" {
		t.Fatalf("expected non-empty bearer token")
	}

	// mobile:readonly can read tasks and remote status, cannot create tasks.
	if rr := doJSONReq(t, h, http.MethodGet, botvisBasePath+"/tasks", exchBody.Token, nil); rr.Code != http.StatusOK {
		t.Fatalf("mobile:readonly GET tasks got %d", rr.Code)
	}
	if rr := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/tasks", exchBody.Token, map[string]any{"title": "Nope"}); rr.Code != http.StatusForbidden {
		t.Fatalf("mobile:readonly POST tasks got %d, want 403", rr.Code)
	}

	// List devices & revoke.
	devResp := doJSONReq(t, h, http.MethodGet, "/api/botvis/v1/auth/devices", adminTok, nil)
	if devResp.Code != http.StatusOK || !strings.Contains(devResp.Body.String(), exchBody.Session.SessionID) {
		t.Fatalf("devices list unexpected: code=%d body=%s", devResp.Code, devResp.Body.String())
	}
	revResp := doJSONReq(t, h, http.MethodDelete, "/api/botvis/v1/auth/devices/"+exchBody.Session.SessionID, adminTok, nil)
	if revResp.Code != http.StatusOK {
		t.Fatalf("revoke device got %d: %s", revResp.Code, revResp.Body.String())
	}
	if rr := doJSONReq(t, h, http.MethodGet, botvisBasePath+"/tasks", exchBody.Token, nil); rr.Code != http.StatusUnauthorized {
		t.Fatalf("revoked token should get 401, got %d", rr.Code)
	}

	// 2. Relay config PUT / GET / status.
	putRelay := doJSONReq(t, h, http.MethodPut, "/api/botvis/v1/remote/relay", adminTok, map[string]any{
		"relayUrl":      "https://relay.example.com",
		"environmentId": "env-up-1",
		"credentialRef": "keychain://botvis/relay/default",
		"enabled":       true,
	})
	if putRelay.Code != http.StatusOK {
		t.Fatalf("PUT remote/relay got %d: %s", putRelay.Code, putRelay.Body.String())
	}
	getRelay := doJSONReq(t, h, http.MethodGet, "/api/botvis/v1/remote/relay", adminTok, nil)
	if getRelay.Code != http.StatusOK || !strings.Contains(getRelay.Body.String(), "relay.example.com") {
		t.Fatalf("GET remote/relay got %d: %s", getRelay.Code, getRelay.Body.String())
	}
	getStatus := doJSONReq(t, h, http.MethodGet, "/api/botvis/v1/remote/status", adminTok, nil)
	if getStatus.Code != http.StatusOK {
		t.Fatalf("GET remote/status got %d", getStatus.Code)
	}

	// 3. Upstream fallback proxy & provider federation.
	wellKnown := doJSONReq(t, h, http.MethodGet, "/.well-known/t3/environment", "", nil)
	if wellKnown.Code != http.StatusOK || !strings.Contains(wellKnown.Body.String(), "env-up-1") {
		t.Fatalf("proxied /.well-known/t3/environment got %d: %s", wellKnown.Code, wellKnown.Body.String())
	}
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		rr := doJSONReq(t, h, method, botvisBasePath+"/memories/history-optimization", adminTok, map[string]string{"action": "rollback"})
		if rr.Code != http.StatusNotFound {
			t.Fatalf("external history %s returned %d", method, rr.Code)
		}
	}
	provs := doJSONReq(t, h, http.MethodGet, botvisBasePath+"/providers", adminTok, nil)
	if provs.Code != http.StatusOK || !strings.Contains(provs.Body.String(), `"claude"`) || !strings.Contains(provs.Body.String(), `"local"`) {
		t.Fatalf("federated providers mismatch: code=%d body=%s", provs.Code, provs.Body.String())
	}

	// 4. Healthz includes runtime MemStats & RSS & upstream/relay info.
	hz := doJSONReq(t, h, http.MethodGet, "/healthz", "", nil)
	if hz.Code != http.StatusOK || !strings.Contains(hz.Body.String(), `"allocBytes"`) || !strings.Contains(hz.Body.String(), `"rssBytes"`) {
		t.Fatalf("/healthz unexpected: code=%d body=%s", hz.Code, hz.Body.String())
	}

	// 5. Upstream /oauth/token pass-through & upstream access_token validation on Go gateway.
	oauthResp := doJSONReq(t, h, http.MethodPost, "/oauth/token", "", nil)
	if oauthResp.Code != http.StatusOK || !strings.Contains(oauthResp.Body.String(), "up-access-admin") {
		t.Fatalf("proxied /oauth/token got %d: %s", oauthResp.Code, oauthResp.Body.String())
	}
	exchanged, err := sup.ExchangeDesktopBearerToken(context.Background())
	if err != nil || exchanged != "up-access-admin" {
		t.Fatalf("ExchangeDesktopBearerToken got (%q, %v)", exchanged, err)
	}
	if rr := doJSONReq(t, h, http.MethodGet, botvisBasePath+"/tasks", exchanged, nil); rr.Code != http.StatusOK {
		t.Fatalf("upstream admin access_token GET /tasks got %d: %s", rr.Code, rr.Body.String())
	}
	if rr := doJSONReq(t, h, http.MethodGet, botvisBasePath+"/tasks", "up-access-ro", nil); rr.Code != http.StatusOK {
		t.Fatalf("upstream readonly access_token GET /tasks got %d", rr.Code)
	}
	if rr := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/tasks", "up-access-ro", map[string]any{"title": "Nope"}); rr.Code != http.StatusForbidden {
		t.Fatalf("upstream readonly access_token POST /tasks expected 403, got %d", rr.Code)
	}
	if rr := doJSONReq(t, h, http.MethodGet, botvisBasePath+"/tasks", "bad-upstream-token", nil); rr.Code != http.StatusUnauthorized {
		t.Fatalf("unknown token expected 401, got %d", rr.Code)
	}

	// 6. POST /tasks/:taskId/proposal/resolve exchanges desktop local auth for upstream Bearer token.
	propRR := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/tasks/task-prop-1/proposal/resolve", adminTok, map[string]any{
		"decision": "acknowledge",
	})
	if propRR.Code != http.StatusOK || !strings.Contains(propRR.Body.String(), `"decision":"acknowledge"`) {
		t.Fatalf("proxied proposal/resolve got %d: %s", propRR.Code, propRR.Body.String())
	}
}

func TestGatewayStandaloneFallbackStatuses(t *testing.T) {
	srv, _, _, _, _ := newTestGateway(t, nil)
	h := srv.Handler()

	if rr := doJSONReq(t, h, http.MethodGet, "/.well-known/t3/environment", "", nil); rr.Code != http.StatusServiceUnavailable {
		t.Fatalf("standalone /.well-known/t3/environment expected 503, got %d", rr.Code)
	}
	if rr := doJSONReq(t, h, http.MethodGet, "/api/auth/session", "", nil); rr.Code != http.StatusServiceUnavailable {
		t.Fatalf("standalone /api/auth/session expected 503, got %d", rr.Code)
	}
	if rr := doJSONReq(t, h, http.MethodGet, "/unknown/path", srv.auth.CurrentBootstrapToken(), nil); rr.Code != http.StatusNotFound {
		t.Fatalf("standalone unknown route expected 404, got %d", rr.Code)
	}
	adminTok := srv.auth.CurrentBootstrapToken()
	if rr := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/tasks/task-1/proposal/resolve", adminTok, map[string]any{"decision": "acknowledge"}); rr.Code != http.StatusOK {
		t.Fatalf("standalone proposal acknowledge expected 200, got %d: %s", rr.Code, rr.Body.String())
	}
	if rr := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/tasks/task-1/proposal/resolve", adminTok, map[string]any{"decision": "accept"}); rr.Code != http.StatusServiceUnavailable {
		t.Fatalf("standalone proposal accept expected 503, got %d: %s", rr.Code, rr.Body.String())
	}
	if rr := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/tasks/task-1/proposal/resolve", adminTok, map[string]any{"decision": "bogus"}); rr.Code != http.StatusBadRequest {
		t.Fatalf("standalone invalid proposal decision expected 400, got %d: %s", rr.Code, rr.Body.String())
	}
}

func TestGatewayStartShutdownAndEndToEndRelayTunnel(t *testing.T) {
	srv, st, authSvc, relaySvc, _ := newTestGateway(t, nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	if err := srv.Start(ctx); err != nil {
		t.Fatalf("srv.Start: %v", err)
	}
	defer func() { _ = srv.Shutdown(context.Background()) }()

	if srv.BaseURL() == "" {
		t.Fatalf("expected non-empty BaseURL after Start")
	}

	// Verify real TCP /healthz endpoint works.
	resp, err := http.Get(srv.BaseURL() + "/healthz")
	if err != nil {
		t.Fatalf("GET real /healthz: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("real /healthz expected 200, got %d", resp.StatusCode)
	}

	// Wire LoopbackTunnel and activate relay.
	tunnel := relay.NewLoopbackTunnel("https://relay.botvis.test/e2e")
	relaySvc.SetTransport(tunnel)
	defer func() { _ = relaySvc.Stop() }()

	if _, err := relaySvc.SaveRelayConfig(ctx, domain.RelayConfig{
		RelayURL:      "https://relay.botvis.test",
		EnvironmentID: "env-e2e",
		CredentialRef: "keychain://botvis/relay/e2e",
		Enabled:       true,
	}); err != nil {
		t.Fatalf("SaveRelayConfig: %v", err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if st, _ := relaySvc.GetRelayStatus(ctx); st.Connected {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if st, _ := relaySvc.GetRelayStatus(ctx); !st.Connected {
		t.Fatalf("relay did not connect: %+v", st)
	}

	// Create a mobile:control token.
	pair, err := authSvc.CreatePairingCode(ctx, "", []string{auth.ScopeMobileControl}, "mobile", nil, false)
	if err != nil {
		t.Fatalf("CreatePairingCode: %v", err)
	}
	_, mobToken, err := authSvc.ConsumePairingCode(ctx, pair.Code, nil, nil, "ios")
	if err != nil {
		t.Fatalf("ConsumePairingCode: %v", err)
	}

	// Unauthenticated request via relay must fail 401 (even if local secret header is spoofed!).
	badReq, _ := http.NewRequestWithContext(ctx, http.MethodGet, "https://relay.botvis.test"+botvisBasePath+"/tasks", nil)
	badReq.Header.Set(auth.HeaderLocalSecret, authSvc.BootstrapSecret())
	badResp, err := tunnel.ForwardHTTP(ctx, badReq)
	if err != nil {
		t.Fatalf("ForwardHTTP spoofed local secret: %v", err)
	}
	_ = badResp.Body.Close()
	if badResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 when local secret forwarded over relay, got %d", badResp.StatusCode)
	}

	// Authorized mobile:control POST /tasks via relay succeeds 201 and emits live SSE event over relay stream!
	stream, err := tunnel.OpenStream(ctx, http.MethodGet, botvisBasePath+"/events/stream", http.Header{
		"Authorization": {"Bearer " + mobToken},
	})
	if err != nil {
		t.Fatalf("OpenStream over relay: %v", err)
	}
	defer func() { _ = stream.Close() }()

	// Drain initial SSE intro chunk.
	select {
	case <-stream.Chunks:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for SSE intro over relay")
	}

	okReq, _ := http.NewRequestWithContext(
		ctx,
		http.MethodPost,
		"https://relay.botvis.test"+botvisBasePath+"/tasks",
		strings.NewReader(`{"title":"Relay Task"}`),
	)
	okReq.Header.Set("Authorization", "Bearer "+mobToken)
	okReq.Header.Set("Content-Type", "application/json")
	okReq.Header.Set("Idempotency-Key", "relay-idem-1")
	okResp, err := tunnel.ForwardHTTP(ctx, okReq)
	if err != nil {
		t.Fatalf("ForwardHTTP POST /tasks: %v", err)
	}
	_ = okResp.Body.Close()
	if okResp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 for mobile:control POST /tasks over relay, got %d", okResp.StatusCode)
	}

	// Verify live task.created event arrives through the multiplexed relay SSE stream.
	_ = st // keep store referenced
	found := false
	timeout := time.After(2 * time.Second)
	for !found {
		select {
		case chunk := <-stream.Chunks:
			if strings.Contains(string(chunk.Data), "Relay Task") {
				found = true
			}
		case <-timeout:
			t.Fatalf("timed out waiting for task.created SSE event through relay tunnel")
		}
	}
}

func TestGatewayProxiedUpstreamCORSHeadersNoDuplicate(t *testing.T) {
	upSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/t3/environment":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"environmentId":"env-cors-1","serverVersion":"0.0.41"}`))
		case "/api/auth/session":
			// Mimic upstream Node server emitting wildcard CORS headers.
			w.Header().Set("Access-Control-Allow-Origin", "*")
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"authenticated":false}`))
		case "/api/attachments/upload/payload.sig":
			if r.Method != http.MethodPost {
				http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
				return
			}
			body, _ := io.ReadAll(r.Body)
			if string(body) != "png-bytes" {
				http.Error(w, "bad body", http.StatusBadRequest)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		case "/api/assets/payload.sig/image.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write([]byte("png-bytes"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer upSrv.Close()

	sup := upstream.NewSupervisor(upstream.Options{
		ExternalURL: upSrv.URL,
	})
	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("sup.Start: %v", err)
	}
	defer func() { _ = sup.Stop(context.Background()) }()

	srv, _, _, _, _ := newTestGateway(t, sup)
	h := srv.Handler()

	// 1. Preflight OPTIONS from wails://localhost with tracing & protocol headers.
	optReq := httptest.NewRequest(http.MethodOptions, "/api/auth/session", nil)
	optReq.Header.Set("Origin", "wails://localhost")
	optReq.Header.Set("Access-Control-Request-Method", "GET")
	optReq.Header.Set("Access-Control-Request-Headers", "authorization, b3, traceparent, x-t3-orchestration-protocol")
	optRR := httptest.NewRecorder()
	h.ServeHTTP(optRR, optReq)
	if optRR.Code != http.StatusNoContent {
		t.Fatalf("OPTIONS /api/auth/session expected 204, got %d", optRR.Code)
	}
	allowHeaders := strings.ToLower(optRR.Header().Get("Access-Control-Allow-Headers"))
	for _, want := range []string{"authorization", "b3", "traceparent", "dpop", "x-t3-orchestration-protocol"} {
		if !strings.Contains(allowHeaders, want) {
			t.Fatalf("Access-Control-Allow-Headers %q missing %q", allowHeaders, want)
		}
	}

	// 2. Proxied GET /api/auth/session must emit exactly one Access-Control-Allow-Origin header.
	getReq := httptest.NewRequest(http.MethodGet, "/api/auth/session", nil)
	getReq.Header.Set("Origin", "wails://localhost")
	getRR := httptest.NewRecorder()
	h.ServeHTTP(getRR, getReq)
	if getRR.Code != http.StatusOK {
		t.Fatalf("GET /api/auth/session expected 200, got %d: %s", getRR.Code, getRR.Body.String())
	}
	acaoValues := getRR.Header().Values("Access-Control-Allow-Origin")
	if len(acaoValues) != 1 || acaoValues[0] != "wails://localhost" {
		t.Fatalf("expected single Access-Control-Allow-Origin=wails://localhost, got %v", acaoValues)
	}

	// 3. Unauthenticated signed attachment upload (POST /api/attachments/upload/<token>)
	// and signed asset download (GET /api/assets/<token>/<name>) proxy through to upstream.
	uploadReq := httptest.NewRequest(http.MethodPost, "/api/attachments/upload/payload.sig", strings.NewReader("png-bytes"))
	uploadReq.Header.Set("Origin", "wails://localhost")
	uploadReq.Header.Set("Content-Type", "image/png")
	uploadRR := httptest.NewRecorder()
	h.ServeHTTP(uploadRR, uploadReq)
	if uploadRR.Code != http.StatusNoContent {
		t.Fatalf("POST /api/attachments/upload/payload.sig expected 204, got %d: %s", uploadRR.Code, uploadRR.Body.String())
	}

	assetReq := httptest.NewRequest(http.MethodGet, "/api/assets/payload.sig/image.png", nil)
	assetReq.Header.Set("Origin", "wails://localhost")
	assetRR := httptest.NewRecorder()
	h.ServeHTTP(assetRR, assetReq)
	if assetRR.Code != http.StatusOK || assetRR.Body.String() != "png-bytes" {
		t.Fatalf("GET /api/assets/payload.sig/image.png expected 200 png-bytes, got %d %q", assetRR.Code, assetRR.Body.String())
	}
}

func TestGatewayProxiesScheduleTriggerAndOccurrenceSessionToUpstreamWhenReady(t *testing.T) {
	var upstreamTriggerAuth string
	var upstreamSessionAuth string
	var upstreamMessageAuth string
	var triggerHits int
	var sessionHits int
	var messageHits int

	mockUp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/.well-known/t3/environment":
			_, _ = w.Write([]byte(`{"environmentId":"env-sched-1","serverVersion":"0.0.45"}`))
		case "/oauth/token":
			_, _ = w.Write([]byte(`{"access_token":"up-desktop-bearer","issued_token_type":"urn:ietf:params:oauth:token-type:access_token","token_type":"Bearer","expires_in":3600,"scope":"access:write orchestration:operate orchestration:read"}`))
		case botvisBasePath + "/schedules/sched-1/trigger":
			triggerHits++
			upstreamTriggerAuth = r.Header.Get("Authorization")
			_, _ = w.Write([]byte(`{"occurrence":{"id":"occ-upstream-1","scheduleId":"sched-1","status":"running"},"launched":true}`))
		case botvisBasePath + "/schedules/occurrences/occ-upstream-1/session":
			sessionHits++
			upstreamSessionAuth = r.Header.Get("Authorization")
			_, _ = w.Write([]byte(`{"conversation":{"id":"conv_sched_upstream"},"botId":"bot-default","threadId":"botvis:conv:conv_sched_upstream","created":true}`))
		case botvisBasePath + "/conversations/conv-repair-1/messages":
			messageHits++
			upstreamMessageAuth = r.Header.Get("Authorization")
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"message":{"id":"msg-u-1"},"reply":{"id":"msg-b-1","metadata":{"status":"streaming"}}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockUp.Close()

	sup := upstream.NewSupervisor(upstream.Options{
		ExternalURL:      mockUp.URL,
		BootstrapSecret:  "gateway-sched-secret",
		BaseDir:          t.TempDir(),
		ReadinessTimeout: 5 * time.Second,
		PollInterval:     20 * time.Millisecond,
	})
	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("Start external upstream: %v", err)
	}
	defer func() { _ = sup.Stop(context.Background()) }()

	srv, _, authSvc, _, _ := newTestGateway(t, sup)
	h := srv.Handler()
	localTok := authSvc.CurrentBootstrapToken()

	// 1. Triggering a schedule while upstream is ready must proxy to upstream (not run Go's AccountBroker).
	rTrig := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/schedules/sched-1/trigger", localTok, map[string]any{}, nil)
	if rTrig.Code != http.StatusOK {
		t.Fatalf("POST schedule trigger expected 200, got %d: %s", rTrig.Code, rTrig.Body.String())
	}
	if triggerHits != 1 {
		t.Fatalf("expected upstream trigger to be called once, got %d", triggerHits)
	}
	if !strings.Contains(rTrig.Body.String(), `"occ-upstream-1"`) {
		t.Fatalf("expected upstream occurrence response, got %s", rTrig.Body.String())
	}
	if upstreamTriggerAuth != "Bearer up-desktop-bearer" {
		t.Fatalf("expected exchanged upstream desktop bearer token, got %q", upstreamTriggerAuth)
	}

	// 2. Ensuring an occurrence session while upstream is ready must also proxy to upstream.
	rSess := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/schedules/occurrences/occ-upstream-1/session", localTok, map[string]any{}, nil)
	if rSess.Code != http.StatusOK {
		t.Fatalf("POST occurrence session expected 200, got %d: %s", rSess.Code, rSess.Body.String())
	}
	if sessionHits != 1 {
		t.Fatalf("expected upstream session endpoint to be called once, got %d", sessionHits)
	}
	if !strings.Contains(rSess.Body.String(), `"conv_sched_upstream"`) {
		t.Fatalf("expected upstream session response, got %s", rSess.Body.String())
	}
	if upstreamSessionAuth != "Bearer up-desktop-bearer" {
		t.Fatalf("expected exchanged upstream desktop bearer token on session, got %q", upstreamSessionAuth)
	}

	// 3. Sending a conversation message while upstream is ready must proxy to upstream so Node launches the AI turn.
	rMsg := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/conversations/conv-repair-1/messages", localTok, map[string]any{
		"content":         "Repair MCP configuration",
		"targetBotId":     "bot-default",
		"interactionMode": "default",
	}, nil)
	if rMsg.Code != http.StatusCreated {
		t.Fatalf("POST conversation message expected 201, got %d: %s", rMsg.Code, rMsg.Body.String())
	}
	if messageHits != 1 {
		t.Fatalf("expected upstream conversation messages endpoint to be called once, got %d", messageHits)
	}
	if !strings.Contains(rMsg.Body.String(), `"status":"streaming"`) {
		t.Fatalf("expected upstream streaming reply, got %s", rMsg.Body.String())
	}
	if upstreamMessageAuth != "Bearer up-desktop-bearer" {
		t.Fatalf("expected exchanged upstream desktop bearer token on message, got %q", upstreamMessageAuth)
	}
}
