package discovery

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

const healthGitTimeout = 2 * time.Second

var (
	aheadRe  = regexp.MustCompile(`ahead (\d+)`)
	behindRe = regexp.MustCompile(`behind (\d+)`)
)

// ListProjectHealth returns stored health observations for a project ordered newest first.
func (s *Service) ListProjectHealth(ctx context.Context, projectID string, limit int) ([]domain.ProjectHealthObservation, error) {
	if strings.TrimSpace(projectID) != "" {
		proj, err := s.GetProject(ctx, projectID)
		if err != nil {
			return nil, err
		}
		if proj == nil {
			return nil, domain.NewNotFoundError("project %q not found", projectID)
		}
	}
	if limit <= 0 {
		limit = 100
	}

	var rows *sql.Rows
	var err error
	if strings.TrimSpace(projectID) != "" {
		rows, err = s.st.DB().QueryContext(
			ctx,
			`SELECT id, project_id, source, health_status, observed_at, last_error, details_ref, summary, metadata
			 FROM project_health
			 WHERE project_id = ?
			 ORDER BY observed_at DESC, rowid DESC
			 LIMIT ?`,
			projectID,
			limit,
		)
	} else {
		rows, err = s.st.DB().QueryContext(
			ctx,
			`SELECT id, project_id, source, health_status, observed_at, last_error, details_ref, summary, metadata
			 FROM project_health
			 ORDER BY observed_at DESC, rowid DESC
			 LIMIT ?`,
			limit,
		)
	}
	if err != nil {
		return nil, fmt.Errorf("list project health: %w", err)
	}
	defer rows.Close()

	out := []domain.ProjectHealthObservation{}
	for rows.Next() {
		var obs domain.ProjectHealthObservation
		var lastErr, detailsRef, summary sql.NullString
		var metaRaw string
		if err := rows.Scan(
			&obs.ID,
			&obs.ProjectID,
			&obs.Source,
			&obs.HealthStatus,
			&obs.ObservedAt,
			&lastErr,
			&detailsRef,
			&summary,
			&metaRaw,
		); err != nil {
			return nil, fmt.Errorf("scan project health: %w", err)
		}
		obs.LastError = nullStrPtr(lastErr)
		obs.DetailsRef = nullStrPtr(detailsRef)
		obs.Summary = nullStrPtr(summary)
		obs.Metadata = map[string]any{}
		if metaRaw != "" {
			_ = json.Unmarshal([]byte(metaRaw), &obs.Metadata)
		}
		out = append(out, obs)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// CheckProjectHealth probes the project directory and bounded Git status, stores the observation,
// updates the project's cached health fields, and emits a project_health.checked event.
func (s *Service) CheckProjectHealth(ctx context.Context, projectID string) (domain.CheckProjectHealthResult, error) {
	proj, err := s.GetProject(ctx, projectID)
	if err != nil {
		return domain.CheckProjectHealthResult{}, err
	}
	if proj == nil {
		return domain.CheckProjectHealthResult{}, domain.NewNotFoundError("project %q not found", projectID)
	}

	obs := ObserveGitHealth(ctx, *proj)
	metaRaw, err := json.Marshal(obs.Metadata)
	if err != nil {
		metaRaw = []byte("{}")
	}
	summaryVal := obs.HealthStatus
	if obs.Summary != nil && *obs.Summary != "" {
		summaryVal = *obs.Summary
	} else if obs.LastError != nil && *obs.LastError != "" {
		summaryVal = *obs.LastError
	}

	var ev domain.DomainEvent
	if err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(
			ctx,
			`INSERT INTO project_health (id, project_id, source, health_status, observed_at, last_error, details_ref, summary, metadata)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			obs.ID,
			obs.ProjectID,
			obs.Source,
			obs.HealthStatus,
			obs.ObservedAt,
			nullPtrArg(obs.LastError),
			nullPtrArg(obs.DetailsRef),
			nullPtrArg(obs.Summary),
			string(metaRaw),
		); err != nil {
			return fmt.Errorf("insert project health: %w", err)
		}

		if _, err := tx.ExecContext(
			ctx,
			`UPDATE projects
			 SET health_status = ?, health_source = ?, health_summary = ?, health_observed_at = ?, updated_at = ?
			 WHERE id = ?`,
			obs.HealthStatus,
			obs.Source,
			summaryVal,
			obs.ObservedAt,
			obs.ObservedAt,
			proj.ID,
		); err != nil {
			return fmt.Errorf("update project health fields: %w", err)
		}

		var errEv error
		ev, errEv = s.st.Events().AppendTx(
			ctx,
			tx,
			"project",
			proj.ID,
			"project_health.checked",
			map[string]any{
				"projectId":   proj.ID,
				"observation": obs,
			},
		)
		return errEv
	}); err != nil {
		return domain.CheckProjectHealthResult{}, err
	}

	s.st.Events().Publish(ev)

	return domain.CheckProjectHealthResult{
		Observation:  obs,
		Observations: []domain.ProjectHealthObservation{obs},
	}, nil
}

// ObserveGitHealth executes bounded filesystem and git probes against project.RealPath.
func ObserveGitHealth(ctx context.Context, project domain.ProjectInstance) domain.ProjectHealthObservation {
	observedAt := nowISO()
	obsID := "ph_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:20]

	st, err := os.Stat(project.RealPath)
	if err != nil {
		msg := fmt.Sprintf("Project path not found: %s", project.RealPath)
		summary := "missing_path"
		return domain.ProjectHealthObservation{
			ID:           obsID,
			ProjectID:    project.ID,
			Source:       "git",
			HealthStatus: "failing",
			ObservedAt:   observedAt,
			LastError:    &msg,
			Summary:      &summary,
			Metadata: map[string]any{
				"exists":    false,
				"isGitRepo": false,
			},
		}
	}

	if !st.IsDir() {
		msg := fmt.Sprintf("Project path is not a directory: %s", project.RealPath)
		summary := "not_a_directory"
		return domain.ProjectHealthObservation{
			ID:           obsID,
			ProjectID:    project.ID,
			Source:       "git",
			HealthStatus: "failing",
			ObservedAt:   observedAt,
			LastError:    &msg,
			Summary:      &summary,
			Metadata: map[string]any{
				"exists":      true,
				"isDirectory": false,
				"isGitRepo":   false,
			},
		}
	}

	insideOut, ok := runGitHealthRaw(ctx, project.RealPath, "rev-parse", "--is-inside-work-tree")
	if !ok || strings.TrimSpace(insideOut) != "true" {
		summary := "path accessible (non-git)"
		return domain.ProjectHealthObservation{
			ID:           obsID,
			ProjectID:    project.ID,
			Source:       "git",
			HealthStatus: "healthy",
			ObservedAt:   observedAt,
			Summary:      &summary,
			Metadata: map[string]any{
				"exists":    true,
				"isGitRepo": false,
			},
		}
	}

	branchRaw, _ := runGitHealthRaw(ctx, project.RealPath, "rev-parse", "--abbrev-ref", "HEAD")
	porcelainRaw, _ := runGitHealthRaw(ctx, project.RealPath, "status", "--porcelain=v1", "-b")
	remoteRaw, _ := runGitHealthRaw(ctx, project.RealPath, "config", "--get", "remote.origin.url")

	branch := strings.TrimSpace(branchRaw)
	detachedHead := branch == "HEAD"

	rawLines := strings.Split(porcelainRaw, "\n")
	lines := make([]string, 0, len(rawLines))
	for _, ln := range rawLines {
		if ln != "" {
			lines = append(lines, ln)
		}
	}

	headerLine := ""
	statusLines := lines
	if len(lines) > 0 && strings.HasPrefix(lines[0], "##") {
		headerLine = lines[0]
		statusLines = lines[1:]
	}

	dirtyCount := 0
	untrackedCount := 0
	conflictCount := 0

	for _, line := range statusLines {
		if len(line) < 2 {
			continue
		}
		code := line[:2]
		switch code {
		case "??":
			untrackedCount++
		case "UU", "AA", "DD", "AU", "UA", "DU", "UD":
			conflictCount++
		default:
			dirtyCount++
		}
	}

	ahead := 0
	behind := 0
	if m := aheadRe.FindStringSubmatch(headerLine); len(m) > 1 {
		ahead, _ = strconv.Atoi(m[1])
	}
	if m := behindRe.FindStringSubmatch(headerLine); len(m) > 1 {
		behind, _ = strconv.Atoi(m[1])
	}

	healthStatus := "healthy"
	var lastError *string
	notes := []string{}

	switch {
	case conflictCount > 0:
		healthStatus = "failing"
		msg := fmt.Sprintf("Git merge conflicts detected (%d file(s))", conflictCount)
		lastError = &msg
		notes = append(notes, fmt.Sprintf("%d conflict(s)", conflictCount))
	case detachedHead:
		healthStatus = "warning"
		msg := "Git repository is in detached HEAD state"
		lastError = &msg
		notes = append(notes, "detached HEAD")
	case dirtyCount > 0 || untrackedCount > 0:
		healthStatus = "warning"
		notes = append(notes, fmt.Sprintf("%d modified, %d untracked", dirtyCount, untrackedCount))
	case behind > 0:
		healthStatus = "warning"
		notes = append(notes, fmt.Sprintf("behind remote by %d", behind))
	default:
		branchLabel := branch
		if branchLabel == "" {
			branchLabel = "unknown"
		}
		notes = append(notes, fmt.Sprintf("clean on %s", branchLabel))
	}

	summary := strings.Join(notes, "; ")
	var branchVal any
	if branch != "" {
		branchVal = branch
	}
	var remoteVal any
	if r := strings.TrimSpace(remoteRaw); r != "" {
		remoteVal = r
	}

	return domain.ProjectHealthObservation{
		ID:           obsID,
		ProjectID:    project.ID,
		Source:       "git",
		HealthStatus: healthStatus,
		ObservedAt:   observedAt,
		LastError:    lastError,
		Summary:      &summary,
		Metadata: map[string]any{
			"exists":         true,
			"isGitRepo":      true,
			"branch":         branchVal,
			"detachedHead":   detachedHead,
			"dirtyCount":     dirtyCount,
			"untrackedCount": untrackedCount,
			"conflictCount":  conflictCount,
			"ahead":          ahead,
			"behind":         behind,
			"remoteUrl":      remoteVal,
		},
	}
}

func runGitHealthRaw(ctx context.Context, dirPath string, args ...string) (string, bool) {
	if ctx.Err() != nil {
		return "", false
	}
	cmdCtx, cancel := context.WithTimeout(ctx, healthGitTimeout)
	defer cancel()

	fullArgs := append([]string{"-C", dirPath}, args...)
	cmd := exec.CommandContext(cmdCtx, "git", fullArgs...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_OPTIONAL_LOCKS=0")
	out, err := cmd.Output()
	if err != nil {
		return "", false
	}
	return strings.TrimRight(string(out), "\r\n"), true
}
