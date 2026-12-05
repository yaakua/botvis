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

// TrayIcon holds the 32x32 Botvis system tray icon PNG.
//
//go:embed tray-icon.png
var TrayIcon []byte
