package shell

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/yaakua/botvis/apps/desktop-wails/assets"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const (
	maxVisibleTrayUnreadItems = 5
	maxTrayItemLabelRunes     = 56
	maxTrayItemTooltipRunes   = 240
	maxTrayIconBytes          = 256 * 1024
	// 144 DPI in pixels per meter (5669 px/m) so macOS NSImage renders a 32x32 PNG as crisp 16x16pt @2x.
	trayIconRetinaPixelsPerMeter = 5669
)

var pngSignature = []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}

type trayIconStatus string

const (
	trayStatusIdle      trayIconStatus = "idle"
	trayStatusRunning   trayIconStatus = "running"
	trayStatusFailed    trayIconStatus = "failed"
	trayStatusCompleted trayIconStatus = "completed"
)

var (
	// High-contrast, wallpaper-resilient semantic palettes for OS menu bars & taskbars.
	// Using warm amber for running (avoids blending into macOS's common blue wallpapers),
	// crisp red for failed, and bright emerald-green for completed. Combined with crisp
	// white interior eyes and a subtle dark outer rim, all three states stay sharp on
	// light, dark, and colorful translucent menu bars.
	trayColorRunningLight   = color.NRGBA{R: 245, G: 158, B: 11, A: 255} // #F59E0B amber
	trayColorRunningDark    = color.NRGBA{R: 251, G: 191, B: 36, A: 255} // #FBBF24 bright amber
	trayColorFailedLight    = color.NRGBA{R: 239, G: 68, B: 68, A: 255}  // #EF4444 red
	trayColorFailedDark     = color.NRGBA{R: 255, G: 92, B: 92, A: 255}  // #FF5C5C bright coral red
	trayColorCompletedLight = color.NRGBA{R: 34, G: 197, B: 94, A: 255}  // #22C55E emerald
	trayColorCompletedDark  = color.NRGBA{R: 52, G: 211, B: 153, A: 255} // #34D399 bright mint-emerald

	tintedTrayIconsOnce  sync.Once
	tintedTrayIconsLight map[trayIconStatus][]byte
	tintedTrayIconsDark  map[trayIconStatus][]byte
)

func renderTintedTrayIcon(basePNG []byte, tint color.NRGBA) []byte {
	src, err := png.Decode(bytes.NewReader(basePNG))
	if err != nil {
		return basePNG
	}
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	alphas := make([]uint8, w*h)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			_, _, _, a := src.At(b.Min.X+x, b.Min.Y+y).RGBA()
			alphas[y*w+x] = uint8(a >> 8)
		}
	}

	// Flood-fill from the outer border to identify exterior transparent pixels.
	// Any non-exterior transparent/semi-transparent pixels are interior eye cutouts,
	// which we back with crisp white so the Botvis eyes stay legible over any wallpaper.
	exterior := make([]bool, w*h)
	queue := make([]int, 0, w*2+h*2)
	enqueue := func(x, y int) {
		if x < 0 || x >= w || y < 0 || y >= h {
			return
		}
		idx := y*w + x
		if exterior[idx] || alphas[idx] >= 128 {
			return
		}
		exterior[idx] = true
		queue = append(queue, idx)
	}
	for x := 0; x < w; x++ {
		enqueue(x, 0)
		enqueue(x, h-1)
	}
	for y := 0; y < h; y++ {
		enqueue(0, y)
		enqueue(w-1, y)
	}
	for head := 0; head < len(queue); head++ {
		idx := queue[head]
		x, y := idx%w, idx/w
		enqueue(x-1, y)
		enqueue(x+1, y)
		enqueue(x, y-1)
		enqueue(x, y+1)
	}

	dst := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			idx := y*w + x
			alpha := alphas[idx]
			if !exterior[idx] {
				// Interior capsule or eye cutout: composite tinted capsule over pure white eyes.
				a := float64(alpha) / 255.0
				r := uint8(float64(tint.R)*a + 255.0*(1.0-a) + 0.5)
				g := uint8(float64(tint.G)*a + 255.0*(1.0-a) + 0.5)
				bl := uint8(float64(tint.B)*a + 255.0*(1.0-a) + 0.5)
				dst.SetNRGBA(x, y, color.NRGBA{R: r, G: g, B: bl, A: 255})
				continue
			}
			if alpha > 0 {
				dst.SetNRGBA(x, y, color.NRGBA{R: tint.R, G: tint.G, B: tint.B, A: alpha})
				continue
			}
			// Add a subtle dark 1px outer rim around the silhouette for crisp contrast on
			// light, bright, or same-hue translucent menu bars.
			var maxNeighbor uint8
			for dy := -1; dy <= 1; dy++ {
				ny := y + dy
				if ny < 0 || ny >= h {
					continue
				}
				for dx := -1; dx <= 1; dx++ {
					if dx == 0 && dy == 0 {
						continue
					}
					nx := x + dx
					if nx < 0 || nx >= w {
						continue
					}
					if na := alphas[ny*w+nx]; na > maxNeighbor {
						maxNeighbor = na
					}
				}
			}
			if maxNeighbor >= 96 {
				rimAlpha := uint8(float64(maxNeighbor) * 0.32)
				dst.SetNRGBA(x, y, color.NRGBA{R: 0, G: 0, B: 0, A: rimAlpha})
			}
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, dst); err != nil {
		return basePNG
	}
	return buf.Bytes()
}

func tintedTrayIconForStatus(status trayIconStatus, darkMode bool) []byte {
	tintedTrayIconsOnce.Do(func() {
		tintedTrayIconsLight = map[trayIconStatus][]byte{
			trayStatusRunning:   renderTintedTrayIcon(assets.TrayIcon, trayColorRunningLight),
			trayStatusFailed:    renderTintedTrayIcon(assets.TrayIcon, trayColorFailedLight),
			trayStatusCompleted: renderTintedTrayIcon(assets.TrayIcon, trayColorCompletedLight),
		}
		tintedTrayIconsDark = map[trayIconStatus][]byte{
			trayStatusRunning:   renderTintedTrayIcon(assets.TrayIcon, trayColorRunningDark),
			trayStatusFailed:    renderTintedTrayIcon(assets.TrayIcon, trayColorFailedDark),
			trayStatusCompleted: renderTintedTrayIcon(assets.TrayIcon, trayColorCompletedDark),
		}
	})
	palette := tintedTrayIconsLight
	if darkMode {
		palette = tintedTrayIconsDark
	}
	if icon, ok := palette[status]; ok && len(icon) > 0 {
		return icon
	}
	if darkMode {
		return assets.TrayIconDark
	}
	return assets.TrayIcon
}

// setMacOSTrayIconTemplate toggles NSImage.template on the macOS NSStatusBarButton
// without calling Wails' SetTemplateIcon (which permanently latches isTemplateIcon=true
// and strips colors from subsequent active-status icons). Overridable in tests.
var setMacOSTrayIconTemplate = applyMacOSTrayIconTemplate

// applyTrayIconForStatus updates the system tray icon for the current status.
// On macOS, idle uses the white monochrome bitmap as default and marks the
// NSStatusBarButton image as a template image so macOS automatically adapts
// between white (dark mode / dark or colored wallpaper menu bars) and black
// (light menu bars), while active statuses keep full color because Wails'
// internal isTemplateIcon flag remains false.
func applyTrayIconForStatus(tray systemTrayIconSetter, status trayIconStatus, goos string, isDarkMode bool) {
	if tray == nil {
		return
	}
	if status == trayStatusIdle {
		if goos == "darwin" {
			tray.SetIcon(assets.TrayIconDark)
			setMacOSTrayIconTemplate(true)
			return
		}
		tray.SetIcon(assets.TrayIcon)
		tray.SetDarkModeIcon(assets.TrayIconDark)
		return
	}
	if goos == "darwin" {
		tray.SetIcon(tintedTrayIconForStatus(status, isDarkMode))
		return
	}
	tray.SetIcon(tintedTrayIconForStatus(status, false))
	tray.SetDarkModeIcon(tintedTrayIconForStatus(status, true))
}

func resolveTrayFailedCount(state TrayUnreadState) int {
	if state.FailedCount < 0 {
		return 0
	}
	return state.FailedCount
}

func resolveTrayStatus(state TrayUnreadState, totalUnread int, totalRunning int, totalFailed int) trayIconStatus {
	switch trayIconStatus(strings.TrimSpace(state.Status)) {
	case trayStatusIdle, trayStatusRunning, trayStatusFailed, trayStatusCompleted:
		return trayIconStatus(strings.TrimSpace(state.Status))
	}
	switch {
	case totalFailed > 0:
		return trayStatusFailed
	case totalRunning > 0:
		return trayStatusRunning
	case totalUnread > 0:
		return trayStatusCompleted
	default:
		return trayStatusIdle
	}
}

type resolvedTrayLabels struct {
	ShowApp       string
	QuitApp       string
	BadgeLabel    string
	RunningHeader string
	MoreRunning   string
	UnreadHeader  string
	NoUnread      string
	MoreUnread    string
	RecentHeader  string
	Tooltip       string
}

func resolveTrayUnreadCount(state TrayUnreadState) int {
	count := state.TotalUnreadCount
	if count < len(state.Items) {
		count = len(state.Items)
	}
	if count < 0 {
		return 0
	}
	return count
}

func resolveTrayRunningCount(state TrayUnreadState) int {
	count := state.RunningCount
	if count < len(state.RunningItems) {
		count = len(state.RunningItems)
	}
	if count < 0 {
		return 0
	}
	return count
}

func resolveTrayLabels(
	state TrayUnreadState,
	totalCount int,
	overflowCount int,
	runningCount int,
	runningOverflowCount int,
) resolvedTrayLabels {
	failedCount := resolveTrayFailedCount(state)
	labels := resolvedTrayLabels{
		ShowApp:       "Show Botvis",
		QuitApp:       "Quit Botvis",
		RunningHeader: fmt.Sprintf("Running (%d)", runningCount),
		MoreRunning:   fmt.Sprintf("More running (%d)", runningOverflowCount),
		UnreadHeader:  fmt.Sprintf("Unread (%d)", totalCount),
		NoUnread:      "No unread messages",
		MoreUnread:    fmt.Sprintf("More unread (%d)", overflowCount),
		RecentHeader:  fmt.Sprintf("Recent Replies (%d)", len(state.RecentItems)),
		Tooltip:       "Botvis",
	}
	var tooltipParts []string
	if failedCount > 0 {
		tooltipParts = append(tooltipParts, fmt.Sprintf("%d failed", failedCount))
	}
	if runningCount > 0 {
		tooltipParts = append(tooltipParts, fmt.Sprintf("%d running", runningCount))
	}
	if totalCount > 0 {
		tooltipParts = append(tooltipParts, fmt.Sprintf("%d unread", totalCount))
	}
	if len(tooltipParts) > 0 {
		labels.Tooltip = "Botvis: " + strings.Join(tooltipParts, " · ")
	}
	if state.Labels == nil {
		return labels
	}
	if v := strings.TrimSpace(state.Labels.ShowApp); v != "" {
		labels.ShowApp = v
	}
	if v := strings.TrimSpace(state.Labels.QuitApp); v != "" {
		labels.QuitApp = v
	}
	if strings.TrimSpace(state.Labels.BadgeLabel) != "" {
		labels.BadgeLabel = state.Labels.BadgeLabel
	}
	if v := strings.TrimSpace(state.Labels.RunningHeader); v != "" {
		labels.RunningHeader = v
	}
	if v := strings.TrimSpace(state.Labels.MoreRunning); v != "" {
		labels.MoreRunning = v
	}
	if v := strings.TrimSpace(state.Labels.UnreadHeader); v != "" {
		labels.UnreadHeader = v
	}
	if v := strings.TrimSpace(state.Labels.NoUnread); v != "" {
		labels.NoUnread = v
	}
	if v := strings.TrimSpace(state.Labels.MoreUnread); v != "" {
		labels.MoreUnread = v
	}
	if v := strings.TrimSpace(state.Labels.RecentHeader); v != "" {
		labels.RecentHeader = v
	}
	if v := strings.TrimSpace(state.Labels.Tooltip); v != "" {
		labels.Tooltip = v
	}
	return labels
}

func resolveTrayBadgeLabel(labels resolvedTrayLabels, totalUnread int, totalRunning int, totalFailed int) string {
	if strings.TrimSpace(labels.BadgeLabel) != "" {
		return labels.BadgeLabel
	}
	if totalFailed > 0 {
		return formatTrayUnreadBadgeLabel(totalFailed)
	}
	if totalRunning > 0 {
		return formatTrayUnreadBadgeLabel(totalRunning)
	}
	return formatTrayUnreadBadgeLabel(totalUnread)
}

func formatTrayUnreadBadgeLabel(count int) string {
	if count <= 0 {
		return ""
	}
	if count > 99 {
		return " 99+"
	}
	return fmt.Sprintf(" %d", count)
}

func sanitizeSingleLine(raw string) string {
	if raw == "" {
		return ""
	}
	return strings.Join(strings.Fields(raw), " ")
}

func truncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	if maxRunes <= 3 {
		return string(runes[:maxRunes])
	}
	return strings.TrimSpace(string(runes[:maxRunes-3])) + "..."
}

func formatTrayUnreadItemText(item TrayUnreadItem) string {
	title := sanitizeSingleLine(item.Title)
	preview := sanitizeSingleLine(item.Preview)
	switch {
	case title != "" && preview != "":
		return title + ": " + preview
	case title != "":
		return title
	case preview != "":
		return preview
	default:
		return "Unread message"
	}
}

func formatTrayUnreadItemLabel(item TrayUnreadItem) string {
	return truncateRunes(formatTrayUnreadItemText(item), maxTrayItemLabelRunes)
}

func formatTrayUnreadItemTooltip(item TrayUnreadItem) string {
	return truncateRunes(formatTrayUnreadItemText(item), maxTrayItemTooltipRunes)
}

// withRetinaPNGScale ensures a PNG carries a 144 DPI pHYs chunk when its dimensions are >= 24px
// so macOS NSMenuItem renders 32x32 bitmaps at crisp 16x16pt @2x Retina.
func withRetinaPNGScale(raw []byte) []byte {
	// Minimum valid PNG: 8-byte signature + 25-byte IHDR chunk (4 len + 4 type + 13 data + 4 crc).
	if len(raw) < 33 || !bytes.Equal(raw[:8], pngSignature) || string(raw[12:16]) != "IHDR" {
		return raw
	}
	width := binary.BigEndian.Uint32(raw[16:20])
	height := binary.BigEndian.Uint32(raw[20:24])
	if width < 24 || height < 24 {
		return raw
	}
	// If the PNG already has a pHYs chunk, keep it as-is.
	if bytes.Contains(raw, []byte("pHYs")) {
		return raw
	}

	var physChunk bytes.Buffer
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], 9)
	physChunk.Write(lenBuf[:])

	var payload [13]byte // 4-byte type + 9-byte data
	copy(payload[0:4], "pHYs")
	binary.BigEndian.PutUint32(payload[4:8], trayIconRetinaPixelsPerMeter)
	binary.BigEndian.PutUint32(payload[8:12], trayIconRetinaPixelsPerMeter)
	payload[12] = 1 // unit: meter
	physChunk.Write(payload[:])

	var crcBuf [4]byte
	binary.BigEndian.PutUint32(crcBuf[:], crc32.ChecksumIEEE(payload[:]))
	physChunk.Write(crcBuf[:])

	out := make([]byte, 0, len(raw)+physChunk.Len())
	out = append(out, raw[:33]...)
	out = append(out, physChunk.Bytes()...)
	out = append(out, raw[33:]...)
	return out
}

func decodeTrayIconBitmap(dataURL string) []byte {
	trimmed := strings.TrimSpace(dataURL)
	if trimmed == "" {
		return nil
	}
	const pngPrefix = "data:image/png;base64,"
	if !strings.HasPrefix(trimmed, pngPrefix) {
		return nil
	}
	encoded := strings.TrimPrefix(trimmed, pngPrefix)
	if len(encoded) == 0 || len(encoded) > maxTrayIconBytes*2 {
		return nil
	}
	decoded, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(decoded) < 33 || len(decoded) > maxTrayIconBytes {
		return nil
	}
	if !bytes.Equal(decoded[:8], pngSignature) {
		return nil
	}
	return withRetinaPNGScale(decoded)
}

type trayMenuBuilder interface {
	AddItem(label string, tooltip string, bitmap []byte, enabled bool, onClick func())
	AddSectionHeader(label string)
	AddSeparator()
	AddSubmenu(label string) trayMenuBuilder
}

type wailsTrayMenuBuilder struct {
	menu *application.Menu
}

func (b *wailsTrayMenuBuilder) AddItem(
	label string,
	tooltip string,
	bitmap []byte,
	enabled bool,
	onClick func(),
) {
	item := b.menu.Add(label)
	if tooltip != "" {
		item.SetTooltip(tooltip)
	}
	if len(bitmap) > 0 {
		item.SetBitmap(bitmap)
	}
	if !enabled {
		item.SetEnabled(false)
	}
	if onClick != nil {
		item.OnClick(func(_ *application.Context) {
			onClick()
		})
	}
}

func (b *wailsTrayMenuBuilder) AddSectionHeader(label string) {
	b.menu.AddSectionHeader(label)
}

func (b *wailsTrayMenuBuilder) AddSeparator() {
	b.menu.AddSeparator()
}

func (b *wailsTrayMenuBuilder) AddSubmenu(label string) trayMenuBuilder {
	return &wailsTrayMenuBuilder{menu: b.menu.AddSubmenu(label)}
}

func appendTrayItemsSection(
	builder trayMenuBuilder,
	header string,
	moreLabel string,
	items []TrayUnreadItem,
	onOpenItem func(TrayUnreadItem),
) {
	builder.AddSectionHeader(header)
	visibleCount := len(items)
	if visibleCount > maxVisibleTrayUnreadItems {
		visibleCount = maxVisibleTrayUnreadItems
	}
	for _, item := range items[:visibleCount] {
		captured := item
		builder.AddItem(
			formatTrayUnreadItemLabel(captured),
			formatTrayUnreadItemTooltip(captured),
			decodeTrayIconBitmap(captured.IconDataURL),
			true,
			func() {
				if onOpenItem != nil {
					onOpenItem(captured)
				}
			},
		)
	}
	if len(items) > visibleCount {
		sub := builder.AddSubmenu(moreLabel)
		for _, item := range items[visibleCount:] {
			captured := item
			sub.AddItem(
				formatTrayUnreadItemLabel(captured),
				formatTrayUnreadItemTooltip(captured),
				decodeTrayIconBitmap(captured.IconDataURL),
				true,
				func() {
					if onOpenItem != nil {
						onOpenItem(captured)
					}
				},
			)
		}
	}
}

type trayUpdateMenuSection struct {
	VersionLabel  string
	OnVersion     func()
	UpdateLabel   string
	UpdateEnabled bool
	OnUpdate      func()
}

func populateTrayMenu(
	builder trayMenuBuilder,
	state TrayUnreadState,
	onShow func(),
	onOpenItem func(TrayUnreadItem),
	onQuit func(),
) {
	populateTrayMenuWithUpdates(builder, state, nil, onShow, onOpenItem, onQuit)
}

func populateTrayMenuWithUpdates(
	builder trayMenuBuilder,
	state TrayUnreadState,
	updates *trayUpdateMenuSection,
	onShow func(),
	onOpenItem func(TrayUnreadItem),
	onQuit func(),
) {
	totalCount := resolveTrayUnreadCount(state)
	overflowCount := 0
	if len(state.Items) > maxVisibleTrayUnreadItems {
		overflowCount = len(state.Items) - maxVisibleTrayUnreadItems
	}
	runningCount := resolveTrayRunningCount(state)
	runningOverflowCount := 0
	if len(state.RunningItems) > maxVisibleTrayUnreadItems {
		runningOverflowCount = len(state.RunningItems) - maxVisibleTrayUnreadItems
	}
	labels := resolveTrayLabels(state, totalCount, overflowCount, runningCount, runningOverflowCount)

	builder.AddItem(labels.ShowApp, "", nil, true, onShow)
	builder.AddSeparator()

	hasRunning := len(state.RunningItems) > 0
	hasUnread := len(state.Items) > 0

	if hasRunning {
		appendTrayItemsSection(builder, labels.RunningHeader, labels.MoreRunning, state.RunningItems, onOpenItem)
	}
	if hasUnread {
		if hasRunning {
			builder.AddSeparator()
		}
		appendTrayItemsSection(builder, labels.UnreadHeader, labels.MoreUnread, state.Items, onOpenItem)
	}
	if !hasRunning && !hasUnread {
		builder.AddItem(labels.NoUnread, "", nil, false, nil)
	}

	if len(state.RecentItems) > 0 {
		builder.AddSeparator()
		sub := builder.AddSubmenu(labels.RecentHeader)
		for _, item := range state.RecentItems {
			captured := item
			sub.AddItem(
				formatTrayUnreadItemLabel(captured),
				formatTrayUnreadItemTooltip(captured),
				decodeTrayIconBitmap(captured.IconDataURL),
				true,
				func() {
					if onOpenItem != nil {
						onOpenItem(captured)
					}
				},
			)
		}
	}

	if updates != nil && (strings.TrimSpace(updates.VersionLabel) != "" || strings.TrimSpace(updates.UpdateLabel) != "") {
		builder.AddSeparator()
		if v := strings.TrimSpace(updates.VersionLabel); v != "" {
			builder.AddItem(v, "", nil, updates.OnVersion != nil, updates.OnVersion)
		}
		if u := strings.TrimSpace(updates.UpdateLabel); u != "" {
			builder.AddItem(u, "", nil, updates.UpdateEnabled, updates.OnUpdate)
		}
	}

	builder.AddSeparator()
	builder.AddItem(labels.QuitApp, "", nil, true, onQuit)
}

func buildTrayMenu(
	app *application.App,
	state TrayUnreadState,
	updates *trayUpdateMenuSection,
	onShow func(),
	onOpenItem func(TrayUnreadItem),
	onQuit func(),
) *application.Menu {
	menu := app.Menu.New()
	populateTrayMenuWithUpdates(&wailsTrayMenuBuilder{menu: menu}, state, updates, onShow, onOpenItem, onQuit)
	return menu
}

func applyTrayUnreadState(
	app *application.App,
	tray *application.SystemTray,
	state TrayUnreadState,
	updates *trayUpdateMenuSection,
	onShow func(),
	onOpenItem func(TrayUnreadItem),
	onQuit func(),
) trayIconStatus {
	if app == nil || tray == nil {
		return trayStatusIdle
	}
	totalCount := resolveTrayUnreadCount(state)
	overflowCount := 0
	if len(state.Items) > maxVisibleTrayUnreadItems {
		overflowCount = len(state.Items) - maxVisibleTrayUnreadItems
	}
	runningCount := resolveTrayRunningCount(state)
	runningOverflowCount := 0
	if len(state.RunningItems) > maxVisibleTrayUnreadItems {
		runningOverflowCount = len(state.RunningItems) - maxVisibleTrayUnreadItems
	}
	failedCount := resolveTrayFailedCount(state)
	status := resolveTrayStatus(state, totalCount, runningCount, failedCount)
	labels := resolveTrayLabels(state, totalCount, overflowCount, runningCount, runningOverflowCount)
	tray.SetLabel(resolveTrayBadgeLabel(labels, totalCount, runningCount, failedCount))
	tray.SetTooltip(labels.Tooltip)
	tray.SetMenu(buildTrayMenu(app, state, updates, onShow, onOpenItem, onQuit))
	return status
}
