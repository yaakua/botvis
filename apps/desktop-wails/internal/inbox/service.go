package inbox

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

// Compile-time check that Service implements domain.InboxService.
var _ domain.InboxService = (*Service)(nil)

const defaultUserID = "local-user"

// Option configures an inbox Service.
type Option func(*Service)

// WithRouter injects the RouterService used by SendConversationMessage.
func WithRouter(r domain.RouterService) Option {
	return func(s *Service) {
		s.router = r
	}
}

// WithExecution injects an optional ExecutionService for auto-starting unambiguous runs.
func WithExecution(e domain.ExecutionService) Option {
	return func(s *Service) {
		s.execution = e
	}
}

// WithGovernance injects an optional GovernanceService for memory auto-recording, context assembly, and conflict checks.
func WithGovernance(g domain.GovernanceService) Option {
	return func(s *Service) {
		s.governance = g
	}
}

// WithAutoStartRuns controls whether SendConversationMessage starts runs automatically when
// an ExecutionService is configured and the RoutePlan is unambiguous (defaults to true).
func WithAutoStartRuns(enabled bool) Option {
	return func(s *Service) {
		s.autoStartRuns = enabled
	}
}

// WithClock overrides the clock used for timestamps (primarily for testing).
func WithClock(now func() time.Time) Option {
	return func(s *Service) {
		if now != nil {
			s.now = now
		}
	}
}

// Service implements domain.InboxService backed by *store.Store.
type Service struct {
	st                    *store.Store
	mu                    sync.RWMutex
	idemMu                sync.Mutex
	router                domain.RouterService
	execution             domain.ExecutionService
	governance            domain.GovernanceService
	autoStartRuns         bool
	now                   func() time.Time
	lastMaintenanceReport *domain.ConversationMaintenanceReport
}

// NewService constructs a new inbox Service.
func NewService(st *store.Store, opts ...Option) *Service {
	s := &Service{
		st:            st,
		autoStartRuns: true,
		now:           func() time.Time { return time.Now().UTC() },
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// SetRouter sets or replaces the RouterService after construction.
func (s *Service) SetRouter(r domain.RouterService) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.router = r
}

// SetExecution sets or replaces the ExecutionService after construction.
func (s *Service) SetExecution(e domain.ExecutionService) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.execution = e
}

// SetGovernance sets or replaces the GovernanceService after construction.
func (s *Service) SetGovernance(g domain.GovernanceService) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.governance = g
}

func (s *Service) getDeps() (domain.RouterService, domain.ExecutionService, domain.GovernanceService, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.router, s.execution, s.governance, s.autoStartRuns
}

func (s *Service) nowISO() string {
	return s.now().UTC().Format(time.RFC3339Nano)
}

func newID(prefix string) string {
	raw := strings.ReplaceAll(uuid.NewString(), "-", "")
	return prefix + "_" + raw[:16]
}

// 9-tier Inbox status priority multiplied by 2 so "idea" sits cleanly between "queued" and "done".
func inboxStatusRank(status string) int {
	switch status {
	case "needs_user":
		return 2
	case "approval":
		return 4
	case "blocked":
		return 6
	case "failed":
		return 8
	case "in_progress":
		return 10
	case "to_verify":
		return 12
	case "queued":
		return 14
	case "idea":
		return 15
	case "done":
		return 16
	case "cancelled":
		return 18
	default:
		return 20
	}
}

func taskPriorityRank(priority string) int {
	switch priority {
	case "urgent":
		return 0
	case "high":
		return 1
	case "normal":
		return 2
	case "low":
		return 3
	default:
		return 4
	}
}

func statusNeedsAction(status string) bool {
	return status == "needs_user" || status == "approval" || status == "blocked" || status == "failed"
}

func isValidTaskStatus(status string) bool {
	switch status {
	case "idea", "queued", "in_progress", "needs_user", "approval", "blocked", "failed", "to_verify", "done", "cancelled":
		return true
	default:
		return false
	}
}

func isValidTaskPriority(priority string) bool {
	switch priority {
	case "low", "normal", "high", "urgent":
		return true
	default:
		return false
	}
}

func isValidScope(scope string) bool {
	switch scope {
	case "bot", "global", "portfolio", "project":
		return true
	default:
		return false
	}
}

var allowedTaskTransitions = map[string]map[string]bool{
	"idea":        {"queued": true, "cancelled": true},
	"queued":      {"in_progress": true, "cancelled": true},
	"in_progress": {"needs_user": true, "approval": true, "to_verify": true, "failed": true, "blocked": true, "cancelled": true},
	"needs_user":  {"queued": true, "cancelled": true},
	"approval":    {"queued": true, "cancelled": true},
	"blocked":     {"queued": true, "cancelled": true},
	"failed":      {"queued": true, "cancelled": true},
	"to_verify":   {"done": true, "queued": true, "failed": true, "cancelled": true},
	"done":        {},
	"cancelled":   {"queued": true},
}

func canTransitionTask(from, to string) bool {
	if from == to {
		return true
	}
	next, ok := allowedTaskTransitions[from]
	return ok && next[to]
}

// ListConversations lists conversations optionally filtered by botId, projectId, archive status, and search query.
func (s *Service) ListConversations(ctx context.Context, filter domain.ConversationFilter) ([]domain.Conversation, error) {
	var clauses []string
	var args []any
	if strings.TrimSpace(filter.BotID) != "" {
		clauses = append(clauses, "bot_id = ?")
		args = append(args, strings.TrimSpace(filter.BotID))
	}
	if strings.TrimSpace(filter.ProjectID) != "" {
		clauses = append(clauses, "project_id = ?")
		args = append(args, strings.TrimSpace(filter.ProjectID))
	}
	if filter.ArchivedOnly {
		clauses = append(clauses, "archived_at IS NOT NULL")
	} else if !filter.IncludeArchived {
		clauses = append(clauses, "archived_at IS NULL")
	}
	if q := strings.TrimSpace(filter.Q); q != "" {
		like := "%" + strings.ToLower(q) + "%"
		clauses = append(clauses, "(LOWER(title) LIKE ? OR LOWER(COALESCE(compacted_summary, '')) LIKE ?)")
		args = append(args, like, like)
	}
	selectCols := "id, bot_id, title, scope, project_id, archived_at, compacted_at, compacted_summary, created_at, updated_at"
	if filter.OmitCompactedSummary {
		selectCols = "id, bot_id, title, scope, project_id, archived_at, compacted_at, NULL AS compacted_summary, created_at, updated_at"
	}
	q := "SELECT " + selectCols + " FROM conversations"
	if len(clauses) > 0 {
		q += " WHERE " + strings.Join(clauses, " AND ")
	}
	q += " ORDER BY updated_at DESC"

	var silentSet map[string]struct{}
	if filter.ExcludeSilent {
		silentSet, _ = s.loadSilentScheduleConversationIDs(ctx)
	}
	if filter.Limit > 0 && len(silentSet) == 0 {
		q += fmt.Sprintf(" LIMIT %d", filter.Limit)
	}

	rows, err := s.st.DB().QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("list conversations: %w", err)
	}
	defer rows.Close()

	out := []domain.Conversation{}
	hasSchedConv := false
	for rows.Next() {
		c, err := scanConversationRow(rows)
		if err != nil {
			return nil, fmt.Errorf("scan conversation: %w", err)
		}
		if filter.ExcludeSilent && len(silentSet) > 0 {
			if _, isSilent := silentSet[c.ID]; isSilent {
				continue
			}
		}
		if strings.HasPrefix(c.ID, "conv_sched_") {
			hasSchedConv = true
		}
		out = append(out, c)
		if filter.Limit > 0 && len(out) >= filter.Limit {
			break
		}
	}
	rowsErr := rows.Err()
	// Close before running any follow-up query: SQLite runs with MaxOpenConns=1,
	// so exiting the loop early via break leaves the only connection pinned.
	_ = rows.Close()
	if rowsErr != nil {
		return nil, rowsErr
	}
	if hasSchedConv && !filter.ExcludeSilent {
		if silentSet == nil {
			silentSet, _ = s.loadSilentScheduleConversationIDs(ctx)
		}
		if len(silentSet) > 0 {
			for i := range out {
				if _, ok := silentSet[out[i].ID]; ok {
					out[i].Silent = true
				}
			}
		}
	}
	return out, nil
}

func (s *Service) loadSilentScheduleConversationIDs(ctx context.Context) (map[string]struct{}, error) {
	silentSet := map[string]struct{}{}
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, root_task_id FROM schedule_occurrences WHERE silent = 1 AND status != 'failed'`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var occID, rootTaskID sql.NullString
		if err := rows.Scan(&occID, &rootTaskID); err != nil {
			return nil, err
		}
		if occID.Valid && strings.TrimSpace(occID.String) != "" {
			silentSet["conv_sched_occ_"+strings.TrimSpace(occID.String)] = struct{}{}
		}
		if rootTaskID.Valid && strings.TrimSpace(rootTaskID.String) != "" {
			silentSet["conv_sched_"+strings.TrimSpace(rootTaskID.String)] = struct{}{}
		}
	}
	return silentSet, rows.Err()
}

// CreateConversation creates or updates a conversation thread.
func (s *Service) CreateConversation(ctx context.Context, input domain.CreateConversationInput) (domain.Conversation, error) {
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return domain.Conversation{}, domain.NewValidationError("conversation title is required")
	}

	scope := strings.TrimSpace(input.Scope)
	if scope == "" {
		if input.ProjectID != nil && strings.TrimSpace(*input.ProjectID) != "" {
			scope = "project"
		} else {
			scope = "bot"
		}
	}
	if !isValidScope(scope) {
		return domain.Conversation{}, domain.NewValidationError("invalid conversation scope %q", scope)
	}

	convID := strings.TrimSpace(input.ID)
	if convID == "" {
		convID = newID("conv")
	}
	nowISO := s.nowISO()
	conv := domain.Conversation{
		ID:        convID,
		BotID:     cleanPtr(input.BotID),
		Title:     title,
		Scope:     scope,
		ProjectID: cleanPtr(input.ProjectID),
		CreatedAt: nowISO,
		UpdatedAt: nowISO,
	}

	var ev domain.DomainEvent
	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(
			ctx,
			`INSERT INTO conversations (id, bot_id, title, scope, project_id, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(id) DO UPDATE SET
			   title = excluded.title,
			   bot_id = excluded.bot_id,
			   scope = excluded.scope,
			   project_id = excluded.project_id,
			   updated_at = excluded.updated_at`,
			conv.ID,
			nullStrPtr(conv.BotID),
			conv.Title,
			conv.Scope,
			nullStrPtr(conv.ProjectID),
			conv.CreatedAt,
			conv.UpdatedAt,
		); err != nil {
			return fmt.Errorf("upsert conversation: %w", err)
		}
		var appendErr error
		ev, appendErr = s.st.Events().AppendTx(ctx, tx, "conversation", conv.ID, "conversation.created", map[string]any{
			"conversation": conv,
		}, s.now())
		return appendErr
	})
	if err != nil {
		return domain.Conversation{}, err
	}
	s.st.Events().Publish(ev)
	return conv, nil
}

var (
	routineMemoryCueRe = regexp.MustCompile(`(?i)^(?:please\s+|请\s*)?(记住|我偏好|以后统一用|默认使用|remember(?:\s+that)?\b|note that\b|always use\b|(?:i|we) prefer\b)\s*[:：,，]?\s*(.*)$`)
	nonStatementCueRe  = regexp.MustCompile(`(?i)^(?:了吗|了没|吗|么|没有|什么|如何|怎么|whether\b|globally\b)`)
	constraintCueRe    = regexp.MustCompile(`(?i)^(?:必须|禁止|不得|绝不|务必|严禁|never\b|must\b|do not\b)`)
	preferenceCueRe    = regexp.MustCompile(`(?i)^(?:我偏好|默认|以后|始终|优先|一律|(?:i|we) prefer\b|always\b|prefer\b)`)
)

func routineMemory(content string) (string, string) {
	if strings.HasSuffix(content, "?") || strings.HasSuffix(content, "？") || strings.ContainsAny(content, "\r\n") || utf8.RuneCountInString(content) > 2000 {
		return "", ""
	}
	match := routineMemoryCueRe.FindStringSubmatch(content)
	if match == nil {
		return "", ""
	}
	body := strings.TrimSpace(match[2])
	if body == "" || nonStatementCueRe.MatchString(body) {
		return "", ""
	}
	if constraintCueRe.MatchString(body) {
		return body, "constraint"
	}
	if preferenceCueRe.MatchString(match[1]) || preferenceCueRe.MatchString(body) {
		return body, "preference"
	}
	return body, "fact"
}

// SendConversationMessage persists a user message, resolves routing via RouterService,
// supports unbound Bot chat without forcing a project picker, creates single or portfolio
// parent+child tasks with DynamicExecutorSpec, runs silent memory auto-recording & conflict
// detection, and optionally starts runs via ExecutionService when the route is unambiguous.
func (s *Service) SendConversationMessage(
	ctx context.Context,
	conversationID string,
	input domain.SendConversationMessageInput,
) (domain.SendMessageResult, error) {
	content := strings.TrimSpace(input.Content)
	if content == "" {
		return domain.SendMessageResult{}, domain.NewValidationError("message content is required")
	}

	conv, err := s.getConversation(ctx, conversationID)
	if err != nil {
		return domain.SendMessageResult{}, err
	}
	if conv == nil {
		return domain.SendMessageResult{}, domain.NewNotFoundError("conversation %q not found", conversationID)
	}

	routerSvc, execSvc, govSvc, autoStart := s.getDeps()

	var currentProjectID *string
	if cleanPtr(input.ProjectID) != nil {
		currentProjectID = cleanPtr(input.ProjectID)
	} else if conv.ProjectID != nil {
		currentProjectID = conv.ProjectID
	}

	var currentBotID *string
	if cleanPtr(input.TargetBotID) != nil {
		currentBotID = cleanPtr(input.TargetBotID)
	} else if conv.BotID != nil && *conv.BotID != "" {
		currentBotID = conv.BotID
	}

	var routePlan domain.RoutePlan
	if routerSvc != nil {
		routePlan, err = routerSvc.PlanRoute(ctx, domain.RouteInput{
			Text:              content,
			CurrentProjectID:  currentProjectID,
			CurrentBotID:      currentBotID,
			ConversationScope: conv.Scope,
		})
		if err != nil {
			return domain.SendMessageResult{}, fmt.Errorf("plan route: %w", err)
		}
	} else {
		routePlan, err = s.fallbackPlanRoute(ctx, content, conv, currentProjectID, currentBotID)
		if err != nil {
			return domain.SendMessageResult{}, err
		}
	}

	// Explicit forceFanout expands all projects managed by the active Bot.
	if input.ForceFanout && routerSvc != nil {
		botIDForFanout := ""
		if routePlan.Bot != nil {
			botIDForFanout = routePlan.Bot.ID
		} else if currentBotID != nil {
			botIDForFanout = *currentBotID
		}
		if botIDForFanout != "" {
			if managed, mErr := routerSvc.ResolveBotProjects(ctx, botIDForFanout); mErr == nil && len(managed.Projects) > 0 {
				reqConfirm := false
				routePlan.Status = "ready"
				routePlan.IntentKind = "portfolio_fanout"
				routePlan.TaskScope = "portfolio"
				routePlan.Project = nil
				routePlan.TargetProjects = managed.Projects
				routePlan.RequiresConfirmation = &reqConfirm
				routePlan.Reasons = append(routePlan.Reasons, fmt.Sprintf("forced portfolio fan-out across %d managed projects", len(managed.Projects)))
			}
		}
	}

	effectiveSpec := mergeExecutorSpecs(routePlan.ExecutorSpec, input.ExecutorSpec)
	if effectiveSpec != nil {
		routePlan.ExecutorSpec = effectiveSpec
	}

	senderID := strings.TrimSpace(input.SenderID)
	if senderID == "" {
		senderID = defaultUserID
	}

	var targetBotID *string
	if routePlan.Bot != nil {
		idCopy := routePlan.Bot.ID
		targetBotID = &idCopy
	} else if cleanPtr(input.TargetBotID) != nil {
		targetBotID = cleanPtr(input.TargetBotID)
	} else if conv.BotID != nil {
		targetBotID = conv.BotID
	}

	assignedBotID := ""
	if targetBotID != nil && *targetBotID != "" {
		assignedBotID = *targetBotID
	}

	// Optional context assembly, silent routine memory recording, and 3-tier conflict check.
	autoRecorded := []domain.BotMemoryEntry{}
	memoryProposals := []domain.MemoryProposal{}
	conflicts := []domain.ContextConflict{}
	var assembledCtx *domain.AssembledBotContext

	if govSvc != nil && assignedBotID != "" {
		var botObj *domain.BotProfile
		if routePlan.Bot != nil {
			botObj = routePlan.Bot
		} else if routerSvc != nil {
			botObj, _ = routerSvc.GetBot(ctx, assignedBotID)
		}
		if text, category := routineMemory(content); botObj != nil && text != "" {
			memScope := "bot"
			var memProjID *string
			if routePlan.Project != nil {
				memScope = "project"
				pid := routePlan.Project.ID
				memProjID = &pid
			} else if currentProjectID != nil {
				memScope = "project"
				memProjID = currentProjectID
			}
			recMem, prop, recErr := govSvc.AutoRecordRoutineMemory(ctx, *botObj, domain.SaveMemoryInput{
				BotID:          botObj.ID,
				Scope:          memScope,
				ProjectID:      memProjID,
				ConversationID: &conversationID,
				Category:       category,
				SourceRef:      "conversation:" + conversationID,
				Content:        text,
				CreatedBy:      "bot_auto",
			})
			if recErr == nil {
				if recMem != nil {
					autoRecorded = append(autoRecorded, *recMem)
				}
				if prop != nil {
					memoryProposals = append(memoryProposals, *prop)
				}
			}
		}

		projForCtx := currentProjectID
		if routePlan.Project != nil {
			pid := routePlan.Project.ID
			projForCtx = &pid
		}
		if assembled, aErr := govSvc.AssembleBotContext(ctx, assignedBotID, domain.AssembleContextInput{
			BotID:          assignedBotID,
			ProjectID:      projForCtx,
			ConversationID: &conversationID,
			UserMessage:    content,
		}); aErr == nil {
			assembledCtx = &assembled
			conflicts = assembled.Conflicts
		}
	}

	title := content
	if len([]rune(title)) > 96 {
		title = string([]rune(title)[:96])
	}

	botName := "Bot"
	if routePlan.Bot != nil && routePlan.Bot.Name != "" {
		botName = routePlan.Bot.Name
	}

	var userMsg domain.ConversationMessage
	var botReply domain.ConversationMessage
	extraReplies := []domain.ConversationMessage{}
	var taskPtr *domain.Task
	childTasks := []domain.Task{}
	var timeline []domain.ConversationMessage
	var pendingEvents []domain.DomainEvent

	isUnboundChat := routePlan.Status == "ready" &&
		(routePlan.IntentKind == "bot_chat" || routePlan.TaskScope == "bot") &&
		routePlan.Project == nil &&
		len(routePlan.TargetProjects) == 0 &&
		!input.ForceFanout

	err = s.st.InTx(ctx, func(tx *sql.Tx) error {
		var addErr error
		userMsg, addErr = s.insertConversationMessageTx(ctx, tx, insertMessageParams{
			ConversationID: conversationID,
			SenderType:     "user",
			SenderID:       senderID,
			TargetBotID:    targetBotID,
			Kind:           "text",
			Content:        content,
			Metadata:       map[string]any{},
		})
		if addErr != nil {
			return addErr
		}

		replySenderID := assignedBotID
		if replySenderID == "" {
			replySenderID = "bot"
		}

		if isUnboundChat {
			replyText := fmt.Sprintf("%s received your message in unbound Bot chat.", botName)
			if len(autoRecorded) > 0 {
				replyText += fmt.Sprintf(" Remembered %d routine note(s).", len(autoRecorded))
			}
			if assembledCtx != nil && len(assembledCtx.AutoOverrideNotes) > 0 {
				replyText += " " + strings.Join(assembledCtx.AutoOverrideNotes, " ")
			}
			replyMeta := map[string]any{
				"routeStatus": routePlan.Status,
				"intentKind":  "bot_chat",
			}
			if len(autoRecorded) > 0 {
				replyMeta["autoRecordedMemoryIds"] = extractMemoryIDs(autoRecorded)
			}
			botReply, addErr = s.insertConversationMessageTx(ctx, tx, insertMessageParams{
				ConversationID: conversationID,
				SenderType:     "bot",
				SenderID:       replySenderID,
				Kind:           "text",
				Content:        replyText,
				Metadata:       replyMeta,
			})
			if addErr != nil {
				return addErr
			}
		} else {
			isPortfolio := routePlan.Status == "ready" &&
				(routePlan.TaskScope == "portfolio" || routePlan.IntentKind == "portfolio_fanout") &&
				(len(routePlan.TargetProjects) >= 2 || (input.ForceFanout && len(routePlan.TargetProjects) >= 1))

			var task domain.Task
			var assignedPtr *string
			if assignedBotID != "" {
				ab := assignedBotID
				assignedPtr = &ab
			}

			if isPortfolio {
				parentMeta := map[string]any{
					"routeStatus": routePlan.Status,
					"targetCount": len(routePlan.TargetProjects),
				}
				if effectiveSpec != nil {
					parentMeta["executorSpec"] = effectiveSpec
				}
				task, addErr = s.insertTaskTx(ctx, tx, createTaskParams{
					Title:                title,
					Description:          content,
					Scope:                "portfolio",
					PrimaryProjectID:     nil,
					SourceConversationID: &conversationID,
					AssignedBotID:        assignedPtr,
					Source:               "chat",
					Status:               "queued",
					Priority:             "normal",
					Metadata:             parentMeta,
				})
				if addErr != nil {
					return addErr
				}
				ev, evErr := s.st.Events().AppendTx(ctx, tx, "task", task.ID, "task.created", map[string]any{"task": task}, s.now())
				if evErr != nil {
					return evErr
				}
				pendingEvents = append(pendingEvents, ev)

				childBotPtr := assignedPtr
				if routePlan.WorkerBot != nil && routePlan.WorkerBot.ID != "" {
					cb := routePlan.WorkerBot.ID
					childBotPtr = &cb
				}
				for idx, proj := range routePlan.TargetProjects {
					projID := proj.ID
					childMeta := map[string]any{}
					if effectiveSpec != nil {
						childMeta["executorSpec"] = effectiveSpec
					}
					child, childErr := s.insertTaskTx(ctx, tx, createTaskParams{
						Title:                fmt.Sprintf("%s (%s)", title, proj.Name),
						Description:          content,
						Scope:                "project",
						PrimaryProjectID:     &projID,
						ParentTaskID:         &task.ID,
						SourceConversationID: &conversationID,
						AssignedBotID:        childBotPtr,
						Source:               "chat",
						Status:               "queued",
						Priority:             "normal",
						Metadata:             childMeta,
					})
					if childErr != nil {
						return childErr
					}
					if err := upsertTaskProjectLinkTx(ctx, tx, domain.TaskProjectLink{
						TaskID:       task.ID,
						ProjectID:    projID,
						Relation:     "child",
						DisplayOrder: idx,
					}); err != nil {
						return err
					}
					evChild, evErr := s.st.Events().AppendTx(ctx, tx, "task", child.ID, "task.created", map[string]any{
						"task":         child,
						"parentTaskId": task.ID,
					}, s.now())
					if evErr != nil {
						return evErr
					}
					pendingEvents = append(pendingEvents, evChild)
					evLink, evErr := s.st.Events().AppendTx(ctx, tx, "task", task.ID, "task.project_linked", map[string]any{
						"taskId":       task.ID,
						"projectId":    projID,
						"relation":     "child",
						"displayOrder": idx,
						"childTaskId":  child.ID,
					}, s.now())
					if evErr != nil {
						return evErr
					}
					pendingEvents = append(pendingEvents, evLink)
					childTasks = append(childTasks, child)
				}
			} else if routePlan.Status == "ready" && routePlan.Project != nil {
				projID := routePlan.Project.ID
				taskMeta := map[string]any{
					"routeStatus": routePlan.Status,
					"reasons":     routePlan.Reasons,
				}
				if effectiveSpec != nil {
					taskMeta["executorSpec"] = effectiveSpec
				}
				task, addErr = s.insertTaskTx(ctx, tx, createTaskParams{
					Title:                title,
					Description:          content,
					Scope:                "project",
					PrimaryProjectID:     &projID,
					SourceConversationID: &conversationID,
					AssignedBotID:        assignedPtr,
					Source:               "chat",
					Status:               "queued",
					Priority:             "normal",
					Metadata:             taskMeta,
				})
				if addErr != nil {
					return addErr
				}
				ev, evErr := s.st.Events().AppendTx(ctx, tx, "task", task.ID, "task.created", map[string]any{"task": task}, s.now())
				if evErr != nil {
					return evErr
				}
				pendingEvents = append(pendingEvents, ev)
			} else {
				candIDs := make([]string, 0, len(routePlan.Candidates))
				for _, c := range routePlan.Candidates {
					candIDs = append(candIDs, c.Project.ID)
				}
				taskScope := routePlan.TaskScope
				if taskScope == "" {
					taskScope = conv.Scope
				}
				if taskScope == "" {
					taskScope = "bot"
				}
				needsTrue := true
				task, addErr = s.insertTaskTx(ctx, tx, createTaskParams{
					Title:                title,
					Description:          content,
					Scope:                taskScope,
					PrimaryProjectID:     nil,
					SourceConversationID: &conversationID,
					AssignedBotID:        assignedPtr,
					Source:               "chat",
					Status:               "needs_user",
					NeedsAction:          &needsTrue,
					Priority:             "normal",
					Metadata: map[string]any{
						"routeStatus":         routePlan.Status,
						"candidateProjectIds": candIDs,
					},
				})
				if addErr != nil {
					return addErr
				}
				ev, evErr := s.st.Events().AppendTx(ctx, tx, "task", task.ID, "task.created", map[string]any{"task": task}, s.now())
				if evErr != nil {
					return evErr
				}
				pendingEvents = append(pendingEvents, ev)
			}
			taskCopy := task
			taskPtr = &taskCopy

			var replySummary string
			replyKind := "route_confirmation"
			replyMeta := map[string]any{
				"routeStatus": routePlan.Status,
				"taskId":      task.ID,
			}
			childIDs := make([]string, 0, len(childTasks))
			for _, c := range childTasks {
				childIDs = append(childIDs, c.ID)
			}
			replyMeta["childTaskIds"] = childIDs
			if effectiveSpec != nil {
				replyMeta["executorSpec"] = effectiveSpec
			}

			if routePlan.Status == "ready" {
				replyKind = "task_card"
				if len(childTasks) > 0 {
					replySummary = fmt.Sprintf("Routed portfolio request to %s across %d projects.", botName, len(childTasks))
				} else {
					projName := "workspace"
					if routePlan.Project != nil && routePlan.Project.Name != "" {
						projName = routePlan.Project.Name
						replyMeta["projectId"] = routePlan.Project.ID
					}
					replySummary = fmt.Sprintf("Routed to %s for project %s.", botName, projName)
				}
			} else {
				candNames := make([]string, 0, len(routePlan.Candidates))
				for _, c := range routePlan.Candidates {
					candNames = append(candNames, c.Project.Name)
				}
				candStr := "no candidates"
				if len(candNames) > 0 {
					candStr = strings.Join(candNames, ", ")
				}
				replySummary = fmt.Sprintf("Please confirm the target project (%s).", candStr)
				replyMeta["candidates"] = routePlan.Candidates
			}

			botReply, addErr = s.insertConversationMessageTx(ctx, tx, insertMessageParams{
				ConversationID: conversationID,
				SenderType:     "bot",
				SenderID:       replySenderID,
				TaskID:         &task.ID,
				Kind:           replyKind,
				Content:        replySummary,
				Metadata:       replyMeta,
			})
			if addErr != nil {
				return addErr
			}
		}

		// Emit inline memory_proposal and conflict_resolution cards when triggered.
		var linkedTaskID *string
		if taskPtr != nil {
			tid := taskPtr.ID
			linkedTaskID = &tid
		}
		for _, prop := range memoryProposals {
			pm, pmErr := s.insertConversationMessageTx(ctx, tx, insertMessageParams{
				ConversationID: conversationID,
				SenderType:     "bot",
				SenderID:       replySenderID,
				TaskID:         linkedTaskID,
				Kind:           "memory_proposal",
				Content:        prop.Reason,
				Metadata:       map[string]any{"proposal": prop},
			})
			if pmErr == nil {
				extraReplies = append(extraReplies, pm)
			}
		}
		for _, conf := range conflicts {
			if conf.Status != "pending" {
				continue
			}
			cm, cmErr := s.insertConversationMessageTx(ctx, tx, insertMessageParams{
				ConversationID: conversationID,
				SenderType:     "bot",
				SenderID:       replySenderID,
				TaskID:         linkedTaskID,
				Kind:           "conflict_resolution",
				Content:        conf.Summary,
				Metadata:       map[string]any{"conflict": conf},
			})
			if cmErr == nil {
				extraReplies = append(extraReplies, cm)
			}
		}

		evPayload := map[string]any{
			"conversationId": conversationID,
			"messageId":      userMsg.ID,
			"routeStatus":    routePlan.Status,
			"intentKind":     routePlan.IntentKind,
		}
		if taskPtr != nil {
			evPayload["taskId"] = taskPtr.ID
		}
		evConv, evErr := s.st.Events().AppendTx(ctx, tx, "conversation", conversationID, "conversation.message_created", evPayload, s.now())
		if evErr != nil {
			return evErr
		}
		pendingEvents = append(pendingEvents, evConv)
		return nil
	})
	if err != nil {
		return domain.SendMessageResult{}, err
	}

	for _, ev := range pendingEvents {
		s.st.Events().Publish(ev)
	}

	// Optionally start runs via ExecutionService when route is unambiguous (and not blocked by high-risk conflict).
	var startedRun *domain.Run
	blockedByConflict := assembledCtx != nil && assembledCtx.BlockedByHighRiskConflict
	needsConfirm := routePlan.RequiresConfirmation != nil && *routePlan.RequiresConfirmation
	if execSvc != nil && autoStart && taskPtr != nil && routePlan.Status == "ready" && !needsConfirm && !blockedByConflict {
		startedRun = s.maybeStartRoutedRuns(ctx, execSvc, conversationID, content, routePlan, effectiveSpec, taskPtr, childTasks, &botReply)
	}

	timeline, err = s.listConversationMessages(ctx, conversationID, 500)
	if err != nil {
		return domain.SendMessageResult{}, err
	}

	allReplies := append([]domain.ConversationMessage{botReply}, extraReplies...)
	replyCopy := botReply

	return domain.SendMessageResult{
		Message:              userMsg,
		Reply:                &replyCopy,
		Replies:              allReplies,
		RoutePlan:            routePlan,
		Task:                 taskPtr,
		ChildTasks:           childTasks,
		Run:                  startedRun,
		AutoRecordedMemories: autoRecorded,
		MemoryProposals:      memoryProposals,
		Conflicts:            conflicts,
		Timeline:             timeline,
	}, nil
}

func (s *Service) maybeStartRoutedRuns(
	ctx context.Context,
	execSvc domain.ExecutionService,
	conversationID string,
	content string,
	routePlan domain.RoutePlan,
	execSpec *domain.DynamicExecutorSpec,
	parentTask *domain.Task,
	childTasks []domain.Task,
	botReply *domain.ConversationMessage,
) *domain.Run {
	provider := ""
	model := ""
	if routePlan.Bot != nil {
		provider = routePlan.Bot.DefaultProvider
		if provider == "" {
			provider = routePlan.Bot.Provider
		}
		model = routePlan.Bot.DefaultModel
		if model == "" {
			model = routePlan.Bot.Model
		}
	}
	if execSpec != nil {
		if execSpec.Provider != "" {
			provider = execSpec.Provider
		}
		if execSpec.Model != "" {
			model = execSpec.Model
		}
	}

	var firstRun *domain.Run
	if len(childTasks) > 0 {
		workerProvider := provider
		workerModel := model
		if routePlan.WorkerBot != nil {
			if routePlan.WorkerBot.Provider != "" {
				workerProvider = routePlan.WorkerBot.Provider
			}
			if routePlan.WorkerBot.Model != "" {
				workerModel = routePlan.WorkerBot.Model
			}
		}
		projByID := make(map[string]domain.ProjectInstance, len(routePlan.TargetProjects))
		for _, p := range routePlan.TargetProjects {
			projByID[p.ID] = p
		}
		for i := range childTasks {
			ct := &childTasks[i]
			var wsPath *string
			if ct.PrimaryProjectID != nil {
				if p, ok := projByID[*ct.PrimaryProjectID]; ok && p.RealPath != "" {
					rp := p.RealPath
					wsPath = &rp
				}
			}
			res, err := execSvc.StartRun(ctx, domain.StartRunInput{
				TaskID:         ct.ID,
				ConversationID: &conversationID,
				ProjectID:      ct.PrimaryProjectID,
				WorkspacePath:  wsPath,
				Provider:       workerProvider,
				Model:          workerModel,
				Goal:           content,
				ExecutorSpec:   execSpec,
			})
			if err == nil {
				if refreshed, getErr := s.getTask(ctx, ct.ID); getErr == nil && refreshed != nil {
					*ct = *refreshed
				}
				if i == 0 {
					rCopy := res.Run
					firstRun = &rCopy
					runID := res.Run.ID
					botReply.RunID = &runID
					_ = s.updateMessageRunID(ctx, botReply.ID, runID)
				}
			}
		}
		if refreshed, getErr := s.getTask(ctx, parentTask.ID); getErr == nil && refreshed != nil {
			*parentTask = *refreshed
		}
		return firstRun
	}

	if routePlan.Project != nil {
		projID := routePlan.Project.ID
		var wsPath *string
		if routePlan.Project.RealPath != "" {
			rp := routePlan.Project.RealPath
			wsPath = &rp
		}
		res, err := execSvc.StartRun(ctx, domain.StartRunInput{
			TaskID:         parentTask.ID,
			ConversationID: &conversationID,
			ProjectID:      &projID,
			WorkspacePath:  wsPath,
			Provider:       provider,
			Model:          model,
			Goal:           content,
			ExecutorSpec:   execSpec,
		})
		if err == nil {
			rCopy := res.Run
			firstRun = &rCopy
			runID := res.Run.ID
			botReply.RunID = &runID
			_ = s.updateMessageRunID(ctx, botReply.ID, runID)
			if refreshed, getErr := s.getTask(ctx, parentTask.ID); getErr == nil && refreshed != nil {
				*parentTask = *refreshed
			}
		}
	}
	return firstRun
}

func mergeExecutorSpecs(base, override *domain.DynamicExecutorSpec) *domain.DynamicExecutorSpec {
	if base == nil && override == nil {
		return nil
	}
	merged := domain.DynamicExecutorSpec{}
	if base != nil {
		merged = *base
	}
	if override != nil {
		if override.RoleHint != "" {
			merged.RoleHint = override.RoleHint
		}
		if override.InstructionsOverride != "" {
			merged.InstructionsOverride = override.InstructionsOverride
		}
		if override.Provider != "" {
			merged.Provider = override.Provider
		}
		if override.Model != "" {
			merged.Model = override.Model
		}
		if override.PermissionMode != "" {
			merged.PermissionMode = override.PermissionMode
		}
		if len(override.SkillIDs) > 0 {
			merged.SkillIDs = append([]string{}, override.SkillIDs...)
		}
	}
	return &merged
}

func extractMemoryIDs(mems []domain.BotMemoryEntry) []string {
	ids := make([]string, 0, len(mems))
	for _, m := range mems {
		ids = append(ids, m.ID)
	}
	return ids
}

func (s *Service) updateMessageRunID(ctx context.Context, msgID, runID string) error {
	_, err := s.st.DB().ExecContext(ctx, "UPDATE conversation_messages SET run_id = ? WHERE id = ?", runID, msgID)
	return err
}

func (s *Service) fallbackPlanRoute(
	ctx context.Context,
	content string,
	conv *domain.Conversation,
	currentProjectID *string,
	currentBotID *string,
) (domain.RoutePlan, error) {
	plan := domain.RoutePlan{
		Status:     "needs_confirmation",
		TaskScope:  conv.Scope,
		WorkerRole: "worker",
		Candidates: []domain.RouteCandidate{},
		Reasons:    []string{},
	}
	if plan.TaskScope == "" {
		plan.TaskScope = "global"
	}
	if currentBotID != nil && *currentBotID != "" {
		bot, err := s.getBot(ctx, *currentBotID)
		if err == nil && bot != nil {
			plan.Bot = bot
		}
	}
	if currentProjectID != nil && *currentProjectID != "" {
		proj, err := s.getProject(ctx, *currentProjectID)
		if err != nil {
			return plan, err
		}
		if proj != nil {
			plan.Status = "ready"
			plan.Project = proj
			plan.TaskScope = "project"
			plan.Reasons = append(plan.Reasons, "conversation project context")
			return plan, nil
		}
	}
	// Populate top-5 active projects as candidates if unambiguous target is missing.
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, root_group_id, host_id, stable_key, name, real_path, workspace_root, status
		 FROM projects WHERE status = 'active' ORDER BY name ASC LIMIT 5`,
	)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var p domain.ProjectInstance
			if scanErr := rows.Scan(&p.ID, &p.RootGroupID, &p.HostID, &p.StableKey, &p.Name, &p.RealPath, &p.WorkspaceRoot, &p.Status); scanErr == nil {
				p.DerivedTags = []string{}
				p.UserTags = []string{}
				p.Aliases = []string{}
				plan.Candidates = append(plan.Candidates, domain.RouteCandidate{
					Project:    p,
					Score:      0.3,
					Confidence: 0.3,
					Reasons:    []string{"active workspace project"},
				})
			}
		}
	}
	_ = content
	return plan, nil
}

// GetConversationTimeline retrieves a conversation, its ordered messages, and matching run events.
func (s *Service) GetConversationTimeline(ctx context.Context, conversationID string) (domain.ConversationTimeline, error) {
	conv, err := s.getConversation(ctx, conversationID)
	if err != nil {
		return domain.ConversationTimeline{}, err
	}
	if conv == nil {
		return domain.ConversationTimeline{}, domain.NewNotFoundError("conversation %q not found", conversationID)
	}

	messages, err := s.listConversationMessages(ctx, conversationID, 500)
	if err != nil {
		return domain.ConversationTimeline{}, err
	}
	runEvents, err := s.listRunEvents(ctx, "conversation_id = ?", conversationID)
	if err != nil {
		return domain.ConversationTimeline{}, err
	}

	return domain.ConversationTimeline{
		Conversation: *conv,
		Timeline:     messages,
		Messages:     messages,
		RunEvents:    runEvents,
	}, nil
}

// ListTasks queries tasks and returns them enriched and sorted across the 9 Inbox priority tiers.
func (s *Service) ListTasks(ctx context.Context, filter domain.InboxFilter) ([]domain.InboxTask, error) {
	return s.ListInbox(ctx, filter)
}

// ListInbox lists tasks filtered, enriched with read receipts / counts, and sorted across the
// exact 9-tier Inbox priority model:
// needs_user -> approval -> blocked -> failed -> in_progress -> to_verify -> queued -> done -> cancelled.
func (s *Service) ListInbox(ctx context.Context, filter domain.InboxFilter) ([]domain.InboxTask, error) {
	userID := strings.TrimSpace(filter.UserID)
	if userID == "" {
		userID = defaultUserID
	}

	var clauses []string
	var args []any

	if !filter.IncludeArchived {
		clauses = append(clauses, "t.archived_at IS NULL")
	}
	if strings.TrimSpace(filter.Status) != "" {
		parts := strings.Split(filter.Status, ",")
		var statuses []string
		for _, p := range parts {
			if st := strings.TrimSpace(p); st != "" {
				statuses = append(statuses, st)
			}
		}
		if len(statuses) == 1 {
			clauses = append(clauses, "t.status = ?")
			args = append(args, statuses[0])
		} else if len(statuses) > 1 {
			placeholders := strings.Repeat("?,", len(statuses))
			placeholders = placeholders[:len(placeholders)-1]
			clauses = append(clauses, "t.status IN ("+placeholders+")")
			for _, st := range statuses {
				args = append(args, st)
			}
		}
	}
	if strings.TrimSpace(filter.ProjectID) != "" {
		pid := strings.TrimSpace(filter.ProjectID)
		clauses = append(clauses, "(t.primary_project_id = ? OR EXISTS (SELECT 1 FROM task_project_links l WHERE l.task_id = t.id AND l.project_id = ?))")
		args = append(args, pid, pid)
	}
	if strings.TrimSpace(filter.BotID) != "" {
		clauses = append(clauses, "t.assigned_bot_id = ?")
		args = append(args, strings.TrimSpace(filter.BotID))
	}
	if strings.TrimSpace(filter.ScheduleID) != "" {
		clauses = append(clauses, "t.schedule_id = ?")
		args = append(args, strings.TrimSpace(filter.ScheduleID))
	}
	if filter.NeedsActionOnly || strings.EqualFold(strings.TrimSpace(filter.Filter), "needs_action") {
		clauses = append(clauses, "t.needs_action = 1")
	}
	if strings.TrimSpace(filter.Q) != "" {
		like := "%" + strings.ToLower(strings.TrimSpace(filter.Q)) + "%"
		clauses = append(clauses, "(LOWER(t.title) LIKE ? OR LOWER(t.description) LIKE ?)")
		args = append(args, like, like)
	}

	query := `SELECT t.id, t.title, t.description, t.scope, t.primary_project_id, t.parent_task_id,
		t.source_conversation_id, t.schedule_id, t.occurrence_id, t.assigned_bot_id,
		t.source, t.status, t.needs_action, t.priority, t.archived_at, t.metadata,
		t.created_at, t.updated_at, t.completed_at
		FROM tasks t`
	if len(clauses) > 0 {
		query += " WHERE " + strings.Join(clauses, " AND ")
	}

	rows, err := s.st.DB().QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list tasks: %w", err)
	}
	defer rows.Close()

	tasks := []domain.Task{}
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		tasks = append(tasks, t)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// Sort across the 9-tier Inbox status priority, then needsAction, priority, updatedAt DESC.
	sort.SliceStable(tasks, func(i, j int) bool {
		ri, rj := inboxStatusRank(tasks[i].Status), inboxStatusRank(tasks[j].Status)
		if ri != rj {
			return ri < rj
		}
		if tasks[i].NeedsAction != tasks[j].NeedsAction {
			return tasks[i].NeedsAction
		}
		pi, pj := taskPriorityRank(tasks[i].Priority), taskPriorityRank(tasks[j].Priority)
		if pi != pj {
			return pi < pj
		}
		if tasks[i].UpdatedAt != tasks[j].UpdatedAt {
			return tasks[i].UpdatedAt > tasks[j].UpdatedAt
		}
		return tasks[i].ID < tasks[j].ID
	})

	receipts, err := s.loadReadReceiptsMap(ctx, userID)
	if err != nil {
		return nil, err
	}
	linksMap, err := s.loadTaskProjectLinksMap(ctx)
	if err != nil {
		return nil, err
	}
	childCounts, err := s.loadCountMap(ctx, "SELECT parent_task_id, COUNT(*) FROM tasks WHERE parent_task_id IS NOT NULL GROUP BY parent_task_id")
	if err != nil {
		return nil, err
	}
	activeRuns, err := s.loadCountMap(ctx, "SELECT task_id, COUNT(*) FROM runs WHERE status IN ('queued','running','checkpointing','handoff') GROUP BY task_id")
	if err != nil {
		return nil, err
	}
	pendingApprovals, err := s.loadCountMap(ctx, "SELECT task_id, COUNT(*) FROM approvals WHERE status = 'pending' GROUP BY task_id")
	if err != nil {
		return nil, err
	}

	unreadOnly := filter.UnreadOnly || strings.EqualFold(strings.TrimSpace(filter.Filter), "unread")
	enriched := make([]domain.InboxTask, 0, len(tasks))
	for _, t := range tasks {
		var readAtPtr *string
		if ra, ok := receipts[t.ID]; ok {
			raCopy := ra
			readAtPtr = &raCopy
		}
		isRead := readAtPtr != nil
		if unreadOnly && isRead {
			continue
		}
		linked := linksMap[t.ID]
		if len(linked) == 0 {
			if t.PrimaryProjectID != nil && *t.PrimaryProjectID != "" {
				linked = []string{*t.PrimaryProjectID}
			} else {
				linked = []string{}
			}
		}
		enriched = append(enriched, domain.InboxTask{
			Task:                 t,
			IsRead:               isRead,
			ReadAt:               readAtPtr,
			LinkedProjectIds:     linked,
			ChildCount:           childCounts[t.ID],
			ActiveRunCount:       activeRuns[t.ID],
			PendingApprovalCount: pendingApprovals[t.ID],
		})
	}

	offset := filter.Offset
	if offset < 0 {
		offset = 0
	}
	limit := filter.Limit
	if limit <= 0 {
		limit = 200
	}
	if offset >= len(enriched) {
		return []domain.InboxTask{}, nil
	}
	end := offset + limit
	if end > len(enriched) {
		end = len(enriched)
	}
	return enriched[offset:end], nil
}

// CreateTask creates a new task, optionally starting an execution run if input.StartRun is true.
func (s *Service) CreateTask(ctx context.Context, input domain.CreateTaskInput) (domain.CreateTaskResult, error) {
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return domain.CreateTaskResult{}, domain.NewValidationError("task title is required")
	}

	status := strings.TrimSpace(input.Status)
	if status == "" {
		status = "queued"
	}
	if !isValidTaskStatus(status) {
		return domain.CreateTaskResult{}, domain.NewValidationError("invalid task status %q", status)
	}

	priority := strings.TrimSpace(input.Priority)
	if priority == "" {
		priority = "normal"
	}
	if !isValidTaskPriority(priority) {
		return domain.CreateTaskResult{}, domain.NewValidationError("invalid task priority %q", priority)
	}

	primaryProjID := cleanPtr(input.PrimaryProjectID)
	scope := strings.TrimSpace(input.Scope)
	if scope == "" {
		if primaryProjID != nil {
			scope = "project"
		} else {
			scope = "global"
		}
	}
	if !isValidScope(scope) {
		return domain.CreateTaskResult{}, domain.NewValidationError("invalid task scope %q", scope)
	}

	var task domain.Task
	var ev domain.DomainEvent
	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		var createErr error
		task, createErr = s.insertTaskTx(ctx, tx, createTaskParams{
			ID:               strings.TrimSpace(input.ID),
			Title:            title,
			Description:      strings.TrimSpace(input.Description),
			Scope:            scope,
			PrimaryProjectID: primaryProjID,
			AssignedBotID:    cleanPtr(input.AssignedBotID),
			Source:           "manual",
			Status:           status,
			Priority:         priority,
			Metadata:         input.Metadata,
		})
		if createErr != nil {
			return createErr
		}
		ev, createErr = s.st.Events().AppendTx(ctx, tx, "task", task.ID, "task.created", map[string]any{"task": task}, s.now())
		return createErr
	})
	if err != nil {
		return domain.CreateTaskResult{}, err
	}
	s.st.Events().Publish(ev)

	var startedRun *domain.Run
	if input.StartRun {
		_, execSvc, _, _ := s.getDeps()
		if execSvc == nil {
			return domain.CreateTaskResult{}, domain.NewValidationError("execution service is not configured to start run")
		}
		var wsPath *string
		if task.PrimaryProjectID != nil {
			if proj, pErr := s.getProject(ctx, *task.PrimaryProjectID); pErr == nil && proj != nil && proj.RealPath != "" {
				rp := proj.RealPath
				wsPath = &rp
			}
		}
		res, runErr := execSvc.StartRun(ctx, domain.StartRunInput{
			TaskID:        task.ID,
			ProjectID:     task.PrimaryProjectID,
			WorkspacePath: wsPath,
			Provider:      input.Provider,
			Model:         input.Model,
			Goal:          task.Title,
		})
		if runErr != nil {
			return domain.CreateTaskResult{}, runErr
		}
		runCopy := res.Run
		startedRun = &runCopy
	}

	enriched, err := s.getEnrichedTask(ctx, task.ID, defaultUserID)
	if err != nil {
		return domain.CreateTaskResult{}, err
	}
	return domain.CreateTaskResult{
		Task: enriched,
		Run:  startedRun,
	}, nil
}

// CreateChildTask creates a child task linked to parentTaskID and links its project on the parent.
func (s *Service) CreateChildTask(
	ctx context.Context,
	parentTaskID string,
	input domain.CreateChildTaskInput,
) (domain.InboxTask, error) {
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return domain.InboxTask{}, domain.NewValidationError("child task title is required")
	}
	priority := strings.TrimSpace(input.Priority)
	if priority == "" {
		priority = "normal"
	}
	if !isValidTaskPriority(priority) {
		return domain.InboxTask{}, domain.NewValidationError("invalid task priority %q", priority)
	}

	var child domain.Task
	var pendingEvents []domain.DomainEvent

	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		parent, err := getTaskTx(ctx, tx, parentTaskID)
		if err != nil {
			return err
		}
		if parent == nil {
			return domain.NewNotFoundError("parent task %q not found", parentTaskID)
		}

		primaryProjID := cleanPtr(input.PrimaryProjectID)
		scope := parent.Scope
		if primaryProjID != nil {
			scope = "project"
		}
		assignedBotID := cleanPtr(input.AssignedBotID)
		if assignedBotID == nil {
			assignedBotID = parent.AssignedBotID
		}

		child, err = s.insertTaskTx(ctx, tx, createTaskParams{
			Title:                title,
			Description:          strings.TrimSpace(input.Description),
			Scope:                scope,
			PrimaryProjectID:     primaryProjID,
			ParentTaskID:         &parentTaskID,
			SourceConversationID: parent.SourceConversationID,
			ScheduleID:           parent.ScheduleID,
			OccurrenceID:         parent.OccurrenceID,
			AssignedBotID:        assignedBotID,
			Source:               parent.Source,
			Status:               "queued",
			Priority:             priority,
		})
		if err != nil {
			return err
		}
		evCreated, err := s.st.Events().AppendTx(ctx, tx, "task", child.ID, "task.created", map[string]any{
			"task":         child,
			"parentTaskId": parentTaskID,
		}, s.now())
		if err != nil {
			return err
		}
		pendingEvents = append(pendingEvents, evCreated)

		if child.PrimaryProjectID != nil {
			var linkCount int
			if err := tx.QueryRowContext(
				ctx,
				"SELECT COUNT(*) FROM task_project_links WHERE task_id = ?",
				parentTaskID,
			).Scan(&linkCount); err != nil {
				return fmt.Errorf("count parent project links: %w", err)
			}
			if err := upsertTaskProjectLinkTx(ctx, tx, domain.TaskProjectLink{
				TaskID:       parentTaskID,
				ProjectID:    *child.PrimaryProjectID,
				Relation:     "child",
				DisplayOrder: linkCount,
			}); err != nil {
				return err
			}
			evLinked, err := s.st.Events().AppendTx(ctx, tx, "task", parentTaskID, "task.project_linked", map[string]any{
				"taskId":       parentTaskID,
				"projectId":    *child.PrimaryProjectID,
				"relation":     "child",
				"displayOrder": linkCount,
				"childTaskId":  child.ID,
			}, s.now())
			if err != nil {
				return err
			}
			pendingEvents = append(pendingEvents, evLinked)
		}
		return nil
	})
	if err != nil {
		return domain.InboxTask{}, err
	}
	for _, ev := range pendingEvents {
		s.st.Events().Publish(ev)
	}

	return s.getEnrichedTask(ctx, child.ID, defaultUserID)
}

// MarkTasksRead records independent read receipts without modifying task status, needsAction,
// approvals, or blocked state.
func (s *Service) MarkTasksRead(ctx context.Context, taskIDs []string, userID string) ([]domain.TaskReadReceipt, error) {
	uid := strings.TrimSpace(userID)
	if uid == "" {
		uid = defaultUserID
	}
	nowTS := s.now()
	nowISO := nowTS.UTC().Format(time.RFC3339Nano)

	receipts := make([]domain.TaskReadReceipt, 0, len(taskIDs))
	var pendingEvents []domain.DomainEvent

	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		seen := make(map[string]struct{}, len(taskIDs))
		for _, rawID := range taskIDs {
			taskID := strings.TrimSpace(rawID)
			if taskID == "" {
				continue
			}
			if _, ok := seen[taskID]; ok {
				continue
			}
			seen[taskID] = struct{}{}

			var existingID string
			err := tx.QueryRowContext(ctx, "SELECT id FROM tasks WHERE id = ?", taskID).Scan(&existingID)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return fmt.Errorf("check task %q existence: %w", taskID, err)
			}

			if _, err := tx.ExecContext(
				ctx,
				`INSERT INTO read_receipts (task_id, user_id, read_at)
				 VALUES (?, ?, ?)
				 ON CONFLICT(task_id, user_id) DO UPDATE SET read_at = excluded.read_at`,
				taskID, uid, nowISO,
			); err != nil {
				return fmt.Errorf("upsert read receipt: %w", err)
			}

			ev, err := s.st.Events().AppendTx(ctx, tx, "task", taskID, "task.read_receipt_recorded", map[string]any{
				"taskId": taskID,
				"userId": uid,
				"readAt": nowISO,
			}, nowTS)
			if err != nil {
				return err
			}
			pendingEvents = append(pendingEvents, ev)
			receipts = append(receipts, domain.TaskReadReceipt{
				TaskID: taskID,
				UserID: uid,
				ReadAt: nowISO,
			})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for _, ev := range pendingEvents {
		s.st.Events().Publish(ev)
	}
	return receipts, nil
}

// BatchTaskAction executes guarded, idempotent batch actions (mark_read, archive, cancel, retry, delete).
func (s *Service) BatchTaskAction(ctx context.Context, input domain.BatchTaskActionInput) (domain.BatchTaskResult, error) {
	action := strings.TrimSpace(input.Action)
	switch action {
	case "mark_read", "dismiss_attention", "archive", "cancel", "retry", "delete":
	default:
		return domain.BatchTaskResult{}, domain.NewValidationError("invalid batch action %q", input.Action)
	}

	userID := strings.TrimSpace(input.UserID)
	if userID == "" {
		userID = defaultUserID
	}

	var idemKey string
	if input.IdempotencyKey != nil {
		idemKey = strings.TrimSpace(*input.IdempotencyKey)
	}

	if idemKey != "" {
		s.idemMu.Lock()
		defer s.idemMu.Unlock()

		outcome, err := s.st.Idempotency().Do(
			ctx,
			"inbox.batch",
			idemKey,
			"batch_task_"+action,
			0,
			func(execCtx context.Context) (int, any, string, string, error) {
				res, execErr := s.executeBatchTaskAction(execCtx, action, userID, input)
				if execErr != nil {
					return 0, nil, "", "", execErr
				}
				return 200, res, "batch_task", "", nil
			},
		)
		if err != nil {
			return domain.BatchTaskResult{}, err
		}
		var result domain.BatchTaskResult
		if err := json.Unmarshal(outcome.Response, &result); err != nil {
			return domain.BatchTaskResult{}, fmt.Errorf("decode batch idempotency response: %w", err)
		}
		return result, nil
	}

	return s.executeBatchTaskAction(ctx, action, userID, input)
}

func (s *Service) executeBatchTaskAction(
	ctx context.Context,
	action string,
	userID string,
	input domain.BatchTaskActionInput,
) (domain.BatchTaskResult, error) {
	nowTS := s.now()
	nowISO := nowTS.UTC().Format(time.RFC3339Nano)

	items := make([]domain.BatchTaskItemResult, 0, len(input.TaskIDs))
	var pendingEvents []domain.DomainEvent

	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		seen := make(map[string]struct{}, len(input.TaskIDs))
		for _, rawID := range input.TaskIDs {
			taskID := strings.TrimSpace(rawID)
			if taskID == "" {
				continue
			}
			if _, ok := seen[taskID]; ok {
				continue
			}
			seen[taskID] = struct{}{}

			task, err := getTaskTx(ctx, tx, taskID)
			if err != nil {
				return err
			}
			if task == nil {
				items = append(items, domain.BatchTaskItemResult{
					TaskID: taskID,
					Status: "not_found",
					Reason: "Task not found",
				})
				continue
			}

			taskStatus := task.Status
			if action == "mark_read" {
				if _, err := tx.ExecContext(
					ctx,
					`INSERT INTO read_receipts (task_id, user_id, read_at)
					 VALUES (?, ?, ?)
					 ON CONFLICT(task_id, user_id) DO UPDATE SET read_at = excluded.read_at`,
					taskID, userID, nowISO,
				); err != nil {
					return fmt.Errorf("upsert read receipt: %w", err)
				}
				ev, err := s.st.Events().AppendTx(ctx, tx, "task", taskID, "task.read_receipt_recorded", map[string]any{
					"taskId": taskID,
					"userId": userID,
					"readAt": nowISO,
				}, nowTS)
				if err != nil {
					return err
				}
				pendingEvents = append(pendingEvents, ev)
				items = append(items, domain.BatchTaskItemResult{
					TaskID:     taskID,
					Status:     "succeeded",
					TaskStatus: &taskStatus,
				})
				continue
			}

			hasActiveRun, hasActiveLease, err := hasActiveRunOrLeaseTx(ctx, tx, taskID, nowISO)
			if err != nil {
				return err
			}
			hasPendingApproval, err := hasPendingApprovalTx(ctx, tx, taskID)
			if err != nil {
				return err
			}

			switch action {
			case "dismiss_attention":
				if task.Status == "approval" || hasPendingApproval {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "invalid_state",
						Reason:     "Task has pending approval; approve or reject it instead",
						TaskStatus: &taskStatus,
					})
				} else if task.Status == "blocked" {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "invalid_state",
						Reason:     "Cannot dismiss blocked task without resolving blocker",
						TaskStatus: &taskStatus,
					})
				} else if !task.NeedsAction {
					if _, err := tx.ExecContext(
						ctx,
						`INSERT INTO read_receipts (task_id, user_id, read_at)
						 VALUES (?, ?, ?)
						 ON CONFLICT(task_id, user_id) DO UPDATE SET read_at = excluded.read_at`,
						taskID, userID, nowISO,
					); err != nil {
						return fmt.Errorf("upsert read receipt: %w", err)
					}
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "skipped",
						Reason:     "Task has no pending reminder",
						TaskStatus: &taskStatus,
					})
				} else {
					reason := strings.TrimSpace(input.Reason)
					nextStatus := task.Status
					shouldAckProposal := false
					var nextMetaJSON []byte
					if task.Status == "idea" && task.Metadata != nil {
						if rawProp, ok := task.Metadata["inboxProposal"].(map[string]any); ok && rawProp != nil {
							resStr, _ := rawProp["resolution"].(string)
							if strings.TrimSpace(resStr) == "" {
								shouldAckProposal = true
								metaCopy := map[string]any{}
								for k, v := range task.Metadata {
									metaCopy[k] = v
								}
								propCopy := map[string]any{}
								for k, v := range rawProp {
									propCopy[k] = v
								}
								propCopy["resolution"] = "acknowledged"
								propCopy["resolvedAt"] = nowISO
								if reason != "" {
									propCopy["resolvedNote"] = reason
								} else {
									propCopy["resolvedNote"] = nil
								}
								metaCopy["inboxProposal"] = propCopy
								var marshalErr error
								nextMetaJSON, marshalErr = json.Marshal(metaCopy)
								if marshalErr != nil {
									return fmt.Errorf("marshal task metadata: %w", marshalErr)
								}
								nextStatus = "done"
							}
						}
					}
					if shouldAckProposal {
						if _, err := tx.ExecContext(
							ctx,
							"UPDATE tasks SET status = ?, needs_action = 0, metadata = ?, updated_at = ?, completed_at = ? WHERE id = ?",
							nextStatus, string(nextMetaJSON), nowISO, nowISO, taskID,
						); err != nil {
							return fmt.Errorf("acknowledge proposal on dismiss_attention: %w", err)
						}
					} else {
						if _, err := tx.ExecContext(
							ctx,
							"UPDATE tasks SET needs_action = 0, updated_at = ? WHERE id = ?",
							nowISO, taskID,
						); err != nil {
							return fmt.Errorf("dismiss task attention: %w", err)
						}
					}
					if _, err := tx.ExecContext(
						ctx,
						`INSERT INTO read_receipts (task_id, user_id, read_at)
						 VALUES (?, ?, ?)
						 ON CONFLICT(task_id, user_id) DO UPDATE SET read_at = excluded.read_at`,
						taskID, userID, nowISO,
					); err != nil {
						return fmt.Errorf("upsert read receipt: %w", err)
					}
					if reason == "" {
						reason = "dismiss_attention"
					}
					ev, err := s.st.Events().AppendTx(ctx, tx, "task", taskID, "task.status_changed", map[string]any{
						"taskId":      taskID,
						"from":        task.Status,
						"to":          nextStatus,
						"needsAction": false,
						"reason":      reason,
					}, nowTS)
					if err != nil {
						return err
					}
					pendingEvents = append(pendingEvents, ev)
					resultStatus := nextStatus
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "succeeded",
						TaskStatus: &resultStatus,
					})
				}

			case "archive":
				if task.ArchivedAt != nil {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "skipped",
						Reason:     "Already archived",
						TaskStatus: &taskStatus,
					})
				} else if task.Status == "approval" || hasPendingApproval {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "invalid_state",
						Reason:     "Cannot archive task while approval is pending",
						TaskStatus: &taskStatus,
					})
				} else if task.Status == "blocked" {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "invalid_state",
						Reason:     "Cannot archive blocked task without resolving blocker",
						TaskStatus: &taskStatus,
					})
				} else if task.Status == "in_progress" || hasActiveRun || hasActiveLease {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "invalid_state",
						Reason:     "Cannot archive task with active run or lease",
						TaskStatus: &taskStatus,
					})
				} else {
					if _, err := tx.ExecContext(
						ctx,
						"UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ?",
						nowISO, nowISO, taskID,
					); err != nil {
						return fmt.Errorf("archive task: %w", err)
					}
					ev, err := s.st.Events().AppendTx(ctx, tx, "task", taskID, "task.archived", map[string]any{
						"taskId":     taskID,
						"archivedAt": nowISO,
						"reason":     nullIfEmpty(input.Reason),
					}, nowTS)
					if err != nil {
						return err
					}
					pendingEvents = append(pendingEvents, ev)
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "succeeded",
						TaskStatus: &taskStatus,
					})
				}

			case "cancel":
				if task.Status == "cancelled" || task.Status == "done" {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "skipped",
						Reason:     fmt.Sprintf("Task is already %s", task.Status),
						TaskStatus: &taskStatus,
					})
				} else if task.Status == "approval" || hasPendingApproval {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "invalid_state",
						Reason:     "Task has pending approval; reject approval explicitly instead of batch cancel",
						TaskStatus: &taskStatus,
					})
				} else if task.Status == "blocked" {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "invalid_state",
						Reason:     "Cannot silently cancel blocked task",
						TaskStatus: &taskStatus,
					})
				} else if hasActiveLease {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "invalid_state",
						Reason:     "Cannot cancel task while a run holds an active lease",
						TaskStatus: &taskStatus,
					})
				} else if !canTransitionTask(task.Status, "cancelled") {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "invalid_state",
						Reason:     fmt.Sprintf("Invalid task transition %s -> cancelled", task.Status),
						TaskStatus: &taskStatus,
					})
				} else {
					reason := strings.TrimSpace(input.Reason)
					if reason == "" {
						reason = "batch_cancel"
					}
					updated, ev, err := s.transitionTaskTx(ctx, tx, task, "cancelled", "cancel", false, reason, nowTS)
					if err != nil {
						return err
					}
					pendingEvents = append(pendingEvents, ev)
					newSt := updated.Status
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "succeeded",
						TaskStatus: &newSt,
					})
				}

			case "retry":
				if hasActiveRun || hasActiveLease {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "invalid_state",
						Reason:     "Task already has an active run or lease",
						TaskStatus: &taskStatus,
					})
				} else if task.Status == "approval" || hasPendingApproval {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "invalid_state",
						Reason:     "Cannot retry task with pending approval",
						TaskStatus: &taskStatus,
					})
				} else if task.Status != "failed" && task.Status != "cancelled" {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "invalid_state",
						Reason:     fmt.Sprintf("Only failed or cancelled tasks can be retried (current status: %s)", task.Status),
						TaskStatus: &taskStatus,
					})
				} else {
					reason := strings.TrimSpace(input.Reason)
					if reason == "" {
						reason = "batch_retry"
					}
					updated, ev, err := s.transitionTaskTx(ctx, tx, task, "queued", "retry", false, reason, nowTS)
					if err != nil {
						return err
					}
					pendingEvents = append(pendingEvents, ev)
					newSt := updated.Status
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "succeeded",
						TaskStatus: &newSt,
					})
				}

			case "delete":
				if hasActiveRun || hasActiveLease {
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "invalid_state",
						Reason:     "Cannot delete task while a run or lease is active; cancel it first",
						TaskStatus: &taskStatus,
					})
				} else {
					if _, err := tx.ExecContext(ctx, "DELETE FROM task_project_links WHERE task_id = ?", taskID); err != nil {
						return fmt.Errorf("delete task project links %s: %w", taskID, err)
					}
					if _, err := tx.ExecContext(ctx, "DELETE FROM read_receipts WHERE task_id = ?", taskID); err != nil {
						return fmt.Errorf("delete read receipts %s: %w", taskID, err)
					}
					if _, err := tx.ExecContext(ctx, "DELETE FROM tasks WHERE id = ?", taskID); err != nil {
						return fmt.Errorf("delete task %s: %w", taskID, err)
					}
					reason := strings.TrimSpace(input.Reason)
					if reason == "" {
						reason = "batch_delete"
					}
					ev, err := s.st.Events().AppendTx(ctx, tx, "task", taskID, "task.deleted", map[string]any{
						"taskId":         taskID,
						"previousStatus": task.Status,
						"reason":         reason,
					}, nowTS)
					if err != nil {
						return err
					}
					pendingEvents = append(pendingEvents, ev)
					items = append(items, domain.BatchTaskItemResult{
						TaskID:     taskID,
						Status:     "succeeded",
						TaskStatus: &taskStatus,
					})
				}
			}
		}
		return nil
	})
	if err != nil {
		return domain.BatchTaskResult{}, err
	}

	for _, ev := range pendingEvents {
		s.st.Events().Publish(ev)
	}

	var succeeded, skipped, failed int
	for _, it := range items {
		switch it.Status {
		case "succeeded":
			succeeded++
		case "skipped":
			skipped++
		default:
			failed++
		}
	}
	return domain.BatchTaskResult{
		Action:         action,
		IdempotencyKey: cleanPtr(input.IdempotencyKey),
		Total:          len(items),
		Succeeded:      succeeded,
		Skipped:        skipped,
		Failed:         failed,
		Items:          items,
	}, nil
}

// ResolveTaskProposal resolves a proactive inbox finding/proposal locally (acknowledge, dismiss, or reopen).
// Accepting a proposal to dispatch a new execution run requires the upstream runtime.
func (s *Service) ResolveTaskProposal(ctx context.Context, taskID string, input domain.ResolveTaskProposalInput) (domain.ResolveTaskProposalResult, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return domain.ResolveTaskProposalResult{}, domain.NewValidationError("taskId is required")
	}
	decision := strings.TrimSpace(input.Decision)
	switch decision {
	case "acknowledge", "dismiss", "reopen":
	default:
		return domain.ResolveTaskProposalResult{}, domain.NewValidationError("invalid proposal decision %q; expected acknowledge, dismiss, or reopen", input.Decision)
	}

	note := strings.TrimSpace(input.Note)
	var noteVal any
	if note != "" {
		noteVal = note
	}

	nowTS := s.now().UTC()
	nowISO := nowTS.Format(time.RFC3339Nano)
	var updatedEv domain.DomainEvent

	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		var metaRaw string
		var curStatus string
		rowErr := tx.QueryRowContext(ctx, `SELECT status, metadata FROM tasks WHERE id = ?`, taskID).Scan(&curStatus, &metaRaw)
		if rowErr == sql.ErrNoRows {
			return domain.NewNotFoundError("task %q not found", taskID)
		}
		if rowErr != nil {
			return fmt.Errorf("load task for proposal resolve: %w", rowErr)
		}

		meta := map[string]any{}
		if strings.TrimSpace(metaRaw) != "" {
			_ = json.Unmarshal([]byte(metaRaw), &meta)
		}
		proposal := map[string]any{}
		if rawProp, ok := meta["inboxProposal"].(map[string]any); ok && rawProp != nil {
			for k, v := range rawProp {
				proposal[k] = v
			}
		}
		if kind, ok := proposal["kind"].(string); !ok || (kind != "finding" && kind != "proposed_task") {
			proposal["kind"] = "proposed_task"
		}

		var nextStatus string
		var nextNeedsAction int
		var completedAt any
		var reason string

		switch decision {
		case "reopen":
			nextStatus = "idea"
			nextNeedsAction = 1
			completedAt = nil
			proposal["resolution"] = nil
			proposal["resolvedAt"] = nil
			proposal["resolvedNote"] = nil
			reason = "Reopened inbox proposal"
			if note != "" {
				reason = note
			}
		case "acknowledge":
			nextStatus = "done"
			nextNeedsAction = 0
			completedAt = nowISO
			proposal["resolution"] = "acknowledged"
			proposal["resolvedAt"] = nowISO
			proposal["resolvedNote"] = noteVal
			reason = "Proposal acknowledged"
			if note != "" {
				reason = note
			}
		case "dismiss":
			nextStatus = "cancelled"
			nextNeedsAction = 0
			completedAt = nowISO
			proposal["resolution"] = "dismissed"
			proposal["resolvedAt"] = nowISO
			proposal["resolvedNote"] = noteVal
			reason = "Proposal dismissed"
			if note != "" {
				reason = note
			}
		}

		meta["inboxProposal"] = proposal
		nextMetaBytes, err := json.Marshal(meta)
		if err != nil {
			return fmt.Errorf("marshal task metadata: %w", err)
		}

		if _, err := tx.ExecContext(
			ctx,
			`UPDATE tasks
			 SET status = ?, needs_action = ?, metadata = ?, updated_at = ?, completed_at = ?
			 WHERE id = ?`,
			nextStatus,
			nextNeedsAction,
			string(nextMetaBytes),
			nowISO,
			completedAt,
			taskID,
		); err != nil {
			return fmt.Errorf("update task proposal: %w", err)
		}

		if decision != "reopen" {
			if _, err := tx.ExecContext(
				ctx,
				`INSERT INTO read_receipts (task_id, user_id, read_at)
				 VALUES (?, ?, ?)
				 ON CONFLICT(task_id, user_id) DO UPDATE SET read_at = excluded.read_at`,
				taskID,
				defaultUserID,
				nowISO,
			); err != nil {
				return fmt.Errorf("upsert read receipt: %w", err)
			}
		}

		ev, err := s.st.Events().AppendTx(ctx, tx, "task", taskID, "task.updated", map[string]any{
			"taskId":      taskID,
			"from":        curStatus,
			"to":          nextStatus,
			"needsAction": nextNeedsAction != 0,
			"decision":    decision,
			"reason":      reason,
		}, nowTS)
		if err != nil {
			return err
		}
		updatedEv = ev
		return nil
	})
	if err != nil {
		return domain.ResolveTaskProposalResult{}, err
	}
	if updatedEv.ID != "" {
		s.st.Events().Publish(updatedEv)
	}

	enriched, err := s.getEnrichedTask(ctx, taskID, defaultUserID)
	if err != nil {
		return domain.ResolveTaskProposalResult{}, err
	}
	return domain.ResolveTaskProposalResult{
		Task:     enriched,
		Decision: decision,
	}, nil
}

// GetTaskDetail returns the full task detail including parent, children, linked projects,
// runs, handoffs, approvals, and sequenced timeline.
func (s *Service) GetTaskDetail(ctx context.Context, taskID string) (domain.TaskDetail, error) {
	enriched, err := s.getEnrichedTask(ctx, taskID, defaultUserID)
	if err != nil {
		return domain.TaskDetail{}, err
	}

	var parentTask *domain.Task
	if enriched.ParentTaskID != nil && *enriched.ParentTaskID != "" {
		p, err := s.getTask(ctx, *enriched.ParentTaskID)
		if err != nil {
			return domain.TaskDetail{}, err
		}
		parentTask = p
	}

	childTasks, err := s.listRawTasks(ctx, "parent_task_id = ?", taskID)
	if err != nil {
		return domain.TaskDetail{}, err
	}

	linkedProjects, err := s.listLinkedProjectsDetail(ctx, taskID)
	if err != nil {
		return domain.TaskDetail{}, err
	}

	runs, err := s.listTaskRuns(ctx, taskID)
	if err != nil {
		return domain.TaskDetail{}, err
	}

	handoffs, err := s.listTaskHandoffs(ctx, taskID)
	if err != nil {
		return domain.TaskDetail{}, err
	}

	approvals, err := s.listTaskApprovals(ctx, taskID)
	if err != nil {
		return domain.TaskDetail{}, err
	}

	timeline, err := s.buildTaskTimeline(ctx, enriched.Task, handoffs, approvals)
	if err != nil {
		return domain.TaskDetail{}, err
	}

	return domain.TaskDetail{
		Task:           enriched,
		ParentTask:     parentTask,
		ChildTasks:     childTasks,
		LinkedProjects: linkedProjects,
		Runs:           runs,
		Handoffs:       handoffs,
		Approvals:      approvals,
		Timeline:       timeline,
	}, nil
}

func (s *Service) buildTaskTimeline(
	ctx context.Context,
	task domain.Task,
	handoffs []domain.HandoffRecord,
	approvals []domain.ApprovalRequest,
) ([]domain.TimelineEntry, error) {
	raw := []domain.TimelineEntry{}

	runEvents, err := s.listRunEvents(ctx, "task_id = ?", task.ID)
	if err != nil {
		return nil, err
	}
	for _, re := range runEvents {
		payload := make(map[string]any, len(re.Payload)+2)
		for k, v := range re.Payload {
			payload[k] = v
		}
		payload["type"] = re.Type
		payload["provider"] = re.Provider

		summary := re.Message
		if summary == "" {
			summary = re.Type
		}
		tid := re.TaskID
		rid := re.RunID
		raw = append(raw, domain.TimelineEntry{
			ID:             re.ID,
			Kind:           "run",
			OccurredAt:     re.OccurredAt,
			ConversationID: re.ConversationID,
			TaskID:         &tid,
			RunID:          &rid,
			HandoffID:      re.HandoffID,
			Summary:        summary,
			Payload:        payload,
		})
	}

	for _, h := range handoffs {
		tid := h.TaskID
		hid := h.ID
		var runID *string
		if h.TargetRunID != nil && *h.TargetRunID != "" {
			r := *h.TargetRunID
			runID = &r
		} else {
			r := h.SourceRunID
			runID = &r
		}
		targetProv := h.TargetProvider
		if targetProv == "" {
			targetProv = "target"
		}
		raw = append(raw, domain.TimelineEntry{
			ID:             "tl-" + h.ID,
			Kind:           "handoff",
			OccurredAt:     h.CreatedAt,
			ConversationID: h.ConversationID,
			TaskID:         &tid,
			RunID:          runID,
			HandoffID:      &hid,
			Summary:        fmt.Sprintf("Handoff %s -> %s (%s)", h.SourceRunID, targetProv, h.Status),
			Payload: map[string]any{
				"status":      h.Status,
				"targetRunId": h.TargetRunID,
				"reason":      h.Reason,
			},
		})
	}

	for _, a := range approvals {
		tid := a.TaskID
		aid := a.ID
		raw = append(raw, domain.TimelineEntry{
			ID:             "tl-" + a.ID,
			Kind:           "approval",
			OccurredAt:     a.CreatedAt,
			ConversationID: a.ConversationID,
			TaskID:         &tid,
			RunID:          a.RunID,
			ApprovalID:     &aid,
			Summary:        fmt.Sprintf("Approval [%s] %s: %s", a.Action, a.Status, a.Summary),
			Payload: map[string]any{
				"action":    a.Action,
				"riskLevel": a.RiskLevel,
				"status":    a.Status,
			},
		})
	}

	events, err := s.st.Events().List(ctx, domain.EventFilter{AggregateID: task.ID})
	if err != nil {
		return nil, err
	}
	for _, ev := range events {
		tid := task.ID
		payload := ev.Payload
		if payload == nil {
			payload = map[string]any{}
		}
		raw = append(raw, domain.TimelineEntry{
			ID:             ev.ID,
			Kind:           "event",
			OccurredAt:     ev.OccurredAt,
			ConversationID: task.SourceConversationID,
			TaskID:         &tid,
			Summary:        ev.Type,
			Payload:        payload,
		})
	}

	sort.SliceStable(raw, func(i, j int) bool {
		if raw[i].OccurredAt != raw[j].OccurredAt {
			return raw[i].OccurredAt < raw[j].OccurredAt
		}
		return raw[i].ID < raw[j].ID
	})
	for i := range raw {
		raw[i].Sequence = i + 1
	}
	return raw, nil
}

// --- SQLite helpers ---

type insertMessageParams struct {
	ConversationID string
	SenderType     string
	SenderID       string
	TargetBotID    *string
	TaskID         *string
	RunID          *string
	HandoffID      *string
	ApprovalID     *string
	Kind           string
	Content        string
	Metadata       map[string]any
}

func (s *Service) insertConversationMessageTx(
	ctx context.Context,
	tx *sql.Tx,
	p insertMessageParams,
) (domain.ConversationMessage, error) {
	var maxSeq int
	if err := tx.QueryRowContext(
		ctx,
		"SELECT COALESCE(MAX(sequence), 0) FROM conversation_messages WHERE conversation_id = ?",
		p.ConversationID,
	).Scan(&maxSeq); err != nil {
		return domain.ConversationMessage{}, fmt.Errorf("next conversation message sequence: %w", err)
	}
	seq := maxSeq + 1
	nowISO := s.nowISO()
	meta := p.Metadata
	if meta == nil {
		meta = map[string]any{}
	}
	metaRaw, err := json.Marshal(meta)
	if err != nil {
		return domain.ConversationMessage{}, fmt.Errorf("marshal message metadata: %w", err)
	}
	msg := domain.ConversationMessage{
		ID:             newID("msg"),
		ConversationID: p.ConversationID,
		SenderType:     p.SenderType,
		SenderID:       p.SenderID,
		TargetBotID:    p.TargetBotID,
		TaskID:         p.TaskID,
		RunID:          p.RunID,
		HandoffID:      p.HandoffID,
		ApprovalID:     p.ApprovalID,
		Kind:           p.Kind,
		ContentRef:     "",
		Content:        p.Content,
		Sequence:       seq,
		Metadata:       meta,
		CreatedAt:      nowISO,
	}
	if _, err := tx.ExecContext(
		ctx,
		`INSERT INTO conversation_messages
		 (id, conversation_id, sequence, sender_type, sender_id, target_bot_id, source_conversation_id,
		  linked_subconversation_id, task_id, run_id, handoff_id, approval_id, kind, content_ref, content, metadata, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		msg.ID, msg.ConversationID, seq, msg.SenderType, msg.SenderID, nullStrPtr(msg.TargetBotID),
		nullStrPtr(msg.TaskID), nullStrPtr(msg.RunID), nullStrPtr(msg.HandoffID), nullStrPtr(msg.ApprovalID),
		msg.Kind, msg.ContentRef, msg.Content, string(metaRaw), msg.CreatedAt,
	); err != nil {
		return domain.ConversationMessage{}, fmt.Errorf("insert conversation message: %w", err)
	}
	if _, err := tx.ExecContext(ctx, "UPDATE conversations SET updated_at = ? WHERE id = ?", nowISO, p.ConversationID); err != nil {
		return domain.ConversationMessage{}, fmt.Errorf("touch conversation updated_at: %w", err)
	}
	return msg, nil
}

type createTaskParams struct {
	ID                   string
	Title                string
	Description          string
	Scope                string
	PrimaryProjectID     *string
	ParentTaskID         *string
	SourceConversationID *string
	ScheduleID           *string
	OccurrenceID         *string
	AssignedBotID        *string
	Source               string
	Status               string
	NeedsAction          *bool
	Priority             string
	Metadata             map[string]any
}

func (s *Service) insertTaskTx(ctx context.Context, tx *sql.Tx, p createTaskParams) (domain.Task, error) {
	taskID := strings.TrimSpace(p.ID)
	if taskID == "" {
		taskID = newID("task")
	}
	nowISO := s.nowISO()
	needsAction := statusNeedsAction(p.Status)
	if p.NeedsAction != nil {
		needsAction = *p.NeedsAction
	}
	var completedAt *string
	if p.Status == "done" || p.Status == "cancelled" {
		c := nowISO
		completedAt = &c
	}
	meta := p.Metadata
	if meta == nil {
		meta = map[string]any{}
	}
	metaRaw, err := json.Marshal(meta)
	if err != nil {
		return domain.Task{}, fmt.Errorf("marshal task metadata: %w", err)
	}
	source := p.Source
	if source == "" {
		source = "manual"
	}

	task := domain.Task{
		ID:                   taskID,
		Title:                p.Title,
		Description:          p.Description,
		Scope:                p.Scope,
		PrimaryProjectID:     p.PrimaryProjectID,
		ParentTaskID:         p.ParentTaskID,
		SourceConversationID: p.SourceConversationID,
		ScheduleID:           p.ScheduleID,
		OccurrenceID:         p.OccurrenceID,
		AssignedBotID:        p.AssignedBotID,
		Source:               source,
		Status:               p.Status,
		NeedsAction:          needsAction,
		Priority:             p.Priority,
		Metadata:             meta,
		CreatedAt:            nowISO,
		UpdatedAt:            nowISO,
		CompletedAt:          completedAt,
	}

	if _, err := tx.ExecContext(
		ctx,
		`INSERT INTO tasks (
			id, title, description, scope, primary_project_id, parent_task_id, source_conversation_id,
			schedule_id, occurrence_id, assigned_bot_id, source, status, needs_action, priority,
			archived_at, metadata, created_at, updated_at, completed_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
		task.ID, task.Title, task.Description, task.Scope,
		nullStrPtr(task.PrimaryProjectID), nullStrPtr(task.ParentTaskID), nullStrPtr(task.SourceConversationID),
		nullStrPtr(task.ScheduleID), nullStrPtr(task.OccurrenceID), nullStrPtr(task.AssignedBotID),
		task.Source, task.Status, boolInt(task.NeedsAction), task.Priority,
		string(metaRaw), task.CreatedAt, task.UpdatedAt, nullStrPtr(task.CompletedAt),
	); err != nil {
		return domain.Task{}, fmt.Errorf("insert task: %w", err)
	}

	if task.PrimaryProjectID != nil && *task.PrimaryProjectID != "" {
		if err := upsertTaskProjectLinkTx(ctx, tx, domain.TaskProjectLink{
			TaskID:       task.ID,
			ProjectID:    *task.PrimaryProjectID,
			Relation:     "primary",
			DisplayOrder: 0,
		}); err != nil {
			return domain.Task{}, err
		}
	}
	return task, nil
}

func upsertTaskProjectLinkTx(ctx context.Context, tx *sql.Tx, link domain.TaskProjectLink) error {
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO task_project_links (task_id, project_id, relation, display_order)
		 VALUES (?, ?, ?, ?)
		 ON CONFLICT(task_id, project_id, relation) DO UPDATE SET display_order = excluded.display_order`,
		link.TaskID, link.ProjectID, link.Relation, link.DisplayOrder,
	)
	if err != nil {
		return fmt.Errorf("upsert task_project_link: %w", err)
	}
	return nil
}

func (s *Service) transitionTaskTx(
	ctx context.Context,
	tx *sql.Tx,
	task *domain.Task,
	nextStatus string,
	command string,
	needsAction bool,
	reason string,
	nowTS time.Time,
) (domain.Task, domain.DomainEvent, error) {
	nowISO := nowTS.UTC().Format(time.RFC3339Nano)
	updated := *task
	updated.Status = nextStatus
	updated.NeedsAction = needsAction
	updated.UpdatedAt = nowISO
	if nextStatus == "done" || nextStatus == "cancelled" {
		c := nowISO
		updated.CompletedAt = &c
	} else {
		updated.CompletedAt = nil
	}

	if _, err := tx.ExecContext(
		ctx,
		"UPDATE tasks SET status = ?, needs_action = ?, updated_at = ?, completed_at = ? WHERE id = ?",
		updated.Status, boolInt(updated.NeedsAction), updated.UpdatedAt, nullStrPtr(updated.CompletedAt), updated.ID,
	); err != nil {
		return domain.Task{}, domain.DomainEvent{}, fmt.Errorf("update task status: %w", err)
	}

	ev, err := s.st.Events().AppendTx(ctx, tx, "task", updated.ID, "task.status_changed", map[string]any{
		"from":        task.Status,
		"to":          updated.Status,
		"command":     nullIfEmpty(command),
		"needsAction": updated.NeedsAction,
		"reason":      nullIfEmpty(reason),
		"updatedAt":   updated.UpdatedAt,
		"completedAt": updated.CompletedAt,
	}, nowTS)
	if err != nil {
		return domain.Task{}, domain.DomainEvent{}, err
	}
	return updated, ev, nil
}

func hasActiveRunOrLeaseTx(ctx context.Context, tx *sql.Tx, taskID, nowISO string) (hasActiveRun bool, hasActiveLease bool, err error) {
	rows, err := tx.QueryContext(ctx, "SELECT id, status FROM runs WHERE task_id = ?", taskID)
	if err != nil {
		return false, false, fmt.Errorf("query task runs: %w", err)
	}
	var runIDs []string
	for rows.Next() {
		var rid, st string
		if err := rows.Scan(&rid, &st); err != nil {
			_ = rows.Close()
			return false, false, err
		}
		runIDs = append(runIDs, rid)
		if st == "queued" || st == "running" || st == "checkpointing" || st == "handoff" {
			hasActiveRun = true
		}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return false, false, err
	}
	_ = rows.Close()

	for _, rid := range runIDs {
		var leaseID string
		err := tx.QueryRowContext(
			ctx,
			"SELECT id FROM account_leases WHERE run_id = ? AND released_at IS NULL AND expires_at > ? LIMIT 1",
			rid, nowISO,
		).Scan(&leaseID)
		if err == nil {
			return hasActiveRun, true, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return false, false, fmt.Errorf("check account_leases: %w", err)
		}
		err = tx.QueryRowContext(
			ctx,
			"SELECT id FROM worktree_leases WHERE run_id = ? AND released_at IS NULL AND expires_at > ? LIMIT 1",
			rid, nowISO,
		).Scan(&leaseID)
		if err == nil {
			return hasActiveRun, true, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return false, false, fmt.Errorf("check worktree_leases: %w", err)
		}
	}
	return hasActiveRun, false, nil
}

func hasPendingApprovalTx(ctx context.Context, tx *sql.Tx, taskID string) (bool, error) {
	var id string
	err := tx.QueryRowContext(ctx, "SELECT id FROM approvals WHERE task_id = ? AND status = 'pending' LIMIT 1", taskID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("check pending approvals: %w", err)
	}
	return true, nil
}

func (s *Service) getConversation(ctx context.Context, id string) (*domain.Conversation, error) {
	var c domain.Conversation
	var botID, projectID sql.NullString
	err := s.st.DB().QueryRowContext(
		ctx,
		"SELECT id, bot_id, title, scope, project_id, created_at, updated_at FROM conversations WHERE id = ?",
		id,
	).Scan(&c.ID, &botID, &c.Title, &c.Scope, &projectID, &c.CreatedAt, &c.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get conversation %q: %w", id, err)
	}
	if botID.Valid {
		v := botID.String
		c.BotID = &v
	}
	if projectID.Valid {
		v := projectID.String
		c.ProjectID = &v
	}
	return &c, nil
}

func (s *Service) listConversationMessages(ctx context.Context, conversationID string, limit int) ([]domain.ConversationMessage, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, conversation_id, sequence, sender_type, sender_id, target_bot_id,
			source_conversation_id, linked_subconversation_id, task_id, run_id,
			handoff_id, approval_id, kind, content_ref, content, metadata, created_at
		 FROM conversation_messages WHERE conversation_id = ? ORDER BY sequence ASC LIMIT ?`,
		conversationID, limit,
	)
	if err != nil {
		return nil, fmt.Errorf("list conversation messages: %w", err)
	}
	defer rows.Close()

	out := []domain.ConversationMessage{}
	for rows.Next() {
		var m domain.ConversationMessage
		var targetBotID, srcConv, linkedSub, taskID, runID, handoffID, approvalID, content, metaRaw sql.NullString
		if err := rows.Scan(
			&m.ID, &m.ConversationID, &m.Sequence, &m.SenderType, &m.SenderID,
			&targetBotID, &srcConv, &linkedSub, &taskID, &runID, &handoffID,
			&approvalID, &m.Kind, &m.ContentRef, &content, &metaRaw, &m.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan conversation message: %w", err)
		}
		m.TargetBotID = scanNullStr(targetBotID)
		m.SourceConversationID = scanNullStr(srcConv)
		m.LinkedSubconversationID = scanNullStr(linkedSub)
		m.TaskID = scanNullStr(taskID)
		m.RunID = scanNullStr(runID)
		m.HandoffID = scanNullStr(handoffID)
		m.ApprovalID = scanNullStr(approvalID)
		if content.Valid {
			m.Content = content.String
		}
		m.Metadata = map[string]any{}
		if metaRaw.Valid && metaRaw.String != "" {
			_ = json.Unmarshal([]byte(metaRaw.String), &m.Metadata)
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Service) getTask(ctx context.Context, taskID string) (*domain.Task, error) {
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, title, description, scope, primary_project_id, parent_task_id,
			source_conversation_id, schedule_id, occurrence_id, assigned_bot_id,
			source, status, needs_action, priority, archived_at, metadata,
			created_at, updated_at, completed_at
		 FROM tasks WHERE id = ?`,
		taskID,
	)
	t, err := scanTask(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &t, nil
}

func getTaskTx(ctx context.Context, tx *sql.Tx, taskID string) (*domain.Task, error) {
	row := tx.QueryRowContext(
		ctx,
		`SELECT id, title, description, scope, primary_project_id, parent_task_id,
			source_conversation_id, schedule_id, occurrence_id, assigned_bot_id,
			source, status, needs_action, priority, archived_at, metadata,
			created_at, updated_at, completed_at
		 FROM tasks WHERE id = ?`,
		taskID,
	)
	t, err := scanTask(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &t, nil
}

func (s *Service) getEnrichedTask(ctx context.Context, taskID, userID string) (domain.InboxTask, error) {
	t, err := s.getTask(ctx, taskID)
	if err != nil {
		return domain.InboxTask{}, err
	}
	if t == nil {
		return domain.InboxTask{}, domain.NewNotFoundError("task %q not found", taskID)
	}

	var readAtPtr *string
	var readAt sql.NullString
	err = s.st.DB().QueryRowContext(ctx, "SELECT read_at FROM read_receipts WHERE task_id = ? AND user_id = ?", taskID, userID).Scan(&readAt)
	if err == nil && readAt.Valid {
		v := readAt.String
		readAtPtr = &v
	}

	linked := []string{}
	rows, err := s.st.DB().QueryContext(ctx, "SELECT project_id FROM task_project_links WHERE task_id = ? ORDER BY display_order ASC", taskID)
	if err == nil {
		seen := map[string]struct{}{}
		for rows.Next() {
			var pid string
			if rows.Scan(&pid) == nil {
				if _, ok := seen[pid]; !ok {
					seen[pid] = struct{}{}
					linked = append(linked, pid)
				}
			}
		}
		_ = rows.Close()
	}
	if len(linked) == 0 && t.PrimaryProjectID != nil && *t.PrimaryProjectID != "" {
		linked = []string{*t.PrimaryProjectID}
	}

	var childCount, activeRunCount, pendingApprovalCount int
	_ = s.st.DB().QueryRowContext(ctx, "SELECT COUNT(*) FROM tasks WHERE parent_task_id = ?", taskID).Scan(&childCount)
	_ = s.st.DB().QueryRowContext(ctx, "SELECT COUNT(*) FROM runs WHERE task_id = ? AND status IN ('queued','running','checkpointing','handoff')", taskID).Scan(&activeRunCount)
	_ = s.st.DB().QueryRowContext(ctx, "SELECT COUNT(*) FROM approvals WHERE task_id = ? AND status = 'pending'", taskID).Scan(&pendingApprovalCount)

	return domain.InboxTask{
		Task:                 *t,
		IsRead:               readAtPtr != nil,
		ReadAt:               readAtPtr,
		LinkedProjectIds:     linked,
		ChildCount:           childCount,
		ActiveRunCount:       activeRunCount,
		PendingApprovalCount: pendingApprovalCount,
	}, nil
}

func (s *Service) listRawTasks(ctx context.Context, whereClause string, args ...any) ([]domain.Task, error) {
	q := `SELECT id, title, description, scope, primary_project_id, parent_task_id,
		source_conversation_id, schedule_id, occurrence_id, assigned_bot_id,
		source, status, needs_action, priority, archived_at, metadata,
		created_at, updated_at, completed_at
		FROM tasks`
	if whereClause != "" {
		q += " WHERE " + whereClause
	}
	q += " ORDER BY created_at ASC"
	rows, err := s.st.DB().QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("list raw tasks: %w", err)
	}
	defer rows.Close()

	out := []domain.Task{}
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *Service) listLinkedProjectsDetail(ctx context.Context, taskID string) ([]domain.LinkedProjectDetail, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		"SELECT task_id, project_id, relation, display_order FROM task_project_links WHERE task_id = ? ORDER BY display_order ASC",
		taskID,
	)
	if err != nil {
		return nil, fmt.Errorf("list task_project_links: %w", err)
	}
	var links []domain.TaskProjectLink
	for rows.Next() {
		var l domain.TaskProjectLink
		if err := rows.Scan(&l.TaskID, &l.ProjectID, &l.Relation, &l.DisplayOrder); err != nil {
			_ = rows.Close()
			return nil, err
		}
		links = append(links, l)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	_ = rows.Close()

	out := make([]domain.LinkedProjectDetail, 0, len(links))
	for _, l := range links {
		proj, err := s.getProject(ctx, l.ProjectID)
		if err != nil {
			return nil, err
		}
		out = append(out, domain.LinkedProjectDetail{
			TaskProjectLink: l,
			Project:         proj,
		})
	}
	return out, nil
}

func (s *Service) getProject(ctx context.Context, projectID string) (*domain.ProjectInstance, error) {
	var p domain.ProjectInstance
	var gitDir, remoteURL, defBranch, logoRef, userLogoRef, logoArtID, healthSrc, healthSum, healthObs, lastSeen sql.NullString
	var derivedRaw, userTagsRaw, aliasesRaw string
	err := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, root_group_id, host_id, stable_key, name, real_path, workspace_root,
			git_common_dir, remote_url, default_branch, scan_fingerprint, kind,
			derived_tags, user_tags, aliases, logo_ref, user_logo_ref, logo_artifact_id,
			status, health_status, health_source, health_summary, health_observed_at,
			last_seen_at, created_at, updated_at
		 FROM projects WHERE id = ?`,
		projectID,
	).Scan(
		&p.ID, &p.RootGroupID, &p.HostID, &p.StableKey, &p.Name, &p.RealPath, &p.WorkspaceRoot,
		&gitDir, &remoteURL, &defBranch, &p.ScanFingerprint, &p.Kind,
		&derivedRaw, &userTagsRaw, &aliasesRaw, &logoRef, &userLogoRef, &logoArtID,
		&p.Status, &p.HealthStatus, &healthSrc, &healthSum, &healthObs,
		&lastSeen, &p.CreatedAt, &p.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get project %q: %w", projectID, err)
	}
	p.GitCommonDir = scanNullStr(gitDir)
	p.RemoteURL = scanNullStr(remoteURL)
	p.DefaultBranch = scanNullStr(defBranch)
	p.LogoRef = scanNullStr(logoRef)
	p.UserLogoRef = scanNullStr(userLogoRef)
	p.LogoArtifactID = scanNullStr(logoArtID)
	p.HealthSource = scanNullStr(healthSrc)
	p.HealthSummary = scanNullStr(healthSum)
	p.HealthObservedAt = scanNullStr(healthObs)
	p.LastSeenAt = scanNullStr(lastSeen)
	p.DerivedTags = parseJSONStrings(derivedRaw)
	p.UserTags = parseJSONStrings(userTagsRaw)
	p.Aliases = parseJSONStrings(aliasesRaw)
	return &p, nil
}

func (s *Service) getBot(ctx context.Context, botID string) (*domain.BotProfile, error) {
	var b domain.BotProfile
	var enabled int
	var avatar, desc, policyRef, provider, model, permMode, fallbackID sql.NullString
	var tagsRaw, capsRaw, allowedRootRaw, allowedTagsRaw, toolsRaw, skillsRaw, triggerRaw string
	err := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, name, role, enabled, avatar, description, policy_ref, tags, capabilities,
			provider, model, allowed_root_group_ids, allowed_tags, tool_whitelist, skills,
			permission_mode, trigger_statuses, fallback_bot_id
		 FROM bots WHERE id = ?`,
		botID,
	).Scan(
		&b.ID, &b.Name, &b.Role, &enabled, &avatar, &desc, &policyRef, &tagsRaw, &capsRaw,
		&provider, &model, &allowedRootRaw, &allowedTagsRaw, &toolsRaw, &skillsRaw,
		&permMode, &triggerRaw, &fallbackID,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get bot %q: %w", botID, err)
	}
	b.Enabled = enabled == 1
	b.Avatar = scanNullStr(avatar)
	if desc.Valid {
		b.Description = desc.String
	}
	b.PolicyRef = scanNullStr(policyRef)
	if provider.Valid {
		b.Provider = provider.String
	}
	if model.Valid {
		b.Model = model.String
	}
	if permMode.Valid {
		b.PermissionMode = permMode.String
	}
	b.FallbackBotID = scanNullStr(fallbackID)
	b.Tags = parseJSONStrings(tagsRaw)
	b.Capabilities = parseJSONStrings(capsRaw)
	b.AllowedRootGroupIDs = parseJSONStrings(allowedRootRaw)
	b.AllowedTags = parseJSONStrings(allowedTagsRaw)
	b.ToolWhitelist = parseJSONStrings(toolsRaw)
	b.Skills = parseJSONStrings(skillsRaw)
	b.TriggerStatuses = parseJSONStrings(triggerRaw)
	return &b, nil
}

func (s *Service) listTaskRuns(ctx context.Context, taskID string) ([]domain.Run, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, task_id, conversation_id, provider, account_id, model, native_session_id,
			worktree_id, status, continues_run_id, started_at, completed_at, project_id,
			request_id, error, error_code, estimated_cost, tool_call_count, changed_files_count,
			metrics, created_at, updated_at
		 FROM runs WHERE task_id = ? ORDER BY created_at DESC`,
		taskID,
	)
	if err != nil {
		return nil, fmt.Errorf("list runs: %w", err)
	}
	defer rows.Close()

	out := []domain.Run{}
	for rows.Next() {
		var r domain.Run
		var convID, natSess, wtID, contID, startedAt, completedAt, projID, reqID, errStr, errCode sql.NullString
		var estCost sql.NullFloat64
		var metricsRaw sql.NullString
		if err := rows.Scan(
			&r.ID, &r.TaskID, &convID, &r.Provider, &r.AccountID, &r.Model, &natSess,
			&wtID, &r.Status, &contID, &startedAt, &completedAt, &projID,
			&reqID, &errStr, &errCode, &estCost, &r.ToolCallCount, &r.ChangedFilesCount,
			&metricsRaw, &r.CreatedAt, &r.UpdatedAt,
		); err != nil {
			return nil, err
		}
		r.ConversationID = scanNullStr(convID)
		r.NativeSessionID = scanNullStr(natSess)
		r.WorktreeID = scanNullStr(wtID)
		r.ContinuesRunID = scanNullStr(contID)
		r.StartedAt = scanNullStr(startedAt)
		r.CompletedAt = scanNullStr(completedAt)
		r.ProjectID = scanNullStr(projID)
		r.RequestID = scanNullStr(reqID)
		r.Error = scanNullStr(errStr)
		r.ErrorCode = scanNullStr(errCode)
		if estCost.Valid {
			v := estCost.Float64
			r.EstimatedCost = &v
		}
		r.Metrics = map[string]any{}
		if metricsRaw.Valid && metricsRaw.String != "" {
			_ = json.Unmarshal([]byte(metricsRaw.String), &r.Metrics)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Service) listTaskHandoffs(ctx context.Context, taskID string) ([]domain.HandoffRecord, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, handoff_request_id, task_id, conversation_id, source_run_id, target_run_id,
			source_provider, target_provider, source_account_id, target_account_id, target_model,
			mode, trigger, status, reason, context_artifact_id, context, context_json, error,
			created_at, updated_at, completed_at
		 FROM handoffs WHERE task_id = ? ORDER BY created_at ASC`,
		taskID,
	)
	if err != nil {
		return nil, fmt.Errorf("list handoffs: %w", err)
	}
	defer rows.Close()

	out := []domain.HandoffRecord{}
	for rows.Next() {
		var h domain.HandoffRecord
		var reqID, convID, targetRun, targetAcct, targetModel, reason, ctxArt, ctxRaw, ctxJSONRaw, errStr, updatedAt, completedAt sql.NullString
		if err := rows.Scan(
			&h.ID, &reqID, &h.TaskID, &convID, &h.SourceRunID, &targetRun,
			&h.SourceProvider, &h.TargetProvider, &h.SourceAccountID, &targetAcct, &targetModel,
			&h.Mode, &h.Trigger, &h.Status, &reason, &ctxArt, &ctxRaw, &ctxJSONRaw, &errStr,
			&h.CreatedAt, &updatedAt, &completedAt,
		); err != nil {
			return nil, err
		}
		h.HandoffRequestID = scanNullStr(reqID)
		h.ConversationID = scanNullStr(convID)
		h.TargetRunID = scanNullStr(targetRun)
		h.TargetAccountID = scanNullStr(targetAcct)
		h.TargetModel = scanNullStr(targetModel)
		h.Reason = scanNullStr(reason)
		h.ContextArtifactID = scanNullStr(ctxArt)
		h.Error = scanNullStr(errStr)
		if updatedAt.Valid {
			h.UpdatedAt = updatedAt.String
		}
		h.CompletedAt = scanNullStr(completedAt)
		rawCtx := ctxRaw.String
		if rawCtx == "" || rawCtx == "{}" {
			rawCtx = ctxJSONRaw.String
		}
		if rawCtx != "" {
			_ = json.Unmarshal([]byte(rawCtx), &h.Context)
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

func (s *Service) listTaskApprovals(ctx context.Context, taskID string) ([]domain.ApprovalRequest, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, task_id, run_id, conversation_id, project_id, worktree_id, bot_id,
			provider, account_id, model, actor, action, risk_level, status, summary,
			request_payload, untrusted_source, decided_by, decision_note, decided_at,
			created_at, updated_at
		 FROM approvals WHERE task_id = ? ORDER BY created_at DESC`,
		taskID,
	)
	if err != nil {
		return nil, fmt.Errorf("list approvals: %w", err)
	}
	defer rows.Close()

	out := []domain.ApprovalRequest{}
	for rows.Next() {
		var a domain.ApprovalRequest
		var runID, convID, projID, wtID, botID, prov, acct, model, payloadRaw, decidedBy, note, decidedAt sql.NullString
		var untrusted int
		if err := rows.Scan(
			&a.ID, &a.TaskID, &runID, &convID, &projID, &wtID, &botID,
			&prov, &acct, &model, &a.Actor, &a.Action, &a.RiskLevel, &a.Status, &a.Summary,
			&payloadRaw, &untrusted, &decidedBy, &note, &decidedAt,
			&a.CreatedAt, &a.UpdatedAt,
		); err != nil {
			return nil, err
		}
		a.RunID = scanNullStr(runID)
		a.ConversationID = scanNullStr(convID)
		a.ProjectID = scanNullStr(projID)
		a.WorktreeID = scanNullStr(wtID)
		a.BotID = scanNullStr(botID)
		a.Provider = scanNullStr(prov)
		a.AccountID = scanNullStr(acct)
		a.Model = scanNullStr(model)
		a.UntrustedSource = untrusted == 1
		a.DecidedBy = scanNullStr(decidedBy)
		a.DecisionNote = scanNullStr(note)
		a.DecidedAt = scanNullStr(decidedAt)
		a.RequestPayload = map[string]any{}
		if payloadRaw.Valid && payloadRaw.String != "" {
			_ = json.Unmarshal([]byte(payloadRaw.String), &a.RequestPayload)
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Service) listRunEvents(ctx context.Context, whereClause string, arg any) ([]domain.RunEvent, error) {
	q := `SELECT id, run_id, task_id, conversation_id, handoff_id, sequence, type,
		provider, account_id, message, payload_json, occurred_at
		FROM run_events`
	if whereClause != "" {
		q += " WHERE " + whereClause
	}
	q += " ORDER BY sequence ASC, occurred_at ASC"
	rows, err := s.st.DB().QueryContext(ctx, q, arg)
	if err != nil {
		return nil, fmt.Errorf("list run events: %w", err)
	}
	defer rows.Close()

	out := []domain.RunEvent{}
	for rows.Next() {
		var re domain.RunEvent
		var convID, handoffID, msg, payloadRaw sql.NullString
		if err := rows.Scan(
			&re.ID, &re.RunID, &re.TaskID, &convID, &handoffID, &re.Sequence, &re.Type,
			&re.Provider, &re.AccountID, &msg, &payloadRaw, &re.OccurredAt,
		); err != nil {
			return nil, err
		}
		re.ConversationID = scanNullStr(convID)
		re.HandoffID = scanNullStr(handoffID)
		if msg.Valid {
			re.Message = msg.String
		}
		re.Payload = map[string]any{}
		if payloadRaw.Valid && payloadRaw.String != "" {
			_ = json.Unmarshal([]byte(payloadRaw.String), &re.Payload)
		}
		out = append(out, re)
	}
	return out, rows.Err()
}

func (s *Service) loadReadReceiptsMap(ctx context.Context, userID string) (map[string]string, error) {
	rows, err := s.st.DB().QueryContext(ctx, "SELECT task_id, read_at FROM read_receipts WHERE user_id = ?", userID)
	if err != nil {
		return nil, fmt.Errorf("query read_receipts: %w", err)
	}
	defer rows.Close()
	m := make(map[string]string)
	for rows.Next() {
		var tid, rat string
		if err := rows.Scan(&tid, &rat); err != nil {
			return nil, err
		}
		m[tid] = rat
	}
	return m, rows.Err()
}

func (s *Service) loadTaskProjectLinksMap(ctx context.Context) (map[string][]string, error) {
	rows, err := s.st.DB().QueryContext(ctx, "SELECT task_id, project_id FROM task_project_links ORDER BY display_order ASC")
	if err != nil {
		return nil, fmt.Errorf("query task_project_links: %w", err)
	}
	defer rows.Close()
	m := make(map[string][]string)
	seen := make(map[string]map[string]struct{})
	for rows.Next() {
		var tid, pid string
		if err := rows.Scan(&tid, &pid); err != nil {
			return nil, err
		}
		if seen[tid] == nil {
			seen[tid] = make(map[string]struct{})
		}
		if _, ok := seen[tid][pid]; !ok {
			seen[tid][pid] = struct{}{}
			m[tid] = append(m[tid], pid)
		}
	}
	return m, rows.Err()
}

func (s *Service) loadCountMap(ctx context.Context, query string) (map[string]int, error) {
	rows, err := s.st.DB().QueryContext(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("query counts: %w", err)
	}
	defer rows.Close()
	m := make(map[string]int)
	for rows.Next() {
		var key string
		var cnt int
		if err := rows.Scan(&key, &cnt); err != nil {
			return nil, err
		}
		m[key] = cnt
	}
	return m, rows.Err()
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanTask(row rowScanner) (domain.Task, error) {
	var t domain.Task
	var primaryProj, parentTask, srcConv, schedID, occID, botID, archivedAt, metaRaw, completedAt sql.NullString
	var needsAction int
	if err := row.Scan(
		&t.ID, &t.Title, &t.Description, &t.Scope,
		&primaryProj, &parentTask, &srcConv, &schedID, &occID, &botID,
		&t.Source, &t.Status, &needsAction, &t.Priority,
		&archivedAt, &metaRaw, &t.CreatedAt, &t.UpdatedAt, &completedAt,
	); err != nil {
		return domain.Task{}, err
	}
	t.PrimaryProjectID = scanNullStr(primaryProj)
	t.ParentTaskID = scanNullStr(parentTask)
	t.SourceConversationID = scanNullStr(srcConv)
	t.ScheduleID = scanNullStr(schedID)
	t.OccurrenceID = scanNullStr(occID)
	t.AssignedBotID = scanNullStr(botID)
	t.ArchivedAt = scanNullStr(archivedAt)
	t.CompletedAt = scanNullStr(completedAt)
	t.NeedsAction = needsAction == 1
	t.Metadata = map[string]any{}
	if metaRaw.Valid && metaRaw.String != "" {
		_ = json.Unmarshal([]byte(metaRaw.String), &t.Metadata)
	}
	return t, nil
}

func cleanPtr(p *string) *string {
	if p == nil {
		return nil
	}
	v := strings.TrimSpace(*p)
	if v == "" {
		return nil
	}
	return &v
}

func nullStrPtr(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

func nullIfEmpty(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return s
}

func scanNullStr(ns sql.NullString) *string {
	if !ns.Valid {
		return nil
	}
	v := ns.String
	return &v
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func parseJSONStrings(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return []string{}
	}
	var out []string
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return []string{}
	}
	return out
}
