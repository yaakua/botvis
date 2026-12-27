//go:build darwin

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa -framework CoreGraphics -framework QuartzCore
#include <stdlib.h>
#include <string.h>
#include "darwin_ui.h"
*/
import "C"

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

type darwinInstallerApp struct {
	parentPID    int
	statusFile   string
	demoMode     bool
	metrics      cardMetrics
	copy         installerCopy
	icon         *image.NRGBA
	stage        string
	targetPct    float64
	displayedPct float64
	shimmerPhase float64
	doneAt       time.Time
	startedAt    time.Time
	lastStatusAt time.Time

	cBuf   unsafe.Pointer
	pixels []byte
}

var activeDarwinApp *darwinInstallerApp

func init() {
	runtime.LockOSThread()
}

func main() {
	runtime.LockOSThread()

	version := flag.String("version", "", "Botvis version being installed")
	isUpdate := flag.Bool("update", false, "Whether running in update mode")
	parentPID := flag.Int("parent-pid", 0, "Parent Botvis or apply-script process ID")
	statusFile := flag.String("status-file", "", "Optional status file written by updater/apply script")
	demoMode := flag.Bool("demo", false, "Run a standalone 4s visual demo")
	flag.Parse()

	scale := float64(C.botvis_darwin_backing_scale())
	dpi := int(math.Round(96.0 * scale))
	loc := localeEnglish
	if C.botvis_darwin_is_zh() != 0 {
		loc = localeSimpChinese
	}

	metrics := computeCardMetrics(dpi)
	bufSize := metrics.w * metrics.h * 4
	cBuf := C.malloc(C.size_t(bufSize))
	if cBuf == nil {
		os.Exit(1)
	}
	defer C.free(cBuf)

	now := time.Now()
	trimmedStatusFile := strings.TrimSpace(*statusFile)
	initStage, initTargetPct, initDisplayedPct := "preparing", 4.0, 2.0
	if !*demoMode && trimmedStatusFile != "" {
		if raw, err := os.ReadFile(trimmedStatusFile); err == nil {
			initStage, initTargetPct, initDisplayedPct = seedInitialProgress(string(raw))
		}
	}
	app := &darwinInstallerApp{
		parentPID:    *parentPID,
		statusFile:   trimmedStatusFile,
		demoMode:     *demoMode,
		metrics:      metrics,
		copy:         buildInstallerCopy(*version, *isUpdate, loc),
		icon:         loadScaledAppIcon(metrics.logoSize),
		stage:        initStage,
		targetPct:    initTargetPct,
		displayedPct: initDisplayedPct,
		startedAt:    now,
		lastStatusAt: now,
		cBuf:         cBuf,
		pixels:       unsafe.Slice((*byte)(cBuf), bufSize),
	}
	activeDarwinApp = app

	toLogical := func(px int) C.int {
		return C.int(math.Round(float64(px) / metrics.scale))
	}
	layout := C.BotvisDarwinLayout{
		logical_w: toLogical(metrics.w),
		logical_h: toLogical(metrics.h),
		scale:     C.double(metrics.scale),
		pill_x:    toLogical(metrics.pillX),
		pill_y:    toLogical(metrics.pillY),
		pill_w:    toLogical(metrics.pillW),
		pill_h:    toLogical(metrics.pillH),
		title_top: toLogical(metrics.titleTop),
		title_h:   toLogical(metrics.titleH),
		sub_top:   toLogical(metrics.subTop),
		sub_h:     toLogical(metrics.subH),
		stage_y:   toLogical(metrics.stageY),
		stage_h:   toLogical(metrics.stageH),
		bar_x:     toLogical(metrics.barX),
		bar_w:     toLogical(metrics.barW),
	}

	cTitle := C.CString(app.copy.WindowTitle)
	cPill := C.CString(app.copy.VersionPill)
	cHeadline := C.CString(app.copy.Headline)
	cSubtitle := C.CString(app.copy.Subtitle)
	defer func() {
		C.free(unsafe.Pointer(cTitle))
		C.free(unsafe.Pointer(cPill))
		C.free(unsafe.Pointer(cHeadline))
		C.free(unsafe.Pointer(cSubtitle))
	}()

	C.botvis_darwin_run(&layout, cTitle, cPill, cHeadline, cSubtitle)
}

func isPIDAlive(pid int) bool {
	if pid <= 0 {
		return true
	}
	err := syscall.Kill(pid, 0)
	return err == nil || err == syscall.EPERM
}

func writeCStr(dst *C.char, cap int, s string) {
	if dst == nil || cap <= 0 {
		return
	}
	out := unsafe.Slice((*byte)(unsafe.Pointer(dst)), cap)
	n := len(s)
	if n >= cap {
		n = cap - 1
	}
	copy(out[:n], s[:n])
	out[n] = 0
}

//export botvisDarwinTick
func botvisDarwinTick(outBGRA **C.uint8_t, outW *C.int, outH *C.int, stageBuf *C.char, stageCap C.int, pctBuf *C.char, pctCap C.int) C.int {
	a := activeDarwinApp
	if a == nil {
		return 1
	}

	shouldClose := false
	if a.demoMode {
		elapsed := time.Since(a.startedAt).Seconds()
		switch {
		case elapsed < 0.7:
			a.stage = "preparing"
			a.targetPct = 10
		case elapsed < 3.1:
			a.stage = "extracting"
			a.targetPct = 12 + ((elapsed-0.7)/2.4)*80
		case elapsed < 3.8:
			a.stage = "finalizing"
			a.targetPct = 96
		default:
			a.stage = "launching"
			a.targetPct = 100
			if a.doneAt.IsZero() {
				a.doneAt = time.Now()
			}
		}
	} else {
		statusUpdated := false
		if a.statusFile != "" {
			if raw, err := os.ReadFile(a.statusFile); err == nil {
				stage, explicitPct, hasPct := parseStatusPayload(string(raw))
				if strings.EqualFold(stage, "abort") || strings.EqualFold(stage, "error") {
					shouldClose = true
				} else if stage != "" {
					if stage != a.stage {
						statusUpdated = true
					}
					a.stage = stage
					if hasPct && explicitPct > a.targetPct {
						a.targetPct = explicitPct
						statusUpdated = true
					}
					a.targetPct = computeTargetPercent(a.stage, 0, 0, a.targetPct)
				}
			}
		}
		if statusUpdated {
			a.lastStatusAt = time.Now()
		}

		if strings.EqualFold(a.stage, "done") || strings.EqualFold(a.stage, "launching") {
			a.targetPct = 100
			if a.doneAt.IsZero() {
				a.doneAt = time.Now()
			}
		} else if a.parentPID > 0 && !isPIDAlive(a.parentPID) && a.statusFile == "" {
			// Fallback when no status file is used and parent exits.
			if a.targetPct >= 80 {
				a.stage = "launching"
				a.targetPct = 100
				if a.doneAt.IsZero() {
					a.doneAt = time.Now()
				}
			} else {
				shouldClose = true
			}
		} else if time.Since(a.lastStatusAt) > 90*time.Second {
			// Safety timeout so a crashed apply script can never leave the floating card orphaned.
			shouldClose = true
		}
	}

	a.displayedPct = smoothProgress(a.displayedPct, a.targetPct)
	a.shimmerPhase += 0.025
	if a.shimmerPhase >= 1.0 {
		a.shimmerPhase -= 1.0
	}

	renderCardBGRA(a.pixels, a.metrics, a.icon, a.displayedPct, a.shimmerPhase)

	if outBGRA != nil {
		*outBGRA = (*C.uint8_t)(a.cBuf)
	}
	if outW != nil {
		*outW = C.int(a.metrics.w)
	}
	if outH != nil {
		*outH = C.int(a.metrics.h)
	}

	pctInt := int(math.Round(a.displayedPct))
	if pctInt < 0 {
		pctInt = 0
	} else if pctInt > 100 {
		pctInt = 100
	}
	writeCStr(stageBuf, int(stageCap), stageLabelFor(a.stage, a.copy))
	writeCStr(pctBuf, int(pctCap), fmt.Sprintf("%d%%", pctInt))

	if !a.doneAt.IsZero() && a.displayedPct >= 99.5 && time.Since(a.doneAt) >= 480*time.Millisecond {
		shouldClose = true
	}
	if shouldClose {
		return 1
	}
	return 0
}
