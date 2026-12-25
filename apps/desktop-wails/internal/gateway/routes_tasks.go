package gateway

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

var validBatchTaskActions = map[string]bool{
	"mark_read":         true,
	"dismiss_attention": true,
	"archive":           true,
	"cancel":            true,
	"retry":             true,
	"delete":            true,
}

func (s *Server) registerTaskRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET "+botvisBasePath+"/bots", s.handleListBots)
	mux.HandleFunc("GET "+botvisBasePath+"/bot-sidebar-preferences", s.handleGetBotSidebarPreferences)
	mux.HandleFunc("PUT "+botvisBasePath+"/bot-sidebar-preferences", s.handleUpdateBotSidebarPreferences)
	mux.HandleFunc("GET "+botvisBasePath+"/bot-templates", s.handleListBotTemplates)
	mux.HandleFunc("POST "+botvisBasePath+"/bots", s.handleCreateBot)
	mux.HandleFunc("PATCH "+botvisBasePath+"/bots/{botId}", s.handleUpdateBot)
	mux.HandleFunc("DELETE "+botvisBasePath+"/bots/{botId}", s.handleDeleteBot)
	mux.HandleFunc("POST "+botvisBasePath+"/bots/{botId}/read", s.handleMarkBotRead)
	mux.HandleFunc("GET "+botvisBasePath+"/bots/{botId}/activity", s.handleGetBotActivity)
	mux.HandleFunc("GET "+botvisBasePath+"/bots/{botId}/projects", s.handleGetBotProjects)
	mux.HandleFunc("POST "+botvisBasePath+"/bots/{botId}/chat-profile", s.handleEnsureBotChatProfile)
	mux.HandleFunc("POST "+botvisBasePath+"/route", s.handlePlanRoute)

	mux.HandleFunc("GET "+botvisBasePath+"/conversations", s.handleListConversations)
	mux.HandleFunc("POST "+botvisBasePath+"/conversations", s.handleCreateConversation)
	mux.HandleFunc("POST "+botvisBasePath+"/conversations/bulk-archive", s.handleBulkArchiveConversations)
	mux.HandleFunc("GET "+botvisBasePath+"/conversations/maintenance", s.handleGetConversationMaintenance)
	mux.HandleFunc("POST "+botvisBasePath+"/conversations/maintenance", s.handleRunConversationMaintenance)
	mux.HandleFunc("GET "+botvisBasePath+"/conversations/{conversationId}", s.handleGetConversation)
	mux.HandleFunc("POST "+botvisBasePath+"/conversations/{conversationId}/archive", s.handleArchiveConversation)
	mux.HandleFunc("POST "+botvisBasePath+"/conversations/{conversationId}/unarchive", s.handleUnarchiveConversation)
	mux.HandleFunc("POST "+botvisBasePath+"/conversations/{conversationId}/messages", s.handleSendConversationMessage)
	mux.HandleFunc("GET "+botvisBasePath+"/conversations/{conversationId}/timeline", s.handleGetConversationTimeline)

	mux.HandleFunc("GET "+botvisBasePath+"/tasks/inbox", s.handleListInbox)
	mux.HandleFunc("GET "+botvisBasePath+"/tasks", s.handleListTasks)
	mux.HandleFunc("POST "+botvisBasePath+"/tasks", s.handleCreateTask)
	mux.HandleFunc("POST "+botvisBasePath+"/tasks/{taskId}/children", s.handleCreateChildTask)
	mux.HandleFunc("POST "+botvisBasePath+"/tasks/{taskId}/route", s.handleRouteTask)
	mux.HandleFunc("POST "+botvisBasePath+"/tasks/{taskId}/proposal/resolve", s.handleResolveTaskProposal)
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

func (s *Server) handleGetBotSidebarPreferences(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	prefs, err := s.cp.GetBotSidebarPreferences(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	prefs.PinnedBotIDs = nonNilSlice(prefs.PinnedBotIDs)
	prefs.Layout.Groups = nonNilSlice(prefs.Layout.Groups)
	prefs.Layout.BotOrder = nonNilSlice(prefs.Layout.BotOrder)
	if prefs.Layout.BotGroupByID == nil {
		prefs.Layout.BotGroupByID = map[string]string{}
	}
	if prefs.Appearance != nil {
		prefs.Appearance.HiddenViewModes = nonNilSlice(prefs.Appearance.HiddenViewModes)
	}
	writeJSON(w, http.StatusOK, prefs)
}

func (s *Server) handleUpdateBotSidebarPreferences(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var body domain.UpdateBotSidebarPreferencesInput
	if !decodeJSONObject(w, r, &body) {
		return
	}
	prefs, err := s.cp.UpdateBotSidebarPreferences(r.Context(), body)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	prefs.PinnedBotIDs = nonNilSlice(prefs.PinnedBotIDs)
	prefs.Layout.Groups = nonNilSlice(prefs.Layout.Groups)
	prefs.Layout.BotOrder = nonNilSlice(prefs.Layout.BotOrder)
	if prefs.Layout.BotGroupByID == nil {
		prefs.Layout.BotGroupByID = map[string]string{}
	}
	if prefs.Appearance != nil {
		prefs.Appearance.HiddenViewModes = nonNilSlice(prefs.Appearance.HiddenViewModes)
	}
	writeJSON(w, http.StatusOK, prefs)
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

func (s *Server) handleMarkBotRead(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	if botID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':botId'"))
		return
	}
	var body domain.MarkBotReadInput
	if !decodeJSONObject(w, r, &body) {
		return
	}
	res, err := s.cp.MarkBotRead(r.Context(), botID, body)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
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

func (s *Server) handleEnsureBotChatProfile(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	if botID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':botId'"))
		return
	}
	var body struct {
		Locale string `json:"locale"`
		Force  bool   `json:"force"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&body)
	}

	bot, err := s.cp.GetBot(r.Context(), botID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if bot == nil {
		writeDomainError(w, domain.NewNotFoundError("bot %q not found", botID))
		return
	}
	if !body.Force && bot.ChatIntro != nil && strings.TrimSpace(*bot.ChatIntro) != "" && len(bot.StarterPrompts) >= 2 {
		writeJSON(w, http.StatusOK, map[string]any{"bot": bot, "generated": false})
		return
	}

	isZh := body.Locale == "zh" || (body.Locale != "en" && containsCJK(bot.Name+bot.Description+bot.Instructions))
	name := strings.TrimSpace(bot.Name)
	if name == "" {
		name = "Bot"
	}
	var managedProjectNames []string
	if res, pErr := s.cp.ResolveBotProjects(r.Context(), botID); pErr == nil {
		for _, proj := range res.Projects {
			if pName := strings.TrimSpace(proj.Name); pName != "" {
				managedProjectNames = append(managedProjectNames, pName)
				if len(managedProjectNames) >= 4 {
					break
				}
			}
		}
	}

	intro := buildFallbackBotChatIntro(bot, name, managedProjectNames, isZh)
	var prompts []domain.BotStarterPrompt
	if isBuiltInDefaultPersonalBot(bot) {
		if isZh {
			intro = "你好，我是你的个人总控助手 Botvis。直接告诉我你想做什么，无论是配置专属智能体、搭建业务系统或智能客服，还是自动处理日常工作，我都能一步步帮你落地。"
			prompts = []domain.BotStarterPrompt{
				{
					Label:  "配置专属智能体",
					Prompt: "我想配置一个专属智能体（Bot）。请先问我它要负责什么具体场景（例如运营、私人助理、数据分析或内容创作），然后一步步帮我创建并配好职责、记忆和常用能力。",
				},
				{
					Label:  "搭建业务系统或客服助手",
					Prompt: "我想搭建一套自己用的业务管理系统或智能客服助手。请先用几个简短的问题帮我梳理需求和核心功能，再一步步帮我搭建出来。",
				},
			}
		} else {
			intro = "Hi, I am Botvis, your personal AI assistant. Tell me what you want to get done: configure a specialist Bot, build a business system or support assistant, or automate everyday work, and I will help you step by step."
			prompts = []domain.BotStarterPrompt{
				{
					Label:  "Create a Specialist Bot",
					Prompt: "I want to set up a specialist Bot. Ask what concrete role it should handle (such as ops, personal assistant, analyst, or content), then help me configure its instructions, memory, and tools step by step.",
				},
				{
					Label:  "Build a Business System or Support Bot",
					Prompt: "I want to build a business management system or customer support assistant. Ask a few short questions to clarify my workflow and core features, then help me set it up step by step.",
				},
			}
		}
	} else if isZh {
		prompts = []domain.BotStarterPrompt{
			{
				Label:  "梳理「" + name + "」当前重点事项",
				Prompt: "请围绕「" + name + "」的职责，帮我梳理当前最值得优先推进的事项并给出行动计划。",
			},
			{
				Label:  "排查「" + name + "」潜在问题与优化项",
				Prompt: "请结合「" + name + "」相关上下文，帮我检查当前存在的风险、阻塞项或可优化点，并提出具体建议。",
			},
		}
	} else {
		prompts = []domain.BotStarterPrompt{
			{
				Label:  "Outline priorities for " + name,
				Prompt: "Based on " + name + "'s responsibilities, outline the highest-priority next steps and propose an action plan.",
			},
			{
				Label:  "Review risks & quick wins for " + name,
				Prompt: "Review the current state for " + name + ", highlight key risks or blockers, and suggest concrete improvements.",
			},
		}
	}

	updated, err := s.cp.UpdateBot(r.Context(), botID, domain.UpdateBotInput{
		ChatIntro:      &intro,
		StarterPrompts: prompts,
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"bot": updated, "generated": true})
}

func isBuiltInDefaultPersonalBot(bot *domain.BotProfile) bool {
	if bot == nil {
		return false
	}
	desc := strings.ToLower(strings.TrimSpace(bot.Description))
	instr := strings.ToLower(strings.TrimSpace(bot.Instructions))
	hasDefaultDescPrefix := strings.HasPrefix(desc, "your self-growing personal bot across managed projects") ||
		strings.HasPrefix(desc, "your self-growing personal bot: remembers context") ||
		strings.HasPrefix(desc, "flexible personal coding and project operations bot")
	isDefaultDesc := desc == "" || hasDefaultDescPrefix
	isDefaultInstr := instr == "" || strings.HasPrefix(instr, "you are a self-growing personal agent independent of any single repository")
	if bot.ID == "bot-default" {
		return isDefaultDesc && isDefaultInstr
	}
	return hasDefaultDescPrefix && isDefaultInstr
}

func buildFallbackBotChatIntro(bot *domain.BotProfile, name string, projectNames []string, isZh bool) string {
	roleLabel := ""
	if bot.CustomRoleLabel != nil {
		roleLabel = strings.TrimSpace(*bot.CustomRoleLabel)
	}
	descSummary := summarizeBotText(bot.Description, map[bool]int{true: 110, false: 180}[isZh])
	instrSummary := summarizeBotText(bot.Instructions, map[bool]int{true: 110, false: 180}[isZh])
	distinctInstr := ""
	if instrSummary != "" {
		lowerDesc := strings.ToLower(descSummary)
		lowerInstr := strings.ToLower(instrSummary)
		if descSummary == "" || (!strings.Contains(lowerDesc, lowerInstr) && !strings.Contains(lowerInstr, lowerDesc)) {
			distinctInstr = instrSummary
		}
	}

	var capNames []string
	for _, c := range bot.Capabilities {
		if t := strings.TrimSpace(c); t != "" {
			capNames = append(capNames, t)
			if len(capNames) >= 5 {
				break
			}
		}
	}

	var parts []string
	if isZh {
		if descSummary != "" {
			parts = append(parts, ensureBotSentenceEnding(descSummary, true))
		} else if roleLabel != "" {
			parts = append(parts, "我是「"+name+"」（"+roleLabel+"），专注于该领域的日常分析、排查与执行支持。")
		} else {
			parts = append(parts, "我是「"+name+"」，专注于围绕你的目标提供分析建议、方案整理与具体任务执行。")
		}
		if distinctInstr != "" {
			parts = append(parts, "重点覆盖："+ensureBotSentenceEnding(distinctInstr, true))
		}
		var scopeDetails []string
		if len(capNames) > 0 {
			scopeDetails = append(scopeDetails, "能力范围涵盖 "+strings.Join(capNames, "、"))
		}
		if len(projectNames) > 0 {
			scopeDetails = append(scopeDetails, "关联项目覆盖 "+strings.Join(projectNames, "、"))
		}
		if len(scopeDetails) > 0 {
			parts = append(parts, strings.Join(scopeDetails, "，")+"。")
		} else if len(parts) == 1 {
			parts = append(parts, "可协助你梳理当前状态、排查潜在风险与问题，并结合上下文给出可执行的处理与优化方案。")
		}
		return truncateRunes(strings.Join(parts, ""), 320)
	}

	if descSummary != "" {
		parts = append(parts, ensureBotSentenceEnding(descSummary, false))
	} else if roleLabel != "" {
		parts = append(parts, "I am "+name+" ("+roleLabel+"), focused on analysis, troubleshooting, and execution in this domain.")
	} else {
		parts = append(parts, "I am "+name+", focused on helping you plan, investigate, and execute tasks tailored to your goals.")
	}
	if distinctInstr != "" {
		parts = append(parts, "Core focus: "+ensureBotSentenceEnding(distinctInstr, false))
	}
	var scopeDetails []string
	if len(capNames) > 0 {
		scopeDetails = append(scopeDetails, "capabilities cover "+strings.Join(capNames, ", "))
	}
	if len(projectNames) > 0 {
		scopeDetails = append(scopeDetails, "managed projects include "+strings.Join(projectNames, ", "))
	}
	if len(scopeDetails) > 0 {
		joined := strings.Join(scopeDetails, "; ")
		parts = append(parts, strings.ToUpper(joined[:1])+joined[1:]+".")
	} else if len(parts) == 1 {
		parts = append(parts, "I can help review current status, diagnose risks or blockers, and propose concrete next steps and improvements.")
	}
	return truncateRunes(strings.Join(parts, " "), 420)
}

func summarizeBotText(raw string, maxRunes int) string {
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	var cleaned []string
	for _, line := range lines {
		t := strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(line), "-*• "))
		if t != "" {
			cleaned = append(cleaned, t)
		}
	}
	joined := strings.Join(cleaned, " ")
	if joined == "" {
		return ""
	}
	runes := []rune(joined)
	if len(runes) <= maxRunes {
		return joined
	}
	return strings.TrimSpace(string(runes[:maxRunes-1])) + "…"
}

func ensureBotSentenceEnding(s string, isZh bool) string {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return ""
	}
	runes := []rune(trimmed)
	last := runes[len(runes)-1]
	if last == '。' || last == '.' || last == '!' || last == '?' || last == '！' || last == '？' || last == '…' {
		return trimmed
	}
	if isZh {
		return trimmed + "。"
	}
	return trimmed + "."
}

func truncateRunes(s string, maxRunes int) string {
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes])
}

func containsCJK(s string) bool {
	for _, r := range s {
		if r >= 0x3400 && r <= 0x9fff {
			return true
		}
	}
	return false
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
	includeArchived := q.Get("includeArchived") == "true"
	archivedOnly := q.Get("archived") == "only"
	excludeSilent := q.Get("excludeSilent") == "true" || q.Get("excludeSilent") == "1"
	omitSummary := q.Get("summary") == "true" || q.Get("summary") == "1"
	limit := 0
	if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
		if parsed, err := strconv.Atoi(rawLimit); err == nil && parsed > 0 {
			if parsed > 500 {
				parsed = 500
			}
			limit = parsed
		}
	}
	convs, err := s.cp.ListConversations(r.Context(), domain.ConversationFilter{
		BotID:                q.Get("botId"),
		ProjectID:            q.Get("projectId"),
		IncludeArchived:      includeArchived,
		ArchivedOnly:         archivedOnly,
		ExcludeSilent:        excludeSilent,
		OmitCompactedSummary: omitSummary,
		Q:                    q.Get("q"),
		Limit:                limit,
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	archivedCount := 0
	archivedCountByBot := map[string]int{}
	var silentConvIDs []string
	if s.store != nil && s.store.DB() != nil {
		var countClauses []string
		var countArgs []any
		countClauses = append(countClauses, "archived_at IS NOT NULL")
		if botID := strings.TrimSpace(q.Get("botId")); botID != "" {
			countClauses = append(countClauses, "bot_id = ?")
			countArgs = append(countArgs, botID)
		}
		if projID := strings.TrimSpace(q.Get("projectId")); projID != "" {
			countClauses = append(countClauses, "project_id = ?")
			countArgs = append(countArgs, projID)
		}
		countQuery := "SELECT COALESCE(bot_id, ''), COUNT(*) FROM conversations WHERE " + strings.Join(countClauses, " AND ") + " GROUP BY COALESCE(bot_id, '')"
		if rows, err := s.store.DB().QueryContext(r.Context(), countQuery, countArgs...); err == nil {
			for rows.Next() {
				var bid string
				var cnt int
				if scanErr := rows.Scan(&bid, &cnt); scanErr == nil {
					archivedCount += cnt
					if bid != "" {
						archivedCountByBot[bid] = cnt
					}
				}
			}
			_ = rows.Close()
		}
		if excludeSilent {
			silentConvIDs = []string{}
			if sRows, sErr := s.store.DB().QueryContext(
				r.Context(),
				`SELECT id, root_task_id FROM schedule_occurrences WHERE silent = 1 AND status != 'failed'`,
			); sErr == nil {
				seenSilent := map[string]struct{}{}
				for sRows.Next() {
					var occID, rootTaskID sql.NullString
					if sRows.Scan(&occID, &rootTaskID) == nil {
						if occID.Valid && strings.TrimSpace(occID.String) != "" {
							cid := "conv_sched_occ_" + strings.TrimSpace(occID.String)
							if _, dup := seenSilent[cid]; !dup {
								seenSilent[cid] = struct{}{}
								silentConvIDs = append(silentConvIDs, cid)
							}
						}
						if rootTaskID.Valid && strings.TrimSpace(rootTaskID.String) != "" {
							cid := "conv_sched_" + strings.TrimSpace(rootTaskID.String)
							if _, dup := seenSilent[cid]; !dup {
								seenSilent[cid] = struct{}{}
								silentConvIDs = append(silentConvIDs, cid)
							}
						}
					}
				}
				_ = sRows.Close()
			}
		}
	} else {
		archivedList, _ := s.cp.ListConversations(r.Context(), domain.ConversationFilter{
			BotID:        q.Get("botId"),
			ProjectID:    q.Get("projectId"),
			ArchivedOnly: true,
		})
		archivedCount = len(archivedList)
		for _, c := range archivedList {
			if c.BotID != nil && *c.BotID != "" {
				archivedCountByBot[*c.BotID]++
			}
		}
	}
	resp := map[string]any{
		"conversations":      nonNilSlice(convs),
		"archivedCount":      archivedCount,
		"archivedCountByBot": archivedCountByBot,
	}
	if excludeSilent && silentConvIDs != nil {
		resp["silentConversationIds"] = silentConvIDs
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleGetConversation(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	convID := strings.TrimSpace(r.PathValue("conversationId"))
	if convID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':conversationId'"))
		return
	}
	conv, err := s.cp.GetConversation(r.Context(), convID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"conversation": conv})
}

func (s *Server) handleArchiveConversation(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	convID := strings.TrimSpace(r.PathValue("conversationId"))
	if convID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':conversationId'"))
		return
	}
	conv, err := s.cp.ArchiveConversation(r.Context(), convID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"conversation": conv})
}

func (s *Server) handleUnarchiveConversation(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	convID := strings.TrimSpace(r.PathValue("conversationId"))
	if convID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':conversationId'"))
		return
	}
	conv, err := s.cp.UnarchiveConversation(r.Context(), convID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"conversation": conv})
}

func (s *Server) handleBulkArchiveConversations(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var input domain.BulkArchiveConversationsInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	res, err := s.cp.BulkArchiveConversations(r.Context(), input)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	res.ArchivedIDs = nonNilSlice(res.ArchivedIDs)
	res.Conversations = nonNilSlice(res.Conversations)
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleGetConversationMaintenance(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	status, err := s.cp.GetConversationMaintenanceStatus(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleRunConversationMaintenance(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	report, err := s.cp.RunConversationMaintenance(r.Context(), domain.RunConversationMaintenanceInput{
		Trigger: "manual",
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	status, err := s.cp.GetConversationMaintenanceStatus(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"report": report,
		"status": status,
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

func (s *Server) handleResolveTaskProposal(w http.ResponseWriter, r *http.Request) {
	if s.proxyToUpstreamWithAuth(w, r) {
		return
	}
	if !s.requireControlPlane(w) {
		return
	}
	taskID := strings.TrimSpace(r.PathValue("taskId"))
	if taskID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':taskId'"))
		return
	}
	var body domain.ResolveTaskProposalInput
	if !decodeJSONObject(w, r, &body) {
		return
	}
	decision := strings.TrimSpace(body.Decision)
	switch decision {
	case "accept":
		writeErrorJSON(w, http.StatusServiceUnavailable, "UPSTREAM_UNAVAILABLE", "accepting a proposal requires the upstream runtime")
		return
	case "acknowledge", "dismiss", "reopen":
	default:
		writeDomainError(w, domain.NewValidationError("Invalid proposal decision %q. Expected accept, acknowledge, dismiss, or reopen.", body.Decision))
		return
	}
	body.Decision = decision
	res, err := s.cp.ResolveTaskProposal(r.Context(), taskID, body)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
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
