// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type {
  McpConfigEnvPatch,
  McpConfigHealthIssueKind,
  McpConfigRepairIssue,
  McpConnectorSourceClient,
  McpConnectorsRepairSettings,
} from "@botvis/contracts";

import {
  discoverCodexPluginMcpFiles,
  stripJsonCommentsAndTrailingCommas,
} from "./mcpConnectors.ts";

const REPAIR_SETTINGS_FILE = "mcp-repair-settings.json";

interface PersistedRepairSettings {
  version: 1;
  autoRepairBrokenPaths: boolean;
}

export interface McpRepairScanScope {
  readonly dataDir: string;
  readonly homeDir?: string | undefined;
  readonly projectRoots?: ReadonlyArray<string> | undefined;
  readonly extraClaudeConfigDirs?: ReadonlyArray<string> | undefined;
  readonly extraCodexHomes?: ReadonlyArray<string> | undefined;
  /** Override macOS /Applications scan roots (used in unit tests). */
  readonly appSearchDirs?: ReadonlyArray<string> | undefined;
}

interface RawStdioServerRecord {
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly clientLabel: string;
  readonly scope: "user" | "project";
  readonly configPath: string;
  readonly projectPath: string | null;
  readonly command: string;
  readonly cwd: string | null;
  readonly enabled: boolean;
  readonly env: Readonly<Record<string, string>>;
  readonly configPathHints: ReadonlyArray<string>;
}

const CLIENT_LABELS: Readonly<Record<McpConnectorSourceClient, string>> = {
  botvis_official: "Botvis Official",
  botvis_managed_system: "Botvis App",
  botvis_custom: "Botvis Custom",
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  gemini: "Gemini CLI",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  kiro: "Kiro",
};

const SECRET_ENV_KEY_RE = /(token|secret|password|passwd|pwd|api[_-]?key|auth|cookie|credential)/i;
const APP_BUNDLE_RE = /^(.*?\.app)[/\\](Contents[/\\].+)$/;
const VERSIONED_SEGMENT_RE = /^(.*?)(\d+\.\d+(?:\.\d+)?(?:[-+][A-Za-z0-9._-]+)?)$/;

export function readMcpRepairSettings(dataDir: string): McpConnectorsRepairSettings {
  const filePath = NodePath.join(dataDir, REPAIR_SETTINGS_FILE);
  try {
    if (!NodeFS.existsSync(filePath)) {
      return { autoRepairBrokenPaths: true };
    }
    const parsed = JSON.parse(
      NodeFS.readFileSync(filePath, "utf8"),
    ) as Partial<PersistedRepairSettings>;
    return {
      autoRepairBrokenPaths:
        typeof parsed.autoRepairBrokenPaths === "boolean" ? parsed.autoRepairBrokenPaths : true,
    };
  } catch {
    return { autoRepairBrokenPaths: true };
  }
}

export function writeMcpRepairSettings(
  dataDir: string,
  settings: McpConnectorsRepairSettings,
): McpConnectorsRepairSettings {
  const filePath = NodePath.join(dataDir, REPAIR_SETTINGS_FILE);
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  const payload: PersistedRepairSettings = {
    version: 1,
    autoRepairBrokenPaths: Boolean(settings.autoRepairBrokenPaths),
  };
  const tmpPath = `${filePath}.${NodeCrypto.randomUUID()}.tmp`;
  NodeFS.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  NodeFS.renameSync(tmpPath, filePath);
  return { autoRepairBrokenPaths: payload.autoRepairBrokenPaths };
}

function stripTomlComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === "#") return line.slice(0, i);
  }
  return line;
}

function parseTomlKeySegments(header: string): string[] {
  const segments: string[] = [];
  let i = 0;
  while (i < header.length) {
    while (i < header.length && (header[i] === " " || header[i] === "\t" || header[i] === ".")) {
      i += 1;
    }
    if (i >= header.length) break;
    const ch = header[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let buf = "";
      while (i < header.length && header[i] !== quote) {
        if (quote === '"' && header[i] === "\\" && i + 1 < header.length) {
          buf += header[i + 1]!;
          i += 2;
        } else {
          buf += header[i]!;
          i += 1;
        }
      }
      i += 1;
      segments.push(buf);
    } else {
      let buf = "";
      while (i < header.length && header[i] !== "." && header[i] !== " " && header[i] !== "\t") {
        buf += header[i]!;
        i += 1;
      }
      if (buf) segments.push(buf);
    }
  }
  return segments;
}

function parseTomlStringValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return null;
}

function parseTableHeader(line: string): string[] | null {
  const stripped = stripTomlComment(line).trim();
  if (!stripped.startsWith("[") || !stripped.endsWith("]") || stripped.startsWith("[[")) {
    return null;
  }
  return parseTomlKeySegments(stripped.slice(1, -1).trim());
}

function parseCodexTomlRawStdioServers(raw: string, configPath: string): RawStdioServerRecord[] {
  interface MutableEntry {
    command: string | null;
    url: string | null;
    cwd: string | null;
    enabled: boolean;
    env: Record<string, string>;
  }

  const servers = new Map<string, MutableEntry>();
  const ensure = (name: string): MutableEntry => {
    let entry = servers.get(name);
    if (!entry) {
      entry = { command: null, url: null, cwd: null, enabled: true, env: {} };
      servers.set(name, entry);
    }
    return entry;
  };

  // Collect absolute paths mentioned elsewhere in the TOML file (e.g. notify = [...] or env hints)
  // to help resolve broken relative command paths like `./Codex Computer Use.app/...`.
  const pathHints = new Set<string>();
  for (const match of raw.matchAll(/["'](\/[^"'\r\n]+)["']/g)) {
    const candidate = match[1]?.trim();
    if (candidate && NodeFS.existsSync(candidate)) {
      pathHints.add(candidate);
    }
  }

  let currentSection: string[] = [];
  for (const line of raw.split(/\r?\n/u)) {
    const stripped = stripTomlComment(line).trim();
    if (!stripped) continue;

    const segs = parseTableHeader(stripped);
    if (segs) {
      currentSection = segs;
      if (segs[0] === "mcp_servers" && segs[1]) {
        ensure(segs[1]);
      }
      continue;
    }

    if (currentSection[0] !== "mcp_servers" || !currentSection[1]) continue;
    const eqIdx = stripped.indexOf("=");
    if (eqIdx <= 0) continue;
    const keyParts = parseTomlKeySegments(stripped.slice(0, eqIdx).trim());
    const key = keyParts[0] ?? stripped.slice(0, eqIdx).trim();
    const rawVal = stripped.slice(eqIdx + 1).trim();
    const srv = ensure(currentSection[1]);
    const subSection = currentSection[2];

    if (!subSection) {
      if (key === "command") {
        srv.command = parseTomlStringValue(rawVal);
      } else if (key === "url" || key === "http_url") {
        srv.url = parseTomlStringValue(rawVal);
      } else if (key === "cwd") {
        srv.cwd = parseTomlStringValue(rawVal);
      } else if (key === "enabled") {
        srv.enabled = rawVal.toLowerCase() !== "false";
      } else if (key === "disabled") {
        srv.enabled = rawVal.toLowerCase() !== "true";
      }
    } else if (subSection === "env") {
      const strVal = parseTomlStringValue(rawVal);
      if (key && strVal !== null) {
        srv.env[key] = strVal;
      }
    }
  }

  const hintsList = [...pathHints];
  const results: RawStdioServerRecord[] = [];
  for (const [serverName, entry] of servers) {
    if (entry.url || !entry.command) continue;
    results.push({
      serverName,
      client: "codex",
      clientLabel: CLIENT_LABELS.codex,
      scope: "user",
      configPath,
      projectPath: null,
      command: entry.command,
      cwd: entry.cwd,
      enabled: entry.enabled,
      env: entry.env,
      configPathHints: hintsList,
    });
  }
  return results;
}

export function repairCodexTomlServerPaths(
  raw: string,
  serverName: string,
  patch: {
    readonly newCommand: string;
    readonly newCwd?: string | null | undefined;
    readonly envUpdates?: Readonly<Record<string, string>> | undefined;
  },
): { readonly content: string; readonly changed: boolean } {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/u);
  const nextLines = [...lines];

  let rootStart = -1;
  let rootEnd = -1;
  let envStart = -1;
  let envEnd = -1;

  let activeKind: "root" | "env" | null = null;
  let activeStart = -1;

  const flushRange = (endIdx: number) => {
    if (activeKind === "root") {
      rootStart = activeStart;
      rootEnd = endIdx;
    } else if (activeKind === "env") {
      envStart = activeStart;
      envEnd = endIdx;
    }
    activeKind = null;
    activeStart = -1;
  };

  for (let i = 0; i < nextLines.length; i += 1) {
    const segs = parseTableHeader(nextLines[i]!);
    if (!segs) continue;
    flushRange(i);
    if (segs[0] === "mcp_servers" && segs[1] === serverName) {
      if (segs.length === 2) {
        activeKind = "root";
        activeStart = i;
      } else if (segs.length === 3 && segs[2] === "env") {
        activeKind = "env";
        activeStart = i;
      }
    }
  }
  flushRange(nextLines.length);

  if (rootStart < 0) {
    return { content: raw, changed: false };
  }

  // Update env lines first (if env table sits after root table, inserting cwd into root would shift indices)
  const envUpdates = patch.envUpdates ?? {};
  const envEntries = Object.entries(envUpdates);
  if (envEntries.length > 0 && envStart >= 0) {
    for (let i = envStart + 1; i < envEnd; i += 1) {
      const stripped = stripTomlComment(nextLines[i]!).trim();
      const eqIdx = stripped.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = parseTomlKeySegments(stripped.slice(0, eqIdx).trim())[0];
      if (key && key in envUpdates) {
        nextLines[i] = `${key} = ${JSON.stringify(envUpdates[key]!)}`;
      }
    }
  }

  let commandLineIdx = -1;
  let updatedCwd = false;
  for (let i = rootStart + 1; i < rootEnd; i += 1) {
    const stripped = stripTomlComment(nextLines[i]!).trim();
    const eqIdx = stripped.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = parseTomlKeySegments(stripped.slice(0, eqIdx).trim())[0];
    if (key === "command") {
      nextLines[i] = `command = ${JSON.stringify(patch.newCommand)}`;
      commandLineIdx = i;
    } else if (key === "cwd" && patch.newCwd) {
      nextLines[i] = `cwd = ${JSON.stringify(patch.newCwd)}`;
      updatedCwd = true;
    }
  }

  if (patch.newCwd && !updatedCwd) {
    const insertAt = commandLineIdx >= 0 ? commandLineIdx + 1 : rootStart + 1;
    nextLines.splice(insertAt, 0, `cwd = ${JSON.stringify(patch.newCwd)}`);
  }

  const content = nextLines.join(eol);
  return { content, changed: content !== raw };
}

function isExplicitFilesystemPath(cmd: string): boolean {
  const trimmed = cmd.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith("/") ||
    trimmed.startsWith("~/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.includes("/") ||
    /^[A-Za-z]:\\/.test(trimmed)
  );
}

function isRelativePath(cmd: string): boolean {
  const trimmed = cmd.trim();
  return trimmed.startsWith("./") || trimmed.startsWith("../");
}

function expandHomePath(p: string, homeDir: string): string {
  if (p === "~") return homeDir;
  if (p.startsWith("~/")) return NodePath.join(homeDir, p.slice(2));
  return p;
}

function isExistingFile(filePath: string): boolean {
  try {
    return NodeFS.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isExistingPath(targetPath: string): boolean {
  try {
    return NodeFS.existsSync(targetPath);
  } catch {
    return false;
  }
}

function parseVersionParts(version: string): number[] {
  return version
    .split(/[^0-9]+/u)
    .filter(Boolean)
    .map((part) => Number.parseInt(part, 10) || 0);
}

function compareVersionsDesc(a: string, b: string): number {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}

function rankAppBundleCandidate(
  appName: string,
  preferredAppName: string,
): [number, number, number, string] {
  const exactMatch = appName.toLowerCase() === preferredAppName.toLowerCase() ? 0 : 1;
  const isWellKnownStable = /^(Codex|ChatGPT|Claude|Cursor|Antigravity)\.app$/i.test(appName)
    ? 0
    : 1;
  const isPureAsciiNoSpace = /^[A-Za-z0-9._-]+\.app$/.test(appName) ? 0 : 1;
  return [exactMatch, isWellKnownStable, isPureAsciiNoSpace, appName.toLowerCase()];
}

function compareAppCandidate(a: string, b: string, preferredAppName: string): number {
  const ra = rankAppBundleCandidate(NodePath.basename(a), preferredAppName);
  const rb = rankAppBundleCandidate(NodePath.basename(b), preferredAppName);
  for (let i = 0; i < 3; i += 1) {
    const diff = (ra[i] as number) - (rb[i] as number);
    if (diff !== 0) return diff;
  }
  return (ra[3] as string).localeCompare(rb[3] as string);
}

function resolveStaleAppBundleReplacement(
  missingCommand: string,
  appSearchDirs: ReadonlyArray<string>,
): {
  readonly staleAppRoot: string;
  readonly newAppRoot: string;
  readonly suggestedCommand: string;
} | null {
  const match = APP_BUNDLE_RE.exec(missingCommand);
  if (!match) return null;
  const staleAppRoot = match[1]!;
  const innerRelPath = match[2]!;
  const preferredAppName = NodePath.basename(staleAppRoot);

  const candidates: string[] = [];
  for (const searchDir of appSearchDirs) {
    try {
      if (!NodeFS.existsSync(searchDir)) continue;
      for (const entry of NodeFS.readdirSync(searchDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith(".") || !entry.name.endsWith(".app")) continue;
        const appRoot = NodePath.join(searchDir, entry.name);
        const candidateBinary = NodePath.join(appRoot, innerRelPath);
        if (isExistingFile(candidateBinary)) {
          candidates.push(appRoot);
        }
      }
    } catch {
      // Ignore unreadable directories
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => compareAppCandidate(a, b, preferredAppName));
  const bestAppRoot = candidates[0]!;
  return {
    staleAppRoot,
    newAppRoot: bestAppRoot,
    suggestedCommand: NodePath.join(bestAppRoot, innerRelPath),
  };
}

function buildEnvPatchesForPrefixReplacement(
  env: Readonly<Record<string, string>>,
  oldPrefix: string,
  newPrefix: string,
): McpConfigEnvPatch[] {
  const patches: McpConfigEnvPatch[] = [];
  for (const [key, currentValue] of Object.entries(env)) {
    if (!currentValue || SECRET_ENV_KEY_RE.test(key)) continue;
    if (!currentValue.includes(oldPrefix)) continue;

    // Handle colon-separated path lists (e.g. NODE_REPL_TRUSTED_CODE_PATHS) as well as single paths
    const delimiter = NodePath.delimiter;
    if (currentValue.includes(delimiter) && !currentValue.trim().startsWith("{")) {
      let changed = false;
      const parts = currentValue.split(delimiter).map((part) => {
        if (!part.includes(oldPrefix)) return part;
        const candidate = part.split(oldPrefix).join(newPrefix);
        if (isExistingPath(candidate)) {
          changed = true;
          return candidate;
        }
        return part;
      });
      if (changed) {
        const suggestedValue = parts.join(delimiter);
        if (suggestedValue !== currentValue) {
          patches.push({ key, currentValue, suggestedValue });
        }
      }
    } else {
      const candidate = currentValue.split(oldPrefix).join(newPrefix);
      if (candidate !== currentValue && isExistingPath(candidate)) {
        patches.push({ key, currentValue, suggestedValue: candidate });
      }
    }
  }
  return patches;
}

function resolveVersionedPathReplacement(missingCommand: string): {
  readonly oldRoot: string;
  readonly newRoot: string;
  readonly suggestedCommand: string;
} | null {
  const normalized = NodePath.resolve(missingCommand);
  const parts = normalized.split(NodePath.sep);
  // Walk from leaf-parent upwards to find a versioned segment whose parent directory exists
  for (let idx = parts.length - 2; idx >= 1; idx -= 1) {
    const segment = parts[idx]!;
    const vMatch = VERSIONED_SEGMENT_RE.exec(segment);
    if (!vMatch) continue;
    const prefix = vMatch[1]!;
    const parentDir = parts.slice(0, idx).join(NodePath.sep) || NodePath.sep;
    const restParts = parts.slice(idx + 1);
    if (!NodeFS.existsSync(parentDir) || restParts.length === 0) continue;

    try {
      const siblings = NodeFS.readdirSync(parentDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name !== segment)
        .map((entry) => {
          const m = VERSIONED_SEGMENT_RE.exec(entry.name);
          if (!m || m[1] !== prefix) return null;
          return { name: entry.name, version: m[2]! };
        })
        .filter((item): item is { name: string; version: string } => item !== null)
        .toSorted((a, b) => compareVersionsDesc(a.version, b.version));

      for (const sibling of siblings) {
        const newRoot = NodePath.join(parentDir, sibling.name);
        const candidate = NodePath.join(newRoot, ...restParts);
        if (isExistingFile(candidate)) {
          const oldRoot = NodePath.join(parentDir, segment);
          return { oldRoot, newRoot, suggestedCommand: candidate };
        }
      }
    } catch {
      // Ignore unreadable parent dir
    }
  }
  return null;
}

function resolveRelativeCommandReplacement(record: RawStdioServerRecord): {
  readonly suggestedCommand: string;
  readonly suggestedCwd: string;
} | null {
  const relStripped = record.command.replace(/^(?:\.[/\\])+/, "");
  const configDir = NodePath.dirname(record.configPath);

  // 1. Check immediate subdirectories of the config directory (e.g. ~/.codex/computer-use/<rel>)
  try {
    if (NodeFS.existsSync(configDir)) {
      const subdirs = NodeFS.readdirSync(configDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .map((e) => NodePath.join(configDir, e.name))
        .toSorted();
      for (const sub of subdirs) {
        const candidate = NodePath.resolve(sub, record.command);
        if (isExistingFile(candidate)) {
          return { suggestedCommand: candidate, suggestedCwd: sub };
        }
      }
    }
  } catch {
    // Ignore unreadable configDir
  }

  // 2. Check existing path hints in the same config file (e.g. notify = [...] or env paths)
  for (const hint of record.configPathHints) {
    if (hint.endsWith(`/${relStripped}`) || hint.endsWith(`\\${relStripped}`)) {
      if (isExistingFile(hint)) {
        const baseDir = NodePath.resolve(hint.slice(0, hint.length - relStripped.length));
        return { suggestedCommand: hint, suggestedCwd: baseDir };
      }
    }
    // Check if hint is a parent directory containing the relative path
    const joined = NodePath.resolve(hint, record.command);
    if (isExistingFile(joined)) {
      return { suggestedCommand: joined, suggestedCwd: NodePath.resolve(hint) };
    }
    const parentJoined = NodePath.resolve(NodePath.dirname(hint), record.command);
    if (isExistingFile(parentJoined)) {
      return { suggestedCommand: parentJoined, suggestedCwd: NodePath.dirname(hint) };
    }
  }

  return null;
}

function collectRawStdioServers(scope: McpRepairScanScope): RawStdioServerRecord[] {
  const homeDir = scope.homeDir ?? NodeOS.homedir();
  const records: RawStdioServerRecord[] = [];
  const seen = new Set<string>();

  const pushRecord = (rec: RawStdioServerRecord) => {
    const key = `${rec.client}::${NodePath.resolve(rec.configPath)}::${rec.projectPath ?? ""}::${rec.serverName}`;
    if (seen.has(key)) return;
    seen.add(key);
    records.push({ ...rec, configPath: NodePath.resolve(rec.configPath) });
  };

  const scanJson = (
    filePath: string,
    client: McpConnectorSourceClient,
    entryScope: "user" | "project",
    rootKey: "mcpServers" | "mcp",
    projectPath: string | null = null,
    alsoProjects = false,
  ) => {
    const resolved = NodePath.resolve(filePath);
    if (!NodeFS.existsSync(resolved)) return;
    let raw: string;
    let doc: Record<string, unknown>;
    try {
      raw = NodeFS.readFileSync(resolved, "utf8");
      const parsed = JSON.parse(stripJsonCommentsAndTrailingCommas(raw)) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      doc = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    const readMap = (mapObj: unknown, mapScope: "user" | "project", mapProject: string | null) => {
      if (!mapObj || typeof mapObj !== "object" || Array.isArray(mapObj)) return;
      for (const [serverName, rawEntry] of Object.entries(mapObj as Record<string, unknown>)) {
        if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) continue;
        const rec = rawEntry as Record<string, unknown>;
        if (
          typeof rec.url === "string" ||
          typeof rec.httpUrl === "string" ||
          typeof rec.serverUrl === "string"
        ) {
          continue;
        }
        const command =
          typeof rec.command === "string"
            ? rec.command
            : Array.isArray(rec.command) && typeof rec.command[0] === "string"
              ? rec.command[0]
              : null;
        if (!command) continue;

        const enabled =
          typeof rec.disabled === "boolean"
            ? !rec.disabled
            : typeof rec.enabled === "boolean"
              ? rec.enabled
              : true;
        const cwd = typeof rec.cwd === "string" ? rec.cwd : null;
        const envObj =
          rec.env && typeof rec.env === "object" && !Array.isArray(rec.env)
            ? (rec.env as Record<string, unknown>)
            : rec.environment &&
                typeof rec.environment === "object" &&
                !Array.isArray(rec.environment)
              ? (rec.environment as Record<string, unknown>)
              : null;
        const env: Record<string, string> = {};
        if (envObj) {
          for (const [k, v] of Object.entries(envObj)) {
            if (typeof v === "string") env[k] = v;
          }
        }
        pushRecord({
          serverName,
          client,
          clientLabel: CLIENT_LABELS[client],
          scope: mapScope,
          configPath: resolved,
          projectPath: mapProject,
          command,
          cwd,
          enabled,
          env,
          configPathHints: [],
        });
      }
    };

    readMap(doc[rootKey], entryScope, projectPath);
    if (
      alsoProjects &&
      doc.projects &&
      typeof doc.projects === "object" &&
      !Array.isArray(doc.projects)
    ) {
      for (const [projPath, projCfg] of Object.entries(doc.projects as Record<string, unknown>)) {
        if (!projCfg || typeof projCfg !== "object" || Array.isArray(projCfg)) continue;
        readMap((projCfg as Record<string, unknown>).mcpServers, "project", projPath);
      }
    }
  };

  const scanCodexHome = (codexHome: string) => {
    const tomlPath = NodePath.resolve(NodePath.join(codexHome, "config.toml"));
    if (NodeFS.existsSync(tomlPath)) {
      try {
        const raw = NodeFS.readFileSync(tomlPath, "utf8");
        for (const rec of parseCodexTomlRawStdioServers(raw, tomlPath)) {
          pushRecord(rec);
        }
      } catch {
        // Ignore unreadable config.toml
      }
    }
    for (const pluginMcpPath of discoverCodexPluginMcpFiles(codexHome)) {
      scanJson(pluginMcpPath, "codex", "user", "mcpServers");
    }
  };

  scanJson(NodePath.join(homeDir, ".claude.json"), "claude", "user", "mcpServers", null, true);
  for (const dir of scope.extraClaudeConfigDirs ?? []) {
    if (dir.trim()) {
      scanJson(
        NodePath.join(dir.trim(), ".claude.json"),
        "claude",
        "user",
        "mcpServers",
        null,
        true,
      );
    }
  }
  scanCodexHome(NodePath.join(homeDir, ".codex"));
  for (const dir of scope.extraCodexHomes ?? []) {
    if (dir.trim()) scanCodexHome(dir.trim());
  }
  scanJson(NodePath.join(homeDir, ".cursor", "mcp.json"), "cursor", "user", "mcpServers");
  scanJson(
    NodePath.join(homeDir, ".gemini", "config", "mcp_config.json"),
    "antigravity",
    "user",
    "mcpServers",
  );
  scanJson(
    NodePath.join(homeDir, ".gemini", "antigravity", "mcp_config.json"),
    "antigravity",
    "user",
    "mcpServers",
  );
  scanJson(NodePath.join(homeDir, ".gemini", "settings.json"), "gemini", "user", "mcpServers");
  scanJson(
    NodePath.join(homeDir, ".config", "opencode", "opencode.json"),
    "opencode",
    "user",
    "mcp",
  );
  scanJson(
    NodePath.join(homeDir, ".config", "opencode", "opencode.jsonc"),
    "opencode",
    "user",
    "mcp",
  );
  scanJson(NodePath.join(homeDir, ".kiro", "settings", "mcp.json"), "kiro", "user", "mcpServers");

  for (const root of new Set((scope.projectRoots ?? []).map((r) => r.trim()).filter(Boolean))) {
    scanJson(NodePath.join(root, ".mcp.json"), "claude", "project", "mcpServers", root);
    scanJson(NodePath.join(root, ".cursor", "mcp.json"), "cursor", "project", "mcpServers", root);
    scanJson(NodePath.join(root, "opencode.json"), "opencode", "project", "mcp", root);
    scanJson(NodePath.join(root, "opencode.jsonc"), "opencode", "project", "mcp", root);
    scanJson(
      NodePath.join(root, ".kiro", "settings", "mcp.json"),
      "kiro",
      "project",
      "mcpServers",
      root,
    );
  }

  return records;
}

export function detectMcpConfigRepairIssues(scope: McpRepairScanScope): McpConfigRepairIssue[] {
  const homeDir = scope.homeDir ?? NodeOS.homedir();
  const appSearchDirs = scope.appSearchDirs ?? [
    "/Applications",
    NodePath.join(homeDir, "Applications"),
  ];
  const records = collectRawStdioServers(scope);
  const issues: McpConfigRepairIssue[] = [];

  for (const record of records) {
    if (!record.enabled) continue;
    if (!isExplicitFilesystemPath(record.command)) continue;

    const issueId = `repair:${record.client}:${NodeCrypto.createHash("sha1")
      .update(`${record.configPath}::${record.projectPath ?? ""}::${record.serverName}`)
      .digest("hex")
      .slice(0, 10)}`;

    // Case 1: Relative command path (./... or ../...)
    if (isRelativePath(record.command)) {
      // Valid if cwd is an absolute path where command exists
      if (
        record.cwd &&
        NodePath.isAbsolute(record.cwd) &&
        isExistingFile(NodePath.resolve(record.cwd, record.command))
      ) {
        continue;
      }
      // Valid if command exists directly relative to the config file directory (e.g. plugin .mcp.json)
      if (isExistingFile(NodePath.resolve(NodePath.dirname(record.configPath), record.command))) {
        continue;
      }

      const resolved = resolveRelativeCommandReplacement(record);
      if (resolved) {
        const shouldFixCwd = !record.cwd || record.cwd === "." || !NodePath.isAbsolute(record.cwd);
        issues.push({
          id: issueId,
          kind: "relative_command_path",
          serverName: record.serverName,
          client: record.client,
          clientLabel: record.clientLabel,
          scope: record.scope,
          configPath: record.configPath,
          projectPath: record.projectPath,
          currentCommand: record.command,
          currentCwd: record.cwd,
          autoFixable: true,
          suggestedCommand: resolved.suggestedCommand,
          ...(shouldFixCwd ? { suggestedCwd: resolved.suggestedCwd } : {}),
          titleEn: `Broken relative command path: ${record.serverName}`,
          titleZh: `启动命令为失效相对路径：${record.serverName}`,
          summaryEn: `Relative command "${record.command}" fails outside its directory (ENOENT). Found verified executable at ${resolved.suggestedCommand}.`,
          summaryZh: `相对路径 "${record.command}" 在工作区目录无法启动（os error 2），已定位本机真实可执行文件，可自动替换为绝对路径。`,
        });
      } else {
        issues.push({
          id: issueId,
          kind: "missing_binary",
          serverName: record.serverName,
          client: record.client,
          clientLabel: record.clientLabel,
          scope: record.scope,
          configPath: record.configPath,
          projectPath: record.projectPath,
          currentCommand: record.command,
          currentCwd: record.cwd,
          autoFixable: false,
          titleEn: `Missing MCP executable: ${record.serverName}`,
          titleZh: `MCP 启动文件不存在：${record.serverName}`,
          summaryEn: `Relative command "${record.command}" was not found locally. Disable or remove this entry to stop startup errors.`,
          summaryZh: `未在本机找到 "${record.command}" 对应的可执行文件，建议先禁用以消除启动报错。`,
        });
      }
      continue;
    }

    // Case 2: Absolute or ~/... path
    const expanded = expandHomePath(record.command, homeDir);
    if (isExistingFile(expanded)) {
      continue;
    }

    // 2a. Stale macOS .app bundle path (e.g. removed backup / moved Codex.app -> ChatGPT.app)
    const appFix = resolveStaleAppBundleReplacement(expanded, appSearchDirs);
    if (appFix) {
      const envPatches = buildEnvPatchesForPrefixReplacement(
        record.env,
        appFix.staleAppRoot,
        appFix.newAppRoot,
      );
      const envHintEn =
        envPatches.length > 0 ? ` and ${envPatches.length} related env path(s)` : "";
      const envHintZh = envPatches.length > 0 ? `及 ${envPatches.length} 项关联环境变量路径` : "";
      issues.push({
        id: issueId,
        kind: "stale_app_bundle_path",
        serverName: record.serverName,
        client: record.client,
        clientLabel: record.clientLabel,
        scope: record.scope,
        configPath: record.configPath,
        projectPath: record.projectPath,
        currentCommand: record.command,
        currentCwd: record.cwd,
        autoFixable: true,
        suggestedCommand: appFix.suggestedCommand,
        ...(envPatches.length > 0 ? { envPatches } : {}),
        titleEn: `Stale app bundle path: ${record.serverName}`,
        titleZh: `指向已失效的应用包路径：${record.serverName}`,
        summaryEn: `Configured path inside "${NodePath.basename(appFix.staleAppRoot)}" no longer exists. Found verified replacement in ${NodePath.basename(appFix.newAppRoot)}${envHintEn}.`,
        summaryZh: `原配置指向的应用包路径已失效（os error 2），已在本机 ${NodePath.basename(appFix.newAppRoot)} 中找到可用程序${envHintZh}，可一键自动修复。`,
      });
      continue;
    }

    // 2b. Stale versioned directory (e.g. upgraded IDE extension or node version)
    const verFix = resolveVersionedPathReplacement(expanded);
    if (verFix) {
      const envPatches = buildEnvPatchesForPrefixReplacement(
        record.env,
        verFix.oldRoot,
        verFix.newRoot,
      );
      issues.push({
        id: issueId,
        kind: "stale_versioned_path",
        serverName: record.serverName,
        client: record.client,
        clientLabel: record.clientLabel,
        scope: record.scope,
        configPath: record.configPath,
        projectPath: record.projectPath,
        currentCommand: record.command,
        currentCwd: record.cwd,
        autoFixable: true,
        suggestedCommand: verFix.suggestedCommand,
        ...(envPatches.length > 0 ? { envPatches } : {}),
        titleEn: `Outdated versioned path: ${record.serverName}`,
        titleZh: `旧版本路径已升级失效：${record.serverName}`,
        summaryEn: `Executable moved after an upgrade. Found newer installed version at ${verFix.suggestedCommand}.`,
        summaryZh: `原版本目录已不存在，已在本机检测到新版可执行文件，可自动更新路径。`,
      });
      continue;
    }

    // 2c. Missing binary with no verified local replacement
    const kind: McpConfigHealthIssueKind = "missing_binary";
    issues.push({
      id: issueId,
      kind,
      serverName: record.serverName,
      client: record.client,
      clientLabel: record.clientLabel,
      scope: record.scope,
      configPath: record.configPath,
      projectPath: record.projectPath,
      currentCommand: record.command,
      currentCwd: record.cwd,
      autoFixable: false,
      titleEn: `Missing MCP executable: ${record.serverName}`,
      titleZh: `MCP 启动文件不存在：${record.serverName}`,
      summaryEn: `Executable "${record.command}" does not exist on disk (ENOENT) and no local replacement was found. Disable it to stop startup errors.`,
      summaryZh: `路径 "${record.command}" 不存在且未找到替代程序（os error 2），建议临时禁用或移除以消除启动报错。`,
    });
  }

  // Sort auto-fixable issues first, then by serverName
  issues.sort((a, b) => {
    if (a.autoFixable !== b.autoFixable) return a.autoFixable ? -1 : 1;
    return a.serverName.localeCompare(b.serverName) || a.configPath.localeCompare(b.configPath);
  });

  return issues;
}
