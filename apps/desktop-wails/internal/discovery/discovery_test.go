package discovery

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

func openDiscoveryTestStore(t *testing.T) (*store.Store, *Service) {
	t.Helper()
	tmp := t.TempDir()
	st, err := store.Open(context.Background(), store.Options{
		DBPath:       filepath.Join(tmp, "botvis-control-plane.db"),
		ArtifactsDir: filepath.Join(tmp, "artifacts"),
	})
	if err != nil {
		t.Fatalf("open test store: %v", err)
	}
	t.Cleanup(func() {
		_ = st.Close()
	})
	return st, NewService(st, "local-test")
}

func runGitTestCmd(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v failed in %s: %v\n%s", args, dir, err, string(out))
	}
	return strings.TrimSpace(string(out))
}

func initTestGitRepo(t *testing.T, dir string, remoteURL string) {
	t.Helper()
	runGitTestCmd(t, dir, "init", "-q", "-b", "main")
	runGitTestCmd(t, dir, "config", "user.email", "test@botvis.dev")
	runGitTestCmd(t, dir, "config", "user.name", "Botvis Test")
	if remoteURL != "" {
		runGitTestCmd(t, dir, "remote", "add", "origin", remoteURL)
	}
	runGitTestCmd(t, dir, "add", ".")
	runGitTestCmd(t, dir, "commit", "-q", "-m", "initial commit")
}

func mustMkdirAll(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(path, 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", path, err)
	}
}

func mustWriteFile(t *testing.T, path string, data []byte) {
	t.Helper()
	mustMkdirAll(t, filepath.Dir(path))
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func TestRootGroupCRUDAndEvents(t *testing.T) {
	ctx := context.Background()
	st, svc := openDiscoveryTestStore(t)

	// Empty path rejected with ValidationError.
	if _, err := svc.CreateRootGroup(ctx, domain.CreateRootGroupInput{Path: "   "}); err == nil {
		t.Fatalf("expected error for empty path")
	} else {
		var ve *domain.ValidationError
		if !errors.As(err, &ve) {
			t.Fatalf("expected ValidationError, got %T: %v", err, err)
		}
	}

	rootDir := t.TempDir()
	group, err := svc.CreateRootGroup(ctx, domain.CreateRootGroupInput{
		Name:     "Workspace",
		Path:     rootDir,
		MaxDepth: 99, // clamped to 3
	})
	if err != nil {
		t.Fatalf("CreateRootGroup failed: %v", err)
	}
	if group.MaxDepth != 3 || group.HostID != "local-test" || group.Status != "idle" {
		t.Fatalf("unexpected created group: %+v", group)
	}

	// Duplicate path rejected with ConflictError.
	if _, err := svc.CreateRootGroup(ctx, domain.CreateRootGroupInput{Path: rootDir}); err == nil {
		t.Fatalf("expected duplicate ConflictError")
	} else {
		var ce *domain.ConflictError
		if !errors.As(err, &ce) {
			t.Fatalf("expected ConflictError, got %T: %v", err, err)
		}
	}

	groups, err := svc.ListRootGroups(ctx)
	if err != nil || len(groups) != 1 || groups[0].ID != group.ID {
		t.Fatalf("ListRootGroups unexpected: %+v err=%v", groups, err)
	}

	events, err := st.Events().List(ctx, domain.EventFilter{AggregateID: group.ID})
	if err != nil || len(events) == 0 || events[0].Type != "project_root_group.created" {
		t.Fatalf("expected project_root_group.created event, got %+v err=%v", events, err)
	}

	if err := svc.DeleteRootGroup(ctx, group.ID); err != nil {
		t.Fatalf("DeleteRootGroup failed: %v", err)
	}
	groupsAfter, err := svc.ListRootGroups(ctx)
	if err != nil || len(groupsAfter) != 0 {
		t.Fatalf("expected 0 groups after delete, got %+v err=%v", groupsAfter, err)
	}
	if err := svc.DeleteRootGroup(ctx, group.ID); err == nil {
		t.Fatalf("expected NotFoundError deleting missing group")
	}
}

func TestThreeLevelDepthBoundaryAndExclusions(t *testing.T) {
	ctx := context.Background()
	_, svc := openDiscoveryTestStore(t)

	root := t.TempDir()
	mustWriteFile(t, filepath.Join(root, "l1", "l2", "l3", "go.mod"), []byte("module example.com/level3\n"))
	mustWriteFile(t, filepath.Join(root, "l1", "l2", "l3", "l4", "go.mod"), []byte("module example.com/level4\n"))

	excludedDirs := []string{
		"node_modules", ".git", "dist", "build", "target",
		".venv", "__pycache__", ".next", ".turbo", "vendor", ".cache", "Pods",
	}
	for _, ex := range excludedDirs {
		mustWriteFile(t, filepath.Join(root, ex, "hidden-app", "package.json"), []byte(`{"name":"hidden"}`))
	}

	group, err := svc.CreateRootGroup(ctx, domain.CreateRootGroupInput{
		Name:     "DepthTest",
		Path:     root,
		MaxDepth: 99,
	})
	if err != nil {
		t.Fatalf("CreateRootGroup: %v", err)
	}

	res, err := svc.ScanRootGroup(ctx, group.ID)
	if err != nil {
		t.Fatalf("ScanRootGroup: %v", err)
	}

	foundL3 := false
	for _, c := range res.Candidates {
		if strings.HasSuffix(c.RealPath, filepath.Join("l1", "l2", "l3")) {
			foundL3 = true
		}
		if strings.HasSuffix(c.RealPath, filepath.Join("l1", "l2", "l3", "l4")) {
			t.Fatalf("depth 4 project %q should NOT be discovered", c.RealPath)
		}
		if strings.Contains(c.RealPath, "hidden-app") {
			t.Fatalf("excluded project %q should NOT be discovered", c.RealPath)
		}
	}
	if !foundL3 {
		t.Fatalf("expected depth-3 project l1/l2/l3 to be discovered; candidates=%+v", res.Candidates)
	}

	// Verify explicit maxDepth=1 stops at depth 1.
	root1 := t.TempDir()
	mustWriteFile(t, filepath.Join(root1, "d1", "go.mod"), []byte("module example.com/d1\n"))
	mustWriteFile(t, filepath.Join(root1, "d1", "d2", "go.mod"), []byte("module example.com/d2\n"))
	g1, err := svc.CreateRootGroup(ctx, domain.CreateRootGroupInput{Path: root1, MaxDepth: 1})
	if err != nil {
		t.Fatalf("CreateRootGroup maxDepth=1: %v", err)
	}
	res1, err := svc.ScanRootGroup(ctx, g1.ID)
	if err != nil {
		t.Fatalf("ScanRootGroup maxDepth=1: %v", err)
	}
	if len(res1.Candidates) != 1 || !strings.HasSuffix(res1.Candidates[0].RealPath, string(filepath.Separator)+"d1") {
		t.Fatalf("expected only depth-1 candidate, got %+v", res1.Candidates)
	}
}

func TestSymlinkEscapeRejectionAndCycleSafety(t *testing.T) {
	ctx := context.Background()
	_, svc := openDiscoveryTestStore(t)

	root := t.TempDir()
	outside := t.TempDir()
	mustWriteFile(t, filepath.Join(outside, "package.json"), []byte(`{"name":"outside-secret"}`))
	mustWriteFile(t, filepath.Join(outside, "leak.json"), []byte(`{"secret":"nope"}`))

	// Symlink directory pointing outside root (depth 1 and depth 2).
	if err := os.Symlink(outside, filepath.Join(root, "external-link")); err != nil {
		t.Fatalf("symlink external-link: %v", err)
	}
	mustMkdirAll(t, filepath.Join(root, "nested"))
	if err := os.Symlink(outside, filepath.Join(root, "nested", "external-nested")); err != nil {
		t.Fatalf("symlink external-nested: %v", err)
	}

	// Internal symlink cycle + symlinked config file pointing outside directory.
	loopDir := filepath.Join(root, "loop-a")
	mustWriteFile(t, filepath.Join(loopDir, "Cargo.toml"), []byte("[package]\nname = \"loop-a\"\n"))
	if err := os.Symlink(loopDir, filepath.Join(loopDir, "self-link")); err != nil {
		t.Fatalf("symlink self-link: %v", err)
	}
	if err := os.Symlink(filepath.Join(outside, "leak.json"), filepath.Join(loopDir, "package.json")); err != nil {
		t.Fatalf("symlink leak config: %v", err)
	}

	// Verify BoundedReadConfig rejects symlink pointing outside loopDir.
	if _, err := BoundedReadConfig(loopDir, "package.json", MaxMetadataBytes); err == nil {
		t.Fatalf("expected BoundedReadConfig to reject external config symlink")
	}

	group, err := svc.CreateRootGroup(ctx, domain.CreateRootGroupInput{Path: root})
	if err != nil {
		t.Fatalf("CreateRootGroup: %v", err)
	}
	res, err := svc.ScanRootGroup(ctx, group.ID)
	if err != nil {
		t.Fatalf("ScanRootGroup: %v", err)
	}

	if len(res.Candidates) != 1 || !strings.HasSuffix(res.Candidates[0].RealPath, string(filepath.Separator)+"loop-a") {
		t.Fatalf("expected only loop-a discovered once, got %+v", res.Candidates)
	}
}

func TestBoundedConfigReads64KiBCap(t *testing.T) {
	ctx := context.Background()
	_, svc := openDiscoveryTestStore(t)

	root := t.TempDir()
	projDir := filepath.Join(root, "huge-proj")
	mustMkdirAll(t, projDir)

	// Non-whitelisted file rejected.
	mustWriteFile(t, filepath.Join(projDir, ".env"), []byte("SECRET=123\n"))
	if _, err := BoundedReadConfig(projDir, ".env", MaxMetadataBytes); err == nil {
		t.Fatalf("expected non-whitelisted .env to be rejected")
	}

	// Whitelisted .tf file allowed and strictly capped at 64 KiB.
	tfBig := bytes.Repeat([]byte("# comment\n"), 10000) // ~100 KiB
	mustWriteFile(t, filepath.Join(projDir, "main.tf"), tfBig)
	readTF, err := BoundedReadConfig(projDir, "main.tf", 1024*1024) // caller asks >64KiB, still capped at 64KiB
	if err != nil {
		t.Fatalf("BoundedReadConfig main.tf: %v", err)
	}
	if len(readTF) != MaxMetadataBytes {
		t.Fatalf("expected strict 64 KiB cap (%d bytes), got %d", MaxMetadataBytes, len(readTF))
	}

	// README.md > 64 KiB with image URL placed AFTER byte 65536 must NOT be discovered.
	padding := strings.Repeat("a", MaxMetadataBytes+512)
	readme := "# Huge Readme\n" + padding + "\n![AfterCap](https://evil.example/after64k.png)\n"
	mustWriteFile(t, filepath.Join(projDir, "README.md"), []byte(readme))

	// package.json > 64 KiB with "next" dependency placed AFTER byte 65536 must NOT be parsed as nextjs.
	pkgPrefix := `{"name":"huge-proj","pad":"`
	pkgPad := strings.Repeat("x", MaxMetadataBytes+256)
	pkgSuffix := `","dependencies":{"next":"15.0.0"}}`
	mustWriteFile(t, filepath.Join(projDir, "package.json"), []byte(pkgPrefix+pkgPad+pkgSuffix))

	group, err := svc.CreateRootGroup(ctx, domain.CreateRootGroupInput{Path: root})
	if err != nil {
		t.Fatalf("CreateRootGroup: %v", err)
	}
	res, err := svc.ScanRootGroup(ctx, group.ID)
	if err != nil {
		t.Fatalf("ScanRootGroup: %v", err)
	}
	if len(res.Candidates) != 1 {
		t.Fatalf("expected 1 candidate, got %d", len(res.Candidates))
	}
	cand := res.Candidates[0]
	for _, tag := range cand.DerivedTags {
		if tag == "nextjs" {
			t.Fatalf("nextjs dependency after 64 KiB cap should NOT have been parsed")
		}
	}
	for _, lc := range cand.LogoCandidates {
		if strings.Contains(lc.Path, "after64k.png") {
			t.Fatalf("README image after 64 KiB cap should NOT have been discovered")
		}
	}
}

func TestMultiFrameworkGitWorktreeLogosAndMonorepo(t *testing.T) {
	ctx := context.Background()
	st, svc := openDiscoveryTestStore(t)

	root := t.TempDir()

	// 1. Next.js + Git + 6-tier logos
	nextDir := filepath.Join(root, "next-web")
	mustWriteFile(t, filepath.Join(nextDir, "package.json"), []byte(`{"name":"next-web","icon":"./custom-icon.png","dependencies":{"next":"15.0.0"}}`))
	mustWriteFile(t, filepath.Join(nextDir, "next.config.mjs"), []byte("export default {};\n"))
	mustWriteFile(t, filepath.Join(nextDir, "custom-icon.png"), []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a})
	mustWriteFile(t, filepath.Join(nextDir, "logo.svg"), []byte("<svg/>"))
	mustWriteFile(t, filepath.Join(nextDir, "public", "favicon.ico"), []byte("ico"))
	mustWriteFile(t, filepath.Join(nextDir, "README.md"), []byte("![Banner](https://botvis.dev/banner.png)\n"))
	initTestGitRepo(t, nextDir, "https://github.com/botvis/next-web.git")

	// 2. Git worktree of next-web
	wtDir := filepath.Join(root, "next-web-wt")
	runGitTestCmd(t, nextDir, "worktree", "add", "-q", "-b", "feat/wt", wtDir)

	// 3. Monorepo + package
	monoDir := filepath.Join(root, "mono-repo")
	mustWriteFile(t, filepath.Join(monoDir, "package.json"), []byte(`{"name":"mono","workspaces":["packages/*"]}`))
	mustWriteFile(t, filepath.Join(monoDir, "pnpm-workspace.yaml"), []byte("packages:\n  - packages/*\n"))
	mustWriteFile(t, filepath.Join(monoDir, "packages", "pkg-a", "package.json"), []byte(`{"name":"pkg-a"}`))

	// 4. Apple / Xcode / Swift + mobile_icon
	appleDir := filepath.Join(root, "mac-tool")
	mustMkdirAll(t, filepath.Join(appleDir, "MacTool.xcodeproj"))
	mustWriteFile(t, filepath.Join(appleDir, "Package.swift"), []byte("// swift-tools-version: 6.0\n"))
	mustWriteFile(t, filepath.Join(appleDir, "Assets.xcassets", "AppIcon.appiconset", "icon.png"), []byte{1, 2, 3, 4})

	// 5. Infra (Terraform + K8s + Docker)
	infraDir := filepath.Join(root, "infra-stack")
	mustWriteFile(t, filepath.Join(infraDir, "main.tf"), []byte(`terraform { required_version = ">= 1.5" }`))
	mustWriteFile(t, filepath.Join(infraDir, "Chart.yaml"), []byte("apiVersion: v2\nname: stack\n"))
	mustWriteFile(t, filepath.Join(infraDir, "Dockerfile"), []byte("FROM alpine:3.20\n"))
	mustWriteFile(t, filepath.Join(infraDir, "docker-compose.yml"), []byte("services: {}\n"))

	// 6. Flutter
	flutterDir := filepath.Join(root, "flutter-app")
	mustMkdirAll(t, filepath.Join(flutterDir, "ios"))
	mustWriteFile(t, filepath.Join(flutterDir, "pubspec.yaml"), []byte("name: flutter_app\n"))

	// 7. Pending non-git python
	pendingDir := filepath.Join(root, "pending-py")
	mustWriteFile(t, filepath.Join(pendingDir, "requirements.txt"), []byte("fastapi==0.115.0\n"))

	group, err := svc.CreateRootGroup(ctx, domain.CreateRootGroupInput{Name: "Multi", Path: root})
	if err != nil {
		t.Fatalf("CreateRootGroup: %v", err)
	}
	res, err := svc.ScanRootGroup(ctx, group.ID)
	if err != nil {
		t.Fatalf("ScanRootGroup: %v", err)
	}
	if res.RootGroup.Status != "needs_review" {
		t.Fatalf("expected rootGroup status needs_review due to pending-py, got %q", res.RootGroup.Status)
	}

	byName := map[string]domain.ProjectCandidate{}
	for _, c := range res.Candidates {
		byName[filepath.Base(c.RealPath)] = c
	}

	nextCand, ok := byName["next-web"]
	if !ok {
		t.Fatalf("next-web candidate missing")
	}
	if nextCand.ProjectKind != "web" || nextCand.ReviewState != "confirmed_project" {
		t.Fatalf("unexpected next-web candidate: %+v", nextCand)
	}
	if nextCand.RemoteURL == nil || *nextCand.RemoteURL != "https://github.com/botvis/next-web.git" {
		t.Fatalf("unexpected remoteURL: %v", nextCand.RemoteURL)
	}
	if nextCand.DefaultBranch == nil || *nextCand.DefaultBranch != "main" {
		t.Fatalf("unexpected defaultBranch: %v", nextCand.DefaultBranch)
	}
	if nextCand.GitCommonDir == nil || !strings.HasSuffix(*nextCand.GitCommonDir, filepath.Join("next-web", ".git")) {
		t.Fatalf("unexpected gitCommonDir: %v", nextCand.GitCommonDir)
	}
	if len(nextCand.LogoCandidates) < 4 {
		t.Fatalf("expected config, root, public_assets, readme logo candidates, got %+v", nextCand.LogoCandidates)
	}
	if nextCand.LogoCandidates[0].Priority != 2 || nextCand.LogoCandidates[0].Source != "config" {
		t.Fatalf("expected priority 2 config logo first, got %+v", nextCand.LogoCandidates[0])
	}
	if nextCand.LogoCandidates[0].ArtifactID == nil {
		t.Fatalf("expected logo thumbnail to be cached in ArtifactStore")
	}
	if _, _, err := st.Artifacts().Read(ctx, *nextCand.LogoCandidates[0].ArtifactID); err != nil {
		t.Fatalf("read cached logo artifact: %v", err)
	}

	wtCand, ok := byName["next-web-wt"]
	if !ok {
		t.Fatalf("worktree candidate missing")
	}
	if wtCand.GitCommonDir == nil || !strings.HasSuffix(*wtCand.GitCommonDir, filepath.Join("next-web", ".git")) {
		t.Fatalf("worktree gitCommonDir should point to main .git, got %v", wtCand.GitCommonDir)
	}
	if !contains(wtCand.DerivedTags, "worktree") {
		t.Fatalf("expected worktree tag in %v", wtCand.DerivedTags)
	}

	monoCand := byName["mono-repo"]
	if monoCand.Kind != "container" || !contains(monoCand.DerivedTags, "monorepo") {
		t.Fatalf("unexpected mono-repo candidate: %+v", monoCand)
	}

	appleCand := byName["mac-tool"]
	if appleCand.ProjectKind != "desktop" || !contains(appleCand.DerivedTags, "apple") || !contains(appleCand.DerivedTags, "swift") {
		t.Fatalf("unexpected mac-tool candidate: %+v", appleCand)
	}
	if len(appleCand.LogoCandidates) == 0 || appleCand.LogoCandidates[0].Priority != 5 {
		t.Fatalf("expected priority 5 mobile_icon for mac-tool, got %+v", appleCand.LogoCandidates)
	}

	infraCand := byName["infra-stack"]
	if infraCand.ProjectKind != "infra" || !contains(infraCand.DerivedTags, "terraform") || !contains(infraCand.DerivedTags, "kubernetes") || !contains(infraCand.DerivedTags, "docker") {
		t.Fatalf("unexpected infra-stack candidate: %+v", infraCand)
	}

	flutterCand := byName["flutter-app"]
	if flutterCand.ProjectKind != "app" || !contains(flutterCand.DerivedTags, "flutter") {
		t.Fatalf("unexpected flutter-app candidate: %+v", flutterCand)
	}

	pendingCand := byName["pending-py"]
	if pendingCand.ReviewState != "pending" {
		t.Fatalf("expected pending-py to be pending, got %q", pendingCand.ReviewState)
	}
}

func TestDeepMultiModuleFaviconMobileIconsAndExpandedFrameworks(t *testing.T) {
	ctx := context.Background()
	_, svc := openDiscoveryTestStore(t)

	root := t.TempDir()

	// 1. Deep multi-module favicon (depth 6 under project root) + Spring Boot
	portalDir := filepath.Join(root, "deep-portal")
	mustWriteFile(t, filepath.Join(portalDir, "pom.xml"), []byte("<project><artifactId>spring-boot-starter-web</artifactId></project>"))
	mustWriteFile(t, filepath.Join(portalDir, "modules", "portal-web", "src", "main", "resources", "static", "favicon.ico"), []byte("ico"))

	// 2. Native iOS Images.xcassets/AppIcon.appiconset preferring 1024px over 20x20
	iosDir := filepath.Join(root, "ios-native")
	mustWriteFile(t, filepath.Join(iosDir, "Package.swift"), []byte("// swift-tools-version: 6.0\n"))
	mustWriteFile(t, filepath.Join(iosDir, "ios", "MyApp", "Podfile"), []byte("platform :ios, '17.0'\n"))
	mustWriteFile(t, filepath.Join(iosDir, "ios", "MyApp", "Images.xcassets", "AppIcon.appiconset", "AppIcon-20x20.png"), []byte{1, 2})
	mustWriteFile(t, filepath.Join(iosDir, "ios", "MyApp", "Images.xcassets", "AppIcon.appiconset", "AppIcon-1024.png"), []byte{1, 2, 3, 4})

	// 3. Modern Android mipmap-xxhdpi/ic_launcher.webp skipping ic_launcher_background.webp
	androidDir := filepath.Join(root, "android-modern")
	mustWriteFile(t, filepath.Join(androidDir, "settings.gradle.kts"), []byte(`rootProject.name = "android-modern"`))
	mustWriteFile(t, filepath.Join(androidDir, "app", "src", "main", "AndroidManifest.xml"), []byte("<manifest/>"))
	mustWriteFile(t, filepath.Join(androidDir, "app", "src", "main", "res", "mipmap-xxhdpi", "ic_launcher_background.webp"), []byte{1, 1})
	mustWriteFile(t, filepath.Join(androidDir, "app", "src", "main", "res", "mipmap-xxhdpi", "ic_launcher.webp"), []byte{2, 2})

	// 4. Vue + FastAPI frameworks
	vueDir := filepath.Join(root, "vue-app")
	mustWriteFile(t, filepath.Join(vueDir, "package.json"), []byte(`{"name":"vue-app","dependencies":{"vue":"3.5.0"}}`))
	fastapiDir := filepath.Join(root, "fastapi-svc")
	mustWriteFile(t, filepath.Join(fastapiDir, "pyproject.toml"), []byte("[project]\nname=\"fastapi-svc\"\ndependencies=[\"fastapi>=0.115\"]\n"))

	group, err := svc.CreateRootGroup(ctx, domain.CreateRootGroupInput{Name: "DeepAndMobile", Path: root})
	if err != nil {
		t.Fatalf("CreateRootGroup: %v", err)
	}
	res, err := svc.ScanRootGroup(ctx, group.ID)
	if err != nil {
		t.Fatalf("ScanRootGroup: %v", err)
	}

	byName := map[string]domain.ProjectCandidate{}
	for _, c := range res.Candidates {
		byName[filepath.Base(c.RealPath)] = c
	}

	portalCand := byName["deep-portal"]
	if !contains(portalCand.DerivedTags, "spring-boot") || !contains(portalCand.DerivedTags, "java") {
		t.Fatalf("expected spring-boot & java tags, got %v", portalCand.DerivedTags)
	}
	if portalCand.LogoRef == nil || !strings.HasSuffix(*portalCand.LogoRef, filepath.Join("modules", "portal-web", "src", "main", "resources", "static", "favicon.ico")) {
		t.Fatalf("expected deep multi-module favicon.ico, got %v", portalCand.LogoRef)
	}

	iosCand := byName["ios-native"]
	if !contains(iosCand.DerivedTags, "ios") || !contains(iosCand.DerivedTags, "swift") {
		t.Fatalf("expected ios & swift tags, got %v", iosCand.DerivedTags)
	}
	if iosCand.LogoRef == nil || !strings.HasSuffix(*iosCand.LogoRef, "AppIcon-1024.png") {
		t.Fatalf("expected AppIcon-1024.png, got %v", iosCand.LogoRef)
	}

	androidCand := byName["android-modern"]
	if !contains(androidCand.DerivedTags, "android") {
		t.Fatalf("expected android tag, got %v", androidCand.DerivedTags)
	}
	if androidCand.LogoRef == nil || !strings.HasSuffix(*androidCand.LogoRef, filepath.Join("mipmap-xxhdpi", "ic_launcher.webp")) {
		t.Fatalf("expected mipmap-xxhdpi/ic_launcher.webp, got %v", androidCand.LogoRef)
	}

	vueCand := byName["vue-app"]
	if !contains(vueCand.DerivedTags, "vue") || !contains(vueCand.DerivedTags, "web") {
		t.Fatalf("expected vue & web tags, got %v", vueCand.DerivedTags)
	}

	fastCand := byName["fastapi-svc"]
	if fastCand.ProjectKind != "backend" || !contains(fastCand.DerivedTags, "fastapi") || !contains(fastCand.DerivedTags, "python") {
		t.Fatalf("expected fastapi & python backend tags, got kind=%s tags=%v", fastCand.ProjectKind, fastCand.DerivedTags)
	}
}

func TestConfirmIgnorePreserveOverridesAndMissingRecovery(t *testing.T) {
	ctx := context.Background()
	st, svc := openDiscoveryTestStore(t)

	root := t.TempDir()
	pendingDir := filepath.Join(root, "pending-api")
	ignoredDir := filepath.Join(root, "ignored-scratch")
	folderDir := filepath.Join(root, "notes-folder")
	mustWriteFile(t, filepath.Join(pendingDir, "requirements.txt"), []byte("fastapi==0.115.0\n"))
	mustWriteFile(t, filepath.Join(ignoredDir, "Dockerfile"), []byte("FROM alpine:3.20\n"))
	mustWriteFile(t, filepath.Join(folderDir, "Dockerfile"), []byte("FROM alpine:3.20\n"))

	group, err := svc.CreateRootGroup(ctx, domain.CreateRootGroupInput{Path: root})
	if err != nil {
		t.Fatalf("CreateRootGroup: %v", err)
	}
	scan1, err := svc.ScanRootGroup(ctx, group.ID)
	if err != nil {
		t.Fatalf("ScanRootGroup 1: %v", err)
	}
	if len(scan1.PromotedProjects) != 0 {
		t.Fatalf("expected 0 auto-promoted projects, got %d", len(scan1.PromotedProjects))
	}

	candByBase := map[string]domain.ProjectCandidate{}
	for _, c := range scan1.Candidates {
		candByBase[filepath.Base(c.RealPath)] = c
	}

	// Confirm pending-api with user overrides.
	customName := "Billing Python API"
	userLogo := "/custom/user/billing.png"
	confRes, err := svc.ConfirmCandidate(ctx, candByBase["pending-api"].ID, domain.ConfirmCandidateInput{
		Decision:    "confirmed_project",
		Name:        &customName,
		UserTags:    []string{"vip", "billing"},
		Aliases:     []string{"bill-api"},
		UserLogoRef: &userLogo,
	})
	if err != nil {
		t.Fatalf("ConfirmCandidate: %v", err)
	}
	if confRes.Project == nil || confRes.Project.Name != customName {
		t.Fatalf("unexpected confirmed project: %+v", confRes.Project)
	}

	// Ignore ignored-scratch and confirm notes-folder as folder.
	if _, err := svc.IgnoreCandidate(ctx, candByBase["ignored-scratch"].ID); err != nil {
		t.Fatalf("IgnoreCandidate: %v", err)
	}
	if _, err := svc.ConfirmCandidate(ctx, candByBase["notes-folder"].ID, domain.ConfirmCandidateInput{
		Decision: "confirmed_folder",
	}); err != nil {
		t.Fatalf("ConfirmCandidate folder: %v", err)
	}

	// Upgrade pending-api on disk (add go.mod -> changes derivedTags) and rescan!
	mustWriteFile(t, filepath.Join(pendingDir, "go.mod"), []byte("module example.com/billing\n"))
	// Also upgrade ignored-scratch to high-confidence git repo -> MUST remain ignored and NOT promote!
	mustWriteFile(t, filepath.Join(ignoredDir, "go.mod"), []byte("module example.com/ignored\n"))
	initTestGitRepo(t, ignoredDir, "")

	scan2, err := svc.ScanRootGroup(ctx, group.ID)
	if err != nil {
		t.Fatalf("ScanRootGroup 2: %v", err)
	}

	// Ignored and folder decisions must survive rescan.
	candsAfter, err := svc.ListCandidates(ctx, group.ID, "")
	if err != nil {
		t.Fatalf("ListCandidates: %v", err)
	}
	for _, c := range candsAfter {
		switch filepath.Base(c.RealPath) {
		case "ignored-scratch":
			if c.ReviewState != "ignored" {
				t.Fatalf("ignored candidate was resurrected to %q", c.ReviewState)
			}
		case "notes-folder":
			if c.ReviewState != "confirmed_folder" {
				t.Fatalf("folder candidate changed to %q", c.ReviewState)
			}
		case "pending-api":
			if c.ReviewState != "confirmed_project" {
				t.Fatalf("confirmed candidate regressed to %q", c.ReviewState)
			}
			if len(c.LogoCandidates) == 0 || c.LogoCandidates[0].Priority != 1 || c.LogoCandidates[0].Source != "user" {
				t.Fatalf("expected priority 1 user logo candidate on rescan, got %+v", c.LogoCandidates)
			}
		}
	}
	if len(scan2.PromotedProjects) != 0 {
		t.Fatalf("expected 0 newly promoted projects on rescan, got %+v", scan2.PromotedProjects)
	}

	// Confirmed project must preserve user overrides and update derivedTags.
	projAfter, err := svc.GetProject(ctx, confRes.Project.ID)
	if err != nil || projAfter == nil {
		t.Fatalf("GetProject: %v", err)
	}
	if projAfter.Name != customName ||
		strings.Join(projAfter.UserTags, ",") != "vip,billing" ||
		strings.Join(projAfter.Aliases, ",") != "bill-api" ||
		projAfter.UserLogoRef == nil || *projAfter.UserLogoRef != userLogo {
		t.Fatalf("user overrides lost on rescan: %+v", projAfter)
	}
	if !contains(projAfter.DerivedTags, "go") || !contains(projAfter.DerivedTags, "python") {
		t.Fatalf("expected refreshed derivedTags (go, python), got %v", projAfter.DerivedTags)
	}

	// UpdateProject + SearchProjects.
	updatedProj, err := svc.UpdateProject(ctx, projAfter.ID, domain.UpdateProjectInput{
		UserTags: []string{"vip", "tier1"},
		Aliases:  []string{"bill-api", "billing"},
	})
	if err != nil {
		t.Fatalf("UpdateProject: %v", err)
	}
	foundByTag, err := svc.SearchProjects(ctx, domain.ProjectSearchFilter{Tag: "tier1", Q: "billing"})
	if err != nil || len(foundByTag) != 1 || foundByTag[0].ID != updatedProj.ID {
		t.Fatalf("SearchProjects unexpected: %+v err=%v", foundByTag, err)
	}

	// Delete pending-api on disk and rescan -> marked 'missing', overrides preserved!
	if err := os.RemoveAll(pendingDir); err != nil {
		t.Fatalf("remove pendingDir: %v", err)
	}
	scan3, err := svc.ScanRootGroup(ctx, group.ID)
	if err != nil {
		t.Fatalf("ScanRootGroup 3: %v", err)
	}
	if !contains(scan3.MissingProjectIDs, updatedProj.ID) {
		t.Fatalf("expected %s in missingProjectIds, got %v", updatedProj.ID, scan3.MissingProjectIDs)
	}
	missingProj, err := svc.GetProject(ctx, updatedProj.ID)
	if err != nil || missingProj == nil {
		t.Fatalf("GetProject missing: %v", err)
	}
	if missingProj.Status != "missing" || !contains(missingProj.UserTags, "tier1") || missingProj.UserLogoRef == nil {
		t.Fatalf("missing project lost status or user overrides: %+v", missingProj)
	}

	// Recreate directory and rescan -> status recovers to 'active'.
	mustWriteFile(t, filepath.Join(pendingDir, "go.mod"), []byte("module example.com/billing\n"))
	if _, err := svc.ScanRootGroup(ctx, group.ID); err != nil {
		t.Fatalf("ScanRootGroup 4: %v", err)
	}
	recoveredProj, err := svc.GetProject(ctx, updatedProj.ID)
	if err != nil || recoveredProj == nil || recoveredProj.Status != "active" {
		t.Fatalf("expected recovered active status, got %+v err=%v", recoveredProj, err)
	}

	// ResetAutoDetection resets name/kind while preserving userLogoRef.
	resetTrue := true
	resetProj, err := svc.UpdateProject(ctx, recoveredProj.ID, domain.UpdateProjectInput{
		ResetAutoDetection: &resetTrue,
	})
	if err != nil {
		t.Fatalf("UpdateProject reset: %v", err)
	}
	if resetProj.Name != "pending-api" || resetProj.UserLogoRef == nil || *resetProj.UserLogoRef != userLogo {
		t.Fatalf("unexpected reset project: %+v", resetProj)
	}

	// Verify domain events were emitted.
	allEvents, err := st.Events().List(ctx, domain.EventFilter{})
	if err != nil {
		t.Fatalf("list events: %v", err)
	}
	seenTypes := map[string]bool{}
	for _, ev := range allEvents {
		seenTypes[ev.Type] = true
	}
	for _, wantType := range []string{
		"project_root_group.created",
		"project_root_group.scanned",
		"project_candidate.confirmed",
		"project.updated",
	} {
		if !seenTypes[wantType] {
			t.Fatalf("missing expected domain event %q in %+v", wantType, seenTypes)
		}
	}
}

func TestScanCancellationContextAndCancelScan(t *testing.T) {
	ctx := context.Background()
	_, svc := openDiscoveryTestStore(t)

	root := t.TempDir()
	for _, name := range []string{"alpha", "beta", "gamma", "delta"} {
		mustWriteFile(t, filepath.Join(root, name, "go.mod"), []byte("module example.com/"+name+"\n"))
	}

	group, err := svc.CreateRootGroup(ctx, domain.CreateRootGroupInput{Path: root})
	if err != nil {
		t.Fatalf("CreateRootGroup: %v", err)
	}

	// 1. Pre-cancelled context fails fast with context.Canceled.
	preCtx, preCancel := context.WithCancel(ctx)
	preCancel()
	if _, err := svc.ScanRootGroup(preCtx, group.ID); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled for pre-cancelled ctx, got %v", err)
	}

	// 2. Context cancelled mid-scan returns context.Canceled AND sets checkpoint=cancelled and group=idle.
	midCtx, midCancel := context.WithCancel(ctx)
	midVisits := 0
	svc.onVisitDir = func(_ string) {
		midVisits++
		if midVisits == 2 {
			midCancel()
		}
	}
	midCtxRes, err := svc.ScanRootGroup(midCtx, group.ID)
	svc.onVisitDir = nil
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled on mid-scan cancel, got %v", err)
	}
	if midCtxRes.Checkpoint.Status != "cancelled" || midCtxRes.RootGroup.Status != "idle" || midCtxRes.ProcessedDirectories != 2 {
		t.Fatalf("unexpected mid-scan cancelled result: %+v", midCtxRes)
	}

	// 3. Concurrent CancelScan triggered deterministically after 2 directories visited.
	visits := 0
	cancelDone := make(chan domain.CancelScanResult, 1)
	svc.onVisitDir = func(_ string) {
		visits++
		if visits == 2 {
			res, _ := svc.CancelScan(context.Background(), group.ID)
			cancelDone <- res
		}
	}
	defer func() { svc.onVisitDir = nil }()

	midRes, err := svc.ScanRootGroup(context.Background(), group.ID)
	if err != nil {
		t.Fatalf("ScanRootGroup with CancelScan returned unexpected error: %v", err)
	}
	select {
	case cRes := <-cancelDone:
		if !cRes.OK || cRes.Checkpoint == nil || cRes.Checkpoint.Status != "cancelled" {
			t.Fatalf("unexpected CancelScanResult: %+v", cRes)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for CancelScan")
	}
	if midRes.Checkpoint.Status != "cancelled" || midRes.ProcessedDirectories != 2 || len(midRes.Checkpoint.Queue) == 0 {
		t.Fatalf("expected mid-scan cancellation after 2 dirs with remaining queue, got %+v", midRes.Checkpoint)
	}
}

func TestProjectHealthAndSessions(t *testing.T) {
	ctx := context.Background()
	st, svc := openDiscoveryTestStore(t)

	root := t.TempDir()
	repoDir := filepath.Join(root, "git-app")
	nonGitDir := filepath.Join(root, "plain-app")
	mustWriteFile(t, filepath.Join(repoDir, "go.mod"), []byte("module example.com/git-app\n"))
	mustWriteFile(t, filepath.Join(repoDir, "README.md"), []byte("# git-app\n"))
	initTestGitRepo(t, repoDir, "https://github.com/botvis/git-app.git")
	mustWriteFile(t, filepath.Join(nonGitDir, "Dockerfile"), []byte("FROM alpine:3.20\n"))

	group, err := svc.CreateRootGroup(ctx, domain.CreateRootGroupInput{Path: root})
	if err != nil {
		t.Fatalf("CreateRootGroup: %v", err)
	}
	scanRes, err := svc.ScanRootGroup(ctx, group.ID)
	if err != nil {
		t.Fatalf("ScanRootGroup: %v", err)
	}
	if len(scanRes.PromotedProjects) != 1 {
		t.Fatalf("expected 1 auto-promoted git project, got %d", len(scanRes.PromotedProjects))
	}
	gitProj := scanRes.PromotedProjects[0]

	var plainCand domain.ProjectCandidate
	for _, c := range scanRes.Candidates {
		if filepath.Base(c.RealPath) == "plain-app" {
			plainCand = c
		}
	}
	confPlain, err := svc.ConfirmCandidate(ctx, plainCand.ID, domain.ConfirmCandidateInput{Decision: "confirmed_project"})
	if err != nil || confPlain.Project == nil {
		t.Fatalf("confirm plain-app: %v", err)
	}
	plainProj := *confPlain.Project

	// 1. Clean git repo -> healthy
	h1, err := svc.CheckProjectHealth(ctx, gitProj.ID)
	if err != nil || h1.Observation.HealthStatus != "healthy" {
		t.Fatalf("expected healthy git repo, got %+v err=%v", h1, err)
	}

	// 2. Dirty/untracked -> warning
	mustWriteFile(t, filepath.Join(repoDir, "untracked.txt"), []byte("hello\n"))
	h2, err := svc.CheckProjectHealth(ctx, gitProj.ID)
	if err != nil || h2.Observation.HealthStatus != "warning" {
		t.Fatalf("expected warning on untracked file, got %+v err=%v", h2, err)
	}
	_ = os.Remove(filepath.Join(repoDir, "untracked.txt"))

	// 3. Detached HEAD -> warning
	headSHA := runGitTestCmd(t, repoDir, "rev-parse", "HEAD")
	runGitTestCmd(t, repoDir, "checkout", "-q", "--detach", headSHA)
	h3, err := svc.CheckProjectHealth(ctx, gitProj.ID)
	if err != nil || h3.Observation.HealthStatus != "warning" {
		t.Fatalf("expected warning on detached HEAD, got %+v err=%v", h3, err)
	}

	// 4. Non-git dir -> healthy
	hNonGit, err := svc.CheckProjectHealth(ctx, plainProj.ID)
	if err != nil || hNonGit.Observation.HealthStatus != "healthy" {
		t.Fatalf("expected healthy non-git dir, got %+v err=%v", hNonGit, err)
	}

	// 5. Missing dir -> failing
	if err := os.RemoveAll(nonGitDir); err != nil {
		t.Fatalf("remove nonGitDir: %v", err)
	}
	hMissing, err := svc.CheckProjectHealth(ctx, plainProj.ID)
	if err != nil || hMissing.Observation.HealthStatus != "failing" {
		t.Fatalf("expected failing on missing path, got %+v err=%v", hMissing, err)
	}

	history, err := svc.ListProjectHealth(ctx, gitProj.ID, 10)
	if err != nil || len(history) != 3 {
		t.Fatalf("expected 3 health observations, got %d err=%v", len(history), err)
	}

	// Verify project_health.checked domain event emitted.
	evts, err := st.Events().List(ctx, domain.EventFilter{AggregateID: gitProj.ID})
	if err != nil {
		t.Fatalf("list project events: %v", err)
	}
	checkedCount := 0
	for _, ev := range evts {
		if ev.Type == "project_health.checked" {
			checkedCount++
		}
	}
	if checkedCount != 3 {
		t.Fatalf("expected 3 project_health.checked events, got %d", checkedCount)
	}

	// Seed task, conversation, and run for GetProjectDetail & GetProjectSessions.
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = st.DB().ExecContext(ctx, `INSERT INTO conversations (id, bot_id, title, scope, project_id, created_at, updated_at) VALUES ('conv-p1', 'bot-web', 'Git App Thread', 'project', ?, ?, ?)`, gitProj.ID, now, now)
	if err != nil {
		t.Fatalf("insert conv: %v", err)
	}
	_, err = st.DB().ExecContext(ctx, `INSERT INTO conversation_messages (id, conversation_id, sequence, sender_type, sender_id, kind, content_ref, content, created_at) VALUES ('msg-1', 'conv-p1', 1, 'user', 'local-user', 'text', 'inline', 'hello', ?)`, now)
	if err != nil {
		t.Fatalf("insert msg: %v", err)
	}
	metaJSON, _ := json.Marshal(map[string]any{})
	_, err = st.DB().ExecContext(ctx, `INSERT INTO tasks (id, title, description, scope, primary_project_id, source_conversation_id, assigned_bot_id, source, status, needs_action, priority, metadata, created_at, updated_at) VALUES ('task-p1', 'Fix CI', '', 'project', ?, 'conv-p1', 'bot-web', 'chat', 'queued', 0, 'normal', ?, ?, ?)`, gitProj.ID, string(metaJSON), now, now)
	if err != nil {
		t.Fatalf("insert task: %v", err)
	}
	_, err = st.DB().ExecContext(ctx, `INSERT INTO runs (id, task_id, conversation_id, provider, account_id, model, status, project_id, created_at, updated_at) VALUES ('run-p1', 'task-p1', 'conv-p1', 'claude', 'acct-claude-primary', 'claude-sonnet-4-5', 'running', ?, ?, ?)`, gitProj.ID, now, now)
	if err != nil {
		t.Fatalf("insert run: %v", err)
	}

	detail, err := svc.GetProjectDetail(ctx, gitProj.ID)
	if err != nil {
		t.Fatalf("GetProjectDetail: %v", err)
	}
	if len(detail.HealthObservations) != 3 || len(detail.Tasks) != 1 || len(detail.Sessions) != 1 || detail.Sessions[0].MessageCount != 1 {
		t.Fatalf("unexpected GetProjectDetail: %+v", detail)
	}

	sessions, err := svc.GetProjectSessions(ctx, gitProj.ID, domain.ProjectSessionsFilter{BotID: "bot-web"})
	if err != nil {
		t.Fatalf("GetProjectSessions: %v", err)
	}
	if len(sessions.Sessions) != 1 || len(sessions.Tasks) != 1 || len(sessions.Runs) != 1 {
		t.Fatalf("unexpected GetProjectSessions: %+v", sessions)
	}
}

func contains(slice []string, target string) bool {
	for _, s := range slice {
		if s == target {
			return true
		}
	}
	return false
}
