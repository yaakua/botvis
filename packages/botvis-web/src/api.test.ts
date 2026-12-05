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
      "/inbox",
      "/portfolio",
      "/schedules",
      "/approvals",
      "/vault",
      "/ontology",
    ]);
    for (const route of BOTVIS_WEB_FEATURE_META.routes) {
      expect(STABLE_ID.test(route.id)).toBe(true);
      expect(ROUTE_PATH.test(route.path)).toBe(true);
      expect(RESERVED_ROUTE_PATHS.has(route.path)).toBe(false);
      expect(TASKS_ROUTES.has(route.path)).toBe(false);
    }

    expect(BOTVIS_WEB_FEATURE_META.navigation).toEqual([]);

    expect(BOTVIS_WEB_FEATURE_META.settings.map((page) => page.path)).toEqual([
      "/settings/botvis",
      "/settings/botvis-vault",
      "/settings/botvis-schedules",
    ]);
    for (const page of BOTVIS_WEB_FEATURE_META.settings) {
      expect(STABLE_ID.test(page.id)).toBe(true);
      expect(SETTINGS_ROUTE_PATH.test(page.path)).toBe(true);
    }

    for (const surface of BOTVIS_WEB_FEATURE_META.rightPanelSurfaces) {
      expect(STABLE_ID.test(surface.id)).toBe(true);
      expect(/^[A-Z]$/.test(surface.shortcut)).toBe(true);
      expect(TAKEN_SHORTCUTS.has(surface.shortcut)).toBe(false);
    }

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
    await api.createBot({ name: "OpsAgent", projectScope: { mode: "all" } });
    await api.updateBot("bot-1", { description: "Updated" });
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
      `POST ${BOTVIS_HTTP_ROUTES.bots}`,
      `PATCH ${fillRoute(BOTVIS_HTTP_ROUTES.botById, { botId: "bot-1" })}`,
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

    // Verify Bot-owned schedule defaults inherit_bot + memory + skills ON
    const createScheduleCall = calls[9];
    expect(createScheduleCall?.body).toMatchObject({
      botId: "bot-1",
      projectScopeMode: "inherit_bot",
      inheritBotMemory: true,
      inheritBotSkills: true,
    });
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
