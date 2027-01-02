package updater

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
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
	DefaultCheckInterval = 1 * time.Hour
	// WorkingHoursStartHour is the local-time hour (inclusive, 08:00) when periodic checks begin.
	WorkingHoursStartHour = 8
	// WorkingHoursEndHour is the local-time hour (inclusive, 21:00) when periodic checks end.
	WorkingHoursEndHour = 21
	// DefaultIdleThreshold is the user-inactivity duration before automatic idle installation fires.
	DefaultIdleThreshold = 5 * time.Minute
	// DefaultIdleTickInterval is how frequently the background loop evaluates idle auto-install eligibility.
	DefaultIdleTickInterval = 30 * time.Second
	// DefaultPendingIdleGrace is the short grace delay after the last running task finishes before installing.
	DefaultPendingIdleGrace = 3 * time.Second
	// autoDownloadRetryCooldown avoids hammering the download endpoint if a background download fails.
	autoDownloadRetryCooldown = 1 * time.Hour

	defaultAppVersion           = "0.1.0"
	defaultPublicBackendURL     = "https://botvis.dev"
	defaultFallbackManifestBase = "https://downloads.botvis.dev"
	maxCheckResponseBytes       = 2 * 1024 * 1024
	maxReleaseNoteItems         = 25
	downloadProgressMinStep     = 1.0
	downloadNotifyInterval      = 100 * time.Millisecond
)

func newUpdaterTransport() *http.Transport {
	var cloned *http.Transport
	if base, ok := http.DefaultTransport.(*http.Transport); ok && base != nil {
		cloned = base.Clone()
	} else {
		cloned = &http.Transport{}
	}
	cloned.Proxy = resolveProxyURL
	cloned.ResponseHeaderTimeout = 30 * time.Second
	if cloned.MaxIdleConnsPerHost < 8 {
		cloned.MaxIdleConnsPerHost = 8
	}
	return cloned
}

// newUpdaterDownloadTransport creates a dedicated HTTP/1.1 transport for installer downloads.
// Disabling HTTP/2 ensures concurrent ranged workers open independent TCP sockets rather than
// multiplexing over a single proxy tunnel that fails all in-flight chunks together when it stalls.
func newUpdaterDownloadTransport(useProxy bool) *http.Transport {
	var cloned *http.Transport
	if base, ok := http.DefaultTransport.(*http.Transport); ok && base != nil {
		cloned = base.Clone()
	} else {
		cloned = &http.Transport{}
	}
	cloned.ForceAttemptHTTP2 = false
	cloned.TLSNextProto = make(map[string]func(authority string, c *tls.Conn) http.RoundTripper)
	var protocols http.Protocols
	protocols.SetHTTP1(true)
	cloned.Protocols = &protocols
	// http.DefaultTransport.Clone() copies TLSClientConfig.NextProtos (which includes "h2" once
	// DefaultTransport has served any HTTP/2 request). Pinning ALPN to http/1.1 prevents TLS
	// servers from negotiating h2 and sending HTTP/2 SETTINGS frames to our HTTP/1.x parser.
	if cloned.TLSClientConfig == nil {
		cloned.TLSClientConfig = &tls.Config{}
	} else {
		cloned.TLSClientConfig = cloned.TLSClientConfig.Clone()
	}
	cloned.TLSClientConfig.NextProtos = []string{"http/1.1"}
	if useProxy {
		cloned.Proxy = resolveProxyURL
	} else {
		cloned.Proxy = nil
	}
	cloned.ResponseHeaderTimeout = 30 * time.Second
	if cloned.MaxIdleConnsPerHost < 8 {
		cloned.MaxIdleConnsPerHost = 8
	}
	return cloned
}

// IsWithinWorkingHours reports whether t (in the user's local timezone) falls within 08:00..21:00 inclusive.
func IsWithinWorkingHours(t time.Time) bool {
	local := t.Local()
	minutes := local.Hour()*60 + local.Minute()
	return minutes >= WorkingHoursStartHour*60 && minutes <= WorkingHoursEndHour*60
}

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

type OTAState struct {
	Phase        string `json:"phase"`
	Version      string `json:"version"`
	RunningTasks int    `json:"runningTasks"`
}

func (m *Manager) SetOTA(phase, version string) {
	m.mu.Lock()
	m.state.OTA = nil
	if phase != "" {
		m.state.OTA = &OTAState{Phase: phase, Version: version, RunningTasks: m.runningTasksCount}
	}
	snap := cloneState(m.state)
	m.mu.Unlock()
	m.publish(snap)
}

// State matches @t3tools/contracts DesktopUpdateState JSON fields 100%.
type State struct {
	OTA                          *OTAState     `json:"ota,omitempty"`
	Enabled                      bool          `json:"enabled"`
	Status                       string        `json:"status"`
	Channel                      string        `json:"channel"`
	CurrentVersion               string        `json:"currentVersion"`
	HostArch                     string        `json:"hostArch"`
	AppArch                      string        `json:"appArch"`
	RunningUnderArm64Translation bool          `json:"runningUnderArm64Translation"`
	AvailableVersion             *string       `json:"availableVersion"`
	DownloadedVersion            *string       `json:"downloadedVersion"`
	DownloadURL                  *string       `json:"downloadUrl,omitempty"`
	ReleaseNotes                 []ReleaseNote `json:"releaseNotes"`
	OmittedReleaseCount          int           `json:"omittedReleaseCount"`
	DownloadPercent              *float64      `json:"downloadPercent"`
	DownloadedBytes              *int64        `json:"downloadedBytes,omitempty"`
	DownloadTotalBytes           *int64        `json:"downloadTotalBytes,omitempty"`
	DownloadBytesPerSecond       *int64        `json:"downloadBytesPerSecond,omitempty"`
	DownloadPhase                *string       `json:"downloadPhase,omitempty"`
	CheckedAt                    *string       `json:"checkedAt"`
	Message                      *string       `json:"message"`
	ErrorContext                 *string       `json:"errorContext"`
	CanRetry                     bool          `json:"canRetry"`
	AutoDownload                 bool          `json:"autoDownload"`
	AutoInstallOnIdle            bool          `json:"autoInstallOnIdle"`
	InstallPendingIdle           bool          `json:"installPendingIdle"`
	Installing                   bool          `json:"installing"`
	InstallPercent               *float64      `json:"installPercent,omitempty"`
	InstallPhase                 *string       `json:"installPhase,omitempty"`
	WebOTAVersion                *string       `json:"webOtaVersion,omitempty"`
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
	FallbackManifestURL          string
	CurrentVersion               string
	Channel                      string
	StateDir                     string
	Platform                     string
	Arch                         string
	HostArch                     string
	RunningUnderArm64Translation bool
	HTTPClient                   *http.Client
	DownloadClient               *http.Client
	DirectDownloadClient         *http.Client
	ProxyResolver                func(*http.Request) (*url.URL, error)
	DownloadConcurrency          int
	DownloadChunkSize            int64
	DownloadIdleTimeout          time.Duration
	DownloadSlowFallbackGrace    time.Duration
	DownloadMinProxyBytesPerSec  int64
	OpenInstallerFunc            func(filePath string) error
	OpenExternalFunc             func(targetURL string) error
	SelfInstallFunc              func(ctx context.Context, filePath string) error
	RequestQuitFunc              func()
	ExecutablePathFunc           func() (string, error)
	InitialDelay                 time.Duration
	CheckInterval                time.Duration
	IdleThreshold                time.Duration
	IdleTickInterval             time.Duration
	PendingIdleGrace             time.Duration
	AutoDownload                 *bool
	AutoInstallOnIdle            *bool
	AutoUpdateDisabled           *bool
	WebOTAVersion                string
	Now                          func() time.Time
}

type subscriber struct {
	ch   chan State
	once sync.Once
}

// Manager handles update detection, automatic download, SHA-256 verification, in-place self-update, and idle auto-install.
type Manager struct {
	backendURL                  string
	fallbackManifestURL         string
	stateDir                    string
	platform                    string
	arch                        string
	enabled                     bool
	httpClient                  *http.Client
	downloadClient              *http.Client
	directDownloadClient        *http.Client
	explicitDirectClient        bool
	proxyResolver               func(*http.Request) (*url.URL, error)
	downloadConcurrency         int
	downloadChunkSize           int64
	downloadIdleTimeout         time.Duration
	downloadSlowFallbackGrace   time.Duration
	downloadMinProxyBytesPerSec int64
	chunkRetryDelay             time.Duration
	openInstaller               func(filePath string) error
	openExternal                func(targetURL string) error
	selfInstall                 func(ctx context.Context, filePath string) error
	customSelfInstall           bool
	requestQuit                 func()
	executablePath              func() (string, error)
	launchDetached              func(cmd *exec.Cmd) error
	initialDelay                time.Duration
	checkInterval               time.Duration
	idleThreshold               time.Duration
	idleTickInterval            time.Duration
	pendingIdleGrace            time.Duration
	now                         func() time.Time

	mu                        sync.RWMutex
	state                     State
	checking                  bool
	downloading               bool
	installing                bool
	availableRelease          *LatestReleaseResponse
	downloadedPath            string
	runningTasksCount         int
	lastActivityAt            time.Time
	tasksBecameIdleAt         time.Time
	lastAutoDownloadFailedVer string
	lastAutoDownloadFailedAt  time.Time
	autoInstallAttemptedVer   string

	subMu  sync.Mutex
	nextID uint64
	subs   map[uint64]*subscriber

	loopMu     sync.Mutex
	loopCancel context.CancelFunc
	loopDone   chan struct{}
	idleWakeCh chan struct{}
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
		httpClient = &http.Client{
			Timeout:   20 * time.Second,
			Transport: newUpdaterTransport(),
		}
	}
	downloadClient := opts.DownloadClient
	if downloadClient == nil {
		if opts.HTTPClient != nil {
			cloned := *opts.HTTPClient
			cloned.Timeout = 0
			downloadClient = &cloned
		} else {
			downloadClient = &http.Client{
				Timeout:   0,
				Transport: newUpdaterDownloadTransport(true),
			}
		}
	}
	directDownloadClient := opts.DirectDownloadClient
	explicitDirectClient := directDownloadClient != nil
	if directDownloadClient == nil && opts.DownloadClient == nil && opts.HTTPClient == nil {
		directDownloadClient = &http.Client{
			Timeout:   0,
			Transport: newUpdaterDownloadTransport(false),
		}
	}
	proxyResolver := opts.ProxyResolver
	if proxyResolver == nil {
		proxyResolver = resolveProxyURL
	}
	downloadConcurrency := opts.DownloadConcurrency
	if downloadConcurrency <= 0 {
		downloadConcurrency = defaultDownloadConcurrency
	}
	downloadChunkSize := opts.DownloadChunkSize
	if downloadChunkSize <= 0 {
		downloadChunkSize = defaultDownloadChunkSize
	}
	downloadIdleTimeout := opts.DownloadIdleTimeout
	if downloadIdleTimeout <= 0 {
		downloadIdleTimeout = defaultDownloadIdleTimeout
	}
	downloadSlowFallbackGrace := opts.DownloadSlowFallbackGrace
	if downloadSlowFallbackGrace <= 0 {
		downloadSlowFallbackGrace = defaultSlowFallbackGrace
	}
	downloadMinProxyBytesPerSec := opts.DownloadMinProxyBytesPerSec
	if downloadMinProxyBytesPerSec <= 0 {
		downloadMinProxyBytesPerSec = defaultMinProxyBytesPerSec
	}

	openInstaller := opts.OpenInstallerFunc
	if openInstaller == nil {
		openInstaller = defaultOpenInstaller
	}
	openExternal := opts.OpenExternalFunc
	if openExternal == nil {
		openExternal = defaultOpenExternal
	}
	executablePath := opts.ExecutablePathFunc
	if executablePath == nil {
		executablePath = os.Executable
	}

	initialDelay := opts.InitialDelay
	if initialDelay <= 0 {
		initialDelay = DefaultInitialDelay
	}
	checkInterval := opts.CheckInterval
	if checkInterval <= 0 {
		checkInterval = DefaultCheckInterval
	}
	idleThreshold := opts.IdleThreshold
	if idleThreshold <= 0 {
		idleThreshold = DefaultIdleThreshold
	}
	idleTickInterval := opts.IdleTickInterval
	if idleTickInterval <= 0 {
		idleTickInterval = DefaultIdleTickInterval
	}
	pendingIdleGrace := opts.PendingIdleGrace
	if pendingIdleGrace <= 0 {
		pendingIdleGrace = DefaultPendingIdleGrace
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}

	autoDownload := true
	if opts.AutoDownload != nil {
		autoDownload = *opts.AutoDownload
	}
	autoInstallOnIdle := true
	if opts.AutoInstallOnIdle != nil {
		autoInstallOnIdle = *opts.AutoInstallOnIdle
	}

	var initialWebOTAVersion *string
	if trimmedOTA := strings.TrimSpace(opts.WebOTAVersion); trimmedOTA != "" {
		initialWebOTAVersion = &trimmedOTA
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
		AutoDownload:                 autoDownload,
		AutoInstallOnIdle:            autoInstallOnIdle,
		InstallPendingIdle:           false,
		WebOTAVersion:                initialWebOTAVersion,
	}
	if !enabled {
		initialState.Status = "disabled"
		msg := "Automatic updates are disabled."
		if backendURL == "" {
			msg = "Automatic updates are disabled because no update service URL is configured."
		}
		initialState.Message = &msg
	}

	startedAt := nowFn()
	mgr := &Manager{
		backendURL:                  backendURL,
		fallbackManifestURL:         strings.TrimSpace(opts.FallbackManifestURL),
		stateDir:                    strings.TrimSpace(opts.StateDir),
		platform:                    platform,
		arch:                        arch,
		enabled:                     enabled,
		httpClient:                  httpClient,
		downloadClient:              downloadClient,
		directDownloadClient:        directDownloadClient,
		explicitDirectClient:        explicitDirectClient,
		proxyResolver:               proxyResolver,
		downloadConcurrency:         downloadConcurrency,
		downloadChunkSize:           downloadChunkSize,
		downloadIdleTimeout:         downloadIdleTimeout,
		downloadSlowFallbackGrace:   downloadSlowFallbackGrace,
		downloadMinProxyBytesPerSec: downloadMinProxyBytesPerSec,
		chunkRetryDelay:             defaultChunkRetryDelay,
		openInstaller:               openInstaller,
		openExternal:                openExternal,
		requestQuit:                 opts.RequestQuitFunc,
		executablePath:              executablePath,
		launchDetached:              defaultLaunchDetached,
		initialDelay:                initialDelay,
		checkInterval:               checkInterval,
		idleThreshold:               idleThreshold,
		idleTickInterval:            idleTickInterval,
		pendingIdleGrace:            pendingIdleGrace,
		now:                         nowFn,
		state:                       initialState,
		lastActivityAt:              startedAt,
		tasksBecameIdleAt:           startedAt,
		subs:                        make(map[uint64]*subscriber),
		idleWakeCh:                  make(chan struct{}, 1),
	}
	if opts.SelfInstallFunc != nil {
		mgr.selfInstall = opts.SelfInstallFunc
		mgr.customSelfInstall = true
	} else {
		mgr.selfInstall = mgr.defaultSelfInstall
	}
	return mgr
}

// Platform returns the updater platform identifier ("darwin", "win32", "linux" by default).
func (m *Manager) Platform() string {
	if m == nil {
		return detectPlatform()
	}
	return m.platform
}

// Arch returns the normalized CPU architecture identifier ("arm64", "amd64", etc.).
func (m *Manager) Arch() string {
	if m == nil {
		return detectArch()
	}
	return m.arch
}

// Start launches the automatic background check loop (initial delay + periodic working-hours interval + idle auto-install tick).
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
		// Run initial check on app startup regardless of time of day.
		m.runBackgroundCheck(loopCtx, false)

		checkTicker := time.NewTicker(m.checkInterval)
		defer checkTicker.Stop()
		idleTicker := time.NewTicker(m.idleTickInterval)
		defer idleTicker.Stop()

		for {
			select {
			case <-loopCtx.Done():
				return
			case <-checkTicker.C:
				m.runBackgroundCheck(loopCtx, true)
			case <-idleTicker.C:
				m.maybeAutoInstallIdle(loopCtx)
			case <-m.idleWakeCh:
				m.maybeAutoInstallIdle(loopCtx)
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

func (m *Manager) wakeIdleLoop() {
	select {
	case m.idleWakeCh <- struct{}{}:
	default:
	}
}

func (m *Manager) runBackgroundCheck(ctx context.Context, enforceWorkingHours bool) {
	if enforceWorkingHours && !IsWithinWorkingHours(m.now()) {
		return
	}
	m.mu.RLock()
	skip := m.downloading || m.installing
	m.mu.RUnlock()
	if skip {
		return
	}
	res := m.CheckForUpdate(ctx)
	if !res.Checked {
		return
	}
	m.maybeStartAutoDownload(ctx)
}

// StartAutoDownloadIfEnabled triggers a background download for the currently available
// release when automatic downloads are enabled and an installable artifact exists.
func (m *Manager) StartAutoDownloadIfEnabled(ctx context.Context) {
	if ctx == nil {
		ctx = context.Background()
	}
	m.maybeStartAutoDownload(ctx)
}

func (m *Manager) maybeStartAutoDownload(ctx context.Context) {
	m.mu.RLock()
	shouldDownload := m.enabled &&
		m.state.AutoDownload &&
		m.state.Status == "available" &&
		!m.downloading &&
		!m.installing &&
		m.availableRelease != nil &&
		m.availableRelease.Artifact != nil &&
		strings.TrimSpace(m.availableRelease.Artifact.URL) != ""
	availVer := ""
	if m.state.AvailableVersion != nil {
		availVer = *m.state.AvailableVersion
	}
	if shouldDownload && availVer != "" && m.lastAutoDownloadFailedVer == availVer && m.now().Sub(m.lastAutoDownloadFailedAt) < autoDownloadRetryCooldown {
		shouldDownload = false
	}
	m.mu.RUnlock()

	if !shouldDownload {
		return
	}

	dlRes := m.DownloadUpdate(ctx)
	if !dlRes.Completed {
		m.mu.Lock()
		m.lastAutoDownloadFailedVer = availVer
		m.lastAutoDownloadFailedAt = m.now()
		m.mu.Unlock()
		return
	}
	m.wakeIdleLoop()
}

// SetPreferences updates autoDownload and/or autoInstallOnIdle preferences.
func (m *Manager) SetPreferences(ctx context.Context, autoDownload *bool, autoInstallOnIdle *bool) State {
	m.mu.Lock()
	changed := false
	turnedOnAutoDownload := false
	if autoDownload != nil && m.state.AutoDownload != *autoDownload {
		m.state.AutoDownload = *autoDownload
		changed = true
		if *autoDownload {
			turnedOnAutoDownload = true
			m.lastAutoDownloadFailedVer = ""
		}
	}
	if autoInstallOnIdle != nil && m.state.AutoInstallOnIdle != *autoInstallOnIdle {
		m.state.AutoInstallOnIdle = *autoInstallOnIdle
		changed = true
	}
	snap := cloneState(m.state)
	m.mu.Unlock()

	if changed {
		m.publish(snap)
		if turnedOnAutoDownload && snap.Status == "available" {
			go m.maybeStartAutoDownload(context.Background())
		}
		m.wakeIdleLoop()
	}
	return snap
}

// SetInstallPendingIdle schedules or cancels automatic installation as soon as running tasks finish.
func (m *Manager) SetInstallPendingIdle(pending bool) State {
	m.mu.Lock()
	if !pending {
		m.state.InstallPendingIdle = false
	} else if m.state.Status == "downloaded" && m.state.DownloadedVersion != nil {
		m.state.InstallPendingIdle = true
		m.autoInstallAttemptedVer = ""
	}
	snap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(snap)
	if snap.InstallPendingIdle {
		m.wakeIdleLoop()
	}
	return snap
}

// SetRunningTasksCount updates the number of active tasks reported by the UI.
func (m *Manager) SetRunningTasksCount(count int) {
	if count < 0 {
		count = 0
	}
	now := m.now()
	m.mu.Lock()
	prev := m.runningTasksCount
	m.runningTasksCount = count
	var pending *State
	if ota := m.state.OTA; ota != nil && ota.Phase == "waiting" && count != prev && count > 0 {
		ota.RunningTasks = count
		snap := cloneState(m.state)
		pending = &snap
	}
	if count == 0 && prev > 0 {
		m.tasksBecameIdleAt = now
	}
	m.mu.Unlock()

	if pending != nil {
		m.publish(*pending)
	}
	if count == 0 {
		m.wakeIdleLoop()
	}
}

// RunningTasksCount returns the latest active task count reported by the UI.
func (m *Manager) RunningTasksCount() int {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.runningTasksCount
}

// RecordUserActivity records recent user pointer/keyboard interaction to avoid interrupting active work.
func (m *Manager) RecordUserActivity() {
	now := m.now()
	m.mu.Lock()
	m.lastActivityAt = now
	m.mu.Unlock()
}

func (m *Manager) maybeAutoInstallIdle(ctx context.Context) {
	now := m.now()
	m.mu.Lock()
	if !m.enabled || m.downloading || m.installing || m.state.Status != "downloaded" || m.state.DownloadedVersion == nil {
		m.mu.Unlock()
		return
	}
	if m.runningTasksCount > 0 {
		m.mu.Unlock()
		return
	}
	downloadedVer := *m.state.DownloadedVersion
	if m.autoInstallAttemptedVer == downloadedVer {
		m.mu.Unlock()
		return
	}

	eligible := false
	if m.state.InstallPendingIdle {
		// User explicitly requested installing as soon as tasks finish.
		if now.Sub(m.tasksBecameIdleAt) >= m.pendingIdleGrace {
			eligible = true
		}
	} else if m.state.AutoInstallOnIdle {
		// Automatic idle install requires both zero running tasks and user inactivity.
		if now.Sub(m.tasksBecameIdleAt) >= m.pendingIdleGrace && now.Sub(m.lastActivityAt) >= m.idleThreshold {
			eligible = true
		}
	}
	if !eligible {
		m.mu.Unlock()
		return
	}
	m.autoInstallAttemptedVer = downloadedVer
	m.state.InstallPendingIdle = false
	m.mu.Unlock()

	m.InstallUpdate(ctx, downloadedVer)
}

// SetWebOTAVersion records the currently active desktop Web OTA bundle version and broadcasts
// the updated state to subscribers so open windows can hot-reload seamlessly.
func (m *Manager) SetWebOTAVersion(version string) State {
	trimmed := strings.TrimSpace(version)
	m.mu.Lock()
	var current string
	if m.state.WebOTAVersion != nil {
		current = *m.state.WebOTAVersion
	}
	changed := current != trimmed || m.state.OTA != nil
	m.state.OTA = nil
	if changed {
		if trimmed == "" {
			m.state.WebOTAVersion = nil
		} else {
			v := trimmed
			m.state.WebOTAVersion = &v
			if !m.installing && !m.downloading && m.state.AvailableVersion != nil && m.olderThanWebLocked(*m.state.AvailableVersion) {
				m.clearReleaseLocked()
			}
		}
	}
	snap := cloneState(m.state)
	m.mu.Unlock()

	if changed {
		m.publish(snap)
	}
	return snap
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
	if m.downloading || m.checking || m.installing {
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

	payload, checkErr := m.fetchLatestRelease(ctx, channel, currentVersion)
	if checkErr != nil {
		if fallbackPayload, ok := m.fetchFallbackManifestRelease(ctx, channel, currentVersion); ok {
			payload = fallbackPayload
		} else {
			return m.failCheck(checkErr.Error())
		}
	}

	checkedAt := m.now().UTC().Format(time.RFC3339Nano)
	latestVersion := strings.TrimSpace(payload.LatestVersion)
	updateAvailable := payload.UpdateAvailable
	if latestVersion != "" {
		if cmp, cmpErr := CompareSemver(latestVersion, currentVersion); cmpErr == nil {
			updateAvailable = cmp > 0
		}
	}
	payload.UpdateAvailable = updateAvailable
	if payload.Artifact != nil && !isInstallableDesktopArtifact(m.platform, payload.Artifact) {
		payload.Artifact = nil
		payload.UpdateAvailable = false
		updateAvailable = false
	}

	// Check if a verified copy of the artifact already exists on disk (e.g. from a previous session).
	var preDownloadedPath string
	if updateAvailable && latestVersion != "" && payload.Artifact != nil {
		if candidatePath, pathErr := m.resolveDownloadPath(latestVersion, payload.Artifact); pathErr == nil && regularFileExists(candidatePath) {
			if fileMatchesSHA256(candidatePath, payload.Artifact.SHA256) {
				preDownloadedPath = candidatePath
			}
		}
	}

	m.mu.Lock()
	m.state.CheckedAt = &checkedAt
	m.state.Message = nil
	m.state.ErrorContext = nil
	m.state.CanRetry = false

	if updateAvailable && latestVersion != "" && !m.olderThanWebLocked(latestVersion) {
		relCopy := payload
		if payload.Artifact != nil {
			artCopy := *payload.Artifact
			relCopy.Artifact = &artCopy
		}
		m.availableRelease = &relCopy
		m.state.AvailableVersion = strPtr(latestVersion)
		if payload.Artifact != nil && strings.TrimSpace(payload.Artifact.URL) != "" {
			m.state.DownloadURL = strPtr(strings.TrimSpace(payload.Artifact.URL))
		} else if strings.TrimSpace(payload.ReleaseURL) != "" {
			m.state.DownloadURL = strPtr(strings.TrimSpace(payload.ReleaseURL))
		} else {
			m.state.DownloadURL = nil
		}
		m.state.ReleaseNotes = ParseReleaseNotes(latestVersion, payload.ReleaseNotes, payload.PublishedAt)
		m.state.OmittedReleaseCount = 0

		if m.downloadedPath != "" && m.state.DownloadedVersion != nil && *m.state.DownloadedVersion == latestVersion && regularFileExists(m.downloadedPath) {
			m.state.Status = "downloaded"
			pct := 100.0
			m.state.DownloadPercent = &pct
			clearDownloadProgressDetails(&m.state)
		} else if preDownloadedPath != "" {
			m.downloadedPath = preDownloadedPath
			m.state.Status = "downloaded"
			m.state.DownloadedVersion = strPtr(latestVersion)
			pct := 100.0
			m.state.DownloadPercent = &pct
			clearDownloadProgressDetails(&m.state)
		} else {
			m.downloadedPath = ""
			m.state.Status = "available"
			m.state.DownloadedVersion = nil
			m.state.DownloadPercent = nil
			clearDownloadProgressDetails(&m.state)
			m.state.InstallPendingIdle = false
		}
	} else {
		m.clearReleaseLocked()
	}
	snap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(snap)
	if snap.Status == "downloaded" {
		m.wakeIdleLoop()
	}
	return CheckResult{Checked: true, State: snap}
}

func (m *Manager) clearReleaseLocked() {
	m.availableRelease = nil
	m.downloadedPath = ""
	m.state.Status = "up-to-date"
	m.state.AvailableVersion = nil
	m.state.DownloadedVersion = nil
	m.state.DownloadURL = nil
	m.state.DownloadPercent = nil
	clearDownloadProgressDetails(&m.state)
	m.state.InstallPendingIdle = false
	m.state.ReleaseNotes = []ReleaseNote{}
	m.state.OmittedReleaseCount = 0
}

// A matching native release can still upgrade the shell underneath the active web bundle.
func (m *Manager) olderThanWebLocked(version string) bool {
	if m.state.WebOTAVersion == nil {
		return false
	}
	cmp, err := CompareSemver(version, *m.state.WebOTAVersion)
	return err == nil && cmp < 0
}

func (m *Manager) failCheck(message string) CheckResult {
	checkedAt := m.now().UTC().Format(time.RFC3339Nano)
	errCtx := "check"
	m.mu.Lock()
	m.state.Status = "error"
	if m.state.DownloadedVersion != nil && regularFileExists(m.downloadedPath) {
		m.state.Status = "downloaded"
	}
	m.state.CheckedAt = &checkedAt
	m.state.Message = &message
	m.state.ErrorContext = &errCtx
	m.state.CanRetry = true
	snap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(snap)
	return CheckResult{Checked: false, State: snap}
}

// SetChannel normalizes the update track to the stable "latest" channel, resets stale downloaded state,
// and triggers an update check when enabled.
func (m *Manager) SetChannel(ctx context.Context, channel string) State {
	normalized := normalizeChannel(channel)

	m.mu.Lock()
	if m.installing || m.downloading {
		snap := cloneState(m.state)
		m.mu.Unlock()
		return snap
	}
	m.state.Channel = normalized
	m.availableRelease = nil
	m.downloadedPath = ""
	m.lastAutoDownloadFailedVer = ""
	m.autoInstallAttemptedVer = ""
	m.state.AvailableVersion = nil
	m.state.DownloadedVersion = nil
	m.state.DownloadURL = nil
	m.state.DownloadPercent = nil
	clearDownloadProgressDetails(&m.state)
	m.state.InstallPendingIdle = false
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
func (m *Manager) prepareDownload(allowOpenExternal bool) (string, *Artifact, *ActionResult) {
	if !m.enabled {
		res := ActionResult{Accepted: false, Completed: false, State: m.State()}
		return "", nil, &res
	}

	m.mu.Lock()
	if m.downloading {
		snap := cloneState(m.state)
		m.mu.Unlock()
		res := ActionResult{Accepted: false, Completed: false, State: snap}
		return "", nil, &res
	}
	if m.availableRelease == nil || strings.TrimSpace(m.availableRelease.LatestVersion) == "" {
		snap := cloneState(m.state)
		m.mu.Unlock()
		res := ActionResult{Accepted: false, Completed: false, State: snap}
		return "", nil, &res
	}

	rel := *m.availableRelease
	var artifact *Artifact
	if rel.Artifact != nil {
		artCopy := *rel.Artifact
		artifact = &artCopy
	}
	version := strings.TrimSpace(rel.LatestVersion)

	if m.state.Status == "downloaded" && m.state.DownloadedVersion != nil && *m.state.DownloadedVersion == version && regularFileExists(m.downloadedPath) {
		snap := cloneState(m.state)
		m.mu.Unlock()
		res := ActionResult{Accepted: true, Completed: true, State: snap}
		return "", nil, &res
	}

	if artifact == nil || strings.TrimSpace(artifact.URL) == "" {
		releaseURL := strings.TrimSpace(rel.ReleaseURL)
		m.mu.Unlock()
		if allowOpenExternal && releaseURL != "" {
			if err := m.openExternal(releaseURL); err != nil {
				res := m.failDownload(fmt.Sprintf("Failed to open release page: %v", err), true)
				return "", nil, &res
			}
			res := ActionResult{Accepted: true, Completed: true, State: m.State()}
			return "", nil, &res
		}
		res := m.failDownload("No downloadable update package is available for this platform.", false)
		return "", nil, &res
	}

	m.downloading = true
	pct := 0.0
	m.state.Status = "downloading"
	m.state.DownloadPercent = &pct
	clearDownloadProgressDetails(&m.state)
	if artifact.Size > 0 {
		tot := artifact.Size
		m.state.DownloadTotalBytes = &tot
	}
	zeroBytes := int64(0)
	m.state.DownloadedBytes = &zeroBytes
	initPhase := downloadPhaseDownloading
	m.state.DownloadPhase = &initPhase
	m.state.Message = nil
	m.state.ErrorContext = nil
	m.state.CanRetry = false
	startSnap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(startSnap)
	return version, artifact, nil
}

func (m *Manager) finishDownload(ctx context.Context, version string, artifact *Artifact) ActionResult {
	if ctx == nil {
		ctx = context.Background()
	}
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
	userAgent := "Botvis/" + m.State().CurrentVersion
	if fail := m.downloadArtifactToPart(ctx, artifact, partPath, userAgent); fail != nil {
		if fail.cleanPart {
			removeDownloadPartArtifacts(partPath)
		}
		return m.failDownload(fail.message, fail.canRetry)
	}

	expectedSHA := strings.TrimSpace(artifact.SHA256)
	if expectedSHA != "" {
		actualSHA, shaErr := computeFileSHA256(partPath)
		if shaErr != nil {
			removeDownloadPartArtifacts(partPath)
			return m.failDownload(fmt.Sprintf("Failed to verify downloaded update: %v", shaErr), true)
		}
		if !strings.EqualFold(actualSHA, expectedSHA) {
			removeDownloadPartArtifacts(partPath)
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
	_ = os.Remove(downloadStatePath(partPath))
	_ = os.Remove(downloadStatePath(partPath) + ".tmp")

	donePct := 100.0
	m.mu.Lock()
	if m.olderThanWebLocked(version) {
		m.clearReleaseLocked()
		snap := cloneState(m.state)
		m.mu.Unlock()
		m.publish(snap)
		return ActionResult{Accepted: true, Completed: false, State: snap}
	}
	m.downloadedPath = finalPath
	m.lastAutoDownloadFailedVer = ""
	m.state.Status = "downloaded"
	m.state.AvailableVersion = strPtr(version)
	m.state.DownloadedVersion = strPtr(version)
	m.state.DownloadPercent = &donePct
	clearDownloadProgressDetails(&m.state)
	m.state.Message = nil
	m.state.ErrorContext = nil
	m.state.CanRetry = false
	snap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(snap)
	m.wakeIdleLoop()
	return ActionResult{Accepted: true, Completed: true, State: snap}
}

func (m *Manager) DownloadUpdate(ctx context.Context) ActionResult {
	version, artifact, early := m.prepareDownload(true)
	if early != nil {
		return *early
	}
	return m.finishDownload(ctx, version, artifact)
}

// BeginDownload starts downloading the available release asynchronously on ctx and returns
// immediately with the transitioning state so remote HTTP callers do not time out on large downloads.
func (m *Manager) BeginDownload(ctx context.Context) ActionResult {
	version, artifact, early := m.prepareDownload(false)
	if early != nil {
		// If already downloading, treat as accepted in-progress for remote callers.
		if early.State.Status == "downloading" {
			return ActionResult{Accepted: true, Completed: false, State: early.State}
		}
		return *early
	}
	snap := m.State()
	go func() {
		_ = m.finishDownload(ctx, version, artifact)
	}()
	return ActionResult{Accepted: true, Completed: false, State: snap}
}

func clearDownloadProgressDetails(s *State) {
	s.DownloadedBytes = nil
	s.DownloadTotalBytes = nil
	s.DownloadBytesPerSecond = nil
	s.DownloadPhase = nil
}

const (
	installPhasePreparing  = "preparing"
	installPhaseExtracting = "extracting"
	installPhaseVerifying  = "verifying"
	installPhaseRestarting = "restarting"
)

func clearInstallProgressDetails(s *State) {
	s.InstallPercent = nil
	s.InstallPhase = nil
}

func (m *Manager) targetInstallVersion() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.state.AvailableVersion != nil && strings.TrimSpace(*m.state.AvailableVersion) != "" {
		return strings.TrimSpace(*m.state.AvailableVersion)
	}
	if m.state.DownloadedVersion != nil && strings.TrimSpace(*m.state.DownloadedVersion) != "" {
		return strings.TrimSpace(*m.state.DownloadedVersion)
	}
	if m.availableRelease != nil && strings.TrimSpace(m.availableRelease.LatestVersion) != "" {
		return strings.TrimSpace(m.availableRelease.LatestVersion)
	}
	return ""
}

func (m *Manager) updateInstallProgress(phase string, percent float64) {
	if percent < 0 {
		percent = 0
	} else if percent > 100 {
		percent = 100
	}
	m.mu.Lock()
	if !m.installing {
		m.mu.Unlock()
		return
	}
	p := percent
	m.state.InstallPercent = &p
	ph := strings.TrimSpace(phase)
	if ph != "" {
		m.state.InstallPhase = &ph
	}
	snap := cloneState(m.state)
	m.mu.Unlock()
	m.publish(snap)
}

func (m *Manager) updateDownloadProgress(p downloadProgressSnapshot) {
	m.mu.Lock()
	if m.state.Status != "downloading" {
		m.mu.Unlock()
		return
	}
	pct := p.percent
	m.state.DownloadPercent = &pct
	dl := p.downloaded
	if dl < 0 {
		dl = 0
	}
	m.state.DownloadedBytes = &dl
	if p.total > 0 {
		tot := p.total
		m.state.DownloadTotalBytes = &tot
	} else {
		m.state.DownloadTotalBytes = nil
	}
	bps := p.bytesPerSecond
	if bps < 0 {
		bps = 0
	}
	m.state.DownloadBytesPerSecond = &bps
	if p.phase != "" {
		ph := p.phase
		m.state.DownloadPhase = &ph
	} else {
		m.state.DownloadPhase = nil
	}
	snap := cloneState(m.state)
	m.mu.Unlock()
	m.publish(snap)
}

func (m *Manager) publishDownloadPhase(phase string) {
	m.mu.Lock()
	if m.state.Status != "downloading" {
		m.mu.Unlock()
		return
	}
	ph := phase
	m.state.DownloadPhase = &ph
	zero := int64(0)
	m.state.DownloadBytesPerSecond = &zero
	snap := cloneState(m.state)
	m.mu.Unlock()
	m.publish(snap)
}

func (m *Manager) failDownload(message string, canRetry bool) ActionResult {
	errCtx := "download"
	m.mu.Lock()
	m.state.Status = "error"
	m.state.DownloadPercent = nil
	clearDownloadProgressDetails(&m.state)
	m.state.Message = &message
	m.state.ErrorContext = &errCtx
	m.state.CanRetry = canRetry
	snap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(snap)
	return ActionResult{Accepted: true, Completed: false, State: snap}
}

func (m *Manager) prepareInstall(expectedVersion string, allowFallbackOpener bool) (string, *ActionResult) {
	if !m.enabled {
		res := ActionResult{Accepted: false, Completed: false, State: m.State()}
		return "", &res
	}

	m.mu.Lock()
	var downloadedVer string
	if m.state.DownloadedVersion != nil {
		downloadedVer = *m.state.DownloadedVersion
	}
	if m.installing {
		snap := cloneState(m.state)
		m.mu.Unlock()
		if exp := strings.TrimSpace(expectedVersion); exp != "" && downloadedVer != "" && exp != downloadedVer {
			res := ActionResult{Accepted: false, Completed: false, State: snap}
			return "", &res
		}
		res := ActionResult{Accepted: true, Completed: false, State: snap}
		return "", &res
	}
	filePath := m.downloadedPath
	if filePath == "" || downloadedVer == "" {
		m.mu.Unlock()
		res := m.failInstall("No downloaded update is ready to install.", false)
		return "", &res
	}
	if exp := strings.TrimSpace(expectedVersion); exp != "" && exp != downloadedVer {
		m.mu.Unlock()
		res := m.failInstall(
			fmt.Sprintf("Downloaded update version (%s) does not match requested version (%s).", downloadedVer, exp),
			false,
		)
		return "", &res
	}
	if !regularFileExists(filePath) {
		m.mu.Unlock()
		res := m.failInstall("Downloaded update file is missing. Please download the update again.", true)
		return "", &res
	}
	if !allowFallbackOpener {
		if canSelf, _ := m.CanSelfInstall(); !canSelf {
			snap := cloneState(m.state)
			m.mu.Unlock()
			res := ActionResult{Accepted: false, Completed: false, State: snap}
			return "", &res
		}
	}
	m.installing = true
	m.state.Status = "downloaded"
	m.state.Installing = true
	initInstallPct := 5.0
	initInstallPhase := installPhasePreparing
	m.state.InstallPercent = &initInstallPct
	m.state.InstallPhase = &initInstallPhase
	m.state.InstallPendingIdle = false
	m.state.Message = nil
	m.state.ErrorContext = nil
	m.state.CanRetry = false
	startSnap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(startSnap)
	return filePath, nil
}

func (m *Manager) finishInstall(ctx context.Context, filePath string, allowFallbackOpener bool) ActionResult {
	if ctx == nil {
		ctx = context.Background()
	}
	keepInstalling := false
	defer func() {
		if keepInstalling {
			return
		}
		m.mu.Lock()
		m.installing = false
		changed := m.state.Installing || m.state.InstallPercent != nil || m.state.InstallPhase != nil
		m.state.Installing = false
		clearInstallProgressDetails(&m.state)
		snap := cloneState(m.state)
		m.mu.Unlock()
		if changed {
			m.publish(snap)
		}
	}()

	if m.selfInstall != nil {
		err := m.selfInstall(ctx, filePath)
		if err == nil {
			m.mu.Lock()
			m.state.InstallPendingIdle = false
			if m.requestQuit != nil {
				keepInstalling = true
				donePct := 100.0
				restartingPhase := installPhaseRestarting
				m.state.InstallPercent = &donePct
				m.state.InstallPhase = &restartingPhase
			} else {
				m.state.Installing = false
				clearInstallProgressDetails(&m.state)
			}
			snap := cloneState(m.state)
			m.mu.Unlock()
			m.publish(snap)
			if m.requestQuit != nil {
				go m.requestQuit()
			}
			return ActionResult{Accepted: true, Completed: true, State: snap}
		}
		if !errors.Is(err, errFallbackToOpener) {
			return m.failInstall(fmt.Sprintf("Failed to apply update: %v", err), true)
		}
		if !allowFallbackOpener {
			return m.failInstall("Unattended self-install is not supported on this host. Complete installation on that machine.", false)
		}
	}

	if !allowFallbackOpener {
		return m.failInstall("Unattended self-install is not supported on this host. Complete installation on that machine.", false)
	}

	if !isInstallableDesktopFile(m.platform, filePath) {
		return m.failInstall("Downloaded update file is not a valid installer for this platform.", false)
	}
	if err := m.openInstaller(filePath); err != nil {
		return m.failInstall(fmt.Sprintf("Failed to open update installer: %v", err), true)
	}

	m.mu.Lock()
	m.state.InstallPendingIdle = false
	m.state.Installing = false
	clearInstallProgressDetails(&m.state)
	snap := cloneState(m.state)
	m.mu.Unlock()
	m.publish(snap)
	return ActionResult{Accepted: true, Completed: true, State: snap}
}

// InstallUpdate verifies the downloaded update file and applies it in-place (with automatic restart),
// falling back to launching the installer via the OS opener when in-place replacement is not applicable.
func (m *Manager) InstallUpdate(ctx context.Context, expectedVersion string) ActionResult {
	filePath, early := m.prepareInstall(expectedVersion, true)
	if early != nil {
		return *early
	}
	return m.finishInstall(ctx, filePath, true)
}

// BeginInstall validates the downloaded update and starts unattended installation asynchronously
// so remote HTTP clients receive a clean response before the host quits and relaunches.
func (m *Manager) BeginInstall(ctx context.Context, expectedVersion string, allowFallbackOpener bool) ActionResult {
	filePath, early := m.prepareInstall(expectedVersion, allowFallbackOpener)
	if early != nil {
		return *early
	}
	snap := m.State()
	go func() {
		_ = m.finishInstall(ctx, filePath, allowFallbackOpener)
	}()
	return ActionResult{Accepted: true, Completed: false, State: snap}
}

func (m *Manager) failInstall(message string, canRetry bool) ActionResult {
	errCtx := "install"
	m.mu.Lock()
	m.state.Status = "error"
	m.state.Installing = false
	clearInstallProgressDetails(&m.state)
	m.state.Message = &message
	m.state.ErrorContext = &errCtx
	m.state.CanRetry = canRetry
	snap := cloneState(m.state)
	m.mu.Unlock()

	m.publish(snap)
	return ActionResult{Accepted: false, Completed: false, State: snap}
}

func fallbackArtifactArch(platform, arch string) string {
	switch strings.ToLower(strings.TrimSpace(platform)) {
	case "win32", "windows":
		if strings.EqualFold(strings.TrimSpace(arch), "arm64") {
			return "x64"
		}
	}
	return ""
}

func (m *Manager) fetchLatestRelease(ctx context.Context, channel, currentVersion string) (LatestReleaseResponse, error) {
	payload, err := m.fetchLatestReleaseForArch(ctx, channel, currentVersion, m.arch)
	if err != nil {
		return LatestReleaseResponse{}, err
	}
	if payload.Artifact == nil && strings.TrimSpace(payload.LatestVersion) != "" {
		if fallbackArch := fallbackArtifactArch(m.platform, m.arch); fallbackArch != "" {
			if fallbackPayload, fallbackErr := m.fetchLatestReleaseForArch(ctx, channel, currentVersion, fallbackArch); fallbackErr == nil &&
				fallbackPayload.Artifact != nil &&
				isInstallableDesktopArtifact(m.platform, fallbackPayload.Artifact) &&
				strings.TrimSpace(fallbackPayload.LatestVersion) == strings.TrimSpace(payload.LatestVersion) {
				payload.Artifact = fallbackPayload.Artifact
			}
		}
	}
	return payload, nil
}

func (m *Manager) fetchLatestReleaseForArch(ctx context.Context, channel, currentVersion, arch string) (LatestReleaseResponse, error) {
	endpoint, err := m.buildLatestURLForArch(channel, currentVersion, arch)
	if err != nil {
		return LatestReleaseResponse{}, fmt.Errorf("Invalid update service URL: %v", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return LatestReleaseResponse{}, fmt.Errorf("Failed to create update check request: %v", err)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Botvis/"+currentVersion)

	resp, err := m.httpClient.Do(req)
	if err != nil {
		return LatestReleaseResponse{}, fmt.Errorf("Failed to check for updates: %v", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxCheckResponseBytes+1))
	if err != nil {
		return LatestReleaseResponse{}, fmt.Errorf("Failed to read update response: %v", err)
	}
	if len(body) > maxCheckResponseBytes {
		return LatestReleaseResponse{}, errors.New("Update check response exceeded maximum allowed size.")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return LatestReleaseResponse{}, fmt.Errorf("Update service returned HTTP %d.", resp.StatusCode)
	}

	var payload LatestReleaseResponse
	if err := json.Unmarshal(body, &payload); err != nil {
		return LatestReleaseResponse{}, fmt.Errorf("Invalid update metadata from server: %v", err)
	}
	return payload, nil
}

type staticReleaseManifest struct {
	Version     string                                 `json:"version"`
	Channel     string                                 `json:"channel"`
	PublishedAt string                                 `json:"publishedAt"`
	ReleaseURL  string                                 `json:"releaseUrl"`
	Artifacts   map[string]staticReleaseManifestObject `json:"artifacts"`
}

type staticReleaseManifestObject struct {
	Filename  string `json:"filename"`
	Format    string `json:"format"`
	SizeBytes int64  `json:"sizeBytes"`
	SHA256    string `json:"sha256"`
	R2URL     string `json:"r2Url"`
	DirectURL string `json:"directUrl"`
}

func (m *Manager) resolveFallbackManifestURL(_ string) string {
	if m.fallbackManifestURL != "" {
		return m.fallbackManifestURL
	}
	if !strings.EqualFold(m.backendURL, defaultPublicBackendURL) {
		return ""
	}
	return defaultFallbackManifestBase + "/latest.json"
}

func (m *Manager) fetchFallbackManifestRelease(ctx context.Context, channel, currentVersion string) (LatestReleaseResponse, bool) {
	manifestURL := m.resolveFallbackManifestURL(channel)
	if manifestURL == "" {
		return LatestReleaseResponse{}, false
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, manifestURL, nil)
	if err != nil {
		return LatestReleaseResponse{}, false
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Botvis/"+currentVersion)

	resp, err := m.httpClient.Do(req)
	if err != nil {
		return LatestReleaseResponse{}, false
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return LatestReleaseResponse{}, false
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxCheckResponseBytes+1))
	if err != nil || len(body) > maxCheckResponseBytes {
		return LatestReleaseResponse{}, false
	}

	var manifest staticReleaseManifest
	if err := json.Unmarshal(body, &manifest); err != nil {
		return LatestReleaseResponse{}, false
	}
	latestVer := strings.TrimSpace(manifest.Version)
	if latestVer == "" {
		return LatestReleaseResponse{}, false
	}

	cmp, cmpErr := CompareSemver(latestVer, currentVersion)
	updateAvailable := cmpErr == nil && cmp > 0

	var art *Artifact
	platformKey := m.platform + "-" + m.arch
	obj, ok := manifest.Artifacts[platformKey]
	if !ok {
		if fallbackArch := fallbackArtifactArch(m.platform, m.arch); fallbackArch != "" {
			if fallbackObj, fallbackOK := manifest.Artifacts[m.platform+"-"+fallbackArch]; fallbackOK {
				obj = fallbackObj
				ok = true
			} else if strings.EqualFold(m.platform, "windows") {
				if fallbackObj, fallbackOK := manifest.Artifacts["win32-"+fallbackArch]; fallbackOK {
					obj = fallbackObj
					ok = true
				}
			}
		}
	}
	if ok {
		dlURL := strings.TrimSpace(obj.R2URL)
		if dlURL == "" {
			dlURL = strings.TrimSpace(obj.DirectURL)
		}
		if dlURL != "" {
			candidate := &Artifact{
				URL:      dlURL,
				SHA256:   strings.TrimSpace(obj.SHA256),
				Size:     obj.SizeBytes,
				Format:   strings.TrimSpace(obj.Format),
				Filename: strings.TrimSpace(obj.Filename),
			}
			if isInstallableDesktopArtifact(m.platform, candidate) {
				art = candidate
			} else {
				updateAvailable = false
			}
		}
	}

	return LatestReleaseResponse{
		UpdateAvailable: updateAvailable,
		CurrentVersion:  currentVersion,
		LatestVersion:   latestVer,
		Channel:         normalizeChannel(channel),
		ReleaseURL:      strings.TrimSpace(manifest.ReleaseURL),
		PublishedAt:     strings.TrimSpace(manifest.PublishedAt),
		Artifact:        art,
	}, true
}

func isInstallableDesktopArtifact(platform string, artifact *Artifact) bool {
	if artifact == nil {
		return false
	}
	format := strings.ToLower(strings.TrimSpace(artifact.Format))
	if format == "binary" {
		return false
	}
	name := strings.TrimSpace(artifact.Filename)
	if name == "" {
		name = strings.TrimSpace(artifact.URL)
	}
	if idx := strings.IndexAny(name, "?#"); idx >= 0 {
		name = name[:idx]
	}
	return isInstallableDesktopFile(platform, name)
}

func isInstallableDesktopFile(platform, filePath string) bool {
	base := strings.ToLower(filepath.Base(strings.TrimSpace(filePath)))
	if base == "" || base == "." || base == string(filepath.Separator) {
		return false
	}
	if strings.HasPrefix(base, "botvis-server-") {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(platform)) {
	case "darwin":
		return strings.HasSuffix(base, ".dmg") || strings.HasSuffix(base, ".zip")
	case "win32", "windows":
		return strings.HasSuffix(base, ".exe") || strings.HasSuffix(base, ".msi") || strings.HasSuffix(base, ".zip")
	case "linux":
		return strings.HasSuffix(base, ".appimage") ||
			strings.HasSuffix(base, ".deb") ||
			strings.HasSuffix(base, ".rpm") ||
			strings.HasSuffix(base, ".tar.gz") ||
			strings.HasSuffix(base, ".tgz") ||
			strings.HasSuffix(base, ".tar.xz") ||
			strings.HasSuffix(base, ".zip")
	default:
		return false
	}
}

func (m *Manager) buildLatestURL(channel, currentVersion string) (string, error) {
	return m.buildLatestURLForArch(channel, currentVersion, m.arch)
}

func (m *Manager) buildLatestURLForArch(channel, currentVersion, arch string) (string, error) {
	parsed, err := url.Parse(m.backendURL + "/api/v1/updates/latest")
	if err != nil {
		return "", err
	}
	q := parsed.Query()
	q.Set("channel", normalizeChannel(channel))
	q.Set("platform", m.platform)
	q.Set("arch", arch)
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

func normalizeChannel(_ string) string {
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

func cloneInt64Ptr(p *int64) *int64 {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func cloneState(s State) State {
	var ota *OTAState
	if s.OTA != nil {
		copy := *s.OTA
		ota = &copy
	}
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
		DownloadURL:                  cloneStrPtr(s.DownloadURL),
		ReleaseNotes:                 notes,
		OmittedReleaseCount:          s.OmittedReleaseCount,
		DownloadPercent:              cloneFloatPtr(s.DownloadPercent),
		DownloadedBytes:              cloneInt64Ptr(s.DownloadedBytes),
		DownloadTotalBytes:           cloneInt64Ptr(s.DownloadTotalBytes),
		DownloadBytesPerSecond:       cloneInt64Ptr(s.DownloadBytesPerSecond),
		DownloadPhase:                cloneStrPtr(s.DownloadPhase),
		CheckedAt:                    cloneStrPtr(s.CheckedAt),
		Message:                      cloneStrPtr(s.Message),
		ErrorContext:                 cloneStrPtr(s.ErrorContext),
		CanRetry:                     s.CanRetry,
		AutoDownload:                 s.AutoDownload,
		AutoInstallOnIdle:            s.AutoInstallOnIdle,
		InstallPendingIdle:           s.InstallPendingIdle,
		Installing:                   s.Installing,
		InstallPercent:               cloneFloatPtr(s.InstallPercent),
		InstallPhase:                 cloneStrPtr(s.InstallPhase),
		WebOTAVersion:                cloneStrPtr(s.WebOTAVersion),
		OTA:                          ota,
	}
}

func computeFileSHA256(filePath string) (string, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func fileMatchesSHA256(filePath string, expectedSHA string) bool {
	expected := strings.TrimSpace(expectedSHA)
	if expected == "" {
		return true
	}
	actual, err := computeFileSHA256(filePath)
	if err != nil {
		return false
	}
	return strings.EqualFold(actual, expected)
}
