package discovery

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

const (
	// MaxMetadataBytes enforces a strict 64 KiB cap per whitelisted config file read.
	MaxMetadataBytes = 64 * 1024

	// MaxScanDepth bounds directory traversal to at most 3 levels below the root group.
	MaxScanDepth = 3

	// MaxLogoThumbnailBytes limits cached logo thumbnail artifacts to 2 MiB.
	MaxLogoThumbnailBytes = 2 * 1024 * 1024

	gitCommandTimeout = 1500 * time.Millisecond
)

// DefaultExcludedDirectories matches packages/botvis-discovery/src/discovery.ts.
var DefaultExcludedDirectories = []string{
	".git",
	"node_modules",
	"vendor",
	"dist",
	"build",
	".next",
	".turbo",
	".cache",
	"Pods",
	"target",
	".venv",
	"venv",
	"__pycache__",
	".idea",
	".vscode",
	"DerivedData",
	".dart_tool",
	"coverage",
	".gradle",
	"out",
	".nuxt",
	".svelte-kit",
	".output",
	".terraform",
	".pnpm-store",
	".yarn",
	"bower_components",
	".ssh",
	".gnupg",
	".aws",
}

var configFileWhitelist = map[string]struct{}{
	"package.json":          {},
	"app.json":              {},
	"expo.json":             {},
	"pyproject.toml":        {},
	"requirements.txt":      {},
	"Pipfile":               {},
	"Cargo.toml":            {},
	"go.mod":                {},
	"pubspec.yaml":          {},
	"pom.xml":               {},
	"build.gradle":          {},
	"build.gradle.kts":      {},
	"settings.gradle":       {},
	"settings.gradle.kts":   {},
	"composer.json":         {},
	"Gemfile":               {},
	"mix.exs":               {},
	"wails.json":            {},
	"tauri.conf.json":       {},
	"angular.json":          {},
	"nest-cli.json":         {},
	"wrangler.toml":         {},
	"wrangler.json":         {},
	"wrangler.jsonc":        {},
	"deno.json":             {},
	"deno.jsonc":            {},
	"bunfig.toml":           {},
	"capacitor.config.json": {},
	"capacitor.config.ts":   {},
	"ionic.config.json":     {},
	"project.config.json":   {},
	"CMakeLists.txt":        {},
	"tsconfig.json":         {},
	"Dockerfile":            {},
	"Package.swift":         {},
	"Podfile":               {},
	"Info.plist":            {},
	"README.md":             {},
	"readme.md":             {},
	"Readme.md":             {},
	"Chart.yaml":            {},
	"kustomization.yaml":    {},
	"kustomization.yml":     {},
	"docker-compose.yml":    {},
	"docker-compose.yaml":   {},
	"compose.yml":           {},
	"compose.yaml":          {},
	"pnpm-workspace.yaml":   {},
	"turbo.json":            {},
	"nx.json":               {},
	"lerna.json":            {},
	"electron-builder.json": {},
	"electron-builder.yml":  {},
	"electron-builder.yaml": {},
}

var imageExtensions = map[string]struct{}{
	".svg":  {},
	".png":  {},
	".ico":  {},
	".webp": {},
	".jpg":  {},
	".jpeg": {},
	".icns": {},
}

var (
	logoBasenameRe      = regexp.MustCompile(`(?i)^(logo|icon|favicon|app-?icon|apple-touch-icon)(\.[^.]+)?$`)
	webFaviconRe        = regexp.MustCompile(`(?i)^(favicon|apple-touch-icon(?:-precomposed)?)\.(svg|png|ico|webp)$`)
	webAssetIconRe      = regexp.MustCompile(`(?i)^(logo|icon|app-?icon)\.(svg|png|ico|webp|jpg|jpeg)$`)
	playstoreIconRe     = regexp.MustCompile(`(?i)^ic_launcher-playstore\.(png|webp)$`)
	androidMainIconRe   = regexp.MustCompile(`(?i)^ic_launcher\.(png|webp|svg)$`)
	androidRoundIconRe  = regexp.MustCompile(`(?i)^ic_launcher_round\.(png|webp|svg)$`)
	androidNamedIconRe  = regexp.MustCompile(`(?i)^(app_icon|icon|logo)\.(png|webp|svg)$`)
	androidFgIconRe     = regexp.MustCompile(`(?i)^ic_launcher_foreground\.(png|webp|svg)$`)
	appleDimPairRe      = regexp.MustCompile(`(?i)(?:^|[^0-9])(\d{2,4})x(\d{2,4})(?:[^0-9]|$)`)
	appleDimSingleRe    = regexp.MustCompile(`(?i)[-_](\d{2,4})(?:@|\.)`)
	flutterIconPathRe   = regexp.MustCompile(`(?m)image_path\s*:\s*["']?([^\s"']+)`)
	pyFastAPIRe         = regexp.MustCompile(`(?i)\bfastapi\b`)
	pyFlaskRe           = regexp.MustCompile(`(?i)\bflask\b`)
	pyDjangoRe          = regexp.MustCompile(`(?i)\bdjango\b`)
	pyStreamlitRe       = regexp.MustCompile(`(?i)\bstreamlit\b`)
	pyGradioRe          = regexp.MustCompile(`(?i)\bgradio\b`)
	pyPytorchRe         = regexp.MustCompile(`(?i)\b(?:pytorch|torch)\b`)
	jvmSpringBootRe     = regexp.MustCompile(`(?i)spring-boot|org\.springframework\.boot`)
	jvmQuarkusRe        = regexp.MustCompile(`(?i)io\.quarkus`)
	jvmMicronautRe      = regexp.MustCompile(`(?i)io\.micronaut`)
	jvmKotlinRe         = regexp.MustCompile(`(?i)org\.jetbrains\.kotlin|\bkotlin\b`)
	jvmAndroidPluginRe  = regexp.MustCompile(`(?i)com\.android\.(?:application|library)`)
	rustTauriRe         = regexp.MustCompile(`(?i)\btauri\b`)
	rustAxumRe          = regexp.MustCompile(`(?i)\baxum\b`)
	rustActixRe         = regexp.MustCompile(`(?i)\bactix-web\b`)
	rustRocketRe        = regexp.MustCompile(`(?i)\brocket\b`)
	rubyRailsRe         = regexp.MustCompile(`(?i)\brails\b`)
	elixirPhoenixRe     = regexp.MustCompile(`(?i):phoenix\b`)
	plistIconRe         = regexp.MustCompile(`(?i)<key>CFBundleIconFile</key>\s*<string>([^<]+)</string>`)
	mdImageRe           = regexp.MustCompile(`!\[[^\]]*\]\(([^)\s]+)\)`)
	htmlImageRe         = regexp.MustCompile(`(?i)<img[^>]+src=["']([^"']+)["']`)
)

var androidDensityDirs = []string{
	"mipmap-xxxhdpi",
	"mipmap-xxhdpi",
	"mipmap-xhdpi",
	"mipmap-hdpi",
	"mipmap-mdpi",
	"drawable-xxxhdpi",
	"drawable-xxhdpi",
	"drawable-xhdpi",
	"drawable",
}

// ScanOptions customizes a directory scan (primarily used internally and by tests).
type ScanOptions struct {
	MaxDepth         int
	MaxMetadataBytes int
	Checkpoint       *domain.ScanCheckpoint
	OnCheckpoint     func(domain.ScanCheckpoint)
	ExistingProjects []domain.ProjectInstance
	Artifacts        *store.ArtifactStore
	OnVisitDir       func(string)
}

// ScanOutput returns the raw traversal result prior to registry persistence.
type ScanOutput struct {
	Candidates           []domain.ProjectCandidate
	MissingProjectIDs    []string
	Checkpoint           domain.ScanCheckpoint
	ProcessedDirectories int
	Cancelled            bool
	Errors               []domain.ScanErrorEntry
}

// IsWhitelistedConfig reports whether fileName is permitted for bounded metadata reading.
func IsWhitelistedConfig(fileName string) bool {
	if _, ok := configFileWhitelist[fileName]; ok {
		return true
	}
	if strings.HasSuffix(fileName, ".tf") && !strings.ContainsAny(fileName, `/\`) {
		return true
	}
	return false
}

// PathInside returns true iff target is equal to or strictly inside root.
func PathInside(root, target string) bool {
	cleanRoot := filepath.Clean(root)
	cleanTarget := filepath.Clean(target)
	if cleanRoot == cleanTarget {
		return true
	}
	rel, err := filepath.Rel(cleanRoot, cleanTarget)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

// BoundedReadConfig reads at most maxBytes (defaulting to MaxMetadataBytes = 64 KiB) of a whitelisted
// configuration file inside dirPath after verifying symlink containment.
func BoundedReadConfig(dirPath, fileName string, maxBytes int) ([]byte, error) {
	if !IsWhitelistedConfig(fileName) {
		return nil, domain.NewValidationError("file %q is not in config whitelist", fileName)
	}
	if maxBytes <= 0 || maxBytes > MaxMetadataBytes {
		maxBytes = MaxMetadataBytes
	}

	resolvedDir, err := filepath.EvalSymlinks(dirPath)
	if err != nil {
		return nil, err
	}
	fullPath := filepath.Join(resolvedDir, fileName)
	if !PathInside(resolvedDir, fullPath) {
		return nil, domain.NewValidationError("config path escapes directory: %q", fileName)
	}
	resolvedFile, err := filepath.EvalSymlinks(fullPath)
	if err != nil {
		return nil, err
	}
	if !PathInside(resolvedDir, resolvedFile) {
		return nil, domain.NewValidationError("config symlink escapes directory: %q", fileName)
	}

	f, err := os.Open(resolvedFile)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	data, err := io.ReadAll(io.LimitReader(f, int64(maxBytes)))
	if err != nil {
		return nil, err
	}
	return data, nil
}

type dirMetadata struct {
	path        string
	entries     []dirEntryMeta
	files       map[string]struct{}
	directories map[string]struct{}
}

type dirEntryMeta struct {
	name string
	kind string // "file", "directory", "symlink"
}

type gitMetadata struct {
	topLevel      *string
	commonDir     *string
	remoteURL     *string
	defaultBranch *string
	headRef       *string
}

type detectedProject struct {
	evidence    []domain.DetectionEvidence
	kind        string
	tags        []string
	isMonorepo  bool
	fingerprint string
	git         gitMetadata
	logos       []domain.LogoCandidate
	packageName *string
}

func scanDirectoryTree(ctx context.Context, group domain.ProjectRootGroup, opts ScanOptions) ScanOutput {
	maxDepth := group.MaxDepth
	if opts.MaxDepth > 0 {
		maxDepth = opts.MaxDepth
	}
	if maxDepth <= 0 {
		maxDepth = MaxScanDepth
	}
	if maxDepth > MaxScanDepth {
		maxDepth = MaxScanDepth
	}

	maxBytes := opts.MaxMetadataBytes
	if maxBytes <= 0 || maxBytes > MaxMetadataBytes {
		maxBytes = MaxMetadataBytes
	}

	absRoot, err := filepath.Abs(group.Path)
	if err != nil {
		absRoot = filepath.Clean(group.Path)
	}
	rootReal, err := filepath.EvalSymlinks(absRoot)
	if err != nil {
		rootReal = absRoot
	}

	excluded := make(map[string]struct{}, len(DefaultExcludedDirectories)+len(group.ExcludePatterns))
	for _, pat := range DefaultExcludedDirectories {
		excluded[pat] = struct{}{}
	}
	for _, pat := range group.ExcludePatterns {
		if strings.TrimSpace(pat) != "" {
			excluded[pat] = struct{}{}
		}
	}

	var errs []domain.ScanErrorEntry
	var queue []domain.ScanQueueEntry
	processedDirs := 0
	var lastCandID *string

	if opts.Checkpoint != nil {
		errs = append(errs, opts.Checkpoint.Errors...)
		processedDirs = opts.Checkpoint.ProcessedDirectories
		lastCandID = opts.Checkpoint.LastCandidateID
		if len(opts.Checkpoint.Queue) > 0 {
			queue = append(queue, opts.Checkpoint.Queue...)
		}
	}
	if len(queue) == 0 && (opts.Checkpoint == nil || processedDirs == 0) {
		queue = []domain.ScanQueueEntry{{Path: rootReal, Depth: 0}}
	}

	existingByPath := make(map[string]domain.ProjectInstance, len(opts.ExistingProjects))
	for _, proj := range opts.ExistingProjects {
		existingByPath[filepath.Clean(proj.RealPath)] = proj
	}

	visited := make(map[string]struct{})
	seenProjectPaths := make(map[string]struct{})
	candidates := []domain.ProjectCandidate{}
	cancelled := false

	emitCheckpoint := func(status string, cursor *string) domain.ScanCheckpoint {
		qCopy := make([]domain.ScanQueueEntry, len(queue))
		copy(qCopy, queue)
		errCopy := make([]domain.ScanErrorEntry, len(errs))
		copy(errCopy, errs)
		cp := domain.ScanCheckpoint{
			RootGroupID:          group.ID,
			Status:               status,
			Cursor:               cursor,
			Queue:                qCopy,
			ProcessedDirectories: processedDirs,
			LastCandidateID:      lastCandID,
			Errors:               errCopy,
			UpdatedAt:            nowISO(),
		}
		if opts.OnCheckpoint != nil {
			opts.OnCheckpoint(cp)
		}
		return cp
	}

	for len(queue) > 0 {
		if ctx.Err() != nil {
			cancelled = true
			break
		}

		item := queue[0]
		queue = queue[1:]
		if item.Depth > maxDepth {
			continue
		}

		realPath, err := filepath.EvalSymlinks(item.Path)
		if err != nil {
			errs = append(errs, domain.ScanErrorEntry{Path: item.Path, Message: err.Error()})
			continue
		}
		realPath = filepath.Clean(realPath)

		info, statErr := os.Stat(realPath)
		if statErr != nil || !info.IsDir() {
			msg := "not a directory"
			if statErr != nil {
				msg = statErr.Error()
			}
			errs = append(errs, domain.ScanErrorEntry{Path: realPath, Message: msg})
			continue
		}

		if !PathInside(rootReal, realPath) {
			continue
		}
		if _, seen := visited[realPath]; seen {
			continue
		}
		visited[realPath] = struct{}{}

		meta, err := readDirectoryMetadata(realPath)
		if err != nil {
			errs = append(errs, domain.ScanErrorEntry{Path: realPath, Message: err.Error()})
			continue
		}

		processedDirs++
		if opts.OnVisitDir != nil {
			opts.OnVisitDir(realPath)
		}

		var existingUserLogo *string
		var existingProjID string
		if existing, ok := existingByPath[realPath]; ok {
			existingUserLogo = existing.UserLogoRef
			existingProjID = existing.ID
		}

		detected := detectDirectory(ctx, realPath, meta, existingUserLogo, maxBytes)
		hasSignals := false
		hasGit := false
		for _, ev := range detected.evidence {
			if ev.Signal != "invalid-package" {
				hasSignals = true
			}
			if ev.Signal == "git" || ev.Signal == "git-worktree" {
				hasGit = true
			}
		}

		isRoot := realPath == rootReal
		if hasSignals && !isRoot && matchesIncludePatterns(rootReal, realPath, group.IncludePatterns) {
			seenProjectPaths[realPath] = struct{}{}

			var totalWeight float64
			for _, ev := range detected.evidence {
				totalWeight += ev.Weight
			}
			confidence := math.Min(1, math.Round((totalWeight/1.5)*100)/100)

			candKind := "project"
			if detected.isMonorepo {
				candKind = "container"
			} else if detected.kind == "unknown" {
				candKind = "unknown"
			}

			var autoLogo *string
			for i := range detected.logos {
				if detected.logos[i].Source != "user" {
					p := detected.logos[i].Path
					autoLogo = &p
					break
				}
			}

			if opts.Artifacts != nil && autoLogo != nil && !isRemoteURL(*autoLogo) {
				projIDForLogo := existingProjID
				if projIDForLogo == "" {
					projIDForLogo = stableID("project", group.HostID+":"+realPath)
				}
				if artID := cacheLogoThumbnail(ctx, opts.Artifacts, *autoLogo, projIDForLogo); artID != nil {
					for i := range detected.logos {
						if detected.logos[i].Path == *autoLogo {
							detected.logos[i].ArtifactID = artID
							break
						}
					}
				}
			}

			reviewState := "pending"
			if confidence >= 0.8 && (hasGit || confidence >= 0.9) {
				reviewState = "confirmed_project"
			}

			workspaceRoot := realPath
			if detected.git.topLevel != nil && PathInside(rootReal, *detected.git.topLevel) {
				workspaceRoot = *detected.git.topLevel
			}

			candName := filepath.Base(realPath)
			if detected.packageName != nil && *detected.packageName != "" {
				candName = *detected.packageName
			}

			cand := domain.ProjectCandidate{
				ID:             stableID("candidate", group.ID+":"+realPath),
				RootGroupID:    group.ID,
				Name:           candName,
				RealPath:       realPath,
				WorkspaceRoot:  workspaceRoot,
				Kind:           candKind,
				ProjectKind:    detected.kind,
				Confidence:     confidence,
				Evidence:       detected.evidence,
				DerivedTags:    detected.tags,
				ReviewState:    reviewState,
				Fingerprint:    detected.fingerprint,
				GitCommonDir:   detected.git.commonDir,
				RemoteURL:      detected.git.remoteURL,
				DefaultBranch:  detected.git.defaultBranch,
				LogoRef:        autoLogo,
				LogoCandidates: detected.logos,
				DiscoveredAt:   nowISO(),
			}
			candidates = append(candidates, cand)
			idCopy := cand.ID
			lastCandID = &idCopy
		}

		if item.Depth < maxDepth {
			for _, entry := range meta.entries {
				if entry.kind == "file" || shouldExclude(entry.name, excluded) {
					continue
				}
				childPath := filepath.Join(realPath, entry.name)
				if entry.kind == "symlink" {
					linkTarget, err := filepath.EvalSymlinks(childPath)
					if err != nil || !PathInside(rootReal, linkTarget) {
						continue
					}
					st, err := os.Stat(linkTarget)
					if err != nil || !st.IsDir() {
						continue
					}
				}
				queue = append(queue, domain.ScanQueueEntry{
					Path:  childPath,
					Depth: item.Depth + 1,
				})
			}
		}

		cur := realPath
		emitCheckpoint("running", &cur)
	}

	// Mark parent candidates containing child candidates as container.
	for i := range candidates {
		childCount := 0
		for j := range candidates {
			if i == j {
				continue
			}
			if candidates[j].RealPath != candidates[i].RealPath && PathInside(candidates[i].RealPath, candidates[j].RealPath) {
				childCount++
			}
		}
		if childCount > 0 && (candidates[i].ProjectKind == "unknown" || candidates[i].Kind == "ordinary_folder") {
			candidates[i].Kind = "container"
			candidates[i].ProjectKind = "container"
			candidates[i].DerivedTags = appendUniqueString(candidates[i].DerivedTags, "container")
		}
	}

	// Detect missing projects only on full completed scans.
	missingIDs := []string{}
	if !cancelled && len(opts.ExistingProjects) > 0 {
		for _, proj := range opts.ExistingProjects {
			if proj.RootGroupID != group.ID || proj.Status == "ignored" {
				continue
			}
			if _, ok := seenProjectPaths[filepath.Clean(proj.RealPath)]; ok {
				continue
			}
			st, err := os.Stat(proj.RealPath)
			if err != nil || !st.IsDir() {
				missingIDs = append(missingIDs, proj.ID)
			}
		}
	}

	finalStatus := "completed"
	if cancelled {
		finalStatus = "cancelled"
	} else if len(errs) > 0 && processedDirs == 0 {
		finalStatus = "error"
	}

	var nextCursor *string
	if len(queue) > 0 {
		c := queue[0].Path
		nextCursor = &c
	}
	cp := emitCheckpoint(finalStatus, nextCursor)

	return ScanOutput{
		Candidates:           candidates,
		MissingProjectIDs:    missingIDs,
		Checkpoint:           cp,
		ProcessedDirectories: processedDirs,
		Cancelled:            cancelled,
		Errors:               errs,
	}
}

func matchesIncludePatterns(rootReal, realPath string, patterns []string) bool {
	if len(patterns) == 0 {
		return true
	}
	rel, err := filepath.Rel(rootReal, realPath)
	if err != nil {
		rel = realPath
	}
	relSlash := filepath.ToSlash(rel)
	base := filepath.Base(realPath)
	for _, raw := range patterns {
		pat := strings.TrimSpace(raw)
		if pat == "" {
			continue
		}
		if ok, _ := filepath.Match(pat, base); ok {
			return true
		}
		if ok, _ := filepath.Match(pat, relSlash); ok {
			return true
		}
	}
	return false
}

func shouldExclude(name string, excluded map[string]struct{}) bool {
	if _, ok := excluded[name]; ok {
		return true
	}
	if strings.HasPrefix(name, ".") {
		if _, ok := excluded[name[1:]]; ok {
			return true
		}
	}
	for pat := range excluded {
		if strings.ContainsAny(pat, "*?[") {
			if ok, _ := filepath.Match(pat, name); ok {
				return true
			}
		}
	}
	return false
}

func readDirectoryMetadata(dirPath string) (dirMetadata, error) {
	dirents, err := os.ReadDir(dirPath)
	if err != nil {
		return dirMetadata{}, err
	}
	meta := dirMetadata{
		path:        dirPath,
		entries:     make([]dirEntryMeta, 0, len(dirents)),
		files:       make(map[string]struct{}),
		directories: make(map[string]struct{}),
	}
	for _, entry := range dirents {
		kind := "file"
		if entry.Type()&os.ModeSymlink != 0 {
			kind = "symlink"
		} else if entry.IsDir() {
			kind = "directory"
		}
		meta.entries = append(meta.entries, dirEntryMeta{name: entry.Name(), kind: kind})
		if kind == "file" {
			meta.files[entry.Name()] = struct{}{}
		} else if kind == "directory" {
			meta.directories[entry.Name()] = struct{}{}
		}
	}
	return meta, nil
}

type signalSpec struct {
	signal  string
	pattern string
	weight  float64
	detail  string
}

var staticSignals = []signalSpec{
	{"package.json", "package.json", 0.8, "Node package manifest"},
	{"next.config", "next.config.*", 0.9, "Next.js configuration"},
	{"astro.config", "astro.config.*", 0.9, "Astro configuration"},
	{"vite.config", "vite.config.*", 0.75, "Vite configuration"},
	{"nuxt.config", "nuxt.config.*", 0.85, "Nuxt configuration"},
	{"svelte.config", "svelte.config.*", 0.8, "Svelte configuration"},
	{"vue.config", "vue.config.*", 0.8, "Vue CLI configuration"},
	{"angular.json", "angular.json", 0.85, "Angular workspace configuration"},
	{"remix.config", "remix.config.*", 0.85, "Remix configuration"},
	{"remix.config", "react-router.config.*", 0.85, "React Router framework configuration"},
	{"gatsby.config", "gatsby-config.*", 0.85, "Gatsby configuration"},
	{"docusaurus.config", "docusaurus.config.*", 0.85, "Docusaurus configuration"},
	{"nest-cli.json", "nest-cli.json", 0.85, "NestJS CLI configuration"},
	{"wrangler", "wrangler.toml", 0.8, "Cloudflare Wrangler configuration"},
	{"wrangler", "wrangler.json", 0.8, "Cloudflare Wrangler configuration"},
	{"wrangler", "wrangler.jsonc", 0.8, "Cloudflare Wrangler configuration"},
	{"deno", "deno.json", 0.85, "Deno configuration"},
	{"deno", "deno.jsonc", 0.85, "Deno configuration"},
	{"bun", "bunfig.toml", 0.45, "Bun configuration"},
	{"bun", "bun.lock", 0.3, "Bun lockfile"},
	{"bun", "bun.lockb", 0.3, "Bun binary lockfile"},
	{"tsconfig", "tsconfig.json", 0.25, "TypeScript configuration"},
	{"wails", "wails.json", 0.9, "Wails desktop configuration"},
	{"tauri", "tauri.conf.json", 0.9, "Tauri desktop configuration"},
	{"tauri", "src-tauri", 0.9, "Tauri Rust source directory"},
	{"capacitor", "capacitor.config.*", 0.85, "Capacitor mobile configuration"},
	{"ionic", "ionic.config.json", 0.85, "Ionic configuration"},
	{"miniprogram", "app.wxss", 0.85, "WeChat Mini Program stylesheet"},
	{"electron-builder", "electron-builder.*", 0.9, "Electron Builder configuration"},
	{"xcodeproj", "*.xcodeproj", 0.95, "Xcode project"},
	{"xcworkspace", "*.xcworkspace", 0.95, "Xcode workspace"},
	{"Package.swift", "Package.swift", 0.9, "Swift package manifest"},
	{"Podfile", "Podfile", 0.7, "CocoaPods manifest"},
	{"Info.plist", "Info.plist", 0.55, "Apple application metadata"},
	{"settings.gradle", "settings.gradle*", 0.9, "Gradle settings"},
	{"build.gradle", "build.gradle*", 0.75, "Gradle build file"},
	{"gradlew", "gradlew", 0.9, "Gradle wrapper"},
	{"AndroidManifest.xml", "AndroidManifest.xml", 0.9, "Android manifest"},
	{"pom.xml", "pom.xml", 0.9, "Maven project object model"},
	{"pyproject.toml", "pyproject.toml", 0.9, "Python project manifest"},
	{"requirements.txt", "requirements.txt", 0.65, "Python requirements"},
	{"Pipfile", "Pipfile", 0.8, "Python Pipenv manifest"},
	{"manage.py", "manage.py", 0.8, "Django project entry point"},
	{"go.mod", "go.mod", 0.95, "Go module"},
	{"Cargo.toml", "Cargo.toml", 0.95, "Rust package manifest"},
	{"pubspec.yaml", "pubspec.yaml", 0.95, "Flutter/Dart package manifest"},
	{"composer.json", "composer.json", 0.85, "PHP Composer manifest"},
	{"artisan", "artisan", 0.8, "Laravel Artisan CLI"},
	{"wordpress", "wp-config.php", 0.85, "WordPress configuration"},
	{"Gemfile", "Gemfile", 0.85, "Ruby Bundler manifest"},
	{"dotnet", "*.csproj", 0.85, ".NET C# project"},
	{"dotnet", "*.sln", 0.85, ".NET solution"},
	{"CMakeLists.txt", "CMakeLists.txt", 0.8, "CMake C/C++ build file"},
	{"mix.exs", "mix.exs", 0.85, "Elixir Mix project"},
	{"Dockerfile", "Dockerfile", 0.65, "Docker image definition"},
	{"docker-compose.yml", "docker-compose.yml", 0.7, "Docker Compose definition"},
	{"docker-compose.yml", "docker-compose.yaml", 0.7, "Docker Compose definition"},
	{"docker-compose.yml", "compose.yml", 0.7, "Docker Compose definition"},
	{"docker-compose.yml", "compose.yaml", 0.7, "Docker Compose definition"},
	{"Chart.yaml", "Chart.yaml", 0.85, "Helm chart"},
	{"kustomization.yaml", "kustomization.yaml", 0.85, "Kustomize configuration"},
	{"kustomization.yaml", "kustomization.yml", 0.85, "Kustomize configuration"},
	{"monorepo", "pnpm-workspace.yaml", 0.85, "pnpm workspace monorepo"},
	{"monorepo", "turbo.json", 0.7, "Turborepo monorepo config"},
	{"monorepo", "nx.json", 0.75, "Nx monorepo config"},
	{"monorepo", "lerna.json", 0.75, "Lerna monorepo config"},
}

func matchPattern(meta dirMetadata, pattern string) bool {
	if strings.HasSuffix(pattern, ".*") {
		prefix := strings.TrimSuffix(pattern, "*")
		for f := range meta.files {
			if strings.HasPrefix(f, prefix) {
				return true
			}
		}
		return false
	}
	if strings.HasSuffix(pattern, "*") {
		prefix := strings.TrimSuffix(pattern, "*")
		for f := range meta.files {
			if strings.HasPrefix(f, prefix) {
				return true
			}
		}
		return false
	}
	if strings.HasPrefix(pattern, "*.") {
		suffix := strings.TrimPrefix(pattern, "*")
		for f := range meta.files {
			if strings.HasSuffix(f, suffix) {
				return true
			}
		}
		for d := range meta.directories {
			if strings.HasSuffix(d, suffix) {
				return true
			}
		}
		return false
	}
	_, inFiles := meta.files[pattern]
	_, inDirs := meta.directories[pattern]
	return inFiles || inDirs
}

func detectDirectory(
	ctx context.Context,
	dirPath string,
	meta dirMetadata,
	userLogoRef *string,
	maxBytes int,
) detectedProject {
	evidence := []domain.DetectionEvidence{}
	configIconCandidates := []string{}
	var packageName *string

	addEv := func(signal, sourcePath string, weight float64, detail string) {
		evidence = append(evidence, domain.DetectionEvidence{
			Signal:     signal,
			SourcePath: sourcePath,
			Weight:     weight,
			Detail:     detail,
		})
	}

	if _, ok := meta.directories[".git"]; ok {
		addEv("git", filepath.Join(dirPath, ".git"), 0.75, "Git repository directory found")
	} else if _, ok := meta.files[".git"]; ok {
		addEv("git-worktree", filepath.Join(dirPath, ".git"), 0.75, "Git worktree marker file found")
	}

	for _, spec := range staticSignals {
		if matchPattern(meta, spec.pattern) {
			addEv(spec.signal, filepath.Join(dirPath, spec.pattern), spec.weight, spec.detail)
		}
	}

	for f := range meta.files {
		if strings.HasSuffix(f, ".tf") {
			addEv("*.tf", dirPath, 0.85, "Terraform configuration")
			break
		}
	}

	if _, hasSrc := meta.directories["src"]; hasSrc {
		mainInfo, mainErr := os.Stat(filepath.Join(dirPath, "src", "main", "java"))
		testInfo, testErr := os.Stat(filepath.Join(dirPath, "src", "test", "java"))
		if (mainErr == nil && mainInfo.IsDir()) || (testErr == nil && testInfo.IsDir()) {
			addEv("java-src", filepath.Join(dirPath, "src", "main", "java"), 0.7, "Java standard source tree")
		}
		if kotlinInfo, kotlinErr := os.Stat(filepath.Join(dirPath, "src", "main", "kotlin")); kotlinErr == nil && kotlinInfo.IsDir() {
			addEv("kotlin-src", filepath.Join(dirPath, "src", "main", "kotlin"), 0.7, "Kotlin standard source tree")
		}
	}

	if _, hasApp := meta.directories["app"]; hasApp {
		if manifestInfo, err := os.Stat(filepath.Join(dirPath, "app", "src", "main", "AndroidManifest.xml")); err == nil && !manifestInfo.IsDir() {
			addEv("AndroidManifest.xml", filepath.Join(dirPath, "app", "src", "main", "AndroidManifest.xml"), 0.9, "Android application manifest")
		}
	}

	_, hasAssetsDir := meta.directories["Assets"]
	_, hasProjSettingsDir := meta.directories["ProjectSettings"]
	_, hasPackagesDir := meta.directories["Packages"]
	if hasAssetsDir && hasProjSettingsDir && hasPackagesDir {
		addEv("unity", filepath.Join(dirPath, "ProjectSettings"), 0.9, "Unity project directories")
	}

	if _, hasKts := meta.files["build.gradle.kts"]; hasKts {
		addEv("kotlin", filepath.Join(dirPath, "build.gradle.kts"), 0.15, "Kotlin Gradle build script")
	}

	if _, hasSources := meta.directories["Sources"]; hasSources {
		_, hasSwift := meta.files["Package.swift"]
		if hasSwift || hasSuffixEntry(meta.directories, ".xcodeproj") {
			addEv("Sources/", filepath.Join(dirPath, "Sources"), 0.25, "Swift Sources directory")
		}
	}

	if _, hasPubspec := meta.files["pubspec.yaml"]; hasPubspec {
		_, hasAndroid := meta.directories["android"]
		_, hasIOS := meta.directories["ios"]
		if hasAndroid || hasIOS {
			addEv("flutter-mobile", dirPath, 0.25, "Flutter mobile platform folders")
		}
	}

	if _, hasPkg := meta.files["package.json"]; hasPkg {
		if contents, err := BoundedReadConfig(dirPath, "package.json", maxBytes); err == nil {
			var pkg struct {
				Name            string            `json:"name"`
				Workspaces      any               `json:"workspaces"`
				Dependencies    map[string]string `json:"dependencies"`
				DevDependencies map[string]string `json:"devDependencies"`
				Icon            string            `json:"icon"`
				Logo            string            `json:"logo"`
				Build           struct {
					Icon string `json:"icon"`
				} `json:"build"`
			}
			if err := json.Unmarshal(contents, &pkg); err != nil {
				addEv("invalid-package", filepath.Join(dirPath, "package.json"), 0.1, "Manifest could not be parsed")
			} else {
				if trimmed := strings.TrimSpace(pkg.Name); trimmed != "" {
					packageName = &trimmed
				}
				if pkg.Workspaces != nil {
					addEv("monorepo", filepath.Join(dirPath, "package.json"), 0.85, "Package workspaces monorepo")
				}
				allDeps := make(map[string]struct{}, len(pkg.Dependencies)+len(pkg.DevDependencies))
				for k := range pkg.Dependencies {
					allDeps[k] = struct{}{}
				}
				for k := range pkg.DevDependencies {
					allDeps[k] = struct{}{}
				}
				if _, ok := allDeps["next"]; ok {
					addEv("next", filepath.Join(dirPath, "package.json"), 0.35, "Next.js dependency")
				}
				if _, ok := allDeps["astro"]; ok {
					addEv("astro", filepath.Join(dirPath, "package.json"), 0.35, "Astro dependency")
				}
				if _, ok := allDeps["vite"]; ok {
					addEv("vite", filepath.Join(dirPath, "package.json"), 0.3, "Vite dependency")
				}
				if _, ok := allDeps["nuxt"]; ok {
					addEv("nuxt", filepath.Join(dirPath, "package.json"), 0.35, "Nuxt dependency")
				}
				_, hasSvelte := allDeps["svelte"]
				_, hasSvelteKit := allDeps["@sveltejs/kit"]
				if hasSvelte || hasSvelteKit {
					addEv("svelte", filepath.Join(dirPath, "package.json"), 0.3, "Svelte dependency")
				}
				_, hasVue := allDeps["vue"]
				_, hasVueCli := allDeps["@vue/cli-service"]
				if hasVue || hasVueCli {
					addEv("vue", filepath.Join(dirPath, "package.json"), 0.3, "Vue dependency")
				}
				if _, ok := allDeps["@angular/core"]; ok {
					addEv("angular", filepath.Join(dirPath, "package.json"), 0.35, "Angular dependency")
				}
				_, hasRemixReact := allDeps["@remix-run/react"]
				_, hasRemixNode := allDeps["@remix-run/node"]
				_, hasReactRouterDev := allDeps["@react-router/dev"]
				if hasRemixReact || hasRemixNode || hasReactRouterDev {
					addEv("remix", filepath.Join(dirPath, "package.json"), 0.35, "Remix dependency")
				}
				if _, ok := allDeps["gatsby"]; ok {
					addEv("gatsby", filepath.Join(dirPath, "package.json"), 0.35, "Gatsby dependency")
				}
				if _, ok := allDeps["solid-js"]; ok {
					addEv("solid", filepath.Join(dirPath, "package.json"), 0.3, "SolidJS dependency")
				}
				if _, ok := allDeps["@builder.io/qwik"]; ok {
					addEv("qwik", filepath.Join(dirPath, "package.json"), 0.3, "Qwik dependency")
				}
				if _, ok := allDeps["@docusaurus/core"]; ok {
					addEv("docusaurus", filepath.Join(dirPath, "package.json"), 0.35, "Docusaurus dependency")
				}
				if _, ok := allDeps["vitepress"]; ok {
					addEv("vitepress", filepath.Join(dirPath, "package.json"), 0.3, "VitePress dependency")
				}
				_, hasReact := allDeps["react"]
				_, hasReactDom := allDeps["react-dom"]
				if hasReact || hasReactDom {
					addEv("react", filepath.Join(dirPath, "package.json"), 0.15, "React dependency")
				}
				if _, ok := allDeps["typescript"]; ok {
					addEv("typescript", filepath.Join(dirPath, "package.json"), 0.15, "TypeScript dependency")
				}
				if _, ok := allDeps["@nestjs/core"]; ok {
					addEv("nestjs", filepath.Join(dirPath, "package.json"), 0.35, "NestJS dependency")
				}
				if _, ok := allDeps["hono"]; ok {
					addEv("hono", filepath.Join(dirPath, "package.json"), 0.2, "Hono dependency")
				}
				if _, ok := allDeps["fastify"]; ok {
					addEv("fastify", filepath.Join(dirPath, "package.json"), 0.2, "Fastify dependency")
				}
				if _, ok := allDeps["express"]; ok {
					addEv("express", filepath.Join(dirPath, "package.json"), 0.2, "Express dependency")
				}
				if _, ok := allDeps["koa"]; ok {
					addEv("koa", filepath.Join(dirPath, "package.json"), 0.2, "Koa dependency")
				}
				if _, ok := allDeps["@trpc/server"]; ok {
					addEv("trpc", filepath.Join(dirPath, "package.json"), 0.15, "tRPC dependency")
				}
				if _, ok := allDeps["wrangler"]; ok {
					addEv("wrangler", filepath.Join(dirPath, "package.json"), 0.25, "Wrangler dependency")
				}
				_, hasElectron := allDeps["electron"]
				_, hasElectronBuilder := allDeps["electron-builder"]
				if hasElectron || hasElectronBuilder {
					addEv("electron", filepath.Join(dirPath, "package.json"), 0.9, "Electron dependency")
				}
				_, hasTauriCli := allDeps["@tauri-apps/cli"]
				_, hasTauriApi := allDeps["@tauri-apps/api"]
				if hasTauriCli || hasTauriApi {
					addEv("tauri", filepath.Join(dirPath, "package.json"), 0.85, "Tauri dependency")
				}
				if _, ok := allDeps["@capacitor/core"]; ok {
					addEv("capacitor", filepath.Join(dirPath, "package.json"), 0.8, "Capacitor dependency")
				}
				_, hasIonAng := allDeps["@ionic/angular"]
				_, hasIonReact := allDeps["@ionic/react"]
				_, hasIonVue := allDeps["@ionic/vue"]
				if hasIonAng || hasIonReact || hasIonVue {
					addEv("ionic", filepath.Join(dirPath, "package.json"), 0.8, "Ionic dependency")
				}
				if _, ok := allDeps["@dcloudio/uni-app"]; ok {
					addEv("uniapp", filepath.Join(dirPath, "package.json"), 0.8, "uni-app dependency")
				}
				if _, ok := allDeps["@tarojs/taro"]; ok {
					addEv("taro", filepath.Join(dirPath, "package.json"), 0.8, "Taro dependency")
				}
				if _, ok := allDeps["expo"]; ok {
					addEv("expo", filepath.Join(dirPath, "package.json"), 0.85, "Expo dependency")
				}
				if _, ok := allDeps["react-native"]; ok {
					addEv("react-native", filepath.Join(dirPath, "package.json"), 0.85, "React Native dependency")
				}
				if pkg.Icon != "" {
					configIconCandidates = append(configIconCandidates, pkg.Icon)
				}
				if pkg.Logo != "" {
					configIconCandidates = append(configIconCandidates, pkg.Logo)
				}
				if pkg.Build.Icon != "" {
					configIconCandidates = append(configIconCandidates, pkg.Build.Icon)
				}
			}
		}
	}

	if _, hasAppJSON := meta.files["app.json"]; hasAppJSON {
		if contents, err := BoundedReadConfig(dirPath, "app.json", maxBytes); err == nil {
			var appCfg struct {
				Expo *struct {
					Icon string `json:"icon"`
				} `json:"expo"`
			}
			if json.Unmarshal(contents, &appCfg) == nil && appCfg.Expo != nil {
				addEv("expo", filepath.Join(dirPath, "app.json"), 0.85, "Expo app.json configuration")
				if appCfg.Expo.Icon != "" {
					configIconCandidates = append(configIconCandidates, appCfg.Expo.Icon)
				}
			}
		}
	}

	if _, hasPlist := meta.files["Info.plist"]; hasPlist {
		if contents, err := BoundedReadConfig(dirPath, "Info.plist", maxBytes); err == nil {
			if m := plistIconRe.FindSubmatch(contents); len(m) > 1 {
				configIconCandidates = append(configIconCandidates, string(m[1]))
			}
		}
	}

	if _, hasProjCfg := meta.files["project.config.json"]; hasProjCfg {
		if contents, err := BoundedReadConfig(dirPath, "project.config.json", maxBytes); err == nil {
			low := strings.ToLower(string(contents))
			if strings.Contains(low, `"miniprogramroot"`) || strings.Contains(low, `"appid"`) {
				addEv("miniprogram", filepath.Join(dirPath, "project.config.json"), 0.85, "Mini Program config")
			}
		}
	}

	for _, pyFile := range []string{"pyproject.toml", "requirements.txt", "Pipfile"} {
		if _, ok := meta.files[pyFile]; !ok {
			continue
		}
		if contents, err := BoundedReadConfig(dirPath, pyFile, maxBytes); err == nil {
			if pyFastAPIRe.Match(contents) {
				addEv("fastapi", filepath.Join(dirPath, pyFile), 0.15, "FastAPI Python dependency")
			}
			if pyFlaskRe.Match(contents) {
				addEv("flask", filepath.Join(dirPath, pyFile), 0.15, "Flask Python dependency")
			}
			if pyDjangoRe.Match(contents) {
				addEv("django", filepath.Join(dirPath, pyFile), 0.15, "Django Python dependency")
			}
			if pyStreamlitRe.Match(contents) {
				addEv("streamlit", filepath.Join(dirPath, pyFile), 0.15, "Streamlit Python dependency")
			}
			if pyGradioRe.Match(contents) {
				addEv("gradio", filepath.Join(dirPath, pyFile), 0.15, "Gradio Python dependency")
			}
			if pyPytorchRe.Match(contents) {
				addEv("pytorch", filepath.Join(dirPath, pyFile), 0.15, "PyTorch Python dependency")
			}
		}
	}

	for _, jvmFile := range []string{"pom.xml", "build.gradle", "build.gradle.kts"} {
		if _, ok := meta.files[jvmFile]; !ok {
			continue
		}
		if contents, err := BoundedReadConfig(dirPath, jvmFile, maxBytes); err == nil {
			if jvmSpringBootRe.Match(contents) {
				addEv("spring-boot", filepath.Join(dirPath, jvmFile), 0.15, "Spring Boot dependency")
			}
			if jvmQuarkusRe.Match(contents) {
				addEv("quarkus", filepath.Join(dirPath, jvmFile), 0.15, "Quarkus dependency")
			}
			if jvmMicronautRe.Match(contents) {
				addEv("micronaut", filepath.Join(dirPath, jvmFile), 0.15, "Micronaut dependency")
			}
			if jvmKotlinRe.Match(contents) {
				addEv("kotlin", filepath.Join(dirPath, jvmFile), 0.15, "Kotlin JVM configuration")
			}
			if jvmAndroidPluginRe.Match(contents) {
				addEv("android", filepath.Join(dirPath, jvmFile), 0.15, "Android Gradle plugin")
			}
		}
	}

	if _, ok := meta.files["go.mod"]; ok {
		if contents, err := BoundedReadConfig(dirPath, "go.mod", maxBytes); err == nil {
			s := string(contents)
			if strings.Contains(s, "github.com/wailsapp/wails") {
				addEv("wails", filepath.Join(dirPath, "go.mod"), 0.15, "Wails Go dependency")
			}
			if strings.Contains(s, "github.com/gin-gonic/gin") {
				addEv("gin", filepath.Join(dirPath, "go.mod"), 0.15, "Gin Go dependency")
			}
			if strings.Contains(s, "github.com/gofiber/fiber") {
				addEv("fiber", filepath.Join(dirPath, "go.mod"), 0.15, "Fiber Go dependency")
			}
			if strings.Contains(s, "github.com/labstack/echo") {
				addEv("echo", filepath.Join(dirPath, "go.mod"), 0.15, "Echo Go dependency")
			}
			if strings.Contains(s, "google.golang.org/grpc") {
				addEv("grpc", filepath.Join(dirPath, "go.mod"), 0.15, "gRPC Go dependency")
			}
		}
	}

	if _, ok := meta.files["Cargo.toml"]; ok {
		if contents, err := BoundedReadConfig(dirPath, "Cargo.toml", maxBytes); err == nil {
			if rustTauriRe.Match(contents) {
				addEv("tauri", filepath.Join(dirPath, "Cargo.toml"), 0.15, "Tauri Rust dependency")
			}
			if rustAxumRe.Match(contents) {
				addEv("axum", filepath.Join(dirPath, "Cargo.toml"), 0.15, "Axum Rust dependency")
			}
			if rustActixRe.Match(contents) {
				addEv("actix", filepath.Join(dirPath, "Cargo.toml"), 0.15, "Actix Web Rust dependency")
			}
			if rustRocketRe.Match(contents) {
				addEv("rocket", filepath.Join(dirPath, "Cargo.toml"), 0.15, "Rocket Rust dependency")
			}
		}
	}

	if _, ok := meta.files["composer.json"]; ok {
		if contents, err := BoundedReadConfig(dirPath, "composer.json", maxBytes); err == nil {
			s := string(contents)
			if strings.Contains(s, "laravel/framework") {
				addEv("laravel", filepath.Join(dirPath, "composer.json"), 0.15, "Laravel dependency")
			}
			if strings.Contains(s, "symfony/framework-bundle") {
				addEv("symfony", filepath.Join(dirPath, "composer.json"), 0.15, "Symfony dependency")
			}
		}
	}

	if _, ok := meta.files["Gemfile"]; ok {
		if contents, err := BoundedReadConfig(dirPath, "Gemfile", maxBytes); err == nil {
			if rubyRailsRe.Match(contents) {
				addEv("rails", filepath.Join(dirPath, "Gemfile"), 0.15, "Ruby on Rails dependency")
			}
		}
	}

	if _, ok := meta.files["mix.exs"]; ok {
		if contents, err := BoundedReadConfig(dirPath, "mix.exs", maxBytes); err == nil {
			if elixirPhoenixRe.Match(contents) {
				addEv("phoenix", filepath.Join(dirPath, "mix.exs"), 0.15, "Phoenix Elixir dependency")
			}
		}
	}

	if _, ok := meta.files["pubspec.yaml"]; ok {
		if contents, err := BoundedReadConfig(dirPath, "pubspec.yaml", maxBytes); err == nil {
			if m := flutterIconPathRe.FindSubmatch(contents); len(m) > 1 {
				configIconCandidates = append(configIconCandidates, string(m[1]))
			}
		}
	}

	for _, tauriRel := range []string{"tauri.conf.json", filepath.Join("src-tauri", "tauri.conf.json")} {
		full := filepath.Join(dirPath, tauriRel)
		if st, err := os.Stat(full); err == nil && !st.IsDir() {
			targetDir := dirPath
			fileName := tauriRel
			if strings.Contains(tauriRel, "src-tauri") {
				targetDir = filepath.Join(dirPath, "src-tauri")
				fileName = "tauri.conf.json"
			}
			if contents, err := BoundedReadConfig(targetDir, fileName, maxBytes); err == nil {
				addEv("tauri", full, 0, "Tauri configuration")
				var tauriCfg struct {
					Bundle struct {
						Icon []string `json:"icon"`
					} `json:"bundle"`
				}
				if json.Unmarshal(contents, &tauriCfg) == nil {
					for _, ic := range tauriCfg.Bundle.Icon {
						ic = strings.TrimSpace(ic)
						if ic == "" {
							continue
						}
						if targetDir != dirPath {
							configIconCandidates = append(configIconCandidates, filepath.Join("src-tauri", ic))
						} else {
							configIconCandidates = append(configIconCandidates, ic)
						}
					}
				}
			}
		}
	}

	// Bounded inspect other whitelisted configs (respecting 64 KiB cap) for fingerprint/consistency.
	for _, f := range []string{"Dockerfile", "docker-compose.yml", "Package.swift", "wails.json"} {
		if _, ok := meta.files[f]; ok {
			_, _ = BoundedReadConfig(dirPath, f, maxBytes)
		}
	}

	// Lightweight submodule framework peek (weight 0 so root confidence/reviewState remain unchanged)
	var peekSubdirs []string
	for _, sub := range []string{"frontend", "backend", "server", "client", "web", "mobile", "ios", "android", "desktop", "src-tauri", "composeApp"} {
		if _, ok := meta.directories[sub]; ok {
			peekSubdirs = append(peekSubdirs, filepath.Join(dirPath, sub))
		}
	}
	containerChildrenAdded := 0
	for _, container := range []string{"apps", "packages", "services", "modules"} {
		if containerChildrenAdded >= 8 {
			break
		}
		if _, ok := meta.directories[container]; !ok {
			continue
		}
		entries, err := os.ReadDir(filepath.Join(dirPath, container))
		if err != nil {
			continue
		}
		var names []string
		for _, e := range entries {
			if e.IsDir() && e.Type()&os.ModeSymlink == 0 && !strings.HasPrefix(e.Name(), ".") {
				names = append(names, e.Name())
			}
		}
		sort.Strings(names)
		for _, name := range names {
			if containerChildrenAdded >= 8 {
				break
			}
			peekSubdirs = append(peekSubdirs, filepath.Join(dirPath, container, name))
			containerChildrenAdded++
		}
	}
	if len(peekSubdirs) > 12 {
		peekSubdirs = peekSubdirs[:12]
	}
	for _, subDir := range peekSubdirs {
		subMeta, err := readDirectoryMetadata(subDir)
		if err != nil {
			continue
		}
		subBase := filepath.Base(subDir)
		if subBase == "ios" && (len(subMeta.files) > 0 || len(subMeta.directories) > 0) {
			addEv("ios-dir", subDir, 0, "iOS module directory")
		}
		if subBase == "android" && (len(subMeta.files) > 0 || len(subMeta.directories) > 0) {
			addEv("android", subDir, 0, "Android module directory")
		}
		for f := range subMeta.files {
			switch {
			case strings.HasPrefix(f, "next.config."):
				addEv("next", subDir, 0, "Submodule Next.js")
			case strings.HasPrefix(f, "astro.config."):
				addEv("astro", subDir, 0, "Submodule Astro")
			case strings.HasPrefix(f, "nuxt.config."):
				addEv("nuxt", subDir, 0, "Submodule Nuxt")
			case strings.HasPrefix(f, "svelte.config."):
				addEv("svelte", subDir, 0, "Submodule Svelte")
			}
		}
		for fileKey, sig := range map[string]string{
			"angular.json":        "angular",
			"wails.json":          "wails",
			"tauri.conf.json":     "tauri",
			"go.mod":              "go.mod",
			"Cargo.toml":          "Cargo.toml",
			"pyproject.toml":      "pyproject.toml",
			"requirements.txt":    "requirements.txt",
			"pubspec.yaml":        "pubspec.yaml",
			"pom.xml":             "pom.xml",
			"AndroidManifest.xml": "AndroidManifest.xml",
			"Podfile":             "Podfile",
		} {
			if _, ok := subMeta.files[fileKey]; ok {
				addEv(sig, filepath.Join(subDir, fileKey), 0, "Submodule "+sig)
			}
		}
		if hasSuffixEntry(subMeta.directories, ".xcodeproj") {
			addEv("xcodeproj", subDir, 0, "Submodule Xcode")
		}
		if _, ok := subMeta.files["package.json"]; ok {
			if contents, err := BoundedReadConfig(subDir, "package.json", maxBytes); err == nil {
				var subPkg struct {
					Dependencies    map[string]string `json:"dependencies"`
					DevDependencies map[string]string `json:"devDependencies"`
				}
				if json.Unmarshal(contents, &subPkg) == nil {
					hasDep := func(k string) bool {
						_, a := subPkg.Dependencies[k]
						_, b := subPkg.DevDependencies[k]
						return a || b
					}
					for dep, sig := range map[string]string{
						"next":            "next",
						"astro":           "astro",
						"nuxt":            "nuxt",
						"vue":             "vue",
						"@angular/core":   "angular",
						"svelte":          "svelte",
						"@nestjs/core":    "nestjs",
						"vite":            "vite",
						"expo":            "expo",
						"react-native":    "react-native",
						"electron":        "electron",
						"@tauri-apps/cli": "tauri",
					} {
						if hasDep(dep) {
							addEv(sig, filepath.Join(subDir, "package.json"), 0, "Submodule "+sig)
						}
					}
				}
			}
		}
		if _, ok := subMeta.files["pom.xml"]; ok {
			if contents, err := BoundedReadConfig(subDir, "pom.xml", maxBytes); err == nil && jvmSpringBootRe.Match(contents) {
				addEv("spring-boot", filepath.Join(subDir, "pom.xml"), 0, "Submodule Spring Boot")
			}
		}
		for _, pyName := range []string{"pyproject.toml", "requirements.txt"} {
			if _, ok := subMeta.files[pyName]; !ok {
				continue
			}
			if contents, err := BoundedReadConfig(subDir, pyName, maxBytes); err == nil {
				if pyFastAPIRe.Match(contents) {
					addEv("fastapi", filepath.Join(subDir, pyName), 0, "Submodule FastAPI")
				}
				if pyDjangoRe.Match(contents) {
					addEv("django", filepath.Join(subDir, pyName), 0, "Submodule Django")
				}
				if pyFlaskRe.Match(contents) {
					addEv("flask", filepath.Join(subDir, pyName), 0, "Submodule Flask")
				}
			}
		}
	}

	hasGitSignal := false
	for _, ev := range evidence {
		if ev.Signal == "git" || ev.Signal == "git-worktree" {
			hasGitSignal = true
			break
		}
	}
	var git gitMetadata
	if hasGitSignal {
		git = inspectGitMetadata(ctx, dirPath)
	}

	kind, tags, isMonorepo := tagsAndKind(evidence)

	keyFiles := []string{"package.json", "pyproject.toml", "Cargo.toml", "go.mod", "pubspec.yaml", "pom.xml", "Package.swift", "Dockerfile"}
	mtimes := make(map[string]string)
	for _, kf := range keyFiles {
		if _, ok := meta.files[kf]; !ok {
			continue
		}
		if st, err := os.Stat(filepath.Join(dirPath, kf)); err == nil {
			mtimes[kf] = fmt.Sprintf("%d:%d", st.ModTime().UnixMilli(), st.Size())
		}
	}

	entryKeys := make([]string, 0, len(meta.entries))
	for _, e := range meta.entries {
		entryKeys = append(entryKeys, e.name+":"+e.kind)
	}
	sort.Strings(entryKeys)

	sigKeys := make([]string, 0, len(evidence))
	for _, ev := range evidence {
		sigKeys = append(sigKeys, ev.Signal)
	}
	sort.Strings(sigKeys)

	fpPayload := map[string]any{
		"path":         filepath.Clean(dirPath),
		"entries":      entryKeys,
		"signals":      sigKeys,
		"mtimes":       mtimes,
		"gitCommonDir": ptrVal(git.commonDir),
		"remoteUrl":    ptrVal(git.remoteURL),
		"headRef":      ptrVal(git.headRef),
	}
	fpRaw, _ := json.Marshal(fpPayload)
	fingerprint := sha256Hex(fpRaw)

	hasValidSignals := false
	for _, ev := range evidence {
		if ev.Signal != "invalid-package" {
			hasValidSignals = true
			break
		}
	}
	logos := []domain.LogoCandidate{}
	if hasValidSignals {
		logos = discoverLogos(dirPath, meta, userLogoRef, configIconCandidates, maxBytes)
	}

	return detectedProject{
		evidence:    evidence,
		kind:        kind,
		tags:        tags,
		isMonorepo:  isMonorepo,
		fingerprint: fingerprint,
		git:         git,
		logos:       logos,
		packageName: packageName,
	}
}

func tagsAndKind(evidence []domain.DetectionEvidence) (string, []string, bool) {
	sigSet := make(map[string]struct{}, len(evidence))
	for _, ev := range evidence {
		sigSet[ev.Signal] = struct{}{}
	}
	has := func(s string) bool {
		_, ok := sigSet[s]
		return ok
	}
	hasAny := func(sigs ...string) bool {
		for _, s := range sigs {
			if has(s) {
				return true
			}
		}
		return false
	}

	tagSet := make(map[string]struct{})
	addTag := func(t string) {
		tagSet[t] = struct{}{}
	}

	if hasAny(
		"package.json",
		"next.config",
		"vite.config",
		"astro.config",
		"nuxt.config",
		"svelte.config",
		"vue.config",
		"angular.json",
		"remix.config",
		"gatsby.config",
		"docusaurus.config",
		"web-framework",
		"next",
		"astro",
		"nuxt",
		"svelte",
		"vue",
		"angular",
		"remix",
		"gatsby",
		"solid",
		"qwik",
		"docusaurus",
		"vitepress",
	) {
		addTag("web")
	}
	if hasAny("next.config", "next") {
		addTag("nextjs")
	}
	if hasAny("astro.config", "astro") {
		addTag("astro")
	}
	if hasAny("vite.config", "vite") {
		addTag("vite")
	}
	if hasAny("nuxt.config", "nuxt") {
		addTag("nuxt")
	}
	if hasAny("svelte.config", "svelte") {
		addTag("svelte")
	}
	if hasAny("vue.config", "vue") {
		addTag("vue")
	}
	if hasAny("angular.json", "angular") {
		addTag("angular")
	}
	if hasAny("remix.config", "remix") {
		addTag("remix")
	}
	if hasAny("gatsby.config", "gatsby") {
		addTag("gatsby")
	}
	if has("solid") {
		addTag("solid")
	}
	if has("qwik") {
		addTag("qwik")
	}
	if hasAny("docusaurus.config", "docusaurus") {
		addTag("docusaurus")
	}
	if has("vitepress") {
		addTag("vitepress")
	}
	if has("react") {
		addTag("react")
	}
	if hasAny("tsconfig", "typescript") {
		addTag("typescript")
	}
	if has("deno") {
		addTag("deno")
	}
	if has("bun") {
		addTag("bun")
	}
	if has("wrangler") {
		addTag("cloudflare-workers")
	}
	if hasAny("nest-cli.json", "nestjs") {
		addTag("nestjs")
	}
	if has("hono") {
		addTag("hono")
	}
	if has("fastify") {
		addTag("fastify")
	}
	if has("express") {
		addTag("express")
	}
	if has("koa") {
		addTag("koa")
	}
	if has("trpc") {
		addTag("trpc")
	}
	if hasAny("electron", "electron-builder") {
		addTag("electron")
		addTag("desktop")
	}
	if has("tauri") {
		addTag("tauri")
		addTag("desktop")
		addTag("rust")
	}
	if has("wails") {
		addTag("wails")
		addTag("desktop")
		addTag("go")
	}
	if has("unity") {
		addTag("unity")
		addTag("csharp")
	}
	if hasAny("expo", "react-native", "mobile-js", "capacitor", "ionic", "uniapp", "taro", "miniprogram") {
		addTag("mobile")
		if has("expo") {
			addTag("expo")
		}
		if has("react-native") {
			addTag("react-native")
		}
		if has("capacitor") {
			addTag("capacitor")
		}
		if has("ionic") {
			addTag("ionic")
		}
		if has("uniapp") {
			addTag("uniapp")
		}
		if has("taro") {
			addTag("taro")
		}
		if has("miniprogram") {
			addTag("miniprogram")
		}
	}
	if hasAny("xcodeproj", "xcworkspace", "Package.swift", "Podfile", "Info.plist", "ios-dir") {
		addTag("apple")
		if has("Package.swift") {
			addTag("swift")
		}
		if hasAny("Podfile", "Info.plist", "ios-dir") {
			addTag("ios")
		}
	}
	if hasAny("settings.gradle", "build.gradle", "AndroidManifest.xml", "gradlew", "pom.xml", "java-src", "kotlin-src", "kotlin", "android", "spring-boot", "quarkus", "micronaut") {
		if hasAny("AndroidManifest.xml", "settings.gradle", "gradlew", "android") {
			addTag("android")
		}
		if hasAny("pom.xml", "java-src", "build.gradle") {
			addTag("java")
		}
		if hasAny("kotlin-src", "kotlin") {
			addTag("kotlin")
		}
		if has("spring-boot") {
			addTag("spring-boot")
		}
		if has("quarkus") {
			addTag("quarkus")
		}
		if has("micronaut") {
			addTag("micronaut")
		}
	}
	if hasAny("pyproject.toml", "requirements.txt", "Pipfile", "manage.py", "fastapi", "flask") {
		addTag("python")
		if hasAny("manage.py", "django") {
			addTag("django")
		}
		if has("fastapi") {
			addTag("fastapi")
		}
		if has("flask") {
			addTag("flask")
		}
		if has("streamlit") {
			addTag("streamlit")
		}
		if has("gradio") {
			addTag("gradio")
		}
		if has("pytorch") {
			addTag("pytorch")
		}
	}
	if hasAny("go.mod", "gin", "fiber", "echo") {
		addTag("go")
		if has("gin") {
			addTag("gin")
		}
		if has("fiber") {
			addTag("fiber")
		}
		if has("echo") {
			addTag("echo")
		}
	}
	if has("grpc") {
		addTag("grpc")
	}
	if hasAny("Cargo.toml", "axum", "actix", "rocket") {
		addTag("rust")
		if has("axum") {
			addTag("axum")
		}
		if has("actix") {
			addTag("actix")
		}
		if has("rocket") {
			addTag("rocket")
		}
	}
	if has("pubspec.yaml") {
		addTag("flutter")
		addTag("dart")
	}
	if hasAny("composer.json", "artisan", "wordpress", "laravel", "symfony") {
		addTag("php")
		if hasAny("artisan", "laravel") {
			addTag("laravel")
		}
		if has("symfony") {
			addTag("symfony")
		}
		if has("wordpress") {
			addTag("wordpress")
		}
	}
	if hasAny("Gemfile", "rails") {
		addTag("ruby")
		if has("rails") {
			addTag("rails")
		}
	}
	if has("dotnet") {
		addTag("dotnet")
		addTag("csharp")
	}
	if hasAny("mix.exs", "phoenix") {
		addTag("elixir")
		if has("phoenix") {
			addTag("phoenix")
		}
	}
	if has("CMakeLists.txt") {
		addTag("cpp")
		addTag("cmake")
	}
	if hasAny("Dockerfile", "docker-compose.yml") {
		addTag("docker")
		addTag("container")
		addTag("deployable")
	}
	if hasAny("*.tf", "Chart.yaml", "kustomization.yaml") {
		addTag("infra")
		addTag("deployable")
		if has("*.tf") {
			addTag("terraform")
		}
		if hasAny("Chart.yaml", "kustomization.yaml") {
			addTag("kubernetes")
		}
	}
	if hasAny("git", "git-worktree") {
		addTag("git")
	}
	if has("git-worktree") {
		addTag("worktree")
	}
	if has("monorepo") {
		addTag("monorepo")
	}

	isMonorepo := has("monorepo")
	kind := "unknown"
	switch {
	case isMonorepo:
		kind = "container"
	case hasTag(tagSet, "infra") || (hasTag(tagSet, "container") && !hasTag(tagSet, "web") && !hasTag(tagSet, "backend") && !hasTag(tagSet, "go") && !hasTag(tagSet, "python") && !hasTag(tagSet, "rust") && !hasTag(tagSet, "java") && !hasTag(tagSet, "php") && !hasTag(tagSet, "ruby") && !hasTag(tagSet, "dotnet") && !hasTag(tagSet, "elixir")):
		kind = "infra"
	case hasTag(tagSet, "desktop") || (hasTag(tagSet, "apple") && has("xcodeproj")):
		kind = "desktop"
	case hasTag(tagSet, "mobile") || hasTag(tagSet, "flutter") || hasTag(tagSet, "android") || hasTag(tagSet, "apple") || hasTag(tagSet, "unity"):
		kind = "app"
	case hasTag(tagSet, "nestjs") || hasTag(tagSet, "spring-boot") || hasTag(tagSet, "quarkus") || hasTag(tagSet, "micronaut") || hasTag(tagSet, "fastapi") || hasTag(tagSet, "flask") || hasTag(tagSet, "django") || hasTag(tagSet, "laravel") || hasTag(tagSet, "symfony") || hasTag(tagSet, "rails") || hasTag(tagSet, "phoenix") || hasTag(tagSet, "gin") || hasTag(tagSet, "fiber") || hasTag(tagSet, "echo") || hasTag(tagSet, "axum") || hasTag(tagSet, "actix") || hasTag(tagSet, "rocket") || hasTag(tagSet, "hono") || hasTag(tagSet, "fastify") || hasTag(tagSet, "express") || hasTag(tagSet, "koa"):
		kind = "backend"
	case hasTag(tagSet, "web"):
		kind = "web"
	case hasTag(tagSet, "python") || hasTag(tagSet, "go") || hasTag(tagSet, "rust") || hasTag(tagSet, "java") || hasTag(tagSet, "kotlin") || hasTag(tagSet, "php") || hasTag(tagSet, "ruby") || hasTag(tagSet, "dotnet") || hasTag(tagSet, "elixir") || hasTag(tagSet, "cpp"):
		kind = "backend"
	case hasAny("git", "git-worktree") || len(tagSet) > 0:
		kind = "library"
	}

	tags := make([]string, 0, len(tagSet))
	for t := range tagSet {
		tags = append(tags, t)
	}
	sort.Strings(tags)
	return kind, tags, isMonorepo
}

func hasTag(set map[string]struct{}, t string) bool {
	_, ok := set[t]
	return ok
}

func inspectGitMetadata(ctx context.Context, dirPath string) gitMetadata {
	run := func(args ...string) *string {
		out, ok := runGitBounded(ctx, dirPath, gitCommandTimeout, args...)
		if !ok || strings.TrimSpace(out) == "" {
			return nil
		}
		val := strings.TrimSpace(out)
		return &val
	}

	topLevel := run("rev-parse", "--show-toplevel")
	if topLevel != nil {
		if resolved, err := filepath.EvalSymlinks(*topLevel); err == nil {
			clean := filepath.Clean(resolved)
			topLevel = &clean
		} else {
			clean := filepath.Clean(*topLevel)
			topLevel = &clean
		}
	}

	commonDir := run("rev-parse", "--path-format=absolute", "--git-common-dir")
	if commonDir != nil {
		if resolved, err := filepath.EvalSymlinks(*commonDir); err == nil {
			clean := filepath.Clean(resolved)
			commonDir = &clean
		} else {
			clean := filepath.Clean(*commonDir)
			commonDir = &clean
		}
	}

	remoteURL := run("config", "--get", "remote.origin.url")

	defaultBranch := run("symbolic-ref", "--short", "refs/remotes/origin/HEAD")
	if defaultBranch != nil {
		trimmed := strings.TrimPrefix(*defaultBranch, "origin/")
		defaultBranch = &trimmed
	} else {
		if cur := run("rev-parse", "--abbrev-ref", "HEAD"); cur != nil && *cur != "HEAD" {
			defaultBranch = cur
		}
	}

	headRef := run("rev-parse", "--short", "HEAD")

	return gitMetadata{
		topLevel:      topLevel,
		commonDir:     commonDir,
		remoteURL:     remoteURL,
		defaultBranch: defaultBranch,
		headRef:       headRef,
	}
}

func runGitBounded(ctx context.Context, dirPath string, timeout time.Duration, args ...string) (string, bool) {
	if ctx.Err() != nil {
		return "", false
	}
	cmdCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	fullArgs := append([]string{"-C", dirPath}, args...)
	cmd := exec.CommandContext(cmdCtx, "git", fullArgs...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_OPTIONAL_LOCKS=0")
	out, err := cmd.Output()
	if err != nil {
		return "", false
	}
	return strings.TrimSpace(string(out)), true
}

func discoverLogos(
	projectDir string,
	meta dirMetadata,
	userLogoRef *string,
	configIcons []string,
	maxBytes int,
) []domain.LogoCandidate {
	candidates := []domain.LogoCandidate{}
	seen := make(map[string]struct{})

	pushCandidate := func(priority int, source, rawPath string) {
		isRemote := isRemoteURL(rawPath)
		resolved := rawPath
		if !isRemote && source != "user" {
			joined := rawPath
			if !filepath.IsAbs(joined) {
				joined = filepath.Join(projectDir, rawPath)
			}
			clean := filepath.Clean(joined)
			if !PathInside(projectDir, clean) {
				return
			}
			eval, err := filepath.EvalSymlinks(clean)
			if err != nil || !PathInside(projectDir, eval) {
				return
			}
			resolved = eval
		}
		if _, ok := seen[resolved]; ok {
			return
		}
		seen[resolved] = struct{}{}
		candidates = append(candidates, domain.LogoCandidate{
			Priority: priority,
			Source:   source,
			Path:     resolved,
		})
	}

	// Priority 1: User-selected logo (never overwritten)
	if userLogoRef != nil && strings.TrimSpace(*userLogoRef) != "" {
		pushCandidate(1, "user", strings.TrimSpace(*userLogoRef))
	}

	// Priority 2: Config file icon/logo
	for _, cfgIcon := range configIcons {
		if strings.TrimSpace(cfgIcon) == "" {
			continue
		}
		joined := filepath.Clean(filepath.Join(projectDir, cfgIcon))
		if PathInside(projectDir, joined) {
			if st, err := os.Stat(joined); err == nil && !st.IsDir() {
				pushCandidate(2, "config", joined)
			}
		}
	}

	// Priority 3: Root directory logo.*, icon.*, favicon.*
	rootFiles := make([]string, 0, len(meta.files))
	for f := range meta.files {
		rootFiles = append(rootFiles, f)
	}
	sort.Strings(rootFiles)
	for _, f := range rootFiles {
		ext := strings.ToLower(filepath.Ext(f))
		if _, ok := imageExtensions[ext]; ok && logoBasenameRe.MatchString(f) {
			pushCandidate(3, "root", filepath.Join(projectDir, f))
		}
	}

	// Priority 4 & 5: Unified bounded BFS across web favicons, multi-module assets, and iOS/Android app icons
	rankWebAssetFile := func(name string) int {
		lower := strings.ToLower(name)
		if strings.HasPrefix(lower, "favicon.") {
			switch {
			case strings.HasSuffix(lower, ".svg"):
				return 0
			case strings.HasSuffix(lower, ".png"):
				return 1
			case strings.HasSuffix(lower, ".ico"):
				return 2
			case strings.HasSuffix(lower, ".webp"):
				return 3
			default:
				return 4
			}
		}
		if strings.HasPrefix(lower, "apple-touch-icon") {
			return 5
		}
		if strings.HasPrefix(lower, "icon.") || strings.HasPrefix(lower, "app-icon.") || strings.HasPrefix(lower, "appicon.") {
			return 6
		}
		return 7
	}

	scoreAppleIconFile := func(dir, name string) int {
		lower := strings.ToLower(name)
		ext := strings.ToLower(filepath.Ext(lower))
		score := 100
		if ext == ".icns" {
			score = -500
		}
		if strings.Contains(lower, "1024") {
			score += 1000
		}
		if strings.Contains(lower, "@3x") {
			score += 500
		} else if strings.Contains(lower, "@2x") {
			score += 300
		}
		dim := 0
		if m := appleDimPairRe.FindStringSubmatch(lower); len(m) > 1 {
			if v, err := strconv.Atoi(m[1]); err == nil {
				dim = v
			}
		} else if m := appleDimSingleRe.FindStringSubmatch(lower); len(m) > 1 {
			if v, err := strconv.Atoi(m[1]); err == nil {
				dim = v
			}
		}
		if dim > 0 {
			score += dim
		}
		if st, err := os.Stat(filepath.Join(dir, name)); err == nil {
			sz := int(st.Size() / 1024)
			if sz > 200 {
				sz = 200
			}
			score += sz
		}
		return score
	}

	rankAndroidIconFile := func(name string) int {
		lower := strings.ToLower(name)
		if strings.Contains(lower, "_background.") {
			return 999
		}
		if androidMainIconRe.MatchString(lower) {
			return 0
		}
		if androidRoundIconRe.MatchString(lower) {
			return 1
		}
		if androidNamedIconRe.MatchString(lower) {
			return 2
		}
		if androidFgIconRe.MatchString(lower) {
			return 3
		}
		return 10
	}

	webAssetDirNames := map[string]bool{"public": true, "static": true, "assets": true, "resources": true}
	excludedLogoDirs := make(map[string]bool, len(DefaultExcludedDirectories))
	for _, dir := range DefaultExcludedDirectories {
		excludedLogoDirs[dir] = true
	}

	type logoQueueItem struct {
		dir           string
		name          string
		relPath       string
		depth         int
		inWebAssetDir bool
		inXcassets    bool
	}
	var logoQueue []logoQueueItem
	rootDirs := make([]string, 0, len(meta.directories))
	for d := range meta.directories {
		rootDirs = append(rootDirs, d)
	}
	sort.Strings(rootDirs)
	for _, dirName := range rootDirs {
		if strings.HasPrefix(dirName, ".") || excludedLogoDirs[dirName] {
			continue
		}
		logoQueue = append(logoQueue, logoQueueItem{
			dir:           filepath.Join(projectDir, dirName),
			name:          dirName,
			relPath:       dirName,
			depth:         1,
			inWebAssetDir: webAssetDirNames[dirName],
			inXcassets:    strings.HasSuffix(strings.ToLower(dirName), ".xcassets"),
		})
	}

	visitedLogoDirs := make(map[string]bool)
	var playstoreIcons []string
	var mobileIconResults []string
	visitedLogoCount := 0
	const maxLogoScanDirs = 400
	const maxLogoScanDepth = 7

	for len(logoQueue) > 0 && visitedLogoCount < maxLogoScanDirs {
		current := logoQueue[0]
		logoQueue = logoQueue[1:]
		if visitedLogoDirs[current.dir] {
			continue
		}
		visitedLogoDirs[current.dir] = true
		visitedLogoCount++

		// 1. iOS / Apple *.appiconset
		if strings.HasSuffix(strings.ToLower(current.name), ".appiconset") {
			entries, err := os.ReadDir(current.dir)
			if err == nil {
				var imgFiles []string
				for _, entry := range entries {
					if entry.IsDir() || entry.Type()&os.ModeSymlink != 0 {
						continue
					}
					ext := strings.ToLower(filepath.Ext(entry.Name()))
					if _, ok := imageExtensions[ext]; ok {
						imgFiles = append(imgFiles, entry.Name())
					}
				}
				sort.Strings(imgFiles)
				if len(imgFiles) > 0 {
					bestName := imgFiles[0]
					bestScore := scoreAppleIconFile(current.dir, bestName)
					for _, candidateName := range imgFiles[1:] {
						s := scoreAppleIconFile(current.dir, candidateName)
						if s > bestScore {
							bestScore = s
							bestName = candidateName
						}
					}
					mobileIconResults = append(mobileIconResults, filepath.Join(current.dir, bestName))
				}
			}
			continue
		}

		// 2. Android res directory
		if current.name == "res" {
			foundInRes := false
			for _, densityDir := range androidDensityDirs {
				targetDir := filepath.Join(current.dir, densityDir)
				entries, err := os.ReadDir(targetDir)
				if err != nil {
					continue
				}
				var imgs []string
				for _, entry := range entries {
					if entry.IsDir() || entry.Type()&os.ModeSymlink != 0 {
						continue
					}
					lower := strings.ToLower(entry.Name())
					if strings.Contains(lower, "_background.") {
						continue
					}
					ext := strings.ToLower(filepath.Ext(lower))
					if ext == ".png" || ext == ".webp" || ext == ".svg" || ext == ".jpg" || ext == ".jpeg" {
						imgs = append(imgs, entry.Name())
					}
				}
				if len(imgs) > 0 {
					sort.Slice(imgs, func(i, j int) bool {
						ri, rj := rankAndroidIconFile(imgs[i]), rankAndroidIconFile(imgs[j])
						if ri != rj {
							return ri < rj
						}
						return imgs[i] < imgs[j]
					})
					mobileIconResults = append(mobileIconResults, filepath.Join(targetDir, imgs[0]))
					foundInRes = true
					break
				}
			}
			if foundInRes {
				continue
			}
		}

		entries, err := os.ReadDir(current.dir)
		if err != nil {
			continue
		}
		var matchedWebFiles []string
		var subDirs []string
		lowerRel := strings.ToLower(filepath.ToSlash(current.relPath))
		isNextAppDir := (current.name == "app" ||
			lowerRel == "src/app" ||
			strings.HasSuffix(lowerRel, "/src/app") ||
			strings.HasSuffix(lowerRel, "/app")) &&
			!strings.Contains(lowerRel, "android")

		for _, entry := range entries {
			if entry.Type()&os.ModeSymlink != 0 {
				continue
			}
			name := entry.Name()
			if !entry.IsDir() {
				if current.inXcassets {
					continue
				}
				if playstoreIconRe.MatchString(name) {
					playstoreIcons = append(playstoreIcons, filepath.Join(current.dir, name))
					continue
				}
				isTargetFavicon := webFaviconRe.MatchString(name)
				isWebAsset := (current.inWebAssetDir || isNextAppDir) && webAssetIconRe.MatchString(name)
				if isTargetFavicon || isWebAsset {
					matchedWebFiles = append(matchedWebFiles, name)
				}
			} else if current.depth < maxLogoScanDepth {
				if strings.HasPrefix(name, ".") || excludedLogoDirs[name] {
					continue
				}
				subDirs = append(subDirs, name)
			}
		}

		sort.Slice(matchedWebFiles, func(i, j int) bool {
			ri, rj := rankWebAssetFile(matchedWebFiles[i]), rankWebAssetFile(matchedWebFiles[j])
			if ri != rj {
				return ri < rj
			}
			return matchedWebFiles[i] < matchedWebFiles[j]
		})
		for _, fileName := range matchedWebFiles {
			pushCandidate(4, "public_assets", filepath.Join(current.dir, fileName))
		}

		sort.Strings(subDirs)
		for _, subName := range subDirs {
			logoQueue = append(logoQueue, logoQueueItem{
				dir:           filepath.Join(current.dir, subName),
				name:          subName,
				relPath:       current.relPath + "/" + subName,
				depth:         current.depth + 1,
				inWebAssetDir: current.inWebAssetDir || webAssetDirNames[subName],
				inXcassets:    current.inXcassets || strings.HasSuffix(strings.ToLower(subName), ".xcassets"),
			})
		}
	}

	for _, p := range append(playstoreIcons, mobileIconResults...) {
		pushCandidate(5, "mobile_icon", p)
	}

	// Priority 6: README image references (strictly capped at 64 KiB)
	for _, readmeName := range []string{"README.md", "readme.md", "Readme.md"} {
		if _, ok := meta.files[readmeName]; !ok {
			continue
		}
		readme, err := BoundedReadConfig(projectDir, readmeName, maxBytes)
		if err != nil {
			break
		}
		var rawRef string
		if m := mdImageRe.FindSubmatch(readme); len(m) > 1 {
			rawRef = string(m[1])
		} else if m := htmlImageRe.FindSubmatch(readme); len(m) > 1 {
			rawRef = string(m[1])
		}
		if rawRef != "" && !strings.HasPrefix(rawRef, "data:") {
			if isRemoteURL(rawRef) {
				pushCandidate(6, "readme", rawRef)
			} else {
				cleanRef := strings.SplitN(strings.SplitN(rawRef, "?", 2)[0], "#", 2)[0]
				resolved := filepath.Clean(filepath.Join(projectDir, cleanRef))
				if PathInside(projectDir, resolved) {
					if st, err := os.Stat(resolved); err == nil && !st.IsDir() {
						pushCandidate(6, "readme", resolved)
					}
				}
			}
		}
		break
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		return candidates[i].Priority < candidates[j].Priority
	})
	return candidates
}

func cacheLogoThumbnail(ctx context.Context, art *store.ArtifactStore, sourcePath, projectID string) *string {
	if art == nil {
		return nil
	}
	st, err := os.Stat(sourcePath)
	if err != nil || st.IsDir() || st.Size() <= 0 || st.Size() > MaxLogoThumbnailBytes {
		return nil
	}
	content, err := os.ReadFile(sourcePath)
	if err != nil {
		return nil
	}
	ext := strings.ToLower(filepath.Ext(sourcePath))
	if ext == "" {
		ext = ".png"
	}
	artifactID := "logo_" + sha256Hex([]byte(projectID+":"+sourcePath))[:20]
	rec, err := art.Put(ctx, store.PutArtifactInput{
		ID:        artifactID,
		Kind:      "logo_thumbnail",
		Content:   content,
		Extension: ext,
		Metadata: map[string]any{
			"projectId":  projectID,
			"sourcePath": sourcePath,
		},
	})
	if err != nil {
		return nil
	}
	return &rec.ID
}

// MergeIncrementalProject updates auto-detected metadata on rescan without ever overwriting user overrides.
func MergeIncrementalProject(
	existing domain.ProjectInstance,
	cand domain.ProjectCandidate,
	resetAutoDetection bool,
) domain.ProjectInstance {
	now := nowISO()
	nextStatus := existing.Status
	if existing.Status == "missing" || existing.Status == "unavailable" {
		nextStatus = "active"
	}

	gitCommonDir := cand.GitCommonDir
	if gitCommonDir == nil {
		gitCommonDir = existing.GitCommonDir
	}
	remoteURL := cand.RemoteURL
	if remoteURL == nil {
		remoteURL = existing.RemoteURL
	}
	defaultBranch := cand.DefaultBranch
	if defaultBranch == nil {
		defaultBranch = existing.DefaultBranch
	}
	var logoArtifactID *string
	for _, lc := range cand.LogoCandidates {
		if lc.ArtifactID != nil {
			logoArtifactID = lc.ArtifactID
			break
		}
	}
	if logoArtifactID == nil {
		logoArtifactID = existing.LogoArtifactID
	}

	out := existing
	out.StableKey = stableProjectKey(existing.HostID, cand.RealPath, gitCommonDir)
	out.WorkspaceRoot = cand.WorkspaceRoot
	out.GitCommonDir = gitCommonDir
	out.RemoteURL = remoteURL
	out.DefaultBranch = defaultBranch
	out.ScanFingerprint = cand.Fingerprint
	out.DerivedTags = append([]string{}, cand.DerivedTags...)
	out.LogoArtifactID = logoArtifactID
	out.Status = nextStatus
	lastSeen := cand.DiscoveredAt
	out.LastSeenAt = &lastSeen
	out.UpdatedAt = now

	if resetAutoDetection {
		out.Name = filepath.Base(cand.RealPath)
		out.Kind = cand.ProjectKind
		out.LogoRef = cand.LogoRef
	} else if cand.LogoRef != nil {
		out.LogoRef = cand.LogoRef
	}
	return out
}

// CandidateToProject promotes a confirmed candidate into a ProjectInstance.
func CandidateToProject(
	cand domain.ProjectCandidate,
	group domain.ProjectRootGroup,
	nameOverride *string,
	userTags []string,
	aliases []string,
	userLogoRef *string,
) domain.ProjectInstance {
	stableKey := stableProjectKey(group.HostID, cand.RealPath, cand.GitCommonDir)
	now := nowISO()
	name := filepath.Base(cand.RealPath)
	if nameOverride != nil && strings.TrimSpace(*nameOverride) != "" {
		name = strings.TrimSpace(*nameOverride)
	}
	if userTags == nil {
		userTags = []string{}
	} else {
		userTags = append([]string{}, userTags...)
	}
	if aliases == nil {
		aliases = []string{}
	} else {
		aliases = append([]string{}, aliases...)
	}
	var logoArtifactID *string
	for _, lc := range cand.LogoCandidates {
		if lc.ArtifactID != nil {
			logoArtifactID = lc.ArtifactID
			break
		}
	}
	lastSeen := cand.DiscoveredAt
	return domain.ProjectInstance{
		ID:              stableID("project", stableKey),
		RootGroupID:     cand.RootGroupID,
		HostID:          group.HostID,
		StableKey:       stableKey,
		Name:            name,
		RealPath:        cand.RealPath,
		WorkspaceRoot:   cand.WorkspaceRoot,
		GitCommonDir:    cand.GitCommonDir,
		RemoteURL:       cand.RemoteURL,
		DefaultBranch:   cand.DefaultBranch,
		ScanFingerprint: cand.Fingerprint,
		Kind:            cand.ProjectKind,
		DerivedTags:     append([]string{}, cand.DerivedTags...),
		UserTags:        userTags,
		Aliases:         aliases,
		LogoRef:         cand.LogoRef,
		UserLogoRef:     userLogoRef,
		LogoArtifactID:  logoArtifactID,
		Status:          "active",
		HealthStatus:    "unknown",
		LastSeenAt:      &lastSeen,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
}

func stableID(prefix, value string) string {
	return prefix + "_" + sha256Hex([]byte(value))[:24]
}

func stableProjectKey(hostID, realPath string, gitCommonDir *string) string {
	gcd := ""
	if gitCommonDir != nil {
		gcd = *gitCommonDir
	}
	return hostID + "::" + realPath + "::" + gcd
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func isRemoteURL(s string) bool {
	return strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://")
}

func hasSuffixEntry(set map[string]struct{}, suffix string) bool {
	for k := range set {
		if strings.HasSuffix(k, suffix) {
			return true
		}
	}
	return false
}

func appendUniqueString(slice []string, item string) []string {
	for _, v := range slice {
		if v == item {
			return slice
		}
	}
	return append(slice, item)
}

func ptrVal(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func nowISO() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}
