package main

import (
	"bytes"
	"image"
	"image/png"
	"math"
	"strconv"
	"strings"

	"github.com/yaakua/botvis/apps/desktop-wails/assets"
)

type installerLocale int

const (
	localeEnglish installerLocale = iota
	localeSimpChinese
)

type installerCopy struct {
	WindowTitle   string
	Headline      string
	Subtitle      string
	VersionPill   string
	StagePrepare  string
	StageStop     string
	StageExtract  string
	StageFinalize string
	StageLaunch   string
}

func buildInstallerCopy(version string, isUpdate bool, loc installerLocale) installerCopy {
	ver := strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(version, "v"), "V"))
	if ver == "" {
		ver = "latest"
	}
	pill := "v" + ver
	if ver == "latest" {
		pill = "Botvis"
	}
	if loc == localeSimpChinese {
		if isUpdate {
			return installerCopy{
				WindowTitle:   "正在更新 Botvis",
				Headline:      "正在更新 Botvis",
				Subtitle:      "请稍候，完成后将自动重启 Botvis",
				VersionPill:   pill,
				StagePrepare:  "正在准备更新环境…",
				StageStop:     "正在关闭旧版本…",
				StageExtract:  "正在解压并安装新版本…",
				StageFinalize: "正在完成配置…",
				StageLaunch:   "更新完成，正在启动 Botvis…",
			}
		}
		return installerCopy{
			WindowTitle:   "正在安装 Botvis",
			Headline:      "正在安装 Botvis",
			Subtitle:      "请稍候，完成后将自动启动 Botvis",
			VersionPill:   pill,
			StagePrepare:  "正在准备安装环境…",
			StageStop:     "正在关闭运行中的 Botvis…",
			StageExtract:  "正在解压并安装文件…",
			StageFinalize: "正在创建快捷方式与配置…",
			StageLaunch:   "安装完成，正在启动 Botvis…",
		}
	}
	if isUpdate {
		return installerCopy{
			WindowTitle:   "Updating Botvis",
			Headline:      "Updating Botvis",
			Subtitle:      "Please wait. Botvis will restart automatically when ready.",
			VersionPill:   pill,
			StagePrepare:  "Preparing update…",
			StageStop:     "Closing previous version…",
			StageExtract:  "Extracting and installing files…",
			StageFinalize: "Finalizing installation…",
			StageLaunch:   "Update complete. Launching Botvis…",
		}
	}
	return installerCopy{
		WindowTitle:   "Installing Botvis",
		Headline:      "Installing Botvis",
		Subtitle:      "Please wait. Botvis will launch automatically when ready.",
		VersionPill:   pill,
		StagePrepare:  "Preparing installer…",
		StageStop:     "Stopping running processes…",
		StageExtract:  "Extracting and installing files…",
		StageFinalize: "Finalizing shortcuts and settings…",
		StageLaunch:   "Installed. Launching Botvis…",
	}
}

func stageLabelFor(stage string, c installerCopy) string {
	switch strings.ToLower(strings.TrimSpace(stage)) {
	case "stopping":
		return c.StageStop
	case "extracting":
		return c.StageExtract
	case "verifying", "finalizing":
		return c.StageFinalize
	case "restarting", "launching", "done":
		return c.StageLaunch
	default:
		return c.StagePrepare
	}
}

// parseStatusPayload parses status file content in either "<stage>" or "<stage>|<percent>" format.
func parseStatusPayload(raw string) (stage string, explicitPct float64, hasPct bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", 0, false
	}
	if idx := strings.IndexByte(trimmed, '|'); idx >= 0 {
		stage = strings.TrimSpace(trimmed[:idx])
		pctStr := strings.TrimSpace(trimmed[idx+1:])
		if v, err := strconv.ParseFloat(pctStr, 64); err == nil && !math.IsNaN(v) && !math.IsInf(v, 0) {
			if v < 0 {
				v = 0
			} else if v > 100 {
				v = 100
			}
			return stage, v, true
		}
		return stage, 0, false
	}
	return trimmed, 0, false
}

// seedInitialProgress computes the starting stage and progress percentages from an optional
// pre-populated status payload (for example, when macOS launches the post-quit card at 95%).
func seedInitialProgress(raw string) (stage string, targetPct, displayedPct float64) {
	stage = "preparing"
	targetPct = 4
	displayedPct = 2

	parsedStage, explicitPct, hasPct := parseStatusPayload(raw)
	if parsedStage == "" || strings.EqualFold(parsedStage, "abort") || strings.EqualFold(parsedStage, "error") {
		return stage, targetPct, displayedPct
	}
	stage = parsedStage
	if hasPct && explicitPct > targetPct {
		targetPct = explicitPct
	}
	targetPct = computeTargetPercent(stage, 0, 0, targetPct)
	if targetPct > 10 {
		displayedPct = targetPct - 3
		if displayedPct < 2 {
			displayedPct = 2
		}
	}
	return stage, targetPct, displayedPct
}

func computeTargetPercent(stage string, nsisPos, nsisRange int, prevTarget float64) float64 {
	s := strings.ToLower(strings.TrimSpace(stage))
	switch s {
	case "done", "launching":
		return 100
	case "restarting":
		if prevTarget < 96 {
			return 96
		}
		return prevTarget
	case "verifying", "finalizing":
		if prevTarget < 92 {
			return 92
		}
		if prevTarget > 98 {
			return prevTarget
		}
		return 97
	case "stopping":
		if prevTarget < 8 {
			return 8
		}
		return prevTarget
	}
	if nsisRange > 0 && nsisPos > 0 {
		frac := float64(nsisPos) / float64(nsisRange)
		if frac < 0 {
			frac = 0
		} else if frac > 1 {
			frac = 1
		}
		mapped := 8.0 + frac*88.0
		if mapped > prevTarget {
			return mapped
		}
	}
	if s == "extracting" && prevTarget < 12 {
		return 12
	}
	if prevTarget < 4 {
		return 4
	}
	return prevTarget
}

func smoothProgress(displayed, target float64) float64 {
	if target <= displayed {
		return displayed
	}
	diff := target - displayed
	step := diff * 0.20
	if step < 0.25 {
		step = math.Min(diff, 0.25)
	}
	next := displayed + step
	if next > target {
		return target
	}
	return next
}

// rgbaColor represents an sRGB color with 0..255 channels.
type rgbaColor struct {
	r, g, b, a uint8
}

// cardMetrics holds scaled pixel coordinates for the Botvis installer card.
type cardMetrics struct {
	w, h         int
	scale        float64
	logoCenterX  int
	logoCenterY  int
	logoRingR    float64
	logoSize     int
	pillX, pillY int
	pillW, pillH int
	titleTop     int
	titleH       int
	subTop       int
	subH         int
	barX, barY   int
	barW, barH   int
	stageY       int
	stageH       int
	footerY      int
	footerH      int
}

func computeCardMetrics(dpi int) cardMetrics {
	if dpi < 96 {
		dpi = 96
	}
	scale := float64(dpi) / 96.0
	sc := func(v float64) int { return int(math.Round(v * scale)) }
	w := sc(456)
	h := sc(284)
	barW := sc(364)
	barX := (w - barW) / 2
	return cardMetrics{
		w:           w,
		h:           h,
		scale:       scale,
		logoCenterX: w / 2,
		logoCenterY: sc(78),
		logoRingR:   34 * scale,
		logoSize:    sc(48),
		pillW:       sc(68),
		pillH:       sc(22),
		pillX:       w - sc(20) - sc(68),
		pillY:       sc(18),
		titleTop:    sc(128),
		titleH:      sc(30),
		subTop:      sc(160),
		subH:        sc(22),
		stageY:      sc(204),
		stageH:      sc(20),
		barX:        barX,
		barY:        sc(230),
		barW:        barW,
		barH:        sc(8),
		footerY:     sc(250),
		footerH:     sc(18),
	}
}

// loadScaledAppIcon decodes assets.AppIcon and resizes it cleanly with box-area averaging.
func loadScaledAppIcon(size int) *image.NRGBA {
	if size <= 0 {
		return nil
	}
	img, err := png.Decode(bytes.NewReader(assets.AppIcon))
	if err != nil {
		return nil
	}
	sb := img.Bounds()
	sw, sh := sb.Dx(), sb.Dy()
	dst := image.NewNRGBA(image.Rect(0, 0, size, size))
	for dy := 0; dy < size; dy++ {
		sy0 := float64(dy) * float64(sh) / float64(size)
		sy1 := float64(dy+1) * float64(sh) / float64(size)
		iy0 := int(math.Floor(sy0))
		iy1 := int(math.Ceil(sy1))
		if iy1 > sh {
			iy1 = sh
		}
		for dx := 0; dx < size; dx++ {
			sx0 := float64(dx) * float64(sw) / float64(size)
			sx1 := float64(dx+1) * float64(sw) / float64(size)
			ix0 := int(math.Floor(sx0))
			ix1 := int(math.Ceil(sx1))
			if ix1 > sw {
				ix1 = sw
			}
			var rSum, gSum, bSum, aSum, wSum float64
			for iy := iy0; iy < iy1; iy++ {
				wy := math.Min(sy1, float64(iy+1)) - math.Max(sy0, float64(iy))
				if wy <= 0 {
					continue
				}
				for ix := ix0; ix < ix1; ix++ {
					wx := math.Min(sx1, float64(ix+1)) - math.Max(sx0, float64(ix))
					if wx <= 0 {
						continue
					}
					weight := wx * wy
					r16, g16, b16, a16 := img.At(sb.Min.X+ix, sb.Min.Y+iy).RGBA()
					a := float64(a16) / 65535.0
					// RGBA() returns premultiplied values; weight by area cleanly.
					rSum += (float64(r16) / 65535.0) * weight
					gSum += (float64(g16) / 65535.0) * weight
					bSum += (float64(b16) / 65535.0) * weight
					aSum += a * weight
					wSum += weight
				}
			}
			if wSum > 0 && aSum > 0 {
				alpha := aSum / wSum
				r := clampU8((rSum / aSum) * 255.0)
				g := clampU8((gSum / aSum) * 255.0)
				b := clampU8((bSum / aSum) * 255.0)
				a := clampU8(alpha * 255.0)
				off := dst.PixOffset(dx, dy)
				dst.Pix[off+0] = r
				dst.Pix[off+1] = g
				dst.Pix[off+2] = b
				dst.Pix[off+3] = a
			}
		}
	}
	return dst
}

// renderCardBGRA paints the full Botvis Pure Graphite + Signal Vermilion dark installer card
// into a top-down 32-bit BGRA pixel slice (stride = m.w * 4).
func renderCardBGRA(pix []byte, m cardMetrics, icon *image.NRGBA, percent float64, shimmerPhase float64) {
	w, h := m.w, m.h
	if len(pix) < w*h*4 {
		return
	}

	// 1. Background vertical gradient (#18181A -> #121214) + subtle warm Signal Vermilion ambient glow
	//    behind the centered Botvis mascot, echoing Botvis's home screen.
	glowCX := float64(m.logoCenterX)
	glowCY := float64(m.logoCenterY)
	glowR := 175.0 * m.scale
	invGlowR2 := 1.0 / (glowR * glowR)
	invH := 1.0 / float64(max(1, h-1))

	for y := 0; y < h; y++ {
		t := float64(y) * invH
		baseR := 24.0 - 6.0*t
		baseG := 24.0 - 6.0*t
		baseB := 26.0 - 6.0*t
		dy := float64(y) - glowCY
		dy2 := dy * dy
		rowOff := y * w * 4
		for x := 0; x < w; x++ {
			dx := float64(x) - glowCX
			d2 := (dx*dx + dy2) * invGlowR2
			r, g, b := baseR, baseG, baseB
			if d2 < 1.0 {
				falloff := 1.0 - d2
				falloff *= falloff
				// Subtle vermilion warm ambient glow (opacity ~10%)
				r += 25.0 * falloff
				g += 8.0 * falloff
				b += 3.0 * falloff
			}
			off := rowOff + x*4
			pix[off+0] = clampU8(b)
			pix[off+1] = clampU8(g)
			pix[off+2] = clampU8(r)
			pix[off+3] = 255
		}
	}

	// 2. Crisp rounded hairline border (#34343C) matching the window's rounded corner clip.
	cardRadius := 14.0 * m.scale
	drawAARoundRectStroke(pix, w, h, 0.5, 0.5, float64(w)-1.0, float64(h)-1.0, cardRadius, 1.25*m.scale, rgbaColor{r: 52, g: 52, b: 60, a: 255})

	// 3. Soft circular mascot badge (#221A17 fill + subtle vermilion hairline ring).
	drawAACircleFilled(pix, w, h, float64(m.logoCenterX), float64(m.logoCenterY), m.logoRingR, rgbaColor{r: 36, g: 26, b: 23, a: 230})
	drawAACircleStroke(pix, w, h, float64(m.logoCenterX), float64(m.logoCenterY), m.logoRingR, 1.25*m.scale, rgbaColor{r: 255, g: 90, b: 44, a: 78})

	// 4. Composite anti-aliased Botvis mascot PNG in center of badge.
	if icon != nil {
		ix0 := m.logoCenterX - icon.Bounds().Dx()/2
		iy0 := m.logoCenterY - icon.Bounds().Dy()/2
		blitNRGBA(pix, w, h, icon, ix0, iy0)
	}

	// 5. Top-right version pill (#222227 fill + #34343B border).
	pillR := float64(m.pillH) * 0.5
	drawAARoundRectFilled(pix, w, h, float64(m.pillX), float64(m.pillY), float64(m.pillW), float64(m.pillH), pillR, rgbaColor{r: 34, g: 34, b: 39, a: 255})
	drawAARoundRectStroke(pix, w, h, float64(m.pillX), float64(m.pillY), float64(m.pillW), float64(m.pillH), pillR, 1.0*m.scale, rgbaColor{r: 56, g: 56, b: 64, a: 255})

	// 6. Progress bar track (#26262C rounded pill).
	barR := float64(m.barH) * 0.5
	drawAARoundRectFilled(pix, w, h, float64(m.barX), float64(m.barY), float64(m.barW), float64(m.barH), barR, rgbaColor{r: 38, g: 38, b: 44, a: 255})

	// 7. Signal Vermilion gradient fill (#E54826 -> #FF6B3D) with subtle moving light sheen.
	clampedPct := percent
	if clampedPct < 0 {
		clampedPct = 0
	} else if clampedPct > 100 {
		clampedPct = 100
	}
	fillW := float64(m.barW) * (clampedPct / 100.0)
	minVisible := float64(m.barH)
	if clampedPct > 0 && fillW < minVisible {
		fillW = minVisible
	}
	if fillW > 0 {
		drawProgressFill(pix, w, h, float64(m.barX), float64(m.barY), fillW, float64(m.barH), barR, shimmerPhase)
	}
}

func drawProgressFill(pix []byte, w, h int, x, y, bw, bh, radius, shimmerPhase float64) {
	x0 := max(0, int(math.Floor(x))-1)
	y0 := max(0, int(math.Floor(y))-1)
	x1 := min(w-1, int(math.Ceil(x+bw))+1)
	y1 := min(h-1, int(math.Ceil(y+bh))+1)

	cx := x + bw*0.5
	cy := y + bh*0.5
	hx := bw*0.5 - radius
	hy := bh*0.5 - radius
	if hx < 0 {
		hx = 0
	}
	if hy < 0 {
		hy = 0
	}

	shimmerCenter := x + (shimmerPhase*1.5-0.25)*bw
	shimmerHalfW := math.Max(26.0, bw*0.22)

	for py := y0; py <= y1; py++ {
		for px := x0; px <= x1; px++ {
			cov := roundRectCoverage(float64(px)+0.5, float64(py)+0.5, cx, cy, hx, hy, radius)
			if cov <= 0 {
				continue
			}
			u := (float64(px) - x) / math.Max(1.0, bw)
			if u < 0 {
				u = 0
			} else if u > 1 {
				u = 1
			}
			// Signal Vermilion gradient: #E54826 -> #FF6D3F
			r := 229.0 + (255.0-229.0)*u
			g := 72.0 + (109.0-72.0)*u
			b := 38.0 + (63.0-38.0)*u

			// Soft shimmer highlight moving left-to-right across the filled bar
			dist := math.Abs(float64(px) - shimmerCenter)
			if dist < shimmerHalfW {
				s := 1.0 - dist/shimmerHalfW
				s = s * s * 0.28
				r += (255.0 - r) * s
				g += (235.0 - g) * s
				b += (215.0 - b) * s
			}
			blendPixelBGRA(pix, w, h, px, py, rgbaColor{r: clampU8(r), g: clampU8(g), b: clampU8(b), a: 255}, cov)
		}
	}
}

func roundRectSDF(px, py, cx, cy, hx, hy, r float64) float64 {
	qx := math.Abs(px-cx) - hx
	qy := math.Abs(py-cy) - hy
	ox := math.Max(qx, 0)
	oy := math.Max(qy, 0)
	return math.Hypot(ox, oy) + math.Min(math.Max(qx, qy), 0) - r
}

func roundRectCoverage(px, py, cx, cy, hx, hy, r float64) float64 {
	d := roundRectSDF(px, py, cx, cy, hx, hy, r)
	if d <= -0.5 {
		return 1
	}
	if d >= 0.5 {
		return 0
	}
	return 0.5 - d
}

func drawAARoundRectFilled(pix []byte, w, h int, x, y, bw, bh, r float64, col rgbaColor) {
	x0 := max(0, int(math.Floor(x))-1)
	y0 := max(0, int(math.Floor(y))-1)
	x1 := min(w-1, int(math.Ceil(x+bw))+1)
	y1 := min(h-1, int(math.Ceil(y+bh))+1)
	cx, cy := x+bw*0.5, y+bh*0.5
	hx, hy := math.Max(0, bw*0.5-r), math.Max(0, bh*0.5-r)
	for py := y0; py <= y1; py++ {
		for px := x0; px <= x1; px++ {
			cov := roundRectCoverage(float64(px)+0.5, float64(py)+0.5, cx, cy, hx, hy, r)
			if cov > 0 {
				blendPixelBGRA(pix, w, h, px, py, col, cov)
			}
		}
	}
}

func drawAARoundRectStroke(pix []byte, w, h int, x, y, bw, bh, r, strokeW float64, col rgbaColor) {
	x0 := max(0, int(math.Floor(x))-2)
	y0 := max(0, int(math.Floor(y))-2)
	x1 := min(w-1, int(math.Ceil(x+bw))+2)
	y1 := min(h-1, int(math.Ceil(y+bh))+2)
	cx, cy := x+bw*0.5, y+bh*0.5
	hx, hy := math.Max(0, bw*0.5-r), math.Max(0, bh*0.5-r)
	half := strokeW * 0.5
	for py := y0; py <= y1; py++ {
		for px := x0; px <= x1; px++ {
			d := math.Abs(roundRectSDF(float64(px)+0.5, float64(py)+0.5, cx, cy, hx, hy, r)) - half
			if d < 0.5 {
				cov := 1.0
				if d > -0.5 {
					cov = 0.5 - d
				}
				blendPixelBGRA(pix, w, h, px, py, col, cov)
			}
		}
	}
}

func drawAACircleFilled(pix []byte, w, h int, cx, cy, r float64, col rgbaColor) {
	x0 := max(0, int(math.Floor(cx-r))-2)
	y0 := max(0, int(math.Floor(cy-r))-2)
	x1 := min(w-1, int(math.Ceil(cx+r))+2)
	y1 := min(h-1, int(math.Ceil(cy+r))+2)
	for py := y0; py <= y1; py++ {
		for px := x0; px <= x1; px++ {
			d := math.Hypot(float64(px)+0.5-cx, float64(py)+0.5-cy) - r
			if d < 0.5 {
				cov := 1.0
				if d > -0.5 {
					cov = 0.5 - d
				}
				blendPixelBGRA(pix, w, h, px, py, col, cov)
			}
		}
	}
}

func drawAACircleStroke(pix []byte, w, h int, cx, cy, r, strokeW float64, col rgbaColor) {
	x0 := max(0, int(math.Floor(cx-r-strokeW))-2)
	y0 := max(0, int(math.Floor(cy-r-strokeW))-2)
	x1 := min(w-1, int(math.Ceil(cx+r+strokeW))+2)
	y1 := min(h-1, int(math.Ceil(cy+r+strokeW))+2)
	half := strokeW * 0.5
	for py := y0; py <= y1; py++ {
		for px := x0; px <= x1; px++ {
			d := math.Abs(math.Hypot(float64(px)+0.5-cx, float64(py)+0.5-cy)-r) - half
			if d < 0.5 {
				cov := 1.0
				if d > -0.5 {
					cov = 0.5 - d
				}
				blendPixelBGRA(pix, w, h, px, py, col, cov)
			}
		}
	}
}

func blitNRGBA(pix []byte, w, h int, src *image.NRGBA, ox, oy int) {
	sb := src.Bounds()
	for sy := 0; sy < sb.Dy(); sy++ {
		dy := oy + sy
		if dy < 0 || dy >= h {
			continue
		}
		for sx := 0; sx < sb.Dx(); sx++ {
			dx := ox + sx
			if dx < 0 || dx >= w {
				continue
			}
			soff := src.PixOffset(sb.Min.X+sx, sb.Min.Y+sy)
			a := src.Pix[soff+3]
			if a == 0 {
				continue
			}
			col := rgbaColor{
				r: src.Pix[soff+0],
				g: src.Pix[soff+1],
				b: src.Pix[soff+2],
				a: a,
			}
			blendPixelBGRA(pix, w, h, dx, dy, col, 1)
		}
	}
}

func blendPixelBGRA(pix []byte, w, h, x, y int, col rgbaColor, cov float64) {
	if x < 0 || x >= w || y < 0 || y >= h || cov <= 0 {
		return
	}
	alpha := (float64(col.a) / 255.0) * cov
	if alpha <= 0 {
		return
	}
	off := (y*w + x) * 4
	if alpha >= 0.999 {
		pix[off+0] = col.b
		pix[off+1] = col.g
		pix[off+2] = col.r
		pix[off+3] = 255
		return
	}
	inv := 1.0 - alpha
	pix[off+0] = clampU8(float64(col.b)*alpha + float64(pix[off+0])*inv)
	pix[off+1] = clampU8(float64(col.g)*alpha + float64(pix[off+1])*inv)
	pix[off+2] = clampU8(float64(col.r)*alpha + float64(pix[off+2])*inv)
	pix[off+3] = 255
}

func clampU8(v float64) uint8 {
	if v <= 0 {
		return 0
	}
	if v >= 255 {
		return 255
	}
	return uint8(v + 0.5)
}
