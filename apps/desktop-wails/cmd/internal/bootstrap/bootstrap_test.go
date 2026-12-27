package bootstrap

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/updater"
)

func TestResolveUpstreamEntryFromExecDir(t *testing.T) {
	tmp := t.TempDir()
	macOSDir := filepath.Join(tmp, "Botvis.app", "Contents", "MacOS")
	bundledEntry := filepath.Join(tmp, "Botvis.app", "Contents", "Resources", "server", "dist", "bin.mjs")
	if err := os.MkdirAll(macOSDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(bundledEntry), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bundledEntry, []byte("export {};\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	got := resolveUpstreamEntryFromExecDir("/nonexistent/apps/server/dist/bin.mjs", macOSDir)
	if filepath.Clean(got) != filepath.Clean(bundledEntry) {
		t.Fatalf("expected bundled macOS entry %q, got %q", bundledEntry, got)
	}

	// Explicit existing configured entry still wins over bundled entry.
	explicitEntry := filepath.Join(tmp, "explicit-bin.mjs")
	if err := os.WriteFile(explicitEntry, []byte("export {};\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gotExplicit := resolveUpstreamEntryFromExecDir(explicitEntry, macOSDir)
	if gotExplicit != explicitEntry {
		t.Fatalf("expected explicit entry %q, got %q", explicitEntry, gotExplicit)
	}

	// Sibling server/dist/bin.mjs layout (Windows/Linux).
	winDir := filepath.Join(tmp, "win")
	siblingEntry := filepath.Join(winDir, "server", "dist", "bin.mjs")
	if err := os.MkdirAll(filepath.Dir(siblingEntry), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(siblingEntry, []byte("export {};\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gotSibling := resolveUpstreamEntryFromExecDir("", winDir)
	if filepath.Clean(gotSibling) != filepath.Clean(siblingEntry) {
		t.Fatalf("expected sibling entry %q, got %q", siblingEntry, gotSibling)
	}
}

func TestResolveNodeBinaryFromExecDir(t *testing.T) {
	t.Setenv("BOTVIS_NODE_BIN", "")
	tmp := t.TempDir()
	nodeName := "node"
	if runtime.GOOS == "windows" {
		nodeName = "node.exe"
	}
	macOSDir := filepath.Join(tmp, "Botvis.app", "Contents", "MacOS")
	bundledNode := filepath.Join(tmp, "Botvis.app", "Contents", "Resources", "server", "bin", nodeName)
	if err := os.MkdirAll(macOSDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(bundledNode), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bundledNode, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	got := resolveNodeBinaryFromExecDir("", macOSDir)
	if filepath.Clean(got) != filepath.Clean(bundledNode) {
		t.Fatalf("expected bundled node %q, got %q", bundledNode, got)
	}

	gotExplicit := resolveNodeBinaryFromExecDir("/custom/node", macOSDir)
	if gotExplicit != "/custom/node" {
		t.Fatalf("expected explicit node %q, got %q", "/custom/node", gotExplicit)
	}
}

func TestResolveWebAndServerOTAForHomeWithNonExistentDefaultPaths(t *testing.T) {
	baseDir := t.TempDir()
	shellVer := "26.1227.1"

	// Stage valid Web OTA and Server OTA under baseDir.
	webOTADir := filepath.Join(baseDir, "ota", "web", "26.1227.5")
	if err := os.MkdirAll(webOTADir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(webOTADir, "index.html"), []byte("<html>ota</html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	webPtr, _ := json.Marshal(updater.ActiveWebOTA{
		Version:      "26.1227.5",
		ShellVersion: shellVer,
		SHA256:       "abc",
		Dir:          webOTADir,
	})
	if err := os.WriteFile(filepath.Join(baseDir, "ota", "web", "current.json"), webPtr, 0o644); err != nil {
		t.Fatal(err)
	}

	serverOTADir := filepath.Join(baseDir, "ota", "server", "26.1227.5")
	serverOTAEntry := filepath.Join(serverOTADir, "dist", "bin.mjs")
	if err := os.MkdirAll(filepath.Dir(serverOTAEntry), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(serverOTAEntry, []byte("export {};\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	srvPtr, _ := json.Marshal(updater.ActiveServerOTA{
		Version:      "26.1227.5",
		ShellVersion: shellVer,
		SHA256:       "def",
		Dir:          serverOTADir,
		EntryPath:    serverOTAEntry,
	})
	if err := os.WriteFile(filepath.Join(baseDir, "ota", "server", "current.json"), srvPtr, 0o644); err != nil {
		t.Fatal(err)
	}

	// Simulate Finder launch where config.Resolve produced non-existent "/apps/web/dist"
	// and "/apps/server/dist/bin.mjs" fallback paths: staged OTA must win.
	gotWeb := ResolveWebDistDirForHome("/nonexistent/apps/web/dist", baseDir, shellVer)
	if filepath.Clean(gotWeb) != filepath.Clean(webOTADir) {
		t.Fatalf("expected staged web OTA %q, got %q", webOTADir, gotWeb)
	}
	gotSrv, _ := ResolveUpstreamEntryForHome("/nonexistent/apps/server/dist/bin.mjs", baseDir, shellVer)
	if filepath.Clean(gotSrv) != filepath.Clean(serverOTAEntry) {
		t.Fatalf("expected staged server OTA %q, got %q", serverOTAEntry, gotSrv)
	}

	// Explicit existing local dev dist/entry still overrides staged OTA.
	localWebDir := filepath.Join(t.TempDir(), "local-web")
	if err := os.MkdirAll(localWebDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(localWebDir, "index.html"), []byte("<html>local</html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := ResolveWebDistDirForHome(localWebDir, baseDir, shellVer); filepath.Clean(got) != filepath.Clean(localWebDir) {
		t.Fatalf("expected existing local web dir %q to override OTA, got %q", localWebDir, got)
	}

	localSrvEntry := filepath.Join(t.TempDir(), "local-bin.mjs")
	if err := os.WriteFile(localSrvEntry, []byte("export {};\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got, _ := ResolveUpstreamEntryForHome(localSrvEntry, baseDir, shellVer); filepath.Clean(got) != filepath.Clean(localSrvEntry) {
		t.Fatalf("expected existing local server entry %q to override OTA, got %q", localSrvEntry, got)
	}
}
