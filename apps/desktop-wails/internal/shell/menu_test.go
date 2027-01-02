package shell

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestResolveApplicationMenuLabelsDefaults(t *testing.T) {
	resolved := resolveApplicationMenuLabels(ApplicationMenuState{}, "0.2.5", "Alpha")
	if resolved.Version != "Version 0.2.5" {
		t.Fatalf("expected default version label, got %q", resolved.Version)
	}
	if resolved.UpdateAction != "Check for Updates..." || resolved.UpdateActionKind != menuUpdateActionCheck || !resolved.UpdateEnabled {
		t.Fatalf("unexpected default update action: label=%q kind=%q enabled=%v", resolved.UpdateAction, resolved.UpdateActionKind, resolved.UpdateEnabled)
	}
	if !strings.Contains(resolved.AboutMessage, "0.2.5") || !strings.Contains(resolved.AboutMessage, "Alpha") {
		t.Fatalf("expected AboutMessage to contain version and stage, got %q", resolved.AboutMessage)
	}
	if resolved.File != "File" || resolved.Edit != "Edit" || resolved.View != "View" || resolved.Navigate != "Navigate" || resolved.Window != "Window" || resolved.Help != "Help" {
		t.Fatalf("unexpected default top-level menu labels: %+v", resolved)
	}
}

func TestResolveApplicationMenuLabelsLocalizedAndUpdateStates(t *testing.T) {
	resolved := resolveApplicationMenuLabels(
		ApplicationMenuState{
			Version:      "0.3.0",
			UpdateAction: menuUpdateActionInstall,
			Labels: &ApplicationMenuLabels{
				About:        "关于 Botvis",
				AboutTitle:   "关于 Botvis",
				AboutMessage: "版本 0.3.0 (Alpha)",
				Version:      "版本 0.3.0",
				UpdateAction: "重启以更新 (v0.3.1)",
				Settings:     "设置…",
				File:         "文件",
				Edit:         "编辑",
				View:         "视图",
				Navigate:     "导航",
				Window:       "窗口",
				Help:         "帮助",
				Quit:         "退出 Botvis",
			},
		},
		"0.2.5",
		"Alpha",
	)

	if resolved.About != "关于 Botvis" || resolved.Version != "版本 0.3.0" || resolved.UpdateAction != "重启以更新 (v0.3.1)" {
		t.Fatalf("unexpected localized app menu labels: %+v", resolved)
	}
	if resolved.UpdateActionKind != menuUpdateActionInstall || !resolved.UpdateEnabled {
		t.Fatalf("expected install update action to be enabled, got kind=%q enabled=%v", resolved.UpdateActionKind, resolved.UpdateEnabled)
	}
	if menuUpdateActionEventName(resolved.UpdateActionKind) != "updates.install" {
		t.Fatalf("unexpected event name: %q", menuUpdateActionEventName(resolved.UpdateActionKind))
	}

	checking := resolveApplicationMenuLabels(ApplicationMenuState{UpdateAction: menuUpdateActionChecking}, "0.3.0", "")
	if checking.UpdateEnabled || menuUpdateActionEventName(checking.UpdateActionKind) != "" {
		t.Fatalf("expected checking action to be disabled, got enabled=%v event=%q", checking.UpdateEnabled, menuUpdateActionEventName(checking.UpdateActionKind))
	}

	downloading := resolveApplicationMenuLabels(ApplicationMenuState{UpdateAction: menuUpdateActionDownloading}, "0.3.0", "")
	if downloading.UpdateEnabled {
		t.Fatal("expected downloading action to be disabled")
	}

	installing := resolveApplicationMenuLabels(ApplicationMenuState{UpdateAction: menuUpdateActionInstalling}, "0.3.0", "")
	if installing.UpdateEnabled || menuUpdateActionEventName(installing.UpdateActionKind) != "" || installing.UpdateAction != "Installing Update..." {
		t.Fatalf("expected installing action to be disabled, got %+v", installing)
	}

	disabled := resolveApplicationMenuLabels(ApplicationMenuState{UpdateAction: menuUpdateActionDisabled}, "0.3.0", "")
	if disabled.UpdateEnabled {
		t.Fatal("expected disabled action to be disabled")
	}
}

func TestPopulateTrayMenuWithUpdates(t *testing.T) {
	var openedAbout bool
	var triggeredAction string
	section := buildTrayUpdateMenuSection(
		ApplicationMenuState{
			Version:      "0.4.0",
			UpdateAction: menuUpdateActionDownload,
			Labels: &ApplicationMenuLabels{
				Version:      "版本 0.4.0",
				UpdateAction: "下载更新 (v0.4.1)…",
			},
		},
		"0.4.0",
		"Alpha",
		func() { openedAbout = true },
		func(action string) { triggeredAction = action },
	)

	builder := &fakeTrayMenuBuilder{}
	populateTrayMenuWithUpdates(
		builder,
		TrayUnreadState{
			Labels: &TrayUnreadLabels{
				ShowApp:  "显示 Botvis",
				NoUnread: "暂无未读消息",
				QuitApp:  "退出 Botvis",
			},
		},
		section,
		nil,
		nil,
		nil,
	)

	// Expected layout:
	// 0: 显示 Botvis
	// 1: separator
	// 2: 暂无未读消息 (disabled)
	// 3: separator
	// 4: 版本 0.4.0 (enabled, clicks About)
	// 5: 下载更新 (v0.4.1)… (enabled, clicks update)
	// 6: separator
	// 7: 退出 Botvis
	if len(builder.entries) != 8 {
		t.Fatalf("expected 8 entries, got %d: %+v", len(builder.entries), builder.entries)
	}
	if builder.entries[4].label != "版本 0.4.0" || !builder.entries[4].enabled {
		t.Fatalf("unexpected version entry: %+v", builder.entries[4])
	}
	if builder.entries[5].label != "下载更新 (v0.4.1)…" || !builder.entries[5].enabled {
		t.Fatalf("unexpected update entry: %+v", builder.entries[5])
	}

	builder.entries[4].onClick()
	builder.entries[5].onClick()
	if !openedAbout {
		t.Fatal("expected clicking version entry to open about")
	}
	if triggeredAction != menuUpdateActionDownload {
		t.Fatalf("expected triggeredAction %q, got %q", menuUpdateActionDownload, triggeredAction)
	}
}

func TestAssetHandlerSetApplicationMenuStateIPC(t *testing.T) {
	var received ApplicationMenuState
	var called bool
	handler, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: t.TempDir(),
		AppVersion:      "0.2.5",
		BridgeNonce:     "menu-nonce",
		NativeUI: NativeShellHooks{
			SetApplicationMenuState: func(state ApplicationMenuState) {
				called = true
				received = state
			},
		},
	})
	if err != nil {
		t.Fatalf("NewAssetHandler failed: %v", err)
	}
	defer handler.Close()

	if got := handler.AppVersion(); got != "0.2.5" {
		t.Fatalf("AppVersion() = %q, want %q", got, "0.2.5")
	}

	payload := ApplicationMenuState{
		Version:      "0.2.5",
		UpdateAction: menuUpdateActionCheck,
		Labels: &ApplicationMenuLabels{
			File:         "文件",
			Version:      "版本 0.2.5",
			UpdateAction: "检查更新…",
		},
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, IPCPrefix+"setApplicationMenuState", bytes.NewReader(raw))
	req.Header.Set(BridgeNonceHeader, "menu-nonce")
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", res.Code)
	}
	if !called {
		t.Fatal("expected SetApplicationMenuState hook to be called")
	}
	if received.Version != "0.2.5" || received.Labels == nil || received.Labels.File != "文件" || received.Labels.UpdateAction != "检查更新…" {
		t.Fatalf("unexpected received menu state: %+v", received)
	}
}

func TestAssetHandlerOpenNewWindowIPC(t *testing.T) {
	var receivedWindow, receivedRoute string
	var called bool
	handler, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: t.TempDir(),
		AppVersion:      "0.2.5",
		BridgeNonce:     "window-nonce",
		NativeUI: NativeShellHooks{
			OpenNewWindow: func(windowName, route string) {
				receivedRoute = route
				called = true
				receivedWindow = windowName
			},
		},
	})
	if err != nil {
		t.Fatalf("NewAssetHandler failed: %v", err)
	}
	defer handler.Close()

	req := httptest.NewRequest(http.MethodPost, IPCPrefix+"openNewWindow", bytes.NewReader([]byte(`{}`)))
	req.Header.Set(BridgeNonceHeader, "window-nonce")
	req.Header.Set("X-Wails-Window-Name", "shared-2")
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", res.Code)
	}
	if !called {
		t.Fatal("expected OpenNewWindow hook to be called")
	}
	if receivedWindow != "shared-2" || receivedRoute != "" {
		t.Fatalf("unexpected generic window: %q %q", receivedWindow, receivedRoute)
	}
	for _, route := range []string{"/env/thread%3A1", "/botvis?botId=a&conversationId=b", "//outside", "https://outside", "/a#b"} {
		called = false
		raw, _ := json.Marshal(map[string]string{"route": route})
		req := httptest.NewRequest(http.MethodPost, IPCPrefix+"openNewWindow", bytes.NewReader(raw))
		req.Header.Set(BridgeNonceHeader, "window-nonce")
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if route == "/env/thread%3A1" || route == "/botvis?botId=a&conversationId=b" {
			if !called || receivedRoute != route || res.Code != http.StatusOK {
				t.Errorf("wrong window target for %q: %q (%d)", route, receivedRoute, res.Code)
			}
		} else if called || res.Code != http.StatusBadRequest {
			t.Errorf("accepted invalid route %q", route)
		}
	}
}
