// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { ProjectInstance, ProjectRootGroup } from "@botvis/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { discoverProjectOntology } from "./ontology-discovery.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "botvis-ontology-"): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = NodePath.join(root, relativePath);
    NodeFS.mkdirSync(NodePath.dirname(fullPath), { recursive: true });
    NodeFS.writeFileSync(fullPath, content, "utf8");
  }
}

function makeProject(
  overrides: Partial<ProjectInstance> & { id: string; name: string },
): ProjectInstance {
  const realPath = overrides.realPath ?? `/nonexistent/${overrides.id}`;
  return {
    rootGroupId: "rg_default",
    hostId: "local-test",
    realPath,
    workspaceRoot: overrides.workspaceRoot ?? realPath,
    gitCommonDir: null,
    remoteUrl: null,
    defaultBranch: "main",
    scanFingerprint: `fp_${overrides.id}`,
    kind: "unknown",
    derivedTags: [],
    userTags: [],
    aliases: [],
    logoRef: null,
    userLogoRef: null,
    status: "active",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeRootGroup(
  overrides: Partial<ProjectRootGroup> & { id: string; name: string },
): ProjectRootGroup {
  return {
    hostId: "local-test",
    path: `/workspace/${overrides.id}`,
    maxDepth: 4,
    includePatterns: [],
    excludePatterns: [],
    scanMode: "manual_review_then_incremental",
    status: "idle",
    lastScanAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("discoverProjectOntology", () => {
  it("discovers package.json dependencies across dependencies, devDependencies, peerDependencies, and project name matches", () => {
    const root = makeTempDir();
    const sharedDir = NodePath.join(root, "shared-kit");
    const uiDir = NodePath.join(root, "ui-lib");
    const webDir = NodePath.join(root, "web-app");

    writeFiles(sharedDir, {
      "package.json": JSON.stringify({
        name: "@acme/shared-kit",
        version: "1.0.0",
      }),
    });
    writeFiles(uiDir, {
      "package.json": JSON.stringify({
        name: "@acme/ui",
        peerDependencies: { "@acme/shared-kit": "^1.0.0" },
      }),
    });
    writeFiles(webDir, {
      "package.json": JSON.stringify({
        name: "acme-web",
        dependencies: { "@acme/ui": "workspace:*" },
        devDependencies: { "@acme/shared-kit": "workspace:*", "acme-web": "*" },
      }),
    });

    const projects = [
      makeProject({ id: "p_shared", name: "shared-kit", kind: "library", realPath: sharedDir }),
      makeProject({ id: "p_ui", name: "ui-lib", kind: "library", realPath: uiDir }),
      makeProject({ id: "p_web", name: "web-app", kind: "web", realPath: webDir }),
    ];

    const result = discoverProjectOntology(projects);

    expect(result.entities.filter((e) => e.kind === "project").map((e) => e.key)).toEqual([
      "project:p_shared",
      "project:p_ui",
      "project:p_web",
    ]);

    const deps = result.relations.filter((r) => r.relationType === "depends_on");
    expect(deps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceKey: "project:p_ui",
          targetKey: "project:p_shared",
          relationType: "depends_on",
          sourceRef: "package.json",
        }),
        expect.objectContaining({
          sourceKey: "project:p_web",
          targetKey: "project:p_ui",
          relationType: "depends_on",
          sourceRef: "package.json",
        }),
        expect.objectContaining({
          sourceKey: "project:p_web",
          targetKey: "project:p_shared",
          relationType: "depends_on",
          sourceRef: "package.json",
        }),
      ]),
    );
    // Must never emit self-dependency edges
    expect(deps.some((r) => r.sourceKey === r.targetKey)).toBe(false);
    expect(deps).toHaveLength(3);
  });

  it("discovers go.mod, Cargo.toml, and pyproject.toml cross-project dependencies", () => {
    const root = makeTempDir();
    const goCoreDir = NodePath.join(root, "go-core");
    const goSvcDir = NodePath.join(root, "go-svc");
    const rustCoreDir = NodePath.join(root, "rust-core");
    const rustCliDir = NodePath.join(root, "rust-cli");
    const pyLibDir = NodePath.join(root, "py-lib");
    const pyAppDir = NodePath.join(root, "py-app");

    writeFiles(goCoreDir, {
      "go.mod": "module github.com/acme/go-core\n\ngo 1.22\n",
    });
    writeFiles(goSvcDir, {
      "go.mod": [
        "module github.com/acme/go-svc",
        "",
        "go 1.22",
        "",
        "require (",
        "  github.com/acme/go-core v0.4.0 // internal",
        "  github.com/stretchr/testify v1.9.0",
        ")",
      ].join("\n"),
    });
    writeFiles(rustCoreDir, {
      "Cargo.toml": '[package]\nname = "acme-core"\nversion = "0.1.0"\n',
    });
    writeFiles(rustCliDir, {
      "Cargo.toml": [
        "[package]",
        'name = "acme-cli"',
        'version = "0.1.0"',
        "",
        "[dependencies]",
        'acme_core = { path = "../rust-core" }',
      ].join("\n"),
    });
    writeFiles(pyLibDir, {
      "pyproject.toml": '[project]\nname = "acme_sdk"\nversion = "0.2.0"\n',
    });
    writeFiles(pyAppDir, {
      "pyproject.toml": [
        "[project]",
        'name = "acme-worker"',
        "dependencies = [",
        '  "acme-sdk[async]>=0.2.0",',
        '  "pydantic>=2.0"',
        "]",
      ].join("\n"),
    });

    const projects = [
      makeProject({ id: "p_go_core", name: "go-core", kind: "library", realPath: goCoreDir }),
      makeProject({ id: "p_go_svc", name: "go-svc", kind: "backend", realPath: goSvcDir }),
      makeProject({ id: "p_rs_core", name: "rust-core", kind: "library", realPath: rustCoreDir }),
      makeProject({ id: "p_rs_cli", name: "rust-cli", kind: "backend", realPath: rustCliDir }),
      makeProject({ id: "p_py_lib", name: "py-lib", kind: "library", realPath: pyLibDir }),
      makeProject({ id: "p_py_app", name: "py-app", kind: "backend", realPath: pyAppDir }),
    ];

    const result = discoverProjectOntology(projects);
    const deps = result.relations.filter((r) => r.relationType === "depends_on");

    expect(deps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceKey: "project:p_go_svc",
          targetKey: "project:p_go_core",
          sourceRef: "go.mod",
        }),
        expect.objectContaining({
          sourceKey: "project:p_rs_cli",
          targetKey: "project:p_rs_core",
          sourceRef: "Cargo.toml",
        }),
        expect.objectContaining({
          sourceKey: "project:p_py_app",
          targetKey: "project:p_py_lib",
          sourceRef: "pyproject.toml",
        }),
      ]),
    );
    expect(deps).toHaveLength(3);
  });

  it("groups projects into product lines by explicit tags, shared Git orgs, and shared rootGroups", () => {
    const projects = [
      makeProject({
        id: "p1",
        name: "checkout-web",
        rootGroupId: "rg_commerce",
        userTags: ["product:Payments"],
        remoteUrl: "https://github.com/acme-corp/checkout-web.git",
      }),
      makeProject({
        id: "p2",
        name: "billing-api",
        rootGroupId: "rg_commerce",
        derivedTags: ["domain:payments"],
        remoteUrl: "git@github.com:acme-corp/billing-api.git",
      }),
      makeProject({
        id: "p3",
        name: "solo-tool",
        rootGroupId: "rg_solo",
        remoteUrl: "https://github.com/lonely-org/solo-tool.git",
      }),
    ];

    const rootGroups = [
      makeRootGroup({ id: "rg_commerce", name: "Commerce Workspace" }),
      makeRootGroup({ id: "rg_solo", name: "Solo Workspace" }),
    ];

    const result = discoverProjectOntology(projects, { rootGroups });
    const productLines = result.entities.filter((e) => e.kind === "product_line");
    const productLineKeys = productLines.map((e) => e.key);

    expect(productLineKeys).toEqual(
      expect.arrayContaining([
        "product_line:payments",
        "product_line:acme-corp",
        "product_line:commerce-workspace",
      ]),
    );
    // Single-project Git org and single-project rootGroup must NOT create product lines
    expect(productLineKeys).not.toContain("product_line:lonely-org");
    expect(productLineKeys).not.toContain("product_line:solo-workspace");

    const belongsTo = result.relations.filter((r) => r.relationType === "belongs_to");
    expect(belongsTo).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceKey: "project:p1", targetKey: "product_line:payments" }),
        expect.objectContaining({ sourceKey: "project:p2", targetKey: "product_line:payments" }),
        expect.objectContaining({ sourceKey: "project:p1", targetKey: "product_line:acme-corp" }),
        expect.objectContaining({ sourceKey: "project:p2", targetKey: "product_line:acme-corp" }),
        expect.objectContaining({
          sourceKey: "project:p1",
          targetKey: "product_line:commerce-workspace",
        }),
        expect.objectContaining({
          sourceKey: "project:p2",
          targetKey: "product_line:commerce-workspace",
        }),
      ]),
    );
  });

  it("detects and deduplicates deployment and runtime environments across projects", () => {
    const root = makeTempDir();
    const apiDir = NodePath.join(root, "api");
    const webDir = NodePath.join(root, "web");
    const edgeDir = NodePath.join(root, "edge");

    writeFiles(apiDir, {
      ".cnb.yml": "main:\n  push:\n    - stages: []\n",
      Dockerfile: "FROM node:22-alpine\nEXPOSE 8080\n",
      "k8s/deployment.yaml": "apiVersion: apps/v1\n",
      ".github/workflows/ci.yml": "name: CI\n",
    });
    writeFiles(webDir, {
      "vercel.json": '{"framework": "nextjs"}',
      "docker-compose.yml": "services:\n  web:\n    build: .\n",
    });
    writeFiles(edgeDir, {
      "wrangler.toml": 'name = "edge-worker"\n',
      "fly.toml": 'app = "edge-fly"\n',
    });

    const projects = [
      makeProject({ id: "p_api", name: "api", kind: "backend", realPath: apiDir }),
      makeProject({ id: "p_web", name: "web", kind: "web", realPath: webDir }),
      makeProject({ id: "p_edge", name: "edge", kind: "backend", realPath: edgeDir }),
    ];

    const result = discoverProjectOntology(projects);
    const envs = result.entities.filter((e) => e.kind === "environment");
    const envByKey = new Map(envs.map((e) => [e.key, e]));

    expect(envByKey.get("environment:cnb-ci")?.name).toBe("CNB CI/Registry");
    expect(envByKey.get("environment:docker")?.name).toBe("Docker Runtime");
    expect(envByKey.get("environment:vercel")?.name).toBe("Vercel");
    expect(envByKey.get("environment:cloudflare-workers")?.name).toBe("Cloudflare Workers");
    expect(envByKey.get("environment:fly-io")?.name).toBe("Fly.io");
    expect(envByKey.get("environment:kubernetes")?.name).toBe("Kubernetes");
    expect(envByKey.get("environment:github-actions")?.name).toBe("GitHub Actions");

    // Docker entity must be deduplicated even though both p_api and p_web deploy to Docker
    expect(envs.filter((e) => e.key === "environment:docker")).toHaveLength(1);

    const deploys = result.relations.filter((r) => r.relationType === "deploys_to");
    expect(deploys).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceKey: "project:p_api",
          targetKey: "environment:cnb-ci",
          sourceRef: ".cnb.yml",
        }),
        expect.objectContaining({
          sourceKey: "project:p_api",
          targetKey: "environment:docker",
          sourceRef: "Dockerfile",
        }),
        expect.objectContaining({
          sourceKey: "project:p_web",
          targetKey: "environment:docker",
          sourceRef: "docker-compose.yml",
        }),
        expect.objectContaining({
          sourceKey: "project:p_web",
          targetKey: "environment:vercel",
          sourceRef: "vercel.json",
        }),
        expect.objectContaining({
          sourceKey: "project:p_edge",
          targetKey: "environment:cloudflare-workers",
          sourceRef: "wrangler.toml",
        }),
        expect.objectContaining({
          sourceKey: "project:p_edge",
          targetKey: "environment:fly-io",
          sourceRef: "fly.toml",
        }),
        expect.objectContaining({
          sourceKey: "project:p_api",
          targetKey: "environment:kubernetes",
          sourceRef: "k8s/",
        }),
        expect.objectContaining({
          sourceKey: "project:p_api",
          targetKey: "environment:github-actions",
          sourceRef: ".github/workflows/",
        }),
      ]),
    );
  });

  it("detects consumes_api between web/app/desktop and backend within the same product line or workspace", () => {
    const root = makeTempDir();
    const webDir = NodePath.join(root, "shop-web");
    const desktopDir = NodePath.join(root, "shop-desktop");
    const backendDir = NodePath.join(root, "orders-api");
    const externalBackendDir = NodePath.join(root, "unrelated-api");

    writeFiles(backendDir, {
      ".env.example": "PORT=4100\n",
    });
    writeFiles(webDir, {
      "vite.config.ts": [
        "export default {",
        "  server: {",
        '    proxy: { "/api": "http://localhost:4100" }',
        "  }",
        "};",
      ].join("\n"),
    });
    writeFiles(desktopDir, {
      ".env.example": "API_BASE_URL=https://orders-api.internal/v1\n",
    });
    writeFiles(externalBackendDir, {
      ".env.example": "PORT=4100\n",
    });

    const projects = [
      makeProject({
        id: "p_web",
        name: "shop-web",
        kind: "web",
        rootGroupId: "rg_shop",
        workspaceRoot: root,
        realPath: webDir,
      }),
      makeProject({
        id: "p_desktop",
        name: "shop-desktop",
        kind: "desktop",
        rootGroupId: "rg_other",
        workspaceRoot: desktopDir,
        userTags: ["product:shop"],
        realPath: desktopDir,
      }),
      makeProject({
        id: "p_backend",
        name: "orders-api",
        kind: "backend",
        rootGroupId: "rg_shop",
        workspaceRoot: root,
        userTags: ["product:shop"],
        realPath: backendDir,
      }),
      makeProject({
        id: "p_unrelated",
        name: "unrelated-api",
        kind: "backend",
        rootGroupId: "rg_isolated",
        workspaceRoot: externalBackendDir,
        realPath: externalBackendDir,
      }),
    ];

    const result = discoverProjectOntology(projects);
    const apiEdges = result.relations.filter((r) => r.relationType === "consumes_api");

    expect(apiEdges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceKey: "project:p_web",
          targetKey: "project:p_backend",
          relationType: "consumes_api",
          confidence: 0.8,
          sourceRef: "vite.config.ts",
        }),
        expect.objectContaining({
          sourceKey: "project:p_desktop",
          targetKey: "project:p_backend",
          relationType: "consumes_api",
          confidence: 0.8,
          sourceRef: ".env.example",
        }),
      ]),
    );
    // Must not link to unrelated backend outside same workspace and product line
    expect(apiEdges.some((r) => r.targetKey === "project:p_unrelated")).toBe(false);
    expect(apiEdges).toHaveLength(2);
  });

  it("handles missing paths, corrupt manifests, duplicate projects, and produces deterministic output", () => {
    const root = makeTempDir();
    const brokenDir = NodePath.join(root, "broken");
    writeFiles(brokenDir, {
      "package.json": "{not valid json",
    });

    const missingProject = makeProject({
      id: "p_missing",
      name: "ghost-service",
      kind: "backend",
      status: "missing",
      realPath: NodePath.join(root, "does-not-exist", "nested"),
      userTags: ["docker", "product:ghost"],
    });
    const brokenProject = makeProject({
      id: "p_broken",
      name: "broken-pkg",
      kind: "web",
      realPath: brokenDir,
    });

    const first = discoverProjectOntology([missingProject, brokenProject, missingProject]);
    const second = discoverProjectOntology([missingProject, brokenProject, missingProject]);

    expect(first).toEqual(second);
    expect(first.entities.filter((e) => e.key === "project:p_missing")).toHaveLength(1);
    expect(first.entities.some((e) => e.key === "environment:docker")).toBe(true);
    expect(first.entities.some((e) => e.key === "product_line:ghost")).toBe(true);
    expect(first.relations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceKey: "project:p_missing",
          targetKey: "environment:docker",
          relationType: "deploys_to",
          sourceRef: "tag:docker",
        }),
        expect.objectContaining({
          sourceKey: "project:p_missing",
          targetKey: "product_line:ghost",
          relationType: "belongs_to",
        }),
      ]),
    );
  });
});
