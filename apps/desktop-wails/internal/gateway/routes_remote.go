package gateway

import (
	"net/http"
	"runtime"
	"strings"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/upstream"
)

func (s *Server) registerRemoteRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/botvis/v1/auth/pair/create", s.handlePairCreate)
	mux.HandleFunc("POST /api/botvis/v1/auth/pair/exchange", s.handlePairExchange)
	mux.HandleFunc("GET /api/botvis/v1/auth/devices", s.handleListDevices)
	mux.HandleFunc("DELETE /api/botvis/v1/auth/devices/{id}", s.handleRevokeDevice)

	mux.HandleFunc("GET /api/botvis/v1/remote/relay", s.handleGetRelay)
	mux.HandleFunc("PUT /api/botvis/v1/remote/relay", s.handlePutRelay)
	mux.HandleFunc("GET /api/botvis/v1/remote/status", s.handleGetRelayStatus)

	mux.HandleFunc("GET /healthz", s.handleHealthz)
}

func (s *Server) handlePairCreate(w http.ResponseWriter, r *http.Request) {
	if s.auth == nil {
		writeErrorJSON(w, http.StatusServiceUnavailable, "AUTH_UNAVAILABLE", "auth service is not initialized")
		return
	}
	var body struct {
		Method           string   `json:"method"`
		Scopes           []string `json:"scopes"`
		Subject          string   `json:"subject"`
		Label            *string  `json:"label"`
		RequiresApproval bool     `json:"requiresApproval"`
	}
	if !decodeJSONObject(w, r, &body) {
		return
	}
	pair, err := s.auth.CreatePairingCode(
		r.Context(),
		body.Method,
		body.Scopes,
		body.Subject,
		body.Label,
		body.RequiresApproval,
	)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, pair)
}

func (s *Server) handlePairExchange(w http.ResponseWriter, r *http.Request) {
	if s.auth == nil {
		writeErrorJSON(w, http.StatusServiceUnavailable, "AUTH_UNAVAILABLE", "auth service is not initialized")
		return
	}
	var body struct {
		Code               string  `json:"code"`
		ProofKeyThumbprint *string `json:"proofKeyThumbprint"`
		ClientLabel        *string `json:"clientLabel"`
		DeviceType         string  `json:"deviceType"`
	}
	if !decodeJSONObject(w, r, &body) {
		return
	}
	if strings.TrimSpace(body.Code) == "" {
		writeDomainError(w, domain.NewValidationError("Field 'code' is required"))
		return
	}
	sess, token, err := s.auth.ConsumePairingCode(
		r.Context(),
		body.Code,
		body.ProofKeyThumbprint,
		body.ClientLabel,
		body.DeviceType,
	)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"session": sess,
		"token":   token,
	})
}

func (s *Server) handleListDevices(w http.ResponseWriter, r *http.Request) {
	if s.auth == nil {
		writeErrorJSON(w, http.StatusServiceUnavailable, "AUTH_UNAVAILABLE", "auth service is not initialized")
		return
	}
	sessions, err := s.auth.ListDeviceSessions(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	codes, err := s.auth.ListPairingCodes(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	safeSessions := nonNilSlice(sessions)
	writeJSON(w, http.StatusOK, map[string]any{
		"devices":      safeSessions,
		"sessions":     safeSessions,
		"pairingCodes": nonNilSlice(codes),
	})
}

func (s *Server) handleRevokeDevice(w http.ResponseWriter, r *http.Request) {
	if s.auth == nil {
		writeErrorJSON(w, http.StatusServiceUnavailable, "AUTH_UNAVAILABLE", "auth service is not initialized")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeDomainError(w, domain.NewValidationError("Missing route parameter ':id'"))
		return
	}
	if err := s.auth.RevokeDeviceSession(r.Context(), id); err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"revoked": true,
		"id":      id,
	})
}

func (s *Server) handleGetRelay(w http.ResponseWriter, r *http.Request) {
	if s.relay == nil {
		writeErrorJSON(w, http.StatusServiceUnavailable, "RELAY_UNAVAILABLE", "relay service is not initialized")
		return
	}
	cfg, err := s.relay.GetRelayConfig(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"relay": cfg,
	})
}

func (s *Server) handlePutRelay(w http.ResponseWriter, r *http.Request) {
	if s.relay == nil {
		writeErrorJSON(w, http.StatusServiceUnavailable, "RELAY_UNAVAILABLE", "relay service is not initialized")
		return
	}
	var cfg domain.RelayConfig
	if !decodeJSONObject(w, r, &cfg) {
		return
	}
	saved, err := s.relay.SaveRelayConfig(r.Context(), cfg)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	status, _ := s.relay.GetRelayStatus(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{
		"relay":  saved,
		"status": status,
	})
}

func (s *Server) handleGetRelayStatus(w http.ResponseWriter, r *http.Request) {
	if s.relay == nil {
		writeJSON(w, http.StatusOK, domain.RelayStatus{
			Status: "disabled",
		})
		return
	}
	status, err := s.relay.GetRelayStatus(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	rss := processRSSBytes()
	if rss == 0 {
		rss = ms.Sys
	}

	var upStatus upstream.UpstreamStatus
	if s.upstream != nil {
		upStatus = s.upstream.Status()
	} else {
		upStatus = upstream.UpstreamStatus{
			Mode:    "standalone",
			Enabled: false,
		}
	}

	relayStatus := domain.RelayStatus{Status: "disabled"}
	if s.relay != nil {
		if st, err := s.relay.GetRelayStatus(r.Context()); err == nil {
			relayStatus = st
		}
	}

	overall := "ok"
	if s.cp == nil {
		overall = "degraded"
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"status":    overall,
		"timestamp": time.Now().UTC().Format(time.RFC3339Nano),
		"uptimeSec": int64(time.Since(s.startedAt).Seconds()),
		"controlPlane": map[string]any{
			"ready":      s.cp != nil,
			"standalone": s.cfg.Standalone,
		},
		"upstream": upStatus,
		"relay":    relayStatus,
		"runtime": map[string]any{
			"goVersion":      runtime.Version(),
			"os":             runtime.GOOS,
			"arch":           runtime.GOARCH,
			"numGoroutine":   runtime.NumGoroutine(),
			"allocBytes":     ms.Alloc,
			"heapAllocBytes": ms.HeapAlloc,
			"heapInuseBytes": ms.HeapInuse,
			"sysBytes":       ms.Sys,
			"rssBytes":       rss,
			"numGC":          ms.NumGC,
		},
	})
}

func (s *Server) handleFallback(w http.ResponseWriter, r *http.Request) {
	if s.upstream != nil && s.upstream.IsReady() {
		s.upstream.ReverseProxy().ServeHTTP(w, r)
		return
	}
	path := r.URL.Path
	if isUpstreamManagedPath(path) {
		writeErrorJSON(w, http.StatusServiceUnavailable, "UPSTREAM_UNAVAILABLE", "upstream backend unavailable in standalone mode")
		return
	}
	writeErrorJSON(w, http.StatusNotFound, "NOT_FOUND", "route not found")
}

func isUpstreamManagedPath(path string) bool {
	return strings.HasPrefix(path, "/.well-known/") ||
		strings.HasPrefix(path, "/api/auth/") ||
		path == "/ws" ||
		strings.HasPrefix(path, "/ws/") ||
		strings.HasPrefix(path, "/api/observability/") ||
		strings.HasPrefix(path, "/attachments/")
}
