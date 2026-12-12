package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/yaakua/botvis/apps/relay-server/internal/relayserver"
)

func main() {
	source := strings.TrimSpace(os.Getenv("RELAY_OTA_CATALOG_URL"))
	catalog, err := relayserver.NewOTACatalog(source, strings.TrimSpace(os.Getenv("RELAY_OTA_CATALOG_FILE")))
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if source != "" {
		go func() {
			ticker := time.NewTicker(90 * time.Second)
			defer ticker.Stop()
			for {
				if err := catalog.Refresh(ctx); err != nil && ctx.Err() == nil {
					log.Printf("OTA refresh failed, retaining last catalog: %v", err)
				}
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
				}
			}
		}()
	}

	srv := &http.Server{
		Addr:              "127.0.0.1:18790",
		Handler:           catalog.Handler(relayserver.ConfigFromEnv()),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       30 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	go func() {
		log.Printf("botvis-ota listening on %s", srv.Addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()
	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("botvis-ota shutdown: %v", err)
	}
}
