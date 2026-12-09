package assets

import _ "embed"

// BridgeScript holds the JavaScript bridge installed into the Wails WebView
// before any page scripts execute.
//
//go:embed wails-desktop-bridge.js
var BridgeScript string

// AppIcon holds the 1024x1024 Botvis desktop application icon PNG.
//
//go:embed icon.png
var AppIcon []byte

// TrayIcon holds the 32x32 black monochrome Botvis system tray icon PNG
// (used as a template image on macOS and for light-mode taskbars elsewhere).
//
//go:embed tray-icon.png
var TrayIcon []byte

// TrayIconDark holds the 32x32 white monochrome Botvis system tray icon PNG
// for dark-mode taskbars on platforms without native template-image inversion.
//
//go:embed tray-icon-dark.png
var TrayIconDark []byte
