//go:build windows

package updater

import (
	"os/exec"
	"syscall"
)

// detachCommand launches the Windows update helper in its own process group with a hidden
// console (CREATE_NO_WINDOW) so it survives the app exiting without flashing a console window.
//
// Do not use DETACHED_PROCESS (0x00000008): Windows PowerShell 5.1's ConsoleHost fails console
// initialization under DETACHED_PROCESS + -WindowStyle Hidden and exits silently with code 0
// without running -File. Do not use CREATE_BREAKAWAY_FROM_JOB (0x01000000): CreateProcess fails
// with ERROR_ACCESS_DENIED when the parent runs inside a non-breakaway Job Object.
func detachCommand(cmd *exec.Cmd) {
	const createNewProcessGroup = 0x00000200
	const createNoWindow = 0x08000000
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: createNewProcessGroup | createNoWindow,
		HideWindow:    true,
	}
}
