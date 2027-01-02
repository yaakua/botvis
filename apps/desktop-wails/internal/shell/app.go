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
	var stopUpdaterForwarder func()
	runShutdown := func() {
		shutdownOnce.Do(func() {
			if stopUpdaterForwarder != nil {
				stopUpdaterForwarder()
			}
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
	appVersion := opts.AssetHandler.AppVersion()
	appTitle := fmt.Sprintf("Botvis (%s)", stageLabel)

	startURL, webviewPath, applicationID := desktopWindowStorage(opts.Cfg)
	isProfile := webviewPath != ""
	if isProfile {
		appTitle += " · " + os.Getenv("BOTVIS_DESKTOP_WINDOW_ID")[:6]
	}
	var windowNumber atomic.Uint64
	var tray *application.SystemTray
	trayMenuCtrl := &trayMenuController{}
	var trayMu sync.Mutex
	trayUnreadManaged := false
	lastTrayStatus := trayStatusIdle
	var currentTrayState TrayUnreadState
	currentMenuState := ApplicationMenuState{
		Version:      appVersion,
		UpdateAction: menuUpdateActionCheck,
	}

	var runningTasksMu sync.RWMutex
	var runningTasksState RunningTasksState
	var quitConfirmed atomic.Bool
	var quitDialogOpen atomic.Bool
	var newWindowDialogOpen atomic.Bool
	var deepLinkMu sync.Mutex
	var pendingDeepLinkRoute string
	var windowRuntimeReady atomic.Bool
	if initialRoute, ok := ExtractDeepLinkFromArgs(os.Args[1:]); ok {
		pendingDeepLinkRoute = initialRoute
	}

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
	currentWindow := func() *application.WebviewWindow {
		if win, ok := app.Window.Current().(*application.WebviewWindow); ok {
			return win
		}
		if win, ok := app.Window.GetByName("main"); ok {
			return win.(*application.WebviewWindow)
		}
		for _, win := range app.Window.GetAll() {
			if w, ok := win.(*application.WebviewWindow); ok {
				return w
			}
		}
		return nil
	}
	requestWindow := func(name string) *application.WebviewWindow {
		if name == "" {
			return currentWindow()
		}
		window, _ := app.Window.GetByName(name)
		win, _ := window.(*application.WebviewWindow)
		return win
	}
	app = application.New(application.Options{
		Name:        "Botvis",
		Description: fmt.Sprintf("Version %s (%s)\nBot-first multi-agent project management console", appVersion, stageLabel),
		Icon:        assets.AppIcon,
		Logger:      logger,
		Mac: application.MacOptions{
			ActivationPolicy: application.ActivationPolicyRegular,
			ApplicationShouldTerminateAfterLastWindowClosed: isProfile,
		},
		Windows: application.WindowsOptions{
			WebviewUserDataPath:           webviewPath,
			DisableQuitOnLastWindowClosed: false,
		},
		Linux: application.LinuxOptions{
			ApplicationID:                 applicationID,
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
				if win := currentWindow(); win != nil && win.IsVisible() {
					dlg.AttachToWindow(win)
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
		win := currentWindow()
		if win == nil {
			return
		}
		encoded, err := json.Marshal(action)
		if err != nil {
			return
		}
		win.ExecJS(fmt.Sprintf("window.__BOTVIS_WAILS__?.emitMenuAction(%s);", string(encoded)))
	}

	showCurrentWindow := func() {
		win := currentWindow()
		if win == nil {
			return
		}
		// Wails v3 (*macosApp).show calls AppKit directly without main-thread dispatch,
		// which triggers SIGTRAP on macOS when invoked from event/callback goroutines.
		revealMainWindow(runtime.GOOS, func() {
			application.InvokeSync(app.Show)
		}, win)
	}

	nativeNotifications = newNativeNotificationManager(ctx, nil, logger, func(id string) {
		showCurrentWindow()
		win := currentWindow()
		if win == nil {
			return
		}
		encoded, err := json.Marshal(id)
		if err != nil {
			return
		}
		win.ExecJS(fmt.Sprintf("window.__BOTVIS_WAILS__?.emitNotificationClick(%s);", string(encoded)))
	})

	openTrayUnreadItem := func(item TrayUnreadItem) {
		showCurrentWindow()
		win := currentWindow()
		if win == nil {
			return
		}
		encoded, err := json.Marshal(item)
		if err != nil {
			return
		}
		win.ExecJS(fmt.Sprintf("window.__BOTVIS_WAILS__?.openTrayUnreadItem(%s);", string(encoded)))
	}

	navigateRoute := func(routePath string) {
		win := currentWindow()
		if win == nil {
			return
		}
		showCurrentWindow()
		encoded, err := json.Marshal(routePath)
		if err != nil {
			return
		}
		win.ExecJS(fmt.Sprintf("window.__BOTVIS_WAILS__?.navigate(%s);", string(encoded)))
	}

	handleIncomingDeepLink := func(rawURL string) {
		routePath, ok := ParseBotvisDeepLink(rawURL)
		if !ok {
			return
		}
		logger.Info("handling botvis deep link", "url", rawURL, "route", routePath)
		if windowRuntimeReady.Load() && currentWindow() != nil {
			navigateRoute(routePath)
			return
		}
		deepLinkMu.Lock()
		pendingDeepLinkRoute = routePath
		deepLinkMu.Unlock()
	}

	showAboutDialog := func(title string, message string) {
		go func() {
			dlg := app.Dialog.Info().
				SetTitle(title).
				SetMessage(message)
			if win := currentWindow(); win != nil && win.IsVisible() {
				dlg.AttachToWindow(win)
			}
			dlg.Show()
		}()
	}

	triggerUpdateAction := func(actionKind string) {
		eventName := menuUpdateActionEventName(actionKind)
		if eventName == "" {
			return
		}
		if currentWindow() != nil {
			showCurrentWindow()
			emitMenuAction(eventName)
			return
		}
		if mgr := opts.AssetHandler.Updater(); mgr != nil {
			go func() {
				switch actionKind {
				case menuUpdateActionDownload:
					_ = mgr.DownloadUpdate(ctx)
				case menuUpdateActionInstall:
					_ = mgr.InstallUpdate(ctx, "")
				case menuUpdateActionCheck:
					if res := mgr.CheckForUpdate(ctx); res.Checked && res.State.Status == "available" {
						mgr.StartAutoDownloadIfEnabled(ctx)
					}
				}
			}()
		}
	}

	newWindow := func(name, route string) *application.WebviewWindow {
		windowURL := startURL
		if route != "" {
			windowURL += "#" + route
		}
		win := app.Window.NewWithOptions(application.WebviewWindowOptions{
			Name:               name,
			Title:              appTitle,
			Width:              1440,
			Height:             920,
			MinWidth:           960,
			MinHeight:          640,
			URL:                windowURL,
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

		bindDesktopWindow(win, opts.AssetHandler, logger)
		return win
	}

	openSharedWindow := func(route string) {
		nextWin := newWindow(fmt.Sprintf("shared-%d", windowNumber.Add(1)), route)
		nextWin.Focus()
	}

	openNewWindowPrompt := func(win *application.WebviewWindow, labels resolvedApplicationMenu) {
		if !newWindowDialogOpen.CompareAndSwap(false, true) {
			return
		}
		if win == nil {
			win = currentWindow()
		}
		go func() {
			defer newWindowDialogOpen.Store(false)
			showNewWindowDialog(app, win, labels, func() {
				openSharedWindow("")
			}, opts.Cfg, logger)
		}()
	}

	menuCallbacks := applicationMenuCallbacks{
		NewWindow: func(labels resolvedApplicationMenu) {
			openNewWindowPrompt(currentWindow(), labels)
		},
		EmitMenuAction: emitMenuAction,
		NavigateRoute:  navigateRoute,
		ShowAbout:      showAboutDialog,
		TriggerUpdate:  triggerUpdateAction,
	}

	openAboutSettings := func() {
		navigateRoute("/settings/about")
	}

	currentTrayUpdateSection := func(menuState ApplicationMenuState) *trayUpdateMenuSection {
		return buildTrayUpdateMenuSection(menuState, appVersion, stageLabel, openAboutSettings, triggerUpdateAction)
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
			if win := currentWindow(); win != nil {
				dlg.AttachToWindow(win)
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
			if win := currentWindow(); win != nil {
				dlg.AttachToWindow(win)
			}
			return dlg.PromptForSingleSelection()
		},
		PickThemeFiles: func(_ context.Context) ([]string, error) {
			dlg := app.Dialog.OpenFile().
				SetTitle("Select Theme JSON Files").
				CanChooseDirectories(false).
				CanChooseFiles(true).
				AddFilter("Theme JSON", "*.json")
			if win := currentWindow(); win != nil {
				dlg.AttachToWindow(win)
			}
			return dlg.PromptForMultipleSelection()
		},
		SaveFile: func(_ context.Context, defaultFilename string, defaultDirectory string) (string, error) {
			dlg := app.Dialog.SaveFile().
				CanCreateDirectories(true).
				AllowsOtherFileTypes(true)
			if strings.TrimSpace(defaultFilename) != "" {
				dlg.SetFilename(defaultFilename)
			}
			if strings.TrimSpace(defaultDirectory) != "" {
				if st, err := os.Stat(defaultDirectory); err == nil && st.IsDir() {
					dlg.SetDirectory(defaultDirectory)
				}
			}
			if win := currentWindow(); win != nil {
				dlg.AttachToWindow(win)
			}
			return dlg.PromptForSingleSelection()
		},
		RevealWindow: func() {
			showCurrentWindow()
		},
		OpenNewWindow: func(name, route string) {
			if route != "" {
				openSharedWindow(route)
				return
			}
			trayMu.Lock()
			menuState := currentMenuState
			trayMu.Unlock()
			labels := resolveApplicationMenuLabels(menuState, appVersion, stageLabel)
			openNewWindowPrompt(requestWindow(name), labels)
		},
		ToggleWindowMaximise: func(name string) {
			if win := requestWindow(name); win != nil && !win.IsFullscreen() {
				win.ToggleMaximise()
			}
		},
		SetTheme: func(name, theme string) {
			win := requestWindow(name)
			if win == nil {
				return
			}
			switch theme {
			case "light":
				win.SetBackgroundColour(application.NewRGB(255, 255, 255))
			case "dark":
				win.SetBackgroundColour(application.NewRGB(24, 24, 27))
			default:
				// Follow system appearance; dark neutral fallback avoids bright white flashes.
				win.SetBackgroundColour(application.NewRGB(24, 24, 27))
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
			currentTrayState = state
			currentTray := tray
			prevStatus := lastTrayStatus
			menuState := currentMenuState
			trayMu.Unlock()
			nextStatus := trayMenuCtrl.ApplyUnreadState(app, currentTray, state, currentTrayUpdateSection(menuState), showCurrentWindow, openTrayUnreadItem, app.Quit)
			if currentTray != nil && nextStatus != prevStatus {
				trayMu.Lock()
				lastTrayStatus = nextStatus
				trayMu.Unlock()
				applyTrayIconForStatus(currentTray, nextStatus, runtime.GOOS, app.Env.IsDarkMode())
			}
		},
		SetApplicationMenuState: func(state ApplicationMenuState) {
			trayMu.Lock()
			prevMenuState := currentMenuState
			currentMenuState = state
			currentTray := tray
			trayState := currentTrayState
			trayMu.Unlock()
			if state != prevMenuState {
				app.Menu.SetApplicationMenu(buildApplicationMenu(app, currentWindow, state, appVersion, stageLabel, menuCallbacks))
			}
			if currentTray != nil {
				trayMenuCtrl.SyncMenu(app, currentTray, trayState, currentTrayUpdateSection(state), showCurrentWindow, openTrayUnreadItem, app.Quit)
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
		GetWindowState: func(name string) (bool, float64) {
			if win := requestWindow(name); win != nil {
				return win.IsFullscreen(), win.GetZoom()
			}
			return false, 1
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

	mainWin := newWindow("main", "")
	if !isProfile {
		mainWin.RegisterHook(events.Common.WindowClosing, func(evt *application.WindowEvent) {
			handleMainWindowClosing(runtime.GOOS, quitConfirmed.Load(), evt, mainWin)
		})
	}
	emitUpdateState := func(st DesktopUpdateState) {
		encoded, err := json.Marshal(st)
		if err != nil {
			return
		}
		for _, win := range app.Window.GetAll() {
			win.ExecJS(fmt.Sprintf("window.__BOTVIS_WAILS__?.emitUpdateState(%s);", string(encoded)))
		}
	}
	if mgr := opts.AssetHandler.Updater(); mgr != nil {
		subCh, unsub := mgr.Subscribe()
		stopUpdaterForwarder = unsub
		go func() {
			for {
				select {
				case <-ctx.Done():
					return
				case st, ok := <-subCh:
					if !ok {
						return
					}
					emitUpdateState(st)
				}
			}
		}()
	}
	mainWin.OnWindowEvent(events.Common.WindowRuntimeReady, func(_ *application.WindowEvent) {
		windowRuntimeReady.Store(true)
		deepLinkMu.Lock()
		queued := pendingDeepLinkRoute
		pendingDeepLinkRoute = ""
		deepLinkMu.Unlock()
		if queued != "" {
			navigateRoute(queued)
		}
	})
	app.Event.OnApplicationEvent(events.Common.ApplicationLaunchedWithUrl, func(evt *application.ApplicationEvent) {
		if evt == nil {
			return
		}
		handleIncomingDeepLink(evt.Context().URL())
	})
	if runtime.GOOS == "darwin" {
		app.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(_ *application.ApplicationEvent) {
			showCurrentWindow()
		})
		app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(_ *application.ApplicationEvent) {
			enableMacOSWebViewPictureInPicture()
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
			for _, win := range app.Window.GetAll() {
				win.SetBackgroundColour(application.NewRGB(24, 24, 27))
			}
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

	tray = setupSystemTray(app, trayMenuCtrl, currentTrayUpdateSection(currentMenuState), showCurrentWindow, openTrayUnreadItem)
	app.Menu.SetApplicationMenu(buildApplicationMenu(app, currentWindow, currentMenuState, appVersion, stageLabel, menuCallbacks))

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
	trayMenuCtrl *trayMenuController,
	updates *trayUpdateMenuSection,
	onShow func(),
	onOpenItem func(TrayUnreadItem),
) *application.SystemTray {
	tray := app.SystemTray.New()
	configureSystemTrayIcon(tray, runtime.GOOS, app.Env.IsDarkMode())
	tray.SetTooltip("Botvis")
	if trayMenuCtrl != nil {
		trayMenuCtrl.SyncMenu(app, tray, TrayUnreadState{}, updates, onShow, onOpenItem, app.Quit)
	} else {
		tray.SetMenu(buildTrayMenu(app, TrayUnreadState{}, updates, onShow, onOpenItem, app.Quit))
	}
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

func bindDesktopWindow(win *application.WebviewWindow, handler *AssetHandler, logger *slog.Logger) {
	win.OnWindowEvent(events.Common.WindowFullscreen, func(_ *application.WindowEvent) {
		win.ExecJS("window.__BOTVIS_WAILS__?.setFullscreenState(true);")
	})
	win.OnWindowEvent(events.Common.WindowUnFullscreen, func(_ *application.WindowEvent) {
		win.ExecJS("window.__BOTVIS_WAILS__?.setFullscreenState(false);")
	})
	win.OnWindowEvent(events.Common.WindowFilesDropped, func(evt *application.WindowEvent) {
		if evt == nil || handler == nil {
			return
		}
		droppedPaths := evt.Context().DroppedFiles()
		if len(droppedPaths) == 0 {
			return
		}
		dropID, entries := handler.RegisterDroppedFiles(droppedPaths)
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
		win.ExecJS(fmt.Sprintf("window.__BOTVIS_WAILS__?.handleNativeFileDrop(%s);", string(payload)))
	})
	if mgr := handler.Updater(); mgr != nil {
		win.OnWindowEvent(events.Common.WindowRuntimeReady, func(_ *application.WindowEvent) {
			if encoded, err := json.Marshal(mgr.State()); err == nil {
				win.ExecJS(fmt.Sprintf("window.__BOTVIS_WAILS__?.emitUpdateState(%s);", string(encoded)))
			}
		})
	}
	if runtime.GOOS == "darwin" {
		win.OnWindowEvent(events.Common.WindowShow, func(_ *application.WindowEvent) {
			enableMacOSWebViewPictureInPicture()
		})
	}
}
