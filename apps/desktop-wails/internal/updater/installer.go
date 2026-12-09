package updater

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

// errFallbackToOpener signals that in-place self-update does not apply to the current
// runtime/package (e.g. dev mode outside an app bundle), so InstallUpdate should fall back
// to opening the downloaded installer with the OS default handler.
var errFallbackToOpener = errors.New("fallback to OS installer opener")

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

	var stagedApp string
	if strings.HasSuffix(lower, ".zip") {
		cmd := exec.CommandContext(ctx, "ditto", "-xk", filePath, stageDir)
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("extract zip update: %w (%s)", err, strings.TrimSpace(string(out)))
		}
		stagedApp, err = findAppBundle(stageDir)
		if err != nil {
			return err
		}
	} else {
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
		stagedApp = filepath.Join(stageDir, filepath.Base(mountedApp))
		copyCmd := exec.CommandContext(ctx, "ditto", mountedApp, stagedApp)
		if out, err := copyCmd.CombinedOutput(); err != nil {
			return fmt.Errorf("copy app from dmg: %w (%s)", err, strings.TrimSpace(string(out)))
		}
	}

	if !isValidDarwinAppBundle(stagedApp) {
		return errors.New("staged macOS update bundle is missing Contents/Info.plist or Contents/MacOS")
	}

	pid := os.Getpid()
	scriptPath := filepath.Join(updatesDir, fmt.Sprintf("apply-update-%d.sh", pid))
	backupApp := fmt.Sprintf("%s.botvis-backup-%d", targetApp, pid)
	script := buildDarwinApplyScript(pid, stagedApp, targetApp, backupApp, stageDir, scriptPath)
	if err := os.WriteFile(scriptPath, []byte(script), 0o700); err != nil {
		return fmt.Errorf("write apply script: %w", err)
	}

	cmd := exec.Command("/bin/sh", scriptPath)
	detachCommand(cmd)
	if err := cmd.Start(); err != nil {
		_ = os.Remove(scriptPath)
		return fmt.Errorf("launch apply script: %w", err)
	}
	cleanupStage = false
	return nil
}

func buildDarwinApplyScript(pid int, stagedApp, targetApp, backupApp, stageDir, scriptPath string) string {
	return fmt.Sprintf(`#!/bin/sh
set -eu
PID=%d
STAGED_APP=%s
TARGET_APP=%s
BACKUP_APP=%s
STAGE_DIR=%s
SELF_SCRIPT=%s

# Wait for the running app process to exit (up to 30 seconds).
I=0
while kill -0 "$PID" 2>/dev/null; do
  I=$((I + 1))
  if [ "$I" -ge 150 ]; then
    break
  fi
  sleep 0.2
done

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
  rm -rf "$STAGE_DIR" "$SELF_SCRIPT"
  exit 1
fi

rm -rf "$STAGE_DIR"
open -n "$TARGET_APP" >/dev/null 2>&1 || true
rm -f "$SELF_SCRIPT"
`,
		pid,
		shellQuote(stagedApp),
		shellQuote(targetApp),
		shellQuote(backupApp),
		shellQuote(stageDir),
		shellQuote(scriptPath),
	)
}

func (m *Manager) selfInstallWindows(ctx context.Context, filePath string) error {
	execPath, err := m.executablePath()
	if err != nil {
		return errFallbackToOpener
	}
	lower := strings.ToLower(filePath)
	if strings.HasSuffix(lower, ".exe") || strings.HasSuffix(lower, ".msi") {
		if err := m.openInstaller(filePath); err != nil {
			return err
		}
		return nil
	}
	if !strings.HasSuffix(lower, ".zip") {
		return errFallbackToOpener
	}

	installDir := filepath.Dir(execPath)
	if !isDirWritable(installDir) {
		return errFallbackToOpener
	}

	updatesDir := m.updatesWorkDir()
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

	if err := extractZip(ctx, filePath, stageDir); err != nil {
		return fmt.Errorf("extract windows zip update: %w", err)
	}
	exeName := filepath.Base(execPath)
	if !regularFileExists(filepath.Join(stageDir, exeName)) {
		return errFallbackToOpener
	}

	pid := os.Getpid()
	scriptPath := filepath.Join(updatesDir, fmt.Sprintf("apply-update-%d.ps1", pid))
	psScript := buildWindowsApplyScript(pid, stageDir, installDir, execPath, scriptPath)
	if err := os.WriteFile(scriptPath, []byte(psScript), 0o600); err != nil {
		return fmt.Errorf("write windows apply script: %w", err)
	}

	cmd := exec.Command("powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", scriptPath)
	detachCommand(cmd)
	if err := cmd.Start(); err != nil {
		_ = os.Remove(scriptPath)
		return fmt.Errorf("launch windows apply script: %w", err)
	}
	cleanupStage = false
	return nil
}

func buildWindowsApplyScript(pid int, stageDir, installDir, execPath, scriptPath string) string {
	return fmt.Sprintf(`$ErrorActionPreference = "Stop"
$targetPid = %d
$stageDir = %s
$installDir = %s
$execPath = %s
$selfScript = %s

for ($i = 0; $i -lt 150; $i++) {
  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 200
}

Copy-Item -Path (Join-Path $stageDir "*") -Destination $installDir -Recurse -Force
Remove-Item -Path $stageDir -Recurse -Force -ErrorAction SilentlyContinue
Start-Process -FilePath $execPath
Remove-Item -Path $selfScript -Force -ErrorAction SilentlyContinue
`,
		pid,
		psQuote(stageDir),
		psQuote(installDir),
		psQuote(execPath),
		psQuote(scriptPath),
	)
}

func (m *Manager) selfInstallLinux(_ context.Context, filePath string) error {
	appImagePath := strings.TrimSpace(os.Getenv("APPIMAGE"))
	if appImagePath == "" || !strings.HasSuffix(strings.ToLower(filePath), ".appimage") {
		return errFallbackToOpener
	}
	if !isDirWritable(filepath.Dir(appImagePath)) {
		return errFallbackToOpener
	}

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
	cmd := exec.Command("/bin/sh", scriptPath)
	detachCommand(cmd)
	if err := cmd.Start(); err != nil {
		_ = os.Remove(scriptPath)
		return fmt.Errorf("launch linux apply script: %w", err)
	}
	return nil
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

func extractZip(ctx context.Context, zipPath, destDir string) error {
	r, err := zip.OpenReader(zipPath)
	if err != nil {
		return err
	}
	defer r.Close()

	cleanDest := filepath.Clean(destDir) + string(os.PathSeparator)
	for _, f := range r.File {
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
		_, copyErr := io.Copy(dst, src)
		closeErr := dst.Close()
		_ = src.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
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

func init() {
	_ = strconv.Itoa
}
