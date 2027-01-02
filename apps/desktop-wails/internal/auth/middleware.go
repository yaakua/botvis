package auth

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"strings"
)

const (
	// HeaderBootstrapToken carries a rotating desktop bootstrap token.
	HeaderBootstrapToken = "X-Botvis-Bootstrap-Token"
	// HeaderAltBootstrapToken is an alias header for desktop bootstrap tokens.
	HeaderAltBootstrapToken = "X-Desktop-Bootstrap-Token"
	// HeaderLocalSecret carries the desktop secret from a loopback Wails shell proxy.
	HeaderLocalSecret = "X-Botvis-Local-Secret"
	// HeaderRelayForwarded marks requests arriving through the remote relay tunnel.
	HeaderRelayForwarded = "X-Botvis-Relay-Forwarded"
	// SessionCookieName is the optional browser session cookie carrying a device token.
	SessionCookieName = "botvis_session"
)

// Principal describes the authenticated caller attached to a request context.
type Principal struct {
	SessionID          string   `json:"sessionId,omitempty"`
	Subject            string   `json:"subject"`
	Method             string   `json:"method"`
	Scopes             []string `json:"scopes"`
	UpstreamScopes     []string `json:"upstreamScopes,omitempty"`
	ClientLabel        *string  `json:"clientLabel,omitempty"`
	DeviceType         string   `json:"deviceType,omitempty"`
	ProofKeyThumbprint *string  `json:"proofKeyThumbprint,omitempty"`
}

// HasScope reports whether p holds the requested scope.
func (p *Principal) HasScope(scope string) bool {
	if p == nil {
		return false
	}
	for _, s := range p.Scopes {
		if s == scope {
			return true
		}
	}
	return false
}

// HasUpstreamScope reports whether p holds the requested upstream Node permission scope.
func (p *Principal) HasUpstreamScope(scope string) bool {
	if p == nil {
		return false
	}
	for _, s := range p.UpstreamScopes {
		if s == scope {
			return true
		}
	}
	return false
}

// CanMaintainHost reports whether p is authorized to check, download, or install host updates.
func (p *Principal) CanMaintainHost() bool {
	if p == nil || !p.CanControl() {
		return false
	}
	if len(p.UpstreamScopes) > 0 {
		return p.HasUpstreamScope("environment:maintain") ||
			p.HasUpstreamScope("access:write") ||
			p.HasUpstreamScope("relay:configure")
	}
	return true
}

// IsAdmin reports whether p holds desktop:admin.
func (p *Principal) IsAdmin() bool {
	return p.HasScope(ScopeDesktopAdmin)
}

// CanControl reports whether p holds desktop:admin or mobile:control.
func (p *Principal) CanControl() bool {
	return p.HasScope(ScopeDesktopAdmin) || p.HasScope(ScopeMobileControl)
}

// CanRead reports whether p holds any recognized Botvis scope.
func (p *Principal) CanRead() bool {
	return p.HasScope(ScopeDesktopAdmin) || p.HasScope(ScopeMobileControl) || p.HasScope(ScopeMobileReadonly)
}

type principalCtxKey struct{}

// ContextWithPrincipal stores principal on ctx.
func ContextWithPrincipal(ctx context.Context, p *Principal) context.Context {
	return context.WithValue(ctx, principalCtxKey{}, p)
}

// PrincipalFromContext retrieves the authenticated Principal from ctx, if present.
func PrincipalFromContext(ctx context.Context) (*Principal, bool) {
	p, ok := ctx.Value(principalCtxKey{}).(*Principal)
	return p, ok && p != nil
}

// Middleware enforces authentication and scope-based route authorization.
func (s *Service) Middleware(next http.Handler) http.Handler {
	launches := appLaunches{grants: make(map[string]appGrant)}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Del(mountHeader)
		local := isLoopbackRequest(r) && r.Header.Get(HeaderRelayForwarded) == ""
		if strings.HasPrefix(r.URL.Path, appMount) {
			if !local || !launches.resolve(r) {
				writeAuthJSONError(w, 401, "UNAUTHORIZED", "App session expired. Reopen the app.")
				return
			}
			next.ServeHTTP(w, r)
			return
		}
		if isPublicRoute(r.Method, r.URL.Path) || isUpstreamTicketRoute(r) || isUpstreamSignedRoute(r) || isProviderShareUpgrade(r) {
			next.ServeHTTP(w, r)
			return
		}

		principal, err := s.authenticateRequest(r)
		if err != nil {
			code := "UNAUTHORIZED"
			msg := "authentication required"
			if ae, ok := err.(*AuthenticationError); ok {
				code = ae.ErrorCode()
				msg = ae.Error()
			}
			writeAuthJSONError(w, http.StatusUnauthorized, code, msg)
			return
		}

		if allowed, reason := IsAuthorized(principal, r.Method, r.URL.Path); !allowed {
			writeAuthJSONError(w, http.StatusForbidden, "FORBIDDEN", reason)
			return
		}

		if slug, launch := strings.CutPrefix(r.URL.Path, appLaunchPath); launch {
			if !local || principal.Method != "desktop-bootstrap" || r.Method != "POST" || !appSlugPattern.MatchString(slug) || r.Header.Get(HeaderBootstrapToken) == "" {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			launches.issue(w, slug)
			return
		}
		if principal.SessionID != "" && principal.Method == "bearer-access-token" {
			_ = s.TouchDeviceSession(r.Context(), principal.SessionID)
		}

		ctx := ContextWithPrincipal(r.Context(), principal)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (s *Service) authenticateRequest(r *http.Request) (*Principal, error) {
	// 1. Authorization: Bearer <token>
	if bearer := extractBearerToken(r.Header.Get("Authorization")); bearer != "" {
		return s.authenticateToken(r.Context(), bearer)
	}

	// 2. Explicit desktop bootstrap token header.
	if boot := firstNonEmptyHeader(r, HeaderBootstrapToken, HeaderAltBootstrapToken); boot != "" {
		if s.ValidateBootstrapToken(boot) {
			return desktopAdminPrincipal("desktop-bootstrap"), nil
		}
		return nil, newAuthError("INVALID_BOOTSTRAP_TOKEN", "invalid desktop bootstrap token")
	}

	// 3. Loopback local desktop secret header (rejected if forwarded over relay or proxy).
	if localSecret := strings.TrimSpace(r.Header.Get(HeaderLocalSecret)); localSecret != "" {
		if isLoopbackRequest(r) && r.Header.Get(HeaderRelayForwarded) == "" && s.validateLocalSecret(localSecret) {
			return desktopAdminPrincipal("loopback-secret"), nil
		}
		return nil, newAuthError("INVALID_LOCAL_SECRET", "invalid or non-loopback local desktop secret")
	}

	// 4. Browser session cookie.
	if cookie, err := r.Cookie(SessionCookieName); err == nil && strings.TrimSpace(cookie.Value) != "" {
		return s.authenticateToken(r.Context(), cookie.Value)
	}
	if strings.TrimSpace(r.Header.Get("Cookie")) != "" {
		s.mu.RLock()
		reqValidator := s.externalRequestValidator
		s.mu.RUnlock()
		if reqValidator != nil {
			if p, ok := reqValidator(r.Context(), r); ok && p != nil {
				return p, nil
			}
		}
	}

	// 5. Query param token for EventSource/WebSocket/media clients that cannot set custom headers.
	if allowsQueryToken(r.Method, r.URL.Path) {
		if qTok := firstNonEmpty(r.URL.Query().Get("token"), r.URL.Query().Get("access_token")); qTok != "" {
			return s.authenticateToken(r.Context(), qTok)
		}
	}

	return nil, newAuthError("UNAUTHORIZED", "authentication required")
}

func (s *Service) authenticateToken(ctx context.Context, token string) (*Principal, error) {
	if s.ValidateBootstrapToken(token) {
		return desktopAdminPrincipal("desktop-bootstrap"), nil
	}
	sess, err := s.ValidateSessionToken(ctx, token)
	if err == nil {
		return &Principal{
			SessionID:          sess.SessionID,
			Subject:            sess.Subject,
			Method:             sess.Method,
			Scopes:             append([]string(nil), sess.Scopes...),
			ClientLabel:        sess.ClientLabel,
			DeviceType:         sess.DeviceType,
			ProofKeyThumbprint: sess.ProofKeyThumbprint,
		}, nil
	}

	s.mu.RLock()
	ext := s.externalValidator
	s.mu.RUnlock()
	if ext != nil {
		if p, ok := ext(ctx, token); ok && p != nil {
			return p, nil
		}
	}
	return nil, err
}

func desktopAdminPrincipal(method string) *Principal {
	return &Principal{
		Subject:    "desktop-admin",
		Method:     method,
		Scopes:     []string{ScopeDesktopAdmin},
		DeviceType: "desktop",
	}
}

// IsAuthorized evaluates Botvis scope policies for an authenticated principal, method, and path.
func IsAuthorized(p *Principal, method string, path string) (bool, string) {
	if p == nil || !p.CanRead() {
		return false, "insufficient scope"
	}
	if p.IsAdmin() {
		return true, ""
	}

	m := strings.ToUpper(strings.TrimSpace(method))
	isReadMethod := m == http.MethodGet || m == http.MethodHead || m == http.MethodOptions

	// Desktop-only administrative endpoints: pairing management, device revocation, relay config.
	if isDesktopAdminOnlyRoute(m, path) {
		return false, "insufficient scope: desktop:admin required"
	}

	// mobile:control can access all non-admin read and write routes.
	if p.CanControl() {
		return true, ""
	}

	// Developer Center routes require at least mobile:control (or desktop:admin).
	if isControlScopeRequiredRoute(m, path) {
		return false, "insufficient scope: mobile:control or desktop:admin required"
	}

	// mobile:readonly can only invoke read methods on non-admin endpoints.
	if p.HasScope(ScopeMobileReadonly) {
		if isReadMethod || isReadOnlyPostRoute(m, path) {
			return true, ""
		}
		return false, "insufficient scope: write operation forbidden for mobile:readonly"
	}

	return false, "insufficient scope"
}

func isPublicRoute(method string, path string) bool {
	m := strings.ToUpper(strings.TrimSpace(method))
	if m == http.MethodOptions {
		return true
	}
	if (m == http.MethodGet || m == http.MethodHead) &&
		(path == "/healthz" || strings.HasPrefix(path, "/.well-known/") || path == "/api/auth/session") {
		return true
	}
	if m == http.MethodPost && (path == "/api/botvis/v1/auth/pair/exchange" || path == "/api/auth/browser-session" || path == "/oauth/token") {
		return true
	}
	return false
}

// The provider channel authenticates inside the socket and never grants a desktop session.
func isProviderShareUpgrade(r *http.Request) bool {
	if r.Method != http.MethodGet || r.URL.Path != "/ws/provider-share" || !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		return false
	}
	for _, value := range r.Header.Values("Connection") {
		for _, token := range strings.Split(value, ",") {
			if strings.EqualFold(strings.TrimSpace(token), "upgrade") {
				return true
			}
		}
	}
	return false
}

// isUpstreamTicketRoute reports whether the request carries an upstream-issued one-time wsTicket
// targeting an upstream-owned WebSocket/media route that the upstream Node server authenticates itself.
func isUpstreamTicketRoute(r *http.Request) bool {
	if r == nil || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
		return false
	}
	if strings.TrimSpace(r.URL.Query().Get("wsTicket")) == "" {
		return false
	}
	p := r.URL.Path
	return p == "/ws" ||
		strings.HasPrefix(p, "/ws/") ||
		strings.HasPrefix(p, "/api/preview/") ||
		strings.HasPrefix(p, "/api/preview-stream/") ||
		strings.HasPrefix(p, "/attachments/") ||
		strings.HasPrefix(p, "/api/device/")
}

// isUpstreamSignedRoute reports whether the request targets an upstream-owned route
// whose URL path carries a self-authenticating HMAC-signed token verified by the upstream
// Node server (signed attachment uploads and signed asset reads).
func isUpstreamSignedRoute(r *http.Request) bool {
	if r == nil {
		return false
	}
	p := r.URL.Path
	if r.Method == http.MethodPost && strings.HasPrefix(p, "/api/attachments/upload/") {
		return strings.TrimSpace(strings.TrimPrefix(p, "/api/attachments/upload/")) != ""
	}
	if (r.Method == http.MethodGet || r.Method == http.MethodHead) && strings.HasPrefix(p, "/api/assets/") {
		return strings.TrimSpace(strings.TrimPrefix(p, "/api/assets/")) != ""
	}
	return false
}

func isDesktopAdminOnlyRoute(method string, path string) bool {
	switch {
	case path == "/api/botvis/v1/auth/pair/create":
		return true
	case path == "/api/botvis/v1/auth/devices" || strings.HasPrefix(path, "/api/botvis/v1/auth/devices/"):
		return true
	case path == "/api/botvis/v1/remote/relay":
		return true
	case strings.HasPrefix(path, "/api/extensions/botvis.core/backup/restore"):
		return true
	default:
		_ = method
		return false
	}
}

func isControlScopeRequiredRoute(method string, path string) bool {
	_ = method
	return strings.HasPrefix(path, "/api/extensions/botvis.core/bot-store/developer/")
}

func isReadOnlyPostRoute(method string, path string) bool {
	// Currently all Botvis read endpoints use GET/HEAD.
	_ = method
	_ = path
	return false
}

func allowsQueryToken(method string, path string) bool {
	if path == "/api/extensions/botvis.core/events/stream" || path == "/ws" || strings.HasPrefix(path, "/ws/") {
		return true
	}
	m := strings.ToUpper(strings.TrimSpace(method))
	if m != http.MethodGet && m != http.MethodHead {
		return false
	}
	if strings.HasPrefix(path, "/api/extensions/botvis.core/asset-hub/media/") {
		return true
	}
	if strings.HasPrefix(path, "/api/extensions/botvis.core/assets/") && strings.HasSuffix(path, "/content") {
		return true
	}
	if strings.HasPrefix(path, "/api/extensions/botvis.core/artifacts/") {
		return true
	}
	return false
}

func extractBearerToken(header string) string {
	header = strings.TrimSpace(header)
	if len(header) < 7 || !strings.EqualFold(header[:7], "Bearer ") {
		return ""
	}
	return strings.TrimSpace(header[7:])
}

func firstNonEmptyHeader(r *http.Request, names ...string) string {
	for _, n := range names {
		if v := strings.TrimSpace(r.Header.Get(n)); v != "" {
			return v
		}
	}
	return ""
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

func isLoopbackRequest(r *http.Request) bool {
	if r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("Forwarded") != "" {
		return false
	}
	host := strings.TrimSpace(r.RemoteAddr)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func writeAuthJSONError(w http.ResponseWriter, status int, code string, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"error": msg,
		"code":  code,
	})
}
