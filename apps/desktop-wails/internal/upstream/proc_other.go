//go:build !windows

package upstream

import "os/exec"

func configureChildProcess(_ *exec.Cmd) {}
