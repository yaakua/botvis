package governance

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/execution"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

// Compile-time check that Service implements domain.GovernanceService.
var _ domain.GovernanceService = (*Service)(nil)

const (
	backupSchemaVersion = 1
	backupFormat        = "botvis-backup-v1"
	defaultUserID       = "local-user"
)

// InvalidRiskActionError indicates an unknown RiskAction was passed to CreateApproval (HTTP 400).
type InvalidRiskActionError struct {
	Action string
}

func (e *InvalidRiskActionError) Error() string {
	return fmt.Sprintf("invalid RiskAction %q", e.Action)
}
func (e *InvalidRiskActionError) HTTPStatus() int   { return http.StatusBadRequest }
func (e *InvalidRiskActionError) ErrorCode() string { return "INVALID_RISK_ACTION" }

var validRiskActions = map[string]bool{
	"read_metadata":        true,
	"read_code":            true,
	"create_analysis_task": true,
	"modify_code":          true,
	"git_commit":           true,
	"git_push":             true,
	"create_pr":            true,
	"deploy":               true,
	"delete_resource":      true,
	"outbound_message":     true,
	"high_cost_account":    true,
	"policy_change":        true,
	"memory_write":         true,
}

var untrustedMutatingActions = map[string]bool{
	"modify_code":       true,
	"git_commit":        true,
	"git_push":          true,
	"create_pr":         true,
	"deploy":            true,
	"delete_resource":   true,
	"outbound_message":  true,
	"high_cost_account": true,
	"memory_write":      true,
}

// EvaluateApprovalPolicy evaluates risk level and allow/require_approval/deny policy for an action.
func EvaluateApprovalPolicy(
	action string,
	bot *domain.BotProfile,
	untrustedInput bool,
	estimatedCostUSD float64,
	budgetThresholdUSD float64,
) (domain.ApprovalPolicyDecision, error) {
	if !validRiskActions[action] {
		return domain.ApprovalPolicyDecision{}, &InvalidRiskActionError{Action: action}
	}

	mode := "full"
	if bot != nil {
		if bot.PermissionMode != "" {
			mode = bot.PermissionMode
		} else if bot.Role == "observer" {
			mode = "read_only"
		}
	}

	if untrustedInput {
		if action == "policy_change" {
			return domain.ApprovalPolicyDecision{
				Action:                action,
				RiskLevel:             "critical",
				Decision:              "deny",
				Reason:                "Untrusted input cannot modify permission or approval policies",
				UntrustedInputBlocked: true,
			}, nil
		}
		if untrustedMutatingActions[action] {
			level := "high"
			if action == "deploy" || action == "delete_resource" {
				level = "critical"
			}
			return domain.ApprovalPolicyDecision{
				Action:                action,
				RiskLevel:             level,
				Decision:              "require_approval",
				Reason:                "Action originated from untrusted content and requires explicit user approval",
				UntrustedInputBlocked: true,
			}, nil
		}
	}

	switch action {
	case "read_metadata", "read_code", "create_analysis_task":
		return domain.ApprovalPolicyDecision{
			Action:    action,
			RiskLevel: "low",
			Decision:  "allow",
			Reason:    "Read-only or analysis action allowed automatically",
		}, nil
	case "modify_code":
		if mode == "read_only" {
			return domain.ApprovalPolicyDecision{
				Action:    action,
				RiskLevel: "medium",
				Decision:  "deny",
				Reason:    "Bot is configured with read_only permission mode",
			}, nil
		}
		if mode == "workspace_write" || mode == "full" {
			return domain.ApprovalPolicyDecision{
				Action:    action,
				RiskLevel: "medium",
				Decision:  "allow",
				Reason:    "Bot permission mode allows workspace code modifications",
			}, nil
		}
		return domain.ApprovalPolicyDecision{
			Action:    action,
			RiskLevel: "medium",
			Decision:  "require_approval",
			Reason:    "Code modification requires approval under current bot policy",
		}, nil
	case "git_commit":
		if mode == "full" || mode == "workspace_write" {
			return domain.ApprovalPolicyDecision{
				Action:    action,
				RiskLevel: "medium",
				Decision:  "allow",
				Reason:    "Bot policy permits local git commits",
			}, nil
		}
		return domain.ApprovalPolicyDecision{
			Action:    action,
			RiskLevel: "medium",
			Decision:  "require_approval",
			Reason:    "Git commit requires policy approval",
		}, nil
	case "git_push", "create_pr":
		return domain.ApprovalPolicyDecision{
			Action:    action,
			RiskLevel: "high",
			Decision:  "require_approval",
			Reason:    "Remote repository write (push/PR) requires approval",
		}, nil
	case "deploy":
		return domain.ApprovalPolicyDecision{
			Action:    action,
			RiskLevel: "critical",
			Decision:  "require_approval",
			Reason:    "Deployment always requires explicit approval",
		}, nil
	case "delete_resource":
		return domain.ApprovalPolicyDecision{
			Action:    action,
			RiskLevel: "critical",
			Decision:  "require_approval",
			Reason:    "Resource deletion always requires explicit approval",
		}, nil
	case "outbound_message":
		return domain.ApprovalPolicyDecision{
			Action:    action,
			RiskLevel: "high",
			Decision:  "require_approval",
			Reason:    "Outbound messages require explicit user approval",
		}, nil
	case "high_cost_account":
		threshold := budgetThresholdUSD
		if threshold <= 0 {
			threshold = 5
		}
		if estimatedCostUSD >= threshold {
			return domain.ApprovalPolicyDecision{
				Action:    action,
				RiskLevel: "high",
				Decision:  "require_approval",
				Reason:    fmt.Sprintf("Estimated cost ($%.2f) meets or exceeds budget threshold ($%.2f)", estimatedCostUSD, threshold),
			}, nil
		}
		return domain.ApprovalPolicyDecision{
			Action:    action,
			RiskLevel: "low",
			Decision:  "allow",
			Reason:    "Estimated cost is within budget threshold",
		}, nil
	case "policy_change":
		return domain.ApprovalPolicyDecision{
			Action:    action,
			RiskLevel: "critical",
			Decision:  "require_approval",
			Reason:    "Changing permission policies requires explicit approval",
		}, nil
	case "memory_write":
		return domain.ApprovalPolicyDecision{
			Action:    action,
			RiskLevel: "low",
			Decision:  "allow",
			Reason:    "Trusted memory write permitted subject to scope and secret filters",
		}, nil
	default:
		return domain.ApprovalPolicyDecision{}, &InvalidRiskActionError{Action: action}
	}
}

// Service implements domain.GovernanceService backed by *store.Store.
type Service struct {
	st        *store.Store
	cfg       config.Config
	validator *execution.KeychainValidator
	redactor  *execution.SecretRedactor
	mu        sync.RWMutex
	now       func() time.Time
}

// NewService constructs a governance Service backed by st.
func NewService(st *store.Store, cfgs ...config.Config) *Service {
	var cfg config.Config
	if len(cfgs) > 0 {
		cfg = cfgs[0]
	} else if st != nil && st.DataDir() != "" {
		cfg.DataDir = st.DataDir()
		cfg.BaseDir = st.DataDir()
		cfg.DBPath = st.DBPath()
		cfg.BackupsDir = st.BackupsDir()
		cfg.FillDerivedPaths()
		cfg.OutsideAppBundle = true
	}
	return &Service{
		st:        st,
		cfg:       cfg,
		validator: execution.NewKeychainValidator(),
		redactor:  execution.NewSecretRedactor(),
		now:       func() time.Time { return time.Now().UTC() },
	}
}

// SetConfig sets the runtime Config used by ExternalDataDirStatus and migration reporting.
func (s *Service) SetConfig(cfg config.Config) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cfg.FillDerivedPaths()
	s.cfg = cfg
}

// SetClock overrides the clock used for timestamps (primarily for testing).
func (s *Service) SetClock(now func() time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if now != nil {
		s.now = now
	}
}

func (s *Service) currentTime() time.Time {
	s.mu.RLock()
	fn := s.now
	s.mu.RUnlock()
	return fn().UTC()
}

// ListApprovals lists approval requests filtered by status and/or taskId.
func (s *Service) ListApprovals(ctx context.Context, filter domain.ApprovalFilter) ([]domain.ApprovalRequest, error) {
	var clauses []string
	var args []any
	if strings.TrimSpace(filter.Status) != "" {
		clauses = append(clauses, "status = ?")
		args = append(args, strings.TrimSpace(filter.Status))
	}
	if strings.TrimSpace(filter.TaskID) != "" {
		clauses = append(clauses, "task_id = ?")
		args = append(args, strings.TrimSpace(filter.TaskID))
	}
	q := `SELECT id, task_id, run_id, conversation_id, project_id, worktree_id, bot_id,
		provider, account_id, model, actor, action, risk_level, status, summary,
		request_payload, untrusted_source, decided_by, decision_note, decided_at,
		created_at, updated_at
		FROM approvals`
	if len(clauses) > 0 {
		q += " WHERE " + strings.Join(clauses, " AND ")
	}
	q += " ORDER BY created_at DESC"

	rows, err := s.st.DB().QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("list approvals: %w", err)
	}
	defer rows.Close()

	out := []domain.ApprovalRequest{}
	for rows.Next() {
		a, err := scanApproval(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// CreateApproval evaluates risk policy, enforces untrusted-input rules, writes immutable audit logs,
// transitions eligible tasks to status="approval", and creates a pending ApprovalRequest.
func (s *Service) CreateApproval(ctx context.Context, input domain.CreateApprovalInput) (domain.ApprovalRequest, error) {
	taskID := strings.TrimSpace(input.TaskID)
	summary := strings.TrimSpace(input.Summary)
	if taskID == "" || summary == "" {
		return domain.ApprovalRequest{}, domain.NewValidationError("taskId and summary are required")
	}
	actor := strings.TrimSpace(input.Actor)
	if actor == "" {
		actor = "system"
	}

	var bot *domain.BotProfile
	if input.BotID != nil && strings.TrimSpace(*input.BotID) != "" {
		bot, _ = s.getBot(ctx, strings.TrimSpace(*input.BotID))
	}

	var estCost float64
	if input.RequestPayload != nil {
		if v, ok := input.RequestPayload["estimatedCostUsd"].(float64); ok {
			estCost = v
		}
	}

	policy, err := EvaluateApprovalPolicy(input.Action, bot, input.UntrustedSource, estCost, 5)
	if err != nil {
		return domain.ApprovalRequest{}, err
	}

	task, err := s.getTask(ctx, taskID)
	if err != nil {
		return domain.ApprovalRequest{}, err
	}
	if task == nil {
		return domain.ApprovalRequest{}, domain.NewNotFoundError("task %q not found", taskID)
	}

	nowTS := s.currentTime()
	nowISO := nowTS.Format(time.RFC3339Nano)

	if policy.Decision == "deny" {
		// Persist denial audit record immediately so security rejections are always durable.
		errMsg := policy.Reason
		_ = insertAuditImmutableTxOrDB(ctx, s.st.DB(), domain.AuditRecord{
			ID:              newID("audit"),
			Actor:           actor,
			BotID:           input.BotID,
			ProjectID:       task.PrimaryProjectID,
			Action:          input.Action,
			OriginalRequest: &summary,
			ToolCalls:       []string{},
			Result:          strPtr("denied"),
			Error:           &errMsg,
			TaskID:          &taskID,
			RunID:           input.RunID,
			CreatedAt:       nowISO,
		})
		return domain.ApprovalRequest{}, domain.NewForbiddenError("Action %q denied by approval policy: %s", input.Action, policy.Reason)
	}

	botID := input.BotID
	if botID == nil {
		botID = task.AssignedBotID
	}
	payload := input.RequestPayload
	if payload == nil {
		payload = map[string]any{}
	}
	payload, _ = s.redactor.RedactMap(payload)

	apr := domain.ApprovalRequest{
		ID:              newID("apr"),
		TaskID:          taskID,
		RunID:           input.RunID,
		ConversationID:  task.SourceConversationID,
		ProjectID:       task.PrimaryProjectID,
		BotID:           botID,
		Actor:           actor,
		Action:          input.Action,
		RiskLevel:       policy.RiskLevel,
		Status:          "pending",
		Summary:         summary,
		RequestPayload:  payload,
		UntrustedSource: input.UntrustedSource,
		CreatedAt:       nowISO,
		UpdatedAt:       nowISO,
	}

	var pendingEvents []domain.DomainEvent
	err = s.st.InTx(ctx, func(tx *sql.Tx) error {
		if err := upsertApprovalTx(ctx, tx, apr); err != nil {
			return err
		}

		if task.Status == "queued" || task.Status == "in_progress" {
			from := task.Status
			if _, err := tx.ExecContext(
				ctx,
				"UPDATE tasks SET status = 'approval', needs_action = 1, updated_at = ?, completed_at = NULL WHERE id = ?",
				nowISO, task.ID,
			); err != nil {
				return fmt.Errorf("transition task to approval: %w", err)
			}
			evTask, err := s.st.Events().AppendTx(ctx, tx, "task", task.ID, "task.status_changed", map[string]any{
				"from":        from,
				"to":          "approval",
				"command":     "request_approval",
				"needsAction": true,
				"reason":      summary,
				"updatedAt":   nowISO,
				"completedAt": nil,
			}, nowTS)
			if err != nil {
				return err
			}
			pendingEvents = append(pendingEvents, evTask)
		}

		evApr, err := s.st.Events().AppendTx(ctx, tx, "approval", apr.ID, "approval.requested", map[string]any{
			"approval": apr,
			"taskId":   apr.TaskID,
		}, nowTS)
		if err != nil {
			return err
		}
		pendingEvents = append(pendingEvents, evApr)

		return insertAuditImmutableTx(ctx, tx, domain.AuditRecord{
			ID:              newID("audit"),
			Actor:           apr.Actor,
			BotID:           apr.BotID,
			ProjectID:       apr.ProjectID,
			WorktreeID:      apr.WorktreeID,
			Provider:        apr.Provider,
			AccountID:       apr.AccountID,
			Model:           apr.Model,
			Action:          "approval.requested:" + apr.Action,
			OriginalRequest: &apr.Summary,
			ToolCalls:       []string{},
			Result:          strPtr("pending"),
			TaskID:          &apr.TaskID,
			RunID:           apr.RunID,
			ApprovalID:      &apr.ID,
			CreatedAt:       nowISO,
		})
	})
	if err != nil {
		return domain.ApprovalRequest{}, err
	}
	for _, ev := range pendingEvents {
		s.st.Events().Publish(ev)
	}
	return apr, nil
}

// DecideApproval approves or rejects a pending ApprovalRequest, transitioning the task and emitting
// immutable audit and domain events.
func (s *Service) DecideApproval(ctx context.Context, approvalID string, input domain.DecideApprovalInput) (domain.DecideApprovalResult, error) {
	decision := strings.TrimSpace(input.Decision)
	if decision != "approved" && decision != "rejected" {
		return domain.DecideApprovalResult{}, domain.NewValidationError("invalid approval decision %q; expected 'approved' or 'rejected'", input.Decision)
	}
	decidedBy := strings.TrimSpace(input.DecidedBy)
	if decidedBy == "" {
		decidedBy = defaultUserID
	}
	var notePtr *string
	if strings.TrimSpace(input.Note) != "" {
		n := strings.TrimSpace(input.Note)
		notePtr = &n
	}

	nowTS := s.currentTime()
	nowISO := nowTS.Format(time.RFC3339Nano)

	var updatedApr domain.ApprovalRequest
	var updatedTask *domain.Task
	var pendingEvents []domain.DomainEvent

	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		cur, err := getApprovalTx(ctx, tx, approvalID)
		if err != nil {
			return err
		}
		if cur == nil {
			return domain.NewNotFoundError("approval %q not found", approvalID)
		}
		if cur.Status != "pending" {
			return domain.NewConflictError("approval %q is already %s", approvalID, cur.Status)
		}

		updatedApr = *cur
		updatedApr.Status = decision
		updatedApr.DecidedBy = &decidedBy
		updatedApr.DecisionNote = notePtr
		updatedApr.DecidedAt = &nowISO
		updatedApr.UpdatedAt = nowISO

		if err := upsertApprovalTx(ctx, tx, updatedApr); err != nil {
			return err
		}

		task, err := getTaskTx(ctx, tx, cur.TaskID)
		if err != nil {
			return err
		}
		if task != nil {
			if task.Status == "approval" {
				nextStatus := "queued"
				var completedAt *string
				if decision == "rejected" {
					nextStatus = "cancelled"
					c := nowISO
					completedAt = &c
				}
				if _, err := tx.ExecContext(
					ctx,
					"UPDATE tasks SET status = ?, needs_action = 0, updated_at = ?, completed_at = ? WHERE id = ?",
					nextStatus, nowISO, nullStrPtr(completedAt), task.ID,
				); err != nil {
					return fmt.Errorf("update task after approval decision: %w", err)
				}
				task.Status = nextStatus
				task.NeedsAction = false
				task.UpdatedAt = nowISO
				task.CompletedAt = completedAt

				reason := "approval_" + decision
				if notePtr != nil {
					reason = *notePtr
				}
				evTask, err := s.st.Events().AppendTx(ctx, tx, "task", task.ID, "task.status_changed", map[string]any{
					"from":        "approval",
					"to":          nextStatus,
					"command":     decision,
					"needsAction": false,
					"reason":      reason,
					"updatedAt":   nowISO,
					"completedAt": completedAt,
				}, nowTS)
				if err != nil {
					return err
				}
				pendingEvents = append(pendingEvents, evTask)
			}
			updatedTask = task
		}

		evDec, err := s.st.Events().AppendTx(ctx, tx, "approval", updatedApr.ID, "approval.decided", map[string]any{
			"approval":  updatedApr,
			"taskId":    updatedApr.TaskID,
			"decision":  decision,
			"decidedBy": decidedBy,
			"note":      notePtr,
		}, nowTS)
		if err != nil {
			return err
		}
		pendingEvents = append(pendingEvents, evDec)

		var approvedBy, approvedAt, errStr *string
		if decision == "approved" {
			approvedBy = &decidedBy
			approvedAt = &nowISO
		} else {
			e := "Rejected by user"
			if notePtr != nil {
				e = *notePtr
			}
			errStr = &e
		}
		return insertAuditImmutableTx(ctx, tx, domain.AuditRecord{
			ID:              newID("audit"),
			Actor:           decidedBy,
			BotID:           updatedApr.BotID,
			ProjectID:       updatedApr.ProjectID,
			WorktreeID:      updatedApr.WorktreeID,
			Provider:        updatedApr.Provider,
			AccountID:       updatedApr.AccountID,
			Model:           updatedApr.Model,
			Action:          "approval." + decision + ":" + updatedApr.Action,
			OriginalRequest: &updatedApr.Summary,
			ApprovedBy:      approvedBy,
			ApprovedAt:      approvedAt,
			ToolCalls:       []string{},
			Result:          &decision,
			Error:           errStr,
			TaskID:          &updatedApr.TaskID,
			RunID:           updatedApr.RunID,
			ApprovalID:      &updatedApr.ID,
			CreatedAt:       nowISO,
		})
	})
	if err != nil {
		return domain.DecideApprovalResult{}, err
	}
	for _, ev := range pendingEvents {
		s.st.Events().Publish(ev)
	}
	return domain.DecideApprovalResult{
		Approval: updatedApr,
		Task:     updatedTask,
	}, nil
}

// ListAuditRecords queries immutable governance audit records.
func (s *Service) ListAuditRecords(ctx context.Context, filter domain.AuditFilter) ([]domain.AuditRecord, error) {
	var clauses []string
	var args []any
	if strings.TrimSpace(filter.TaskID) != "" {
		clauses = append(clauses, "task_id = ?")
		args = append(args, strings.TrimSpace(filter.TaskID))
	}
	if strings.TrimSpace(filter.Action) != "" {
		clauses = append(clauses, "action LIKE ?")
		args = append(args, "%"+strings.TrimSpace(filter.Action)+"%")
	}
	if strings.TrimSpace(filter.Actor) != "" {
		clauses = append(clauses, "LOWER(actor) LIKE ?")
		args = append(args, "%"+strings.ToLower(strings.TrimSpace(filter.Actor))+"%")
	}
	if strings.TrimSpace(filter.ProjectID) != "" {
		clauses = append(clauses, "project_id = ?")
		args = append(args, strings.TrimSpace(filter.ProjectID))
	}

	limit := filter.Limit
	if limit <= 0 {
		limit = 200
	}

	q := `SELECT id, actor, bot_id, agent, project_id, worktree_id, provider, account_id, model,
		action, original_request, approved_by, approved_at, tool_calls, result, error,
		task_id, run_id, handoff_id, approval_id, created_at
		FROM audit_records`
	if len(clauses) > 0 {
		q += " WHERE " + strings.Join(clauses, " AND ")
	}
	q += " ORDER BY created_at DESC LIMIT ?"
	args = append(args, limit)

	rows, err := s.st.DB().QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("list audit records: %w", err)
	}
	defer rows.Close()

	out := []domain.AuditRecord{}
	for rows.Next() {
		rec, err := scanAuditRecord(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// ListMemories lists scoped bot memories across all 4 tiers ("bot"/"global" aliased).
func (s *Service) ListMemories(ctx context.Context, filter domain.MemoryFilter) ([]domain.BotMemoryEntry, error) {
	var clauses []string
	var args []any

	if strings.TrimSpace(filter.BotID) != "" {
		clauses = append(clauses, "bot_id = ?")
		args = append(args, strings.TrimSpace(filter.BotID))
	}
	if st := strings.TrimSpace(filter.Status); st != "" {
		clauses = append(clauses, "status = ?")
		args = append(args, st)
	}

	scope := strings.TrimSpace(filter.Scope)
	if scope != "" {
		if scope == "bot" || scope == "global" {
			clauses = append(clauses, "scope IN ('bot', 'global')")
		} else {
			clauses = append(clauses, "scope = ?")
			args = append(args, scope)
		}
		switch scope {
		case "project":
			if strings.TrimSpace(filter.ProjectID) != "" {
				clauses = append(clauses, "project_id = ?")
				args = append(args, strings.TrimSpace(filter.ProjectID))
			} else if !filter.IncludeAll {
				return []domain.BotMemoryEntry{}, nil
			}
		case "task":
			if strings.TrimSpace(filter.TaskID) != "" {
				clauses = append(clauses, "task_id = ?")
				args = append(args, strings.TrimSpace(filter.TaskID))
			} else if !filter.IncludeAll {
				return []domain.BotMemoryEntry{}, nil
			}
		case "conversation":
			if strings.TrimSpace(filter.ConversationID) != "" {
				clauses = append(clauses, "conversation_id = ?")
				args = append(args, strings.TrimSpace(filter.ConversationID))
			} else if !filter.IncludeAll {
				return []domain.BotMemoryEntry{}, nil
			}
		}
	} else if !filter.IncludeAll {
		visible := []string{"scope IN ('bot', 'global')"}
		if strings.TrimSpace(filter.ProjectID) != "" {
			visible = append(visible, "(scope = 'project' AND project_id = ?)")
			args = append(args, strings.TrimSpace(filter.ProjectID))
		}
		if strings.TrimSpace(filter.TaskID) != "" {
			visible = append(visible, "(scope = 'task' AND task_id = ?)")
			args = append(args, strings.TrimSpace(filter.TaskID))
		}
		if strings.TrimSpace(filter.ConversationID) != "" {
			visible = append(visible, "(scope = 'conversation' AND conversation_id = ?)")
			args = append(args, strings.TrimSpace(filter.ConversationID))
		}
		clauses = append(clauses, "("+strings.Join(visible, " OR ")+")")
	}

	q := store.SelectBotMemories
	if len(clauses) > 0 {
		q += " WHERE " + strings.Join(clauses, " AND ")
	}
	q += " ORDER BY updated_at DESC"

	rows, err := s.st.DB().QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("list bot memories: %w", err)
	}
	defer rows.Close()

	out := []domain.BotMemoryEntry{}
	for rows.Next() {
		m, err := store.ScanBotMemory(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// SaveMemory persists a scoped bot memory after rejecting plaintext secrets, untrusted global/bot writes,
// and automatic overwrites of userLocked entries, and mirrors it to assets/memories/.
func (s *Service) SaveMemory(ctx context.Context, input domain.SaveMemoryInput) (domain.BotMemoryEntry, error) {
	return s.saveMemory(ctx, input, nil)
}

func (s *Service) saveMemory(ctx context.Context, input domain.SaveMemoryInput, proposal *domain.MemoryProposal) (domain.BotMemoryEntry, error) {
	botID := strings.TrimSpace(input.BotID)
	scope := strings.TrimSpace(input.Scope)
	if scope == "" {
		scope = "bot"
	}
	contentRef := strings.TrimSpace(input.ContentRef)
	if botID == "" {
		return domain.BotMemoryEntry{}, domain.NewValidationError("botId is required")
	}
	if scope != "bot" && scope != "global" && scope != "project" && scope != "task" && scope != "conversation" {
		return domain.BotMemoryEntry{}, domain.NewValidationError("invalid memory scope %q", scope)
	}
	if contentRef == "" && strings.TrimSpace(input.Content) == "" {
		return domain.BotMemoryEntry{}, domain.NewValidationError("content or contentRef is required")
	}
	if input.UntrustedInput && (scope == "global" || scope == "bot") {
		return domain.BotMemoryEntry{}, domain.NewForbiddenError("untrusted content cannot be written to global/bot memory")
	}
	if scope == "project" && (input.ProjectID == nil || strings.TrimSpace(*input.ProjectID) == "") {
		return domain.BotMemoryEntry{}, domain.NewValidationError("projectId is required for project-scoped bot memory")
	}
	if scope == "task" && (input.TaskID == nil || strings.TrimSpace(*input.TaskID) == "") {
		return domain.BotMemoryEntry{}, domain.NewValidationError("taskId is required for task-scoped bot memory")
	}
	if scope == "conversation" && (input.ConversationID == nil || strings.TrimSpace(*input.ConversationID) == "") {
		return domain.BotMemoryEntry{}, domain.NewValidationError("conversationId is required for conversation-scoped bot memory")
	}

	sourceRef := strings.TrimSpace(input.SourceRef)
	if sourceRef == "" {
		sourceRef = "manual"
	}

	toInspect := input.Content + "\n" + input.Summary + "\n" + contentRef + "\n" + sourceRef
	if execution.ContainsPlaintextSecret(toInspect) {
		return domain.BotMemoryEntry{}, &domain.PlaintextSecretError{
			Message: "Rejected bot memory entry: plaintext secret or credential pattern detected",
		}
	}

	createdBy := strings.TrimSpace(input.CreatedBy)
	if createdBy == "" {
		createdBy = "user"
	}
	category := strings.TrimSpace(input.Category)
	if category == "" {
		category = "fact"
	}
	status := strings.TrimSpace(input.Status)
	if status == "" {
		status = "active"
	}

	memID := newID("mem")
	if contentRef == "" {
		contentRef = "memory://" + botID + "/" + memID
	}
	summary := strings.TrimSpace(input.Summary)
	if summary == "" {
		summary = summarizeText(input.Content, contentRef)
	}

	nowTS := s.currentTime()
	nowISO := nowTS.Format(time.RFC3339Nano)
	var projID *string
	if scope != "global" && scope != "bot" {
		projID = input.ProjectID
	}

	entry := domain.BotMemoryEntry{
		ID:                 memID,
		BotID:              botID,
		Scope:              scope,
		ProjectID:          projID,
		TaskID:             input.TaskID,
		ConversationID:     input.ConversationID,
		Category:           category,
		RecallMode:         input.RecallMode.OrAuto(),
		Topics:             input.Topics,
		LinkedEntityIDs:    input.LinkedEntityIDs,
		Summary:            summary,
		SourceRef:          sourceRef,
		ContentRef:         contentRef,
		Content:            input.Content,
		CreatedBy:          createdBy,
		UserLocked:         input.UserLocked,
		Status:             status,
		SupersedesMemoryID: input.SupersedesMemoryID,
		CreatedAt:          nowISO,
		UpdatedAt:          nowISO,
	}

	var ev, replacedEvent domain.DomainEvent
	var replaced *domain.BotMemoryEntry
	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		var existingID string
		var existingLocked int
		var existingMode domain.RecallMode
		lockErr := tx.QueryRowContext(
			ctx,
			`SELECT id, user_locked, recall_mode FROM bot_memories
			 WHERE bot_id = ? AND scope = ?
			   AND COALESCE(project_id, '') = COALESCE(?, '')
			   AND COALESCE(task_id, '') = COALESCE(?, '')
			   AND COALESCE(conversation_id, '') = COALESCE(?, '')
			   AND content_ref = ?
			 LIMIT 1`,
			entry.BotID, entry.Scope, nullStrPtr(entry.ProjectID), nullStrPtr(entry.TaskID),
			nullStrPtr(entry.ConversationID), entry.ContentRef,
		).Scan(&existingID, &existingLocked, &existingMode)
		if lockErr == nil {
			if existingLocked == 1 && createdBy != "user" && createdBy != defaultUserID && createdBy != "proposal_accepted" {
				return domain.NewForbiddenError("bot memory %q is userLocked and cannot be overwritten automatically", existingID)
			}
			entry.ID = existingID
			if input.RecallMode == "" {
				entry.RecallMode = existingMode
			}
		} else if !errors.Is(lockErr, sql.ErrNoRows) {
			return lockErr
		}

		if proposal != nil && proposal.TargetMemoryID != nil && *proposal.TargetMemoryID != "" {
			previous, err := store.ScanBotMemory(tx.QueryRowContext(ctx, store.SelectBotMemories+
				" WHERE id = ? AND bot_id = ? AND status = 'active'", *proposal.TargetMemoryID, entry.BotID))
			if errors.Is(err, sql.ErrNoRows) {
				return domain.NewNotFoundError("active memory %q not found", *proposal.TargetMemoryID)
			}
			if err != nil {
				return err
			}
			entry.RecallMode, entry.Topics, entry.LinkedEntityIDs = previous.RecallMode, previous.Topics, previous.LinkedEntityIDs
			entry.OwnerID, entry.UserLocked = previous.OwnerID, previous.UserLocked
			if proposal.Action == "update" {
				entry.Scope, entry.ProjectID, entry.TaskID, entry.ConversationID = previous.Scope, previous.ProjectID, previous.TaskID, previous.ConversationID
				replaced = &previous
			}
		}
		if err := upsertBotMemoryTx(ctx, tx, &entry); err != nil {
			return err
		}
		var appendErr error
		if replaced != nil {
			replaced.Status, replaced.UpdatedAt = "superseded", nowISO
			replacedEvent, appendErr = s.updateMemoryTx(ctx, tx, replaced, nowTS)
			if appendErr != nil {
				return appendErr
			}
		}
		ev, appendErr = s.st.Events().AppendTx(ctx, tx, "memory", entry.ID, "memory.saved", map[string]any{
			"botId":      entry.BotID,
			"scope":      entry.Scope,
			"category":   entry.Category,
			"recallMode": entry.RecallMode,
			"status":     entry.Status,
			"projectId":  entry.ProjectID,
			"taskId":     entry.TaskID,
			"sourceRef":  entry.SourceRef,
		}, nowTS)
		return appendErr
	})
	if err != nil {
		return domain.BotMemoryEntry{}, err
	}
	if s.st.Assets() != nil {
		if replaced != nil {
			_ = s.st.Assets().SyncMemory(*replaced)
		}
		_ = s.st.Assets().SyncMemory(entry)
	}
	if replaced != nil {
		s.st.Events().Publish(replacedEvent)
	}
	s.st.Events().Publish(ev)
	return entry, nil
}

// ListEvents lists persisted DomainEvents using st.Events().
func (s *Service) ListEvents(ctx context.Context, filter domain.EventFilter) ([]domain.DomainEvent, error) {
	return s.st.Events().List(ctx, filter)
}

// SubscribeEvents subscribes to live DomainEvents via st.Events().Subscribe(), automatically
// unsubscribing if ctx is cancelled.
func (s *Service) SubscribeEvents(ctx context.Context) (<-chan domain.DomainEvent, func()) {
	ch, busUnsub := s.st.Events().Subscribe()
	done := make(chan struct{})
	var once sync.Once
	unsub := func() {
		once.Do(func() {
			close(done)
			busUnsub()
		})
	}
	if ctx != nil && ctx.Done() != nil {
		go func() {
			select {
			case <-ctx.Done():
				unsub()
			case <-done:
			}
		}()
	}
	return ch, unsub
}

// ListNotifications returns active notifications from pending approvals and needs_action tasks.
func (s *Service) ListNotifications(ctx context.Context) ([]domain.NotificationItem, error) {
	items := []domain.NotificationItem{}

	approvals, err := s.ListApprovals(ctx, domain.ApprovalFilter{Status: "pending"})
	if err != nil {
		return nil, err
	}
	for _, apr := range approvals {
		tid := apr.TaskID
		aid := apr.ID
		items = append(items, domain.NotificationItem{
			ID:         "notif-apr-" + apr.ID,
			Kind:       "approval",
			Title:      "Approval required: " + apr.Action,
			Message:    apr.Summary,
			TaskID:     &tid,
			ApprovalID: &aid,
			CreatedAt:  apr.CreatedAt,
			Read:       false,
		})
	}

	readMap := map[string]bool{}
	if rRows, rErr := s.st.DB().QueryContext(ctx, "SELECT task_id FROM read_receipts WHERE user_id = ?", defaultUserID); rErr == nil {
		for rRows.Next() {
			var tid string
			if rRows.Scan(&tid) == nil {
				readMap[tid] = true
			}
		}
		_ = rRows.Close()
	}

	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, title, description, status, updated_at
		 FROM tasks WHERE needs_action = 1 AND archived_at IS NULL AND status != 'approval'
		 ORDER BY updated_at DESC LIMIT 50`,
	)
	if err != nil {
		return nil, fmt.Errorf("list notification tasks: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var tid, title, desc, status, updatedAt string
		if err := rows.Scan(&tid, &title, &desc, &status, &updatedAt); err != nil {
			return nil, err
		}
		msg := desc
		if msg == "" {
			msg = "Task is " + status
		}
		tidCopy := tid
		items = append(items, domain.NotificationItem{
			ID:        "notif-task-" + tid,
			Kind:      status,
			Title:     title,
			Message:   msg,
			TaskID:    &tidCopy,
			CreatedAt: updatedAt,
			Read:      readMap[tid],
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	sort.SliceStable(items, func(i, j int) bool {
		if items[i].CreatedAt != items[j].CreatedAt {
			return items[i].CreatedAt > items[j].CreatedAt
		}
		return items[i].ID < items[j].ID
	})
	if len(items) > 100 {
		items = items[:100]
	}
	return items, nil
}

// RebuildProjections wipes projected read-model tables and replays all domain_events in global_seq order.
func (s *Service) RebuildProjections(ctx context.Context) (domain.RebuildProjectionsResult, error) {
	events, err := s.st.Events().List(ctx, domain.EventFilter{})
	if err != nil {
		return domain.RebuildProjectionsResult{}, err
	}

	var res domain.RebuildProjectionsResult
	err = s.st.InTx(ctx, func(tx *sql.Tx) error {
		clearStmts := []string{
			"DELETE FROM read_receipts",
			"DELETE FROM task_project_links",
			"DELETE FROM tasks",
			"DELETE FROM runs",
			"DELETE FROM handoffs",
			"DELETE FROM approvals",
			"DELETE FROM project_tags",
			"DELETE FROM projects",
		}
		for _, stmt := range clearStmts {
			if _, err := tx.ExecContext(ctx, stmt); err != nil {
				return fmt.Errorf("clear projection table (%s): %w", stmt, err)
			}
		}

		for _, ev := range events {
			if err := applyProjectedEventTx(ctx, tx, ev); err != nil {
				return fmt.Errorf("replay event %s (%s): %w", ev.ID, ev.Type, err)
			}
		}

		res.OK = true
		res.ReplayedEvents = len(events)
		_ = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM tasks").Scan(&res.Tasks)
		_ = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM projects").Scan(&res.Projects)
		_ = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM runs").Scan(&res.Runs)
		_ = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM handoffs").Scan(&res.Handoffs)
		_ = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM approvals").Scan(&res.Approvals)
		res.Message = fmt.Sprintf("Rebuilt projections from %d events", res.ReplayedEvents)
		return nil
	})
	if err != nil {
		return domain.RebuildProjectionsResult{}, err
	}
	return res, nil
}

// ExportBackup creates a portable, zero-secret JSON BackupBundle containing only credentialRefs.
func (s *Service) ExportBackup(ctx context.Context) (domain.BackupBundle, error) {
	nowISO := s.currentTime().Format(time.RFC3339Nano)

	rootGroups, err := listAllRootGroups(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	candidates, err := listAllCandidates(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	projects, err := listAllProjects(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	projectHealth, err := listAllProjectHealth(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	bots, err := listAllBots(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	convs, err := listAllConversations(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	convMsgs, err := listAllConversationMessages(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	tasks, err := listAllTasks(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	taskLinks, err := listAllTaskProjectLinks(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	receipts, err := listAllReadReceipts(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	runs, err := listAllRuns(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	handoffs, err := listAllHandoffs(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	for i := range handoffs {
		redCtx, _ := s.redactor.RedactHandoffContext(handoffs[i].Context)
		handoffs[i].Context = redCtx
	}

	schedules, err := listAllSchedules(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	occurrences, err := listAllScheduleOccurrences(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	approvals, err := s.ListApprovals(ctx, domain.ApprovalFilter{})
	if err != nil {
		return domain.BackupBundle{}, err
	}
	audits, err := s.ListAuditRecords(ctx, domain.AuditFilter{Limit: 50000})
	if err != nil {
		return domain.BackupBundle{}, err
	}
	memories, err := s.ListMemories(ctx, domain.MemoryFilter{IncludeAll: true})
	if err != nil {
		return domain.BackupBundle{}, err
	}
	archive, err := s.exportMemoryLinks(ctx)
	if err != nil {
		return domain.BackupBundle{}, err
	}
	events, err := s.st.Events().List(ctx, domain.EventFilter{})
	if err != nil {
		return domain.BackupBundle{}, err
	}
	accounts, err := listAllAccounts(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}
	for _, a := range accounts {
		if err := s.validator.ValidateCredentialRef(a.CredentialRef); err != nil {
			return domain.BackupBundle{}, err
		}
		if execution.ContainsPlaintextSecret(a.DisplayName) {
			return domain.BackupBundle{}, &domain.PlaintextSecretError{
				Message: fmt.Sprintf("refusing to export account %s: displayName contains plaintext secret", a.ID),
			}
		}
	}
	quotas, err := listAllQuotaSnapshots(ctx, s.st.DB())
	if err != nil {
		return domain.BackupBundle{}, err
	}

	artifacts := []domain.ArtifactRecord{}
	if s.st.Artifacts() != nil {
		if list, lErr := s.st.Artifacts().List(ctx, ""); lErr == nil {
			artifacts = list
		}
	}

	return domain.BackupBundle{
		MemoryLinkArchive:    archive,
		SchemaVersion:        backupSchemaVersion,
		ExportedAt:           nowISO,
		Format:               backupFormat,
		RootGroups:           rootGroups,
		Candidates:           candidates,
		Projects:             projects,
		ProjectHealth:        projectHealth,
		Bots:                 bots,
		Conversations:        convs,
		ConversationMessages: convMsgs,
		Tasks:                tasks,
		TaskProjectLinks:     taskLinks,
		ReadReceipts:         receipts,
		Runs:                 runs,
		Handoffs:             handoffs,
		Schedules:            schedules,
		ScheduleOccurrences:  occurrences,
		Approvals:            approvals,
		AuditRecords:         audits,
		BotMemories:          memories,
		Events:               events,
		Accounts:             accounts,
		QuotaSnapshots:       quotas,
		Artifacts:            artifacts,
		ExcludedSecrets: []string{
			"keychain credentials",
			"provider tokens",
			"api keys",
			"private keys",
			"deploy secrets",
		},
	}, nil
}

// RestoreBackup restores a zero-secret BackupBundle, marking missing project paths as "missing"
// and suspending active/high-risk runs to "paused" and their tasks to "needs_user".
func (s *Service) RestoreBackup(ctx context.Context, bundle domain.BackupBundle, opts domain.RestoreBackupOptions) (domain.RestoreReport, error) {
	if bundle.Format != backupFormat || bundle.SchemaVersion != backupSchemaVersion {
		return domain.RestoreReport{}, domain.NewValidationError(
			"unsupported backup bundle format=%q schemaVersion=%d", bundle.Format, bundle.SchemaVersion,
		)
	}

	// Validate accounts before mutating DB so plaintext secrets never enter.
	for _, acct := range bundle.Accounts {
		if err := s.validator.ValidateCredentialRef(acct.CredentialRef); err != nil {
			return domain.RestoreReport{}, err
		}
		if execution.ContainsPlaintextSecret(acct.DisplayName) {
			return domain.RestoreReport{}, &domain.PlaintextSecretError{
				Message: fmt.Sprintf("account %s displayName contains plaintext secret", acct.ID),
			}
		}
	}

	nowISO := s.currentTime().Format(time.RFC3339Nano)
	report := domain.RestoreReport{
		RestoredAt:            nowISO,
		MissingProjects:       []string{},
		ValidProjects:         []string{},
		SuspendedHighRiskRuns: []string{},
		Warnings:              []string{},
	}

	preparedRootGroups := make([]domain.ProjectRootGroup, len(bundle.RootGroups))
	for i, rg := range bundle.RootGroups {
		if opts.ValidatePaths && !isExistingDir(rg.Path) {
			rg.Status = "error"
			report.Warnings = append(report.Warnings, fmt.Sprintf("Root group path not found during restore: %s", rg.Path))
		}
		preparedRootGroups[i] = rg
	}

	preparedProjects := make([]domain.ProjectInstance, len(bundle.Projects))
	for i, p := range bundle.Projects {
		if opts.ValidatePaths && p.Status != "ignored" {
			if !isExistingDir(p.RealPath) {
				p.Status = "missing"
				p.UpdatedAt = nowISO
				report.MissingProjects = append(report.MissingProjects, p.ID)
			} else {
				report.ValidProjects = append(report.ValidProjects, p.ID)
				if p.RemoteURL != nil && *p.RemoteURL != "" {
					if actualRemote := inspectGitRemoteSafe(ctx, p.RealPath); actualRemote != "" && actualRemote != *p.RemoteURL {
						report.Warnings = append(report.Warnings, fmt.Sprintf("Project %s (%s) git remote changed: expected %s, found %s", p.Name, p.ID, *p.RemoteURL, actualRemote))
					}
				}
			}
		} else if p.Status == "missing" {
			report.MissingProjects = append(report.MissingProjects, p.ID)
		} else {
			report.ValidProjects = append(report.ValidProjects, p.ID)
		}
		preparedProjects[i] = p
	}

	pendingApprovalTasks := map[string]bool{}
	for _, a := range bundle.Approvals {
		if a.Status == "pending" {
			pendingApprovalTasks[a.TaskID] = true
		}
	}

	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		for _, rg := range preparedRootGroups {
			if err := upsertRootGroupTx(ctx, tx, rg, nowISO); err != nil {
				return err
			}
		}
		report.RestoredRootGroups = len(preparedRootGroups)

		for _, c := range bundle.Candidates {
			if err := upsertCandidateTx(ctx, tx, c); err != nil {
				return err
			}
		}

		for _, p := range preparedProjects {
			if err := upsertProjectTx(ctx, tx, p, nowISO); err != nil {
				return err
			}
		}
		report.RestoredProjects = len(preparedProjects)

		for _, ph := range bundle.ProjectHealth {
			if err := insertProjectHealthTx(ctx, tx, ph); err != nil {
				return err
			}
		}

		for _, b := range bundle.Bots {
			if err := upsertBotTx(ctx, tx, b, nowISO); err != nil {
				return err
			}
		}
		report.RestoredBots = len(bundle.Bots)

		for _, a := range bundle.Accounts {
			if err := upsertAccountTx(ctx, tx, a, nowISO); err != nil {
				return err
			}
		}
		for _, q := range bundle.QuotaSnapshots {
			if err := upsertQuotaSnapshotTx(ctx, tx, q); err != nil {
				return err
			}
		}

		for _, conv := range bundle.Conversations {
			if err := upsertConversationTx(ctx, tx, conv); err != nil {
				return err
			}
		}
		for _, msg := range bundle.ConversationMessages {
			if err := insertConversationMessageIfMissingTx(ctx, tx, msg); err != nil {
				return err
			}
		}

		for _, sc := range bundle.Schedules {
			if err := upsertScheduleTx(ctx, tx, sc); err != nil {
				return err
			}
		}
		report.RestoredSchedules = len(bundle.Schedules)
		for _, occ := range bundle.ScheduleOccurrences {
			if err := upsertOccurrenceTx(ctx, tx, occ); err != nil {
				return err
			}
		}

		tasksWithSuspendedRuns := map[string]bool{}
		for _, r := range bundle.Runs {
			shouldSuspend := r.Status == "running" || r.Status == "checkpointing" || r.Status == "handoff" ||
				(r.Status == "queued" && pendingApprovalTasks[r.TaskID])
			if shouldSuspend {
				report.SuspendedHighRiskRuns = append(report.SuspendedHighRiskRuns, r.ID)
				tasksWithSuspendedRuns[r.TaskID] = true
				r.Status = "paused"
				msg := "Suspended during backup restore; awaiting explicit user confirmation to resume"
				r.Error = &msg
				r.UpdatedAt = nowISO
			}
			if err := upsertRunTx(ctx, tx, r, nowISO); err != nil {
				return err
			}
		}

		for _, t := range bundle.Tasks {
			needsSuspend := t.Status == "in_progress" || tasksWithSuspendedRuns[t.ID]
			if needsSuspend && t.Status != "approval" && t.Status != "done" && t.Status != "cancelled" {
				t.Status = "needs_user"
				t.NeedsAction = true
			} else if needsSuspend {
				t.NeedsAction = true
			}
			if err := upsertTaskTx(ctx, tx, t); err != nil {
				return err
			}
		}
		report.RestoredTasks = len(bundle.Tasks)

		for _, link := range bundle.TaskProjectLinks {
			if err := upsertTaskProjectLinkTx(ctx, tx, link); err != nil {
				return err
			}
		}
		for _, rr := range bundle.ReadReceipts {
			if err := upsertReadReceiptTx(ctx, tx, rr); err != nil {
				return err
			}
		}
		for _, h := range bundle.Handoffs {
			redCtx, _ := s.redactor.RedactHandoffContext(h.Context)
			h.Context = redCtx
			if err := upsertHandoffTx(ctx, tx, h, nowISO); err != nil {
				return err
			}
		}
		for _, apr := range bundle.Approvals {
			if err := upsertApprovalTx(ctx, tx, apr); err != nil {
				return err
			}
		}
		for _, aud := range bundle.AuditRecords {
			if err := insertAuditImmutableTx(ctx, tx, aud); err != nil {
				return err
			}
		}
		if _, err := restoreMemoriesTx(ctx, tx, bundle.BotMemories, bundle.MemoryLinkArchive, &report.Warnings); err != nil {
			return err
		}
		for _, art := range bundle.Artifacts {
			metaRaw, _ := json.Marshal(nonNilMap(art.Metadata))
			if _, err := tx.ExecContext(
				ctx,
				`INSERT OR IGNORE INTO artifacts (id, kind, mime_type, relative_path, byte_size, sha256, metadata, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				art.ID, art.Kind, art.MimeType, art.RelativePath, art.ByteSize, art.SHA256, string(metaRaw), art.CreatedAt,
			); err != nil {
				return err
			}
		}
		for _, ev := range bundle.Events {
			payloadRaw, _ := json.Marshal(nonNilMap(ev.Payload))
			execRes, err := tx.ExecContext(
				ctx,
				`INSERT OR IGNORE INTO domain_events (id, aggregate_type, aggregate_id, sequence, type, payload, occurred_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?)`,
				ev.ID, ev.AggregateType, ev.AggregateID, ev.Sequence, ev.Type, string(payloadRaw), ev.OccurredAt,
			)
			if err != nil {
				return err
			}
			if n, _ := execRes.RowsAffected(); n > 0 {
				report.RestoredEvents += int(n)
			}
		}
		return nil
	})
	if err != nil {
		return domain.RestoreReport{}, err
	}
	return report, nil
}

// GetArtifact fetches an artifact payload and metadata from st.Artifacts() or execution_artifacts.
func (s *Service) GetArtifact(ctx context.Context, artifactID string) (domain.ArtifactContent, error) {
	if s.st.Artifacts() != nil {
		data, rec, err := s.st.Artifacts().Read(ctx, artifactID)
		if err == nil && rec != nil {
			return domain.ArtifactContent{
				Record:  *rec,
				Content: data,
			}, nil
		}
		if err != nil {
			var nf *domain.NotFoundError
			if !errors.As(err, &nf) {
				return domain.ArtifactContent{}, err
			}
		}
	}

	var id, taskID, runID, kind, summary, content, createdAt string
	err := s.st.DB().QueryRowContext(
		ctx,
		"SELECT id, task_id, run_id, kind, summary, content, created_at FROM execution_artifacts WHERE id = ?",
		artifactID,
	).Scan(&id, &taskID, &runID, &kind, &summary, &content, &createdAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ArtifactContent{}, domain.NewNotFoundError("artifact %q not found", artifactID)
	}
	if err != nil {
		return domain.ArtifactContent{}, fmt.Errorf("query execution artifact %q: %w", artifactID, err)
	}

	mime := "text/plain; charset=utf-8"
	if kind == "handoff_context" {
		mime = "application/json; charset=utf-8"
	}
	return domain.ArtifactContent{
		Record: domain.ArtifactRecord{
			ID:           id,
			Kind:         kind,
			MimeType:     mime,
			RelativePath: id,
			ByteSize:     int64(len(content)),
			Metadata: map[string]any{
				"taskId":  taskID,
				"runId":   runID,
				"summary": summary,
			},
			CreatedAt: createdAt,
		},
		Content: []byte(content),
	}, nil
}

// --- Helpers & Projections ---

func applyProjectedEventTx(ctx context.Context, tx *sql.Tx, ev domain.DomainEvent) error {
	payload := ev.Payload
	if payload == nil {
		payload = map[string]any{}
	}
	switch ev.Type {
	case "project.confirmed", "project.saved", "project.updated", "project.marked_missing", "project_candidate.confirmed":
		raw, ok := payload["project"]
		if !ok || raw == nil {
			return nil
		}
		var proj domain.ProjectInstance
		if err := decodeInto(raw, &proj); err == nil && proj.ID != "" {
			return upsertProjectTx(ctx, tx, proj, ev.OccurredAt)
		}
	case "project.health_observed", "project_health.checked":
		raw, ok := payload["observation"]
		if !ok || raw == nil {
			return nil
		}
		var obs domain.ProjectHealthObservation
		if err := decodeInto(raw, &obs); err == nil && obs.ProjectID != "" {
			summary := obs.HealthStatus
			if obs.Summary != nil && *obs.Summary != "" {
				summary = *obs.Summary
			} else if obs.LastError != nil && *obs.LastError != "" {
				summary = *obs.LastError
			}
			_, err := tx.ExecContext(
				ctx,
				"UPDATE projects SET health_status = ?, health_source = ?, health_summary = ?, health_observed_at = ? WHERE id = ?",
				obs.HealthStatus, obs.Source, summary, obs.ObservedAt, obs.ProjectID,
			)
			return err
		}
	case "task.created":
		raw, ok := payload["task"]
		if !ok || raw == nil {
			return nil
		}
		var task domain.Task
		if err := decodeInto(raw, &task); err == nil && task.ID != "" {
			if err := upsertTaskTx(ctx, tx, task); err != nil {
				return err
			}
			if task.PrimaryProjectID != nil && *task.PrimaryProjectID != "" {
				return upsertTaskProjectLinkTx(ctx, tx, domain.TaskProjectLink{
					TaskID:       task.ID,
					ProjectID:    *task.PrimaryProjectID,
					Relation:     "primary",
					DisplayOrder: 0,
				})
			}
		}
	case "task.status_changed":
		toStatus, _ := payload["to"].(string)
		if toStatus == "" {
			toStatus, _ = payload["status"].(string)
		}
		if toStatus == "" {
			return nil
		}
		cur, err := getTaskTx(ctx, tx, ev.AggregateID)
		if err != nil || cur == nil {
			return err
		}
		needsAction := toStatus == "needs_user" || toStatus == "approval" || toStatus == "blocked" || toStatus == "failed"
		if na, ok := payload["needsAction"].(bool); ok {
			needsAction = na
		}
		updatedAt := ev.OccurredAt
		if ua, ok := payload["updatedAt"].(string); ok && ua != "" {
			updatedAt = ua
		}
		var completedAt *string
		if ca, ok := payload["completedAt"].(string); ok && ca != "" {
			completedAt = &ca
		} else if toStatus == "done" || toStatus == "cancelled" {
			c := ev.OccurredAt
			completedAt = &c
		}
		cur.Status = toStatus
		cur.NeedsAction = needsAction
		cur.UpdatedAt = updatedAt
		cur.CompletedAt = completedAt
		return upsertTaskTx(ctx, tx, *cur)
	case "task.routed":
		cur, err := getTaskTx(ctx, tx, ev.AggregateID)
		if err != nil || cur == nil {
			return err
		}
		if pid, ok := payload["projectId"].(string); ok && pid != "" {
			cur.Scope = "project"
			cur.PrimaryProjectID = &pid
		}
		if bid, ok := payload["assignedBotId"].(string); ok && bid != "" {
			cur.AssignedBotID = &bid
		}
		if cur.Status == "needs_user" {
			cur.Status = "queued"
			cur.NeedsAction = false
		}
		cur.UpdatedAt = ev.OccurredAt
		if err := upsertTaskTx(ctx, tx, *cur); err != nil {
			return err
		}
		if cur.PrimaryProjectID != nil && *cur.PrimaryProjectID != "" {
			return upsertTaskProjectLinkTx(ctx, tx, domain.TaskProjectLink{
				TaskID:       cur.ID,
				ProjectID:    *cur.PrimaryProjectID,
				Relation:     "primary",
				DisplayOrder: 0,
			})
		}
	case "task.archived":
		cur, err := getTaskTx(ctx, tx, ev.AggregateID)
		if err != nil || cur == nil {
			return err
		}
		archivedAt := ev.OccurredAt
		if aa, ok := payload["archivedAt"].(string); ok && aa != "" {
			archivedAt = aa
		}
		cur.ArchivedAt = &archivedAt
		cur.UpdatedAt = archivedAt
		return upsertTaskTx(ctx, tx, *cur)
	case "task.project_linked":
		pid, _ := payload["projectId"].(string)
		if pid == "" {
			return nil
		}
		tid := ev.AggregateID
		if v, ok := payload["taskId"].(string); ok && v != "" {
			tid = v
		}
		rel := "child"
		if v, ok := payload["relation"].(string); ok && v != "" {
			rel = v
		}
		order := 0
		if v, ok := payload["displayOrder"].(float64); ok {
			order = int(v)
		}
		return upsertTaskProjectLinkTx(ctx, tx, domain.TaskProjectLink{
			TaskID:       tid,
			ProjectID:    pid,
			Relation:     rel,
			DisplayOrder: order,
		})
	case "task.read_receipt_recorded":
		tid := ev.AggregateID
		if v, ok := payload["taskId"].(string); ok && v != "" {
			tid = v
		}
		cur, err := getTaskTx(ctx, tx, tid)
		if err != nil || cur == nil {
			return err
		}
		uid := defaultUserID
		if v, ok := payload["userId"].(string); ok && v != "" {
			uid = v
		}
		rat := ev.OccurredAt
		if v, ok := payload["readAt"].(string); ok && v != "" {
			rat = v
		}
		return upsertReadReceiptTx(ctx, tx, domain.TaskReadReceipt{TaskID: tid, UserID: uid, ReadAt: rat})
	case "run.saved":
		raw, ok := payload["run"]
		if !ok || raw == nil {
			return nil
		}
		var r domain.Run
		if err := decodeInto(raw, &r); err == nil && r.ID != "" {
			return upsertRunTx(ctx, tx, r, ev.OccurredAt)
		}
	case "handoff.created", "handoff.updated":
		raw, ok := payload["handoff"]
		if !ok || raw == nil {
			return nil
		}
		var h domain.HandoffRecord
		if err := decodeInto(raw, &h); err == nil && h.ID != "" {
			return upsertHandoffTx(ctx, tx, h, ev.OccurredAt)
		}
	case "approval.requested", "approval.decided":
		raw, ok := payload["approval"]
		if !ok || raw == nil {
			return nil
		}
		var apr domain.ApprovalRequest
		if err := decodeInto(raw, &apr); err == nil && apr.ID != "" {
			return upsertApprovalTx(ctx, tx, apr)
		}
	}
	return nil
}

func decodeInto(src any, dst any) error {
	b, err := json.Marshal(src)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, dst)
}

func isExistingDir(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func inspectGitRemoteSafe(ctx context.Context, dirPath string) string {
	tCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	cmd := exec.CommandContext(tCtx, "git", "-C", dirPath, "config", "--get", "remote.origin.url")
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_OPTIONAL_LOCKS=0")
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func (s *Service) getBot(ctx context.Context, botID string) (*domain.BotProfile, error) {
	var b domain.BotProfile
	var enabled int
	var permMode sql.NullString
	err := s.st.DB().QueryRowContext(
		ctx,
		"SELECT id, name, role, enabled, permission_mode FROM bots WHERE id = ?",
		botID,
	).Scan(&b.ID, &b.Name, &b.Role, &enabled, &permMode)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	b.Enabled = enabled == 1
	if permMode.Valid {
		b.PermissionMode = permMode.String
	}
	return &b, nil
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

func getApprovalTx(ctx context.Context, tx *sql.Tx, approvalID string) (*domain.ApprovalRequest, error) {
	row := tx.QueryRowContext(
		ctx,
		`SELECT id, task_id, run_id, conversation_id, project_id, worktree_id, bot_id,
			provider, account_id, model, actor, action, risk_level, status, summary,
			request_payload, untrusted_source, decided_by, decision_note, decided_at,
			created_at, updated_at
		 FROM approvals WHERE id = ?`,
		approvalID,
	)
	a, err := scanApproval(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &a, nil
}

func upsertApprovalTx(ctx context.Context, tx *sql.Tx, a domain.ApprovalRequest) error {
	payloadRaw, err := json.Marshal(nonNilMap(a.RequestPayload))
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(
		ctx,
		`INSERT INTO approvals (
			id, task_id, run_id, conversation_id, project_id, worktree_id, bot_id,
			provider, account_id, model, actor, action, risk_level, status, summary,
			request_payload, untrusted_source, decided_by, decision_note, decided_at,
			created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			status = excluded.status,
			decided_by = excluded.decided_by,
			decision_note = excluded.decision_note,
			decided_at = excluded.decided_at,
			updated_at = excluded.updated_at`,
		a.ID, a.TaskID, nullStrPtr(a.RunID), nullStrPtr(a.ConversationID), nullStrPtr(a.ProjectID),
		nullStrPtr(a.WorktreeID), nullStrPtr(a.BotID), nullStrPtr(a.Provider), nullStrPtr(a.AccountID),
		nullStrPtr(a.Model), a.Actor, a.Action, a.RiskLevel, a.Status, a.Summary,
		string(payloadRaw), boolInt(a.UntrustedSource), nullStrPtr(a.DecidedBy), nullStrPtr(a.DecisionNote),
		nullStrPtr(a.DecidedAt), a.CreatedAt, a.UpdatedAt,
	)
	return err
}

func insertAuditImmutableTx(ctx context.Context, tx *sql.Tx, r domain.AuditRecord) error {
	toolsRaw, _ := json.Marshal(nonNilStrings(r.ToolCalls))
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO audit_records (
			id, actor, bot_id, agent, project_id, worktree_id, provider, account_id, model,
			action, original_request, approved_by, approved_at, tool_calls, result, error,
			task_id, run_id, handoff_id, approval_id, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO NOTHING`,
		r.ID, r.Actor, nullStrPtr(r.BotID), nullStrPtr(r.Agent), nullStrPtr(r.ProjectID),
		nullStrPtr(r.WorktreeID), nullStrPtr(r.Provider), nullStrPtr(r.AccountID), nullStrPtr(r.Model),
		r.Action, nullStrPtr(r.OriginalRequest), nullStrPtr(r.ApprovedBy), nullStrPtr(r.ApprovedAt),
		string(toolsRaw), nullStrPtr(r.Result), nullStrPtr(r.Error), nullStrPtr(r.TaskID),
		nullStrPtr(r.RunID), nullStrPtr(r.HandoffID), nullStrPtr(r.ApprovalID), r.CreatedAt,
	)
	return err
}

func insertAuditImmutableTxOrDB(ctx context.Context, db *sql.DB, r domain.AuditRecord) error {
	toolsRaw, _ := json.Marshal(nonNilStrings(r.ToolCalls))
	_, err := db.ExecContext(
		ctx,
		`INSERT INTO audit_records (
			id, actor, bot_id, agent, project_id, worktree_id, provider, account_id, model,
			action, original_request, approved_by, approved_at, tool_calls, result, error,
			task_id, run_id, handoff_id, approval_id, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO NOTHING`,
		r.ID, r.Actor, nullStrPtr(r.BotID), nullStrPtr(r.Agent), nullStrPtr(r.ProjectID),
		nullStrPtr(r.WorktreeID), nullStrPtr(r.Provider), nullStrPtr(r.AccountID), nullStrPtr(r.Model),
		r.Action, nullStrPtr(r.OriginalRequest), nullStrPtr(r.ApprovedBy), nullStrPtr(r.ApprovedAt),
		string(toolsRaw), nullStrPtr(r.Result), nullStrPtr(r.Error), nullStrPtr(r.TaskID),
		nullStrPtr(r.RunID), nullStrPtr(r.HandoffID), nullStrPtr(r.ApprovalID), r.CreatedAt,
	)
	return err
}

func upsertBotMemoryTx(ctx context.Context, tx *sql.Tx, m *domain.BotMemoryEntry) error {
	var content any
	if m.Content != "" {
		content = m.Content
	}
	createdBy := m.CreatedBy
	if createdBy == "" {
		createdBy = "system"
	}
	category := m.Category
	if category == "" {
		category = "fact"
	}
	status := m.Status
	if status == "" {
		status = "active"
	}
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO bot_memories (
			id, bot_id, owner_id, scope, project_id, task_id, conversation_id, category, recall_mode, summary,
			source_ref, content_ref, content, created_by, user_locked, status, supersedes_memory_id,
			created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			scope = excluded.scope,
			category = excluded.category,
			recall_mode = excluded.recall_mode,
			summary = excluded.summary,
			source_ref = excluded.source_ref,
			content_ref = excluded.content_ref,
			content = excluded.content,
			user_locked = excluded.user_locked,
			status = excluded.status,
			supersedes_memory_id = excluded.supersedes_memory_id,
			updated_at = excluded.updated_at`,
		m.ID, m.BotID, nonEmptyStr(m.OwnerID, "local"), m.Scope, nullStrPtr(m.ProjectID), nullStrPtr(m.TaskID),
		nullStrPtr(m.ConversationID), category, m.RecallMode.OrAuto(), m.Summary, m.SourceRef, m.ContentRef, content,
		createdBy, boolInt(m.UserLocked), status, nullStrPtr(m.SupersedesMemoryID),
		m.CreatedAt, m.UpdatedAt,
	)
	if err != nil {
		return err
	}
	if err := store.SyncMemoryLinksTx(ctx, tx, m); err != nil {
		return err
	}
	if execution.ContainsPlaintextSecret(strings.Join(m.Topics, "\n")) {
		return &domain.PlaintextSecretError{Message: "Rejected memory topic: plaintext secret detected"}
	}
	return nil
}

func upsertProjectTx(ctx context.Context, tx *sql.Tx, p domain.ProjectInstance, fallbackNow string) error {
	stableKey := p.StableKey
	if stableKey == "" {
		stableKey = p.HostID + ":" + p.RealPath
		if p.GitCommonDir != nil && *p.GitCommonDir != "" {
			stableKey += ":" + *p.GitCommonDir
		}
	}
	createdAt := p.CreatedAt
	if createdAt == "" {
		createdAt = fallbackNow
	}
	updatedAt := p.UpdatedAt
	if updatedAt == "" {
		updatedAt = fallbackNow
	}
	healthStatus := p.HealthStatus
	if healthStatus == "" {
		healthStatus = "unknown"
	}
	derivedRaw, _ := json.Marshal(nonNilStrings(p.DerivedTags))
	userTagsRaw, _ := json.Marshal(nonNilStrings(p.UserTags))
	aliasesRaw, _ := json.Marshal(nonNilStrings(p.Aliases))

	if _, err := tx.ExecContext(
		ctx,
		`INSERT INTO projects (
			id, root_group_id, host_id, stable_key, name, real_path, workspace_root, git_common_dir,
			remote_url, default_branch, scan_fingerprint, kind, derived_tags, user_tags, aliases,
			logo_ref, user_logo_ref, logo_artifact_id, status, health_status, health_source,
			health_summary, health_observed_at, last_seen_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			real_path = excluded.real_path,
			remote_url = excluded.remote_url,
			status = excluded.status,
			health_status = excluded.health_status,
			health_source = excluded.health_source,
			health_summary = excluded.health_summary,
			health_observed_at = excluded.health_observed_at,
			derived_tags = excluded.derived_tags,
			user_tags = excluded.user_tags,
			aliases = excluded.aliases,
			updated_at = excluded.updated_at`,
		p.ID, p.RootGroupID, p.HostID, stableKey, p.Name, p.RealPath, p.WorkspaceRoot, nullStrPtr(p.GitCommonDir),
		nullStrPtr(p.RemoteURL), nullStrPtr(p.DefaultBranch), p.ScanFingerprint, p.Kind,
		string(derivedRaw), string(userTagsRaw), string(aliasesRaw),
		nullStrPtr(p.LogoRef), nullStrPtr(p.UserLogoRef), nullStrPtr(p.LogoArtifactID),
		p.Status, healthStatus, nullStrPtr(p.HealthSource), nullStrPtr(p.HealthSummary),
		nullStrPtr(p.HealthObservedAt), nullStrPtr(p.LastSeenAt), createdAt, updatedAt,
	); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM project_tags WHERE project_id = ?", p.ID); err != nil {
		return err
	}
	for _, t := range p.DerivedTags {
		if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO project_tags (project_id, tag, source) VALUES (?, ?, 'derived')", p.ID, t); err != nil {
			return err
		}
	}
	for _, t := range p.UserTags {
		if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO project_tags (project_id, tag, source) VALUES (?, ?, 'user')", p.ID, t); err != nil {
			return err
		}
	}
	return nil
}

func upsertTaskTx(ctx context.Context, tx *sql.Tx, t domain.Task) error {
	metaRaw, _ := json.Marshal(nonNilMap(t.Metadata))
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO tasks (
			id, title, description, scope, primary_project_id, parent_task_id, source_conversation_id,
			schedule_id, occurrence_id, assigned_bot_id, source, status, needs_action, priority,
			archived_at, metadata, created_at, updated_at, completed_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			title = excluded.title,
			description = excluded.description,
			scope = excluded.scope,
			primary_project_id = excluded.primary_project_id,
			parent_task_id = excluded.parent_task_id,
			source_conversation_id = excluded.source_conversation_id,
			schedule_id = excluded.schedule_id,
			occurrence_id = excluded.occurrence_id,
			assigned_bot_id = excluded.assigned_bot_id,
			status = excluded.status,
			needs_action = excluded.needs_action,
			priority = excluded.priority,
			archived_at = excluded.archived_at,
			metadata = excluded.metadata,
			updated_at = excluded.updated_at,
			completed_at = excluded.completed_at`,
		t.ID, t.Title, t.Description, t.Scope, nullStrPtr(t.PrimaryProjectID),
		nullStrPtr(t.ParentTaskID), nullStrPtr(t.SourceConversationID), nullStrPtr(t.ScheduleID),
		nullStrPtr(t.OccurrenceID), nullStrPtr(t.AssignedBotID), t.Source, t.Status,
		boolInt(t.NeedsAction), t.Priority, nullStrPtr(t.ArchivedAt), string(metaRaw),
		t.CreatedAt, t.UpdatedAt, nullStrPtr(t.CompletedAt),
	)
	return err
}

func upsertTaskProjectLinkTx(ctx context.Context, tx *sql.Tx, l domain.TaskProjectLink) error {
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO task_project_links (task_id, project_id, relation, display_order)
		 VALUES (?, ?, ?, ?)
		 ON CONFLICT(task_id, project_id, relation) DO UPDATE SET display_order = excluded.display_order`,
		l.TaskID, l.ProjectID, l.Relation, l.DisplayOrder,
	)
	return err
}

func upsertReadReceiptTx(ctx context.Context, tx *sql.Tx, rr domain.TaskReadReceipt) error {
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO read_receipts (task_id, user_id, read_at)
		 VALUES (?, ?, ?)
		 ON CONFLICT(task_id, user_id) DO UPDATE SET read_at = excluded.read_at`,
		rr.TaskID, rr.UserID, rr.ReadAt,
	)
	return err
}

func upsertRunTx(ctx context.Context, tx *sql.Tx, r domain.Run, fallbackNow string) error {
	createdAt := r.CreatedAt
	if createdAt == "" {
		createdAt = fallbackNow
	}
	updatedAt := r.UpdatedAt
	if updatedAt == "" {
		updatedAt = fallbackNow
	}
	metricsRaw, _ := json.Marshal(nonNilMap(r.Metrics))
	var estCost any
	if r.EstimatedCost != nil {
		estCost = *r.EstimatedCost
	}
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO runs (
			id, task_id, conversation_id, provider, account_id, model, native_session_id,
			worktree_id, status, continues_run_id, started_at, completed_at, project_id,
			request_id, error, error_code, estimated_cost, tool_call_count, changed_files_count,
			metrics, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			status = excluded.status,
			native_session_id = excluded.native_session_id,
			started_at = excluded.started_at,
			completed_at = excluded.completed_at,
			error = excluded.error,
			error_code = excluded.error_code,
			updated_at = excluded.updated_at`,
		r.ID, r.TaskID, nullStrPtr(r.ConversationID), r.Provider, r.AccountID, r.Model,
		nullStrPtr(r.NativeSessionID), nullStrPtr(r.WorktreeID), r.Status, nullStrPtr(r.ContinuesRunID),
		nullStrPtr(r.StartedAt), nullStrPtr(r.CompletedAt), nullStrPtr(r.ProjectID), nullStrPtr(r.RequestID),
		nullStrPtr(r.Error), nullStrPtr(r.ErrorCode), estCost, r.ToolCallCount, r.ChangedFilesCount,
		string(metricsRaw), createdAt, updatedAt,
	)
	return err
}

func upsertHandoffTx(ctx context.Context, tx *sql.Tx, h domain.HandoffRecord, fallbackNow string) error {
	ctxRaw, _ := json.Marshal(h.Context)
	reqID := h.ID
	if h.HandoffRequestID != nil && *h.HandoffRequestID != "" {
		reqID = *h.HandoffRequestID
	}
	convID := ""
	if h.ConversationID != nil {
		convID = *h.ConversationID
	}
	updatedAt := h.UpdatedAt
	if updatedAt == "" {
		updatedAt = fallbackNow
	}
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO handoffs (
			id, handoff_request_id, task_id, conversation_id, source_run_id, target_run_id,
			source_provider, target_provider, source_account_id, target_account_id, target_model,
			mode, trigger, status, reason, context_artifact_id, context, context_json, error,
			created_at, updated_at, completed_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			target_run_id = excluded.target_run_id,
			status = excluded.status,
			error = excluded.error,
			updated_at = excluded.updated_at,
			completed_at = excluded.completed_at`,
		h.ID, reqID, h.TaskID, convID, h.SourceRunID, nullStrPtr(h.TargetRunID),
		h.SourceProvider, h.TargetProvider, h.SourceAccountID, nullStrPtr(h.TargetAccountID),
		nullStrPtr(h.TargetModel), h.Mode, h.Trigger, h.Status, nullStrPtr(h.Reason),
		nullStrPtr(h.ContextArtifactID), string(ctxRaw), string(ctxRaw), nullStrPtr(h.Error),
		h.CreatedAt, updatedAt, nullStrPtr(h.CompletedAt),
	)
	return err
}

func upsertRootGroupTx(ctx context.Context, tx *sql.Tx, rg domain.ProjectRootGroup, fallbackNow string) error {
	incRaw, _ := json.Marshal(nonNilStrings(rg.IncludePatterns))
	excRaw, _ := json.Marshal(nonNilStrings(rg.ExcludePatterns))
	createdAt := rg.CreatedAt
	if createdAt == "" {
		createdAt = fallbackNow
	}
	updatedAt := rg.UpdatedAt
	if updatedAt == "" {
		updatedAt = fallbackNow
	}
	scanMode := rg.ScanMode
	if scanMode == "" {
		scanMode = "manual_review_then_incremental"
	}
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO project_root_groups (
			id, name, host_id, path, max_depth, include_patterns, exclude_patterns,
			scan_mode, status, last_scan_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			path = excluded.path,
			max_depth = excluded.max_depth,
			status = excluded.status,
			last_scan_at = excluded.last_scan_at,
			updated_at = excluded.updated_at`,
		rg.ID, rg.Name, rg.HostID, rg.Path, rg.MaxDepth, string(incRaw), string(excRaw),
		scanMode, rg.Status, nullStrPtr(rg.LastScanAt), createdAt, updatedAt,
	)
	return err
}

func upsertCandidateTx(ctx context.Context, tx *sql.Tx, c domain.ProjectCandidate) error {
	evRaw, _ := json.Marshal(c.Evidence)
	tagsRaw, _ := json.Marshal(nonNilStrings(c.DerivedTags))
	logosRaw, _ := json.Marshal(c.LogoCandidates)
	var name any
	if c.Name != "" {
		name = c.Name
	}
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO project_candidates (
			id, root_group_id, name, real_path, workspace_root, kind, project_kind, confidence,
			evidence, derived_tags, review_state, fingerprint, git_common_dir, remote_url,
			default_branch, logo_ref, logo_candidates, discovered_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			review_state = excluded.review_state,
			confidence = excluded.confidence,
			fingerprint = excluded.fingerprint`,
		c.ID, c.RootGroupID, name, c.RealPath, c.WorkspaceRoot, c.Kind, c.ProjectKind,
		c.Confidence, string(evRaw), string(tagsRaw), c.ReviewState, c.Fingerprint,
		nullStrPtr(c.GitCommonDir), nullStrPtr(c.RemoteURL), nullStrPtr(c.DefaultBranch),
		nullStrPtr(c.LogoRef), string(logosRaw), c.DiscoveredAt,
	)
	return err
}

func insertProjectHealthTx(ctx context.Context, tx *sql.Tx, ph domain.ProjectHealthObservation) error {
	id := ph.ID
	if id == "" {
		id = newID("ph")
	}
	metaRaw, _ := json.Marshal(nonNilMap(ph.Metadata))
	_, err := tx.ExecContext(
		ctx,
		`INSERT OR IGNORE INTO project_health (id, project_id, source, health_status, observed_at, last_error, details_ref, summary, metadata)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, ph.ProjectID, ph.Source, ph.HealthStatus, ph.ObservedAt, nullStrPtr(ph.LastError),
		nullStrPtr(ph.DetailsRef), nullStrPtr(ph.Summary), string(metaRaw),
	)
	return err
}

func upsertBotTx(ctx context.Context, tx *sql.Tx, b domain.BotProfile, nowISO string) error {
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO bots (
			id, name, role, enabled, avatar, description, policy_ref, tags, capabilities,
			provider, model, allowed_root_group_ids, allowed_tags, tool_whitelist, skills,
			permission_mode, trigger_statuses, fallback_bot_id, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			role = excluded.role,
			enabled = excluded.enabled,
			permission_mode = excluded.permission_mode,
			updated_at = excluded.updated_at`,
		b.ID, b.Name, b.Role, boolInt(b.Enabled), nullStrPtr(b.Avatar), nullIfEmpty(b.Description),
		nullStrPtr(b.PolicyRef), mustJSON(nonNilStrings(b.Tags)), mustJSON(nonNilStrings(b.Capabilities)),
		nullIfEmpty(b.Provider), nullIfEmpty(b.Model), mustJSON(nonNilStrings(b.AllowedRootGroupIDs)),
		mustJSON(nonNilStrings(b.AllowedTags)), mustJSON(nonNilStrings(b.ToolWhitelist)),
		mustJSON(nonNilStrings(b.Skills)), nullIfEmpty(b.PermissionMode),
		mustJSON(nonNilStrings(b.TriggerStatuses)), nullStrPtr(b.FallbackBotID), nowISO, nowISO,
	)
	return err
}

func upsertAccountTx(ctx context.Context, tx *sql.Tx, a domain.AgentAccount, fallbackNow string) error {
	hostID := a.HostID
	if hostID == "" {
		hostID = "local"
	}
	health := a.Health
	if health == "" {
		health = "healthy"
	}
	maxRuns := a.MaxConcurrentRuns
	if maxRuns < 1 {
		maxRuns = 1
	}
	createdAt := a.CreatedAt
	if createdAt == "" {
		createdAt = fallbackNow
	}
	updatedAt := a.UpdatedAt
	if updatedAt == "" {
		updatedAt = fallbackNow
	}
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO accounts (
			id, provider, display_name, credential_ref, host_id, enabled, health,
			max_concurrent_runs, models_json, priority, last_health_check_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			provider = excluded.provider,
			display_name = excluded.display_name,
			credential_ref = excluded.credential_ref,
			enabled = excluded.enabled,
			health = excluded.health,
			max_concurrent_runs = excluded.max_concurrent_runs,
			models_json = excluded.models_json,
			priority = excluded.priority,
			updated_at = excluded.updated_at`,
		a.ID, a.Provider, a.DisplayName, a.CredentialRef, hostID, boolInt(a.Enabled), health,
		maxRuns, mustJSON(nonNilStrings(a.Models)), a.Priority, nullStrPtr(a.LastHealthCheckAt), createdAt, updatedAt,
	)
	return err
}

func upsertQuotaSnapshotTx(ctx context.Context, tx *sql.Tx, q domain.QuotaSnapshot) error {
	id := q.ID
	if id == "" {
		id = newID("qsnap")
	}
	var rem any
	if q.Remaining != nil {
		rem = *q.Remaining
	}
	_, err := tx.ExecContext(
		ctx,
		`INSERT OR IGNORE INTO quota_snapshots (id, account_id, provider, model, window, remaining, reset_at, observed_at, confidence)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, q.AccountID, q.Provider, nullStrPtr(q.Model), q.Window, rem, nullStrPtr(q.ResetAt), q.ObservedAt, q.Confidence,
	)
	return err
}

func upsertConversationTx(ctx context.Context, tx *sql.Tx, c domain.Conversation) error {
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO conversations (id, bot_id, title, scope, project_id, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET title = excluded.title, bot_id = excluded.bot_id, updated_at = excluded.updated_at`,
		c.ID, nullStrPtr(c.BotID), c.Title, c.Scope, nullStrPtr(c.ProjectID), c.CreatedAt, c.UpdatedAt,
	)
	return err
}

func insertConversationMessageIfMissingTx(ctx context.Context, tx *sql.Tx, m domain.ConversationMessage) error {
	metaRaw, _ := json.Marshal(nonNilMap(m.Metadata))
	_, err := tx.ExecContext(
		ctx,
		`INSERT OR IGNORE INTO conversation_messages (
			id, conversation_id, sequence, sender_type, sender_id, target_bot_id, source_conversation_id,
			linked_subconversation_id, task_id, run_id, handoff_id, approval_id, kind, content_ref,
			content, metadata, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		m.ID, m.ConversationID, m.Sequence, m.SenderType, m.SenderID, nullStrPtr(m.TargetBotID),
		nullStrPtr(m.SourceConversationID), nullStrPtr(m.LinkedSubconversationID), nullStrPtr(m.TaskID),
		nullStrPtr(m.RunID), nullStrPtr(m.HandoffID), nullStrPtr(m.ApprovalID), m.Kind, m.ContentRef,
		nullIfEmpty(m.Content), string(metaRaw), m.CreatedAt,
	)
	return err
}

func upsertScheduleTx(ctx context.Context, tx *sql.Tx, sc domain.Schedule) error {
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO schedules (
			id, name, prompt_template, cron, timezone, enabled, target_scope,
			target_project_ids, bot_id, concurrency_policy, misfire_policy,
			max_active_occurrences, next_run_at, last_run_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			prompt_template = excluded.prompt_template,
			cron = excluded.cron,
			timezone = excluded.timezone,
			enabled = excluded.enabled,
			target_scope = excluded.target_scope,
			target_project_ids = excluded.target_project_ids,
			bot_id = excluded.bot_id,
			concurrency_policy = excluded.concurrency_policy,
			misfire_policy = excluded.misfire_policy,
			max_active_occurrences = excluded.max_active_occurrences,
			next_run_at = excluded.next_run_at,
			last_run_at = excluded.last_run_at,
			updated_at = excluded.updated_at`,
		sc.ID, sc.Name, sc.PromptTemplate, sc.Cron, sc.Timezone, boolInt(sc.Enabled), sc.TargetScope,
		mustJSON(nonNilStrings(sc.TargetProjectIDs)), sc.BotID, sc.ConcurrencyPolicy, sc.MisfirePolicy,
		sc.MaxActiveOccurrences, nullStrPtr(sc.NextRunAt), nullStrPtr(sc.LastRunAt), sc.CreatedAt, sc.UpdatedAt,
	)
	return err
}

func upsertOccurrenceTx(ctx context.Context, tx *sql.Tx, occ domain.ScheduleOccurrence) error {
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO schedule_occurrences (
			id, schedule_id, dedupe_key, root_task_id, scheduled_at, started_at, completed_at, status, error
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			started_at = excluded.started_at,
			completed_at = excluded.completed_at,
			status = excluded.status,
			error = excluded.error`,
		occ.ID, occ.ScheduleID, occ.DedupeKey, occ.RootTaskID, occ.ScheduledAt,
		nullStrPtr(occ.StartedAt), nullStrPtr(occ.CompletedAt), occ.Status, nullStrPtr(occ.Error),
	)
	return err
}

// --- Export list queries ---

func listAllRootGroups(ctx context.Context, db *sql.DB) ([]domain.ProjectRootGroup, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, name, host_id, path, max_depth, include_patterns, exclude_patterns, scan_mode, status, last_scan_at, created_at, updated_at FROM project_root_groups ORDER BY name ASC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.ProjectRootGroup{}
	for rows.Next() {
		var rg domain.ProjectRootGroup
		var incRaw, excRaw string
		var lastScan sql.NullString
		if err := rows.Scan(&rg.ID, &rg.Name, &rg.HostID, &rg.Path, &rg.MaxDepth, &incRaw, &excRaw, &rg.ScanMode, &rg.Status, &lastScan, &rg.CreatedAt, &rg.UpdatedAt); err != nil {
			return nil, err
		}
		rg.LastScanAt = scanNullStr(lastScan)
		rg.IncludePatterns = parseJSONStrings(incRaw)
		rg.ExcludePatterns = parseJSONStrings(excRaw)
		out = append(out, rg)
	}
	return out, rows.Err()
}

func listAllCandidates(ctx context.Context, db *sql.DB) ([]domain.ProjectCandidate, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, root_group_id, name, real_path, workspace_root, kind, project_kind, confidence, evidence, derived_tags, review_state, fingerprint, git_common_dir, remote_url, default_branch, logo_ref, logo_candidates, discovered_at FROM project_candidates ORDER BY discovered_at DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.ProjectCandidate{}
	for rows.Next() {
		var c domain.ProjectCandidate
		var name, gitDir, remote, branch, logo sql.NullString
		var evRaw, tagsRaw, logosRaw string
		if err := rows.Scan(&c.ID, &c.RootGroupID, &name, &c.RealPath, &c.WorkspaceRoot, &c.Kind, &c.ProjectKind, &c.Confidence, &evRaw, &tagsRaw, &c.ReviewState, &c.Fingerprint, &gitDir, &remote, &branch, &logo, &logosRaw, &c.DiscoveredAt); err != nil {
			return nil, err
		}
		if name.Valid {
			c.Name = name.String
		}
		c.GitCommonDir = scanNullStr(gitDir)
		c.RemoteURL = scanNullStr(remote)
		c.DefaultBranch = scanNullStr(branch)
		c.LogoRef = scanNullStr(logo)
		c.DerivedTags = parseJSONStrings(tagsRaw)
		c.Evidence = []domain.DetectionEvidence{}
		_ = json.Unmarshal([]byte(evRaw), &c.Evidence)
		c.LogoCandidates = []domain.LogoCandidate{}
		_ = json.Unmarshal([]byte(logosRaw), &c.LogoCandidates)
		out = append(out, c)
	}
	return out, rows.Err()
}

func listAllProjects(ctx context.Context, db *sql.DB) ([]domain.ProjectInstance, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, root_group_id, host_id, stable_key, name, real_path, workspace_root, git_common_dir, remote_url, default_branch, scan_fingerprint, kind, derived_tags, user_tags, aliases, logo_ref, user_logo_ref, logo_artifact_id, status, health_status, health_source, health_summary, health_observed_at, last_seen_at, created_at, updated_at FROM projects ORDER BY name ASC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.ProjectInstance{}
	for rows.Next() {
		var p domain.ProjectInstance
		var gitDir, remote, branch, logo, uLogo, logoArt, hSrc, hSum, hObs, lastSeen sql.NullString
		var derivedRaw, userTagsRaw, aliasesRaw string
		if err := rows.Scan(&p.ID, &p.RootGroupID, &p.HostID, &p.StableKey, &p.Name, &p.RealPath, &p.WorkspaceRoot, &gitDir, &remote, &branch, &p.ScanFingerprint, &p.Kind, &derivedRaw, &userTagsRaw, &aliasesRaw, &logo, &uLogo, &logoArt, &p.Status, &p.HealthStatus, &hSrc, &hSum, &hObs, &lastSeen, &p.CreatedAt, &p.UpdatedAt); err != nil {
			return nil, err
		}
		p.GitCommonDir = scanNullStr(gitDir)
		p.RemoteURL = scanNullStr(remote)
		p.DefaultBranch = scanNullStr(branch)
		p.LogoRef = scanNullStr(logo)
		p.UserLogoRef = scanNullStr(uLogo)
		p.LogoArtifactID = scanNullStr(logoArt)
		p.HealthSource = scanNullStr(hSrc)
		p.HealthSummary = scanNullStr(hSum)
		p.HealthObservedAt = scanNullStr(hObs)
		p.LastSeenAt = scanNullStr(lastSeen)
		p.DerivedTags = parseJSONStrings(derivedRaw)
		p.UserTags = parseJSONStrings(userTagsRaw)
		p.Aliases = parseJSONStrings(aliasesRaw)
		out = append(out, p)
	}
	return out, rows.Err()
}

func listAllProjectHealth(ctx context.Context, db *sql.DB) ([]domain.ProjectHealthObservation, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, project_id, source, health_status, observed_at, last_error, details_ref, summary, metadata FROM project_health ORDER BY observed_at DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.ProjectHealthObservation{}
	for rows.Next() {
		var ph domain.ProjectHealthObservation
		var lastErr, detailsRef, summary, metaRaw sql.NullString
		if err := rows.Scan(&ph.ID, &ph.ProjectID, &ph.Source, &ph.HealthStatus, &ph.ObservedAt, &lastErr, &detailsRef, &summary, &metaRaw); err != nil {
			return nil, err
		}
		ph.LastError = scanNullStr(lastErr)
		ph.DetailsRef = scanNullStr(detailsRef)
		ph.Summary = scanNullStr(summary)
		ph.Metadata = map[string]any{}
		if metaRaw.Valid && metaRaw.String != "" {
			_ = json.Unmarshal([]byte(metaRaw.String), &ph.Metadata)
		}
		out = append(out, ph)
	}
	return out, rows.Err()
}

func listAllBots(ctx context.Context, db *sql.DB) ([]domain.BotProfile, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, name, role, enabled, avatar, description, policy_ref, tags, capabilities, provider, model, allowed_root_group_ids, allowed_tags, tool_whitelist, skills, permission_mode, trigger_statuses, fallback_bot_id FROM bots ORDER BY name ASC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.BotProfile{}
	for rows.Next() {
		var b domain.BotProfile
		var enabled int
		var avatar, desc, polRef, prov, model, permMode, fb sql.NullString
		var tagsRaw, capsRaw, argRaw, atRaw, twRaw, skRaw, tsRaw string
		if err := rows.Scan(&b.ID, &b.Name, &b.Role, &enabled, &avatar, &desc, &polRef, &tagsRaw, &capsRaw, &prov, &model, &argRaw, &atRaw, &twRaw, &skRaw, &permMode, &tsRaw, &fb); err != nil {
			return nil, err
		}
		b.Enabled = enabled == 1
		b.Avatar = scanNullStr(avatar)
		if desc.Valid {
			b.Description = desc.String
		}
		b.PolicyRef = scanNullStr(polRef)
		if prov.Valid {
			b.Provider = prov.String
		}
		if model.Valid {
			b.Model = model.String
		}
		if permMode.Valid {
			b.PermissionMode = permMode.String
		}
		b.FallbackBotID = scanNullStr(fb)
		b.Tags = parseJSONStrings(tagsRaw)
		b.Capabilities = parseJSONStrings(capsRaw)
		b.AllowedRootGroupIDs = parseJSONStrings(argRaw)
		b.AllowedTags = parseJSONStrings(atRaw)
		b.ToolWhitelist = parseJSONStrings(twRaw)
		b.Skills = parseJSONStrings(skRaw)
		b.TriggerStatuses = parseJSONStrings(tsRaw)
		out = append(out, b)
	}
	return out, rows.Err()
}

func listAllConversations(ctx context.Context, db *sql.DB) ([]domain.Conversation, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, bot_id, title, scope, project_id, created_at, updated_at FROM conversations ORDER BY updated_at DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.Conversation{}
	for rows.Next() {
		var c domain.Conversation
		var botID, projID sql.NullString
		if err := rows.Scan(&c.ID, &botID, &c.Title, &c.Scope, &projID, &c.CreatedAt, &c.UpdatedAt); err != nil {
			return nil, err
		}
		c.BotID = scanNullStr(botID)
		c.ProjectID = scanNullStr(projID)
		out = append(out, c)
	}
	return out, rows.Err()
}

func listAllConversationMessages(ctx context.Context, db *sql.DB) ([]domain.ConversationMessage, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, conversation_id, sequence, sender_type, sender_id, target_bot_id, source_conversation_id, linked_subconversation_id, task_id, run_id, handoff_id, approval_id, kind, content_ref, content, metadata, created_at FROM conversation_messages ORDER BY conversation_id ASC, sequence ASC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.ConversationMessage{}
	for rows.Next() {
		var m domain.ConversationMessage
		var tb, sc, ls, tid, rid, hid, aid, content, metaRaw sql.NullString
		if err := rows.Scan(&m.ID, &m.ConversationID, &m.Sequence, &m.SenderType, &m.SenderID, &tb, &sc, &ls, &tid, &rid, &hid, &aid, &m.Kind, &m.ContentRef, &content, &metaRaw, &m.CreatedAt); err != nil {
			return nil, err
		}
		m.TargetBotID = scanNullStr(tb)
		m.SourceConversationID = scanNullStr(sc)
		m.LinkedSubconversationID = scanNullStr(ls)
		m.TaskID = scanNullStr(tid)
		m.RunID = scanNullStr(rid)
		m.HandoffID = scanNullStr(hid)
		m.ApprovalID = scanNullStr(aid)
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

func listAllTasks(ctx context.Context, db *sql.DB) ([]domain.Task, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, title, description, scope, primary_project_id, parent_task_id, source_conversation_id, schedule_id, occurrence_id, assigned_bot_id, source, status, needs_action, priority, archived_at, metadata, created_at, updated_at, completed_at FROM tasks ORDER BY created_at ASC")
	if err != nil {
		return nil, err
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

func listAllTaskProjectLinks(ctx context.Context, db *sql.DB) ([]domain.TaskProjectLink, error) {
	rows, err := db.QueryContext(ctx, "SELECT task_id, project_id, relation, display_order FROM task_project_links ORDER BY display_order ASC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.TaskProjectLink{}
	for rows.Next() {
		var l domain.TaskProjectLink
		if err := rows.Scan(&l.TaskID, &l.ProjectID, &l.Relation, &l.DisplayOrder); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

func listAllReadReceipts(ctx context.Context, db *sql.DB) ([]domain.TaskReadReceipt, error) {
	rows, err := db.QueryContext(ctx, "SELECT task_id, user_id, read_at FROM read_receipts ORDER BY read_at DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.TaskReadReceipt{}
	for rows.Next() {
		var r domain.TaskReadReceipt
		if err := rows.Scan(&r.TaskID, &r.UserID, &r.ReadAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func listAllRuns(ctx context.Context, db *sql.DB) ([]domain.Run, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, task_id, conversation_id, provider, account_id, model, native_session_id, worktree_id, status, continues_run_id, started_at, completed_at, project_id, request_id, error, error_code, estimated_cost, tool_call_count, changed_files_count, metrics, created_at, updated_at FROM runs ORDER BY created_at DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.Run{}
	for rows.Next() {
		var r domain.Run
		var convID, natSess, wtID, contID, startedAt, completedAt, projID, reqID, errStr, errCode, metricsRaw sql.NullString
		var estCost sql.NullFloat64
		if err := rows.Scan(&r.ID, &r.TaskID, &convID, &r.Provider, &r.AccountID, &r.Model, &natSess, &wtID, &r.Status, &contID, &startedAt, &completedAt, &projID, &reqID, &errStr, &errCode, &estCost, &r.ToolCallCount, &r.ChangedFilesCount, &metricsRaw, &r.CreatedAt, &r.UpdatedAt); err != nil {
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

func listAllHandoffs(ctx context.Context, db *sql.DB) ([]domain.HandoffRecord, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, handoff_request_id, task_id, conversation_id, source_run_id, target_run_id, source_provider, target_provider, source_account_id, target_account_id, target_model, mode, trigger, status, reason, context_artifact_id, context, context_json, error, created_at, updated_at, completed_at FROM handoffs ORDER BY created_at ASC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.HandoffRecord{}
	for rows.Next() {
		var h domain.HandoffRecord
		var reqID, convID, targetRun, targetAcct, targetModel, reason, ctxArt, ctxRaw, ctxJSONRaw, errStr, updatedAt, completedAt sql.NullString
		if err := rows.Scan(&h.ID, &reqID, &h.TaskID, &convID, &h.SourceRunID, &targetRun, &h.SourceProvider, &h.TargetProvider, &h.SourceAccountID, &targetAcct, &targetModel, &h.Mode, &h.Trigger, &h.Status, &reason, &ctxArt, &ctxRaw, &ctxJSONRaw, &errStr, &h.CreatedAt, &updatedAt, &completedAt); err != nil {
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
		raw := ctxRaw.String
		if raw == "" || raw == "{}" {
			raw = ctxJSONRaw.String
		}
		if raw != "" {
			_ = json.Unmarshal([]byte(raw), &h.Context)
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

func listAllSchedules(ctx context.Context, db *sql.DB) ([]domain.Schedule, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, name, prompt_template, cron, timezone, enabled, target_scope, target_project_ids, bot_id, concurrency_policy, misfire_policy, max_active_occurrences, next_run_at, last_run_at, created_at, updated_at FROM schedules ORDER BY created_at DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.Schedule{}
	for rows.Next() {
		var sc domain.Schedule
		var enabled int
		var projRaw string
		var nextRun, lastRun sql.NullString
		if err := rows.Scan(&sc.ID, &sc.Name, &sc.PromptTemplate, &sc.Cron, &sc.Timezone, &enabled, &sc.TargetScope, &projRaw, &sc.BotID, &sc.ConcurrencyPolicy, &sc.MisfirePolicy, &sc.MaxActiveOccurrences, &nextRun, &lastRun, &sc.CreatedAt, &sc.UpdatedAt); err != nil {
			return nil, err
		}
		sc.Enabled = enabled == 1
		sc.NextRunAt = scanNullStr(nextRun)
		sc.LastRunAt = scanNullStr(lastRun)
		sc.TargetProjectIDs = parseJSONStrings(projRaw)
		out = append(out, sc)
	}
	return out, rows.Err()
}

func listAllScheduleOccurrences(ctx context.Context, db *sql.DB) ([]domain.ScheduleOccurrence, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, schedule_id, dedupe_key, root_task_id, scheduled_at, started_at, completed_at, status, error FROM schedule_occurrences ORDER BY scheduled_at DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.ScheduleOccurrence{}
	for rows.Next() {
		var occ domain.ScheduleOccurrence
		var sAt, cAt, errStr sql.NullString
		if err := rows.Scan(&occ.ID, &occ.ScheduleID, &occ.DedupeKey, &occ.RootTaskID, &occ.ScheduledAt, &sAt, &cAt, &occ.Status, &errStr); err != nil {
			return nil, err
		}
		occ.StartedAt = scanNullStr(sAt)
		occ.CompletedAt = scanNullStr(cAt)
		occ.Error = scanNullStr(errStr)
		out = append(out, occ)
	}
	return out, rows.Err()
}

func listAllAccounts(ctx context.Context, db *sql.DB) ([]domain.AgentAccount, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, provider, display_name, credential_ref, host_id, enabled, health, max_concurrent_runs, models_json, priority, last_health_check_at, created_at, updated_at FROM accounts ORDER BY priority DESC, id ASC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.AgentAccount{}
	for rows.Next() {
		var a domain.AgentAccount
		var enabled int
		var modelsRaw, lastCheck sql.NullString
		if err := rows.Scan(&a.ID, &a.Provider, &a.DisplayName, &a.CredentialRef, &a.HostID, &enabled, &a.Health, &a.MaxConcurrentRuns, &modelsRaw, &a.Priority, &lastCheck, &a.CreatedAt, &a.UpdatedAt); err != nil {
			return nil, err
		}
		a.Enabled = enabled == 1
		a.LastHealthCheckAt = scanNullStr(lastCheck)
		a.Models = parseJSONStrings(modelsRaw.String)
		out = append(out, a)
	}
	return out, rows.Err()
}

func listAllQuotaSnapshots(ctx context.Context, db *sql.DB) ([]domain.QuotaSnapshot, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, account_id, provider, model, window, remaining, reset_at, observed_at, confidence FROM quota_snapshots ORDER BY observed_at DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.QuotaSnapshot{}
	for rows.Next() {
		var q domain.QuotaSnapshot
		var model, resetAt sql.NullString
		var rem sql.NullFloat64
		if err := rows.Scan(&q.ID, &q.AccountID, &q.Provider, &model, &q.Window, &rem, &resetAt, &q.ObservedAt, &q.Confidence); err != nil {
			return nil, err
		}
		q.Model = scanNullStr(model)
		q.ResetAt = scanNullStr(resetAt)
		if rem.Valid {
			v := rem.Float64
			q.Remaining = &v
		}
		out = append(out, q)
	}
	return out, rows.Err()
}

// --- Row scanners & utilities ---

type rowScanner interface {
	Scan(dest ...any) error
}

func scanApproval(row rowScanner) (domain.ApprovalRequest, error) {
	var a domain.ApprovalRequest
	var runID, convID, projID, wtID, botID, prov, acct, model, payloadRaw, decidedBy, note, decidedAt sql.NullString
	var untrusted int
	if err := row.Scan(
		&a.ID, &a.TaskID, &runID, &convID, &projID, &wtID, &botID,
		&prov, &acct, &model, &a.Actor, &a.Action, &a.RiskLevel, &a.Status, &a.Summary,
		&payloadRaw, &untrusted, &decidedBy, &note, &decidedAt,
		&a.CreatedAt, &a.UpdatedAt,
	); err != nil {
		return domain.ApprovalRequest{}, err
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
	return a, nil
}

func scanAuditRecord(row rowScanner) (domain.AuditRecord, error) {
	var r domain.AuditRecord
	var botID, agent, projID, wtID, prov, acct, model, origReq, appBy, appAt, toolsRaw, res, errStr, tid, rid, hid, aid sql.NullString
	if err := row.Scan(
		&r.ID, &r.Actor, &botID, &agent, &projID, &wtID, &prov, &acct, &model,
		&r.Action, &origReq, &appBy, &appAt, &toolsRaw, &res, &errStr,
		&tid, &rid, &hid, &aid, &r.CreatedAt,
	); err != nil {
		return domain.AuditRecord{}, err
	}
	r.BotID = scanNullStr(botID)
	r.Agent = scanNullStr(agent)
	r.ProjectID = scanNullStr(projID)
	r.WorktreeID = scanNullStr(wtID)
	r.Provider = scanNullStr(prov)
	r.AccountID = scanNullStr(acct)
	r.Model = scanNullStr(model)
	r.OriginalRequest = scanNullStr(origReq)
	r.ApprovedBy = scanNullStr(appBy)
	r.ApprovedAt = scanNullStr(appAt)
	r.Result = scanNullStr(res)
	r.Error = scanNullStr(errStr)
	r.TaskID = scanNullStr(tid)
	r.RunID = scanNullStr(rid)
	r.HandoffID = scanNullStr(hid)
	r.ApprovalID = scanNullStr(aid)
	r.ToolCalls = []string{}
	if toolsRaw.Valid && toolsRaw.String != "" {
		_ = json.Unmarshal([]byte(toolsRaw.String), &r.ToolCalls)
	}
	return r, nil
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

func newID(prefix string) string {
	return prefix + "_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:16]
}

func strPtr(s string) *string { return &s }

func nullStrPtr(p *string) any {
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

func nonNilMap(m map[string]any) map[string]any {
	if m == nil {
		return map[string]any{}
	}
	return m
}

func nonNilStrings(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func mustJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return "[]"
	}
	return string(b)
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
