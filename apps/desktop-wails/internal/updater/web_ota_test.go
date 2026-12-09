package updater

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func buildTestTarGz(t *testing.T, files map[string]string) ([]byte, string) {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for name, content := range files {
		hdr := &tar.Header{
			Name: name,
			Mode: 0o644,
			Size: int64(len(content)),
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	data := buf.Bytes()
	sum := sha256.Sum256(data)
	return data, hex.EncodeToString(sum[:])
}

func TestWebOTACheckApplyAndShellVersionGuard(t *testing.T) {
	archiveBytes, archiveSHA := buildTestTarGz(t, map[string]string{
		"index.html":        "<!doctype html><html><body>OTA 1.1.3-ota.1</body></html>",
		"assets/app.bundle": "console.log('ota');",
	})

	var ts *httptest.Server
	ts = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/manifest.json":
			_ = json.NewEncoder(w).Encode(WebOTAManifest{
				Version:         "1.1.3-ota.1",
				Channel:         "latest",
				MinShellVersion: "1.1.3",
				URL:             ts.URL + "/web-dist.tar.gz",
				SHA256:          archiveSHA,
			})
		case "/web-dist.tar.gz":
			w.Header().Set("Content-Type", "application/gzip")
			_, _ = w.Write(archiveBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	baseDir := t.TempDir()
	mgr := &WebOTAManager{
		BaseDir:      baseDir,
		ShellVersion: "1.1.3",
		Channel:      "latest",
		ManifestURL:  ts.URL + "/manifest.json",
		HTTPClient:   ts.Client(),
	}

	applied, ver, err := mgr.CheckAndApply(context.Background())
	if err != nil {
		t.Fatalf("CheckAndApply failed: %v", err)
	}
	if !applied || ver != "1.1.3-ota.1" {
		t.Fatalf("expected applied=true ver=1.1.3-ota.1, got applied=%v ver=%q", applied, ver)
	}

	activeDir := ResolveActiveWebOTADir(baseDir, "1.1.3")
	if activeDir == "" {
		t.Fatal("expected active OTA dir for shell 1.1.3")
	}
	htmlBytes, err := os.ReadFile(filepath.Join(activeDir, "index.html"))
	if err != nil || !bytes.Contains(htmlBytes, []byte("OTA 1.1.3-ota.1")) {
		t.Fatalf("unexpected staged index.html: err=%v body=%q", err, string(htmlBytes))
	}

	// Re-checking the same manifest is a no-op.
	appliedAgain, _, err := mgr.CheckAndApply(context.Background())
	if err != nil || appliedAgain {
		t.Fatalf("expected idempotent no-op on recheck, got applied=%v err=%v", appliedAgain, err)
	}

	// Upgrading the native shell invalidates the older shell's staged OTA automatically.
	if got := ResolveActiveWebOTADir(baseDir, "1.2.0"); got != "" {
		t.Fatalf("expected empty OTA dir for upgraded shell 1.2.0, got %q", got)
	}
}
