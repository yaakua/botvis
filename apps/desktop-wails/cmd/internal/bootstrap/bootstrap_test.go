package bootstrap

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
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
