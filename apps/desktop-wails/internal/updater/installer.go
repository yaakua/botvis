package updater

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const utf8BOM = "\xef\xbb\xbf"

// errFallbackToOpener signals that in-place self-update does not apply to the current
// runtime/package (e.g. dev mode outside an app bundle), so InstallUpdate should fall back
// to opening the downloaded installer with the OS default handler.
var errFallbackToOpener = errors.New("fallback to OS installer opener")

// CanSelfInstall reports whether this running host supports unattended in-place desktop shell
// replacement and automatic relaunch. When false, the second value is a machine-readable reason
// ("disabled", "not-app-bundle", "dev-build", "not-appimage", "protected-install-dir", "unsupported-platform").
func (m *Manager) CanSelfInstall() (bool, string) {
	if m == nil || !m.enabled {
		return false, "disabled"
	}
	if m.customSelfInstall {
		return true, ""
	}
	switch m.platform {
	case "darwin":
		execPath, err := m.executablePath()
		if err != nil {
			return false, "not-app-bundle"
		}
		if resolved, evalErr := filepath.EvalSymlinks(execPath); evalErr == nil {
			execPath = resolved
		}
		targetApp, ok := resolveDarwinAppBundle(execPath)
		if !ok {
			return false, "not-app-bundle"
		}
		if !isDirWritable(filepath.Dir(targetApp)) {
			return false, "protected-install-dir"
		}
		return true, ""
	case "win32", "windows":
		execPath, err := m.executablePath()
		if err != nil || strings.TrimSpace(execPath) == "" {
			return false, "dev-build"
		}
		absExecPath, err := filepath.Abs(execPath)
		if err != nil {
			return false, "dev-build"
		}
		installDir := filepath.Dir(absExecPath)
		if filepath.Dir(installDir) == installDir || isGoBuildTempDir(installDir) {
			return false, "dev-build"
		}
		if !isDirWritable(installDir) {
			return false, "protected-install-dir"
		}
		return true, ""
	case "linux":
		appImagePath := strings.TrimSpace(os.Getenv("APPIMAGE"))
		if appImagePath == "" {
			return false, "not-appimage"
		}
		if !isDirWritable(filepath.Dir(appImagePath)) {
			return false, "protected-install-dir"
		}
		return true, ""
	default:
		return false, "unsupported-platform"
	}
}

func (m *Manager) defaultSelfInstall(ctx context.Context, filePath string) error {
	switch runtime.GOOS {
	case "darwin":
		return m.selfInstallDarwin(ctx, filePath)
	case "windows":
		return m.selfInstallWindows(ctx, filePath)
	case "linux":
		return m.selfInstallLinux(ctx, filePath)
	default:
		return errFallbackToOpener
	}
}

// resolveDarwinAppBundle returns the enclosing *.app bundle path if execPath lives inside
// "<something>.app/Contents/MacOS/<binary>".
func resolveDarwinAppBundle(execPath string) (string, bool) {
	cleaned := filepath.Clean(strings.TrimSpace(execPath))
	if cleaned == "" {
		return "", false
	}
	macosDir := filepath.Dir(cleaned)
	if filepath.Base(macosDir) != "MacOS" {
		return "", false
	}
	contentsDir := filepath.Dir(macosDir)
	if filepath.Base(contentsDir) != "Contents" {
		return "", false
	}
	appBundle := filepath.Dir(contentsDir)
	if !strings.HasSuffix(strings.ToLower(appBundle), ".app") {
		return "", false
	}
	return appBundle, true
}

func isDirWritable(dir string) bool {
	tmp, err := os.CreateTemp(dir, ".botvis-write-probe-*")
	if err != nil {
		return false
	}
	name := tmp.Name()
	_ = tmp.Close()
	_ = os.Remove(name)
	return true
}

func (m *Manager) selfInstallDarwin(ctx context.Context, filePath string) error {
	execPath, err := m.executablePath()
	if err != nil {
		return errFallbackToOpener
	}
	if resolved, evalErr := filepath.EvalSymlinks(execPath); evalErr == nil {
		execPath = resolved
	}
	targetApp, ok := resolveDarwinAppBundle(execPath)
	if !ok {
		return errFallbackToOpener
	}
	if !isDirWritable(filepath.Dir(targetApp)) {
		return errFallbackToOpener
	}

	lower := strings.ToLower(filePath)
	if !strings.HasSuffix(lower, ".zip") && !strings.HasSuffix(lower, ".dmg") {
		return errFallbackToOpener
	}

	updatesDir := m.updatesWorkDir()
	if err := os.MkdirAll(updatesDir, 0o700); err != nil {
		return fmt.Errorf("create updates work dir: %w", err)
	}

	pid := os.Getpid()
	stageDir, err := os.MkdirTemp(updatesDir, "stage-*")
	if err != nil {
		return fmt.Errorf("create staging dir: %w", err)
	}
	cleanupStage := true
	var progressStatusFile, copiedProgressHelper, targetVersion string
	defer func() {
		if cleanupStage {
			_ = os.RemoveAll(stageDir)
			if progressStatusFile != "" {
				_ = os.Remove(progressStatusFile)
			}
			if copiedProgressHelper != "" {
				_ = os.Remove(copiedProgressHelper)
			}
		}
	}()

	var stagedApp string
	if strings.HasSuffix(lower, ".zip") {
		m.updateInstallProgress(installPhaseExtracting, 15)
		expectedBytes := estimateZipUncompressedBytes(filePath)
		cmd := exec.CommandContext(ctx, "ditto", "-xk", filePath, stageDir)
		if out, err := m.runCommandWithDirProgress(ctx, cmd, stageDir, expectedBytes, 15, 85); err != nil {
			return fmt.Errorf("extract zip update: %w (%s)", err, strings.TrimSpace(string(out)))
		}
		stagedApp, err = findAppBundle(stageDir)
		if err != nil {
			return err
		}
	} else {
		m.updateInstallProgress(installPhasePreparing, 10)
		mountDir, err := os.MkdirTemp(updatesDir, "dmg-mount-*")
		if err != nil {
			return fmt.Errorf("create dmg mount dir: %w", err)
		}
		defer os.RemoveAll(mountDir)

		attachCmd := exec.CommandContext(ctx, "hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", mountDir, filePath)
		if out, err := attachCmd.CombinedOutput(); err != nil {
			return fmt.Errorf("mount dmg update: %w (%s)", err, strings.TrimSpace(string(out)))
		}
		defer func() {
			_ = exec.Command("hdiutil", "detach", mountDir, "-quiet").Run()
		}()

		mountedApp, err := findAppBundle(mountDir)
		if err != nil {
			return err
		}
		m.updateInstallProgress(installPhaseExtracting, 20)
		expectedBytes := dirSizeBytes(mountedApp)
		stagedApp = filepath.Join(stageDir, filepath.Base(mountedApp))
		copyCmd := exec.CommandContext(ctx, "ditto", mountedApp, stagedApp)
		if out, err := m.runCommandWithDirProgress(ctx, copyCmd, stagedApp, expectedBytes, 20, 85); err != nil {
			return fmt.Errorf("copy app from dmg: %w (%s)", err, strings.TrimSpace(string(out)))
		}
	}

	m.updateInstallProgress(installPhaseVerifying, 90)
	if !isValidDarwinAppBundle(stagedApp) {
		return errors.New("staged macOS update bundle is missing Contents/Info.plist or Contents/MacOS")
	}

	// Stage the native dark progress card helper outside Botvis.app without launching it yet.
	// While Botvis is still open, the in-app update toast displays extraction progress; the apply
	// script launches the native card only after the old Botvis process exits (matching Windows).
	if statusPath, helperCopy, ver, ok := m.stageDarwinProgressUI(execPath, updatesDir, pid); ok {
		progressStatusFile = statusPath
		copiedProgressHelper = helperCopy
		targetVersion = ver
	}

	scriptPath := filepath.Join(updatesDir, fmt.Sprintf("apply-update-%d.sh", pid))
	backupApp := fmt.Sprintf("%s.botvis-backup-%d", targetApp, pid)
	script := buildDarwinApplyScript(pid, stagedApp, targetApp, backupApp, stageDir, scriptPath, progressStatusFile, copiedProgressHelper, targetVersion)
	if err := os.WriteFile(scriptPath, []byte(script), 0o700); err != nil {
		return fmt.Errorf("write apply script: %w", err)
	}

	m.updateInstallProgress(installPhaseRestarting, 94)
	cmd := exec.Command("/bin/sh", scriptPath)
	if err := m.startDetached(cmd); err != nil {
		_ = os.Remove(scriptPath)
		return fmt.Errorf("launch apply script: %w", err)
	}
	cleanupStage = false
	return nil
}

// stageDarwinProgressUI copies the bundled macOS progress UI helper outside Botvis.app
// (so replacing Botvis.app cannot unlink the running helper). The apply script starts it
// once the old Botvis process has exited so it never overlaps the in-app progress toast.
func (m *Manager) stageDarwinProgressUI(execPath, updatesDir string, pid int) (statusPath, helperCopy, targetVersion string, ok bool) {
	bundledHelper := filepath.Join(filepath.Dir(execPath), "botvis-progress-ui")
	if !regularFileExists(bundledHelper) {
		return "", "", "", false
	}
	helperCopy = filepath.Join(updatesDir, fmt.Sprintf("botvis-progress-ui-%d", pid))
	if err := copyExecutableFile(bundledHelper, helperCopy); err != nil {
		return "", "", "", false
	}
	statusPath = filepath.Join(updatesDir, fmt.Sprintf("progress-%d.status", pid))
	return statusPath, helperCopy, m.targetInstallVersion(), true
}

func copyExecutableFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(dst)
		return err
	}
	return out.Close()
}

func buildDarwinApplyScript(pid int, stagedApp, targetApp, backupApp, stageDir, scriptPath, progressStatusFile, copiedProgressHelper, targetVersion string) string {
	return fmt.Sprintf(`#!/bin/sh
set -eu
PID=%d
STAGED_APP=%s
TARGET_APP=%s
BACKUP_APP=%s
STAGE_DIR=%s
SELF_SCRIPT=%s
STATUS_FILE=%s
HELPER_BIN=%s
TARGET_VERSION=%s

write_status() {
  if [ -n "$STATUS_FILE" ]; then
    printf '%%s' "$1" > "$STATUS_FILE" 2>/dev/null || true
  fi
}

# Wait for the running app process to exit (up to 30 seconds) before showing the post-quit
# native progress card and swapping Botvis.app.
I=0
while kill -0 "$PID" 2>/dev/null; do
  I=$((I + 1))
  if [ "$I" -ge 150 ]; then
    break
  fi
  sleep 0.2
done

write_status "finalizing|95"
if [ -n "$HELPER_BIN" ] && [ -x "$HELPER_BIN" ]; then
  if [ -n "$TARGET_VERSION" ]; then
    "$HELPER_BIN" --update --status-file "$STATUS_FILE" --version "$TARGET_VERSION" >/dev/null 2>&1 &
  else
    "$HELPER_BIN" --update --status-file "$STATUS_FILE" >/dev/null 2>&1 &
  fi
fi

write_status "finalizing|97"
rm -rf "$BACKUP_APP"
if [ -d "$TARGET_APP" ]; then
  mv "$TARGET_APP" "$BACKUP_APP"
fi

if mv "$STAGED_APP" "$TARGET_APP"; then
  rm -rf "$BACKUP_APP"
  xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true
else
  if [ -d "$BACKUP_APP" ]; then
    mv "$BACKUP_APP" "$TARGET_APP" || true
  fi
  write_status "abort|0"
  rm -rf "$STAGE_DIR" "$SELF_SCRIPT"
  if [ -n "$HELPER_BIN" ]; then rm -f "$HELPER_BIN" 2>/dev/null || true; fi
  exit 1
fi

rm -rf "$STAGE_DIR"
open -n "$TARGET_APP" >/dev/null 2>&1 || true
write_status "launching|100"
if [ -n "$STATUS_FILE" ]; then
  sleep 1.2
  rm -f "$STATUS_FILE" 2>/dev/null || true
fi
if [ -n "$HELPER_BIN" ]; then
  rm -f "$HELPER_BIN" 2>/dev/null || true
fi
rm -f "$SELF_SCRIPT"
`,
		pid,
		shellQuote(stagedApp),
		shellQuote(targetApp),
		shellQuote(backupApp),
		shellQuote(stageDir),
		shellQuote(scriptPath),
		shellQuote(progressStatusFile),
		shellQuote(copiedProgressHelper),
		shellQuote(targetVersion),
	)
}

func (m *Manager) selfInstallWindows(ctx context.Context, filePath string) error {
	execPath, err := m.executablePath()
	if err != nil || strings.TrimSpace(execPath) == "" {
		return errFallbackToOpener
	}
	absExecPath, err := filepath.Abs(execPath)
	if err != nil {
		return errFallbackToOpener
	}
	installDir := filepath.Dir(absExecPath)
	if filepath.Dir(installDir) == installDir || isGoBuildTempDir(installDir) || !isDirWritable(installDir) {
		return errFallbackToOpener
	}

	absFilePath, err := filepath.Abs(filePath)
	if err != nil {
		return errFallbackToOpener
	}
	lower := strings.ToLower(absFilePath)

	updatesDir := m.updatesWorkDir()
	if strings.HasSuffix(lower, ".exe") || strings.HasSuffix(lower, ".msi") {
		m.updateInstallProgress(installPhasePreparing, 25)
		if err := os.MkdirAll(updatesDir, 0o700); err != nil {
			return fmt.Errorf("create updates work dir: %w", err)
		}
		pid := os.Getpid()
		scriptPath := filepath.Join(updatesDir, fmt.Sprintf("apply-update-%d.ps1", pid))
		logPath := filepath.Join(updatesDir, "apply-update.log")
		var psScript string
		if strings.HasSuffix(lower, ".exe") {
			psScript = buildWindowsNsisApplyScript(pid, absFilePath, installDir, absExecPath, scriptPath, logPath)
		} else {
			psScript = buildWindowsMsiApplyScript(pid, absFilePath, installDir, absExecPath, scriptPath, logPath)
		}
		m.updateInstallProgress(installPhasePreparing, 60)
		if err := writePowerShellScript(scriptPath, psScript); err != nil {
			return fmt.Errorf("write windows silent installer script: %w", err)
		}
		cmd := exec.Command(
			resolvePowerShellBinary(),
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy", "Bypass",
			"-WindowStyle", "Hidden",
			"-File", scriptPath,
		)
		m.updateInstallProgress(installPhaseRestarting, 95)
		if err := m.startDetached(cmd); err != nil {
			_ = os.Remove(scriptPath)
			return fmt.Errorf("launch windows silent installer script: %w", err)
		}
		return nil
	}

	if !strings.HasSuffix(lower, ".zip") {
		return errFallbackToOpener
	}

	m.updateInstallProgress(installPhasePreparing, 10)
	if err := os.MkdirAll(updatesDir, 0o700); err != nil {
		return fmt.Errorf("create updates work dir: %w", err)
	}
	stageDir, err := os.MkdirTemp(updatesDir, "stage-*")
	if err != nil {
		return fmt.Errorf("create staging dir: %w", err)
	}
	cleanupStage := true
	defer func() {
		if cleanupStage {
			_ = os.RemoveAll(stageDir)
		}
	}()

	m.updateInstallProgress(installPhaseExtracting, 20)
	if err := extractZipWithProgress(ctx, absFilePath, stageDir, func(frac float64) {
		m.updateInstallProgress(installPhaseExtracting, 20+frac*65)
	}); err != nil {
		return fmt.Errorf("extract windows zip update: %w", err)
	}
	m.updateInstallProgress(installPhaseVerifying, 90)
	exeName := filepath.Base(absExecPath)
	if !regularFileExists(filepath.Join(stageDir, exeName)) {
		return errFallbackToOpener
	}

	pid := os.Getpid()
	scriptPath := filepath.Join(updatesDir, fmt.Sprintf("apply-update-%d.ps1", pid))
	logPath := filepath.Join(updatesDir, "apply-update.log")
	psScript := buildWindowsApplyScript(pid, stageDir, installDir, absExecPath, scriptPath, logPath)
	if err := writePowerShellScript(scriptPath, psScript); err != nil {
		return fmt.Errorf("write windows apply script: %w", err)
	}

	m.updateInstallProgress(installPhaseRestarting, 95)
	cmd := exec.Command(
		resolvePowerShellBinary(),
		"-NoProfile",
		"-NonInteractive",
		"-ExecutionPolicy", "Bypass",
		"-WindowStyle", "Hidden",
		"-File", scriptPath,
	)
	if err := m.startDetached(cmd); err != nil {
		_ = os.Remove(scriptPath)
		return fmt.Errorf("launch windows apply script: %w", err)
	}
	cleanupStage = false
	return nil
}

const windowsApplyScriptHelpers = `function Write-UpdateLog([string]$msg) {
  try {
    $ts = (Get-Date).ToString('o')
    Add-Content -Path $logPath -Value "$ts $msg" -Encoding UTF8 -ErrorAction SilentlyContinue
  } catch {}
}

function Wait-TargetExit([int]$pidToWait) {
  for ($i = 0; $i -lt 150; $i++) {
    if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 200
  }
}

function Stop-LingeringInstallDirProcesses([string]$dir) {
  try {
    $prefix = $dir.TrimEnd('\', '/') + '\'
    $procs = Get-Process -ErrorAction SilentlyContinue | Where-Object {
      try {
        $_.Id -ne $PID -and $_.Path -and $_.Path.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)
      } catch {
        $false
      }
    }
    $stoppedPids = @()
    foreach ($p in $procs) {
      try {
        Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
        $stoppedPids += $p.Id
      } catch {}
    }
    if ($stoppedPids.Count -gt 0) {
      for ($i = 0; $i -lt 25; $i++) {
        $alive = $false
        foreach ($spid in $stoppedPids) {
          if (Get-Process -Id $spid -ErrorAction SilentlyContinue) {
            $alive = $true
            break
          }
        }
        if (-not $alive) { break }
        Start-Sleep -Milliseconds 200
      }
    }
  } catch {}
}

function Start-UpdatedApp([string]$preferredExe, [string]$dir) {
  $launchTarget = $preferredExe
  if (-not (Test-Path -LiteralPath $launchTarget)) {
    $fallbackTarget = Join-Path $dir 'botvis-desktop.exe'
    if (Test-Path -LiteralPath $fallbackTarget) {
      $launchTarget = $fallbackTarget
    }
  }
  if (Test-Path -LiteralPath $launchTarget) {
    try {
      Start-Process -FilePath $launchTarget -WorkingDirectory $dir
      Write-UpdateLog "Relaunched ${launchTarget}"
    } catch {
      Write-UpdateLog "Failed to relaunch ${launchTarget}: $($_.Exception.Message)"
    }
  } else {
    Write-UpdateLog "Relaunch target not found: ${launchTarget}"
  }
}
`

func buildWindowsNsisApplyScript(pid int, installerPath, installDir, execPath, scriptPath, logPath string) string {
	return fmt.Sprintf(`$ErrorActionPreference = 'Stop'
$targetPid = %d
$installerPath = %s
$installDir = %s
$execPath = %s
$selfScript = %s
$logPath = %s

%s
Write-UpdateLog "Starting silent NSIS update (pid=$targetPid, dir=$installDir)"
try {
  Wait-TargetExit $targetPid
  Stop-LingeringInstallDirProcesses $installDir
  Start-Sleep -Milliseconds 300

  Unblock-File -Path $installerPath -ErrorAction SilentlyContinue
  # NSIS requires /D=<abs path> unquoted as the final argument.
  # Run with /UPDATE /NORUN (without /S) so the zero-wizard single-page progress bar
  # shows real installation progress and auto-closes; Start-UpdatedApp relaunches cleanly.
  $targetInstallDir = $installDir.TrimEnd('\', '/')
  $argLine = "/UPDATE /NORUN /D=$targetInstallDir"
  $proc = Start-Process -FilePath $installerPath -ArgumentList $argLine -PassThru -Wait
  if ($proc.ExitCode -ne 0) {
    Write-UpdateLog "NSIS installer exited with code $($proc.ExitCode)"
  } else {
    Write-UpdateLog "NSIS installer completed with exit code 0"
  }
} catch {
  Write-UpdateLog "NSIS update failed: $($_.Exception.Message)"
} finally {
  Start-UpdatedApp $execPath $installDir
  Remove-Item -LiteralPath $selfScript -Force -ErrorAction SilentlyContinue
}
`,
		pid,
		psQuote(installerPath),
		psQuote(installDir),
		psQuote(execPath),
		psQuote(scriptPath),
		psQuote(logPath),
		windowsApplyScriptHelpers,
	)
}

func buildWindowsMsiApplyScript(pid int, installerPath, installDir, execPath, scriptPath, logPath string) string {
	return fmt.Sprintf(`$ErrorActionPreference = 'Stop'
$targetPid = %d
$installerPath = %s
$installDir = %s
$execPath = %s
$selfScript = %s
$logPath = %s

%s
Write-UpdateLog "Starting silent MSI update (pid=$targetPid, dir=$installDir)"
try {
  Wait-TargetExit $targetPid
  Stop-LingeringInstallDirProcesses $installDir
  Start-Sleep -Milliseconds 300

  Unblock-File -Path $installerPath -ErrorAction SilentlyContinue
  $argLine = "/i `+"`"+`"$installerPath`+"`"+`" /qn /norestart"
  $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList $argLine -PassThru -Wait
  if ($proc.ExitCode -ne 0) {
    Write-UpdateLog "Silent MSI installer exited with code $($proc.ExitCode)"
  } else {
    Write-UpdateLog "Silent MSI installer completed with exit code 0"
  }
} catch {
  Write-UpdateLog "Silent MSI update failed: $($_.Exception.Message)"
} finally {
  Start-UpdatedApp $execPath $installDir
  Remove-Item -LiteralPath $selfScript -Force -ErrorAction SilentlyContinue
}
`,
		pid,
		psQuote(installerPath),
		psQuote(installDir),
		psQuote(execPath),
		psQuote(scriptPath),
		psQuote(logPath),
		windowsApplyScriptHelpers,
	)
}

func buildWindowsApplyScript(pid int, stageDir, installDir, execPath, scriptPath, logPath string) string {
	return fmt.Sprintf(`$ErrorActionPreference = 'Stop'
$targetPid = %d
$stageDir = %s
$installDir = %s
$execPath = %s
$selfScript = %s
$logPath = %s

%s
Write-UpdateLog "Starting silent ZIP update (pid=$targetPid, dir=$installDir)"
try {
  Wait-TargetExit $targetPid
  Stop-LingeringInstallDirProcesses $installDir
  Start-Sleep -Milliseconds 300

  foreach ($managedDir in @('web', 'server')) {
    $stagedTree = Join-Path $stageDir $managedDir
    $installedTree = Join-Path $installDir $managedDir
    if ((Test-Path -LiteralPath $stagedTree) -and (Test-Path -LiteralPath $installedTree)) {
      Remove-Item -LiteralPath $installedTree -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
  Copy-Item -Path (Join-Path $stageDir '*') -Destination $installDir -Recurse -Force
  Write-UpdateLog "Silent ZIP update copied into $installDir"
} catch {
  Write-UpdateLog "Silent ZIP update failed: $($_.Exception.Message)"
} finally {
  Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
  Start-UpdatedApp $execPath $installDir
  Remove-Item -LiteralPath $selfScript -Force -ErrorAction SilentlyContinue
}
`,
		pid,
		psQuote(stageDir),
		psQuote(installDir),
		psQuote(execPath),
		psQuote(scriptPath),
		psQuote(logPath),
		windowsApplyScriptHelpers,
	)
}

func writePowerShellScript(scriptPath, content string) error {
	normalized := strings.ReplaceAll(content, "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\n", "\r\n")
	return os.WriteFile(scriptPath, []byte(utf8BOM+normalized), 0o600)
}

func resolvePowerShellBinary() string {
	if sysRoot := strings.TrimSpace(os.Getenv("SystemRoot")); sysRoot != "" {
		candidate := filepath.Join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
		if regularFileExists(candidate) {
			return candidate
		}
	}
	return "powershell.exe"
}

func isGoBuildTempDir(dir string) bool {
	normalized := strings.ToLower(filepath.ToSlash(filepath.Clean(dir)))
	return strings.Contains(normalized, "/go-build")
}

func defaultLaunchDetached(cmd *exec.Cmd) error {
	detachCommand(cmd)
	return cmd.Start()
}

func (m *Manager) startDetached(cmd *exec.Cmd) error {
	if m.launchDetached != nil {
		return m.launchDetached(cmd)
	}
	return defaultLaunchDetached(cmd)
}

func (m *Manager) selfInstallLinux(_ context.Context, filePath string) error {
	appImagePath := strings.TrimSpace(os.Getenv("APPIMAGE"))
	if appImagePath == "" || !strings.HasSuffix(strings.ToLower(filePath), ".appimage") {
		return errFallbackToOpener
	}
	if !isDirWritable(filepath.Dir(appImagePath)) {
		return errFallbackToOpener
	}

	m.updateInstallProgress(installPhasePreparing, 35)
	updatesDir := m.updatesWorkDir()
	if err := os.MkdirAll(updatesDir, 0o700); err != nil {
		return fmt.Errorf("create updates work dir: %w", err)
	}
	pid := os.Getpid()
	scriptPath := filepath.Join(updatesDir, fmt.Sprintf("apply-update-%d.sh", pid))
	script := fmt.Sprintf(`#!/bin/sh
set -eu
PID=%d
NEW_IMG=%s
TARGET_IMG=%s
SELF_SCRIPT=%s

I=0
while kill -0 "$PID" 2>/dev/null; do
  I=$((I + 1))
  if [ "$I" -ge 150 ]; then break; fi
  sleep 0.2
done

chmod +x "$NEW_IMG"
mv -f "$NEW_IMG" "$TARGET_IMG"
"$TARGET_IMG" >/dev/null 2>&1 &
rm -f "$SELF_SCRIPT"
`, pid, shellQuote(filePath), shellQuote(appImagePath), shellQuote(scriptPath))

	if err := os.WriteFile(scriptPath, []byte(script), 0o700); err != nil {
		return fmt.Errorf("write linux apply script: %w", err)
	}
	m.updateInstallProgress(installPhaseRestarting, 95)
	cmd := exec.Command("/bin/sh", scriptPath)
	if err := m.startDetached(cmd); err != nil {
		_ = os.Remove(scriptPath)
		return fmt.Errorf("launch linux apply script: %w", err)
	}
	return nil
}

func (m *Manager) runCommandWithDirProgress(
	ctx context.Context,
	cmd *exec.Cmd,
	watchDir string,
	expectedBytes int64,
	startPct float64,
	endPct float64,
) ([]byte, error) {
	type cmdResult struct {
		out []byte
		err error
	}
	done := make(chan cmdResult, 1)
	go func() {
		out, err := cmd.CombinedOutput()
		done <- cmdResult{out: out, err: err}
	}()

	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()

	lastPct := startPct
	ticks := 0
	for {
		select {
		case res := <-done:
			if res.err == nil && lastPct < endPct {
				m.updateInstallProgress(installPhaseExtracting, endPct)
			}
			return res.out, res.err
		case <-ctx.Done():
			res := <-done
			return res.out, res.err
		case <-ticker.C:
			ticks++
			var nextPct float64
			if expectedBytes > 0 {
				copied := dirSizeBytes(watchDir)
				frac := float64(copied) / float64(expectedBytes)
				if frac > 0.99 {
					frac = 0.99
				}
				if frac < 0 {
					frac = 0
				}
				nextPct = startPct + frac*(endPct-startPct)
			} else {
				// Asymptotically advance toward endPct-5 when total size is unknown.
				frac := 1 - math.Exp(-float64(ticks)/18.0)
				nextPct = startPct + frac*(endPct-5-startPct)
			}
			rounded := math.Floor(nextPct)
			if rounded > lastPct {
				lastPct = rounded
				m.updateInstallProgress(installPhaseExtracting, rounded)
			}
		}
	}
}

func dirSizeBytes(root string) int64 {
	var total int64
	_ = filepath.WalkDir(root, func(_ string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, infoErr := d.Info(); infoErr == nil {
			total += info.Size()
		}
		return nil
	})
	return total
}

func estimateZipUncompressedBytes(zipPath string) int64 {
	r, err := zip.OpenReader(zipPath)
	if err != nil {
		return 0
	}
	defer r.Close()
	var total int64
	for _, f := range r.File {
		total += int64(f.UncompressedSize64)
	}
	return total
}

func (m *Manager) updatesWorkDir() string {
	baseDir := m.stateDir
	if baseDir == "" {
		baseDir = filepath.Join(os.TempDir(), "botvis-desktop-state")
	}
	return filepath.Join(baseDir, "updates")
}

func findAppBundle(root string) (string, error) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return "", fmt.Errorf("read update directory: %w", err)
	}
	for _, entry := range entries {
		if entry.IsDir() && strings.HasSuffix(strings.ToLower(entry.Name()), ".app") {
			return filepath.Join(root, entry.Name()), nil
		}
	}
	return "", errors.New("no .app bundle found in downloaded update package")
}

func isValidDarwinAppBundle(appPath string) bool {
	if !regularFileExists(filepath.Join(appPath, "Contents", "Info.plist")) {
		return false
	}
	st, err := os.Stat(filepath.Join(appPath, "Contents", "MacOS"))
	return err == nil && st.IsDir()
}

func extractZipWithProgress(ctx context.Context, zipPath, destDir string, onProgress func(fraction float64)) error {
	r, err := zip.OpenReader(zipPath)
	if err != nil {
		return err
	}
	defer r.Close()

	var totalBytes uint64
	for _, f := range r.File {
		totalBytes += f.UncompressedSize64
	}
	var copiedBytes uint64
	lastStep := -1

	cleanDest := filepath.Clean(destDir) + string(os.PathSeparator)
	for i, f := range r.File {
		if err := ctx.Err(); err != nil {
			return err
		}
		target := filepath.Join(destDir, f.Name)
		if !strings.HasPrefix(filepath.Clean(target)+string(os.PathSeparator), cleanDest) && filepath.Clean(target) != filepath.Clean(destDir) {
			return fmt.Errorf("zip entry escapes target dir: %s", f.Name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		src, err := f.Open()
		if err != nil {
			return err
		}
		dst, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, f.Mode())
		if err != nil {
			_ = src.Close()
			return err
		}
		n, copyErr := io.Copy(dst, src)
		closeErr := dst.Close()
		_ = src.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
		if onProgress != nil {
			if n > 0 {
				copiedBytes += uint64(n)
			}
			var frac float64
			if totalBytes > 0 {
				frac = float64(copiedBytes) / float64(totalBytes)
			} else if len(r.File) > 0 {
				frac = float64(i+1) / float64(len(r.File))
			}
			if frac > 1 {
				frac = 1
			}
			step := int(frac * 50)
			if step > lastStep {
				lastStep = step
				onProgress(frac)
			}
		}
	}
	return nil
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'"
}

func psQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}
