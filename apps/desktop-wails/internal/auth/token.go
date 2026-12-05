package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"math"
	"math/big"
	"strings"
	"time"
)

const (
	// DesktopBootstrapWindow matches DESKTOP_BOOTSTRAP_TOKEN_WINDOW_MS (12 hours) in packages/shared/src/desktopBootstrapToken.ts.
	DesktopBootstrapWindow = 12 * time.Hour
	desktopBootstrapWinMs  = int64(12 * 60 * 60 * 1000)

	// ScopeDesktopAdmin grants full local/remote administrative access.
	ScopeDesktopAdmin = "desktop:admin"
	// ScopeMobileControl grants read and task/run/approval mutation access from paired mobile clients.
	ScopeMobileControl = "mobile:control"
	// ScopeMobileReadonly grants read-only access to state and event streams.
	ScopeMobileReadonly = "mobile:readonly"

	// DefaultPairingTTL is the lifetime of a one-time pairing code.
	DefaultPairingTTL = 10 * time.Minute
	// DefaultSessionTTL is the lifetime of an issued device bearer session.
	DefaultSessionTTL = 30 * 24 * time.Hour

	pairingCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
)

// windowIndex computes Math.floor(nowMs / 12h) matching packages/shared/src/desktopBootstrapToken.ts.
func windowIndex(now time.Time) int64 {
	nowMs := now.UnixMilli()
	if nowMs >= 0 {
		return nowMs / desktopBootstrapWinMs
	}
	return int64(math.Floor(float64(nowMs) / float64(desktopBootstrapWinMs)))
}

// deriveDesktopBootstrapTokenForWindow derives HMAC-SHA256(secret, "t3-desktop-bootstrap:<window>") as lowercase hex.
func deriveDesktopBootstrapTokenForWindow(secret string, window int64) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(fmt.Sprintf("t3-desktop-bootstrap:%d", window)))
	return hex.EncodeToString(mac.Sum(nil))
}

// DeriveDesktopBootstrapToken derives the current rotating desktop bootstrap token for now.
func DeriveDesktopBootstrapToken(secret string, now time.Time) string {
	if secret == "" {
		return ""
	}
	return deriveDesktopBootstrapTokenForWindow(secret, windowIndex(now))
}

// ValidateDesktopBootstrapToken validates token against [window-1, window, window+1] in constant time.
func ValidateDesktopBootstrapToken(secret string, token string, now time.Time) bool {
	if secret == "" || token == "" {
		return false
	}
	presented := []byte(token)
	current := windowIndex(now)
	matched := 0
	for _, w := range []int64{current - 1, current, current + 1} {
		expected := []byte(deriveDesktopBootstrapTokenForWindow(secret, w))
		if subtle.ConstantTimeCompare(expected, presented) == 1 {
			matched = 1
		}
	}
	return matched == 1
}

// HashTokenSHA256 returns the lowercase hex SHA-256 digest of a raw secret token or pairing code.
func HashTokenSHA256(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// NormalizePairingCode removes hyphens/whitespace and uppercases human-entered pairing codes.
func NormalizePairingCode(code string) string {
	var b strings.Builder
	b.Grow(len(code))
	for _, r := range strings.TrimSpace(code) {
		if r == '-' || r == ' ' || r == '\t' || r == '\n' || r == '\r' {
			continue
		}
		if r >= 'a' && r <= 'z' {
			r -= 'a' - 'A'
		}
		b.WriteRune(r)
	}
	return b.String()
}

// GenerateSecret generates a cryptographically random URL-safe secret string.
func GenerateSecret(numBytes int) (string, error) {
	if numBytes <= 0 {
		numBytes = 32
	}
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("read random bytes: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// GeneratePairingCode generates a grouped 16-character one-time pairing code (XXXX-XXXX-XXXX-XXXX).
func GeneratePairingCode() (string, error) {
	const totalChars = 16
	maxIdx := big.NewInt(int64(len(pairingCodeAlphabet)))
	var b strings.Builder
	b.Grow(totalChars + 3)
	for i := 0; i < totalChars; i++ {
		if i > 0 && i%4 == 0 {
			b.WriteByte('-')
		}
		n, err := rand.Int(rand.Reader, maxIdx)
		if err != nil {
			return "", fmt.Errorf("generate pairing code char: %w", err)
		}
		b.WriteByte(pairingCodeAlphabet[n.Int64()])
	}
	return b.String(), nil
}

func maskPairingHint(code string) string {
	norm := NormalizePairingCode(code)
	if len(norm) <= 6 {
		return "****"
	}
	return norm[:4] + "..." + norm[len(norm)-4:]
}
