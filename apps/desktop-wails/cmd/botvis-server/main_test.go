package main

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/cmd/internal/bootstrap"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
)

func TestBotvisServerStandaloneLifecycle(t *testing.T) {
	baseDir := t.TempDir()
	cfg := config.Config{
		BaseDir:         baseDir,
		DBPath:          filepath.Join(baseDir, config.DefaultDBFileName),
		ArtifactsDir:    filepath.Join(baseDir, config.DefaultArtifactsDirName),
		DesktopStateDir: filepath.Join(baseDir, config.DefaultDesktopStateDirName),
		Host:            "127.0.0.1",
		Port:            0,
		Standalone:      true,
		Headless:        true,
		NoBrowser:       true,
	}

	type readyInfo struct {
		url string
		rt  *bootstrap.Runtime
	}
	readyCh := make(chan readyInfo, 1)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	errCh := make(chan error, 1)
	go func() {
		errCh <- runServer(ctx, cfg, slog.New(slog.NewTextHandler(io.Discard, nil)), func(baseURL string, rt *bootstrap.Runtime) {
			readyCh <- readyInfo{url: baseURL, rt: rt}
		})
	}()

	var ready readyInfo
	select {
	case ready = <-readyCh:
	case err := <-errCh:
		t.Fatalf("runServer exited before ready: %v", err)
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for botvis-server ready callback")
	}

	client := &http.Client{Timeout: 5 * time.Second}

	hzResp, err := client.Get(ready.url + "/healthz")
	if err != nil {
		t.Fatalf("GET /healthz: %v", err)
	}
	var hz map[string]any
	if err := json.NewDecoder(hzResp.Body).Decode(&hz); err != nil {
		hzResp.Body.Close()
		t.Fatalf("decode /healthz: %v", err)
	}
	hzResp.Body.Close()
	if hzResp.StatusCode != http.StatusOK || hz["status"] != "ok" {
		t.Fatalf("/healthz unexpected (%d): %#v", hzResp.StatusCode, hz)
	}

	token := ready.rt.Auth.CurrentBootstrapToken()

	createReq, _ := http.NewRequest(
		http.MethodPost,
		ready.url+"/api/extensions/botvis.core/tasks",
		strings.NewReader(`{"title":"Verify Wails Go Server"}`),
	)
	createReq.Header.Set("Content-Type", "application/json")
	createReq.Header.Set("X-Botvis-Bootstrap-Token", token)
	createResp, err := client.Do(createReq)
	if err != nil {
		t.Fatalf("POST create task: %v", err)
	}
	createBody, _ := io.ReadAll(createResp.Body)
	createResp.Body.Close()
	if createResp.StatusCode != http.StatusCreated {
		t.Fatalf("POST create task expected 201, got %d: %s", createResp.StatusCode, createBody)
	}

	req, _ := http.NewRequest(http.MethodGet, ready.url+"/api/extensions/botvis.core/tasks/inbox", nil)
	req.Header.Set("X-Botvis-Bootstrap-Token", token)
	inboxResp, err := client.Do(req)
	if err != nil {
		t.Fatalf("GET inbox: %v", err)
	}
	inboxBody, _ := io.ReadAll(inboxResp.Body)
	inboxResp.Body.Close()
	if inboxResp.StatusCode != http.StatusOK {
		t.Fatalf("GET inbox expected 200, got %d: %s", inboxResp.StatusCode, inboxBody)
	}
	if !strings.Contains(string(inboxBody), "Verify Wails Go Server") {
		t.Fatalf("expected created task in inbox response, got: %s", inboxBody)
	}

	cancel()
	select {
	case err := <-errCh:
		if err != nil {
			t.Fatalf("runServer shutdown error: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for botvis-server shutdown")
	}
}
