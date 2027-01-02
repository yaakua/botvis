// Package bootstrap composes all Botvis Go control-plane packages into a runnable runtime
// shared by cmd/botvis-desktop and cmd/botvis-server.
package bootstrap

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/auth"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/discovery"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/execution"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/gateway"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/governance"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/inbox"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/relay"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/router"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/scheduler"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/updater"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/upstream"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/vault"
)

const defaultShutdownTimeout = 5 * time.Second

type controlPlane struct {
	domain.DiscoveryService
	domain.RouterService
	domain.InboxService
	domain.SchedulerService
	domain.ExecutionService
	domain.GovernanceService
	domain.VaultService
	store *store.Store
}

var _ domain.ControlPlane = (*controlPlane)(nil)

func (c *controlPlane) Close() error {
	if c.store == nil {
		return nil
	}
	return c.store.Close()
}

// Options configures Botvis control-plane initialization.
type Options struct {
	Cfg              *config.Config
	Logger           *slog.Logger
	BootstrapSecret  string
	HostID           string
	ExternalUpstream string
	BackendURL       string
	DesktopVersion   string
}

// Runtime holds all initialized Botvis services and manages their lifecycle.
type Runtime struct {
	Cfg          config.Config
	Store        *store.Store
	Discovery    *discovery.Service
	Router       *router.Service
	Inbox        *inbox.Service
	Scheduler    *scheduler.Service
	Execution    *execution.Service
	Governance   *governance.Service
	Vault        *vault.Service
	ControlPlane domain.ControlPlane
	Auth         *auth.Service
	Relay        *relay.Service
	Upstream     *upstream.Supervisor
	Gateway      *gateway.Server

	logger   *slog.Logger
	cancel   context.CancelFunc
	stopOnce sync.Once
}

// Start initializes configuration, SQLite storage, all Botvis domain/auth/relay/upstream services,
// and constructs the HTTP/SSE/WS gateway, then starts background loops (scheduler, relay, upstream).
func Start(ctx context.Context, opts Options) (*Runtime, error) {
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}

	var cfg config.Config
	var err error
	if opts.Cfg != nil {
		cfg = *opts.Cfg
	} else {
		cfg, err = config.Load()
		if err != nil {
			return nil, err
		}
	}

	cfg.FillDerivedPaths()
	cfg.WebDistDir = ResolveWebDistDirForHome(cfg.WebDistDir, cfg.BaseDir, opts.DesktopVersion)
	var fallbackUpstreamEntry string
	cfg.UpstreamEntry, fallbackUpstreamEntry = ResolveUpstreamEntryForHome(cfg.UpstreamEntry, cfg.BaseDir, opts.DesktopVersion)
	if err := cfg.EnsureDirs(); err != nil {
		return nil, fmt.Errorf("ensure runtime directories: %w", err)
	}

	st, err := store.Open(ctx, store.Options{
		DBPath:       cfg.DBPath,
		DataDir:      cfg.DataDir,
		AssetsDir:    cfg.AssetsDir,
		BackupsDir:   cfg.BackupsDir,
		ArtifactsDir: cfg.ArtifactsDir,
	})
	if err != nil {
		return nil, fmt.Errorf("open control-plane store: %w", err)
	}

	cleanupOnError := func() {
		_ = st.Close()
	}

	secret, err := resolveOrCreateBootstrapSecret(cfg.DesktopStateDir, opts.BootstrapSecret)
	if err != nil {
		cleanupOnError()
		return nil, fmt.Errorf("resolve bootstrap secret: %w", err)
	}

	authSvc := auth.NewService(st, secret)
	relaySvc := relay.NewService(st)

	externalURL := strings.TrimSpace(opts.ExternalUpstream)
	if externalURL == "" {
		externalURL = strings.TrimSpace(os.Getenv("BOTVIS_UPSTREAM_URL"))
	}

	upstreamSup := upstream.NewSupervisor(upstream.Options{
		Standalone:      cfg.Standalone,
		ExternalURL:     externalURL,
		NodeBinary:      ResolveNodeBinary(""),
		EntryPath:       cfg.UpstreamEntry,
		RepoRoot:        cfg.RepoRoot,
		BaseDir:         cfg.BaseDir,
		DataDir:         cfg.DataDir,
		WebDistDir:      cfg.WebDistDir,
		Host:            config.DefaultHost,
		Port:            cfg.UpstreamPort,
		BootstrapToken:  authSvc.CurrentBootstrapToken(),
		BootstrapSecret: authSvc.BootstrapSecret(),
		BackendURL:      opts.BackendURL,
		DesktopVersion:  opts.DesktopVersion,
	})

	discSvc := discovery.NewService(st, opts.HostID)
	routerSvc := router.NewService(st, discSvc)
	execSvc := execution.NewService(st, execution.WithUpstreamProviders(upstreamSup.FetchProviders))
	govSvc := governance.NewService(st, cfg)
	vaultSvc := vault.NewService(st, vault.Options{
		VaultPath:   cfg.VaultPath,
		Keychain:    execSvc.Keychain(),
		UseKeychain: strings.TrimSpace(os.Getenv("BOTVIS_VAULT_USE_KEYCHAIN")) == "1",
	})
	inboxSvc := inbox.NewService(
		st,
		inbox.WithRouter(routerSvc),
		inbox.WithExecution(execSvc),
		inbox.WithGovernance(govSvc),
	)
	schedSvc := scheduler.NewService(
		st,
		inboxSvc,
		scheduler.WithRouter(routerSvc),
		scheduler.WithGovernance(govSvc),
		scheduler.WithExecution(execSvc),
		scheduler.WithSkipBackgroundTick(upstreamSup.OwnsScheduling),
	)

	cp := &controlPlane{
		DiscoveryService:  discSvc,
		RouterService:     routerSvc,
		InboxService:      inboxSvc,
		SchedulerService:  schedSvc,
		ExecutionService:  execSvc,
		GovernanceService: govSvc,
		VaultService:      vaultSvc,
		store:             st,
	}

	gw := gateway.NewServer(gateway.Options{
		ControlPlane: cp,
		Store:        st,
		Auth:         authSvc,
		Relay:        relaySvc,
		Upstream:     upstreamSup,
		Cfg:          cfg,
	})

	runCtx, cancel := context.WithCancel(context.Background())

	rt := &Runtime{
		Cfg:          cfg,
		Store:        st,
		Discovery:    discSvc,
		Router:       routerSvc,
		Inbox:        inboxSvc,
		Scheduler:    schedSvc,
		Execution:    execSvc,
		Governance:   govSvc,
		Vault:        vaultSvc,
		ControlPlane: cp,
		Auth:         authSvc,
		Relay:        relaySvc,
		Upstream:     upstreamSup,
		Gateway:      gw,
		logger:       logger,
		cancel:       cancel,
	}

	if err := upstreamSup.Start(ctx); err != nil {
		if ctx.Err() != nil {
			cancel()
			_ = cp.Close()
			return nil, err
		}
		if fallbackUpstreamEntry != "" &&
			filepath.Clean(fallbackUpstreamEntry) != filepath.Clean(cfg.UpstreamEntry) &&
			isRegularFile(fallbackUpstreamEntry) {
			logger.Warn("staged server OTA failed to start; falling back to bundled server", "otaEntry", cfg.UpstreamEntry, "fallbackEntry", fallbackUpstreamEntry, "error", err)
			if fbErr := upstreamSup.RestartWithEntry(ctx, fallbackUpstreamEntry); fbErr != nil {
				logger.Warn("bundled upstream fallback failed; continuing in standalone/degraded mode", "error", fbErr)
			}
		} else {
			logger.Warn("upstream startup failed; continuing in standalone/degraded mode", "error", err)
		}
	}

	schedSvc.Start(runCtx)
	if err := relaySvc.Start(runCtx); err != nil {
		logger.Warn("relay startup failed; continuing without relay", "error", err)
	}

	return rt, nil
}

// Stop gracefully shuts down scheduler, upstream, relay, HTTP gateway, and SQLite store.
// It is safe and idempotent to call multiple times.
func (r *Runtime) Stop(ctx context.Context) error {
	if r == nil {
		return nil
	}
	var errs []error
	r.stopOnce.Do(func() {
		if r.cancel != nil {
			r.cancel()
		}
		stopCtx := ctx
		var cancel context.CancelFunc
		if stopCtx == nil {
			stopCtx, cancel = context.WithTimeout(context.Background(), defaultShutdownTimeout)
			defer cancel()
		}

		if r.Scheduler != nil {
			r.Scheduler.Stop()
		}
		if r.Upstream != nil {
			if err := r.Upstream.Stop(stopCtx); err != nil {
				errs = append(errs, fmt.Errorf("stop upstream: %w", err))
			}
		}
		if r.Relay != nil {
			r.Relay.Stop()
		}
		if r.Gateway != nil {
			if err := r.Gateway.Shutdown(stopCtx); err != nil {
				errs = append(errs, fmt.Errorf("shutdown gateway: %w", err))
			}
		}
		if r.ControlPlane != nil {
			if err := r.ControlPlane.Close(); err != nil {
				errs = append(errs, fmt.Errorf("close control plane: %w", err))
			}
		}
	})
	return errors.Join(errs...)
}

// ResolveWebDistDirForHome prefers a verified Web OTA bundle staged for shellVersion
// when configuredDir does not point to an existing local web dist, then falls back to ResolveWebDistDir.
func ResolveWebDistDirForHome(configuredDir string, baseDir string, shellVersion string) string {
	if !HasIndexHTML(configuredDir) && strings.TrimSpace(os.Getenv("BOTVIS_DESKTOP_OTA_ENABLED")) != "0" {
		if otaDir := updater.ResolveActiveWebOTADir(baseDir, shellVersion); HasIndexHTML(otaDir) {
			return otaDir
		}
	}
	return ResolveWebDistDir(configuredDir)
}

// ResolveWebDistDir returns configuredDir if it contains index.html, otherwise checks
// packaged macOS Resources/web and sibling web directories beside the executable.
func ResolveWebDistDir(configuredDir string) string {
	candidates := []string{}
	if trimmed := strings.TrimSpace(configuredDir); trimmed != "" {
		candidates = append(candidates, trimmed)
	}
	if exe, err := os.Executable(); err == nil && strings.TrimSpace(exe) != "" {
		execDir := filepath.Dir(exe)
		candidates = append(candidates,
			filepath.Join(execDir, "..", "Resources", "web"),
			filepath.Join(execDir, "web"),
		)
	}
	for _, candidate := range candidates {
		if HasIndexHTML(candidate) {
			return candidate
		}
	}
	return strings.TrimSpace(configuredDir)
}

// HasIndexHTML reports whether dir contains an index.html file.
func HasIndexHTML(dir string) bool {
	if strings.TrimSpace(dir) == "" {
		return false
	}
	info, err := os.Stat(filepath.Join(dir, "index.html"))
	return err == nil && !info.IsDir()
}

// ResolveUpstreamEntryForHome prefers a verified Desktop Server OTA bundle staged for shellVersion
// when configuredEntry does not point to an existing local entrypoint, linking node_modules to the
// packaged shell's server directory and returning the bundled entrypoint as a startup fallback.
func ResolveUpstreamEntryForHome(configuredEntry string, baseDir string, shellVersion string) (entryPath string, bundledFallback string) {
	bundledFallback = ResolveUpstreamEntry("")
	if isRegularFile(configuredEntry) {
		return strings.TrimSpace(configuredEntry), bundledFallback
	}
	if strings.TrimSpace(os.Getenv("BOTVIS_DESKTOP_OTA_ENABLED")) != "0" {
		if activeOTA := updater.ResolveActiveServerOTA(baseDir, shellVersion); activeOTA != nil {
			bundledServerDir := ""
			if bundledFallback != "" {
				bundledServerDir = filepath.Dir(filepath.Dir(bundledFallback))
			}
			if err := updater.EnsureServerOTANodeModulesLink(activeOTA.Dir, bundledServerDir); err == nil {
				return activeOTA.EntryPath, bundledFallback
			}
		}
	}
	return ResolveUpstreamEntry(configuredEntry), bundledFallback
}

// BundledServerDir returns the packaged server root directory containing node_modules and dist/,
// or "" if the executable is not running beside a packaged server bundle.
func BundledServerDir() string {
	bundledEntry := ResolveUpstreamEntry("")
	if !isRegularFile(bundledEntry) {
		return ""
	}
	return filepath.Dir(filepath.Dir(bundledEntry))
}

// ResolveUpstreamEntry returns configuredEntry if it exists on disk, otherwise checks
// packaged macOS Resources/server/dist/bin.mjs and sibling server/dist/bin.mjs beside the executable.
func ResolveUpstreamEntry(configuredEntry string) string {
	execDir := ""
	if exe, err := os.Executable(); err == nil && strings.TrimSpace(exe) != "" {
		execDir = filepath.Dir(exe)
	}
	return resolveUpstreamEntryFromExecDir(configuredEntry, execDir)
}

func resolveUpstreamEntryFromExecDir(configuredEntry string, execDir string) string {
	candidates := []string{}
	if trimmed := strings.TrimSpace(configuredEntry); trimmed != "" {
		candidates = append(candidates, trimmed)
	}
	if strings.TrimSpace(execDir) != "" {
		candidates = append(candidates,
			filepath.Join(execDir, "..", "Resources", "server", "dist", "bin.mjs"),
			filepath.Join(execDir, "server", "dist", "bin.mjs"),
		)
	}
	for _, candidate := range candidates {
		if isRegularFile(candidate) {
			return candidate
		}
	}
	return strings.TrimSpace(configuredEntry)
}

// ResolveNodeBinary resolves the Node.js executable for launching the bundled upstream server.
// Precedence: explicit override / BOTVIS_NODE_BIN, bundled node inside the app package,
// PATH lookup, and common macOS/Linux install paths when launched from Finder/GUI.
func ResolveNodeBinary(configuredNode string) string {
	execDir := ""
	if exe, err := os.Executable(); err == nil && strings.TrimSpace(exe) != "" {
		execDir = filepath.Dir(exe)
	}
	return resolveNodeBinaryFromExecDir(configuredNode, execDir)
}

func resolveNodeBinaryFromExecDir(configuredNode string, execDir string) string {
	for _, candidate := range []string{
		strings.TrimSpace(configuredNode),
		strings.TrimSpace(os.Getenv("BOTVIS_NODE_BIN")),
	} {
		if candidate != "" {
			return candidate
		}
	}

	nodeName := "node"
	if runtime.GOOS == "windows" {
		nodeName = "node.exe"
	}
	if strings.TrimSpace(execDir) != "" {
		for _, candidate := range []string{
			filepath.Join(execDir, "..", "Resources", "server", "bin", nodeName),
			filepath.Join(execDir, "server", "bin", nodeName),
		} {
			if isRegularFile(candidate) {
				return candidate
			}
		}
	}

	if found, err := exec.LookPath(nodeName); err == nil && strings.TrimSpace(found) != "" {
		return found
	}

	if runtime.GOOS != "windows" {
		for _, candidate := range []string{
			"/opt/homebrew/bin/node",
			"/usr/local/bin/node",
			"/usr/bin/node",
		} {
			if isRegularFile(candidate) {
				return candidate
			}
		}
	}

	return nodeName
}

func isRegularFile(path string) bool {
	if strings.TrimSpace(path) == "" {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func resolveOrCreateBootstrapSecret(stateDir string, explicit string) (string, error) {
	if s := strings.TrimSpace(explicit); s != "" {
		return s, nil
	}
	for _, envKey := range []string{"BOTVIS_DESKTOP_SECRET", "BOTVIS_BOOTSTRAP_SECRET"} {
		if s := strings.TrimSpace(os.Getenv(envKey)); s != "" {
			return s, nil
		}
	}
	if strings.TrimSpace(stateDir) == "" {
		return auth.GenerateSecret(32)
	}

	secretPath := filepath.Join(stateDir, "bootstrap.secret")
	if raw, err := os.ReadFile(secretPath); err == nil {
		if trimmed := strings.TrimSpace(string(raw)); trimmed != "" {
			return trimmed, nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}

	secret, err := auth.GenerateSecret(32)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return "", err
	}
	if err := os.WriteFile(secretPath, []byte(secret+"\n"), 0o600); err != nil {
		return "", err
	}
	return secret, nil
}
