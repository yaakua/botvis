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

	srv := &http.Server{
		Handler:           opts.AssetHandler,
		ReadHeaderTimeout: 10 * time.Second,
		// Zero WriteTimeout so long-lived SSE streams (/api/extensions/botvis.core/events/stream) never time out.
		WriteTimeout: 0,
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
	runShutdown := func() {
		shutdownOnce.Do(func() {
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

	app := application.New(application.Options{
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

	navigateRoute := func(routePath string) {
		if mainWin == nil {
			return
		}
		mainWin.Show()
		mainWin.Focus()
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
			if mainWin != nil {
				mainWin.Show()
				mainWin.Focus()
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
		SetNotificationBadge: func(count int, _ string) {
			if tray == nil {
				return
			}
			if count > 0 {
				tray.SetLabel(fmt.Sprintf(" %d", count))
				tray.SetTooltip(fmt.Sprintf("Botvis — %d unread", count))
			} else {
				tray.SetLabel("")
				tray.SetTooltip("Botvis")
			}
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

	mainWin.OnWindowEvent(events.Common.WindowFullscreen, func(_ *application.WindowEvent) {
		mainWin.ExecJS("window.__BOTVIS_WAILS__?.setFullscreenState(true);")
	})
	mainWin.OnWindowEvent(events.Common.WindowUnFullscreen, func(_ *application.WindowEvent) {
		mainWin.ExecJS("window.__BOTVIS_WAILS__?.setFullscreenState(false);")
	})
	app.Event.OnApplicationEvent(events.Common.ThemeChanged, func(_ *application.ApplicationEvent) {
		// Re-evaluate system theme background on OS dark/light change if user preference is system.
		if opts.AssetHandler.loadDesktopSettings().Theme == "system" {
			mainWin.SetBackgroundColour(application.NewRGB(24, 24, 27))
		}
	})

	tray = setupSystemTray(app, mainWin, navigateRoute)
	app.Menu.SetApplicationMenu(buildApplicationMenu(app, mainWin, emitMenuAction, navigateRoute))

	go func() {
		<-ctx.Done()
		app.Quit()
	}()

	err := app.Run()
	runShutdown()
	return err
}

func setupSystemTray(
	app *application.App,
	win *application.WebviewWindow,
	navigateRoute func(string),
) *application.SystemTray {
	tray := app.SystemTray.New()
	tray.SetIcon(assets.TrayIcon)
	tray.SetTooltip("Botvis")

	menu := app.Menu.New()
	menu.Add("Show Botvis").OnClick(func(_ *application.Context) {
		if win != nil {
			win.Show()
			win.Focus()
		}
	})
	menu.AddSeparator()
	menu.Add("Bots").OnClick(func(_ *application.Context) { navigateRoute("/botvis") })
	menu.Add("Inbox").OnClick(func(_ *application.Context) { navigateRoute("/inbox") })
	menu.Add("Projects").OnClick(func(_ *application.Context) { navigateRoute("/portfolio") })
	menu.Add("Schedules").OnClick(func(_ *application.Context) { navigateRoute("/schedules") })
	menu.Add("Settings...").OnClick(func(_ *application.Context) { navigateRoute("/settings") })
	menu.AddSeparator()
	menu.Add("Quit Botvis").OnClick(func(_ *application.Context) {
		app.Quit()
	})
	tray.SetMenu(menu)
	tray.OnClick(func() {
		if win != nil {
			win.Show()
			win.Focus()
		}
	})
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

	winMenu := root.AddSubmenu("Window")
	winMenu.AddRole(application.Minimise)
	winMenu.AddRole(application.Zoom)
	if runtime.GOOS == "darwin" {
		winMenu.AddSeparator()
		winMenu.AddRole(application.Front)
	}

	return root
}
