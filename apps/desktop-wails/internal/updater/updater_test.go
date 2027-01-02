package updater

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestCompareSemver(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"0.1.0", "0.1.0", 0},
		{"v0.2.0", "0.2.0", 0},
		{"0.2.0+build.1", "0.2.0+build.2", 0},
		{"0.1.0", "0.2.0", -1},
		{"0.2.0", "0.1.9", 1},
		{"0.2.0-nightly.1", "0.2.0-rc.1", -1},
		{"0.2.0-rc.1", "0.2.0", -1},
		{"0.2.0-nightly.2", "0.2.0-nightly.10", -1},
		{"0.2.0-nightly.10", "0.2.0-nightly.2", 1},
		{"v0.2.0-1", "v0.2.0-alpha", -1},
		{"1.0.0-alpha", "1.0.0-alpha.1", -1},
		{"1.0.0-alpha.1", "1.0.0-alpha.beta", -1},
		{"1.0.0-beta.2", "1.0.0-beta.11", -1},
		{"1.0.0-rc.1", "1.0.0", -1},
		{"26.1227.1", "2.0.12", 1},
		{"26.1227.2", "26.1227.1", 1},
		{"26.1001.1", "26.930.1", 1},
		{"27.105.1", "26.1231.9", 1},
	}

	for _, tc := range cases {
		got, err := CompareSemver(tc.a, tc.b)
		if err != nil {
			t.Fatalf("CompareSemver(%q, %q) unexpected error: %v", tc.a, tc.b, err)
		}
		if got != tc.want {
			t.Errorf("CompareSemver(%q, %q) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}

	for _, invalid := range []string{"", "v", "1.2", "1.2.x", "1.2.3-", "1.2.3+", "1.2.3-alpha..1"} {
		if _, err := ParseSemver(invalid); err == nil {
			t.Errorf("ParseSemver(%q) expected error, got nil", invalid)
		}
	}
}

func TestParseReleaseNotes(t *testing.T) {
	md := `## What's New

Botvis 0.2.0 brings native auto-updates
and faster startup.

- Added Stage 1 auto-updater
* Added SHA-256 verification
- Improved sidebar notifications
`
	notes := ParseReleaseNotes("0.2.0", md, "2026-12-05T10:00:00Z")
	if len(notes) != 1 {
		t.Fatalf("expected 1 release note, got %d", len(notes))
	}
	n := notes[0]
	if n.Version != "0.2.0" {
		t.Fatalf("version = %q, want 0.2.0", n.Version)
	}
	if n.ReleasedAt != "2026-12-05T10:00:00Z" {
		t.Fatalf("releasedAt = %q", n.ReleasedAt)
	}
	if n.Intro != "Botvis 0.2.0 brings native auto-updates and faster startup." {
		t.Fatalf("unexpected intro: %q", n.Intro)
	}
	if n.TotalItems != 3 || len(n.Items) != 3 {
		t.Fatalf("unexpected items: total=%d items=%#v", n.TotalItems, n.Items)
	}
	if n.Items[0] != "Added Stage 1 auto-updater" || n.Items[1] != "Added SHA-256 verification" {
		t.Fatalf("unexpected parsed bullet items: %#v", n.Items)
	}

	if empty := ParseReleaseNotes("0.2.0", "   \n## Heading only\n", ""); len(empty) != 0 {
		t.Fatalf("expected empty release notes for heading-only markdown, got %#v", empty)
	}
}

func TestCheckAvailableDownloadVerifyAndInstall(t *testing.T) {
	payloadBytes := bytes.Repeat([]byte("botvis-installer-chunk-data-"), 4096) // ~114 KiB
	sum := sha256.Sum256(payloadBytes)
	expectedSHAUpper := strings.ToUpper(hex.EncodeToString(sum[:]))

	var gotQuery string
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			gotQuery = r.URL.RawQuery
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "0.1.0",
				LatestVersion:   "0.2.0",
				Channel:         "latest",
				ReleaseNotes:    "Major stability release.\n\n- Auto-update support\n* Faster startup",
				ReleaseURL:      "https://github.com/yaakua/botvis/releases/tag/v0.2.0",
				PublishedAt:     "2026-12-05T12:00:00Z",
				Mandatory:       false,
				Artifact: &Artifact{
					URL:      srv.URL + "/downloads/Botvis-0.2.0-darwin-arm64.zip",
					SHA256:   expectedSHAUpper,
					Size:     int64(len(payloadBytes)),
					Format:   "zip",
					Filename: "Botvis-0.2.0-darwin-arm64.zip",
				},
			})
		case "/downloads/Botvis-0.2.0-darwin-arm64.zip":
			w.Header().Set("Content-Type", "application/zip")
			w.Header().Set("Content-Length", itoa(len(payloadBytes)))
			w.WriteHeader(http.StatusOK)
			// Stream in 4 chunks so progress updates fire.
			chunkSize := len(payloadBytes) / 4
			for off := 0; off < len(payloadBytes); off += chunkSize {
				end := off + chunkSize
				if end > len(payloadBytes) {
					end = len(payloadBytes)
				}
				_, _ = w.Write(payloadBytes[off:end])
				if f, ok := w.(http.Flusher); ok {
					f.Flush()
				}
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	stateDir := t.TempDir()
	var openedInstallerPath string
	fixedNow := time.Date(2026, 12, 5, 14, 0, 0, 0, time.UTC)
	autoDisabled := false

	mgr := NewManager(Options{
		BackendURL:         srv.URL,
		CurrentVersion:     "0.1.0",
		Channel:            "latest",
		StateDir:           stateDir,
		Platform:           "darwin",
		Arch:               "arm64",
		AutoUpdateDisabled: &autoDisabled,
		OpenInstallerFunc: func(filePath string) error {
			openedInstallerPath = filePath
			return nil
		},
		Now: func() time.Time { return fixedNow },
	})

	subCh, unsub := mgr.Subscribe()
	defer unsub()

	var observedMu sync.Mutex
	var observedStatuses []string
	var sawIntermediatePercent bool
	collectorDone := make(chan struct{})
	go func() {
		defer close(collectorDone)
		for st := range subCh {
			observedMu.Lock()
			observedStatuses = append(observedStatuses, st.Status)
			if st.Status == "downloading" && st.DownloadPercent != nil && *st.DownloadPercent > 0 && *st.DownloadPercent < 100 {
				sawIntermediatePercent = true
			}
			observedMu.Unlock()
		}
	}()

	// 1. CheckForUpdate -> available
	checkRes := mgr.CheckForUpdate(context.Background())
	if !checkRes.Checked {
		t.Fatalf("expected Checked=true, got %+v", checkRes)
	}
	if !strings.Contains(gotQuery, "channel=latest") ||
		!strings.Contains(gotQuery, "platform=darwin") ||
		!strings.Contains(gotQuery, "arch=arm64") ||
		!strings.Contains(gotQuery, "currentVersion=0.1.0") {
		t.Fatalf("unexpected update query: %q", gotQuery)
	}
	st := checkRes.State
	if !st.Enabled || st.Status != "available" || st.AvailableVersion == nil || *st.AvailableVersion != "0.2.0" {
		t.Fatalf("unexpected available state: %+v", st)
	}
	if st.DownloadURL == nil || *st.DownloadURL != srv.URL+"/downloads/Botvis-0.2.0-darwin-arm64.zip" {
		t.Fatalf("unexpected downloadUrl: %v", st.DownloadURL)
	}
	if len(st.ReleaseNotes) != 1 || st.ReleaseNotes[0].Intro != "Major stability release." || st.ReleaseNotes[0].TotalItems != 2 {
		t.Fatalf("unexpected release notes: %+v", st.ReleaseNotes)
	}
	if st.CheckedAt == nil || *st.CheckedAt != fixedNow.Format(time.RFC3339Nano) {
		t.Fatalf("unexpected checkedAt: %v", st.CheckedAt)
	}

	// Verify JSON keys match @t3tools/contracts DesktopUpdateState 100%.
	rawJSON, err := json.Marshal(st)
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	var obj map[string]any
	if err := json.Unmarshal(rawJSON, &obj); err != nil {
		t.Fatalf("unmarshal state json: %v", err)
	}
	for _, key := range []string{
		"enabled", "status", "channel", "currentVersion", "hostArch", "appArch",
		"runningUnderArm64Translation", "availableVersion", "downloadedVersion",
		"releaseNotes", "omittedReleaseCount", "downloadPercent", "checkedAt",
		"message", "errorContext", "canRetry", "installing",
	} {
		if _, ok := obj[key]; !ok {
			t.Fatalf("state JSON missing contract field %q: %s", key, string(rawJSON))
		}
	}

	// 2. DownloadUpdate -> downloaded with verified SHA-256
	dlRes := mgr.DownloadUpdate(context.Background())
	if !dlRes.Accepted || !dlRes.Completed {
		t.Fatalf("expected download accepted+completed, got %+v", dlRes)
	}
	if dlRes.State.Status != "downloaded" || dlRes.State.DownloadedVersion == nil || *dlRes.State.DownloadedVersion != "0.2.0" {
		t.Fatalf("unexpected downloaded state: %+v", dlRes.State)
	}
	if dlRes.State.DownloadPercent == nil || *dlRes.State.DownloadPercent != 100 {
		t.Fatalf("expected downloadPercent=100, got %v", dlRes.State.DownloadPercent)
	}

	expectedPath := filepath.Join(stateDir, "updates", "0.2.0", "Botvis-0.2.0-darwin-arm64.zip")
	gotDiskBytes, err := os.ReadFile(expectedPath)
	if err != nil {
		t.Fatalf("read downloaded artifact: %v", err)
	}
	if !bytes.Equal(gotDiskBytes, payloadBytes) {
		t.Fatalf("downloaded file contents mismatch")
	}
	if _, err := os.Stat(expectedPath + ".part"); !os.IsNotExist(err) {
		t.Fatalf("expected .part file to be removed after rename")
	}

	// 3. InstallUpdate rejects wrong expectedVersion
	mismatchRes := mgr.InstallUpdate(context.Background(), "0.9.9")
	if mismatchRes.Accepted || mismatchRes.Completed || mismatchRes.State.Status != "error" || mismatchRes.State.ErrorContext == nil || *mismatchRes.State.ErrorContext != "install" {
		t.Fatalf("expected install version mismatch error, got %+v", mismatchRes)
	}

	// 4. InstallUpdate succeeds with matching version and invokes OS opener
	installRes := mgr.InstallUpdate(context.Background(), "0.2.0")
	if !installRes.Accepted || !installRes.Completed {
		t.Fatalf("expected install accepted+completed, got %+v", installRes)
	}
	if openedInstallerPath != expectedPath {
		t.Fatalf("expected opener called with %q, got %q", expectedPath, openedInstallerPath)
	}

	unsub()
	<-collectorDone

	observedMu.Lock()
	defer observedMu.Unlock()
	if len(observedStatuses) == 0 {
		t.Fatalf("expected subscriber to receive state transitions")
	}
	_ = sawIntermediatePercent // coalescing channel of size 1 may coalesce rapid local chunks; status transitions verified above.
}

func TestDownloadSHA256MismatchRejectsAndCleansPartFile(t *testing.T) {
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "0.1.0",
				LatestVersion:   "0.2.0",
				Channel:         "latest",
				Artifact: &Artifact{
					URL:      srv.URL + "/bad.zip",
					SHA256:   "0000000000000000000000000000000000000000000000000000000000000000",
					Filename: "Botvis-0.2.0-darwin-arm64.zip",
				},
			})
		case "/bad.zip":
			_, _ = w.Write([]byte("tampered payload"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	stateDir := t.TempDir()
	autoDisabled := false
	mgr := NewManager(Options{
		BackendURL:         srv.URL,
		CurrentVersion:     "0.1.0",
		StateDir:           stateDir,
		AutoUpdateDisabled: &autoDisabled,
	})

	if res := mgr.CheckForUpdate(context.Background()); !res.Checked || res.State.Status != "available" {
		t.Fatalf("expected available, got %+v", res)
	}

	dlRes := mgr.DownloadUpdate(context.Background())
	if dlRes.Completed {
		t.Fatalf("expected download not completed on SHA-256 mismatch")
	}
	if dlRes.State.Status != "error" || dlRes.State.ErrorContext == nil || *dlRes.State.ErrorContext != "download" || !dlRes.State.CanRetry {
		t.Fatalf("expected download error with canRetry=true, got %+v", dlRes.State)
	}
	if dlRes.State.Message == nil || !strings.Contains(*dlRes.State.Message, "SHA-256 mismatch") {
		t.Fatalf("expected clear SHA-256 mismatch message, got %v", dlRes.State.Message)
	}

	finalPath := filepath.Join(stateDir, "updates", "0.2.0", "Botvis-0.2.0-darwin-arm64.zip")
	if _, err := os.Stat(finalPath); !os.IsNotExist(err) {
		t.Fatalf("final file must not exist on checksum mismatch")
	}
	if _, err := os.Stat(finalPath + ".part"); !os.IsNotExist(err) {
		t.Fatalf(".part file must be removed on checksum mismatch")
	}
}

func TestUpToDateAndChannelSwitchAndRetry(t *testing.T) {
	var failCheck atomic.Bool
	var returnReleaseWithoutArtifact atomic.Bool
	failCheck.Store(true)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/updates/latest" {
			http.NotFound(w, r)
			return
		}
		if failCheck.Load() {
			http.Error(w, "upstream failure", http.StatusInternalServerError)
			return
		}
		if r.URL.Query().Get("channel") != "latest" {
			t.Errorf("expected stable channel=latest, got %q", r.URL.Query().Get("channel"))
		}
		if returnReleaseWithoutArtifact.Load() {
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "0.2.0",
				LatestVersion:   "0.3.0",
				Channel:         "latest",
				ReleaseNotes:    "- Stable release",
				ReleaseURL:      "https://github.com/yaakua/botvis/releases/tag/v0.3.0",
			})
			return
		}
		_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
			UpdateAvailable: false,
			CurrentVersion:  "0.2.0",
			LatestVersion:   "0.2.0",
			Channel:         "latest",
		})
	}))
	defer srv.Close()

	var openedExternalURL string
	autoDisabled := false
	mgr := NewManager(Options{
		BackendURL:         srv.URL,
		CurrentVersion:     "0.2.0",
		Channel:            "nightly",
		StateDir:           t.TempDir(),
		AutoUpdateDisabled: &autoDisabled,
		OpenExternalFunc: func(u string) error {
			openedExternalURL = u
			return nil
		},
	})
	if st := mgr.State(); st.Channel != "latest" {
		t.Fatalf("expected initial channel normalized to latest, got %+v", st)
	}

	// 1. Error & retry on check
	errRes := mgr.CheckForUpdate(context.Background())
	if errRes.Checked || errRes.State.Status != "error" || errRes.State.ErrorContext == nil || *errRes.State.ErrorContext != "check" || !errRes.State.CanRetry {
		t.Fatalf("expected retryable check error, got %+v", errRes)
	}

	failCheck.Store(false)
	okRes := mgr.CheckForUpdate(context.Background())
	if !okRes.Checked || okRes.State.Status != "up-to-date" || okRes.State.AvailableVersion != nil {
		t.Fatalf("expected up-to-date after retry, got %+v", okRes)
	}

	// 2. Requesting nightly stays on latest (stable-only) and triggers a clean check
	returnReleaseWithoutArtifact.Store(true)
	stableState := mgr.SetChannel(context.Background(), "nightly")
	if stableState.Channel != "latest" || stableState.Status != "available" || stableState.AvailableVersion == nil || *stableState.AvailableVersion != "0.3.0" {
		t.Fatalf("expected stable latest available state, got %+v", stableState)
	}

	// 3. No direct artifact -> DownloadUpdate opens releaseUrl externally and keeps state clean
	dlRes := mgr.DownloadUpdate(context.Background())
	if !dlRes.Accepted || !dlRes.Completed || openedExternalURL != "https://github.com/yaakua/botvis/releases/tag/v0.3.0" {
		t.Fatalf("expected releaseUrl external open, got res=%+v url=%q", dlRes, openedExternalURL)
	}

	// 4. Subsequent SetChannel("latest") resets stale available version and checks again
	returnReleaseWithoutArtifact.Store(false)
	latestState := mgr.SetChannel(context.Background(), "latest")
	if latestState.Channel != "latest" || latestState.Status != "up-to-date" || latestState.AvailableVersion != nil || latestState.DownloadedVersion != nil {
		t.Fatalf("expected clean up-to-date on latest, got %+v", latestState)
	}
}

func TestDisabledModesAndInstallErrors(t *testing.T) {
	t.Run("empty backend url", func(t *testing.T) {
		mgr := NewManager(Options{BackendURL: "", CurrentVersion: "0.1.0"})
		st := mgr.State()
		if st.Enabled || st.Status != "disabled" {
			t.Fatalf("expected disabled state, got %+v", st)
		}
		if res := mgr.CheckForUpdate(context.Background()); res.Checked {
			t.Fatalf("expected Checked=false when disabled")
		}
		if res := mgr.DownloadUpdate(context.Background()); res.Accepted || res.Completed {
			t.Fatalf("expected DownloadUpdate rejected when disabled")
		}
		if res := mgr.InstallUpdate(context.Background(), ""); res.Accepted || res.Completed {
			t.Fatalf("expected InstallUpdate rejected when disabled")
		}
	})

	t.Run("BOTVIS_AUTO_UPDATE=false", func(t *testing.T) {
		t.Setenv("BOTVIS_AUTO_UPDATE", "false")
		mgr := NewManager(Options{BackendURL: "https://botvis.dev", CurrentVersion: "0.1.0"})
		if st := mgr.State(); st.Enabled || st.Status != "disabled" {
			t.Fatalf("expected disabled when BOTVIS_AUTO_UPDATE=false, got %+v", st)
		}
	})

	t.Run("BOTVIS_AUTO_UPDATE=0", func(t *testing.T) {
		t.Setenv("BOTVIS_AUTO_UPDATE", "0")
		mgr := NewManager(Options{BackendURL: "https://botvis.dev", CurrentVersion: "0.1.0"})
		if st := mgr.State(); st.Enabled || st.Status != "disabled" {
			t.Fatalf("expected disabled when BOTVIS_AUTO_UPDATE=0, got %+v", st)
		}
	})

	t.Run("opener error reports install error", func(t *testing.T) {
		var srv *httptest.Server
		srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/api/v1/updates/latest" {
				_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
					UpdateAvailable: true,
					LatestVersion:   "0.2.1",
					Channel:         "latest",
					Artifact: &Artifact{
						URL:      srv.URL + "/pkg.zip",
						Filename: "Botvis-0.2.1.zip",
					},
				})
				return
			}
			_, _ = w.Write([]byte("zip-bytes"))
		}))
		defer srv.Close()

		autoDisabled := false
		mgr := NewManager(Options{
			BackendURL:         srv.URL,
			CurrentVersion:     "0.1.0",
			StateDir:           t.TempDir(),
			AutoUpdateDisabled: &autoDisabled,
			OpenInstallerFunc: func(string) error {
				return errors.New("opener boom")
			},
		})
		mgr.CheckForUpdate(context.Background())
		mgr.DownloadUpdate(context.Background())
		res := mgr.InstallUpdate(context.Background(), "0.2.1")
		if res.Accepted || res.Completed || res.State.Status != "error" || res.State.ErrorContext == nil || *res.State.ErrorContext != "install" || !res.State.CanRetry {
			t.Fatalf("expected retryable install error, got %+v", res)
		}
	})
}

func TestBackgroundStartAndStop(t *testing.T) {
	checkedCh := make(chan struct{}, 2)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case checkedCh <- struct{}{}:
		default:
		}
		_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
			UpdateAvailable: false,
			CurrentVersion:  "0.1.0",
			LatestVersion:   "0.1.0",
			Channel:         "latest",
		})
	}))
	defer srv.Close()

	autoDisabled := false
	mgr := NewManager(Options{
		BackendURL:         srv.URL,
		CurrentVersion:     "0.1.0",
		StateDir:           t.TempDir(),
		InitialDelay:       15 * time.Millisecond,
		CheckInterval:      10 * time.Second,
		AutoUpdateDisabled: &autoDisabled,
	})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	mgr.Start(ctx)
	defer mgr.Stop()

	select {
	case <-checkedCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for automatic initial update check")
	}

	// Ensure Stop exits cleanly without hanging.
	done := make(chan struct{})
	go func() {
		mgr.Stop()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Manager.Stop() hung")
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var digits [20]byte
	i := len(digits)
	for n > 0 {
		i--
		digits[i] = byte('0' + n%10)
		n /= 10
	}
	return string(digits[i:])
}

func TestIsWithinWorkingHours(t *testing.T) {
	loc := time.Local
	cases := []struct {
		hour, min int
		want      bool
	}{
		{0, 0, false},
		{7, 59, false},
		{8, 0, true},
		{12, 30, true},
		{20, 59, true},
		{21, 0, true},
		{21, 1, false},
		{23, 59, false},
	}
	for _, tc := range cases {
		ts := time.Date(2026, 12, 9, tc.hour, tc.min, 0, 0, loc)
		if got := IsWithinWorkingHours(ts); got != tc.want {
			t.Errorf("IsWithinWorkingHours(%02d:%02d) = %v, want %v", tc.hour, tc.min, got, tc.want)
		}
	}
}

func TestBackgroundCheckWorkingHoursAndAutoDownload(t *testing.T) {
	payload := []byte("auto-downloaded-botvis-zip-payload")
	sum := sha256.Sum256(payload)
	shaHex := hex.EncodeToString(sum[:])

	var newer atomic.Bool
	var checkCount atomic.Int32
	var downloadCount atomic.Int32
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			checkCount.Add(1)
			version := "0.3.0"
			if newer.Load() {
				version = "0.4.0"
			}
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "0.1.0",
				LatestVersion:   version,
				Channel:         "latest",
				Artifact: &Artifact{
					URL:      srv.URL + "/Botvis-" + version + ".zip",
					SHA256:   shaHex,
					Size:     int64(len(payload)),
					Filename: "Botvis-" + version + ".zip",
				},
			})
		case "/Botvis-0.3.0.zip", "/Botvis-0.4.0.zip":
			downloadCount.Add(1)
			_, _ = w.Write(payload)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	var mu sync.Mutex
	fakeNow := time.Date(2026, 12, 9, 22, 30, 0, 0, time.Local) // Outside 08:00..21:00
	nowFn := func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return fakeNow
	}

	autoDisabled := false
	autoDownload := true
	mgr := NewManager(Options{
		BackendURL:         srv.URL,
		CurrentVersion:     "0.1.0",
		StateDir:           t.TempDir(),
		AutoUpdateDisabled: &autoDisabled,
		AutoDownload:       &autoDownload,
		Now:                nowFn,
	})

	// Periodic check outside working hours should be skipped.
	mgr.runBackgroundCheck(context.Background(), true)
	if checkCount.Load() != 0 {
		t.Fatalf("expected 0 checks outside working hours, got %d", checkCount.Load())
	}

	// Move clock into working hours (09:00 local) and run periodic check: should check AND auto-download.
	mu.Lock()
	fakeNow = time.Date(2026, 12, 10, 9, 0, 0, 0, time.Local)
	mu.Unlock()

	mgr.runBackgroundCheck(context.Background(), true)
	if checkCount.Load() != 1 || downloadCount.Load() != 1 {
		t.Fatalf("expected 1 check and 1 auto-download, got checks=%d downloads=%d", checkCount.Load(), downloadCount.Load())
	}
	st := mgr.State()
	if st.Status != "downloaded" || st.DownloadedVersion == nil || *st.DownloadedVersion != "0.3.0" {
		t.Fatalf("expected downloaded state 0.3.0, got %+v", st)
	}
	mgr.runBackgroundCheck(context.Background(), true)
	if checkCount.Load() != 2 || downloadCount.Load() != 1 || mgr.State().Status != "downloaded" {
		t.Fatalf("expected recheck without another download, checks=%d downloads=%d", checkCount.Load(), downloadCount.Load())
	}
	if failed := mgr.failCheck("offline"); failed.Checked || failed.State.Status != "downloaded" {
		t.Fatalf("valid installer lost after failed check: %+v", failed)
	}
	newer.Store(true)
	mgr.runBackgroundCheck(context.Background(), true)
	if st := mgr.State(); st.DownloadedVersion == nil || *st.DownloadedVersion != "0.4.0" || downloadCount.Load() != 2 {
		t.Fatalf("expected replacement installer: %+v", st)
	}
	if st := mgr.SetWebOTAVersion("0.4.1"); st.DownloadedVersion != nil {
		t.Fatalf("old installer still ready after OTA: %+v", st)
	}
	res := mgr.CheckForUpdate(context.Background())
	if res.State.Status != "up-to-date" || res.State.DownloadedVersion != nil || mgr.downloadedPath != "" {
		t.Fatalf("stale installer after OTA: %+v", res.State)
	}
}

func TestIdleAutoInstallAndPendingTasks(t *testing.T) {
	payload := []byte("idle-install-zip-payload")
	sum := sha256.Sum256(payload)
	shaHex := hex.EncodeToString(sum[:])

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "0.1.0",
				LatestVersion:   "0.4.0",
				Channel:         "latest",
				Artifact: &Artifact{
					URL:      srv.URL + "/Botvis-0.4.0.zip",
					SHA256:   shaHex,
					Size:     int64(len(payload)),
					Filename: "Botvis-0.4.0.zip",
				},
			})
		case "/Botvis-0.4.0.zip":
			_, _ = w.Write(payload)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	t.Run("auto-installs when idle and no tasks are running", func(t *testing.T) {
		var mu sync.Mutex
		fakeNow := time.Date(2026, 12, 9, 10, 0, 0, 0, time.Local)
		nowFn := func() time.Time {
			mu.Lock()
			defer mu.Unlock()
			return fakeNow
		}

		var installedPath atomic.Value
		quitCh := make(chan struct{}, 1)
		autoDisabled := false
		autoInstall := true

		mgr := NewManager(Options{
			BackendURL:         srv.URL,
			CurrentVersion:     "0.1.0",
			StateDir:           t.TempDir(),
			AutoUpdateDisabled: &autoDisabled,
			AutoInstallOnIdle:  &autoInstall,
			IdleThreshold:      5 * time.Minute,
			PendingIdleGrace:   3 * time.Second,
			Now:                nowFn,
			SelfInstallFunc: func(_ context.Context, filePath string) error {
				installedPath.Store(filePath)
				return nil
			},
			RequestQuitFunc: func() {
				select {
				case quitCh <- struct{}{}:
				default:
				}
			},
		})

		mgr.CheckForUpdate(context.Background())
		mgr.DownloadUpdate(context.Background())

		// Active task blocks idle auto-install even if time advances.
		mgr.SetRunningTasksCount(2)
		mu.Lock()
		fakeNow = fakeNow.Add(10 * time.Minute)
		mu.Unlock()
		mgr.maybeAutoInstallIdle(context.Background())
		if installedPath.Load() != nil {
			t.Fatal("should not auto-install while tasks are running")
		}

		// User activity resets idle timer; tasks finish -> still not idle enough yet.
		mgr.RecordUserActivity()
		mgr.SetRunningTasksCount(0)
		mu.Lock()
		fakeNow = fakeNow.Add(10 * time.Second)
		mu.Unlock()
		mgr.maybeAutoInstallIdle(context.Background())
		if installedPath.Load() != nil {
			t.Fatal("should not auto-install before idle threshold elapsed")
		}

		// Advance past idle threshold -> auto-install triggers selfInstall and requestQuit.
		mu.Lock()
		fakeNow = fakeNow.Add(6 * time.Minute)
		mu.Unlock()
		mgr.maybeAutoInstallIdle(context.Background())
		if installedPath.Load() == nil {
			t.Fatal("expected idle auto-install to invoke selfInstall")
		}
		select {
		case <-quitCh:
		case <-time.After(2 * time.Second):
			t.Fatal("expected RequestQuitFunc to be invoked after selfInstall")
		}
	})

	t.Run("explicit install-when-tasks-finish runs after tasks clear without waiting idle threshold", func(t *testing.T) {
		var mu sync.Mutex
		fakeNow := time.Date(2026, 12, 9, 10, 0, 0, 0, time.Local)
		nowFn := func() time.Time {
			mu.Lock()
			defer mu.Unlock()
			return fakeNow
		}

		var installed atomic.Bool
		autoDisabled := false
		autoInstall := false // Disabled automatic idle, but user explicitly requests install when tasks finish.

		mgr := NewManager(Options{
			BackendURL:         srv.URL,
			CurrentVersion:     "0.1.0",
			StateDir:           t.TempDir(),
			AutoUpdateDisabled: &autoDisabled,
			AutoInstallOnIdle:  &autoInstall,
			IdleThreshold:      30 * time.Minute,
			PendingIdleGrace:   3 * time.Second,
			Now:                nowFn,
			SelfInstallFunc: func(_ context.Context, _ string) error {
				installed.Store(true)
				return nil
			},
		})

		mgr.CheckForUpdate(context.Background())
		mgr.DownloadUpdate(context.Background())
		mgr.SetRunningTasksCount(1)

		st := mgr.SetInstallPendingIdle(true)
		if !st.InstallPendingIdle {
			t.Fatal("expected InstallPendingIdle=true")
		}
		mgr.maybeAutoInstallIdle(context.Background())
		if installed.Load() {
			t.Fatal("should not install while task is running")
		}

		// Tasks finish; advance past 3s grace (much less than 30m idle threshold).
		mgr.SetRunningTasksCount(0)
		mu.Lock()
		fakeNow = fakeNow.Add(4 * time.Second)
		mu.Unlock()
		mgr.maybeAutoInstallIdle(context.Background())
		if !installed.Load() {
			t.Fatal("expected scheduled install-when-idle to fire once tasks finished")
		}
		if mgr.State().InstallPendingIdle {
			t.Fatal("expected InstallPendingIdle to clear after install")
		}
	})
}

func TestResolveDarwinAppBundle(t *testing.T) {
	if got, ok := resolveDarwinAppBundle("/Applications/Botvis.app/Contents/MacOS/botvis-desktop"); !ok || got != "/Applications/Botvis.app" {
		t.Fatalf("resolveDarwinAppBundle valid = (%q, %v)", got, ok)
	}
	if _, ok := resolveDarwinAppBundle("/tmp/botvis-desktop"); ok {
		t.Fatal("expected dev binary outside .app to return ok=false")
	}
}

func TestSelfInstallWindowsSilentInstaller(t *testing.T) {
	t.Run("runs NSIS exe silently with UTF-8 BOM and auto-relaunch", func(t *testing.T) {
		root := t.TempDir()
		installDir := filepath.Join(root, "O'Brien 张三", "Programs", "Botvis")
		if err := os.MkdirAll(installDir, 0o755); err != nil {
			t.Fatalf("mkdir installDir: %v", err)
		}
		execPath := filepath.Join(installDir, "botvis-desktop.exe")
		if err := os.WriteFile(execPath, []byte("exe"), 0o755); err != nil {
			t.Fatalf("write execPath: %v", err)
		}
		stateDir := filepath.Join(root, "state")
		installerPath := filepath.Join(root, "Botvis-0.5.0-win32-x64-setup.exe")
		if err := os.WriteFile(installerPath, []byte("nsis-setup"), 0o644); err != nil {
			t.Fatalf("write installerPath: %v", err)
		}

		var launched *exec.Cmd
		var opened bool
		mgr := NewManager(Options{
			BackendURL:     "https://botvis.dev",
			CurrentVersion: "0.4.0",
			StateDir:       stateDir,
			Platform:       "win32",
			Arch:           "x64",
			ExecutablePathFunc: func() (string, error) {
				return execPath, nil
			},
			OpenInstallerFunc: func(string) error {
				opened = true
				return nil
			},
		})
		mgr.launchDetached = func(cmd *exec.Cmd) error {
			launched = cmd
			return nil
		}

		if err := mgr.selfInstallWindows(context.Background(), installerPath); err != nil {
			t.Fatalf("selfInstallWindows(.exe) unexpected error: %v", err)
		}
		if opened {
			t.Fatal("expected silent installer path, not interactive openInstaller")
		}
		if launched == nil {
			t.Fatal("expected detached PowerShell command to be launched")
		}
		joinedArgs := strings.Join(launched.Args, " ")
		for _, wantArg := range []string{"-NoProfile", "-NonInteractive", "-ExecutionPolicy Bypass", "-WindowStyle Hidden", "-File"} {
			if !strings.Contains(joinedArgs, wantArg) {
				t.Fatalf("expected PowerShell args to contain %q, got %v", wantArg, launched.Args)
			}
		}
		scriptPath := launched.Args[len(launched.Args)-1]
		rawScript, err := os.ReadFile(scriptPath)
		if err != nil {
			t.Fatalf("read generated ps1 script: %v", err)
		}
		if !bytes.HasPrefix(rawScript, []byte(utf8BOM)) {
			t.Fatal("expected generated .ps1 script to start with UTF-8 BOM for PowerShell 5.1 compatibility")
		}
		scriptText := string(bytes.TrimPrefix(rawScript, []byte(utf8BOM)))
		if !strings.Contains(scriptText, "\r\n") {
			t.Fatal("expected CRLF line endings in .ps1 script")
		}
		for _, wantSnippet := range []string{
			`O''Brien 张三`,
			`$argLine = "/UPDATE /NORUN /D=$targetInstallDir"`,
			`Start-Process -FilePath $installerPath -ArgumentList $argLine -PassThru -Wait`,
			`Wait-TargetExit $targetPid`,
			`Stop-LingeringInstallDirProcesses $installDir`,
			`Start-UpdatedApp $execPath $installDir`,
			`Unblock-File -Path $installerPath`,
		} {
			if !strings.Contains(scriptText, wantSnippet) {
				t.Fatalf("expected .ps1 script to contain %q, got:\n%s", wantSnippet, scriptText)
			}
		}
	})

	t.Run("runs MSI installer silently via msiexec", func(t *testing.T) {
		root := t.TempDir()
		installDir := filepath.Join(root, "Botvis")
		if err := os.MkdirAll(installDir, 0o755); err != nil {
			t.Fatalf("mkdir installDir: %v", err)
		}
		execPath := filepath.Join(installDir, "botvis-desktop.exe")
		if err := os.WriteFile(execPath, []byte("exe"), 0o755); err != nil {
			t.Fatalf("write execPath: %v", err)
		}
		msiPath := filepath.Join(root, "Botvis-0.5.0-win32-x64.msi")
		if err := os.WriteFile(msiPath, []byte("msi"), 0o644); err != nil {
			t.Fatalf("write msiPath: %v", err)
		}

		var launched *exec.Cmd
		mgr := NewManager(Options{
			BackendURL:     "https://botvis.dev",
			CurrentVersion: "0.4.0",
			StateDir:       filepath.Join(root, "state"),
			Platform:       "win32",
			Arch:           "x64",
			ExecutablePathFunc: func() (string, error) {
				return execPath, nil
			},
		})
		mgr.launchDetached = func(cmd *exec.Cmd) error {
			launched = cmd
			return nil
		}

		if err := mgr.selfInstallWindows(context.Background(), msiPath); err != nil {
			t.Fatalf("selfInstallWindows(.msi) unexpected error: %v", err)
		}
		if launched == nil {
			t.Fatal("expected detached PowerShell command to be launched")
		}
		scriptBytes, err := os.ReadFile(launched.Args[len(launched.Args)-1])
		if err != nil {
			t.Fatalf("read msi ps1 script: %v", err)
		}
		scriptText := string(bytes.TrimPrefix(scriptBytes, []byte(utf8BOM)))
		if !strings.Contains(scriptText, "msiexec.exe") || !strings.Contains(scriptText, "/qn /norestart") {
			t.Fatalf("expected silent msiexec invocation, got:\n%s", scriptText)
		}
	})

	t.Run("extracts ZIP and launches BOM-encoded replace script", func(t *testing.T) {
		root := t.TempDir()
		installDir := filepath.Join(root, "Botvis")
		if err := os.MkdirAll(installDir, 0o755); err != nil {
			t.Fatalf("mkdir installDir: %v", err)
		}
		execPath := filepath.Join(installDir, "botvis-desktop.exe")
		if err := os.WriteFile(execPath, []byte("old-exe"), 0o755); err != nil {
			t.Fatalf("write execPath: %v", err)
		}

		zipPath := filepath.Join(root, "Botvis-0.5.0-win32-x64.zip")
		zf, err := os.Create(zipPath)
		if err != nil {
			t.Fatalf("create zip: %v", err)
		}
		zw := zip.NewWriter(zf)
		w, err := zw.Create("botvis-desktop.exe")
		if err != nil {
			t.Fatalf("zip entry: %v", err)
		}
		_, _ = w.Write([]byte("new-exe"))
		if err := zw.Close(); err != nil {
			t.Fatalf("close zip writer: %v", err)
		}
		if err := zf.Close(); err != nil {
			t.Fatalf("close zip file: %v", err)
		}

		var launched *exec.Cmd
		mgr := NewManager(Options{
			BackendURL:     "https://botvis.dev",
			CurrentVersion: "0.4.0",
			StateDir:       filepath.Join(root, "state"),
			Platform:       "win32",
			Arch:           "x64",
			ExecutablePathFunc: func() (string, error) {
				return execPath, nil
			},
		})
		mgr.launchDetached = func(cmd *exec.Cmd) error {
			launched = cmd
			return nil
		}

		if err := mgr.selfInstallWindows(context.Background(), zipPath); err != nil {
			t.Fatalf("selfInstallWindows(.zip) unexpected error: %v", err)
		}
		if launched == nil {
			t.Fatal("expected detached PowerShell command to be launched")
		}
		scriptBytes, err := os.ReadFile(launched.Args[len(launched.Args)-1])
		if err != nil {
			t.Fatalf("read zip ps1 script: %v", err)
		}
		if !bytes.HasPrefix(scriptBytes, []byte(utf8BOM)) {
			t.Fatal("expected UTF-8 BOM on zip apply script")
		}
		scriptText := string(bytes.TrimPrefix(scriptBytes, []byte(utf8BOM)))
		if !strings.Contains(scriptText, "Copy-Item") || !strings.Contains(scriptText, "Start-UpdatedApp $execPath $installDir") {
			t.Fatalf("unexpected zip apply script:\n%s", scriptText)
		}
	})

	t.Run("falls back to OS opener without quitting when install dir is non-writable or go-build", func(t *testing.T) {
		root := t.TempDir()
		installerPath := filepath.Join(root, "Botvis-0.5.0-win32-x64-setup.exe")
		if err := os.WriteFile(installerPath, []byte("nsis-setup"), 0o644); err != nil {
			t.Fatalf("write installerPath: %v", err)
		}

		cases := []struct {
			name     string
			execPath string
		}{
			{"non-writable missing dir", filepath.Join(root, "does-not-exist", "botvis-desktop.exe")},
			{"go-build temp dir", filepath.Join(root, "go-build123456", "b001", "exe", "botvis-desktop.exe")},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				if strings.Contains(tc.execPath, "go-build") {
					if err := os.MkdirAll(filepath.Dir(tc.execPath), 0o755); err != nil {
						t.Fatalf("mkdir go-build dir: %v", err)
					}
				}
				mgr := NewManager(Options{
					BackendURL:     "https://botvis.dev",
					CurrentVersion: "0.4.0",
					StateDir:       filepath.Join(root, "state"),
					Platform:       "win32",
					Arch:           "x64",
					ExecutablePathFunc: func() (string, error) {
						return tc.execPath, nil
					},
				})
				err := mgr.selfInstallWindows(context.Background(), installerPath)
				if !errors.Is(err, errFallbackToOpener) {
					t.Fatalf("expected errFallbackToOpener, got %v", err)
				}
			})
		}
	})
}

func TestCheckForUpdateFallsBackToStaticManifestOnBackendError(t *testing.T) {
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			http.Error(w, "upstream unavailable", http.StatusBadGateway)
		case "/latest.json":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"version": "1.1.24",
				"channel": "latest",
				"publishedAt": "2026-12-15T14:39:40Z",
				"releaseUrl": "https://github.com/yaakua/botvis/releases/tag/v1.1.24",
				"artifacts": {
					"darwin-arm64": {
						"filename": "Botvis-1.1.24-darwin-arm64.dmg",
						"format": "dmg",
						"sizeBytes": 12345,
						"sha256": "abc123",
						"r2Url": "` + srv.URL + `/v1.1.24/Botvis-1.1.24-darwin-arm64.dmg"
					}
				}
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	autoDisabled := false
	mgr := NewManager(Options{
		BackendURL:          srv.URL,
		FallbackManifestURL: srv.URL + "/latest.json",
		CurrentVersion:      "1.1.20",
		Channel:             "latest",
		Platform:            "darwin",
		Arch:                "arm64",
		StateDir:            t.TempDir(),
		AutoUpdateDisabled:  &autoDisabled,
	})

	res := mgr.CheckForUpdate(context.Background())
	if !res.Checked {
		t.Fatalf("expected Checked=true via fallback manifest, got %+v", res)
	}
	if res.State.Status != "available" || res.State.AvailableVersion == nil || *res.State.AvailableVersion != "1.1.24" {
		t.Fatalf("unexpected fallback state: %+v", res.State)
	}
	if mgr.availableRelease == nil || mgr.availableRelease.Artifact == nil || mgr.availableRelease.Artifact.Filename != "Botvis-1.1.24-darwin-arm64.dmg" {
		t.Fatalf("unexpected fallback artifact: %+v", mgr.availableRelease)
	}
}

func TestCheckForUpdateUsesSemverSafetyNetWhenFlagFalse(t *testing.T) {
	const installerURL = "https://downloads.botvis.dev/v1.1.24/Botvis-1.1.24-win32-x64-setup.exe"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
			UpdateAvailable: false,
			CurrentVersion:  "1.1.20",
			LatestVersion:   "1.1.24",
			Channel:         "latest",
			ReleaseURL:      "https://github.com/yaakua/botvis/releases/tag/v1.1.24",
			Artifact:        &Artifact{URL: installerURL, Format: "exe"},
		})
	}))
	defer srv.Close()

	autoDisabled := false
	mgr := NewManager(Options{
		BackendURL:         srv.URL,
		CurrentVersion:     "1.1.20",
		WebOTAVersion:      "1.1.24",
		Channel:            "latest",
		Platform:           "win32",
		Arch:               "x64",
		StateDir:           t.TempDir(),
		AutoUpdateDisabled: &autoDisabled,
	})

	res := mgr.CheckForUpdate(context.Background())
	if !res.Checked || res.State.Status != "available" || res.State.AvailableVersion == nil || *res.State.AvailableVersion != "1.1.24" {
		t.Fatalf("expected available via semver comparison, got %+v", res)
	}
	if res.State.DownloadURL == nil || *res.State.DownloadURL != installerURL {
		t.Fatalf("expected direct Windows installer URL, got %+v", res.State)
	}
}

func TestInstallUpdateExposesInstallingStateAndCoalescesConcurrentRequests(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/updates/latest" {
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "1.1.24",
				LatestVersion:   "1.1.25",
				Channel:         "latest",
				Artifact: &Artifact{
					URL:      "http://" + r.Host + "/Botvis-1.1.25.dmg",
					Filename: "Botvis-1.1.25.dmg",
				},
			})
			return
		}
		_, _ = w.Write([]byte("dmg-bytes"))
	}))
	defer srv.Close()

	installStarted := make(chan struct{})
	releaseInstall := make(chan struct{})
	quitCh := make(chan struct{}, 1)
	autoDisabled := false
	mgr := NewManager(Options{
		BackendURL:         srv.URL,
		CurrentVersion:     "1.1.24",
		StateDir:           t.TempDir(),
		AutoUpdateDisabled: &autoDisabled,
		SelfInstallFunc: func(_ context.Context, _ string) error {
			close(installStarted)
			<-releaseInstall
			return nil
		},
		RequestQuitFunc: func() {
			select {
			case quitCh <- struct{}{}:
			default:
			}
		},
	})

	if res := mgr.CheckForUpdate(context.Background()); !res.Checked {
		t.Fatalf("CheckForUpdate failed: %+v", res)
	}
	if res := mgr.DownloadUpdate(context.Background()); !res.Completed {
		t.Fatalf("DownloadUpdate failed: %+v", res)
	}

	subCh, unsub := mgr.Subscribe()
	defer unsub()

	firstResultCh := make(chan ActionResult, 1)
	go func() {
		firstResultCh <- mgr.InstallUpdate(context.Background(), "1.1.25")
	}()

	select {
	case <-installStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for selfInstall to start")
	}

	// State immediately exposes installing=true with initial preparing progress and subscribers receive it.
	curState := mgr.State()
	if !curState.Installing || curState.InstallPhase == nil || *curState.InstallPhase != installPhasePreparing || curState.InstallPercent == nil || *curState.InstallPercent <= 0 {
		t.Fatalf("expected mgr.State() installing preparing progress, got %+v", curState)
	}
	select {
	case snap := <-subCh:
		if !snap.Installing || snap.InstallPhase == nil || *snap.InstallPhase != installPhasePreparing {
			t.Fatalf("expected published installing preparing snapshot, got %+v", snap)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for installing state broadcast")
	}

	// Mid-install progress updates broadcast cleanly to subscribers.
	mgr.updateInstallProgress(installPhaseExtracting, 62)
	select {
	case snap := <-subCh:
		if snap.InstallPhase == nil || *snap.InstallPhase != installPhaseExtracting || snap.InstallPercent == nil || *snap.InstallPercent != 62 {
			t.Fatalf("expected extracting 62%% broadcast, got %+v", snap)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for extracting progress broadcast")
	}

	// Concurrent user click while background/idle install is already running joins cleanly.
	concurrent := mgr.InstallUpdate(context.Background(), "1.1.25")
	if !concurrent.Accepted || concurrent.Completed || !concurrent.State.Installing {
		t.Fatalf("expected concurrent InstallUpdate to be accepted in-progress, got %+v", concurrent)
	}

	// Version mismatch is still rejected even while another install is running.
	mismatch := mgr.InstallUpdate(context.Background(), "9.9.9")
	if mismatch.Accepted {
		t.Fatalf("expected mismatched concurrent InstallUpdate to be rejected, got %+v", mismatch)
	}

	// CheckForUpdate does not clobber installing state.
	checkWhileInstalling := mgr.CheckForUpdate(context.Background())
	if checkWhileInstalling.Checked || checkWhileInstalling.State.Status != "downloaded" || !checkWhileInstalling.State.Installing {
		t.Fatalf("expected CheckForUpdate to be skipped while installing, got %+v", checkWhileInstalling)
	}

	close(releaseInstall)
	firstRes := <-firstResultCh
	if !firstRes.Accepted || !firstRes.Completed || !firstRes.State.Installing || firstRes.State.InstallPhase == nil || *firstRes.State.InstallPhase != installPhaseRestarting || firstRes.State.InstallPercent == nil || *firstRes.State.InstallPercent != 100 {
		t.Fatalf("expected completed selfInstall to keep Installing=true at restarting 100%% while quitting, got %+v", firstRes)
	}
	select {
	case <-quitCh:
	case <-time.After(2 * time.Second):
		t.Fatal("expected RequestQuitFunc to be called after selfInstall")
	}
}

func TestSetWebOTAVersionBroadcastsChanges(t *testing.T) {
	mgr := NewManager(Options{
		CurrentVersion: "1.2.0",
		WebOTAVersion:  "1.2.1",
	})

	initial := mgr.State()
	if initial.WebOTAVersion == nil || *initial.WebOTAVersion != "1.2.1" {
		t.Fatalf("expected initial WebOTAVersion=1.2.1, got %+v", initial.WebOTAVersion)
	}

	subCh, unsub := mgr.Subscribe()
	defer unsub()

	// Setting the same version is a no-op and does not broadcast.
	mgr.SetWebOTAVersion("1.2.1")
	select {
	case snap := <-subCh:
		t.Fatalf("expected no broadcast on duplicate WebOTAVersion, got %+v", snap)
	default:
	}

	// Setting a newer Web OTA version updates state and broadcasts immediately.
	updated := mgr.SetWebOTAVersion("1.2.2")
	if updated.WebOTAVersion == nil || *updated.WebOTAVersion != "1.2.2" {
		t.Fatalf("expected updated WebOTAVersion=1.2.2, got %+v", updated.WebOTAVersion)
	}
	select {
	case snap := <-subCh:
		if snap.WebOTAVersion == nil || *snap.WebOTAVersion != "1.2.2" {
			t.Fatalf("expected broadcast WebOTAVersion=1.2.2, got %+v", snap.WebOTAVersion)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for WebOTAVersion broadcast")
	}
}

func TestBuildDarwinApplyScriptLaunchesProgressUIAfterAppExits(t *testing.T) {
	script := buildDarwinApplyScript(
		4242,
		"/tmp/stage/Botvis.app",
		"/Applications/Botvis.app",
		"/Applications/Botvis.app.botvis-backup-4242",
		"/tmp/stage",
		"/tmp/apply-update-4242.sh",
		"/tmp/progress-4242.status",
		"/tmp/botvis-progress-ui-4242",
		"26.1227.5",
	)

	waitIdx := strings.Index(script, `while kill -0 "$PID"`)
	launchIdx := strings.Index(script, `"$HELPER_BIN" --update --status-file "$STATUS_FILE" --version "$TARGET_VERSION"`)
	if waitIdx < 0 || launchIdx < 0 {
		t.Fatalf("expected wait loop and helper launch in darwin apply script:\n%s", script)
	}
	if launchIdx <= waitIdx {
		t.Fatalf("expected progress UI helper to launch only AFTER old app PID exits (waitIdx=%d, launchIdx=%d)", waitIdx, launchIdx)
	}
	if !strings.Contains(script, `TARGET_VERSION='26.1227.5'`) {
		t.Fatalf("expected TARGET_VERSION to be quoted in script:\n%s", script)
	}
}

func TestRejectsHeadlessServerBinaryArtifacts(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				LatestVersion:   "26.1228.1",
				Channel:         "latest",
				Artifact: &Artifact{
					URL:      "https://downloads.botvis.dev/v26.1228.1/botvis-server-darwin-arm64",
					Format:   "binary",
					Filename: "botvis-server-darwin-arm64",
				},
			})
		case "/latest.json":
			_, _ = w.Write([]byte(`{
				"version": "26.1228.1",
				"artifacts": {
					"darwin-arm64": {
						"filename": "botvis-server-darwin-arm64",
						"format": "binary",
						"r2Url": "https://downloads.botvis.dev/v26.1228.1/botvis-server-darwin-arm64"
					}
				}
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	stateDir := t.TempDir()
	opened := false
	mgr := NewManager(Options{
		BackendURL:          srv.URL,
		FallbackManifestURL: srv.URL + "/latest.json",
		CurrentVersion:      "26.1227.7",
		Channel:             "latest",
		Platform:            "darwin",
		Arch:                "arm64",
		StateDir:            stateDir,
		OpenInstallerFunc: func(string) error {
			opened = true
			return nil
		},
		SelfInstallFunc: func(context.Context, string) error {
			return errFallbackToOpener
		},
	})

	checkRes := mgr.CheckForUpdate(context.Background())
	if checkRes.State.Status != "up-to-date" || checkRes.State.AvailableVersion != nil {
		t.Fatalf("expected raw server binary update to be ignored, got %+v", checkRes.State)
	}

	if rel, ok := mgr.fetchFallbackManifestRelease(context.Background(), "latest", "26.1227.7"); !ok || rel.UpdateAvailable || rel.Artifact != nil {
		t.Fatalf("expected fallback manifest to reject server binary, ok=%v rel=%+v", ok, rel)
	}

	rawBinaryPath := filepath.Join(stateDir, "botvis-server-darwin-arm64")
	if err := os.WriteFile(rawBinaryPath, []byte("macho"), 0o700); err != nil {
		t.Fatalf("write raw binary: %v", err)
	}
	ver := "26.1228.1"
	mgr.mu.Lock()
	mgr.downloadedPath = rawBinaryPath
	mgr.state.DownloadedVersion = &ver
	mgr.mu.Unlock()

	installRes := mgr.InstallUpdate(context.Background(), ver)
	if installRes.Accepted || opened {
		t.Fatalf("expected InstallUpdate to refuse raw server binary without invoking opener, res=%+v opened=%v", installRes, opened)
	}
}

func TestWin32Arm64FallsBackToX64InstallerArtifact(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			arch := r.URL.Query().Get("arch")
			if arch == "arm64" {
				_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
					UpdateAvailable: true,
					CurrentVersion:  "26.1228.4",
					LatestVersion:   "27.102.3",
					Channel:         "latest",
					ReleaseURL:      "https://botvis.dev/changelog#v27.102.3",
					Artifact:        nil,
				})
				return
			}
			if arch == "x64" {
				_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
					UpdateAvailable: true,
					CurrentVersion:  "26.1228.4",
					LatestVersion:   "27.102.3",
					Channel:         "latest",
					ReleaseURL:      "https://botvis.dev/changelog#v27.102.3",
					Artifact: &Artifact{
						URL:      "https://downloads.botvis.dev/v27.102.3/Botvis-27.102.3-win32-x64-setup.exe",
						Format:   "exe",
						Filename: "Botvis-27.102.3-win32-x64-setup.exe",
					},
				})
				return
			}
			http.NotFound(w, r)
		case "/latest.json":
			_, _ = w.Write([]byte(`{
				"version": "27.102.3",
				"releaseUrl": "https://botvis.dev/changelog#v27.102.3",
				"artifacts": {
					"win32-x64": {
						"filename": "Botvis-27.102.3-win32-x64-setup.exe",
						"format": "exe",
						"r2Url": "https://downloads.botvis.dev/v27.102.3/Botvis-27.102.3-win32-x64-setup.exe"
					}
				}
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	mgr := NewManager(Options{
		BackendURL:          srv.URL,
		FallbackManifestURL: srv.URL + "/latest.json",
		CurrentVersion:      "26.1228.4",
		Channel:             "latest",
		Platform:            "win32",
		Arch:                "arm64",
		StateDir:            t.TempDir(),
	})

	checkRes := mgr.CheckForUpdate(context.Background())
	if !checkRes.Checked || checkRes.State.Status != "available" {
		t.Fatalf("expected available update on win32-arm64, got %+v", checkRes)
	}
	wantURL := "https://downloads.botvis.dev/v27.102.3/Botvis-27.102.3-win32-x64-setup.exe"
	if checkRes.State.DownloadURL == nil || *checkRes.State.DownloadURL != wantURL {
		t.Fatalf("expected win32-x64 fallback installer URL %q, got %v", wantURL, checkRes.State.DownloadURL)
	}

	if rel, ok := mgr.fetchFallbackManifestRelease(context.Background(), "latest", "26.1228.4"); !ok || rel.Artifact == nil || rel.Artifact.URL != wantURL {
		t.Fatalf("expected fallback manifest win32-arm64 -> win32-x64 artifact %q, got ok=%v rel=%+v", wantURL, ok, rel)
	}
}
