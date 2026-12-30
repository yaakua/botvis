package auth

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

// AuthenticationError represents an HTTP 401 authentication failure.
type AuthenticationError struct {
	Code    string
	Message string
}

func (e *AuthenticationError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return "authentication failed"
}

// HTTPStatus implements domain.HTTPError.
func (e *AuthenticationError) HTTPStatus() int {
	return http.StatusUnauthorized
}

// ErrorCode implements domain.HTTPError.
func (e *AuthenticationError) ErrorCode() string {
	if e.Code != "" {
		return e.Code
	}
	return "UNAUTHORIZED"
}

func newAuthError(code, msg string) *AuthenticationError {
	return &AuthenticationError{Code: code, Message: msg}
}

// ExternalTokenValidator validates externally issued Bearer tokens (e.g., upstream server OAuth access tokens).
type ExternalTokenValidator func(ctx context.Context, token string) (*Principal, bool)

// ExternalRequestValidator validates incoming HTTP requests carrying upstream session credentials
// (e.g., upstream t3_session_* browser cookies).
type ExternalRequestValidator func(ctx context.Context, r *http.Request) (*Principal, bool)

// Service implements domain.AuthService backed by SQLite pairing_tokens and device_sessions,
// plus rotating HMAC-SHA256 desktop bootstrap tokens.
type Service struct {
	store           *store.Store
	bootstrapSecret string

	mu                       sync.RWMutex
	nowFn                    func() time.Time
	externalValidator        ExternalTokenValidator
	externalRequestValidator ExternalRequestValidator
}

var _ domain.AuthService = (*Service)(nil)

// NewService constructs an AuthService backed by st and the given bootstrapSecret.
// If bootstrapSecret is empty, a cryptographically random 32-byte secret is generated.
func NewService(st *store.Store, bootstrapSecret string) *Service {
	secret := strings.TrimSpace(bootstrapSecret)
	if secret == "" {
		generated, err := GenerateSecret(32)
		if err != nil {
			secret = strings.ReplaceAll(uuid.NewString()+uuid.NewString(), "-", "")
		} else {
			secret = generated
		}
	}
	return &Service{
		store:           st,
		bootstrapSecret: secret,
		nowFn:           func() time.Time { return time.Now().UTC() },
	}
}

// SetClockForTest overrides the clock used for token validation and expiry checks.
func (s *Service) SetClockForTest(fn func() time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if fn == nil {
		s.nowFn = func() time.Time { return time.Now().UTC() }
	} else {
		s.nowFn = fn
	}
}

// SetExternalTokenValidator registers an optional fallback validator for upstream-issued Bearer tokens.
func (s *Service) SetExternalTokenValidator(fn ExternalTokenValidator) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.externalValidator = fn
}

// SetExternalRequestValidator registers an optional fallback validator for upstream browser cookie sessions.
func (s *Service) SetExternalRequestValidator(fn ExternalRequestValidator) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.externalRequestValidator = fn
}

func (s *Service) now() time.Time {
	s.mu.RLock()
	fn := s.nowFn
	s.mu.RUnlock()
	return fn().UTC()
}

// BootstrapSecret returns the service's HMAC secret used to derive rotating bootstrap tokens.
func (s *Service) BootstrapSecret() string {
	return s.bootstrapSecret
}

// CurrentBootstrapToken returns the current window's rotating HMAC-SHA256 desktop bootstrap token.
func (s *Service) CurrentBootstrapToken(now ...time.Time) string {
	ts := s.now()
	if len(now) > 0 && !now[0].IsZero() {
		ts = now[0].UTC()
	}
	return DeriveDesktopBootstrapToken(s.bootstrapSecret, ts)
}

// ValidateBootstrapToken checks token against the current and adjacent +/- 12h windows.
func (s *Service) ValidateBootstrapToken(token string, now ...time.Time) bool {
	ts := s.now()
	if len(now) > 0 && !now[0].IsZero() {
		ts = now[0].UTC()
	}
	return ValidateDesktopBootstrapToken(s.bootstrapSecret, token, ts)
}

func (s *Service) validateLocalSecret(secret string) bool {
	if s.bootstrapSecret == "" || secret == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(s.bootstrapSecret), []byte(secret)) == 1
}

// CreatePairingCode creates and persists a short-lived one-time pairing credential.
func (s *Service) CreatePairingCode(
	ctx context.Context,
	method string,
	scopes []string,
	subject string,
	label *string,
	requiresApproval bool,
) (domain.PairingCode, error) {
	if s.store == nil || s.store.DB() == nil {
		return domain.PairingCode{}, fmt.Errorf("auth service requires an open store")
	}
	normMethod := strings.TrimSpace(method)
	if normMethod == "" {
		normMethod = "one-time-token"
	}
	normSubject := strings.TrimSpace(subject)
	if normSubject == "" {
		normSubject = "mobile-device"
	}
	normScopes, err := normalizeAndValidateScopes(scopes, []string{ScopeMobileControl})
	if err != nil {
		return domain.PairingCode{}, err
	}

	rawCode, err := GeneratePairingCode()
	if err != nil {
		return domain.PairingCode{}, err
	}
	normalized := NormalizePairingCode(rawCode)
	codeHash := HashTokenSHA256(normalized)
	hint := maskPairingHint(rawCode)

	now := s.now()
	expiresAt := now.Add(DefaultPairingTTL)
	nowStr := now.Format(time.RFC3339Nano)
	expStr := expiresAt.Format(time.RFC3339Nano)
	id := "pair_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:20]

	scopesJSON, _ := json.Marshal(normScopes)
	approved := !requiresApproval

	_, err = s.store.DB().ExecContext(
		ctx,
		`INSERT INTO pairing_tokens (
			id, code_hash, credential_hint, method, scopes, subject, label,
			proof_key_thumbprint, requires_approval, approved, created_at, expires_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
		id,
		codeHash,
		hint,
		normMethod,
		string(scopesJSON),
		normSubject,
		nullStrPtr(label),
		boolToInt(requiresApproval),
		boolToInt(approved),
		nowStr,
		expStr,
	)
	if err != nil {
		return domain.PairingCode{}, fmt.Errorf("insert pairing token: %w", err)
	}

	return domain.PairingCode{
		ID:               id,
		Code:             rawCode,
		CredentialHint:   hint,
		Method:           normMethod,
		Scopes:           normScopes,
		Subject:          normSubject,
		Label:            trimPtr(label),
		RequiresApproval: requiresApproval,
		Approved:         approved,
		CreatedAt:        nowStr,
		ExpiresAt:        expStr,
	}, nil
}

// ApprovePairingCode marks an approval-gated pairing code as approved so it can be exchanged.
func (s *Service) ApprovePairingCode(ctx context.Context, id string) error {
	if s.store == nil || s.store.DB() == nil {
		return fmt.Errorf("auth service requires an open store")
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return domain.NewValidationError("pairing code id is required")
	}
	res, err := s.store.DB().ExecContext(
		ctx,
		`UPDATE pairing_tokens
		 SET approved = 1
		 WHERE id = ? AND revoked_at IS NULL AND consumed_at IS NULL`,
		id,
	)
	if err != nil {
		return fmt.Errorf("approve pairing code: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return domain.NewNotFoundError("active pairing code %q not found", id)
	}
	return nil
}

// ConsumePairingCode atomically redeems a one-time pairing code and issues a scoped device bearer session.
func (s *Service) ConsumePairingCode(
	ctx context.Context,
	code string,
	proofKeyThumbprint *string,
	clientLabel *string,
	deviceType string,
) (domain.DeviceSession, string, error) {
	if s.store == nil || s.store.DB() == nil {
		return domain.DeviceSession{}, "", fmt.Errorf("auth service requires an open store")
	}
	normalized := NormalizePairingCode(code)
	if normalized == "" {
		return domain.DeviceSession{}, "", domain.NewValidationError("pairing code is required")
	}
	codeHash := HashTokenSHA256(normalized)
	now := s.now()
	nowStr := now.Format(time.RFC3339Nano)

	var (
		pairID           string
		method           string
		scopesRaw        string
		subject          string
		label            sql.NullString
		storedThumbprint sql.NullString
		requiresApproval int
		approved         int
		expiresAtRaw     string
		consumedAt       sql.NullString
		revokedAt        sql.NullString
	)

	var session domain.DeviceSession
	var rawToken string

	err := s.store.InTx(ctx, func(tx *sql.Tx) error {
		row := tx.QueryRowContext(
			ctx,
			`SELECT id, method, scopes, subject, label, proof_key_thumbprint,
			        requires_approval, approved, expires_at, consumed_at, revoked_at
			 FROM pairing_tokens
			 WHERE code_hash = ?`,
			codeHash,
		)
		if err := row.Scan(
			&pairID,
			&method,
			&scopesRaw,
			&subject,
			&label,
			&storedThumbprint,
			&requiresApproval,
			&approved,
			&expiresAtRaw,
			&consumedAt,
			&revokedAt,
		); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return newAuthError("INVALID_PAIRING_CODE", "invalid pairing code")
			}
			return fmt.Errorf("lookup pairing code: %w", err)
		}

		if revokedAt.Valid && revokedAt.String != "" {
			return newAuthError("PAIRING_CODE_REVOKED", "pairing code has been revoked")
		}
		if consumedAt.Valid && consumedAt.String != "" {
			return newAuthError("PAIRING_CODE_CONSUMED", "pairing code has already been used")
		}
		expTime, parseErr := time.Parse(time.RFC3339Nano, expiresAtRaw)
		if parseErr != nil || !expTime.After(now) {
			return newAuthError("PAIRING_CODE_EXPIRED", "pairing code has expired")
		}
		if requiresApproval == 1 && approved == 0 {
			return domain.NewForbiddenError("pairing code requires desktop approval before exchange")
		}
		if storedThumbprint.Valid && storedThumbprint.String != "" {
			if proofKeyThumbprint == nil || strings.TrimSpace(*proofKeyThumbprint) != storedThumbprint.String {
				return domain.NewForbiddenError("pairing proof key thumbprint mismatch")
			}
		}

		res, err := tx.ExecContext(
			ctx,
			`UPDATE pairing_tokens
			 SET consumed_at = ?
			 WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL`,
			nowStr,
			pairID,
		)
		if err != nil {
			return fmt.Errorf("consume pairing code: %w", err)
		}
		affected, _ := res.RowsAffected()
		if affected != 1 {
			return newAuthError("PAIRING_CODE_CONSUMED", "pairing code has already been used")
		}

		var scopes []string
		if scopesRaw != "" {
			_ = json.Unmarshal([]byte(scopesRaw), &scopes)
		}
		if len(scopes) == 0 {
			scopes = []string{ScopeMobileControl}
		}

		tokenSecret, err := GenerateSecret(32)
		if err != nil {
			return err
		}
		rawToken = "bv_dev_" + tokenSecret
		tokenHash := HashTokenSHA256(rawToken)

		recID := "dev_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:20]
		sessionID := "sess_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:20]
		sessionExp := now.Add(DefaultSessionTTL).Format(time.RFC3339Nano)

		finalLabel := trimPtr(clientLabel)
		if finalLabel == nil && label.Valid && strings.TrimSpace(label.String) != "" {
			v := strings.TrimSpace(label.String)
			finalLabel = &v
		}
		finalThumb := trimPtr(proofKeyThumbprint)
		if finalThumb == nil && storedThumbprint.Valid && storedThumbprint.String != "" {
			v := storedThumbprint.String
			finalThumb = &v
		}
		devType := strings.TrimSpace(deviceType)
		if devType == "" {
			devType = "mobile"
		}

		scopesJSON, _ := json.Marshal(scopes)
		if _, err := tx.ExecContext(
			ctx,
			`INSERT INTO device_sessions (
				id, session_id, subject, method, scopes, token_hash,
				client_label, device_type, proof_key_thumbprint,
				issued_at, expires_at, last_connected_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			recID,
			sessionID,
			subject,
			"bearer-access-token",
			string(scopesJSON),
			tokenHash,
			nullStrPtr(finalLabel),
			devType,
			nullStrPtr(finalThumb),
			nowStr,
			sessionExp,
			nowStr,
		); err != nil {
			return fmt.Errorf("insert device session: %w", err)
		}

		lastConn := nowStr
		session = domain.DeviceSession{
			ID:                 recID,
			SessionID:          sessionID,
			Subject:            subject,
			Method:             "bearer-access-token",
			Scopes:             scopes,
			ClientLabel:        finalLabel,
			DeviceType:         devType,
			ProofKeyThumbprint: finalThumb,
			IssuedAt:           nowStr,
			ExpiresAt:          sessionExp,
			LastConnectedAt:    &lastConn,
			Connected:          true,
		}
		return nil
	})
	if err != nil {
		return domain.DeviceSession{}, "", err
	}

	return session, rawToken, nil
}

// ListPairingCodes lists pairing tokens ordered newest first (without plaintext codes or hashes).
func (s *Service) ListPairingCodes(ctx context.Context) ([]domain.PairingCode, error) {
	if s.store == nil || s.store.DB() == nil {
		return nil, fmt.Errorf("auth service requires an open store")
	}
	rows, err := s.store.DB().QueryContext(
		ctx,
		`SELECT id, credential_hint, method, scopes, subject, label, proof_key_thumbprint,
		        requires_approval, approved, created_at, expires_at, consumed_at, revoked_at
		 FROM pairing_tokens
		 ORDER BY created_at DESC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list pairing codes: %w", err)
	}
	defer rows.Close()

	out := []domain.PairingCode{}
	for rows.Next() {
		var (
			item             domain.PairingCode
			hint             sql.NullString
			scopesRaw        string
			label            sql.NullString
			thumb            sql.NullString
			requiresApproval int
			approved         int
			consumedAt       sql.NullString
			revokedAt        sql.NullString
		)
		if err := rows.Scan(
			&item.ID,
			&hint,
			&item.Method,
			&scopesRaw,
			&item.Subject,
			&label,
			&thumb,
			&requiresApproval,
			&approved,
			&item.CreatedAt,
			&item.ExpiresAt,
			&consumedAt,
			&revokedAt,
		); err != nil {
			return nil, fmt.Errorf("scan pairing code: %w", err)
		}
		if hint.Valid {
			item.CredentialHint = hint.String
		}
		item.Scopes = decodeScopes(scopesRaw)
		item.Label = nullToPtr(label)
		item.ProofKeyThumbprint = nullToPtr(thumb)
		item.RequiresApproval = requiresApproval == 1
		item.Approved = approved == 1
		item.ConsumedAt = nullToPtr(consumedAt)
		item.RevokedAt = nullToPtr(revokedAt)
		out = append(out, item)
	}
	return out, rows.Err()
}

// RevokePairingCode revokes an unconsumed pairing token by ID.
func (s *Service) RevokePairingCode(ctx context.Context, id string) error {
	if s.store == nil || s.store.DB() == nil {
		return fmt.Errorf("auth service requires an open store")
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return domain.NewValidationError("pairing code id is required")
	}
	nowStr := s.now().Format(time.RFC3339Nano)
	res, err := s.store.DB().ExecContext(
		ctx,
		`UPDATE pairing_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?`,
		nowStr,
		id,
	)
	if err != nil {
		return fmt.Errorf("revoke pairing code: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return domain.NewNotFoundError("pairing code %q not found", id)
	}
	return nil
}

// ListDeviceSessions lists active (non-revoked) and historical device sessions newest first.
func (s *Service) ListDeviceSessions(ctx context.Context) ([]domain.DeviceSession, error) {
	if s.store == nil || s.store.DB() == nil {
		return nil, fmt.Errorf("auth service requires an open store")
	}
	rows, err := s.store.DB().QueryContext(
		ctx,
		`SELECT id, session_id, subject, method, scopes, client_label, device_type,
		        os, browser, ip_address, user_agent, proof_key_thumbprint,
		        issued_at, expires_at, last_connected_at, revoked_at
		 FROM device_sessions
		 ORDER BY issued_at DESC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list device sessions: %w", err)
	}
	defer rows.Close()

	now := s.now()
	out := []domain.DeviceSession{}
	for rows.Next() {
		sess, err := scanDeviceSession(rows, now)
		if err != nil {
			return nil, err
		}
		out = append(out, sess)
	}
	return out, rows.Err()
}

// ValidateSessionToken verifies a raw device Bearer token against SHA-256 hashes in device_sessions.
func (s *Service) ValidateSessionToken(ctx context.Context, token string) (*domain.DeviceSession, error) {
	if s.store == nil || s.store.DB() == nil {
		return nil, fmt.Errorf("auth service requires an open store")
	}
	token = strings.TrimSpace(token)
	if token == "" {
		return nil, newAuthError("MISSING_TOKEN", "bearer token is required")
	}
	tokenHash := HashTokenSHA256(token)
	row := s.store.DB().QueryRowContext(
		ctx,
		`SELECT id, session_id, subject, method, scopes, client_label, device_type,
		        os, browser, ip_address, user_agent, proof_key_thumbprint,
		        issued_at, expires_at, last_connected_at, revoked_at
		 FROM device_sessions
		 WHERE token_hash = ?`,
		tokenHash,
	)
	now := s.now()
	sess, err := scanDeviceSession(row, now)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, newAuthError("INVALID_TOKEN", "invalid bearer token")
		}
		return nil, fmt.Errorf("query device session: %w", err)
	}
	if sess.RevokedAt != nil && *sess.RevokedAt != "" {
		return nil, newAuthError("TOKEN_REVOKED", "device session has been revoked")
	}
	expTime, parseErr := time.Parse(time.RFC3339Nano, sess.ExpiresAt)
	if parseErr != nil || !expTime.After(now) {
		return nil, newAuthError("TOKEN_EXPIRED", "device session has expired")
	}
	return &sess, nil
}

// RevokeDeviceSession revokes an existing device session by session_id or id.
func (s *Service) RevokeDeviceSession(ctx context.Context, sessionID string) error {
	if s.store == nil || s.store.DB() == nil {
		return fmt.Errorf("auth service requires an open store")
	}
	sessionID = strings.TrimSpace(sessionID)
	if sessionID == "" {
		return domain.NewValidationError("sessionId is required")
	}
	nowStr := s.now().Format(time.RFC3339Nano)
	res, err := s.store.DB().ExecContext(
		ctx,
		`UPDATE device_sessions
		 SET revoked_at = COALESCE(revoked_at, ?)
		 WHERE session_id = ? OR id = ?`,
		nowStr,
		sessionID,
		sessionID,
	)
	if err != nil {
		return fmt.Errorf("revoke device session: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return domain.NewNotFoundError("device session %q not found", sessionID)
	}
	return nil
}

// TouchDeviceSession updates last_connected_at on an active device session.
func (s *Service) TouchDeviceSession(ctx context.Context, sessionID string) error {
	if s.store == nil || s.store.DB() == nil {
		return fmt.Errorf("auth service requires an open store")
	}
	sessionID = strings.TrimSpace(sessionID)
	if sessionID == "" {
		return nil
	}
	nowStr := s.now().Format(time.RFC3339Nano)
	_, err := s.store.DB().ExecContext(
		ctx,
		`UPDATE device_sessions
		 SET last_connected_at = ?
		 WHERE (session_id = ? OR id = ?) AND revoked_at IS NULL`,
		nowStr,
		sessionID,
		sessionID,
	)
	if err != nil {
		return fmt.Errorf("touch device session: %w", err)
	}
	return nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanDeviceSession(rs rowScanner, now time.Time) (domain.DeviceSession, error) {
	var (
		sess        domain.DeviceSession
		scopesRaw   string
		clientLabel sql.NullString
		osName      sql.NullString
		browser     sql.NullString
		ipAddr      sql.NullString
		userAgent   sql.NullString
		thumb       sql.NullString
		lastConn    sql.NullString
		revokedAt   sql.NullString
	)
	if err := rs.Scan(
		&sess.ID,
		&sess.SessionID,
		&sess.Subject,
		&sess.Method,
		&scopesRaw,
		&clientLabel,
		&sess.DeviceType,
		&osName,
		&browser,
		&ipAddr,
		&userAgent,
		&thumb,
		&sess.IssuedAt,
		&sess.ExpiresAt,
		&lastConn,
		&revokedAt,
	); err != nil {
		return domain.DeviceSession{}, err
	}
	sess.Scopes = decodeScopes(scopesRaw)
	sess.ClientLabel = nullToPtr(clientLabel)
	sess.OS = nullToPtr(osName)
	sess.Browser = nullToPtr(browser)
	sess.IPAddress = nullToPtr(ipAddr)
	sess.UserAgent = nullToPtr(userAgent)
	sess.ProofKeyThumbprint = nullToPtr(thumb)
	sess.LastConnectedAt = nullToPtr(lastConn)
	sess.RevokedAt = nullToPtr(revokedAt)

	if sess.RevokedAt == nil {
		if expTime, err := time.Parse(time.RFC3339Nano, sess.ExpiresAt); err == nil && expTime.After(now) {
			sess.Connected = sess.LastConnectedAt != nil
		}
	}
	return sess, nil
}

func normalizeAndValidateScopes(scopes []string, defaults []string) ([]string, error) {
	if len(scopes) == 0 {
		out := make([]string, len(defaults))
		copy(out, defaults)
		return out, nil
	}
	seen := make(map[string]struct{}, len(scopes))
	out := make([]string, 0, len(scopes))
	for _, raw := range scopes {
		s := strings.TrimSpace(raw)
		if s == "" {
			return nil, domain.NewValidationError("scope must not be empty")
		}
		if !isSupportedScope(s) {
			return nil, domain.NewValidationError("unsupported auth scope %q", s)
		}
		if _, ok := seen[s]; ok {
			continue
		}
		seen[s] = struct{}{}
		out = append(out, s)
	}
	if len(out) == 0 {
		return nil, domain.NewValidationError("at least one auth scope is required")
	}
	return out, nil
}

func isSupportedScope(scope string) bool {
	switch scope {
	case ScopeDesktopAdmin, ScopeMobileControl, ScopeMobileReadonly:
		return true
	default:
		return false
	}
}

func decodeScopes(raw string) []string {
	var out []string
	if raw != "" {
		_ = json.Unmarshal([]byte(raw), &out)
	}
	if out == nil {
		return []string{}
	}
	return out
}

func nullToPtr(ns sql.NullString) *string {
	if !ns.Valid || ns.String == "" {
		return nil
	}
	v := ns.String
	return &v
}

func trimPtr(p *string) *string {
	if p == nil {
		return nil
	}
	v := strings.TrimSpace(*p)
	if v == "" {
		return nil
	}
	return &v
}

func nullStrPtr(p *string) any {
	tp := trimPtr(p)
	if tp == nil {
		return nil
	}
	return *tp
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}
