package gateway

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

func sharesChatMemory(cfg config.Config, upstreamMode string) bool {
	return upstreamMode == "managed" && cfg.DBPath == filepath.Join(cfg.EffectiveDataDir(), config.DefaultStateDirName, config.DefaultDBFileName)
}

func (s *Server) registerV02Routes(mux *http.ServeMux) {
	memoryRoute := func(pattern string, local http.HandlerFunc) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if s.upstream != nil && sharesChatMemory(s.cfg, s.upstream.Status().Mode) && s.proxyToUpstreamWithAuth(w, r) {
				return
			}
			local(w, r)
		})
	}
	// History cleanup must never target an external upstream with a separate database.
	historyUnavailable := func(w http.ResponseWriter, _ *http.Request) {
		writeErrorJSON(w, http.StatusNotFound, "NOT_FOUND", "shared memory history unavailable")
	}
	memoryRoute("GET "+botvisBasePath+"/memories/history-optimization", historyUnavailable)
	memoryRoute("POST "+botvisBasePath+"/memories/history-optimization", historyUnavailable)
	memoryRoute("GET "+botvisBasePath+"/memory-proposals", s.handleFallback)
	memoryRoute("POST "+botvisBasePath+"/memory-proposals/{proposalId}/resolve", s.handleFallback)
	memoryRoute("GET "+botvisBasePath+"/memories", s.handleListMemories)
	memoryRoute("POST "+botvisBasePath+"/memories", s.handleSaveMemory)
	memoryRoute("GET "+botvisBasePath+"/bots/{botId}/memories", s.handleListBotMemories)
	memoryRoute("POST "+botvisBasePath+"/bots/{botId}/memories", s.handleCreateBotMemory)
	memoryRoute("PATCH "+botvisBasePath+"/bots/{botId}/memories/{memoryId}", s.handleUpdateBotMemory)
	memoryRoute("DELETE "+botvisBasePath+"/bots/{botId}/memories/{memoryId}", s.handleDeleteBotMemory)
	memoryRoute("GET "+botvisBasePath+"/bots/{botId}/memory-proposals", s.handleListMemoryProposals)
	memoryRoute("POST "+botvisBasePath+"/bots/{botId}/memory-proposals", s.handleCreateMemoryProposal)
	memoryRoute("POST "+botvisBasePath+"/bots/{botId}/memory-proposals/{proposalId}/resolve", s.handleResolveMemoryProposal)
	memoryRoute("POST "+botvisBasePath+"/bots/{botId}/context/preview", s.handlePreviewBotContext)
	memoryRoute("POST "+botvisBasePath+"/bots/{botId}/conflicts/resolve", s.handleResolveBotConflict)

	mux.HandleFunc("GET "+botvisBasePath+"/bots/{botId}/skills", s.handleListBotSkills)
	mux.HandleFunc("POST "+botvisBasePath+"/bots/{botId}/skills", s.handleCreateBotSkill)
	mux.HandleFunc("PATCH "+botvisBasePath+"/bots/{botId}/skills/{skillId}", s.handleUpdateBotSkill)
	mux.HandleFunc("DELETE "+botvisBasePath+"/bots/{botId}/skills/{skillId}", s.handleDeleteBotSkill)

	// Independent Encrypted Secret Vault.
	mux.HandleFunc("GET "+botvisBasePath+"/secrets", s.handleListSecrets)
	mux.HandleFunc("POST "+botvisBasePath+"/secrets", s.handleCreateSecret)
	mux.HandleFunc("PATCH "+botvisBasePath+"/secrets/{secretId}", s.handleUpdateSecret)
	mux.HandleFunc("DELETE "+botvisBasePath+"/secrets/{secretId}", s.handleDeleteSecret)
	mux.HandleFunc("GET "+botvisBasePath+"/secrets/access-logs", s.handleListAllSecretAccessLogs)
	mux.HandleFunc("GET "+botvisBasePath+"/secrets/{secretId}/access-logs", s.handleListSecretAccessLogs)
	mux.HandleFunc("POST "+botvisBasePath+"/secrets/export", s.handleExportVault)
	mux.HandleFunc("POST "+botvisBasePath+"/secrets/import/preview", s.handlePreviewImportVault)
	mux.HandleFunc("POST "+botvisBasePath+"/secrets/import", s.handleImportVault)

	// External Data Directory & Cross-Device Asset Migration.
	mux.HandleFunc("GET "+botvisBasePath+"/system/data-dir", s.handleGetExternalDataDir)
	mux.HandleFunc("POST "+botvisBasePath+"/migration/export", s.handleExportMigration)
	mux.HandleFunc("POST "+botvisBasePath+"/migration/import", s.handleImportMigration)
}

func (s *Server) requireBotParam(w http.ResponseWriter, r *http.Request) (string, bool) {
	botID := strings.TrimSpace(r.PathValue("botId"))
	if botID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':botId'"))
		return "", false
	}
	bot, err := s.cp.GetBot(r.Context(), botID)
	if err != nil {
		writeDomainError(w, err)
		return "", false
	}
	if bot == nil {
		writeDomainError(w, domain.NewNotFoundError("Bot %q not found", botID))
		return "", false
	}
	return botID, true
}

// --- Bot Memories ---

func (s *Server) handleListBotMemories(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID, ok := s.requireBotParam(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	memories, err := s.cp.ListMemories(r.Context(), domain.MemoryFilter{
		BotID:          botID,
		Scope:          q.Get("scope"),
		ProjectID:      q.Get("projectId"),
		TaskID:         q.Get("taskId"),
		ConversationID: q.Get("conversationId"),
		Status:         q.Get("status"),
		IncludeAll:     true,
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"memories": nonNilSlice(memories),
	})
}

func (s *Server) handleCreateBotMemory(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID, ok := s.requireBotParam(w, r)
	if !ok {
		return
	}
	var input domain.SaveMemoryInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	input.BotID = botID
	if strings.TrimSpace(input.Scope) == "" {
		input.Scope = "bot"
	}
	content := strings.TrimSpace(input.Content)
	if strings.TrimSpace(input.ContentRef) == "" && content == "" {
		writeDomainError(w, domain.NewValidationError("Field 'content' or 'contentRef' is required"))
		return
	}
	if strings.TrimSpace(input.SourceRef) == "" {
		input.SourceRef = "manual"
	}
	if strings.TrimSpace(input.CreatedBy) == "" {
		input.CreatedBy = "user"
	}
	s.runWithIdempotency(w, r, "bot.memory.create", func(ctx context.Context) (idempotentResult, error) {
		mem, err := s.cp.SaveMemory(ctx, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         map[string]any{"memory": mem},
			ResourceType: "bot_memory",
			ResourceID:   mem.ID,
		}, nil
	})
}

func (s *Server) handleUpdateBotMemory(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	memoryID := strings.TrimSpace(r.PathValue("memoryId"))
	if botID == "" || memoryID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameters ':botId' or ':memoryId'"))
		return
	}
	var input domain.UpdateMemoryInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	s.runWithIdempotency(w, r, "bot.memory.update", func(ctx context.Context) (idempotentResult, error) {
		mem, err := s.cp.UpdateMemory(ctx, botID, memoryID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"memory": mem},
			ResourceType: "bot_memory",
			ResourceID:   memoryID,
		}, nil
	})
}

func (s *Server) handleDeleteBotMemory(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	memoryID := strings.TrimSpace(r.PathValue("memoryId"))
	if botID == "" || memoryID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameters ':botId' or ':memoryId'"))
		return
	}
	s.runWithIdempotency(w, r, "bot.memory.delete", func(ctx context.Context) (idempotentResult, error) {
		if err := s.cp.DeleteMemory(ctx, botID, memoryID); err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"ok": true, "deletedId": memoryID},
			ResourceType: "bot_memory",
			ResourceID:   memoryID,
		}, nil
	})
}

// --- Memory Proposals ---

func (s *Server) handleListMemoryProposals(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID, ok := s.requireBotParam(w, r)
	if !ok {
		return
	}
	proposals, err := s.cp.ListMemoryProposals(r.Context(), botID, r.URL.Query().Get("status"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"proposals": nonNilSlice(proposals),
	})
}

func (s *Server) handleCreateMemoryProposal(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID, ok := s.requireBotParam(w, r)
	if !ok {
		return
	}
	var input domain.CreateMemoryProposalInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.Action) == "" || strings.TrimSpace(input.TargetScope) == "" {
		writeDomainError(w, domain.NewValidationError("Fields 'action', 'targetScope', and 'proposedContent' are required"))
		return
	}
	s.runWithIdempotency(w, r, "bot.memory_proposal.create", func(ctx context.Context) (idempotentResult, error) {
		proposal, err := s.cp.CreateMemoryProposal(ctx, botID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         map[string]any{"proposal": proposal},
			ResourceType: "memory_proposal",
			ResourceID:   proposal.ID,
		}, nil
	})
}

func (s *Server) handleResolveMemoryProposal(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	proposalID := strings.TrimSpace(r.PathValue("proposalId"))
	if botID == "" || proposalID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameters ':botId' or ':proposalId'"))
		return
	}
	var input domain.ResolveMemoryProposalInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if input.Decision != "accept" && input.Decision != "reject" && input.Decision != "edit" {
		writeDomainError(w, domain.NewValidationError("Field 'decision' must be 'accept', 'reject', or 'edit'"))
		return
	}
	s.runWithIdempotency(w, r, "bot.memory_proposal.resolve", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.ResolveMemoryProposal(ctx, botID, proposalID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         res,
			ResourceType: "memory_proposal",
			ResourceID:   proposalID,
		}, nil
	})
}

// --- Bot Skills ---

func (s *Server) handleListBotSkills(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID, ok := s.requireBotParam(w, r)
	if !ok {
		return
	}
	skills, err := s.cp.ListSkills(r.Context(), botID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"skills": nonNilSlice(skills),
	})
}

func (s *Server) handleCreateBotSkill(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID, ok := s.requireBotParam(w, r)
	if !ok {
		return
	}
	var input domain.CreateSkillInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.Name) == "" {
		writeDomainError(w, domain.NewValidationError("Fields 'name' and 'content' are required"))
		return
	}
	s.runWithIdempotency(w, r, "bot.skill.create", func(ctx context.Context) (idempotentResult, error) {
		skill, err := s.cp.CreateSkill(ctx, botID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         map[string]any{"skill": skill},
			ResourceType: "bot_skill",
			ResourceID:   skill.ID,
		}, nil
	})
}

func (s *Server) handleUpdateBotSkill(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	skillID := strings.TrimSpace(r.PathValue("skillId"))
	if botID == "" || skillID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameters ':botId' or ':skillId'"))
		return
	}
	var input domain.UpdateSkillInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	s.runWithIdempotency(w, r, "bot.skill.update", func(ctx context.Context) (idempotentResult, error) {
		skill, err := s.cp.UpdateSkill(ctx, botID, skillID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"skill": skill},
			ResourceType: "bot_skill",
			ResourceID:   skillID,
		}, nil
	})
}

func (s *Server) handleDeleteBotSkill(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	skillID := strings.TrimSpace(r.PathValue("skillId"))
	if botID == "" || skillID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameters ':botId' or ':skillId'"))
		return
	}
	s.runWithIdempotency(w, r, "bot.skill.delete", func(ctx context.Context) (idempotentResult, error) {
		if err := s.cp.DeleteSkill(ctx, botID, skillID); err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"ok": true, "deletedId": skillID},
			ResourceType: "bot_skill",
			ResourceID:   skillID,
		}, nil
	})
}

// --- Context Assembly & Conflict Resolution ---

func (s *Server) handlePreviewBotContext(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID, ok := s.requireBotParam(w, r)
	if !ok {
		return
	}
	var input domain.AssembleContextInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	input.BotID = botID
	assembled, err := s.cp.AssembleBotContext(r.Context(), botID, input)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	assembled.PrecedenceOrder = nonNilSlice(assembled.PrecedenceOrder)
	assembled.BotMemories = nonNilSlice(assembled.BotMemories)
	assembled.ProjectMemories = nonNilSlice(assembled.ProjectMemories)
	assembled.ConversationMemories = nonNilSlice(assembled.ConversationMemories)
	assembled.TaskMemories = nonNilSlice(assembled.TaskMemories)
	assembled.Skills = nonNilSlice(assembled.Skills)
	assembled.AutoOverrideNotes = nonNilSlice(assembled.AutoOverrideNotes)
	assembled.Conflicts = nonNilSlice(assembled.Conflicts)
	writeJSON(w, http.StatusOK, map[string]any{
		"context": assembled,
	})
}

func (s *Server) handleResolveBotConflict(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	botID, ok := s.requireBotParam(w, r)
	if !ok {
		return
	}
	var input domain.ResolveConflictInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if input.Choice != "prefer_memory_update_skill" &&
		input.Choice != "prefer_skill_update_memory" &&
		input.Choice != "keep_both_once" {
		writeDomainError(w, domain.NewValidationError("Field 'choice' must be 'prefer_memory_update_skill', 'prefer_skill_update_memory', or 'keep_both_once'"))
		return
	}
	s.runWithIdempotency(w, r, "bot.conflict.resolve", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.ResolveContextConflict(ctx, botID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         res,
			ResourceType: "context_conflict",
			ResourceID:   botID,
		}, nil
	})
}

// --- Secret Vault ---

func (s *Server) handleListSecrets(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	q := r.URL.Query()
	secrets, err := s.cp.ListSecrets(r.Context(), domain.SecretFilter{
		Scope:     q.Get("scope"),
		BotID:     q.Get("botId"),
		ProjectID: q.Get("projectId"),
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"secrets": nonNilSlice(secrets),
	})
}

func (s *Server) handleCreateSecret(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var input domain.CreateSecretInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.Key) == "" || input.Value == "" {
		writeDomainError(w, domain.NewValidationError("Fields 'key' and non-empty 'value' are required"))
		return
	}
	s.runWithIdempotency(w, r, "vault.secret.create", func(ctx context.Context) (idempotentResult, error) {
		secret, err := s.cp.CreateSecret(ctx, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         map[string]any{"secret": secret},
			ResourceType: "secret",
			ResourceID:   secret.ID,
		}, nil
	})
}

func (s *Server) handleUpdateSecret(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	secretID := strings.TrimSpace(r.PathValue("secretId"))
	if secretID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':secretId'"))
		return
	}
	var input domain.UpdateSecretInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	s.runWithIdempotency(w, r, "vault.secret.update", func(ctx context.Context) (idempotentResult, error) {
		secret, err := s.cp.UpdateSecret(ctx, secretID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"secret": secret},
			ResourceType: "secret",
			ResourceID:   secretID,
		}, nil
	})
}

func (s *Server) handleDeleteSecret(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	secretID := strings.TrimSpace(r.PathValue("secretId"))
	if secretID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':secretId'"))
		return
	}
	s.runWithIdempotency(w, r, "vault.secret.delete", func(ctx context.Context) (idempotentResult, error) {
		if err := s.cp.DeleteSecret(ctx, secretID); err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"ok": true, "deletedId": secretID},
			ResourceType: "secret",
			ResourceID:   secretID,
		}, nil
	})
}

func (s *Server) handleListAllSecretAccessLogs(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	limit := parsePositiveIntOrDefault(r.URL.Query().Get("limit"), 100)
	logs, err := s.cp.ListSecretAccessLogs(r.Context(), "", limit)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"logs": nonNilSlice(logs),
	})
}

func (s *Server) handleListSecretAccessLogs(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	secretID := strings.TrimSpace(r.PathValue("secretId"))
	if secretID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':secretId'"))
		return
	}
	limit := parsePositiveIntOrDefault(r.URL.Query().Get("limit"), 100)
	logs, err := s.cp.ListSecretAccessLogs(r.Context(), secretID, limit)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"logs": nonNilSlice(logs),
	})
}

func (s *Server) handleExportVault(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var body struct {
		Passphrase string `json:"passphrase"`
	}
	if !decodeJSONObject(w, r, &body) {
		return
	}
	if len(body.Passphrase) < 4 {
		writeDomainError(w, domain.NewValidationError("Field 'passphrase' (minimum 4 characters) is required"))
		return
	}
	s.runWithIdempotency(w, r, "vault.export", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.ExportVault(ctx, body.Passphrase)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         res,
			ResourceType: "vault_export",
		}, nil
	})
}

func (s *Server) handlePreviewImportVault(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var input domain.ImportVaultInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if input.Format != "botvis_vault" && input.Format != "dotenv" {
		writeDomainError(w, domain.NewValidationError("Fields 'format' ('botvis_vault' | 'dotenv') and 'payload' are required"))
		return
	}
	preview, err := s.cp.PreviewImportVault(r.Context(), input)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	preview.Items = nonNilSlice(preview.Items)
	preview.Warnings = nonNilSlice(preview.Warnings)
	writeJSON(w, http.StatusOK, map[string]any{
		"preview": preview,
	})
}

func (s *Server) handleImportVault(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var input domain.ImportVaultInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if input.Format != "botvis_vault" && input.Format != "dotenv" {
		writeDomainError(w, domain.NewValidationError("Fields 'format' ('botvis_vault' | 'dotenv') and 'payload' are required"))
		return
	}
	if input.Strategy != "overwrite" && input.Strategy != "rename" {
		input.Strategy = "skip"
	}
	s.runWithIdempotency(w, r, "vault.import", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.ImportVault(ctx, input)
		if err != nil {
			return idempotentResult{}, err
		}
		res.Items = nonNilSlice(res.Items)
		res.Warnings = nonNilSlice(res.Warnings)
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"result": res},
			ResourceType: "vault_import",
		}, nil
	})
}

// --- External Data Directory & Asset Migration ---

func (s *Server) handleGetExternalDataDir(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	status, err := s.cp.GetExternalDataDirStatus(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"dataDir": status,
	})
}

func (s *Server) handleExportMigration(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	s.runWithIdempotency(w, r, "migration.export", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.ExportMigrationBundle(ctx)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         res,
			ResourceType: "migration_export",
		}, nil
	})
}

func (s *Server) handleImportMigration(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var rawMap map[string]json.RawMessage
	if !decodeJSONObject(w, r, &rawMap) {
		return
	}
	rawBytes, _ := json.Marshal(rawMap)
	var wrapper struct {
		Bundle        *domain.MigrationAssetBundle `json:"bundle"`
		ValidatePaths bool                         `json:"validatePaths"`
		Format        string                       `json:"format"`
	}
	_ = json.Unmarshal(rawBytes, &wrapper)

	var bundle domain.MigrationAssetBundle
	switch {
	case wrapper.Bundle != nil:
		bundle = *wrapper.Bundle
	case wrapper.Format == "botvis-migration-v1":
		if err := json.Unmarshal(rawBytes, &bundle); err != nil {
			writeDomainError(w, domain.NewValidationError("invalid migration bundle: %v", err))
			return
		}
	default:
		writeDomainError(w, domain.NewValidationError("Field 'bundle' is required"))
		return
	}

	s.runWithIdempotency(w, r, "migration.import", func(ctx context.Context) (idempotentResult, error) {
		report, err := s.cp.ImportMigrationBundle(ctx, domain.ImportMigrationInput{
			Bundle:        bundle,
			ValidatePaths: wrapper.ValidatePaths,
		})
		if err != nil {
			return idempotentResult{}, err
		}
		report.MissingProjects = nonNilSlice(report.MissingProjects)
		report.MissingSecretRefs = nonNilSlice(report.MissingSecretRefs)
		report.Warnings = nonNilSlice(report.Warnings)
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"report": report},
			ResourceType: "migration_import",
		}, nil
	})
}
