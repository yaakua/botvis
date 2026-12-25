// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodePerfHooks from "node:perf_hooks";
import type {
  ProjectCandidate,
  ProjectHealthObservation,
  ProjectInstance,
  ProjectRootGroup,
  ScanCheckpoint,
} from "@botvis/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { ArtifactStore, getDefaultArtifactsDir } from "./artifact-store.ts";
import {
  DEFAULT_EXCLUDED_DIRECTORIES,
  ProjectDiscovery,
  createProjectRootGroup,
  detectMissingProjects,
  mergeIncrementalProject,
  type ScanResult,
} from "./discovery.ts";
import {
  GitHealthAdapter,
  ProjectHealthMonitor,
  summarizeHealthObservations,
  type HealthObservationSink,
} from "./health.ts";
import { stableProjectKey } from "./id.ts";

const { execFileSync } = NodeChildProcess;
const { mkdtemp, mkdir, rm, symlink, writeFile } = NodeFSP;
const { homedir, tmpdir } = NodeOS;
const { join, resolve } = NodePath;
const { performance } = NodePerfHooks;
const FIXED_EPOCH = "2026-01-01T00:00:00.000Z";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initGitRepo(cwd: string, remoteUrl?: string): void {
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd });
  execFileSync("git", ["config", "user.email", "test@botvis.dev"], { cwd });
  execFileSync("git", ["config", "user.name", "Botvis Test"], { cwd });
  if (remoteUrl) {
    execFileSync("git", ["remote", "add", "origin", remoteUrl], { cwd });
  }
  execFileSync("git", ["add", "."], { cwd });
  execFileSync("git", ["commit", "-q", "-m", "initial commit"], { cwd });
}

class InMemoryRegistryHarness implements HealthObservationSink {
  readonly rootGroups = new Map<string, ProjectRootGroup>();
  readonly candidates = new Map<string, ProjectCandidate>();
  readonly projects = new Map<string, ProjectInstance>();
  readonly healthObservations: ProjectHealthObservation[] = [];

  addRootGroup(group: ProjectRootGroup): void {
    this.rootGroups.set(group.id, group);
  }

  saveCandidates(items: ProjectCandidate[]): void {
    for (const candidate of items) {
      const existing = this.candidates.get(candidate.id);
      if (
        existing &&
        (existing.reviewState === "ignored" || existing.reviewState === "confirmed_folder")
      ) {
        this.candidates.set(candidate.id, { ...candidate, reviewState: existing.reviewState });
      } else {
        this.candidates.set(candidate.id, candidate);
      }
    }
  }

  confirmCandidate(
    candidateId: string,
    overrides: Partial<
      Pick<ProjectInstance, "name" | "userTags" | "aliases" | "userLogoRef" | "kind" | "status">
    > = {},
  ): ProjectInstance {
    const candidate = this.candidates.get(candidateId);
    if (!candidate) throw new Error(`Candidate ${candidateId} not found`);
    const group = this.rootGroups.get(candidate.rootGroupId);
    if (!group) throw new Error(`Root group ${candidate.rootGroupId} not found`);
    candidate.reviewState = "confirmed_project";
    const project = ProjectDiscovery.toProject(candidate, group, overrides);
    this.projects.set(project.id, project);
    return project;
  }

  ignoreCandidate(candidateId: string): void {
    const candidate = this.candidates.get(candidateId);
    if (candidate) candidate.reviewState = "ignored";
  }

  markCandidateFolder(candidateId: string): void {
    const candidate = this.candidates.get(candidateId);
    if (candidate) candidate.reviewState = "confirmed_folder";
  }

  applyIncrementalScan(
    rootGroupId: string,
    scan: ScanResult,
  ): { promotedProjects: ProjectInstance[]; missingProjects: ProjectInstance[] } {
    const group = this.rootGroups.get(rootGroupId);
    if (!group) throw new Error(`Root group ${rootGroupId} not found`);

    this.saveCandidates(scan.candidates);

    const byPath = new Map<string, ProjectInstance>();
    for (const project of this.projects.values()) {
      byPath.set(resolve(project.realPath), project);
    }

    const promotedProjects: ProjectInstance[] = [];
    for (const cand of scan.candidates) {
      const stored = this.candidates.get(cand.id) ?? cand;
      const existing = byPath.get(resolve(cand.realPath));
      if (existing) {
        const merged = mergeIncrementalProject(existing, cand);
        this.projects.set(merged.id, merged);
      } else if (stored.reviewState === "confirmed_project") {
        const project = ProjectDiscovery.toProject(cand, group);
        this.projects.set(project.id, project);
        promotedProjects.push(project);
      }
    }

    const missingProjects: ProjectInstance[] = [];
    for (const missingId of scan.missingProjectIds) {
      const proj = this.projects.get(missingId);
      if (proj) {
        const updated: ProjectInstance = {
          ...proj,
          status: "missing",
          updatedAt: FIXED_EPOCH,
        };
        this.projects.set(updated.id, updated);
        missingProjects.push(updated);
      }
    }

    return { promotedProjects, missingProjects };
  }

  async recordProjectHealth(
    observation: ProjectHealthObservation,
  ): Promise<ProjectHealthObservation> {
    this.healthObservations.push(observation);
    const project = this.projects.get(observation.projectId);
    if (project) {
      this.projects.set(project.id, {
        ...project,
        healthStatus: observation.healthStatus,
        healthSource: observation.source,
        healthSummary: observation.summary ?? observation.lastError ?? observation.healthStatus,
        healthObservedAt: observation.observedAt,
      });
    }
    return observation;
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("ProjectDiscovery", () => {
  it("finds common projects within three levels and skips dependencies", async () => {
    const root = await makeTempDir("botvis-discovery-");
    await mkdir(join(root, "web", "src"), { recursive: true });
    await mkdir(join(root, "web", "node_modules", "nested"), { recursive: true });
    await mkdir(join(root, "plain", "nested", "deep"), { recursive: true });
    await writeFile(join(root, "web", "package.json"), '{"name":"fixture"}');
    await writeFile(join(root, "web", "node_modules", "nested", "package.json"), "{}");

    const result = await new ProjectDiscovery(createProjectRootGroup(root)).scan();
    expect(result.processedDirectories).toBeGreaterThan(0);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.projectKind).toBe("web");
    expect(result.candidates[0]?.realPath.endsWith("/web")).toBe(true);
    expect(result.ordinaryFolders.some((f) => f.realPath.endsWith("/plain"))).toBe(true);
  });

  it("enforces maxDepth=3 boundary and default exclude patterns", async () => {
    const root = await makeTempDir("botvis-depth-");
    await mkdir(join(root, "l1", "l2", "l3", "l4"), { recursive: true });
    await writeFile(join(root, "l1", "l2", "l3", "go.mod"), "module example.com/level3\n");
    await writeFile(join(root, "l1", "l2", "l3", "l4", "go.mod"), "module example.com/level4\n");

    for (const excluded of [
      "dist",
      "build",
      ".next",
      "vendor",
      "Pods",
      "target",
      ".venv",
      "DerivedData",
    ]) {
      expect(DEFAULT_EXCLUDED_DIRECTORIES).toContain(excluded);
      await mkdir(join(root, excluded, "hidden-app"), { recursive: true });
      await writeFile(join(root, excluded, "hidden-app", "package.json"), '{"name":"hidden"}');
    }

    const result = await new ProjectDiscovery(
      createProjectRootGroup(root, { maxDepth: 99 }),
    ).scan();
    const paths = result.candidates.map((c) => c.realPath);
    expect(paths.some((p) => p.endsWith("/l1/l2/l3"))).toBe(true);
    expect(paths.some((p) => p.endsWith("/l4"))).toBe(false);
    expect(paths.some((p) => p.includes("hidden-app"))).toBe(false);
  });

  it("does not follow symlinks outside the configured root and handles internal symlink loops safely", async () => {
    const root = await makeTempDir("botvis-discovery-");
    const outside = await makeTempDir("botvis-outside-");
    await writeFile(join(outside, "package.json"), '{"name":"outside"}');
    await symlink(outside, join(root, "external-link"));

    // Internal symlink cycle
    await mkdir(join(root, "loop-a"), { recursive: true });
    await writeFile(join(root, "loop-a", "Cargo.toml"), '[package]\nname="loop-a"\n');
    await symlink(join(root, "loop-a"), join(root, "loop-a", "self-link"));

    const result = await new ProjectDiscovery(createProjectRootGroup(root)).scan();
    expect(
      result.candidates.some((candidate) => candidate.realPath.includes("botvis-outside")),
    ).toBe(false);
    expect(result.candidates.filter((c) => c.realPath.endsWith("/loop-a"))).toHaveLength(1);
  });

  it("detects Git, Web/JS, Apple, Android/Java, Python, Go, Rust, Flutter, Docker, Terraform, and K8s signals", async () => {
    const root = await makeTempDir("botvis-frameworks-");

    // Next.js + Git
    await mkdir(join(root, "next-web"), { recursive: true });
    await writeFile(
      join(root, "next-web", "package.json"),
      JSON.stringify({ name: "next-web", dependencies: { next: "15.0.0" } }),
    );
    await writeFile(join(root, "next-web", "next.config.mjs"), "export default {};");
    initGitRepo(join(root, "next-web"), "https://github.com/botvis/next-web.git");

    // Electron desktop
    await mkdir(join(root, "desktop-app"), { recursive: true });
    await writeFile(
      join(root, "desktop-app", "package.json"),
      JSON.stringify({ name: "desktop-app", devDependencies: { electron: "33.0.0" } }),
    );

    // Expo mobile
    await mkdir(join(root, "expo-app"), { recursive: true });
    await writeFile(
      join(root, "expo-app", "package.json"),
      JSON.stringify({
        name: "expo-app",
        dependencies: { expo: "52.0.0", "react-native": "0.76.0" },
      }),
    );

    // Apple Xcode / Swift
    await mkdir(join(root, "mac-tool", "MacTool.xcodeproj"), { recursive: true });
    await writeFile(join(root, "mac-tool", "Package.swift"), "// swift-tools-version: 6.0\n");

    // Android / Java
    await mkdir(join(root, "android-app", "src", "main", "java"), { recursive: true });
    await writeFile(
      join(root, "android-app", "settings.gradle.kts"),
      'rootProject.name = "android-app"',
    );
    await writeFile(join(root, "android-app", "AndroidManifest.xml"), "<manifest/>");

    // Python Django
    await mkdir(join(root, "py-api"), { recursive: true });
    await writeFile(join(root, "py-api", "pyproject.toml"), '[project]\nname = "py-api"\n');
    await writeFile(join(root, "py-api", "manage.py"), "#!/usr/bin/env python\n");

    // Go
    await mkdir(join(root, "go-svc"), { recursive: true });
    await writeFile(join(root, "go-svc", "go.mod"), "module example.com/go-svc\n");

    // Rust
    await mkdir(join(root, "rust-cli"), { recursive: true });
    await writeFile(join(root, "rust-cli", "Cargo.toml"), '[package]\nname = "rust-cli"\n');

    // Flutter
    await mkdir(join(root, "flutter-app", "ios"), { recursive: true });
    await mkdir(join(root, "flutter-app", "android"), { recursive: true });
    await writeFile(join(root, "flutter-app", "pubspec.yaml"), "name: flutter_app\n");

    // Infra: Terraform + K8s + Docker
    await mkdir(join(root, "infra-stack"), { recursive: true });
    await writeFile(
      join(root, "infra-stack", "main.tf"),
      'terraform { required_version = ">= 1.5" }',
    );
    await writeFile(join(root, "infra-stack", "Chart.yaml"), "apiVersion: v2\nname: stack\n");
    await writeFile(join(root, "infra-stack", "Dockerfile"), "FROM alpine:3.20\n");

    // Monorepo container
    await mkdir(join(root, "mono-repo", "packages", "pkg-a"), { recursive: true });
    await writeFile(
      join(root, "mono-repo", "package.json"),
      JSON.stringify({ name: "mono", workspaces: ["packages/*"] }),
    );
    await writeFile(join(root, "mono-repo", "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
    await writeFile(
      join(root, "mono-repo", "packages", "pkg-a", "package.json"),
      JSON.stringify({ name: "pkg-a" }),
    );

    const result = await new ProjectDiscovery(createProjectRootGroup(root)).scan();
    const bySuffix = (suffix: string) =>
      result.candidates.find((c) => c.realPath.endsWith(`/${suffix}`));

    const nextWeb = bySuffix("next-web");
    expect(nextWeb).toBeDefined();
    expect(nextWeb?.projectKind).toBe("web");
    expect(nextWeb?.derivedTags).toEqual(expect.arrayContaining(["git", "web", "nextjs"]));
    expect(nextWeb?.remoteUrl).toBe("https://github.com/botvis/next-web.git");
    expect(nextWeb?.gitCommonDir).toBeTruthy();
    expect(nextWeb?.reviewState).toBe("confirmed_project");

    expect(bySuffix("desktop-app")?.projectKind).toBe("desktop");
    expect(bySuffix("desktop-app")?.derivedTags).toContain("electron");

    expect(bySuffix("expo-app")?.projectKind).toBe("app");
    expect(bySuffix("expo-app")?.derivedTags).toEqual(
      expect.arrayContaining(["mobile", "expo", "react-native"]),
    );

    expect(bySuffix("mac-tool")?.projectKind).toBe("desktop");
    expect(bySuffix("mac-tool")?.derivedTags).toEqual(expect.arrayContaining(["apple", "swift"]));

    expect(bySuffix("android-app")?.projectKind).toBe("app");
    expect(bySuffix("android-app")?.derivedTags).toEqual(
      expect.arrayContaining(["android", "java"]),
    );

    expect(bySuffix("py-api")?.projectKind).toBe("backend");
    expect(bySuffix("py-api")?.derivedTags).toEqual(expect.arrayContaining(["python", "django"]));

    expect(bySuffix("go-svc")?.projectKind).toBe("backend");
    expect(bySuffix("go-svc")?.derivedTags).toContain("go");

    expect(bySuffix("rust-cli")?.projectKind).toBe("backend");
    expect(bySuffix("rust-cli")?.derivedTags).toContain("rust");

    expect(bySuffix("flutter-app")?.projectKind).toBe("app");
    expect(bySuffix("flutter-app")?.derivedTags).toContain("flutter");

    expect(bySuffix("infra-stack")?.projectKind).toBe("infra");
    expect(bySuffix("infra-stack")?.derivedTags).toEqual(
      expect.arrayContaining(["infra", "terraform", "kubernetes", "docker"]),
    );

    expect(bySuffix("mono-repo")?.kind).toBe("container");
    expect(bySuffix("mono-repo")?.derivedTags).toContain("monorepo");
    expect(bySuffix("pkg-a")?.projectKind).toBe("web");

    // Additional common frameworks & multi-module framework aggregation
    const fwRoot = await makeTempDir("botvis-more-frameworks-");

    // Vue / Nuxt + NestJS + Angular + Spring Boot + FastAPI + Tauri + Laravel + Multi-module
    await mkdir(join(fwRoot, "nuxt-site"), { recursive: true });
    await writeFile(
      join(fwRoot, "nuxt-site", "package.json"),
      JSON.stringify({ name: "nuxt-site", dependencies: { nuxt: "3.14.0", vue: "3.5.0" } }),
    );
    await writeFile(join(fwRoot, "nuxt-site", "nuxt.config.ts"), "export default {};");

    await mkdir(join(fwRoot, "ng-admin"), { recursive: true });
    await writeFile(join(fwRoot, "ng-admin", "angular.json"), "{}");
    await writeFile(
      join(fwRoot, "ng-admin", "package.json"),
      JSON.stringify({ name: "ng-admin", dependencies: { "@angular/core": "19.0.0" } }),
    );

    await mkdir(join(fwRoot, "nest-api"), { recursive: true });
    await writeFile(join(fwRoot, "nest-api", "nest-cli.json"), "{}");
    await writeFile(
      join(fwRoot, "nest-api", "package.json"),
      JSON.stringify({ name: "nest-api", dependencies: { "@nestjs/core": "10.0.0" } }),
    );

    await mkdir(join(fwRoot, "spring-svc"), { recursive: true });
    await writeFile(
      join(fwRoot, "spring-svc", "pom.xml"),
      "<project><parent><artifactId>spring-boot-starter-parent</artifactId></parent></project>",
    );

    await mkdir(join(fwRoot, "fastapi-svc"), { recursive: true });
    await writeFile(
      join(fwRoot, "fastapi-svc", "pyproject.toml"),
      '[project]\nname="fastapi-svc"\ndependencies=["fastapi>=0.115"]\n',
    );

    await mkdir(join(fwRoot, "tauri-app", "src-tauri"), { recursive: true });
    await writeFile(
      join(fwRoot, "tauri-app", "package.json"),
      JSON.stringify({ name: "tauri-app", devDependencies: { "@tauri-apps/cli": "2.0.0" } }),
    );
    await writeFile(
      join(fwRoot, "tauri-app", "src-tauri", "tauri.conf.json"),
      JSON.stringify({ bundle: { icon: ["icons/icon.png"] } }),
    );

    await mkdir(join(fwRoot, "laravel-api"), { recursive: true });
    await writeFile(
      join(fwRoot, "laravel-api", "composer.json"),
      JSON.stringify({ require: { "laravel/framework": "^11.0" } }),
    );

    await mkdir(join(fwRoot, "multi-mod", "frontend"), { recursive: true });
    await mkdir(join(fwRoot, "multi-mod", "backend"), { recursive: true });
    await writeFile(
      join(fwRoot, "multi-mod", "frontend", "package.json"),
      JSON.stringify({ dependencies: { vue: "3.5.0" } }),
    );
    await writeFile(
      join(fwRoot, "multi-mod", "backend", "pom.xml"),
      "<project><artifactId>spring-boot-starter-web</artifactId></project>",
    );
    initGitRepo(join(fwRoot, "multi-mod"), "https://github.com/botvis/multi-mod.git");

    const fwResult = await new ProjectDiscovery(createProjectRootGroup(fwRoot)).scan();
    const fwBySuffix = (suffix: string) =>
      fwResult.candidates.find((c) => c.realPath.endsWith(`/${suffix}`));

    expect(fwBySuffix("nuxt-site")?.derivedTags).toEqual(
      expect.arrayContaining(["web", "nuxt", "vue"]),
    );
    expect(fwBySuffix("ng-admin")?.derivedTags).toEqual(expect.arrayContaining(["web", "angular"]));
    expect(fwBySuffix("nest-api")?.projectKind).toBe("backend");
    expect(fwBySuffix("nest-api")?.derivedTags).toContain("nestjs");
    expect(fwBySuffix("spring-svc")?.projectKind).toBe("backend");
    expect(fwBySuffix("spring-svc")?.derivedTags).toEqual(
      expect.arrayContaining(["java", "spring-boot"]),
    );
    expect(fwBySuffix("fastapi-svc")?.projectKind).toBe("backend");
    expect(fwBySuffix("fastapi-svc")?.derivedTags).toEqual(
      expect.arrayContaining(["python", "fastapi"]),
    );
    expect(fwBySuffix("tauri-app")?.projectKind).toBe("desktop");
    expect(fwBySuffix("tauri-app")?.derivedTags).toEqual(
      expect.arrayContaining(["tauri", "desktop", "rust"]),
    );
    expect(fwBySuffix("laravel-api")?.projectKind).toBe("backend");
    expect(fwBySuffix("laravel-api")?.derivedTags).toEqual(
      expect.arrayContaining(["php", "laravel"]),
    );
    expect(fwBySuffix("multi-mod")?.derivedTags).toEqual(
      expect.arrayContaining(["vue", "java", "spring-boot"]),
    );
  });

  it("ranks logo candidates 1-6, caches thumbnails, and never overwrites userLogoRef", async () => {
    const root = await makeTempDir("botvis-logos-");
    const artDir = await makeTempDir("botvis-artifacts-");
    const artifacts = new ArtifactStore({ baseDir: artDir });

    // Project with config icon (priority 2) + root logo (3) + public favicon (4) + README image (6)
    await mkdir(join(root, "app-config", "public"), { recursive: true });
    await writeFile(
      join(root, "app-config", "custom-icon.png"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
    );
    await writeFile(join(root, "app-config", "logo.svg"), "<svg/>");
    await writeFile(join(root, "app-config", "public", "favicon.ico"), "ico");
    await writeFile(join(root, "app-config", "README.md"), "# App\n![Banner](./logo.svg)\n");
    await writeFile(
      join(root, "app-config", "package.json"),
      JSON.stringify({ name: "app-config", icon: "./custom-icon.png" }),
    );

    // Project with only mobile AppIcon (priority 5) + README remote image (priority 6)
    await mkdir(join(root, "app-mobile", "Assets.xcassets", "AppIcon.appiconset"), {
      recursive: true,
    });
    await writeFile(join(root, "app-mobile", "Package.swift"), "// swift-tools-version: 6.0\n");
    await writeFile(
      join(root, "app-mobile", "Assets.xcassets", "AppIcon.appiconset", "icon.png"),
      Buffer.from([1, 2, 3, 4]),
    );
    await writeFile(
      join(root, "app-mobile", "README.md"),
      "![Logo](https://botvis.dev/logo.png)\n",
    );

    // Project with nested src/app/favicon.ico (priority 4)
    await mkdir(join(root, "nested-web", "src", "app"), { recursive: true });
    await writeFile(join(root, "nested-web", "next.config.mjs"), "export default {};\n");
    await writeFile(
      join(root, "nested-web", "package.json"),
      JSON.stringify({ dependencies: { next: "15.0.0" } }),
    );
    await writeFile(join(root, "nested-web", "src", "app", "favicon.ico"), "ico");

    // Deep multi-module favicon (depth 5: modules/portal-web/src/main/resources/static/favicon.ico)
    await mkdir(
      join(root, "deep-portal", "modules", "portal-web", "src", "main", "resources", "static"),
      {
        recursive: true,
      },
    );
    await writeFile(
      join(root, "deep-portal", "pom.xml"),
      "<project><artifactId>spring-boot-starter-web</artifactId></project>",
    );
    await writeFile(
      join(
        root,
        "deep-portal",
        "modules",
        "portal-web",
        "src",
        "main",
        "resources",
        "static",
        "favicon.ico",
      ),
      "ico",
    );

    // Native iOS project with Images.xcassets/AppIcon.appiconset preferring 1024px over 20x20
    await mkdir(join(root, "ios-native", "ios", "MyApp", "Images.xcassets", "AppIcon.appiconset"), {
      recursive: true,
    });
    await writeFile(join(root, "ios-native", "ios", "MyApp", "Podfile"), "platform :ios, '17.0'\n");
    await writeFile(join(root, "ios-native", "Package.swift"), "// swift-tools-version: 6.0\n");
    await writeFile(
      join(
        root,
        "ios-native",
        "ios",
        "MyApp",
        "Images.xcassets",
        "AppIcon.appiconset",
        "AppIcon-20x20.png",
      ),
      Buffer.from([1, 2]),
    );
    await writeFile(
      join(
        root,
        "ios-native",
        "ios",
        "MyApp",
        "Images.xcassets",
        "AppIcon.appiconset",
        "AppIcon-1024.png",
      ),
      Buffer.from([1, 2, 3, 4]),
    );

    // Modern Android project with mipmap-xxhdpi/ic_launcher.webp skipping ic_launcher_background.webp
    await mkdir(join(root, "android-modern", "app", "src", "main", "res", "mipmap-xxhdpi"), {
      recursive: true,
    });
    await writeFile(
      join(root, "android-modern", "settings.gradle.kts"),
      'rootProject.name = "android-modern"',
    );
    await writeFile(
      join(root, "android-modern", "app", "src", "main", "AndroidManifest.xml"),
      "<manifest/>",
    );
    await writeFile(
      join(
        root,
        "android-modern",
        "app",
        "src",
        "main",
        "res",
        "mipmap-xxhdpi",
        "ic_launcher_background.webp",
      ),
      Buffer.from([1, 1]),
    );
    await writeFile(
      join(
        root,
        "android-modern",
        "app",
        "src",
        "main",
        "res",
        "mipmap-xxhdpi",
        "ic_launcher.webp",
      ),
      Buffer.from([2, 2]),
    );

    const group = createProjectRootGroup(root);
    const firstScan = await new ProjectDiscovery(group).scan({ artifactStore: artifacts });

    const nestedWeb = firstScan.candidates.find((c) => c.realPath.endsWith("/nested-web"));
    expect(nestedWeb?.derivedTags).toEqual(expect.arrayContaining(["web", "nextjs"]));
    expect(nestedWeb?.logoRef?.endsWith("/src/app/favicon.ico")).toBe(true);

    const deepPortal = firstScan.candidates.find((c) => c.realPath.endsWith("/deep-portal"));
    expect(
      deepPortal?.logoRef?.endsWith("/modules/portal-web/src/main/resources/static/favicon.ico"),
    ).toBe(true);

    const iosNative = firstScan.candidates.find((c) => c.realPath.endsWith("/ios-native"));
    expect(iosNative?.derivedTags).toEqual(expect.arrayContaining(["apple", "ios", "swift"]));
    expect(iosNative?.logoRef?.endsWith("/AppIcon-1024.png")).toBe(true);

    const androidModern = firstScan.candidates.find((c) => c.realPath.endsWith("/android-modern"));
    expect(androidModern?.derivedTags).toContain("android");
    expect(androidModern?.logoRef?.endsWith("/mipmap-xxhdpi/ic_launcher.webp")).toBe(true);

    const configCand = firstScan.candidates.find((c) => c.realPath.endsWith("/app-config"));
    expect(configCand).toBeDefined();
    expect(configCand?.logoCandidates?.map((l) => l.priority)).toEqual([2, 3, 4]);
    expect(configCand?.logoRef?.endsWith("/custom-icon.png")).toBe(true);
    expect(configCand?.logoCandidates?.some((l) => Boolean(l.artifactId))).toBe(true);

    const mobileCand = firstScan.candidates.find((c) => c.realPath.endsWith("/app-mobile"));
    expect(mobileCand?.logoCandidates?.map((l) => l.priority)).toEqual([5, 6]);
    expect(mobileCand?.logoRef?.endsWith("/icon.png")).toBe(true);

    // Confirm with userLogoRef (priority 1) and run incremental scan
    const existingProject = ProjectDiscovery.toProject(configCand!, group, {
      name: "User Custom Name",
      userTags: ["vip", "prod"],
      aliases: ["my-app"],
      userLogoRef: "/user/chosen/avatar.png",
    });

    const secondScan = await new ProjectDiscovery(group).scan({
      existingProjects: [existingProject],
    });
    const updatedCand = secondScan.candidates.find((c) => c.realPath.endsWith("/app-config"));
    expect(updatedCand?.logoCandidates?.[0]).toMatchObject({ priority: 1, source: "user" });

    // Strict separation: mergeIncrementalProject NEVER overwrites user overrides
    const merged = mergeIncrementalProject(existingProject, updatedCand!);
    expect(merged.name).toBe("User Custom Name");
    expect(merged.userTags).toEqual(["vip", "prod"]);
    expect(merged.aliases).toEqual(["my-app"]);
    expect(merged.userLogoRef).toBe("/user/chosen/avatar.png");
    expect(merged.derivedTags).toEqual(updatedCand!.derivedTags);

    // Explicit resetAutoDetection resets auto-detected name & kind while keeping userLogoRef
    const reset = mergeIncrementalProject(existingProject, updatedCand!, {
      resetAutoDetection: true,
    });
    expect(reset.name).toBe("app-config");
    expect(reset.kind).toBe(updatedCand!.projectKind);
    expect(reset.userLogoRef).toBe("/user/chosen/avatar.png");
  });

  it("supports checkpoint pause/resume, abort cancellation, and preserves missing confirmed projects", async () => {
    const root = await makeTempDir("botvis-checkpoint-");
    await mkdir(join(root, "alpha"), { recursive: true });
    await mkdir(join(root, "beta"), { recursive: true });
    await mkdir(join(root, "gamma"), { recursive: true });
    await writeFile(join(root, "alpha", "go.mod"), "module a\n");
    await writeFile(join(root, "beta", "go.mod"), "module b\n");
    await writeFile(join(root, "gamma", "go.mod"), "module c\n");

    const group = createProjectRootGroup(root);
    const checkpoints: ScanCheckpoint[] = [];
    let seenCount = 0;

    // Pause after 2 directories (root + first child)
    const pausedRes = await new ProjectDiscovery(group).scan({
      shouldPause: () => seenCount >= 2,
      onProgress: () => {
        seenCount += 1;
      },
      onCheckpoint: (cp) => {
        checkpoints.push(cp);
      },
    });
    expect(pausedRes.paused).toBe(true);
    expect(pausedRes.checkpoint.status).toBe("paused");
    expect(pausedRes.checkpoint.queue.length).toBeGreaterThan(0);
    expect(checkpoints.length).toBeGreaterThan(0);

    // Resume from saved checkpoint and discover remaining projects
    const resumedRes = await new ProjectDiscovery(group).scan({
      checkpoint: pausedRes.checkpoint,
    });
    expect(resumedRes.paused).toBe(false);
    expect(resumedRes.checkpoint.status).toBe("completed");
    const combinedPaths = new Set([
      ...pausedRes.candidates.map((c) => c.realPath),
      ...resumedRes.candidates.map((c) => c.realPath),
    ]);
    expect(combinedPaths.size).toBe(3);

    // AbortSignal cancellation
    const controller = new AbortController();
    controller.abort();
    const abortedRes = await new ProjectDiscovery(group).scan({ signal: controller.signal });
    expect(abortedRes.aborted).toBe(true);
    expect(abortedRes.checkpoint.status).toBe("cancelled");

    // Missing project detection: never deletes confirmed project record, marks status='missing'
    const registry = new InMemoryRegistryHarness();
    registry.addRootGroup(group);
    const fullScan = await new ProjectDiscovery(group).scan();
    registry.saveCandidates(fullScan.candidates);
    const alphaCand = fullScan.candidates.find((c) => c.realPath.endsWith("/alpha"))!;
    const betaCand = fullScan.candidates.find((c) => c.realPath.endsWith("/beta"))!;
    const alphaProj = registry.confirmCandidate(alphaCand.id, { userTags: ["keep-me"] });
    const betaProj = registry.confirmCandidate(betaCand.id);

    // Stable key includes hostId + realPath + gitCommonDir
    expect(alphaProj.stableKey).toBe(
      stableProjectKey(group.hostId, alphaProj.realPath, alphaProj.gitCommonDir),
    );

    // Delete alpha on disk and run incremental scan
    await rm(join(root, "alpha"), { recursive: true, force: true });
    const missingCheck = await detectMissingProjects([alphaProj, betaProj], group.id);
    expect(missingCheck.missing.map((p) => p.id)).toEqual([alphaProj.id]);

    const afterDeleteScan = await new ProjectDiscovery(group).scan({
      existingProjects: [...registry.projects.values()],
    });
    expect(afterDeleteScan.missingProjectIds).toContain(alphaProj.id);
    const inc = registry.applyIncrementalScan(group.id, afterDeleteScan);
    expect(inc.missingProjects.map((p) => p.id)).toContain(alphaProj.id);

    const preservedAlpha = registry.projects.get(alphaProj.id);
    expect(preservedAlpha?.status).toBe("missing");
    expect(preservedAlpha?.userTags).toEqual(["keep-me"]);
  });

  it("auto-promotes high-confidence Git candidates without resurrecting ignored or folder candidates", async () => {
    const root = await makeTempDir("botvis-autopromote-");

    // High-confidence Git repos -> reviewState === "confirmed_project"
    await mkdir(join(root, "web-shop"), { recursive: true });
    await writeFile(
      join(root, "web-shop", "package.json"),
      JSON.stringify({ name: "web-shop", dependencies: { next: "15.0.0" } }),
    );
    await writeFile(join(root, "web-shop", "next.config.mjs"), "export default {};");
    initGitRepo(join(root, "web-shop"), "https://github.com/botvis/web-shop.git");

    await mkdir(join(root, "go-gateway"), { recursive: true });
    await writeFile(join(root, "go-gateway", "go.mod"), "module example.com/go-gateway\n");
    initGitRepo(join(root, "go-gateway"), "https://github.com/botvis/go-gateway.git");

    // Candidate that user explicitly ignored / marked as folder before rescan
    await mkdir(join(root, "ignored-repo"), { recursive: true });
    await writeFile(join(root, "ignored-repo", "Cargo.toml"), '[package]\nname = "ignored-repo"\n');
    initGitRepo(join(root, "ignored-repo"));

    await mkdir(join(root, "folder-repo"), { recursive: true });
    await writeFile(join(root, "folder-repo", "Cargo.toml"), '[package]\nname = "folder-repo"\n');
    initGitRepo(join(root, "folder-repo"));

    // Medium-confidence non-git project -> stays pending
    await mkdir(join(root, "pending-py"), { recursive: true });
    await writeFile(join(root, "pending-py", "requirements.txt"), "requests==2.32.0\n");

    const registry = new InMemoryRegistryHarness();
    const group = createProjectRootGroup(root, { name: "qa-workspace" });
    registry.addRootGroup(group);

    // Pre-mark ignored-repo and folder-repo as user-reviewed before scanning
    const preScan = await new ProjectDiscovery(group).scan();
    registry.saveCandidates(preScan.candidates);
    const ignoredCand = preScan.candidates.find((c) => c.realPath.endsWith("/ignored-repo"))!;
    const folderCand = preScan.candidates.find((c) => c.realPath.endsWith("/folder-repo"))!;
    registry.ignoreCandidate(ignoredCand.id);
    registry.markCandidateFolder(folderCand.id);

    // Run incremental scan apply
    const scanRes = await new ProjectDiscovery(group).scan();
    const applied = registry.applyIncrementalScan(group.id, scanRes);

    const projects = [...registry.projects.values()];
    const projectNames = projects.map((p) => p.name).sort();
    expect(projectNames).toEqual(["go-gateway", "web-shop"]);
    expect(applied.promotedProjects.map((p) => p.name).sort()).toEqual(["go-gateway", "web-shop"]);

    // Verify pending-py remains pending and ignored/folder candidates were NOT resurrected
    const candidates = [...registry.candidates.values()];
    expect(candidates.find((c) => c.realPath.endsWith("/pending-py"))?.reviewState).toBe("pending");
    expect(candidates.find((c) => c.realPath.endsWith("/ignored-repo"))?.reviewState).toBe(
      "ignored",
    );
    expect(candidates.find((c) => c.realPath.endsWith("/folder-repo"))?.reviewState).toBe(
      "confirmed_folder",
    );
    expect(
      projects.some(
        (p) => p.name === "ignored-repo" || p.name === "folder-repo" || p.name === "pending-py",
      ),
    ).toBe(false);

    // Re-running applyIncrementalScan is idempotent and does not duplicate projects
    const secondApplied = registry.applyIncrementalScan(group.id, scanRes);
    expect(secondApplied.promotedProjects).toHaveLength(0);
    expect([...registry.projects.values()].map((p) => p.name).sort()).toEqual([
      "go-gateway",
      "web-shop",
    ]);
  });

  it("benchmarks 100-project initial and incremental filesystem scan while preserving user overrides", async () => {
    const dir = await makeTempDir("botvis-scan100-");
    const wsDir = join(dir, "ws");
    await mkdir(wsDir, { recursive: true });

    await Promise.all(
      Array.from({ length: 100 }, async (_, idx) => {
        const projDir = join(wsDir, `web-proj-${String(idx).padStart(3, "0")}`);
        await mkdir(projDir, { recursive: true });
        await writeFile(
          join(projDir, "package.json"),
          JSON.stringify({ name: `web-proj-${idx}`, dependencies: { vite: "6.0.0" } }),
        );
      }),
    );

    const registry = new InMemoryRegistryHarness();
    const group = createProjectRootGroup(wsDir, { name: "bench-100" });
    registry.addRootGroup(group);

    // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- 100-project discovery scan benchmark
    const t0 = performance.now();
    const firstScan = await new ProjectDiscovery(group).scan();
    // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- 100-project discovery scan benchmark
    const initialMs = performance.now() - t0;
    expect(firstScan.candidates).toHaveLength(100);
    expect(initialMs).toBeLessThan(15_000);

    registry.saveCandidates(firstScan.candidates);
    const confirmedFirst = registry.confirmCandidate(firstScan.candidates[0]!.id, {
      name: "Pinned Custom Name",
      userTags: ["custom-vip"],
      aliases: ["pinned"],
      userLogoRef: "/pinned/logo.png",
    });

    // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- 100-project incremental scan benchmark
    const t1 = performance.now();
    const incScan = await new ProjectDiscovery(group).scan({
      existingProjects: [...registry.projects.values()],
    });
    registry.applyIncrementalScan(group.id, incScan);
    // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- 100-project incremental scan benchmark
    const incrementalMs = performance.now() - t1;
    expect(incrementalMs).toBeLessThan(15_000);

    const refreshed = registry.projects.get(confirmedFirst.id);
    expect(refreshed?.name).toBe("Pinned Custom Name");
    expect(refreshed?.userTags).toEqual(["custom-vip"]);
    expect(refreshed?.userLogoRef).toBe("/pinned/logo.png");
  });
});

describe("ArtifactStore", () => {
  it("defaults to ~/.botvis/artifacts, enforces path safety, and redacts handoff secrets", async () => {
    const prevArtifactEnv = process.env.BOTVIS_ARTIFACT_DIR;
    const prevHomeEnv = process.env.BOTVIS_HOME_DIR;
    delete process.env.BOTVIS_ARTIFACT_DIR;
    delete process.env.BOTVIS_HOME_DIR;
    try {
      expect(getDefaultArtifactsDir()).toBe(resolve(homedir(), ".botvis", "artifacts"));
    } finally {
      if (prevArtifactEnv !== undefined) process.env.BOTVIS_ARTIFACT_DIR = prevArtifactEnv;
      if (prevHomeEnv !== undefined) process.env.BOTVIS_HOME_DIR = prevHomeEnv;
    }

    const baseDir = await makeTempDir("botvis-art-");
    const store = new ArtifactStore({ baseDir, maxArtifactBytes: 4096 });

    const diffRec = await store.putDiff("--- a/file.ts\n+++ b/file.ts\n");
    expect(diffRec.kind).toBe("diff");
    expect(await store.readText(diffRec.id)).toContain("+++ b/file.ts");

    const testRec = await store.putTestOutput("PASS 42/42");
    expect(testRec.kind).toBe("test_output");

    const handoffRec = await store.putHandoffContext({
      schemaVersion: 1,
      conversationId: "conv_1",
      taskId: "task_1",
      sourceRunId: "run_1",
      goal: "Use Bearer supersecrettoken12345 to deploy",
      acceptanceCriteria: ["all tests pass"],
      userConstraints: [],
      decisions: ["sk-ant-1234567890abcdef"],
      projectId: "proj_1",
      worktreeId: null,
      baseCommit: "abc1234",
      diffArtifactId: diffRec.id,
      testArtifactId: testRec.id,
      recentSummary: "Clean summary",
      openQuestions: [],
      nextActions: ["continue"],
      permissionMode: "workspace_write",
      riskFlags: [],
      excludedSecrets: [],
    });
    const handoffRaw = await store.readText(handoffRec.id);
    expect(handoffRaw).toContain("[redacted]");
    expect(handoffRaw).not.toContain("supersecrettoken12345");
    expect(handoffRaw).not.toContain("sk-ant-1234567890abcdef");

    await expect(store.put({ id: "../escape", kind: "log", content: "bad" })).rejects.toThrow(
      /Invalid artifactId/,
    );
    await expect(store.put({ kind: "log", content: "x".repeat(5000) })).rejects.toThrow(
      /maxArtifactBytes/,
    );

    expect((await store.list()).length).toBe(3);
    expect(await store.delete(diffRec.id)).toBe(true);
    expect(await store.getRecord(diffRec.id)).toBeNull();
  });

  it("prunes expired and over-budget artifacts, preserves logo_thumbnail, and auto-evicts on put", async () => {
    const baseDir = await makeTempDir("botvis-art-prune-");
    const store = new ArtifactStore({ baseDir, maxArtifactBytes: 500, maxTotalBytes: 400 });

    const logo = await store.put({
      id: "logo_keep",
      kind: "logo_thumbnail",
      content: Buffer.alloc(100, 1),
    });
    const oldLog = await store.put({
      id: "log_1_old",
      kind: "log",
      content: Buffer.alloc(150, 2),
    });
    const newerLog = await store.put({
      id: "log_2_new",
      kind: "log",
      content: Buffer.alloc(120, 3),
    });

    // Adding 150 bytes pushes total from 370 -> 520 (> 400), auto-evicting oldest non-logo artifact(s).
    const incoming = await store.put({
      id: "log_3_incoming",
      kind: "log",
      content: Buffer.alloc(150, 4),
    });
    expect(await store.getRecord(logo.id)).not.toBeNull();
    expect(await store.getRecord(oldLog.id)).toBeNull();
    expect(await store.getRecord(newerLog.id)).not.toBeNull();
    expect(await store.getRecord(incoming.id)).not.toBeNull();

    // Advance nowMs by 40 days to verify age-based pruning still preserves logo_thumbnail.
    const pruneRes = await store.prune({
      maxAgeDays: 30,
      maxTotalBytes: 1000,
      nowMs: Date.parse(incoming.createdAt) + 40 * 86_400_000,
    });
    expect(pruneRes.deletedCount).toBe(2);
    expect(await store.getRecord(logo.id)).not.toBeNull();
    expect(await store.getRecord(newerLog.id)).toBeNull();
    expect(await store.getRecord(incoming.id)).toBeNull();
  });
});

describe("GitHealthAdapter & ProjectHealthMonitor", () => {
  it("observes clean, dirty, detached HEAD, non-git, and missing project states and persists summaries", async () => {
    const dir = await makeTempDir("botvis-health-");
    const repoDir = join(dir, "repo");
    const nonGitDir = join(dir, "plain-proj");
    await mkdir(repoDir, { recursive: true });
    await mkdir(nonGitDir, { recursive: true });
    await writeFile(join(repoDir, "README.md"), "# Repo\n");
    initGitRepo(repoDir, "https://github.com/botvis/repo.git");

    const registry = new InMemoryRegistryHarness();
    const repoProj: ProjectInstance = {
      id: "proj_repo",
      rootGroupId: "root_1",
      hostId: "local-macos",
      name: "repo",
      realPath: repoDir,
      workspaceRoot: repoDir,
      gitCommonDir: join(repoDir, ".git"),
      remoteUrl: "https://github.com/botvis/repo.git",
      defaultBranch: "main",
      scanFingerprint: "fp1",
      kind: "web",
      derivedTags: ["git"],
      userTags: [],
      aliases: [],
      logoRef: null,
      userLogoRef: null,
      status: "active",
      lastSeenAt: FIXED_EPOCH,
    };
    const nonGitProj: ProjectInstance = {
      ...repoProj,
      id: "proj_nongit",
      name: "plain-proj",
      realPath: nonGitDir,
      workspaceRoot: nonGitDir,
      gitCommonDir: null,
      remoteUrl: null,
    };
    const missingProj: ProjectInstance = {
      ...repoProj,
      id: "proj_missing",
      name: "gone",
      realPath: join(dir, "does-not-exist"),
      workspaceRoot: join(dir, "does-not-exist"),
    };

    registry.projects.set(repoProj.id, repoProj);
    registry.projects.set(nonGitProj.id, nonGitProj);
    registry.projects.set(missingProj.id, missingProj);

    const monitor = new ProjectHealthMonitor([new GitHealthAdapter()]);

    // Clean git repo -> healthy
    const cleanRes = await monitor.observeAndStore(repoProj, registry);
    expect(cleanRes.summary.healthStatus).toBe("healthy");
    expect(registry.projects.get(repoProj.id)?.healthStatus).toBe("healthy");

    // Dirty working tree -> warning
    await writeFile(join(repoDir, "untracked.txt"), "dirty\n");
    const dirtyRes = await monitor.observeAndStore(repoProj, registry);
    expect(dirtyRes.summary.healthStatus).toBe("warning");
    expect(dirtyRes.observations[0]?.metadata?.untrackedCount).toBe(1);

    // Detached HEAD -> warning with lastError
    const headSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoDir }).toString().trim();
    await rm(join(repoDir, "untracked.txt"));
    execFileSync("git", ["checkout", "-q", "--detach", headSha], { cwd: repoDir });
    const detachedRes = await monitor.observeAndStore(repoProj, registry);
    expect(detachedRes.summary.healthStatus).toBe("warning");
    expect(detachedRes.observations[0]?.metadata?.detachedHead).toBe(true);

    // Non-git accessible dir -> healthy
    const nonGitRes = await monitor.observeAndStore(nonGitProj, registry);
    expect(nonGitRes.summary.healthStatus).toBe("healthy");
    expect(nonGitRes.observations[0]?.metadata?.isGitRepo).toBe(false);

    // Missing path -> failing
    const missingRes = await monitor.observeAndStore(missingProj, registry);
    expect(missingRes.summary.healthStatus).toBe("failing");
    expect(missingRes.observations[0]?.lastError).toContain("not found");

    // Worst-status summarization across multiple observations
    const combined = summarizeHealthObservations([
      cleanRes.observations[0]!,
      dirtyRes.observations[0]!,
      missingRes.observations[0]!,
    ]);
    expect(combined.healthStatus).toBe("failing");
  });
});
