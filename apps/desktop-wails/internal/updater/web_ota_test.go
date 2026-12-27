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

	activeMeta := ResolveActiveWebOTA(baseDir, "1.1.3")
	if activeMeta == nil || activeMeta.Version != "1.1.3-ota.1" || activeMeta.Dir != activeDir {
		t.Fatalf("unexpected ResolveActiveWebOTA result: %+v", activeMeta)
	}

	// Upgrading the native shell invalidates the older shell's staged OTA automatically.
	if got := ResolveActiveWebOTADir(baseDir, "1.2.0"); got != "" {
		t.Fatalf("expected empty OTA dir for upgraded shell 1.2.0, got %q", got)
	}
	if got := ResolveActiveWebOTA(baseDir, "1.2.0"); got != nil {
		t.Fatalf("expected nil ResolveActiveWebOTA for upgraded shell 1.2.0, got %+v", got)
	}

	// A newer native shell must not downgrade its bundled UI to an OTA from an older base release.
	newerMgr := &WebOTAManager{
		BaseDir:      baseDir,
		ShellVersion: "1.2.0",
		Channel:      "latest",
		ManifestURL:  ts.URL + "/manifest.json",
		HTTPClient:   ts.Client(),
	}
	downgraded, downgradedVer, err := newerMgr.CheckAndApply(context.Background())
	if err != nil {
		t.Fatalf("newer shell CheckAndApply failed: %v", err)
	}
	if downgraded || downgradedVer != "" {
		t.Fatalf("expected newer shell 1.2.0 to skip older OTA 1.1.3-ota.1, got applied=%v ver=%q", downgraded, downgradedVer)
	}
	if got := ResolveActiveWebOTADir(baseDir, "1.2.0"); got != "" {
		t.Fatalf("expected no staged OTA dir for shell 1.2.0 after skipping older manifest, got %q", got)
	}
}

func TestWebOTALegacyShellUpgradesToCalverAndNeverDowngrades(t *testing.T) {
	archiveBytes, archiveSHA := buildTestTarGz(t, map[string]string{
		"index.html": "<!doctype html><html><body>OTA 26.1227.1</body></html>",
	})

	var manifestVersion string
	var ts *httptest.Server
	ts = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/manifest.json":
			_ = json.NewEncoder(w).Encode(WebOTAManifest{
				Version:         manifestVersion,
				Channel:         "latest",
				MinShellVersion: "2.0.0",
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

	// Legacy 2.0.12 shell smoothly applies a CalVer 26.1227.1 Web OTA.
	manifestVersion = "26.1227.1"
	legacyBaseDir := t.TempDir()
	legacyMgr := &WebOTAManager{
		BaseDir:      legacyBaseDir,
		ShellVersion: "2.0.12",
		Channel:      "latest",
		ManifestURL:  ts.URL + "/manifest.json",
		HTTPClient:   ts.Client(),
	}
	applied, ver, err := legacyMgr.CheckAndApply(context.Background())
	if err != nil || !applied || ver != "26.1227.1" {
		t.Fatalf("expected legacy shell 2.0.12 to apply CalVer OTA 26.1227.1, got applied=%v ver=%q err=%v", applied, ver, err)
	}

	// CalVer 26.1227.1 shell never downgrades to a legacy 2.0.12 OTA manifest.
	manifestVersion = "2.0.12"
	calverBaseDir := t.TempDir()
	calverMgr := &WebOTAManager{
		BaseDir:      calverBaseDir,
		ShellVersion: "26.1227.1",
		Channel:      "latest",
		ManifestURL:  ts.URL + "/manifest.json",
		HTTPClient:   ts.Client(),
	}
	downgraded, downgradedVer, err := calverMgr.CheckAndApply(context.Background())
	if err != nil || downgraded || downgradedVer != "" {
		t.Fatalf("expected CalVer shell 26.1227.1 to skip legacy OTA 2.0.12, got applied=%v ver=%q err=%v", downgraded, downgradedVer, err)
	}
}

func TestDesktopServerOTACheckApplyLinkAndAtomicFailure(t *testing.T) {
	webBytes, webSHA := buildTestTarGz(t, map[string]string{
		"index.html": "<!doctype html><html><body>Web 26.1227.5</body></html>",
	})
	serverBytes, serverSHA := buildTestTarGz(t, map[string]string{
		"bin.mjs":       "console.log('server-ota-26.1227.5');\n",
		"chunk-abc.mjs": "export const version = '26.1227.5';\n",
	})

	serveBadServerSHA := false
	var ts *httptest.Server
	ts = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/manifest.json":
			sha := serverSHA
			if serveBadServerSHA {
				sha = "0000000000000000000000000000000000000000000000000000000000000000"
			}
			_ = json.NewEncoder(w).Encode(WebOTAManifest{
				Version:         "26.1227.5",
				Channel:         "latest",
				MinShellVersion: "26.1227.1",
				URL:             ts.URL + "/web-dist.tar.gz",
				SHA256:          webSHA,
				ServerURL:       ts.URL + "/server-dist.tar.gz",
				ServerSHA256:    sha,
			})
		case "/web-dist.tar.gz":
			_, _ = w.Write(webBytes)
		case "/server-dist.tar.gz":
			_, _ = w.Write(serverBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	// 1. Atomic failure: corrupt server SHA leaves neither server nor web pointer flipped.
	serveBadServerSHA = true
	badBaseDir := t.TempDir()
	badMgr := &WebOTAManager{
		BaseDir:      badBaseDir,
		ShellVersion: "26.1227.1",
		Channel:      "latest",
		ManifestURL:  ts.URL + "/manifest.json",
		HTTPClient:   ts.Client(),
	}
	if _, err := badMgr.CheckAndApplyBundle(context.Background()); err == nil {
		t.Fatal("expected CheckAndApplyBundle to fail on server sha256 mismatch")
	}
	if got := ResolveActiveWebOTA(badBaseDir, "26.1227.1"); got != nil {
		t.Fatalf("expected no web OTA pointer after server verification failure, got %+v", got)
	}
	if got := ResolveActiveServerOTA(badBaseDir, "26.1227.1"); got != nil {
		t.Fatalf("expected no server OTA pointer after server verification failure, got %+v", got)
	}

	// 2. Valid combined Web + Server OTA stages both, writes ESM package.json, and links node_modules.
	serveBadServerSHA = false
	baseDir := t.TempDir()
	mgr := &WebOTAManager{
		BaseDir:      baseDir,
		ShellVersion: "26.1227.1",
		Channel:      "latest",
		ManifestURL:  ts.URL + "/manifest.json",
		HTTPClient:   ts.Client(),
	}
	res, err := mgr.CheckAndApplyBundle(context.Background())
	if err != nil {
		t.Fatalf("CheckAndApplyBundle failed: %v", err)
	}
	if !res.WebApplied || !res.ServerApplied || res.Version != "26.1227.5" {
		t.Fatalf("unexpected DesktopOTAResult: %+v", res)
	}

	activeSrv := ResolveActiveServerOTA(baseDir, "26.1227.1")
	if activeSrv == nil || activeSrv.Version != "26.1227.5" || activeSrv.EntryPath != res.ServerEntry {
		t.Fatalf("unexpected ResolveActiveServerOTA: %+v", activeSrv)
	}
	pkgBytes, err := os.ReadFile(filepath.Join(activeSrv.Dir, "package.json"))
	if err != nil || !bytes.Contains(pkgBytes, []byte(`"type": "module"`)) {
		t.Fatalf("expected ESM package.json in server OTA dir, err=%v body=%q", err, string(pkgBytes))
	}

	// Linking node_modules exposes bundled dependencies inside the OTA server root.
	bundledServerDir := filepath.Join(t.TempDir(), "bundled-server")
	sentinelDep := filepath.Join(bundledServerDir, "node_modules", "fake-native-dep", "index.js")
	if err := os.MkdirAll(filepath.Dir(sentinelDep), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sentinelDep, []byte("module.exports = 42;\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := EnsureServerOTANodeModulesLink(activeSrv.Dir, bundledServerDir); err != nil {
		t.Fatalf("EnsureServerOTANodeModulesLink failed: %v", err)
	}
	linkedSentinel := filepath.Join(activeSrv.Dir, "node_modules", "fake-native-dep", "index.js")
	if gotBytes, err := os.ReadFile(linkedSentinel); err != nil || !bytes.Contains(gotBytes, []byte("42")) {
		t.Fatalf("expected linked node_modules sentinel to be readable, err=%v body=%q", err, string(gotBytes))
	}

	// Upgrading the native shell invalidates both Web OTA and Server OTA automatically.
	if got := ResolveActiveServerOTAEntry(baseDir, "26.1228.1"); got != "" {
		t.Fatalf("expected empty server OTA entry for upgraded shell, got %q", got)
	}

	// Re-checking the same manifest is an idempotent no-op.
	resAgain, err := mgr.CheckAndApplyBundle(context.Background())
	if err != nil || resAgain.WebApplied || resAgain.ServerApplied {
		t.Fatalf("expected idempotent no-op on recheck, got res=%+v err=%v", resAgain, err)
	}
}
