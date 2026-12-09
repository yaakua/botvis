package gateway

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/auth"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/relay"
)

func TestRemoteMultiRegionAndPairingRoutes(t *testing.T) {
	srv, _, authSvc, relaySvc, _ := newTestGateway(t, nil)
	h := srv.Handler()
	adminTok := authSvc.CurrentBootstrapToken()

	// Create a mobile:control token to verify admin-only enforcement on /relay/select and /pairing/create.
	pair, err := authSvc.CreatePairingCode(context.Background(), "", []string{auth.ScopeMobileControl}, "mobile", nil, false)
	if err != nil {
		t.Fatalf("CreatePairingCode: %v", err)
	}
	_, mobTok, err := authSvc.ConsumePairingCode(context.Background(), pair.Code, nil, nil, "ios")
	if err != nil {
		t.Fatalf("ConsumePairingCode: %v", err)
	}

	// Mock 2 regional relay ping endpoints.
	cnSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/ping" {
			time.Sleep(60 * time.Millisecond)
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

	relaySvc.SetTransport(relay.NewLoopbackTunnel(hkSrv.URL + "/m/test-machine"))
	relaySvc.SetNodes([]relay.RelayNode{
		{ID: "cn", Region: "cn", Label: "中国", URL: cnSrv.URL},
		{ID: "hk", Region: "hk", Label: "香港", URL: hkSrv.URL},
	})
	defer func() { _ = relaySvc.Stop() }()

	// 1. POST /api/botvis/v1/remote/relay/probe
	probeRR := doJSONReq(t, h, http.MethodPost, "/api/botvis/v1/remote/relay/probe", adminTok, nil)
	if probeRR.Code != http.StatusOK {
		t.Fatalf("POST /remote/relay/probe got %d: %s", probeRR.Code, probeRR.Body.String())
	}
	var probeBody relay.ProbeResult
	if err := json.Unmarshal(probeRR.Body.Bytes(), &probeBody); err != nil {
		t.Fatalf("decode probe: %v", err)
	}
	if probeBody.RecommendedRegion != "hk" || len(probeBody.Nodes) != 2 {
		t.Fatalf("unexpected probe result: %+v", probeBody)
	}

	// 2. mobile:control cannot call /remote/relay/select or /remote/pairing/create (403).
	if rr := doJSONReq(t, h, http.MethodPost, "/api/botvis/v1/remote/relay/select", mobTok, map[string]any{"mode": "auto"}); rr.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for mobile:control on /remote/relay/select, got %d", rr.Code)
	}
	if rr := doJSONReq(t, h, http.MethodPost, "/api/botvis/v1/remote/pairing/create", mobTok, nil); rr.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for mobile:control on /remote/pairing/create, got %d", rr.Code)
	}

	// 3. POST /api/botvis/v1/remote/relay/select (auto -> picks hk).
	selRR := doJSONReq(t, h, http.MethodPost, "/api/botvis/v1/remote/relay/select", adminTok, map[string]any{
		"mode": "auto",
	})
	if selRR.Code != http.StatusOK {
		t.Fatalf("POST /remote/relay/select got %d: %s", selRR.Code, selRR.Body.String())
	}
	var selStatus relay.RemoteStatus
	if err := json.Unmarshal(selRR.Body.Bytes(), &selStatus); err != nil {
		t.Fatalf("decode select status: %v", err)
	}
	if !selStatus.Enabled || selStatus.Mode != "auto" || selStatus.SelectedRegion != "hk" || selStatus.MachineID == "" {
		t.Fatalf("unexpected select status: %+v", selStatus)
	}

	// Wait for LoopbackTunnel connection.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		rr := doJSONReq(t, h, http.MethodGet, "/api/botvis/v1/remote/status", adminTok, nil)
		var st relay.RemoteStatus
		_ = json.Unmarshal(rr.Body.Bytes(), &st)
		if st.Connected && st.PublicURL != nil {
			selStatus = st
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !selStatus.Connected || selStatus.PublicURL == nil {
		t.Fatalf("expected connected status with publicUrl, got %+v", selStatus)
	}

	// 4. POST /api/botvis/v1/remote/pairing/create
	pairRR := doJSONReq(t, h, http.MethodPost, "/api/botvis/v1/remote/pairing/create", adminTok, map[string]any{
		"label": "My iPhone",
	})
	if pairRR.Code != http.StatusCreated {
		t.Fatalf("POST /remote/pairing/create got %d: %s", pairRR.Code, pairRR.Body.String())
	}
	var pairResp struct {
		Code       string `json:"code"`
		PairingURL string `json:"pairingUrl"`
		QRPayload  string `json:"qrPayload"`
		ExpiresAt  string `json:"expiresAt"`
		PublicURL  string `json:"publicUrl"`
	}
	if err := json.Unmarshal(pairRR.Body.Bytes(), &pairResp); err != nil {
		t.Fatalf("decode pairing response: %v", err)
	}
	expectedPairingURL := *selStatus.PublicURL + "#token=" + pairResp.Code
	expectedQR := "botvis://pair?pairingUrl=" + url.QueryEscape(expectedPairingURL)
	if pairResp.Code == "" || pairResp.PairingURL != expectedPairingURL || pairResp.QRPayload != expectedQR || pairResp.ExpiresAt == "" {
		t.Fatalf("unexpected pairing response: %+v", pairResp)
	}

	// 5. Switch manually to cn and verify GET /api/botvis/v1/remote/status reflects manual mode.
	manRR := doJSONReq(t, h, http.MethodPost, "/api/botvis/v1/remote/relay/select", adminTok, map[string]any{
		"mode":   "manual",
		"region": "cn",
	})
	if manRR.Code != http.StatusOK {
		t.Fatalf("POST /remote/relay/select manual got %d: %s", manRR.Code, manRR.Body.String())
	}
	var manStatus relay.RemoteStatus
	_ = json.Unmarshal(manRR.Body.Bytes(), &manStatus)
	if manStatus.Mode != "manual" || manStatus.SelectedRegion != "cn" || manStatus.ActiveNode == nil || manStatus.ActiveNode.Region != "cn" {
		t.Fatalf("unexpected manual status: %+v", manStatus)
	}
}

func TestGatewayEndToEndZeroLoginPairingViaRealRelay(t *testing.T) {
	relayDir := filepath.Clean(filepath.Join("..", "..", "..", "relay-server"))
	if _, err := os.Stat(filepath.Join(relayDir, "go.mod")); err != nil {
		t.Skipf("relay-server not found at %s: %v", relayDir, err)
	}

	binPath := filepath.Join(t.TempDir(), "botvis-relay")
	buildCmd := exec.Command("go", "build", "-o", binPath, "./cmd/botvis-relay")
	buildCmd.Dir = relayDir
	if out, err := buildCmd.CombinedOutput(); err != nil {
		t.Fatalf("build botvis-relay: %v\n%s", err, string(out))
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("reserve port: %v", err)
	}
	relayAddr := ln.Addr().String()
	_ = ln.Close()
	relayBaseURL := "http://" + relayAddr

	cmd := exec.Command(binPath)
	cmd.Env = append(os.Environ(),
		"RELAY_REGION=cn",
		"RELAY_LABEL=中国",
		"RELAY_PUBLIC_URL="+relayBaseURL,
		"RELAY_LISTEN_ADDR="+relayAddr,
	)
	if err := cmd.Start(); err != nil {
		t.Fatalf("start botvis-relay: %v", err)
	}
	defer func() {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
			_, _ = cmd.Process.Wait()
		}
	}()

	// Wait for relay health.
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if resp, err := http.Get(relayBaseURL + "/healthz"); err == nil {
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				break
			}
		}
		time.Sleep(25 * time.Millisecond)
	}

	srv, _, authSvc, relaySvc, _ := newTestGateway(t, nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	if err := srv.Start(ctx); err != nil {
		t.Fatalf("srv.Start: %v", err)
	}
	defer func() { _ = srv.Shutdown(context.Background()) }()
	defer func() { _ = relaySvc.Stop() }()

	relaySvc.SetNodes([]relay.RelayNode{
		{ID: "cn", Region: "cn", Label: "中国", URL: relayBaseURL},
	})

	adminTok := authSvc.CurrentBootstrapToken()
	selRR := doJSONReq(t, srv.Handler(), http.MethodPost, "/api/botvis/v1/remote/relay/select", adminTok, map[string]any{
		"mode": "auto",
	})
	if selRR.Code != http.StatusOK {
		t.Fatalf("select auto got %d: %s", selRR.Code, selRR.Body.String())
	}

	// Wait for real outbound tunnel connection.
	var publicURL string
	deadline = time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		st, _ := relaySvc.GetRemoteStatus(ctx)
		if st.Connected && st.PublicURL != nil {
			publicURL = *st.PublicURL
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if publicURL == "" {
		st, _ := relaySvc.GetRemoteStatus(ctx)
		t.Fatalf("gateway did not connect to real relay: %+v", st)
	}

	// Create one-time pairing code on desktop.
	pairRR := doJSONReq(t, srv.Handler(), http.MethodPost, "/api/botvis/v1/remote/pairing/create", adminTok, nil)
	if pairRR.Code != http.StatusCreated {
		t.Fatalf("pairing/create got %d: %s", pairRR.Code, pairRR.Body.String())
	}
	var pairResp struct {
		Code      string `json:"code"`
		PublicURL string `json:"publicUrl"`
	}
	_ = json.Unmarshal(pairRR.Body.Bytes(), &pairResp)
	if pairResp.PublicURL != publicURL {
		t.Fatalf("expected publicUrl %q, got %q", publicURL, pairResp.PublicURL)
	}

	// Remote client exchanges pairing code through public relay URL (zero login!).
	exchPayload := `{"code":"` + pairResp.Code + `","deviceType":"ios","clientLabel":"iPhone"}`
	exchResp, err := http.Post(publicURL+"/api/botvis/v1/auth/pair/exchange", "application/json", strings.NewReader(exchPayload))
	if err != nil {
		t.Fatalf("remote pair/exchange via relay: %v", err)
	}
	defer exchResp.Body.Close()
	if exchResp.StatusCode != http.StatusOK {
		t.Fatalf("remote pair/exchange expected 200, got %d", exchResp.StatusCode)
	}
	var exchBody struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(exchResp.Body).Decode(&exchBody); err != nil || !strings.HasPrefix(exchBody.Token, "bv_dev_") {
		t.Fatalf("unexpected exchanged token: %+v (err=%v)", exchBody, err)
	}

	// Remote client calls GET /api/botvis/v1/remote/status with Bearer token through public relay URL.
	req, _ := http.NewRequest(http.MethodGet, publicURL+"/api/botvis/v1/remote/status", nil)
	req.Header.Set("Authorization", "Bearer "+exchBody.Token)
	statusResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("remote GET /remote/status via relay: %v", err)
	}
	defer statusResp.Body.Close()
	if statusResp.StatusCode != http.StatusOK {
		t.Fatalf("remote GET /remote/status expected 200, got %d", statusResp.StatusCode)
	}
	var remoteSt relay.RemoteStatus
	if err := json.NewDecoder(statusResp.Body).Decode(&remoteSt); err != nil {
		t.Fatalf("decode remote status: %v", err)
	}
	if !remoteSt.Connected || remoteSt.SelectedRegion != "cn" {
		t.Fatalf("unexpected remote status via relay: %+v", remoteSt)
	}
}
