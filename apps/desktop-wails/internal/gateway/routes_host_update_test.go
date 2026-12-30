package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/auth"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/updater"
)

type stubHostUpdater struct {
	state            HostUpdateState
	checkCalls       int
	downloadCalls    int
	installVersions  []string
	applyOtaVersions []string
	scheduledHistory []bool
}

func (s *stubHostUpdater) HostUpdateState() HostUpdateState {
	return s.state
}

func (s *stubHostUpdater) CheckHostUpdate(_ context.Context) HostUpdateCheckResponse {
	s.checkCalls++
	return HostUpdateCheckResponse{Checked: true, Host: s.state}
}

func (s *stubHostUpdater) DownloadHostUpdate() HostUpdateActionResponse {
	s.downloadCalls++
	s.state.State.Status = "downloading"
	return HostUpdateActionResponse{Accepted: true, Completed: false, Host: s.state}
}

func (s *stubHostUpdater) InstallHostUpdate(expectedVersion string) HostUpdateActionResponse {
	s.installVersions = append(s.installVersions, expectedVersion)
	s.state.State.Installing = true
	return HostUpdateActionResponse{Accepted: true, Completed: false, Host: s.state}
}

func (s *stubHostUpdater) ApplyHostPendingOTA(expectedVersion string) HostUpdateActionResponse {
	s.applyOtaVersions = append(s.applyOtaVersions, expectedVersion)
	return HostUpdateActionResponse{Accepted: true, Completed: false, Host: s.state}
}

func (s *stubHostUpdater) ScheduleHostInstallWhenIdle(scheduled bool) HostUpdateState {
	s.scheduledHistory = append(s.scheduledHistory, scheduled)
	s.state.State.InstallPendingIdle = scheduled
	return s.state
}

func TestHostUpdateRoutesAndAuthorization(t *testing.T) {
	srv, _, authSvc, _, _ := newTestGateway(t, nil)

	bootstrapTok := authSvc.CurrentBootstrapToken()

	// Without a wired HostUpdater, state returns 501 HOST_UPDATER_UNAVAILABLE.
	{
		req := httptest.NewRequest(http.MethodGet, "/api/botvis/v1/host/update/state", nil)
		req.Header.Set("Authorization", "Bearer "+bootstrapTok)
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusNotImplemented {
			t.Fatalf("expected 501 when host updater unset, got %d: %s", rec.Code, rec.Body.String())
		}
	}

	avail := "26.1230.3"
	pendingOTA := "26.1230.2-ota.1"
	stub := &stubHostUpdater{
		state: HostUpdateState{
			State: updater.State{
				Enabled:          true,
				Status:           "available",
				Channel:          "latest",
				CurrentVersion:   "26.1230.2",
				AvailableVersion: &avail,
				ReleaseNotes:     []updater.ReleaseNote{},
			},
			Platform:          "darwin",
			Arch:              "arm64",
			OTAEnabled:        true,
			PendingOTAVersion: &pendingOTA,
			CanSelfInstall:    true,
			RunningTasksCount: 1,
		},
	}
	srv.SetHostUpdater(stub)

	// Create mobile:readonly and mobile:control tokens via pairing codes.
	readonlyPair, err := authSvc.CreatePairingCode(context.Background(), "", []string{auth.ScopeMobileReadonly}, "ro", nil, false)
	if err != nil {
		t.Fatalf("create readonly pair: %v", err)
	}
	_, readonlyTok, err := authSvc.ConsumePairingCode(context.Background(), readonlyPair.Code, nil, nil, "mobile")
	if err != nil {
		t.Fatalf("consume readonly pair: %v", err)
	}

	controlPair, err := authSvc.CreatePairingCode(context.Background(), "", []string{auth.ScopeMobileControl}, "ctrl", nil, false)
	if err != nil {
		t.Fatalf("create control pair: %v", err)
	}
	_, controlTok, err := authSvc.ConsumePairingCode(context.Background(), controlPair.Code, nil, nil, "mobile")
	if err != nil {
		t.Fatalf("consume control pair: %v", err)
	}

	// Upstream token validator: one with environment:maintain, one without.
	authSvc.SetExternalTokenValidator(func(_ context.Context, token string) (*auth.Principal, bool) {
		switch token {
		case "upstream-no-maintain":
			return &auth.Principal{
				Subject:        "u1",
				Method:         "upstream-bearer-token",
				Scopes:         []string{auth.ScopeMobileControl},
				UpstreamScopes: []string{"orchestration:read", "orchestration:operate"},
			}, true
		case "upstream-with-maintain":
			return &auth.Principal{
				Subject:        "u2",
				Method:         "upstream-bearer-token",
				Scopes:         []string{auth.ScopeMobileControl},
				UpstreamScopes: []string{"orchestration:read", "environment:maintain"},
			}, true
		default:
			return nil, false
		}
	})

	// Readonly mobile client can read state, cannot trigger check.
	{
		req := httptest.NewRequest(http.MethodGet, "/api/botvis/v1/host/update/state", nil)
		req.Header.Set("Authorization", "Bearer "+readonlyTok)
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 for readonly GET state, got %d: %s", rec.Code, rec.Body.String())
		}
		var got HostUpdateState
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatalf("decode state: %v", err)
		}
		if got.Platform != "darwin" || !got.CanSelfInstall || got.State.CurrentVersion != "26.1230.2" {
			t.Fatalf("unexpected state payload: %+v", got)
		}
	}
	{
		req := httptest.NewRequest(http.MethodPost, "/api/botvis/v1/host/update/check", nil)
		req.Header.Set("Authorization", "Bearer "+readonlyTok)
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for readonly POST check, got %d", rec.Code)
		}
	}

	// Upstream token without environment:maintain is rejected with 403.
	{
		req := httptest.NewRequest(http.MethodPost, "/api/botvis/v1/host/update/check", nil)
		req.Header.Set("Authorization", "Bearer upstream-no-maintain")
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for upstream token lacking environment:maintain, got %d: %s", rec.Code, rec.Body.String())
		}
	}

	// Upstream token WITH environment:maintain succeeds on check/download/install/apply-ota/schedule-idle.
	doPost := func(path string, tok string, payload any) *httptest.ResponseRecorder {
		var body bytes.Buffer
		if payload != nil {
			_ = json.NewEncoder(&body).Encode(payload)
		}
		req := httptest.NewRequest(http.MethodPost, path, &body)
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		return rec
	}

	if rec := doPost("/api/botvis/v1/host/update/check", "upstream-with-maintain", nil); rec.Code != http.StatusOK {
		t.Fatalf("check failed: %d %s", rec.Code, rec.Body.String())
	}
	if rec := doPost("/api/botvis/v1/host/update/download", controlTok, nil); rec.Code != http.StatusOK {
		t.Fatalf("download failed: %d %s", rec.Code, rec.Body.String())
	}
	if rec := doPost("/api/botvis/v1/host/update/install", controlTok, map[string]string{"expectedVersion": "26.1230.3"}); rec.Code != http.StatusOK {
		t.Fatalf("install failed: %d %s", rec.Code, rec.Body.String())
	}
	if rec := doPost("/api/botvis/v1/host/update/apply-ota", controlTok, map[string]string{"expectedVersion": "26.1230.2-ota.1"}); rec.Code != http.StatusOK {
		t.Fatalf("apply-ota failed: %d %s", rec.Code, rec.Body.String())
	}
	if rec := doPost("/api/botvis/v1/host/update/schedule-idle", controlTok, map[string]bool{"scheduled": true}); rec.Code != http.StatusOK {
		t.Fatalf("schedule-idle true failed: %d %s", rec.Code, rec.Body.String())
	}
	if rec := doPost("/api/botvis/v1/host/update/schedule-idle", controlTok, map[string]bool{"scheduled": false}); rec.Code != http.StatusOK {
		t.Fatalf("schedule-idle false failed: %d %s", rec.Code, rec.Body.String())
	}

	if stub.checkCalls != 1 || stub.downloadCalls != 1 {
		t.Fatalf("unexpected check/download calls: %d/%d", stub.checkCalls, stub.downloadCalls)
	}
	if len(stub.installVersions) != 1 || stub.installVersions[0] != "26.1230.3" {
		t.Fatalf("unexpected install versions: %+v", stub.installVersions)
	}
	if len(stub.applyOtaVersions) != 1 || stub.applyOtaVersions[0] != "26.1230.2-ota.1" {
		t.Fatalf("unexpected apply-ota versions: %+v", stub.applyOtaVersions)
	}
	if len(stub.scheduledHistory) != 2 || !stub.scheduledHistory[0] || stub.scheduledHistory[1] {
		t.Fatalf("unexpected schedule-idle history: %+v", stub.scheduledHistory)
	}
}
