package gateway

import (
	"context"
	"net/http"
	"strings"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/auth"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/updater"
)

// HostUpdateState describes the full update status of the Botvis desktop host,
// covering both lightweight Web/Server OTA and full desktop shell installers.
type HostUpdateState struct {
	State                        updater.State `json:"state"`
	Platform                     string        `json:"platform"`
	Arch                         string        `json:"arch"`
	OTAEnabled                   bool          `json:"otaEnabled"`
	PendingOTAVersion            *string       `json:"pendingOtaVersion,omitempty"`
	CanSelfInstall               bool          `json:"canSelfInstall"`
	SelfInstallUnavailableReason string        `json:"selfInstallUnavailableReason,omitempty"`
	RunningTasksCount            int           `json:"runningTasksCount"`
}

// HostUpdateCheckResponse is returned by POST /api/botvis/v1/host/update/check.
type HostUpdateCheckResponse struct {
	Checked bool            `json:"checked"`
	Host    HostUpdateState `json:"host"`
}

// HostUpdateActionResponse is returned by download, install, and apply-ota actions.
type HostUpdateActionResponse struct {
	Accepted  bool            `json:"accepted"`
	Completed bool            `json:"completed"`
	Message   string          `json:"message,omitempty"`
	Host      HostUpdateState `json:"host"`
}

// HostUpdater bridges the desktop shell's updater.Manager and WebOTAManager into the
// Go HTTP gateway so authenticated remote clients (mobile, LAN, Tailscale, Relay, or
// another desktop client) can inspect and drive host updates.
type HostUpdater interface {
	HostUpdateState() HostUpdateState
	CheckHostUpdate(ctx context.Context) HostUpdateCheckResponse
	DownloadHostUpdate() HostUpdateActionResponse
	InstallHostUpdate(expectedVersion string) HostUpdateActionResponse
	ApplyHostPendingOTA(expectedVersion string) HostUpdateActionResponse
	ScheduleHostInstallWhenIdle(scheduled bool) HostUpdateState
}

func (s *Server) registerHostUpdateRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/botvis/v1/host/update/state", s.handleGetHostUpdateState)
	mux.HandleFunc("POST /api/botvis/v1/host/update/check", s.handleCheckHostUpdate)
	mux.HandleFunc("POST /api/botvis/v1/host/update/download", s.handleDownloadHostUpdate)
	mux.HandleFunc("POST /api/botvis/v1/host/update/install", s.handleInstallHostUpdate)
	mux.HandleFunc("POST /api/botvis/v1/host/update/apply-ota", s.handleApplyHostPendingOTA)
	mux.HandleFunc("POST /api/botvis/v1/host/update/schedule-idle", s.handleScheduleHostInstallIdle)
}

func (s *Server) currentHostUpdater(w http.ResponseWriter) HostUpdater {
	s.mu.Lock()
	u := s.hostUpdater
	s.mu.Unlock()
	if u == nil {
		writeErrorJSON(w, http.StatusNotImplemented, "HOST_UPDATER_UNAVAILABLE", "host desktop updater is not available on this environment")
		return nil
	}
	return u
}

func requireHostMaintain(w http.ResponseWriter, r *http.Request) bool {
	if p, ok := auth.PrincipalFromContext(r.Context()); ok && !p.CanMaintainHost() {
		writeErrorJSON(w, http.StatusForbidden, "FORBIDDEN", "insufficient scope: environment:maintain required")
		return false
	}
	return true
}

func (s *Server) handleGetHostUpdateState(w http.ResponseWriter, r *http.Request) {
	u := s.currentHostUpdater(w)
	if u == nil {
		return
	}
	writeJSON(w, http.StatusOK, u.HostUpdateState())
}

func (s *Server) handleCheckHostUpdate(w http.ResponseWriter, r *http.Request) {
	if !requireHostMaintain(w, r) {
		return
	}
	u := s.currentHostUpdater(w)
	if u == nil {
		return
	}
	writeJSON(w, http.StatusOK, u.CheckHostUpdate(r.Context()))
}

func (s *Server) handleDownloadHostUpdate(w http.ResponseWriter, r *http.Request) {
	if !requireHostMaintain(w, r) {
		return
	}
	u := s.currentHostUpdater(w)
	if u == nil {
		return
	}
	writeJSON(w, http.StatusOK, u.DownloadHostUpdate())
}

func (s *Server) handleInstallHostUpdate(w http.ResponseWriter, r *http.Request) {
	if !requireHostMaintain(w, r) {
		return
	}
	u := s.currentHostUpdater(w)
	if u == nil {
		return
	}
	var body struct {
		ExpectedVersion string `json:"expectedVersion"`
	}
	if r.Body != nil && r.ContentLength != 0 {
		if !decodeJSONObject(w, r, &body) {
			return
		}
	}
	writeJSON(w, http.StatusOK, u.InstallHostUpdate(strings.TrimSpace(body.ExpectedVersion)))
}

func (s *Server) handleApplyHostPendingOTA(w http.ResponseWriter, r *http.Request) {
	if !requireHostMaintain(w, r) {
		return
	}
	u := s.currentHostUpdater(w)
	if u == nil {
		return
	}
	var body struct {
		ExpectedVersion string `json:"expectedVersion"`
	}
	if r.Body != nil && r.ContentLength != 0 {
		if !decodeJSONObject(w, r, &body) {
			return
		}
	}
	writeJSON(w, http.StatusOK, u.ApplyHostPendingOTA(strings.TrimSpace(body.ExpectedVersion)))
}

func (s *Server) handleScheduleHostInstallIdle(w http.ResponseWriter, r *http.Request) {
	if !requireHostMaintain(w, r) {
		return
	}
	u := s.currentHostUpdater(w)
	if u == nil {
		return
	}
	var body struct {
		Scheduled bool `json:"scheduled"`
	}
	if !decodeJSONObject(w, r, &body) {
		return
	}
	writeJSON(w, http.StatusOK, u.ScheduleHostInstallWhenIdle(body.Scheduled))
}
