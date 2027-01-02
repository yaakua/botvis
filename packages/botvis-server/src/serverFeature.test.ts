// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import { BOTVIS_HTTP_BASE_PATH, BOTVIS_HTTP_ROUTES, BOTVIS_RPC_NAMESPACE } from "@botvis/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";
import { HttpRouter } from "effect/http";
import {
  ProjectStoreV2,
  ProviderRegistry,
  ServerProduct,
  ThreadManagementService,
  composeExperimentalServerFeatures,
  productFeatureLayer,
  productHttpRoutesLayer,
} from "../../../apps/server/src/extensionApi.ts";
import { ServerConfig } from "../../../apps/server/src/config.ts";
import { ProjectService } from "../../../apps/server/src/project/ProjectService.ts";
import { PUBLIC_SERVER_PRODUCT } from "../../../apps/server/src/product/publicProduct.ts";
import { hasHostChatRuntime } from "./chatBridge.ts";
import { isBotvisTurnContextRegistered } from "./turnContext.ts";
import {
  BotvisControlPlane,
  BotvisControlPlaneLive,
  BotvisControlPlaneService,
  makeBotvisControlPlaneLayer,
} from "./runtime.ts";
import { BOTVIS_SERVER_FEATURE } from "./serverFeature.ts";

function makeTempWorkspace(): { rootDir: string; stateDir: string; cleanup: () => void } {
  const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-server-test-"));
  const rootDir = NodePath.join(base, "repos");
  const stateDir = NodePath.join(base, "state");
  NodeFS.mkdirSync(rootDir, { recursive: true });
  NodeFS.mkdirSync(stateDir, { recursive: true });

  // 1. High-confidence Next.js git project -> auto-promoted on scan
  const alphaDir = NodePath.join(rootDir, "web-alpha");
  NodeFS.mkdirSync(NodePath.join(alphaDir, ".git"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(alphaDir, "package.json"),
    JSON.stringify({ name: "web-alpha", dependencies: { next: "15.0.0" } }),
  );
  NodeFS.writeFileSync(NodePath.join(alphaDir, "next.config.mjs"), "export default {};\n");

  // 2. High-confidence Vite git project -> auto-promoted on scan
  const betaDir = NodePath.join(rootDir, "web-beta");
  NodeFS.mkdirSync(NodePath.join(betaDir, ".git"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(betaDir, "package.json"),
    JSON.stringify({ name: "web-beta", devDependencies: { vite: "6.0.0" } }),
  );
  NodeFS.writeFileSync(NodePath.join(betaDir, "vite.config.ts"), "export default {};\n");

  // 3. Lower-confidence pending candidate (requirements.txt only -> weight 0.65 -> conf 0.43)
  const pendingDir = NodePath.join(rootDir, "pending-tool");
  NodeFS.mkdirSync(pendingDir, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(pendingDir, "requirements.txt"), "fastapi==0.115.0\n");

  // 4. Lower-confidence candidate we will mark ignored & verify persistence across re-scan
  const ignoredDir = NodePath.join(rootDir, "ignored-scratch");
  NodeFS.mkdirSync(ignoredDir, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(ignoredDir, "Dockerfile"), "FROM node:24-alpine\n");

  return {
    rootDir,
    stateDir,
    cleanup: () => NodeFS.rmSync(base, { recursive: true, force: true }),
  };
}

describe("BOTVIS_SERVER_FEATURE end-to-end", () => {
  const prevKeychainMode = process.env.BOTVIS_KEYCHAIN_MODE;
  let workspace: ReturnType<typeof makeTempWorkspace>;
  let webApp: {
    readonly handler: (request: Request) => Promise<Response>;
    readonly dispose: () => Promise<void>;
  };
  let dbPath = "";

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

  beforeAll(() => {
    process.env.BOTVIS_KEYCHAIN_MODE = "mock";
    workspace = makeTempWorkspace();
    dbPath = NodePath.join(workspace.stateDir, "botvis-core.sqlite");
    const artifactsDir = NodePath.join(workspace.stateDir, "botvis-artifacts");

    const composed = composeExperimentalServerFeatures([BOTVIS_SERVER_FEATURE]);
    const cpLayer = makeBotvisControlPlaneLayer({ dbPath, artifactsDir });
    const appLayer = productHttpRoutesLayer.pipe(
      Layer.provideMerge(cpLayer),
      Layer.provide(Layer.succeed(ServerProduct, composed)),
    ) as unknown as Layer.Layer<never, never, HttpRouter.HttpRouter>;
    webApp = HttpRouter.toWebHandler(appLayer);
  });

  afterAll(async () => {
    await webApp.dispose();
    workspace.cleanup();
    if (prevKeychainMode === undefined) delete process.env.BOTVIS_KEYCHAIN_MODE;
    else process.env.BOTVIS_KEYCHAIN_MODE = prevKeychainMode;
  });

  it("registers cleanly in ServerProduct and PUBLIC_SERVER_PRODUCT with 1 editable default Bot, 1 unbound conversation, and optional templates", async () => {
    expect(PUBLIC_SERVER_PRODUCT.features.some((f) => f.id === "botvis.core")).toBe(true);
    expect(PUBLIC_SERVER_PRODUCT.rpc.some((r) => r.namespace === BOTVIS_RPC_NAMESPACE)).toBe(true);

    // v0.2: fresh state seeds exactly 1 editable/deletable personal Bot ("Botvis") and 1 unbound conversation
    const botsRes = await api(BOTVIS_HTTP_ROUTES.bots);
    expect(botsRes.status).toBe(200);
    const bots = botsRes.json.bots as Array<{
      id: string;
      name: string;
      customRoleLabel?: string | null;
      projectScope?: { mode: string };
      defaultProvider?: string;
      defaultModel?: string;
      permissionMode?: string;
    }>;
    expect(bots).toHaveLength(1);
    expect(bots[0]?.id).toBe("bot-default");
    expect(bots[0]?.name).toBe("Botvis");
    expect(bots[0]?.customRoleLabel).toBe("Personal Agent");
    expect(bots[0]?.projectScope?.mode).toBe("all");
    expect(bots[0]?.defaultProvider).toBeUndefined();
    expect(bots[0]?.defaultModel).toBeUndefined();
    expect(bots[0]?.permissionMode).toBeUndefined();

    const convsRes = await api(`${BOTVIS_HTTP_ROUTES.conversations}?botId=bot-default`);
    expect(convsRes.status).toBe(200);
    const convs = convsRes.json.conversations as Array<{
      id: string;
      botId: string | null;
      title: string;
      scope: string;
      projectId: string | null;
    }>;
    expect(convs).toHaveLength(1);
    expect(convs[0]).toMatchObject({
      id: "conv-default",
      botId: "bot-default",
      title: "Botvis Chat",
      scope: "bot",
      projectId: null,
    });

    // Optional starter templates are available via API
    const tplRes = await api(BOTVIS_HTTP_ROUTES.botTemplates);
    expect(tplRes.status).toBe(200);
    expect((tplRes.json.templates as unknown[]).length).toBeGreaterThanOrEqual(3);

    const accountsRes = await api(BOTVIS_HTTP_ROUTES.accounts);
    expect(accountsRes.status).toBe(200);
    const accounts = accountsRes.json.accounts as Array<{ credentialRef: string }>;
    expect(accounts).toEqual([]);

    const providersRes = await api(BOTVIS_HTTP_ROUTES.providers);
    expect(providersRes.status).toBe(200);
    expect((providersRes.json.providers as unknown[]).length).toBeGreaterThanOrEqual(3);

    const quickCommandsRes = await api(BOTVIS_HTTP_ROUTES.quickCommands);
    expect(quickCommandsRes.status).toBe(200);
    expect(quickCommandsRes.json.commands).toEqual([]);
    expect(quickCommandsRes.json.activeRuns).toEqual([]);

    const quickCommandProposalsRes = await api(BOTVIS_HTTP_ROUTES.quickCommandProposals);
    expect(quickCommandProposalsRes.status).toBe(200);
    expect(quickCommandProposalsRes.json.proposals).toEqual([]);
  });

  it("protects bot-default from deletion via runtime and HTTP API", async () => {
    const deleteRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-default`, {
      method: "DELETE",
    });
    expect(deleteRes.status).toBe(400);
    expect(deleteRes.json.code).toBe("VALIDATION_ERROR");

    const botsRes = await api(BOTVIS_HTTP_ROUTES.bots);
    expect(botsRes.status).toBe(200);
    const bots = botsRes.json.bots as Array<{ id: string }>;
    expect(bots.some((b) => b.id === "bot-default")).toBe(true);
  });

  it("initializes bot-default and cleans up untouched legacy bots on historical DBs", () => {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-legacy-upgrade-"));
    try {
      // Simulate an older installation with legacy seeded bots and default_bot_seeded already set.
      const legacy = new BotvisControlPlane({ dataDir: tempDir, skipSeed: true });
      legacy.store.setMeta("default_bot_seeded", "1");
      legacy.store.saveBot({
        id: "bot-infra-worker",
        name: "Infra Worker",
        role: "worker",
        enabled: true,
        avatar: "server",
        description:
          "Backend and infrastructure worker for Go, Rust, Python, Java, Docker, and CI tasks.",
        provider: "codex",
        model: "gpt-5.3-codex",
        permissionMode: "approval_required",
      });
      legacy.store.saveBot({
        id: "bot-observer",
        name: "Observer",
        role: "observer",
        enabled: true,
        avatar: "eye",
        description:
          "Read-only continuous health observer for repository status and portfolio anomalies.",
        provider: "local",
        model: "local-deterministic-v1",
        permissionMode: "read_only",
      });
      legacy.store.saveBot({
        id: "bot-release",
        name: "ReleaseBot",
        role: "domain",
        enabled: true,
        avatar: "rocket",
        description: "Deployment, release automation, container, and infrastructure specialist.",
        provider: "codex",
        model: "gpt-5.3-codex",
        permissionMode: "approval_required",
      });
      // Give bot-release a user message so it is treated as actively used and preserved.
      const releaseConv = legacy.store.inbox.createConversation({
        title: "Release Chat",
        botId: "bot-release",
        scope: "bot",
        projectId: null,
      });
      legacy.store.inbox.addConversationMessage({
        conversationId: releaseConv.id,
        senderType: "user",
        senderId: "user-1",
        taskId: null,
        kind: "text",
        content: "Keep this release bot",
      });
      // Also add a custom user-created bot.
      legacy.store.saveBot({
        id: "bot-custom",
        name: "My Custom Bot",
        enabled: true,
        description: "User-created bot",
      });
      legacy.close();

      // Reopen normally -> seeds bot-default + conv-default, removes untouched legacy bots, keeps used/custom bots.
      const upgraded = new BotvisControlPlane({ dataDir: tempDir });
      const botIds = upgraded.store
        .listBots()
        .map((b) => b.id)
        .sort();
      expect(botIds).toEqual(["bot-custom", "bot-default", "bot-release"]);
      expect(
        upgraded.store.inbox
          .listConversations()
          .some((c) => c.id === "conv-default" && c.botId === "bot-default"),
      ).toBe(true);
      expect(() => upgraded.deleteBot("bot-default")).toThrow(/cannot be deleted/i);
      upgraded.close();
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("scans root group, auto-promotes high-confidence projects, confirms pending, and preserves ignored on rescan", async () => {
    const createRes = await api(BOTVIS_HTTP_ROUTES.rootGroups, {
      method: "POST",
      body: { name: "Test Workspace", path: workspace.rootDir, maxDepth: 3 },
    });
    expect(createRes.status).toBe(201);
    const rootGroupId = String(createRes.json.id);

    const scanRes = await api(`${BOTVIS_HTTP_BASE_PATH}/project-root-groups/${rootGroupId}/scan`, {
      method: "POST",
      body: {},
    });
    expect(scanRes.status).toBe(200);
    const promoted = scanRes.json.promotedProjects as Array<{ id: string; name: string }>;
    expect(promoted.map((p) => p.name)).toEqual(expect.arrayContaining(["web-alpha", "web-beta"]));

    const pendingRes = await api(
      `${BOTVIS_HTTP_BASE_PATH}/project-root-groups/${rootGroupId}/candidates?reviewState=pending`,
    );
    expect(pendingRes.status).toBe(200);
    const pending = pendingRes.json.candidates as Array<{ id: string; name: string }>;
    const pendingTool = pending.find((c) => c.name === "pending-tool");
    const ignoredScratch = pending.find((c) => c.name === "ignored-scratch");
    expect(pendingTool).toBeDefined();
    expect(ignoredScratch).toBeDefined();

    // Confirm pending-tool
    const confirmRes = await api(
      `${BOTVIS_HTTP_BASE_PATH}/project-candidates/${pendingTool!.id}/confirm`,
      {
        method: "POST",
        body: { decision: "confirmed_project", userTags: ["python-api"], aliases: ["ptool"] },
      },
    );
    expect(confirmRes.status).toBe(200);
    expect((confirmRes.json.project as { name: string }).name).toBe("pending-tool");

    // Ignore ignored-scratch and re-scan -> must stay ignored & never auto-promote
    const ignoreRes = await api(
      `${BOTVIS_HTTP_BASE_PATH}/project-candidates/${ignoredScratch!.id}/ignore`,
      { method: "POST", body: {} },
    );
    expect(ignoreRes.status).toBe(200);

    const rescanRes = await api(
      `${BOTVIS_HTTP_BASE_PATH}/project-root-groups/${rootGroupId}/scan`,
      {
        method: "POST",
        body: {},
      },
    );
    expect(rescanRes.status).toBe(200);
    const rescanCandidates = rescanRes.json.candidates as Array<{
      name: string;
      reviewState: string;
    }>;
    expect(rescanCandidates.find((c) => c.name === "ignored-scratch")?.reviewState).toBe("ignored");

    const searchRes = await api(`${BOTVIS_HTTP_ROUTES.projectsSearch}?tag=web`);
    expect(searchRes.status).toBe(200);
    const webProjects = searchRes.json.projects as Array<{ id: string; name: string }>;
    expect(webProjects.map((p) => p.name)).toEqual(
      expect.arrayContaining(["web-alpha", "web-beta"]),
    );

    // Update project userTags & aliases + check health
    const alpha = webProjects.find((p) => p.name === "web-alpha")!;
    const patchRes = await api(`${BOTVIS_HTTP_BASE_PATH}/projects/${alpha.id}`, {
      method: "PATCH",
      body: { userTags: ["prod-web"], aliases: ["alpha-site"] },
    });
    expect(patchRes.status).toBe(200);
    expect((patchRes.json.project as { aliases: string[] }).aliases).toContain("alpha-site");

    const healthRes = await api(`${BOTVIS_HTTP_BASE_PATH}/projects/${alpha.id}/health`, {
      method: "POST",
      body: {},
    });
    expect(healthRes.status).toBe(200);
    expect(healthRes.json.observation).toBeDefined();
  });

  it("supports Bot CRUD, unbound Bot chat, @Bot @Project routing, and managed portfolio fan-out", async () => {
    const createBotRes = await api(BOTVIS_HTTP_ROUTES.bots, {
      method: "POST",
      body: {
        id: "bot-web",
        name: "WebBot",
        customRoleLabel: "Web Maintainer",
        instructions: "Manage all web projects",
        projectScope: { mode: "filter", tags: ["web"] },
        defaultProvider: "claude",
        defaultModel: "claude-sonnet-4-5",
        permissionMode: "workspace_write",
      },
    });
    expect(createBotRes.status).toBe(201);

    const patchBotRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web`, {
      method: "PATCH",
      body: { description: "Updated web fleet maintainer" },
    });
    expect(patchBotRes.status).toBe(200);
    expect((patchBotRes.json.bot as { description: string }).description).toBe(
      "Updated web fleet maintainer",
    );

    // Renaming a Bot updates default conversations whose title matched the old Bot name
    // while leaving custom-titled conversations untouched.
    const defaultNamedConvRes = await api(`${BOTVIS_HTTP_BASE_PATH}/conversations`, {
      method: "POST",
      body: { botId: "bot-web", title: "WebBot", scope: "bot" },
    });
    expect(defaultNamedConvRes.status).toBe(201);
    const defaultNamedConvId = (defaultNamedConvRes.json.conversation as { id: string }).id;

    const customNamedConvRes = await api(`${BOTVIS_HTTP_BASE_PATH}/conversations`, {
      method: "POST",
      body: { botId: "bot-web", title: "Release Q3 Audit", scope: "bot" },
    });
    expect(customNamedConvRes.status).toBe(201);
    const customNamedConvId = (customNamedConvRes.json.conversation as { id: string }).id;

    const renameBotRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web`, {
      method: "PATCH",
      body: { name: "WebFleetBot" },
    });
    expect(renameBotRes.status).toBe(200);
    expect((renameBotRes.json.bot as { name: string }).name).toBe("WebFleetBot");

    const convsAfterRename = await api(`${BOTVIS_HTTP_BASE_PATH}/conversations`);
    const convList = convsAfterRename.json.conversations as Array<{ id: string; title: string }>;
    expect(convList.find((c) => c.id === defaultNamedConvId)?.title).toBe("WebFleetBot");
    expect(convList.find((c) => c.id === customNamedConvId)?.title).toBe("Release Q3 Audit");

    // Rename back to WebBot so downstream assertions keep their original name expectation.
    const restoreNameRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web`, {
      method: "PATCH",
      body: { name: "WebBot" },
    });
    expect(restoreNameRes.status).toBe(200);

    const chatProfileRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web/chat-profile`, {
      method: "POST",
      body: { locale: "en" },
    });
    expect(chatProfileRes.status).toBe(200);
    expect(chatProfileRes.json.generated).toBe(true);
    const profiledBot = chatProfileRes.json.bot as {
      chatIntro: string;
      starterPrompts: Array<{ label: string; prompt: string }>;
    };
    expect(profiledBot.chatIntro).toContain("Updated web fleet maintainer");
    expect(profiledBot.chatIntro).not.toContain("managed projects include");
    expect(profiledBot.starterPrompts).toHaveLength(0);

    const chatProfileSecondRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web/chat-profile`, {
      method: "POST",
      body: { locale: "en" },
    });
    expect(chatProfileSecondRes.status).toBe(200);
    expect(chatProfileSecondRes.json.generated).toBe(false);

    // Updating responsibilities invalidates the cached chat profile so it regenerates with the new scope
    const patchScopeRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web`, {
      method: "PATCH",
      body: {
        description: "CDN & SSL edge monitor",
        instructions: "Track certificate expirations and cache hit ratios",
      },
    });
    expect(patchScopeRes.status).toBe(200);
    const invalidatedBot = patchScopeRes.json.bot as {
      chatIntro: string | null;
      starterPrompts: Array<{ label: string; prompt: string }>;
    };
    expect(invalidatedBot.chatIntro).toBeNull();
    expect(invalidatedBot.starterPrompts).toHaveLength(0);

    const chatProfileRegenRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web/chat-profile`, {
      method: "POST",
      body: { locale: "en" },
    });
    expect(chatProfileRegenRes.status).toBe(200);
    expect(chatProfileRegenRes.json.generated).toBe(true);
    const regenBot = chatProfileRegenRes.json.bot as {
      chatIntro: string;
      starterPrompts: Array<{ label: string; prompt: string }>;
    };
    expect(regenBot.chatIntro).toContain("CDN & SSL edge monitor");
    expect(regenBot.chatIntro).not.toContain("Core focus:");
    expect(regenBot.starterPrompts).toHaveLength(0);

    const managedRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web/projects`);
    expect(managedRes.status).toBe(200);
    expect((managedRes.json.projects as Array<{ name: string }>).map((p) => p.name)).toEqual(
      expect.arrayContaining(["web-alpha", "web-beta"]),
    );

    // Create unbound Bot conversation (scope: "bot")
    const convRes = await api(BOTVIS_HTTP_ROUTES.conversations, {
      method: "POST",
      body: { title: "WebBot Chat", botId: "bot-web", scope: "bot" },
    });
    expect(convRes.status).toBe(201);
    const convId = (convRes.json.conversation as { id: string }).id;

    // 1. Unbound pure Bot chat does NOT force project selection or needs_user task
    const chatRes = await api(`${BOTVIS_HTTP_BASE_PATH}/conversations/${convId}/messages`, {
      method: "POST",
      body: { content: "Remember that I prefer pnpm for all web builds" },
    });
    expect(chatRes.status).toBe(201);
    expect((chatRes.json.routePlan as { intentKind: string }).intentKind).toBe("bot_chat");
    expect(chatRes.json.task).toBeNull();
    expect((chatRes.json.autoRecordedMemories as unknown[]).length).toBe(1);

    // 2. @Bot @Project mention inside a bot-scoped conversation stays in bot_chat and attaches project context
    const directRes = await api(`${BOTVIS_HTTP_BASE_PATH}/conversations/${convId}/messages`, {
      method: "POST",
      body: { content: "@WebBot @web-alpha fix hero button spacing" },
    });
    expect(directRes.status).toBe(201);
    const directPlan = directRes.json.routePlan as {
      status: string;
      intentKind: string;
      bot: { name: string };
      project: { name: string } | null;
      targetProjects?: Array<{ id: string; name: string }>;
    };
    expect(directPlan.status).toBe("ready");
    expect(directPlan.intentKind).toBe("bot_chat");
    expect(directPlan.bot.name).toBe("WebBot");
    expect(directPlan.project).toBeNull();
    expect(directPlan.targetProjects?.map((p) => p.name)).toEqual(["web-alpha"]);
    expect(directRes.json.task).toBeNull();
    const directReply = directRes.json.reply as {
      metadata?: { referencedProjectIds?: string[] };
    };
    expect(directReply.metadata?.referencedProjectIds).toEqual([
      directPlan.targetProjects?.[0]?.id,
    ]);

    // 2b. Outside bot-scoped chat (global inbox), @Bot @Project still routes directly to single_project
    const globalConvRes = await api(BOTVIS_HTTP_ROUTES.conversations, {
      method: "POST",
      body: { title: "Global Inbox", scope: "global" },
    });
    expect(globalConvRes.status).toBe(201);
    const globalConvId = (globalConvRes.json.conversation as { id: string }).id;
    const globalDirectRes = await api(
      `${BOTVIS_HTTP_BASE_PATH}/conversations/${globalConvId}/messages`,
      {
        method: "POST",
        body: { content: "@WebBot @web-alpha fix hero button spacing" },
      },
    );
    expect(globalDirectRes.status).toBe(201);
    const globalDirectPlan = globalDirectRes.json.routePlan as {
      status: string;
      intentKind: string;
      bot: { name: string };
      project: { name: string } | null;
    };
    expect(globalDirectPlan.status).toBe("ready");
    expect(globalDirectPlan.intentKind).toBe("single_project");
    expect(globalDirectPlan.bot.name).toBe("WebBot");
    expect(globalDirectPlan.project?.name).toBe("web-alpha");

    // 3. Portfolio fan-out across managed projects (explicit forceFanout; normal Bot chat stays with the Bot)
    const naturalChatRes = await api(`${BOTVIS_HTTP_BASE_PATH}/conversations/${convId}/messages`, {
      method: "POST",
      body: { content: "Check all web projects for broken CSS links" },
    });
    expect(naturalChatRes.status).toBe(201);
    expect((naturalChatRes.json.routePlan as { intentKind: string }).intentKind).toBe("bot_chat");

    const portfolioRes = await api(`${BOTVIS_HTTP_BASE_PATH}/conversations/${convId}/messages`, {
      method: "POST",
      body: { content: "Check all web projects for broken CSS links", forceFanout: true },
    });
    expect(portfolioRes.status).toBe(201);
    const portfolioPlan = portfolioRes.json.routePlan as { status: string; taskScope: string };
    expect(portfolioPlan.status).toBe("ready");
    expect(portfolioPlan.taskScope).toBe("portfolio");
    expect((portfolioRes.json.childTasks as unknown[]).length).toBeGreaterThanOrEqual(2);
  });

  it("supports Bot memories, proposals, skills, conflict resolution, Bot-owned schedules, Secret Vault, and asset migration", async () => {
    // Bot Skills CRUD
    const skillRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web/skills`, {
      method: "POST",
      body: {
        name: "Frontend Release SOP",
        content: "Always install packages with npm and deploy via docker.",
        triggers: ["release"],
      },
    });
    expect(skillRes.status).toBe(201);
    const skillId = (skillRes.json.skill as { id: string }).id;

    // Bot Memory + Proposal resolve
    const memRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web/memories`, {
      method: "POST",
      body: {
        scope: "bot",
        content: "Use bun for fast local dev",
        userLocked: true,
      },
    });
    expect(memRes.status).toBe(201);
    const memId = (memRes.json.memory as { id: string }).id;

    const propRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web/memory-proposals`, {
      method: "POST",
      body: {
        action: "promote_to_skill",
        targetScope: "skill",
        proposedSkillName: "SEO Health Check",
        proposedContent: "Check canonical URLs and sitemap.xml",
        reason: "Reusable SEO check",
      },
    });
    expect(propRes.status).toBe(201);
    const propId = (propRes.json.proposal as { id: string }).id;

    const resolvePropRes = await api(
      `${BOTVIS_HTTP_BASE_PATH}/bots/bot-web/memory-proposals/${propId}/resolve`,
      { method: "POST", body: { decision: "accept" } },
    );
    expect(resolvePropRes.status).toBe(200);
    expect((resolvePropRes.json.skill as { name: string }).name).toBe("SEO Health Check");

    // Context preview detects soft conflict (bun bot memory vs npm skill) + resolveConflict
    const previewRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web/context/preview`, {
      method: "POST",
      body: {},
    });
    expect(previewRes.status).toBe(200);
    const previewCtx = previewRes.json.context as { conflicts: Array<{ tier: string }> };
    expect(previewCtx.conflicts.some((c) => c.tier === "soft_conflict")).toBe(true);

    const resolveConfRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web/conflicts/resolve`, {
      method: "POST",
      body: { choice: "prefer_memory_update_skill", memoryId: memId, skillId },
    });
    expect(resolveConfRes.status).toBe(200);
    expect((resolveConfRes.json.updatedSkill as { version: string }).version).toBe("1.0.1");

    // Bot-owned schedule with inherit_bot
    const botSchedRes = await api(`${BOTVIS_HTTP_BASE_PATH}/bots/bot-web/schedules`, {
      method: "POST",
      body: {
        name: "Inherit Bot Web Check",
        promptTemplate: "Check all managed web repos",
        cron: "0 9 * * *",
        projectScopeMode: "inherit_bot",
        inheritBotMemory: true,
        inheritBotSkills: true,
      },
    });
    expect(botSchedRes.status).toBe(201);
    const botSchedId = (botSchedRes.json.schedule as { id: string }).id;

    const botTrigRes = await api(`${BOTVIS_HTTP_BASE_PATH}/schedules/${botSchedId}/trigger`, {
      method: "POST",
      body: {},
    });
    expect(botTrigRes.status).toBe(200);
    expect((botTrigRes.json.resolvedProjectIds as string[]).length).toBeGreaterThanOrEqual(2);
    expect(String(botTrigRes.json.contextSummary)).toContain("Memories:");

    const delSchedRes = await api(`${BOTVIS_HTTP_BASE_PATH}/schedules/${botSchedId}`, {
      method: "DELETE",
    });
    expect(delSchedRes.status).toBe(200);

    // Secret Vault CRUD + export + import preview/apply + access logs
    const secCreateRes = await api(BOTVIS_HTTP_ROUTES.secrets, {
      method: "POST",
      body: {
        key: "cf/token",
        label: "Cloudflare Token",
        value: "cf_secret_abc123456789",
        kind: "api_key",
        scope: "global",
      },
    });
    expect(secCreateRes.status).toBe(201);
    expect(secCreateRes.text).not.toContain("cf_secret_abc123456789");
    const secretId = (secCreateRes.json.secret as { id: string }).id;

    const secListRes = await api(BOTVIS_HTTP_ROUTES.secrets);
    expect(secListRes.status).toBe(200);
    expect(secListRes.text).not.toContain("cf_secret_abc123456789");

    const exportVaultRes = await api(BOTVIS_HTTP_ROUTES.secretsExport, {
      method: "POST",
      body: { passphrase: "export-passphrase-123" },
    });
    expect(exportVaultRes.status).toBe(200);
    expect(exportVaultRes.text).not.toContain("cf_secret_abc123456789");

    const previewImportRes = await api(BOTVIS_HTTP_ROUTES.secretsImportPreview, {
      method: "POST",
      body: {
        format: "dotenv",
        payload: "TEST_SERVICE_KEY=my-dotenv-val",
        strategy: "skip",
      },
    });
    expect(previewImportRes.status).toBe(200);
    expect((previewImportRes.json.preview as { total: number }).total).toBe(1);

    const applyImportRes = await api(BOTVIS_HTTP_ROUTES.secretsImport, {
      method: "POST",
      body: {
        format: "dotenv",
        payload: "TEST_SERVICE_KEY=my-dotenv-val",
        strategy: "skip",
      },
    });
    expect(applyImportRes.status).toBe(200);
    expect((applyImportRes.json.result as { imported: number }).imported).toBe(1);

    const previewJsonRes = await api(BOTVIS_HTTP_ROUTES.secretsImportPreview, {
      method: "POST",
      body: {
        format: "json",
        payload: JSON.stringify({ cdn: { enabled: true, secretKey: "json_secret_xyz" } }),
        strategy: "skip",
      },
    });
    expect(previewJsonRes.status).toBe(200);
    expect(previewJsonRes.text).not.toContain("json_secret_xyz");
    expect((previewJsonRes.json.preview as { total: number }).total).toBe(1);

    const applyJsonRes = await api(BOTVIS_HTTP_ROUTES.secretsImport, {
      method: "POST",
      body: {
        format: "json",
        payload: JSON.stringify({ cdn: { enabled: true, secretKey: "json_secret_xyz" } }),
        strategy: "skip",
      },
    });
    expect(applyJsonRes.status).toBe(200);
    expect(applyJsonRes.text).not.toContain("json_secret_xyz");
    expect((applyJsonRes.json.result as { imported: number }).imported).toBe(1);

    const logsRes = await api(`${BOTVIS_HTTP_BASE_PATH}/secrets/${secretId}/access-logs`);
    expect(logsRes.status).toBe(200);
    expect((logsRes.json.logs as unknown[]).length).toBeGreaterThanOrEqual(1);

    // External Data Dir status & Asset Migration export/import
    const dataDirRes = await api(BOTVIS_HTTP_ROUTES.systemDataDir);
    expect(dataDirRes.status).toBe(200);
    expect((dataDirRes.json.dataDir as { upgradeSafe: boolean }).upgradeSafe).toBe(true);

    const migExportRes = await api(BOTVIS_HTTP_ROUTES.migrationExport, {
      method: "POST",
      body: {},
    });
    expect(migExportRes.status).toBe(200);
    expect(migExportRes.text).not.toContain("cf_secret_abc123456789");
    expect(
      (migExportRes.json.bundle as { excludedPlaintextSecrets: boolean }).excludedPlaintextSecrets,
    ).toBe(true);

    const migImportRes = await api(BOTVIS_HTTP_ROUTES.migrationImport, {
      method: "POST",
      body: { bundle: migExportRes.json.bundle, validatePaths: true },
    });
    expect(migImportRes.status).toBe(200);
    expect(
      (migImportRes.json.report as { botsImported: number }).botsImported,
    ).toBeGreaterThanOrEqual(1);
  });

  it("executes Claude -> Codex handoff with Idempotency-Key replay header", async () => {
    for (const acct of [
      {
        provider: "claude",
        displayName: "Claude Test",
        credentialRef: "keychain://botvis/test/claude",
      },
      {
        provider: "codex",
        displayName: "Codex Test 1",
        credentialRef: "keychain://botvis/test/codex-1",
      },
      {
        provider: "codex",
        displayName: "Codex Test 2",
        credentialRef: "keychain://botvis/test/codex-2",
      },
    ]) {
      const res = await api(BOTVIS_HTTP_ROUTES.accounts, { method: "POST", body: acct });
      expect(res.status).toBe(201);
    }

    const projectsRes = await api(`${BOTVIS_HTTP_ROUTES.projectsSearch}?q=web-alpha`);
    const alpha = (projectsRes.json.projects as Array<{ id: string }>)[0]!;

    const taskRes = await api(BOTVIS_HTTP_ROUTES.tasks, {
      method: "POST",
      body: { title: "Refactor navbar", primaryProjectId: alpha.id, assignedBotId: "bot-web" },
    });
    expect(taskRes.status).toBe(201);
    const taskId = (taskRes.json.task as { id: string }).id;

    const runRes = await api(`${BOTVIS_HTTP_BASE_PATH}/tasks/${taskId}/runs`, {
      method: "POST",
      body: { provider: "claude", goal: "Refactor navbar" },
    });
    expect(runRes.status).toBe(201);
    const sourceRunId = (runRes.json.run as { id: string }).id;

    const idemKey = "handoff-claude-to-codex-001";
    const first = await api(`${BOTVIS_HTTP_BASE_PATH}/tasks/${taskId}/handoffs`, {
      method: "POST",
      headers: { "Idempotency-Key": idemKey },
      body: { sourceRunId, targetProvider: "codex", reason: "Cross-provider continuation" },
    });
    expect(first.status).toBe(201);
    expect(first.headers.get("x-idempotent-replayed")).toBeNull();
    const firstHandoff = first.json.handoff as { id: string; targetProvider: string };
    expect(firstHandoff.targetProvider).toBe("codex");

    const replay = await api(`${BOTVIS_HTTP_BASE_PATH}/tasks/${taskId}/handoffs`, {
      method: "POST",
      headers: { "Idempotency-Key": idemKey },
      body: { sourceRunId, targetProvider: "codex", reason: "Cross-provider continuation" },
    });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("x-idempotent-replayed")).toBe("true");
    expect((replay.json.handoff as { id: string }).id).toBe(firstHandoff.id);

    // Regression (#58): handoff with live upstream model slug (e.g. gpt-6.2-sol) & claudeAgent alias
    const liveCodexModel = await api(`${BOTVIS_HTTP_BASE_PATH}/tasks/${taskId}/handoffs`, {
      method: "POST",
      headers: { "Idempotency-Key": "handoff-live-model-002" },
      body: {
        sourceRunId: (first.json.targetRun as { id: string }).id,
        targetProvider: "codex",
        targetModel: "gpt-6.2-sol",
        reason: "Upstream live Codex model",
      },
    });
    expect(liveCodexModel.status).toBe(201);
    expect((liveCodexModel.json.targetRun as { model: string }).model).toBe("gpt-6.2-sol");

    const claudeAgentAlias = await api(`${BOTVIS_HTTP_BASE_PATH}/tasks/${taskId}/handoffs`, {
      method: "POST",
      headers: { "Idempotency-Key": "handoff-claude-agent-003" },
      body: {
        sourceRunId: (liveCodexModel.json.targetRun as { id: string }).id,
        targetProvider: "claudeAgent",
        targetModel: "claude-opus-4-6",
        reason: "Upstream claudeAgent alias",
      },
    });
    expect(claudeAgentAlias.status).toBe(201);
    expect((claudeAgentAlias.json.targetRun as { provider: string; model: string }).provider).toBe(
      "claude",
    );
    expect((claudeAgentAlias.json.targetRun as { provider: string; model: string }).model).toBe(
      "claude-opus-4-6",
    );
  });

  it("triggers schedules into occurrences + child tasks visible in Inbox & Project Sessions, with independent read receipts & guarded batch actions", async () => {
    const projectsRes = await api(`${BOTVIS_HTTP_ROUTES.projectsSearch}?tag=web`);
    const webProjects = projectsRes.json.projects as Array<{ id: string }>;
    const projectIds = webProjects.map((p) => p.id);

    const schedRes = await api(BOTVIS_HTTP_ROUTES.schedules, {
      method: "POST",
      body: {
        name: "Nightly Web Audit",
        promptTemplate: "Audit links and bundle size",
        cron: "0 2 * * *",
        timezone: "UTC",
        botId: "bot-web",
        targetScope: "portfolio",
        targetProjectIds: projectIds,
        concurrencyPolicy: "skip",
        misfirePolicy: "run_once",
        maxActiveOccurrences: 1,
      },
    });
    expect(schedRes.status).toBe(201);
    const scheduleId = (schedRes.json.schedule as { id: string }).id;

    const trigRes = await api(`${BOTVIS_HTTP_ROUTES.schedules}/${scheduleId}/trigger`, {
      method: "POST",
      body: {},
    });
    expect(trigRes.status).toBe(200);
    // Framework creates 1 root Bot task and 0 auto-split child tasks; reference hints stay linked.
    expect((trigRes.json.childTasks as unknown[]).length).toBe(0);
    expect((trigRes.json.rootTask as { scope: string } | null)?.scope).toBe("bot");

    const occRes = await api(`${BOTVIS_HTTP_BASE_PATH}/schedules/${scheduleId}/occurrences`);
    expect(occRes.status).toBe(200);
    expect((occRes.json.occurrences as unknown[]).length).toBe(1);

    const limitedOccRes = await api(
      `${BOTVIS_HTTP_BASE_PATH}/schedules/${scheduleId}/occurrences?limit=1`,
    );
    expect(limitedOccRes.status).toBe(200);
    expect((limitedOccRes.json.occurrences as unknown[]).length).toBe(1);

    const allOccRes = await api(BOTVIS_HTTP_ROUTES.scheduleOccurrencesAll);
    expect(allOccRes.status).toBe(200);
    const allOccs = allOccRes.json.occurrences as Array<{ id: string; scheduleId: string }>;
    const matchedOcc = allOccs.find((occ) => occ.scheduleId === scheduleId);
    expect(matchedOcc).toBeDefined();

    const ensureOccSessionRes = await api(
      BOTVIS_HTTP_ROUTES.scheduleOccurrenceSession.replace(":occurrenceId", matchedOcc!.id),
      { method: "POST", body: {} },
    );
    expect(ensureOccSessionRes.status).toBe(200);
    const ensuredSession = ensureOccSessionRes.json as {
      conversation: { id: string; botId: string | null };
      botId: string;
      threadId: string;
    };
    expect(ensuredSession.conversation.id.startsWith("conv_sched_")).toBe(true);
    expect(ensuredSession.threadId).toBe(`botvis:conv:${ensuredSession.conversation.id}`);

    const occTimelineRes = await api(
      `${BOTVIS_HTTP_BASE_PATH}/conversations/${ensuredSession.conversation.id}/timeline`,
    );
    expect(occTimelineRes.status).toBe(200);
    expect((occTimelineRes.json.messages as unknown[]).length).toBeGreaterThanOrEqual(2);

    const markFailedRes = await api(
      BOTVIS_HTTP_ROUTES.scheduleOccurrenceById.replace(":occurrenceId", matchedOcc!.id),
      { method: "PATCH", body: { status: "failed", error: "HTTP 403" } },
    );
    expect(markFailedRes.status).toBe(200);
    expect((markFailedRes.json.occurrence as { status: string; error: string | null }).status).toBe(
      "failed",
    );
    expect((markFailedRes.json.occurrence as { status: string; error: string | null }).error).toBe(
      "HTTP 403",
    );

    const markCompletedRes = await api(
      BOTVIS_HTTP_ROUTES.scheduleOccurrenceById.replace(":occurrenceId", matchedOcc!.id),
      { method: "PATCH", body: { status: "completed" } },
    );
    expect(markCompletedRes.status).toBe(200);
    expect(
      (markCompletedRes.json.occurrence as { status: string; error: string | null }).status,
    ).toBe("completed");
    expect(
      (markCompletedRes.json.occurrence as { status: string; error: string | null }).error,
    ).toBeNull();

    const deleteOccRes = await api(
      BOTVIS_HTTP_ROUTES.scheduleOccurrenceById.replace(":occurrenceId", matchedOcc!.id),
      { method: "DELETE" },
    );
    expect(deleteOccRes.status).toBe(200);
    expect(deleteOccRes.json.deleted).toBe(true);

    const occAfterDeleteRes = await api(
      `${BOTVIS_HTTP_BASE_PATH}/schedules/${scheduleId}/occurrences`,
    );
    expect(occAfterDeleteRes.status).toBe(200);
    expect((occAfterDeleteRes.json.occurrences as unknown[]).length).toBe(0);

    const sessionsRes = await api(`${BOTVIS_HTTP_BASE_PATH}/projects/${projectIds[0]}/sessions`);
    expect(sessionsRes.status).toBe(200);
    const sessionTasks = sessionsRes.json.tasks as Array<{ scheduleId: string | null }>;
    expect(sessionTasks.some((t) => t.scheduleId === scheduleId)).toBe(true);

    // Create approval task -> verify read receipt does NOT alter status/needsAction, and batch archive is guarded
    const aprTaskRes = await api(BOTVIS_HTTP_ROUTES.tasks, {
      method: "POST",
      body: { title: "Deploy production", assignedBotId: "bot-release" },
    });
    const aprTaskId = (aprTaskRes.json.task as { id: string }).id;

    const createAprRes = await api(BOTVIS_HTTP_ROUTES.approvals, {
      method: "POST",
      body: { taskId: aprTaskId, actor: "bot-release", action: "deploy", summary: "Deploy v1.0" },
    });
    expect(createAprRes.status).toBe(201);

    const readRes = await api(BOTVIS_HTTP_ROUTES.taskReadReceipts, {
      method: "POST",
      body: { taskIds: [aprTaskId], userId: "local-user" },
    });
    expect(readRes.status).toBe(200);

    const detailRes = await api(`${BOTVIS_HTTP_BASE_PATH}/tasks/${aprTaskId}/timeline`);
    const detailTask = detailRes.json.task as {
      isRead: boolean;
      status: string;
      needsAction: boolean;
    };
    expect(detailTask.isRead).toBe(true);
    expect(detailTask.status).toBe("approval");
    expect(detailTask.needsAction).toBe(true);

    const guardedBatchRes = await api(BOTVIS_HTTP_ROUTES.taskBatch, {
      method: "POST",
      headers: { "Idempotency-Key": "batch-archive-guard-1" },
      body: { action: "archive", taskIds: [aprTaskId] },
    });
    expect(guardedBatchRes.status).toBe(200);
    expect((guardedBatchRes.json.items as Array<{ status: string }>)[0]?.status).toBe(
      "invalid_state",
    );
  });

  it("rejects plaintext secrets (400), invalid approval actions (400), streams SSE, and exports/restores zero-secret backup", async () => {
    const badAccount = await api(BOTVIS_HTTP_ROUTES.accounts, {
      method: "POST",
      body: {
        provider: "claude",
        displayName: "Leaked",
        credentialRef: "sk-ant-api03-1234567890abcdefghijklmnop",
      },
    });
    expect(badAccount.status).toBe(400);

    const badMemory = await api(BOTVIS_HTTP_ROUTES.memories, {
      method: "POST",
      body: {
        botId: "bot-supervisor",
        scope: "global",
        contentRef: "mem/bad",
        content: "api_key=sk-proj-1234567890abcdefghijklmnop",
      },
    });
    expect(badMemory.status).toBe(400);

    const taskRes = await api(BOTVIS_HTTP_ROUTES.tasks, {
      method: "POST",
      body: { title: "Validation task" },
    });
    const taskId = (taskRes.json.task as { id: string }).id;

    const badAction = await api(BOTVIS_HTTP_ROUTES.approvals, {
      method: "POST",
      body: { taskId, actor: "bot-web", action: "drop_all_tables", summary: "Invalid action" },
    });
    expect(badAction.status).toBe(400);
    expect(badAction.json.code).toBe("INVALID_RISK_ACTION");

    // SSE stream check
    const sseRes = await webApp.handler(
      new Request(`http://127.0.0.1${BOTVIS_HTTP_BASE_PATH}/events/stream`),
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    const sseText = new TextDecoder().decode(firstChunk.value);
    expect(sseText).toContain("retry: 3000");
    await reader.cancel();

    // Backup export (zero secrets) & restore
    const exportRes = await api(BOTVIS_HTTP_ROUTES.backupExport, { method: "POST", body: {} });
    expect(exportRes.status).toBe(200);
    expect(exportRes.json.format).toBe("botvis-backup-v1");
    expect(exportRes.text).not.toContain("sk-ant-");
    expect(exportRes.text).not.toContain("sk-proj-");

    const restoreRes = await api(BOTVIS_HTTP_ROUTES.backupRestore, {
      method: "POST",
      body: { bundle: exportRes.json, validatePaths: true },
    });
    expect(restoreRes.status).toBe(200);
    const report = restoreRes.json.report as { restoredBots: number; restoredProjects: number };
    expect(report.restoredBots).toBeGreaterThanOrEqual(1);
    expect(report.restoredProjects).toBeGreaterThanOrEqual(2);
  });

  it("syncs imported workspace projects idempotently without overwriting existing projects", async () => {
    const firstSync = await api(BOTVIS_HTTP_ROUTES.projectsSync, {
      method: "POST",
      body: {
        projects: [
          { name: "Imported Repo", path: "/tmp/botvis-workspace-imported-repo" },
          { name: "Duplicate Entry", path: "/tmp/botvis-workspace-imported-repo/" },
        ],
      },
    });
    expect(firstSync.status).toBe(200);
    expect(firstSync.json.syncedCount).toBe(1);
    const syncedList = firstSync.json.projects as Array<{ name: string; realPath: string }>;
    expect(
      syncedList.some(
        (p) => p.name === "Imported Repo" && p.realPath.endsWith("/botvis-workspace-imported-repo"),
      ),
    ).toBe(true);

    const secondSync = await api(BOTVIS_HTTP_ROUTES.projectsSync, {
      method: "POST",
      body: {
        projects: [{ name: "Renamed Attempt", path: "/tmp/botvis-workspace-imported-repo" }],
      },
    });
    expect(secondSync.status).toBe(200);
    expect(secondSync.json.syncedCount).toBe(0);
  });

  it.effect(
    "derives DB path from ServerConfig.stateDir and closes SQLite cleanly via Effect Scope finalizer",
    () =>
      Effect.gen(function* () {
        const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-scope-close-"));
        let handleRef: { dbPath: string; store: { database: { isOpen: () => boolean } } } | null =
          null;
        try {
          // A desktop-launched test process can inherit the running application's data directory.
          vi.stubEnv("BOTVIS_DATA_DIR", undefined);
          expect(
            process.argv.some((arg) => arg === "--data-dir" || arg.startsWith("--data-dir=")),
          ).toBe(false);
          const composed = composeExperimentalServerFeatures([BOTVIS_SERVER_FEATURE]);
          const mockConfigLayer = Layer.succeed(ServerConfig, {
            stateDir: tempDir,
          } as unknown as ServerConfig["Service"]);
          yield* Effect.gen(function* () {
            const cp = yield* Effect.serviceOption(BotvisControlPlaneService);
            expect(cp._tag).toBe("Some");
            expect(isBotvisTurnContextRegistered()).toBe(true);
            if (cp._tag === "Some") {
              handleRef = cp.value;
              expect(cp.value.dbPath).toBe(NodePath.join(tempDir, "state", "botvis.db"));
              expect(cp.value.store.database.isOpen()).toBe(true);
            }
          }).pipe(
            Effect.provide(
              productFeatureLayer.pipe(
                Layer.provide(mockConfigLayer),
                Layer.provide(Layer.succeed(ServerProduct, composed)),
              ),
            ),
          );
          expect(isBotvisTurnContextRegistered()).toBe(false);
          expect(handleRef).not.toBeNull();
          expect(handleRef!.store.database.isOpen()).toBe(false);
          expect(NodeFS.existsSync(NodePath.join(tempDir, "state", "botvis.db"))).toBe(true);
        } finally {
          vi.unstubAllEnvs();
          NodeFS.rmSync(tempDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "isolates BotvisControlPlaneLive to ServerConfig.stateDir when --base-dir or a different baseDir overrides inherited BOTVIS_DATA_DIR",
    () =>
      Effect.gen(function* () {
        const liveHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-live-home-"));
        const isolatedBase = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "botvis-isolated-base-"),
        );
        const isolatedStateDir = NodePath.join(isolatedBase, "userdata");
        const customDataDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "botvis-custom-data-"),
        );
        const originalArgv = process.argv;
        const composed = composeExperimentalServerFeatures([BOTVIS_SERVER_FEATURE]);
        const resolveDbPath = (serverConfig: {
          readonly baseDir?: string;
          readonly stateDir: string;
        }) =>
          Effect.gen(function* () {
            const cp = yield* Effect.serviceOption(BotvisControlPlaneService);
            expect(cp._tag).toBe("Some");
            return cp._tag === "Some" ? cp.value.dbPath : "";
          }).pipe(
            Effect.provide(
              productFeatureLayer.pipe(
                Layer.provide(
                  Layer.succeed(ServerConfig, serverConfig as unknown as ServerConfig["Service"]),
                ),
                Layer.provide(Layer.succeed(ServerProduct, composed)),
              ),
            ),
          );

        try {
          // 1. Explicit CLI --base-dir must beat an inherited BOTVIS_DATA_DIR from parent Botvis.
          vi.stubEnv("BOTVIS_DATA_DIR", liveHome);
          vi.stubEnv("BOTVIS_HOME", liveHome);
          process.argv = ["node", "bin.mjs", "serve", "--base-dir", isolatedBase];
          expect(yield* resolveDbPath({ baseDir: isolatedBase, stateDir: isolatedStateDir })).toBe(
            NodePath.join(isolatedStateDir, "state", "botvis.db"),
          );

          // 2. Stale inherited desktop BOTVIS_DATA_DIR (=== BOTVIS_HOME) must not hijack a
          //    different ServerConfig.baseDir (e.g. T3CODE_HOME=/tmp/isolated or worktree dev).
          process.argv = ["node", "bin.mjs", "serve"];
          expect(yield* resolveDbPath({ baseDir: isolatedBase, stateDir: isolatedStateDir })).toBe(
            NodePath.join(isolatedStateDir, "state", "botvis.db"),
          );

          // 3. Matching desktop BOTVIS_DATA_DIR (=== ServerConfig.baseDir) stays on liveHome.
          expect(
            yield* resolveDbPath({
              baseDir: liveHome,
              stateDir: NodePath.join(liveHome, "userdata"),
            }),
          ).toBe(NodePath.join(liveHome, "state", "botvis.db"));

          // 4. Desktop with an explicit separate DataDir (BOTVIS_DATA_DIR !== BOTVIS_HOME) is honored.
          vi.stubEnv("BOTVIS_DATA_DIR", customDataDir);
          expect(
            yield* resolveDbPath({
              baseDir: liveHome,
              stateDir: NodePath.join(liveHome, "userdata"),
            }),
          ).toBe(NodePath.join(customDataDir, "state", "botvis.db"));

          // 5. Explicit CLI --data-dir still beats --base-dir.
          process.argv = [
            "node",
            "bin.mjs",
            "serve",
            "--base-dir",
            isolatedBase,
            "--data-dir",
            customDataDir,
          ];
          expect(yield* resolveDbPath({ baseDir: isolatedBase, stateDir: isolatedStateDir })).toBe(
            NodePath.join(customDataDir, "state", "botvis.db"),
          );
        } finally {
          process.argv = originalArgv;
          vi.unstubAllEnvs();
          NodeFS.rmSync(liveHome, { recursive: true, force: true });
          NodeFS.rmSync(isolatedBase, { recursive: true, force: true });
          NodeFS.rmSync(customDataDir, { recursive: true, force: true });
        }
      }),
  );

  it("handles thread context, dispatch-mention, project-action, and ensure-thread HTTP routes including URL-encoded botvis:conv:* thread IDs", async () => {
    const botsRes = await api(BOTVIS_HTTP_ROUTES.bots);
    const bot = (botsRes.json.bots as Array<{ id: string }>)[0]!;

    const convRes = await api(BOTVIS_HTTP_ROUTES.conversations, {
      method: "POST",
      body: { title: "Thread Route Test", botId: bot.id, scope: "bot" },
    });
    expect(convRes.status).toBe(201);
    const convId = (convRes.json.conversation as { id: string }).id;
    const encodedThreadId = encodeURIComponent(`botvis:conv:${convId}`);

    // Ensure project list has an active project from workspace sync
    const syncRes = await api(BOTVIS_HTTP_ROUTES.projectsSync, {
      method: "POST",
      body: {
        projects: [{ name: "route-alpha", path: NodePath.join(workspace.rootDir, "web-alpha") }],
      },
    });
    expect(syncRes.status).toBe(200);
    const projectsRes = await api(BOTVIS_HTTP_ROUTES.projectsSearch);
    const alpha = (projectsRes.json.projects as Array<{ id: string; name: string }>).find(
      (p) => p.name === "web-alpha" || p.name === "route-alpha",
    )!;

    // 1. POST threadDispatchMention on Bot thread (URL-encoded threadId)
    const dispatchRes = await api(
      BOTVIS_HTTP_ROUTES.threadDispatchMention.replace(":threadId", encodedThreadId),
      {
        method: "POST",
        body: {
          title: "Inspect alpha route",
          prompt: "Check alpha health",
          projectIds: [alpha.id],
          requireConfirmation: false,
        },
      },
    );
    expect(dispatchRes.status).toBe(201);
    expect(dispatchRes.json.kind).toBe("project");
    const dispatchedTaskId = dispatchRes.json.taskId as string;

    // 2. GET threads.context with URL-encoded botvis%3Aconv%3A<convId>
    const seed = new BotvisControlPlane({ dbPath, skipSeed: true });
    const choiceCard = { question: "Which project?", options: [{ label: "A" }, { label: "B" }] };
    const body = "Long conversation body ".repeat(100);
    try {
      for (let i = 0; i < 499; i++) {
        seed.store.inbox.addConversationMessage({
          conversationId: convId,
          senderType: "bot",
          senderId: bot.id,
          content: body,
          metadata: { hostMessageId: "host-" + i },
        });
      }
      seed.store.inbox.upsertThreadTurnContext({
        threadId: `botvis:conv:${convId}`,
        messageId: "host-card",
        patch: { proposedPlanMarkdown: body, quickCommandProposalIds: ["qc-1"] },
      });
      seed.store.inbox.addConversationMessage({
        conversationId: convId,
        senderType: "bot",
        senderId: bot.id,
        runId: "run-card",
        content: body,
        metadata: {
          hostMessageId: "host-card",
          choiceCard,
          transcript: body,
          process: {
            steps: [
              { type: "command", detail: "large-command-result" },
              { type: "file_change", detail: "kept-diff" },
            ],
          },
        },
      });
    } finally {
      seed.close();
    }
    const ctxRes = await api(
      BOTVIS_HTTP_ROUTES.threadContext.replace(":threadId", encodedThreadId),
    );
    expect(ctxRes.status).toBe(200);
    expect(ctxRes.json.mode).toBe("bot");
    expect(ctxRes.json.conversationId).toBe(convId);
    expect(ctxRes.text).toContain(body);
    expect(ctxRes.text).toContain("large-command-result");
    const timeline = await api(
      BOTVIS_HTTP_ROUTES.threadContext.replace(":threadId", encodedThreadId) + "?view=timeline",
    );
    expect(timeline.status).toBe(200);
    expect(timeline.text.includes("large-command-result")).toBe(false);
    expect(timeline.json.legacyMessages).toContainEqual(
      expect.objectContaining({
        content: body,
        metadata: expect.objectContaining({
          choiceCard,
          process: { steps: [{ type: "file_change", detail: "kept-diff" }] },
        }),
      }),
    );
    const cards = await api(
      BOTVIS_HTTP_ROUTES.threadContext.replace(":threadId", encodedThreadId) + "?view=cards",
    );
    expect(cards.status).toBe(200);
    expect(Buffer.byteLength(cards.text)).toBeLessThan(Buffer.byteLength(ctxRes.text) / 10);
    expect(cards.json.turnEnrichments).toContainEqual(
      expect.objectContaining({ messageId: "host-card", quickCommandProposalIds: ["qc-1"] }),
    );
    expect(cards.json.legacyMessages).toContainEqual(
      expect.objectContaining({
        runId: "run-card",
        metadata: { hostMessageId: "host-card", choiceCard },
      }),
    );
    expect(cards.text.includes(body)).toBe(false);
    expect(cards.json.tasks).toEqual(ctxRes.json.tasks);
    expect((ctxRes.json.tasks as Array<{ id: string }>).map((t) => t.id)).toContain(
      dispatchedTaskId,
    );

    // 3. Project View thread confirmation flow via dispatchMention (requireConfirmation: true) + projectAction
    const projThreadId = "proj-thread-http-1";
    const proposeRes = await api(
      BOTVIS_HTTP_ROUTES.threadDispatchMention.replace(":threadId", projThreadId),
      {
        method: "POST",
        body: {
          title: "Confirm cross-project check",
          prompt: "Run checks in alpha",
          projectIds: [alpha.id],
          requireConfirmation: true,
        },
      },
    );
    expect(proposeRes.status).toBe(201);
    const propMessageId = proposeRes.json.messageId as string;

    const confirmRes = await api(
      BOTVIS_HTTP_ROUTES.threadProjectAction.replace(":threadId", projThreadId),
      {
        method: "POST",
        body: {
          messageId: propMessageId,
          decision: "confirm",
          projectIds: [alpha.id],
        },
      },
    );
    expect(confirmRes.status).toBe(200);
    expect(
      (confirmRes.json.enrichment as { projectAction?: { status?: string } }).projectAction?.status,
    ).toBe("confirmed");
    expect((confirmRes.json.task as { id?: string } | null)?.id).toBeTruthy();

    const repeated = await api(
      BOTVIS_HTTP_ROUTES.threadProjectAction.replace(":threadId", projThreadId),
      {
        method: "POST",
        body: { messageId: propMessageId, decision: "confirm", projectIds: [alpha.id] },
      },
    );
    expect(repeated.status).toBe(400);

    // 4. POST conversations.ensureThread with runtime layers & unknown 404 check
    const missingEnsure = await api(
      BOTVIS_HTTP_ROUTES.conversationEnsureThread.replace(":conversationId", "missing-conv-id"),
      { method: "POST" },
    );
    expect(missingEnsure.status).toBe(404);

    // Mounted runtime test for ensureThread
    const composed = composeExperimentalServerFeatures([BOTVIS_SERVER_FEATURE]);
    const isolatedDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-ensure-http-"));
    const isoCpLayer = makeBotvisControlPlaneLayer({
      dbPath: NodePath.join(isolatedDir, "botvis.db"),
      artifactsDir: NodePath.join(isolatedDir, "artifacts"),
    });
    const fakeThreads = Layer.mock(ThreadManagementService)({
      hasReceipt: () => Effect.succeed(false),
      getThreadShell: () => Effect.succeed(null),
      dispatch: () => Effect.succeed({ sequence: 1 } as never),
    });
    const fakeProjectSvc = Layer.mock(ProjectService)({
      bootstrap: (input) =>
        Effect.succeed({
          project: {
            id: input.projectId,
            title: input.title,
            workspaceRoot: input.workspaceRoot,
          },
          created: true,
        } as never),
    });
    const fakeProjectStore = Layer.mock(ProjectStoreV2)({
      get: () => Effect.succeed({ _tag: "None" } as never),
    });
    const isoAppLayer = productHttpRoutesLayer.pipe(
      Layer.provideMerge(isoCpLayer),
      Layer.provideMerge(Layer.mergeAll(fakeThreads, fakeProjectSvc, fakeProjectStore)),
      Layer.provide(Layer.succeed(ServerProduct, composed)),
    ) as unknown as Layer.Layer<never, never, HttpRouter.HttpRouter>;
    const isoHandler = HttpRouter.toWebHandler(isoAppLayer);
    try {
      const isoConvRes = await isoHandler.handler(
        new Request(`http://127.0.0.1${BOTVIS_HTTP_ROUTES.conversations}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "Ensure HTTP Conv", botId: "bot-default", scope: "bot" }),
        }),
      );
      expect(isoConvRes.status).toBe(201);
      const isoConvJson = (await isoConvRes.json()) as { conversation: { id: string } };
      const ensureRes = await isoHandler.handler(
        new Request(
          `http://127.0.0.1${BOTVIS_HTTP_ROUTES.conversationEnsureThread.replace(":conversationId", isoConvJson.conversation.id)}`,
          { method: "POST" },
        ),
      );
      expect(ensureRes.status).toBe(200);
      const ensureJson = (await ensureRes.json()) as {
        projectId: string;
        threadId: string;
        created: boolean;
      };
      expect(ensureJson).toEqual({
        projectId: "botvis-chat-project",
        threadId: `botvis:conv:${isoConvJson.conversation.id}`,
        created: true,
      });
    } finally {
      await isoHandler.dispose();
      NodeFS.rmSync(isolatedDir, { recursive: true, force: true });
    }
  });

  it("marks a Bot completion read and unread via POST /bots/:botId/read and rejects missing bots", async () => {
    const createBotRes = await api(BOTVIS_HTTP_ROUTES.bots, {
      method: "POST",
      body: {
        id: "bot-read-route",
        name: "Read Route Bot",
        instructions: "Track completion read state cleanly.",
      },
    });
    expect(createBotRes.status).toBe(201);

    const convRes = await api(BOTVIS_HTTP_ROUTES.conversations, {
      method: "POST",
      body: { title: "Read Check Conv", botId: "bot-read-route", scope: "bot" },
    });
    expect(convRes.status).toBe(201);
    const convId = (convRes.json.conversation as { id: string }).id;

    // Sending a message produces a deterministic completed reply over HTTP.
    const msgRes = await api(
      BOTVIS_HTTP_ROUTES.conversationMessages.replace(":conversationId", convId),
      {
        method: "POST",
        body: { content: "请输出状态汇总" },
      },
    );
    expect(msgRes.status).toBe(201);
    const completedAt = (msgRes.json.reply as { createdAt: string }).createdAt;
    expect(completedAt).toBeTruthy();

    let botsRes = await api(BOTVIS_HTTP_ROUTES.bots);
    let target = (botsRes.json.bots as Array<Record<string, unknown>>).find(
      (b) => b.id === "bot-read-route",
    );
    expect(target?.lastCompletedAt).toBeTruthy();
    expect(target?.hasUnreadCompletion).toBe(true);

    const markReadRes = await api(BOTVIS_HTTP_ROUTES.botRead.replace(":botId", "bot-read-route"), {
      method: "POST",
      body: { readAt: completedAt },
    });
    expect(markReadRes.status).toBe(200);
    expect(markReadRes.json).toMatchObject({
      botId: "bot-read-route",
      hasUnreadCompletion: false,
    });

    botsRes = await api(BOTVIS_HTTP_ROUTES.bots);
    target = (botsRes.json.bots as Array<Record<string, unknown>>).find(
      (b) => b.id === "bot-read-route",
    );
    expect(target?.hasUnreadCompletion).toBe(false);

    const markUnreadRes = await api(
      BOTVIS_HTTP_ROUTES.botRead.replace(":botId", "bot-read-route"),
      {
        method: "POST",
        body: { unread: true },
      },
    );
    expect(markUnreadRes.status).toBe(200);
    expect(markUnreadRes.json).toMatchObject({
      botId: "bot-read-route",
      hasUnreadCompletion: true,
    });

    const missingRes = await api(BOTVIS_HTTP_ROUTES.botRead.replace(":botId", "non-existent-bot"), {
      method: "POST",
      body: {},
    });
    expect(missingRes.status).toBe(404);
  });

  it("resolves inbox proposals via accept, acknowledge, dismiss, and reopen", async () => {
    const createRes = await api(BOTVIS_HTTP_ROUTES.tasks, {
      method: "POST",
      body: {
        title: "Add opt-in Slack thread follow-up",
        description: "3 users reported having to @mention on every reply.",
        status: "idea",
        priority: "high",
      },
    });
    expect(createRes.status).toBe(201);
    const taskId = (createRes.json.task as { id: string }).id;
    const resolvePath = BOTVIS_HTTP_ROUTES.taskProposalResolve.replace(":taskId", taskId);

    // Dismiss -> transitions to cancelled, needsAction=false
    const dismissRes = await api(resolvePath, {
      method: "POST",
      body: { decision: "dismiss", note: "Not now" },
    });
    expect(dismissRes.status).toBe(200);
    expect(dismissRes.json.task as { status: string; needsAction: boolean }).toMatchObject({
      status: "cancelled",
      needsAction: false,
    });

    // Reopen (reverse state) -> back to idea, needsAction=true
    const reopenRes = await api(resolvePath, {
      method: "POST",
      body: { decision: "reopen" },
    });
    expect(reopenRes.status).toBe(200);
    expect(reopenRes.json.task as { status: string; needsAction: boolean }).toMatchObject({
      status: "idea",
      needsAction: true,
    });

    // Accept -> dispatches execution and marks proposal resolved
    const acceptRes = await api(resolvePath, {
      method: "POST",
      body: { decision: "accept", note: "Make it opt-in by default" },
    });
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.json.decision).toBe("accept");
    const acceptedTask = acceptRes.json.task as {
      status: string;
      needsAction: boolean;
      metadata?: { inboxProposal?: { resolution?: string; resolvedNote?: string } };
    };
    expect(acceptedTask.needsAction).toBe(false);
    expect(acceptedTask.metadata?.inboxProposal?.resolution).toBe("accepted");
    expect(acceptedTask.metadata?.inboxProposal?.resolvedNote).toBe("Make it opt-in by default");

    // Acknowledge a second finding task -> done, needsAction=false
    const findingRes = await api(BOTVIS_HTTP_ROUTES.tasks, {
      method: "POST",
      body: {
        title: "Demo environment ready for pilot",
        description: "Sales can onboard pilot customer this week.",
        status: "idea",
      },
    });
    expect(findingRes.status).toBe(201);
    const findingId = (findingRes.json.task as { id: string }).id;
    const ackRes = await api(BOTVIS_HTTP_ROUTES.taskProposalResolve.replace(":taskId", findingId), {
      method: "POST",
      body: { decision: "acknowledge" },
    });
    expect(ackRes.status).toBe(200);
    expect(ackRes.json.task as { status: string; needsAction: boolean }).toMatchObject({
      status: "done",
      needsAction: false,
    });
  });

  it("supports conversation archive, unarchive, bulk-archive, history listing, and maintenance routes", async () => {
    const botId = "bot-conv-lifecycle";
    await api(BOTVIS_HTTP_ROUTES.bots, {
      method: "POST",
      body: { id: botId, name: "Archive Test Bot", role: "worker" },
    });

    const initialList = await api(`${BOTVIS_HTTP_ROUTES.conversations}?botId=${botId}`);
    const existingPrimary = (initialList.json.conversations as Array<{ id: string }>)[0]?.id;
    let primaryId = existingPrimary;
    if (!primaryId) {
      const primaryRes = await api(BOTVIS_HTTP_ROUTES.conversations, {
        method: "POST",
        body: { title: "Primary Chat", botId },
      });
      expect(primaryRes.status).toBe(201);
      primaryId = (primaryRes.json.conversation as { id: string }).id;
    }

    const extraRes = await api(BOTVIS_HTTP_ROUTES.conversations, {
      method: "POST",
      body: { title: "Extra Topic", botId },
    });
    expect(extraRes.status).toBe(201);
    const extraId = (extraRes.json.conversation as { id: string }).id;

    // Seed an old scheduled conversation directly so manual maintenance archives & compacts it.
    const oldIso = "2020-01-01T00:00:00.000Z";
    const seedStore = new BotvisControlPlane({ dbPath, skipSeed: true });
    try {
      seedStore.store.inbox.createConversation({
        id: "conv_sched_route_old",
        botId,
        title: "Old Schedule Run",
        createdAt: oldIso,
        updatedAt: oldIso,
      });
      seedStore.store.inbox.addConversationMessage({
        conversationId: "conv_sched_route_old",
        senderType: "bot",
        senderId: botId,
        content: "Old schedule run succeeded with 4 items.",
      });
      seedStore.store.database.handle
        .prepare("UPDATE conversations SET updated_at = ? WHERE id = ?")
        .run(oldIso, "conv_sched_route_old");
    } finally {
      seedStore.close();
    }

    // Archive extra conversation -> excluded from default list, counted in archivedCountByBot.
    const archiveRes = await api(
      BOTVIS_HTTP_ROUTES.conversationArchive.replace(":conversationId", extraId),
      { method: "POST" },
    );
    expect(archiveRes.status).toBe(200);
    expect(
      (archiveRes.json.conversation as { archivedAt?: string | null }).archivedAt,
    ).toBeTruthy();

    const activeList = await api(`${BOTVIS_HTTP_ROUTES.conversations}?botId=${botId}`);
    expect(activeList.status).toBe(200);
    expect((activeList.json.conversations as Array<{ id: string }>).map((c) => c.id)).not.toContain(
      extraId,
    );
    expect(activeList.json.archivedCount).toBe(1);
    expect((activeList.json.archivedCountByBot as Record<string, number>)[botId]).toBe(1);

    // includeArchived=true returns archived conversations too.
    const allList = await api(
      `${BOTVIS_HTTP_ROUTES.conversations}?botId=${botId}&includeArchived=true`,
    );
    expect(allList.status).toBe(200);
    expect((allList.json.conversations as Array<{ id: string }>).map((c) => c.id)).toContain(
      extraId,
    );

    // Unarchive restores it back to active list.
    const unarchiveRes = await api(
      BOTVIS_HTTP_ROUTES.conversationUnarchive.replace(":conversationId", extraId),
      { method: "POST" },
    );
    expect(unarchiveRes.status).toBe(200);
    expect(
      (unarchiveRes.json.conversation as { archivedAt?: string | null }).archivedAt,
    ).toBeNull();

    // Bulk archive archives all idle conversations including the first/default one.
    const bulkRes = await api(BOTVIS_HTTP_ROUTES.conversationsBulkArchive, {
      method: "POST",
      body: { botId, conversationIds: [primaryId, extraId] },
    });
    expect(bulkRes.status).toBe(200);
    expect(new Set(bulkRes.json.archivedIds as string[])).toEqual(new Set([primaryId, extraId]));

    // Trigger manual maintenance -> archives & compacts 20-day-old scheduled conversation.
    const maintRes = await api(BOTVIS_HTTP_ROUTES.conversationsMaintenance, { method: "POST" });
    expect(maintRes.status).toBe(200);
    expect(maintRes.json.report as { archivedCount: number; compactedCount: number }).toMatchObject(
      {
        archivedCount: 1,
        compactedCount: 1,
      },
    );

    const compactedConvRes = await api(
      BOTVIS_HTTP_ROUTES.conversationById.replace(":conversationId", "conv_sched_route_old"),
    );
    expect(compactedConvRes.status).toBe(200);
    expect(
      (compactedConvRes.json.conversation as { compactedSummary?: string }).compactedSummary,
    ).toContain("Old schedule run succeeded");
  });

  it("tags silent schedule child conversations on GET /conversations and omits silent for failed runs", async () => {
    const botRes = await api(BOTVIS_HTTP_ROUTES.bots, {
      method: "POST",
      body: { name: "Silent Conv Route Bot" },
    });
    expect(botRes.status).toBe(201);
    const botId = (botRes.json.bot as { id: string }).id;

    const schedRes = await api(BOTVIS_HTTP_ROUTES.schedules, {
      method: "POST",
      body: {
        botId,
        name: "Silent Probe",
        promptTemplate: "Check health",
        cron: "0 * * * *",
        notifyPolicy: "on_report",
      },
    });
    expect(schedRes.status).toBe(201);
    const scheduleId = (schedRes.json.schedule as { id: string }).id;

    const seedCp = new BotvisControlPlane({ dbPath });
    try {
      const silentRun = seedCp.store.schedules.triggerSchedule(scheduleId, {
        scheduledAt: "2026-12-21T14:05:00.000Z",
        dedupeKey: "silent-route-ok",
      });
      seedCp.store.schedules.updateOccurrenceStatus(silentRun.occurrence.id, "completed", null, {
        silent: true,
      });
      seedCp.store.inbox.createConversation({
        id: `conv_sched_${silentRun.rootTask!.id}`,
        botId,
        title: "Silent Probe · 12-21 22:05",
        scope: "bot",
      });

      const failedRun = seedCp.store.schedules.triggerSchedule(scheduleId, {
        scheduledAt: "2026-12-21T15:05:00.000Z",
        dedupeKey: "silent-route-failed",
      });
      seedCp.store.schedules.updateOccurrenceStatus(failedRun.occurrence.id, "failed", "boom");
      seedCp.store.inbox.createConversation({
        id: `conv_sched_${failedRun.rootTask!.id}`,
        botId,
        title: "Silent Probe · 12-21 23:05",
        scope: "bot",
      });

      const listRes = await api(`${BOTVIS_HTTP_ROUTES.conversations}?botId=${botId}`);
      expect(listRes.status).toBe(200);
      const convs = listRes.json.conversations as Array<{ id: string; silent?: boolean }>;
      const silentConv = convs.find((c) => c.id === `conv_sched_${silentRun.rootTask!.id}`);
      const failedConv = convs.find((c) => c.id === `conv_sched_${failedRun.rootTask!.id}`);
      expect(silentConv?.silent).toBe(true);
      expect(failedConv?.silent).toBeUndefined();

      const filteredRes = await api(
        `${BOTVIS_HTTP_ROUTES.conversations}?botId=${botId}&excludeSilent=true&summary=true&limit=10`,
      );
      expect(filteredRes.status).toBe(200);
      const filteredConvs = filteredRes.json.conversations as Array<{ id: string }>;
      expect(filteredConvs.some((c) => c.id === `conv_sched_${silentRun.rootTask!.id}`)).toBe(
        false,
      );
      expect(filteredConvs.some((c) => c.id === `conv_sched_${failedRun.rootTask!.id}`)).toBe(true);
      const returnedSilentIds = filteredRes.json.silentConversationIds as string[];
      expect(returnedSilentIds).toContain(`conv_sched_${silentRun.rootTask!.id}`);
      expect(returnedSilentIds).not.toContain(`conv_sched_${failedRun.rootTask!.id}`);
    } finally {
      seedCp.close();
    }
  });

  it.effect(
    "runs BOTVIS_SERVER_FEATURE schedule runner with host chat runtime even after BotvisControlPlaneLive is memoized below host services",
    () =>
      Effect.gen(function* () {
        const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-sched-memoize-"));
        const originalArgv = process.argv;
        vi.stubEnv("BOTVIS_DATA_DIR", "");
        vi.stubEnv("BOTVIS_HOME", "");
        process.argv = ["node", "bin.mjs", "serve", "--base-dir", tempDir];

        class EarlyControlPlaneConsumer extends Context.Service<
          EarlyControlPlaneConsumer,
          { readonly cp: BotvisControlPlane }
        >()("@botvis/test/EarlyControlPlaneConsumer") {}

        // Mirror apps/server/src/server.ts where RemoteTransport memoizes
        // BotvisControlPlaneLive BELOW ProviderRegistry and layerOrchestrationApplication.
        const earlyConsumerLayer = Layer.effect(
          EarlyControlPlaneConsumer,
          Effect.map(BotvisControlPlaneService, (cp) => ({ cp })),
        ).pipe(Layer.provide(BotvisControlPlaneLive));

        const providersQueried = yield* Deferred.make<void>();
        const fakeThreads = Layer.mock(ThreadManagementService)({
          streamDomainEvents: Stream.empty,
          hasReceipt: () => Effect.succeed(false),
          getThreadShell: () => Effect.succeed(null),
          getShellSnapshot: () => Effect.succeed({ threads: [], projects: [] } as never),
          listMemoryHistoryPage: () => Effect.succeed({ items: [], nextCursor: null } as never),
          dispatch: () => Effect.succeed({ sequence: 1 } as never),
        });
        const fakeProjectSvc = Layer.mock(ProjectService)({
          bootstrap: (input) =>
            Effect.succeed({
              project: {
                id: input.projectId,
                title: input.title,
                workspaceRoot: input.workspaceRoot,
              },
              created: true,
            } as never),
        });
        const fakeProviders = Layer.mock(ProviderRegistry)({
          getProviders: Deferred.succeed(providersQueried, undefined).pipe(Effect.as([])),
        });

        const composed = composeExperimentalServerFeatures([BOTVIS_SERVER_FEATURE]);
        const stackedLayer = productFeatureLayer.pipe(
          Layer.provideMerge(Layer.mergeAll(fakeThreads, fakeProjectSvc, fakeProviders)),
          Layer.provideMerge(earlyConsumerLayer),
          Layer.provide(
            Layer.succeed(ServerConfig, {
              baseDir: tempDir,
              stateDir: tempDir,
              port: 0,
            } as unknown as ServerConfig["Service"]),
          ),
          Layer.provide(Layer.succeed(ServerProduct, composed)),
        );

        try {
          yield* Effect.gen(function* () {
            const early = yield* EarlyControlPlaneConsumer;
            const featureCpOpt = yield* Effect.serviceOption(BotvisControlPlaneService);
            expect(featureCpOpt._tag).toBe("Some");
            if (featureCpOpt._tag !== "Some") return;
            const featureCp = featureCpOpt.value;
            // Confirm both layers share the single memoized control plane instance.
            expect(featureCp).toBe(early.cp);
            expect(yield* hasHostChatRuntime).toBe(true);

            const schedule = featureCp.store.schedules.createSchedule({
              name: "Memoized Layer Regression Check",
              botId: "bot-default",
              cron: "* * * * *",
              promptTemplate: "Verify schedule runner sees host runtime.",
            });
            featureCp.store.sqliteHandle
              .prepare("UPDATE schedules SET next_run_at = ? WHERE id = ?")
              .run("2020-01-01T00:00:00.000Z", schedule.id);

            const triggered = yield* Deferred.make<{
              readonly scheduleId: string;
              readonly occurrenceId: string;
            }>();
            const unsub = featureCp.subscribe((event) => {
              if (event.type !== "schedule.triggered" || event.aggregateId !== schedule.id) return;
              const payload = event.payload as { occurrenceId?: string } | undefined;
              if (payload?.occurrenceId) {
                Deferred.doneUnsafe(
                  triggered,
                  Effect.succeed({
                    scheduleId: event.aggregateId,
                    occurrenceId: payload.occurrenceId,
                  }),
                );
              }
            });

            try {
              yield* TestClock.adjust("6 seconds");
              const result = yield* Deferred.await(triggered);
              yield* Deferred.await(providersQueried);
              expect(result.scheduleId).toBe(schedule.id);
              expect(
                featureCp.store.schedules.listScheduleOccurrences(schedule.id).length,
              ).toBeGreaterThan(0);
            } finally {
              unsub();
            }
          }).pipe(Effect.provide(stackedLayer));
        } finally {
          process.argv = originalArgv;
          vi.unstubAllEnvs();
          NodeFS.rmSync(tempDir, { recursive: true, force: true });
        }
      }),
  );
});
