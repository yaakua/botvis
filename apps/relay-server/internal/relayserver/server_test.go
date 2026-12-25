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

func TestHTTPStreamUploadChunksAndResponse(t *testing.T) {
	srv := NewServer(Config{Region: "cn", PublicURL: "https://botvis.youidian.com"})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// Dial host tunnel advertising http_stream capability.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	hostConn, _, err := websocket.Dial(ctx, wsURL(ts.URL, "/v1/tunnel?machineId=mac-upload"), nil)
	if err != nil {
		t.Fatalf("dial tunnel: %v", err)
	}
	hostConn.SetReadLimit(wsReadLimitBytes)
	defer func() { _ = hostConn.Close(websocket.StatusNormalClosure, "") }()

	hello, _ := NewFrame(FrameAuthHello, "hello-upload", "", AuthHelloPayload{
		ProtocolVersion: ProtocolVersion,
		EnvironmentID:   "mac-upload",
		Capabilities:    []string{"http", "sse", "ws", "http_stream"},
	})
	rawHello, _ := json.Marshal(hello)
	if err := hostConn.Write(ctx, websocket.MessageText, rawHello); err != nil {
		t.Fatalf("write auth_hello: %v", err)
	}
	if ackFrame, err := readFrame(ctx, hostConn); err != nil || ackFrame.Type != FrameAuthAck {
		t.Fatalf("expected auth_ack, got frame=%v err=%v", ackFrame.Type, err)
	}

	var receivedChunks int
	var receivedBody bytes.Buffer
	var mu sync.Mutex
	hostSend := func(f RelayFrame) {
		raw, _ := json.Marshal(f)
		mu.Lock()
		defer mu.Unlock()
		_ = hostConn.Write(context.Background(), websocket.MessageText, raw)
	}

	go func() {
		for {
			f, err := readFrame(context.Background(), hostConn)
			if err != nil {
				return
			}
			switch f.Type {
			case FrameStreamOpen:
				openP, _ := DecodePayload[StreamOpenPayload](f)
				if openP.Kind != "http_stream" {
					t.Errorf("expected http_stream open, got %q", openP.Kind)
				}
			case FrameStreamChunk:
				chunkP, _ := DecodePayload[StreamChunkPayload](f)
				if len(chunkP.Data) > 0 {
					receivedChunks++
					receivedBody.Write(chunkP.Data)
				}
				if chunkP.EOF {
					respOpen, _ := NewFrame(FrameStreamOpen, "", f.StreamID, StreamOpenPayload{
						Kind:      "http_stream",
						Status:    http.StatusAccepted,
						Headers:   map[string][]string{"X-Upload-Offset": {"1048576"}},
						Direction: "response",
					})
					hostSend(respOpen)
					respBody, _ := NewFrame(FrameStreamChunk, "", f.StreamID, StreamChunkPayload{
						Sequence: 1,
						Data:     []byte(`{"receivedBytes":1048576}`),
					})
					hostSend(respBody)
					respClose, _ := NewFrame(FrameStreamClose, "", f.StreamID, StreamClosePayload{
						Code:   200,
						Reason: "done",
					})
					hostSend(respClose)
				}
			}
		}
	}()

	payload := bytes.Repeat([]byte("A"), 1<<20) // 1 MiB (> 256 KiB -> at least 4 chunks)
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/m/mac-upload/api/attachments/upload/tok.sig", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "audio/wav")
	req.Header.Set("Content-Range", "bytes 0-1048575/2097152")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST upload: %v", err)
	}
	defer resp.Body.Close()
	respBytes, _ := io.ReadAll(resp.Body)

	if resp.StatusCode != http.StatusAccepted {
		t.Fatalf("expected 202, got %d body=%s", resp.StatusCode, string(respBytes))
	}
	if resp.Header.Get("X-Upload-Offset") != "1048576" {
		t.Fatalf("expected X-Upload-Offset=1048576, got %q", resp.Header.Get("X-Upload-Offset"))
	}
	if receivedChunks < 4 {
		t.Fatalf("expected >= 4 streamed chunks for 1 MiB payload, got %d", receivedChunks)
	}
	if !bytes.Equal(receivedBody.Bytes(), payload) {
		t.Fatalf("streamed body mismatch: got %d bytes, want %d", receivedBody.Len(), len(payload))
	}
}

func TestHTTPStreamLargeGetResponseChunks(t *testing.T) {
	srv := NewServer(Config{Region: "cn", PublicURL: "https://botvis.youidian.com"})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	hostConn, _, err := websocket.Dial(ctx, wsURL(ts.URL, "/v1/tunnel?machineId=mac-get-stream"), &websocket.DialOptions{
		CompressionMode:      websocket.CompressionContextTakeover,
		CompressionThreshold: 512,
	})
	if err != nil {
		t.Fatalf("dial tunnel: %v", err)
	}
	hostConn.SetReadLimit(wsReadLimitBytes)
	defer func() { _ = hostConn.Close(websocket.StatusNormalClosure, "") }()

	hello, _ := NewFrame(FrameAuthHello, "hello-get-stream", "", AuthHelloPayload{
		ProtocolVersion: ProtocolVersion,
		EnvironmentID:   "mac-get-stream",
		Capabilities:    []string{"http", "sse", "ws", "http_stream"},
	})
	rawHello, _ := json.Marshal(hello)
	if err := hostConn.Write(ctx, websocket.MessageText, rawHello); err != nil {
		t.Fatalf("write auth_hello: %v", err)
	}
	if ackFrame, err := readFrame(ctx, hostConn); err != nil || ackFrame.Type != FrameAuthAck {
		t.Fatalf("expected auth_ack, got frame=%v err=%v", ackFrame.Type, err)
	}

	largePayload := bytes.Repeat([]byte(`{"id":"conv_1","title":"site-ops"}`), 4000)
	go func() {
		for {
			f, err := readFrame(context.Background(), hostConn)
			if err != nil {
				return
			}
			if f.Type == FrameStreamOpen {
				openP, _ := DecodePayload[StreamOpenPayload](f)
				if openP.Kind != "http_stream" || openP.Method != http.MethodGet {
					t.Errorf("expected GET http_stream, got kind=%q method=%q", openP.Kind, openP.Method)
				}
				respOpen, _ := NewFrame(FrameStreamOpen, "", f.StreamID, StreamOpenPayload{
					Kind:      "http_stream",
					Status:    http.StatusOK,
					Headers:   map[string][]string{"Content-Type": {"application/json"}},
					Direction: "response",
				})
				rawOpen, _ := json.Marshal(respOpen)
				_ = hostConn.Write(context.Background(), websocket.MessageText, rawOpen)

				const chunkSize = 32 << 10
				var seq int64
				for offset := 0; offset < len(largePayload); offset += chunkSize {
					end := offset + chunkSize
					if end > len(largePayload) {
						end = len(largePayload)
					}
					seq++
					cf, _ := NewFrame(FrameStreamChunk, "", f.StreamID, StreamChunkPayload{
						Sequence: seq,
						Data:     largePayload[offset:end],
						Binary:   true,
					})
					rawChunk, _ := json.Marshal(cf)
					_ = hostConn.Write(context.Background(), websocket.MessageText, rawChunk)
				}
				closeF, _ := NewFrame(FrameStreamClose, "", f.StreamID, StreamClosePayload{Code: 200, Reason: "done"})
				rawClose, _ := json.Marshal(closeF)
				_ = hostConn.Write(context.Background(), websocket.MessageText, rawClose)
			}
		}
	}()

	resp, err := http.Get(ts.URL + "/m/mac-get-stream/api/extensions/botvis.core/conversations?limit=300")
	if err != nil {
		t.Fatalf("GET conversations: %v", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	if resp.StatusCode != http.StatusOK || !bytes.Equal(body, largePayload) {
		t.Fatalf("unexpected GET stream response: status=%d gotLen=%d wantLen=%d", resp.StatusCode, len(body), len(largePayload))
	}
}

func TestSlowStreamDoesNotDeadlockHostTunnel(t *testing.T) {
	srv := NewServer(Config{Region: "cn", PublicURL: "https://botvis.youidian.com"})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	defer srv.CloseAllTunnels()

	hostConn, ack := dialHostTunnel(t, ts.URL, "mac-slow", "")
	if !ack.Accepted {
		t.Fatalf("expected accepted tunnel: %+v", ack)
	}

	// Register a synthetic stalled stream whose chunks channel is already completely full.
	srv.mu.RLock()
	tunnel := srv.tunnels["mac-slow"]
	srv.mu.RUnlock()
	if tunnel == nil {
		t.Fatalf("expected active tunnel for mac-slow")
	}
	stalled := tunnel.registerStream("stalled-1", "ws")
	for i := 0; i < maxStreamChunkChan; i++ {
		stalled.chunks <- StreamChunkPayload{Sequence: int64(i + 1), Data: []byte("fill")}
	}

	// Send one more chunk to the stalled stream followed immediately by a heartbeat.
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	overflowChunk, _ := NewFrame(FrameStreamChunk, "", "stalled-1", StreamChunkPayload{
		Sequence: maxStreamChunkChan + 1,
		Data:     []byte("overflow"),
	})
	rawOverflow, _ := json.Marshal(overflowChunk)
	if err := hostConn.Write(ctx, websocket.MessageText, rawOverflow); err != nil {
		t.Fatalf("write overflow chunk: %v", err)
	}

	hbFrame, _ := NewFrame(FrameHeartbeat, "hb-after-stall", "", HeartbeatPayload{Sequence: 7})
	rawHB, _ := json.Marshal(hbFrame)
	if err := hostConn.Write(ctx, websocket.MessageText, rawHB); err != nil {
		t.Fatalf("write heartbeat: %v", err)
	}

	// The relay should evict the stalled stream (sending stream_close) and still answer the heartbeat.
	gotClose := false
	gotHBAck := false
	for !(gotClose && gotHBAck) {
		f, err := readFrame(ctx, hostConn)
		if err != nil {
			t.Fatalf("readFrame before tunnel recovered (gotClose=%v gotHBAck=%v): %v", gotClose, gotHBAck, err)
		}
		if f.Type == FrameStreamClose && f.StreamID == "stalled-1" {
			gotClose = true
		}
		if f.Type == FrameHeartbeat && f.RequestID == "hb-after-stall" {
			gotHBAck = true
		}
	}
}
