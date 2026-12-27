package domain

import "encoding/json"

// ProjectRootGroup defines a local filesystem root configured for project discovery.
type ProjectRootGroup struct {
	ID              string   `json:"id"`
	Name            string   `json:"name"`
	HostID          string   `json:"hostId"`
	Path            string   `json:"path"`
	MaxDepth        int      `json:"maxDepth"`
	IncludePatterns []string `json:"includePatterns"`
	ExcludePatterns []string `json:"excludePatterns"`
	ScanMode        string   `json:"scanMode"`
	Status          string   `json:"status"`
	LastScanAt      *string  `json:"lastScanAt"`
	CreatedAt       string   `json:"createdAt,omitempty"`
	UpdatedAt       string   `json:"updatedAt,omitempty"`
}

// ScanQueueEntry represents a queued directory in a scan checkpoint.
type ScanQueueEntry struct {
	Path  string `json:"path"`
	Depth int    `json:"depth"`
}

// ScanErrorEntry captures a non-fatal directory error encountered during discovery.
type ScanErrorEntry struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

// ScanCheckpoint records incremental discovery progress for resumable/cancellable scans.
type ScanCheckpoint struct {
	RootGroupID          string           `json:"rootGroupId"`
	Status               string           `json:"status"`
	Cursor               *string          `json:"cursor"`
	Queue                []ScanQueueEntry `json:"queue"`
	ProcessedDirectories int              `json:"processedDirectories"`
	LastCandidateID      *string          `json:"lastCandidateId"`
	Errors               []ScanErrorEntry `json:"errors"`
	UpdatedAt            string           `json:"updatedAt"`
}

// DetectionEvidence explains why a directory was classified as a project candidate.
type DetectionEvidence struct {
	Signal     string  `json:"signal"`
	SourcePath string  `json:"sourcePath"`
	Weight     float64 `json:"weight"`
	Detail     string  `json:"detail"`
}

// LogoCandidate identifies a discovered project logo image prior to caching.
type LogoCandidate struct {
	Priority   int     `json:"priority"`
	Source     string  `json:"source"`
	Path       string  `json:"path"`
	ArtifactID *string `json:"artifactId,omitempty"`
}

// ProjectCandidate represents a directory detected during scanning awaiting or after review.
type ProjectCandidate struct {
	ID             string              `json:"id"`
	RootGroupID    string              `json:"rootGroupId"`
	RealPath       string              `json:"realPath"`
	WorkspaceRoot  string              `json:"workspaceRoot"`
	Kind           string              `json:"kind"`
	ProjectKind    string              `json:"projectKind"`
	Confidence     float64             `json:"confidence"`
	Evidence       []DetectionEvidence `json:"evidence"`
	DerivedTags    []string            `json:"derivedTags"`
	ReviewState    string              `json:"reviewState"`
	Fingerprint    string              `json:"fingerprint"`
	GitCommonDir   *string             `json:"gitCommonDir,omitempty"`
	RemoteURL      *string             `json:"remoteUrl"`
	DefaultBranch  *string             `json:"defaultBranch"`
	LogoRef        *string             `json:"logoRef,omitempty"`
	LogoCandidates []LogoCandidate     `json:"logoCandidates,omitempty"`
	Name           string              `json:"name,omitempty"`
	DiscoveredAt   string              `json:"discoveredAt"`
}

// ProjectInstance represents a confirmed, managed project in the control plane registry.
type ProjectInstance struct {
	ID               string   `json:"id"`
	RootGroupID      string   `json:"rootGroupId"`
	HostID           string   `json:"hostId"`
	StableKey        string   `json:"stableKey,omitempty"`
	Name             string   `json:"name"`
	RealPath         string   `json:"realPath"`
	WorkspaceRoot    string   `json:"workspaceRoot"`
	GitCommonDir     *string  `json:"gitCommonDir"`
	RemoteURL        *string  `json:"remoteUrl"`
	DefaultBranch    *string  `json:"defaultBranch"`
	ScanFingerprint  string   `json:"scanFingerprint"`
	Kind             string   `json:"kind"`
	DerivedTags      []string `json:"derivedTags"`
	UserTags         []string `json:"userTags"`
	Aliases          []string `json:"aliases"`
	LogoRef          *string  `json:"logoRef"`
	UserLogoRef      *string  `json:"userLogoRef"`
	LogoArtifactID   *string  `json:"logoArtifactId,omitempty"`
	Status           string   `json:"status"`
	HealthStatus     string   `json:"healthStatus,omitempty"`
	HealthSource     *string  `json:"healthSource,omitempty"`
	HealthSummary    *string  `json:"healthSummary,omitempty"`
	HealthObservedAt *string  `json:"healthObservedAt,omitempty"`
	LastSeenAt       *string  `json:"lastSeenAt"`
	CreatedAt        string   `json:"createdAt,omitempty"`
	UpdatedAt        string   `json:"updatedAt,omitempty"`
}

// ProjectHealthObservation records a single health check measurement for a project.
type ProjectHealthObservation struct {
	ID           string         `json:"id,omitempty"`
	ProjectID    string         `json:"projectId"`
	Source       string         `json:"source"`
	HealthStatus string         `json:"healthStatus"`
	ObservedAt   string         `json:"observedAt"`
	LastError    *string        `json:"lastError"`
	DetailsRef   *string        `json:"detailsRef"`
	Summary      *string        `json:"summary,omitempty"`
	Metadata     map[string]any `json:"metadata,omitempty"`
}

// BotProjectScope defines which projects a Bot manages dynamically or explicitly.
type BotProjectScope struct {
	Mode              string   `json:"mode"`
	RootGroupIDs      []string `json:"rootGroupIds,omitempty"`
	Tags              []string `json:"tags,omitempty"`
	ProjectIDs        []string `json:"projectIds,omitempty"`
	ExcludeProjectIDs []string `json:"excludeProjectIds,omitempty"`
}

// BotMemoryPolicy controls automatic recording and confirmation gates for a Bot's memory evolution.
type BotMemoryPolicy struct {
	AutoRecordRoutineFacts       bool `json:"autoRecordRoutineFacts"`
	ConfirmOnConflictUpdate      bool `json:"confirmOnConflictUpdate"`
	ConfirmOnForget              bool `json:"confirmOnForget"`
	ConfirmOnCrossProjectPromote bool `json:"confirmOnCrossProjectPromote"`
}

// DefaultBotProjectScope returns the default v0.2 project scope (all confirmed active projects).
func DefaultBotProjectScope() BotProjectScope {
	return BotProjectScope{Mode: "all"}
}

// DefaultBotMemoryPolicy returns the default v0.2 memory evolution policy.
func DefaultBotMemoryPolicy() BotMemoryPolicy {
	return BotMemoryPolicy{
		AutoRecordRoutineFacts:       true,
		ConfirmOnConflictUpdate:      false,
		ConfirmOnForget:              true,
		ConfirmOnCrossProjectPromote: true,
	}
}

// DynamicExecutorSpec defines per-task/run dynamic executor overrides without static worker bots.
type DynamicExecutorModelOption struct {
	ID    string `json:"id"`
	Value any    `json:"value"`
}

type DynamicExecutorSpec struct {
	RoleHint             string                       `json:"roleHint,omitempty"`
	InstructionsOverride string                       `json:"instructionsOverride,omitempty"`
	Provider             string                       `json:"provider,omitempty"`
	InstanceID           string                       `json:"instanceId,omitempty"`
	Model                string                       `json:"model,omitempty"`
	ModelOptions         []DynamicExecutorModelOption `json:"modelOptions,omitempty"`
	RuntimeMode          string                       `json:"runtimeMode,omitempty"`
	PermissionMode       string                       `json:"permissionMode,omitempty"`
	InheritBotPermission *bool                        `json:"inheritBotPermission,omitempty"`
	SkillIDs             []string                     `json:"skillIds,omitempty"`
}

// BotStarterPrompt defines a clickable starter prompt displayed in an empty Bot conversation.
type BotStarterPrompt struct {
	Label  string `json:"label"`
	Prompt string `json:"prompt"`
}

// BotProfile configures an autonomous or interactive agent persona in Botvis.
type BotModelOption struct {
	ID    string `json:"id"`
	Value any    `json:"value"`
}

type BotProfile struct {
	ID                  string             `json:"id"`
	Name                string             `json:"name"`
	Enabled             bool               `json:"enabled"`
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
	PolicyRef           *string            `json:"policyRef,omitempty"`
	Tags                []string           `json:"tags,omitempty"`
	Capabilities        []string           `json:"capabilities,omitempty"`
	Provider            string             `json:"provider,omitempty"`
	Model               string             `json:"model,omitempty"`
	AllowedRootGroupIDs []string           `json:"allowedRootGroupIds,omitempty"`
	AllowedTags         []string           `json:"allowedTags,omitempty"`
	ToolWhitelist       []string           `json:"toolWhitelist,omitempty"`
	Skills              []string           `json:"skills,omitempty"`
	PermissionMode      string             `json:"permissionMode,omitempty"`
	TriggerStatuses     []string           `json:"triggerStatuses,omitempty"`
	FallbackBotID       *string            `json:"fallbackBotId,omitempty"`
	UISurface           json.RawMessage    `json:"uiSurface,omitempty"`
	CreatedAt           string             `json:"createdAt,omitempty"`
	UpdatedAt           string             `json:"updatedAt,omitempty"`
}

// BotTemplate defines an optional starter template for creating a new Bot (never auto-seeded).
type BotTemplate struct {
	ID              string          `json:"id"`
	Name            string          `json:"name"`
	CustomRoleLabel string          `json:"customRoleLabel"`
	Avatar          string          `json:"avatar"`
	Description     string          `json:"description"`
	Instructions    string          `json:"instructions"`
	ProjectScope    BotProjectScope `json:"projectScope"`
	DefaultProvider string          `json:"defaultProvider"`
	DefaultModel    string          `json:"defaultModel"`
	PermissionMode  string          `json:"permissionMode"`
	MemoryPolicy    BotMemoryPolicy `json:"memoryPolicy"`
	ToolWhitelist   []string        `json:"toolWhitelist"`
	SuggestedTags   []string        `json:"suggestedTags,omitempty"`
}

// BotRosterItem extends BotProfile with live inbox/run/approval counts and read watermarks for the UI roster.
type BotRosterItem struct {
	BotProfile
	Unread                             int      `json:"unread"`
	NeedsAction                        int      `json:"needsAction"`
	Approvals                          int      `json:"approvals"`
	PendingConfirmations               int      `json:"pendingConfirmations"`
	PendingConfirmationConversationIDs []string `json:"pendingConfirmationConversationIds,omitempty"`
	Running                            int      `json:"running"`
	Waiting                            int      `json:"waiting"`
	LastRunStatus                      *string  `json:"lastRunStatus"`
	LastMessagePreview                 *string  `json:"lastMessagePreview"`
	LastMessageAt                      *string  `json:"lastMessageAt"`
	LastCompletedAt                    *string  `json:"lastCompletedAt"`
	LastReadAt                         *string  `json:"lastReadAt"`
	HasUnreadCompletion                bool     `json:"hasUnreadCompletion"`
}

// MarkBotReadInput requests updating a bot's completion read watermark.
type MarkBotReadInput struct {
	ReadAt *string `json:"readAt,omitempty"`
	Unread bool    `json:"unread,omitempty"`
}

// MarkBotReadResult returns the persisted read watermark state for a bot.
type MarkBotReadResult struct {
	BotID               string  `json:"botId"`
	LastReadAt          *string `json:"lastReadAt"`
	HasUnreadCompletion bool    `json:"hasUnreadCompletion"`
}

// BotSidebarGroup defines a collapsible sidebar directory group (up to 2 levels).
type BotSidebarGroup struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	ParentID  *string `json:"parentId"`
	Collapsed bool    `json:"collapsed"`
}

// BotSidebarLayout stores directory groups, bot-to-group assignments, and manual bot order.
type BotSidebarLayout struct {
	Groups       []BotSidebarGroup `json:"groups"`
	BotGroupByID map[string]string `json:"botGroupById"`
	BotOrder     []string          `json:"botOrder"`
}

// BotSidebarAppearancePreferences stores UI layout & feature visibility preferences synced between PC and mobile.
type BotSidebarAppearancePreferences struct {
	BotLayout             string   `json:"botLayout"`
	SessionCenterMode     string   `json:"sessionCenterMode,omitempty"`
	RecentSessionsEnabled bool     `json:"recentSessionsEnabled"`
	HostSwitcherEnabled   bool     `json:"hostSwitcherEnabled"`
	ViewSwitcherEnabled   bool     `json:"viewSwitcherEnabled"`
	HiddenViewModes       []string `json:"hiddenViewModes"`
}

// BotSidebarAppearancePatch partially updates BotSidebarAppearancePreferences.
type BotSidebarAppearancePatch struct {
	BotLayout             *string   `json:"botLayout,omitempty"`
	SessionCenterMode     *string   `json:"sessionCenterMode,omitempty"`
	RecentSessionsEnabled *bool     `json:"recentSessionsEnabled,omitempty"`
	HostSwitcherEnabled   *bool     `json:"hostSwitcherEnabled,omitempty"`
	ViewSwitcherEnabled   *bool     `json:"viewSwitcherEnabled,omitempty"`
	HiddenViewModes       *[]string `json:"hiddenViewModes,omitempty"`
}

// BotSidebarPreferences stores pinned bots, directory layout, and UI appearance synced between PC and mobile.
type BotSidebarPreferences struct {
	PinnedBotIDs []string                         `json:"pinnedBotIds"`
	Layout       BotSidebarLayout                 `json:"layout"`
	Appearance   *BotSidebarAppearancePreferences `json:"appearance,omitempty"`
	UpdatedAt    *string                          `json:"updatedAt"`
}

// UpdateBotSidebarPreferencesInput patches pinned bots, directory layout, and/or UI appearance.
type UpdateBotSidebarPreferencesInput struct {
	PinnedBotIDs *[]string                  `json:"pinnedBotIds,omitempty"`
	Layout       *BotSidebarLayout          `json:"layout,omitempty"`
	Appearance   *BotSidebarAppearancePatch `json:"appearance,omitempty"`
}

// Conversation represents a chat thread scoped globally, to a portfolio, or to a project.
type Conversation struct {
	ID               string  `json:"id"`
	BotID            *string `json:"botId"`
	Title            string  `json:"title"`
	Scope            string  `json:"scope"`
	ProjectID        *string `json:"projectId"`
	ArchivedAt       *string `json:"archivedAt,omitempty"`
	CompactedAt      *string `json:"compactedAt,omitempty"`
	CompactedSummary *string `json:"compactedSummary,omitempty"`
	Silent           bool    `json:"silent,omitempty"`
	CreatedAt        string  `json:"createdAt"`
	UpdatedAt        string  `json:"updatedAt"`
}

// ConversationMaintenanceReport summarizes one auto-archive & cold-data compaction pass.
type ConversationMaintenanceReport struct {
	Trigger               string `json:"trigger"`
	RanAt                 string `json:"ranAt"`
	ArchivedCount         int    `json:"archivedCount"`
	CompactedCount        int    `json:"compactedCount"`
	PurgedMessageCount    int    `json:"purgedMessageCount"`
	PurgedHostThreadCount int    `json:"purgedHostThreadCount"`
	PurgedOccurrenceCount int    `json:"purgedOccurrenceCount"`
	ReclaimedBytes        int64  `json:"reclaimedBytes"`
	DatabaseBytes         int64  `json:"databaseBytes"`
	ReclaimableBytes      int64  `json:"reclaimableBytes"`
}

// ConversationMaintenanceStatus reports live conversation storage accounting and the last pass.
type ConversationMaintenanceStatus struct {
	TotalConversations     int                            `json:"totalConversations"`
	ActiveConversations    int                            `json:"activeConversations"`
	ArchivedConversations  int                            `json:"archivedConversations"`
	CompactedConversations int                            `json:"compactedConversations"`
	DatabaseBytes          int64                          `json:"databaseBytes"`
	ReclaimableBytes       int64                          `json:"reclaimableBytes"`
	LastReport             *ConversationMaintenanceReport `json:"lastReport"`
}

// ConversationMessage represents a single entry in a conversation timeline.
type ConversationMessage struct {
	ID                      string         `json:"id"`
	ConversationID          string         `json:"conversationId"`
	SenderType              string         `json:"senderType"`
	SenderID                string         `json:"senderId"`
	TargetBotID             *string        `json:"targetBotId"`
	SourceConversationID    *string        `json:"sourceConversationId"`
	LinkedSubconversationID *string        `json:"linkedSubconversationId"`
	TaskID                  *string        `json:"taskId"`
	RunID                   *string        `json:"runId"`
	HandoffID               *string        `json:"handoffId,omitempty"`
	ApprovalID              *string        `json:"approvalId,omitempty"`
	Kind                    string         `json:"kind"`
	ContentRef              string         `json:"contentRef"`
	Content                 string         `json:"content,omitempty"`
	Sequence                int            `json:"sequence,omitempty"`
	Metadata                map[string]any `json:"metadata,omitempty"`
	CreatedAt               string         `json:"createdAt"`
}

// TimelineEntry unifies messages, events, handoffs, approvals, and runs on a task timeline.
type TimelineEntry struct {
	ID             string         `json:"id"`
	Sequence       int            `json:"sequence"`
	Kind           string         `json:"kind"`
	OccurredAt     string         `json:"occurredAt"`
	ConversationID *string        `json:"conversationId"`
	TaskID         *string        `json:"taskId"`
	RunID          *string        `json:"runId"`
	HandoffID      *string        `json:"handoffId,omitempty"`
	ApprovalID     *string        `json:"approvalId,omitempty"`
	Summary        string         `json:"summary"`
	Payload        map[string]any `json:"payload"`
}

// ParsedMentions captures explicit @bot, @project, path, and URL mentions extracted from text.
type ParsedMentions struct {
	Bot           *string  `json:"bot"`
	Project       *string  `json:"project"`
	Path          *string  `json:"path"`
	URL           *string  `json:"url,omitempty"`
	Tokens        []string `json:"tokens"`
	BotTokens     []string `json:"botTokens,omitempty"`
	ProjectTokens []string `json:"projectTokens,omitempty"`
}

// RouteCandidate scores a candidate project for Supervisor routing.
type RouteCandidate struct {
	Project    ProjectInstance `json:"project"`
	Score      float64         `json:"score"`
	Confidence float64         `json:"confidence"`
	Reasons    []string        `json:"reasons"`
}

// RoutePlan captures the Bot routing resolution for a user message or task.
type RoutePlan struct {
	Status               string               `json:"status"`
	IntentKind           string               `json:"intentKind,omitempty"`
	Bot                  *BotProfile          `json:"bot"`
	WorkerBot            *BotProfile          `json:"workerBot,omitempty"`
	Project              *ProjectInstance     `json:"project"`
	TargetProjects       []ProjectInstance    `json:"targetProjects,omitempty"`
	ExecutorSpec         *DynamicExecutorSpec `json:"executorSpec,omitempty"`
	Candidates           []RouteCandidate     `json:"candidates"`
	TaskScope            string               `json:"taskScope"`
	WorkerRole           string               `json:"workerRole"`
	Reasons              []string             `json:"reasons"`
	ExplicitMentions     *ParsedMentions      `json:"explicitMentions,omitempty"`
	InferredTags         []string             `json:"inferredTags,omitempty"`
	InferredCapabilities []string             `json:"inferredCapabilities,omitempty"`
	RequiresConfirmation *bool                `json:"requiresConfirmation,omitempty"`
}

// Task represents a tracked unit of work in the control plane.
type Task struct {
	ID                   string         `json:"id"`
	Title                string         `json:"title"`
	Description          string         `json:"description"`
	Scope                string         `json:"scope"`
	PrimaryProjectID     *string        `json:"primaryProjectId"`
	ParentTaskID         *string        `json:"parentTaskId"`
	SourceConversationID *string        `json:"sourceConversationId"`
	ScheduleID           *string        `json:"scheduleId"`
	OccurrenceID         *string        `json:"occurrenceId,omitempty"`
	AssignedBotID        *string        `json:"assignedBotId,omitempty"`
	Source               string         `json:"source"`
	Status               string         `json:"status"`
	NeedsAction          bool           `json:"needsAction"`
	Priority             string         `json:"priority"`
	ArchivedAt           *string        `json:"archivedAt,omitempty"`
	Metadata             map[string]any `json:"metadata,omitempty"`
	CreatedAt            string         `json:"createdAt"`
	UpdatedAt            string         `json:"updatedAt"`
	CompletedAt          *string        `json:"completedAt"`
}

// InboxTask extends Task with user read state and related aggregation counts.
type InboxTask struct {
	Task
	IsRead               bool     `json:"isRead"`
	ReadAt               *string  `json:"readAt"`
	LinkedProjectIds     []string `json:"linkedProjectIds"`
	ChildCount           int      `json:"childCount"`
	ActiveRunCount       int      `json:"activeRunCount"`
	PendingApprovalCount int      `json:"pendingApprovalCount"`
}

// TaskProjectLink associates a task with one or more projects.
type TaskProjectLink struct {
	TaskID       string `json:"taskId"`
	ProjectID    string `json:"projectId"`
	Relation     string `json:"relation"`
	DisplayOrder int    `json:"displayOrder"`
}

// LinkedProjectDetail expands a TaskProjectLink with its resolved project record.
type LinkedProjectDetail struct {
	TaskProjectLink
	Project *ProjectInstance `json:"project"`
}

// TaskReadReceipt records when a user marked a task as read.
type TaskReadReceipt struct {
	TaskID string `json:"taskId"`
	UserID string `json:"userId"`
	ReadAt string `json:"readAt"`
}

// BatchTaskItemResult reports the per-task outcome of a batch inbox operation.
type BatchTaskItemResult struct {
	TaskID     string  `json:"taskId"`
	Status     string  `json:"status"`
	Reason     string  `json:"reason,omitempty"`
	TaskStatus *string `json:"taskStatus,omitempty"`
}

// BatchTaskResult summarizes a batch operation across multiple tasks.
type BatchTaskResult struct {
	Action         string                `json:"action"`
	IdempotencyKey *string               `json:"idempotencyKey"`
	Total          int                   `json:"total"`
	Succeeded      int                   `json:"succeeded"`
	Skipped        int                   `json:"skipped"`
	Failed         int                   `json:"failed"`
	Items          []BatchTaskItemResult `json:"items"`
}

// Schedule configures recurring cron-driven task execution owned by a Bot.
type Schedule struct {
	ID                   string               `json:"id"`
	Name                 string               `json:"name"`
	PromptTemplate       string               `json:"promptTemplate"`
	Cron                 string               `json:"cron"`
	Timezone             string               `json:"timezone"`
	Enabled              bool                 `json:"enabled"`
	TargetScope          string               `json:"targetScope"`
	ProjectScopeMode     string               `json:"projectScopeMode,omitempty"`
	FilterTags           []string             `json:"filterTags,omitempty"`
	TargetProjectIDs     []string             `json:"targetProjectIds"`
	BotID                string               `json:"botId"`
	InheritBotMemory     bool                 `json:"inheritBotMemory"`
	InheritBotSkills     bool                 `json:"inheritBotSkills"`
	ExecutorOverride     *DynamicExecutorSpec `json:"executorOverride,omitempty"`
	ReportConversationID *string              `json:"reportConversationId,omitempty"`
	NotifyPolicy         string               `json:"notifyPolicy,omitempty"`
	ConcurrencyPolicy    string               `json:"concurrencyPolicy"`
	MisfirePolicy        string               `json:"misfirePolicy"`
	MaxActiveOccurrences int                  `json:"maxActiveOccurrences"`
	NextRunAt            *string              `json:"nextRunAt"`
	LastRunAt            *string              `json:"lastRunAt"`
	CreatedAt            string               `json:"createdAt"`
	UpdatedAt            string               `json:"updatedAt"`
}

// ScheduleOccurrence tracks a single triggered firing of a Schedule.
type ScheduleOccurrence struct {
	ID                 string   `json:"id"`
	ScheduleID         string   `json:"scheduleId"`
	BotID              string   `json:"botId,omitempty"`
	DedupeKey          string   `json:"dedupeKey"`
	RootTaskID         string   `json:"rootTaskId"`
	ResolvedProjectIDs []string `json:"resolvedProjectIds,omitempty"`
	ContextSummary     *string  `json:"contextSummary,omitempty"`
	ScheduledAt        string   `json:"scheduledAt"`
	StartedAt          *string  `json:"startedAt"`
	CompletedAt        *string  `json:"completedAt"`
	Status             string   `json:"status"`
	Error              *string  `json:"error,omitempty"`
	Silent             bool     `json:"silent,omitempty"`
}

// AgentAccount represents a credentialed provider account (credentialRef only; no plaintext secrets).
type AgentAccount struct {
	ID                string   `json:"id"`
	Provider          string   `json:"provider"`
	DisplayName       string   `json:"displayName"`
	CredentialRef     string   `json:"credentialRef"`
	HostID            string   `json:"hostId"`
	Enabled           bool     `json:"enabled"`
	Health            string   `json:"health"`
	MaxConcurrentRuns int      `json:"maxConcurrentRuns"`
	Models            []string `json:"models,omitempty"`
	Priority          int      `json:"priority,omitempty"`
	LastHealthCheckAt *string  `json:"lastHealthCheckAt,omitempty"`
	CreatedAt         string   `json:"createdAt,omitempty"`
	UpdatedAt         string   `json:"updatedAt,omitempty"`
}

// QuotaSnapshot captures remaining quota observed or estimated for an account.
type QuotaSnapshot struct {
	ID         string   `json:"id,omitempty"`
	AccountID  string   `json:"accountId"`
	Provider   string   `json:"provider"`
	Model      *string  `json:"model"`
	Window     string   `json:"window"`
	Remaining  *float64 `json:"remaining"`
	ResetAt    *string  `json:"resetAt"`
	ObservedAt string   `json:"observedAt"`
	Confidence string   `json:"confidence"`
}

// AccountLease represents a concurrency slot reservation held by a run on an account.
type AccountLease struct {
	ID            string   `json:"id"`
	AccountID     string   `json:"accountId"`
	RunID         string   `json:"runId"`
	ReservedAt    string   `json:"reservedAt"`
	ExpiresAt     string   `json:"expiresAt"`
	ReleasedAt    *string  `json:"releasedAt"`
	EstimatedCost *float64 `json:"estimatedCost"`
}

// BudgetPolicy defines spending limits and approval thresholds for a scope.
type BudgetPolicy struct {
	ID                      string   `json:"id"`
	Scope                   string   `json:"scope"`
	ScopeID                 string   `json:"scopeId"`
	LimitUSD                float64  `json:"limitUsd"`
	SpentUSD                float64  `json:"spentUsd"`
	Period                  string   `json:"period"`
	HardLimit               bool     `json:"hardLimit"`
	RequireApprovalAboveUSD *float64 `json:"requireApprovalAboveUsd,omitempty"`
	UpdatedAt               string   `json:"updatedAt"`
}

// UsageLedgerEntry records token and cost accounting for a run.
type UsageLedgerEntry struct {
	ID               string  `json:"id"`
	AccountID        string  `json:"accountId"`
	Provider         string  `json:"provider"`
	Model            *string `json:"model"`
	RunID            *string `json:"runId"`
	InputTokens      int     `json:"inputTokens"`
	OutputTokens     int     `json:"outputTokens"`
	EstimatedCostUSD float64 `json:"estimatedCostUsd"`
	RecordedAt       string  `json:"recordedAt"`
}

// Run represents a single provider execution attempt for a task.
type Run struct {
	ID                string               `json:"id"`
	TaskID            string               `json:"taskId"`
	ConversationID    *string              `json:"conversationId"`
	Provider          string               `json:"provider"`
	AccountID         string               `json:"accountId"`
	Model             string               `json:"model"`
	NativeSessionID   *string              `json:"nativeSessionId"`
	WorktreeID        *string              `json:"worktreeId"`
	Status            string               `json:"status"`
	ContinuesRunID    *string              `json:"continuesRunId"`
	StartedAt         *string              `json:"startedAt"`
	CompletedAt       *string              `json:"completedAt"`
	ProjectID         *string              `json:"projectId,omitempty"`
	RequestID         *string              `json:"requestId,omitempty"`
	Error             *string              `json:"error,omitempty"`
	ErrorCode         *string              `json:"errorCode,omitempty"`
	EstimatedCost     *float64             `json:"estimatedCost,omitempty"`
	ToolCallCount     int                  `json:"toolCallCount,omitempty"`
	ChangedFilesCount int                  `json:"changedFilesCount,omitempty"`
	ExecutorSpec      *DynamicExecutorSpec `json:"executorSpec,omitempty"`
	Metrics           map[string]any       `json:"metrics,omitempty"`
	CreatedAt         string               `json:"createdAt,omitempty"`
	UpdatedAt         string               `json:"updatedAt,omitempty"`
}

// RunEvent records a sequenced execution event emitted during a Run.
type RunEvent struct {
	ID             string         `json:"id"`
	RunID          string         `json:"runId"`
	TaskID         string         `json:"taskId"`
	ConversationID *string        `json:"conversationId"`
	HandoffID      *string        `json:"handoffId,omitempty"`
	Sequence       int            `json:"sequence"`
	Type           string         `json:"type"`
	Provider       string         `json:"provider"`
	AccountID      string         `json:"accountId"`
	Message        string         `json:"message,omitempty"`
	Payload        map[string]any `json:"payload"`
	OccurredAt     string         `json:"occurredAt"`
}

// HandoffContext is the 19-field cross-provider context bundle transferred between runs.
type HandoffContext struct {
	SchemaVersion      int      `json:"schemaVersion"`
	ConversationID     string   `json:"conversationId"`
	TaskID             string   `json:"taskId"`
	SourceRunID        string   `json:"sourceRunId"`
	Goal               string   `json:"goal"`
	AcceptanceCriteria []string `json:"acceptanceCriteria"`
	UserConstraints    []string `json:"userConstraints"`
	Decisions          []string `json:"decisions"`
	ProjectID          string   `json:"projectId"`
	WorktreeID         *string  `json:"worktreeId"`
	BaseCommit         *string  `json:"baseCommit"`
	DiffArtifactID     *string  `json:"diffArtifactId"`
	TestArtifactID     *string  `json:"testArtifactId"`
	RecentSummary      string   `json:"recentSummary"`
	OpenQuestions      []string `json:"openQuestions"`
	NextActions        []string `json:"nextActions"`
	PermissionMode     string   `json:"permissionMode"`
	RiskFlags          []string `json:"riskFlags"`
	ExcludedSecrets    []string `json:"excludedSecrets"`
}

// HandoffRecord persists the lifecycle and state of a cross-provider or account handoff.
type HandoffRecord struct {
	ID                string         `json:"id"`
	HandoffRequestID  *string        `json:"handoffRequestId"`
	TaskID            string         `json:"taskId"`
	ConversationID    *string        `json:"conversationId"`
	SourceRunID       string         `json:"sourceRunId"`
	TargetRunID       *string        `json:"targetRunId"`
	SourceProvider    string         `json:"sourceProvider"`
	TargetProvider    string         `json:"targetProvider"`
	SourceAccountID   string         `json:"sourceAccountId"`
	TargetAccountID   *string        `json:"targetAccountId"`
	TargetModel       *string        `json:"targetModel"`
	Mode              string         `json:"mode"`
	Trigger           string         `json:"trigger"`
	Status            string         `json:"status"`
	Reason            *string        `json:"reason,omitempty"`
	ContextArtifactID *string        `json:"contextArtifactId,omitempty"`
	Context           HandoffContext `json:"context"`
	Error             *string        `json:"error"`
	CreatedAt         string         `json:"createdAt"`
	UpdatedAt         string         `json:"updatedAt,omitempty"`
	CompletedAt       *string        `json:"completedAt"`
}

// WorktreeLease enforces exclusive write or shared read access to a git worktree.
type WorktreeLease struct {
	ID           string  `json:"id"`
	ProjectID    string  `json:"projectId"`
	WorktreeID   string  `json:"worktreeId"`
	WorktreePath *string `json:"worktreePath"`
	RunID        string  `json:"runId"`
	TaskID       string  `json:"taskId"`
	Mode         string  `json:"mode"`
	WriteBlocked bool    `json:"writeBlocked"`
	AcquiredAt   string  `json:"acquiredAt"`
	ExpiresAt    string  `json:"expiresAt"`
	ReleasedAt   *string `json:"releasedAt"`
}

// ApprovalPolicyDecision describes the policy evaluation outcome for a RiskAction.
type ApprovalPolicyDecision struct {
	Action                string `json:"action"`
	RiskLevel             string `json:"riskLevel"`
	Decision              string `json:"decision"`
	Reason                string `json:"reason"`
	UntrustedInputBlocked bool   `json:"untrustedInputBlocked"`
}

// ApprovalRequest represents a pending or decided governance approval gate.
type ApprovalRequest struct {
	ID              string         `json:"id"`
	TaskID          string         `json:"taskId"`
	RunID           *string        `json:"runId"`
	ConversationID  *string        `json:"conversationId"`
	ProjectID       *string        `json:"projectId"`
	WorktreeID      *string        `json:"worktreeId"`
	BotID           *string        `json:"botId"`
	Provider        *string        `json:"provider"`
	AccountID       *string        `json:"accountId"`
	Model           *string        `json:"model"`
	Actor           string         `json:"actor"`
	Action          string         `json:"action"`
	RiskLevel       string         `json:"riskLevel"`
	Status          string         `json:"status"`
	Summary         string         `json:"summary"`
	RequestPayload  map[string]any `json:"requestPayload"`
	UntrustedSource bool           `json:"untrustedSource"`
	DecidedBy       *string        `json:"decidedBy"`
	DecisionNote    *string        `json:"decisionNote"`
	DecidedAt       *string        `json:"decidedAt"`
	CreatedAt       string         `json:"createdAt"`
	UpdatedAt       string         `json:"updatedAt"`
}

// AuditRecord captures an immutable security/governance audit log entry.
type AuditRecord struct {
	ID              string   `json:"id"`
	Actor           string   `json:"actor"`
	BotID           *string  `json:"botId"`
	Agent           *string  `json:"agent"`
	ProjectID       *string  `json:"projectId"`
	WorktreeID      *string  `json:"worktreeId"`
	Provider        *string  `json:"provider"`
	AccountID       *string  `json:"accountId"`
	Model           *string  `json:"model"`
	Action          string   `json:"action"`
	OriginalRequest *string  `json:"originalRequest"`
	ApprovedBy      *string  `json:"approvedBy"`
	ApprovedAt      *string  `json:"approvedAt"`
	ToolCalls       []string `json:"toolCalls"`
	Result          *string  `json:"result"`
	Error           *string  `json:"error"`
	TaskID          *string  `json:"taskId"`
	RunID           *string  `json:"runId"`
	HandoffID       *string  `json:"handoffId"`
	ApprovalID      *string  `json:"approvalId"`
	CreatedAt       string   `json:"createdAt"`
}

type LinkValues []string

func (v *LinkValues) UnmarshalJSON(raw []byte) error {
	var values []string
	if err := json.Unmarshal(raw, &values); err != nil {
		return err
	}
	if values == nil {
		return NewValidationError("memory links must be an array of strings")
	}
	*v = values
	return nil
}

type RecallMode string

func (m *RecallMode) UnmarshalJSON(raw []byte) error {
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return err
	}
	switch value {
	case "auto", "always", "on_demand":
		*m = RecallMode(value)
		return nil
	default:
		return NewValidationError("recallMode must be auto, always or on_demand")
	}
}

func (m RecallMode) OrAuto() RecallMode {
	if m == "" {
		return "auto"
	}
	return m
}

// MemoryLinkArchive carries just the part of Node's ontology referenced by exported memories.
type MemoryLinkArchive struct {
	MemoryEntities    []MemoryEntitySnapshot `json:"memoryEntities,omitempty"`
	MemoryEntityLinks []MemoryEntityLink     `json:"memoryEntityLinks,omitempty"`
}

type MemoryEntitySnapshot struct {
	ID        string          `json:"id"`
	OwnerID   string          `json:"ownerId"`
	Kind      string          `json:"kind"`
	RefType   *string         `json:"refType"`
	RefID     *string         `json:"refId"`
	Name      string          `json:"name"`
	Summary   string          `json:"summary"`
	Tags      []string        `json:"tags"`
	Metadata  json.RawMessage `json:"metadata"`
	Origin    string          `json:"origin"`
	Status    string          `json:"status"`
	CreatedAt string          `json:"createdAt"`
	UpdatedAt string          `json:"updatedAt"`
}

type MemoryEntityLink struct {
	MemoryID  string `json:"memoryId"`
	EntityID  string `json:"entityId"`
	Role      string `json:"role"`
	CreatedAt string `json:"createdAt"`
}

// BotMemoryEntry stores scoped persistent memory for a bot across 4 tiers.
type BotMemoryEntry struct {
	ID                 string     `json:"id"`
	BotID              string     `json:"botId"`
	OwnerID            string     `json:"ownerId,omitempty"`
	Scope              string     `json:"scope"`
	ProjectID          *string    `json:"projectId"`
	TaskID             *string    `json:"taskId"`
	ConversationID     *string    `json:"conversationId,omitempty"`
	Category           string     `json:"category,omitempty"`
	RecallMode         RecallMode `json:"recallMode,omitempty"`
	Topics             []string   `json:"topics,omitzero"`
	LinkedEntityIDs    []string   `json:"linkedEntityIds,omitzero"`
	Summary            string     `json:"summary,omitempty"`
	SourceRef          string     `json:"sourceRef"`
	ContentRef         string     `json:"contentRef"`
	Content            string     `json:"content,omitempty"`
	CreatedBy          string     `json:"createdBy,omitempty"`
	UserLocked         bool       `json:"userLocked"`
	Status             string     `json:"status,omitempty"`
	SupersedesMemoryID *string    `json:"supersedesMemoryId,omitempty"`
	CreatedAt          string     `json:"createdAt"`
	UpdatedAt          string     `json:"updatedAt"`
}

// MemoryProposal represents a pending or resolved confirmation card for high-impact memory evolution.
type MemoryProposal struct {
	ID                string  `json:"id"`
	BotID             string  `json:"botId"`
	ConversationID    *string `json:"conversationId"`
	TaskID            *string `json:"taskId"`
	Action            string  `json:"action"`
	TargetScope       string  `json:"targetScope"`
	TargetProjectID   *string `json:"targetProjectId"`
	TargetMemoryID    *string `json:"targetMemoryId"`
	TargetSkillID     *string `json:"targetSkillId"`
	ProposedContent   string  `json:"proposedContent"`
	ProposedSummary   *string `json:"proposedSummary,omitempty"`
	ProposedSkillName *string `json:"proposedSkillName,omitempty"`
	Category          string  `json:"category,omitempty"`
	Reason            string  `json:"reason"`
	Status            string  `json:"status"`
	CreatedAt         string  `json:"createdAt"`
	ResolvedAt        *string `json:"resolvedAt"`
}

// BotSkill stores a reusable procedural SOP/playbook attached to a Bot.
type BotSkill struct {
	ID          string            `json:"id"`
	BotID       string            `json:"botId"`
	Name        string            `json:"name"`
	Description string            `json:"description"`
	Version     string            `json:"version"`
	Triggers    []string          `json:"triggers"`
	ContentRef  string            `json:"contentRef"`
	Content     string            `json:"content"`
	Parameters  map[string]string `json:"parameters,omitempty"`
	SecretRefs  []string          `json:"secretRefs,omitempty"`
	Enabled     bool              `json:"enabled"`
	CreatedAt   string            `json:"createdAt"`
	UpdatedAt   string            `json:"updatedAt"`
}

// ContextConflict records a detected conflict between Memory and Skill across the 3-tier model.
type ContextConflict struct {
	ID               string  `json:"id"`
	Tier             string  `json:"tier"`
	Topic            string  `json:"topic"`
	Summary          string  `json:"summary"`
	MemoryID         *string `json:"memoryId"`
	MemoryScope      *string `json:"memoryScope"`
	MemoryContent    *string `json:"memoryContent"`
	MemoryUpdatedAt  *string `json:"memoryUpdatedAt"`
	SkillID          *string `json:"skillId"`
	SkillName        *string `json:"skillName"`
	SkillExcerpt     *string `json:"skillExcerpt"`
	SkillUpdatedAt   *string `json:"skillUpdatedAt"`
	RequiresApproval bool    `json:"requiresApproval"`
	Blocking         bool    `json:"blocking"`
	AutoAppliedNote  *string `json:"autoAppliedNote,omitempty"`
	Status           string  `json:"status"`
	Resolution       *string `json:"resolution,omitempty"`
}

// AssembledBotContext is the precedence-ordered runtime context assembled for a Bot turn or schedule.
type AssembledBotContext struct {
	BotID                     string            `json:"botId"`
	ProjectID                 *string           `json:"projectId"`
	ConversationID            *string           `json:"conversationId"`
	TaskID                    *string           `json:"taskId"`
	PrecedenceOrder           []string          `json:"precedenceOrder"`
	Instructions              string            `json:"instructions"`
	BotMemories               []BotMemoryEntry  `json:"botMemories"`
	ProjectMemories           []BotMemoryEntry  `json:"projectMemories"`
	ConversationMemories      []BotMemoryEntry  `json:"conversationMemories"`
	TaskMemories              []BotMemoryEntry  `json:"taskMemories"`
	Skills                    []BotSkill        `json:"skills"`
	AutoOverrideNotes         []string          `json:"autoOverrideNotes"`
	Conflicts                 []ContextConflict `json:"conflicts"`
	BlockedByHighRiskConflict bool              `json:"blockedByHighRiskConflict"`
}

// SecretMetadata stores non-sensitive metadata and ACLs for a Secret Vault entry.
type SecretMetadata struct {
	ID              string   `json:"id"`
	Key             string   `json:"key"`
	SecretRef       string   `json:"secretRef"`
	Label           string   `json:"label"`
	Kind            string   `json:"kind"`
	Scope           string   `json:"scope"`
	BotID           *string  `json:"botId"`
	ProjectID       *string  `json:"projectId"`
	AllowedBotIDs   []string `json:"allowedBotIds"`
	AllowedSkillIDs []string `json:"allowedSkillIds"`
	RequireApproval bool     `json:"requireApproval"`
	HasValue        bool     `json:"hasValue"`
	ExpiresAt       *string  `json:"expiresAt"`
	CreatedAt       string   `json:"createdAt"`
	UpdatedAt       string   `json:"updatedAt"`
	LastUsedAt      *string  `json:"lastUsedAt"`
}

// SecretAccessLog records an immutable, zero-plaintext audit log entry for Secret Vault operations.
type SecretAccessLog struct {
	ID        string  `json:"id"`
	SecretID  string  `json:"secretId"`
	SecretKey string  `json:"secretKey"`
	Action    string  `json:"action"`
	BotID     *string `json:"botId"`
	SkillID   *string `json:"skillId"`
	ProjectID *string `json:"projectId"`
	TaskID    *string `json:"taskId"`
	RunID     *string `json:"runId"`
	Actor     string  `json:"actor"`
	Allowed   bool    `json:"allowed"`
	Reason    *string `json:"reason"`
	CreatedAt string  `json:"createdAt"`
}

// VaultImportPreviewItem describes one candidate entry during secret vault import preview/apply.
type VaultImportPreviewItem struct {
	Key              string  `json:"key"`
	Label            string  `json:"label"`
	Kind             string  `json:"kind"`
	Scope            string  `json:"scope"`
	Conflict         bool    `json:"conflict"`
	ExistingSecretID *string `json:"existingSecretId"`
	ResolvedKey      string  `json:"resolvedKey"`
	Action           string  `json:"action"`
}

// VaultImportPreview summarizes planned changes before applying a vault or .env import.
type VaultImportPreview struct {
	Format        string                   `json:"format"`
	Total         int                      `json:"total"`
	NewCount      int                      `json:"newCount"`
	ConflictCount int                      `json:"conflictCount"`
	Items         []VaultImportPreviewItem `json:"items"`
	Warnings      []string                 `json:"warnings"`
}

// VaultImportResult summarizes applied changes after importing secrets into the vault.
type VaultImportResult struct {
	Format      string                   `json:"format"`
	Strategy    string                   `json:"strategy"`
	Imported    int                      `json:"imported"`
	Overwritten int                      `json:"overwritten"`
	Renamed     int                      `json:"renamed"`
	Skipped     int                      `json:"skipped"`
	Items       []VaultImportPreviewItem `json:"items"`
	Warnings    []string                 `json:"warnings"`
}

// KeychainSecretCandidate describes metadata for one macOS Keychain generic-password candidate.
type KeychainSecretCandidate struct {
	ID               string  `json:"id"`
	Service          string  `json:"service"`
	Account          string  `json:"account"`
	Label            string  `json:"label"`
	Description      *string `json:"description"`
	SuggestedKey     string  `json:"suggestedKey"`
	SuggestedKind    string  `json:"suggestedKind"`
	AlreadyExists    bool    `json:"alreadyExists"`
	ExistingSecretID *string `json:"existingSecretId"`
	IsSystemItem     bool    `json:"isSystemItem"`
}

// KeychainDiscoverResult summarizes macOS Keychain metadata discovery (never includes secret values).
type KeychainDiscoverResult struct {
	Supported           bool                      `json:"supported"`
	Platform            string                    `json:"platform"`
	Candidates          []KeychainSecretCandidate `json:"candidates"`
	TotalScanned        int                       `json:"totalScanned"`
	FilteredSystemCount int                       `json:"filteredSystemCount"`
	Warnings            []string                  `json:"warnings"`
}

// VaultKDFParams holds scrypt key derivation parameters for .botvis-vault.enc envelopes.
type VaultKDFParams struct {
	N      int `json:"N"`
	R      int `json:"r"`
	P      int `json:"p"`
	KeyLen int `json:"keyLen"`
}

// VaultExportEnvelope is the passphrase-encrypted portable vault format (.botvis-vault.enc).
type VaultExportEnvelope struct {
	Format           string         `json:"format"`
	KDF              string         `json:"kdf"`
	KDFParams        VaultKDFParams `json:"kdfParams"`
	SaltBase64       string         `json:"saltBase64"`
	IVBase64         string         `json:"ivBase64"`
	AuthTagBase64    string         `json:"authTagBase64"`
	CiphertextBase64 string         `json:"ciphertextBase64"`
	ExportedAt       string         `json:"exportedAt"`
	SecretCount      int            `json:"secretCount"`
}

// ExternalDataDirStatus reports the resolved external user data directory and upgrade isolation status.
type ExternalDataDirStatus struct {
	DataDir          string `json:"dataDir"`
	Source           string `json:"source"`
	StateDBPath      string `json:"stateDbPath"`
	AssetsDir        string `json:"assetsDir"`
	VaultFilePath    string `json:"vaultFilePath"`
	ArtifactsDir     string `json:"artifactsDir"`
	BackupsDir       string `json:"backupsDir"`
	UpgradeSafe      bool   `json:"upgradeSafe"`
	SchemaVersion    int    `json:"schemaVersion"`
	VaultInitialized bool   `json:"vaultInitialized"`
	SecretCount      int    `json:"secretCount"`
	BackupCount      int    `json:"backupCount"`
}

// MigrationSecretRef records a secret reference without plaintext in a MigrationAssetBundle.
type MigrationSecretRef struct {
	Key       string `json:"key"`
	SecretRef string `json:"secretRef"`
	Scope     string `json:"scope"`
	Label     string `json:"label"`
}

// MigrationAssetBundle is a portable, plaintext-secret-free bundle of Botvis assets.
type MigrationAssetBundle struct {
	MemoryLinkArchive
	Format                   string               `json:"format"`
	SchemaVersion            int                  `json:"schemaVersion"`
	ExportedAt               string               `json:"exportedAt"`
	DataDir                  string               `json:"dataDir"`
	Bots                     []BotProfile         `json:"bots"`
	Skills                   []BotSkill           `json:"skills"`
	Memories                 []BotMemoryEntry     `json:"memories"`
	MemoryProposals          []MemoryProposal     `json:"memoryProposals"`
	Schedules                []Schedule           `json:"schedules"`
	RootGroups               []ProjectRootGroup   `json:"rootGroups"`
	Projects                 []ProjectInstance    `json:"projects"`
	SecretRefs               []MigrationSecretRef `json:"secretRefs"`
	ExcludedPlaintextSecrets bool                 `json:"excludedPlaintextSecrets"`
}

// MigrationImportReport summarizes the result of importing a MigrationAssetBundle.
type MigrationImportReport struct {
	ImportedAt         string   `json:"importedAt"`
	BotsImported       int      `json:"botsImported"`
	SkillsImported     int      `json:"skillsImported"`
	MemoriesImported   int      `json:"memoriesImported"`
	SchedulesImported  int      `json:"schedulesImported"`
	RootGroupsImported int      `json:"rootGroupsImported"`
	ProjectsImported   int      `json:"projectsImported"`
	MissingProjects    []string `json:"missingProjects"`
	MissingSecretRefs  []string `json:"missingSecretRefs"`
	Warnings           []string `json:"warnings"`
}

// DomainEvent represents an append-only event persisted with a monotonic globalSeq.
type DomainEvent struct {
	ID            string         `json:"id"`
	GlobalSeq     int64          `json:"globalSeq,omitempty"`
	AggregateType string         `json:"aggregateType"`
	AggregateID   string         `json:"aggregateId"`
	Sequence      int64          `json:"sequence"`
	Type          string         `json:"type"`
	Payload       map[string]any `json:"payload"`
	OccurredAt    string         `json:"occurredAt"`
}

// IdempotencyRecord persists HTTP/RPC idempotency responses keyed by (scope, key).
type IdempotencyRecord struct {
	Scope        string          `json:"scope,omitempty"`
	Key          string          `json:"key"`
	Operation    string          `json:"operation"`
	StatusCode   int             `json:"statusCode"`
	Response     json.RawMessage `json:"response"`
	ResourceType *string         `json:"resourceType"`
	ResourceID   *string         `json:"resourceId"`
	CreatedAt    string          `json:"createdAt"`
	ExpiresAt    *string         `json:"expiresAt"`
}

// ArtifactRecord indexes a file stored in the local artifact directory.
type ArtifactRecord struct {
	ID           string         `json:"id"`
	Kind         string         `json:"kind"`
	MimeType     string         `json:"mimeType"`
	RelativePath string         `json:"relativePath"`
	ByteSize     int64          `json:"byteSize"`
	SHA256       string         `json:"sha256"`
	Metadata     map[string]any `json:"metadata,omitempty"`
	CreatedAt    string         `json:"createdAt"`
}

// ExecutionArtifact stores inline execution diff/test/summary artifacts.
type ExecutionArtifact struct {
	ID        string `json:"id"`
	TaskID    string `json:"taskId"`
	RunID     string `json:"runId"`
	Kind      string `json:"kind"`
	Summary   string `json:"summary"`
	Content   string `json:"content"`
	CreatedAt string `json:"createdAt"`
}

// BackupBundle is a portable, secret-free JSON snapshot of the control plane.
type BackupBundle struct {
	MemoryLinkArchive
	SchemaVersion        int                        `json:"schemaVersion"`
	ExportedAt           string                     `json:"exportedAt"`
	Format               string                     `json:"format"`
	SQLiteBackupPath     *string                    `json:"sqliteBackupPath,omitempty"`
	RootGroups           []ProjectRootGroup         `json:"rootGroups"`
	Candidates           []ProjectCandidate         `json:"candidates"`
	Projects             []ProjectInstance          `json:"projects"`
	ProjectHealth        []ProjectHealthObservation `json:"projectHealth"`
	Bots                 []BotProfile               `json:"bots"`
	Conversations        []Conversation             `json:"conversations"`
	ConversationMessages []ConversationMessage      `json:"conversationMessages"`
	Tasks                []Task                     `json:"tasks"`
	TaskProjectLinks     []TaskProjectLink          `json:"taskProjectLinks"`
	ReadReceipts         []TaskReadReceipt          `json:"readReceipts"`
	Runs                 []Run                      `json:"runs"`
	Handoffs             []HandoffRecord            `json:"handoffs"`
	Schedules            []Schedule                 `json:"schedules"`
	ScheduleOccurrences  []ScheduleOccurrence       `json:"scheduleOccurrences"`
	Approvals            []ApprovalRequest          `json:"approvals"`
	AuditRecords         []AuditRecord              `json:"auditRecords"`
	BotMemories          []BotMemoryEntry           `json:"botMemories"`
	Events               []DomainEvent              `json:"events"`
	Accounts             []AgentAccount             `json:"accounts"`
	QuotaSnapshots       []QuotaSnapshot            `json:"quotaSnapshots"`
	Artifacts            []ArtifactRecord           `json:"artifacts"`
	ExcludedSecrets      []string                   `json:"excludedSecrets"`
}

// RestoreReport summarizes the result of restoring a BackupBundle.
type RestoreReport struct {
	RestoredAt            string   `json:"restoredAt"`
	RestoredRootGroups    int      `json:"restoredRootGroups"`
	RestoredProjects      int      `json:"restoredProjects"`
	MissingProjects       []string `json:"missingProjects"`
	ValidProjects         []string `json:"validProjects"`
	RestoredBots          int      `json:"restoredBots"`
	RestoredTasks         int      `json:"restoredTasks"`
	RestoredSchedules     int      `json:"restoredSchedules"`
	RestoredEvents        int      `json:"restoredEvents"`
	SuspendedHighRiskRuns []string `json:"suspendedHighRiskRuns"`
	Warnings              []string `json:"warnings"`
}

// ProviderInfo describes a discovered or configured AI execution provider.
type ProviderInfo struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Kind          string   `json:"kind,omitempty"`
	Available     bool     `json:"available"`
	Authenticated bool     `json:"authenticated"`
	Installed     bool     `json:"installed"`
	Models        []string `json:"models"`
	Capabilities  []string `json:"capabilities"`
	DefaultModel  string   `json:"defaultModel,omitempty"`
	Source        string   `json:"source,omitempty"`
	Detail        *string  `json:"detail,omitempty"`
}

// DeviceSession tracks an authenticated remote/local client session.
type DeviceSession struct {
	ID                 string   `json:"id"`
	SessionID          string   `json:"sessionId"`
	Subject            string   `json:"subject"`
	Method             string   `json:"method"`
	Scopes             []string `json:"scopes"`
	TokenHash          string   `json:"-"`
	ClientLabel        *string  `json:"clientLabel"`
	DeviceType         string   `json:"deviceType"`
	OS                 *string  `json:"os"`
	Browser            *string  `json:"browser"`
	IPAddress          *string  `json:"ipAddress"`
	UserAgent          *string  `json:"userAgent"`
	ProofKeyThumbprint *string  `json:"proofKeyThumbprint,omitempty"`
	IssuedAt           string   `json:"issuedAt"`
	ExpiresAt          string   `json:"expiresAt"`
	LastConnectedAt    *string  `json:"lastConnectedAt"`
	RevokedAt          *string  `json:"revokedAt,omitempty"`
	Connected          bool     `json:"connected"`
	Current            bool     `json:"current"`
}

// PairingCode represents a one-time pairing credential or approval code.
type PairingCode struct {
	ID                 string   `json:"id"`
	Code               string   `json:"code,omitempty"`
	CodeHash           string   `json:"-"`
	CredentialHint     string   `json:"credentialHint,omitempty"`
	Method             string   `json:"method"`
	Scopes             []string `json:"scopes"`
	Subject            string   `json:"subject"`
	Label              *string  `json:"label,omitempty"`
	ProofKeyThumbprint *string  `json:"proofKeyThumbprint,omitempty"`
	RequiresApproval   bool     `json:"requiresApproval"`
	Approved           bool     `json:"approved"`
	CreatedAt          string   `json:"createdAt"`
	ExpiresAt          string   `json:"expiresAt"`
	ConsumedAt         *string  `json:"consumedAt,omitempty"`
	RevokedAt          *string  `json:"revokedAt,omitempty"`
}

// RelayConfig stores cloud/tailnet relay link configuration (using credentialRef, never raw secrets).
type RelayConfig struct {
	ID                       string `json:"id"`
	RelayURL                 string `json:"relayUrl"`
	Issuer                   string `json:"issuer,omitempty"`
	EnvironmentID            string `json:"environmentId,omitempty"`
	CredentialRef            string `json:"credentialRef"`
	Enabled                  bool   `json:"enabled"`
	PublishAgentActivity     bool   `json:"publishAgentActivity"`
	HoldWebhooksWhileOffline bool   `json:"holdWebhooksWhileOffline"`
	TailscaleServeEnabled    bool   `json:"tailscaleServeEnabled"`
	TailscaleServePort       int    `json:"tailscaleServePort"`
	CreatedAt                string `json:"createdAt,omitempty"`
	UpdatedAt                string `json:"updatedAt"`
}

// RelayStatus reports the live connectivity status of the relay profile.
type RelayStatus struct {
	Linked            bool    `json:"linked"`
	Connected         bool    `json:"connected"`
	Status            string  `json:"status"`
	RelayURL          *string `json:"relayUrl,omitempty"`
	PublicURL         *string `json:"publicUrl,omitempty"`
	LastHeartbeatAt   *string `json:"lastHeartbeatAt,omitempty"`
	LastError         *string `json:"lastError,omitempty"`
	ActiveClientCount int     `json:"activeClientCount"`
}
