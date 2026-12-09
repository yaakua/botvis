package relayserver

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func wsURL(httpURL string, path string) string {
	u := strings.Replace(httpURL, "https://", "wss://", 1)
	u = strings.Replace(u, "http://", "ws://", 1)
	return u + path
}

func dialHostTunnel(t *testing.T, baseURL, machineID, secret string) (*websocket.Conn, AuthAckPayload) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	hdr := http.Header{}
	if secret != "" {
		hdr.Set("X-Botvis-Relay-Secret", secret)
	}
	conn, _, err := websocket.Dial(ctx, wsURL(baseURL, "/v1/tunnel?machineId="+machineID), &websocket.DialOptions{
		HTTPHeader: hdr,
	})
	if err != nil {
		t.Fatalf("dial tunnel: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close(websocket.StatusNormalClosure, "") })

	hello, err := NewFrame(FrameAuthHello, "hello-1", "", AuthHelloPayload{
		ProtocolVersion: ProtocolVersion,
		EnvironmentID:   machineID,
		Capabilities:    []string{"http", "sse", "ws"},
	})
	if err != nil {
		t.Fatalf("NewFrame: %v", err)
	}
	raw, _ := json.Marshal(hello)
	if err := conn.Write(ctx, websocket.MessageText, raw); err != nil {
		t.Fatalf("write auth_hello: %v", err)
	}

	ackFrame, err := readFrame(ctx, conn)
	if err != nil {
		t.Fatalf("read auth_ack: %v", err)
	}
	if ackFrame.Type != FrameAuthAck {
		t.Fatalf("expected auth_ack, got %s", ackFrame.Type)
	}
	ack, err := DecodePayload[AuthAckPayload](ackFrame)
	if err != nil {
		t.Fatalf("decode auth_ack: %v", err)
	}
	return conn, ack
}

func TestHealthzAndPingCORS(t *testing.T) {
	srv := NewServer(Config{
		Region:    "hk",
		Label:     "香港",
		PublicURL: "https://hk-relay.botvis.dev",
	})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// /healthz
	resp, err := http.Get(ts.URL + "/healthz")
	if err != nil {
		t.Fatalf("GET /healthz: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	var hz map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&hz); err != nil {
		t.Fatalf("decode /healthz: %v", err)
	}
	if hz["ok"] != true || hz["region"] != "hk" || hz["label"] != "香港" {
		t.Fatalf("unexpected /healthz body: %+v", hz)
	}

	// /v1/ping with CORS
	pingResp, err := http.Get(ts.URL + "/v1/ping")
	if err != nil {
		t.Fatalf("GET /v1/ping: %v", err)
	}
	defer pingResp.Body.Close()
	if pingResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", pingResp.StatusCode)
	}
	if pingResp.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("expected permissive CORS header on /v1/ping, got %q", pingResp.Header.Get("Access-Control-Allow-Origin"))
	}
	var ping map[string]any
	if err := json.NewDecoder(pingResp.Body).Decode(&ping); err != nil {
		t.Fatalf("decode /v1/ping: %v", err)
	}
	if ping["ok"] != true || ping["region"] != "hk" || ping["label"] != "香港" || ping["serverTime"] == "" {
		t.Fatalf("unexpected /v1/ping body: %+v", ping)
	}

	// OPTIONS /v1/ping
	optReq, _ := http.NewRequest(http.MethodOptions, ts.URL+"/v1/ping", nil)
	optResp, err := http.DefaultClient.Do(optReq)
	if err != nil {
		t.Fatalf("OPTIONS /v1/ping: %v", err)
	}
	_ = optResp.Body.Close()
	if optResp.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 for OPTIONS /v1/ping, got %d", optResp.StatusCode)
	}
}

func TestTunnelSharedSecretAndReconnectReplacement(t *testing.T) {
	srv := NewServer(Config{
		Region:       "cn",
		Label:        "中国",
		PublicURL:    "https://botvis.youidian.com",
		SharedSecret: "s3cr3t-relay-key",
	})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	defer srv.CloseAllTunnels()

	// Wrong secret rejected.
	_, badAck := dialHostTunnel(t, ts.URL, "mac-1", "wrong-secret")
	if badAck.Accepted {
		t.Fatalf("expected auth rejection for wrong secret, got accepted")
	}

	// Correct secret accepted.
	conn1, ack1 := dialHostTunnel(t, ts.URL, "mac-1", "s3cr3t-relay-key")
	if !ack1.Accepted || ack1.PublicURL != "https://botvis.youidian.com/m/mac-1" {
		t.Fatalf("unexpected ack1: %+v", ack1)
	}
	if !srv.HasTunnel("mac-1") || srv.ActiveTunnelCount() != 1 {
		t.Fatalf("expected 1 active tunnel for mac-1")
	}

	// Reconnecting with the same machineId replaces conn1 cleanly.
	conn2, ack2 := dialHostTunnel(t, ts.URL, "mac-1", "s3cr3t-relay-key")
	if !ack2.Accepted {
		t.Fatalf("expected conn2 accepted: %+v", ack2)
	}

	// Old connection should be closed by server.
	readCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if _, _, err := conn1.Read(readCtx); err == nil {
		t.Fatalf("expected conn1 to be closed after replacement")
	}

	// New connection must still be registered.
	if !srv.HasTunnel("mac-1") || srv.ActiveTunnelCount() != 1 {
		t.Fatalf("expected mac-1 to remain registered with conn2")
	}

	// Heartbeat on conn2 gets echoed with ack=true.
	hbFrame, _ := NewFrame(FrameHeartbeat, "hb-1", "", HeartbeatPayload{Sequence: 7})
	hbRaw, _ := json.Marshal(hbFrame)
	if err := conn2.Write(readCtx, websocket.MessageText, hbRaw); err != nil {
		t.Fatalf("write heartbeat: %v", err)
	}
	respFrame, err := readFrame(readCtx, conn2)
	if err != nil {
		t.Fatalf("read heartbeat ack: %v", err)
	}
	hbResp, _ := DecodePayload[HeartbeatPayload](respFrame)
	if !hbResp.Ack || hbResp.Sequence != 7 {
		t.Fatalf("unexpected heartbeat ack: %+v", hbResp)
	}
}

func TestProxyHTTPAndOfflineStatus(t *testing.T) {
	srv := NewServer(Config{Region: "global", Label: "海外"})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	defer srv.CloseAllTunnels()

	// Offline host returns 503.
	offResp, err := http.Get(ts.URL + "/m/offline-host/api/test")
	if err != nil {
		t.Fatalf("GET offline: %v", err)
	}
	_ = offResp.Body.Close()
	if offResp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 for offline host, got %d", offResp.StatusCode)
	}

	// Connect simulated host that echoes method/path/query/auth/body.
	hostConn, ack := dialHostTunnel(t, ts.URL, "mac-http", "")
	if !ack.Accepted {
		t.Fatalf("expected accepted: %+v", ack)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	go func() {
		for {
			f, err := readFrame(ctx, hostConn)
			if err != nil {
				return
			}
			if f.Type == FrameHTTPRequest {
				reqP, _ := DecodePayload[HTTPRequestPayload](f)
				out, _ := json.Marshal(map[string]any{
					"method": reqP.Method,
					"path":   reqP.Path,
					"query":  reqP.Query,
					"auth":   reqP.Headers["Authorization"],
					"body":   string(reqP.Body),
				})
				respF, _ := NewFrame(FrameHTTPResponse, f.RequestID, "", HTTPResponsePayload{
					Status:  http.StatusCreated,
					Headers: map[string][]string{"Content-Type": {"application/json"}, "X-Host-Echo": {"yes"}},
					Body:    out,
				})
				raw, _ := json.Marshal(respF)
				_ = hostConn.Write(ctx, websocket.MessageText, raw)
			}
		}
	}()

	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/m/mac-http/api/botvis/v1/tasks?limit=5", bytes.NewBufferString(`{"title":"hello"}`))
	req.Header.Set("Authorization", "Bearer bv_dev_test123")
	req.Header.Set("Content-Type", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST through relay: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated || resp.Header.Get("X-Host-Echo") != "yes" {
		t.Fatalf("unexpected response status=%d header=%q", resp.StatusCode, resp.Header.Get("X-Host-Echo"))
	}
	var echoed map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&echoed); err != nil {
		t.Fatalf("decode echoed body: %v", err)
	}
	if echoed["method"] != "POST" || echoed["path"] != "/api/botvis/v1/tasks" || echoed["query"] != "limit=5" || echoed["body"] != `{"title":"hello"}` {
		t.Fatalf("unexpected echoed payload: %+v", echoed)
	}
}

func TestProxySSEAndWebSocketBidirectional(t *testing.T) {
	srv := NewServer(Config{Region: "hk", Label: "香港"})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	defer srv.CloseAllTunnels()

	hostConn, ack := dialHostTunnel(t, ts.URL, "mac-stream", "")
	if !ack.Accepted {
		t.Fatalf("expected accepted: %+v", ack)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var sendMu sync.Mutex
	hostSend := func(f RelayFrame) {
		raw, _ := json.Marshal(f)
		sendMu.Lock()
		defer sendMu.Unlock()
		_ = hostConn.Write(ctx, websocket.MessageText, raw)
	}

	// Simulated host handling both SSE and WS streams.
	go func() {
		for {
			f, err := readFrame(ctx, hostConn)
			if err != nil {
				return
			}
			switch f.Type {
			case FrameStreamOpen:
				openP, _ := DecodePayload[StreamOpenPayload](f)
				if openP.Kind == "sse" {
					respOpen, _ := NewFrame(FrameStreamOpen, "", f.StreamID, StreamOpenPayload{
						Kind:      "sse",
						Status:    http.StatusOK,
						Headers:   map[string][]string{"Content-Type": {"text/event-stream"}},
						Direction: "response",
					})
					hostSend(respOpen)

					chunk, _ := NewFrame(FrameStreamChunk, "", f.StreamID, StreamChunkPayload{
						Sequence: 1,
						Data:     []byte("data: hello-sse\n\n"),
					})
					hostSend(chunk)

					cf, _ := NewFrame(FrameStreamClose, "", f.StreamID, StreamClosePayload{Code: 200, Reason: "done"})
					hostSend(cf)
				} else if openP.Kind == "ws" {
					respOpen, _ := NewFrame(FrameStreamOpen, "", f.StreamID, StreamOpenPayload{
						Kind:      "ws",
						Status:    http.StatusSwitchingProtocols,
						Direction: "response",
					})
					hostSend(respOpen)
				}
			case FrameStreamChunk:
				chunkP, _ := DecodePayload[StreamChunkPayload](f)
				// Echo back with prefix.
				echoData := append([]byte("echo:"), chunkP.Data...)
				reply, _ := NewFrame(FrameStreamChunk, "", f.StreamID, StreamChunkPayload{
					Sequence: chunkP.Sequence,
					Data:     echoData,
					Binary:   chunkP.Binary,
				})
				hostSend(reply)
			}
		}
	}()

	// 1. Test SSE streaming.
	sseReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/m/mac-stream/api/extensions/botvis.core/events/stream", nil)
	sseReq.Header.Set("Accept", "text/event-stream")
	sseResp, err := http.DefaultClient.Do(sseReq)
	if err != nil {
		t.Fatalf("GET SSE: %v", err)
	}
	bodyBytes, _ := io.ReadAll(bufio.NewReader(sseResp.Body))
	_ = sseResp.Body.Close()
	if sseResp.StatusCode != http.StatusOK || !strings.Contains(string(bodyBytes), "data: hello-sse") {
		t.Fatalf("unexpected SSE response: status=%d body=%q", sseResp.StatusCode, string(bodyBytes))
	}

	// 2. Test WebSocket bidirectional text and binary messages.
	wsCtx, wsCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer wsCancel()
	clientWS, _, err := websocket.Dial(wsCtx, wsURL(ts.URL, "/m/mac-stream/ws?token=abc"), nil)
	if err != nil {
		t.Fatalf("dial client WS through relay: %v", err)
	}
	defer func() { _ = clientWS.Close(websocket.StatusNormalClosure, "") }()

	if err := clientWS.Write(wsCtx, websocket.MessageText, []byte("ping-text")); err != nil {
		t.Fatalf("write text: %v", err)
	}
	msgType, data, err := clientWS.Read(wsCtx)
	if err != nil {
		t.Fatalf("read text echo: %v", err)
	}
	if msgType != websocket.MessageText || string(data) != "echo:ping-text" {
		t.Fatalf("unexpected text echo: type=%v data=%q", msgType, string(data))
	}

	if err := clientWS.Write(wsCtx, websocket.MessageBinary, []byte{0x01, 0x02, 0x03}); err != nil {
		t.Fatalf("write binary: %v", err)
	}
	msgType, data, err = clientWS.Read(wsCtx)
	if err != nil {
		t.Fatalf("read binary echo: %v", err)
	}
	if msgType != websocket.MessageBinary || !bytes.Equal(data, append([]byte("echo:"), 0x01, 0x02, 0x03)) {
		t.Fatalf("unexpected binary echo: type=%v data=%x", msgType, data)
	}
}
