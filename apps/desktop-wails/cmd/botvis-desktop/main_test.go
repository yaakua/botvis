package main

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/cmd/internal/bootstrap"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/shell"
)

func TestBotvisDesktopHeadlessStandaloneLifecycle(t *testing.T) {
	t.Setenv("BOTVIS_BACKEND_URL", "")
	baseDir := t.TempDir()
	webDir := filepath.Join(t.TempDir(), "web-dist")
	if err := os.MkdirAll(webDir, 0o755); err != nil {
		t.Fatalf("mkdir web dist: %v", err)
	}
	indexHTML := `<!doctype html><html><head><title>Botvis</title></head><body><div id="root"></div></body></html>`
	if err := os.WriteFile(filepath.Join(webDir, "index.html"), []byte(indexHTML), 0o644); err != nil {
		t.Fatalf("write index.html: %v", err)
	}

	cfg := config.Config{
		BaseDir:         baseDir,
		DBPath:          filepath.Join(baseDir, config.DefaultDBFileName),
		ArtifactsDir:    filepath.Join(baseDir, config.DefaultArtifactsDirName),
		DesktopStateDir: filepath.Join(baseDir, config.DefaultDesktopStateDirName),
		WebDistDir:      webDir,
		Host:            "127.0.0.1",
		Port:            0,
		Standalone:      true,
		Headless:        true,
		NoBrowser:       true,
	}

	type readyInfo struct {
		addr    string
		handler *shell.AssetHandler
		rt      *bootstrap.Runtime
	}
	readyCh := make(chan readyInfo, 1)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	errCh := make(chan error, 1)
	go func() {
		errCh <- runWithConfig(ctx, cfg, runDesktopOptions{
			Logger:       slog.New(slog.NewTextHandler(io.Discard, nil)),
			HeadlessAddr: "127.0.0.1:0",
			OnReady: func(listenAddr string, handler *shell.AssetHandler, rt *bootstrap.Runtime) {
				readyCh <- readyInfo{addr: listenAddr, handler: handler, rt: rt}
			},
		})
	}()

	var ready readyInfo
	select {
	case ready = <-readyCh:
	case err := <-errCh:
		t.Fatalf("runWithConfig exited before ready: %v", err)
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for botvis-desktop headless ready callback")
	}

	baseURL := "http://" + ready.addr
	client := &http.Client{Timeout: 5 * time.Second}

	// 1. Root SPA serves index.html with injected Wails bridge script at the top of <head>.
	indexResp, err := client.Get(baseURL + "/")
	if err != nil {
		t.Fatalf("GET /: %v", err)
	}
	indexBody, _ := io.ReadAll(indexResp.Body)
	indexResp.Body.Close()
	if indexResp.StatusCode != http.StatusOK {
		t.Fatalf("GET / status=%d body=%s", indexResp.StatusCode, indexBody)
	}
	headPrefix := `<head>` + "\n    " + `<script src="/__botvis_wails_bridge.js"></script>`
	if !strings.Contains(string(indexBody), headPrefix) {
		t.Fatalf("GET / missing top-of-head bridge script injection: %s", indexBody)
	}

	// 2. Bridge JS embeds live HTTP gateway URL and rotating bootstrap token.
	bridgeResp, err := client.Get(baseURL + shell.BridgePath)
	if err != nil {
		t.Fatalf("GET bridge js: %v", err)
	}
	bridgeBody, _ := io.ReadAll(bridgeResp.Body)
	bridgeResp.Body.Close()
	if bridgeResp.StatusCode != http.StatusOK {
		t.Fatalf("GET bridge js status=%d", bridgeResp.StatusCode)
	}
	if !strings.Contains(string(bridgeBody), baseURL+"/") {
		t.Fatalf("bridge init payload missing bound base URL %q", baseURL+"/")
	}

	// 3. Desktop IPC enforces nonce header.
	unauthIPC, err := client.Post(baseURL+shell.IPCPrefix+"getClientSettings", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatalf("POST unauthenticated IPC: %v", err)
	}
	unauthIPC.Body.Close()
	if unauthIPC.StatusCode != http.StatusForbidden {
		t.Fatalf("unauthenticated IPC expected 403, got %d", unauthIPC.StatusCode)
	}

	ipcReq, _ := http.NewRequest(http.MethodPost, baseURL+shell.IPCPrefix+"getClientSettings", strings.NewReader("{}"))
	ipcReq.Header.Set("Content-Type", "application/json")
	ipcReq.Header.Set(shell.BridgeNonceHeader, ready.handler.Nonce())
	authIPC, err := client.Do(ipcReq)
	if err != nil {
		t.Fatalf("POST authenticated IPC: %v", err)
	}
	authIPC.Body.Close()
	if authIPC.StatusCode != http.StatusOK {
		t.Fatalf("authenticated IPC expected 200, got %d", authIPC.StatusCode)
	}

	// 4. Healthz reports ready control plane.
	hzResp, err := client.Get(baseURL + "/healthz")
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
		t.Fatalf("/healthz unexpected response (%d): %#v", hzResp.StatusCode, hz)
	}

	// 5. Protected control-plane endpoint rejects anonymous callers and serves seeded bots with Bearer token.
	unauthAPI, err := client.Get(baseURL + "/api/extensions/botvis.core/bots")
	if err != nil {
		t.Fatalf("GET unauth bots: %v", err)
	}
	unauthAPI.Body.Close()
	if unauthAPI.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated bots expected 401, got %d", unauthAPI.StatusCode)
	}

	botsReq, _ := http.NewRequest(http.MethodGet, baseURL+"/api/extensions/botvis.core/bots", nil)
	botsReq.Header.Set("Authorization", "Bearer "+ready.rt.Auth.CurrentBootstrapToken())
	botsResp, err := client.Do(botsReq)
	if err != nil {
		t.Fatalf("GET authorized bots: %v", err)
	}
	botsBody, _ := io.ReadAll(botsResp.Body)
	botsResp.Body.Close()
	if botsResp.StatusCode != http.StatusOK {
		t.Fatalf("authorized bots expected 200, got %d: %s", botsResp.StatusCode, botsBody)
	}
	if !strings.Contains(string(botsBody), `"id":"bot-default"`) || !strings.Contains(string(botsBody), `"name":"Botvis"`) {
		t.Fatalf("expected seeded default personal bot (bot-default) on fresh DB, got: %s", botsBody)
	}

	// 6. Clean shutdown + isolated secret file inside DesktopStateDir only.
	cancel()
	select {
	case runErr := <-errCh:
		if runErr != nil {
			t.Fatalf("runWithConfig clean shutdown returned error: %v", runErr)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for clean shutdown")
	}

	secretPath := filepath.Join(cfg.DesktopStateDir, "bootstrap.secret")
	if _, err := os.Stat(secretPath); err != nil {
		t.Fatalf("expected persisted bootstrap secret at %s: %v", secretPath, err)
	}
}

func TestBotvisDesktopFullModeUpstreamBearerExchangeAndFederation(t *testing.T) {
	const upstreamAccessToken = "upstream-oauth-access-token-xyz"
	upstreamTS := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/.well-known/t3/environment":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"environmentId":"env-upstream-test","serverVersion":"0.9.9-test"}`))
		case r.Method == http.MethodPost && r.URL.Path == "/oauth/token":
			if err := r.ParseForm(); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			if r.Form.Get("grant_type") != "urn:ietf:params:oauth:grant-type:token-exchange" ||
				r.Form.Get("subject_token_type") != "urn:t3:params:oauth:token-type:environment-bootstrap" ||
				r.Form.Get("requested_token_type") != "urn:ietf:params:oauth:token-type:access_token" ||
				strings.TrimSpace(r.Form.Get("subject_token")) == "" {
				http.Error(w, "invalid token exchange payload", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"access_token":"` + upstreamAccessToken + `","issued_token_type":"urn:ietf:params:oauth:token-type:access_token","token_type":"Bearer","expires_in":3600,"scope":"access:write orchestration:operate"}`))
		case r.Method == http.MethodGet && r.URL.Path == "/api/auth/session":
			w.Header().Set("Content-Type", "application/json")
			if r.Header.Get("Authorization") == "Bearer "+upstreamAccessToken {
				_, _ = w.Write([]byte(`{"authenticated":true,"scopes":["access:write","orchestration:operate"],"permissions":["access:write","orchestration:operate"]}`))
				return
			}
			_, _ = w.Write([]byte(`{"authenticated":false}`))
		case r.Method == http.MethodGet && r.URL.Path == "/api/extensions/botvis.core/providers":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"providers":[{"id":"up-codex","name":"Upstream Codex","kind":"cli"}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstreamTS.Close()

	t.Setenv("BOTVIS_UPSTREAM_URL", upstreamTS.URL)
	t.Setenv("BOTVIS_BACKEND_URL", "")

	baseDir := t.TempDir()
	webDir := filepath.Join(t.TempDir(), "web-dist")
	if err := os.MkdirAll(webDir, 0o755); err != nil {
		t.Fatalf("mkdir web dist: %v", err)
	}
	if err := os.WriteFile(filepath.Join(webDir, "index.html"), []byte(`<!doctype html><html><head><title>Botvis</title></head><body></body></html>`), 0o644); err != nil {
		t.Fatalf("write index.html: %v", err)
	}

	cfg := config.Config{
		BaseDir:         baseDir,
		DBPath:          filepath.Join(baseDir, config.DefaultDBFileName),
		ArtifactsDir:    filepath.Join(baseDir, config.DefaultArtifactsDirName),
		DesktopStateDir: filepath.Join(baseDir, config.DefaultDesktopStateDirName),
		WebDistDir:      webDir,
		Host:            "127.0.0.1",
		Port:            0,
		Standalone:      false,
		Headless:        true,
		NoBrowser:       true,
	}

	type readyInfo struct {
		addr    string
		handler *shell.AssetHandler
		rt      *bootstrap.Runtime
	}
	readyCh := make(chan readyInfo, 1)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	errCh := make(chan error, 1)
	go func() {
		errCh <- runWithConfig(ctx, cfg, runDesktopOptions{
			Logger:       slog.New(slog.NewTextHandler(io.Discard, nil)),
			HeadlessAddr: "127.0.0.1:0",
			OnReady: func(listenAddr string, handler *shell.AssetHandler, rt *bootstrap.Runtime) {
				readyCh <- readyInfo{addr: listenAddr, handler: handler, rt: rt}
			},
		})
	}()

	var ready readyInfo
	select {
	case ready = <-readyCh:
	case err := <-errCh:
		t.Fatalf("runWithConfig full mode exited before ready: %v", err)
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for full mode ready")
	}

	baseURL := "http://" + ready.addr
	client := &http.Client{Timeout: 5 * time.Second}

	// 1. getLocalEnvironmentBearerToken exchanges bootstrap token for upstream OAuth access_token.
	ipcReq, _ := http.NewRequest(http.MethodPost, baseURL+shell.IPCPrefix+"getLocalEnvironmentBearerToken", strings.NewReader("{}"))
	ipcReq.Header.Set("Content-Type", "application/json")
	ipcReq.Header.Set(shell.BridgeNonceHeader, ready.handler.Nonce())
	ipcResp, err := client.Do(ipcReq)
	if err != nil {
		t.Fatalf("IPC getLocalEnvironmentBearerToken: %v", err)
	}
	var gotBearer string
	if err := json.NewDecoder(ipcResp.Body).Decode(&gotBearer); err != nil {
		ipcResp.Body.Close()
		t.Fatalf("decode getLocalEnvironmentBearerToken: %v", err)
	}
	ipcResp.Body.Close()
	if gotBearer != upstreamAccessToken {
		t.Fatalf("expected upstream-exchanged token %q, got %q", upstreamAccessToken, gotBearer)
	}

	// 2. /api/auth/session returns authenticated:true with the exchanged token.
	sessReq, _ := http.NewRequest(http.MethodGet, baseURL+"/api/auth/session", nil)
	sessReq.Header.Set("Authorization", "Bearer "+gotBearer)
	sessResp, err := client.Do(sessReq)
	if err != nil {
		t.Fatalf("GET /api/auth/session: %v", err)
	}
	var sess map[string]any
	_ = json.NewDecoder(sessResp.Body).Decode(&sess)
	sessResp.Body.Close()
	if sessResp.StatusCode != http.StatusOK || sess["authenticated"] != true {
		t.Fatalf("expected authenticated:true from /api/auth/session, got (%d): %#v", sessResp.StatusCode, sess)
	}

	// 3. Go gateway routes authorize that exact same upstream OAuth token & federate upstream providers.
	for _, route := range []struct {
		path    string
		contain string
	}{
		{"/api/extensions/botvis.core/bots", `"id":"bot-default"`},
		{"/api/extensions/botvis.core/bot-templates", `"templates":[`},
		{"/api/extensions/botvis.core/providers", "up-codex"},
	} {
		apiReq, _ := http.NewRequest(http.MethodGet, baseURL+route.path, nil)
		apiReq.Header.Set("Authorization", "Bearer "+gotBearer)
		apiResp, err := client.Do(apiReq)
		if err != nil {
			t.Fatalf("GET %s: %v", route.path, err)
		}
		body, _ := io.ReadAll(apiResp.Body)
		apiResp.Body.Close()
		if apiResp.StatusCode != http.StatusOK || !strings.Contains(string(body), route.contain) {
			t.Fatalf("GET %s expected 200 containing %q, got %d: %s", route.path, route.contain, apiResp.StatusCode, body)
		}
	}

	cancel()
	select {
	case runErr := <-errCh:
		if runErr != nil {
			t.Fatalf("full mode shutdown returned error: %v", runErr)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for full mode shutdown")
	}
}

func TestResolveBuildVersionAndBackendURL(t *testing.T) {
	origVer, origURL := appVersion, defaultBackendURL
	t.Cleanup(func() {
		appVersion = origVer
		defaultBackendURL = origURL
	})

	appVersion = ""
	if got := resolveAppVersion(); got != "0.1.0" {
		t.Fatalf("expected default version 0.1.0, got %q", got)
	}
	appVersion = "0.2.5"
	if got := resolveAppVersion(); got != "0.2.5" {
		t.Fatalf("expected injected version 0.2.5, got %q", got)
	}

	defaultBackendURL = "https://api.botvis.dev"
	origEnv, hadEnv := os.LookupEnv("BOTVIS_BACKEND_URL")
	_ = os.Unsetenv("BOTVIS_BACKEND_URL")
	t.Cleanup(func() {
		if hadEnv {
			_ = os.Setenv("BOTVIS_BACKEND_URL", origEnv)
		} else {
			_ = os.Unsetenv("BOTVIS_BACKEND_URL")
		}
	})

	if got := resolveBackendURL(); got != "https://api.botvis.dev" {
		t.Fatalf("expected default backend URL, got %q", got)
	}

	t.Setenv("BOTVIS_BACKEND_URL", "")
	if got := resolveBackendURL(); got != "" {
		t.Fatalf("expected explicit empty BOTVIS_BACKEND_URL to disable backend, got %q", got)
	}

	t.Setenv("BOTVIS_BACKEND_URL", "https://staging.botvis.dev")
	if got := resolveBackendURL(); got != "https://staging.botvis.dev" {
		t.Fatalf("expected env override backend URL, got %q", got)
	}
}
