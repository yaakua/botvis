//go:build windows

package updater

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestDetachCommandFlagsAndPowerShellExecution(t *testing.T) {
	t.Run("sets CREATE_NEW_PROCESS_GROUP and CREATE_NO_WINDOW without DETACHED_PROCESS", func(t *testing.T) {
		const (
			createNewProcessGroup  = 0x00000200
			detachedProcess        = 0x00000008
			createBreakawayFromJob = 0x01000000
			createNoWindow         = 0x08000000
		)

		probe := exec.Command("powershell.exe")
		detachCommand(probe)
		if probe.SysProcAttr == nil {
			t.Fatal("expected detachCommand to configure SysProcAttr")
		}
		flags := probe.SysProcAttr.CreationFlags
		if flags&createNewProcessGroup == 0 {
			t.Errorf("expected CREATE_NEW_PROCESS_GROUP to be set, got flags=0x%x", flags)
		}
		if flags&createNoWindow == 0 {
			t.Errorf("expected CREATE_NO_WINDOW to be set, got flags=0x%x", flags)
		}
		if flags&detachedProcess != 0 {
			t.Errorf("expected DETACHED_PROCESS to NOT be set (breaks Windows PowerShell 5.1 -File execution), got flags=0x%x", flags)
		}
		if flags&createBreakawayFromJob != 0 {
			t.Errorf("expected CREATE_BREAKAWAY_FROM_JOB to NOT be set, got flags=0x%x", flags)
		}
		if !probe.SysProcAttr.HideWindow {
			t.Errorf("expected HideWindow=true")
		}
	})

	t.Run("actually executes hidden PowerShell -File script", func(t *testing.T) {
		tmpDir := t.TempDir()
		scriptPath := filepath.Join(tmpDir, "verify-detach.ps1")
		markerPath := filepath.Join(tmpDir, "ran.txt")
		script := fmt.Sprintf("Set-Content -LiteralPath %s -Value 'ok' -Encoding UTF8\n", psQuote(markerPath))
		if err := writePowerShellScript(scriptPath, script); err != nil {
			t.Fatalf("writePowerShellScript: %v", err)
		}

		cmd := exec.Command(
			resolvePowerShellBinary(),
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy", "Bypass",
			"-WindowStyle", "Hidden",
			"-File", scriptPath,
		)
		if err := defaultLaunchDetached(cmd); err != nil {
			t.Fatalf("defaultLaunchDetached: %v", err)
		}
		if err := cmd.Wait(); err != nil {
			t.Fatalf("detached powershell exited with error: %v", err)
		}

		raw, err := os.ReadFile(markerPath)
		if err != nil {
			t.Fatalf("detached PowerShell script did not execute (marker missing): %v", err)
		}
		if got := strings.TrimSpace(strings.TrimPrefix(string(raw), utf8BOM)); got != "ok" {
			t.Fatalf("unexpected marker content %q, want %q", got, "ok")
		}
	})
}
