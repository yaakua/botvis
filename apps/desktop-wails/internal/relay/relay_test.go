package relay

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

func openTestRelayStore(t *testing.T) *store.Store {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(context.Background(), store.Options{
		DBPath:       filepath.Join(dir, "relay-test.db"),
		ArtifactsDir: filepath.Join(dir, "artifacts"),
		SkipSeed:     true,
	})
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestRelayConfigPersistenceAndPlaintextSecretRejection(t *testing.T) {
	ctx := context.Background()
	st := openTestRelayStore(t)
	svc := NewService(st)

	// Plaintext secrets must be rejected.
	for _, bad := range []string{
		"sk-ant-1234567890abcdef123456",
		"Bearer abcdefghijklmnop",
		"raw-secret-without-scheme",
	} {
		_, err := svc.SaveRelayConfig(ctx, domain.RelayConfig{
			RelayURL:      "https://relay.example.com",
			CredentialRef: bad,
			Enabled:       true,
		})
		if err == nil {
			t.Fatalf("expected error for credentialRef %q", bad)
		}
		if domain.HTTPStatusOf(err) != http.StatusBadRequest {
			t.Fatalf("expected 400 status for %q, got %d (%v)", bad, domain.HTTPStatusOf(err), err)
		}
	}

	// Valid credentialRef persists cleanly.
	saved, err := svc.SaveRelayConfig(ctx, domain.RelayConfig{
		RelayURL:               "https://relay.example.com/tunnel",
		Issuer:                 "https://relay.example.com",
		EnvironmentID:          "env-test-1",
		CredentialRef:          "keychain://botvis/relay/default",
		Enabled:                false,
		PublishAgentActivity:   true,
		HoldWebhooksWhileOffline: true,
		TailscaleServeEnabled:  true,
		TailscaleServePort:     8443,
	})
	if err != nil {
		t.Fatalf("SaveRelayConfig: %v", err)
	}
	if saved.ID != "default" {
		t.Fatalf("expected default ID, got %q", saved.ID)
	}

	loaded, err := svc.GetRelayConfig(ctx)
	if err != nil {
		t.Fatalf("GetRelayConfig: %v", err)
	}
	if loaded == nil || loaded.RelayURL != saved.RelayURL || loaded.CredentialRef != saved.CredentialRef || !loaded.TailscaleServeEnabled || loaded.TailscaleServePort != 8443 {
		t.Fatalf("loaded relay config mismatch: %+v", loaded)
	}

	status, err := svc.GetRelayStatus(ctx)
	if err != nil {
		t.Fatalf("GetRelayStatus: %v", err)
	}
	if !status.Linked || status.Connected || status.Status != StateDisabled {
		t.Fatalf("unexpected disabled status: %+v", status)
	}
}

func TestRelayManagerStateMachineAndExponentialBackoff(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	tunnel := NewLoopbackTunnel("https://relay.botvis.test/env-1")
	tunnel.SetDialFailures(3, errors.New("network unreachable"))

	mgr := NewRelayManager(ManagerOptions{
		Transport:         tunnel,
		InitialBackoff:    10 * time.Millisecond,
		MaxBackoff:        25 * time.Millisecond,
		HeartbeatInterval: 200 * time.Millisecond,
	})
	defer mgr.Stop()

	connectedCh := make(chan struct{}, 1)
	mgr.OnStatusChange(func(st domain.RelayStatus) {
		if st.Connected {
			select {
			case connectedCh <- struct{}{}:
			default:
			}
		}
	})

	mgr.ApplyConfig(ctx, domain.RelayConfig{
		ID:            "default",
		RelayURL:      "https://relay.botvis.test",
		EnvironmentID: "env-1",
		CredentialRef: "keychain://botvis/relay/default",
		Enabled:       true,
	})

	select {
	case <-connectedCh:
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for RelayManager to reach connected state; status=%+v history=%v", mgr.Status(), mgr.StateHistory())
	}

	status := mgr.Status()
	if !status.Connected || status.Status != StateConnected || status.PublicURL == nil || *status.PublicURL != "https://relay.botvis.test/env-1" {
		t.Fatalf("unexpected connected status: %+v", status)
	}

	backoffs := mgr.BackoffHistory()
	if len(backoffs) != 3 {
		t.Fatalf("expected 3 backoff entries, got %v", backoffs)
	}
	if backoffs[0] != 10*time.Millisecond || backoffs[1] != 20*time.Millisecond || backoffs[2] != 25*time.Millisecond {
		t.Fatalf("unexpected exponential backoff progression: %v", backoffs)
	}

	history := mgr.StateHistory()
	hasError := false
	hasBackoff := false
	for _, s := range history {
		if s == StateError {
			hasError = true
		}
		if s == StateBackoff {
			hasBackoff = true
		}
	}
	if !hasError || !hasBackoff {
		t.Fatalf("expected error and backoff states in history: %v", history)
	}

	// Simulate mid-session connection drop and verify automatic reconnect.
	tunnel.DropActiveConnection()
	select {
	case <-connectedCh:
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for reconnect after DropActiveConnection; status=%+v", mgr.Status())
	}

	mgr.Stop()
	if st := mgr.Status(); st.Connected || st.Status != StateDisabled {
		t.Fatalf("expected disabled after Stop, got %+v", st)
	}
}

func TestLoopbackTunnelHTTPAndLiveSSEForwarding(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	st := openTestRelayStore(t)
	tunnel := NewLoopbackTunnel("https://relay.botvis.test/live")

	sseCh := make(chan string, 8)
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Verify relay middleware header is always attached so auth cannot confuse it with local loopback.
		if r.Header.Get("X-Botvis-Relay-Forwarded") != "1" {
			http.Error(w, "missing relay forwarded header", http.StatusForbidden)
			return
		}
		switch r.URL.Path {
		case "/api/extensions/botvis.core/bots":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"bots":[{"id":"bot-supervisor"}]}`))
		case "/api/extensions/botvis.core/events/stream":
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			flusher, _ := w.(http.Flusher)
			_, _ = w.Write([]byte("retry: 3000\n\n: connected\n\n"))
			if flusher != nil {
				flusher.Flush()
			}
			for {
				select {
				case <-r.Context().Done():
					return
				case msg := <-sseCh:
					_, _ = fmt.Fprintf(w, "id: 1\ndata: %s\n\n", msg)
					if flusher != nil {
						flusher.Flush()
					}
				}
			}
		default:
			http.NotFound(w, r)
		}
	})

	svc := NewService(st, ManagerOptions{
		InitialBackoff:    10 * time.Millisecond,
		MaxBackoff:        50 * time.Millisecond,
		HeartbeatInterval: 250 * time.Millisecond,
	})
	svc.SetTransport(tunnel)
	svc.SetHandler(handler)
	defer func() { _ = svc.Stop() }()

	if _, err := svc.SaveRelayConfig(ctx, domain.RelayConfig{
		RelayURL:      "https://relay.botvis.test",
		EnvironmentID: "env-live",
		CredentialRef: "keychain://botvis/relay/default",
		Enabled:       true,
	}); err != nil {
		t.Fatalf("SaveRelayConfig: %v", err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if st, _ := svc.GetRelayStatus(ctx); st.Connected {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if st, _ := svc.GetRelayStatus(ctx); !st.Connected {
		t.Fatalf("relay service did not connect: %+v", st)
	}

	// 1. Forward HTTP GET through LoopbackTunnel -> RelayManager -> handler.
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, "https://relay.botvis.test/api/extensions/botvis.core/bots", nil)
	resp, err := tunnel.ForwardHTTP(ctx, req)
	if err != nil {
		t.Fatalf("ForwardHTTP: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), "bot-supervisor") {
		t.Fatalf("unexpected forwarded HTTP response: status=%d body=%s", resp.StatusCode, string(body))
	}

	// 2. Open live SSE stream through LoopbackTunnel -> RelayManager -> handler.
	stream, err := tunnel.OpenStream(ctx, http.MethodGet, "/api/extensions/botvis.core/events/stream", http.Header{
		"Accept": {"text/event-stream"},
	})
	if err != nil {
		t.Fatalf("OpenStream: %v", err)
	}
	if stream.Status != http.StatusOK || !strings.Contains(stream.Headers.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("unexpected stream open response: status=%d headers=%v", stream.Status, stream.Headers)
	}

	// Expect immediate intro chunk.
	select {
	case chunk := <-stream.Chunks:
		if !strings.Contains(string(chunk.Data), ": connected") {
			t.Fatalf("expected intro chunk, got %q", string(chunk.Data))
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for SSE intro chunk")
	}

	// Push live event and verify arrival.
	sseCh <- `{"id":"evt_1","type":"task.created"}`
	select {
	case chunk := <-stream.Chunks:
		if !strings.Contains(string(chunk.Data), `"task.created"`) {
			t.Fatalf("expected live SSE chunk, got %q", string(chunk.Data))
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for live SSE chunk")
	}

	// Close stream and verify stream_close completes cleanly.
	if err := stream.Close(); err != nil {
		t.Fatalf("stream.Close: %v", err)
	}
	select {
	case <-stream.Closed:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for stream close confirmation")
	}
}
