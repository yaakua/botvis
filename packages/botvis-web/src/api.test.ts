import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";
import type { InboxTask } from "@botvis/contracts";

import { BOTVIS_EVENTS_STREAM_PATH, createBotvisApiClient, fillRoute } from "./api.ts";
import { BOTVIS_HTTP_BASE_PATH, BOTVIS_HTTP_ROUTES } from "./contracts.ts";
import { BOTVIS_WEB_FEATURE_META } from "./featureMeta.ts";
import { detectPlaintextSecret, validateCredentialRef } from "./security.ts";
import { sortInboxTasks } from "./sorting.ts";

const STABLE_ID = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const ROUTE_PATH = /^\/[a-z0-9][a-z0-9._-]*$/;
const SETTINGS_ROUTE_PATH = /^\/settings\/[a-z0-9][a-z0-9._-]*$/;
const RESERVED_ROUTE_PATHS = new Set([
  "/connect",
  "/draft",
  "/pair",
  "/projects",
  "/pull-requests",
  "/settings",
  "/usage",
  "/welcome",
]);
const TASKS_ROUTES = new Set(["/tasks", "/workers", "/agents", "/bots", "/automations"]);
const TAKEN_SHORTCUTS = new Set(["B", "T", "F", "D", "P", "L", "M", "K", "Y", "W", "A", "R"]);

describe("BOTVIS_WEB_FEATURE registration shape & invariants", () => {
  it("declares valid, non-colliding routes, navigation, settings, and right-panel shortcut", () => {
    expect(BOTVIS_WEB_FEATURE_META.id).toBe("botvis.web");
    expect(STABLE_ID.test(BOTVIS_WEB_FEATURE_META.id)).toBe(true);
    expect(BOTVIS_WEB_FEATURE_META.version).toBe(1);

    const routePaths = BOTVIS_WEB_FEATURE_META.routes.map((route) => route.path);
    expect(routePaths).toEqual([
      "/botvis",
      "/sessions",
      "/inbox",
      "/portfolio",
      "/schedules",
      "/approvals",
      "/vault",
      "/ontology",
      "/asset-hub",
      "/assets",
      "/bot-store",
      "/developer-center",
      "/connectors",
      "/feedback",
    ]);
    for (const route of BOTVIS_WEB_FEATURE_META.routes) {
      expect(STABLE_ID.test(route.id)).toBe(true);
      expect(ROUTE_PATH.test(route.path)).toBe(true);
      expect(RESERVED_ROUTE_PATHS.has(route.path)).toBe(false);
      expect(TASKS_ROUTES.has(route.path)).toBe(false);
    }

    expect(BOTVIS_WEB_FEATURE_META.navigation).toEqual([]);

    expect(BOTVIS_WEB_FEATURE_META.settings.map((page) => page.path)).toEqual([
      "/settings/botvis-account",
      "/settings/botvis-connectors",
      "/settings/botvis",
      "/settings/botvis-vault",
      "/settings/botvis-asset-hub",
    ]);
    for (const page of BOTVIS_WEB_FEATURE_META.settings) {
      expect(STABLE_ID.test(page.id)).toBe(true);
      expect(SETTINGS_ROUTE_PATH.test(page.path)).toBe(true);
    }

    const seenSurfaceIds = new Set<string>();
    const seenSurfaceShortcuts = new Set<string>();
    for (const surface of BOTVIS_WEB_FEATURE_META.rightPanelSurfaces) {
      expect(STABLE_ID.test(surface.id)).toBe(true);
      expect(/^[A-Z]$/.test(surface.shortcut)).toBe(true);
      expect(TAKEN_SHORTCUTS.has(surface.shortcut)).toBe(false);
      expect(seenSurfaceIds.has(surface.id)).toBe(false);
      expect(seenSurfaceShortcuts.has(surface.shortcut)).toBe(false);
      seenSurfaceIds.add(surface.id);
      seenSurfaceShortcuts.add(surface.shortcut);
    }
    expect(
      BOTVIS_WEB_FEATURE_META.rightPanelSurfaces.map((surface) => ({
        id: surface.id,
        shortcut: surface.shortcut,
      })),
    ).toEqual([
      { id: "botvis.handoff", shortcut: "H" },
      { id: "botvis.quick-commands", shortcut: "Q" },
      { id: "botvis.bot-tasks", shortcut: "J" },
      { id: "botvis.bot-schedules", shortcut: "C" },
      { id: "botvis.bot-systems", shortcut: "S" },
      { id: "botvis.bot-connectors", shortcut: "N" },
    ]);

    expect(BOTVIS_EVENTS_STREAM_PATH).toBe(`${BOTVIS_HTTP_BASE_PATH}/events/stream`);

    // Verify feature.tsx wires defineExperimentalWebFeature using BOTVIS_WEB_FEATURE_META
    const featurePath = NodePath.resolve(
      NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
      "feature.tsx",
    );
    const featureSource = NodeFS.readFileSync(featurePath, "utf8");
    expect(featureSource).toContain(
      "export const BOTVIS_WEB_FEATURE = defineExperimentalWebFeature(",
    );
    expect(featureSource).toContain("sidebarSection: BotvisSidebarSectionSlot");
    expect(featureSource).toContain("BOTVIS_WEB_FEATURE_META");
  });
});

describe("Botvis API client Idempotency-Key & route mapping", () => {
  it("retains the installed workspace settings in the Bot roster", async () => {
    const uiSurface = {
      kind: "embedded_app",
      embeddedAppSlug: "sales-crm",
      defaultView: "workspace_app",
      allowViewSwitch: true,
    };
    const api = createBotvisApiClient({
      baseUrl: "",
      fetchImpl: async () => Response.json({ bots: [{ id: "sales", uiSurface }] }),
    });
    expect((await api.listBots())[0]?.uiSurface).toEqual(uiSurface);
  });

  it("injects Idempotency-Key on POST, PATCH, and DELETE mutations but not on GET", async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    let counter = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, headers });
      return new Response(JSON.stringify({ ok: true, items: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const api = createBotvisApiClient({
      baseUrl: "http://127.0.0.1:3773",
      fetchImpl: mockFetch,
      idempotencyKeyFactory: () => `test-idem-${++counter}`,
    });

    await api.listRootGroups();
    await api.createRootGroup({ name: "Workspace", path: "/tmp/ws", maxDepth: 3 });
    await api.updateProject("proj-1", { userTags: ["tier-1"] });
    await api.releaseRunLease("run-1", "lease-9", "custom-key-42");

    expect(calls).toHaveLength(4);

    // GET must not inject Idempotency-Key
    expect(calls[0]?.url).toBe(`http://127.0.0.1:3773${BOTVIS_HTTP_ROUTES.rootGroups}`);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.headers["Idempotency-Key"]).toBeUndefined();

    // POST auto-generates Idempotency-Key
    expect(calls[1]?.url).toBe(`http://127.0.0.1:3773${BOTVIS_HTTP_ROUTES.rootGroups}`);
    expect(calls[1]?.method).toBe("POST");
    expect(calls[1]?.headers["Idempotency-Key"]).toBe("test-idem-1");

    // PATCH auto-generates Idempotency-Key
    expect(calls[2]?.url).toBe(
      `http://127.0.0.1:3773${fillRoute(BOTVIS_HTTP_ROUTES.projectById, { projectId: "proj-1" })}`,
    );
    expect(calls[2]?.method).toBe("PATCH");
    expect(calls[2]?.headers["Idempotency-Key"]).toBe("test-idem-2");

    // DELETE respects explicit Idempotency-Key override
    expect(calls[3]?.url).toBe(
      `http://127.0.0.1:3773${fillRoute(BOTVIS_HTTP_ROUTES.runLeaseById, { runId: "run-1", leaseId: "lease-9" })}`,
    );
    expect(calls[3]?.method).toBe("DELETE");
    expect(calls[3]?.headers["Idempotency-Key"]).toBe("custom-key-42");
  });

  it("maps v0.2 Bot CRUD, skills, memories, proposals, conflicts, schedules, vault, and migration endpoints", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      return new Response(
        JSON.stringify({
          ok: true,
          bot: { id: "bot-1", name: "OpsAgent", enabled: true },
          bots: [],
          templates: [],
          projects: [],
          projectScope: { mode: "all" },
          skills: [],
          skill: { id: "skill-1", botId: "bot-1", name: "Audit", enabled: true },
          memories: [],
          memory: { id: "mem-1", botId: "bot-1", scope: "bot" },
          proposals: [],
          proposal: { id: "prop-1", botId: "bot-1", status: "accepted" },
          schedules: [],
          schedule: { id: "sch-1", botId: "bot-1", projectScopeMode: "inherit_bot" },
          secrets: [],
          secret: { id: "sec-1", key: "cf/token", secretRef: "secret://cf/token" },
          logs: [],
          filename: "vault.botvis-vault.enc",
          envelope: { format: "botvis-vault-enc-v1", secretCount: 1 },
          preview: {
            format: "dotenv",
            total: 1,
            newCount: 1,
            conflictCount: 0,
            items: [],
            warnings: [],
          },
          result: {
            format: "dotenv",
            strategy: "skip",
            imported: 1,
            overwritten: 0,
            renamed: 0,
            skipped: 0,
            items: [],
            warnings: [],
          },
          dataDir: { dataDir: "/Users/me/.botvis", upgradeSafe: true },
          bundle: { format: "botvis-migration-v1", excludedPlaintextSecrets: true },
          report: { importedAt: "2026-12-04T00:00:00Z", botsImported: 1 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const api = createBotvisApiClient({
      baseUrl: "http://127.0.0.1:3773",
      fetchImpl: mockFetch,
    });

    // Empty bot roster stays empty (no hardcoded fallback)
    expect(await api.listBots()).toEqual([]);
    await api.listBotTemplates();
    await api.checkBotTemplateDependencies("cluster-ecom-fullchain");
    await api.installBotTemplateDependency("cluster-ecom-fullchain", "dep-ffmpeg");
    await api.installBotTemplate("cluster-ecom-fullchain", { locale: "zh" });
    await api.createBot({ name: "OpsAgent", projectScope: { mode: "all" } });
    await api.updateBot("bot-1", { description: "Updated" });
    await api.ensureBotChatProfile("bot-1", { locale: "zh" });
    await api.getBotProjects("bot-1");
    await api.createBotSkill("bot-1", { name: "Audit", content: "1. Check" });
    await api.listBotMemories("bot-1", { scope: "bot", status: "active" });
    await api.resolveBotMemoryProposal("bot-1", "prop-1", { decision: "accept" });
    await api.resolveBotConflict("bot-1", {
      choice: "prefer_memory_update_skill",
      memoryId: "mem-1",
      skillId: "skill-1",
    });
    await api.createBotSchedule("bot-1", {
      name: "Daily",
      promptTemplate: "Check all",
      cron: "0 9 * * *",
      timezone: "UTC",
    });
    await api.createSecret({ key: "cf/token", value: "top-secret-value", scope: "global" });
    await api.listSecretAccessLogs("sec-1", 20);
    await api.exportSecretsVault("strong-passphrase");
    await api.previewSecretsImport({ format: "dotenv", payload: "A=1", strategy: "skip" });
    await api.importSecretsVault({ format: "dotenv", payload: "A=1", strategy: "skip" });
    await api.getSystemDataDir();
    await api.exportMigrationBundle();
    await api.deleteBot("bot-1");

    expect(calls.map((c) => `${c.method} ${c.url.replace("http://127.0.0.1:3773", "")}`)).toEqual([
      `GET ${BOTVIS_HTTP_ROUTES.bots}`,
      `GET ${BOTVIS_HTTP_ROUTES.botTemplates}`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.botTemplateDependenciesCheck, { templateId: "cluster-ecom-fullchain" })}`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.botTemplateDependencyInstall, { templateId: "cluster-ecom-fullchain", dependencyId: "dep-ffmpeg" })}`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.botTemplateInstall, { templateId: "cluster-ecom-fullchain" })}`,
      `POST ${BOTVIS_HTTP_ROUTES.bots}`,
      `PATCH ${fillRoute(BOTVIS_HTTP_ROUTES.botById, { botId: "bot-1" })}`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.botChatProfile, { botId: "bot-1" })}`,
      `GET ${fillRoute(BOTVIS_HTTP_ROUTES.botProjects, { botId: "bot-1" })}`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.botSkills, { botId: "bot-1" })}`,
      `GET ${fillRoute(BOTVIS_HTTP_ROUTES.botMemories, { botId: "bot-1" })}?scope=bot&status=active`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.botMemoryProposalResolve, { botId: "bot-1", proposalId: "prop-1" })}`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.botConflictsResolve, { botId: "bot-1" })}`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.botSchedules, { botId: "bot-1" })}`,
      `POST ${BOTVIS_HTTP_ROUTES.secrets}`,
      `GET ${fillRoute(BOTVIS_HTTP_ROUTES.secretAccessLogs, { secretId: "sec-1" })}?limit=20`,
      `POST ${BOTVIS_HTTP_ROUTES.secretsExport}`,
      `POST ${BOTVIS_HTTP_ROUTES.secretsImportPreview}`,
      `POST ${BOTVIS_HTTP_ROUTES.secretsImport}`,
      `GET ${BOTVIS_HTTP_ROUTES.systemDataDir}`,
      `POST ${BOTVIS_HTTP_ROUTES.migrationExport}`,
      `DELETE ${fillRoute(BOTVIS_HTTP_ROUTES.botById, { botId: "bot-1" })}`,
    ]);

    // Verify Bot-owned schedule defaults to Bot-only scope (no project fan-out) + memory + skills ON
    const createScheduleCall = calls.find((c) =>
      c.url.endsWith(fillRoute(BOTVIS_HTTP_ROUTES.botSchedules, { botId: "bot-1" })),
    );
    expect(createScheduleCall?.body).toMatchObject({
      botId: "bot-1",
      projectScopeMode: "none",
      targetScope: "bot",
      inheritBotMemory: true,
      inheritBotSkills: true,
    });
  });

  it("hides unavailable history optimization and preserves errors and action results", async () => {
    const calls: Array<{ method: string; body: unknown }> = [];
    const result = {
      status: "failed",
      scanned: 9,
      saved: 2,
      proposed: 1,
      skipped: 6,
      canRollback: true,
    };
    const api = createBotvisApiClient({
      baseUrl: "http://127.0.0.1:3773",
      fetchImpl: async (input, init) => {
        expect(input).toBe(`http://127.0.0.1:3773${BOTVIS_HTTP_ROUTES.memoryHistoryOptimization}`);
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
        calls.push({ method: init?.method ?? "GET", body });
        if (calls.length === 1) return new Response(null, { status: 404 });
        if (calls.length === 2) return new Response(null, { status: 503 });
        if (body?.action === "rollback")
          return Response.json({ ...result, status: "rolled_back", canRollback: false });
        return Response.json(body?.action === "resume" ? { ...result, status: "running" } : result);
      },
    });

    await expect(api.getMemoryHistoryOptimization()).resolves.toBeNull();
    await expect(api.getMemoryHistoryOptimization()).rejects.toMatchObject({ status: 503 });
    await expect(api.getMemoryHistoryOptimization()).resolves.toEqual(result);
    await expect(api.updateMemoryHistoryOptimization("resume")).resolves.toMatchObject({
      status: "running",
    });
    await expect(api.updateMemoryHistoryOptimization("rollback")).resolves.toMatchObject({
      status: "rolled_back",
      canRollback: false,
    });
    expect(calls.slice(2)).toEqual([
      { method: "GET", body: null },
      { method: "POST", body: { action: "resume" } },
      { method: "POST", body: { action: "rollback" } },
    ]);
  });

  it("maps global memory, memory promotion, and ontology graph API endpoints", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      return new Response(
        JSON.stringify({
          ok: true,
          deletedId: "id-1",
          memories: [{ id: "mem-g1", botId: null, scope: "global", content: "Always use pnpm" }],
          memory: { id: "mem-g1", botId: null, scope: "global", content: "Always use pnpm" },
          proposals: [],
          proposal: { id: "prop-g1", botId: "bot-1", targetScope: "global", status: "accepted" },
          skill: null,
          entities: [],
          relations: [],
          memoryLinks: [],
          stats: {
            entityCount: 1,
            relationCount: 0,
            globalMemoryCount: 1,
            sharedProjectMemoryCount: 0,
            linkedMemoryCount: 0,
          },
          entity: { id: "ent-1", kind: "concept", name: "Auth" },
          detail: {
            entity: { id: "ent-1", kind: "concept", name: "Auth" },
            outgoingRelations: [],
            incomingRelations: [],
            memories: [],
            linkedSessions: [],
          },
          relation: {
            id: "rel-1",
            sourceEntityId: "ent-1",
            targetEntityId: "ent-2",
            relationType: "depends_on",
          },
          link: { memoryId: "mem-g1", entityId: "ent-1", role: "subject" },
          graph: {
            entities: [],
            relations: [],
            memoryLinks: [],
            memories: [],
            stats: {
              entityCount: 0,
              relationCount: 0,
              globalMemoryCount: 0,
              sharedProjectMemoryCount: 0,
              linkedMemoryCount: 0,
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const api = createBotvisApiClient({
      baseUrl: "http://127.0.0.1:3773",
      fetchImpl: mockFetch,
    });

    const globalRes = await api.listGlobalMemories("active");
    expect(globalRes.memories).toHaveLength(1);
    await api.createGlobalMemory({ content: "Always use pnpm", category: "preference" });
    await api.updateMemory("mem-g1", { userLocked: true });
    await api.deleteMemory("mem-g1");
    await api.promoteMemory("mem-1", { targetScope: "global", botId: "bot-1" });
    await api.listAllMemoryProposals({ status: "pending", targetScope: "global" });
    await api.resolveGlobalMemoryProposal("prop-g1", { decision: "accept" });
    await api.getOntologyGraph({ kind: "project", q: "api" });
    await api.discoverOntology();
    await api.createOntologyEntity({ kind: "concept", name: "Auth" });
    await api.updateOntologyEntity("ent-1", { summary: "JWT auth" });
    await api.getOntologyEntityDetail("ent-1");
    await api.deleteOntologyEntity("ent-1");
    await api.createOntologyRelation({
      sourceEntityId: "ent-1",
      targetEntityId: "ent-2",
      relationType: "depends_on",
    });
    await api.deleteOntologyRelation("rel-1");
    await api.linkMemoryToEntity("mem-g1", "ent-1", "constraint");
    await api.unlinkMemoryFromEntity("mem-g1", "ent-1");
    await api.linkOntologySessions({
      sourceConversationId: "conv-2",
      targetConversationId: "conv-1",
      relationType: "continues",
    });

    expect(calls.map((c) => `${c.method} ${c.url.replace("http://127.0.0.1:3773", "")}`)).toEqual([
      `GET ${BOTVIS_HTTP_ROUTES.globalMemories}?status=active`,
      `POST ${BOTVIS_HTTP_ROUTES.globalMemories}`,
      `PATCH ${fillRoute(BOTVIS_HTTP_ROUTES.memoryById, { memoryId: "mem-g1" })}`,
      `DELETE ${fillRoute(BOTVIS_HTTP_ROUTES.memoryById, { memoryId: "mem-g1" })}`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.memoryPromote, { memoryId: "mem-1" })}`,
      `GET ${BOTVIS_HTTP_ROUTES.memoryProposalsAll}?status=pending&targetScope=global`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.memoryProposalResolveGlobal, { proposalId: "prop-g1" })}`,
      `GET ${BOTVIS_HTTP_ROUTES.ontologyGraph}?kind=project&q=api`,
      `POST ${BOTVIS_HTTP_ROUTES.ontologyDiscover}`,
      `POST ${BOTVIS_HTTP_ROUTES.ontologyEntities}`,
      `PATCH ${fillRoute(BOTVIS_HTTP_ROUTES.ontologyEntityById, { entityId: "ent-1" })}`,
      `GET ${fillRoute(BOTVIS_HTTP_ROUTES.ontologyEntityDetail, { entityId: "ent-1" })}`,
      `DELETE ${fillRoute(BOTVIS_HTTP_ROUTES.ontologyEntityById, { entityId: "ent-1" })}`,
      `POST ${BOTVIS_HTTP_ROUTES.ontologyRelations}`,
      `DELETE ${fillRoute(BOTVIS_HTTP_ROUTES.ontologyRelationById, { relationId: "rel-1" })}`,
      `POST ${BOTVIS_HTTP_ROUTES.ontologyMemoryLinks}`,
      `DELETE ${BOTVIS_HTTP_ROUTES.ontologyMemoryLinks}?memoryId=mem-g1&entityId=ent-1`,
      `POST ${BOTVIS_HTTP_ROUTES.ontologySessionsLink}`,
    ]);
  });

  it("removes hardcoded DEFAULT_BOT_ROSTER fallback from BotvisHubView", () => {
    const hubPath = NodePath.resolve(
      NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
      "views/BotvisHubView.tsx",
    );
    const hubSource = NodeFS.readFileSync(hubPath, "utf8");
    expect(hubSource).not.toContain("DEFAULT_BOT_ROSTER");
  });
});

describe("Plaintext secret guard (credentialRef enforcement)", () => {
  it("rejects raw API keys, tokens, and untagged values while accepting reference schemes", () => {
    expect(detectPlaintextSecret("sk-proj-1234567890abcdef1234567890")).not.toBeNull();
    expect(detectPlaintextSecret("sk-ant-api03-abcdef1234567890abcdef")).not.toBeNull();
    expect(detectPlaintextSecret("ghp_1234567890abcdef1234567890")).not.toBeNull();
    expect(detectPlaintextSecret("Bearer supersecrettoken123456")).not.toBeNull();

    expect(validateCredentialRef("sk-proj-1234567890abcdef1234567890").ok).toBe(false);
    expect(validateCredentialRef("ghp_1234567890abcdef1234567890").ok).toBe(false);
    expect(validateCredentialRef("raw-unprefixed-secret").ok).toBe(false);

    expect(validateCredentialRef("keychain://botvis/claude/default").ok).toBe(true);
    expect(validateCredentialRef("env:ANTHROPIC_API_KEY").ok).toBe(true);
    expect(validateCredentialRef("oauth:codex-work").ok).toBe(true);
    expect(validateCredentialRef("1password://Engineering/Codex/key").ok).toBe(true);
  });

  it("blocks createAccount before issuing any network request if credentialRef is a plaintext secret", async () => {
    let called = false;
    const api = createBotvisApiClient({
      fetchImpl: async () => {
        called = true;
        return new Response("{}", { status: 200 });
      },
    });

    await expect(
      api.createAccount({
        provider: "claude",
        displayName: "Bad Account",
        credentialRef: "sk-ant-api03-plaintextsecretvalue1234567890",
      }),
    ).rejects.toThrow(/Plaintext secret rejected/i);
    expect(called).toBe(false);
  });
});

describe("Global Task Center 9-tier priority sorting", () => {
  it("orders tasks strictly by needs_user -> approval -> blocked -> failed -> in_progress -> to_verify -> queued -> done -> cancelled", () => {
    const makeTask = (id: string, status: InboxTask["status"]): InboxTask => ({
      id,
      title: id,
      description: "",
      scope: "global",
      primaryProjectId: null,
      parentTaskId: null,
      sourceConversationId: null,
      scheduleId: null,
      source: "chat",
      status,
      needsAction:
        status === "needs_user" ||
        status === "approval" ||
        status === "blocked" ||
        status === "failed",
      priority: "normal",
      createdAt: "2026-12-03T00:00:00Z",
      updatedAt: "2026-12-03T00:00:00Z",
      completedAt: null,
      isRead: false,
      readAt: null,
      linkedProjectIds: [],
      childCount: 0,
      activeRunCount: 0,
      pendingApprovalCount: 0,
    });

    const input: InboxTask[] = [
      makeTask("t-cancelled", "cancelled"),
      makeTask("t-done", "done"),
      makeTask("t-queued", "queued"),
      makeTask("t-verify", "to_verify"),
      makeTask("t-progress", "in_progress"),
      makeTask("t-failed", "failed"),
      makeTask("t-blocked", "blocked"),
      makeTask("t-approval", "approval"),
      makeTask("t-needs-user", "needs_user"),
    ];

    expect(sortInboxTasks(input).map((task) => task.status)).toEqual([
      "needs_user",
      "approval",
      "blocked",
      "failed",
      "in_progress",
      "to_verify",
      "queued",
      "done",
      "cancelled",
    ]);
  });
});

describe("Quick Commands API client & SSE log stream", () => {
  it("maps Quick Command CRUD, run/stop/logs, and proposal endpoints with Idempotency-Key", async () => {
    const calls: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: unknown;
    }> = [];
    let counter = 0;

    const sampleCommand = {
      id: "qcmd-1",
      scope: "project",
      projectId: "proj-1",
      workspaceRoot: "/ws/app",
      botId: null,
      name: "Run tests",
      description: null,
      command: "pnpm test",
      cwd: ".",
      category: "test",
      longRunning: false,
      confirmBeforeRun: false,
      source: "manual",
      sourceConversationId: null,
      sourceThreadId: null,
      pinned: true,
      sortOrder: 0,
      lastRunId: "qcrun-1",
      lastRunStatus: "succeeded",
      lastRunAt: "2026-12-06T12:00:00Z",
      createdAt: "2026-12-06T12:00:00Z",
      updatedAt: "2026-12-06T12:00:00Z",
    };

    const sampleRun = {
      id: "qcrun-1",
      commandId: "qcmd-1",
      commandName: "Run tests",
      scope: "project",
      projectId: "proj-1",
      botId: null,
      commandSnapshot: "pnpm test",
      cwd: "/ws/app",
      status: "running",
      pid: 1234,
      exitCode: null,
      startedAt: "2026-12-06T12:00:00Z",
      finishedAt: null,
      durationMs: null,
      logPath: "/logs/qcrun-1.log",
      summaryTail: null,
      triggeredBy: "bot_ui",
    };

    const sampleProposal = {
      id: "qcprop-1",
      scope: "bot",
      botId: "bot-1",
      conversationId: "conv-1",
      threadId: null,
      projectId: null,
      workspaceRoot: null,
      messageId: "msg-1",
      reason: "Suggested commands",
      items: [
        {
          action: "create",
          scope: "bot",
          name: "Build",
          command: "pnpm build",
          category: "build",
        },
      ],
      status: "pending",
      createdAt: "2026-12-06T12:00:00Z",
      resolvedAt: null,
    };

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, headers, body });
      return new Response(
        JSON.stringify({
          ok: true,
          id: "qcmd-1",
          commands: [sampleCommand],
          activeRuns: [sampleRun],
          command: sampleCommand,
          runs: [sampleRun],
          run: sampleRun,
          runId: "qcrun-1",
          content: "hello\n",
          offset: 0,
          nextOffset: 6,
          totalBytes: 6,
          truncated: false,
          hasMore: false,
          proposals: [sampleProposal],
          proposal: { ...sampleProposal, status: "confirmed" },
          message: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const api = createBotvisApiClient({
      baseUrl: "http://127.0.0.1:3773",
      fetchImpl: mockFetch,
      headers: () => ({ Authorization: "Bearer test-token" }),
      idempotencyKeyFactory: () => `idem-${++counter}`,
    });

    const listRes = await api.listQuickCommands({ botId: "bot-1", scope: "project" });
    expect(listRes.commands).toHaveLength(1);
    expect(listRes.activeRuns).toHaveLength(1);

    await api.createQuickCommand({
      scope: "project",
      projectId: "proj-1",
      name: "Run tests",
      command: "pnpm test",
      category: "test",
    });
    await api.updateQuickCommand("qcmd-1", { pinned: true });
    await api.runQuickCommand("qcmd-1", { triggeredBy: "bot_ui" });
    await api.listQuickCommandRuns("qcmd-1", 10);
    await api.getQuickCommandRun("qcrun-1");
    await api.stopQuickCommandRun("qcrun-1");
    await api.getQuickCommandRunLogs("qcrun-1", { offset: 0, limit: 1024 });
    await api.listQuickCommandProposals({ botId: "bot-1", status: "pending" });
    await api.resolveQuickCommandProposal("qcprop-1", {
      decision: "confirm",
      selectedIndexes: [0],
    });
    await api.deleteQuickCommand("qcmd-1");

    expect(calls.map((c) => `${c.method} ${c.url.replace("http://127.0.0.1:3773", "")}`)).toEqual([
      `GET ${BOTVIS_HTTP_ROUTES.quickCommands}?botId=bot-1&scope=project`,
      `POST ${BOTVIS_HTTP_ROUTES.quickCommands}`,
      `PATCH ${fillRoute(BOTVIS_HTTP_ROUTES.quickCommandById, { commandId: "qcmd-1" })}`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.quickCommandRun, { commandId: "qcmd-1" })}`,
      `GET ${fillRoute(BOTVIS_HTTP_ROUTES.quickCommandRuns, { commandId: "qcmd-1" })}?limit=10`,
      `GET ${fillRoute(BOTVIS_HTTP_ROUTES.quickCommandRunById, { runId: "qcrun-1" })}`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.quickCommandRunStop, { runId: "qcrun-1" })}`,
      `GET ${fillRoute(BOTVIS_HTTP_ROUTES.quickCommandRunLogs, { runId: "qcrun-1" })}?offset=0&limit=1024`,
      `GET ${BOTVIS_HTTP_ROUTES.quickCommandProposals}?botId=bot-1&status=pending`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.quickCommandProposalResolve, { proposalId: "qcprop-1" })}`,
      `DELETE ${fillRoute(BOTVIS_HTTP_ROUTES.quickCommandById, { commandId: "qcmd-1" })}`,
    ]);

    expect(calls[0]?.headers.Authorization).toBe("Bearer test-token");
    expect(calls[0]?.headers["Idempotency-Key"]).toBeUndefined();
    expect(calls[1]?.headers["Idempotency-Key"]).toBe("idem-1");
    expect(calls[2]?.headers["Idempotency-Key"]).toBe("idem-2");
    expect(calls[10]?.headers["Idempotency-Key"]).toBe("idem-6");
  });

  it("parses chunked SSE snapshot, chunk, and exit frames with auth headers", async () => {
    const encoder = new TextEncoder();
    const sseText = [
      ": ping\n\n",
      'data: {"type":"snapshot","run":{"id":"qcrun-1","status":"running"},"content":"line1\\n","offset":0,"nextOffset":6,"totalBytes":6,"truncated":false}\n\n',
      'data: {"type":"chunk","seq":1,"text":"line2\\n","offset":12}\n\n',
      'data: {"type":"exit","run":{"id":"qcrun-1","status":"succeeded","exitCode":0}}\n\n',
    ].join("");

    // Split inside a JSON frame to verify buffered SSE parsing across chunk boundaries.
    const splitAt = Math.floor(sseText.length / 2);
    let capturedHeaders: Record<string, string> = {};

    const mockFetch: typeof fetch = async (_input, init) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(sseText.slice(0, splitAt)));
          controller.enqueue(encoder.encode(sseText.slice(splitAt)));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const api = createBotvisApiClient({
      baseUrl: "http://127.0.0.1:3773",
      fetchImpl: mockFetch,
      headers: () => ({ Authorization: "Bearer stream-token" }),
    });

    const events: string[] = [];
    const exitResult = await new Promise<{ status: string; exitCode: number | null }>((resolve) => {
      api.streamQuickCommandRunLogs("qcrun-1", {
        onSnapshot: (ev) => {
          events.push(`snapshot:${ev.content}`);
        },
        onChunk: (ev) => {
          events.push(`chunk:${ev.text}`);
        },
        onExit: (ev) => {
          events.push(`exit:${ev.run.status}`);
          resolve({ status: ev.run.status, exitCode: ev.run.exitCode });
        },
      });
    });

    expect(capturedHeaders.Accept).toBe("text/event-stream");
    expect(capturedHeaders.Authorization).toBe("Bearer stream-token");
    expect(events).toEqual(["snapshot:line1\n", "chunk:line2\n", "exit:succeeded"]);
    expect(exitResult).toEqual({ status: "succeeded", exitCode: 0 });
  });

  it("exposes typed HTTP and SSE helpers for ephemeral session background runs", async () => {
    const calls: Array<{ method: string; url: string; body: string | null }> = [];
    const encoder = new TextEncoder();

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      calls.push({
        method,
        url,
        body: typeof init?.body === "string" ? init.body : null,
      });

      if (url.includes("/stream")) {
        const sse = [
          'data: {"type":"snapshot","run":{"id":"bgrun-1","status":"running"},"content":"hello\\n","offset":0,"nextOffset":6,"totalBytes":6,"truncated":false}\n\n',
          'data: {"type":"chunk","seq":1,"text":"world\\n","offset":12}\n\n',
          'data: {"type":"exit","run":{"id":"bgrun-1","status":"stopped","exitCode":null}}\n\n',
        ].join("");
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(sse));
              controller.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }

      if (url.includes("/logs")) {
        return new Response(
          JSON.stringify({
            run: { id: "bgrun-1", status: "running" },
            runId: "bgrun-1",
            content: "hello\n",
            offset: 0,
            nextOffset: 6,
            totalBytes: 6,
            truncated: false,
            hasMore: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith(BOTVIS_HTTP_ROUTES.backgroundRuns) && method === "POST") {
        return new Response(JSON.stringify({ run: { id: "bgrun-1", status: "running" } }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (
        method === "GET" &&
        url.includes(BOTVIS_HTTP_ROUTES.backgroundRuns) &&
        url.includes("?")
      ) {
        return new Response(JSON.stringify({ runs: [{ id: "bgrun-1", status: "running" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/restart")) {
        return new Response(JSON.stringify({ run: { id: "bgrun-2", status: "running" } }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ run: { id: "bgrun-1", status: "stopped" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const api = createBotvisApiClient({ baseUrl: "", fetchImpl: mockFetch });
    const listed = await api.listBackgroundRuns({ botId: "bot-1", scope: "bot" });
    expect(listed).toHaveLength(1);

    const started = await api.startBackgroundRun({
      label: "Watch Build",
      scope: "project",
      projectId: "proj-1",
      command: "pnpm dev",
      triggeredBy: "project_ui",
    });
    expect(started.id).toBe("bgrun-1");

    const fetched = await api.getBackgroundRun("bgrun-1");
    expect(fetched.id).toBe("bgrun-1");

    const logs = await api.getBackgroundRunLogs("bgrun-1", { offset: 0, limit: 512 });
    expect(logs.content).toBe("hello\n");

    const restarted = await api.restartBackgroundRun("bgrun-1", "bot_ui");
    expect(restarted.id).toBe("bgrun-2");

    const stopped = await api.stopBackgroundRun("bgrun-1");
    expect(stopped.status).toBe("stopped");

    const streamed: string[] = [];
    await new Promise<void>((resolve) => {
      api.subscribeBackgroundRunStream("bgrun-1", {
        onSnapshot: (ev) => streamed.push(`snapshot:${ev.content}`),
        onChunk: (ev) => streamed.push(`chunk:${ev.text}`),
        onExit: (ev) => {
          streamed.push(`exit:${ev.run.status}`);
          resolve();
        },
      });
    });

    expect(streamed).toEqual(["snapshot:hello\n", "chunk:world\n", "exit:stopped"]);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BOTVIS_HTTP_ROUTES.backgroundRuns}?botId=bot-1&scope=bot`,
      `POST ${BOTVIS_HTTP_ROUTES.backgroundRuns}`,
      `GET ${fillRoute(BOTVIS_HTTP_ROUTES.backgroundRunById, { runId: "bgrun-1" })}`,
      `GET ${fillRoute(BOTVIS_HTTP_ROUTES.backgroundRunLogs, { runId: "bgrun-1" })}?offset=0&limit=512`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.backgroundRunRestart, { runId: "bgrun-1" })}`,
      `POST ${fillRoute(BOTVIS_HTTP_ROUTES.backgroundRunStop, { runId: "bgrun-1" })}`,
      `GET ${fillRoute(BOTVIS_HTTP_ROUTES.backgroundRunStream, { runId: "bgrun-1" })}`,
    ]);
  });

  it("supports thread unification endpoints with exact routes and field names", async () => {
    const calls: Array<{ method: string; url: string; body: unknown }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ method, url, body });
      if (url.includes("/ensure-thread")) {
        return new Response(
          JSON.stringify({
            projectId: "bot-host:bot-1",
            threadId: "botvis:conv:conv-1",
            created: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/context")) {
        return new Response(
          JSON.stringify({
            mode: "project",
            bot: null,
            project: null,
            conversationId: null,
            tasks: [],
            approvals: [],
            memoryProposals: [],
            quickCommandProposals: [],
            turnEnrichments: [],
            legacyMessages: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/dispatch-mention")) {
        return new Response(
          JSON.stringify({
            kind: "bot",
            ok: true,
            taskId: "task-9",
            botId: "bot-2",
            botName: "Reviewer",
            conversationId: "conv-9",
            threadId: "botvis:conv:conv-9",
            projectIds: ["proj-1"],
            launched: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          enrichment: {
            threadId: "thread-1",
            messageId: "msg-1",
            botId: null,
            projectId: "proj-2",
            citations: [],
            ontologyHighlights: [],
            memoryProposalIds: [],
            dispatchedTaskIds: ["task-1"],
            quickCommandProposalIds: [],
            createdAt: "2026-04-01T00:00:00.000Z",
            updatedAt: "2026-04-01T00:00:00.000Z",
          },
          task: null,
          childTasks: [],
          targetConversation: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const api = createBotvisApiClient({ baseUrl: "", fetchImpl: mockFetch });
    const ensured = await api.ensureConversationThread("conv-1");
    expect(ensured).toEqual({
      conversationId: "conv-1",
      projectId: "bot-host:bot-1",
      threadId: "botvis:conv:conv-1",
      created: true,
    });

    await api.getThreadContext("botvis:conv:conv-1", "proj/a");
    await api.getThreadContext("thread-plain");
    const dispatched = await api.dispatchThreadMention("thread-1", {
      targetType: "bot",
      botId: "bot-2",
      prompt: "Review PR",
    });
    expect(dispatched.kind).toBe("bot");
    await api.dispatchThreadMention("thread-1", {
      targetType: "project",
      projectId: "proj-2",
      projectIds: ["proj-2", "proj-3"],
      prompt: "Fix tests",
      executionMode: "per_project",
    });
    const resolved = await api.resolveThreadProjectAction("thread-1", {
      messageId: "msg-1",
      decision: "confirm",
      projectIds: ["proj-2"],
      executionMode: "single_session",
    });
    expect(resolved.enrichment.dispatchedTaskIds).toEqual(["task-1"]);

    expect(calls).toEqual([
      {
        method: "POST",
        url: fillRoute(BOTVIS_HTTP_ROUTES.conversationEnsureThread, { conversationId: "conv-1" }),
        body: {},
      },
      {
        method: "GET",
        url: `${fillRoute(BOTVIS_HTTP_ROUTES.threadContext, { threadId: "botvis:conv:conv-1" })}?projectId=proj%2Fa`,
        body: undefined,
      },
      {
        method: "GET",
        url: fillRoute(BOTVIS_HTTP_ROUTES.threadContext, { threadId: "thread-plain" }),
        body: undefined,
      },
      {
        method: "POST",
        url: fillRoute(BOTVIS_HTTP_ROUTES.threadDispatchMention, { threadId: "thread-1" }),
        body: { targetType: "bot", botId: "bot-2", prompt: "Review PR" },
      },
      {
        method: "POST",
        url: fillRoute(BOTVIS_HTTP_ROUTES.threadDispatchMention, { threadId: "thread-1" }),
        body: {
          targetType: "project",
          projectId: "proj-2",
          projectIds: ["proj-2", "proj-3"],
          prompt: "Fix tests",
          executionMode: "per_project",
        },
      },
      {
        method: "POST",
        url: fillRoute(BOTVIS_HTTP_ROUTES.threadProjectAction, { threadId: "thread-1" }),
        body: {
          messageId: "msg-1",
          decision: "confirm",
          projectIds: ["proj-2"],
          executionMode: "single_session",
        },
      },
    ]);
  });

  it("streams domain events via fetchImpl with auth headers for remote environments", async () => {
    const encoder = new TextEncoder();
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let aborted = false;

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(": heartbeat\n\n"));
          controller.enqueue(
            encoder.encode(
              'data: {"id":"evt-1","type":"bot.updated","createdAt":"2026-01-01T00:00:00Z","payload":{"botId":"bot-remote"}}\n\n',
            ),
          );
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const api = createBotvisApiClient({
      baseUrl: "https://remote.example.test",
      fetchImpl: mockFetch,
      headers: () => ({ Authorization: "Bearer remote-token" }),
    });

    const statuses: string[] = [];
    const received = await new Promise<{ id: string; type: string }>((resolve) => {
      const sub = api.subscribeEvents({
        onStatus: (status) => {
          statuses.push(status);
        },
        onEvent: (event) => {
          sub.close();
          resolve({ id: event.id, type: event.type });
        },
      });
    });

    expect(capturedUrl).toBe(
      "https://remote.example.test/api/extensions/botvis.core/events/stream",
    );
    expect(capturedHeaders.Accept).toBe("text/event-stream");
    expect(capturedHeaders.Authorization).toBe("Bearer remote-token");
    expect(statuses).toContain("connected");
    expect(received).toEqual({ id: "evt-1", type: "bot.updated" });
    expect(aborted).toBe(true);
  });
});
