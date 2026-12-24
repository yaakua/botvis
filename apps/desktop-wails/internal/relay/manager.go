package relay

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

const (
	StateDisabled   = "disabled"
	StateConnecting = "connecting"
	StateConnected  = "connected"
	StateBackoff    = "backoff"
	StateError      = "error"

	defaultInitialBackoff    = 500 * time.Millisecond
	defaultMaxBackoff        = 30 * time.Second
	defaultHeartbeatInterval = 15 * time.Second
	streamWriteChunkBytes    = 64 << 10 // 64 KiB max per outbound stream_chunk frame so WS messages interleave tightly
)

// ManagerOptions configures RelayManager timings and callbacks.
type ManagerOptions struct {
	Transport         TunnelTransport
	Handler           http.Handler
	InitialBackoff    time.Duration
	MaxBackoff        time.Duration
	HeartbeatInterval time.Duration
	OnStatusChange    func(domain.RelayStatus)
}

// RelayManager runs the outbound relay tunnel state machine, reconnection backoff, and request/stream multiplexing.
type RelayManager struct {
	mu                 sync.RWMutex
	transport          TunnelTransport
	handler            http.Handler
	localTargetURLFunc func() string
	initialBackoff     time.Duration
	maxBackoff         time.Duration
	heartbeatInterval  time.Duration
	onStatusChange     func(domain.RelayStatus)

	cfg             domain.RelayConfig
	state           string
	publicURL       *string
	lastHeartbeatAt *string
	lastError       *string
	activeClients   int
	backoffHistory  []time.Duration
	stateHistory    []string

	runMu     sync.Mutex
	runCancel context.CancelFunc
	runDone   chan struct{}
}

// NewRelayManager constructs a RelayManager in the disabled state.
func NewRelayManager(opts ManagerOptions) *RelayManager {
	initBackoff := opts.InitialBackoff
	if initBackoff <= 0 {
		initBackoff = defaultInitialBackoff
	}
	maxBackoff := opts.MaxBackoff
	if maxBackoff <= 0 {
		maxBackoff = defaultMaxBackoff
	}
	if maxBackoff < initBackoff {
		maxBackoff = initBackoff
	}
	hb := opts.HeartbeatInterval
	if hb <= 0 {
		hb = defaultHeartbeatInterval
	}
	return &RelayManager{
		transport:         opts.Transport,
		handler:           opts.Handler,
		initialBackoff:    initBackoff,
		maxBackoff:        maxBackoff,
		heartbeatInterval: hb,
		onStatusChange:    opts.OnStatusChange,
		state:             StateDisabled,
	}
}

// SetTransport sets the TunnelTransport used when dialing outbound relay connections.
func (m *RelayManager) SetTransport(t TunnelTransport) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.transport = t
}

// Transport returns the configured TunnelTransport (or nil if unset).
func (m *RelayManager) Transport() TunnelTransport {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.transport
}

// SetHandler sets the local HTTP handler (e.g. gateway server) invoked for forwarded requests and streams.
func (m *RelayManager) SetHandler(h http.Handler) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.handler = h
}

// SetLocalTargetURL sets a fixed local HTTP base URL (e.g. http://127.0.0.1:3773) used for proxying WebSocket upgrades.
func (m *RelayManager) SetLocalTargetURL(rawURL string) {
	trimmed := strings.TrimSpace(rawURL)
	m.SetLocalTargetURLFunc(func() string { return trimmed })
}

// SetLocalTargetURLFunc sets a resolver returning the local HTTP base URL for proxying WebSocket upgrades.
func (m *RelayManager) SetLocalTargetURLFunc(fn func() string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.localTargetURLFunc = fn
}

// OnStatusChange registers a callback notified whenever the relay state updates.
func (m *RelayManager) OnStatusChange(fn func(domain.RelayStatus)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onStatusChange = fn
}

// ApplyConfig starts, restarts, or disables the relay connection according to cfg.
func (m *RelayManager) ApplyConfig(parentCtx context.Context, cfg domain.RelayConfig) {
	m.stopLoop()

	m.mu.Lock()
	m.cfg = cfg
	m.backoffHistory = nil
	m.stateHistory = nil
	if !cfg.Enabled || strings.TrimSpace(cfg.RelayURL) == "" || m.transport == nil {
		m.state = StateDisabled
		m.publicURL = nil
		m.lastError = nil
		m.stateHistory = append(m.stateHistory, StateDisabled)
		status := m.snapshotLocked()
		cb := m.onStatusChange
		m.mu.Unlock()
		if cb != nil {
			cb(status)
		}
		return
	}
	m.mu.Unlock()

	if parentCtx == nil {
		parentCtx = context.Background()
	}
	ctx, cancel := context.WithCancel(parentCtx)
	done := make(chan struct{})

	m.runMu.Lock()
	m.runCancel = cancel
	m.runDone = done
	m.runMu.Unlock()

	go m.runLoop(ctx, cfg, done)
}

// Stop tears down any active tunnel connection and transitions to disabled.
func (m *RelayManager) Stop() {
	m.stopLoop()
	m.mu.Lock()
	m.state = StateDisabled
	m.publicURL = nil
	status := m.snapshotLocked()
	cb := m.onStatusChange
	m.mu.Unlock()
	if cb != nil {
		cb(status)
	}
}

func (m *RelayManager) stopLoop() {
	m.runMu.Lock()
	cancel := m.runCancel
	done := m.runDone
	m.runCancel = nil
	m.runDone = nil
	m.runMu.Unlock()

	if cancel != nil {
		cancel()
	}
	if done != nil {
		<-done
	}
}

// Status returns a snapshot of the live RelayStatus.
func (m *RelayManager) Status() domain.RelayStatus {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.snapshotLocked()
}

// BackoffHistory returns the sequence of backoff durations waited so far (useful for tests/diagnostics).
func (m *RelayManager) BackoffHistory() []time.Duration {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]time.Duration, len(m.backoffHistory))
	copy(out, m.backoffHistory)
	return out
}

// StateHistory returns the sequence of state transitions observed since ApplyConfig.
func (m *RelayManager) StateHistory() []string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]string, len(m.stateHistory))
	copy(out, m.stateHistory)
	return out
}

func (m *RelayManager) snapshotLocked() domain.RelayStatus {
	linked := strings.TrimSpace(m.cfg.RelayURL) != ""
	var relayURL *string
	if linked {
		v := m.cfg.RelayURL
		relayURL = &v
	}
	return domain.RelayStatus{
		Linked:            linked,
		Connected:         m.state == StateConnected,
		Status:            m.state,
		RelayURL:          relayURL,
		PublicURL:         copyStrPtr(m.publicURL),
		LastHeartbeatAt:   copyStrPtr(m.lastHeartbeatAt),
		LastError:         copyStrPtr(m.lastError),
		ActiveClientCount: m.activeClients,
	}
}

func (m *RelayManager) setState(state string, lastErr *string, publicURL *string, activeClients *int) {
	m.mu.Lock()
	m.state = state
	m.stateHistory = append(m.stateHistory, state)
	if lastErr != nil {
		v := *lastErr
		if v == "" {
			m.lastError = nil
		} else {
			m.lastError = &v
		}
	}
	if publicURL != nil {
		v := *publicURL
		if v == "" {
			m.publicURL = nil
		} else {
			m.publicURL = &v
		}
	}
	if activeClients != nil {
		m.activeClients = *activeClients
	}
	status := m.snapshotLocked()
	cb := m.onStatusChange
	m.mu.Unlock()
	if cb != nil {
		cb(status)
	}
}

func (m *RelayManager) runLoop(ctx context.Context, cfg domain.RelayConfig, done chan struct{}) {
	defer close(done)

	attempt := 0
	for {
		if ctx.Err() != nil {
			return
		}

		m.setState(StateConnecting, nil, nil, nil)

		m.mu.RLock()
		transport := m.transport
		m.mu.RUnlock()
		if transport == nil {
			errMsg := "no relay transport configured"
			m.setState(StateError, &errMsg, nil, nil)
			return
		}

		conn, err := transport.Dial(ctx, cfg)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			errMsg := err.Error()
			m.setState(StateError, &errMsg, nil, nil)
			delay := m.nextBackoff(attempt)
			attempt++
			m.recordBackoff(delay)
			m.setState(StateBackoff, nil, nil, nil)
			if !sleepCtx(ctx, delay) {
				return
			}
			continue
		}

		connected, sessionErr := m.serveConnection(ctx, conn, cfg)
		_ = conn.Close()
		if ctx.Err() != nil {
			return
		}
		if connected {
			// Reset backoff after a healthy connected session drops.
			attempt = 0
		}
		if sessionErr != nil {
			errMsg := sessionErr.Error()
			m.setState(StateError, &errMsg, nil, nil)
		}
		delay := m.nextBackoff(attempt)
		attempt++
		m.recordBackoff(delay)
		m.setState(StateBackoff, nil, nil, nil)
		if !sleepCtx(ctx, delay) {
			return
		}
	}
}

func (m *RelayManager) nextBackoff(attempt int) time.Duration {
	delay := m.initialBackoff
	for i := 0; i < attempt; i++ {
		if delay >= m.maxBackoff/2 {
			return m.maxBackoff
		}
		delay *= 2
	}
	if delay > m.maxBackoff {
		return m.maxBackoff
	}
	return delay
}

func (m *RelayManager) recordBackoff(d time.Duration) {
	m.mu.Lock()
	m.backoffHistory = append(m.backoffHistory, d)
	m.mu.Unlock()
}

func (m *RelayManager) serveConnection(ctx context.Context, conn TunnelConnection, cfg domain.RelayConfig) (bool, error) {
	envID := cfg.EnvironmentID
	if envID == "" {
		envID = "env-local"
	}
	hello, err := NewFrame(FrameAuthHello, "auth-hello", "", AuthHelloPayload{
		ProtocolVersion: ProtocolVersion,
		EnvironmentID:   envID,
		Issuer:          cfg.Issuer,
		CredentialRef:   cfg.CredentialRef,
		Proof:           strings.TrimSpace(os.Getenv("BOTVIS_RELAY_SHARED_SECRET")),
		Capabilities:    []string{"http", "sse", "ws", "http_stream"},
	})
	if err != nil {
		return false, err
	}
	if err := conn.Send(ctx, hello); err != nil {
		return false, err
	}

	ackFrame, err := conn.Receive(ctx)
	if err != nil {
		return false, err
	}
	if ackFrame.Type != FrameAuthAck {
		return false, fmt.Errorf("expected auth_ack, got %s", ackFrame.Type)
	}
	ack, err := DecodePayload[AuthAckPayload](ackFrame)
	if err != nil {
		return false, err
	}
	if !ack.Accepted {
		reason := ack.Error
		if reason == "" {
			reason = "relay authentication rejected"
		}
		return false, fmt.Errorf("%s", reason)
	}

	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	m.mu.Lock()
	m.lastHeartbeatAt = &nowStr
	m.mu.Unlock()

	emptyErr := ""
	pub := ack.PublicURL
	clients := ack.ActiveClientCount
	m.setState(StateConnected, &emptyErr, &pub, &clients)

	connCtx, connCancel := context.WithCancel(ctx)
	var wg sync.WaitGroup
	defer wg.Wait()
	defer connCancel()

	var sendMu sync.Mutex
	safeSend := func(f RelayFrame) error {
		sendMu.Lock()
		defer sendMu.Unlock()
		return conn.Send(connCtx, f)
	}

	var streamsMu sync.Mutex
	activeStreams := make(map[string]context.CancelFunc)
	activeStreamIn := make(map[string]chan StreamChunkPayload)
	defer func() {
		streamsMu.Lock()
		for id, cancel := range activeStreams {
			cancel()
			delete(activeStreams, id)
		}
		for id := range activeStreamIn {
			delete(activeStreamIn, id)
		}
		streamsMu.Unlock()
	}()

	// Heartbeat loop.
	wg.Add(1)
	go func() {
		defer wg.Done()
		ticker := time.NewTicker(m.heartbeatInterval)
		defer ticker.Stop()
		var seq int64
		for {
			select {
			case <-connCtx.Done():
				return
			case <-ticker.C:
				seq++
				hb, err := NewFrame(FrameHeartbeat, "", "", HeartbeatPayload{Sequence: seq})
				if err != nil {
					continue
				}
				if err := safeSend(hb); err != nil {
					connCancel()
					return
				}
			}
		}
	}()

	// Receive loop.
	for {
		frame, err := conn.Receive(connCtx)
		if err != nil {
			return true, err
		}
		switch frame.Type {
		case FrameHeartbeat:
			hb, err := DecodePayload[HeartbeatPayload](frame)
			if err == nil {
				ts := time.Now().UTC().Format(time.RFC3339Nano)
				m.mu.Lock()
				m.lastHeartbeatAt = &ts
				m.activeClients = hb.ActiveClientCount
				m.mu.Unlock()
				if !hb.Ack {
					hb.Ack = true
					if resp, err := NewFrame(FrameHeartbeat, frame.RequestID, "", hb); err == nil {
						_ = safeSend(resp)
					}
				}
			}
		case FrameHTTPRequest:
			reqPayload, err := DecodePayload[HTTPRequestPayload](frame)
			if err != nil {
				continue
			}
			reqID := frame.RequestID
			wg.Add(1)
			go func() {
				defer wg.Done()
				m.handleHTTPRequest(connCtx, safeSend, reqID, reqPayload)
			}()
		case FrameStreamOpen:
			openPayload, err := DecodePayload[StreamOpenPayload](frame)
			if err != nil {
				continue
			}
			streamID := frame.StreamID
			if streamID == "" {
				continue
			}
			sCtx, sCancel := context.WithCancel(connCtx)
			var inCh chan StreamChunkPayload
			isWS := strings.EqualFold(openPayload.Kind, "ws")
			isHTTPStream := strings.EqualFold(openPayload.Kind, "http_stream")
			if isWS {
				inCh = make(chan StreamChunkPayload, 128)
			} else if isHTTPStream {
				inCh = make(chan StreamChunkPayload, 32)
			}
			streamsMu.Lock()
			if prev, exists := activeStreams[streamID]; exists {
				prev()
			}
			activeStreams[streamID] = sCancel
			if inCh != nil {
				activeStreamIn[streamID] = inCh
			}
			streamsMu.Unlock()

			wg.Add(1)
			go func() {
				defer wg.Done()
				defer func() {
					sCancel()
					streamsMu.Lock()
					delete(activeStreams, streamID)
					delete(activeStreamIn, streamID)
					streamsMu.Unlock()
				}()
				switch {
				case isWS:
					m.handleWebSocketStream(sCtx, safeSend, streamID, openPayload, inCh)
				case isHTTPStream:
					m.handleHTTPStream(sCtx, safeSend, streamID, openPayload, inCh)
				default:
					m.handleStreamOpen(sCtx, safeSend, streamID, openPayload)
				}
			}()
		case FrameStreamChunk:
			chunkPayload, err := DecodePayload[StreamChunkPayload](frame)
			if err != nil {
				continue
			}
			streamsMu.Lock()
			ch := activeStreamIn[frame.StreamID]
			streamsMu.Unlock()
			if ch != nil {
				select {
				case ch <- chunkPayload:
				case <-connCtx.Done():
					return true, connCtx.Err()
				}
			}
		case FrameStreamClose:
			streamsMu.Lock()
			cancel, ok := activeStreams[frame.StreamID]
			if ok {
				delete(activeStreams, frame.StreamID)
			}
			delete(activeStreamIn, frame.StreamID)
			streamsMu.Unlock()
			if ok && cancel != nil {
				cancel()
			}
		}
	}
}

func (m *RelayManager) handleHTTPRequest(
	ctx context.Context,
	send func(RelayFrame) error,
	requestID string,
	payload HTTPRequestPayload,
) {
	m.mu.RLock()
	handler := m.handler
	m.mu.RUnlock()

	if handler == nil {
		resp, _ := NewFrame(FrameHTTPResponse, requestID, "", HTTPResponsePayload{
			Status:  http.StatusServiceUnavailable,
			Headers: map[string][]string{"Content-Type": {"application/json"}},
			Body:    []byte(`{"error":"gateway handler unavailable","code":"SERVICE_UNAVAILABLE"}`),
		})
		_ = send(resp)
		return
	}

	req := buildInboundHTTPRequest(ctx, payload.Method, payload.Path, payload.Query, payload.Headers, payload.Body)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	res := rec.Result()
	defer res.Body.Close()

	respFrame, err := NewFrame(FrameHTTPResponse, requestID, "", HTTPResponsePayload{
		Status:  res.StatusCode,
		Headers: res.Header.Clone(),
		Body:    rec.Body.Bytes(),
	})
	if err == nil {
		_ = send(respFrame)
	}
}

func (m *RelayManager) handleStreamOpen(
	ctx context.Context,
	send func(RelayFrame) error,
	streamID string,
	payload StreamOpenPayload,
) {
	m.mu.RLock()
	handler := m.handler
	m.mu.RUnlock()

	if handler == nil {
		cf, _ := NewFrame(FrameStreamClose, "", streamID, StreamClosePayload{
			Code:  http.StatusServiceUnavailable,
			Error: "gateway handler unavailable",
		})
		_ = send(cf)
		return
	}

	method := payload.Method
	if method == "" {
		method = http.MethodGet
	}
	hdrs := make(map[string][]string, len(payload.Headers)+1)
	for k, v := range payload.Headers {
		hdrs[k] = append([]string(nil), v...)
	}
	if payload.LastEventID != "" {
		hdrs["Last-Event-ID"] = []string{payload.LastEventID}
	}

	req := buildInboundHTTPRequest(ctx, method, payload.Path, payload.Query, hdrs, nil)
	sw := &tunnelStreamWriter{
		streamID: streamID,
		kind:     "sse",
		header:   make(http.Header),
		send:     send,
	}
	handler.ServeHTTP(sw, req)
	sw.ensureOpenSent(http.StatusOK)

	cf, err := NewFrame(FrameStreamClose, "", streamID, StreamClosePayload{
		Code:   200,
		Reason: "stream ended",
	})
	if err == nil {
		_ = send(cf)
	}
}

func (m *RelayManager) handleHTTPStream(
	ctx context.Context,
	send func(RelayFrame) error,
	streamID string,
	payload StreamOpenPayload,
	inCh <-chan StreamChunkPayload,
) {
	m.mu.RLock()
	handler := m.handler
	m.mu.RUnlock()

	if handler == nil {
		cf, _ := NewFrame(FrameStreamClose, "", streamID, StreamClosePayload{
			Code:  http.StatusServiceUnavailable,
			Error: "gateway handler unavailable",
		})
		_ = send(cf)
		return
	}

	pr, pw := io.Pipe()
	pumpCtx, pumpCancel := context.WithCancel(ctx)
	pumpDone := make(chan struct{})
	go func() {
		defer close(pumpDone)
		for {
			select {
			case <-pumpCtx.Done():
				_ = pw.CloseWithError(pumpCtx.Err())
				return
			case chunk, ok := <-inCh:
				if !ok {
					_ = pw.Close()
					return
				}
				if len(chunk.Data) > 0 {
					if _, err := pw.Write(chunk.Data); err != nil {
						return
					}
				}
				if chunk.EOF {
					_ = pw.Close()
					return
				}
			}
		}
	}()

	req := buildInboundHTTPRequestReader(ctx, payload.Method, payload.Path, payload.Query, payload.Headers, pr)
	sw := &tunnelStreamWriter{
		streamID: streamID,
		kind:     "http_stream",
		header:   make(http.Header),
		send:     send,
	}
	handler.ServeHTTP(sw, req)
	pumpCancel()
	_ = pr.Close()
	<-pumpDone
	sw.ensureOpenSent(http.StatusOK)

	cf, err := NewFrame(FrameStreamClose, "", streamID, StreamClosePayload{
		Code:   200,
		Reason: "stream ended",
	})
	if err == nil {
		_ = send(cf)
	}
}

func (m *RelayManager) handleWebSocketStream(
	ctx context.Context,
	send func(RelayFrame) error,
	streamID string,
	payload StreamOpenPayload,
	inCh <-chan StreamChunkPayload,
) {
	m.mu.RLock()
	targetFn := m.localTargetURLFunc
	m.mu.RUnlock()

	baseURL := ""
	if targetFn != nil {
		baseURL = strings.TrimSpace(targetFn())
	}
	if baseURL == "" {
		cf, _ := NewFrame(FrameStreamClose, "", streamID, StreamClosePayload{
			Code:  http.StatusServiceUnavailable,
			Error: "local websocket target unavailable",
		})
		_ = send(cf)
		return
	}

	wsEndpoint, err := buildLocalWSURL(baseURL, payload.Path, payload.Query)
	if err != nil {
		cf, _ := NewFrame(FrameStreamClose, "", streamID, StreamClosePayload{
			Code:  http.StatusBadGateway,
			Error: err.Error(),
		})
		_ = send(cf)
		return
	}

	headers := http.Header{}
	var subprotocols []string
	for k, vals := range payload.Headers {
		lower := strings.ToLower(k)
		if lower == "sec-websocket-protocol" {
			for _, v := range vals {
				for _, p := range strings.Split(v, ",") {
					if pt := strings.TrimSpace(p); pt != "" {
						subprotocols = append(subprotocols, pt)
					}
				}
			}
			continue
		}
		// Skip WebSocket handshake headers generated by websocket.Dial itself.
		if strings.HasPrefix(lower, "sec-websocket-") || lower == "host" || lower == "upgrade" || lower == "connection" {
			continue
		}
		for _, v := range vals {
			headers.Add(k, v)
		}
	}
	// Preserve security invariant: never let local gateway treat relayed WS as loopback.
	headers.Set("X-Botvis-Relay-Forwarded", "1")

	dialCtx, dialCancel := context.WithTimeout(ctx, 10*time.Second)
	localConn, _, err := websocket.Dial(dialCtx, wsEndpoint, &websocket.DialOptions{
		HTTPHeader:   headers,
		Subprotocols: subprotocols,
	})
	dialCancel()
	if err != nil {
		cf, _ := NewFrame(FrameStreamClose, "", streamID, StreamClosePayload{
			Code:  http.StatusBadGateway,
			Error: fmt.Sprintf("dial local ws failed: %v", err),
		})
		_ = send(cf)
		return
	}
	localConn.SetReadLimit(wsTunnelReadLimitBytes)
	defer func() { _ = localConn.Close(websocket.StatusNormalClosure, "") }()

	respOpen, err := NewFrame(FrameStreamOpen, "", streamID, StreamOpenPayload{
		Kind:      "ws",
		Status:    http.StatusSwitchingProtocols,
		Direction: "response",
	})
	if err != nil || send(respOpen) != nil {
		return
	}

	wsCtx, wsCancel := context.WithCancel(ctx)
	defer wsCancel()

	var wg sync.WaitGroup

	// Pump tunnel -> local WebSocket.
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer wsCancel()
		for {
			select {
			case <-wsCtx.Done():
				return
			case chunk, ok := <-inCh:
				if !ok {
					return
				}
				msgType := websocket.MessageText
				if chunk.Binary {
					msgType = websocket.MessageBinary
				}
				if err := localConn.Write(wsCtx, msgType, chunk.Data); err != nil {
					return
				}
			}
		}
	}()

	// Pump local WebSocket -> tunnel.
	var seq int64
	for {
		msgType, data, err := localConn.Read(wsCtx)
		if err != nil {
			wsCancel()
			break
		}
		seq++
		cf, err := NewFrame(FrameStreamChunk, "", streamID, StreamChunkPayload{
			Sequence: seq,
			Data:     data,
			Binary:   msgType == websocket.MessageBinary,
		})
		if err != nil {
			continue
		}
		if err := send(cf); err != nil {
			wsCancel()
			break
		}
	}

	wg.Wait()
	closeFrame, err := NewFrame(FrameStreamClose, "", streamID, StreamClosePayload{
		Code:   1000,
		Reason: "ws stream closed",
	})
	if err == nil {
		_ = send(closeFrame)
	}
}

func buildLocalWSURL(baseURL, path, rawQuery string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("invalid local target URL %q", baseURL)
	}
	switch strings.ToLower(u.Scheme) {
	case "https", "wss":
		u.Scheme = "wss"
	default:
		u.Scheme = "ws"
	}
	if path == "" {
		path = "/"
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	u.Path = path
	u.RawQuery = rawQuery
	u.Fragment = ""
	return u.String(), nil
}

func buildInboundHTTPRequest(
	ctx context.Context,
	method string,
	path string,
	rawQuery string,
	headers map[string][]string,
	body []byte,
) *http.Request {
	var reader io.Reader
	if len(body) > 0 {
		reader = bytes.NewReader(body)
	}
	req := buildInboundHTTPRequestReader(ctx, method, path, rawQuery, headers, reader)
	req.ContentLength = int64(len(body))
	return req
}

func buildInboundHTTPRequestReader(
	ctx context.Context,
	method string,
	path string,
	rawQuery string,
	headers map[string][]string,
	body io.Reader,
) *http.Request {
	if method == "" {
		method = http.MethodGet
	}
	if path == "" {
		path = "/"
	}
	u := &url.URL{Path: path, RawQuery: rawQuery}
	req, _ := http.NewRequestWithContext(ctx, method, u.String(), body)
	for k, vals := range headers {
		for _, v := range vals {
			req.Header.Add(k, v)
		}
	}
	if clHeader := strings.TrimSpace(req.Header.Get("Content-Length")); clHeader != "" {
		if cl, err := strconv.ParseInt(clHeader, 10, 64); err == nil && cl >= 0 {
			req.ContentLength = cl
		}
	}
	// Mark request as relay-forwarded so Auth middleware never treats it as local loopback.
	req.Header.Set("X-Botvis-Relay-Forwarded", "1")
	req.RemoteAddr = "relay-tunnel:0"
	return req
}

type tunnelStreamWriter struct {
	streamID string
	kind     string
	header   http.Header
	send     func(RelayFrame) error

	mu         sync.Mutex
	openSent   bool
	statusCode int
	seq        atomic.Int64
}

func (w *tunnelStreamWriter) Header() http.Header {
	return w.header
}

func (w *tunnelStreamWriter) WriteHeader(statusCode int) {
	w.ensureOpenSent(statusCode)
}

func (w *tunnelStreamWriter) ensureOpenSent(statusCode int) {
	w.mu.Lock()
	if w.openSent {
		w.mu.Unlock()
		return
	}
	if statusCode == 0 {
		statusCode = http.StatusOK
	}
	w.statusCode = statusCode
	w.openSent = true
	hdrCopy := w.header.Clone()
	w.mu.Unlock()

	kind := w.kind
	if kind == "" {
		kind = "sse"
	}
	f, err := NewFrame(FrameStreamOpen, "", w.streamID, StreamOpenPayload{
		Kind:      kind,
		Status:    statusCode,
		Headers:   hdrCopy,
		Direction: "response",
	})
	if err == nil {
		_ = w.send(f)
	}
}

func (w *tunnelStreamWriter) Write(p []byte) (int, error) {
	w.ensureOpenSent(http.StatusOK)
	if len(p) == 0 {
		return 0, nil
	}
	written := 0
	for len(p) > 0 {
		n := len(p)
		if n > streamWriteChunkBytes {
			n = streamWriteChunkBytes
		}
		chunk := append([]byte(nil), p[:n]...)
		seq := w.seq.Add(1)
		f, err := NewFrame(FrameStreamChunk, "", w.streamID, StreamChunkPayload{
			Sequence: seq,
			Data:     chunk,
			Binary:   w.kind == "http_stream",
		})
		if err != nil {
			return written, err
		}
		if err := w.send(f); err != nil {
			return written, err
		}
		written += n
		p = p[n:]
	}
	return written, nil
}

func (w *tunnelStreamWriter) Flush() {
	w.ensureOpenSent(http.StatusOK)
}

func sleepCtx(ctx context.Context, d time.Duration) bool {
	if d <= 0 {
		return ctx.Err() == nil
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func copyStrPtr(p *string) *string {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}
