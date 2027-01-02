package bootstrap

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/inbox"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/scheduler"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/updater"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/upstream"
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

func TestBootstrapSchedulerSkipsDuringUpstreamUnreadyAndRunsInStandalone(t *testing.T) {
	t.Setenv("BOTVIS_UPSTREAM_URL", "")
	ctx := context.Background()

	openTestStore := func(t *testing.T) *store.Store {
		t.Helper()
		dir := t.TempDir()
		st, err := store.Open(ctx, store.Options{
			DBPath:       filepath.Join(dir, "botvis.db"),
			DataDir:      dir,
			AssetsDir:    filepath.Join(dir, "assets"),
			BackupsDir:   filepath.Join(dir, "backups"),
			ArtifactsDir: filepath.Join(dir, "artifacts"),
		})
		if err != nil {
			t.Fatalf("store.Open: %v", err)
		}
		t.Cleanup(func() { _ = st.Close() })
		return st
	}

	// 1. Managed upstream in unready/restart window (IsReady == false) must still skip Go background ticks.
	t.Run("managed upstream unready skips Go scheduler tick", func(t *testing.T) {
		st := openTestStore(t)
		inboxSvc := inbox.NewService(st)
		entryPath := filepath.Join(t.TempDir(), "bin.mjs")
		if err := os.WriteFile(entryPath, []byte("export {};\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		sup := upstream.NewSupervisor(upstream.Options{
			Standalone: false,
			EntryPath:  entryPath,
			BaseDir:    t.TempDir(),
		})
		if sup.IsReady() {
			t.Fatal("expected IsReady() == false before Start")
		}
		if !sup.OwnsScheduling() {
			t.Fatal("expected OwnsScheduling() == true for configured managed upstream")
		}

		checked := make(chan struct{}, 8)
		dueTime := time.Date(2026, 5, 1, 11, 5, 0, 0, time.UTC)
		schedSvc := scheduler.NewService(
			st,
			inboxSvc,
			scheduler.WithClock(func() time.Time { return dueTime }),
			scheduler.WithPollInterval(10*time.Millisecond),
			scheduler.WithSkipBackgroundTick(func() bool {
				select {
				case checked <- struct{}{}:
				default:
				}
				return sup.OwnsScheduling()
			}),
		)

		enabled := true
		sched, err := schedSvc.CreateSchedule(ctx, domain.CreateScheduleInput{
			Name:           "Managed Restart Guard",
			PromptTemplate: "Should be owned by Node upstream",
			Cron:           "0 * * * *",
			Timezone:       "UTC",
			Enabled:        &enabled,
			BotID:          "bot-default",
		})
		if err != nil {
			t.Fatalf("CreateSchedule: %v", err)
		}
		// Force next_run_at into the past relative to dueTime.
		if _, err := st.DB().ExecContext(ctx, `UPDATE schedules SET next_run_at = ? WHERE id = ?`, "2026-05-01T11:00:00Z", sched.ID); err != nil {
			t.Fatalf("backdate next_run_at: %v", err)
		}

		schedSvc.Start(ctx)
		defer schedSvc.Stop()

		for i := 0; i < 3; i++ {
			select {
			case <-checked:
			case <-time.After(2 * time.Second):
				t.Fatal("timed out waiting for scheduler background tick check")
			}
		}

		occs, err := schedSvc.ListScheduleOccurrences(ctx, sched.ID, 10)
		if err != nil {
			t.Fatalf("ListScheduleOccurrences: %v", err)
		}
		if len(occs) != 0 {
			t.Fatalf("expected 0 Go scheduler occurrences while managed upstream is unready, got %d", len(occs))
		}
	})

	// 2. External upstream bootstrapped via bootstrap.Start keeps skipping even after Stop() drops IsReady to false.
	t.Run("external upstream restart window skips Go scheduler tick", func(t *testing.T) {
		mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/.well-known/t3/environment" {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"environmentId":"env-boot-ext","serverVersion":"26.1.1"}`))
				return
			}
			http.NotFound(w, r)
		}))
		defer mockUpstream.Close()

		baseDir := t.TempDir()
		cfg := config.Config{
			BaseDir:    baseDir,
			Standalone: false,
		}
		rt, err := Start(ctx, Options{
			Cfg:              &cfg,
			ExternalUpstream: mockUpstream.URL,
		})
		if err != nil {
			t.Fatalf("bootstrap.Start external: %v", err)
		}
		defer func() { _ = rt.Stop(context.Background()) }()

		if !rt.Upstream.IsReady() || !rt.Upstream.OwnsScheduling() {
			t.Fatalf("expected external upstream ready and owning scheduling: ready=%v owns=%v", rt.Upstream.IsReady(), rt.Upstream.OwnsScheduling())
		}

		// Simulate upstream going down during an OTA/restart window.
		if err := rt.Upstream.Stop(ctx); err != nil {
			t.Fatalf("rt.Upstream.Stop: %v", err)
		}
		if rt.Upstream.IsReady() {
			t.Fatal("expected IsReady() == false after Stop")
		}
		if !rt.Upstream.OwnsScheduling() {
			t.Fatal("expected OwnsScheduling() == true during external upstream stop/restart window")
		}

		checked := make(chan struct{}, 8)
		dueTime := time.Date(2026, 5, 1, 11, 5, 0, 0, time.UTC)
		fastSched := scheduler.NewService(
			rt.Store,
			rt.Inbox,
			scheduler.WithClock(func() time.Time { return dueTime }),
			scheduler.WithPollInterval(10*time.Millisecond),
			scheduler.WithSkipBackgroundTick(func() bool {
				select {
				case checked <- struct{}{}:
				default:
				}
				return rt.Upstream.OwnsScheduling()
			}),
		)
		enabled := true
		sched, err := fastSched.CreateSchedule(ctx, domain.CreateScheduleInput{
			Name:           "External Restart Guard",
			PromptTemplate: "Should stay skipped during upstream restart",
			Cron:           "0 * * * *",
			Timezone:       "UTC",
			Enabled:        &enabled,
			BotID:          "bot-default",
		})
		if err != nil {
			t.Fatalf("CreateSchedule: %v", err)
		}
		if _, err := rt.Store.DB().ExecContext(ctx, `UPDATE schedules SET next_run_at = ? WHERE id = ?`, "2026-05-01T11:00:00Z", sched.ID); err != nil {
			t.Fatalf("backdate next_run_at: %v", err)
		}

		fastSched.Start(ctx)
		defer fastSched.Stop()

		for i := 0; i < 3; i++ {
			select {
			case <-checked:
			case <-time.After(2 * time.Second):
				t.Fatal("timed out waiting for external scheduler background tick check")
			}
		}

		occs, err := fastSched.ListScheduleOccurrences(ctx, sched.ID, 10)
		if err != nil {
			t.Fatalf("ListScheduleOccurrences: %v", err)
		}
		if len(occs) != 0 {
			t.Fatalf("expected 0 occurrences during external upstream restart window, got %d", len(occs))
		}
	})

	// 3. Pure standalone mode via bootstrap.Start allows Go scheduler background ticks to fire.
	t.Run("standalone mode triggers due schedule", func(t *testing.T) {
		baseDir := t.TempDir()
		cfg := config.Config{
			BaseDir:    baseDir,
			Standalone: true,
		}
		rt, err := Start(ctx, Options{Cfg: &cfg})
		if err != nil {
			t.Fatalf("bootstrap.Start standalone: %v", err)
		}
		defer func() { _ = rt.Stop(context.Background()) }()

		if rt.Upstream.OwnsScheduling() {
			t.Fatal("expected OwnsScheduling() == false in standalone mode")
		}

		triggered := make(chan struct{}, 2)
		dueTime := time.Date(2026, 5, 1, 11, 5, 0, 0, time.UTC)
		fastSched := scheduler.NewService(
			rt.Store,
			rt.Inbox,
			scheduler.WithClock(func() time.Time { return dueTime }),
			scheduler.WithPollInterval(10*time.Millisecond),
			scheduler.WithSkipBackgroundTick(rt.Upstream.OwnsScheduling),
			scheduler.WithOnTriggered(func(context.Context, domain.TriggerScheduleResult) {
				select {
				case triggered <- struct{}{}:
				default:
				}
			}),
		)

		enabled := true
		sched, err := fastSched.CreateSchedule(ctx, domain.CreateScheduleInput{
			Name:           "Standalone Scheduled Job",
			PromptTemplate: "Runs in Go standalone mode",
			Cron:           "0 * * * *",
			Timezone:       "UTC",
			Enabled:        &enabled,
			BotID:          "bot-default",
		})
		if err != nil {
			t.Fatalf("CreateSchedule: %v", err)
		}
		if _, err := rt.Store.DB().ExecContext(ctx, `UPDATE schedules SET next_run_at = ? WHERE id = ?`, "2026-05-01T11:00:00Z", sched.ID); err != nil {
			t.Fatalf("backdate next_run_at: %v", err)
		}

		fastSched.Start(ctx)
		defer fastSched.Stop()

		select {
		case <-triggered:
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for standalone Go scheduler to trigger due schedule")
		}

		occs, err := fastSched.ListScheduleOccurrences(ctx, sched.ID, 10)
		if err != nil {
			t.Fatalf("ListScheduleOccurrences: %v", err)
		}
		if len(occs) != 1 {
			t.Fatalf("expected 1 occurrence in standalone mode, got %d", len(occs))
		}
	})
}
