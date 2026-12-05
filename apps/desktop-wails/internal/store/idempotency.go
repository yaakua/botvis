package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

// IdempotencyOutcome describes the result of an idempotency-protected execution.
type IdempotencyOutcome struct {
	Replayed     bool
	StatusCode   int
	Response     json.RawMessage
	ResourceType *string
	ResourceID   *string
}

// IdempotencyStore persists idempotency responses in SQLite keyed by (scope, key).
type IdempotencyStore struct {
	db *sql.DB
}

// NewIdempotencyStore constructs a durable IdempotencyStore backed by db.
func NewIdempotencyStore(db *sql.DB) *IdempotencyStore {
	return &IdempotencyStore{db: db}
}

// Get retrieves a non-expired idempotency record for (scope, key), returning nil if absent or expired.
func (s *IdempotencyStore) Get(ctx context.Context, scope string, key string) (*domain.IdempotencyRecord, error) {
	scope = strings.TrimSpace(scope)
	key = strings.TrimSpace(key)
	if scope == "" || key == "" {
		return nil, nil
	}

	var rec domain.IdempotencyRecord
	var respRaw string
	var resourceType sql.NullString
	var resourceID sql.NullString
	var expiresAt sql.NullString

	err := s.db.QueryRowContext(
		ctx,
		`SELECT scope, key, operation, status_code, response, resource_type, resource_id, created_at, expires_at
		 FROM idempotency_keys
		 WHERE scope = ? AND key = ?`,
		scope,
		key,
	).Scan(
		&rec.Scope,
		&rec.Key,
		&rec.Operation,
		&rec.StatusCode,
		&respRaw,
		&resourceType,
		&resourceID,
		&rec.CreatedAt,
		&expiresAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("query idempotency record: %w", err)
	}

	if expiresAt.Valid && expiresAt.String != "" {
		expTime, parseErr := time.Parse(time.RFC3339Nano, expiresAt.String)
		if parseErr == nil && !expTime.After(time.Now().UTC()) {
			return nil, nil
		}
		v := expiresAt.String
		rec.ExpiresAt = &v
	}

	if resourceType.Valid {
		v := resourceType.String
		rec.ResourceType = &v
	}
	if resourceID.Valid {
		v := resourceID.String
		rec.ResourceID = &v
	}
	if respRaw != "" {
		rec.Response = json.RawMessage(respRaw)
	} else {
		rec.Response = json.RawMessage("null")
	}

	return &rec, nil
}

// Save stores or updates an idempotency record keyed by (scope, key).
func (s *IdempotencyStore) Save(ctx context.Context, rec domain.IdempotencyRecord) error {
	scope := strings.TrimSpace(rec.Scope)
	key := strings.TrimSpace(rec.Key)
	if scope == "" || key == "" {
		return domain.NewValidationError("idempotency scope and key are required")
	}
	if rec.CreatedAt == "" {
		rec.CreatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	}
	respStr := "null"
	if len(rec.Response) > 0 {
		respStr = string(rec.Response)
	}

	_, err := s.db.ExecContext(
		ctx,
		`INSERT INTO idempotency_keys (
			scope, key, operation, status_code, response, resource_type, resource_id, created_at, expires_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(scope, key) DO UPDATE SET
			operation = excluded.operation,
			status_code = excluded.status_code,
			response = excluded.response,
			resource_type = excluded.resource_type,
			resource_id = excluded.resource_id,
			expires_at = excluded.expires_at`,
		scope,
		key,
		rec.Operation,
		rec.StatusCode,
		respStr,
		nullStr(rec.ResourceType),
		nullStr(rec.ResourceID),
		rec.CreatedAt,
		nullStr(rec.ExpiresAt),
	)
	if err != nil {
		return fmt.Errorf("save idempotency record: %w", err)
	}
	return nil
}

// DeleteExpired removes expired idempotency entries and returns the count deleted.
func (s *IdempotencyStore) DeleteExpired(ctx context.Context, now ...time.Time) (int64, error) {
	ts := time.Now().UTC()
	if len(now) > 0 && !now[0].IsZero() {
		ts = now[0].UTC()
	}
	res, err := s.db.ExecContext(
		ctx,
		"DELETE FROM idempotency_keys WHERE expires_at IS NOT NULL AND expires_at <= ?",
		ts.Format(time.RFC3339Nano),
	)
	if err != nil {
		return 0, fmt.Errorf("delete expired idempotency keys: %w", err)
	}
	return res.RowsAffected()
}

// Do replays a cached result for (scope, key) if present, or executes fn, persists its JSON response,
// and returns the outcome. When key is empty, fn runs directly without persistence.
func (s *IdempotencyStore) Do(
	ctx context.Context,
	scope string,
	key string,
	operation string,
	ttl time.Duration,
	fn func(context.Context) (statusCode int, payload any, resourceType string, resourceID string, err error),
) (IdempotencyOutcome, error) {
	scope = strings.TrimSpace(scope)
	key = strings.TrimSpace(key)

	if scope != "" && key != "" {
		existing, err := s.Get(ctx, scope, key)
		if err != nil {
			return IdempotencyOutcome{}, err
		}
		if existing != nil {
			return IdempotencyOutcome{
				Replayed:     true,
				StatusCode:   existing.StatusCode,
				Response:     existing.Response,
				ResourceType: existing.ResourceType,
				ResourceID:   existing.ResourceID,
			}, nil
		}
	}

	statusCode, payload, resourceType, resourceID, err := fn(ctx)
	if err != nil {
		return IdempotencyOutcome{}, err
	}
	if statusCode == 0 {
		statusCode = 200
	}

	rawResp, err := marshalIdempotentPayload(payload)
	if err != nil {
		return IdempotencyOutcome{}, fmt.Errorf("marshal idempotent response: %w", err)
	}

	var rtPtr, ridPtr *string
	if resourceType != "" {
		rtPtr = &resourceType
	}
	if resourceID != "" {
		ridPtr = &resourceID
	}

	if scope != "" && key != "" {
		now := time.Now().UTC()
		var expPtr *string
		if ttl > 0 {
			exp := now.Add(ttl).Format(time.RFC3339Nano)
			expPtr = &exp
		}
		if err := s.Save(ctx, domain.IdempotencyRecord{
			Scope:        scope,
			Key:          key,
			Operation:    operation,
			StatusCode:   statusCode,
			Response:     rawResp,
			ResourceType: rtPtr,
			ResourceID:   ridPtr,
			CreatedAt:    now.Format(time.RFC3339Nano),
			ExpiresAt:    expPtr,
		}); err != nil {
			return IdempotencyOutcome{}, err
		}
	}

	return IdempotencyOutcome{
		Replayed:     false,
		StatusCode:   statusCode,
		Response:     rawResp,
		ResourceType: rtPtr,
		ResourceID:   ridPtr,
	}, nil
}

func marshalIdempotentPayload(payload any) (json.RawMessage, error) {
	if payload == nil {
		return json.RawMessage("null"), nil
	}
	if raw, ok := payload.(json.RawMessage); ok {
		if len(raw) == 0 {
			return json.RawMessage("null"), nil
		}
		return raw, nil
	}
	b, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(b), nil
}
