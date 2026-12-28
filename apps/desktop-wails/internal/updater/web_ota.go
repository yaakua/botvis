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
	"sync"
	"sync/atomic"
	"time"
)

const (
	defaultDesktopOTABaseURL = "https://downloads.botvis.dev/ota/desktop"
	maxWebOTAManifestBytes   = 1 << 20   // 1 MiB
	maxWebOTAArchiveBytes    = 128 << 20 // 128 MiB
)

var validWebOTAVersionPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)

// WebOTAManifest describes a desktop Web UI (+ optional Node server bundle) OTA release hosted on R2 or a relay server.
type WebOTAManifest struct {
	Version         string `json:"version"`
	Channel         string `json:"channel"`
	MinShellVersion string `json:"minShellVersion,omitempty"`
	URL             string `json:"url"`
	SHA256          string `json:"sha256"`
	ServerURL       string `json:"serverUrl,omitempty"`
	ServerSHA256    string `json:"serverSha256,omitempty"`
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

// ActiveServerOTA is persisted to <baseDir>/ota/server/current.json after a verified extraction.
type ActiveServerOTA struct {
	Version      string `json:"version"`
	ShellVersion string `json:"shellVersion"`
	SHA256       string `json:"sha256"`
	Dir          string `json:"dir"`
	EntryPath    string `json:"entryPath"`
	AppliedAt    string `json:"appliedAt"`
}

// DesktopOTAResult describes the staged web and/or server bundles applied during a Desktop OTA check.
type DesktopOTAResult struct {
	Version       string
	WebApplied    bool
	WebDir        string
	ServerApplied bool
	ServerDir     string
	ServerEntry   string
}

const serverOTARuntimePackageJSON = "{\n  \"name\": \"botvis-server-runtime\",\n  \"private\": true,\n  \"type\": \"module\"\n}\n"

// WebOTAManager checks for and stages desktop Web UI OTA updates under <BaseDir>/ota/web.
type WebOTAManager struct {
	BaseDir      string
	ShellVersion string
	Channel      string
	ManifestURL  string
	HTTPClient   *http.Client

	checkMu sync.Mutex
}

// ResolveActiveWebOTA returns the staged ActiveWebOTA metadata if one exists for shellVersion
// and contains a valid index.html; otherwise it returns nil.
func ResolveActiveWebOTA(baseDir string, shellVersion string) *ActiveWebOTA {
	baseDir = strings.TrimSpace(baseDir)
	shellVersion = strings.TrimSpace(shellVersion)
	if baseDir == "" || shellVersion == "" {
		return nil
	}
	pointerPath := filepath.Join(baseDir, "ota", "web", "current.json")
	raw, err := os.ReadFile(pointerPath)
	if err != nil {
		return nil
	}
	var active ActiveWebOTA
	if err := json.Unmarshal(raw, &active); err != nil {
		return nil
	}
	// Never load an OTA staged for an older shell binary after the user upgrades the shell.
	if strings.TrimSpace(active.ShellVersion) != shellVersion {
		return nil
	}
	dir := strings.TrimSpace(active.Dir)
	if dir == "" {
		return nil
	}
	info, err := os.Stat(filepath.Join(dir, "index.html"))
	if err != nil || info.IsDir() {
		return nil
	}
	active.Version = strings.TrimSpace(active.Version)
	active.Dir = dir
	return &active
}

// ResolveActiveWebOTADir returns the staged Web OTA directory if one exists for shellVersion
// and contains a valid index.html; otherwise it returns "".
func ResolveActiveWebOTADir(baseDir string, shellVersion string) string {
	active := ResolveActiveWebOTA(baseDir, shellVersion)
	if active == nil {
		return ""
	}
	return active.Dir
}

// ResolveActiveServerOTA returns the staged ActiveServerOTA metadata if one exists for shellVersion
// and contains a valid dist/bin.mjs entrypoint; otherwise it returns nil.
func ResolveActiveServerOTA(baseDir string, shellVersion string) *ActiveServerOTA {
	baseDir = strings.TrimSpace(baseDir)
	shellVersion = strings.TrimSpace(shellVersion)
	if baseDir == "" || shellVersion == "" {
		return nil
	}
	pointerPath := filepath.Join(baseDir, "ota", "server", "current.json")
	raw, err := os.ReadFile(pointerPath)
	if err != nil {
		return nil
	}
	var active ActiveServerOTA
	if err := json.Unmarshal(raw, &active); err != nil {
		return nil
	}
	// Never load a server OTA staged for an older shell binary after the user upgrades the shell.
	if strings.TrimSpace(active.ShellVersion) != shellVersion {
		return nil
	}
	dir := strings.TrimSpace(active.Dir)
	entryPath := strings.TrimSpace(active.EntryPath)
	if entryPath == "" && dir != "" {
		entryPath = filepath.Join(dir, "dist", "bin.mjs")
	}
	if dir == "" || entryPath == "" {
		return nil
	}
	info, err := os.Stat(entryPath)
	if err != nil || info.IsDir() {
		return nil
	}
	active.Version = strings.TrimSpace(active.Version)
	active.Dir = dir
	active.EntryPath = entryPath
	return &active
}

// ResolveActiveServerOTAEntry returns the staged server OTA entrypoint (dist/bin.mjs) if one exists
// for shellVersion; otherwise it returns "".
func ResolveActiveServerOTAEntry(baseDir string, shellVersion string) string {
	active := ResolveActiveServerOTA(baseDir, shellVersion)
	if active == nil {
		return ""
	}
	return active.EntryPath
}

// EnsureServerOTANodeModulesLink ensures <otaServerDir>/node_modules points to
// <bundledServerDir>/node_modules so Node ESM/CJS resolves native external dependencies
// bundled inside the installed desktop shell.
func EnsureServerOTANodeModulesLink(otaServerDir string, bundledServerDir string) error {
	otaServerDir = strings.TrimSpace(otaServerDir)
	bundledServerDir = strings.TrimSpace(bundledServerDir)
	if otaServerDir == "" || bundledServerDir == "" {
		return nil
	}
	targetNodeModules := filepath.Join(bundledServerDir, "node_modules")
	info, err := os.Stat(targetNodeModules)
	if err != nil || !info.IsDir() {
		return nil
	}
	absTarget, err := filepath.Abs(targetNodeModules)
	if err != nil {
		return err
	}
	if resolved, evalErr := filepath.EvalSymlinks(absTarget); evalErr == nil {
		absTarget = resolved
	}

	linkPath := filepath.Join(otaServerDir, "node_modules")
	if resolvedLink, evalErr := filepath.EvalSymlinks(linkPath); evalErr == nil {
		if filepath.Clean(resolvedLink) == filepath.Clean(absTarget) {
			return nil
		}
	}
	if _, lstatErr := os.Lstat(linkPath); lstatErr == nil {
		if rmErr := os.Remove(linkPath); rmErr != nil {
			// If a real directory was somehow left behind, avoid destroying user data; fail safely.
			return fmt.Errorf("replace stale server OTA node_modules link: %w", rmErr)
		}
	}
	return createDirLink(linkPath, absTarget)
}

// DefaultWebOTAManifestURL resolves the manifest endpoint from BOTVIS_DESKTOP_OTA_URL or R2 defaults.
func DefaultWebOTAManifestURL(channel string) string {
	if override := strings.TrimSpace(os.Getenv("BOTVIS_DESKTOP_OTA_URL")); override != "" {
		return override
	}
	ch := normalizeChannel(channel)
	return fmt.Sprintf("%s/%s/manifest.json", defaultDesktopOTABaseURL, ch)
}

// CheckAndApply checks the remote Desktop OTA manifest and atomically stages any newer
// Web UI and/or Node server bundle. Returns (applied, version, err).
func (m *WebOTAManager) CheckAndApply(ctx context.Context) (bool, string, error) {
	res, err := m.CheckAndApplyBundle(ctx)
	if err != nil {
		return false, "", err
	}
	return res.WebApplied || res.ServerApplied, res.Version, nil
}

// CheckAndApplyBundle checks the remote Desktop OTA manifest and atomically stages newer
// Web UI and optional Node server bundles together before flipping their active pointers.
func (m *WebOTAManager) CheckAndApplyBundle(ctx context.Context) (DesktopOTAResult, error) {
	return m.CheckAndApplyBundleWithProgress(ctx, nil)
}

func (m *WebOTAManager) CheckAndApplyBundleWithProgress(ctx context.Context, downloading func(string)) (DesktopOTAResult, error) {
	m.checkMu.Lock()
	defer m.checkMu.Unlock()

	baseDir := strings.TrimSpace(m.BaseDir)
	shellVersion := strings.TrimSpace(m.ShellVersion)
	if baseDir == "" || shellVersion == "" {
		return DesktopOTAResult{}, nil
	}
	manifestURL := strings.TrimSpace(m.ManifestURL)
	if manifestURL == "" {
		manifestURL = DefaultWebOTAManifestURL(m.Channel)
	}
	client := m.HTTPClient
	if client == nil {
		client = &http.Client{
			Timeout:   0,
			Transport: newUpdaterTransport(),
		}
	}

	manifestCtx, cancelManifest := context.WithTimeout(ctx, 20*time.Second)
	defer cancelManifest()
	req, err := http.NewRequestWithContext(manifestCtx, http.MethodGet, manifestURL, nil)
	if err != nil {
		return DesktopOTAResult{}, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return DesktopOTAResult{}, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusNoContent {
		return DesktopOTAResult{}, nil
	}
	if resp.StatusCode != http.StatusOK {
		return DesktopOTAResult{}, fmt.Errorf("web OTA manifest returned HTTP %d", resp.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxWebOTAManifestBytes))
	if err != nil {
		return DesktopOTAResult{}, err
	}
	var manifest WebOTAManifest
	if err := json.Unmarshal(body, &manifest); err != nil {
		return DesktopOTAResult{}, fmt.Errorf("decode web OTA manifest: %w", err)
	}

	manifest.Version = strings.TrimSpace(manifest.Version)
	manifest.URL = strings.TrimSpace(manifest.URL)
	manifest.SHA256 = strings.ToLower(strings.TrimSpace(manifest.SHA256))
	manifest.ServerURL = strings.TrimSpace(manifest.ServerURL)
	manifest.ServerSHA256 = strings.ToLower(strings.TrimSpace(manifest.ServerSHA256))
	if !validWebOTAVersionPattern.MatchString(manifest.Version) || manifest.URL == "" || manifest.SHA256 == "" {
		return DesktopOTAResult{}, errors.New("invalid web OTA manifest fields")
	}

	// Ensure the installed shell meets the minimum required shell version.
	if minShell := strings.TrimSpace(manifest.MinShellVersion); minShell != "" {
		if cmp, cmpErr := CompareSemver(shellVersion, minShell); cmpErr == nil && cmp < 0 {
			return DesktopOTAResult{}, nil
		}
	}

	// Never downgrade a newer native shell to an OTA built for an older major.minor.patch release.
	if manifestVer, err1 := ParseSemver(manifest.Version); err1 == nil {
		if shellVer, err2 := ParseSemver(shellVersion); err2 == nil {
			if compareBaseSemver(manifestVer, shellVer) < 0 {
				return DesktopOTAResult{}, nil
			}
		}
	}

	// Skip if the manifest matches the shell's own base version and no OTA is needed yet.
	if manifest.Version == shellVersion {
		return DesktopOTAResult{Version: manifest.Version}, nil
	}

	webRoot := filepath.Join(baseDir, "ota", "web")
	webPointerPath := filepath.Join(webRoot, "current.json")
	webAlreadyActive := false
	existingWebDir := ""
	if raw, err := os.ReadFile(webPointerPath); err == nil {
		var current ActiveWebOTA
		if json.Unmarshal(raw, &current) == nil &&
			current.ShellVersion == shellVersion &&
			current.Version == manifest.Version &&
			strings.EqualFold(current.SHA256, manifest.SHA256) {
			if info, statErr := os.Stat(filepath.Join(current.Dir, "index.html")); statErr == nil && !info.IsDir() {
				webAlreadyActive = true
				existingWebDir = current.Dir
			}
		}
	}

	hasServerBundle := manifest.ServerURL != "" && manifest.ServerSHA256 != ""
	serverRoot := filepath.Join(baseDir, "ota", "server")
	serverPointerPath := filepath.Join(serverRoot, "current.json")
	serverAlreadyActive := false
	existingServerDir := ""
	existingServerEntry := ""
	if hasServerBundle {
		if raw, err := os.ReadFile(serverPointerPath); err == nil {
			var current ActiveServerOTA
			if json.Unmarshal(raw, &current) == nil &&
				current.ShellVersion == shellVersion &&
				current.Version == manifest.Version &&
				strings.EqualFold(current.SHA256, manifest.ServerSHA256) {
				entryPath := strings.TrimSpace(current.EntryPath)
				if entryPath == "" && strings.TrimSpace(current.Dir) != "" {
					entryPath = filepath.Join(current.Dir, "dist", "bin.mjs")
				}
				if info, statErr := os.Stat(entryPath); statErr == nil && !info.IsDir() {
					serverAlreadyActive = true
					existingServerDir = current.Dir
					existingServerEntry = entryPath
				}
			}
		}
	}

	if webAlreadyActive && (!hasServerBundle || serverAlreadyActive) {
		return DesktopOTAResult{
			Version:     manifest.Version,
			WebDir:      existingWebDir,
			ServerDir:   existingServerDir,
			ServerEntry: existingServerEntry,
		}, nil
	}

	if downloading != nil {
		downloading(manifest.Version)
	}
	var stagedServer *ActiveServerOTA
	if hasServerBundle && !serverAlreadyActive {
		activeSrv, err := stageServerOTABundle(ctx, client, serverRoot, shellVersion, manifest.Version, manifest.ServerURL, manifest.ServerSHA256)
		if err != nil {
			return DesktopOTAResult{}, err
		}
		stagedServer = activeSrv
	}

	var stagedWeb *ActiveWebOTA
	if !webAlreadyActive {
		activeWeb, err := stageWebOTABundle(ctx, client, webRoot, shellVersion, manifest.Version, manifest.URL, manifest.SHA256)
		if err != nil {
			return DesktopOTAResult{}, err
		}
		stagedWeb = activeWeb
	}

	result := DesktopOTAResult{
		Version:     manifest.Version,
		WebDir:      existingWebDir,
		ServerDir:   existingServerDir,
		ServerEntry: existingServerEntry,
	}

	// Flip server pointer before web pointer so a restarted app never pairs a newer UI with an older server.
	if stagedServer != nil {
		if err := writeJSONAtomically(serverPointerPath, stagedServer); err != nil {
			return DesktopOTAResult{}, err
		}
		result.ServerApplied = true
		result.ServerDir = stagedServer.Dir
		result.ServerEntry = stagedServer.EntryPath
	}

	if stagedWeb != nil {
		if err := writeJSONAtomically(webPointerPath, stagedWeb); err != nil {
			return DesktopOTAResult{}, err
		}
		result.WebApplied = true
		result.WebDir = stagedWeb.Dir
	}

	return result, nil
}

func stageWebOTABundle(ctx context.Context, client *http.Client, webRoot, shellVersion, version, archiveURL, expectedSHA string) (*ActiveWebOTA, error) {
	if err := os.MkdirAll(webRoot, 0o755); err != nil {
		return nil, err
	}
	tmpPath, actualSHA, err := downloadVerifiedOTAArchive(ctx, client, webRoot, archiveURL, expectedSHA, "web")
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmpPath)

	stagingDir := filepath.Join(webRoot, ".staging-"+version)
	targetDir := filepath.Join(webRoot, version)
	_ = os.RemoveAll(stagingDir)
	if err := os.MkdirAll(stagingDir, 0o755); err != nil {
		return nil, err
	}
	if err := extractTarGzSafely(tmpPath, stagingDir); err != nil {
		_ = os.RemoveAll(stagingDir)
		return nil, err
	}
	if info, err := os.Stat(filepath.Join(stagingDir, "index.html")); err != nil || info.IsDir() {
		_ = os.RemoveAll(stagingDir)
		return nil, errors.New("web OTA archive missing index.html")
	}

	_ = os.RemoveAll(targetDir)
	if err := os.Rename(stagingDir, targetDir); err != nil {
		_ = os.RemoveAll(stagingDir)
		return nil, err
	}

	return &ActiveWebOTA{
		Version:      version,
		ShellVersion: shellVersion,
		SHA256:       actualSHA,
		Dir:          targetDir,
		AppliedAt:    time.Now().UTC().Format(time.RFC3339),
	}, nil
}

func stageServerOTABundle(ctx context.Context, client *http.Client, serverRoot, shellVersion, version, archiveURL, expectedSHA string) (*ActiveServerOTA, error) {
	if err := os.MkdirAll(serverRoot, 0o755); err != nil {
		return nil, err
	}
	tmpPath, actualSHA, err := downloadVerifiedOTAArchive(ctx, client, serverRoot, archiveURL, expectedSHA, "server")
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmpPath)

	stagingDir := filepath.Join(serverRoot, ".staging-"+version)
	stagingDistDir := filepath.Join(stagingDir, "dist")
	targetDir := filepath.Join(serverRoot, version)
	_ = os.RemoveAll(stagingDir)
	if err := os.MkdirAll(stagingDistDir, 0o755); err != nil {
		return nil, err
	}
	if err := extractTarGzSafely(tmpPath, stagingDistDir); err != nil {
		_ = os.RemoveAll(stagingDir)
		return nil, err
	}
	if info, err := os.Stat(filepath.Join(stagingDistDir, "bin.mjs")); err != nil || info.IsDir() {
		_ = os.RemoveAll(stagingDir)
		return nil, errors.New("server OTA archive missing bin.mjs")
	}
	if err := os.WriteFile(filepath.Join(stagingDir, "package.json"), []byte(serverOTARuntimePackageJSON), 0o644); err != nil {
		_ = os.RemoveAll(stagingDir)
		return nil, err
	}

	_ = os.RemoveAll(targetDir)
	if err := os.Rename(stagingDir, targetDir); err != nil {
		_ = os.RemoveAll(stagingDir)
		return nil, err
	}

	return &ActiveServerOTA{
		Version:      version,
		ShellVersion: shellVersion,
		SHA256:       actualSHA,
		Dir:          targetDir,
		EntryPath:    filepath.Join(targetDir, "dist", "bin.mjs"),
		AppliedAt:    time.Now().UTC().Format(time.RFC3339),
	}, nil
}

func downloadVerifiedOTAArchive(ctx context.Context, client *http.Client, dir, archiveURL, expectedSHA, label string) (string, string, error) {
	tmpFile, err := os.CreateTemp(dir, ".download-*.tar.gz")
	if err != nil {
		return "", "", err
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	dlCtx, cancelDL := context.WithCancel(ctx)
	defer cancelDL()
	var stalled atomic.Bool
	idleTimer := time.AfterFunc(defaultDownloadIdleTimeout, func() {
		stalled.Store(true)
		cancelDL()
	})
	defer idleTimer.Stop()

	dlReq, err := http.NewRequestWithContext(dlCtx, http.MethodGet, archiveURL, nil)
	if err != nil {
		_ = tmpFile.Close()
		return "", "", err
	}
	dlResp, err := client.Do(dlReq)
	if err != nil {
		_ = tmpFile.Close()
		if stalled.Load() {
			return "", "", fmt.Errorf("%s OTA download stalled for %s: %w", label, defaultDownloadIdleTimeout, context.DeadlineExceeded)
		}
		return "", "", err
	}
	defer dlResp.Body.Close()
	idleTimer.Reset(defaultDownloadIdleTimeout)
	if dlResp.StatusCode != http.StatusOK {
		_ = tmpFile.Close()
		return "", "", fmt.Errorf("%s OTA download returned HTTP %d", label, dlResp.StatusCode)
	}

	hasher := sha256.New()
	limitedBody := io.LimitReader(dlResp.Body, maxWebOTAArchiveBytes)
	buf := make([]byte, 32*1024)
	for {
		n, readErr := limitedBody.Read(buf)
		if n > 0 {
			idleTimer.Reset(defaultDownloadIdleTimeout)
			chunk := buf[:n]
			if _, wErr := tmpFile.Write(chunk); wErr != nil {
				_ = tmpFile.Close()
				return "", "", wErr
			}
			_, _ = hasher.Write(chunk)
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			_ = tmpFile.Close()
			if stalled.Load() {
				return "", "", fmt.Errorf("%s OTA download stalled for %s: %w", label, defaultDownloadIdleTimeout, context.DeadlineExceeded)
			}
			return "", "", readErr
		}
	}
	if err := tmpFile.Close(); err != nil {
		return "", "", err
	}

	actualSHA := hex.EncodeToString(hasher.Sum(nil))
	if !strings.EqualFold(actualSHA, expectedSHA) {
		return "", "", fmt.Errorf("%s OTA sha256 mismatch: got %s want %s", label, actualSHA, expectedSHA)
	}
	cleanupTmp = false
	return tmpPath, actualSHA, nil
}

func writeJSONAtomically(path string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	tmpPath := path + ".tmp"
	if err := os.WriteFile(tmpPath, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmpPath, path)
}

func compareBaseSemver(a, b Semver) int {
	if a.Major != b.Major {
		return compareInts(a.Major, b.Major)
	}
	if a.Minor != b.Minor {
		return compareInts(a.Minor, b.Minor)
	}
	return compareInts(a.Patch, b.Patch)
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
