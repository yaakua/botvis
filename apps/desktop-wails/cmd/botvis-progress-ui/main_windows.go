//go:build windows

package main

import (
	"flag"
	"fmt"
	"image"
	"math"
	"os"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const (
	wsPopup        = 0x80000000
	wsVisible      = 0x10000000
	wsClipChildren = 0x02000000
	wsExAppWindow  = 0x00040000
	wsExTopmost    = 0x00000008

	csHRedraw    = 0x0002
	csVRedraw    = 0x0001
	csDropShadow = 0x00020000

	wmDestroy      = 0x0002
	wmPaint        = 0x000F
	wmEraseBkgnd   = 0x0014
	wmNCHitTest    = 0x0084
	wmTimer        = 0x0113
	htCaption      = 2
	swShow         = 5
	swHide         = 0
	spiGetWorkArea = 0x0030

	pbmGetRange = 0x0407
	pbmGetPos   = 0x0408

	dtCenter      = 0x00000001
	dtRight       = 0x00000002
	dtVCenter     = 0x00000004
	dtSingleLine  = 0x00000020
	dtEndEllipsis = 0x00008000

	cleartypeQuality = 5
	fwNormal         = 400
	fwSemiBold       = 600
	defaultCharset   = 1
	transparentMode  = 1
	dibRGBColors     = 0
	biRGB            = 0
	srccopy          = 0x00CC0020

	dwmwaUseImmersiveDarkMode = 20

	synchronizeAccess = 0x00100000
	waitTimeout       = 0x00000102
	idcArrow          = 32512
	timerIDTick       = 1
)

var (
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	user32   = syscall.NewLazyDLL("user32.dll")
	gdi32    = syscall.NewLazyDLL("gdi32.dll")
	dwmapi   = syscall.NewLazyDLL("dwmapi.dll")

	procGetModuleHandleW         = kernel32.NewProc("GetModuleHandleW")
	procGetUserDefaultUILanguage = kernel32.NewProc("GetUserDefaultUILanguage")
	procOpenProcess              = kernel32.NewProc("OpenProcess")
	procWaitForSingleObject      = kernel32.NewProc("WaitForSingleObject")
	procCloseHandle              = kernel32.NewProc("CloseHandle")

	procSetProcessDpiAwarenessCtx = user32.NewProc("SetProcessDpiAwarenessContext")
	procSetProcessDPIAware        = user32.NewProc("SetProcessDPIAware")
	procGetDpiForSystem           = user32.NewProc("GetDpiForSystem")
	procRegisterClassExW          = user32.NewProc("RegisterClassExW")
	procCreateWindowExW           = user32.NewProc("CreateWindowExW")
	procDefWindowProcW            = user32.NewProc("DefWindowProcW")
	procShowWindow                = user32.NewProc("ShowWindow")
	procUpdateWindow              = user32.NewProc("UpdateWindow")
	procDestroyWindow             = user32.NewProc("DestroyWindow")
	procPostQuitMessage           = user32.NewProc("PostQuitMessage")
	procGetMessageW               = user32.NewProc("GetMessageW")
	procTranslateMessage          = user32.NewProc("TranslateMessage")
	procDispatchMessageW          = user32.NewProc("DispatchMessageW")
	procBeginPaint                = user32.NewProc("BeginPaint")
	procEndPaint                  = user32.NewProc("EndPaint")
	procInvalidateRect            = user32.NewProc("InvalidateRect")
	procSetTimer                  = user32.NewProc("SetTimer")
	procKillTimer                 = user32.NewProc("KillTimer")
	procLoadCursorW               = user32.NewProc("LoadCursorW")
	procSystemParametersInfoW     = user32.NewProc("SystemParametersInfoW")
	procDrawTextW                 = user32.NewProc("DrawTextW")
	procFindWindowExW             = user32.NewProc("FindWindowExW")
	procGetDlgItem                = user32.NewProc("GetDlgItem")
	procSendMessageW              = user32.NewProc("SendMessageW")
	procIsWindow                  = user32.NewProc("IsWindow")
	procSetWindowRgn              = user32.NewProc("SetWindowRgn")
	procCreateIconIndirect        = user32.NewProc("CreateIconIndirect")
	procDestroyIcon               = user32.NewProc("DestroyIcon")

	procCreateCompatibleDC = gdi32.NewProc("CreateCompatibleDC")
	procDeleteDC           = gdi32.NewProc("DeleteDC")
	procCreateDIBSection   = gdi32.NewProc("CreateDIBSection")
	procCreateBitmap       = gdi32.NewProc("CreateBitmap")
	procSelectObject       = gdi32.NewProc("SelectObject")
	procDeleteObject       = gdi32.NewProc("DeleteObject")
	procBitBlt             = gdi32.NewProc("BitBlt")
	procCreateFontW        = gdi32.NewProc("CreateFontW")
	procSetTextColor       = gdi32.NewProc("SetTextColor")
	procSetBkMode          = gdi32.NewProc("SetBkMode")
	procCreateRoundRectRgn = gdi32.NewProc("CreateRoundRectRgn")

	procDwmSetWindowAttribute = dwmapi.NewProc("DwmSetWindowAttribute")
)

type rect struct {
	Left, Top, Right, Bottom int32
}

type point struct {
	X, Y int32
}

type msg struct {
	HWnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      point
}

type wndClassExW struct {
	CbSize        uint32
	Style         uint32
	LpfnWndProc   uintptr
	CbClsExtra    int32
	CbWndExtra    int32
	HInstance     uintptr
	HIcon         uintptr
	HCursor       uintptr
	HbrBackground uintptr
	LpszMenuName  *uint16
	LpszClassName *uint16
	HIconSm       uintptr
}

type paintStruct struct {
	HDC         uintptr
	FErase      int32
	RcPaint     rect
	FRestore    int32
	FIncUpdate  int32
	RgbReserved [32]byte
}

type bitmapInfoHeader struct {
	BiSize          uint32
	BiWidth         int32
	BiHeight        int32
	BiPlanes        uint16
	BiBitCount      uint16
	BiCompression   uint32
	BiSizeImage     uint32
	BiXPelsPerMeter int32
	BiYPelsPerMeter int32
	BiClrUsed       uint32
	BiClrImportant  uint32
}

type bitmapInfo struct {
	BmiHeader bitmapInfoHeader
	BmiColors [1]uint32
}

type iconInfo struct {
	FIcon    int32
	XHotspot uint32
	YHotspot uint32
	HbmMask  uintptr
	HbmColor uintptr
}

type installerApp struct {
	hwnd         uintptr
	nsisHwnd     uintptr
	parentHandle uintptr
	statusFile   string
	demoMode     bool

	metrics      cardMetrics
	copy         installerCopy
	icon         *image.NRGBA
	hIconLarge   uintptr
	hIconSmall   uintptr
	stage        string
	targetPct    float64
	displayedPct float64
	shimmerPhase float64
	doneAt       time.Time
	startedAt    time.Time

	memDC      uintptr
	dibBitmap  uintptr
	prevBitmap uintptr
	dibPixels  []byte
	fontTitle  uintptr
	fontSub    uintptr
	fontStage  uintptr
	fontPct    uintptr
	fontPill   uintptr
}

var activeApp *installerApp

func main() {
	runtime.LockOSThread()

	version := flag.String("version", "", "Botvis version being installed")
	isUpdate := flag.Bool("update", false, "Whether running in update mode")
	nsisHwnd := flag.Uint64("nsis-hwnd", 0, "Hidden parent NSIS HWND")
	parentPID := flag.Uint64("parent-pid", 0, "Parent NSIS process ID")
	statusFile := flag.String("status-file", "", "Optional status file written by NSIS")
	demoMode := flag.Bool("demo", false, "Run a standalone 4s visual demo")
	flag.Parse()

	enableHiDPI()
	dpi := detectSystemDPI()
	loc := detectLocale()

	app := &installerApp{
		nsisHwnd:     uintptr(*nsisHwnd),
		statusFile:   strings.TrimSpace(*statusFile),
		demoMode:     *demoMode,
		metrics:      computeCardMetrics(dpi),
		copy:         buildInstallerCopy(*version, *isUpdate, loc),
		stage:        "preparing",
		targetPct:    4,
		displayedPct: 2,
		startedAt:    time.Now(),
	}
	app.icon = loadScaledAppIcon(app.metrics.logoSize)

	if *parentPID > 0 {
		h, _, _ := procOpenProcess.Call(synchronizeAccess, 0, uintptr(*parentPID))
		app.parentHandle = h
	}
	defer func() {
		if app.parentHandle != 0 {
			procCloseHandle.Call(app.parentHandle)
		}
		app.cleanupGDI()
	}()

	activeApp = app
	if err := app.createWindow(); err != nil {
		os.Exit(1)
	}

	var m msg
	for {
		ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(ret) <= 0 {
			break
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
}

func enableHiDPI() {
	// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (DPI_AWARENESS_CONTEXT)-4
	if procSetProcessDpiAwarenessCtx.Find() == nil {
		ctx := ^uintptr(3)
		procSetProcessDpiAwarenessCtx.Call(ctx)
		return
	}
	if procSetProcessDPIAware.Find() == nil {
		procSetProcessDPIAware.Call()
	}
}

func detectSystemDPI() int {
	if procGetDpiForSystem.Find() == nil {
		if d, _, _ := procGetDpiForSystem.Call(); d >= 96 {
			return int(d)
		}
	}
	return 96
}

func detectLocale() installerLocale {
	langID, _, _ := procGetUserDefaultUILanguage.Call()
	// Primary language ID 0x04 = LANG_CHINESE
	if (langID & 0x3FF) == 0x04 {
		return localeSimpChinese
	}
	return localeEnglish
}

func utf16Ptr(s string) *uint16 {
	p, _ := syscall.UTF16PtrFromString(s)
	return p
}

func (a *installerApp) createWindow() error {
	hInst, _, _ := procGetModuleHandleW.Call(0)
	className := utf16Ptr("BotvisInstallerProgressWindow")
	cursor, _, _ := procLoadCursorW.Call(0, idcArrow)
	a.hIconLarge = createHIconFromNRGBA(loadScaledAppIcon(64))
	a.hIconSmall = createHIconFromNRGBA(loadScaledAppIcon(32))

	wc := wndClassExW{
		CbSize:        uint32(unsafe.Sizeof(wndClassExW{})),
		Style:         csHRedraw | csVRedraw | csDropShadow,
		LpfnWndProc:   syscall.NewCallback(wndProc),
		HInstance:     hInst,
		HIcon:         a.hIconLarge,
		HCursor:       cursor,
		LpszClassName: className,
		HIconSm:       a.hIconSmall,
	}
	procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))

	var work rect
	procSystemParametersInfoW.Call(spiGetWorkArea, 0, uintptr(unsafe.Pointer(&work)), 0)
	workW := int(work.Right - work.Left)
	workH := int(work.Bottom - work.Top)
	if workW <= 0 {
		workW = 1920
	}
	if workH <= 0 {
		workH = 1080
	}
	x := int(work.Left) + (workW-a.metrics.w)/2
	y := int(work.Top) + (workH-a.metrics.h)/2

	hwnd, _, err := procCreateWindowExW.Call(
		wsExAppWindow|wsExTopmost,
		uintptr(unsafe.Pointer(className)),
		uintptr(unsafe.Pointer(utf16Ptr(a.copy.WindowTitle))),
		wsPopup|wsVisible|wsClipChildren,
		uintptr(x),
		uintptr(y),
		uintptr(a.metrics.w),
		uintptr(a.metrics.h),
		0, 0, hInst, 0,
	)
	if hwnd == 0 {
		return fmt.Errorf("CreateWindowExW: %v", err)
	}
	a.hwnd = hwnd
	a.applyRoundedChrome()
	a.initGDI()

	procShowWindow.Call(hwnd, swShow)
	procUpdateWindow.Call(hwnd)
	procSetTimer.Call(hwnd, timerIDTick, 33, 0)
	return nil
}

func (a *installerApp) applyRoundedChrome() {
	if procDwmSetWindowAttribute.Find() == nil {
		dark := int32(1)
		procDwmSetWindowAttribute.Call(a.hwnd, dwmwaUseImmersiveDarkMode, uintptr(unsafe.Pointer(&dark)), unsafe.Sizeof(dark))
	}
	// Apply a consistent 14px-scaled rounded card clip on both Windows 10 and Windows 11.
	rad := int32(math.Round(14 * a.metrics.scale))
	rgn, _, _ := procCreateRoundRectRgn.Call(0, 0, uintptr(a.metrics.w+1), uintptr(a.metrics.h+1), uintptr(rad*2), uintptr(rad*2))
	if rgn != 0 {
		procSetWindowRgn.Call(a.hwnd, rgn, 1)
	}
}

func (a *installerApp) initGDI() {
	a.memDC, _, _ = procCreateCompatibleDC.Call(0)
	bmi := bitmapInfo{
		BmiHeader: bitmapInfoHeader{
			BiSize:        uint32(unsafe.Sizeof(bitmapInfoHeader{})),
			BiWidth:       int32(a.metrics.w),
			BiHeight:      -int32(a.metrics.h), // top-down DIB
			BiPlanes:      1,
			BiBitCount:    32,
			BiCompression: biRGB,
		},
	}
	var bits unsafe.Pointer
	a.dibBitmap, _, _ = procCreateDIBSection.Call(a.memDC, uintptr(unsafe.Pointer(&bmi)), dibRGBColors, uintptr(unsafe.Pointer(&bits)), 0, 0)
	if a.dibBitmap != 0 && bits != nil {
		a.prevBitmap, _, _ = procSelectObject.Call(a.memDC, a.dibBitmap)
		a.dibPixels = unsafe.Slice((*byte)(bits), a.metrics.w*a.metrics.h*4)
	}
	procSetBkMode.Call(a.memDC, transparentMode)

	fontFace := "Segoe UI"
	if detectLocale() == localeSimpChinese {
		fontFace = "Microsoft YaHei UI"
	}
	mkFont := func(pt float64, weight int32) uintptr {
		h := -int32(math.Round(pt * a.metrics.scale))
		f, _, _ := procCreateFontW.Call(
			uintptr(h), 0, 0, 0, uintptr(weight),
			0, 0, 0, defaultCharset, 0, 0, cleartypeQuality, 0,
			uintptr(unsafe.Pointer(utf16Ptr(fontFace))),
		)
		return f
	}
	a.fontTitle = mkFont(19.5, fwSemiBold)
	a.fontSub = mkFont(13.0, fwNormal)
	a.fontStage = mkFont(12.5, fwNormal)
	a.fontPct = mkFont(13.0, fwSemiBold)
	a.fontPill = mkFont(11.5, fwSemiBold)
}

func createHIconFromNRGBA(img *image.NRGBA) uintptr {
	if img == nil {
		return 0
	}
	w, h := img.Bounds().Dx(), img.Bounds().Dy()
	bmi := bitmapInfo{
		BmiHeader: bitmapInfoHeader{
			BiSize:        uint32(unsafe.Sizeof(bitmapInfoHeader{})),
			BiWidth:       int32(w),
			BiHeight:      -int32(h),
			BiPlanes:      1,
			BiBitCount:    32,
			BiCompression: biRGB,
		},
	}
	var bits unsafe.Pointer
	hColor, _, _ := procCreateDIBSection.Call(0, uintptr(unsafe.Pointer(&bmi)), dibRGBColors, uintptr(unsafe.Pointer(&bits)), 0, 0)
	if hColor == 0 || bits == nil {
		return 0
	}
	defer procDeleteObject.Call(hColor)
	dst := unsafe.Slice((*byte)(bits), w*h*4)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			soff := img.PixOffset(x, y)
			doff := (y*w + x) * 4
			dst[doff+0] = img.Pix[soff+2] // B
			dst[doff+1] = img.Pix[soff+1] // G
			dst[doff+2] = img.Pix[soff+0] // R
			dst[doff+3] = img.Pix[soff+3] // A
		}
	}
	hMask, _, _ := procCreateBitmap.Call(uintptr(w), uintptr(h), 1, 1, 0)
	if hMask == 0 {
		return 0
	}
	defer procDeleteObject.Call(hMask)
	ii := iconInfo{FIcon: 1, HbmMask: hMask, HbmColor: hColor}
	hIcon, _, _ := procCreateIconIndirect.Call(uintptr(unsafe.Pointer(&ii)))
	return hIcon
}

func (a *installerApp) cleanupGDI() {
	if a.hIconLarge != 0 {
		procDestroyIcon.Call(a.hIconLarge)
	}
	if a.hIconSmall != 0 {
		procDestroyIcon.Call(a.hIconSmall)
	}
	for _, f := range []uintptr{a.fontTitle, a.fontSub, a.fontStage, a.fontPct, a.fontPill} {
		if f != 0 {
			procDeleteObject.Call(f)
		}
	}
	if a.memDC != 0 {
		if a.prevBitmap != 0 {
			procSelectObject.Call(a.memDC, a.prevBitmap)
		}
		if a.dibBitmap != 0 {
			procDeleteObject.Call(a.dibBitmap)
		}
		procDeleteDC.Call(a.memDC)
	}
}

func (a *installerApp) isParentAlive() bool {
	if a.parentHandle == 0 {
		return true
	}
	res, _, _ := procWaitForSingleObject.Call(a.parentHandle, 0)
	return res == waitTimeout
}

func (a *installerApp) pollNSIS() {
	if a.demoMode {
		elapsed := time.Since(a.startedAt).Seconds()
		switch {
		case elapsed < 0.8:
			a.stage = "stopping"
			a.targetPct = 10
		case elapsed < 3.4:
			a.stage = "extracting"
			a.targetPct = 12 + ((elapsed-0.8)/2.6)*82
		case elapsed < 4.0:
			a.stage = "finalizing"
			a.targetPct = 97
		default:
			a.stage = "launching"
			a.targetPct = 100
			if a.doneAt.IsZero() {
				a.doneAt = time.Now()
			}
		}
		return
	}

	// Keep the underlying NSIS Win32 window hidden in case MUI2 tries to show it on page switch.
	if a.nsisHwnd != 0 {
		if valid, _, _ := procIsWindow.Call(a.nsisHwnd); valid != 0 {
			procShowWindow.Call(a.nsisHwnd, swHide)
		}
	}

	if a.statusFile != "" {
		if raw, err := os.ReadFile(a.statusFile); err == nil {
			s := strings.TrimSpace(string(raw))
			if s != "" {
				a.stage = s
			}
		}
	}

	var nsisPos, nsisRange int
	if a.nsisHwnd != 0 {
		dlgClass := utf16Ptr("#32770")
		pageHwnd, _, _ := procFindWindowExW.Call(a.nsisHwnd, 0, uintptr(unsafe.Pointer(dlgClass)), 0)
		if pageHwnd != 0 {
			progHwnd, _, _ := procGetDlgItem.Call(pageHwnd, 1004)
			if progHwnd != 0 {
				pos, _, _ := procSendMessageW.Call(progHwnd, pbmGetPos, 0, 0)
				rng, _, _ := procSendMessageW.Call(progHwnd, pbmGetRange, 0, 0) // wParam=0 returns high limit
				nsisPos = int(pos)
				nsisRange = int(rng)
			}
		}
	}

	a.targetPct = computeTargetPercent(a.stage, nsisPos, nsisRange, a.targetPct)

	parentAlive := a.isParentAlive()
	if strings.EqualFold(a.stage, "done") || strings.EqualFold(a.stage, "launching") {
		a.targetPct = 100
		if a.doneAt.IsZero() {
			a.doneAt = time.Now()
		}
	} else if !parentAlive {
		// Parent NSIS exited. If it had almost finished, briefly show 100%; otherwise close immediately.
		if a.targetPct >= 80 {
			a.stage = "launching"
			a.targetPct = 100
			if a.doneAt.IsZero() {
				a.doneAt = time.Now()
			}
		} else {
			procDestroyWindow.Call(a.hwnd)
		}
	}
}

func (a *installerApp) onTick() {
	a.pollNSIS()
	a.displayedPct = smoothProgress(a.displayedPct, a.targetPct)
	a.shimmerPhase += 0.025
	if a.shimmerPhase >= 1.0 {
		a.shimmerPhase -= 1.0
	}

	procInvalidateRect.Call(a.hwnd, 0, 0)

	if !a.doneAt.IsZero() && a.displayedPct >= 99.5 && time.Since(a.doneAt) >= 420*time.Millisecond {
		procDestroyWindow.Call(a.hwnd)
	}
}

func colorref(r, g, b uint8) uintptr {
	return uintptr(uint32(r) | (uint32(g) << 8) | (uint32(b) << 16))
}

func (a *installerApp) drawText(font uintptr, col uintptr, text string, r rect, flags uintptr) {
	if a.memDC == 0 || text == "" {
		return
	}
	prev, _, _ := procSelectObject.Call(a.memDC, font)
	procSetTextColor.Call(a.memDC, col)
	u16 := utf16Ptr(text)
	procDrawTextW.Call(a.memDC, uintptr(unsafe.Pointer(u16)), ^uintptr(0), uintptr(unsafe.Pointer(&r)), flags)
	if prev != 0 {
		procSelectObject.Call(a.memDC, prev)
	}
}

func (a *installerApp) onPaint() {
	var ps paintStruct
	hdc, _, _ := procBeginPaint.Call(a.hwnd, uintptr(unsafe.Pointer(&ps)))
	if hdc == 0 {
		return
	}
	defer procEndPaint.Call(a.hwnd, uintptr(unsafe.Pointer(&ps)))

	if a.memDC == 0 || len(a.dibPixels) == 0 {
		return
	}

	renderCardBGRA(a.dibPixels, a.metrics, a.icon, a.displayedPct, a.shimmerPhase)

	m := a.metrics
	// Version pill text
	a.drawText(
		a.fontPill,
		colorref(168, 168, 178),
		a.copy.VersionPill,
		rect{Left: int32(m.pillX), Top: int32(m.pillY), Right: int32(m.pillX + m.pillW), Bottom: int32(m.pillY + m.pillH)},
		dtCenter|dtVCenter|dtSingleLine,
	)

	// Centered headline
	a.drawText(
		a.fontTitle,
		colorref(244, 244, 245),
		a.copy.Headline,
		rect{Left: int32(m.barX), Top: int32(m.titleTop), Right: int32(m.barX + m.barW), Bottom: int32(m.titleTop + m.titleH)},
		dtCenter|dtVCenter|dtSingleLine,
	)

	// Centered subtitle
	a.drawText(
		a.fontSub,
		colorref(152, 152, 162),
		a.copy.Subtitle,
		rect{Left: int32(m.barX - 16), Top: int32(m.subTop), Right: int32(m.barX + m.barW + 16), Bottom: int32(m.subTop + m.subH)},
		dtCenter|dtVCenter|dtSingleLine|dtEndEllipsis,
	)

	// Left stage label + right live percentage
	pctInt := int(math.Round(a.displayedPct))
	if pctInt < 0 {
		pctInt = 0
	} else if pctInt > 100 {
		pctInt = 100
	}
	a.drawText(
		a.fontStage,
		colorref(196, 196, 206),
		stageLabelFor(a.stage, a.copy),
		rect{Left: int32(m.barX), Top: int32(m.stageY), Right: int32(m.barX + m.barW - int(56*m.scale)), Bottom: int32(m.stageY + m.stageH)},
		dtVCenter|dtSingleLine|dtEndEllipsis,
	)
	a.drawText(
		a.fontPct,
		colorref(255, 108, 64),
		fmt.Sprintf("%d%%", pctInt),
		rect{Left: int32(m.barX + m.barW - int(64*m.scale)), Top: int32(m.stageY), Right: int32(m.barX + m.barW), Bottom: int32(m.stageY + m.stageH)},
		dtRight|dtVCenter|dtSingleLine,
	)

	procBitBlt.Call(hdc, 0, 0, uintptr(m.w), uintptr(m.h), a.memDC, 0, 0, srccopy)
}

func wndProc(hwnd uintptr, umsg uint32, wParam, lParam uintptr) uintptr {
	a := activeApp
	switch umsg {
	case wmEraseBkgnd:
		return 1
	case wmNCHitTest:
		// Allow dragging the borderless card smoothly from anywhere.
		return htCaption
	case wmTimer:
		if a != nil && wParam == timerIDTick {
			a.onTick()
		}
		return 0
	case wmPaint:
		if a != nil {
			a.onPaint()
		}
		return 0
	case wmDestroy:
		procKillTimer.Call(hwnd, timerIDTick)
		procPostQuitMessage.Call(0)
		return 0
	}
	ret, _, _ := procDefWindowProcW.Call(hwnd, uintptr(umsg), wParam, lParam)
	return ret
}
