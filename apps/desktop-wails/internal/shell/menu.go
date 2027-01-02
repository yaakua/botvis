package shell

import (
	"fmt"
	"runtime"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const (
	menuUpdateActionCheck       = "check"
	menuUpdateActionChecking    = "checking"
	menuUpdateActionDownload    = "download"
	menuUpdateActionDownloading = "downloading"
	menuUpdateActionInstall     = "install"
	menuUpdateActionInstalling  = "installing"
	menuUpdateActionDisabled    = "disabled"
)

type resolvedApplicationMenu struct {
	AppMenu              string
	About                string
	AboutTitle           string
	AboutMessage         string
	Version              string
	UpdateAction         string
	UpdateActionKind     string
	UpdateEnabled        bool
	Settings             string
	Services             string
	Hide                 string
	HideOthers           string
	ShowAll              string
	Quit                 string
	File                 string
	NewWindow            string
	WindowChoice         string
	ShareWindow          string
	FreshWindow          string
	ProviderChoice       string
	ReuseProviders       string
	SetupProviders       string
	WindowCancel         string
	WindowError          string
	CloseWindow          string
	QuitShort            string
	Edit                 string
	Undo                 string
	Redo                 string
	Cut                  string
	Copy                 string
	Paste                string
	PasteAsText          string
	Delete               string
	SelectAll            string
	View                 string
	ToggleSidebar        string
	Reload               string
	ForceReload          string
	ToggleDeveloperTools string
	ActualSize           string
	ZoomIn               string
	ZoomOut              string
	ToggleFullScreen     string
	Navigate             string
	NavBots              string
	NavInbox             string
	NavProjects          string
	NavSchedules         string
	NavAccounts          string
	NavApprovals         string
	NavSettings          string
	Window               string
	Minimize             string
	Zoom                 string
	BringAllToFront      string
	Help                 string
}

type applicationMenuCallbacks struct {
	NewWindow      func(resolvedApplicationMenu)
	EmitMenuAction func(string)
	NavigateRoute  func(string)
	ShowAbout      func(title string, message string)
	TriggerUpdate  func(action string)
}

func normalizeMenuUpdateActionKind(raw string) string {
	switch strings.TrimSpace(strings.ToLower(raw)) {
	case menuUpdateActionChecking:
		return menuUpdateActionChecking
	case menuUpdateActionDownload:
		return menuUpdateActionDownload
	case menuUpdateActionDownloading:
		return menuUpdateActionDownloading
	case menuUpdateActionInstall:
		return menuUpdateActionInstall
	case menuUpdateActionInstalling:
		return menuUpdateActionInstalling
	case menuUpdateActionDisabled:
		return menuUpdateActionDisabled
	default:
		return menuUpdateActionCheck
	}
}

func isMenuUpdateActionEnabled(kind string) bool {
	switch kind {
	case menuUpdateActionChecking, menuUpdateActionDownloading, menuUpdateActionInstalling, menuUpdateActionDisabled:
		return false
	default:
		return true
	}
}

func menuUpdateActionEventName(kind string) string {
	switch kind {
	case menuUpdateActionDownload:
		return "updates.download"
	case menuUpdateActionInstall:
		return "updates.install"
	case menuUpdateActionCheck:
		return "updates.check"
	default:
		return ""
	}
}

func resolveApplicationMenuLabels(
	state ApplicationMenuState,
	appVersion string,
	stageLabel string,
) resolvedApplicationMenu {
	version := strings.TrimSpace(state.Version)
	if version == "" {
		version = strings.TrimSpace(appVersion)
	}
	if version == "" {
		version = defaultAppVersion
	}
	stage := strings.TrimSpace(stageLabel)
	versionLine := fmt.Sprintf("Version %s", version)
	aboutMessage := fmt.Sprintf("Version %s\nBot-first multi-agent project management console", version)
	if stage != "" {
		aboutMessage = fmt.Sprintf("Version %s (%s)\nBot-first multi-agent project management console", version, stage)
	}

	actionKind := normalizeMenuUpdateActionKind(state.UpdateAction)
	defaultUpdateLabel := "Check for Updates..."
	switch actionKind {
	case menuUpdateActionChecking:
		defaultUpdateLabel = "Checking for Updates..."
	case menuUpdateActionDownload:
		defaultUpdateLabel = "Download Update..."
	case menuUpdateActionDownloading:
		defaultUpdateLabel = "Downloading Update..."
	case menuUpdateActionInstall:
		defaultUpdateLabel = "Restart to Update..."
	case menuUpdateActionInstalling:
		defaultUpdateLabel = "Installing Update..."
	case menuUpdateActionDisabled:
		defaultUpdateLabel = "Updates Unavailable"
	}

	resolved := resolvedApplicationMenu{
		AppMenu:              "Botvis",
		About:                "About Botvis",
		AboutTitle:           "About Botvis",
		AboutMessage:         aboutMessage,
		Version:              versionLine,
		UpdateAction:         defaultUpdateLabel,
		UpdateActionKind:     actionKind,
		UpdateEnabled:        isMenuUpdateActionEnabled(actionKind),
		Settings:             "Settings...",
		Services:             "Services",
		Hide:                 "Hide Botvis",
		HideOthers:           "Hide Others",
		ShowAll:              "Show All",
		Quit:                 "Quit Botvis",
		File:                 "File",
		NewWindow:            "New Window",
		WindowChoice:         "Share the current Botvis account and projects, or start fresh to sign in with another account.",
		ShareWindow:          "Use Current Login",
		FreshWindow:          "Fresh Window",
		ProviderChoice:       "Reuse local AI providers and CLI sign-ins? Changes to shared CLI sign-ins affect both windows. The Botvis account and projects stay separate.",
		ReuseProviders:       "Reuse Providers",
		SetupProviders:       "Set Up Manually",
		WindowCancel:         "Cancel",
		WindowError:          "Could not open a new window",
		CloseWindow:          "Close Window",
		QuitShort:            "Quit",
		Edit:                 "Edit",
		Undo:                 "Undo",
		Redo:                 "Redo",
		Cut:                  "Cut",
		Copy:                 "Copy",
		Paste:                "Paste",
		PasteAsText:          "Paste as Text",
		Delete:               "Delete",
		SelectAll:            "Select All",
		View:                 "View",
		ToggleSidebar:        "Toggle Sidebar",
		Reload:               "Reload",
		ForceReload:          "Force Reload",
		ToggleDeveloperTools: "Toggle Developer Tools",
		ActualSize:           "Actual Size",
		ZoomIn:               "Zoom In",
		ZoomOut:              "Zoom Out",
		ToggleFullScreen:     "Toggle Full Screen",
		Navigate:             "Navigate",
		NavBots:              "Bots",
		NavInbox:             "Inbox",
		NavProjects:          "Projects",
		NavSchedules:         "Schedules",
		NavAccounts:          "Accounts",
		NavApprovals:         "Approvals",
		NavSettings:          "Settings",
		Window:               "Window",
		Minimize:             "Minimize",
		Zoom:                 "Zoom",
		BringAllToFront:      "Bring All to Front",
		Help:                 "Help",
	}

	if state.Labels == nil {
		return resolved
	}
	override := func(dst *string, val string) {
		if trimmed := strings.TrimSpace(val); trimmed != "" {
			*dst = trimmed
		}
	}

	l := state.Labels
	override(&resolved.AppMenu, l.AppMenu)
	override(&resolved.About, l.About)
	override(&resolved.AboutTitle, l.AboutTitle)
	override(&resolved.AboutMessage, l.AboutMessage)
	override(&resolved.Version, l.Version)
	override(&resolved.UpdateAction, l.UpdateAction)
	override(&resolved.Settings, l.Settings)
	override(&resolved.Services, l.Services)
	override(&resolved.Hide, l.Hide)
	override(&resolved.HideOthers, l.HideOthers)
	override(&resolved.ShowAll, l.ShowAll)
	override(&resolved.Quit, l.Quit)
	override(&resolved.File, l.File)
	override(&resolved.NewWindow, l.NewWindow)
	override(&resolved.WindowChoice, l.WindowChoice)
	override(&resolved.ShareWindow, l.ShareWindow)
	override(&resolved.FreshWindow, l.FreshWindow)
	override(&resolved.ProviderChoice, l.ProviderChoice)
	override(&resolved.ReuseProviders, l.ReuseProviders)
	override(&resolved.SetupProviders, l.SetupProviders)
	override(&resolved.WindowCancel, l.WindowCancel)
	override(&resolved.WindowError, l.WindowError)
	override(&resolved.CloseWindow, l.CloseWindow)
	override(&resolved.QuitShort, l.QuitShort)
	override(&resolved.Edit, l.Edit)
	override(&resolved.Undo, l.Undo)
	override(&resolved.Redo, l.Redo)
	override(&resolved.Cut, l.Cut)
	override(&resolved.Copy, l.Copy)
	override(&resolved.Paste, l.Paste)
	override(&resolved.PasteAsText, l.PasteAsText)
	override(&resolved.Delete, l.Delete)
	override(&resolved.SelectAll, l.SelectAll)
	override(&resolved.View, l.View)
	override(&resolved.ToggleSidebar, l.ToggleSidebar)
	override(&resolved.Reload, l.Reload)
	override(&resolved.ForceReload, l.ForceReload)
	override(&resolved.ToggleDeveloperTools, l.ToggleDeveloperTools)
	override(&resolved.ActualSize, l.ActualSize)
	override(&resolved.ZoomIn, l.ZoomIn)
	override(&resolved.ZoomOut, l.ZoomOut)
	override(&resolved.ToggleFullScreen, l.ToggleFullScreen)
	override(&resolved.Navigate, l.Navigate)
	override(&resolved.NavBots, l.NavBots)
	override(&resolved.NavInbox, l.NavInbox)
	override(&resolved.NavProjects, l.NavProjects)
	override(&resolved.NavSchedules, l.NavSchedules)
	override(&resolved.NavAccounts, l.NavAccounts)
	override(&resolved.NavApprovals, l.NavApprovals)
	override(&resolved.NavSettings, l.NavSettings)
	override(&resolved.Window, l.Window)
	override(&resolved.Minimize, l.Minimize)
	override(&resolved.Zoom, l.Zoom)
	override(&resolved.BringAllToFront, l.BringAllToFront)
	override(&resolved.Help, l.Help)
	return resolved
}

func addLocalizedRole(menu *application.Menu, role application.Role, label string) *application.MenuItem {
	menu.AddRole(role)
	item := menu.FindByRole(role)
	if item != nil && strings.TrimSpace(label) != "" {
		item.SetLabel(label)
	}
	return item
}

func buildTrayUpdateMenuSection(
	state ApplicationMenuState,
	appVersion string,
	stageLabel string,
	onOpenAbout func(),
	onTriggerUpdate func(action string),
) *trayUpdateMenuSection {
	resolved := resolveApplicationMenuLabels(state, appVersion, stageLabel)
	var updateClick func()
	if resolved.UpdateEnabled && onTriggerUpdate != nil {
		actionKind := resolved.UpdateActionKind
		updateClick = func() {
			onTriggerUpdate(actionKind)
		}
	}
	return &trayUpdateMenuSection{
		VersionLabel:  resolved.Version,
		OnVersion:     onOpenAbout,
		UpdateLabel:   resolved.UpdateAction,
		UpdateEnabled: resolved.UpdateEnabled,
		OnUpdate:      updateClick,
	}
}

func buildApplicationMenu(
	app *application.App,
	currentWindow func() *application.WebviewWindow,
	state ApplicationMenuState,
	appVersion string,
	stageLabel string,
	callbacks applicationMenuCallbacks,
) *application.Menu {
	resolved := resolveApplicationMenuLabels(state, appVersion, stageLabel)
	root := app.Menu.New()

	addVersionAndUpdateItems := func(target *application.Menu) {
		versionItem := target.Add(resolved.Version)
		if callbacks.NavigateRoute != nil {
			versionItem.OnClick(func(_ *application.Context) {
				callbacks.NavigateRoute("/settings/about")
			})
		} else {
			versionItem.SetEnabled(false)
		}

		updateItem := target.Add(resolved.UpdateAction)
		if !resolved.UpdateEnabled {
			updateItem.SetEnabled(false)
		} else if callbacks.TriggerUpdate != nil {
			actionKind := resolved.UpdateActionKind
			updateItem.OnClick(func(_ *application.Context) {
				callbacks.TriggerUpdate(actionKind)
			})
		}
	}

	onAboutClick := func(_ *application.Context) {
		if callbacks.ShowAbout != nil {
			callbacks.ShowAbout(resolved.AboutTitle, resolved.AboutMessage)
			return
		}
		app.Menu.ShowAbout()
	}

	if runtime.GOOS == "darwin" {
		appMenu := root.AddSubmenu(resolved.AppMenu)
		appMenu.Add(resolved.About).OnClick(onAboutClick)
		addVersionAndUpdateItems(appMenu)
		appMenu.AddSeparator()
		appMenu.Add(resolved.Settings).
			SetAccelerator("CmdOrCtrl+,").
			OnClick(func(_ *application.Context) {
				if callbacks.EmitMenuAction != nil {
					callbacks.EmitMenuAction("open-settings")
				}
				if callbacks.NavigateRoute != nil {
					callbacks.NavigateRoute("/settings")
				}
			})
		appMenu.AddSeparator()
		addLocalizedRole(appMenu, application.ServicesMenu, resolved.Services)
		appMenu.AddSeparator()
		addLocalizedRole(appMenu, application.Hide, resolved.Hide)
		addLocalizedRole(appMenu, application.HideOthers, resolved.HideOthers)
		addLocalizedRole(appMenu, application.UnHide, resolved.ShowAll)
		appMenu.AddSeparator()
		addLocalizedRole(appMenu, application.Quit, resolved.Quit)
	}

	fileMenu := root.AddSubmenu(resolved.File)
	if runtime.GOOS != "darwin" {
		fileMenu.Add(resolved.Settings).
			SetAccelerator("CmdOrCtrl+,").
			OnClick(func(_ *application.Context) {
				if callbacks.EmitMenuAction != nil {
					callbacks.EmitMenuAction("open-settings")
				}
				if callbacks.NavigateRoute != nil {
					callbacks.NavigateRoute("/settings")
				}
			})
		fileMenu.AddSeparator()
	}
	fileMenu.Add(resolved.NewWindow + "…").OnClick(func(_ *application.Context) {
		callbacks.NewWindow(resolved)
	})
	fileMenu.Add(resolved.CloseWindow).OnClick(func(_ *application.Context) {
		if win := currentWindow(); win != nil {
			win.Close()
		}
	})
	if runtime.GOOS != "darwin" {
		addLocalizedRole(fileMenu, application.Quit, resolved.QuitShort)
	}

	editMenu := root.AddSubmenu(resolved.Edit)
	addLocalizedRole(editMenu, application.Undo, resolved.Undo)
	addLocalizedRole(editMenu, application.Redo, resolved.Redo)
	editMenu.AddSeparator()
	addLocalizedRole(editMenu, application.Cut, resolved.Cut)
	addLocalizedRole(editMenu, application.Copy, resolved.Copy)
	addLocalizedRole(editMenu, application.Paste, resolved.Paste)
	editMenu.Add(resolved.PasteAsText).
		SetAccelerator("CmdOrCtrl+Shift+V").
		OnClick(func(_ *application.Context) {
			if callbacks.EmitMenuAction != nil {
				callbacks.EmitMenuAction("paste-as-text")
			}
		})
	addLocalizedRole(editMenu, application.Delete, resolved.Delete)
	editMenu.AddSeparator()
	addLocalizedRole(editMenu, application.SelectAll, resolved.SelectAll)

	viewMenu := root.AddSubmenu(resolved.View)
	viewMenu.Add(resolved.ToggleSidebar).
		SetAccelerator("CmdOrCtrl+b").
		OnClick(func(_ *application.Context) {
			if callbacks.EmitMenuAction != nil {
				callbacks.EmitMenuAction("sidebar.toggle")
			}
		})
	viewMenu.AddSeparator()
	viewMenu.Add(resolved.Reload).
		SetAccelerator("CmdOrCtrl+r").
		OnClick(func(_ *application.Context) {
			if win := currentWindow(); win != nil {
				win.Reload()
			}
		})
	viewMenu.Add(resolved.ForceReload).
		SetAccelerator("CmdOrCtrl+Shift+r").
		OnClick(func(_ *application.Context) {
			if win := currentWindow(); win != nil {
				win.ForceReload()
			}
		})
	devToolsAccel := "Ctrl+Shift+I"
	if runtime.GOOS == "darwin" {
		devToolsAccel = "Alt+Command+I"
	}
	viewMenu.Add(resolved.ToggleDeveloperTools).
		SetAccelerator(devToolsAccel).
		OnClick(func(_ *application.Context) {
			if win := currentWindow(); win != nil {
				win.OpenDevTools()
			}
		})
	viewMenu.AddSeparator()
	viewMenu.Add(resolved.ActualSize).
		SetAccelerator("CmdOrCtrl+0").
		OnClick(func(_ *application.Context) {
			if win := currentWindow(); win != nil {
				win.ZoomReset()
			}
		})
	viewMenu.Add(resolved.ZoomIn).
		SetAccelerator("CmdOrCtrl+plus").
		OnClick(func(_ *application.Context) {
			if win := currentWindow(); win != nil {
				win.ZoomIn()
			}
		})
	viewMenu.Add(resolved.ZoomOut).
		SetAccelerator("CmdOrCtrl+-").
		OnClick(func(_ *application.Context) {
			if win := currentWindow(); win != nil {
				win.ZoomOut()
			}
		})
	viewMenu.AddSeparator()
	addLocalizedRole(viewMenu, application.ToggleFullscreen, resolved.ToggleFullScreen)

	navMenu := root.AddSubmenu(resolved.Navigate)
	navClick := func(routePath string) func(_ *application.Context) {
		return func(_ *application.Context) {
			if callbacks.NavigateRoute != nil {
				callbacks.NavigateRoute(routePath)
			}
		}
	}
	navMenu.Add(resolved.NavBots).SetAccelerator("CmdOrCtrl+1").OnClick(navClick("/botvis"))
	navMenu.Add(resolved.NavInbox).SetAccelerator("CmdOrCtrl+2").OnClick(navClick("/inbox"))
	navMenu.Add(resolved.NavProjects).SetAccelerator("CmdOrCtrl+3").OnClick(navClick("/portfolio"))
	navMenu.Add(resolved.NavSchedules).SetAccelerator("CmdOrCtrl+4").OnClick(navClick("/schedules"))
	navMenu.Add(resolved.NavAccounts).SetAccelerator("CmdOrCtrl+5").OnClick(navClick("/accounts"))
	navMenu.Add(resolved.NavApprovals).SetAccelerator("CmdOrCtrl+6").OnClick(navClick("/approvals"))
	navMenu.AddSeparator()
	navMenu.Add(resolved.NavSettings).OnClick(navClick("/settings"))

	// Use the built-in WindowMenu role so Wails registers [NSApp setWindowsMenu:]
	// on macOS, enabling native tiling, Move to Display, and window list items.
	addLocalizedRole(root, application.WindowMenu, resolved.Window)
	if item := root.FindByRole(application.Minimise); item != nil {
		item.SetLabel(resolved.Minimize)
	}
	if item := root.FindByRole(application.Zoom); item != nil {
		item.SetLabel(resolved.Zoom)
	}
	if item := root.FindByRole(application.Front); item != nil {
		item.SetLabel(resolved.BringAllToFront)
	}
	if item := root.FindByRole(application.CloseWindow); item != nil {
		item.SetLabel(resolved.CloseWindow)
	}

	if runtime.GOOS != "darwin" {
		helpMenu := root.AddSubmenu(resolved.Help)
		addVersionAndUpdateItems(helpMenu)
		helpMenu.AddSeparator()
		helpMenu.Add(resolved.About).OnClick(onAboutClick)
	}

	return root
}
