package shell

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func reserveFreeLoopbackPort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("reserve free port: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port
}

func TestAssetHandlerReceiveProviderAuthCallbackSuccess(t *testing.T) {
	port := reserveFreeLoopbackPort(t)
	redirectURI := fmt.Sprintf("http://127.0.0.1:%d/auth/callback", port)
	state := "state-token-1234567890abcdef"
	authURL := "https://auth.openai.com/api/accounts/authorize?" + url.Values{
		"redirect_uri": {redirectURI},
		"state":        {state},
		"client_id":    {"dynamic_agent_client"},
	}.Encode()

	openedCh := make(chan string, 1)
	var revealed atomic.Bool

	h, err := NewAssetHandler(AssetHandlerOptions{
		BridgeNonce: "test-nonce",
		OpenExternalFunc: func(target string) error {
			openedCh <- target
			return nil
		},
		NativeUI: NativeShellHooks{
			RevealWindow: func() {
				revealed.Store(true)
			},
		},
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}
	defer h.Close()

	srv := httptest.NewServer(h)
	defer srv.Close()

	type ipcResult struct {
		status int
		body   []byte
		err    error
	}
	resCh := make(chan ipcResult, 1)
	go func() {
		payload, _ := json.Marshal(map[string]string{"authorizationUrl": authURL})
		req, _ := http.NewRequest(http.MethodPost, srv.URL+IPCPrefix+"receiveProviderAuthCallback", strings.NewReader(string(payload)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Botvis-Bridge-Nonce", "test-nonce")
		resp, reqErr := http.DefaultClient.Do(req)
		if reqErr != nil {
			resCh <- ipcResult{err: reqErr}
			return
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		resCh <- ipcResult{status: resp.StatusCode, body: body}
	}()

	select {
	case opened := <-openedCh:
		if opened != authURL {
			t.Fatalf("opened URL = %q, want %q", opened, authURL)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for openExternal")
	}

	// Stray request with wrong state should get 400 and keep listener alive.
	badResp, err := http.Get(redirectURI + "?state=wrong&code=abc")
	if err != nil {
		t.Fatalf("stray callback GET: %v", err)
	}
	_ = badResp.Body.Close()
	if badResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("stray callback status = %d, want 400", badResp.StatusCode)
	}

	// Real callback with matching state and code should succeed.
	expectedCallback := redirectURI + "?code=auth-code-xyz&state=" + state
	okResp, err := http.Get(expectedCallback)
	if err != nil {
		t.Fatalf("valid callback GET: %v", err)
	}
	okBody, _ := io.ReadAll(okResp.Body)
	_ = okResp.Body.Close()
	if okResp.StatusCode != http.StatusOK {
		t.Fatalf("valid callback status = %d, want 200", okResp.StatusCode)
	}
	if !strings.Contains(string(okBody), "Sign-in received") {
		t.Fatalf("unexpected callback HTML: %s", string(okBody))
	}

	select {
	case res := <-resCh:
		if res.err != nil {
			t.Fatalf("IPC request error: %v", res.err)
		}
		if res.status != http.StatusOK {
			t.Fatalf("IPC status = %d, body = %s", res.status, string(res.body))
		}
		var parsed struct {
			CallbackURL string `json:"callbackUrl"`
		}
		if err := json.Unmarshal(res.body, &parsed); err != nil {
			t.Fatalf("decode IPC response: %v", err)
		}
		if parsed.CallbackURL != expectedCallback {
			t.Fatalf("callbackUrl = %q, want %q", parsed.CallbackURL, expectedCallback)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for receiveProviderAuthCallback IPC response")
	}

	// Give RevealWindow goroutine a brief moment.
	deadline := time.Now().Add(time.Second)
	for !revealed.Load() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if !revealed.Load() {
		t.Fatal("expected RevealWindow hook to be called")
	}
}

func TestAssetHandlerCancelProviderAuthCallback(t *testing.T) {
	port := reserveFreeLoopbackPort(t)
	redirectURI := fmt.Sprintf("http://127.0.0.1:%d/auth/callback", port)
	authURL := "https://auth.openai.com/api/accounts/authorize?" + url.Values{
		"redirect_uri": {redirectURI},
		"state":        {"state-cancel-1234567890"},
	}.Encode()

	openedCh := make(chan struct{}, 1)
	h, err := NewAssetHandler(AssetHandlerOptions{
		BridgeNonce: "test-nonce",
		OpenExternalFunc: func(_ string) error {
			openedCh <- struct{}{}
			return nil
		},
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}
	defer h.Close()

	srv := httptest.NewServer(h)
	defer srv.Close()

	statusCh := make(chan int, 1)
	go func() {
		payload, _ := json.Marshal(map[string]string{"authorizationUrl": authURL})
		req, _ := http.NewRequest(http.MethodPost, srv.URL+IPCPrefix+"receiveProviderAuthCallback", strings.NewReader(string(payload)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Botvis-Bridge-Nonce", "test-nonce")
		resp, reqErr := http.DefaultClient.Do(req)
		if reqErr != nil {
			statusCh <- 0
			return
		}
		_ = resp.Body.Close()
		statusCh <- resp.StatusCode
	}()

	select {
	case <-openedCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for openExternal")
	}

	cancelPayload, _ := json.Marshal(map[string]string{"authorizationUrl": authURL})
	cancelReq, _ := http.NewRequest(http.MethodPost, srv.URL+IPCPrefix+"cancelProviderAuthCallback", strings.NewReader(string(cancelPayload)))
	cancelReq.Header.Set("Content-Type", "application/json")
	cancelReq.Header.Set("X-Botvis-Bridge-Nonce", "test-nonce")
	cancelResp, err := http.DefaultClient.Do(cancelReq)
	if err != nil {
		t.Fatalf("cancelProviderAuthCallback error: %v", err)
	}
	_ = cancelResp.Body.Close()
	if cancelResp.StatusCode != http.StatusOK {
		t.Fatalf("cancel status = %d, want 200", cancelResp.StatusCode)
	}

	select {
	case status := <-statusCh:
		if status != http.StatusConflict {
			t.Fatalf("cancelled receive status = %d, want 409", status)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for cancelled receiveProviderAuthCallback")
	}
}

func TestAssetHandlerReceiveProviderAuthCallbackRejectsNonLoopbackRedirect(t *testing.T) {
	authURL := "https://auth.openai.com/api/accounts/authorize?" + url.Values{
		"redirect_uri": {"http://evil.example.com:8080/auth/callback"},
		"state":        {"state-evil-1234567890"},
	}.Encode()

	h, err := NewAssetHandler(AssetHandlerOptions{
		BridgeNonce: "test-nonce",
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}
	defer h.Close()

	payload, _ := json.Marshal(map[string]string{"authorizationUrl": authURL})
	req := httptest.NewRequest(http.MethodPost, IPCPrefix+"receiveProviderAuthCallback", strings.NewReader(string(payload)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Botvis-Bridge-Nonce", "test-nonce")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 (body=%s)", rec.Code, rec.Body.String())
	}
}
