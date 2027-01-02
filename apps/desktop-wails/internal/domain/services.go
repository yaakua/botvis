package domain

import (
	"context"
	"encoding/json"
	"strings"
)

// --- Service Input / Output DTOs ---

type CreateRootGroupInput struct {
	Name            string   `json:"name,omitempty"`
	Path            string   `json:"path"`
	MaxDepth        int      `json:"maxDepth,omitempty"`
	IncludePatterns []string `json:"includePatterns,omitempty"`
	ExcludePatterns []string `json:"excludePatterns,omitempty"`
}

type ScanResult struct {
	RootGroup            ProjectRootGroup   `json:"rootGroup"`
	Checkpoint           ScanCheckpoint     `json:"checkpoint"`
	Candidates           []ProjectCandidate `json:"candidates"`
	PromotedProjects     []ProjectInstance  `json:"promotedProjects"`
	MissingProjectIDs    []string           `json:"missingProjectIds"`
	ProcessedDirectories int                `json:"processedDirectories"`
}

type CancelScanResult struct {
	OK         bool            `json:"ok"`
	Checkpoint *ScanCheckpoint `json:"checkpoint"`
}

type ConfirmCandidateInput struct {
	Decision    string   `json:"decision"`
	Name        *string  `json:"name,omitempty"`
	UserTags    []string `json:"userTags,omitempty"`
	Aliases     []string `json:"aliases,omitempty"`
	UserLogoRef *string  `json:"userLogoRef,omitempty"`
}

type ConfirmCandidateResult struct {
	Candidate ProjectCandidate `json:"candidate"`
	Project   *ProjectInstance `json:"project"`
}

type ProjectSearchFilter struct {
	Q           string `json:"q,omitempty"`
	Tag         string `json:"tag,omitempty"`
	Kind        string `json:"kind,omitempty"`
	Status      string `json:"status,omitempty"`
	RootGroupID string `json:"rootGroupId,omitempty"`
}

type UpdateProjectInput struct {
	Name               *string  `json:"name,omitempty"`
	UserTags           []string `json:"userTags,omitempty"`
	Aliases            []string `json:"aliases,omitempty"`
	UserLogoRef        *string  `json:"userLogoRef,omitempty"`
	ResetAutoDetection *bool    `json:"resetAutoDetection,omitempty"`
}

type ProjectSessionRecord struct {
	ID           string  `json:"id"`
	Title        string  `json:"title"`
	Scope        string  `json:"scope"`
	BotID        *string `json:"botId"`
	ProjectID    *string `json:"projectId"`
	UpdatedAt    string  `json:"updatedAt"`
	CreatedAt    string  `json:"createdAt"`
	MessageCount int     `json:"messageCount"`
	TaskCount    int     `json:"taskCount"`
}

type ProjectDetail struct {
	Project            ProjectInstance            `json:"project"`
	HealthObservations []ProjectHealthObservation `json:"healthObservations"`
	Tasks              []InboxTask                `json:"tasks"`
	Sessions           []ProjectSessionRecord     `json:"sessions"`
}

type ProjectSessionsFilter struct {
	Q     string `json:"q,omitempty"`
	BotID string `json:"botId,omitempty"`
}

type ProjectSessionsResult struct {
	ProjectID     string                 `json:"projectId"`
	Sessions      []ProjectSessionRecord `json:"sessions"`
	Conversations []ProjectSessionRecord `json:"conversations"`
	Tasks         []InboxTask            `json:"tasks"`
	Runs          []Run                  `json:"runs"`
}

type CheckProjectHealthResult struct {
	Observation  ProjectHealthObservation   `json:"observation"`
	Observations []ProjectHealthObservation `json:"observations"`
}

type RouteInput struct {
	Text              string   `json:"text"`
	CurrentProjectID  *string  `json:"currentProjectId,omitempty"`
	CurrentBotID      *string  `json:"currentBotId,omitempty"`
	ConversationScope string   `json:"conversationScope,omitempty"`
	RecentProjectIDs  []string `json:"recentProjectIds,omitempty"`
	ConfirmThreshold  float64  `json:"confirmThreshold,omitempty"`
}

type RouteTaskInput struct {
	ProjectID string  `json:"projectId"`
	BotID     *string `json:"botId,omitempty"`
	Confirmed *bool   `json:"confirmed,omitempty"`
}

type RouteTaskResult struct {
	Task      InboxTask `json:"task"`
	RoutePlan RoutePlan `json:"routePlan"`
}

type CreateBotInput struct {
	ID                  string             `json:"id,omitempty"`
	Name                string             `json:"name"`
	Enabled             *bool              `json:"enabled,omitempty"`
	Avatar              *string            `json:"avatar,omitempty"`
	Description         string             `json:"description,omitempty"`
	Instructions        string             `json:"instructions,omitempty"`
	ChatIntro           *string            `json:"chatIntro,omitempty"`
	StarterPrompts      []BotStarterPrompt `json:"starterPrompts,omitempty"`
	CustomRoleLabel     *string            `json:"customRoleLabel,omitempty"`
	Role                string             `json:"role,omitempty"`
	ProjectScope        *BotProjectScope   `json:"projectScope,omitempty"`
	SkillIDs            []string           `json:"skillIds,omitempty"`
	MemoryPolicy        *BotMemoryPolicy   `json:"memoryPolicy,omitempty"`
	DefaultInstanceID   *string            `json:"defaultInstanceId,omitempty"`
	DefaultProvider     string             `json:"defaultProvider,omitempty"`
	DefaultModel        string             `json:"defaultModel,omitempty"`
	DefaultModelOptions []BotModelOption   `json:"defaultModelOptions,omitempty"`
	Provider            string             `json:"provider,omitempty"`
	Model               string             `json:"model,omitempty"`
	PermissionMode      string             `json:"permissionMode,omitempty"`
	ToolWhitelist       []string           `json:"toolWhitelist,omitempty"`
	Tags                []string           `json:"tags,omitempty"`
	Capabilities        []string           `json:"capabilities,omitempty"`
	AllowedRootGroupIDs []string           `json:"allowedRootGroupIds,omitempty"`
	AllowedTags         []string           `json:"allowedTags,omitempty"`
	UISurface           json.RawMessage    `json:"uiSurface,omitempty"`
}

type UpdateBotInput struct {
	Name                *string            `json:"name,omitempty"`
	Enabled             *bool              `json:"enabled,omitempty"`
	Avatar              *string            `json:"avatar,omitempty"`
	Description         *string            `json:"description,omitempty"`
	Instructions        *string            `json:"instructions,omitempty"`
	ChatIntro           *string            `json:"chatIntro,omitempty"`
	StarterPrompts      []BotStarterPrompt `json:"starterPrompts,omitempty"`
	CustomRoleLabel     *string            `json:"customRoleLabel,omitempty"`
	Role                *string            `json:"role,omitempty"`
	ProjectScope        *BotProjectScope   `json:"projectScope,omitempty"`
	SkillIDs            []string           `json:"skillIds,omitempty"`
	MemoryPolicy        *BotMemoryPolicy   `json:"memoryPolicy,omitempty"`
	DefaultInstanceID   *string            `json:"defaultInstanceId,omitempty"`
	DefaultProvider     *string            `json:"defaultProvider,omitempty"`
	DefaultModel        *string            `json:"defaultModel,omitempty"`
	DefaultModelOptions []BotModelOption   `json:"defaultModelOptions,omitempty"`
	Provider            *string            `json:"provider,omitempty"`
	Model               *string            `json:"model,omitempty"`
	PermissionMode      *string            `json:"permissionMode,omitempty"`
	ToolWhitelist       []string           `json:"toolWhitelist,omitempty"`
	Tags                []string           `json:"tags,omitempty"`
	Capabilities        []string           `json:"capabilities,omitempty"`
	AllowedRootGroupIDs []string           `json:"allowedRootGroupIds,omitempty"`
	AllowedTags         []string           `json:"allowedTags,omitempty"`
	UISurface           json.RawMessage    `json:"uiSurface,omitempty"`
}

type BotManagedProjectsResult struct {
	BotID        string            `json:"botId"`
	ProjectScope BotProjectScope   `json:"projectScope"`
	Projects     []ProjectInstance `json:"projects"`
}

type BotActivity struct {
	Bot             BotRosterItem     `json:"bot"`
	Tasks           []Task            `json:"tasks"`
	Runs            []Run             `json:"runs"`
	Approvals       []ApprovalRequest `json:"approvals"`
	Conversations   []Conversation    `json:"conversations"`
	Memories        []BotMemoryEntry  `json:"memories"`
	Skills          []BotSkill        `json:"skills"`
	Proposals       []MemoryProposal  `json:"proposals"`
	Schedules       []Schedule        `json:"schedules"`
	ManagedProjects []ProjectInstance `json:"managedProjects"`
}

type ConversationFilter struct {
	BotID                string `json:"botId,omitempty"`
	ProjectID            string `json:"projectId,omitempty"`
	IncludeArchived      bool   `json:"includeArchived,omitempty"`
	ArchivedOnly         bool   `json:"archivedOnly,omitempty"`
	ExcludeSilent        bool   `json:"excludeSilent,omitempty"`
	OmitCompactedSummary bool   `json:"omitCompactedSummary,omitempty"`
	Q                    string `json:"q,omitempty"`
	Limit                int    `json:"limit,omitempty"`
}

type BulkArchiveConversationsInput struct {
	ConversationIDs        []string `json:"conversationIds,omitempty"`
	BotID                  string   `json:"botId,omitempty"`
	Scope                  string   `json:"scope,omitempty"`
	ExcludeConversationIDs []string `json:"excludeConversationIds,omitempty"`
}

type BulkArchiveConversationsResult struct {
	ArchivedCount int            `json:"archivedCount"`
	ArchivedIDs   []string       `json:"archivedIds"`
	Conversations []Conversation `json:"conversations"`
}

type RunConversationMaintenanceInput struct {
	Trigger                            string `json:"trigger,omitempty"`
	ScheduleAutoArchiveAfterDays       *int   `json:"scheduleAutoArchiveAfterDays,omitempty"`
	ConversationAutoArchiveAfterDays   *int   `json:"conversationAutoArchiveAfterDays,omitempty"`
	CompactAfterDays                   *int   `json:"compactAfterDays,omitempty"`
}

type CreateConversationInput struct {
	ID        string  `json:"id,omitempty"`
	Title     string  `json:"title"`
	BotID     *string `json:"botId,omitempty"`
	Scope     string  `json:"scope,omitempty"`
	ProjectID *string `json:"projectId,omitempty"`
}

type SendConversationMessageInput struct {
	Content      string               `json:"content"`
	SenderID     string               `json:"senderId,omitempty"`
	TargetBotID  *string              `json:"targetBotId,omitempty"`
	ProjectID    *string              `json:"projectId,omitempty"`
	ForceFanout  bool                 `json:"forceFanout,omitempty"`
	ExecutorSpec *DynamicExecutorSpec `json:"executorSpec,omitempty"`
}

type SendMessageResult struct {
	Message              ConversationMessage   `json:"message"`
	Reply                *ConversationMessage  `json:"reply,omitempty"`
	Replies              []ConversationMessage `json:"replies"`
	RoutePlan            RoutePlan             `json:"routePlan"`
	Task                 *Task                 `json:"task,omitempty"`
	ChildTasks           []Task                `json:"childTasks"`
	Run                  *Run                  `json:"run,omitempty"`
	AutoRecordedMemories []BotMemoryEntry      `json:"autoRecordedMemories,omitempty"`
	MemoryProposals      []MemoryProposal      `json:"memoryProposals,omitempty"`
	Conflicts            []ContextConflict     `json:"conflicts,omitempty"`
	Timeline             []ConversationMessage `json:"timeline"`
}

type ConversationTimeline struct {
	Conversation Conversation          `json:"conversation"`
	Timeline     []ConversationMessage `json:"timeline"`
	Messages     []ConversationMessage `json:"messages"`
	RunEvents    []RunEvent            `json:"runEvents"`
}

type InboxFilter struct {
	Filter          string `json:"filter,omitempty"`
	UnreadOnly      bool   `json:"unreadOnly,omitempty"`
	NeedsActionOnly bool   `json:"needsActionOnly,omitempty"`
	Status          string `json:"status,omitempty"`
	ProjectID       string `json:"projectId,omitempty"`
	BotID           string `json:"botId,omitempty"`
	ScheduleID      string `json:"scheduleId,omitempty"`
	IncludeArchived bool   `json:"includeArchived,omitempty"`
	Q               string `json:"q,omitempty"`
	UserID          string `json:"userId,omitempty"`
	Limit           int    `json:"limit,omitempty"`
	Offset          int    `json:"offset,omitempty"`
}

type CreateTaskInput struct {
	ID               string         `json:"id,omitempty"`
	Title            string         `json:"title"`
	Description      string         `json:"description,omitempty"`
	Scope            string         `json:"scope,omitempty"`
	PrimaryProjectID *string        `json:"primaryProjectId,omitempty"`
	AssignedBotID    *string        `json:"assignedBotId,omitempty"`
	Priority         string         `json:"priority,omitempty"`
	Status           string         `json:"status,omitempty"`
	StartRun         bool           `json:"startRun,omitempty"`
	Provider         string         `json:"provider,omitempty"`
	Model            string         `json:"model,omitempty"`
	Metadata         map[string]any `json:"metadata,omitempty"`
}

type CreateTaskResult struct {
	Task InboxTask `json:"task"`
	Run  *Run      `json:"run,omitempty"`
}

type CreateChildTaskInput struct {
	Title            string  `json:"title"`
	Description      string  `json:"description,omitempty"`
	PrimaryProjectID *string `json:"primaryProjectId,omitempty"`
	AssignedBotID    *string `json:"assignedBotId,omitempty"`
	Priority         string  `json:"priority,omitempty"`
}

type BatchTaskActionInput struct {
	Action         string   `json:"action"`
	TaskIDs        []string `json:"taskIds"`
	UserID         string   `json:"userId,omitempty"`
	IdempotencyKey *string  `json:"idempotencyKey,omitempty"`
	Reason         string   `json:"reason,omitempty"`
}

type ResolveTaskProposalInput struct {
	Decision  string  `json:"decision"`
	Note      string  `json:"note,omitempty"`
	ProjectID *string `json:"projectId,omitempty"`
	BotID     *string `json:"botId,omitempty"`
}

type ResolveTaskProposalResult struct {
	Task                     InboxTask `json:"task"`
	Decision                 string    `json:"decision"`
	DispatchedTaskID         *string   `json:"dispatchedTaskId,omitempty"`
	DispatchedConversationID *string   `json:"dispatchedConversationId,omitempty"`
	DispatchedThreadID       *string   `json:"dispatchedThreadId,omitempty"`
}

type TaskDetail struct {
	Task           InboxTask             `json:"task"`
	ParentTask     *Task                 `json:"parentTask"`
	ChildTasks     []Task                `json:"childTasks"`
	LinkedProjects []LinkedProjectDetail `json:"linkedProjects"`
	Runs           []Run                 `json:"runs"`
	Handoffs       []HandoffRecord       `json:"handoffs"`
	Approvals      []ApprovalRequest     `json:"approvals"`
	Timeline       []TimelineEntry       `json:"timeline"`
}

type CreateScheduleInput struct {
	ID                   string               `json:"id,omitempty"`
	Name                 string               `json:"name"`
	PromptTemplate       string               `json:"promptTemplate"`
	Cron                 string               `json:"cron"`
	Timezone             string               `json:"timezone,omitempty"`
	BotID                string               `json:"botId"`
	TargetScope          string               `json:"targetScope,omitempty"`
	ProjectScopeMode     string               `json:"projectScopeMode,omitempty"`
	FilterTags           []string             `json:"filterTags,omitempty"`
	TargetProjectIDs     []string             `json:"targetProjectIds,omitempty"`
	InheritBotMemory     *bool                `json:"inheritBotMemory,omitempty"`
	InheritBotSkills     *bool                `json:"inheritBotSkills,omitempty"`
	ExecutorOverride     *DynamicExecutorSpec `json:"executorOverride,omitempty"`
	ReportConversationID *string              `json:"reportConversationId,omitempty"`
	NotifyPolicy         string               `json:"notifyPolicy,omitempty"`
	ConcurrencyPolicy    string               `json:"concurrencyPolicy,omitempty"`
	MisfirePolicy        string               `json:"misfirePolicy,omitempty"`
	MaxActiveOccurrences int                  `json:"maxActiveOccurrences,omitempty"`
	Enabled              *bool                `json:"enabled,omitempty"`
}

type UpdateScheduleInput struct {
	Name                  *string              `json:"name,omitempty"`
	PromptTemplate        *string              `json:"promptTemplate,omitempty"`
	Cron                  *string              `json:"cron,omitempty"`
	Timezone              *string              `json:"timezone,omitempty"`
	Enabled               *bool                `json:"enabled,omitempty"`
	TargetScope           *string              `json:"targetScope,omitempty"`
	ProjectScopeMode      *string              `json:"projectScopeMode,omitempty"`
	FilterTags            []string             `json:"filterTags,omitempty"`
	TargetProjectIDs      []string             `json:"targetProjectIds,omitempty"`
	BotID                 *string              `json:"botId,omitempty"`
	InheritBotMemory      *bool                `json:"inheritBotMemory,omitempty"`
	InheritBotSkills      *bool                `json:"inheritBotSkills,omitempty"`
	ExecutorOverride      *DynamicExecutorSpec `json:"executorOverride,omitempty"`
	ClearExecutorOverride bool                 `json:"-"`
	ReportConversationID  *string              `json:"reportConversationId,omitempty"`
	NotifyPolicy          *string              `json:"notifyPolicy,omitempty"`
	ConcurrencyPolicy     *string              `json:"concurrencyPolicy,omitempty"`
	MisfirePolicy         *string              `json:"misfirePolicy,omitempty"`
	MaxActiveOccurrences  *int                 `json:"maxActiveOccurrences,omitempty"`
}

func (u *UpdateScheduleInput) UnmarshalJSON(data []byte) error {
	type Alias UpdateScheduleInput
	var alias Alias
	if err := json.Unmarshal(data, &alias); err != nil {
		return err
	}
	*u = UpdateScheduleInput(alias)

	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err == nil {
		if field, ok := raw["executorOverride"]; ok && strings.TrimSpace(string(field)) == "null" {
			u.ClearExecutorOverride = true
			u.ExecutorOverride = nil
		}
	}
	return nil
}

type TriggerScheduleInput struct {
	ScheduledAt    string `json:"scheduledAt,omitempty"`
	DedupeKey      string `json:"dedupeKey,omitempty"`
	OccurrenceID   string `json:"occurrenceId,omitempty"`
	ConversationID string `json:"conversationId,omitempty"`
}

type TriggerScheduleResult struct {
	Occurrence         ScheduleOccurrence `json:"occurrence"`
	Task               *Task              `json:"task"`
	RootTask           *Task              `json:"rootTask"`
	ChildTasks         []Task             `json:"childTasks"`
	ResolvedProjectIDs []string           `json:"resolvedProjectIds"`
	ContextSummary     *string            `json:"contextSummary,omitempty"`
	Deduplicated       bool               `json:"deduplicated"`
	Skipped            bool               `json:"skipped"`
}

type RegisterAccountInput struct {
	ID                string   `json:"id,omitempty"`
	Provider          string   `json:"provider"`
	DisplayName       string   `json:"displayName"`
	CredentialRef     string   `json:"credentialRef"`
	HostID            string   `json:"hostId,omitempty"`
	MaxConcurrentRuns int      `json:"maxConcurrentRuns,omitempty"`
	Enabled           *bool    `json:"enabled,omitempty"`
	Models            []string `json:"models,omitempty"`
	Priority          int      `json:"priority,omitempty"`
}

type AccountHealthCheckReport struct {
	AccountID         string         `json:"accountId"`
	Provider          string         `json:"provider"`
	PreviousHealth    string         `json:"previousHealth"`
	Health            string         `json:"health"`
	CredentialPresent bool           `json:"credentialPresent"`
	Detail            string         `json:"detail,omitempty"`
	CheckedAt         string         `json:"checkedAt"`
	Metadata          map[string]any `json:"metadata,omitempty"`
}

type AccountHealthCheckResult struct {
	Account       *AgentAccount            `json:"account"`
	Report        AccountHealthCheckReport `json:"report"`
	QuotaSnapshot *QuotaSnapshot           `json:"quotaSnapshot"`
}

type ProviderUsageBucket struct {
	Provider         string  `json:"provider"`
	AccountCount     int     `json:"accountCount"`
	HealthyAccounts  int     `json:"healthyAccounts"`
	ActiveLeases     int     `json:"activeLeases"`
	RunCount         int     `json:"runCount"`
	TotalTokens      int     `json:"totalTokens"`
	EstimatedCostUSD float64 `json:"estimatedCostUsd"`
}

type UsageSummary struct {
	TotalRuns          int                   `json:"totalRuns"`
	ActiveLeasesCount  int                   `json:"activeLeasesCount"`
	EstimatedCostTotal float64               `json:"estimatedCostTotal"`
	TotalTokens        int                   `json:"totalTokens"`
	Accounts           []AgentAccount        `json:"accounts"`
	Leases             []AccountLease        `json:"leases"`
	QuotaSnapshots     []QuotaSnapshot       `json:"quotaSnapshots"`
	ByProvider         []ProviderUsageBucket `json:"byProvider"`
	Budgets            []BudgetPolicy        `json:"budgets"`
}

type AccountUsageSummary struct {
	AccountID        string             `json:"accountId"`
	Account          *AgentAccount      `json:"account"`
	LatestQuotas     []QuotaSnapshot    `json:"latestQuotas"`
	Entries          []UsageLedgerEntry `json:"entries"`
	TotalTokens      int                `json:"totalTokens"`
	EstimatedCostUSD float64            `json:"estimatedCostUsd"`
}

type AccountUsageResult struct {
	Account        *AgentAccount       `json:"account"`
	Usage          AccountUsageSummary `json:"usage"`
	QuotaSnapshots []QuotaSnapshot     `json:"quotaSnapshots"`
	Leases         []AccountLease      `json:"leases"`
}

type ReserveLeaseInput struct {
	AccountID     string   `json:"accountId"`
	EstimatedCost *float64 `json:"estimatedCost,omitempty"`
	TTLMs         int64    `json:"ttlMs,omitempty"`
}

type StartRunInput struct {
	RequestID          string               `json:"requestId,omitempty"`
	TaskID             string               `json:"taskId"`
	ConversationID     *string              `json:"conversationId,omitempty"`
	ProjectID          *string              `json:"projectId,omitempty"`
	WorktreeID         *string              `json:"worktreeId,omitempty"`
	WorkspacePath      *string              `json:"workspacePath,omitempty"`
	Provider           string               `json:"provider,omitempty"`
	PreferredAccountID string               `json:"preferredAccountId,omitempty"`
	ExcludeAccountIDs  []string             `json:"excludeAccountIds,omitempty"`
	Model              string               `json:"model,omitempty"`
	Goal               string               `json:"goal,omitempty"`
	ExecutionMode      string               `json:"executionMode,omitempty"`
	AutoComplete       *bool                `json:"autoComplete,omitempty"`
	ExecutorSpec       *DynamicExecutorSpec `json:"executorSpec,omitempty"`
}

type StartRunResult struct {
	Run               Run            `json:"run"`
	AccountLease      AccountLease   `json:"accountLease"`
	WorktreeLease     *WorktreeLease `json:"worktreeLease"`
	Events            []RunEvent     `json:"events"`
	BudgetWarnings    []string       `json:"budgetWarnings"`
	RequiresApproval  bool           `json:"requiresApproval"`
	FailoverAttempted bool           `json:"failoverAttempted"`
	IdempotentHit     bool           `json:"idempotentHit"`
}

type CreateHandoffInput struct {
	HandoffRequestID string   `json:"handoffRequestId,omitempty"`
	SourceRunID      *string  `json:"sourceRunId,omitempty"`
	TargetProvider   string   `json:"targetProvider,omitempty"`
	TargetAccountID  *string  `json:"targetAccountId,omitempty"`
	TargetModel      *string  `json:"targetModel,omitempty"`
	Reason           string   `json:"reason,omitempty"`
	Goal             string   `json:"goal,omitempty"`
	NextActions      []string `json:"nextActions,omitempty"`
	PermissionMode   string   `json:"permissionMode,omitempty"`
}

type HandoffResult struct {
	Handoff       HandoffRecord `json:"handoff"`
	SourceRun     Run           `json:"sourceRun"`
	TargetRun     *Run          `json:"targetRun"`
	IdempotentHit bool          `json:"idempotentHit"`
}

type ApprovalFilter struct {
	Status string `json:"status,omitempty"`
	TaskID string `json:"taskId,omitempty"`
}

type CreateApprovalInput struct {
	TaskID          string         `json:"taskId"`
	RunID           *string        `json:"runId,omitempty"`
	Actor           string         `json:"actor,omitempty"`
	Action          string         `json:"action"`
	Summary         string         `json:"summary"`
	BotID           *string        `json:"botId,omitempty"`
	UntrustedSource bool           `json:"untrustedSource,omitempty"`
	RequestPayload  map[string]any `json:"requestPayload,omitempty"`
}

type DecideApprovalInput struct {
	Decision  string `json:"decision"`
	Note      string `json:"note,omitempty"`
	DecidedBy string `json:"decidedBy,omitempty"`
}

type DecideApprovalResult struct {
	Approval ApprovalRequest `json:"approval"`
	Task     *Task           `json:"task,omitempty"`
}

type AuditFilter struct {
	TaskID    string `json:"taskId,omitempty"`
	Action    string `json:"action,omitempty"`
	Actor     string `json:"actor,omitempty"`
	ProjectID string `json:"projectId,omitempty"`
	Limit     int    `json:"limit,omitempty"`
}

type MemoryFilter struct {
	BotID          string `json:"botId,omitempty"`
	Scope          string `json:"scope,omitempty"`
	ProjectID      string `json:"projectId,omitempty"`
	TaskID         string `json:"taskId,omitempty"`
	ConversationID string `json:"conversationId,omitempty"`
	Status         string `json:"status,omitempty"`
	IncludeAll     bool   `json:"includeAll,omitempty"`
}

type SaveMemoryInput struct {
	BotID              string     `json:"botId"`
	Scope              string     `json:"scope"`
	ProjectID          *string    `json:"projectId,omitempty"`
	TaskID             *string    `json:"taskId,omitempty"`
	ConversationID     *string    `json:"conversationId,omitempty"`
	Category           string     `json:"category,omitempty"`
	RecallMode         RecallMode `json:"recallMode,omitempty"`
	Topics             LinkValues `json:"topics,omitzero"`
	LinkedEntityIDs    LinkValues `json:"linkedEntityIds,omitzero"`
	Summary            string     `json:"summary,omitempty"`
	SourceRef          string     `json:"sourceRef,omitempty"`
	ContentRef         string     `json:"contentRef,omitempty"`
	Content            string     `json:"content,omitempty"`
	CreatedBy          string     `json:"createdBy,omitempty"`
	UserLocked         bool       `json:"userLocked,omitempty"`
	Status             string     `json:"status,omitempty"`
	SupersedesMemoryID *string    `json:"supersedesMemoryId,omitempty"`
	UntrustedInput     bool       `json:"untrustedInput,omitempty"`
}

type UpdateMemoryInput struct {
	Content         *string    `json:"content,omitempty"`
	Summary         *string    `json:"summary,omitempty"`
	Category        *string    `json:"category,omitempty"`
	RecallMode      RecallMode `json:"recallMode,omitempty"`
	Topics          LinkValues `json:"topics,omitzero"`
	LinkedEntityIDs LinkValues `json:"linkedEntityIds,omitzero"`
	UserLocked      *bool      `json:"userLocked,omitempty"`
	Status          *string    `json:"status,omitempty"`
	Actor           string     `json:"actor,omitempty"`
}

type CreateMemoryProposalInput struct {
	BotID             string  `json:"botId,omitempty"`
	ConversationID    *string `json:"conversationId,omitempty"`
	TaskID            *string `json:"taskId,omitempty"`
	Action            string  `json:"action"`
	TargetScope       string  `json:"targetScope"`
	TargetProjectID   *string `json:"targetProjectId,omitempty"`
	TargetMemoryID    *string `json:"targetMemoryId,omitempty"`
	TargetSkillID     *string `json:"targetSkillId,omitempty"`
	ProposedContent   string  `json:"proposedContent"`
	ProposedSummary   *string `json:"proposedSummary,omitempty"`
	ProposedSkillName *string `json:"proposedSkillName,omitempty"`
	Category          string  `json:"category,omitempty"`
	Reason            string  `json:"reason"`
}

type ResolveMemoryProposalInput struct {
	Decision              string  `json:"decision"`
	EditedContent         *string `json:"editedContent,omitempty"`
	EditedSummary         *string `json:"editedSummary,omitempty"`
	EditedSkillName       *string `json:"editedSkillName,omitempty"`
	EditedCategory        *string `json:"editedCategory,omitempty"`
	EditedTargetScope     *string `json:"editedTargetScope,omitempty"`
	EditedTargetProjectID *string `json:"editedTargetProjectId,omitempty"`
}

type ResolveMemoryProposalResult struct {
	Proposal MemoryProposal  `json:"proposal"`
	Memory   *BotMemoryEntry `json:"memory"`
	Skill    *BotSkill       `json:"skill"`
}

type CreateSkillInput struct {
	ID          string            `json:"id,omitempty"`
	BotID       string            `json:"botId,omitempty"`
	Name        string            `json:"name"`
	Description string            `json:"description,omitempty"`
	Version     string            `json:"version,omitempty"`
	Triggers    []string          `json:"triggers,omitempty"`
	ContentRef  string            `json:"contentRef,omitempty"`
	Content     string            `json:"content"`
	Parameters  map[string]string `json:"parameters,omitempty"`
	SecretRefs  []string          `json:"secretRefs,omitempty"`
	Enabled     *bool             `json:"enabled,omitempty"`
}

type UpdateSkillInput struct {
	Name        *string           `json:"name,omitempty"`
	Description *string           `json:"description,omitempty"`
	Version     *string           `json:"version,omitempty"`
	Triggers    []string          `json:"triggers,omitempty"`
	ContentRef  *string           `json:"contentRef,omitempty"`
	Content     *string           `json:"content,omitempty"`
	Parameters  map[string]string `json:"parameters,omitempty"`
	SecretRefs  []string          `json:"secretRefs,omitempty"`
	Enabled     *bool             `json:"enabled,omitempty"`
}

type AssembleContextInput struct {
	BotID            string  `json:"botId,omitempty"`
	ProjectID        *string `json:"projectId,omitempty"`
	ConversationID   *string `json:"conversationId,omitempty"`
	TaskID           *string `json:"taskId,omitempty"`
	UserMessage      string  `json:"userMessage,omitempty"`
	IncludeBotMemory *bool   `json:"includeBotMemory,omitempty"`
	IncludeBotSkills *bool   `json:"includeBotSkills,omitempty"`
}

type ResolveConflictInput struct {
	Choice         string  `json:"choice"`
	MemoryID       *string `json:"memoryId,omitempty"`
	SkillID        *string `json:"skillId,omitempty"`
	ConversationID *string `json:"conversationId,omitempty"`
	TaskID         *string `json:"taskId,omitempty"`
	Note           string  `json:"note,omitempty"`
}

type ResolveConflictResult struct {
	OK            bool            `json:"ok"`
	Choice        string          `json:"choice"`
	UpdatedMemory *BotMemoryEntry `json:"updatedMemory"`
	UpdatedSkill  *BotSkill       `json:"updatedSkill"`
}

type SecretFilter struct {
	Scope     string `json:"scope,omitempty"`
	BotID     string `json:"botId,omitempty"`
	ProjectID string `json:"projectId,omitempty"`
}

type CreateSecretInput struct {
	Key             string   `json:"key"`
	Label           string   `json:"label,omitempty"`
	Value           string   `json:"value"`
	Kind            string   `json:"kind,omitempty"`
	Scope           string   `json:"scope,omitempty"`
	BotID           *string  `json:"botId,omitempty"`
	ProjectID       *string  `json:"projectId,omitempty"`
	AllowedBotIDs   []string `json:"allowedBotIds,omitempty"`
	AllowedSkillIDs []string `json:"allowedSkillIds,omitempty"`
	RequireApproval bool     `json:"requireApproval,omitempty"`
	ExpiresAt       *string  `json:"expiresAt,omitempty"`
	ExpiresInDays   *int     `json:"expiresInDays,omitempty"`
}

type UpdateSecretInput struct {
	Label           *string  `json:"label,omitempty"`
	Value           *string  `json:"value,omitempty"`
	Kind            *string  `json:"kind,omitempty"`
	Scope           *string  `json:"scope,omitempty"`
	BotID           *string  `json:"botId,omitempty"`
	ProjectID       *string  `json:"projectId,omitempty"`
	AllowedBotIDs   []string `json:"allowedBotIds,omitempty"`
	AllowedSkillIDs []string `json:"allowedSkillIds,omitempty"`
	RequireApproval *bool    `json:"requireApproval,omitempty"`
	ExpiresAt       *string  `json:"expiresAt,omitempty"`
	ExpiresInDays   *int     `json:"expiresInDays,omitempty"`
	ClearExpiresAt  bool     `json:"-"`
}

func (u *UpdateSecretInput) UnmarshalJSON(data []byte) error {
	type Alias UpdateSecretInput
	var alias Alias
	if err := json.Unmarshal(data, &alias); err != nil {
		return err
	}
	*u = UpdateSecretInput(alias)

	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err == nil {
		if field, ok := raw["expiresAt"]; ok {
			trimmed := strings.TrimSpace(string(field))
			if trimmed == "null" || trimmed == `""` {
				u.ClearExpiresAt = true
				u.ExpiresAt = nil
			}
		}
		if field, ok := raw["expiresInDays"]; ok && strings.TrimSpace(string(field)) == "null" {
			u.ClearExpiresAt = true
			u.ExpiresInDays = nil
		}
	}
	return nil
}

type ResolveSecretInput struct {
	SecretRef string  `json:"secretRef"`
	BotID     *string `json:"botId,omitempty"`
	SkillID   *string `json:"skillId,omitempty"`
	ProjectID *string `json:"projectId,omitempty"`
	TaskID    *string `json:"taskId,omitempty"`
	RunID     *string `json:"runId,omitempty"`
	Actor     string  `json:"actor,omitempty"`
	Approved  bool    `json:"approved,omitempty"`
}

type ExportVaultResult struct {
	Filename string              `json:"filename"`
	Envelope VaultExportEnvelope `json:"envelope"`
}

type ImportVaultInput struct {
	Format     string `json:"format"`
	Payload    string `json:"payload"`
	Passphrase string `json:"passphrase,omitempty"`
	Strategy   string `json:"strategy,omitempty"`
}

type KeychainDiscoverFilter struct {
	IncludeSystem bool   `json:"includeSystem,omitempty"`
	Query         string `json:"query,omitempty"`
}

type KeychainImportItem struct {
	Service   string  `json:"service"`
	Account   string  `json:"account"`
	Key       string  `json:"key,omitempty"`
	Label     string  `json:"label,omitempty"`
	Kind      string  `json:"kind,omitempty"`
	Scope     string  `json:"scope,omitempty"`
	BotID     *string `json:"botId,omitempty"`
	ProjectID *string `json:"projectId,omitempty"`
}

type KeychainImportInput struct {
	Items            []KeychainImportItem `json:"items"`
	Strategy         string               `json:"strategy,omitempty"`
	DefaultScope     string               `json:"defaultScope,omitempty"`
	DefaultBotID     *string              `json:"defaultBotId,omitempty"`
	DefaultProjectID *string              `json:"defaultProjectId,omitempty"`
}

type ExportMigrationResult struct {
	Filename string               `json:"filename"`
	Bundle   MigrationAssetBundle `json:"bundle"`
}

type ImportMigrationInput struct {
	Bundle        MigrationAssetBundle `json:"bundle"`
	ValidatePaths bool                 `json:"validatePaths,omitempty"`
}

type EventFilter struct {
	AggregateType  string `json:"aggregateType,omitempty"`
	AggregateID    string `json:"aggregateId,omitempty"`
	AfterGlobalSeq *int64 `json:"afterGlobalSeq,omitempty"`
	Limit          int    `json:"limit,omitempty"`
}

type NotificationItem struct {
	ID         string  `json:"id"`
	Kind       string  `json:"kind"`
	Title      string  `json:"title"`
	Message    string  `json:"message"`
	TaskID     *string `json:"taskId"`
	ApprovalID *string `json:"approvalId"`
	CreatedAt  string  `json:"createdAt"`
	Read       bool    `json:"read"`
}

type RebuildProjectionsResult struct {
	OK             bool   `json:"ok"`
	ReplayedEvents int    `json:"replayedEvents"`
	Tasks          int    `json:"tasks"`
	Projects       int    `json:"projects"`
	Runs           int    `json:"runs"`
	Handoffs       int    `json:"handoffs"`
	Approvals      int    `json:"approvals"`
	Message        string `json:"message"`
}

type RestoreBackupOptions struct {
	ValidatePaths bool `json:"validatePaths,omitempty"`
}

type ArtifactContent struct {
	Record  ArtifactRecord `json:"record"`
	Content []byte         `json:"-"`
}

// --- Core Service Interfaces ---

// DiscoveryService owns root groups, directory scanning, project registry, and project health.
type DiscoveryService interface {
	ListRootGroups(ctx context.Context) ([]ProjectRootGroup, error)
	CreateRootGroup(ctx context.Context, input CreateRootGroupInput) (ProjectRootGroup, error)
	DeleteRootGroup(ctx context.Context, rootGroupID string) error
	ScanRootGroup(ctx context.Context, rootGroupID string) (ScanResult, error)
	CancelScan(ctx context.Context, rootGroupID string) (CancelScanResult, error)
	ListCandidates(ctx context.Context, rootGroupID string, reviewState string) ([]ProjectCandidate, error)
	ConfirmCandidate(ctx context.Context, candidateID string, input ConfirmCandidateInput) (ConfirmCandidateResult, error)
	IgnoreCandidate(ctx context.Context, candidateID string) (ProjectCandidate, error)
	SearchProjects(ctx context.Context, filter ProjectSearchFilter) ([]ProjectInstance, error)
	GetProject(ctx context.Context, projectID string) (*ProjectInstance, error)
	GetProjectDetail(ctx context.Context, projectID string) (ProjectDetail, error)
	UpdateProject(ctx context.Context, projectID string, input UpdateProjectInput) (ProjectInstance, error)
	GetProjectSessions(ctx context.Context, projectID string, filter ProjectSessionsFilter) (ProjectSessionsResult, error)
	ListProjectHealth(ctx context.Context, projectID string, limit int) ([]ProjectHealthObservation, error)
	CheckProjectHealth(ctx context.Context, projectID string) (CheckProjectHealthResult, error)
}

// RouterService owns bot CRUD, templates, project scope resolution, @mention/project routing, and task route assignment.
type RouterService interface {
	ListBots(ctx context.Context) ([]BotProfile, error)
	GetBot(ctx context.Context, botID string) (*BotProfile, error)
	CreateBot(ctx context.Context, input CreateBotInput) (BotProfile, error)
	UpdateBot(ctx context.Context, botID string, input UpdateBotInput) (BotProfile, error)
	SaveBot(ctx context.Context, bot BotProfile) (BotProfile, error)
	DeleteBot(ctx context.Context, botID string) error
	ListBotTemplates(ctx context.Context) []BotTemplate
	ResolveBotProjects(ctx context.Context, botID string) (BotManagedProjectsResult, error)
	ListBotRoster(ctx context.Context) ([]BotRosterItem, error)
	SyncReadLater(context.Context, ReadLaterSyncInput) (ReadLaterSyncResult, error)
	GetBotSidebarPreferences(ctx context.Context) (BotSidebarPreferences, error)
	UpdateBotSidebarPreferences(ctx context.Context, input UpdateBotSidebarPreferencesInput) (BotSidebarPreferences, error)
	MarkBotRead(ctx context.Context, botID string, input MarkBotReadInput) (MarkBotReadResult, error)
	GetBotActivity(ctx context.Context, botID string) (BotActivity, error)
	PlanRoute(ctx context.Context, input RouteInput) (RoutePlan, error)
	RouteTask(ctx context.Context, taskID string, input RouteTaskInput) (RouteTaskResult, error)
}

// InboxService owns conversations, messages, tasks, read receipts, and batch inbox actions.
type InboxService interface {
	ListConversations(ctx context.Context, filter ConversationFilter) ([]Conversation, error)
	GetConversation(ctx context.Context, conversationID string) (Conversation, error)
	CreateConversation(ctx context.Context, input CreateConversationInput) (Conversation, error)
	ArchiveConversation(ctx context.Context, conversationID string) (Conversation, error)
	UnarchiveConversation(ctx context.Context, conversationID string) (Conversation, error)
	BulkArchiveConversations(ctx context.Context, input BulkArchiveConversationsInput) (BulkArchiveConversationsResult, error)
	GetConversationMaintenanceStatus(ctx context.Context) (ConversationMaintenanceStatus, error)
	RunConversationMaintenance(ctx context.Context, input RunConversationMaintenanceInput) (ConversationMaintenanceReport, error)
	SendConversationMessage(ctx context.Context, conversationID string, input SendConversationMessageInput) (SendMessageResult, error)
	GetConversationTimeline(ctx context.Context, conversationID string) (ConversationTimeline, error)
	ListTasks(ctx context.Context, filter InboxFilter) ([]InboxTask, error)
	ListInbox(ctx context.Context, filter InboxFilter) ([]InboxTask, error)
	CreateTask(ctx context.Context, input CreateTaskInput) (CreateTaskResult, error)
	CreateChildTask(ctx context.Context, parentTaskID string, input CreateChildTaskInput) (InboxTask, error)
	MarkTasksRead(ctx context.Context, taskIDs []string, userID string) ([]TaskReadReceipt, error)
	BatchTaskAction(ctx context.Context, input BatchTaskActionInput) (BatchTaskResult, error)
	ResolveTaskProposal(ctx context.Context, taskID string, input ResolveTaskProposalInput) (ResolveTaskProposalResult, error)
	GetTaskDetail(ctx context.Context, taskID string) (TaskDetail, error)
}

// ScheduleOccurrenceQuery filters schedule occurrence list queries.
type ScheduleOccurrenceQuery struct {
	ScheduleID    string
	BotID         string
	Since         string
	Until         string
	IncludeActive bool
	Limit         int
}

// SchedulerService owns Bot-owned cron schedules and occurrence execution.
type SchedulerService interface {
	ListSchedules(ctx context.Context) ([]Schedule, error)
	ListBotSchedules(ctx context.Context, botID string) ([]Schedule, error)
	CreateSchedule(ctx context.Context, input CreateScheduleInput) (Schedule, error)
	UpdateSchedule(ctx context.Context, scheduleID string, input UpdateScheduleInput) (Schedule, error)
	DeleteSchedule(ctx context.Context, scheduleID string) error
	TriggerSchedule(ctx context.Context, scheduleID string, input TriggerScheduleInput) (TriggerScheduleResult, error)
	ListScheduleOccurrences(ctx context.Context, scheduleID string, limit int) ([]ScheduleOccurrence, error)
	ListScheduleOccurrencesQuery(ctx context.Context, query ScheduleOccurrenceQuery) ([]ScheduleOccurrence, error)
	UpdateOccurrenceStatus(ctx context.Context, occurrenceID string, status string, errMsg *string) (ScheduleOccurrence, error)
	DeleteScheduleOccurrence(ctx context.Context, occurrenceID string) error
}

// ExecutionService owns providers, accounts, usage, leases, runs, and cross-provider handoffs.
type ExecutionService interface {
	ListProviders(ctx context.Context) ([]ProviderInfo, error)
	ListAccounts(ctx context.Context, provider string) ([]AgentAccount, error)
	RegisterAccount(ctx context.Context, input RegisterAccountInput) (AgentAccount, error)
	CheckAccountHealth(ctx context.Context, accountID string) (AccountHealthCheckResult, error)
	GetUsageSummary(ctx context.Context) (UsageSummary, error)
	GetAccountUsage(ctx context.Context, accountID string) (AccountUsageResult, error)
	ReserveAccountLease(ctx context.Context, runID string, input ReserveLeaseInput) (AccountLease, error)
	ReleaseAccountLease(ctx context.Context, leaseID string) (*AccountLease, error)
	StartRun(ctx context.Context, input StartRunInput) (StartRunResult, error)
	GetRun(ctx context.Context, runID string) (*Run, error)
	ListRuns(ctx context.Context, taskID string) ([]Run, error)
	PauseRun(ctx context.Context, runID string) (Run, error)
	ResumeRun(ctx context.Context, runID string, prompt string) (Run, error)
	CancelRun(ctx context.Context, runID string, reason string) (Run, error)
	ListTaskHandoffs(ctx context.Context, taskID string) ([]HandoffRecord, error)
	CreateTaskHandoff(ctx context.Context, taskID string, input CreateHandoffInput) (HandoffResult, error)
}

// GovernanceService owns approvals, audit records, bot memories/proposals/skills, context assembly,
// conflict resolution, events, projections, backup/migration, and artifacts.
type GovernanceService interface {
	ListApprovals(ctx context.Context, filter ApprovalFilter) ([]ApprovalRequest, error)
	CreateApproval(ctx context.Context, input CreateApprovalInput) (ApprovalRequest, error)
	DecideApproval(ctx context.Context, approvalID string, input DecideApprovalInput) (DecideApprovalResult, error)
	ListAuditRecords(ctx context.Context, filter AuditFilter) ([]AuditRecord, error)
	ListMemories(ctx context.Context, filter MemoryFilter) ([]BotMemoryEntry, error)
	SaveMemory(ctx context.Context, input SaveMemoryInput) (BotMemoryEntry, error)
	UpdateMemory(ctx context.Context, botID string, memoryID string, input UpdateMemoryInput) (BotMemoryEntry, error)
	DeleteMemory(ctx context.Context, botID string, memoryID string) error
	AutoRecordRoutineMemory(ctx context.Context, bot BotProfile, input SaveMemoryInput) (*BotMemoryEntry, *MemoryProposal, error)
	ListMemoryProposals(ctx context.Context, botID string, status string) ([]MemoryProposal, error)
	CreateMemoryProposal(ctx context.Context, botID string, input CreateMemoryProposalInput) (MemoryProposal, error)
	ResolveMemoryProposal(ctx context.Context, botID string, proposalID string, input ResolveMemoryProposalInput) (ResolveMemoryProposalResult, error)
	ListSkills(ctx context.Context, botID string) ([]BotSkill, error)
	CreateSkill(ctx context.Context, botID string, input CreateSkillInput) (BotSkill, error)
	UpdateSkill(ctx context.Context, botID string, skillID string, input UpdateSkillInput) (BotSkill, error)
	DeleteSkill(ctx context.Context, botID string, skillID string) error
	AssembleBotContext(ctx context.Context, botID string, input AssembleContextInput) (AssembledBotContext, error)
	ResolveContextConflict(ctx context.Context, botID string, input ResolveConflictInput) (ResolveConflictResult, error)
	ListEvents(ctx context.Context, filter EventFilter) ([]DomainEvent, error)
	SubscribeEvents(ctx context.Context) (<-chan DomainEvent, func())
	ListNotifications(ctx context.Context) ([]NotificationItem, error)
	RebuildProjections(ctx context.Context) (RebuildProjectionsResult, error)
	ExportBackup(ctx context.Context) (BackupBundle, error)
	RestoreBackup(ctx context.Context, bundle BackupBundle, opts RestoreBackupOptions) (RestoreReport, error)
	GetExternalDataDirStatus(ctx context.Context) (ExternalDataDirStatus, error)
	ExportMigrationBundle(ctx context.Context) (ExportMigrationResult, error)
	ImportMigrationBundle(ctx context.Context, input ImportMigrationInput) (MigrationImportReport, error)
	GetArtifact(ctx context.Context, artifactID string) (ArtifactContent, error)
}

// VaultService owns the independent encrypted Secret Vault, ephemeral runtime resolution, and encrypted import/export.
type VaultService interface {
	ListSecrets(ctx context.Context, filter SecretFilter) ([]SecretMetadata, error)
	CreateSecret(ctx context.Context, input CreateSecretInput) (SecretMetadata, error)
	UpdateSecret(ctx context.Context, secretID string, input UpdateSecretInput) (SecretMetadata, error)
	DeleteSecret(ctx context.Context, secretID string) error
	ListSecretAccessLogs(ctx context.Context, secretID string, limit int) ([]SecretAccessLog, error)
	ExportVault(ctx context.Context, passphrase string) (ExportVaultResult, error)
	PreviewImportVault(ctx context.Context, input ImportVaultInput) (VaultImportPreview, error)
	ImportVault(ctx context.Context, input ImportVaultInput) (VaultImportResult, error)
	DiscoverKeychainSecrets(ctx context.Context, filter KeychainDiscoverFilter) (KeychainDiscoverResult, error)
	ImportKeychainSecrets(ctx context.Context, input KeychainImportInput) (VaultImportResult, error)
}

// ControlPlane composes all Botvis core services behind a single contract for HTTP/RPC/Wails gateways.
type ControlPlane interface {
	DiscoveryService
	RouterService
	InboxService
	SchedulerService
	ExecutionService
	GovernanceService
	VaultService
	Close() error
}

// AuthService manages remote/local pairing codes and authenticated device sessions.
type AuthService interface {
	CreatePairingCode(ctx context.Context, method string, scopes []string, subject string, label *string, requiresApproval bool) (PairingCode, error)
	ConsumePairingCode(ctx context.Context, code string, proofKeyThumbprint *string, clientLabel *string, deviceType string) (DeviceSession, string, error)
	ListPairingCodes(ctx context.Context) ([]PairingCode, error)
	RevokePairingCode(ctx context.Context, id string) error
	ListDeviceSessions(ctx context.Context) ([]DeviceSession, error)
	ValidateSessionToken(ctx context.Context, token string) (*DeviceSession, error)
	RevokeDeviceSession(ctx context.Context, sessionID string) error
	TouchDeviceSession(ctx context.Context, sessionID string) error
}

// RelayService manages relay configuration, Tailscale Serve metadata, and remote link status.
type RelayService interface {
	GetRelayConfig(ctx context.Context) (*RelayConfig, error)
	SaveRelayConfig(ctx context.Context, cfg RelayConfig) (RelayConfig, error)
	GetRelayStatus(ctx context.Context) (RelayStatus, error)
}

type ReadLaterChange struct {
	Kind     string         `json:"kind"`
	ThreadID string         `json:"threadId"`
	At       int64          `json:"at"`
	Value    map[string]any `json:"value"`
}
type ReadLaterSyncInput struct {
	Since   int64             `json:"since"`
	Changes []ReadLaterChange `json:"changes"`
}
type ReadLaterSyncResult struct {
	Revision int64             `json:"revision"`
	Changes  []ReadLaterChange `json:"changes"`
}
