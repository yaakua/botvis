// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type {
  BotvisAppManifest,
  ManagedSystemReleaseMetadata,
  ManagedSystemStack,
  ManagedSystemStackPolicyDecision,
} from "@botvis/contracts";
import { normalizeAppSlug, schemaNameForSlug } from "./businessDatabase.ts";
import { ValidationError } from "./errors.ts";

export const GOLDEN_STACK_ID: ManagedSystemStack = "botvis-golden-v1";
export const RELEASE_METADATA_FILE = ".botvis-release.json";
export const CURRENT_POINTER_FILE = ".current";

export const CUSTOM_STACK_WARNING_ZH =
  "自定义技术栈可能无法自动内嵌管理界面、自动适配反代路径或自动注册 /mcp 工具。请确认后再继续，并自行确保提供 /health 与 /mcp 契约。";
export const CUSTOM_STACK_WARNING_EN =
  "Custom stacks may not support automatic same-origin iframe embedding, proxy base paths, or automatic /mcp tool discovery. Confirm to proceed and implement /health and /mcp manually.";

export function evaluateManagedSystemStackPolicy(input: {
  readonly stack?: ManagedSystemStack | undefined;
  readonly confirmCustomStack?: boolean | undefined;
}): ManagedSystemStackPolicyDecision {
  const stack: ManagedSystemStack = input.stack === "custom" ? "custom" : GOLDEN_STACK_ID;
  if (stack === GOLDEN_STACK_ID) {
    return {
      allowed: true,
      requiresConfirmation: false,
      stack: GOLDEN_STACK_ID,
    };
  }
  const warning = `${CUSTOM_STACK_WARNING_ZH} (${CUSTOM_STACK_WARNING_EN})`;
  if (!input.confirmCustomStack) {
    return {
      allowed: false,
      requiresConfirmation: true,
      stack: "custom",
      warning,
    };
  }
  return {
    allowed: true,
    requiresConfirmation: false,
    stack: "custom",
    warning,
  };
}

export interface ScaffoldGoldenAppInput {
  readonly slug: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly targetDir: string;
  readonly lanExposed?: boolean | undefined;
  readonly autoStart?: boolean | undefined;
}

export interface ScaffoldGoldenAppResult {
  readonly rootDir: string;
  readonly repoDir: string;
  readonly releasesDir: string;
  readonly currentReleaseDir: string;
  readonly initialReleaseId: string;
  readonly initialCommitSha: string;
  readonly manifest: BotvisAppManifest;
  readonly filesCreated: ReadonlyArray<string>;
}

const RELEASE_COPY_SKIP = new Set([".git", "node_modules", ".data"]);

export function setTreeReadOnly(dirPath: string, readOnly: boolean): void {
  if (!NodeFS.existsSync(dirPath)) return;
  const walk = (target: string) => {
    let stat: NodeFS.Stats;
    try {
      stat = NodeFS.lstatSync(target);
    } catch {
      return;
    }
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      if (!readOnly) {
        try {
          NodeFS.chmodSync(target, 0o755);
        } catch {
          // Best-effort on non-POSIX filesystems.
        }
      }
      for (const entry of NodeFS.readdirSync(target)) {
        walk(NodePath.join(target, entry));
      }
      if (readOnly) {
        try {
          NodeFS.chmodSync(target, 0o555);
        } catch {
          // Best-effort on non-POSIX filesystems.
        }
      }
      return;
    }
    try {
      NodeFS.chmodSync(target, readOnly ? 0o444 : 0o644);
    } catch {
      // Best-effort on non-POSIX filesystems.
    }
  };
  walk(dirPath);
}

export function copyRepoToReleaseSlot(repoDir: string, releaseDir: string): void {
  NodeFS.mkdirSync(releaseDir, { recursive: true });
  const copyEntries = (srcDir: string, dstDir: string) => {
    for (const entry of NodeFS.readdirSync(srcDir, { withFileTypes: true })) {
      if (RELEASE_COPY_SKIP.has(entry.name)) continue;
      const srcPath = NodePath.join(srcDir, entry.name);
      const dstPath = NodePath.join(dstDir, entry.name);
      if (entry.isDirectory()) {
        NodeFS.mkdirSync(dstPath, { recursive: true });
        copyEntries(srcPath, dstPath);
      } else if (entry.isFile()) {
        NodeFS.copyFileSync(srcPath, dstPath);
      }
    }
  };
  copyEntries(repoDir, releaseDir);
}

export function switchCurrentReleaseSlot(releasesDir: string, releaseId: string): string {
  NodeFS.mkdirSync(releasesDir, { recursive: true });
  const currentLink = NodePath.join(releasesDir, "current");
  const tmpLink = NodePath.join(
    releasesDir,
    `.current.tmp.${process.pid}.${NodeCrypto.randomUUID().slice(0, 6)}`,
  );
  try {
    NodeFS.rmSync(tmpLink, { force: true, recursive: true });
    NodeFS.symlinkSync(releaseId, tmpLink, "dir");
    NodeFS.renameSync(tmpLink, currentLink);
  } catch {
    // Fallback when symlink rename fails (e.g., Windows without symlink privilege)
    try {
      NodeFS.rmSync(tmpLink, { force: true, recursive: true });
    } catch {
      // Ignore.
    }
    try {
      NodeFS.rmSync(currentLink, { force: true, recursive: true });
      NodeFS.symlinkSync(releaseId, currentLink, "dir");
    } catch {
      // Pointer file fallback handles non-symlink environments cleanly.
    }
  }
  NodeFS.writeFileSync(NodePath.join(releasesDir, CURRENT_POINTER_FILE), `${releaseId}\n`, "utf8");
  return NodePath.join(releasesDir, releaseId);
}

export function resolveRepoDir(rootDir: string): string {
  const nestedRepo = NodePath.join(rootDir, "repo");
  if (NodeFS.existsSync(nestedRepo)) return nestedRepo;
  return rootDir;
}

export function resolveRuntimeDir(rootDir: string): string {
  const releasesDir = NodePath.join(rootDir, "releases");
  const currentLink = NodePath.join(releasesDir, "current");
  if (NodeFS.existsSync(currentLink)) {
    try {
      return NodeFS.realpathSync(currentLink);
    } catch {
      return currentLink;
    }
  }
  const pointerFile = NodePath.join(releasesDir, CURRENT_POINTER_FILE);
  if (NodeFS.existsSync(pointerFile)) {
    const releaseId = NodeFS.readFileSync(pointerFile, "utf8").trim();
    const target = NodePath.join(releasesDir, releaseId);
    if (releaseId && NodeFS.existsSync(target)) return target;
  }
  return rootDir;
}

export function readActiveReleaseMetadata(rootDir: string): ManagedSystemReleaseMetadata | null {
  const runtimeDir = resolveRuntimeDir(rootDir);
  const metaPath = NodePath.join(runtimeDir, RELEASE_METADATA_FILE);
  if (!NodeFS.existsSync(metaPath)) return null;
  try {
    const parsed = JSON.parse(
      NodeFS.readFileSync(metaPath, "utf8"),
    ) as ManagedSystemReleaseMetadata;
    if (parsed && typeof parsed.releaseId === "string" && typeof parsed.commitSha === "string") {
      return parsed;
    }
  } catch {
    // Ignore malformed metadata.
  }
  return null;
}

function runGitInRepo(repoDir: string, args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync("git", [...args], {
    cwd: repoDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initGitRepoForScaffold(repoDir: string): string {
  try {
    runGitInRepo(repoDir, ["init", "-b", "main"]);
  } catch {
    runGitInRepo(repoDir, ["init"]);
  }
  runGitInRepo(repoDir, ["config", "user.name", "Botvis App Builder"]);
  runGitInRepo(repoDir, ["config", "user.email", "botvis-app@local.botvis.dev"]);
  runGitInRepo(repoDir, ["add", "-A"]);
  runGitInRepo(repoDir, ["commit", "-m", "chore: initial botvis golden app scaffold"]);
  return runGitInRepo(repoDir, ["rev-parse", "HEAD"]);
}

/** Generates the official Botvis Golden App Stack (dual-form repo/ + read-only releases/current/). */
export function scaffoldGoldenApp(input: ScaffoldGoldenAppInput): ScaffoldGoldenAppResult {
  const slug = normalizeAppSlug(input.slug);
  const name = input.name.trim();
  if (!name) {
    throw new ValidationError("Managed system 'name' is required");
  }
  const schema = schemaNameForSlug(slug);
  const rootDir = NodePath.resolve(input.targetDir);
  const repoDir = NodePath.join(rootDir, "repo");
  const releasesDir = NodePath.join(rootDir, "releases");
  NodeFS.mkdirSync(repoDir, { recursive: true });
  NodeFS.mkdirSync(releasesDir, { recursive: true });
  NodeFS.mkdirSync(NodePath.join(rootDir, ".data"), { recursive: true });

  const manifest: BotvisAppManifest = {
    slug,
    name,
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    stack: GOLDEN_STACK_ID,
    schema,
    buildCommand: "npm run build",
    startCommand: "node runtime/boot.mjs",
    healthPath: "/health",
    mcpPath: "/mcp",
    lanExposed: Boolean(input.lanExposed),
    embeddable: true,
    autoStart: Boolean(input.autoStart),
  };

  const packageJson = {
    name: `botvis-app-${slug}`,
    version: "1.0.0",
    private: true,
    type: "module",
    scripts: {
      dev: "tsx watch src/server.ts",
      build: "tsc --noEmit && vite build web",
      start: "node runtime/boot.mjs",
    },
    dependencies: {
      hono: "^4.7.0",
      "@hono/node-server": "^1.13.7",
      pg: "^8.14.0",
      react: "^19.0.0",
      "react-dom": "^19.0.0",
    },
    devDependencies: {
      "@types/node": "^22.10.0",
      "@types/pg": "^8.11.10",
      "@types/react": "^19.0.0",
      "@types/react-dom": "^19.0.0",
      "@vitejs/plugin-react": "^4.3.4",
      tsx: "^4.19.0",
      typescript: "^5.7.0",
      vite: "^6.1.0",
    },
  };

  const tsconfigJson = {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      jsx: "react-jsx",
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      noEmit: true,
    },
    include: ["src/**/*.ts", "web/src/**/*.ts", "web/src/**/*.tsx"],
  };

  const srcDbTs = `import { Pool } from "pg";

export const SCHEMA_NAME = ${JSON.stringify(schema)};

export function createDatabasePool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required");
  }
  return new Pool({ connectionString });
}

export async function ensureSchemaTables(pool: Pool): Promise<void> {
  await pool.query(\`
    CREATE TABLE IF NOT EXISTS records (
      id TEXT PRIMARY KEY,
      collection TEXT NOT NULL DEFAULT 'default',
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      amount DOUBLE PRECISION,
      payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  \`);
}
`;

  const srcMcpTs = `export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  mutatesData?: boolean;
}

export const GOLDEN_APP_MCP_TOOLS: ReadonlyArray<McpToolDefinition> = [
  {
    name: "records_list",
    description: "List business records in ${name} (${schema}) with optional collection/status filter.",
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string" },
        status: { type: "string" },
        limit: { type: "integer", default: 50 },
      },
    },
    mutatesData: false,
  },
  {
    name: "records_upsert",
    description: "Create or update a business record in ${name} (${schema}).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        collection: { type: "string", default: "default" },
        title: { type: "string" },
        status: { type: "string", default: "active" },
        amount: { type: "number" },
        payload: { type: "object" },
      },
      required: ["title"],
    },
    mutatesData: true,
  },
  {
    name: "records_stats",
    description: "Aggregate record counts and total amounts grouped by status and collection.",
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string" },
      },
    },
    mutatesData: false,
  },
  {
    name: "records_delete",
    description: "Delete a business record by ID from ${name}.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
      },
      required: ["id"],
    },
    mutatesData: true,
  },
];
`;

  const srcServerTs = `import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createDatabasePool, ensureSchemaTables } from "./db.js";
import { GOLDEN_APP_MCP_TOOLS } from "./mcp.js";

const app = new Hono();
const pool = createDatabasePool();
const mcpToken = process.env.BOTVIS_APP_MCP_TOKEN ?? "";
const basePath = (process.env.BOTVIS_APP_BASE_PATH ?? "").replace(/\\/+$/, "");

app.get("/health", (c) =>
  c.json({ ok: true, slug: ${JSON.stringify(slug)}, schema: ${JSON.stringify(schema)}, basePath }),
);

app.get("/api/records", async (c) => {
  const { rows } = await pool.query("SELECT * FROM records ORDER BY updated_at DESC LIMIT 200");
  return c.json({ records: rows });
});

app.post("/api/records", async (c) => {
  const body = (await c.req.json()) as Record<string, unknown>;
  const id = typeof body.id === "string" && body.id ? body.id : crypto.randomUUID();
  const title = String(body.title ?? "").trim();
  if (!title) return c.json({ error: "title is required" }, 400);
  const collection = String(body.collection ?? "default");
  const status = String(body.status ?? "active");
  const amount = typeof body.amount === "number" ? body.amount : null;
  const payload = body.payload ?? {};
  await pool.query(
    \`INSERT INTO records (id, collection, title, status, amount, payload_json, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW())
     ON CONFLICT (id) DO UPDATE SET
       collection = EXCLUDED.collection,
       title = EXCLUDED.title,
       status = EXCLUDED.status,
       amount = EXCLUDED.amount,
       payload_json = EXCLUDED.payload_json,
       updated_at = NOW()\`,
    [id, collection, title, status, amount, JSON.stringify(payload)],
  );
  return c.json({ ok: true, id }, 201);
});

app.post("/mcp", async (c) => {
  const auth = c.req.header("authorization") ?? "";
  const token = c.req.header("x-botvis-mcp-token") ?? auth.replace(/^Bearer\\s+/i, "");
  if (mcpToken && token !== mcpToken) {
    return c.json({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" } }, 401);
  }
  const req = (await c.req.json()) as { id?: unknown; method?: string; params?: Record<string, unknown> };
  if (req.method === "initialize") {
    return c.json({
      jsonrpc: "2.0",
      id: req.id ?? null,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: ${JSON.stringify(`botvis-app-${slug}`)}, version: "1.0.0" },
      },
    });
  }
  if (req.method === "tools/list") {
    return c.json({ jsonrpc: "2.0", id: req.id ?? null, result: { tools: GOLDEN_APP_MCP_TOOLS } });
  }
  if (req.method === "tools/call") {
    const params = req.params ?? {};
    const toolName = String(params.name ?? "");
    const args =
      params.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};
    let output: unknown;
    if (toolName === "records_list") {
      const clauses: string[] = [];
      const values: unknown[] = [];
      if (typeof args.collection === "string" && args.collection) {
        values.push(args.collection);
        clauses.push(\`collection = $\${values.length}\`);
      }
      if (typeof args.status === "string" && args.status) {
        values.push(args.status);
        clauses.push(\`status = $\${values.length}\`);
      }
      const limit = Math.max(1, Math.min(500, Number(args.limit ?? 50)));
      values.push(limit);
      const where = clauses.length ? \`WHERE \${clauses.join(" AND ")}\` : "";
      const { rows } = await pool.query(
        \`SELECT * FROM records \${where} ORDER BY updated_at DESC LIMIT $\${values.length}\`,
        values,
      );
      output = { records: rows };
    } else if (toolName === "records_upsert") {
      const title = String(args.title ?? "").trim();
      if (!title) {
        return c.json({
          jsonrpc: "2.0",
          id: req.id ?? null,
          error: { code: -32602, message: "Field 'title' is required" },
        });
      }
      const id = typeof args.id === "string" && args.id ? args.id : crypto.randomUUID();
      const collection = String(args.collection ?? "default");
      const status = String(args.status ?? "active");
      const amount = typeof args.amount === "number" ? args.amount : null;
      const payload = args.payload && typeof args.payload === "object" ? args.payload : {};
      const { rows } = await pool.query(
        \`INSERT INTO records (id, collection, title, status, amount, payload_json, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW())
         ON CONFLICT (id) DO UPDATE SET
           collection = EXCLUDED.collection,
           title = EXCLUDED.title,
           status = EXCLUDED.status,
           amount = EXCLUDED.amount,
           payload_json = EXCLUDED.payload_json,
           updated_at = NOW()
         RETURNING *\`,
        [id, collection, title, status, amount, JSON.stringify(payload)],
      );
      output = { record: rows[0] ?? { id, collection, title, status, amount, payload } };
    } else if (toolName === "records_stats") {
      const hasCollection = typeof args.collection === "string" && args.collection.length > 0;
      const { rows } = hasCollection
        ? await pool.query(
            "SELECT status, COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::double precision AS total_amount FROM records WHERE collection = $1 GROUP BY status",
            [args.collection],
          )
        : await pool.query(
            "SELECT status, COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::double precision AS total_amount FROM records GROUP BY status",
          );
      const byStatus: Record<string, number> = {};
      let totalCount = 0;
      let totalAmount = 0;
      for (const row of rows as Array<{ status: string; count: number; total_amount: number }>) {
        byStatus[row.status] = Number(row.count);
        totalCount += Number(row.count);
        totalAmount += Number(row.total_amount ?? 0);
      }
      output = { totalCount, totalAmount, byStatus, schema: ${JSON.stringify(schema)} };
    } else if (toolName === "records_delete") {
      const id = String(args.id ?? "").trim();
      if (!id) {
        return c.json({
          jsonrpc: "2.0",
          id: req.id ?? null,
          error: { code: -32602, message: "Field 'id' is required" },
        });
      }
      const res = await pool.query("DELETE FROM records WHERE id = $1", [id]);
      output = { deleted: (res.rowCount ?? 0) > 0, id };
    } else {
      return c.json({
        jsonrpc: "2.0",
        id: req.id ?? null,
        error: { code: -32601, message: \`Unknown tool "\${toolName}"\` },
      });
    }
    return c.json({
      jsonrpc: "2.0",
      id: req.id ?? null,
      result: {
        content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
        structuredContent: output,
      },
    });
  }
  return c.json({ jsonrpc: "2.0", id: req.id ?? null, error: { code: -32601, message: "Method not implemented" } }, 400);
});

async function main() {
  await ensureSchemaTables(pool);
  const port = Number(process.env.PORT ?? 18000);
  serve({ fetch: app.fetch, hostname: "127.0.0.1", port });
}

void main();
`;

  const viteConfigTs = `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const basePath = process.env.BOTVIS_APP_BASE_PATH
  ? \`\${process.env.BOTVIS_APP_BASE_PATH.replace(/\\/+$/, "")}/\`
  : "./";

export default defineConfig({
  root: "web",
  base: basePath,
  plugins: [react()],
  build: {
    outDir: "../dist/web",
    emptyOutDir: true,
  },
});
`;

  const webIndexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${name}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/App.tsx"></script>
  </body>
</html>
`;

  const webAppTsx = `import { useEffect, useState } from "react";

interface BusinessRecord {
  id: string;
  collection: string;
  title: string;
  status: string;
  amount: number | null;
  updated_at: string;
}

const BASE_PATH = (
  (window as unknown as { __BOTVIS_APP_BASE_PATH__?: string }).__BOTVIS_APP_BASE_PATH__ ?? ""
).replace(/\\/+$/, "");

export function App() {
  const [records, setRecords] = useState<BusinessRecord[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const loadRecords = async () => {
    const res = await fetch(\`\${BASE_PATH}/api/records\`);
    if (!res.ok) return;
    const data = (await res.json()) as { records?: BusinessRecord[] };
    setRecords(data.records ?? []);
  };

  useEffect(() => {
    void loadRecords();
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === "botvis:refresh-data") {
        void loadRecords();
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const sendSelectedToAi = () => {
    const picked = records.filter((r) => selectedIds.includes(r.id));
    window.parent.postMessage(
      {
        type: "botvis:send-to-ai",
        appSlug: ${JSON.stringify(slug)},
        records: picked,
        summary: \`Selected \${picked.length} record(s) from ${name}\`,
      },
      window.location.origin,
    );
  };

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 16 }}>
      <h1>${name}</h1>
      <button type="button" onClick={sendSelectedToAi} disabled={selectedIds.length === 0}>
        Send selected to AI ({selectedIds.length})
      </button>
      <ul>
        {records.map((r) => (
          <li key={r.id}>
            <label>
              <input
                type="checkbox"
                checked={selectedIds.includes(r.id)}
                onChange={(e) =>
                  setSelectedIds((prev) =>
                    e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id),
                  )
                }
              />
              {" "}{r.title} [{r.status}]
            </label>
          </li>
        ))}
      </ul>
    </main>
  );
}
`;

  // Zero-dependency runnable Node boot server implementing the exact same Golden App contract:
  // /health, /mcp (Streamable HTTP JSON-RPC 2.0 + BOTVIS_APP_MCP_TOKEN auth), /api/records,
  // and embedded same-origin Management UI with BOTVIS_APP_BASE_PATH + postMessage bridge!
  const runtimeBootMjs = `import * as http from "node:http";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as sqlite from "node:sqlite";

const SLUG = ${JSON.stringify(slug)};
const APP_NAME = ${JSON.stringify(name)};
const SCHEMA_NAME = ${JSON.stringify(schema)};
const PORT = Number(process.env.PORT || 18000);
const BASE_PATH = (process.env.BOTVIS_APP_BASE_PATH || "").replace(/\\/+$/, "");
const MCP_TOKEN = process.env.BOTVIS_APP_MCP_TOKEN || "";
const DATABASE_URL = process.env.DATABASE_URL || "";

function resolveSqlitePath() {
  if (DATABASE_URL.startsWith("botvis-local-pg://")) {
    try {
      const parsed = new URL(DATABASE_URL);
      const sp = parsed.searchParams.get("sqlite_path");
      if (sp) return sp;
    } catch {}
  }
  const fallbackDir = process.env.BOTVIS_APP_DATA_DIR || path.resolve(process.cwd(), "..", "..", ".data");
  return path.join(fallbackDir, \`\${SCHEMA_NAME}.sqlite\`);
}

const dbPath = resolveSqlitePath();
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new sqlite.DatabaseSync(dbPath);
db.exec(\`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS records (
    id TEXT PRIMARY KEY,
    collection TEXT NOT NULL DEFAULT 'default',
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    amount REAL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
\`);

const TOOLS = [
  {
    name: "records_list",
    description: \`List records in \${APP_NAME} (\${SCHEMA_NAME})\`,
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string" },
        status: { type: "string" },
        limit: { type: "integer" },
      },
    },
    mutatesData: false,
  },
  {
    name: "records_upsert",
    description: \`Create or update a business record in \${APP_NAME}\`,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        collection: { type: "string" },
        title: { type: "string" },
        status: { type: "string" },
        amount: { type: "number" },
        payload: { type: "object" },
      },
      required: ["title"],
    },
    mutatesData: true,
  },
  {
    name: "records_stats",
    description: \`Compute aggregate counts and amounts across records in \${APP_NAME}\`,
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string" },
      },
    },
    mutatesData: false,
  },
  {
    name: "records_delete",
    description: \`Delete a record by id in \${APP_NAME}\`,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
      },
      required: ["id"],
    },
    mutatesData: true,
  },
];

function listRecords(args = {}) {
  const clauses = [];
  const params = [];
  if (args.collection) {
    clauses.push("collection = ?");
    params.push(String(args.collection));
  }
  if (args.status) {
    clauses.push("status = ?");
    params.push(String(args.status));
  }
  const where = clauses.length ? \`WHERE \${clauses.join(" AND ")}\` : "";
  const limit = Math.max(1, Math.min(500, Number(args.limit || 100)));
  params.push(limit);
  return db
    .prepare(\`SELECT * FROM records \${where} ORDER BY updated_at DESC LIMIT ?\`)
    .all(...params)
    .map((row) => ({
      ...row,
      payload: (() => {
        try {
          return JSON.parse(String(row.payload_json || "{}"));
        } catch {
          return {};
        }
      })(),
    }));
}

function upsertRecord(args = {}) {
  const title = String(args.title || "").trim();
  if (!title) throw new Error("Field 'title' is required");
  const now = new Date().toISOString();
  const id = args.id ? String(args.id) : \`rec_\${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}\`;
  const collection = String(args.collection || "default");
  const status = String(args.status || "active");
  const amount = args.amount !== undefined && args.amount !== null && args.amount !== "" ? Number(args.amount) : null;
  const payloadJson = JSON.stringify(args.payload && typeof args.payload === "object" ? args.payload : {});
  db.prepare(\`
    INSERT INTO records (id, collection, title, status, amount, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      collection = excluded.collection,
      title = excluded.title,
      status = excluded.status,
      amount = excluded.amount,
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at
  \`).run(id, collection, title, status, Number.isFinite(amount) ? amount : null, payloadJson, now, now);
  return db.prepare("SELECT * FROM records WHERE id = ?").get(id);
}

function statsRecords(args = {}) {
  const rows = listRecords({ collection: args.collection, limit: 500 });
  const byStatus = {};
  let totalAmount = 0;
  for (const r of rows) {
    const st = String(r.status || "active");
    byStatus[st] = (byStatus[st] || 0) + 1;
    if (typeof r.amount === "number" && Number.isFinite(r.amount)) totalAmount += r.amount;
  }
  return { totalCount: rows.length, totalAmount, byStatus, schema: SCHEMA_NAME };
}

function deleteRecord(args = {}) {
  const id = String(args.id || "").trim();
  if (!id) throw new Error("Field 'id' is required");
  const res = db.prepare("DELETE FROM records WHERE id = ?").run(id);
  return { deleted: Number(res.changes || 0) > 0, id };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 5 * 1024 * 1024) reject(new Error("Body too large"));
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function renderHtml() {
  const safeBase = JSON.stringify(BASE_PATH);
  const safeSlug = JSON.stringify(SLUG);
  const safeName = JSON.stringify(APP_NAME);
  return \`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>\${APP_NAME}</title>
  <style>
    :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { margin: 0; padding: 16px; background: var(--botvis-bg, #0f1115); color: var(--botvis-fg, #e6e8ec); }
    .card { border: 1px solid rgba(148,163,184,0.22); border-radius: 10px; padding: 14px; background: rgba(148,163,184,0.06); }
    .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    input, select, button { font: inherit; font-size: 13px; border-radius: 6px; padding: 6px 10px; border: 1px solid rgba(148,163,184,0.3); background: transparent; color: inherit; }
    button { cursor: pointer; background: #2563eb; color: #fff; border-color: #2563eb; }
    button.secondary { background: transparent; color: inherit; border-color: rgba(148,163,184,0.35); }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
    th, td { text-align: left; padding: 8px; border-bottom: 1px solid rgba(148,163,184,0.18); }
  </style>
</head>
<body>
  <div class="card">
    <div class="row" style="justify-content: space-between; margin-bottom: 12px;">
      <div>
        <h2 style="margin: 0; font-size: 16px;">\${APP_NAME}</h2>
        <div style="font-size: 12px; opacity: 0.7;">Schema: \${SCHEMA_NAME} · Golden Stack</div>
      </div>
      <div class="row">
        <button id="sendAiBtn" disabled>发给 AI 处理 (0)</button>
        <button id="refreshBtn" class="secondary">刷新</button>
      </div>
    </div>
    <form id="addForm" class="row">
      <input id="titleInput" placeholder="输入新记录标题..." required style="flex:1; min-width: 160px;" />
      <input id="amountInput" type="number" step="0.01" placeholder="金额/数值" style="width: 110px;" />
      <select id="statusInput">
        <option value="active">active</option>
        <option value="pending">pending</option>
        <option value="done">done</option>
      </select>
      <button type="submit">新增记录</button>
    </form>
    <table>
      <thead><tr><th style="width:32px;"></th><th>标题</th><th>状态</th><th>数值</th><th>更新时间</th></tr></thead>
      <tbody id="tbody"></tbody>
    </table>
  </div>
  <script>
    const BASE = \${safeBase};
    const SLUG = \${safeSlug};
    const APP_NAME = \${safeName};
    let records = [];
    const selected = new Set();

    async function load() {
      const res = await fetch(BASE + "/api/records", { cache: "no-store" });
      const data = await res.json();
      records = data.records || [];
      render();
    }

    function render() {
      const tbody = document.getElementById("tbody");
      tbody.innerHTML = "";
      for (const rec of records) {
        const tr = document.createElement("tr");
        const checked = selected.has(rec.id) ? "checked" : "";
        tr.innerHTML =
          '<td><input type="checkbox" data-id="' + String(rec.id) + '" ' + checked + ' /></td>' +
          '<td>' + String(rec.title || "") + '</td>' +
          '<td>' + String(rec.status || "") + '</td>' +
          '<td>' + (rec.amount ?? "-") + '</td>' +
          '<td>' + String(rec.updated_at || "").slice(0, 19) + '</td>';
        tbody.appendChild(tr);
      }
      tbody.querySelectorAll("input[type=checkbox]").forEach((cb) => {
        cb.addEventListener("change", (e) => {
          const id = e.target.getAttribute("data-id");
          if (e.target.checked) selected.add(id); else selected.delete(id);
          updateBtn();
        });
      });
      updateBtn();
    }

    function updateBtn() {
      const btn = document.getElementById("sendAiBtn");
      btn.disabled = selected.size === 0;
      btn.textContent = "发给 AI 处理 (" + selected.size + ")";
    }

    document.getElementById("addForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = document.getElementById("titleInput").value.trim();
      const amountRaw = document.getElementById("amountInput").value;
      const status = document.getElementById("statusInput").value;
      if (!title) return;
      await fetch(BASE + "/api/records", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, status, amount: amountRaw ? Number(amountRaw) : null }),
      });
      document.getElementById("titleInput").value = "";
      document.getElementById("amountInput").value = "";
      await load();
    });

    document.getElementById("refreshBtn").addEventListener("click", () => void load());
    document.getElementById("sendAiBtn").addEventListener("click", () => {
      const picked = records.filter((r) => selected.has(r.id));
      window.parent.postMessage({
        type: "botvis:send-to-ai",
        appSlug: SLUG,
        records: picked,
        summary: "从「" + APP_NAME + "」选中了 " + picked.length + " 条记录，请帮我分析或处理",
      }, window.location.origin);
    });

    const pendingBridgeCalls = new Map();
    window.botvisBridge = {
      request(action, payload) {
        return new Promise((resolve, reject) => {
          const requestId = "br_" + Math.random().toString(36).slice(2, 10);
          const timer = setTimeout(() => {
            pendingBridgeCalls.delete(requestId);
            reject(new Error("botvisBridge request timed out"));
          }, 30000);
          pendingBridgeCalls.set(requestId, { resolve, reject, timer });
          window.parent.postMessage({
            type: "botvis:bridge-request",
            requestId,
            appSlug: SLUG,
            action,
            payload: payload || {},
          }, window.location.origin);
        });
      },
      estimateCapability(capability, opts) {
        return this.request("capability.estimate", Object.assign({ capability }, opts || {}));
      },
      invokeCapability(capability, params) {
        return this.request("capability.invoke", Object.assign({ capability }, params || {}));
      },
      listMcpTools() {
        return this.request("mcp.list_tools", {});
      },
      callMcpTool(toolName, args) {
        return this.request("mcp.call_tool", { toolName, arguments: args || {} });
      },
      sendToAi(opts) {
        return this.request("send_to_ai", opts || {});
      },
    };

    window.addEventListener("message", (event) => {
      if (event.origin !== window.location.origin) return;
      if (event.data && event.data.type === "botvis:refresh-data") {
        void load();
      }
      if (event.data && event.data.type === "botvis:bridge-response" && event.data.requestId) {
        const entry = pendingBridgeCalls.get(event.data.requestId);
        if (entry) {
          clearTimeout(entry.timer);
          pendingBridgeCalls.delete(event.data.requestId);
          if (event.data.ok) entry.resolve(event.data.data);
          else entry.reject(new Error(event.data.error || "botvisBridge denied"));
        }
      }
    });

    void load();
  </script>
</body>
</html>\`;
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || "/", \`http://127.0.0.1:\${PORT}\`);
    const pathname = reqUrl.pathname;

    if (req.method === "GET" && pathname === "/health") {
      return sendJson(res, 200, { ok: true, slug: SLUG, schema: SCHEMA_NAME, pid: process.pid, port: PORT });
    }

    if (req.method === "GET" && pathname === "/api/records") {
      return sendJson(res, 200, { records: listRecords(Object.fromEntries(reqUrl.searchParams.entries())) });
    }

    if (req.method === "POST" && pathname === "/api/records") {
      const body = await readJsonBody(req);
      const record = upsertRecord(body);
      return sendJson(res, 201, { ok: true, record });
    }

    if (req.method === "DELETE" && pathname.startsWith("/api/records/")) {
      const id = decodeURIComponent(pathname.slice("/api/records/".length));
      return sendJson(res, 200, deleteRecord({ id }));
    }

    if (req.method === "POST" && pathname === "/mcp") {
      const authHeader = String(req.headers["authorization"] || "");
      const headerToken = String(req.headers["x-botvis-mcp-token"] || authHeader.replace(/^Bearer\\s+/i, ""));
      if (MCP_TOKEN && headerToken !== MCP_TOKEN) {
        return sendJson(res, 401, {
          jsonrpc: "2.0",
          error: { code: -32001, message: "Unauthorized MCP token" },
        });
      }
      const rpc = await readJsonBody(req);
      const rpcId = rpc.id ?? null;
      if (rpc.method === "initialize") {
        return sendJson(res, 200, {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: \`botvis-app-\${SLUG}\`, version: "1.0.0" },
          },
        });
      }
      if (rpc.method === "tools/list") {
        return sendJson(res, 200, {
          jsonrpc: "2.0",
          id: rpcId,
          result: { tools: TOOLS },
        });
      }
      if (rpc.method === "tools/call") {
        const name = String(rpc.params?.name || "");
        const args = (rpc.params?.arguments && typeof rpc.params.arguments === "object") ? rpc.params.arguments : {};
        let output;
        if (name === "records_list") output = { records: listRecords(args) };
        else if (name === "records_upsert") output = { record: upsertRecord(args) };
        else if (name === "records_stats") output = statsRecords(args);
        else if (name === "records_delete") output = deleteRecord(args);
        else {
          return sendJson(res, 200, {
            jsonrpc: "2.0",
            id: rpcId,
            error: { code: -32601, message: \`Unknown tool "\${name}"\` },
          });
        }
        return sendJson(res, 200, {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
            structuredContent: output,
          },
        });
      }
      return sendJson(res, 200, {
        jsonrpc: "2.0",
        id: rpcId,
        error: { code: -32601, message: \`Unsupported MCP method "\${rpc.method}"\` },
      });
    }

    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      return res.end(renderHtml());
    }

    sendJson(res, 404, { error: "Not Found", pathname });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(\`[botvis-golden-app:\${SLUG}] listening on http://127.0.0.1:\${PORT} (schema=\${SCHEMA_NAME})\`);
});
`;

  const gitignoreContent = "node_modules/\n.data/\n*.log\n";
  const distMarker = JSON.stringify(
    {
      slug,
      stack: GOLDEN_STACK_ID,
      entry: "runtime/boot.mjs",
      precompiled: true,
    },
    null,
    2,
  );

  const initialMigrationSql = `-- 001_init.sql · Initial schema bootstrap for ${slug}
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  collection TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  amount REAL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

  const files: ReadonlyArray<readonly [string, string]> = [
    [".gitignore", gitignoreContent],
    ["botvis-app.json", `${JSON.stringify(manifest, null, 2)}\n`],
    ["package.json", `${JSON.stringify(packageJson, null, 2)}\n`],
    ["tsconfig.json", `${JSON.stringify(tsconfigJson, null, 2)}\n`],
    ["migrations/001_init.sql", initialMigrationSql],
    ["src/db.ts", srcDbTs],
    ["src/mcp.ts", srcMcpTs],
    ["src/server.ts", srcServerTs],
    ["web/vite.config.ts", viteConfigTs],
    ["web/index.html", webIndexHtml],
    ["web/src/App.tsx", webAppTsx],
    ["runtime/boot.mjs", runtimeBootMjs],
    ["dist/manifest.json", `${distMarker}\n`],
  ];

  const filesCreated: string[] = [];
  for (const [relPath, content] of files) {
    const absPath = NodePath.join(repoDir, relPath);
    NodeFS.mkdirSync(NodePath.dirname(absPath), { recursive: true });
    NodeFS.writeFileSync(absPath, content, "utf8");
    filesCreated.push(`repo/${relPath}`);
  }

  const initialCommitSha = initGitRepoForScaffold(repoDir);
  const initialReleaseId = `rel_${Date.now().toString(36)}_${NodeCrypto.randomUUID().slice(0, 6)}`;
  const initialReleaseDir = NodePath.join(releasesDir, initialReleaseId);
  copyRepoToReleaseSlot(repoDir, initialReleaseDir);

  const releaseMeta: ManagedSystemReleaseMetadata = {
    releaseId: initialReleaseId,
    commitSha: initialCommitSha,
    releasedAt: new Date().toISOString(),
    previousReleaseId: null,
    slug,
    healthPath: manifest.healthPath,
  };
  NodeFS.writeFileSync(
    NodePath.join(initialReleaseDir, RELEASE_METADATA_FILE),
    `${JSON.stringify(releaseMeta, null, 2)}\n`,
    "utf8",
  );
  setTreeReadOnly(initialReleaseDir, true);
  const currentReleaseDir = switchCurrentReleaseSlot(releasesDir, initialReleaseId);

  return {
    rootDir,
    repoDir,
    releasesDir,
    currentReleaseDir,
    initialReleaseId,
    initialCommitSha,
    manifest,
    filesCreated,
  };
}

/**
 * Zero-bloat 1-line routing hint (< 80 chars).
 * Returns null for ordinary Bots without associated/accessible Managed Systems.
 */
export function buildGoldenStackAndSystemsGuidance(input: {
  readonly botId: string | null;
  readonly accessibleSystems: ReadonlyArray<{
    readonly slug: string;
    readonly name: string;
    readonly status: string;
    readonly ownerBotId: string;
    readonly toolCount: number;
  }>;
}): string | null {
  const count = input.accessibleSystems.length;
  if (count === 0) return null;
  return `[关联系统(${count})] 读botvis_app_dev_guide，调botvis_app_list_tools/botvis_app_call_tool`;
}

/**
 * Detects vague app/system/website building requests from everyday users so the Bot
 * prioritizes the 2-in-1 onboarding choice ("Botvis Managed System (Recommended) vs One-Off Script").
 */
export function isVagueSystemBuildIntent(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) return false;
  // Skip if user already chose one of the 2-in-1 options explicitly
  if (/托管业务系统|botvis-golden-v1|一次性脚本|one-off script|managed system/i.test(normalized)) {
    return false;
  }
  return /(?:帮我|我想|给我|我要|想)?(?:做|搭|建|写|开发)(?:一个|个)?(?:网站|网页|系统|后台|管理后台|管理系统|看板|仪表盘|工具站|台账|进销存|记账|CRM|ERP|OA|CMS|库存|订单|客户管理|web\s*app|dashboard|portal|tracker)/i.test(
    normalized,
  );
}

/**
 * Full on-demand Golden App Stack development & release manual returned by `botvis_app_dev_guide`.
 */
export function buildGoldenAppDevGuide(options?: {
  readonly system?: {
    readonly slug: string;
    readonly name: string;
    readonly rootDir: string;
    readonly repoDir: string;
    readonly runtimeDir: string;
    readonly schemaName: string;
    readonly activeReleaseId?: string | null | undefined;
    readonly status: string;
  } | null;
}): string {
  const systemBlock = options?.system
    ? [
        `## Target Managed System: ${options.system.name} (${options.system.slug})`,
        `- Status: ${options.system.status}, Active Release: ${options.system.activeReleaseId ?? "legacy"}`,
        `- Editable Source Repo (\`repo/\`): ${options.system.repoDir}`,
        `- Read-Only Running Slot (\`releases/current/\`): ${options.system.runtimeDir}`,
        `- Database Schema: ${options.system.schemaName}`,
        "",
      ]
    : [];

  return [
    "# Botvis Golden App Stack & Dual-Form Release Guide",
    "",
    ...systemBlock,
    "## 1. Golden Stack Chassis (`botvis-golden-v1`)",
    "- Runtime: Node.js + TypeScript + Hono REST API + built-in `/mcp` (Streamable HTTP JSON-RPC 2.0 with `BOTVIS_APP_MCP_TOKEN`) + `/health` + React/Vite respecting `BOTVIS_APP_BASE_PATH` + Multi-Schema PostgreSQL (`DATABASE_URL` with `search_path=app_<slug>`).",
    `- Custom stack (\`stack: "custom"\`) requires explicit user confirmation after warning: "${CUSTOM_STACK_WARNING_ZH}".`,
    "",
    "### Data ownership",
    "- Keep development, testing and production separate, including shared stores. Verify the target environment before connecting. Never derive shared paths from a parent of the instance database or fall back to production.",
    "- Default to private instance storage via `DATABASE_URL` and `BOTVIS_APP_DATA_DIR`. A suite can share selected tables in one environment while keeping other data private. Creation provisions only the private schema.",
    "- For a suite, identify the shared store, its migration owner, member apps and allowed operations. Reuse an authorized store or owner service. Clarify ambiguous membership before linking.",
    "- Use stable business keys for platform or tenant boundaries, independent of `BOTVIS_APP_SLUG` and its instance suffixes. Scope reads, writes and uniqueness constraints accordingly. Allow aggregate access only to authorized members and preserve shared records when removing a member.",
    "- Verify that members see intended shared records, private records stay private, and the same keys in other environments remain unaffected.",
    "",
    "## 2. Dual-Form Physical Isolation (`repo/` vs `releases/current/`)",
    "- ALWAYS edit source code ONLY inside `managed-apps/<slug>/repo/` (a local Git repository).",
    "- NEVER edit or write to `managed-apps/<slug>/releases/` (immutable read-only release slots).",
    "- NEVER spawn bare/daemon processes (`node runtime/boot.mjs`, `npm start`, `npm run dev`, `nohup`, `&`) inside `managed-apps/<slug>`; Supervisor runs `releases/current/` automatically.",
    "",
    "## 3. Deterministic Lifecycle Tools",
    "- `botvis_app_create`: Create & scaffold a Golden App (`repo/` git init + initial `releases/current/` slot + isolated DB schema + optional auto-start).",
    "- `botvis_app_diff`: Inspect unreleased `repo/` edits & commits against `releases/current/`.",
    "- `botvis_app_release`: Commit `repo/`, run build/syntax checks, snapshot to a new `releases/<id>/` slot, run blue-green `/health` probe on a temporary port, lock read-only, atomically switch `releases/current`, and cut over the running service.",
    "- `botvis_app_revert`: Revert unreleased `repo/` edits (`mode: 'repo'`) or roll back `releases/current` to the previous release (`mode: 'release'`).",
    "- `botvis_app_list_tools` / `botvis_app_call_tool`: Discover and invoke `/mcp` tools across any authorized Managed System in the workspace.",
  ].join("\n");
}
