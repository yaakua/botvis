// Command botvis-server launches the pure-Go headless Botvis control-plane HTTP/SSE/WS server
// without any desktop GUI/WebView dependencies.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/cmd/internal/bootstrap"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/auth"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "pair" {
		if err := runPair(os.Args[2:]); err != nil {
			if errors.Is(err, flag.ErrHelp) {
				return
			}
			fmt.Fprintf(os.Stderr, "botvis-server pair: %v\n", err)
			os.Exit(1)
		}
		return
	}
	if err := run(); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return
		}
		fmt.Fprintf(os.Stderr, "botvis-server: %v\n", err)
		os.Exit(1)
	}
}

func runPair(args []string) error {
	fs := flag.NewFlagSet("pair", flag.ContinueOnError)
	baseDirFlag := fs.String("base-dir", "", "Botvis base data directory")
	asJSON := fs.Bool("json", false, "Output pairing credential as JSON")
	labelFlag := fs.String("label", "SSH client", "Label for the pairing credential")
	if err := fs.Parse(args); err != nil {
		return err
	}

	baseDir := strings.TrimSpace(*baseDirFlag)
	if baseDir == "" {
		baseDir = strings.TrimSpace(os.Getenv("BOTVIS_HOME"))
	}
	if baseDir == "" {
		baseDir = strings.TrimSpace(os.Getenv("T3CODE_HOME"))
	}
	if baseDir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return fmt.Errorf("resolve home dir: %w", err)
		}
		baseDir = filepath.Join(home, ".botvis")
	}

	dbPath := filepath.Join(baseDir, "userdata", "botvis.sqlite")
	st, err := store.Open(context.Background(), store.Options{
		DBPath:  dbPath,
		DataDir: filepath.Join(baseDir, "userdata"),
	})
	if err != nil {
		return fmt.Errorf("open store %s: %w", dbPath, err)
	}
	defer func() { _ = st.Close() }()

	authSvc := auth.NewService(st, "")
	label := strings.TrimSpace(*labelFlag)
	var labelPtr *string
	if label != "" {
		labelPtr = &label
	}
	pair, err := authSvc.CreatePairingCode(
		context.Background(),
		"one-time-token",
		[]string{auth.ScopeDesktopAdmin},
		"ssh-client",
		labelPtr,
		false,
	)
	if err != nil {
		return err
	}
	if *asJSON {
		enc := json.NewEncoder(os.Stdout)
		return enc.Encode(map[string]any{
			"credential": pair.Code,
			"expiresAt":  pair.ExpiresAt,
		})
	}
	fmt.Println(pair.Code)
	return nil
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
