//go:build windows

package updater

import (
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
)

// createDirLink creates an NTFS directory junction on Windows so Node ESM/CJS resolves the
// shell's bundled node_modules without requiring administrator privileges or Developer Mode.
func createDirLink(linkPath, targetDir string) error {
	cleanLink := filepath.Clean(linkPath)
	cleanTarget := filepath.Clean(targetDir)
	cmd := exec.Command("cmd.exe", "/c", "mklink", "/J", cleanLink, cleanTarget)
	detachCommand(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("create junction %q -> %q: %w (%s)", cleanLink, cleanTarget, err, strings.TrimSpace(string(out)))
	}
	return nil
}
