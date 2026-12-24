package governance

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/execution"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

const (
	migrationFormat        = "botvis-migration-v1"
	migrationSchemaVersion = 2
)

var (
	validMemoryCategories = map[string]bool{
		"preference": true,
		"fact":       true,
		"constraint": true,
		"lesson":     true,
	}
	validMemoryStatuses = map[string]bool{
		"active":     true,
		"superseded": true,
		"forgotten":  true,
	}
	validProposalActions = map[string]bool{
		"add":              true,
		"update":           true,
		"forget":           true,
		"promote_memory":   true,
		"promote_to_skill": true,
	}
	validProposalTargetScopes = map[string]bool{
		"bot":          true,
		"project":      true,
		"conversation": true,
		"skill":        true,
	}
	validConflictChoices = map[string]bool{
		"prefer_memory_update_skill": true,
		"prefer_skill_update_memory": true,
		"keep_both_once":             true,
	}

	highRiskConflictRe = regexp.MustCompile(`(?i)(?:\b(?:deploy|production|prod|delete|drop|rm\s+-rf|destroy|force[- ]push|skip[- ]check|bypass|disable[- ]auth|outbound|send[- ]email|public[- ]post|root[- ]access|full[- ]permission)\b|生产部署|删除资源|跳过安全检查|放宽权限|外发消息)`)
)

// conflictDomainGroups detects opposing directive values on the same engineering topic.
type conflictDomainGroup struct {
	topic   string
	options []string
}

var conflictDomainGroups = []conflictDomainGroup{
	{topic: "package_manager", options: []string{"pnpm", "npm", "yarn", "bun"}},
	{topic: "container_runtime", options: []string{"docker", "systemd", "podman", "kubernetes"}},
	{topic: "language_preference", options: []string{"chinese", "english", "中文", "英文"}},
	{topic: "test_runner", options: []string{"vitest", "jest", "playwright", "cypress"}},
	{topic: "deploy_strategy", options: []string{"cnb", "github actions", "manual", "docker build"}},
}

// UpdateMemory updates an existing BotMemoryEntry (content, summary, category, userLocked, status).
func (s *Service) UpdateMemory(ctx context.Context, botID string, memoryID string, input domain.UpdateMemoryInput) (domain.BotMemoryEntry, error) {
	cur, err := s.getMemoryByID(ctx, botID, memoryID)
	if err != nil {
		return domain.BotMemoryEntry{}, err
	}
	if cur == nil {
		return domain.BotMemoryEntry{}, domain.NewNotFoundError("memory %q not found", memoryID)
	}

	actor := strings.TrimSpace(input.Actor)
	if actor == "" {
		actor = "user"
	}
	if cur.UserLocked && actor != "user" && actor != defaultUserID && actor != "proposal_accepted" {
		return domain.BotMemoryEntry{}, domain.NewForbiddenError("memory %q is userLocked and cannot be modified automatically", memoryID)
	}

	updated := *cur
	updated.Topics, updated.LinkedEntityIDs = input.Topics, input.LinkedEntityIDs
	if input.Content != nil {
		if execution.ContainsPlaintextSecret(*input.Content) {
			return domain.BotMemoryEntry{}, &domain.PlaintextSecretError{
				Message: "Rejected memory update: plaintext secret detected",
			}
		}
		updated.Content = *input.Content
	}
	if input.Summary != nil {
		if execution.ContainsPlaintextSecret(*input.Summary) {
			return domain.BotMemoryEntry{}, &domain.PlaintextSecretError{
				Message: "Rejected memory summary: plaintext secret detected",
			}
		}
		updated.Summary = strings.TrimSpace(*input.Summary)
	}
	if input.Category != nil {
		cat := strings.TrimSpace(*input.Category)
		if !validMemoryCategories[cat] {
			return domain.BotMemoryEntry{}, domain.NewValidationError("invalid memory category %q", cat)
		}
		updated.Category = cat
	}
	if input.UserLocked != nil {
		updated.UserLocked = *input.UserLocked
	}
	if input.RecallMode != "" {
		updated.RecallMode = input.RecallMode
	}
	if input.Status != nil {
		st := strings.TrimSpace(*input.Status)
		if !validMemoryStatuses[st] {
			return domain.BotMemoryEntry{}, domain.NewValidationError("invalid memory status %q", st)
		}
		updated.Status = st
	}

	nowTS := s.currentTime()
	updated.UpdatedAt = nowTS.Format(time.RFC3339Nano)

	var ev domain.DomainEvent
	err = s.st.InTx(ctx, func(tx *sql.Tx) error {
		var evErr error
		ev, evErr = s.updateMemoryTx(ctx, tx, &updated, nowTS)
		return evErr
	})
	if err != nil {
		return domain.BotMemoryEntry{}, err
	}
	if s.st.Assets() != nil {
		_ = s.st.Assets().SyncMemory(updated)
	}
	s.st.Events().Publish(ev)
	return updated, nil
}

func (s *Service) updateMemoryTx(ctx context.Context, tx *sql.Tx, updated *domain.BotMemoryEntry, now time.Time) (domain.DomainEvent, error) {
	if err := upsertBotMemoryTx(ctx, tx, updated); err != nil {
		return domain.DomainEvent{}, err
	}
	return s.st.Events().AppendTx(ctx, tx, "memory", updated.ID, "memory.updated", map[string]any{
		"botId":      updated.BotID,
		"memoryId":   updated.ID,
		"status":     updated.Status,
		"userLocked": updated.UserLocked,
		"recallMode": updated.RecallMode,
	}, now)
}

// DeleteMemory deletes a BotMemoryEntry from SQLite and removes its mirrored asset files.
func (s *Service) DeleteMemory(ctx context.Context, botID string, memoryID string) error {
	cur, err := s.getMemoryByID(ctx, botID, memoryID)
	if err != nil {
		return err
	}
	if cur == nil {
		return domain.NewNotFoundError("memory %q not found", memoryID)
	}
	if err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, "DELETE FROM bot_memories WHERE id = ? AND bot_id = ?", memoryID, cur.BotID)
		if err != nil {
			return fmt.Errorf("delete memory %q: %w", memoryID, err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return domain.NewNotFoundError("memory %q not found", memoryID)
		}
		return store.ClearMemoryLinksTx(ctx, tx, memoryID)
	}); err != nil {
		return err
	}
	if s.st.Assets() != nil {
		_ = s.st.Assets().DeleteMemory(cur.BotID, cur.ID)
	}
	if ev, evErr := s.st.Events().Append(ctx, "memory", cur.ID, "memory.deleted", map[string]any{
		"botId":    cur.BotID,
		"memoryId": cur.ID,
	}); evErr == nil {
		s.st.Events().Publish(ev)
	}
	return nil
}

// AutoRecordRoutineMemory silently records a routine, low-risk, non-conflicting memory when allowed by
// bot.MemoryPolicy. If an existing active memory conflicts on the same topic and confirmOnConflictUpdate
// is enabled (or the existing memory is userLocked), it creates a pending MemoryProposal instead of overwriting.
func (s *Service) AutoRecordRoutineMemory(
	ctx context.Context,
	bot domain.BotProfile,
	input domain.SaveMemoryInput,
) (*domain.BotMemoryEntry, *domain.MemoryProposal, error) {
	policy := domain.DefaultBotMemoryPolicy()
	if bot.MemoryPolicy != nil {
		policy = *bot.MemoryPolicy
	}
	if !policy.AutoRecordRoutineFacts {
		return nil, nil, nil
	}
	input.BotID = bot.ID
	if input.Scope == "" {
		input.Scope = "bot"
	}
	if input.CreatedBy == "" {
		input.CreatedBy = "bot_auto"
	}
	if execution.ContainsPlaintextSecret(input.Content + "\n" + input.Summary + "\n" + input.ContentRef) {
		return nil, nil, &domain.PlaintextSecretError{Message: "Rejected routine memory: plaintext secret detected"}
	}
	if input.UntrustedInput && (input.Scope == "bot" || input.Scope == "global") {
		return nil, nil, domain.NewForbiddenError("untrusted input cannot be auto-recorded to bot memory")
	}

	// Check existing active memories in the same scope for topic conflict.
	existingFilter := domain.MemoryFilter{
		BotID:      bot.ID,
		Scope:      input.Scope,
		Status:     "active",
		IncludeAll: true,
	}
	if input.ProjectID != nil {
		existingFilter.ProjectID = *input.ProjectID
	}
	if input.ConversationID != nil {
		existingFilter.ConversationID = *input.ConversationID
	}
	existing, err := s.ListMemories(ctx, existingFilter)
	if err != nil {
		return nil, nil, err
	}

	for _, prev := range existing {
		prevText := strings.TrimSpace(prev.Content + " " + prev.Summary)
		newText := strings.TrimSpace(input.Content + " " + input.Summary)
		if strings.EqualFold(strings.TrimSpace(prev.Content), strings.TrimSpace(input.Content)) {
			// Already recorded identically; no duplicate write needed.
			cp := prev
			return &cp, nil, nil
		}
		if topic, oldOpt, newOpt, conflicted := detectTopicContradiction(prevText, newText); conflicted {
			if prev.UserLocked || policy.ConfirmOnConflictUpdate {
				targetScope := input.Scope
				if targetScope == "global" {
					targetScope = "bot"
				}
				if targetScope == "task" {
					targetScope = "conversation"
				}
				sum := summarizeText(input.Content, input.Summary)
				prop, propErr := s.CreateMemoryProposal(ctx, bot.ID, domain.CreateMemoryProposalInput{
					BotID:           bot.ID,
					ConversationID:  input.ConversationID,
					TaskID:          input.TaskID,
					Action:          "update",
					TargetScope:     targetScope,
					TargetProjectID: input.ProjectID,
					TargetMemoryID:  &prev.ID,
					ProposedContent: input.Content,
					ProposedSummary: &sum,
					Category:        nonEmptyStr(input.Category, "preference"),
					Reason:          fmt.Sprintf("Conflicts with existing memory on %s (%s -> %s)", topic, oldOpt, newOpt),
				})
				if propErr != nil {
					return nil, nil, propErr
				}
				return nil, &prop, nil
			}
		}
	}

	saved, err := s.SaveMemory(ctx, input)
	if err != nil {
		return nil, nil, err
	}
	return &saved, nil, nil
}

// --- Memory Proposals ---

// ListMemoryProposals returns memory evolution proposals for botID, optionally filtered by status.
func (s *Service) ListMemoryProposals(ctx context.Context, botID string, status string) ([]domain.MemoryProposal, error) {
	var clauses []string
	var args []any
	if strings.TrimSpace(botID) != "" {
		clauses = append(clauses, "bot_id = ?")
		args = append(args, strings.TrimSpace(botID))
	}
	if strings.TrimSpace(status) != "" {
		clauses = append(clauses, "status = ?")
		args = append(args, strings.TrimSpace(status))
	}
	q := `SELECT id, bot_id, conversation_id, task_id, action, target_scope, target_project_id,
		target_memory_id, target_skill_id, proposed_content, proposed_summary, proposed_skill_name,
		category, reason, status, created_at, resolved_at
		FROM bot_memory_proposals`
	if len(clauses) > 0 {
		q += " WHERE " + strings.Join(clauses, " AND ")
	}
	q += " ORDER BY created_at DESC"

	rows, err := s.st.DB().QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("list memory proposals: %w", err)
	}
	defer rows.Close()

	out := []domain.MemoryProposal{}
	for rows.Next() {
		p, err := scanMemoryProposal(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// CreateMemoryProposal creates a pending MemoryProposal after plaintext secret verification.
func (s *Service) CreateMemoryProposal(ctx context.Context, botID string, input domain.CreateMemoryProposalInput) (domain.MemoryProposal, error) {
	bid := strings.TrimSpace(botID)
	if bid == "" {
		bid = strings.TrimSpace(input.BotID)
	}
	if bid == "" {
		return domain.MemoryProposal{}, domain.NewValidationError("botId is required")
	}
	action := strings.TrimSpace(input.Action)
	if !validProposalActions[action] {
		return domain.MemoryProposal{}, domain.NewValidationError("invalid memory proposal action %q", action)
	}
	targetScope := strings.TrimSpace(input.TargetScope)
	if targetScope == "" {
		if action == "promote_to_skill" {
			targetScope = "skill"
		} else {
			targetScope = "bot"
		}
	}
	if !validProposalTargetScopes[targetScope] {
		return domain.MemoryProposal{}, domain.NewValidationError("invalid targetScope %q", targetScope)
	}
	content := strings.TrimSpace(input.ProposedContent)
	if content == "" && action != "forget" {
		return domain.MemoryProposal{}, domain.NewValidationError("proposedContent is required")
	}
	if execution.ContainsPlaintextSecret(content + "\n" + input.Reason) {
		return domain.MemoryProposal{}, &domain.PlaintextSecretError{
			Message: "Rejected memory proposal: plaintext secret detected",
		}
	}

	category := strings.TrimSpace(input.Category)
	if category == "" {
		category = "fact"
	}

	nowTS := s.currentTime()
	nowISO := nowTS.Format(time.RFC3339Nano)
	prop := domain.MemoryProposal{
		ID:                newID("mprop"),
		BotID:             bid,
		ConversationID:    input.ConversationID,
		TaskID:            input.TaskID,
		Action:            action,
		TargetScope:       targetScope,
		TargetProjectID:   input.TargetProjectID,
		TargetMemoryID:    input.TargetMemoryID,
		TargetSkillID:     input.TargetSkillID,
		ProposedContent:   content,
		ProposedSummary:   input.ProposedSummary,
		ProposedSkillName: input.ProposedSkillName,
		Category:          category,
		Reason:            strings.TrimSpace(input.Reason),
		Status:            "pending",
		CreatedAt:         nowISO,
		ResolvedAt:        nil,
	}

	var ev domain.DomainEvent
	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		if err := upsertMemoryProposalTx(ctx, tx, prop); err != nil {
			return err
		}
		var evErr error
		ev, evErr = s.st.Events().AppendTx(ctx, tx, "memory_proposal", prop.ID, "memory.proposal_created", map[string]any{
			"proposal": prop,
		}, nowTS)
		return evErr
	})
	if err != nil {
		return domain.MemoryProposal{}, err
	}
	s.st.Events().Publish(ev)
	return prop, nil
}

// ResolveMemoryProposal accepts, edits, or rejects a pending MemoryProposal and applies the resulting
// memory or skill mutation cleanly.
func (s *Service) ResolveMemoryProposal(
	ctx context.Context,
	botID string,
	proposalID string,
	input domain.ResolveMemoryProposalInput,
) (domain.ResolveMemoryProposalResult, error) {
	decision := strings.TrimSpace(input.Decision)
	if decision != "accept" && decision != "reject" && decision != "edit" {
		return domain.ResolveMemoryProposalResult{}, domain.NewValidationError("invalid decision %q; expected accept, reject, or edit", decision)
	}

	prop, err := s.getProposalByID(ctx, botID, proposalID)
	if err != nil {
		return domain.ResolveMemoryProposalResult{}, err
	}
	if prop == nil {
		return domain.ResolveMemoryProposalResult{}, domain.NewNotFoundError("memory proposal %q not found", proposalID)
	}
	if prop.Status != "pending" {
		return domain.ResolveMemoryProposalResult{}, domain.NewConflictError("memory proposal %q is already %s", proposalID, prop.Status)
	}

	effectiveContent := prop.ProposedContent
	if input.EditedContent != nil && strings.TrimSpace(*input.EditedContent) != "" {
		effectiveContent = strings.TrimSpace(*input.EditedContent)
	}
	effectiveSummary := ""
	if prop.ProposedSummary != nil {
		effectiveSummary = *prop.ProposedSummary
	}
	if input.EditedSummary != nil && strings.TrimSpace(*input.EditedSummary) != "" {
		effectiveSummary = strings.TrimSpace(*input.EditedSummary)
	}
	effectiveSkillName := ""
	if prop.ProposedSkillName != nil {
		effectiveSkillName = *prop.ProposedSkillName
	}
	if input.EditedSkillName != nil && strings.TrimSpace(*input.EditedSkillName) != "" {
		effectiveSkillName = strings.TrimSpace(*input.EditedSkillName)
	}

	if decision != "reject" && execution.ContainsPlaintextSecret(effectiveContent+"\n"+effectiveSummary) {
		return domain.ResolveMemoryProposalResult{}, &domain.PlaintextSecretError{
			Message: "Rejected memory proposal resolution: plaintext secret detected",
		}
	}

	nowTS := s.currentTime()
	nowISO := nowTS.Format(time.RFC3339Nano)

	var resultingMemory *domain.BotMemoryEntry
	var resultingSkill *domain.BotSkill

	if decision == "reject" {
		prop.Status = "rejected"
		prop.ResolvedAt = &nowISO
	} else {
		if decision == "edit" {
			prop.Status = "edited"
			prop.ProposedContent = effectiveContent
			if effectiveSummary != "" {
				sCopy := effectiveSummary
				prop.ProposedSummary = &sCopy
			}
			if input.EditedCategory != nil {
				switch strings.TrimSpace(*input.EditedCategory) {
				case "preference", "constraint", "fact", "lesson":
					prop.Category = strings.TrimSpace(*input.EditedCategory)
				}
			}
			if (prop.Action == "add" || prop.Action == "promote_memory") && input.EditedTargetScope != nil {
				switch strings.TrimSpace(*input.EditedTargetScope) {
				case "global", "bot", "project", "conversation":
					prop.TargetScope = strings.TrimSpace(*input.EditedTargetScope)
				}
				if prop.TargetScope != "project" {
					prop.TargetProjectID = nil
				} else if input.EditedTargetProjectID != nil {
					trimmed := strings.TrimSpace(*input.EditedTargetProjectID)
					if trimmed == "" {
						prop.TargetProjectID = nil
					} else {
						prop.TargetProjectID = &trimmed
					}
				}
			}
		} else {
			prop.Status = "accepted"
		}
		prop.ResolvedAt = &nowISO

		switch prop.Action {
		case "add":
			mem, saveErr := s.SaveMemory(ctx, domain.SaveMemoryInput{
				BotID:          prop.BotID,
				Scope:          normalizeMemoryScopeForTarget(prop.TargetScope),
				ProjectID:      prop.TargetProjectID,
				ConversationID: prop.ConversationID,
				TaskID:         prop.TaskID,
				Category:       prop.Category,
				Summary:        effectiveSummary,
				SourceRef:      "proposal:" + prop.ID,
				Content:        effectiveContent,
				CreatedBy:      "proposal_accepted",
			})
			if saveErr != nil {
				return domain.ResolveMemoryProposalResult{}, saveErr
			}
			resultingMemory = &mem

		case "update":
			mem, saveErr := s.saveMemory(ctx, domain.SaveMemoryInput{
				BotID:              prop.BotID,
				Scope:              normalizeMemoryScopeForTarget(prop.TargetScope),
				ProjectID:          prop.TargetProjectID,
				ConversationID:     prop.ConversationID,
				TaskID:             prop.TaskID,
				Category:           prop.Category,
				Summary:            effectiveSummary,
				SourceRef:          "proposal:" + prop.ID,
				Content:            effectiveContent,
				CreatedBy:          "proposal_accepted",
				SupersedesMemoryID: prop.TargetMemoryID,
			}, prop)
			if saveErr != nil {
				return domain.ResolveMemoryProposalResult{}, saveErr
			}
			resultingMemory = &mem

		case "forget":
			if prop.TargetMemoryID != nil && *prop.TargetMemoryID != "" {
				forgot := "forgotten"
				mem, updErr := s.UpdateMemory(ctx, prop.BotID, *prop.TargetMemoryID, domain.UpdateMemoryInput{
					Status: &forgot,
					Actor:  "proposal_accepted",
				})
				if updErr != nil {
					return domain.ResolveMemoryProposalResult{}, updErr
				}
				resultingMemory = &mem
			}

		case "promote_memory":
			mem, saveErr := s.saveMemory(ctx, domain.SaveMemoryInput{
				BotID:              prop.BotID,
				Scope:              "bot",
				Category:           nonEmptyStr(prop.Category, "lesson"),
				Summary:            effectiveSummary,
				SourceRef:          "promoted:" + prop.ID,
				Content:            effectiveContent,
				CreatedBy:          "proposal_accepted",
				SupersedesMemoryID: prop.TargetMemoryID,
			}, prop)
			if saveErr != nil {
				return domain.ResolveMemoryProposalResult{}, saveErr
			}
			resultingMemory = &mem

		case "promote_to_skill":
			skillName := effectiveSkillName
			if skillName == "" {
				skillName = nonEmptyStr(effectiveSummary, "Promoted Skill")
			}
			sk, skErr := s.CreateSkill(ctx, prop.BotID, domain.CreateSkillInput{
				BotID:       prop.BotID,
				Name:        skillName,
				Description: nonEmptyStr(prop.Reason, "Promoted from Bot memory"),
				Content:     effectiveContent,
			})
			if skErr != nil {
				return domain.ResolveMemoryProposalResult{}, skErr
			}
			resultingSkill = &sk
		}
	}

	var ev domain.DomainEvent
	err = s.st.InTx(ctx, func(tx *sql.Tx) error {
		if err := upsertMemoryProposalTx(ctx, tx, *prop); err != nil {
			return err
		}
		var evErr error
		ev, evErr = s.st.Events().AppendTx(ctx, tx, "memory_proposal", prop.ID, "memory.proposal_resolved", map[string]any{
			"proposalId": prop.ID,
			"botId":      prop.BotID,
			"decision":   decision,
			"status":     prop.Status,
		}, nowTS)
		return evErr
	})
	if err != nil {
		return domain.ResolveMemoryProposalResult{}, err
	}
	s.st.Events().Publish(ev)

	return domain.ResolveMemoryProposalResult{
		Proposal: *prop,
		Memory:   resultingMemory,
		Skill:    resultingSkill,
	}, nil
}

// --- Bot Skills CRUD ---

// ListSkills returns all BotSkill records attached to botID.
func (s *Service) ListSkills(ctx context.Context, botID string) ([]domain.BotSkill, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, bot_id, name, description, version, triggers, content_ref, content,
		        parameters, secret_refs, enabled, created_at, updated_at
		 FROM bot_skills WHERE bot_id = ? ORDER BY updated_at DESC`,
		strings.TrimSpace(botID),
	)
	if err != nil {
		return nil, fmt.Errorf("list bot skills: %w", err)
	}
	defer rows.Close()

	out := []domain.BotSkill{}
	for rows.Next() {
		sk, err := scanBotSkill(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, sk)
	}
	return out, rows.Err()
}

// CreateSkill creates a new BotSkill, rejects plaintext secrets, mirrors SKILL.md, and attaches skillId to the Bot.
func (s *Service) CreateSkill(ctx context.Context, botID string, input domain.CreateSkillInput) (domain.BotSkill, error) {
	bid := strings.TrimSpace(botID)
	if bid == "" {
		bid = strings.TrimSpace(input.BotID)
	}
	name := strings.TrimSpace(input.Name)
	if bid == "" || name == "" {
		return domain.BotSkill{}, domain.NewValidationError("botId and skill name are required")
	}
	if execution.ContainsPlaintextSecret(input.Content + "\n" + input.Description) {
		return domain.BotSkill{}, &domain.PlaintextSecretError{
			Message: "Rejected skill content: plaintext secret detected; use secret://<key> in secretRefs instead",
		}
	}

	skillID := strings.TrimSpace(input.ID)
	if skillID == "" {
		skillID = newID("skill")
	}
	version := strings.TrimSpace(input.Version)
	if version == "" {
		version = "1.0.0"
	}
	contentRef := strings.TrimSpace(input.ContentRef)
	if contentRef == "" {
		contentRef = "skill://" + bid + "/" + skillID
	}
	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	params := input.Parameters
	if params == nil {
		params = map[string]string{}
	}

	nowTS := s.currentTime()
	nowISO := nowTS.Format(time.RFC3339Nano)
	sk := domain.BotSkill{
		ID:          skillID,
		BotID:       bid,
		Name:        name,
		Description: strings.TrimSpace(input.Description),
		Version:     version,
		Triggers:    nonNilStrings(input.Triggers),
		ContentRef:  contentRef,
		Content:     input.Content,
		Parameters:  params,
		SecretRefs:  nonNilStrings(input.SecretRefs),
		Enabled:     enabled,
		CreatedAt:   nowISO,
		UpdatedAt:   nowISO,
	}

	var ev domain.DomainEvent
	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		if err := upsertBotSkillTx(ctx, tx, sk); err != nil {
			return err
		}
		_ = attachSkillIDToBotTx(ctx, tx, bid, sk.ID, nowISO)
		var evErr error
		ev, evErr = s.st.Events().AppendTx(ctx, tx, "bot_skill", sk.ID, "skill.created", map[string]any{
			"skill": sk,
		}, nowTS)
		return evErr
	})
	if err != nil {
		return domain.BotSkill{}, err
	}
	if s.st.Assets() != nil {
		_ = s.st.Assets().SyncSkill(sk)
	}
	s.st.Events().Publish(ev)
	return sk, nil
}

// UpdateSkill partially updates an existing BotSkill and refreshes its SKILL.md asset mirror.
func (s *Service) UpdateSkill(ctx context.Context, botID string, skillID string, input domain.UpdateSkillInput) (domain.BotSkill, error) {
	cur, err := s.getSkillByID(ctx, botID, skillID)
	if err != nil {
		return domain.BotSkill{}, err
	}
	if cur == nil {
		return domain.BotSkill{}, domain.NewNotFoundError("skill %q not found", skillID)
	}

	updated := *cur
	if input.Name != nil {
		if n := strings.TrimSpace(*input.Name); n != "" {
			updated.Name = n
		}
	}
	if input.Description != nil {
		updated.Description = strings.TrimSpace(*input.Description)
	}
	if input.Version != nil {
		if v := strings.TrimSpace(*input.Version); v != "" {
			updated.Version = v
		}
	}
	if input.Triggers != nil {
		updated.Triggers = nonNilStrings(input.Triggers)
	}
	if input.ContentRef != nil && strings.TrimSpace(*input.ContentRef) != "" {
		updated.ContentRef = strings.TrimSpace(*input.ContentRef)
	}
	if input.Content != nil {
		if execution.ContainsPlaintextSecret(*input.Content) {
			return domain.BotSkill{}, &domain.PlaintextSecretError{
				Message: "Rejected skill update: plaintext secret detected",
			}
		}
		updated.Content = *input.Content
	}
	if input.Parameters != nil {
		updated.Parameters = input.Parameters
	}
	if input.SecretRefs != nil {
		updated.SecretRefs = nonNilStrings(input.SecretRefs)
	}
	if input.Enabled != nil {
		updated.Enabled = *input.Enabled
	}

	nowTS := s.currentTime()
	updated.UpdatedAt = nowTS.Format(time.RFC3339Nano)

	var ev domain.DomainEvent
	err = s.st.InTx(ctx, func(tx *sql.Tx) error {
		if err := upsertBotSkillTx(ctx, tx, updated); err != nil {
			return err
		}
		var evErr error
		ev, evErr = s.st.Events().AppendTx(ctx, tx, "bot_skill", updated.ID, "skill.updated", map[string]any{
			"skill": updated,
		}, nowTS)
		return evErr
	})
	if err != nil {
		return domain.BotSkill{}, err
	}
	if s.st.Assets() != nil {
		_ = s.st.Assets().SyncSkill(updated)
	}
	s.st.Events().Publish(ev)
	return updated, nil
}

// DeleteSkill deletes a BotSkill, detaches it from the Bot's skillIds, and removes its asset folder.
func (s *Service) DeleteSkill(ctx context.Context, botID string, skillID string) error {
	cur, err := s.getSkillByID(ctx, botID, skillID)
	if err != nil {
		return err
	}
	if cur == nil {
		return domain.NewNotFoundError("skill %q not found", skillID)
	}
	nowISO := s.currentTime().Format(time.RFC3339Nano)
	err = s.st.InTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM bot_skills WHERE id = ? AND bot_id = ?", cur.ID, cur.BotID); err != nil {
			return err
		}
		_ = detachSkillIDFromBotTx(ctx, tx, cur.BotID, cur.ID, nowISO)
		return nil
	})
	if err != nil {
		return err
	}
	if s.st.Assets() != nil {
		_ = s.st.Assets().DeleteSkill(cur.BotID, cur.ID)
	}
	if ev, evErr := s.st.Events().Append(ctx, "bot_skill", cur.ID, "skill.deleted", map[string]any{
		"botId":   cur.BotID,
		"skillId": cur.ID,
	}); evErr == nil {
		s.st.Events().Publish(ev)
	}
	return nil
}

// --- Bot Context Assembler (5-Level Precedence & 3-Tier Conflict Detection/Resolution) ---

// AssembleBotContext assembles instructions, 4-tier active memories, and enabled skills under
// the 5-level precedence ladder:
// 1. guardrails > 2. current_turn_and_conversation > 3. project_memory > 4. skill > 5. bot_memory
// and evaluates the 3-tier Memory vs Skill conflict model.
func (s *Service) AssembleBotContext(ctx context.Context, botID string, input domain.AssembleContextInput) (domain.AssembledBotContext, error) {
	bid := strings.TrimSpace(botID)
	if bid == "" {
		bid = strings.TrimSpace(input.BotID)
	}
	if bid == "" {
		return domain.AssembledBotContext{}, domain.NewValidationError("botId is required")
	}

	bot, err := s.getBotFull(ctx, bid)
	if err != nil {
		return domain.AssembledBotContext{}, err
	}
	if bot == nil {
		return domain.AssembledBotContext{}, domain.NewNotFoundError("bot %q not found", bid)
	}

	includeMemory := input.IncludeBotMemory == nil || *input.IncludeBotMemory
	includeSkills := input.IncludeBotSkills == nil || *input.IncludeBotSkills

	botMemories := []domain.BotMemoryEntry{}
	projectMemories := []domain.BotMemoryEntry{}
	convMemories := []domain.BotMemoryEntry{}
	taskMemories := []domain.BotMemoryEntry{}

	if includeMemory {
		input.BotID = bid
		allMems, memErr := store.RecallMemories(ctx, s.st.DB(), input)
		if memErr != nil {
			return domain.AssembledBotContext{}, memErr
		}
		for _, m := range allMems {
			switch m.Scope {
			case "bot", "global":
				botMemories = append(botMemories, m)
			case "project":
				projectMemories = append(projectMemories, m)
			case "conversation":
				convMemories = append(convMemories, m)
			case "task":
				taskMemories = append(taskMemories, m)
			}
		}
	}

	skills := []domain.BotSkill{}
	if includeSkills {
		allSkills, skErr := s.ListSkills(ctx, bid)
		if skErr != nil {
			return domain.AssembledBotContext{}, skErr
		}
		lowerMsg := strings.ToLower(strings.TrimSpace(input.UserMessage))
		for _, sk := range allSkills {
			if !sk.Enabled {
				continue
			}
			// Include skill if no userMessage filter, no triggers defined, or trigger matches userMessage.
			if lowerMsg == "" || len(sk.Triggers) == 0 {
				skills = append(skills, sk)
				continue
			}
			matched := strings.Contains(lowerMsg, strings.ToLower(sk.Name))
			for _, trig := range sk.Triggers {
				if t := strings.ToLower(strings.TrimSpace(trig)); t != "" && strings.Contains(lowerMsg, t) {
					matched = true
					break
				}
			}
			if matched {
				skills = append(skills, sk)
			}
		}
	}

	// Evaluate 3-tier Memory vs Skill conflicts.
	autoOverrideNotes := []string{}
	conflicts := []domain.ContextConflict{}
	blockedHighRisk := false

	for _, sk := range skills {
		skText := strings.TrimSpace(sk.Name + "\n" + sk.Description + "\n" + sk.Content)

		// Tier 1: Project Memory (or current turn) overriding Skill default.
		for _, pm := range projectMemories {
			pmText := strings.TrimSpace(pm.Summary + "\n" + pm.Content)
			if topic, pmOpt, skOpt, contradicted := detectTopicContradiction(pmText, skText); contradicted {
				isHighRisk := highRiskConflictRe.MatchString(pmText) || highRiskConflictRe.MatchString(skText)
				if isHighRisk {
					blockedHighRisk = true
					memID := pm.ID
					memScope := pm.Scope
					memContent := pm.Content
					memUpd := pm.UpdatedAt
					skID := sk.ID
					skName := sk.Name
					skExc := summarizeText(sk.Content, sk.Description)
					skUpd := sk.UpdatedAt
					conflicts = append(conflicts, domain.ContextConflict{
						ID:               newID("conf"),
						Tier:             "high_risk_conflict",
						Topic:            topic,
						Summary:          fmt.Sprintf("High-risk conflict on %s: Project memory specifies %s while Skill %q specifies %s", topic, pmOpt, sk.Name, skOpt),
						MemoryID:         &memID,
						MemoryScope:      &memScope,
						MemoryContent:    &memContent,
						MemoryUpdatedAt:  &memUpd,
						SkillID:          &skID,
						SkillName:        &skName,
						SkillExcerpt:     &skExc,
						SkillUpdatedAt:   &skUpd,
						RequiresApproval: true,
						Blocking:         true,
						Status:           "pending",
					})
				} else {
					note := fmt.Sprintf("Applied project memory override (%s) instead of Skill %q default (%s) for %s.", pmOpt, sk.Name, skOpt, topic)
					autoOverrideNotes = append(autoOverrideNotes, note)
					memID := pm.ID
					memScope := pm.Scope
					memContent := pm.Content
					memUpd := pm.UpdatedAt
					skID := sk.ID
					skName := sk.Name
					skExc := summarizeText(sk.Content, sk.Description)
					skUpd := sk.UpdatedAt
					noteCopy := note
					conflicts = append(conflicts, domain.ContextConflict{
						ID:               newID("conf"),
						Tier:             "local_override",
						Topic:            topic,
						Summary:          fmt.Sprintf("Local project memory (%s) overrides Skill %q default (%s)", pmOpt, sk.Name, skOpt),
						MemoryID:         &memID,
						MemoryScope:      &memScope,
						MemoryContent:    &memContent,
						MemoryUpdatedAt:  &memUpd,
						SkillID:          &skID,
						SkillName:        &skName,
						SkillExcerpt:     &skExc,
						SkillUpdatedAt:   &skUpd,
						RequiresApproval: false,
						Blocking:         false,
						AutoAppliedNote:  &noteCopy,
						Status:           "auto_resolved",
					})
				}
			}
		}

		// Tier 2 & Tier 3: Bot Memory vs Skill direct contradiction.
		for _, bm := range botMemories {
			bmText := strings.TrimSpace(bm.Summary + "\n" + bm.Content)
			topic, bmOpt, skOpt, contradicted := detectTopicContradiction(bmText, skText)
			isHighRisk := highRiskConflictRe.MatchString(bmText) && highRiskConflictRe.MatchString(skText) &&
				(contradicted || hasOpposingPolicyDirective(bmText, skText))
			if !contradicted && !isHighRisk {
				continue
			}
			if topic == "" {
				topic = "high_risk_policy"
			}

			memID := bm.ID
			memScope := bm.Scope
			memContent := bm.Content
			memUpd := bm.UpdatedAt
			skID := sk.ID
			skName := sk.Name
			skExc := summarizeText(sk.Content, sk.Description)
			skUpd := sk.UpdatedAt

			if isHighRisk || highRiskConflictRe.MatchString(bmText) || highRiskConflictRe.MatchString(skText) {
				blockedHighRisk = true
				conflicts = append(conflicts, domain.ContextConflict{
					ID:               newID("conf"),
					Tier:             "high_risk_conflict",
					Topic:            topic,
					Summary:          fmt.Sprintf("High-risk conflict between Bot memory (%s) and Skill %q (%s); explicit approval required", bmOpt, sk.Name, skOpt),
					MemoryID:         &memID,
					MemoryScope:      &memScope,
					MemoryContent:    &memContent,
					MemoryUpdatedAt:  &memUpd,
					SkillID:          &skID,
					SkillName:        &skName,
					SkillExcerpt:     &skExc,
					SkillUpdatedAt:   &skUpd,
					RequiresApproval: true,
					Blocking:         true,
					Status:           "pending",
				})
				continue
			}

			// Tier 2 soft conflict: userLocked or newer bot memory contradicting skill.
			if bm.UserLocked || bm.UpdatedAt >= sk.UpdatedAt {
				conflicts = append(conflicts, domain.ContextConflict{
					ID:               newID("conf"),
					Tier:             "soft_conflict",
					Topic:            topic,
					Summary:          fmt.Sprintf("Bot memory (%s) conflicts with Skill %q (%s)", bmOpt, sk.Name, skOpt),
					MemoryID:         &memID,
					MemoryScope:      &memScope,
					MemoryContent:    &memContent,
					MemoryUpdatedAt:  &memUpd,
					SkillID:          &skID,
					SkillName:        &skName,
					SkillExcerpt:     &skExc,
					SkillUpdatedAt:   &skUpd,
					RequiresApproval: false,
					Blocking:         false,
					Status:           "pending",
				})
			}
		}
	}

	return domain.AssembledBotContext{
		BotID:          bid,
		ProjectID:      input.ProjectID,
		ConversationID: input.ConversationID,
		TaskID:         input.TaskID,
		PrecedenceOrder: []string{
			"guardrails",
			"current_turn_and_conversation",
			"project_memory",
			"skill",
			"bot_memory",
		},
		Instructions:              bot.Instructions,
		BotMemories:               botMemories,
		ProjectMemories:           projectMemories,
		ConversationMemories:      convMemories,
		TaskMemories:              taskMemories,
		Skills:                    skills,
		AutoOverrideNotes:         autoOverrideNotes,
		Conflicts:                 conflicts,
		BlockedByHighRiskConflict: blockedHighRisk,
	}, nil
}

// ResolveContextConflict applies one of the 3 conflict resolution decisions and writes an audit record.
func (s *Service) ResolveContextConflict(ctx context.Context, botID string, input domain.ResolveConflictInput) (domain.ResolveConflictResult, error) {
	choice := strings.TrimSpace(input.Choice)
	if !validConflictChoices[choice] {
		return domain.ResolveConflictResult{}, domain.NewValidationError("invalid conflict resolution choice %q", choice)
	}

	var updatedMem *domain.BotMemoryEntry
	var updatedSkill *domain.BotSkill

	switch choice {
	case "prefer_memory_update_skill":
		if input.MemoryID != nil && *input.MemoryID != "" && input.SkillID != nil && *input.SkillID != "" {
			mem, err := s.getMemoryByID(ctx, botID, *input.MemoryID)
			if err != nil {
				return domain.ResolveConflictResult{}, err
			}
			sk, err := s.getSkillByID(ctx, botID, *input.SkillID)
			if err != nil {
				return domain.ResolveConflictResult{}, err
			}
			if mem != nil && sk != nil {
				nextContent := strings.TrimSpace(sk.Content) + "\n\n[Updated from Bot Memory " + mem.ID + "]: " + strings.TrimSpace(mem.Content)
				savedSkill, err := s.UpdateSkill(ctx, botID, sk.ID, domain.UpdateSkillInput{
					Content: &nextContent,
				})
				if err != nil {
					return domain.ResolveConflictResult{}, err
				}
				updatedSkill = &savedSkill
			}
		}
	case "prefer_skill_update_memory":
		if input.MemoryID != nil && *input.MemoryID != "" {
			forgot := "forgotten"
			savedMem, err := s.UpdateMemory(ctx, botID, *input.MemoryID, domain.UpdateMemoryInput{
				Status: &forgot,
				Actor:  "user",
			})
			if err != nil {
				return domain.ResolveConflictResult{}, err
			}
			updatedMem = &savedMem
		}
	case "keep_both_once":
		// Keep both assets unchanged; record audit trail only.
	}

	nowISO := s.currentTime().Format(time.RFC3339Nano)
	note := strings.TrimSpace(input.Note)
	if note == "" {
		note = "Resolved memory vs skill conflict with choice " + choice
	}
	_ = insertAuditImmutableTxOrDB(ctx, s.st.DB(), domain.AuditRecord{
		ID:              newID("audit"),
		Actor:           defaultUserID,
		BotID:           &botID,
		Action:          "conflict.resolved:" + choice,
		OriginalRequest: &note,
		ToolCalls:       []string{},
		Result:          &choice,
		TaskID:          input.TaskID,
		CreatedAt:       nowISO,
	})

	if ev, evErr := s.st.Events().Append(ctx, "bot", botID, "context.conflict_resolved", map[string]any{
		"botId":    botID,
		"choice":   choice,
		"memoryId": input.MemoryID,
		"skillId":  input.SkillID,
	}); evErr == nil {
		s.st.Events().Publish(ev)
	}

	return domain.ResolveConflictResult{
		OK:            true,
		Choice:        choice,
		UpdatedMemory: updatedMem,
		UpdatedSkill:  updatedSkill,
	}, nil
}

// --- External Data Directory Status & Migration Bundles ---

// GetExternalDataDirStatus reports the resolved external user data directory and upgrade-safety metadata.
func (s *Service) GetExternalDataDirStatus(ctx context.Context) (domain.ExternalDataDirStatus, error) {
	s.mu.RLock()
	cfg := s.cfg
	s.mu.RUnlock()
	cfg.FillDerivedPaths()

	ver, _ := s.st.SchemaVersion(ctx)
	var secretCount int
	_ = s.st.DB().QueryRowContext(ctx, "SELECT COUNT(*) FROM secret_metadata").Scan(&secretCount)

	vaultInit := false
	if cfg.VaultPath != "" {
		if st, err := os.Stat(cfg.VaultPath); err == nil && !st.IsDir() {
			vaultInit = true
		}
	}

	backupCount := 0
	if cfg.BackupsDir != "" {
		if entries, err := os.ReadDir(cfg.BackupsDir); err == nil {
			for _, ent := range entries {
				if ent.IsDir() || strings.HasSuffix(ent.Name(), ".zip") || strings.HasSuffix(ent.Name(), ".json") {
					backupCount++
				}
			}
		}
	}

	source := cfg.DataDirSource
	if source == "" {
		source = "default"
	}

	return domain.ExternalDataDirStatus{
		DataDir:          cfg.EffectiveDataDir(),
		Source:           source,
		StateDBPath:      cfg.DBPath,
		AssetsDir:        cfg.AssetsDir,
		VaultFilePath:    cfg.VaultPath,
		ArtifactsDir:     cfg.ArtifactsDir,
		BackupsDir:       cfg.BackupsDir,
		UpgradeSafe:      cfg.OutsideAppBundle || !strings.Contains(cfg.EffectiveDataDir(), ".app"),
		SchemaVersion:    ver,
		VaultInitialized: vaultInit,
		SecretCount:      secretCount,
		BackupCount:      backupCount,
	}, nil
}

// ExportMigrationBundle exports Bots, Skills, Memories, Proposals, Schedules, RootGroups, Projects,
// and SecretRefs (strictly excluding any plaintext secret values).
func (s *Service) ExportMigrationBundle(ctx context.Context) (domain.ExportMigrationResult, error) {
	now := s.currentTime()
	nowISO := now.Format(time.RFC3339Nano)

	bots, err := listAllBotsV2(ctx, s.st.DB())
	if err != nil {
		return domain.ExportMigrationResult{}, err
	}
	skills, err := listAllSkills(ctx, s.st.DB())
	if err != nil {
		return domain.ExportMigrationResult{}, err
	}
	memories, err := s.ListMemories(ctx, domain.MemoryFilter{IncludeAll: true})
	if err != nil {
		return domain.ExportMigrationResult{}, err
	}
	archive, err := s.exportMemoryLinks(ctx)
	if err != nil {
		return domain.ExportMigrationResult{}, err
	}
	proposals, err := s.ListMemoryProposals(ctx, "", "")
	if err != nil {
		return domain.ExportMigrationResult{}, err
	}
	schedules, err := listAllSchedulesV2(ctx, s.st.DB())
	if err != nil {
		return domain.ExportMigrationResult{}, err
	}
	rootGroups, err := listAllRootGroups(ctx, s.st.DB())
	if err != nil {
		return domain.ExportMigrationResult{}, err
	}
	projects, err := listAllProjects(ctx, s.st.DB())
	if err != nil {
		return domain.ExportMigrationResult{}, err
	}
	secretRefs, err := listAllSecretRefs(ctx, s.st.DB())
	if err != nil {
		return domain.ExportMigrationResult{}, err
	}

	s.mu.RLock()
	dataDir := s.cfg.EffectiveDataDir()
	s.mu.RUnlock()

	bundle := domain.MigrationAssetBundle{
		MemoryLinkArchive:        archive,
		Format:                   migrationFormat,
		SchemaVersion:            migrationSchemaVersion,
		ExportedAt:               nowISO,
		DataDir:                  dataDir,
		Bots:                     bots,
		Skills:                   skills,
		Memories:                 memories,
		MemoryProposals:          proposals,
		Schedules:                schedules,
		RootGroups:               rootGroups,
		Projects:                 projects,
		SecretRefs:               secretRefs,
		ExcludedPlaintextSecrets: true,
	}

	return domain.ExportMigrationResult{
		Filename: fmt.Sprintf("botvis-assets-%s.botvis-migration.json", now.Format("20060102-150405")),
		Bundle:   bundle,
	}, nil
}

// ImportMigrationBundle restores portable Botvis assets into SQLite and assets/, checking project path
// existence and reporting any secretRefs missing from the local Secret Vault.
func (s *Service) ImportMigrationBundle(ctx context.Context, input domain.ImportMigrationInput) (domain.MigrationImportReport, error) {
	bundle := input.Bundle
	if bundle.Format != migrationFormat {
		return domain.MigrationImportReport{}, domain.NewValidationError("unsupported migration bundle format %q", bundle.Format)
	}

	nowISO := s.currentTime().Format(time.RFC3339Nano)
	report := domain.MigrationImportReport{
		ImportedAt:        nowISO,
		MissingProjects:   []string{},
		MissingSecretRefs: []string{},
		Warnings:          []string{},
	}

	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		for _, rg := range bundle.RootGroups {
			if input.ValidatePaths && !isExistingDir(rg.Path) {
				rg.Status = "error"
				report.Warnings = append(report.Warnings, fmt.Sprintf("Root group path missing: %s", rg.Path))
			}
			if err := upsertRootGroupTx(ctx, tx, rg, nowISO); err != nil {
				return err
			}
			report.RootGroupsImported++
		}

		for _, p := range bundle.Projects {
			if input.ValidatePaths && p.Status != "ignored" && !isExistingDir(p.RealPath) {
				p.Status = "missing"
				p.UpdatedAt = nowISO
				report.MissingProjects = append(report.MissingProjects, p.ID)
			}
			if err := upsertProjectTx(ctx, tx, p, nowISO); err != nil {
				return err
			}
			report.ProjectsImported++
		}

		for _, b := range bundle.Bots {
			if err := upsertBotV2Tx(ctx, tx, b, nowISO); err != nil {
				return err
			}
			report.BotsImported++
		}

		for _, sk := range bundle.Skills {
			if execution.ContainsPlaintextSecret(sk.Content) {
				report.Warnings = append(report.Warnings, fmt.Sprintf("Skipped skill %s: plaintext secret detected", sk.ID))
				continue
			}
			if err := upsertBotSkillTx(ctx, tx, sk); err != nil {
				return err
			}
			report.SkillsImported++
		}

		restored, err := restoreMemoriesTx(ctx, tx, bundle.Memories, bundle.MemoryLinkArchive, &report.Warnings)
		if err != nil {
			return err
		}
		bundle.Memories = restored
		report.MemoriesImported = len(restored)

		for _, prop := range bundle.MemoryProposals {
			if err := upsertMemoryProposalTx(ctx, tx, prop); err != nil {
				return err
			}
		}

		for _, sc := range bundle.Schedules {
			if err := upsertScheduleV2Tx(ctx, tx, sc); err != nil {
				return err
			}
			report.SchedulesImported++
		}

		// Verify referenced secrets exist in local vault metadata.
		localSecrets := map[string]bool{}
		if rows, qErr := tx.QueryContext(ctx, "SELECT secret_ref FROM secret_metadata"); qErr == nil {
			for rows.Next() {
				var ref string
				if rows.Scan(&ref) == nil {
					localSecrets[ref] = true
				}
			}
			rows.Close()
		}
		for _, sr := range bundle.SecretRefs {
			if !localSecrets[sr.SecretRef] {
				report.MissingSecretRefs = append(report.MissingSecretRefs, sr.SecretRef)
			}
		}
		return nil
	})
	if err != nil {
		return domain.MigrationImportReport{}, err
	}

	// Mirror restored bots, memories, and skills to readable asset files.
	if s.st.Assets() != nil {
		for _, b := range bundle.Bots {
			_ = s.st.Assets().SyncBot(b)
		}
		for _, sk := range bundle.Skills {
			_ = s.st.Assets().SyncSkill(sk)
		}
		for _, m := range bundle.Memories {
			_ = s.st.Assets().SyncMemory(m)
		}
	}

	return report, nil
}

// --- Internal Helpers for v0.2 Evolution ---

func detectTopicContradiction(textA, textB string) (topic, optA, optB string, contradicted bool) {
	la := strings.ToLower(textA)
	lb := strings.ToLower(textB)
	for _, group := range conflictDomainGroups {
		foundA := ""
		foundB := ""
		for _, opt := range group.options {
			if matchTokenOption(la, opt) && foundA == "" {
				foundA = opt
			}
			if matchTokenOption(lb, opt) && foundB == "" {
				foundB = opt
			}
		}
		if foundA != "" && foundB != "" && foundA != foundB {
			return group.topic, foundA, foundB, true
		}
	}
	return "", "", "", false
}

func matchTokenOption(lowerText, opt string) bool {
	if strings.ContainsAny(opt, " ") {
		return strings.Contains(lowerText, opt)
	}
	// Non-ASCII (e.g. Chinese) substring match
	for _, r := range opt {
		if r > 127 {
			return strings.Contains(lowerText, opt)
		}
	}
	re, err := regexp.Compile(`(?:^|[^a-z0-9_-])` + regexp.QuoteMeta(opt) + `(?:$|[^a-z0-9_-])`)
	if err != nil {
		return strings.Contains(lowerText, opt)
	}
	return re.MatchString(lowerText)
}

func hasOpposingPolicyDirective(textA, textB string) bool {
	la := strings.ToLower(textA)
	lb := strings.ToLower(textB)
	aDeny := strings.Contains(la, "never ") || strings.Contains(la, "do not ") || strings.Contains(la, "禁止") || strings.Contains(la, "不要")
	bDeny := strings.Contains(lb, "never ") || strings.Contains(lb, "do not ") || strings.Contains(lb, "禁止") || strings.Contains(lb, "不要")
	return aDeny != bDeny
}

func summarizeText(content, fallback string) string {
	s := strings.TrimSpace(content)
	if s == "" {
		s = strings.TrimSpace(fallback)
	}
	if idx := strings.IndexByte(s, '\n'); idx >= 0 {
		s = strings.TrimSpace(s[:idx])
	}
	runes := []rune(s)
	if len(runes) > 120 {
		return string(runes[:120])
	}
	return s
}

func nonEmptyStr(v, fallback string) string {
	if strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return fallback
}

func normalizeMemoryScopeForTarget(targetScope string) string {
	if targetScope == "skill" || targetScope == "" {
		return "bot"
	}
	return targetScope
}

func (s *Service) getMemoryByID(ctx context.Context, botID, memoryID string) (*domain.BotMemoryEntry, error) {
	var row *sql.Row
	if strings.TrimSpace(botID) != "" {
		row = s.st.DB().QueryRowContext(
			ctx,
			store.SelectBotMemories+" WHERE id = ? AND bot_id = ?",
			memoryID, botID,
		)
	} else {
		row = s.st.DB().QueryRowContext(
			ctx,
			store.SelectBotMemories+" WHERE id = ?",
			memoryID,
		)
	}
	m, err := store.ScanBotMemory(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &m, nil
}

func (s *Service) getProposalByID(ctx context.Context, botID, proposalID string) (*domain.MemoryProposal, error) {
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, bot_id, conversation_id, task_id, action, target_scope, target_project_id,
		        target_memory_id, target_skill_id, proposed_content, proposed_summary, proposed_skill_name,
		        category, reason, status, created_at, resolved_at
		 FROM bot_memory_proposals WHERE id = ? AND (? = '' OR bot_id = ?)`,
		proposalID, strings.TrimSpace(botID), strings.TrimSpace(botID),
	)
	p, err := scanMemoryProposal(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &p, nil
}

func (s *Service) getSkillByID(ctx context.Context, botID, skillID string) (*domain.BotSkill, error) {
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, bot_id, name, description, version, triggers, content_ref, content,
		        parameters, secret_refs, enabled, created_at, updated_at
		 FROM bot_skills WHERE id = ? AND (? = '' OR bot_id = ?)`,
		skillID, strings.TrimSpace(botID), strings.TrimSpace(botID),
	)
	sk, err := scanBotSkill(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &sk, nil
}

func (s *Service) getBotFull(ctx context.Context, botID string) (*domain.BotProfile, error) {
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, name, role, enabled, avatar, description, instructions, custom_role_label,
		        project_scope_json, skill_ids, memory_policy_json, default_provider, default_model,
		        policy_ref, tags, capabilities, provider, model, allowed_root_group_ids, allowed_tags,
		        tool_whitelist, skills, permission_mode, trigger_statuses, fallback_bot_id, created_at, updated_at
		 FROM bots WHERE id = ?`,
		botID,
	)
	b, err := scanBotV2(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &b, nil
}

func scanMemoryProposal(row rowScanner) (domain.MemoryProposal, error) {
	var p domain.MemoryProposal
	var convID, taskID, projID, memID, skillID, propSum, propSkill, resolvedAt sql.NullString
	if err := row.Scan(
		&p.ID, &p.BotID, &convID, &taskID, &p.Action, &p.TargetScope, &projID,
		&memID, &skillID, &p.ProposedContent, &propSum, &propSkill,
		&p.Category, &p.Reason, &p.Status, &p.CreatedAt, &resolvedAt,
	); err != nil {
		return domain.MemoryProposal{}, err
	}
	p.ConversationID = scanNullStr(convID)
	p.TaskID = scanNullStr(taskID)
	p.TargetProjectID = scanNullStr(projID)
	p.TargetMemoryID = scanNullStr(memID)
	p.TargetSkillID = scanNullStr(skillID)
	p.ProposedSummary = scanNullStr(propSum)
	p.ProposedSkillName = scanNullStr(propSkill)
	p.ResolvedAt = scanNullStr(resolvedAt)
	return p, nil
}

func upsertMemoryProposalTx(ctx context.Context, tx *sql.Tx, p domain.MemoryProposal) error {
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO bot_memory_proposals (
			id, bot_id, conversation_id, task_id, action, target_scope, target_project_id,
			target_memory_id, target_skill_id, proposed_content, proposed_summary, proposed_skill_name,
			category, reason, status, created_at, resolved_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			proposed_content = excluded.proposed_content,
			proposed_summary = excluded.proposed_summary,
			proposed_skill_name = excluded.proposed_skill_name,
			status = excluded.status,
			resolved_at = excluded.resolved_at`,
		p.ID, p.BotID, nullStrPtr(p.ConversationID), nullStrPtr(p.TaskID), p.Action, p.TargetScope,
		nullStrPtr(p.TargetProjectID), nullStrPtr(p.TargetMemoryID), nullStrPtr(p.TargetSkillID),
		p.ProposedContent, nullStrPtr(p.ProposedSummary), nullStrPtr(p.ProposedSkillName),
		nonEmptyStr(p.Category, "fact"), p.Reason, p.Status, p.CreatedAt, nullStrPtr(p.ResolvedAt),
	)
	return err
}

func scanBotSkill(row rowScanner) (domain.BotSkill, error) {
	var sk domain.BotSkill
	var triggersRaw, paramsRaw, refsRaw string
	var enabled int
	if err := row.Scan(
		&sk.ID, &sk.BotID, &sk.Name, &sk.Description, &sk.Version, &triggersRaw,
		&sk.ContentRef, &sk.Content, &paramsRaw, &refsRaw, &enabled, &sk.CreatedAt, &sk.UpdatedAt,
	); err != nil {
		return domain.BotSkill{}, err
	}
	sk.Triggers = parseJSONStrings(triggersRaw)
	sk.SecretRefs = parseJSONStrings(refsRaw)
	sk.Enabled = enabled != 0
	sk.Parameters = map[string]string{}
	if strings.TrimSpace(paramsRaw) != "" {
		_ = json.Unmarshal([]byte(paramsRaw), &sk.Parameters)
	}
	return sk, nil
}

func upsertBotSkillTx(ctx context.Context, tx *sql.Tx, sk domain.BotSkill) error {
	paramsRaw := "{}"
	if sk.Parameters != nil {
		if b, err := json.Marshal(sk.Parameters); err == nil {
			paramsRaw = string(b)
		}
	}
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO bot_skills (
			id, bot_id, name, description, version, triggers, content_ref, content,
			parameters, secret_refs, enabled, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			description = excluded.description,
			version = excluded.version,
			triggers = excluded.triggers,
			content_ref = excluded.content_ref,
			content = excluded.content,
			parameters = excluded.parameters,
			secret_refs = excluded.secret_refs,
			enabled = excluded.enabled,
			updated_at = excluded.updated_at`,
		sk.ID, sk.BotID, sk.Name, sk.Description, nonEmptyStr(sk.Version, "1.0.0"),
		mustJSON(nonNilStrings(sk.Triggers)), sk.ContentRef, sk.Content,
		paramsRaw, mustJSON(nonNilStrings(sk.SecretRefs)), boolInt(sk.Enabled),
		sk.CreatedAt, sk.UpdatedAt,
	)
	return err
}

func attachSkillIDToBotTx(ctx context.Context, tx *sql.Tx, botID, skillID, nowISO string) error {
	var raw string
	if err := tx.QueryRowContext(ctx, "SELECT skill_ids FROM bots WHERE id = ?", botID).Scan(&raw); err != nil {
		return err
	}
	ids := parseJSONStrings(raw)
	for _, id := range ids {
		if id == skillID {
			return nil
		}
	}
	ids = append(ids, skillID)
	_, err := tx.ExecContext(ctx, "UPDATE bots SET skill_ids = ?, updated_at = ? WHERE id = ?", mustJSON(ids), nowISO, botID)
	return err
}

func detachSkillIDFromBotTx(ctx context.Context, tx *sql.Tx, botID, skillID, nowISO string) error {
	var raw string
	if err := tx.QueryRowContext(ctx, "SELECT skill_ids FROM bots WHERE id = ?", botID).Scan(&raw); err != nil {
		return err
	}
	ids := parseJSONStrings(raw)
	filtered := make([]string, 0, len(ids))
	for _, id := range ids {
		if id != skillID {
			filtered = append(filtered, id)
		}
	}
	_, err := tx.ExecContext(ctx, "UPDATE bots SET skill_ids = ?, updated_at = ? WHERE id = ?", mustJSON(filtered), nowISO, botID)
	return err
}

func scanBotV2(row rowScanner) (domain.BotProfile, error) {
	var b domain.BotProfile
	var enabled int
	var avatar, desc, instr, customRole, defProv, defMod, polRef, prov, model, permMode, fb sql.NullString
	var scopeRaw, skillIDsRaw, memPolRaw, tagsRaw, capsRaw, argRaw, atRaw, twRaw, skRaw, tsRaw string
	if err := row.Scan(
		&b.ID, &b.Name, &b.Role, &enabled, &avatar, &desc, &instr, &customRole,
		&scopeRaw, &skillIDsRaw, &memPolRaw, &defProv, &defMod,
		&polRef, &tagsRaw, &capsRaw, &prov, &model, &argRaw, &atRaw, &twRaw, &skRaw,
		&permMode, &tsRaw, &fb, &b.CreatedAt, &b.UpdatedAt,
	); err != nil {
		return domain.BotProfile{}, err
	}
	b.Enabled = enabled == 1
	b.Avatar = scanNullStr(avatar)
	b.Description = desc.String
	b.Instructions = instr.String
	b.CustomRoleLabel = scanNullStr(customRole)
	sc := domain.DefaultBotProjectScope()
	if strings.TrimSpace(scopeRaw) != "" {
		_ = json.Unmarshal([]byte(scopeRaw), &sc)
	}
	b.ProjectScope = &sc
	b.SkillIDs = parseJSONStrings(skillIDsRaw)
	mp := domain.DefaultBotMemoryPolicy()
	if strings.TrimSpace(memPolRaw) != "" {
		_ = json.Unmarshal([]byte(memPolRaw), &mp)
	}
	b.MemoryPolicy = &mp
	b.PolicyRef = scanNullStr(polRef)
	p := nonEmptyStr(defProv.String, prov.String)
	m := nonEmptyStr(defMod.String, model.String)
	b.DefaultProvider = p
	b.Provider = p
	b.DefaultModel = m
	b.Model = m
	b.PermissionMode = permMode.String
	b.FallbackBotID = scanNullStr(fb)
	b.Tags = parseJSONStrings(tagsRaw)
	b.Capabilities = parseJSONStrings(capsRaw)
	b.AllowedRootGroupIDs = parseJSONStrings(argRaw)
	b.AllowedTags = parseJSONStrings(atRaw)
	b.ToolWhitelist = parseJSONStrings(twRaw)
	b.Skills = parseJSONStrings(skRaw)
	b.TriggerStatuses = parseJSONStrings(tsRaw)
	return b, nil
}

func listAllBotsV2(ctx context.Context, db *sql.DB) ([]domain.BotProfile, error) {
	rows, err := db.QueryContext(
		ctx,
		`SELECT id, name, role, enabled, avatar, description, instructions, custom_role_label,
		        project_scope_json, skill_ids, memory_policy_json, default_provider, default_model,
		        policy_ref, tags, capabilities, provider, model, allowed_root_group_ids, allowed_tags,
		        tool_whitelist, skills, permission_mode, trigger_statuses, fallback_bot_id, created_at, updated_at
		 FROM bots ORDER BY name ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.BotProfile{}
	for rows.Next() {
		b, err := scanBotV2(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

func upsertBotV2Tx(ctx context.Context, tx *sql.Tx, b domain.BotProfile, nowISO string) error {
	sc := domain.DefaultBotProjectScope()
	if b.ProjectScope != nil && b.ProjectScope.Mode != "" {
		sc = *b.ProjectScope
	}
	mp := domain.DefaultBotMemoryPolicy()
	if b.MemoryPolicy != nil {
		mp = *b.MemoryPolicy
	}
	scopeRaw, _ := json.Marshal(sc)
	policyRaw, _ := json.Marshal(mp)
	prov := nonEmptyStr(b.DefaultProvider, b.Provider)
	mod := nonEmptyStr(b.DefaultModel, b.Model)
	createdAt := nonEmptyStr(b.CreatedAt, nowISO)
	updatedAt := nonEmptyStr(b.UpdatedAt, nowISO)
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO bots (
			id, name, role, enabled, avatar, description, instructions, custom_role_label,
			project_scope_json, skill_ids, memory_policy_json, default_provider, default_model,
			policy_ref, tags, capabilities, provider, model, allowed_root_group_ids, allowed_tags,
			tool_whitelist, skills, permission_mode, trigger_statuses, fallback_bot_id, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			role = excluded.role,
			enabled = excluded.enabled,
			description = excluded.description,
			instructions = excluded.instructions,
			custom_role_label = excluded.custom_role_label,
			project_scope_json = excluded.project_scope_json,
			skill_ids = excluded.skill_ids,
			memory_policy_json = excluded.memory_policy_json,
			default_provider = excluded.default_provider,
			default_model = excluded.default_model,
			provider = excluded.provider,
			model = excluded.model,
			permission_mode = excluded.permission_mode,
			updated_at = excluded.updated_at`,
		b.ID, b.Name, b.Role, boolInt(b.Enabled), nullStrPtr(b.Avatar), nullIfEmpty(b.Description),
		nullIfEmpty(b.Instructions), nullStrPtr(b.CustomRoleLabel), string(scopeRaw),
		mustJSON(nonNilStrings(b.SkillIDs)), string(policyRaw), nullIfEmpty(prov), nullIfEmpty(mod),
		nullStrPtr(b.PolicyRef), mustJSON(nonNilStrings(b.Tags)), mustJSON(nonNilStrings(b.Capabilities)),
		nullIfEmpty(prov), nullIfEmpty(mod), mustJSON(nonNilStrings(b.AllowedRootGroupIDs)),
		mustJSON(nonNilStrings(b.AllowedTags)), mustJSON(nonNilStrings(b.ToolWhitelist)),
		mustJSON(nonNilStrings(b.Skills)), nullIfEmpty(b.PermissionMode),
		mustJSON(nonNilStrings(b.TriggerStatuses)), nullStrPtr(b.FallbackBotID), createdAt, updatedAt,
	)
	return err
}

func listAllSkills(ctx context.Context, db *sql.DB) ([]domain.BotSkill, error) {
	rows, err := db.QueryContext(
		ctx,
		`SELECT id, bot_id, name, description, version, triggers, content_ref, content,
		        parameters, secret_refs, enabled, created_at, updated_at
		 FROM bot_skills ORDER BY created_at ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.BotSkill{}
	for rows.Next() {
		sk, err := scanBotSkill(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, sk)
	}
	return out, rows.Err()
}

func listAllSchedulesV2(ctx context.Context, db *sql.DB) ([]domain.Schedule, error) {
	rows, err := db.QueryContext(
		ctx,
		`SELECT id, name, prompt_template, cron, timezone, enabled, target_scope,
		        project_scope_mode, filter_tags, target_project_ids, bot_id,
		        inherit_bot_memory, inherit_bot_skills, executor_override_json, report_conversation_id,
		        notify_policy, concurrency_policy, misfire_policy, max_active_occurrences,
		        next_run_at, last_run_at, created_at, updated_at
		 FROM schedules ORDER BY created_at DESC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.Schedule{}
	for rows.Next() {
		var sc domain.Schedule
		var enabled, inhMem, inhSkills int
		var filterTagsRaw, projRaw string
		var execOverRaw, repConv, nextRun, lastRun sql.NullString
		if err := rows.Scan(
			&sc.ID, &sc.Name, &sc.PromptTemplate, &sc.Cron, &sc.Timezone, &enabled, &sc.TargetScope,
			&sc.ProjectScopeMode, &filterTagsRaw, &projRaw, &sc.BotID,
			&inhMem, &inhSkills, &execOverRaw, &repConv,
			&sc.NotifyPolicy, &sc.ConcurrencyPolicy, &sc.MisfirePolicy, &sc.MaxActiveOccurrences,
			&nextRun, &lastRun, &sc.CreatedAt, &sc.UpdatedAt,
		); err != nil {
			return nil, err
		}
		if sc.NotifyPolicy != "on_report" && sc.NotifyPolicy != "on_failure" {
			sc.NotifyPolicy = "always"
		}
		sc.Enabled = enabled == 1
		sc.InheritBotMemory = inhMem == 1
		sc.InheritBotSkills = inhSkills == 1
		sc.FilterTags = parseJSONStrings(filterTagsRaw)
		sc.TargetProjectIDs = parseJSONStrings(projRaw)
		sc.ReportConversationID = scanNullStr(repConv)
		sc.NextRunAt = scanNullStr(nextRun)
		sc.LastRunAt = scanNullStr(lastRun)
		if execOverRaw.Valid && strings.TrimSpace(execOverRaw.String) != "" && execOverRaw.String != "null" {
			var spec domain.DynamicExecutorSpec
			if json.Unmarshal([]byte(execOverRaw.String), &spec) == nil {
				sc.ExecutorOverride = &spec
			}
		}
		out = append(out, sc)
	}
	return out, rows.Err()
}

func upsertScheduleV2Tx(ctx context.Context, tx *sql.Tx, sc domain.Schedule) error {
	mode := nonEmptyStr(sc.ProjectScopeMode, "inherit_bot")
	var execRaw any
	if sc.ExecutorOverride != nil {
		if b, err := json.Marshal(sc.ExecutorOverride); err == nil {
			execRaw = string(b)
		}
	}
	notifyPolicy := nonEmptyStr(sc.NotifyPolicy, "always")
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO schedules (
			id, name, prompt_template, cron, timezone, enabled, target_scope,
			project_scope_mode, filter_tags, target_project_ids, bot_id,
			inherit_bot_memory, inherit_bot_skills, executor_override_json, report_conversation_id,
			notify_policy, concurrency_policy, misfire_policy, max_active_occurrences,
			next_run_at, last_run_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			prompt_template = excluded.prompt_template,
			cron = excluded.cron,
			timezone = excluded.timezone,
			enabled = excluded.enabled,
			target_scope = excluded.target_scope,
			project_scope_mode = excluded.project_scope_mode,
			filter_tags = excluded.filter_tags,
			target_project_ids = excluded.target_project_ids,
			bot_id = excluded.bot_id,
			inherit_bot_memory = excluded.inherit_bot_memory,
			inherit_bot_skills = excluded.inherit_bot_skills,
			executor_override_json = excluded.executor_override_json,
			report_conversation_id = excluded.report_conversation_id,
			notify_policy = excluded.notify_policy,
			updated_at = excluded.updated_at`,
		sc.ID, sc.Name, sc.PromptTemplate, sc.Cron, sc.Timezone, boolInt(sc.Enabled), sc.TargetScope,
		mode, mustJSON(nonNilStrings(sc.FilterTags)), mustJSON(nonNilStrings(sc.TargetProjectIDs)), sc.BotID,
		boolInt(sc.InheritBotMemory), boolInt(sc.InheritBotSkills), execRaw, nullStrPtr(sc.ReportConversationID),
		notifyPolicy, nonEmptyStr(sc.ConcurrencyPolicy, "skip"), nonEmptyStr(sc.MisfirePolicy, "run_once"),
		maxInt(sc.MaxActiveOccurrences, 1), nullStrPtr(sc.NextRunAt), nullStrPtr(sc.LastRunAt),
		sc.CreatedAt, sc.UpdatedAt,
	)
	return err
}

func listAllSecretRefs(ctx context.Context, db *sql.DB) ([]domain.MigrationSecretRef, error) {
	rows, err := db.QueryContext(ctx, "SELECT key, secret_ref, scope, label FROM secret_metadata ORDER BY key ASC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.MigrationSecretRef{}
	for rows.Next() {
		var sr domain.MigrationSecretRef
		if err := rows.Scan(&sr.Key, &sr.SecretRef, &sr.Scope, &sr.Label); err != nil {
			return nil, err
		}
		out = append(out, sr)
	}
	return out, rows.Err()
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
