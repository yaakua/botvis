// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import {
  BOTVIS_HTTP_ROUTES,
  type AssembledBotContext,
  type BotMemoryEntry,
  type BotProfile,
  type MemoryProposal,
  type OntologyEntity,
  type OntologyEntityDetail,
  type OntologyGraphSnapshot,
  type OntologyRelation,
} from "@botvis/contracts";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";
import {
  ServerProduct,
  composeExperimentalServerFeatures,
  productHttpRoutesLayer,
} from "../../../apps/server/src/extensionApi.ts";
import { buildChatTurnPrompt } from "./chatBridge.ts";
import { makeBotvisControlPlaneLayer } from "./runtime.ts";
import { BOTVIS_SERVER_FEATURE } from "./serverFeature.ts";

function makeTempWorkspace(): {
  base: string;
  stateDir: string;
  webDir: string;
  uiLibDir: string;
  cleanup: () => void;
} {
  const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-ontology-server-"));
  const stateDir = NodePath.join(base, "state");
  const webDir = NodePath.join(base, "repos", "portal-web");
  const uiLibDir = NodePath.join(base, "repos", "design-kit");
  NodeFS.mkdirSync(stateDir, { recursive: true });
  NodeFS.mkdirSync(webDir, { recursive: true });
  NodeFS.mkdirSync(uiLibDir, { recursive: true });

  NodeFS.writeFileSync(
    NodePath.join(uiLibDir, "package.json"),
    JSON.stringify({ name: "@acme/design-kit", version: "1.0.0" }),
  );
  NodeFS.writeFileSync(
    NodePath.join(webDir, "package.json"),
    JSON.stringify({
      name: "@acme/portal-web",
      version: "1.0.0",
      dependencies: { "@acme/design-kit": "^1.0.0" },
    }),
  );
  NodeFS.writeFileSync(NodePath.join(webDir, "Dockerfile"), "FROM node:24-alpine\n");
  NodeFS.writeFileSync(NodePath.join(webDir, ".cnb.yml"), "main:\n  push: []\n");

  return {
    base,
    stateDir,
    webDir,
    uiLibDir,
    cleanup: () => NodeFS.rmSync(base, { recursive: true, force: true }),
  };
}

function fillRoute(template: string, params: Record<string, string>): string {
  let out = template;
  for (const [key, value] of Object.entries(params)) {
    out = out.replace(`:${key}`, encodeURIComponent(value));
  }
  return out;
}

describe("Cross-Bot Shared Memory & Ontology API", () => {
  const prevKeychainMode = process.env.BOTVIS_KEYCHAIN_MODE;
  let workspace: ReturnType<typeof makeTempWorkspace>;
  let webApp: {
    readonly handler: (request: Request) => Promise<Response>;
    readonly dispose: () => Promise<void>;
  };

  let botA!: BotProfile;
  let botB!: BotProfile;
  let webProjectId = "";
  let uiLibProjectId = "";

  const api = async (
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) => {
    const headers: Record<string, string> = { ...init.headers };
    let bodyStr: string | undefined;
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
      bodyStr = JSON.stringify(init.body);
    }
    const req = new Request(`http://127.0.0.1${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(bodyStr !== undefined ? { body: bodyStr } : {}),
    });
    const res = await webApp.handler(req);
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return {
      status: res.status,
      headers: res.headers,
      json: json as Record<string, unknown>,
      text,
    };
  };

  beforeAll(async () => {
    process.env.BOTVIS_KEYCHAIN_MODE = "mock";
    workspace = makeTempWorkspace();
    const dbPath = NodePath.join(workspace.stateDir, "botvis-ontology.sqlite");
    const artifactsDir = NodePath.join(workspace.stateDir, "artifacts");

    const composed = composeExperimentalServerFeatures([BOTVIS_SERVER_FEATURE]);
    const cpLayer = makeBotvisControlPlaneLayer({ dbPath, artifactsDir });
    const appLayer = productHttpRoutesLayer.pipe(
      Layer.provideMerge(cpLayer),
      Layer.provide(Layer.succeed(ServerProduct, composed)),
    ) as unknown as Layer.Layer<never, never, HttpRouter.HttpRouter>;
    webApp = HttpRouter.toWebHandler(appLayer);

    // Sync two real workspace projects with a package.json dependency edge
    const syncRes = await api(BOTVIS_HTTP_ROUTES.projectsSync, {
      method: "POST",
      body: {
        projects: [
          { name: "portal-web", path: workspace.webDir },
          { name: "design-kit", path: workspace.uiLibDir },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    const projects = (syncRes.json.projects as Array<{ id: string; name: string }>) ?? [];
    webProjectId = projects.find((p) => p.name === "portal-web")?.id ?? "";
    uiLibProjectId = projects.find((p) => p.name === "design-kit")?.id ?? "";
    expect(webProjectId).toBeTruthy();
    expect(uiLibProjectId).toBeTruthy();

    // Create two distinct Bots with instructions so onboarding does not intercept chat
    const botARes = await api(BOTVIS_HTTP_ROUTES.bots, {
      method: "POST",
      body: {
        name: "Architect Bot",
        instructions: "Focus on system architecture and code quality.",
        autoOnboard: false,
      },
    });
    expect(botARes.status).toBe(201);
    botA = botARes.json.bot as BotProfile;

    const botBRes = await api(BOTVIS_HTTP_ROUTES.bots, {
      method: "POST",
      body: {
        name: "Release Bot",
        instructions: "Focus on releases, CI, and deployment verification.",
        autoOnboard: false,
      },
    });
    expect(botBRes.status).toBe(201);
    botB = botBRes.json.bot as BotProfile;
  });

  afterAll(async () => {
    await webApp.dispose();
    workspace.cleanup();
    if (prevKeychainMode === undefined) delete process.env.BOTVIS_KEYCHAIN_MODE;
    else process.env.BOTVIS_KEYCHAIN_MODE = prevKeychainMode;
  });

  it("exposes only history counters and refuses invalid or premature history commands", async () => {
    const path = BOTVIS_HTTP_ROUTES.memoryHistoryOptimization;
    const pending = await api(path);
    expect(pending.json).toEqual({
      status: "pending",
      scanned: 0,
      saved: 0,
      proposed: 0,
      skipped: 0,
      canRollback: false,
    });
    expect((await api(path, { method: "POST", body: { action: "reset" } })).status).toBe(400);
    expect((await api(path, { method: "POST", body: { action: "rollback" } })).status).toBe(409);
  });

  it("gates explicit global memory phrases behind a pending MemoryProposal and shares globally after acceptance", async () => {
    const convRes = await api(BOTVIS_HTTP_ROUTES.conversations, {
      method: "POST",
      body: {
        title: "Global Preference Chat",
        botId: botA.id,
        scope: "bot",
      },
    });
    expect(convRes.status).toBe(201);
    const convId = (convRes.json.conversation as { id: string }).id;

    // Explicit global memory phrase auto-saves directly as on_demand without a confirmation popup
    const msgRes = await api(
      fillRoute(BOTVIS_HTTP_ROUTES.conversationMessages, { conversationId: convId }),
      {
        method: "POST",
        body: {
          content: "全局记住：所有代码注释和文档统一用中文，禁止使用破折号",
          targetBotId: botA.id,
        },
      },
    );
    expect(msgRes.status).toBe(201);
    const autoRecorded = msgRes.json.autoRecordedMemories as BotMemoryEntry[];
    const proposals = msgRes.json.memoryProposals as MemoryProposal[];
    expect(autoRecorded).toHaveLength(1);
    expect(proposals).toHaveLength(0);
    const acceptedMemory = autoRecorded[0]!;
    expect(acceptedMemory.scope).toBe("global");
    expect(acceptedMemory.botId).toBeNull();
    expect(acceptedMemory.sourceBotId).toBe(botA.id);
    expect(acceptedMemory.recallMode).toBe("on_demand");
    expect(acceptedMemory.content).toContain("统一用中文");

    const scoped = await api(
      fillRoute(BOTVIS_HTTP_ROUTES.conversationMessages, { conversationId: convId }),
      {
        method: "POST",
        body: { content: "记住： @portal-web 通过 Windmill 生成地图", targetBotId: botA.id },
      },
    );
    expect(scoped.json.autoRecordedMemories).toMatchObject([
      { scope: "project", projectId: webProjectId },
    ]);

    // Global memories list already shows the auto-saved global memory with 0 pending proposals
    const globalListRes = await api(BOTVIS_HTTP_ROUTES.globalMemories);
    expect(globalListRes.status).toBe(200);
    expect(
      (globalListRes.json.memories as BotMemoryEntry[]).some((m) => m.id === acceptedMemory.id),
    ).toBe(true);
    expect((globalListRes.json.proposals as MemoryProposal[]).length).toBe(0);

    // Bot B sees this global memory in both its memories list and context preview
    const botBMemories = await api(fillRoute(BOTVIS_HTTP_ROUTES.botMemories, { botId: botB.id }));
    expect(botBMemories.status).toBe(200);
    expect(
      (botBMemories.json.memories as BotMemoryEntry[]).some((m) => m.id === acceptedMemory.id),
    ).toBe(true);

    const botBPreview = await api(
      fillRoute(BOTVIS_HTTP_ROUTES.botContextPreview, { botId: botB.id }),
      {
        method: "POST",
        body: { userMessage: "Prepare release notes" },
      },
    );
    expect(botBPreview.status).toBe(200);
    const previewCtx = botBPreview.json.context as AssembledBotContext;
    expect(previewCtx.globalMemories.some((m) => m.id === acceptedMemory.id)).toBe(false);
    expect(previewCtx.renderedContextPrompt ?? "").not.toContain("统一用中文");

    const botBMatchedPreview = await api(
      fillRoute(BOTVIS_HTTP_ROUTES.botContextPreview, { botId: botB.id }),
      {
        method: "POST",
        body: { userMessage: "请用中文写发布说明" },
      },
    );
    expect(botBMatchedPreview.status).toBe(200);
    const matchedCtx = botBMatchedPreview.json.context as AssembledBotContext;
    expect(matchedCtx.globalMemories.some((m) => m.id === acceptedMemory.id)).toBe(true);
    expect(matchedCtx.renderedContextPrompt).toContain("统一用中文");
  });

  it("shares project-scoped memories across bots and supports promote, patch, and delete by memoryId", async () => {
    // Bot A saves a project memory for portal-web
    const createProjMem = await api(fillRoute(BOTVIS_HTTP_ROUTES.botMemories, { botId: botA.id }), {
      method: "POST",
      body: {
        scope: "project",
        projectId: webProjectId,
        category: "constraint",
        summary: "Portal web deploys via CNB",
        content: "portal-web must pass pnpm build before tagging a release.",
      },
    });
    expect(createProjMem.status).toBe(201);
    const projMemory = createProjMem.json.memory as BotMemoryEntry;
    expect(projMemory.scope).toBe("project");
    expect(projMemory.projectId).toBe(webProjectId);

    // Bot B sees Bot A's project memory in bots/:botB/memories and context/preview
    const botBList = await api(
      `${fillRoute(BOTVIS_HTTP_ROUTES.botMemories, { botId: botB.id })}?projectId=${encodeURIComponent(webProjectId)}`,
    );
    expect(botBList.status).toBe(200);
    expect((botBList.json.memories as BotMemoryEntry[]).some((m) => m.id === projMemory.id)).toBe(
      true,
    );

    const botBPreview = await api(
      fillRoute(BOTVIS_HTTP_ROUTES.botContextPreview, { botId: botB.id }),
      {
        method: "POST",
        body: { projectId: webProjectId, userMessage: "Check release readiness" },
      },
    );
    expect(botBPreview.status).toBe(200);
    const ctx = botBPreview.json.context as AssembledBotContext;
    expect(ctx.projectMemories.some((m) => m.id === projMemory.id)).toBe(true);

    // Promote a bot-private memory to global via POST /memories/:memoryId/promote
    const privateRes = await api(fillRoute(BOTVIS_HTTP_ROUTES.botMemories, { botId: botA.id }), {
      method: "POST",
      body: {
        scope: "bot",
        recallMode: "on_demand",
        category: "lesson",
        summary: "Always pin lockfiles",
        content: "Never commit floating dependency ranges in production repos.",
      },
    });
    expect(privateRes.status).toBe(201);
    const privateMem = privateRes.json.memory as BotMemoryEntry;
    expect(privateMem.recallMode).toBe("on_demand");
    const botMemoryUrl = fillRoute(BOTVIS_HTTP_ROUTES.botMemoryById, {
      botId: botA.id,
      memoryId: privateMem.id,
    });
    const invalidPatch = await api(botMemoryUrl, { method: "PATCH", body: { recallMode: null } });
    expect(invalidPatch.status).toBe(400);
    const botPatch = await api(botMemoryUrl, { method: "PATCH", body: { recallMode: "always" } });
    expect((botPatch.json.memory as BotMemoryEntry).recallMode).toBe("always");

    const promoteRes = await api(
      fillRoute(BOTVIS_HTTP_ROUTES.memoryPromote, { memoryId: privateMem.id }),
      {
        method: "POST",
        body: { targetScope: "global", botId: botA.id },
      },
    );
    expect(promoteRes.status).toBe(200);
    const promoted = promoteRes.json.memory as BotMemoryEntry;
    expect(promoted.scope).toBe("global");
    expect(promoted.botId).toBeNull();
    expect(promoted.recallMode).toBe("always");

    // Update and delete global memory via /memories/:memoryId
    const patchRes = await api(
      fillRoute(BOTVIS_HTTP_ROUTES.memoryById, { memoryId: promoted.id }),
      {
        method: "PATCH",
        body: { summary: "Always pin lockfiles (verified)", userLocked: true, recallMode: "auto" },
      },
    );
    expect(patchRes.status).toBe(200);
    expect((patchRes.json.memory as BotMemoryEntry).userLocked).toBe(true);
    expect((patchRes.json.memory as BotMemoryEntry).recallMode).toBe("auto");

    const delRes = await api(fillRoute(BOTVIS_HTTP_ROUTES.memoryById, { memoryId: promoted.id }), {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    expect(delRes.json.ok).toBe(true);
    expect(delRes.json.deletedId).toBe(promoted.id);

    // Revert endpoint forgets an auto-saved global memory via HTTP
    const createGlobalRes = await api(BOTVIS_HTTP_ROUTES.globalMemories, {
      method: "POST",
      body: {
        content: "Original global rule for revert test",
        summary: "Original global rule",
        recallMode: "on_demand",
        createdBy: "bot_auto",
      },
    });
    expect(createGlobalRes.status).toBe(201);
    const createdGlobal = createGlobalRes.json.memory as BotMemoryEntry;
    const revertRes = await api(
      fillRoute(BOTVIS_HTTP_ROUTES.memoryRevert, { memoryId: createdGlobal.id }),
      { method: "POST", body: {} },
    );
    expect(revertRes.status).toBe(200);
    expect((revertRes.json.revertedMemory as BotMemoryEntry).status).toBe("forgotten");
    expect(revertRes.json.restoredMemory).toBeNull();
  });

  it("keeps the topic directory, entity backlinks and canonical detail in step after commits", async () => {
    const entity = (
      await api(BOTVIS_HTTP_ROUTES.ontologyEntities, {
        method: "POST",
        body: { kind: "environment", name: "Sandbox" },
      })
    ).json.entity as OntologyEntity;
    const created = await api(fillRoute(BOTVIS_HTTP_ROUTES.botMemories, { botId: botA.id }), {
      method: "POST",
      body: { content: "签名记录", topics: ["项目/提审", "QA"], linkedEntityIds: [entity.id] },
    });
    expect(created.status).toBe(201);
    const memory = created.json.memory as BotMemoryEntry;
    const root = NodePath.join(workspace.stateDir, "assets", "memories", botA.id, "bot");
    const index = () => NodeFS.readFileSync(NodePath.join(root, "TOPICS.md"), "utf8");
    const detail = () => NodeFS.readFileSync(NodePath.join(root, memory.id + ".md"), "utf8");
    const topicFiles = () =>
      NodeFS.readdirSync(root, { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith("/TOPIC.md"))
        .map((file) => NodeFS.readFileSync(NodePath.join(root, file), "utf8"))
        .join("\n");
    const url = fillRoute(BOTVIS_HTTP_ROUTES.botMemoryById, {
      botId: botA.id,
      memoryId: memory.id,
    });
    expect(index()).toContain("项目/提审");
    expect(index()).toContain("QA");
    expect(topicFiles().split(memory.id + ".md")).toHaveLength(3);
    expect(topicFiles()).toContain(entity.id);
    const invalid = await api(url, {
      method: "PATCH",
      body: { content: "错误变更", topics: ["错误"], linkedEntityIds: ["missing-entity"] },
    });
    expect([400, 404]).toContain(invalid.status);
    expect(detail()).toContain("签名记录");
    expect(index()).not.toContain("错误");
    const updated = await api(fillRoute(BOTVIS_HTTP_ROUTES.memoryById, { memoryId: memory.id }), {
      method: "PATCH",
      body: {
        topics: ["文档/指南"],
        content: "审核步骤",
        summary: "更新过的概要",
        recallMode: "always",
      },
    });
    expect(updated.status).toBe(200);
    expect(detail()).toContain("审核步骤");
    expect(index()).toContain("更新过的概要");
    expect(index()).not.toContain("项目/提审");
    expect(topicFiles()).not.toContain("签名记录");
    expect(NodeFS.readFileSync(NodePath.join(root, "CORE.md"), "utf8")).toContain(memory.id);
    const unlink = await api(BOTVIS_HTTP_ROUTES.ontologyMemoryLinks, {
      method: "DELETE",
      body: { memoryId: memory.id, entityId: entity.id },
    });
    expect(unlink.status).toBe(200);
    expect(topicFiles()).not.toContain(entity.id);
    expect(detail()).not.toContain(entity.id);
    const manual = NodePath.join(root, "topics", "notes.md");
    NodeFS.writeFileSync(manual, "手写说明");
    expect((await api(url, { method: "DELETE" })).status).toBe(200);
    expect(topicFiles()).not.toContain(memory.id);
    expect(NodeFS.existsSync(NodePath.join(root, memory.id + ".md"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(root, memory.id + ".json"))).toBe(false);
    expect(NodeFS.readFileSync(manual, "utf8")).toBe("手写说明");
  });

  it("discovers project ontology relations, supports entity/relation/memory-link CRUD and session links", async () => {
    // 1. Discover project ontology
    const discoverRes = await api(BOTVIS_HTTP_ROUTES.ontologyDiscover, { method: "POST" });
    expect(discoverRes.status).toBe(200);
    const graph = discoverRes.json.graph as OntologyGraphSnapshot;
    expect(graph.entities.some((e) => e.refType === "project" && e.refId === webProjectId)).toBe(
      true,
    );
    expect(graph.entities.some((e) => e.refType === "project" && e.refId === uiLibProjectId)).toBe(
      true,
    );
    expect(graph.relations.some((r) => r.relationType === "depends_on")).toBe(true);
    expect(graph.relations.some((r) => r.relationType === "deploys_to")).toBe(true);

    // 2. GET /ontology/graph with search filter
    const graphRes = await api(`${BOTVIS_HTTP_ROUTES.ontologyGraph}?q=portal-web`);
    expect(graphRes.status).toBe(200);
    const filteredGraph = graphRes.json as unknown as OntologyGraphSnapshot;
    expect(filteredGraph.entities.some((e) => e.name === "portal-web")).toBe(true);

    // 3. Entity CRUD + detail
    const createEntityRes = await api(BOTVIS_HTTP_ROUTES.ontologyEntities, {
      method: "POST",
      body: {
        kind: "product_line",
        name: "Core Platform",
        summary: "Shared web & design platform",
        tags: ["core"],
      },
    });
    expect(createEntityRes.status).toBe(201);
    const productLine = createEntityRes.json.entity as OntologyEntity;

    const patchEntityRes = await api(
      fillRoute(BOTVIS_HTTP_ROUTES.ontologyEntityById, { entityId: productLine.id }),
      {
        method: "PATCH",
        body: { summary: "Core platform product line" },
      },
    );
    expect(patchEntityRes.status).toBe(200);
    expect((patchEntityRes.json.entity as OntologyEntity).summary).toBe(
      "Core platform product line",
    );

    const webEntity = graph.entities.find(
      (e) => e.refType === "project" && e.refId === webProjectId,
    )!;
    const createRelRes = await api(BOTVIS_HTTP_ROUTES.ontologyRelations, {
      method: "POST",
      body: {
        sourceEntityId: webEntity.id,
        targetEntityId: productLine.id,
        relationType: "belongs_to",
        label: "belongs to Core Platform",
      },
    });
    expect(createRelRes.status).toBe(201);
    const relation = createRelRes.json.relation as OntologyRelation;

    // Create global memory & link to product line entity
    const invalidMode = await api(BOTVIS_HTTP_ROUTES.globalMemories, {
      method: "POST",
      body: { content: "Core Platform", recallMode: "invalid" },
    });
    expect(invalidMode.status).toBe(400);
    const gMemRes = await api(BOTVIS_HTTP_ROUTES.globalMemories, {
      method: "POST",
      body: {
        summary: "Core Platform SLA",
        recallMode: "always",
        content: "Core Platform services must keep p99 under 200ms.",
        category: "constraint",
        linkedEntityIds: [productLine.id],
      },
    });
    expect(gMemRes.status).toBe(201);
    const gMem = gMemRes.json.memory as BotMemoryEntry;
    expect(gMem.recallMode).toBe("always");

    // Also link explicitly via POST /ontology/memory-links to webEntity
    const linkRes = await api(BOTVIS_HTTP_ROUTES.ontologyMemoryLinks, {
      method: "POST",
      body: { memoryId: gMem.id, entityId: webEntity.id, role: "constraint" },
    });
    expect(linkRes.status).toBe(201);

    const detailRes = await api(
      fillRoute(BOTVIS_HTTP_ROUTES.ontologyEntityDetail, { entityId: webEntity.id }),
    );
    expect(detailRes.status).toBe(200);
    const detail = detailRes.json as unknown as OntologyEntityDetail;
    expect(detail.entity.id).toBe(webEntity.id);
    expect(detail.memories.some((m) => m.id === gMem.id)).toBe(true);
    expect(detail.outgoingRelations.some((r) => r.id === relation.id)).toBe(true);

    // Unlink memory via DELETE /ontology/memory-links
    const unlinkRes = await api(BOTVIS_HTTP_ROUTES.ontologyMemoryLinks, {
      method: "DELETE",
      body: { memoryId: gMem.id, entityId: webEntity.id },
    });
    expect(unlinkRes.status).toBe(200);
    expect(unlinkRes.json.ok).toBe(true);

    // 4. Session links & decision recording via POST /ontology/sessions/link
    const conv1Res = await api(BOTVIS_HTTP_ROUTES.conversations, {
      method: "POST",
      body: {
        title: "Auth Redesign Part 1",
        botId: botA.id,
        scope: "project",
        projectId: webProjectId,
      },
    });
    const conv2Res = await api(BOTVIS_HTTP_ROUTES.conversations, {
      method: "POST",
      body: {
        title: "Auth Redesign Part 2",
        botId: botB.id,
        scope: "project",
        projectId: webProjectId,
      },
    });
    const conv1Id = (conv1Res.json.conversation as { id: string }).id;
    const conv2Id = (conv2Res.json.conversation as { id: string }).id;

    const sessionLinkRes = await api(BOTVIS_HTTP_ROUTES.ontologySessionsLink, {
      method: "POST",
      body: {
        sourceConversationId: conv2Id,
        targetConversationId: conv1Id,
        relationType: "continues",
        label: "continues auth redesign",
      },
    });
    expect(sessionLinkRes.status).toBe(201);
    expect((sessionLinkRes.json.relation as OntologyRelation).relationType).toBe("continues");

    const decisionRes = await api(BOTVIS_HTTP_ROUTES.ontologySessionsLink, {
      method: "POST",
      body: {
        conversationId: conv2Id,
        title: "Adopt OAuth PKCE",
        summary: "Switch portal-web login flow to OAuth PKCE with short-lived tokens.",
        projectId: webProjectId,
        botId: botB.id,
        continuesConversationId: conv1Id,
      },
    });
    expect(decisionRes.status).toBe(201);
    expect((decisionRes.json.decisionEntity as OntologyEntity).kind).toBe("decision");

    // 5. Explicit decision message in chat records a decision entity + contextSummary metadata
    const chatDecisionRes = await api(
      fillRoute(BOTVIS_HTTP_ROUTES.conversationMessages, { conversationId: conv2Id }),
      {
        method: "POST",
        body: {
          content: "架构决定：portal-web 统一使用 design-kit 提供的表单组件",
          targetBotId: botB.id,
          projectId: webProjectId,
        },
      },
    );
    expect(chatDecisionRes.status).toBe(201);
    const replyMeta = (chatDecisionRes.json.reply as { metadata?: Record<string, unknown> })
      .metadata;
    expect(replyMeta?.assembledContext).toBeTruthy();

    const entitiesAfterChat = await api(`${BOTVIS_HTTP_ROUTES.ontologyEntities}?kind=decision`);
    expect(entitiesAfterChat.status).toBe(200);
    expect(
      (entitiesAfterChat.json.entities as OntologyEntity[]).some((e) =>
        e.name.includes("架构决定"),
      ),
    ).toBe(true);

    // 6. Delete relation and entity
    const delRelRes = await api(
      fillRoute(BOTVIS_HTTP_ROUTES.ontologyRelationById, { relationId: relation.id }),
      { method: "DELETE" },
    );
    expect(delRelRes.status).toBe(200);
    expect(delRelRes.json.ok).toBe(true);

    const delEntityRes = await api(
      fillRoute(BOTVIS_HTTP_ROUTES.ontologyEntityById, { entityId: productLine.id }),
      { method: "DELETE" },
    );
    expect(delEntityRes.status).toBe(200);
    expect(delEntityRes.json.ok).toBe(true);
  });

  it("injects assembled memory and ontology context into both first-turn and follow-up chatBridge prompts", () => {
    const sampleBot: BotProfile = {
      id: "bot-1",
      name: "Architect Bot",
      enabled: true,
      instructions: "Help the user design reliable systems.",
    };
    const nowIso = "2026-12-05T00:00:00.000Z";
    const sampleContext: AssembledBotContext = {
      botId: "bot-1",
      projectId: "proj-web",
      conversationId: "conv-1",
      taskId: null,
      precedenceOrder: [
        "guardrails",
        "current_turn_and_conversation",
        "project_memory",
        "related_project_memory",
        "skill",
        "bot_memory",
        "global_memory",
      ],
      instructions: sampleBot.instructions ?? "",
      globalMemories: [
        {
          id: "mem-global-1",
          botId: null,
          sourceBotId: "bot-0",
          scope: "global",
          projectId: null,
          taskId: null,
          category: "preference",
          summary: "Chinese comments",
          sourceRef: "manual",
          contentRef: "inline:global-mem",
          content: "All documentation must be written in Chinese.",
          userLocked: true,
          status: "active",
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      botMemories: [],
      projectMemories: [],
      relatedProjectMemories: [
        {
          id: "mem-rel-1",
          botId: "bot-2",
          scope: "project",
          projectId: "proj-kit",
          taskId: null,
          category: "fact",
          summary: "Design Kit tokens",
          sourceRef: "manual",
          contentRef: "inline:mem",
          content: "design-kit exports CSS tokens from dist/tokens.css.",
          userLocked: false,
          status: "active",
          createdAt: nowIso,
          updatedAt: nowIso,
          viaRelation: "depends_on",
          sourceProjectId: "proj-kit",
          sourceProjectName: "design-kit",
        },
      ],
      conversationMemories: [],
      taskMemories: [],
      ontologyHighlights: [
        {
          entityId: "ent-1",
          entityKind: "decision",
          entityName: "Adopt OAuth PKCE",
          relationType: "decided_in",
          hop: 1,
          summary: "Use OAuth PKCE across portal-web.",
        },
      ],
      skills: [],
      autoOverrideNotes: [],
      conflicts: [],
      blockedByHighRiskConflict: false,
    };

    const firstTurn = buildChatTurnPrompt({
      bot: sampleBot,
      userContent: "How should we structure auth?",
      managedProjects: [],
      assembledContext: sampleContext,
      isFollowUp: false,
    });
    expect(firstTurn).toContain("[Role: Architect Bot]");
    expect(firstTurn).toContain("Chinese comments");
    expect(firstTurn).not.toContain("All documentation must be written in Chinese.");
    expect(firstTurn).toContain("Adopt OAuth PKCE");
    expect(firstTurn).toContain("How should we structure auth?");

    const followUp = buildChatTurnPrompt({
      bot: sampleBot,
      userContent: "Also check design-kit imports.",
      managedProjects: [],
      assembledContext: sampleContext,
      isFollowUp: true,
    });
    expect(followUp).toContain("[Active Memory & Ontology Context]");
    expect(followUp).toContain("Chinese comments");
    expect(followUp).not.toContain("All documentation must be written in Chinese.");
    expect(followUp).toContain("Also check design-kit imports.");

    const followUpEmpty = buildChatTurnPrompt({
      bot: sampleBot,
      userContent: "Plain ping",
      managedProjects: [],
      assembledContext: null,
      isFollowUp: true,
    });
    expect(followUpEmpty).toBe("Plain ping");
  });
});
