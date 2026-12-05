package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestResolveBaseDirPrecedenceAndPaths(t *testing.T) {
	fakeHome := t.TempDir()
	base1 := filepath.Join(t.TempDir(), "t3-home")
	base2 := filepath.Join(t.TempDir(), "up-home")
	base3 := filepath.Join(t.TempDir(), "botvis-home")
	cliBase := filepath.Join(t.TempDir(), "cli-home")

	homeFn := func() (string, error) { return fakeHome, nil }
	wdFn := func() (string, error) { return t.TempDir(), nil }
	noExec := func() (string, error) { return "", nil }

	// Default falls back to <home>/.botvis.
	cfg, err := Resolve(Options{
		Getenv:        func(string) string { return "" },
		UserHomeDir:   homeFn,
		Getwd:         wdFn,
		ExecutableDir: noExec,
	})
	if err != nil {
		t.Fatalf("Resolve default failed: %v", err)
	}
	wantDefault := filepath.Join(fakeHome, ".botvis")
	if cfg.BaseDir != wantDefault || cfg.DataDir != wantDefault || cfg.BaseDirExplicit || cfg.DataDirSource != "default" {
		t.Fatalf("got BaseDir=%q DataDir=%q explicit=%v source=%q, want %q explicit=false default", cfg.BaseDir, cfg.DataDir, cfg.BaseDirExplicit, cfg.DataDirSource, wantDefault)
	}
	if cfg.DBPath != filepath.Join(wantDefault, DefaultStateDirName, DefaultDBFileName) {
		t.Fatalf("unexpected DBPath: %q", cfg.DBPath)
	}
	if cfg.VaultPath != filepath.Join(wantDefault, DefaultVaultDirName, DefaultVaultFileName) {
		t.Fatalf("unexpected VaultPath: %q", cfg.VaultPath)
	}
	if cfg.AssetsBotsDir != filepath.Join(wantDefault, DefaultAssetsDirName, "bots") {
		t.Fatalf("unexpected AssetsBotsDir: %q", cfg.AssetsBotsDir)
	}
	if cfg.AssetsMemoriesDir != filepath.Join(wantDefault, DefaultAssetsDirName, "memories") {
		t.Fatalf("unexpected AssetsMemoriesDir: %q", cfg.AssetsMemoriesDir)
	}
	if cfg.AssetsSkillsDir != filepath.Join(wantDefault, DefaultAssetsDirName, "skills") {
		t.Fatalf("unexpected AssetsSkillsDir: %q", cfg.AssetsSkillsDir)
	}
	if cfg.BackupsDir != filepath.Join(wantDefault, DefaultBackupsDirName) {
		t.Fatalf("unexpected BackupsDir: %q", cfg.BackupsDir)
	}
	if cfg.ArtifactsDir != filepath.Join(wantDefault, DefaultArtifactsDirName) {
		t.Fatalf("unexpected ArtifactsDir: %q", cfg.ArtifactsDir)
	}
	if cfg.DesktopStateDir != filepath.Join(wantDefault, DefaultDesktopStateDirName) {
		t.Fatalf("unexpected DesktopStateDir: %q", cfg.DesktopStateDir)
	}
	if !cfg.OutsideAppBundle {
		t.Fatalf("expected OutsideAppBundle=true for ~/.botvis")
	}

	// BOTVIS_DATA_DIR > BOTVIS_HOME > UPCOMPUTER_HOME > T3CODE_HOME.
	dataDirEnv := filepath.Join(t.TempDir(), "botvis-data-dir")
	envMap := map[string]string{
		"T3CODE_HOME":     base1,
		"UPCOMPUTER_HOME": base2,
		"BOTVIS_HOME":     base3,
		"BOTVIS_DATA_DIR": dataDirEnv,
	}
	cfg, err = Resolve(Options{
		Getenv:        func(k string) string { return envMap[k] },
		UserHomeDir:   homeFn,
		Getwd:         wdFn,
		ExecutableDir: noExec,
	})
	if err != nil {
		t.Fatalf("Resolve BOTVIS_DATA_DIR failed: %v", err)
	}
	if cfg.DataDir != dataDirEnv || cfg.DataDirSource != "env" {
		t.Fatalf("BOTVIS_DATA_DIR did not win: got %q source=%q", cfg.DataDir, cfg.DataDirSource)
	}

	delete(envMap, "BOTVIS_DATA_DIR")
	cfg, err = Resolve(Options{
		Getenv:        func(k string) string { return envMap[k] },
		UserHomeDir:   homeFn,
		Getwd:         wdFn,
		ExecutableDir: noExec,
	})
	if err != nil {
		t.Fatalf("Resolve env failed: %v", err)
	}
	if cfg.BaseDir != base3 || !cfg.BaseDirExplicit {
		t.Fatalf("BOTVIS_HOME did not win: got %q explicit=%v", cfg.BaseDir, cfg.BaseDirExplicit)
	}

	delete(envMap, "BOTVIS_HOME")
	cfg, err = Resolve(Options{
		Getenv:        func(k string) string { return envMap[k] },
		UserHomeDir:   homeFn,
		Getwd:         wdFn,
		ExecutableDir: noExec,
	})
	if err != nil || cfg.BaseDir != base2 {
		t.Fatalf("UPCOMPUTER_HOME did not win over T3CODE_HOME: got %q err=%v", cfg.BaseDir, err)
	}

	delete(envMap, "UPCOMPUTER_HOME")
	cfg, err = Resolve(Options{
		Getenv:        func(k string) string { return envMap[k] },
		UserHomeDir:   homeFn,
		Getwd:         wdFn,
		ExecutableDir: noExec,
	})
	if err != nil || cfg.BaseDir != base1 {
		t.Fatalf("T3CODE_HOME fallback failed: got %q err=%v", cfg.BaseDir, err)
	}

	// --data-dir overrides --base-dir and all env vars.
	cliDataDir := filepath.Join(t.TempDir(), "cli-data-dir")
	cfg, err = Resolve(Options{
		Args: []string{
			"--data-dir", cliDataDir,
			"--base-dir", cliBase,
			"--port", "4111",
			"--upstream-port", "4112",
			"--standalone",
			"--dev-url", "http://127.0.0.1:5173",
			"--headless",
		},
		Getenv:        func(k string) string { return map[string]string{"BOTVIS_DATA_DIR": dataDirEnv, "BOTVIS_HOME": base3}[k] },
		UserHomeDir:   homeFn,
		Getwd:         wdFn,
		ExecutableDir: noExec,
	})
	if err != nil {
		t.Fatalf("Resolve flags failed: %v", err)
	}
	if cfg.DataDir != cliDataDir || cfg.BaseDir != cliDataDir || cfg.DataDirSource != "cli_arg" {
		t.Fatalf("--data-dir did not override env: got %q source=%q want %q", cfg.DataDir, cfg.DataDirSource, cliDataDir)
	}
	if cfg.Port != 4111 || cfg.UpstreamPort != 4112 {
		t.Fatalf("unexpected ports: %d / %d", cfg.Port, cfg.UpstreamPort)
	}
	if !cfg.Standalone || !cfg.Headless || !cfg.NoBrowser {
		t.Fatalf("unexpected flags: standalone=%v headless=%v noBrowser=%v", cfg.Standalone, cfg.Headless, cfg.NoBrowser)
	}
	if cfg.DevURL != "http://127.0.0.1:5173" {
		t.Fatalf("unexpected DevURL: %q", cfg.DevURL)
	}
}

func TestResolveRepoRootAndEnsureDirs(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "pnpm-workspace.yaml"), []byte("packages:\n  - apps/*\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	sub := filepath.Join(root, "apps", "desktop-wails")
	if err := os.MkdirAll(sub, 0o750); err != nil {
		t.Fatal(err)
	}

	home := t.TempDir()
	base := filepath.Join(t.TempDir(), "state")

	cfg, err := Resolve(Options{
		Args:          []string{"--base-dir", base, "-psn_0_12345"},
		Getenv:        func(string) string { return "" },
		UserHomeDir:   func() (string, error) { return home, nil },
		Getwd:         func() (string, error) { return sub, nil },
		ExecutableDir: func() (string, error) { return "", nil },
	})
	if err != nil {
		t.Fatalf("Resolve failed: %v", err)
	}
	if cfg.RepoRoot != root {
		t.Fatalf("got RepoRoot=%q, want %q", cfg.RepoRoot, root)
	}
	if cfg.UpstreamEntry != filepath.Join(root, DefaultUpstreamEntryRel) {
		t.Fatalf("got UpstreamEntry=%q", cfg.UpstreamEntry)
	}
	if cfg.WebDistDir != filepath.Join(root, DefaultWebDistRel) {
		t.Fatalf("got WebDistDir=%q", cfg.WebDistDir)
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatalf("EnsureDirs failed: %v", err)
	}
	for _, dir := range []string{
		cfg.BaseDir,
		cfg.StateDir,
		cfg.AssetsDir,
		cfg.AssetsBotsDir,
		cfg.AssetsMemoriesDir,
		cfg.AssetsSkillsDir,
		cfg.VaultDir,
		cfg.ArtifactsDir,
		cfg.BackupsDir,
		cfg.DesktopStateDir,
	} {
		st, err := os.Stat(dir)
		if err != nil || !st.IsDir() {
			t.Fatalf("expected dir %q to exist: err=%v", dir, err)
		}
	}
	if st, err := os.Stat(cfg.VaultDir); err != nil || st.Mode().Perm() != 0o700 {
		t.Fatalf("expected vault dir permissions 0700, got %v err=%v", st.Mode().Perm(), err)
	}
	if _, err := os.Stat(cfg.ConfigPath); err != nil {
		t.Fatalf("expected config.json to be created at %q: %v", cfg.ConfigPath, err)
	}
}
