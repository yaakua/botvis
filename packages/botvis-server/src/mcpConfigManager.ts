// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type {
  McpConfigAutoRepairRecord,
  McpConfigRepairIssue,
  McpConnectorSourceActionResult,
  McpConnectorSourceClient,
  McpConnectorSourceTarget,
  McpConnectorTransport,
  McpConnectorsOrganizeApplyResult,
  McpConnectorsOrganizePlan,
  McpConnectorsRepairSettings,
  McpDuplicateEntry,
  McpDuplicateGroup,
  McpOrganizeOperation,
} from "@botvis/contracts";

import { ValidationError } from "./errors.ts";
import {
  detectMcpConfigRepairIssues,
  readMcpRepairSettings,
  repairCodexTomlServerPaths,
  writeMcpRepairSettings,
} from "./mcpConfigRepair.ts";
import {
  discoverCodexPluginMcpFiles,
  getSandboxMcpEnv,
  isPathInsideDir,
  parseCodexMcpServersFromToml,
  readSandboxMcpOverlay,
  sanitizeCommandLine,
  sanitizeEndpointUrl,
  sandboxMcpOverlayKey,
  sandboxMcpOverlayPath,
  stripJsonCommentsAndTrailingCommas,
  writeSandboxMcpOverlay,
  type SandboxMcpEnv,
  type SandboxMcpOverlay,
} from "./mcpConnectors.ts";

export {
  detectMcpConfigRepairIssues,
  getSandboxMcpEnv,
  readMcpRepairSettings,
  readSandboxMcpOverlay,
  repairCodexTomlServerPaths,
  sandboxMcpOverlayKey,
  sandboxMcpOverlayPath,
  writeMcpRepairSettings,
  writeSandboxMcpOverlay,
  type SandboxMcpEnv,
  type SandboxMcpOverlay,
};

const STASH_FILE = "mcp-stashed-servers.json";
const BACKUP_DIR = "mcp-backups";
const MAX_BACKUPS = 30;

export interface StashedMcpEntry {
  readonly id: string;
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly configPath: string;
  readonly projectPath: string | null;
  readonly transport: McpConnectorTransport;
  readonly endpointOrCommand: string | null;
  readonly envKeys: string[];
  readonly headerKeys: string[];
  readonly toolNames: string[];
  readonly rawEntry: Record<string, unknown>;
  readonly stashedAt: string;
}

interface StashedMcpFile {
  version: 1;
  entries: StashedMcpEntry[];
}

export interface McpConfigScopeOptions {
  readonly dataDir: string;
  readonly homeDir?: string | undefined;
  readonly projectRoots?: ReadonlyArray<string> | undefined;
  readonly extraClaudeConfigDirs?: ReadonlyArray<string> | undefined;
  readonly extraCodexHomes?: ReadonlyArray<string> | undefined;
  /** Override macOS /Applications scan roots (used in unit tests). */
  readonly appSearchDirs?: ReadonlyArray<string> | undefined;
}

function isTomlConfigPath(filePath: string): boolean {
  return filePath.toLowerCase().endsWith(".toml");
}

export interface DiscoveredSourceDetail {
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly clientLabel: string;
  readonly scope: "user" | "project";
  readonly configPath: string;
  readonly projectPath: string | null;
  readonly transport: McpConnectorTransport;
  readonly endpointOrCommand: string | null;
  readonly enabled: boolean;
  readonly stashed: boolean;
  readonly envKeys: string[];
  readonly headerKeys: string[];
  readonly toolNames: string[];
  readonly sourceOrigin?: "inherited_host_readonly" | undefined;
  readonly readOnlyHost?: boolean | undefined;
}

function isHostReadOnlyInSandbox(configPath: string, sandboxDataDir: string): boolean {
  const env = getSandboxMcpEnv();
  if (!env.isSandbox) return false;
  return !isPathInsideDir(configPath, sandboxDataDir);
}

function applySandboxOverlayToggle(
  sandboxDataDir: string,
  target: McpConnectorSourceTarget,
  resolvedPath: string,
  enabled: boolean,
): { changed: boolean; backupFile: null; overlayApplied: true } {
  const overlay = readSandboxMcpOverlay(sandboxDataDir);
  const key = sandboxMcpOverlayKey({ ...target, configPath: resolvedPath });
  const nextDisabled = !enabled;
  const changed = overlay.disabledKeys[key] !== nextDisabled;
  overlay.disabledKeys[key] = nextDisabled;
  writeSandboxMcpOverlay(sandboxDataDir, overlay);
  return { changed, backupFile: null, overlayApplied: true };
}

function applySandboxOverlayOverride(
  sandboxDataDir: string,
  target: McpConnectorSourceTarget,
  resolvedPath: string,
  patch: Record<string, unknown>,
): { changed: boolean; backupFile: null; overlayApplied: true } {
  const overlay = readSandboxMcpOverlay(sandboxDataDir);
  const key = sandboxMcpOverlayKey({ ...target, configPath: resolvedPath });
  overlay.overrides[key] = { ...overlay.overrides[key], ...patch };
  writeSandboxMcpOverlay(sandboxDataDir, overlay);
  return { changed: true, backupFile: null, overlayApplied: true };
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

function stashFilePath(dataDir: string): string {
  return NodePath.join(dataDir, STASH_FILE);
}

export function readStashedMcpEntries(dataDir: string): StashedMcpEntry[] {
  const filePath = stashFilePath(dataDir);
  try {
    if (!NodeFS.existsSync(filePath)) return [];
    const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as Partial<StashedMcpFile>;
    if (!Array.isArray(parsed.entries)) return [];
    return parsed.entries.filter(
      (entry): entry is StashedMcpEntry =>
        Boolean(entry) &&
        typeof entry.serverName === "string" &&
        typeof entry.configPath === "string" &&
        Boolean(entry.rawEntry) &&
        typeof entry.rawEntry === "object",
    );
  } catch {
    return [];
  }
}

export function writeStashedMcpEntries(dataDir: string, entries: StashedMcpEntry[]): void {
  const filePath = stashFilePath(dataDir);
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  const payload: StashedMcpFile = { version: 1, entries };
  const tmpPath = `${filePath}.${NodeCrypto.randomUUID()}.tmp`;
  NodeFS.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  NodeFS.renameSync(tmpPath, filePath);
}

function stashEntryKey(target: {
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly configPath: string;
  readonly projectPath: string | null;
}): string {
  return `${target.client}::${NodePath.resolve(target.configPath)}::${target.projectPath ?? ""}::${target.serverName}`;
}

export function backupConfigFile(
  dataDir: string,
  filePath: string,
  backedUp: Set<string>,
): string | null {
  const resolved = NodePath.resolve(filePath);
  if (backedUp.has(resolved) || !NodeFS.existsSync(resolved)) return null;
  const dir = NodePath.join(dataDir, BACKUP_DIR);
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const hash = NodeCrypto.createHash("sha256").update(resolved).digest("hex").slice(0, 8);
  const base = NodePath.basename(resolved).replace(/[^a-zA-Z0-9._-]/g, "_");
  const backupPath = NodePath.join(dir, `${stamp}-${hash}-${base}`);
  const content = NodeFS.readFileSync(resolved);
  NodeFS.writeFileSync(backupPath, content, { mode: 0o600 });
  backedUp.add(resolved);

  // Prune older backups beyond MAX_BACKUPS
  try {
    const files = NodeFS.readdirSync(dir)
      .map((name) => ({ name, full: NodePath.join(dir, name) }))
      .toSorted((a, b) => b.name.localeCompare(a.name));
    for (const stale of files.slice(MAX_BACKUPS)) {
      NodeFS.rmSync(stale.full, { force: true });
    }
  } catch {
    // Ignore backup pruning errors
  }
  return backupPath;
}

export function atomicWriteFile(filePath: string, content: string): void {
  const resolved = NodePath.resolve(filePath);
  let mode = 0o600;
  try {
    const stat = NodeFS.statSync(resolved);
    mode = stat.mode & 0o777;
  } catch {
    // Default to 0600 for newly created files
  }
  NodeFS.mkdirSync(NodePath.dirname(resolved), { recursive: true });
  const tmpPath = `${resolved}.${NodeCrypto.randomUUID()}.botvis-tmp`;
  NodeFS.writeFileSync(tmpPath, content, { encoding: "utf8", mode });
  NodeFS.renameSync(tmpPath, resolved);
}

/**
 * Computes the exact allowlist of local MCP config files Botvis scans and may manage.
 * Prevents arbitrary filesystem mutation via HTTP API payloads.
 */
export function collectAllowedMcpConfigPaths(options: McpConfigScopeOptions): Set<string> {
  const sandboxEnv = getSandboxMcpEnv();
  const homeDir = options.homeDir ?? NodeOS.homedir();
  const allowed = new Set<string>();
  const add = (p: string) => allowed.add(NodePath.resolve(p));

  if (sandboxEnv.isSandbox && !sandboxEnv.inheritHostMcp) {
    add(NodePath.join(options.dataDir, "mcp-connectors.json"));
    for (const root of options.projectRoots ?? []) {
      const trimmed = root.trim();
      if (!trimmed || !isPathInsideDir(trimmed, options.dataDir)) continue;
      add(NodePath.join(trimmed, ".mcp.json"));
      add(NodePath.join(trimmed, ".cursor", "mcp.json"));
      add(NodePath.join(trimmed, "opencode.json"));
      add(NodePath.join(trimmed, "opencode.jsonc"));
      add(NodePath.join(trimmed, ".kiro", "settings", "mcp.json"));
    }
    return allowed;
  }

  add(NodePath.join(options.dataDir, "mcp-connectors.json"));
  if (sandboxEnv.isSandbox && sandboxEnv.hostDataDir) {
    add(NodePath.join(sandboxEnv.hostDataDir, "mcp-connectors.json"));
  }

  add(NodePath.join(homeDir, ".claude.json"));
  for (const dir of options.extraClaudeConfigDirs ?? []) {
    if (dir.trim()) add(NodePath.join(dir.trim(), ".claude.json"));
  }
  const addCodexHome = (codexHome: string) => {
    add(NodePath.join(codexHome, "config.toml"));
    for (const pluginMcpPath of discoverCodexPluginMcpFiles(codexHome)) {
      add(pluginMcpPath);
    }
  };
  addCodexHome(NodePath.join(homeDir, ".codex"));
  for (const dir of options.extraCodexHomes ?? []) {
    if (dir.trim()) addCodexHome(dir.trim());
  }
  add(NodePath.join(homeDir, ".cursor", "mcp.json"));
  add(NodePath.join(homeDir, ".gemini", "config", "mcp_config.json"));
  add(NodePath.join(homeDir, ".gemini", "antigravity", "mcp_config.json"));
  add(NodePath.join(homeDir, ".gemini", "settings.json"));
  add(NodePath.join(homeDir, ".config", "opencode", "opencode.json"));
  add(NodePath.join(homeDir, ".config", "opencode", "opencode.jsonc"));
  add(NodePath.join(homeDir, ".kiro", "settings", "mcp.json"));

  for (const root of options.projectRoots ?? []) {
    const trimmed = root.trim();
    if (!trimmed) continue;
    add(NodePath.join(trimmed, ".mcp.json"));
    add(NodePath.join(trimmed, ".cursor", "mcp.json"));
    add(NodePath.join(trimmed, "opencode.json"));
    add(NodePath.join(trimmed, "opencode.jsonc"));
    add(NodePath.join(trimmed, ".kiro", "settings", "mcp.json"));
  }
  return allowed;
}

export function assertAllowedConfigPath(
  configPath: string,
  allowedPaths: ReadonlySet<string>,
): string {
  const resolved = NodePath.resolve(configPath);
  if (!allowedPaths.has(resolved)) {
    throw new ValidationError(`Refusing to modify unrecognized MCP config path: ${configPath}`);
  }
  return resolved;
}

function jsonRootKeyForClient(client: McpConnectorSourceClient): "mcpServers" | "mcp" {
  return client === "opencode" ? "mcp" : "mcpServers";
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

function parseTableHeader(line: string): string[] | null {
  const stripped = stripTomlComment(line).trim();
  if (!stripped.startsWith("[") || !stripped.endsWith("]") || stripped.startsWith("[[")) {
    return null;
  }
  return parseTomlKeySegments(stripped.slice(1, -1).trim());
}

export function findTomlServerHeaderRanges(
  lines: ReadonlyArray<string>,
  serverName: string,
): Array<{ start: number; end: number; isRoot: boolean }> {
  const ranges: Array<{ start: number; end: number; isRoot: boolean }> = [];
  let activeStart: number | null = null;
  let activeIsRoot = false;

  for (let i = 0; i < lines.length; i += 1) {
    const segs = parseTableHeader(lines[i]!);
    if (!segs) continue;

    if (activeStart !== null) {
      ranges.push({ start: activeStart, end: i, isRoot: activeIsRoot });
      activeStart = null;
    }

    if (segs[0] === "mcp_servers" && segs[1] === serverName) {
      activeStart = i;
      activeIsRoot = segs.length === 2;
    }
  }
  if (activeStart !== null) {
    ranges.push({ start: activeStart, end: lines.length, isRoot: activeIsRoot });
  }
  return ranges;
}

export function setCodexTomlServerEnabled(
  raw: string,
  serverName: string,
  enabled: boolean,
): { readonly content: string; readonly changed: boolean } {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/u);
  const ranges = findTomlServerHeaderRanges(lines, serverName);
  const rootRange = ranges.find((r) => r.isRoot);
  if (!rootRange) {
    return { content: raw, changed: false };
  }

  let updatedEnabled = false;
  let removedDisabled = false;
  const nextLines = [...lines];

  for (let i = rootRange.start + 1; i < rootRange.end; i += 1) {
    const line = nextLines[i]!;
    const trimmed = stripTomlComment(line).trim();
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (key === "enabled") {
      nextLines[i] = `enabled = ${enabled ? "true" : "false"}`;
      updatedEnabled = true;
    } else if (key === "disabled") {
      nextLines[i] = `disabled = ${enabled ? "false" : "true"}`;
      removedDisabled = true;
    }
  }

  if (!updatedEnabled && !removedDisabled) {
    nextLines.splice(rootRange.start + 1, 0, `enabled = ${enabled ? "true" : "false"}`);
  }

  const content = nextLines.join(eol);
  return { content, changed: content !== raw };
}

export function deleteCodexTomlServer(
  raw: string,
  serverName: string,
): { readonly content: string; readonly changed: boolean } {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/u);
  const ranges = findTomlServerHeaderRanges(lines, serverName);
  if (ranges.length === 0) {
    return { content: raw, changed: false };
  }

  const removeSet = new Set<number>();
  for (const range of ranges) {
    for (let i = range.start; i < range.end; i += 1) {
      removeSet.add(i);
    }
  }
  const filtered = lines.filter((_, idx) => !removeSet.has(idx));
  // Collapse excessive blank lines created by removal
  const collapsed: string[] = [];
  let blankRun = 0;
  for (const line of filtered) {
    if (line.trim() === "") {
      blankRun += 1;
      if (blankRun <= 2) collapsed.push(line);
    } else {
      blankRun = 0;
      collapsed.push(line);
    }
  }
  const content = `${collapsed.join(eol).replace(/\s+$/u, "")}${eol}`;
  return { content, changed: true };
}

function getCodexTomlServerRawUrl(raw: string, serverName: string): string | null {
  const lines = raw.split(/\r?\n/u);
  const ranges = findTomlServerHeaderRanges(lines, serverName);
  const rootRange = ranges.find((r) => r.isRoot);
  if (!rootRange) return null;
  for (let i = rootRange.start + 1; i < rootRange.end; i += 1) {
    const trimmed = stripTomlComment(lines[i]!).trim();
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (key === "url" || key === "http_url") {
      const val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        return val.slice(1, -1);
      }
    }
  }
  return null;
}

export function setCodexTomlServerUrl(
  raw: string,
  serverName: string,
  newUrl: string,
): { readonly content: string; readonly changed: boolean } {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/u);
  const ranges = findTomlServerHeaderRanges(lines, serverName);
  const rootRange = ranges.find((r) => r.isRoot);
  if (!rootRange) return { content: raw, changed: false };
  const nextLines = [...lines];
  let updated = false;
  for (let i = rootRange.start + 1; i < rootRange.end; i += 1) {
    const trimmed = stripTomlComment(nextLines[i]!).trim();
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (key === "url" || key === "http_url") {
      nextLines[i] = `${key} = ${JSON.stringify(newUrl)}`;
      updated = true;
      break;
    }
  }
  if (!updated) return { content: raw, changed: false };
  const content = nextLines.join(eol);
  return { content, changed: content !== raw };
}

export function readJsonDoc(filePath: string): Record<string, unknown> {
  const raw = NodeFS.readFileSync(filePath, "utf8");
  const parsed = JSON.parse(stripJsonCommentsAndTrailingCommas(raw)) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ValidationError(`Invalid JSON object in ${filePath}`);
  }
  return parsed as Record<string, unknown>;
}

export function getJsonServersMap(
  doc: Record<string, unknown>,
  client: McpConnectorSourceClient,
  projectPath: string | null,
  createIfMissing = false,
): Record<string, unknown> | null {
  if (client === "claude" && projectPath !== null) {
    const projects =
      doc.projects && typeof doc.projects === "object" && !Array.isArray(doc.projects)
        ? (doc.projects as Record<string, unknown>)
        : null;
    if (!projects) return null;
    const projCfg = projects[projectPath];
    if (!projCfg || typeof projCfg !== "object" || Array.isArray(projCfg)) return null;
    const projRec = projCfg as Record<string, unknown>;
    if (
      !projRec.mcpServers ||
      typeof projRec.mcpServers !== "object" ||
      Array.isArray(projRec.mcpServers)
    ) {
      if (!createIfMissing) return null;
      projRec.mcpServers = {};
    }
    return projRec.mcpServers as Record<string, unknown>;
  }

  const rootKey = jsonRootKeyForClient(client);
  if (!doc[rootKey] || typeof doc[rootKey] !== "object" || Array.isArray(doc[rootKey])) {
    if (!createIfMissing) return null;
    doc[rootKey] = {};
  }
  return doc[rootKey] as Record<string, unknown>;
}

function summarizeRawJsonEntry(rawEntry: Record<string, unknown>): {
  transport: McpConnectorTransport;
  endpointOrCommand: string | null;
  envKeys: string[];
  headerKeys: string[];
  toolNames: string[];
} {
  const rawUrl =
    typeof rawEntry.url === "string"
      ? rawEntry.url
      : typeof rawEntry.httpUrl === "string"
        ? rawEntry.httpUrl
        : typeof rawEntry.serverUrl === "string"
          ? rawEntry.serverUrl
          : null;
  let command: string | null = null;
  let args: string[] = [];
  if (typeof rawEntry.command === "string") {
    command = rawEntry.command;
    if (Array.isArray(rawEntry.args)) {
      args = rawEntry.args.filter((a): a is string => typeof a === "string");
    }
  } else if (Array.isArray(rawEntry.command) && rawEntry.command.length > 0) {
    const list = rawEntry.command.filter((a): a is string => typeof a === "string");
    command = list[0] ?? null;
    args = list.slice(1);
  }
  const typeHint = typeof rawEntry.type === "string" ? rawEntry.type.trim().toLowerCase() : "";
  const transport: McpConnectorTransport = rawUrl
    ? typeHint === "sse"
      ? "sse"
      : typeHint === "streamable-http" || typeHint === "streamable_http"
        ? "streamable_http"
        : "http"
    : "stdio";
  const envObj =
    rawEntry.env && typeof rawEntry.env === "object" && !Array.isArray(rawEntry.env)
      ? (rawEntry.env as Record<string, unknown>)
      : rawEntry.environment &&
          typeof rawEntry.environment === "object" &&
          !Array.isArray(rawEntry.environment)
        ? (rawEntry.environment as Record<string, unknown>)
        : null;
  const headersObj =
    rawEntry.headers && typeof rawEntry.headers === "object" && !Array.isArray(rawEntry.headers)
      ? (rawEntry.headers as Record<string, unknown>)
      : null;
  const toolNames = Array.isArray(rawEntry.enabledTools)
    ? rawEntry.enabledTools.filter((item): item is string => typeof item === "string")
    : [];
  return {
    transport,
    endpointOrCommand: rawUrl ? sanitizeEndpointUrl(rawUrl) : sanitizeCommandLine(command, args),
    envKeys: envObj ? Object.keys(envObj).toSorted() : [],
    headerKeys: headersObj ? Object.keys(headersObj).toSorted() : [],
    toolNames: [...new Set(toolNames)].toSorted(),
  };
}

function applyToggleSource(
  target: McpConnectorSourceTarget,
  enabled: boolean,
  options: McpConfigScopeOptions,
  allowedPaths: ReadonlySet<string>,
  backedUp: Set<string>,
): { changed: boolean; backupFile: string | null; overlayApplied?: boolean } {
  const resolved = assertAllowedConfigPath(target.configPath, allowedPaths);

  if (isHostReadOnlyInSandbox(resolved, options.dataDir)) {
    return applySandboxOverlayToggle(options.dataDir, target, resolved, enabled);
  }

  if (target.client === "codex" && isTomlConfigPath(resolved)) {
    if (!NodeFS.existsSync(resolved)) return { changed: false, backupFile: null };
    const raw = NodeFS.readFileSync(resolved, "utf8");
    const result = setCodexTomlServerEnabled(raw, target.serverName, enabled);
    if (!result.changed) return { changed: false, backupFile: null };
    const backupFile = backupConfigFile(options.dataDir, resolved, backedUp);
    atomicWriteFile(resolved, result.content);
    return { changed: true, backupFile };
  }

  // Claude Code does not honor `disabled: true` across ~/.claude.json and .mcp.json.
  // Stash the exact raw entry in Botvis (0600) so disabling actually stops Claude from connecting
  // and re-enabling restores the exact entry losslessly.
  if (target.client === "claude") {
    const key = stashEntryKey({ ...target, configPath: resolved });
    const stashed = readStashedMcpEntries(options.dataDir);
    if (!enabled) {
      if (!NodeFS.existsSync(resolved)) return { changed: false, backupFile: null };
      const doc = readJsonDoc(resolved);
      const map = getJsonServersMap(doc, target.client, target.projectPath, false);
      if (!map || !(target.serverName in map)) {
        return { changed: false, backupFile: null };
      }
      const rawEntry = map[target.serverName];
      if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
        return { changed: false, backupFile: null };
      }
      const summary = summarizeRawJsonEntry(rawEntry as Record<string, unknown>);
      const nextStashed = stashed.filter((entry) => stashEntryKey(entry) !== key);
      nextStashed.push({
        id: NodeCrypto.randomUUID(),
        serverName: target.serverName,
        client: target.client,
        configPath: resolved,
        projectPath: target.projectPath,
        transport: summary.transport,
        endpointOrCommand: summary.endpointOrCommand,
        envKeys: summary.envKeys,
        headerKeys: summary.headerKeys,
        toolNames: summary.toolNames,
        rawEntry: rawEntry as Record<string, unknown>,
        stashedAt: new Date().toISOString(),
      });
      const backupFile = backupConfigFile(options.dataDir, resolved, backedUp);
      delete map[target.serverName];
      writeStashedMcpEntries(options.dataDir, nextStashed);
      atomicWriteFile(resolved, `${JSON.stringify(doc, null, 2)}\n`);
      return { changed: true, backupFile };
    }

    // Re-enable: restore from stash into config file
    const match = stashed.find((entry) => stashEntryKey(entry) === key);
    if (!match) return { changed: false, backupFile: null };
    const doc = NodeFS.existsSync(resolved) ? readJsonDoc(resolved) : {};
    const map = getJsonServersMap(doc, target.client, target.projectPath, true);
    if (!map) return { changed: false, backupFile: null };
    const backupFile = backupConfigFile(options.dataDir, resolved, backedUp);
    map[target.serverName] = match.rawEntry;
    atomicWriteFile(resolved, `${JSON.stringify(doc, null, 2)}\n`);
    writeStashedMcpEntries(
      options.dataDir,
      stashed.filter((entry) => stashEntryKey(entry) !== key),
    );
    return { changed: true, backupFile };
  }

  // Other JSON/JSONC clients: OpenCode and Codex plugin .mcp.json use `enabled: boolean`;
  // Cursor/Antigravity/Gemini/Kiro use `disabled: boolean`.
  if (!NodeFS.existsSync(resolved)) return { changed: false, backupFile: null };
  const doc = readJsonDoc(resolved);
  const map = getJsonServersMap(doc, target.client, target.projectPath, false);
  if (!map || !(target.serverName in map)) return { changed: false, backupFile: null };
  const entry = map[target.serverName];
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return { changed: false, backupFile: null };
  }
  const rec = entry as Record<string, unknown>;
  let changed = false;
  if (target.client === "opencode" || target.client === "codex") {
    if (rec.enabled !== enabled) {
      rec.enabled = enabled;
      changed = true;
    }
    if ("disabled" in rec) {
      delete rec.disabled;
      changed = true;
    }
  } else {
    const nextDisabled = !enabled;
    if (rec.disabled !== nextDisabled) {
      rec.disabled = nextDisabled;
      changed = true;
    }
    if ("enabled" in rec && rec.enabled !== enabled) {
      delete rec.enabled;
      changed = true;
    }
  }
  if (!changed) return { changed: false, backupFile: null };
  const backupFile = backupConfigFile(options.dataDir, resolved, backedUp);
  atomicWriteFile(resolved, `${JSON.stringify(doc, null, 2)}\n`);
  return { changed: true, backupFile };
}

function applyDeleteSource(
  target: McpConnectorSourceTarget,
  options: McpConfigScopeOptions,
  allowedPaths: ReadonlySet<string>,
  backedUp: Set<string>,
): { changed: boolean; backupFile: string | null; overlayApplied?: boolean } {
  const resolved = assertAllowedConfigPath(target.configPath, allowedPaths);
  if (isHostReadOnlyInSandbox(resolved, options.dataDir)) {
    return applySandboxOverlayToggle(options.dataDir, target, resolved, false);
  }
  let changed = false;
  let backupFile: string | null = null;

  // Also clear any stashed record for this exact target
  const key = stashEntryKey({ ...target, configPath: resolved });
  const stashed = readStashedMcpEntries(options.dataDir);
  const nextStashed = stashed.filter((entry) => stashEntryKey(entry) !== key);
  if (nextStashed.length !== stashed.length) {
    writeStashedMcpEntries(options.dataDir, nextStashed);
    changed = true;
  }

  if (target.client === "codex" && isTomlConfigPath(resolved)) {
    if (NodeFS.existsSync(resolved)) {
      const raw = NodeFS.readFileSync(resolved, "utf8");
      const result = deleteCodexTomlServer(raw, target.serverName);
      if (result.changed) {
        backupFile = backupConfigFile(options.dataDir, resolved, backedUp);
        atomicWriteFile(resolved, result.content);
        changed = true;
      }
    }
    return { changed, backupFile };
  }

  if (NodeFS.existsSync(resolved)) {
    const doc = readJsonDoc(resolved);
    const map = getJsonServersMap(doc, target.client, target.projectPath, false);
    if (map && target.serverName in map) {
      backupFile = backupConfigFile(options.dataDir, resolved, backedUp);
      delete map[target.serverName];
      atomicWriteFile(resolved, `${JSON.stringify(doc, null, 2)}\n`);
      changed = true;
    }
  }
  return { changed, backupFile };
}

function readRawEndpointForUnify(
  target: {
    readonly serverName: string;
    readonly client: McpConnectorSourceClient;
    readonly configPath: string;
    readonly projectPath: string | null;
  },
  dataDir: string,
): { url: string | null; command: string | null; args: string[] | null } | null {
  const resolved = NodePath.resolve(target.configPath);
  if (target.client === "codex" && isTomlConfigPath(resolved)) {
    if (!NodeFS.existsSync(resolved)) return null;
    const raw = NodeFS.readFileSync(resolved, "utf8");
    const url = getCodexTomlServerRawUrl(raw, target.serverName);
    return url ? { url, command: null, args: null } : null;
  }

  if (NodeFS.existsSync(resolved)) {
    const doc = readJsonDoc(resolved);
    const map = getJsonServersMap(doc, target.client, target.projectPath, false);
    const entry = map?.[target.serverName];
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      const url =
        typeof rec.url === "string"
          ? rec.url
          : typeof rec.httpUrl === "string"
            ? rec.httpUrl
            : typeof rec.serverUrl === "string"
              ? rec.serverUrl
              : null;
      const command = typeof rec.command === "string" ? rec.command : null;
      const args = Array.isArray(rec.args)
        ? rec.args.filter((a): a is string => typeof a === "string")
        : null;
      return { url, command, args };
    }
  }

  const key = stashEntryKey({ ...target, configPath: resolved });
  const match = readStashedMcpEntries(dataDir).find((e) => stashEntryKey(e) === key);
  if (!match) return null;
  const rec = match.rawEntry;
  const url =
    typeof rec.url === "string"
      ? rec.url
      : typeof rec.httpUrl === "string"
        ? rec.httpUrl
        : typeof rec.serverUrl === "string"
          ? rec.serverUrl
          : null;
  const command = typeof rec.command === "string" ? rec.command : null;
  const args = Array.isArray(rec.args)
    ? rec.args.filter((a): a is string => typeof a === "string")
    : null;
  return { url, command, args };
}

function applyUnifyEndpoint(
  op: Extract<McpOrganizeOperation, { op: "unify_endpoint" }>,
  options: McpConfigScopeOptions,
  allowedPaths: ReadonlySet<string>,
  backedUp: Set<string>,
): { changed: boolean; backupFile: string | null; overlayApplied?: boolean } {
  const sourcePath = assertAllowedConfigPath(op.sourceConfigPath, allowedPaths);
  const targetPath = assertAllowedConfigPath(op.targetConfigPath, allowedPaths);
  if (isHostReadOnlyInSandbox(targetPath, options.dataDir)) {
    const canonical = readRawEndpointForUnify(
      {
        serverName: op.serverName,
        client: op.sourceClient,
        configPath: sourcePath,
        projectPath: op.sourceProjectPath,
      },
      options.dataDir,
    );
    return applySandboxOverlayOverride(
      options.dataDir,
      {
        serverName: op.serverName,
        client: op.targetClient,
        configPath: targetPath,
        projectPath: op.targetProjectPath,
      },
      targetPath,
      { unifiedFrom: sourcePath, endpoint: canonical },
    );
  }

  const canonical = readRawEndpointForUnify(
    {
      serverName: op.serverName,
      client: op.sourceClient,
      configPath: sourcePath,
      projectPath: op.sourceProjectPath,
    },
    options.dataDir,
  );
  if (!canonical) {
    throw new ValidationError(
      `Canonical config for "${op.serverName}" was not found in ${op.sourceConfigPath}`,
    );
  }

  if (op.targetClient === "codex" && isTomlConfigPath(targetPath)) {
    if (!canonical.url) {
      throw new ValidationError(
        `Cannot unify non-URL endpoint for Codex server "${op.serverName}" automatically`,
      );
    }
    const raw = NodeFS.readFileSync(targetPath, "utf8");
    const result = setCodexTomlServerUrl(raw, op.serverName, canonical.url);
    if (!result.changed) return { changed: false, backupFile: null };
    const backupFile = backupConfigFile(options.dataDir, targetPath, backedUp);
    atomicWriteFile(targetPath, result.content);
    return { changed: true, backupFile };
  }

  const doc = NodeFS.existsSync(targetPath) ? readJsonDoc(targetPath) : null;
  const map = doc ? getJsonServersMap(doc, op.targetClient, op.targetProjectPath, false) : null;
  const existing = map?.[op.serverName];

  const updateRec = (rec: Record<string, unknown>): boolean => {
    if (canonical.url) {
      const urlKey =
        typeof rec.httpUrl === "string"
          ? "httpUrl"
          : typeof rec.serverUrl === "string"
            ? "serverUrl"
            : "url";
      if (rec[urlKey] === canonical.url) return false;
      rec[urlKey] = canonical.url;
      return true;
    }
    if (canonical.command) {
      if (Array.isArray(rec.command)) {
        const nextCmd = [canonical.command, ...(canonical.args ?? [])];
        if (JSON.stringify(rec.command) === JSON.stringify(nextCmd)) return false;
        rec.command = nextCmd;
        return true;
      }
      let changed = false;
      if (rec.command !== canonical.command) {
        rec.command = canonical.command;
        changed = true;
      }
      if (canonical.args && JSON.stringify(rec.args ?? []) !== JSON.stringify(canonical.args)) {
        rec.args = canonical.args;
        changed = true;
      }
      return changed;
    }
    return false;
  };

  if (existing && typeof existing === "object" && !Array.isArray(existing) && doc) {
    if (!updateRec(existing as Record<string, unknown>)) {
      return { changed: false, backupFile: null };
    }
    const backupFile = backupConfigFile(options.dataDir, targetPath, backedUp);
    atomicWriteFile(targetPath, `${JSON.stringify(doc, null, 2)}\n`);
    return { changed: true, backupFile };
  }

  // Update stashed entry if present
  const key = stashEntryKey({
    serverName: op.serverName,
    client: op.targetClient,
    configPath: targetPath,
    projectPath: op.targetProjectPath,
  });
  const stashed = readStashedMcpEntries(options.dataDir);
  const idx = stashed.findIndex((e) => stashEntryKey(e) === key);
  if (idx < 0) return { changed: false, backupFile: null };
  const entry = stashed[idx]!;
  const clone = { ...entry.rawEntry };
  if (!updateRec(clone)) return { changed: false, backupFile: null };
  const summary = summarizeRawJsonEntry(clone);
  const next = [...stashed];
  next[idx] = {
    ...entry,
    rawEntry: clone,
    transport: summary.transport,
    endpointOrCommand: summary.endpointOrCommand,
  };
  writeStashedMcpEntries(options.dataDir, next);
  return { changed: true, backupFile: null };
}

export function toggleMcpConnectorSources(
  options: McpConfigScopeOptions,
  sources: ReadonlyArray<McpConnectorSourceTarget>,
  enabled: boolean,
): McpConnectorSourceActionResult & { readonly note?: string } {
  const allowedPaths = collectAllowedMcpConfigPaths(options);
  const backedUp = new Set<string>();
  const backupFiles: string[] = [];
  const errors: Array<{ target: string; message: string }> = [];
  let modifiedCount = 0;
  let skippedCount = 0;
  let overlayAppliedCount = 0;

  for (const target of sources) {
    try {
      const res = applyToggleSource(target, enabled, options, allowedPaths, backedUp);
      if (res.changed) modifiedCount += 1;
      else skippedCount += 1;
      if (res.overlayApplied) overlayAppliedCount += 1;
      if (res.backupFile) backupFiles.push(res.backupFile);
    } catch (err) {
      errors.push({
        target: `${target.client}:${target.serverName}`,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    ok: errors.length === 0,
    modifiedCount,
    skippedCount,
    backupFiles,
    errors,
    ...(overlayAppliedCount > 0
      ? {
          note: "Applied via sandbox MCP overlay; host configuration files were left untouched.",
        }
      : {}),
  };
}

export function deleteMcpConnectorSources(
  options: McpConfigScopeOptions,
  sources: ReadonlyArray<McpConnectorSourceTarget>,
): McpConnectorSourceActionResult & { readonly note?: string } {
  const allowedPaths = collectAllowedMcpConfigPaths(options);
  const backedUp = new Set<string>();
  const backupFiles: string[] = [];
  const errors: Array<{ target: string; message: string }> = [];
  let modifiedCount = 0;
  let skippedCount = 0;
  let overlayAppliedCount = 0;

  for (const target of sources) {
    try {
      const res = applyDeleteSource(target, options, allowedPaths, backedUp);
      if (res.changed) modifiedCount += 1;
      else skippedCount += 1;
      if (res.overlayApplied) overlayAppliedCount += 1;
      if (res.backupFile) backupFiles.push(res.backupFile);
    } catch (err) {
      errors.push({
        target: `${target.client}:${target.serverName}`,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    ok: errors.length === 0,
    modifiedCount,
    skippedCount,
    backupFiles,
    errors,
    ...(overlayAppliedCount > 0
      ? {
          note: "Applied via sandbox MCP overlay; host configuration files were left untouched.",
        }
      : {}),
  };
}

function normalizeServerNameForDedup(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[-_.\s]+/g, "");
}

function normalizeEndpointForDedup(endpoint: string | null | undefined): string {
  const trimmed = (endpoint ?? "").trim();
  if (!trimmed) return "";
  return trimmed.toLowerCase().replace(/\/+$/u, "").replace(/\s+/gu, " ");
}

function readAllSourceDetails(options: McpConfigScopeOptions): DiscoveredSourceDetail[] {
  const sandboxEnv = getSandboxMcpEnv();
  const skipHostConfigs = sandboxEnv.isSandbox && !sandboxEnv.inheritHostMcp;
  const overlay = sandboxEnv.isSandbox ? readSandboxMcpOverlay(options.dataDir) : null;
  const homeDir = options.homeDir ?? NodeOS.homedir();
  const details: DiscoveredSourceDetail[] = [];
  const seenKeys = new Set<string>();

  const pushDetail = (d: DiscoveredSourceDetail) => {
    const resolvedConfigPath = NodePath.resolve(d.configPath);
    const key = `${d.client}::${resolvedConfigPath}::${d.projectPath ?? ""}::${d.serverName}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    const isInheritedHost =
      sandboxEnv.isSandbox && !isPathInsideDir(resolvedConfigPath, options.dataDir);
    const ovKey = sandboxMcpOverlayKey({
      serverName: d.serverName,
      client: d.client,
      configPath: resolvedConfigPath,
      projectPath: d.projectPath,
    });
    const enabled =
      isInheritedHost && overlay && Object.hasOwn(overlay.disabledKeys, ovKey)
        ? !overlay.disabledKeys[ovKey]
        : d.enabled;
    details.push({
      ...d,
      enabled,
      configPath: resolvedConfigPath,
      ...(isInheritedHost
        ? { sourceOrigin: "inherited_host_readonly" as const, readOnlyHost: true }
        : {}),
    });
  };

  const scanJson = (
    filePath: string,
    client: McpConnectorSourceClient,
    scope: "user" | "project",
    rootKey: "mcpServers" | "mcp",
    projectPath: string | null = null,
    alsoProjects = false,
  ) => {
    const resolved = NodePath.resolve(filePath);
    if (!NodeFS.existsSync(resolved)) return;
    let doc: Record<string, unknown>;
    try {
      doc = readJsonDoc(resolved);
    } catch {
      return;
    }
    const readMap = (
      mapObj: unknown,
      entryScope: "user" | "project",
      entryProject: string | null,
    ) => {
      if (!mapObj || typeof mapObj !== "object" || Array.isArray(mapObj)) return;
      for (const [name, entry] of Object.entries(mapObj as Record<string, unknown>)) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const rec = entry as Record<string, unknown>;
        const summary = summarizeRawJsonEntry(rec);
        const enabled =
          typeof rec.disabled === "boolean"
            ? !rec.disabled
            : typeof rec.enabled === "boolean"
              ? rec.enabled
              : true;
        pushDetail({
          serverName: name,
          client,
          clientLabel: CLIENT_LABELS[client],
          scope: entryScope,
          configPath: resolved,
          projectPath: entryProject,
          transport: summary.transport,
          endpointOrCommand: summary.endpointOrCommand,
          enabled,
          stashed: false,
          envKeys: summary.envKeys,
          headerKeys: summary.headerKeys,
          toolNames: summary.toolNames,
        });
      }
    };
    readMap(doc[rootKey], scope, projectPath);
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

  const scanToml = (filePath: string) => {
    const resolved = NodePath.resolve(filePath);
    if (!NodeFS.existsSync(resolved)) return;
    try {
      const raw = NodeFS.readFileSync(resolved, "utf8");
      for (const srv of parseCodexMcpServersFromToml(raw)) {
        pushDetail({
          serverName: srv.name,
          client: "codex",
          clientLabel: CLIENT_LABELS.codex,
          scope: "user",
          configPath: resolved,
          projectPath: null,
          transport: srv.transport,
          endpointOrCommand: srv.endpointOrCommand,
          enabled: srv.enabled,
          stashed: false,
          envKeys: srv.envKeys,
          headerKeys: srv.headerKeys,
          toolNames: srv.toolNames,
        });
      }
    } catch {
      // Ignore unreadable config.toml
    }
  };

  if (!skipHostConfigs) {
    scanJson(NodePath.join(homeDir, ".claude.json"), "claude", "user", "mcpServers", null, true);
    for (const dir of options.extraClaudeConfigDirs ?? []) {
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
    const scanCodexHome = (codexHome: string) => {
      scanToml(NodePath.join(codexHome, "config.toml"));
      for (const pluginMcpPath of discoverCodexPluginMcpFiles(codexHome)) {
        scanJson(pluginMcpPath, "codex", "user", "mcpServers");
      }
    };
    scanCodexHome(NodePath.join(homeDir, ".codex"));
    for (const dir of options.extraCodexHomes ?? []) {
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
  }

  for (const root of new Set((options.projectRoots ?? []).map((r) => r.trim()).filter(Boolean))) {
    if (skipHostConfigs && !isPathInsideDir(root, options.dataDir)) continue;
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

  // Merge stashed entries so they participate in dedup/drift inspection as disabled entries
  for (const st of readStashedMcpEntries(options.dataDir)) {
    pushDetail({
      serverName: st.serverName,
      client: st.client,
      clientLabel: CLIENT_LABELS[st.client],
      scope: st.projectPath ? "project" : "user",
      configPath: st.configPath,
      projectPath: st.projectPath,
      transport: st.transport,
      endpointOrCommand: st.endpointOrCommand,
      enabled: false,
      stashed: true,
      envKeys: st.envKeys,
      headerKeys: st.headerKeys,
      toolNames: st.toolNames,
    });
  }

  return details;
}

function toDuplicateEntry(
  d: DiscoveredSourceDetail,
  recommendedKeep = false,
  reason?: string,
): McpDuplicateEntry {
  return {
    entryKey: `${d.client}::${d.configPath}::${d.projectPath ?? ""}::${d.serverName}`,
    serverName: d.serverName,
    client: d.client,
    clientLabel: d.clientLabel,
    scope: d.scope,
    configPath: d.configPath,
    projectPath: d.projectPath,
    transport: d.transport,
    endpointOrCommand: d.endpointOrCommand,
    enabled: d.enabled,
    ...(d.stashed ? { stashed: true } : {}),
    ...(recommendedKeep ? { recommendedKeep: true } : {}),
    ...(reason ? { reason } : {}),
  };
}

export function buildMcpConnectorsOrganizePlan(
  options: McpConfigScopeOptions,
): McpConnectorsOrganizePlan {
  const details = readAllSourceDetails(options);
  const groups: McpDuplicateGroup[] = [];

  // 1. Same-file alias duplicates (e.g. `computer-use` & `computer_use` in ~/.codex/config.toml)
  const byFileAndNormName = new Map<string, DiscoveredSourceDetail[]>();
  for (const d of details) {
    const norm = normalizeServerNameForDedup(d.serverName);
    if (!norm) continue;
    const key = `${d.configPath}::${d.projectPath ?? ""}::${norm}`;
    const list = byFileAndNormName.get(key) ?? [];
    list.push(d);
    byFileAndNormName.set(key, list);
  }

  const reportedSameFilePairs = new Set<string>();
  for (const [, list] of byFileAndNormName) {
    if (list.length < 2) continue;
    // Prefer enabled > hyphenated > lexicographically first
    const ranked = [...list].toSorted((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      const aHyphen = a.serverName.includes("-") ? 0 : 1;
      const bHyphen = b.serverName.includes("-") ? 0 : 1;
      if (aHyphen !== bHyphen) return aHyphen - bHyphen;
      return a.serverName.localeCompare(b.serverName);
    });
    const first = ranked[0]!;
    const names = ranked.map((r) => r.serverName);
    for (const item of ranked) {
      reportedSameFilePairs.add(
        `${item.configPath}::${item.projectPath ?? ""}::${item.serverName}`,
      );
    }
    groups.push({
      id: `same_file_alias:${first.client}:${first.configPath}:${normalizeServerNameForDedup(first.serverName)}`,
      kind: "same_file_alias",
      titleEn: `Duplicate alias in ${first.clientLabel}: ${names.join(" / ")}`,
      titleZh: `${first.clientLabel} 同一配置内存在重名别名：${names.join(" / ")}`,
      summaryEn: `Keep "${first.serverName}" and disable or remove the duplicate alias in ${NodePath.basename(first.configPath)}.`,
      summaryZh: `建议保留「${first.serverName}」，禁用或移除 ${NodePath.basename(first.configPath)} 中的重复别名。`,
      severity: "actionable",
      entries: ranked.map((item, idx) =>
        toDuplicateEntry(item, idx === 0, idx === 0 ? "recommended_keep" : "duplicate_alias"),
      ),
    });
  }

  // 2. Same-file identical endpoint under different names
  const byFileAndEndpoint = new Map<string, DiscoveredSourceDetail[]>();
  for (const d of details) {
    const ep = normalizeEndpointForDedup(d.endpointOrCommand);
    if (!ep) continue;
    const key = `${d.configPath}::${d.projectPath ?? ""}::${ep}`;
    const list = byFileAndEndpoint.get(key) ?? [];
    list.push(d);
    byFileAndEndpoint.set(key, list);
  }

  for (const [epKey, list] of byFileAndEndpoint) {
    if (list.length < 2) continue;
    const allAlreadyReported = list.every((item) =>
      reportedSameFilePairs.has(
        `${item.configPath}::${item.projectPath ?? ""}::${item.serverName}`,
      ),
    );
    if (allAlreadyReported) continue;
    const ranked = [...list].toSorted((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.serverName.localeCompare(b.serverName);
    });
    const first = ranked[0]!;
    groups.push({
      id: `same_file_endpoint:${NodeCrypto.createHash("sha1").update(epKey).digest("hex").slice(0, 10)}`,
      kind: "same_file_endpoint",
      titleEn: `Duplicate endpoint in ${first.clientLabel}: ${ranked.map((r) => r.serverName).join(" / ")}`,
      titleZh: `${first.clientLabel} 存在指向同一地址的重复配置：${ranked.map((r) => r.serverName).join(" / ")}`,
      summaryEn: `Multiple entries point to ${first.endpointOrCommand}. Keep one and clean up the rest.`,
      summaryZh: `多个条目指向同一个入口地址（${first.endpointOrCommand}），建议仅保留一个。`,
      severity: "actionable",
      entries: ranked.map((item, idx) =>
        toDuplicateEntry(item, idx === 0, idx === 0 ? "recommended_keep" : "same_endpoint"),
      ),
    });
  }

  // 3. Legacy Antigravity config duplicate (~/.gemini/antigravity/mcp_config.json vs ~/.gemini/config/mcp_config.json)
  const homeDir = options.homeDir ?? NodeOS.homedir();
  const modernAntigravity = NodePath.resolve(
    NodePath.join(homeDir, ".gemini", "config", "mcp_config.json"),
  );
  const legacyAntigravity = NodePath.resolve(
    NodePath.join(homeDir, ".gemini", "antigravity", "mcp_config.json"),
  );
  const agByName = new Map<string, DiscoveredSourceDetail[]>();
  for (const d of details) {
    if (d.configPath === modernAntigravity || d.configPath === legacyAntigravity) {
      const list = agByName.get(d.serverName) ?? [];
      list.push(d);
      agByName.set(d.serverName, list);
    }
  }
  for (const [name, list] of agByName) {
    const hasModern = list.some((d) => d.configPath === modernAntigravity);
    const hasLegacy = list.some((d) => d.configPath === legacyAntigravity);
    if (hasModern && hasLegacy) {
      const ranked = [...list].toSorted((a, b) =>
        a.configPath === modernAntigravity ? -1 : b.configPath === modernAntigravity ? 1 : 0,
      );
      groups.push({
        id: `legacy_antigravity:${name}`,
        kind: "legacy_config_duplicate",
        titleEn: `Duplicate Antigravity config: ${name}`,
        titleZh: `Antigravity 新旧配置文件重复：${name}`,
        summaryEn:
          "Keep ~/.gemini/config/mcp_config.json and remove the legacy ~/.gemini/antigravity/mcp_config.json entry.",
        summaryZh:
          "建议保留 ~/.gemini/config/mcp_config.json，清理旧路径 ~/.gemini/antigravity/mcp_config.json 中的重复条目。",
        severity: "actionable",
        entries: ranked.map((item) =>
          toDuplicateEntry(
            item,
            item.configPath === modernAntigravity,
            item.configPath === modernAntigravity ? "recommended_keep" : "legacy_path",
          ),
        ),
      });
    }
  }

  // 4. Cross-client config drift (same normalized name with different endpoints/commands)
  // and 5. Cross-client shared summary (identical across >=2 clients)
  const byNormName = new Map<string, DiscoveredSourceDetail[]>();
  for (const d of details) {
    const norm = normalizeServerNameForDedup(d.serverName);
    if (!norm) continue;
    const list = byNormName.get(norm) ?? [];
    list.push(d);
    byNormName.set(norm, list);
  }

  for (const [norm, list] of byNormName) {
    const uniqueClients = new Set(list.map((d) => `${d.client}:${d.projectPath ?? ""}`));
    if (uniqueClients.size < 2) continue;

    const endpoints = new Map<string, number>();
    for (const d of list) {
      const ep = normalizeEndpointForDedup(d.endpointOrCommand);
      if (!ep) continue;
      endpoints.set(ep, (endpoints.get(ep) ?? 0) + 1);
    }

    const displayName = list[0]!.serverName;
    if (endpoints.size >= 2) {
      // Sort most common endpoint first as suggested canonical
      const bestEndpoint = [...endpoints.entries()].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? "";
      groups.push({
        id: `config_drift:${norm}`,
        kind: "config_drift",
        titleEn: `Config drift across clients: ${displayName}`,
        titleZh: `跨客户端配置不一致：${displayName}`,
        summaryEn: `${endpoints.size} different endpoints/commands detected across ${uniqueClients.size} client configs.`,
        summaryZh: `在 ${uniqueClients.size} 个客户端配置中检测到 ${endpoints.size} 个不同的地址或启动命令，可一键统一。`,
        severity: "warning",
        entries: list.map((item) =>
          toDuplicateEntry(
            item,
            normalizeEndpointForDedup(item.endpointOrCommand) === bestEndpoint,
          ),
        ),
      });
    } else {
      groups.push({
        id: `cross_client_shared:${norm}`,
        kind: "cross_client_shared",
        titleEn: `Shared across ${uniqueClients.size} clients: ${displayName}`,
        titleZh: `已在 ${uniqueClients.size} 个客户端重复配置：${displayName}`,
        summaryEn:
          "Same configuration exists in multiple CLI clients (normal if you use all of them). Disable or remove unused copies if desired.",
        summaryZh:
          "多个 CLI 客户端均配置了同一服务（若你同时使用多个客户端属于正常情况）；可按需禁用或清理多余副本。",
        severity: "info",
        entries: list.map((item) => toDuplicateEntry(item, false)),
      });
    }
  }

  const order = { actionable: 0, warning: 1, info: 2 } as const;
  groups.sort((a, b) => order[a.severity] - order[b.severity] || a.id.localeCompare(b.id));

  const repairIssues = detectMcpConfigRepairIssues(options);
  const autoFixableCount = repairIssues.filter((issue) => issue.autoFixable).length;

  return {
    scannedAt: new Date().toISOString(),
    actionableCount: groups.filter((g) => g.severity === "actionable").length,
    driftCount: groups.filter((g) => g.severity === "warning").length,
    sharedCount: groups.filter((g) => g.severity === "info").length,
    groups,
    repairIssueCount: repairIssues.length,
    autoFixableCount,
    repairIssues,
  };
}

function applyRepairPath(
  op: Extract<McpOrganizeOperation, { op: "repair_path" }>,
  options: McpConfigScopeOptions,
  allowedPaths: ReadonlySet<string>,
  backedUp: Set<string>,
): { changed: boolean; backupFile: string | null; overlayApplied?: boolean } {
  const resolved = assertAllowedConfigPath(op.configPath, allowedPaths);
  if (isHostReadOnlyInSandbox(resolved, options.dataDir)) {
    return applySandboxOverlayOverride(
      options.dataDir,
      {
        serverName: op.serverName,
        client: op.client,
        configPath: resolved,
        projectPath: op.projectPath,
      },
      resolved,
      {
        repairedCommand: op.newCommand.trim(),
        ...(op.newCwd ? { repairedCwd: op.newCwd } : {}),
        ...(op.envUpdates ? { envUpdates: op.envUpdates } : {}),
      },
    );
  }
  const newCommand = op.newCommand.trim();
  if (!newCommand) {
    throw new ValidationError(`Missing replacement command for "${op.serverName}"`);
  }
  const homeDir = options.homeDir ?? NodeOS.homedir();
  const expandedCmd = newCommand.startsWith("~/")
    ? NodePath.join(homeDir, newCommand.slice(2))
    : newCommand;
  if (
    (expandedCmd.startsWith("/") || expandedCmd.includes("/")) &&
    !NodeFS.existsSync(expandedCmd)
  ) {
    throw new ValidationError(
      `Replacement executable for "${op.serverName}" does not exist: ${newCommand}`,
    );
  }
  if (!NodeFS.existsSync(resolved)) {
    return { changed: false, backupFile: null };
  }

  if (op.client === "codex" && isTomlConfigPath(resolved)) {
    const raw = NodeFS.readFileSync(resolved, "utf8");
    const result = repairCodexTomlServerPaths(raw, op.serverName, {
      newCommand,
      ...(op.newCwd ? { newCwd: op.newCwd } : {}),
      ...(op.envUpdates ? { envUpdates: op.envUpdates } : {}),
    });
    if (!result.changed) return { changed: false, backupFile: null };
    const backupFile = backupConfigFile(options.dataDir, resolved, backedUp);
    atomicWriteFile(resolved, result.content);
    return { changed: true, backupFile };
  }

  const doc = readJsonDoc(resolved);
  const map = getJsonServersMap(doc, op.client, op.projectPath, false);
  const existing = map?.[op.serverName];
  if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
    return { changed: false, backupFile: null };
  }
  const rec = existing as Record<string, unknown>;
  let changed = false;

  if (Array.isArray(rec.command) && rec.command.length > 0) {
    if (rec.command[0] !== newCommand) {
      rec.command = [newCommand, ...rec.command.slice(1)];
      changed = true;
    }
  } else if (rec.command !== newCommand) {
    rec.command = newCommand;
    changed = true;
  }

  if (op.newCwd && rec.cwd !== op.newCwd) {
    rec.cwd = op.newCwd;
    changed = true;
  }

  if (op.envUpdates && Object.keys(op.envUpdates).length > 0) {
    const envKey =
      rec.env && typeof rec.env === "object" && !Array.isArray(rec.env)
        ? "env"
        : rec.environment && typeof rec.environment === "object" && !Array.isArray(rec.environment)
          ? "environment"
          : null;
    if (envKey) {
      const envRec = rec[envKey] as Record<string, unknown>;
      for (const [k, v] of Object.entries(op.envUpdates)) {
        if (k in envRec && envRec[k] !== v) {
          envRec[k] = v;
          changed = true;
        }
      }
    }
  }

  if (!changed) return { changed: false, backupFile: null };
  const backupFile = backupConfigFile(options.dataDir, resolved, backedUp);
  atomicWriteFile(resolved, `${JSON.stringify(doc, null, 2)}\n`);
  return { changed: true, backupFile };
}

export function applyMcpConnectorsOrganize(
  options: McpConfigScopeOptions,
  operations: ReadonlyArray<McpOrganizeOperation>,
): McpConnectorsOrganizeApplyResult {
  const allowedPaths = collectAllowedMcpConfigPaths(options);
  const backedUp = new Set<string>();
  const backupFiles: string[] = [];
  const errors: Array<{ target: string; message: string }> = [];
  let appliedCount = 0;

  for (const op of operations) {
    try {
      if (op.op === "disable") {
        const res = applyToggleSource(
          {
            serverName: op.serverName,
            client: op.client,
            configPath: op.configPath,
            projectPath: op.projectPath,
          },
          false,
          options,
          allowedPaths,
          backedUp,
        );
        if (res.changed) appliedCount += 1;
        if (res.backupFile) backupFiles.push(res.backupFile);
      } else if (op.op === "delete") {
        const res = applyDeleteSource(
          {
            serverName: op.serverName,
            client: op.client,
            configPath: op.configPath,
            projectPath: op.projectPath,
          },
          options,
          allowedPaths,
          backedUp,
        );
        if (res.changed) appliedCount += 1;
        if (res.backupFile) backupFiles.push(res.backupFile);
      } else if (op.op === "unify_endpoint") {
        const res = applyUnifyEndpoint(op, options, allowedPaths, backedUp);
        if (res.changed) appliedCount += 1;
        if (res.backupFile) backupFiles.push(res.backupFile);
      } else if (op.op === "repair_path") {
        const res = applyRepairPath(op, options, allowedPaths, backedUp);
        if (res.changed) appliedCount += 1;
        if (res.backupFile) backupFiles.push(res.backupFile);
      }
    } catch (err) {
      errors.push({
        target: `${op.op}:${op.serverName}`,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    ok: errors.length === 0,
    appliedCount,
    backupFiles,
    errors,
  };
}

export interface AutoRepairMcpConfigsResult {
  readonly settings: McpConnectorsRepairSettings;
  readonly repaired: McpConfigAutoRepairRecord[];
  readonly remainingIssues: McpConfigRepairIssue[];
}

/**
 * Auto-repairs high-confidence broken MCP executable paths with 0600 backups when enabled;
 * unresolvable missing binaries are never auto-deleted or silently disabled.
 */
export function autoRepairBrokenMcpConfigs(
  options: McpConfigScopeOptions,
): AutoRepairMcpConfigsResult {
  const sandboxEnv = getSandboxMcpEnv();
  const settings = readMcpRepairSettings(options.dataDir);
  if (sandboxEnv.isSandbox) {
    return {
      settings,
      repaired: [],
      remainingIssues: sandboxEnv.inheritHostMcp ? detectMcpConfigRepairIssues(options) : [],
    };
  }
  const detected = detectMcpConfigRepairIssues(options);
  if (!settings.autoRepairBrokenPaths) {
    return { settings, repaired: [], remainingIssues: detected };
  }

  const fixable = detected.filter(
    (issue): issue is McpConfigRepairIssue & { suggestedCommand: string } =>
      issue.autoFixable &&
      typeof issue.suggestedCommand === "string" &&
      issue.suggestedCommand.length > 0,
  );
  if (fixable.length === 0) {
    return { settings, repaired: [], remainingIssues: detected };
  }

  const allowedPaths = collectAllowedMcpConfigPaths(options);
  const backedUp = new Set<string>();
  const repaired: McpConfigAutoRepairRecord[] = [];
  const repairedAt = new Date().toISOString();

  for (const issue of fixable) {
    const envUpdates: Record<string, string> = {};
    for (const patch of issue.envPatches ?? []) {
      envUpdates[patch.key] = patch.suggestedValue;
    }
    try {
      const res = applyRepairPath(
        {
          op: "repair_path",
          serverName: issue.serverName,
          client: issue.client,
          configPath: issue.configPath,
          projectPath: issue.projectPath,
          newCommand: issue.suggestedCommand,
          ...(issue.suggestedCwd ? { newCwd: issue.suggestedCwd } : {}),
          ...(Object.keys(envUpdates).length > 0 ? { envUpdates } : {}),
        },
        options,
        allowedPaths,
        backedUp,
      );
      if (res.changed) {
        repaired.push({
          id: issue.id,
          serverName: issue.serverName,
          client: issue.client,
          clientLabel: issue.clientLabel,
          configPath: issue.configPath,
          previousCommand: issue.currentCommand,
          repairedCommand: issue.suggestedCommand,
          envKeysUpdated: Object.keys(envUpdates),
          backupFile: res.backupFile,
          repairedAt,
        });
      }
    } catch {
      // Leave failed item in remainingIssues on rescan
    }
  }

  const remainingIssues = repaired.length > 0 ? detectMcpConfigRepairIssues(options) : detected;
  return { settings, repaired, remainingIssues };
}
