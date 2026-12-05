package relay

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
	"sync/atomic"

	"github.com/google/uuid"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

// ErrTunnelClosed is returned when sending or receiving on a closed tunnel connection.
var ErrTunnelClosed = errors.New("relay tunnel closed")

// TunnelConnection abstracts a bidirectional framed connection to the Relay server.
type TunnelConnection interface {
	Send(ctx context.Context, frame RelayFrame) error
	Receive(ctx context.Context) (RelayFrame, error)
	Close() error
}

// TunnelTransport dials an authenticated tunnel connection to a Relay server.
type TunnelTransport interface {
	Dial(ctx context.Context, cfg domain.RelayConfig) (TunnelConnection, error)
}

type chanPairConn struct {
	sendCh    chan RelayFrame
	recvCh    chan RelayFrame
	closeOnce sync.Once
	closedCh  chan struct{}
	onClose   func()
}

func (c *chanPairConn) Send(ctx context.Context, frame RelayFrame) error {
	select {
	case <-c.closedCh:
		return ErrTunnelClosed
	case <-ctx.Done():
		return ctx.Err()
	default:
	}
	select {
	case c.sendCh <- frame:
		return nil
	case <-c.closedCh:
		return ErrTunnelClosed
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *chanPairConn) Receive(ctx context.Context) (RelayFrame, error) {
	select {
	case <-c.closedCh:
		return RelayFrame{}, ErrTunnelClosed
	case <-ctx.Done():
		return RelayFrame{}, ctx.Err()
	case frame, ok := <-c.recvCh:
		if !ok {
			return RelayFrame{}, ErrTunnelClosed
		}
		return frame, nil
	}
}

func (c *chanPairConn) Close() error {
	didClose := false
	c.closeOnce.Do(func() {
		didClose = true
		close(c.closedCh)
	})
	if didClose && c.onClose != nil {
		c.onClose()
	}
	return nil
}

// LoopbackStream represents an open multiplexed stream on the simulated Relay peer side.
type LoopbackStream struct {
	StreamID string
	Status   int
	Headers  http.Header
	Chunks   <-chan StreamChunkPayload
	Closed   <-chan StreamClosePayload
	closeFn  func() error
}

// Close sends a stream_close frame to the desktop host and cleans up local tracking.
func (s *LoopbackStream) Close() error {
	if s.closeFn != nil {
		return s.closeFn()
	}
	return nil
}

// LoopbackTunnel is an in-process TunnelTransport + simulated Relay server peer for deterministic testing.
type LoopbackTunnel struct {
	mu             sync.Mutex
	dialFailures   int
	dialErr        error
	authRejectErr  string
	publicURL      string
	activeDesktop  *chanPairConn
	activePeer     *chanPairConn
	peerCancel     context.CancelFunc
	peerDone       chan struct{}
	pendingHTTP    map[string]chan HTTPResponsePayload
	streams        map[string]*loopbackPeerStream
	streamSeq      atomic.Int64
	activeClients  atomic.Int64
}

type loopbackPeerStream struct {
	openReady chan struct{}
	openOnce  sync.Once
	status    int
	headers   http.Header
	chunks    chan StreamChunkPayload
	closed    chan StreamClosePayload
	closeOnce sync.Once
}

// NewLoopbackTunnel creates an in-process loopback relay tunnel test harness.
func NewLoopbackTunnel(publicURL ...string) *LoopbackTunnel {
	pub := "https://relay.botvis.test/env-local"
	if len(publicURL) > 0 && publicURL[0] != "" {
		pub = publicURL[0]
	}
	return &LoopbackTunnel{
		publicURL:   pub,
		pendingHTTP: make(map[string]chan HTTPResponsePayload),
		streams:     make(map[string]*loopbackPeerStream),
	}
}

// SetDialFailures programs the next count Dial attempts to fail with err.
func (lt *LoopbackTunnel) SetDialFailures(count int, err error) {
	lt.mu.Lock()
	defer lt.mu.Unlock()
	lt.dialFailures = count
	if err == nil {
		err = errors.New("simulated dial failure")
	}
	lt.dialErr = err
}

// SetAuthRejection configures the peer to reject auth_hello with reason when non-empty.
func (lt *LoopbackTunnel) SetAuthRejection(reason string) {
	lt.mu.Lock()
	defer lt.mu.Unlock()
	lt.authRejectErr = reason
}

// DropActiveConnection forcibly closes the active tunnel pair to simulate a network drop.
func (lt *LoopbackTunnel) DropActiveConnection() {
	lt.mu.Lock()
	d := lt.activeDesktop
	p := lt.activePeer
	lt.mu.Unlock()
	if d != nil {
		_ = d.Close()
	}
	if p != nil {
		_ = p.Close()
	}
}

// Dial creates an in-memory bidirectional tunnel and launches the simulated relay peer loop.
func (lt *LoopbackTunnel) Dial(ctx context.Context, cfg domain.RelayConfig) (TunnelConnection, error) {
	lt.mu.Lock()
	if lt.dialFailures > 0 {
		lt.dialFailures--
		err := lt.dialErr
		lt.mu.Unlock()
		return nil, err
	}

	// Clean up previous peer loop if any.
	prevCancel := lt.peerCancel
	prevDone := lt.peerDone
	lt.mu.Unlock()
	if prevCancel != nil {
		prevCancel()
	}
	if prevDone != nil {
		<-prevDone
	}

	lt.mu.Lock()
	defer lt.mu.Unlock()

	if err := ctx.Err(); err != nil {
		return nil, err
	}

	d2p := make(chan RelayFrame, 64)
	p2d := make(chan RelayFrame, 64)

	desktopConn := &chanPairConn{
		sendCh:   d2p,
		recvCh:   p2d,
		closedCh: make(chan struct{}),
	}
	peerConn := &chanPairConn{
		sendCh:   p2d,
		recvCh:   d2p,
		closedCh: make(chan struct{}),
	}
	desktopConn.onClose = func() {
		_ = peerConn.Close()
	}
	peerConn.onClose = func() {
		_ = desktopConn.Close()
	}

	peerCtx, peerCancel := context.WithCancel(context.Background())
	peerDone := make(chan struct{})
	lt.activeDesktop = desktopConn
	lt.activePeer = peerConn
	lt.peerCancel = peerCancel
	lt.peerDone = peerDone

	go lt.runPeerLoop(peerCtx, peerConn, cfg, peerDone)
	return desktopConn, nil
}

func (lt *LoopbackTunnel) runPeerLoop(ctx context.Context, peer *chanPairConn, cfg domain.RelayConfig, done chan struct{}) {
	defer close(done)
	defer func() { _ = peer.Close() }()

	for {
		frame, err := peer.Receive(ctx)
		if err != nil {
			lt.failPending()
			return
		}
		switch frame.Type {
		case FrameAuthHello:
			lt.mu.Lock()
			reject := lt.authRejectErr
			pubURL := lt.publicURL
			lt.mu.Unlock()
			var ack AuthAckPayload
			if reject != "" {
				ack = AuthAckPayload{Accepted: false, Error: reject}
			} else {
				envID := cfg.EnvironmentID
				if envID == "" {
					envID = "env-local"
				}
				ack = AuthAckPayload{
					Accepted:            true,
					EnvironmentID:       envID,
					PublicURL:           pubURL,
					ActiveClientCount:   int(lt.activeClients.Load()),
					HeartbeatIntervalMs: 5000,
				}
			}
			resp, err := NewFrame(FrameAuthAck, frame.RequestID, "", ack)
			if err == nil {
				_ = peer.Send(ctx, resp)
			}
		case FrameHeartbeat:
			hb, _ := DecodePayload[HeartbeatPayload](frame)
			hb.Ack = true
			hb.ActiveClientCount = int(lt.activeClients.Load())
			resp, err := NewFrame(FrameHeartbeat, frame.RequestID, "", hb)
			if err == nil {
				_ = peer.Send(ctx, resp)
			}
		case FrameHTTPResponse:
			payload, err := DecodePayload[HTTPResponsePayload](frame)
			if err != nil {
				continue
			}
			lt.mu.Lock()
			ch := lt.pendingHTTP[frame.RequestID]
			delete(lt.pendingHTTP, frame.RequestID)
			lt.mu.Unlock()
			if ch != nil {
				ch <- payload
			}
		case FrameStreamOpen:
			payload, err := DecodePayload[StreamOpenPayload](frame)
			if err != nil {
				continue
			}
			lt.mu.Lock()
			st := lt.streams[frame.StreamID]
			lt.mu.Unlock()
			if st != nil {
				st.openOnce.Do(func() {
					st.status = payload.Status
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
			lt.mu.Lock()
			st := lt.streams[frame.StreamID]
			lt.mu.Unlock()
			if st != nil {
				select {
				case st.chunks <- payload:
				case <-ctx.Done():
				}
			}
		case FrameStreamClose:
			payload, _ := DecodePayload[StreamClosePayload](frame)
			lt.mu.Lock()
			st := lt.streams[frame.StreamID]
			delete(lt.streams, frame.StreamID)
			lt.mu.Unlock()
			if st != nil {
				st.openOnce.Do(func() {
					if st.status == 0 {
						st.status = http.StatusOK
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
		}
	}
}

func (lt *LoopbackTunnel) failPending() {
	lt.mu.Lock()
	defer lt.mu.Unlock()
	for id, ch := range lt.pendingHTTP {
		close(ch)
		delete(lt.pendingHTTP, id)
	}
	for id, st := range lt.streams {
		st.openOnce.Do(func() { close(st.openReady) })
		st.closeOnce.Do(func() { close(st.closed) })
		delete(lt.streams, id)
	}
}

// ForwardHTTP sends req over the loopback relay tunnel and returns the reconstructed *http.Response.
func (lt *LoopbackTunnel) ForwardHTTP(ctx context.Context, req *http.Request) (*http.Response, error) {
	lt.mu.Lock()
	peer := lt.activePeer
	lt.mu.Unlock()
	if peer == nil {
		return nil, ErrTunnelClosed
	}

	var bodyBytes []byte
	if req.Body != nil {
		var err error
		bodyBytes, err = io.ReadAll(req.Body)
		if err != nil {
			return nil, err
		}
	}

	reqID := "req_" + uuid.NewString()
	respCh := make(chan HTTPResponsePayload, 1)

	lt.mu.Lock()
	lt.pendingHTTP[reqID] = respCh
	lt.mu.Unlock()

	defer func() {
		lt.mu.Lock()
		delete(lt.pendingHTTP, reqID)
		lt.mu.Unlock()
	}()

	frame, err := NewFrame(FrameHTTPRequest, reqID, "", HTTPRequestPayload{
		Method:  req.Method,
		Path:    req.URL.Path,
		Query:   req.URL.RawQuery,
		Headers: req.Header.Clone(),
		Body:    bodyBytes,
	})
	if err != nil {
		return nil, err
	}
	if err := peer.Send(ctx, frame); err != nil {
		return nil, err
	}

	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case resp, ok := <-respCh:
		if !ok {
			return nil, ErrTunnelClosed
		}
		hdr := make(http.Header)
		for k, vals := range resp.Headers {
			for _, v := range vals {
				hdr.Add(k, v)
			}
		}
		return &http.Response{
			StatusCode:    resp.Status,
			Status:        fmt.Sprintf("%d %s", resp.Status, http.StatusText(resp.Status)),
			Header:        hdr,
			Body:          io.NopCloser(bytes.NewReader(resp.Body)),
			ContentLength: int64(len(resp.Body)),
			Request:       req,
		}, nil
	}
}

// OpenStream opens a multiplexed stream (e.g., SSE) across the loopback relay tunnel.
func (lt *LoopbackTunnel) OpenStream(ctx context.Context, method, path string, headers http.Header) (*LoopbackStream, error) {
	lt.mu.Lock()
	peer := lt.activePeer
	lt.mu.Unlock()
	if peer == nil {
		return nil, ErrTunnelClosed
	}

	streamID := fmt.Sprintf("str_%d", lt.streamSeq.Add(1))
	st := &loopbackPeerStream{
		openReady: make(chan struct{}),
		headers:   make(http.Header),
		chunks:    make(chan StreamChunkPayload, 64),
		closed:    make(chan StreamClosePayload, 1),
	}

	lt.mu.Lock()
	lt.streams[streamID] = st
	lt.mu.Unlock()
	lt.activeClients.Add(1)

	openFrame, err := NewFrame(FrameStreamOpen, "", streamID, StreamOpenPayload{
		Kind:        "sse",
		Method:      method,
		Path:        path,
		Headers:     headers.Clone(),
		LastEventID: headers.Get("Last-Event-ID"),
		Direction:   "request",
	})
	if err != nil {
		lt.activeClients.Add(-1)
		return nil, err
	}
	if err := peer.Send(ctx, openFrame); err != nil {
		lt.activeClients.Add(-1)
		return nil, err
	}

	select {
	case <-ctx.Done():
		lt.activeClients.Add(-1)
		return nil, ctx.Err()
	case <-st.openReady:
	}

	return &LoopbackStream{
		StreamID: streamID,
		Status:   st.status,
		Headers:  st.headers,
		Chunks:   st.chunks,
		Closed:   st.closed,
		closeFn: func() error {
			lt.activeClients.Add(-1)
			cf, err := NewFrame(FrameStreamClose, "", streamID, StreamClosePayload{Code: 1000, Reason: "client closed"})
			if err != nil {
				return err
			}
			return peer.Send(context.Background(), cf)
		},
	}, nil
}
