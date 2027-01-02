package shell

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/assets"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/updater"
)

const (
	// BridgePath is the synthetic JS path injected at the top of <head> for Wails desktop.
	BridgePath = "/__botvis_wails_bridge.js"
	// WailsRuntimePath is served by Wails v3's asset middleware and registers native window
	// drag (--wails-draggable), titlebar double-click, and file-drop listeners.
	WailsRuntimePath = "/wails/runtime.js"
	// IPCPrefix is the authenticated local desktop bridge RPC prefix.
	IPCPrefix = "/__botvis_desktop_ipc/"
	// BridgeNonceHeader carries the per-process secret required for all desktop IPC actions.
	BridgeNonceHeader = "X-Botvis-Bridge-Nonce"

	maxIPCBodyBytes          = 4 * 1024 * 1024
	maxThemeFileBytes        = 256 * 1024
	maxReadMediaBytes        = 32 * 1024 * 1024
	maxSaveMediaBytes        = 64 * 1024 * 1024
	maxSaveMediaIPCBodyBytes = 96 * 1024 * 1024
	maxDroppedFileReadBytes  = 64 * 1024 * 1024
	droppedBatchTTL          = 2 * time.Minute
	maxDroppedBatches        = 16
	primaryEnvironmentID     = "primary"
	defaultAppVersion        = "0.1.0"
	defaultTailscalePort     = 443
)

var (
	headOpenTagPattern = regexp.MustCompile(`(?i)<head\b[^>]*>`)
	allowedExternalURL = map[string]bool{
		"http":            true,
		"https":           true,
		"mailto":          true,
		"vscode":          true,
		"vscode-insiders": true,
		"cursor":          true,
		"zed":             true,
		"vscodium":        true,
		"jetbrains":       true,
		"botvis":          true,
		"botvis-dev":      true,
	}
	staticAssetExts = map[string]bool{
		".js":          true,
		".mjs":         true,
		".css":         true,
		".map":         true,
		".png":         true,
		".jpg":         true,
		".jpeg":        true,
		".gif":         true,
		".webp":        true,
		".svg":         true,
		".ico":         true,
		".woff":        true,
		".woff2":       true,
		".ttf":         true,
		".otf":         true,
		".json":        true,
		".webmanifest": true,
		".wasm":        true,
		".txt":         true,
	}
)

// NativeShellHooks bridges desktop IPC actions to the native Wails window, dialogs, and OS tray.
type NativeShellHooks struct {
	PickFolder                    func(ctx context.Context, initialPath string) (string, error)
	PickProjectFavicon            func(ctx context.Context, initialPath string) (string, error)
	PickThemeFiles                func(ctx context.Context) ([]string, error)
	SaveFile                      func(ctx context.Context, defaultFilename string, defaultDirectory string) (string, error)
	RevealWindow                  func()
	OpenNewWindow                 func(windowName, route string)
	ToggleWindowMaximise          func(windowName string)
	SetTheme                      func(windowName, theme string)
	GetNotificationPermission     func() string
	RequestNotificationPermission func() string
	ShowNotification              func(input NativeNotificationInput) (bool, error)
	CloseNotification             func(id string)
	SetNotificationBadge          func(count int, image string)
	SetTrayUnreadState            func(state TrayUnreadState)
	SetApplicationMenuState       func(state ApplicationMenuState)
	SetRunningTasksState          func(state RunningTasksState)
	PasteAsText                   func()
	OpenExternal                  func(url string) error
	ShowContextMenu               func(ctx context.Context, items []ContextMenuItem, position *ContextMenuPosition, source string) (string, bool, error)
	GetWindowState                func(windowName string) (fullscreen bool, zoom float64)
	RequestQuitForUpdate          func()
	OnLocalEnvChanged             func(enabled bool)
	OnClientSettingsSaved         func(raw json.RawMessage)
}

// ContextMenuItem matches DesktopBridge's ContextMenuItem contract.
type ContextMenuItem struct {
	ID              string            `json:"id"`
	Label           string            `json:"label"`
	Detail          string            `json:"detail,omitempty"`
	Destructive     bool              `json:"destructive,omitempty"`
	Disabled        bool              `json:"disabled,omitempty"`
	Header          bool              `json:"header,omitempty"`
	Icon            string            `json:"icon,omitempty"`
	SeparatorBefore bool              `json:"separatorBefore,omitempty"`
	Checked         bool              `json:"checked,omitempty"`
	Children        []ContextMenuItem `json:"children,omitempty"`
}

// ContextMenuPosition captures screen/viewport coordinates passed to showContextMenu.
type ContextMenuPosition struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// TrayUnreadItem represents a running, unread, or recent bot or project thread conversation shown in the OS tray menu.
type TrayUnreadItem struct {
	ID             string `json:"id"`
	Kind           string `json:"kind"`
	Title          string `json:"title"`
	Preview        string `json:"preview"`
	IconDataURL    string `json:"iconDataUrl,omitempty"`
	BotID          string `json:"botId,omitempty"`
	ConversationID string `json:"conversationId,omitempty"`
	EnvironmentID  string `json:"environmentId,omitempty"`
	ThreadID       string `json:"threadId,omitempty"`
}

// TrayUnreadLabels holds optional localized UI strings for the OS tray menu.
type TrayUnreadLabels struct {
	ShowApp       string `json:"showApp,omitempty"`
	QuitApp       string `json:"quitApp,omitempty"`
	BadgeLabel    string `json:"badgeLabel,omitempty"`
	RunningHeader string `json:"runningHeader,omitempty"`
	MoreRunning   string `json:"moreRunning,omitempty"`
	UnreadHeader  string `json:"unreadHeader,omitempty"`
	NoUnread      string `json:"noUnread,omitempty"`
	MoreUnread    string `json:"moreUnread,omitempty"`
	RecentHeader  string `json:"recentHeader,omitempty"`
	Tooltip       string `json:"tooltip,omitempty"`
}

// TrayUnreadState carries the live running, unread, and recent conversation summary for the OS tray icon and menu.
type TrayUnreadState struct {
	TotalUnreadCount int               `json:"totalUnreadCount"`
	RunningCount     int               `json:"runningCount,omitempty"`
	FailedCount      int               `json:"failedCount,omitempty"`
	Status           string            `json:"status,omitempty"`
	Items            []TrayUnreadItem  `json:"items"`
	RunningItems     []TrayUnreadItem  `json:"runningItems,omitempty"`
	RecentItems      []TrayUnreadItem  `json:"recentItems,omitempty"`
	Labels           *TrayUnreadLabels `json:"labels,omitempty"`
}

// ApplicationMenuLabels holds optional localized UI strings for the native OS application menu bar and tray update section.
type ApplicationMenuLabels struct {
	AppMenu              string `json:"appMenu,omitempty"`
	About                string `json:"about,omitempty"`
	AboutTitle           string `json:"aboutTitle,omitempty"`
	AboutMessage         string `json:"aboutMessage,omitempty"`
	Version              string `json:"version,omitempty"`
	UpdateAction         string `json:"updateAction,omitempty"`
	Settings             string `json:"settings,omitempty"`
	Services             string `json:"services,omitempty"`
	Hide                 string `json:"hide,omitempty"`
	HideOthers           string `json:"hideOthers,omitempty"`
	ShowAll              string `json:"showAll,omitempty"`
	Quit                 string `json:"quit,omitempty"`
	File                 string `json:"file,omitempty"`
	NewWindow            string `json:"newWindow,omitempty"`
	WindowChoice         string `json:"windowChoice,omitempty"`
	ShareWindow          string `json:"shareWindow,omitempty"`
	FreshWindow          string `json:"freshWindow,omitempty"`
	ProviderChoice       string `json:"providerChoice,omitempty"`
	ReuseProviders       string `json:"reuseProviders,omitempty"`
	SetupProviders       string `json:"setupProviders,omitempty"`
	WindowCancel         string `json:"windowCancel,omitempty"`
	WindowError          string `json:"windowError,omitempty"`
	CloseWindow          string `json:"closeWindow,omitempty"`
	QuitShort            string `json:"quitShort,omitempty"`
	Edit                 string `json:"edit,omitempty"`
	Undo                 string `json:"undo,omitempty"`
	Redo                 string `json:"redo,omitempty"`
	Cut                  string `json:"cut,omitempty"`
	Copy                 string `json:"copy,omitempty"`
	Paste                string `json:"paste,omitempty"`
	PasteAsText          string `json:"pasteAsText,omitempty"`
	Delete               string `json:"delete,omitempty"`
	SelectAll            string `json:"selectAll,omitempty"`
	View                 string `json:"view,omitempty"`
	ToggleSidebar        string `json:"toggleSidebar,omitempty"`
	Reload               string `json:"reload,omitempty"`
	ForceReload          string `json:"forceReload,omitempty"`
	ToggleDeveloperTools string `json:"toggleDeveloperTools,omitempty"`
	ActualSize           string `json:"actualSize,omitempty"`
	ZoomIn               string `json:"zoomIn,omitempty"`
	ZoomOut              string `json:"zoomOut,omitempty"`
	ToggleFullScreen     string `json:"toggleFullScreen,omitempty"`
	Navigate             string `json:"navigate,omitempty"`
	NavBots              string `json:"navBots,omitempty"`
	NavInbox             string `json:"navInbox,omitempty"`
	NavProjects          string `json:"navProjects,omitempty"`
	NavSchedules         string `json:"navSchedules,omitempty"`
	NavAccounts          string `json:"navAccounts,omitempty"`
	NavApprovals         string `json:"navApprovals,omitempty"`
	NavSettings          string `json:"navSettings,omitempty"`
	Window               string `json:"window,omitempty"`
	Minimize             string `json:"minimize,omitempty"`
	Zoom                 string `json:"zoom,omitempty"`
	BringAllToFront      string `json:"bringAllToFront,omitempty"`
	Help                 string `json:"help,omitempty"`
}

// ApplicationMenuState carries the current version, update action state, and localized menu bar labels.
type ApplicationMenuState struct {
	Version      string                 `json:"version,omitempty"`
	UpdateAction string                 `json:"updateAction,omitempty"`
	Labels       *ApplicationMenuLabels `json:"labels,omitempty"`
}

// RunningTaskItem describes an active thread or bot run synced from the UI for quit confirmation
// and next-launch recovery.
type RunningTaskItem struct {
	EnvironmentID string  `json:"environmentId"`
	ThreadID      string  `json:"threadId"`
	RunID         *string `json:"runId,omitempty"`
	Title         string  `json:"title"`
	Subtitle      string  `json:"subtitle,omitempty"`
	Kind          string  `json:"kind"`
	BotID         string  `json:"botId,omitempty"`
	StartedAt     string  `json:"startedAt,omitempty"`
}

// QuitPromptLabels holds optional localized labels for the native quit confirmation dialog.
type QuitPromptLabels struct {
	Title   string `json:"title,omitempty"`
	Message string `json:"message,omitempty"`
	Cancel  string `json:"cancel,omitempty"`
	Quit    string `json:"quit,omitempty"`
}

// RunningTasksState carries the live running tasks summary and quit-confirmation preference.
type RunningTasksState struct {
	ConfirmQuitWithRunningTasks bool              `json:"confirmQuitWithRunningTasks"`
	Tasks                       []RunningTaskItem `json:"tasks"`
	Labels                      *QuitPromptLabels `json:"labels,omitempty"`
}

// InterruptedTasksSnapshot is persisted when the app force-quits while tasks are still running.
type InterruptedTasksSnapshot struct {
	InterruptedAt string            `json:"interruptedAt"`
	Tasks         []RunningTaskItem `json:"tasks"`
}

// DroppedFileEntry describes one OS file or directory dropped onto the native Wails window.
type DroppedFileEntry struct {
	Index       int    `json:"index"`
	Path        string `json:"path"`
	Name        string `json:"name"`
	Size        int64  `json:"size"`
	MimeType    string `json:"mimeType"`
	IsDirectory bool   `json:"isDirectory"`
}

type droppedFileBatch struct {
	createdAt time.Time
	entries   []DroppedFileEntry
}

// DesktopAppBranding matches @t3tools/contracts DesktopAppBranding.
type DesktopAppBranding struct {
	BaseName    string `json:"baseName"`
	StageLabel  string `json:"stageLabel"`
	DisplayName string `json:"displayName"`
}

// DesktopEnvironmentBootstrap matches @t3tools/contracts DesktopEnvironmentBootstrap.
type DesktopEnvironmentBootstrap struct {
	ID             string  `json:"id"`
	Label          string  `json:"label"`
	RunningDistro  *string `json:"runningDistro"`
	HTTPBaseURL    *string `json:"httpBaseUrl"`
	WSBaseURL      *string `json:"wsBaseUrl"`
	BootstrapToken string  `json:"bootstrapToken,omitempty"`
}

// DesktopServerExposureState matches @t3tools/contracts DesktopServerExposureState.
type DesktopServerExposureState struct {
	Mode                  string  `json:"mode"`
	EndpointURL           *string `json:"endpointUrl"`
	AdvertisedHost        *string `json:"advertisedHost"`
	TailscaleServeEnabled bool    `json:"tailscaleServeEnabled"`
	TailscaleServePort    int     `json:"tailscaleServePort"`
}

// AdvertisedEndpointProvider describes the provider of an advertised endpoint.
type AdvertisedEndpointProvider struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Kind    string `json:"kind"`
	IsAddon bool   `json:"isAddon"`
}

// AdvertisedEndpointCompatibility describes client compatibility for an endpoint.
type AdvertisedEndpointCompatibility struct {
	HostedHttpsApp string `json:"hostedHttpsApp"`
	DesktopApp     string `json:"desktopApp"`
}

// AdvertisedEndpoint matches @t3tools/contracts AdvertisedEndpoint.
type AdvertisedEndpoint struct {
	ID            string                          `json:"id"`
	Label         string                          `json:"label"`
	Provider      AdvertisedEndpointProvider      `json:"provider"`
	HTTPBaseURL   string                          `json:"httpBaseUrl"`
	WSBaseURL     string                          `json:"wsBaseUrl"`
	Reachability  string                          `json:"reachability"`
	Compatibility AdvertisedEndpointCompatibility `json:"compatibility"`
	Source        string                          `json:"source"`
	Status        string                          `json:"status"`
	IsDefault     bool                            `json:"isDefault,omitempty"`
	Description   string                          `json:"description,omitempty"`
}

// DiscoveredSSHHost matches @t3tools/contracts DesktopDiscoveredSshHost.
type DiscoveredSSHHost struct {
	Alias    string  `json:"alias"`
	Hostname string  `json:"hostname"`
	Username *string `json:"username"`
	Port     *int    `json:"port"`
	Source   string  `json:"source,omitempty"`
}

// PickedThemeFile matches @t3tools/contracts PickedThemeFile.
type PickedThemeFile struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
	Text string `json:"text"`
}

// DesktopUpdateState matches @t3tools/contracts DesktopUpdateState.
type DesktopUpdateState = updater.State

// DesktopCLICommandState matches @t3tools/contracts DesktopCliCommandState.
type DesktopCLICommandState struct {
	Supported     bool    `json:"supported"`
	InstalledPath *string `json:"installedPath"`
	OnPath        bool    `json:"onPath"`
	LauncherPath  *string `json:"launcherPath"`
}

type desktopBridgeInitPayload struct {
	Nonce                      string                        `json:"nonce"`
	Branding                   DesktopAppBranding            `json:"branding"`
	RelayTelemetryEnabled      bool                          `json:"relayTelemetryEnabled"`
	ClientPlatform             string                        `json:"clientPlatform"`
	SystemLocale               string                        `json:"systemLocale"`
	PreferredSystemLanguages   []string                      `json:"preferredSystemLanguages"`
	PrimaryPasteEnabled        bool                          `json:"primaryPasteEnabled"`
	LocalEnvironmentBootstraps []DesktopEnvironmentBootstrap `json:"localEnvironmentBootstraps"`
	LocalEnvironmentEnabled    bool                          `json:"localEnvironmentEnabled"`
	Fullscreen                 bool                          `json:"fullscreen"`
	ZoomFactor                 float64                       `json:"zoomFactor"`
	AppVersion                 string                        `json:"appVersion"`
	WebBundleVersion           string                        `json:"webBundleVersion,omitempty"`
}

type persistedDesktopSettings struct {
	LocalEnvironmentEnabled bool   `json:"localEnvironmentEnabled"`
	ServerExposureMode      string `json:"serverExposureMode"`
	TailscaleServeEnabled   bool   `json:"tailscaleServeEnabled"`
	TailscaleServePort      int    `json:"tailscaleServePort"`
	UpdateChannel           string `json:"updateChannel"`
	AutoDownloadUpdates     bool   `json:"autoDownloadUpdates"`
	AutoInstallOnIdle       bool   `json:"autoInstallOnIdle"`
	Theme                   string `json:"theme,omitempty"`
}

// AssetHandlerOptions configures the Wails asset, bridge, IPC, and gateway proxy handler.
type AssetHandlerOptions struct {
	BaseDir             string
	DesktopStateDir     string
	WebDistDir          string
	WebBundleVersion    string
	WebOTAManager       *updater.WebOTAManager
	WebOTAInitialDelay  time.Duration
	WebOTACheckInterval time.Duration
	ApplyServerOTA      func(ctx context.Context, serverDir string, entryPath string, version string) error
	DevURL              string
	GatewayURL          string
	GatewayHandler      http.Handler
	GatewayHTTPURL      string
	GatewayWSURL        string
	AppVersion          string
	BackendURL          string
	Updater             *updater.Manager
	UpdaterContext      context.Context
	BridgeNonce         string
	BootstrapToken      func() string
	BearerToken         func(ctx context.Context) (string, error)
	LocalSecret         string
	NativeUI            NativeShellHooks
	OpenExternalFunc    func(url string) error
	HTTPClient          *http.Client
}

// AssetHandler serves the SPA frontend (static dist or Vite dev proxy), injects the Wails
// desktop bridge at the top of <head>, authenticates desktop IPC calls via a per-process nonce,
// and proxies control-plane API/WebSocket/SSE endpoints to the Go gateway.
type AssetHandler struct {
	mu                sync.RWMutex
	baseDir           string
	desktopStateDir   string
	webDistDir        string
	webBundleVersion  string
	pendingOTAVersion string
	webOTA            *updater.WebOTAManager
	applyServerOTA    func(ctx context.Context, serverDir string, entryPath string, version string) error
	otaApplyMu        sync.Mutex
	pendingOTA        *pendingDesktopOTA
	devURL            string
	gatewayHTTPURL    string
	gatewayWSURL      string
	appVersion        string
	nonce             string
	bootstrapToken    func() string
	bearerToken       func(ctx context.Context) (string, error)
	localSecret       string
	nativeUI          NativeShellHooks
	openExternalFunc  func(url string) error
	httpClient        *http.Client
	gatewayHandler    http.Handler
	gatewayProxy      *httputil.ReverseProxy
	devProxy          *httputil.ReverseProxy
	updater           *updater.Manager
	updaterOwned      bool
	updaterCtx        context.Context
	updaterCancel     context.CancelFunc
	closeOnce         sync.Once
	droppedMu         sync.Mutex
	droppedBatches    map[string]droppedFileBatch
	authCallbackMu    sync.Mutex
	authCallbacks     map[string]*providerAuthCallbackSession
	sshManager        *sshTunnelManager
}

// NewAssetHandler constructs an AssetHandler from options.
func NewAssetHandler(opts AssetHandlerOptions) (*AssetHandler, error) {
	nonce := strings.TrimSpace(opts.BridgeNonce)
	if nonce == "" {
		raw := make([]byte, 32)
		if _, err := rand.Read(raw); err != nil {
			return nil, fmt.Errorf("generate bridge nonce: %w", err)
		}
		nonce = hex.EncodeToString(raw)
	}

	appVersion := strings.TrimSpace(opts.AppVersion)
	if appVersion == "" {
		appVersion = defaultAppVersion
	}

	stateDir := strings.TrimSpace(opts.DesktopStateDir)
	if stateDir == "" && opts.BaseDir != "" {
		stateDir = filepath.Join(opts.BaseDir, "desktop-state")
	}

	httpClient := opts.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 15 * time.Second}
	}

	h := &AssetHandler{
		baseDir:          strings.TrimSpace(opts.BaseDir),
		desktopStateDir:  stateDir,
		webDistDir:       strings.TrimSpace(opts.WebDistDir),
		webBundleVersion: strings.TrimSpace(opts.WebBundleVersion),
		webOTA:           opts.WebOTAManager,
		applyServerOTA:   opts.ApplyServerOTA,
		devURL:           strings.TrimSpace(opts.DevURL),
		gatewayHTTPURL:   strings.TrimSpace(opts.GatewayHTTPURL),
		gatewayWSURL:     strings.TrimSpace(opts.GatewayWSURL),
		appVersion:       appVersion,
		nonce:            nonce,
		bootstrapToken:   opts.BootstrapToken,
		bearerToken:      opts.BearerToken,
		localSecret:      strings.TrimSpace(opts.LocalSecret),
		nativeUI:         opts.NativeUI,
		openExternalFunc: opts.OpenExternalFunc,
		httpClient:       httpClient,
		gatewayHandler:   opts.GatewayHandler,
		sshManager:       newSSHTunnelManager(stateDir, httpClient),
	}

	if h.gatewayHTTPURL == "" && opts.GatewayURL != "" {
		h.gatewayHTTPURL = ensureTrailingSlash(opts.GatewayURL)
	}
	if h.gatewayWSURL == "" && h.gatewayHTTPURL != "" {
		h.gatewayWSURL = httpToWSBaseURL(h.gatewayHTTPURL)
	}

	if gw := strings.TrimSpace(opts.GatewayURL); gw != "" {
		target, err := url.Parse(gw)
		if err != nil {
			return nil, fmt.Errorf("parse GatewayURL %q: %w", gw, err)
		}
		h.gatewayProxy = h.buildGatewayProxy(target)
	}

	if h.devURL != "" {
		target, err := url.Parse(h.devURL)
		if err != nil {
			return nil, fmt.Errorf("parse DevURL %q: %w", h.devURL, err)
		}
		proxy := httputil.NewSingleHostReverseProxy(target)
		proxy.FlushInterval = -1
		origDirector := proxy.Director
		proxy.Director = func(req *http.Request) {
			origDirector(req)
			req.Host = target.Host
			// Ensure Vite returns uncompressed HTML so ModifyResponse can inject the bridge cleanly.
			req.Header.Del("Accept-Encoding")
		}
		proxy.ModifyResponse = func(resp *http.Response) error {
			ct := strings.ToLower(resp.Header.Get("Content-Type"))
			if !strings.Contains(ct, "text/html") {
				return nil
			}
			body, err := io.ReadAll(io.LimitReader(resp.Body, 16*1024*1024))
			_ = resp.Body.Close()
			if err != nil {
				return err
			}
			injected := InjectBridgeScript(body)
			resp.Body = io.NopCloser(bytes.NewReader(injected))
			resp.ContentLength = int64(len(injected))
			resp.Header.Set("Content-Length", strconv.Itoa(len(injected)))
			resp.Header.Set("Cache-Control", "no-store")
			return nil
		}
		proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
			writeJSONError(w, http.StatusBadGateway, fmt.Sprintf("dev server proxy error: %v", err))
		}
		h.devProxy = proxy
	}

	parentUpdaterCtx := opts.UpdaterContext
	if parentUpdaterCtx == nil {
		parentUpdaterCtx = context.Background()
	}
	updaterCtx, updaterCancel := context.WithCancel(parentUpdaterCtx)
	h.updaterCtx = updaterCtx
	h.updaterCancel = updaterCancel

	if opts.Updater != nil {
		h.updater = opts.Updater
		h.updaterOwned = false
		if h.webBundleVersion != "" {
			h.updater.SetWebOTAVersion(h.webBundleVersion)
		}
	} else {
		settings := h.loadDesktopSettings()
		autoDownload := settings.AutoDownloadUpdates
		autoInstallOnIdle := settings.AutoInstallOnIdle
		h.updater = updater.NewManager(updater.Options{
			BackendURL:        opts.BackendURL,
			CurrentVersion:    h.appVersion,
			WebOTAVersion:     h.webBundleVersion,
			Channel:           settings.UpdateChannel,
			StateDir:          h.desktopStateDir,
			HTTPClient:        opts.HTTPClient,
			AutoDownload:      &autoDownload,
			AutoInstallOnIdle: &autoInstallOnIdle,
			OpenExternalFunc: func(targetURL string) error {
				h.mu.RLock()
				hooks := h.nativeUI
				h.mu.RUnlock()
				return h.openExternal(targetURL, hooks)
			},
			RequestQuitFunc: func() {
				h.mu.RLock()
				hooks := h.nativeUI
				h.mu.RUnlock()
				if hooks.RequestQuitForUpdate != nil {
					hooks.RequestQuitForUpdate()
				}
			},
		})
		h.updaterOwned = true
		if strings.TrimSpace(opts.BackendURL) != "" {
			h.updater.Start(updaterCtx)
		}
	}

	if h.webOTA != nil && h.devURL == "" {
		initialDelay := opts.WebOTAInitialDelay
		if initialDelay <= 0 {
			initialDelay = updater.DefaultInitialDelay
		}
		checkInterval := opts.WebOTACheckInterval
		if checkInterval <= 0 {
			checkInterval = updater.DefaultCheckInterval
		}
		go h.runWebOTALoop(updaterCtx, initialDelay, checkInterval)
	}

	return h, nil
}

// Close stops background updater work and closes active update SSE streams.
func (h *AssetHandler) Close() {
	if h == nil {
		return
	}
	h.closeOnce.Do(func() {
		h.cancelAllProviderAuthCallbacks()
		if h.sshManager != nil {
			h.sshManager.Close()
		}
		if h.updaterCancel != nil {
			h.updaterCancel()
		}
		if h.updaterOwned && h.updater != nil {
			h.updater.Stop()
		}
	})
}

// SetNativeHooks updates the native UI callbacks (called by RunDesktop once window/dialogs exist).
func (h *AssetHandler) SetNativeHooks(hooks NativeShellHooks) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.nativeUI = hooks
}

// AppVersion returns the desktop application semantic version string.
func (h *AssetHandler) AppVersion() string {
	if h == nil || strings.TrimSpace(h.appVersion) == "" {
		return defaultAppVersion
	}
	return h.appVersion
}

// Updater returns the desktop auto-update manager, if configured.
func (h *AssetHandler) Updater() *updater.Manager {
	if h == nil {
		return nil
	}
	return h.updater
}

// ApplyWebOTA atomically switches the served static Web UI directory to a verified Web OTA bundle
// and notifies the desktop updater so open windows can hot-reload without interrupting backend tasks.
func (h *AssetHandler) ApplyWebOTA(dir string, version string) bool {
	if h == nil {
		return false
	}
	trimmedDir := strings.TrimSpace(dir)
	trimmedVer := strings.TrimSpace(version)
	if trimmedDir == "" || trimmedVer == "" {
		return false
	}
	info, err := os.Stat(filepath.Join(trimmedDir, "index.html"))
	if err != nil || info.IsDir() {
		return false
	}

	h.mu.Lock()
	h.webDistDir = trimmedDir
	h.webBundleVersion = trimmedVer
	h.mu.Unlock()

	if h.updater != nil {
		h.updater.SetWebOTAVersion(trimmedVer)
	}
	return true
}

type pendingDesktopOTA struct {
	version     string
	webDir      string
	serverDir   string
	serverEntry string
}

// CheckWebOTA checks the configured WebOTAManager for a newer Desktop OTA (Web UI + optional
// Node server bundle). Web-only updates hot-swap immediately; bundles with a server update
// restart the managed Node server immediately when idle or defer cleanly until running tasks finish.
func (h *AssetHandler) CheckWebOTA(ctx context.Context) (bool, string, error) {
	if !h.beginOTACheck() {
		return false, "", nil
	}
	return h.finishOTACheck(ctx)
}

// Mark the check before returning a native installer result to the WebView.
func (h *AssetHandler) beginOTACheck() bool {
	if h == nil || h.webOTA == nil || h.devURL != "" || !h.otaApplyMu.TryLock() {
		return false
	}
	if h.pendingOTA == nil {
		h.updater.SetOTA("checking", "")
	}
	return true
}

func (h *AssetHandler) finishOTACheck(ctx context.Context) (bool, string, error) {
	defer h.otaApplyMu.Unlock()
	if h.pendingOTA != nil {
		version := h.pendingOTA.version
		return false, version, h.applyPendingLocked(ctx, false)
	}
	res, err := h.webOTA.CheckAndApplyBundleWithProgress(ctx, func(version string) { h.updater.SetOTA("downloading", version) })
	if err != nil {
		h.updater.SetOTA("error", "")
		return false, "", err
	}
	if !res.WebApplied && !res.ServerApplied {
		h.updater.SetOTA("", "")
		return false, res.Version, nil
	}
	if res.WebDir == "" {
		h.updater.SetOTA("error", res.Version)
		return false, res.Version, errors.New("staged web OTA directory missing index.html")
	}
	if res.ServerApplied && h.applyServerOTA != nil {
		h.pendingOTA = &pendingDesktopOTA{version: res.Version, webDir: res.WebDir, serverDir: res.ServerDir, serverEntry: res.ServerEntry}
		h.mu.Lock()
		h.pendingOTAVersion = res.Version
		h.mu.Unlock()
		if err := h.applyPendingLocked(ctx, false); err != nil {
			return false, res.Version, err
		}
	} else if !h.ApplyWebOTA(res.WebDir, res.Version) {
		h.updater.SetOTA("error", res.Version)
		return false, res.Version, errors.New("cannot activate web OTA")
	}
	return true, res.Version, nil
}

func (h *AssetHandler) applyPendingLocked(ctx context.Context, force bool) error {
	pending := h.pendingOTA
	if pending == nil {
		return nil
	}
	if !force && h.updater.RunningTasksCount() > 0 {
		h.updater.SetOTA("waiting", pending.version)
		return nil
	}
	h.updater.SetOTA("applying", pending.version)
	if err := h.applyServerOTA(ctx, pending.serverDir, pending.serverEntry, pending.version); err != nil {
		h.updater.SetOTA("error", pending.version)
		return err
	}
	if !h.ApplyWebOTA(pending.webDir, pending.version) {
		h.updater.SetOTA("error", pending.version)
		return errors.New("cannot activate web OTA")
	}
	h.pendingOTA = nil
	h.mu.Lock()
	h.pendingOTAVersion = ""
	h.mu.Unlock()
	return nil
}

func (h *AssetHandler) applyPendingOTA(expected string) bool {
	h.otaApplyMu.Lock()
	defer h.otaApplyMu.Unlock()
	if h.pendingOTA == nil || (expected != "" && h.pendingOTA.version != expected) {
		return false
	}
	return h.applyPendingLocked(h.updaterCtx, expected != "") == nil
}

func (h *AssetHandler) runWebOTALoop(ctx context.Context, initialDelay time.Duration, checkInterval time.Duration) {
	timer := time.NewTimer(initialDelay)
	select {
	case <-ctx.Done():
		timer.Stop()
		return
	case <-timer.C:
	}
	_, _, _ = h.CheckWebOTA(ctx)

	ticker := time.NewTicker(checkInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			_, _, _ = h.CheckWebOTA(ctx)
		}
	}
}

// isTrustedLocalShellRequest reports whether an incoming request to the desktop shell
// AssetHandler originated directly from the local Wails WebView or a direct loopback client
// (never forwarded through a relay or external proxy).
//
// Note: Wails v3's in-process assetserver assigns synthetic RFC 5737 RemoteAddr
// "192.0.2.1:1234" when dispatching custom-scheme WebView requests (assetserver_webview.go).
func isTrustedLocalShellRequest(r *http.Request) bool {
	if r == nil {
		return false
	}
	if strings.TrimSpace(r.Header.Get("X-Forwarded-For")) != "" ||
		strings.TrimSpace(r.Header.Get("Forwarded")) != "" ||
		strings.TrimSpace(r.Header.Get("X-Botvis-Relay-Forwarded")) != "" {
		return false
	}
	rawAddr := strings.TrimSpace(r.RemoteAddr)
	if rawAddr == "" {
		return true
	}
	host := rawAddr
	if h, _, err := net.SplitHostPort(rawAddr); err == nil {
		host = h
	}
	if host == "192.0.2.1" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (h *AssetHandler) buildGatewayProxy(target *url.URL) *httputil.ReverseProxy {
	return &httputil.ReverseProxy{
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			pr.Out.Host = target.Host
			if isTrustedLocalShellRequest(pr.In) {
				// Authenticate local WebView/iframe/asset requests to the loopback gateway
				// using X-Botvis-Local-Secret, except scoped /_botvis_app/ mounts which
				// must stay governed exclusively by their app-scoped capability grant.
				pr.Out.Header.Del("X-Forwarded-For")
				pr.Out.Header.Del("Forwarded")
				if strings.HasPrefix(pr.In.URL.Path, "/_botvis_app/") {
					pr.Out.Header.Del("X-Botvis-Local-Secret")
					pr.Out.Header.Del("X-Botvis-Bootstrap-Token")
					pr.Out.Header.Del("X-Desktop-Bootstrap-Token")
				} else if h.localSecret != "" && pr.Out.Header.Get("X-Botvis-Local-Secret") == "" {
					pr.Out.Header.Set("X-Botvis-Local-Secret", h.localSecret)
				}
			} else {
				// Remote or already-forwarded request: preserve forwarding chain and never
				// inject or forward the local desktop secret.
				pr.SetXForwarded()
				pr.Out.Header.Del("X-Botvis-Local-Secret")
			}
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			writeJSONError(w, http.StatusBadGateway, fmt.Sprintf("gateway proxy error: %v", err))
		},
	}
}

// SetGatewayEndpoints updates runtime gateway URLs after ephemeral port binding.
func (h *AssetHandler) SetGatewayEndpoints(gatewayURL string) error {
	target, err := url.Parse(strings.TrimSpace(gatewayURL))
	if err != nil {
		return err
	}
	proxy := h.buildGatewayProxy(target)

	h.mu.Lock()
	defer h.mu.Unlock()
	h.gatewayHTTPURL = ensureTrailingSlash(gatewayURL)
	h.gatewayWSURL = httpToWSBaseURL(h.gatewayHTTPURL)
	h.gatewayProxy = proxy
	return nil
}

// Nonce returns the active desktop bridge IPC nonce.
func (h *AssetHandler) Nonce() string {
	return h.nonce
}

// ServeHTTP dispatches bridge JS, authenticated IPC calls, gateway proxies, or frontend assets.
func (h *AssetHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	reqPath := r.URL.Path

	if reqPath == BridgePath {
		h.serveBridgeJS(w, r)
		return
	}

	if strings.HasPrefix(reqPath, IPCPrefix) {
		h.serveIPC(w, r)
		return
	}

	if isGatewayRoute(reqPath) {
		h.mu.RLock()
		gwHandler := h.gatewayHandler
		proxy := h.gatewayProxy
		h.mu.RUnlock()
		if gwHandler != nil {
			gwHandler.ServeHTTP(w, r)
			return
		}
		if proxy == nil {
			writeJSONError(w, http.StatusServiceUnavailable, "local gateway is not configured")
			return
		}
		proxy.ServeHTTP(w, r)
		return
	}

	if h.devProxy != nil {
		h.devProxy.ServeHTTP(w, r)
		return
	}

	h.serveWebDist(w, r)
}

func isGatewayRoute(reqPath string) bool {
	return reqPath == "/api" ||
		strings.HasPrefix(reqPath, "/api/") ||
		strings.HasPrefix(reqPath, "/_botvis_app/") ||
		reqPath == "/.well-known" ||
		strings.HasPrefix(reqPath, "/.well-known/") ||
		reqPath == "/ws" ||
		strings.HasPrefix(reqPath, "/ws/") ||
		reqPath == "/healthz"
}

// InjectBridgeScript inserts the Botvis desktop bridge script and the Wails v3 runtime
// module immediately after the opening <head> tag (case-insensitive) so window.desktopBridge
// is installed before any inline or module scripts execute and Wails drag/file-drop handlers
// are active in the WebView.
func InjectBridgeScript(html []byte) []byte {
	hasBridge := bytes.Contains(html, []byte(BridgePath))
	hasRuntime := bytes.Contains(html, []byte(WailsRuntimePath))
	if hasBridge && hasRuntime {
		return html
	}
	var tags []byte
	if !hasBridge {
		tags = append(tags, "\n    <script src=\""+BridgePath+"\"></script>"...)
	}
	if !hasRuntime {
		tags = append(tags, "\n    <script type=\"module\" src=\""+WailsRuntimePath+"\"></script>"...)
	}
	loc := headOpenTagPattern.FindIndex(html)
	if loc == nil {
		out := make([]byte, 0, len(tags)+len(html)+1)
		out = append(out, tags[1:]...)
		out = append(out, '\n')
		out = append(out, html...)
		return out
	}
	out := make([]byte, 0, len(html)+len(tags))
	out = append(out, html[:loc[1]]...)
	out = append(out, tags...)
	out = append(out, html[loc[1]:]...)
	return out
}

func (h *AssetHandler) serveBridgeJS(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	initPayload := h.buildInitPayload(r.Header.Get("X-Wails-Window-Name"))
	encoded, err := json.Marshal(initPayload)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "encode bridge init payload")
		return
	}

	var buf bytes.Buffer
	buf.WriteString("window.__BOTVIS_WAILS_INIT__ = ")
	buf.Write(encoded)
	buf.WriteString(";\n")
	buf.WriteString(assets.BridgeScript)

	w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(buf.Bytes())
}

func (h *AssetHandler) buildInitPayload(windowName string) desktopBridgeInitPayload {
	h.mu.RLock()
	hooks := h.nativeUI
	gwHTTP := h.gatewayHTTPURL
	gwWS := h.gatewayWSURL
	webBundleVer := h.webBundleVersion
	h.mu.RUnlock()

	settings := h.loadDesktopSettings()
	stageLabel := "Alpha"
	if h.devURL != "" {
		stageLabel = "Dev"
	}

	locale := detectSystemLocale()
	preferredLanguages := detectPreferredSystemLanguages()
	fullscreen, zoomFactor := false, 1.0
	if hooks.GetWindowState != nil {
		fullscreen, zoomFactor = hooks.GetWindowState(windowName)
		if zoomFactor <= 0 {
			zoomFactor = 1
		}
	}

	bootstraps := make([]DesktopEnvironmentBootstrap, 0, 1)
	if settings.LocalEnvironmentEnabled && gwHTTP != "" && gwWS != "" {
		httpURL := gwHTTP
		wsURL := gwWS
		tok := ""
		if h.bootstrapToken != nil {
			tok = strings.TrimSpace(h.bootstrapToken())
		}
		bootstraps = append(bootstraps, DesktopEnvironmentBootstrap{
			ID:             primaryEnvironmentID,
			Label:          "Botvis Local",
			RunningDistro:  nil,
			HTTPBaseURL:    &httpURL,
			WSBaseURL:      &wsURL,
			BootstrapToken: tok,
		})
	}

	return desktopBridgeInitPayload{
		Nonce:                      h.nonce,
		Branding:                   DesktopAppBranding{BaseName: "Botvis", StageLabel: stageLabel, DisplayName: fmt.Sprintf("Botvis (%s)", stageLabel)},
		RelayTelemetryEnabled:      false,
		ClientPlatform:             electronClientPlatform(),
		SystemLocale:               locale,
		PreferredSystemLanguages:   preferredLanguages,
		PrimaryPasteEnabled:        true,
		LocalEnvironmentBootstraps: bootstraps,
		LocalEnvironmentEnabled:    settings.LocalEnvironmentEnabled,
		Fullscreen:                 fullscreen,
		ZoomFactor:                 zoomFactor,
		AppVersion:                 h.appVersion,
		WebBundleVersion:           webBundleVer,
	}
}

func (h *AssetHandler) serveWebDist(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	h.mu.RLock()
	distDir := h.webDistDir
	h.mu.RUnlock()
	if distDir == "" {
		writeJSONError(w, http.StatusNotFound, "web dist directory is not configured")
		return
	}

	cleanURLPath := path.Clean("/" + r.URL.Path)
	rel := strings.TrimPrefix(cleanURLPath, "/")
	if rel == "" {
		rel = "index.html"
	}

	rootAbs, err := filepath.Abs(distDir)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "resolve web dist path")
		return
	}
	candidate := filepath.Join(rootAbs, filepath.FromSlash(rel))
	if !isWithinRoot(rootAbs, candidate) {
		writeJSONError(w, http.StatusForbidden, "invalid asset path")
		return
	}

	info, statErr := os.Stat(candidate)
	if statErr == nil && !info.IsDir() {
		if rel == "index.html" {
			h.serveInjectedIndexHTML(w, r, candidate)
			return
		}
		h.serveStaticFile(w, r, candidate, info)
		return
	}

	// Missing explicit static files or files under /assets/ return 404 rather than HTML fallback.
	ext := strings.ToLower(path.Ext(cleanURLPath))
	if strings.HasPrefix(cleanURLPath, "/assets/") || staticAssetExts[ext] {
		http.NotFound(w, r)
		return
	}

	indexPath := filepath.Join(rootAbs, "index.html")
	h.serveInjectedIndexHTML(w, r, indexPath)
}

func (h *AssetHandler) serveInjectedIndexHTML(w http.ResponseWriter, r *http.Request, indexPath string) {
	raw, err := os.ReadFile(indexPath)
	if err != nil {
		if os.IsNotExist(err) {
			writeJSONError(w, http.StatusNotFound, "index.html not found in web dist; run pnpm build")
			return
		}
		writeJSONError(w, http.StatusInternalServerError, "read index.html")
		return
	}
	injected := InjectBridgeScript(raw)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(injected)
}

func (h *AssetHandler) serveStaticFile(w http.ResponseWriter, r *http.Request, filePath string, info os.FileInfo) {
	f, err := os.Open(filePath)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()

	if ct := contentTypeForExt(filepath.Ext(filePath)); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

func (h *AssetHandler) serveIPC(w http.ResponseWriter, r *http.Request) {
	action := strings.TrimPrefix(r.URL.Path, IPCPrefix)
	action, _ = url.PathUnescape(action)
	action = strings.TrimSpace(action)
	if action == "" {
		writeJSONError(w, http.StatusNotFound, "missing IPC action")
		return
	}

	if action == "updateEvents" {
		h.serveUpdateEvents(w, r)
		return
	}
	if action == "sshEvents" {
		h.serveSSHEvents(w, r)
		return
	}

	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "desktop IPC requires POST")
		return
	}

	presented := r.Header.Get(BridgeNonceHeader)
	if !constantTimeEqualString(presented, h.nonce) {
		writeJSONError(w, http.StatusForbidden, "invalid or missing desktop bridge nonce")
		return
	}

	if action == "saveMedia" {
		h.serveSaveMedia(w, r)
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, maxIPCBodyBytes+1))
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "failed to read IPC request body")
		return
	}
	if len(body) > maxIPCBodyBytes {
		writeJSONError(w, http.StatusRequestEntityTooLarge, "IPC request body too large")
		return
	}

	h.mu.RLock()
	hooks := h.nativeUI
	h.mu.RUnlock()

	switch action {
	case "readDroppedFile":
		h.serveReadDroppedFile(w, body)

	case "pickFolder":
		var req struct {
			InitialPath string `json:"initialPath"`
		}
		_ = decodeOptionalJSON(body, &req)
		if !h.loadDesktopSettings().LocalEnvironmentEnabled {
			writeJSON(w, http.StatusOK, nil)
			return
		}
		if hooks.PickFolder == nil {
			writeJSON(w, http.StatusOK, nil)
			return
		}
		selected, err := hooks.PickFolder(r.Context(), strings.TrimSpace(req.InitialPath))
		if err != nil || strings.TrimSpace(selected) == "" {
			writeJSON(w, http.StatusOK, nil)
			return
		}
		writeJSON(w, http.StatusOK, selected)

	case "pickProjectFavicon":
		var req struct {
			InitialPath string `json:"initialPath"`
		}
		_ = decodeOptionalJSON(body, &req)
		if !h.loadDesktopSettings().LocalEnvironmentEnabled || hooks.PickProjectFavicon == nil {
			writeJSON(w, http.StatusOK, nil)
			return
		}
		selected, err := hooks.PickProjectFavicon(r.Context(), strings.TrimSpace(req.InitialPath))
		if err != nil || strings.TrimSpace(selected) == "" {
			writeJSON(w, http.StatusOK, nil)
			return
		}
		writeJSON(w, http.StatusOK, selected)

	case "pickThemeFiles":
		if hooks.PickThemeFiles == nil {
			writeJSON(w, http.StatusOK, nil)
			return
		}
		paths, err := hooks.PickThemeFiles(r.Context())
		if err != nil || len(paths) == 0 {
			writeJSON(w, http.StatusOK, nil)
			return
		}
		files := make([]PickedThemeFile, 0, len(paths))
		for _, p := range paths {
			name := filepath.Base(p)
			st, stErr := os.Stat(p)
			if stErr != nil {
				files = append(files, PickedThemeFile{Name: name, Size: 0, Text: ""})
				continue
			}
			if st.Size() > maxThemeFileBytes {
				files = append(files, PickedThemeFile{Name: name, Size: st.Size(), Text: ""})
				continue
			}
			raw, rdErr := os.ReadFile(p)
			if rdErr != nil {
				files = append(files, PickedThemeFile{Name: name, Size: 0, Text: ""})
				continue
			}
			files = append(files, PickedThemeFile{Name: name, Size: st.Size(), Text: string(raw)})
		}
		writeJSON(w, http.StatusOK, files)

	case "openExternal":
		var req struct {
			URL string `json:"url"`
		}
		if err := json.Unmarshal(body, &req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid openExternal payload")
			return
		}
		if !isSafeExternalURL(req.URL) {
			writeJSON(w, http.StatusOK, false)
			return
		}
		err := h.openExternal(req.URL, hooks)
		writeJSON(w, http.StatusOK, err == nil)

	case "receiveProviderAuthCallback":
		var req struct {
			AuthorizationURL string `json:"authorizationUrl"`
		}
		if err := json.Unmarshal(body, &req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid receiveProviderAuthCallback payload")
			return
		}
		callbackURL, err := h.receiveProviderAuthCallback(r.Context(), req.AuthorizationURL, hooks)
		if err != nil {
			status := http.StatusInternalServerError
			switch {
			case errors.Is(err, errInvalidProviderAuthURL):
				status = http.StatusBadRequest
			case errors.Is(err, errProviderAuthCallbackCancel):
				status = http.StatusConflict
			case errors.Is(err, errProviderAuthCallbackTimeout):
				status = http.StatusRequestTimeout
			}
			writeJSONError(w, status, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"callbackUrl": callbackURL})

	case "cancelProviderAuthCallback":
		var req struct {
			AuthorizationURL string `json:"authorizationUrl"`
		}
		_ = decodeOptionalJSON(body, &req)
		h.cancelProviderAuthCallback(req.AuthorizationURL)
		writeJSON(w, http.StatusOK, map[string]any{})

	case "openSystemSettings":
		var req struct {
			Pane string `json:"pane"`
		}
		_ = decodeOptionalJSON(body, &req)
		if runtime.GOOS != "darwin" {
			writeJSON(w, http.StatusOK, false)
			return
		}
		paneURL, ok := macSystemSettingsURL(req.Pane)
		if !ok {
			writeJSON(w, http.StatusOK, false)
			return
		}
		err := h.openExternal(paneURL, hooks)
		writeJSON(w, http.StatusOK, err == nil)

	case "checkSystemPermission":
		writeJSON(w, http.StatusOK, false)

	case "revealWindow":
		if hooks.RevealWindow != nil {
			hooks.RevealWindow()
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "openNewWindow":
		var req struct {
			Route string `json:"route"`
		}
		if decodeOptionalJSON(body, &req) != nil || (req.Route != "" &&
			(!strings.HasPrefix(req.Route, "/") || strings.HasPrefix(req.Route, "//") || strings.ContainsAny(req.Route, "\\#\r\n"))) {
			writeJSONError(w, http.StatusBadRequest, "invalid window route")
			return
		}
		if hooks.OpenNewWindow != nil {
			hooks.OpenNewWindow(r.Header.Get("X-Wails-Window-Name"), req.Route)
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "toggleWindowMaximise":
		if hooks.ToggleWindowMaximise != nil {
			hooks.ToggleWindowMaximise(r.Header.Get("X-Wails-Window-Name"))
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "setTheme":
		var req struct {
			Theme string `json:"theme"`
		}
		if err := json.Unmarshal(body, &req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid setTheme payload")
			return
		}
		switch req.Theme {
		case "light", "dark", "system":
		default:
			writeJSONError(w, http.StatusBadRequest, "theme must be light, dark, or system")
			return
		}
		settings := h.loadDesktopSettings()
		settings.Theme = req.Theme
		_ = h.saveDesktopSettings(settings)
		if hooks.SetTheme != nil {
			hooks.SetTheme(r.Header.Get("X-Wails-Window-Name"), req.Theme)
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "getNotificationPermission":
		permission := "unsupported"
		if hooks.GetNotificationPermission != nil {
			permission = hooks.GetNotificationPermission()
		}
		writeJSON(w, http.StatusOK, map[string]any{"permission": permission})

	case "requestNotificationPermission":
		permission := "unsupported"
		if hooks.RequestNotificationPermission != nil {
			permission = hooks.RequestNotificationPermission()
		}
		writeJSON(w, http.StatusOK, map[string]any{"permission": permission})

	case "showNotification":
		var req NativeNotificationInput
		if err := decodeOptionalJSON(body, &req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid showNotification payload")
			return
		}
		shown := false
		if hooks.ShowNotification != nil {
			ok, err := hooks.ShowNotification(req)
			if err == nil {
				shown = ok
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"shown": shown})

	case "closeNotification":
		var req struct {
			ID string `json:"id"`
		}
		_ = decodeOptionalJSON(body, &req)
		if hooks.CloseNotification != nil {
			hooks.CloseNotification(req.ID)
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "setNotificationBadge":
		var req struct {
			Count int    `json:"count"`
			Image string `json:"image"`
		}
		_ = decodeOptionalJSON(body, &req)
		if hooks.SetNotificationBadge != nil {
			hooks.SetNotificationBadge(req.Count, req.Image)
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "setTrayUnreadState":
		var req TrayUnreadState
		_ = decodeOptionalJSON(body, &req)
		if hooks.SetTrayUnreadState != nil {
			hooks.SetTrayUnreadState(req)
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "setApplicationMenuState":
		var req ApplicationMenuState
		_ = decodeOptionalJSON(body, &req)
		if hooks.SetApplicationMenuState != nil {
			hooks.SetApplicationMenuState(req)
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "setRunningTasksState":
		var req RunningTasksState
		_ = decodeOptionalJSON(body, &req)
		if hooks.SetRunningTasksState != nil {
			hooks.SetRunningTasksState(req)
		}
		if h.updater != nil {
			h.updater.SetRunningTasksCount(len(req.Tasks))
		}
		if len(req.Tasks) == 0 && h.webOTA != nil {
			go h.applyPendingOTA("")
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "getInterruptedTasks":
		snapshot, err := h.LoadInterruptedTasks()
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, snapshot)

	case "clearInterruptedTasks":
		if err := h.ClearInterruptedTasks(); err != nil {
			writeJSONError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "showContextMenu":
		var req struct {
			Items    []ContextMenuItem    `json:"items"`
			Position *ContextMenuPosition `json:"position"`
			Source   string               `json:"source"`
		}
		_ = decodeOptionalJSON(body, &req)
		if hooks.ShowContextMenu != nil {
			choice, handled, err := hooks.ShowContextMenu(r.Context(), req.Items, req.Position, req.Source)
			if err == nil && handled {
				if choice == "" {
					writeJSON(w, http.StatusOK, nil)
				} else {
					writeJSON(w, http.StatusOK, choice)
				}
				return
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"fallback": true})

	case "getClientSettings":
		raw, err := h.readStateFile("client-settings.json")
		if err != nil {
			if os.IsNotExist(err) {
				writeJSON(w, http.StatusOK, nil)
				return
			}
			writeJSONError(w, http.StatusInternalServerError, "read client settings")
			return
		}
		trimmed := bytes.TrimSpace(raw)
		if len(trimmed) == 0 || !json.Valid(trimmed) {
			writeJSON(w, http.StatusOK, nil)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(trimmed)

	case "setClientSettings":
		trimmed := bytes.TrimSpace(body)
		if len(trimmed) == 0 || trimmed[0] != '{' || !json.Valid(trimmed) {
			writeJSONError(w, http.StatusBadRequest, "client settings must be a JSON object")
			return
		}
		if err := h.writeStateFile("client-settings.json", append(trimmed, '\n')); err != nil {
			writeJSONError(w, http.StatusInternalServerError, "persist client settings")
			return
		}
		if hooks.OnClientSettingsSaved != nil {
			hooks.OnClientSettingsSaved(trimmed)
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "getConnectionCatalog":
		raw, err := h.readStateFile("connection-catalog.json")
		if err != nil {
			if os.IsNotExist(err) {
				writeJSON(w, http.StatusOK, nil)
				return
			}
			writeJSONError(w, http.StatusInternalServerError, "read connection catalog")
			return
		}
		var doc struct {
			Catalog *string `json:"catalog"`
		}
		if err := json.Unmarshal(raw, &doc); err == nil && doc.Catalog != nil {
			writeJSON(w, http.StatusOK, *doc.Catalog)
			return
		}
		writeJSON(w, http.StatusOK, string(bytes.TrimSpace(raw)))

	case "setConnectionCatalog":
		var req struct {
			Catalog string `json:"catalog"`
		}
		if err := json.Unmarshal(body, &req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid connection catalog payload")
			return
		}
		encoded, err := json.Marshal(struct {
			Catalog string `json:"catalog"`
		}{Catalog: req.Catalog})
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "encode connection catalog")
			return
		}
		if err := h.writeStateFile("connection-catalog.json", append(encoded, '\n')); err != nil {
			writeJSONError(w, http.StatusInternalServerError, "persist connection catalog")
			return
		}
		writeJSON(w, http.StatusOK, true)

	case "getLocalEnvironmentBearerToken":
		token, err := h.resolveBearerToken(r.Context())
		if err != nil {
			writeJSONError(w, http.StatusServiceUnavailable, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, token)

	case "setLocalEnvironmentEnabled":
		var req struct {
			Enabled bool `json:"enabled"`
		}
		if err := json.Unmarshal(body, &req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid setLocalEnvironmentEnabled payload")
			return
		}
		settings := h.loadDesktopSettings()
		settings.LocalEnvironmentEnabled = req.Enabled
		if err := h.saveDesktopSettings(settings); err != nil {
			writeJSONError(w, http.StatusInternalServerError, "persist desktop settings")
			return
		}
		if hooks.OnLocalEnvChanged != nil {
			hooks.OnLocalEnvChanged(req.Enabled)
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "getHostEnvironmentId":
		envID := h.readHostEnvironmentID()
		if envID == "" {
			writeJSON(w, http.StatusOK, nil)
			return
		}
		writeJSON(w, http.StatusOK, envID)

	case "getServerExposureState":
		writeJSON(w, http.StatusOK, h.buildExposureState(h.loadDesktopSettings()))

	case "setServerExposureMode":
		var req struct {
			Mode string `json:"mode"`
		}
		if err := json.Unmarshal(body, &req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid exposure mode")
			return
		}
		if req.Mode != "local-only" && req.Mode != "network-accessible" {
			writeJSONError(w, http.StatusBadRequest, "mode must be local-only or network-accessible")
			return
		}
		settings := h.loadDesktopSettings()
		settings.ServerExposureMode = req.Mode
		if err := h.saveDesktopSettings(settings); err != nil {
			writeJSONError(w, http.StatusInternalServerError, "persist desktop settings")
			return
		}
		writeJSON(w, http.StatusOK, h.buildExposureState(settings))

	case "setTailscaleServeEnabled":
		var req struct {
			Enabled bool `json:"enabled"`
			Port    *int `json:"port"`
		}
		if err := json.Unmarshal(body, &req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid tailscale serve payload")
			return
		}
		settings := h.loadDesktopSettings()
		settings.TailscaleServeEnabled = req.Enabled
		if req.Port != nil && *req.Port > 0 && *req.Port <= 65535 {
			settings.TailscaleServePort = *req.Port
		}
		if err := h.saveDesktopSettings(settings); err != nil {
			writeJSONError(w, http.StatusInternalServerError, "persist desktop settings")
			return
		}
		writeJSON(w, http.StatusOK, h.buildExposureState(settings))

	case "getAdvertisedEndpoints":
		writeJSON(w, http.StatusOK, h.buildAdvertisedEndpoints())

	case "discoverSshHosts":
		hosts := discoverLocalSSHHosts()
		writeJSON(w, http.StatusOK, hosts)

	case "resolveSshHost":
		var req struct {
			Alias string `json:"alias"`
		}
		if err := json.Unmarshal(body, &req); err != nil || strings.TrimSpace(req.Alias) == "" {
			writeJSONError(w, http.StatusBadRequest, "alias is required")
			return
		}
		alias := strings.TrimSpace(req.Alias)
		resolved := resolveLocalSSHHost(alias)
		if h.sshManager != nil {
			sshResolved := h.sshManager.resolveTargetViaSSHConfig(r.Context(), DesktopSSHTarget{
				Alias:    alias,
				Hostname: resolved.Hostname,
				Username: resolved.Username,
				Port:     resolved.Port,
			})
			if sshResolved.Hostname != "" {
				resolved.Hostname = sshResolved.Hostname
			}
			if sshResolved.Username != nil {
				resolved.Username = sshResolved.Username
			}
			if sshResolved.Port != nil {
				resolved.Port = sshResolved.Port
			}
		}
		writeJSON(w, http.StatusOK, resolved)

	case "fetchSshEnvironmentDescriptor":
		var req struct {
			HTTPBaseURL string `json:"httpBaseUrl"`
		}
		if err := json.Unmarshal(body, &req); err != nil || !isHTTPOrHTTPS(req.HTTPBaseURL) {
			writeJSONError(w, http.StatusBadRequest, "valid httpBaseUrl required")
			return
		}
		h.proxyJSONGet(w, r.Context(), strings.TrimRight(req.HTTPBaseURL, "/")+"/.well-known/t3/environment", "")

	case "bootstrapSshBearerSession":
		var req struct {
			HTTPBaseURL string `json:"httpBaseUrl"`
			Credential  string `json:"credential"`
		}
		if err := json.Unmarshal(body, &req); err != nil || !isHTTPOrHTTPS(req.HTTPBaseURL) {
			writeJSONError(w, http.StatusBadRequest, "valid httpBaseUrl required")
			return
		}
		h.proxyBootstrapSession(w, r.Context(), strings.TrimRight(req.HTTPBaseURL, "/"), req.Credential)

	case "fetchSshSessionState":
		var req struct {
			HTTPBaseURL string `json:"httpBaseUrl"`
			BearerToken string `json:"bearerToken"`
		}
		if err := json.Unmarshal(body, &req); err != nil || !isHTTPOrHTTPS(req.HTTPBaseURL) {
			writeJSONError(w, http.StatusBadRequest, "valid httpBaseUrl required")
			return
		}
		h.proxyJSONGet(w, r.Context(), strings.TrimRight(req.HTTPBaseURL, "/")+"/api/auth/session", req.BearerToken)

	case "ensureSshEnvironment":
		var req struct {
			Target  DesktopSSHTarget        `json:"target"`
			Options DesktopSSHEnsureOptions `json:"options"`
		}
		if err := json.Unmarshal(body, &req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid SSH environment target")
			return
		}
		bootstrap, err := h.sshManager.EnsureEnvironment(r.Context(), req.Target, req.Options)
		if err != nil {
			writeJSONError(w, http.StatusBadGateway, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, bootstrap)

	case "testSshHost":
		var req struct {
			Target DesktopSSHTarget `json:"target"`
		}
		if err := json.Unmarshal(body, &req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid SSH host target")
			return
		}
		result := h.sshManager.TestHost(r.Context(), req.Target)
		writeJSON(w, http.StatusOK, result)

	case "openSshTerminal":
		var req struct {
			Target DesktopSSHTarget `json:"target"`
		}
		if err := json.Unmarshal(body, &req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid SSH host target")
			return
		}
		if err := h.sshManager.OpenTerminal(req.Target); err != nil {
			writeJSONError(w, http.StatusBadGateway, err.Error())
			return
		}
		w.WriteHeader(http.StatusNoContent)

	case "disconnectSshEnvironment":
		var req struct {
			Target DesktopSSHTarget `json:"target"`
		}
		if err := json.Unmarshal(body, &req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid SSH environment target")
			return
		}
		if err := h.sshManager.DisconnectEnvironment(r.Context(), req.Target); err != nil {
			writeJSONError(w, http.StatusBadGateway, err.Error())
			return
		}
		w.WriteHeader(http.StatusNoContent)

	case "resolveSshPasswordPrompt":
		var req struct {
			RequestID string  `json:"requestId"`
			Password  *string `json:"password"`
		}
		if err := json.Unmarshal(body, &req); err != nil || strings.TrimSpace(req.RequestID) == "" {
			writeJSONError(w, http.StatusBadRequest, "requestId is required")
			return
		}
		if err := h.sshManager.ResolvePasswordPrompt(req.RequestID, req.Password); err != nil {
			writeJSONError(w, http.StatusBadRequest, err.Error())
			return
		}
		w.WriteHeader(http.StatusNoContent)

	case "getUpdateState":
		writeJSON(w, http.StatusOK, h.updater.State())

	case "setUpdateChannel":
		// Botvis only ships the stable ("latest") update channel.
		settings := h.loadDesktopSettings()
		settings.UpdateChannel = "latest"
		_ = h.saveDesktopSettings(settings)
		writeJSON(w, http.StatusOK, h.updater.SetChannel(r.Context(), "latest"))

	case "checkForUpdate":
		if h.beginOTACheck() {
			go func() { _, _, _ = h.finishOTACheck(h.updaterCtx) }()
		}
		result := h.updater.CheckForUpdate(r.Context())
		result.State = h.updater.State()
		if result.Checked && result.State.Status == "available" {
			go h.updater.StartAutoDownloadIfEnabled(h.updaterCtx)
		}
		writeJSON(w, http.StatusOK, result)

	case "applyPendingOTA":
		var req struct {
			ExpectedVersion string `json:"expectedVersion"`
		}
		if decodeOptionalJSON(body, &req) != nil || req.ExpectedVersion == "" {
			writeJSONError(w, http.StatusBadRequest, "expected OTA version required")
			return
		}
		writeJSON(w, http.StatusOK, h.applyPendingOTA(req.ExpectedVersion))

	case "downloadUpdate":
		writeJSON(w, http.StatusOK, h.updater.DownloadUpdate(r.Context()))

	case "installUpdate":
		var req struct {
			ExpectedVersion string `json:"expectedVersion"`
		}
		_ = decodeOptionalJSON(body, &req)
		writeJSON(w, http.StatusOK, h.updater.InstallUpdate(r.Context(), req.ExpectedVersion))

	case "setUpdatePreferences":
		var req struct {
			AutoDownload      *bool `json:"autoDownload"`
			AutoInstallOnIdle *bool `json:"autoInstallOnIdle"`
		}
		_ = decodeOptionalJSON(body, &req)
		settings := h.loadDesktopSettings()
		if req.AutoDownload != nil {
			settings.AutoDownloadUpdates = *req.AutoDownload
		}
		if req.AutoInstallOnIdle != nil {
			settings.AutoInstallOnIdle = *req.AutoInstallOnIdle
		}
		_ = h.saveDesktopSettings(settings)
		writeJSON(w, http.StatusOK, h.updater.SetPreferences(r.Context(), req.AutoDownload, req.AutoInstallOnIdle))

	case "scheduleInstallWhenIdle":
		var req struct {
			Scheduled bool `json:"scheduled"`
		}
		_ = decodeOptionalJSON(body, &req)
		writeJSON(w, http.StatusOK, h.updater.SetInstallPendingIdle(req.Scheduled))

	case "reportUserActivity":
		if h.updater != nil {
			h.updater.RecordUserActivity()
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "cliCommand.getState", "cliCommand.install", "cliCommand.uninstall", "cliCommand.addToPath":
		writeJSON(w, http.StatusOK, detectCLICommandState())

	case "webLinks.setReady", "appActivation.setReady", "appActivation.complete":
		writeJSON(w, http.StatusOK, map[string]any{})

	case "pasteAsText":
		if hooks.PasteAsText != nil {
			hooks.PasteAsText()
		}
		writeJSON(w, http.StatusOK, map[string]any{})

	case "readMedia":
		var req struct {
			URL string `json:"url"`
		}
		if err := json.Unmarshal(body, &req); err != nil || !isHTTPOrHTTPS(req.URL) {
			writeJSON(w, http.StatusOK, nil)
			return
		}
		result := h.fetchMedia(r.Context(), req.URL)
		writeJSON(w, http.StatusOK, result)

	case "probeRemoteEditors":
		writeJSON(w, http.StatusOK, probeInstalledEditors())

	default:
		writeJSONError(w, http.StatusNotFound, fmt.Sprintf("unknown desktop ipc action %q", action))
	}
}

func (h *AssetHandler) resolveBearerToken(ctx context.Context) (string, error) {
	if h.bearerToken != nil {
		tok, err := h.bearerToken(ctx)
		if err == nil && strings.TrimSpace(tok) != "" {
			return tok, nil
		}
		if err != nil {
			return "", err
		}
	}
	if h.bootstrapToken != nil {
		if tok := strings.TrimSpace(h.bootstrapToken()); tok != "" {
			return tok, nil
		}
	}
	return "", errors.New("local environment auth token unavailable")
}

func (h *AssetHandler) openExternal(targetURL string, hooks NativeShellHooks) error {
	if h.openExternalFunc != nil {
		return h.openExternalFunc(targetURL)
	}
	if hooks.OpenExternal != nil {
		return hooks.OpenExternal(targetURL)
	}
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

func (h *AssetHandler) fetchMedia(ctx context.Context, rawURL string) any {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil
	}
	resp, err := h.httpClient.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()

	mimeType := resp.Header.Get("Content-Type")
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return map[string]any{
			"status":     resp.StatusCode,
			"mimeType":   mimeType,
			"dataBase64": "",
		}
	}

	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxReadMediaBytes+1))
	if err != nil {
		return nil
	}
	if len(raw) > maxReadMediaBytes {
		return map[string]any{
			"status":     http.StatusRequestEntityTooLarge,
			"mimeType":   mimeType,
			"dataBase64": "",
		}
	}
	return map[string]any{
		"status":     resp.StatusCode,
		"mimeType":   mimeType,
		"dataBase64": base64.StdEncoding.EncodeToString(raw),
	}
}

func (h *AssetHandler) serveSaveMedia(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, maxSaveMediaIPCBodyBytes+1))
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "failed to read saveMedia request body")
		return
	}
	if len(body) > maxSaveMediaIPCBodyBytes {
		writeJSONError(w, http.StatusRequestEntityTooLarge, "media file is too large to save")
		return
	}

	var req struct {
		Name       string `json:"name"`
		DataBase64 string `json:"dataBase64"`
		MimeType   string `json:"mimeType"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid saveMedia request payload")
		return
	}

	raw, err := base64.StdEncoding.DecodeString(req.DataBase64)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid media data encoding")
		return
	}
	if len(raw) > maxSaveMediaBytes {
		writeJSONError(w, http.StatusRequestEntityTooLarge, "media file exceeds maximum save size")
		return
	}

	h.mu.RLock()
	saveFileHook := h.nativeUI.SaveFile
	h.mu.RUnlock()
	if saveFileHook == nil {
		writeJSONError(w, http.StatusNotImplemented, "native save dialog is unavailable")
		return
	}

	filename := sanitizeSaveMediaFilename(req.Name)
	selected, err := saveFileHook(r.Context(), filename, defaultDownloadsDir())
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, fmt.Sprintf("failed to open save dialog: %v", err))
		return
	}
	selected = strings.TrimSpace(selected)
	if selected == "" {
		writeJSON(w, http.StatusOK, map[string]any{
			"saved": false,
			"path":  nil,
		})
		return
	}

	if err := writeSavedMediaFile(selected, raw); err != nil {
		writeJSONError(w, http.StatusInternalServerError, fmt.Sprintf("failed to save media file: %v", err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"saved": true,
		"path":  selected,
	})
}

func sanitizeSaveMediaFilename(raw string) string {
	normalized := strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/")
	base := path.Base(normalized)
	var b strings.Builder
	for _, r := range base {
		if r < 0x20 || r == 0x7f || r == '/' || r == '\\' {
			continue
		}
		b.WriteRune(r)
	}
	cleaned := strings.TrimSpace(b.String())
	if cleaned == "" || cleaned == "." || cleaned == ".." {
		return "media"
	}
	return cleaned
}

func defaultDownloadsDir() string {
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return ""
	}
	downloads := filepath.Join(home, "Downloads")
	if st, err := os.Stat(downloads); err == nil && st.IsDir() {
		return downloads
	}
	return home
}

func writeSavedMediaFile(targetPath string, data []byte) error {
	dir := filepath.Dir(targetPath)
	tmp, err := os.CreateTemp(dir, ".botvis-save-*")
	if err != nil {
		return os.WriteFile(targetPath, data, 0o644)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o644); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		if writeErr := os.WriteFile(targetPath, data, 0o644); writeErr != nil {
			return err
		}
		return nil
	}
	cleanup = false
	return nil
}

func (h *AssetHandler) proxyJSONGet(w http.ResponseWriter, ctx context.Context, targetURL string, bearerToken string) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	if bearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+bearerToken)
	}
	resp, err := h.httpClient.Do(req)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxIPCBodyBytes))
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		writeJSONError(w, resp.StatusCode, strings.TrimSpace(string(body)))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

func (h *AssetHandler) proxyBootstrapSession(w http.ResponseWriter, ctx context.Context, baseURL string, credential string) {
	form := url.Values{}
	form.Set("grant_type", "urn:ietf:params:oauth:grant-type:token-exchange")
	form.Set("subject_token", credential)
	form.Set("subject_token_type", "urn:t3:params:oauth:token-type:environment-bootstrap")
	form.Set("requested_token_type", "urn:ietf:params:oauth:token-type:access_token")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/oauth/token", strings.NewReader(form.Encode()))
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := h.httpClient.Do(req)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxIPCBodyBytes))
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		writeJSONError(w, resp.StatusCode, strings.TrimSpace(string(body)))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

func (h *AssetHandler) readStateFile(name string) ([]byte, error) {
	if h.desktopStateDir == "" {
		return nil, os.ErrNotExist
	}
	return os.ReadFile(filepath.Join(h.desktopStateDir, name))
}

const interruptedTasksFileName = "interrupted-tasks.json"

// SaveInterruptedTasks persists tasks that were still running when the app quit so the UI can
// offer to restart them on next launch.
func (h *AssetHandler) SaveInterruptedTasks(tasks []RunningTaskItem) error {
	if len(tasks) == 0 {
		return h.ClearInterruptedTasks()
	}
	snapshot := InterruptedTasksSnapshot{
		InterruptedAt: time.Now().UTC().Format(time.RFC3339),
		Tasks:         tasks,
	}
	raw, err := json.MarshalIndent(snapshot, "", "  ")
	if err != nil {
		return err
	}
	return h.writeStateFile(interruptedTasksFileName, raw)
}

// LoadInterruptedTasks returns the persisted interrupted tasks snapshot, or nil if none exists.
func (h *AssetHandler) LoadInterruptedTasks() (*InterruptedTasksSnapshot, error) {
	raw, err := h.readStateFile(interruptedTasksFileName)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	var snapshot InterruptedTasksSnapshot
	if err := json.Unmarshal(raw, &snapshot); err != nil {
		return nil, nil
	}
	if len(snapshot.Tasks) == 0 {
		return nil, nil
	}
	return &snapshot, nil
}

// ClearInterruptedTasks removes any persisted interrupted tasks snapshot.
func (h *AssetHandler) ClearInterruptedTasks() error {
	if h.desktopStateDir == "" {
		return nil
	}
	err := os.Remove(filepath.Join(h.desktopStateDir, interruptedTasksFileName))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func (h *AssetHandler) writeStateFile(name string, content []byte) error {
	if h.desktopStateDir == "" {
		return errors.New("desktop state directory not configured")
	}
	if err := os.MkdirAll(h.desktopStateDir, 0o700); err != nil {
		return err
	}
	target := filepath.Join(h.desktopStateDir, name)
	tmp, err := os.CreateTemp(h.desktopStateDir, name+".*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := tmp.Write(content); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, target); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func (h *AssetHandler) loadDesktopSettings() persistedDesktopSettings {
	settings := persistedDesktopSettings{
		LocalEnvironmentEnabled: true,
		ServerExposureMode:      "local-only",
		TailscaleServeEnabled:   false,
		TailscaleServePort:      defaultTailscalePort,
		UpdateChannel:           "latest",
		AutoDownloadUpdates:     true,
		AutoInstallOnIdle:       true,
		Theme:                   "system",
	}
	raw, err := h.readStateFile("desktop-settings.json")
	if err != nil {
		return settings
	}
	var parsed persistedDesktopSettings
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return settings
	}
	if parsed.ServerExposureMode == "local-only" || parsed.ServerExposureMode == "network-accessible" {
		settings.ServerExposureMode = parsed.ServerExposureMode
	}
	if parsed.TailscaleServePort > 0 && parsed.TailscaleServePort <= 65535 {
		settings.TailscaleServePort = parsed.TailscaleServePort
	}
	// Botvis only ships the stable ("latest") update channel; ignore legacy "nightly" settings.
	settings.UpdateChannel = "latest"
	if parsed.Theme != "" {
		settings.Theme = parsed.Theme
	}
	// Default true unless explicitly set to false in JSON.
	var flags map[string]json.RawMessage
	if json.Unmarshal(raw, &flags) == nil {
		if _, has := flags["localEnvironmentEnabled"]; has {
			settings.LocalEnvironmentEnabled = parsed.LocalEnvironmentEnabled
		}
		if _, has := flags["tailscaleServeEnabled"]; has {
			settings.TailscaleServeEnabled = parsed.TailscaleServeEnabled
		}
		if _, has := flags["autoDownloadUpdates"]; has {
			settings.AutoDownloadUpdates = parsed.AutoDownloadUpdates
		}
		if _, has := flags["autoInstallOnIdle"]; has {
			settings.AutoInstallOnIdle = parsed.AutoInstallOnIdle
		}
	}
	return settings
}

func (h *AssetHandler) saveDesktopSettings(settings persistedDesktopSettings) error {
	encoded, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}
	return h.writeStateFile("desktop-settings.json", append(encoded, '\n'))
}

func (h *AssetHandler) readHostEnvironmentID() string {
	if h.baseDir == "" {
		return ""
	}
	for _, p := range []string{
		filepath.Join(h.desktopStateDir, "environment-id"),
		filepath.Join(h.baseDir, "environment-id"),
	} {
		if p == "" {
			continue
		}
		if raw, err := os.ReadFile(p); err == nil {
			if id := strings.TrimSpace(string(raw)); id != "" {
				return id
			}
		}
	}
	return ""
}

func (h *AssetHandler) buildExposureState(settings persistedDesktopSettings) DesktopServerExposureState {
	h.mu.RLock()
	gwHTTP := h.gatewayHTTPURL
	h.mu.RUnlock()

	var endpointURL *string
	var advertisedHost *string
	if settings.ServerExposureMode == "network-accessible" && gwHTTP != "" {
		if lanIP := firstLANIPv4(); lanIP != "" {
			if parsed, err := url.Parse(gwHTTP); err == nil {
				port := parsed.Port()
				hostPort := lanIP
				if port != "" {
					hostPort = net.JoinHostPort(lanIP, port)
				}
				ep := fmt.Sprintf("%s://%s", parsed.Scheme, hostPort)
				endpointURL = &ep
				advertisedHost = &lanIP
			}
		}
	}
	return DesktopServerExposureState{
		Mode:                  settings.ServerExposureMode,
		EndpointURL:           endpointURL,
		AdvertisedHost:        advertisedHost,
		TailscaleServeEnabled: settings.TailscaleServeEnabled,
		TailscaleServePort:    settings.TailscaleServePort,
	}
}

func (h *AssetHandler) buildAdvertisedEndpoints() []AdvertisedEndpoint {
	h.mu.RLock()
	gwHTTP := strings.TrimRight(h.gatewayHTTPURL, "/")
	gwWS := strings.TrimRight(h.gatewayWSURL, "/")
	h.mu.RUnlock()

	if gwHTTP == "" {
		return []AdvertisedEndpoint{}
	}
	settings := h.loadDesktopSettings()
	exposure := h.buildExposureState(settings)
	endpoints := []AdvertisedEndpoint{
		{
			ID:           "desktop-loopback:" + gwHTTP,
			Label:        "This machine",
			Provider:     AdvertisedEndpointProvider{ID: "desktop-core", Label: "Desktop", Kind: "core", IsAddon: false},
			HTTPBaseURL:  gwHTTP,
			WSBaseURL:    gwWS,
			Reachability: "loopback",
			Compatibility: AdvertisedEndpointCompatibility{
				HostedHttpsApp: "unknown",
				DesktopApp:     "compatible",
			},
			Source:      "desktop-core",
			Status:      "available",
			Description: "Loopback endpoint for this desktop app.",
		},
	}
	if exposure.EndpointURL != nil {
		epHTTP := *exposure.EndpointURL
		epWS := httpToWSBaseURL(epHTTP)
		endpoints = append(endpoints, AdvertisedEndpoint{
			ID:           "desktop-lan:" + epHTTP,
			Label:        "Local network",
			Provider:     AdvertisedEndpointProvider{ID: "desktop-core", Label: "Desktop", Kind: "core", IsAddon: false},
			HTTPBaseURL:  epHTTP,
			WSBaseURL:    strings.TrimRight(epWS, "/"),
			Reachability: "lan",
			Compatibility: AdvertisedEndpointCompatibility{
				HostedHttpsApp: "unknown",
				DesktopApp:     "compatible",
			},
			Source:      "desktop-core",
			Status:      "available",
			IsDefault:   true,
			Description: "Reachable from devices on the same network.",
		})
	}
	return endpoints
}

func (h *AssetHandler) serveSSHEvents(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "sshEvents requires GET")
		return
	}

	presented := r.Header.Get(BridgeNonceHeader)
	if presented == "" {
		presented = r.URL.Query().Get("nonce")
	}
	if !constantTimeEqualString(presented, h.nonce) {
		writeJSONError(w, http.StatusForbidden, "invalid or missing desktop bridge nonce")
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSONError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	subCh, unsub := h.sshManager.SubscribeEvents()
	defer unsub()

	keepalive := time.NewTicker(30 * time.Second)
	defer keepalive.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-h.updaterCtx.Done():
			return
		case ev, open := <-subCh:
			if !open {
				return
			}
			encoded, err := json.Marshal(ev)
			if err != nil {
				continue
			}
			if _, err := fmt.Fprintf(w, "data: %s\n\n", encoded); err != nil {
				return
			}
			flusher.Flush()
		case <-keepalive.C:
			if _, err := io.WriteString(w, ": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func (h *AssetHandler) serveUpdateEvents(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "updateEvents requires GET")
		return
	}

	presented := r.Header.Get(BridgeNonceHeader)
	if presented == "" {
		presented = r.URL.Query().Get("nonce")
	}
	if !constantTimeEqualString(presented, h.nonce) {
		writeJSONError(w, http.StatusForbidden, "invalid or missing desktop bridge nonce")
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSONError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	subCh, unsub := h.updater.Subscribe()
	defer unsub()

	writeEvent := func(st DesktopUpdateState) bool {
		encoded, err := json.Marshal(st)
		if err != nil {
			return false
		}
		if _, err := fmt.Fprintf(w, "data: %s\n\n", encoded); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}

	if !writeEvent(h.updater.State()) {
		return
	}

	keepalive := time.NewTicker(30 * time.Second)
	defer keepalive.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-h.updaterCtx.Done():
			return
		case st, open := <-subCh:
			if !open {
				return
			}
			if !writeEvent(st) {
				return
			}
		case <-keepalive.C:
			if _, err := io.WriteString(w, ": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func detectCLICommandState() DesktopCLICommandState {
	// Botvis desktop does not bundle or install an `up` CLI command.
	return DesktopCLICommandState{
		Supported: false,
	}
}

func probeInstalledEditors() []string {
	type editorCandidate struct {
		id       string
		commands []string
	}
	candidates := []editorCandidate{
		{id: "cursor", commands: []string{"cursor"}},
		{id: "vscode", commands: []string{"code"}},
		{id: "vscode-insiders", commands: []string{"code-insiders"}},
		{id: "vscodium", commands: []string{"codium"}},
		{id: "zed", commands: []string{"zed", "zeditor"}},
		{id: "idea", commands: []string{"idea"}},
		{id: "aqua", commands: []string{"aqua"}},
		{id: "clion", commands: []string{"clion"}},
		{id: "datagrip", commands: []string{"datagrip"}},
		{id: "dataspell", commands: []string{"dataspell"}},
		{id: "goland", commands: []string{"goland"}},
		{id: "phpstorm", commands: []string{"phpstorm"}},
		{id: "pycharm", commands: []string{"pycharm"}},
		{id: "rider", commands: []string{"rider"}},
		{id: "rubymine", commands: []string{"rubymine"}},
		{id: "rustrover", commands: []string{"rustrover"}},
		{id: "webstorm", commands: []string{"webstorm"}},
	}
	out := make([]string, 0)
	for _, c := range candidates {
		for _, bin := range c.commands {
			if _, err := exec.LookPath(bin); err == nil {
				out = append(out, c.id)
				break
			}
		}
	}
	return out
}

func discoverLocalSSHHosts() []DiscoveredSSHHost {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return []DiscoveredSSHHost{}
	}
	configPath := filepath.Join(home, ".ssh", "config")
	f, err := os.Open(configPath)
	if err != nil {
		return []DiscoveredSSHHost{}
	}
	defer f.Close()

	var hosts []DiscoveredSSHHost
	seen := map[string]bool{}
	var currentAliases []string
	var curHostname string
	var curUser *string
	var curPort *int

	flush := func() {
		for _, alias := range currentAliases {
			if alias == "" || strings.ContainsAny(alias, "*?!") || seen[alias] {
				continue
			}
			seen[alias] = true
			hn := curHostname
			if hn == "" {
				hn = alias
			}
			var u *string
			if curUser != nil {
				val := *curUser
				u = &val
			}
			var p *int
			if curPort != nil {
				val := *curPort
				p = &val
			}
			hosts = append(hosts, DiscoveredSSHHost{
				Alias:    alias,
				Hostname: hn,
				Username: u,
				Port:     p,
				Source:   "ssh-config",
			})
		}
		currentAliases = nil
		curHostname = ""
		curUser = nil
		curPort = nil
	}

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		key := strings.ToLower(fields[0])
		switch key {
		case "host":
			flush()
			currentAliases = append([]string(nil), fields[1:]...)
		case "hostname":
			curHostname = fields[1]
		case "user":
			u := fields[1]
			curUser = &u
		case "port":
			if port, convErr := strconv.Atoi(fields[1]); convErr == nil && port > 0 && port <= 65535 {
				curPort = &port
			}
		}
	}
	flush()
	if hosts == nil {
		return []DiscoveredSSHHost{}
	}
	return hosts
}

func resolveLocalSSHHost(alias string) DiscoveredSSHHost {
	for _, host := range discoverLocalSSHHosts() {
		if host.Alias == alias {
			return host
		}
	}
	return DiscoveredSSHHost{
		Alias:    alias,
		Hostname: alias,
	}
}

func firstLANIPv4() string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return ""
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			ipNet, ok := addr.(*net.IPNet)
			if !ok || ipNet.IP == nil {
				continue
			}
			ip4 := ipNet.IP.To4()
			if ip4 == nil || ip4.IsLoopback() || ip4.IsLinkLocalUnicast() {
				continue
			}
			return ip4.String()
		}
	}
	return ""
}

func normalizeLocaleTag(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "C" || trimmed == "POSIX" {
		return ""
	}
	base := strings.SplitN(trimmed, ".", 2)[0]
	base = strings.SplitN(base, "@", 2)[0]
	base = strings.ReplaceAll(base, "_", "-")
	return strings.TrimSpace(base)
}

func detectSystemLocale() string {
	for _, k := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
		if base := normalizeLocaleTag(os.Getenv(k)); base != "" {
			return base
		}
	}
	return "en-US"
}

func parseAppleLanguagesOutput(raw string) []string {
	var out []string
	for _, line := range strings.Split(raw, "\n") {
		trimmed := strings.TrimSpace(line)
		trimmed = strings.TrimSuffix(trimmed, ",")
		trimmed = strings.Trim(trimmed, "\"()")
		trimmed = strings.TrimSpace(trimmed)
		if trimmed == "" {
			continue
		}
		if tag := normalizeLocaleTag(trimmed); tag != "" {
			out = append(out, tag)
		}
	}
	return out
}

func detectPreferredSystemLanguages() []string {
	if runtime.GOOS == "darwin" {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if out, err := exec.CommandContext(ctx, "defaults", "read", "-g", "AppleLanguages").Output(); err == nil {
			if langs := parseAppleLanguagesOutput(string(out)); len(langs) > 0 {
				return langs
			}
		}
	}
	if raw := strings.TrimSpace(os.Getenv("LANGUAGE")); raw != "" {
		var langs []string
		for _, part := range strings.Split(raw, ":") {
			if tag := normalizeLocaleTag(part); tag != "" {
				langs = append(langs, tag)
			}
		}
		if len(langs) > 0 {
			return langs
		}
	}
	return []string{detectSystemLocale()}
}

func electronClientPlatform() string {
	switch runtime.GOOS {
	case "windows":
		return "win32"
	case "darwin":
		return "darwin"
	default:
		return "linux"
	}
}

func normalizedArch() string {
	switch runtime.GOARCH {
	case "arm64":
		return "arm64"
	case "amd64":
		return "x64"
	default:
		return "other"
	}
}

func macSystemSettingsURL(pane string) (string, bool) {
	switch pane {
	case "full-disk-access":
		return "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles", true
	case "accessibility":
		return "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility", true
	case "screen-recording":
		return "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture", true
	default:
		return "", false
	}
}

func isSafeExternalURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Scheme == "" {
		return false
	}
	return allowedExternalURL[strings.ToLower(parsed.Scheme)]
}

func isHTTPOrHTTPS(raw string) bool {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return false
	}
	scheme := strings.ToLower(parsed.Scheme)
	return (scheme == "http" || scheme == "https") && parsed.Host != ""
}

func ensureTrailingSlash(raw string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return ""
	}
	return trimmed + "/"
}

func httpToWSBaseURL(rawHTTP string) string {
	parsed, err := url.Parse(strings.TrimSpace(rawHTTP))
	if err != nil {
		return ""
	}
	if strings.EqualFold(parsed.Scheme, "https") {
		parsed.Scheme = "wss"
	} else {
		parsed.Scheme = "ws"
	}
	return parsed.String()
}

func constantTimeEqualString(a string, b string) bool {
	if len(a) == 0 || len(a) != len(b) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

func isWithinRoot(root string, target string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	return rel == "." || (!strings.HasPrefix(rel, ".."+string(filepath.Separator)) && rel != "..")
}

func contentTypeForExt(ext string) string {
	switch strings.ToLower(ext) {
	case ".html", ".htm":
		return "text/html; charset=utf-8"
	case ".js", ".mjs":
		return "application/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".json", ".map":
		return "application/json; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".ico":
		return "image/x-icon"
	case ".woff2":
		return "font/woff2"
	case ".woff":
		return "font/woff"
	case ".webmanifest":
		return "application/manifest+json"
	default:
		return mime.TypeByExtension(ext)
	}
}

func decodeOptionalJSON(body []byte, dst any) error {
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return nil
	}
	return json.Unmarshal(trimmed, dst)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	encoded, err := json.Marshal(payload)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "marshal JSON response")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(encoded)
}

func writeJSONError(w http.ResponseWriter, status int, message string) {
	encoded, _ := json.Marshal(map[string]string{"error": message})
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(encoded)
}

// RegisterDroppedFiles records a batch of OS paths explicitly dropped onto the Wails window
// so the frontend bridge can read only those dropped files via authenticated IPC.
func (h *AssetHandler) RegisterDroppedFiles(paths []string) (string, []DroppedFileEntry) {
	entries := make([]DroppedFileEntry, 0, len(paths))
	for _, rawPath := range paths {
		cleaned := strings.TrimSpace(rawPath)
		if cleaned == "" {
			continue
		}
		cleaned = filepath.Clean(cleaned)
		info, err := os.Stat(cleaned)
		if err != nil {
			continue
		}
		entry := DroppedFileEntry{
			Index:       len(entries),
			Path:        cleaned,
			Name:        filepath.Base(cleaned),
			Size:        info.Size(),
			IsDirectory: info.IsDir(),
		}
		if entry.IsDirectory {
			entry.Size = 0
		} else {
			entry.MimeType = detectDroppedFileMIME(cleaned)
		}
		entries = append(entries, entry)
	}
	if len(entries) == 0 {
		return "", nil
	}

	rawID := make([]byte, 16)
	if _, err := rand.Read(rawID); err != nil {
		return "", nil
	}
	dropID := hex.EncodeToString(rawID)

	now := time.Now()
	h.droppedMu.Lock()
	if h.droppedBatches == nil {
		h.droppedBatches = make(map[string]droppedFileBatch)
	}
	for id, batch := range h.droppedBatches {
		if now.Sub(batch.createdAt) > droppedBatchTTL {
			delete(h.droppedBatches, id)
		}
	}
	for len(h.droppedBatches) >= maxDroppedBatches {
		var oldestID string
		var oldestTime time.Time
		for id, batch := range h.droppedBatches {
			if oldestID == "" || batch.createdAt.Before(oldestTime) {
				oldestID = id
				oldestTime = batch.createdAt
			}
		}
		if oldestID == "" {
			break
		}
		delete(h.droppedBatches, oldestID)
	}
	h.droppedBatches[dropID] = droppedFileBatch{
		createdAt: now,
		entries:   entries,
	}
	h.droppedMu.Unlock()

	return dropID, entries
}

func detectDroppedFileMIME(filePath string) string {
	ext := strings.ToLower(filepath.Ext(filePath))
	if ext != "" {
		if ct := mime.TypeByExtension(ext); ct != "" {
			if semi := strings.IndexByte(ct, ';'); semi >= 0 {
				ct = strings.TrimSpace(ct[:semi])
			}
			return ct
		}
		switch ext {
		case ".md", ".markdown":
			return "text/markdown"
		case ".ts", ".tsx", ".mts", ".cts":
			return "text/typescript"
		case ".jsx":
			return "text/javascript"
		case ".yaml", ".yml":
			return "text/yaml"
		case ".toml":
			return "application/toml"
		case ".heic":
			return "image/heic"
		case ".heif":
			return "image/heif"
		}
	}
	f, err := os.Open(filePath)
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	var buf [512]byte
	n, _ := f.Read(buf[:])
	if n == 0 {
		return ""
	}
	ct := http.DetectContentType(buf[:n])
	if semi := strings.IndexByte(ct, ';'); semi >= 0 {
		ct = strings.TrimSpace(ct[:semi])
	}
	return ct
}

func (h *AssetHandler) serveReadDroppedFile(w http.ResponseWriter, body []byte) {
	var req struct {
		DropID string `json:"dropId"`
		Index  int    `json:"index"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid dropped file request")
		return
	}
	dropID := strings.TrimSpace(req.DropID)
	if dropID == "" || req.Index < 0 {
		writeJSONError(w, http.StatusBadRequest, "missing dropId or invalid index")
		return
	}

	now := time.Now()
	h.droppedMu.Lock()
	batch, ok := h.droppedBatches[dropID]
	if ok && now.Sub(batch.createdAt) > droppedBatchTTL {
		delete(h.droppedBatches, dropID)
		ok = false
	}
	h.droppedMu.Unlock()

	if !ok || req.Index >= len(batch.entries) {
		writeJSONError(w, http.StatusNotFound, "dropped file not found or expired")
		return
	}

	entry := batch.entries[req.Index]
	if entry.IsDirectory {
		writeJSONError(w, http.StatusBadRequest, "cannot read directory bytes")
		return
	}

	info, err := os.Stat(entry.Path)
	if err != nil || info.IsDir() {
		writeJSONError(w, http.StatusNotFound, "dropped file unavailable")
		return
	}
	if info.Size() > maxDroppedFileReadBytes {
		writeJSONError(w, http.StatusRequestEntityTooLarge, "dropped file exceeds maximum readable size")
		return
	}

	f, err := os.Open(entry.Path)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "failed to open dropped file")
		return
	}
	defer func() { _ = f.Close() }()

	contentType := entry.MimeType
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, io.LimitReader(f, maxDroppedFileReadBytes))
}
