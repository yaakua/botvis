package shell

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"testing"
)

type recordedTrayEntry struct {
	kind     string // "item" | "header" | "separator" | "submenu"
	label    string
	tooltip  string
	bitmap   []byte
	enabled  bool
	onClick  func()
	children *fakeTrayMenuBuilder
}

type fakeTrayMenuBuilder struct {
	entries []recordedTrayEntry
}

func (f *fakeTrayMenuBuilder) AddItem(
	label string,
	tooltip string,
	bitmap []byte,
	enabled bool,
	onClick func(),
) {
	f.entries = append(f.entries, recordedTrayEntry{
		kind:    "item",
		label:   label,
		tooltip: tooltip,
		bitmap:  bitmap,
		enabled: enabled,
		onClick: onClick,
	})
}

func (f *fakeTrayMenuBuilder) AddSectionHeader(label string) {
	f.entries = append(f.entries, recordedTrayEntry{
		kind:  "header",
		label: label,
	})
}

func (f *fakeTrayMenuBuilder) AddSeparator() {
	f.entries = append(f.entries, recordedTrayEntry{
		kind: "separator",
	})
}

func (f *fakeTrayMenuBuilder) AddSubmenu(label string) trayMenuBuilder {
	sub := &fakeTrayMenuBuilder{}
	f.entries = append(f.entries, recordedTrayEntry{
		kind:     "submenu",
		label:    label,
		children: sub,
	})
	return sub
}

func TestFormatTrayUnreadBadgeLabel(t *testing.T) {
	cases := []struct {
		count int
		want  string
	}{
		{-1, ""},
		{0, ""},
		{1, " 1"},
		{5, " 5"},
		{99, " 99"},
		{100, " 99+"},
	}
	for _, tc := range cases {
		if got := formatTrayUnreadBadgeLabel(tc.count); got != tc.want {
			t.Fatalf("formatTrayUnreadBadgeLabel(%d) = %q, want %q", tc.count, got, tc.want)
		}
	}
}

func TestPopulateTrayMenuEmpty(t *testing.T) {
	builder := &fakeTrayMenuBuilder{}
	populateTrayMenu(builder, TrayUnreadState{}, nil, nil, nil)

	if len(builder.entries) != 5 {
		t.Fatalf("expected 5 entries for empty tray menu, got %d", len(builder.entries))
	}
	if builder.entries[0].label != "Show Botvis" || !builder.entries[0].enabled {
		t.Fatalf("unexpected first item: %+v", builder.entries[0])
	}
	if builder.entries[1].kind != "separator" {
		t.Fatalf("expected separator at index 1, got %+v", builder.entries[1])
	}
	if builder.entries[2].label != "No unread messages" || builder.entries[2].enabled {
		t.Fatalf("expected disabled empty state item at index 2, got %+v", builder.entries[2])
	}
	if builder.entries[3].kind != "separator" {
		t.Fatalf("expected separator at index 3, got %+v", builder.entries[3])
	}
	if builder.entries[4].label != "Quit Botvis" || !builder.entries[4].enabled {
		t.Fatalf("unexpected last item: %+v", builder.entries[4])
	}
}

func TestPopulateTrayMenuFoldsOverflowAfterFiveItems(t *testing.T) {
	items := []TrayUnreadItem{
		{ID: "bot:1", Kind: "bot", BotID: "bot-1", Title: "Planner", Preview: "First\nreply   done"},
		{ID: "thread:2", Kind: "thread", EnvironmentID: "env-1", ThreadID: "t-2", Title: "botvis / Fix CI", Preview: "All tests pass"},
		{ID: "bot:3", Kind: "bot", BotID: "bot-3", Title: "Reviewer", Preview: "Looks good"},
		{ID: "bot:4", Kind: "bot", BotID: "bot-4", Title: "Ops", Preview: "Deploy complete"},
		{ID: "bot:5", Kind: "bot", BotID: "bot-5", Title: "Docs", Preview: "Updated README"},
		{ID: "bot:6", Kind: "bot", BotID: "bot-6", Title: "Design", Preview: "Icons ready"},
		{ID: "thread:7", Kind: "thread", EnvironmentID: "env-1", ThreadID: "t-7", Title: "api / Auth", Preview: "Token refresh fixed"},
	}

	var clicked []string
	builder := &fakeTrayMenuBuilder{}
	populateTrayMenu(
		builder,
		TrayUnreadState{
			TotalUnreadCount: len(items),
			Items:            items,
			Labels: &TrayUnreadLabels{
				ShowApp:      "显示 Botvis",
				QuitApp:      "退出 Botvis",
				UnreadHeader: "未读消息 (7)",
				MoreUnread:   "其余 2 条未读",
			},
		},
		nil,
		func(item TrayUnreadItem) {
			clicked = append(clicked, item.ID)
		},
		nil,
	)

	// Expected layout:
	// 0: Show Botvis
	// 1: separator
	// 2: header "未读消息 (7)"
	// 3..7: first 5 items
	// 8: submenu "其余 2 条未读" with 2 children
	// 9: separator
	// 10: Quit Botvis
	if len(builder.entries) != 11 {
		t.Fatalf("expected 11 top-level entries, got %d", len(builder.entries))
	}
	if builder.entries[2].kind != "header" || builder.entries[2].label != "未读消息 (7)" {
		t.Fatalf("unexpected unread header: %+v", builder.entries[2])
	}
	if builder.entries[3].label != "Planner: First reply done" {
		t.Fatalf("expected sanitized single-line label, got %q", builder.entries[3].label)
	}
	sub := builder.entries[8]
	if sub.kind != "submenu" || sub.label != "其余 2 条未读" || sub.children == nil {
		t.Fatalf("expected overflow submenu at index 8, got %+v", sub)
	}
	if len(sub.children.entries) != 2 {
		t.Fatalf("expected 2 folded overflow items, got %d", len(sub.children.entries))
	}

	// Clicking a top-level item and a folded submenu item both invoke onOpenItem with the right item.
	builder.entries[4].onClick()
	sub.children.entries[1].onClick()
	if len(clicked) != 2 || clicked[0] != "thread:2" || clicked[1] != "thread:7" {
		t.Fatalf("unexpected clicked items: %v", clicked)
	}
}

func TestAssetHandlerSetTrayUnreadStateIPC(t *testing.T) {
	var received TrayUnreadState
	var called bool
	handler, err := NewAssetHandler(AssetHandlerOptions{
		BaseDir:         t.TempDir(),
		DesktopStateDir: t.TempDir(),
		BridgeNonce:     "test-nonce",
		NativeUI: NativeShellHooks{
			SetTrayUnreadState: func(state TrayUnreadState) {
				called = true
				received = state
			},
		},
	})
	if err != nil {
		t.Fatalf("NewAssetHandler failed: %v", err)
	}
	defer handler.Close()

	payload := TrayUnreadState{
		TotalUnreadCount: 2,
		Items: []TrayUnreadItem{
			{ID: "bot:1", Kind: "bot", BotID: "bot-1", Title: "Alpha", Preview: "Done"},
			{ID: "thread:2", Kind: "thread", EnvironmentID: "env-1", ThreadID: "t-2", Title: "Repo / Fix", Preview: "Merged"},
		},
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, IPCPrefix+"setTrayUnreadState", bytes.NewReader(raw))
	req.Header.Set(BridgeNonceHeader, "test-nonce")
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", res.Code)
	}
	if !called {
		t.Fatal("expected SetTrayUnreadState hook to be called")
	}
	if received.TotalUnreadCount != 2 || len(received.Items) != 2 || received.Items[1].ThreadID != "t-2" {
		t.Fatalf("unexpected received tray state: %+v", received)
	}
}

func makeTestPNGDataURL(t *testing.T, size int) string {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, size, size))
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 59, G: 130, B: 246, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode failed: %v", err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
}

func TestDecodeTrayIconBitmapAddsRetinaPHYsAndAttachesToMenuItems(t *testing.T) {
	dataURL := makeTestPNGDataURL(t, 32)
	bitmap := decodeTrayIconBitmap(dataURL)
	if len(bitmap) == 0 {
		t.Fatal("expected decoded PNG bitmap")
	}
	if !bytes.Contains(bitmap, []byte("pHYs")) {
		t.Fatal("expected 32x32 PNG to include pHYs retina scale chunk")
	}
	if _, err := png.Decode(bytes.NewReader(bitmap)); err != nil {
		t.Fatalf("modified PNG failed to decode: %v", err)
	}
	if invalid := decodeTrayIconBitmap("data:image/jpeg;base64,AAAA"); invalid != nil {
		t.Fatalf("expected non-PNG data URL to be rejected, got %d bytes", len(invalid))
	}

	builder := &fakeTrayMenuBuilder{}
	populateTrayMenu(
		builder,
		TrayUnreadState{
			TotalUnreadCount: 6,
			Items: []TrayUnreadItem{
				{ID: "bot:1", Kind: "bot", BotID: "b1", Title: "Bot 1", Preview: "Hi", IconDataURL: dataURL},
				{ID: "bot:2", Kind: "bot", BotID: "b2", Title: "Bot 2", Preview: "Hi"},
				{ID: "bot:3", Kind: "bot", BotID: "b3", Title: "Bot 3", Preview: "Hi"},
				{ID: "bot:4", Kind: "bot", BotID: "b4", Title: "Bot 4", Preview: "Hi"},
				{ID: "bot:5", Kind: "bot", BotID: "b5", Title: "Bot 5", Preview: "Hi"},
				{ID: "thread:6", Kind: "thread", EnvironmentID: "e1", ThreadID: "t6", Title: "Proj / T6", Preview: "Done", IconDataURL: dataURL},
			},
		},
		nil,
		nil,
		nil,
	)

	if len(builder.entries[3].bitmap) == 0 {
		t.Fatal("expected first unread item to receive icon bitmap")
	}
	if len(builder.entries[4].bitmap) != 0 {
		t.Fatal("expected item without iconDataUrl to have nil bitmap")
	}
	sub := builder.entries[8]
	if sub.children == nil || len(sub.children.entries) != 1 || len(sub.children.entries[0].bitmap) == 0 {
		t.Fatal("expected overflow submenu item to receive icon bitmap")
	}
}

func TestPopulateTrayMenuRunningAndRecentRepliesSubmenu(t *testing.T) {
	var clicked []string
	builder := &fakeTrayMenuBuilder{}
	state := TrayUnreadState{
		RunningCount: 1,
		RunningItems: []TrayUnreadItem{
			{
				ID:             "running:bot:domains:conv-1",
				Kind:           "bot",
				BotID:          "bot-domains",
				ConversationID: "conv-1",
				Title:          "我的域名 / DNS 配置",
				Preview:        "正在检查 Cloudflare 记录",
			},
		},
		RecentItems: []TrayUnreadItem{
			{
				ID:             "recent:bot:domains:conv-1",
				Kind:           "bot",
				BotID:          "bot-domains",
				ConversationID: "conv-1",
				Title:          "我的域名 / DNS 配置",
				Preview:        "已验证生效，并已记录下来。",
			},
			{
				ID:            "recent:thread:e1:t1",
				Kind:          "thread",
				EnvironmentID: "e1",
				ThreadID:      "t1",
				Title:         "botvis / Status bar",
				Preview:       "Updated tray menu",
			},
		},
		Labels: &TrayUnreadLabels{
			ShowApp:       "显示 Botvis",
			QuitApp:       "退出 Botvis",
			BadgeLabel:    " 1",
			RunningHeader: "处理中 (1)",
			RecentHeader:  "最近回复 (2)",
		},
	}

	labels := resolveTrayLabels(state, 0, 0, 1, 0)
	if got := resolveTrayBadgeLabel(labels, 0, 1, 0); got != " 1" {
		t.Fatalf("resolveTrayBadgeLabel = %q, want %q", got, " 1")
	}

	populateTrayMenu(
		builder,
		state,
		nil,
		func(item TrayUnreadItem) {
			clicked = append(clicked, item.ID+":"+item.ConversationID)
		},
		nil,
	)

	// Layout:
	// 0: Show Botvis
	// 1: separator
	// 2: header "处理中 (1)"
	// 3: running item
	// 4: separator
	// 5: submenu "最近回复 (2)"
	// 6: separator
	// 7: Quit Botvis
	if len(builder.entries) != 8 {
		t.Fatalf("expected 8 top-level entries, got %d: %+v", len(builder.entries), builder.entries)
	}
	if builder.entries[2].kind != "header" || builder.entries[2].label != "处理中 (1)" {
		t.Fatalf("unexpected running header: %+v", builder.entries[2])
	}
	recentSub := builder.entries[5]
	if recentSub.kind != "submenu" || recentSub.label != "最近回复 (2)" || recentSub.children == nil {
		t.Fatalf("expected recent replies submenu at index 5, got %+v", recentSub)
	}
	if len(recentSub.children.entries) != 2 {
		t.Fatalf("expected 2 recent reply entries, got %d", len(recentSub.children.entries))
	}

	builder.entries[3].onClick()
	recentSub.children.entries[0].onClick()
	if len(clicked) != 2 || clicked[0] != "running:bot:domains:conv-1:conv-1" || clicked[1] != "recent:bot:domains:conv-1:conv-1" {
		t.Fatalf("unexpected clicked items: %v", clicked)
	}
}

func TestResolveTrayStatusAndCountOnlyBadgeLabel(t *testing.T) {
	emptyLabels := resolvedTrayLabels{}

	if got := resolveTrayStatus(TrayUnreadState{}, 0, 0, 0); got != trayStatusIdle {
		t.Fatalf("idle status = %q, want %q", got, trayStatusIdle)
	}
	if got := resolveTrayBadgeLabel(emptyLabels, 0, 0, 0); got != "" {
		t.Fatalf("idle badge = %q, want empty", got)
	}

	if got := resolveTrayStatus(TrayUnreadState{}, 3, 0, 0); got != trayStatusCompleted {
		t.Fatalf("completed status = %q, want %q", got, trayStatusCompleted)
	}
	if got := resolveTrayBadgeLabel(emptyLabels, 3, 0, 0); got != " 3" {
		t.Fatalf("completed badge = %q, want %q", got, " 3")
	}

	if got := resolveTrayStatus(TrayUnreadState{}, 3, 2, 0); got != trayStatusRunning {
		t.Fatalf("running status = %q, want %q", got, trayStatusRunning)
	}
	if got := resolveTrayBadgeLabel(emptyLabels, 3, 2, 0); got != " 2" {
		t.Fatalf("running badge = %q, want %q", got, " 2")
	}

	if got := resolveTrayStatus(TrayUnreadState{}, 3, 2, 1); got != trayStatusFailed {
		t.Fatalf("failed status = %q, want %q", got, trayStatusFailed)
	}
	if got := resolveTrayBadgeLabel(emptyLabels, 3, 2, 1); got != " 1" {
		t.Fatalf("failed badge = %q, want %q", got, " 1")
	}
}

func TestTintedTrayIconsPreserveAlphaAndApplyStatusColors(t *testing.T) {
	cases := []struct {
		status   trayIconStatus
		darkMode bool
		want     color.NRGBA
	}{
		{trayStatusRunning, false, trayColorRunningLight},
		{trayStatusRunning, true, trayColorRunningDark},
		{trayStatusFailed, false, trayColorFailedLight},
		{trayStatusFailed, true, trayColorFailedDark},
		{trayStatusCompleted, false, trayColorCompletedLight},
		{trayStatusCompleted, true, trayColorCompletedDark},
	}

	for _, tc := range cases {
		raw := tintedTrayIconForStatus(tc.status, tc.darkMode)
		img, err := png.Decode(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("decode tinted icon for %s (dark=%v): %v", tc.status, tc.darkMode, err)
		}
		b := img.Bounds()
		foundTinted := false
		foundWhiteEye := false
		for y := b.Min.Y; y < b.Max.Y; y++ {
			for x := b.Min.X; x < b.Max.X; x++ {
				nrgba := color.NRGBAModel.Convert(img.At(x, y)).(color.NRGBA)
				if nrgba.A == 0 {
					continue
				}
				if nrgba.R == tc.want.R && nrgba.G == tc.want.G && nrgba.B == tc.want.B && nrgba.A == 255 {
					foundTinted = true
				}
				if nrgba.R == 255 && nrgba.G == 255 && nrgba.B == 255 && nrgba.A == 255 {
					foundWhiteEye = true
				}
			}
		}
		if !foundTinted {
			t.Fatalf("expected opaque tinted pixels (%d,%d,%d) for status %s (dark=%v)",
				tc.want.R, tc.want.G, tc.want.B, tc.status, tc.darkMode)
		}
		if !foundWhiteEye {
			t.Fatalf("expected crisp white eye pixels for status %s (dark=%v)", tc.status, tc.darkMode)
		}
	}
}
