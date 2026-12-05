package relay

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

const defaultRelayProfileID = "default"

// Service implements domain.RelayService backed by relay_profiles in SQLite and a RelayManager.
type Service struct {
	store   *store.Store
	manager *RelayManager

	mu     sync.Mutex
	runCtx context.Context
}

var _ domain.RelayService = (*Service)(nil)

// NewService constructs a RelayService backed by st.
func NewService(st *store.Store, opts ...ManagerOptions) *Service {
	var mOpts ManagerOptions
	if len(opts) > 0 {
		mOpts = opts[0]
	}
	svc := &Service{
		store:   st,
		manager: NewRelayManager(mOpts),
	}
	svc.manager.OnStatusChange(func(status domain.RelayStatus) {
		svc.persistStatusSnapshot(status)
	})
	return svc
}

// Manager returns the underlying RelayManager state machine.
func (s *Service) Manager() *RelayManager {
	return s.manager
}

// SetTransport wires a TunnelTransport into the underlying RelayManager.
func (s *Service) SetTransport(t TunnelTransport) {
	s.manager.SetTransport(t)
}

// SetHandler wires the local HTTP handler (gateway) into the underlying RelayManager.
func (s *Service) SetHandler(h http.Handler) {
	s.manager.SetHandler(h)
}

// Start loads any persisted RelayConfig and activates the RelayManager loop if enabled.
func (s *Service) Start(ctx context.Context) error {
	s.mu.Lock()
	s.runCtx = ctx
	s.mu.Unlock()

	cfg, err := s.GetRelayConfig(ctx)
	if err != nil {
		return err
	}
	if cfg != nil && cfg.Enabled && strings.TrimSpace(cfg.RelayURL) != "" {
		s.manager.ApplyConfig(ctx, *cfg)
	}
	return nil
}

// Stop stops the RelayManager tunnel loop cleanly.
func (s *Service) Stop() error {
	s.manager.Stop()
	return nil
}

// GetRelayConfig returns the persisted RelayConfig from relay_profiles, or nil if none exists.
func (s *Service) GetRelayConfig(ctx context.Context) (*domain.RelayConfig, error) {
	if s.store == nil || s.store.DB() == nil {
		return nil, fmt.Errorf("relay service requires an open store")
	}

	var (
		cfg             domain.RelayConfig
		issuer          sql.NullString
		envID           sql.NullString
		enabled         int
		publishActivity int
		holdWebhooks    int
		tsEnabled       int
	)
	err := s.store.DB().QueryRowContext(
		ctx,
		`SELECT id, relay_url, issuer, environment_id, credential_ref,
		        enabled, publish_agent_activity, hold_webhooks_while_offline,
		        tailscale_serve_enabled, tailscale_serve_port, created_at, updated_at
		 FROM relay_profiles
		 ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, updated_at DESC
		 LIMIT 1`,
		defaultRelayProfileID,
	).Scan(
		&cfg.ID,
		&cfg.RelayURL,
		&issuer,
		&envID,
		&cfg.CredentialRef,
		&enabled,
		&publishActivity,
		&holdWebhooks,
		&tsEnabled,
		&cfg.TailscaleServePort,
		&cfg.CreatedAt,
		&cfg.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("query relay profile: %w", err)
	}
	if issuer.Valid {
		cfg.Issuer = issuer.String
	}
	if envID.Valid {
		cfg.EnvironmentID = envID.String
	}
	cfg.Enabled = enabled == 1
	cfg.PublishAgentActivity = publishActivity == 1
	cfg.HoldWebhooksWhileOffline = holdWebhooks == 1
	cfg.TailscaleServeEnabled = tsEnabled == 1
	return &cfg, nil
}

// SaveRelayConfig validates, persists, and applies a RelayConfig in relay_profiles.
func (s *Service) SaveRelayConfig(ctx context.Context, cfg domain.RelayConfig) (domain.RelayConfig, error) {
	if s.store == nil || s.store.DB() == nil {
		return domain.RelayConfig{}, fmt.Errorf("relay service requires an open store")
	}

	cfg.ID = strings.TrimSpace(cfg.ID)
	if cfg.ID == "" {
		cfg.ID = defaultRelayProfileID
	}
	cfg.RelayURL = strings.TrimSpace(cfg.RelayURL)
	cfg.Issuer = strings.TrimSpace(cfg.Issuer)
	cfg.EnvironmentID = strings.TrimSpace(cfg.EnvironmentID)
	cfg.CredentialRef = strings.TrimSpace(cfg.CredentialRef)

	if cfg.RelayURL != "" {
		parsed, err := url.Parse(cfg.RelayURL)
		if err != nil || parsed.Scheme == "" || parsed.Host == "" {
			return domain.RelayConfig{}, domain.NewValidationError("invalid relayUrl %q", cfg.RelayURL)
		}
		switch strings.ToLower(parsed.Scheme) {
		case "https", "wss", "http", "ws":
		default:
			return domain.RelayConfig{}, domain.NewValidationError("unsupported relayUrl scheme %q", parsed.Scheme)
		}
	} else if cfg.Enabled {
		return domain.RelayConfig{}, domain.NewValidationError("relayUrl is required when relay is enabled")
	}

	if cfg.CredentialRef != "" {
		if err := ValidateCredentialRef(cfg.CredentialRef); err != nil {
			return domain.RelayConfig{}, err
		}
	} else if cfg.Enabled {
		return domain.RelayConfig{}, domain.NewValidationError("credentialRef is required when relay is enabled")
	}

	if cfg.TailscaleServePort <= 0 {
		cfg.TailscaleServePort = 443
	} else if cfg.TailscaleServePort > 65535 {
		return domain.RelayConfig{}, domain.NewValidationError("tailscaleServePort out of range [1, 65535]")
	}

	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	if cfg.CreatedAt == "" {
		cfg.CreatedAt = nowStr
	}
	cfg.UpdatedAt = nowStr

	statusStr := StateDisabled
	if cfg.Enabled && cfg.RelayURL != "" {
		statusStr = StateConnecting
	}

	_, err := s.store.DB().ExecContext(
		ctx,
		`INSERT INTO relay_profiles (
			id, relay_url, issuer, environment_id, credential_ref,
			enabled, publish_agent_activity, hold_webhooks_while_offline,
			tailscale_serve_enabled, tailscale_serve_port, status,
			created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			relay_url = excluded.relay_url,
			issuer = excluded.issuer,
			environment_id = excluded.environment_id,
			credential_ref = excluded.credential_ref,
			enabled = excluded.enabled,
			publish_agent_activity = excluded.publish_agent_activity,
			hold_webhooks_while_offline = excluded.hold_webhooks_while_offline,
			tailscale_serve_enabled = excluded.tailscale_serve_enabled,
			tailscale_serve_port = excluded.tailscale_serve_port,
			status = excluded.status,
			updated_at = excluded.updated_at`,
		cfg.ID,
		cfg.RelayURL,
		nullIfEmpty(cfg.Issuer),
		nullIfEmpty(cfg.EnvironmentID),
		cfg.CredentialRef,
		boolToInt(cfg.Enabled),
		boolToInt(cfg.PublishAgentActivity),
		boolToInt(cfg.HoldWebhooksWhileOffline),
		boolToInt(cfg.TailscaleServeEnabled),
		cfg.TailscaleServePort,
		statusStr,
		cfg.CreatedAt,
		cfg.UpdatedAt,
	)
	if err != nil {
		return domain.RelayConfig{}, fmt.Errorf("save relay profile: %w", err)
	}

	s.mu.Lock()
	runCtx := s.runCtx
	s.mu.Unlock()
	if runCtx == nil {
		runCtx = context.Background()
	}
	s.manager.ApplyConfig(runCtx, cfg)

	return cfg, nil
}

// GetRelayStatus returns live RelayStatus merged with persisted relay_profiles metadata.
func (s *Service) GetRelayStatus(ctx context.Context) (domain.RelayStatus, error) {
	status := s.manager.Status()
	cfg, err := s.GetRelayConfig(ctx)
	if err != nil {
		return status, err
	}
	if cfg != nil {
		status.Linked = strings.TrimSpace(cfg.RelayURL) != ""
		if status.RelayURL == nil && cfg.RelayURL != "" {
			v := cfg.RelayURL
			status.RelayURL = &v
		}
		if !cfg.Enabled && status.Status == "" {
			status.Status = StateDisabled
		}
	}
	if status.Status == "" {
		status.Status = StateDisabled
	}
	return status, nil
}

func (s *Service) persistStatusSnapshot(status domain.RelayStatus) {
	if s.store == nil || s.store.DB() == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, _ = s.store.DB().ExecContext(
		ctx,
		`UPDATE relay_profiles
		 SET status = ?, public_url = ?, last_heartbeat_at = ?, last_error = ?, updated_at = ?
		 WHERE id = ?`,
		status.Status,
		nullPtr(status.PublicURL),
		nullPtr(status.LastHeartbeatAt),
		nullPtr(status.LastError),
		time.Now().UTC().Format(time.RFC3339Nano),
		defaultRelayProfileID,
	)
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func nullIfEmpty(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return s
}

func nullPtr(p *string) any {
	if p == nil || *p == "" {
		return nil
	}
	return *p
}
