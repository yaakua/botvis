package shell

import (
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/yaakua/botvis/apps/desktop-wails/assets"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
)

func freshWindowCommand(parent config.Config, reuseProviders bool) (*exec.Cmd, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	var nonce [12]byte
	rand.Read(nonce[:])
	id := hex.EncodeToString(nonce[:])
	root := filepath.Join(parent.BaseDir, "window-profiles")
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, err
	}
	dir := filepath.Join(root, id)
	if err := os.Mkdir(dir, 0700); err != nil {
		return nil, err
	}

	cmd := exec.Command(exe, "--data-dir", dir, "--port", "0", "--repo-root", parent.RepoRoot, "--dev-url", parent.DevURL)
	cmd.Dir = dir
	cmd.Stderr = os.Stderr
	// Start with the OS session only. Parent database, auth, relay and port overrides must never win.
	for _, entry := range os.Environ() {
		name, _, _ := strings.Cut(entry, "=")
		switch strings.ToUpper(name) {
		case "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMDATA",
			"TMP", "TEMP", "TMPDIR", "SHELL", "USER", "LOGNAME", "USERNAME", "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "TZ",
			"DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "XDG_CURRENT_DESKTOP",
			"HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
			"BOTVIS_NODE_BIN", "BOTVIS_BACKEND_URL", "BOTVIS_WEB_URL", "BOTVIS_GATEWAY_URL":
			cmd.Env = append(cmd.Env, entry)
		case "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME",
			"CODEX_HOME", "CLAUDE_CONFIG_DIR", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "PI_CODING_AGENT_DIR",
			"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN",
			"OPENAI_API_KEY", "OPENAI_BASE_URL", "GEMINI_API_KEY", "GOOGLE_API_KEY", "CURSOR_API_KEY", "XAI_API_KEY":
			if reuseProviders {
				cmd.Env = append(cmd.Env, entry)
			}
		}
	}
	cmd.Env = append(cmd.Env,
		"BOTVIS_WEB_DIST="+parent.WebDistDir, "BOTVIS_UPSTREAM_ENTRY="+parent.UpstreamEntry,
		"BOTVIS_DESKTOP_WINDOW_ID="+id, "BOTVIS_SANDBOX_MODE=1", "BOTVIS_SANDBOX_ENV_MODE=fresh",
		"BOTVIS_SANDBOX_PROFILE_ID="+id, "BOTVIS_SANDBOX_SCHEMA_ID="+id[:16], "BOTVIS_SANDBOX_INHERIT_HOST_MCP=0",
	)
	if reuseProviders {
		cmd.Env = append(cmd.Env, "BOTVIS_DESKTOP_PROVIDER_SOURCE="+parent.BaseDir)
	} else {
		home := filepath.Join(dir, "home")
		if err := os.Mkdir(home, 0700); err != nil {
			return nil, err
		}
		cmd.Env = append(cmd.Env, "HOME="+home, "USERPROFILE="+home, "APPDATA="+filepath.Join(home, "AppData", "Roaming"),
			"LOCALAPPDATA="+filepath.Join(home, "AppData", "Local"), "CLAUDE_CONFIG_DIR="+filepath.Join(home, ".claude"))
	}
	return cmd, nil
}

func desktopWindowStorage(cfg config.Config) (startURL, webviewDataPath, applicationID string) {
	id := os.Getenv("BOTVIS_DESKTOP_WINDOW_ID")
	if _, err := hex.DecodeString(id); err != nil || len(id) != 24 || filepath.Base(cfg.BaseDir) != id {
		return "/", "", "dev.botvis.desktop"
	}
	// WebView2 requires the default host. WebKit partitions storage by origin.
	startURL = "wails://window-" + id + ".localhost/"
	if runtime.GOOS == "windows" {
		startURL = "/"
	}
	return startURL, filepath.Join(cfg.DesktopStateDir, "webview"), "dev.botvis.desktop.window" + id
}

func showNewWindowDialog(app *application.App, win *application.WebviewWindow, labels resolvedApplicationMenu, share func(), cfg config.Config, logger *slog.Logger) {
	choose := func(title, message, primary, secondary string, onPrimary, onSecondary func()) {
		dialog := app.Dialog.Question().SetIcon(assets.AppIcon).SetTitle(title).SetMessage(message)
		if win != nil && win.IsVisible() {
			dialog.AttachToWindow(win)
		}
		dialog.SetCancelButton(dialog.AddButton(labels.WindowCancel))
		dialog.AddButton(secondary).OnClick(onSecondary)
		dialog.SetDefaultButton(dialog.AddButton(primary).OnClick(onPrimary))
		dialog.Show()
	}
	launch := func(reuse bool) {
		go func() {
			cmd, err := freshWindowCommand(cfg, reuse)
			if err == nil {
				err = cmd.Run()
			}
			if err != nil {
				logger.Error("fresh desktop window failed", "error", err)
				app.Dialog.Error().SetTitle(labels.WindowError).SetMessage(err.Error()).Show()
			}
		}()
	}
	choose(labels.NewWindow, labels.WindowChoice, labels.ShareWindow, labels.FreshWindow+"…", share, func() {
		choose(labels.FreshWindow, labels.ProviderChoice, labels.SetupProviders, labels.ReuseProviders,
			func() { launch(false) }, func() { launch(true) })
	})
}
