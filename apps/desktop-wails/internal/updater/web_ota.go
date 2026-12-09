package updater

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const (
	defaultDesktopOTABaseURL = "https://downloads.botvis.dev/ota/desktop"
	maxWebOTAManifestBytes   = 1 << 20   // 1 MiB
	maxWebOTAArchiveBytes    = 128 << 20 // 128 MiB
)

var validWebOTAVersionPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)

// WebOTAManifest describes a desktop Web UI OTA release hosted on R2 or a relay server.
type WebOTAManifest struct {
	Version         string `json:"version"`
	Channel         string `json:"channel"`
	MinShellVersion string `json:"minShellVersion,omitempty"`
	URL             string `json:"url"`
	SHA256          string `json:"sha256"`
	CreatedAt       string `json:"createdAt,omitempty"`
}

// ActiveWebOTA is persisted to <baseDir>/ota/web/current.json after a verified extraction.
type ActiveWebOTA struct {
	Version      string `json:"version"`
	ShellVersion string `json:"shellVersion"`
	SHA256       string `json:"sha256"`
	Dir          string `json:"dir"`
	AppliedAt    string `json:"appliedAt"`
}

// WebOTAManager checks for and stages desktop Web UI OTA updates under <BaseDir>/ota/web.
type WebOTAManager struct {
	BaseDir      string
	ShellVersion string
	Channel      string
	ManifestURL  string
	HTTPClient   *http.Client
}

// ResolveActiveWebOTADir returns the staged Web OTA directory if one exists for shellVersion
// and contains a valid index.html; otherwise it returns "".
func ResolveActiveWebOTADir(baseDir string, shellVersion string) string {
	baseDir = strings.TrimSpace(baseDir)
	shellVersion = strings.TrimSpace(shellVersion)
	if baseDir == "" || shellVersion == "" {
		return ""
	}
	pointerPath := filepath.Join(baseDir, "ota", "web", "current.json")
	raw, err := os.ReadFile(pointerPath)
	if err != nil {
		return ""
	}
	var active ActiveWebOTA
	if err := json.Unmarshal(raw, &active); err != nil {
		return ""
	}
	// Never load an OTA staged for an older shell binary after the user upgrades the shell.
	if strings.TrimSpace(active.ShellVersion) != shellVersion {
		return ""
	}
	dir := strings.TrimSpace(active.Dir)
	if dir == "" {
		return ""
	}
	info, err := os.Stat(filepath.Join(dir, "index.html"))
	if err != nil || info.IsDir() {
		return ""
	}
	return dir
}

// DefaultWebOTAManifestURL resolves the manifest endpoint from BOTVIS_DESKTOP_OTA_URL or R2 defaults.
func DefaultWebOTAManifestURL(channel string) string {
	if override := strings.TrimSpace(os.Getenv("BOTVIS_DESKTOP_OTA_URL")); override != "" {
		return override
	}
	ch := normalizeChannel(channel)
	return fmt.Sprintf("%s/%s/manifest.json", defaultDesktopOTABaseURL, ch)
}

// CheckAndApply checks the remote Web OTA manifest and atomically stages the update if newer.
// Returns (applied, version, err).
func (m *WebOTAManager) CheckAndApply(ctx context.Context) (bool, string, error) {
	baseDir := strings.TrimSpace(m.BaseDir)
	shellVersion := strings.TrimSpace(m.ShellVersion)
	if baseDir == "" || shellVersion == "" {
		return false, "", nil
	}
	manifestURL := strings.TrimSpace(m.ManifestURL)
	if manifestURL == "" {
		manifestURL = DefaultWebOTAManifestURL(m.Channel)
	}
	client := m.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, manifestURL, nil)
	if err != nil {
		return false, "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return false, "", err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusNoContent {
		return false, "", nil
	}
	if resp.StatusCode != http.StatusOK {
		return false, "", fmt.Errorf("web OTA manifest returned HTTP %d", resp.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxWebOTAManifestBytes))
	if err != nil {
		return false, "", err
	}
	var manifest WebOTAManifest
	if err := json.Unmarshal(body, &manifest); err != nil {
		return false, "", fmt.Errorf("decode web OTA manifest: %w", err)
	}

	manifest.Version = strings.TrimSpace(manifest.Version)
	manifest.URL = strings.TrimSpace(manifest.URL)
	manifest.SHA256 = strings.ToLower(strings.TrimSpace(manifest.SHA256))
	if !validWebOTAVersionPattern.MatchString(manifest.Version) || manifest.URL == "" || manifest.SHA256 == "" {
		return false, "", errors.New("invalid web OTA manifest fields")
	}

	// Ensure the installed shell meets the minimum required shell version.
	if minShell := strings.TrimSpace(manifest.MinShellVersion); minShell != "" {
		if cmp, cmpErr := CompareSemver(shellVersion, minShell); cmpErr == nil && cmp < 0 {
			return false, "", nil
		}
	}

	// Skip if this exact OTA version + sha256 is already active for this shell.
	otaRoot := filepath.Join(baseDir, "ota", "web")
	pointerPath := filepath.Join(otaRoot, "current.json")
	if raw, err := os.ReadFile(pointerPath); err == nil {
		var current ActiveWebOTA
		if json.Unmarshal(raw, &current) == nil &&
			current.ShellVersion == shellVersion &&
			current.Version == manifest.Version &&
			strings.EqualFold(current.SHA256, manifest.SHA256) {
			if info, statErr := os.Stat(filepath.Join(current.Dir, "index.html")); statErr == nil && !info.IsDir() {
				return false, manifest.Version, nil
			}
		}
	}

	// Skip if the manifest matches the shell's own base version and no OTA is needed yet.
	if manifest.Version == shellVersion {
		return false, manifest.Version, nil
	}

	if err := os.MkdirAll(otaRoot, 0o755); err != nil {
		return false, "", err
	}

	// Download archive to a temp file while computing SHA-256.
	tmpFile, err := os.CreateTemp(otaRoot, ".download-*.tar.gz")
	if err != nil {
		return false, "", err
	}
	tmpPath := tmpFile.Name()
	defer os.Remove(tmpPath)

	dlReq, err := http.NewRequestWithContext(ctx, http.MethodGet, manifest.URL, nil)
	if err != nil {
		_ = tmpFile.Close()
		return false, "", err
	}
	dlResp, err := client.Do(dlReq)
	if err != nil {
		_ = tmpFile.Close()
		return false, "", err
	}
	defer dlResp.Body.Close()
	if dlResp.StatusCode != http.StatusOK {
		_ = tmpFile.Close()
		return false, "", fmt.Errorf("web OTA download returned HTTP %d", dlResp.StatusCode)
	}

	hasher := sha256.New()
	if _, err := io.Copy(io.MultiWriter(tmpFile, hasher), io.LimitReader(dlResp.Body, maxWebOTAArchiveBytes)); err != nil {
		_ = tmpFile.Close()
		return false, "", err
	}
	if err := tmpFile.Close(); err != nil {
		return false, "", err
	}

	actualSHA := hex.EncodeToString(hasher.Sum(nil))
	if !strings.EqualFold(actualSHA, manifest.SHA256) {
		return false, "", fmt.Errorf("web OTA sha256 mismatch: got %s want %s", actualSHA, manifest.SHA256)
	}

	stagingDir := filepath.Join(otaRoot, ".staging-"+manifest.Version)
	targetDir := filepath.Join(otaRoot, manifest.Version)
	_ = os.RemoveAll(stagingDir)
	if err := os.MkdirAll(stagingDir, 0o755); err != nil {
		return false, "", err
	}
	if err := extractTarGzSafely(tmpPath, stagingDir); err != nil {
		_ = os.RemoveAll(stagingDir)
		return false, "", err
	}
	if info, err := os.Stat(filepath.Join(stagingDir, "index.html")); err != nil || info.IsDir() {
		_ = os.RemoveAll(stagingDir)
		return false, "", errors.New("web OTA archive missing index.html")
	}

	_ = os.RemoveAll(targetDir)
	if err := os.Rename(stagingDir, targetDir); err != nil {
		_ = os.RemoveAll(stagingDir)
		return false, "", err
	}

	active := ActiveWebOTA{
		Version:      manifest.Version,
		ShellVersion: shellVersion,
		SHA256:       actualSHA,
		Dir:          targetDir,
		AppliedAt:    time.Now().UTC().Format(time.RFC3339),
	}
	pointerBytes, err := json.MarshalIndent(active, "", "  ")
	if err != nil {
		return false, "", err
	}
	tmpPointer := pointerPath + ".tmp"
	if err := os.WriteFile(tmpPointer, pointerBytes, 0o644); err != nil {
		return false, "", err
	}
	if err := os.Rename(tmpPointer, pointerPath); err != nil {
		return false, "", err
	}
	return true, manifest.Version, nil
}

func extractTarGzSafely(archivePath string, destDir string) error {
	f, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer f.Close()

	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()

	absDest, err := filepath.Abs(destDir)
	if err != nil {
		return err
	}

	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}

		cleanName := filepath.Clean(strings.TrimPrefix(hdr.Name, "./"))
		if cleanName == "." || cleanName == "" {
			continue
		}
		if filepath.IsAbs(cleanName) || strings.HasPrefix(cleanName, "..") {
			return fmt.Errorf("archive entry escapes target dir: %q", hdr.Name)
		}
		targetPath := filepath.Join(absDest, cleanName)
		rel, err := filepath.Rel(absDest, targetPath)
		if err != nil || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
			return fmt.Errorf("archive entry escapes target dir: %q", hdr.Name)
		}

		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(targetPath, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(targetPath), 0o755); err != nil {
				return err
			}
			out, err := os.OpenFile(targetPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
			if err != nil {
				return err
			}
			if _, err := io.Copy(out, io.LimitReader(tr, maxWebOTAArchiveBytes)); err != nil {
				_ = out.Close()
				return err
			}
			if err := out.Close(); err != nil {
				return err
			}
		}
	}
	return nil
}
