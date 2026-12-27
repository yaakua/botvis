// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export interface CodexNativeProbeResult {
  readonly detected: boolean;
  readonly healthy: boolean;
  readonly serverName?: string | undefined;
  readonly configPath?: string | undefined;
  readonly command?: string | undefined;
  readonly reason?: string | undefined;
}

export interface CodexNativeProbeOptions {
  readonly codexHome?: string | undefined;
  readonly homeDir?: string | undefined;
}

const CODEX_NATIVE_COMPUTER_USE_SERVERS = new Set(["computer-use", "computer_use"]);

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

function parseTomlString(raw: string): string | null {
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

function isExistingFile(filePath: string): boolean {
  try {
    return NodeFS.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function expandHome(p: string, homeDir: string): string {
  if (p === "~") return homeDir;
  if (p.startsWith("~/")) return NodePath.join(homeDir, p.slice(2));
  return p;
}

function checkCommandHealth(input: {
  readonly command: string;
  readonly cwd: string | null;
  readonly configDir: string;
  readonly allowConfigDirRelative: boolean;
  readonly homeDir: string;
}): { readonly healthy: boolean; readonly reason?: string | undefined } {
  const cmd = input.command.trim();
  if (!cmd) {
    return { healthy: false, reason: "Missing command in Codex MCP configuration." };
  }
  if (cmd.startsWith("./") || cmd.startsWith("../")) {
    if (input.cwd && NodePath.isAbsolute(input.cwd)) {
      const candidate = NodePath.resolve(input.cwd, cmd);
      if (isExistingFile(candidate)) return { healthy: true };
    }
    if (input.allowConfigDirRelative) {
      const candidate = NodePath.resolve(input.configDir, cmd);
      if (isExistingFile(candidate)) return { healthy: true };
    }
    return {
      healthy: false,
      reason: `Relative command path "${cmd}" cannot be resolved outside its directory (os error 2).`,
    };
  }
  if (cmd.startsWith("/") || cmd.startsWith("~/") || cmd.includes("/")) {
    const expanded = expandHome(cmd, input.homeDir);
    if (isExistingFile(expanded)) return { healthy: true };
    return {
      healthy: false,
      reason: `Executable not found at "${cmd}" (os error 2).`,
    };
  }
  return { healthy: true };
}

interface ParsedTomlNativeInfo {
  readonly servers: Map<string, { command: string | null; cwd: string | null; enabled: boolean }>;
  readonly disabledPlugins: Set<string>;
}

function parseCodexTomlForNativeComputerUse(raw: string): ParsedTomlNativeInfo {
  const servers = new Map<
    string,
    { command: string | null; cwd: string | null; enabled: boolean }
  >();
  const disabledPlugins = new Set<string>();
  let section: string[] = [];

  for (const line of raw.split(/\r?\n/u)) {
    const stripped = stripTomlComment(line).trim();
    if (!stripped) continue;

    if (stripped.startsWith("[") && stripped.endsWith("]") && !stripped.startsWith("[[")) {
      section = parseTomlKeySegments(stripped.slice(1, -1).trim());
      if (
        section[0] === "mcp_servers" &&
        section[1] &&
        CODEX_NATIVE_COMPUTER_USE_SERVERS.has(section[1]) &&
        !servers.has(section[1])
      ) {
        servers.set(section[1], { command: null, cwd: null, enabled: true });
      }
      continue;
    }

    const eqIdx = stripped.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = parseTomlKeySegments(stripped.slice(0, eqIdx).trim())[0];
    const rawVal = stripped.slice(eqIdx + 1).trim();

    if (
      section[0] === "mcp_servers" &&
      section[1] &&
      section.length === 2 &&
      CODEX_NATIVE_COMPUTER_USE_SERVERS.has(section[1])
    ) {
      const entry = servers.get(section[1])!;
      if (key === "command") entry.command = parseTomlString(rawVal);
      else if (key === "cwd") entry.cwd = parseTomlString(rawVal);
      else if (key === "enabled") entry.enabled = rawVal.toLowerCase() !== "false";
      else if (key === "disabled") entry.enabled = rawVal.toLowerCase() !== "true";
    } else if (section[0] === "plugins" && section[1] && key === "enabled") {
      if (rawVal.toLowerCase() === "false") {
        disabledPlugins.add(section[1]);
      }
    }
  }

  return { servers, disabledPlugins };
}

function findCodexPluginCuaReplFiles(codexHome: string): Array<{
  readonly pluginKey: string;
  readonly mcpPath: string;
}> {
  const cacheRoot = NodePath.join(codexHome, "plugins", "cache");
  if (!NodeFS.existsSync(cacheRoot)) return [];
  const results: Array<{ pluginKey: string; mcpPath: string }> = [];
  const listDirs = (dir: string): string[] => {
    try {
      return NodeFS.readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map((entry) => entry.name)
        .toSorted();
    } catch {
      return [];
    }
  };
  for (const marketplace of listDirs(cacheRoot)) {
    const mpDir = NodePath.join(cacheRoot, marketplace);
    for (const plugin of listDirs(mpDir)) {
      const pluginDir = NodePath.join(mpDir, plugin);
      for (const version of listDirs(pluginDir)) {
        const mcpPath = NodePath.join(pluginDir, version, ".mcp.json");
        if (NodeFS.existsSync(mcpPath)) {
          results.push({ pluginKey: `${plugin}@${marketplace}`, mcpPath });
        }
      }
    }
  }
  return results;
}

/**
 * Checks whether Codex's own native computer-use MCP (`computer-use` in `config.toml`
 * or `cua_repl` in Codex's bundled `unified-computer-use` plugin) is configured, enabled,
 * and points to an existing executable on disk.
 */
export function probeCodexNativeComputerUse(
  options: CodexNativeProbeOptions = {},
): CodexNativeProbeResult {
  const homeDir = options.homeDir ?? NodeOS.homedir();
  const codexHome =
    options.codexHome?.trim() || process.env.CODEX_HOME?.trim() || NodePath.join(homeDir, ".codex");

  const configTomlPath = NodePath.join(codexHome, "config.toml");
  let disabledPlugins = new Set<string>();
  let firstUnhealthy: CodexNativeProbeResult | null = null;

  if (NodeFS.existsSync(configTomlPath)) {
    try {
      const raw = NodeFS.readFileSync(configTomlPath, "utf8");
      const parsed = parseCodexTomlForNativeComputerUse(raw);
      disabledPlugins = parsed.disabledPlugins;

      for (const [serverName, entry] of parsed.servers) {
        if (!entry.enabled || !entry.command) continue;
        const health = checkCommandHealth({
          command: entry.command,
          cwd: entry.cwd,
          configDir: NodePath.dirname(configTomlPath),
          allowConfigDirRelative: false,
          homeDir,
        });
        if (health.healthy) {
          return {
            detected: true,
            healthy: true,
            serverName,
            configPath: configTomlPath,
            command: entry.command,
          };
        }
        firstUnhealthy ??= {
          detected: true,
          healthy: false,
          serverName,
          configPath: configTomlPath,
          command: entry.command,
          reason: health.reason,
        };
      }
    } catch {
      // Ignore unreadable config.toml
    }
  }

  for (const { pluginKey, mcpPath } of findCodexPluginCuaReplFiles(codexHome)) {
    if (disabledPlugins.has(pluginKey)) continue;
    try {
      const doc = JSON.parse(NodeFS.readFileSync(mcpPath, "utf8")) as {
        mcpServers?: Record<string, unknown>;
      };
      const cuaEntry = doc.mcpServers?.cua_repl;
      if (!cuaEntry || typeof cuaEntry !== "object" || Array.isArray(cuaEntry)) continue;
      const rec = cuaEntry as Record<string, unknown>;
      const enabled =
        typeof rec.disabled === "boolean"
          ? !rec.disabled
          : typeof rec.enabled === "boolean"
            ? rec.enabled
            : true;
      if (!enabled || typeof rec.command !== "string") continue;

      const health = checkCommandHealth({
        command: rec.command,
        cwd: typeof rec.cwd === "string" ? rec.cwd : null,
        configDir: NodePath.dirname(mcpPath),
        allowConfigDirRelative: true,
        homeDir,
      });
      if (health.healthy) {
        return {
          detected: true,
          healthy: true,
          serverName: "cua_repl",
          configPath: mcpPath,
          command: rec.command,
        };
      }
      firstUnhealthy ??= {
        detected: true,
        healthy: false,
        serverName: "cua_repl",
        configPath: mcpPath,
        command: rec.command,
        reason: health.reason,
      };
    } catch {
      // Ignore unreadable plugin .mcp.json
    }
  }

  return firstUnhealthy ?? { detected: false, healthy: false };
}

export function resolveCodexCallerContext(
  providerInstanceId: string,
  providerInstances: Readonly<Record<string, unknown>> | undefined,
): { readonly isCodex: boolean; readonly codexHome?: string | undefined } {
  const instance = providerInstances?.[providerInstanceId];
  if (instance && typeof instance === "object" && !Array.isArray(instance)) {
    const rec = instance as Record<string, unknown>;
    if (rec.driver !== "codex") {
      return { isCodex: false };
    }
    const cfg =
      rec.config && typeof rec.config === "object" && !Array.isArray(rec.config)
        ? (rec.config as Record<string, unknown>)
        : null;
    const codexHome =
      (typeof cfg?.shadowHomePath === "string" && cfg.shadowHomePath.trim()) ||
      (typeof cfg?.homePath === "string" && cfg.homePath.trim()) ||
      (typeof rec.codexHome === "string" && rec.codexHome.trim()) ||
      undefined;
    return { isCodex: true, ...(codexHome ? { codexHome } : {}) };
  }

  const lower = providerInstanceId.trim().toLowerCase();
  const isCodex = lower === "codex" || lower.startsWith("codex:") || lower.startsWith("codex-");
  return { isCodex };
}
