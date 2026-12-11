package scheduler

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/robfig/cron/v3"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/router"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

// Compile-time check that Service implements domain.SchedulerService.
var _ domain.SchedulerService = (*Service)(nil)

var standardCronParser = cron.NewParser(
	cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow | cron.Descriptor,
)

const defaultPollInterval = 15 * time.Second

// Option configures a scheduler Service.
type Option func(*Service)

// WithPollInterval configures how frequently Start(ctx) checks for due schedules.
func WithPollInterval(d time.Duration) Option {
	return func(s *Service) {
		if d > 0 {
			s.pollInterval = d
		}
	}
}

// WithClock overrides the clock used for cron evaluation and timestamps.
func WithClock(now func() time.Time) Option {
	return func(s *Service) {
		if now != nil {
			s.now = now
		}
	}
}

// WithOnTriggered registers an optional callback invoked after a schedule triggers an occurrence.
func WithOnTriggered(fn func(context.Context, domain.TriggerScheduleResult)) Option {
	return func(s *Service) {
		s.onTriggered = fn
	}
}

// WithRouter injects RouterService for resolving Bot managed project scopes at trigger time.
func WithRouter(r domain.RouterService) Option {
	return func(s *Service) {
		s.router = r
	}
}

// WithGovernance injects GovernanceService for assembling Bot memory + skills context at trigger time.
func WithGovernance(g domain.GovernanceService) Option {
	return func(s *Service) {
		s.governance = g
	}
}

// WithExecution injects ExecutionService so triggered schedule occurrences launch real provider runs.
func WithExecution(e domain.ExecutionService) Option {
	return func(s *Service) {
		s.execution = e
	}
}

// WithSkipBackgroundTick registers a predicate checked before each background polling tick.
// When it returns true (for example, while an upstream Node runtime owns schedule execution
// against the same SQLite database), the Go loop skips evaluating due schedules so it does
// not race with upstream or fail occurrences that rely on upstream-managed providers.
func WithSkipBackgroundTick(fn func() bool) Option {
	return func(s *Service) {
		s.skipBackgroundTick = fn
	}
}

// EvaluateScheduleResult summarizes due triggers and skipped misfires for one schedule.
type EvaluateScheduleResult struct {
	ScheduleID           string                      `json:"scheduleId"`
	TriggeredOccurrences []domain.ScheduleOccurrence `json:"triggeredOccurrences"`
	SkippedMisfires      int                         `json:"skippedMisfires"`
}

// Service implements domain.SchedulerService plus a background cron evaluation loop.
type Service struct {
	st                 *store.Store
	inbox              domain.InboxService
	router             domain.RouterService
	governance         domain.GovernanceService
	execution          domain.ExecutionService
	pollInterval       time.Duration
	now                func() time.Time
	onTriggered        func(context.Context, domain.TriggerScheduleResult)
	skipBackgroundTick func() bool

	mu     sync.Mutex
	runCtx context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup
}

// NewService constructs a new scheduler Service.
func NewService(st *store.Store, inbox domain.InboxService, opts ...Option) *Service {
	s := &Service{
		st:           st,
		inbox:        inbox,
		pollInterval: defaultPollInterval,
		now:          func() time.Time { return time.Now().UTC() },
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// Start launches the background schedule polling loop until ctx is cancelled or Stop() is called.
// Calling Start while already running is a no-op.
func (s *Service) Start(ctx context.Context) {
	s.mu.Lock()
	if s.cancel != nil {
		s.mu.Unlock()
		return
	}
	loopCtx, cancel := context.WithCancel(ctx)
	s.runCtx = loopCtx
	s.cancel = cancel
	interval := s.pollInterval
	s.wg.Add(1)
	s.mu.Unlock()

	go func() {
		defer s.wg.Done()
		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		evalIfActive := func() {
			if s.skipBackgroundTick != nil && s.skipBackgroundTick() {
				return
			}
			_, _ = s.EvaluateDueSchedules(loopCtx)
		}

		evalIfActive()
		for {
			select {
			case <-loopCtx.Done():
				return
			case <-ticker.C:
				evalIfActive()
			}
		}
	}()
}

// Stop halts the background polling loop and waits for it to exit.
func (s *Service) Stop() {
	s.mu.Lock()
	cancel := s.cancel
	s.cancel = nil
	s.runCtx = nil
	s.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	s.wg.Wait()
}

// ParseCronAndLocation validates a cron expression and IANA timezone.
func ParseCronAndLocation(cronExpr, timezone string) (cron.Schedule, *time.Location, string, error) {
	expr := strings.TrimSpace(cronExpr)
	if expr == "" {
		return nil, nil, "", domain.NewValidationError("cron expression is required")
	}
	tz := strings.TrimSpace(timezone)
	if tz == "" {
		tz = "UTC"
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return nil, nil, "", domain.NewValidationError("invalid IANA timezone %q: %v", tz, err)
	}
	sched, err := standardCronParser.Parse(expr)
	if err != nil {
		return nil, nil, "", domain.NewValidationError("invalid cron expression %q: %v", expr, err)
	}
	return sched, loc, tz, nil
}

// ComputeNextCronRun computes the next UTC RFC3339Nano run timestamp strictly after `from`
// evaluated in the given IANA timezone.
func ComputeNextCronRun(cronExpr, timezone string, from time.Time) (*string, error) {
	sched, loc, _, err := ParseCronAndLocation(cronExpr, timezone)
	if err != nil {
		return nil, err
	}
	next := sched.Next(from.In(loc))
	if next.IsZero() {
		return nil, nil
	}
	formatted := next.UTC().Format(time.RFC3339Nano)
	return &formatted, nil
}

// ComputeDueCronRuns computes due fire timestamps in `(after, until]` evaluated in `timezone`.
func ComputeDueCronRuns(cronExpr, timezone string, after, until time.Time, maxCount int) ([]time.Time, error) {
	sched, loc, _, err := ParseCronAndLocation(cronExpr, timezone)
	if err != nil {
		return nil, err
	}
	if maxCount <= 0 {
		maxCount = 24
	}
	cutoff := until.Add(-30 * 24 * time.Hour)
	cursor := after
	if cursor.Before(cutoff) {
		cursor = cutoff
	}
	if cursor.After(until) {
		return nil, nil
	}

	out := []time.Time{}
	cursorInLoc := cursor.In(loc)
	untilInLoc := until.In(loc)
	for len(out) < maxCount {
		next := sched.Next(cursorInLoc)
		if next.IsZero() || next.After(untilInLoc) {
			break
		}
		out = append(out, next.UTC())
		cursorInLoc = next
	}
	return out, nil
}

const scheduleSelectCols = `id, name, prompt_template, cron, timezone, enabled, target_scope,
	project_scope_mode, filter_tags, target_project_ids, bot_id,
	inherit_bot_memory, inherit_bot_skills, executor_override_json, report_conversation_id,
	concurrency_policy, misfire_policy, max_active_occurrences,
	next_run_at, last_run_at, created_at, updated_at`

const occurrenceSelectCols = `id, schedule_id, bot_id, dedupe_key, root_task_id, resolved_project_ids,
	context_summary, scheduled_at, started_at, completed_at, status, error`

// ListSchedules returns all configured schedules ordered newest first.
func (s *Service) ListSchedules(ctx context.Context) ([]domain.Schedule, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT `+scheduleSelectCols+` FROM schedules ORDER BY created_at DESC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list schedules: %w", err)
	}
	defer rows.Close()

	out := []domain.Schedule{}
	for rows.Next() {
		sc, err := scanSchedule(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, sc)
	}
	return out, rows.Err()
}

// ListBotSchedules returns schedules owned by botID ordered newest first.
func (s *Service) ListBotSchedules(ctx context.Context, botID string) ([]domain.Schedule, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT `+scheduleSelectCols+` FROM schedules WHERE bot_id = ? ORDER BY created_at DESC`,
		strings.TrimSpace(botID),
	)
	if err != nil {
		return nil, fmt.Errorf("list bot schedules: %w", err)
	}
	defer rows.Close()

	out := []domain.Schedule{}
	for rows.Next() {
		sc, err := scanSchedule(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, sc)
	}
	return out, rows.Err()
}

// DeleteSchedule deletes a schedule by ID.
func (s *Service) DeleteSchedule(ctx context.Context, scheduleID string) error {
	trimmed := strings.TrimSpace(scheduleID)
	if trimmed == "" {
		return domain.NewValidationError("scheduleId is required")
	}
	res, err := s.st.DB().ExecContext(ctx, "DELETE FROM schedules WHERE id = ?", trimmed)
	if err != nil {
		return fmt.Errorf("delete schedule %q: %w", trimmed, err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return domain.NewNotFoundError("schedule %q not found", trimmed)
	}
	if ev, evErr := s.st.Events().Append(ctx, "schedule", trimmed, "schedule.deleted", map[string]any{
		"scheduleId": trimmed,
	}); evErr == nil {
		s.st.Events().Publish(ev)
	}
	return nil
}

// DeleteScheduleOccurrence deletes a single schedule execution occurrence by ID.
func (s *Service) DeleteScheduleOccurrence(ctx context.Context, occurrenceID string) error {
	trimmed := strings.TrimSpace(occurrenceID)
	if trimmed == "" {
		return domain.NewValidationError("occurrenceId is required")
	}
	var scheduleID string
	var botID sql.NullString
	err := s.st.DB().QueryRowContext(
		ctx,
		"SELECT schedule_id, bot_id FROM schedule_occurrences WHERE id = ?",
		trimmed,
	).Scan(&scheduleID, &botID)
	if err != nil {
		if err == sql.ErrNoRows {
			return domain.NewNotFoundError("schedule occurrence %q not found", trimmed)
		}
		return fmt.Errorf("lookup schedule occurrence %q: %w", trimmed, err)
	}
	res, err := s.st.DB().ExecContext(ctx, "DELETE FROM schedule_occurrences WHERE id = ?", trimmed)
	if err != nil {
		return fmt.Errorf("delete schedule occurrence %q: %w", trimmed, err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return domain.NewNotFoundError("schedule occurrence %q not found", trimmed)
	}
	if ev, evErr := s.st.Events().Append(ctx, "schedule", scheduleID, "schedule.occurrence_deleted", map[string]any{
		"occurrenceId": trimmed,
		"scheduleId":   scheduleID,
		"botId":        botID.String,
	}); evErr == nil {
		s.st.Events().Publish(ev)
	}
	return nil
}

// CreateSchedule creates and persists a validated Bot-owned cron schedule.
func (s *Service) CreateSchedule(ctx context.Context, input domain.CreateScheduleInput) (domain.Schedule, error) {
	name := strings.TrimSpace(input.Name)
	prompt := strings.TrimSpace(input.PromptTemplate)
	botID := strings.TrimSpace(input.BotID)
	if name == "" || prompt == "" || strings.TrimSpace(input.Cron) == "" || botID == "" {
		return domain.Schedule{}, domain.NewValidationError("name, promptTemplate, cron, and botId are required")
	}

	_, _, tz, err := ParseCronAndLocation(input.Cron, input.Timezone)
	if err != nil {
		return domain.Schedule{}, err
	}

	scopeMode := strings.TrimSpace(input.ProjectScopeMode)
	if scopeMode == "" {
		if len(input.TargetProjectIDs) > 0 {
			scopeMode = "explicit"
		} else if len(input.FilterTags) > 0 {
			scopeMode = "filter"
		} else {
			scopeMode = "none"
		}
	}
	if scopeMode != "none" && scopeMode != "inherit_bot" && scopeMode != "filter" && scopeMode != "explicit" {
		return domain.Schedule{}, domain.NewValidationError("invalid projectScopeMode %q", scopeMode)
	}

	targetScope := strings.TrimSpace(input.TargetScope)
	if targetScope == "" {
		if scopeMode == "none" {
			targetScope = "bot"
		} else if len(input.TargetProjectIDs) == 1 && scopeMode == "explicit" {
			targetScope = "project"
		} else {
			targetScope = "portfolio"
		}
	}
	if targetScope != "bot" && targetScope != "global" && targetScope != "portfolio" && targetScope != "project" {
		return domain.Schedule{}, domain.NewValidationError("invalid targetScope %q", targetScope)
	}

	concPolicy := strings.TrimSpace(input.ConcurrencyPolicy)
	if concPolicy == "" {
		concPolicy = "skip"
	}
	if concPolicy != "allow" && concPolicy != "queue" && concPolicy != "skip" {
		return domain.Schedule{}, domain.NewValidationError("invalid concurrencyPolicy %q", concPolicy)
	}

	misfirePolicy := strings.TrimSpace(input.MisfirePolicy)
	if misfirePolicy == "" {
		misfirePolicy = "run_once"
	}
	if misfirePolicy != "skip" && misfirePolicy != "run_once" && misfirePolicy != "catch_up" {
		return domain.Schedule{}, domain.NewValidationError("invalid misfirePolicy %q", misfirePolicy)
	}

	maxActive := input.MaxActiveOccurrences
	if maxActive < 1 {
		maxActive = 1
	}

	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	inheritMemory := true
	if input.InheritBotMemory != nil {
		inheritMemory = *input.InheritBotMemory
	}
	inheritSkills := true
	if input.InheritBotSkills != nil {
		inheritSkills = *input.InheritBotSkills
	}

	nowTS := s.now().UTC()
	nowISO := nowTS.Format(time.RFC3339Nano)

	var nextRunAt *string
	if enabled {
		nextRunAt, err = ComputeNextCronRun(input.Cron, tz, nowTS)
		if err != nil {
			return domain.Schedule{}, err
		}
	}

	schedID := strings.TrimSpace(input.ID)
	if schedID == "" {
		schedID = newID("sched")
	}

	projIDs := make([]string, len(input.TargetProjectIDs))
	copy(projIDs, input.TargetProjectIDs)
	filterTags := make([]string, len(input.FilterTags))
	copy(filterTags, input.FilterTags)

	sched := domain.Schedule{
		ID:                   schedID,
		Name:                 name,
		PromptTemplate:       prompt,
		Cron:                 strings.TrimSpace(input.Cron),
		Timezone:             tz,
		Enabled:              enabled,
		TargetScope:          targetScope,
		ProjectScopeMode:     scopeMode,
		FilterTags:           filterTags,
		TargetProjectIDs:     projIDs,
		BotID:                botID,
		InheritBotMemory:     inheritMemory,
		InheritBotSkills:     inheritSkills,
		ExecutorOverride:     input.ExecutorOverride,
		ReportConversationID: input.ReportConversationID,
		ConcurrencyPolicy:    concPolicy,
		MisfirePolicy:        misfirePolicy,
		MaxActiveOccurrences: maxActive,
		NextRunAt:            nextRunAt,
		LastRunAt:            nil,
		CreatedAt:            nowISO,
		UpdatedAt:            nowISO,
	}

	var ev domain.DomainEvent
	err = s.st.InTx(ctx, func(tx *sql.Tx) error {
		if err := upsertScheduleTx(ctx, tx, sched); err != nil {
			return err
		}
		var appendErr error
		ev, appendErr = s.st.Events().AppendTx(ctx, tx, "schedule", sched.ID, "schedule.created", map[string]any{
			"schedule": sched,
		}, nowTS)
		return appendErr
	})
	if err != nil {
		return domain.Schedule{}, err
	}
	s.st.Events().Publish(ev)
	return sched, nil
}

// UpdateSchedule updates fields of an existing schedule and recomputes nextRunAt if needed.
func (s *Service) UpdateSchedule(ctx context.Context, scheduleID string, input domain.UpdateScheduleInput) (domain.Schedule, error) {
	var updated domain.Schedule
	var ev domain.DomainEvent

	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		current, err := getScheduleTx(ctx, tx, scheduleID)
		if err != nil {
			return err
		}
		if current == nil {
			return domain.NewNotFoundError("schedule %q not found", scheduleID)
		}

		updated = *current
		recomputeNext := false

		if input.Name != nil {
			v := strings.TrimSpace(*input.Name)
			if v == "" {
				return domain.NewValidationError("schedule name cannot be empty")
			}
			updated.Name = v
		}
		if input.PromptTemplate != nil {
			v := strings.TrimSpace(*input.PromptTemplate)
			if v == "" {
				return domain.NewValidationError("promptTemplate cannot be empty")
			}
			updated.PromptTemplate = v
		}
		if input.Cron != nil {
			updated.Cron = strings.TrimSpace(*input.Cron)
			recomputeNext = true
		}
		if input.Timezone != nil {
			updated.Timezone = strings.TrimSpace(*input.Timezone)
			recomputeNext = true
		}
		if input.Enabled != nil {
			updated.Enabled = *input.Enabled
			recomputeNext = true
		}
		if input.TargetScope != nil {
			v := strings.TrimSpace(*input.TargetScope)
			if v != "bot" && v != "global" && v != "portfolio" && v != "project" {
				return domain.NewValidationError("invalid targetScope %q", v)
			}
			updated.TargetScope = v
		}
		if input.ProjectScopeMode != nil {
			v := strings.TrimSpace(*input.ProjectScopeMode)
			if v != "none" && v != "inherit_bot" && v != "filter" && v != "explicit" {
				return domain.NewValidationError("invalid projectScopeMode %q", v)
			}
			updated.ProjectScopeMode = v
		}
		if input.FilterTags != nil {
			cp := make([]string, len(input.FilterTags))
			copy(cp, input.FilterTags)
			updated.FilterTags = cp
		}
		if input.TargetProjectIDs != nil {
			cp := make([]string, len(input.TargetProjectIDs))
			copy(cp, input.TargetProjectIDs)
			updated.TargetProjectIDs = cp
		}
		if input.BotID != nil {
			v := strings.TrimSpace(*input.BotID)
			if v == "" {
				return domain.NewValidationError("botId cannot be empty")
			}
			updated.BotID = v
		}
		if input.InheritBotMemory != nil {
			updated.InheritBotMemory = *input.InheritBotMemory
		}
		if input.InheritBotSkills != nil {
			updated.InheritBotSkills = *input.InheritBotSkills
		}
		if input.ExecutorOverride != nil {
			updated.ExecutorOverride = input.ExecutorOverride
		}
		if input.ReportConversationID != nil {
			updated.ReportConversationID = input.ReportConversationID
		}
		if input.ConcurrencyPolicy != nil {
			v := strings.TrimSpace(*input.ConcurrencyPolicy)
			if v != "allow" && v != "queue" && v != "skip" {
				return domain.NewValidationError("invalid concurrencyPolicy %q", v)
			}
			updated.ConcurrencyPolicy = v
		}
		if input.MisfirePolicy != nil {
			v := strings.TrimSpace(*input.MisfirePolicy)
			if v != "skip" && v != "run_once" && v != "catch_up" {
				return domain.NewValidationError("invalid misfirePolicy %q", v)
			}
			updated.MisfirePolicy = v
		}
		if input.MaxActiveOccurrences != nil {
			if *input.MaxActiveOccurrences < 1 {
				updated.MaxActiveOccurrences = 1
			} else {
				updated.MaxActiveOccurrences = *input.MaxActiveOccurrences
			}
		}

		_, _, normalizedTZ, err := ParseCronAndLocation(updated.Cron, updated.Timezone)
		if err != nil {
			return err
		}
		updated.Timezone = normalizedTZ

		nowTS := s.now().UTC()
		updated.UpdatedAt = nowTS.Format(time.RFC3339Nano)
		if recomputeNext {
			if updated.Enabled {
				nextRunAt, err := ComputeNextCronRun(updated.Cron, updated.Timezone, nowTS)
				if err != nil {
					return err
				}
				updated.NextRunAt = nextRunAt
			} else {
				updated.NextRunAt = nil
			}
		}

		if err := upsertScheduleTx(ctx, tx, updated); err != nil {
			return err
		}
		ev, err = s.st.Events().AppendTx(ctx, tx, "schedule", updated.ID, "schedule.updated", map[string]any{
			"schedule": updated,
		}, nowTS)
		return err
	})
	if err != nil {
		return domain.Schedule{}, err
	}
	s.st.Events().Publish(ev)
	return updated, nil
}

// TriggerSchedule triggers an occurrence for scheduleID with minute-bucket dedupeKey
// deduplication, concurrencyPolicy enforcement, and parent+child task spawning.
func (s *Service) TriggerSchedule(ctx context.Context, scheduleID string, input domain.TriggerScheduleInput) (domain.TriggerScheduleResult, error) {
	return s.triggerScheduleAt(ctx, scheduleID, input, s.now().UTC())
}

func (s *Service) triggerScheduleAt(
	ctx context.Context,
	scheduleID string,
	input domain.TriggerScheduleInput,
	nowTS time.Time,
) (domain.TriggerScheduleResult, error) {
	nowTS = nowTS.UTC()
	nowISO := nowTS.Format(time.RFC3339Nano)

	scheduledAt := strings.TrimSpace(input.ScheduledAt)
	if scheduledAt == "" {
		scheduledAt = nowISO
	}
	bucket, err := minuteBucket(scheduledAt)
	if err != nil {
		return domain.TriggerScheduleResult{}, domain.NewValidationError("invalid scheduledAt %q: %v", scheduledAt, err)
	}

	dedupeKey := strings.TrimSpace(input.DedupeKey)
	if dedupeKey == "" {
		dedupeKey = scheduleID + ":" + bucket
	}

	var result domain.TriggerScheduleResult
	var triggeredSchedule domain.Schedule
	var pendingEvents []domain.DomainEvent

	err = s.st.InTx(ctx, func(tx *sql.Tx) error {
		sched, err := getScheduleTx(ctx, tx, scheduleID)
		if err != nil {
			return err
		}
		if sched == nil {
			return domain.NewNotFoundError("schedule %q not found", scheduleID)
		}
		triggeredSchedule = *sched

		// In-place retry of an existing occurrence: reuse the occurrence record (and its root task
		// when present) instead of creating a new occurrence row.
		if retryOccID := strings.TrimSpace(input.OccurrenceID); retryOccID != "" {
			existingOcc, err := getOccurrenceByIDTx(ctx, tx, retryOccID)
			if err != nil {
				return err
			}
			if existingOcc == nil || existingOcc.ScheduleID != scheduleID {
				return domain.NewNotFoundError("schedule occurrence %q not found", retryOccID)
			}

			projectIDs, err := s.resolveScheduleProjectIDsTx(ctx, tx, *sched)
			if err != nil {
				return err
			}
			contextSummary, contextMeta := buildBotContextSnapshotTx(ctx, tx, *sched)
			var nextRunAt *string
			if sched.Enabled {
				nextRunAt, err = ComputeNextCronRun(sched.Cron, sched.Timezone, nowTS)
				if err != nil {
					return err
				}
			}

			var rootTask domain.Task
			var existingTask *domain.Task
			if strings.TrimSpace(existingOcc.RootTaskID) != "" {
				existingTask, err = getTaskTx(ctx, tx, existingOcc.RootTaskID)
				if err != nil {
					return err
				}
			}

			if existingTask != nil {
				rootTask = *existingTask
				if rootTask.Status != "queued" && rootTask.Status != "in_progress" {
					rootTask.Status = "queued"
				}
				rootTask.NeedsAction = false
				rootTask.CompletedAt = nil
				rootTask.UpdatedAt = nowISO
				meta := map[string]any{}
				for k, v := range rootTask.Metadata {
					meta[k] = v
				}
				delete(meta, "error")
				delete(meta, "resultSummary")
				meta["projectScopeMode"] = sched.ProjectScopeMode
				meta["resolvedProjectIds"] = projectIDs
				meta["hintProjectIds"] = projectIDs
				meta["inheritBotMemory"] = sched.InheritBotMemory
				meta["inheritBotSkills"] = sched.InheritBotSkills
				if contextSummary != nil {
					meta["contextSummary"] = *contextSummary
				}
				for k, v := range contextMeta {
					meta[k] = v
				}
				if sched.ExecutorOverride != nil {
					meta["executorSpec"] = sched.ExecutorOverride
				}
				if convID := strings.TrimSpace(input.ConversationID); convID != "" {
					meta["targetConversationId"] = convID
				}
				rootTask.Metadata = meta
				metaRaw, _ := json.Marshal(meta)
				if _, err := tx.ExecContext(
					ctx,
					`UPDATE tasks SET status = ?, needs_action = 0, metadata = ?, updated_at = ?, completed_at = NULL WHERE id = ?`,
					rootTask.Status, string(metaRaw), nowISO, rootTask.ID,
				); err != nil {
					return fmt.Errorf("reset retried schedule root task: %w", err)
				}
			} else {
				rootMeta := map[string]any{
					"scheduledAt":        existingOcc.ScheduledAt,
					"dedupeKey":          existingOcc.DedupeKey,
					"projectScopeMode":   sched.ProjectScopeMode,
					"resolvedProjectIds": projectIDs,
					"hintProjectIds":     projectIDs,
					"inheritBotMemory":   sched.InheritBotMemory,
					"inheritBotSkills":   sched.InheritBotSkills,
				}
				if contextSummary != nil {
					rootMeta["contextSummary"] = *contextSummary
				}
				for k, v := range contextMeta {
					rootMeta[k] = v
				}
				if sched.ExecutorOverride != nil {
					rootMeta["executorSpec"] = sched.ExecutorOverride
				}
				if convID := strings.TrimSpace(input.ConversationID); convID != "" {
					rootMeta["targetConversationId"] = convID
				}
				createdTask, err := insertScheduleTaskTx(ctx, tx, scheduleTaskParams{
					Title:            fmt.Sprintf("[Schedule] %s", sched.Name),
					Description:      sched.PromptTemplate,
					Scope:            "bot",
					PrimaryProjectID: nil,
					ScheduleID:       sched.ID,
					OccurrenceID:     existingOcc.ID,
					AssignedBotID:    sched.BotID,
					Metadata:         rootMeta,
					NowISO:           nowISO,
				})
				if err != nil {
					return err
				}
				rootTask = createdTask
				for idx, pid := range projectIDs {
					if err := upsertTaskProjectLinkTx(ctx, tx, domain.TaskProjectLink{
						TaskID:       rootTask.ID,
						ProjectID:    pid,
						Relation:     "observed",
						DisplayOrder: idx,
					}); err != nil {
						return err
					}
				}
			}

			sAt := nowISO
			updatedOcc := *existingOcc
			updatedOcc.BotID = sched.BotID
			updatedOcc.RootTaskID = rootTask.ID
			updatedOcc.ResolvedProjectIDs = nonNilSlice(projectIDs)
			updatedOcc.ContextSummary = contextSummary
			updatedOcc.StartedAt = &sAt
			updatedOcc.CompletedAt = nil
			updatedOcc.Status = "running"
			updatedOcc.Error = nil
			if err := upsertOccurrenceTx(ctx, tx, updatedOcc); err != nil {
				return err
			}

			lastRun := nowISO
			sched.LastRunAt = &lastRun
			sched.NextRunAt = nextRunAt
			sched.UpdatedAt = nowISO
			if err := upsertScheduleTx(ctx, tx, *sched); err != nil {
				return err
			}

			evUpd, err := s.st.Events().AppendTx(ctx, tx, "schedule", scheduleID, "schedule.occurrence_updated", map[string]any{
				"occurrence": updatedOcc,
				"retried":    true,
				"rootTaskId": rootTask.ID,
			}, nowTS)
			if err != nil {
				return err
			}
			pendingEvents = append(pendingEvents, evUpd)

			result = domain.TriggerScheduleResult{
				Occurrence:         updatedOcc,
				Task:               &rootTask,
				RootTask:           &rootTask,
				ChildTasks:         []domain.Task{},
				ResolvedProjectIDs: nonNilSlice(projectIDs),
				ContextSummary:     contextSummary,
				Deduplicated:       false,
				Skipped:            false,
			}
			return nil
		}

		// Check occurrence dedupeKey first.
		existingOcc, err := getOccurrenceByDedupeKeyTx(ctx, tx, dedupeKey)
		if err != nil {
			return err
		}
		if existingOcc != nil {
			var rootTask *domain.Task
			childTasks := []domain.Task{}
			if existingOcc.RootTaskID != "" {
				rootTask, err = getTaskTx(ctx, tx, existingOcc.RootTaskID)
				if err != nil {
					return err
				}
				childTasks, err = listChildTasksTx(ctx, tx, existingOcc.RootTaskID)
				if err != nil {
					return err
				}
			}
			result = domain.TriggerScheduleResult{
				Occurrence:         *existingOcc,
				Task:               rootTask,
				RootTask:           rootTask,
				ChildTasks:         childTasks,
				ResolvedProjectIDs: nonNilSlice(existingOcc.ResolvedProjectIDs),
				ContextSummary:     existingOcc.ContextSummary,
				Deduplicated:       true,
				Skipped:            existingOcc.Status == "skipped",
			}
			return nil
		}

		// Reconcile any active occurrences whose backing root task has already completed, failed, cancelled, or been deleted.
		if _, err := tx.ExecContext(
			ctx,
			`UPDATE schedule_occurrences
			 SET status = CASE
				WHEN EXISTS (SELECT 1 FROM tasks WHERE tasks.id = schedule_occurrences.root_task_id AND tasks.status = 'done') THEN 'completed'
				ELSE 'failed'
			 END,
			 completed_at = COALESCE(completed_at, ?),
			 error = CASE
				WHEN EXISTS (SELECT 1 FROM tasks WHERE tasks.id = schedule_occurrences.root_task_id AND tasks.status = 'done') THEN error
				ELSE COALESCE(error, 'Backing task ended or no longer exists')
			 END
			 WHERE schedule_id = ?
			   AND status IN ('pending', 'running')
			   AND (
				 root_task_id = ''
				 OR NOT EXISTS (SELECT 1 FROM tasks WHERE tasks.id = schedule_occurrences.root_task_id)
				 OR EXISTS (SELECT 1 FROM tasks WHERE tasks.id = schedule_occurrences.root_task_id AND tasks.status IN ('done', 'failed', 'cancelled'))
			   )`,
			nowISO,
			scheduleID,
		); err != nil {
			return fmt.Errorf("reconcile terminal schedule occurrences: %w", err)
		}

		var activeCount int
		if err := tx.QueryRowContext(
			ctx,
			"SELECT COUNT(*) FROM schedule_occurrences WHERE schedule_id = ? AND status IN ('pending', 'running')",
			scheduleID,
		).Scan(&activeCount); err != nil {
			return fmt.Errorf("count active schedule occurrences: %w", err)
		}

		var nextRunAt *string
		if sched.Enabled {
			nextRunAt, err = ComputeNextCronRun(sched.Cron, sched.Timezone, nowTS)
			if err != nil {
				return err
			}
		}

		// Concurrency skip when at/above maxActiveOccurrences.
		if activeCount >= sched.MaxActiveOccurrences && sched.ConcurrencyPolicy == "skip" {
			errMsg := fmt.Sprintf("Skipped due to concurrencyPolicy=skip (active=%d, max=%d)", activeCount, sched.MaxActiveOccurrences)
			compAt := nowISO
			skippedOcc := domain.ScheduleOccurrence{
				ID:                 newID("occ"),
				ScheduleID:         scheduleID,
				BotID:              sched.BotID,
				DedupeKey:          dedupeKey,
				RootTaskID:         "",
				ResolvedProjectIDs: []string{},
				ScheduledAt:        scheduledAt,
				StartedAt:          nil,
				CompletedAt:        &compAt,
				Status:             "skipped",
				Error:              &errMsg,
			}
			if err := upsertOccurrenceTx(ctx, tx, skippedOcc); err != nil {
				return err
			}
			sched.LastRunAt = &scheduledAt
			sched.NextRunAt = nextRunAt
			sched.UpdatedAt = nowISO
			if err := upsertScheduleTx(ctx, tx, *sched); err != nil {
				return err
			}
			ev, err := s.st.Events().AppendTx(ctx, tx, "schedule", scheduleID, "schedule.occurrence_skipped", map[string]any{
				"occurrence": skippedOcc,
			}, nowTS)
			if err != nil {
				return err
			}
			pendingEvents = append(pendingEvents, ev)
			result = domain.TriggerScheduleResult{
				Occurrence:         skippedOcc,
				Task:               nil,
				RootTask:           nil,
				ChildTasks:         []domain.Task{},
				ResolvedProjectIDs: []string{},
				Deduplicated:       false,
				Skipped:            true,
			}
			return nil
		}

		isQueued := activeCount >= sched.MaxActiveOccurrences && sched.ConcurrencyPolicy == "queue"

		// Dynamically resolve reference hint projects according to projectScopeMode.
		// The framework never auto-splits a schedule into per-project child tasks;
		// AI actively decides on demand via MCP tools whether project-scoped dispatch is needed.
		projectIDs, err := s.resolveScheduleProjectIDsTx(ctx, tx, *sched)
		if err != nil {
			return err
		}

		// Build inherited Bot memory + skills context snapshot.
		contextSummary, contextMeta := buildBotContextSnapshotTx(ctx, tx, *sched)

		occID := newID("occ")

		rootMeta := map[string]any{
			"scheduledAt":        scheduledAt,
			"dedupeKey":          dedupeKey,
			"projectScopeMode":   sched.ProjectScopeMode,
			"resolvedProjectIds": projectIDs,
			"hintProjectIds":     projectIDs,
			"inheritBotMemory":   sched.InheritBotMemory,
			"inheritBotSkills":   sched.InheritBotSkills,
		}
		if contextSummary != nil {
			rootMeta["contextSummary"] = *contextSummary
		}
		for k, v := range contextMeta {
			rootMeta[k] = v
		}
		if sched.ExecutorOverride != nil {
			rootMeta["executorSpec"] = sched.ExecutorOverride
		}

		rootTask, err := insertScheduleTaskTx(ctx, tx, scheduleTaskParams{
			Title:            fmt.Sprintf("[Schedule] %s", sched.Name),
			Description:      sched.PromptTemplate,
			Scope:            "bot",
			PrimaryProjectID: nil,
			ScheduleID:       sched.ID,
			OccurrenceID:     occID,
			AssignedBotID:    sched.BotID,
			Metadata:         rootMeta,
			NowISO:           nowISO,
		})
		if err != nil {
			return err
		}
		evRoot, err := s.st.Events().AppendTx(ctx, tx, "task", rootTask.ID, "task.created", map[string]any{
			"task": rootTask,
		}, nowTS)
		if err != nil {
			return err
		}
		pendingEvents = append(pendingEvents, evRoot)

		childTasks := []domain.Task{}
		for idx, pid := range projectIDs {
			if err := upsertTaskProjectLinkTx(ctx, tx, domain.TaskProjectLink{
				TaskID:       rootTask.ID,
				ProjectID:    pid,
				Relation:     "observed",
				DisplayOrder: idx,
			}); err != nil {
				return err
			}
			evLink, err := s.st.Events().AppendTx(ctx, tx, "task", rootTask.ID, "task.project_linked", map[string]any{
				"taskId":       rootTask.ID,
				"projectId":    pid,
				"relation":     "observed",
				"displayOrder": idx,
			}, nowTS)
			if err != nil {
				return err
			}
			pendingEvents = append(pendingEvents, evLink)
		}

		occStatus := "running"
		var startedAt *string
		if isQueued {
			occStatus = "pending"
		} else {
			sAt := nowISO
			startedAt = &sAt
		}
		occ := domain.ScheduleOccurrence{
			ID:                 occID,
			ScheduleID:         scheduleID,
			BotID:              sched.BotID,
			DedupeKey:          dedupeKey,
			RootTaskID:         rootTask.ID,
			ResolvedProjectIDs: nonNilSlice(projectIDs),
			ContextSummary:     contextSummary,
			ScheduledAt:        scheduledAt,
			StartedAt:          startedAt,
			CompletedAt:        nil,
			Status:             occStatus,
			Error:              nil,
		}
		if err := upsertOccurrenceTx(ctx, tx, occ); err != nil {
			return err
		}

		sched.LastRunAt = &scheduledAt
		sched.NextRunAt = nextRunAt
		sched.UpdatedAt = nowISO
		if err := upsertScheduleTx(ctx, tx, *sched); err != nil {
			return err
		}

		childIDs := make([]string, 0, len(childTasks))
		for _, c := range childTasks {
			childIDs = append(childIDs, c.ID)
		}
		evTrig, err := s.st.Events().AppendTx(ctx, tx, "schedule", scheduleID, "schedule.triggered", map[string]any{
			"occurrence":         occ,
			"rootTaskId":         rootTask.ID,
			"childTaskIds":       childIDs,
			"resolvedProjectIds": nonNilSlice(projectIDs),
			"contextSummary":     contextSummary,
		}, nowTS)
		if err != nil {
			return err
		}
		pendingEvents = append(pendingEvents, evTrig)

		result = domain.TriggerScheduleResult{
			Occurrence:         occ,
			Task:               &rootTask,
			RootTask:           &rootTask,
			ChildTasks:         childTasks,
			ResolvedProjectIDs: nonNilSlice(projectIDs),
			ContextSummary:     contextSummary,
			Deduplicated:       false,
			Skipped:            false,
		}
		return nil
	})
	if err != nil {
		return domain.TriggerScheduleResult{}, err
	}

	for _, ev := range pendingEvents {
		s.st.Events().Publish(ev)
	}
	if !result.Deduplicated && !result.Skipped {
		if s.onTriggered != nil {
			s.onTriggered(ctx, result)
		}
		if s.execution != nil && result.RootTask != nil && result.Occurrence.Status == "running" {
			s.launchOccurrenceAsync(ctx, triggeredSchedule, result)
		}
	}
	return result, nil
}

func (s *Service) launchOccurrenceAsync(
	ctx context.Context,
	sched domain.Schedule,
	result domain.TriggerScheduleResult,
) {
	s.mu.Lock()
	execCtx := s.runCtx
	if execCtx == nil {
		execCtx = context.WithoutCancel(ctx)
	}
	s.wg.Add(1)
	s.mu.Unlock()

	go func() {
		defer s.wg.Done()
		s.executeOccurrence(execCtx, sched, result)
	}()
}

func (s *Service) executeOccurrence(
	ctx context.Context,
	sched domain.Schedule,
	result domain.TriggerScheduleResult,
) {
	if s.execution == nil || result.RootTask == nil {
		return
	}

	provider := ""
	model := ""
	if sched.ExecutorOverride != nil {
		provider = strings.TrimSpace(sched.ExecutorOverride.Provider)
		model = strings.TrimSpace(sched.ExecutorOverride.Model)
	}
	if provider == "" || model == "" {
		botProvider, botModel := s.lookupBotModel(ctx, sched.BotID)
		if provider == "" {
			provider = botProvider
		}
		if model == "" {
			model = botModel
		}
	}

	goal := strings.TrimSpace(sched.PromptTemplate)
	if result.ContextSummary != nil && strings.TrimSpace(*result.ContextSummary) != "" {
		goal = fmt.Sprintf("%s\n\nContext:\n%s", goal, strings.TrimSpace(*result.ContextSummary))
	}

	var projectID *string
	if len(result.ResolvedProjectIDs) == 1 && strings.TrimSpace(result.ResolvedProjectIDs[0]) != "" {
		pid := strings.TrimSpace(result.ResolvedProjectIDs[0])
		projectID = &pid
	}

	autoComplete := true
	runRes, err := s.execution.StartRun(ctx, domain.StartRunInput{
		RequestID:      "sched:" + result.Occurrence.ID,
		TaskID:         result.RootTask.ID,
		ConversationID: sched.ReportConversationID,
		ProjectID:      projectID,
		Provider:       provider,
		Model:          model,
		Goal:           goal,
		AutoComplete:   &autoComplete,
		ExecutorSpec:   sched.ExecutorOverride,
	})

	updateCtx := context.WithoutCancel(ctx)
	if err != nil {
		errMsg := err.Error()
		_, _ = s.UpdateOccurrenceStatus(updateCtx, result.Occurrence.ID, "failed", &errMsg)
		s.updateScheduleTaskStatus(updateCtx, result.RootTask.ID, "failed")
		return
	}

	switch runRes.Run.Status {
	case "failed", "cancelled":
		errMsg := "schedule run " + runRes.Run.Status
		if runRes.Run.Error != nil && strings.TrimSpace(*runRes.Run.Error) != "" {
			errMsg = strings.TrimSpace(*runRes.Run.Error)
		}
		_, _ = s.UpdateOccurrenceStatus(updateCtx, result.Occurrence.ID, "failed", &errMsg)
		s.updateScheduleTaskStatus(updateCtx, result.RootTask.ID, "failed")
	default:
		_, _ = s.UpdateOccurrenceStatus(updateCtx, result.Occurrence.ID, "completed", nil)
		s.updateScheduleTaskStatus(updateCtx, result.RootTask.ID, "done")
	}
}

func (s *Service) updateScheduleTaskStatus(ctx context.Context, taskID, status string) {
	if strings.TrimSpace(taskID) == "" {
		return
	}
	nowISO := s.now().UTC().Format(time.RFC3339Nano)
	_, _ = s.st.DB().ExecContext(
		ctx,
		"UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?",
		status,
		nowISO,
		taskID,
	)
}

func (s *Service) lookupBotModel(ctx context.Context, botID string) (string, string) {
	if strings.TrimSpace(botID) == "" {
		return "", ""
	}
	var provider, model sql.NullString
	if err := s.st.DB().QueryRowContext(
		ctx,
		"SELECT provider, model FROM bots WHERE id = ?",
		botID,
	).Scan(&provider, &model); err != nil {
		return "", ""
	}
	return strings.TrimSpace(provider.String), strings.TrimSpace(model.String)
}

// EvaluateDueSchedules checks all enabled schedules and applies misfirePolicy
// (`skip`, `run_once`, `catch_up`) for any due occurrences up to `at` (or now).
func (s *Service) EvaluateDueSchedules(ctx context.Context, at ...time.Time) ([]EvaluateScheduleResult, error) {
	nowTS := s.now().UTC()
	if len(at) > 0 && !at[0].IsZero() {
		nowTS = at[0].UTC()
	}

	schedules, err := s.ListSchedules(ctx)
	if err != nil {
		return nil, err
	}

	results := []EvaluateScheduleResult{}
	for _, sched := range schedules {
		if !sched.Enabled || sched.NextRunAt == nil || *sched.NextRunAt == "" {
			continue
		}
		nextDue, err := parseTimestamp(*sched.NextRunAt)
		if err != nil {
			continue
		}
		if nextDue.After(nowTS) {
			continue
		}

		anchor := nextDue.Add(-time.Millisecond)
		if sched.LastRunAt != nil && *sched.LastRunAt != "" {
			if lr, err := parseTimestamp(*sched.LastRunAt); err == nil {
				anchor = lr
			}
		}

		dueTimes, err := ComputeDueCronRuns(sched.Cron, sched.Timezone, anchor, nowTS, 12)
		if err != nil || len(dueTimes) == 0 {
			continue
		}

		triggered := []domain.ScheduleOccurrence{}
		skippedMisfires := 0
		latest := dueTimes[len(dueTimes)-1]

		switch sched.MisfirePolicy {
		case "skip":
			if nowTS.Sub(latest) <= time.Minute {
				res, trigErr := s.triggerScheduleAt(ctx, sched.ID, domain.TriggerScheduleInput{
					ScheduledAt: latest.Format(time.RFC3339Nano),
				}, nowTS)
				if trigErr != nil {
					return nil, trigErr
				}
				triggered = append(triggered, res.Occurrence)
				skippedMisfires = len(dueTimes) - 1
			} else {
				skippedMisfires = len(dueTimes)
				if err := s.advanceNextRun(ctx, sched, nowTS); err != nil {
					return nil, err
				}
			}
		case "run_once":
			res, trigErr := s.triggerScheduleAt(ctx, sched.ID, domain.TriggerScheduleInput{
				ScheduledAt: latest.Format(time.RFC3339Nano),
			}, nowTS)
			if trigErr != nil {
				return nil, trigErr
			}
			triggered = append(triggered, res.Occurrence)
			skippedMisfires = len(dueTimes) - 1
		case "catch_up":
			for _, due := range dueTimes {
				res, trigErr := s.triggerScheduleAt(ctx, sched.ID, domain.TriggerScheduleInput{
					ScheduledAt: due.Format(time.RFC3339Nano),
				}, nowTS)
				if trigErr != nil {
					return nil, trigErr
				}
				triggered = append(triggered, res.Occurrence)
			}
		}

		results = append(results, EvaluateScheduleResult{
			ScheduleID:           sched.ID,
			TriggeredOccurrences: triggered,
			SkippedMisfires:      skippedMisfires,
		})
	}
	return results, nil
}

func (s *Service) advanceNextRun(ctx context.Context, sched domain.Schedule, nowTS time.Time) error {
	nextRun, err := ComputeNextCronRun(sched.Cron, sched.Timezone, nowTS)
	if err != nil {
		return err
	}
	nowISO := nowTS.UTC().Format(time.RFC3339Nano)
	sched.NextRunAt = nextRun
	sched.UpdatedAt = nowISO

	var ev domain.DomainEvent
	err = s.st.InTx(ctx, func(tx *sql.Tx) error {
		if err := upsertScheduleTx(ctx, tx, sched); err != nil {
			return err
		}
		var appendErr error
		ev, appendErr = s.st.Events().AppendTx(ctx, tx, "schedule", sched.ID, "schedule.updated", map[string]any{
			"schedule": sched,
		}, nowTS)
		return appendErr
	})
	if err != nil {
		return err
	}
	s.st.Events().Publish(ev)
	return nil
}

// UpdateOccurrenceStatus transitions a ScheduleOccurrence to pending/running/completed/failed/skipped.
func (s *Service) UpdateOccurrenceStatus(
	ctx context.Context,
	occurrenceID string,
	status string,
	errMsg *string,
) (domain.ScheduleOccurrence, error) {
	switch status {
	case "pending", "running", "completed", "failed", "skipped":
	default:
		return domain.ScheduleOccurrence{}, domain.NewValidationError("invalid occurrence status %q", status)
	}

	nowTS := s.now().UTC()
	nowISO := nowTS.Format(time.RFC3339Nano)

	var updated domain.ScheduleOccurrence
	var ev domain.DomainEvent
	err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		cur, err := getOccurrenceByIDTx(ctx, tx, occurrenceID)
		if err != nil {
			return err
		}
		if cur == nil {
			return domain.NewNotFoundError("schedule occurrence %q not found", occurrenceID)
		}
		updated = *cur
		updated.Status = status
		if updated.StartedAt == nil && status == "running" {
			sAt := nowISO
			updated.StartedAt = &sAt
		}
		if status == "completed" || status == "failed" || status == "skipped" {
			cAt := nowISO
			updated.CompletedAt = &cAt
		} else {
			updated.CompletedAt = nil
		}
		if errMsg != nil {
			v := *errMsg
			updated.Error = &v
		}

		if err := upsertOccurrenceTx(ctx, tx, updated); err != nil {
			return err
		}
		ev, err = s.st.Events().AppendTx(ctx, tx, "schedule", updated.ScheduleID, "schedule.occurrence_updated", map[string]any{
			"occurrence": updated,
		}, nowTS)
		return err
	})
	if err != nil {
		return domain.ScheduleOccurrence{}, err
	}
	s.st.Events().Publish(ev)
	return updated, nil
}

// ListScheduleOccurrences returns occurrences for scheduleID (or all schedules if empty).
func (s *Service) ListScheduleOccurrences(ctx context.Context, scheduleID string, limit int) ([]domain.ScheduleOccurrence, error) {
	if limit <= 0 {
		limit = 100
	}
	var rows *sql.Rows
	var err error
	if strings.TrimSpace(scheduleID) != "" {
		rows, err = s.st.DB().QueryContext(
			ctx,
			`SELECT `+occurrenceSelectCols+`
			 FROM schedule_occurrences WHERE schedule_id = ? ORDER BY scheduled_at DESC LIMIT ?`,
			strings.TrimSpace(scheduleID), limit,
		)
	} else {
		rows, err = s.st.DB().QueryContext(
			ctx,
			`SELECT `+occurrenceSelectCols+`
			 FROM schedule_occurrences ORDER BY scheduled_at DESC LIMIT ?`,
			limit,
		)
	}
	if err != nil {
		return nil, fmt.Errorf("list schedule occurrences: %w", err)
	}
	defer rows.Close()

	out := []domain.ScheduleOccurrence{}
	for rows.Next() {
		occ, err := scanOccurrence(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, occ)
	}
	return out, rows.Err()
}

// --- Bot-Owned Scope & Context Helpers ---

func (s *Service) resolveScheduleProjectIDsTx(ctx context.Context, tx *sql.Tx, sched domain.Schedule) ([]string, error) {
	mode := strings.TrimSpace(sched.ProjectScopeMode)
	if mode == "" {
		if len(sched.TargetProjectIDs) > 0 {
			mode = "explicit"
		} else if len(sched.FilterTags) > 0 {
			mode = "filter"
		} else {
			mode = "none"
		}
	}

	if mode == "none" {
		return []string{}, nil
	}
	if (sched.TargetScope == "bot" || sched.TargetScope == "global") && mode != "explicit" && mode != "filter" {
		return []string{}, nil
	}

	if mode == "explicit" {
		ids := make([]string, len(sched.TargetProjectIDs))
		copy(ids, sched.TargetProjectIDs)
		return ids, nil
	}

	// Load active projects + bot's project_scope_json within tx.
	allProjects, err := listActiveProjectsTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	var scopeRaw sql.NullString
	_ = tx.QueryRowContext(ctx, "SELECT project_scope_json FROM bots WHERE id = ?", sched.BotID).Scan(&scopeRaw)
	botScope := domain.DefaultBotProjectScope()
	if scopeRaw.Valid && strings.TrimSpace(scopeRaw.String) != "" {
		_ = json.Unmarshal([]byte(scopeRaw.String), &botScope)
	}
	// Safety guard: an unrestricted Bot (mode == "all") must not fan out a single
	// inherit_bot schedule across every discovered project on disk.
	if mode == "inherit_bot" && (botScope.Mode == "" || botScope.Mode == "all") {
		if len(sched.TargetProjectIDs) > 0 {
			ids := make([]string, len(sched.TargetProjectIDs))
			copy(ids, sched.TargetProjectIDs)
			return ids, nil
		}
		return []string{}, nil
	}
	managed := router.ResolveProjectScope(&botScope, allProjects)

	if mode == "filter" && len(sched.FilterTags) > 0 {
		tagFilter := &domain.BotProjectScope{
			Mode: "filter",
			Tags: sched.FilterTags,
		}
		managed = router.ResolveProjectScope(tagFilter, managed)
	}

	ids := make([]string, 0, len(managed))
	for _, p := range managed {
		ids = append(ids, p.ID)
	}
	return ids, nil
}

func buildBotContextSnapshotTx(ctx context.Context, tx *sql.Tx, sched domain.Schedule) (*string, map[string]any) {
	meta := map[string]any{}
	memCount := 0
	skillCount := 0
	memSummaries := []string{}
	skillNames := []string{}

	if sched.InheritBotMemory {
		if rows, err := tx.QueryContext(
			ctx,
			`SELECT COALESCE(NULLIF(summary, ''), content, '') FROM bot_memories
			 WHERE bot_id = ? AND scope IN ('bot', 'global') AND status = 'active'
			 ORDER BY updated_at DESC LIMIT 20`,
			sched.BotID,
		); err == nil {
			for rows.Next() {
				var sum string
				if rows.Scan(&sum) == nil {
					memCount++
					if strings.TrimSpace(sum) != "" && len(memSummaries) < 5 {
						memSummaries = append(memSummaries, strings.TrimSpace(sum))
					}
				}
			}
			rows.Close()
		}
	}

	if sched.InheritBotSkills {
		if rows, err := tx.QueryContext(
			ctx,
			`SELECT name FROM bot_skills WHERE bot_id = ? AND enabled = 1 ORDER BY updated_at DESC LIMIT 20`,
			sched.BotID,
		); err == nil {
			for rows.Next() {
				var name string
				if rows.Scan(&name) == nil {
					skillCount++
					if strings.TrimSpace(name) != "" {
						skillNames = append(skillNames, strings.TrimSpace(name))
					}
				}
			}
			rows.Close()
		}
	}

	meta["inheritedMemoryCount"] = memCount
	meta["inheritedSkillCount"] = skillCount
	if len(memSummaries) > 0 {
		meta["inheritedMemorySummaries"] = memSummaries
	}
	if len(skillNames) > 0 {
		meta["inheritedSkillNames"] = skillNames
	}

	summary := fmt.Sprintf("Bot %s context: %d memories, %d skills", sched.BotID, memCount, skillCount)
	if len(skillNames) > 0 {
		summary += " [" + strings.Join(skillNames, ", ") + "]"
	}
	return &summary, meta
}

func listActiveProjectsTx(ctx context.Context, tx *sql.Tx) ([]domain.ProjectInstance, error) {
	rows, err := tx.QueryContext(
		ctx,
		`SELECT id, root_group_id, name, kind, derived_tags, user_tags, status
		 FROM projects WHERE status = 'active' ORDER BY name ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.ProjectInstance{}
	for rows.Next() {
		var p domain.ProjectInstance
		var derivedRaw, userRaw string
		if err := rows.Scan(&p.ID, &p.RootGroupID, &p.Name, &p.Kind, &derivedRaw, &userRaw, &p.Status); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(derivedRaw), &p.DerivedTags)
		_ = json.Unmarshal([]byte(userRaw), &p.UserTags)
		out = append(out, p)
	}
	return out, rows.Err()
}

// --- SQLite helpers ---

func upsertScheduleTx(ctx context.Context, tx *sql.Tx, sc domain.Schedule) error {
	projRaw, err := json.Marshal(nonNilSlice(sc.TargetProjectIDs))
	if err != nil {
		return fmt.Errorf("marshal targetProjectIds: %w", err)
	}
	filterTagsRaw, _ := json.Marshal(nonNilSlice(sc.FilterTags))
	var execOverRaw any
	if sc.ExecutorOverride != nil {
		if b, mErr := json.Marshal(sc.ExecutorOverride); mErr == nil {
			execOverRaw = string(b)
		}
	}
	mode := sc.ProjectScopeMode
	if mode == "" {
		mode = "inherit_bot"
	}
	_, err = tx.ExecContext(
		ctx,
		`INSERT INTO schedules (
			id, name, prompt_template, cron, timezone, enabled, target_scope,
			project_scope_mode, filter_tags, target_project_ids, bot_id,
			inherit_bot_memory, inherit_bot_skills, executor_override_json, report_conversation_id,
			concurrency_policy, misfire_policy, max_active_occurrences,
			next_run_at, last_run_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
			concurrency_policy = excluded.concurrency_policy,
			misfire_policy = excluded.misfire_policy,
			max_active_occurrences = excluded.max_active_occurrences,
			next_run_at = excluded.next_run_at,
			last_run_at = excluded.last_run_at,
			updated_at = excluded.updated_at`,
		sc.ID, sc.Name, sc.PromptTemplate, sc.Cron, sc.Timezone, boolInt(sc.Enabled),
		sc.TargetScope, mode, string(filterTagsRaw), string(projRaw), sc.BotID,
		boolInt(sc.InheritBotMemory), boolInt(sc.InheritBotSkills), execOverRaw, nullStrPtr(sc.ReportConversationID),
		sc.ConcurrencyPolicy, sc.MisfirePolicy, sc.MaxActiveOccurrences,
		nullStrPtr(sc.NextRunAt), nullStrPtr(sc.LastRunAt), sc.CreatedAt, sc.UpdatedAt,
	)
	if err != nil {
		return fmt.Errorf("upsert schedule %q: %w", sc.ID, err)
	}
	return nil
}

func upsertOccurrenceTx(ctx context.Context, tx *sql.Tx, occ domain.ScheduleOccurrence) error {
	resolvedRaw, _ := json.Marshal(nonNilSlice(occ.ResolvedProjectIDs))
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO schedule_occurrences (
			id, schedule_id, bot_id, dedupe_key, root_task_id, resolved_project_ids,
			context_summary, scheduled_at, started_at, completed_at, status, error
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			root_task_id = excluded.root_task_id,
			resolved_project_ids = excluded.resolved_project_ids,
			context_summary = excluded.context_summary,
			started_at = excluded.started_at,
			completed_at = excluded.completed_at,
			status = excluded.status,
			error = excluded.error`,
		occ.ID, occ.ScheduleID, occ.BotID, occ.DedupeKey, occ.RootTaskID, string(resolvedRaw),
		nullStrPtr(occ.ContextSummary), occ.ScheduledAt,
		nullStrPtr(occ.StartedAt), nullStrPtr(occ.CompletedAt), occ.Status, nullStrPtr(occ.Error),
	)
	if err != nil {
		return fmt.Errorf("upsert schedule occurrence %q: %w", occ.ID, err)
	}
	return nil
}

func getScheduleTx(ctx context.Context, tx *sql.Tx, scheduleID string) (*domain.Schedule, error) {
	row := tx.QueryRowContext(
		ctx,
		`SELECT `+scheduleSelectCols+` FROM schedules WHERE id = ?`,
		scheduleID,
	)
	sc, err := scanSchedule(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &sc, nil
}

func getOccurrenceByDedupeKeyTx(ctx context.Context, tx *sql.Tx, dedupeKey string) (*domain.ScheduleOccurrence, error) {
	row := tx.QueryRowContext(
		ctx,
		`SELECT `+occurrenceSelectCols+` FROM schedule_occurrences WHERE dedupe_key = ?`,
		dedupeKey,
	)
	occ, err := scanOccurrence(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &occ, nil
}

func getOccurrenceByIDTx(ctx context.Context, tx *sql.Tx, occurrenceID string) (*domain.ScheduleOccurrence, error) {
	row := tx.QueryRowContext(
		ctx,
		`SELECT `+occurrenceSelectCols+` FROM schedule_occurrences WHERE id = ?`,
		occurrenceID,
	)
	occ, err := scanOccurrence(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &occ, nil
}

type scheduleTaskParams struct {
	Title            string
	Description      string
	Scope            string
	PrimaryProjectID *string
	ParentTaskID     *string
	ScheduleID       string
	OccurrenceID     string
	AssignedBotID    string
	Metadata         map[string]any
	NowISO           string
}

func insertScheduleTaskTx(ctx context.Context, tx *sql.Tx, p scheduleTaskParams) (domain.Task, error) {
	taskID := newID("task")
	meta := p.Metadata
	if meta == nil {
		meta = map[string]any{}
	}
	metaRaw, err := json.Marshal(meta)
	if err != nil {
		return domain.Task{}, err
	}
	schedID := p.ScheduleID
	occID := p.OccurrenceID
	botID := p.AssignedBotID
	task := domain.Task{
		ID:               taskID,
		Title:            p.Title,
		Description:      p.Description,
		Scope:            p.Scope,
		PrimaryProjectID: p.PrimaryProjectID,
		ParentTaskID:     p.ParentTaskID,
		ScheduleID:       &schedID,
		OccurrenceID:     &occID,
		AssignedBotID:    &botID,
		Source:           "schedule",
		Status:           "queued",
		NeedsAction:      false,
		Priority:         "normal",
		Metadata:         meta,
		CreatedAt:        p.NowISO,
		UpdatedAt:        p.NowISO,
	}
	if _, err := tx.ExecContext(
		ctx,
		`INSERT INTO tasks (
			id, title, description, scope, primary_project_id, parent_task_id, source_conversation_id,
			schedule_id, occurrence_id, assigned_bot_id, source, status, needs_action, priority,
			archived_at, metadata, created_at, updated_at, completed_at
		) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'schedule', 'queued', 0, 'normal', NULL, ?, ?, ?, NULL)`,
		task.ID, task.Title, task.Description, task.Scope, nullStrPtr(task.PrimaryProjectID),
		nullStrPtr(task.ParentTaskID), schedID, occID, botID, string(metaRaw), task.CreatedAt, task.UpdatedAt,
	); err != nil {
		return domain.Task{}, fmt.Errorf("insert schedule task: %w", err)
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
	return err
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

func listChildTasksTx(ctx context.Context, tx *sql.Tx, parentTaskID string) ([]domain.Task, error) {
	rows, err := tx.QueryContext(
		ctx,
		`SELECT id, title, description, scope, primary_project_id, parent_task_id,
			source_conversation_id, schedule_id, occurrence_id, assigned_bot_id,
			source, status, needs_action, priority, archived_at, metadata,
			created_at, updated_at, completed_at
		 FROM tasks WHERE parent_task_id = ? ORDER BY created_at ASC`,
		parentTaskID,
	)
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

func listActiveProjectIDsTx(ctx context.Context, tx *sql.Tx) ([]string, error) {
	rows, err := tx.QueryContext(ctx, "SELECT id FROM projects WHERE status = 'active' ORDER BY name ASC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanSchedule(row rowScanner) (domain.Schedule, error) {
	var sc domain.Schedule
	var enabled, inhMem, inhSkills int
	var filterTagsRaw, projRaw string
	var execOverRaw, repConv, nextRun, lastRun sql.NullString
	if err := row.Scan(
		&sc.ID, &sc.Name, &sc.PromptTemplate, &sc.Cron, &sc.Timezone, &enabled,
		&sc.TargetScope, &sc.ProjectScopeMode, &filterTagsRaw, &projRaw, &sc.BotID,
		&inhMem, &inhSkills, &execOverRaw, &repConv,
		&sc.ConcurrencyPolicy, &sc.MisfirePolicy, &sc.MaxActiveOccurrences,
		&nextRun, &lastRun, &sc.CreatedAt, &sc.UpdatedAt,
	); err != nil {
		return domain.Schedule{}, err
	}
	sc.Enabled = enabled == 1
	sc.InheritBotMemory = inhMem == 1
	sc.InheritBotSkills = inhSkills == 1
	sc.ReportConversationID = scanNullStr(repConv)
	sc.NextRunAt = scanNullStr(nextRun)
	sc.LastRunAt = scanNullStr(lastRun)
	sc.FilterTags = []string{}
	if filterTagsRaw != "" {
		_ = json.Unmarshal([]byte(filterTagsRaw), &sc.FilterTags)
	}
	if sc.FilterTags == nil {
		sc.FilterTags = []string{}
	}
	sc.TargetProjectIDs = []string{}
	if projRaw != "" {
		_ = json.Unmarshal([]byte(projRaw), &sc.TargetProjectIDs)
	}
	if sc.TargetProjectIDs == nil {
		sc.TargetProjectIDs = []string{}
	}
	if execOverRaw.Valid && strings.TrimSpace(execOverRaw.String) != "" && execOverRaw.String != "null" {
		var spec domain.DynamicExecutorSpec
		if json.Unmarshal([]byte(execOverRaw.String), &spec) == nil {
			sc.ExecutorOverride = &spec
		}
	}
	return sc, nil
}

func scanOccurrence(row rowScanner) (domain.ScheduleOccurrence, error) {
	var occ domain.ScheduleOccurrence
	var botID, resolvedRaw, ctxSummary, started, completed, errStr sql.NullString
	if err := row.Scan(
		&occ.ID, &occ.ScheduleID, &botID, &occ.DedupeKey, &occ.RootTaskID, &resolvedRaw,
		&ctxSummary, &occ.ScheduledAt, &started, &completed, &occ.Status, &errStr,
	); err != nil {
		return domain.ScheduleOccurrence{}, err
	}
	if botID.Valid {
		occ.BotID = botID.String
	}
	occ.ResolvedProjectIDs = []string{}
	if resolvedRaw.Valid && resolvedRaw.String != "" {
		_ = json.Unmarshal([]byte(resolvedRaw.String), &occ.ResolvedProjectIDs)
	}
	occ.ContextSummary = scanNullStr(ctxSummary)
	occ.StartedAt = scanNullStr(started)
	occ.CompletedAt = scanNullStr(completed)
	occ.Error = scanNullStr(errStr)
	return occ, nil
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

func parseTimestamp(s string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t.UTC(), nil
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.UTC(), nil
	}
	return time.Time{}, fmt.Errorf("invalid RFC3339 timestamp %q", s)
}

func minuteBucket(ts string) (string, error) {
	t, err := parseTimestamp(ts)
	if err != nil {
		return "", err
	}
	return t.UTC().Format("2006-01-02T15:04"), nil
}

func newID(prefix string) string {
	return prefix + "_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:16]
}

func nonNilSlice(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func nullStrPtr(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

func scanNullStr(ns sql.NullString) *string {
	if !ns.Valid {
		return nil
	}
	v := ns.String
	return &v
}
