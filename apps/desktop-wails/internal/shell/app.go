package shell

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/yaakua/botvis/apps/desktop-wails/assets"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
)

// AppOptions configures the Botvis Wails desktop application or headless runner.
type AppOptions struct {
	Cfg          config.Config
	AssetHandler *AssetHandler
	OnShutdown   func(ctx context.Context) error
	Logger       *slog.Logger
	HeadlessAddr string
	OnReady      func(listenAddr string)
}

// RunDesktop launches either the headless Asset+Gateway HTTP server (--headless) or the
// native Wails v3 desktop window, system tray, and menu bar.
func RunDesktop(ctx context.Context, opts AppOptions) error {
	if opts.AssetHandler == nil {
		return errors.New("shell.RunDesktop: AssetHandler is required")
	}
	if opts.Cfg.Headless {
		return RunHeadless(ctx, opts)
	}
	return runWailsApp(ctx, opts)
}

// RunHeadless serves the AssetHandler (UI, injected bridge, authenticated IPC, and gateway
// proxy/handler) over HTTP without opening a native GUI window. Useful for CI and smoke tests.
func RunHeadless(ctx context.Context, opts AppOptions) error {
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}

	addr := strings.TrimSpace(opts.HeadlessAddr)
	if addr == "" {
		host := strings.TrimSpace(opts.Cfg.Host)
		if host == "" {
			host = config.DefaultHost
		}
		addr = fmt.Sprintf("%s:%d", host, opts.Cfg.Port)
	}

	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return fmt.Errorf("headless listen %q: %w", addr, err)
	}

	// Ensure bootstraps reflect the actual bound listener address if port was 0.
	boundURL := "http://" + ln.Addr().String()
	opts.AssetHandler.mu.RLock()
	hasHTTP := opts.AssetHandler.gatewayHTTPURL != ""
	opts.AssetHandler.mu.RUnlock()
	if !hasHTTP {
		_ = opts.AssetHandler.SetGatewayEndpoints(boundURL)
	}

	// Request contexts must end before Shutdown: it waits for active connections, and an open
	// SSE stream (/api/extensions/botvis.core/events/stream) never ends on its own.
	reqCtx, cancelRequests := context.WithCancel(context.Background())
	defer cancelRequests()

	srv := &http.Server{
		Handler:           opts.AssetHandler,
		ReadHeaderTimeout: 10 * time.Second,
		// Zero WriteTimeout so long-lived SSE streams (/api/extensions/botvis.core/events/stream) never time out.
		WriteTimeout: 0,
		BaseContext:  func(net.Listener) context.Context { return reqCtx },
	}

	if opts.OnReady != nil {
		opts.OnReady(ln.Addr().String())
	}
	logger.Info("botvis headless shell listening", "addr", ln.Addr().String())

	errCh := make(chan error, 1)
	go func() {
		if serveErr := srv.Serve(ln); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			errCh <- serveErr
			return
		}
		errCh <- nil
	}()

	select {
	case <-ctx.Done():
		opts.AssetHandler.Close()
		cancelRequests()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
		if opts.OnShutdown != nil {
			_ = opts.OnShutdown(shutdownCtx)
		}
		return <-errCh
	case serveErr := <-errCh:
		opts.AssetHandler.Close()
		if opts.OnShutdown != nil {
			shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = opts.OnShutdown(shutdownCtx)
		}
		return serveErr
	}
}

func runWailsApp(ctx context.Context, opts AppOptions) error {
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}

	var shutdownOnce sync.Once
	var nativeNotifications *nativeNotificationManager
	runShutdown := func() {
		shutdownOnce.Do(func() {
			if nativeNotifications != nil {
				nativeNotifications.Shutdown()
			}
			opts.AssetHandler.Close()
			if opts.OnShutdown != nil {
				shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if err := opts.OnShutdown(shutdownCtx); err != nil {
					logger.Warn("shutdown cleanup error", "error", err)
				}
			}
		})
	}

	stageLabel := "Alpha"
	if opts.Cfg.DevURL != "" {
		stageLabel = "Dev"
	}
	appTitle := fmt.Sprintf("Botvis (%s)", stageLabel)

	var mainWin *application.WebviewWindow
	var tray *application.SystemTray
	var trayMu sync.Mutex
	trayUnreadManaged := false
	lastTrayStatus := trayStatusIdle

	var runningTasksMu sync.RWMutex
	var runningTasksState RunningTasksState
	var quitConfirmed atomic.Bool
	var quitDialogOpen atomic.Bool

	snapshotRunningTasks := func() RunningTasksState {
		runningTasksMu.RLock()
		defer runningTasksMu.RUnlock()
		copied := runningTasksState
		if len(runningTasksState.Tasks) > 0 {
			copied.Tasks = append([]RunningTaskItem(nil), runningTasksState.Tasks...)
		}
		return copied
	}

	var app *application.App
	app = application.New(application.Options{
		Name:        "Botvis",
		Description: "Bot-first multi-agent project management console",
		Icon:        assets.AppIcon,
		Logger:      logger,
		Mac: application.MacOptions{
			ActivationPolicy: application.ActivationPolicyRegular,
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
		Windows: application.WindowsOptions{
			DisableQuitOnLastWindowClosed: false,
		},
		Linux: application.LinuxOptions{
			ApplicationID:                 "dev.botvis.desktop",
			ProgramName:                   "botvis",
			DisableQuitOnLastWindowClosed: false,
		},
		Assets: application.AssetOptions{
			Handler:        opts.AssetHandler,
			DisableLogging: true,
		},
		ShouldQuit: func() bool {
			if quitConfirmed.Load() {
				return true
			}
			state := snapshotRunningTasks()
			prompt, shouldPrompt := resolveQuitPromptDialog(state)
			if !shouldPrompt {
				return true
			}
			if !quitDialogOpen.CompareAndSwap(false, true) {
				return false
			}
			// Present the confirmation dialog asynchronously so applicationShouldTerminate:
			// returns false immediately without blocking AppKit's main thread.
			go func() {
				dlg := app.Dialog.Question().
					SetTitle(prompt.Title).
					SetMessage(prompt.Message)
				if mainWin != nil && mainWin.IsVisible() {
					dlg.AttachToWindow(mainWin)
				}
				cancelBtn := dlg.AddButton(prompt.Cancel).OnClick(func() {
					quitDialogOpen.Store(false)
				})
				dlg.AddButton(prompt.Quit).OnClick(func() {
					if err := opts.AssetHandler.SaveInterruptedTasks(state.Tasks); err != nil {
						logger.Warn("failed to persist interrupted tasks on quit", "error", err)
					}
					quitConfirmed.Store(true)
					quitDialogOpen.Store(false)
					app.Quit()
				})
				dlg.SetDefaultButton(cancelBtn)
				dlg.SetCancelButton(cancelBtn)
				dlg.Show()
			}()
			return false
		},
		OnShutdown: runShutdown,
	})

	emitMenuAction := func(action string) {
		if mainWin == nil {
			return
		}
		encoded, err := json.Marshal(action)
		if err != nil {
			return
		}
		mainWin.ExecJS(fmt.Sprintf("window.__BOTVIS_WAILS__?.emitMenuAction(%s);", string(encoded)))
	}

	showMainWindow := func() {
		if mainWin == nil {
			return
		}
		// Wails v3 (*macosApp).show calls AppKit directly without main-thread dispatch,
		// which triggers SIGTRAP on macOS when invoked from event/callback goroutines.
		revealMainWindow(runtime.GOOS, func() {
			application.InvokeSync(app.Show)
		}, mainWin)
	}

	nativeNotifications = newNativeNotificationManager(ctx, nil, logger, func(id string) {
		showMainWindow()
		if mainWin == nil {
			return
		}
		encoded, err := json.Marshal(id)
		if err != nil {
			return
		}
		mainWin.ExecJS(fmt.Sprintf("window.__BOTVIS_WAILS__?.emitNotificationClick(%s);", string(encoded)))
	})

	openTrayUnreadItem := func(item TrayUnreadItem) {
		showMainWindow()
		if mainWin == nil {
			return
		}
		encoded, err := json.Marshal(item)
		if err != nil {
			return
		}
		mainWin.ExecJS(fmt.Sprintf("window.__BOTVIS_WAILS__?.openTrayUnreadItem(%s);", string(encoded)))
	}

	navigateRoute := func(routePath string) {
		if mainWin == nil {
			return
		}
		showMainWindow()
		encoded, err := json.Marshal(routePath)
		if err != nil {
			return
		}
		mainWin.ExecJS(fmt.Sprintf("window.__BOTVIS_WAILS__?.navigate(%s);", string(encoded)))
	}

	opts.AssetHandler.SetNativeHooks(NativeShellHooks{
		PickFolder: func(_ context.Context, initialPath string) (string, error) {
			dlg := app.Dialog.OpenFile().
				SetTitle("Select Project Folder").
				CanChooseDirectories(true).
				CanChooseFiles(false)
			if initialPath != "" {
				if st, err := os.Stat(initialPath); err == nil && st.IsDir() {
					dlg.SetDirectory(initialPath)
				}
			}
			if mainWin != nil {
				dlg.AttachToWindow(mainWin)
			}
			return dlg.PromptForSingleSelection()
		},
		PickProjectFavicon: func(_ context.Context, initialPath string) (string, error) {
			dlg := app.Dialog.OpenFile().
				SetTitle("Select Project Icon").
				CanChooseDirectories(false).
				CanChooseFiles(true).
				AddFilter("Images", "*.png;*.jpg;*.jpeg;*.webp;*.svg;*.ico")
			if initialPath != "" {
				dlg.SetDirectory(initialPath)
			}
			if mainWin != nil {
				dlg.AttachToWindow(mainWin)
			}
			return dlg.PromptForSingleSelection()
		},
		PickThemeFiles: func(_ context.Context) ([]string, error) {
			dlg := app.Dialog.OpenFile().
				SetTitle("Select Theme JSON Files").
				CanChooseDirectories(false).
				CanChooseFiles(true).
				AddFilter("Theme JSON", "*.json")
			if mainWin != nil {
				dlg.AttachToWindow(mainWin)
			}
			return dlg.PromptForMultipleSelection()
		},
		RevealWindow: func() {
			showMainWindow()
		},
		ToggleWindowMaximise: func() {
			if mainWin != nil && !mainWin.IsFullscreen() {
				mainWin.ToggleMaximise()
			}
		},
		SetTheme: func(theme string) {
			if mainWin == nil {
				return
			}
			switch theme {
			case "light":
				mainWin.SetBackgroundColour(application.NewRGB(255, 255, 255))
			case "dark":
				mainWin.SetBackgroundColour(application.NewRGB(24, 24, 27))
			default:
				// Follow system appearance; dark neutral fallback avoids bright white flashes.
				mainWin.SetBackgroundColour(application.NewRGB(24, 24, 27))
			}
		},
		GetNotificationPermission: func() string {
			return nativeNotifications.GetPermission()
		},
		RequestNotificationPermission: func() string {
			return nativeNotifications.RequestPermission()
		},
		ShowNotification: func(input NativeNotificationInput) (bool, error) {
			return nativeNotifications.Show(input)
		},
		CloseNotification: func(id string) {
			nativeNotifications.Close(id)
		},
		SetNotificationBadge: func(count int, _ string) {
			trayMu.Lock()
			managed := trayUnreadManaged
			currentTray := tray
			prevStatus := lastTrayStatus
			nextStatus := trayStatusIdle
			if count > 0 {
				nextStatus = trayStatusCompleted
			}
			if !managed && currentTray != nil {
				lastTrayStatus = nextStatus
			}
			trayMu.Unlock()
			if managed || currentTray == nil {
				return
			}
			if nextStatus != prevStatus {
				applyTrayIconForStatus(currentTray, nextStatus, runtime.GOOS, app.Env.IsDarkMode())
			}
			currentTray.SetLabel(formatTrayUnreadBadgeLabel(count))
			if count > 0 {
				currentTray.SetTooltip(fmt.Sprintf("Botvis: %d unread", count))
			} else {
				currentTray.SetTooltip("Botvis")
			}
		},
		SetTrayUnreadState: func(state TrayUnreadState) {
			trayMu.Lock()
			trayUnreadManaged = true
			currentTray := tray
			prevStatus := lastTrayStatus
			trayMu.Unlock()
			nextStatus := applyTrayUnreadState(app, currentTray, state, showMainWindow, openTrayUnreadItem, app.Quit)
			if currentTray != nil && nextStatus != prevStatus {
				trayMu.Lock()
				lastTrayStatus = nextStatus
				trayMu.Unlock()
				applyTrayIconForStatus(currentTray, nextStatus, runtime.GOOS, app.Env.IsDarkMode())
			}
		},
		SetRunningTasksState: func(state RunningTasksState) {
			runningTasksMu.Lock()
			runningTasksState = state
			if len(state.Tasks) > 0 {
				runningTasksState.Tasks = append([]RunningTaskItem(nil), state.Tasks...)
			}
			runningTasksMu.Unlock()
		},
		OpenExternal: func(targetURL string) error {
			return app.Browser.OpenURL(targetURL)
		},
		GetWindowFullscreen: func() bool {
			return mainWin != nil && mainWin.IsFullscreen()
		},
		GetWindowZoom: func() float64 {
			if mainWin == nil {
				return 1
			}
			if z := mainWin.GetZoom(); z > 0 {
				return z
			}
			return 1
		},
		RequestQuitForUpdate: func() {
			state := snapshotRunningTasks()
			if len(state.Tasks) > 0 {
				if err := opts.AssetHandler.SaveInterruptedTasks(state.Tasks); err != nil {
					logger.Warn("failed to persist interrupted tasks before update restart", "error", err)
				}
			}
			quitConfirmed.Store(true)
			app.Quit()
		},
	})

	mainWin = app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:               "main",
		Title:              appTitle,
		Width:              1440,
		Height:             920,
		MinWidth:           960,
		MinHeight:          640,
		URL:                "/",
		DevToolsEnabled:    true,
		ZoomControlEnabled: true,
		EnableFileDrop:     true,
		BackgroundType:     application.BackgroundTypeSolid,
		BackgroundColour:   application.NewRGB(24, 24, 27),
		Mac: application.MacWindow{
			TitleBar:   application.MacTitleBarHiddenInsetUnified,
			Appearance: application.DefaultAppearance,
			Backdrop:   application.MacBackdropNormal,
		},
	})

	mainWin.RegisterHook(events.Common.WindowClosing, func(evt *application.WindowEvent) {
		if mainWin == nil {
			return
		}
		handleMainWindowClosing(runtime.GOOS, quitConfirmed.Load(), evt, mainWin)
	})
	mainWin.OnWindowEvent(events.Common.WindowFullscreen, func(_ *application.WindowEvent) {
		mainWin.ExecJS("window.__BOTVIS_WAILS__?.setFullscreenState(true);")
	})
	mainWin.OnWindowEvent(events.Common.WindowUnFullscreen, func(_ *application.WindowEvent) {
		mainWin.ExecJS("window.__BOTVIS_WAILS__?.setFullscreenState(false);")
	})
	mainWin.OnWindowEvent(events.Common.WindowFilesDropped, func(evt *application.WindowEvent) {
		if evt == nil || opts.AssetHandler == nil {
			return
		}
		droppedPaths := evt.Context().DroppedFiles()
		if len(droppedPaths) == 0 {
			return
		}
		dropID, entries := opts.AssetHandler.RegisterDroppedFiles(droppedPaths)
		if dropID == "" || len(entries) == 0 {
			return
		}
		var x, y int
		if details := evt.Context().DropTargetDetails(); details != nil {
			x = details.X
			y = details.Y
		}
		payload, err := json.Marshal(struct {
			DropID  string             `json:"dropId"`
			X       int                `json:"x"`
			Y       int                `json:"y"`
			Entries []DroppedFileEntry `json:"entries"`
		}{
			DropID:  dropID,
			X:       x,
			Y:       y,
			Entries: entries,
		})
		if err != nil {
			logger.Warn("failed to marshal native file drop payload", "error", err)
			return
		}
		mainWin.ExecJS(fmt.Sprintf("window.__BOTVIS_WAILS__?.handleNativeFileDrop(%s);", string(payload)))
	})
	if runtime.GOOS == "darwin" {
		app.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(_ *application.ApplicationEvent) {
			showMainWindow()
		})
		app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(_ *application.ApplicationEvent) {
			trayMu.Lock()
			currentTray := tray
			currentStatus := lastTrayStatus
			trayMu.Unlock()
			if currentTray != nil && currentStatus == trayStatusIdle {
				setMacOSTrayIconTemplate(true)
			}
		})
	}
	app.Event.OnApplicationEvent(events.Common.ThemeChanged, func(evt *application.ApplicationEvent) {
		// Re-evaluate system theme background on OS dark/light change if user preference is system.
		if opts.AssetHandler.loadDesktopSettings().Theme == "system" {
			mainWin.SetBackgroundColour(application.NewRGB(24, 24, 27))
		}
		if runtime.GOOS == "darwin" {
			trayMu.Lock()
			currentTray := tray
			currentStatus := lastTrayStatus
			trayMu.Unlock()
			if currentTray != nil {
				applyTrayIconForStatus(currentTray, currentStatus, runtime.GOOS, evt.Context().IsDarkMode())
			}
		}
	})

	tray = setupSystemTray(app, showMainWindow, openTrayUnreadItem)
	app.Menu.SetApplicationMenu(buildApplicationMenu(app, mainWin, emitMenuAction, navigateRoute))

	go func() {
		<-ctx.Done()
		state := snapshotRunningTasks()
		if state.ConfirmQuitWithRunningTasks && len(state.Tasks) > 0 {
			_ = opts.AssetHandler.SaveInterruptedTasks(state.Tasks)
		}
		quitConfirmed.Store(true)
		app.Quit()
	}()

	err := app.Run()
	runShutdown()
	return err
}

type mainWindowSurface interface {
	IsMinimised() bool
	UnMinimise()
	Show() application.Window
	Focus()
	Hide() application.Window
}

// revealMainWindow unhides the macOS app (if hidden via Cmd+H), deminiaturizes a minimized
// window, and brings the main window to the front with focus.
func revealMainWindow(goos string, showApp func(), win mainWindowSurface) {
	if win == nil {
		return
	}
	if goos == "darwin" && showApp != nil {
		showApp()
	}
	if win.IsMinimised() {
		win.UnMinimise()
	}
	win.Show()
	win.Focus()
}

// handleMainWindowClosing intercepts user-initiated window close on macOS so the window is
// hidden rather than destroyed while ApplicationShouldTerminateAfterLastWindowClosed is false.
// Keeping the window alive ensures clicking the Dock icon or tray "Show Botvis" restores it.
func handleMainWindowClosing(goos string, isQuitting bool, evt *application.WindowEvent, win mainWindowSurface) bool {
	if goos != "darwin" || isQuitting || win == nil {
		return false
	}
	if evt != nil {
		evt.Cancel()
	}
	win.Hide()
	return true
}

type systemTrayIconSetter interface {
	SetIcon(icon []byte) *application.SystemTray
	SetDarkModeIcon(icon []byte) *application.SystemTray
	SetTemplateIcon(icon []byte) *application.SystemTray
}

// configureSystemTrayIcon configures the initial idle system tray icon so it
// adapts to OS light and dark appearances without locking macOS into template
// mode (which would prevent switching to colored status icons later).
func configureSystemTrayIcon(tray systemTrayIconSetter, goos string, isDarkMode bool) {
	applyTrayIconForStatus(tray, trayStatusIdle, goos, isDarkMode)
}

func setupSystemTray(
	app *application.App,
	onShow func(),
	onOpenItem func(TrayUnreadItem),
) *application.SystemTray {
	tray := app.SystemTray.New()
	configureSystemTrayIcon(tray, runtime.GOOS, app.Env.IsDarkMode())
	tray.SetTooltip("Botvis")
	tray.SetMenu(buildTrayMenu(app, TrayUnreadState{}, onShow, onOpenItem, app.Quit))
	// On macOS, leave clickHandler nil so left-clicking the menu bar icon opens the native
	// dropdown menu (Wails' systrayPreClick only opens the menu on left-click when clickHandler == nil).
	if runtime.GOOS != "darwin" {
		tray.OnClick(func() {
			if onShow != nil {
				onShow()
			}
		})
	}
	return tray
}

func buildApplicationMenu(
	app *application.App,
	win *application.WebviewWindow,
	emitMenuAction func(string),
	navigateRoute func(string),
) *application.Menu {
	root := app.Menu.New()

	if runtime.GOOS == "darwin" {
		appMenu := root.AddSubmenu("Botvis")
		appMenu.AddRole(application.About)
		appMenu.AddSeparator()
		appMenu.Add("Settings...").
			SetAccelerator("CmdOrCtrl+,").
			OnClick(func(_ *application.Context) {
				emitMenuAction("open-settings")
				navigateRoute("/settings")
			})
		appMenu.AddSeparator()
		appMenu.AddRole(application.ServicesMenu)
		appMenu.AddSeparator()
		appMenu.AddRole(application.Hide)
		appMenu.AddRole(application.HideOthers)
		appMenu.AddRole(application.UnHide)
		appMenu.AddSeparator()
		appMenu.AddRole(application.Quit)
	}

	fileMenu := root.AddSubmenu("File")
	if runtime.GOOS != "darwin" {
		fileMenu.Add("Settings...").
			SetAccelerator("CmdOrCtrl+,").
			OnClick(func(_ *application.Context) {
				emitMenuAction("open-settings")
				navigateRoute("/settings")
			})
		fileMenu.AddSeparator()
	}
	fileMenu.Add("Close Window").OnClick(func(_ *application.Context) {
		if win != nil {
			win.Close()
		}
	})
	if runtime.GOOS != "darwin" {
		fileMenu.AddRole(application.Quit)
	}

	editMenu := root.AddSubmenu("Edit")
	editMenu.AddRole(application.Undo)
	editMenu.AddRole(application.Redo)
	editMenu.AddSeparator()
	editMenu.AddRole(application.Cut)
	editMenu.AddRole(application.Copy)
	editMenu.AddRole(application.Paste)
	editMenu.Add("Paste as Text").
		SetAccelerator("CmdOrCtrl+Shift+V").
		OnClick(func(_ *application.Context) {
			emitMenuAction("paste-as-text")
		})
	editMenu.AddRole(application.Delete)
	editMenu.AddSeparator()
	editMenu.AddRole(application.SelectAll)

	viewMenu := root.AddSubmenu("View")
	viewMenu.Add("Toggle Sidebar").
		SetAccelerator("CmdOrCtrl+b").
		OnClick(func(_ *application.Context) {
			emitMenuAction("sidebar.toggle")
		})
	viewMenu.AddSeparator()
	viewMenu.Add("Reload").
		SetAccelerator("CmdOrCtrl+r").
		OnClick(func(_ *application.Context) {
			if win != nil {
				win.Reload()
			}
		})
	viewMenu.Add("Force Reload").
		SetAccelerator("CmdOrCtrl+Shift+r").
		OnClick(func(_ *application.Context) {
			if win != nil {
				win.ForceReload()
			}
		})
	devToolsAccel := "Ctrl+Shift+I"
	if runtime.GOOS == "darwin" {
		devToolsAccel = "Alt+Command+I"
	}
	viewMenu.Add("Toggle Developer Tools").
		SetAccelerator(devToolsAccel).
		OnClick(func(_ *application.Context) {
			if win != nil {
				win.OpenDevTools()
			}
		})
	viewMenu.AddSeparator()
	viewMenu.Add("Actual Size").
		SetAccelerator("CmdOrCtrl+0").
		OnClick(func(_ *application.Context) {
			if win != nil {
				win.ZoomReset()
			}
		})
	viewMenu.Add("Zoom In").
		SetAccelerator("CmdOrCtrl+plus").
		OnClick(func(_ *application.Context) {
			if win != nil {
				win.ZoomIn()
			}
		})
	viewMenu.Add("Zoom Out").
		SetAccelerator("CmdOrCtrl+-").
		OnClick(func(_ *application.Context) {
			if win != nil {
				win.ZoomOut()
			}
		})
	viewMenu.AddSeparator()
	viewMenu.AddRole(application.ToggleFullscreen)

	navMenu := root.AddSubmenu("Navigate")
	navMenu.Add("Bots").SetAccelerator("CmdOrCtrl+1").OnClick(func(_ *application.Context) { navigateRoute("/botvis") })
	navMenu.Add("Inbox").SetAccelerator("CmdOrCtrl+2").OnClick(func(_ *application.Context) { navigateRoute("/inbox") })
	navMenu.Add("Projects").SetAccelerator("CmdOrCtrl+3").OnClick(func(_ *application.Context) { navigateRoute("/portfolio") })
	navMenu.Add("Schedules").SetAccelerator("CmdOrCtrl+4").OnClick(func(_ *application.Context) { navigateRoute("/schedules") })
	navMenu.Add("Accounts").SetAccelerator("CmdOrCtrl+5").OnClick(func(_ *application.Context) { navigateRoute("/accounts") })
	navMenu.Add("Approvals").SetAccelerator("CmdOrCtrl+6").OnClick(func(_ *application.Context) { navigateRoute("/approvals") })
	navMenu.AddSeparator()
	navMenu.Add("Settings").OnClick(func(_ *application.Context) { navigateRoute("/settings") })

	// Use the built-in WindowMenu role so Wails registers [NSApp setWindowsMenu:]
	// on macOS, enabling native tiling, Move to Display, and window list items.
	root.AddRole(application.WindowMenu)

	return root
}

type quitPromptDialogConfig struct {
	Title   string
	Message string
	Cancel  string
	Quit    string
}

func resolveQuitPromptDialog(state RunningTasksState) (quitPromptDialogConfig, bool) {
	if !state.ConfirmQuitWithRunningTasks || len(state.Tasks) == 0 {
		return quitPromptDialogConfig{}, false
	}
	count := len(state.Tasks)
	cfg := quitPromptDialogConfig{
		Title:   "Quit Botvis?",
		Message: fmt.Sprintf("%d task(s) are still running. Force quitting will interrupt them. Next time you launch Botvis, you can choose which ones to restart.", count),
		Cancel:  "Cancel",
		Quit:    "Force Quit",
	}
	if state.Labels != nil {
		if v := strings.TrimSpace(state.Labels.Title); v != "" {
			cfg.Title = v
		}
		if v := strings.TrimSpace(state.Labels.Message); v != "" {
			cfg.Message = v
		}
		if v := strings.TrimSpace(state.Labels.Cancel); v != "" {
			cfg.Cancel = v
		}
		if v := strings.TrimSpace(state.Labels.Quit); v != "" {
			cfg.Quit = v
		}
	}
	return cfg, true
}
