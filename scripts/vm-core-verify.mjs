#!/usr/bin/env node
// Automated core-feature verification suite for Botvis (API/CRUD, WebSocket, and Playwright UI).

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const __filename = NodeURL.fileURLToPath(import.meta.url);
const __dirname = NodePath.dirname(__filename);
const REPO_ROOT = NodePath.resolve(__dirname, "..");
const require = NodeModule.createRequire(import.meta.url);

export const BOTVIS_API_BASE = "/api/extensions/botvis.core";

export async function requestJson(baseUrl, path, options = {}) {
  const method = options.method ?? "GET";
  const headers = { ...options.headers };
  let body;
  if (options.body !== undefined) {
    headers["content-type"] = headers["content-type"] ?? "application/json";
    body = JSON.stringify(options.body);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15000);
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body,
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : res.headers.get("set-cookie")
          ? [res.headers.get("set-cookie")]
          : [];
    return { status: res.status, ok: res.ok, text, json, setCookies };
  } finally {
    clearTimeout(timer);
  }
}

export function assertStatus(res, expected, label) {
  const allowed = Array.isArray(expected) ? expected : [expected];
  if (!allowed.includes(res.status)) {
    const snippet = (res.text || "").slice(0, 300);
    throw new Error(`${label}: expected HTTP ${allowed.join("/")}, got ${res.status} (${snippet})`);
  }
}

export function assertCondition(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/**
 * Verifies that the server accepts a WebSocket upgrade handshake on /ws.
 * @param {string} baseUrl
 * @param {Record<string, string>} [extraHeaders]
 */
export function verifyWebSocketHandshake(baseUrl, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(baseUrl);
    const key = NodeCrypto.randomBytes(16).toString("base64");
    const req = NodeHttp.request({
      hostname: parsed.hostname,
      port: Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)),
      path: "/ws?orchestrationProtocol=2",
      method: "GET",
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": key,
        ...extraHeaders,
      },
      timeout: 8000,
    });
    let settled = false;
    const done = (err, detail) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(detail);
    };
    req.on("upgrade", (res, socket) => {
      const accept = res.headers["sec-websocket-accept"];
      socket.destroy();
      if (!accept) {
        done(new Error("WebSocket upgrade missing sec-websocket-accept header"));
        return;
      }
      done(null, `101 Switching Protocols (accept=${accept.slice(0, 12)}...)`);
    });
    req.on("response", (res) => {
      res.resume();
      done(new Error(`Expected 101 WebSocket upgrade on /ws, got HTTP ${res.statusCode}`));
    });
    req.on("timeout", () => {
      req.destroy();
      done(new Error("Timed out waiting for WebSocket handshake on /ws"));
    });
    req.on("error", (err) => done(err));
    req.end();
  });
}

async function runCheck(checks, suite, id, fn) {
  const startedAt = Date.now();
  try {
    const detail = await fn();
    checks.push({
      id,
      suite,
      ok: true,
      durationMs: Date.now() - startedAt,
      ...(detail ? { detail } : {}),
    });
  } catch (err) {
    checks.push({
      id,
      suite,
      ok: false,
      durationMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Executes the complete non-destructive core API & CRUD verification suite.
 * Every synthetic record created uses a unique verification prefix and is cleaned up in `finally`.
 * @param {{ baseUrl: string; vm?: string; runTag?: string; extraHeaders?: Record<string, string> }} options
 */
export async function runCoreApiVerification(options) {
  const { baseUrl, vm = "local" } = options;
  const runTag =
    options.runTag ?? `${Date.now().toString(36)}_${NodeCrypto.randomBytes(3).toString("hex")}`;
  const prefix = `__botvis_verify_${runTag}__`;
  const headers = options.extraHeaders ?? {};
  /** @type {CoreCheckResult[]} */
  const checks = [];
  let serverVersion = null;
  let healthOk = false;
  let pairCode = "";
  let defaultBotId = "bot-default";

  const req = (path, opts = {}) =>
    requestJson(baseUrl, path, {
      ...opts,
      headers: { ...headers, ...opts.headers },
    });

  // ── Suite 1: Runtime, Health, Auth & Realtime Streams ──────────────────────
  await runCheck(checks, "runtime", "runtime.healthz", async () => {
    const res = await req("/healthz");
    assertStatus(res, 200, "GET /healthz");
    assertCondition(res.json?.status === "ok", `Unexpected health status: ${res.text}`);
    assertCondition(res.json?.upstream?.ready === true, `Upstream not ready: ${res.text}`);
    healthOk = true;
    serverVersion = res.json?.upstream?.serverVersion ?? null;
    return `ready=true ver=${serverVersion ?? "unknown"}`;
  });

  await runCheck(checks, "runtime", "runtime.pairing_create", async () => {
    const res = await req("/api/botvis/v1/remote/pairing/create", {
      method: "POST",
      body: { label: `core-verify-${vm}-${runTag}` },
    });
    assertStatus(res, [200, 201], "POST /api/botvis/v1/remote/pairing/create");
    pairCode = typeof res.json?.code === "string" ? res.json.code : "";
    assertCondition(pairCode.length > 0, `Pairing code missing: ${res.text}`);
    return `code_len=${pairCode.length}`;
  });

  await runCheck(checks, "runtime", "runtime.events_and_system", async () => {
    const [eventsRes, notifRes, dataDirRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/events`),
      req(`${BOTVIS_API_BASE}/notifications`),
      req(`${BOTVIS_API_BASE}/system/data-dir`),
    ]);
    assertStatus(eventsRes, 200, "GET /events");
    assertStatus(notifRes, 200, "GET /notifications");
    assertStatus(dataDirRes, 200, "GET /system/data-dir");
    const rawDir = dataDirRes.json?.dataDir ?? dataDirRes.json?.current ?? dataDirRes.json?.path;
    const dirLabel =
      typeof rawDir === "string"
        ? rawDir
        : typeof rawDir?.dataDir === "string"
          ? rawDir.dataDir
          : typeof rawDir?.current === "string"
            ? rawDir.current
            : "ok";
    return `dataDir=${dirLabel}`;
  });

  await runCheck(checks, "runtime", "runtime.websocket_handshake", async () => {
    const wsPairRes = await req("/api/botvis/v1/remote/pairing/create", {
      method: "POST",
      body: { label: `core-verify-ws-${vm}-${runTag}` },
    });
    assertStatus(wsPairRes, [200, 201], "POST /api/botvis/v1/remote/pairing/create (ws)");
    const wsPairCode = typeof wsPairRes.json?.code === "string" ? wsPairRes.json.code : "";
    assertCondition(wsPairCode.length > 0, "WS pairing code missing");

    const sessionRes = await req("/api/auth/browser-session", {
      method: "POST",
      body: { credential: wsPairCode },
    });
    assertStatus(sessionRes, [200, 201, 204], "POST /api/auth/browser-session (ws)");
    const cookieHeader = (sessionRes.setCookies ?? [])
      .map((raw) => String(raw).split(";")[0]?.trim())
      .filter(Boolean)
      .join("; ");
    const wsHeaders = cookieHeader ? { ...headers, Cookie: cookieHeader } : headers;
    return await verifyWebSocketHandshake(baseUrl, wsHeaders);
  });

  // ── Suite 2: Bots, Conversations & Templates ───────────────────────────────
  await runCheck(checks, "bots", "bots.list_and_templates", async () => {
    const [botsRes, templatesRes, prefsRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/bots`),
      req(`${BOTVIS_API_BASE}/bot-templates`),
      req(`${BOTVIS_API_BASE}/bot-sidebar-preferences`),
    ]);
    assertStatus(botsRes, 200, "GET /bots");
    assertStatus(templatesRes, 200, "GET /bot-templates");
    assertStatus(prefsRes, 200, "GET /bot-sidebar-preferences");
    const bots = Array.isArray(botsRes.json?.bots) ? botsRes.json.bots : [];
    assertCondition(bots.length >= 1, "Expected at least 1 bot in /bots");
    const foundDefault = bots.find((b) => b.id === "bot-default") ?? bots[0];
    if (foundDefault?.id) defaultBotId = foundDefault.id;
    const templates = Array.isArray(templatesRes.json?.templates)
      ? templatesRes.json.templates
      : [];
    assertCondition(templates.length >= 1, "Expected at least 1 bot template");
    return `bots=${bots.length} templates=${templates.length} defaultBot=${defaultBotId}`;
  });

  await runCheck(checks, "bots", "bots.lifecycle_and_conversation_crud", async () => {
    let botId = "";
    try {
      const createBotRes = await req(`${BOTVIS_API_BASE}/bots`, {
        method: "POST",
        body: {
          name: `${prefix}Bot`,
          description: "Synthetic verification bot",
          instructions: "Automated dual-VM verification bot.",
          autoOnboard: false,
        },
      });
      assertStatus(createBotRes, [200, 201], "POST /bots");
      botId = createBotRes.json?.bot?.id ?? "";
      assertCondition(botId.length > 0, `Created bot missing id: ${createBotRes.text}`);

      const patchBotRes = await req(`${BOTVIS_API_BASE}/bots/${encodeURIComponent(botId)}`, {
        method: "PATCH",
        body: { description: "Updated synthetic verification bot" },
      });
      assertStatus(patchBotRes, 200, "PATCH /bots/:botId");

      const [actRes, projRes, affinityRes] = await Promise.all([
        req(`${BOTVIS_API_BASE}/bots/${encodeURIComponent(botId)}/activity`),
        req(`${BOTVIS_API_BASE}/bots/${encodeURIComponent(botId)}/projects`),
        req(`${BOTVIS_API_BASE}/bots/${encodeURIComponent(botId)}/tool-affinity/clear`, {
          method: "POST",
          body: {},
        }),
      ]);
      assertStatus(actRes, 200, "GET /bots/:botId/activity");
      assertStatus(projRes, 200, "GET /bots/:botId/projects");
      assertStatus(affinityRes, 200, "POST /bots/:botId/tool-affinity/clear");

      const createConvRes = await req(`${BOTVIS_API_BASE}/conversations`, {
        method: "POST",
        body: {
          title: `${prefix}Conv`,
          botId,
          scope: "bot",
        },
      });
      assertStatus(createConvRes, [200, 201], "POST /conversations");
      const convId = createConvRes.json?.conversation?.id ?? "";
      assertCondition(convId.length > 0, `Created conversation missing id: ${createConvRes.text}`);

      const getConvRes = await req(
        `${BOTVIS_API_BASE}/conversations/${encodeURIComponent(convId)}`,
      );
      assertStatus(getConvRes, 200, "GET /conversations/:id");
      const timelineRes = await req(
        `${BOTVIS_API_BASE}/conversations/${encodeURIComponent(convId)}/timeline`,
      );
      assertStatus(timelineRes, 200, "GET /conversations/:id/timeline");

      const archRes = await req(
        `${BOTVIS_API_BASE}/conversations/${encodeURIComponent(convId)}/archive`,
        { method: "POST", body: {} },
      );
      assertStatus(archRes, 200, "POST /conversations/:id/archive");
      const unarchRes = await req(
        `${BOTVIS_API_BASE}/conversations/${encodeURIComponent(convId)}/unarchive`,
        { method: "POST", body: {} },
      );
      assertStatus(unarchRes, 200, "POST /conversations/:id/unarchive");

      return `botId=${botId} convId=${convId} cleaned=pending`;
    } finally {
      if (botId) {
        const delRes = await req(`${BOTVIS_API_BASE}/bots/${encodeURIComponent(botId)}`, {
          method: "DELETE",
        });
        assertStatus(delRes, 200, "DELETE /bots/:botId (cleanup)");
      }
    }
  });

  // ── Suite 3: Proactive Assistant (NEW) ─────────────────────────────────────
  await runCheck(checks, "proactive", "proactive.snapshot_and_config_roundtrip", async () => {
    const snapRes = await req(
      `${BOTVIS_API_BASE}/proactive?botId=${encodeURIComponent(defaultBotId)}`,
    );
    assertStatus(snapRes, 200, "GET /proactive");
    const originalConfig = snapRes.json?.config;
    assertCondition(
      originalConfig && typeof originalConfig === "object",
      `Missing config in /proactive snapshot: ${snapRes.text}`,
    );

    const origLimit =
      typeof originalConfig.dailyMessageLimit === "number" ? originalConfig.dailyMessageLimit : 3;
    const toggledLimit = origLimit === 4 ? 3 : 4;
    try {
      const patchRes = await req(`${BOTVIS_API_BASE}/proactive/config`, {
        method: "PATCH",
        body: { botId: defaultBotId, dailyMessageLimit: toggledLimit },
      });
      assertStatus(patchRes, 200, "PATCH /proactive/config");
      assertCondition(
        patchRes.json?.config?.dailyMessageLimit === toggledLimit,
        `Patched dailyMessageLimit did not persist: ${patchRes.text}`,
      );
    } finally {
      const restoreRes = await req(`${BOTVIS_API_BASE}/proactive/config`, {
        method: "PATCH",
        body: { botId: defaultBotId, dailyMessageLimit: origLimit },
      });
      assertStatus(restoreRes, 200, "PATCH /proactive/config (restore)");
    }

    const sugRes = await req(
      `${BOTVIS_API_BASE}/proactive/suggestions?botId=${encodeURIComponent(defaultBotId)}`,
    );
    assertStatus(sugRes, 200, "GET /proactive/suggestions");
    assertCondition(Array.isArray(sugRes.json?.items), "Suggestions items must be an array");
    return `enabled=${Boolean(originalConfig.enabled)} suggestions=${sugRes.json.items.length}`;
  });

  await runCheck(checks, "proactive", "proactive.open_loops_crud", async () => {
    let loopId = "";
    try {
      const createRes = await req(`${BOTVIS_API_BASE}/proactive/open-loops`, {
        method: "POST",
        body: {
          botId: defaultBotId,
          kind: "open_loop",
          category: "forgotten_followup",
          title: `${prefix}OpenLoop`,
          summary: "Verify proactive open-loop CRUD roundtrip",
        },
      });
      assertStatus(createRes, [200, 201], "POST /proactive/open-loops");
      loopId = createRes.json?.item?.id ?? "";
      assertCondition(loopId.length > 0, `Created open loop missing id: ${createRes.text}`);

      const listRes = await req(
        `${BOTVIS_API_BASE}/proactive/open-loops?botId=${encodeURIComponent(defaultBotId)}&q=${encodeURIComponent(prefix)}`,
      );
      assertStatus(listRes, 200, "GET /proactive/open-loops");
      const found = (listRes.json?.items ?? []).some((i) => i.id === loopId);
      assertCondition(found, "Created open loop not found in search query");

      const snoozeRes = await req(
        `${BOTVIS_API_BASE}/proactive/open-loops/${encodeURIComponent(loopId)}`,
        {
          method: "PATCH",
          body: { action: "snooze", resolutionNote: "Verification snooze" },
        },
      );
      assertStatus(snoozeRes, 200, "PATCH /proactive/open-loops/:loopId (snooze)");
      assertCondition(
        snoozeRes.json?.item?.status === "snoozed",
        `Patched open loop status did not transition to snoozed: ${snoozeRes.text}`,
      );

      const reopenRes = await req(
        `${BOTVIS_API_BASE}/proactive/open-loops/${encodeURIComponent(loopId)}`,
        {
          method: "PATCH",
          body: { action: "reopen" },
        },
      );
      assertStatus(reopenRes, 200, "PATCH /proactive/open-loops/:loopId (reopen)");
      assertCondition(
        reopenRes.json?.item?.status === "open",
        `Patched open loop status did not reopen: ${reopenRes.text}`,
      );
      return `loopId=${loopId}`;
    } finally {
      if (loopId) {
        const delRes = await req(
          `${BOTVIS_API_BASE}/proactive/open-loops/${encodeURIComponent(loopId)}`,
          { method: "DELETE" },
        );
        assertStatus(delRes, 200, "DELETE /proactive/open-loops/:loopId (cleanup)");
      }
    }
  });

  // ── Suite 4: Unified MCP Gateway & Connectors (NEW) ────────────────────────
  await runCheck(checks, "connectors", "connectors.mcp_gateway_inventory", async () => {
    const [mcpRes, organizeRes, migrateRes, audioGenRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/connectors/mcp`),
      req(`${BOTVIS_API_BASE}/connectors/mcp/organize/plan`),
      req(`${BOTVIS_API_BASE}/connectors/mcp/migrate/preview`),
      req(`${BOTVIS_API_BASE}/connectors/codex-audiogen/status`),
    ]);
    assertStatus(mcpRes, 200, "GET /connectors/mcp");
    assertStatus(organizeRes, 200, "GET /connectors/mcp/organize/plan");
    assertStatus(migrateRes, 200, "GET /connectors/mcp/migrate/preview");
    assertStatus(audioGenRes, 200, "GET /connectors/codex-audiogen/status");
    assertCondition(
      Array.isArray(migrateRes.json?.items),
      `Expected items array from migrate/preview: ${migrateRes.text}`,
    );
    const totalConnectors = Array.isArray(mcpRes.json?.connectors)
      ? mcpRes.json.connectors.length
      : (mcpRes.json?.summary?.total ?? 0);
    return `connectors=${totalConnectors} migrateCandidates=${migrateRes.json.items.length}`;
  });

  await runCheck(checks, "connectors", "connectors.custom_mcp_crud", async () => {
    let connectorId = "";
    const connName = `verify-mcp-${runTag.replaceAll(/[^a-zA-Z0-9_-]/g, "")}`;
    try {
      const createRes = await req(`${BOTVIS_API_BASE}/connectors/mcp`, {
        method: "POST",
        body: {
          name: connName,
          transport: "http",
          url: "https://example.invalid/mcp",
          description: "Synthetic MCP verification connector",
          enabled: false,
        },
      });
      assertStatus(createRes, [200, 201], "POST /connectors/mcp");
      connectorId = createRes.json?.connector?.id ?? "";
      assertCondition(connectorId.length > 0, `Created connector missing id: ${createRes.text}`);

      const patchRes = await req(
        `${BOTVIS_API_BASE}/connectors/mcp/${encodeURIComponent(connectorId)}`,
        {
          method: "PATCH",
          body: { description: "Updated synthetic MCP verification connector" },
        },
      );
      assertStatus(patchRes, 200, "PATCH /connectors/mcp/:connectorId");
      return `connectorId=${connectorId}`;
    } finally {
      if (connectorId) {
        const delRes = await req(
          `${BOTVIS_API_BASE}/connectors/mcp/${encodeURIComponent(connectorId)}`,
          { method: "DELETE" },
        );
        assertStatus(delRes, 200, "DELETE /connectors/mcp/:connectorId (cleanup)");
      }
    }
  });

  // ── Suite 5: Data Hub & Asset Hub ──────────────────────────────────────────
  await runCheck(checks, "data_hub", "data_hub.space_table_row_crud", async () => {
    const listRes = await req(`${BOTVIS_API_BASE}/data-hub`, {
      method: "POST",
      body: { action: "list_spaces", input: {} },
    });
    assertStatus(listRes, 200, "POST /data-hub list_spaces");
    assertCondition(Array.isArray(listRes.json?.spaces), "data-hub list_spaces missing spaces[]");

    let spaceId = "";
    let tableId = "";
    try {
      const createSpaceRes = await req(`${BOTVIS_API_BASE}/data-hub`, {
        method: "POST",
        body: { action: "create_space", input: { name: `${prefix}Space` } },
      });
      assertStatus(createSpaceRes, 200, "POST /data-hub create_space");
      spaceId = createSpaceRes.json?.space?.id ?? createSpaceRes.json?.spaceId ?? "";
      assertCondition(spaceId.length > 0, `create_space missing id: ${createSpaceRes.text}`);

      const createTableRes = await req(`${BOTVIS_API_BASE}/data-hub`, {
        method: "POST",
        body: {
          action: "create_table",
          input: {
            spaceId,
            name: "verify_items",
            fields: [
              { id: "title", name: "Title", type: "text", required: true },
              { id: "score", name: "Score", type: "number" },
            ],
          },
        },
      });
      assertStatus(createTableRes, 200, "POST /data-hub create_table");
      tableId = createTableRes.json?.table?.id ?? createTableRes.json?.tableId ?? "";
      const fields = createTableRes.json?.table?.fields ?? [];
      const titleFieldId = fields[0]?.id ?? "title";
      const scoreFieldId = fields[1]?.id ?? "score";
      assertCondition(tableId.length > 0, `create_table missing id: ${createTableRes.text}`);

      const insertRes = await req(`${BOTVIS_API_BASE}/data-hub`, {
        method: "POST",
        body: {
          action: "insert",
          input: {
            spaceId,
            tableId,
            values: { [titleFieldId]: `${prefix}Row1`, [scoreFieldId]: 42 },
          },
        },
      });
      assertStatus(insertRes, 200, "POST /data-hub insert");
      const rowId =
        insertRes.json?.row?.id ?? insertRes.json?.record?.id ?? insertRes.json?.id ?? "";
      assertCondition(rowId.length > 0, `insert missing row id: ${insertRes.text}`);

      const queryRes = await req(`${BOTVIS_API_BASE}/data-hub`, {
        method: "POST",
        body: { action: "query", input: { spaceId, tableId, limit: 10 } },
      });
      assertStatus(queryRes, 200, "POST /data-hub query");
      const rows = queryRes.json?.rows ?? queryRes.json?.records ?? [];
      assertCondition(
        Array.isArray(rows) && rows.some((r) => r.id === rowId),
        `Inserted row ${rowId} not returned by query`,
      );

      const updateRes = await req(`${BOTVIS_API_BASE}/data-hub`, {
        method: "POST",
        body: {
          action: "update",
          input: { spaceId, tableId, id: rowId, values: { [scoreFieldId]: 99 } },
        },
      });
      assertStatus(updateRes, 200, "POST /data-hub update");

      const delRowRes = await req(`${BOTVIS_API_BASE}/data-hub`, {
        method: "POST",
        body: { action: "delete", input: { spaceId, tableId, id: rowId } },
      });
      assertStatus(delRowRes, 200, "POST /data-hub delete");
      return `spaces=${listRes.json.spaces.length} crudSpace=${spaceId}`;
    } finally {
      if (spaceId && tableId) {
        await req(`${BOTVIS_API_BASE}/data-hub`, {
          method: "POST",
          body: { action: "delete_table", input: { spaceId, tableId, confirm: true } },
        });
      }
      if (spaceId) {
        const delSpaceRes = await req(`${BOTVIS_API_BASE}/data-hub`, {
          method: "POST",
          body: { action: "delete_space", input: { spaceId, confirm: true } },
        });
        assertStatus(delSpaceRes, 200, "POST /data-hub delete_space (cleanup)");
      }
    }
  });

  await runCheck(checks, "data_hub", "asset_hub.endpoints", async () => {
    const [statusRes, projRes, platRes, assetsRes, pkgRes, nativeAssetsRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/asset-hub/status`),
      req(`${BOTVIS_API_BASE}/asset-hub/projects`),
      req(`${BOTVIS_API_BASE}/asset-hub/platforms`),
      req(`${BOTVIS_API_BASE}/asset-hub/assets`),
      req(`${BOTVIS_API_BASE}/asset-hub/packages`),
      req(`${BOTVIS_API_BASE}/assets`),
    ]);
    assertStatus(statusRes, 200, "GET /asset-hub/status");
    assertStatus(projRes, 200, "GET /asset-hub/projects");
    assertStatus(platRes, 200, "GET /asset-hub/platforms");
    assertStatus(assetsRes, 200, "GET /asset-hub/assets");
    assertStatus(pkgRes, 200, "GET /asset-hub/packages");
    assertStatus(nativeAssetsRes, 200, "GET /assets");
    return `assetHub=ok nativeAssets=${Array.isArray(nativeAssetsRes.json?.assets) ? nativeAssetsRes.json.assets.length : "?"}`;
  });

  // ── Suite 6: 5-Layer Memory & Knowledge Ontology ───────────────────────────
  await runCheck(checks, "memory", "memory.global_crud", async () => {
    const [allRes, globalRes, propRes, histRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/memories`),
      req(`${BOTVIS_API_BASE}/memories/global`),
      req(`${BOTVIS_API_BASE}/memory-proposals`),
      req(`${BOTVIS_API_BASE}/memories/history-optimization`),
    ]);
    assertStatus(allRes, 200, "GET /memories");
    assertStatus(globalRes, 200, "GET /memories/global");
    assertStatus(propRes, 200, "GET /memory-proposals");
    assertStatus(histRes, 200, "GET /memories/history-optimization");

    let memoryId = "";
    try {
      const createRes = await req(`${BOTVIS_API_BASE}/memories/global`, {
        method: "POST",
        body: {
          summary: `${prefix}Memory`,
          content: `Synthetic memory verification note ${runTag}`,
          category: "preference",
        },
      });
      assertStatus(createRes, [200, 201], "POST /memories/global");
      memoryId = createRes.json?.memory?.id ?? "";
      assertCondition(memoryId.length > 0, `Created memory missing id: ${createRes.text}`);

      const patchRes = await req(`${BOTVIS_API_BASE}/memories/${encodeURIComponent(memoryId)}`, {
        method: "PATCH",
        body: { summary: `${prefix}MemoryUpdated` },
      });
      assertStatus(patchRes, 200, "PATCH /memories/:memoryId");
      return `memoryId=${memoryId}`;
    } finally {
      if (memoryId) {
        const delRes = await req(`${BOTVIS_API_BASE}/memories/${encodeURIComponent(memoryId)}`, {
          method: "DELETE",
        });
        assertStatus(delRes, 200, "DELETE /memories/:memoryId (cleanup)");
      }
    }
  });

  await runCheck(checks, "ontology", "ontology.graph_and_entity_crud", async () => {
    const [graphRes, listRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/ontology/graph`),
      req(`${BOTVIS_API_BASE}/ontology/entities`),
    ]);
    assertStatus(graphRes, 200, "GET /ontology/graph");
    assertStatus(listRes, 200, "GET /ontology/entities");

    let entityId = "";
    try {
      const createRes = await req(`${BOTVIS_API_BASE}/ontology/entities`, {
        method: "POST",
        body: {
          kind: "concept",
          name: `${prefix}Concept`,
          summary: "Synthetic ontology entity verification",
        },
      });
      assertStatus(createRes, [200, 201], "POST /ontology/entities");
      entityId = createRes.json?.entity?.id ?? "";
      assertCondition(entityId.length > 0, `Created entity missing id: ${createRes.text}`);

      const detailRes = await req(
        `${BOTVIS_API_BASE}/ontology/entities/${encodeURIComponent(entityId)}/detail`,
      );
      assertStatus(detailRes, 200, "GET /ontology/entities/:id/detail");

      const patchRes = await req(
        `${BOTVIS_API_BASE}/ontology/entities/${encodeURIComponent(entityId)}`,
        {
          method: "PATCH",
          body: { summary: "Updated synthetic ontology entity" },
        },
      );
      assertStatus(patchRes, 200, "PATCH /ontology/entities/:id");
      return `entityId=${entityId}`;
    } finally {
      if (entityId) {
        const delRes = await req(
          `${BOTVIS_API_BASE}/ontology/entities/${encodeURIComponent(entityId)}`,
          { method: "DELETE" },
        );
        assertStatus(delRes, 200, "DELETE /ontology/entities/:id (cleanup)");
      }
    }
  });

  // ── Suite 7: Secret Vault (Encrypted CRUD + Non-Leakage Guard) ─────────────
  await runCheck(checks, "vault", "vault.secret_crud_and_masking", async () => {
    const [listBeforeRes, logsRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/secrets`),
      req(`${BOTVIS_API_BASE}/secrets/access-logs`),
    ]);
    assertStatus(listBeforeRes, 200, "GET /secrets");
    assertStatus(logsRes, 200, "GET /secrets/access-logs");

    let secretId = "";
    const plaintextSentinel = `bv_verify_plaintext_sentinel_${runTag}`;
    try {
      const createRes = await req(`${BOTVIS_API_BASE}/secrets`, {
        method: "POST",
        body: {
          key: `verify/e2e_${runTag}`,
          label: `${prefix}Secret`,
          value: plaintextSentinel,
          kind: "token",
          scope: "global",
        },
      });
      assertStatus(createRes, [200, 201], "POST /secrets");
      secretId = createRes.json?.secret?.id ?? "";
      assertCondition(secretId.length > 0, `Created secret missing id: ${createRes.text}`);
      assertCondition(
        !createRes.text.includes(plaintextSentinel),
        "SECURITY VIOLATION: POST /secrets echoed plaintext secret value!",
      );

      const listAfterRes = await req(`${BOTVIS_API_BASE}/secrets`);
      assertStatus(listAfterRes, 200, "GET /secrets (after create)");
      assertCondition(
        !listAfterRes.text.includes(plaintextSentinel),
        "SECURITY VIOLATION: GET /secrets leaked plaintext secret value!",
      );

      const patchRes = await req(`${BOTVIS_API_BASE}/secrets/${encodeURIComponent(secretId)}`, {
        method: "PATCH",
        body: { label: `${prefix}SecretUpdated` },
      });
      assertStatus(patchRes, 200, "PATCH /secrets/:secretId");
      return `secretId=${secretId} masked=true`;
    } finally {
      if (secretId) {
        const delRes = await req(`${BOTVIS_API_BASE}/secrets/${encodeURIComponent(secretId)}`, {
          method: "DELETE",
        });
        assertStatus(delRes, 200, "DELETE /secrets/:secretId (cleanup)");
      }
    }
  });

  // ── Suite 8: Tasks, Schedules & Quick Commands ─────────────────────────────
  await runCheck(checks, "tasks", "tasks.list_and_inbox", async () => {
    const [tasksRes, inboxRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/tasks`),
      req(`${BOTVIS_API_BASE}/tasks/inbox`),
    ]);
    assertStatus(tasksRes, 200, "GET /tasks");
    assertStatus(inboxRes, 200, "GET /tasks/inbox");
    return `tasks=${Array.isArray(tasksRes.json?.tasks) ? tasksRes.json.tasks.length : "?"}`;
  });

  await runCheck(checks, "schedules", "schedules.crud", async () => {
    const [listRes, occRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/schedules`),
      req(`${BOTVIS_API_BASE}/schedules/occurrences`),
    ]);
    assertStatus(listRes, 200, "GET /schedules");
    assertStatus(occRes, 200, "GET /schedules/occurrences");

    let scheduleId = "";
    try {
      const createRes = await req(`${BOTVIS_API_BASE}/schedules`, {
        method: "POST",
        body: {
          name: `${prefix}Schedule`,
          promptTemplate: "Automated verification schedule (disabled)",
          cron: "0 4 31 2 *",
          botId: defaultBotId,
          enabled: false,
        },
      });
      assertStatus(createRes, [200, 201], "POST /schedules");
      scheduleId = createRes.json?.schedule?.id ?? "";
      assertCondition(scheduleId.length > 0, `Created schedule missing id: ${createRes.text}`);

      const patchRes = await req(`${BOTVIS_API_BASE}/schedules/${encodeURIComponent(scheduleId)}`, {
        method: "PATCH",
        body: { name: `${prefix}ScheduleUpdated`, enabled: false },
      });
      assertStatus(patchRes, 200, "PATCH /schedules/:scheduleId");
      return `scheduleId=${scheduleId}`;
    } finally {
      if (scheduleId) {
        const delRes = await req(`${BOTVIS_API_BASE}/schedules/${encodeURIComponent(scheduleId)}`, {
          method: "DELETE",
        });
        assertStatus(delRes, 200, "DELETE /schedules/:scheduleId (cleanup)");
      }
    }
  });

  await runCheck(checks, "quick_commands", "quick_commands.crud", async () => {
    const [listRes, propRes, bgRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/quick-commands`),
      req(`${BOTVIS_API_BASE}/quick-command-proposals`),
      req(`${BOTVIS_API_BASE}/background-runs`),
    ]);
    assertStatus(listRes, 200, "GET /quick-commands");
    assertStatus(propRes, 200, "GET /quick-command-proposals");
    assertStatus(bgRes, 200, "GET /background-runs");

    let commandId = "";
    try {
      const createRes = await req(`${BOTVIS_API_BASE}/quick-commands`, {
        method: "POST",
        body: {
          scope: "bot",
          botId: defaultBotId,
          name: `${prefix}QuickCmd`,
          command: "echo botvis-verify",
          category: "custom",
        },
      });
      assertStatus(createRes, [200, 201], "POST /quick-commands");
      commandId = createRes.json?.command?.id ?? createRes.json?.quickCommand?.id ?? "";
      assertCondition(commandId.length > 0, `Created quick command missing id: ${createRes.text}`);

      const patchRes = await req(
        `${BOTVIS_API_BASE}/quick-commands/${encodeURIComponent(commandId)}`,
        {
          method: "PATCH",
          body: { description: "Updated verification quick command" },
        },
      );
      assertStatus(patchRes, 200, "PATCH /quick-commands/:commandId");
      return `commandId=${commandId}`;
    } finally {
      if (commandId) {
        const delRes = await req(
          `${BOTVIS_API_BASE}/quick-commands/${encodeURIComponent(commandId)}`,
          { method: "DELETE" },
        );
        assertStatus(delRes, 200, "DELETE /quick-commands/:commandId (cleanup)");
      }
    }
  });

  // ── Suite 9: Bot Store, OS Platform, Discovery, Providers & Governance ─────
  await runCheck(checks, "platform", "bot_store_and_os_platform", async () => {
    const [storeRes, packsRes, bundlesRes, dbRes, sysRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/bot-store/listings`),
      req(`${BOTVIS_API_BASE}/packs`),
      req(`${BOTVIS_API_BASE}/ui-bundles`),
      req(`${BOTVIS_API_BASE}/business-db/status`),
      req(`${BOTVIS_API_BASE}/managed-systems`),
    ]);
    assertStatus(storeRes, 200, "GET /bot-store/listings");
    assertStatus(packsRes, 200, "GET /packs");
    assertStatus(bundlesRes, 200, "GET /ui-bundles");
    assertStatus(dbRes, 200, "GET /business-db/status");
    assertStatus(sysRes, 200, "GET /managed-systems");
    return `store=${storeRes.status} packs=${Array.isArray(packsRes.json?.packs) ? packsRes.json.packs.length : "?"} systems=${Array.isArray(sysRes.json?.systems) ? sysRes.json.systems.length : "?"}`;
  });

  await runCheck(
    checks,
    "platform",
    "platform.bot_store_pack_install_smoke_and_uninstall",
    async () => {
      const packSlug = `verify-pack-${runTag
        .toLowerCase()
        .replaceAll(/[^a-z0-9-]/g, "")
        .slice(0, 20)}`;
      let packInstanceId = "";
      try {
        const installRes = await req(`${BOTVIS_API_BASE}/packs/install`, {
          method: "POST",
          body: {
            source: "file",
            acceptPermissions: true,
            allowIncompatibleOs: true,
            manifest: {
              schemaVersion: 2,
              slug: packSlug,
              name: `${prefix}Pack`,
              version: "1.0.0",
              description: "Automated store pack install verification",
              category: "productivity",
              kind: "single",
              os: ["darwin", "win32", "linux"],
              permissions: {
                directories: [],
                outboundDomains: [],
                secrets: [],
                connectors: [],
                defaultPermissionMode: "standard",
              },
              capabilitySlots: [],
              dependencies: [],
              bots: [
                {
                  logicalKey: "assistant",
                  name: `${prefix}PackBot`,
                  role: "primary",
                  instructions: "Verify pack install and smoke test.",
                },
              ],
            },
          },
        });
        assertStatus(installRes, [200, 201], "POST /packs/install");
        packInstanceId =
          installRes.json?.pack?.packInstanceId ??
          installRes.json?.result?.pack?.packInstanceId ??
          "";
        assertCondition(
          packInstanceId.length > 0,
          `Installed pack missing packInstanceId: ${installRes.text}`,
        );

        const smokeRes = await req(
          `${BOTVIS_API_BASE}/packs/${encodeURIComponent(packInstanceId)}/smoke-test`,
          { method: "POST", body: {} },
        );
        assertStatus(smokeRes, 200, "POST /packs/:packInstanceId/smoke-test");
        assertCondition(
          smokeRes.json?.result?.passed !== false,
          `Pack smoke test failed: ${smokeRes.text}`,
        );
        return `packInstanceId=${packInstanceId}`;
      } finally {
        if (packInstanceId) {
          const uninstallRes = await req(
            `${BOTVIS_API_BASE}/packs/${encodeURIComponent(packInstanceId)}/uninstall`,
            {
              method: "POST",
              body: { dataDisposition: "purge", memoryDisposition: "purge" },
            },
          );
          assertStatus(uninstallRes, 200, "POST /packs/:packInstanceId/uninstall (cleanup)");
        }
      }
    },
  );

  await runCheck(checks, "platform", "platform.managed_app_launch_and_proxy_non_401", async () => {
    const appSlug = `verify-app-${runTag
      .toLowerCase()
      .replaceAll(/[^a-z0-9-]/g, "")
      .slice(0, 20)}`;
    let systemId = "";
    try {
      const createRes = await req(`${BOTVIS_API_BASE}/managed-systems`, {
        method: "POST",
        body: {
          botId: defaultBotId,
          slug: appSlug,
          name: `${prefix}StoreApp`,
          scaffold: true,
          autoStartNow: true,
        },
      });
      assertStatus(createRes, [200, 201], "POST /managed-systems");
      systemId = createRes.json?.system?.id ?? "";
      assertCondition(systemId.length > 0, `Created managed app missing id: ${createRes.text}`);
      assertCondition(
        createRes.json?.system?.status === "running",
        `Managed app did not start cleanly: ${createRes.text}`,
      );
      const proxyBasePath =
        createRes.json?.system?.proxyBasePath || `${BOTVIS_API_BASE}/apps/${appSlug}`;

      const [rootRes, healthRes, toolsRes] = await Promise.all([
        req(`${proxyBasePath}/`, { timeoutMs: 20000 }),
        req(`${proxyBasePath}/health`, { timeoutMs: 20000 }),
        req(`${BOTVIS_API_BASE}/managed-systems/${encodeURIComponent(systemId)}/tools`),
      ]);
      assertCondition(
        rootRes.status !== 401 && healthRes.status !== 401,
        `Managed app proxy returned HTTP 401 (loopback/gateway auth failure): root=${rootRes.status} health=${healthRes.status}`,
      );
      assertStatus(rootRes, 200, `GET ${proxyBasePath}/`);
      assertStatus(healthRes, 200, `GET ${proxyBasePath}/health`);
      assertCondition(
        rootRes.text.length > 20,
        `Managed app root HTML unexpectedly short (${rootRes.text.length} bytes)`,
      );
      assertStatus(toolsRes, 200, "GET /managed-systems/:systemId/tools");
      return `systemId=${systemId} proxy=${proxyBasePath} rootLen=${rootRes.text.length}`;
    } finally {
      if (systemId) {
        const delRes = await req(
          `${BOTVIS_API_BASE}/managed-systems/${encodeURIComponent(systemId)}?removeFiles=true`,
          { method: "DELETE" },
        );
        assertStatus(delRes, 200, "DELETE /managed-systems/:systemId (cleanup)");
      }
    }
  });

  await runCheck(checks, "platform", "discovery_and_projects", async () => {
    const [groupsRes, searchRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/project-root-groups`),
      req(`${BOTVIS_API_BASE}/projects/search`),
    ]);
    assertStatus(groupsRes, 200, "GET /project-root-groups");
    assertStatus(searchRes, 200, "GET /projects/search");
    return `rootGroups=${Array.isArray(groupsRes.json?.groups) ? groupsRes.json.groups.length : "?"}`;
  });

  await runCheck(checks, "platform", "providers_accounts_and_gateway", async () => {
    const [provRes, accRes, stateRes, capRes, gtRes, codexRes, claudeRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/providers`),
      req(`${BOTVIS_API_BASE}/accounts`),
      req(`${BOTVIS_API_BASE}/account/state`),
      req(`${BOTVIS_API_BASE}/capabilities/catalog`),
      req(`${BOTVIS_API_BASE}/providers/gettoken/status`),
      req(`${BOTVIS_API_BASE}/providers/codex-official/status`),
      req(`${BOTVIS_API_BASE}/providers/claude-official/status`),
    ]);
    assertStatus(provRes, 200, "GET /providers");
    assertStatus(accRes, 200, "GET /accounts");
    assertStatus(stateRes, 200, "GET /account/state");
    assertStatus(capRes, 200, "GET /capabilities/catalog");
    assertStatus(gtRes, 200, "GET /providers/gettoken/status");
    assertStatus(codexRes, 200, "GET /providers/codex-official/status");
    assertStatus(claudeRes, 200, "GET /providers/claude-official/status");
    return "providers+accounts+capabilities+gettoken+codex+claude=ok";
  });

  await runCheck(checks, "platform", "governance_ssh_feedback", async () => {
    const [approvalsRes, auditRes, sshRes, feedbackRes] = await Promise.all([
      req(`${BOTVIS_API_BASE}/approvals`),
      req(`${BOTVIS_API_BASE}/audit`),
      req(`${BOTVIS_API_BASE}/ssh-hosts`),
      req(`${BOTVIS_API_BASE}/feedback`),
    ]);
    assertStatus(approvalsRes, 200, "GET /approvals");
    assertStatus(auditRes, 200, "GET /audit");
    assertStatus(sshRes, 200, "GET /ssh-hosts");
    assertStatus(feedbackRes, 200, "GET /feedback");
    return "approvals+audit+ssh+feedback=ok";
  });

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  return {
    healthOk,
    serverVersion,
    pairCode,
    defaultBotId,
    checks,
    passed,
    failed,
    total: checks.length,
  };
}

/**
 * Executes real-browser Playwright UI verification across all core Botvis routes & interactive dialogs.
 * @param {{ baseUrl: string; vm: string; outDir: string; pairCode?: string }} options
 */
export async function runCoreUiVerification({ baseUrl, vm, outDir, pairCode = "" }) {
  NodeFS.mkdirSync(outDir, { recursive: true });
  const pw = require(NodePath.join(REPO_ROOT, "apps", "server", "node_modules", "playwright-core"));

  /** @type {string[]} */
  const pageErrors = [];
  /** @type {string[]} */
  const consoleErrors = [];
  /** @type {string[]} */
  const failed5xx = [];
  /** @type {UiCheckResult[]} */
  const uiChecks = [];

  const browser = await pw.chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "dark",
    });
    const page = await context.newPage();

    page.on("pageerror", (err) => pageErrors.push(String(err)));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (!text.includes("favicon") && !text.includes("net::ERR_ABORTED")) {
          consoleErrors.push(text);
        }
      }
    });
    page.on("response", (res) => {
      if (res.status() >= 500 && !res.url().includes("/favicon")) {
        failed5xx.push(`${res.status()} ${res.url()}`);
      }
    });

    const settle = async (ms = 1800) => {
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await page.waitForTimeout(ms);
    };
    const dismissOnboardingIfOpen = async () => {
      const laterBtn = page.locator('button:has-text("Later"), button:has-text("稍后")').first();
      if (await laterBtn.isVisible().catch(() => false)) {
        await laterBtn.click().catch(() => {});
        await page.waitForTimeout(400);
      }
    };
    const assertPageRendered = async (label) => {
      const bodyText = await page.evaluate(() => (document.body?.innerText || "").trim());
      if (bodyText.length < 10) {
        throw new Error(`${label}: page rendered blank/minimal text (${bodyText.length} chars)`);
      }
      if (/Something went wrong|Unhandled Runtime Error/i.test(bodyText)) {
        throw new Error(`${label}: error boundary text detected`);
      }
      return bodyText.length;
    };

    // Establish authenticated browser session
    await page.goto(`${baseUrl}/healthz`, { waitUntil: "domcontentloaded", timeout: 15000 });
    if (pairCode) {
      await page.evaluate(async (code) => {
        await fetch("/api/auth/browser-session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ credential: code }),
        });
      }, pairCode);
    }

    /**
     * @param {string} name
     * @param {string} route
     * @param {string} shotFile
     * @param {() => Promise<string | void>} [afterLoad]
     */
    const verifyRoute = async (name, route, shotFile, afterLoad) => {
      const startedAt = Date.now();
      const screenshotPath = NodePath.join(outDir, `${vm}-${shotFile}`);
      try {
        await page.goto(`${baseUrl}${route}`, { waitUntil: "domcontentloaded", timeout: 30000 });
        await settle(route === "/" ? 2600 : 1800);
        await dismissOnboardingIfOpen();
        const chars = await assertPageRendered(name);
        let extra = "";
        if (afterLoad) {
          extra = (await afterLoad()) || "";
        }
        await page.screenshot({ path: screenshotPath });
        uiChecks.push({
          route,
          name,
          ok: true,
          durationMs: Date.now() - startedAt,
          screenshot: screenshotPath,
          detail: `textLen=${chars}${extra ? ` ${extra}` : ""}`,
        });
      } catch (err) {
        await page.screenshot({ path: screenshotPath }).catch(() => {});
        uiChecks.push({
          route,
          name,
          ok: false,
          durationMs: Date.now() - startedAt,
          screenshot: screenshotPath,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };

    // 1. Chat Hub + Model Picker + GetToken monitor + Proactive tab check
    await verifyRoute("chat_hub", "/", "01-chat.png", async () => {
      const details = [];
      const modelTrigger = page
        .locator(
          'button[aria-haspopup="menu"]:has-text("Claude"), button[aria-haspopup="menu"]:has-text("Codex"), button[aria-haspopup="dialog"]:has-text("Claude"), button[aria-haspopup="dialog"]:has-text("Codex"), button:has-text("Claude Code -"), button:has-text("MiniMax-M4"), button:has-text("gpt-6-astra")',
        )
        .last();
      if (await modelTrigger.isVisible().catch(() => false)) {
        await modelTrigger.click().catch(() => {});
        await page.waitForTimeout(1000);
        await page.screenshot({ path: NodePath.join(outDir, `${vm}-02-model-picker.png`) });
        details.push("modelPicker=open");
        const getTokenRail = page
          .locator('button[aria-label*="GetToken" i], button[title*="GetToken" i]')
          .first();
        if (await getTokenRail.isVisible().catch(() => false)) {
          await getTokenRail.click().catch(() => {});
          await page.waitForTimeout(1200);
          await page.screenshot({ path: NodePath.join(outDir, `${vm}-02b-gettoken-monitor.png`) });
          details.push("getTokenMonitor=open");
        }
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(300);
      }

      // Open Proactive Assistant tab via Customize banner or Bot settings if available
      const customizeProactiveBtn = page
        .locator('button:has-text("Customize"), button:has-text("自定义")')
        .first();
      if (await customizeProactiveBtn.isVisible().catch(() => false)) {
        await customizeProactiveBtn.click().catch(() => {});
        await page.waitForTimeout(1000);
        await page.screenshot({ path: NodePath.join(outDir, `${vm}-02c-proactive-tab.png`) });
        details.push("proactiveTab=open");
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(250);
      } else {
        const botSettingsBtn = page
          .locator(
            'button[aria-label*="Bot settings" i], button[title*="Bot settings" i], button:has-text("Proactive"), button:has-text("主动助手")',
          )
          .first();
        if (await botSettingsBtn.isVisible().catch(() => false)) {
          await botSettingsBtn.click().catch(() => {});
          await page.waitForTimeout(800);
          const proactiveTab = page
            .locator('button:has-text("Proactive"), button:has-text("主动助手")')
            .first();
          if (await proactiveTab.isVisible().catch(() => false)) {
            await proactiveTab.click().catch(() => {});
            await page.waitForTimeout(900);
            await page.screenshot({ path: NodePath.join(outDir, `${vm}-02c-proactive-tab.png`) });
            details.push("proactiveTab=open");
          }
          await page.keyboard.press("Escape").catch(() => {});
          await page.waitForTimeout(250);
        }
      }
      return details.join(" ");
    });

    // 2. Asset Hub + Data Hub tab
    await verifyRoute("asset_and_data_hub", "/asset-hub", "03-data-hub.png", async () => {
      const dataTab = page
        .locator('button:has-text("Data tables"), button:has-text("数据表")')
        .first();
      if (await dataTab.isVisible().catch(() => false)) {
        await dataTab.click();
        await page.waitForTimeout(1200);
        return "dataTab=clicked";
      }
      return "dataTab=default";
    });

    // 3. Bot Store + Detail
    await verifyRoute("bot_store", "/bot-store", "04-bot-store.png", async () => {
      const detailBtn = page
        .locator('button:has-text("Details & Deps"), button:has-text("详情")')
        .first();
      if (await detailBtn.isVisible().catch(() => false)) {
        await detailBtn.click().catch(() => {});
        await page.waitForTimeout(1000);
        await page.screenshot({ path: NodePath.join(outDir, `${vm}-05-bot-store-detail.png`) });
        return "detail=opened";
      }
      return "detail=none";
    });

    // 4. Settings -> Providers
    await verifyRoute("settings_providers", "/settings/providers", "06-providers.png");

    // 5. Connectors & Unified MCP Gateway (+ Migration dialog check)
    await verifyRoute("connectors_mcp_gateway", "/connectors", "07-connectors.png", async () => {
      const migrateBtn = page
        .locator(
          'button[data-mcp-migration-button], button:has-text("Gateway"), button:has-text("网关托管")',
        )
        .first();
      if (await migrateBtn.isVisible().catch(() => false)) {
        await migrateBtn.click().catch(() => {});
        await page.waitForTimeout(1000);
        const dialogVisible = await page
          .locator("[data-mcp-migration-dialog]")
          .isVisible()
          .catch(() => false);
        await page.screenshot({ path: NodePath.join(outDir, `${vm}-07b-mcp-migration.png`) });
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(250);
        return dialogVisible ? "migrationDialog=opened" : "migrationDialog=clicked";
      }
      return "migrationDialog=notVisible";
    });

    // 6. Core Navigation Views
    await verifyRoute("inbox", "/inbox", "08-inbox.png");
    await verifyRoute("portfolio", "/portfolio", "09-portfolio.png");
    await verifyRoute("schedules", "/schedules", "10-schedules.png");
    await verifyRoute("ontology", "/ontology", "11-ontology.png");
    await verifyRoute("vault", "/vault", "12-vault.png");
    await verifyRoute("approvals", "/approvals", "13-approvals.png");
    await verifyRoute("assets", "/assets", "14-assets.png");
    await verifyRoute("settings_connections", "/settings/connections", "15-connections.png");
    await verifyRoute("settings_botvis_account", "/settings/botvis-account", "16-account.png");
  } finally {
    await browser.close();
  }

  return {
    uiChecks,
    uiPassed: uiChecks.filter((c) => c.ok).length,
    uiFailed: uiChecks.filter((c) => !c.ok).length,
    pageErrors,
    consoleErrors,
    failed5xx,
  };
}

function extractItems(json, ...keys) {
  for (const key of keys) {
    if (Array.isArray(json?.[key])) return json[key];
  }
  return [];
}

function extractReadyAccountIds(json) {
  return extractItems(json, "accounts", "items")
    .filter((a) => a && typeof a.id === "string" && a.status !== "error" && a.disabled !== true)
    .map((a) => a.id);
}

function extractReadyProviderIds(json) {
  return extractItems(json, "providers", "items")
    .filter(
      (p) =>
        p &&
        (typeof p.instanceId === "string" || typeof p.id === "string") &&
        p.status !== "error" &&
        p.enabled !== false,
    )
    .map((p) => p.instanceId ?? p.id);
}

function extractBotIds(json) {
  return extractItems(json, "bots", "items")
    .filter((b) => b && typeof b.id === "string" && !b.id.startsWith("__botvis_verify_"))
    .map((b) => b.id);
}

/**
 * Captures pre-upgrade accounts, providers, relay link, bots, and a sentinel memory
 * so post-upgrade verification can prove real user state survived.
 */
export async function capturePreUpgradeSnapshot({ baseUrl, extraHeaders = {}, runTag }) {
  const tag = runTag ?? `${Date.now().toString(36)}_${NodeCrypto.randomBytes(3).toString("hex")}`;
  const req = (path, opts = {}) =>
    requestJson(baseUrl, path, {
      ...opts,
      headers: { ...extraHeaders, ...opts.headers },
    });

  const [healthRes, accountStateRes, accountsRes, providersRes, botsRes] = await Promise.all([
    req("/healthz"),
    req(`${BOTVIS_API_BASE}/account/state`),
    req(`${BOTVIS_API_BASE}/accounts`),
    req(`${BOTVIS_API_BASE}/providers`),
    req(`${BOTVIS_API_BASE}/bots`),
  ]);
  assertStatus(healthRes, 200, "GET /healthz (pre-upgrade)");
  assertStatus(accountStateRes, 200, "GET /account/state (pre-upgrade)");
  assertStatus(accountsRes, 200, "GET /accounts (pre-upgrade)");
  assertStatus(providersRes, 200, "GET /providers (pre-upgrade)");
  assertStatus(botsRes, 200, "GET /bots (pre-upgrade)");

  const sentinelSummary = `__botvis_upgrade_sentinel_${tag}__`;
  const memRes = await req(`${BOTVIS_API_BASE}/memories/global`, {
    method: "POST",
    body: {
      summary: sentinelSummary,
      content: "Pre-upgrade preservation sentinel",
      category: "preference",
    },
  });
  assertStatus(memRes, [200, 201], "POST /memories/global (pre-upgrade sentinel)");
  const sentinelMemoryId = memRes.json?.memory?.id ?? "";
  assertCondition(
    sentinelMemoryId.length > 0,
    `Pre-upgrade sentinel memory missing id: ${memRes.text}`,
  );

  return {
    capturedAt: new Date().toISOString(),
    serverVersion: healthRes.json?.upstream?.serverVersion ?? null,
    relayLinked: Boolean(healthRes.json?.relay?.linked),
    environmentId: healthRes.json?.upstream?.environmentId ?? null,
    accountConnected: Boolean(
      accountStateRes.json?.state?.connected ?? accountStateRes.json?.connected,
    ),
    readyAccountIds: extractReadyAccountIds(accountsRes.json),
    readyProviderIds: extractReadyProviderIds(providersRes.json),
    botIds: extractBotIds(botsRes.json),
    sentinelMemoryId,
    sentinelSummary,
  };
}

/**
 * Verifies relay link, environment identity, accounts, providers, bots, and sentinel memory
 * remained intact across an in-place upgrade, always cleaning up the sentinel memory.
 */
export async function verifyPostUpgradePreservation({ baseUrl, extraHeaders = {}, preSnapshot }) {
  const req = (path, opts = {}) =>
    requestJson(baseUrl, path, {
      ...opts,
      headers: { ...extraHeaders, ...opts.headers },
    });

  const failures = [];
  let postVersion = null;
  let sentinelFound = false;
  try {
    const [healthRes, accountStateRes, accountsRes, providersRes, botsRes, memoriesRes] =
      await Promise.all([
        req("/healthz"),
        req(`${BOTVIS_API_BASE}/account/state`),
        req(`${BOTVIS_API_BASE}/accounts`),
        req(`${BOTVIS_API_BASE}/providers`),
        req(`${BOTVIS_API_BASE}/bots`),
        req(`${BOTVIS_API_BASE}/memories/global`),
      ]);
    assertStatus(healthRes, 200, "GET /healthz (post-upgrade)");
    assertStatus(accountStateRes, 200, "GET /account/state (post-upgrade)");
    assertStatus(accountsRes, 200, "GET /accounts (post-upgrade)");
    assertStatus(providersRes, 200, "GET /providers (post-upgrade)");
    assertStatus(botsRes, 200, "GET /bots (post-upgrade)");
    assertStatus(memoriesRes, 200, "GET /memories/global (post-upgrade)");

    postVersion = healthRes.json?.upstream?.serverVersion ?? null;
    const postRelayLinked = Boolean(healthRes.json?.relay?.linked);
    const postEnvironmentId = healthRes.json?.upstream?.environmentId ?? null;
    const postAccountConnected = Boolean(
      accountStateRes.json?.state?.connected ?? accountStateRes.json?.connected,
    );

    if (preSnapshot.relayLinked && !postRelayLinked) {
      failures.push("relay link lost after upgrade");
    }
    if (
      preSnapshot.environmentId &&
      postEnvironmentId &&
      preSnapshot.environmentId !== postEnvironmentId
    ) {
      failures.push(
        `environmentId changed after upgrade (${preSnapshot.environmentId} -> ${postEnvironmentId})`,
      );
    }
    if (preSnapshot.accountConnected && !postAccountConnected) {
      failures.push("Botvis account connected state regressed to false");
    }

    const postAccountIds = new Set(extractReadyAccountIds(accountsRes.json));
    const missingAccounts = preSnapshot.readyAccountIds.filter((id) => !postAccountIds.has(id));
    if (missingAccounts.length > 0) {
      failures.push(`accounts lost or errored after upgrade: ${missingAccounts.join(", ")}`);
    }

    const postProviderIds = new Set(extractReadyProviderIds(providersRes.json));
    const missingProviders = preSnapshot.readyProviderIds.filter((id) => !postProviderIds.has(id));
    if (missingProviders.length > 0) {
      failures.push(`providers lost or errored after upgrade: ${missingProviders.join(", ")}`);
    }

    const postBotIds = new Set(extractBotIds(botsRes.json));
    const missingBots = preSnapshot.botIds.filter((id) => !postBotIds.has(id));
    if (missingBots.length > 0) {
      failures.push(`bots missing after upgrade: ${missingBots.join(", ")}`);
    }

    const memories = extractItems(memoriesRes.json, "memories", "items");
    sentinelFound =
      Boolean(preSnapshot.sentinelMemoryId) &&
      memories.some(
        (m) =>
          m && (m.id === preSnapshot.sentinelMemoryId || m.summary === preSnapshot.sentinelSummary),
      );
    if (preSnapshot.sentinelMemoryId && !sentinelFound) {
      failures.push("pre-upgrade sentinel memory lost across upgrade");
    }
  } finally {
    if (preSnapshot.sentinelMemoryId) {
      await req(`${BOTVIS_API_BASE}/memories/${encodeURIComponent(preSnapshot.sentinelMemoryId)}`, {
        method: "DELETE",
      }).catch(() => {});
    }
  }

  return {
    ok: failures.length === 0,
    preVersion: preSnapshot.serverVersion,
    postVersion,
    preservedAccounts: preSnapshot.readyAccountIds.length,
    preservedProviders: preSnapshot.readyProviderIds.length,
    preservedBots: preSnapshot.botIds.length,
    sentinelVerified: Boolean(preSnapshot.sentinelMemoryId) && sentinelFound,
    failures,
    ...(failures.length > 0 ? { error: failures.join("; ") } : {}),
  };
}

export function normalizeVerifyVersion(raw) {
  return String(raw ?? "")
    .trim()
    .replace(/^[vV]/u, "");
}

/**
 * Evaluates strict VM verification gates (UI coverage, version match, upgrade preservation,
 * and runtime errors), returning explicit failure reasons.
 */
export function evaluateVmVerificationGate(summary, options = {}) {
  const reasons = [];
  if (summary?.healthOk !== true) {
    reasons.push("healthz not ready");
  }
  if (
    typeof summary?.apiTotal !== "number" ||
    summary.apiTotal <= 0 ||
    summary.apiFailed !== 0 ||
    summary.apiPassed !== summary.apiTotal
  ) {
    reasons.push(
      `api checks failed or incomplete (${summary?.apiPassed ?? 0}/${summary?.apiTotal ?? 0}, failed=${summary?.apiFailed ?? "?"})`,
    );
  }

  const allowSkipUi = options.allowSkipUi === true;
  if ((summary?.uiFailed ?? 0) !== 0) {
    reasons.push(`ui checks reported failures (${summary.uiFailed})`);
  }
  if (!allowSkipUi) {
    if (summary?.skipUi) {
      reasons.push("ui verification was skipped");
    } else if (!Array.isArray(summary?.uiChecks) || summary.uiChecks.length === 0) {
      reasons.push("no ui checks executed");
    } else if ((summary.uiPassed ?? 0) !== summary.uiChecks.length) {
      reasons.push(`ui checks incomplete (${summary.uiPassed ?? 0}/${summary.uiChecks.length})`);
    }
  }

  const expectedVersion = normalizeVerifyVersion(
    options.expectedVersion ?? summary?.expectedVersion ?? "",
  );
  if (options.requireExpectedVersion === true && !expectedVersion) {
    reasons.push("expectedVersion is required");
  }
  if (expectedVersion) {
    const actualVersion = normalizeVerifyVersion(summary?.serverVersion ?? "");
    if (!actualVersion || actualVersion !== expectedVersion) {
      reasons.push(
        `serverVersion mismatch: expected ${expectedVersion}, got ${summary?.serverVersion ?? "null"}`,
      );
    }
  }

  if (
    summary?.upgradeVerification &&
    summary.upgradeVerification.required !== false &&
    summary.upgradeVerification.ok !== true
  ) {
    reasons.push(`upgrade verification failed: ${summary.upgradeVerification.error || "not ok"}`);
  }

  if ((summary?.pageErrors?.length ?? 0) > 0) {
    reasons.push(`pageErrors=${summary.pageErrors.length}`);
  }
  if ((summary?.consoleErrors?.length ?? 0) > 0) {
    reasons.push(`consoleErrors=${summary.consoleErrors.length}`);
  }
  if ((summary?.failed5xx?.length ?? 0) > 0) {
    reasons.push(`failed5xx=${summary.failed5xx.length}`);
  }

  return { passed: reasons.length === 0, reasons };
}

export function isVmVerificationPassed(summary, options = {}) {
  return evaluateVmVerificationGate(summary, options).passed;
}

export function formatVerificationMarkdown(results, gateOptions = {}) {
  const lines = [
    "# Botvis Dual-VM Core Verification Report",
    "",
    `Generated at: ${new Date().toISOString()}`,
    "",
    "| VM | Host | Version | API Checks | UI Checks | Page Errors | Console Errors | 5xx | Result |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const r of results) {
    const gate = evaluateVmVerificationGate(r, gateOptions);
    const uiCol = r.skipUi ? "skipped" : `${r.uiPassed ?? 0}/${(r.uiChecks ?? []).length}`;
    lines.push(
      `| ${r.vm} | ${r.host} | ${r.serverVersion ?? "-"} | ${r.apiPassed}/${r.apiTotal} | ${uiCol} | ${r.pageErrors.length} | ${r.consoleErrors.length} | ${r.failed5xx.length} | ${gate.passed ? "PASS" : "FAIL"} |`,
    );
  }

  for (const r of results) {
    const gate = evaluateVmVerificationGate(r, gateOptions);
    lines.push("", `## ${r.vm} (${r.host})`, "");
    const provenance = [];
    if (r.gitSha) provenance.push(`- Git SHA: \`${r.gitSha}\``);
    if (typeof r.gitDirty === "boolean")
      provenance.push(`- Working Tree: \`${r.gitDirty ? "dirty" : "clean"}\``);
    if (r.expectedVersion) provenance.push(`- Expected Version: \`${r.expectedVersion}\``);
    if (r.artifactSha256) provenance.push(`- Artifact SHA-256: \`${r.artifactSha256}\``);
    if (r.winAmd64Sha256) provenance.push(`- Win x64 SHA-256: \`${r.winAmd64Sha256}\``);
    if (r.upgradeVerification) {
      const uv = r.upgradeVerification;
      provenance.push(
        `- Upgrade Preservation: \`${uv.ok ? "PASS" : "FAIL"}\` (${uv.preVersion ?? "fresh"} -> ${uv.postVersion ?? r.serverVersion ?? "?"}, sentinel=${Boolean(uv.sentinelVerified)}, webBundleMatched=${uv.webBundleMatched ?? "n/a"})`,
      );
    }
    if (gate.reasons.length > 0) {
      provenance.push(`- Gate Reasons: ${gate.reasons.join("; ")}`);
    }
    if (provenance.length > 0) {
      lines.push("### Provenance & Gate", "", ...provenance, "");
    }
    lines.push("### API & Core Feature Checks", "");
    for (const c of r.apiChecks ?? []) {
      const mark = c.ok ? "PASS" : "FAIL";
      const info = c.ok ? c.detail || "" : c.error || "failed";
      lines.push(`- [${mark}] \`${c.id}\` (${c.durationMs}ms)${info ? ` - ${info}` : ""}`);
    }
    if (!r.skipUi && Array.isArray(r.uiChecks) && r.uiChecks.length > 0) {
      lines.push("", "### UI Route & Interaction Checks", "");
      for (const u of r.uiChecks) {
        const mark = u.ok ? "PASS" : "FAIL";
        const info = u.ok ? u.detail || "" : u.error || "failed";
        lines.push(
          `- [${mark}] \`${u.name}\` (\`${u.route}\`, ${u.durationMs}ms)${info ? ` - ${info}` : ""}`,
        );
      }
    }
    if (r.pageErrors.length > 0 || r.consoleErrors.length > 0 || r.failed5xx.length > 0) {
      lines.push("", "### Runtime Errors", "");
      for (const e of r.pageErrors) lines.push(`- pageerror: ${e}`);
      for (const e of r.consoleErrors) lines.push(`- console.error: ${e}`);
      for (const e of r.failed5xx) lines.push(`- HTTP 5xx: ${e}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

async function main() {
  const args = process.argv.slice(2);
  let baseUrl = "http://127.0.0.1:3773";
  let secret = process.env.BOTVIS_LOCAL_SECRET || "";
  let outDir = NodePath.join(REPO_ROOT, "dist", "core-verify-report");
  let skipUi = false;
  let allowSkipUi = false;
  let expectedVersion = "";
  let vm = "local";

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--base-url" && args[i + 1]) baseUrl = args[++i].replace(/\/+$/u, "");
    else if (arg === "--secret" && args[i + 1]) secret = args[++i];
    else if (arg === "--out-dir" && args[i + 1]) outDir = NodePath.resolve(args[++i]);
    else if (arg === "--vm" && args[i + 1]) vm = args[++i];
    else if (arg === "--expected-version" && args[i + 1]) expectedVersion = args[++i];
    else if (arg.startsWith("--expected-version="))
      expectedVersion = arg.slice("--expected-version=".length);
    else if (arg === "--skip-ui") skipUi = true;
    else if (arg === "--allow-skip-ui") allowSkipUi = true;
    else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: node scripts/vm-core-verify.mjs [--base-url URL] [--secret SECRET] [--out-dir DIR] [--vm NAME] [--expected-version VER] [--skip-ui] [--allow-skip-ui]",
      );
      return;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const gateOptions = {
    allowSkipUi: allowSkipUi || skipUi,
    ...(expectedVersion ? { expectedVersion } : {}),
  };

  const extraHeaders = secret ? { "x-botvis-local-secret": secret } : {};
  const apiResult = await runCoreApiVerification({ baseUrl, vm, extraHeaders });
  const uiResult = skipUi
    ? { uiChecks: [], uiPassed: 0, uiFailed: 0, pageErrors: [], consoleErrors: [], failed5xx: [] }
    : await runCoreUiVerification({
        baseUrl,
        vm,
        outDir,
        pairCode: apiResult.pairCode,
      });

  const summary = {
    vm,
    host: baseUrl,
    skipUi,
    ...(expectedVersion ? { expectedVersion: normalizeVerifyVersion(expectedVersion) } : {}),
    healthOk: apiResult.healthOk,
    serverVersion: apiResult.serverVersion,
    apiPassed: apiResult.passed,
    apiFailed: apiResult.failed,
    apiTotal: apiResult.total,
    apiChecks: apiResult.checks,
    uiPassed: uiResult.uiPassed,
    uiFailed: uiResult.uiFailed,
    uiChecks: uiResult.uiChecks,
    pageErrors: uiResult.pageErrors,
    consoleErrors: uiResult.consoleErrors,
    failed5xx: uiResult.failed5xx,
  };

  NodeFS.mkdirSync(outDir, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(outDir, "summary.json"),
    `${JSON.stringify([summary], null, 2)}\n`,
    "utf8",
  );
  NodeFS.writeFileSync(
    NodePath.join(outDir, "report.md"),
    formatVerificationMarkdown([summary], gateOptions),
    "utf8",
  );

  console.log(formatVerificationMarkdown([summary], gateOptions));
  if (!isVmVerificationPassed(summary, gateOptions)) {
    process.exit(1);
  }
}

const isEntrypoint =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error(`[vm-core-verify] Error: ${err.message}`);
    process.exit(1);
  });
}
