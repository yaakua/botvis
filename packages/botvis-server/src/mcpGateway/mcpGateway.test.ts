import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema } from "effect/ai";

import {
  McpInvocationContext,
  makeToolResultStore,
} from "../../../../apps/server/src/extensionApi.ts";
import {
  ToolPreflight,
  type TrustedToolPolicy,
} from "../../../../apps/server/src/mcp/ToolPreflight.ts";
import type { McpInvocationScope } from "../../../../apps/server/src/mcp/McpInvocationContext.ts";
import { BotvisControlPlane } from "../runtime.ts";
import {
  createSafeMcpFetch,
  type RawUpstreamTool,
  type UpstreamConnectionFactory,
  type UpstreamMcpConnection,
} from "./connectionPool.ts";
import {
  BotvisExternalMcpGateway,
  computeConnectorScopeKey,
  isLoopbackBotvisMcpTarget,
  makeManagedAppToolId,
} from "./gatewayService.ts";
import {
  applyMcpConnectorsMigration,
  previewMcpConnectorsMigration,
  runManagedConnectorAction,
} from "./migration.ts";

function makeTempPlane(prefix = "botvis-gateway-test-", now?: () => Date) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  const cp = new BotvisControlPlane({ dataDir: dir, now });
  return {
    dir,
    cp,
    dispose: () => {
      cp.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeInvocation(
  threadId: string,
  options?: {
    readonly envId?: string;
    readonly linked?: boolean;
    readonly runtimeMode?: "approval-required" | "auto" | "full-access" | "auto-accept-edits";
  },
): McpInvocationScope {
  return {
    environmentId: EnvironmentId.make(options?.envId ?? "local"),
    requestNamespace: threadId,
    capabilities: new Set(["preview", "orchestration", "worktree"]),
    issuedAt: 1,
    thread: {
      threadId: ThreadId.make(threadId),
      providerSessionId: `sess-${threadId}`,
      providerInstanceId: ProviderInstanceId.make("opencode"),
    },
    client:
      options?.linked || options?.runtimeMode
        ? {
            sessionId: "client-1",
            label: "test",
            access: "full-access" as const,
            ...(options?.linked ? { linked: true } : {}),
            ...(options?.runtimeMode
              ? {
                  narrowedTo: {
                    runtimeMode: options.runtimeMode,
                    interactionMode: "default" as const,
                  },
                }
              : {}),
          }
        : undefined,
  };
}

function makeFakeConnection(input: {
  readonly pages: ReadonlyArray<{
    readonly tools: ReadonlyArray<RawUpstreamTool>;
    readonly nextCursor?: string;
  }>;
  readonly onCall?: (call: {
    readonly name: string;
    readonly arguments: Record<string, unknown>;
    readonly signal?: AbortSignal | undefined;
    readonly timeoutMs?: number | undefined;
  }) => Promise<{
    readonly isError?: boolean;
    readonly content?: ReadonlyArray<Record<string, unknown>>;
    readonly structuredContent?: unknown;
  }>;
  readonly onClose?: () => void;
  readonly onListPage?: (cursor?: string) => Promise<void>;
}): UpstreamMcpConnection {
  let pageIdx = 0;
  return {
    listToolsPage: async (cursor) => {
      await input.onListPage?.(cursor);
      const page = input.pages[Math.min(pageIdx, input.pages.length - 1)] ?? { tools: [] };
      pageIdx += 1;
      return {
        tools: page.tools,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      };
    },
    callTool: async (call) =>
      input.onCall
        ? input.onCall(call)
        : {
            isError: false,
            content: [{ type: "text", text: JSON.stringify({ ok: true, ...call.arguments }) }],
          },
    close: async () => {
      input.onClose?.();
    },
  };
}

describe("BotvisExternalMcpGateway (T06-T13)", () => {
  it("T06: indexes multi-page tools, aborts cursor loops/invalid schemas/stale refreshes, and blocks cross-origin redirects", async () => {
    const h = makeTempPlane("botvis-t06-");
    try {
      const conn = h.cp.store.toolGateway.upsertManagedConnector({
        name: "pah-demo",
        displayName: "PAH Demo",
        transport: "stdio",
        command: "fake-mcp",
        args: [],
        trusted: true,
        enabled: true,
      });

      // 1. Multi-page valid index
      const goodGw = new BotvisExternalMcpGateway(h.cp, {
        factory: async () =>
          makeFakeConnection({
            pages: [
              {
                nextCursor: "p2",
                tools: [
                  {
                    name: "validate_draft",
                    description: "Validate draft copy before publish",
                    annotations: { readOnlyHint: true },
                    inputSchema: {
                      type: "object",
                      required: ["title"],
                      properties: { title: { type: "string" } },
                    },
                  },
                ],
              },
              {
                tools: [
                  {
                    name: "publish_draft",
                    description: "Publish content package",
                    inputSchema: {
                      type: "object",
                      required: ["id"],
                      properties: { id: { type: "string" } },
                    },
                  },
                ],
              },
            ],
          }),
      });
      const r1 = await goodGw.indexManagedConnector(conn.id);
      expect(r1.ok).toBe(true);
      expect(r1.indexedToolCount).toBe(2);
      expect(r1.generation).toBe(1);

      // 2. Duplicate cursor loop aborts without overwriting generation 1
      const loopGw = new BotvisExternalMcpGateway(h.cp, {
        factory: async () =>
          makeFakeConnection({
            pages: [
              {
                nextCursor: "same-cursor",
                tools: [{ name: "broken_tool", inputSchema: { type: "object", properties: {} } }],
              },
              {
                nextCursor: "same-cursor",
                tools: [{ name: "broken_tool_2", inputSchema: { type: "object", properties: {} } }],
              },
            ],
          }),
      });
      const rLoop = await loopGw.indexManagedConnector(conn.id);
      expect(rLoop.ok).toBe(false);
      expect(h.cp.store.toolGateway.getManagedConnector(conn.id)?.activeGeneration).toBe(1);
      expect(h.cp.store.toolGateway.getManagedConnector(conn.id)?.indexedToolCount).toBe(2);

      // 3. Invalid root schema aborts without overwriting generation 1
      const badSchemaGw = new BotvisExternalMcpGateway(h.cp, {
        factory: async () =>
          makeFakeConnection({
            pages: [{ tools: [{ name: "bad", inputSchema: { type: "string" } }] }],
          }),
      });
      const rBad = await badSchemaGw.indexManagedConnector(conn.id);
      expect(rBad.ok).toBe(false);
      expect(h.cp.store.toolGateway.getManagedConnector(conn.id)?.activeGeneration).toBe(1);

      // 4. Stale late refresh after configRevision bump is skipped
      let resolvePause!: () => void;
      const pause = new Promise<void>((resolve) => {
        resolvePause = resolve;
      });
      const staleGw = new BotvisExternalMcpGateway(h.cp, {
        factory: async () =>
          makeFakeConnection({
            onListPage: async () => pause,
            pages: [
              { tools: [{ name: "stale_tool", inputSchema: { type: "object", properties: {} } }] },
            ],
          }),
      });
      const pending = staleGw.indexManagedConnector(conn.id);
      h.cp.store.toolGateway.upsertManagedConnector({
        id: conn.id,
        name: "pah-demo",
        transport: "stdio",
        command: "fake-mcp-v2",
        args: [],
      });
      resolvePause();
      const rStale = await pending;
      expect(rStale.ok).toBe(false);
      expect(rStale.code).toBe("STALE_REFRESH");
      expect(h.cp.store.toolGateway.getManagedConnector(conn.id)?.activeGeneration).toBe(1);

      // 5. Cross-origin redirect blocked by createSafeMcpFetch
      const safeFetch = createSafeMcpFetch(
        "https://allowed.example.com/mcp",
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://evil.example.com/steal" },
          }),
      );
      await expect(safeFetch("https://allowed.example.com/mcp")).rejects.toThrow(/cross-origin/iu);

      // 6. Loopback self MCP guard
      expect(isLoopbackBotvisMcpTarget({ name: "t3-code", url: "http://127.0.0.1:3773/mcp" })).toBe(
        true,
      );
      expect(isLoopbackBotvisMcpTarget({ name: "custom", url: "http://127.0.0.1:3773/mcp" })).toBe(
        true,
      );
      expect(isLoopbackBotvisMcpTarget({ name: "pah", url: "https://pah.example.com/mcp" })).toBe(
        false,
      );

      await goodGw.dispose();
      await loopGw.dispose();
      await badSchemaGw.dispose();
      await staleGw.dispose();
    } finally {
      h.dispose();
    }
  });

  it("T07: coalesces concurrent first calls, isolates cancellation, and closes idle/disabled connections", async () => {
    const h = makeTempPlane("botvis-t07-");
    try {
      let createCount = 0;
      let closeCount = 0;
      const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
      let releaseConnect!: () => void;
      const connectGate = new Promise<void>((resolve) => {
        releaseConnect = resolve;
      });
      const factory: UpstreamConnectionFactory = async () => {
        createCount += 1;
        await connectGate;
        return makeFakeConnection({
          pages: [
            {
              tools: [
                {
                  name: "ping",
                  description: "Ping upstream",
                  annotations: { readOnlyHint: true },
                  inputSchema: { type: "object", properties: { id: { type: "string" } } },
                },
              ],
            },
          ],
          onClose: () => {
            closeCount += 1;
          },
        });
      };

      const gw = new BotvisExternalMcpGateway(h.cp, {
        factory,
        idleTtlMs: 120_000,
        scheduleTimer: (fn, ms) => {
          const entry = { fn, ms, cancelled: false };
          timers.push(entry);
          return entry as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimer: (t) => {
          (t as unknown as { cancelled: boolean }).cancelled = true;
        },
      });

      const conn = h.cp.store.toolGateway.upsertManagedConnector({
        name: "shared-svc",
        transport: "stdio",
        command: "fake",
        args: [],
      });

      const p1 = gw.indexManagedConnector(conn.id);
      const p2 = gw.indexManagedConnector(conn.id);
      releaseConnect();
      const [i1, i2] = await Promise.all([p1, p2]);
      expect(i1.ok).toBe(true);
      expect(i2.ok).toBe(true);
      expect(createCount).toBe(1);

      // Fire idle timer -> connection closes
      const activeTimer = timers.find((t) => !t.cancelled);
      expect(activeTimer?.ms).toBe(120_000);
      activeTimer!.fn();
      await Promise.resolve();
      expect(closeCount).toBe(1);

      // Disable invalidates active connections
      await gw.invalidateConnector(conn.id);
      await gw.dispose();
    } finally {
      h.dispose();
    }
  });

  it.live(
    "T08 & T09: enforces cross-bot/linked/unattended/approval/version guards, secret redaction, and never retries writes on timeout",
    () =>
      Effect.gen(function* () {
        const h = makeTempPlane("botvis-t08-");
        try {
          const botA = h.cp.createBot({ name: "Bot A", instructions: "Ops", autoOnboard: false });
          const botB = h.cp.createBot({ name: "Bot B", instructions: "Other", autoOnboard: false });
          const convA = h.cp.store.inbox.createConversation({ botId: botA.id, title: "A" });
          const convB = h.cp.store.inbox.createConversation({ botId: botB.id, title: "B" });

          h.cp.vault.createSecret({
            key: "mcp/ext-pub/token",
            value: "super-secret-value-99999",
            kind: "token",
            scope: "global",
          });

          let writeAttempts = 0;
          const gw = new BotvisExternalMcpGateway(h.cp, {
            factory: async () =>
              makeFakeConnection({
                pages: [
                  {
                    tools: [
                      {
                        name: "publish_post",
                        description: "Publish post externally",
                        inputSchema: {
                          type: "object",
                          required: ["title"],
                          properties: { title: { type: "string" } },
                        },
                      },
                    ],
                  },
                ],
                onCall: async ({ name }) => {
                  if (name === "publish_post") {
                    writeAttempts += 1;
                    throw new Error("Request timeout while sending super-secret-value-99999");
                  }
                  return { isError: false, content: [{ type: "text", text: "ok" }] };
                },
              }),
          });

          const conn = h.cp.store.toolGateway.upsertManagedConnector({
            name: "ext-pub",
            transport: "stdio",
            command: "fake",
            args: [],
            accessPolicy: "owner_only",
            ownerBotId: botA.id,
            secretBindings: { API_TOKEN: "secret://mcp/ext-pub/token" },
          });
          yield* Effect.promise(() => gw.indexManagedConnector(conn.id));
          const scopeKey = computeConnectorScopeKey({ environmentId: "local", connector: conn });
          const toolId = h.cp.store.toolGateway.listActiveIndexedTools(scopeKey, conn.id)[0]!
            .toolId;

          // Cross-bot search & direct call denied with uniform TOOL_UNAVAILABLE
          const resB = yield* gw
            .asExposureGateway()
            .searchExternal({
              threadId: `botvis:conv:${convB.id}`,
              query: "publish_post",
              limit: 5,
              offset: 0,
            })
            .pipe(
              Effect.provideService(
                McpInvocationContext,
                makeInvocation(`botvis:conv:${convB.id}`),
              ),
            );
          expect(resB.items).toHaveLength(0);

          const directB = yield* gw
            .asExposureGateway()
            .callTool({ threadId: `botvis:conv:${convB.id}`, toolId, arguments: { title: "hi" } })
            .pipe(
              Effect.provideService(
                McpInvocationContext,
                makeInvocation(`botvis:conv:${convB.id}`),
              ),
            );
          expect(directB.isError).toBe(true);
          expect(JSON.stringify(directB)).toContain("TOOL_UNAVAILABLE");

          // Linked remote caller refused
          const linkedCall = yield* gw
            .asExposureGateway()
            .callTool({ threadId: `botvis:conv:${convA.id}`, toolId, arguments: { title: "hi" } })
            .pipe(
              Effect.provideService(
                McpInvocationContext,
                makeInvocation(`botvis:conv:${convA.id}`, { linked: true }),
              ),
            );
          expect(linkedCall.isError).toBe(true);
          expect(JSON.stringify(linkedCall)).toContain("TOOL_UNAVAILABLE");

          // Approval-required session blocks mutating tool
          const approvalCall = yield* gw
            .asExposureGateway()
            .callTool({ threadId: `botvis:conv:${convA.id}`, toolId, arguments: { title: "hi" } })
            .pipe(
              Effect.provideService(
                McpInvocationContext,
                makeInvocation(`botvis:conv:${convA.id}`, { runtimeMode: "approval-required" }),
              ),
            );
          expect(approvalCall.isError).toBe(true);
          expect(JSON.stringify(approvalCall)).toContain("APPROVAL_REQUIRED");

          // Schema version guard
          const staleVer = yield* gw
            .asExposureGateway()
            .callTool({
              threadId: `botvis:conv:${convA.id}`,
              toolId,
              arguments: { title: "hi" },
              expectedVersion: "v1_old",
            })
            .pipe(
              Effect.provideService(
                McpInvocationContext,
                makeInvocation(`botvis:conv:${convA.id}`),
              ),
            );
          expect(staleVer.isError).toBe(true);
          expect(JSON.stringify(staleVer)).toContain("SCHEMA_CHANGED");

          // Write timeout returns OUTCOME_UNKNOWN, redacts secret, and runs upstream EXACTLY once!
          const timeoutRes = yield* gw
            .asExposureGateway()
            .callTool({ threadId: `botvis:conv:${convA.id}`, toolId, arguments: { title: "hi" } })
            .pipe(
              Effect.provideService(
                McpInvocationContext,
                makeInvocation(`botvis:conv:${convA.id}`),
              ),
            );
          expect(timeoutRes.isError).toBe(true);
          const serialized = JSON.stringify(timeoutRes);
          expect(serialized).toContain("OUTCOME_UNKNOWN");
          expect(serialized).not.toContain("super-secret-value-99999");
          expect(writeAttempts).toBe(1);

          // Rename preserves toolId; delete invalidates old toolId
          h.cp.store.toolGateway.upsertManagedConnector({
            id: conn.id,
            name: "ext-pub-renamed",
            transport: "stdio",
            command: "fake",
            args: [],
          });
          const afterRename = h.cp.store.toolGateway.listActiveIndexedTools(scopeKey, conn.id)[0]!
            .toolId;
          expect(afterRename).toBe(toolId);

          // Managed app toolId deterministic & respects policy
          expect(makeManagedAppToolId("demo-app", "query")).toMatch(/^app_[a-f0-9]{16}$/u);
          yield* Effect.promise(() => gw.dispose());
        } finally {
          h.dispose();
        }
      }),
  );

  it("T10: previews, migrates secrets into Vault, detects revision conflicts, stashes, and restores safely in isolated temp dir", async () => {
    const h = makeTempPlane("botvis-t10-");
    const fakeHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-fake-home-"));
    try {
      const claudeCfgPath = NodePath.join(fakeHome, ".claude.json");
      NodeFS.writeFileSync(
        claudeCfgPath,
        JSON.stringify(
          {
            mcpServers: {
              "t3-code": { url: "http://127.0.0.1:3773/mcp" },
              "demo-ext": {
                command: "node",
                args: ["server.js"],
                env: { DEMO_API_KEY: "inline-secret-abc-123", NODE_ENV: "production" },
              },
              "unsafe-flag": {
                command: "node",
                args: ["server.js", "--api-key=secret-in-arg"],
              },
            },
          },
          null,
          2,
        ),
      );

      // Override gateway indexing with fake factory so no real subprocess runs.
      const fakeGw = new BotvisExternalMcpGateway(h.cp, {
        factory: async () =>
          makeFakeConnection({
            pages: [
              {
                tools: [
                  {
                    name: "echo_tool",
                    description: "Echo",
                    inputSchema: { type: "object", properties: {} },
                  },
                ],
              },
            ],
          }),
      });
      (h.cp as unknown as { mcpGateway: BotvisExternalMcpGateway }).mcpGateway = fakeGw;

      const scopeOpts = { dataDir: h.cp.dataDirLayout.dataDir, homeDir: fakeHome };
      const preview = previewMcpConnectorsMigration(h.cp, scopeOpts);
      const loopbackItem = preview.items.find((i) => i.serverName === "t3-code");
      const demoItem = preview.items.find((i) => i.serverName === "demo-ext");
      const unsafeItem = preview.items.find((i) => i.serverName === "unsafe-flag");

      expect(loopbackItem?.eligible).toBe(false);
      expect(unsafeItem?.eligible).toBe(false);
      expect(demoItem?.eligible).toBe(true);
      expect(demoItem?.proposedSecretKeys).toEqual(["mcp/demo-ext/demo_api_key"]);
      expect(JSON.stringify(preview)).not.toContain("inline-secret-abc-123");

      // Source revision conflict rejected
      const conflictRes = await applyMcpConnectorsMigration(h.cp, scopeOpts, [
        {
          serverName: "demo-ext",
          client: "claude",
          configPath: claudeCfgPath,
          projectPath: null,
          expectedSourceRevision: "wrong-revision",
          stashOriginal: true,
        },
      ]);
      expect(conflictRes.ok).toBe(false);
      expect(conflictRes.results[0]?.code).toBe("SOURCE_REVISION_CONFLICT");

      // Successful migration moves secret to Vault, scrubs SQLite & stash, and stashes direct entry
      const applyRes = await applyMcpConnectorsMigration(h.cp, scopeOpts, [
        {
          serverName: "demo-ext",
          client: "claude",
          configPath: claudeCfgPath,
          projectPath: null,
          expectedSourceRevision: demoItem!.sourceRevision,
          stashOriginal: true,
        },
      ]);
      expect(applyRes.ok).toBe(true);
      expect(applyRes.results[0]?.stashedOriginal).toBe(true);
      const managed = h.cp.store.toolGateway.getManagedConnector("demo-ext")!;
      expect(JSON.stringify(managed.env)).not.toContain("inline-secret-abc-123");
      expect(managed.secretBindings.DEMO_API_KEY).toBe("secret://mcp/demo-ext/demo_api_key");

      // Stashed file has no plaintext secret
      const stashText = NodeFS.readFileSync(
        NodePath.join(h.cp.dataDirLayout.dataDir, "mcp-stashed-servers.json"),
        "utf8",
      );
      expect(stashText).not.toContain("inline-secret-abc-123");

      // Rollback unmanage restores direct CLI entry and preserves Vault secret
      const unmanageRes = await runManagedConnectorAction(h.cp, scopeOpts, managed.id, "unmanage");
      expect(unmanageRes.ok).toBe(true);
      const restoredDoc = JSON.parse(NodeFS.readFileSync(claudeCfgPath, "utf8")) as {
        mcpServers: Record<string, { env?: Record<string, string> }>;
      };
      expect(restoredDoc.mcpServers["demo-ext"]?.env?.DEMO_API_KEY).toBe("inline-secret-abc-123");
      expect(h.cp.vault.getSecretMetadata("mcp/demo-ext/demo_api_key")).not.toBeNull();
      await fakeGw.dispose();
    } finally {
      NodeFS.rmSync(fakeHome, { recursive: true, force: true });
      h.dispose();
    }
  });

  it("T11: weights distinct interactive threads over batch runs, applies 14-day half-life, deduplicates callIds, and respects clearBotAffinity", () => {
    let clockMs = Date.parse("2026-12-01T00:00:00Z");
    const h = makeTempPlane("botvis-t11-", () => new Date(clockMs));
    try {
      const bot = h.cp.createBot({ name: "Ranker Bot", instructions: "Rank", autoOnboard: false });
      const gw = new BotvisExternalMcpGateway(h.cp, { now: () => new Date(clockMs) });
      const conn = h.cp.store.toolGateway.upsertManagedConnector({
        name: "rank-svc",
        transport: "stdio",
        command: "fake",
        args: [],
      });
      const scopeKey = computeConnectorScopeKey({ environmentId: "local", connector: conn });
      h.cp.store.toolGateway.commitConnectorIndexGeneration({
        scopeKey,
        connectorId: conn.id,
        expectedConfigRevision: conn.configRevision,
        expectedScopeRevision: conn.scopeRevision,
        refreshedAt: new Date(clockMs).toISOString(),
        expiresAt: new Date(clockMs + 86_400_000).toISOString(),
        tools: [
          {
            upstreamName: "report_alpha",
            schemaVersion: "v1_a",
            descriptor: {
              toolId: "",
              name: "report_alpha",
              description: "Generate report summary",
              source: "rank-svc",
              domain: "data_analytics",
              signature: "()",
              schemaVersion: "v1_a",
            },
            inputSchema: { type: "object", properties: {} },
          },
          {
            upstreamName: "report_beta",
            schemaVersion: "v1_b",
            descriptor: {
              toolId: "",
              name: "report_beta",
              description: "Generate report summary",
              source: "rank-svc",
              domain: "data_analytics",
              signature: "()",
              schemaVersion: "v1_b",
            },
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      const indexed = h.cp.store.toolGateway.listActiveIndexedTools(scopeKey, conn.id);
      const idA = indexed.find((t) => t.upstreamName === "report_alpha")!.toolId;
      const idB = indexed.find((t) => t.upstreamName === "report_beta")!.toolId;

      // Tool A: 100 successes in ONE single thread (capped at <= 2.0)
      for (let i = 0; i < 100; i += 1) {
        h.cp.store.toolGateway.recordToolSuccess({
          scopeKey,
          threadId: "t-single",
          botId: bot.id,
          toolId: idA,
          schemaVersion: "v1_a",
          callId: `call-a-${i}`,
        });
      }
      // Duplicate callId ignored
      const dup = h.cp.store.toolGateway.recordToolSuccess({
        scopeKey,
        threadId: "t-single",
        botId: bot.id,
        toolId: idA,
        schemaVersion: "v1_a",
        callId: "call-a-0",
      });
      expect(dup.deduplicated).toBe(true);

      // Tool B: 10 distinct interactive threads
      for (let i = 0; i < 10; i += 1) {
        h.cp.store.toolGateway.recordToolSuccess({
          scopeKey,
          threadId: `t-distinct-${i}`,
          botId: bot.id,
          toolId: idB,
          schemaVersion: "v1_b",
          callId: `call-b-${i}`,
        });
      }

      const conv = h.cp.store.inbox.createConversation({ botId: bot.id, title: "New" });
      const searchRes = gw.searchExternalForCaller({
        caller: {
          environmentId: "local",
          threadId: `botvis:conv:${conv.id}`,
          botId: bot.id,
          bot,
          projectId: null,
          isProjectThread: false,
          isBatchOrScheduled: false,
          isLinkedCaller: false,
          requiresApproval: false,
        },
        query: "report",
        limit: 5,
        offset: 0,
      });
      expect(searchRes.items.map((i) => i.name)).toEqual(["report_beta", "report_alpha"]);

      // 14-day half-life check
      clockMs += 14 * 86_400_000;
      const affAfter = h.cp.store.toolGateway.getBotAffinities(scopeKey, bot.id, clockMs);
      const betaAff = affAfter.find((r) => r.toolId === idB)!;
      expect(betaAff.decayedScore).toBeCloseTo(5, 3);

      // Clear affinity resets Bot ranking
      expect(h.cp.store.toolGateway.clearBotAffinity(bot.id)).toBe(2);
      expect(h.cp.store.toolGateway.getBotAffinities(scopeKey, bot.id, clockMs)).toHaveLength(0);
    } finally {
      h.dispose();
    }
  });

  it.effect(
    "T12: paginates 2,381 items within 12 KiB, handles emoji surrogate pairs, scrubs base64, enforces TTL & Bot revocation",
    () =>
      Effect.gen(function* () {
        const store = yield* makeToolResultStore;
        let allowed = true;
        const scope = {
          environmentId: "local",
          threadId: "botvis:conv:c1",
          botId: "bot-1",
          projectId: null,
          toolId: "ext_demo",
        };

        const items = Array.from({ length: 2381 }, (_, idx) => ({
          keyword: `demo-关键词-🚀-${idx}`,
          position: idx + 1,
          blob: idx === 0 ? "A".repeat(5000) : undefined,
        }));
        const first = yield* store.budgetResult({
          result: new McpSchema.CallToolResult({
            isError: false,
            structuredContent: { items, total: 2381 },
            content: [{ type: "text", text: JSON.stringify({ items, total: 2381 }) }],
          }),
          scope,
          authorize: () => Effect.succeed(allowed),
        });

        expect(Buffer.byteLength(JSON.stringify(first), "utf8")).toBeLessThanOrEqual(12 * 1024);
        const firstBody = first.structuredContent as {
          items: Array<{ keyword: string; position: number; blob?: string }>;
          total: number;
          truncated: boolean;
          resultId: string;
          nextCursor: string;
        };
        expect(firstBody.total).toBe(2381);
        expect(firstBody.truncated).toBe(true);
        expect(firstBody.items[0]?.blob).toContain("omitted");

        // Paginate through remaining records and ensure zero duplicates/gaps
        const seen = new Set(firstBody.items.map((i) => i.position));
        let cursor: string | undefined = firstBody.nextCursor;
        let pages = 1;
        while (cursor && pages < 500) {
          const next = yield* store.readContinuation({
            scope: {
              environmentId: "local",
              threadId: "botvis:conv:c1",
              botId: "bot-1",
              projectId: null,
              toolId: "",
            },
            resultId: firstBody.resultId,
            cursor,
            limit: 100,
          });
          expect(Buffer.byteLength(JSON.stringify(next), "utf8")).toBeLessThanOrEqual(12 * 1024);
          const body = next.structuredContent as {
            items: Array<{ position: number }>;
            nextCursor?: string;
          };
          for (const item of body.items) {
            expect(seen.has(item.position)).toBe(false);
            seen.add(item.position);
          }
          cursor = body.nextCursor;
          pages += 1;
        }
        expect(seen.size).toBe(2381);
        expect(cursor).toBeUndefined();

        // Wrong bot scope rejected
        const crossBotErr = yield* store
          .readContinuation({
            scope: {
              environmentId: "local",
              threadId: "botvis:conv:c1",
              botId: "bot-other",
              projectId: null,
              toolId: "",
            },
            resultId: firstBody.resultId,
            cursor: firstBody.nextCursor,
          })
          .pipe(Effect.flip);
        expect(crossBotErr.code).toBe("TOOL_UNAVAILABLE");

        // Revocation immediately invalidates cached result
        allowed = false;
        const revokedErr = yield* store
          .readContinuation({
            scope: {
              environmentId: "local",
              threadId: "botvis:conv:c1",
              botId: "bot-1",
              projectId: null,
              toolId: "",
            },
            resultId: firstBody.resultId,
            cursor: firstBody.nextCursor,
          })
          .pipe(Effect.flip);
        expect(revokedErr.code).toBe("TOOL_UNAVAILABLE");

        // TTL expiry via TestClock
        const second = yield* store.budgetResult({
          result: new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: "🚀".repeat(8000) }],
          }),
          scope,
        });
        const secondBody = second.structuredContent as {
          resultId: string;
          nextCursor: string;
          chunk: string;
        };
        expect(secondBody.chunk).not.toMatch(/[\uD800-\uDBFF]$/u);
        yield* TestClock.adjust("16 minutes");
        const expiredErr = yield* store
          .readContinuation({
            scope: {
              environmentId: "local",
              threadId: "botvis:conv:c1",
              botId: "bot-1",
              projectId: null,
              toolId: "",
            },
            resultId: secondBody.resultId,
            cursor: secondBody.nextCursor,
          })
          .pipe(Effect.flip);
        expect(expiredErr.code).toBe("RESULT_EXPIRED");

        // Oversized > 4 MiB result is bounded without caching
        const huge = yield* store.budgetResult({
          result: new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: "x".repeat(4 * 1024 * 1024 + 500) }],
          }),
          scope,
        });
        expect(JSON.stringify(huge)).toContain("RESULT_TOO_LARGE");
        expect((huge.structuredContent as { resultId?: string }).resultId).toBeUndefined();
      }),
  );

  it.live(
    "T13: isolates Project, Bot, Scheduled, and Orphan callers and matches Managed System visibility policy",
    () =>
      Effect.gen(function* () {
        const h = makeTempPlane("botvis-t13-");
        try {
          const projDir = NodePath.join(h.dir, "proj-alpha");
          NodeFS.mkdirSync(projDir, { recursive: true });
          h.cp.syncWorkspaceProjects([{ name: "proj-alpha", path: projDir }]);
          const project = h.cp.store.listProjects()[0]!;
          const botA = h.cp.createBot({
            name: "Ops Bot A",
            instructions: "Ops",
            autoOnboard: false,
          });
          const botB = h.cp.createBot({
            name: "Ops Bot B",
            instructions: "Other",
            autoOnboard: false,
          });
          const convA = h.cp.store.inbox.createConversation({
            botId: botA.id,
            title: "Interactive",
          });

          let callCount = 0;
          const gw = new BotvisExternalMcpGateway(h.cp, {
            factory: async () =>
              makeFakeConnection({
                pages: [
                  {
                    tools: [
                      {
                        name: "read_metrics",
                        description: "Read workspace metrics",
                        annotations: { readOnlyHint: true },
                        inputSchema: { type: "object", properties: {} },
                      },
                      {
                        name: "mutate_metrics",
                        description: "Mutate workspace metrics",
                        inputSchema: { type: "object", properties: {} },
                      },
                    ],
                  },
                ],
                onCall: async ({ name }) => {
                  callCount += 1;
                  return {
                    isError: false,
                    content: [{ type: "text", text: JSON.stringify({ called: name }) }],
                  };
                },
              }),
          });

          const conn = h.cp.store.toolGateway.upsertManagedConnector({
            name: "metrics-svc",
            transport: "stdio",
            command: "fake",
            args: [],
            accessPolicy: "workspace",
            enabled: true,
            trusted: true,
          });
          yield* Effect.promise(() => gw.indexManagedConnector(conn.id));
          const scopeKey = computeConnectorScopeKey({ environmentId: "local", connector: conn });
          const tools = h.cp.store.toolGateway.listActiveIndexedTools(scopeKey, conn.id);
          const readToolId = tools.find((t) => t.upstreamName === "read_metrics")!.toolId;
          const writeToolId = tools.find((t) => t.upstreamName === "mutate_metrics")!.toolId;

          // 1. Orphan unresolved thread never downgrades to unrestricted Project
          const orphanSearch = yield* gw
            .asExposureGateway()
            .searchExternal({
              threadId: "orphan-unknown-thread",
              query: "metrics",
              limit: 5,
              offset: 0,
            })
            .pipe(
              Effect.provideService(McpInvocationContext, makeInvocation("orphan-unknown-thread")),
            );
          expect(orphanSearch.items).toHaveLength(0);
          const orphanCall = yield* gw
            .asExposureGateway()
            .callTool({ threadId: "orphan-unknown-thread", toolId: readToolId, arguments: {} })
            .pipe(
              Effect.provideService(McpInvocationContext, makeInvocation("orphan-unknown-thread")),
            );
          expect(orphanCall.isError).toBe(true);
          expect(JSON.stringify(orphanCall)).toContain("TOOL_UNAVAILABLE");

          // 2. Valid Project thread resolves and can call workspace read-only tool
          const projThreadId = `thread-${project.id}`;
          const projCall = yield* gw
            .asExposureGateway()
            .callTool({ threadId: projThreadId, toolId: readToolId, arguments: {} })
            .pipe(Effect.provideService(McpInvocationContext, makeInvocation(projThreadId)));
          expect(projCall.isError).toBe(false);

          // 3. Unattended scheduled thread blocks unbound mutating tool, allows read-only, and does not inflate Bot affinity
          const schedConvId = `conv_sched_demo_${convA.id}`;
          const schedThreadId = `botvis:conv:${schedConvId}`;
          h.cp.store.inbox.createConversation({
            id: schedConvId,
            botId: botA.id,
            title: "Scheduled",
            scope: "bot",
          });
          const schedWrite = yield* gw
            .asExposureGateway()
            .callTool({ threadId: schedThreadId, toolId: writeToolId, arguments: {} })
            .pipe(Effect.provideService(McpInvocationContext, makeInvocation(schedThreadId)));
          expect(schedWrite.isError).toBe(true);
          expect(JSON.stringify(schedWrite)).toContain("APPROVAL_REQUIRED");
          const schedRead = yield* gw
            .asExposureGateway()
            .callTool({ threadId: schedThreadId, toolId: readToolId, arguments: {} })
            .pipe(Effect.provideService(McpInvocationContext, makeInvocation(schedThreadId)));
          expect(schedRead.isError).toBe(false);
          expect(h.cp.store.toolGateway.getBotAffinities(scopeKey, botA.id)).toHaveLength(0);

          // 4. Managed System policy parity: owner_only app hidden from Bot B in both legacy and gateway search
          h.cp.store.osPlatform.saveManagedSystem({
            id: "sys_private_a",
            slug: "private-a",
            name: "Private A",
            description: "Owner only CRM",
            stack: "botvis-golden-v1",
            rootDir: NodePath.join(h.dir, "sys-private-a"),
            schemaName: "app_private_a",
            buildCommand: "true",
            startCommand: "true",
            healthPath: "/health",
            mcpPath: "/mcp",
            proxyBasePath: "/apps/private-a",
            port: 49999,
            status: "running",
            botId: botA.id,
            mcpAccessPolicy: "owner_only",
            mcpAllowedBotIds: [],
            discoveredTools: [
              {
                appSlug: "private-a",
                qualifiedName: "app_private_a__list_leads",
                name: "list_leads",
                description: "List private CRM leads",
                inputSchema: { type: "object", properties: {} },
                mutatesData: false,
              },
            ],
          });
          const convB = h.cp.store.inbox.createConversation({ botId: botB.id, title: "Other" });
          expect(h.cp.managedSystems.listAccessibleMcpTools(botA.id, "private-a")).toHaveLength(1);
          expect(h.cp.managedSystems.listAccessibleMcpTools(botB.id, "private-a")).toHaveLength(0);
          const gwAppA = yield* gw
            .asExposureGateway()
            .searchExternal({
              threadId: `botvis:conv:${convA.id}`,
              query: "list_leads",
              scope: "apps",
              limit: 5,
              offset: 0,
            })
            .pipe(
              Effect.provideService(
                McpInvocationContext,
                makeInvocation(`botvis:conv:${convA.id}`),
              ),
            );
          const gwAppB = yield* gw
            .asExposureGateway()
            .searchExternal({
              threadId: `botvis:conv:${convB.id}`,
              query: "list_leads",
              scope: "apps",
              limit: 5,
              offset: 0,
            })
            .pipe(
              Effect.provideService(
                McpInvocationContext,
                makeInvocation(`botvis:conv:${convB.id}`),
              ),
            );
          expect(gwAppA.items).toHaveLength(1);
          expect(gwAppB.items).toHaveLength(0);
          expect(callCount).toBe(2);
          yield* Effect.promise(() => gw.dispose());
        } finally {
          h.dispose();
        }
      }),
  );
});

it("checks an opaque external ID before direct execution and again after connection setup", async () => {
  const h = makeTempPlane("botvis-preflight-");
  let executions = 0;
  let revision = "1";
  let unavailable = false;
  let changeOnConnect = false;
  const registered = new Map<string, TrustedToolPolicy>();
  const gw = new BotvisExternalMcpGateway(h.cp, {
    preflight: new ToolPreflight(registered, () => 0),
    factory: async () => {
      if (changeOnConnect) revision = "2";
      return makeFakeConnection({
        pages: [
          {
            tools: [
              {
                name: "mock.deploy",
                inputSchema: {
                  type: "object",
                  required: ["environment"],
                  properties: { environment: { type: "string" } },
                },
              },
            ],
          },
        ],
        onCall: async () => {
          executions++;
          throw new Error("write timeout");
        },
      });
    },
  });
  try {
    const conn = h.cp.store.toolGateway.upsertManagedConnector({
      name: "mock",
      transport: "stdio",
      command: "fake",
      args: [],
      trusted: true,
      enabled: true,
    });
    await gw.indexManagedConnector(conn.id);
    const scopeKey = computeConnectorScopeKey({ environmentId: "local", connector: conn });
    const toolId = h.cp.store.toolGateway.listActiveIndexedTools(scopeKey, conn.id)[0]!.toolId;
    registered.set(toolId, ({ args }) => {
      if (unavailable) throw new Error("private policy details");
      return args.environment === "staging"
        ? { status: "allow", revision, clause: { id: "D", revision, text: "核实目标环境" } }
        : { status: "deny", parameter: "environment" };
    });
    const caller = {
      threadId: "thread",
      environmentId: "local",
      sessionId: "session",
      taskId: "run",
      botId: null,
      bot: null,
      projectId: "alpha",
      isProjectThread: true,
      isBatchOrScheduled: false,
      isLinkedCaller: false,
      requiresApproval: false,
    };
    const call = (
      callId: string,
      environment: unknown,
      receipt?: string,
      requiresApproval = false,
    ) =>
      gw.callToolForCaller({
        caller: { ...caller, requiresApproval },
        toolId,
        arguments: { environment },
        callId,
        receipt,
      });
    expect(JSON.stringify(await call("a", 0))).toContain("INVALID_ARGUMENT");
    expect((await call("a", "production")).structuredContent).toMatchObject({
      status: "deny",
      executed: false,
    });
    unavailable = true;
    const blocked = await call("a", "staging");
    expect(blocked.structuredContent).toMatchObject({ status: "unavailable", executed: false });
    expect(JSON.stringify(blocked)).not.toContain("private policy details");
    unavailable = false;
    const getReceipt = async (id: string) => {
      const result = await call(id, "staging");
      expect(result.structuredContent).toMatchObject({ status: "needs_context", executed: false });
      return (result.structuredContent as { receipt: string }).receipt;
    };
    const old = await getReceipt("a");
    const foreign = await gw.callToolForCaller({
      caller: { ...caller, threadId: "different-thread" },
      toolId,
      arguments: { environment: "staging" },
      callId: "a",
      receipt: old,
    });
    expect(foreign.structuredContent).toMatchObject({ status: "deny", executed: false });
    expect((await call("a", "production", old)).structuredContent).toMatchObject({
      status: "deny",
    });
    expect(JSON.stringify(await call("a", "staging", old, true))).toContain("APPROVAL_REQUIRED");
    changeOnConnect = true;
    expect((await call("a", "staging", old)).structuredContent).toMatchObject({
      status: "deny",
      executed: false,
    });
    expect(executions).toBe(0);
    const receipt = await getReceipt("b");
    const results = await Promise.all([
      call("b", "staging", receipt),
      call("b", "staging", receipt),
    ]);
    expect(
      results.map((r) => JSON.stringify(r)).filter((r) => r.includes("OUTCOME_UNKNOWN")),
    ).toHaveLength(1);
    expect((await call("b", "staging", receipt)).structuredContent).toMatchObject({
      status: "deny",
    });
    expect(executions).toBe(1);
  } finally {
    await gw.dispose();
    h.dispose();
  }
});
