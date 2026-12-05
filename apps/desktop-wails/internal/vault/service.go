package vault

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"golang.org/x/crypto/scrypt"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/execution"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

var _ domain.VaultService = (*Service)(nil)

const (
	vaultFileFormat   = "botvis-vault-file-v1"
	exportEnvelopeFmt = "botvis-vault-enc-v1"
	scryptN           = 16384
	scryptR           = 8
	scryptP           = 1
	scryptKeyLen      = 32
	gcmNonceSize      = 12
	gcmTagSize        = 16
	masterKeyFileName = ".master.key"
	keychainMasterRef = "keychain://botvis/vault/master-key"
)

var validSecretKinds = map[string]bool{
	"api_key":    true,
	"password":   true,
	"token":      true,
	"ssh_key":    true,
	"env_bundle": true,
	"other":      true,
}

var validSecretScopes = map[string]bool{
	"global":  true,
	"bot":     true,
	"project": true,
}

var secretKeyRe = regexp.MustCompile(`^[A-Za-z0-9._/@:-]{1,128}$`)

// Options configures the encrypted Secret Vault service.
type Options struct {
	VaultPath        string
	MasterKey        string
	MasterPassphrase string
	Keychain         *execution.KeychainStore
	UseKeychain      bool
	Clock            func() time.Time
}

// ResolvedSecret holds an ephemeral decrypted secret value and an output redactor.
type ResolvedSecret struct {
	Metadata domain.SecretMetadata
	Value    string
	redactor *execution.SecretRedactor
}

// Redact replaces the resolved plaintext value with [REDACTED:<key>] and scrubs other known patterns.
func (r ResolvedSecret) Redact(text string) string {
	out := text
	if r.Value != "" {
		out = strings.ReplaceAll(out, r.Value, "[REDACTED:"+r.Metadata.Key+"]")
	}
	red := r.redactor
	if red == nil {
		red = execution.NewSecretRedactor()
	}
	scrubbed, _ := red.RedactString(out)
	return scrubbed
}

type encryptedEntry struct {
	IVBase64         string `json:"ivBase64"`
	AuthTagBase64    string `json:"authTagBase64"`
	CiphertextBase64 string `json:"ciphertextBase64"`
	UpdatedAt        string `json:"updatedAt"`
}

type vaultFile struct {
	Format    string                    `json:"format"`
	UpdatedAt string                    `json:"updatedAt"`
	Entries   map[string]encryptedEntry `json:"entries"`
}

type exportEntryPayload struct {
	Key             string   `json:"key"`
	Label           string   `json:"label"`
	Kind            string   `json:"kind"`
	Scope           string   `json:"scope"`
	BotID           *string  `json:"botId"`
	ProjectID       *string  `json:"projectId"`
	AllowedBotIDs   []string `json:"allowedBotIds"`
	AllowedSkillIDs []string `json:"allowedSkillIds"`
	RequireApproval bool     `json:"requireApproval"`
	Value           string   `json:"value"`
}

type exportPayload struct {
	Version int                  `json:"version"`
	Secrets []exportEntryPayload `json:"secrets"`
}

// Service implements domain.VaultService using an independent AES-256-GCM encrypted vault file
// and SQLite metadata/access audit tables.
type Service struct {
	st        *store.Store
	vaultPath string
	masterKey []byte
	keychain  *execution.KeychainStore
	useKC     bool
	passphrase string
	explicitKey string
	redactor  *execution.SecretRedactor
	now       func() time.Time
	mu        sync.Mutex
}

// NewService constructs a Secret Vault service.
func NewService(st *store.Store, opts Options) *Service {
	vaultPath := strings.TrimSpace(opts.VaultPath)
	if vaultPath == "" && st != nil && st.DataDir() != "" {
		vaultPath = filepath.Join(st.DataDir(), "vault", "secrets.vault.enc")
	}
	clock := opts.Clock
	if clock == nil {
		clock = func() time.Time { return time.Now().UTC() }
	}
	return &Service{
		st:          st,
		vaultPath:   vaultPath,
		keychain:    opts.Keychain,
		useKC:       opts.UseKeychain,
		passphrase:  opts.MasterPassphrase,
		explicitKey: strings.TrimSpace(opts.MasterKey),
		redactor:    execution.NewSecretRedactor(),
		now:         clock,
	}
}

// VaultPath returns the configured encrypted vault file path.
func (s *Service) VaultPath() string {
	return s.vaultPath
}

// IsInitialized reports whether the encrypted vault file exists on disk.
func (s *Service) IsInitialized() bool {
	if s.vaultPath == "" {
		return false
	}
	st, err := os.Stat(s.vaultPath)
	return err == nil && !st.IsDir()
}

// ListSecrets returns non-sensitive metadata for matching secrets (never plaintext values).
func (s *Service) ListSecrets(ctx context.Context, filter domain.SecretFilter) ([]domain.SecretMetadata, error) {
	var clauses []string
	var args []any
	if sc := strings.TrimSpace(filter.Scope); sc != "" {
		clauses = append(clauses, "scope = ?")
		args = append(args, sc)
	}
	if bid := strings.TrimSpace(filter.BotID); bid != "" {
		clauses = append(clauses, "(bot_id = ? OR scope = 'global')")
		args = append(args, bid)
	}
	if pid := strings.TrimSpace(filter.ProjectID); pid != "" {
		clauses = append(clauses, "(project_id = ? OR scope = 'global')")
		args = append(args, pid)
	}

	q := `SELECT id, key, secret_ref, label, kind, scope, bot_id, project_id,
		allowed_bot_ids, allowed_skill_ids, require_approval, created_at, updated_at, last_used_at
		FROM secret_metadata`
	if len(clauses) > 0 {
		q += " WHERE " + strings.Join(clauses, " AND ")
	}
	q += " ORDER BY key ASC"

	rows, err := s.st.DB().QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("list secrets: %w", err)
	}
	defer rows.Close()

	out := []domain.SecretMetadata{}
	for rows.Next() {
		m, err := scanSecretMetadata(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// CreateSecret encrypts input.Value into secrets.vault.enc and stores metadata in SQLite.
func (s *Service) CreateSecret(ctx context.Context, input domain.CreateSecretInput) (domain.SecretMetadata, error) {
	key := normalizeSecretKey(input.Key)
	if key == "" || !secretKeyRe.MatchString(key) {
		return domain.SecretMetadata{}, domain.NewValidationError("invalid secret key %q", input.Key)
	}
	if input.Value == "" {
		return domain.SecretMetadata{}, domain.NewValidationError("secret value is required")
	}

	kind := strings.TrimSpace(input.Kind)
	if kind == "" {
		kind = inferSecretKind(key)
	}
	if !validSecretKinds[kind] {
		return domain.SecretMetadata{}, domain.NewValidationError("invalid secret kind %q", kind)
	}

	scope := strings.TrimSpace(input.Scope)
	if scope == "" {
		if input.ProjectID != nil && strings.TrimSpace(*input.ProjectID) != "" {
			scope = "project"
		} else if input.BotID != nil && strings.TrimSpace(*input.BotID) != "" {
			scope = "bot"
		} else {
			scope = "global"
		}
	}
	if !validSecretScopes[scope] {
		return domain.SecretMetadata{}, domain.NewValidationError("invalid secret scope %q", scope)
	}
	if scope == "bot" && (input.BotID == nil || strings.TrimSpace(*input.BotID) == "") {
		return domain.SecretMetadata{}, domain.NewValidationError("botId is required when scope is 'bot'")
	}
	if scope == "project" && (input.ProjectID == nil || strings.TrimSpace(*input.ProjectID) == "") {
		return domain.SecretMetadata{}, domain.NewValidationError("projectId is required when scope is 'project'")
	}

	label := strings.TrimSpace(input.Label)
	if label == "" {
		label = key
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if existing, err := s.getMetadataByKey(ctx, key); err != nil {
		return domain.SecretMetadata{}, err
	} else if existing != nil {
		return domain.SecretMetadata{}, domain.NewConflictError("secret with key %q already exists", key)
	}

	nowISO := s.now().UTC().Format(time.RFC3339Nano)
	meta := domain.SecretMetadata{
		ID:              newID("sec"),
		Key:             key,
		SecretRef:       "secret://" + key,
		Label:           label,
		Kind:            kind,
		Scope:           scope,
		BotID:           cleanPtr(input.BotID),
		ProjectID:       cleanPtr(input.ProjectID),
		AllowedBotIDs:   nonNilSlice(input.AllowedBotIDs),
		AllowedSkillIDs: nonNilSlice(input.AllowedSkillIDs),
		RequireApproval: input.RequireApproval,
		CreatedAt:       nowISO,
		UpdatedAt:       nowISO,
		LastUsedAt:      nil,
	}

	if err := s.putEncryptedEntryLocked(ctx, key, input.Value, nowISO); err != nil {
		return domain.SecretMetadata{}, err
	}

	if err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		if err := upsertSecretMetadataTx(ctx, tx, meta); err != nil {
			return err
		}
		return insertAccessLogTx(ctx, tx, domain.SecretAccessLog{
			ID:        newID("sal"),
			SecretID:  meta.ID,
			SecretKey: meta.Key,
			Action:    "create",
			BotID:     meta.BotID,
			ProjectID: meta.ProjectID,
			Actor:     "local-user",
			Allowed:   true,
			CreatedAt: nowISO,
		})
	}); err != nil {
		_ = s.deleteEncryptedEntryLocked(ctx, key)
		return domain.SecretMetadata{}, err
	}

	return meta, nil
}

// UpdateSecret updates secret metadata and optionally re-encrypts a new secret value.
func (s *Service) UpdateSecret(ctx context.Context, secretID string, input domain.UpdateSecretInput) (domain.SecretMetadata, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	cur, err := s.getMetadataByID(ctx, secretID)
	if err != nil {
		return domain.SecretMetadata{}, err
	}
	if cur == nil {
		return domain.SecretMetadata{}, domain.NewNotFoundError("secret %q not found", secretID)
	}

	updated := *cur
	if input.Label != nil {
		if v := strings.TrimSpace(*input.Label); v != "" {
			updated.Label = v
		}
	}
	if input.Kind != nil {
		k := strings.TrimSpace(*input.Kind)
		if !validSecretKinds[k] {
			return domain.SecretMetadata{}, domain.NewValidationError("invalid secret kind %q", k)
		}
		updated.Kind = k
	}
	if input.Scope != nil {
		sc := strings.TrimSpace(*input.Scope)
		if !validSecretScopes[sc] {
			return domain.SecretMetadata{}, domain.NewValidationError("invalid secret scope %q", sc)
		}
		updated.Scope = sc
	}
	if input.BotID != nil {
		updated.BotID = cleanPtr(input.BotID)
	}
	if input.ProjectID != nil {
		updated.ProjectID = cleanPtr(input.ProjectID)
	}
	if input.AllowedBotIDs != nil {
		updated.AllowedBotIDs = nonNilSlice(input.AllowedBotIDs)
	}
	if input.AllowedSkillIDs != nil {
		updated.AllowedSkillIDs = nonNilSlice(input.AllowedSkillIDs)
	}
	if input.RequireApproval != nil {
		updated.RequireApproval = *input.RequireApproval
	}

	nowISO := s.now().UTC().Format(time.RFC3339Nano)
	updated.UpdatedAt = nowISO

	if input.Value != nil && *input.Value != "" {
		if err := s.putEncryptedEntryLocked(ctx, updated.Key, *input.Value, nowISO); err != nil {
			return domain.SecretMetadata{}, err
		}
	}

	if err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		if err := upsertSecretMetadataTx(ctx, tx, updated); err != nil {
			return err
		}
		return insertAccessLogTx(ctx, tx, domain.SecretAccessLog{
			ID:        newID("sal"),
			SecretID:  updated.ID,
			SecretKey: updated.Key,
			Action:    "update",
			BotID:     updated.BotID,
			ProjectID: updated.ProjectID,
			Actor:     "local-user",
			Allowed:   true,
			CreatedAt: nowISO,
		})
	}); err != nil {
		return domain.SecretMetadata{}, err
	}

	return updated, nil
}

// DeleteSecret removes both the encrypted ciphertext entry and SQLite metadata.
func (s *Service) DeleteSecret(ctx context.Context, secretID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	cur, err := s.getMetadataByID(ctx, secretID)
	if err != nil {
		return err
	}
	if cur == nil {
		return domain.NewNotFoundError("secret %q not found", secretID)
	}

	nowISO := s.now().UTC().Format(time.RFC3339Nano)
	if err := s.deleteEncryptedEntryLocked(ctx, cur.Key); err != nil {
		return err
	}

	return s.st.InTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM secret_metadata WHERE id = ?", secretID); err != nil {
			return fmt.Errorf("delete secret metadata: %w", err)
		}
		return insertAccessLogTx(ctx, tx, domain.SecretAccessLog{
			ID:        newID("sal"),
			SecretID:  cur.ID,
			SecretKey: cur.Key,
			Action:    "delete",
			BotID:     cur.BotID,
			ProjectID: cur.ProjectID,
			Actor:     "local-user",
			Allowed:   true,
			CreatedAt: nowISO,
		})
	})
}

// ResolveSecret performs Just-In-Time ephemeral secret resolution with scope, Bot/Skill ACL,
// approval gate verification, access audit logging, and an output redactor.
func (s *Service) ResolveSecret(ctx context.Context, input domain.ResolveSecretInput) (ResolvedSecret, error) {
	key := normalizeSecretKey(input.SecretRef)
	if key == "" {
		return ResolvedSecret{}, domain.NewValidationError("secretRef is required")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	meta, err := s.getMetadataByKey(ctx, key)
	if err != nil {
		return ResolvedSecret{}, err
	}
	if meta == nil {
		return ResolvedSecret{}, domain.NewNotFoundError("secret %q not found", input.SecretRef)
	}

	actor := strings.TrimSpace(input.Actor)
	if actor == "" {
		actor = "runtime"
	}
	nowISO := s.now().UTC().Format(time.RFC3339Nano)

	deny := func(reason string) (ResolvedSecret, error) {
		r := reason
		_ = insertAccessLogDB(ctx, s.st.DB(), domain.SecretAccessLog{
			ID:        newID("sal"),
			SecretID:  meta.ID,
			SecretKey: meta.Key,
			Action:    "deny",
			BotID:     input.BotID,
			SkillID:   input.SkillID,
			ProjectID: input.ProjectID,
			TaskID:    input.TaskID,
			RunID:     input.RunID,
			Actor:     actor,
			Allowed:   false,
			Reason:    &r,
			CreatedAt: nowISO,
		})
		return ResolvedSecret{}, domain.NewForbiddenError("secret access denied: %s", reason)
	}

	// Scope checks
	if meta.Scope == "bot" && meta.BotID != nil && *meta.BotID != "" {
		if input.BotID == nil || *input.BotID != *meta.BotID {
			return deny(fmt.Sprintf("secret %q is scoped to bot %s", meta.Key, *meta.BotID))
		}
	}
	if meta.Scope == "project" && meta.ProjectID != nil && *meta.ProjectID != "" {
		if input.ProjectID == nil || *input.ProjectID != *meta.ProjectID {
			return deny(fmt.Sprintf("secret %q is scoped to project %s", meta.Key, *meta.ProjectID))
		}
	}

	// Whitelist checks
	if len(meta.AllowedBotIDs) > 0 {
		if input.BotID == nil || !containsStr(meta.AllowedBotIDs, *input.BotID) {
			return deny(fmt.Sprintf("bot not in allowedBotIds for secret %q", meta.Key))
		}
	}
	if len(meta.AllowedSkillIDs) > 0 {
		if input.SkillID == nil || !containsStr(meta.AllowedSkillIDs, *input.SkillID) {
			return deny(fmt.Sprintf("skill not in allowedSkillIds for secret %q", meta.Key))
		}
	}

	// Approval check
	if meta.RequireApproval && !input.Approved {
		return deny(fmt.Sprintf("secret %q requires explicit approval before runtime resolution", meta.Key))
	}

	val, found, err := s.getEncryptedEntryLocked(ctx, meta.Key)
	if err != nil {
		return ResolvedSecret{}, err
	}
	if !found {
		return ResolvedSecret{}, domain.NewNotFoundError("encrypted payload for secret %q missing in vault", meta.Key)
	}

	meta.LastUsedAt = &nowISO
	_, _ = s.st.DB().ExecContext(ctx, "UPDATE secret_metadata SET last_used_at = ? WHERE id = ?", nowISO, meta.ID)
	_ = insertAccessLogDB(ctx, s.st.DB(), domain.SecretAccessLog{
		ID:        newID("sal"),
		SecretID:  meta.ID,
		SecretKey: meta.Key,
		Action:    "resolve",
		BotID:     input.BotID,
		SkillID:   input.SkillID,
		ProjectID: input.ProjectID,
		TaskID:    input.TaskID,
		RunID:     input.RunID,
		Actor:     actor,
		Allowed:   true,
		CreatedAt: nowISO,
	})

	return ResolvedSecret{
		Metadata: *meta,
		Value:    val,
		redactor: s.redactor,
	}, nil
}

// ListSecretAccessLogs returns immutable secret access logs (filtered by secretID if non-empty).
func (s *Service) ListSecretAccessLogs(ctx context.Context, secretID string, limit int) ([]domain.SecretAccessLog, error) {
	if limit <= 0 {
		limit = 200
	}
	var rows *sql.Rows
	var err error
	if strings.TrimSpace(secretID) != "" {
		rows, err = s.st.DB().QueryContext(
			ctx,
			`SELECT id, secret_id, secret_key, action, bot_id, skill_id, project_id, task_id, run_id,
			        actor, allowed, reason, created_at
			 FROM secret_access_logs
			 WHERE secret_id = ?
			 ORDER BY created_at DESC LIMIT ?`,
			strings.TrimSpace(secretID),
			limit,
		)
	} else {
		rows, err = s.st.DB().QueryContext(
			ctx,
			`SELECT id, secret_id, secret_key, action, bot_id, skill_id, project_id, task_id, run_id,
			        actor, allowed, reason, created_at
			 FROM secret_access_logs
			 ORDER BY created_at DESC LIMIT ?`,
			limit,
		)
	}
	if err != nil {
		return nil, fmt.Errorf("list secret access logs: %w", err)
	}
	defer rows.Close()

	out := []domain.SecretAccessLog{}
	for rows.Next() {
		var l domain.SecretAccessLog
		var botID, skillID, projID, taskID, runID, reason sql.NullString
		var allowed int
		if err := rows.Scan(
			&l.ID, &l.SecretID, &l.SecretKey, &l.Action, &botID, &skillID, &projID, &taskID, &runID,
			&l.Actor, &allowed, &reason, &l.CreatedAt,
		); err != nil {
			return nil, err
		}
		l.BotID = nullStrToPtr(botID)
		l.SkillID = nullStrToPtr(skillID)
		l.ProjectID = nullStrToPtr(projID)
		l.TaskID = nullStrToPtr(taskID)
		l.RunID = nullStrToPtr(runID)
		l.Reason = nullStrToPtr(reason)
		l.Allowed = allowed != 0
		out = append(out, l)
	}
	return out, rows.Err()
}

// ExportVault encrypts all vault secrets into a portable passphrase-protected .botvis-vault.enc envelope
// using scrypt (N=16384, r=8, p=1, keyLen=32) + AES-256-GCM.
func (s *Service) ExportVault(ctx context.Context, passphrase string) (domain.ExportVaultResult, error) {
	if len(strings.TrimSpace(passphrase)) < 4 {
		return domain.ExportVaultResult{}, domain.NewValidationError("export passphrase must be at least 4 characters")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	metas, err := s.ListSecrets(ctx, domain.SecretFilter{})
	if err != nil {
		return domain.ExportVaultResult{}, err
	}

	items := make([]exportEntryPayload, 0, len(metas))
	for _, m := range metas {
		val, ok, err := s.getEncryptedEntryLocked(ctx, m.Key)
		if err != nil {
			return domain.ExportVaultResult{}, err
		}
		if !ok {
			continue
		}
		items = append(items, exportEntryPayload{
			Key:             m.Key,
			Label:           m.Label,
			Kind:            m.Kind,
			Scope:           m.Scope,
			BotID:           m.BotID,
			ProjectID:       m.ProjectID,
			AllowedBotIDs:   nonNilSlice(m.AllowedBotIDs),
			AllowedSkillIDs: nonNilSlice(m.AllowedSkillIDs),
			RequireApproval: m.RequireApproval,
			Value:           val,
		})
	}

	plainBytes, err := json.Marshal(exportPayload{Version: 1, Secrets: items})
	if err != nil {
		return domain.ExportVaultResult{}, err
	}

	salt := make([]byte, 16)
	if _, err := io.ReadFull(rand.Reader, salt); err != nil {
		return domain.ExportVaultResult{}, err
	}
	derivedKey, err := scrypt.Key([]byte(passphrase), salt, scryptN, scryptR, scryptP, scryptKeyLen)
	if err != nil {
		return domain.ExportVaultResult{}, fmt.Errorf("derive export key: %w", err)
	}

	iv, tag, ciphertext, err := encryptAESGCM(derivedKey, plainBytes, nil)
	if err != nil {
		return domain.ExportVaultResult{}, err
	}

	now := s.now().UTC()
	nowISO := now.Format(time.RFC3339Nano)
	envelope := domain.VaultExportEnvelope{
		Format: exportEnvelopeFmt,
		KDF:    "scrypt",
		KDFParams: domain.VaultKDFParams{
			N:      scryptN,
			R:      scryptR,
			P:      scryptP,
			KeyLen: scryptKeyLen,
		},
		SaltBase64:       base64.StdEncoding.EncodeToString(salt),
		IVBase64:         base64.StdEncoding.EncodeToString(iv),
		AuthTagBase64:    base64.StdEncoding.EncodeToString(tag),
		CiphertextBase64: base64.StdEncoding.EncodeToString(ciphertext),
		ExportedAt:       nowISO,
		SecretCount:      len(items),
	}

	_ = insertAccessLogDB(ctx, s.st.DB(), domain.SecretAccessLog{
		ID:        newID("sal"),
		SecretID:  "vault",
		SecretKey: "*",
		Action:    "export",
		Actor:     "local-user",
		Allowed:   true,
		Reason:    strPtr(fmt.Sprintf("exported %d secrets", len(items))),
		CreatedAt: nowISO,
	})

	filename := fmt.Sprintf("botvis-vault-%s.botvis-vault.enc", now.Format("20060102-150405"))
	return domain.ExportVaultResult{
		Filename: filename,
		Envelope: envelope,
	}, nil
}

// PreviewImportVault decodes a .botvis-vault.enc envelope or .env payload and computes conflicts
// without modifying the vault or database.
func (s *Service) PreviewImportVault(ctx context.Context, input domain.ImportVaultInput) (domain.VaultImportPreview, error) {
	entries, format, warnings, err := parseImportEntries(input)
	if err != nil {
		return domain.VaultImportPreview{}, err
	}

	strategy := normalizeStrategy(input.Strategy)
	existingMap, err := s.existingKeyMap(ctx)
	if err != nil {
		return domain.VaultImportPreview{}, err
	}

	planned, newCount, conflictCount := buildImportPlan(entries, existingMap, strategy)
	return domain.VaultImportPreview{
		Format:        format,
		Total:         len(planned),
		NewCount:      newCount,
		ConflictCount: conflictCount,
		Items:         planned,
		Warnings:      warnings,
	}, nil
}

// ImportVault decrypts/parses entries and re-encrypts them into the local Secret Vault according to strategy.
func (s *Service) ImportVault(ctx context.Context, input domain.ImportVaultInput) (domain.VaultImportResult, error) {
	entries, format, warnings, err := parseImportEntries(input)
	if err != nil {
		return domain.VaultImportResult{}, err
	}
	strategy := normalizeStrategy(input.Strategy)

	s.mu.Lock()
	defer s.mu.Unlock()

	existingMap, err := s.existingKeyMap(ctx)
	if err != nil {
		return domain.VaultImportResult{}, err
	}
	planned, _, _ := buildImportPlan(entries, existingMap, strategy)

	res := domain.VaultImportResult{
		Format:   format,
		Strategy: strategy,
		Items:    planned,
		Warnings: warnings,
	}

	nowISO := s.now().UTC().Format(time.RFC3339Nano)
	for i, item := range planned {
		src := entries[i]
		switch item.Action {
		case "skip":
			res.Skipped++
			continue
		case "overwrite":
			if item.ExistingSecretID == nil {
				continue
			}
			cur, err := s.getMetadataByID(ctx, *item.ExistingSecretID)
			if err != nil || cur == nil {
				continue
			}
			cur.Label = nonEmpty(src.Label, cur.Label)
			cur.Kind = nonEmpty(src.Kind, cur.Kind)
			cur.Scope = nonEmpty(src.Scope, cur.Scope)
			cur.UpdatedAt = nowISO
			if err := s.putEncryptedEntryLocked(ctx, cur.Key, src.Value, nowISO); err != nil {
				return domain.VaultImportResult{}, err
			}
			if err := s.st.InTx(ctx, func(tx *sql.Tx) error {
				if err := upsertSecretMetadataTx(ctx, tx, *cur); err != nil {
					return err
				}
				return insertAccessLogTx(ctx, tx, domain.SecretAccessLog{
					ID:        newID("sal"),
					SecretID:  cur.ID,
					SecretKey: cur.Key,
					Action:    "import",
					Actor:     "local-user",
					Allowed:   true,
					Reason:    strPtr("overwrite via " + format),
					CreatedAt: nowISO,
				})
			}); err != nil {
				return domain.VaultImportResult{}, err
			}
			res.Overwritten++
		case "create", "rename":
			targetKey := item.ResolvedKey
			meta := domain.SecretMetadata{
				ID:              newID("sec"),
				Key:             targetKey,
				SecretRef:       "secret://" + targetKey,
				Label:           nonEmpty(src.Label, targetKey),
				Kind:            nonEmpty(src.Kind, inferSecretKind(targetKey)),
				Scope:           nonEmpty(src.Scope, "global"),
				BotID:           src.BotID,
				ProjectID:       src.ProjectID,
				AllowedBotIDs:   nonNilSlice(src.AllowedBotIDs),
				AllowedSkillIDs: nonNilSlice(src.AllowedSkillIDs),
				RequireApproval: src.RequireApproval,
				CreatedAt:       nowISO,
				UpdatedAt:       nowISO,
			}
			if err := s.putEncryptedEntryLocked(ctx, targetKey, src.Value, nowISO); err != nil {
				return domain.VaultImportResult{}, err
			}
			if err := s.st.InTx(ctx, func(tx *sql.Tx) error {
				if err := upsertSecretMetadataTx(ctx, tx, meta); err != nil {
					return err
				}
				return insertAccessLogTx(ctx, tx, domain.SecretAccessLog{
					ID:        newID("sal"),
					SecretID:  meta.ID,
					SecretKey: meta.Key,
					Action:    "import",
					Actor:     "local-user",
					Allowed:   true,
					Reason:    strPtr(item.Action + " via " + format),
					CreatedAt: nowISO,
				})
			}); err != nil {
				return domain.VaultImportResult{}, err
			}
			if item.Action == "rename" {
				res.Renamed++
			} else {
				res.Imported++
			}
		}
	}

	return res, nil
}

// --- Master Key & Vault File Encryption ---

func (s *Service) ensureMasterKeyLocked(ctx context.Context) ([]byte, error) {
	if len(s.masterKey) == 32 {
		return s.masterKey, nil
	}

	// 1. Explicit option or environment variable
	if raw := firstNonEmpty(s.explicitKey, os.Getenv("BOTVIS_VAULT_MASTER_KEY")); raw != "" {
		s.masterKey = normalizeMasterKeyBytes(raw)
		return s.masterKey, nil
	}

	// 2. Explicit passphrase via scrypt
	if pass := strings.TrimSpace(s.passphrase); pass != "" {
		salt := sha256.Sum256([]byte("botvis-vault-local-salt:" + s.vaultPath))
		derived, err := scrypt.Key([]byte(pass), salt[:16], scryptN, scryptR, scryptP, scryptKeyLen)
		if err != nil {
			return nil, fmt.Errorf("derive master key from passphrase: %w", err)
		}
		s.masterKey = derived
		return s.masterKey, nil
	}

	// 3. OS Keychain (when enabled)
	if s.useKC && s.keychain != nil {
		if existing, ok, err := s.keychain.GetSecret(ctx, keychainMasterRef); err == nil && ok && existing != "" {
			s.masterKey = normalizeMasterKeyBytes(existing)
			return s.masterKey, nil
		}
		gen := make([]byte, 32)
		if _, err := io.ReadFull(rand.Reader, gen); err != nil {
			return nil, err
		}
		if err := s.keychain.SetSecret(ctx, keychainMasterRef, hex.EncodeToString(gen)); err == nil {
			s.masterKey = gen
			return s.masterKey, nil
		}
	}

	// 4. Local keyfile inside vault/ (0700 dir, 0600 file)
	if s.vaultPath == "" {
		gen := make([]byte, 32)
		if _, err := io.ReadFull(rand.Reader, gen); err != nil {
			return nil, err
		}
		s.masterKey = gen
		return s.masterKey, nil
	}

	vaultDir := filepath.Dir(s.vaultPath)
	if err := os.MkdirAll(vaultDir, 0o700); err != nil {
		return nil, fmt.Errorf("create vault dir: %w", err)
	}
	_ = os.Chmod(vaultDir, 0o700)

	keyFilePath := filepath.Join(vaultDir, masterKeyFileName)
	if raw, err := os.ReadFile(keyFilePath); err == nil {
		if trimmed := strings.TrimSpace(string(raw)); trimmed != "" {
			s.masterKey = normalizeMasterKeyBytes(trimmed)
			return s.masterKey, nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("read vault master keyfile: %w", err)
	}

	gen := make([]byte, 32)
	if _, err := io.ReadFull(rand.Reader, gen); err != nil {
		return nil, err
	}
	if err := os.WriteFile(keyFilePath, []byte(hex.EncodeToString(gen)+"\n"), 0o600); err != nil {
		return nil, fmt.Errorf("write vault master keyfile: %w", err)
	}
	_ = os.Chmod(keyFilePath, 0o600)
	s.masterKey = gen
	return s.masterKey, nil
}

func normalizeMasterKeyBytes(raw string) []byte {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) == 64 {
		if decoded, err := hex.DecodeString(trimmed); err == nil && len(decoded) == 32 {
			return decoded
		}
	}
	sum := sha256.Sum256([]byte(trimmed))
	return sum[:]
}

func (s *Service) readVaultFileLocked() (vaultFile, error) {
	vf := vaultFile{
		Format:  vaultFileFormat,
		Entries: map[string]encryptedEntry{},
	}
	if s.vaultPath == "" {
		return vf, nil
	}
	raw, err := os.ReadFile(s.vaultPath)
	if errors.Is(err, os.ErrNotExist) {
		return vf, nil
	}
	if err != nil {
		return vf, fmt.Errorf("read vault file: %w", err)
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return vf, nil
	}
	if err := json.Unmarshal(raw, &vf); err != nil {
		return vf, fmt.Errorf("parse vault file: %w", err)
	}
	if vf.Entries == nil {
		vf.Entries = map[string]encryptedEntry{}
	}
	return vf, nil
}

func (s *Service) writeVaultFileLocked(vf vaultFile) error {
	if s.vaultPath == "" {
		return nil
	}
	vaultDir := filepath.Dir(s.vaultPath)
	if err := os.MkdirAll(vaultDir, 0o700); err != nil {
		return fmt.Errorf("create vault dir: %w", err)
	}
	_ = os.Chmod(vaultDir, 0o700)

	vf.Format = vaultFileFormat
	vf.UpdatedAt = s.now().UTC().Format(time.RFC3339Nano)
	raw, err := json.MarshalIndent(vf, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.vaultPath + ".tmp"
	if err := os.WriteFile(tmp, append(raw, '\n'), 0o600); err != nil {
		return fmt.Errorf("write vault tmp file: %w", err)
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, s.vaultPath); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Chmod(s.vaultPath, 0o600)
}

func (s *Service) putEncryptedEntryLocked(ctx context.Context, key, plaintext, nowISO string) error {
	mk, err := s.ensureMasterKeyLocked(ctx)
	if err != nil {
		return err
	}
	vf, err := s.readVaultFileLocked()
	if err != nil {
		return err
	}
	iv, tag, ct, err := encryptAESGCM(mk, []byte(plaintext), []byte(key))
	if err != nil {
		return err
	}
	vf.Entries[key] = encryptedEntry{
		IVBase64:         base64.StdEncoding.EncodeToString(iv),
		AuthTagBase64:    base64.StdEncoding.EncodeToString(tag),
		CiphertextBase64: base64.StdEncoding.EncodeToString(ct),
		UpdatedAt:        nowISO,
	}
	return s.writeVaultFileLocked(vf)
}

func (s *Service) getEncryptedEntryLocked(ctx context.Context, key string) (string, bool, error) {
	mk, err := s.ensureMasterKeyLocked(ctx)
	if err != nil {
		return "", false, err
	}
	vf, err := s.readVaultFileLocked()
	if err != nil {
		return "", false, err
	}
	ent, ok := vf.Entries[key]
	if !ok {
		return "", false, nil
	}
	iv, err := base64.StdEncoding.DecodeString(ent.IVBase64)
	if err != nil {
		return "", false, fmt.Errorf("decode vault iv: %w", err)
	}
	tag, err := base64.StdEncoding.DecodeString(ent.AuthTagBase64)
	if err != nil {
		return "", false, fmt.Errorf("decode vault tag: %w", err)
	}
	ct, err := base64.StdEncoding.DecodeString(ent.CiphertextBase64)
	if err != nil {
		return "", false, fmt.Errorf("decode vault ciphertext: %w", err)
	}
	plain, err := decryptAESGCM(mk, iv, tag, ct, []byte(key))
	if err != nil {
		return "", false, fmt.Errorf("decrypt secret %q: %w", key, err)
	}
	return string(plain), true, nil
}

func (s *Service) deleteEncryptedEntryLocked(ctx context.Context, key string) error {
	vf, err := s.readVaultFileLocked()
	if err != nil {
		return err
	}
	delete(vf.Entries, key)
	return s.writeVaultFileLocked(vf)
}

func encryptAESGCM(key, plaintext, aad []byte) (iv, tag, ciphertext []byte, err error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, nil, nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, nil, nil, err
	}
	iv = make([]byte, gcmNonceSize)
	if _, err := io.ReadFull(rand.Reader, iv); err != nil {
		return nil, nil, nil, err
	}
	sealed := gcm.Seal(nil, iv, plaintext, aad)
	if len(sealed) < gcmTagSize {
		return nil, nil, nil, fmt.Errorf("unexpected sealed length")
	}
	split := len(sealed) - gcmTagSize
	return iv, sealed[split:], sealed[:split], nil
}

func decryptAESGCM(key, iv, tag, ciphertext, aad []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	combined := make([]byte, 0, len(ciphertext)+len(tag))
	combined = append(combined, ciphertext...)
	combined = append(combined, tag...)
	return gcm.Open(nil, iv, combined, aad)
}

// --- Import Parsers ---

func parseImportEntries(input domain.ImportVaultInput) ([]exportEntryPayload, string, []string, error) {
	format := strings.TrimSpace(input.Format)
	payload := strings.TrimSpace(input.Payload)
	if payload == "" {
		return nil, "", nil, domain.NewValidationError("import payload is required")
	}
	if format == "" {
		if strings.HasPrefix(payload, "{") {
			format = "botvis_vault"
		} else {
			format = "dotenv"
		}
	}

	warnings := []string{}
	switch format {
	case "botvis_vault":
		if strings.TrimSpace(input.Passphrase) == "" {
			return nil, format, warnings, domain.NewValidationError("passphrase is required to decrypt .botvis-vault.enc")
		}
		var env domain.VaultExportEnvelope
		if err := json.Unmarshal([]byte(payload), &env); err != nil {
			return nil, format, warnings, domain.NewValidationError("invalid vault envelope JSON: %v", err)
		}
		if env.Format != exportEnvelopeFmt {
			return nil, format, warnings, domain.NewValidationError("unsupported vault export format %q", env.Format)
		}
		salt, err := base64.StdEncoding.DecodeString(env.SaltBase64)
		if err != nil {
			return nil, format, warnings, domain.NewValidationError("invalid saltBase64: %v", err)
		}
		iv, err := base64.StdEncoding.DecodeString(env.IVBase64)
		if err != nil {
			return nil, format, warnings, domain.NewValidationError("invalid ivBase64: %v", err)
		}
		tag, err := base64.StdEncoding.DecodeString(env.AuthTagBase64)
		if err != nil {
			return nil, format, warnings, domain.NewValidationError("invalid authTagBase64: %v", err)
		}
		ct, err := base64.StdEncoding.DecodeString(env.CiphertextBase64)
		if err != nil {
			return nil, format, warnings, domain.NewValidationError("invalid ciphertextBase64: %v", err)
		}
		n, r, p, kl := env.KDFParams.N, env.KDFParams.R, env.KDFParams.P, env.KDFParams.KeyLen
		if n <= 0 {
			n = scryptN
		}
		if r <= 0 {
			r = scryptR
		}
		if p <= 0 {
			p = scryptP
		}
		if kl <= 0 {
			kl = scryptKeyLen
		}
		derived, err := scrypt.Key([]byte(input.Passphrase), salt, n, r, p, kl)
		if err != nil {
			return nil, format, warnings, domain.NewValidationError("kdf derivation failed: %v", err)
		}
		plain, err := decryptAESGCM(derived, iv, tag, ct, nil)
		if err != nil {
			return nil, format, warnings, domain.NewValidationError("failed to decrypt vault envelope (wrong passphrase or corrupted file)")
		}
		var ep exportPayload
		if err := json.Unmarshal(plain, &ep); err != nil {
			return nil, format, warnings, domain.NewValidationError("invalid decrypted vault payload: %v", err)
		}
		return ep.Secrets, format, warnings, nil

	case "dotenv":
		lines := strings.Split(strings.ReplaceAll(payload, "\r\n", "\n"), "\n")
		entries := []exportEntryPayload{}
		seen := map[string]int{}
		for idx, rawLine := range lines {
			line := strings.TrimSpace(rawLine)
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}
			line = strings.TrimPrefix(line, "export ")
			eq := strings.IndexByte(line, '=')
			if eq <= 0 {
				warnings = append(warnings, fmt.Sprintf("Skipped line %d: missing '=' separator", idx+1))
				continue
			}
			rawKey := strings.TrimSpace(line[:eq])
			val := strings.TrimSpace(line[eq+1:])
			if len(val) >= 2 && ((val[0] == '"' && val[len(val)-1] == '"') || (val[0] == '\'' && val[len(val)-1] == '\'')) {
				val = val[1 : len(val)-1]
			}
			key := normalizeSecretKey(rawKey)
			if key == "" || !secretKeyRe.MatchString(key) {
				warnings = append(warnings, fmt.Sprintf("Skipped line %d: invalid key %q", idx+1, rawKey))
				continue
			}
			if val == "" {
				warnings = append(warnings, fmt.Sprintf("Skipped empty value for key %q", key))
				continue
			}
			ent := exportEntryPayload{
				Key:   key,
				Label: rawKey,
				Kind:  inferSecretKind(key),
				Scope: "global",
				Value: val,
			}
			if prevIdx, exists := seen[key]; exists {
				entries[prevIdx] = ent
			} else {
				seen[key] = len(entries)
				entries = append(entries, ent)
			}
		}
		warnings = append(warnings, "Plaintext .env imported into encrypted Secret Vault. Delete the original .env file when no longer needed.")
		return entries, format, warnings, nil

	default:
		return nil, format, warnings, domain.NewValidationError("unsupported import format %q", format)
	}
}

func buildImportPlan(
	entries []exportEntryPayload,
	existingMap map[string]string,
	strategy string,
) ([]domain.VaultImportPreviewItem, int, int) {
	usedKeys := make(map[string]bool, len(existingMap)+len(entries))
	for k := range existingMap {
		usedKeys[k] = true
	}

	items := make([]domain.VaultImportPreviewItem, 0, len(entries))
	newCount := 0
	conflictCount := 0

	for _, ent := range entries {
		existingID, conflict := existingMap[ent.Key]
		resolvedKey := ent.Key
		action := "create"
		var existingPtr *string

		if conflict {
			conflictCount++
			idCopy := existingID
			existingPtr = &idCopy
			switch strategy {
			case "overwrite":
				action = "overwrite"
			case "rename":
				action = "rename"
				candidate := ent.Key + "-imported"
				for n := 2; usedKeys[candidate]; n++ {
					candidate = fmt.Sprintf("%s-imported-%d", ent.Key, n)
				}
				resolvedKey = candidate
				usedKeys[resolvedKey] = true
			default:
				action = "skip"
			}
		} else {
			newCount++
			usedKeys[resolvedKey] = true
		}

		items = append(items, domain.VaultImportPreviewItem{
			Key:              ent.Key,
			Label:            nonEmpty(ent.Label, ent.Key),
			Kind:             nonEmpty(ent.Kind, inferSecretKind(ent.Key)),
			Scope:            nonEmpty(ent.Scope, "global"),
			Conflict:         conflict,
			ExistingSecretID: existingPtr,
			ResolvedKey:      resolvedKey,
			Action:           action,
		})
	}
	return items, newCount, conflictCount
}

func (s *Service) existingKeyMap(ctx context.Context) (map[string]string, error) {
	metas, err := s.ListSecrets(ctx, domain.SecretFilter{})
	if err != nil {
		return nil, err
	}
	out := make(map[string]string, len(metas))
	for _, m := range metas {
		out[m.Key] = m.ID
	}
	return out, nil
}

// --- DB Helpers ---

type rowScanner interface {
	Scan(dest ...any) error
}

func scanSecretMetadata(row rowScanner) (domain.SecretMetadata, error) {
	var m domain.SecretMetadata
	var botID, projID, lastUsed sql.NullString
	var allowedBotsRaw, allowedSkillsRaw string
	var reqApproval int
	if err := row.Scan(
		&m.ID, &m.Key, &m.SecretRef, &m.Label, &m.Kind, &m.Scope,
		&botID, &projID, &allowedBotsRaw, &allowedSkillsRaw,
		&reqApproval, &m.CreatedAt, &m.UpdatedAt, &lastUsed,
	); err != nil {
		return domain.SecretMetadata{}, err
	}
	m.BotID = nullStrToPtr(botID)
	m.ProjectID = nullStrToPtr(projID)
	m.LastUsedAt = nullStrToPtr(lastUsed)
	m.RequireApproval = reqApproval != 0
	m.AllowedBotIDs = unmarshalStrings(allowedBotsRaw)
	m.AllowedSkillIDs = unmarshalStrings(allowedSkillsRaw)
	return m, nil
}

func (s *Service) getMetadataByKey(ctx context.Context, key string) (*domain.SecretMetadata, error) {
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, key, secret_ref, label, kind, scope, bot_id, project_id,
		        allowed_bot_ids, allowed_skill_ids, require_approval, created_at, updated_at, last_used_at
		 FROM secret_metadata WHERE key = ?`,
		key,
	)
	m, err := scanSecretMetadata(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &m, nil
}

func (s *Service) getMetadataByID(ctx context.Context, id string) (*domain.SecretMetadata, error) {
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, key, secret_ref, label, kind, scope, bot_id, project_id,
		        allowed_bot_ids, allowed_skill_ids, require_approval, created_at, updated_at, last_used_at
		 FROM secret_metadata WHERE id = ?`,
		id,
	)
	m, err := scanSecretMetadata(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &m, nil
}

func upsertSecretMetadataTx(ctx context.Context, tx *sql.Tx, m domain.SecretMetadata) error {
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO secret_metadata (
			id, key, secret_ref, label, kind, scope, bot_id, project_id,
			allowed_bot_ids, allowed_skill_ids, require_approval, created_at, updated_at, last_used_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			label = excluded.label,
			kind = excluded.kind,
			scope = excluded.scope,
			bot_id = excluded.bot_id,
			project_id = excluded.project_id,
			allowed_bot_ids = excluded.allowed_bot_ids,
			allowed_skill_ids = excluded.allowed_skill_ids,
			require_approval = excluded.require_approval,
			updated_at = excluded.updated_at,
			last_used_at = excluded.last_used_at`,
		m.ID, m.Key, m.SecretRef, m.Label, m.Kind, m.Scope,
		ptrToNull(m.BotID), ptrToNull(m.ProjectID),
		marshalStrings(m.AllowedBotIDs), marshalStrings(m.AllowedSkillIDs),
		boolToInt(m.RequireApproval), m.CreatedAt, m.UpdatedAt, ptrToNull(m.LastUsedAt),
	)
	return err
}

func insertAccessLogTx(ctx context.Context, tx *sql.Tx, l domain.SecretAccessLog) error {
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO secret_access_logs (
			id, secret_id, secret_key, action, bot_id, skill_id, project_id, task_id, run_id,
			actor, allowed, reason, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		l.ID, l.SecretID, l.SecretKey, l.Action,
		ptrToNull(l.BotID), ptrToNull(l.SkillID), ptrToNull(l.ProjectID), ptrToNull(l.TaskID), ptrToNull(l.RunID),
		l.Actor, boolToInt(l.Allowed), ptrToNull(l.Reason), l.CreatedAt,
	)
	return err
}

func insertAccessLogDB(ctx context.Context, db *sql.DB, l domain.SecretAccessLog) error {
	_, err := db.ExecContext(
		ctx,
		`INSERT INTO secret_access_logs (
			id, secret_id, secret_key, action, bot_id, skill_id, project_id, task_id, run_id,
			actor, allowed, reason, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		l.ID, l.SecretID, l.SecretKey, l.Action,
		ptrToNull(l.BotID), ptrToNull(l.SkillID), ptrToNull(l.ProjectID), ptrToNull(l.TaskID), ptrToNull(l.RunID),
		l.Actor, boolToInt(l.Allowed), ptrToNull(l.Reason), l.CreatedAt,
	)
	return err
}

// --- Misc Helpers ---

func normalizeSecretKey(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "secret://")
	s = strings.TrimPrefix(s, "vault://")
	return strings.TrimSpace(s)
}

func inferSecretKind(key string) string {
	lower := strings.ToLower(key)
	switch {
	case strings.Contains(lower, "ssh") || strings.Contains(lower, "private_key"):
		return "ssh_key"
	case strings.Contains(lower, "password") || strings.Contains(lower, "passwd") || strings.Contains(lower, "pwd"):
		return "password"
	case strings.Contains(lower, "token"):
		return "token"
	case strings.Contains(lower, "key") || strings.Contains(lower, "api"):
		return "api_key"
	default:
		return "other"
	}
}

func normalizeStrategy(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "overwrite":
		return "overwrite"
	case "rename":
		return "rename"
	default:
		return "skip"
	}
}

func newID(prefix string) string {
	return prefix + "_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:16]
}

func cleanPtr(p *string) *string {
	if p == nil {
		return nil
	}
	v := strings.TrimSpace(*p)
	if v == "" {
		return nil
	}
	return &v
}

func ptrToNull(p *string) any {
	if p == nil || strings.TrimSpace(*p) == "" {
		return nil
	}
	return strings.TrimSpace(*p)
}

func nullStrToPtr(ns sql.NullString) *string {
	if !ns.Valid || ns.String == "" {
		return nil
	}
	v := ns.String
	return &v
}

func strPtr(s string) *string { return &s }

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func nonNilSlice(s []string) []string {
	if s == nil {
		return []string{}
	}
	cp := make([]string, len(s))
	copy(cp, s)
	return cp
}

func marshalStrings(s []string) string {
	if s == nil {
		return "[]"
	}
	b, err := json.Marshal(s)
	if err != nil {
		return "[]"
	}
	return string(b)
}

func unmarshalStrings(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return []string{}
	}
	var out []string
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return []string{}
	}
	return out
}

func containsStr(slice []string, target string) bool {
	for _, s := range slice {
		if s == target {
			return true
		}
	}
	return false
}

func nonEmpty(val, fallback string) string {
	if strings.TrimSpace(val) != "" {
		return strings.TrimSpace(val)
	}
	return fallback
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

// SortedKeys returns sorted secret keys for deterministic assertions.
func SortedKeys(metas []domain.SecretMetadata) []string {
	keys := make([]string, len(metas))
	for i, m := range metas {
		keys[i] = m.Key
	}
	sort.Strings(keys)
	return keys
}
