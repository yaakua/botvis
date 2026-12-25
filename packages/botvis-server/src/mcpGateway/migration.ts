// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type {
  ManagedConnectorAction,
  ManagedMcpConnectorSummary,
  McpConnectorSourceClient,
  McpConnectorTransport,
  McpMigrationApplyItemInput,
  McpMigrationApplyItemResult,
  McpMigrationApplyResponse,
  McpMigrationPreviewItem,
  McpMigrationPreviewResponse,
} from "@botvis/contracts";
import type { ManagedMcpConnectorRecord } from "@botvis/execution";
import {
  assertAllowedConfigPath,
  atomicWriteFile,
  backupConfigFile,
  collectAllowedMcpConfigPaths,
  findTomlServerHeaderRanges,
  getJsonServersMap,
  readJsonDoc,
  readStashedMcpEntries,
  toggleMcpConnectorSources,
  writeStashedMcpEntries,
  type McpConfigScopeOptions,
} from "../mcpConfigManager.ts";
import type { BotvisControlPlane } from "../runtime.ts";
import { isLoopbackBotvisMcpTarget } from "./gatewayService.ts";

const SECRET_KEY_PATTERN =
  /(api[-_]?key|token|secret|password|passwd|auth|bearer|credential|cookie|private[-_]?key)/iu;
const SENSITIVE_FLAG_PATTERN =
  /^(--?(?:api[-_]?key|token|secret|password|auth[-_]?token|access[-_]?token)(?:=|$))/iu;
const SENSITIVE_QUERY_PARAM_PATTERN = /(api[-_]?key|token|secret|password|access[-_]?token|key)/iu;

export interface RawParsedServerEntry {
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly configPath: string;
  readonly projectPath: string | null;
  readonly transport: "stdio" | "http" | "sse" | "streamable_http";
  readonly command: string | null;
  readonly args: string[];
  readonly url: string | null;
  readonly env: Record<string, string>;
  readonly headers: Record<string, string>;
  readonly enabled: boolean;
  readonly sourceRevision: string;
  readonly rawEntry?: Record<string, unknown>;
}

function sanitizeVaultSegment(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 40) || "item"
  );
}

function computeSourceRevision(payload: unknown): string {
  return NodeCrypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}

function stripTomlComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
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

function parseTomlStringArray(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return [];
  const inner = trimmed.slice(1, -1);
  const items: string[] = [];
  let buf = "";
  let quote: string | null = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (quote) {
      buf += ch;
      if (ch === "\\" && quote === '"' && i + 1 < inner.length) {
        buf += inner[i + 1]!;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
    } else if (ch === ",") {
      const parsed = parseTomlStringValue(buf);
      if (parsed !== null) items.push(parsed);
      buf = "";
    } else {
      buf += ch;
    }
  }
  const tail = parseTomlStringValue(buf);
  if (tail !== null) items.push(tail);
  return items;
}

function parseRawCodexTomlServers(filePath: string): RawParsedServerEntry[] {
  if (!NodeFS.existsSync(filePath)) return [];
  const raw = NodeFS.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/u);
  const names = new Set<string>();
  for (const line of lines) {
    const cleaned = stripTomlComment(line).trim();
    const match = cleaned.match(/^\[\s*mcp_servers\.([^\].\s"]+|"[^"]+"|'[^']+')/u);
    if (match?.[1]) {
      names.add(match[1].replace(/^["']|["']$/gu, ""));
    }
  }

  const results: RawParsedServerEntry[] = [];
  for (const serverName of names) {
    const ranges = findTomlServerHeaderRanges(lines, serverName);
    if (ranges.length === 0) continue;
    let command: string | null = null;
    let args: string[] = [];
    let url: string | null = null;
    let enabled = true;
    const env: Record<string, string> = {};
    const headers: Record<string, string> = {};
    const rawLines: string[] = [];

    for (const range of ranges) {
      const header = stripTomlComment(lines[range.start]!).trim();
      const isEnv = /\.env\s*\]$/u.test(header);
      const isHeaders = /\.http_headers\s*\]$/u.test(header);
      for (let i = range.start; i < range.end; i += 1) {
        rawLines.push(lines[i]!);
        if (i === range.start) continue;
        const stripped = stripTomlComment(lines[i]!).trim();
        const eqIdx = stripped.indexOf("=");
        if (eqIdx <= 0) continue;
        const key = stripped
          .slice(0, eqIdx)
          .trim()
          .replace(/^["']|["']$/gu, "");
        let val = stripped.slice(eqIdx + 1).trim();
        if (val.startsWith("[") && !val.endsWith("]")) {
          while (i + 1 < range.end && !val.trimEnd().endsWith("]")) {
            i += 1;
            rawLines.push(lines[i]!);
            val += ` ${stripTomlComment(lines[i]!).trim()}`;
          }
        }
        if (range.isRoot) {
          if (key === "command") command = parseTomlStringValue(val);
          else if (key === "args") args = parseTomlStringArray(val);
          else if (key === "url") url = parseTomlStringValue(val);
          else if (key === "enabled") enabled = val !== "false";
          else if (key === "disabled") enabled = val !== "true";
        } else if (isEnv) {
          const parsed = parseTomlStringValue(val);
          if (parsed !== null) env[key] = parsed;
        } else if (isHeaders) {
          const parsed = parseTomlStringValue(val);
          if (parsed !== null) headers[key] = parsed;
        }
      }
    }

    const transport: RawParsedServerEntry["transport"] = url ? "streamable_http" : "stdio";
    results.push({
      serverName,
      client: "codex",
      configPath: NodePath.resolve(filePath),
      projectPath: null,
      transport,
      command,
      args,
      url,
      env,
      headers,
      enabled,
      sourceRevision: computeSourceRevision(rawLines),
    });
  }
  return results;
}

function parseRawJsonEntry(
  serverName: string,
  client: McpConnectorSourceClient,
  configPath: string,
  projectPath: string | null,
  rawEntry: Record<string, unknown>,
): RawParsedServerEntry | null {
  const url =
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
  const transport: RawParsedServerEntry["transport"] = url
    ? typeHint === "sse"
      ? "sse"
      : typeHint === "http"
        ? "http"
        : "streamable_http"
    : "stdio";

  const env: Record<string, string> = {};
  if (rawEntry.env && typeof rawEntry.env === "object" && !Array.isArray(rawEntry.env)) {
    for (const [k, v] of Object.entries(rawEntry.env as Record<string, unknown>)) {
      if (typeof v === "string") env[k] = v;
    }
  }
  if (
    rawEntry.environment &&
    typeof rawEntry.environment === "object" &&
    !Array.isArray(rawEntry.environment)
  ) {
    for (const [k, v] of Object.entries(rawEntry.environment as Record<string, unknown>)) {
      if (typeof v === "string") env[k] = v;
    }
  }
  const headers: Record<string, string> = {};
  if (
    rawEntry.headers &&
    typeof rawEntry.headers === "object" &&
    !Array.isArray(rawEntry.headers)
  ) {
    for (const [k, v] of Object.entries(rawEntry.headers as Record<string, unknown>)) {
      if (typeof v === "string") headers[k] = v;
    }
  }

  const enabled =
    client === "opencode"
      ? rawEntry.enabled !== false && rawEntry.disabled !== true
      : rawEntry.disabled !== true && rawEntry.enabled !== false;

  return {
    serverName,
    client,
    configPath: NodePath.resolve(configPath),
    projectPath,
    transport,
    command,
    args,
    url,
    env,
    headers,
    enabled,
    sourceRevision: computeSourceRevision(rawEntry),
    rawEntry,
  };
}

function scanRawLocalServers(options: McpConfigScopeOptions): RawParsedServerEntry[] {
  const homeDir = options.homeDir ?? NodeOS.homedir();
  const entries: RawParsedServerEntry[] = [];
  const seen = new Set<string>();

  const push = (entry: RawParsedServerEntry) => {
    const key = `${entry.client}::${entry.configPath}::${entry.projectPath ?? ""}::${entry.serverName}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(entry);
  };

  const scanJson = (
    filePath: string,
    client: McpConnectorSourceClient,
    projectPath: string | null = null,
    includeClaudeProjects = false,
  ) => {
    if (!NodeFS.existsSync(filePath)) return;
    try {
      const doc = readJsonDoc(filePath);
      const map = getJsonServersMap(doc, client, null, false);
      if (map) {
        for (const [name, raw] of Object.entries(map)) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
          const parsed = parseRawJsonEntry(
            name,
            client,
            filePath,
            projectPath,
            raw as Record<string, unknown>,
          );
          if (parsed) push(parsed);
        }
      }
      if (
        includeClaudeProjects &&
        doc.projects &&
        typeof doc.projects === "object" &&
        !Array.isArray(doc.projects)
      ) {
        for (const [projPath, projCfg] of Object.entries(doc.projects as Record<string, unknown>)) {
          if (!projCfg || typeof projCfg !== "object" || Array.isArray(projCfg)) continue;
          const projMcp = (projCfg as Record<string, unknown>).mcpServers;
          if (!projMcp || typeof projMcp !== "object" || Array.isArray(projMcp)) continue;
          for (const [name, raw] of Object.entries(projMcp as Record<string, unknown>)) {
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
            const parsed = parseRawJsonEntry(
              name,
              client,
              filePath,
              projPath,
              raw as Record<string, unknown>,
            );
            if (parsed) push(parsed);
          }
        }
      }
    } catch {
      // Skip malformed external config files cleanly during discovery.
    }
  };

  scanJson(NodePath.join(homeDir, ".claude.json"), "claude", null, true);
  for (const dir of options.extraClaudeConfigDirs ?? []) {
    if (dir.trim()) scanJson(NodePath.join(dir.trim(), ".claude.json"), "claude", null, true);
  }
  for (const srv of parseRawCodexTomlServers(NodePath.join(homeDir, ".codex", "config.toml"))) {
    push(srv);
  }
  for (const dir of options.extraCodexHomes ?? []) {
    if (dir.trim()) {
      for (const srv of parseRawCodexTomlServers(NodePath.join(dir.trim(), "config.toml"))) {
        push(srv);
      }
    }
  }
  scanJson(NodePath.join(homeDir, ".cursor", "mcp.json"), "cursor");
  scanJson(NodePath.join(homeDir, ".gemini", "config", "mcp_config.json"), "antigravity");
  scanJson(NodePath.join(homeDir, ".gemini", "antigravity", "mcp_config.json"), "antigravity");
  scanJson(NodePath.join(homeDir, ".gemini", "settings.json"), "gemini");
  scanJson(NodePath.join(homeDir, ".config", "opencode", "opencode.json"), "opencode");
  scanJson(NodePath.join(homeDir, ".config", "opencode", "opencode.jsonc"), "opencode");
  scanJson(NodePath.join(homeDir, ".kiro", "settings", "mcp.json"), "kiro");

  for (const root of options.projectRoots ?? []) {
    const trimmed = root.trim();
    if (!trimmed) continue;
    scanJson(NodePath.join(trimmed, ".mcp.json"), "claude", trimmed);
    scanJson(NodePath.join(trimmed, ".cursor", "mcp.json"), "cursor", trimmed);
    scanJson(NodePath.join(trimmed, "opencode.json"), "opencode", trimmed);
    scanJson(NodePath.join(trimmed, "opencode.jsonc"), "opencode", trimmed);
    scanJson(NodePath.join(trimmed, ".kiro", "settings", "mcp.json"), "kiro", trimmed);
  }
  return entries;
}

function detectUnextractableInlineSecret(entry: RawParsedServerEntry): string | null {
  for (let i = 0; i < entry.args.length; i += 1) {
    const arg = entry.args[i] ?? "";
    if (SENSITIVE_FLAG_PATTERN.test(arg)) {
      return `Inline credential flag detected in stdio args (${arg.split("=")[0]}); migrate it to env/Secret Vault before hosting.`;
    }
  }
  if (entry.url) {
    try {
      const parsed = new URL(entry.url);
      for (const key of parsed.searchParams.keys()) {
        if (SENSITIVE_QUERY_PARAM_PATTERN.test(key)) {
          return `Inline secret query parameter "${key}" detected in URL; move it to headers/Secret Vault before hosting.`;
        }
      }
    } catch {
      return "Malformed endpoint URL.";
    }
  }
  return null;
}

function proposeSecretKeysForEntry(entry: RawParsedServerEntry): string[] {
  const keys: string[] = [];
  const serverSeg = sanitizeVaultSegment(entry.serverName);
  for (const [k, v] of Object.entries(entry.env)) {
    if (v && !v.startsWith("secret://") && SECRET_KEY_PATTERN.test(k)) {
      keys.push(`mcp/${serverSeg}/${sanitizeVaultSegment(k)}`);
    }
  }
  for (const [k, v] of Object.entries(entry.headers)) {
    if (v && !v.startsWith("secret://") && SECRET_KEY_PATTERN.test(k)) {
      keys.push(`mcp/${serverSeg}/header-${sanitizeVaultSegment(k)}`);
    }
  }
  return keys;
}

function redactStashRawEntry(
  rawEntry: Record<string, unknown>,
  secretMap: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const clone = structuredClone(rawEntry);
  for (const field of ["env", "environment", "headers"] as const) {
    const rec = clone[field];
    if (rec && typeof rec === "object" && !Array.isArray(rec)) {
      const target = rec as Record<string, unknown>;
      for (const [k, v] of Object.entries(target)) {
        if (typeof v === "string" && secretMap.has(v)) {
          target[k] = secretMap.get(v)!;
        }
      }
    }
  }
  return clone;
}

export function previewMcpConnectorsMigration(
  cp: BotvisControlPlane,
  options: McpConfigScopeOptions,
): McpMigrationPreviewResponse {
  const rawEntries = scanRawLocalServers(options);
  const items: McpMigrationPreviewItem[] = rawEntries.map((entry) => {
    const endpointOrCommand =
      entry.transport === "stdio"
        ? entry.command
          ? `${entry.command} ${entry.args.map((a) => (SENSITIVE_FLAG_PATTERN.test(a) ? "[REDACTED]" : a)).join(" ")}`.trim()
          : null
        : entry.url
          ? sanitizeUrlForDisplay(entry.url)
          : null;
    const warnings: string[] = [];
    let eligible = true;
    let reason: string | null = null;

    if (
      isLoopbackBotvisMcpTarget({
        name: entry.serverName,
        url: entry.url,
        command: entry.command,
        args: entry.args,
      })
    ) {
      eligible = false;
      reason = "Loopback Botvis MCP server cannot be migrated into the gateway.";
    } else if (entry.transport === "stdio" && !entry.command) {
      eligible = false;
      reason = "Missing stdio command.";
    } else if (entry.transport !== "stdio" && !entry.url) {
      eligible = false;
      reason = "Missing HTTP/SSE endpoint URL.";
    } else {
      const inlineSecretErr = detectUnextractableInlineSecret(entry);
      if (inlineSecretErr) {
        eligible = false;
        reason = inlineSecretErr;
      }
    }

    if (eligible && entry.transport === "stdio") {
      warnings.push("Indexing this local stdio connector will execute its configured command.");
    }
    const existing = cp.store.toolGateway.getManagedConnector(entry.serverName);
    if (existing) {
      warnings.push(
        `A managed connector named "${entry.serverName}" already exists (state: ${existing.lifecycleState}).`,
      );
    }
    const proposedSecretKeys = proposeSecretKeysForEntry(entry);
    if (proposedSecretKeys.length > 0) {
      warnings.push(
        `${proposedSecretKeys.length} credential field(s) will be migrated into Botvis Secret Vault.`,
      );
    }

    return {
      serverName: entry.serverName,
      client: entry.client,
      configPath: entry.configPath,
      projectPath: entry.projectPath,
      transport: entry.transport as McpConnectorTransport,
      endpointOrCommand,
      sourceRevision: entry.sourceRevision,
      eligible,
      reason,
      proposedSecretKeys,
      warnings,
    };
  });

  return { items };
}

function sanitizeUrlForDisplay(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_PARAM_PATTERN.test(key)) {
        parsed.searchParams.set(key, "[REDACTED]");
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export async function applyMcpConnectorsMigration(
  cp: BotvisControlPlane,
  options: McpConfigScopeOptions,
  items: ReadonlyArray<McpMigrationApplyItemInput>,
): Promise<McpMigrationApplyResponse> {
  const allowedPaths = collectAllowedMcpConfigPaths(options);
  const allEntries = scanRawLocalServers(options);
  const results: McpMigrationApplyItemResult[] = [];

  for (const req of items) {
    let resolvedPath: string;
    try {
      resolvedPath = assertAllowedConfigPath(req.configPath, allowedPaths);
    } catch (err) {
      results.push({
        serverName: req.serverName,
        client: req.client,
        ok: false,
        code: "TOOL_UNAVAILABLE",
        error: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    const match = allEntries.find(
      (e) =>
        e.serverName === req.serverName &&
        e.client === req.client &&
        e.configPath === resolvedPath &&
        (e.projectPath ?? null) === (req.projectPath ?? null),
    );
    if (!match) {
      results.push({
        serverName: req.serverName,
        client: req.client,
        ok: false,
        code: "TOOL_UNAVAILABLE",
        error: "Source MCP entry was not found in the specified config file.",
      });
      continue;
    }
    if (match.sourceRevision !== req.expectedSourceRevision) {
      results.push({
        serverName: req.serverName,
        client: req.client,
        ok: false,
        code: "SOURCE_REVISION_CONFLICT",
        error: "Source config changed since preview; re-run preview before applying.",
      });
      continue;
    }
    if (
      isLoopbackBotvisMcpTarget({
        name: match.serverName,
        url: match.url,
        command: match.command,
        args: match.args,
      })
    ) {
      results.push({
        serverName: req.serverName,
        client: req.client,
        ok: false,
        code: "INVALID_ARGUMENT",
        error: "Refused to migrate loopback Botvis MCP endpoint.",
      });
      continue;
    }
    const inlineSecretErr = detectUnextractableInlineSecret(match);
    if (inlineSecretErr) {
      results.push({
        serverName: req.serverName,
        client: req.client,
        ok: false,
        code: "INVALID_ARGUMENT",
        error: inlineSecretErr,
      });
      continue;
    }

    // Extract sensitive env/header literals into Secret Vault (never persist plaintext in SQLite).
    const secretBindings: Record<string, string> = {};
    const cleanEnv: Record<string, string> = {};
    const cleanHeaders: Record<string, string> = {};
    const secretRefs: string[] = [];
    const literalToRef = new Map<string, string>();
    const serverSeg = sanitizeVaultSegment(match.serverName);

    const storeSecretValue = (vaultKey: string, value: string, label: string): string => {
      const existingMeta = cp.vault.getSecretMetadata(vaultKey);
      const saved = existingMeta
        ? cp.vault.updateSecret(existingMeta.id, { value, label, actor: "mcp-migration" })
        : cp.vault.createSecret({
            key: vaultKey,
            value,
            label,
            kind: "token",
            scope: "global",
            actor: "mcp-migration",
          });
      literalToRef.set(value, saved.secretRef);
      secretRefs.push(saved.secretRef);
      return saved.secretRef;
    };

    for (const [k, v] of Object.entries(match.env)) {
      if (v.startsWith("secret://")) {
        secretBindings[k] = v;
        secretRefs.push(v);
      } else if (v && SECRET_KEY_PATTERN.test(k)) {
        const ref = storeSecretValue(
          `mcp/${serverSeg}/${sanitizeVaultSegment(k)}`,
          v,
          `MCP ${match.serverName} env ${k}`,
        );
        secretBindings[k] = ref;
      } else {
        cleanEnv[k] = v;
      }
    }
    for (const [k, v] of Object.entries(match.headers)) {
      if (v.startsWith("secret://")) {
        secretBindings[`header:${k}`] = v;
        secretRefs.push(v);
      } else if (v && SECRET_KEY_PATTERN.test(k)) {
        const ref = storeSecretValue(
          `mcp/${serverSeg}/header-${sanitizeVaultSegment(k)}`,
          v,
          `MCP ${match.serverName} header ${k}`,
        );
        secretBindings[`header:${k}`] = ref;
      } else {
        cleanHeaders[k] = v;
      }
    }

    const connector = cp.store.toolGateway.upsertManagedConnector({
      name: match.serverName,
      displayName: match.serverName,
      transport: match.transport,
      command: match.command,
      args: match.args,
      url: match.url,
      env: cleanEnv,
      headers: cleanHeaders,
      secretBindings,
      accessPolicy: req.accessPolicy ?? "workspace",
      allowedBotIds: req.allowedBotIds ?? [],
      enabled: true,
      trusted: true,
      sourceRef: `${match.client}:${match.serverName}`,
      sourceClient: match.client,
      sourceConfigPath: match.configPath,
      sourceProjectPath: match.projectPath,
      sourceRevision: match.sourceRevision,
      stashedDirect: false,
    });

    const refresh = await cp.mcpGateway.indexManagedConnector(connector.id);
    if (!refresh.ok) {
      results.push({
        serverName: req.serverName,
        client: req.client,
        ok: false,
        connectorId: connector.id,
        indexedToolCount: refresh.indexedToolCount,
        stashedOriginal: false,
        secretRefs,
        code: refresh.code ?? "CONNECTOR_OFFLINE",
        error: `${refresh.error ?? "Failed to index connector."} Direct CLI config was preserved.`,
      });
      continue;
    }

    let stashedOriginal = false;
    if (req.stashOriginal) {
      const toggleRes = toggleMcpConnectorSources(
        options,
        [
          {
            serverName: match.serverName,
            client: match.client,
            configPath: match.configPath,
            projectPath: match.projectPath,
          },
        ],
        false,
      );
      if (toggleRes.ok && toggleRes.modifiedCount > 0) {
        stashedOriginal = true;
        // Scrub any extracted plaintext literals in the stash record.
        if (literalToRef.size > 0) {
          const stashed = readStashedMcpEntries(options.dataDir);
          const scrubbed = stashed.map((entry) =>
            entry.serverName === match.serverName &&
            entry.client === match.client &&
            NodePath.resolve(entry.configPath) === match.configPath
              ? { ...entry, rawEntry: redactStashRawEntry(entry.rawEntry, literalToRef) }
              : entry,
          );
          writeStashedMcpEntries(options.dataDir, scrubbed);
        }
        cp.store.toolGateway.setConnectorStatus(connector.id, { stashedDirect: true });
      }
    }

    results.push({
      serverName: req.serverName,
      client: req.client,
      ok: true,
      connectorId: connector.id,
      indexedToolCount: refresh.indexedToolCount,
      stashedOriginal,
      secretRefs,
    });
  }

  return {
    ok: results.every((r) => r.ok),
    results,
  };
}

export async function runManagedConnectorAction(
  cp: BotvisControlPlane,
  options: McpConfigScopeOptions,
  connectorId: string,
  action: ManagedConnectorAction,
): Promise<{
  readonly ok: boolean;
  readonly connector?: ManagedMcpConnectorSummary | null | undefined;
  readonly code?: string | undefined;
  readonly error?: string | undefined;
}> {
  const existing = cp.store.toolGateway.getManagedConnector(connectorId);
  if (!existing) {
    return {
      ok: false,
      code: "TOOL_UNAVAILABLE",
      error: `Managed connector "${connectorId}" not found.`,
    };
  }

  if (action === "enable_managed") {
    cp.store.toolGateway.setConnectorStatus(existing.id, {
      enabled: true,
      lifecycleState: "managed_enabled",
      lastError: null,
    });
    const refresh = await cp.mcpGateway.indexManagedConnector(existing.id);
    const updated = cp.store.toolGateway.getManagedConnector(existing.id);
    return {
      ok: refresh.ok,
      connector: updated ? toManagedConnectorSummary(updated) : null,
      ...(refresh.code ? { code: refresh.code } : {}),
      ...(refresh.error ? { error: refresh.error } : {}),
    };
  }

  if (action === "disable_managed") {
    cp.store.toolGateway.setConnectorStatus(existing.id, {
      enabled: false,
      lifecycleState: "disabled",
    });
    await cp.mcpGateway.invalidateConnector(existing.id);
    const updated = cp.store.toolGateway.getManagedConnector(existing.id);
    return { ok: true, connector: updated ? toManagedConnectorSummary(updated) : null };
  }

  if (action === "clear_cache") {
    await cp.mcpGateway.invalidateConnector(existing.id);
    cp.store.toolGateway.clearConnectorIndexCache(existing.id);
    const updated = cp.store.toolGateway.getManagedConnector(existing.id);
    return { ok: true, connector: updated ? toManagedConnectorSummary(updated) : null };
  }

  if (action === "restore_direct" || action === "unmanage") {
    if (existing.stashedDirect && existing.sourceClient && existing.sourceConfigPath) {
      const restoreRes = restoreStashedSource(cp, options, existing);
      if (!restoreRes.ok) {
        return restoreRes;
      }
      cp.store.toolGateway.setConnectorStatus(existing.id, { stashedDirect: false });
    }
    if (action === "unmanage") {
      await cp.mcpGateway.invalidateConnector(existing.id);
      cp.store.toolGateway.deleteManagedConnector(existing.id);
      // Vault secrets are intentionally preserved on rollback/unmanage (Spec Section 10).
      return { ok: true, connector: null };
    }
    const updated = cp.store.toolGateway.getManagedConnector(existing.id);
    return { ok: true, connector: updated ? toManagedConnectorSummary(updated) : null };
  }

  return { ok: false, code: "INVALID_ARGUMENT", error: `Unsupported action "${String(action)}".` };
}

function restoreStashedSource(
  cp: BotvisControlPlane,
  options: McpConfigScopeOptions,
  connector: ManagedMcpConnectorRecord,
): { readonly ok: boolean; readonly code?: string; readonly error?: string } {
  const allowed = collectAllowedMcpConfigPaths(options);
  let targetPath: string;
  try {
    targetPath = assertAllowedConfigPath(connector.sourceConfigPath!, allowed);
  } catch (err) {
    return {
      ok: false,
      code: "TOOL_UNAVAILABLE",
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const client = connector.sourceClient as McpConnectorSourceClient;
  // Detect conflict if user manually added a different entry under the same name after stashing.
  if (client === "claude" && NodeFS.existsSync(targetPath)) {
    try {
      const doc = readJsonDoc(targetPath);
      const map = getJsonServersMap(doc, client, connector.sourceProjectPath, false);
      if (map && connector.name in map) {
        return {
          ok: false,
          code: "SOURCE_REVISION_CONFLICT",
          error: `Config file already contains "${connector.name}"; resolve conflict before restoring.`,
        };
      }
    } catch (err) {
      return {
        ok: false,
        code: "INVALID_ARGUMENT",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const toggleRes = toggleMcpConnectorSources(
    options,
    [
      {
        serverName: connector.name,
        client,
        configPath: targetPath,
        projectPath: connector.sourceProjectPath,
      },
    ],
    true,
  );
  if (!toggleRes.ok) {
    return {
      ok: false,
      code: "SOURCE_REVISION_CONFLICT",
      error:
        toggleRes.errors.map((e) => e.message).join("; ") || "Failed to restore direct config.",
    };
  }

  // Re-hydrate scrubbed secret:// references only for explicit Claude restore if present.
  if (client === "claude" && NodeFS.existsSync(targetPath)) {
    const doc = readJsonDoc(targetPath);
    const map = getJsonServersMap(doc, client, connector.sourceProjectPath, false);
    const entry = map?.[connector.name];
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      let mutated = false;
      for (const field of ["env", "environment", "headers"] as const) {
        const sub = rec[field];
        if (!sub || typeof sub !== "object" || Array.isArray(sub)) continue;
        const subRec = sub as Record<string, unknown>;
        for (const [k, v] of Object.entries(subRec)) {
          if (typeof v === "string" && v.startsWith("secret://")) {
            try {
              const resolved = cp.vault.resolveSecretForRuntime({
                secretRef: v,
                botId: null,
                projectId: null,
                actor: "mcp-restore-direct",
                approved: true,
              });
              subRec[k] = resolved.value;
              mutated = true;
            } catch {
              // Keep secret:// placeholder if vault secret is unavailable or requires approval.
            }
          }
        }
      }
      if (mutated) {
        backupConfigFile(options.dataDir, targetPath, new Set());
        atomicWriteFile(targetPath, `${JSON.stringify(doc, null, 2)}\n`);
      }
    }
  }

  return { ok: true };
}

export function toManagedConnectorSummary(
  rec: ManagedMcpConnectorRecord,
): ManagedMcpConnectorSummary {
  return {
    id: rec.id,
    name: rec.name,
    displayName: rec.displayName,
    transport: rec.transport,
    lifecycleState: rec.lifecycleState,
    enabled: rec.enabled,
    trusted: rec.trusted,
    configRevision: rec.configRevision,
    scopeRevision: rec.scopeRevision,
    activeGeneration: rec.activeGeneration,
    indexedToolCount: rec.indexedToolCount,
    lastRefreshedAt: rec.lastRefreshedAt,
    expiresAt: rec.expiresAt,
    lastError: rec.lastError,
    accessPolicy: rec.accessPolicy,
    allowedBotIds: [...rec.allowedBotIds],
    ownerBotId: rec.ownerBotId,
    sourceRef: rec.sourceRef,
    canRestoreDirect: Boolean(rec.stashedDirect && rec.sourceClient && rec.sourceConfigPath),
  };
}
