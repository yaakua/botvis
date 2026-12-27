# Botvis Wails v3 + Go Desktop Architecture

Botvis Desktop uses a single native Go + Wails v3 (`v3.1.0`) executable (`apps/desktop-wails`) backed by an embedded pure-Go control plane, SQLite WAL persistence, and the existing React SPA (`apps/web`). The legacy Electron shell (`apps/desktop`) has been removed.

---

## 1. High-Level Architecture

```text
+-------------------------------------------------------------------+
| Native OS Window (Wails v3.1.0 / WKWebView / WebView2 / WebKitGTK)|
|  - Window: 1440x920, macOS hidden-inset titlebar, dark/light sync |
|  - Native Menu (App, File, Edit, View, Navigate, Window)          |
|  - SystemTray + Badge + Native Folder/File Dialogs                |
+---------------------------------+---------------------------------+
                                  |
                  AssetOptions{Handler: shell.AssetHandler}
                                  |
+---------------------------------v---------------------------------+
| internal/shell (AssetHandler)                                     |
|  1. /__botvis_wails_bridge.js  -> prepends __BOTVIS_WAILS_INIT__  |
|  2. /__botvis_desktop_ipc/*    -> requires X-Botvis-Bridge-Nonce  |
|  3. /api/*, /.well-known/*,    -> proxies to local Go Gateway     |
|     /ws, /healthz                                                 |
|  4. Static apps/web/dist (or --dev-url proxy)                     |
|     - injects <script src="/__botvis_wails_bridge.js"> in <head>  |
|     - SPA fallback to index.html for TanStack Router routes       |
+---------------------------------+---------------------------------+
                                  |
                        HTTP / SSE / WebSocket
                                  |
+---------------------------------v---------------------------------+
| internal/gateway + internal/auth + internal/relay                 |
|  - All /api/extensions/botvis.core/* routes + SSE events stream   |
|  - Rotating 12h HMAC desktop bootstrap tokens + scoped devices    |
|  - Idempotency-Key replay, domain HTTP status error mapping       |
|  - RelayManager transport abstraction                             |
+----------------+--------------------------------+-----------------+
                 |                                |
    Botvis Go Control Plane             Optional Node Upstream
+----------------v----------------+    +----------v-----------------+
| config, domain, store (SQLite)  |    | internal/upstream          |
| discovery, router, inbox,       |    | supervises apps/server/    |
| scheduler, execution, governance|    | dist/bin.mjs when present  |
+---------------------------------+    +----------------------------+
```

---

## 2. Electron vs. Wails Comparison

| Dimension             | Electron (`apps/desktop`)                                            | Wails v3 + Go (`apps/desktop-wails`)                                                                                                      |
| --------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Web Rendering Engine  | Bundled Chromium (separate main + renderer + GPU + helper processes) | OS-native WebView (`WKWebView` on macOS, `WebView2` on Windows, `WebKitGTK` on Linux)                                                     |
| Control Plane Runtime | Node.js subprocess + Electron main Node runtime                      | Embedded pure-Go control plane + SQLite (`modernc.org/sqlite`, WAL mode) in a single binary                                               |
| Cold-Start Overhead   | Multi-process Chromium initialization + Node ESM module graph        | Single Go binary startup + OS WebView attach                                                                                              |
| Disk Bundle Footprint | Ships full Chromium + Electron frameworks (~200–350 MB app bundle)   | Ships single Go binary + `apps/web/dist` static bundle (no bundled Chromium)                                                              |
| Memory Footprint      | Separate V8 + Blink + Chromium GPU/Network processes                 | Single Go runtime heap + shared OS WebView                                                                                                |
| Native Integration    | Electron IPC (`contextBridge`)                                       | Pre-head bridge injection (`window.desktopBridge`) + nonce-protected `/__botvis_desktop_ipc/*` + Wails v3 native menus, tray, and dialogs |

---

## 3. Desktop Bridge & Security Model

1. **Early `<head>` Injection**: `shell.AssetHandler` injects `<script src="/__botvis_wails_bridge.js"></script>` immediately after the opening `<head>` tag (case-insensitive) of `index.html` (both for `apps/web/dist` and `--dev-url` responses).
2. **Synchronous Initialization**: `/__botvis_wails_bridge.js` prepends `window.__BOTVIS_WAILS_INIT__ = { ... }` (containing branding, locale, platform `"darwin" | "win32" | "linux"`, `PRIMARY_LOCAL_ENVIRONMENT_ID` bootstrap endpoint + rotating bootstrap token, and a per-process 256-bit random IPC nonce) and installs `window.desktopBridge` synchronously before `<title>` or module scripts run.
3. **Nonce-Protected Local IPC**: Every privileged desktop action (`pickFolder`, `pickProjectFavicon`, `pickThemeFiles`, `openExternal`, `openSystemSettings`, `getClientSettings`, `setClientSettings`, `getConnectionCatalog`, `setConnectionCatalog`, `getLocalEnvironmentBearerToken`, `readMedia`, `probeRemoteEditors`, etc.) posts to `POST /__botvis_desktop_ipc/<action>` with header `X-Botvis-Bridge-Nonce`. Requests missing or failing constant-time comparison against the process nonce are rejected with `403 Forbidden`. The bridge script deletes `nonce` from `window.__BOTVIS_WAILS_INIT__` immediately after capturing it inside its closure.
4. **Desktop State Isolation**: Desktop shell preferences (`client-settings.json`, `connection-catalog.json`, `desktop-settings.json`) are written atomically via temp-file + rename under `<baseDir>/desktop-state/`.

---

## 4. Runtime Modes

### Standalone Mode (`--standalone`)

Runs the pure-Go control plane, SQLite store, cron scheduler, local CLI provider execution, HTTP/SSE gateway, and Wails shell without spawning Node.js (`apps/server/dist/bin.mjs`).

- Ideal for Botvis-native workflows, lightweight desktop usage, CI tests, and headless servers.
- Non-Botvis upstream routes return clean `503`/`404` responses instead of proxying to Node.

### Full-Upstream Mode (Default when `apps/server/dist/bin.mjs` exists)

- `internal/upstream` supervises Node `apps/server/dist/bin.mjs --bootstrap-fd 0`, writes the `DesktopBackendBootstrap` JSON payload to stdin, polls `/.well-known/t3/environment`, federates upstream providers into `execution.Service`, and proxies non-Botvis routes (`/ws`, `/api/auth/*`, `/.well-known/*`) via `httputil.ReverseProxy`.
- On shutdown (`OnShutdown`, `SIGINT`, `SIGTERM`), sends `desktopShutdownRequest` and tears down child processes before closing SQLite.

### Headless Mode (`--headless`) & `botvis-server`

- `botvis-desktop --headless` starts the full Gateway + `AssetHandler` HTTP server (including UI serving, bridge injection, and authenticated IPC) without creating a native GUI window — used for automated smoke tests and CI.
- `botvis-server` (`cmd/botvis-server`) is the pure-Go headless server binary without any GUI/Wails window dependencies (`botvis-server` + `gateway` + `control-plane`).

---

## 5. Development, Testing & Packaging Commands

```bash
# Run all Go unit tests with the race detector
pnpm run test:desktop:wails
# or directly:
cd apps/desktop-wails && go test -count=1 -race -v ./...

# Development (starts Vite dev server + go run ./cmd/botvis-desktop --dev-url ...)
pnpm run dev:desktop

# Development in standalone pure-Go mode (no Node upstream)
node scripts/build-wails-desktop.mjs --dev --standalone

# Build & package desktop for host platform (macOS -> dist/wails/Botvis.app)
pnpm run build:desktop
# or rebuild web assets first:
node scripts/build-wails-desktop.mjs --with-web
```

### Taskfile Targets (`apps/desktop-wails/Taskfile.yml`)

- `task test` — `go test -count=1 -race -v ./internal/... ./cmd/...`
- `task vet` — `go vet ./...`
- `task build` — builds `bin/botvis-desktop` and `bin/botvis-server`
- `task dev` — runs `botvis-desktop --standalone --dev-url http://127.0.0.1:5733`
- `task package:mac`, `task package:win`, `task package:linux` — invokes `scripts/build-wails-desktop.mjs`

---

## 6. Cross-Platform Packaging

- **macOS (`--platform mac`)**: Uses `build/darwin/Info.plist` (`CFBundleIdentifier = dev.botvis.desktop`, `botvis://` URL scheme, `NSAllowsLocalNetworking = true`), converts `assets/icon.png` to `icon.icns` via `sips` + `iconutil`, bundles `apps/web/dist` under `Contents/Resources/web`, assembles `dist/wails/Botvis.app`, and applies ad-hoc signature `codesign --force --deep --sign -`.
- **Windows (`--platform win`)**: Cross-compiles `botvis-desktop.exe` (`-ldflags="-H windowsgui -s -w"`) and `botvis-server.exe` into `dist/wails/windows-<arch>/` alongside `build/windows/icon.ico`, `wails.exe.manifest`, `info.json`, and `web/`.
- **Linux (`--platform linux`)**: Builds `botvis-desktop` and `botvis-server` into `dist/wails/linux-<arch>/` alongside `build/linux/botvis.desktop`, `dev.botvis.desktop.metainfo.xml`, `icon.png`, and `web/`.
