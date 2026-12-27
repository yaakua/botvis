package main

import "testing"

func TestBuildInstallerCopyAndStageLabels(t *testing.T) {
	zhUpd := buildInstallerCopy("2.0.12", true, localeSimpChinese)
	if zhUpd.Headline != "正在更新 Botvis" || zhUpd.VersionPill != "v2.0.12" {
		t.Fatalf("unexpected zh update copy: %+v", zhUpd)
	}
	if got := stageLabelFor("extracting", zhUpd); got != zhUpd.StageExtract {
		t.Fatalf("unexpected zh extracting label: %q", got)
	}

	enInst := buildInstallerCopy("v2.0.12", false, localeEnglish)
	if enInst.Headline != "Installing Botvis" || enInst.VersionPill != "v2.0.12" {
		t.Fatalf("unexpected en install copy: %+v", enInst)
	}
}

func TestComputeTargetPercentMonotonic(t *testing.T) {
	p := computeTargetPercent("preparing", 0, 0, 0)
	if p < 4 {
		t.Fatalf("expected initial progress >= 4, got %v", p)
	}
	p = computeTargetPercent("stopping", 0, 0, p)
	if p < 8 {
		t.Fatalf("expected stopping progress >= 8, got %v", p)
	}
	pMid := computeTargetPercent("extracting", 15000, 30000, p)
	if pMid < 50 || pMid > 55 {
		t.Fatalf("expected ~52%% at half NSIS range, got %v", pMid)
	}
	// Never regresses when NSIS progress momentarily resets.
	if pBack := computeTargetPercent("extracting", 0, 30000, pMid); pBack != pMid {
		t.Fatalf("expected monotonic progress %v, got %v", pMid, pBack)
	}
	if pDone := computeTargetPercent("done", 30000, 30000, pMid); pDone != 100 {
		t.Fatalf("expected done=100, got %v", pDone)
	}

	if stage, pct, ok := parseStatusPayload("extracting|64.5"); stage != "extracting" || pct != 64.5 || !ok {
		t.Fatalf("unexpected parseStatusPayload with percent: (%q, %v, %v)", stage, pct, ok)
	}
	if stage, _, ok := parseStatusPayload("finalizing"); stage != "finalizing" || ok {
		t.Fatalf("unexpected parseStatusPayload stage-only: (%q, %v)", stage, ok)
	}

	initStage, initTarget, initDisp := seedInitialProgress("finalizing|95")
	if initStage != "finalizing" || initTarget != 97 || initDisp != 94 {
		t.Fatalf("unexpected seedInitialProgress(finalizing|95): (%q, %v, %v)", initStage, initTarget, initDisp)
	}
	emptyStage, emptyTarget, emptyDisp := seedInitialProgress("")
	if emptyStage != "preparing" || emptyTarget != 4 || emptyDisp != 2 {
		t.Fatalf("unexpected seedInitialProgress empty: (%q, %v, %v)", emptyStage, emptyTarget, emptyDisp)
	}
}

func TestRenderCardBGRACompilesAndRenders(t *testing.T) {
	m := computeCardMetrics(192)
	icon := loadScaledAppIcon(m.logoSize)
	if icon == nil {
		t.Fatal("expected embedded AppIcon PNG to decode")
	}
	pix := make([]byte, m.w*m.h*4)
	renderCardBGRA(pix, m, icon, 64.5, 0.35)
	// Verify center progress bar pixel has warm Signal Vermilion hue (R > G > B).
	px := m.barX + m.barW/3
	py := m.barY + m.barH/2
	off := (py*m.w + px) * 4
	b, g, r, a := pix[off], pix[off+1], pix[off+2], pix[off+3]
	if a != 255 || r <= g || g <= b || r < 200 {
		t.Fatalf("expected bright vermilion progress bar pixel, got RGBA(%d,%d,%d,%d)", r, g, b, a)
	}
}
