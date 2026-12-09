package discovery

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

var _ domain.DiscoveryService = (*Service)(nil)

var unsafeHostCharsRe = regexp.MustCompile(`[^a-z0-9._-]+`)

type activeScan struct {
	gen    uint64
	cancel context.CancelFunc
}

// Service implements domain.DiscoveryService backed by store.Store.
type Service struct {
	st          *store.Store
	hostID      string
	mu          sync.Mutex
	nextGen     uint64
	activeScans map[string]*activeScan
	checkpoints map[string]domain.ScanCheckpoint
	onVisitDir  func(string)
}

// NewService constructs a DiscoveryService using st and hostID (defaulting via DefaultHostID if empty).
func NewService(st *store.Store, hostID string) *Service {
	resolvedHost := strings.TrimSpace(hostID)
	if resolvedHost == "" {
		resolvedHost = DefaultHostID()
	}
	return &Service{
		st:          st,
		hostID:      resolvedHost,
		activeScans: make(map[string]*activeScan),
		checkpoints: make(map[string]domain.ScanCheckpoint),
	}
}

// DefaultHostID derives a stable host identifier matching packages/botvis-discovery/src/discovery.ts.
func DefaultHostID() string {
	if configured := strings.TrimSpace(os.Getenv("BOTVIS_HOST_ID")); configured != "" {
		return configured
	}
	host, err := os.Hostname()
	if err != nil {
		return "local-local"
	}
	safe := strings.Trim(unsafeHostCharsRe.ReplaceAllString(strings.ToLower(host), "-"), "-")
	if safe == "" {
		safe = "local"
	}
	return "local-" + safe
}

// ListRootGroups returns all configured project root groups ordered by name.
func (s *Service) ListRootGroups(ctx context.Context) ([]domain.ProjectRootGroup, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, name, host_id, path, max_depth, include_patterns, exclude_patterns, scan_mode, status, last_scan_at, created_at, updated_at
		 FROM project_root_groups
		 ORDER BY name ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list root groups: %w", err)
	}
	defer rows.Close()

	out := []domain.ProjectRootGroup{}
	for rows.Next() {
		g, err := scanRootGroupRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// CreateRootGroup registers a new filesystem root group and emits project_root_group.created.
func (s *Service) CreateRootGroup(ctx context.Context, input domain.CreateRootGroupInput) (domain.ProjectRootGroup, error) {
	rawPath := strings.TrimSpace(input.Path)
	if rawPath == "" {
		return domain.ProjectRootGroup{}, domain.NewValidationError("root group path is required")
	}
	absPath, err := filepath.Abs(rawPath)
	if err != nil {
		return domain.ProjectRootGroup{}, domain.NewValidationError("invalid root group path %q: %v", input.Path, err)
	}
	cleanPath := filepath.Clean(absPath)

	name := strings.TrimSpace(input.Name)
	if name == "" {
		name = filepath.Base(cleanPath)
	}

	maxDepth := input.MaxDepth
	if maxDepth <= 0 {
		maxDepth = MaxScanDepth
	}
	if maxDepth > MaxScanDepth {
		maxDepth = MaxScanDepth
	}

	includePatterns := []string{}
	if len(input.IncludePatterns) > 0 {
		includePatterns = append(includePatterns, input.IncludePatterns...)
	}

	excludePatterns := make([]string, 0, len(DefaultExcludedDirectories))
	if len(input.ExcludePatterns) > 0 {
		excludePatterns = append(excludePatterns, input.ExcludePatterns...)
	} else {
		excludePatterns = append(excludePatterns, DefaultExcludedDirectories...)
	}

	now := nowISO()
	group := domain.ProjectRootGroup{
		ID:              "root_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:20],
		Name:            name,
		HostID:          s.hostID,
		Path:            cleanPath,
		MaxDepth:        maxDepth,
		IncludePatterns: includePatterns,
		ExcludePatterns: excludePatterns,
		ScanMode:        "manual_review_then_incremental",
		Status:          "idle",
		LastScanAt:      nil,
		CreatedAt:       now,
		UpdatedAt:       now,
	}

	var ev domain.DomainEvent
	if err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		var existingID string
		err := tx.QueryRowContext(
			ctx,
			`SELECT id FROM project_root_groups WHERE host_id = ? AND path = ?`,
			group.HostID,
			group.Path,
		).Scan(&existingID)
		if err == nil && existingID != "" {
			return domain.NewConflictError("root group for path %q already exists (%s)", group.Path, existingID)
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("check duplicate root group: %w", err)
		}

		if _, err := tx.ExecContext(
			ctx,
			`INSERT INTO project_root_groups
			 (id, name, host_id, path, max_depth, include_patterns, exclude_patterns, scan_mode, status, last_scan_at, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
			group.ID,
			group.Name,
			group.HostID,
			group.Path,
			group.MaxDepth,
			mustMarshalStringSlice(group.IncludePatterns),
			mustMarshalStringSlice(group.ExcludePatterns),
			group.ScanMode,
			group.Status,
			group.CreatedAt,
			group.UpdatedAt,
		); err != nil {
			return fmt.Errorf("insert root group: %w", err)
		}

		var evErr error
		ev, evErr = s.st.Events().AppendTx(
			ctx,
			tx,
			"project_root_group",
			group.ID,
			"project_root_group.created",
			map[string]any{"rootGroup": group},
		)
		return evErr
	}); err != nil {
		return domain.ProjectRootGroup{}, err
	}

	s.st.Events().Publish(ev)
	return group, nil
}

// DeleteRootGroup cancels any active scan on rootGroupID and deletes the root group and its candidates.
func (s *Service) DeleteRootGroup(ctx context.Context, rootGroupID string) error {
	group, err := s.getRootGroup(ctx, rootGroupID)
	if err != nil {
		return err
	}
	if group == nil {
		return domain.NewNotFoundError("project root group %q not found", rootGroupID)
	}

	s.mu.Lock()
	if active, ok := s.activeScans[rootGroupID]; ok {
		active.cancel()
		delete(s.activeScans, rootGroupID)
	}
	delete(s.checkpoints, rootGroupID)
	s.mu.Unlock()

	var ev domain.DomainEvent
	if err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM project_candidates WHERE root_group_id = ?`, rootGroupID); err != nil {
			return fmt.Errorf("delete root group candidates: %w", err)
		}
		res, err := tx.ExecContext(ctx, `DELETE FROM project_root_groups WHERE id = ?`, rootGroupID)
		if err != nil {
			return fmt.Errorf("delete root group: %w", err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return domain.NewNotFoundError("project root group %q not found", rootGroupID)
		}
		var evErr error
		ev, evErr = s.st.Events().AppendTx(
			ctx,
			tx,
			"project_root_group",
			rootGroupID,
			"project_root_group.deleted",
			map[string]any{"rootGroupId": rootGroupID},
		)
		return evErr
	}); err != nil {
		return err
	}

	s.st.Events().Publish(ev)
	return nil
}

// ScanRootGroup runs a bounded incremental directory scan on rootGroupID, preserving user overrides
// and emitting project_root_group.scanned.
func (s *Service) ScanRootGroup(ctx context.Context, rootGroupID string) (domain.ScanResult, error) {
	group, err := s.getRootGroup(ctx, rootGroupID)
	if err != nil {
		return domain.ScanResult{}, err
	}
	if group == nil {
		return domain.ScanResult{}, domain.NewNotFoundError("project root group %q not found", rootGroupID)
	}

	scanCtx, cancel := context.WithCancel(ctx)
	s.mu.Lock()
	if prev, ok := s.activeScans[rootGroupID]; ok {
		prev.cancel()
	}
	s.nextGen++
	gen := s.nextGen
	entry := &activeScan{gen: gen, cancel: cancel}
	s.activeScans[rootGroupID] = entry
	s.mu.Unlock()

	defer func() {
		cancel()
		s.mu.Lock()
		if cur, ok := s.activeScans[rootGroupID]; ok && cur == entry {
			delete(s.activeScans, rootGroupID)
		}
		s.mu.Unlock()
	}()

	if _, err := s.st.DB().ExecContext(
		ctx,
		`UPDATE project_root_groups SET status = 'scanning', updated_at = ? WHERE id = ?`,
		nowISO(),
		rootGroupID,
	); err != nil {
		return domain.ScanResult{}, fmt.Errorf("mark root group scanning: %w", err)
	}

	existingCands, err := s.listCandidatesByRoot(ctx, rootGroupID)
	if err != nil {
		return domain.ScanResult{}, err
	}
	existingCandByPath := make(map[string]domain.ProjectCandidate, len(existingCands))
	for _, c := range existingCands {
		existingCandByPath[filepath.Clean(c.RealPath)] = c
	}

	existingProjects, err := s.SearchProjects(ctx, domain.ProjectSearchFilter{})
	if err != nil {
		return domain.ScanResult{}, err
	}

	scanOut := scanDirectoryTree(scanCtx, *group, ScanOptions{
		ExistingProjects: existingProjects,
		Artifacts:        s.st.Artifacts(),
		OnVisitDir:       s.onVisitDir,
		OnCheckpoint: func(cp domain.ScanCheckpoint) {
			s.mu.Lock()
			s.checkpoints[rootGroupID] = cp
			s.mu.Unlock()
		},
	})

	// Preserve user review decisions across rescans.
	mergedCandidates := make([]domain.ProjectCandidate, 0, len(scanOut.Candidates))
	for _, cand := range scanOut.Candidates {
		if prev, ok := existingCandByPath[filepath.Clean(cand.RealPath)]; ok {
			switch prev.ReviewState {
			case "ignored", "confirmed_folder", "confirmed_project":
				cand.ReviewState = prev.ReviewState
			}
		}
		mergedCandidates = append(mergedCandidates, cand)
	}

	existingByStable := make(map[string]domain.ProjectInstance, len(existingProjects))
	existingByPath := make(map[string]domain.ProjectInstance, len(existingProjects))
	for _, p := range existingProjects {
		if p.StableKey != "" {
			existingByStable[p.StableKey] = p
		}
		existingByPath[filepath.Clean(p.RealPath)] = p
	}

	promotedProjects := []domain.ProjectInstance{}
	now := nowISO()

	// Use a non-cancelled context for finalizing DB state on scan cancellation.
	dbCtx := ctx
	var dbCancel context.CancelFunc
	if dbCtx.Err() != nil {
		dbCtx, dbCancel = context.WithTimeout(context.Background(), 5*time.Second)
		defer dbCancel()
	}

	hasPending := false
	for _, c := range mergedCandidates {
		if c.ReviewState == "pending" {
			hasPending = true
			break
		}
	}

	finalGroupStatus := "idle"
	if scanOut.Cancelled {
		finalGroupStatus = "idle"
	} else if scanOut.Checkpoint.Status == "error" {
		finalGroupStatus = "error"
	} else if hasPending {
		finalGroupStatus = "needs_review"
	}

	var updatedGroup domain.ProjectRootGroup
	var ev domain.DomainEvent

	if err := s.st.InTx(dbCtx, func(tx *sql.Tx) error {
		var stillExists int
		if err := tx.QueryRowContext(dbCtx, `SELECT COUNT(*) FROM project_root_groups WHERE id = ?`, rootGroupID).Scan(&stillExists); err != nil {
			return fmt.Errorf("verify root group exists: %w", err)
		}
		if stillExists == 0 {
			return domain.NewNotFoundError("project root group %q was deleted during scan", rootGroupID)
		}

		for _, cand := range mergedCandidates {
			if err := upsertCandidateTx(dbCtx, tx, cand); err != nil {
				return err
			}

			sKey := stableProjectKey(group.HostID, cand.RealPath, cand.GitCommonDir)
			existing, hasExisting := existingByStable[sKey]
			if !hasExisting {
				existing, hasExisting = existingByPath[filepath.Clean(cand.RealPath)]
			}

			if hasExisting {
				merged := MergeIncrementalProject(existing, cand, false)
				if err := upsertProjectTx(dbCtx, tx, merged); err != nil {
					return err
				}
			} else if cand.ReviewState == "confirmed_project" {
				proj := CandidateToProject(cand, *group, nil, nil, nil, nil)
				if err := upsertProjectTx(dbCtx, tx, proj); err != nil {
					return err
				}
				promotedProjects = append(promotedProjects, proj)
			}
		}

		for _, missingID := range scanOut.MissingProjectIDs {
			if _, err := tx.ExecContext(
				dbCtx,
				`UPDATE projects SET status = 'missing', updated_at = ? WHERE id = ? AND status != 'missing'`,
				now,
				missingID,
			); err != nil {
				return fmt.Errorf("mark project %q missing: %w", missingID, err)
			}
		}

		if _, err := tx.ExecContext(
			dbCtx,
			`UPDATE project_root_groups SET status = ?, last_scan_at = ?, updated_at = ? WHERE id = ?`,
			finalGroupStatus,
			now,
			now,
			rootGroupID,
		); err != nil {
			return fmt.Errorf("update root group status: %w", err)
		}

		updatedGroup = *group
		updatedGroup.Status = finalGroupStatus
		updatedGroup.LastScanAt = &now
		updatedGroup.UpdatedAt = now

		var evErr error
		ev, evErr = s.st.Events().AppendTx(
			dbCtx,
			tx,
			"project_root_group",
			rootGroupID,
			"project_root_group.scanned",
			map[string]any{
				"rootGroupId":          rootGroupID,
				"status":               scanOut.Checkpoint.Status,
				"candidateCount":       len(mergedCandidates),
				"promotedCount":        len(promotedProjects),
				"missingProjectIds":    scanOut.MissingProjectIDs,
				"processedDirectories": scanOut.ProcessedDirectories,
			},
		)
		return evErr
	}); err != nil {
		return domain.ScanResult{}, err
	}

	s.mu.Lock()
	s.checkpoints[rootGroupID] = scanOut.Checkpoint
	s.mu.Unlock()
	s.st.Events().Publish(ev)

	res := domain.ScanResult{
		RootGroup:            updatedGroup,
		Checkpoint:           scanOut.Checkpoint,
		Candidates:           mergedCandidates,
		PromotedProjects:     promotedProjects,
		MissingProjectIDs:    scanOut.MissingProjectIDs,
		ProcessedDirectories: scanOut.ProcessedDirectories,
	}
	if ctx.Err() != nil {
		return res, ctx.Err()
	}
	return res, nil
}

// CancelScan aborts any running scan on rootGroupID and updates its checkpoint status to cancelled.
func (s *Service) CancelScan(ctx context.Context, rootGroupID string) (domain.CancelScanResult, error) {
	group, err := s.getRootGroup(ctx, rootGroupID)
	if err != nil {
		return domain.CancelScanResult{}, err
	}
	if group == nil {
		return domain.CancelScanResult{}, domain.NewNotFoundError("project root group %q not found", rootGroupID)
	}

	var cpPtr *domain.ScanCheckpoint
	s.mu.Lock()
	if active, ok := s.activeScans[rootGroupID]; ok {
		active.cancel()
		delete(s.activeScans, rootGroupID)
	}
	if prev, ok := s.checkpoints[rootGroupID]; ok {
		prev.Status = "cancelled"
		prev.UpdatedAt = nowISO()
		s.checkpoints[rootGroupID] = prev
		cpCopy := prev
		cpPtr = &cpCopy
	}
	s.mu.Unlock()

	if _, err := s.st.DB().ExecContext(
		ctx,
		`UPDATE project_root_groups SET status = 'idle', updated_at = ? WHERE id = ?`,
		nowISO(),
		rootGroupID,
	); err != nil {
		return domain.CancelScanResult{}, fmt.Errorf("reset root group status on cancel: %w", err)
	}

	return domain.CancelScanResult{
		OK:         true,
		Checkpoint: cpPtr,
	}, nil
}

// ListCandidates returns discovered candidates for rootGroupID (or all if rootGroupID is empty),
// optionally filtered by reviewState.
func (s *Service) ListCandidates(ctx context.Context, rootGroupID string, reviewState string) ([]domain.ProjectCandidate, error) {
	if strings.TrimSpace(rootGroupID) != "" {
		group, err := s.getRootGroup(ctx, rootGroupID)
		if err != nil {
			return nil, err
		}
		if group == nil {
			return nil, domain.NewNotFoundError("project root group %q not found", rootGroupID)
		}
	}

	var clauses []string
	var args []any
	if strings.TrimSpace(rootGroupID) != "" {
		clauses = append(clauses, "root_group_id = ?")
		args = append(args, rootGroupID)
	}
	if strings.TrimSpace(reviewState) != "" {
		clauses = append(clauses, "review_state = ?")
		args = append(args, strings.TrimSpace(reviewState))
	}

	query := `SELECT id, root_group_id, name, real_path, workspace_root, kind, project_kind, confidence,
	                 evidence, derived_tags, review_state, fingerprint, git_common_dir, remote_url,
	                 default_branch, logo_ref, logo_candidates, discovered_at
	          FROM project_candidates`
	if len(clauses) > 0 {
		query += " WHERE " + strings.Join(clauses, " AND ")
	}
	query += " ORDER BY discovered_at DESC"

	rows, err := s.st.DB().QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list candidates: %w", err)
	}
	defer rows.Close()

	out := []domain.ProjectCandidate{}
	for rows.Next() {
		c, err := scanCandidateRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// ConfirmCandidate updates a candidate's reviewState and (when confirmed_project) promotes/merges it
// into projects while preserving user overrides, emitting project_candidate.confirmed.
func (s *Service) ConfirmCandidate(ctx context.Context, candidateID string, input domain.ConfirmCandidateInput) (domain.ConfirmCandidateResult, error) {
	if input.Decision != "confirmed_project" && input.Decision != "confirmed_folder" {
		return domain.ConfirmCandidateResult{}, domain.NewValidationError("invalid candidate decision %q", input.Decision)
	}

	cand, err := s.getCandidate(ctx, candidateID)
	if err != nil {
		return domain.ConfirmCandidateResult{}, err
	}
	if cand == nil {
		return domain.ConfirmCandidateResult{}, domain.NewNotFoundError("project candidate %q not found", candidateID)
	}

	var group *domain.ProjectRootGroup
	if input.Decision == "confirmed_project" {
		group, err = s.getRootGroup(ctx, cand.RootGroupID)
		if err != nil {
			return domain.ConfirmCandidateResult{}, err
		}
		if group == nil {
			return domain.ConfirmCandidateResult{}, domain.NewNotFoundError("project root group %q not found", cand.RootGroupID)
		}
	}

	cand.ReviewState = input.Decision
	var existingProj *domain.ProjectInstance
	if input.Decision == "confirmed_project" {
		existingProj, err = s.findProjectByPathOrKey(ctx, stableProjectKey(group.HostID, cand.RealPath, cand.GitCommonDir), cand.RealPath)
		if err != nil {
			return domain.ConfirmCandidateResult{}, err
		}
	}

	var projPtr *domain.ProjectInstance
	var ev domain.DomainEvent

	if err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(
			ctx,
			`UPDATE project_candidates SET review_state = ? WHERE id = ?`,
			cand.ReviewState,
			cand.ID,
		); err != nil {
			return fmt.Errorf("update candidate review state: %w", err)
		}

		if input.Decision == "confirmed_project" {
			var proj domain.ProjectInstance
			if existingProj != nil {
				proj = MergeIncrementalProject(*existingProj, *cand, false)
				if input.Name != nil && strings.TrimSpace(*input.Name) != "" {
					proj.Name = strings.TrimSpace(*input.Name)
				}
				if input.UserTags != nil {
					proj.UserTags = append([]string{}, input.UserTags...)
				}
				if input.Aliases != nil {
					proj.Aliases = append([]string{}, input.Aliases...)
				}
				if input.UserLogoRef != nil {
					if strings.TrimSpace(*input.UserLogoRef) == "" {
						proj.UserLogoRef = nil
					} else {
						trimmed := strings.TrimSpace(*input.UserLogoRef)
						proj.UserLogoRef = &trimmed
					}
				}
			} else {
				var cleanLogo *string
				if input.UserLogoRef != nil && strings.TrimSpace(*input.UserLogoRef) != "" {
					trimmed := strings.TrimSpace(*input.UserLogoRef)
					cleanLogo = &trimmed
				}
				proj = CandidateToProject(*cand, *group, input.Name, input.UserTags, input.Aliases, cleanLogo)
			}

			if err := upsertProjectTx(ctx, tx, proj); err != nil {
				return err
			}
			projCopy := proj
			projPtr = &projCopy
		}

		payload := map[string]any{
			"candidate": *cand,
		}
		if projPtr != nil {
			payload["project"] = *projPtr
		}
		var evErr error
		ev, evErr = s.st.Events().AppendTx(
			ctx,
			tx,
			"project_candidate",
			cand.ID,
			"project_candidate.confirmed",
			payload,
		)
		return evErr
	}); err != nil {
		return domain.ConfirmCandidateResult{}, err
	}

	s.st.Events().Publish(ev)
	return domain.ConfirmCandidateResult{
		Candidate: *cand,
		Project:   projPtr,
	}, nil
}

// IgnoreCandidate marks a project candidate as ignored so rescans do not auto-promote it.
func (s *Service) IgnoreCandidate(ctx context.Context, candidateID string) (domain.ProjectCandidate, error) {
	cand, err := s.getCandidate(ctx, candidateID)
	if err != nil {
		return domain.ProjectCandidate{}, err
	}
	if cand == nil {
		return domain.ProjectCandidate{}, domain.NewNotFoundError("project candidate %q not found", candidateID)
	}
	cand.ReviewState = "ignored"
	if _, err := s.st.DB().ExecContext(
		ctx,
		`UPDATE project_candidates SET review_state = 'ignored' WHERE id = ?`,
		cand.ID,
	); err != nil {
		return domain.ProjectCandidate{}, fmt.Errorf("ignore candidate: %w", err)
	}
	return *cand, nil
}

// SearchProjects returns registered projects matching filter criteria, ordered newest first.
func (s *Service) SearchProjects(ctx context.Context, filter domain.ProjectSearchFilter) ([]domain.ProjectInstance, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, root_group_id, host_id, stable_key, name, real_path, workspace_root, git_common_dir,
		        remote_url, default_branch, scan_fingerprint, kind, derived_tags, user_tags, aliases,
		        logo_ref, user_logo_ref, logo_artifact_id, status, health_status, health_source,
		        health_summary, health_observed_at, last_seen_at, created_at, updated_at
		 FROM projects
		 ORDER BY created_at DESC, rowid DESC, name ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list projects: %w", err)
	}
	defer rows.Close()

	all := []domain.ProjectInstance{}
	for rows.Next() {
		p, err := scanProjectRow(rows)
		if err != nil {
			return nil, err
		}
		all = append(all, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	q := strings.ToLower(strings.TrimSpace(filter.Q))
	tag := strings.ToLower(strings.TrimSpace(filter.Tag))
	kind := strings.TrimSpace(filter.Kind)
	status := strings.TrimSpace(filter.Status)
	rootGroupID := strings.TrimSpace(filter.RootGroupID)

	out := []domain.ProjectInstance{}
	for _, p := range all {
		if rootGroupID != "" && p.RootGroupID != rootGroupID {
			continue
		}
		if kind != "" && p.Kind != kind {
			continue
		}
		if status != "" && p.Status != status {
			continue
		}
		if tag != "" && !projectHasTag(p, tag) {
			continue
		}
		if q != "" && !projectMatchesQuery(p, q) {
			continue
		}
		out = append(out, p)
	}
	return out, nil
}

// GetProject returns a single ProjectInstance by ID, or (nil, nil) if not found.
func (s *Service) GetProject(ctx context.Context, projectID string) (*domain.ProjectInstance, error) {
	if strings.TrimSpace(projectID) == "" {
		return nil, nil
	}
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, root_group_id, host_id, stable_key, name, real_path, workspace_root, git_common_dir,
		        remote_url, default_branch, scan_fingerprint, kind, derived_tags, user_tags, aliases,
		        logo_ref, user_logo_ref, logo_artifact_id, status, health_status, health_source,
		        health_summary, health_observed_at, last_seen_at, created_at, updated_at
		 FROM projects WHERE id = ?`,
		projectID,
	)
	p, err := scanProjectRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get project %q: %w", projectID, err)
	}
	return &p, nil
}

// GetProjectDetail loads a project alongside its recent health observations, tasks, and sessions.
func (s *Service) GetProjectDetail(ctx context.Context, projectID string) (domain.ProjectDetail, error) {
	proj, err := s.GetProject(ctx, projectID)
	if err != nil {
		return domain.ProjectDetail{}, err
	}
	if proj == nil {
		return domain.ProjectDetail{}, domain.NewNotFoundError("project %q not found", projectID)
	}

	observations, err := s.ListProjectHealth(ctx, projectID, 50)
	if err != nil {
		return domain.ProjectDetail{}, err
	}
	sessions, tasks, err := s.buildProjectSessions(ctx, projectID, domain.ProjectSessionsFilter{})
	if err != nil {
		return domain.ProjectDetail{}, err
	}

	return domain.ProjectDetail{
		Project:            *proj,
		HealthObservations: observations,
		Tasks:              tasks,
		Sessions:           sessions,
	}, nil
}

// UpdateProject updates user-editable project metadata (name, userTags, aliases, userLogoRef)
// and optionally resets auto-detected fields from the latest candidate, emitting project.updated.
func (s *Service) UpdateProject(ctx context.Context, projectID string, input domain.UpdateProjectInput) (domain.ProjectInstance, error) {
	existing, err := s.GetProject(ctx, projectID)
	if err != nil {
		return domain.ProjectInstance{}, err
	}
	if existing == nil {
		return domain.ProjectInstance{}, domain.NewNotFoundError("project %q not found", projectID)
	}

	next := *existing
	if input.Name != nil {
		if trimmed := strings.TrimSpace(*input.Name); trimmed != "" {
			next.Name = trimmed
		}
	}
	if input.UserTags != nil {
		next.UserTags = append([]string{}, input.UserTags...)
	}
	if input.Aliases != nil {
		next.Aliases = append([]string{}, input.Aliases...)
	}
	if input.UserLogoRef != nil {
		if trimmed := strings.TrimSpace(*input.UserLogoRef); trimmed == "" {
			next.UserLogoRef = nil
		} else {
			next.UserLogoRef = &trimmed
		}
	}
	next.UpdatedAt = nowISO()

	if input.ResetAutoDetection != nil && *input.ResetAutoDetection {
		cand, err := s.findCandidateByRealPath(ctx, existing.RealPath)
		if err != nil {
			return domain.ProjectInstance{}, err
		}
		if cand != nil {
			next = MergeIncrementalProject(next, *cand, true)
		}
	}

	var ev domain.DomainEvent
	if err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		if err := upsertProjectTx(ctx, tx, next); err != nil {
			return err
		}
		var evErr error
		ev, evErr = s.st.Events().AppendTx(
			ctx,
			tx,
			"project",
			next.ID,
			"project.updated",
			map[string]any{"project": next},
		)
		return evErr
	}); err != nil {
		return domain.ProjectInstance{}, err
	}

	s.st.Events().Publish(ev)
	return next, nil
}

// GetProjectSessions returns conversations, tasks, and runs associated with projectID.
func (s *Service) GetProjectSessions(ctx context.Context, projectID string, filter domain.ProjectSessionsFilter) (domain.ProjectSessionsResult, error) {
	proj, err := s.GetProject(ctx, projectID)
	if err != nil {
		return domain.ProjectSessionsResult{}, err
	}
	if proj == nil {
		return domain.ProjectSessionsResult{}, domain.NewNotFoundError("project %q not found", projectID)
	}

	sessions, tasks, err := s.buildProjectSessions(ctx, projectID, filter)
	if err != nil {
		return domain.ProjectSessionsResult{}, err
	}

	runs, err := s.loadRunsForTasks(ctx, tasks)
	if err != nil {
		return domain.ProjectSessionsResult{}, err
	}

	return domain.ProjectSessionsResult{
		ProjectID:     projectID,
		Sessions:      sessions,
		Conversations: sessions,
		Tasks:         tasks,
		Runs:          runs,
	}, nil
}

// --- Internal SQL & Query Helpers ---

type rowScanner interface {
	Scan(dest ...any) error
}

func (s *Service) getRootGroup(ctx context.Context, rootGroupID string) (*domain.ProjectRootGroup, error) {
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, name, host_id, path, max_depth, include_patterns, exclude_patterns, scan_mode, status, last_scan_at, created_at, updated_at
		 FROM project_root_groups WHERE id = ?`,
		rootGroupID,
	)
	g, err := scanRootGroupRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get root group %q: %w", rootGroupID, err)
	}
	return &g, nil
}

func (s *Service) getCandidate(ctx context.Context, candidateID string) (*domain.ProjectCandidate, error) {
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, root_group_id, name, real_path, workspace_root, kind, project_kind, confidence,
		        evidence, derived_tags, review_state, fingerprint, git_common_dir, remote_url,
		        default_branch, logo_ref, logo_candidates, discovered_at
		 FROM project_candidates WHERE id = ?`,
		candidateID,
	)
	c, err := scanCandidateRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get candidate %q: %w", candidateID, err)
	}
	return &c, nil
}

func (s *Service) findCandidateByRealPath(ctx context.Context, realPath string) (*domain.ProjectCandidate, error) {
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, root_group_id, name, real_path, workspace_root, kind, project_kind, confidence,
		        evidence, derived_tags, review_state, fingerprint, git_common_dir, remote_url,
		        default_branch, logo_ref, logo_candidates, discovered_at
		 FROM project_candidates WHERE real_path = ? ORDER BY discovered_at DESC LIMIT 1`,
		realPath,
	)
	c, err := scanCandidateRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("find candidate by path %q: %w", realPath, err)
	}
	return &c, nil
}

func (s *Service) listCandidatesByRoot(ctx context.Context, rootGroupID string) ([]domain.ProjectCandidate, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, root_group_id, name, real_path, workspace_root, kind, project_kind, confidence,
		        evidence, derived_tags, review_state, fingerprint, git_common_dir, remote_url,
		        default_branch, logo_ref, logo_candidates, discovered_at
		 FROM project_candidates WHERE root_group_id = ?`,
		rootGroupID,
	)
	if err != nil {
		return nil, fmt.Errorf("list candidates by root: %w", err)
	}
	defer rows.Close()

	out := []domain.ProjectCandidate{}
	for rows.Next() {
		c, err := scanCandidateRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Service) findProjectByPathOrKey(ctx context.Context, stableKey, realPath string) (*domain.ProjectInstance, error) {
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, root_group_id, host_id, stable_key, name, real_path, workspace_root, git_common_dir,
		        remote_url, default_branch, scan_fingerprint, kind, derived_tags, user_tags, aliases,
		        logo_ref, user_logo_ref, logo_artifact_id, status, health_status, health_source,
		        health_summary, health_observed_at, last_seen_at, created_at, updated_at
		 FROM projects WHERE stable_key = ? OR real_path = ? LIMIT 1`,
		stableKey,
		realPath,
	)
	p, err := scanProjectRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("find project by path/key: %w", err)
	}
	return &p, nil
}

func upsertCandidateTx(ctx context.Context, tx *sql.Tx, c domain.ProjectCandidate) error {
	evJSON, _ := json.Marshal(c.Evidence)
	if c.Evidence == nil {
		evJSON = []byte("[]")
	}
	logosJSON, _ := json.Marshal(c.LogoCandidates)
	if c.LogoCandidates == nil {
		logosJSON = []byte("[]")
	}

	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO project_candidates (
			id, root_group_id, name, real_path, workspace_root, kind, project_kind, confidence,
			evidence, derived_tags, review_state, fingerprint, git_common_dir, remote_url,
			default_branch, logo_ref, logo_candidates, discovered_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(root_group_id, real_path) DO UPDATE SET
			name = excluded.name,
			workspace_root = excluded.workspace_root,
			kind = excluded.kind,
			project_kind = excluded.project_kind,
			confidence = excluded.confidence,
			evidence = excluded.evidence,
			derived_tags = excluded.derived_tags,
			review_state = excluded.review_state,
			fingerprint = excluded.fingerprint,
			git_common_dir = excluded.git_common_dir,
			remote_url = excluded.remote_url,
			default_branch = excluded.default_branch,
			logo_ref = excluded.logo_ref,
			logo_candidates = excluded.logo_candidates,
			discovered_at = excluded.discovered_at`,
		c.ID,
		c.RootGroupID,
		nullStringArg(c.Name),
		c.RealPath,
		c.WorkspaceRoot,
		c.Kind,
		c.ProjectKind,
		c.Confidence,
		string(evJSON),
		mustMarshalStringSlice(c.DerivedTags),
		c.ReviewState,
		c.Fingerprint,
		nullPtrArg(c.GitCommonDir),
		nullPtrArg(c.RemoteURL),
		nullPtrArg(c.DefaultBranch),
		nullPtrArg(c.LogoRef),
		string(logosJSON),
		c.DiscoveredAt,
	)
	if err != nil {
		return fmt.Errorf("upsert project candidate %q: %w", c.ID, err)
	}
	return nil
}

func upsertProjectTx(ctx context.Context, tx *sql.Tx, p domain.ProjectInstance) error {
	now := nowISO()
	createdAt := p.CreatedAt
	if createdAt == "" {
		createdAt = now
	}
	updatedAt := p.UpdatedAt
	if updatedAt == "" {
		updatedAt = now
	}
	healthStatus := p.HealthStatus
	if healthStatus == "" {
		healthStatus = "unknown"
	}
	stableKey := p.StableKey
	if stableKey == "" {
		stableKey = stableProjectKey(p.HostID, p.RealPath, p.GitCommonDir)
	}

	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO projects (
			id, root_group_id, host_id, stable_key, name, real_path, workspace_root, git_common_dir,
			remote_url, default_branch, scan_fingerprint, kind, derived_tags, user_tags, aliases,
			logo_ref, user_logo_ref, logo_artifact_id, status, health_status, health_source,
			health_summary, health_observed_at, last_seen_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			stable_key = excluded.stable_key,
			name = excluded.name,
			real_path = excluded.real_path,
			workspace_root = excluded.workspace_root,
			git_common_dir = excluded.git_common_dir,
			remote_url = excluded.remote_url,
			default_branch = excluded.default_branch,
			scan_fingerprint = excluded.scan_fingerprint,
			kind = excluded.kind,
			derived_tags = excluded.derived_tags,
			user_tags = excluded.user_tags,
			aliases = excluded.aliases,
			logo_ref = excluded.logo_ref,
			user_logo_ref = excluded.user_logo_ref,
			logo_artifact_id = excluded.logo_artifact_id,
			status = excluded.status,
			health_status = excluded.health_status,
			health_source = excluded.health_source,
			health_summary = excluded.health_summary,
			health_observed_at = excluded.health_observed_at,
			last_seen_at = excluded.last_seen_at,
			updated_at = excluded.updated_at`,
		p.ID,
		p.RootGroupID,
		p.HostID,
		stableKey,
		p.Name,
		p.RealPath,
		p.WorkspaceRoot,
		nullPtrArg(p.GitCommonDir),
		nullPtrArg(p.RemoteURL),
		nullPtrArg(p.DefaultBranch),
		p.ScanFingerprint,
		p.Kind,
		mustMarshalStringSlice(p.DerivedTags),
		mustMarshalStringSlice(p.UserTags),
		mustMarshalStringSlice(p.Aliases),
		nullPtrArg(p.LogoRef),
		nullPtrArg(p.UserLogoRef),
		nullPtrArg(p.LogoArtifactID),
		p.Status,
		healthStatus,
		nullPtrArg(p.HealthSource),
		nullPtrArg(p.HealthSummary),
		nullPtrArg(p.HealthObservedAt),
		nullPtrArg(p.LastSeenAt),
		createdAt,
		updatedAt,
	)
	if err != nil {
		return fmt.Errorf("upsert project %q: %w", p.ID, err)
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM project_tags WHERE project_id = ?`, p.ID); err != nil {
		return fmt.Errorf("clear project tags %q: %w", p.ID, err)
	}
	for _, tag := range p.DerivedTags {
		if _, err := tx.ExecContext(
			ctx,
			`INSERT OR IGNORE INTO project_tags (project_id, tag, source) VALUES (?, ?, 'derived')`,
			p.ID,
			tag,
		); err != nil {
			return fmt.Errorf("insert derived tag: %w", err)
		}
	}
	for _, tag := range p.UserTags {
		if _, err := tx.ExecContext(
			ctx,
			`INSERT OR IGNORE INTO project_tags (project_id, tag, source) VALUES (?, ?, 'user')`,
			p.ID,
			tag,
		); err != nil {
			return fmt.Errorf("insert user tag: %w", err)
		}
	}
	return nil
}

func (s *Service) buildProjectSessions(
	ctx context.Context,
	projectID string,
	filter domain.ProjectSessionsFilter,
) ([]domain.ProjectSessionRecord, []domain.InboxTask, error) {
	clauses := []string{
		"t.archived_at IS NULL",
		"(t.primary_project_id = ? OR EXISTS (SELECT 1 FROM task_project_links l WHERE l.task_id = t.id AND l.project_id = ?))",
	}
	args := []any{projectID, projectID}
	if strings.TrimSpace(filter.BotID) != "" {
		clauses = append(clauses, "t.assigned_bot_id = ?")
		args = append(args, strings.TrimSpace(filter.BotID))
	}
	if strings.TrimSpace(filter.Q) != "" {
		like := "%" + strings.ToLower(strings.TrimSpace(filter.Q)) + "%"
		clauses = append(clauses, "(LOWER(t.title) LIKE ? OR LOWER(t.description) LIKE ?)")
		args = append(args, like, like)
	}

	taskQuery := `SELECT t.id, t.title, t.description, t.scope, t.primary_project_id, t.parent_task_id,
	                     t.source_conversation_id, t.schedule_id, t.occurrence_id, t.assigned_bot_id,
	                     t.source, t.status, t.needs_action, t.priority, t.archived_at, t.metadata,
	                     t.created_at, t.updated_at, t.completed_at
	              FROM tasks t
	              WHERE ` + strings.Join(clauses, " AND ") + `
	              ORDER BY t.updated_at DESC
	              LIMIT 500`

	tRows, err := s.st.DB().QueryContext(ctx, taskQuery, args...)
	if err != nil {
		return nil, nil, fmt.Errorf("query project tasks: %w", err)
	}
	rawTasks := []domain.Task{}
	for tRows.Next() {
		t, err := scanTaskRow(tRows)
		if err != nil {
			tRows.Close()
			return nil, nil, err
		}
		rawTasks = append(rawTasks, t)
	}
	if err := tRows.Err(); err != nil {
		tRows.Close()
		return nil, nil, err
	}
	tRows.Close()

	// Enrich tasks into InboxTask (using separate closed queries because MaxOpenConns=1).
	readMap := map[string]string{}
	rRows, err := s.st.DB().QueryContext(ctx, `SELECT task_id, read_at FROM read_receipts WHERE user_id = 'local-user'`)
	if err != nil {
		return nil, nil, fmt.Errorf("query read receipts: %w", err)
	}
	for rRows.Next() {
		var tid, rat string
		if err := rRows.Scan(&tid, &rat); err != nil {
			rRows.Close()
			return nil, nil, err
		}
		readMap[tid] = rat
	}
	rRows.Close()

	linksMap := map[string][]string{}
	lRows, err := s.st.DB().QueryContext(ctx, `SELECT task_id, project_id FROM task_project_links ORDER BY display_order ASC`)
	if err != nil {
		return nil, nil, fmt.Errorf("query task project links: %w", err)
	}
	for lRows.Next() {
		var tid, pid string
		if err := lRows.Scan(&tid, &pid); err != nil {
			lRows.Close()
			return nil, nil, err
		}
		linksMap[tid] = appendUniqueString(linksMap[tid], pid)
	}
	lRows.Close()

	childCounts := queryCountMap(ctx, s.st.DB(), `SELECT parent_task_id, COUNT(*) FROM tasks WHERE parent_task_id IS NOT NULL GROUP BY parent_task_id`)
	activeRunCounts := queryCountMap(ctx, s.st.DB(), `SELECT task_id, COUNT(*) FROM runs WHERE status IN ('queued','running','checkpointing','handoff') GROUP BY task_id`)
	pendingApprovalCounts := queryCountMap(ctx, s.st.DB(), `SELECT task_id, COUNT(*) FROM approvals WHERE status = 'pending' GROUP BY task_id`)

	linkedConvIDs := map[string]struct{}{}
	tasksPerConv := map[string]int{}
	inboxTasks := make([]domain.InboxTask, 0, len(rawTasks))
	for _, t := range rawTasks {
		if t.SourceConversationID != nil && *t.SourceConversationID != "" {
			linkedConvIDs[*t.SourceConversationID] = struct{}{}
			tasksPerConv[*t.SourceConversationID]++
		}
		var readAtPtr *string
		isRead := false
		if rat, ok := readMap[t.ID]; ok {
			isRead = true
			ratCopy := rat
			readAtPtr = &ratCopy
		}
		linked := linksMap[t.ID]
		if len(linked) == 0 {
			if t.PrimaryProjectID != nil && *t.PrimaryProjectID != "" {
				linked = []string{*t.PrimaryProjectID}
			} else {
				linked = []string{}
			}
		}
		inboxTasks = append(inboxTasks, domain.InboxTask{
			Task:                 t,
			IsRead:               isRead,
			ReadAt:               readAtPtr,
			LinkedProjectIds:     linked,
			ChildCount:           childCounts[t.ID],
			ActiveRunCount:       activeRunCounts[t.ID],
			PendingApprovalCount: pendingApprovalCounts[t.ID],
		})
	}

	cRows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, bot_id, title, scope, project_id, created_at, updated_at FROM conversations ORDER BY updated_at DESC`,
	)
	if err != nil {
		return nil, nil, fmt.Errorf("query conversations: %w", err)
	}
	convs := []domain.Conversation{}
	for cRows.Next() {
		var c domain.Conversation
		var botID, pid sql.NullString
		if err := cRows.Scan(&c.ID, &botID, &c.Title, &c.Scope, &pid, &c.CreatedAt, &c.UpdatedAt); err != nil {
			cRows.Close()
			return nil, nil, err
		}
		c.BotID = nullStrPtr(botID)
		c.ProjectID = nullStrPtr(pid)
		convs = append(convs, c)
	}
	if err := cRows.Err(); err != nil {
		cRows.Close()
		return nil, nil, err
	}
	cRows.Close()

	msgCounts := queryCountMap(ctx, s.st.DB(), `SELECT conversation_id, COUNT(*) FROM conversation_messages GROUP BY conversation_id`)

	qLower := strings.ToLower(strings.TrimSpace(filter.Q))
	botFilter := strings.TrimSpace(filter.BotID)
	sessions := []domain.ProjectSessionRecord{}
	for _, conv := range convs {
		belongsToProj := conv.ProjectID != nil && *conv.ProjectID == projectID
		_, linkedViaTask := linkedConvIDs[conv.ID]
		if !belongsToProj && !linkedViaTask {
			continue
		}
		if botFilter != "" && (conv.BotID == nil || *conv.BotID != botFilter) {
			continue
		}
		if qLower != "" && !strings.Contains(strings.ToLower(conv.Title), qLower) {
			continue
		}
		sessions = append(sessions, domain.ProjectSessionRecord{
			ID:           conv.ID,
			Title:        conv.Title,
			Scope:        conv.Scope,
			BotID:        conv.BotID,
			ProjectID:    conv.ProjectID,
			UpdatedAt:    conv.UpdatedAt,
			CreatedAt:    conv.CreatedAt,
			MessageCount: msgCounts[conv.ID],
			TaskCount:    tasksPerConv[conv.ID],
		})
	}

	return sessions, inboxTasks, nil
}

func (s *Service) loadRunsForTasks(ctx context.Context, tasks []domain.InboxTask) ([]domain.Run, error) {
	if len(tasks) == 0 {
		return []domain.Run{}, nil
	}
	taskSet := make(map[string]struct{}, len(tasks))
	for _, t := range tasks {
		taskSet[t.ID] = struct{}{}
	}
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, task_id, conversation_id, provider, account_id, model, native_session_id,
		        worktree_id, status, continues_run_id, started_at, completed_at, project_id,
		        request_id, error, error_code, estimated_cost, tool_call_count, changed_files_count,
		        metrics, created_at, updated_at
		 FROM runs ORDER BY created_at DESC`,
	)
	if err != nil {
		return nil, fmt.Errorf("query project runs: %w", err)
	}
	defer rows.Close()

	runs := []domain.Run{}
	for rows.Next() {
		var r domain.Run
		var convID, nativeSess, wtID, contRun, startedAt, completedAt, projID, reqID, errStr, errCode sql.NullString
		var estCost sql.NullFloat64
		var metricsRaw string
		if err := rows.Scan(
			&r.ID, &r.TaskID, &convID, &r.Provider, &r.AccountID, &r.Model, &nativeSess,
			&wtID, &r.Status, &contRun, &startedAt, &completedAt, &projID,
			&reqID, &errStr, &errCode, &estCost, &r.ToolCallCount, &r.ChangedFilesCount,
			&metricsRaw, &r.CreatedAt, &r.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan run: %w", err)
		}
		if _, ok := taskSet[r.TaskID]; !ok {
			continue
		}
		r.ConversationID = nullStrPtr(convID)
		r.NativeSessionID = nullStrPtr(nativeSess)
		r.WorktreeID = nullStrPtr(wtID)
		r.ContinuesRunID = nullStrPtr(contRun)
		r.StartedAt = nullStrPtr(startedAt)
		r.CompletedAt = nullStrPtr(completedAt)
		r.ProjectID = nullStrPtr(projID)
		r.RequestID = nullStrPtr(reqID)
		r.Error = nullStrPtr(errStr)
		r.ErrorCode = nullStrPtr(errCode)
		if estCost.Valid {
			v := estCost.Float64
			r.EstimatedCost = &v
		}
		r.Metrics = map[string]any{}
		if metricsRaw != "" {
			_ = json.Unmarshal([]byte(metricsRaw), &r.Metrics)
		}
		runs = append(runs, r)
	}
	return runs, rows.Err()
}

func queryCountMap(ctx context.Context, db *sql.DB, query string) map[string]int {
	res := map[string]int{}
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		return res
	}
	defer rows.Close()
	for rows.Next() {
		var key string
		var count int
		if rows.Scan(&key, &count) == nil {
			res[key] = count
		}
	}
	return res
}

func scanRootGroupRow(row rowScanner) (domain.ProjectRootGroup, error) {
	var g domain.ProjectRootGroup
	var incRaw, excRaw string
	var lastScanAt sql.NullString
	if err := row.Scan(
		&g.ID,
		&g.Name,
		&g.HostID,
		&g.Path,
		&g.MaxDepth,
		&incRaw,
		&excRaw,
		&g.ScanMode,
		&g.Status,
		&lastScanAt,
		&g.CreatedAt,
		&g.UpdatedAt,
	); err != nil {
		return domain.ProjectRootGroup{}, err
	}
	g.IncludePatterns = parseStringSlice(incRaw)
	g.ExcludePatterns = parseStringSlice(excRaw)
	g.LastScanAt = nullStrPtr(lastScanAt)
	return g, nil
}

func scanCandidateRow(row rowScanner) (domain.ProjectCandidate, error) {
	var c domain.ProjectCandidate
	var name, gitCommon, remoteURL, defBranch, logoRef sql.NullString
	var evRaw, tagsRaw, logosRaw string
	if err := row.Scan(
		&c.ID,
		&c.RootGroupID,
		&name,
		&c.RealPath,
		&c.WorkspaceRoot,
		&c.Kind,
		&c.ProjectKind,
		&c.Confidence,
		&evRaw,
		&tagsRaw,
		&c.ReviewState,
		&c.Fingerprint,
		&gitCommon,
		&remoteURL,
		&defBranch,
		&logoRef,
		&logosRaw,
		&c.DiscoveredAt,
	); err != nil {
		return domain.ProjectCandidate{}, err
	}
	if name.Valid {
		c.Name = name.String
	}
	c.GitCommonDir = nullStrPtr(gitCommon)
	c.RemoteURL = nullStrPtr(remoteURL)
	c.DefaultBranch = nullStrPtr(defBranch)
	c.LogoRef = nullStrPtr(logoRef)
	c.DerivedTags = parseStringSlice(tagsRaw)
	c.Evidence = []domain.DetectionEvidence{}
	if evRaw != "" {
		_ = json.Unmarshal([]byte(evRaw), &c.Evidence)
	}
	c.LogoCandidates = []domain.LogoCandidate{}
	if logosRaw != "" {
		_ = json.Unmarshal([]byte(logosRaw), &c.LogoCandidates)
	}
	return c, nil
}

func scanProjectRow(row rowScanner) (domain.ProjectInstance, error) {
	var p domain.ProjectInstance
	var gitCommon, remoteURL, defBranch, logoRef, userLogoRef, logoArtID sql.NullString
	var healthSource, healthSummary, healthObsAt, lastSeenAt sql.NullString
	var derivedRaw, userTagsRaw, aliasesRaw string
	if err := row.Scan(
		&p.ID,
		&p.RootGroupID,
		&p.HostID,
		&p.StableKey,
		&p.Name,
		&p.RealPath,
		&p.WorkspaceRoot,
		&gitCommon,
		&remoteURL,
		&defBranch,
		&p.ScanFingerprint,
		&p.Kind,
		&derivedRaw,
		&userTagsRaw,
		&aliasesRaw,
		&logoRef,
		&userLogoRef,
		&logoArtID,
		&p.Status,
		&p.HealthStatus,
		&healthSource,
		&healthSummary,
		&healthObsAt,
		&lastSeenAt,
		&p.CreatedAt,
		&p.UpdatedAt,
	); err != nil {
		return domain.ProjectInstance{}, err
	}
	p.GitCommonDir = nullStrPtr(gitCommon)
	p.RemoteURL = nullStrPtr(remoteURL)
	p.DefaultBranch = nullStrPtr(defBranch)
	p.LogoRef = nullStrPtr(logoRef)
	p.UserLogoRef = nullStrPtr(userLogoRef)
	p.LogoArtifactID = nullStrPtr(logoArtID)
	p.HealthSource = nullStrPtr(healthSource)
	p.HealthSummary = nullStrPtr(healthSummary)
	p.HealthObservedAt = nullStrPtr(healthObsAt)
	p.LastSeenAt = nullStrPtr(lastSeenAt)
	p.DerivedTags = parseStringSlice(derivedRaw)
	p.UserTags = parseStringSlice(userTagsRaw)
	p.Aliases = parseStringSlice(aliasesRaw)
	return p, nil
}

func scanTaskRow(row rowScanner) (domain.Task, error) {
	var t domain.Task
	var primaryProj, parentTask, sourceConv, schedID, occID, botID, archivedAt, completedAt sql.NullString
	var needsActionInt int
	var metaRaw string
	if err := row.Scan(
		&t.ID, &t.Title, &t.Description, &t.Scope, &primaryProj, &parentTask,
		&sourceConv, &schedID, &occID, &botID, &t.Source, &t.Status,
		&needsActionInt, &t.Priority, &archivedAt, &metaRaw, &t.CreatedAt, &t.UpdatedAt, &completedAt,
	); err != nil {
		return domain.Task{}, err
	}
	t.PrimaryProjectID = nullStrPtr(primaryProj)
	t.ParentTaskID = nullStrPtr(parentTask)
	t.SourceConversationID = nullStrPtr(sourceConv)
	t.ScheduleID = nullStrPtr(schedID)
	t.OccurrenceID = nullStrPtr(occID)
	t.AssignedBotID = nullStrPtr(botID)
	t.NeedsAction = needsActionInt != 0
	t.ArchivedAt = nullStrPtr(archivedAt)
	t.CompletedAt = nullStrPtr(completedAt)
	t.Metadata = map[string]any{}
	if metaRaw != "" {
		_ = json.Unmarshal([]byte(metaRaw), &t.Metadata)
	}
	return t, nil
}

func projectHasTag(p domain.ProjectInstance, tagLower string) bool {
	if strings.ToLower(p.Kind) == tagLower {
		return true
	}
	for _, t := range p.UserTags {
		if strings.ToLower(t) == tagLower {
			return true
		}
	}
	for _, t := range p.DerivedTags {
		if strings.ToLower(t) == tagLower {
			return true
		}
	}
	return false
}

func projectMatchesQuery(p domain.ProjectInstance, qLower string) bool {
	fields := []string{p.ID, p.Name, p.RealPath, ptrVal(p.RemoteURL)}
	fields = append(fields, p.Aliases...)
	fields = append(fields, p.UserTags...)
	fields = append(fields, p.DerivedTags...)
	for _, f := range fields {
		if strings.Contains(strings.ToLower(f), qLower) {
			return true
		}
	}
	return false
}

func parseStringSlice(raw string) []string {
	out := []string{}
	if raw != "" {
		_ = json.Unmarshal([]byte(raw), &out)
	}
	if out == nil {
		return []string{}
	}
	return out
}

func mustMarshalStringSlice(s []string) string {
	if s == nil {
		return "[]"
	}
	b, err := json.Marshal(s)
	if err != nil {
		return "[]"
	}
	return string(b)
}

func nullStrPtr(ns sql.NullString) *string {
	if !ns.Valid {
		return nil
	}
	v := ns.String
	return &v
}

func nullPtrArg(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

func nullStringArg(s string) any {
	if s == "" {
		return nil
	}
	return s
}
