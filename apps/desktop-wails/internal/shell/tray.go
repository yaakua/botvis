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
	// Tuned light/dark semantic palettes for OS menu bars & taskbars:
	// - Light mode uses deeper, gently desaturated hues so icons stay crisp on light translucent bars without neon glare.
	// - Dark mode uses softer, higher-luminance hues so icons stay legible on dark bars without harsh chromatic vibration.
	trayColorRunningLight   = color.NRGBA{R: 37, G: 107, B: 212, A: 255} // #256BD4
	trayColorRunningDark    = color.NRGBA{R: 96, G: 165, B: 250, A: 255} // #60A5FA
	trayColorFailedLight    = color.NRGBA{R: 214, G: 64, B: 69, A: 255}  // #D64045
	trayColorFailedDark     = color.NRGBA{R: 242, G: 114, B: 114, A: 255} // #F27272
	trayColorCompletedLight = color.NRGBA{R: 31, G: 152, B: 101, A: 255} // #1F9865
	trayColorCompletedDark  = color.NRGBA{R: 76, G: 195, B: 138, A: 255} // #4CC38A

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
	dst := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			_, _, _, a := src.At(x, y).RGBA()
			alpha := uint8(a >> 8)
			if alpha == 0 {
				continue
			}
			dst.SetNRGBA(x-b.Min.X, y-b.Min.Y, color.NRGBA{
				R: tint.R,
				G: tint.G,
				B: tint.B,
				A: alpha,
			})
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

// applyTrayIconForStatus updates the system tray icon for the current status.
// On macOS, we deliberately use SetIcon (non-template) instead of SetTemplateIcon
// because Wails v3's macosSystemTray.setIcon does not clear isTemplateIcon once
// SetTemplateIcon has been called, which would strip colors from status icons.
// Both idle and active states pick light/dark tuned bitmaps based on isDarkMode
// and refresh on ThemeChanged.
func applyTrayIconForStatus(tray systemTrayIconSetter, status trayIconStatus, goos string, isDarkMode bool) {
	if tray == nil {
		return
	}
	if status == trayStatusIdle {
		if goos == "darwin" {
			if isDarkMode {
				tray.SetIcon(assets.TrayIconDark)
			} else {
				tray.SetIcon(assets.TrayIcon)
			}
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

func populateTrayMenu(
	builder trayMenuBuilder,
	state TrayUnreadState,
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

	builder.AddSeparator()
	builder.AddItem(labels.QuitApp, "", nil, true, onQuit)
}

func buildTrayMenu(
	app *application.App,
	state TrayUnreadState,
	onShow func(),
	onOpenItem func(TrayUnreadItem),
	onQuit func(),
) *application.Menu {
	menu := app.Menu.New()
	populateTrayMenu(&wailsTrayMenuBuilder{menu: menu}, state, onShow, onOpenItem, onQuit)
	return menu
}

func applyTrayUnreadState(
	app *application.App,
	tray *application.SystemTray,
	state TrayUnreadState,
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
	tray.SetMenu(buildTrayMenu(app, state, onShow, onOpenItem, onQuit))
	return status
}
