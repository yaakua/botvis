package relay

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestParseRelayNodesEnv(t *testing.T) {
	// Default fallback.
	defs := ParseRelayNodesEnv("")
	if len(defs) != 3 || defs[0].Region != "cn" || defs[1].Region != "hk" || defs[2].Region != "global" {
		t.Fatalf("unexpected default nodes: %+v", defs)
	}

	// Key=URL syntax.
	kv := ParseRelayNodesEnv("cn=https://cn.example.com/, hk=https://hk.example.com")
	if len(kv) != 2 || kv[0].URL != "https://cn.example.com" || kv[0].Label != "中国" || kv[1].Region != "hk" || kv[1].Label != "香港" {
		t.Fatalf("unexpected key=url nodes: %+v", kv)
	}

	// JSON syntax.
	js := ParseRelayNodesEnv(`[{"id":"sg","region":"sg","label":"新加坡","url":"https://sg.example.com/"}]`)
	if len(js) != 1 || js[0].ID != "sg" || js[0].Label != "新加坡" || js[0].URL != "https://sg.example.com" {
		t.Fatalf("unexpected json nodes: %+v", js)
	}
}

func TestMultiRegionProbeAutoSelectAndManualSwitchPersistence(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// Create 3 mock regional ping servers:
	// - cn: slow (70ms)
	// - hk: fast (0ms)
	// - global: offline (503)
	cnSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/ping" {
			time.Sleep(70 * time.Millisecond)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"region":"cn","label":"中国"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer cnSrv.Close()

	hkSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/ping" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"region":"hk","label":"香港"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer hkSrv.Close()

	globalSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "down", http.StatusServiceUnavailable)
	}))
	defer globalSrv.Close()

	st := openTestRelayStore(t)
	tunnel := NewLoopbackTunnel("https://hk.example.com/m/test-host")
	svc := NewService(st, ManagerOptions{
		Transport:         tunnel,
		InitialBackoff:    10 * time.Millisecond,
		MaxBackoff:        50 * time.Millisecond,
		HeartbeatInterval: 200 * time.Millisecond,
	})
	defer func() { _ = svc.Stop() }()

	nodes := []RelayNode{
		{ID: "cn", Region: "cn", Label: "中国", URL: cnSrv.URL},
		{ID: "hk", Region: "hk", Label: "香港", URL: hkSrv.URL},
		{ID: "global", Region: "global", Label: "海外", URL: globalSrv.URL},
	}
	svc.SetNodes(nodes)

	// 1. Concurrent probe should report cn & hk online (hk faster), global offline.
	probeRes, err := svc.ProbeNodes(ctx)
	if err != nil {
		t.Fatalf("ProbeNodes: %v", err)
	}
	if probeRes.RecommendedRegion != "hk" {
		t.Fatalf("expected recommendedRegion 'hk', got %q (nodes=%+v)", probeRes.RecommendedRegion, probeRes.Nodes)
	}
	if probeRes.Nodes[2].Status != NodeStatusOffline || probeRes.Nodes[2].LatencyMs != nil {
		t.Fatalf("expected global offline, got %+v", probeRes.Nodes[2])
	}

	// 2. Auto select chooses hk and connects.
	status, err := svc.SelectRelay(ctx, SelectRelayInput{Mode: ModeAuto})
	if err != nil {
		t.Fatalf("SelectRelay auto: %v", err)
	}
	if !status.Enabled || status.Mode != ModeAuto || status.SelectedRegion != "hk" || status.ActiveNode == nil || status.ActiveNode.Region != "hk" {
		t.Fatalf("unexpected auto status: %+v", status)
	}

	// 3. Manual switch to cn persists and updates activeNode.
	manualStatus, err := svc.SelectRelay(ctx, SelectRelayInput{Mode: ModeManual, Region: "cn"})
	if err != nil {
		t.Fatalf("SelectRelay manual cn: %v", err)
	}
	if manualStatus.Mode != ModeManual || manualStatus.SelectedRegion != "cn" || manualStatus.ActiveNode == nil || manualStatus.ActiveNode.URL != cnSrv.URL {
		t.Fatalf("unexpected manual status: %+v", manualStatus)
	}
	machineID := manualStatus.MachineID
	if machineID == "" {
		t.Fatalf("expected non-empty machineId")
	}

	// 4. Reload a fresh Service from the same SQLite DB and verify persistence.
	svc2 := NewService(st, ManagerOptions{Transport: NewLoopbackTunnel()})
	svc2.SetNodes(nodes)
	defer func() { _ = svc2.Stop() }()

	reloaded, err := svc2.GetRemoteStatus(ctx)
	if err != nil {
		t.Fatalf("reloaded GetRemoteStatus: %v", err)
	}
	if reloaded.Mode != ModeManual || reloaded.SelectedRegion != "cn" || reloaded.MachineID != machineID {
		t.Fatalf("persisted prefs mismatch after reload: %+v", reloaded)
	}
}

func startRealRelayBinary(t *testing.T, region, label, secret string) string {
	t.Helper()
	relayDir := filepath.Clean(filepath.Join("..", "..", "..", "relay-server"))
	if _, err := os.Stat(filepath.Join(relayDir, "go.mod")); err != nil {
		t.Skipf("relay-server not found at %s: %v", relayDir, err)
	}

	binPath := filepath.Join(t.TempDir(), "botvis-relay")
	buildCmd := exec.Command("go", "build", "-o", binPath, "./cmd/botvis-relay")
	buildCmd.Dir = relayDir
	if out, err := buildCmd.CombinedOutput(); err != nil {
		t.Fatalf("build botvis-relay failed: %v\n%s", err, string(out))
	}

	// Reserve a free loopback port.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("reserve port: %v", err)
	}
	addr := ln.Addr().String()
	_ = ln.Close()

	baseURL := "http://" + addr
	cmd := exec.Command(binPath)
	cmd.Env = append(os.Environ(),
		"RELAY_REGION="+region,
		"RELAY_LABEL="+label,
		"RELAY_PUBLIC_URL="+baseURL,
		"RELAY_LISTEN_ADDR="+addr,
		"RELAY_SHARED_SECRET="+secret,
	)
	if err := cmd.Start(); err != nil {
		t.Fatalf("start botvis-relay: %v", err)
	}
	t.Cleanup(func() {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
			_, _ = cmd.Process.Wait()
		}
	})

	// Wait for /healthz.
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		resp, err := http.Get(baseURL + "/healthz")
		if err == nil {
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return baseURL
			}
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("botvis-relay did not become healthy at %s", baseURL)
	return ""
}

func TestEndToEndRealBotvisRelayHTTPAndWebSocket(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	relayURL := startRealRelayBinary(t, "hk", "香港", "")

	// Local host HTTP + WebSocket echo server (simulating Botvis desktop gateway + upstream WS).
	localHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Botvis-Relay-Forwarded") != "1" {
			http.Error(w, "missing relay header", http.StatusForbidden)
			return
		}
		if r.URL.Path == "/ws" {
			conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
			if err != nil {
				return
			}
			defer func() { _ = conn.Close(websocket.StatusNormalClosure, "") }()
			for {
				mt, data, err := conn.Read(r.Context())
				if err != nil {
					return
				}
				reply := fmt.Sprintf("host-ws-echo:%s(q=%s)", string(data), r.URL.RawQuery)
				if err := conn.Write(r.Context(), mt, []byte(reply)); err != nil {
					return
				}
			}
		}
		if r.URL.Path == "/api/hello" {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":    true,
				"query": r.URL.RawQuery,
				"auth":  r.Header.Get("Authorization"),
			})
			return
		}
		http.NotFound(w, r)
	})
	localServer := httptest.NewServer(localHandler)
	defer localServer.Close()

	st := openTestRelayStore(t)
	svc := NewService(st, ManagerOptions{
		InitialBackoff:    20 * time.Millisecond,
		MaxBackoff:        100 * time.Millisecond,
		HeartbeatInterval: 500 * time.Millisecond,
	})
	svc.SetHandler(localHandler)
	svc.SetLocalTargetURL(localServer.URL)
	svc.SetNodes([]RelayNode{
		{ID: "hk", Region: "hk", Label: "香港", URL: relayURL},
	})
	defer func() { _ = svc.Stop() }()

	status, err := svc.SelectRelay(ctx, SelectRelayInput{Mode: ModeAuto})
	if err != nil {
		t.Fatalf("SelectRelay auto: %v", err)
	}

	// Wait for outbound WebSocket tunnel to connect to real botvis-relay.
	var publicURL string
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		stNow, _ := svc.GetRemoteStatus(ctx)
		if stNow.Connected && stNow.PublicURL != nil {
			publicURL = *stNow.PublicURL
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if publicURL == "" {
		stNow, _ := svc.GetRemoteStatus(ctx)
		t.Fatalf("relay did not connect to real botvis-relay: %+v", stNow)
	}
	if !strings.HasPrefix(publicURL, relayURL+"/m/"+status.MachineID) {
		t.Fatalf("unexpected publicUrl %q", publicURL)
	}

	// 1. E2E HTTP request through real botvis-relay -> WebSocketTransport -> RelayManager -> localHandler.
	httpReq, _ := http.NewRequestWithContext(ctx, http.MethodGet, publicURL+"/api/hello?foo=bar", nil)
	httpReq.Header.Set("Authorization", "Bearer bv_dev_e2e_token")
	httpResp, err := http.DefaultClient.Do(httpReq)
	if err != nil {
		t.Fatalf("HTTP through real relay: %v", err)
	}
	bodyBytes, _ := io.ReadAll(httpResp.Body)
	_ = httpResp.Body.Close()
	if httpResp.StatusCode != http.StatusOK || !strings.Contains(string(bodyBytes), `"foo=bar"`) || !strings.Contains(string(bodyBytes), `bv_dev_e2e_token`) {
		t.Fatalf("unexpected E2E HTTP response: status=%d body=%s", httpResp.StatusCode, string(bodyBytes))
	}

	// 2. E2E WebSocket bidirectional message through real botvis-relay -> RelayManager -> localServer /ws.
	wsEndpoint := strings.Replace(publicURL, "http://", "ws://", 1) + "/ws?token=ws-test"
	wsCtx, wsCancel := context.WithTimeout(ctx, 5*time.Second)
	defer wsCancel()
	clientWS, _, err := websocket.Dial(wsCtx, wsEndpoint, nil)
	if err != nil {
		t.Fatalf("dial WS through real relay: %v", err)
	}
	defer func() { _ = clientWS.Close(websocket.StatusNormalClosure, "") }()

	if err := clientWS.Write(wsCtx, websocket.MessageText, []byte("hello-from-mobile")); err != nil {
		t.Fatalf("write WS: %v", err)
	}
	mt, msg, err := clientWS.Read(wsCtx)
	if err != nil {
		t.Fatalf("read WS echo: %v", err)
	}
	if mt != websocket.MessageText || string(msg) != "host-ws-echo:hello-from-mobile(q=token=ws-test)" {
		t.Fatalf("unexpected E2E WS echo: type=%v msg=%q", mt, string(msg))
	}
}
