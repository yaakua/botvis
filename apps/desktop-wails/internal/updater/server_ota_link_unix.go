//go:build !windows

package updater

import "os"

func createDirLink(linkPath, targetDir string) error {
	return os.Symlink(targetDir, linkPath)
}
