// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import { describe, expect, it } from "vite-plus/test";

import {
  BOTVIS_API_BASE,
  formatVerificationMarkdown,
  isVmVerificationPassed,
  runCoreApiVerification,
} from "./vm-core-verify.mjs";

function createMockBotvisServer(options: { readonly leakSecret?: boolean } = {}) {
  const deletedResources: string[] = [];
  let proactiveMax = 3;
  const openLoops = new Map<string, Record<string, unknown>>();
  const dataRows = new Map<string, Record<string, unknown>>();

  const server = NodeHttp.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const method = req.method || "GET";
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};

    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };

    if (method === "GET" && url.pathname === "/healthz") {
      return send(200, { status: "ok", upstream: { ready: true, serverVersion: "2.0.9-test" } });
    }
    if (method === "POST" && url.pathname === "/api/botvis/v1/remote/pairing/create") {
      return send(200, { code: "PAIR-TEST-1234" });
    }
    if (method === "POST" && url.pathname === "/api/auth/browser-session") {
      res.writeHead(200, {
        "content-type": "application/json",
        "set-cookie": "t3_session=mock_ws_session; Path=/; HttpOnly",
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    const p = url.pathname.startsWith(BOTVIS_API_BASE)
      ? url.pathname.slice(BOTVIS_API_BASE.length)
      : url.pathname;

    // Runtime/events
    if (method === "GET" && (p === "/events" || p === "/notifications"))
      return send(200, { items: [] });
    if (method === "GET" && p === "/system/data-dir") return send(200, { dataDir: "/tmp/botvis" });

    // Bots & conversations
    if (method === "GET" && p === "/bots")
      return send(200, { bots: [{ id: "bot-default", name: "Botvis" }] });
    if (method === "GET" && p === "/bot-templates")
      return send(200, { templates: [{ id: "tpl-1" }] });
    if (method === "GET" && p === "/bot-sidebar-preferences") return send(200, { order: [] });
    if (method === "POST" && p === "/bots")
      return send(201, { bot: { id: "bot-tmp-1", name: body.name } });
    if (method === "PATCH" && p === "/bots/bot-tmp-1")
      return send(200, { bot: { id: "bot-tmp-1" } });
    if (method === "GET" && (p === "/bots/bot-tmp-1/activity" || p === "/bots/bot-tmp-1/projects"))
      return send(200, { items: [] });
    if (method === "POST" && p === "/bots/bot-tmp-1/tool-affinity/clear")
      return send(200, { ok: true, cleared: 0 });
    if (method === "DELETE" && p === "/bots/bot-tmp-1") {
      deletedResources.push("bot:bot-tmp-1");
      return send(200, { ok: true });
    }
    if (method === "POST" && p === "/conversations")
      return send(201, { conversation: { id: "conv-tmp-1" } });
    if (
      method === "GET" &&
      (p === "/conversations/conv-tmp-1" || p === "/conversations/conv-tmp-1/timeline")
    ) {
      return send(200, { conversation: { id: "conv-tmp-1" }, items: [] });
    }
    if (
      method === "POST" &&
      (p === "/conversations/conv-tmp-1/archive" || p === "/conversations/conv-tmp-1/unarchive")
    ) {
      return send(200, { ok: true });
    }

    // Proactive
    if (method === "GET" && p === "/proactive") {
      return send(200, {
        config: { enabled: true, dailyMessageLimit: proactiveMax },
        openLoops: [],
        suggestions: [],
      });
    }
    if (method === "PATCH" && p === "/proactive/config") {
      if (typeof body.dailyMessageLimit === "number") proactiveMax = body.dailyMessageLimit;
      return send(200, { config: { enabled: true, dailyMessageLimit: proactiveMax } });
    }
    if (method === "GET" && p === "/proactive/suggestions") return send(200, { items: [] });
    if (method === "POST" && p === "/proactive/open-loops") {
      const item = { id: "loop-tmp-1", ...body, status: "open" };
      openLoops.set("loop-tmp-1", item);
      return send(201, { item });
    }
    if (method === "GET" && p === "/proactive/open-loops") {
      return send(200, { items: [...openLoops.values()] });
    }
    if (method === "PATCH" && p === "/proactive/open-loops/loop-tmp-1") {
      const nextStatus =
        body.action === "snooze" ? "snoozed" : body.action === "reopen" ? "open" : undefined;
      const updated = {
        ...openLoops.get("loop-tmp-1"),
        ...body,
        ...(nextStatus ? { status: nextStatus } : {}),
      };
      openLoops.set("loop-tmp-1", updated);
      return send(200, { item: updated });
    }
    if (method === "DELETE" && p === "/proactive/open-loops/loop-tmp-1") {
      openLoops.delete("loop-tmp-1");
      deletedResources.push("open-loop:loop-tmp-1");
      return send(200, { ok: true });
    }

    // Connectors & MCP Gateway
    if (method === "GET" && p === "/connectors/mcp")
      return send(200, { connectors: [], summary: { total: 0 } });
    if (method === "GET" && p === "/connectors/mcp/organize/plan")
      return send(200, { actionableCount: 0, driftCount: 0 });
    if (method === "GET" && p === "/connectors/mcp/migrate/preview")
      return send(200, { items: [] });
    if (method === "GET" && p === "/connectors/codex-audiogen/status")
      return send(200, { status: { available: false } });
    if (method === "POST" && p === "/connectors/mcp")
      return send(201, { connector: { id: "mcp-tmp-1" } });
    if (method === "PATCH" && p === "/connectors/mcp/mcp-tmp-1")
      return send(200, { connector: { id: "mcp-tmp-1" } });
    if (method === "DELETE" && p === "/connectors/mcp/mcp-tmp-1") {
      deletedResources.push("mcp:mcp-tmp-1");
      return send(200, { ok: true });
    }

    // Data Hub
    if (method === "POST" && p === "/data-hub") {
      const action = String(body.action || "");
      const input = (body.input ?? {}) as Record<string, unknown>;
      if (action === "list_spaces") return send(200, { spaces: [{ id: "hub", name: "Hub" }] });
      if (action === "create_space") return send(200, { space: { id: "space-tmp-1" } });
      if (action === "create_table") {
        return send(200, {
          table: {
            id: "tbl-tmp-1",
            fields: [
              { id: "f_title", name: "Title", type: "text" },
              { id: "f_score", name: "Score", type: "number" },
            ],
          },
        });
      }
      if (action === "insert") {
        const row = { id: "row-tmp-1", values: input.values };
        dataRows.set("row-tmp-1", row);
        return send(200, { row });
      }
      if (action === "query") return send(200, { rows: [...dataRows.values()] });
      if (action === "update") return send(200, { row: { id: input.id, values: input.values } });
      if (action === "delete") {
        dataRows.delete(String(input.id));
        return send(200, { ok: true });
      }
      if (action === "delete_table") {
        deletedResources.push("data-table:tbl-tmp-1");
        return send(200, { ok: true });
      }
      if (action === "delete_space") {
        deletedResources.push("data-space:space-tmp-1");
        return send(200, { ok: true });
      }
    }

    // Memory & Ontology
    if (method === "POST" && p === "/memories/global")
      return send(201, { memory: { id: "mem-tmp-1" } });
    if (method === "PATCH" && p === "/memories/mem-tmp-1")
      return send(200, { memory: { id: "mem-tmp-1" } });
    if (method === "DELETE" && p === "/memories/mem-tmp-1") {
      deletedResources.push("memory:mem-tmp-1");
      return send(200, { ok: true });
    }
    if (method === "POST" && p === "/ontology/entities")
      return send(201, { entity: { id: "ent-tmp-1" } });
    if (method === "GET" && p === "/ontology/entities/ent-tmp-1/detail")
      return send(200, { entity: { id: "ent-tmp-1" } });
    if (method === "PATCH" && p === "/ontology/entities/ent-tmp-1")
      return send(200, { entity: { id: "ent-tmp-1" } });
    if (method === "DELETE" && p === "/ontology/entities/ent-tmp-1") {
      deletedResources.push("entity:ent-tmp-1");
      return send(200, { ok: true });
    }

    // Vault
    if (method === "GET" && p === "/secrets") {
      return send(200, {
        secrets: options.leakSecret
          ? [{ id: "sec-tmp-1", value: "bv_verify_plaintext_sentinel_testtag" }]
          : [],
      });
    }
    if (method === "POST" && p === "/secrets") {
      return send(201, { secret: { id: "sec-tmp-1", key: body.key, maskedValue: "****" } });
    }
    if (method === "PATCH" && p === "/secrets/sec-tmp-1")
      return send(200, { secret: { id: "sec-tmp-1" } });
    if (method === "DELETE" && p === "/secrets/sec-tmp-1") {
      deletedResources.push("secret:sec-tmp-1");
      return send(200, { ok: true });
    }

    // Schedules & Quick Commands
    if (method === "POST" && p === "/schedules")
      return send(201, { schedule: { id: "sch-tmp-1" } });
    if (method === "PATCH" && p === "/schedules/sch-tmp-1")
      return send(200, { schedule: { id: "sch-tmp-1" } });
    if (method === "DELETE" && p === "/schedules/sch-tmp-1") {
      deletedResources.push("schedule:sch-tmp-1");
      return send(200, { ok: true });
    }
    if (method === "POST" && p === "/quick-commands")
      return send(201, { command: { id: "qc-tmp-1" } });
    if (method === "PATCH" && p === "/quick-commands/qc-tmp-1")
      return send(200, { command: { id: "qc-tmp-1" } });
    if (method === "DELETE" && p === "/quick-commands/qc-tmp-1") {
      deletedResources.push("quick-command:qc-tmp-1");
      return send(200, { ok: true });
    }

    // Generic GET read endpoints
    if (method === "GET") {
      return send(200, {
        ok: true,
        items: [],
        tasks: [],
        packs: [],
        systems: [],
        groups: [],
        assets: [],
      });
    }

    return send(404, { error: `Unhandled ${method} ${url.pathname}` });
  });

  server.on("upgrade", (req, socket) => {
    const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
    if (parsedUrl.searchParams.get("orchestrationProtocol") !== "2") {
      socket.write("HTTP/1.1 426 Upgrade Required\r\nContent-Length: 0\r\n\r\n");
      socket.end();
      return;
    }
    if (!String(req.headers.cookie || "").includes("t3_session=mock_ws_session")) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
      socket.end();
      return;
    }
    const key = req.headers["sec-websocket-key"] || "";
    const accept = NodeCrypto.createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );
    socket.end();
  });

  return { server, deletedResources, getProactiveMax: () => proactiveMax };
}

describe("vm-core-verify", () => {
  it("runs all core API, WebSocket, and CRUD checks and cleans up every synthetic entity", async () => {
    const mock = createMockBotvisServer();
    await new Promise<void>((resolve) => mock.server.listen(0, "127.0.0.1", resolve));
    const addr = mock.server.address();
    if (!addr || typeof addr === "string") throw new Error("Expected numeric port");

    try {
      const result = await runCoreApiVerification({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        vm: "test",
        runTag: "testtag",
      });

      expect(result.healthOk).toBe(true);
      expect(result.serverVersion).toBe("2.0.9-test");
      expect(result.failed).toBe(0);
      expect(result.passed).toBe(result.total);
      expect(result.total).toBeGreaterThanOrEqual(20);
      expect(mock.getProactiveMax()).toBe(3);

      expect(mock.deletedResources).toEqual(
        expect.arrayContaining([
          "bot:bot-tmp-1",
          "open-loop:loop-tmp-1",
          "mcp:mcp-tmp-1",
          "data-table:tbl-tmp-1",
          "data-space:space-tmp-1",
          "memory:mem-tmp-1",
          "entity:ent-tmp-1",
          "secret:sec-tmp-1",
          "schedule:sch-tmp-1",
          "quick-command:qc-tmp-1",
        ]),
      );

      const summary = {
        vm: "test",
        host: "mock",
        skipUi: true,
        healthOk: result.healthOk,
        serverVersion: result.serverVersion,
        apiPassed: result.passed,
        apiFailed: result.failed,
        apiTotal: result.total,
        apiChecks: result.checks,
        pageErrors: [],
        consoleErrors: [],
        failed5xx: [],
      };
      expect(isVmVerificationPassed(summary)).toBe(true);
      const md = formatVerificationMarkdown([summary]);
      expect(md).toContain("| test | mock | 2.0.9-test |");
      expect(md).toContain("PASS");
    } finally {
      mock.server.close();
    }
  });

  it("flags a security failure if GET /secrets ever leaks plaintext values and still cleans up", async () => {
    const mock = createMockBotvisServer({ leakSecret: true });
    await new Promise<void>((resolve) => mock.server.listen(0, "127.0.0.1", resolve));
    const addr = mock.server.address();
    if (!addr || typeof addr === "string") throw new Error("Expected numeric port");

    try {
      const result = await runCoreApiVerification({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        vm: "test",
        runTag: "testtag",
      });
      const vaultCheck = result.checks.find((c) => c.id === "vault.secret_crud_and_masking");
      expect(vaultCheck?.ok).toBe(false);
      expect(vaultCheck?.error).toContain("SECURITY VIOLATION");
      expect(mock.deletedResources).toContain("secret:sec-tmp-1");
    } finally {
      mock.server.close();
    }
  });
});
