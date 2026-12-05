package config

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const (
	// DefaultHomeDirName is the default directory under $HOME when no override is configured.
	DefaultHomeDirName = ".botvis"

	// DefaultConfigFileName is the global user config file inside DataDir.
	DefaultConfigFileName = "config.json"

	// DefaultStateDirName is the SQLite state directory inside DataDir.
	DefaultStateDirName = "state"

	// DefaultDBFileName is the SQLite database file name inside StateDir.
	DefaultDBFileName = "botvis.db"

	// LegacyDBFileName is the v0.1 SQLite database file name inside BaseDir.
	LegacyDBFileName = "botvis-control-plane.db"

	// DefaultAssetsDirName is the human-readable knowledge assets directory inside DataDir.
	DefaultAssetsDirName = "assets"

	// DefaultVaultDirName is the encrypted secret vault directory inside DataDir (0700).
	DefaultVaultDirName = "vault"

	// DefaultVaultFileName is the encrypted secret vault file inside VaultDir (0600).
	DefaultVaultFileName = "secrets.vault.enc"

	// DefaultArtifactsDirName is the artifacts directory name inside DataDir.
	DefaultArtifactsDirName = "artifacts"

	// DefaultBackupsDirName is the automatic pre-upgrade backups directory inside DataDir.
	DefaultBackupsDirName = "backups"

	// DefaultDesktopStateDirName is the desktop shell state directory inside DataDir.
	DefaultDesktopStateDirName = "desktop-state"

	// ConfigSchemaVersion is the current config.json schema version.
	ConfigSchemaVersion = 2

	// DefaultPort is the default local HTTP/WebSocket control-plane port.
	DefaultPort = 3773

	// DefaultHost is the default loopback bind address for local desktop runs.
	DefaultHost = "127.0.0.1"

	// DefaultUpstreamEntryRel is the upstream Node server entrypoint relative to RepoRoot.
	DefaultUpstreamEntryRel = "apps/server/dist/bin.mjs"

	// DefaultWebDistRel is the built web client directory relative to RepoRoot.
	DefaultWebDistRel = "apps/web/dist"
)

// DataDirConfig is the schema-versioned metadata written to <DataDir>/config.json.
type DataDirConfig struct {
	SchemaVersion int    `json:"schemaVersion"`
	DataDir       string `json:"dataDir"`
	UpdatedAt     string `json:"updatedAt"`
}

// Options controls explicit overrides passed into Resolve.
type Options struct {
	Args          []string
	Getenv        func(string) string
	UserHomeDir   func() (string, error)
	Getwd         func() (string, error)
	ExecutableDir func() (string, error)
}

// Config holds the resolved runtime configuration for the Botvis Wails desktop and control plane.
type Config struct {
	DataDir           string
	BaseDir           string
	ConfigPath        string
	StateDir          string
	DBPath            string
	AssetsDir         string
	AssetsBotsDir     string
	AssetsMemoriesDir string
	AssetsSkillsDir   string
	VaultDir          string
	VaultPath         string
	ArtifactsDir      string
	BackupsDir        string
	DesktopStateDir   string
	RepoRoot          string
	UpstreamEntry     string
	WebDistDir        string
	Host              string
	Port              int
	UpstreamPort      int
	Standalone        bool
	DevURL            string
	Headless          bool
	LAN               bool
	NoBrowser         bool
	BaseDirExplicit   bool
	DataDirSource     string
	OutsideAppBundle  bool
}

type cliFlags struct {
	dataDir      string
	baseDir      string
	dbPath       string
	artifactsDir string
	repoRoot     string
	host         string
	port         int
	upstreamPort int
	standalone   bool
	devURL       string
	headless     bool
	lan          bool
	noBrowser    bool
	setFlags     map[string]bool
}

// Load resolves configuration using os.Args[1:], os.Getenv, os.UserHomeDir, and os.Getwd.
func Load() (Config, error) {
	return Resolve(Options{
		Args: os.Args[1:],
	})
}

// Resolve resolves configuration deterministically from CLI flags, environment variables, and defaults.
func Resolve(opts Options) (Config, error) {
	getenv := opts.Getenv
	if getenv == nil {
		getenv = os.Getenv
	}
	homeFn := opts.UserHomeDir
	if homeFn == nil {
		homeFn = os.UserHomeDir
	}
	wdFn := opts.Getwd
	if wdFn == nil {
		wdFn = os.Getwd
	}
	execDirFn := opts.ExecutableDir
	if execDirFn == nil {
		execDirFn = defaultExecutableDir
	}

	flags, err := parseCLIFlags(opts.Args)
	if err != nil {
		return Config{}, err
	}

	homeDir, err := homeFn()
	if err != nil {
		return Config{}, fmt.Errorf("resolve user home dir: %w", err)
	}

	baseDir, baseExplicit, dataDirSource, err := resolveBaseDir(flags, getenv, homeDir)
	if err != nil {
		return Config{}, err
	}

	stateDir := filepath.Join(baseDir, DefaultStateDirName)
	configPath := filepath.Join(baseDir, DefaultConfigFileName)
	assetsDir := filepath.Join(baseDir, DefaultAssetsDirName)
	assetsBotsDir := filepath.Join(assetsDir, "bots")
	assetsMemoriesDir := filepath.Join(assetsDir, "memories")
	assetsSkillsDir := filepath.Join(assetsDir, "skills")
	vaultDir := filepath.Join(baseDir, DefaultVaultDirName)
	vaultPath := filepath.Join(vaultDir, DefaultVaultFileName)
	backupsDir := filepath.Join(baseDir, DefaultBackupsDirName)

	dbPath := resolvePathOverride(
		firstNonEmpty(
			flagValue(flags, "db-path", flags.dbPath),
			firstEnv(getenv, "BOTVIS_DB_PATH"),
		),
		filepath.Join(stateDir, DefaultDBFileName),
		homeDir,
	)

	artifactsDir := resolvePathOverride(
		firstNonEmpty(
			flagValue(flags, "artifacts-dir", flags.artifactsDir),
			firstEnv(getenv, "BOTVIS_ARTIFACT_DIR", "BOTVIS_ARTIFACTS_DIR"),
		),
		filepath.Join(baseDir, DefaultArtifactsDirName),
		homeDir,
	)

	desktopStateDir := resolvePathOverride(
		firstEnv(getenv, "BOTVIS_DESKTOP_STATE_DIR"),
		filepath.Join(baseDir, DefaultDesktopStateDirName),
		homeDir,
	)

	wd, err := wdFn()
	if err != nil {
		wd = ""
	}
	execDir, err := execDirFn()
	if err != nil {
		execDir = ""
	}

	outsideBundle := isOutsideAppBundle(baseDir, execDir)

	repoRoot := resolveRepoRoot(
		firstNonEmpty(
			flagValue(flags, "repo-root", flags.repoRoot),
			firstEnv(getenv, "BOTVIS_REPO_ROOT"),
		),
		wd,
		execDir,
		homeDir,
	)

	upstreamEntry := resolveWithBase(
		firstEnv(getenv, "BOTVIS_UPSTREAM_ENTRY"),
		repoRoot,
		DefaultUpstreamEntryRel,
		homeDir,
	)

	webDistDir := resolveWithBase(
		firstEnv(getenv, "BOTVIS_WEB_DIST", "BOTVIS_STATIC_DIR"),
		repoRoot,
		DefaultWebDistRel,
		homeDir,
	)

	lan := resolveBool(flags, "lan", flags.lan, getenv, "BOTVIS_LAN", "UPCOMPUTER_LAN", "T3CODE_LAN")
	host := firstNonEmpty(
		flagValue(flags, "host", flags.host),
		firstEnv(getenv, "BOTVIS_HOST", "UPCOMPUTER_HOST", "T3CODE_HOST"),
	)
	if host == "" {
		if lan {
			host = "0.0.0.0"
		} else {
			host = DefaultHost
		}
	}

	port, err := resolveInt(
		flags,
		"port",
		flags.port,
		DefaultPort,
		getenv,
		"BOTVIS_PORT",
		"UPCOMPUTER_PORT",
		"T3CODE_PORT",
	)
	if err != nil {
		return Config{}, fmt.Errorf("invalid port: %w", err)
	}

	upstreamPort, err := resolveInt(
		flags,
		"upstream-port",
		flags.upstreamPort,
		0,
		getenv,
		"BOTVIS_UPSTREAM_PORT",
	)
	if err != nil {
		return Config{}, fmt.Errorf("invalid upstream port: %w", err)
	}

	standalone := resolveBool(flags, "standalone", flags.standalone, getenv, "BOTVIS_STANDALONE")
	headless := resolveBool(flags, "headless", flags.headless, getenv, "BOTVIS_HEADLESS")
	noBrowser := resolveBool(flags, "no-browser", flags.noBrowser, getenv, "BOTVIS_NO_BROWSER", "UPCOMPUTER_NO_BROWSER", "T3CODE_NO_BROWSER")
	if headless {
		noBrowser = true
	}

	devURL := firstNonEmpty(
		flagValue(flags, "dev-url", flags.devURL),
		firstEnv(getenv, "BOTVIS_DEV_URL", "VITE_DEV_SERVER_URL"),
	)

	return Config{
		DataDir:           baseDir,
		BaseDir:           baseDir,
		ConfigPath:        configPath,
		StateDir:          stateDir,
		DBPath:            dbPath,
		AssetsDir:         assetsDir,
		AssetsBotsDir:     assetsBotsDir,
		AssetsMemoriesDir: assetsMemoriesDir,
		AssetsSkillsDir:   assetsSkillsDir,
		VaultDir:          vaultDir,
		VaultPath:         vaultPath,
		ArtifactsDir:      artifactsDir,
		BackupsDir:        backupsDir,
		DesktopStateDir:   desktopStateDir,
		RepoRoot:          repoRoot,
		UpstreamEntry:     upstreamEntry,
		WebDistDir:        webDistDir,
		Host:              host,
		Port:              port,
		UpstreamPort:      upstreamPort,
		Standalone:        standalone,
		DevURL:            devURL,
		Headless:          headless,
		LAN:               lan,
		NoBrowser:         noBrowser,
		BaseDirExplicit:   baseExplicit,
		DataDirSource:     dataDirSource,
		OutsideAppBundle:  outsideBundle,
	}, nil
}

// EffectiveDataDir returns DataDir if set, falling back to BaseDir.
func (c Config) EffectiveDataDir() string {
	if strings.TrimSpace(c.DataDir) != "" {
		return c.DataDir
	}
	return c.BaseDir
}

// FillDerivedPaths populates structured external data subdirectories when a Config is constructed
// directly in tests or callers with only BaseDir/DataDir set.
func (c *Config) FillDerivedPaths() {
	root := c.EffectiveDataDir()
	if root == "" {
		return
	}
	c.DataDir = root
	c.BaseDir = root
	if c.ConfigPath == "" {
		c.ConfigPath = filepath.Join(root, DefaultConfigFileName)
	}
	if c.StateDir == "" {
		c.StateDir = filepath.Join(root, DefaultStateDirName)
	}
	if c.DBPath == "" {
		c.DBPath = filepath.Join(c.StateDir, DefaultDBFileName)
	}
	if c.AssetsDir == "" {
		c.AssetsDir = filepath.Join(root, DefaultAssetsDirName)
	}
	if c.AssetsBotsDir == "" {
		c.AssetsBotsDir = filepath.Join(c.AssetsDir, "bots")
	}
	if c.AssetsMemoriesDir == "" {
		c.AssetsMemoriesDir = filepath.Join(c.AssetsDir, "memories")
	}
	if c.AssetsSkillsDir == "" {
		c.AssetsSkillsDir = filepath.Join(c.AssetsDir, "skills")
	}
	if c.VaultDir == "" {
		c.VaultDir = filepath.Join(root, DefaultVaultDirName)
	}
	if c.VaultPath == "" {
		c.VaultPath = filepath.Join(c.VaultDir, DefaultVaultFileName)
	}
	if c.ArtifactsDir == "" {
		c.ArtifactsDir = filepath.Join(root, DefaultArtifactsDirName)
	}
	if c.BackupsDir == "" {
		c.BackupsDir = filepath.Join(root, DefaultBackupsDirName)
	}
	if c.DesktopStateDir == "" {
		c.DesktopStateDir = filepath.Join(root, DefaultDesktopStateDirName)
	}
	if c.DataDirSource == "" {
		if c.BaseDirExplicit {
			c.DataDirSource = "env"
		} else {
			c.DataDirSource = "default"
		}
	}
}

// EnsureDirs creates the structured external data directory layout, sets 0700 on vault/,
// and initializes config.json if absent.
func (c Config) EnsureDirs() error {
	c.FillDerivedPaths()
	dirs := []string{
		c.DataDir,
		c.StateDir,
		c.AssetsDir,
		c.AssetsBotsDir,
		c.AssetsMemoriesDir,
		c.AssetsSkillsDir,
		c.VaultDir,
		c.ArtifactsDir,
		c.BackupsDir,
		c.DesktopStateDir,
	}
	if c.DBPath != "" && c.DBPath != ":memory:" {
		dirs = append(dirs, filepath.Dir(c.DBPath))
	}
	for _, dir := range dirs {
		if dir == "" {
			continue
		}
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("create directory %q: %w", dir, err)
		}
	}
	if c.VaultDir != "" {
		_ = os.Chmod(c.VaultDir, 0o700)
	}
	if c.ConfigPath != "" {
		if _, err := os.Stat(c.ConfigPath); errors.Is(err, os.ErrNotExist) {
			raw, marshalErr := json.MarshalIndent(DataDirConfig{
				SchemaVersion: ConfigSchemaVersion,
				DataDir:       c.DataDir,
				UpdatedAt:     time.Now().UTC().Format(time.RFC3339Nano),
			}, "", "  ")
			if marshalErr == nil {
				_ = os.WriteFile(c.ConfigPath, append(raw, '\n'), 0o600)
			}
		}
	}
	return nil
}

func parseCLIFlags(args []string) (cliFlags, error) {
	var parsed cliFlags
	fs := flag.NewFlagSet("botvis", flag.ContinueOnError)
	fs.StringVar(&parsed.dataDir, "data-dir", "", "External user data directory (outside app bundle)")
	fs.StringVar(&parsed.baseDir, "base-dir", "", "Base data directory (alias for --data-dir)")
	fs.StringVar(&parsed.baseDir, "home-dir", "", "Alias for --data-dir")
	fs.StringVar(&parsed.dbPath, "db-path", "", "Control plane SQLite database path")
	fs.StringVar(&parsed.artifactsDir, "artifacts-dir", "", "Artifacts directory")
	fs.StringVar(&parsed.repoRoot, "repo-root", "", "Repository root directory")
	fs.StringVar(&parsed.host, "host", "", "HTTP bind host")
	fs.IntVar(&parsed.port, "port", DefaultPort, "HTTP bind port")
	fs.IntVar(&parsed.upstreamPort, "upstream-port", 0, "Upstream Node server port (0 = auto)")
	fs.BoolVar(&parsed.standalone, "standalone", false, "Run in standalone Go control-plane mode without Node upstream")
	fs.StringVar(&parsed.devURL, "dev-url", "", "Frontend Vite dev server URL")
	fs.BoolVar(&parsed.headless, "headless", false, "Run without creating a desktop window")
	fs.BoolVar(&parsed.lan, "lan", false, "Listen on 0.0.0.0 for LAN/Tailnet access")
	fs.BoolVar(&parsed.noBrowser, "no-browser", false, "Do not open browser automatically")

	// Ignore unknown flags gracefully only? No, return explicit parse error unless empty.
	// Filter unknown flags if Wails/macOS passes -psn_* launch arguments.
	filtered := filterPlatformArgs(args)
	if err := fs.Parse(filtered); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return parsed, err
		}
		return parsed, fmt.Errorf("parse flags: %w", err)
	}

	parsed.setFlags = make(map[string]bool)
	fs.Visit(func(f *flag.Flag) {
		parsed.setFlags[f.Name] = true
	})
	return parsed, nil
}

func filterPlatformArgs(args []string) []string {
	if len(args) == 0 {
		return nil
	}
	out := make([]string, 0, len(args))
	for _, a := range args {
		// macOS Finder/LaunchServices appends -psn_0_xxxxx on GUI app launch.
		if strings.HasPrefix(a, "-psn_") {
			continue
		}
		out = append(out, a)
	}
	return out
}

func resolveBaseDir(flags cliFlags, getenv func(string) string, homeDir string) (string, bool, string, error) {
	if flags.setFlags["data-dir"] {
		val := strings.TrimSpace(flags.dataDir)
		if val != "" {
			abs, err := expandAndAbs(val, homeDir)
			return abs, true, "cli_arg", err
		}
	}
	if flags.setFlags["base-dir"] || flags.setFlags["home-dir"] {
		val := strings.TrimSpace(flags.baseDir)
		if val != "" {
			abs, err := expandAndAbs(val, homeDir)
			return abs, true, "cli_arg", err
		}
	}
	if envVal := firstEnv(getenv, "BOTVIS_DATA_DIR", "BOTVIS_HOME", "BOTVIS_HOME_DIR", "UPCOMPUTER_HOME", "T3CODE_HOME"); envVal != "" {
		abs, err := expandAndAbs(envVal, homeDir)
		return abs, true, "env", err
	}
	if runtime.GOOS == "windows" {
		if localAppData := strings.TrimSpace(getenv("LOCALAPPDATA")); localAppData != "" {
			return filepath.Join(localAppData, "Botvis"), false, "default", nil
		}
	}
	return filepath.Join(homeDir, DefaultHomeDirName), false, "default", nil
}

func isOutsideAppBundle(dataDir string, execDir string) bool {
	cleanData := filepath.Clean(dataDir)
	if strings.Contains(cleanData, ".app"+string(filepath.Separator)) || strings.HasSuffix(cleanData, ".app") {
		return false
	}
	if strings.TrimSpace(execDir) == "" {
		return true
	}
	cleanExec := filepath.Clean(execDir)
	if idx := strings.Index(cleanExec, ".app"); idx > 0 {
		bundleRoot := cleanExec[:idx+4]
		if cleanData == bundleRoot || strings.HasPrefix(cleanData, bundleRoot+string(filepath.Separator)) {
			return false
		}
	}
	return true
}

func resolveRepoRoot(explicit string, wd string, execDir string, homeDir string) string {
	if explicit != "" {
		if abs, err := expandAndAbs(explicit, homeDir); err == nil {
			return abs
		}
		return explicit
	}
	for _, start := range []string{wd, execDir} {
		if found := findRepoRootFrom(start); found != "" {
			return found
		}
	}
	if wd != "" {
		if abs, err := filepath.Abs(wd); err == nil {
			return abs
		}
		return wd
	}
	return ""
}

func findRepoRootFrom(start string) string {
	start = strings.TrimSpace(start)
	if start == "" {
		return ""
	}
	cur, err := filepath.Abs(start)
	if err != nil {
		return ""
	}
	for {
		if hasRepoMarkers(cur) {
			return cur
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return ""
		}
		cur = parent
	}
}

func hasRepoMarkers(dir string) bool {
	if fileExists(filepath.Join(dir, "pnpm-workspace.yaml")) {
		return true
	}
	if dirExists(filepath.Join(dir, ".git")) &&
		(fileExists(filepath.Join(dir, DefaultUpstreamEntryRel)) || dirExists(filepath.Join(dir, "apps", "server"))) {
		return true
	}
	return false
}

func resolveWithBase(explicit string, repoRoot string, rel string, homeDir string) string {
	if explicit != "" {
		if abs, err := expandAndAbs(explicit, homeDir); err == nil {
			return abs
		}
		return explicit
	}
	if repoRoot != "" {
		return filepath.Join(repoRoot, rel)
	}
	return rel
}

func resolvePathOverride(explicit string, fallback string, homeDir string) string {
	if explicit == "" {
		return fallback
	}
	if explicit == ":memory:" {
		return ":memory:"
	}
	if abs, err := expandAndAbs(explicit, homeDir); err == nil {
		return abs
	}
	return explicit
}

func expandAndAbs(p string, homeDir string) (string, error) {
	p = strings.TrimSpace(p)
	if p == "~" {
		p = homeDir
	} else if strings.HasPrefix(p, "~/") || strings.HasPrefix(p, "~\\") {
		p = filepath.Join(homeDir, p[2:])
	}
	return filepath.Abs(p)
}

func flagValue(flags cliFlags, name string, val string) string {
	if flags.setFlags[name] {
		return strings.TrimSpace(val)
	}
	if name == "base-dir" && flags.setFlags["home-dir"] {
		return strings.TrimSpace(val)
	}
	return ""
}

func firstEnv(getenv func(string) string, keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(getenv(k)); v != "" {
			return v
		}
	}
	return ""
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

func resolveBool(flags cliFlags, name string, flagVal bool, getenv func(string) string, envKeys ...string) bool {
	if flags.setFlags[name] {
		return flagVal
	}
	if raw := firstEnv(getenv, envKeys...); raw != "" {
		b, err := strconv.ParseBool(strings.ToLower(raw))
		if err == nil {
			return b
		}
		return raw == "1" || strings.EqualFold(raw, "yes")
	}
	return false
}

func resolveInt(flags cliFlags, name string, flagVal int, defaultVal int, getenv func(string) string, envKeys ...string) (int, error) {
	if flags.setFlags[name] {
		if flagVal < 0 || flagVal > 65535 {
			return 0, fmt.Errorf("port %d out of range [0, 65535]", flagVal)
		}
		return flagVal, nil
	}
	if raw := firstEnv(getenv, envKeys...); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil {
			return 0, err
		}
		if n < 0 || n > 65535 {
			return 0, fmt.Errorf("port %d out of range [0, 65535]", n)
		}
		return n, nil
	}
	return defaultVal, nil
}

func defaultExecutableDir() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.Dir(exe), nil
}

func fileExists(path string) bool {
	st, err := os.Stat(path)
	return err == nil && !st.IsDir()
}

func dirExists(path string) bool {
	st, err := os.Stat(path)
	return err == nil && st.IsDir()
}
