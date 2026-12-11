package gateway

import (
	"context"
	"net/http"
	"strings"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

func (s *Server) registerExecutionRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST "+botvisBasePath+"/tasks/{taskId}/runs", s.handleStartRun)
	mux.HandleFunc("GET "+botvisBasePath+"/tasks/{taskId}/handoffs", s.handleListTaskHandoffs)
	mux.HandleFunc("POST "+botvisBasePath+"/tasks/{taskId}/handoffs", s.handleCreateTaskHandoff)
	mux.HandleFunc("POST "+botvisBasePath+"/runs/{runId}/pause", s.handlePauseRun)
	mux.HandleFunc("POST "+botvisBasePath+"/runs/{runId}/resume", s.handleResumeRun)
	mux.HandleFunc("POST "+botvisBasePath+"/runs/{runId}/cancel", s.handleCancelRun)

	mux.HandleFunc("GET "+botvisBasePath+"/schedules", s.handleListSchedules)
	mux.HandleFunc("GET "+botvisBasePath+"/schedules/occurrences", s.handleListAllScheduleOccurrences)
	mux.HandleFunc("DELETE "+botvisBasePath+"/schedules/occurrences/{occurrenceId}", s.handleDeleteScheduleOccurrence)
	mux.HandleFunc("POST "+botvisBasePath+"/schedules/occurrences/{occurrenceId}/session", s.handleEnsureScheduleOccurrenceSession)
	mux.HandleFunc("POST "+botvisBasePath+"/schedules", s.handleCreateSchedule)
	mux.HandleFunc("PATCH "+botvisBasePath+"/schedules/{scheduleId}", s.handleUpdateSchedule)
	mux.HandleFunc("DELETE "+botvisBasePath+"/schedules/{scheduleId}", s.handleDeleteSchedule)
	mux.HandleFunc("POST "+botvisBasePath+"/schedules/{scheduleId}/trigger", s.handleTriggerSchedule)
	mux.HandleFunc("GET "+botvisBasePath+"/schedules/{scheduleId}/occurrences", s.handleListScheduleOccurrences)
	mux.HandleFunc("GET "+botvisBasePath+"/bots/{botId}/schedules", s.handleListBotSchedules)
	mux.HandleFunc("POST "+botvisBasePath+"/bots/{botId}/schedules", s.handleCreateBotSchedule)

	mux.HandleFunc("GET "+botvisBasePath+"/providers", s.handleListProviders)
	mux.HandleFunc("GET "+botvisBasePath+"/accounts", s.handleListAccounts)
	mux.HandleFunc("POST "+botvisBasePath+"/accounts", s.handleRegisterAccount)
	mux.HandleFunc("POST "+botvisBasePath+"/accounts/{accountId}/health-check", s.handleCheckAccountHealth)
	mux.HandleFunc("GET "+botvisBasePath+"/usage", s.handleGetUsageSummary)
	mux.HandleFunc("GET "+botvisBasePath+"/usage/accounts/{accountId}", s.handleGetAccountUsage)
	mux.HandleFunc("POST "+botvisBasePath+"/runs/{runId}/leases", s.handleReserveAccountLease)
	mux.HandleFunc("DELETE "+botvisBasePath+"/runs/{runId}/leases/{leaseId}", s.handleReleaseAccountLease)
}

func normalizeProviderID(provider string) string {
	lower := strings.ToLower(strings.TrimSpace(provider))
	switch lower {
	case "claudeagent", "claude-agent", "claude-code":
		return "claude"
	case "openai-codex", "codex-cli":
		return "codex"
	default:
		return lower
	}
}

func (s *Server) handleStartRun(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	taskID := strings.TrimSpace(r.PathValue("taskId"))
	if taskID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':taskId'"))
		return
	}
	var input domain.StartRunInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	input.TaskID = taskID
	if input.Provider != "" {
		input.Provider = normalizeProviderID(input.Provider)
	}
	if input.RequestID == "" {
		input.RequestID = idempotencyKeyFromRequest(r)
	}
	s.runWithIdempotency(w, r, "task.run_start", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.StartRun(ctx, input)
		if err != nil {
			return idempotentResult{}, err
		}
		res.Events = nonNilSlice(res.Events)
		res.BudgetWarnings = nonNilSlice(res.BudgetWarnings)
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         res,
			ResourceType: "run",
			ResourceID:   res.Run.ID,
		}, nil
	})
}

func (s *Server) handleListTaskHandoffs(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	taskID := strings.TrimSpace(r.PathValue("taskId"))
	if taskID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':taskId'"))
		return
	}
	handoffs, err := s.cp.ListTaskHandoffs(r.Context(), taskID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"handoffs": nonNilSlice(handoffs),
	})
}

func (s *Server) handleCreateTaskHandoff(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	taskID := strings.TrimSpace(r.PathValue("taskId"))
	if taskID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':taskId'"))
		return
	}
	var input domain.CreateHandoffInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if input.HandoffRequestID == "" {
		input.HandoffRequestID = idempotencyKeyFromRequest(r)
	}
	s.runWithIdempotency(w, r, "task.handoff", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.CreateTaskHandoff(ctx, taskID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         res,
			ResourceType: "handoff",
			ResourceID:   res.Handoff.ID,
		}, nil
	})
}

func (s *Server) handlePauseRun(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	runID := strings.TrimSpace(r.PathValue("runId"))
	if runID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':runId'"))
		return
	}
	s.runWithIdempotency(w, r, "run.pause", func(ctx context.Context) (idempotentResult, error) {
		run, err := s.cp.PauseRun(ctx, runID)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"run": run},
			ResourceType: "run",
			ResourceID:   runID,
		}, nil
	})
}

func (s *Server) handleResumeRun(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	runID := strings.TrimSpace(r.PathValue("runId"))
	if runID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':runId'"))
		return
	}
	var body struct {
		Prompt string `json:"prompt"`
	}
	if !decodeJSONObject(w, r, &body) {
		return
	}
	s.runWithIdempotency(w, r, "run.resume", func(ctx context.Context) (idempotentResult, error) {
		run, err := s.cp.ResumeRun(ctx, runID, body.Prompt)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"run": run},
			ResourceType: "run",
			ResourceID:   runID,
		}, nil
	})
}

func (s *Server) handleCancelRun(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	runID := strings.TrimSpace(r.PathValue("runId"))
	if runID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':runId'"))
		return
	}
	var body struct {
		Reason string `json:"reason"`
	}
	if !decodeJSONObject(w, r, &body) {
		return
	}
	s.runWithIdempotency(w, r, "run.cancel", func(ctx context.Context) (idempotentResult, error) {
		run, err := s.cp.CancelRun(ctx, runID, body.Reason)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"run": run},
			ResourceType: "run",
			ResourceID:   runID,
		}, nil
	})
}

func (s *Server) handleListSchedules(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.URL.Query().Get("botId"))
	var (
		schedules []domain.Schedule
		err       error
	)
	if botID != "" {
		schedules, err = s.cp.ListBotSchedules(r.Context(), botID)
	} else {
		schedules, err = s.cp.ListSchedules(r.Context())
	}
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"schedules": nonNilSlice(schedules),
	})
}

func (s *Server) handleListBotSchedules(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	if botID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':botId'"))
		return
	}
	bot, err := s.cp.GetBot(r.Context(), botID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if bot == nil {
		writeDomainError(w, domain.NewNotFoundError("Bot %q not found", botID))
		return
	}
	schedules, err := s.cp.ListBotSchedules(r.Context(), botID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"schedules": nonNilSlice(schedules),
	})
}

func (s *Server) handleCreateBotSchedule(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	if botID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':botId'"))
		return
	}
	bot, err := s.cp.GetBot(r.Context(), botID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if bot == nil {
		writeDomainError(w, domain.NewNotFoundError("Bot %q not found", botID))
		return
	}
	var input domain.CreateScheduleInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	input.BotID = botID
	if strings.TrimSpace(input.Name) == "" ||
		strings.TrimSpace(input.PromptTemplate) == "" ||
		strings.TrimSpace(input.Cron) == "" {
		writeDomainError(w, domain.NewValidationError("Fields 'name', 'promptTemplate', and 'cron' are required"))
		return
	}
	s.runWithIdempotency(w, r, "bot.schedule.create", func(ctx context.Context) (idempotentResult, error) {
		sched, err := s.cp.CreateSchedule(ctx, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         map[string]any{"schedule": sched},
			ResourceType: "schedule",
			ResourceID:   sched.ID,
		}, nil
	})
}

func (s *Server) handleDeleteSchedule(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	scheduleID := strings.TrimSpace(r.PathValue("scheduleId"))
	if scheduleID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':scheduleId'"))
		return
	}
	s.runWithIdempotency(w, r, "schedule.delete", func(ctx context.Context) (idempotentResult, error) {
		if err := s.cp.DeleteSchedule(ctx, scheduleID); err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"ok": true, "deletedId": scheduleID},
			ResourceType: "schedule",
			ResourceID:   scheduleID,
		}, nil
	})
}

func (s *Server) handleCreateSchedule(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var input domain.CreateScheduleInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.Name) == "" ||
		strings.TrimSpace(input.PromptTemplate) == "" ||
		strings.TrimSpace(input.Cron) == "" ||
		strings.TrimSpace(input.BotID) == "" {
		writeDomainError(w, domain.NewValidationError("Fields 'name', 'promptTemplate', 'cron', and 'botId' are required"))
		return
	}
	s.runWithIdempotency(w, r, "schedule.create", func(ctx context.Context) (idempotentResult, error) {
		sched, err := s.cp.CreateSchedule(ctx, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         map[string]any{"schedule": sched},
			ResourceType: "schedule",
			ResourceID:   sched.ID,
		}, nil
	})
}

func (s *Server) handleUpdateSchedule(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	scheduleID := strings.TrimSpace(r.PathValue("scheduleId"))
	if scheduleID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':scheduleId'"))
		return
	}
	var input domain.UpdateScheduleInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	s.runWithIdempotency(w, r, "schedule.update", func(ctx context.Context) (idempotentResult, error) {
		sched, err := s.cp.UpdateSchedule(ctx, scheduleID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"schedule": sched},
			ResourceType: "schedule",
			ResourceID:   scheduleID,
		}, nil
	})
}

func (s *Server) handleTriggerSchedule(w http.ResponseWriter, r *http.Request) {
	if s.proxyToUpstreamWithAuth(w, r) {
		return
	}
	if !s.requireControlPlane(w) {
		return
	}
	scheduleID := strings.TrimSpace(r.PathValue("scheduleId"))
	if scheduleID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':scheduleId'"))
		return
	}
	var input domain.TriggerScheduleInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	s.runWithIdempotency(w, r, "schedule.trigger", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.TriggerSchedule(ctx, scheduleID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		resolvedIDs := res.ResolvedProjectIDs
		if resolvedIDs == nil {
			resolvedIDs = res.Occurrence.ResolvedProjectIDs
		}
		ctxSummary := res.ContextSummary
		if ctxSummary == nil {
			ctxSummary = res.Occurrence.ContextSummary
		}
		return idempotentResult{
			Status: http.StatusOK,
			Body: map[string]any{
				"occurrence":         res.Occurrence,
				"task":               res.RootTask,
				"rootTask":           res.RootTask,
				"childTasks":         nonNilSlice(res.ChildTasks),
				"resolvedProjectIds": nonNilSlice(resolvedIDs),
				"contextSummary":     ctxSummary,
				"deduplicated":       res.Deduplicated,
				"skipped":            res.Skipped,
			},
			ResourceType: "schedule_occurrence",
			ResourceID:   res.Occurrence.ID,
		}, nil
	})
}

func (s *Server) handleListAllScheduleOccurrences(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	scheduleID := strings.TrimSpace(r.URL.Query().Get("scheduleId"))
	botID := strings.TrimSpace(r.URL.Query().Get("botId"))
	limit := parsePositiveIntOrDefault(r.URL.Query().Get("limit"), 300)
	if limit > 1000 {
		limit = 1000
	}
	occs, err := s.cp.ListScheduleOccurrences(r.Context(), scheduleID, limit)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if botID != "" {
		filtered := make([]domain.ScheduleOccurrence, 0, len(occs))
		for _, occ := range occs {
			if occ.BotID == botID {
				filtered = append(filtered, occ)
			}
		}
		occs = filtered
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"occurrences": nonNilSlice(occs),
	})
}

func (s *Server) handleDeleteScheduleOccurrence(w http.ResponseWriter, r *http.Request) {
	if s.proxyToUpstreamWithAuth(w, r) {
		return
	}
	if !s.requireControlPlane(w) {
		return
	}
	occurrenceID := strings.TrimSpace(r.PathValue("occurrenceId"))
	if occurrenceID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':occurrenceId'"))
		return
	}
	s.runWithIdempotency(w, r, "schedule.occurrence.delete", func(ctx context.Context) (idempotentResult, error) {
		if err := s.cp.DeleteScheduleOccurrence(ctx, occurrenceID); err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"deleted": true, "occurrenceId": occurrenceID},
			ResourceType: "schedule_occurrence",
			ResourceID:   occurrenceID,
		}, nil
	})
}

func (s *Server) handleEnsureScheduleOccurrenceSession(w http.ResponseWriter, r *http.Request) {
	if s.proxyToUpstreamWithAuth(w, r) {
		return
	}
	if !s.requireControlPlane(w) {
		return
	}
	occurrenceID := strings.TrimSpace(r.PathValue("occurrenceId"))
	if occurrenceID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':occurrenceId'"))
		return
	}
	occs, err := s.cp.ListScheduleOccurrences(r.Context(), "", 2000)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	var matched *domain.ScheduleOccurrence
	for i := range occs {
		if occs[i].ID == occurrenceID {
			matched = &occs[i]
			break
		}
	}
	if matched == nil {
		writeDomainError(w, domain.NewNotFoundError("Schedule occurrence %q not found", occurrenceID))
		return
	}
	schedules, _ := s.cp.ListSchedules(r.Context())
	var sched *domain.Schedule
	for i := range schedules {
		if schedules[i].ID == matched.ScheduleID {
			sched = &schedules[i]
			break
		}
	}
	botID := strings.TrimSpace(matched.BotID)
	if botID == "" && sched != nil {
		botID = strings.TrimSpace(sched.BotID)
	}
	if botID == "" {
		botID = "bot-default"
	}
	scheduleName := matched.ScheduleID
	if sched != nil && strings.TrimSpace(sched.Name) != "" {
		scheduleName = strings.TrimSpace(sched.Name)
	}
	targetConvID := "conv_sched_occ_" + matched.ID
	if strings.TrimSpace(matched.RootTaskID) != "" {
		targetConvID = "conv_sched_" + strings.TrimSpace(matched.RootTaskID)
	}
	convs, _ := s.cp.ListConversations(r.Context(), domain.ConversationFilter{})
	var existing *domain.Conversation
	for i := range convs {
		if convs[i].ID == targetConvID {
			existing = &convs[i]
			break
		}
	}
	created := false
	var conv domain.Conversation
	if existing != nil {
		conv = *existing
	} else {
		stamp := matched.ScheduledAt
		if len(stamp) >= 16 {
			stamp = strings.ReplaceAll(stamp[5:16], "T", " ")
		}
		botIDCopy := botID
		createdConv, createErr := s.cp.CreateConversation(r.Context(), domain.CreateConversationInput{
			ID:    targetConvID,
			Title: scheduleName + " · " + stamp,
			Scope: "bot",
			BotID: &botIDCopy,
		})
		if createErr != nil {
			writeDomainError(w, createErr)
			return
		}
		conv = createdConv
		created = true
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"conversation": conv,
		"botId":        botID,
		"threadId":     "botvis:conv:" + conv.ID,
		"created":      created,
	})
}

func (s *Server) handleListScheduleOccurrences(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	scheduleID := strings.TrimSpace(r.PathValue("scheduleId"))
	if scheduleID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':scheduleId'"))
		return
	}
	occs, err := s.cp.ListScheduleOccurrences(r.Context(), scheduleID, 200)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"occurrences": nonNilSlice(occs),
	})
}

func (s *Server) handleListProviders(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	localProviders, err := s.cp.ListProviders(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}

	order := make([]string, 0, len(localProviders)+4)
	merged := make(map[string]domain.ProviderInfo, len(localProviders)+4)

	addProvider := func(p domain.ProviderInfo) {
		key := normalizeProviderID(firstNonEmpty(p.Kind, p.ID))
		if key == "" {
			return
		}
		if p.Kind == "" {
			p.Kind = key
		}
		p.Models = nonNilSlice(p.Models)
		p.Capabilities = nonNilSlice(p.Capabilities)
		existing, ok := merged[key]
		if !ok {
			order = append(order, key)
			merged[key] = p
			return
		}
		existing.Available = existing.Available || p.Available
		existing.Authenticated = existing.Authenticated || p.Authenticated
		existing.Installed = existing.Installed || p.Installed
		existing.Models = mergeUniqueStrings(p.Models, existing.Models)
		if len(existing.Capabilities) == 0 && len(p.Capabilities) > 0 {
			existing.Capabilities = p.Capabilities
		}
		if p.Source != "" {
			existing.Source = p.Source
		}
		if p.Name != "" {
			existing.Name = p.Name
		}
		if p.Detail != nil {
			existing.Detail = p.Detail
		}
		merged[key] = existing
	}

	for _, p := range localProviders {
		if p.Source == "" {
			p.Source = "botvis"
		}
		addProvider(p)
	}

	if s.upstream != nil && s.upstream.IsReady() {
		if upstreamProvs, err := s.upstream.FetchProviders(r.Context()); err == nil {
			for _, up := range upstreamProvs {
				if up.Source == "" {
					up.Source = "upcomputer"
				}
				addProvider(up)
			}
		}
	}

	out := make([]domain.ProviderInfo, 0, len(order))
	for _, key := range order {
		out = append(out, merged[key])
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"providers": out,
	})
}

func (s *Server) handleListAccounts(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	provider := strings.TrimSpace(r.URL.Query().Get("provider"))
	if provider != "" {
		provider = normalizeProviderID(provider)
	}
	accounts, err := s.cp.ListAccounts(r.Context(), provider)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"accounts": nonNilSlice(accounts),
	})
}

func (s *Server) handleRegisterAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var input domain.RegisterAccountInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.Provider) == "" ||
		strings.TrimSpace(input.DisplayName) == "" ||
		strings.TrimSpace(input.CredentialRef) == "" {
		writeDomainError(w, domain.NewValidationError("Fields 'provider', 'displayName', and 'credentialRef' are required"))
		return
	}
	input.Provider = normalizeProviderID(input.Provider)
	if input.MaxConcurrentRuns <= 0 {
		input.MaxConcurrentRuns = 2
	}
	if input.Enabled == nil {
		t := true
		input.Enabled = &t
	}
	s.runWithIdempotency(w, r, "account.create", func(ctx context.Context) (idempotentResult, error) {
		acct, err := s.cp.RegisterAccount(ctx, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         map[string]any{"account": acct},
			ResourceType: "account",
			ResourceID:   acct.ID,
		}, nil
	})
}

func (s *Server) handleCheckAccountHealth(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	accountID := strings.TrimSpace(r.PathValue("accountId"))
	if accountID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':accountId'"))
		return
	}
	s.runWithIdempotency(w, r, "account.health_check", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.CheckAccountHealth(ctx, accountID)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         res,
			ResourceType: "account",
			ResourceID:   accountID,
		}, nil
	})
}

func (s *Server) handleGetUsageSummary(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	summary, err := s.cp.GetUsageSummary(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	summary.Accounts = nonNilSlice(summary.Accounts)
	summary.Leases = nonNilSlice(summary.Leases)
	summary.QuotaSnapshots = nonNilSlice(summary.QuotaSnapshots)
	summary.ByProvider = nonNilSlice(summary.ByProvider)
	summary.Budgets = nonNilSlice(summary.Budgets)
	writeJSON(w, http.StatusOK, summary)
}

func (s *Server) handleGetAccountUsage(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	accountID := strings.TrimSpace(r.PathValue("accountId"))
	if accountID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':accountId'"))
		return
	}
	res, err := s.cp.GetAccountUsage(r.Context(), accountID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	res.QuotaSnapshots = nonNilSlice(res.QuotaSnapshots)
	res.Leases = nonNilSlice(res.Leases)
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleReserveAccountLease(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	runID := strings.TrimSpace(r.PathValue("runId"))
	if runID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':runId'"))
		return
	}
	var input domain.ReserveLeaseInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.AccountID) == "" {
		writeDomainError(w, domain.NewValidationError("Field 'accountId' is required"))
		return
	}
	s.runWithIdempotency(w, r, "run.lease_reserve", func(ctx context.Context) (idempotentResult, error) {
		lease, err := s.cp.ReserveAccountLease(ctx, runID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         map[string]any{"lease": lease},
			ResourceType: "account_lease",
			ResourceID:   lease.ID,
		}, nil
	})
}

func (s *Server) handleReleaseAccountLease(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	leaseID := strings.TrimSpace(r.PathValue("leaseId"))
	if leaseID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':leaseId'"))
		return
	}
	s.runWithIdempotency(w, r, "run.lease_release", func(ctx context.Context) (idempotentResult, error) {
		lease, err := s.cp.ReleaseAccountLease(ctx, leaseID)
		if err != nil {
			return idempotentResult{}, err
		}
		if lease == nil {
			return idempotentResult{}, domain.NewNotFoundError("Account lease %q not found", leaseID)
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"ok": true, "lease": lease},
			ResourceType: "account_lease",
			ResourceID:   leaseID,
		}, nil
	})
}

func mergeUniqueStrings(primary []string, secondary []string) []string {
	seen := make(map[string]struct{}, len(primary)+len(secondary))
	out := make([]string, 0, len(primary)+len(secondary))
	for _, list := range [][]string{primary, secondary} {
		for _, item := range list {
			if _, ok := seen[item]; ok {
				continue
			}
			seen[item] = struct{}{}
			out = append(out, item)
		}
	}
	return out
}
