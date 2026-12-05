package execution

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

const defaultWorktreeLeaseTTL = 30 * time.Minute

// AcquireWorktreeLeaseInput configures acquiring an exclusive write or shared read lease.
type AcquireWorktreeLeaseInput struct {
	ProjectID    string
	WorktreeID   string
	WorktreePath *string
	RunID        string
	TaskID       string
	Mode         string // "write" (default) or "read"
	TTL          time.Duration
}

// GitDiffSnapshot captures git repository metadata and diff output safely.
type GitDiffSnapshot struct {
	IsGitRepo    bool
	BaseCommit   *string
	Branch       *string
	Diff         string
	ChangedFiles []string
	Summary      string
}

// WorktreeLeaseManager enforces exclusive project/worktree write leases, checkpoint write-blocking,
// atomic handoff transfers, and bounded git diff capture into st.Artifacts().
type WorktreeLeaseManager struct {
	st              *store.Store
	defaultLeaseTTL time.Duration
	now             func() time.Time
	redactor        *SecretRedactor
}

// NewWorktreeLeaseManager constructs a WorktreeLeaseManager backed by st.
func NewWorktreeLeaseManager(st *store.Store, defaultLeaseTTL time.Duration, now func() time.Time) *WorktreeLeaseManager {
	if defaultLeaseTTL <= 0 {
		defaultLeaseTTL = defaultWorktreeLeaseTTL
	}
	if now == nil {
		now = func() time.Time { return time.Now().UTC() }
	}
	return &WorktreeLeaseManager{
		st:              st,
		defaultLeaseTTL: defaultLeaseTTL,
		now:             now,
		redactor:        NewSecretRedactor(),
	}
}

// AcquireLease acquires an exclusive write (or shared read) lease on (projectID, worktreeID).
func (m *WorktreeLeaseManager) AcquireLease(ctx context.Context, input AcquireWorktreeLeaseInput) (domain.WorktreeLease, error) {
	if strings.TrimSpace(input.ProjectID) == "" || strings.TrimSpace(input.WorktreeID) == "" || strings.TrimSpace(input.RunID) == "" {
		return domain.WorktreeLease{}, domain.NewValidationError("projectId, worktreeId, and runId are required")
	}
	mode := strings.TrimSpace(input.Mode)
	if mode == "" {
		mode = "write"
	}
	if mode != "write" && mode != "read" {
		return domain.WorktreeLease{}, domain.NewValidationError("invalid worktree lease mode %q", mode)
	}

	ttl := input.TTL
	if ttl <= 0 {
		ttl = m.defaultLeaseTTL
	}
	nowTS := m.now().UTC()
	nowISO := nowTS.Format(time.RFC3339Nano)
	expiresAt := nowTS.Add(ttl).Format(time.RFC3339Nano)

	var lease domain.WorktreeLease
	err := m.st.InTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(
			ctx,
			"UPDATE worktree_leases SET released_at = ? WHERE released_at IS NULL AND expires_at <= ?",
			nowISO, nowISO,
		); err != nil {
			return err
		}

		rows, err := tx.QueryContext(
			ctx,
			`SELECT id, project_id, worktree_id, worktree_path, run_id, task_id, mode, write_blocked, acquired_at, expires_at, released_at
			 FROM worktree_leases
			 WHERE project_id = ? AND worktree_id = ? AND released_at IS NULL AND expires_at > ?`,
			input.ProjectID, input.WorktreeID, nowISO,
		)
		if err != nil {
			return err
		}
		active, scanErr := scanWorktreeLeases(rows)
		_ = rows.Close()
		if scanErr != nil {
			return scanErr
		}

		for _, existing := range active {
			if existing.RunID == input.RunID {
				if existing.Mode == mode || (existing.Mode == "write" && mode == "read") {
					lease = existing
					return nil
				}
			} else {
				if mode == "write" || existing.Mode == "write" {
					return &domain.WorktreeLeaseConflictError{
						ProjectID:        input.ProjectID,
						WorktreeID:       input.WorktreeID,
						ConflictingRunID: existing.RunID,
						ConflictingLease: existing.ID,
					}
				}
			}
		}

		lease = domain.WorktreeLease{
			ID:           newID("wtlease"),
			ProjectID:    input.ProjectID,
			WorktreeID:   input.WorktreeID,
			WorktreePath: input.WorktreePath,
			RunID:        input.RunID,
			TaskID:       input.TaskID,
			Mode:         mode,
			WriteBlocked: false,
			AcquiredAt:   nowISO,
			ExpiresAt:    expiresAt,
			ReleasedAt:   nil,
		}
		_, err = tx.ExecContext(
			ctx,
			`INSERT INTO worktree_leases (
				id, project_id, worktree_id, worktree_path, run_id, task_id, mode, write_blocked, acquired_at, expires_at, released_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
			lease.ID, lease.ProjectID, lease.WorktreeID, nullStrPtr(lease.WorktreePath),
			lease.RunID, lease.TaskID, lease.Mode, lease.AcquiredAt, lease.ExpiresAt,
		)
		return err
	})
	if err != nil {
		return domain.WorktreeLease{}, err
	}
	return lease, nil
}

// BlockWrites immediately blocks writes from runID while keeping the exclusive lease held (for checkpointing).
func (m *WorktreeLeaseManager) BlockWrites(ctx context.Context, projectID, worktreeID, runID string) (*domain.WorktreeLease, error) {
	return m.setWriteBlocked(ctx, projectID, worktreeID, runID, true)
}

// UnblockWrites restores write permission on runID's active lease (used during rollback).
func (m *WorktreeLeaseManager) UnblockWrites(ctx context.Context, projectID, worktreeID, runID string) (*domain.WorktreeLease, error) {
	return m.setWriteBlocked(ctx, projectID, worktreeID, runID, false)
}

func (m *WorktreeLeaseManager) setWriteBlocked(ctx context.Context, projectID, worktreeID, runID string, blocked bool) (*domain.WorktreeLease, error) {
	nowISO := m.now().UTC().Format(time.RFC3339Nano)
	var out *domain.WorktreeLease
	err := m.st.InTx(ctx, func(tx *sql.Tx) error {
		active, err := getActiveWorktreeLeaseTx(ctx, tx, projectID, worktreeID, nowISO)
		if err != nil || active == nil || active.RunID != runID {
			return err
		}
		active.WriteBlocked = blocked
		if _, err := tx.ExecContext(ctx, "UPDATE worktree_leases SET write_blocked = ? WHERE id = ?", boolInt(blocked), active.ID); err != nil {
			return err
		}
		out = active
		return nil
	})
	return out, err
}

// AssertCanWrite verifies that runID currently holds an active, unblocked write lease on (projectID, worktreeID).
func (m *WorktreeLeaseManager) AssertCanWrite(ctx context.Context, projectID, worktreeID, runID string) error {
	active, err := m.GetActiveLease(ctx, projectID, worktreeID)
	if err != nil {
		return err
	}
	if active == nil {
		return &domain.WorktreeWriteBlockedError{
			ProjectID:  projectID,
			WorktreeID: worktreeID,
			RunID:      runID,
			Message:    fmt.Sprintf("run %s does not hold an active worktree lease on (%s, %s)", runID, projectID, worktreeID),
		}
	}
	if active.RunID != runID {
		return &domain.WorktreeWriteBlockedError{
			ProjectID:  projectID,
			WorktreeID: worktreeID,
			RunID:      runID,
			Message:    fmt.Sprintf("worktree (%s, %s) is exclusively locked by run %s, not %s", projectID, worktreeID, active.RunID, runID),
		}
	}
	if active.Mode != "write" {
		return &domain.WorktreeWriteBlockedError{
			ProjectID:  projectID,
			WorktreeID: worktreeID,
			RunID:      runID,
			Message:    fmt.Sprintf("run %s only holds a read lease on (%s, %s)", runID, projectID, worktreeID),
		}
	}
	if active.WriteBlocked {
		return &domain.WorktreeWriteBlockedError{
			ProjectID:  projectID,
			WorktreeID: worktreeID,
			RunID:      runID,
			Message:    fmt.Sprintf("writes are blocked for run %s on (%s, %s) while checkpointing/handing off", runID, projectID, worktreeID),
		}
	}
	return nil
}

// TransferLease atomically releases fromRunID's lease and grants a fresh write lease to toRunID.
func (m *WorktreeLeaseManager) TransferLease(
	ctx context.Context,
	projectID, worktreeID, fromRunID, toRunID, toTaskID string,
) (prev domain.WorktreeLease, next domain.WorktreeLease, err error) {
	nowTS := m.now().UTC()
	nowISO := nowTS.Format(time.RFC3339Nano)
	expiresAt := nowTS.Add(m.defaultLeaseTTL).Format(time.RFC3339Nano)

	err = m.st.InTx(ctx, func(tx *sql.Tx) error {
		active, err := getActiveWorktreeLeaseTx(ctx, tx, projectID, worktreeID, nowISO)
		if err != nil {
			return err
		}
		if active == nil || active.RunID != fromRunID {
			conflicting := fromRunID
			conflictingID := "transfer_failed"
			if active != nil {
				conflicting = active.RunID
				conflictingID = active.ID
			}
			return &domain.WorktreeLeaseConflictError{
				ProjectID:        projectID,
				WorktreeID:       worktreeID,
				ConflictingRunID: conflicting,
				ConflictingLease: conflictingID,
			}
		}

		rel := nowISO
		prev = *active
		prev.ReleasedAt = &rel
		if _, err := tx.ExecContext(ctx, "UPDATE worktree_leases SET released_at = ? WHERE id = ?", rel, prev.ID); err != nil {
			return err
		}

		next = domain.WorktreeLease{
			ID:           newID("wtlease"),
			ProjectID:    projectID,
			WorktreeID:   worktreeID,
			WorktreePath: prev.WorktreePath,
			RunID:        toRunID,
			TaskID:       toTaskID,
			Mode:         "write",
			WriteBlocked: false,
			AcquiredAt:   nowISO,
			ExpiresAt:    expiresAt,
			ReleasedAt:   nil,
		}
		_, err = tx.ExecContext(
			ctx,
			`INSERT INTO worktree_leases (
				id, project_id, worktree_id, worktree_path, run_id, task_id, mode, write_blocked, acquired_at, expires_at, released_at
			) VALUES (?, ?, ?, ?, ?, ?, 'write', 0, ?, ?, NULL)`,
			next.ID, next.ProjectID, next.WorktreeID, nullStrPtr(next.WorktreePath),
			next.RunID, next.TaskID, next.AcquiredAt, next.ExpiresAt,
		)
		return err
	})
	return prev, next, err
}

// RestoreLease re-acquires and unblocks an exclusive write lease for runID during handoff rollback.
func (m *WorktreeLeaseManager) RestoreLease(
	ctx context.Context,
	projectID, worktreeID, runID, taskID string,
	worktreePath *string,
) (domain.WorktreeLease, error) {
	lease, err := m.AcquireLease(ctx, AcquireWorktreeLeaseInput{
		ProjectID:    projectID,
		WorktreeID:   worktreeID,
		WorktreePath: worktreePath,
		RunID:        runID,
		TaskID:       taskID,
		Mode:         "write",
	})
	if err != nil {
		return domain.WorktreeLease{}, err
	}
	unblocked, err := m.UnblockWrites(ctx, projectID, worktreeID, runID)
	if err == nil && unblocked != nil {
		return *unblocked, nil
	}
	return lease, err
}

// ReleaseLeasesForRun releases all active worktree leases held by runID.
func (m *WorktreeLeaseManager) ReleaseLeasesForRun(ctx context.Context, runID string) (int64, error) {
	nowISO := m.now().UTC().Format(time.RFC3339Nano)
	res, err := m.st.DB().ExecContext(
		ctx,
		"UPDATE worktree_leases SET released_at = ? WHERE run_id = ? AND released_at IS NULL",
		nowISO, runID,
	)
	if err != nil {
		return 0, fmt.Errorf("release worktree leases for run %q: %w", runID, err)
	}
	return res.RowsAffected()
}

// GetActiveLease returns the current active write/first lease on (projectID, worktreeID), or nil if free.
func (m *WorktreeLeaseManager) GetActiveLease(ctx context.Context, projectID, worktreeID string) (*domain.WorktreeLease, error) {
	nowISO := m.now().UTC().Format(time.RFC3339Nano)
	row := m.st.DB().QueryRowContext(
		ctx,
		`SELECT id, project_id, worktree_id, worktree_path, run_id, task_id, mode, write_blocked, acquired_at, expires_at, released_at
		 FROM worktree_leases
		 WHERE project_id = ? AND worktree_id = ? AND released_at IS NULL AND expires_at > ?
		 ORDER BY CASE WHEN mode = 'write' THEN 0 ELSE 1 END, acquired_at ASC LIMIT 1`,
		projectID, worktreeID, nowISO,
	)
	l, err := scanWorktreeLease(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &l, nil
}

// ListActiveLeases returns all currently active worktree leases, optionally filtered by projectID.
func (m *WorktreeLeaseManager) ListActiveLeases(ctx context.Context, projectID string) ([]domain.WorktreeLease, error) {
	nowISO := m.now().UTC().Format(time.RFC3339Nano)
	var rows *sql.Rows
	var err error
	if projectID != "" {
		rows, err = m.st.DB().QueryContext(
			ctx,
			`SELECT id, project_id, worktree_id, worktree_path, run_id, task_id, mode, write_blocked, acquired_at, expires_at, released_at
			 FROM worktree_leases WHERE project_id = ? AND released_at IS NULL AND expires_at > ?`,
			projectID, nowISO,
		)
	} else {
		rows, err = m.st.DB().QueryContext(
			ctx,
			`SELECT id, project_id, worktree_id, worktree_path, run_id, task_id, mode, write_blocked, acquired_at, expires_at, released_at
			 FROM worktree_leases WHERE released_at IS NULL AND expires_at > ?`,
			nowISO,
		)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanWorktreeLeases(rows)
}

// CaptureGitDiff inspects workspacePath with bounded non-interactive git commands,
// degrading gracefully for missing or non-git directories.
func CaptureGitDiff(ctx context.Context, workspacePath string) GitDiffSnapshot {
	if workspacePath == "" {
		return GitDiffSnapshot{
			ChangedFiles: []string{},
			Summary:      "Workspace path unavailable or not a Git repository",
		}
	}
	info, err := os.Stat(workspacePath)
	if err != nil || !info.IsDir() {
		return GitDiffSnapshot{
			ChangedFiles: []string{},
			Summary:      "Workspace path unavailable or not a Git repository",
		}
	}

	out, ok := runGitSafe(ctx, workspacePath, 5*time.Second, "rev-parse", "--is-inside-work-tree")
	if !ok || strings.TrimSpace(out) != "true" {
		return GitDiffSnapshot{
			ChangedFiles: []string{},
			Summary:      fmt.Sprintf("Non-git workspace at %s", workspacePath),
		}
	}

	var baseCommit *string
	if head, ok := runGitSafe(ctx, workspacePath, 5*time.Second, "rev-parse", "HEAD"); ok {
		h := strings.TrimSpace(head)
		if h != "" {
			baseCommit = &h
		}
	}

	var branch *string
	if br, ok := runGitSafe(ctx, workspacePath, 5*time.Second, "rev-parse", "--abbrev-ref", "HEAD"); ok {
		b := strings.TrimSpace(br)
		if b != "" {
			branch = &b
		}
	}

	changedFiles := []string{}
	if statusOut, ok := runGitSafe(ctx, workspacePath, 5*time.Second, "status", "--porcelain"); ok {
		for _, rawLine := range strings.Split(strings.ReplaceAll(statusOut, "\r\n", "\n"), "\n") {
			if strings.TrimSpace(rawLine) == "" {
				continue
			}
			if len(rawLine) >= 3 {
				changedFiles = append(changedFiles, strings.TrimSpace(rawLine[2:]))
			} else {
				changedFiles = append(changedFiles, strings.TrimSpace(rawLine))
			}
		}
	}

	diff, ok := runGitSafe(ctx, workspacePath, 10*time.Second, "diff", "HEAD")
	if !ok {
		diff, _ = runGitSafe(ctx, workspacePath, 10*time.Second, "diff")
	}
	if len(diff) > 200_000 {
		diff = diff[:200_000]
	}

	brLabel := "detached"
	if branch != nil {
		brLabel = *branch
	}
	commitLabel := "init"
	if baseCommit != nil {
		if len(*baseCommit) > 7 {
			commitLabel = (*baseCommit)[:7]
		} else {
			commitLabel = *baseCommit
		}
	}
	summary := fmt.Sprintf("Git repo (%s@%s): working tree clean", brLabel, commitLabel)
	if len(changedFiles) > 0 {
		summary = fmt.Sprintf("Git repo (%s@%s): %d changed file(s)", brLabel, commitLabel, len(changedFiles))
	}

	return GitDiffSnapshot{
		IsGitRepo:    true,
		BaseCommit:   baseCommit,
		Branch:       branch,
		Diff:         diff,
		ChangedFiles: changedFiles,
		Summary:      summary,
	}
}

// SaveDiffArtifact captures git diff (or uses rawDiff/changedFiles if provided), redacts any secrets,
// and stores it in st.Artifacts() (plus execution_artifacts), returning the artifact ID and redacted labels.
func (m *WorktreeLeaseManager) SaveDiffArtifact(
	ctx context.Context,
	taskID string,
	runID string,
	summary string,
	rawDiff string,
	changedFiles []string,
	knownSecrets []string,
) (artifactID *string, excludedSecrets []string, err error) {
	content := rawDiff
	if content == "" && len(changedFiles) > 0 {
		content = "Changed files:\n" + strings.Join(changedFiles, "\n")
	}
	if content == "" {
		return nil, nil, nil
	}

	redactedDiff, excluded := m.redactor.RedactString(content, knownSecrets...)
	if summary == "" {
		summary = fmt.Sprintf("Diff snapshot (%d changed file(s))", len(changedFiles))
	}
	redSummary, _ := m.redactor.RedactString(summary, knownSecrets...)

	artID := newID("art_diff")
	if m.st.Artifacts() != nil {
		rec, putErr := m.st.Artifacts().Put(ctx, store.PutArtifactInput{
			ID:      artID,
			Kind:    "diff",
			Content: []byte(redactedDiff),
			Metadata: map[string]any{
				"taskId":       taskID,
				"runId":        runID,
				"changedFiles": changedFiles,
				"summary":      redSummary,
			},
		})
		if putErr != nil {
			return nil, excluded, putErr
		}
		artID = rec.ID
	}

	nowISO := m.now().UTC().Format(time.RFC3339Nano)
	_, _ = m.st.DB().ExecContext(
		ctx,
		`INSERT INTO execution_artifacts (id, task_id, run_id, kind, summary, content, created_at)
		 VALUES (?, ?, ?, 'diff', ?, ?, ?)`,
		artID, taskID, runID, redSummary, redactedDiff, nowISO,
	)

	return &artID, excluded, nil
}

func runGitSafe(ctx context.Context, dir string, timeout time.Duration, args ...string) (string, bool) {
	tCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(tCtx, "git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_OPTIONAL_LOCKS=0")
	out, err := cmd.Output()
	if err != nil {
		return "", false
	}
	return string(out), true
}

func getActiveWorktreeLeaseTx(ctx context.Context, tx *sql.Tx, projectID, worktreeID, nowISO string) (*domain.WorktreeLease, error) {
	row := tx.QueryRowContext(
		ctx,
		`SELECT id, project_id, worktree_id, worktree_path, run_id, task_id, mode, write_blocked, acquired_at, expires_at, released_at
		 FROM worktree_leases
		 WHERE project_id = ? AND worktree_id = ? AND released_at IS NULL AND expires_at > ?
		 ORDER BY CASE WHEN mode = 'write' THEN 0 ELSE 1 END, acquired_at ASC LIMIT 1`,
		projectID, worktreeID, nowISO,
	)
	l, err := scanWorktreeLease(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &l, nil
}

func scanWorktreeLease(row rowScanner) (domain.WorktreeLease, error) {
	var l domain.WorktreeLease
	var wtPath, releasedAt sql.NullString
	var writeBlocked int
	if err := row.Scan(
		&l.ID, &l.ProjectID, &l.WorktreeID, &wtPath, &l.RunID, &l.TaskID,
		&l.Mode, &writeBlocked, &l.AcquiredAt, &l.ExpiresAt, &releasedAt,
	); err != nil {
		return domain.WorktreeLease{}, err
	}
	l.WorktreePath = scanNullStr(wtPath)
	l.ReleasedAt = scanNullStr(releasedAt)
	l.WriteBlocked = writeBlocked == 1
	return l, nil
}

func scanWorktreeLeases(rows *sql.Rows) ([]domain.WorktreeLease, error) {
	out := []domain.WorktreeLease{}
	for rows.Next() {
		l, err := scanWorktreeLease(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}
