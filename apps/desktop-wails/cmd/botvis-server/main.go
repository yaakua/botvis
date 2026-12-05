// Command botvis-server launches the pure-Go headless Botvis control-plane HTTP/SSE/WS server
// without any desktop GUI/WebView dependencies.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/cmd/internal/bootstrap"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
)

func main() {
	if err := run(); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return
		}
		fmt.Fprintf(os.Stderr, "botvis-server: %v\n", err)
		os.Exit(1)
	}
}

func run() error {
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	cfg.Headless = true
	cfg.NoBrowser = true

	sigCtx, stopSignals := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stopSignals()

	return runServer(sigCtx, cfg, logger, nil)
}

func runServer(
	ctx context.Context,
	cfg config.Config,
	logger *slog.Logger,
	onReady func(baseURL string, rt *bootstrap.Runtime),
) error {
	if logger == nil {
		logger = slog.Default()
	}

	rt, err := bootstrap.Start(ctx, bootstrap.Options{
		Cfg:    &cfg,
		Logger: logger,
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

	if err := rt.Gateway.Start(ctx); err != nil {
		return fmt.Errorf("start gateway server: %w", err)
	}

	baseURL := rt.Gateway.BaseURL()
	logger.Info("botvis-server listening",
		"url", baseURL,
		"standalone", rt.Cfg.Standalone,
		"baseDir", rt.Cfg.BaseDir,
	)
	if onReady != nil {
		onReady(baseURL, rt)
	}

	<-ctx.Done()
	return nil
}
