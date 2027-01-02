package auth

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

func openTestAuthService(t *testing.T, secret string) (*store.Store, *Service) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(context.Background(), store.Options{
		DBPath:       filepath.Join(dir, "test.db"),
		ArtifactsDir: filepath.Join(dir, "artifacts"),
		SkipSeed:     true,
	})
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st, NewService(st, secret)
}

func TestDesktopBootstrapTokenCrossLanguageVectorAndWindows(t *testing.T) {
	secret := "test-desktop-secret-123"
	now := time.UnixMilli(1764720000000).UTC()
	expectedHex := "8173b89144f9bc21eea9912a463ffaff7b16ca796d7f5a3be85fd4ae77c5bfed"

	got := DeriveDesktopBootstrapToken(secret, now)
	if got != expectedHex {
		t.Fatalf("DeriveDesktopBootstrapToken mismatch: got %q, want %q", got, expectedHex)
	}

	if !ValidateDesktopBootstrapToken(secret, got, now) {
		t.Fatalf("expected current window token to validate")
	}
	// +1 window (next 12h) should validate
	if !ValidateDesktopBootstrapToken(secret, got, now.Add(DesktopBootstrapWindow)) {
		t.Fatalf("expected -1 window tolerance to validate")
	}
	// -1 window (previous 12h) should validate
	if !ValidateDesktopBootstrapToken(secret, got, now.Add(-DesktopBootstrapWindow)) {
		t.Fatalf("expected +1 window tolerance to validate")
	}
	// +2 windows (24h) should be rejected
	if ValidateDesktopBootstrapToken(secret, got, now.Add(2*DesktopBootstrapWindow)) {
		t.Fatalf("expected +2 window token to be rejected")
	}
	// -2 windows (-24h) should be rejected
	if ValidateDesktopBootstrapToken(secret, got, now.Add(-2*DesktopBootstrapWindow)) {
		t.Fatalf("expected -2 window token to be rejected")
	}
	// Wrong secret rejected
	if ValidateDesktopBootstrapToken("wrong-secret", got, now) {
		t.Fatalf("expected wrong secret to fail")
	}
}

func TestPairingCodeOneTimeExchangeAndSHA256Storage(t *testing.T) {
	ctx := context.Background()
	st, svc := openTestAuthService(t, "boot-secret")

	label := "iPhone 16 Pro"
	pair, err := svc.CreatePairingCode(ctx, "one-time-token", []string{ScopeMobileControl}, "mobile-user", &label, false)
	if err != nil {
		t.Fatalf("CreatePairingCode: %v", err)
	}
	if pair.Code == "" {
		t.Fatalf("expected raw pairing code on creation")
	}
	if strings.Contains(pair.CredentialHint, NormalizePairingCode(pair.Code)) {
		t.Fatalf("credentialHint leaked full pairing code: %q", pair.CredentialHint)
	}

	// ListPairingCodes must not expose raw code.
	listed, err := svc.ListPairingCodes(ctx)
	if err != nil {
		t.Fatalf("ListPairingCodes: %v", err)
	}
	if len(listed) != 1 || listed[0].Code != "" {
		t.Fatalf("expected 1 masked pairing code, got %+v", listed)
	}

	// Lowercase + spaces should normalize and consume atomically.
	weirdCode := " " + strings.ToLower(strings.ReplaceAll(pair.Code, "-", " ")) + " "
	sess, rawToken, err := svc.ConsumePairingCode(ctx, weirdCode, nil, &label, "ios")
	if err != nil {
		t.Fatalf("ConsumePairingCode: %v", err)
	}
	if rawToken == "" || !strings.HasPrefix(rawToken, "bv_dev_") {
		t.Fatalf("unexpected raw bearer token: %q", rawToken)
	}

	// Verify DB only stores SHA-256 hash, never raw token.
	var storedHash string
	if err := st.DB().QueryRowContext(ctx, `SELECT token_hash FROM device_sessions WHERE session_id = ?`, sess.SessionID).Scan(&storedHash); err != nil {
		t.Fatalf("query stored token_hash: %v", err)
	}
	if storedHash != HashTokenSHA256(rawToken) || storedHash == rawToken {
		t.Fatalf("expected SHA-256 hash in device_sessions, got %q", storedHash)
	}

	// Replay of the same pairing code must fail.
	if _, _, err := svc.ConsumePairingCode(ctx, pair.Code, nil, nil, "ios"); err == nil {
		t.Fatalf("expected replay of consumed pairing code to fail")
	}

	// ValidateSessionToken succeeds for active token.
	validated, err := svc.ValidateSessionToken(ctx, rawToken)
	if err != nil {
		t.Fatalf("ValidateSessionToken: %v", err)
	}
	if validated.SessionID != sess.SessionID {
		t.Fatalf("session ID mismatch: got %q want %q", validated.SessionID, sess.SessionID)
	}

	// TouchDeviceSession updates last_connected_at.
	if err := svc.TouchDeviceSession(ctx, sess.SessionID); err != nil {
		t.Fatalf("TouchDeviceSession: %v", err)
	}

	// RevokeDeviceSession immediately invalidates token.
	if err := svc.RevokeDeviceSession(ctx, sess.SessionID); err != nil {
		t.Fatalf("RevokeDeviceSession: %v", err)
	}
	if _, err := svc.ValidateSessionToken(ctx, rawToken); err == nil {
		t.Fatalf("expected revoked token to fail validation")
	}
}

func TestPairingCodeConcurrentConsumeOnlyOneSucceeds(t *testing.T) {
	ctx := context.Background()
	_, svc := openTestAuthService(t, "boot-secret")

	pair, err := svc.CreatePairingCode(ctx, "", []string{ScopeMobileReadonly}, "user", nil, false)
	if err != nil {
		t.Fatalf("CreatePairingCode: %v", err)
	}

	const goroutines = 8
	var wg sync.WaitGroup
	wg.Add(goroutines)
	successes := 0
	var mu sync.Mutex
	for i := 0; i < goroutines; i++ {
		go func() {
			defer wg.Done()
			_, _, err := svc.ConsumePairingCode(ctx, pair.Code, nil, nil, "ios")
			if err == nil {
				mu.Lock()
				successes++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if successes != 1 {
		t.Fatalf("expected exactly 1 concurrent pairing exchange to succeed, got %d", successes)
	}
}

func TestPairingCodeApprovalAndExpiryAndRevoke(t *testing.T) {
	ctx := context.Background()
	_, svc := openTestAuthService(t, "boot-secret")

	baseNow := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	svc.SetClockForTest(func() time.Time { return baseNow })

	// Approval-gated code cannot be consumed before approval.
	gated, err := svc.CreatePairingCode(ctx, "", []string{ScopeMobileControl}, "mobile", nil, true)
	if err != nil {
		t.Fatalf("CreatePairingCode: %v", err)
	}
	if _, _, err := svc.ConsumePairingCode(ctx, gated.Code, nil, nil, "android"); err == nil {
		t.Fatalf("expected unapproved pairing code to fail")
	} else if domain.HTTPStatusOf(err) != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for unapproved pairing code, got %d (%v)", domain.HTTPStatusOf(err), err)
	}

	if err := svc.ApprovePairingCode(ctx, gated.ID); err != nil {
		t.Fatalf("ApprovePairingCode: %v", err)
	}
	if _, _, err := svc.ConsumePairingCode(ctx, gated.Code, nil, nil, "android"); err != nil {
		t.Fatalf("expected approved pairing code to succeed: %v", err)
	}

	// Revocation blocks consumption.
	revokable, err := svc.CreatePairingCode(ctx, "", []string{ScopeMobileControl}, "mobile", nil, false)
	if err != nil {
		t.Fatalf("CreatePairingCode: %v", err)
	}
	if err := svc.RevokePairingCode(ctx, revokable.ID); err != nil {
		t.Fatalf("RevokePairingCode: %v", err)
	}
	if _, _, err := svc.ConsumePairingCode(ctx, revokable.Code, nil, nil, "ios"); err == nil {
		t.Fatalf("expected revoked pairing code to fail")
	}

	// Expiry blocks consumption.
	expiring, err := svc.CreatePairingCode(ctx, "", []string{ScopeMobileControl}, "mobile", nil, false)
	if err != nil {
		t.Fatalf("CreatePairingCode: %v", err)
	}
	svc.SetClockForTest(func() time.Time { return baseNow.Add(DefaultPairingTTL + time.Second) })
	if _, _, err := svc.ConsumePairingCode(ctx, expiring.Code, nil, nil, "ios"); err == nil {
		t.Fatalf("expected expired pairing code to fail")
	} else {
		var ae *AuthenticationError
		if !errors.As(err, &ae) || ae.HTTPStatus() != http.StatusUnauthorized {
			t.Fatalf("expected 401 AuthenticationError, got %v", err)
		}
	}
}

func TestAuthMiddlewareScopePolicies(t *testing.T) {
	ctx := context.Background()
	_, svc := openTestAuthService(t, "super-secret-desktop-key")

	// Mint mobile:readonly token
	pRO, err := svc.CreatePairingCode(ctx, "", []string{ScopeMobileReadonly}, "ro", nil, false)
	if err != nil {
		t.Fatalf("create ro pairing: %v", err)
	}
	_, tokRO, err := svc.ConsumePairingCode(ctx, pRO.Code, nil, nil, "ios")
	if err != nil {
		t.Fatalf("consume ro pairing: %v", err)
	}

	// Mint mobile:control token
	pCtrl, err := svc.CreatePairingCode(ctx, "", []string{ScopeMobileControl}, "ctrl", nil, false)
	if err != nil {
		t.Fatalf("create ctrl pairing: %v", err)
	}
	_, tokCtrl, err := svc.ConsumePairingCode(ctx, pCtrl.Code, nil, nil, "ios")
	if err != nil {
		t.Fatalf("consume ctrl pairing: %v", err)
	}

	okHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	h := svc.Middleware(okHandler)

	doReq := func(method, path string, headers map[string]string, remoteAddr string) int {
		req := httptest.NewRequest(method, path, nil)
		if remoteAddr != "" {
			req.RemoteAddr = remoteAddr
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, req)
		return rr.Code
	}

	// Public endpoints bypass auth.
	if got := doReq("GET", "/healthz", nil, ""); got != http.StatusOK {
		t.Fatalf("GET /healthz: got %d, want 200", got)
	}
	if got := doReq("POST", "/api/botvis/v1/auth/pair/exchange", nil, ""); got != http.StatusOK {
		t.Fatalf("POST pair/exchange: got %d, want 200", got)
	}

	// Unauthenticated protected routes -> 401.
	if got := doReq("GET", "/api/extensions/botvis.core/tasks", nil, "127.0.0.1:1234"); got != http.StatusUnauthorized {
		t.Fatalf("unauthenticated GET tasks: got %d, want 401", got)
	}

	// Desktop bootstrap token -> 200 everywhere.
	bootTok := svc.CurrentBootstrapToken()
	if got := doReq("POST", "/api/botvis/v1/auth/pair/create", map[string]string{"Authorization": "Bearer " + bootTok}, ""); got != http.StatusOK {
		t.Fatalf("desktop bootstrap POST pair/create: got %d, want 200", got)
	}

	// Loopback local secret allowed only from loopback without relay forwarding.
	if got := doReq("PUT", "/api/botvis/v1/remote/relay", map[string]string{HeaderLocalSecret: "super-secret-desktop-key"}, "127.0.0.1:54321"); got != http.StatusOK {
		t.Fatalf("loopback secret PUT relay: got %d, want 200", got)
	}
	if got := doReq("PUT", "/api/botvis/v1/remote/relay", map[string]string{
		HeaderLocalSecret:    "super-secret-desktop-key",
		HeaderRelayForwarded: "1",
	}, "127.0.0.1:54321"); got != http.StatusUnauthorized {
		t.Fatalf("relay-forwarded local secret should be 401, got %d", got)
	}
	if got := doReq("PUT", "/api/botvis/v1/remote/relay", map[string]string{HeaderLocalSecret: "super-secret-desktop-key"}, "192.168.1.25:54321"); got != http.StatusUnauthorized {
		t.Fatalf("non-loopback local secret should be 401, got %d", got)
	}

	// mobile:readonly -> GET allowed, POST/PATCH/DELETE blocked (403), admin routes blocked (403).
	roHdr := map[string]string{"Authorization": "Bearer " + tokRO}
	if got := doReq("GET", "/api/extensions/botvis.core/tasks/inbox", roHdr, ""); got != http.StatusOK {
		t.Fatalf("mobile:readonly GET inbox: got %d, want 200", got)
	}
	if got := doReq("GET", "/api/botvis/v1/remote/status", roHdr, ""); got != http.StatusOK {
		t.Fatalf("mobile:readonly GET remote/status: got %d, want 200", got)
	}
	if got := doReq("POST", "/api/extensions/botvis.core/tasks", roHdr, ""); got != http.StatusForbidden {
		t.Fatalf("mobile:readonly POST tasks: got %d, want 403", got)
	}
	if got := doReq("PATCH", "/api/extensions/botvis.core/projects/p1", roHdr, ""); got != http.StatusForbidden {
		t.Fatalf("mobile:readonly PATCH project: got %d, want 403", got)
	}
	if got := doReq("DELETE", "/api/extensions/botvis.core/project-root-groups/g1/scan", roHdr, ""); got != http.StatusForbidden {
		t.Fatalf("mobile:readonly DELETE scan: got %d, want 403", got)
	}
	if got := doReq("GET", "/api/botvis/v1/auth/devices", roHdr, ""); got != http.StatusForbidden {
		t.Fatalf("mobile:readonly GET devices: got %d, want 403", got)
	}
	if got := doReq("GET", "/api/extensions/botvis.core/bot-store/developer/overview", roHdr, ""); got != http.StatusForbidden {
		t.Fatalf("mobile:readonly GET developer overview: got %d, want 403", got)
	}

	// mobile:control -> GET & mutating control-plane routes allowed, desktop admin routes blocked (403).
	ctrlHdr := map[string]string{"Authorization": "Bearer " + tokCtrl}
	if got := doReq("POST", "/api/extensions/botvis.core/tasks", ctrlHdr, ""); got != http.StatusOK {
		t.Fatalf("mobile:control POST tasks: got %d, want 200", got)
	}
	if got := doReq("POST", "/api/extensions/botvis.core/approvals/a1/decide", ctrlHdr, ""); got != http.StatusOK {
		t.Fatalf("mobile:control POST approvals/decide: got %d, want 200", got)
	}
	if got := doReq("GET", "/api/botvis/v1/remote/status", ctrlHdr, ""); got != http.StatusOK {
		t.Fatalf("mobile:control GET remote/status: got %d, want 200", got)
	}
	if got := doReq("GET", "/api/extensions/botvis.core/bot-store/developer/overview", ctrlHdr, ""); got != http.StatusOK {
		t.Fatalf("mobile:control GET developer overview: got %d, want 200", got)
	}
	if got := doReq("POST", "/api/botvis/v1/auth/pair/create", ctrlHdr, ""); got != http.StatusForbidden {
		t.Fatalf("mobile:control POST pair/create: got %d, want 403", got)
	}
	if got := doReq("DELETE", "/api/botvis/v1/auth/devices/s1", ctrlHdr, ""); got != http.StatusForbidden {
		t.Fatalf("mobile:control DELETE devices: got %d, want 403", got)
	}
	if got := doReq("PUT", "/api/botvis/v1/remote/relay", ctrlHdr, ""); got != http.StatusForbidden {
		t.Fatalf("mobile:control PUT relay: got %d, want 403", got)
	}

	// Upstream-owned WebSocket/media routes with wsTicket pass through to upstream validation,
	// while control-plane routes and /ws without wsTicket remain protected.
	if got := doReq("GET", "/ws?wsTicket=one-time-ticket", nil, ""); got != http.StatusOK {
		t.Fatalf("GET /ws?wsTicket=...: got %d, want 200", got)
	}
	if got := doReq("GET", "/ws", nil, ""); got != http.StatusUnauthorized {
		t.Fatalf("GET /ws without credentials: got %d, want 401", got)
	}
	upgrade := map[string]string{"Connection": "Upgrade", "Upgrade": "websocket", HeaderRelayForwarded: "1"}
	if got := doReq("GET", "/ws/provider-share", upgrade, ""); got != http.StatusOK {
		t.Fatalf("provider share upgrade must reach the upstream handshake: got %d", got)
	}
	upgrade["Connection"] = "keep-alive, Upgrade"
	if got := doReq("GET", "/ws/provider-share", upgrade, ""); got != http.StatusOK {
		t.Fatalf("provider share with multiple Connection tokens: got %d, want 200", got)
	}
	for _, route := range []string{"/ws", "/ws/provider-share/extra", "/ws/other"} {
		if got := doReq("GET", route, upgrade, ""); got != http.StatusUnauthorized {
			t.Fatalf("upgrade to %s without ticket: got %d, want 401", route, got)
		}
	}
	if got := doReq("GET", "/ws/provider-share", nil, ""); got != http.StatusUnauthorized {
		t.Fatalf("provider share without upgrade: got %d, want 401", got)
	}
	if got := doReq("GET", "/api/extensions/botvis.core/tasks?wsTicket=fake", nil, ""); got != http.StatusUnauthorized {
		t.Fatalf("control-plane route with wsTicket must remain 401, got %d", got)
	}

	// Upstream-owned signed URL routes (attachment uploads and signed asset reads) pass through
	// without bearer/cookie auth so the upstream Node server validates the path signature.
	if got := doReq("POST", "/api/attachments/upload/payload.signature", nil, ""); got != http.StatusOK {
		t.Fatalf("POST /api/attachments/upload/<token>: got %d, want 200", got)
	}
	if got := doReq("GET", "/api/attachments/upload/payload.signature", nil, ""); got != http.StatusUnauthorized {
		t.Fatalf("GET /api/attachments/upload/<token> must remain 401, got %d", got)
	}
	if got := doReq("POST", "/api/attachments/upload/", nil, ""); got != http.StatusUnauthorized {
		t.Fatalf("POST /api/attachments/upload/ without token must remain 401, got %d", got)
	}
	if got := doReq("GET", "/api/assets/payload.signature/image.png", nil, ""); got != http.StatusOK {
		t.Fatalf("GET /api/assets/<token>/<name>: got %d, want 200", got)
	}
	if got := doReq("HEAD", "/api/assets/payload.signature/image.png", nil, ""); got != http.StatusOK {
		t.Fatalf("HEAD /api/assets/<token>/<name>: got %d, want 200", got)
	}
	if got := doReq("POST", "/api/assets/payload.signature/image.png", nil, ""); got != http.StatusUnauthorized {
		t.Fatalf("POST /api/assets/<token>/<name> must remain 401, got %d", got)
	}
	if got := doReq("GET", "/api/assets/", nil, ""); got != http.StatusUnauthorized {
		t.Fatalf("GET /api/assets/ without token must remain 401, got %d", got)
	}

	// Browser media elements (<img>/<video>/<audio>/<iframe>/<a download>) authenticate against
	// Botvis asset content & asset-hub media endpoints via read-only GET/HEAD query tokens.
	if got := doReq("GET", "/api/extensions/botvis.core/assets/asset_1/content?token="+bootTok, nil, ""); got != http.StatusOK {
		t.Fatalf("GET assets content with bootstrap query token: got %d, want 200", got)
	}
	if got := doReq("HEAD", "/api/extensions/botvis.core/assets/asset_1/content?token="+tokRO, nil, ""); got != http.StatusOK {
		t.Fatalf("HEAD assets content with readonly query token: got %d, want 200", got)
	}
	if got := doReq("GET", "/api/extensions/botvis.core/asset-hub/media/2026/12/clip.mp4?token="+bootTok, nil, ""); got != http.StatusOK {
		t.Fatalf("GET asset-hub media with bootstrap query token: got %d, want 200", got)
	}
	if got := doReq("GET", "/api/extensions/botvis.core/assets/asset_1/content", nil, ""); got != http.StatusUnauthorized {
		t.Fatalf("GET assets content without token must remain 401, got %d", got)
	}
	if got := doReq("POST", "/api/extensions/botvis.core/assets/asset_1/content?token="+bootTok, nil, ""); got != http.StatusUnauthorized {
		t.Fatalf("POST assets content with query token must remain 401, got %d", got)
	}
	if got := doReq("GET", "/api/extensions/botvis.core/assets/asset_1/content?token=bad-token", nil, ""); got != http.StatusUnauthorized {
		t.Fatalf("GET assets content with invalid query token must remain 401, got %d", got)
	}
	if got := doReq("GET", "/api/extensions/botvis.core/tasks?token="+bootTok, nil, ""); got != http.StatusUnauthorized {
		t.Fatalf("GET non-media route with query token must remain 401, got %d", got)
	}
}

func TestScopedAppLaunch(t *testing.T) {
	_, s := openTestAuthService(t, "app-launch-test")
	h := s.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, appProxyPath+"pinhuo-desk/") ||
			!strings.HasPrefix(r.Header.Get(mountHeader), appMount) ||
			r.Header.Get("Cookie") != "" ||
			r.Header.Get("Authorization") != "" ||
			r.Header.Get(HeaderBootstrapToken) != "" ||
			r.Header.Get(HeaderLocalSecret) != "" {
			t.Fatal("bad app forwarding")
		}
		w.WriteHeader(204)
	}))
	call := func(method, url string, auth, local bool) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, url, nil)
		if local {
			r.RemoteAddr = "127.0.0.1:40000"
		}
		if auth {
			r.Header.Set(HeaderBootstrapToken, s.CurrentBootstrapToken())
		} else {
			r.Header.Set("Authorization", "Bearer leaked-session")
		}
		r.Header.Set("Cookie", "unrelated=test")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	launch := appLaunchPath + "pinhuo-desk"
	if call("POST", launch, false, true).Code != 401 || call("POST", launch, true, false).Code != 403 {
		t.Fatal("unauthorized launch")
	}
	// Loopback authenticated local-secret callers (e.g. Wails webview / local browser) can also mint grants.
	localSecretReq := httptest.NewRequest(http.MethodPost, launch, nil)
	localSecretReq.RemoteAddr = "127.0.0.1:40000"
	localSecretReq.Header.Set(HeaderLocalSecret, s.BootstrapSecret())
	localSecretRec := httptest.NewRecorder()
	h.ServeHTTP(localSecretRec, localSecretReq)
	if localSecretRec.Code != 200 || len(localSecretRec.Body.String()) != 48 {
		t.Fatalf("expected loopback local-secret launch to succeed, got %d (%q)", localSecretRec.Code, localSecretRec.Body.String())
	}

	w := call("POST", launch, true, true)
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
	mount := appMount + w.Body.String()
	root := mount + appProxyPath + "pinhuo-desk/"
	for _, p := range []string{
		root,
		root + "ui.js",
		root + "image?src=x",
		root + "files/%E5%95%86%E5%93%81%201.png",
	} {
		if call("GET", p, false, true).Code != 204 {
			t.Fatalf("asset failed for %s", p)
		}
	}
	if call("POST", root+"api", false, true).Code != 204 {
		t.Fatal("api")
	}
	for _, p := range []string{
		mount + appProxyPath + "other/",
		mount + "/api/tasks",
		root + "../other/",
		root + "%2e%2e/other/",
		root + "%2fother",
		root + "%5cother",
		appProxyPath + "pinhuo-desk/",
	} {
		if call("GET", p, false, true).Code != 401 {
			t.Fatalf("expected 401 for out-of-scope path %s", p)
		}
	}
	if call("GET", root, false, false).Code != 401 {
		t.Fatal("remote")
	}
}
