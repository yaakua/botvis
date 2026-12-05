package relay

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

// FrameType identifies the wire message type on the Botvis relay tunnel.
type FrameType string

const (
	FrameAuthHello    FrameType = "auth_hello"
	FrameAuthAck      FrameType = "auth_ack"
	FrameHTTPRequest  FrameType = "http_request"
	FrameHTTPResponse FrameType = "http_response"
	FrameStreamOpen   FrameType = "stream_open"
	FrameStreamChunk  FrameType = "stream_chunk"
	FrameStreamClose  FrameType = "stream_close"
	FrameHeartbeat    FrameType = "heartbeat"
)

// ProtocolVersion is the current relay wire protocol version.
const ProtocolVersion = 1

// RelayFrame is the transport-agnostic JSON envelope carried over any TunnelTransport.
type RelayFrame struct {
	Version   int             `json:"v"`
	Type      FrameType       `json:"type"`
	RequestID string          `json:"requestId,omitempty"`
	StreamID  string          `json:"streamId,omitempty"`
	Timestamp string          `json:"timestamp,omitempty"`
	Payload   json.RawMessage `json:"payload,omitempty"`
}

// AuthHelloPayload initiates relay authentication from the desktop host.
type AuthHelloPayload struct {
	ProtocolVersion int      `json:"protocolVersion"`
	EnvironmentID   string   `json:"environmentId"`
	Issuer          string   `json:"issuer,omitempty"`
	CredentialRef   string   `json:"credentialRef,omitempty"`
	Proof           string   `json:"proof,omitempty"`
	Capabilities    []string `json:"capabilities,omitempty"`
}

// AuthAckPayload acknowledges or rejects AuthHello from the relay server.
type AuthAckPayload struct {
	Accepted            bool   `json:"accepted"`
	EnvironmentID       string `json:"environmentId,omitempty"`
	PublicURL           string `json:"publicUrl,omitempty"`
	ActiveClientCount   int    `json:"activeClientCount"`
	HeartbeatIntervalMs int    `json:"heartbeatIntervalMs,omitempty"`
	Error               string `json:"error,omitempty"`
}

// HTTPRequestPayload carries a single non-streaming HTTP request from relay to desktop gateway.
type HTTPRequestPayload struct {
	Method   string              `json:"method"`
	Path     string              `json:"path"`
	Query    string              `json:"query,omitempty"`
	Headers  map[string][]string `json:"headers,omitempty"`
	Body     []byte              `json:"body,omitempty"`
	ClientIP string              `json:"clientIp,omitempty"`
}

// HTTPResponsePayload carries a single non-streaming HTTP response from desktop gateway to relay.
type HTTPResponsePayload struct {
	Status  int                 `json:"status"`
	Headers map[string][]string `json:"headers,omitempty"`
	Body    []byte              `json:"body,omitempty"`
}

// StreamOpenPayload opens a multiplexed long-lived stream (SSE or WebSocket) across the tunnel.
type StreamOpenPayload struct {
	Kind        string              `json:"kind"` // "sse" | "ws" | "http_stream"
	Method      string              `json:"method,omitempty"`
	Path        string              `json:"path,omitempty"`
	Query       string              `json:"query,omitempty"`
	Headers     map[string][]string `json:"headers,omitempty"`
	LastEventID string              `json:"lastEventId,omitempty"`
	Status      int                 `json:"status,omitempty"`
	Direction   string              `json:"direction,omitempty"` // "request" | "response"
}

// StreamChunkPayload carries an ordered chunk of bytes on an open multiplexed stream.
type StreamChunkPayload struct {
	Sequence int64  `json:"seq"`
	Data     []byte `json:"data"`
	Binary   bool   `json:"binary,omitempty"`
}

// StreamClosePayload closes an open multiplexed stream cleanly or with an error.
type StreamClosePayload struct {
	Code   int    `json:"code,omitempty"`
	Reason string `json:"reason,omitempty"`
	Error  string `json:"error,omitempty"`
}

// HeartbeatPayload keeps the tunnel alive and exchanges client count telemetry.
type HeartbeatPayload struct {
	Sequence          int64  `json:"seq"`
	ActiveClientCount int    `json:"activeClientCount"`
	Ack               bool   `json:"ack,omitempty"`
	Nonce             string `json:"nonce,omitempty"`
}

// NewFrame encodes payload into a RelayFrame envelope.
func NewFrame(frameType FrameType, requestID, streamID string, payload any) (RelayFrame, error) {
	var raw json.RawMessage
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			return RelayFrame{}, fmt.Errorf("marshal %s payload: %w", frameType, err)
		}
		raw = b
	}
	return RelayFrame{
		Version:   ProtocolVersion,
		Type:      frameType,
		RequestID: requestID,
		StreamID:  streamID,
		Timestamp: time.Now().UTC().Format(time.RFC3339Nano),
		Payload:   raw,
	}, nil
}

// DecodePayload unmarshals a RelayFrame's Payload into T.
func DecodePayload[T any](f RelayFrame) (T, error) {
	var out T
	if len(f.Payload) == 0 {
		return out, nil
	}
	if err := json.Unmarshal(f.Payload, &out); err != nil {
		return out, fmt.Errorf("decode %s payload: %w", f.Type, err)
	}
	return out, nil
}

var allowedCredentialRefPrefixes = []string{
	"keychain://",
	"keyring://",
	"env:",
	"oauth:",
	"1password://",
	"op://",
	"vault://",
	"secret://",
	"cred://",
	"ref:",
	"profile:",
}

var plaintextSecretPatterns = []struct {
	label   string
	pattern *regexp.Regexp
}{
	{"OpenAI/Anthropic/xAI API key", regexp.MustCompile(`(?i)\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b`)},
	{"GitHub personal access token", regexp.MustCompile(`\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b`)},
	{"AWS access key", regexp.MustCompile(`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`)},
	{"Google API key", regexp.MustCompile(`\bAIza[0-9A-Za-z_-]{20,}\b`)},
	{"Slack token", regexp.MustCompile(`\bxox[baprs]-[A-Za-z0-9-]{10,}\b`)},
	{"Bearer token", regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{12,}`)},
	{"JWT token", regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b`)},
	{"Private key block", regexp.MustCompile(`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----`)},
	{"Long raw hex secret", regexp.MustCompile(`(?i)^[a-f0-9]{40,}$`)},
}

// ValidateCredentialRef verifies that ref uses a supported reference scheme and contains no plaintext secret.
func ValidateCredentialRef(ref string) error {
	trimmed := strings.TrimSpace(ref)
	if trimmed == "" {
		return domain.NewValidationError("credentialRef is required")
	}
	if strings.ContainsAny(trimmed, " \t\n\r") {
		return domain.NewValidationError("credentialRef cannot contain whitespace")
	}
	for _, rule := range plaintextSecretPatterns {
		if rule.pattern.MatchString(trimmed) {
			return &domain.PlaintextSecretError{
				Message: fmt.Sprintf("plaintext secret rejected (%s); store a credentialRef such as keychain://botvis/relay/default instead", rule.label),
			}
		}
	}
	lower := strings.ToLower(trimmed)
	hasPrefix := false
	for _, p := range allowedCredentialRefPrefixes {
		if strings.HasPrefix(lower, p) {
			hasPrefix = true
			break
		}
	}
	if !hasPrefix {
		return domain.NewValidationError("credentialRef must use an allowed scheme (keychain://, env:, oauth:, 1password://, op://, vault://, secret://, cred://, ref:, profile:)")
	}
	colonIdx := strings.IndexByte(trimmed, ':')
	suffix := strings.TrimPrefix(trimmed[colonIdx+1:], "//")
	if len(strings.TrimSpace(suffix)) < 2 {
		return domain.NewValidationError("credentialRef identifier after scheme is too short")
	}
	return nil
}
