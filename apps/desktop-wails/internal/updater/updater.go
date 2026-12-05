package updater

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultInitialDelay is the startup delay before the first automatic update check.
	DefaultInitialDelay = 5 * time.Second
	// DefaultCheckInterval is the interval between automatic background update checks.
	DefaultCheckInterval = 6 * time.Hour

	defaultAppVersion       = "0.1.0"
	maxCheckResponseBytes   = 2 * 1024 * 1024
	maxReleaseNoteItems     = 25
	downloadProgressMinStep = 1.0
	downloadNotifyInterval  = 100 * time.Millisecond
)

// ReleaseNote matches @t3tools/contracts DesktopUpdateReleaseNote.
type ReleaseNote struct {
	Version    string   `json:"version"`
	Items      []string `json:"items"`
	TotalItems int      `json:"totalItems"`
	ReleasedAt string   `json:"releasedAt,omitempty"`
	Intro      string   `json:"intro,omitempty"`
	Stats      string   `json:"stats,omitempty"`
	Footer     string   `json:"footer,omitempty"`
}

// State matches @t3tools/contracts DesktopUpdateState JSON fields 100%.
type State struct {
	Enabled                      bool          `json:"enabled"`
	Status                       string        `json:"status"`
	Channel                      string        `json:"channel"`
	CurrentVersion               string        `json:"currentVersion"`
	HostArch                     string        `json:"hostArch"`
	AppArch                      string        `json:"appArch"`
	RunningUnderArm64Translation bool          `json:"runningUnderArm64Translation"`
	AvailableVersion             *string       `json:"availableVersion"`
	DownloadedVersion            *string       `json:"downloadedVersion"`
	ReleaseNotes                 []ReleaseNote `json:"releaseNotes"`
	OmittedReleaseCount          int           `json:"omittedReleaseCount"`
	DownloadPercent              *float64      `json:"downloadPercent"`
	CheckedAt                    *string       `json:"checkedAt"`
	Message                      *string       `json:"message"`
	ErrorContext                 *string       `json:"errorContext"`
	CanRetry                     bool          `json:"canRetry"`
}

// CheckResult matches @t3tools/contracts DesktopUpdateCheckResult.
type CheckResult struct {
	Checked bool  `json:"checked"`
	State   State `json:"state"`
}

// ActionResult matches @t3tools/contracts DesktopUpdateActionResult.
type ActionResult struct {
	Accepted  bool  `json:"accepted"`
	Completed bool  `json:"completed"`
	State     State `json:"state"`
}

// Artifact describes a downloadable platform release installer artifact.
type Artifact struct {
	URL      string `json:"url"`
	SHA256   string `json:"sha256"`
	Size     int64  `json:"size"`
	Format   string `json:"format"`
	Filename string `json:"filename"`
}

// LatestReleaseResponse matches GET /api/v1/updates/latest response JSON.
type LatestReleaseResponse struct {
	UpdateAvailable bool      `json:"updateAvailable"`
	CurrentVersion  string    `json:"currentVersion"`
	LatestVersion   string    `json:"latestVersion"`
	Channel         string    `json:"channel"`
	ReleaseNotes    string    `json:"releaseNotes"`
	ReleaseURL      string    `json:"releaseUrl"`
	PublishedAt     string    `json:"publishedAt"`
	Mandatory       bool      `json:"mandatory"`
	Artifact        *Artifact `json:"artifact"`
}

// Options configures the desktop auto-update Manager.
type Options struct {
	BackendURL                   string
	CurrentVersion               string
	Channel                      string
	StateDir                     string
	Platform                     string
	Arch                         string
	HostArch                     string
	RunningUnderArm64Translation bool
	HTTPClient                   *http.Client
	DownloadClient               *http.Client
	OpenInstallerFunc            func(filePath string) error
	OpenExternalFunc             func(targetURL string) error
	InitialDelay                 time.Duration
	CheckInterval                time.Duration
	AutoUpdateDisabled           *bool
	Now                          func() time.Time
}

type subscriber struct {
	ch   chan State
	once sync.Once
}

// Manager handles Stage 1 update detection, download, SHA-256 verification, and installer launch.
type Manager struct {
	backendURL         string
	stateDir           string
	platform           string
	arch               string
	enabled            bool
	httpClient         *http.Client
	downloadClient     *http.Client
	openInstaller      func(filePath string) error
	openExternal       func(targetURL string) error
	initialDelay       time.Duration
	checkInterval      time.Duration
	now                func() time.Time

	mu               sync.RWMutex
	state            State
	checking         bool
	downloading      bool
	availableRelease *LatestReleaseResponse
	downloadedPath   string

	subMu  sync.Mutex
	nextID uint64
	subs   map[uint64]*subscriber

	loopMu     sync.Mutex
	loopCancel context.CancelFunc
	loopDone   chan struct{}
}

// NewManager constructs an update Manager.
func NewManager(opts Options) *Manager {
	backendURL := strings.TrimRight(strings.TrimSpace(opts.BackendURL), "/")
	currentVersion := strings.TrimSpace(opts.CurrentVersion)
	if currentVersion == "" {
		currentVersion = defaultAppVersion
	}
	channel := normalizeChannel(opts.Channel)
	platform := strings.TrimSpace(opts.Platform)
	if platform == "" {
		platform = detectPlatform()
	}
	arch := strings.TrimSpace(opts.Arch)
	if arch == "" {
		arch = detectArch()
	}
	hostArch := strings.TrimSpace(opts.HostArch)
	if hostArch == "" {
		hostArch = arch
	}

	autoUpdateDisabled := isAutoUpdateDisabledEnv()
	if opts.AutoUpdateDisabled != nil {
		autoUpdateDisabled = *opts.AutoUpdateDisabled
	}
	enabled := backendURL != "" && !autoUpdateDisabled

	httpClient := opts.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 15 * time.Second}
	}
	downloadClient := opts.DownloadClient
	if downloadClient == nil {
		if opts.HTTPClient != nil {
			cloned := *opts.HTTPClient
			cloned.Timeout = 30 * time.Minute
			downloadClient = &cloned
		} else {
			downloadClient = &http.Client{Timeout: 30 * time.Minute}
		}
	}

	openInstaller := opts.OpenInstallerFunc
	if openInstaller == nil {
		openInstaller = defaultOpenInstaller
	}
	openExternal := opts.OpenExternalFunc
	if openExternal == nil {
		openExternal = defaultOpenExternal
	}

	initialDelay := opts.InitialDelay
	if initialDelay <= 0 {
		initialDelay = DefaultInitialDelay
	}
	checkInterval := opts.CheckInterval
	if checkInterval <= 0 {
		checkInterval = DefaultCheckInterval
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}

	initialState := State{
		Enabled:                      enabled,
		Status:                       "idle",
		Channel:                      channel,
		CurrentVersion:               currentVersion,
		HostArch:                     hostArch,
		AppArch:                      arch,
		RunningUnderArm64Translation: opts.RunningUnderArm64Translation,
		ReleaseNotes:                 []ReleaseNote{},
		OmittedReleaseCount:          0,
		CanRetry:                     false,
	}
	if !enabled {
		initialState.Status = "disabled"
		msg := "Automatic updates are disabled."
		if backendURL == "" {
			msg = "Automatic updates are disabled because no update service URL is configured."
		}
		initialState.Message = &msg
	}

	return &Manager{
		backendURL:     backendURL,
		stateDir:       strings.TrimSpace(opts.StateDir),
		platform:       platform,
		arch:           arch,
		enabled:        enabled,
		httpClient:     httpClient,
		downloadClient: downloadClient,
		openInstaller:  openInstaller,
		openExternal:   openExternal,
		initialDelay:   initialDelay,
		checkInterval:  checkInterval,
		now:            nowFn,
		state:          initialState,
		subs:           make(map[uint64]*subscriber),
	}
}

// Start launches the automatic background check loop (initial delay + periodic interval).
// It is a no-op when updates are disabled or the loop is already running.
func (m *Manager) Start(ctx context.Context) {
	if !m.enabled {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}

	m.loopMu.Lock()
	if m.loopCancel != nil {
		m.loopMu.Unlock()
		return
	}
	loopCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	m.loopCancel = cancel
	m.loopDone = done
	m.loopMu.Unlock()

	go func() {
		defer close(done)

		initialTimer := time.NewTimer(m.initialDelay)
		select {
		case <-loopCtx.Done():
			initialTimer.Stop()
			return
		case <-initialTimer.C:
		}
		m.runBackgroundCheck(loopCtx)

		ticker := time.NewTicker(m.checkInterval)
		defer ticker.Stop()
		for {
			select {
			case <-loopCtx.Done():
				return
			case <-ticker.C:
				m.runBackgroundCheck(loopCtx)
			}
		}
	}()
}

// Stop stops the automatic background check loop and waits for it to exit cleanly.
func (m *Manager) Stop() {
	m.loopMu.Lock()
	cancel := m.loopCancel
	done := m.loopDone
	m.loopCancel = nil
	m.loopDone = nil
	m.loopMu.Unlock()

	if cancel != nil {
		cancel()
	}
	if done != nil {
		<-done
	}
}

func (m *Manager) runBackgroundCheck(ctx context.Context) {
	m.mu.RLock()
	skip := m.downloading || m.state.Status == "downloaded"
	m.mu.RUnlock()
	if skip {
		return
	}
	m.CheckForUpdate(ctx)
}

// State returns a deep copy of the current DesktopUpdateState.
func (m *Manager) State() State {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return cloneState(m.state)
}

// Subscribe registers a listener channel that receives every state change without blocking the updater.
func (m *Manager) Subscribe() (<-chan State, func()) {
	sub := &subscriber{
		ch: make(chan State, 1),
	}

	m.subMu.Lock()
	m.nextID++
	id := m.nextID
	m.subs[id] = sub
	m.subMu.Unlock()

	unsubscribe := func() {
		sub.once.Do(func() {
			m.subMu.Lock()
			delete(m.subs, id)
			close(sub.ch)
			m.subMu.Unlock()
		})
	}
	return sub.ch, unsubscribe
}

func (m *Manager) publish(snap State) {
	m.subMu.Lock()
	defer m.subMu.Unlock()
	for _, sub := range m.subs {
		// Coalesce pending older snapshot so slow consumers never block the updater.
		select {
		case sub.ch <- cloneState(snap):
		default:
			select {
			case <-sub.ch:
			default:
			}
			select {
			case sub.ch <- cloneState(snap):
			default:
			}
		}
	}
}

// CheckForUpdate queries the backend update endpoint and updates state accordingly.
func (m *Manager) CheckForUpdate(ctx context.Context) CheckResult {
	if !m.enabled {
		return CheckResult{Checked: false, State: m.State()}
	}
	if ctx == nil {
		ctx = context.Background()
	}

	m.mu.Lock()
	if m.downloading || m.checking {
		snap := cloneState(m.state)
		m.mu.Unlock()
		return CheckResult{Checked: false, State: snap}
	}
	m.checking = true
	m.state.Status = "checking"
	m.state.Message = nil
	m.state.ErrorContext = nil
	m.state.CanRetry = false
	channel := m.state.Channel
	currentVersion := m.state.CurrentVersion
	checkingSnap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(checkingSnap)

	defer func() {
		m.mu.Lock()
		m.checking = false
		m.mu.Unlock()
	}()

	endpoint, err := m.buildLatestURL(channel, currentVersion)
	if err != nil {
		return m.failCheck(fmt.Sprintf("Invalid update service URL: %v", err))
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return m.failCheck(fmt.Sprintf("Failed to create update check request: %v", err))
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Botvis/"+currentVersion)

	resp, err := m.httpClient.Do(req)
	if err != nil {
		return m.failCheck(fmt.Sprintf("Failed to check for updates: %v", err))
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxCheckResponseBytes+1))
	if err != nil {
		return m.failCheck(fmt.Sprintf("Failed to read update response: %v", err))
	}
	if len(body) > maxCheckResponseBytes {
		return m.failCheck("Update check response exceeded maximum allowed size.")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return m.failCheck(fmt.Sprintf("Update service returned HTTP %d.", resp.StatusCode))
	}

	var payload LatestReleaseResponse
	if err := json.Unmarshal(body, &payload); err != nil {
		return m.failCheck(fmt.Sprintf("Invalid update metadata from server: %v", err))
	}

	checkedAt := m.now().UTC().Format(time.RFC3339Nano)
	latestVersion := strings.TrimSpace(payload.LatestVersion)

	m.mu.Lock()
	m.state.CheckedAt = &checkedAt
	m.state.Message = nil
	m.state.ErrorContext = nil
	m.state.CanRetry = false

	if payload.UpdateAvailable && latestVersion != "" {
		relCopy := payload
		if payload.Artifact != nil {
			artCopy := *payload.Artifact
			relCopy.Artifact = &artCopy
		}
		m.availableRelease = &relCopy
		m.state.AvailableVersion = strPtr(latestVersion)
		m.state.ReleaseNotes = ParseReleaseNotes(latestVersion, payload.ReleaseNotes, payload.PublishedAt)
		m.state.OmittedReleaseCount = 0

		if m.downloadedPath != "" && m.state.DownloadedVersion != nil && *m.state.DownloadedVersion == latestVersion && regularFileExists(m.downloadedPath) {
			m.state.Status = "downloaded"
			pct := 100.0
			m.state.DownloadPercent = &pct
		} else {
			m.downloadedPath = ""
			m.state.Status = "available"
			m.state.DownloadedVersion = nil
			m.state.DownloadPercent = nil
		}
	} else {
		m.availableRelease = nil
		m.downloadedPath = ""
		m.state.Status = "up-to-date"
		m.state.AvailableVersion = nil
		m.state.DownloadedVersion = nil
		m.state.DownloadPercent = nil
		m.state.ReleaseNotes = []ReleaseNote{}
		m.state.OmittedReleaseCount = 0
	}
	snap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(snap)
	return CheckResult{Checked: true, State: snap}
}

func (m *Manager) failCheck(message string) CheckResult {
	checkedAt := m.now().UTC().Format(time.RFC3339Nano)
	errCtx := "check"
	m.mu.Lock()
	m.state.Status = "error"
	m.state.CheckedAt = &checkedAt
	m.state.Message = &message
	m.state.ErrorContext = &errCtx
	m.state.CanRetry = true
	snap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(snap)
	return CheckResult{Checked: false, State: snap}
}

// SetChannel switches between "latest" and "nightly", resets stale downloaded state,
// and triggers an update check when enabled.
func (m *Manager) SetChannel(ctx context.Context, channel string) State {
	if channel != "latest" && channel != "nightly" {
		return m.State()
	}

	m.mu.Lock()
	m.state.Channel = channel
	m.availableRelease = nil
	m.downloadedPath = ""
	m.state.AvailableVersion = nil
	m.state.DownloadedVersion = nil
	m.state.DownloadPercent = nil
	m.state.ReleaseNotes = []ReleaseNote{}
	m.state.OmittedReleaseCount = 0
	m.state.ErrorContext = nil
	m.state.CanRetry = false
	if m.enabled {
		m.state.Status = "idle"
		m.state.Message = nil
	}
	snap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(snap)

	if m.enabled {
		return m.CheckForUpdate(ctx).State
	}
	return snap
}

// DownloadUpdate downloads the available artifact into <stateDir>/updates/<version>/<safeFilename>,
// streams download progress, verifies SHA-256 when provided, and atomically finalizes the file.
func (m *Manager) DownloadUpdate(ctx context.Context) ActionResult {
	if !m.enabled {
		return ActionResult{Accepted: false, Completed: false, State: m.State()}
	}
	if ctx == nil {
		ctx = context.Background()
	}

	m.mu.Lock()
	if m.downloading {
		snap := cloneState(m.state)
		m.mu.Unlock()
		return ActionResult{Accepted: false, Completed: false, State: snap}
	}
	if m.availableRelease == nil || strings.TrimSpace(m.availableRelease.LatestVersion) == "" {
		snap := cloneState(m.state)
		m.mu.Unlock()
		return ActionResult{Accepted: false, Completed: false, State: snap}
	}

	rel := *m.availableRelease
	var artifact *Artifact
	if rel.Artifact != nil {
		artCopy := *rel.Artifact
		artifact = &artCopy
	}
	version := strings.TrimSpace(rel.LatestVersion)

	if artifact == nil || strings.TrimSpace(artifact.URL) == "" {
		releaseURL := strings.TrimSpace(rel.ReleaseURL)
		m.mu.Unlock()
		if releaseURL != "" {
			if err := m.openExternal(releaseURL); err != nil {
				return m.failDownload(fmt.Sprintf("Failed to open release page: %v", err), true)
			}
			return ActionResult{Accepted: true, Completed: true, State: m.State()}
		}
		return m.failDownload("No downloadable update package is available for this platform.", false)
	}

	m.downloading = true
	pct := 0.0
	m.state.Status = "downloading"
	m.state.DownloadPercent = &pct
	m.state.Message = nil
	m.state.ErrorContext = nil
	m.state.CanRetry = false
	startSnap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(startSnap)

	defer func() {
		m.mu.Lock()
		m.downloading = false
		m.mu.Unlock()
	}()

	finalPath, err := m.resolveDownloadPath(version, artifact)
	if err != nil {
		return m.failDownload(fmt.Sprintf("Cannot prepare update download path: %v", err), false)
	}
	if err := os.MkdirAll(filepath.Dir(finalPath), 0o700); err != nil {
		return m.failDownload(fmt.Sprintf("Failed to create updates directory: %v", err), true)
	}

	partPath := finalPath + ".part"
	_ = os.Remove(partPath)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSpace(artifact.URL), nil)
	if err != nil {
		return m.failDownload(fmt.Sprintf("Invalid download URL: %v", err), false)
	}
	req.Header.Set("User-Agent", "Botvis/"+m.State().CurrentVersion)

	resp, err := m.downloadClient.Do(req)
	if err != nil {
		return m.failDownload(fmt.Sprintf("Failed to download update: %v", err), true)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return m.failDownload(fmt.Sprintf("Update download failed with HTTP %d.", resp.StatusCode), true)
	}

	partFile, err := os.OpenFile(partPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return m.failDownload(fmt.Sprintf("Failed to open temporary update file: %v", err), true)
	}
	cleanupPart := true
	defer func() {
		if cleanupPart {
			_ = os.Remove(partPath)
		}
	}()

	totalBytes := resp.ContentLength
	if totalBytes <= 0 && artifact.Size > 0 {
		totalBytes = artifact.Size
	}

	hasher := sha256.New()
	buf := make([]byte, 32*1024)
	var written int64
	lastPercent := 0.0
	lastNotify := m.now()

	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			chunk := buf[:n]
			if _, wErr := partFile.Write(chunk); wErr != nil {
				_ = partFile.Close()
				return m.failDownload(fmt.Sprintf("Failed to write update file: %v", wErr), true)
			}
			_, _ = hasher.Write(chunk)
			written += int64(n)

			if totalBytes > 0 {
				nextPct := math.Min(99.0, math.Floor((float64(written)/float64(totalBytes))*100.0))
				now := m.now()
				if nextPct >= lastPercent+downloadProgressMinStep && (now.Sub(lastNotify) >= downloadNotifyInterval || nextPct > lastPercent) {
					lastPercent = nextPct
					lastNotify = now
					m.updateDownloadPercent(nextPct)
				}
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			_ = partFile.Close()
			return m.failDownload(fmt.Sprintf("Update download interrupted: %v", readErr), true)
		}
	}

	if err := partFile.Sync(); err != nil {
		_ = partFile.Close()
		return m.failDownload(fmt.Sprintf("Failed to flush downloaded update: %v", err), true)
	}
	if err := partFile.Close(); err != nil {
		return m.failDownload(fmt.Sprintf("Failed to close downloaded update: %v", err), true)
	}

	expectedSHA := strings.TrimSpace(artifact.SHA256)
	if expectedSHA != "" {
		actualSHA := hex.EncodeToString(hasher.Sum(nil))
		if !strings.EqualFold(actualSHA, expectedSHA) {
			return m.failDownload(
				fmt.Sprintf("Update integrity check failed (SHA-256 mismatch: expected %s, got %s).", strings.ToLower(expectedSHA), actualSHA),
				true,
			)
		}
	}

	if runtime.GOOS == "windows" {
		_ = os.Remove(finalPath)
	}
	if err := os.Rename(partPath, finalPath); err != nil {
		return m.failDownload(fmt.Sprintf("Failed to finalize downloaded update: %v", err), true)
	}
	cleanupPart = false

	donePct := 100.0
	m.mu.Lock()
	m.downloadedPath = finalPath
	m.state.Status = "downloaded"
	m.state.AvailableVersion = strPtr(version)
	m.state.DownloadedVersion = strPtr(version)
	m.state.DownloadPercent = &donePct
	m.state.Message = nil
	m.state.ErrorContext = nil
	m.state.CanRetry = false
	snap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(snap)
	return ActionResult{Accepted: true, Completed: true, State: snap}
}

func (m *Manager) updateDownloadPercent(pct float64) {
	m.mu.Lock()
	if m.state.Status != "downloading" {
		m.mu.Unlock()
		return
	}
	p := pct
	m.state.DownloadPercent = &p
	snap := cloneState(m.state)
	m.mu.Unlock()
	m.publish(snap)
}

func (m *Manager) failDownload(message string, canRetry bool) ActionResult {
	errCtx := "download"
	m.mu.Lock()
	m.state.Status = "error"
	m.state.DownloadPercent = nil
	m.state.Message = &message
	m.state.ErrorContext = &errCtx
	m.state.CanRetry = canRetry
	snap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(snap)
	return ActionResult{Accepted: true, Completed: false, State: snap}
}

// InstallUpdate verifies the downloaded update file and launches it via the OS opener.
func (m *Manager) InstallUpdate(_ context.Context, expectedVersion string) ActionResult {
	if !m.enabled {
		return ActionResult{Accepted: false, Completed: false, State: m.State()}
	}

	m.mu.RLock()
	filePath := m.downloadedPath
	var downloadedVer string
	if m.state.DownloadedVersion != nil {
		downloadedVer = *m.state.DownloadedVersion
	}
	m.mu.RUnlock()

	if filePath == "" || downloadedVer == "" {
		return m.failInstall("No downloaded update is ready to install.", false)
	}
	if exp := strings.TrimSpace(expectedVersion); exp != "" && exp != downloadedVer {
		return m.failInstall(
			fmt.Sprintf("Downloaded update version (%s) does not match requested version (%s).", downloadedVer, exp),
			false,
		)
	}
	if !regularFileExists(filePath) {
		return m.failInstall("Downloaded update file is missing. Please download the update again.", true)
	}
	if err := m.openInstaller(filePath); err != nil {
		return m.failInstall(fmt.Sprintf("Failed to open update installer: %v", err), true)
	}

	return ActionResult{Accepted: true, Completed: true, State: m.State()}
}

func (m *Manager) failInstall(message string, canRetry bool) ActionResult {
	errCtx := "install"
	m.mu.Lock()
	m.state.Status = "error"
	m.state.Message = &message
	m.state.ErrorContext = &errCtx
	m.state.CanRetry = canRetry
	snap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(snap)
	return ActionResult{Accepted: false, Completed: false, State: snap}
}

func (m *Manager) buildLatestURL(channel, currentVersion string) (string, error) {
	parsed, err := url.Parse(m.backendURL + "/api/v1/updates/latest")
	if err != nil {
		return "", err
	}
	q := parsed.Query()
	q.Set("channel", normalizeChannel(channel))
	q.Set("platform", m.platform)
	q.Set("arch", m.arch)
	q.Set("currentVersion", currentVersion)
	parsed.RawQuery = q.Encode()
	return parsed.String(), nil
}

func (m *Manager) resolveDownloadPath(version string, artifact *Artifact) (string, error) {
	baseDir := m.stateDir
	if baseDir == "" {
		baseDir = filepath.Join(os.TempDir(), "botvis-desktop-state")
	}
	updatesRoot, err := filepath.Abs(filepath.Join(baseDir, "updates"))
	if err != nil {
		return "", err
	}
	safeVer := sanitizePathToken(version, "release")
	rawName := strings.TrimSpace(artifact.Filename)
	if rawName == "" {
		if parsed, parseErr := url.Parse(strings.TrimSpace(artifact.URL)); parseErr == nil {
			rawName = path.Base(parsed.Path)
		}
	}
	safeName := sanitizeFilename(rawName, "botvis-update-"+safeVer)
	target := filepath.Join(updatesRoot, safeVer, safeName)
	rel, err := filepath.Rel(updatesRoot, target)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", errors.New("resolved download path escapes updates directory")
	}
	return target, nil
}

// ParseReleaseNotes parses Markdown release notes into DesktopUpdateReleaseNote entries.
// Bullet lines ("- ..." / "* ...") become items; the first non-bullet, non-heading paragraph becomes intro.
func ParseReleaseNotes(version, markdown, releasedAt string) []ReleaseNote {
	ver := strings.TrimSpace(version)
	if ver == "" {
		return []ReleaseNote{}
	}

	normalized := strings.ReplaceAll(markdown, "\r\n", "\n")
	lines := strings.Split(normalized, "\n")

	var allItems []string
	var introLines []string
	introStarted := false
	introDone := false

	for _, rawLine := range lines {
		trimmed := strings.TrimSpace(rawLine)
		if trimmed == "" {
			if introStarted {
				introDone = true
			}
			continue
		}

		if item, ok := extractMarkdownBullet(trimmed); ok {
			if introStarted {
				introDone = true
			}
			if item != "" {
				allItems = append(allItems, item)
			}
			continue
		}

		if isMarkdownHeadingOrRule(trimmed) {
			if introStarted {
				introDone = true
			}
			continue
		}

		if !introDone {
			introStarted = true
			introLines = append(introLines, trimmed)
		}
	}

	intro := strings.TrimSpace(strings.Join(introLines, " "))
	if len(allItems) == 0 && intro == "" {
		return []ReleaseNote{}
	}

	items := allItems
	if items == nil {
		items = []string{}
	}
	if len(items) > maxReleaseNoteItems {
		items = append([]string(nil), items[:maxReleaseNoteItems]...)
	} else {
		items = append([]string(nil), items...)
	}

	return []ReleaseNote{
		{
			Version:    ver,
			Items:      items,
			TotalItems: len(allItems),
			ReleasedAt: strings.TrimSpace(releasedAt),
			Intro:      intro,
		},
	}
}

func extractMarkdownBullet(trimmed string) (string, bool) {
	if strings.HasPrefix(trimmed, "- ") {
		return strings.TrimSpace(trimmed[2:]), true
	}
	if strings.HasPrefix(trimmed, "* ") {
		return strings.TrimSpace(trimmed[2:]), true
	}
	return "", false
}

func isMarkdownHeadingOrRule(trimmed string) bool {
	if strings.HasPrefix(trimmed, "#") {
		return true
	}
	cleaned := strings.ReplaceAll(trimmed, " ", "")
	if len(cleaned) >= 3 && (strings.Trim(cleaned, "-") == "" || strings.Trim(cleaned, "*") == "" || strings.Trim(cleaned, "_") == "") {
		return true
	}
	return false
}

func sanitizePathToken(raw, fallback string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(raw) {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-' || r == '_' || r == '+' {
			b.WriteRune(r)
		}
	}
	out := strings.Trim(b.String(), ".")
	if out == "" {
		return fallback
	}
	return out
}

func sanitizeFilename(raw, fallback string) string {
	base := filepath.Base(strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/"))
	if base == "" || base == "." || base == "/" || base == ".." {
		return fallback
	}
	var b strings.Builder
	for _, r := range base {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-' || r == '_' || r == '+' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	out := strings.TrimLeft(b.String(), ".")
	if out == "" {
		return fallback
	}
	return out
}

func normalizeChannel(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), "nightly") {
		return "nightly"
	}
	return "latest"
}

func detectPlatform() string {
	switch runtime.GOOS {
	case "darwin":
		return "darwin"
	case "windows":
		return "win32"
	default:
		return "linux"
	}
}

func detectArch() string {
	switch runtime.GOARCH {
	case "arm64":
		return "arm64"
	case "amd64":
		return "x64"
	default:
		return "other"
	}
}

func isAutoUpdateDisabledEnv() bool {
	raw := strings.ToLower(strings.TrimSpace(os.Getenv("BOTVIS_AUTO_UPDATE")))
	return raw == "false" || raw == "0" || raw == "no" || raw == "off"
}

func defaultOpenInstaller(filePath string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", filePath)
	case "windows":
		cmd = exec.Command("cmd", "/c", "start", "", filePath)
	default:
		cmd = exec.Command("xdg-open", filePath)
	}
	return cmd.Start()
}

func defaultOpenExternal(targetURL string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", targetURL)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", targetURL)
	default:
		cmd = exec.Command("xdg-open", targetURL)
	}
	return cmd.Start()
}

func regularFileExists(p string) bool {
	if strings.TrimSpace(p) == "" {
		return false
	}
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

func strPtr(v string) *string {
	s := v
	return &s
}

func cloneStrPtr(p *string) *string {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func cloneFloatPtr(p *float64) *float64 {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func cloneState(s State) State {
	notes := make([]ReleaseNote, len(s.ReleaseNotes))
	for i, n := range s.ReleaseNotes {
		items := make([]string, len(n.Items))
		copy(items, n.Items)
		notes[i] = ReleaseNote{
			Version:    n.Version,
			Items:      items,
			TotalItems: n.TotalItems,
			ReleasedAt: n.ReleasedAt,
			Intro:      n.Intro,
			Stats:      n.Stats,
			Footer:     n.Footer,
		}
	}
	return State{
		Enabled:                      s.Enabled,
		Status:                       s.Status,
		Channel:                      s.Channel,
		CurrentVersion:               s.CurrentVersion,
		HostArch:                     s.HostArch,
		AppArch:                      s.AppArch,
		RunningUnderArm64Translation: s.RunningUnderArm64Translation,
		AvailableVersion:             cloneStrPtr(s.AvailableVersion),
		DownloadedVersion:            cloneStrPtr(s.DownloadedVersion),
		ReleaseNotes:                 notes,
		OmittedReleaseCount:          s.OmittedReleaseCount,
		DownloadPercent:              cloneFloatPtr(s.DownloadPercent),
		CheckedAt:                    cloneStrPtr(s.CheckedAt),
		Message:                      cloneStrPtr(s.Message),
		ErrorContext:                 cloneStrPtr(s.ErrorContext),
		CanRetry:                     s.CanRetry,
	}
}
