package shell

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
)

func TestFreshWindowProfile(t *testing.T) {
	base := t.TempDir()
	parent := config.Config{BaseDir: base, RepoRoot: base, WebDistDir: filepath.Join(base, "web"), UpstreamEntry: filepath.Join(base, "server.mjs")}
	for _, key := range []string{"BOTVIS_DB_PATH", "BOTVIS_DESKTOP_STATE_DIR", "BOTVIS_UPSTREAM_URL", "T3CODE_HOME", "BOTVIS_ASSET_HUB_PORT", "BOTVIS_SANDBOX_ADMIN_TOKEN", "T3CODE_PORT", "BOTVIS_DESKTOP_PROVIDER_SOURCE"} {
		t.Setenv(key, "stale")
	}
	t.Setenv("CODEX_HOME", filepath.Join(base, "cli"))
	t.Setenv("OPENAI_API_KEY", "example")
	var previous string
	for _, reuse := range []bool{false, true} {
		cmd, err := freshWindowCommand(parent, reuse)
		if err != nil {
			t.Fatal(err)
		}
		env := map[string]string{}
		for _, item := range cmd.Env {
			key, value, _ := strings.Cut(item, "=")
			env[strings.ToUpper(key)] = value
		}
		cfg, err := config.Resolve(config.Options{Args: cmd.Args[1:], Getenv: func(k string) string { return env[k] }})
		if err != nil {
			t.Fatal(err)
		}
		if cfg.BaseDir == base || cfg.BaseDir == previous || cfg.Port != 0 || cfg.UpstreamPort != 0 || cfg.Host != "127.0.0.1" || cfg.LAN || cfg.Headless {
			t.Fatalf("unexpected window configuration: %+v", cfg)
		}
		previous = cfg.BaseDir
		t.Setenv("BOTVIS_DESKTOP_WINDOW_ID", env["BOTVIS_DESKTOP_WINDOW_ID"])
		start, webview, appID := desktopWindowStorage(cfg)
		if webview != filepath.Join(cfg.DesktopStateDir, "webview") || appID == "dev.botvis.desktop" ||
			(runtime.GOOS != "windows" && !strings.Contains(start, filepath.Base(cfg.BaseDir))) ||
			(runtime.GOOS == "windows" && start != "/") {
			t.Fatalf("unexpected webview isolation: %q, %q, %q", start, webview, appID)
		}
		for _, p := range []string{cfg.DBPath, cfg.DesktopStateDir, cfg.VaultPath, cfg.ArtifactsDir} {
			if !strings.HasPrefix(p, cfg.BaseDir+string(os.PathSeparator)) {
				t.Errorf("outside profile: %s", p)
			}
		}
		if env["BOTVIS_SANDBOX_MODE"] != "1" || env["BOTVIS_SANDBOX_INHERIT_HOST_MCP"] != "0" || env["BOTVIS_UPSTREAM_URL"] != "" || env["BOTVIS_SANDBOX_ADMIN_TOKEN"] != "" || env["T3CODE_PORT"] != "" || env["BOTVIS_ASSET_HUB_PORT"] != "" {
			t.Error("inherited host runtime")
		}
		if cfg.WebDistDir != parent.WebDistDir || cfg.UpstreamEntry != parent.UpstreamEntry {
			t.Error("lost build paths")
		}
		if reuse {
			if env["CODEX_HOME"] != os.Getenv("CODEX_HOME") || env["BOTVIS_DESKTOP_PROVIDER_SOURCE"] != base || env["HOME"] != os.Getenv("HOME") {
				t.Error("missing provider opt-in")
			}
		} else if env["CODEX_HOME"] != "" || env["OPENAI_API_KEY"] != "" || env["BOTVIS_DESKTOP_PROVIDER_SOURCE"] != "" || !strings.HasPrefix(env["HOME"], cfg.BaseDir+string(os.PathSeparator)) {
			t.Error("inherited provider credentials without opt-in")
		}
	}
}
