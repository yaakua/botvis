package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

const (
	// DefaultMaxArtifactBytes caps individual artifact size at 10 MiB.
	DefaultMaxArtifactBytes int64 = 10 * 1024 * 1024
	// DefaultMaxTotalArtifactBytes caps total artifact storage at 500 MiB.
	DefaultMaxTotalArtifactBytes int64 = 500 * 1024 * 1024
)

var (
	safeArtifactIDRe  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
	safeArtifactKindRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
	safeExtensionRe   = regexp.MustCompile(`^\.[a-z0-9]{1,10}$`)
)

var extByKind = map[string]string{
	"diff":            ".patch",
	"test_output":     ".log",
	"handoff_context": ".json",
	"logo_thumbnail":  ".png",
	"log":             ".log",
	"health_details":  ".json",
	"memory":          ".txt",
	"other":           ".bin",
}

var mimeByExt = map[string]string{
	".patch": "text/x-diff",
	".diff":  "text/x-diff",
	".log":   "text/plain; charset=utf-8",
	".txt":   "text/plain; charset=utf-8",
	".json":  "application/json; charset=utf-8",
	".svg":   "image/svg+xml",
	".png":   "image/png",
	".jpg":   "image/jpeg",
	".jpeg":  "image/jpeg",
	".webp":  "image/webp",
	".ico":   "image/x-icon",
	".icns":  "image/icns",
}

// ArtifactOption customizes ArtifactStore limits.
type ArtifactOption func(*ArtifactStore)

// WithMaxArtifactBytes sets the maximum byte size for a single artifact.
func WithMaxArtifactBytes(n int64) ArtifactOption {
	return func(s *ArtifactStore) {
		if n > 0 {
			s.maxArtifactBytes = n
		}
	}
}

// WithMaxTotalArtifactBytes sets the total byte limit across all stored artifacts.
func WithMaxTotalArtifactBytes(n int64) ArtifactOption {
	return func(s *ArtifactStore) {
		if n > 0 {
			s.maxTotalBytes = n
		}
	}
}

// PutArtifactInput describes an artifact payload to store on disk and index in SQLite.
type PutArtifactInput struct {
	ID        string
	Kind      string
	Content   []byte
	MimeType  string
	Extension string
	Metadata  map[string]any
}

// ArtifactStore stores artifact payloads safely beneath BaseDir with an index in SQLite.
type ArtifactStore struct {
	db               *sql.DB
	baseDir          string
	resolvedBaseDir  string
	maxArtifactBytes int64
	maxTotalBytes    int64
}

// NewArtifactStore creates an ArtifactStore rooted at baseDir and ensures baseDir exists.
func NewArtifactStore(db *sql.DB, baseDir string, opts ...ArtifactOption) (*ArtifactStore, error) {
	if strings.TrimSpace(baseDir) == "" {
		return nil, domain.NewValidationError("artifacts baseDir is required")
	}
	absBase, err := filepath.Abs(baseDir)
	if err != nil {
		return nil, fmt.Errorf("resolve artifacts baseDir %q: %w", baseDir, err)
	}
	if err := os.MkdirAll(absBase, 0o750); err != nil {
		return nil, fmt.Errorf("create artifacts dir %q: %w", absBase, err)
	}
	resolvedBase, err := filepath.EvalSymlinks(absBase)
	if err != nil {
		resolvedBase = absBase
	}

	s := &ArtifactStore{
		db:               db,
		baseDir:          absBase,
		resolvedBaseDir:  resolvedBase,
		maxArtifactBytes: DefaultMaxArtifactBytes,
		maxTotalBytes:    DefaultMaxTotalArtifactBytes,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s, nil
}

// BaseDir returns the normalized absolute directory containing artifacts.
func (s *ArtifactStore) BaseDir() string {
	return s.baseDir
}

// Put writes an artifact atomically under BaseDir/<kind>/<id><ext> and indexes it in SQLite.
func (s *ArtifactStore) Put(ctx context.Context, input PutArtifactInput) (domain.ArtifactRecord, error) {
	artifactID := strings.TrimSpace(input.ID)
	if artifactID == "" {
		artifactID = "art_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:20]
	}
	if err := validateArtifactID(artifactID); err != nil {
		return domain.ArtifactRecord{}, err
	}

	kind := strings.TrimSpace(input.Kind)
	if kind == "" {
		kind = "other"
	}
	if !safeArtifactKindRe.MatchString(kind) {
		return domain.ArtifactRecord{}, domain.NewValidationError("invalid artifact kind %q", input.Kind)
	}

	size := int64(len(input.Content))
	if size > s.maxArtifactBytes {
		return domain.ArtifactRecord{}, domain.NewValidationError(
			"artifact %q exceeds maxArtifactBytes (%d > %d)",
			artifactID,
			size,
			s.maxArtifactBytes,
		)
	}

	var currentTotal int64
	if err := s.db.QueryRowContext(
		ctx,
		"SELECT COALESCE(SUM(byte_size), 0) FROM artifacts WHERE id != ?",
		artifactID,
	).Scan(&currentTotal); err != nil {
		return domain.ArtifactRecord{}, fmt.Errorf("sum artifact bytes: %w", err)
	}
	if currentTotal+size > s.maxTotalBytes {
		targetMax := s.maxTotalBytes - size
		if targetMax < 0 {
			targetMax = 0
		}
		_, _, _ = s.Prune(ctx, 0, targetMax)
		if err := s.db.QueryRowContext(
			ctx,
			"SELECT COALESCE(SUM(byte_size), 0) FROM artifacts WHERE id != ?",
			artifactID,
		).Scan(&currentTotal); err != nil {
			return domain.ArtifactRecord{}, fmt.Errorf("sum artifact bytes after prune: %w", err)
		}
	}
	if currentTotal+size > s.maxTotalBytes {
		return domain.ArtifactRecord{}, domain.NewValidationError(
			"artifact store exceeds maxTotalBytes (%d > %d)",
			currentTotal+size,
			s.maxTotalBytes,
		)
	}

	defaultExt := extByKind[kind]
	if defaultExt == "" {
		defaultExt = ".bin"
	}
	ext := sanitizeExtension(input.Extension, defaultExt)
	mimeType := strings.TrimSpace(input.MimeType)
	if mimeType == "" {
		if m, ok := mimeByExt[ext]; ok {
			mimeType = m
		} else {
			mimeType = "application/octet-stream"
		}
	}

	relPath := filepath.ToSlash(filepath.Join(kind, artifactID+ext))
	fullPath, err := s.safeJoin(relPath)
	if err != nil {
		return domain.ArtifactRecord{}, err
	}

	if err := os.MkdirAll(filepath.Dir(fullPath), 0o750); err != nil {
		return domain.ArtifactRecord{}, fmt.Errorf("create artifact subdir: %w", err)
	}

	if err := writeAtomicFile(fullPath, input.Content); err != nil {
		return domain.ArtifactRecord{}, fmt.Errorf("write artifact file: %w", err)
	}

	sum := sha256.Sum256(input.Content)
	shaHex := hex.EncodeToString(sum[:])
	meta := input.Metadata
	if meta == nil {
		meta = map[string]any{}
	}
	metaJSON, err := json.Marshal(meta)
	if err != nil {
		return domain.ArtifactRecord{}, fmt.Errorf("marshal artifact metadata: %w", err)
	}

	createdAt := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = s.db.ExecContext(
		ctx,
		`INSERT INTO artifacts (id, kind, mime_type, relative_path, byte_size, sha256, metadata, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
		   kind = excluded.kind,
		   mime_type = excluded.mime_type,
		   relative_path = excluded.relative_path,
		   byte_size = excluded.byte_size,
		   sha256 = excluded.sha256,
		   metadata = excluded.metadata`,
		artifactID,
		kind,
		mimeType,
		relPath,
		size,
		shaHex,
		string(metaJSON),
		createdAt,
	)
	if err != nil {
		return domain.ArtifactRecord{}, fmt.Errorf("index artifact: %w", err)
	}

	return domain.ArtifactRecord{
		ID:           artifactID,
		Kind:         kind,
		MimeType:     mimeType,
		RelativePath: relPath,
		ByteSize:     size,
		SHA256:       shaHex,
		Metadata:     meta,
		CreatedAt:    createdAt,
	}, nil
}

// GetRecord returns the DB index metadata for artifactID, or nil if not found.
func (s *ArtifactStore) GetRecord(ctx context.Context, artifactID string) (*domain.ArtifactRecord, error) {
	if err := validateArtifactID(artifactID); err != nil {
		return nil, err
	}

	var rec domain.ArtifactRecord
	var metaRaw string
	err := s.db.QueryRowContext(
		ctx,
		`SELECT id, kind, mime_type, relative_path, byte_size, sha256, metadata, created_at
		 FROM artifacts WHERE id = ?`,
		artifactID,
	).Scan(
		&rec.ID,
		&rec.Kind,
		&rec.MimeType,
		&rec.RelativePath,
		&rec.ByteSize,
		&rec.SHA256,
		&metaRaw,
		&rec.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("query artifact %q: %w", artifactID, err)
	}

	rec.Metadata = map[string]any{}
	if metaRaw != "" {
		_ = json.Unmarshal([]byte(metaRaw), &rec.Metadata)
	}
	return &rec, nil
}

// ResolvePath verifies that the indexed relativePath stays strictly within BaseDir and returns the safe path.
func (s *ArtifactStore) ResolvePath(ctx context.Context, artifactID string) (string, *domain.ArtifactRecord, error) {
	rec, err := s.GetRecord(ctx, artifactID)
	if err != nil {
		return "", nil, err
	}
	if rec == nil {
		return "", nil, domain.NewNotFoundError("artifact %q not found", artifactID)
	}
	fullPath, err := s.safeJoin(rec.RelativePath)
	if err != nil {
		return "", nil, err
	}
	return fullPath, rec, nil
}

// Read returns the raw bytes and metadata record for artifactID.
func (s *ArtifactStore) Read(ctx context.Context, artifactID string) ([]byte, *domain.ArtifactRecord, error) {
	fullPath, rec, err := s.ResolvePath(ctx, artifactID)
	if err != nil {
		return nil, nil, err
	}
	data, err := os.ReadFile(fullPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil, domain.NewNotFoundError("artifact %q payload not found", artifactID)
		}
		return nil, nil, fmt.Errorf("read artifact %q: %w", artifactID, err)
	}
	return data, rec, nil
}

// Prune removes expired artifacts (when maxAge > 0) and oldest evictable artifacts
// until total bytes fit within targetMaxBytes (when targetMaxBytes >= 0).
// logo_thumbnail entries are preserved.
func (s *ArtifactStore) Prune(ctx context.Context, maxAge time.Duration, targetMaxBytes int64) (int, int64, error) {
	rows, err := s.db.QueryContext(
		ctx,
		`SELECT id, kind, byte_size, created_at
		 FROM artifacts
		 ORDER BY created_at ASC, id ASC`,
	)
	if err != nil {
		return 0, 0, fmt.Errorf("query artifacts for prune: %w", err)
	}
	type candidate struct {
		id        string
		kind      string
		byteSize  int64
		createdAt string
	}
	var all []candidate
	var totalBytes int64
	for rows.Next() {
		var c candidate
		if scanErr := rows.Scan(&c.id, &c.kind, &c.byteSize, &c.createdAt); scanErr != nil {
			_ = rows.Close()
			return 0, 0, fmt.Errorf("scan artifact for prune: %w", scanErr)
		}
		all = append(all, c)
		totalBytes += c.byteSize
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return 0, 0, err
	}

	var cutoff time.Time
	if maxAge > 0 {
		cutoff = time.Now().UTC().Add(-maxAge)
	}
	deletedCount := 0
	var reclaimedBytes int64
	for _, c := range all {
		if c.kind == "logo_thumbnail" {
			continue
		}
		expired := false
		if maxAge > 0 {
			parsed, parseErr := time.Parse(time.RFC3339Nano, c.createdAt)
			if parseErr != nil {
				parsed, parseErr = time.Parse(time.RFC3339, c.createdAt)
			}
			if parseErr == nil && parsed.Before(cutoff) {
				expired = true
			}
		}
		overBudget := targetMaxBytes >= 0 && totalBytes > targetMaxBytes
		if !expired && !overBudget {
			continue
		}
		deleted, delErr := s.Delete(ctx, c.id)
		if delErr != nil || !deleted {
			continue
		}
		deletedCount++
		reclaimedBytes += c.byteSize
		totalBytes -= c.byteSize
		if totalBytes < 0 {
			totalBytes = 0
		}
	}
	return deletedCount, reclaimedBytes, nil
}

// Delete removes the artifact file and its SQLite index entry.
func (s *ArtifactStore) Delete(ctx context.Context, artifactID string) (bool, error) {
	fullPath, _, err := s.ResolvePath(ctx, artifactID)
	if err != nil {
		var nf *domain.NotFoundError
		if errors.As(err, &nf) {
			return false, nil
		}
		return false, err
	}
	if err := os.Remove(fullPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return false, fmt.Errorf("remove artifact file %q: %w", artifactID, err)
	}
	res, err := s.db.ExecContext(ctx, "DELETE FROM artifacts WHERE id = ?", artifactID)
	if err != nil {
		return false, fmt.Errorf("delete artifact record %q: %w", artifactID, err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// List returns indexed artifacts ordered newest first, optionally filtered by kind.
func (s *ArtifactStore) List(ctx context.Context, kind string) ([]domain.ArtifactRecord, error) {
	var rows *sql.Rows
	var err error
	if kind != "" {
		rows, err = s.db.QueryContext(
			ctx,
			`SELECT id, kind, mime_type, relative_path, byte_size, sha256, metadata, created_at
			 FROM artifacts WHERE kind = ? ORDER BY created_at DESC`,
			kind,
		)
	} else {
		rows, err = s.db.QueryContext(
			ctx,
			`SELECT id, kind, mime_type, relative_path, byte_size, sha256, metadata, created_at
			 FROM artifacts ORDER BY created_at DESC`,
		)
	}
	if err != nil {
		return nil, fmt.Errorf("list artifacts: %w", err)
	}
	defer rows.Close()

	out := []domain.ArtifactRecord{}
	for rows.Next() {
		var rec domain.ArtifactRecord
		var metaRaw string
		if err := rows.Scan(
			&rec.ID,
			&rec.Kind,
			&rec.MimeType,
			&rec.RelativePath,
			&rec.ByteSize,
			&rec.SHA256,
			&metaRaw,
			&rec.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan artifact: %w", err)
		}
		rec.Metadata = map[string]any{}
		if metaRaw != "" {
			_ = json.Unmarshal([]byte(metaRaw), &rec.Metadata)
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// SafeRelativePath validates any caller-supplied relative path against traversal escapes.
func (s *ArtifactStore) SafeRelativePath(relativePath string) (string, error) {
	return s.safeJoin(relativePath)
}

func (s *ArtifactStore) safeJoin(relativePath string) (string, error) {
	if relativePath == "" || strings.ContainsRune(relativePath, '\x00') {
		return "", domain.NewValidationError("artifact path is invalid")
	}
	if filepath.IsAbs(relativePath) || strings.HasPrefix(relativePath, "/") || strings.HasPrefix(relativePath, "\\") {
		return "", domain.NewValidationError("artifact path escapes base directory: %q", relativePath)
	}
	// Reject explicit Windows drive prefixes or parent traversal segments regardless of OS.
	norm := strings.ReplaceAll(relativePath, "\\", "/")
	for _, seg := range strings.Split(norm, "/") {
		if seg == ".." {
			return "", domain.NewValidationError("artifact path escapes base directory: %q", relativePath)
		}
	}

	cleaned := filepath.Clean(filepath.FromSlash(norm))
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) {
		return "", domain.NewValidationError("artifact path escapes base directory: %q", relativePath)
	}

	full := filepath.Join(s.baseDir, cleaned)
	rel, err := filepath.Rel(s.baseDir, full)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", domain.NewValidationError("artifact path escapes base directory: %q", relativePath)
	}

	// If parent or target already exists on disk, verify symlink resolution stays inside resolvedBaseDir.
	if err := s.verifySymlinkContainment(full); err != nil {
		return "", err
	}
	return full, nil
}

func (s *ArtifactStore) verifySymlinkContainment(target string) error {
	// Walk upward until an existing path is found, then EvalSymlinks and ensure inside resolvedBaseDir.
	probe := target
	for {
		if _, err := os.Lstat(probe); err == nil {
			resolved, err := filepath.EvalSymlinks(probe)
			if err != nil {
				return domain.NewValidationError("artifact path cannot be resolved: %v", err)
			}
			rel, err := filepath.Rel(s.resolvedBaseDir, resolved)
			if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
				return domain.NewValidationError("artifact symlink escapes base directory")
			}
			return nil
		}
		parent := filepath.Dir(probe)
		if parent == probe {
			return nil
		}
		probe = parent
	}
}

func validateArtifactID(artifactID string) error {
	if !safeArtifactIDRe.MatchString(artifactID) || strings.Contains(artifactID, "..") {
		return domain.NewValidationError("invalid artifactId %q", artifactID)
	}
	return nil
}

func sanitizeExtension(ext string, fallback string) string {
	ext = strings.TrimSpace(ext)
	if ext == "" {
		return fallback
	}
	if !strings.HasPrefix(ext, ".") {
		ext = "." + ext
	}
	ext = strings.ToLower(ext)
	if safeExtensionRe.MatchString(ext) {
		return ext
	}
	return fallback
}

func writeAtomicFile(destPath string, content []byte) error {
	dir := filepath.Dir(destPath)
	tmp, err := os.CreateTemp(dir, ".art-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()

	if _, err := tmp.Write(content); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, destPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}
