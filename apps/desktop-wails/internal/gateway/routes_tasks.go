package gateway

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

var validBatchTaskActions = map[string]bool{
	"mark_read": true,
	"archive":   true,
	"cancel":    true,
	"retry":     true,
}

func (s *Server) registerTaskRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET "+botvisBasePath+"/bots", s.handleListBots)
	mux.HandleFunc("GET "+botvisBasePath+"/bot-templates", s.handleListBotTemplates)
	mux.HandleFunc("POST "+botvisBasePath+"/bots", s.handleCreateBot)
	mux.HandleFunc("PATCH "+botvisBasePath+"/bots/{botId}", s.handleUpdateBot)
	mux.HandleFunc("DELETE "+botvisBasePath+"/bots/{botId}", s.handleDeleteBot)
	mux.HandleFunc("GET "+botvisBasePath+"/bots/{botId}/activity", s.handleGetBotActivity)
	mux.HandleFunc("GET "+botvisBasePath+"/bots/{botId}/projects", s.handleGetBotProjects)
	mux.HandleFunc("POST "+botvisBasePath+"/route", s.handlePlanRoute)

	mux.HandleFunc("GET "+botvisBasePath+"/conversations", s.handleListConversations)
	mux.HandleFunc("POST "+botvisBasePath+"/conversations", s.handleCreateConversation)
	mux.HandleFunc("POST "+botvisBasePath+"/conversations/{conversationId}/messages", s.handleSendConversationMessage)
	mux.HandleFunc("GET "+botvisBasePath+"/conversations/{conversationId}/timeline", s.handleGetConversationTimeline)

	mux.HandleFunc("GET "+botvisBasePath+"/tasks/inbox", s.handleListInbox)
	mux.HandleFunc("GET "+botvisBasePath+"/tasks", s.handleListTasks)
	mux.HandleFunc("POST "+botvisBasePath+"/tasks", s.handleCreateTask)
	mux.HandleFunc("POST "+botvisBasePath+"/tasks/{taskId}/children", s.handleCreateChildTask)
	mux.HandleFunc("POST "+botvisBasePath+"/tasks/{taskId}/route", s.handleRouteTask)
	mux.HandleFunc("POST "+botvisBasePath+"/tasks/read-receipts", s.handleTaskReadReceipts)
	mux.HandleFunc("POST "+botvisBasePath+"/tasks/batch", s.handleBatchTaskAction)
	mux.HandleFunc("GET "+botvisBasePath+"/tasks/{taskId}/timeline", s.handleGetTaskTimeline)
}

func (s *Server) handleListBots(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	bots, err := s.cp.ListBotRoster(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"bots": nonNilSlice(bots),
	})
}

func (s *Server) handleListBotTemplates(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	templates := s.cp.ListBotTemplates(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{
		"templates": nonNilSlice(templates),
	})
}

func (s *Server) handleCreateBot(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var input domain.CreateBotInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.Name) == "" {
		writeDomainError(w, domain.NewValidationError("Field 'name' is required"))
		return
	}
	s.runWithIdempotency(w, r, "bot.create", func(ctx context.Context) (idempotentResult, error) {
		saved, err := s.cp.CreateBot(ctx, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         map[string]any{"bot": saved},
			ResourceType: "bot",
			ResourceID:   saved.ID,
		}, nil
	})
}

func (s *Server) handleUpdateBot(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	if botID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':botId'"))
		return
	}
	var input domain.UpdateBotInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	s.runWithIdempotency(w, r, "bot.update", func(ctx context.Context) (idempotentResult, error) {
		updated, err := s.cp.UpdateBot(ctx, botID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"bot": updated},
			ResourceType: "bot",
			ResourceID:   botID,
		}, nil
	})
}

func (s *Server) handleDeleteBot(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	if botID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':botId'"))
		return
	}
	s.runWithIdempotency(w, r, "bot.delete", func(ctx context.Context) (idempotentResult, error) {
		if err := s.cp.DeleteBot(ctx, botID); err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"ok": true, "deletedId": botID},
			ResourceType: "bot",
			ResourceID:   botID,
		}, nil
	})
}

func (s *Server) handleGetBotProjects(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	if botID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':botId'"))
		return
	}
	res, err := s.cp.ResolveBotProjects(r.Context(), botID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	res.Projects = nonNilSlice(res.Projects)
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleGetBotActivity(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	if botID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':botId'"))
		return
	}
	act, err := s.cp.GetBotActivity(r.Context(), botID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	act.Tasks = nonNilSlice(act.Tasks)
	act.Runs = nonNilSlice(act.Runs)
	act.Approvals = nonNilSlice(act.Approvals)
	act.Conversations = nonNilSlice(act.Conversations)
	act.Memories = nonNilSlice(act.Memories)
	act.Skills = nonNilSlice(act.Skills)
	act.Proposals = nonNilSlice(act.Proposals)
	act.Schedules = nonNilSlice(act.Schedules)
	act.ManagedProjects = nonNilSlice(act.ManagedProjects)
	writeJSON(w, http.StatusOK, act)
}

func (s *Server) handlePlanRoute(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var input domain.RouteInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	plan, err := s.cp.PlanRoute(r.Context(), input)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, plan)
}

func (s *Server) handleListConversations(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	q := r.URL.Query()
	convs, err := s.cp.ListConversations(r.Context(), domain.ConversationFilter{
		BotID:     q.Get("botId"),
		ProjectID: q.Get("projectId"),
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"conversations": nonNilSlice(convs),
	})
}

func (s *Server) handleCreateConversation(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var input domain.CreateConversationInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.Title) == "" {
		writeDomainError(w, domain.NewValidationError("Field 'title' is required"))
		return
	}
	s.runWithIdempotency(w, r, "conversation.create", func(ctx context.Context) (idempotentResult, error) {
		conv, err := s.cp.CreateConversation(ctx, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         map[string]any{"conversation": conv},
			ResourceType: "conversation",
			ResourceID:   conv.ID,
		}, nil
	})
}

func (s *Server) handleSendConversationMessage(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	convID := strings.TrimSpace(r.PathValue("conversationId"))
	if convID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':conversationId'"))
		return
	}
	var input domain.SendConversationMessageInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.Content) == "" {
		writeDomainError(w, domain.NewValidationError("Field 'content' is required"))
		return
	}
	s.runWithIdempotency(w, r, "conversation.message", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.SendConversationMessage(ctx, convID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		res.Replies = nonNilSlice(res.Replies)
		res.ChildTasks = nonNilSlice(res.ChildTasks)
		res.Timeline = nonNilSlice(res.Timeline)
		res.AutoRecordedMemories = nonNilSlice(res.AutoRecordedMemories)
		res.MemoryProposals = nonNilSlice(res.MemoryProposals)
		res.Conflicts = nonNilSlice(res.Conflicts)
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         res,
			ResourceType: "conversation",
			ResourceID:   convID,
		}, nil
	})
}

func (s *Server) handleGetConversationTimeline(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	convID := strings.TrimSpace(r.PathValue("conversationId"))
	if convID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':conversationId'"))
		return
	}
	tl, err := s.cp.GetConversationTimeline(r.Context(), convID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	tl.Timeline = nonNilSlice(tl.Timeline)
	tl.Messages = nonNilSlice(tl.Messages)
	tl.RunEvents = nonNilSlice(tl.RunEvents)
	writeJSON(w, http.StatusOK, tl)
}

func (s *Server) handleListInbox(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	q := r.URL.Query()
	filterParam := q.Get("filter")
	unreadOnly := q.Get("unreadOnly") == "true" || filterParam == "unread"
	needsActionOnly := q.Get("needsActionOnly") == "true" || filterParam == "needs_action"
	limit := parsePositiveIntOrDefault(q.Get("limit"), 200)
	offset := parseNonNegativeIntOrDefault(q.Get("offset"), 0)
	userID := strings.TrimSpace(q.Get("userId"))
	if userID == "" {
		userID = "local-user"
	}

	filterName := "all"
	if unreadOnly {
		filterName = "unread"
	}
	tasks, err := s.cp.ListInbox(r.Context(), domain.InboxFilter{
		Filter:          filterName,
		UnreadOnly:      unreadOnly,
		NeedsActionOnly: needsActionOnly,
		Status:          q.Get("status"),
		ProjectID:       q.Get("projectId"),
		BotID:           q.Get("botId"),
		Q:               q.Get("q"),
		UserID:          userID,
		Limit:           limit,
		Offset:          offset,
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	safeTasks := nonNilSlice(tasks)
	writeJSON(w, http.StatusOK, map[string]any{
		"tasks": safeTasks,
		"inbox": safeTasks,
	})
}

func (s *Server) handleListTasks(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	q := r.URL.Query()
	tasks, err := s.cp.ListTasks(r.Context(), domain.InboxFilter{
		ProjectID:       q.Get("projectId"),
		BotID:           q.Get("botId"),
		Status:          q.Get("status"),
		ScheduleID:      q.Get("scheduleId"),
		IncludeArchived: q.Get("includeArchived") == "true",
		Q:               q.Get("q"),
		Limit:           parsePositiveIntOrDefault(q.Get("limit"), 500),
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"tasks": nonNilSlice(tasks),
	})
}

func (s *Server) handleCreateTask(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var input domain.CreateTaskInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.Title) == "" {
		writeDomainError(w, domain.NewValidationError("Field 'title' is required"))
		return
	}
	s.runWithIdempotency(w, r, "task.create", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.CreateTask(ctx, input)
		if err != nil {
			return idempotentResult{}, err
		}
		body := map[string]any{"task": res.Task}
		if res.Run != nil {
			body["run"] = res.Run
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         body,
			ResourceType: "task",
			ResourceID:   res.Task.ID,
		}, nil
	})
}

func (s *Server) handleCreateChildTask(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	parentTaskID := strings.TrimSpace(r.PathValue("taskId"))
	if parentTaskID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':taskId'"))
		return
	}
	var input domain.CreateChildTaskInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.Title) == "" {
		writeDomainError(w, domain.NewValidationError("Field 'title' is required"))
		return
	}
	s.runWithIdempotency(w, r, "task.create_child", func(ctx context.Context) (idempotentResult, error) {
		child, err := s.cp.CreateChildTask(ctx, parentTaskID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         map[string]any{"task": child},
			ResourceType: "task",
			ResourceID:   child.ID,
		}, nil
	})
}

func (s *Server) handleRouteTask(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	taskID := strings.TrimSpace(r.PathValue("taskId"))
	if taskID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':taskId'"))
		return
	}
	var input domain.RouteTaskInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.ProjectID) == "" {
		writeDomainError(w, domain.NewValidationError("Field 'projectId' is required"))
		return
	}
	s.runWithIdempotency(w, r, "task.route", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.RouteTask(ctx, taskID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         res,
			ResourceType: "task",
			ResourceID:   taskID,
		}, nil
	})
}

func (s *Server) handleTaskReadReceipts(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var body struct {
		TaskIDs []string `json:"taskIds"`
		UserID  string   `json:"userId"`
	}
	if !decodeJSONObject(w, r, &body) {
		return
	}
	if body.TaskIDs == nil {
		writeDomainError(w, domain.NewValidationError("Field 'taskIds' must be an array"))
		return
	}
	userID := strings.TrimSpace(body.UserID)
	if userID == "" {
		userID = "local-user"
	}
	s.runWithIdempotency(w, r, "task.read_receipts", func(ctx context.Context) (idempotentResult, error) {
		receipts, err := s.cp.MarkTasksRead(ctx, body.TaskIDs, userID)
		if err != nil {
			return idempotentResult{}, err
		}
		safe := nonNilSlice(receipts)
		return idempotentResult{
			Status: http.StatusOK,
			Body: map[string]any{
				"ok":       true,
				"count":    len(safe),
				"receipts": safe,
			},
			ResourceType: "read_receipts",
		}, nil
	})
}

func (s *Server) handleBatchTaskAction(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var body domain.BatchTaskActionInput
	if !decodeJSONObject(w, r, &body) {
		return
	}
	if !validBatchTaskActions[body.Action] {
		writeDomainError(w, domain.NewValidationError("Invalid batch action %q", body.Action))
		return
	}
	if body.TaskIDs == nil {
		writeDomainError(w, domain.NewValidationError("Field 'taskIds' must be an array"))
		return
	}
	if strings.TrimSpace(body.UserID) == "" {
		body.UserID = "local-user"
	}
	if body.IdempotencyKey == nil {
		if key := idempotencyKeyFromRequest(r); key != "" {
			prefixed := "batch:" + key
			body.IdempotencyKey = &prefixed
		}
	}
	s.runWithIdempotency(w, r, "task.batch."+body.Action, func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.BatchTaskAction(ctx, body)
		if err != nil {
			return idempotentResult{}, err
		}
		res.Items = nonNilSlice(res.Items)
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         res,
			ResourceType: "batch_task",
		}, nil
	})
}

func (s *Server) handleGetTaskTimeline(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	taskID := strings.TrimSpace(r.PathValue("taskId"))
	if taskID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':taskId'"))
		return
	}
	detail, err := s.cp.GetTaskDetail(r.Context(), taskID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	detail.ChildTasks = nonNilSlice(detail.ChildTasks)
	detail.LinkedProjects = nonNilSlice(detail.LinkedProjects)
	detail.Runs = nonNilSlice(detail.Runs)
	detail.Handoffs = nonNilSlice(detail.Handoffs)
	detail.Approvals = nonNilSlice(detail.Approvals)
	detail.Timeline = nonNilSlice(detail.Timeline)
	writeJSON(w, http.StatusOK, detail)
}

func parsePositiveIntOrDefault(raw string, def int) int {
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || n <= 0 {
		return def
	}
	return n
}

func parseNonNegativeIntOrDefault(raw string, def int) int {
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || n < 0 {
		return def
	}
	return n
}
