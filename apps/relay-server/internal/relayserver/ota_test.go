package relayserver

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func setupTestOTARelease(t *testing.T, rootDir, runtimeVersion, releaseID string, bundleContent string) {
	t.Helper()
	dir := filepath.Join(rootDir, runtimeVersion)
	if releaseID != "" {
		dir = filepath.Join(dir, releaseID)
	}
	if err := os.MkdirAll(filepath.Join(dir, "_expo/static/js/ios"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "_expo/static/js/ios/index.hbc"), []byte(bundleContent), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "assets/logo.png"), []byte("png-bytes"), 0o644); err != nil {
		t.Fatal(err)
	}
	metadata := `{
		"version": 0,
		"bundler": "metro",
		"fileMetadata": {
			"ios": {
				"bundle": "_expo/static/js/ios/index.hbc",
				"assets": [{"path": "assets/logo.png", "ext": "png"}]
			}
		}
	}`
	if err := os.WriteFile(filepath.Join(dir, "metadata.json"), []byte(metadata), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "expoConfig.json"), []byte(`{"name":"Botvis","slug":"botvis"}`), 0o644); err != nil {
		t.Fatal(err)
	}
}

func readMultipartPart(t *testing.T, resp *http.Response) (string, []byte) {
	t.Helper()
	mediaType, params, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if err != nil {
		t.Fatalf("parse media type: %v", err)
	}
	if mediaType != "multipart/mixed" {
		t.Fatalf("expected multipart/mixed, got %q", mediaType)
	}
	mr := multipart.NewReader(resp.Body, params["boundary"])
	part, err := mr.NextPart()
	if err != nil {
		t.Fatalf("next part: %v", err)
	}
	body, err := io.ReadAll(part)
	if err != nil {
		t.Fatalf("read part: %v", err)
	}
	return part.FormName(), body
}

func TestMobileUpdatesManifestAndAssets(t *testing.T) {
	otaDir := t.TempDir()
	setupTestOTARelease(t, otaDir, "1.1.2", "20261209-100000", "old-bundle")
	setupTestOTARelease(t, otaDir, "1.1.2", "20261209-200000", "new-bundle-content")

	srv := NewServer(Config{
		Region:        "cn",
		OTAUpdatesDir: otaDir,
	})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. Fetch manifest for iOS -> should pick latest release 20261209-200000.
	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/v1/mobile/updates/manifest", nil)
	req.Header.Set("expo-platform", "ios")
	req.Header.Set("expo-runtime-version", "1.1.2")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("manifest request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	if got := resp.Header.Get("expo-protocol-version"); got != "1" {
		t.Fatalf("expected expo-protocol-version=1, got %q", got)
	}

	partName, body := readMultipartPart(t, resp)
	if partName != "manifest" {
		t.Fatalf("expected manifest part, got %q", partName)
	}

	var manifest expoUpdateManifest
	if err := json.Unmarshal(body, &manifest); err != nil {
		t.Fatalf("unmarshal manifest: %v", err)
	}
	if manifest.RuntimeVersion != "1.1.2" {
		t.Fatalf("unexpected runtimeVersion: %q", manifest.RuntimeVersion)
	}
	expectedSum := sha256.Sum256([]byte("new-bundle-content"))
	expectedHash := base64.RawURLEncoding.EncodeToString(expectedSum[:])
	if manifest.LaunchAsset.Hash != expectedHash {
		t.Fatalf("launchAsset hash mismatch: got %q want %q", manifest.LaunchAsset.Hash, expectedHash)
	}
	if !strings.Contains(manifest.LaunchAsset.URL, "release=20261209-200000") {
		t.Fatalf("expected latest release in asset url, got %q", manifest.LaunchAsset.URL)
	}
	if len(manifest.Assets) != 1 || manifest.Assets[0].FileExtension != ".png" {
		t.Fatalf("unexpected assets: %+v", manifest.Assets)
	}

	// 2. Download launch asset from manifest URL.
	assetResp, err := http.Get(manifest.LaunchAsset.URL)
	if err != nil {
		t.Fatalf("asset download failed: %v", err)
	}
	defer assetResp.Body.Close()
	assetBytes, _ := io.ReadAll(assetResp.Body)
	if string(assetBytes) != "new-bundle-content" {
		t.Fatalf("unexpected launch asset body: %q", string(assetBytes))
	}

	// 3. Re-check with expo-current-update-id matching latest -> noUpdateAvailable directive.
	req2, _ := http.NewRequest(http.MethodGet, ts.URL+"/v1/mobile/updates/manifest", nil)
	req2.Header.Set("expo-platform", "ios")
	req2.Header.Set("expo-runtime-version", "1.1.2")
	req2.Header.Set("expo-current-update-id", manifest.ID)
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("second manifest request failed: %v", err)
	}
	defer resp2.Body.Close()

	partName2, body2 := readMultipartPart(t, resp2)
	if partName2 != "directive" || !strings.Contains(string(body2), `"noUpdateAvailable"`) {
		t.Fatalf("expected noUpdateAvailable directive, got part=%q body=%s", partName2, string(body2))
	}

	// 4. Path traversal attempt on asset endpoint must be rejected.
	badResp, err := http.Get(ts.URL + "/v1/mobile/updates/assets?runtimeVersion=1.1.2&release=20261209-200000&path=../secret.txt")
	if err != nil {
		t.Fatalf("bad asset request failed: %v", err)
	}
	defer badResp.Body.Close()
	if badResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for path traversal, got %d", badResp.StatusCode)
	}

	// 5. Status endpoint lists the release.
	statusResp, err := http.Get(ts.URL + "/v1/mobile/updates/status")
	if err != nil {
		t.Fatalf("status request failed: %v", err)
	}
	defer statusResp.Body.Close()
	var statusPayload struct {
		OK       bool                `json:"ok"`
		Enabled  bool                `json:"enabled"`
		Releases []otaReleaseSummary `json:"releases"`
	}
	if err := json.NewDecoder(statusResp.Body).Decode(&statusPayload); err != nil {
		t.Fatalf("decode status: %v", err)
	}
	if !statusPayload.Enabled || len(statusPayload.Releases) != 1 || statusPayload.Releases[0].ReleaseID != "20261209-200000" {
		t.Fatalf("unexpected status payload: %+v", statusPayload)
	}
}

func TestMobileUpdatesNoUpdateWhenDisabledOrMissingRuntime(t *testing.T) {
	srv := NewServer(Config{Region: "global"})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/v1/mobile/updates/manifest", nil)
	req.Header.Set("expo-platform", "android")
	req.Header.Set("expo-runtime-version", "9.9.9")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	defer resp.Body.Close()

	partName, body := readMultipartPart(t, resp)
	if partName != "directive" || !strings.Contains(string(body), `"noUpdateAvailable"`) {
		t.Fatalf("expected noUpdateAvailable directive, got part=%q body=%s", partName, string(body))
	}
}
