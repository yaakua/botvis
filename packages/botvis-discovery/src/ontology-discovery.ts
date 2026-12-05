// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type {
  OntologyEntityKind,
  OntologyEntityRefType,
  OntologyRelationType,
  ProjectInstance,
  ProjectRootGroup,
} from "@botvis/contracts";

export interface DiscoveredOntologyEntityDraft {
  readonly key: string;
  readonly kind: OntologyEntityKind;
  readonly refType: OntologyEntityRefType | null;
  readonly refId: string | null;
  readonly name: string;
  readonly summary: string;
  readonly tags: string[];
  readonly metadata: Record<string, unknown>;
}

export interface DiscoveredOntologyRelationDraft {
  readonly sourceKey: string;
  readonly targetKey: string;
  readonly relationType: OntologyRelationType;
  readonly label: string;
  readonly confidence: number;
  readonly sourceRef: string | null;
  readonly metadata?: Record<string, unknown> | undefined;
}

export interface DiscoveredProjectOntology {
  readonly entities: DiscoveredOntologyEntityDraft[];
  readonly relations: DiscoveredOntologyRelationDraft[];
}

const MAX_CONFIG_BYTES = 64 * 1024;

interface EnvironmentDetectorSpec {
  readonly slug: string;
  readonly name: string;
  readonly summary: string;
  readonly files: ReadonlyArray<string>;
  readonly directories: ReadonlyArray<string>;
  readonly tags: ReadonlyArray<string>;
}

const ENVIRONMENT_SPECS: ReadonlyArray<EnvironmentDetectorSpec> = [
  {
    slug: "cnb-ci",
    name: "CNB CI/Registry",
    summary: "CNB CI pipelines and container registry environment",
    files: [".cnb.yml", ".cnb.yaml"],
    directories: [],
    tags: ["cnb", "cnb-ci", "env:cnb", "deploy:cnb"],
  },
  {
    slug: "docker",
    name: "Docker Runtime",
    summary: "Docker container build and runtime environment",
    files: [
      "Dockerfile",
      "docker-compose.yml",
      "docker-compose.yaml",
      "compose.yml",
      "compose.yaml",
    ],
    directories: [],
    tags: ["docker", "env:docker", "deploy:docker"],
  },
  {
    slug: "vercel",
    name: "Vercel",
    summary: "Vercel frontend and serverless deployment platform",
    files: ["vercel.json"],
    directories: [],
    tags: ["vercel", "env:vercel", "deploy:vercel"],
  },
  {
    slug: "cloudflare-workers",
    name: "Cloudflare Workers",
    summary: "Cloudflare Workers edge runtime environment",
    files: ["wrangler.toml", "wrangler.jsonc", "wrangler.json"],
    directories: [],
    tags: ["cloudflare", "cloudflare-workers", "wrangler", "env:cloudflare", "deploy:cloudflare"],
  },
  {
    slug: "fly-io",
    name: "Fly.io",
    summary: "Fly.io distributed application runtime",
    files: ["fly.toml"],
    directories: [],
    tags: ["fly", "fly-io", "fly.io", "env:fly-io", "deploy:fly-io"],
  },
  {
    slug: "kubernetes",
    name: "Kubernetes",
    summary: "Kubernetes and Helm cluster orchestration environment",
    files: ["Chart.yaml"],
    directories: ["k8s", "helm"],
    tags: ["k8s", "kubernetes", "helm", "env:kubernetes", "deploy:kubernetes"],
  },
  {
    slug: "github-actions",
    name: "GitHub Actions",
    summary: "GitHub Actions CI/CD workflow environment",
    files: [],
    directories: [".github/workflows"],
    tags: ["github-actions", "gh-actions", "env:github-actions"],
  },
];

const CONSUMER_PROJECT_KINDS = new Set<ProjectInstance["kind"]>(["web", "app", "desktop"]);

const CONSUMER_CONFIG_FILES: ReadonlyArray<string> = [
  ".env.example",
  ".env.sample",
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cjs",
  "next.config.ts",
  "next.config.mts",
  "next.config.js",
  "next.config.mjs",
  "next.config.cjs",
];

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function dedupeStrings(values: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function safeIsFile(filePath: string): boolean {
  try {
    return NodeFS.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function safeIsDirectory(dirPath: string): boolean {
  try {
    return NodeFS.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function safeReadSmallFile(filePath: string, maxBytes = MAX_CONFIG_BYTES): string | null {
  try {
    const stat = NodeFS.statSync(filePath);
    if (!stat.isFile()) return null;
    if (stat.size <= maxBytes) {
      return NodeFS.readFileSync(filePath, "utf8");
    }
    const fd = NodeFS.openSync(filePath, "r");
    try {
      const buffer = Buffer.alloc(maxBytes);
      const bytesRead = NodeFS.readSync(fd, buffer, 0, maxBytes, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      NodeFS.closeSync(fd);
    }
  } catch {
    return null;
  }
}

function parseGitOrgFromRemoteUrl(remoteUrl: string | null | undefined): string | null {
  if (!remoteUrl) return null;
  const trimmed = remoteUrl.trim();
  if (!trimmed) return null;

  let repoPath: string | null = null;
  const protocolMatch = /^[a-z][a-z0-9+.-]*:\/\/[^/]+\/(.+)$/i.exec(trimmed);
  if (protocolMatch?.[1]) {
    repoPath = protocolMatch[1];
  } else {
    const scpMatch = /^[^@/\s]+@[^:/\s]+:(.+)$/.exec(trimmed);
    if (scpMatch?.[1]) {
      repoPath = scpMatch[1];
    }
  }

  if (!repoPath) return null;
  const cleaned = repoPath.replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
  const segments = cleaned.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  return segments.slice(0, -1).join("/");
}

function normalizeCargoName(name: string): string {
  return name.trim().toLowerCase().replace(/_/g, "-");
}

function normalizePythonName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[-_.]+/g, "-");
}

function stripTomlInlineComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"' && !inSingle && line[i - 1] !== "\\") {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === "#" && !inDouble && !inSingle) {
      return line.slice(0, i);
    }
  }
  return line;
}

interface ParsedPackageJson {
  readonly name: string | null;
  readonly dependencies: string[];
  readonly scripts: Record<string, string>;
}

function parsePackageJson(content: string): ParsedPackageJson | null {
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : null;
    const deps = new Set<string>();
    for (const field of [
      "dependencies",
      "devDependencies",
      "peerDependencies",
      "optionalDependencies",
    ]) {
      const value = parsed[field];
      if (value && typeof value === "object" && !Array.isArray(value)) {
        for (const depName of Object.keys(value as Record<string, unknown>)) {
          if (depName.trim()) deps.add(depName.trim());
        }
      }
    }
    const scripts: Record<string, string> = {};
    if (parsed.scripts && typeof parsed.scripts === "object" && !Array.isArray(parsed.scripts)) {
      for (const [k, v] of Object.entries(parsed.scripts as Record<string, unknown>)) {
        if (typeof v === "string") scripts[k] = v;
      }
    }
    return { name, dependencies: [...deps], scripts };
  } catch {
    return null;
  }
}

interface ParsedGoMod {
  readonly modulePath: string | null;
  readonly requires: string[];
}

function parseGoMod(content: string): ParsedGoMod {
  let modulePath: string | null = null;
  const requires = new Set<string>();
  let inRequireBlock = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, "").trim();
    if (!line) continue;

    if (!modulePath) {
      const modMatch = /^module\s+"?([^\s"]+)"?$/.exec(line);
      if (modMatch?.[1]) {
        modulePath = modMatch[1];
        continue;
      }
    }

    if (inRequireBlock) {
      if (line.startsWith(")")) {
        inRequireBlock = false;
        continue;
      }
      const entryMatch = /^"?([^\s"]+)"?\s+\S+/.exec(line);
      if (entryMatch?.[1]) {
        requires.add(entryMatch[1]);
      }
      continue;
    }

    if (/^require\s*\($/.test(line)) {
      inRequireBlock = true;
      continue;
    }

    const singleRequire = /^require\s+"?([^\s"]+)"?\s+\S+/.exec(line);
    if (singleRequire?.[1]) {
      requires.add(singleRequire[1]);
    }
  }

  return { modulePath, requires: [...requires] };
}

interface ParsedCargoToml {
  readonly packageName: string | null;
  readonly dependencies: string[];
}

function parseCargoToml(content: string): ParsedCargoToml {
  let packageName: string | null = null;
  const dependencies = new Set<string>();
  let currentSection = "";

  for (const rawLine of content.split(/\r?\n/)) {
    const line = stripTomlInlineComment(rawLine).trim();
    if (!line) continue;

    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch?.[1]) {
      currentSection = sectionMatch[1].trim();
      const dottedDepMatch =
        /^(?:(?:dev-|build-)?dependencies|workspace\.dependencies)\.([A-Za-z0-9_-]+)$/.exec(
          currentSection,
        );
      if (dottedDepMatch?.[1]) {
        dependencies.add(dottedDepMatch[1]);
      }
      continue;
    }

    if (currentSection === "package") {
      const nameMatch = /^name\s*=\s*["']([^"']+)["']/.exec(line);
      if (nameMatch?.[1]) {
        packageName = nameMatch[1].trim();
      }
      continue;
    }

    if (
      currentSection === "dependencies" ||
      currentSection === "dev-dependencies" ||
      currentSection === "build-dependencies" ||
      currentSection === "workspace.dependencies"
    ) {
      const kvMatch = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
      if (kvMatch?.[1] && kvMatch[2]) {
        const keyName = kvMatch[1];
        const valuePart = kvMatch[2];
        const renamedPkg = /package\s*=\s*["']([^"']+)["']/.exec(valuePart);
        dependencies.add(renamedPkg?.[1]?.trim() || keyName);
      }
    }
  }

  return { packageName, dependencies: [...dependencies] };
}

interface ParsedPyprojectToml {
  readonly packageName: string | null;
  readonly dependencies: string[];
}

function extractPep508Name(spec: string): string | null {
  const match = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(spec);
  return match?.[1] ?? null;
}

function parsePyprojectToml(content: string): ParsedPyprojectToml {
  let packageName: string | null = null;
  const dependencies = new Set<string>();
  let currentSection = "";
  let collectingArray = false;

  const collectQuotedDeps = (fragment: string): void => {
    const stringRegex = /["']([^"']+)["']/g;
    let match: RegExpExecArray | null;
    while ((match = stringRegex.exec(fragment)) !== null) {
      if (match[1]) {
        const depName = extractPep508Name(match[1]);
        if (depName) dependencies.add(depName);
      }
    }
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = stripTomlInlineComment(rawLine).trim();
    if (!line) continue;

    if (collectingArray) {
      collectQuotedDeps(line);
      if (line.includes("]")) {
        collectingArray = false;
      }
      continue;
    }

    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch?.[1]) {
      currentSection = sectionMatch[1].trim();
      continue;
    }

    if (currentSection === "project" || currentSection === "tool.poetry") {
      if (!packageName) {
        const nameMatch = /^name\s*=\s*["']([^"']+)["']/.exec(line);
        if (nameMatch?.[1]) {
          packageName = nameMatch[1].trim();
          continue;
        }
      }
      if (currentSection === "project") {
        const depsMatch = /^dependencies\s*=\s*\[(.*)$/.exec(line);
        if (depsMatch && depsMatch[1] !== undefined) {
          collectQuotedDeps(depsMatch[1]);
          if (!depsMatch[1].includes("]")) {
            collectingArray = true;
          }
          continue;
        }
      }
    }

    if (currentSection === "project.optional-dependencies") {
      const optMatch = /^[A-Za-z0-9_-]+\s*=\s*\[(.*)$/.exec(line);
      if (optMatch && optMatch[1] !== undefined) {
        collectQuotedDeps(optMatch[1]);
        if (!optMatch[1].includes("]")) {
          collectingArray = true;
        }
        continue;
      }
    }

    if (
      currentSection === "tool.poetry.dependencies" ||
      /^tool\.poetry\.group\.[^.]+\.dependencies$/.test(currentSection)
    ) {
      const kvMatch = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/.exec(line);
      if (kvMatch?.[1] && kvMatch[1].toLowerCase() !== "python") {
        dependencies.add(kvMatch[1]);
      }
    }
  }

  return { packageName, dependencies: [...dependencies] };
}

interface BackendSignals {
  readonly identifiers: string[];
  readonly ports: Set<number>;
  readonly hosts: Set<string>;
}

function addPortIfValid(ports: Set<number>, raw: string | undefined): void {
  if (!raw) return;
  const num = Number.parseInt(raw, 10);
  if (Number.isInteger(num) && num >= 1000 && num <= 65535) {
    ports.add(num);
  }
}

function collectBackendSignals(
  project: ProjectInstance,
  parsedPkg: ParsedPackageJson | null,
): BackendSignals {
  const identifiers = new Set<string>();
  const addIdent = (value: string | null | undefined): void => {
    if (!value) return;
    const trimmed = value.trim().toLowerCase();
    if (trimmed.length >= 3) {
      identifiers.add(trimmed);
    }
    if (trimmed.startsWith("@") && trimmed.includes("/")) {
      const unscoped = trimmed.slice(trimmed.indexOf("/") + 1);
      if (unscoped.length >= 3) {
        identifiers.add(unscoped);
      }
    }
  };

  addIdent(project.name);
  for (const alias of project.aliases) addIdent(alias);
  addIdent(parsedPkg?.name);

  const ports = new Set<number>();
  const hosts = new Set<string>();

  if (parsedPkg) {
    for (const script of Object.values(parsedPkg.scripts)) {
      const portMatches = script.matchAll(/(?:--port|-p|PORT=)\s*(\d{4,5})/gi);
      for (const m of portMatches) addPortIfValid(ports, m[1]);
    }
  }

  if (project.realPath && safeIsDirectory(project.realPath)) {
    const envExample = safeReadSmallFile(NodePath.join(project.realPath, ".env.example"));
    if (envExample) {
      for (const m of envExample.matchAll(/^[A-Z0-9_]*PORT\s*=\s*["']?(\d{4,5})["']?/gim)) {
        addPortIfValid(ports, m[1]);
      }
      for (const m of envExample.matchAll(/https?:\/\/([a-z0-9.-]+)(?::(\d{4,5}))?/gi)) {
        if (m[2]) addPortIfValid(ports, m[2]);
        const host = m[1]?.toLowerCase();
        if (host && host !== "localhost" && host !== "127.0.0.1" && host !== "0.0.0.0") {
          hosts.add(host);
        }
      }
    }

    const dockerfile = safeReadSmallFile(NodePath.join(project.realPath, "Dockerfile"));
    if (dockerfile) {
      for (const m of dockerfile.matchAll(/^\s*EXPOSE\s+(\d{4,5})/gim)) {
        addPortIfValid(ports, m[1]);
      }
    }

    const flyToml = safeReadSmallFile(NodePath.join(project.realPath, "fly.toml"));
    if (flyToml) {
      for (const m of flyToml.matchAll(/internal_port\s*=\s*(\d{4,5})/gi)) {
        addPortIfValid(ports, m[1]);
      }
      const appMatch = /^\s*app\s*=\s*["']([^"']+)["']/m.exec(flyToml);
      if (appMatch?.[1]) {
        hosts.add(`${appMatch[1].toLowerCase()}.fly.dev`);
      }
    }
  }

  return { identifiers: [...identifiers], ports, hosts };
}

function findBackendReferenceInConfig(
  configContent: string,
  signals: BackendSignals,
): { matchedBy: "url" | "port" | "name"; signal: string } | null {
  const lowerContent = configContent.toLowerCase();

  for (const host of signals.hosts) {
    if (lowerContent.includes(host)) {
      return { matchedBy: "url", signal: host };
    }
  }

  if (signals.ports.size > 0) {
    const urlPortMatches = configContent.matchAll(
      /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|[a-z0-9.-]+):(\d{4,5})/gi,
    );
    for (const m of urlPortMatches) {
      if (!m[1]) continue;
      const port = Number.parseInt(m[1], 10);
      if (signals.ports.has(port)) {
        return { matchedBy: "port", signal: `:${port}` };
      }
    }
  }

  for (const ident of signals.identifiers) {
    const pattern = new RegExp(`(?<![a-z0-9_-])${escapeRegExp(ident)}(?![a-z0-9_-])`, "i");
    if (pattern.test(configContent)) {
      return { matchedBy: "name", signal: ident };
    }
  }

  return null;
}

export function discoverProjectOntology(
  projects: ReadonlyArray<ProjectInstance>,
  options?: { readonly rootGroups?: ReadonlyArray<ProjectRootGroup> | undefined },
): DiscoveredProjectOntology {
  const entityMap = new Map<string, DiscoveredOntologyEntityDraft>();
  const relationMap = new Map<string, DiscoveredOntologyRelationDraft>();

  const upsertEntity = (draft: DiscoveredOntologyEntityDraft): void => {
    const existing = entityMap.get(draft.key);
    if (!existing) {
      entityMap.set(draft.key, {
        ...draft,
        tags: dedupeStrings(draft.tags),
        metadata: { ...draft.metadata },
      });
      return;
    }
    entityMap.set(draft.key, {
      ...existing,
      name: existing.name || draft.name,
      summary: existing.summary || draft.summary,
      tags: dedupeStrings([...existing.tags, ...draft.tags]),
      metadata: { ...existing.metadata, ...draft.metadata },
    });
  };

  const upsertRelation = (draft: DiscoveredOntologyRelationDraft): void => {
    if (draft.sourceKey === draft.targetKey) return;
    const dedupeKey = `${draft.sourceKey}\0${draft.targetKey}\0${draft.relationType}`;
    const existing = relationMap.get(dedupeKey);
    if (!existing || draft.confidence > existing.confidence) {
      relationMap.set(dedupeKey, draft);
    }
  };

  // Deduplicate input projects by id while preserving order.
  const uniqueProjects: ProjectInstance[] = [];
  const seenProjectIds = new Set<string>();
  for (const project of projects) {
    if (seenProjectIds.has(project.id)) continue;
    seenProjectIds.add(project.id);
    uniqueProjects.push(project);
  }

  // Track product-line memberships for workspace/product-line scoping in API detection.
  const projectProductLines = new Map<string, Set<string>>();
  const recordProductLineMembership = (projectId: string, productLineKey: string): void => {
    let set = projectProductLines.get(projectId);
    if (!set) {
      set = new Set<string>();
      projectProductLines.set(projectId, set);
    }
    set.add(productLineKey);
  };

  // 1. Project nodes
  for (const project of uniqueProjects) {
    const projectKey = `project:${project.id}`;
    upsertEntity({
      key: projectKey,
      kind: "project",
      refType: "project",
      refId: project.id,
      name: project.name,
      summary: `${project.kind} project at ${project.realPath}`,
      tags: dedupeStrings([...project.userTags, ...project.derivedTags]),
      metadata: {
        projectId: project.id,
        projectKind: project.kind,
        realPath: project.realPath,
        remoteUrl: project.remoteUrl,
        rootGroupId: project.rootGroupId,
        status: project.status,
      },
    });
  }

  // 2. Product Line grouping (belongs_to)
  const explicitProductSlugsByProject = new Map<string, Set<string>>();
  const gitOrgProjects = new Map<string, { displayName: string; projects: ProjectInstance[] }>();

  for (const project of uniqueProjects) {
    const allTags = dedupeStrings([...project.userTags, ...project.derivedTags]);
    const explicitSlugs = new Set<string>();
    explicitProductSlugsByProject.set(project.id, explicitSlugs);

    // (a) Explicit product:<name> / domain:<name> tags
    for (const tag of allTags) {
      const match = /^(product|domain):(.+)$/i.exec(tag);
      if (!match?.[2]) continue;
      const rawName = match[2].trim();
      const slug = slugify(rawName);
      if (!slug) continue;
      explicitSlugs.add(slug);

      const plKey = `product_line:${slug}`;
      upsertEntity({
        key: plKey,
        kind: "product_line",
        refType: null,
        refId: null,
        name: rawName,
        summary: `Product line ${rawName} (from ${match[1]?.toLowerCase() ?? "product"} tag)`,
        tags: [slug, "product_line"],
        metadata: { slug, source: "tag" },
      });
      upsertRelation({
        sourceKey: `project:${project.id}`,
        targetKey: plKey,
        relationType: "belongs_to",
        label: `belongs to ${rawName}`,
        confidence: 0.95,
        sourceRef: `tag:${tag}`,
        metadata: { source: "tag", tag },
      });
      recordProductLineMembership(project.id, plKey);
    }

    // Collect (b) Git org / namespace from remoteUrl
    const gitOrg = parseGitOrgFromRemoteUrl(project.remoteUrl);
    if (gitOrg) {
      const slug = slugify(gitOrg);
      if (slug) {
        let bucket = gitOrgProjects.get(slug);
        if (!bucket) {
          bucket = { displayName: gitOrg, projects: [] };
          gitOrgProjects.set(slug, bucket);
        }
        bucket.projects.push(project);
      }
    }
  }

  // (b) Emit Git org product lines when >= 2 projects share it, or single project has matching explicit tag
  for (const [slug, bucket] of gitOrgProjects.entries()) {
    const hasExplicitTag = bucket.projects.some((p) => {
      const explicitSlugs = explicitProductSlugsByProject.get(p.id);
      return explicitSlugs?.has(slug) ?? false;
    });
    if (bucket.projects.length < 2 && !hasExplicitTag) continue;

    const plKey = `product_line:${slug}`;
    upsertEntity({
      key: plKey,
      kind: "product_line",
      refType: null,
      refId: null,
      name: bucket.displayName,
      summary: `Product line for Git namespace ${bucket.displayName}`,
      tags: [slug, "product_line", "git-org"],
      metadata: { slug, gitOrg: bucket.displayName, source: "git_remote" },
    });
    for (const project of bucket.projects) {
      upsertRelation({
        sourceKey: `project:${project.id}`,
        targetKey: plKey,
        relationType: "belongs_to",
        label: `belongs to ${bucket.displayName}`,
        confidence: 0.85,
        sourceRef: "git:remoteUrl",
        metadata: { source: "git_remote", gitOrg: bucket.displayName },
      });
      recordProductLineMembership(project.id, plKey);
    }
  }

  // (c) Shared ProjectRootGroup when rootGroups provided and >= 2 projects share that rootGroup
  if (options?.rootGroups && options.rootGroups.length > 0) {
    const rootGroupById = new Map<string, ProjectRootGroup>();
    for (const group of options.rootGroups) {
      rootGroupById.set(group.id, group);
    }

    const projectsByRootGroup = new Map<string, ProjectInstance[]>();
    for (const project of uniqueProjects) {
      if (!project.rootGroupId || !rootGroupById.has(project.rootGroupId)) continue;
      let list = projectsByRootGroup.get(project.rootGroupId);
      if (!list) {
        list = [];
        projectsByRootGroup.set(project.rootGroupId, list);
      }
      list.push(project);
    }

    for (const [rootGroupId, members] of projectsByRootGroup.entries()) {
      if (members.length < 2) continue;
      const group = rootGroupById.get(rootGroupId);
      if (!group) continue;
      const slug = slugify(group.name) || slugify(group.id);
      if (!slug) continue;

      const plKey = `product_line:${slug}`;
      upsertEntity({
        key: plKey,
        kind: "product_line",
        refType: null,
        refId: null,
        name: group.name,
        summary: `Product line grouped by workspace root ${group.name}`,
        tags: [slug, "product_line", "root-group"],
        metadata: { slug, rootGroupId: group.id, source: "root_group" },
      });
      for (const project of members) {
        upsertRelation({
          sourceKey: `project:${project.id}`,
          targetKey: plKey,
          relationType: "belongs_to",
          label: `belongs to ${group.name}`,
          confidence: 0.75,
          sourceRef: `root_group:${group.id}`,
          metadata: { source: "root_group", rootGroupId: group.id },
        });
        recordProductLineMembership(project.id, plKey);
      }
    }
  }

  // 3. Dependencies (depends_on) across package.json, go.mod, Cargo.toml, pyproject.toml
  const npmNameIndex = new Map<string, ProjectInstance[]>();
  const projectNameIndex = new Map<string, ProjectInstance[]>();
  const goModuleIndex = new Map<string, ProjectInstance[]>();
  const cargoNameIndex = new Map<string, ProjectInstance[]>();
  const pythonNameIndex = new Map<string, ProjectInstance[]>();

  const addIndexEntry = (
    index: Map<string, ProjectInstance[]>,
    key: string,
    project: ProjectInstance,
  ): void => {
    if (!key) return;
    let list = index.get(key);
    if (!list) {
      list = [];
      index.set(key, list);
    }
    if (!list.some((item) => item.id === project.id)) {
      list.push(project);
    }
  };

  interface ProjectManifestCache {
    readonly project: ProjectInstance;
    readonly dirExists: boolean;
    readonly packageJson: ParsedPackageJson | null;
    readonly goMod: ParsedGoMod | null;
    readonly cargoToml: ParsedCargoToml | null;
    readonly pyprojectToml: ParsedPyprojectToml | null;
  }

  const manifests: ProjectManifestCache[] = [];

  for (const project of uniqueProjects) {
    const lowerProjectName = project.name.trim().toLowerCase();
    addIndexEntry(projectNameIndex, lowerProjectName, project);
    addIndexEntry(cargoNameIndex, normalizeCargoName(project.name), project);
    addIndexEntry(pythonNameIndex, normalizePythonName(project.name), project);

    const dirExists = Boolean(project.realPath) && safeIsDirectory(project.realPath);
    let packageJson: ParsedPackageJson | null = null;
    let goMod: ParsedGoMod | null = null;
    let cargoToml: ParsedCargoToml | null = null;
    let pyprojectToml: ParsedPyprojectToml | null = null;

    if (dirExists) {
      const pkgText = safeReadSmallFile(NodePath.join(project.realPath, "package.json"));
      if (pkgText) {
        packageJson = parsePackageJson(pkgText);
        if (packageJson?.name) {
          addIndexEntry(npmNameIndex, packageJson.name.toLowerCase(), project);
        }
      }

      const goModText = safeReadSmallFile(NodePath.join(project.realPath, "go.mod"));
      if (goModText) {
        goMod = parseGoMod(goModText);
        if (goMod.modulePath) {
          addIndexEntry(goModuleIndex, goMod.modulePath.toLowerCase(), project);
        }
      }

      const cargoText = safeReadSmallFile(NodePath.join(project.realPath, "Cargo.toml"));
      if (cargoText) {
        cargoToml = parseCargoToml(cargoText);
        if (cargoToml.packageName) {
          addIndexEntry(cargoNameIndex, normalizeCargoName(cargoToml.packageName), project);
        }
      }

      const pyprojectText = safeReadSmallFile(NodePath.join(project.realPath, "pyproject.toml"));
      if (pyprojectText) {
        pyprojectToml = parsePyprojectToml(pyprojectText);
        if (pyprojectToml.packageName) {
          addIndexEntry(pythonNameIndex, normalizePythonName(pyprojectToml.packageName), project);
        }
      }
    }

    manifests.push({
      project,
      dirExists,
      packageJson,
      goMod,
      cargoToml,
      pyprojectToml,
    });
  }

  for (const entry of manifests) {
    const { project, packageJson, goMod, cargoToml, pyprojectToml } = entry;
    const sourceKey = `project:${project.id}`;

    if (packageJson) {
      for (const depName of packageJson.dependencies) {
        const lowerDep = depName.toLowerCase();
        const pkgTargets = npmNameIndex.get(lowerDep) ?? [];
        const nameTargets = pkgTargets.length > 0 ? [] : (projectNameIndex.get(lowerDep) ?? []);
        const targets = pkgTargets.length > 0 ? pkgTargets : nameTargets;
        const confidence = pkgTargets.length > 0 ? 0.95 : 0.85;
        for (const target of targets) {
          if (target.id === project.id) continue;
          upsertRelation({
            sourceKey,
            targetKey: `project:${target.id}`,
            relationType: "depends_on",
            label: `depends on ${target.name}`,
            confidence,
            sourceRef: "package.json",
            metadata: { ecosystem: "npm", dependency: depName },
          });
        }
      }
    }

    if (goMod) {
      for (const reqMod of goMod.requires) {
        const targets = goModuleIndex.get(reqMod.toLowerCase()) ?? [];
        for (const target of targets) {
          if (target.id === project.id) continue;
          upsertRelation({
            sourceKey,
            targetKey: `project:${target.id}`,
            relationType: "depends_on",
            label: `depends on ${target.name}`,
            confidence: 0.95,
            sourceRef: "go.mod",
            metadata: { ecosystem: "go", module: reqMod },
          });
        }
      }
    }

    if (cargoToml) {
      for (const depName of cargoToml.dependencies) {
        const targets = cargoNameIndex.get(normalizeCargoName(depName)) ?? [];
        for (const target of targets) {
          if (target.id === project.id) continue;
          upsertRelation({
            sourceKey,
            targetKey: `project:${target.id}`,
            relationType: "depends_on",
            label: `depends on ${target.name}`,
            confidence: 0.95,
            sourceRef: "Cargo.toml",
            metadata: { ecosystem: "cargo", crate: depName },
          });
        }
      }
    }

    if (pyprojectToml) {
      for (const depName of pyprojectToml.dependencies) {
        const targets = pythonNameIndex.get(normalizePythonName(depName)) ?? [];
        for (const target of targets) {
          if (target.id === project.id) continue;
          upsertRelation({
            sourceKey,
            targetKey: `project:${target.id}`,
            relationType: "depends_on",
            label: `depends on ${target.name}`,
            confidence: 0.9,
            sourceRef: "pyproject.toml",
            metadata: { ecosystem: "python", package: depName },
          });
        }
      }
    }
  }

  // 4. Deployment & Runtime Environments (deploys_to)
  for (const entry of manifests) {
    const { project, dirExists } = entry;
    const projectKey = `project:${project.id}`;
    const lowerTags = new Set(
      [...project.userTags, ...project.derivedTags].map((t) => t.trim().toLowerCase()),
    );

    for (const spec of ENVIRONMENT_SPECS) {
      let matchedSourceRef: string | null = null;
      let confidence = 0.95;

      if (dirExists) {
        for (const fileName of spec.files) {
          if (safeIsFile(NodePath.join(project.realPath, fileName))) {
            matchedSourceRef = fileName;
            break;
          }
        }
        if (!matchedSourceRef) {
          for (const dirName of spec.directories) {
            if (safeIsDirectory(NodePath.join(project.realPath, dirName))) {
              matchedSourceRef = `${dirName}/`;
              break;
            }
          }
        }
      }

      if (!matchedSourceRef) {
        for (const tag of spec.tags) {
          if (lowerTags.has(tag)) {
            matchedSourceRef = `tag:${tag}`;
            confidence = 0.8;
            break;
          }
        }
      }

      if (!matchedSourceRef) continue;

      const envKey = `environment:${spec.slug}`;
      upsertEntity({
        key: envKey,
        kind: "environment",
        refType: null,
        refId: null,
        name: spec.name,
        summary: spec.summary,
        tags: [spec.slug, "environment"],
        metadata: { environment: spec.slug },
      });
      upsertRelation({
        sourceKey: projectKey,
        targetKey: envKey,
        relationType: "deploys_to",
        label: `deploys to ${spec.name}`,
        confidence,
        sourceRef: matchedSourceRef,
        metadata: { environment: spec.slug, matchedBy: matchedSourceRef },
      });
    }
  }

  // 5. API Consumption (consumes_api)
  const shareWorkspaceOrProductLine = (a: ProjectInstance, b: ProjectInstance): boolean => {
    if (a.rootGroupId && b.rootGroupId && a.rootGroupId === b.rootGroupId) {
      return true;
    }
    if (a.workspaceRoot && b.workspaceRoot && a.workspaceRoot === b.workspaceRoot) {
      return true;
    }
    const aLines = projectProductLines.get(a.id);
    const bLines = projectProductLines.get(b.id);
    if (aLines && bLines) {
      for (const key of aLines) {
        if (bLines.has(key)) return true;
      }
    }
    return false;
  };

  const backendEntries = manifests.filter((entry) => entry.project.kind === "backend");
  if (backendEntries.length > 0) {
    const backendSignalsMap = new Map<string, BackendSignals>();
    for (const backendEntry of backendEntries) {
      backendSignalsMap.set(
        backendEntry.project.id,
        collectBackendSignals(backendEntry.project, backendEntry.packageJson),
      );
    }

    for (const consumerEntry of manifests) {
      const consumer = consumerEntry.project;
      if (!CONSUMER_PROJECT_KINDS.has(consumer.kind) || !consumerEntry.dirExists) continue;

      const candidateBackends = backendEntries.filter(
        (b) => b.project.id !== consumer.id && shareWorkspaceOrProductLine(consumer, b.project),
      );
      if (candidateBackends.length === 0) continue;

      const configDocs: Array<{ fileName: string; content: string }> = [];
      for (const fileName of CONSUMER_CONFIG_FILES) {
        const content = safeReadSmallFile(NodePath.join(consumer.realPath, fileName));
        if (content) {
          configDocs.push({ fileName, content });
        }
      }
      if (configDocs.length === 0) continue;

      for (const backendEntry of candidateBackends) {
        const backend = backendEntry.project;
        const signals = backendSignalsMap.get(backend.id);
        if (!signals) continue;

        for (const doc of configDocs) {
          const match = findBackendReferenceInConfig(doc.content, signals);
          if (!match) continue;
          upsertRelation({
            sourceKey: `project:${consumer.id}`,
            targetKey: `project:${backend.id}`,
            relationType: "consumes_api",
            label: `consumes API from ${backend.name}`,
            confidence: 0.8,
            sourceRef: doc.fileName,
            metadata: {
              matchedBy: match.matchedBy,
              signal: match.signal,
              configFile: doc.fileName,
            },
          });
          break;
        }
      }
    }
  }

  return {
    entities: [...entityMap.values()],
    relations: [...relationMap.values()],
  };
}
