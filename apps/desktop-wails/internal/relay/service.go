package relay

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

const (
	defaultRelayProfileID  = "default"
	defaultBuiltinCredRef  = "ref:builtin-relay"
	relayRoutingPrefsTable = `CREATE TABLE IF NOT EXISTS relay_routing_prefs (
		id TEXT PRIMARY KEY,
		mode TEXT NOT NULL DEFAULT 'auto',
		selected_region TEXT NOT NULL DEFAULT '',
		custom_url TEXT NOT NULL DEFAULT '',
		machine_id TEXT NOT NULL DEFAULT '',
		enabled INTEGER NOT NULL DEFAULT 1,
		updated_at TEXT NOT NULL
	)`
)

type routingPrefs struct {
	Mode           string
	SelectedRegion string
	CustomURL      string
	MachineID      string
	Enabled        bool
	Loaded         bool
}

// Service implements domain.RelayService backed by relay_profiles in SQLite and a RelayManager,
// with multi-region node probing, automatic lowest-latency selection, and manual region switching.
type Service struct {
	store   *store.Store
	manager *RelayManager

	mu           sync.Mutex
	runCtx       context.Context
	nodes        []RelayNode
	httpClient   *http.Client
	prefs        routingPrefs
	activeNode   *RelayNode
	prefsInited  bool
	autoStartOff bool
}

var _ domain.RelayService = (*Service)(nil)

// NewService constructs a RelayService backed by st.
func NewService(st *store.Store, opts ...ManagerOptions) *Service {
	var mOpts ManagerOptions
	if len(opts) > 0 {
		mOpts = opts[0]
	}
	svc := &Service{
		store:      st,
		manager:    NewRelayManager(mOpts),
		nodes:      ParseRelayNodesEnv(os.Getenv("BOTVIS_RELAY_NODES")),
		httpClient: &http.Client{Timeout: defaultProbeTimeout},
		prefs: routingPrefs{
			Mode:    ModeAuto,
			Enabled: true,
		},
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

// SetLocalTargetURLFunc wires a resolver for the local HTTP base URL used by WebSocket tunneling.
func (s *Service) SetLocalTargetURLFunc(fn func() string) {
	s.manager.SetLocalTargetURLFunc(fn)
}

// SetLocalTargetURL wires a fixed local HTTP base URL used by WebSocket tunneling.
func (s *Service) SetLocalTargetURL(rawURL string) {
	s.manager.SetLocalTargetURL(rawURL)
}

// SetNodes overrides the configured multi-region relay node catalog.
func (s *Service) SetNodes(nodes []RelayNode) {
	cleaned := sanitizeNodes(nodes)
	s.mu.Lock()
	s.nodes = cleaned
	s.mu.Unlock()
}

// SetHTTPClient overrides the HTTP client used for /v1/ping latency probes.
func (s *Service) SetHTTPClient(c *http.Client) {
	s.mu.Lock()
	s.httpClient = c
	s.mu.Unlock()
}

// Start loads persisted relay preferences/config and activates the RelayManager loop.
func (s *Service) Start(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	s.mu.Lock()
	s.runCtx = ctx
	s.mu.Unlock()

	if s.manager.Transport() == nil {
		s.manager.SetTransport(NewWebSocketTransport())
	}

	prefs, _ := s.loadOrInitPrefs(ctx)
	cfg, err := s.GetRelayConfig(ctx)
	if err != nil {
		return err
	}

	// If explicit persisted config exists, honor it.
	if cfg != nil {
		if cfg.Enabled && strings.TrimSpace(cfg.RelayURL) != "" {
			if cfg.EnvironmentID == "" && prefs.MachineID != "" {
				cfg.EnvironmentID = prefs.MachineID
			}
			s.syncActiveNodeFromURL(cfg.RelayURL, prefs.SelectedRegion)
			s.manager.ApplyConfig(ctx, *cfg)
		}
		return nil
	}

	// Zero-install auto-connect on first run when enabled and not explicitly disabled.
	if prefs.Enabled && prefs.Mode == ModeAuto && strings.TrimSpace(os.Getenv("BOTVIS_RELAY_AUTO_START")) != "0" {
		go s.autoConnectOnStart(ctx)
	}
	return nil
}

func (s *Service) autoConnectOnStart(ctx context.Context) {
	probeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	res, err := s.ProbeNodes(probeCtx)
	if err != nil || ctx.Err() != nil {
		return
	}
	best := SelectFastestNode(res.Nodes)
	if best == nil {
		return
	}
	enabled := true
	_, _ = s.SelectRelay(ctx, SelectRelayInput{
		Mode:    ModeAuto,
		Region:  best.Region,
		Enabled: &enabled,
	})
}

// Stop stops the RelayManager tunnel loop cleanly.
func (s *Service) Stop() error {
	s.manager.Stop()
	return nil
}

// MachineID returns this host's stable machine identifier used for /m/{machineId} routing.
func (s *Service) MachineID(ctx context.Context) string {
	prefs, err := s.loadOrInitPrefs(ctx)
	if err == nil && strings.TrimSpace(prefs.MachineID) != "" {
		return prefs.MachineID
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.prefs.MachineID == "" {
		s.prefs.MachineID = generateMachineID()
	}
	return s.prefs.MachineID
}

// ProbeNodes concurrently probes /v1/ping on all configured relay nodes and caches their latencies.
func (s *Service) ProbeNodes(ctx context.Context) (ProbeResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	s.mu.Lock()
	nodesCopy := copyRelayNodes(s.nodes)
	client := s.httpClient
	s.mu.Unlock()

	probed := ProbeNodes(ctx, client, nodesCopy)
	best := SelectFastestNode(probed)

	s.mu.Lock()
	s.nodes = copyRelayNodes(probed)
	// Refresh activeNode latency/status if it matches one of the probed nodes.
	var activeCopy *RelayNode
	if s.activeNode != nil {
		for i := range probed {
			if probed[i].ID == s.activeNode.ID || strings.EqualFold(probed[i].URL, s.activeNode.URL) {
				cp := copyRelayNode(probed[i])
				s.activeNode = &cp
				break
			}
		}
		cp := copyRelayNode(*s.activeNode)
		activeCopy = &cp
	}
	s.mu.Unlock()

	recommended := ""
	if best != nil {
		recommended = best.Region
	}
	return ProbeResult{
		Nodes:             copyRelayNodes(probed),
		RecommendedRegion: recommended,
		ActiveNode:        activeCopy,
		ProbedAt:          time.Now().UTC().Format(time.RFC3339Nano),
	}, nil
}

// SelectRelay switches between auto lowest-latency routing and manual region/custom URL routing,
// persists the preference, and seamlessly reconnects the outbound relay tunnel.
func (s *Service) SelectRelay(ctx context.Context, input SelectRelayInput) (RemoteStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if s.manager.Transport() == nil {
		s.manager.SetTransport(NewWebSocketTransport())
	}

	prefs, _ := s.loadOrInitPrefs(ctx)
	machineID := prefs.MachineID
	if machineID == "" {
		machineID = generateMachineID()
	}

	mode := strings.ToLower(strings.TrimSpace(input.Mode))
	if mode == "" {
		mode = prefs.Mode
		if mode == "" {
			mode = ModeAuto
		}
	}
	if mode != ModeAuto && mode != ModeManual {
		return RemoteStatus{}, domain.NewValidationError("mode must be 'auto' or 'manual'")
	}

	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}

	region := strings.ToLower(strings.TrimSpace(input.Region))
	customURL := strings.TrimRight(strings.TrimSpace(input.CustomURL), "/")

	if !enabled {
		prefs.Mode = mode
		prefs.Enabled = false
		if region != "" {
			prefs.SelectedRegion = region
		}
		prefs.CustomURL = customURL
		prefs.MachineID = machineID
		_ = s.savePrefs(ctx, prefs)

		existing, _ := s.GetRelayConfig(ctx)
		if existing != nil {
			existing.Enabled = false
			_, _ = s.SaveRelayConfig(ctx, *existing)
		} else {
			s.manager.Stop()
		}
		return s.GetRemoteStatus(ctx)
	}

	var chosen *RelayNode
	if mode == ModeAuto {
		probeRes, err := s.ProbeNodes(ctx)
		if err != nil {
			return RemoteStatus{}, err
		}
		chosen = SelectFastestNode(probeRes.Nodes)
		if chosen == nil && len(probeRes.Nodes) > 0 {
			// Fall back to first node so RelayManager retries with backoff and exposes the error cleanly.
			cp := copyRelayNode(probeRes.Nodes[0])
			chosen = &cp
		}
		if chosen == nil {
			return RemoteStatus{}, domain.NewValidationError("no relay nodes configured")
		}
		region = chosen.Region
		customURL = ""
	} else {
		// Manual mode: either customUrl or a known region node.
		if customURL != "" {
			if !isValidRelayHTTPURL(customURL) {
				return RemoteStatus{}, domain.NewValidationError("invalid customUrl %q", customURL)
			}
			chosen = &RelayNode{
				ID:     "custom",
				Region: "custom",
				Label:  "自定义",
				URL:    customURL,
				Status: NodeStatusUnknown,
			}
			region = "custom"
		} else {
			if region == "" {
				return RemoteStatus{}, domain.NewValidationError("region or customUrl is required in manual mode")
			}
			s.mu.Lock()
			for i := range s.nodes {
				if strings.EqualFold(s.nodes[i].Region, region) || strings.EqualFold(s.nodes[i].ID, region) {
					cp := copyRelayNode(s.nodes[i])
					chosen = &cp
					break
				}
			}
			s.mu.Unlock()
			if chosen == nil {
				return RemoteStatus{}, domain.NewValidationError("unknown relay region %q", region)
			}
			region = chosen.Region
		}
	}

	prefs.Mode = mode
	prefs.SelectedRegion = region
	prefs.CustomURL = customURL
	prefs.MachineID = machineID
	prefs.Enabled = true
	if err := s.savePrefs(ctx, prefs); err != nil {
		return RemoteStatus{}, err
	}

	s.mu.Lock()
	cp := copyRelayNode(*chosen)
	s.activeNode = &cp
	s.mu.Unlock()

	credRef := defaultBuiltinCredRef
	if existing, err := s.GetRelayConfig(ctx); err == nil && existing != nil && strings.TrimSpace(existing.CredentialRef) != "" {
		credRef = existing.CredentialRef
	}

	cfg := domain.RelayConfig{
		ID:            defaultRelayProfileID,
		RelayURL:      chosen.URL,
		Issuer:        chosen.URL,
		EnvironmentID: machineID,
		CredentialRef: credRef,
		Enabled:       true,
	}
	if _, err := s.SaveRelayConfig(ctx, cfg); err != nil {
		return RemoteStatus{}, err
	}

	return s.GetRemoteStatus(ctx)
}

// GetRemoteStatus returns the full multi-region status payload aligned with the desktop/web UI.
func (s *Service) GetRemoteStatus(ctx context.Context) (RemoteStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	base, err := s.GetRelayStatus(ctx)
	if err != nil {
		return RemoteStatus{}, err
	}
	prefs, _ := s.loadOrInitPrefs(ctx)
	cfg, _ := s.GetRelayConfig(ctx)

	s.mu.Lock()
	nodes := copyRelayNodes(s.nodes)
	var active *RelayNode
	if s.activeNode != nil {
		cp := copyRelayNode(*s.activeNode)
		active = &cp
	}
	s.mu.Unlock()

	if active == nil && cfg != nil && strings.TrimSpace(cfg.RelayURL) != "" {
		for i := range nodes {
			if strings.EqualFold(strings.TrimRight(nodes[i].URL, "/"), strings.TrimRight(cfg.RelayURL, "/")) {
				cp := copyRelayNode(nodes[i])
				active = &cp
				break
			}
		}
		if active == nil {
			active = &RelayNode{
				ID:     "custom",
				Region: "custom",
				Label:  "自定义",
				URL:    strings.TrimRight(cfg.RelayURL, "/"),
				Status: NodeStatusUnknown,
			}
		}
	}

	enabled := prefs.Enabled
	if cfg != nil {
		enabled = cfg.Enabled
	} else if !base.Connected && base.Status == StateDisabled && !prefs.Loaded {
		enabled = false
	}

	mode := prefs.Mode
	if mode == "" {
		mode = ModeAuto
	}
	selectedRegion := prefs.SelectedRegion
	if selectedRegion == "" && active != nil {
		selectedRegion = active.Region
	}
	machineID := prefs.MachineID
	if cfg != nil && strings.TrimSpace(cfg.EnvironmentID) != "" {
		machineID = strings.TrimSpace(cfg.EnvironmentID)
	}
	if machineID == "" {
		machineID = s.MachineID(ctx)
	}

	pubURL := copyStrPtr(base.PublicURL)
	if pubURL == nil && active != nil && active.URL != "" && machineID != "" && enabled {
		derived := strings.TrimRight(active.URL, "/") + "/m/" + machineID
		pubURL = &derived
	}

	return RemoteStatus{
		Enabled:           enabled,
		Mode:              mode,
		SelectedRegion:    selectedRegion,
		CustomURL:         prefs.CustomURL,
		ActiveNode:        active,
		Nodes:             nodes,
		PublicURL:         pubURL,
		MachineID:         machineID,
		Connected:         base.Connected,
		Error:             copyStrPtr(base.LastError),
		Linked:            base.Linked,
		Status:            base.Status,
		RelayURL:          copyStrPtr(base.RelayURL),
		LastHeartbeatAt:   copyStrPtr(base.LastHeartbeatAt),
		LastError:         copyStrPtr(base.LastError),
		ActiveClientCount: base.ActiveClientCount,
	}, nil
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

func (s *Service) ensurePrefsTable(ctx context.Context) error {
	if s.store == nil || s.store.DB() == nil {
		return nil
	}
	s.mu.Lock()
	inited := s.prefsInited
	s.mu.Unlock()
	if inited {
		return nil
	}
	if _, err := s.store.DB().ExecContext(ctx, relayRoutingPrefsTable); err != nil {
		return fmt.Errorf("create relay_routing_prefs: %w", err)
	}
	s.mu.Lock()
	s.prefsInited = true
	s.mu.Unlock()
	return nil
}

func (s *Service) loadOrInitPrefs(ctx context.Context) (routingPrefs, error) {
	if s.store == nil || s.store.DB() == nil {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.prefs.MachineID == "" {
			s.prefs.MachineID = generateMachineID()
		}
		return s.prefs, nil
	}
	if err := s.ensurePrefsTable(ctx); err != nil {
		return routingPrefs{}, err
	}

	var (
		p       routingPrefs
		enabled int
	)
	err := s.store.DB().QueryRowContext(
		ctx,
		`SELECT mode, selected_region, custom_url, machine_id, enabled
		 FROM relay_routing_prefs WHERE id = ?`,
		defaultRelayProfileID,
	).Scan(&p.Mode, &p.SelectedRegion, &p.CustomURL, &p.MachineID, &enabled)
	if errors.Is(err, sql.ErrNoRows) {
		p = routingPrefs{
			Mode:      ModeAuto,
			MachineID: generateMachineID(),
			Enabled:   true,
			Loaded:    false,
		}
		// Reuse existing environment_id from relay_profiles if present.
		if cfg, cfgErr := s.GetRelayConfig(ctx); cfgErr == nil && cfg != nil && strings.TrimSpace(cfg.EnvironmentID) != "" {
			p.MachineID = strings.TrimSpace(cfg.EnvironmentID)
			p.Enabled = cfg.Enabled
		}
		_ = s.savePrefs(ctx, p)
		s.mu.Lock()
		s.prefs = p
		s.mu.Unlock()
		return p, nil
	}
	if err != nil {
		return routingPrefs{}, fmt.Errorf("query relay_routing_prefs: %w", err)
	}
	if p.Mode == "" {
		p.Mode = ModeAuto
	}
	if strings.TrimSpace(p.MachineID) == "" {
		p.MachineID = generateMachineID()
		_ = s.savePrefs(ctx, p)
	}
	p.Enabled = enabled == 1
	p.Loaded = true

	s.mu.Lock()
	s.prefs = p
	s.mu.Unlock()
	return p, nil
}

func (s *Service) savePrefs(ctx context.Context, p routingPrefs) error {
	s.mu.Lock()
	s.prefs = p
	s.mu.Unlock()

	if s.store == nil || s.store.DB() == nil {
		return nil
	}
	if err := s.ensurePrefsTable(ctx); err != nil {
		return err
	}
	_, err := s.store.DB().ExecContext(
		ctx,
		`INSERT INTO relay_routing_prefs (id, mode, selected_region, custom_url, machine_id, enabled, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
			mode = excluded.mode,
			selected_region = excluded.selected_region,
			custom_url = excluded.custom_url,
			machine_id = excluded.machine_id,
			enabled = excluded.enabled,
			updated_at = excluded.updated_at`,
		defaultRelayProfileID,
		p.Mode,
		p.SelectedRegion,
		p.CustomURL,
		p.MachineID,
		boolToInt(p.Enabled),
		time.Now().UTC().Format(time.RFC3339Nano),
	)
	if err != nil {
		return fmt.Errorf("save relay_routing_prefs: %w", err)
	}
	return nil
}

func (s *Service) syncActiveNodeFromURL(relayURL, regionHint string) {
	trimmed := strings.TrimRight(strings.TrimSpace(relayURL), "/")
	if trimmed == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.nodes {
		if strings.EqualFold(strings.TrimRight(s.nodes[i].URL, "/"), trimmed) {
			cp := copyRelayNode(s.nodes[i])
			s.activeNode = &cp
			return
		}
	}
	reg := regionHint
	if reg == "" {
		reg = "custom"
	}
	s.activeNode = &RelayNode{
		ID:     reg,
		Region: reg,
		Label:  defaultRegionLabel(reg),
		URL:    trimmed,
		Status: NodeStatusUnknown,
	}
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

func generateMachineID() string {
	raw := strings.ReplaceAll(uuid.NewString(), "-", "")
	return "bv-" + raw[:12]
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
