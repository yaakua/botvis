// @effect-diagnostics nodeBuiltinImport:off -- tests create real symlinks and fixture files.
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { scanProjectDirectory } from "./ProjectDirectoryScanner.ts";

const writeFile = (filePath: string, content: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, content);
  });

describe("ProjectDirectoryScanner", () => {
  it.effect(
    "discovers git repos, worktrees, monorepos, packages, and excludes default/custom directories",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sandbox = yield* fs.makeTempDirectoryScoped({ prefix: "project-dir-scanner-" });
        const home = path.join(sandbox, "home");
        const workspace = path.join(home, "workspace");
        yield* fs.makeDirectory(workspace, { recursive: true });

        // Git + Node/Vite/React/TS repo with .git/config remote
        const webDir = path.join(workspace, "web-app");
        yield* writeFile(
          path.join(webDir, ".git", "config"),
          '[remote "origin"]\n\turl = https://github.com/acme/web-app.git\n',
        );
        yield* writeFile(
          path.join(webDir, "package.json"),
          JSON.stringify({
            name: "acme-web",
            dependencies: { react: "^19.0.0" },
            devDependencies: { vite: "^6.0.0", typescript: "^5.8.0" },
          }),
        );
        // Nested node_modules should be ignored
        yield* writeFile(
          path.join(webDir, "node_modules", "ignored-pkg", "package.json"),
          JSON.stringify({ name: "ignored-pkg" }),
        );

        // Git worktree using .git pointer file -> commondir -> config
        const mainGitDir = path.join(workspace, "main-repo", ".git");
        const wtAdminDir = path.join(mainGitDir, "worktrees", "feature-branch");
        yield* writeFile(
          path.join(mainGitDir, "config"),
          '[remote "origin"]\n\turl = git@github.com:acme/main-repo.git\n',
        );
        yield* writeFile(path.join(wtAdminDir, "commondir"), "../..\n");
        const worktreeDir = path.join(workspace, "feature-wt");
        yield* writeFile(path.join(worktreeDir, ".git"), `gitdir: ${wtAdminDir}\n`);

        // Monorepo with pnpm-workspace.yaml
        const monoDir = path.join(workspace, "my-monorepo");
        yield* writeFile(path.join(monoDir, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
        yield* writeFile(
          path.join(monoDir, "package.json"),
          JSON.stringify({ name: "my-monorepo", workspaces: ["packages/*"] }),
        );

        // Rust package at depth 2
        const rustDir = path.join(workspace, "services", "billing-rs");
        yield* writeFile(path.join(rustDir, "Cargo.toml"), '[package]\nname = "billing"\n');

        // Custom excluded dir
        const customSkipped = path.join(workspace, "archive-ignored", "old-app");
        yield* writeFile(path.join(customSkipped, "go.mod"), "module example.com/old\n");

        // Ordinary folder with no markers
        yield* writeFile(path.join(workspace, "notes", "todo.txt"), "nothing here");

        const existingId = ProjectId.make("proj-web");
        const result = yield* scanProjectDirectory(
          {
            rootPath: "~/workspace",
            maxDepth: 3,
            excludeDirectories: ["archive-ignored"],
          },
          {
            homeDir: home,
            existingProjects: [{ id: existingId, workspaceRoot: webDir }],
          },
        );

        expect(result.truncated).toBe(false);
        expect(result.rootPath).toBe(NodeFS.realpathSync.native(workspace));

        const byTitle = new Map(result.candidates.map((c) => [c.suggestedTitle, c]));
        expect(byTitle.has("ignored-pkg")).toBe(false);
        expect(byTitle.has("old-app")).toBe(false);
        expect(byTitle.has("notes")).toBe(false);

        const web = byTitle.get("web-app");
        expect(web).toBeDefined();
        expect(web?.directoryName).toBe("web-app");
        expect(web?.packageName).toBe("acme-web");
        expect(web?.kind).toBe("git");
        expect(web?.markers).toEqual(
          expect.arrayContaining(["git", "node", "react", "vite", "typescript"]),
        );
        expect(web?.gitRemoteUrl).toBe("https://github.com/acme/web-app.git");
        expect(web?.displayPath).toBe("~/workspace/web-app");
        expect(web?.alreadyAdded).toBe(true);
        expect(web?.existingProjectId).toBe(existingId);

        const wt = byTitle.get("feature-wt");
        expect(wt).toBeDefined();
        expect(wt?.kind).toBe("git-worktree");
        expect(wt?.gitRemoteUrl).toBe("git@github.com:acme/main-repo.git");
        expect(wt?.alreadyAdded).toBe(false);

        const mono = byTitle.get("my-monorepo");
        expect(mono?.directoryName).toBe("my-monorepo");
        expect(mono?.packageName).toBe("my-monorepo");
        expect(mono?.kind).toBe("monorepo");
        expect(mono?.confidence).toBe(1);

        const rust = byTitle.get("billing-rs");
        expect(rust?.kind).toBe("package");
        expect(rust?.markers).toContain("rust");

        // Non-added candidates sort before already-added ones
        const firstAddedIndex = result.candidates.findIndex((c) => c.alreadyAdded);
        const lastNonAddedIndex = result.candidates.findLastIndex((c) => !c.alreadyAdded);
        expect(firstAddedIndex).toBeGreaterThan(lastNonAddedIndex);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("blocks symlinks escaping root and prevents symlink loops", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sandbox = yield* fs.makeTempDirectoryScoped({ prefix: "project-dir-symlink-" });
      const root = path.join(sandbox, "root");
      const outside = path.join(sandbox, "outside-secret");
      yield* writeFile(path.join(outside, "Cargo.toml"), '[package]\nname = "secret"\n');
      yield* writeFile(path.join(root, "inside-app", "go.mod"), "module inside\n");

      NodeFS.symlinkSync(outside, path.join(root, "escape-link"), "dir");
      NodeFS.symlinkSync(root, path.join(root, "inside-app", "loop-link"), "dir");

      const result = yield* scanProjectDirectory({ rootPath: root }, { homeDir: sandbox });
      expect(result.candidates.map((c) => c.suggestedTitle)).toEqual(["inside-app"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "clamps maxDepth to 1..3 and includes root itself only when no child projects exist",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sandbox = yield* fs.makeTempDirectoryScoped({ prefix: "project-dir-depth-" });

        // Nested depths 1..4
        const nestedRoot = path.join(sandbox, "nested");
        yield* writeFile(path.join(nestedRoot, "d1", "go.mod"), "module d1\n");
        yield* writeFile(path.join(nestedRoot, "g1", "d2", "go.mod"), "module d2\n");
        yield* writeFile(path.join(nestedRoot, "g1", "g2", "d3", "go.mod"), "module d3\n");
        yield* writeFile(path.join(nestedRoot, "g1", "g2", "g3", "d4", "go.mod"), "module d4\n");

        // omitted maxDepth defaults to 1 -> only d1
        const defaultDepth = yield* scanProjectDirectory(
          { rootPath: nestedRoot },
          { homeDir: sandbox },
        );
        expect(defaultDepth.candidates.map((c) => c.suggestedTitle)).toEqual(["d1"]);

        // maxDepth 0 clamps to 1 -> only d1
        const depth0 = yield* scanProjectDirectory(
          { rootPath: nestedRoot, maxDepth: 0 },
          { homeDir: sandbox },
        );
        expect(depth0.candidates.map((c) => c.suggestedTitle)).toEqual(["d1"]);

        // maxDepth 10 clamps to 3 -> d1, d2, d3 (not d4)
        const depth10 = yield* scanProjectDirectory(
          { rootPath: nestedRoot, maxDepth: 10 },
          { homeDir: sandbox },
        );
        expect(depth10.candidates.map((c) => c.suggestedTitle).sort()).toEqual(["d1", "d2", "d3"]);

        // Single project root with no child projects -> returns root itself
        const singleRepo = path.join(sandbox, "solo-project");
        yield* writeFile(path.join(singleRepo, "pyproject.toml"), '[project]\nname = "solo"\n');
        yield* fs.makeDirectory(path.join(singleRepo, "src"), { recursive: true });

        const soloResult = yield* scanProjectDirectory(
          { rootPath: singleRepo },
          { homeDir: sandbox },
        );
        expect(soloResult.candidates).toHaveLength(1);
        expect(soloResult.candidates[0]?.suggestedTitle).toBe("solo-project");
        expect(soloResult.candidates[0]?.kind).toBe("package");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("sets truncated when scan limits are exceeded and rejects invalid root paths", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sandbox = yield* fs.makeTempDirectoryScoped({ prefix: "project-dir-limits-" });
      const root = path.join(sandbox, "many");
      for (const name of ["app-a", "app-b", "app-c", "app-d"]) {
        yield* writeFile(path.join(root, name, "go.mod"), `module ${name}\n`);
      }

      const limited = yield* scanProjectDirectory(
        { rootPath: root },
        { homeDir: sandbox, maxCandidates: 2 },
      );
      expect(limited.truncated).toBe(true);
      expect(limited.candidates).toHaveLength(2);

      const missingErr = yield* scanProjectDirectory(
        { rootPath: path.join(sandbox, "does-not-exist") },
        { homeDir: sandbox },
      ).pipe(Effect.flip);
      expect(missingErr._tag).toBe("ProjectDiscoveryError");

      const regularFile = path.join(sandbox, "file.txt");
      yield* writeFile(regularFile, "hello");
      const notDirErr = yield* scanProjectDirectory(
        { rootPath: regularFile },
        { homeDir: sandbox },
      ).pipe(Effect.flip);
      expect(notDirErr._tag).toBe("ProjectDiscoveryError");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "defaults to directory names and sorts by them when sibling packages share a package.json name",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sandbox = yield* fs.makeTempDirectoryScoped({ prefix: "project-dir-dup-pkg-" });
        const root = path.join(sandbox, "workspace");

        for (const folder of ["outlinedraw", "geraimagem", "harudown"]) {
          yield* writeFile(
            path.join(root, folder, "package.json"),
            JSON.stringify({
              name: folder === "harudown" ? "harudown" : "geraimagem-platform",
              workspaces: ["packages/*"],
            }),
          );
        }

        const result = yield* scanProjectDirectory({ rootPath: root }, { homeDir: sandbox });
        expect(result.candidates.map((c) => c.suggestedTitle)).toEqual([
          "geraimagem",
          "harudown",
          "outlinedraw",
        ]);
        expect(result.candidates.map((c) => c.directoryName)).toEqual([
          "geraimagem",
          "harudown",
          "outlinedraw",
        ]);
        expect(result.candidates.map((c) => c.packageName)).toEqual([
          "geraimagem-platform",
          "harudown",
          "geraimagem-platform",
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "groups multi-platform umbrella folders and nests subprojects under detected parents",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sandbox = yield* fs.makeTempDirectoryScoped({ prefix: "project-dir-multi-" });
        const root = path.join(sandbox, "mobile-apps");

        // Case 1: Umbrella folder with no root manifest, only ios (XcodeGen) + android (Gradle)
        const umbrella = path.join(root, "chimewhim");
        yield* writeFile(
          path.join(umbrella, "ios", "project.yml"),
          "name: ChimeWhim\ntargets:\n  ChimeWhim:\n    type: application\n",
        );
        yield* writeFile(
          path.join(umbrella, "android", "settings.gradle.kts"),
          'rootProject.name = "ChimeWhim"\n',
        );

        // Case 2: Root git + expo project containing ios + android subprojects
        const expoApp = path.join(root, "expo-app");
        yield* writeFile(
          path.join(expoApp, ".git", "config"),
          '[remote "origin"]\n\turl = https://github.com/acme/expo-app.git\n',
        );
        yield* writeFile(
          path.join(expoApp, "package.json"),
          JSON.stringify({ name: "expo-app", dependencies: { expo: "^53.0.0" } }),
        );
        yield* fs.makeDirectory(path.join(expoApp, "ios", "ExpoApp.xcodeproj"), {
          recursive: true,
        });
        yield* writeFile(
          path.join(expoApp, "android", "settings.gradle"),
          "rootProject.name='a'\n",
        );

        // Case 3: Generic collection directory with unrelated services (must NOT synthesize parent)
        yield* writeFile(
          path.join(root, "services", "billing-rs", "Cargo.toml"),
          '[package]\nname = "billing"\n',
        );
        yield* writeFile(path.join(root, "services", "auth-go", "go.mod"), "module auth\n");

        // Depth 1: role-subdir peeking discovers chimewhim umbrella + expo-app with subprojects
        const depth1 = yield* scanProjectDirectory(
          { rootPath: root, maxDepth: 1 },
          { homeDir: sandbox },
        );
        const depth1ByTitle = new Map(depth1.candidates.map((c) => [c.suggestedTitle, c]));
        expect([...depth1ByTitle.keys()].sort()).toEqual(["chimewhim", "expo-app"]);

        const chime1 = depth1ByTitle.get("chimewhim");
        expect(chime1?.kind).toBe("multi-platform");
        expect(chime1?.markers).toEqual(
          expect.arrayContaining(["android", "ios", "gradle", "xcodegen"]),
        );
        expect(chime1?.subprojects?.map((s) => s.suggestedTitle)).toEqual([
          "chimewhim / android",
          "chimewhim / ios",
        ]);

        const expo1 = depth1ByTitle.get("expo-app");
        expect(expo1?.kind).toBe("git");
        expect(expo1?.subprojects?.map((s) => s.suggestedTitle)).toEqual([
          "expo-app / android",
          "expo-app / ios",
        ]);

        // Depth 2: keeps chimewhim & expo-app grouped, and lists services/* flat without merging
        const depth2 = yield* scanProjectDirectory(
          { rootPath: root, maxDepth: 2 },
          { homeDir: sandbox },
        );
        expect(depth2.candidates.map((c) => c.suggestedTitle).sort()).toEqual([
          "auth-go",
          "billing-rs",
          "chimewhim",
          "expo-app",
        ]);

        // Direct scan of the multi-platform folder itself returns the synthesized umbrella project
        const directScan = yield* scanProjectDirectory(
          { rootPath: umbrella, maxDepth: 1 },
          { homeDir: sandbox },
        );
        expect(directScan.candidates).toHaveLength(1);
        expect(directScan.candidates[0]?.suggestedTitle).toBe("chimewhim");
        expect(directScan.candidates[0]?.kind).toBe("multi-platform");
        expect(directScan.candidates[0]?.subprojects?.map((s) => s.suggestedTitle)).toEqual([
          "chimewhim / android",
          "chimewhim / ios",
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
