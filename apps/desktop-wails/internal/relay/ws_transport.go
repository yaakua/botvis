package relay

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

const (
	wsTunnelReadLimitBytes = 96 << 20 // 96 MiB safety ceiling (covers 50 MiB raw + base64 fallback)
	wsTunnelWriteTimeout   = 15 * time.Second
)

// WebSocketTransport implements TunnelTransport over a real WebSocket connection to botvis-relay.
type WebSocketTransport struct {
	SharedSecret string
	HTTPClient   *http.Client
}

// NewWebSocketTransport creates a WebSocketTransport using optional BOTVIS_RELAY_SHARED_SECRET.
func NewWebSocketTransport(sharedSecret ...string) *WebSocketTransport {
	secret := ""
	if len(sharedSecret) > 0 {
		secret = strings.TrimSpace(sharedSecret[0])
	}
	if secret == "" {
		secret = strings.TrimSpace(os.Getenv("BOTVIS_RELAY_SHARED_SECRET"))
	}
	return &WebSocketTransport{
		SharedSecret: secret,
	}
}

// Dial connects to the relay server's /v1/tunnel WebSocket endpoint.
func (t *WebSocketTransport) Dial(ctx context.Context, cfg domain.RelayConfig) (TunnelConnection, error) {
	wsEndpoint, err := buildTunnelWSURL(cfg.RelayURL, cfg.EnvironmentID)
	if err != nil {
		return nil, err
	}

	headers := http.Header{}
	secret := strings.TrimSpace(t.SharedSecret)
	if secret == "" {
		secret = strings.TrimSpace(os.Getenv("BOTVIS_RELAY_SHARED_SECRET"))
	}
	if secret != "" {
		headers.Set("X-Botvis-Relay-Secret", secret)
	}

	conn, _, err := websocket.Dial(ctx, wsEndpoint, &websocket.DialOptions{
		HTTPHeader:           headers,
		HTTPClient:           t.HTTPClient,
		CompressionMode:      websocket.CompressionContextTakeover,
		CompressionThreshold: 512,
	})
	if err != nil {
		return nil, fmt.Errorf("dial relay websocket %s: %w", wsEndpoint, err)
	}
	conn.SetReadLimit(wsTunnelReadLimitBytes)

	return &wsTunnelConn{conn: conn}, nil
}

type wsTunnelConn struct {
	conn      *websocket.Conn
	sendMu    sync.Mutex
	closeOnce sync.Once
}

func (c *wsTunnelConn) Send(ctx context.Context, frame RelayFrame) error {
	raw, err := json.Marshal(frame)
	if err != nil {
		return fmt.Errorf("marshal relay frame: %w", err)
	}
	writeCtx := ctx
	var cancel context.CancelFunc
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		writeCtx, cancel = context.WithTimeout(ctx, wsTunnelWriteTimeout)
		defer cancel()
	}
	c.sendMu.Lock()
	defer c.sendMu.Unlock()
	if err := c.conn.Write(writeCtx, websocket.MessageText, raw); err != nil {
		return fmt.Errorf("write relay frame: %w", err)
	}
	return nil
}

func (c *wsTunnelConn) Receive(ctx context.Context) (RelayFrame, error) {
	_, data, err := c.conn.Read(ctx)
	if err != nil {
		return RelayFrame{}, err
	}
	var f RelayFrame
	if err := json.Unmarshal(data, &f); err != nil {
		return RelayFrame{}, fmt.Errorf("unmarshal relay frame: %w", err)
	}
	return f, nil
}

func (c *wsTunnelConn) Close() error {
	var err error
	c.closeOnce.Do(func() {
		err = c.conn.Close(websocket.StatusNormalClosure, "client closed")
	})
	return err
}

func buildTunnelWSURL(rawRelayURL, machineID string) (string, error) {
	trimmed := strings.TrimSpace(rawRelayURL)
	if trimmed == "" {
		return "", fmt.Errorf("relayUrl is empty")
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return "", fmt.Errorf("invalid relayUrl %q", rawRelayURL)
	}
	switch strings.ToLower(u.Scheme) {
	case "https":
		u.Scheme = "wss"
	case "http":
		u.Scheme = "ws"
	case "wss", "ws":
	default:
		return "", fmt.Errorf("unsupported relayUrl scheme %q", u.Scheme)
	}

	cleanPath := strings.TrimRight(u.Path, "/")
	if !strings.HasSuffix(cleanPath, "/v1/tunnel") && !strings.HasSuffix(cleanPath, "/tunnel") {
		u.Path = cleanPath + "/v1/tunnel"
	}

	if id := strings.TrimSpace(machineID); id != "" {
		q := u.Query()
		if q.Get("machineId") == "" {
			q.Set("machineId", id)
		}
		u.RawQuery = q.Encode()
	}
	return u.String(), nil
}
