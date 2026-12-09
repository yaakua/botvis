package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

func (s *Server) registerGovernanceRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET "+botvisBasePath+"/events/stream", s.handleEventsStream)
	mux.HandleFunc("GET "+botvisBasePath+"/approvals", s.handleListApprovals)
	mux.HandleFunc("POST "+botvisBasePath+"/approvals", s.handleCreateApproval)
	mux.HandleFunc("POST "+botvisBasePath+"/approvals/{approvalId}/decide", s.handleDecideApproval)
	mux.HandleFunc("GET "+botvisBasePath+"/audit", s.handleListAuditRecords)
	mux.HandleFunc("GET "+botvisBasePath+"/memories", s.handleListMemories)
	mux.HandleFunc("POST "+botvisBasePath+"/memories", s.handleSaveMemory)
	mux.HandleFunc("GET "+botvisBasePath+"/events", s.handleListEvents)
	mux.HandleFunc("GET "+botvisBasePath+"/notifications", s.handleListNotifications)
	mux.HandleFunc("POST "+botvisBasePath+"/projections/rebuild", s.handleRebuildProjections)
	mux.HandleFunc("POST "+botvisBasePath+"/backup/export", s.handleExportBackup)
	mux.HandleFunc("POST "+botvisBasePath+"/backup/restore", s.handleRestoreBackup)
	mux.HandleFunc("GET "+botvisBasePath+"/artifacts/{artifactId}", s.handleGetArtifact)
}

func (s *Server) handleEventsStream(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}

	// Ensure long-lived SSE never trips a per-connection write deadline.
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Time{})

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)

	flusher, _ := w.(http.Flusher)

	// Subscribe BEFORE listing backlog so concurrent events are never missed.
	ch, unsub := s.cp.SubscribeEvents(r.Context())
	defer unsub()

	sinceRaw := firstNonEmpty(r.URL.Query().Get("since"), r.Header.Get("Last-Event-ID"))
	var sinceSeq *int64
	if sinceRaw != "" {
		if parsed, err := strconv.ParseInt(sinceRaw, 10, 64); err == nil {
			sinceSeq = &parsed
		}
	}

	_, _ = w.Write([]byte("retry: 3000\n\n: connected\n\n"))
	if flusher != nil {
		flusher.Flush()
	}

	var lastSentSeq int64
	if sinceSeq != nil {
		lastSentSeq = *sinceSeq
		backlog, err := s.cp.ListEvents(r.Context(), domain.EventFilter{
			AfterGlobalSeq: sinceSeq,
		})
		if err == nil {
			for _, ev := range backlog {
				if writeSSEEvent(w, ev) != nil {
					return
				}
				if ev.GlobalSeq > lastSentSeq {
					lastSentSeq = ev.GlobalSeq
				}
			}
			if flusher != nil {
				flusher.Flush()
			}
		}
	}

	ticker := time.NewTicker(s.pingInterval)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-s.streamCtx.Done():
			return
		case ev, ok := <-ch:
			if !ok {
				return
			}
			if ev.GlobalSeq > 0 && lastSentSeq > 0 && ev.GlobalSeq <= lastSentSeq {
				continue
			}
			if writeSSEEvent(w, ev) != nil {
				return
			}
			if ev.GlobalSeq > lastSentSeq {
				lastSentSeq = ev.GlobalSeq
			}
			if flusher != nil {
				flusher.Flush()
			}
		case <-ticker.C:
			if _, err := w.Write([]byte(": ping\n\n")); err != nil {
				return
			}
			if flusher != nil {
				flusher.Flush()
			}
		}
	}
}

func writeSSEEvent(w http.ResponseWriter, ev domain.DomainEvent) error {
	payload, err := json.Marshal(ev)
	if err != nil {
		return err
	}
	idVal := ev.ID
	if ev.GlobalSeq > 0 {
		idVal = strconv.FormatInt(ev.GlobalSeq, 10)
	}
	_, err = fmt.Fprintf(w, "id: %s\ndata: %s\n\n", idVal, payload)
	return err
}

func (s *Server) handleListApprovals(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	q := r.URL.Query()
	approvals, err := s.cp.ListApprovals(r.Context(), domain.ApprovalFilter{
		Status: q.Get("status"),
		TaskID: q.Get("taskId"),
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"approvals": nonNilSlice(approvals),
	})
}

func (s *Server) handleCreateApproval(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var input domain.CreateApprovalInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.TaskID) == "" || strings.TrimSpace(input.Summary) == "" {
		writeDomainError(w, domain.NewValidationError("Fields 'taskId' and 'summary' are required"))
		return
	}
	if strings.TrimSpace(input.Actor) == "" {
		input.Actor = "system"
	}
	s.runWithIdempotency(w, r, "approval.create", func(ctx context.Context) (idempotentResult, error) {
		apr, err := s.cp.CreateApproval(ctx, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         map[string]any{"approval": apr},
			ResourceType: "approval",
			ResourceID:   apr.ID,
		}, nil
	})
}

func (s *Server) handleDecideApproval(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	approvalID := strings.TrimSpace(r.PathValue("approvalId"))
	if approvalID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':approvalId'"))
		return
	}
	var body struct {
		Decision     string `json:"decision"`
		Note         string `json:"note"`
		DecisionNote string `json:"decisionNote"`
		DecidedBy    string `json:"decidedBy"`
	}
	if !decodeJSONObject(w, r, &body) {
		return
	}
	if body.Decision != "approved" && body.Decision != "rejected" {
		writeDomainError(w, domain.NewValidationError(`Invalid approval decision %q. Expected "approved" or "rejected"`, body.Decision))
		return
	}
	decidedBy := strings.TrimSpace(body.DecidedBy)
	if decidedBy == "" {
		decidedBy = "local-user"
	}
	note := firstNonEmpty(body.Note, body.DecisionNote)
	s.runWithIdempotency(w, r, "approval.decide", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.DecideApproval(ctx, approvalID, domain.DecideApprovalInput{
			Decision:  body.Decision,
			Note:      note,
			DecidedBy: decidedBy,
		})
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         res,
			ResourceType: "approval",
			ResourceID:   approvalID,
		}, nil
	})
}

func (s *Server) handleListAuditRecords(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	q := r.URL.Query()
	records, err := s.cp.ListAuditRecords(r.Context(), domain.AuditFilter{
		TaskID:    q.Get("taskId"),
		Action:    q.Get("action"),
		Actor:     q.Get("actor"),
		ProjectID: q.Get("projectId"),
		Limit:     parsePositiveIntOrDefault(q.Get("limit"), 200),
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	safe := nonNilSlice(records)
	writeJSON(w, http.StatusOK, map[string]any{
		"records": safe,
		"audit":   safe,
	})
}

func (s *Server) handleListMemories(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	q := r.URL.Query()
	scope := q.Get("scope")
	projectID := q.Get("projectId")
	taskID := q.Get("taskId")
	convID := q.Get("conversationId")
	memories, err := s.cp.ListMemories(r.Context(), domain.MemoryFilter{
		BotID:          q.Get("botId"),
		Scope:          scope,
		ProjectID:      projectID,
		TaskID:         taskID,
		ConversationID: convID,
		IncludeAll:     scope == "" && projectID == "" && taskID == "" && convID == "",
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"memories": nonNilSlice(memories),
	})
}

func (s *Server) handleSaveMemory(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var input domain.SaveMemoryInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.BotID) == "" ||
		strings.TrimSpace(input.Scope) == "" ||
		strings.TrimSpace(input.ContentRef) == "" {
		writeDomainError(w, domain.NewValidationError("Fields 'botId', 'scope', and 'contentRef' are required"))
		return
	}
	if strings.TrimSpace(input.SourceRef) == "" {
		input.SourceRef = "manual"
	}
	if strings.TrimSpace(input.CreatedBy) == "" {
		input.CreatedBy = "local-user"
	}
	s.runWithIdempotency(w, r, "memory.save", func(ctx context.Context) (idempotentResult, error) {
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

func (s *Server) handleListEvents(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	q := r.URL.Query()
	sinceRaw := firstNonEmpty(q.Get("since"), q.Get("afterGlobalSeq"))
	var afterSeq *int64
	if sinceRaw != "" {
		if n, err := strconv.ParseInt(sinceRaw, 10, 64); err == nil {
			afterSeq = &n
		}
	}
	events, err := s.cp.ListEvents(r.Context(), domain.EventFilter{
		AggregateType:  q.Get("aggregateType"),
		AggregateID:    q.Get("aggregateId"),
		AfterGlobalSeq: afterSeq,
		Limit:          parseNonNegativeIntOrDefault(q.Get("limit"), 0),
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"events": nonNilSlice(events),
	})
}

func (s *Server) handleListNotifications(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	items, err := s.cp.ListNotifications(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"notifications": nonNilSlice(items),
	})
}

func (s *Server) handleRebuildProjections(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	s.runWithIdempotency(w, r, "projections.rebuild", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.RebuildProjections(ctx)
		if err != nil {
			return idempotentResult{}, err
		}
		msg := res.Message
		if msg == "" {
			msg = fmt.Sprintf("Rebuilt projections from %d events", res.ReplayedEvents)
		}
		return idempotentResult{
			Status: http.StatusOK,
			Body: map[string]any{
				"ok":             res.OK,
				"replayedEvents": res.ReplayedEvents,
				"message":        msg,
				"counts": map[string]int{
					"tasks":     res.Tasks,
					"projects":  res.Projects,
					"runs":      res.Runs,
					"handoffs":  res.Handoffs,
					"approvals": res.Approvals,
				},
			},
		}, nil
	})
}

func (s *Server) handleExportBackup(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	s.runWithIdempotency(w, r, "backup.export", func(ctx context.Context) (idempotentResult, error) {
		bundle, err := s.cp.ExportBackup(ctx)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         bundle,
			ResourceType: "backup",
		}, nil
	})
}

func (s *Server) handleRestoreBackup(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var wrapper struct {
		Bundle        *domain.BackupBundle `json:"bundle"`
		ValidatePaths bool                 `json:"validatePaths"`
		Format        string               `json:"format"`
		// Allow top-level BackupBundle fields when format == "botvis-backup-v1".
		SchemaVersion int    `json:"schemaVersion"`
		ExportedAt    string `json:"exportedAt"`
	}
	var rawMap map[string]json.RawMessage
	if !decodeJSONObject(w, r, &rawMap) {
		return
	}
	rawBytes, _ := json.Marshal(rawMap)
	_ = json.Unmarshal(rawBytes, &wrapper)

	var bundle domain.BackupBundle
	switch {
	case wrapper.Bundle != nil:
		bundle = *wrapper.Bundle
	case wrapper.Format == "botvis-backup-v1":
		if err := json.Unmarshal(rawBytes, &bundle); err != nil {
			writeDomainError(w, domain.NewValidationError("invalid backup bundle: %v", err))
			return
		}
	default:
		writeDomainError(w, domain.NewValidationError("Field 'bundle' is required"))
		return
	}

	s.runWithIdempotency(w, r, "backup.restore", func(ctx context.Context) (idempotentResult, error) {
		report, err := s.cp.RestoreBackup(ctx, bundle, domain.RestoreBackupOptions{
			ValidatePaths: wrapper.ValidatePaths,
		})
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"report": report},
			ResourceType: "backup",
		}, nil
	})
}

func (s *Server) handleGetArtifact(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	artifactID := strings.TrimSpace(r.PathValue("artifactId"))
	if artifactID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':artifactId'"))
		return
	}
	art, err := s.cp.GetArtifact(r.Context(), artifactID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	mimeType := strings.TrimSpace(art.Record.MimeType)
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	w.Header().Set("Content-Type", mimeType)
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if strings.Contains(strings.ToLower(mimeType), "svg") || strings.Contains(strings.ToLower(mimeType), "html") {
		w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(art.Content)
}
