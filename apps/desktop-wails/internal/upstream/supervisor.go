package upstream

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/auth"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

const (
	defaultReadinessPath    = "/.well-known/t3/environment"
	defaultReadinessTimeout = 30 * time.Second
	defaultPollInterval     = 100 * time.Millisecond
	defaultStopGrace        = 5 * time.Second
	maxOutputRingBytes      = 16 * 1024
)

// Options configures the upstream Node server Supervisor.
type Options struct {
	Standalone       bool
	ExternalURL      string
	NodeBinary       string
	EntryPath        string
	RepoRoot         string
	BaseDir          string
	DataDir          string
	WebDistDir       string
	Host             string
	Port             int
	BootstrapToken   string
	BootstrapSecret  string
	BackendURL       string
	DesktopVersion   string
	ReadinessTimeout time.Duration
	PollInterval     time.Duration
	StopGraceTimeout time.Duration
	HTTPClient       *http.Client
	ExtraArgs        []string
}

// UpstreamStatus reports the live runtime state of the upstream Node server.
type UpstreamStatus struct {
	Mode          string `json:"mode"` // "standalone", "managed", "external", "unavailable", "error"
	Enabled       bool   `json:"enabled"`
	Running       bool   `json:"running"`
	Ready         bool   `json:"ready"`
	PID           int    `json:"pid,omitempty"`
	URL           string `json:"url,omitempty"`
	EntryPath     string `json:"entryPath,omitempty"`
	EnvironmentID string `json:"environmentId,omitempty"`
	ServerVersion string `json:"serverVersion,omitempty"`
	LastError     string `json:"lastError,omitempty"`
	StartedAt     string `json:"startedAt,omitempty"`
}

// DesktopBackendBootstrap matches packages/contracts/src/desktopBootstrap.ts.
type DesktopBackendBootstrap struct {
	Mode                     string `json:"mode"`
	NoBrowser                bool   `json:"noBrowser"`
	Port                     int    `json:"port"`
	T3Home                   string `json:"t3Home,omitempty"`
	Host                     string `json:"host"`
	DesktopBootstrapToken    string `json:"desktopBootstrapToken"`
	DesktopBootstrapSecret   string `json:"desktopBootstrapSecret,omitempty"`
	ShellEnvironmentPrepared bool   `json:"shellEnvironmentPrepared"`
	TailscaleServeEnabled    bool   `json:"tailscaleServeEnabled"`
	TailscaleServePort       int    `json:"tailscaleServePort"`
	DesktopTelemetryFd       int    `json:"desktopTelemetryFd,omitempty"`
}

type desktopShutdownRequest struct {
	Version int    `json:"version"`
	Type    string `json:"type"`
}

type environmentDescriptor struct {
	EnvironmentID string `json:"environmentId"`
	ServerVersion string `json:"serverVersion"`
}

type cachedUpstreamSession struct {
	scopes    []string
	expiresAt time.Time
}

// Supervisor manages the optional upstream Node backend process or external URL proxy.
type Supervisor struct {
	opts       Options
	httpClient *http.Client

	restartMu sync.Mutex

	mu          sync.RWMutex
	status      UpstreamStatus
	baseURL     *url.URL
	proxy       http.Handler
	cmd         *exec.Cmd
	telemetryW  *os.File
	waitDone    chan error
	outputTail  *ringBuffer
	startedOnce bool

	tokenMu           sync.Mutex
	cachedBearerToken string
	cachedBearerExp   time.Time
	validatedCache    map[string]cachedUpstreamSession
}

// NewSupervisor creates a Supervisor for managing upstream Node or proxying BOTVIS_UPSTREAM_URL.
func NewSupervisor(opts Options) *Supervisor {
	if strings.TrimSpace(opts.NodeBinary) == "" {
		opts.NodeBinary = "node"
	}
	if strings.TrimSpace(opts.Host) == "" {
		opts.Host = "127.0.0.1"
	}
	if opts.ReadinessTimeout <= 0 {
		opts.ReadinessTimeout = defaultReadinessTimeout
	}
	if opts.PollInterval <= 0 {
		opts.PollInterval = defaultPollInterval
	}
	if opts.StopGraceTimeout <= 0 {
		opts.StopGraceTimeout = defaultStopGrace
	}
	if !opts.Standalone && strings.TrimSpace(opts.ExternalURL) == "" {
		if envURL := strings.TrimSpace(os.Getenv("BOTVIS_UPSTREAM_URL")); envURL != "" {
			opts.ExternalURL = envURL
		}
	}
	if strings.TrimSpace(opts.EntryPath) == "" && strings.TrimSpace(opts.RepoRoot) != "" {
		opts.EntryPath = filepath.Join(opts.RepoRoot, "apps", "server", "dist", "bin.mjs")
	}

	client := opts.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 3 * time.Second}
	}

	initialMode := "unavailable"
	if opts.Standalone {
		initialMode = "standalone"
	} else if strings.TrimSpace(opts.ExternalURL) != "" {
		initialMode = "external"
	} else if fileExists(opts.EntryPath) {
		initialMode = "managed"
	}

	return &Supervisor{
		opts:           opts,
		httpClient:     client,
		outputTail:     newRingBuffer(maxOutputRingBytes),
		validatedCache: make(map[string]cachedUpstreamSession),
		status: UpstreamStatus{
			Mode:      initialMode,
			Enabled:   !opts.Standalone,
			EntryPath: opts.EntryPath,
		},
	}
}

// Start launches or attaches to the upstream server and waits for /.well-known/t3/environment readiness.
// In standalone mode (or when no upstream entry/URL is available), it returns nil gracefully.
func (s *Supervisor) Start(ctx context.Context) error {
	s.mu.Lock()
	if s.startedOnce {
		s.mu.Unlock()
		return nil
	}
	s.startedOnce = true

	if s.opts.Standalone {
		s.status = UpstreamStatus{
			Mode:      "standalone",
			Enabled:   false,
			EntryPath: s.opts.EntryPath,
		}
		s.mu.Unlock()
		return nil
	}

	if ext := strings.TrimSpace(s.opts.ExternalURL); ext != "" {
		parsed, err := url.Parse(ext)
		if err != nil || parsed.Scheme == "" || parsed.Host == "" {
			errMsg := fmt.Sprintf("invalid external upstream URL %q", ext)
			s.status = UpstreamStatus{
				Mode:      "error",
				Enabled:   true,
				URL:       ext,
				LastError: errMsg,
			}
			s.mu.Unlock()
			return errors.New(errMsg)
		}
		s.baseURL = parsed
		s.proxy = s.buildReverseProxy(parsed)
		s.status = UpstreamStatus{
			Mode:      "external",
			Enabled:   true,
			Running:   true,
			URL:       parsed.String(),
			StartedAt: time.Now().UTC().Format(time.RFC3339Nano),
		}
		s.mu.Unlock()

		desc, err := s.waitForReady(ctx, parsed, nil)
		if err != nil {
			s.mu.Lock()
			s.status.Mode = "error"
			s.status.Ready = false
			s.status.LastError = err.Error()
			s.mu.Unlock()
			return err
		}
		s.mu.Lock()
		s.status.Ready = true
		s.status.EnvironmentID = desc.EnvironmentID
		s.status.ServerVersion = desc.ServerVersion
		s.mu.Unlock()
		return nil
	}

	if !fileExists(s.opts.EntryPath) {
		s.status = UpstreamStatus{
			Mode:      "unavailable",
			Enabled:   false,
			EntryPath: s.opts.EntryPath,
			LastError: fmt.Sprintf("upstream entry not found at %s", s.opts.EntryPath),
		}
		s.mu.Unlock()
		return nil
	}
	s.mu.Unlock()

	port := s.opts.Port
	if port <= 0 {
		var err error
		port, err = pickFreePort(s.opts.Host)
		if err != nil {
			s.setErrorStatus(err)
			return err
		}
	}

	targetURL, err := url.Parse(fmt.Sprintf("http://%s", net.JoinHostPort(s.opts.Host, fmt.Sprintf("%d", port))))
	if err != nil {
		s.setErrorStatus(err)
		return err
	}

	useExtraBootFd, bootstrapFd, telemetryFd := bootstrapPipeStrategy(runtime.GOOS)
	var bootR, bootW *os.File
	var telemetryR, telemetryW *os.File
	var stdinPipe io.WriteCloser

	args := append([]string{}, s.opts.ExtraArgs...)
	if useExtraBootFd {
		bootR, bootW, err = os.Pipe()
		if err != nil {
			err = fmt.Errorf("create upstream bootstrap pipe: %w", err)
			s.setErrorStatus(err)
			return err
		}
		if telemetryFd > 0 {
			telemetryR, telemetryW, err = os.Pipe()
			if err != nil {
				_ = bootR.Close()
				_ = bootW.Close()
				err = fmt.Errorf("create upstream telemetry pipe: %w", err)
				s.setErrorStatus(err)
				return err
			}
		}
	}
	args = append(args, s.opts.EntryPath, "--bootstrap-fd", fmt.Sprintf("%d", bootstrapFd))
	cmd := exec.Command(s.opts.NodeBinary, args...)
	configureChildProcess(cmd)
	if s.opts.RepoRoot != "" &&
		filepath.Clean(s.opts.EntryPath) == filepath.Clean(filepath.Join(s.opts.RepoRoot, "apps", "server", "dist", "bin.mjs")) &&
		fileExists(s.opts.EntryPath) {
		cmd.Dir = s.opts.RepoRoot
	} else if entryDir := filepath.Dir(s.opts.EntryPath); entryDir != "" {
		serverRoot := filepath.Dir(entryDir)
		if info, statErr := os.Stat(serverRoot); statErr == nil && info.IsDir() {
			cmd.Dir = serverRoot
		}
	}
	if useExtraBootFd {
		// Child inherits fd 3 = bootstrap pipe, fd 4 = telemetry pipe (matching DesktopBackendManager.ts).
		cmd.ExtraFiles = []*os.File{bootR, telemetryR}
	} else {
		// Go's os/exec does not support ExtraFiles on Windows, so pass the bootstrap envelope
		// over stdin (fd 0) and omit desktopTelemetryFd.
		stdinPipe, err = cmd.StdinPipe()
		if err != nil {
			s.setErrorStatus(err)
			return err
		}
	}
	cmd.Env = s.buildChildEnv()

	closeUnusedFds := func() {
		if bootR != nil {
			_ = bootR.Close()
		}
		if bootW != nil {
			_ = bootW.Close()
		}
		if stdinPipe != nil {
			_ = stdinPipe.Close()
		}
		if telemetryR != nil {
			_ = telemetryR.Close()
		}
		if telemetryW != nil {
			_ = telemetryW.Close()
		}
	}

	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		closeUnusedFds()
		s.setErrorStatus(err)
		return err
	}
	stderrPipe, err := cmd.StderrPipe()
	if err != nil {
		closeUnusedFds()
		s.setErrorStatus(err)
		return err
	}

	if err := cmd.Start(); err != nil {
		closeUnusedFds()
		err = fmt.Errorf("start upstream node server: %w", err)
		s.setErrorStatus(err)
		return err
	}
	// Parent closes child read ends immediately after fork; child owns them.
	if bootR != nil {
		_ = bootR.Close()
	}
	if telemetryR != nil {
		_ = telemetryR.Close()
	}

	var ioWG sync.WaitGroup
	ioWG.Add(2)
	go func() {
		defer ioWG.Done()
		_, _ = io.Copy(s.outputTail, stdoutPipe)
	}()
	go func() {
		defer ioWG.Done()
		_, _ = io.Copy(s.outputTail, stderrPipe)
	}()

	waitDone := make(chan error, 1)
	go func() {
		ioWG.Wait()
		waitErr := cmd.Wait()
		waitDone <- waitErr
		close(waitDone)

		s.mu.Lock()
		s.status.Running = false
		s.status.Ready = false
		if waitErr != nil && s.status.LastError == "" {
			s.status.LastError = waitErr.Error()
		}
		s.mu.Unlock()
	}()

	bootToken := s.currentBootstrapToken()
	bootstrapPayload := DesktopBackendBootstrap{
		Mode:                   "desktop",
		NoBrowser:              true,
		Port:                   port,
		T3Home:                 s.opts.BaseDir,
		Host:                   s.opts.Host,
		DesktopBootstrapToken:  bootToken,
		DesktopBootstrapSecret: s.opts.BootstrapSecret,
		// Wails GUI launches inherit a minimal OS PATH (e.g. /usr/bin:/bin on macOS Finder)
		// without pre-hydrating the user's login shell environment, so let the upstream
		// server run fixPath() to discover user-installed provider CLIs.
		ShellEnvironmentPrepared: false,
		TailscaleServeEnabled:    false,
		TailscaleServePort:       443,
		DesktopTelemetryFd:       telemetryFd,
	}
	bootBytes, err := json.Marshal(bootstrapPayload)
	if err != nil {
		if bootW != nil {
			_ = bootW.Close()
		}
		if stdinPipe != nil {
			_ = stdinPipe.Close()
		}
		if telemetryW != nil {
			_ = telemetryW.Close()
		}
		_ = cmd.Process.Kill()
		<-waitDone
		s.setErrorStatus(err)
		return err
	}
	bootBytes = append(bootBytes, '\n')
	if useExtraBootFd {
		_, writeErr := bootW.Write(bootBytes)
		closeErr := bootW.Close()
		if writeErr != nil || closeErr != nil {
			if telemetryW != nil {
				_ = telemetryW.Close()
			}
			_ = cmd.Process.Kill()
			<-waitDone
			err = fmt.Errorf("write bootstrap JSON to fd %d: %w", bootstrapFd, errors.Join(writeErr, closeErr))
			s.setErrorStatus(err)
			return err
		}
	} else {
		_, writeErr := stdinPipe.Write(bootBytes)
		closeErr := stdinPipe.Close()
		if writeErr != nil || closeErr != nil {
			if telemetryW != nil {
				_ = telemetryW.Close()
			}
			_ = cmd.Process.Kill()
			<-waitDone
			err = fmt.Errorf("write bootstrap JSON to stdin: %w", errors.Join(writeErr, closeErr))
			s.setErrorStatus(err)
			return err
		}
	}

	s.mu.Lock()
	s.cmd = cmd
	s.telemetryW = telemetryW
	s.waitDone = waitDone
	s.baseURL = targetURL
	s.proxy = s.buildReverseProxy(targetURL)
	s.status = UpstreamStatus{
		Mode:      "managed",
		Enabled:   true,
		Running:   true,
		PID:       cmd.Process.Pid,
		URL:       targetURL.String(),
		EntryPath: s.opts.EntryPath,
		StartedAt: time.Now().UTC().Format(time.RFC3339Nano),
	}
	s.mu.Unlock()

	desc, err := s.waitForReady(ctx, targetURL, waitDone)
	if err != nil {
		s.setErrorStatus(fmt.Errorf("%w (output: %s)", err, strings.TrimSpace(s.outputTail.String())))
		_ = s.Stop(context.Background())
		return err
	}

	s.mu.Lock()
	s.status.Ready = true
	s.status.LastError = ""
	s.status.EnvironmentID = desc.EnvironmentID
	s.status.ServerVersion = desc.ServerVersion
	s.mu.Unlock()
	return nil
}

// Stop requests graceful shutdown via desktopShutdownRequest and falls back to SIGTERM/SIGKILL.
func (s *Supervisor) Stop(ctx context.Context) error {
	s.mu.Lock()
	cmd := s.cmd
	telemetryW := s.telemetryW
	waitDone := s.waitDone
	s.cmd = nil
	s.telemetryW = nil
	s.waitDone = nil
	s.status.Ready = false
	if s.status.Mode == "external" {
		s.status.Running = false
	}
	s.mu.Unlock()

	s.tokenMu.Lock()
	s.cachedBearerToken = ""
	s.cachedBearerExp = time.Time{}
	s.validatedCache = make(map[string]cachedUpstreamSession)
	s.tokenMu.Unlock()

	if cmd == nil || waitDone == nil {
		if telemetryW != nil {
			_ = telemetryW.Close()
		}
		return nil
	}

	if telemetryW != nil {
		shutdownLine, _ := json.Marshal(desktopShutdownRequest{
			Version: 1,
			Type:    "desktopShutdownRequest",
		})
		shutdownLine = append(shutdownLine, '\n')
		_, _ = telemetryW.Write(shutdownLine)
		_ = telemetryW.Close()

		grace := s.opts.StopGraceTimeout
		if grace <= 0 {
			grace = defaultStopGrace
		}
		timer := time.NewTimer(grace)
		defer timer.Stop()

		if ctx == nil {
			ctx = context.Background()
		}

		select {
		case err := <-waitDone:
			return normalizeWaitErr(err)
		case <-timer.C:
		case <-ctx.Done():
		}
	} else {
		select {
		case err := <-waitDone:
			return normalizeWaitErr(err)
		default:
		}
	}

	if runtime.GOOS != "windows" && cmd.Process != nil {
		_ = cmd.Process.Signal(syscall.SIGTERM)
		termTimer := time.NewTimer(1500 * time.Millisecond)
		defer termTimer.Stop()
		select {
		case err := <-waitDone:
			return normalizeWaitErr(err)
		case <-termTimer.C:
		}
	}

	if cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
	err := <-waitDone
	if runtime.GOOS == "windows" {
		return nil
	}
	return normalizeWaitErr(err)
}

// RestartWithEntry gracefully restarts a managed upstream Node server onto entryPath
// (used for Desktop Server OTA hot-swaps and startup fallbacks). If starting the new
// entrypoint fails, it automatically rolls back to the previous entrypoint when available.
func (s *Supervisor) RestartWithEntry(ctx context.Context, entryPath string) error {
	s.restartMu.Lock()
	defer s.restartMu.Unlock()

	trimmed := strings.TrimSpace(entryPath)
	if trimmed == "" {
		return errors.New("upstream entry path is empty")
	}

	s.mu.RLock()
	standalone := s.opts.Standalone
	externalURL := strings.TrimSpace(s.opts.ExternalURL)
	prevEntry := s.opts.EntryPath
	ready := s.status.Ready
	s.mu.RUnlock()

	if standalone || externalURL != "" {
		return nil
	}
	if !fileExists(trimmed) {
		return fmt.Errorf("upstream entry not found at %s", trimmed)
	}
	if ready && filepath.Clean(prevEntry) == filepath.Clean(trimmed) {
		return nil
	}

	if ctx == nil {
		ctx = context.Background()
	}
	stopCtx, cancelStop := context.WithTimeout(ctx, 8*time.Second)
	_ = s.Stop(stopCtx)
	cancelStop()

	s.mu.Lock()
	s.startedOnce = false
	s.opts.EntryPath = trimmed
	s.mu.Unlock()

	if err := s.Start(ctx); err != nil {
		if prevEntry != "" && filepath.Clean(prevEntry) != filepath.Clean(trimmed) && fileExists(prevEntry) {
			s.mu.Lock()
			s.startedOnce = false
			s.opts.EntryPath = prevEntry
			s.mu.Unlock()
			rollbackCtx, cancelRollback := context.WithTimeout(context.Background(), s.opts.ReadinessTimeout)
			_ = s.Start(rollbackCtx)
			cancelRollback()
		}
		return err
	}
	return nil
}

// Status returns a snapshot of the upstream server status.
func (s *Supervisor) Status() UpstreamStatus {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.status
}

// IsReady reports whether an upstream server is active and passed readiness checks.
func (s *Supervisor) IsReady() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.status.Ready && s.baseURL != nil && s.proxy != nil
}

// OwnsScheduling reports whether a managed or external upstream Node server is
// configured to own background schedule execution. Unlike IsReady, it stays true
// across startup, transient unready windows, and OTA/restart transitions so the
// embedded Go scheduler does not race ahead and fire schedules while upstream
// restarts. Returns false in standalone mode or when no upstream is configured.
func (s *Supervisor) OwnsScheduling() bool {
	if s == nil {
		return false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.opts.Standalone {
		return false
	}
	if strings.TrimSpace(s.opts.ExternalURL) != "" {
		return true
	}
	switch s.status.Mode {
	case "managed", "external":
		return true
	case "standalone", "unavailable":
		return false
	default:
		// e.g. "error" after a configured managed upstream failed to start or crashed.
		return s.status.Enabled || fileExists(s.opts.EntryPath)
	}
}

// ReverseProxy returns an http.Handler forwarding HTTP & WebSocket upgrade requests to upstream,
// or returning 503 Service Unavailable in standalone / unready states.
func (s *Supervisor) ReverseProxy() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.RLock()
		ready := s.status.Ready
		proxy := s.proxy
		mode := s.status.Mode
		s.mu.RUnlock()

		if !ready || proxy == nil {
			writeUpstreamUnavailable(w, mode == "standalone")
			return
		}
		proxy.ServeHTTP(w, r)
	})
}

// FetchProviders queries the upstream server's provider catalog and tags returned items with source="upcomputer".
func (s *Supervisor) FetchProviders(ctx context.Context) ([]domain.ProviderInfo, error) {
	s.mu.RLock()
	ready := s.status.Ready
	baseURL := s.baseURL
	s.mu.RUnlock()

	if !ready || baseURL == nil {
		return nil, nil
	}

	endpoint := baseURL.ResolveReference(&url.URL{Path: "/api/extensions/botvis.core/providers"})
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if tok, err := s.ExchangeDesktopBearerToken(ctx); err == nil && tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	} else if boot := s.currentBootstrapToken(); boot != "" {
		req.Header.Set("Authorization", "Bearer "+boot)
	}

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch upstream providers: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("upstream providers returned HTTP %d", resp.StatusCode)
	}

	var envelope struct {
		Providers []domain.ProviderInfo `json:"providers"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&envelope); err != nil {
		return nil, fmt.Errorf("decode upstream providers: %w", err)
	}
	for i := range envelope.Providers {
		if envelope.Providers[i].Source == "" {
			envelope.Providers[i].Source = "upcomputer"
		}
	}
	return envelope.Providers, nil
}

// ExchangeDesktopBearerToken exchanges the rotating desktop bootstrap token at upstream POST /oauth/token
// for a bearer access_token compatible with /api/auth/session and /api/auth/websocket-ticket.
// Returns "", nil when upstream is not ready/running (e.g. standalone mode).
func (s *Supervisor) ExchangeDesktopBearerToken(ctx context.Context) (string, error) {
	s.mu.RLock()
	ready := s.status.Ready
	baseURL := s.baseURL
	s.mu.RUnlock()

	if !ready || baseURL == nil {
		return "", nil
	}

	s.tokenMu.Lock()
	defer s.tokenMu.Unlock()

	now := time.Now().UTC()
	if s.cachedBearerToken != "" && now.Add(60*time.Second).Before(s.cachedBearerExp) {
		return s.cachedBearerToken, nil
	}

	bootTok := s.currentBootstrapToken()
	if bootTok == "" {
		return "", errors.New("desktop bootstrap token is empty")
	}

	form := url.Values{}
	form.Set("grant_type", "urn:ietf:params:oauth:grant-type:token-exchange")
	form.Set("subject_token", bootTok)
	form.Set("subject_token_type", "urn:t3:params:oauth:token-type:environment-bootstrap")
	form.Set("requested_token_type", "urn:ietf:params:oauth:token-type:access_token")
	form.Set("client_label", "Botvis Desktop")
	form.Set("client_device_type", "desktop")

	endpoint := baseURL.ResolveReference(&url.URL{Path: "/oauth/token"})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("exchange desktop bearer token: %w", err)
	}
	defer resp.Body.Close()

	bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("upstream /oauth/token returned HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(bodyBytes)))
	}

	var tokenResp struct {
		AccessToken string  `json:"access_token"`
		ExpiresIn   float64 `json:"expires_in"`
	}
	if err := json.Unmarshal(bodyBytes, &tokenResp); err != nil {
		return "", fmt.Errorf("decode /oauth/token response: %w", err)
	}
	if strings.TrimSpace(tokenResp.AccessToken) == "" {
		return "", errors.New("upstream /oauth/token returned empty access_token")
	}

	ttl := time.Hour
	if tokenResp.ExpiresIn > 0 {
		ttl = time.Duration(tokenResp.ExpiresIn * float64(time.Second))
	}
	s.cachedBearerToken = tokenResp.AccessToken
	s.cachedBearerExp = now.Add(ttl)
	return s.cachedBearerToken, nil
}

// PairingCredential is a one-time remote pairing credential minted by the upstream Node server.
type PairingCredential struct {
	ID         string `json:"id"`
	Credential string `json:"credential"`
	Label      string `json:"label,omitempty"`
	ExpiresAt  string `json:"expiresAt"`
}

// CreatePairingCredential asks the upstream Node server for a one-time pairing token
// usable by remote web and mobile clients via POST /oauth/token.
func (s *Supervisor) CreatePairingCredential(ctx context.Context, label *string) (PairingCredential, error) {
	s.mu.RLock()
	ready := s.status.Ready
	baseURL := s.baseURL
	s.mu.RUnlock()

	if !ready || baseURL == nil {
		return PairingCredential{}, errors.New("upstream backend is not ready")
	}

	bearer, err := s.ExchangeDesktopBearerToken(ctx)
	if err != nil {
		return PairingCredential{}, err
	}
	if strings.TrimSpace(bearer) == "" {
		return PairingCredential{}, errors.New("upstream desktop bearer token unavailable")
	}

	payload := map[string]any{}
	if label != nil && strings.TrimSpace(*label) != "" {
		payload["label"] = strings.TrimSpace(*label)
	}
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return PairingCredential{}, err
	}

	endpoint := baseURL.ResolveReference(&url.URL{Path: "/api/auth/pairing-token"})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), bytes.NewReader(bodyBytes))
	if err != nil {
		return PairingCredential{}, err
	}
	req.Header.Set("Authorization", "Bearer "+bearer)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return PairingCredential{}, fmt.Errorf("create upstream pairing credential: %w", err)
	}
	defer resp.Body.Close()

	respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return PairingCredential{}, fmt.Errorf("upstream /api/auth/pairing-token returned HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(respBytes)))
	}

	var cred PairingCredential
	if err := json.Unmarshal(respBytes, &cred); err != nil {
		return PairingCredential{}, fmt.Errorf("decode /api/auth/pairing-token response: %w", err)
	}
	if strings.TrimSpace(cred.Credential) == "" {
		return PairingCredential{}, errors.New("upstream /api/auth/pairing-token returned empty credential")
	}
	return cred, nil
}

// ValidateAccessToken verifies an upstream-issued Bearer token via /api/auth/session and returns its granted scopes.
func (s *Supervisor) ValidateAccessToken(ctx context.Context, token string) ([]string, bool) {
	token = strings.TrimSpace(token)
	if token == "" {
		return nil, false
	}

	s.mu.RLock()
	ready := s.status.Ready
	baseURL := s.baseURL
	s.mu.RUnlock()
	if !ready || baseURL == nil {
		return nil, false
	}

	now := time.Now().UTC()
	cacheKey := auth.HashTokenSHA256(token)

	s.tokenMu.Lock()
	if s.cachedBearerToken != "" && token == s.cachedBearerToken && now.Before(s.cachedBearerExp) {
		s.tokenMu.Unlock()
		return []string{"access:write", "environment:maintain", "orchestration:operate", "orchestration:read"}, true
	}
	if entry, ok := s.validatedCache[cacheKey]; ok && now.Before(entry.expiresAt) {
		scopes := append([]string(nil), entry.scopes...)
		s.tokenMu.Unlock()
		return scopes, true
	}
	s.tokenMu.Unlock()

	endpoint := baseURL.ResolveReference(&url.URL{Path: "/api/auth/session"})
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return nil, false
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, false
	}

	var sess struct {
		Authenticated bool     `json:"authenticated"`
		Scopes        []string `json:"scopes"`
		Permissions   []string `json:"permissions"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&sess); err != nil || !sess.Authenticated {
		return nil, false
	}

	granted := sess.Permissions
	if len(granted) == 0 {
		granted = sess.Scopes
	}
	if len(granted) == 0 {
		return nil, false
	}

	s.tokenMu.Lock()
	s.validatedCache[cacheKey] = cachedUpstreamSession{
		scopes:    append([]string(nil), granted...),
		expiresAt: now.Add(5 * time.Second),
	}
	s.tokenMu.Unlock()
	return granted, true
}

// ValidateCookieHeader verifies an upstream browser session cookie via /api/auth/session
// and returns its granted scopes.
func (s *Supervisor) ValidateCookieHeader(ctx context.Context, cookieHeader string) ([]string, bool) {
	cookieHeader = strings.TrimSpace(cookieHeader)
	if cookieHeader == "" || !strings.Contains(cookieHeader, "t3_session") {
		return nil, false
	}

	s.mu.RLock()
	ready := s.status.Ready
	baseURL := s.baseURL
	s.mu.RUnlock()
	if !ready || baseURL == nil {
		return nil, false
	}

	now := time.Now().UTC()
	cacheKey := "cookie:" + auth.HashTokenSHA256(cookieHeader)

	s.tokenMu.Lock()
	if entry, ok := s.validatedCache[cacheKey]; ok && now.Before(entry.expiresAt) {
		scopes := append([]string(nil), entry.scopes...)
		s.tokenMu.Unlock()
		return scopes, true
	}
	s.tokenMu.Unlock()

	endpoint := baseURL.ResolveReference(&url.URL{Path: "/api/auth/session"})
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return nil, false
	}
	req.Header.Set("Cookie", cookieHeader)
	req.Header.Set("Accept", "application/json")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, false
	}

	var sess struct {
		Authenticated bool     `json:"authenticated"`
		Scopes        []string `json:"scopes"`
		Permissions   []string `json:"permissions"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&sess); err != nil || !sess.Authenticated {
		return nil, false
	}

	granted := sess.Permissions
	if len(granted) == 0 {
		granted = sess.Scopes
	}
	if len(granted) == 0 {
		return nil, false
	}

	s.tokenMu.Lock()
	s.validatedCache[cacheKey] = cachedUpstreamSession{
		scopes:    append([]string(nil), granted...),
		expiresAt: now.Add(5 * time.Second),
	}
	s.tokenMu.Unlock()
	return granted, true
}

func (s *Supervisor) buildReverseProxy(target *url.URL) http.Handler {
	rp := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			pr.SetXForwarded()
			if pr.In.Header.Get("X-Botvis-Relay-Forwarded") == "1" && pr.In.URL.Path == defaultReadinessPath {
				pr.Out.Header.Del("Accept-Encoding")
			}
		},
		ModifyResponse: func(resp *http.Response) error {
			// The Go gateway's corsMiddleware owns CORS headers (including echoing
			// wails://localhost with credentials). Strip upstream Access-Control-*
			// headers so ReverseProxy does not append duplicate Access-Control-Allow-Origin
			// values (e.g. "wails://localhost" + "*") that WKWebView rejects with "Load failed".
			resp.Header.Del("Access-Control-Allow-Origin")
			resp.Header.Del("Access-Control-Allow-Credentials")
			resp.Header.Del("Access-Control-Allow-Methods")
			resp.Header.Del("Access-Control-Allow-Headers")
			resp.Header.Del("Access-Control-Expose-Headers")
			resp.Header.Del("Access-Control-Max-Age")

			// Path-routed public relays (/m/<machineId>/...) rewrite external URLs and forward
			// stateless tunnel frames, so disable client DPoP renewal to keep Bearer tokens working cleanly.
			if resp.Request != nil &&
				resp.Request.Header.Get("X-Botvis-Relay-Forwarded") == "1" &&
				resp.Request.URL.Path == defaultReadinessPath &&
				resp.StatusCode == http.StatusOK &&
				resp.Body != nil {
				raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
				_ = resp.Body.Close()
				if err != nil {
					return err
				}
				var doc map[string]any
				if err := json.Unmarshal(raw, &doc); err == nil {
					if caps, ok := doc["capabilities"].(map[string]any); ok {
						caps["accessTokenRenewal"] = false
						if rewritten, mErr := json.Marshal(doc); mErr == nil {
							raw = rewritten
						}
					}
				}
				resp.Body = io.NopCloser(bytes.NewReader(raw))
				resp.ContentLength = int64(len(raw))
				resp.Header.Set("Content-Length", strconv.Itoa(len(raw)))
			}
			return nil
		},
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			writeUpstreamUnavailable(w, false)
		},
	}
	return rp
}

func (s *Supervisor) waitForReady(ctx context.Context, target *url.URL, exitCh <-chan error) (environmentDescriptor, error) {
	readinessURL := target.ResolveReference(&url.URL{Path: defaultReadinessPath}).String()
	deadline := time.Now().Add(s.opts.ReadinessTimeout)

	for {
		if ctx.Err() != nil {
			return environmentDescriptor{}, ctx.Err()
		}
		if exitCh != nil {
			select {
			case err, ok := <-exitCh:
				if !ok || err == nil {
					return environmentDescriptor{}, errors.New("upstream exited before becoming ready")
				}
				return environmentDescriptor{}, fmt.Errorf("upstream exited before becoming ready: %w", err)
			default:
			}
		}

		reqCtx, cancel := context.WithTimeout(ctx, 1*time.Second)
		req, _ := http.NewRequestWithContext(reqCtx, http.MethodGet, readinessURL, nil)
		resp, err := s.httpClient.Do(req)
		if err == nil {
			var desc environmentDescriptor
			bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
			_ = resp.Body.Close()
			cancel()
			if resp.StatusCode == http.StatusOK {
				_ = json.Unmarshal(bodyBytes, &desc)
				return desc, nil
			}
		} else {
			cancel()
		}

		if time.Now().After(deadline) {
			return environmentDescriptor{}, fmt.Errorf("timed out after %s waiting for upstream readiness at %s", s.opts.ReadinessTimeout, readinessURL)
		}

		select {
		case <-ctx.Done():
			return environmentDescriptor{}, ctx.Err()
		case <-time.After(s.opts.PollInterval):
		}
	}
}

func (s *Supervisor) currentBootstrapToken() string {
	if strings.TrimSpace(s.opts.BootstrapSecret) != "" {
		return auth.DeriveDesktopBootstrapToken(s.opts.BootstrapSecret, time.Now().UTC())
	}
	return s.opts.BootstrapToken
}

func (s *Supervisor) buildChildEnv() []string {
	base := os.Environ()
	overrides := map[string]string{}
	if s.opts.BaseDir != "" {
		overrides["BOTVIS_HOME"] = s.opts.BaseDir
		overrides["BOTVIS_HOME_DIR"] = s.opts.BaseDir
		overrides["UPCOMPUTER_HOME"] = s.opts.BaseDir
		overrides["T3CODE_HOME"] = s.opts.BaseDir
	}
	if dataDir := strings.TrimSpace(s.opts.DataDir); dataDir != "" {
		overrides["BOTVIS_DATA_DIR"] = dataDir
	} else if s.opts.BaseDir != "" {
		overrides["BOTVIS_DATA_DIR"] = s.opts.BaseDir
	}
	if webDistDir := strings.TrimSpace(s.opts.WebDistDir); webDistDir != "" && fileExists(filepath.Join(webDistDir, "index.html")) {
		overrides["BOTVIS_WEB_DIST"] = webDistDir
	}
	if ver := strings.TrimSpace(s.opts.DesktopVersion); ver != "" {
		overrides["T3CODE_DESKTOP_VERSION"] = ver
	}
	hasBackendURLEnv := false
	for _, entry := range base {
		if k, _, ok := strings.Cut(entry, "="); ok && k == "BOTVIS_BACKEND_URL" {
			hasBackendURLEnv = true
			break
		}
	}
	if !hasBackendURLEnv {
		if backendURL := strings.TrimSpace(s.opts.BackendURL); backendURL != "" {
			overrides["BOTVIS_BACKEND_URL"] = backendURL
		}
	}
	if nodeBin := strings.TrimSpace(s.opts.NodeBinary); filepath.IsAbs(nodeBin) {
		nodeDir := filepath.Dir(nodeBin)
		pathKey := "PATH"
		existingPath := ""
		for _, entry := range base {
			if k, v, ok := strings.Cut(entry, "="); ok && strings.EqualFold(k, "PATH") {
				pathKey = k
				existingPath = v
				break
			}
		}
		if existingPath == "" {
			overrides[pathKey] = nodeDir
		} else if !strings.Contains(existingPath, nodeDir) {
			overrides[pathKey] = nodeDir + string(os.PathListSeparator) + existingPath
		}
	}
	out := make([]string, 0, len(base)+len(overrides))
	for _, entry := range base {
		k, _, ok := strings.Cut(entry, "=")
		if ok {
			if _, skip := overrides[k]; skip {
				continue
			}
		}
		out = append(out, entry)
	}
	for k, v := range overrides {
		out = append(out, k+"="+v)
	}
	return out
}

func (s *Supervisor) setErrorStatus(err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.status.Mode = "error"
	s.status.Ready = false
	if err != nil {
		s.status.LastError = err.Error()
	}
}

func writeUpstreamUnavailable(w http.ResponseWriter, standalone bool) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusServiceUnavailable)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error":      "upstream server unavailable",
		"code":       "UPSTREAM_UNAVAILABLE",
		"standalone": standalone,
	})
}

func pickFreePort(host string) (int, error) {
	ln, err := net.Listen("tcp", net.JoinHostPort(host, "0"))
	if err != nil {
		return 0, fmt.Errorf("allocate free port: %w", err)
	}
	defer ln.Close()
	addr, ok := ln.Addr().(*net.TCPAddr)
	if !ok {
		return 0, errors.New("unexpected listener address type")
	}
	return addr.Port, nil
}

func bootstrapPipeStrategy(goos string) (useExtraBootFd bool, bootstrapFd int, telemetryFd int) {
	if goos == "windows" {
		// Go's os/exec does not support ExtraFiles on Windows, so fd >= 3 cannot be inherited.
		return false, 0, 0
	}
	return true, 3, 4
}

func fileExists(path string) bool {
	if strings.TrimSpace(path) == "" {
		return false
	}
	st, err := os.Stat(path)
	return err == nil && !st.IsDir()
}

func normalizeWaitErr(err error) error {
	if err == nil {
		return nil
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		// Exit codes 0, 130 (SIGINT/SIGTERM graceful stop in Node), or 143 (SIGTERM) are normal on Stop.
		code := exitErr.ExitCode()
		if code == 0 || code == 130 || code == 143 {
			return nil
		}
	}
	return err
}

// ringBuffer keeps the tail of subprocess stdout/stderr for diagnostics safely across goroutines.
type ringBuffer struct {
	mu  sync.Mutex
	max int
	buf bytes.Buffer
}

func newRingBuffer(maxBytes int) *ringBuffer {
	return &ringBuffer{max: maxBytes}
}

func (r *ringBuffer) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(p) >= r.max {
		r.buf.Reset()
		r.buf.Write(p[len(p)-r.max:])
		return len(p), nil
	}
	if r.buf.Len()+len(p) > r.max {
		excess := r.buf.Len() + len(p) - r.max
		data := r.buf.Bytes()[excess:]
		r.buf.Reset()
		r.buf.Write(data)
	}
	r.buf.Write(p)
	return len(p), nil
}

func (r *ringBuffer) String() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.buf.String()
}

var _ = bufio.ErrTooLong // reserved if line-based scanning is added later
