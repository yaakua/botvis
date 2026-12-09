package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/yaakua/botvis/apps/relay-server/internal/relayserver"
)

func main() {
	cfg := relayserver.ConfigFromEnv()
	relay := relayserver.NewServer(cfg)

	httpSrv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           relay.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		// Zero WriteTimeout so long-lived SSE streams and WebSockets never time out.
		WriteTimeout: 0,
		IdleTimeout:  120 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("botvis-relay listening on %s (region=%s label=%s publicUrl=%q)",
			cfg.ListenAddr, cfg.Region, cfg.Label, cfg.PublicURL)
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("botvis-relay listen failed: %v", err)
		}
	}()

	<-ctx.Done()
	log.Printf("botvis-relay shutting down...")
	relay.CloseAllTunnels()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := httpSrv.Shutdown(shutdownCtx); err != nil {
		log.Printf("botvis-relay shutdown error: %v", err)
	}
}
