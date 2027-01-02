package updater

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCanSelfInstallDetection(t *testing.T) {
	tmpDir := t.TempDir()
	darwinBundleExec := filepath.Join(tmpDir, "Botvis.app", "Contents", "MacOS", "Botvis")
	if err := os.MkdirAll(filepath.Dir(darwinBundleExec), 0o755); err != nil {
		t.Fatalf("mkdir darwin bundle: %v", err)
	}
	if err := os.WriteFile(darwinBundleExec, []byte("bin"), 0o755); err != nil {
		t.Fatalf("write darwin binary: %v", err)
	}

	mgrDarwinOK := NewManager(Options{
		BackendURL:         "https://botvis.dev",
		CurrentVersion:     "26.1230.1",
		Platform:           "darwin",
		Arch:               "arm64",
		ExecutablePathFunc: func() (string, error) { return darwinBundleExec, nil },
	})
	if ok, reason := mgrDarwinOK.CanSelfInstall(); !ok || reason != "" {
		t.Fatalf("expected darwin app bundle to support self-install, got ok=%v reason=%q", ok, reason)
	}

	mgrDarwinDev := NewManager(Options{
		BackendURL:         "https://botvis.dev",
		CurrentVersion:     "26.1230.1",
		Platform:           "darwin",
		Arch:               "arm64",
		ExecutablePathFunc: func() (string, error) { return filepath.Join(tmpDir, "botvis-desktop"), nil },
	})
	if ok, reason := mgrDarwinDev.CanSelfInstall(); ok || reason != "not-app-bundle" {
		t.Fatalf("expected non-bundle darwin to report not-app-bundle, got ok=%v reason=%q", ok, reason)
	}

	mgrWinDev := NewManager(Options{
		BackendURL:         "https://botvis.dev",
		CurrentVersion:     "26.1230.1",
		Platform:           "windows",
		Arch:               "amd64",
		ExecutablePathFunc: func() (string, error) { return filepath.Join(tmpDir, "go-build123", "exe", "botvis.exe"), nil },
	})
	if ok, reason := mgrWinDev.CanSelfInstall(); ok || reason != "dev-build" {
		t.Fatalf("expected go-build windows binary to report dev-build, got ok=%v reason=%q", ok, reason)
	}

	winInstallDir := t.TempDir()
	mgrWinInstalled := NewManager(Options{
		BackendURL:         "https://botvis.dev",
		CurrentVersion:     "26.1230.1",
		Platform:           "win32",
		ExecutablePathFunc: func() (string, error) { return filepath.Join(winInstallDir, "Botvis.exe"), nil },
	})
	if ok, reason := mgrWinInstalled.CanSelfInstall(); !ok || reason != "" {
		t.Fatalf("expected Windows installation to support self-install, got ok=%v reason=%q", ok, reason)
	}
}

func TestBeginDownloadAndBeginInstallAsync(t *testing.T) {
	payload := []byte("fake-botvis-update-zip-bytes")
	sum := sha256.Sum256(payload)
	hexSum := hex.EncodeToString(sum[:])

	var serverURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "26.1230.1",
				LatestVersion:   "26.1230.2",
				Channel:         "latest",
				Artifact: &Artifact{
					URL:      serverURL + "/download/Botvis-26.1230.2.zip",
					SHA256:   hexSum,
					Size:     int64(len(payload)),
					Format:   "zip",
					Filename: "Botvis-26.1230.2.zip",
				},
			})
		case "/download/Botvis-26.1230.2.zip":
			w.Header().Set("Content-Length", "28")
			_, _ = w.Write(payload)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	serverURL = srv.URL

	installedCh := make(chan string, 1)
	quitCh := make(chan struct{}, 1)
	autoDownload := false
	mgr := NewManager(Options{
		BackendURL:     srv.URL,
		CurrentVersion: "26.1230.1",
		StateDir:       t.TempDir(),
		Platform:       "darwin",
		Arch:           "arm64",
		HTTPClient:     srv.Client(),
		AutoDownload:   &autoDownload,
		SelfInstallFunc: func(_ context.Context, filePath string) error {
			installedCh <- filePath
			return nil
		},
		RequestQuitFunc: func() {
			quitCh <- struct{}{}
		},
	})

	checkRes := mgr.CheckForUpdate(context.Background())
	if !checkRes.Checked || checkRes.State.Status != "available" {
		t.Fatalf("expected available update, got %+v", checkRes)
	}

	dlRes := mgr.BeginDownload(context.Background())
	if !dlRes.Accepted {
		t.Fatalf("expected BeginDownload accepted, got %+v", dlRes)
	}

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		st := mgr.State()
		if st.Status == "downloaded" && st.DownloadedVersion != nil && *st.DownloadedVersion == "26.1230.2" {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if st := mgr.State(); st.Status != "downloaded" {
		t.Fatalf("expected downloaded state, got %+v", st)
	}

	instRes := mgr.BeginInstall(context.Background(), "26.1230.2", false)
	if !instRes.Accepted {
		t.Fatalf("expected BeginInstall accepted, got %+v", instRes)
	}

	select {
	case p := <-installedCh:
		if filepath.Base(p) != "Botvis-26.1230.2.zip" {
			t.Fatalf("unexpected installed file: %s", p)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for async selfInstall")
	}

	select {
	case <-quitCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for RequestQuitFunc")
	}
}
