package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/auth"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/relay"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/upstream"
)

const (
	botvisBasePath        = "/api/extensions/botvis.core"
	defaultIdempotencyTTL = 24 * time.Hour
	defaultSSEPingPeriod  = 20 * time.Second
	maxRequestBodyBytes   = 64 << 20 // 64 MiB (supports backup restore payloads)
)

var secretRedactPatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b`),
	regexp.MustCompile(`\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b`),
	regexp.MustCompile(`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`),
	regexp.MustCompile(`\bAIza[0-9A-Za-z_-]{20,}\b`),
	regexp.MustCompile(`\bxox[baprs]-[A-Za-z0-9-]{10,}\b`),
	regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{12,}`),
	regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b`),
}

// Options configures the Botvis Go HTTP Gateway Server.
type Options struct {
	ControlPlane domain.ControlPlane
	Store        *store.Store
	Auth         *auth.Service
	Relay        *relay.Service
	Upstream     *upstream.Supervisor
	Cfg          config.Config
	PingInterval time.Duration
}

// Server serves all Botvis control-plane HTTP/SSE routes, auth/remote APIs, and upstream fallback proxying.
type Server struct {
	cp           domain.ControlPlane
	store        *store.Store
	auth         *auth.Service
	relay        *relay.Service
	upstream     *upstream.Supervisor
	cfg          config.Config
	pingInterval time.Duration
	startedAt    time.Time

	handler http.Handler

	// streamCtx ends long-lived SSE handlers. http.Server.Shutdown waits for every active
	// connection, so a quitting app would otherwise stall until its deadline on the event stream.
	streamCtx   context.Context
	stopStreams context.CancelFunc

	mu          sync.Mutex
	httpServer  *http.Server
	listener    net.Listener
	listenAddr  string
	hostUpdater HostUpdater
}

// NewServer constructs a configured Botvis Gateway Server.
func NewServer(opts Options) *Server {
	ping := opts.PingInterval
	if ping <= 0 {
		ping = defaultSSEPingPeriod
	}
	streamCtx, stopStreams := context.WithCancel(context.Background())
	s := &Server{
		cp:           opts.ControlPlane,
		store:        opts.Store,
		auth:         opts.Auth,
		relay:        opts.Relay,
		upstream:     opts.Upstream,
		cfg:          opts.Cfg,
		pingInterval: ping,
		startedAt:    time.Now().UTC(),
		streamCtx:    streamCtx,
		stopStreams:  stopStreams,
	}

	mux := http.NewServeMux()
	s.registerDiscoveryRoutes(mux)
	s.registerTaskRoutes(mux)
	s.registerExecutionRoutes(mux)
	s.registerGovernanceRoutes(mux)
	s.registerV02Routes(mux)
	s.registerRemoteRoutes(mux)
	s.registerHostUpdateRoutes(mux)
	mux.HandleFunc("/", s.handleFallback)

	var h http.Handler = mux
	if s.auth != nil {
		h = s.auth.Middleware(h)
	}
	h = gzipMiddleware(h)
	h = requestMetadataMiddleware(h)
	h = corsMiddleware(s.cfg, h)
	s.handler = h

	if s.auth != nil && s.upstream != nil {
		up := s.upstream
		s.auth.SetExternalTokenValidator(func(ctx context.Context, token string) (*auth.Principal, bool) {
			if !up.IsReady() {
				return nil, false
			}
			scopes, ok := up.ValidateAccessToken(ctx, token)
			if !ok {
				return nil, false
			}
			mapped := mapUpstreamScopes(scopes)
			if len(mapped) == 0 {
				return nil, false
			}
			return &auth.Principal{
				Subject:        "upstream-session",
				Method:         "upstream-bearer-token",
				Scopes:         mapped,
				UpstreamScopes: scopes,
				DeviceType:     "desktop",
			}, true
		})
		s.auth.SetExternalRequestValidator(func(ctx context.Context, r *http.Request) (*auth.Principal, bool) {
			if !up.IsReady() {
				return nil, false
			}
			scopes, ok := up.ValidateCookieHeader(ctx, r.Header.Get("Cookie"))
			if !ok {
				return nil, false
			}
			mapped := mapUpstreamScopes(scopes)
			if len(mapped) == 0 {
				return nil, false
			}
			return &auth.Principal{
				Subject:        "upstream-cookie-session",
				Method:         "upstream-session-cookie",
				Scopes:         mapped,
				UpstreamScopes: scopes,
				DeviceType:     "browser",
			}, true
		})
	}

	if s.relay != nil {
		s.relay.SetHandler(s.handler)
	}

	return s
}

func mapUpstreamScopes(upstreamScopes []string) []string {
	has := make(map[string]bool, len(upstreamScopes))
	for _, s := range upstreamScopes {
		has[s] = true
	}
	if has["access:write"] || has["relay:configure"] {
		return []string{auth.ScopeDesktopAdmin}
	}
	if has["orchestration:operate"] || has["environment:maintain"] {
		return []string{auth.ScopeMobileControl}
	}
	if has["orchestration:read"] {
		return []string{auth.ScopeMobileReadonly}
	}
	return nil
}

// Handler returns the composed root http.Handler (with CORS, Request-ID, Auth, and Routing).
func (s *Server) Handler() http.Handler {
	return s.handler
}

// SetHostUpdater attaches the desktop shell updater controller for remote host update APIs.
func (s *Server) SetHostUpdater(u HostUpdater) {
	s.mu.Lock()
	s.hostUpdater = u
	s.mu.Unlock()
}

// Start binds the configured TCP address and begins serving HTTP/SSE/WebSocket traffic asynchronously.
func (s *Server) Start(ctx context.Context) error {
	host := strings.TrimSpace(s.cfg.Host)
	if host == "" {
		host = config.DefaultHost
	}
	addr := net.JoinHostPort(host, fmt.Sprintf("%d", s.cfg.Port))
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return fmt.Errorf("listen %s: %w", addr, err)
	}

	srv := &http.Server{
		Handler:           s.handler,
		ReadHeaderTimeout: 10 * time.Second,
		// Zero WriteTimeout so long-lived SSE streams and WebSockets never time out.
		WriteTimeout: 0,
		IdleTimeout:  120 * time.Second,
		BaseContext: func(net.Listener) context.Context {
			if ctx != nil {
				return ctx
			}
			return context.Background()
		},
	}

	s.mu.Lock()
	s.listener = ln
	s.listenAddr = ln.Addr().String()
	s.httpServer = srv
	s.mu.Unlock()

	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			_ = err
		}
	}()

	return nil
}

// ListenAddr returns the bound host:port after Start (or empty if not started).
func (s *Server) ListenAddr() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.listenAddr
}

// BaseURL returns the http://host:port URL of the running listener.
func (s *Server) BaseURL() string {
	addr := s.ListenAddr()
	if addr == "" {
		return ""
	}
	return "http://" + addr
}

// Shutdown gracefully stops the HTTP listener within ctx's deadline.
func (s *Server) Shutdown(ctx context.Context) error {
	// End SSE streams first: Shutdown waits for active connections, and they never end on their own.
	s.stopStreams()

	s.mu.Lock()
	srv := s.httpServer
	s.httpServer = nil
	s.listener = nil
	s.mu.Unlock()

	if srv == nil {
		return nil
	}
	if ctx == nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
	}
	return srv.Shutdown(ctx)
}

// Close immediately closes the server listener.
func (s *Server) Close() error {
	s.mu.Lock()
	srv := s.httpServer
	s.httpServer = nil
	s.listener = nil
	s.mu.Unlock()
	if srv == nil {
		return nil
	}
	return srv.Close()
}

func requestMetadataMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if reqID := strings.TrimSpace(r.Header.Get("X-Request-Id")); reqID != "" {
			w.Header().Set("X-Request-Id", reqID)
		}
		next.ServeHTTP(w, r)
	})
}

const defaultCORSAllowedHeaders = "Accept, Authorization, B3, Content-Range, Content-Type, DPoP, Idempotency-Key, Last-Event-ID, Traceparent, Tracestate, X-Botvis-Bootstrap-Token, X-Botvis-Local-Secret, X-Desktop-Bootstrap-Token, X-Request-Id, X-T3-Orchestration-Protocol, X-Upload-Offset"

func mergeCORSAllowedHeaders(requested string) string {
	if strings.TrimSpace(requested) == "" {
		return defaultCORSAllowedHeaders
	}
	seen := make(map[string]struct{}, 16)
	out := make([]string, 0, 16)
	addList := func(raw string) {
		for _, part := range strings.Split(raw, ",") {
			h := strings.TrimSpace(part)
			if h == "" {
				continue
			}
			key := strings.ToLower(h)
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			out = append(out, h)
		}
	}
	addList(defaultCORSAllowedHeaders)
	addList(requested)
	return strings.Join(out, ", ")
}

func corsMiddleware(cfg config.Config, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		if origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", mergeCORSAllowedHeaders(r.Header.Get("Access-Control-Request-Headers")))
			w.Header().Set("Access-Control-Expose-Headers", "X-Upload-Offset, X-Upload-Complete")
			w.Header().Set("Access-Control-Max-Age", "600")
		} else if cfg.DevURL != "" {
			w.Header().Set("Access-Control-Allow-Origin", cfg.DevURL)
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) requireControlPlane(w http.ResponseWriter) bool {
	if s.cp == nil {
		writeErrorJSON(w, http.StatusServiceUnavailable, "CONTROL_PLANE_UNAVAILABLE", "control plane is not initialized")
		return false
	}
	return true
}

// proxyToUpstreamWithAuth forwards the request to the upstream Node server when it is ready.
// If the caller authenticated via Go's local auth rather than an upstream Bearer token, it
// attaches a desktop Bearer token exchanged with upstream so upstream accepts the request.
func (s *Server) proxyToUpstreamWithAuth(w http.ResponseWriter, r *http.Request) bool {
	if s.upstream == nil || !s.upstream.IsReady() {
		return false
	}
	req := r
	if p, ok := auth.PrincipalFromContext(r.Context()); !ok || p.Method != "upstream-bearer-token" {
		if tok, err := s.upstream.ExchangeDesktopBearerToken(r.Context()); err == nil && tok != "" {
			cloned := r.Clone(r.Context())
			cloned.Header = r.Header.Clone()
			cloned.Header.Set("Authorization", "Bearer "+tok)
			req = cloned
		}
	}
	s.upstream.ReverseProxy().ServeHTTP(w, req)
	return true
}

func idempotencyKeyFromRequest(r *http.Request) string {
	if k := strings.TrimSpace(r.Header.Get("Idempotency-Key")); k != "" {
		return k
	}
	return strings.TrimSpace(r.Header.Get("X-Request-Id"))
}

type idempotentResult struct {
	Status       int
	Body         any
	ResourceType string
	ResourceID   string
}

func (s *Server) runWithIdempotency(
	w http.ResponseWriter,
	r *http.Request,
	operation string,
	fn func(context.Context) (idempotentResult, error),
) {
	idemKey := idempotencyKeyFromRequest(r)
	if idemKey == "" || s.store == nil || s.store.Idempotency() == nil {
		res, err := fn(r.Context())
		if err != nil {
			writeDomainError(w, err)
			return
		}
		status := res.Status
		if status == 0 {
			status = http.StatusOK
		}
		writeJSON(w, status, res.Body)
		return
	}

	scope := r.Method + ":" + r.URL.Path
	outcome, err := s.store.Idempotency().Do(
		r.Context(),
		scope,
		idemKey,
		operation,
		defaultIdempotencyTTL,
		func(ctx context.Context) (int, any, string, string, error) {
			res, err := fn(ctx)
			if err != nil {
				return 0, nil, "", "", err
			}
			status := res.Status
			if status == 0 {
				status = http.StatusOK
			}
			return status, res.Body, res.ResourceType, res.ResourceID, nil
		},
	)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if outcome.Replayed {
		w.Header().Set("X-Idempotent-Replayed", "true")
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(outcome.StatusCode)
	_, _ = w.Write(outcome.Response)
}

func decodeJSONObject(w http.ResponseWriter, r *http.Request, dst any) bool {
	if r.Body == nil {
		return true
	}
	limited := http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	raw, err := io.ReadAll(limited)
	if err != nil {
		writeDomainError(w, domain.NewValidationError("failed to read request body: %v", err))
		return false
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return true
	}
	if trimmed[0] != '{' {
		writeDomainError(w, domain.NewValidationError("request body must be a JSON object"))
		return false
	}
	if err := json.Unmarshal([]byte(trimmed), dst); err != nil {
		writeDomainError(w, domain.NewValidationError("invalid JSON body: %v", err))
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeDomainError(w http.ResponseWriter, err error) {
	status := domain.HTTPStatusOf(err)
	code := domain.ErrorCodeOf(err)
	msg := redactSecrets(err.Error())
	if msg == "" {
		msg = http.StatusText(status)
	}
	writeErrorJSON(w, status, code, msg)
}

func writeErrorJSON(w http.ResponseWriter, status int, code string, msg string) {
	writeJSON(w, status, map[string]string{
		"error": redactSecrets(msg),
		"code":  code,
	})
}

func redactSecrets(s string) string {
	out := s
	for _, re := range secretRedactPatterns {
		out = re.ReplaceAllString(out, "[REDACTED]")
	}
	return out
}

func nonNilSlice[T any](s []T) []T {
	if s == nil {
		return []T{}
	}
	return s
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}
