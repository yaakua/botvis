package inbox

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

const (
	defaultScheduleAutoArchiveAfterDays = 7
	defaultCompactAfterDays             = 15
)

type conversationScanner interface {
	Scan(dest ...any) error
}

func scanConversationRow(row conversationScanner) (domain.Conversation, error) {
	var c domain.Conversation
	var botID, projectID, archivedAt, compactedAt, compactedSummary sql.NullString
	if err := row.Scan(
		&c.ID,
		&botID,
		&c.Title,
		&c.Scope,
		&projectID,
		&archivedAt,
		&compactedAt,
		&compactedSummary,
		&c.CreatedAt,
		&c.UpdatedAt,
	); err != nil {
		return domain.Conversation{}, err
	}
	if botID.Valid {
		v := botID.String
		c.BotID = &v
	}
	if projectID.Valid {
		v := projectID.String
		c.ProjectID = &v
	}
	if archivedAt.Valid {
		v := archivedAt.String
		c.ArchivedAt = &v
	}
	if compactedAt.Valid {
		v := compactedAt.String
		c.CompactedAt = &v
	}
	if compactedSummary.Valid {
		v := compactedSummary.String
		c.CompactedSummary = &v
	}
	return c, nil
}

// GetConversation returns a single conversation by ID.
func (s *Service) GetConversation(ctx context.Context, conversationID string) (domain.Conversation, error) {
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, bot_id, title, scope, project_id, archived_at, compacted_at, compacted_summary, created_at, updated_at
		 FROM conversations WHERE id = ?`,
		strings.TrimSpace(conversationID),
	)
	c, err := scanConversationRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Conversation{}, domain.NewNotFoundError("conversation %q not found", conversationID)
	}
	if err != nil {
		return domain.Conversation{}, fmt.Errorf("get conversation: %w", err)
	}
	return c, nil
}

// ArchiveConversation marks a conversation as archived without altering its last-activity updated_at.
func (s *Service) ArchiveConversation(ctx context.Context, conversationID string) (domain.Conversation, error) {
	conv, err := s.GetConversation(ctx, conversationID)
	if err != nil {
		return domain.Conversation{}, err
	}
	if conv.ArchivedAt != nil {
		return conv, nil
	}
	nowISO := s.nowISO()
	if _, err := s.st.DB().ExecContext(
		ctx,
		"UPDATE conversations SET archived_at = ? WHERE id = ? AND archived_at IS NULL",
		nowISO,
		conv.ID,
	); err != nil {
		return domain.Conversation{}, fmt.Errorf("archive conversation: %w", err)
	}
	return s.GetConversation(ctx, conv.ID)
}

// UnarchiveConversation restores an archived conversation.
func (s *Service) UnarchiveConversation(ctx context.Context, conversationID string) (domain.Conversation, error) {
	conv, err := s.GetConversation(ctx, conversationID)
	if err != nil {
		return domain.Conversation{}, err
	}
	nowISO := s.nowISO()
	if _, err := s.st.DB().ExecContext(
		ctx,
		"UPDATE conversations SET archived_at = NULL, updated_at = ? WHERE id = ?",
		nowISO,
		conv.ID,
	); err != nil {
		return domain.Conversation{}, fmt.Errorf("unarchive conversation: %w", err)
	}
	return s.GetConversation(ctx, conv.ID)
}

func (s *Service) findBusyConversationIDs(ctx context.Context) (map[string]bool, error) {
	busy := map[string]bool{}
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT DISTINCT conversation_id FROM approvals WHERE status = 'pending' AND conversation_id IS NOT NULL`,
	)
	if err == nil {
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil && id != "" {
				busy[id] = true
			}
		}
		rows.Close()
	}
	tRows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT DISTINCT t.source_conversation_id
		 FROM tasks t
		 WHERE t.source_conversation_id IS NOT NULL
		   AND t.archived_at IS NULL
		   AND (
		     t.needs_action = 1
		     OR t.status IN ('in_progress', 'needs_user', 'approval')
		     OR EXISTS (
		       SELECT 1 FROM runs r
		       WHERE r.task_id = t.id
		         AND r.status IN ('queued', 'running', 'checkpointing', 'handoff')
		     )
		   )`,
	)
	if err == nil {
		for tRows.Next() {
			var id string
			if tRows.Scan(&id) == nil && id != "" {
				busy[id] = true
			}
		}
		tRows.Close()
	}
	return busy, nil
}

// BulkArchiveConversations archives multiple non-busy conversations in a single pass.
func (s *Service) BulkArchiveConversations(ctx context.Context, input domain.BulkArchiveConversationsInput) (domain.BulkArchiveConversationsResult, error) {
	busy, _ := s.findBusyConversationIDs(ctx)
	excluded := map[string]bool{}
	for _, id := range input.ExcludeConversationIDs {
		excluded[strings.TrimSpace(id)] = true
	}

	var candidates []string
	if len(input.ConversationIDs) > 0 {
		for _, id := range input.ConversationIDs {
			trimmed := strings.TrimSpace(id)
			if trimmed == "" || busy[trimmed] || excluded[trimmed] {
				continue
			}
			candidates = append(candidates, trimmed)
		}
	} else {
		convs, err := s.ListConversations(ctx, domain.ConversationFilter{
			BotID:           input.BotID,
			IncludeArchived: false,
		})
		if err != nil {
			return domain.BulkArchiveConversationsResult{}, err
		}
		onlySchedule := input.Scope == "schedule_read_idle"
		for _, c := range convs {
			if busy[c.ID] || excluded[c.ID] {
				continue
			}
			if onlySchedule && !strings.HasPrefix(c.ID, "conv_sched_") {
				continue
			}
			candidates = append(candidates, c.ID)
		}
	}

	nowISO := s.nowISO()
	archived := []domain.Conversation{}
	archivedIDs := []string{}
	for _, cid := range candidates {
		res, err := s.st.DB().ExecContext(
			ctx,
			"UPDATE conversations SET archived_at = ? WHERE id = ? AND archived_at IS NULL",
			nowISO,
			cid,
		)
		if err != nil {
			continue
		}
		if n, _ := res.RowsAffected(); n > 0 {
			if updated, err := s.GetConversation(ctx, cid); err == nil {
				archived = append(archived, updated)
				archivedIDs = append(archivedIDs, updated.ID)
			}
		}
	}

	return domain.BulkArchiveConversationsResult{
		ArchivedCount: len(archived),
		ArchivedIDs:   archivedIDs,
		Conversations: archived,
	}, nil
}

func truncateRunes(s string, max int) string {
	cleaned := strings.Join(strings.Fields(strings.TrimSpace(s)), " ")
	if utf8.RuneCountInString(cleaned) <= max {
		return cleaned
	}
	runes := []rune(cleaned)
	return strings.TrimSpace(string(runes[:max-1])) + "…"
}

func (s *Service) buildConversationSummary(ctx context.Context, conv domain.Conversation) string {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT sender_type, content FROM conversation_messages WHERE conversation_id = ? ORDER BY sequence ASC`,
		conv.ID,
	)
	if err != nil {
		return truncateRunes(conv.Title, 200)
	}
	defer rows.Close()
	var firstUser, lastAssistant string
	for rows.Next() {
		var sender string
		var content sql.NullString
		if rows.Scan(&sender, &content) != nil || !content.Valid {
			continue
		}
		text := strings.TrimSpace(content.String)
		if text == "" {
			continue
		}
		if sender == "user" && firstUser == "" {
			firstUser = truncateRunes(text, 180)
		} else if sender == "bot" || sender == "system" {
			lastAssistant = truncateRunes(text, 360)
		}
	}
	var parts []string
	if firstUser != "" {
		parts = append(parts, "Request: "+firstUser)
	}
	if lastAssistant != "" {
		parts = append(parts, "Summary: "+lastAssistant)
	}
	if len(parts) == 0 {
		return truncateRunes(conv.Title, 200)
	}
	return truncateRunes(strings.Join(parts, "\n"), 700)
}

func (s *Service) inspectDBStorage(ctx context.Context) (dbBytes int64, reclaimableBytes int64, autoVacuum int) {
	var pageCount, freelistCount, pageSize int64
	_ = s.st.DB().QueryRowContext(ctx, "PRAGMA page_count").Scan(&pageCount)
	_ = s.st.DB().QueryRowContext(ctx, "PRAGMA freelist_count").Scan(&freelistCount)
	_ = s.st.DB().QueryRowContext(ctx, "PRAGMA page_size").Scan(&pageSize)
	_ = s.st.DB().QueryRowContext(ctx, "PRAGMA auto_vacuum").Scan(&autoVacuum)
	return pageCount * pageSize, freelistCount * pageSize, autoVacuum
}

// GetConversationMaintenanceStatus returns conversation counts and storage size accounting.
func (s *Service) GetConversationMaintenanceStatus(ctx context.Context) (domain.ConversationMaintenanceStatus, error) {
	var total, active, archived, compacted int
	err := s.st.DB().QueryRowContext(
		ctx,
		`SELECT
		   COUNT(*),
		   COALESCE(SUM(CASE WHEN archived_at IS NULL THEN 1 ELSE 0 END), 0),
		   COALESCE(SUM(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END), 0),
		   COALESCE(SUM(CASE WHEN compacted_at IS NOT NULL THEN 1 ELSE 0 END), 0)
		 FROM conversations`,
	).Scan(&total, &active, &archived, &compacted)
	if err != nil {
		return domain.ConversationMaintenanceStatus{}, fmt.Errorf("query conversation maintenance stats: %w", err)
	}
	dbBytes, reclaimableBytes, _ := s.inspectDBStorage(ctx)
	s.mu.RLock()
	var lastReport *domain.ConversationMaintenanceReport
	if s.lastMaintenanceReport != nil {
		cp := *s.lastMaintenanceReport
		lastReport = &cp
	}
	s.mu.RUnlock()
	return domain.ConversationMaintenanceStatus{
		TotalConversations:     total,
		ActiveConversations:    active,
		ArchivedConversations:  archived,
		CompactedConversations: compacted,
		DatabaseBytes:          dbBytes,
		ReclaimableBytes:       reclaimableBytes,
		LastReport:             lastReport,
	}, nil
}

// RunConversationMaintenance auto-archives stale conversations, compacts cold ones preserving summaries, and reclaims SQLite space.
func (s *Service) RunConversationMaintenance(ctx context.Context, input domain.RunConversationMaintenanceInput) (domain.ConversationMaintenanceReport, error) {
	trigger := strings.TrimSpace(input.Trigger)
	if trigger != "automatic" && trigger != "manual" {
		trigger = "manual"
	}
	schedDays := defaultScheduleAutoArchiveAfterDays
	if input.ScheduleAutoArchiveAfterDays != nil {
		schedDays = *input.ScheduleAutoArchiveAfterDays
	}
	convDays := 0
	if input.ConversationAutoArchiveAfterDays != nil {
		convDays = *input.ConversationAutoArchiveAfterDays
	}
	compactDays := defaultCompactAfterDays
	if input.CompactAfterDays != nil {
		compactDays = *input.CompactAfterDays
	}

	now := s.now().UTC()
	nowISO := now.Format(time.RFC3339Nano)
	busy, _ := s.findBusyConversationIDs(ctx)

	all, err := s.ListConversations(ctx, domain.ConversationFilter{IncludeArchived: true})
	if err != nil {
		return domain.ConversationMaintenanceReport{}, err
	}

	archivedCount := 0
	compactedCount := 0
	purgedMessageCount := 0
	purgedOccurrenceCount := 0

	schedCutoff := now.Add(-time.Duration(schedDays) * 24 * time.Hour).Format(time.RFC3339Nano)
	convCutoff := now.Add(-time.Duration(convDays) * 24 * time.Hour).Format(time.RFC3339Nano)
	compactCutoff := now.Add(-time.Duration(compactDays) * 24 * time.Hour).Format(time.RFC3339Nano)

	for _, c := range all {
		if c.ArchivedAt != nil || busy[c.ID] {
			continue
		}
		isSched := strings.HasPrefix(c.ID, "conv_sched_")
		shouldArchive := (isSched && schedDays > 0 && c.UpdatedAt <= schedCutoff) ||
			(!isSched && convDays > 0 && c.UpdatedAt <= convCutoff)
		if !shouldArchive {
			continue
		}
		if res, err := s.st.DB().ExecContext(
			ctx,
			"UPDATE conversations SET archived_at = ? WHERE id = ? AND archived_at IS NULL",
			nowISO,
			c.ID,
		); err == nil {
			if n, _ := res.RowsAffected(); n > 0 {
				archivedCount++
			}
		}
	}

	if compactDays > 0 {
		refreshed, err := s.ListConversations(ctx, domain.ConversationFilter{ArchivedOnly: true})
		if err == nil {
			for _, c := range refreshed {
				if c.CompactedAt != nil || busy[c.ID] {
					continue
				}
				if c.UpdatedAt > compactCutoff {
					continue
				}
				summary := s.buildConversationSummary(ctx, c)
				delRes, err := s.st.DB().ExecContext(ctx, "DELETE FROM conversation_messages WHERE conversation_id = ?", c.ID)
				if err != nil {
					continue
				}
				if n, _ := delRes.RowsAffected(); n > 0 {
					purgedMessageCount += int(n)
				}
				if _, err := s.st.DB().ExecContext(
					ctx,
					`UPDATE conversations SET compacted_at = ?, compacted_summary = ? WHERE id = ?`,
					nowISO,
					summary,
					c.ID,
				); err == nil {
					compactedCount++
				}
			}
		}

		if occRes, err := s.st.DB().ExecContext(
			ctx,
			`DELETE FROM schedule_occurrences
			 WHERE status IN ('completed', 'failed', 'skipped', 'canceled')
			   AND COALESCE(completed_at, started_at, scheduled_at) <= ?`,
			compactCutoff,
		); err == nil {
			if n, _ := occRes.RowsAffected(); n > 0 {
				purgedOccurrenceCount = int(n)
			}
		}
	}

	prunedAuxCount := s.pruneAuxiliaryHistory(ctx, now)
	prunedArtifacts := 0
	if art := s.st.Artifacts(); art != nil {
		prunedArtifacts, _, _ = art.Prune(ctx, 30*24*time.Hour, 400*1024*1024)
	}

	beforeBytes, reclaimableBefore, autoVacuum := s.inspectDBStorage(ctx)
	if autoVacuum == 2 {
		remainingFree := reclaimableBefore
		reclaimedAny := false
		for i := 0; i < 64 && remainingFree > 0; i++ {
			_, _ = s.st.DB().ExecContext(ctx, "PRAGMA incremental_vacuum(1024)")
			_, nextFree, _ := s.inspectDBStorage(ctx)
			if nextFree >= remainingFree {
				break
			}
			reclaimedAny = true
			remainingFree = nextFree
		}
		if reclaimedAny {
			_, _ = s.st.DB().ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)")
		} else {
			_, _ = s.st.DB().ExecContext(ctx, "PRAGMA wal_checkpoint(PASSIVE)")
		}
	} else if (trigger == "manual" || purgedMessageCount > 0 || purgedOccurrenceCount > 0 || prunedAuxCount > 0 || prunedArtifacts > 0) && reclaimableBefore > 0 {
		_, _ = s.st.DB().ExecContext(ctx, "PRAGMA auto_vacuum = INCREMENTAL")
		_, _ = s.st.DB().ExecContext(ctx, "VACUUM")
		_, _ = s.st.DB().ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)")
	}
	_, _ = s.st.DB().ExecContext(ctx, "PRAGMA optimize;")
	afterBytes, reclaimableAfter, _ := s.inspectDBStorage(ctx)
	reclaimed := beforeBytes - afterBytes
	if reclaimed < 0 {
		reclaimed = 0
	}

	report := domain.ConversationMaintenanceReport{
		Trigger:               trigger,
		RanAt:                 nowISO,
		ArchivedCount:         archivedCount,
		CompactedCount:        compactedCount,
		PurgedMessageCount:    purgedMessageCount,
		PurgedHostThreadCount: 0,
		PurgedOccurrenceCount: purgedOccurrenceCount,
		ReclaimedBytes:        reclaimed,
		DatabaseBytes:         afterBytes,
		ReclaimableBytes:      reclaimableAfter,
	}
	s.mu.Lock()
	reportCopy := report
	s.lastMaintenanceReport = &reportCopy
	s.mu.Unlock()
	return report, nil
}

func (s *Service) pruneAuxiliaryHistory(ctx context.Context, now time.Time) int {
	nowISO := now.Format(time.RFC3339Nano)
	cutoff7d := now.Add(-7 * 24 * time.Hour).Format(time.RFC3339Nano)
	cutoff14d := now.Add(-14 * 24 * time.Hour).Format(time.RFC3339Nano)
	cutoff30d := now.Add(-30 * 24 * time.Hour).Format(time.RFC3339Nano)
	cutoff90d := now.Add(-90 * 24 * time.Hour).Format(time.RFC3339Nano)

	total := 0
	execDelete := func(query string, args ...any) {
		res, err := s.st.DB().ExecContext(ctx, query, args...)
		if err != nil {
			return
		}
		if n, err := res.RowsAffected(); err == nil && n > 0 {
			total += int(n)
		}
	}

	execDelete(
		`DELETE FROM idempotency_keys
		 WHERE (expires_at IS NOT NULL AND expires_at <= ?)
		    OR created_at < ?`,
		nowISO,
		cutoff7d,
	)
	execDelete(
		`DELETE FROM domain_events
		 WHERE occurred_at < ?
		   AND global_seq NOT IN (
		     SELECT global_seq FROM domain_events ORDER BY global_seq DESC LIMIT 2000
		   )`,
		cutoff30d,
	)
	execDelete(
		`DELETE FROM run_events
		 WHERE occurred_at < ?
		   AND run_id NOT IN (
		     SELECT id FROM runs WHERE status IN ('queued', 'running', 'checkpointing', 'handoff')
		   )`,
		cutoff30d,
	)
	execDelete(
		`DELETE FROM project_health
		 WHERE observed_at < ?
		   AND id NOT IN (
		     SELECT id FROM (
		       SELECT id,
		         ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY observed_at DESC, id DESC) AS rn
		       FROM project_health
		     ) WHERE rn <= 5
		   )`,
		cutoff30d,
	)
	execDelete(
		`DELETE FROM quota_snapshots
		 WHERE observed_at < ?
		   AND id NOT IN (
		     SELECT id FROM (
		       SELECT id,
		         ROW_NUMBER() OVER (
		           PARTITION BY account_id, provider, COALESCE(model, ''), window
		           ORDER BY observed_at DESC, id DESC
		         ) AS rn
		       FROM quota_snapshots
		     ) WHERE rn <= 3
		   )`,
		cutoff14d,
	)
	execDelete("DELETE FROM secret_access_logs WHERE created_at < ?", cutoff90d)
	execDelete("DELETE FROM audit_records WHERE created_at < ?", cutoff90d)

	return total
}
