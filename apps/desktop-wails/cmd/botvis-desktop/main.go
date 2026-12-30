// Command botvis-desktop launches the Botvis native Wails v3 desktop application
// (or a single-port headless HTTP server with --headless) wired to the Go control plane.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/cmd/internal/bootstrap"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/shell"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/updater"
)

var (
	// Injected at build time via -ldflags "-X main.appVersion=... -X main.defaultBackendURL=...".
	appVersion        = ""
	defaultBackendURL = "https://botvis.dev"
)

func resolveAppVersion() string {
	if v := strings.TrimSpace(appVersion); v != "" {
		return v
	}
	return "0.1.0"
}

func resolveBackendURL() string {
	if val, ok := os.LookupEnv("BOTVIS_BACKEND_URL"); ok {
		return strings.TrimSpace(val)
	}
	return strings.TrimSpace(defaultBackendURL)
}

func main() {
	if err := run(); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return
		}
		fmt.Fprintf(os.Stderr, "botvis-desktop: %v\n", err)
		os.Exit(1)
	}
}

func run() error {
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	cfg, err := config.Load()
	if err != nil {
		return err
	}

	sigCtx, stopSignals := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stopSignals()

	return runWithConfig(sigCtx, cfg, runDesktopOptions{
		Logger: logger,
	})
}

type runDesktopOptions struct {
	Logger       *slog.Logger
	HeadlessAddr string
	OnReady      func(listenAddr string, handler *shell.AssetHandler, rt *bootstrap.Runtime)
}

func runWithConfig(ctx context.Context, cfg config.Config, opts runDesktopOptions) error {
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}

	effectiveVersion := resolveAppVersion()
	effectiveBackendURL := resolveBackendURL()

	hasExplicitWebDist := bootstrap.HasIndexHTML(cfg.WebDistDir)
	rt, err := bootstrap.Start(ctx, bootstrap.Options{
		Cfg:            &cfg,
		Logger:         logger,
		BackendURL:     effectiveBackendURL,
		DesktopVersion: effectiveVersion,
	})
	if err != nil {
		return err
	}
	defer func() {
		stopCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if stopErr := rt.Stop(stopCtx); stopErr != nil {
			logger.Warn("shutdown warning", "error", stopErr)
		}
	}()

	var initialWebBundleVersion string
	var webOTAManager *updater.WebOTAManager
	if !hasExplicitWebDist &&
		strings.TrimSpace(effectiveVersion) != "" &&
		strings.TrimSpace(rt.Cfg.DevURL) == "" &&
		strings.TrimSpace(os.Getenv("BOTVIS_DESKTOP_OTA_ENABLED")) != "0" {
		if activeOTA := updater.ResolveActiveWebOTA(rt.Cfg.BaseDir, effectiveVersion); activeOTA != nil {
			initialWebBundleVersion = activeOTA.Version
		}
		webOTAManager = &updater.WebOTAManager{
			BaseDir:      rt.Cfg.BaseDir,
			ShellVersion: effectiveVersion,
			Channel:      strings.TrimSpace(os.Getenv("BOTVIS_UPDATE_CHANNEL")),
		}
	}

	assetOpts := shell.AssetHandlerOptions{
		BaseDir:          rt.Cfg.BaseDir,
		DesktopStateDir:  rt.Cfg.DesktopStateDir,
		WebDistDir:       rt.Cfg.WebDistDir,
		WebBundleVersion: initialWebBundleVersion,
		WebOTAManager:    webOTAManager,
		ApplyServerOTA: func(otaCtx context.Context, serverDir string, entryPath string, version string) error {
			if rt.Upstream == nil {
				return nil
			}
			if err := updater.EnsureServerOTANodeModulesLink(serverDir, bootstrap.BundledServerDir()); err != nil {
				return err
			}
			if err := rt.Upstream.RestartWithEntry(otaCtx, entryPath); err != nil {
				logger.Warn("desktop server OTA hot-swap failed; rolled back to previous server", "version", version, "error", err)
				return err
			}
			logger.Info("desktop server OTA applied", "version", version, "entry", entryPath)
			return nil
		},
		DevURL:         rt.Cfg.DevURL,
		AppVersion:     effectiveVersion,
		BackendURL:     effectiveBackendURL,
		UpdaterContext: ctx,
		BootstrapToken: func() string {
			return rt.Auth.CurrentBootstrapToken()
		},
		BearerToken: func(reqCtx context.Context) (string, error) {
			if rt.Upstream != nil && rt.Upstream.IsReady() {
				tok, err := rt.Upstream.ExchangeDesktopBearerToken(reqCtx)
				if err != nil {
					return "", err
				}
				if tok != "" {
					return tok, nil
				}
			}
			return rt.Auth.CurrentBootstrapToken(), nil
		},
		LocalSecret: rt.Auth.BootstrapSecret(),
	}

	if rt.Cfg.Headless {
		// Headless mode serves the UI, desktop bridge/IPC, and Go gateway on one listener.
		assetOpts.GatewayHandler = rt.Gateway.Handler()
	} else {
		// GUI mode runs the Go gateway on a local TCP listener so WebSockets (/ws) and direct
		// HTTP API fetches from wails://localhost work alongside proxied /api/* calls.
		if err := rt.Gateway.Start(ctx); err != nil {
			return fmt.Errorf("start local gateway: %w", err)
		}
		assetOpts.GatewayURL = rt.Gateway.BaseURL()
		assetOpts.GatewayHTTPURL = rt.Gateway.BaseURL()
	}

	assetHandler, err := shell.NewAssetHandler(assetOpts)
	if err != nil {
		return fmt.Errorf("create shell asset handler: %w", err)
	}
	defer assetHandler.Close()

	rt.Gateway.SetHostUpdater(assetHandler)

	return shell.RunDesktop(ctx, shell.AppOptions{
		Cfg:          rt.Cfg,
		AssetHandler: assetHandler,
		Logger:       logger,
		HeadlessAddr: opts.HeadlessAddr,
		OnReady: func(listenAddr string) {
			if opts.OnReady != nil {
				opts.OnReady(listenAddr, assetHandler, rt)
			}
		},
		OnShutdown: func(shutdownCtx context.Context) error {
			assetHandler.Close()
			return rt.Stop(shutdownCtx)
		},
	})
}
