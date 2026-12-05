// @effect-diagnostics nodeBuiltinImport:off -- tests seed real SQLite databases for external tool fixtures.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { discoverExternalProjects } from "./ExternalProjectDiscovery.ts";

const writeJson = (filePath: string, value: unknown) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, JSON.stringify(value));
  });

const withSqlite = (dbPath: string, seed: (db: NodeSqlite.DatabaseSync) => void) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });
    yield* Effect.sync(() => {
      const db = new NodeSqlite.DatabaseSync(dbPath);
      try {
        seed(db);
      } finally {
        db.close();
      }
    });
  });

describe("ExternalProjectDiscovery", () => {
  it.effect(
    "discovers and deduplicates projects across all 10 external tools with path hygiene and sorting",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sandbox = yield* fs.makeTempDirectoryScoped({ prefix: "external-proj-discovery-" });
        const home = path.join(sandbox, "home");
        const appData = path.join(sandbox, "appData");
        const xdgData = path.join(sandbox, "xdgData");
        const paseoHome = path.join(sandbox, "paseo");
        const tempBucket = path.join(sandbox, "tmp");

        const mkRepo = (name: string, withGit = true) =>
          Effect.gen(function* () {
            const dir = path.join(home, "repos", name);
            yield* fs.makeDirectory(withGit ? path.join(dir, ".git") : dir, { recursive: true });
            return NodeFS.realpathSync.native(dir);
          });

        const sharedRepo = yield* mkRepo("shared-app", true);
        const t3OnlyRepo = yield* mkRepo("t3-only", true);
        const upRepo = yield* mkRepo("up-repo", false);
        const paseoRepo = yield* mkRepo("paseo-repo", true);
        const orcaRepo = yield* mkRepo("orca-repo", true);
        const codexRepo = yield* mkRepo("codex-repo", true);
        const codexJsonRepo = yield* mkRepo("codex-json-repo", false);
        const claudeRepo = yield* mkRepo("claude-repo", false);
        const openCodeRepo = yield* mkRepo("opencode-repo", true);
        const openCodeLegacyRepo = yield* mkRepo("opencode-legacy", false);
        const botvaisRepo = yield* mkRepo("botvais-repo", true);
        const vscodeRepo = yield* mkRepo("vscode with spaces", false);
        const cursorRepo = yield* mkRepo("cursor-repo", true);
        const missingRepo = path.join(home, "repos", "deleted-on-disk");
        const tempRepo = path.join(tempBucket, "ephemeral-proj");
        yield* fs.makeDirectory(tempRepo, { recursive: true });

        // 1. T3 Code (statev2.sqlite)
        yield* withSqlite(path.join(home, ".t3", "userdata", "statev2.sqlite"), (db) => {
          db.exec(`
            CREATE TABLE projection_projects (
              project_id TEXT PRIMARY KEY,
              title TEXT NOT NULL,
              workspace_root TEXT NOT NULL,
              deleted_at TEXT
            );
          `);
          db.prepare(
            "INSERT INTO projection_projects (project_id, title, workspace_root, deleted_at) VALUES (?, ?, ?, ?)",
          ).run("p1", "Shared From T3", sharedRepo, null);
          db.prepare(
            "INSERT INTO projection_projects (project_id, title, workspace_root, deleted_at) VALUES (?, ?, ?, ?)",
          ).run("p2", "T3 Only", t3OnlyRepo, null);
          db.prepare(
            "INSERT INTO projection_projects (project_id, title, workspace_root, deleted_at) VALUES (?, ?, ?, ?)",
          ).run("p3", "Deleted T3", missingRepo, "2026-01-01T00:00:00Z");
        });

        // 2. Up.computer (fallback state.sqlite)
        yield* withSqlite(path.join(home, ".upcomputer", "userdata", "state.sqlite"), (db) => {
          db.exec(`
            CREATE TABLE projection_projects (
              project_id TEXT PRIMARY KEY,
              title TEXT NOT NULL,
              workspace_root TEXT NOT NULL,
              deleted_at TEXT
            );
          `);
          db.prepare(
            "INSERT INTO projection_projects (project_id, title, workspace_root, deleted_at) VALUES (?, ?, ?, ?)",
          ).run("u1", "Up Project", upRepo, null);
        });

        // 3. Paseo
        yield* writeJson(path.join(paseoHome, "projects", "projects.json"), [
          {
            projectId: "pas-1",
            rootPath: paseoRepo,
            displayName: "Paseo Default",
            customName: "Paseo Custom",
            archivedAt: null,
          },
          {
            projectId: "pas-2",
            rootPath: sharedRepo,
            displayName: "Shared From Paseo",
            customName: null,
            archivedAt: null,
          },
          {
            projectId: "pas-archived",
            rootPath: missingRepo,
            displayName: "Archived Paseo",
            archivedAt: "2026-02-01T00:00:00Z",
          },
        ]);

        // 4. Orca
        yield* writeJson(path.join(appData, "orca", "orca-profile-index.json"), {
          profiles: [{ id: "work-profile" }],
        });
        yield* withSqlite(
          path.join(appData, "orca", "profiles", "work-profile", "profile-state.db"),
          (db) => {
            db.exec(`
              CREATE TABLE profile_state_documents (
                domain TEXT PRIMARY KEY,
                payload TEXT NOT NULL
              );
            `);
            db.prepare("INSERT INTO profile_state_documents (domain, payload) VALUES (?, ?)").run(
              "projects",
              JSON.stringify([
                { id: "op-1", displayName: "Orca Custom Name", sourceRepoIds: ["repo-1"] },
              ]),
            );
            db.prepare("INSERT INTO profile_state_documents (domain, payload) VALUES (?, ?)").run(
              "repos",
              JSON.stringify([{ id: "repo-1", path: orcaRepo, displayName: "raw-orca" }]),
            );
            db.prepare("INSERT INTO profile_state_documents (domain, payload) VALUES (?, ?)").run(
              "projectHostSetups",
              JSON.stringify([
                {
                  id: "setup-remote",
                  hostId: "remote-ssh",
                  path: path.join(home, "repos", "remote-should-skip"),
                  displayName: "Remote",
                },
              ]),
            );
          },
        );

        // 5. Codex (state_2.sqlite ignored in favor of state_5.sqlite + global JSON)
        yield* withSqlite(path.join(home, ".codex", "state_2.sqlite"), (db) => {
          db.exec(
            "CREATE TABLE projects (id TEXT, name TEXT, position INT); CREATE TABLE project_roots (project_id TEXT, position INT, path TEXT);",
          );
          db.prepare("INSERT INTO projects VALUES ('old', 'Old', 0)").run();
          db.prepare("INSERT INTO project_roots VALUES ('old', 0, ?)").run(missingRepo);
        });
        yield* withSqlite(path.join(home, ".codex", "state_5.sqlite"), (db) => {
          db.exec(
            "CREATE TABLE projects (id TEXT, name TEXT, position INT); CREATE TABLE project_roots (project_id TEXT, position INT, path TEXT);",
          );
          db.prepare("INSERT INTO projects VALUES ('c1', 'Codex Main', 0)").run();
          db.prepare("INSERT INTO project_roots VALUES ('c1', 0, ?)").run(codexRepo);
          db.prepare("INSERT INTO projects VALUES ('c2', 'Shared Codex', 1)").run();
          db.prepare("INSERT INTO project_roots VALUES ('c2', 0, ?)").run(sharedRepo);
        });
        yield* writeJson(path.join(home, ".codex", ".codex-global-state.json"), {
          "local-projects": {
            lp1: { id: "lp1", name: "Codex Local JSON", rootPaths: [codexJsonRepo] },
          },
          "electron-owner-value:electron-saved-workspace-roots:v1": [missingRepo],
        });

        // 6. Claude Code (includes noisy /, home, and temp dir that must be filtered)
        yield* writeJson(path.join(home, ".claude.json"), {
          projects: {
            "/": { hasTrustDialogAccepted: true },
            [home]: { hasTrustDialogAccepted: true },
            [tempRepo]: { hasTrustDialogAccepted: true },
            [claudeRepo]: { hasTrustDialogAccepted: true },
          },
        });

        // 7. OpenCode (SQLite + legacy JSON)
        yield* withSqlite(path.join(xdgData, "opencode", "opencode.db"), (db) => {
          db.exec(
            "CREATE TABLE project (id TEXT, worktree TEXT, vcs TEXT, name TEXT, time_archived INT);",
          );
          db.prepare("INSERT INTO project VALUES ('oc1', ?, 'git', 'OpenCode App', NULL)").run(
            openCodeRepo,
          );
          db.prepare("INSERT INTO project VALUES ('oc2', '/', 'git', 'Root', NULL)").run();
          db.prepare("INSERT INTO project VALUES ('oc3', ?, 'git', 'Archived', 1234)").run(
            missingRepo,
          );
        });
        yield* writeJson(path.join(xdgData, "opencode", "storage", "project", "global.json"), {
          id: "global",
          worktree: home,
        });
        yield* writeJson(path.join(xdgData, "opencode", "storage", "project", "legacy.json"), {
          id: "legacy-1",
          worktree: openCodeLegacyRepo,
          name: "OpenCode Legacy",
        });

        // 8. BotVais
        yield* withSqlite(path.join(appData, "BotVais", "state.db"), (db) => {
          db.exec(
            "CREATE TABLE projects (id TEXT, name TEXT, real_path TEXT, workspace_root TEXT, status TEXT);",
          );
          db.prepare("INSERT INTO projects VALUES ('b1', 'BotVais App', ?, ?, 'active')").run(
            botvaisRepo,
            botvaisRepo,
          );
          db.prepare("INSERT INTO projects VALUES ('b2', 'Ignored', ?, ?, 'ignored')").run(
            missingRepo,
            missingRepo,
          );
        });

        // 9 & 10. VS Code & Cursor
        yield* withSqlite(
          path.join(appData, "Code", "User", "globalStorage", "state.vscdb"),
          (db) => {
            db.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT);");
            db.prepare("INSERT INTO ItemTable VALUES (?, ?)").run(
              "history.recentlyOpenedPathsList",
              JSON.stringify({
                entries: [
                  { folderUri: NodeURL.pathToFileURL(vscodeRepo).href },
                  { folderUri: "vscode-remote://ssh-remote+box/home/dev/remote" },
                ],
              }),
            );
          },
        );
        yield* withSqlite(
          path.join(appData, "Cursor", "User", "globalStorage", "state.vscdb"),
          (db) => {
            db.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT);");
            db.prepare("INSERT INTO ItemTable VALUES (?, ?)").run(
              "history.recentlyOpenedPathsList",
              JSON.stringify({
                entries: [{ folderUri: NodeURL.pathToFileURL(cursorRepo).href }],
              }),
            );
          },
        );

        const existingId = ProjectId.make("existing-t3");
        const result = yield* discoverExternalProjects(
          {},
          {
            homeDir: home,
            appDataDir: appData,
            xdgDataHome: xdgData,
            paseoHome,
            tempDirs: [tempBucket],
            existingProjects: [{ id: existingId, workspaceRoot: t3OnlyRepo }],
          },
        );

        expect(result.detectedSources).toEqual([
          "t3code",
          "upcomputer",
          "paseo",
          "orca",
          "codex",
          "claudeCode",
          "opencode",
          "botvais",
          "vscode",
          "cursor",
        ]);

        const byPath = new Map(result.projects.map((p) => [p.path, p]));
        expect(byPath.has("/")).toBe(false);
        expect(byPath.has(home)).toBe(false);
        expect(byPath.has(tempRepo)).toBe(false);

        // Deduplicated shared project keeps highest-priority explicit title and merges all 3 sources
        const shared = byPath.get(sharedRepo);
        expect(shared).toBeDefined();
        expect(shared?.sources).toEqual(["t3code", "paseo", "codex"]);
        expect(shared?.suggestedTitle).toBe("Shared From T3");
        expect(shared?.existsOnDisk).toBe(true);
        expect(shared?.isGitRepo).toBe(true);
        expect(shared?.displayPath).toBe("~/repos/shared-app");

        expect(byPath.get(paseoRepo)?.suggestedTitle).toBe("Paseo Custom");
        expect(byPath.get(orcaRepo)?.suggestedTitle).toBe("Orca Custom Name");
        expect(byPath.get(codexRepo)?.suggestedTitle).toBe("Codex Main");
        expect(byPath.get(codexJsonRepo)?.suggestedTitle).toBe("Codex Local JSON");
        expect(byPath.get(claudeRepo)?.suggestedTitle).toBe("claude-repo");
        expect(byPath.get(openCodeRepo)?.suggestedTitle).toBe("OpenCode App");
        expect(byPath.get(openCodeLegacyRepo)?.suggestedTitle).toBe("OpenCode Legacy");
        expect(byPath.get(botvaisRepo)?.suggestedTitle).toBe("BotVais App");
        expect(byPath.get(vscodeRepo)?.suggestedTitle).toBe("vscode with spaces");
        expect(byPath.get(cursorRepo)?.isGitRepo).toBe(true);

        // Existing project marked as alreadyAdded
        const added = byPath.get(t3OnlyRepo);
        expect(added?.alreadyAdded).toBe(true);
        expect(added?.existingProjectId).toBe(existingId);

        // Missing on disk entry from Codex JSON
        const missing = byPath.get(missingRepo);
        expect(missing?.existsOnDisk).toBe(false);
        expect(missing?.isGitRepo).toBe(false);

        // Ordering: ready primary multi-source first -> ready secondary -> alreadyAdded -> missing
        expect(result.projects[0]?.path).toBe(sharedRepo);
        const vscodeIdx = result.projects.findIndex((p) => p.path === vscodeRepo);
        const codexIdx = result.projects.findIndex((p) => p.path === codexRepo);
        const addedIdx = result.projects.findIndex((p) => p.path === t3OnlyRepo);
        const missingIdx = result.projects.findIndex((p) => p.path === missingRepo);
        expect(codexIdx).toBeLessThan(vscodeIdx);
        expect(vscodeIdx).toBeLessThan(addedIdx);
        expect(addedIdx).toBeLessThan(missingIdx);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "excludes active stateDir, isolates corrupt DBs, filters requested sources, and rejects default temp dirs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sandbox = yield* fs.makeTempDirectoryScoped({ prefix: "external-proj-isolation-" });
        const home = path.join(sandbox, "home");
        const appData = path.join(sandbox, "appData");
        const t3StateDir = path.join(home, ".t3", "userdata");
        const realProject = path.join(home, "good-project");
        yield* fs.makeDirectory(realProject, { recursive: true });

        // Active stateDir should be skipped when passed as excludeStateDir
        yield* withSqlite(path.join(t3StateDir, "statev2.sqlite"), (db) => {
          db.exec(
            "CREATE TABLE projection_projects (project_id TEXT, title TEXT, workspace_root TEXT, deleted_at TEXT);",
          );
          db.prepare("INSERT INTO projection_projects VALUES ('self', 'Self', ?, NULL)").run(
            realProject,
          );
        });

        // Corrupt SQLite DB for BotVais must not break other sources
        const corruptDb = path.join(appData, "BotVais", "state.db");
        yield* fs.makeDirectory(path.dirname(corruptDb), { recursive: true });
        yield* fs.writeFileString(corruptDb, "not-a-valid-sqlite-database");

        // Healthy Claude Code JSON with a real project and temp paths
        const tempBucket = path.join(sandbox, "tmp-bucket");
        yield* writeJson(path.join(home, ".claude.json"), {
          projects: {
            [realProject]: {},
            [path.join(tempBucket, "temp-run")]: {},
            "/tmp/scratch-agent": {},
          },
        });

        const excludedResult = yield* discoverExternalProjects(
          {},
          {
            homeDir: home,
            appDataDir: appData,
            excludeStateDir: t3StateDir,
            tempDirs: ["/tmp", "/private/tmp", tempBucket],
          },
        );
        expect(excludedResult.detectedSources).toEqual(["claudeCode"]);
        expect(excludedResult.projects.map((p) => p.path)).toEqual([
          NodeFS.realpathSync.native(realProject),
        ]);

        // Default tempDirs rejects /tmp and /private/var/folders while keeping normal paths
        const nonTempHome = path.join(sandbox, "home-default-temp");
        yield* writeJson(path.join(nonTempHome, ".claude.json"), {
          projects: {
            "/tmp/scratch-agent": {},
            "/private/var/folders/ab/cd/T/temp-run": {},
            "/nonexistent-workspace/demo-repo": {},
          },
        });
        const defaultTempResult = yield* discoverExternalProjects(
          { sources: ["claudeCode"] },
          { homeDir: nonTempHome, appDataDir: appData },
        );
        expect(defaultTempResult.projects.map((p) => p.path)).toEqual([
          "/nonexistent-workspace/demo-repo",
        ]);

        // Respects explicit input.sources filter
        const filteredResult = yield* discoverExternalProjects(
          { sources: ["botvais"] },
          {
            homeDir: home,
            appDataDir: appData,
            tempDirs: ["/tmp", "/private/tmp", tempBucket],
          },
        );
        expect(filteredResult.projects).toEqual([]);
        expect(filteredResult.detectedSources).toEqual([]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
