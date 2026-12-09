//go:build windows

package upstream

import (
	"os/exec"
	"syscall"
)

// configureChildProcess hides the console window when botvis-desktop.exe (-H windowsgui)
// spawns the bundled node.exe upstream server on Windows.
func configureChildProcess(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
}
