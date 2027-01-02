package shell

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/yaakua/botvis/apps/desktop-wails/assets"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/auth"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/updater"
)

func setupTestWebDist(t *testing.T, html string) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatalf("mkdir assets: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte(html), 0o644); err != nil {
		t.Fatalf("write index.html: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "assets", "app.js"), []byte("console.log('botvis');"), 0o644); err != nil {
		t.Fatalf("write app.js: %v", err)
	}
	return dir
}

func TestBridgeInjectionAtTopOfHead(t *testing.T) {
	cases := []struct {
		name string
		html string
	}{
		{
			name: "lowercase head",
			html: "<!doctype html><html><head><title>Botvis</title><script>window.x=1;</script></head><body></body></html>",
		},
		{
			name: "uppercase HEAD with attributes",
			html: "<!doctype html><html><HEAD data-env=\"test\"><meta charset=\"utf-8\"/><title>Botvis</title></HEAD><body></body></html>",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			webDir := setupTestWebDist(t, tc.html)
			h, err := NewAssetHandler(AssetHandlerOptions{
				BaseDir:         t.TempDir(),
				DesktopStateDir: filepath.Join(t.TempDir(), "desktop-state"),
				WebDistDir:      webDir,
				BridgeNonce:     "test-nonce-123",
			})
			if err != nil {
				t.Fatalf("NewAssetHandler: %v", err)
			}

			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			h.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("expected 200, got %d", rec.Code)
			}
			body := rec.Body.String()
			bridgeIdx := strings.Index(body, `<script src="/__botvis_wails_bridge.js"></script>`)
			runtimeIdx := strings.Index(body, `<script type="module" src="/wails/runtime.js"></script>`)
			titleIdx := strings.Index(body, `<title>`)
			if bridgeIdx < 0 {
				t.Fatalf("expected bridge script tag in HTML, got: %s", body)
			}
			if runtimeIdx < 0 {
				t.Fatalf("expected Wails runtime script tag in HTML, got: %s", body)
			}
			if titleIdx < 0 || bridgeIdx > titleIdx || runtimeIdx > titleIdx {
				t.Fatalf("expected bridge and runtime scripts before <title> (bridgeIdx=%d, runtimeIdx=%d, titleIdx=%d)", bridgeIdx, runtimeIdx, titleIdx)
			}

			// Verify idempotency: calling InjectBridgeScript twice does not duplicate.
			again := string(InjectBridgeScript([]byte(body)))
			if strings.Count(again, BridgePath) != 1 {
				t.Fatalf("expected exactly 1 bridge script injection, got %d", strings.Count(again, BridgePath))
			}
			if strings.Count(again, WailsRuntimePath) != 1 {
				t.Fatalf("expected exactly 1 Wails runtime script injection, got %d", strings.Count(again, WailsRuntimePath))
			}
		})
	}
}

func TestBridgeJSPayloadAndBootstraps(t *testing.T) {
	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: filepath.Join(t.TempDir(), "desktop-state"),
		GatewayURL:      "http://127.0.0.1:13773",
		BridgeNonce:     "nonce-abc",
		AppVersion:      "0.2.0",
		BootstrapToken:  func() string { return "boot-tok-xyz" },
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, BridgePath, nil)
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "application/javascript") {
		t.Fatalf("unexpected Content-Type %q", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("expected Cache-Control: no-store, got %q", cc)
	}

	js := rec.Body.String()
	const prefix = "window.__BOTVIS_WAILS_INIT__ = "
	if !strings.HasPrefix(js, prefix) {
		t.Fatalf("expected bridge JS to start with %q", prefix)
	}
	newlineIdx := strings.Index(js, ";\n")
	if newlineIdx < 0 {
		t.Fatalf("expected JSON init terminator")
	}
	initJSON := js[len(prefix):newlineIdx]
	var initPayload desktopBridgeInitPayload
	if err := json.Unmarshal([]byte(initJSON), &initPayload); err != nil {
		t.Fatalf("unmarshal init payload: %v", err)
	}
	if initPayload.Nonce != "nonce-abc" {
		t.Fatalf("expected nonce-abc, got %q", initPayload.Nonce)
	}
	if initPayload.Branding.BaseName != "Botvis" || initPayload.Branding.DisplayName != "Botvis (Alpha)" {
		t.Fatalf("unexpected branding: %+v", initPayload.Branding)
	}
	if len(initPayload.LocalEnvironmentBootstraps) != 1 {
		t.Fatalf("expected 1 primary bootstrap, got %d", len(initPayload.LocalEnvironmentBootstraps))
	}
	b := initPayload.LocalEnvironmentBootstraps[0]
	if b.ID != "primary" || b.HTTPBaseURL == nil || *b.HTTPBaseURL != "http://127.0.0.1:13773/" || b.WSBaseURL == nil || *b.WSBaseURL != "ws://127.0.0.1:13773/" || b.BootstrapToken != "boot-tok-xyz" {
		t.Fatalf("unexpected bootstrap: %+v", b)
	}

	for _, requiredMethod := range []string{
		"window, \"desktopBridge\"",
		"getAppBranding",
		"getLocalEnvironmentBootstraps",
		"getClientSettings",
		"setClientSettings",
		"getConnectionCatalog",
		"setConnectionCatalog",
		"pickFolder",
		"saveMedia",
		"probeRemoteEditors",
		"cliCommand",
		"webLinks",
		"appActivation",
		"preview",
	} {
		if !strings.Contains(js, requiredMethod) {
			t.Fatalf("expected bridge JS to contain %q", requiredMethod)
		}
	}
}

func TestIPCNonceRejectionAndAuthorizedPersistence(t *testing.T) {
	baseDir := t.TempDir()
	stateDir := filepath.Join(baseDir, "desktop-state")

	var openedExternal string
	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         baseDir,
		DesktopStateDir: stateDir,
		GatewayURL:      "http://127.0.0.1:13773",
		BridgeNonce:     "super-secret-nonce",
		BootstrapToken:  func() string { return "bootstrap-123" },
		BearerToken:     func(context.Context) (string, error) { return "bearer-xyz", nil },
		OpenExternalFunc: func(u string) error {
			openedExternal = u
			return nil
		},
		NativeUI: NativeShellHooks{
			PickFolder: func(_ context.Context, initialPath string) (string, error) {
				return filepath.Join(initialPath, "picked-repo"), nil
			},
		},
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}

	// Missing nonce -> 403
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, IPCPrefix+"getClientSettings", strings.NewReader(`{}`))
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for missing nonce, got %d", rec.Code)
	}

	// Invalid nonce -> 403
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, IPCPrefix+"getClientSettings", strings.NewReader(`{}`))
	req.Header.Set(BridgeNonceHeader, "wrong-nonce")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for wrong nonce, got %d", rec.Code)
	}

	// GET -> 405
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, IPCPrefix+"getClientSettings", nil)
	req.Header.Set(BridgeNonceHeader, "super-secret-nonce")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405 for GET IPC, got %d", rec.Code)
	}

	// Authorized getClientSettings before any save -> null
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, IPCPrefix+"getClientSettings", strings.NewReader(`{}`))
	req.Header.Set(BridgeNonceHeader, "super-secret-nonce")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != "null" {
		t.Fatalf("expected 200 null, got %d %q", rec.Code, rec.Body.String())
	}

	// Authorized setClientSettings -> persisted to disk and returned by getClientSettings
	settingsJSON := `{"language":"en","timestampFormat":"24-hour","confirmThreadDelete":true}`
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, IPCPrefix+"setClientSettings", strings.NewReader(settingsJSON))
	req.Header.Set(BridgeNonceHeader, "super-secret-nonce")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("setClientSettings expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, IPCPrefix+"getClientSettings", strings.NewReader(`{}`))
	req.Header.Set(BridgeNonceHeader, "super-secret-nonce")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != settingsJSON {
		t.Fatalf("expected %s, got %d %s", settingsJSON, rec.Code, rec.Body.String())
	}

	if _, statErr := os.Stat(filepath.Join(stateDir, "client-settings.json")); statErr != nil {
		t.Fatalf("expected persisted client-settings.json: %v", statErr)
	}

	// Connection catalog round-trip
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, IPCPrefix+"setConnectionCatalog", strings.NewReader(`{"catalog":"{\"targets\":[]}"}`))
	req.Header.Set(BridgeNonceHeader, "super-secret-nonce")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != "true" {
		t.Fatalf("setConnectionCatalog unexpected response %d %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, IPCPrefix+"getConnectionCatalog", strings.NewReader(`{}`))
	req.Header.Set(BridgeNonceHeader, "super-secret-nonce")
	h.ServeHTTP(rec, req)
	var catalogOut string
	if err := json.Unmarshal(rec.Body.Bytes(), &catalogOut); err != nil || catalogOut != `{"targets":[]}` {
		t.Fatalf("getConnectionCatalog unexpected response %d %s err=%v", rec.Code, rec.Body.String(), err)
	}

	// pickFolder via NativeShellHooks
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, IPCPrefix+"pickFolder", strings.NewReader(`{"initialPath":"/tmp/work"}`))
	req.Header.Set(BridgeNonceHeader, "super-secret-nonce")
	h.ServeHTTP(rec, req)
	var picked string
	if err := json.Unmarshal(rec.Body.Bytes(), &picked); err != nil || picked != "/tmp/work/picked-repo" {
		t.Fatalf("pickFolder unexpected response %d %s err=%v", rec.Code, rec.Body.String(), err)
	}

	// openExternal safe vs unsafe URL
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, IPCPrefix+"openExternal", strings.NewReader(`{"url":"javascript:alert(1)"}`))
	req.Header.Set(BridgeNonceHeader, "super-secret-nonce")
	h.ServeHTTP(rec, req)
	if strings.TrimSpace(rec.Body.String()) != "false" || openedExternal != "" {
		t.Fatalf("expected unsafe URL rejected, got %s opened=%q", rec.Body.String(), openedExternal)
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, IPCPrefix+"openExternal", strings.NewReader(`{"url":"https://botvis.dev"}`))
	req.Header.Set(BridgeNonceHeader, "super-secret-nonce")
	h.ServeHTTP(rec, req)
	if strings.TrimSpace(rec.Body.String()) != "true" || openedExternal != "https://botvis.dev" {
		t.Fatalf("expected https URL opened, got %s opened=%q", rec.Body.String(), openedExternal)
	}

	// Bearer token
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, IPCPrefix+"getLocalEnvironmentBearerToken", strings.NewReader(`{}`))
	req.Header.Set(BridgeNonceHeader, "super-secret-nonce")
	h.ServeHTTP(rec, req)
	if strings.TrimSpace(rec.Body.String()) != `"bearer-xyz"` {
		t.Fatalf("unexpected bearer token response: %d %s", rec.Code, rec.Body.String())
	}
}

func TestSPAFallbackAndStaticServing(t *testing.T) {
	webDir := setupTestWebDist(t, `<!doctype html><html><head><title>Botvis</title></head><body><div id="root"></div></body></html>`)
	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: filepath.Join(t.TempDir(), "desktop-state"),
		WebDistDir:      webDir,
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}

	// TanStack Router SPA routes must fall back to index.html with injected bridge.
	for _, route := range []string{"/botvis", "/inbox", "/portfolio", "/schedules", "/settings/botvis", "/projects/my.repo"} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, route, nil)
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("route %s expected 200, got %d", route, rec.Code)
		}
		if !strings.Contains(rec.Body.String(), BridgePath) {
			t.Fatalf("route %s missing bridge injection", route)
		}
	}

	// Existing static asset is served directly.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/assets/app.js", nil)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "console.log('botvis')") {
		t.Fatalf("expected app.js content, got %d %s", rec.Code, rec.Body.String())
	}

	// Missing static asset under /assets returns 404.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/assets/missing.js", nil)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing /assets/missing.js, got %d", rec.Code)
	}
}

func TestGatewayAPIAndSSEProxying(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "mode": "standalone"})
	})
	mux.HandleFunc("/api/extensions/botvis.core/bots", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"authHeader": r.Header.Get("Authorization"),
			"bots":       []string{"bot-supervisor"},
		})
	})
	mux.HandleFunc("/api/extensions/botvis.core/events/stream", func(w http.ResponseWriter, r *http.Request) {
		flusher, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "no flusher", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("id: 1\ndata: {\"type\":\"task.created\",\"globalSeq\":1}\n\n"))
		flusher.Flush()
		_, _ = w.Write([]byte("id: 2\ndata: {\"type\":\"run.started\",\"globalSeq\":2}\n\n"))
		flusher.Flush()
	})

	gw := httptest.NewServer(mux)
	defer gw.Close()

	webDir := setupTestWebDist(t, `<html><head><title>Botvis</title></head><body></body></html>`)
	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: filepath.Join(t.TempDir(), "desktop-state"),
		WebDistDir:      webDir,
		GatewayURL:      gw.URL,
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}

	proxySrv := httptest.NewServer(h)
	defer proxySrv.Close()

	// 1. /healthz proxy
	resp, err := http.Get(proxySrv.URL + "/healthz")
	if err != nil {
		t.Fatalf("GET /healthz: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !bytes.Contains(body, []byte(`"standalone"`)) {
		t.Fatalf("unexpected /healthz response: %d %s", resp.StatusCode, string(body))
	}

	// 2. /api/extensions/botvis.core/bots proxy preserving Authorization header
	req, _ := http.NewRequest(http.MethodGet, proxySrv.URL+"/api/extensions/botvis.core/bots", nil)
	req.Header.Set("Authorization", "Bearer test-token")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET bots: %v", err)
	}
	body, _ = io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !bytes.Contains(body, []byte(`"Bearer test-token"`)) {
		t.Fatalf("unexpected proxied API response: %d %s", resp.StatusCode, string(body))
	}

	// 3. SSE streaming flush
	sseResp, err := http.Get(proxySrv.URL + "/api/extensions/botvis.core/events/stream")
	if err != nil {
		t.Fatalf("GET SSE stream: %v", err)
	}
	defer sseResp.Body.Close()
	if ct := sseResp.Header.Get("Content-Type"); !strings.Contains(ct, "text/event-stream") {
		t.Fatalf("expected text/event-stream, got %q", ct)
	}
	reader := bufio.NewReader(sseResp.Body)
	var seenLines []string
	for {
		line, readErr := reader.ReadString('\n')
		if line != "" {
			seenLines = append(seenLines, line)
		}
		if readErr != nil {
			break
		}
	}
	joined := strings.Join(seenLines, "")
	if !strings.Contains(joined, `"task.created"`) || !strings.Contains(joined, `"run.started"`) {
		t.Fatalf("expected streamed SSE events, got: %s", joined)
	}
}

func TestDevURLProxyInjectsBridge(t *testing.T) {
	viteMock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte("<!doctype html><html><head><title>Vite Dev</title></head><body></body></html>"))
	}))
	defer viteMock.Close()

	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: filepath.Join(t.TempDir(), "desktop-state"),
		DevURL:          viteMock.URL,
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}

	srv := httptest.NewServer(h)
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/")
	if err != nil {
		t.Fatalf("GET /: %v", err)
	}
	raw, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	html := string(raw)
	if !strings.Contains(html, BridgePath) {
		t.Fatalf("expected DevURL proxy to inject bridge into HTML, got: %s", html)
	}
	if strings.Index(html, BridgePath) > strings.Index(html, "<title>") {
		t.Fatalf("expected bridge before <title> in DevURL HTML, got: %s", html)
	}
}

func TestRunHeadlessLifecycle(t *testing.T) {
	webDir := setupTestWebDist(t, `<html><head><title>Botvis</title></head><body>ok</body></html>`)
	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: filepath.Join(t.TempDir(), "desktop-state"),
		WebDistDir:      webDir,
		GatewayHandler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/healthz" {
				writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
				return
			}
			http.NotFound(w, r)
		}),
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	readyCh := make(chan string, 1)
	var shutdownCalled atomic.Bool
	errCh := make(chan error, 1)

	go func() {
		errCh <- RunDesktop(ctx, AppOptions{
			Cfg: config.Config{
				Headless: true,
				Host:     "127.0.0.1",
				Port:     0,
			},
			HeadlessAddr: "127.0.0.1:0",
			AssetHandler: h,
			OnReady: func(addr string) {
				readyCh <- addr
			},
			OnShutdown: func(context.Context) error {
				shutdownCalled.Store(true)
				return nil
			},
		})
	}()

	var addr string
	select {
	case addr = <-readyCh:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for RunHeadless ready callback")
	}

	resp, err := http.Get("http://" + addr + "/healthz")
	if err != nil {
		t.Fatalf("GET headless /healthz: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 /healthz, got %d", resp.StatusCode)
	}

	cancel()
	select {
	case runErr := <-errCh:
		if runErr != nil {
			t.Fatalf("RunDesktop headless returned error: %v", runErr)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for RunHeadless shutdown")
	}
	if !shutdownCalled.Load() {
		t.Fatal("expected OnShutdown to be invoked")
	}
}

func TestBridgeFetchAndEventSourceAuthInjection(t *testing.T) {
	nodeBin, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node binary not available for JS bridge execution check")
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/extensions/botvis.core/bots", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer ui-bearer-token" {
			writeJSONError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"bots": []string{"bot-supervisor"}})
	})
	mux.HandleFunc("GET /api/extensions/botvis.core/events/stream", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("token") != "boot-token-1" {
			writeJSONError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("data: {\"type\":\"connected\"}\n\n"))
	})

	webDir := setupTestWebDist(t, `<!doctype html><html><head><title>Botvis</title></head><body></body></html>`)
	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: filepath.Join(t.TempDir(), "desktop-state"),
		WebDistDir:      webDir,
		BridgeNonce:     "bridge-js-test-nonce",
		BootstrapToken:  func() string { return "boot-token-1" },
		BearerToken:     func(context.Context) (string, error) { return "ui-bearer-token", nil },
		GatewayHandler:  mux,
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}

	ts := httptest.NewServer(h)
	defer ts.Close()
	if err := h.SetGatewayEndpoints(ts.URL); err != nil {
		t.Fatalf("SetGatewayEndpoints: %v", err)
	}

	// External anonymous HTTP calls without the JS bridge still receive 401.
	anonResp, err := http.Get(ts.URL + "/api/extensions/botvis.core/bots")
	if err != nil {
		t.Fatalf("GET anonymous bots: %v", err)
	}
	anonResp.Body.Close()
	if anonResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected anonymous GET bots 401, got %d", anonResp.StatusCode)
	}

	bridgeResp, err := http.Get(ts.URL + BridgePath)
	if err != nil {
		t.Fatalf("GET bridge js: %v", err)
	}
	bridgeBytes, _ := io.ReadAll(bridgeResp.Body)
	bridgeResp.Body.Close()
	if bridgeResp.StatusCode != http.StatusOK {
		t.Fatalf("GET bridge js status=%d", bridgeResp.StatusCode)
	}

	// Execute the served bridge JS under Node in a simulated wails://localhost page and verify
	// window.fetch + window.EventSource authenticate seamlessly against the live Go server.
	bridgeFile := filepath.Join(t.TempDir(), "bridge.js")
	if err := os.WriteFile(bridgeFile, bridgeBytes, 0o644); err != nil {
		t.Fatalf("write bridge.js: %v", err)
	}

	runnerScript := `
const fs = require("node:fs");
const assert = require("node:assert/strict");
const realFetch = globalThis.fetch;

(async () => {
  const gatewayUrl = process.env.GATEWAY_URL;
  const externalCalls = [];
  const createdEventSources = [];
  class FakeEventSource {
    constructor(url, opts) {
      this.url = url;
      this.opts = opts;
      this.closed = false;
      this.onmessage = null;
      createdEventSources.push(this);
    }
    close() {
      this.closed = true;
    }
  }
  const docStub = {
    readyState: "complete",
    documentElement: { style: { setProperty: () => {} }, classList: { contains: () => false } },
  };
  const winStub = {
    location: { origin: "wails://localhost", href: "wails://localhost/", hash: "" },
    addEventListener: () => {},
    removeEventListener: () => {},
    document: docStub,
    EventSource: FakeEventSource,
    fetch: async (input, init) => {
      const urlStr = typeof input === "string" ? input : (input && input.url) || String(input);
      if (urlStr.startsWith("https://example.com/")) {
        externalCalls.push({ url: urlStr, headers: new Headers((init && init.headers) || {}) });
        return new Response("ok", { status: 200 });
      }
      const target = urlStr.startsWith("/") ? gatewayUrl + urlStr : urlStr;
      return realFetch(target, init);
    },
  };
  globalThis.window = winStub;
  globalThis.document = docStub;
  globalThis.EventSource = FakeEventSource;
  globalThis.fetch = winStub.fetch;

  eval(fs.readFileSync(process.env.BRIDGE_FILE, "utf8"));

  assert.equal(winStub.__BOTVIS_WAILS_INIT__.nonce, undefined, "nonce must be scrubbed from init");
  const botsRes = await winStub.fetch(gatewayUrl + "/api/extensions/botvis.core/bots");
  assert.equal(botsRes.status, 200, "Botvis API fetch should auto-authenticate via bearer token");
  const botsJson = await botsRes.json();
  assert.deepEqual(botsJson.bots, ["bot-supervisor"]);

  // Explicit caller Authorization headers must never be overwritten.
  const explicitRes = await winStub.fetch(gatewayUrl + "/api/extensions/botvis.core/bots", {
    headers: { Authorization: "Bearer wrong-token" },
  });
  assert.equal(explicitRes.status, 401);

  // Third-party origins must never receive Botvis tokens.
  await winStub.fetch("https://example.com/api/extensions/botvis.core/bots");
  assert.equal(externalCalls.length, 1);
  assert.equal(externalCalls[0].headers.has("authorization"), false);

  // EventSource must synchronously attach ?token= and authenticate against Go SSE endpoint.
  const es = new winStub.EventSource(gatewayUrl + "/api/extensions/botvis.core/events/stream");
  assert.ok(es instanceof FakeEventSource, "wrapped EventSource must preserve prototype");
  assert.ok(es.url.includes("token=boot-token-1"), "EventSource URL missing token: " + es.url);
  const sseRes = await realFetch(es.url);
  assert.equal(sseRes.status, 200);
  const sseText = await sseRes.text();
  assert.ok(sseText.includes("connected"));

  // onUpdateState lazily opens /__botvis_desktop_ipc/updateEvents?nonce=... and closes on last unsubscribe.
  const beforeUpdateES = createdEventSources.length;
  const receivedStates = [];
  const unsub1 = winStub.desktopBridge.onUpdateState((st) => receivedStates.push(st));
  const unsub2 = winStub.desktopBridge.onUpdateState(() => {});
  assert.equal(createdEventSources.length, beforeUpdateES + 1, "should open exactly one update EventSource");
  const updateES = createdEventSources[createdEventSources.length - 1];
  assert.equal(updateES.url, "/__botvis_desktop_ipc/updateEvents?nonce=bridge-js-test-nonce");
  updateES.onmessage({ data: JSON.stringify({ status: "available", availableVersion: "0.2.0" }) });
  assert.equal(receivedStates.length, 1);
  assert.equal(receivedStates[0].availableVersion, "0.2.0");

  // checkForUpdate response emits .state to listeners.
  const checkRes = await winStub.desktopBridge.checkForUpdate();
  assert.equal(checkRes.checked, false);
  assert.equal(receivedStates.length, 2);

  // Native Wails ExecJS push (window.__BOTVIS_WAILS__.emitUpdateState) also notifies subscribers.
  winStub.__BOTVIS_WAILS__.emitUpdateState({ status: "downloaded", downloadedVersion: "1.1.24" });
  assert.equal(receivedStates.length, 3);
  assert.equal(receivedStates[2].downloadedVersion, "1.1.24");

  unsub1();
  assert.equal(updateES.closed, false, "must stay open while another subscriber remains");
  unsub2();
  assert.equal(updateES.closed, true, "must close EventSource when last subscriber unsubscribes");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
`
	cmd := exec.Command(nodeBin, "-e", runnerScript)
	cmd.Env = append(os.Environ(), "GATEWAY_URL="+ts.URL, "BRIDGE_FILE="+bridgeFile)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("node bridge verification failed: %v\noutput:\n%s", err, string(out))
	}
}

func TestParseAppleLanguagesOutput(t *testing.T) {
	raw := "(\n    \"zh-Hans-CN\",\n    \"en-CN\"\n)\n"
	got := parseAppleLanguagesOutput(raw)
	if len(got) != 2 || got[0] != "zh-Hans-CN" || got[1] != "en-CN" {
		t.Fatalf("unexpected parsed AppleLanguages: %#v", got)
	}
	if normalizeLocaleTag("zh_CN.UTF-8") != "zh-CN" {
		t.Fatalf("expected zh-CN, got %q", normalizeLocaleTag("zh_CN.UTF-8"))
	}
	if normalizeLocaleTag("C") != "" || normalizeLocaleTag("POSIX") != "" {
		t.Fatalf("expected C/POSIX to normalize to empty string")
	}
}

func TestUpdateIPCAndSSEStream(t *testing.T) {
	t.Setenv("BOTVIS_AUTO_UPDATE", "true")
	var updateSrv *httptest.Server
	updateSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			ch := r.URL.Query().Get("channel")
			w.Header().Set("Content-Type", "application/json")
			if ch == "nightly" {
				_, _ = w.Write([]byte(`{"updateAvailable":true,"currentVersion":"0.1.0","latestVersion":"0.2.0-nightly.1","channel":"nightly","releaseNotes":"- Nightly fix","releaseUrl":"https://github.com/yaakua/botvis/releases/tag/nightly-1","publishedAt":"2026-12-05T12:00:00Z","mandatory":false,"artifact":null}`))
				return
			}
			_, _ = w.Write([]byte(`{"updateAvailable":true,"currentVersion":"0.1.0","latestVersion":"0.2.0","channel":"latest","releaseNotes":"- Stable update","releaseUrl":"https://github.com/yaakua/botvis/releases/tag/v0.2.0","publishedAt":"2026-12-05T12:00:00Z","mandatory":false,"artifact":{"url":"` + updateSrv.URL + `/pkg.zip","sha256":"","size":7,"format":"zip","filename":"Botvis-0.2.0.zip"}}`))
		case "/pkg.zip":
			_, _ = w.Write([]byte("zipdata"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer updateSrv.Close()

	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: filepath.Join(t.TempDir(), "desktop-state"),
		BridgeNonce:     "sse-nonce-1",
		AppVersion:      "0.1.0",
		BackendURL:      updateSrv.URL,
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}
	defer h.Close()

	srv := httptest.NewServer(h)
	defer srv.Close()

	// 1. SSE rejects missing/bad nonce
	badResp, err := http.Get(srv.URL + IPCPrefix + "updateEvents?nonce=wrong")
	if err != nil {
		t.Fatalf("GET bad SSE: %v", err)
	}
	badResp.Body.Close()
	if badResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for invalid SSE nonce, got %d", badResp.StatusCode)
	}

	// 2. Connect SSE with valid ?nonce=
	sseCtx, sseCancel := context.WithCancel(context.Background())
	defer sseCancel()
	sseReq, _ := http.NewRequestWithContext(sseCtx, http.MethodGet, srv.URL+IPCPrefix+"updateEvents?nonce=sse-nonce-1", nil)
	sseResp, err := http.DefaultClient.Do(sseReq)
	if err != nil {
		t.Fatalf("GET updateEvents: %v", err)
	}
	defer sseResp.Body.Close()
	if sseResp.StatusCode != http.StatusOK || !strings.Contains(sseResp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("unexpected SSE response: status=%d ct=%q", sseResp.StatusCode, sseResp.Header.Get("Content-Type"))
	}

	eventsCh := make(chan DesktopUpdateState, 16)
	go func() {
		scanner := bufio.NewScanner(sseResp.Body)
		for scanner.Scan() {
			line := scanner.Text()
			if strings.HasPrefix(line, "data: ") {
				var st DesktopUpdateState
				if json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &st) == nil {
					eventsCh <- st
				}
			}
		}
	}()

	// Initial event emitted on connect
	select {
	case initSt := <-eventsCh:
		if !initSt.Enabled || initSt.CurrentVersion != "0.1.0" {
			t.Fatalf("unexpected initial SSE state: %+v", initSt)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for initial SSE update state")
	}

	// 3. Trigger checkForUpdate via IPC and observe live SSE state transition
	checkReq, _ := http.NewRequest(http.MethodPost, srv.URL+IPCPrefix+"checkForUpdate", strings.NewReader("{}"))
	checkReq.Header.Set(BridgeNonceHeader, "sse-nonce-1")
	checkResp, err := http.DefaultClient.Do(checkReq)
	if err != nil {
		t.Fatalf("POST checkForUpdate: %v", err)
	}
	var checkOut struct {
		Checked bool               `json:"checked"`
		State   DesktopUpdateState `json:"state"`
	}
	if err := json.NewDecoder(checkResp.Body).Decode(&checkOut); err != nil {
		checkResp.Body.Close()
		t.Fatalf("decode checkForUpdate: %v", err)
	}
	checkResp.Body.Close()
	if !checkOut.Checked || checkOut.State.Status != "available" || checkOut.State.AvailableVersion == nil || *checkOut.State.AvailableVersion != "0.2.0" {
		t.Fatalf("unexpected checkForUpdate response: %+v", checkOut)
	}

	// Drain SSE until we see "available"
	deadline := time.After(3 * time.Second)
	sawAvailable := false
	for !sawAvailable {
		select {
		case ev := <-eventsCh:
			if ev.Status == "available" && ev.AvailableVersion != nil && *ev.AvailableVersion == "0.2.0" {
				sawAvailable = true
			}
		case <-deadline:
			t.Fatal("timed out waiting for SSE available transition")
		}
	}

	// 4. setUpdateChannel normalizes nightly requests back to stable ("latest")
	chReq, _ := http.NewRequest(http.MethodPost, srv.URL+IPCPrefix+"setUpdateChannel", strings.NewReader(`{"channel":"nightly"}`))
	chReq.Header.Set(BridgeNonceHeader, "sse-nonce-1")
	chResp, err := http.DefaultClient.Do(chReq)
	if err != nil {
		t.Fatalf("POST setUpdateChannel: %v", err)
	}
	var chState DesktopUpdateState
	if err := json.NewDecoder(chResp.Body).Decode(&chState); err != nil {
		chResp.Body.Close()
		t.Fatalf("decode setUpdateChannel: %v", err)
	}
	chResp.Body.Close()
	if chState.Channel != "latest" || chState.AvailableVersion == nil || *chState.AvailableVersion != "0.2.0" {
		t.Fatalf("unexpected setUpdateChannel state: %+v", chState)
	}

	// 5. cliCommand reports unsupported on Botvis desktop
	cliReq, _ := http.NewRequest(http.MethodPost, srv.URL+IPCPrefix+"cliCommand.getState", strings.NewReader(`{}`))
	cliReq.Header.Set(BridgeNonceHeader, "sse-nonce-1")
	cliResp, err := http.DefaultClient.Do(cliReq)
	if err != nil {
		t.Fatalf("POST cliCommand.getState: %v", err)
	}
	var cliState DesktopCLICommandState
	if err := json.NewDecoder(cliResp.Body).Decode(&cliState); err != nil {
		cliResp.Body.Close()
		t.Fatalf("decode cliCommand.getState: %v", err)
	}
	cliResp.Body.Close()
	if cliState.Supported || cliState.InstalledPath != nil || cliState.LauncherPath != nil {
		t.Fatalf("expected cliCommand unsupported, got %+v", cliState)
	}
}

type fakeTrayIconSetter struct {
	icon         []byte
	darkModeIcon []byte
	templateIcon []byte
}

func (f *fakeTrayIconSetter) SetIcon(icon []byte) *application.SystemTray {
	f.icon = icon
	return nil
}

func (f *fakeTrayIconSetter) SetDarkModeIcon(icon []byte) *application.SystemTray {
	f.darkModeIcon = icon
	return nil
}

func (f *fakeTrayIconSetter) SetTemplateIcon(icon []byte) *application.SystemTray {
	f.templateIcon = icon
	return nil
}

func TestConfigureSystemTrayIcon(t *testing.T) {
	t.Run("darwin idle defaults to white icon and enables template mode without latching Wails template flag", func(t *testing.T) {
		var templateCalls []bool
		orig := setMacOSTrayIconTemplate
		setMacOSTrayIconTemplate = func(v bool) {
			templateCalls = append(templateCalls, v)
		}
		t.Cleanup(func() { setMacOSTrayIconTemplate = orig })

		lightTray := &fakeTrayIconSetter{}
		configureSystemTrayIcon(lightTray, "darwin", false)
		if !bytes.Equal(lightTray.icon, assets.TrayIconDark) {
			t.Fatalf("expected darwin light mode idle icon to default to white assets.TrayIconDark")
		}
		if lightTray.templateIcon != nil || lightTray.darkModeIcon != nil {
			t.Fatalf("expected darwin light mode not to call SetTemplateIcon or SetDarkModeIcon")
		}

		darkTray := &fakeTrayIconSetter{}
		configureSystemTrayIcon(darkTray, "darwin", true)
		if !bytes.Equal(darkTray.icon, assets.TrayIconDark) {
			t.Fatalf("expected darwin dark mode idle icon to be white assets.TrayIconDark")
		}
		if darkTray.templateIcon != nil || darkTray.darkModeIcon != nil {
			t.Fatalf("expected darwin dark mode not to call SetTemplateIcon or SetDarkModeIcon")
		}
		if len(templateCalls) != 2 || !templateCalls[0] || !templateCalls[1] {
			t.Fatalf("expected setMacOSTrayIconTemplate(true) to be called for darwin idle states, got %v", templateCalls)
		}
	})

	t.Run("status icons apply light/dark tuned tinted bitmaps on darwin and windows", func(t *testing.T) {
		darwinLightTray := &fakeTrayIconSetter{}
		applyTrayIconForStatus(darwinLightTray, trayStatusRunning, "darwin", false)
		if !bytes.Equal(darwinLightTray.icon, tintedTrayIconForStatus(trayStatusRunning, false)) {
			t.Fatalf("expected darwin light running icon to use light-tuned running bitmap")
		}
		if darwinLightTray.templateIcon != nil {
			t.Fatalf("expected darwin running icon not to use template mode")
		}

		darwinDarkTray := &fakeTrayIconSetter{}
		applyTrayIconForStatus(darwinDarkTray, trayStatusRunning, "darwin", true)
		if !bytes.Equal(darwinDarkTray.icon, tintedTrayIconForStatus(trayStatusRunning, true)) {
			t.Fatalf("expected darwin dark running icon to use dark-tuned running bitmap")
		}
		if bytes.Equal(darwinLightTray.icon, darwinDarkTray.icon) {
			t.Fatalf("expected light and dark running bitmaps to differ")
		}

		winTray := &fakeTrayIconSetter{}
		applyTrayIconForStatus(winTray, trayStatusFailed, "windows", false)
		if !bytes.Equal(winTray.icon, tintedTrayIconForStatus(trayStatusFailed, false)) ||
			!bytes.Equal(winTray.darkModeIcon, tintedTrayIconForStatus(trayStatusFailed, true)) {
			t.Fatalf("expected windows failed icon to set distinct light and dark tuned bitmaps")
		}
	})

	t.Run("windows sets light and dark mode icons", func(t *testing.T) {
		tray := &fakeTrayIconSetter{}
		configureSystemTrayIcon(tray, "windows", false)
		if !bytes.Equal(tray.icon, assets.TrayIcon) {
			t.Fatalf("expected windows light icon to be assets.TrayIcon")
		}
		if !bytes.Equal(tray.darkModeIcon, assets.TrayIconDark) {
			t.Fatalf("expected windows dark icon to be assets.TrayIconDark")
		}
		if tray.templateIcon != nil {
			t.Fatalf("expected windows not to call SetTemplateIcon")
		}
	})

	t.Run("light and dark tray assets are inverted monochrome PNGs with matching alpha", func(t *testing.T) {
		lightImg, err := png.Decode(bytes.NewReader(assets.TrayIcon))
		if err != nil {
			t.Fatalf("decode TrayIcon: %v", err)
		}
		darkImg, err := png.Decode(bytes.NewReader(assets.TrayIconDark))
		if err != nil {
			t.Fatalf("decode TrayIconDark: %v", err)
		}
		if lightImg.Bounds() != darkImg.Bounds() {
			t.Fatalf("bounds mismatch: light=%v dark=%v", lightImg.Bounds(), darkImg.Bounds())
		}
		b := lightImg.Bounds()
		opaqueCount := 0
		for y := b.Min.Y; y < b.Max.Y; y++ {
			for x := b.Min.X; x < b.Max.X; x++ {
				lr, lg, lb, la := lightImg.At(x, y).RGBA()
				dr, dg, db, da := darkImg.At(x, y).RGBA()
				if la != da {
					t.Fatalf("alpha mismatch at (%d,%d): light=%d dark=%d", x, y, la, da)
				}
				if la > 0 {
					opaqueCount++
					if lr != 0 || lg != 0 || lb != 0 {
						t.Fatalf("expected black pixel in TrayIcon at (%d,%d), got (%d,%d,%d)", x, y, lr, lg, lb)
					}
					if dr != la || dg != la || db != la {
						t.Fatalf("expected white pixel in TrayIconDark at (%d,%d), got (%d,%d,%d) alpha=%d", x, y, dr, dg, db, la)
					}
				}
			}
		}
		if opaqueCount == 0 {
			t.Fatal("expected non-empty tray icon alpha mask")
		}
	})
}

func TestToggleWindowMaximiseIPC(t *testing.T) {
	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: filepath.Join(t.TempDir(), "desktop-state"),
		BridgeNonce:     "nonce-toggle-max",
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}
	var toggled atomic.Int32
	h.SetNativeHooks(NativeShellHooks{
		ToggleWindowMaximise: func(name string) {
			if name != "shared-1" {
				t.Errorf("unexpected window %q", name)
			}
			toggled.Add(1)
		},
	})

	req := httptest.NewRequest(http.MethodPost, IPCPrefix+"toggleWindowMaximise", strings.NewReader("{}"))
	req.Header.Set(BridgeNonceHeader, "nonce-toggle-max")
	req.Header.Set("X-Wails-Window-Name", "shared-1")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if toggled.Load() != 1 {
		t.Fatalf("expected ToggleWindowMaximise hook to be called once, got %d", toggled.Load())
	}
}

func TestDroppedFilesRegistrationAndIPC(t *testing.T) {
	dir := t.TempDir()
	textPath := filepath.Join(dir, "notes.md")
	if err := os.WriteFile(textPath, []byte("# Hello Botvis\n"), 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	subDir := filepath.Join(dir, "my-folder")
	if err := os.Mkdir(subDir, 0o700); err != nil {
		t.Fatalf("Mkdir: %v", err)
	}

	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: filepath.Join(t.TempDir(), "desktop-state"),
		BridgeNonce:     "nonce-drop-files",
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}

	dropID, entries := h.RegisterDroppedFiles([]string{textPath, subDir, filepath.Join(dir, "missing.txt")})
	if dropID == "" {
		t.Fatal("expected non-empty dropID")
	}
	if len(entries) != 2 {
		t.Fatalf("expected 2 valid dropped entries, got %d: %+v", len(entries), entries)
	}
	if entries[0].Name != "notes.md" || entries[0].IsDirectory || entries[0].Size != int64(len("# Hello Botvis\n")) {
		t.Fatalf("unexpected file entry: %+v", entries[0])
	}
	if entries[0].MimeType != "text/markdown" {
		t.Fatalf("expected text/markdown mime type, got %q", entries[0].MimeType)
	}
	if entries[1].Name != "my-folder" || !entries[1].IsDirectory || entries[1].Size != 0 {
		t.Fatalf("unexpected directory entry: %+v", entries[1])
	}

	// Valid authenticated read of the dropped file returns its raw bytes.
	req := httptest.NewRequest(
		http.MethodPost,
		IPCPrefix+"readDroppedFile",
		strings.NewReader(fmt.Sprintf(`{"dropId":%q,"index":0}`, dropID)),
	)
	req.Header.Set(BridgeNonceHeader, "nonce-drop-files")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if rec.Body.String() != "# Hello Botvis\n" {
		t.Fatalf("unexpected file contents: %q", rec.Body.String())
	}

	// Missing nonce is rejected.
	unauthReq := httptest.NewRequest(
		http.MethodPost,
		IPCPrefix+"readDroppedFile",
		strings.NewReader(fmt.Sprintf(`{"dropId":%q,"index":0}`, dropID)),
	)
	unauthRec := httptest.NewRecorder()
	h.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 without nonce, got %d", unauthRec.Code)
	}

	// Reading a directory entry is rejected with 400.
	dirReq := httptest.NewRequest(
		http.MethodPost,
		IPCPrefix+"readDroppedFile",
		strings.NewReader(fmt.Sprintf(`{"dropId":%q,"index":1}`, dropID)),
	)
	dirReq.Header.Set(BridgeNonceHeader, "nonce-drop-files")
	dirRec := httptest.NewRecorder()
	h.ServeHTTP(dirRec, dirReq)
	if dirRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for directory entry, got %d", dirRec.Code)
	}

	// Unknown dropId is rejected with 404.
	missingReq := httptest.NewRequest(
		http.MethodPost,
		IPCPrefix+"readDroppedFile",
		strings.NewReader(`{"dropId":"unknown","index":0}`),
	)
	missingReq.Header.Set(BridgeNonceHeader, "nonce-drop-files")
	missingRec := httptest.NewRecorder()
	h.ServeHTTP(missingRec, missingReq)
	if missingRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown dropId, got %d", missingRec.Code)
	}
}

type fakeMainWindowSurface struct {
	minimised bool
	calls     []string
}

func (f *fakeMainWindowSurface) IsMinimised() bool {
	return f.minimised
}

func (f *fakeMainWindowSurface) UnMinimise() {
	f.minimised = false
	f.calls = append(f.calls, "unminimise")
}

func (f *fakeMainWindowSurface) Show() application.Window {
	f.calls = append(f.calls, "show")
	return nil
}

func (f *fakeMainWindowSurface) Focus() {
	f.calls = append(f.calls, "focus")
}

func (f *fakeMainWindowSurface) Hide() application.Window {
	f.calls = append(f.calls, "hide")
	return nil
}

func TestHandleMainWindowClosing(t *testing.T) {
	t.Run("darwin hides window instead of destroying it", func(t *testing.T) {
		win := &fakeMainWindowSurface{}
		evt := application.NewWindowEvent()

		intercepted := handleMainWindowClosing("darwin", false, evt, win)
		if !intercepted {
			t.Fatal("expected darwin close to be intercepted")
		}
		if !evt.IsCancelled() {
			t.Fatal("expected WindowEvent to be cancelled on darwin")
		}
		if strings.Join(win.calls, ",") != "hide" {
			t.Fatalf("expected hide call, got %v", win.calls)
		}
	})

	t.Run("darwin allows close when quitting", func(t *testing.T) {
		win := &fakeMainWindowSurface{}
		evt := application.NewWindowEvent()

		intercepted := handleMainWindowClosing("darwin", true, evt, win)
		if intercepted {
			t.Fatal("expected close not to be intercepted while quitting")
		}
		if evt.IsCancelled() {
			t.Fatal("expected WindowEvent not to be cancelled while quitting")
		}
		if len(win.calls) != 0 {
			t.Fatalf("expected no window calls while quitting, got %v", win.calls)
		}
	})

	t.Run("non-darwin allows normal window close", func(t *testing.T) {
		for _, goos := range []string{"windows", "linux"} {
			win := &fakeMainWindowSurface{}
			evt := application.NewWindowEvent()

			if handleMainWindowClosing(goos, false, evt, win) {
				t.Fatalf("expected %s close not to be intercepted", goos)
			}
			if evt.IsCancelled() || len(win.calls) != 0 {
				t.Fatalf("unexpected interception on %s: cancelled=%v calls=%v", goos, evt.IsCancelled(), win.calls)
			}
		}
	})
}

func TestRevealMainWindow(t *testing.T) {
	t.Run("darwin unhides app, unminimises, shows, and focuses", func(t *testing.T) {
		win := &fakeMainWindowSurface{minimised: true}
		var sequence []string
		revealMainWindow("darwin", func() {
			sequence = append(sequence, "app.show")
		}, win)
		sequence = append(sequence, win.calls...)

		got := strings.Join(sequence, ",")
		want := "app.show,unminimise,show,focus"
		if got != want {
			t.Fatalf("expected call sequence %q, got %q", want, got)
		}
	})

	t.Run("skips unminimise when window is not minimised and skips app.show on non-darwin", func(t *testing.T) {
		win := &fakeMainWindowSurface{minimised: false}
		appShowCalled := false
		revealMainWindow("linux", func() {
			appShowCalled = true
		}, win)
		if appShowCalled {
			t.Fatal("expected app.show not to be called on linux")
		}
		if got := strings.Join(win.calls, ","); got != "show,focus" {
			t.Fatalf("expected show,focus, got %q", got)
		}
	})
}

func TestIPCSaveMedia(t *testing.T) {
	baseDir := t.TempDir()
	outDir := t.TempDir()
	payload := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02}
	payloadB64 := base64.StdEncoding.EncodeToString(payload)

	var seenFilename string
	var seenDir string
	nextPath := filepath.Join(outDir, "cover-saved.png")
	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         baseDir,
		DesktopStateDir: filepath.Join(baseDir, "desktop-state"),
		BridgeNonce:     "save-nonce",
		NativeUI: NativeShellHooks{
			SaveFile: func(_ context.Context, defaultFilename string, defaultDirectory string) (string, error) {
				seenFilename = defaultFilename
				seenDir = defaultDirectory
				return nextPath, nil
			},
		},
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}

	// 1. Saves sanitized filename and writes exact bytes to disk.
	body := fmt.Sprintf(`{"name":"../nested/paste-md-xhs-cover-v2.png","mimeType":"image/png","dataBase64":%q}`, payloadB64)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, IPCPrefix+"saveMedia", strings.NewReader(body))
	req.Header.Set(BridgeNonceHeader, "save-nonce")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("saveMedia expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var saveResp struct {
		Saved bool    `json:"saved"`
		Path  *string `json:"path"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &saveResp); err != nil {
		t.Fatalf("unmarshal saveMedia response: %v", err)
	}
	if !saveResp.Saved || saveResp.Path == nil || *saveResp.Path != nextPath {
		t.Fatalf("unexpected saveMedia response: %+v", saveResp)
	}
	if seenFilename != "paste-md-xhs-cover-v2.png" {
		t.Fatalf("expected sanitized filename paste-md-xhs-cover-v2.png, got %q", seenFilename)
	}
	if seenDir == "" {
		t.Fatal("expected non-empty default save directory")
	}
	written, err := os.ReadFile(nextPath)
	if err != nil {
		t.Fatalf("read saved media file: %v", err)
	}
	if !bytes.Equal(written, payload) {
		t.Fatalf("saved bytes mismatch: got %x want %x", written, payload)
	}

	// 2. Cancelled save dialog returns 200 {saved: false, path: null}.
	nextPath = ""
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, IPCPrefix+"saveMedia", strings.NewReader(body))
	req.Header.Set(BridgeNonceHeader, "save-nonce")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("cancelled saveMedia expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	saveResp = struct {
		Saved bool    `json:"saved"`
		Path  *string `json:"path"`
	}{}
	if err := json.Unmarshal(rec.Body.Bytes(), &saveResp); err != nil {
		t.Fatalf("unmarshal cancelled saveMedia response: %v", err)
	}
	if saveResp.Saved || saveResp.Path != nil {
		t.Fatalf("expected cancelled response {saved:false, path:null}, got %+v", saveResp)
	}

	// 3. Invalid base64 is rejected with 400.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, IPCPrefix+"saveMedia", strings.NewReader(`{"name":"a.png","dataBase64":"%%%"}`))
	req.Header.Set(BridgeNonceHeader, "save-nonce")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid base64 expected 400, got %d", rec.Code)
	}

	// 4. Missing SaveFile hook returns 501.
	hNoHook, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         baseDir,
		DesktopStateDir: filepath.Join(baseDir, "desktop-state-no-hook"),
		BridgeNonce:     "save-nonce",
	})
	if err != nil {
		t.Fatalf("NewAssetHandler without hook: %v", err)
	}
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, IPCPrefix+"saveMedia", strings.NewReader(body))
	req.Header.Set(BridgeNonceHeader, "save-nonce")
	hNoHook.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotImplemented {
		t.Fatalf("missing SaveFile hook expected 501, got %d", rec.Code)
	}
}

func TestWebOTAHotSwapsServedDistAndBroadcastsVersion(t *testing.T) {
	baseDir := t.TempDir()
	initialWebDir := setupTestWebDist(t, "<!doctype html><html><head><title>Initial</title></head><body>v1.2.0</body></html>")

	// Build a tar.gz Web OTA archive representing frontend 1.2.1.
	var archiveBuf bytes.Buffer
	gz := gzip.NewWriter(&archiveBuf)
	tw := tar.NewWriter(gz)
	otaFiles := map[string]string{
		"index.html":    "<!doctype html><html><head><title>OTA</title></head><body>v1.2.1-ota</body></html>",
		"assets/app.js": "console.log('ota-1.2.1');",
	}
	for name, content := range otaFiles {
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(content))}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	archiveBytes := archiveBuf.Bytes()
	archiveSum := sha256.Sum256(archiveBytes)
	archiveSHA := hex.EncodeToString(archiveSum[:])

	var otaServer *httptest.Server
	otaServer = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/manifest.json":
			_ = json.NewEncoder(w).Encode(updater.WebOTAManifest{
				Version:         "1.2.1",
				Channel:         "latest",
				MinShellVersion: "1.2.0",
				URL:             otaServer.URL + "/web-dist.tar.gz",
				SHA256:          archiveSHA,
			})
		case "/web-dist.tar.gz":
			w.Header().Set("Content-Type", "application/gzip")
			_, _ = w.Write(archiveBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer otaServer.Close()

	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:            baseDir,
		DesktopStateDir:    filepath.Join(baseDir, "desktop-state"),
		WebDistDir:         initialWebDir,
		AppVersion:         "1.2.0",
		BridgeNonce:        "ota-nonce",
		WebOTAInitialDelay: time.Hour,
		WebOTAManager: &updater.WebOTAManager{
			BaseDir:      baseDir,
			ShellVersion: "1.2.0",
			Channel:      "latest",
			ManifestURL:  otaServer.URL + "/manifest.json",
			HTTPClient:   otaServer.Client(),
		},
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}
	defer h.Close()

	// Before OTA: serves initial bundle and no webBundleVersion in bridge init.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if !strings.Contains(rec.Body.String(), "v1.2.0") {
		t.Fatalf("expected initial HTML body, got: %s", rec.Body.String())
	}

	subCh, unsub := h.Updater().Subscribe()
	defer unsub()

	// Trigger Web OTA check -> downloads, stages, hot-swaps webDistDir, and broadcasts version.
	applied, ver, err := h.CheckWebOTA(context.Background())
	if err != nil {
		t.Fatalf("CheckWebOTA: %v", err)
	}
	if !applied || ver != "1.2.1" {
		t.Fatalf("expected applied=true ver=1.2.1, got applied=%v ver=%q", applied, ver)
	}

	select {
	case snap := <-subCh:
		if snap.WebOTAVersion == nil || *snap.WebOTAVersion != "1.2.1" {
			t.Fatalf("expected broadcast WebOTAVersion=1.2.1, got %+v", snap.WebOTAVersion)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for WebOTAVersion update broadcast")
	}

	// Next request immediately serves the hot-swapped OTA index.html and updated bridge init payload.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if !strings.Contains(rec.Body.String(), "v1.2.1-ota") {
		t.Fatalf("expected hot-swapped OTA HTML body, got: %s", rec.Body.String())
	}

	bridgeRec := httptest.NewRecorder()
	h.ServeHTTP(bridgeRec, httptest.NewRequest(http.MethodGet, BridgePath, nil))
	if !strings.Contains(bridgeRec.Body.String(), `"webBundleVersion":"1.2.1"`) {
		t.Fatalf("expected bridge init to contain webBundleVersion 1.2.1, got: %s", bridgeRec.Body.String())
	}
}

func TestDesktopServerOTADefersRestartWhileTasksRunAndAppliesWhenIdle(t *testing.T) {
	baseDir := t.TempDir()
	initialWebDir := setupTestWebDist(t, "<!doctype html><html><head><title>Initial</title></head><body>v26.1227.1</body></html>")

	buildTar := func(files map[string]string) ([]byte, string) {
		var buf bytes.Buffer
		gz := gzip.NewWriter(&buf)
		tw := tar.NewWriter(gz)
		for name, content := range files {
			if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(content))}); err != nil {
				t.Fatal(err)
			}
			if _, err := tw.Write([]byte(content)); err != nil {
				t.Fatal(err)
			}
		}
		if err := tw.Close(); err != nil {
			t.Fatal(err)
		}
		if err := gz.Close(); err != nil {
			t.Fatal(err)
		}
		data := buf.Bytes()
		sum := sha256.Sum256(data)
		return data, hex.EncodeToString(sum[:])
	}

	webBytes, webSHA := buildTar(map[string]string{
		"index.html": "<!doctype html><html><head><title>OTA</title></head><body>v26.1227.5-ota</body></html>",
	})
	serverBytes, serverSHA := buildTar(map[string]string{
		"bin.mjs": "console.log('ota-server');\n",
	})

	var otaServer *httptest.Server
	otaServer = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/manifest.json":
			_ = json.NewEncoder(w).Encode(updater.WebOTAManifest{
				Version:         "26.1227.5",
				Channel:         "latest",
				MinShellVersion: "26.1227.1",
				URL:             otaServer.URL + "/web-dist.tar.gz",
				SHA256:          webSHA,
				ServerURL:       otaServer.URL + "/server-dist.tar.gz",
				ServerSHA256:    serverSHA,
			})
		case "/web-dist.tar.gz":
			_, _ = w.Write(webBytes)
		case "/server-dist.tar.gz":
			_, _ = w.Write(serverBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer otaServer.Close()

	serverAppliedCh := make(chan string, 1)
	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:            baseDir,
		DesktopStateDir:    filepath.Join(baseDir, "desktop-state"),
		WebDistDir:         initialWebDir,
		AppVersion:         "26.1227.1",
		BridgeNonce:        "server-ota-nonce",
		WebOTAInitialDelay: time.Hour,
		WebOTAManager: &updater.WebOTAManager{
			BaseDir:      baseDir,
			ShellVersion: "26.1227.1",
			Channel:      "latest",
			ManifestURL:  otaServer.URL + "/manifest.json",
			HTTPClient:   otaServer.Client(),
		},
		ApplyServerOTA: func(_ context.Context, _ string, entryPath string, version string) error {
			serverAppliedCh <- version + ":" + entryPath
			return nil
		},
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}
	defer h.Close()

	// Simulate an active running agent task so OTA must NOT restart the Node server yet.
	h.Updater().SetRunningTasksCount(1)

	subCh, unsub := h.Updater().Subscribe()
	defer unsub()

	applied, ver, err := h.CheckWebOTA(context.Background())
	if err != nil || !applied || ver != "26.1227.5" {
		t.Fatalf("expected CheckWebOTA to stage while busy, got applied=%v ver=%q err=%v", applied, ver, err)
	}
	select {
	case got := <-serverAppliedCh:
		t.Fatalf("expected server OTA restart to defer while tasks are running, got %q", got)
	default:
	}

	snap := h.Updater().State()
	if snap.OTA == nil || snap.OTA.Phase != "waiting" || snap.OTA.Version != ver || snap.OTA.RunningTasks != 1 || snap.WebOTAVersion != nil {
		t.Fatalf("missing pending OTA while busy: %+v", snap.OTA)
	}
	h.Updater().SetRunningTasksCount(2)
	if snap.OTA.RunningTasks != 1 || h.Updater().State().OTA.RunningTasks != 2 {
		t.Fatal("expected immutable task counts")
	}
	if h.applyPendingOTA("old") {
		t.Fatal("stale action applied a different version")
	}
	if _, _, err := h.CheckWebOTA(context.Background()); err != nil || h.Updater().State().OTA.Phase != "waiting" {
		t.Fatal("recheck lost pending version")
	}

	// Report 0 running tasks via IPC -> deferred server + web OTA applies immediately.
	req := httptest.NewRequest(http.MethodPost, IPCPrefix+"setRunningTasksState", strings.NewReader(`{"tasks":[]}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(BridgeNonceHeader, "server-ota-nonce")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("setRunningTasksState expected 200, got %d", rec.Code)
	}

	select {
	case got := <-serverAppliedCh:
		if !strings.HasPrefix(got, "26.1227.5:") || !strings.HasSuffix(got, filepath.Join("dist", "bin.mjs")) {
			t.Fatalf("unexpected ApplyServerOTA callback payload: %q", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for deferred ApplyServerOTA after tasks finished")
	}

	deadline := time.After(2 * time.Second)
	for {
		select {
		case snap := <-subCh:
			if snap.OTA != nil {
				continue
			}
			if snap.WebOTAVersion == nil || *snap.WebOTAVersion != ver {
				t.Fatalf("wrong active web version: %+v", snap)
			}
			return
		case <-deadline:
			t.Fatal("timed out waiting for WebOTAVersion broadcast after idle server OTA apply")
		}
	}
}

func TestAssetHandlerGatewayProxyLocalSecretAuthForEmbeddedApps(t *testing.T) {
	authSvc := auth.NewService(nil, "test-desktop-local-secret")
	protectedGateway := httptest.NewServer(authSvc.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, ok := auth.PrincipalFromContext(r.Context())
		if !ok {
			http.Error(w, "missing principal", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = fmt.Fprintf(w, "<html><body>app-ok:%s:%s</body></html>", p.Method, r.URL.Path)
	})))
	defer protectedGateway.Close()

	webDir := setupTestWebDist(t, `<html><head><title>Botvis</title></head><body></body></html>`)
	h, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: filepath.Join(t.TempDir(), "desktop-state"),
		WebDistDir:      webDir,
		GatewayURL:      protectedGateway.URL,
		LocalSecret:     authSvc.BootstrapSecret(),
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}
	defer h.Close()

	// 1. Wails v3 in-process WebView iframe request (synthetic RemoteAddr 192.0.2.1:1234, no Authorization header)
	webviewReq := httptest.NewRequest(http.MethodGet, "/api/extensions/botvis.core/apps/social-publisher-studio/", nil)
	webviewReq.RemoteAddr = "192.0.2.1:1234"
	webviewRec := httptest.NewRecorder()
	h.ServeHTTP(webviewRec, webviewReq)
	if webviewRec.Code != http.StatusOK || !strings.Contains(webviewRec.Body.String(), "app-ok:loopback-secret:/api/extensions/botvis.core/apps/social-publisher-studio/") {
		t.Fatalf("expected Wails WebView embedded app request to authenticate via local secret, got %d: %s", webviewRec.Code, webviewRec.Body.String())
	}

	// 2. Direct loopback client request via local HTTP listener
	loopbackReq := httptest.NewRequest(http.MethodGet, "/api/extensions/botvis.core/apps/social-publisher-studio/api/items", nil)
	loopbackReq.RemoteAddr = "127.0.0.1:54321"
	loopbackRec := httptest.NewRecorder()
	h.ServeHTTP(loopbackRec, loopbackReq)
	if loopbackRec.Code != http.StatusOK || !strings.Contains(loopbackRec.Body.String(), "app-ok:loopback-secret:") {
		t.Fatalf("expected loopback request to authenticate via local secret, got %d: %s", loopbackRec.Code, loopbackRec.Body.String())
	}

	// 3. Non-loopback or relay-forwarded request must NOT receive local secret and must be rejected 401
	remoteReq := httptest.NewRequest(http.MethodGet, "/api/extensions/botvis.core/apps/social-publisher-studio/", nil)
	remoteReq.RemoteAddr = "192.168.1.50:54321"
	remoteRec := httptest.NewRecorder()
	h.ServeHTTP(remoteRec, remoteReq)
	if remoteRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected non-loopback request to be rejected 401, got %d: %s", remoteRec.Code, remoteRec.Body.String())
	}

	relayReq := httptest.NewRequest(http.MethodGet, "/api/extensions/botvis.core/apps/social-publisher-studio/", nil)
	relayReq.RemoteAddr = "127.0.0.1:54321"
	relayReq.Header.Set(auth.HeaderRelayForwarded, "1")
	relayRec := httptest.NewRecorder()
	h.ServeHTTP(relayRec, relayReq)
	if relayRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected relay-forwarded request to be rejected 401, got %d: %s", relayRec.Code, relayRec.Body.String())
	}
}
