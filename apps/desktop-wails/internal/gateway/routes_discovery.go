package gateway

import (
	"context"
	"net/http"
	"strings"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

func (s *Server) registerDiscoveryRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET "+botvisBasePath+"/project-root-groups", s.handleListRootGroups)
	mux.HandleFunc("POST "+botvisBasePath+"/project-root-groups", s.handleCreateRootGroup)
	mux.HandleFunc("DELETE "+botvisBasePath+"/project-root-groups/{id}", s.handleDeleteRootGroup)
	mux.HandleFunc("POST "+botvisBasePath+"/project-root-groups/{id}/scan", s.handleScanRootGroup)
	mux.HandleFunc("DELETE "+botvisBasePath+"/project-root-groups/{id}/scan", s.handleCancelScan)
	mux.HandleFunc("GET "+botvisBasePath+"/project-root-groups/{id}/candidates", s.handleListCandidates)
	mux.HandleFunc("POST "+botvisBasePath+"/project-candidates/{id}/confirm", s.handleConfirmCandidate)
	mux.HandleFunc("POST "+botvisBasePath+"/project-candidates/{id}/ignore", s.handleIgnoreCandidate)
	mux.HandleFunc("GET "+botvisBasePath+"/projects/search", s.handleSearchProjects)
	mux.HandleFunc("GET "+botvisBasePath+"/projects/{projectId}", s.handleGetProject)
	mux.HandleFunc("PATCH "+botvisBasePath+"/projects/{projectId}", s.handleUpdateProject)
	mux.HandleFunc("GET "+botvisBasePath+"/projects/{projectId}/sessions", s.handleGetProjectSessions)
	mux.HandleFunc("GET "+botvisBasePath+"/projects/{projectId}/health", s.handleListProjectHealth)
	mux.HandleFunc("POST "+botvisBasePath+"/projects/{projectId}/health", s.handleCheckProjectHealth)
}

func (s *Server) handleListRootGroups(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	groups, err := s.cp.ListRootGroups(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"rootGroups": nonNilSlice(groups),
	})
}

func (s *Server) handleCreateRootGroup(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	var input domain.CreateRootGroupInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.Path) == "" {
		writeDomainError(w, domain.NewValidationError("Field 'path' is required"))
		return
	}
	s.runWithIdempotency(w, r, "root_group.create", func(ctx context.Context) (idempotentResult, error) {
		group, err := s.cp.CreateRootGroup(ctx, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusCreated,
			Body:         group,
			ResourceType: "root_group",
			ResourceID:   group.ID,
		}, nil
	})
}

func (s *Server) handleDeleteRootGroup(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':id'"))
		return
	}
	s.runWithIdempotency(w, r, "root_group.delete", func(ctx context.Context) (idempotentResult, error) {
		if err := s.cp.DeleteRootGroup(ctx, id); err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"ok": true},
			ResourceType: "root_group",
			ResourceID:   id,
		}, nil
	})
}

func (s *Server) handleScanRootGroup(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':id'"))
		return
	}
	s.runWithIdempotency(w, r, "root_group.scan", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.ScanRootGroup(ctx, id)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         res,
			ResourceType: "root_group",
			ResourceID:   id,
		}, nil
	})
}

func (s *Server) handleCancelScan(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':id'"))
		return
	}
	s.runWithIdempotency(w, r, "root_group.scan_cancel", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.CancelScan(ctx, id)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         res,
			ResourceType: "root_group",
			ResourceID:   id,
		}, nil
	})
}

func (s *Server) handleListCandidates(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':id'"))
		return
	}
	reviewState := strings.TrimSpace(r.URL.Query().Get("reviewState"))
	candidates, err := s.cp.ListCandidates(r.Context(), id, reviewState)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"candidates": nonNilSlice(candidates),
	})
}

func (s *Server) handleConfirmCandidate(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':id'"))
		return
	}
	var input domain.ConfirmCandidateInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.Decision) == "" {
		input.Decision = "confirmed_project"
	}
	s.runWithIdempotency(w, r, "candidate.confirm", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.ConfirmCandidate(ctx, id, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         res,
			ResourceType: "project_candidate",
			ResourceID:   id,
		}, nil
	})
}

func (s *Server) handleIgnoreCandidate(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':id'"))
		return
	}
	s.runWithIdempotency(w, r, "candidate.ignore", func(ctx context.Context) (idempotentResult, error) {
		cand, err := s.cp.IgnoreCandidate(ctx, id)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"candidate": cand},
			ResourceType: "project_candidate",
			ResourceID:   id,
		}, nil
	})
}

func (s *Server) handleSearchProjects(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	q := r.URL.Query()
	filter := domain.ProjectSearchFilter{
		Q:           q.Get("q"),
		Tag:         q.Get("tag"),
		Kind:        q.Get("kind"),
		Status:      q.Get("status"),
		RootGroupID: q.Get("rootGroupId"),
	}
	projects, err := s.cp.SearchProjects(r.Context(), filter)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"projects": nonNilSlice(projects),
	})
}

func (s *Server) handleGetProject(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	projectID := strings.TrimSpace(r.PathValue("projectId"))
	if projectID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':projectId'"))
		return
	}
	detail, err := s.cp.GetProjectDetail(r.Context(), projectID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	detail.HealthObservations = nonNilSlice(detail.HealthObservations)
	detail.Tasks = nonNilSlice(detail.Tasks)
	detail.Sessions = nonNilSlice(detail.Sessions)
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handleUpdateProject(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	projectID := strings.TrimSpace(r.PathValue("projectId"))
	if projectID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':projectId'"))
		return
	}
	var input domain.UpdateProjectInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	s.runWithIdempotency(w, r, "project.update", func(ctx context.Context) (idempotentResult, error) {
		proj, err := s.cp.UpdateProject(ctx, projectID, input)
		if err != nil {
			return idempotentResult{}, err
		}
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         map[string]any{"project": proj},
			ResourceType: "project",
			ResourceID:   projectID,
		}, nil
	})
}

func (s *Server) handleGetProjectSessions(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	projectID := strings.TrimSpace(r.PathValue("projectId"))
	if projectID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':projectId'"))
		return
	}
	q := r.URL.Query()
	res, err := s.cp.GetProjectSessions(r.Context(), projectID, domain.ProjectSessionsFilter{
		Q:     q.Get("q"),
		BotID: q.Get("botId"),
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	res.Sessions = nonNilSlice(res.Sessions)
	res.Conversations = nonNilSlice(res.Conversations)
	res.Tasks = nonNilSlice(res.Tasks)
	res.Runs = nonNilSlice(res.Runs)
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleListProjectHealth(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	projectID := strings.TrimSpace(r.PathValue("projectId"))
	if projectID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':projectId'"))
		return
	}
	obs, err := s.cp.ListProjectHealth(r.Context(), projectID, 100)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	safeObs := nonNilSlice(obs)
	writeJSON(w, http.StatusOK, map[string]any{
		"observations":       safeObs,
		"healthObservations": safeObs,
	})
}

func (s *Server) handleCheckProjectHealth(w http.ResponseWriter, r *http.Request) {
	if !s.requireControlPlane(w) {
		return
	}
	projectID := strings.TrimSpace(r.PathValue("projectId"))
	if projectID == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':projectId'"))
		return
	}
	s.runWithIdempotency(w, r, "project.health_check", func(ctx context.Context) (idempotentResult, error) {
		res, err := s.cp.CheckProjectHealth(ctx, projectID)
		if err != nil {
			return idempotentResult{}, err
		}
		res.Observations = nonNilSlice(res.Observations)
		return idempotentResult{
			Status:       http.StatusOK,
			Body:         res,
			ResourceType: "project",
			ResourceID:   projectID,
		}, nil
	})
}
