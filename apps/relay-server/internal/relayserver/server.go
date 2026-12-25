package relayserver

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
)

const (
	wsReadLimitBytes         = 96 << 20 // 96 MiB safety ceiling (covers 50 MiB raw + base64 fallback)
	authHelloTimeout         = 10 * time.Second
	streamOpenTimeout        = 15 * time.Second
	httpStreamChunkBytes     = 256 << 10 // 256 KiB per frame so heartbeats & WS interleave freely
	httpStreamThresholdBytes = 256 << 10 // Stream HTTP bodies above 256 KiB
	httpStreamChunkTimeout    = 30 * time.Second
	httpStreamMaxDuration     = 10 * time.Minute
	maxStreamChunkChan        = 128
	streamChunkEnqueueTimeout = 3 * time.Second
	tunnelWriteTimeout        = 15 * time.Second
)

var validMachineIDPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)

// Server is a lightweight, zero-state, multi-region Botvis relay server.
// It stores no user accounts and persists no chat or code data to disk.
type Server struct {
	cfg     Config
	handler http.Handler

	mu      sync.RWMutex
	tunnels map[string]*hostTunnel

	streamSeq atomic.Int64
}

type hostTunnel struct {
	machineID          string
	conn               *websocket.Conn
	ctx                context.Context
	cancel             context.CancelFunc
	supportsHTTPStream bool

	sendMu sync.Mutex

	mu          sync.Mutex
	pendingHTTP map[string]chan HTTPResponsePayload
	streams     map[string]*relayStream
	closed      bool

	activeClients atomic.Int64
}

type relayStream struct {
	id        string
	kind      string
	openReady chan struct{}
	openOnce  sync.Once
	status    int
	headers   http.Header
	chunks    chan StreamChunkPayload
	closed    chan StreamClosePayload
	closeOnce sync.Once
}

// NewServer constructs a configured Botvis relay server.
func NewServer(cfg Config) *Server {
	s := &Server{
		cfg:     cfg.normalized(),
		tunnels: make(map[string]*hostTunnel),
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.handleHealthz)
	mux.HandleFunc("GET /v1/ping", s.handlePing)
	mux.HandleFunc("OPTIONS /v1/ping", s.handlePingOptions)
	mux.HandleFunc("GET /v1/mobile/updates/manifest", s.handleMobileUpdatesManifest)
	mux.HandleFunc("GET /v1/mobile/updates/assets", s.handleMobileUpdatesAsset)
	mux.HandleFunc("GET /v1/mobile/updates/status", s.handleMobileUpdatesStatus)
	mux.HandleFunc("GET /v1/tunnel", s.handleTunnel)
	mux.HandleFunc("/m/", s.handleMachineProxy)
	s.handler = mux
	return s
}

// Config returns the normalized server configuration.
func (s *Server) Config() Config {
	return s.cfg
}

// Handler returns the root http.Handler.
func (s *Server) Handler() http.Handler {
	return s.handler
}

// ActiveTunnelCount returns the number of currently connected host tunnels.
func (s *Server) ActiveTunnelCount() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.tunnels)
}

// HasTunnel reports whether machineID currently has an active connected tunnel.
func (s *Server) HasTunnel(machineID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	_, ok := s.tunnels[machineID]
	return ok
}

// CloseAllTunnels forcibly closes all connected host tunnels (used on shutdown).
func (s *Server) CloseAllTunnels() {
	s.mu.Lock()
	list := make([]*hostTunnel, 0, len(s.tunnels))
	for id, t := range s.tunnels {
		list = append(list, t)
		delete(s.tunnels, id)
	}
	s.mu.Unlock()
	for _, t := range list {
		t.close(websocket.StatusGoingAway, "relay server shutting down")
	}
}

func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"region":        s.cfg.Region,
		"label":         s.cfg.Label,
		"activeTunnels": s.ActiveTunnelCount(),
		"serverTime":    time.Now().UTC().Format(time.RFC3339Nano),
	})
}

func (s *Server) handlePingOptions(w http.ResponseWriter, r *http.Request) {
	setPermissiveCORS(w)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handlePing(w http.ResponseWriter, r *http.Request) {
	setPermissiveCORS(w)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"region":     s.cfg.Region,
		"label":      s.cfg.Label,
		"serverTime": time.Now().UTC().Format(time.RFC3339Nano),
	})
}

func (s *Server) handleTunnel(w http.ResponseWriter, r *http.Request) {
	headerSecret := extractSharedSecret(r)

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify:   true,
		CompressionMode:      websocket.CompressionContextTakeover,
		CompressionThreshold: 512,
	})
	if err != nil {
		return
	}
	conn.SetReadLimit(wsReadLimitBytes)

	// Read initial auth_hello frame within timeout.
	helloCtx, helloCancel := context.WithTimeout(r.Context(), authHelloTimeout)
	frame, err := readFrame(helloCtx, conn)
	helloCancel()
	if err != nil {
		_ = conn.Close(websocket.StatusPolicyViolation, "expected auth_hello frame")
		return
	}
	if frame.Type != FrameAuthHello {
		_ = sendAuthReject(r.Context(), conn, frame.RequestID, fmt.Sprintf("expected auth_hello, got %s", frame.Type))
		_ = conn.Close(websocket.StatusPolicyViolation, "expected auth_hello")
		return
	}
	hello, err := DecodePayload[AuthHelloPayload](frame)
	if err != nil {
		_ = sendAuthReject(r.Context(), conn, frame.RequestID, "invalid auth_hello payload")
		_ = conn.Close(websocket.StatusPolicyViolation, "invalid auth_hello")
		return
	}

	// Validate optional shared secret if configured on the relay node.
	if s.cfg.SharedSecret != "" {
		provided := headerSecret
		if provided == "" {
			provided = strings.TrimSpace(hello.Proof)
		}
		if subtle.ConstantTimeCompare([]byte(provided), []byte(s.cfg.SharedSecret)) != 1 {
			_ = sendAuthReject(r.Context(), conn, frame.RequestID, "invalid relay shared secret")
			_ = conn.Close(websocket.StatusPolicyViolation, "unauthorized")
			return
		}
	}

	machineID := firstNonEmpty(
		strings.TrimSpace(r.URL.Query().Get("machineId")),
		strings.TrimSpace(r.URL.Query().Get("environmentId")),
		strings.TrimSpace(hello.EnvironmentID),
	)
	if !validMachineIDPattern.MatchString(machineID) {
		_ = sendAuthReject(r.Context(), conn, frame.RequestID, "invalid or missing machineId")
		_ = conn.Close(websocket.StatusPolicyViolation, "invalid machineId")
		return
	}

	tunnelCtx, tunnelCancel := context.WithCancel(context.Background())
	t := &hostTunnel{
		machineID:          machineID,
		conn:               conn,
		ctx:                tunnelCtx,
		cancel:             tunnelCancel,
		supportsHTTPStream: hasCapability(hello.Capabilities, "http_stream"),
		pendingHTTP:        make(map[string]chan HTTPResponsePayload),
		streams:            make(map[string]*relayStream),
	}

	// Register tunnel and cleanly replace any stale connection for the same machineId.
	var replaced *hostTunnel
	s.mu.Lock()
	if prev, ok := s.tunnels[machineID]; ok && prev != t {
		replaced = prev
	}
	s.tunnels[machineID] = t
	s.mu.Unlock()
	if replaced != nil {
		replaced.close(websocket.StatusNormalClosure, "replaced by new host connection")
	}

	defer func() {
		s.mu.Lock()
		if s.tunnels[machineID] == t {
			delete(s.tunnels, machineID)
		}
		s.mu.Unlock()
		t.close(websocket.StatusNormalClosure, "tunnel closed")
	}()

	publicBase := s.resolvePublicBaseURL(r)
	publicURL := strings.TrimRight(publicBase, "/") + "/m/" + machineID

	ackFrame, err := NewFrame(FrameAuthAck, frame.RequestID, "", AuthAckPayload{
		Accepted:            true,
		EnvironmentID:       machineID,
		PublicURL:           publicURL,
		ActiveClientCount:   0,
		HeartbeatIntervalMs: int(s.cfg.HeartbeatInterval / time.Millisecond),
	})
	if err != nil {
		return
	}
	if err := t.send(tunnelCtx, ackFrame); err != nil {
		return
	}

	s.runTunnelReadLoop(t)
}

func (s *Server) runTunnelReadLoop(t *hostTunnel) {
	for {
		frame, err := readFrame(t.ctx, t.conn)
		if err != nil {
			return
		}
		switch frame.Type {
		case FrameHeartbeat:
			hb, err := DecodePayload[HeartbeatPayload](frame)
			if err != nil {
				continue
			}
			if !hb.Ack {
				hb.Ack = true
				hb.ActiveClientCount = int(t.activeClients.Load())
				if resp, err := NewFrame(FrameHeartbeat, frame.RequestID, "", hb); err == nil {
					_ = t.send(t.ctx, resp)
				}
			}
		case FrameHTTPResponse:
			payload, err := DecodePayload[HTTPResponsePayload](frame)
			if err != nil {
				continue
			}
			t.mu.Lock()
			ch := t.pendingHTTP[frame.RequestID]
			delete(t.pendingHTTP, frame.RequestID)
			t.mu.Unlock()
			if ch != nil {
				select {
				case ch <- payload:
				default:
				}
			}
		case FrameStreamOpen:
			payload, err := DecodePayload[StreamOpenPayload](frame)
			if err != nil {
				continue
			}
			t.mu.Lock()
			st := t.streams[frame.StreamID]
			t.mu.Unlock()
			if st != nil {
				st.openOnce.Do(func() {
					st.status = payload.Status
					if st.status == 0 {
						st.status = http.StatusOK
					}
					st.headers = make(http.Header)
					for k, vals := range payload.Headers {
						for _, v := range vals {
							st.headers.Add(k, v)
						}
					}
					close(st.openReady)
				})
			}
		case FrameStreamChunk:
			payload, err := DecodePayload[StreamChunkPayload](frame)
			if err != nil {
				continue
			}
			t.mu.Lock()
			st := t.streams[frame.StreamID]
			t.mu.Unlock()
			if st != nil {
				// Fast path: deliver immediately without allocating a timer.
				select {
				case st.chunks <- payload:
				default:
					// A stalled/half-open mobile stream must never deadlock runTunnelReadLoop
					// for other streams, HTTP requests, or heartbeats on this host tunnel.
					waitTimer := time.NewTimer(streamChunkEnqueueTimeout)
					select {
					case st.chunks <- payload:
						waitTimer.Stop()
					case <-st.closed:
						waitTimer.Stop()
					case <-t.ctx.Done():
						waitTimer.Stop()
						return
					case <-waitTimer.C:
						t.removeStream(frame.StreamID)
						st.markClosed(StreamClosePayload{
							Code:   1008,
							Reason: "slow consumer",
							Error:  "client stream backpressure exceeded",
						})
						go s.sendStreamClose(t, frame.StreamID, 1008, "slow consumer")
					}
				}
			}
		case FrameStreamClose:
			payload, _ := DecodePayload[StreamClosePayload](frame)
			t.mu.Lock()
			st := t.streams[frame.StreamID]
			delete(t.streams, frame.StreamID)
			t.mu.Unlock()
			if st != nil {
				st.markClosed(payload)
			}
		}
	}
}

func (s *Server) handleMachineProxy(w http.ResponseWriter, r *http.Request) {
	machineID, targetPath, ok := parseMachinePath(r.URL.Path)
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error": "invalid machine path",
			"code":  "NOT_FOUND",
		})
		return
	}

	s.mu.RLock()
	tunnel := s.tunnels[machineID]
	s.mu.RUnlock()
	if tunnel == nil {
		if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
		}
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error": "host is offline or not connected to this relay node",
			"code":  "HOST_OFFLINE",
		})
		return
	}

	if isWebSocketUpgrade(r) {
		s.proxyWebSocket(w, r, tunnel, targetPath)
		return
	}
	if isSSERequest(r, targetPath) {
		s.proxySSE(w, r, tunnel, targetPath)
		return
	}
	if tunnel.supportsHTTPStream && shouldStreamHTTPRequest(r, targetPath) {
		s.proxyHTTPStream(w, r, tunnel, targetPath)
		return
	}
	s.proxyHTTP(w, r, tunnel, targetPath)
}

func (s *Server) proxyHTTP(w http.ResponseWriter, r *http.Request, t *hostTunnel, targetPath string) {
	var bodyBytes []byte
	if r.Body != nil {
		limited := http.MaxBytesReader(w, r.Body, s.cfg.MaxBodyBytes)
		var err error
		bodyBytes, err = io.ReadAll(limited)
		if err != nil {
			var maxBytesErr *http.MaxBytesError
			if errors.As(err, &maxBytesErr) {
				writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{
					"error": "request body exceeds relay limit",
					"code":  "PAYLOAD_TOO_LARGE",
				})
				return
			}
			if r.Context().Err() != nil {
				return
			}
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "failed to read request body",
				"code":  "BAD_REQUEST",
			})
			return
		}
	}

	reqID := "req_" + uuid.NewString()
	respCh := make(chan HTTPResponsePayload, 1)

	t.mu.Lock()
	if t.closed {
		t.mu.Unlock()
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "host tunnel closed", "code": "TUNNEL_CLOSED"})
		return
	}
	t.pendingHTTP[reqID] = respCh
	t.mu.Unlock()

	defer func() {
		t.mu.Lock()
		delete(t.pendingHTTP, reqID)
		t.mu.Unlock()
	}()

	frame, err := NewFrame(FrameHTTPRequest, reqID, "", HTTPRequestPayload{
		Method:   r.Method,
		Path:     targetPath,
		Query:    r.URL.RawQuery,
		Headers:  cloneForwardHeaders(r.Header),
		Body:     bodyBytes,
		ClientIP: extractClientIP(r),
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to encode relay frame", "code": "INTERNAL_ERROR"})
		return
	}

	reqCtx, cancel := context.WithTimeout(r.Context(), s.cfg.RequestTimeout)
	defer cancel()

	if err := t.send(reqCtx, frame); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "failed to forward request to host", "code": "TUNNEL_SEND_FAILED"})
		return
	}

	select {
	case <-reqCtx.Done():
		if errors.Is(reqCtx.Err(), context.DeadlineExceeded) {
			writeJSON(w, http.StatusGatewayTimeout, map[string]string{"error": "host request timed out", "code": "GATEWAY_TIMEOUT"})
		}
		return
	case <-t.ctx.Done():
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "host disconnected", "code": "HOST_DISCONNECTED"})
		return
	case resp, ok := <-respCh:
		if !ok {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "host disconnected", "code": "HOST_DISCONNECTED"})
			return
		}
		copyResponseHeaders(w.Header(), resp.Headers)
		status := resp.Status
		if status <= 0 {
			status = http.StatusOK
		}
		w.WriteHeader(status)
		if len(resp.Body) > 0 {
			_, _ = w.Write(resp.Body)
		}
	}
}

func (s *Server) proxyHTTPStream(w http.ResponseWriter, r *http.Request, t *hostTunnel, targetPath string) {
	streamID := fmt.Sprintf("http_%d_%s", s.streamSeq.Add(1), uuid.NewString()[:8])
	st := t.registerStream(streamID, "http_stream")
	if st == nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "host tunnel closed", "code": "TUNNEL_CLOSED"})
		return
	}
	defer t.removeStream(streamID)

	streamCtx, streamCancel := context.WithTimeout(r.Context(), httpStreamMaxDuration)
	defer streamCancel()

	openFrame, err := NewFrame(FrameStreamOpen, "", streamID, StreamOpenPayload{
		Kind:      "http_stream",
		Method:    r.Method,
		Path:      targetPath,
		Query:     r.URL.RawQuery,
		Headers:   cloneForwardHeaders(r.Header),
		Direction: "request",
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to encode stream_open", "code": "INTERNAL_ERROR"})
		return
	}
	openSendCtx, openSendCancel := context.WithTimeout(streamCtx, httpStreamChunkTimeout)
	err = t.send(openSendCtx, openFrame)
	openSendCancel()
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "failed to forward request to host", "code": "TUNNEL_SEND_FAILED"})
		return
	}

	// Stream the request body in small chunks so heartbeats and WebSocket frames interleave freely.
	bodyDone := make(chan error, 1)
	go func() {
		defer close(bodyDone)
		var seq int64
		if r.Body != nil {
			limited := http.MaxBytesReader(w, r.Body, s.cfg.MaxBodyBytes)
			buf := make([]byte, httpStreamChunkBytes)
			for {
				n, readErr := limited.Read(buf)
				if n > 0 {
					seq++
					chunk := make([]byte, n)
					copy(chunk, buf[:n])
					cf, frameErr := NewFrame(FrameStreamChunk, "", streamID, StreamChunkPayload{
						Sequence: seq,
						Data:     chunk,
						Binary:   true,
					})
					if frameErr != nil {
						bodyDone <- frameErr
						return
					}
					chunkCtx, chunkCancel := context.WithTimeout(streamCtx, httpStreamChunkTimeout)
					sendErr := t.send(chunkCtx, cf)
					chunkCancel()
					if sendErr != nil {
						bodyDone <- sendErr
						return
					}
				}
				if readErr != nil {
					if errors.Is(readErr, io.EOF) {
						break
					}
					bodyDone <- readErr
					return
				}
			}
		}
		seq++
		eofFrame, frameErr := NewFrame(FrameStreamChunk, "", streamID, StreamChunkPayload{
			Sequence: seq,
			EOF:      true,
		})
		if frameErr != nil {
			bodyDone <- frameErr
			return
		}
		eofCtx, eofCancel := context.WithTimeout(streamCtx, httpStreamChunkTimeout)
		sendErr := t.send(eofCtx, eofFrame)
		eofCancel()
		if sendErr != nil {
			bodyDone <- sendErr
		}
	}()

	// Wait for host response headers (or an early host rejection / body error).
	var respTimer *time.Timer
	var respTimerCh <-chan time.Time
	defer func() {
		if respTimer != nil {
			respTimer.Stop()
		}
	}()

	bodyDoneCh := bodyDone
	for {
		select {
		case <-st.openReady:
			goto writeResponse
		case err, ok := <-bodyDoneCh:
			bodyDoneCh = nil
			if ok && err != nil {
				var maxBytesErr *http.MaxBytesError
				if errors.As(err, &maxBytesErr) {
					s.sendStreamClose(t, streamID, http.StatusRequestEntityTooLarge, "request body exceeds relay limit")
					writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{
						"error": "request body exceeds relay limit",
						"code":  "PAYLOAD_TOO_LARGE",
					})
					return
				}
				if r.Context().Err() != nil {
					s.sendStreamClose(t, streamID, 1000, "client disconnected")
					return
				}
				s.sendStreamClose(t, streamID, http.StatusBadGateway, "request stream failed")
				writeJSON(w, http.StatusBadGateway, map[string]string{
					"error": "failed to stream request body to host",
					"code":  "TUNNEL_SEND_FAILED",
				})
				return
			}
			// Request body finished streaming; now bound the host response wait by RequestTimeout.
			respTimer = time.NewTimer(s.cfg.RequestTimeout)
			respTimerCh = respTimer.C
		case <-respTimerCh:
			s.sendStreamClose(t, streamID, 1008, "host request timed out")
			writeJSON(w, http.StatusGatewayTimeout, map[string]string{"error": "host request timed out", "code": "GATEWAY_TIMEOUT"})
			return
		case <-streamCtx.Done():
			s.sendStreamClose(t, streamID, 1008, "stream timeout or cancelled")
			if errors.Is(streamCtx.Err(), context.DeadlineExceeded) {
				writeJSON(w, http.StatusGatewayTimeout, map[string]string{"error": "host request timed out", "code": "GATEWAY_TIMEOUT"})
			}
			return
		case <-t.ctx.Done():
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "host disconnected", "code": "HOST_DISCONNECTED"})
			return
		}
	}

writeResponse:
	copyResponseHeaders(w.Header(), st.headers)
	status := st.status
	if status <= 0 {
		status = http.StatusOK
	}
	w.WriteHeader(status)
	flusher, _ := w.(http.Flusher)

	for {
		select {
		case <-streamCtx.Done():
			s.sendStreamClose(t, streamID, 1000, "client disconnected")
			return
		case <-t.ctx.Done():
			return
		case chunk, ok := <-st.chunks:
			if !ok {
				return
			}
			if len(chunk.Data) > 0 {
				if _, err := w.Write(chunk.Data); err != nil {
					s.sendStreamClose(t, streamID, 1001, "client write error")
					return
				}
				if flusher != nil {
					flusher.Flush()
				}
			}
		case <-st.closed:
			for {
				select {
				case chunk, ok := <-st.chunks:
					if !ok {
						return
					}
					if len(chunk.Data) > 0 {
						_, _ = w.Write(chunk.Data)
					}
				default:
					return
				}
			}
		}
	}
}

func (s *Server) proxySSE(w http.ResponseWriter, r *http.Request, t *hostTunnel, targetPath string) {
	streamID := fmt.Sprintf("sse_%d_%s", s.streamSeq.Add(1), uuid.NewString()[:8])
	st := t.registerStream(streamID, "sse")
	if st == nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "host tunnel closed", "code": "TUNNEL_CLOSED"})
		return
	}
	t.activeClients.Add(1)
	defer func() {
		t.activeClients.Add(-1)
		t.removeStream(streamID)
	}()

	openFrame, err := NewFrame(FrameStreamOpen, "", streamID, StreamOpenPayload{
		Kind:        "sse",
		Method:      r.Method,
		Path:        targetPath,
		Query:       r.URL.RawQuery,
		Headers:     cloneForwardHeaders(r.Header),
		LastEventID: r.Header.Get("Last-Event-ID"),
		Direction:   "request",
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to encode stream_open", "code": "INTERNAL_ERROR"})
		return
	}
	if err := t.send(r.Context(), openFrame); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "failed to open stream on host", "code": "TUNNEL_SEND_FAILED"})
		return
	}

	openTimer := time.NewTimer(streamOpenTimeout)
	defer openTimer.Stop()

	select {
	case <-st.openReady:
	case <-r.Context().Done():
		s.sendStreamClose(t, streamID, 1000, "client disconnected")
		return
	case <-t.ctx.Done():
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "host disconnected", "code": "HOST_DISCONNECTED"})
		return
	case <-openTimer.C:
		s.sendStreamClose(t, streamID, 1008, "stream open timeout")
		writeJSON(w, http.StatusGatewayTimeout, map[string]string{"error": "host stream open timed out", "code": "GATEWAY_TIMEOUT"})
		return
	}

	copyResponseHeaders(w.Header(), st.headers)
	status := st.status
	if status <= 0 {
		status = http.StatusOK
	}
	w.WriteHeader(status)
	flusher, _ := w.(http.Flusher)
	if flusher != nil {
		flusher.Flush()
	}

	for {
		select {
		case <-r.Context().Done():
			s.sendStreamClose(t, streamID, 1000, "client disconnected")
			return
		case <-t.ctx.Done():
			return
		case chunk, ok := <-st.chunks:
			if !ok {
				return
			}
			if len(chunk.Data) > 0 {
				if _, err := w.Write(chunk.Data); err != nil {
					s.sendStreamClose(t, streamID, 1001, "client write error")
					return
				}
				if flusher != nil {
					flusher.Flush()
				}
			}
		case <-st.closed:
			// Drain any buffered chunks before exiting.
			for {
				select {
				case chunk, ok := <-st.chunks:
					if !ok {
						return
					}
					if len(chunk.Data) > 0 {
						_, _ = w.Write(chunk.Data)
						if flusher != nil {
							flusher.Flush()
						}
					}
				default:
					return
				}
			}
		}
	}
}

func (s *Server) proxyWebSocket(w http.ResponseWriter, r *http.Request, t *hostTunnel, targetPath string) {
	var subprotocols []string
	for _, hdr := range r.Header.Values("Sec-WebSocket-Protocol") {
		for _, part := range strings.Split(hdr, ",") {
			if p := strings.TrimSpace(part); p != "" {
				subprotocols = append(subprotocols, p)
			}
		}
	}

	clientConn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify:   true,
		Subprotocols:         subprotocols,
		CompressionMode:      websocket.CompressionContextTakeover,
		CompressionThreshold: 512,
	})
	if err != nil {
		return
	}
	clientConn.SetReadLimit(wsReadLimitBytes)
	defer func() { _ = clientConn.Close(websocket.StatusNormalClosure, "") }()

	streamID := fmt.Sprintf("ws_%d_%s", s.streamSeq.Add(1), uuid.NewString()[:8])
	st := t.registerStream(streamID, "ws")
	if st == nil {
		_ = clientConn.Close(websocket.StatusGoingAway, "host tunnel closed")
		return
	}
	t.activeClients.Add(1)
	defer func() {
		t.activeClients.Add(-1)
		t.removeStream(streamID)
	}()

	headers := cloneForwardHeaders(r.Header)
	if len(subprotocols) > 0 {
		headers["Sec-WebSocket-Protocol"] = []string{strings.Join(subprotocols, ", ")}
	}

	openFrame, err := NewFrame(FrameStreamOpen, "", streamID, StreamOpenPayload{
		Kind:      "ws",
		Method:    r.Method,
		Path:      targetPath,
		Query:     r.URL.RawQuery,
		Headers:   headers,
		Direction: "request",
	})
	if err != nil {
		_ = clientConn.Close(websocket.StatusInternalError, "encode failed")
		return
	}

	wsCtx, wsCancel := context.WithCancel(r.Context())
	defer wsCancel()

	if err := t.send(wsCtx, openFrame); err != nil {
		_ = clientConn.Close(websocket.StatusGoingAway, "host tunnel unavailable")
		return
	}

	openTimer := time.NewTimer(streamOpenTimeout)
	defer openTimer.Stop()
	select {
	case <-st.openReady:
	case closePayload := <-st.closed:
		reason := closePayload.Error
		if reason == "" {
			reason = closePayload.Reason
		}
		_ = clientConn.Close(websocket.StatusGoingAway, reason)
		return
	case <-wsCtx.Done():
		s.sendStreamClose(t, streamID, 1000, "client cancelled")
		return
	case <-t.ctx.Done():
		_ = clientConn.Close(websocket.StatusGoingAway, "host disconnected")
		return
	case <-openTimer.C:
		s.sendStreamClose(t, streamID, 1008, "ws open timeout")
		_ = clientConn.Close(websocket.StatusPolicyViolation, "host ws open timeout")
		return
	}

	if st.status >= 400 {
		_ = clientConn.Close(websocket.StatusPolicyViolation, fmt.Sprintf("host rejected websocket (%d)", st.status))
		return
	}

	var wg sync.WaitGroup

	// Pump host -> client WebSocket.
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer wsCancel()
		for {
			select {
			case <-wsCtx.Done():
				return
			case <-t.ctx.Done():
				_ = clientConn.Close(websocket.StatusGoingAway, "host disconnected")
				return
			case chunk, ok := <-st.chunks:
				if !ok {
					return
				}
				msgType := websocket.MessageText
				if chunk.Binary {
					msgType = websocket.MessageBinary
				}
				if err := clientConn.Write(wsCtx, msgType, chunk.Data); err != nil {
					return
				}
			case closePayload := <-st.closed:
				// Drain buffered chunks before closing.
				for {
					select {
					case chunk, ok := <-st.chunks:
						if !ok {
							goto doClose
						}
						msgType := websocket.MessageText
						if chunk.Binary {
							msgType = websocket.MessageBinary
						}
						_ = clientConn.Write(wsCtx, msgType, chunk.Data)
					default:
						goto doClose
					}
				}
			doClose:
				code := websocket.StatusNormalClosure
				if closePayload.Code >= 1000 && closePayload.Code < 5000 {
					code = websocket.StatusCode(closePayload.Code)
				}
				_ = clientConn.Close(code, closePayload.Reason)
				return
			}
		}
	}()

	// Pump client WebSocket -> host tunnel.
	var seq int64
	for {
		msgType, data, err := clientConn.Read(wsCtx)
		if err != nil {
			s.sendStreamClose(t, streamID, 1000, "client closed")
			wsCancel()
			break
		}
		seq++
		chunkFrame, err := NewFrame(FrameStreamChunk, "", streamID, StreamChunkPayload{
			Sequence: seq,
			Data:     data,
			Binary:   msgType == websocket.MessageBinary,
		})
		if err != nil {
			continue
		}
		if err := t.send(wsCtx, chunkFrame); err != nil {
			wsCancel()
			break
		}
	}

	wg.Wait()
}

func (s *Server) sendStreamClose(t *hostTunnel, streamID string, code int, reason string) {
	cf, err := NewFrame(FrameStreamClose, "", streamID, StreamClosePayload{
		Code:   code,
		Reason: reason,
	})
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = t.send(ctx, cf)
}

func (s *Server) resolvePublicBaseURL(r *http.Request) string {
	if s.cfg.PublicURL != "" {
		return s.cfg.PublicURL
	}
	scheme := "http"
	if proto := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")); proto != "" {
		scheme = strings.ToLower(strings.Split(proto, ",")[0])
	} else if r.TLS != nil {
		scheme = "https"
	}
	host := strings.TrimSpace(r.Header.Get("X-Forwarded-Host"))
	if host == "" {
		host = r.Host
	}
	if host == "" {
		host = "localhost"
	}
	return scheme + "://" + host
}

func (t *hostTunnel) send(ctx context.Context, f RelayFrame) error {
	raw, err := json.Marshal(f)
	if err != nil {
		return err
	}
	writeCtx := ctx
	var cancel context.CancelFunc
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		writeCtx, cancel = context.WithTimeout(ctx, tunnelWriteTimeout)
		defer cancel()
	}
	t.sendMu.Lock()
	defer t.sendMu.Unlock()
	return t.conn.Write(writeCtx, websocket.MessageText, raw)
}

func (t *hostTunnel) registerStream(streamID, kind string) *relayStream {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return nil
	}
	st := &relayStream{
		id:        streamID,
		kind:      kind,
		openReady: make(chan struct{}),
		headers:   make(http.Header),
		chunks:    make(chan StreamChunkPayload, maxStreamChunkChan),
		closed:    make(chan StreamClosePayload, 1),
	}
	t.streams[streamID] = st
	return st
}

func (t *hostTunnel) removeStream(streamID string) {
	t.mu.Lock()
	delete(t.streams, streamID)
	t.mu.Unlock()
}

func (t *hostTunnel) close(code websocket.StatusCode, reason string) {
	t.mu.Lock()
	if t.closed {
		t.mu.Unlock()
		return
	}
	t.closed = true
	for id, ch := range t.pendingHTTP {
		close(ch)
		delete(t.pendingHTTP, id)
	}
	for id, st := range t.streams {
		st.markClosed(StreamClosePayload{Code: int(code), Reason: reason})
		delete(t.streams, id)
	}
	t.mu.Unlock()

	t.cancel()
	_ = t.conn.Close(code, reason)
}

func (st *relayStream) markClosed(payload StreamClosePayload) {
	st.openOnce.Do(func() {
		if st.status == 0 {
			st.status = http.StatusBadGateway
		}
		close(st.openReady)
	})
	st.closeOnce.Do(func() {
		select {
		case st.closed <- payload:
		default:
		}
		close(st.closed)
	})
}

func readFrame(ctx context.Context, conn *websocket.Conn) (RelayFrame, error) {
	_, data, err := conn.Read(ctx)
	if err != nil {
		return RelayFrame{}, err
	}
	var f RelayFrame
	if err := json.Unmarshal(data, &f); err != nil {
		return RelayFrame{}, fmt.Errorf("decode relay frame: %w", err)
	}
	return f, nil
}

func sendAuthReject(ctx context.Context, conn *websocket.Conn, requestID, reason string) error {
	f, err := NewFrame(FrameAuthAck, requestID, "", AuthAckPayload{
		Accepted: false,
		Error:    reason,
	})
	if err != nil {
		return err
	}
	raw, err := json.Marshal(f)
	if err != nil {
		return err
	}
	return conn.Write(ctx, websocket.MessageText, raw)
}

func parseMachinePath(urlPath string) (machineID string, targetPath string, ok bool) {
	trimmed := strings.TrimPrefix(urlPath, "/m/")
	if trimmed == urlPath || trimmed == "" {
		return "", "", false
	}
	slashIdx := strings.IndexByte(trimmed, '/')
	if slashIdx < 0 {
		machineID = trimmed
		targetPath = "/"
	} else {
		machineID = trimmed[:slashIdx]
		targetPath = trimmed[slashIdx:]
		if targetPath == "" {
			targetPath = "/"
		}
	}
	if !validMachineIDPattern.MatchString(machineID) {
		return "", "", false
	}
	return machineID, targetPath, true
}

func isWebSocketUpgrade(r *http.Request) bool {
	if r.Method != http.MethodGet {
		return false
	}
	if !strings.EqualFold(strings.TrimSpace(r.Header.Get("Upgrade")), "websocket") {
		return false
	}
	for _, v := range r.Header.Values("Connection") {
		for _, token := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(token), "upgrade") {
				return true
			}
		}
	}
	return false
}

func hasCapability(capabilities []string, name string) bool {
	for _, cap := range capabilities {
		if strings.EqualFold(strings.TrimSpace(cap), name) {
			return true
		}
	}
	return false
}

func shouldStreamHTTPRequest(r *http.Request, targetPath string) bool {
	if strings.HasPrefix(targetPath, "/api/attachments/upload/") &&
		(r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodPatch) {
		return true
	}
	if r.ContentLength > httpStreamThresholdBytes {
		return true
	}
	if r.ContentLength < 0 && (r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodPatch) {
		return true
	}
	// Stream potentially large API GET responses in chunks so they never head-of-line block
	// WebSocket thread sync frames or heartbeats on the shared host tunnel.
	if r.Method == http.MethodGet && isStreamableLargeGetPath(targetPath) {
		return true
	}
	return false
}

func isStreamableLargeGetPath(targetPath string) bool {
	return strings.HasPrefix(targetPath, "/api/orchestration/") ||
		strings.HasPrefix(targetPath, "/api/extensions/botvis.core/conversations") ||
		strings.HasPrefix(targetPath, "/api/extensions/botvis.core/projects") ||
		strings.HasPrefix(targetPath, "/api/extensions/botvis.core/bots") ||
		strings.HasPrefix(targetPath, "/api/extensions/botvis.core/schedules")
}

func isSSERequest(r *http.Request, targetPath string) bool {
	if r.Method != http.MethodGet {
		return false
	}
	if strings.Contains(strings.ToLower(r.Header.Get("Accept")), "text/event-stream") {
		return true
	}
	return strings.HasSuffix(targetPath, "/events/stream")
}

var hopByHopHeaders = map[string]struct{}{
	"connection":          {},
	"keep-alive":          {},
	"proxy-authenticate":  {},
	"proxy-authorization": {},
	"te":                  {},
	"trailer":             {},
	"trailers":            {},
	"transfer-encoding":   {},
	"upgrade":             {},
}

func cloneForwardHeaders(h http.Header) map[string][]string {
	out := make(map[string][]string, len(h))
	for k, vals := range h {
		if _, hop := hopByHopHeaders[strings.ToLower(k)]; hop {
			continue
		}
		out[k] = append([]string(nil), vals...)
	}
	return out
}

func copyResponseHeaders(dst http.Header, src map[string][]string) {
	for k, vals := range src {
		if _, hop := hopByHopHeaders[strings.ToLower(k)]; hop {
			continue
		}
		for _, v := range vals {
			dst.Add(k, v)
		}
	}
}

func extractSharedSecret(r *http.Request) string {
	if s := strings.TrimSpace(r.Header.Get("X-Botvis-Relay-Secret")); s != "" {
		return s
	}
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(auth) >= 7 && strings.EqualFold(auth[:7], "Bearer ") {
		return strings.TrimSpace(auth[7:])
	}
	return ""
}

func extractClientIP(r *http.Request) string {
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		return strings.TrimSpace(strings.Split(xff, ",")[0])
	}
	if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
		return xri
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		return host
	}
	return r.RemoteAddr
}

func setPermissiveCORS(w http.ResponseWriter) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "*")
	w.Header().Set("Cache-Control", "no-store")
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}
