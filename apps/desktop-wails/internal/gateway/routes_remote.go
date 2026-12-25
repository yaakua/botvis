package gateway

import (
	"net/http"
	"net/url"
	"runtime"
	"strings"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/auth"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/relay"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/upstream"
)

func (s *Server) registerRemoteRoutes(mux *http.ServeMux) {
	if s.relay != nil {
		s.relay.SetLocalTargetURLFunc(func() string {
			if base := strings.TrimSpace(s.BaseURL()); base != "" {
				return base
			}
			if s.upstream != nil && s.upstream.IsReady() {
				return strings.TrimSpace(s.upstream.Status().URL)
			}
			return ""
		})
	}

	mux.HandleFunc("POST /api/botvis/v1/auth/pair/create", s.handlePairCreate)
	mux.HandleFunc("POST /api/botvis/v1/auth/pair/exchange", s.handlePairExchange)
	mux.HandleFunc("GET /api/botvis/v1/auth/devices", s.handleListDevices)
	mux.HandleFunc("DELETE /api/botvis/v1/auth/devices/{id}", s.handleRevokeDevice)

	mux.HandleFunc("GET /api/botvis/v1/remote/relay", s.handleGetRelay)
	mux.HandleFunc("PUT /api/botvis/v1/remote/relay", s.handlePutRelay)
	mux.HandleFunc("GET /api/botvis/v1/remote/status", s.handleGetRelayStatus)
	mux.HandleFunc("POST /api/botvis/v1/remote/relay/select", s.handleSelectRelay)
	mux.HandleFunc("POST /api/botvis/v1/remote/relay/probe", s.handleProbeRelay)
	mux.HandleFunc("POST /api/botvis/v1/remote/pairing/create", s.handleRemotePairingCreate)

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
		writeJSON(w, http.StatusOK, relay.RemoteStatus{
			Enabled: false,
			Mode:    relay.ModeAuto,
			Nodes:   []relay.RelayNode{},
			Status:  relay.StateDisabled,
		})
		return
	}
	status, err := s.relay.GetRemoteStatus(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleSelectRelay(w http.ResponseWriter, r *http.Request) {
	if !requireDesktopAdmin(w, r) {
		return
	}
	if s.relay == nil {
		writeErrorJSON(w, http.StatusServiceUnavailable, "RELAY_UNAVAILABLE", "relay service is not initialized")
		return
	}
	var input relay.SelectRelayInput
	if !decodeJSONObject(w, r, &input) {
		return
	}
	status, err := s.relay.SelectRelay(r.Context(), input)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleProbeRelay(w http.ResponseWriter, r *http.Request) {
	if s.relay == nil {
		writeErrorJSON(w, http.StatusServiceUnavailable, "RELAY_UNAVAILABLE", "relay service is not initialized")
		return
	}
	res, err := s.relay.ProbeNodes(r.Context())
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleRemotePairingCreate(w http.ResponseWriter, r *http.Request) {
	if !requireDesktopAdmin(w, r) {
		return
	}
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
	if len(body.Scopes) == 0 {
		body.Scopes = []string{auth.ScopeMobileControl}
	}
	if strings.TrimSpace(body.Subject) == "" {
		body.Subject = "remote-device"
	}

	var (
		pairID        string
		pairCode      string
		pairExpiresAt string
	)
	if s.upstream != nil && s.upstream.IsReady() {
		cred, err := s.upstream.CreatePairingCredential(r.Context(), body.Label)
		if err != nil {
			writeErrorJSON(w, http.StatusBadGateway, "UPSTREAM_PAIRING_FAILED", err.Error())
			return
		}
		pairID = cred.ID
		pairCode = cred.Credential
		pairExpiresAt = cred.ExpiresAt
	} else {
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
		pairID = pair.ID
		pairCode = pair.Code
		pairExpiresAt = pair.ExpiresAt
	}

	publicURL := ""
	machineID := ""
	if s.relay != nil {
		if st, err := s.relay.GetRemoteStatus(r.Context()); err == nil {
			machineID = st.MachineID
			if st.PublicURL != nil && strings.TrimSpace(*st.PublicURL) != "" {
				publicURL = strings.TrimRight(strings.TrimSpace(*st.PublicURL), "/")
			}
		}
	}
	if publicURL == "" {
		if base := strings.TrimSpace(s.BaseURL()); base != "" {
			publicURL = strings.TrimRight(base, "/")
		} else if host := strings.TrimSpace(r.Host); host != "" {
			scheme := "http"
			if r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
				scheme = "https"
			}
			publicURL = scheme + "://" + host
		}
	}

	pairingURL := "#token=" + pairCode
	if publicURL != "" {
		pairingURL = publicURL + "#token=" + pairCode
	}
	qrPayload := "botvis://pair?pairingUrl=" + url.QueryEscape(pairingURL)

	writeJSON(w, http.StatusCreated, map[string]any{
		"id":         pairID,
		"code":       pairCode,
		"pairingUrl": pairingURL,
		"qrPayload":  qrPayload,
		"expiresAt":  pairExpiresAt,
		"publicUrl":  publicURL,
		"machineId":  machineID,
	})
}

func requireDesktopAdmin(w http.ResponseWriter, r *http.Request) bool {
	if p, ok := auth.PrincipalFromContext(r.Context()); ok && !p.IsAdmin() {
		writeErrorJSON(w, http.StatusForbidden, "FORBIDDEN", "insufficient scope: desktop:admin required")
		return false
	}
	return true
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
		if strings.HasPrefix(r.URL.Path, botvisBasePath+"/") && s.proxyToUpstreamWithAuth(w, r) {
			return
		}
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
		strings.HasPrefix(path, "/attachments/") ||
		strings.HasPrefix(path, "/api/attachments/upload/") ||
		strings.HasPrefix(path, "/api/assets/")
}
